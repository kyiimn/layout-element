import { describe, expect, it } from "vitest";
import { normalizeColumnRule } from "./text-frame-engine";

describe("normalizeColumnRule non-finite tint SSOT (WU-11.1-01)", () => {
  it("maps NaN/Infinity tint to 0 (not omitted) and omits 100/undefined", () => {
    expect(normalizeColumnRule({ width: 1, color: "Spot1", tint: Number.NaN })?.tint).toBe(0);
    expect(normalizeColumnRule({ width: 1, color: "Spot1", tint: Number.POSITIVE_INFINITY })?.tint).toBe(0);
    expect(normalizeColumnRule({ width: 1, color: "Spot1", tint: 100 })?.tint).toBeUndefined();
    expect(normalizeColumnRule({ width: 1, color: "Spot1", tint: undefined })?.tint).toBeUndefined();
  });
});
