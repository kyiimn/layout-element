/**
 * 모서리 둥글기(borderRadius) 정규화 및 기하 연산 순수 함수 모듈.
 *
 * 프레임 전용 속성 `FrameData.borderRadius`(단위 mm)의 모든 계산을 소유한다
 * (엔진-우선 원칙 — DOM은 이 모듈의 결과를 표시만 한다):
 * - 직렬화 정규화 (`normalizeBorderRadius` — omit-when-zero 바이트 동일성)
 * - CSS Backgrounds & Borders Level 3 코너 중첩 비례 축소 (`resolveEffectiveCornerRadii`)
 * - 패딩 반영 동심 내측 반경 (`resolveContentCornerRadii`)
 * - 좌우/상하 반전 대칭 이동 (`flipBorderRadius`)
 * - 내부 텍스트 라인 세로 잉크 밴드의 좌/우 현(chord) 인셋 (`computeCornerLineInsetsMm`)
 * - 외부 텍스트 오버랩 회피용 둥근 사각형 수평 교차 현 (`computeRoundedRectOverlaySpanMm`)
 * - 이미지 'contour' 픽셀 판정용 점 내부 판정 (`isPointInsideRoundedRectMm`)
 *
 * @file src/engine/corner-radius.ts
 */

import type { FrameBorderRadius, ResolvedCornerRadii } from "../types/layout/frame.type";
import { isPositiveFiniteNumber } from "./color-resolver";

/**
 * 네 모서리가 모두 0인 반경 객체 — 정규화/계산의 공유 0값 (동결 불변).
 *
 * 모서리가 없는 프레임의 계산 결과로 재사용되며, 소비자는 값을 변형하지 않는다.
 */
export const ZERO_CORNER_RADII: ResolvedCornerRadii = Object.freeze({
  tl: 0,
  tr: 0,
  br: 0,
  bl: 0,
});

/** 반경 값의 직렬화 정밀도 — mm 소수 3자리 (µm 단위) 로 반올림한다. */
const CORNER_VALUE_PRECISION = 1000;

/**
 * 입력 반경 값을 계산 가능한 값으로 정규화한다.
 *
 * 유한(finite)한 양수만 유효하며, 그 외(`undefined`/`NaN`/`Infinity`/음수)는 `0`으로
 * 치환한다. 유효한 값은 해시·직렬화 안정성을 위해 mm 소수 3자리로 반올림한다.
 *
 * @param v - 원시 반경 값 (mm)
 * @returns 정규화된 반경 (v ≤ 0 또는 비유수이면 0)
 * @throws 없음
 */
export const sanitizeCornerValue = (v: number | undefined): number => {
  if (!isPositiveFiniteNumber(v)) return 0;
  return Math.round(v * CORNER_VALUE_PRECISION) / CORNER_VALUE_PRECISION;
};

/**
 * 입력된 `FrameBorderRadius`를 4모서리 숫자 객체로 풀어서 반환한다 (클램핑 전 원시 값).
 *
 * 스칼라 입력은 네 모서리에 동일하게 적용하고, 객체 입력은 모서리별로
 * `sanitizeCornerValue`를 통과시킨다. 모든 모서리가 0이면 공유 0값
 * `ZERO_CORNER_RADII`를 반환한다.
 *
 * @param borderRadius - 프레임에 주입된 모서리 둥글기 (없으면 직각)
 * @returns 4모서리 반경 (tl/tr/br/bl, mm)
 * @throws 없음
 *
 * @example
 * ```ts
 * unpackBorderRadius(5);            // { tl: 5, tr: 5, br: 5, bl: 5 }
 * unpackBorderRadius({ tl: 2 });    // { tl: 2, tr: 0, br: 0, bl: 0 }
 * unpackBorderRadius(undefined);    // ZERO_CORNER_RADII
 * ```
 */
export const unpackBorderRadius = (
  borderRadius: FrameBorderRadius | undefined,
): ResolvedCornerRadii => {
  if (borderRadius === undefined) return ZERO_CORNER_RADII;
  if (typeof borderRadius === "number") {
    const r = sanitizeCornerValue(borderRadius);
    if (r === 0) return ZERO_CORNER_RADII;
    return { tl: r, tr: r, br: r, bl: r };
  }
  const tl = sanitizeCornerValue(borderRadius.tl);
  const tr = sanitizeCornerValue(borderRadius.tr);
  const br = sanitizeCornerValue(borderRadius.br);
  const bl = sanitizeCornerValue(borderRadius.bl);
  if (tl === 0 && tr === 0 && br === 0 && bl === 0) return ZERO_CORNER_RADII;
  return { tl, tr, br, bl };
};

/**
 * 직렬화 바이트 동일성(omit-when-zero)을 보장하도록 `FrameBorderRadius`를 정규화한다.
 *
 * - 4모서리가 모두 0이면 `undefined` 반환 (키 생략 — 기존 문서와 100% 바이트 동일)
 * - 4모서리가 모두 동일한 양수이면 단일 `number` 반환
 * - 그 외에는 0보다 큰 모서리 키만 가진 객체 반환 (`exactOptionalPropertyTypes` 준수)
 *
 * @param borderRadius - 정규화할 모서리 둥글기
 * @returns 정규화된 값 (직각이면 `undefined`)
 * @throws 없음
 *
 * @example
 * ```ts
 * normalizeBorderRadius(0);                     // undefined
 * normalizeBorderRadius({ tl: 0, tr: 0 });      // undefined
 * normalizeBorderRadius({ tl: 3, tr: 3, br: 3, bl: 3 }); // 3
 * normalizeBorderRadius({ tl: 5, tr: 0, br: 5, bl: 0 }); // { tl: 5, br: 5 }
 * ```
 */
export const normalizeBorderRadius = (
  borderRadius: FrameBorderRadius | undefined,
): FrameBorderRadius | undefined => {
  const { tl, tr, br, bl } = unpackBorderRadius(borderRadius);
  if (tl === 0 && tr === 0 && br === 0 && bl === 0) return undefined;
  if (tl === tr && tr === br && br === bl) return tl;
  return {
    ...(isPositiveFiniteNumber(tl) && { tl }),
    ...(isPositiveFiniteNumber(tr) && { tr }),
    ...(isPositiveFiniteNumber(br) && { br }),
    ...(isPositiveFiniteNumber(bl) && { bl }),
  };
};

/**
 * `ResolvedCornerRadii`에 0보다 큰 반경이 하나라도 있는지 확인한다.
 *
 * @param radii - 판정할 반경 (없으면 false)
 * @returns 하나라도 양수 반경이 있으면 true
 * @throws 없음
 */
export const hasNonZeroCornerRadius = (radii: ResolvedCornerRadii | undefined): boolean => {
  if (!radii) return false;
  return isPositiveFiniteNumber(radii.tl) || isPositiveFiniteNumber(radii.tr)
    || isPositiveFiniteNumber(radii.br) || isPositiveFiniteNumber(radii.bl);
};

/**
 * CSS Backgrounds & Borders Level 3 규격에 따라 프레임 크기(widthMm, heightMm)에
 * 맞게 인접 코너 반경의 합이 변의 길이를 넘지 않도록 비례 축소된 유효 반경을 반환한다.
 *
 * 축소 비율은
 * `f = min(1, W/(tl+tr), W/(bl+br), H/(tl+bl), H/(tr+br))`이며(분모 0 항 제외),
 * 모든 반경에 `f`를 곱해 원호가 서로 겹치지 않게 한다.
 * `W ≤ 0` 또는 `H ≤ 0`이면 모든 유효 반경은 0이다.
 *
 * @param borderRadius - 프레임에 주입된 모서리 둥글기
 * @param widthMm - 프레임 외곽 폭 (mm)
 * @param heightMm - 프레임 외곽 높이 (mm)
 * @returns 클램핑된 유효 외곽 4모서리 반경 (mm)
 * @throws 없음
 *
 * @example
 * ```ts
 * // W=20, H=10, r=10 → f = 0.5 → 모든 반경 5mm로 축소
 * resolveEffectiveCornerRadii(10, 20, 10); // { tl: 5, tr: 5, br: 5, bl: 5 }
 * ```
 */
export const resolveEffectiveCornerRadii = (
  borderRadius: FrameBorderRadius | undefined,
  widthMm: number,
  heightMm: number,
): ResolvedCornerRadii => {
  const raw = unpackBorderRadius(borderRadius);
  if (!hasNonZeroCornerRadius(raw)) return ZERO_CORNER_RADII;
  if (!(widthMm > 0) || !(heightMm > 0)) return ZERO_CORNER_RADII;

  let f = 1;
  const topSum = raw.tl + raw.tr;
  if (topSum > widthMm) f = Math.min(f, widthMm / topSum);

  const bottomSum = raw.bl + raw.br;
  if (bottomSum > widthMm) f = Math.min(f, widthMm / bottomSum);

  const leftSum = raw.tl + raw.bl;
  if (leftSum > heightMm) f = Math.min(f, heightMm / leftSum);

  const rightSum = raw.tr + raw.br;
  if (rightSum > heightMm) f = Math.min(f, heightMm / rightSum);

  if (f >= 1) return raw;
  return {
    tl: Math.round(raw.tl * f * CORNER_VALUE_PRECISION) / CORNER_VALUE_PRECISION,
    tr: Math.round(raw.tr * f * CORNER_VALUE_PRECISION) / CORNER_VALUE_PRECISION,
    br: Math.round(raw.br * f * CORNER_VALUE_PRECISION) / CORNER_VALUE_PRECISION,
    bl: Math.round(raw.bl * f * CORNER_VALUE_PRECISION) / CORNER_VALUE_PRECISION,
  };
};

/**
 * 프레임의 4면 안쪽 여백(padding, mm).
 */
export type FramePaddingMm = {
  top: number;
  right: number;
  bottom: number;
  left: number;
};

export interface ClampedFramePaddingMm {
  readonly pTop: number;
  readonly pRight: number;
  readonly pBottom: number;
  readonly pLeft: number;
}

/**
 * 프레임 4면 패딩(단일 숫자 또는 객체)을 정규화한다.
 * 기본값은 음수를 0으로 클램핑하며, `clampNegative: false`이면 음수 오프셋을 보존한다.
 */
export const clampFramePaddingMm = (
  padding?: number | Partial<FramePaddingMm> | null,
  options?: { readonly clampNegative?: boolean },
): ClampedFramePaddingMm => {
  const clamp = options?.clampNegative !== false;
  const norm = (value: unknown): number => {
    if (typeof value !== "number" || !Number.isFinite(value)) return 0;
    return clamp ? Math.max(0, value) : value;
  };
  if (typeof padding === "number") {
    const v = norm(padding);
    return { pTop: v, pRight: v, pBottom: v, pLeft: v };
  }
  return {
    pTop: norm(padding?.top),
    pRight: norm(padding?.right),
    pBottom: norm(padding?.bottom),
    pLeft: norm(padding?.left),
  };
};

/**
 * 프레임의 유효 외곽 반경과 안쪽 여백(padding)으로부터
 * 콘텐츠 영역(`contentAbsRect`)에 적용될 동심 내측 모서리 반경을 계산한다.
 *
 * 각 모서리의 내측 반경은 인접한 가로·세로 패딩 중 작은 값만큼 외곽 반경에서
 * 뺀 동심 값 `max(0, r_k − min(P_x, P_y))`이다 (유클리드 평행 오프셋 —
 * 패딩 0이면 외곽 반경과 동일).
 *
 * @param effectiveOuterRadii - 클램핑된 프레임 외곽 유효 반경 (mm)
 * @param padding - 프레임 4면 안쪽 여백 (mm)
 * @returns 콘텐츠 영역의 내측 4모서리 반경 (모두 0이면 `ZERO_CORNER_RADII`)
 * @throws 없음
 *
 * @example
 * ```ts
 * // 외곽 r=10, 패딩 좌측·상단 2mm → 내측 반경 8mm
 * resolveContentCornerRadii(
 *   { tl: 10, tr: 10, br: 10, bl: 10 },
 *   { top: 2, right: 0, bottom: 0, left: 2 },
 * ); // { tl: 8, tr: 10, br: 10, bl: 8 }
 * ```
 */
export const resolveContentCornerRadii = (
  effectiveOuterRadii: ResolvedCornerRadii,
  padding: FramePaddingMm,
): ResolvedCornerRadii => {
  if (!hasNonZeroCornerRadius(effectiveOuterRadii)) return ZERO_CORNER_RADII;
  const { pTop, pRight, pBottom, pLeft } = clampFramePaddingMm(padding);

  const tl = Math.max(0, effectiveOuterRadii.tl - Math.min(pLeft, pTop));
  const tr = Math.max(0, effectiveOuterRadii.tr - Math.min(pRight, pTop));
  const br = Math.max(0, effectiveOuterRadii.br - Math.min(pRight, pBottom));
  const bl = Math.max(0, effectiveOuterRadii.bl - Math.min(pLeft, pBottom));

  if (tl === 0 && tr === 0 && br === 0 && bl === 0) return ZERO_CORNER_RADII;
  return { tl, tr, br, bl };
};

/**
 * 프레임 반전(`flipLayout`) 시 모서리 반경을 대칭 이동하여 정규화된 값으로 반환한다.
 *
 * - `horizontal`(좌우): tl↔tr, bl↔br
 * - `vertical`(상하): tl↔bl, tr↔br
 * - `both`: 두 축 모두 (180° 회전 — tl↔br, tr↔bl)
 *
 * 결과는 `normalizeBorderRadius`를 통과해 omit-when-zero 규약을 유지한다.
 *
 * @param borderRadius - 반전할 모서리 둥글기
 * @param axis - 반전 축
 * @returns 대칭 이동된 정규화 값 (직각이면 `undefined`)
 * @throws 없음
 *
 * @example
 * ```ts
 * flipBorderRadius({ tl: 5 }, 'horizontal'); // { tr: 5 }
 * flipBorderRadius({ tl: 5 }, 'vertical');   // { bl: 5 }
 * flipBorderRadius({ tl: 5 }, 'both');        // { br: 5 }
 * ```
 */
export const flipBorderRadius = (
  borderRadius: FrameBorderRadius | undefined,
  axis: "horizontal" | "vertical" | "both",
): FrameBorderRadius | undefined => {
  const raw = unpackBorderRadius(borderRadius);
  if (!hasNonZeroCornerRadius(raw)) return undefined;

  let { tl, tr, br, bl } = raw;
  if (axis === "horizontal" || axis === "both") {
    [tl, tr] = [tr, tl];
    [bl, br] = [br, bl];
  }
  if (axis === "vertical" || axis === "both") {
    [tl, bl] = [bl, tl];
    [tr, br] = [br, tr];
  }
  return normalizeBorderRadius({ tl, tr, br, bl });
};

/**
 * CSS `border-radius` 문자열을 생성한다 (`"tlMm trMm brMm blMm"` 형식).
 *
 * @param radii - 4모서리 반경 (mm)
 * @returns CSS 값 문자열 (모두 0이면 빈 문자열 — 기존 스타일과 동일)
 * @throws 없음
 *
 * @example
 * ```ts
 * toCssBorderRadiusMm({ tl: 3, tr: 0, br: 3, bl: 0 }); // "3mm 0mm 3mm 0mm"
 * toCssBorderRadiusMm(ZERO_CORNER_RADII);              // ""
 * ```
 */
export const toCssBorderRadiusMm = (radii: ResolvedCornerRadii): string => {
  if (!hasNonZeroCornerRadius(radii)) return "";
  return `${radii.tl}mm ${radii.tr}mm ${radii.br}mm ${radii.bl}mm`;
};

/**
 * 캐시 해시 키 생성용 문자열 (`"tl,tr,br,bl"` 형식).
 *
 * @param radii - 4모서리 반경 (없거나 모두 0이면 빈 문자열)
 * @returns 해시 키 조각 (빈 문자열이면 해시에 미포함 — 기존 해시와 바이트 동일)
 * @throws 없음
 *
 * @example
 * ```ts
 * toCornerRadiusHashKey({ tl: 5, tr: 0, br: 0, bl: 0 }); // "5,0,0,0"
 * toCornerRadiusHashKey(undefined);                        // ""
 * ```
 */
export const toCornerRadiusHashKey = (radii: ResolvedCornerRadii | undefined): string => {
  if (!radii || !hasNonZeroCornerRadius(radii)) return "";
  return `${radii.tl},${radii.tr},${radii.br},${radii.bl}`;
};

/**
 * `computeCornerLineInsetsMm`의 입력 파라미터.
 */
export type CornerLineInsetParams = {
  /** 프레임 외곽 폭 (mm) */
  frameWidthMm: number;
  /** 프레임 외곽 높이 (mm) */
  frameHeightMm: number;
  /** 클램핑된 프레임 외곽 모서리 반경 (mm) */
  effectiveRadii: ResolvedCornerRadii;
  /** 프레임 안쪽 여백 (mm) */
  padding: FramePaddingMm;
  /** 텍스트 프레임(콘텐츠 영역) 로컬 기준 현재 단(column)의 시작 X 오프셋 (mm) */
  columnLeftOffsetMm: number;
  /** 현재 단(column)의 폭 (mm) */
  columnWidthMm: number;
  /** 텍스트 프레임(콘텐츠 영역) 로컬 기준 현재 줄의 상단 Y 오프셋 (mm) */
  lineRelTopMm: number;
  /** 현재 줄의 글자 잉크 높이 (mm, 일반적으로 min(lineHeightMm, maxFontSizeMm)) */
  glyphHeightMm: number;
};

/**
 * `computeCornerLineInsetsMm`의 계산 결과 — 현재 단(column) 내부의 좌/우 인셋.
 */
export type CornerLineInsetsMm = {
  /** 해당 단(column)의 왼쪽 끝에서 둥근 모서리에 의해 가려지는 폭 (mm) */
  leftInsetMm: number;
  /** 해당 단(column)의 오른쪽 끝에서 둥근 모서리에 의해 가려지는 폭 (mm) */
  rightInsetMm: number;
};

/**
 * 텍스트 줄의 세로 잉크 밴드 `[yInkTop, yInkBottom]`이 프레임의 4모서리 원호와
 * 교차할 때, 현재 단(column) 내부에서 들여쓰기해야 하는 좌/우 인셋(mm)을 계산한다.
 *
 * 수학적 모델 (docs/ENGINE.md §20.2–§20.3):
 * - 각 모서리의 내측 유효 반경은 동심 값 `r_in = max(0, r − min(P_x, P_y))`이다.
 * - 상단 모서리(tl/tr)는 밴드 상단 `yInkTop`에서, 하단 모서리(bl/br)는 밴드 하단
 *   `yInkBottom`에서 평가한다 (y가 극단일수록 원호가 가장 안쪽으로 들어온다).
 * - 프레임 전체 가용 폭 `[xFrameMin, xFrameMax]`를 현재 단의 프레임 로컬 범위
 *   `[pLeft + columnLeftOffset, + columnWidth]`로 투영해 좌/우 인셋을 산출한다.
 * - 패딩이 반경 이상이면 콘텐츠 영역이 코너 사분면 밖에 있어 인셋은 자동으로 0이 된다.
 *
 * @param params - 줄 잉크 밴드·단 기하 파라미터
 * @returns `{ leftInsetMm, rightInsetMm }` (모서리가 없거나 밴드가 원호 밖이면 모두 0)
 * @throws 없음
 *
 * @example
 * ```ts
 * // 패딩 0, 반경 10mm 프레임(W=40, H=40)의 최상단 줄(y=0, 잉크 4mm):
 * computeCornerLineInsetsMm({
 *   frameWidthMm: 40, frameHeightMm: 40,
 *   effectiveRadii: { tl: 10, tr: 10, br: 10, bl: 10 },
 *   padding: { top: 0, right: 0, bottom: 0, left: 0 },
 *   columnLeftOffsetMm: 0, columnWidthMm: 40,
 *   lineRelTopMm: 0, glyphHeightMm: 4,
 * }); // → { leftInsetMm: 10, rightInsetMm: 10 } (y=0에서 원호 중심 높이)
 * ```
 */
export const computeCornerLineInsetsMm = (
  params: CornerLineInsetParams,
): CornerLineInsetsMm => {
  const {
    frameWidthMm: W,
    frameHeightMm: H,
    effectiveRadii: R,
    padding,
    columnLeftOffsetMm,
    columnWidthMm,
    lineRelTopMm,
    glyphHeightMm,
  } = params;

  if (!hasNonZeroCornerRadius(R) || !(W > 0) || !(H > 0) || !(columnWidthMm > 0)) {
    return { leftInsetMm: 0, rightInsetMm: 0 };
  }

  const { pTop, pRight, pBottom, pLeft } = clampFramePaddingMm(padding);

  // 프레임 로컬 세로 잉크 밴드 [yInkTop, yInkBottom]
  const yInkTop = Math.max(pTop, pTop + lineRelTopMm);
  const yInkBottom = Math.min(H - pBottom, yInkTop + Math.max(0, glyphHeightMm));

  let xFrameMin = pLeft;
  let xFrameMax = W - pRight;

  // 1. 좌상단 (tl): 상단 모서리는 y가 작을수록(yInkTop) 원호가 가장 많이 안쪽으로 들어온다.
  if (isPositiveFiniteNumber(R.tl) && yInkTop < R.tl) {
    const rInTl = Math.max(0, R.tl - Math.min(pLeft, pTop));
    if (rInTl > 0) {
      const dy = R.tl - yInkTop;
      const xTl = dy >= rInTl ? R.tl : R.tl - Math.sqrt(rInTl * rInTl - dy * dy);
      if (xTl > xFrameMin) xFrameMin = xTl;
    }
  }

  // 2. 우상단 (tr): yInkTop에서 평가
  if (isPositiveFiniteNumber(R.tr) && yInkTop < R.tr) {
    const rInTr = Math.max(0, R.tr - Math.min(pRight, pTop));
    if (rInTr > 0) {
      const dy = R.tr - yInkTop;
      const xTr =
        dy >= rInTr ? W - R.tr : W - R.tr + Math.sqrt(rInTr * rInTr - dy * dy);
      if (xTr < xFrameMax) xFrameMax = xTr;
    }
  }

  // 3. 좌하단 (bl): 하단 모서리는 y가 클수록(yInkBottom) 원호가 가장 많이 안쪽으로 들어온다.
  if (isPositiveFiniteNumber(R.bl) && yInkBottom > H - R.bl) {
    const rInBl = Math.max(0, R.bl - Math.min(pLeft, pBottom));
    if (rInBl > 0) {
      const dy = yInkBottom - (H - R.bl);
      const xBl = dy >= rInBl ? R.bl : R.bl - Math.sqrt(rInBl * rInBl - dy * dy);
      if (xBl > xFrameMin) xFrameMin = xBl;
    }
  }

  // 4. 우하단 (br): yInkBottom에서 평가
  if (isPositiveFiniteNumber(R.br) && yInkBottom > H - R.br) {
    const rInBr = Math.max(0, R.br - Math.min(pRight, pBottom));
    if (rInBr > 0) {
      const dy = yInkBottom - (H - R.br);
      const xBr =
        dy >= rInBr ? W - R.br : W - R.br + Math.sqrt(rInBr * rInBr - dy * dy);
      if (xBr < xFrameMax) xFrameMax = xBr;
    }
  }

  // 현재 단(column)의 프레임 로컬 가로 범위 [xColLeft, xColRight]로 투영
  const xColLeft = pLeft + columnLeftOffsetMm;
  const xColRight = xColLeft + columnWidthMm;

  const leftInsetMm = Math.min(
    columnWidthMm,
    Math.max(0, xFrameMin - xColLeft),
  );
  const rightInsetMm = Math.min(
    columnWidthMm,
    Math.max(0, xColRight - xFrameMax),
  );

  return { leftInsetMm, rightInsetMm };
};

/**
 * `computeRoundedRectOverlaySpanMm`의 입력 파라미터.
 */
export type RoundedRectOverlayBandParams = {
  /** 오버레이 프레임의 외곽 사각형 (절대 좌표 mm) */
  rect: { left: number; top: number; right: number; bottom: number };
  /** 클램핑된 오버레이 프레임의 유효 외곽 반경 (mm) */
  radii: ResolvedCornerRadii;
  /** 오버랩 간격 (textWrapOffset, mm) — 외곽 둥근 사각형을 바깥쪽으로 확장 */
  pad?: { top: number; right: number; bottom: number; left: number };
  /** 텍스트 라인의 세로 밴드 [bandTop, bandBottom] (절대 좌표 mm) */
  bandTop: number;
  /** 텍스트 라인의 세로 밴드 하단 (절대 좌표 mm) */
  bandBottom: number;
};

/**
 * 외부 텍스트 오버랩 회피(`'frame'` 모드 및 비이미지 프레임)용:
 * 둥근 사각형(오버랩 여백 pad 포함 확장)과 텍스트 줄의 세로 밴드
 * `[bandTop, bandBottom]`이 교차하는 수평 차단 구간 `[minX, maxX]`
 * (절대 좌표 mm)를 계산한다.
 *
 * - 텍스트 줄이 둥근 모서리의 잘려나간 빈 공간만 지나는 경우 `null`을 반환한다.
 * - 세로 밴드가 둥근 사각형의 직선 몸통 구간과 조금이라도 겹치면 전체 폭
 *   `[expLeft, expRight]`를 반환한다.
 * - 상단 코너 영역에만 걸치면 `y = min(bandBottom, topCornerBottom)`에서의
 *   현(chord) 폭을, 하단 코너 영역에만 걸치면 `y = max(bandTop, bottomCornerTop)`에서의
 *   현 폭을 반환한다 (밴드 내에서 가장 넓게 튀어나온 지점 = 가장 넓은 차단 폭).
 * - 확장 코너는 타원(가로 `rx = r + padX`, 세로 `ry = r + padY`)으로 근사한다.
 *
 * @param params - 오버레이 사각형·반경·간격·라인 밴드 파라미터
 * @returns 수평 차단 구간 (교차 없으면 `null`)
 * @throws 없음
 *
 * @example
 * ```ts
 * // 40×20 프레임(r=10)의 최상단 밴드 [0, 4]는 좌우 코너 현만 차단한다:
 * computeRoundedRectOverlaySpanMm({
 *   rect: { left: 0, top: 0, right: 40, bottom: 20 },
 *   radii: { tl: 10, tr: 10, br: 10, bl: 10 },
 *   bandTop: 0, bandBottom: 4,
 * }); // → { minX: 10 - √(10² - 6²) ≈ 2, maxX: 40 - 2 }
 * ```
 */
export const computeRoundedRectOverlaySpanMm = (
  params: RoundedRectOverlayBandParams,
): { minX: number; maxX: number } | null => {
  const { rect, radii, pad, bandTop, bandBottom } = params;
  const pTop = Math.max(0, pad?.top ?? 0);
  const pRight = Math.max(0, pad?.right ?? 0);
  const pBottom = Math.max(0, pad?.bottom ?? 0);
  const pLeft = Math.max(0, pad?.left ?? 0);

  const expLeft = rect.left - pLeft;
  const expRight = rect.right + pRight;
  const expTop = rect.top - pTop;
  const expBottom = rect.bottom + pBottom;

  if (bandBottom <= expTop || bandTop >= expBottom || expRight <= expLeft) {
    return null;
  }

  if (!hasNonZeroCornerRadius(radii)) {
    return { minX: expLeft, maxX: expRight };
  }

  // 외곽 확장된 각 코너의 타원 반경 (가로 rx = r + padX, 세로 ry = r + padY)
  const tlRx = isPositiveFiniteNumber(radii.tl) ? radii.tl + pLeft : 0;
  const tlRy = isPositiveFiniteNumber(radii.tl) ? radii.tl + pTop : 0;
  const trRx = isPositiveFiniteNumber(radii.tr) ? radii.tr + pRight : 0;
  const trRy = isPositiveFiniteNumber(radii.tr) ? radii.tr + pTop : 0;
  const blRx = isPositiveFiniteNumber(radii.bl) ? radii.bl + pLeft : 0;
  const blRy = isPositiveFiniteNumber(radii.bl) ? radii.bl + pBottom : 0;
  const brRx = isPositiveFiniteNumber(radii.br) ? radii.br + pRight : 0;
  const brRy = isPositiveFiniteNumber(radii.br) ? radii.br + pBottom : 0;

  // 좌측 경계 minX 계산 (밴드 내에서 가장 왼쪽으로 많이 튀어나온 점 = 가장 넓은 차단 폭)
  let minX = expLeft;
  const leftStraightTop = expTop + tlRy;
  const leftStraightBottom = expBottom - blRy;
  if (bandBottom <= leftStraightTop && tlRx > 0 && tlRy > 0) {
    // 밴드가 좌상단 코너 영역 [expTop, leftStraightTop] 안에만 존재: y = bandBottom에서 가장 넓음
    const y = Math.max(expTop, bandBottom);
    const dy = (leftStraightTop - y) / tlRy;
    minX = expLeft + tlRx * (1 - Math.sqrt(Math.max(0, 1 - dy * dy)));
  } else if (bandTop >= leftStraightBottom && blRx > 0 && blRy > 0) {
    // 밴드가 좌하단 코너 영역 [leftStraightBottom, expBottom] 안에만 존재: y = bandTop에서 가장 넓음
    const y = Math.min(expBottom, bandTop);
    const dy = (y - leftStraightBottom) / blRy;
    minX = expLeft + blRx * (1 - Math.sqrt(Math.max(0, 1 - dy * dy)));
  }

  // 우측 경계 maxX 계산 (밴드 내에서 가장 오른쪽으로 많이 튀어나온 점)
  let maxX = expRight;
  const rightStraightTop = expTop + trRy;
  const rightStraightBottom = expBottom - brRy;
  if (bandBottom <= rightStraightTop && trRx > 0 && trRy > 0) {
    const y = Math.max(expTop, bandBottom);
    const dy = (rightStraightTop - y) / trRy;
    maxX = expRight - trRx * (1 - Math.sqrt(Math.max(0, 1 - dy * dy)));
  } else if (bandTop >= rightStraightBottom && brRx > 0 && brRy > 0) {
    const y = Math.min(expBottom, bandTop);
    const dy = (y - rightStraightBottom) / brRy;
    maxX = expRight - brRx * (1 - Math.sqrt(Math.max(0, 1 - dy * dy)));
  }

  if (maxX <= minX) return null;
  return { minX, maxX };
};

/**
 * 이미지 `'contour'` 픽셀 오버랩 판정용:
 * 점 `(x, y)` (절대 좌표 mm)가 둥근 사각형 영역(`contentAbsRect` + `contentCornerRadii`)
 * 내부에 있는지 판정한다.
 *
 * 프레임의 둥근 모서리에 의해 잘려나간 코너 바깥의 픽셀을 오버랩 판정에서
 * 제외할 때 사용한다 — 코너 사분면 내의 점은 원 중심까지의 거리 제곱이
 * 반경 제곱보다 크면 바깥으로 판정한다.
 *
 * @param x - 판정 점 X (절대 좌표 mm)
 * @param y - 판정 점 Y (절대 좌표 mm)
 * @param rect - 둥근 사각형의 외곽 사각형 (절대 좌표 mm)
 * @param radii - 4모서리 반경 (없거나 모두 0이면 직사각형 판정)
 * @returns 점이 둥근 사각형 내부이면 true
 * @throws 없음
 * @example
 * ```ts
 * const rect = { left: 0, top: 0, right: 40, bottom: 20 };
 * const radii = { tl: 10, tr: 10, br: 10, bl: 10 };
 * // 좌상단 코너 사분면의 점 (2, 2): 중심 (10, 10)까지 거리² = 128 > 10² → 클리핑됨
 * isPointInsideRoundedRectMm(2, 2, rect, radii); // false
 * // 코너 사분면의 점 (5, 5): 거리² = 50 ≤ 10² → 내부
 * isPointInsideRoundedRectMm(5, 5, rect, radii); // true
 * ```
 */
export const isPointInsideRoundedRectMm = (
  x: number,
  y: number,
  rect: { left: number; top: number; right: number; bottom: number },
  radii: ResolvedCornerRadii | null | undefined,
): boolean => {
  if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
    return false;
  }
  if (!radii || !hasNonZeroCornerRadius(radii)) return true;

  // 좌상단 (tl)
  if (isPositiveFiniteNumber(radii.tl) && x < rect.left + radii.tl && y < rect.top + radii.tl) {
    const dx = rect.left + radii.tl - x;
    const dy = rect.top + radii.tl - y;
    if (dx * dx + dy * dy > radii.tl * radii.tl) return false;
  }
  // 우상단 (tr)
  if (isPositiveFiniteNumber(radii.tr) && x > rect.right - radii.tr && y < rect.top + radii.tr) {
    const dx = x - (rect.right - radii.tr);
    const dy = rect.top + radii.tr - y;
    if (dx * dx + dy * dy > radii.tr * radii.tr) return false;
  }
  // 우하단 (br)
  if (isPositiveFiniteNumber(radii.br) && x > rect.right - radii.br && y > rect.bottom - radii.br) {
    const dx = x - (rect.right - radii.br);
    const dy = y - (rect.bottom - radii.br);
    if (dx * dx + dy * dy > radii.br * radii.br) return false;
  }
  // 좌하단 (bl)
  if (isPositiveFiniteNumber(radii.bl) && x < rect.left + radii.bl && y > rect.bottom - radii.bl) {
    const dx = rect.left + radii.bl - x;
    const dy = y - (rect.bottom - radii.bl);
    if (dx * dx + dy * dy > radii.bl * radii.bl) return false;
  }
  return true;
};
