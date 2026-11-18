import { describe, expect, it } from 'vitest';
import { resolvePageEffectiveNumbers } from './page-order';

describe('resolvePageEffectiveNumbers — 유효 면 번호 해석', () => {
  it('규칙 1·3: 전부 auto면 배열 순서대로 [1,2,3]을 반환한다', () => {
    expect(resolvePageEffectiveNumbers([
      { id: 'a' },
      { id: 'b' },
      { id: 'c' },
    ])).toEqual([1, 2, 3]);
  });

  it('규칙 1: 첫 페이지 explicit이면 그 번호부터 시작한다', () => {
    expect(resolvePageEffectiveNumbers([
      { id: 'a', pageNumber: 10 },
      { id: 'b' },
      { id: 'c' },
    ])).toEqual([10, 11, 12]);
  });

  it('규칙 4: explicit 번호는 gap을 만들며 그대로 배치된다 ([1,5,6])', () => {
    expect(resolvePageEffectiveNumbers([
      { id: 'a' },
      { id: 'b', pageNumber: 5 },
      { id: 'c' },
    ])).toEqual([1, 5, 6]);
  });

  it('규칙 4: explicit 후 auto 연속 [exp=5, auto, auto]는 [5,6,7]을 반환한다', () => {
    expect(resolvePageEffectiveNumbers([
      { id: 'a', pageNumber: 5 },
      { id: 'b' },
      { id: 'c' },
    ])).toEqual([5, 6, 7]);
  });

  it('규칙 4b: 중복 번호는 null 처리해 앞 페이지 뒷순번이 된다 ([5,5]→[5,6])', () => {
    expect(resolvePageEffectiveNumbers([
      { id: 'a', pageNumber: 5 },
      { id: 'b', pageNumber: 5 },
    ])).toEqual([5, 6]);
  });

  it('규칙 5: 뒤 페이지의 역행 번호는 무시하고 null 처리한다 ([10,5]→[10,11])', () => {
    expect(resolvePageEffectiveNumbers([
      { id: 'a', pageNumber: 10 },
      { id: 'b', pageNumber: 5 },
    ])).toEqual([10, 11]);
  });

  it('규칙 5: [auto, exp=1]은 충돌(1 < 커서 2)이므로 null 처리해 [1,2]가 된다', () => {
    expect(resolvePageEffectiveNumbers([
      { id: 'a' },
      { id: 'b', pageNumber: 1 },
    ])).toEqual([1, 2]);
  });

  it('결과는 항상 비감소(non-decreasing)한다 — 감소 입력도 순서를 유지한다', () => {
    expect(resolvePageEffectiveNumbers([
      { id: 'a', pageNumber: 9 },
      { id: 'b', pageNumber: 3 },
      { id: 'c', pageNumber: 7 },
      { id: 'd', pageNumber: 1 },
    ])).toEqual([9, 10, 11, 12]);
  });

  it('explicit 방어값(0·음수·소수)을 max(1, floor(v))로 정규화한다', () => {
    expect(resolvePageEffectiveNumbers([
      { id: 'a', pageNumber: 0 },
      { id: 'b', pageNumber: -3 },
      { id: 'c', pageNumber: 2.9 },
    ])).toEqual([1, 2, 3]);
  });

  it('빈 배열은 빈 배열을 반환한다', () => {
    expect(resolvePageEffectiveNumbers([])).toEqual([]);
  });
});
