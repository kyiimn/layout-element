import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PageEngine } from './page-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import type { FrameEngine } from './frame-engine';
import type { PageData } from '../types';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FONT_BASE64 = readFileSync(
  resolve(__dirname, '../../examples/fonts/KMIBMyoungjo.ttf'),
).toString('base64');

const makePage = async (children: PageData['children']): Promise<PageEngine> => {
  const fonts = FontLoaderEngineImpl.create();
  await fonts.init([{ family: 'sans-serif', base64Data: FONT_BASE64 }]);
  const colors = ColorRegistryEngineImpl.create();
  colors.init({ black: { c: 0, m: 0, y: 0, k: 255 } });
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

describe('FrameData.opacity — engine serialization & printPostData', () => {
  it('omits opacity on extractData and printPostData when undefined or 1 (byte-identity)', async () => {
    const page = await makePage([
      {
        type: 'frame',
        id: 'f-opaque-1',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 50,
        height: 30,
        backgroundColor: 'black',
        opacity: 1,
        children: { type: 'text-frame', id: 'tf-1', content: 'Hello', column: 1, gap: 0 },
      },
      {
        type: 'frame',
        id: 'f-opaque-undef',
        position: 'absolute',
        left: 70,
        top: 10,
        width: 50,
        height: 30,
        children: [],
      },
    ]);

    const extracted = page.extractData;
    expect('opacity' in extracted.children![0]!).toBe(false);
    expect('opacity' in extracted.children![1]!).toBe(false);

    const post = page.printPostData;
    for (const item of post) {
      expect('opacity' in item).toBe(false);
    }
  });

  it('propagates opacity multiplicatively to nested frames, text-frame, image, and table items', async () => {
    const page = await makePage([
      {
        type: 'frame',
        id: 'parent',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 100,
        height: 100,
        backgroundColor: 'black',
        backgroundOpacity: 0.5,
        opacity: 0.5,
        children: [
          {
            type: 'frame',
            id: 'child-nested',
            position: 'absolute',
            left: 5,
            top: 5,
            width: 40,
            height: 20,
            opacity: 0.4,
            children: { type: 'text-frame', id: 'tf-nested', content: 'Nested', column: 1, gap: 0 },
          },
          {
            type: 'frame',
            id: 'child-inherit',
            position: 'absolute',
            left: 5,
            top: 30,
            width: 40,
            height: 20,
            children: { type: 'text-frame', id: 'tf-inherit', content: 'Inherit', column: 1, gap: 0 },
          },
          {
            type: 'frame',
            id: 'child-image-frame',
            position: 'absolute',
            left: 50,
            top: 5,
            width: 30,
            height: 20,
            children: { type: 'image', id: 'img-child', dpi: 300, url: 'photo.jpg' },
          },
          {
            type: 'frame',
            id: 'child-table-frame',
            position: 'absolute',
            left: 50,
            top: 30,
            width: 40,
            height: 20,
            children: {
              type: 'table',
              id: 'tbl-child',
              children: [
                {
                  type: 'tr',
                  height: 15,
                  children: [
                    {
                      type: 'td',
                      id: 'td-child',
                      backgroundColor: 'black',
                      children: [
                        {
                          type: 'frame',
                          id: 'f-in-td',
                          position: 'static',
                          left: 0,
                          top: 0,
                          width: 20,
                          height: 10,
                          children: { type: 'text-frame', id: 'tf-in-td', content: 'Cell', column: 1, gap: 0 },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        ],
      },
    ]);

    const extracted = page.extractData;
    expect(extracted.children![0]!.opacity).toBe(0.5);
    expect(extracted.children![0]!.backgroundOpacity).toBe(0.5);

    const post = page.printPostData;
    const parentPost = post.find((p) => p.data.type === 'frame' && p.data.id === 'parent');
    const nestedFramePost = post.find((p) => p.data.type === 'frame' && p.data.id === 'child-nested');
    const nestedTextPost = post.find((p) => p.data.type === 'text-frame' && p.data.id === 'tf-nested');
    const inheritFramePost = post.find((p) => p.data.type === 'frame' && p.data.id === 'child-inherit');
    const inheritTextPost = post.find((p) => p.data.type === 'text-frame' && p.data.id === 'tf-inherit');
    const imagePost = post.find((p) => p.data.type === 'image' && p.data.id === 'img-child');
    const tablePost = post.find((p) => p.data.type === 'table' && p.data.id === 'tbl-child');
    const tdPost = post.find((p) => p.data.type === 'td' && p.data.id === 'td-child');
    const tdTextPost = post.find((p) => p.data.type === 'text-frame' && p.data.id === 'tf-in-td');

    expect(parentPost?.opacity).toBeCloseTo(0.5);
    expect(parentPost?.backgroundOpacity).toBe(0.5);
    expect(nestedFramePost?.opacity).toBeCloseTo(0.2);
    expect(nestedTextPost?.opacity).toBeCloseTo(0.2);
    expect(inheritFramePost?.opacity).toBeCloseTo(0.5);
    expect(inheritTextPost?.opacity).toBeCloseTo(0.5);
    expect(imagePost?.opacity).toBeCloseTo(0.5);
    expect(tablePost?.opacity).toBeCloseTo(0.5);
    expect(tdPost?.opacity).toBeCloseTo(0.5);
    expect(tdTextPost?.opacity).toBeCloseTo(0.5);
  });

  it('clamps out-of-range opacity and omits when set back to 1', async () => {
    const page = await makePage([
      {
        type: 'frame',
        id: 'f-clamp',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 30,
        height: 20,
        opacity: -0.5,
        children: [],
      },
    ]);
    const frameEngine = page.findEngineById('f-clamp') as FrameEngine;
    expect(frameEngine.opacity).toBe(0);
    frameEngine.opacity = 1;
    page.ensureCommitted();
    expect(frameEngine.opacity).toBeUndefined();
    expect('opacity' in frameEngine.extractData).toBe(false);
  });
});

describe('FrameData non-finite tint normalization (WU-11-05)', () => {
  it('turns NaN/Infinity backgroundTint and borderTint into 0', async () => {
    const page = await makePage([
      {
        type: 'frame',
        id: 'f-tint-nonfinite',
        position: 'absolute',
        left: 0,
        top: 0,
        width: 20,
        height: 20,
        backgroundTint: Number.NaN,
        borderTint: Number.POSITIVE_INFINITY,
        children: [],
      },
    ]);
    const frame = page.extractData.children![0]!;
    expect(frame.backgroundTint).toBe(0);
    expect(frame.borderTint).toBe(0);
  });
});
