import { describe, expect, it } from 'vitest';
import type { DocumentData, FrameData, PageData } from '@/types';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import { DocumentEngine } from './document-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { PageEngine } from './page-engine';
import type { TextFrameEngine } from './text-frame-engine';
import type { ImageEngine, RgbaData } from './image-engine';
import type { TextLineData } from '@/types';

const pageOf = (children: readonly FrameData[]): PageData => ({
  id: 'p1',
  pageNumber: 1,
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
  children: [...children],
});

const buildPage = (children: readonly FrameData[]): PageEngine => {
  const page = PageEngine.create(
    pageOf(children),
    FontLoaderEngineImpl.create(),
    ColorRegistryEngineImpl.create(),
  );
  page.layout([...children]);
  return page;
};

const textHolderOf = (opts: {
  id: string;
  textFrameId: string;
  width: number;
  height: number;
  zIndex?: number;
  content?: string;
  verticalAlign?: 'top' | 'center' | 'bottom';
}): FrameData => ({
  type: 'frame',
  id: opts.id,
  position: 'absolute',
  left: 0,
  top: 0,
  width: opts.width,
  height: opts.height,
  zIndex: opts.zIndex ?? 1,
  children: {
    type: 'text-frame',
    id: opts.textFrameId,
    content: opts.content ?? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    column: [opts.width],
    gap: [],
    paragraphStyle: opts.verticalAlign === undefined ? {} : { verticalAlign: opts.verticalAlign },
    textStyle: {},
  },
});

const ellipseHolderOf = (opts: {
  id: string;
  textFrameId: string;
  width: number;
  height: number;
  verticalAlign?: 'top' | 'center' | 'bottom';
  content?: string;
}): FrameData => ({
  type: 'frame',
  id: opts.id,
  position: 'absolute',
  left: 0,
  top: 0,
  width: opts.width,
  height: opts.height,
  shape: 'ellipse',
  children: {
    type: 'text-frame',
    id: opts.textFrameId,
    content: opts.content ?? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    column: [opts.width],
    gap: [],
    paragraphStyle: opts.verticalAlign === undefined ? {} : { verticalAlign: opts.verticalAlign },
    textStyle: {},
  },
});

const textEngineOf = (page: PageEngine, id: string): TextFrameEngine =>
  page.findEngineById(id) as TextFrameEngine;

const firstLineOf = (engine: TextFrameEngine): TextLineData | undefined =>
  engine.columnContents[0]?.[0];

describe('TextFrameEngine — 타원(원) 프레임 내부 라인 인셋', () => {
  it('40×40 원 프레임은 최상단 줄(정점)을 cover로 건너뛰고 첫 배치 줄의 좌측 인셋이 현(chord)이다', () => {
    const page = buildPage([
      ellipseHolderOf({ id: 'f', textFrameId: 'tf', width: 40, height: 40 }),
    ]);
    const lines = textEngineOf(page, 'tf').columnContents[0]!;
    expect(lines.length).toBeGreaterThan(1);
    // 최상단 줄(원 정점 y=0)은 가용 폭 0 → cover(빈 parts)로 건너뛴다.
    expect(lines[0]!.parts).toHaveLength(0);
    // 첫 배치 줄(잉크 밴드 [5,9], 중심 20에서 dy=15)의 좌측 인셋:
    //   halfChord = 20·√(1 − 0.5625) ≈ 13.2288 → inset = 20 − 13.2288 ≈ 6.771
    expect(lines[1]!.parts[0]!.left).toBeCloseTo(6.771, 3);
  });

  it('타원 프레임이 보존된 borderRadius를 가져도 shape 우선으로 타원 인셋을 사용한다', () => {
    const page = buildPage([
      {
        type: 'frame',
        id: 'f',
        position: 'absolute',
        left: 0,
        top: 0,
        width: 40,
        height: 40,
        shape: 'ellipse',
        borderRadius: 5,
        children: {
          type: 'text-frame',
          id: 'tf',
          content: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
          column: [40],
          gap: [],
          paragraphStyle: {},
          textStyle: {},
        },
      },
    ]);
    const lines = textEngineOf(page, 'tf').columnContents[0]!;
    // shape 우선: borderRadius=5가 보존돼도 모서리 경로(직선 몸통 → inset 0)가
    // 아닌 타원 경로(첫 배치 줄 inset ≈ 6.771)를 탄다.
    expect(lines[1]!.parts[0]!.left).toBeCloseTo(6.771, 3);
  });

  it('verticalAlign center 단일 문자는 원 중심 부근에서 인셋이 거의 없다', () => {
    const page = buildPage([
      ellipseHolderOf({ id: 'f', textFrameId: 'tf', width: 40, height: 40, verticalAlign: 'center', content: 'A' }),
    ]);
    const line = firstLineOf(textEngineOf(page, 'tf'))!;
    // 원은 중심에서도 곡률이 있어 미세 인셋(≈0.1mm)이 있지만, 최상단 줄의
    // 전폭 인셋(20mm)과 대조적으로 거의 전폭에 가깝다.
    expect(line.parts[0]!.left).toBeLessThan(1);
    expect(line.parts[0]!.width).toBeGreaterThan(39);
  });
});

describe('TextFrameEngine — 외부 타원 프레임 오버랩 회피', () => {
  it('타원 오버레이(40×40)는 AABB가 아닌 현(chord)만 회피한다', () => {
    const content = 'A'.repeat(80);
    const ellipseOverlay: FrameData = {
      type: 'frame',
      id: 'overlay',
      position: 'absolute',
      left: 0,
      top: 0,
      width: 40,
      height: 40,
      zIndex: 2,
      shape: 'ellipse',
    };
    const squareOverlay: FrameData = {
      type: 'frame',
      id: 'overlay',
      position: 'absolute',
      left: 0,
      top: 0,
      width: 40,
      height: 40,
      zIndex: 2,
    };

    // 타원: 첫 줄 라인 밴드(lineHeight 5mm → [0,5])에서 현만 차단 → 좌측 빈
    // 영역(폭 ≈ 6.77mm, halfChord 13.23)에 텍스트가 배치된다 (AABB가 아니므로).
    const ellipsePage = buildPage([
      textHolderOf({ id: 'text-f', textFrameId: 'tf', width: 100, height: 40, zIndex: 1, content }),
      ellipseOverlay,
    ]);
    const ellipseLine = firstLineOf(textEngineOf(ellipsePage, 'tf'))!;
    expect(ellipseLine.parts.length).toBe(2);
    expect(ellipseLine.parts[0]!.left).toBe(0);
    expect(ellipseLine.parts[0]!.width).toBeCloseTo(6.771, 3);

    // 직각: AABB 전체를 차단 → 첫 파트가 오버레이 우측(40mm)에서 시작한다.
    const squarePage = buildPage([
      textHolderOf({ id: 'text-f', textFrameId: 'tf', width: 100, height: 40, zIndex: 1, content }),
      squareOverlay,
    ]);
    const squareLine = firstLineOf(textEngineOf(squarePage, 'tf'))!;
    expect(squareLine.parts.length).toBe(1);
    expect(squareLine.parts[0]!.left).toBeCloseTo(40, 3);
  });
});

describe('TextFrameEngine — 타원 프레임 안 이미지 오버랩 회피', () => {
  const content = 'A'.repeat(80);
  const imageFrameOf = (opts: {
    shape: 'ellipse' | undefined;
    textWrapMode: 'bounding-box' | 'contour';
  }): FrameData => ({
    type: 'frame',
    id: 'img-f',
    position: 'absolute',
    left: 0,
    top: 0,
    width: 40,
    height: 40,
    zIndex: 2,
    ...(opts.shape !== undefined ? { shape: opts.shape } : {}),
    children: {
      type: 'image',
      id: 'img',
      url: '',
      dpi: 72,
      objectFit: 'none',
      x: 0,
      y: 0,
      width: 40,
      height: 40,
      textWrapMode: opts.textWrapMode,
    },
  });

  const opaque40x40 = (): RgbaData => ({
    width: 40,
    height: 40,
    data: (() => {
      const data = new Uint8Array(40 * 40 * 4);
      for (let i = 0; i < 40 * 40; i++) data[i * 4 + 3] = 255;
      return data;
    })(),
  });

  it('bounding-box 모드: 타원 프레임의 이미지는 AABB가 아닌 현(chord)만 회피한다', () => {
    const page = buildPage([
      textHolderOf({ id: 'text-f', textFrameId: 'tf', width: 100, height: 40, zIndex: 1, content }),
      imageFrameOf({ shape: 'ellipse', textWrapMode: 'bounding-box' }),
    ]);
    const line = firstLineOf(textEngineOf(page, 'tf'))!;
    expect(line.parts.length).toBe(2);
    expect(line.parts[0]!.left).toBe(0);
    expect(line.parts[0]!.width).toBeCloseTo(6.771, 3);
  });

  it('contour 모드: 타원 밖 불투명 픽셀을 오버랩에서 제외한다', () => {
    const ellipsePage = buildPage([
      textHolderOf({ id: 'text-f', textFrameId: 'tf', width: 100, height: 40, zIndex: 1, content }),
      imageFrameOf({ shape: 'ellipse', textWrapMode: 'contour' }),
    ]);
    const ellipseImg = ellipsePage.findEngineById('img') as ImageEngine;
    ellipseImg.rgbaData = opaque40x40();
    ellipsePage.refreshAllTextFrameOverlays(true);

    const ellipseLine = firstLineOf(textEngineOf(ellipsePage, 'tf'))!;
    expect(ellipseLine.parts.length).toBe(2);
    expect(ellipseLine.parts[0]!.left).toBe(0);
    expect(ellipseLine.parts[0]!.width).toBeGreaterThan(0);
    expect(ellipseLine.parts[0]!.width).toBeLessThan(20);

    const squarePage = buildPage([
      textHolderOf({ id: 'text-f', textFrameId: 'tf', width: 100, height: 40, zIndex: 1, content }),
      imageFrameOf({ shape: undefined, textWrapMode: 'contour' }),
    ]);
    const squareImg = squarePage.findEngineById('img') as ImageEngine;
    squareImg.rgbaData = opaque40x40();
    squarePage.refreshAllTextFrameOverlays(true);

    const squareLine = firstLineOf(textEngineOf(squarePage, 'tf'))!;
    expect(squareLine.parts.length).toBe(1);
    expect(squareLine.parts[0]!.left).toBeCloseTo(40, 3);
  });
});

describe('TextFrameEngine — 타원 오버플로 및 걸침 프레임 변환 안전성', () => {
  it('타원 프레임에서 텍스트가 바닥을 넘어 오버플로(cover + overflow)되어도 무한루프에 빠지지 않는다', () => {
    const longContent = '가나다라마바사아자차카타파하 '.repeat(40);
    const page = buildPage([
      ellipseHolderOf({ id: 'f', textFrameId: 'tf', width: 40, height: 30, content: longContent }),
    ]);
    const tf = textEngineOf(page, 'tf');
    expect(tf.overflow).toBeGreaterThan(0);
    expect(tf.columnContents[0]!.length).toBeGreaterThan(0);
  });

  it('걸침 프레임(crossPage)을 타원으로 변환해도 무한루프 없이 정상 조판된다', () => {
    const longContent = '가나다라마바사아자차카타파하 '.repeat(40);
    const spanFrame: FrameData = {
      type: 'frame',
      id: 'span-f',
      position: 'absolute',
      left: 50,
      top: 10,
      width: 50,
      height: 40,
      crossPage: { direction: 'next', destCount: 1, destWidthMm: 50 },
      children: {
        type: 'text-frame',
        id: 'span-tf',
        content: longContent,
        column: [100],
        gap: [],
        paragraphStyle: {},
        textStyle: {},
      },
    };
    const docData: DocumentData = {
      width: 100,
      height: 100,
      spreadPages: 2,
      slotMode: 'positional',
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [
        { ...pageOf([spanFrame]), id: 'p1', pageNumber: 1 },
        { ...pageOf([]), id: 'p2', pageNumber: 2 },
      ],
    };
    const font = FontLoaderEngineImpl.create();
    const color = ColorRegistryEngineImpl.create();
    const doc = DocumentEngine.create(docData, font, color);
    doc.crossPageSpan = true;
    const pageEngines = (docData.pages ?? []).map((p) => {
      const pe = PageEngine.create(p, font, color);
      pe.layout(p.children ?? []);
      return pe;
    });
    doc.adoptPageEngines(pageEngines);
    doc.layout();

    const frameEngine = doc.pageEngines[0]!.childFrameEngines[0]!;
    expect(frameEngine.crossPageSpan).not.toBeNull();

    // 사각형 → 타원 변환 시 무한루프 없이 완료되어야 한다.
    frameEngine.shape = 'ellipse';
    doc.layout();

    const tf = doc.pageEngines[0]!.findEngineById('span-tf') as TextFrameEngine;
    expect(frameEngine.isEllipse).toBe(true);
    expect(tf.overflow).toBeGreaterThan(0);
  });
});
