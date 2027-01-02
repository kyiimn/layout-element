import { describe, expect, it } from "vitest";
import {
  OVERFLOW_EPSILON_MM,
  iterColumnLines,
  iterLineParts,
  type ColumnLayoutEngineLike,
} from "../paragraph-column-iterator";
import type { TextLineData } from "@/types";

const makeLine = (
  lineHeight: number,
  parts: TextLineData["parts"] = [],
  opts?: { spaceBefore?: number; spaceAfter?: number },
): TextLineData =>
  ({
    lineHeight,
    parts,
    spaceBefore: opts?.spaceBefore,
    spaceAfter: opts?.spaceAfter,
  }) as TextLineData;

const makeEngine = (
  columnContents: TextLineData[][],
  columnWidths: number[],
  gaps: number[],
  effHeights: number[],
  alignOffsetMm = 0,
  lineExtraGapMm = 0,
): ColumnLayoutEngineLike => ({
  columnContents,
  columnWidths,
  gaps,
  fontSize: 4,
  baseLineHeight: 10,
  _effectiveColumnHeightMm: (colIdx) => effHeights[colIdx] ?? 100,
  _bodyColumnHeightMm: (colIdx) => effHeights[colIdx] ?? 100,
  _computeColumnVerticalLayoutMm: () => ({ alignOffsetMm, lineExtraGapMm }),
});

describe("paragraph-column-iterator (NG-09)", () => {
  it("accumulates column X offsets across 3 columns and applies alignOffsetMm + lineExtraGapMm", () => {
    const engine = makeEngine(
      [[makeLine(10)], [makeLine(10), makeLine(10)], [makeLine(10)]],
      [40, 50, 60],
      [5, 8],
      [100, 100, 100],
      3,
      2,
    );
    const steps = [...iterColumnLines(engine, 10, 20, 4)];
    expect(steps.map((s) => ({ c: s.colIdx, x: s.colLeftMm, y: s.lineTopMm }))).toEqual([
      { c: 0, x: 10, y: 23 },
      { c: 1, x: 55, y: 23 },
      { c: 1, x: 55, y: 35 },
      { c: 2, x: 113, y: 23 },
    ]);
  });

  it("cuts off lines when effHeight is NEGATIVE_INFINITY", () => {
    const engine = makeEngine([[makeLine(10)]], [40], [], [Number.NEGATIVE_INFINITY]);
    expect([...iterColumnLines(engine, 0, 0, 4)]).toEqual([]);
  });

  it("respects OVERFLOW_EPSILON_MM boundary accurately", () => {
    const within = makeEngine(
      [[makeLine(10 + OVERFLOW_EPSILON_MM * 0.5)]],
      [40],
      [],
      [10],
    );
    expect([...iterColumnLines(within, 0, 0, 4)]).toHaveLength(1);

    const overflow = makeEngine(
      [[makeLine(10 + OVERFLOW_EPSILON_MM * 2)]],
      [40],
      [],
      [10],
    );
    expect([...iterColumnLines(overflow, 0, 0, 4)]).toHaveLength(0);
  });

  it("accumulates cursor across empty parts in iterLineParts", () => {
    const line = makeLine(10, [
      { left: 2, width: 5, content: [] } as never,
      { left: 3, width: 7, content: ["A"] } as never,
      { left: 1, width: 4, content: [] } as never,
      { left: 2, width: 6, content: ["B"] } as never,
    ]);
    const steps = [...iterLineParts(line)];
    expect(steps.map((s) => ({ i: s.partIndex, x: s.partLeftMm, c: s.part.content }))).toEqual([
      { i: 0, x: 2, c: [] },
      { i: 1, x: 10, c: ["A"] },
      { i: 2, x: 18, c: [] },
      { i: 3, x: 24, c: ["B"] },
    ]);
  });
});
