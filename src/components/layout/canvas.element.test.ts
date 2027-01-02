// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DrawCommand } from "@/engine/paragraph-canvas";
import type { TextFrameEngine } from "@/engine/text-frame-engine";
import type { FontLoader } from "@/resource/font-loader";
import type { ColorRegistry } from "@/resource/color-registry";
import { ColorRegistry as ColorRegistryClass } from "@/resource/color-registry";
import type { TextStyle, TextInlineStyle } from "@/types";
import { LayoutCanvasElement } from "./canvas.element";

type CharCommand = Extract<DrawCommand, { kind: "char" }>;

type CanvasPaintHarness = {
  _paintChar(
    ctx: CanvasRenderingContext2D,
    cmd: CharCommand,
    engine: TextFrameEngine,
    colorRegistry: ColorRegistry,
    ppm: number,
    bleedMm: number,
  ): void;
  _paintCharGlyph(
    ctx: CanvasRenderingContext2D,
    cmd: CharCommand,
    engine: TextFrameEngine,
    colorRegistry: ColorRegistry,
    ppm: number,
    bleedMm: number,
    fontLoader: FontLoader,
  ): void;
  _paintFootnoteRule(
    ctx: CanvasRenderingContext2D,
    cmd: Extract<DrawCommand, { kind: "footnoteRule" }>,
    colorRegistry: ColorRegistry,
    ppm: number,
    bleedMm: number,
  ): void;
  _paintDeco(
    ctx: CanvasRenderingContext2D,
    cmd: Extract<DrawCommand, { kind: "deco" }>,
    colorRegistry: ColorRegistry,
    ppm: number,
    bleedMm: number,
  ): void;
};

type PaintCall = {
  op: "fill" | "stroke" | "fillText" | "strokeText";
  style: string;
};

/**
 * 테스트용 글자 드로잉 명령을 생성한다.
 *
 * @param inlineStyle - 인라인 글자 스타일
 * @param textStyle - 문단 텍스트 스타일
 * @returns 글자 드로잉 명령
 * @throws 없음
 */
const makeCharCommand = (
  inlineStyle: TextInlineStyle,
  textStyle: TextStyle = {},
): CharCommand => ({
  kind: "char",
  char: "A",
  charOffsetMm: 0,
  lineLeftMm: 0,
  lineTopMm: 0,
  widthMm: 4,
  fontSizeMm: 4,
  lineMaxFontSizeMm: 4,
  runStyle: {
    inlineStyle,
    textFrame: { textStyle, inheritStyle: undefined },
  },
});

/**
 * 페인트 호출과 스타일을 기록하는 mock Canvas 2D 컨텍스트를 생성한다.
 *
 * @returns mock 컨텍스트와 호출 기록
 * @throws 없음
 */
const makeMockContext = (): {
  ctx: CanvasRenderingContext2D;
  calls: PaintCall[];
} => {
  const calls: PaintCall[] = [];
  const state = { fillStyle: "", strokeStyle: "" };
  const ctx = {
    get fillStyle(): string { return state.fillStyle; },
    set fillStyle(value: string) { state.fillStyle = value; },
    get strokeStyle(): string { return state.strokeStyle; },
    set strokeStyle(value: string) { state.strokeStyle = value; },
    lineWidth: 0,
    lineJoin: "",
    font: "",
    save: () => {},
    restore: () => {},
    translate: () => {},
    scale: () => {},
    transform: () => {},
    setLineDash: () => {},
    fill: () => { calls.push({ op: "fill", style: state.fillStyle }); },
    stroke: () => { calls.push({ op: "stroke", style: state.strokeStyle }); },
    fillText: () => { calls.push({ op: "fillText", style: state.fillStyle }); },
    strokeText: () => { calls.push({ op: "strokeText", style: state.strokeStyle }); },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
};

/**
 * 페인트 경로가 소비하는 최소 엔진 메서드만 가진 mock 엔진을 생성한다.
 *
 * @returns TextFrameEngine mock
 * @throws 없음
 */
const makeMockEngine = (): TextFrameEngine => ({
  widthRatio: 1,
  isMissingGlyph: () => false,
  _getCharVerticalOffset: () => 0,
  getCharAscentMm: () => 3,
}) as unknown as TextFrameEngine;

const colorSet = {
  SpotA: {
    kind: "base" as const,
    colorType: "spot" as const,
    colorModel: "cmyk" as const,
    cmyk: { c: 0, m: 255, y: 255, k: 0 },
    spotName: "PANTONE 185 C",
  },
};

const originalPath2D = globalThis.Path2D;

beforeAll(() => {
  class FakePath2D {
    readonly data: string;
    constructor(data?: string) {
      this.data = data ?? "";
    }
  }
  (globalThis as unknown as { Path2D: typeof Path2D }).Path2D = FakePath2D as unknown as typeof Path2D;
});

afterAll(() => {
  if (originalPath2D === undefined) {
    delete (globalThis as unknown as { Path2D?: typeof Path2D }).Path2D;
  } else {
    (globalThis as unknown as { Path2D: typeof Path2D }).Path2D = originalPath2D;
  }
});

beforeEach(async () => {
  await ColorRegistryClass.getInstance().init(colorSet);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("canvas [None] outline-only text rendering", () => {
  it("renders only outline stroke in fillText mode when color is [None]", () => {
    const canvas = new LayoutCanvasElement() as unknown as CanvasPaintHarness;
    const { ctx, calls } = makeMockContext();
    const colorRegistry = ColorRegistryClass.getInstance();
    const spotHex = colorRegistry.getCSSColor("SpotA");

    canvas._paintChar(
      ctx,
      makeCharCommand({ color: "[None]", outline: 0.05, outlineColor: "SpotA" }),
      makeMockEngine(),
      colorRegistry,
      96 / 25.4,
      0,
    );

    expect(calls).toEqual([{ op: "strokeText", style: spotHex }]);
  });

  it("skips both fillText and strokeText when [None] has no outline or outline color is [None]", () => {
    const canvas = new LayoutCanvasElement() as unknown as CanvasPaintHarness;
    const colorRegistry = ColorRegistryClass.getInstance();
    const engine = makeMockEngine();
    const ppm = 96 / 25.4;

    const noOutline = makeMockContext();
    canvas._paintChar(
      noOutline.ctx,
      makeCharCommand({ color: "[None]", outline: 0 }),
      engine,
      colorRegistry,
      ppm,
      0,
    );
    expect(noOutline.calls).toEqual([]);

    const noneOutline = makeMockContext();
    canvas._paintChar(
      noneOutline.ctx,
      makeCharCommand({ color: "[None]", outline: 0.05, outlineColor: "[None]" }),
      engine,
      colorRegistry,
      ppm,
      0,
    );
    expect(noneOutline.calls).toEqual([]);
  });

  it("skips strokeText when fill is set but outlineColor is [None]", () => {
    const canvas = new LayoutCanvasElement() as unknown as CanvasPaintHarness;
    const { ctx, calls } = makeMockContext();
    const colorRegistry = ColorRegistryClass.getInstance();
    const spotHex = colorRegistry.getCSSColor("SpotA");

    canvas._paintChar(
      ctx,
      makeCharCommand({ color: "SpotA", outline: 0.05, outlineColor: "[None]" }),
      makeMockEngine(),
      colorRegistry,
      96 / 25.4,
      0,
    );

    expect(calls).toEqual([{ op: "fillText", style: spotHex }]);
  });

  it("renders only outline stroke in glyph mode when color is [None]", () => {
    const canvas = new LayoutCanvasElement() as unknown as CanvasPaintHarness;
    const { ctx, calls } = makeMockContext();
    const colorRegistry = ColorRegistryClass.getInstance();
    const spotHex = colorRegistry.getCSSColor("SpotA");
    const fakeFont = {
      unitsPerEm: 1000,
      charToGlyph: () => ({ toPathData: () => "M0 0 L100 100 Z" }),
      tables: {},
    };
    const fontLoader = { getParsedFont: () => fakeFont } as unknown as FontLoader;

    canvas._paintCharGlyph(
      ctx,
      makeCharCommand({ color: "[None]", outline: 0.05, outlineColor: "SpotA" }),
      makeMockEngine(),
      colorRegistry,
      96 / 25.4,
      0,
      fontLoader,
    );

    expect(calls).toEqual([{ op: "stroke", style: spotHex }]);
  });

  it("skips both fill and stroke in glyph mode when [None] has no visible outline", () => {
    const canvas = new LayoutCanvasElement() as unknown as CanvasPaintHarness;
    const colorRegistry = ColorRegistryClass.getInstance();
    const engine = makeMockEngine();
    const ppm = 96 / 25.4;
    const fakeFont = {
      unitsPerEm: 1000,
      charToGlyph: () => ({ toPathData: () => "M0 0 L100 100 Z" }),
      tables: {},
    };
    const fontLoader = { getParsedFont: () => fakeFont } as unknown as FontLoader;

    const noOutline = makeMockContext();
    canvas._paintCharGlyph(
      noOutline.ctx,
      makeCharCommand({ color: "[None]", outline: 0 }),
      engine,
      colorRegistry,
      ppm,
      0,
      fontLoader,
    );
    expect(noOutline.calls).toEqual([]);

    const noneOutline = makeMockContext();
    canvas._paintCharGlyph(
      noneOutline.ctx,
      makeCharCommand({ color: "[None]", outline: 0.05, outlineColor: "[None]" }),
      engine,
      colorRegistry,
      ppm,
      0,
      fontLoader,
    );
    expect(noneOutline.calls).toEqual([]);
  });

  it("skips stroke in glyph mode when fill is set but outlineColor is [None]", () => {
    const canvas = new LayoutCanvasElement() as unknown as CanvasPaintHarness;
    const { ctx, calls } = makeMockContext();
    const colorRegistry = ColorRegistryClass.getInstance();
    const spotHex = colorRegistry.getCSSColor("SpotA");
    const fakeFont = {
      unitsPerEm: 1000,
      charToGlyph: () => ({ toPathData: () => "M0 0 L100 100 Z" }),
      tables: {},
    };
    const fontLoader = { getParsedFont: () => fakeFont } as unknown as FontLoader;

    canvas._paintCharGlyph(
      ctx,
      makeCharCommand({ color: "SpotA", outline: 0.05, outlineColor: "[None]" }),
      makeMockEngine(),
      colorRegistry,
      96 / 25.4,
      0,
      fontLoader,
    );

    expect(calls).toEqual([{ op: "fill", style: spotHex }]);
  });
});

describe("canvas outlineColorTint preservation (WU-P8.1-11)", () => {
  it("keeps explicit outlineColorTint when outlineColor is omitted", () => {
    const canvas = new LayoutCanvasElement() as unknown as CanvasPaintHarness;
    const { ctx, calls } = makeMockContext();
    const colorRegistry = ColorRegistryClass.getInstance();

    canvas._paintChar(
      ctx,
      makeCharCommand({ color: "SpotA", colorTint: 30, outline: 0.05, outlineColorTint: 70 }),
      makeMockEngine(),
      colorRegistry,
      96 / 25.4,
      0,
    );

    expect(calls).toContainEqual({
      op: "strokeText",
      style: colorRegistry.getCSSColor("SpotA", 70),
    });
    expect(calls).not.toContainEqual({
      op: "strokeText",
      style: colorRegistry.getCSSColor("SpotA", 30),
    });
  });

  it("P50 matrix E-03 (L-10): resolves empty colorName in _paintFootnoteRule and _paintDeco through colorRegistry instead of hardcoded #000000", () => {
    const canvas = new LayoutCanvasElement() as unknown as CanvasPaintHarness;
    const strokes: string[] = [];
    const fills: string[] = [];
    const ctx = {
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      setLineDash: () => {},
      stroke(this: { strokeStyle: string }) {
        strokes.push(String(this.strokeStyle));
      },
      fillRect(this: { fillStyle: string }) {
        fills.push(String(this.fillStyle));
      },
      strokeStyle: "",
      fillStyle: "",
      lineWidth: 0,
    } as unknown as CanvasRenderingContext2D;

    const getCSSColor = vi.fn(() => "#123456");
    const mockRegistry = { getCSSColor } as unknown as ColorRegistry;

    canvas._paintFootnoteRule(
      ctx,
      {
        kind: "footnoteRule",
        xMm: 0,
        yMm: 0,
        widthMm: 10,
        weightMm: 0.2,
        style: "solid",
        colorName: "",
      },
      mockRegistry,
      96 / 25.4,
      0,
    );
    canvas._paintDeco(
      ctx,
      {
        kind: "deco",
        decoKind: "underline",
        xMm: 0,
        yMm: 0,
        widthMm: 10,
        heightMm: 0.2,
        colorName: "",
      },
      mockRegistry,
      96 / 25.4,
      0,
    );
    expect(getCSSColor).toHaveBeenCalledWith("[Black]", undefined);
    expect(strokes).toEqual(["#123456"]);
    expect(fills).toEqual(["#123456"]);
  });

  it("P2C-01: _paintChar italic sets ctx.font to 'normal' and applies 14deg shear once", () => {
    const el = new LayoutCanvasElement() as unknown as {
      _paintChar: (...args: unknown[]) => void;
    };
    const fonts: string[] = [];
    const transforms: number[][] = [];
    const ctx = {
      save: () => undefined,
      restore: () => undefined,
      translate: () => undefined,
      scale: () => undefined,
      transform: (...m: number[]) => transforms.push(m),
      fillText: () => undefined,
      strokeText: () => undefined,
      set font(v: string) { fonts.push(v); },
      get font() { return fonts[fonts.length - 1] ?? ""; },
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineJoin: "miter",
    };
    const mockRegistry = {
      ready: true,
      getCSSColor: () => "#000000",
    };
    const mockEngine = {
      widthRatio: 1,
      _getCharVerticalOffset: () => 0,
      getCharAscentMm: () => 3,
      _getMissingGlyphSet: () => undefined,
      isMissingGlyph: () => false,
      resources: { fontLoader: { getParsedFont: () => null } },
    };
    const mockFontLoader = {
      getFamily: () => "TestFont",
      getFontFamily: () => "TestFont",
      getParsedFont: () => null,
    };
    el._paintChar(
      ctx,
      {
        kind: "char",
        char: "A",
        charOffsetMm: 0,
        lineLeftMm: 0,
        lineTopMm: 0,
        widthMm: 3,
        fontSizeMm: 4,
        lineMaxFontSizeMm: 4,
        runStyle: {
          inlineStyle: { fontStyle: "italic", fontWeight: 400, color: "[Black]" },
          textFrame: { textStyle: {}, inheritStyle: {} },
        },
      },
      mockEngine,
      mockRegistry,
      96 / 25.4,
      0,
      mockFontLoader,
    );
    expect(fonts.length).toBeGreaterThan(0);
    expect(fonts[0]?.startsWith("normal ")).toBe(true);
    const expectedSkew = -Math.tan((14 * Math.PI) / 180);
    expect(transforms).toHaveLength(1);
    expect(transforms[0]?.[2]).toBeCloseTo(expectedSkew, 6);
  });

  it("P2C-02: _paintChar looks up variable font using raw fontFamilyName and skips synthetic bold strokeText", () => {
    const el = new LayoutCanvasElement() as unknown as {
      _paintChar: (...args: unknown[]) => void;
    };
    const lookedUpKeys: Array<string | undefined> = [];
    let strokeCalls = 0;
    const ctx = {
      save: () => undefined,
      restore: () => undefined,
      translate: () => undefined,
      scale: () => undefined,
      transform: () => undefined,
      fillText: () => undefined,
      strokeText: () => { strokeCalls += 1; },
      font: "",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineJoin: "miter",
    };
    const mockRegistry = {
      ready: true,
      getCSSColor: () => "#000000",
    };
    const variableFont = {
      tables: {
        fvar: {
          axes: [{ tag: "wght", minValue: 100, defaultValue: 400, maxValue: 900 }],
        },
      },
    };
    const mockFontLoader = {
      getFamily: () => '"MyVarFont", sans-serif',
      getFontFamily: () => '"MyVarFont", sans-serif',
      getParsedFont: (name?: string) => {
        lookedUpKeys.push(name);
        return name === "MyVarFont" ? variableFont : null;
      },
    };
    const mockEngine = {
      widthRatio: 1,
      _getCharVerticalOffset: () => 0,
      getCharAscentMm: () => 3,
      _getMissingGlyphSet: () => undefined,
      isMissingGlyph: () => false,
      resources: { fontLoader: mockFontLoader },
    };
    el._paintChar(
      ctx,
      {
        kind: "char",
        char: "B",
        charOffsetMm: 0,
        lineLeftMm: 0,
        lineTopMm: 0,
        widthMm: 3,
        fontSizeMm: 4,
        lineMaxFontSizeMm: 4,
        runStyle: {
          inlineStyle: { fontFamily: "MyVarFont", fontWeight: 700, color: "[Black]" },
          textFrame: { textStyle: {}, inheritStyle: {} },
        },
      },
      mockEngine,
      mockRegistry,
      96 / 25.4,
      0,
      mockFontLoader,
    );
    expect(lookedUpKeys).toContain("MyVarFont");
    expect(strokeCalls).toBe(0);
  });
});
