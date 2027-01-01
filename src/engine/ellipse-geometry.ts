/**
 * 타원(원/타원) 프레임 전용 정규화 및 기하 연산 순수 함수 모듈.
 *
 * 프레임 전용 속성 `FrameData.shape === 'ellipse'`의 모든 계산을 소유한다
 * (엔진-우선 원칙 — DOM/PDF는 이 모듈의 결과를 표시만 한다). `corner-radius.ts`의
 * 형제 모듈로, 사각형 코너 원호(borderRadius)와 달리 직선 구간 없는 완전한 타원
 * 경계(사각형에 내접)를 다룬다.
 *
 * - 직렬화 정규화 (`normalizeFrameShape` — omit-when-undefined 바이트 동일성)
 * - 내부 텍스트 라인 세로 잉크 밴드의 좌/우 현(chord) 인셋 (`computeEllipseLineInsetsMm`)
 * - 외부 텍스트 오버랩 회피용 타원 수평 교차 현 (`computeEllipseOverlaySpanMm`)
 * - 이미지 'contour' 픽셀 판정용 점 내부 판정 (`isPointInsideEllipseMm`)
 * - 캐시 해시 키 (`toEllipseOverlayHashKey`)
 *
 * 좌표 모델: 타원은 항상 사각형에 내접(inscribed)한다.
 * - 외곽 타원: cx = left + W/2, cy = top + H/2, rx = W/2, ry = H/2
 * - 콘텐츠 타원: 콘텐츠 사각형 [pLeft, W−pRight] × [pTop, H−pBottom]에 내접
 *
 * @file src/engine/ellipse-geometry.ts
 */

import type { FrameShape } from "../types";
import { isPositiveFiniteNumber } from "./color-resolver";
import { sanitizeCornerValue, type FramePaddingMm } from "./corner-radius";

/**
 * `shape` 필드의 omit-when-undefined 정규화.
 *
 * `'ellipse'`만 통과시키고, `undefined`/`'rect'`는 `undefined`로 수렴시켜
 * `FrameEngine._normalizeShapeField`가 키를 소거하게 한다 (기존 사각형 문서와
 * byte-identical).
 *
 * @param shape - 프레임에 주입된 경계 형태
 * @returns 정규화된 값 (`'ellipse'` 또는 `undefined`)
 * @throws 없음
 */
export const normalizeFrameShape = (shape: FrameShape | undefined): FrameShape | undefined =>
  shape === "ellipse" || shape === "line" ? shape : undefined;

/**
 * `computeEllipseLineInsetsMm`의 입력 파라미터.
 */
export type EllipseLineInsetParams = {
  /** 프레임 외곽 폭 (mm) */
  frameWidthMm: number;
  /** 프레임 외곽 높이 (mm) */
  frameHeightMm: number;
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
 * `computeEllipseLineInsetsMm`의 계산 결과 — 현재 단(column) 내부의 좌/우 인셋.
 */
export type EllipseLineInsetsMm = {
  /** 해당 단(column)의 왼쪽 끝에서 타원에 의해 가려지는 폭 (mm) */
  leftInsetMm: number;
  /** 해당 단(column)의 오른쪽 끝에서 타원에 의해 가려지는 폭 (mm) */
  rightInsetMm: number;
};

/**
 * 텍스트 줄의 세로 잉크 밴드 `[yInkTop, yInkBottom]`이 콘텐츠 타원과 교차할 때,
 * 현재 단(column) 내부에서 들여쓰기해야 하는 좌/우 인셋(mm)을 계산한다.
 *
 * 수학적 모델:
 * - 콘텐츠 타원(콘텐츠 사각형에 내접): cx_c, cy_c, rx_c, ry_c (§모듈 헤더)
 * - 타원의 현(chord) 반폭은 `|y − cy_c|`에 대해 단조 감소하므로, 밴드 내에서
 *   타원이 가장 좁아지는 지점은 밴드 양 끝 중 **중심에서 더 먼 쪽**이다:
 *   `y* = argmax(|y − cy_c|) ∈ { yInkTop, yInkBottom }`
 * - `dy = |y* − cy_c|`, `halfChord = rx_c·√(max(0, 1 − (dy/ry_c)²))` —
 *   `dy >= ry_c`이면 0으로 수렴한다 (꼭대기·바닥의 접선점, 별도 분기 불필요).
 * - 프레임 전체 가용 폭을 현재 단의 프레임 로컬 범위로 투영해 좌/우 인셋을 산출한다
 *   (corner-radius.ts `computeCornerLineInsetsMm`과 동일한 투영 방식).
 *
 * @param params - 줄 잉크 밴드·단 기하 파라미터
 * @returns `{ leftInsetMm, rightInsetMm }` (타원이 없거나 축이 0이면 모두 0)
 * @throws 없음
 *
 * @example
 * ```ts
 * // W=H=40(원), 패딩 0, 줄 상단 y=4(잉크 4mm → 밴드 [4,8]):
 * // y* = 4(중심 20에서 더 먼 쪽), dy = 16, halfChord = 20·√(1−0.64) = 12 → 인셋 8/8
 * computeEllipseLineInsetsMm({
 *   frameWidthMm: 40, frameHeightMm: 40,
 *   padding: { top: 0, right: 0, bottom: 0, left: 0 },
 *   columnLeftOffsetMm: 0, columnWidthMm: 40,
 *   lineRelTopMm: 4, glyphHeightMm: 4,
 * }); // → { leftInsetMm: 8, rightInsetMm: 8 }
 * ```
 */
export const computeEllipseLineInsetsMm = (
  params: EllipseLineInsetParams,
): EllipseLineInsetsMm => {
  const {
    frameWidthMm: W,
    frameHeightMm: H,
    padding,
    columnLeftOffsetMm,
    columnWidthMm,
    lineRelTopMm,
    glyphHeightMm,
  } = params;

  const pTop = Math.max(0, padding.top || 0);
  const pRight = Math.max(0, padding.right || 0);
  const pBottom = Math.max(0, padding.bottom || 0);
  const pLeft = Math.max(0, padding.left || 0);

  // 콘텐츠 타원 (콘텐츠 사각형에 내접)
  const rxC = (W - pLeft - pRight) / 2;
  const ryC = (H - pTop - pBottom) / 2;
  const cxC = pLeft + rxC;
  const cyC = pTop + ryC;

  if (!(rxC > 0) || !(ryC > 0) || !(columnWidthMm > 0)) {
    return { leftInsetMm: 0, rightInsetMm: 0 };
  }

  // 프레임 로컬 세로 잉크 밴드 [yInkTop, yInkBottom] — corner 버전과 동일 규약
  const yInkTop = Math.max(pTop, pTop + lineRelTopMm);
  const yInkBottom = Math.min(H - pBottom, yInkTop + Math.max(0, glyphHeightMm));

  // 밴드 내에서 타원이 가장 좁아지는 y = 중심에서 더 먼 밴드 끝
  const yStar =
    Math.abs(yInkTop - cyC) >= Math.abs(yInkBottom - cyC) ? yInkTop : yInkBottom;
  const dy = Math.abs(yStar - cyC);
  const halfChord = rxC * Math.sqrt(Math.max(0, 1 - (dy / ryC) * (dy / ryC)));

  // 현재 단(column)의 프레임 로컬 가로 범위로 투영
  const xColLeft = pLeft + columnLeftOffsetMm;
  const xColRight = xColLeft + columnWidthMm;

  const leftInsetMm = Math.min(
    columnWidthMm,
    Math.max(0, cxC - halfChord - xColLeft),
  );
  const rightInsetMm = Math.min(
    columnWidthMm,
    Math.max(0, xColRight - (cxC + halfChord)),
  );

  return { leftInsetMm, rightInsetMm };
};

/**
 * `computeEllipseOverlaySpanMm`의 입력 파라미터.
 */
export type EllipseOverlayBandParams = {
  /** 오버레이 프레임의 외곽 사각형 (절대 좌표 mm) */
  rect: { left: number; top: number; right: number; bottom: number };
  /** 오버랩 간격 (textWrapOffset, mm) — 외곽 타원을 바깥쪽으로 확장 */
  pad?: { top: number; right: number; bottom: number; left: number };
  /** 텍스트 라인의 세로 밴드 [bandTop, bandBottom] (절대 좌표 mm) */
  bandTop: number;
  /** 텍스트 라인의 세로 밴드 하단 (절대 좌표 mm) */
  bandBottom: number;
};

/**
 * 외부 텍스트 오버랩 회피(`'frame'` 모드 및 비이미지 프레임)용:
 * 타원(오버랩 여백 pad 포함 확장)과 텍스트 줄의 세로 밴드가 교차하는
 * 수평 차단 구간 `[minX, maxX]` (절대 좌표 mm)를 계산한다.
 *
 * - 확장 타원은 확장 사각형(`expLeft/expRight/expTop/expBottom`)에 내접한다
 *   (corner-radius.ts의 "확장 코너 타원 근사"를 전 타원으로 자연 확장).
 *   비대칭 pad는 반경을 좌우로 분리하지 않고 **중심을 이동**한다 (분리 반경은
 *   pad를 이중 계산하므로 금지).
 * - 세로 밴드가 확장 타원의 y 범위와 조금이라도 겹치지 않으면 `null`.
 * - 현은 `|y − cy_e|`에 대해 단조 감소하므로 밴드 내 가장 넓은 지점은
 *   **중심에서 더 가까운** 밴드 끝에서 평가한다.
 *
 * @param params - 오버레이 사각형·간격·라인 밴드 파라미터
 * @returns 수평 차단 구간 (교차 없으면 `null`)
 * @throws 없음
 *
 * @example
 * ```ts
 * // 40×20(rx=20, ry=10) 최상단 밴드 [0, 4]: half = 16 → { minX: 4, maxX: 36 }
 * computeEllipseOverlaySpanMm({
 *   rect: { left: 0, top: 0, right: 40, bottom: 20 },
 *   bandTop: 0, bandBottom: 4,
 * }); // → { minX: 4, maxX: 36 }
 * ```
 */
export const computeEllipseOverlaySpanMm = (
  params: EllipseOverlayBandParams,
): { minX: number; maxX: number } | null => {
  const { rect, pad, bandTop, bandBottom } = params;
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

  const cxE = (expLeft + expRight) / 2;
  const cyE = (expTop + expBottom) / 2;
  const rxE = (expRight - expLeft) / 2;
  const ryE = (expBottom - expTop) / 2;

  if (rxE <= 0 || ryE <= 0) return null;

  // 밴드가 확장 타원의 y 범위와 교차하지 않으면 null
  if (bandBottom < cyE - ryE || bandTop > cyE + ryE) return null;

  // 밴드 내 가장 넓은 지점 = 중심에서 더 가까운 밴드 끝
  const yStar =
    Math.abs(bandTop - cyE) <= Math.abs(bandBottom - cyE) ? bandTop : bandBottom;
  const dy = Math.abs(yStar - cyE);
  if (dy >= ryE) return null;
  const half = rxE * Math.sqrt(1 - (dy / ryE) * (dy / ryE));

  const minX = cxE - half;
  const maxX = cxE + half;
  if (maxX <= minX) return null;
  return { minX, maxX };
};

/**
 * 이미지 `'contour'` 픽셀 오버랩 판정용:
 * 점 `(x, y)` (절대 좌표 mm)가 사각형(rect)에 내접하는 타원 내부에 있는지 판정한다.
 *
 * @param x - 판정 점 X (절대 좌표 mm)
 * @param y - 판정 점 Y (절대 좌표 mm)
 * @param rect - 타원을 내접시키는 사각형 (절대 좌표 mm)
 * @returns 점이 타원 내부이면 true
 * @throws 없음
 *
 * @example
 * ```ts
 * const rect = { left: 0, top: 0, right: 40, bottom: 20 };
 * isPointInsideEllipseMm(2, 2, rect);      // false — (0.81 + 0.64) > 1
 * isPointInsideEllipseMm(20, 10, rect);    // true  — 중심
 * isPointInsideEllipseMm(0, 10, rect);     // true  — 좌단 정점 (경계 포함)
 * ```
 */
export const isPointInsideEllipseMm = (
  x: number,
  y: number,
  rect: { left: number; top: number; right: number; bottom: number },
): boolean => {
  if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
    return false;
  }
  const rx = (rect.right - rect.left) / 2;
  const ry = (rect.bottom - rect.top) / 2;
  if (!isPositiveFiniteNumber(rx) || !isPositiveFiniteNumber(ry)) return false;
  const cx = (rect.left + rect.right) / 2;
  const cy = (rect.top + rect.bottom) / 2;
  const nx = (x - cx) / rx;
  const ny = (y - cy) / ry;
  return nx * nx + ny * ny <= 1;
};

/**
 * 타원 오버레이 캐시 해시 키 조각 — `"WxH"` (mm, µm 정밀도).
 *
 * corner-radius.ts의 `toCornerRadiusHashKey`처럼 비-타원 호출자가 빈 문자열을
 * 처리하도록 한다. 타원 기하는 폭·높이만으로 결정되므로 패딩·회피 여백은
 * 이 키에 포함하지 않는다 (회피 여백은 오버랩 판정 입력이 아닌 별도 소스다).
 *
 * @param widthMm - 프레임 외곽 폭 (mm)
 * @param heightMm - 프레임 외곽 높이 (mm)
 * @returns 해시 키 조각 (`"WxH"`)
 * @throws 없음
 */
export const toEllipseOverlayHashKey = (widthMm: number, heightMm: number): string =>
  `${sanitizeCornerValue(widthMm)}x${sanitizeCornerValue(heightMm)}`;
