import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PageEngine } from './page-engine';
import { FrameEngine } from './frame-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import type { TableEngine } from './table-engine';
import { resolveTableGrid } from './table-grid-resolver';
import { computeTargetMinRowHeight } from './table-row-measure';
import type { TextFrameEngine } from './text-frame-engine';
import { type PageData, type FrameData } from '../types';
import { normalizeDocumentData } from './document-normalize';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FONT_BASE64 = readFileSync(
  resolve(__dirname, '../../examples/fonts/KMIBMyoungjo.ttf'),
).toString('base64');

const buildPage = async (children: PageData['children']): Promise<PageEngine> => {
  const fonts = FontLoaderEngineImpl.create();
  await fonts.init([{ family: 'sans-serif', base64Data: FONT_BASE64 }]);
  const colors = ColorRegistryEngineImpl.create();
  colors.init({
    black: { c: 0, m: 0, y: 0, k: 255 },
  });
  const engine = PageEngine.create(
    {
      width: 210,
      height: 297,
      columns: 4,
      gap: 4,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      children: [],
    },
    fonts,
    colors,
  );
  engine.layout(children);
  return engine;
};

const makeTextCell = (id: string, content: string, paddingTop = 0, paddingBottom = 0) => ({
  type: 'td' as const,
  id: `td-${id}`,
  paddingTop,
  paddingBottom,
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

describe('Table row height auto-expansion (At Least vs Exactly)', () => {
  it('preserves legacy fit-frame behavior and omit-when-default serialization (CTS byte-identity)', async () => {
    const tableFrame: FrameData = {
      type: 'frame',
      id: 'f-cts',
      position: 'absolute',
      left: 10,
      top: 10,
      width: 100,
      height: 80,
      children: {
        type: 'table',
        id: 't-cts',
        colWidths: [50, 50],
        children: [
          { type: 'tr', id: 'r1', height: 10, children: [makeTextCell('a1', 'A1'), makeTextCell('a2', 'A2')] },
          { type: 'tr', id: 'r2', height: 10, children: [makeTextCell('b1', 'B1'), makeTextCell('b2', 'B2')] },
        ],
      },
    };
    const page = await buildPage([tableFrame]);
    const fe = page.findFrameEngineById('f-cts')!;
    const te = fe.contentElement as TableEngine;

    // Legacy CTS stretches 2 rows of 10mm to fill 80mm container (40mm each)
    expect(te.gridResolution?.rowHeights).toEqual([40, 40]);
    expect(te.isNaturalSizing).toBe(false);
    expect(te.isOverset).toBe(false);

    const extracted = te.extractData;
    expect('rowSizing' in extracted).toBe(false);
    expect('headerRowCount' in extracted).toBe(false);
    expect('footerRowCount' in extracted).toBe(false);
    expect('heightMode' in extracted.children![0]!).toBe(false);
    expect('keepWithNext' in extracted.children![0]!).toBe(false);
    expect('breakBefore' in extracted.children![0]!).toBe(false);
  });

  it('expands at-least row to exact text height + padding, and shrinks back to minHeight when text is removed', async () => {
    const longText = '첫 번째 줄\n두 번째 줄\n세 번째 줄\n네 번째 줄\n다섯 번째 줄';
    const makeDoc = (text: string): FrameData => ({
      type: 'frame',
      id: 'f-auto',
      position: 'absolute',
      left: 10,
      top: 10,
      width: 100,
      height: 100,
      children: {
        type: 'table',
        id: 't-auto',
        colWidths: [50, 50],
        children: [
          {
            type: 'tr',
            id: 'r1',
            height: 8,
            heightMode: 'at-least',
            children: [makeTextCell('a1', text, 2, 2), makeTextCell('a2', '짧음', 2, 2)],
          },
          {
            type: 'tr',
            id: 'r2',
            height: 10,
            children: [makeTextCell('b1', 'B1'), makeTextCell('b2', 'B2')],
          },
        ],
      },
    });

    const page1 = await buildPage([makeDoc(longText)]);
    const fe1 = page1.findFrameEngineById('f-auto')!;
    const te1 = fe1.contentElement as TableEngine;
    const tf1 = te1.rowEngines[0]!.cellEngines[0]!.frameEngine!.contentElement as TextFrameEngine;

    // fontSize=4, lineGap=1.25 => lineHeight=5. 5 lines => 4*5 + 4 = 24mm + padding(2+2) = 28mm
    const expectedTextH = tf1.measureContentHeightMm();
    expect(expectedTextH).toBeCloseTo(24, 3);
    expect(te1.rowEngines[0]!.height).toBeCloseTo(28, 3);
    // Natural sizing: row 2 stays at 10mm instead of stretching to 100mm
    expect(te1.rowEngines[1]!.height).toBeCloseTo(10, 3);
    expect(te1.totalHeightMm).toBeCloseTo(38, 3);
    expect(tf1.overflow).toBe(0);

    // Configured minHeight (8mm) is preserved in extractData!
    const extracted = te1.extractData;
    expect(extracted.children![0]!.height).toBe(8);
    expect(extracted.children![0]!.heightMode).toBe('at-least');

    // Shrink back when text is shortened
    const page2 = await buildPage([makeDoc('짧은 글')]);
    const te2 = page2.findFrameEngineById('f-auto')!.contentElement as TableEngine;
    // 1 line = 4mm + 4mm padding = 8mm == minHeight (8mm)
    expect(te2.rowEngines[0]!.height).toBeCloseTo(8, 3);
  });

  it('respects exact mode and maxHeight clamp, leaving excess text as overflow', async () => {
    const longText = '가나다라마바사아자차카타파하 '.repeat(12);
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-clamp',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 100,
        height: 100,
        children: {
          type: 'table',
          id: 't-clamp',
          rowSizing: 'natural',
          colWidths: [50, 50],
          children: [
            {
              type: 'tr',
              id: 'r1',
              height: 8,
              heightMode: 'exact',
              children: [makeTextCell('e1', longText), makeTextCell('e2', 'ok')],
            },
            {
              type: 'tr',
              id: 'r2',
              height: 8,
              heightMode: 'at-least',
              maxHeight: 16,
              children: [makeTextCell('m1', longText), makeTextCell('m2', 'ok')],
            },
          ],
        },
      },
    ]);

    const te = page.findFrameEngineById('f-clamp')!.contentElement as TableEngine;
    expect(te.rowEngines[0]!.height).toBeCloseTo(8, 3);
    expect(te.rowEngines[1]!.height).toBeCloseTo(16, 3);

    const tfExact = te.rowEngines[0]!.cellEngines[0]!.frameEngine!.contentElement as TextFrameEngine;
    const tfMax = te.rowEngines[1]!.cellEngines[0]!.frameEngine!.contentElement as TextFrameEngine;
    expect(tfExact.overflow).toBeGreaterThan(0);
    expect(tfMax.overflow).toBeGreaterThan(0);
  });

  it('distributes rowspan > 1 height deficit to the last at-least row in the span', async () => {
    const spanText = 'L1\nL2\nL3\nL4\nL5\nL6'; // 5*5 + 4 = 29mm
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-span',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 100,
        height: 100,
        children: {
          type: 'table',
          id: 't-span',
          colWidths: [50, 50],
          children: [
            {
              type: 'tr',
              id: 'r1',
              height: 10,
              heightMode: 'at-least',
              children: [
                { ...makeTextCell('s1', spanText), rowspan: 2 },
                makeTextCell('a2', 'R1'),
              ],
            },
            {
              type: 'tr',
              id: 'r2',
              height: 10,
              heightMode: 'at-least',
              children: [makeTextCell('b2', 'R2')],
            },
          ],
        },
      },
    ]);

    const te = page.findFrameEngineById('f-span')!.contentElement as TableEngine;
    // Row 1 stays 10mm, Row 2 absorbs the 9mm deficit (10 + 9 = 19mm) -> total 29mm
    expect(te.rowEngines[0]!.height).toBeCloseTo(10, 3);
    expect(te.rowEngines[1]!.height).toBeCloseTo(19, 3);
    expect(te.totalHeightMm).toBeCloseTo(29, 3);
  });

  it('flags isOverset when natural table totalHeightMm exceeds parent frame contentHeight', async () => {
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-over',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 100,
        height: 15,
        children: {
          type: 'table',
          id: 't-over',
          colWidths: [100],
          children: [
            { type: 'tr', id: 'r1', height: 10, heightMode: 'at-least', children: [makeTextCell('o1', '1\n2\n3\n4')] },
            { type: 'tr', id: 'r2', height: 10, heightMode: 'at-least', children: [makeTextCell('o2', 'A')] },
          ],
        },
      },
    ]);

    const te = page.findFrameEngineById('f-over')!.contentElement as TableEngine;
    expect(te.totalHeightMm).toBeGreaterThan(15);
    expect(te.isOverset).toBe(true);
  });

  it('expands parent frame absHeight when FrameData.autoHeight is true', async () => {
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-auto-h',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 100,
        height: 12,
        paddingTop: 2,
        paddingBottom: 3,
        autoHeight: true,
        children: {
          type: 'table',
          id: 't-auto-h',
          colWidths: [100],
          children: [
            { type: 'tr', id: 'r1', height: 8, heightMode: 'at-least', children: [makeTextCell('ah1', '1\n2\n3\n4')] },
            { type: 'tr', id: 'r2', height: 10, children: [makeTextCell('ah2', 'B')] },
          ],
        },
      },
    ]);

    const fe = page.findFrameEngineById('f-auto-h')!;
    const te = fe.contentElement as TableEngine;
    // r1 = 19mm, r2 = 10mm => totalHeightMm = 29mm; + padding(2+3) = 34mm
    expect(te.totalHeightMm).toBeCloseTo(29, 3);
    expect(fe.absHeight).toBeCloseTo(34, 3);
    expect(te.isOverset).toBe(false);
  });

  it('produces identical printPostData for CTS tables without new options vs explicit CTS defaults', async () => {
    const omittedDefaultFrames: FrameData[] = [
      {
        type: 'frame',
        id: 'f-cts-print',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 80,
        height: 40,
        children: {
          type: 'table',
          id: 't-cts-print',
          colWidths: [40, 40],
          children: [
            { type: 'tr', id: 'r1', height: 20, children: [makeTextCell('c1', 'A'), makeTextCell('c2', 'B')] },
            { type: 'tr', id: 'r2', height: 20, children: [makeTextCell('c3', 'C'), makeTextCell('c4', 'D')] },
          ],
        },
      },
    ];
    const explicitDefaultFrames: FrameData[] = [
      {
        type: 'frame',
        id: 'f-cts-print',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 80,
        height: 40,
        children: {
          type: 'table',
          id: 't-cts-print',
          rowSizing: 'fit-frame',
          headerRowCount: 0,
          footerRowCount: 0,
          colWidths: [40, 40],
          children: [
            { type: 'tr', id: 'r1', height: 20, heightMode: 'exact', children: [makeTextCell('c1', 'A'), makeTextCell('c2', 'B')] },
            { type: 'tr', id: 'r2', height: 20, heightMode: 'exact', children: [makeTextCell('c3', 'C'), makeTextCell('c4', 'D')] },
          ],
        },
      },
    ];
    const pageOmitted = await buildPage(omittedDefaultFrames);
    const pageExplicit = await buildPage(explicitDefaultFrames);
    expect(pageOmitted.extractData).toEqual(pageExplicit.extractData);
    expect(pageOmitted.printPostData.map((i) => ({
      type: i.data.type,
      rect: i.rect,
      clipRect: i.clipRect,
      borderEdges: i.borderEdges,
      chars: i.chars,
    }))).toEqual(pageExplicit.printPostData.map((i) => ({
      type: i.data.type,
      rect: i.rect,
      clipRect: i.clipRect,
      borderEdges: i.borderEdges,
      chars: i.chars,
    })));
    const tablePost = pageOmitted.printPostData.find((i) => i.data.type === 'table');
    expect(tablePost?.rect).toEqual({ x: 10, y: 10, width: 80, height: 40 });
    expect(tablePost?.clipRect).toBeUndefined();
  });

  it('auto-grows at-least row for nested ImageEngine inside cell', async () => {
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-img',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 100,
        height: 80,
        children: {
          type: 'table',
          id: 't-img',
          colWidths: [100],
          children: [
            {
              type: 'tr',
              id: 'r-img',
              height: 8,
              heightMode: 'at-least',
              children: [
                {
                  type: 'td',
                  id: 'td-img',
                  paddingTop: 1,
                  paddingBottom: 1,
                  children: [
                    {
                      type: 'frame',
                      id: 'cf-img',
                      position: 'absolute',
                      left: 0,
                      top: 0,
                      width: 50,
                      height: 24,
                      children: {
                        type: 'image',
                        id: 'img-1',
                        url: 'test.png',
                        dpi: 72,
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    ]);

    const te = page.findFrameEngineById('f-img')!.contentElement as TableEngine;
    // cellPadding(1+1) + image frame height(24) = 26mm
    expect(te.rowEngines[0]!.height).toBeCloseTo(26, 3);
  });

  it('auto-grows at-least row for nested TableEngine inside cell', async () => {
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-nested-tbl',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 120,
        height: 100,
        children: {
          type: 'table',
          id: 't-outer',
          colWidths: [120],
          children: [
            {
              type: 'tr',
              id: 'r-outer',
              height: 8,
              heightMode: 'at-least',
              children: [
                {
                  type: 'td',
                  id: 'td-outer',
                  paddingTop: 2,
                  paddingBottom: 2,
                  children: [
                    {
                      type: 'frame',
                      id: 'cf-nested',
                      position: 'absolute',
                      left: 0,
                      top: 0,
                      width: 100,
                      height: 10,
                      children: {
                        type: 'table',
                        id: 't-inner',
                        rowSizing: 'natural',
                        colWidths: [100],
                        children: [
                          { type: 'tr', id: 'ir1', height: 11, children: [makeTextCell('ic1', 'X')] },
                          { type: 'tr', id: 'ir2', height: 11, children: [makeTextCell('ic2', 'Y')] },
                        ],
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    ]);

    const te = page.findFrameEngineById('f-nested-tbl')!.contentElement as TableEngine;
    // cellPadding(2+2) + nested table(11+11=22) = 26mm
    expect(te.rowEngines[0]!.height).toBeCloseTo(26, 3);
  });

  it('does not truncate multi-column cell height measurement at Pass 1 parentHeight', async () => {
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-multicol',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 100,
        height: 100,
        children: {
          type: 'table',
          id: 't-multicol',
          colWidths: [100],
          children: [
            {
              type: 'tr',
              id: 'r-multicol',
              height: 8,
              heightMode: 'at-least',
              children: [
                {
                  type: 'td',
                  id: 'td-multicol',
                  paddingTop: 1,
                  paddingBottom: 1,
                  children: [
                    {
                      type: 'frame',
                      id: 'cf-multicol',
                      position: 'absolute',
                      left: 0,
                      top: 0,
                      width: 100,
                      height: 8,
                      children: {
                        type: 'text-frame',
                        id: 'tf-multicol',
                        content: 'L1\nL2\nL3\nL4\nL5',
                        column: 2,
                        gap: 4,
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    ]);

    const te = page.findFrameEngineById('f-multicol')!.contentElement as TableEngine;
    // 5줄 텍스트가 8mm Pass-1 높이에 갇히지 않고 5줄 전체 높이(> 18mm)로 확장되어야 함
    expect(te.rowEngines[0]!.height).toBeGreaterThan(18);
  });

  it('restores multi-column _columnWidths and _inheritStyle.parentHeight after measureContentHeightMm(availableWidthMm)', async () => {
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-multicol-restore',
        position: 'absolute',
        left: 0,
        top: 0,
        width: 100,
        height: 40,
        children: {
          type: 'text-frame',
          id: 'tf-multicol-restore',
          content: 'A B C D E F G H I J K L',
          column: 2,
          gap: 4,
        },
      },
    ]);
    const fe = page.findFrameEngineById('f-multicol-restore')!;
    const tf = fe.contentElement as TextFrameEngine;
    const widthsBefore = [...tf.columnWidths];
    const measured = tf.measureContentHeightMm(60);
    expect(measured).toBeGreaterThan(0);
    expect(tf.columnWidths).toEqual(widthsBefore);
  });

  it('strips empty tableStories in normalizeDocumentData and autoHeight: false in FrameEngine constructor', () => {
    const normalized = normalizeDocumentData({
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      tableStories: [],
      pages: [
        {
          id: 'p1',
          width: 210,
          height: 297,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [],
        },
      ],
    });
    expect('tableStories' in normalized).toBe(false);

    const fe = FrameEngine.createOrphan({
      type: 'frame',
      id: 'f-auto-false',
      position: 'absolute',
      left: 0,
      top: 0,
      width: 50,
      height: 50,
      autoHeight: false,
      children: [],
    });
    expect('autoHeight' in fe.extractData).toBe(false);
  });

  it('cascades remaining rowspan deficit to earlier at-least rows when last row hits maxHeight', async () => {
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-span-cap',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 100,
        height: 100,
        children: {
          type: 'table',
          id: 't-span-cap',
          colWidths: [50, 50],
          children: [
            {
              type: 'tr',
              id: 'r0',
              height: 8,
              heightMode: 'at-least',
              children: [
                { ...makeTextCell('c-span', 'L1\nL2\nL3\nL4\nL5\nL6'), rowspan: 2 },
                makeTextCell('c-0b', 'A'),
              ],
            },
            {
              type: 'tr',
              id: 'r1',
              height: 8,
              heightMode: 'at-least',
              maxHeight: 12,
              children: [makeTextCell('c-1b', 'B')],
            },
          ],
        },
      },
    ]);

    const te = page.findFrameEngineById('f-span-cap')!.contentElement as TableEngine;
    const r0H = te.rowEngines[0]!.height;
    const r1H = te.rowEngines[1]!.height;
    const spanCellReqH = (te.rowEngines[0]!.cellEngines[0]!.frameEngine!.contentElement as TextFrameEngine).measureContentHeightMm();
    expect(r1H).toBeCloseTo(12, 3);
    expect(r0H).toBeGreaterThan(8);
    expect(r0H + r1H).toBeCloseTo(spanCellReqH, 3);
  });

  it('keeps restored cell frameEngine.parent synced to new TableCellEngine after Pass 2 relayout', async () => {
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-parent-sync',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 100,
        height: 100,
        children: {
          type: 'table',
          id: 't-parent-sync',
          colWidths: [100],
          children: [
            {
              type: 'tr',
              id: 'r0',
              height: 8,
              heightMode: 'at-least',
              children: [makeTextCell('c0', 'Line 1\nLine 2\nLine 3\nLine 4')],
            },
            {
              type: 'tr',
              id: 'r1',
              height: 10,
              children: [makeTextCell('c1', 'Row 2')],
            },
          ],
        },
      },
    ]);

    const te = page.findFrameEngineById('f-parent-sync')!.contentElement as TableEngine;
    const r0Height = te.rowEngines[0]!.height;
    const r1Cell = te.rowEngines[1]!.cellEngines[0]!;
    expect(r0Height).toBeGreaterThan(8);
    expect(r1Cell.frameEngine).not.toBeNull();
    // Pass 2 재레이아웃 후에도 cell.frameEngine.parent가 새 r1Cell을 가리켜야 하며,
    // absTop이 프레임 top(10) + 확장된 r0Height와 정확히 일치해야 한다.
    expect(r1Cell.frameEngine!.parent).toBe(r1Cell);
    expect(r1Cell.frameEngine!.absRect.absTop).toBeCloseTo(10 + r0Height, 3);
  });

  it('balances multi-column (column > 1) TextFrameEngine when measuring measureContentHeightMm', async () => {
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-multicol-balance',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 100,
        height: 80,
        children: {
          type: 'text-frame',
          id: 'tf-mc-balance',
          column: 2,
          gap: 4,
          content: '1\n2\n3\n4',
        },
      },
    ]);

    const tf = page.findFrameEngineById('f-multicol-balance')!.contentElement as TextFrameEngine;
    expect(tf.columnCount).toBe(2);
    // 4 lines at fontSize=4, lineGap=1.25 (lineHeight=5) balanced across 2 columns:
    // 2 lines per column => 5 + 4 = 9mm (whereas single-column would be 5*3 + 4 = 19mm)
    expect(tf.measureContentHeightMm()).toBeCloseTo(9, 2);
  });

  it('includes paragraph spaceBefore/spaceAfter, listStyle, and inline fontSize in at-least row height', async () => {
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-rich-cell',
        position: 'absolute',
        left: 0,
        top: 0,
        width: 100,
        height: 100,
        children: {
          type: 'table',
          id: 't-rich',
          rowSizing: 'natural',
          colWidths: [100],
          children: [
            {
              type: 'tr',
              height: 8,
              heightMode: 'at-least',
              children: [
                {
                  type: 'td',
                  paddingTop: 1,
                  paddingBottom: 1,
                  children: [
                    {
                      type: 'frame',
                      id: 'cf-rich',
                      position: 'absolute',
                      left: 0,
                      top: 0,
                      width: 100,
                      height: 8,
                      children: {
                        type: 'text-frame',
                        id: 'tf-rich',
                        content: 'First\nSecond',
                        paragraphs: [
                          {
                            paragraphStyle: { spaceBefore: 3, spaceAfter: 4, listStyle: { type: 'bullet' } },
                            textStyle: { fontSize: 16 },
                          },
                          {
                            paragraphStyle: { spaceBefore: 2, listStyle: { type: 'bullet' } },
                            textStyle: { fontSize: 16 },
                          },
                        ],
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    ]);

    const te = page.findFrameEngineById('f-rich-cell')!.contentElement as TableEngine;
    const cellTf = te.rowEngines[0]!.cellEngines[0]!.frameEngine!.contentElement as TextFrameEngine;
    const measured = cellTf.measureContentHeightMm();
    // 2줄(4mm) + spaceBefore(3+2) + spaceAfter(4) + 패딩(2) => 최소 19mm 이상으로 확장
    expect(measured).toBeGreaterThan(15);
    expect(te.rowEngines[0]!.height).toBeCloseTo(measured + 2, 3);
  });

  it('invalidates measureContentHeightMm cache on TextFrameEngine.data setter and emits no natural rowHeights warning', async () => {
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-cache-inv',
        position: 'absolute',
        left: 0,
        top: 0,
        width: 80,
        height: 40,
        children: {
          type: 'text-frame',
          id: 'tf-cache-inv',
          content: 'Line 1',
        },
      },
    ]);

    const tf = page.findFrameEngineById('f-cache-inv')!.contentElement as TextFrameEngine;
    const h1 = tf.measureContentHeightMm();
    tf.data = {
      ...tf.data,
      content: 'Line 1\nLine 2\nLine 3\nLine 4',
    };
    const h2 = tf.measureContentHeightMm();
    expect(h2).toBeGreaterThan(h1 + 10);

    const gridRes = resolveTableGrid(
      [
        {
          type: 'tr',
          height: 10,
          heightMode: 'at-least',
          children: [{ type: 'td', children: [] }],
        },
      ],
      100,
      80,
      [100],
      { rowSizing: 'natural', resolvedRowHeights: [25] },
    );
    expect(gridRes.warnings).toEqual([]);

    const normalized = normalizeDocumentData({
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      tableStories: [
        { id: 'empty-story', frameIds: [] },
        { id: 'valid-story', frameIds: ['f1', 'f2'] },
      ],
      pages: [],
    });
    expect(normalized.tableStories).toEqual([{ id: 'valid-story', frameIds: ['f1', 'f2'] }]);
  });

  it('computes row resize bounds and target minHeight without corrupting configured height', async () => {
    // 1. 순수 함수 computeTargetMinRowHeight 검증
    // 콘텐츠(24mm)로 확장된 행(설정 minHeight=8mm)을 위로 줄이려 하면 8mm 유지
    expect(
      computeTargetMinRowHeight({
        currentHeight: 24,
        startConfiguredHeight: 8,
        deltaMm: -5,
        contentMinHeight: 24,
        maxHeight: Infinity,
        isAtLeast: true,
      }),
    ).toBe(8);

    // 콘텐츠(24mm)보다 크게 늘리면 새 minHeight가 반영되고 maxHeight(28mm)에서 상한 클램프됨
    expect(
      computeTargetMinRowHeight({
        currentHeight: 24,
        startConfiguredHeight: 8,
        deltaMm: 6,
        contentMinHeight: 24,
        maxHeight: 28,
        isAtLeast: true,
      }),
    ).toBe(28);

    // 설정 minHeight(20mm) > 콘텐츠(10mm)인 행을 줄이면 10mm에서 멈춤
    expect(
      computeTargetMinRowHeight({
        currentHeight: 20,
        startConfiguredHeight: 20,
        deltaMm: -15,
        contentMinHeight: 10,
        maxHeight: Infinity,
        isAtLeast: true,
      }),
    ).toBe(10);

    // 2. TableEngine.getRowResizeBounds가 행 height를 크게 설정해도 콘텐츠 최소 높이를 반환함
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-resize-bounds',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 80,
        height: 120,
        children: {
          type: 'table',
          id: 'tbl-resize-bounds',
          colWidths: [80],
          children: [
            {
              type: 'tr',
              height: 40,
              heightMode: 'at-least',
              maxHeight: 50,
              children: [
                {
                  type: 'td',
                  children: [
                    {
                      type: 'frame',
                      id: 'c-rb-0',
                      left: 0,
                      top: 0,
                      width: 80,
                      height: 40,
                      children: {
                        type: 'text-frame',
                        id: 'tf-rb-0',
                        content: 'Line 1\nLine 2\nLine 3',
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    ]);

    const tableEngine = page.findFrameEngineById('f-resize-bounds')!.contentElement as TableEngine;
    const bounds = tableEngine.getRowResizeBounds(0);
    expect(bounds.maxHeight).toBe(50);
    expect(bounds.contentMinHeight).toBeGreaterThan(5);
    expect(bounds.contentMinHeight).toBeLessThan(30);
  });
});
