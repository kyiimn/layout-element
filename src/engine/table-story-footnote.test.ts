import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DocumentEngine } from './document-engine';
import { PageEngine } from './page-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import { FrameEngine } from './frame-engine';
import { TableEngine } from './table-engine';
import { TextFrameEngine } from './text-frame-engine';
import { collectCellTextEngines, type TableStoryLayoutResult } from './table-story-engine';
import {
  enumerateTableFootnoteEmptyLines,
  enumerateTableFootnoteGlyphs,
  getTableFootnoteCaretRect,
} from './footnote-layout';
import type { PrintPostData } from '@/types';
import {
  DEFAULT_FOOTNOTE_OPTIONS,
  type DocumentData,
  type FrameData,
  type TableData,
  type TableRowData,
  type TextInlineData,
} from '../types';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FONT_BASE64 = readFileSync(
  resolve(__dirname, '../../examples/fonts/KMIBMyoungjo.ttf'),
).toString('base64');

const makeTextCell = (id: string, content: string | (string | TextInlineData)[]) => ({
  type: 'td' as const,
  id: `td-${id}`,
  children: [
    {
      type: 'frame' as const,
      id: `cf-${id}`,
      position: 'static' as const,
      left: 0,
      top: 0,
      width: 1,
      height: 1,
      children: {
        type: 'text-frame' as const,
        id: `tf-${id}`,
        content,
        column: 1,
        gap: 0,
      },
    },
  ],
});

const makeRow = (
  id: string,
  content: string | (string | TextInlineData)[],
  height: number,
  opts?: Partial<Pick<TableRowData, 'heightMode' | 'maxHeight' | 'keepWithNext'>>,
): TableRowData => ({
  type: 'tr',
  id,
  height,
  ...opts,
  children: [makeTextCell(`${id}-c1`, content), makeTextCell(`${id}-c2`, '동일')],
});

const withTableStories = (
  base: Omit<DocumentData, 'tableStories'>,
  frameIds: string[],
  masterTable: TableData,
  includeStories: boolean,
): DocumentData => ({
  ...base,
  ...(includeStories
    ? { tableStories: [{ id: 'ts-1', frameIds, table: masterTable }] }
    : {}),
});

const buildBaseDoc = (
  frameIds: string[],
  frameHeights: number[],
  masterTable: TableData,
  notes?: Partial<DocumentData>,
  includeStories = true,
): DocumentData => {
  const base: Omit<DocumentData, 'tableStories'> = {
    width: 210,
    height: 297,
    columns: 1,
    gap: 0,
    paragraphStyle: { lineGap: 1.25 },
    textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
    pages: frameHeights.map((h, i) => ({
      id: `p-${i + 1}`,
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      children: [
        {
          type: 'frame' as const,
          id: frameIds[i],
          position: 'absolute' as const,
          left: 10,
          top: 10,
          width: 100,
          height: h,
          children: i === 0 ? masterTable : ([] as FrameData[]),
        },
      ],
    })),
    ...notes,
  };
  return withTableStories(base, frameIds, masterTable, includeStories);
};

const buildDoc = async (
  doc: DocumentData,
  beforeLayout?: (engine: DocumentEngine) => void,
): Promise<DocumentEngine> => {
  const fonts = FontLoaderEngineImpl.create();
  await fonts.init([{ family: 'sans-serif', base64Data: FONT_BASE64 }]);
  const colors = ColorRegistryEngineImpl.create();
  colors.init({ black: { c: 0, m: 0, y: 0, k: 255 } });
  const engine = DocumentEngine.create(doc, fonts, colors);
  const pageEngines = (doc.pages ?? []).map((page) => {
    const pe = PageEngine.create(page, fonts, colors);
    pe.layout(page.children ?? []);
    return pe;
  });
  engine.adoptPageEngines(pageEngines);
  beforeLayout?.(engine);
  engine.layout();
  return engine;
};

const pageFrame = (engine: DocumentEngine, frameId: string): FrameEngine => {
  const found = engine.findEngineById(frameId);
  if (!(found instanceof FrameEngine)) throw new Error(`frame engine not found: ${frameId}`);
  return found;
};

const fragmentTable = (engine: DocumentEngine, frameId: string): TableEngine => {
  const te = pageFrame(engine, frameId).childEngines.find(
    (e): e is TableEngine => e instanceof TableEngine,
  );
  if (!te) throw new Error(`table engine not found: ${frameId}`);
  return te;
};

const fragmentTableRowHeights = (engine: DocumentEngine, frameId: string): number[] => [
  ...(fragmentTable(engine, frameId).gridResolution?.rowHeights ?? []),
];

const cellTextEngine = (engine: DocumentEngine, cellFrameId: string): TextFrameEngine => {
  const cf = engine.findEngineById(cellFrameId);
  if (!(cf instanceof FrameEngine)) throw new Error(`cell frame not found: ${cellFrameId}`);
  const text = collectCellTextEngines(cf)[0];
  if (!text) throw new Error(`cell text engine not found: ${cellFrameId}`);
  return text;
};

const lineText = (line: { parts: { content: string[] }[] }): string =>
  line.parts.map((p) => p.content.join('')).join('');

const fragmentIndices = (engine: DocumentEngine): number[][] =>
  (engine.tableStoryResults[0]?.fragments ?? []).map((f) => f.masterRowIndices);

const footnoteStreamOf = (engine: DocumentEngine, frameId: string) => {
  const area = fragmentTable(engine, frameId).tableFootnoteArea;
  if (!area) throw new Error(`footnote stream not installed: ${frameId}`);
  return area;
};

const frameStreamPrintEntry = (engine: DocumentEngine, frameId: string): PrintPostData => {
  const entries = pageFrame(engine, frameId).printPostData;
  const entry = entries.find(
    (e) => e.data.type === 'text-frame' && e.data.id?.startsWith('fn-stream-'),
  );
  if (entry === undefined) throw new Error(`footnote stream print entry not found: ${frameId}`);
  return entry;
};

const spyTableStoryRelayout = (engine: DocumentEngine): unknown[] => {
  const calls: unknown[] = [];
  const target = engine as unknown as {
    _layoutTableStories: (footnotes?: unknown) => TableStoryLayoutResult[];
  };
  const original = target._layoutTableStories.bind(engine);
  target._layoutTableStories = (footnotes?: unknown): TableStoryLayoutResult[] => {
    calls.push(footnotes);
    return original(footnotes);
  };
  return calls;
};

describe('TableStory footnote frame stream (InDesign-native — plan rev2)', () => {
  it('G4 — footnote-less table story layout is identical with or without empty footnote infrastructure', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => makeRow(`r${i}`, `Row ${i}`, 10));
    const masterTable: TableData = {
      type: 'table',
      id: 'master-tbl',
      colWidths: [50, 50],
      children: rows,
    };
    const base = buildBaseDoc(['box-1', 'box-2'], [40, 40], masterTable);
    const withoutDoc: DocumentData = { ...base };
    const withEmptyInfraDoc: DocumentData = {
      ...base,
      footnotes: [],
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
    };

    const without = await buildDoc(withoutDoc);
    const withEmpty = await buildDoc(withEmptyInfraDoc);

    expect(withEmpty.tableStoryResults).toEqual(without.tableStoryResults);
    expect(fragmentIndices(without)).toEqual([
      [0, 1, 2, 3],
      [4, 5, 6, 7],
    ]);
    expect(fragmentIndices(withEmpty)).toEqual(fragmentIndices(without));
    expect(withEmpty.tableStoryResults[0]?.overflowRowCount).toBe(2);
    expect(fragmentTableRowHeights(withEmpty, 'box-1')).toEqual(
      fragmentTableRowHeights(without, 'box-1'),
    );
  });

  it('NF1 — a table footnote is placed in the fragment frame bottom stream (cell band removed)', async () => {
    const tableWithRef: TableData = {
      type: 'table',
      id: 'tbl',
      colWidths: [50, 50],
      children: [
        makeRow('r0', ['셀 본문 한 줄 ', { content: '1', footnoteId: 'fn-1' }, '\n둘째 줄'], 3, {
          heightMode: 'at-least',
        }),
      ],
    };
    const tablePlain: TableData = {
      type: 'table',
      id: 'tbl',
      colWidths: [50, 50],
      children: [makeRow('r0', '셀 본문 한 줄 1\n둘째 줄', 3, { heightMode: 'at-least' })],
    };

    const withNote = await buildDoc(
      buildBaseDoc(['box-1'], [60], tableWithRef, {
        footnotes: [{ id: 'fn-1', content: ['각주 본문 한 줄'] }],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
      }),
    );
    const withoutNote = await buildDoc(buildBaseDoc(['box-1'], [60], tablePlain));

    const cell = cellTextEngine(withNote, 'cf-r0-c1');
    expect(cell.footnoteAreaResults).toEqual([]);
    expect(cell.dirty).toBe(false);

    const stream = footnoteStreamOf(withNote, 'box-1');
    expect(stream.result.blocks.length).toBe(1);
    expect(stream.result.blocks[0]?.footnoteId).toBe('fn-1');
    expect(stream.result.blocks[0]?.isContinuation).toBe(false);
    expect(lineText(stream.result.blocks[0]?.lines[0] ?? { parts: [] })).toContain('각주');
    expect(stream.result.occupiedHeightMm).toBeGreaterThan(0);
    expect(stream.result.ruleY).toBeLessThanOrEqual(60);

    expect(fragmentTableRowHeights(withNote, 'box-1')).toEqual(
      fragmentTableRowHeights(withoutNote, 'box-1'),
    );
    expect(withNote.tableStoryResults[0]?.overflowRowCount).toBe(0);
    expect(withNote.tableStoryResults[0]?.fragments[0]?.carryOverUnplaced).toBeUndefined();
  });

  it('NF-update — updateFootnoteBody records into the registry and re-runs only the owning stream (A-6)', async () => {
    const tableWithRef: TableData = {
      type: 'table',
      id: 'tbl',
      colWidths: [50, 50],
      children: [
        makeRow('r0', ['셀 본문 한 줄 ', { content: '1', footnoteId: 'fn-1' }, '\n둘째 줄'], 3, {
          heightMode: 'at-least',
        }),
      ],
    };

    const engine = await buildDoc(
      buildBaseDoc(['box-1'], [60], tableWithRef, {
        footnotes: [{ id: 'fn-1', content: ['각주 본문 한 줄'] }],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
      }),
    );

    expect(engine.updateFootnoteBody('fn-1', ['수정된 각주 본문'])).toBe(true);
    expect(engine.extractData.footnotes?.[0]?.content).toEqual(['수정된 각주 본문']);

    const stream = footnoteStreamOf(engine, 'box-1');
    expect(stream.result.blocks.length).toBe(1);
    expect(stream.result.blocks[0]?.footnoteId).toBe('fn-1');
    expect(lineText(stream.result.blocks[0]?.lines[0] ?? { parts: [] })).toContain('수정된');
  });

  it('NF2 — stream occupancy shrinks the frame budget and pushes body rows to the next fragment', async () => {
    const tableWith: TableData = {
      type: 'table',
      id: 'tbl',
      colWidths: [50, 50],
      children: [
        makeRow('r0', 'aa', 10),
        makeRow('r1', ['aa\nbb\ncc\ndd\nee ', { content: '1', footnoteId: 'fn-1' }], 3, {
          heightMode: 'at-least',
        }),
        makeRow('r2', 'cc', 10),
      ],
    };
    const tablePlain: TableData = {
      type: 'table',
      id: 'tbl',
      colWidths: [50, 50],
      children: [makeRow('r0', 'aa', 10), makeRow('r1', 'aa\nbb\ncc\ndd\nee', 3, { heightMode: 'at-least' }), makeRow('r2', 'cc', 10)],
    };

    const withNote = await buildDoc(
      buildBaseDoc(['box-1', 'box-2', 'box-3', 'box-4'], [40, 40, 40, 40], tableWith, {
        footnotes: [{ id: 'fn-1', content: ['각주 본문 한 줄'] }],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
      }),
    );
    const withoutNote = await buildDoc(
      buildBaseDoc(['box-1', 'box-2', 'box-3', 'box-4'], [40, 40, 40, 40], tablePlain),
    );

    expect(fragmentIndices(withNote)).toEqual([[0], [1], [2], []]);
    expect(fragmentIndices(withoutNote)).toEqual([[0, 1], [2], [], []]);
    expect(withNote.tableStoryResults[0]?.overflowRowCount).toBe(0);
    expect(cellTextEngine(withNote, 'cf-r1-c1').footnoteAreaResults).toEqual([]);
    // 각주는 참조 행(r1)과 함께 조각 1로 밀린다 — 조각 0의 스트림은 비어 있고 조각 1가 밴드를 소유한다.
    expect(fragmentTable(withNote, 'box-1').tableFootnoteArea).toBeUndefined();
    expect(footnoteStreamOf(withNote, 'box-2').result.blocks[0]?.footnoteId).toBe('fn-1');
  });

  it('NF3 — frame stream carry continues across fragment frames with continuationRuleAbove', async () => {
    const bodies = ['b1', 'b2', 'b3', 'b4'].map((id) => makeRow(id, `본문 ${id}`, 10));
    const tableWith: TableData = {
      type: 'table',
      id: 'tbl',
      colWidths: [50, 50],
      footerRowCount: 1,
      children: [
        ...bodies,
        makeRow('ftr', ['푸터 본문 ', { content: '1', footnoteId: 'fn-1' }], 10, {
          heightMode: 'at-least',
          maxHeight: 14,
        }),
      ],
    };

    let layoutCalls: unknown[] = [];
    const withNote = await buildDoc(
      buildBaseDoc(['box-1', 'box-2', 'box-3'], [42, 42, 42], tableWith, {
        footnotes: [{ id: 'fn-1', content: ['첫째 줄', '\n둘째 줄', '\n셋째 줄', '\n넷째 줄', '\n다섯째 줄', '\n여섯째 줄', '\n일곱째 줄', '\n여덟째 줄'] }],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
      }),
      (e) => {
        layoutCalls = spyTableStoryRelayout(e);
      },
    );

    const fragments = withNote.tableStoryResults[0]?.fragments ?? [];
    expect(fragments.map((f) => f.masterRowIndices)).toEqual([[0, 1, 2, 4], [3, 4], []]);
    // 단일 재실행 드라이버 — plain(무지원) + 스트림 재실행(지원) 1회.
    expect(layoutCalls.length).toBe(2);
    expect(layoutCalls[0]).toBeUndefined();
    expect(layoutCalls[1]).toBeDefined();

    // 조각 0: 밴드가 프레임 잔여를 초과해 각주가 이 프레임에 배치되지 않지만,
    // 구제 이월로 소실되지 않는다(스트림 비어 있음 + carryOut은 다음 조각으로).
    expect(fragmentTable(withNote, 'box-1').tableFootnoteArea).toBeUndefined();
    const f1 = footnoteStreamOf(withNote, 'box-2');
    expect(f1.result.blocks.length).toBe(1);
    expect(f1.result.blocks[0]?.footnoteId).toBe('fn-1');
    expect(lineText(f1.result.blocks[0]?.lines[0] ?? { parts: [] })).toContain('첫째');
    const f2 = footnoteStreamOf(withNote, 'box-3');
    expect(f2.result.blocks.length).toBe(1);
    expect(f2.result.blocks[0]?.footnoteId).toBe('fn-1');
    expect(f2.result.blocks[0]?.isContinuation).toBe(true);
    expect(f2.result.rule.widthMm).toBe(
      DEFAULT_FOOTNOTE_OPTIONS.continuationRuleAbove.widthMm,
    );
    expect(f1.result.carryOverOut).toBeDefined();

    expect(cellTextEngine(withNote, 'cf-ftr-c1').footnoteAreaResults).toEqual([]);
    for (const fragment of fragments) {
      expect(fragment.carryOverUnplaced).toBeUndefined();
    }
  });

  it('NF3 — carry overflows the body-exhausted last fragment and is reported as carryOverUnplaced', async () => {
    const bodies = ['b1', 'b2', 'b3', 'b4'].map((id) => makeRow(id, `본문 ${id}`, 10));
    const tableWith: TableData = {
      type: 'table',
      id: 'tbl',
      colWidths: [50, 50],
      footerRowCount: 1,
      children: [
        ...bodies,
        makeRow('ftr', ['푸터 본문 ', { content: '1', footnoteId: 'fn-1' }], 10, {
          heightMode: 'at-least',
          maxHeight: 14,
        }),
      ],
    };

    const engine = await buildDoc(
      buildBaseDoc(['box-1', 'box-2', 'box-3'], [42, 42, 42], tableWith, {
        footnotes: [
          {
            id: 'fn-1',
            content: Array.from({ length: 14 }, (_, i) => (i === 0 ? '각주 줄' : `\n각주 줄 ${i + 1}`)),
          },
        ],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
      }),
    );

    const fragments = engine.tableStoryResults[0]?.fragments ?? [];
    const lastFragment = fragments[fragments.length - 1];
    // 마지막 조각(본문 소진 — 수신 조각 부재)에서 carry가 이어지지 않으면 잔여는
    // 소실이 아니라 carryOverUnplaced로 검출되어야 한다(체인 절단 회귀 게이트).
    expect(lastFragment?.carryOverUnplaced?.footnoteIds).toEqual(['fn-1']);

    const f3 = footnoteStreamOf(engine, 'box-3');
    expect(f3.result.blocks[0]?.footnoteId).toBe('fn-1');
    expect(f3.result.blocks[0]?.isContinuation).toBe(true);
    // 하단 앵커 계약 — 마지막 스트림 블록의 하단은 프레임 콘텐츠 하단에 정확히 닿는다(NF1).
    const bottom = (f3.result.blocks[0]?.yMm ?? 0) + (f3.result.blocks[0]?.heightMm ?? 0);
    expect(Math.abs(bottom - 42)).toBeLessThanOrEqual(1e-6);
    expect(f3.result.carryOverOut).toBeDefined();
  });

  it('NF3b — carry left after the last frame is reported as carryOverUnplaced', async () => {
    const table: TableData = {
      type: 'table',
      id: 'tbl',
      colWidths: [50, 50],
      children: [
        makeRow('r0', ['본문 ', { content: '1', footnoteId: 'fn-1' }], 3, {
          heightMode: 'at-least',
        }),
      ],
    };

    const engine = await buildDoc(
      buildBaseDoc(['box-1'], [24], table, {
        footnotes: [
          {
            id: 'fn-1',
            content: [
              '첫 줄', '\n둘째 줄', '\n셋째 줄', '\n넷째 줄', '\n다섯째 줄',
              '\n여섯째 줄', '\n일곱째 줄', '\n여덟째 줄', '\n아홉째 줄',
            ],
          },
        ],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
      }),
    );

    const fragments = engine.tableStoryResults[0]?.fragments ?? [];
    expect(fragments.length).toBe(1);
    expect(fragments[0]?.carryOverUnplaced?.footnoteIds).toEqual(['fn-1']);
    expect(footnoteStreamOf(engine, 'box-1').result.carryOverOut).toBeDefined();
  });

  it('NF3 — each table story carries only its own notes (stream is story-scoped)', async () => {
    const makeStoryTable = (pfx: string, noteId: string): TableData => ({
      type: 'table',
      id: `tbl-${pfx}`,
      colWidths: [50, 50],
      footerRowCount: 1,
      children: [
        ...['b1', 'b2', 'b3', 'b4'].map((id) => makeRow(`${pfx}-${id}`, `본문 ${id}`, 10)),
        makeRow(
          `${pfx}-ftr`,
          ['푸터 본문 ', { content: '1', footnoteId: noteId }],
          10,
          { heightMode: 'at-least', maxHeight: 14 },
        ),
      ],
    });
    const tableA = makeStoryTable('a', 'fn-a');
    const tableB = makeStoryTable('b', 'fn-b');

    const engine = await buildDoc(
      {
        width: 250,
        height: 297,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.25 },
        textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
        pages: [1, 2, 3].map((i) => ({
          id: `p-${i}`,
          width: 250,
          height: 297,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.25 },
          textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
          children: [
            {
              type: 'frame' as const,
              id: `a${i}`,
              position: 'absolute' as const,
              left: 10,
              top: 10,
              width: 100,
              height: 42,
              children: i === 1 ? tableA : ([] as FrameData[]),
            },
            {
              type: 'frame' as const,
              id: `b${i}`,
              position: 'absolute' as const,
              left: 140,
              top: 10,
              width: 100,
              height: 42,
              children: i === 1 ? tableB : ([] as FrameData[]),
            },
          ],
        })),
        tableStories: [
          { id: 'ts-a', frameIds: ['a1', 'a2', 'a3'], table: tableA },
          { id: 'ts-b', frameIds: ['b1', 'b2', 'b3'], table: tableB },
        ],
        footnotes: [
          { id: 'fn-a', content: ['첫A 각주 줄', '\n둘째A 각주 줄'] },
          { id: 'fn-b', content: ['첫B 각주 줄', '\n둘째B 각주 줄'] },
        ],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
      } as DocumentData,
    );

    // 스토리 격리: A의 조각 프레임 스트림은 fn-a만, B는 fn-b만 소유한다.
    // fragment 0의 잔여(2mm)가 밴드 수용에 부족해 각주는 다음 조각(a2/b2)으로 이월된다.
    expect(fragmentTable(engine, 'a1').tableFootnoteArea).toBeUndefined();
    expect(footnoteStreamOf(engine, 'a2').result.blocks[0]?.footnoteId).toBe('fn-a');
    expect(fragmentTable(engine, 'b1').tableFootnoteArea).toBeUndefined();
    expect(footnoteStreamOf(engine, 'b2').result.blocks[0]?.footnoteId).toBe('fn-b');
    const allFragmentIndices = (engine.tableStoryResults ?? []).map((r) =>
      r.fragments.map((f) => f.masterRowIndices),
    );
    expect(allFragmentIndices).toEqual([
      [[0, 1, 2, 4], [3, 4], []],
      [[0, 1, 2, 4], [3, 4], []],
    ]);
  });

  it('WU-F8 — multiple overflowing notes chain individually (queue solver, multi-carry)', async () => {
    const table: TableData = {
      type: 'table',
      id: 'tbl',
      colWidths: [50, 50],
      children: [
        makeRow('r0', ['가나다 ', { content: '1', footnoteId: 'fn-1' }], 10),
        makeRow('r1', ['라마바 ', { content: '1', footnoteId: 'fn-2' }], 10),
      ],
    };

    const engine = await buildDoc(
      buildBaseDoc(['box-1', 'box-2'], [42, 42], table, {
        footnotes: [
          { id: 'fn-1', content: ['첫 줄', '\n둘째 줄', '\n셋째 줄', '\n넷째 줄', '\n다섯째 줄'] },
          { id: 'fn-2', content: ['첫B 줄', '\n둘째B 줄', '\n셋째B 줄', '\n넷째B 줄', '\n다섯째B 줄'] },
        ],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
      }),
    );

    // 단일 carry 계약 폐기(WU-F8) — 큐는 각주를 순서대로 처리하고, 큐 전체가
    // 프레임 잔여를 넘치면 본문 행을 양보해 프레임을 건너 각 주가 완전 배치된다(
    // 노트 우선 + 최후 본문 1행 가드). 단일 solver였다면 fn-2는 무단 소실됐을 것이다.
    expect(footnoteStreamOf(engine, 'box-1').result.blocks[0]?.footnoteId).toBe('fn-1');
    expect(footnoteStreamOf(engine, 'box-2').result.blocks[0]?.footnoteId).toBe('fn-2');
    for (const fragment of engine.tableStoryResults[0]?.fragments ?? []) {
      expect(fragment.carryOverUnplaced).toBeUndefined();
    }
  });

  it('NF-caret — a stream caret never parks on another footnote\'s empty line at the same display offset', async () => {
    const table: TableData = {
      type: 'table',
      id: 'tbl',
      colWidths: [50, 50],
      children: [
        makeRow('r0', ['가나다 ', { content: '1', footnoteId: 'fn-1' }], 10),
        makeRow('r1', ['라마바 ', { content: '2', footnoteId: 'fn-2' }], 10),
      ],
    };

    const engine = await buildDoc(
      buildBaseDoc(['box-1'], [60], table, {
        footnotes: [
          { id: 'fn-1', content: ['첫째줄', '\n', '\n셋째줄'] },
          { id: 'fn-2', content: ['가나다라마바사아자차카타파하'] },
        ],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
      }),
    );
    const streamTable = fragmentTable(engine, 'box-1');
    expect(footnoteStreamOf(engine, 'box-1').result.blocks.map((b) => b.footnoteId)).toEqual(['fn-1', 'fn-2']);

    const fn1Empty = enumerateTableFootnoteEmptyLines(streamTable, 'fn-1')[0];
    const own = enumerateTableFootnoteGlyphs(streamTable, 'fn-2').find(
      (g) => fn1Empty !== undefined && g.sourceOffset === fn1Empty.sourceOffset,
    );
    expect(fn1Empty).toBeDefined();
    expect(own).toBeDefined();
    if (!fn1Empty || !own) return;

    expect(getTableFootnoteCaretRect(streamTable, 'fn-2', fn1Empty.sourceOffset))
      .toEqual({ xMm: own.xMm, yMm: own.yMm, heightMm: own.lineMaxFontSizeMm });
  });

  it('NF2 — keepWithNext trailing block pops to the next fragment when the stream erodes the budget', async () => {
    const table: TableData = {
      type: 'table',
      id: 'tbl',
      colWidths: [50, 50],
      children: [
        makeRow('r0', ['블록 A ', { content: '1', footnoteId: 'fn-1' }], 12),
        makeRow('r1', '블록 B', 12, { keepWithNext: true }),
        makeRow('r2', '블록 C', 12),
      ],
    };

    const engine = await buildDoc(
      buildBaseDoc(['box-1', 'box-2'], [40, 40], table, {
        footnotes: [{ id: 'fn-1', content: ['첫째 줄', '\n둘째 줄'] }],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
      }),
    );

    // 스트림 침식으로 r2가 예산 밖으로 밀리고, 마지막 배정 블록 r1이 keepWithNext이면
    // r1도 r2와 함께 다음 조각으로 승격해야 한다(NF2 — keepWithNext 경계 스냅).
    // keepWithNext가 없으면 r1은 조각 0에 남는다(대조 케이스는 아래).
    expect(fragmentIndices(engine)).toEqual([[0], [1, 2]]);
    expect(footnoteStreamOf(engine, 'box-1').result.blocks[0]?.footnoteId).toBe('fn-1');
    expect(fragmentTable(engine, 'box-2').tableFootnoteArea).toBeUndefined();

    const noKeep = await buildDoc(
      buildBaseDoc(['box-1', 'box-2'], [40, 40], {
        type: 'table',
        id: 'tbl',
        colWidths: [50, 50],
        children: [makeRow('r0', ['블록 A ', { content: '1', footnoteId: 'fn-1' }], 12), makeRow('r1', '블록 B', 12), makeRow('r2', '블록 C', 12)],
      }, {
        footnotes: [{ id: 'fn-1', content: ['첫째 줄', '\n둘째 줄'] }],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
      }),
    );
    // 대조 — keepWithNext가 없으면 침식 경계가 그대로 조각 경계가 된다.
    expect(fragmentIndices(noKeep)).toEqual([[0, 1], [2]]);
  });

  it('NF2 — repeated footer rows never sit under the frame bottom stream (settled snap keeps band above table bottom)', async () => {
    const table: TableData = {
      type: 'table',
      id: 'tbl',
      colWidths: [50, 50],
      footerRowCount: 1,
      children: [
        makeRow('r0', '본문 일이삼사오육칠팔구십', 10),
        makeRow('r1', ['본문 이 ', { content: '1', footnoteId: 'fn-1' }], 10),
        makeRow('r2', '본문 삼일이삼사오육칠팔구십', 10),
        makeRow('ftr', '푸터 행', 10),
      ],
    };

    const engine = await buildDoc(
      buildBaseDoc(['box-1', 'box-2'], [42, 42], table, {
        footnotes: [{ id: 'fn-1', content: ['각주 본문 한 줄'] }],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
      }),
    );

    // 밴드가 푸터 반복 행을 덮는 것을 방지 — 스트림이 침식하면 행 예산은 표 전체
    // 하단(푸터 포함)이 밴드 상한 아래에 있도록 축소되고 밀린 행은 다음 조각으로 간다.
    expect(fragmentIndices(engine)).toEqual([[0, 1, 3], [2, 3]]);
    expect(engine.tableStoryResults[0]?.overflowRowCount).toBe(0);

    const stream = footnoteStreamOf(engine, 'box-1');
    const te = fragmentTable(engine, 'box-1');
    const tableBottom = (te.gridResolution?.rowHeights ?? []).reduce((a, b) => a + b, 0);
    const bandTop = Math.min(stream.result.ruleY, stream.result.blocks[0]?.yMm ?? stream.result.ruleY);
    expect(bandTop).toBeGreaterThanOrEqual(tableBottom - 1e-6);
    // 하단 앵커 계약 — 마지막 스트림 블록 하단은 프레임 콘텐츠 하단에 닿는다(NF1).
    const blockBottom = (stream.result.blocks[0]?.yMm ?? 0) + (stream.result.blocks[0]?.heightMm ?? 0);
    expect(Math.abs(blockBottom - 42)).toBeLessThanOrEqual(1e-6);
    expect(fragmentTable(engine, 'box-2').tableFootnoteArea).toBeUndefined();
  });

  it('NF4 — a standalone (non-story) table keeps the cell-local footnote band', async () => {
    const masterTable: TableData = {
      type: 'table',
      id: 'tbl',
      colWidths: [50, 50],
      children: [
        makeRow('r0', ['본문 한 줄 ', { content: '1', footnoteId: 'fn-1' }], 20, {
          heightMode: 'at-least',
        }),
      ],
    };

    const engine = await buildDoc(
      buildBaseDoc(['box-1'], [60], masterTable, {
        footnotes: [{ id: 'fn-1', content: ['각주 본문 한 줄'] }],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
      }, false),
    );

    expect(engine.tableStoryResults.length).toBe(0);
    const cell = cellTextEngine(engine, 'cf-r0-c1');
    expect(cell.footnoteAreaResults.length).toBeGreaterThan(0);
    expect(cell.footnoteAreaResults[0]?.occupiedHeightMm ?? 0).toBeGreaterThan(0);
    expect(cell.footnoteAreaResults[0]?.blocks[0]?.footnoteId).toBe('fn-1');
  });

  it('NF5 — the fragment frame footnote stream emits a print entry with rule and note chars', async () => {
    const table: TableData = {
      type: 'table',
      id: 'tbl',
      colWidths: [50, 50],
      children: [
        makeRow('r0', ['본문 한 줄 ', { content: '1', footnoteId: 'fn-1' }], 3, {
          heightMode: 'at-least',
        }),
      ],
    };

    const engine = await buildDoc(
      buildBaseDoc(['box-1'], [60], table, {
        footnotes: [{ id: 'fn-1', content: ['각주 본문 한 줄'] }],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
      }),
    );

    const entry = frameStreamPrintEntry(engine, 'box-1');
    expect(entry.data.type).toBe('text-frame');
    expect(entry.footnoteRules?.length).toBe(1);
    const noteText = (entry.chars ?? [])
      .map((c) => c.char)
      .join('');
    expect(noteText).toContain('각주');
    expect(entry.rect.x).toBeGreaterThanOrEqual(0);
  });

  it('WU-F3 — driver is skipped when footnote infra exists but table cells hold no note tokens', async () => {
    const rows = Array.from({ length: 4 }, (_, i) => makeRow(`r${i}`, `Row ${i}`, 10));
    const masterTable: TableData = { type: 'table', id: 'tbl', colWidths: [50, 50], children: rows };
    const makeDoc = (noteInSideFrame: boolean): DocumentData => ({
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [
        {
          id: 'p-1',
          width: 210,
          height: 297,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.25 },
          textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
          children: [
            {
              type: 'frame',
              id: 'box-1',
              position: 'absolute',
              left: 10,
              top: 10,
              width: 100,
              height: 60,
              children: masterTable,
            },
            {
              type: 'frame',
              id: 'side-1',
              position: 'absolute',
              left: 10,
              top: 80,
              width: 100,
              height: 30,
              children: {
                type: 'text-frame',
                id: 'side-tf',
                column: 1,
                gap: 0,
                content: noteInSideFrame ? ['본문 ', { content: '1', footnoteId: 'fn-1' }] : '본문',
              },
            },
          ],
        },
      ],
      tableStories: [{ id: 'ts-1', frameIds: ['box-1'], table: masterTable }],
      ...(noteInSideFrame && {
        footnotes: [{ id: 'fn-1', content: ['각주 본문 한 줄'] }],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
      }),
    } as DocumentData);

    let layoutCalls: unknown[] = [];
    const engine = await buildDoc(makeDoc(true), (e) => {
      layoutCalls = spyTableStoryRelayout(e);
    });

    expect(layoutCalls.length).toBe(1);
    expect(layoutCalls[0]).toBeUndefined();

    const without = await buildDoc(makeDoc(false));
    expect(engine.tableStoryResults).toEqual(without.tableStoryResults);

    const side = engine.findEngineById('side-tf');
    expect(side instanceof TextFrameEngine).toBe(true);
    if (side instanceof TextFrameEngine) {
      expect(side.footnoteAreaResults[0]?.blocks[0]?.footnoteId).toBe('fn-1');
    }
  });

  it('WU-F3 — removing a table footnote clears the frame stream and leaves committed engines', async () => {
    const makeTable = (withToken: boolean): TableData => ({
      type: 'table',
      id: 'tbl',
      colWidths: [50, 50],
      children: [
        makeRow(
          'r0',
          withToken ? ['본문 한 줄 ', { content: '1', footnoteId: 'fn-1' }] : '본문 한 줄 1',
          3,
          { heightMode: 'at-least' },
        ),
      ],
    });
    const makeDoc = (withToken: boolean): DocumentData => ({
      ...buildBaseDoc(['box-1'], [60], makeTable(withToken)),
      ...(withToken && {
        footnotes: [{ id: 'fn-1', content: ['각주 본문 한 줄'] }],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
      }),
    } as DocumentData);

    const engine = await buildDoc(makeDoc(true));
    expect(footnoteStreamOf(engine, 'box-1').result.occupiedHeightMm).toBeGreaterThan(0);

    engine.data = makeDoc(false);
    engine.layout();

    expect(() => engine.extractData).not.toThrow();
    expect(cellTextEngine(engine, 'cf-r0-c1').dirty).toBe(false);
    expect(cellTextEngine(engine, 'cf-r0-c1').footnoteAreaResults).toEqual([]);
    expect(fragmentTable(engine, 'box-1').tableFootnoteArea).toBeUndefined();
    const without = await buildDoc(makeDoc(false));
    expect(fragmentTableRowHeights(engine, 'box-1')).toEqual(
      fragmentTableRowHeights(without, 'box-1'),
    );
  });

  it('WU-F3 — commitTableStoryEdit (fragment cell edit commit) reinstalls the frame stream', async () => {
    const makeTable = (row1Text: string): TableData => ({
      type: 'table',
      id: 'tbl',
      colWidths: [50, 50],
      children: [
        makeRow('r0', ['본문 한 줄 ', { content: '1', footnoteId: 'fn-1' }], 3, {
          heightMode: 'at-least',
        }),
        makeRow('r1', row1Text, 10),
      ],
    });
    const base = buildBaseDoc(['box-1', 'box-2'], [30, 30], makeTable('두 번째 행'), {
      footnotes: [{ id: 'fn-1', content: ['각주 본문 한 줄'] }],
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
    });

    const engine = await buildDoc(base);
    expect(footnoteStreamOf(engine, 'box-1').result.blocks[0]?.footnoteId).toBe('fn-1');

    engine.commitTableStoryEdit('ts-1', (prev) => {
      const rows = prev.children ?? [];
      const row0 = rows[0];
      if (!row0) return prev;
      return { ...prev, children: [row0, makeRow('r1', '두 번째 행 편집됨', 10)] };
    });

    expect(footnoteStreamOf(engine, 'box-1').result.blocks[0]?.footnoteId).toBe('fn-1');
    expect(engine.tableStoryResults[0]?.fragments[0]?.carryOverUnplaced).toBeUndefined();
  });
});
