import { describe, expect, it } from "vitest";
import { mergeAdjacentSameStyle } from "../run-map";

describe("run-map inlineStyleEqual SSOT", () => {
  it("does not merge adjacent runs when only baselineShift differs", () => {
    const merged = mergeAdjacentSameStyle([
      { start: 0, end: 3, style: { fontSize: 10, baselineShift: 0 } },
      { start: 3, end: 6, style: { fontSize: 10, baselineShift: 2 } },
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0]?.style?.baselineShift).toBe(0);
    expect(merged[1]?.style?.baselineShift).toBe(2);
  });

  it("merges adjacent runs when one style is undefined and the other is an empty object", () => {
    const merged = mergeAdjacentSameStyle([
      { start: 0, end: 3, style: undefined },
      { start: 3, end: 6, style: {} },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.start).toBe(0);
    expect(merged[0]?.end).toBe(6);
  });
});
