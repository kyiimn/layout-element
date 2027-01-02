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

export const MAX_DENSE_ARRAY_SCAN_LENGTH = 100_000;

const ARRAY_INDEX_KEY_RE = /^(?:0|[1-9]\d*)$/;

/**
 * 희소 배열의 실제 존재하는 own 정수 인덱스를 오름차순으로 수집한다 (`RF-04`).
 * `Object.keys(arr)` 자체가 예외를 던지면(revoked Proxy / throwing `ownKeys` trap 등)
 * `undefined`를 반환해 호출자가 `"abort"` vs `"skip"` 정책을 결정할 수 있게 한다.
 *
 * @param arr - 대상 배열
 * @param maxLength - 스캔할 최대 상한(미포함)
 * @returns 정렬된 own 정수 인덱스 배열, `Object.keys` 예외 시 `undefined`
 * @throws 없음
 */
export const tryCollectSparseOwnIndices = (
  arr: readonly unknown[],
  maxLength: number = MAX_DENSE_ARRAY_SCAN_LENGTH,
): number[] | undefined => {
  let keys: string[];
  try {
    keys = Object.keys(arr);
  } catch {
    return undefined;
  }
  const indices: number[] = [];
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (!ARRAY_INDEX_KEY_RE.test(key)) continue;
    const idx = Number(key);
    if (Number.isInteger(idx) && idx >= 0 && idx < maxLength) {
      indices.push(idx);
    }
  }
  indices.sort((a, b) => a - b);
  return indices;
};

/**
 * 희소 배열의 실제 존재하는 own 정수 인덱스를 오름차순으로 수집한다 (`RF-04`).
 *
 * `maxLength`는 호출자가 명시적으로 전달한다(예: `safe-record.ts`의 10,000 vs
 * `dense-array.ts`/`mixed-ink-rules.ts`의 100,000 — 상한을 임의로 합치지 않는다).
 *
 * @param arr - 대상 배열
 * @param maxLength - 스캔할 최대 상한(미포함)
 * @returns 정렬된 own 정수 인덱스 배열 (`Object.keys` 예외 시 빈 배열)
 * @throws 없음
 */
export const collectSparseOwnIndices = (
  arr: readonly unknown[],
  maxLength: number = MAX_DENSE_ARRAY_SCAN_LENGTH,
): number[] => tryCollectSparseOwnIndices(arr, maxLength) ?? [];

const collectSparseExistingIndices = (arr: readonly unknown[], length: number): number[] =>
  collectSparseOwnIndices(arr, length);

/**
 * 희소/거대 배열에서 null/undefined가 아닌 원소만 안전하게 수집한다.
 * `length > MAX_DENSE_ARRAY_SCAN_LENGTH`이면 실제 존재하는 인덱스 키만 순회한다.
 */
export const collectDenseNonNull = <T>(raw: unknown): T[] => {
  if (!Array.isArray(raw)) return [];
  let len = 0;
  try {
    len = raw.length;
  } catch {
    return [];
  }
  if (!Number.isInteger(len) || len <= 0) return [];
  const out: T[] = [];
  if (len <= MAX_DENSE_ARRAY_SCAN_LENGTH) {
    for (let i = 0; i < len; i += 1) {
      if (!(i in raw)) continue;
      let item: unknown;
      try {
        item = raw[i];
      } catch {
        continue;
      }
      if (item != null) out.push(item as T);
    }
    return out;
  }
  let indices: number[];
  try {
    indices = collectSparseExistingIndices(raw, len);
  } catch {
    return [];
  }
  for (let i = 0; i < indices.length; i += 1) {
    const idx = indices[i]!;
    let item: unknown;
    try {
      item = raw[idx];
    } catch {
      continue;
    }
    if (item != null) out.push(item as T);
  }
  return out;
};

/**
 * 배열의 실제 존재하는 슬롯만 안전하게 순회하며 getter 예외를 개별 격리한다.
 * `length > MAX_DENSE_ARRAY_SCAN_LENGTH`이면 존재하는 숫자 키만 정렬 순회한다.
 */
export const forEachExistingArrayItem = (
  raw: unknown,
  visitor: (item: unknown, index: number) => void,
): void => {
  if (!Array.isArray(raw)) return;
  let len = 0;
  try {
    len = raw.length;
  } catch {
    return;
  }
  if (!Number.isInteger(len) || len <= 0) return;
  if (len <= MAX_DENSE_ARRAY_SCAN_LENGTH) {
    for (let i = 0; i < len; i += 1) {
      if (!(i in raw)) continue;
      let item: unknown;
      try {
        item = raw[i];
      } catch {
        continue;
      }
      visitor(item, i);
    }
    return;
  }
  let indices: number[];
  try {
    indices = collectSparseExistingIndices(raw, len);
  } catch {
    return;
  }
  for (let i = 0; i < indices.length; i += 1) {
    const idx = indices[i]!;
    let item: unknown;
    try {
      item = raw[idx];
    } catch {
      continue;
    }
    visitor(item, idx);
  }
};

export const mapDense = <T, R>(
  arr: readonly T[],
  fn: (value: T, index: number) => R,
): R[] => {
  if (arr.length > MAX_DENSE_ARRAY_SCAN_LENGTH) {
    const indices = collectSparseExistingIndices(arr, arr.length);
    const out: R[] = [];
    for (let i = 0; i < indices.length; i += 1) {
      const idx = indices[i]!;
      out.push(fn(arr[idx] as T, idx));
    }
    return out;
  }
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
  if (arr.length > MAX_DENSE_ARRAY_SCAN_LENGTH) {
    const indices = collectSparseExistingIndices(arr, arr.length);
    const out: R[] = [];
    for (let i = 0; i < indices.length; i += 1) {
      const idx = indices[i]!;
      out.push(fn(arr[idx] as T, idx));
    }
    return { items: out, changed: true };
  }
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
