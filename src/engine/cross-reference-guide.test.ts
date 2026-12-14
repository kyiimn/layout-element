import { describe, expect, it } from 'vitest';
import type { DocumentData, PageData } from '@/types';
import { DocumentEngine } from '@/engine/document-engine';
import { PageEngine } from '@/engine/page-engine';
import { buildTextFrameDrawList } from '@/engine/paragraph-canvas';
import { FontLoaderEngineImpl } from '@/engine/font-loader-engine';
import { ColorRegistryEngineImpl } from '@/engine/color-registry-engine';

const makePage = (id: string, extra: Partial<PageData> = {}): PageData => ({
  id,
  width: 210,
  height: 297,
  columns: 2,
  gap: 5,
  paragraphStyle: { lineGap: 1.2 },
  textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
  children: [],
  ...extra,
});

const buildDoc = (): DocumentData => ({
  width: 210,
  height: 297,
  columns: 2,
  gap: 5,
  paragraphStyle: { lineGap: 1.2 },
  textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
  pages: [
    makePage('p1', {
      children: [
        {
          id: 'f1',
          type: 'frame',
          position: 'absolute',
          left: 10,
          top: 10,
          width: 150,
          height: 20,
          children: {
            type: 'text-frame',
            id: 'tf1',
            content: [
              '본문 ',
              { content: '여기', crossReferenceId: 'xr-1' },
              ' 참조',
            ],
            column: [150],
            gap: [],
            paragraphStyle: {},
            textStyle: {},
          },
        },
      ],
    }),
  ],
});

describe('상호 참조 가이드 rect (비인쇄)', () => {
  it('crossReferenceId 런이 crossReferenceRects와 drawList.crossReferences를 산출하고 인쇄 경로에는 노출되지 않는다', async () => {
    const font = FontLoaderEngineImpl.create();
    await font.init([{ family: 'sans-serif', ttfFilename: '', base64Data: '' }]);
    const color = ColorRegistryEngineImpl.create();
    color.init({});

    const doc = buildDoc();
    const engine = DocumentEngine.create(doc, font, color, 96 / 25.4);
    const pe = PageEngine.create(doc.pages![0]!, font, color, 96 / 25.4);
    pe.layout(doc.pages![0]!.children ?? []);
    engine.adoptPageEngines([pe]);
    engine.layout();

    const tfEngine = pe.collectVisibleTextFrameEngines()[0]!;
    expect(tfEngine.hasVariableRects).toBe(true);

    const part = tfEngine.columnContents[0]?.[0]?.parts[0];
    const xrefRects = part?.crossReferenceRects;
    expect(xrefRects?.length).toBe(1);
    expect(xrefRects![0]!.width).toBeGreaterThan(0);
    expect(xrefRects![0]!.height).toBeGreaterThan(0);

    expect(tfEngine.drawList.crossReferences?.length).toBe(1);

    // lineSpans 재사용 경로에서도 crossReferences 명령이 보존된다
    const prevList = tfEngine.drawList;
    const reusedList = buildTextFrameDrawList(tfEngine, prevList);
    expect(reusedList.crossReferences?.length).toBe(1);

    // 인쇄 경로: 해석된 텍스트는 인쇄되지만 가이드 rect는 printPostData에 포함되지 않는다
    const printed = pe.printPostData
      .filter((d) => d.data.type === 'text-frame' && Array.isArray(d.chars))
      .flatMap((d) => (d.chars ?? []).map((c) => c.char))
      .join('');
    expect(printed).toContain('여기');
    const serialized = JSON.stringify(pe.printPostData);
    expect(serialized).not.toContain('crossReferenceRects');
  });

  it('crossReferenceId 런 제거 시 crossReferenceRects가 초기화된다', async () => {
    const font = FontLoaderEngineImpl.create();
    await font.init([{ family: 'sans-serif', ttfFilename: '', base64Data: '' }]);
    const color = ColorRegistryEngineImpl.create();
    color.init({});

    const doc = buildDoc();
    const engine = DocumentEngine.create(doc, font, color, 96 / 25.4);
    const pe = PageEngine.create(doc.pages![0]!, font, color, 96 / 25.4);
    pe.layout(doc.pages![0]!.children ?? []);
    engine.adoptPageEngines([pe]);
    engine.layout();

    const tfEngine = pe.collectVisibleTextFrameEngines()[0]!;
    expect(tfEngine.hasVariableRects).toBe(true);

    tfEngine.textContent = '본문 여기 참조';
    tfEngine.layoutText();
    expect(tfEngine.hasVariableRects).toBe(false);
    expect(tfEngine.columnContents[0]?.[0]?.parts[0]?.crossReferenceRects).toBeUndefined();
    expect(tfEngine.drawList.crossReferences).toBeUndefined();
  });

  it('동일 텍스트에서 crossReferenceId 제거 시 캐시 해시가 무효화되고 drawList.crossReferences가 비워진다', async () => {
    const font = FontLoaderEngineImpl.create();
    await font.init([{ family: 'sans-serif', ttfFilename: '', base64Data: '' }]);
    const color = ColorRegistryEngineImpl.create();
    color.init({});

    const doc = buildDoc();
    const engine = DocumentEngine.create(doc, font, color, 96 / 25.4);
    const pe = PageEngine.create(doc.pages![0]!, font, color, 96 / 25.4);
    pe.layout(doc.pages![0]!.children ?? []);
    engine.adoptPageEngines([pe]);
    engine.layout();

    const tfEngine = pe.collectVisibleTextFrameEngines()[0]!;
    const prevList = tfEngine.drawList;
    expect(prevList.crossReferences?.length).toBe(1);

    tfEngine.textContent = ['본문 ', '여기', ' 참조'];
    tfEngine.layoutText();

    expect(tfEngine.hasVariableRects).toBe(false);
    expect(tfEngine.columnContents[0]?.[0]?.parts[0]?.crossReferenceRects).toBeUndefined();
    const nextList = buildTextFrameDrawList(tfEngine, prevList);
    expect(nextList.crossReferences).toBeUndefined();
  });

  it('인접한 서로 다른 crossReferenceId는 분리되고 동일 ID 연속 런은 하나로 병합된다', async () => {
    const font = FontLoaderEngineImpl.create();
    await font.init([{ family: 'sans-serif', ttfFilename: '', base64Data: '' }]);
    const color = ColorRegistryEngineImpl.create();
    color.init({});

    const doc = buildDoc();
    const engine = DocumentEngine.create(doc, font, color, 96 / 25.4);
    const pe = PageEngine.create(doc.pages![0]!, font, color, 96 / 25.4);
    pe.layout(doc.pages![0]!.children ?? []);
    engine.adoptPageEngines([pe]);
    engine.layout();

    const tfEngine = pe.collectVisibleTextFrameEngines()[0]!;
    tfEngine.textContent = [
      { content: '가', crossReferenceId: 'xr-1' },
      { content: '나', crossReferenceId: 'xr-1' },
      { content: '다', crossReferenceId: 'xr-2' },
    ];
    tfEngine.layoutText();

    const rects = tfEngine.columnContents[0]?.[0]?.parts[0]?.crossReferenceRects;
    expect(rects?.length).toBe(2);
    expect(rects![0]!.width).toBeGreaterThan(rects![1]!.width);
    expect(tfEngine.drawList.crossReferences?.length).toBe(2);
  });
});
