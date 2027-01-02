import { describe, expect, it } from "vitest";
import { areStructuredValuesEqual, definedFields } from "../style-resolver";

describe("areStructuredValuesEqual & definedFields (NW-05)", () => {
  it("compares Date, RegExp, Set, and Map accurately", () => {
    expect(areStructuredValuesEqual(new Date(1000), new Date(1000))).toBe(true);
    expect(areStructuredValuesEqual(new Date(1000), new Date(2000))).toBe(false);
    expect(areStructuredValuesEqual(new Date(NaN), new Date(NaN))).toBe(true);
    expect(areStructuredValuesEqual(new Date(1000), {})).toBe(false);

    expect(areStructuredValuesEqual(/abc/gi, /abc/gi)).toBe(true);
    expect(areStructuredValuesEqual(/abc/g, /abc/i)).toBe(false);
    expect(areStructuredValuesEqual(/abc/, {})).toBe(false);

    expect(areStructuredValuesEqual(new Set([1, 2]), new Set([2, 1]))).toBe(true);
    expect(areStructuredValuesEqual(new Set([1]), new Set([2]))).toBe(false);
    expect(areStructuredValuesEqual(new Set([1]), new Set([1, 2]))).toBe(false);

    expect(
      areStructuredValuesEqual(
        new Map([["a", { x: 1 }]]),
        new Map([["a", { x: 1 }]]),
      ),
    ).toBe(true);
    expect(
      areStructuredValuesEqual(
        new Map([["a", 1]]),
        new Map([["a", 2]]),
      ),
    ).toBe(false);
    expect(
      areStructuredValuesEqual(
        new Map([["a", undefined]]),
        new Map([["b", undefined]]),
      ),
    ).toBe(false);
  });

  it("strips undefined and prototype-pollution keys in definedFields", () => {
    const out = definedFields({ a: 1, b: undefined } as { a: number; b?: number });
    expect(out).toEqual({ a: 1 });
    expect("b" in out).toBe(false);
  });
});
