import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TextFrameData, TextStyle } from "@/types";
import type { TextFrameEngine } from "./text-frame-engine";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { PageEngine } from "./page-engine";
import { buildFootnotePrintParts, buildTextFramePrintPostData } from "./paragraph-print";
import type { FootnoteGlyphArea } from "./footnote-layout";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FONT_BASE64 = readFileSync(
  resolve(__dirname, "../../examples/fonts/KMIBMyoungjo.ttf"),
).toString("base64");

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

  it("uses fill spot paint for footnote outline color/spec when outlineColor is omitted (WU-11-03)", () => {
    const registry = makeRegistry();
    const parts = buildFootnotePrintParts({
      glyphAreas: [glyphArea({})],
      absLeftMm: 0,
      absTopMm: 0,
      absTransform: undefined,
      colorRegistry: registry,
      fontLoader: { getFontFamily: (name?: string) => name ?? "sans-serif" },
      fnEffText: { color: "PANTONE 185 C", outline: 0.05 },
      fallbackTextStyle: {},
      fallbackInheritStyle: {},
      frameEffectiveText: {},
      widthRatio: 1,
      spaceRatio: 0.5,
    });
    const char = parts.chars[0]!;
    expect(char.outlineColor).toEqual({ c: 0, m: 255, y: 0, k: 0 });
    expect(char.outlineColorSpec).toMatchObject({
      kind: "spot",
      spotName: "PANTONE 185 C",
    });
  });

  it("keeps an explicit outlineColor spot independent from the footnote fill spot (WU-11-03)", () => {
    const registry = makeRegistry();
    const parts = buildFootnotePrintParts({
      glyphAreas: [glyphArea({})],
      absLeftMm: 0,
      absTopMm: 0,
      absTransform: undefined,
      colorRegistry: registry,
      fontLoader: { getFontFamily: (name?: string) => name ?? "sans-serif" },
      fnEffText: {
        color: "PANTONE 185 C",
        outline: 0.05,
        outlineColor: "PANTONE 300 C",
      },
      fallbackTextStyle: {},
      fallbackInheritStyle: {},
      frameEffectiveText: {},
      widthRatio: 1,
      spaceRatio: 0.5,
    });
    expect(parts.chars[0]!.outlineColorSpec).toMatchObject({
      kind: "spot",
      spotName: "PANTONE 300 C",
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

  it("does not leak lower-layer footnote tint/overprint when fnEffText replaces the color (WU-13-07)", () => {
    const registry = makeRegistry();
    const parts = buildFootnotePrintParts({
      glyphAreas: [glyphArea({})],
      absLeftMm: 0,
      absTopMm: 0,
      absTransform: undefined,
      colorRegistry: registry,
      fontLoader: { getFontFamily: (name?: string) => name ?? "sans-serif" },
      fnEffText: { color: "PANTONE 300 C", outline: 0.05 },
      fallbackTextStyle: {},
      fallbackInheritStyle: { color: "PANTONE 185 C", colorTint: 40, colorOverprint: true },
      frameEffectiveText: {},
      widthRatio: 1,
      spaceRatio: 0.5,
    });
    const char = parts.chars[0]!;
    expect(char.colorSpec).toMatchObject({ kind: "spot", spotName: "PANTONE 300 C", tint: 100 });
    const fillSpec = char.colorSpec?.kind === "spot" ? char.colorSpec : undefined;
    expect(fillSpec?.overprint).toBeUndefined();
    expect(char.outlineColorSpec).toMatchObject({ kind: "spot", spotName: "PANTONE 300 C", tint: 100 });
    const outlineSpec = char.outlineColorSpec?.kind === "spot" ? char.outlineColorSpec : undefined;
    expect(outlineSpec?.overprint).toBeUndefined();
    expect(parts.decorations[0]!.colorSpec).toMatchObject({ kind: "spot", spotName: "PANTONE 300 C", tint: 100 });
    expect(parts.rules[0]!.colorSpec).toMatchObject({ kind: "spot", spotName: "PANTONE 300 C", tint: 100 });
  });

  it("does not leak default footnote fill tint/overprint into an explicit decoration color (WU-13.1-06)", () => {
    const registry = makeRegistry();
    const parts = buildFootnotePrintParts({
      glyphAreas: [glyphArea({ decoColorName: "PANTONE 300 C" })],
      absLeftMm: 0,
      absTopMm: 0,
      absTransform: undefined,
      colorRegistry: registry,
      fontLoader: { getFontFamily: (name?: string) => name ?? "sans-serif" },
      fnEffText: { color: "PANTONE 185 C", colorTint: 40, colorOverprint: true },
      fallbackTextStyle: {},
      fallbackInheritStyle: {},
      frameEffectiveText: {},
      widthRatio: 1,
      spaceRatio: 0.5,
    });
    expect(parts.decorations[0]!.colorSpec).toMatchObject({
      kind: "spot",
      spotName: "PANTONE 300 C",
      tint: 100,
    });
    const decoSpec = parts.decorations[0]!.colorSpec;
    const spotSpec = decoSpec?.kind === "spot" ? decoSpec : undefined;
    expect(spotSpec?.overprint).toBeUndefined();
  });
});

describe("text preview outline paint layer binding (WU-13.1-07)", () => {
  it("does not leak inherited outline tint/overprint through effectiveTextStyle preview helpers", async () => {
    const fontLoader = FontLoaderEngineImpl.create();
    await fontLoader.init([{ family: "sans-serif", base64Data: FONT_BASE64 }]);
    const colorRegistry = makeRegistry();
    const frame = {
      type: "frame" as const,
      id: "f-outline",
      position: "absolute" as const,
      left: 0,
      top: 0,
      width: 80,
      height: 40,
      children: {
        type: "text-frame" as const,
        id: "tf-outline",
        content: "A",
        textStyle: { outline: 0.05, outlineColor: "PANTONE 300 C" },
      },
    };
    const page = PageEngine.create(
      {
        width: 120,
        height: 120,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.25 },
        textStyle: {
          fontFamily: "sans-serif",
          fontSize: 4,
          outline: 0.05,
          outlineColor: "PANTONE 185 C",
          outlineColorTint: 40,
          outlineColorOverprint: true,
        },
        children: [frame],
      },
      fontLoader,
      colorRegistry,
    );
    page.layout([frame]);
    const engine = page.findEngineById("tf-outline") as TextFrameEngine;
    const expectedColor = colorRegistry.getCSSColor("PANTONE 300 C", 100);
    const leakedTintColor = colorRegistry.getCSSColor("PANTONE 300 C", 40);
    const flat = engine.genCharStyleFlat("A", { outline: 0.05 });
    expect(flat.webkitTextStroke).toContain(expectedColor);
    expect(flat.webkitTextStroke).not.toContain(leakedTintColor);
    const outer = engine.genCharStyle("A", { outline: 0.05 });
    expect(outer.webkitTextStroke).toContain(expectedColor);
    expect(outer.webkitTextStroke).not.toContain(leakedTintColor);
  });
});

describe("buildTextFramePrintPostData color layer binding (WU-13-07)", () => {
  it("applies the combined color layer rule to body, marker, and decoration paint", async () => {
    const fontLoader = FontLoaderEngineImpl.create();
    await fontLoader.init([{ family: "sans-serif", base64Data: FONT_BASE64 }]);
    const colorRegistry = makeRegistry();
    const frame = {
      type: "frame" as const,
      id: "f-color",
      position: "absolute" as const,
      left: 0,
      top: 0,
      width: 80,
      height: 40,
      children: {
        type: "text-frame" as const,
        id: "tf-color",
        content: "가",
        textStyle: { color: "PANTONE 300 C", underline: true, underlineColor: "PANTONE 300 C" },
        paragraphs: [{
          paragraphStyle: {
            textAlign: "left" as const,
            listStyle: { type: "decimal" as const, level: 0, hierarchical: true },
          },
        }],
      },
    };
    const page = PageEngine.create(
      {
        width: 120,
        height: 120,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.25 },
        textStyle: {
          fontFamily: "sans-serif",
          fontSize: 4,
          color: "PANTONE 185 C",
          colorTint: 40,
          colorOverprint: true,
          underline: true,
          underlineColorTint: 40,
          underlineColorOverprint: true,
        },
        children: [frame],
      },
      fontLoader,
      colorRegistry,
    );
    page.layout([frame]);
    const engine = page.findEngineById("tf-color") as TextFrameEngine;
    const printData = buildTextFramePrintPostData(
      engine,
      colorRegistry,
      fontLoader,
      { type: "text-frame", id: "tf-color" },
      0,
      0,
      80,
      40,
    );
    const item = printData[0]!;
    expect(item.chars?.length).toBeGreaterThan(0);
    for (const ch of item.chars ?? []) {
      expect(ch.colorSpec).toMatchObject({ kind: "spot", spotName: "PANTONE 300 C", tint: 100 });
      const spec = ch.colorSpec?.kind === "spot" ? ch.colorSpec : undefined;
      expect(spec?.overprint).toBeUndefined();
    }
    expect(item.decorations?.length).toBeGreaterThan(0);
    for (const deco of item.decorations ?? []) {
      expect(deco.colorSpec).toMatchObject({ kind: "spot", spotName: "PANTONE 300 C", tint: 100 });
      const spec = deco.colorSpec?.kind === "spot" ? deco.colorSpec : undefined;
      expect(spec?.overprint).toBeUndefined();
    }
  });
});


describe("columnRules explicit-color paint inheritance (WU-10.1-01)", () => {
  const buildPage = async (columnRule: TextFrameData): Promise<PageEngine> => {
    const fonts = FontLoaderEngineImpl.create();
    await fonts.init([{ family: "sans-serif", base64Data: FONT_BASE64 }]);
    const colors = makeRegistry();
    const children = [
      {
        type: "frame" as const,
        id: "f-col",
        position: "absolute" as const,
        left: 0,
        top: 0,
        width: 64,
        height: 40,
        children: columnRule,
      },
    ];
    const page = PageEngine.create(
      {
        width: 120,
        height: 120,
        columns: 2,
        gap: 0,
        paragraphStyle: { lineGap: 1.25 },
        textStyle: { fontFamily: "sans-serif", fontSize: 4 },
        children,
      },
      fonts,
      colors,
    );
    page.layout(children);
    return page;
  };

  const textFrame = (color?: string): TextFrameData => ({
    type: "text-frame",
    id: "tf-col",
    content: "A\nB",
    column: [30, 30],
    gap: [4],
    textStyle: { color: "PANTONE 185 C", colorTint: 40, colorOverprint: true },
    columnRule: {
      width: 0.5,
      ...(color !== undefined ? { color } : {}),
    } as TextFrameData["columnRule"],
  });

  it("inherits body text tint/overprint when columnRule color is omitted or empty", async () => {
    for (const color of [undefined, ""]) {
      const page = await buildPage(textFrame("PANTONE 300 C"));
      const tf = page.findEngineById("tf-col") as TextFrameEngine;
      tf.computeColumnRuleSegments = () => [
        {
          x: 0,
          y1: 0,
          y2: 10,
          width: 0.5,
          color: color as unknown as string,
          style: "solid",
        },
      ];
      const post = page.printPostData.find((item) => item.data.type === "text-frame" && item.data.id === "tf-col");
      expect(post?.columnRules?.[0]?.colorSpec).toMatchObject({
        kind: "spot",
        spotName: "PANTONE 185 C",
        tint: 40,
        overprint: true,
      });
    }
  });

  it("does not inherit body tint/overprint when columnRule explicitly specifies the same color name", async () => {
    const page = await buildPage(textFrame("PANTONE 185 C"));
    const post = page.printPostData.find((item) => item.data.type === "text-frame" && item.data.id === "tf-col");
    const spec = post?.columnRules?.[0]?.colorSpec;
    expect(spec).toMatchObject({ kind: "spot", spotName: "PANTONE 185 C", tint: 100 });
    expect(spec?.kind === "spot" ? spec.overprint : undefined).toBeUndefined();
  });
});
