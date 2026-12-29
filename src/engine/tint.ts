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
  return Math.max(0, Math.min(100, tint));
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
  return Math.max(0, Math.min(1, tint));
};
