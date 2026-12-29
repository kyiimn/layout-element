import { describe, expect, it } from "vitest";
import type { TextStyle } from "@/types";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { buildFootnotePrintParts } from "./paragraph-print";
import type { FootnoteGlyphArea } from "./footnote-layout";

const makeRegistry = (): ColorRegistryEngineImpl => {
  const registry = ColorRegistryEngineImpl.create();
  registry.init({
    "PANTONE 185 C": {
      kind: "base",
      colorType: "spot",
      colorModel: "cmyk",
      cmyk: { c: 0, m: 255, y: 0, k: 0 },
      spotName: "PANTONE 185 C",
    },
    "PANTONE 300 C": {
      kind: "base",
      colorType: "spot",
      colorModel: "cmyk",
      cmyk: { c: 255, m: 0, y: 0, k: 0 },
      spotName: "PANTONE 300 C",
    },
  });
  return registry;
};

const glyphArea = (overrides: {
  inlineStyle?: TextStyle;
  decoColorName?: string;
  ruleColorName?: string;
}): FootnoteGlyphArea => ({
  isSpanning: true,
  colLeftMm: 0,
  colWidthMm: 50,
  rule: {
    xMm: 0,
    yMm: 0,
    widthMm: 20,
    weightMm: 0.2,
    style: "solid",
    colorName: overrides.ruleColorName ?? "",
  },
  blocks: [
    {
      footnoteId: "fn1",
      isContinuation: false,
      sourceOffsetBase: 0,
      chars: 1,
      yMm: 0,
      heightMm: 5,
      glyphs: [
        {
          char: "A",
          sourceOffset: 0,
          xMm: 0,
          yMm: 0,
          widthMm: 2,
          fontSizeMm: 4,
          lineMaxFontSizeMm: 4,
          ...(overrides.inlineStyle !== undefined ? { inlineStyle: overrides.inlineStyle } : {}),
        },
      ],
      decos: [
        {
          kind: "underline",
          xMm: 0,
          yMm: 4,
          widthMm: 2,
          heightMm: 0.2,
          colorName: overrides.decoColorName ?? "",
        },
      ],
      emptyLines: [],
      newlineSlots: [],
    },
  ],
});

describe("footnote print outline and decoration inheritance (WU-10-01/02)", () => {
  it("inherits footnote paragraph outline color, tint, overprint and thickness", () => {
    const registry = makeRegistry();
    const fnEffText: TextStyle = {
      color: "PANTONE 185 C",
      colorTint: 70,
      outline: 0.75,
      outlineColor: "PANTONE 185 C",
      outlineColorTint: 60,
      outlineColorOverprint: true,
    };
    const parts = buildFootnotePrintParts({
      glyphAreas: [glyphArea({})],
      absLeftMm: 0,
      absTopMm: 0,
      absTransform: undefined,
      colorRegistry: registry,
      fontLoader: { getFontFamily: (name?: string) => name ?? "sans-serif" },
      fnEffText,
      fallbackTextStyle: {},
      fallbackInheritStyle: {},
      frameEffectiveText: {},
      widthRatio: 1,
      spaceRatio: 0.5,
    });
    const char = parts.chars[0]!;
    expect(char.outline).toBeCloseTo(0.75 * 4);
    expect(char.outlineColorSpec).toMatchObject({
      kind: "spot",
      spotName: "PANTONE 185 C",
      tint: 60,
      overprint: true,
    });
  });

  it("allows inline outline:false to disable inherited footnote outline", () => {
    const registry = makeRegistry();
    const parts = buildFootnotePrintParts({
      glyphAreas: [glyphArea({ inlineStyle: { outline: 0 } })],
      absLeftMm: 0,
      absTopMm: 0,
      absTransform: undefined,
      colorRegistry: registry,
      fontLoader: { getFontFamily: (name?: string) => name ?? "sans-serif" },
      fnEffText: { outline: 0.75, outlineColor: "PANTONE 185 C" },
      fallbackTextStyle: {},
      fallbackInheritStyle: {},
      frameEffectiveText: {},
      widthRatio: 1,
      spaceRatio: 0.5,
    });
    expect(parts.chars[0]!.outline).toBe(0);
  });

  it("does not pollute empty decoration/rule colorName with K100; inherits footnote paint", () => {
    const registry = makeRegistry();
    const parts = buildFootnotePrintParts({
      glyphAreas: [glyphArea({})],
      absLeftMm: 0,
      absTopMm: 0,
      absTransform: undefined,
      colorRegistry: registry,
      fontLoader: { getFontFamily: (name?: string) => name ?? "sans-serif" },
      fnEffText: { color: "PANTONE 300 C", colorTint: 80, colorOverprint: true },
      fallbackTextStyle: {},
      fallbackInheritStyle: {},
      frameEffectiveText: {},
      widthRatio: 1,
      spaceRatio: 0.5,
    });
    expect(parts.decorations[0]!.colorSpec).toMatchObject({
      kind: "spot",
      spotName: "PANTONE 300 C",
      tint: 80,
      overprint: true,
    });
    expect(parts.rules[0]!.colorSpec).toMatchObject({
      kind: "spot",
      spotName: "PANTONE 300 C",
      tint: 80,
      overprint: true,
    });
  });
});
