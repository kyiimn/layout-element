import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PageEngine } from './page-engine';
import { DocumentEngine } from './document-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import type { TextFrameEngine } from './text-frame-engine';
import type { DocumentData, PageData } from '../types';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FONT_BASE64 = readFileSync(
  resolve(__dirname, '../../examples/fonts/KMIBMyoungjo.ttf'),
).toString('base64');

const createResources = async (): Promise<{
  fonts: FontLoaderEngineImpl;
  colors: ColorRegistryEngineImpl;
}> => {
  const fonts = FontLoaderEngineImpl.create();
  await fonts.init([{ family: 'sans-serif', base64Data: FONT_BASE64 }]);
  const colors = ColorRegistryEngineImpl.create();
  colors.init({ black: { c: 0, m: 0, y: 0, k: 255 } });
  return { fonts, colors };
};

const buildPage = async (children: PageData['children']): Promise<PageEngine> => {
  const { fonts, colors } = await createResources();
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

describe('ParagraphStyle.verticalAlign: justify — layout, overlap & cross-page span', () => {
  it('distributes extra vertical space evenly between lines and matches DOM/print coordinates', async () => {
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-j',
        position: 'absolute',
        left: 10,
        top: 20,
        width: 60,
        height: 40,
        children: {
          type: 'text-frame',
          id: 'tf-j',
          content: '가\n나\n다',
          column: [60],
          gap: [],
          paragraphStyle: { lineGap: 1.5, verticalAlign: 'justify' },
          textStyle: { fontSize: 4 },
        },
      },
    ]);

    const tf = page.findEngineById('tf-j') as TextFrameEngine;
    // lineHeight = 4 * 1.5 = 6mm. 3 lines contentHeight = 2 * 6 + 4 = 16mm.
    // columnHeight = 40mm -> extra = 24mm -> lineExtraGap = 24 / 2 = 12mm.
    const layout = tf._computeColumnVerticalLayoutMm(tf.columnContents[0]!, 40 + (6 - 4), 4, 40);
    expect(layout.alignOffsetMm).toBe(0);
    expect(layout.lineExtraGapMm).toBeCloseTo(12);

    expect(tf.genLineStyle(0, 0).top).toBe('0mm');
    expect(tf.genLineStyle(0, 1).top).toBe('18mm'); // 6 + 12
    expect(tf.genLineStyle(0, 2).top).toBe('36mm'); // 12 + 24 (bottom edge at 36 + 4 = 40mm)

    const rectLine0 = tf.getCharRect(0);
    const rectLine1 = tf.getCharRect(2);
    const rectLine2 = tf.getCharRect(4);
    expect(rectLine0?.top).toBeCloseTo(20);
    expect(rectLine1?.top).toBeCloseTo(38);
    expect(rectLine2?.top).toBeCloseTo(56);

    const tfPost = page.printPostData.find((p) => p.data.type === 'text-frame' && p.data.id === 'tf-j');
    expect(tfPost?.chars).toHaveLength(3);
    expect(tfPost?.chars?.[0]?.rect.y).toBeCloseTo(20);
    expect(tfPost?.chars?.[1]?.rect.y).toBeCloseTo(38);
    expect(tfPost?.chars?.[2]?.rect.y).toBeCloseTo(56);
  });

  it('falls back to top alignment (lineExtraGapMm = 0) when 1 line or overflowing', async () => {
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-one',
        position: 'absolute',
        left: 0,
        top: 0,
        width: 60,
        height: 40,
        children: {
          type: 'text-frame',
          id: 'tf-one',
          content: '단일줄',
          column: [60],
          gap: [],
          paragraphStyle: { lineGap: 1.5, verticalAlign: 'justify' },
          textStyle: { fontSize: 4 },
        },
      },
      {
        type: 'frame',
        id: 'f-overflow',
        position: 'absolute',
        left: 70,
        top: 0,
        width: 60,
        height: 12,
        children: {
          type: 'text-frame',
          id: 'tf-overflow',
          content: '1줄\n2줄\n3줄',
          column: [60],
          gap: [],
          paragraphStyle: { lineGap: 1.5, verticalAlign: 'justify' },
          textStyle: { fontSize: 4 },
        },
      },
    ]);

    const tfOne = page.findEngineById('tf-one') as TextFrameEngine;
    expect(tfOne._computeColumnVerticalLayoutMm(tfOne.columnContents[0]!, 42, 4, 40)).toEqual({
      alignOffsetMm: 0,
      lineExtraGapMm: 0,
    });
    expect(tfOne.genLineStyle(0, 0).top).toBe('0mm');

    const tfOverflow = page.findEngineById('tf-overflow') as TextFrameEngine;
    // height=12mm, lineHeight=6mm -> 2 visible lines (contentHeight=10mm) + 1 overflowing line
    // Wait: height=10mm -> 2 lines (contentHeight=10mm === columnHeight) -> extraGap=0
    expect(tfOverflow._computeColumnVerticalLayoutMm(tfOverflow.columnContents[0]!, 14, 4, 10)).toEqual({
      alignOffsetMm: 0,
      lineExtraGapMm: 0,
    });
  });

  it('re-flows lines inside ellipse and rounded-corner frames under verticalAlign: justify', async () => {
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-ellipse',
        position: 'absolute',
        left: 0,
        top: 0,
        width: 60,
        height: 40,
        shape: 'ellipse',
        children: {
          type: 'text-frame',
          id: 'tf-ellipse',
          content: '가\n나\n다\n라',
          column: [60],
          gap: [],
          paragraphStyle: { lineGap: 1.5, verticalAlign: 'justify' },
          textStyle: { fontSize: 4 },
        },
      },
      {
        type: 'frame',
        id: 'f-rounded',
        position: 'absolute',
        left: 70,
        top: 0,
        width: 40,
        height: 40,
        borderRadius: 15,
        children: {
          type: 'text-frame',
          id: 'tf-rounded',
          content: '가\n나',
          column: [40],
          gap: [],
          paragraphStyle: { lineGap: 1.5, verticalAlign: 'justify' },
          textStyle: { fontSize: 4 },
        },
      },
    ]);

    const tfEllipse = page.findEngineById('tf-ellipse') as TextFrameEngine;
    const ellipseNonEmpty = tfEllipse.columnContents[0]!.filter((l) => l.parts.length > 0);
    expect(ellipseNonEmpty.length).toBeGreaterThanOrEqual(2);
    // Ellipse chord at top/bottom is narrower than full 40mm width, so lines must be inset from x=0
    expect(ellipseNonEmpty[0]!.parts[0]!.left).toBeGreaterThan(1);

    const tfRounded = page.findEngineById('tf-rounded') as TextFrameEngine;
    const roundedNonEmpty = tfRounded.columnContents[0]!.filter((l) => l.parts.length > 0);
    expect(roundedNonEmpty.length).toBeGreaterThanOrEqual(2);
    // Top corner radius=15mm insets line 0 horizontally
    expect(roundedNonEmpty[0]!.parts[0]!.left).toBeGreaterThan(1);
  });

  it('re-flows lines around an overlapping frame located at the justified y-position', async () => {
    // 2-line justified text in 40mm tall frame: line 0 at y=0, line 1 pushed down to y=36mm.
    // An overlap blocker sits at y=30..40mm (left half x=0..30mm), so line 1 must wrap around it!
    const page = await buildPage([
      {
        type: 'frame',
        id: 'f-bg',
        position: 'absolute',
        left: 0,
        top: 0,
        width: 60,
        height: 40,
        zIndex: 1,
        children: {
          type: 'text-frame',
          id: 'tf-ov',
          content: '가나다라\n마바사아자차카타파하',
          column: [60],
          gap: [],
          paragraphStyle: { lineGap: 1.5, verticalAlign: 'justify' },
          textStyle: { fontSize: 4 },
        },
      },
      {
        type: 'frame',
        id: 'f-blocker',
        position: 'absolute',
        left: 0,
        top: 30,
        width: 30,
        height: 10,
        zIndex: 2,
        children: [],
      },
    ]);

    const tf = page.findEngineById('tf-ov') as TextFrameEngine;
    // Line 1 is pushed into y=30..40mm where f-blocker (x=0..30) sits,
    // so its first part should start past x >= 30mm!
    const line1 = tf.columnContents[0]?.[1];
    expect(line1).toBeDefined();
    expect(line1!.parts[0]!.left).toBeGreaterThanOrEqual(30 - 1e-6);
  });

  it('works accurately in a cross-page spanned multi-column frame with overlap on the destination page', async () => {
    const { fonts, colors } = await createResources();
    const docData: DocumentData = {
      width: 100,
      height: 100,
      columns: 2,
      gap: 4,
      spreadPages: 2,
      slotMode: 'positional',
      paragraphStyle: { lineGap: 1.5 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [
        {
          id: 'p1',
          pageNumber: 1,
          width: 100,
          height: 100,
          columns: 2,
          gap: 4,
          paragraphStyle: { lineGap: 1.5 },
          textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
          children: [
            {
              type: 'frame',
              id: 'f-span',
              position: 'absolute',
              left: 50,
              top: 10,
              width: 50,
              height: 40,
              zIndex: 1,
              crossPage: { direction: 'next', destCount: 1, destWidthMm: 50 },
              children: {
                type: 'text-frame',
                id: 'tf-span',
                content: '가\n나\n다\n라\n마\n바\n사\n아\n자차카타',
                column: [48, 48],
                gap: [4],
                paragraphStyle: { lineGap: 1.5, verticalAlign: 'justify' },
                textStyle: { fontSize: 4 },
              },
            },
          ],
        },
        {
          id: 'p2',
          pageNumber: 2,
          width: 100,
          height: 100,
          columns: 2,
          gap: 4,
          paragraphStyle: { lineGap: 1.5 },
          textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
          children: [
            {
              type: 'frame',
              id: 'f-p2-blocker',
              position: 'absolute',
              left: 0,
              top: 40,
              width: 24,
              height: 12,
              zIndex: 2,
              children: [],
            },
          ],
        },
      ],
    };

    const doc = DocumentEngine.create(docData, fonts, colors);
    doc.crossPageSpan = true;
    const pageEngines = (docData.pages ?? []).map((page) => {
      const pe = PageEngine.create(page, fonts, colors);
      pe.layout(page.children ?? []);
      return pe;
    });
    doc.adoptPageEngines(pageEngines);
    doc.layout();
    const p1 = doc.pageEngines[0]!;
    const tf = p1.findEngineById('tf-span') as TextFrameEngine;
    // Column 0 (p1): 7 lines fit in 40mm height (6 * 6 + 4 = 40mm -> extraGap = 0)
    expect(tf.columnContents[0]!.length).toBe(7);
    expect(tf.getCharRect(0)?.top).toBeCloseTo(10);
    expect(tf.getCharRect(2)?.top).toBeCloseTo(16);

    // Column 1 (p2): 2 lines ('아', '자차카타') justified in 40mm height ->
    // line 0 at top=10mm, line 1 pushed to top=46mm where f-p2-blocker (p2 x=0..24, top=40..52) sits.
    expect(tf.columnContents[1]!.length).toBe(2);
    const col1Line1 = tf.columnContents[1]![1]!;
    expect(col1Line1.parts[0]!.left).toBeGreaterThanOrEqual(20);

    const col1Line1StyleTop = parseFloat(tf.genLineStyle(1, 1).top ?? '0');
    expect(col1Line1StyleTop).toBeCloseTo(36); // local 36mm -> page absTop 10 + 36 = 46mm

    const post = tf.printPostData[0];
    expect(post?.chars?.length).toBeGreaterThanOrEqual(9);
    const col1FirstChar = post?.chars?.[7]; // '아'
    const col1JustifiedChar = post?.chars?.[8]; // '자'
    expect(col1FirstChar?.rect.y).toBeCloseTo(10);
    expect(col1JustifiedChar?.rect.y).toBeCloseTo(46);
    expect(col1JustifiedChar?.rect.x).toBeGreaterThanOrEqual(122);
  });
});
