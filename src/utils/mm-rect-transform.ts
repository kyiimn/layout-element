/**
 * MmRect 코너 변환 유틸 (Find & Replace W-4 — DOM-free 순수 함수).
 *
 * `getSelectionRects`는 지면 절대 skeleton mm(회전 미적용 S 공간)를 반환하므로,
 * 페이지 레벨 하이라이트 오버레이는 소유 회전 컨텍스트(`absTransform`)를 적용해
 * P(페이지) 공간 좌표로 변환해야 한다. 이 유틸은 그 코너 변환의 단일 소스이며
 * 철자교정(spell-check) 등 후속 기능이 동일하게 소비한다.
 *
 * 변환 수학은 `applyTransform`(`@/engine/affine-transform`)을 사용한다 —
 * preflight `extractFrameCharacterBoxes`(`absTransformS`, `rotatedAabb`)와
 * thread-connector 코너 기하가 이미 의존하는 S→P 점 변환과 동일하다.
 *
 * @file src/utils/mm-rect-transform.ts
 */

import { applyTransform, type AbsTransform, type MmRect } from '@/engine';

/**
 * MmRect의 4코너를 S→P 절대 변환(회전+이동)으로 페이지 공간 좌표로 변환한다.
 *
 * `transform`이 undefined(또는 항등 변환)면 축정렬 fast-path로 원본 rect 코너를
 * 그대로 반환한다. 항등 판정은 `{ a:1, b:0, c:0, d:1, e:0, f:0 }` 정확 비교다 —
 * 순수 병진 변환은 fast-path가 아니며(`e`/`f` 반영), 180° 회전은 선형부 `-I`이므로
 * 항등으로 오판되지 않는다(리뷰 A-1).
 *
 * 코너 순서(반환 배열 인덱스): `[좌상, 우상, 우하, 좌하]` — `rectCornersTransform`의
 * 쿼드 규약과 동일하다.
 *
 * @param rect - S 공간 사각형 (mm, left/right/top/bottom 모서리 표현)
 * @param transform - S→P 아핀 변환. undefined면 축정렬 fast-path
 * @returns 4코너 P 공간 좌표 `[x, y]` (좌상/우상/우하/좌하 순서)
 * @throws 없음
 *
 * @example
 * ```ts
 * transformMmRectCorners(
 *   { left: 0, top: 0, right: 40, bottom: 20, width: 40, height: 20 },
 *   { a: 0, b: 1, c: -1, d: 0, e: 30, f: -10 }, // 90° 회전(중심 20,10)
 * );
 * // → [[30, -10], [30, 30], [10, 30], [10, -10]]
 * ```
 */
export const transformMmRectCorners = (
  rect: MmRect,
  transform: AbsTransform | undefined,
): [number, number][] => {
  const { left, right, top, bottom } = rect;

  const axisAligned: [number, number][] = [
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom],
  ];

  if (transform === undefined) return axisAligned;
  if (
    transform.a === 1 &&
    transform.b === 0 &&
    transform.c === 0 &&
    transform.d === 1 &&
    transform.e === 0 &&
    transform.f === 0
  ) {
    return axisAligned;
  }

  const toCorner = (x: number, y: number): [number, number] => {
    const p = applyTransform(transform, x, y);
    return [p.x, p.y];
  };

  return [
    toCorner(left, top),
    toCorner(right, top),
    toCorner(right, bottom),
    toCorner(left, bottom),
  ];
};
