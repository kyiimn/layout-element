/**
 * 공통 별색 엔진 Layer 0 — 순수 레코드/수치 방어 유틸리티 SSOT.
 *
 * 외부 모듈 의존이 0건인 DOM-free 순수 함수만 포함한다.
 * 상위 색상 해석·ppm·DOM CSS 유틸이 이 모듈을 re-export하여
 * 기존 공개 API를 100% 하위 호환으로 유지한다.
 *
 * @file src/engine/spot-color/safe-record.ts
 */

import { tryCollectSparseOwnIndices } from "../dense-array";

/** 재귀 복제 시 허용하는 최대 깊이. */
export const MAX_RECURSION_DEPTH = 128;

/** 프로토타입 오염을 유발할 수 있는 3대 금지 객체 키. */
const PROTOTYPE_POLLUTION_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * 값이 배열인지 revoked Proxy 등 예외 상황에서도 안전하게 판별한다.
 *
 * @param value - 검사 대상 값
 * @returns 배열이면 `true`, 아니거나 판정 중 예외가 발생하면 `false`
 * @throws 없음
 */
export const safeIsArray = (value: unknown): value is unknown[] => {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
};

/**
 * 값이 plain object(`Object` 또는 `null` 프로토타입)인지 판별한다.
 *
 * @param value - 검사 대상 값
 * @returns plain object이면 `true`
 * @throws 없음
 */
export const isPlainObjectRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null) return false;
  try {
    if (Array.isArray(value)) return false;
    const proto: unknown = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  } catch {
    return false;
  }
};

/**
 * 유한한 양수(> 0)인지 판별하는 SSOT 가드.
 * NaN, ±Infinity, 0, 음수, 비숫자를 모두 false로 차단한다.
 *
 * @param value - 검사 대상 값
 * @returns 유한한 양수이면 `true`
 * @throws 없음
 */
export const isPositiveFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

/**
 * 후보 폭(mm) 목록에서 유한 양수(> 0)만 취해 최댓값을 반환한다.
 * NaN, ±Infinity, 0, 음수, 비숫자는 모두 무시하며 유효값이 없으면 0을 반환한다.
 *
 * @param widths - 후보 폭(mm) 목록
 * @returns 유효한 최댓값(mm), 유효값이 없으면 `0`
 * @throws 없음
 * @example
 * ```ts
 * maxPositiveFiniteMm([Infinity, 2, NaN, -5]); // 2
 * maxPositiveFiniteMm([NaN, Infinity, 0]); // 0
 * ```
 */
export const maxPositiveFiniteMm = (widths: ReadonlyArray<unknown>): number => {
  let max = 0;
  if (!safeIsArray(widths)) return max;
  let keys: string[];
  try {
    keys = Object.keys(widths);
  } catch {
    return max;
  }
  for (const key of keys) {
    const idx = Number(key);
    if (!Number.isInteger(idx) || idx < 0 || String(idx) !== key) continue;
    let w: unknown;
    try {
      w = widths[idx];
    } catch {
      continue;
    }
    if (isPositiveFiniteNumber(w) && w > max) {
      max = w;
    }
  }
  return max;
};

/**
 * 잉크 불투명도(solidity)를 0–1 유한 범위로 정규화하는 단일 SSOT.
 * 유한 숫자가 아니면 `undefined`를 반환한다.
 *
 * @param value - 원본 solidity 값
 * @returns `[0, 1]`로 클램핑된 유한 숫자 또는 `undefined`
 * @throws 없음
 */
export const normalizeOptionalSolidity = (value: unknown): number | undefined => {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const clamped = Math.max(0, Math.min(1, value));
  return clamped === 0 ? 0 : clamped;
};

/**
 * mm 치수와 ppm을 양의 유한 픽셀(`Math.ceil(mm * ppm)`)로 변환한다.
 * 입력이 양의 유한수가 아니거나 곱셈 결과가 `Infinity`로 오버플로우하면 `undefined`를 반환한다.
 *
 * @param mm - mm 단위 치수
 * @param ppm - pixels-per-mm
 * @returns 양의 유한 정수 픽셀 값, 또는 변환 불가 시 `undefined`
 * @throws 없음
 * @example
 * ```ts
 * computePositivePxFromMm(1, 3.7795); // 4
 * computePositivePxFromMm(1e308, 10); // undefined
 * ```
 */
export const computePositivePxFromMm = (mm: number, ppm: number): number | undefined => {
  if (!isPositiveFiniteNumber(mm) || !isPositiveFiniteNumber(ppm)) return undefined;
  const px = Math.ceil(mm * ppm);
  return isPositiveFiniteNumber(px) ? px : undefined;
};

/**
 * 요소 또는 배경의 opacity가 시각적으로 가시적인지 판정한다.
 * `undefined`는 기본 불투명(`1`)으로 간주해 `true`를 반환하고,
 * `0` 이하 또는 비유한(`NaN`, `±Infinity`) 값은 `false`를 반환한다.
 *
 * @param opacity - 검사할 불투명도 값
 * @returns 시각적으로 가시적이면 `true`, 완전 투명/무효 값이면 `false`
 * @throws 없음
 */
export const isEffectiveOpacityVisible = (opacity: number | undefined): boolean => {
  if (opacity === undefined) return true;
  return Number.isFinite(opacity) && opacity > 0;
};

/**
 * 객체의 own enumerable 키 목록을 throwing Proxy/getter로부터 안전하게 추출한다.
 *
 * @param record - 키를 추출할 대상
 * @returns own enumerable 키 배열, 추출 불가 시 빈 배열
 * @throws 없음
 */
export const safeObjectKeys = (record: unknown): string[] => {
  if (!isPlainObjectRecord(record)) return [];
  try {
    return Object.keys(record);
  } catch {
    return [];
  }
};

/**
 * 객체의 own enumerable `[key, value]` 쌍을 개별 throwing getter를 건너뛰며 안전하게 추출한다.
 *
 * @param record - 엔트리를 추출할 대상
 * @returns 안전하게 읽은 `[key, value]` 쌍 배열
 * @throws 없음
 */
export const safeObjectEntries = (record: unknown): Array<[string, unknown]> => {
  const keys = safeObjectKeys(record);
  if (keys.length === 0) return [];
  const src = record as Record<string, unknown>;
  const out: Array<[string, unknown]> = [];
  for (const key of keys) {
    try {
      out.push([key, src[key]]);
    } catch {
      // throwing getter 속성은 건너뜀
    }
  }
  return out;
};

/**
 * 비신뢰 객체(throwing Proxy 포함)에서 `Object.prototype.hasOwnProperty.call`을
 * 예외 없이 수행하는 단일 SSOT.
 *
 * @param record - 검사 대상 객체
 * @param key - 프로퍼티 키
 * @returns own property가 존재하면 `true`, 아니거나 판정 중 예외가 발생하면 `false`
 * @throws 없음
 */
export const safeHasOwn = (record: unknown, key: string): boolean => {
  if (record === null || record === undefined || typeof record !== "object") {
    return false;
  }
  try {
    return Object.prototype.hasOwnProperty.call(record, key);
  } catch {
    return false;
  }
};

/**
 * 객체의 own 프로퍼티를 throwing Proxy/frozen 객체에서도 예외 없이 제거하는 단일 SSOT.
 *
 * - own 프로퍼티가 이미 없으면 `true`를 반환한다.
 * - configurable own 프로퍼티는 실제로 `delete`하고, 삭제 후 부재를 확인하면 `true`를 반환한다.
 * - frozen/비-configurable 이거나 `delete`가 예외를 던지는 경우 `obj[key] = undefined`
 *   대입 폴백을 시도하고, 대입까지 실패해도 절대 예외를 던지지 않는다.
 *
 * @param obj - 대상 객체 (비신뢰 Proxy/frozen 객체 허용)
 * @param key - 제거할 프로퍼티 키
 * @returns 실제로 프로퍼티가 제거(또는 부재)되었으면 `true`, 그 외(폴백 대입 포함) `false`
 * @throws 없음
 * @example
 * ```ts
 * const entry = { aliasTo: "SpotB" };
 * safeDeleteOwnProp(entry, "aliasTo"); // true — entry.aliasTo === undefined (부재)
 * const frozen = Object.freeze({ aliasTo: "SpotB" });
 * safeDeleteOwnProp(frozen, "aliasTo"); // false — 예외 없이 무시
 * ```
 */
export const safeDeleteOwnProp = (obj: unknown, key: string): boolean => {
  if (obj === null || obj === undefined || typeof obj !== "object") {
    return false;
  }
  const record = obj as Record<string, unknown>;
  try {
    if (!Object.prototype.hasOwnProperty.call(record, key)) return true;
    const desc = Object.getOwnPropertyDescriptor(record, key);
    if (desc === undefined) return true;
    if (!Object.isFrozen(record) && desc.configurable !== false) {
      delete record[key];
      return !Object.prototype.hasOwnProperty.call(record, key);
    }
  } catch {
    // throwing Proxy trap — 아래 대입 폴백으로 진행한다.
  }
  try {
    record[key] = undefined;
  } catch {
    // 대입도 불가한 객체(revoked Proxy/frozen 등) — 절대 throw하지 않는다.
  }
  return false;
};

/**
 * 객체의 own 프로퍼티를 프로토타입 오염 키·frozen 객체·throwing setter를 방어하며
 * 안전하게 기록하는 단일 SSOT.
 *
 * @param target - 대상 객체 (비신뢰/frozen 객체 허용)
 * @param key - 기록할 프로퍼티 키
 * @param value - 기록할 값
 * @returns 성공적으로 기록했으면 `true`, 거부/예외 시 `false`
 * @throws 없음
 */
export const safeWriteOwnProp = (
  target: unknown,
  key: string,
  value: unknown,
): boolean => {
  if (target === null || typeof target !== "object") return false;
  if (PROTOTYPE_POLLUTION_KEYS.has(key)) return false;
  try {
    if (Object.isFrozen(target)) return false;
    (target as Record<string, unknown>)[key] = value;
    return true;
  } catch {
    return false;
  }
};

/**
 * 단일 속성을 throwing getter로부터 안전하게 읽는다.
 *
 * @param record - 속성을 읽을 대상
 * @param key - 프로퍼티 키
 * @returns 속성 값, 읽을 수 없거나 예외 발생 시 `undefined`
 * @throws 없음
 */
export const safeReadProp = (record: unknown, key: string): unknown => {
  if (record === null || record === undefined || typeof record !== "object") {
    return undefined;
  }
  try {
    return (record as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
};

/**
 * 객체에서 `aliasTo` 프로퍼티를 getter 예외 없이 안전하게 읽는다.
 *
 * @param entry - ink override 엔트리 (비신뢰 입력 가능)
 * @returns `aliasTo` 값, 읽을 수 없으면 `undefined`
 * @throws 없음
 */
export function safeReadAliasTo(entry: unknown): unknown {
  if (!entry || typeof entry !== "object") return undefined;
  try {
    return (entry as { aliasTo?: unknown }).aliasTo;
  } catch {
    return undefined;
  }
}

/**
 * plain JSON-like 값(원시값·배열·plain object)을 getter 예외와 순환 참조를 방어하며
 * 깊게 복제하는 단일 SSOT.
 *
 * - `onThrow === "abort"` 모드에서는 plain JSON-like 값이 아닌 객체(`Date`, `Map`,
 *   `RegExp` 등 plain object/배열이 아닌 값)를 만나면 의도적으로 `undefined`를 반환해
 *   부모 레코드 전체를 거부한다(`placedSpotInks.alternate` 무결성 검증 계약과 일치).
 * - `onThrow === "skip"` 모드에서는 throwing getter 프로퍼티와 비-plain 객체 값을
 *   건너뛰거나 `undefined`로 두고 나머지 값을 복제한다.
 *
 * @param value - 복제 대상 값
 * @param onThrow - getter 예외/비-plain 객체 조우 시 처리 정책 (`"abort"` | `"skip"`, 기본 `"skip"`)
 * @param seen - 순환 참조 복제 캐시 (내부 재귀용)
 * @param depth - 현재 재귀 깊이 (내부 재귀용)
 * @returns 깊게 복제된 값, `onThrow === "abort"`에서 계약 위반 시 `undefined`
 * @throws 없음
 */
export const MAX_SAFE_CLONE_ARRAY_LENGTH = 10_000;

/**
 * 희소 배열·대용량 배열을 `Object.keys` 기반으로 안전하게 복제하는 SSOT 헬퍼.
 * - `new Array(1e8)` 같은 비정상 희소 배열에서 O(length) 정지/OOM을 방지한다.
 * - `length <= MAX_SAFE_CLONE_ARRAY_LENGTH`인 정상 희소 배열은 길이와 인덱스를 보존한다.
 *
 * @param source - 복제할 원본 배열
 * @param cloneElement - 각 존재하는 요소(원본 값, 인덱스)를 복제하는 콜백
 * @param onAbort - 콜백이 중단을 요청할 때의 반환 값
 * @param seen - 순환 참조 방지용 WeakMap
 * @returns 복제된 배열 또는 중단 시 `undefined`
 */
export const safeCloneArray = (
  source: readonly unknown[],
  cloneElement: (elem: unknown, index: number, target: unknown[]) => { ok: boolean; value?: unknown },
  seen?: WeakMap<object, unknown>,
  onThrow: "abort" | "skip" = "skip",
  preserveSparseIndices = false,
): unknown[] | undefined => {
  let sourceLength: number;
  try {
    sourceLength = source.length;
  } catch {
    return onThrow === "abort" ? undefined : [];
  }
  const hasValidLength =
    typeof sourceLength === "number" &&
    Number.isFinite(sourceLength) &&
    Number.isInteger(sourceLength) &&
    sourceLength >= 0;
  const preserveLength =
    preserveSparseIndices &&
    hasValidLength &&
    sourceLength <= MAX_SAFE_CLONE_ARRAY_LENGTH;
  const maxIndexExclusive = preserveLength
    ? MAX_SAFE_CLONE_ARRAY_LENGTH
    : Number.MAX_SAFE_INTEGER;
  const validIndices = tryCollectSparseOwnIndices(source, maxIndexExclusive);
  if (validIndices === undefined) {
    return onThrow === "abort" ? undefined : [];
  }
  const out: unknown[] = preserveLength ? new Array<unknown>(sourceLength) : [];
  if (seen) seen.set(source, out);
  for (let i = 0; i < validIndices.length; i += 1) {
    const idx = validIndices[i]!;
    let elem: unknown;
    try {
      elem = source[idx];
    } catch {
      if (onThrow === "abort") return undefined;
      continue;
    }
    const targetIdx = preserveLength ? idx : out.length;
    const res = cloneElement(elem, targetIdx, out);
    if (!res.ok) return undefined;
    if (preserveLength) {
      out[idx] = res.value;
    } else {
      out.push(res.value);
    }
  }
  return out;
};

export const safeDeepClonePlainValue = (
  value: unknown,
  onThrow: "abort" | "skip" = "skip",
  seen: WeakMap<object, unknown> = new WeakMap(),
  depth = 0,
): unknown => {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (depth > MAX_RECURSION_DEPTH) {
    return onThrow === "abort" ? undefined : safeIsArray(value) ? [] : {};
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  if (safeIsArray(value)) {
    return safeCloneArray(
      value,
      (elem) => {
        const cloned = safeDeepClonePlainValue(elem, onThrow, seen, depth + 1);
        if (cloned === undefined && elem !== undefined && onThrow === "abort") {
          return { ok: false };
        }
        return { ok: true, value: cloned };
      },
      seen,
      onThrow,
      true,
    );
  }
  if (!isPlainObjectRecord(value)) return undefined;
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  let keys: string[];
  try {
    keys = Object.keys(value);
  } catch {
    return onThrow === "abort" ? undefined : out;
  }
  for (const key of keys) {
    if (typeof key !== "string" || PROTOTYPE_POLLUTION_KEYS.has(key)) continue;
    let propVal: unknown;
    try {
      propVal = value[key];
    } catch {
      if (onThrow === "abort") return undefined;
      continue;
    }
    const cloned = safeDeepClonePlainValue(propVal, onThrow, seen, depth + 1);
    if (cloned === undefined && propVal !== undefined && onThrow === "abort") {
      return undefined;
    }
    out[key] = cloned;
  }
  return out;
};

/**
 * plain object의 enumerable own 프로퍼티를 getter 예외 없이 얕게 복제한다.
 *
 * - plain object가 아니면 `undefined`를 반환한다.
 * - 프로토타입 오염 키(`__proto__`, `constructor`, `prototype`)는 건너뛴다.
 * - 특정 키 getter가 예외를 던지면 `onThrow === "abort"`일 때 `undefined`를 반환하고,
 *   `onThrow === "skip"`일 때는 해당 키만 건너뛴 사본을 반환한다.
 *
 * @param raw - 복제 대상 레코드
 * @param onThrow - getter 예외 처리 정책 (`"abort"` | `"skip"`, 기본 `"abort"`)
 * @returns 얕게 복제된 record, 또는 계약 위반/비-plain 시 `undefined`
 * @throws 없음
 */
export function safeShallowClonePlainRecord(
  raw: unknown,
  onThrow: "abort" | "skip" = "abort",
): Record<string, unknown> | undefined {
  if (!isPlainObjectRecord(raw)) return undefined;
  const out: Record<string, unknown> = {};
  let keys: string[];
  try {
    keys = Object.keys(raw);
  } catch {
    return undefined;
  }
  for (const k of keys) {
    if (PROTOTYPE_POLLUTION_KEYS.has(k)) continue;
    try {
      out[k] = raw[k];
    } catch {
      if (onThrow === "abort") return undefined;
    }
  }
  return out;
}

/**
 * CMYK 바이트 채널(0–255)을 유한 범위로 클램핑한다.
 * 비유한(`NaN`/`±Infinity`)·비숫자 입력은 fail-safe로 `0`을 반환한다.
 *
 * @param value - 클램핑할 채널 값
 * @returns `[0, 255]`로 클램핑된 값, 비유한 입력은 `0`
 * @throws 없음
 * @example
 * ```ts
 * clampCmykByte(300); // 255
 * clampCmykByte(-5); // 0
 * clampCmykByte(Number.NaN); // 0
 * ```
 */
export const clampCmykByte = (value: number): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  const clamped = Math.max(0, Math.min(255, value));
  return clamped === 0 ? 0 : clamped;
};

/**
 * 값이 유효한 CMYK 바이트 채널(유한 0–255 숫자)인지 판별한다.
 *
 * @param value - 검사할 값
 * @returns 유효한 바이트 채널이면 `true`
 * @throws 없음
 */
export const isValidCmykByte = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 255;

/**
 * 값이 유효한 CMYK(`{ c, m, y, k }` 모두 0–255)인지 판별한다.
 *
 * @param cmyk - 검사할 값
 * @returns 유효한 CMYK면 `true`
 * @throws 없음
 */
export const hasValidCmyk = (
  cmyk: unknown,
): cmyk is { c: number; m: number; y: number; k: number } =>
  isPlainObjectRecord(cmyk) &&
  isValidCmykByte((cmyk as { c?: unknown }).c) &&
  isValidCmykByte((cmyk as { m?: unknown }).m) &&
  isValidCmykByte((cmyk as { y?: unknown }).y) &&
  isValidCmykByte((cmyk as { k?: unknown }).k);

/**
 * 값이 `[min, max]` 범위의 유한 숫자인지 판별한다.
 *
 * @param value - 검사할 값
 * @param min - 하한(포함)
 * @param max - 상한(포함)
 * @returns 범위 내 유한 숫자면 `true`
 * @throws 없음
 */
export const isFiniteInRange = (
  value: unknown,
  min: number,
  max: number,
): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;

/**
 * 값이 유효한 CIE L*a*b*(`l` 0–100, `a`/`b` -128–127)인지 판별한다.
 *
 * @param lab - 검사할 값
 * @returns 유효한 Lab이면 `true`
 * @throws 없음
 */
export const hasValidLab = (lab: unknown): lab is { l: number; a: number; b: number } =>
  isPlainObjectRecord(lab) &&
  isFiniteInRange((lab as { l?: unknown }).l, 0, 100) &&
  isFiniteInRange((lab as { a?: unknown }).a, -128, 127) &&
  isFiniteInRange((lab as { b?: unknown }).b, -128, 127);

/**
 * `structuredClone` 우선, 실패 시 안전 깊은 복제 폴백을 수행하는 단일 SSOT.
 *
 * - 성공: `structuredClone` 결과를 그대로 반환한다.
 * - 실패(순환/`BigInt`/함수/revoked Proxy 등): `fallbackMode === "plain"`(기본)이면
 *   `safeDeepClonePlainValue(value, "skip")` 결과를, `"undefined"`이면 `undefined`를 반환한다.
 *
 * @param value - 복제할 값
 * @param fallbackMode - `structuredClone` 실패 시 폴백 모드 (`"plain"` | `"undefined"`)
 * @returns 복제된 값 또는 폴백 결과/`undefined`
 * @throws 없음
 * @example
 * ```ts
 * safeStructuredClone({ a: 1 }); // { a: 1 } (참조 분리)
 * safeStructuredClone(bigIntValue); // BigInt 포함 시 plain 깊은 복제 폴백
 * safeStructuredClone(bigIntValue, "undefined"); // undefined
 * ```
 */
export const safeStructuredClone = <T>(
  value: T,
  fallbackMode: "plain" | "undefined" = "plain",
): T | undefined => {
  try {
    return structuredClone(value);
  } catch {
    return fallbackMode === "undefined"
      ? undefined
      : (safeDeepClonePlainValue(value, "skip") as T | undefined);
  }
};

/**
 * plain object에서 허용 키(whitelist)만 얕게 골라 새 객체를 만든다.
 * 프로토타입 오염 키를 차단하고, throwing getter는 해당 키만 건너뛴다.
 *
 * @param raw - 원본 값 (plain object가 아니면 `undefined`)
 * @param allowed - 허용할 프로퍼티 키 집합
 * @returns 허용 키만 담긴 새 record, 또는 plain object가 아니면 `undefined`
 * @throws 없음
 * @example
 * ```ts
 * safePickPlainObject({ a: 1, b: 2, __proto__: {} }, new Set(["a"])); // { a: 1 }
 * safePickPlainObject(null, new Set(["a"])); // undefined
 * ```
 */
export const safePickPlainObject = (
  raw: unknown,
  allowed: ReadonlySet<string>,
): Record<string, unknown> | undefined => {
  if (!isPlainObjectRecord(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  let keys: string[];
  try {
    keys = Object.keys(src);
  } catch {
    return undefined;
  }
  for (const key of keys) {
    if (PROTOTYPE_POLLUTION_KEYS.has(key)) continue;
    if (!allowed.has(key)) continue;
    let value: unknown;
    try {
      value = src[key];
    } catch {
      continue;
    }
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}
