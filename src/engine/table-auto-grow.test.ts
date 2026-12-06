import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PageEngine } from './page-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import type { TableEngine } from './table-engine';
import type { TextFrameEngine } from './text-frame-engine';
import type { PageData, FrameData } from '../types';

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
});
