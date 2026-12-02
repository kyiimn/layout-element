import { describe, expect, it } from "vitest";
import { computeBlockListMarkers, formatListNumber } from "./list-numbering";
import {
  areListStylesEqual,
  areParagraphFieldValuesEqual,
  cleanParagraphBlockStyle,
  normalizeParagraphBlocks,
} from "./style-resolver";
import type { ListStyleConfig } from "../types/style/paragraph-style.type";

describe("list-numbering", () => {
  it("formats decimal, bijective alpha, and roman numerals", () => {
    expect(formatListNumber(1, "decimal")).toBe("1");
    expect(formatListNumber(26, "lower-alpha")).toBe("z");
    expect(formatListNumber(27, "lower-alpha")).toBe("aa");
    expect(formatListNumber(28, "upper-alpha")).toBe("AB");
    expect(formatListNumber(4, "lower-roman")).toBe("iv");
    expect(formatListNumber(9, "upper-roman")).toBe("IX");
    expect(formatListNumber(1994, "upper-roman")).toBe("MCMXCIV");
    expect(formatListNumber(4000, "upper-roman")).toBe("4000");
  });

  it("increments sequential numbers and resets on plain or bullet blocks", () => {
    const styles: (ListStyleConfig | undefined)[] = [
      { type: "decimal" },
      { type: "decimal" },
      undefined,
      { type: "decimal" },
      { type: "bullet" },
      { type: "bullet", bulletChar: "▪" },
      { type: "decimal" },
    ];
    const markers = computeBlockListMarkers(styles.length, (i) => styles[i]);
    expect(markers.map((m) => m?.text)).toEqual([
      "1.",
      "2.",
      undefined,
      "1.",
      "•",
      "▪",
      "1.",
    ]);
  });

  it("supports hierarchical multi-level numbering and mixed level types", () => {
    const styles: (ListStyleConfig | undefined)[] = [
      { type: "decimal", level: 0, hierarchical: true },
      { type: "decimal", level: 1, hierarchical: true },
      { type: "decimal", level: 1, hierarchical: true },
      { type: "decimal", level: 2, hierarchical: true },
      { type: "decimal", level: 0, hierarchical: true },
      { type: "lower-alpha", level: 1, hierarchical: true },
      { type: "lower-alpha", level: 1, hierarchical: false, format: "({n})" },
    ];
    const markers = computeBlockListMarkers(styles.length, (i) => styles[i]);
    expect(markers.map((m) => m?.text)).toEqual([
      "1.",
      "1.1.",
      "1.2.",
      "1.2.1.",
      "2.",
      "2.a.",
      "(b)",
    ]);
  });

  it("resets current and deeper counters when startAt is specified", () => {
    const styles: (ListStyleConfig | undefined)[] = [
      { type: "decimal", level: 0, hierarchical: true },
      { type: "decimal", level: 1, hierarchical: true },
      { type: "decimal", level: 0, hierarchical: true, startAt: 5 },
      { type: "decimal", level: 1, hierarchical: true },
    ];
    const markers = computeBlockListMarkers(styles.length, (i) => styles[i]);
    expect(markers.map((m) => m?.text)).toEqual([
      "1.",
      "1.1.",
      "5.",
      "5.1.",
    ]);
  });

  it("normalizes and deep-compares ListStyleConfig cleanly", () => {
    const a: ListStyleConfig = { type: "decimal", level: 1, markerStyle: { color: "black", fontSize: undefined } };
    const b: ListStyleConfig = { type: "decimal", level: 1, markerStyle: { color: "black" } };
    expect(areListStylesEqual(a, b)).toBe(true);
    expect(areParagraphFieldValuesEqual("listStyle", a, b)).toBe(true);
    expect(areListStylesEqual(a, { type: "decimal", level: 2 })).toBe(false);

    expect(cleanParagraphBlockStyle({ paragraphStyle: { listStyle: a } })).toEqual({
      paragraphStyle: { listStyle: { type: "decimal", level: 1, markerStyle: { color: "black" } } },
    });
    expect(cleanParagraphBlockStyle({ paragraphStyle: { listStyle: { type: "decimal", level: -2 } } })).toEqual({
      paragraphStyle: { listStyle: { type: "decimal", level: 0 } },
    });
    expect(cleanParagraphBlockStyle({ paragraphStyle: { listStyle: { type: "decimal", level: 12.9 } } })).toEqual({
      paragraphStyle: { listStyle: { type: "decimal", level: 8 } },
    });
    expect(normalizeParagraphBlocks([{}, {}])).toBeUndefined();
  });
});
