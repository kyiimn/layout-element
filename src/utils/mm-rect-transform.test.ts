import { describe, expect, it } from 'vitest';
import { rotationAboutCenterTransform, type AbsTransform, type MmRect } from '@/engine';
import { transformMmRectCorners } from './mm-rect-transform';

/** 40×20 (mm) 테스트 사각형 — 중심 (20, 10). */
const RECT: MmRect = {
  left: 0,
  top: 0,
  right: 40,
  bottom: 20,
  width: 40,
  height: 20,
};

describe('transformMmRectCorners', () => {
  it('undefined transform → 축정렬 fast-path (원본 그대로)', () => {
    expect(transformMmRectCorners(RECT, undefined)).toEqual([
      [0, 0],
      [40, 0],
      [40, 20],
      [0, 20],
    ]);
  });

  it('항등 transform → 축정렬 fast-path (원본 그대로)', () => {
    const identity: AbsTransform = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    expect(transformMmRectCorners(RECT, identity)).toEqual([
      [0, 0],
      [40, 0],
      [40, 20],
      [0, 20],
    ]);
  });

  it('rotation 0 (중심 회전) → 항등으로 수렴해 축정렬 유지', () => {
    expect(transformMmRectCorners(RECT, rotationAboutCenterTransform(0, 20, 10))).toEqual([
      [0, 0],
      [40, 0],
      [40, 20],
      [0, 20],
    ]);
  });

  it('rotation 90 → 코너가 시계 방향으로 회전', () => {
    // 40×20 중심 (20,10) 90° 회전의 깨끗한 행렬 (부동소수 잡음 없음).
    const rot90: AbsTransform = { a: 0, b: 1, c: -1, d: 0, e: 30, f: -10 };
    expect(transformMmRectCorners(RECT, rot90)).toEqual([
      [30, -10],
      [30, 30],
      [10, 30],
      [10, -10],
    ]);
  });

  it('rotation 45 → 코너가 √2/2 비율로 회전 (부동소수 허용)', () => {
    const s = Math.SQRT1_2; // cos(45°) = sin(45°) = √2/2
    const corners = transformMmRectCorners(RECT, rotationAboutCenterTransform(45, 20, 10));

    expect(corners).toHaveLength(4);
    expect(corners[0][0]).toBeCloseTo(20 - 10 * s, 10); // (0,0) → 좌상
    expect(corners[0][1]).toBeCloseTo(10 - 30 * s, 10);
    expect(corners[1][0]).toBeCloseTo(20 + 30 * s, 10); // (40,0) → 우상
    expect(corners[1][1]).toBeCloseTo(10 + 10 * s, 10);
    expect(corners[2][0]).toBeCloseTo(20 + 10 * s, 10); // (40,20) → 우하
    expect(corners[2][1]).toBeCloseTo(10 + 30 * s, 10);
    expect(corners[3][0]).toBeCloseTo(20 - 30 * s, 10); // (0,20) → 좌하
    expect(corners[3][1]).toBeCloseTo(10 - 10 * s, 10);
  });

  it('rotation 180 → 코너가 중심 기준 대칭 반전', () => {
    // 40×20 중심 (20,10) 180° 회전의 깨끗한 행렬 (선형부 -I).
    const rot180: AbsTransform = { a: -1, b: 0, c: 0, d: -1, e: 40, f: 20 };
    expect(transformMmRectCorners(RECT, rot180)).toEqual([
      [40, 20],
      [0, 20],
      [0, 0],
      [40, 0],
    ]);
  });

  it('순수 병진 transform → fast-path 아님, e/f 만큼 이동', () => {
    const translate: AbsTransform = { a: 1, b: 0, c: 0, d: 1, e: 5, f: 10 };
    expect(transformMmRectCorners(RECT, translate)).toEqual([
      [5, 10],
      [45, 10],
      [45, 30],
      [5, 30],
    ]);
  });
});
