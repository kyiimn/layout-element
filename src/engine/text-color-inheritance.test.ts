import { describe, expect, it } from "vitest";
import {
  mergeCoupledTextColorLayer,
  resolveTextDecorationPaint,
  resolveTextOutlineOverprint,
  resolveTextOutlineOverprintActive,
  resolveTextRunPaint,
  resolveTextRunPaintColor,
} from "./text-color-inheritance";
import { resolveFootnoteEffectiveStylesFromBase, resolveNamedStyle } from "./style-resolver";
import { resolveLineStyle } from "./line-geometry";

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
    expect(
      resolveTextOutlineOverprintActive({ outline: 0.05 }, undefined, {
        color: "SpotA",
        colorOverprint: true,
      }),
    ).toBe(true);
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

  it("resolves explicit decoration paint without lower-layer tint/overprint leaks", () => {
    expect(
      resolveTextDecorationPaint(
        undefined,
        { underlineColor: "DecorTop" },
        { underline: true, underlineColor: "DecorLow", underlineColorTint: 40, underlineColorOverprint: true },
        "underline",
      ),
    ).toEqual({ name: "DecorTop", tint: 100, overprint: undefined });
    expect(
      resolveTextDecorationPaint(
        { underlineColor: "DecorInline" },
        { underlineColor: "DecorTop", underlineColorTint: 60, underlineColorOverprint: true },
        { underline: true, underlineColor: "DecorLow", underlineColorTint: 40, underlineColorOverprint: true },
        "underline",
      ),
    ).toEqual({ name: "DecorInline", tint: 100, overprint: undefined });
    expect(
      resolveTextDecorationPaint(
        undefined,
        { breaklineColor: "BreakTop" },
        { breaklineColor: "BreakLow", breaklineColorTint: 30, breaklineColorOverprint: true },
        "breakline",
      ),
    ).toEqual({ name: "BreakTop", tint: 100, overprint: undefined });
  });

  it("binds implicit decoration tint/overprint to the fill-color layer boundary", () => {
    expect(
      resolveTextDecorationPaint(
        undefined,
        { color: "FillTop" },
        { underlineColorTint: 40, underlineColorOverprint: true },
        "underline",
      ),
    ).toEqual({ name: "FillTop", tint: 100, overprint: undefined });
    expect(
      resolveTextDecorationPaint(
        undefined,
        { color: "FillTop", underlineColorTint: 70, underlineColorOverprint: false },
        { underlineColorTint: 40, underlineColorOverprint: true },
        "underline",
      ),
    ).toEqual({ name: "FillTop", tint: 70, overprint: false });
  });

  it("P49 matrix C: mergeCoupledTextColorLayer deletes lower tint/overprint on color override and preserves when color omitted", () => {
    const overridden = mergeCoupledTextColorLayer(
      { color: "SpotA", colorTint: 40, colorOverprint: true, fontSize: 10 },
      { color: "SpotB" },
    );
    expect(overridden).toEqual({ color: "SpotB", fontSize: 10 });
    expect("colorTint" in overridden).toBe(false);
    expect("colorOverprint" in overridden).toBe(false);

    const tintOnly = mergeCoupledTextColorLayer(
      { color: "SpotA", colorTint: 40, colorOverprint: true },
      { colorTint: 70 },
    );
    expect(tintOnly).toEqual({ color: "SpotA", colorTint: 70, colorOverprint: true });

    const fnStyles = resolveFootnoteEffectiveStylesFromBase(
      { color: "SpotA", colorTint: 40, colorOverprint: true, fontSize: 9 } as never,
      {} as never,
      "ChildFn",
      [
        { name: "BaseFn", type: "paragraph", textStyle: { fontWeight: 700, color: "SpotA", colorTint: 30 } },
        { name: "ChildFn", type: "paragraph", basedOn: "BaseFn", textStyle: { color: "SpotB" } },
        { name: "CharOnly", type: "character", textStyle: { color: "Wrong" } },
      ],
    );
    expect(fnStyles.textStyle.color).toBe("SpotB");
    expect("colorTint" in fnStyles.textStyle).toBe(false);
    expect("colorOverprint" in fnStyles.textStyle).toBe(false);
    expect(fnStyles.textStyle.fontWeight).toBe(700);
    expect(resolveNamedStyle("CharOnly", [{ name: "CharOnly", type: "character", textStyle: { color: "Wrong" } }], "paragraph")).toBeNull();

    expect(
      resolveLineStyle({ strokeColor: "SpotA", strokeTint: 120, strokeOverprint: true }),
    ).toMatchObject({ strokeColor: "SpotA", strokeTint: 100, strokeOverprint: true });
  });
});

describe("P50 matrix C: implicit secondary channel tint/overprint reset", () => {
  it("C-03: clears implicit secondary tint/overprint when override.color changes and base lacks explicit secondary color", () => {
    const implicit = mergeCoupledTextColorLayer(
      { color: "SpotA", outlineColorTint: 40, outlineColorOverprint: true, underlineColorTint: 30 },
      { color: "SpotB" },
    );
    expect(implicit).toEqual({ color: "SpotB" });
    expect("outlineColorTint" in implicit).toBe(false);
    expect("outlineColorOverprint" in implicit).toBe(false);
    expect("underlineColorTint" in implicit).toBe(false);

    const explicit = mergeCoupledTextColorLayer(
      { color: "SpotA", outlineColor: "SpotC", outlineColorTint: 40, outlineColorOverprint: true },
      { color: "SpotB" },
    );
    expect(explicit).toEqual({
      color: "SpotB",
      outlineColor: "SpotC",
      outlineColorTint: 40,
      outlineColorOverprint: true,
    });

    const overrideSec = mergeCoupledTextColorLayer(
      { color: "SpotA", outlineColorTint: 40 },
      { color: "SpotB", outlineColorTint: 70 },
    );
    expect(overrideSec).toEqual({ color: "SpotB", outlineColorTint: 70 });
  });
});
