import { describe, expect, it } from "vitest";
import {
  computeArrowheadGeometry,
  computeDoubleLineMetrics,
  computeLineDashArray,
  computeTrimmedLineSegmentMm,
  constrainLineEndpointByAngle,
  endpointsToLineFrameRect,
  lineFrameRectToEndpoints,
  normalizeLineStyle,
  resolveLineStyle,
} from "./line-geometry";
import {
  DEFAULT_LINE_ARROWHEAD,
  DEFAULT_LINE_ARROW_SCALE,
  DEFAULT_LINE_CAP,
  DEFAULT_LINE_STROKE_COLOR,
  DEFAULT_LINE_STROKE_STYLE,
  DEFAULT_LINE_STROKE_WIDTH_MM,
  LINE_MIN_FRAME_HEIGHT_MM,
  LINE_MIN_LENGTH_MM,
} from "../constants";

describe("line-geometry", () => {
  describe("resolveLineStyle & normalizeLineStyle", () => {
    it("resolves undefined to defaults", () => {
      expect(resolveLineStyle(undefined)).toEqual({
        strokeWidth: DEFAULT_LINE_STROKE_WIDTH_MM,
        strokeColor: DEFAULT_LINE_STROKE_COLOR,
        strokeStyle: DEFAULT_LINE_STROKE_STYLE,
        lineCap: DEFAULT_LINE_CAP,
        startArrow: DEFAULT_LINE_ARROWHEAD,
        endArrow: DEFAULT_LINE_ARROWHEAD,
        arrowScale: DEFAULT_LINE_ARROW_SCALE,
      });
    });

    it("omits default fields and returns undefined when all fields match defaults", () => {
      expect(normalizeLineStyle(undefined)).toBeUndefined();
      expect(
        normalizeLineStyle({
          strokeWidth: DEFAULT_LINE_STROKE_WIDTH_MM,
          strokeColor: DEFAULT_LINE_STROKE_COLOR,
          strokeStyle: "solid",
          lineCap: "butt",
          startArrow: "none",
          endArrow: "none",
          arrowScale: 1,
        }),
      ).toBeUndefined();
    });

    it("clamps strokeWidth and arrowScale and preserves non-default values", () => {
      const normalized = normalizeLineStyle({
        strokeWidth: 0.001,
        strokeColor: "red",
        strokeStyle: "dash-dot",
        lineCap: "round",
        startArrow: "circle",
        endArrow: "triangle",
        arrowScale: 10,
      });
      expect(normalized).toEqual({
        strokeWidth: 0.05,
        strokeColor: "red",
        strokeStyle: "dash-dot",
        lineCap: "round",
        startArrow: "circle",
        endArrow: "triangle",
        arrowScale: 3,
      });
    });
  });

  describe("endpointsToLineFrameRect & lineFrameRectToEndpoints", () => {
    it("round-trips horizontal, vertical, and diagonal lines accurately", () => {
      const cases = [
        { s: { x: 10, y: 20 }, e: { x: 60, y: 20 }, rot: 0 },
        { s: { x: 60, y: 20 }, e: { x: 10, y: 20 }, rot: -180 },
        { s: { x: 30, y: 10 }, e: { x: 30, y: 50 }, rot: 90 },
        { s: { x: 30, y: 50 }, e: { x: 30, y: 10 }, rot: -90 },
        { s: { x: 10, y: 10 }, e: { x: 40, y: 40 }, rot: 45 },
        { s: { x: 10, y: 50 }, e: { x: 50, y: 20 }, rot: -36.87 },
      ];

      for (const c of cases) {
        const rect = endpointsToLineFrameRect(c.s, c.e, 0.5);
        expect(rect.rotation).toBeCloseTo(c.rot, 2);
        expect(rect.height).toBe(0.5);
        const restored = lineFrameRectToEndpoints(rect, rect.rotation);
        expect(restored.start.x).toBeCloseTo(c.s.x, 1);
        expect(restored.start.y).toBeCloseTo(c.s.y, 1);
        expect(restored.end.x).toBeCloseTo(c.e.x, 1);
        expect(restored.end.y).toBeCloseTo(c.e.y, 1);
      }
    });

    it("enforces minimum line length and minimum frame height", () => {
      const rect = endpointsToLineFrameRect({ x: 5, y: 5 }, { x: 5.01, y: 5.01 }, 0.05);
      expect(rect.width).toBe(LINE_MIN_LENGTH_MM);
      expect(rect.height).toBe(LINE_MIN_FRAME_HEIGHT_MM);
    });
  });

  describe("constrainLineEndpointByAngle (Shift 45° snap)", () => {
    const anchor = { x: 20, y: 30 };

    it("snaps near-horizontal to exact horizontal (y === anchor.y)", () => {
      const res = constrainLineEndpointByAngle(anchor, { x: 70, y: 33 });
      expect(res.axisKind).toBe("horizontal");
      expect(res.snappedAngleDeg).toBe(0);
      expect(res.point.x).toBe(70);
      expect(res.point.y).toBe(anchor.y);
    });

    it("snaps near-vertical to exact vertical (x === anchor.x)", () => {
      const res = constrainLineEndpointByAngle(anchor, { x: 24, y: 80 });
      expect(res.axisKind).toBe("vertical");
      expect(res.snappedAngleDeg).toBe(90);
      expect(res.point.x).toBe(anchor.x);
      expect(res.point.y).toBe(80);
    });

    it("snaps near-45° to exact 45° diagonal (|dx| === |dy|)", () => {
      const res = constrainLineEndpointByAngle(anchor, { x: 52, y: 58 });
      expect(res.axisKind).toBe("diagonal");
      expect(res.snappedAngleDeg).toBe(45);
      expect(res.point.x - anchor.x).toBeCloseTo(res.point.y - anchor.y, 6);
    });

    it("snaps negative angles (-90°, -135°, -180°)", () => {
      const up = constrainLineEndpointByAngle(anchor, { x: 21, y: 5 });
      expect(up.axisKind).toBe("vertical");
      expect(up.snappedAngleDeg).toBe(-90);
      expect(up.point.x).toBe(anchor.x);

      const left = constrainLineEndpointByAngle(anchor, { x: 2, y: 31 });
      expect(left.axisKind).toBe("horizontal");
      expect(Math.abs(left.snappedAngleDeg)).toBe(180);
      expect(left.point.y).toBe(anchor.y);
    });
  });

  describe("dash arrays & double line metrics", () => {
    it("computes expected dash patterns", () => {
      expect(computeLineDashArray("solid", 1)).toEqual([]);
      expect(computeLineDashArray("double", 1)).toEqual([]);
      expect(computeLineDashArray("dashed", 1)).toEqual([3, 1.5]);
      expect(computeLineDashArray("dotted", 1, "butt")).toEqual([1, 1]);
      expect(computeLineDashArray("dotted", 1, "round")).toEqual([0.01, 2]);
      expect(computeLineDashArray("dash-dot", 1)).toEqual([4, 1.5, 1, 1.5]);
    });

    it("computes double line bandWidth and offset", () => {
      expect(computeDoubleLineMetrics(3)).toEqual({ bandWidth: 1, offset: 1 });
    });
  });

  describe("computeArrowheadGeometry & computeTrimmedLineSegmentMm", () => {
    it("returns null for none", () => {
      expect(computeArrowheadGeometry("none", 0.5, 1, 50, 0.25, 1)).toBeNull();
    });

    it("computes symmetric geometry for start (-1) and end (+1) across all 7 active arrowheads", () => {
      const types = [
        "triangle",
        "triangle-open",
        "stealth",
        "circle",
        "circle-open",
        "diamond",
        "bar",
      ] as const;

      for (const kind of types) {
        const end = computeArrowheadGeometry(kind, 0.5, 1, 100, 0.25, 1);
        const start = computeArrowheadGeometry(kind, 0.5, 1, 0, 0.25, -1);
        expect(end).not.toBeNull();
        expect(start).not.toBeNull();
        expect(end!.trimMm).toBeCloseTo(start!.trimMm, 6);
        expect(end!.trimMm).toBeGreaterThan(0);

        if (end!.kind === "polygon" || end!.kind === "polyline") {
          expect(start!.kind).toBe(end!.kind);
          if (start!.kind === "polygon" || start!.kind === "polyline") {
            expect(start!.points.length).toBe(end!.points.length);
            for (let i = 0; i < end!.points.length; i++) {
              expect(100 - end!.points[i].x).toBeCloseTo(start!.points[i].x, 6);
              expect(end!.points[i].y).toBeCloseTo(start!.points[i].y, 6);
            }
          }
        } else if (end!.kind === "circle" && start!.kind === "circle") {
          expect(100 - end!.cx).toBeCloseTo(start!.cx, 6);
          expect(end!.r).toBeCloseTo(start!.r, 6);
        }
      }
    });

    it("trims line segment or returns null when line is shorter than arrowheads", () => {
      expect(computeTrimmedLineSegmentMm(50, 2, 3)).toEqual({ x1: 2, x2: 47 });
      expect(computeTrimmedLineSegmentMm(4, 2, 2)).toBeNull();
      expect(computeTrimmedLineSegmentMm(3, 2, 2)).toBeNull();
    });
  });

  it("P50 matrix E-05 (L-14): clamps strokeTint and preserves strokeOverprint in resolveLineStyle", () => {
    expect(
      resolveLineStyle({ strokeColor: "SpotA", strokeTint: 150, strokeOverprint: true }),
    ).toMatchObject({ strokeColor: "SpotA", strokeTint: 100, strokeOverprint: true });
    expect(
      resolveLineStyle({ strokeColor: "SpotA", strokeTint: -10, strokeOverprint: false }),
    ).toMatchObject({ strokeColor: "SpotA", strokeTint: 0, strokeOverprint: false });
    expect(
      resolveLineStyle({ strokeColor: "SpotA", strokeTint: 45 }),
    ).toMatchObject({ strokeColor: "SpotA", strokeTint: 45 });
    expect(
      resolveLineStyle({ strokeColor: "SpotA", strokeTint: Number.NaN }).strokeTint,
    ).toBe(0);
    expect(
      resolveLineStyle({ strokeColor: "SpotA", strokeTint: Number.POSITIVE_INFINITY }).strokeTint,
    ).toBe(0);
    expect(
      normalizeLineStyle({ strokeColor: "SpotA", strokeTint: Number.NaN }),
    ).toEqual({ strokeColor: "SpotA", strokeTint: 0 });
    expect(
      normalizeLineStyle({ strokeColor: "SpotA", strokeTint: 100 }),
    ).toEqual({ strokeColor: "SpotA" });
  });
});
