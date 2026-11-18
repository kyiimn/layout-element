import { describe, expect, it } from 'vitest';
import { resolvePageEffectiveNumbers } from './page-order';

describe('resolvePageEffectiveNumbers — 유효 면 번호 해석', () => {
  it('전부 auto면 배열 순서대로 [1,2,3]을 반환한다', () => {
    expect(resolvePageEffectiveNumbers([
      { id: 'a' },
      { id: 'b' },
      { id: 'c' },
    ])).toEqual([1, 2, 3]);
  });

  it('전부 explicit면 배열 순서대로 각 값을 그대로 반환한다 ([5,1,9])', () => {
    expect(resolvePageEffectiveNumbers([
      { id: 'a', pageNumber: 5 },
      { id: 'b', pageNumber: 1 },
      { id: 'c', pageNumber: 9 },
    ])).toEqual([5, 1, 9]);
  });

  it('혼합 [auto, exp=5, auto]는 [1,5,6]을 반환한다', () => {
    expect(resolvePageEffectiveNumbers([
      { id: 'a' },
      { id: 'b', pageNumber: 5 },
      { id: 'c' },
    ])).toEqual([1, 5, 6]);
  });

  it('explicit 후 auto 연속 [exp=5, auto, auto]는 [5,6,7]을 반환한다', () => {
    expect(resolvePageEffectiveNumbers([
      { id: 'a', pageNumber: 5 },
      { id: 'b' },
      { id: 'c' },
    ])).toEqual([5, 6, 7]);
  });

  it('빈 배열은 빈 배열을 반환한다', () => {
    expect(resolvePageEffectiveNumbers([])).toEqual([]);
  });

  it('explicit 방어값(0·음수·소수)을 max(1, floor(v))로 정규화한다', () => {
    expect(resolvePageEffectiveNumbers([
      { id: 'a', pageNumber: 0 },
      { id: 'b', pageNumber: -3 },
      { id: 'c', pageNumber: 2.9 },
    ])).toEqual([1, 1, 2]);
  });

  it('커서 되돌림 없음: [auto, exp=1]은 충돌 상태 [1,1]을 그대로 반환한다', () => {
    expect(resolvePageEffectiveNumbers([
      { id: 'a' },
      { id: 'b', pageNumber: 1 },
    ])).toEqual([1, 1]);
  });
});
