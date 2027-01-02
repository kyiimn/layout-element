import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DocumentEngine } from './document-engine';
import { PageEngine } from './page-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import { TableEngine } from './table-engine';
import { FrameEngine } from './frame-engine';
import { TableBorderStore } from './border-store';
import { partitionTableRows, buildTableFragmentData, stripRowFragmentIds } from './table-story-engine';
import type { DocumentData, TableData, TableRowData, TableBorders, BorderFace } from '../types';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FONT_BASE64 = readFileSync(
  resolve(__dirname, '../../examples/fonts/KMIBMyoungjo.ttf'),
).toString('base64');

const solidFace = (width = 0.2): BorderFace => ({ width, color: 'black', style: 'solid' });
const emptyFace = (): BorderFace => ({ width: 0, color: 'black', style: 'solid' });

const makeTextCell = (id: string, content: string) => ({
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
  text: string,
  height = 10,
  opts?: Partial<Pick<TableRowData, 'heightMode' | 'keepWithNext' | 'breakBefore' | 'maxHeight'>>,
): TableRowData => ({
  type: 'tr',
  id,
  height,
  ...opts,
  children: [makeTextCell(`${id}-c1`, text), makeTextCell(`${id}-c2`, `${text}-2`)],
});

const buildDoc = async (doc: DocumentData): Promise<DocumentEngine> => {
  const fonts = FontLoaderEngineImpl.create();
  await fonts.init([{ family: 'sans-serif', base64Data: FONT_BASE64 }]);
  const colors = ColorRegistryEngineImpl.create();
  colors.init({
    black: { c: 0, m: 0, y: 0, k: 255 },
  });
  const engine = DocumentEngine.create(doc, fonts, colors);
  const pageEngines = (doc.pages ?? []).map((page) => {
    const pe = PageEngine.create(page, fonts, colors);
    pe.layout(page.children ?? []);
    return pe;
  });
  engine.adoptPageEngines(pageEngines);
  engine.layout();
  return engine;
};

const makeBaseDoc = (
  frameHeights: number[],
  masterTable: TableData,
): DocumentData => ({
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
        type: 'frame',
        id: `tf-box-${i + 1}`,
        position: 'absolute',
        left: 10,
        top: 10,
        width: 100,
        height: h,
        children: i === 0 ? masterTable : [],
      },
    ],
  })),
  tableStories: [
    {
      id: 'ts-1',
      frameIds: frameHeights.map((_, i) => `tf-box-${i + 1}`),
      table: masterTable,
    },
  ],
});

describe('TableStoryEngine — multi-page table splitting & header/footer repeat', () => {
  it('splits 10 rows across 3 pages cleanly with zero overflow', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => makeRow(`r${i}`, `Row ${i}`, 10));
    const masterTable: TableData = {
      type: 'table',
      id: 'master-tbl',
      colWidths: [50, 50],
      children: rows,
    };

    const doc = await buildDoc(makeBaseDoc([40, 40, 40], masterTable));
    const res = doc.tableStoryResults[0]!;
    expect(res.overflowRowCount).toBe(0);
    expect(res.oversetAtFrameId).toBeUndefined();
    expect(res.fragments.map((f) => f.masterRowIndices)).toEqual([
      [0, 1, 2, 3],
      [4, 5, 6, 7],
      [8, 9],
    ]);

    // Verify Page 2 TableEngine has rows 4..7
    const p2Table = doc.pageEngines[1]!.findFrameEngineById('tf-box-2')!.contentElement as TableEngine;
    expect(p2Table.rowEngines.map((r) => r.id)).toEqual(['r4', 'r5', 'r6', 'r7']);
  });

  it('repeats header and footer rows on every fragment and slices borders accurately', async () => {
    const rows: TableRowData[] = [
      makeRow('hdr', 'Header', 10),
      makeRow('b1', 'Body 1', 10),
      makeRow('b2', 'Body 2', 10),
      makeRow('b3', 'Body 3', 10),
      makeRow('b4', 'Body 4', 10),
      makeRow('ftr', 'Footer', 10),
    ];
    // 6 rows, 2 cols -> h: 7x2, v: 6x3
    const borders: TableBorders = {
      h: [
        [solidFace(0.5), solidFace(0.5)], // top outer
        [solidFace(0.3), solidFace(0.3)], // hdr-b1
        [emptyFace(), emptyFace()],
        [emptyFace(), emptyFace()],
        [emptyFace(), emptyFace()],
        [solidFace(0.2), solidFace(0.2)], // b4-ftr
        [solidFace(0.5), solidFace(0.5)], // bottom outer
      ],
      v: Array.from({ length: 6 }, () => [solidFace(0.4), emptyFace(), solidFace(0.4)]),
    };

    const masterTable: TableData = {
      type: 'table',
      id: 'tbl-hf',
      colWidths: [50, 50],
      headerRowCount: 1,
      footerRowCount: 1,
      borders,
      children: rows,
    };

    // Frame budget 40mm - 10(hdr) - 10(ftr) = 20mm body (2 body rows per page)
    const doc = await buildDoc(makeBaseDoc([40, 40], masterTable));
    const res = doc.tableStoryResults[0]!;
    expect(res.overflowRowCount).toBe(0);
    expect(res.fragments[0]!.masterRowIndices).toEqual([0, 1, 2, 5]);
    expect(res.fragments[1]!.masterRowIndices).toEqual([0, 3, 4, 5]);

    // Check sliced borders on Page 2 fragment (rows [0, 3, 4, 5])
    const p2Table = doc.pageEngines[1]!.findFrameEngineById('tf-box-2')!.contentElement as TableEngine;
    const p2Borders = p2Table.borderStore!.toTableBorders();
    // Top outer border preserved (0.5mm)
    expect(p2Borders.h[0]![0]!.width).toBeCloseTo(0.5, 4);
    // Header <-> b3 disjoint boundary preserves header's bottom 0.3mm
    expect(p2Borders.h[1]![0]!.width).toBeCloseTo(0.3, 4);
    // b4 <-> Footer consecutive boundary preserves 0.2mm
    expect(p2Borders.h[3]![0]!.width).toBeCloseTo(0.2, 4);
    // Bottom outer border preserved (0.5mm)
    expect(p2Borders.h[4]![0]!.width).toBeCloseTo(0.5, 4);
  });

  it('keeps rowspan > 1 blocks and keepWithNext rows together, and prevents infinite loop on oversized row', async () => {
    const rows: TableRowData[] = [
      makeRow('r0', 'Normal 0', 10),
      makeRow('r1', 'KeepNext 1', 10, { keepWithNext: true }),
      makeRow('r2', 'Target 2', 10),
      {
        type: 'tr',
        id: 'r3',
        height: 10,
        children: [{ ...makeTextCell('r3-span', 'Span 2 rows'), rowspan: 2 }, makeTextCell('r3-c2', 'R3')],
      },
      { type: 'tr', id: 'r4', height: 10, children: [makeTextCell('r4-c2', 'R4')] },
    ];
    const masterTable: TableData = {
      type: 'table',
      id: 'tbl-keep',
      colWidths: [50, 50],
      children: rows,
    };

    // Frame 1 = 20mm: r0 + r1 fit, but r1 has keepWithNext and r2 doesn't fit -> r1 moves to Frame 2!
    // Frame 2 = 30mm: r1 + r2 fit (20mm), r3+r4 (20mm) doesn't fit -> r3+r4 moves together to Frame 3!
    const doc = await buildDoc(makeBaseDoc([20, 30, 30], masterTable));
    const res = doc.tableStoryResults[0]!;
    expect(res.fragments.map((f) => f.masterRowIndices)).toEqual([
      [0],
      [1, 2],
      [3, 4],
    ]);

    // Oversized single row (35mm in 20mm frame) places without infinite loop & flags overset
    const bigTable: TableData = {
      type: 'table',
      id: 'tbl-big',
      colWidths: [100],
      children: [makeRow('big', 'Huge', 35)],
    };
    const bigDoc = await buildDoc(makeBaseDoc([20], bigTable));
    expect(bigDoc.tableStoryResults[0]!.fragments[0]!.isOverset).toBe(true);
    expect(bigDoc.tableStoryResults[0]!.oversetAtFrameId).toBe('tf-box-1');
  });

  it('pushes rows forward when page 1 row auto-grows and pulls them back on commitTableStoryEdit', async () => {
    const masterTable: TableData = {
      type: 'table',
      id: 'tbl-flow',
      colWidths: [50, 50],
      children: [
        makeRow('r0', '짧은 글', 10, { heightMode: 'at-least' }),
        makeRow('r1', 'Row 1', 10),
        makeRow('r2', 'Row 2', 10),
      ],
    };

    // Frame 1 = 30mm, Frame 2 = 30mm -> initially all 3 rows fit on Page 1
    const doc = await buildDoc(makeBaseDoc([30, 30], masterTable));
    expect(doc.tableStoryResults[0]!.fragments[0]!.masterRowIndices).toEqual([0, 1, 2]);
    expect(doc.tableStoryResults[0]!.fragments[1]!.masterRowIndices).toEqual([]);

    // Edit r0 to 4 lines (19mm -> > 10mm, so r0+r1 = 29mm fits, r2 pushes to Page 2!)
    const pushRes = doc.commitTableStoryEdit('ts-1', (prev) => ({
      ...prev,
      children: prev.children!.map((row, idx) =>
        idx === 0 ? makeRow('r0', '1\n2\n3\n4', 10, { heightMode: 'at-least' }) : row,
      ),
    }));
    expect(pushRes[0]!.fragments[0]!.masterRowIndices).toEqual([0, 1]);
    expect(pushRes[0]!.fragments[1]!.masterRowIndices).toEqual([2]);

    // Shorten r0 back -> r2 pulls back onto Page 1!
    const pullRes = doc.commitTableStoryEdit('ts-1', (prev) => ({
      ...prev,
      children: prev.children!.map((row, idx) =>
        idx === 0 ? makeRow('r0', '짧음', 10, { heightMode: 'at-least' }) : row,
      ),
    }));
    expect(pullRes[0]!.fragments[0]!.masterRowIndices).toEqual([0, 1, 2]);
    expect(pullRes[0]!.fragments[1]!.masterRowIndices).toEqual([]);
  });

  it('preserves master table across multiple layout() calls even when story.table is omitted', async () => {
    const rows = Array.from({ length: 6 }, (_, i) => makeRow(`r${i}`, `Row ${i}`, 10));
    const masterTable: TableData = {
      type: 'table',
      id: 'master-omitted',
      colWidths: [50, 50],
      headerRowCount: 1,
      children: rows,
    };

    const docData = makeBaseDoc([30, 30], masterTable);
    docData.tableStories = [{ id: 'ts-omit', frameIds: ['tf-box-1', 'tf-box-2'] }];

    const doc = await buildDoc(docData);
    // Page 1: hdr(10) + r1(10) + r2(10) = 30mm; Page 2: hdr(10) + r3(10) + r4(10) = 30mm; r5 overflows
    expect(doc.tableStoryResults[0]!.fragments.map((f) => f.masterRowIndices)).toEqual([
      [0, 1, 2],
      [0, 3, 4],
    ]);
    expect(doc.tableStoryResults[0]!.overflowRowCount).toBe(1);

    // Second layout() must produce the exact same split (master rows & headerRowCount not lost!)
    doc.layout();
    expect(doc.tableStoryResults[0]!.fragments.map((f) => f.masterRowIndices)).toEqual([
      [0, 1, 2],
      [0, 3, 4],
    ]);
    expect(doc.tableStoryResults[0]!.overflowRowCount).toBe(1);

    // extractData 호출 시 마스터 표(6행 + headerRowCount)가 유실 없이 보존되어야 함
    const extracted = doc.extractData;
    const extractedStory = extracted.tableStories?.[0];
    expect(extractedStory?.table?.children).toHaveLength(6);
    expect(extractedStory?.table?.headerRowCount).toBe(1);
  });

  it('forces next frame break on breakBefore: "frame" rows', () => {
    const rows: TableRowData[] = [
      makeRow('r0', 'Row 0', 10),
      { ...makeRow('r1', 'Row 1', 10), breakBefore: 'frame' },
      makeRow('r2', 'Row 2', 10),
    ];
    const master: TableData = { type: 'table', id: 't-break', colWidths: [50, 50], children: rows };
    const result = partitionTableRows(master, [10, 10, 10], [], [50, 50]);

    expect(result.fragments[0]!.masterRowIndices).toEqual([0]);
    expect(result.fragments[1]!.masterRowIndices).toEqual([1, 2]);
    expect(result.overflowRowCount).toBe(0);
  });

  it('reverse-maps 2nd-page fragment edits back to master table and re-distributes chain', async () => {
    const rows: TableRowData[] = [
      makeRow('r0', 'Header', 10),
      makeRow('r1', 'Body 1', 12),
      makeRow('r2', 'Body 2', 12),
      { ...makeRow('r3', 'Body 3', 10), heightMode: 'at-least' },
      makeRow('r4', 'Body 4', 10),
    ];
    const masterTable: TableData = {
      type: 'table',
      id: 'master-rev',
      colWidths: [50, 50],
      headerRowCount: 1,
      children: rows,
    };

    // Frame 1: 35mm (Header 10 + r1 12 + r2 12 = 34mm)
    // Frame 2: 35mm (Header 10 + r3 10 + r4 10 = 30mm)
    // Frame 3: 35mm (empty initially)
    const doc = await buildDoc(makeBaseDoc([35, 35, 35], masterTable));
    expect(doc.tableStoryResults[0]!.fragments.map((f) => f.masterRowIndices)).toEqual([
      [0, 1, 2],
      [0, 3, 4],
      [],
    ]);

    // 2페이지 조각(tf-box-2)의 셀 매핑 검증 (local row 1 => master row 3)
    const f2 = doc.findEngineById('tf-box-2') as FrameEngine;
    const f2Table = f2.childEngines.find((e): e is TableEngine => e instanceof TableEngine)!;
    const f2CellFrameId = f2Table.rowEngines[1]!.cellEngines[0]!.frameEngine!.data.id!;
    const mapping = doc.getFragmentCellMapping(f2CellFrameId);
    expect(mapping).toEqual({
      storyKey: 'ts-1',
      frameId: 'tf-box-2',
      fragmentIndex: 1,
      masterRowIndex: 3,
      masterColIndex: 0,
    });

    // 2페이지 조각(tf-box-2)의 r3(로컬 행 1)에 긴 텍스트를 입력해 20mm 이상으로 확장 후 syncTableStoryFromFragment 호출
    const fragData = f2Table.extractData;
    const updatedFrag: TableData = {
      ...fragData,
      children: (fragData.children ?? []).map((tr, idx) =>
        idx === 1
          ? {
              ...tr,
              children: [
                {
                  ...tr.children[0]!,
                  children: [
                    {
                      type: 'frame',
                      id: f2CellFrameId,
                      position: 'absolute',
                      left: 0,
                      top: 0,
                      width: 50,
                      height: 10,
                      children: {
                        type: 'text-frame' as const,
                        id: `${f2CellFrameId}-tf`,
                        content: '1\n2\n3\n4\n5\n6\n7',
                        column: 1,
                        gap: 0,
                      },
                    },
                  ],
                },
                tr.children[1]!,
              ],
            }
          : tr,
      ),
    };

    const synced = doc.syncTableStoryFromFragment('tf-box-2', updatedFrag);
    // Frame 2 budget(35) - Header(10) = 25mm; r3 expands to > 20mm so r4(10mm) pushes forward to Frame 3!
    expect(synced[0]!.fragments.map((f) => f.masterRowIndices)).toEqual([
      [0, 1, 2],
      [0, 3],
      [0, 4],
    ]);
    // 마스터 데이터(extractData)의 row 3도 업데이트되어 있어야 함
    const extractedMasterRows = doc.extractData.tableStories?.[0]?.table?.children;
    expect(extractedMasterRows).toHaveLength(5);
    const tf = extractedMasterRows?.[3]?.children[0]?.children[0]?.children;
    expect(tf && !Array.isArray(tf) && 'content' in tf ? tf.content : undefined).toBe('1\n2\n3\n4\n5\n6\n7');
  });

  it('reverse-maps border edits and strips ::frag:N IDs from repeated header/footer rows', async () => {
    const masterData: TableData = {
      type: 'table',
      id: 'tbl-b',
      rowSizing: 'natural',
      headerRowCount: 1,
      colWidths: [50, 50],
      borders: {
        h: [
          [solidFace(0.2), solidFace(0.2)],
          [solidFace(0.2), solidFace(0.2)],
          [solidFace(0.2), solidFace(0.2)],
          [solidFace(0.2), solidFace(0.2)],
        ],
        v: [
          [solidFace(0.2), solidFace(0.2), solidFace(0.2)],
          [solidFace(0.2), solidFace(0.2), solidFace(0.2)],
          [solidFace(0.2), solidFace(0.2), solidFace(0.2)],
        ],
      },
      children: [
        makeRow('rh', 'H0', 10),
        makeRow('r1', 'A1', 10),
        makeRow('r2', 'A2', 10),
      ],
    };
    const doc = await buildDoc(makeBaseDoc([22, 30], masterData));

    const f2Table = (doc.findEngineById('tf-box-2') as FrameEngine).childEngines.find(
      (e): e is TableEngine => e instanceof TableEngine,
    )!;
    const f2Data = f2Table.extractData;
    // 조각 2의 반복 헤더(localR=0) 셀 id에 ::frag:1이 붙어 있음 확인
    expect(f2Data.children?.[0]?.children[0]?.id).toContain('::frag:1');

    // 조각 2에서 본문 행(localR=1 -> masterRow 2)의 상단 보더를 1.5mm로 수정하고, 반복 헤더 텍스트도 수정
    const editedH = (f2Data.borders?.h ?? []).map((row) => row.map((face) => ({ ...face })));
    if (editedH[1]?.[0]) {
      editedH[1][0] = solidFace(1.5);
    }
    const editedRows = (f2Data.children ?? []).map((tr, idx) => {
      if (idx !== 0) return tr;
      const td0 = tr.children[0]!;
      const cf0 = td0.children[0]!;
      const tf0 = cf0.children as { type: 'text-frame'; id?: string; content?: string; column: number; gap: number };
      return {
        ...tr,
        children: [
          {
            ...td0,
            children: [
              {
                ...cf0,
                children: { ...tf0, content: 'H0-EDITED' },
              },
            ],
          },
          tr.children[1]!,
        ],
      };
    });

    doc.syncTableStoryFromFragment('tf-box-2', {
      ...f2Data,
      ...(f2Data.borders ? { borders: { ...f2Data.borders, h: editedH } } : {}),
      children: editedRows,
    });

    const masterTable = doc.extractData.tableStories?.[0]?.table;
    // 1. 반복 헤더의 tr/td/frame/text-frame ID에서 ::frag:1이 제거되어 마스터 원본과 충돌하지 않아야 함
    const masterHeaderRow = masterTable?.children?.[0];
    expect(masterHeaderRow?.id).toBe('rh');
    expect(masterHeaderRow?.children[0]?.id).not.toContain('::frag:');
    expect(masterHeaderRow?.children[0]?.children[0]?.id).not.toContain('::frag:');
    const masterHeaderTf = masterHeaderRow?.children[0]?.children[0]?.children;
    if (masterHeaderTf && !Array.isArray(masterHeaderTf)) {
      expect(masterHeaderTf.id).not.toContain('::frag:');
      expect('content' in masterHeaderTf ? masterHeaderTf.content : undefined).toBe('H0-EDITED');
    }
    // 2. 조각 2에서 수정한 보더가 마스터 row 2 상단 h[2][0]에 역매핑되어야 함
    expect(masterTable?.borders?.h?.[2]?.[0]?.width).toBeCloseTo(1.5, 4);
  });

  it('synchronizes column count changes from a fragment to non-fragment master rows without border dimension errors', async () => {
    const rows: TableRowData[] = Array.from({ length: 4 }, (_, i) => makeRow(`r${i}`, `R${i}`, 12));
    const doc = await buildDoc(
      makeBaseDoc([26, 26], {
        type: 'table',
        id: 't-col-master',
        rowSizing: 'natural',
        colWidths: [50, 50],
        borders: {
          h: Array.from({ length: 5 }, () => [solidFace(0.5), solidFace(0.5)]),
          v: Array.from({ length: 4 }, () => [solidFace(0.5), solidFace(0.5), solidFace(0.5)]),
        },
        children: rows,
      }),
    );

    const frag1Table = (doc.findEngineById('tf-box-1') as FrameEngine).contentElement as TableEngine;
    const frag1Data = frag1Table.extractData;
    const widenedRows = (frag1Data.children ?? []).map((tr) => ({
      ...tr,
      children: [...tr.children, { type: 'td' as const, children: [] }],
    }));

    doc.syncTableStoryFromFragment('tf-box-1', {
      ...frag1Data,
      colWidths: [34, 33, 33],
      borders: {
        h: Array.from({ length: widenedRows.length + 1 }, () => [
          solidFace(0.5),
          solidFace(0.5),
          solidFace(0.5),
        ]),
        v: Array.from({ length: widenedRows.length }, () => [
          solidFace(0.5),
          solidFace(0.5),
          solidFace(0.5),
          solidFace(0.5),
        ]),
      },
      children: widenedRows,
    });

    const masterTable = doc.extractData.tableStories?.[0]?.table;
    expect(masterTable?.colWidths).toEqual([34, 33, 33]);
    expect(masterTable?.children?.every((r) => r.children.length === 3)).toBe(true);
    expect(masterTable?.borders?.h?.[0]?.length).toBe(3);
    expect(masterTable?.borders?.v?.[0]?.length).toBe(4);
  });

  it('syncs headerRowCount and footerRowCount edits from a fragment back to master', async () => {
    const masterData: TableData = {
      type: 'table',
      id: 'tbl-hdr-sync',
      rowSizing: 'natural',
      headerRowCount: 1,
      colWidths: [50, 50],
      children: [
        makeRow('r0', 'H0', 10),
        makeRow('r1', 'B1', 10),
        makeRow('r2', 'B2', 10),
        makeRow('r3', 'F0', 10),
      ],
    };
    const doc = await buildDoc(makeBaseDoc([32, 32], masterData));

    const frag1Table = (doc.findEngineById('tf-box-1') as FrameEngine).contentElement as TableEngine;
    const frag1Data = frag1Table.extractData;
    expect(frag1Data.headerRowCount).toBe(1);

    // Update headerRowCount to 0 and footerRowCount to 1 on the fragment
    const synced = doc.syncTableStoryFromFragment('tf-box-1', {
      ...frag1Data,
      headerRowCount: undefined,
      footerRowCount: 1,
    });
    const updatedMaster = doc.extractData.tableStories?.[0]?.table;
    expect(updatedMaster?.headerRowCount).toBeUndefined();
    expect(updatedMaster?.footerRowCount).toBe(1);
    // All fragments now repeat footer row 3 without repeating header row 0
    expect(synced[0]!.fragments.map((f) => f.masterRowIndices)).toEqual([
      [0, 1, 3],
      [2, 3],
    ]);
  });

  it('preserves header edits and strips ::frag:N IDs even when fragment row count changes', async () => {
    const masterData: TableData = {
      type: 'table',
      id: 'tbl-hdr-row-count-change',
      rowSizing: 'natural',
      headerRowCount: 1,
      colWidths: [50, 50],
      children: [
        makeRow('rh', 'H0', 10),
        makeRow('r1', 'B1', 10),
        makeRow('r2', 'B2', 10),
      ],
    };
    const doc = await buildDoc(makeBaseDoc([22, 40], masterData));

    const frag2Table = (doc.findEngineById('tf-box-2') as FrameEngine).contentElement as TableEngine;
    const frag2Data = frag2Table.extractData;
    const frag2Rows = [...(frag2Data.children ?? [])];
    const headerTd0 = frag2Rows[0]!.children[0]!;
    const headerCf0 = headerTd0.children[0]!;
    const headerTf0 = headerCf0.children as { type: 'text-frame'; id?: string; content?: string; column: number; gap: number };
    const updatedHeaderRow = {
      ...frag2Rows[0]!,
      children: [
        {
          ...headerTd0,
          children: [{ ...headerCf0, children: { ...headerTf0, content: 'H0-WITH-INSERT' } }],
        },
        frag2Rows[0]!.children[1]!,
      ],
    };

    doc.syncTableStoryFromFragment('tf-box-2', {
      ...frag2Data,
      children: [updatedHeaderRow, frag2Rows[1]!, makeRow('r-new', 'B3', 10)],
    });

    const masterRows = doc.extractData.tableStories?.[0]?.table?.children ?? [];
    expect(masterRows).toHaveLength(4);
    expect(masterRows[0]?.id).toBe('rh');
    const masterHeaderTf = masterRows[0]?.children[0]?.children[0]?.children;
    expect(masterHeaderTf && !Array.isArray(masterHeaderTf) && 'content' in masterHeaderTf ? masterHeaderTf.content : undefined).toBe('H0-WITH-INSERT');
    expect(JSON.stringify(masterRows[0])).not.toContain('::frag:');
  });

  it('backtracks chained keepWithNext rows together without splitting them across frames', () => {
    const rows: TableRowData[] = [
      makeRow('r0', 'Row 0', 10),
      { ...makeRow('r1', 'Chain 1', 10), keepWithNext: true },
      { ...makeRow('r2', 'Chain 2', 10), keepWithNext: true },
      makeRow('r3', 'Chain 3 (overflows frame 1)', 10),
    ];
    const master: TableData = { type: 'table', id: 't-chain-kwn', colWidths: [50, 50], children: rows };
    // Frame 1 fits 30mm (r0+r1+r2), r3 overflows. Since r2.keepWithNext & r1.keepWithNext,
    // both r1 and r2 must move together with r3 into Frame 2, leaving only r0 on Frame 1.
    const result = partitionTableRows(master, [10, 10, 10, 10], [], [30, 40]);

    expect(result.fragments[0]!.masterRowIndices).toEqual([0]);
    expect(result.fragments[1]!.masterRowIndices).toEqual([1, 2, 3]);
    expect(result.overflowRowCount).toBe(0);
  });

  it('scopes and strips ::frag:N IDs recursively inside nested tables of repeated header rows', () => {
    const nestedTable: TableData = {
      type: 'table',
      id: 'nested-tbl',
      colWidths: [20],
      children: [makeRow('nested-r0', 'Nested', 8)],
    };
    const headerWithNested: TableRowData = {
      type: 'tr',
      id: 'rh-nested',
      height: 10,
      children: [
        {
          type: 'td',
          id: 'rh-nested-td0',
          children: [
            {
              type: 'frame',
              id: 'rh-nested-cf0',
              position: 'absolute',
              left: 0,
              top: 0,
              width: 40,
              height: 10,
              children: nestedTable,
            },
          ],
        },
        makeRow('rh-tmp', 'H1', 10).children[1]!,
      ],
    };
    const master: TableData = {
      type: 'table',
      id: 'tbl-nested-hdr',
      headerRowCount: 1,
      colWidths: [50, 50],
      children: [headerWithNested, makeRow('b0', 'B0', 15), makeRow('b1', 'B1', 15)],
    };
    const store = TableBorderStore.create(3, 2, master.borders);
    const { fragments } = partitionTableRows(master, [10, 15, 15], [], [25, 25]);
    expect(fragments).toHaveLength(2);

    const frag1 = buildTableFragmentData(master, fragments[1]!, store, [10, 15, 15]);
    const scopedHeader = frag1.tableData.children![0]!;
    const serializedScoped = JSON.stringify(scopedHeader);
    expect(serializedScoped).toContain('nested-tbl::frag:1');
    expect(serializedScoped).toContain('nested-r0::frag:1');
    expect(serializedScoped).toContain('td-nested-r0-c1::frag:1');
    expect(serializedScoped).toContain('tf-nested-r0-c1::frag:1');

    const stripped = stripRowFragmentIds(scopedHeader);
    expect(JSON.stringify(stripped)).not.toContain('::frag:');
    expect(JSON.stringify(stripped)).toBe(JSON.stringify(headerWithNested));
  });

  it('reports oversetAtFrameId when an intermediate fragment is overset even if later fragments fit', async () => {
    const masterTable: TableData = {
      type: 'table',
      id: 'tbl-mid-overset',
      colWidths: [100],
      children: [
        makeRow('r0-giant', 'Giant Row', 35),
        makeRow('r1-fits', 'Normal Row', 10),
      ],
    };
    const doc = await buildDoc(makeBaseDoc([20, 30], masterTable));
    const res = doc.tableStoryResults[0]!;
    expect(res.fragments[0]!.isOverset).toBe(true);
    expect(res.fragments[1]!.isOverset).toBe(false);
    expect(res.overflowRowCount).toBe(0);
    expect(res.oversetAtFrameId).toBe('tf-box-1');
  });

  it('preserves updated headerRowCount and footerRowCount when rows are inserted in header/footer on a fragment', async () => {
    const masterData: TableData = {
      type: 'table',
      id: 'tbl-hdr-insert',
      rowSizing: 'natural',
      headerRowCount: 1,
      footerRowCount: 1,
      colWidths: [50, 50],
      children: [
        makeRow('rh0', 'H0', 10),
        makeRow('rb0', 'B0', 10),
        makeRow('rb1', 'B1', 10),
        makeRow('rf0', 'F0', 10),
      ],
    };
    const doc = await buildDoc(makeBaseDoc([45, 45], masterData));
    const frag1Table = (doc.findEngineById('tf-box-1') as FrameEngine).contentElement as TableEngine;
    const frag1Data = frag1Table.extractData;
    const frag1Rows = [...(frag1Data.children ?? [])];

    // Insert a row before the first body row (inside header region) and before footer
    const extraHeaderRow = makeRow('rh-new', 'H1', 10);
    doc.syncTableStoryFromFragment('tf-box-1', {
      ...frag1Data,
      // Caller (e.g. TableStructureEditor) still has old headerRowCount: 1
      headerRowCount: 1,
      footerRowCount: 1,
      children: [frag1Rows[0]!, extraHeaderRow, frag1Rows[1]!, frag1Rows[2]!, frag1Rows[3]!],
    });

    const updatedMaster = doc.extractData.tableStories?.[0]?.table;
    expect(updatedMaster?.headerRowCount).toBe(2);
    expect(updatedMaster?.children?.length).toBe(5);
  });

  it('NW-04: prunes deleted table story keys from _masterTableByStoryKey so re-added id uses fresh head table', async () => {
    const tableA1: TableData = { type: 'table', id: 'tbl-a1', colWidths: [50, 50], children: [makeRow('a1', 'OldA', 10)] };
    const tableB: TableData = { type: 'table', id: 'tbl-b', colWidths: [50, 50], children: [makeRow('b1', 'B1', 10)] };
    const baseData: DocumentData = {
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
            { type: 'frame', id: 'box-a', position: 'absolute', left: 10, top: 10, width: 100, height: 40, children: tableA1 },
            { type: 'frame', id: 'box-b', position: 'absolute', left: 10, top: 60, width: 100, height: 40, children: tableB },
          ],
        },
      ],
      tableStories: [
        { id: 'ts-a', frameIds: ['box-a'], table: tableA1 },
        { id: 'ts-b', frameIds: ['box-b'], table: tableB },
      ],
    };

    const doc = await buildDoc(baseData);
    expect(doc.tableStoryResults).toHaveLength(2);

    // Delete ts-a while keeping ts-b
    doc.data = {
      ...baseData,
      tableStories: [{ id: 'ts-b', frameIds: ['box-b'], table: tableB }],
    };
    doc.layout();

    // Re-add ts-a WITHOUT story.table, while box-a now holds a brand-new table
    const tableA2: TableData = { type: 'table', id: 'tbl-a2', colWidths: [50, 50], children: [makeRow('a2', 'NewA', 10), makeRow('a3', 'NewA2', 10)] };
    const page1 = doc.pageEngines[0]!;
    page1.layout([
      { type: 'frame', id: 'box-a', position: 'absolute', left: 10, top: 10, width: 100, height: 40, children: tableA2 },
      { type: 'frame', id: 'box-b', position: 'absolute', left: 10, top: 60, width: 100, height: 40, children: tableB },
    ]);
    doc.data = {
      ...baseData,
      tableStories: [
        { id: 'ts-a', frameIds: ['box-a'] },
        { id: 'ts-b', frameIds: ['box-b'], table: tableB },
      ],
    };
    doc.layout();

    const masterA = doc.extractData.tableStories?.find((s) => s.id === 'ts-a')?.table;
    expect(masterA?.id).toBe('tbl-a2');
    expect(masterA?.children).toHaveLength(2);
  });
});
