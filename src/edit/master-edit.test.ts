import { describe, expect, it } from 'vitest';
import {
  type DocumentData,
  type MasterPageData,
  type PageData,
} from '@/types';
import { normalizeDocumentData } from '@/engine';
import { DocumentEngine } from '@/engine/document-engine';
import { PageEngine } from '@/engine/page-engine';
import { buildMasterEditViewData } from '@/engine/master-ops';
import { buildTextFrameDrawList } from '@/engine/paragraph-canvas';
import { FontLoaderEngineImpl } from '@/engine/font-loader-engine';
import { ColorRegistryEngineImpl } from '@/engine/color-registry-engine';
import {
  deleteTextFromInline,
  inlineToPlain,
  insertTextIntoInline,
  normalizeRunMap,
  plainToInline,
  runMapFromContent,
} from './run-map';
import { navigateArrowLeft, navigateArrowRight, type NavContext } from './text-navigation';
import type { TextEditCoordinateMapper } from './text-edit-coordinate-mapper';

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

describe('Phase 3: Master Edit Interactions & Variable Context', () => {
  it('DocumentEngine._masterVariableContext가 설정되면 변수 토큰이 마스터 접두사 및 <섹션 이름>으로 치환되고 직렬화에서 제외된다', async () => {
    const font = FontLoaderEngineImpl.create();
    await font.init([{ family: 'sans-serif', ttfFilename: '', base64Data: '' }]);
    const color = ColorRegistryEngineImpl.create();
    color.init({});

    const master: MasterPageData = {
      id: 'm1',
      prefix: 'A',
      name: '마스터',
      pages: [
        makePage('ms1', {
          children: [
            {
              id: 'mf1',
              type: 'frame',
              position: 'absolute',
              left: 10,
              top: 10,
              width: 150,
              height: 20,
              children: {
                type: 'text-frame',
                id: 'mtf1',
                content: [
                  { content: '§', variable: 'sectionName' },
                  ' ',
                  { content: '#', variable: 'pageNumber' },
                  '/',
                  { content: '##', variable: 'pageCount' },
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
    };

    const viewDoc: DocumentData = {
      width: 210,
      height: 297,
      columns: 2,
      gap: 5,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: master.pages,
      _masterVariableContext: {
        pageNumber: master.prefix,
        pageCount: master.prefix,
        sectionName: '<섹션 이름>',
      },
    };

    const normalized = normalizeDocumentData(viewDoc);
    expect('_masterVariableContext' in normalized).toBe(false);

    const engine = DocumentEngine.create(viewDoc, font, color, 96 / 25.4);
    const pe = PageEngine.create(viewDoc.pages![0]!, font, color, 96 / 25.4);
    pe.layout(viewDoc.pages![0]!.children ?? []);
    engine.adoptPageEngines([pe]);
    engine.layout();

    const text = pe.printPostData
      .filter((d) => d.data.type === 'text-frame' && Array.isArray(d.chars))
      .flatMap((d) => d.chars!.map((c) => c.char))
      .join('');
    expect(text).toContain('<섹션 이름> A/A');
  });

  it('RunMap: 변수 토큰은 normalizeRunMap에서도 병합되지 않으며 원자 삭제 후 인접 텍스트가 유지된다', () => {
    const content = ['앞 ', { content: '12', variable: 'pageNumber' as const }, ' 뒤'];
    const { runMap } = inlineToPlain(content);
    const normalizedRuns = normalizeRunMap(runMap, {});
    expect(normalizedRuns).toHaveLength(3);
    expect(normalizedRuns[1]).toMatchObject({ start: 2, end: 4, variable: 'pageNumber' });

    // 변수 토큰 구간 [2, 4) 원자 삭제
    const afterDelete = deleteTextFromInline(content, 2, 2);
    expect(afterDelete).toEqual(['앞  뒤']);

    // 경계에 일반 텍스트 삽입 시 변수 런과 분리 유지
    const afterInsert = insertTextIntoInline(content, 2, 'X');
    expect(afterInsert).toEqual(['앞 X', { content: '12', variable: 'pageNumber' }, ' 뒤']);
    const runsAfterInsert = runMapFromContent(afterInsert);
    expect(runsAfterInsert.some((r) => r.variable === 'pageNumber')).toBe(true);
    expect(plainToInline(inlineToPlain(afterInsert).text, runsAfterInsert).length).toBeGreaterThanOrEqual(2);
  });

  it('navigateArrowLeft / navigateArrowRight가 다중 글자 변수 토큰을 건너뛰어 원자 이동한다', () => {
    const content = ['앞 ', { content: '123', variable: 'pageNumber' as const }, ' 뒤'];
    const { text, runMap } = inlineToPlain(content);
    // "앞 123 뒤": '123'은 [2, 5)
    const cursor: { offset: number; bias: 'start' | 'end'; selection: unknown } = {
      offset: 2,
      bias: 'start',
      selection: null,
    };
    const fakeMapper = {
      findVisualLineBounds: () => ({ start: 0, end: text.length }),
    } as unknown as TextEditCoordinateMapper;
    const makeCtx = (): NavContext => ({
      content: text,
      offset: cursor.offset,
      hasShortcut: false,
      isShift: false,
      cursor,
      mapper: fakeMapper,
      isThreadtextFrame: false,
      cursorMaxOffset: () => null,
      extendSelection: () => {},
      releasePendingOnCursorMove: () => false,
      transferCursorAcrossThreadBoundary: () => false,
      extendSelectionAcrossThreadBoundary: () => false,
      computeVerticalOffset: () => null,
      threadBoundaryDown: () => null,
      threadBoundaryUp: () => null,
      findLineStart: () => 0,
      findLineEnd: () => text.length,
      getLogicalLineStart: () => 0,
      getEndKeyOffset: () => text.length,
      syncTextareaSelection: () => {},
      updateCursorPosition: () => {},
      updateSelection: () => {},
      emitStyleChange: () => {},
      notifyCursorMove: () => {},
      snapVariableOffset: (targetOffset, dir) => {
        const hit = runMap.find((e) => e.variable !== undefined && targetOffset > e.start && targetOffset < e.end);
        if (!hit) return targetOffset;
        return dir === 'left' ? hit.start : hit.end;
      },
    });

    navigateArrowRight(makeCtx());
    expect(cursor.offset).toBe(5);

    navigateArrowLeft(makeCtx());
    expect(cursor.offset).toBe(2);
  });

  it('buildMasterEditViewData는 변수 미리보기를 [쪽번호]/[전체쪽수]/[섹션이름]으로 설정하고 TextFrameEngine은 variableRects와 drawList.variables를 산출한다', async () => {
    const font = FontLoaderEngineImpl.create();
    await font.init([{ family: 'sans-serif', ttfFilename: '', base64Data: '' }]);
    const color = ColorRegistryEngineImpl.create();
    color.init({});

    const master: MasterPageData = {
      id: 'm1',
      prefix: 'A',
      name: '마스터',
      pages: [
        makePage('ms1', {
          children: [
            {
              id: 'mf1',
              type: 'frame',
              position: 'absolute',
              left: 10,
              top: 10,
              width: 150,
              height: 20,
              children: {
                type: 'text-frame',
                id: 'mtf1',
                content: [
                  { content: '§', variable: 'sectionName' },
                  ' ',
                  { content: '#', variable: 'pageNumber' },
                  '/',
                  { content: '##', variable: 'pageCount' },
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
    };

    const doc: DocumentData = {
      width: 210,
      height: 297,
      columns: 2,
      gap: 5,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      masters: [master],
      pages: [makePage('p1', { masterId: 'm1' })],
    };

    const viewDoc = buildMasterEditViewData(doc, 'm1');
    expect(viewDoc).not.toBeNull();
    expect(viewDoc!._masterVariableContext).toEqual({
      pageNumber: '[쪽번호]',
      pageCount: '[전체쪽수]',
      sectionName: '[섹션이름]',
    });

    const engine = DocumentEngine.create(viewDoc!, font, color, 96 / 25.4);
    const pe = PageEngine.create(viewDoc!.pages![0]!, font, color, 96 / 25.4);
    pe.layout(viewDoc!.pages![0]!.children ?? []);
    engine.adoptPageEngines([pe]);
    engine.layout();

    const text = pe.printPostData
      .filter((d) => d.data.type === 'text-frame' && Array.isArray(d.chars))
      .flatMap((d) => d.chars!.map((c) => c.char))
      .join('');
    expect(text).toContain('[섹션이름] [쪽번호]/[전체쪽수]');

    const tfEngine = pe.collectVisibleTextFrameEngines()[0]!;
    expect(tfEngine.hasVariableRects).toBe(true);
    const varRects = tfEngine.columnContents[0]?.[0]?.parts[0]?.variableRects;
    expect(varRects?.map((r) => r.kind)).toEqual(['sectionName', 'pageNumber', 'pageCount']);
    expect(varRects?.every((r) => r.width > 0 && r.height > 0)).toBe(true);
    expect(tfEngine.drawList.variables?.map((v) => v.varKind)).toEqual([
      'sectionName',
      'pageNumber',
      'pageCount',
    ]);

    // lineSpans 재사용 경로에서도 variables 명령이 보존된다
    const prevList = tfEngine.drawList;
    const reusedList = buildTextFrameDrawList(tfEngine, prevList);
    expect(reusedList.variables?.map((v) => v.varKind)).toEqual([
      'sectionName',
      'pageNumber',
      'pageCount',
    ]);

    // 변수 런 제거 시 hasVariableRects 및 variableRects가 초기화된다
    tfEngine.textContent = 'plain text';
    tfEngine.layoutText();
    expect(tfEngine.hasVariableRects).toBe(false);
    expect(tfEngine.columnContents[0]?.[0]?.parts[0]?.variableRects).toBeUndefined();
    expect(tfEngine.drawList.variables).toBeUndefined();
  });
});
