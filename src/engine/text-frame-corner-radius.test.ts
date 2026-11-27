import { describe, expect, it } from 'vitest';
import type { FrameBorderRadius, FrameData, PageData } from '@/types';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { PageEngine } from './page-engine';
import type { FrameEngine } from './frame-engine';
import type { ImageEngine, RgbaData } from './image-engine';
import type { TextFrameEngine } from './text-frame-engine';
import type { TextLineData } from '@/types';
import { overlayHashKey } from './paragraph-overlap';

/**
 * 테스트 페이지를 만든다. 단일 컬럼·여백 없음이며 기본 fontSize 4mm, spaceRatio
 * 기본 0.5를 써서 문자 폭이 결정적(2mm)이다.
 *
 * @param children - 프레임 배열
 * @returns PageData
 * @throws 없음
 */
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

/**
 * 페이지 엔진을 만들어 프레임 트리를 커밋한다 (layout → layoutText 포함).
 *
 * @param children - 페이지 children
 * @returns layout 완료된 PageEngine
 * @throws 없음
 */
const buildPage = (children: readonly FrameData[]): PageEngine => {
  const page = PageEngine.create(
    pageOf(children),
    FontLoaderEngineImpl.create(),
    ColorRegistryEngineImpl.create(),
  );
  page.layout([...children]);
  return page;
};

/**
 * 단일 컬럼 텍스트 프레임을 감싼 절대 배치 프레임 데이터를 만든다.
 *
 * @param opts - id/textFrameId/크기/콘텐츠/모서리/정렬 옵션
 * @returns FrameData
 * @throws 없음
 */
const textHolderOf = (opts: {
  id: string;
  textFrameId: string;
  width: number;
  height: number;
  zIndex?: number;
  content?: string;
  borderRadius?: FrameBorderRadius;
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
  ...(opts.borderRadius !== undefined ? { borderRadius: opts.borderRadius } : {}),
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

/**
 * 페이지에서 텍스트 프레임 엔진을 찾는다.
 *
 * @param page - 페이지 엔진
 * @param id - text-frame id
 * @returns TextFrameEngine
 * @throws 없음
 */
const textEngineOf = (page: PageEngine, id: string): TextFrameEngine =>
  page.findEngineById(id) as TextFrameEngine;

/**
 * 단일 컬럼 텍스트 프레임 엔진의 첫 줄(column 0, line 0)을 반환한다.
 *
 * @param engine - 텍스트 프레임 엔진
 * @returns 첫 줄 (없으면 undefined)
 * @throws 없음
 */
const firstLineOf = (engine: TextFrameEngine): TextLineData | undefined =>
  engine.columnContents[0]?.[0];

describe('TextFrameEngine — 모서리 둥글기 코너 인셋 조판', () => {
  it('borderRadius 10 프레임의 상단 첫 줄은 left>0, width<columnWidth다', () => {
    const page = buildPage([
      textHolderOf({ id: 'f', textFrameId: 'tf', width: 40, height: 40, borderRadius: 10 }),
    ]);
    const line = firstLineOf(textEngineOf(page, 'tf'));
    expect(line).toBeDefined();
    expect(line!.parts.length).toBeGreaterThan(0);
    expect(line!.parts[0]!.left).toBeGreaterThan(0);
    expect(line!.parts[0]!.width).toBeLessThan(40);
  });

  it('원형 프레임(W=40,H=40,r=20)은 좁은 상단 줄을 cover로 건너뛰고 폭이 넓어지면 배치한다', () => {
    const page = buildPage([
      textHolderOf({ id: 'f', textFrameId: 'tf', width: 40, height: 40, borderRadius: 20 }),
    ]);
    const engine = textEngineOf(page, 'tf');
    const lines = engine.columnContents[0]!;
    expect(lines.length).toBeGreaterThan(1);
    // 최상단 줄은 가용 폭이 좁아 cover(빈 parts)로 건너뛴다.
    expect(lines[0]!.parts).toHaveLength(0);
    // 이후 줄 중 어딘가에서 텍스트가 실제로 배치된다.
    const placed = lines
      .slice(1)
      .some((line) => line.parts.some((part) => part.content.length > 0));
    expect(placed).toBe(true);
  });

  it('verticalAlign center/bottom에서 줄 폭이 재조판된다', () => {
    const content = 'A'; // 단일 문자 → 단일 줄
    const topPage = buildPage([
      textHolderOf({ id: 'f', textFrameId: 'tf', width: 40, height: 40, borderRadius: 10, content, verticalAlign: 'top' }),
    ]);
    const centerPage = buildPage([
      textHolderOf({ id: 'f', textFrameId: 'tf', width: 40, height: 40, borderRadius: 10, content, verticalAlign: 'center' }),
    ]);
    const bottomPage = buildPage([
      textHolderOf({ id: 'f', textFrameId: 'tf', width: 40, height: 40, borderRadius: 10, content, verticalAlign: 'bottom' }),
    ]);

    // top: 줄이 상단 코너에 걸쳐 좌우 인셋이 생긴다.
    const topLine = firstLineOf(textEngineOf(topPage, 'tf'))!;
    expect(topLine.parts[0]!.left).toBeGreaterThan(0);

    // center: 줄이 코너 구간 밖에 놓여 인셋이 없다 (전폭).
    const centerLine = firstLineOf(textEngineOf(centerPage, 'tf'))!;
    expect(centerLine.parts[0]!.left).toBe(0);
    expect(centerLine.parts[0]!.width).toBe(40);

    // bottom: 줄이 하단 코너에 걸쳐 좌우 인셋이 다시 생긴다.
    const bottomLine = firstLineOf(textEngineOf(bottomPage, 'tf'))!;
    expect(bottomLine.parts[0]!.left).toBeGreaterThan(0);
    expect(bottomLine.parts[0]!.width).toBeLessThan(40);
  });

  it('frameEngine.borderRadius를 0으로 바꾸면 캐시가 무효화되어 줄이 즉시 재계산된다', () => {
    const page = buildPage([
      textHolderOf({ id: 'f', textFrameId: 'tf', width: 40, height: 40, borderRadius: 10 }),
    ]);
    const frame = page.findEngineById('f') as FrameEngine;
    const engine = textEngineOf(page, 'tf');

    expect(firstLineOf(engine)!.parts[0]!.left).toBeGreaterThan(0);

    frame.borderRadius = 0;
    engine.layoutText();

    const recomputed = firstLineOf(engine)!;
    expect(recomputed.parts[0]!.left).toBe(0);
    expect(recomputed.parts[0]!.width).toBe(40);
  });

  it('헤드리스 frameEngine.borderRadius 변경만으로도 자식 ImageEngine.contentCornerRadii가 즉시 동기화된다', () => {
    const page = buildPage([
      {
        type: 'frame',
        id: 'img-f',
        position: 'absolute',
        left: 0,
        top: 0,
        width: 40,
        height: 40,
        borderRadius: 10,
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
        },
      },
    ]);
    const frame = page.findEngineById('img-f') as FrameEngine;
    const img = page.findEngineById('img') as ImageEngine;
    expect(img.contentCornerRadii).toEqual({ tl: 10, tr: 10, br: 10, bl: 10 });

    frame.borderRadius = 4;
    expect(img.contentCornerRadii).toEqual({ tl: 4, tr: 4, br: 4, bl: 4 });

    frame.borderRadius = 0;
    expect(img.contentCornerRadii).toEqual({ tl: 0, tr: 0, br: 0, bl: 0 });
  });
});

describe('TextFrameEngine — 외부 둥근 프레임 오버랩 회피', () => {
  it('둥근 오버레이(zIndex 2)는 AABB가 아닌 현(chord)만 회피해 빈 코너를 채운다', () => {
    const content = 'A'.repeat(80);
    const overlayOf = (borderRadius: FrameBorderRadius | undefined): FrameData => ({
      type: 'frame',
      id: 'overlay',
      position: 'absolute',
      left: 0,
      top: 0,
      width: 40,
      height: 40,
      zIndex: 2,
      ...(borderRadius !== undefined ? { borderRadius } : {}),
    });

    // 둥근 오버레이: 상단 코너 현만 차단 → 좌측 빈 코너에 텍스트가 배치된다.
    const rounded = buildPage([
      textHolderOf({ id: 'text-f', textFrameId: 'tf', width: 100, height: 40, zIndex: 1, content }),
      overlayOf(15),
    ]);
    const roundedLine = firstLineOf(textEngineOf(rounded, 'tf'))!;
    expect(roundedLine.parts.length).toBe(2);
    expect(roundedLine.parts[0]!.left).toBe(0);
    expect(roundedLine.parts[0]!.width).toBeGreaterThan(0);
    expect(roundedLine.parts[0]!.width).toBeLessThan(15);

    // 직각 오버레이: AABB 전체를 차단 → 첫 파트가 오버레이 우측(40mm)에서 시작한다.
    const square = buildPage([
      textHolderOf({ id: 'text-f', textFrameId: 'tf', width: 100, height: 40, zIndex: 1, content }),
      overlayOf(undefined),
    ]);
    const squareLine = firstLineOf(textEngineOf(square, 'tf'))!;
    expect(squareLine.parts.length).toBe(1);
    expect(squareLine.parts[0]!.left).toBeCloseTo(40, 3);
  });
});

describe('TextFrameEngine — contour 이미지 코너 클리핑 오버랩', () => {
  it('borderRadius 있는 contour 이미지는 코너 바깥 불투명 픽셀을 오버랩에서 제외한다', () => {
    const content = 'A'.repeat(80);
    const imageFrameOf = (borderRadius: FrameBorderRadius | undefined): FrameData => ({
      type: 'frame',
      id: 'img-f',
      position: 'absolute',
      left: 0,
      top: 0,
      width: 40,
      height: 40,
      zIndex: 2,
      ...(borderRadius !== undefined ? { borderRadius } : {}),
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
        textWrapMode: 'contour',
      },
    });

    // 완전 불투명 40×40 RGBA 픽셀 (모든 픽셀 alpha=255).
    const opaque: RgbaData = {
      width: 40,
      height: 40,
      data: (() => {
        const data = new Uint8Array(40 * 40 * 4);
        for (let i = 0; i < 40 * 40; i++) {
          data[i * 4 + 3] = 255;
        }
        return data;
      })(),
    };

    const rounded = buildPage([
      textHolderOf({ id: 'text-f', textFrameId: 'tf', width: 100, height: 40, zIndex: 1, content }),
      imageFrameOf(15),
    ]);
    const imgEngine = rounded.findEngineById('img') as ImageEngine;
    imgEngine.rgbaData = opaque;
    rounded.refreshAllTextFrameOverlays(true);

    const roundedLine = firstLineOf(textEngineOf(rounded, 'tf'))!;
    expect(roundedLine.parts.length).toBe(2);
    expect(roundedLine.parts[0]!.left).toBe(0);
    expect(roundedLine.parts[0]!.width).toBeGreaterThan(0);
    expect(roundedLine.parts[0]!.width).toBeLessThan(15);

    const square = buildPage([
      textHolderOf({ id: 'text-f', textFrameId: 'tf', width: 100, height: 40, zIndex: 1, content }),
      imageFrameOf(undefined),
    ]);
    const squareImg = square.findEngineById('img') as ImageEngine;
    squareImg.rgbaData = opaque;
    square.refreshAllTextFrameOverlays(true);

    const squareLine = firstLineOf(textEngineOf(square, 'tf'))!;
    expect(squareLine.parts.length).toBe(1);
    expect(squareLine.parts[0]!.left).toBeCloseTo(40, 3);
  });
});

describe('overlayHashKey — borderRadius 변경 감지', () => {
  it('오버레이 프레임의 borderRadius 변경 시 해시 키가 바뀌고 cr 키가 포함된다', () => {
    const page = buildPage([
      textHolderOf({ id: 'text-f', textFrameId: 'tf', width: 100, height: 40, zIndex: 1 }),
      {
        type: 'frame',
        id: 'overlay',
        position: 'absolute',
        left: 0,
        top: 0,
        width: 40,
        height: 40,
        zIndex: 2,
      },
    ]);
    const overlay = page.findEngineById('overlay') as FrameEngine;

    const before = overlayHashKey(overlay, 0, 0);
    expect(before).not.toContain(',cr:');

    overlay.borderRadius = 15;
    const after = overlayHashKey(overlay, 0, 0);

    expect(after).not.toBe(before);
    expect(after).toContain(',cr:');
  });
});

describe('FrameEngine.printPostData — 자식 이미지 clipBorderRadius', () => {
  const imageFrameOf = (borderRadius: FrameBorderRadius | undefined): FrameData => ({
    type: 'frame',
    id: 'img-f',
    position: 'absolute',
    left: 0,
    top: 0,
    width: 40,
    height: 40,
    ...(borderRadius !== undefined ? { borderRadius } : {}),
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
    },
  });

  it('borderRadius가 있으면 자식 이미지 printPostData에 clipBorderRadius가 포함된다', () => {
    const page = buildPage([imageFrameOf(10)]);
    const frame = page.findEngineById('img-f') as FrameEngine;
    const imageEntry = frame.printPostData.find((entry) => entry.data.type === 'image');
    expect(imageEntry).toBeDefined();
    expect(imageEntry!.clipBorderRadius).toEqual({ tl: 10, tr: 10, br: 10, bl: 10 });
  });

  it('borderRadius가 없으면 clipBorderRadius 키가 생략된다', () => {
    const page = buildPage([imageFrameOf(undefined)]);
    const frame = page.findEngineById('img-f') as FrameEngine;
    const imageEntry = frame.printPostData.find((entry) => entry.data.type === 'image');
    expect(imageEntry).toBeDefined();
    expect(imageEntry).not.toHaveProperty('clipBorderRadius');
  });
});
