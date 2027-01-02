/**
 * 편집기 컨테이너 좌표 변환 & Z-Index 계산 SSOT (`src/edit/`, non-core).
 *
 * `insert-controller`, `place-gun-controller`, `layout-edit-controller`,
 * `frame.element`에 중복되었던 최대 Z-Index 및 컨테이너 패딩 좌표 변환을 통합한다.
 *
 * @file src/edit/container-geometry.ts
 */

import {
  Z_INDEX_MAX_LAYOUT,
  Z_INDEX_ROLE_AD,
  Z_INDEX_ROLE_HEADER,
} from "@/constants";
import { screenPointToContainerMm } from "@/utils";

export interface ZIndexCandidate {
  readonly zIndex?: number;
  readonly lock?: boolean;
}

export interface NextZIndexOptions {
  /** 자기 자신 등 제외할 참조 요소 */
  readonly exclude?: unknown;
  /** true이면 `lock === true`인 형제는 최대값 계산에서 제외 (`layout-edit-controller` Alt-drag 복제 호환) */
  readonly excludeLocked?: boolean;
}

/**
 * 형제 요소 중 역할 고정 z-index(`ad`/`header`)와 `Z_INDEX_MAX_LAYOUT` 이상을 제외한
 * 다음 레이아웃 z-index를 반환한다.
 */
export function getNextLayoutZIndex(
  siblings: Iterable<ZIndexCandidate> | null | undefined,
  options: NextZIndexOptions = {},
): number {
  if (!siblings) return 1;
  let maxZ = 0;
  for (const item of siblings) {
    if (!item || item === options.exclude) continue;
    if (options.excludeLocked && item.lock) continue;
    const z = item.zIndex ?? 0;
    if (z === Z_INDEX_ROLE_AD || z === Z_INDEX_ROLE_HEADER) continue;
    if (z >= Z_INDEX_MAX_LAYOUT) continue;
    if (z > maxZ) maxZ = z;
  }
  return Math.min(maxZ + 1, Z_INDEX_MAX_LAYOUT);
}

export interface ContainerMmPointOptions {
  /** true이면 `{ left >= 0, top >= 0 }`으로 클램프 (`place-gun` 전용). 기본값 `false` (`insert` 전용). */
  readonly clampNonNegative?: boolean;
}

export interface BoxBounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/**
 * 점이 허용 오차(`tolerance`)를 포함한 사각형 경계 안에 있는지 판정한다.
 */
export function rectContainsPoint(
  rect: BoxBounds,
  x: number,
  y: number,
  tolerance = 0,
): boolean {
  return (
    x >= rect.left - tolerance &&
    x <= rect.right + tolerance &&
    y >= rect.top - tolerance &&
    y <= rect.bottom + tolerance
  );
}

/**
 * 시작점과 끝점이 모두 허용 오차(`tolerance`)를 포함한 사각형 경계 안에 있는지 판정한다.
 */
export function rectContainsRange(
  rect: BoxBounds,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  tolerance = 0,
): boolean {
  return (
    rectContainsPoint(rect, startX, startY, tolerance) &&
    rectContainsPoint(rect, endX, endY, tolerance)
  );
}

/**
 * 화면 좌표를 컨테이너 내부 패딩 기준 mm 좌표로 변환한다.
 */
export function screenToContainerMmWithPadding(
  container: HTMLElement,
  clientX: number,
  clientY: number,
  screenPxToMm: (px: number) => number,
  paddingLeft: number,
  paddingTop: number,
  options: ContainerMmPointOptions = {},
): { left: number; top: number } {
  const mapped = screenPointToContainerMm(
    container,
    clientX,
    clientY,
    screenPxToMm,
    paddingLeft,
    paddingTop,
  );
  if (options.clampNonNegative) {
    return { left: Math.max(0, mapped.left), top: Math.max(0, mapped.top) };
  }
  return mapped;
}
