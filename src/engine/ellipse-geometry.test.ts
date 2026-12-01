import { describe, expect, it } from 'vitest';
import {
  computeEllipseLineInsetsMm,
  computeEllipseOverlaySpanMm,
  isPointInsideEllipseMm,
  normalizeFrameShape,
  toEllipseOverlayHashKey,
} from './ellipse-geometry';

describe('normalizeFrameShape — omit-when-undefined', () => {
  it("'ellipse'만 통과시키고 그 외는 undefined로 수렴한다", () => {
    expect(normalizeFrameShape('ellipse')).toBe('ellipse');
    expect(normalizeFrameShape('rect')).toBeUndefined();
    expect(normalizeFrameShape(undefined)).toBeUndefined();
  });
});

describe('computeEllipseLineInsetsMm — 내부 텍스트 라인 좌/우 현 인셋', () => {
  const base = {
    frameWidthMm: 40,
    frameHeightMm: 40,
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
    columnLeftOffsetMm: 0,
    columnWidthMm: 40,
    lineRelTopMm: 0,
    glyphHeightMm: 4,
  };

  it('40×40(원) 줄 [4,8] → halfChord 12 → 인셋 8/8', () => {
    const r = computeEllipseLineInsetsMm({ ...base, lineRelTopMm: 4 });
    expect(r.leftInsetMm).toBeCloseTo(8, 6);
    expect(r.rightInsetMm).toBeCloseTo(8, 6);
  });

  it('40×40(원) 최상단 줄 [0,4] → 꼭대기 접선점(y=0)에서 halfChord 0 → 전폭 인셋 20/20', () => {
    expect(computeEllipseLineInsetsMm(base)).toEqual({
      leftInsetMm: 20,
      rightInsetMm: 20,
    });
  });

  it('중심 근처 라인 [16,20] → halfChord ≈ 19.596 → 인셋 ≈ 0.404', () => {
    const r = computeEllipseLineInsetsMm({ ...base, lineRelTopMm: 16, glyphHeightMm: 4 });
    expect(r.leftInsetMm).toBeCloseTo(0.404, 3);
    expect(r.rightInsetMm).toBeCloseTo(0.404, 3);
  });

  it('좌우 패딩이 폭 이상이면 콘텐츠 타원 축이 0 → 인셋 0/0', () => {
    expect(
      computeEllipseLineInsetsMm({
        ...base,
        padding: { top: 0, right: 0, bottom: 0, left: 40 },
      }),
    ).toEqual({ leftInsetMm: 0, rightInsetMm: 0 });
  });

  it('dy >= ry_c 수렴: 패딩 top=35 → ry_c=2.5, 밴드 y=35 → halfChord 0 → 전폭 인셋 20/20', () => {
    const r = computeEllipseLineInsetsMm({
      ...base,
      padding: { top: 35, right: 0, bottom: 0, left: 0 },
      lineRelTopMm: 0,
      glyphHeightMm: 1,
    });
    expect(r.leftInsetMm).toBeCloseTo(20, 3);
    expect(r.rightInsetMm).toBeCloseTo(20, 3);
  });
});

describe('computeEllipseOverlaySpanMm — 외부 텍스트 오버랩 회피 현', () => {
  const rect = { left: 0, top: 0, right: 40, bottom: 20 };

  it('40×20 최상단 밴드 [0,4] → half 16 → { minX: 4, maxX: 36 }', () => {
    expect(computeEllipseOverlaySpanMm({ rect, bandTop: 0, bandBottom: 4 })).toEqual({
      minX: 4,
      maxX: 36,
    });
  });

  it('중심 밴드 [10,14] → half 20 → { minX: 0, maxX: 40 }', () => {
    expect(computeEllipseOverlaySpanMm({ rect, bandTop: 10, bandBottom: 14 })).toEqual({
      minX: 0,
      maxX: 40,
    });
  });

  it('비대칭 pad(왼쪽 10mm) → 중심 이동(15) → { minX: -5, maxX: 35 }', () => {
    expect(
      computeEllipseOverlaySpanMm({
        rect,
        pad: { top: 0, right: 0, bottom: 0, left: 10 },
        bandTop: 0,
        bandBottom: 4,
      }),
    ).toEqual({ minX: -5, maxX: 35 });
  });

  it('밴드가 타원 y 범위 밖이면 null', () => {
    expect(computeEllipseOverlaySpanMm({ rect, bandTop: 30, bandBottom: 34 })).toBeNull();
    expect(computeEllipseOverlaySpanMm({ rect, bandTop: -10, bandBottom: -6 })).toBeNull();
  });
});

describe('isPointInsideEllipseMm — contour 픽셀 내부 판정', () => {
  const rect = { left: 0, top: 0, right: 40, bottom: 20 };

  it('코너 바깥 점 (2,2) → false', () => {
    expect(isPointInsideEllipseMm(2, 2, rect)).toBe(false);
  });

  it('중심 (20,10) → true', () => {
    expect(isPointInsideEllipseMm(20, 10, rect)).toBe(true);
  });

  it('좌단 정점 (0,10) → true (경계 포함)', () => {
    expect(isPointInsideEllipseMm(0, 10, rect)).toBe(true);
  });

  it('사각형 밖 → false', () => {
    expect(isPointInsideEllipseMm(-1, 10, rect)).toBe(false);
    expect(isPointInsideEllipseMm(41, 10, rect)).toBe(false);
  });
});

describe('toEllipseOverlayHashKey', () => {
  it('µm 정밀도 반올림 + "WxH" 형식', () => {
    expect(toEllipseOverlayHashKey(40, 20)).toBe('40x20');
    expect(toEllipseOverlayHashKey(40.123456, 20.987654)).toBe('40.123x20.988');
  });
});
