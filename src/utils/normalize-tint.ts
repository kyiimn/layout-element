/**
 * Shared DOM tint normalization helper (0–100, 100/omitted → undefined).
 *
 * @file src/utils/normalize-tint.ts
 */
import { normalizeOptionalTint } from "../engine/tint";

/**
 * Normalizes a local tint override to the DOM omit-when-default contract.
 * Non-finite explicit numbers follow the engine SSOT fail-safe (NaN/±Infinity → 0).
 *
 * @param value - Raw tint input.
 * @returns Clamped tint in `[0, 100)`, or `undefined` for omitted/100/>100.
 * @throws This function does not throw.
 * @example
 * ```ts
 * normalizeTint(150); // undefined (clamps to 100 → omitted)
 * normalizeTint(-10); // 0
 * normalizeTint(45);  // 45
 * normalizeTint(Number.NaN); // 0
 * ```
 */
export const normalizeTint = (value: number | undefined): number | undefined =>
  normalizeOptionalTint(value);
