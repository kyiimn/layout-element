import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PageEngine } from './page-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import type { TextFrameEngine } from './text-frame-engine';
import type { PageData, TextFrameData } from '../types';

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
    red: { c: 0, m: 255, y: 255, k: 0 },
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

describe('TextFrameData.columnRule — engine geometry & printPostData', () => {
  it('omits columnRule and columnRules when undefined or single-column', async () => {
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-single',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 50,
        height: 40,
        children: {
          type: 'text-frame',
          id: 'tf-single',
          content: 'Single column',
          column: [50],
          gap: [],
          columnRule: { width: 0.5, color: 'black' },
        },
      },
      {
        type: 'frame',
        id: 'f-none',
        position: 'absolute',
        left: 70,
        top: 10,
        width: 50,
        height: 40,
        children: {
          type: 'text-frame',
          id: 'tf-none',
          content: 'No rule',
          column: [23, 23],
          gap: [4],
        },
      },
    ]);

    const tfSingle = page.findEngineById('tf-single') as TextFrameEngine;
    expect(tfSingle.computeColumnRuleSegments()).toEqual([]);
    const post = page.printPostData;
    for (const item of post) {
      expect('columnRules' in item).toBe(false);
    }

    const tfNone = page.findEngineById('tf-none') as TextFrameEngine;
    expect('columnRule' in tfNone.extractData).toBe(false);
  });

  it('computes centered column rule x positions and inset y bounds for 3-column frame', async () => {
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-3col',
        position: 'absolute',
        left: 10,
        top: 20,
        width: 98,
        height: 50,
        children: {
          type: 'text-frame',
          id: 'tf-3col',
          content: 'Col1\nCol2\nCol3',
          column: [30, 30, 30],
          gap: [4, 4],
          columnRule: {
            width: 0.3,
            color: 'red',
            style: 'dashed',
            insetTop: 2,
            insetBottom: 3,
          },
        },
      },
    ]);

    const tf = page.findEngineById('tf-3col') as TextFrameEngine;
    const segs = tf.computeColumnRuleSegments();
    expect(segs).toHaveLength(2);
    // Col 0 width=30, gap=4 -> center at 30 + 2 = 32
    expect(segs[0]!.x).toBeCloseTo(32);
    // Col 1 left=34, width=30, gap=4 -> center at 34 + 30 + 2 = 66
    expect(segs[1]!.x).toBeCloseTo(66);
    // parentHeight = 50 -> y1 = 2, y2 = 50 - 3 = 47
    expect(segs[0]!.y1).toBeCloseTo(2);
    expect(segs[0]!.y2).toBeCloseTo(47);
    expect(segs[0]!.style).toBe('dashed');

    const tfPost = page.printPostData.find((p) => p.data.type === 'text-frame' && p.data.id === 'tf-3col');
    expect(tfPost?.columnRules).toHaveLength(2);
    expect(tfPost?.columnRules?.[0]?.x).toBeCloseTo(10 + 32);
    expect(tfPost?.columnRules?.[0]?.y1).toBeCloseTo(20 + 2);
    expect(tfPost?.columnRules?.[0]?.y2).toBeCloseTo(20 + 47);
    expect(tfPost?.columnRules?.[0]?.color).toEqual({ c: 0, m: 255, y: 255, k: 0 });
  });

  it('preserves columnRule across extractData round-trip', async () => {
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-rt',
        position: 'absolute',
        left: 0,
        top: 0,
        width: 64,
        height: 40,
        children: {
          type: 'text-frame',
          id: 'tf-rt',
          content: 'A',
          column: [30, 30],
          gap: [4],
          columnRule: { width: 0.25, color: 'black', style: 'dotted', insetTop: 1 },
        },
      },
    ]);

    const extracted = page.extractData;
    const tfData = extracted.children![0]!.children as TextFrameData;
    expect(tfData.columnRule).toEqual({
      width: 0.25,
      color: 'black',
      style: 'dotted',
      insetTop: 1,
    });
  });
});
