import { describe, expect, it } from "vitest";
import { clampTintPercent, clampUnitTint, normalizeOptionalTint } from "./tint";
import { firstTint } from "./paragraph-text-utils";

describe("tint SSOT non-finite normalization (WU-11-05/06)", () => {
  it("normalizes optional tint: omitted stays omitted, non-finite -> 0, 100/>100 -> undefined", () => {
    expect(normalizeOptionalTint(undefined)).toBeUndefined();
    expect(normalizeOptionalTint(Number.NaN)).toBe(0);
    expect(normalizeOptionalTint(Number.POSITIVE_INFINITY)).toBe(0);
    expect(normalizeOptionalTint(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(normalizeOptionalTint(-10)).toBe(0);
    expect(normalizeOptionalTint(42.5)).toBe(42.5);
    expect(normalizeOptionalTint(100)).toBeUndefined();
    expect(normalizeOptionalTint(150)).toBeUndefined();
    expect(normalizeOptionalTint("bad")).toBeUndefined();
  });

  it("keeps firstTint clamping consistent with clampTintPercent", () => {
    expect(firstTint([Number.NaN, 50], 100)).toBe(0);
    expect(firstTint([undefined, 50], 100)).toBe(50);
    expect(firstTint([undefined], 100)).toBe(100);
    expect(clampTintPercent(Number.NaN)).toBe(0);
    expect(clampUnitTint(Number.NaN)).toBe(0);
  });
});
