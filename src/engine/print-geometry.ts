/**
 * 인쇄·오버랩 기하 변환 단일 진입점 (L2 DOM-free).
 *
 * `affine-transform.ts`를 조합해 비유한(`NaN`/`±Infinity`) 행렬 방어와
 * 180° 회전(`Math.cos(Math.PI) === -1`, `a < 0`)이 `isTranslationOnly === false`로
 * 판정되는 핵심 불변식(Patch 75/75.1/76)을 7개 엔진 경로에 단일 제공한다 (`RF-15`).
 *
 * @file src/engine/print-geometry.ts
 */

import {
  intersectRotatedClipRect,
  isTranslationOnly,
  rotationFieldOf,
  type AbsTransform,
  type PrintRect,
} from "./affine-transform";

/**
 * 아핀 변환 행렬의 6개 성분이 모두 유한 숫자인지 판정한다.
 *
 * @param transform - 검사할 변환
 * @returns 모든 성분이 유한하면 `true`
 * @throws 없음
 */
export const isFiniteAbsTransform = (
  transform: AbsTransform | null | undefined,
): transform is AbsTransform => {
  if (!transform) return false;
  return (
    Number.isFinite(transform.a) &&
    Number.isFinite(transform.b) &&
    Number.isFinite(transform.c) &&
    Number.isFinite(transform.d) &&
    Number.isFinite(transform.e) &&
    Number.isFinite(transform.f)
  );
};

/**
 * 변환이 병진 전용(회전·반전 없음)인지 비유한 방어와 함께 판정한다.
 *
 * 180° 회전(`a = d = -1`) 및 비유한 행렬은 반드시 `false`를 반환한다.
 *
 * @param transform - 판정할 변환
 * @param epsilon - 선형부 허용 오차 (기본 `1e-9`)
 * @returns 병진 전용이면 `true`
 * @throws 없음
 */
export const isPrintTranslationOnly = (
  transform: AbsTransform | null | undefined,
  epsilon?: number,
): boolean => {
  if (!isFiniteAbsTransform(transform)) return false;
  return isTranslationOnly(transform, epsilon);
};

/**
 * 변환이 비병진(회전 또는 반전 포함)인지 판정한다.
 *
 * @param transform - 판정할 변환
 * @returns 유효하며 병진 전용이 아니면 `true`
 * @throws 없음
 */
export const isPrintRotated = (transform: AbsTransform | null | undefined): boolean =>
  isFiniteAbsTransform(transform) && !isTranslationOnly(transform);

/**
 * 인쇄 post-data용 `{ rotation }` 필드 값을 안전하게 추출한다.
 *
 * `undefined`, 비유한 행렬, 병진 전용 행렬은 `undefined`(omit-when-zero)를 반환하고,
 * 180°/-180° 등 실제 회전은 `rotationFieldOf` 정본 결과를 반환한다.
 *
 * @param transform - 프레임/이미지/표/문단의 변환 행렬
 * @returns 각도(deg) 또는 생략 시 `undefined`
 * @throws 없음
 */
export const resolvePrintRotationField = (
  transform: AbsTransform | null | undefined,
): number | undefined => {
  if (!isFiniteAbsTransform(transform)) return undefined;
  return rotationFieldOf(transform);
};

/**
 * 회전 각도 비유한 방어를 포함한 클립 사각형 교차 계산.
 *
 * @param existing - 기존 클립 사각형
 * @param frameClip - 프레임 클립 사각형
 * @param rotationDeg - 회전 각도 (비유한이면 `undefined`로 취급)
 * @returns 교차된 클립 사각형 또는 `undefined`
 * @throws 없음
 */
export const intersectPrintClipRect = (
  existing: PrintRect,
  frameClip: PrintRect,
  rotationDeg: number | undefined,
  itemRotation?: number | undefined,
): PrintRect => {
  const safeRotation =
    typeof rotationDeg === "number" && Number.isFinite(rotationDeg)
      ? rotationDeg
      : undefined;
  const safeItemRotation =
    typeof itemRotation === "number" && Number.isFinite(itemRotation)
      ? itemRotation
      : undefined;
  return intersectRotatedClipRect(existing, frameClip, safeRotation, safeItemRotation);
};
