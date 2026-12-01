import { describe, expect, it } from 'vitest';
import type { FrameData, PageData } from '@/types';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { PageEngine } from './page-engine';
import type { FrameEngine } from './frame-engine';
import { overlayHashKey } from './paragraph-overlap';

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

const frameOf = (shape: 'rect' | 'ellipse' | undefined): FrameData => ({
  type: 'frame',
  id: 'f1',
  position: 'absolute',
  left: 0,
  top: 0,
  width: 40,
  height: 40,
  ...(shape !== undefined ? { shape } : {}),
});

describe('FrameEngine — shape 데이터 계약 (omit-when-undefined)', () => {
  it("shape: 'rect' 주입 → extractData에 shape 키 부재", () => {
    const page = buildPage([frameOf('rect')]);
    const frame = page.findEngineById('f1') as FrameEngine;
    expect(frame.extractData).not.toHaveProperty('shape');
    expect(frame.isEllipse).toBe(false);
  });

  it("shape: 'ellipse' 주입 → extractData에 보존 + isEllipse true", () => {
    const page = buildPage([frameOf('ellipse')]);
    const frame = page.findEngineById('f1') as FrameEngine;
    expect(frame.extractData.shape).toBe('ellipse');
    expect(frame.isEllipse).toBe(true);
  });

  it('shape 없는 문서 round-trip이 byte-identical (extractData → 재주입 → JSON 동일)', () => {
    const page = buildPage([frameOf(undefined)]);
    const frame = page.findEngineById('f1') as FrameEngine;
    const first = JSON.stringify(frame.extractData);
    frame.data = frame.extractData;
    expect(JSON.stringify(frame.extractData)).toBe(first);
  });

  it("shape setter: 'ellipse'는 저장하고 'rect'/undefined는 사각형으로 정규화한다", () => {
    const page = buildPage([frameOf(undefined)]);
    const frame = page.findEngineById('f1') as FrameEngine;

    frame.shape = 'ellipse';
    expect(frame.isEllipse).toBe(true);

    frame.shape = 'rect';
    expect(frame.isEllipse).toBe(false);

    frame.shape = undefined;
    expect(frame.isEllipse).toBe(false);
  });
});

describe('FrameEngine.effectiveEllipseStrokeWidthMm — 균일 두께 단일 스트로크', () => {
  const frameWithBorders = (shape: 'ellipse' | undefined, widths: number[]): FrameData => ({
    type: 'frame',
    id: 'f1',
    position: 'absolute',
    left: 0,
    top: 0,
    width: 40,
    height: 40,
    ...(shape !== undefined ? { shape } : {}),
    borderTopWidth: widths[0],
    borderRightWidth: widths[1],
    borderBottomWidth: widths[2],
    borderLeftWidth: widths[3],
  });

  it('4면 (1,0,2,0) → 최댓값 2', () => {
    const page = buildPage([frameWithBorders('ellipse', [1, 0, 2, 0])]);
    const frame = page.findEngineById('f1') as FrameEngine;
    expect(frame.effectiveEllipseStrokeWidthMm).toBe(2);
  });

  it('4면 전부 0 → 0', () => {
    const page = buildPage([frameWithBorders('ellipse', [0, 0, 0, 0])]);
    const frame = page.findEngineById('f1') as FrameEngine;
    expect(frame.effectiveEllipseStrokeWidthMm).toBe(0);
  });

  it('사각형 프레임이면 두께가 있어도 0 (타원 전용)', () => {
    const page = buildPage([frameWithBorders(undefined, [1, 1, 1, 1])]);
    const frame = page.findEngineById('f1') as FrameEngine;
    expect(frame.effectiveEllipseStrokeWidthMm).toBe(0);
  });
});

describe('FrameEngine.printPostData — 자식 이미지 clipShape', () => {
  const imageFrameOf = (shape: 'ellipse' | undefined): FrameData => ({
    type: 'frame',
    id: 'img-f',
    position: 'absolute',
    left: 0,
    top: 0,
    width: 40,
    height: 40,
    ...(shape !== undefined ? { shape } : {}),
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

  it('shape ellipse면 자식 이미지 printPostData에 clipShape가 포함되고 clipBorderRadius는 생략된다', () => {
    const page = buildPage([imageFrameOf('ellipse')]);
    const frame = page.findEngineById('img-f') as FrameEngine;
    const imageEntry = frame.printPostData.find((entry) => entry.data.type === 'image');
    expect(imageEntry).toBeDefined();
    expect(imageEntry!.clipShape).toBe('ellipse');
    expect(imageEntry).not.toHaveProperty('clipBorderRadius');
  });

  it('사각형 프레임이면 clipShape/clipBorderRadius 키가 모두 생략된다', () => {
    const page = buildPage([imageFrameOf(undefined)]);
    const frame = page.findEngineById('img-f') as FrameEngine;
    const imageEntry = frame.printPostData.find((entry) => entry.data.type === 'image');
    expect(imageEntry).toBeDefined();
    expect(imageEntry).not.toHaveProperty('clipShape');
    expect(imageEntry).not.toHaveProperty('clipBorderRadius');
  });
});

describe('overlayHashKey — shape(타원) 반영', () => {
  const overlayOf = (shape: 'ellipse' | undefined): FrameData => ({
    type: 'frame',
    id: 'overlay',
    position: 'absolute',
    left: 0,
    top: 0,
    width: 40,
    height: 40,
    zIndex: 2,
    ...(shape !== undefined ? { shape } : {}),
  });

  it('타원 오버레이는 ,sh: 키가 포함되고 사각형은 미포함이다', () => {
    const ellipsePage = buildPage([overlayOf('ellipse')]);
    const ellipse = ellipsePage.findEngineById('overlay') as FrameEngine;
    expect(overlayHashKey(ellipse, 0, 0)).toContain(',sh:40x40');

    const rectPage = buildPage([overlayOf(undefined)]);
    const rect = rectPage.findEngineById('overlay') as FrameEngine;
    expect(overlayHashKey(rect, 0, 0)).not.toContain(',sh:');
  });

  it('shape 변경 시 해시 키가 바뀌어 형제 텍스트 재조판을 트리거한다', () => {
    const page = buildPage([overlayOf(undefined)]);
    const overlay = page.findEngineById('overlay') as FrameEngine;
    const before = overlayHashKey(overlay, 0, 0);

    overlay.shape = 'ellipse';
    const after = overlayHashKey(overlay, 0, 0);

    expect(after).not.toBe(before);
    expect(after).toContain(',sh:');
  });
});
