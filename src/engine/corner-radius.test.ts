import { describe, expect, it } from 'vitest';
import {
  computeCornerLineInsetsMm,
  flipBorderRadius,
  normalizeBorderRadius,
  resolveEffectiveCornerRadii,
  type CornerLineInsetParams,
} from './corner-radius';

/**
 * `computeCornerLineInsetsMm` 입력의 기본값(40×40 프레임, 반경 10mm, 패딩 없음,
 * 단일 컬럼 40mm)을 만들고 선택적으로 덮어쓴다.
 *
 * @param overrides - 기본값에서 덮어쓸 필드
 * @returns 계산 파라미터
 * @throws 없음
 */
const insetParams = (
  overrides: Partial<CornerLineInsetParams> = {},
): CornerLineInsetParams => ({
  frameWidthMm: 40,
  frameHeightMm: 40,
  effectiveRadii: { tl: 10, tr: 10, br: 10, bl: 10 },
  padding: { top: 0, right: 0, bottom: 0, left: 0 },
  columnLeftOffsetMm: 0,
  columnWidthMm: 40,
  lineRelTopMm: 0,
  glyphHeightMm: 4,
  ...overrides,
});

describe('normalizeBorderRadius — omit-when-zero 직렬화', () => {
  it('스칼라 0은 직각으로 정규화되어 undefined를 반환한다', () => {
    expect(normalizeBorderRadius(0)).toBeUndefined();
  });

  it('모든 모서리가 0인 객체는 직각으로 정규화되어 undefined를 반환한다', () => {
    expect(normalizeBorderRadius({ tl: 0, tr: 0 })).toBeUndefined();
    expect(normalizeBorderRadius({ tl: 0, tr: 0, br: 0, bl: 0 })).toBeUndefined();
  });

  it('네 모서리가 동일한 양수이면 스칼라로 축약한다', () => {
    expect(normalizeBorderRadius({ tl: 5, tr: 5, br: 5, bl: 5 })).toBe(5);
  });
});

describe('resolveEffectiveCornerRadii — CSS Level 3 비례 축소', () => {
  it('W=20, H=10, r=10일 때 f=0.5로 모든 반경이 5mm로 축소된다', () => {
    expect(resolveEffectiveCornerRadii(10, 20, 10)).toEqual({
      tl: 5,
      tr: 5,
      br: 5,
      bl: 5,
    });
  });

  it('축소가 필요 없는 반경은 원래 값을 그대로 유지한다', () => {
    expect(resolveEffectiveCornerRadii(10, 40, 40)).toEqual({
      tl: 10,
      tr: 10,
      br: 10,
      bl: 10,
    });
  });
});

describe('flipBorderRadius — 대칭 이동', () => {
  it('horizontal 반전은 좌우 모서리를 스왑한다', () => {
    expect(flipBorderRadius({ tl: 1, tr: 2, br: 3, bl: 4 }, 'horizontal')).toEqual({
      tl: 2,
      tr: 1,
      br: 4,
      bl: 3,
    });
  });

  it('vertical 반전은 상하 모서리를 스왑한다', () => {
    expect(flipBorderRadius({ tl: 1, tr: 2, br: 3, bl: 4 }, 'vertical')).toEqual({
      tl: 4,
      tr: 3,
      br: 2,
      bl: 1,
    });
  });

  it('both 반전은 두 축 모두(180° 회전) 스왑한다', () => {
    expect(flipBorderRadius({ tl: 1, tr: 2, br: 3, bl: 4 }, 'both')).toEqual({
      tl: 3,
      tr: 4,
      br: 1,
      bl: 2,
    });
  });

  it('직각 반경은 반전해도 undefined다', () => {
    expect(flipBorderRadius(0, 'horizontal')).toBeUndefined();
  });
});

describe('computeCornerLineInsetsMm — 줄 잉크 밴드의 좌/우 현 인셋', () => {
  it('패딩 0, 반경 10mm에서 y=0 줄은 좌/우 모두 10mm 인셋된다', () => {
    expect(computeCornerLineInsetsMm(insetParams({ lineRelTopMm: 0 }))).toEqual({
      leftInsetMm: 10,
      rightInsetMm: 10,
    });
  });

  it('y=5 줄은 원호 중간 지점에서 좌우 동일한 부분 인셋을 갖는다', () => {
    const result = computeCornerLineInsetsMm(insetParams({ lineRelTopMm: 5 }));
    // x = r - sqrt(r² - dy²) = 10 - sqrt(75)
    expect(result.leftInsetMm).toBeCloseTo(10 - Math.sqrt(75), 3);
    expect(result.rightInsetMm).toBeCloseTo(10 - Math.sqrt(75), 3);
  });

  it('y=10 줄은 코너 원호 아래로 벗어나 인셋이 0이다', () => {
    expect(computeCornerLineInsetsMm(insetParams({ lineRelTopMm: 10 }))).toEqual({
      leftInsetMm: 0,
      rightInsetMm: 0,
    });
  });

  it('대칭 패딩 2mm, 반경 10mm는 내측 반경 8mm 원호를 따라 인셋한다', () => {
    // 콘텐츠 폭 = 40 - 2 - 2 = 36mm
    const result = computeCornerLineInsetsMm(
      insetParams({
        padding: { top: 2, right: 2, bottom: 2, left: 2 },
        columnWidthMm: 36,
        lineRelTopMm: 0,
      }),
    );
    // 콘텐츠 최상단(y=2)에서 동심 내측 반경(8mm)이 그대로 인셋 폭이 된다.
    expect(result.leftInsetMm).toBeCloseTo(8, 3);
    expect(result.rightInsetMm).toBeCloseTo(8, 3);
  });

  it('패딩이 반경 이상이면 추가 코너 인셋이 0이다', () => {
    const result = computeCornerLineInsetsMm(
      insetParams({
        effectiveRadii: { tl: 4, tr: 4, br: 4, bl: 4 },
        padding: { top: 5, right: 5, bottom: 5, left: 5 },
        columnWidthMm: 30,
        lineRelTopMm: 0,
      }),
    );
    expect(result).toEqual({ leftInsetMm: 0, rightInsetMm: 0 });
  });

  it('2단 프레임에서 좌측 단은 tl/bl만, 우측 단은 tr/br만 인셋된다', () => {
    const leftTop = computeCornerLineInsetsMm(
      insetParams({ columnLeftOffsetMm: 0, columnWidthMm: 20, lineRelTopMm: 0 }),
    );
    expect(leftTop.leftInsetMm).toBeCloseTo(10, 3);
    expect(leftTop.rightInsetMm).toBe(0);

    const rightTop = computeCornerLineInsetsMm(
      insetParams({ columnLeftOffsetMm: 20, columnWidthMm: 20, lineRelTopMm: 0 }),
    );
    expect(rightTop.leftInsetMm).toBe(0);
    expect(rightTop.rightInsetMm).toBeCloseTo(10, 3);

    const leftBottom = computeCornerLineInsetsMm(
      insetParams({ columnLeftOffsetMm: 0, columnWidthMm: 20, lineRelTopMm: 36 }),
    );
    expect(leftBottom.leftInsetMm).toBeCloseTo(10, 3);
    expect(leftBottom.rightInsetMm).toBe(0);

    const rightBottom = computeCornerLineInsetsMm(
      insetParams({ columnLeftOffsetMm: 20, columnWidthMm: 20, lineRelTopMm: 36 }),
    );
    expect(rightBottom.leftInsetMm).toBe(0);
    expect(rightBottom.rightInsetMm).toBeCloseTo(10, 3);
  });
});
