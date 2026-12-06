import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DocumentEngine } from './document-engine';
import { PageEngine } from './page-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import type { TableEngine } from './table-engine';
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
});
