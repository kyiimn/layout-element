/**
 * Shared DOM tint normalization helper (0–100, 100/omitted → undefined).
 *
 * @file src/utils/normalize-tint.ts
 */

/**
 * Normalizes a local tint override to the DOM omit-when-default contract.
 *
 * @param value - Raw tint input.
 * @returns Clamped tint in `[0, 100)`, or `undefined` for non-finite/omitted/100.
 * @throws This function does not throw.
 * @example
 * ```ts
 * normalizeTint(150); // undefined (clamps to 100 → omitted)
 * normalizeTint(-10); // 0
 * normalizeTint(45);  // 45
 * normalizeTint(Number.NaN); // undefined
 * ```
 */
export const normalizeTint = (value: number | undefined): number | undefined => {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const clamped = Math.max(0, Math.min(100, value));
  return clamped === 100 ? undefined : clamped;
};
