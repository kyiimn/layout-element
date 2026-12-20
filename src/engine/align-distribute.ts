/**
 * 객체 정렬·균등 분배 순수 수학 (엔진 계층).
 *
 * 모든 AABB·델타·분배·static 스냅 수식의 단일 소스다. DOM/Canvas/HTMLElement를
 * 참조하지 않으며 `DocumentData` 전체 트리 또는 순수 입력을 사용한다.
 * 회전 프레임은 스켈레톤 `width/height`가 아닌 외접 AABB(`rotatedAabb`) 기준으로
 * 정렬·분배한다.
 *
 * @file src/engine/align-distribute.ts
 */

import {
  composeTransform,
  rotationAboutCenterTransform,
  rotatedAabb,
  translationTransform,
} from "./affine-transform";
import { GridCalculatorEngine } from "./grid-calculator-engine";
import type { AbsRect } from "./types";
import {
  buildRowTable,
  clampSpanMoveToRow,
  encodeSpanDrop,
  pageAtRowX,
  rowPagesOf,
  staticLandingSizeMm,
  type CrossPageRect,
  type RowPageEntry,
  type RowTableDocMeta,
} from "./cross-page-geometry";
import { resolveCrossPage } from "./cross-page-span";
import type { DocumentData, FrameData, PageData } from "@/types";
import { isFrameData, readFrameId } from "@/types/layout/lockup-data";
import { clampLockupDelta } from "@/utils/lockup-delta";
import type { AlignFrameChangeItem } from "@/types/edit";

/**
 * 정렬 종류 (객체 정렬 — 6종).
 *
 * 기준 박스(`refRect`) 대비 각 유닛 Visual AABB를 이동한다.
 */
export type AlignKind = 'left' | 'center-x' | 'right' | 'top' | 'center-y' | 'bottom';

/**
 * 분배 종류 (객체 분배 — 8종).
 *
 * `space-x`/`space-y`는 고정 간격(`spacingMm`) 지정 시 2개 이상에서 동작한다.
 */
export type DistributeKind =
  | 'left' | 'center-x' | 'right' | 'top' | 'center-y' | 'bottom'
  | 'space-x' | 'space-y';

/**
 * 정렬·분배 기준.
 *
 * - `'auto'`: 1유닛이면 여백, 2+유닛이면 선택 영역(Key Object 지정 시 주요 오브젝트).
 * - `'selection'`: 선택 유닛들의 Visual AABB 합집합.
 * - `'key-object'`: 지정된 Key Object의 Visual AABB.
 * - `'margin'`/`'page'`/`'spread'`: 페이지 여백/재단/스프레드 박스.
 */
export type AlignReference = 'auto' | 'selection' | 'key-object' | 'margin' | 'page' | 'spread';

/**
 * static 프레임 정렬·분배 정책.
 *
 * - `'snap-grid'`: `position: 'static'`을 유지한 채 가장 가까운 유효 정수
 *   `(column, line)`으로 스냅한다 (기본값).
 * - `'convert-absolute'`: 비걸침·비록업 static 프레임을 `absolute`로 전환한 뒤
 *   mm 델타를 적용한다.
 */
export type AlignStaticPolicy = 'snap-grid' | 'convert-absolute';

/**
 * 순수 계산 기준 사각형 (mm, `left/top/width/height` 표현).
 *
 * `AbsRect`(absLeft/absTop)와 구분되는 정렬 전용 좌상단+크기 표현이다.
 */
export type AlignRect = { left: number; top: number; width: number; height: number };

/**
 * 순수 계산 입력 유닛 (단일 프레임 또는 lockup 묶음).
 *
 * 좌표는 공통 작업 공간(부모 로컬 또는 행 로컬 mm)이다.
 */
export type AlignUnitInput = {
  /** 유닛 식별자 — 단일 프레임이면 frameId, lockup이면 lockupUid */
  unitId: string;
  kind: 'frame' | 'lockup';
  /** 유닛 전체의 시각적 AABB (회전 프레임은 rotatedAabb 결과) */
  aabb: AlignRect;
  /** 소속 멤버 프레임 ID 목록 (단일 프레임이면 [frameId]) */
  memberIds: readonly string[];
  /** 유닛의 position 모드 (lockup은 전원 동일 position 보장) */
  position: 'static' | 'absolute';
  /** 소유 페이지 인덱스 (페이지 직계일 때 설정, 중첩이면 undefined) */
  ownerPageIndex?: number;
  /** 소유 페이지의 개별 여백 박스 (reference='margin' multi-page 지원용) */
  ownerMarginRect?: AlignRect;
  /** 소유 페이지의 개별 트림 박스 (reference='page' multi-page 지원용) */
  ownerPageRect?: AlignRect;
};

/**
 * 정렬·분배 델타 산출 결과 (유닛 1건).
 */
export type AlignDeltaResult = {
  unitId: string;
  dx: number;
  dy: number;
};

/**
 * 정렬 델타 산출 입력.
 */
export type ComputeAlignParams = {
  units: readonly AlignUnitInput[];
  kind: AlignKind;
  reference: AlignReference;
  keyObjectUnitId?: string;
  /** 단일 공통 기준 박스 (selection/key-object 외 margin/page/spread에서 단일 부모일 때 사용) */
  containerRefRect?: AlignRect;
};

/**
 * 분배 델타 산출 입력.
 */
export type ComputeDistributeParams = {
  units: readonly AlignUnitInput[];
  kind: DistributeKind;
  reference: AlignReference;
  keyObjectUnitId?: string;
  containerRefRect?: AlignRect;
  /** 고정 간격 분배(mm). 지정 시 space-x / space-y에서 2개 이상으로 동작한다. */
  spacingMm?: number;
};

/**
 * 정렬·분배 허용 오차 (mm).
 *
 * `|delta| <= ALIGN_EPSILON_MM`이면 no-op으로 간주해 DOM 변경·이벤트 발행·
 * Undo 기록을 생략한다.
 */
export const ALIGN_EPSILON_MM = 1e-4;

/**
 * 부모 로컬 스켈레톤 공간에서 프레임의 시각적 AABB를 계산한다.
 *
 * - `rotation === 0`: `{ left: originLeft, top: originTop, width: absWidth, height: absHeight }`
 * - `rotation !== 0`: `rotatedAabb(Translate(originLeft, originTop) ∘ RotateAboutCenter(rot, w/2, h/2), {0,0,w,h})`
 *
 * `PageEngine` 직계 프레임은 `PageEngine.absTransformS === identity`이므로 위
 * 결과는 `frameEngine.rotatedAabbOf()`와 부동소수 오차 없이 일치한다.
 *
 * @param originLeft - 부모 로컬 좌상단 X (relLeft 또는 스팬 renderRect.left)
 * @param originTop - 부모 로컬 좌상단 Y (relTop 또는 스팬 renderRect.top)
 * @param absWidth - 프레임 절대 너비 (mm)
 * @param absHeight - 프레임 절대 높이 (mm)
 * @param rotationDeg - 프레임 회전 각도 (도, 미지정/0이면 회전 없음)
 * @returns 부모 로컬 좌표계의 시각적 AABB
 * @throws 없음
 * @example
 * ```ts
 * // 100×50 프레임을 90° 회전해 (10, 20)에 배치한 시각 AABB:
 * computeFrameLocalVisualAabb(10, 20, 100, 50, 90);
 * // → { left: 35, top: -5, width: 50, height: 100 }
 * ```
 */
export const computeFrameLocalVisualAabb = (
  originLeft: number,
  originTop: number,
  absWidth: number,
  absHeight: number,
  rotationDeg: number,
): AlignRect => {
  if (rotationDeg === 0) {
    return { left: originLeft, top: originTop, width: absWidth, height: absHeight };
  }
  const transform = composeTransform(
    translationTransform(originLeft, originTop),
    rotationAboutCenterTransform(rotationDeg, absWidth / 2, absHeight / 2),
  );
  const aabb: AbsRect = rotatedAabb(transform, { absLeft: 0, absTop: 0, absWidth, absHeight });
  return { left: aabb.absLeft, top: aabb.absTop, width: aabb.absWidth, height: aabb.absHeight };
};

/**
 * `reference === 'auto'`의 실효 기준을 해석한다.
 *
 * @param units - 유닛 배열
 * @param reference - 요청 기준
 * @param keyObjectUnitId - Key Object 유닛 id
 * @returns 실효 기준
 * @throws 없음
 */
const resolveEffectiveReference = (
  units: readonly AlignUnitInput[],
  reference: AlignReference,
  keyObjectUnitId?: string,
): AlignReference => {
  if (reference !== 'auto') return reference;
  if (units.length === 1) return 'margin';
  if (keyObjectUnitId !== undefined && units.some(unit => unit.unitId === keyObjectUnitId)) {
    return 'key-object';
  }
  return 'selection';
};

/**
 * 사각형 배열의 합집합(유니온 AABB)을 계산한다.
 *
 * @param rects - 사각형 배열
 * @returns 합집합 사각형 (빈 배열이면 0 박스)
 * @throws 없음
 */
export const unionAlignRects = (rects: readonly AlignRect[]): AlignRect => {
  if (rects.length === 0) return { left: 0, top: 0, width: 0, height: 0 };
  let minLeft = Infinity;
  let minTop = Infinity;
  let maxRight = -Infinity;
  let maxBottom = -Infinity;
  for (const rect of rects) {
    minLeft = Math.min(minLeft, rect.left);
    minTop = Math.min(minTop, rect.top);
    maxRight = Math.max(maxRight, rect.left + rect.width);
    maxBottom = Math.max(maxBottom, rect.top + rect.height);
  }
  return { left: minLeft, top: minTop, width: maxRight - minLeft, height: maxBottom - minTop };
};

/**
 * 유닛 배열의 Visual AABB 합집합을 계산한다.
 *
 * @param units - 유닛 배열
 * @returns 합집합 사각형 (빈 배열이면 0 박스)
 * @throws 없음
 */
const unionAabb = (units: readonly AlignUnitInput[]): AlignRect =>
  unionAlignRects(units.map(unit => unit.aabb));

/**
 * 기준별 참조 사각형을 계산한다 (no-op이면 null).
 *
 * `margin`/`page`는 유닛별 소유 박스로 해석하므로 여기서는 `selection`/
 * `key-object`/`spread`(공통 기준)만 담당한다.
 *
 * @param units - 유닛 배열
 * @param reference - 실효 기준
 * @param keyObjectUnitId - Key Object 유닛 id
 * @param containerRefRect - 공통 기준 박스
 * @returns 참조 박스 또는 null (no-op)
 * @throws 없음
 */
const computeRefRect = (
  units: readonly AlignUnitInput[],
  reference: AlignReference,
  keyObjectUnitId: string | undefined,
  containerRefRect: AlignRect | undefined,
): AlignRect | null => {
  switch (reference) {
    case 'selection': {
      if (units.length < 2) return null;
      return unionAabb(units);
    }
    case 'key-object': {
      const keyUnit = keyObjectUnitId === undefined
        ? undefined
        : units.find(unit => unit.unitId === keyObjectUnitId);
      return keyUnit ? keyUnit.aabb : null;
    }
    case 'spread':
      return containerRefRect ?? null;
    default:
      return null;
  }
};

/**
 * 정렬 델타를 산출한다.
 *
 * 각 유닛별 참조 박스 대비 축 델타를 계산한다. no-op(선택 0개, `'selection'`
 * 단일 유닛, `'key-object'` 미지정 등)이면 빈 배열을 반환한다.
 *
 * @param params - 정렬 입력
 * @returns 유닛별 델타 배열 (no-op이면 빈 배열)
 * @throws 없음
 * @example
 * ```ts
 * const deltas = computeAlignDeltas({
 *   units: [{ unitId: 'a', kind: 'frame', aabb: { left: 10, top: 0, width: 20, height: 10 }, memberIds: ['a'], position: 'absolute' }],
 *   kind: 'left',
 *   reference: 'auto',
 *   containerRefRect: { left: 0, top: 0, width: 100, height: 100 },
 * });
 * // → [{ unitId: 'a', dx: -10, dy: 0 }]
 * ```
 */
export const computeAlignDeltas = (params: ComputeAlignParams): AlignDeltaResult[] => {
  const { units, kind, keyObjectUnitId, containerRefRect } = params;
  if (units.length === 0) return [];

  const reference = resolveEffectiveReference(units, params.reference, keyObjectUnitId);
  // margin/page는 유닛별 소유 여백/재단 박스로 해석한다 (§4.3 — units[0] 아님).
  const perUnitRef = reference === 'margin' || reference === 'page';
  const commonRefRect = perUnitRef
    ? null
    : computeRefRect(units, reference, keyObjectUnitId, containerRefRect);
  if (!perUnitRef && !commonRefRect) return [];

  const refFor = (unit: AlignUnitInput): AlignRect | null => {
    if (reference === 'margin') return unit.ownerMarginRect ?? containerRefRect ?? null;
    if (reference === 'page') return unit.ownerPageRect ?? containerRefRect ?? null;
    return commonRefRect;
  };

  return units.flatMap(unit => {
    const refRect = refFor(unit);
    if (!refRect) return [];
    const { aabb } = unit;
    let dx = 0;
    let dy = 0;
    switch (kind) {
      case 'left':
        dx = refRect.left - aabb.left;
        break;
      case 'center-x':
        dx = (refRect.left + refRect.width / 2) - (aabb.left + aabb.width / 2);
        break;
      case 'right':
        dx = (refRect.left + refRect.width) - (aabb.left + aabb.width);
        break;
      case 'top':
        dy = refRect.top - aabb.top;
        break;
      case 'center-y':
        dy = (refRect.top + refRect.height / 2) - (aabb.top + aabb.height / 2);
        break;
      case 'bottom':
        dy = (refRect.top + refRect.height) - (aabb.top + aabb.height);
        break;
      default:
        break;
    }
    return [{ unitId: unit.unitId, dx, dy }];
  });
};

/** 분배 축 — X 또는 Y. */
type DistributeAxis = 'x' | 'y';

/**
 * 분배 축을 판정한다.
 *
 * @param kind - 분배 종류
 * @returns X축(수평) 또는 Y축(수직)
 * @throws 없음
 */
const axisOf = (kind: DistributeKind): DistributeAxis =>
  kind === 'top' || kind === 'center-y' || kind === 'bottom' || kind === 'space-y' ? 'y' : 'x';

/**
 * 분배 안정 정렬의 주 키 값을 산출한다.
 *
 * @param unit - 유닛
 * @param kind - 분배 종류
 * @returns 주 키 (left/top 또는 center/right/bottom 좌표)
 * @throws 없음
 */
const primaryKeyOf = (unit: AlignUnitInput, kind: DistributeKind): number => {
  const { aabb } = unit;
  switch (kind) {
    case 'left':
    case 'space-x':
      return aabb.left;
    case 'center-x':
      return aabb.left + aabb.width / 2;
    case 'right':
      return aabb.left + aabb.width;
    case 'top':
    case 'space-y':
      return aabb.top;
    case 'center-y':
      return aabb.top + aabb.height / 2;
    case 'bottom':
      return aabb.top + aabb.height;
    default:
      return 0;
  }
};

/**
 * 분배 안정 정렬 비교자 — 주 키 → 타이브레이커 → 원래 인덱스.
 *
 * @param axis - 분배 축
 * @param kind - 분배 종류
 * @returns 유닛 비교자
 * @throws 없음
 */
const compareDistribute = (axis: DistributeAxis, kind: DistributeKind) =>
  (a: AlignUnitInput, b: AlignUnitInput): number => {
    const pa = primaryKeyOf(a, kind);
    const pb = primaryKeyOf(b, kind);
    if (pa !== pb) return pa - pb;
    const centerA = a.aabb.left + a.aabb.width / 2;
    const centerB = b.aabb.left + b.aabb.width / 2;
    const centerYA = a.aabb.top + a.aabb.height / 2;
    const centerYB = b.aabb.top + b.aabb.height / 2;
    if (axis === 'x') {
      if (centerA !== centerB) return centerA - centerB;
      if (a.aabb.top !== b.aabb.top) return a.aabb.top - b.aabb.top;
    } else {
      if (centerYA !== centerYB) return centerYA - centerYB;
      if (a.aabb.left !== b.aabb.left) return a.aabb.left - b.aabb.left;
    }
    return 0;
  };

/**
 * 고정 간격 분배 델타를 산출한다 (space-x / space-y, 앵커 기준 양방향).
 *
 * @param sorted - 안정 정렬된 유닛
 * @param axis - 분배 축
 * @param spacingMm - 고정 간격
 * @param anchorIdx - 앵커 인덱스
 * @returns 인덱스 → 델타 맵
 * @throws 없음
 */
const fixedSpacingDeltas = (
  sorted: readonly AlignUnitInput[],
  axis: DistributeAxis,
  spacingMm: number,
  anchorIdx: number,
): Map<string, AlignDeltaResult> => {
  const result = new Map<string, AlignDeltaResult>();
  const anchor = sorted[anchorIdx];
  if (!anchor) return result;
  result.set(anchor.unitId, { unitId: anchor.unitId, dx: 0, dy: 0 });

  const posOf = (u: AlignUnitInput): number => (axis === 'x' ? u.aabb.left : u.aabb.top);
  const sizeOf = (u: AlignUnitInput): number => (axis === 'x' ? u.aabb.width : u.aabb.height);
  const makeDelta = (unitId: string, delta: number): AlignDeltaResult =>
    (axis === 'x' ? { unitId, dx: delta, dy: 0 } : { unitId, dx: 0, dy: delta });

  let cursor = posOf(anchor) + sizeOf(anchor);
  for (let k = anchorIdx + 1; k < sorted.length; k += 1) {
    const unit = sorted[k]!;
    const targetPos = cursor + spacingMm;
    result.set(unit.unitId, makeDelta(unit.unitId, targetPos - posOf(unit)));
    cursor = targetPos + sizeOf(unit);
  }
  cursor = posOf(anchor);
  for (let k = anchorIdx - 1; k >= 0; k -= 1) {
    const unit = sorted[k]!;
    const targetPos = cursor - spacingMm - sizeOf(unit);
    result.set(unit.unitId, makeDelta(unit.unitId, targetPos - posOf(unit)));
    cursor = targetPos;
  }
  return result;
};

/**
 * 자동 균등 분배 델타를 산출한다 (N >= 3).
 *
 * 기준이 선택 영역 계열이면 첫·끝 유닛 고정, margin/page/spread면 기준 영역
 * 양끝에 맞춰 등분한다.
 *
 * @param sorted - 안정 정렬된 유닛
 * @param kind - 분배 종류
 * @param refRect - 기준 영역 (margin/page/spread일 때만 사용)
 * @param useContainerRef - 기준 영역 사용 여부
 * @returns 유닛 id → 델타 맵
 * @throws 없음
 */
const autoDistributeDeltas = (
  sorted: readonly AlignUnitInput[],
  kind: DistributeKind,
  refRect: AlignRect | null,
  useContainerRef: boolean,
): Map<string, AlignDeltaResult> => {
  const result = new Map<string, AlignDeltaResult>();
  const n = sorted.length;
  if (n === 0) return result;

  const first = sorted[0]!;
  const last = sorted[n - 1]!;
  const primary = (u: AlignUnitInput): number => primaryKeyOf(u, kind);
  const isSpace = kind === 'space-x' || kind === 'space-y';
  const axis = axisOf(kind);

  if (isSpace) {
    const totalWidth = axis === 'x'
      ? sorted.reduce((sum, u) => sum + u.aabb.width, 0)
      : sorted.reduce((sum, u) => sum + u.aabb.height, 0);
    let span: number;
    let cursor: number;
    if (useContainerRef && refRect) {
      span = axis === 'x' ? refRect.width : refRect.height;
      cursor = axis === 'x' ? refRect.left : refRect.top;
    } else {
      span = axis === 'x'
        ? (last.aabb.left + last.aabb.width) - first.aabb.left
        : (last.aabb.top + last.aabb.height) - first.aabb.top;
      cursor = axis === 'x' ? first.aabb.left : first.aabb.top;
    }
    const gap = (span - totalWidth) / (n - 1);
    for (const unit of sorted) {
      const size = axis === 'x' ? unit.aabb.width : unit.aabb.height;
      const current = axis === 'x' ? unit.aabb.left : unit.aabb.top;
      if (axis === 'x') {
        result.set(unit.unitId, { unitId: unit.unitId, dx: cursor - current, dy: 0 });
      } else {
        result.set(unit.unitId, { unitId: unit.unitId, dx: 0, dy: cursor - current });
      }
      cursor += size + gap;
    }
    return result;
  }

  // left/center-x/right/top/center-y/bottom: 등간격 등분.
  let start: number;
  let end: number;
  if (useContainerRef && refRect) {
    const firstSize = axis === 'x' ? first.aabb.width : first.aabb.height;
    const lastSize = axis === 'x' ? last.aabb.width : last.aabb.height;
    const refStart = axis === 'x' ? refRect.left : refRect.top;
    const refEnd = axis === 'x' ? refRect.left + refRect.width : refRect.top + refRect.height;
    if (kind === 'left' || kind === 'top') {
      start = refStart;
      end = refEnd - lastSize;
    } else if (kind === 'right' || kind === 'bottom') {
      start = refStart + firstSize;
      end = refEnd;
    } else {
      start = refStart + firstSize / 2;
      end = refEnd - lastSize / 2;
    }
  } else {
    start = primary(first);
    end = primary(last);
  }
  const step = (end - start) / (n - 1);
  sorted.forEach((unit, k) => {
    const target = start + k * step;
    const delta = target - primary(unit);
    if (axis === 'x') {
      result.set(unit.unitId, { unitId: unit.unitId, dx: delta, dy: 0 });
    } else {
      result.set(unit.unitId, { unitId: unit.unitId, dx: 0, dy: delta });
    }
  });
  return result;
};

/**
 * 분배 델타를 산출한다.
 *
 * 최소 유닛 수(고정 간격 2, 자동 균등 3) 미달이면 빈 배열을 반환한다. 고정
 * 간격 분배는 Key Object(또는 auto에서 keyObjectUnitId)를 앵커로 양방향 배치한다.
 *
 * @param params - 분배 입력
 * @returns 유닛별 델타 배열 (no-op이면 빈 배열)
 * @throws 없음
 * @example
 * ```ts
 * const deltas = computeDistributeDeltas({
 *   units: [/* 3개 이상 유닛 *\/],
 *   kind: 'space-x',
 *   reference: 'auto',
 *   spacingMm: 5,
 * });
 * ```
 */
export const computeDistributeDeltas = (params: ComputeDistributeParams): AlignDeltaResult[] => {
  const { units, kind, keyObjectUnitId, containerRefRect, spacingMm } = params;
  if (units.length === 0) return [];

  const axis = axisOf(kind);
  const isSpace = kind === 'space-x' || kind === 'space-y';
  const fixedSpacing = spacingMm !== undefined && Number.isFinite(spacingMm);
  if (fixedSpacing && !isSpace) return [];
  if (fixedSpacing && units.length < 2) return [];
  if (!fixedSpacing && units.length < 3) return [];

  const reference = resolveEffectiveReference(units, params.reference, keyObjectUnitId);
  const useContainerRef = reference === 'margin' || reference === 'page' || reference === 'spread';
  const refRect = useContainerRef ? (containerRefRect ?? null) : null;
  if (useContainerRef && !refRect) return [];

  const sorted = [...units].sort(compareDistribute(axis, kind));

  let deltaMap: Map<string, AlignDeltaResult>;
  if (fixedSpacing) {
    const anchorUnitId = reference === 'key-object'
      ? keyObjectUnitId
      : (keyObjectUnitId !== undefined && units.some(u => u.unitId === keyObjectUnitId)
        ? keyObjectUnitId
        : undefined);
    const anchorIdx = anchorUnitId !== undefined
      ? sorted.findIndex(u => u.unitId === anchorUnitId)
      : 0;
    const safeAnchorIdx = anchorIdx >= 0 ? anchorIdx : 0;
    deltaMap = fixedSpacingDeltas(sorted, axis, spacingMm as number, safeAnchorIdx);
  } else {
    deltaMap = autoDistributeDeltas(sorted, kind, refRect, useContainerRef);
  }

  // 입력 순서를 보존해 반환한다 (단일 소스 순서 규칙).
  return units.map(unit => deltaMap.get(unit.unitId)).filter((d): d is AlignDeltaResult => d !== undefined);
};

/**
 * static 프레임 스냅 입력 (엔진 `FrameEngine`의 기하 필드 최소 집합).
 */
export type SnapStaticFrameInput = {
  left: number;
  top: number;
  width: number;
  height: number;
  relLeft: number;
  relTop: number;
  absWidth: number;
  absHeight: number;
};

/**
 * static 프레임에 mm 델타를 적용했을 때 가장 가까운 유효 정수 `(column, line)`을
 * 산출한다. `position: 'static'` 불변식을 깨지 않는다.
 *
 * 축별로 `|delta| > 1e-4`일 때만 계산하며 0이면 기존 `frame.left/top`을 보존한다.
 * 컬럼은 `[0, columnCount - width]`, 라인은 `[0, maxTop]`으로 클램프한다.
 *
 * @param frame - 스냅 대상 프레임 기하
 * @param dxMm - X 델타 (mm)
 * @param dyMm - Y 델타 (mm)
 * @param grid - 부모 그리드 엔진
 * @returns 스냅된 `{ left, top }` (컬럼 인덱스/라인 인덱스)
 * @throws 없음
 * @example
 * ```ts
 * snapStaticFrameDelta(
 *   { left: 1, top: 2, width: 3, height: 4, relLeft: 40, relTop: 20, absWidth: 120, absHeight: 80 },
 *   5, 0, grid,
 * );
 * // → { left: (40+5mm에 가장 가까운 컬럼 인덱스), top: 2 }
 * ```
 */
export const snapStaticFrameDelta = (
  frame: SnapStaticFrameInput,
  dxMm: number,
  dyMm: number,
  grid: GridCalculatorEngine,
): { left: number; top: number } => {
  const maxCol = Math.max(0, grid.columnCount - frame.width);

  let nextLeft = frame.left;
  if (Math.abs(dxMm) > ALIGN_EPSILON_MM) {
    const targetRelLeft = frame.relLeft + dxMm;
    let bestCol = frame.left;
    let bestDist = Infinity;
    for (let c = 0; c <= maxCol; c += 1) {
      const coord = grid.columnCoords[c];
      if (!coord) break;
      const dist = Math.abs(coord.x1 - targetRelLeft);
      if (dist < bestDist - 1e-9
        || (Math.abs(dist - bestDist) <= 1e-9 && Math.abs(c - frame.left) < Math.abs(bestCol - frame.left))) {
        bestCol = c;
        bestDist = dist;
      }
    }
    nextLeft = Math.max(0, Math.min(maxCol, bestCol));
  }

  let nextTop = frame.top;
  if (Math.abs(dyMm) > ALIGN_EPSILON_MM) {
    const maxTop = Math.max(
      0,
      Math.floor((grid.editableTextHeight - grid.fontSize) / grid.lineHeight) - frame.height + 1,
    );
    const bestCol = Math.max(0, Math.min(maxCol, frame.left));
    const baseY = grid.columnCoords[bestCol]?.y1 ?? 0;
    const targetRelTop = frame.relTop + dyMm;
    const line = Math.round((targetRelTop - baseY) / grid.lineHeight);
    nextTop = Math.max(0, Math.min(maxTop, line));
  }

  return { left: nextLeft, top: nextTop };
};

/* ============================================================================
 * 문서 수준 순수 빌더 — 크로스페이지 재부모·재인코딩 + Headless/Agent 호출용
 * ==========================================================================*/

/**
 * 프레임 트리를 순회해 id → 위치 정보를 만든다 (페이지 직계만 수집).
 *
 * @param pages - 페이지 배열
 * @returns 프레임 id → 위치 정보
 * @throws 없음
 */
type PageFrameEntry = {
  frame: FrameData;
  pageIndex: number;
  pageNumber: number;
  parentId: string;
  isPageDirect: boolean;
  parentFrame?: FrameData;
  /** 부모 프레임의 절대 치수 (중첩 프레임일 때만) */
  parentSizeMm?: { width: number; height: number };
  /** 부모 프레임의 그리드 (중첩 static 프레임 또는 부모 여백 계산용) */
  parentGrid?: GridCalculatorEngine;
};

/**
 * 프레임 데이터의 절대 치수(mm)를 계산한다.
 */
const frameSizeMm = (frame: FrameData, parentGrid?: GridCalculatorEngine): { width: number; height: number } => {
  if ((frame.position ?? 'static') === 'absolute' || !parentGrid) {
    return { width: frame.width, height: frame.height };
  }
  return staticLandingSizeMm(parentGrid, frame.width, frame.height);
};

/**
 * 프레임 내부 자식을 배치하기 위한 그리드 계산기를 생성한다.
 */
const createChildGridForFrame = (
  parentFrame: FrameData,
  size: { width: number; height: number },
  docMeta: RowTableDocMeta,
): GridCalculatorEngine => GridCalculatorEngine.create({
  width: size.width,
  height: size.height,
  paddingTop: parentFrame.paddingTop ?? 0,
  paddingRight: parentFrame.paddingRight ?? 0,
  paddingBottom: parentFrame.paddingBottom ?? 0,
  paddingLeft: parentFrame.paddingLeft ?? 0,
  columns: 1,
  gap: 0,
  paragraphStyle: docMeta.paragraphStyle ?? {},
  textStyle: docMeta.textStyle ?? {},
  isFrame: true,
});

/**
 * 페이지 트리를 재귀 순회해 모든 프레임 위치 맵을 만든다 (직계 + 중첩 프레임).
 */
const indexAllFrames = (
  pages: readonly PageData[],
  table: Map<number, RowPageEntry>,
  docMeta: RowTableDocMeta,
): Map<string, PageFrameEntry> => {
  const entries = new Map<string, PageFrameEntry>();

  const walkFrameChildren = (
    children: unknown,
    pageIndex: number,
    pageNumber: number,
    parentId: string,
    isPageDirect: boolean,
    parentFrame: FrameData | undefined,
    parentSizeMm: { width: number; height: number } | undefined,
    parentGrid: GridCalculatorEngine | undefined,
  ): void => {
    const list = Array.isArray(children) ? children : (isFrameData(children) ? [children] : []);
    for (const child of list) {
      if (!isFrameData(child)) continue;
      const id = readFrameId(child);
      if (id !== undefined) {
        entries.set(id, {
          frame: child,
          pageIndex,
          pageNumber,
          parentId,
          isPageDirect,
          ...(parentFrame !== undefined && { parentFrame }),
          ...(parentSizeMm !== undefined && { parentSizeMm }),
          ...(parentGrid !== undefined && { parentGrid }),
        });
      }
      if (id !== undefined && child.children !== undefined) {
        const size = frameSizeMm(child, parentGrid);
        const childGrid = createChildGridForFrame(child, size, docMeta);
        walkFrameChildren(child.children, pageIndex, pageNumber, id, false, child, size, childGrid);
      }
    }
  };

  pages.forEach((page, pageIndex) => {
    const pageNumber = typeof page.pageNumber === 'number' && page.pageNumber > 0
      ? page.pageNumber
      : pageIndex + 1;
    const parentId = typeof page.id === 'string' && page.id.length > 0 ? page.id : `page-${pageNumber}`;
    const pageGrid = table.get(pageNumber)?.gridCalculator;
    walkFrameChildren(page.children, pageIndex, pageNumber, parentId, true, undefined, undefined, pageGrid);
  });
  return entries;
};

/**
 * 프레임이 정렬·분배 거부 대상인지 판정한다 (lock · 조상 lock · 마스터 투영).
 */
const isAlignRejectedEntry = (
  entry: PageFrameEntry,
  entries: ReadonlyMap<string, PageFrameEntry>,
): boolean => {
  if (entry.frame.lock === true || entry.frame._masterProjected === true) return true;
  let parentId = entry.parentId;
  while (parentId) {
    const parent = entries.get(parentId);
    if (!parent) break;
    if (parent.frame.lock === true || parent.frame._masterProjected === true) return true;
    parentId = parent.parentId;
  }
  return false;
};

/**
 * lockup 레지스트리에서 멤버 집합 맵을 만든다.
 *
 * @param doc - 문서 데이터
 * @returns lockup uid → 멤버 id 배열
 * @throws 없음
 */
const collectLockupMemberMap = (doc: DocumentData): Map<string, string[]> => {
  const map = new Map<string, string[]>();
  for (const lockup of doc.lockups ?? []) {
    if (typeof lockup.uid !== 'string' || lockup.uid.length === 0) continue;
    if (!Array.isArray(lockup.memberIds) || lockup.memberIds.length < 2) continue;
    map.set(lockup.uid, [...lockup.memberIds]);
  }
  return map;
};

/**
 * 페이지 직계 프레임의 페이지-로컬 시각 AABB를 계산한다.
 *
 * static은 그리드 좌표, absolute는 `paddingLeft + left` 원점을 사용한다. 회전은
 * `computeFrameLocalVisualAabb`로 외접 AABB를 산출한다. 행-로컬 x는
 * `entry.leftMm + pageLocalX`로 환산한다. 걸침(`crossPage.destCount >= 1`)
 * 프레임은 `resolveCrossPage`로 **전체 스팬 폭/높이**를 산출한다.
 *
 * @param frame - 프레임 데이터
 * @param entry - 행 엔트리 (그리드·면 위치)
 * @param docMeta - 문서 메타 (스팬 해석용)
 * @param pages - 페이지 배열 (스팬 해석용)
 * @returns 행-로컬 시각 AABB
 * @throws 없음
 */
const frameVisualAabbForEntry = (
  entry: PageFrameEntry,
  table: Map<number, RowPageEntry>,
  docMeta: RowTableDocMeta,
  pages: readonly PageData[],
): AlignRect => {
  const frame = entry.frame;
  const position = frame.position ?? 'static';
  const rotation = typeof frame.rotation === 'number' ? frame.rotation : 0;

  if (entry.isPageDirect) {
    const rowEntry = table.get(entry.pageNumber)!;
    const crossPage = frame.crossPage;
    if (crossPage !== undefined && crossPage.destCount >= 1) {
      const resolution = resolveCrossPage(docMeta, pages, rowEntry.pageIndex, frame, true);
      if (resolution) {
        const rect = resolution.renderRect;
        return computeFrameLocalVisualAabb(
          rowEntry.leftMm + rect.left,
          rowEntry.topMm + rect.top,
          rect.width,
          rect.height,
          rotation,
        );
      }
    }
    const offsetX = rowEntry.leftMm;
    const offsetY = rowEntry.topMm;
    if (position === 'absolute') {
      return computeFrameLocalVisualAabb(
        offsetX + (frame.paddingLeft ?? 0) + frame.left,
        offsetY + (frame.paddingTop ?? 0) + frame.top,
        frame.width,
        frame.height,
        rotation,
      );
    }
    const gc = rowEntry.gridCalculator;
    const size = staticLandingSizeMm(gc, frame.width, frame.height);
    const coord = gc.columnCoords[frame.left];
    return computeFrameLocalVisualAabb(
      offsetX + (coord ? coord.x1 : 0),
      offsetY + (coord ? coord.y1 + gc.lineHeight * frame.top : 0),
      size.width,
      size.height,
      rotation,
    );
  }

  // 중첩 프레임: 부모 로컬 좌표계
  if (position === 'absolute' || !entry.parentGrid) {
    return computeFrameLocalVisualAabb(
      (frame.paddingLeft ?? 0) + frame.left,
      (frame.paddingTop ?? 0) + frame.top,
      frame.width,
      frame.height,
      rotation,
    );
  }
  const gc = entry.parentGrid;
  const size = staticLandingSizeMm(gc, frame.width, frame.height);
  const coord = gc.columnCoords[frame.left];
  return computeFrameLocalVisualAabb(
    coord ? coord.x1 : 0,
    coord ? coord.y1 + gc.lineHeight * frame.top : 0,
    size.width,
    size.height,
    rotation,
  );
};

const toSnapStaticInput = (frame: FrameData, gc: GridCalculatorEngine): SnapStaticFrameInput => {
  const size = staticLandingSizeMm(gc, frame.width, frame.height);
  const coord = gc.columnCoords[frame.left];
  return {
    left: frame.left,
    top: frame.top,
    width: frame.width,
    height: frame.height,
    relLeft: coord ? coord.x1 : 0,
    relTop: coord ? coord.y1 + gc.lineHeight * frame.top : 0,
    absWidth: size.width,
    absHeight: size.height,
  };
};

/**
 * 컨테이너의 여백(콘텐츠)·재단(트림) 박스를 페이지-로컬 좌표로 계산한다.
 *
 * 정렬/분배 참조 박스의 단일 소스 — 엔진(row 테이블)과 EditManager(빠른 경로 폴백)가
 * 동일한 여백/트림 공식을 공유해 향후 버그 분기를 막는다.
 *
 * @param width - 컨테이너 폭 (mm)
 * @param height - 컨테이너 높이 (mm)
 * @param paddingTop - 상단 여백 (mm)
 * @param paddingRight - 우측 여백 (mm)
 * @param paddingBottom - 하단 여백 (mm)
 * @param paddingLeft - 좌측 여백 (mm)
 * @returns 여백·트림 박스 (페이지-로컬 mm)
 * @throws 없음
 */
export const computeOwnerBoxes = (
  width: number,
  height: number,
  paddingTop: number,
  paddingRight: number,
  paddingBottom: number,
  paddingLeft: number,
): { margin: AlignRect; trim: AlignRect } => ({
  margin: {
    left: paddingLeft,
    top: paddingTop,
    width: Math.max(0, width - paddingLeft - paddingRight),
    height: Math.max(0, height - paddingTop - paddingBottom),
  },
  trim: { left: 0, top: 0, width, height },
});

/**
 * 페이지 여백(콘텐츠) 박스를 행-로컬 좌표로 계산한다.
 *
 * @param page - 페이지 데이터
 * @param entry - 행 엔트리
 * @returns 여백 박스 (행-로컬 mm)
 * @throws 없음
 */
const pageRowMarginRect = (page: PageData, entry: RowPageEntry): AlignRect => {
  const boxes = computeOwnerBoxes(
    page.width,
    page.height,
    page.paddingTop ?? 0,
    page.paddingRight ?? 0,
    page.paddingBottom ?? 0,
    page.paddingLeft ?? 0,
  );
  return {
    ...boxes.margin,
    left: entry.leftMm + boxes.margin.left,
    top: entry.topMm + boxes.margin.top,
  };
};

/**
 * 페이지 재단(트림) 박스를 행-로컬 좌표로 계산한다.
 *
 * @param page - 페이지 데이터
 * @param entry - 행 엔트리
 * @returns 트림 박스 (행-로컬 mm)
 * @throws 없음
 */
const pageRowTrimRect = (page: PageData, entry: RowPageEntry): AlignRect => ({
  left: entry.leftMm,
  top: entry.topMm,
  width: page.width,
  height: page.height,
});

/** 문서 수준 정렬·분배 결과 (변경 없으면 null). */
export type AlignDocumentResult = {
  document: DocumentData;
  changes: AlignFrameChangeItem[];
};

/** 문서 수준 정렬 입력. */
export type BuildAlignParams = {
  /** 대상 프레임 id (lockup 멤버는 전체 전달) */
  frameIds: readonly string[];
  kind: AlignKind;
  reference: AlignReference;
  keyObjectId?: string;
  staticPolicy?: AlignStaticPolicy;
};

/** 문서 수준 분배 입력. */
export type BuildDistributeParams = {
  /** 대상 프레임 id (lockup 멤버는 전체 전달) */
  frameIds: readonly string[];
  kind: DistributeKind;
  reference: AlignReference;
  keyObjectId?: string;
  spacingMm?: number;
  staticPolicy?: AlignStaticPolicy;
};

/**
 * 페이지 배열을 변경 가능한 사본으로 복제한다 (프레임 트리 포함).
 */
const cloneFrameTree = (node: unknown): unknown => {
  if (!isFrameData(node)) return node;
  if (Array.isArray(node.children)) {
    return { ...node, children: node.children.map(cloneFrameTree) };
  }
  return { ...node };
};

const clonePagesShallow = (pages: readonly PageData[]): PageData[] =>
  pages.map(page => ({
    ...page,
    ...(Array.isArray(page.children) ? { children: page.children.map(cloneFrameTree) as PageData['children'] } : {}),
  }));

/**
 * 프레임 트리에서 id로 프레임을 찾아 변환 함수 결과를 적용한다.
 */
const updateFrameInChildren = (
  children: unknown[],
  frameId: string,
  updater: (frame: FrameData) => FrameData,
): boolean => {
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!isFrameData(child)) continue;
    if (readFrameId(child) === frameId) {
      children[i] = updater(child);
      return true;
    }
    if (Array.isArray(child.children) && updateFrameInChildren(child.children, frameId, updater)) {
      return true;
    }
  }
  return false;
};

const applyFrameLeftTop = (pages: PageData[], frameId: string, left: number, top: number): boolean => {
  for (const page of pages) {
    if (Array.isArray(page.children) && updateFrameInChildren(page.children, frameId, frame => ({ ...frame, left, top }))) {
      return true;
    }
  }
  return false;
};

const replaceFrameData = (pages: PageData[], frameId: string, newFrame: FrameData): boolean => {
  for (const page of pages) {
    if (Array.isArray(page.children) && updateFrameInChildren(page.children, frameId, () => newFrame)) {
      return true;
    }
  }
  return false;
};

/**
 * static 프레임 데이터를 absolute로 전환한다 (`convertPosition('absolute')` 순수 버전).
 *
 * 설계 §4.5의 `convert-absolute` 정책 본체 — `left = relLeft`, `top = relTop`,
 * `width = absWidth`, `height = absHeight` (mm)로 전환하며 descriptor는 소거한다.
 *
 * @param frame - static 프레임 데이터
 * @param gc - 소유 면 그리드
 * @returns absolute로 전환된 프레임 데이터
 * @throws 없음
 */
const staticToAbsoluteFrame = (frame: FrameData, gc: GridCalculatorEngine): FrameData => {
  const size = staticLandingSizeMm(gc, frame.width, frame.height);
  const coord = gc.columnCoords[frame.left];
  const relLeft = coord ? coord.x1 : 0;
  const relTop = coord ? coord.y1 + gc.lineHeight * frame.top : 0;
  const { crossPage: _crossPage, ...rest } = frame;
  return {
    ...rest,
    position: 'absolute',
    left: relLeft - (frame.paddingLeft ?? 0),
    top: relTop - (frame.paddingTop ?? 0),
    width: size.width,
    height: size.height,
  };
};

/**
 * static lockup 유닛의 균일 `(dCol, dLine)` 이동량을 산출한다.
 *
 * 대표(첫) 멤버를 `snapStaticFrameDelta`로 스냅한 뒤 그 정수 시프트를 반환해,
 * 전 멤버에 동일 시프트를 적용해 내부 상대 배치를 보존한다(§4.5 — 개별 스냅 금지).
 *
 * @param members - lockup 멤버 스냅 입력
 * @param dxMm - X 델타 (mm)
 * @param dyMm - Y 델타 (mm)
 * @param grid - 부모 그리드
 * @returns 균일 정수 시프트
 * @throws 없음
 */
export const snapStaticLockupDelta = (
  members: readonly SnapStaticFrameInput[],
  dxMm: number,
  dyMm: number,
  grid: GridCalculatorEngine,
): { dCol: number; dLine: number } => {
  const first = members[0];
  if (!first) return { dCol: 0, dLine: 0 };
  const snapped = snapStaticFrameDelta(first, dxMm, dyMm, grid);
  return { dCol: snapped.left - first.left, dLine: snapped.top - first.top };
};

/**
 * static lockup 유닛의 균일 스냅 + 경계 클램프를 한 번에 수행한다 (§4.5 단일 소스).
 *
 * `snapStaticLockupDelta`로 `(dCol, dLine)`을 구한 뒤 `clampLockupDelta`로 유니온이
 * 부모를 벗어나지 않게 제한해 반환한다. 엔진 빌더와 `EditManager`가 공유한다.
 *
 * @param snapInputs - lockup 멤버 스냅 입력
 * @param dxMm - X 델타 (mm)
 * @param dyMm - Y 델타 (mm)
 * @param grid - 부모 그리드
 * @returns 클램프된 균일 정수 시프트
 * @throws 없음
 */
export const snapAndClampStaticLockup = (
  snapInputs: readonly SnapStaticFrameInput[],
  dxMm: number,
  dyMm: number,
  grid: GridCalculatorEngine,
): { dCol: number; dLine: number } => {
  const { dCol, dLine } = snapStaticLockupDelta(snapInputs, dxMm, dyMm, grid);
  const rects = snapInputs.map(m => ({
    left: m.left + dCol,
    top: m.top + dLine,
    width: m.width,
    height: m.height,
  }));
  const clamped = clampLockupDelta(rects, dCol, dLine, {
    mode: 'static',
    columnCount: grid.columnCount,
    maxLineBottom: Math.floor((grid.editableTextHeight - grid.fontSize) / grid.lineHeight) + 1,
  });
  return { dCol: clamped.deltaLeft, dLine: clamped.deltaTop };
};

/**
 * 크로스페이지 스팬 프레임의 수평 재인코딩을 수행한다.
 *
 * 수평 이동(`dx !== 0`) 시 소유 면 `left`만 바꾸면 도착 면 끝 좌표가 고정되어
 * 폭이 변하므로, `buildRowTable → clampSpanMoveToRow → encodeSpanDrop`을 거쳐
 * descriptor를 재인코딩한다.
 *
 * @param table - 행 테이블
 * @param frame - 스팬 프레임 데이터
 * @param ownerPageNumber - 소유 면 번호
 * @param dx - X 델타 (mm)
 * @param dy - Y 델타 (mm)
 * @returns 새 소유 면 번호 + 갱신된 프레임 데이터, 재인코딩 불가 시 null
 * @throws 없음
 */
const reencodeSpanMove = (
  table: Map<number, RowPageEntry>,
  frame: FrameData,
  ownerPageNumber: number,
  dx: number,
  dy: number,
  docMeta: RowTableDocMeta,
  pages: readonly PageData[],
): { ownerPageNumber: number; frameData: FrameData } | null => {
  const rowPages = rowPagesOf(table, ownerPageNumber);
  if (rowPages.length === 0) return null;
  const owner = table.get(ownerPageNumber);
  if (!owner) return null;
  const resolution = resolveCrossPage(docMeta, pages, owner.pageIndex, frame, true);
  const rect = resolution?.renderRect ?? (() => {
    const size = (frame.position ?? 'static') === 'absolute'
      ? { width: frame.width, height: frame.height }
      : staticLandingSizeMm(owner.gridCalculator, frame.width, frame.height);
    const coord = owner.gridCalculator.columnCoords[frame.left];
    return {
      left: (frame.position ?? 'static') === 'absolute' ? (frame.paddingLeft ?? 0) + frame.left : (coord ? coord.x1 : 0),
      top: (frame.position ?? 'static') === 'absolute' ? (frame.paddingTop ?? 0) + frame.top : (coord ? coord.y1 + owner.gridCalculator.lineHeight * frame.top : 0),
      width: size.width,
      height: size.height,
    };
  })();
  const dropRect: CrossPageRect = {
    left: owner.leftMm + rect.left + dx,
    top: owner.topMm + rect.top + dy,
    width: rect.width,
    height: rect.height,
  };
  const clamped = clampSpanMoveToRow(rowPages, dropRect);
  const placed = encodeSpanDrop(rowPages, ownerPageNumber, frame, clamped);
  if (!placed) return null;
  return { ownerPageNumber: placed.ownerPageNumber, frameData: placed.frameData };
};

export type AlignFrameDescriptor = {
  id: string;
  lockupId?: string;
  lockupMemberIds?: readonly string[];
  aabb: AlignRect;
  position: 'static' | 'absolute';
  ownerPageIndex?: number;
  ownerMarginRect?: AlignRect;
  ownerPageRect?: AlignRect;
};

/**
 * 프레임 디스크립터 배열을 정렬·분배 유닛(단일 프레임 / lockup)으로 그룹화한다.
 *
 * 부분 lockup 선택(lockup 멤버 일부만 포함)이 있으면 `partialLockup: true`를
 * 반환한다. 엔진 빌더와 `EditManager`가 공유하는 단일 소스다.
 *
 * @param descriptors - 프레임 디스크립터 목록
 * @returns 유닛 배열 및 부분 lockup 여부
 * @throws 없음
 */
export const groupFramesIntoAlignUnits = (
  descriptors: readonly AlignFrameDescriptor[],
): { units: AlignUnitInput[]; partialLockup: boolean } => {
  const lockupByUid = new Map<string, AlignFrameDescriptor[]>();
  const standalone: AlignFrameDescriptor[] = [];
  for (const desc of descriptors) {
    if (desc.lockupId !== undefined) {
      const arr = lockupByUid.get(desc.lockupId) ?? [];
      arr.push(desc);
      lockupByUid.set(desc.lockupId, arr);
    } else {
      standalone.push(desc);
    }
  }
  const units: AlignUnitInput[] = [];
  let partialLockup = false;
  for (const [uid, members] of lockupByUid) {
    const expectedIds = members[0]?.lockupMemberIds;
    if (!expectedIds || members.length < expectedIds.length) {
      partialLockup = true;
      continue;
    }
    const first = members[0]!;
    units.push({
      unitId: uid,
      kind: 'lockup',
      aabb: unionAlignRects(members.map(m => m.aabb)),
      memberIds: [...expectedIds],
      position: first.position,
      ...(first.ownerPageIndex !== undefined && { ownerPageIndex: first.ownerPageIndex }),
      ...(first.ownerMarginRect !== undefined && { ownerMarginRect: first.ownerMarginRect }),
      ...(first.ownerPageRect !== undefined && { ownerPageRect: first.ownerPageRect }),
    });
  }
  for (const desc of standalone) {
    units.push({
      unitId: desc.id,
      kind: 'frame',
      aabb: desc.aabb,
      memberIds: [desc.id],
      position: desc.position,
      ...(desc.ownerPageIndex !== undefined && { ownerPageIndex: desc.ownerPageIndex }),
      ...(desc.ownerMarginRect !== undefined && { ownerMarginRect: desc.ownerMarginRect }),
      ...(desc.ownerPageRect !== undefined && { ownerPageRect: desc.ownerPageRect }),
    });
  }
  return { units, partialLockup };
};

export type AlignMemberPlanInput = {
  left: number;
  top: number;
  position: 'static' | 'absolute';
  isSpan: boolean;
  dx: number;
  dy: number;
  staticPolicy?: AlignStaticPolicy;
  grid?: GridCalculatorEngine;
  snapInput?: SnapStaticFrameInput;
  paddingLeft?: number;
  paddingTop?: number;
};

export type AlignMemberPlanResult =
  | { kind: 'noop' }
  | { kind: 'move'; left: number; top: number }
  | { kind: 'convert-absolute'; left: number; top: number };

/**
 * 단일 멤버 프레임의 델타 적용 계획(`noop` / `move` / `convert-absolute`)을 산출한다.
 *
 * `static` 스냅, `convert-absolute` 전환, `absolute` 델타 가산 및 `ALIGN_EPSILON_MM`
 * no-op 판정의 단일 소스로, 순수 빌더와 `EditManager` Fast Live Path가 공유한다.
 *
 * @param input - 멤버 기하 및 델타 입력
 * @returns 적용 계획
 * @throws 없음
 */
export const planAlignMemberMove = (input: AlignMemberPlanInput): AlignMemberPlanResult => {
  const { left, top, position, isSpan, dx, dy, staticPolicy, grid, snapInput, paddingLeft, paddingTop } = input;
  if (position === 'static' && ((staticPolicy ?? 'snap-grid') === 'snap-grid' || (staticPolicy === 'convert-absolute' && isSpan))) {
    if (!grid || !snapInput) return { kind: 'noop' };
    const snap = snapStaticFrameDelta(snapInput, dx, dy, grid);
    if (Math.abs(snap.left - left) <= ALIGN_EPSILON_MM
      && Math.abs(snap.top - top) <= ALIGN_EPSILON_MM) {
      return { kind: 'noop' };
    }
    return { kind: 'move', left: snap.left, top: snap.top };
  }
  if (position === 'static' && staticPolicy === 'convert-absolute' && !isSpan) {
    if (!snapInput) return { kind: 'noop' };
    return {
      kind: 'convert-absolute',
      left: snapInput.relLeft + dx - (paddingLeft ?? 0),
      top: snapInput.relTop + dy - (paddingTop ?? 0),
    };
  }
  const nextLeft = left + dx;
  const nextTop = top + dy;
  if (Math.abs(nextLeft - left) <= ALIGN_EPSILON_MM
    && Math.abs(nextTop - top) <= ALIGN_EPSILON_MM) {
    return { kind: 'noop' };
  }
  return { kind: 'move', left: nextLeft, top: nextTop };
};

/**
 * 대상 프레임 집합을 유닛(단일 프레임 / lockup)으로 해석하고 AABB를 계산한다.
 *
 * lock·마스터 투영·부분 lockup·서로 다른 스프레드 행은 거부한다.
 *
 * @param doc - 문서 데이터
 * @param table - 행 테이블
 * @param frameIds - 대상 프레임 id
 * @returns 유닛 배열 또는 거부 시 null
 * @throws 없음
 */
const resolveAlignUnits = (
  doc: DocumentData,
  table: Map<number, RowPageEntry>,
  docMeta: RowTableDocMeta,
  entries: ReadonlyMap<string, PageFrameEntry>,
  frameIds: readonly string[],
): { units: AlignUnitInput[]; allPageDirect: boolean; sameParent: boolean } | null => {
  const pages = doc.pages ?? [];
  const lockupMembers = collectLockupMemberMap(doc);
  const idToLockupUid = new Map<string, string>();
  for (const [uid, members] of lockupMembers) {
    for (const memberId of members) idToLockupUid.set(memberId, uid);
  }

  const uniqueIds = [...new Set(frameIds)];
  for (const frameId of uniqueIds) {
    const entry = entries.get(frameId);
    if (!entry) return null;
    if (isAlignRejectedEntry(entry, entries)) return null;
  }

  // 부모 호환성: 전부 페이지 직계이거나, 전부 같은 부모 프레임을 가져야 한다.
  const firstEntry = entries.get(uniqueIds[0]!);
  if (!firstEntry) return null;
  const allPageDirect = uniqueIds.every(id => entries.get(id)?.isPageDirect === true);
  const sameParent = uniqueIds.every(id => entries.get(id)?.parentId === firstEntry.parentId);
  if (!allPageDirect && !sameParent) return null;

  const ownerRects = (entry: PageFrameEntry): { margin: AlignRect; trim: AlignRect } => {
    const empty: AlignRect = { left: 0, top: 0, width: 0, height: 0 };
    if (!entry.isPageDirect && entry.parentFrame && entry.parentSizeMm) {
      const pf = entry.parentFrame;
      return computeOwnerBoxes(
        entry.parentSizeMm.width,
        entry.parentSizeMm.height,
        pf.paddingTop ?? 0,
        pf.paddingRight ?? 0,
        pf.paddingBottom ?? 0,
        pf.paddingLeft ?? 0,
      );
    }
    const page = pages[entry.pageIndex];
    const rowEntry = table.get(entry.pageNumber);
    if (!page || !rowEntry) return { margin: empty, trim: empty };
    return { margin: pageRowMarginRect(page, rowEntry), trim: pageRowTrimRect(page, rowEntry) };
  };
  const descriptors: AlignFrameDescriptor[] = [];
  for (const frameId of uniqueIds) {
    const entry = entries.get(frameId)!;
    const owner = ownerRects(entry);
    const uid = idToLockupUid.get(frameId);
    const members = uid !== undefined ? lockupMembers.get(uid) : undefined;
    descriptors.push({
      id: frameId,
      ...(uid !== undefined && { lockupId: uid }),
      ...(members !== undefined && { lockupMemberIds: members }),
      aabb: frameVisualAabbForEntry(entry, table, docMeta, pages),
      position: entry.frame.position ?? 'static',
      ownerPageIndex: entry.pageIndex,
      ownerMarginRect: owner.margin,
      ownerPageRect: owner.trim,
    });
  }
  const { units, partialLockup } = groupFramesIntoAlignUnits(descriptors);
  if (partialLockup) return null;
  return { units, allPageDirect, sameParent };
};

/**
 * 유효 면 번호에 해당하는 페이지 id를 반환한다 (명시 id 우선, `page-{n}` 폴백).
 *
 * @param table - 행 테이블
 * @param pages - 페이지 배열
 * @param pageNumber - 유효 면 번호
 * @returns 페이지 id
 * @throws 없음
 */
const pageIdForNumber = (
  table: Map<number, RowPageEntry>,
  pages: readonly PageData[],
  pageNumber: number,
): string => {
  const entry = table.get(pageNumber);
  const page = entry ? pages[entry.pageIndex] : undefined;
  return page && typeof page.id === 'string' && page.id.length > 0 ? page.id : `page-${pageNumber}`;
};

/**
 * 정렬·분배를 적용한 새 문서를 만든다 (순수 함수, Headless/Agent + Full Commit Path).
 *
 * lock·마스터 투영·부분 lockup·서로 다른 스프레드 행 대상은 거부한다(null).
 * 수평 이동하는 크로스페이지 스팬 프레임은 `encodeSpanDrop`으로 재인코딩하며,
 * no-op(모든 델타 ≤ 1e-4)이면 null을 반환한다. 원본 문서는 변경하지 않는다.
 *
 * @param doc - 커밋된 DocumentData
 * @param frameIds - 대상 프레임 id (lockup 멤버는 전체 전달)
 * @param operation - 'align' | 'distribute'
 * @param kind - 정렬/분배 종류
 * @param reference - 기준
 * @param keyObjectId - Key Object id
 * @param spacingMm - 고정 간격(mm, 분배 전용)
 * @param staticPolicy - static 프레임 정책
 * @returns 변경이 있으면 `{ document, changes }`, 거부/no-op이면 null
 * @throws 없음
 */
const buildAlignDistributeDocument = (
  doc: DocumentData,
  frameIds: readonly string[],
  operation: 'align' | 'distribute',
  kind: AlignKind | DistributeKind,
  reference: AlignReference,
  keyObjectId?: string,
  spacingMm?: number,
  staticPolicy?: AlignStaticPolicy,
): AlignDocumentResult | null => {
  const pages = doc.pages ?? [];
  if (pages.length === 0 || frameIds.length === 0) return null;

  const docMeta: RowTableDocMeta = {
    width: doc.width,
    height: doc.height,
    spread: doc.spreadPages ?? 1,
    ...(doc.slotMode !== undefined && { slotMode: doc.slotMode }),
    paragraphStyle: doc.paragraphStyle,
    textStyle: doc.textStyle,
  };
  const table = buildRowTable(docMeta, pages);
  const sourceEntries = indexAllFrames(pages, table, docMeta);
  const resolved = resolveAlignUnits(doc, table, docMeta, sourceEntries, frameIds);
  if (!resolved) return null;
  const { units, allPageDirect } = resolved;

  if (reference === 'spread' && !allPageDirect) return null;

  let containerRefRect: AlignRect | undefined;
  if (reference === 'spread') {
    const firstUnit = units[0];
    const ownerPageIndex = firstUnit.ownerPageIndex ?? -1;
    const page = pages[ownerPageIndex];
    if (page) {
      let rowEntryPageNumber: number | undefined;
      for (const entry of table.values()) {
        if (entry.pageIndex === ownerPageIndex) {
          rowEntryPageNumber = entry.pageNumber;
          break;
        }
      }
      const pageNumber =
        rowEntryPageNumber ??
        (typeof page.pageNumber === 'number' && page.pageNumber > 0
          ? page.pageNumber
          : ownerPageIndex + 1);
      const rowPages = rowPagesOf(table, pageNumber);
      if (rowPages.length > 0) {
        const first = rowPages[0]!;
        const last = rowPages[rowPages.length - 1]!;
        containerRefRect = {
          left: first.leftMm,
          top: first.topMm,
          width: last.leftMm + last.widthMm - first.leftMm,
          height: Math.max(...rowPages.map(entry => entry.heightMm)),
        };
      }
    }
  } else if (reference === 'margin' || reference === 'page') {
    // 분배 margin/page는 모든 유닛이 같은 부모(같은 페이지)일 때만 허용한다.
    if (operation === 'distribute') {
      const pageIndices = new Set(units.map(u => u.ownerPageIndex));
      if (pageIndices.size > 1) return null;
    }
    const firstUnit = units[0];
    containerRefRect = reference === 'margin'
      ? firstUnit?.ownerMarginRect
      : firstUnit?.ownerPageRect;
  }

  // 같은 스프레드 행 제약: 분배·selection/key-object/spread·auto(2+)는 같은 행만 허용.
  const requiresSameRow = operation === 'distribute'
    || reference === 'selection' || reference === 'key-object' || reference === 'spread'
    || (reference === 'auto' && units.length >= 2);
  if (requiresSameRow && allPageDirect) {
    const rows = new Set<number>();
    for (const unit of units) {
      const page = pages[unit.ownerPageIndex ?? -1];
      if (!page) return null;
      const pageNumber = typeof page.pageNumber === 'number' && page.pageNumber > 0
        ? page.pageNumber
        : (unit.ownerPageIndex ?? 0) + 1;
      const rowEntry = table.get(pageNumber);
      if (!rowEntry) return null;
      rows.add(rowEntry.row);
    }
    if (rows.size > 1) return null;
  }

  const deltas = operation === 'distribute'
    ? computeDistributeDeltas({
        units,
        kind: kind as DistributeKind,
        reference,
        keyObjectUnitId: keyObjectId,
        containerRefRect,
        spacingMm,
      })
    : computeAlignDeltas({
        units,
        kind: kind as AlignKind,
        reference,
        keyObjectUnitId: keyObjectId,
        containerRefRect,
      });
  if (deltas.length === 0) return null;

  const deltaByUnit = new Map(deltas.map(d => [d.unitId, d]));
  const workPages = clonePagesShallow(pages);
  const changes: AlignFrameChangeItem[] = [];
  const movedFrames: { frameId: string; ownerPageNumber: number; frameData: FrameData; previousPageId: string }[] = [];

  const entryOf = (frameId: string): PageFrameEntry | undefined => sourceEntries.get(frameId);
  const isRowLocalReference = allPageDirect && (reference === 'selection' || reference === 'key-object'
    || reference === 'spread' || (reference === 'auto' && units.length >= 2));

  for (const unit of units) {
    const delta = deltaByUnit.get(unit.unitId);
    if (!delta) continue;

    // static lockup: 균일 (dCol, dLine) — 개별 스냅 금지 (§4.5)
    if (unit.kind === 'lockup' && unit.position === 'static') {
      const memberEntries = unit.memberIds
        .map(entryOf)
        .filter((e): e is PageFrameEntry => e !== undefined);
      const first = memberEntries[0];
      if (!first) continue;
      const gc = first.parentGrid ?? table.get(first.pageNumber)?.gridCalculator;
      if (!gc) continue;
      const snapInputs: SnapStaticFrameInput[] = memberEntries.map(entry => toSnapStaticInput(entry.frame, gc));
      const { dCol, dLine } = snapAndClampStaticLockup(snapInputs, delta.dx, delta.dy, gc);
      if (dCol === 0 && dLine === 0) continue;
      for (const entry of memberEntries) {
        const frameId = entry.frame.id ?? '';
        const prevL = entry.frame.left;
        const prevT = entry.frame.top;
        replaceFrameData(workPages, frameId, { ...entry.frame, left: prevL + dCol, top: prevT + dLine });
        changes.push({
          frameId,
          parentId: entry.parentId,
          previousLeft: prevL,
          previousTop: prevT,
          left: prevL + dCol,
          top: prevT + dLine,
        });
      }
      continue;
    }

    for (const frameId of unit.memberIds) {
      const entry = entryOf(frameId);
      if (!entry) continue;
      const frame = entry.frame;
      const position = frame.position ?? 'static';
      const previousLeft = frame.left;
      const previousTop = frame.top;
      const gc = entry.parentGrid ?? table.get(entry.pageNumber)?.gridCalculator;
      const rowLeftMm = table.get(entry.pageNumber)?.leftMm ?? 0;

      const crossPage = frame.crossPage;
      const hasHorizontal = Math.abs(delta.dx) > ALIGN_EPSILON_MM;
      const isSpan = crossPage !== undefined && crossPage.destCount >= 1;
      if (crossPage !== undefined && crossPage.destCount >= 1 && hasHorizontal) {
        const reencoded = reencodeSpanMove(table, frame, entry.pageNumber, delta.dx, delta.dy, docMeta, pages);
        if (!reencoded) continue;
        if (reencoded.ownerPageNumber !== entry.pageNumber) {
          movedFrames.push({
            frameId,
            ownerPageNumber: reencoded.ownerPageNumber,
            frameData: reencoded.frameData,
            previousPageId: entry.parentId,
          });
          changes.push({
            frameId,
            parentId: entry.parentId,
            previousPageId: entry.parentId,
            pageId: pageIdForNumber(table, pages, reencoded.ownerPageNumber),
            previousLeft,
            previousTop,
            left: reencoded.frameData.left,
            top: reencoded.frameData.top,
          });
        } else if (Math.abs(reencoded.frameData.left - previousLeft) > ALIGN_EPSILON_MM
          || Math.abs(reencoded.frameData.top - previousTop) > ALIGN_EPSILON_MM) {
          // descriptor(destWidth/destWidthMm/destCount)까지 보존되도록 frameData 전체 교체.
          replaceFrameData(workPages, frameId, reencoded.frameData);
          changes.push({
            frameId,
            parentId: entry.parentId,
            previousLeft,
            previousTop,
            left: reencoded.frameData.left,
            top: reencoded.frameData.top,
          });
        }
        continue;
      }

      const snapInput = position === 'static' && gc ? toSnapStaticInput(frame, gc) : undefined;
      const plan = planAlignMemberMove({
        left: previousLeft,
        top: previousTop,
        position,
        isSpan,
        dx: delta.dx,
        dy: delta.dy,
        ...(staticPolicy !== undefined && { staticPolicy }),
        ...(gc !== undefined && { grid: gc }),
        ...(snapInput !== undefined && { snapInput }),
        ...(frame.paddingLeft !== undefined && { paddingLeft: frame.paddingLeft }),
        ...(frame.paddingTop !== undefined && { paddingTop: frame.paddingTop }),
      });
      if (plan.kind === 'noop') continue;

      if (plan.kind === 'convert-absolute') {
        const converted = staticToAbsoluteFrame(frame, gc!);
        const nextLeft = plan.left;
        const nextTop = plan.top;
        const rowPages = rowPagesOf(table, entry.pageNumber);
        const visualRowLeft = rowLeftMm + (converted.paddingLeft ?? 0) + nextLeft;
        const targetPage = pageAtRowX(rowPages, visualRowLeft);
        if (isRowLocalReference && targetPage && targetPage.pageNumber !== entry.pageNumber) {
          movedFrames.push({
            frameId,
            ownerPageNumber: targetPage.pageNumber,
            frameData: { ...converted, left: rowLeftMm + nextLeft - targetPage.leftMm, top: nextTop },
            previousPageId: entry.parentId,
          });
          changes.push({
            frameId,
            parentId: entry.parentId,
            previousPageId: entry.parentId,
            pageId: pageIdForNumber(table, pages, targetPage.pageNumber),
            previousLeft,
            previousTop,
            left: rowLeftMm + nextLeft - targetPage.leftMm,
            top: nextTop,
          });
        } else {
          // position 자체가 static→absolute로 바뀌므로 no-op 비교 없이 항상 기록한다.
          replaceFrameData(workPages, frameId, { ...converted, left: nextLeft, top: nextTop });
          changes.push({
            frameId,
            parentId: entry.parentId,
            previousLeft,
            previousTop,
            left: nextLeft,
            top: nextTop,
          });
        }
        continue;
      }

      const nextLeft = plan.left;
      const nextTop = plan.top;

      // 일반(absolute) 프레임의 스프레드 경계 재부모 (§8.1).
      // lockup 유닛은 멤버 개별 재부모가 유닛을 다른 면으로 찢을 수 있으므로 제외한다.
      if (position === 'absolute' && isRowLocalReference && gc && unit.kind !== 'lockup') {
        const rowPages = rowPagesOf(table, entry.pageNumber);
        const visualRowLeft = rowLeftMm + (frame.paddingLeft ?? 0) + nextLeft;
        const targetPage = pageAtRowX(rowPages, visualRowLeft);
        if (targetPage && targetPage.pageNumber !== entry.pageNumber) {
          movedFrames.push({
            frameId,
            ownerPageNumber: targetPage.pageNumber,
            frameData: { ...frame, left: visualRowLeft - targetPage.leftMm - (frame.paddingLeft ?? 0), top: nextTop },
            previousPageId: entry.parentId,
          });
          changes.push({
            frameId,
            parentId: entry.parentId,
            previousPageId: entry.parentId,
            pageId: pageIdForNumber(table, pages, targetPage.pageNumber),
            previousLeft,
            previousTop,
            left: visualRowLeft - targetPage.leftMm - (frame.paddingLeft ?? 0),
            top: nextTop,
          });
          continue;
        }
      }

      applyFrameLeftTop(workPages, frameId, nextLeft, nextTop);
      changes.push({
        frameId,
        parentId: entry.parentId,
        previousLeft,
        previousTop,
        left: nextLeft,
        top: nextTop,
      });
    }
  }

  if (changes.length === 0) return null;

  let finalPages = workPages;
  for (const moved of movedFrames) {
    finalPages = finalPages.map(page => {
      const children = page.children;
      if (!Array.isArray(children)) return page;
      const remaining = children.filter(child => !(isFrameData(child) && readFrameId(child) === moved.frameId));
      return remaining.length === children.length ? page : { ...page, children: remaining };
    });
    finalPages = finalPages.map((page, index) => {
      const number = typeof page.pageNumber === 'number' && page.pageNumber > 0 ? page.pageNumber : index + 1;
      if (number !== moved.ownerPageNumber) return page;
      return { ...page, children: [...(page.children ?? []), moved.frameData] };
    });
  }

  return { document: { ...doc, pages: finalPages }, changes };
};

/**
 * 정렬을 적용한 새 문서를 만든다 (순수 함수, Headless/Agent + Full Commit Path).
 *
 * @param doc - 커밋된 DocumentData
 * @param params - 정렬 입력
 * @returns 변경이 있으면 `{ document, changes }`, 거부/no-op이면 null
 * @throws 없음
 * @example
 * ```ts
 * const built = buildAlignDocument(doc, { frameIds: ['a', 'b'], kind: 'left', reference: 'auto' });
 * if (built) host.data = built.document;
 * ```
 */
export const buildAlignDocument = (
  doc: DocumentData,
  params: BuildAlignParams,
): AlignDocumentResult | null => buildAlignDistributeDocument(
  doc,
  params.frameIds,
  'align',
  params.kind,
  params.reference,
  params.keyObjectId,
  undefined,
  params.staticPolicy,
);

/**
 * 분배를 적용한 새 문서를 만든다 (순수 함수, Headless/Agent + Full Commit Path).
 *
 * @param doc - 커밋된 DocumentData
 * @param params - 분배 입력
 * @returns 변경이 있으면 `{ document, changes }`, 거부/no-op이면 null
 * @throws 없음
 */
export const buildDistributeDocument = (
  doc: DocumentData,
  params: BuildDistributeParams,
): AlignDocumentResult | null => buildAlignDistributeDocument(
  doc,
  params.frameIds,
  'distribute',
  params.kind,
  params.reference,
  params.keyObjectId,
  params.spacingMm,
  params.staticPolicy,
);
