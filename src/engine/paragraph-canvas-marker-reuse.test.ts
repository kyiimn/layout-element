import { describe, expect, it } from 'vitest';
import type { DocumentData, PageData, TextInlineData } from '@/types';
import { DocumentEngine } from '@/engine/document-engine';
import { PageEngine } from '@/engine/page-engine';
import { buildTextFrameDrawList } from '@/engine/paragraph-canvas';
import { FontLoaderEngineImpl } from '@/engine/font-loader-engine';
import { ColorRegistryEngineImpl } from '@/engine/color-registry-engine';
import { INLINE_MARKER_SENTINEL } from '@/constants/defaults';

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

const buildDoc = (content: (string | TextInlineData)[]): DocumentData => ({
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
            content,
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

const layout = async (content: (string | TextInlineData)[]) => {
  const font = FontLoaderEngineImpl.create();
  await font.init([{ family: 'sans-serif', ttfFilename: '', base64Data: '' }]);
  const color = ColorRegistryEngineImpl.create();
  color.init({});

  const doc = buildDoc(content);
  const engine = DocumentEngine.create(doc, font, color, 96 / 25.4);
  const pe = PageEngine.create(doc.pages![0]!, font, color, 96 / 25.4);
  pe.layout(doc.pages![0]!.children ?? []);
  engine.adoptPageEngines([pe]);
  engine.layout();
  return pe.collectVisibleTextFrameEngines()[0]!;
};

describe('paragraph-canvas 마커 라인 재사용', () => {
  it('라인 재사용 경로에서도 색인/텍스트 앵커 마커 명령이 보존된다', async () => {
    const tfEngine = await layout([
      '본문 ',
      { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ['im-1'] },
      { content: INLINE_MARKER_SENTINEL, textAnchorId: 'ta-1' },
      ' 텍스트',
    ]);

    expect(tfEngine.drawList.markers?.length).toBe(2);

    const prevList = tfEngine.drawList;
    const reusedList = buildTextFrameDrawList(tfEngine, prevList);
    expect(reusedList.markers?.map((m) => m.markerKind)).toEqual(['indexMarker', 'textAnchor']);
  });

  it('마커 종류가 바뀌면 lineEquals가 재사용을 무효화해 새 종류로 갱신된다', async () => {
    const tfEngine = await layout([
      '본문 ',
      { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ['im-1'] },
      ' 텍스트',
    ]);
    const prevList = tfEngine.drawList;
    expect(prevList.markers?.[0]?.markerKind).toBe('indexMarker');

    // 같은 sentinel 위치에서 색인 마커 → 텍스트 앵커로 종류만 변경 (content sentinel은 동일)
    tfEngine.textContent = [
      '본문 ',
      { content: INLINE_MARKER_SENTINEL, textAnchorId: 'ta-1' },
      ' 텍스트',
    ];
    tfEngine.layoutText();

    const nextList = buildTextFrameDrawList(tfEngine, prevList);
    expect(nextList.markers?.[0]?.markerKind).toBe('textAnchor');
  });
});
