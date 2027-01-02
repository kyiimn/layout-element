/**
 * Tint clamping SSOT for DOM-free layout engine modules.
 *
 * Contract (WU-10-04):
 * - omitted (`undefined`/`null`) → 100
 * - explicit non-finite (`NaN`, `±Infinity`) → 0 (fail-safe print result)
 * - finite values → clamped to `[0, 100]`
 *
 * @file src/engine/tint.ts
 */

/**
 * Clamps a tint percentage using the shared non-finite policy.
 *
 * @param tint - Raw tint input (`undefined`/`null` means omitted).
 * @returns Clamped tint in `[0, 100]`.
 * @throws This function does not throw.
 */
export const clampTintPercent = (tint: number | undefined | null): number => {
  if (tint === undefined || tint === null) return 100;
  if (!Number.isFinite(tint)) return 0;
  const clamped = Math.max(0, Math.min(100, tint));
  return clamped === 0 ? 0 : clamped;
};

/**
 * 유한 숫자를 [0, 100]으로 클램핑하고 -0을 +0으로 정규화한다.
 * 비숫자/NaN/Infinity는 0으로 폴백한다 (색상 변환 채널·Lab L* 전용).
 *
 * @param value - 클램핑할 숫자
 * @returns `[0, 100]` 범위의 정규화된 숫자
 * @throws 없음
 * @example
 * ```ts
 * clampPercentZeroFallback(-0); // 0
 * clampPercentZeroFallback(NaN); // 0
 * ```
 */
export const clampPercentZeroFallback = (value: number): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  const clamped = Math.max(0, Math.min(100, value));
  return clamped === 0 ? 0 : clamped;
};

/**
 * Clamps a unit tint (`0..1`) using the shared non-finite policy.
 *
 * @param tint - Raw tint input (`undefined`/`null` means omitted).
 * @returns Clamped unit tint in `[0, 1]`.
 * @throws This function does not throw.
 */
export const clampUnitTint = (tint: number | undefined | null): number => {
  if (tint === undefined || tint === null) return 1;
  if (!Number.isFinite(tint)) return 0;
  const clamped = Math.max(0, Math.min(1, tint));
  return clamped === 0 ? 0 : clamped;
};


/**
 * 선택적(optional) tint 필드를 저장/정규화 계약으로 변환한다.
 * - undefined/null → undefined (생략 = 기본 100%)
 * - 그 외 비숫자 또는 non-finite(NaN, ±Infinity) → 0 (SSOT fail-safe)
 * - 100 또는 >100 클램핑 결과 → undefined (기본값 생략)
 * - [0, 100) → 클램핑된 값 유지
 */
export const normalizeOptionalTint = (value: unknown): number | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number") return 0;
  const clamped = clampTintPercent(value);
  return clamped === 100 ? undefined : clamped;
};

/**
 * 불투명도 단위 값(0–1)을 fail-safe 클램핑한다.
 * 비숫자/`NaN`/`±Infinity`는 `0`으로 폴백하고 `-0`은 `+0`으로 정규화한다.
 *
 * @param opacity - 원본 불투명도 값
 * @returns `[0, 1]` 범위의 유한 숫자
 * @throws 없음
 */
export const clampOpacityUnit = (opacity: number): number => {
  if (typeof opacity !== "number" || !Number.isFinite(opacity)) return 0;
  const clamped = Math.max(0, Math.min(1, opacity));
  return clamped === 0 ? 0 : clamped;
};
