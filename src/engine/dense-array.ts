/**
 * 희소 배열(sparse array)의 홀(hole)을 제거해 밀집 배열로 변환하는 순수 유틸리티 (DOM-free).
 *
 * `Array.prototype.map`은 희소 배열의 빈 슬롯을 건너뛰어 홀을 그대로 보존한다.
 * 본 모듈은 인덱스 기반 `for` 루프로 모든 슬롯을 명시적으로 순회해 밀집 배열을 생성하며,
 * `mapDenseWithChange`는 `!(i in arr)`를 변경 감지에 포함시켜 홀만 존재하거나
 * 홀과 무변경 원소가 섞인 희소 배열에서도 원본 희소 배열이 그대로 반환되는 2-Phase 비대칭을 차단한다.
 *
 * @file src/engine/dense-array.ts
 */

export const mapDense = <T, R>(
  arr: readonly T[],
  fn: (value: T, index: number) => R,
): R[] => {
  const out = new Array<R>(arr.length);
  for (let i = 0; i < arr.length; i += 1) {
    out[i] = fn(arr[i] as T, i);
  }
  return out;
};

export interface DenseMapResult<R> {
  readonly items: R[];
  readonly changed: boolean;
}

/**
 * 배열을 밀집 매핑하면서 원소 참조 변경 또는 희소 홀 존재 여부를 단일 패스로 판정한다.
 *
 * `changed === false`인 경우 호출자는 원본 배열 참조를 그대로 유지해 불필요한 할당을 피할 수 있다.
 * 반대로 `!(i in arr)`인 슬롯이 하나라도 존재하면 `fn(undefined, i) === undefined`라도
 * 반드시 `changed: true`를 반환해 희소 배열이 밀집 배열로 치환되도록 보장한다.
 */
export const mapDenseWithChange = <T, R>(
  arr: readonly T[],
  fn: (value: T, index: number) => R,
): DenseMapResult<R> => {
  const out = new Array<R>(arr.length);
  let changed = false;
  for (let i = 0; i < arr.length; i += 1) {
    const hasSlot = i in arr;
    const orig = arr[i] as T;
    const next = fn(orig, i);
    out[i] = next;
    if (!hasSlot || (next as unknown) !== (orig as unknown)) {
      changed = true;
    }
  }
  return { items: out, changed };
};
