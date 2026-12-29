import { describe, expect, it } from "vitest";
import {
  resolveTextOutlineOverprint,
  resolveTextOutlineOverprintActive,
  resolveTextRunPaint,
  resolveTextRunPaintColor,
} from "./text-color-inheritance";

describe("text run paint inheritance", () => {
  it("resolves inline, paragraph and inherited paint in priority order", () => {
    const inherit = { color: "Inherited", colorTint: 30 };
    const style = { color: "Paragraph", colorTint: 50 };
    expect(resolveTextRunPaintColor({ color: "Inline", colorTint: 120 }, style, inherit, "color"))
      .toEqual({ name: "Inline", tint: 100 });
    expect(resolveTextRunPaintColor({ colorTint: NaN }, style, inherit, "color"))
      .toEqual({ name: "Paragraph", tint: 0 });
    expect(resolveTextRunPaintColor(undefined, {}, inherit, "color"))
      .toEqual({ name: "Inherited", tint: 30 });
  });

  it("inherits fill tint and overprint only for an implicit outline color", () => {
    const fill = { outline: 1, color: "Fill", colorTint: 25, colorOverprint: true };
    expect(resolveTextRunPaintColor(undefined, fill, {}, "outline")).toEqual({ name: "Fill", tint: 25 });
    expect(resolveTextRunPaintColor({ outlineColor: "Outline" }, fill, {}, "outline"))
      .toEqual({ name: "Outline", tint: 100 });
    expect(resolveTextRunPaintColor({ outlineColorTint: 15 }, fill, {}, "outline"))
      .toEqual({ name: "Fill", tint: 15 });
    expect(resolveTextRunPaintColor({ outlineColorTint: NaN, colorTint: NaN }, fill, {}, "outline"))
      .toEqual({ name: "Fill", tint: 0 });
    expect(resolveTextRunPaintColor({ outlineColor: "Outline", outlineColorTint: 40 }, {}, { color: "Fill", outlineColor: "FrameOutline" }, "outline"))
      .toEqual({ name: "Outline", tint: 40 });
    expect(resolveTextRunPaintColor({}, {}, { color: "FrameFill" }, "outline", { color: "RootFill" }))
      .toEqual({ name: "FrameFill", tint: 100 });
    expect(resolveTextOutlineOverprint({}, {}, { color: "FrameFill", colorOverprint: true }))
      .toBe(true);
    expect(resolveTextOutlineOverprint({}, {}, { color: "FrameFill" }, { colorOverprint: true }))
      .toBeUndefined();
    expect(resolveTextOutlineOverprintActive(fill, undefined)).toBe(true);
    expect(resolveTextOutlineOverprintActive(fill, { outlineColor: "Outline" })).toBe(false);
    expect(resolveTextOutlineOverprintActive(fill, { outlineColorOverprint: false })).toBe(false);
    expect(resolveTextOutlineOverprintActive(fill, { outline: 0 })).toBe(false);
  });

  it("drops lower-layer tint and overprint when a higher layer replaces the color", () => {
    expect(
      resolveTextRunPaint(undefined, { color: "SpotB" }, { color: "SpotA", colorTint: 40, colorOverprint: true }, "color"),
    ).toEqual({ name: "SpotB", tint: 100, overprint: undefined });
    expect(
      resolveTextRunPaint({ colorTint: 60 }, {}, { color: "SpotA", colorTint: 40, colorOverprint: true }, "color"),
    ).toEqual({ name: "SpotA", tint: 60, overprint: true });
  });

  it("drops lower-layer outline tint/overprint when a higher layer replaces outlineColor", () => {
    expect(
      resolveTextRunPaint(
        { outlineColor: "OutlineTop" },
        {},
        { color: "Fill", outlineColor: "OutlineLow", outlineColorTint: 30, outlineColorOverprint: true },
        "outline",
      ),
    ).toEqual({ name: "OutlineTop", tint: 100, overprint: undefined });
    expect(
      resolveTextRunPaint(
        { outlineColorTint: 55, outlineColorOverprint: false },
        { outlineColor: "OutlineTop" },
        { color: "Fill", outlineColor: "OutlineLow", outlineColorTint: 30, outlineColorOverprint: true },
        "outline",
      ),
    ).toEqual({ name: "OutlineTop", tint: 55, overprint: false });
  });
});
