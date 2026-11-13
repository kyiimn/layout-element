/**
 * lockup 단위 이동 델타의 부모 경계 클램프.
 *
 * 멤버별 독립 클램프는 상대 배치를 드리프트시키므로, union bbox 전체에 하나의
 * 균일 시프트만 적용한다. static(컬럼/라인)과 absolute(mm) 모두 동일 규칙이다.
 *
 * @file src/utils/lockup-delta.ts
 */

/** 경계 판정에 필요한 멤버 로컬 사각형. */
export type LockupDeltaMemberRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

/** 부모 경계 파라미터. */
export type LockupDeltaBounds = {
  mode: 'static' | 'absolute';
  /** static: 컬럼 개수 */
  columnCount?: number;
  /** static: 허용되는 최대 라인 하단 (top + height 상한) */
  maxLineBottom?: number;
  /** absolute: 부모 콘텐츠 폭 (mm) */
  parentWidth?: number;
  /** absolute: 부모 콘텐츠 높이 (mm) */
  parentHeight?: number;
};

/**
 * lockup 멤버 union이 부모 경계를 벗어나지 않도록 델타를 균일 시프트한다.
 *
 * @param members - 이동 후 멤버 사각형 (요청 델타가 이미 적용된 값)
 * @param deltaLeft - 요청 left 델타
 * @param deltaTop - 요청 top 델타
 * @param bounds - 부모 경계
 * @returns 클램프된 델타
 * @throws 없음
 * @example
 * ```ts
 * const clamped = clampLockupDelta(
 *   [{ left: -1, top: 0, width: 2, height: 3 }],
 *   -1, 0,
 *   { mode: 'static', columnCount: 6, maxLineBottom: 40 },
 * );
 * // clamped.deltaLeft === 0 (union이 좌측 경계를 벗어남)
 * ```
 */
export const clampLockupDelta = (
  members: readonly LockupDeltaMemberRect[],
  deltaLeft: number,
  deltaTop: number,
  bounds: LockupDeltaBounds,
): { deltaLeft: number; deltaTop: number } => {
  if (members.length === 0) return { deltaLeft, deltaTop };

  let minLeft = Infinity;
  let maxRight = -Infinity;
  let minTop = Infinity;
  let maxBottom = -Infinity;
  for (const member of members) {
    minLeft = Math.min(minLeft, member.left);
    maxRight = Math.max(maxRight, member.left + member.width);
    minTop = Math.min(minTop, member.top);
    maxBottom = Math.max(maxBottom, member.top + member.height);
  }

  let nextLeft = deltaLeft;
  let nextTop = deltaTop;

  if (bounds.mode === 'absolute') {
    const parentWidth = bounds.parentWidth ?? 0;
    const parentHeight = bounds.parentHeight ?? 0;
    if (parentWidth > 0) {
      if (minLeft < 0) nextLeft -= minLeft;
      else if (maxRight > parentWidth) nextLeft -= maxRight - parentWidth;
    }
    if (parentHeight > 0) {
      if (minTop < 0) nextTop -= minTop;
      else if (maxBottom > parentHeight) nextTop -= maxBottom - parentHeight;
    }
    return { deltaLeft: nextLeft, deltaTop: nextTop };
  }

  const columnCount = bounds.columnCount;
  const maxLineBottom = bounds.maxLineBottom;
  if (columnCount !== undefined) {
    if (minLeft < 0) nextLeft -= minLeft;
    else if (maxRight > columnCount) nextLeft -= maxRight - columnCount;
  }
  if (maxLineBottom !== undefined) {
    if (minTop < 0) nextTop -= minTop;
    else if (maxBottom > maxLineBottom) nextTop -= maxBottom - maxLineBottom;
  }
  return { deltaLeft: nextLeft, deltaTop: nextTop };
};
