import { beforeEach, describe, expect, it } from "vitest";
import type {
  CMYKColorSet,
  ColorSwatchEntry,
  MixedInkColorSwatch,
  BaseColorSwatch,
  TintColorSwatch,
} from "@/types";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import {
  ColorResolver,
  isLegacyCmykColor,
  normalizeSpotColorantName,
  normalizeSwatchEntry,
  sanitizeSwatchForSerialization,
} from "./color-resolver";
import { ColorRegistry } from "@/resource/color-registry";
import {
  applyTintToRgb,
  blendSubtractiveInksToRgb,
  cmykToRgb,
  labD50ToSrgb,
  rgbToHex,
} from "./color-conversion";

const colorSet: CMYKColorSet = {
  legacyRed: { c: 0, m: 255, y: 255, k: 0 },
  spotRed: {
    kind: "base",
    colorType: "spot",
    colorModel: "cmyk",
    cmyk: { c: 0, m: 255, y: 255, k: 0 },
    spotName: "PANTONE 185 C",
  },
  spotLab: {
    kind: "base",
    colorType: "spot",
    colorModel: "lab",
    lab: { l: 50, a: 80, b: 67 },
    cmyk: { c: 0, m: 170, y: 200, k: 0 },
    spotName: "SpotLab",
    inkType: "opaque",
    solidity: 0.8,
  },
  tintSpot: { kind: "tint", parentName: "spotRed", tint: 50 },
  tintLegacy: { kind: "tint", parentName: "legacyRed", tint: 40 },
  mixedInk: {
    kind: "mixed-ink",
    components: [
      { name: "Cyan", type: "process", tint: 100 },
      { name: "spotRed", type: "spot", tint: 80 },
    ],
  },
  processPureK: {
    kind: "base",
    colorType: "process",
    colorModel: "cmyk",
    cmyk: { c: 0, m: 0, y: 0, k: 255 },
  },
};

const names = [
  "legacyRed",
  "spotRed",
  "spotLab",
  "tintSpot",
  "tintLegacy",
  "mixedInk",
  "processPureK",
  "[None]",
  "[Paper]",
  "[Black]",
  "[Registration]",
  "unknownName",
  "",
];

const specOptions = [
  undefined,
  { tint: 0 },
  { tint: 50, overprint: true },
  { tint: 100, overprint: false, isTextOrLine: true },
  {
    tint: 90,
    isTextOrLine: true,
    inkManager: { overprintBlack100: true, defaultOverprintMode: 1 as const },
  },
  {
    tint: 100,
    isTextOrLine: true,
    inkManager: { overprintBlack100: false, defaultOverprintMode: 0 as const },
  },
];

describe("color-conversion math (Phase 1 spec parity)", () => {
  it("lab D50 → sRGB matches the CIE/ICC spec values", () => {
    expect(labD50ToSrgb({ l: 100, a: 0, b: 0 })).toMatchObject({ r: 255, g: 255, b: 255 });
    expect(labD50ToSrgb({ l: 0, a: 0, b: 0 })).toMatchObject({ r: 0, g: 0, b: 0 });
    const mid = labD50ToSrgb({ l: 50, a: 0, b: 0 });
    expect(Math.abs(mid.r - 119)).toBeLessThanOrEqual(1);
    expect(Math.abs(mid.g - 119)).toBeLessThanOrEqual(1);
    expect(Math.abs(mid.b - 119)).toBeLessThanOrEqual(1);
    expect(labD50ToSrgb({ l: 50, a: 120, b: 100 }).outOfGamut).toBe(true);
  });

  it("applyTintToRgb interpolates against paper white without alpha", () => {
    expect(applyTintToRgb({ r: 0, g: 0, b: 0 }, 50)).toEqual({ r: 128, g: 128, b: 128 });
    expect(applyTintToRgb({ r: 0, g: 0, b: 0 }, 0)).toEqual({ r: 255, g: 255, b: 255 });
    expect(applyTintToRgb({ r: 255, g: 0, b: 0 }, 100)).toEqual({ r: 255, g: 0, b: 0 });
  });

  it("blendSubtractiveInksToRgb composes reflectance products", () => {
    expect(
      blendSubtractiveInksToRgb([
        { rgb: { r: 0, g: 255, b: 255 }, tintPct: 100 },
        { rgb: { r: 255, g: 255, b: 0 }, tintPct: 100 },
      ]),
    ).toEqual({ r: 0, g: 255, b: 0 });
    expect(
      blendSubtractiveInksToRgb([{ rgb: { r: 0, g: 0, b: 0 }, tintPct: 0 }]),
    ).toEqual({ r: 255, g: 255, b: 255 });
  });
});

describe("ColorResolver via ColorRegistry and ColorRegistryEngineImpl parity", () => {
  let engine: ColorRegistryEngineImpl;

  beforeEach(async () => {
    engine = ColorRegistryEngineImpl.create();
    engine.init(colorSet);
    await ColorRegistry.getInstance().init(colorSet);
  });

  it("returns identical get/CSS/spec/spot results for every case", () => {
    const browser = ColorRegistry.getInstance();
    const tints = [undefined, 0, 25, 50, 100];
    for (const name of names) {
      expect(engine.get(name)).toEqual(browser.get(name));
      expect(engine.isSpot(name)).toBe(browser.isSpot(name));
      expect(engine.getSwatch(name)).toEqual(browser.getSwatch(name));
      for (const tint of tints) {
        expect(engine.getCSSColor(name, tint)).toBe(browser.getCSSColor(name, tint));
      }
      for (const options of specOptions) {
        const opts = options === undefined ? undefined : { ...options };
        expect(engine.getPrintColorSpec(name, opts)).toEqual(
          browser.getPrintColorSpec(name, opts),
        );
      }
    }
  });

  it("resolves legacy, spot CMYK, spot Lab, tint and mixed ink to valid CMYK", () => {
    for (const name of ["legacyRed", "spotRed", "spotLab", "tintSpot", "tintLegacy", "mixedInk", "[Black]", "[Registration]"]) {
      const cmyk = engine.get(name);
      for (const channel of [cmyk.c, cmyk.m, cmyk.y, cmyk.k]) {
        expect(channel).toBeGreaterThanOrEqual(0);
        expect(channel).toBeLessThanOrEqual(255);
        expect(Number.isFinite(channel)).toBe(true);
      }
    }
    expect(engine.get("legacyRed")).toEqual({ c: 0, m: 255, y: 255, k: 0 });
    expect(engine.get("[Black]")).toEqual({ c: 0, m: 0, y: 0, k: 255 });
    expect(engine.get("[None]")).toEqual({ c: 0, m: 0, y: 0, k: 0 });
    expect(engine.get("unknownName")).toEqual({ c: 0, m: 0, y: 0, k: 255 });
  });

  it("resolves system swatches for screen output", () => {
    expect(engine.getCSSColor("[None]")).toBe("transparent");
    expect(engine.getCSSColor("[Paper]")).toBe("#FFFFFF");
    expect(engine.getCSSColor("[Black]")).toBe("#000000");
    expect(engine.getCSSColor("[Registration]")).toBe("#000000");
    expect(engine.getCSSColor("[Registration]", 50)).toBe("#808080");
    expect(engine.getCSSColor("[Black]", 50)).toBe("#808080");
    expect(engine.getCSSColor("legacyRed", 50)).toBe("#FF8080");
  });

  it("applies local Tint to Base/Tint/MixedInk screen colors", () => {
    expect(engine.getCSSColor("spotRed", 50)).toBe("#FF8080");
    expect(engine.getCSSColor("tintSpot")).toBe("#FF8080");
    expect(engine.getCSSColor("tintSpot", 50)).toBe("#FFBFBF");
    expect(engine.getCSSColor("tintLegacy", 50)).toBe("#FFCCCC");
    const zero = engine.getCSSColor("mixedInk", 0);
    expect(zero).toBe("#FFFFFF");
  });

  it("emits exact process/spot/tint/devicen/registration PrintColorSpecs", () => {
    expect(engine.getPrintColorSpec("[None]")).toEqual({ kind: "none" });
    expect(engine.getPrintColorSpec("[Paper]")).toEqual({ kind: "paper" });
    expect(engine.getPrintColorSpec("[Registration]", { tint: 40, overprint: true })).toEqual({
      kind: "registration",
      tint: 40,
      overprint: true,
      overprintMode: 1,
    });

    expect(engine.getPrintColorSpec("legacyRed", { tint: 50 })).toEqual({
      kind: "process",
      cmyk: { c: 0, m: 127.5, y: 127.5, k: 0 },
    });

    expect(engine.getPrintColorSpec("spotRed", { tint: 60, overprint: true })).toEqual({
      kind: "spot",
      spotName: "PANTONE 185 C",
      tint: 60,
      alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
      overprint: true,
      overprintMode: 1,
    });

    expect(engine.getPrintColorSpec("spotLab", { tint: 50 })).toEqual({
      kind: "spot",
      spotName: "SpotLab",
      tint: 50,
      alternate: {
        model: "lab",
        lab: { l: 50, a: 80, b: 67 },
        fallbackCmyk: { c: 0, m: 170, y: 200, k: 0 },
      },
      inkType: "opaque",
      solidity: 0.8,
    });

    expect(engine.getPrintColorSpec("tintSpot", { tint: 50 })).toEqual({
      kind: "spot",
      spotName: "PANTONE 185 C",
      tint: 25,
      alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
    });

    const mixed = engine.getPrintColorSpec("mixedInk", { tint: 50, overprint: true });
    expect(mixed).toEqual({
      kind: "devicen",
      colorants: [
        { name: "Cyan", type: "process", tint: 50 },
        {
          name: "PANTONE 185 C",
          type: "spot",
          tint: 40,
          alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
        },
      ],
      overprint: true,
      overprintMode: 1,
    });

    const mixedZero = engine.getPrintColorSpec("mixedInk", { tint: 0 });
    expect(mixedZero.kind).toBe("devicen");
    if (mixedZero.kind === "devicen") {
      expect(mixedZero.colorants).toHaveLength(2);
      expect(mixedZero.colorants.every((c) => c.tint === 0)).toBe(true);
    }
  });

  it("merges duplicate resolved mixed-ink spotName colorants subtractively (WU-14-20)", () => {
    engine.init({
      SpotSameA: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "PANTONE Same",
      },
      SpotSameB: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "PANTONE Same",
      },
      MixDuplicate: {
        kind: "mixed-ink",
        components: [
          { name: "SpotSameA", type: "spot", tint: 50 },
          { name: "SpotSameB", type: "spot", tint: 50 },
        ],
      },
    });
    const spec = engine.getPrintColorSpec("MixDuplicate");
    expect(spec.kind).toBe("devicen");
    if (spec.kind === "devicen") {
      expect(spec.colorants).toHaveLength(1);
      expect(spec.colorants[0]).toMatchObject({
        name: "PANTONE Same",
        type: "spot",
        tint: 75,
      });
    }
  });

  it("merges mixed-ink spot colorants by case while rejecting padded spotName (WU-14.1-03 / WU-P16-02)", () => {
    engine.init({
      SpotNormA: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "PANTONE 485 C",
      },
      SpotNormB: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "pantone 485 c",
      },
      SpotPadded: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: " pantone 485 c ",
      },
      MixNormalized: {
        kind: "mixed-ink",
        components: [
          { name: "SpotNormA", type: "spot", tint: 50 },
          { name: "SpotNormB", type: "spot", tint: 50 },
          { name: "SpotPadded", type: "spot", tint: 50 },
        ],
      },
    });
    const spec = engine.getPrintColorSpec("MixNormalized");
    expect(spec.kind).toBe("devicen");
    if (spec.kind === "devicen") {
      expect(spec.colorants).toHaveLength(1);
      expect(spec.colorants[0]).toMatchObject({
        name: "PANTONE 485 C",
        type: "spot",
        tint: 75,
      });
    }
  });

  it("uses spotName as the DeviceN colorant name for mixed ink spot components", async () => {
    const extendedColors: CMYKColorSet = {
      ...colorSet,
      BrandRed: {
        kind: "base",
        colorType: "spot",
        colorModel: "lab",
        lab: { l: 55, a: 65, b: 50 },
        cmyk: { c: 0, m: 240, y: 230, k: 0 },
        spotName: "PANTONE 485 C",
      },
      "BrandRed+K": {
        kind: "mixed-ink",
        components: [
          { name: "BrandRed", type: "spot", tint: 80 },
          { name: "Black", type: "process", tint: 20 },
        ],
      },
      CustomGold: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 30, y: 80, k: 0 },
      },
      "CustomGold+K": {
        kind: "mixed-ink",
        components: [
          { name: "CustomGold", type: "spot", tint: 70 },
          { name: "Black", type: "process", tint: 30 },
        ],
      },
    };
    engine.init(extendedColors);
    const browser = ColorRegistry.getInstance();
    await browser.init(extendedColors);

    const brandBase = engine.getPrintColorSpec("BrandRed");
    expect(brandBase.kind).toBe("spot");
    if (brandBase.kind === "spot") expect(brandBase.spotName).toBe("PANTONE 485 C");

    const brandMixed = engine.getPrintColorSpec("BrandRed+K");
    expect(brandMixed.kind).toBe("devicen");
    if (brandMixed.kind === "devicen") {
      expect(brandMixed.colorants[0]).toMatchObject({
        name: "PANTONE 485 C",
        type: "spot",
        tint: 80,
      });
      expect(brandMixed.colorants[1]).toEqual({ name: "Black", type: "process", tint: 20 });
    }

    const customMixed = engine.getPrintColorSpec("CustomGold+K");
    expect(customMixed.kind).toBe("devicen");
    if (customMixed.kind === "devicen") {
      expect(customMixed.colorants[0]).toMatchObject({
        name: "CustomGold",
        type: "spot",
        tint: 70,
      });
      expect(customMixed.colorants[1]).toEqual({ name: "Black", type: "process", tint: 30 });
    }

    for (const name of ["BrandRed", "BrandRed+K", "CustomGold", "CustomGold+K"]) {
      expect(engine.getPrintColorSpec(name)).toEqual(browser.getPrintColorSpec(name));
    }
  });

  it("decides [Black] 100% automatic overprint from inkManager", () => {
    expect(
      engine.getPrintColorSpec("[Black]", {
        tint: 100,
        isTextOrLine: true,
        inkManager: { overprintBlack100: true },
      }),
    ).toEqual({
      kind: "process",
      cmyk: { c: 0, m: 0, y: 0, k: 255 },
      overprint: true,
      overprintMode: 1,
    });

    const disabled = engine.getPrintColorSpec("[Black]", {
      tint: 100,
      overprint: false,
      isTextOrLine: true,
      inkManager: { overprintBlack100: true },
    });
    expect(disabled).toEqual({
      kind: "process",
      cmyk: { c: 0, m: 0, y: 0, k: 255 },
      overprint: false,
    });

    const tinted = engine.getPrintColorSpec("[Black]", {
      tint: 90,
      isTextOrLine: true,
      inkManager: { overprintBlack100: true },
    });
    expect(tinted).toEqual({
      kind: "process",
      cmyk: { c: 0, m: 0, y: 0, k: 229.5 },
    });
    expect("overprint" in tinted ? tinted.overprint : undefined).toBeUndefined();

    const inkDisabled = engine.getPrintColorSpec("[Black]", {
      tint: 100,
      isTextOrLine: true,
      inkManager: { overprintBlack100: false },
    });
    expect("overprint" in inkDisabled ? inkDisabled.overprint : undefined).toBeUndefined();

    const fillBlack = engine.getPrintColorSpec("processPureK", {
      tint: 100,
      isTextOrLine: false,
      inkManager: { overprintBlack100: true },
    });
    expect("overprint" in fillBlack ? fillBlack.overprint : undefined).toBeUndefined();

    const customMode = engine.getPrintColorSpec("[Black]", {
      tint: 100,
      isTextOrLine: true,
      inkManager: { overprintBlack100: true, defaultOverprintMode: 0 },
    });
    expect(customMode).toMatchObject({ overprint: true, overprintMode: 0 });
  });

  it("classifies spot swatches including tint/mixed-ink DAG", () => {
    expect(engine.isSpot("spotRed")).toBe(true);
    expect(engine.isSpot("spotLab")).toBe(true);
    expect(engine.isSpot("tintSpot")).toBe(true);
    expect(engine.isSpot("mixedInk")).toBe(true);
    expect(engine.isSpot("legacyRed")).toBe(false);
    expect(engine.isSpot("tintLegacy")).toBe(false);
    expect(engine.isSpot("[Registration]")).toBe(false);
    expect(engine.isSpot("[Black]")).toBe(false);
  });

  it("returns normalized swatches and rejects reserved/default names", () => {
    const legacySwatch = engine.getSwatch("legacyRed") as BaseColorSwatch;
    expect(legacySwatch).toEqual({
      kind: "base",
      colorType: "process",
      colorModel: "cmyk",
      cmyk: { c: 0, m: 255, y: 255, k: 0 },
    });
    const tint = engine.getSwatch("tintSpot") as TintColorSwatch;
    expect(tint.kind).toBe("tint");
    const mixed = engine.getSwatch("mixedInk") as MixedInkColorSwatch;
    expect(mixed.kind).toBe("mixed-ink");
    expect(engine.getSwatch("missing")).toBeUndefined();

    expect(() => engine.get("default")).toThrow();
    expect(() => engine.getCSSColor("default")).toThrow();
    expect(() => engine.getPrintColorSpec("default")).toThrow();
    expect(() => engine.isSpot("default")).toThrow();
    expect(() => engine.getSwatch("default")).toThrow();
    expect(() => ColorRegistry.getInstance().get("default")).toThrow();
    expect(() => ColorRegistry.getInstance().getCSSColor("default")).toThrow();
  });

  it("throws before initialization", () => {
    const uninitialized = ColorRegistryEngineImpl.create();
    expect(() => uninitialized.getCSSColor("any")).toThrow();
    expect(() => uninitialized.get("any")).toThrow();
  });
});

describe("ColorResolver.isSpot rejects recursive tint chains (1-level base parent only)", () => {
  it("classifies direct base tints only, rejects nested tint chains and registration/mixed tints", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      SpotBase: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 255, k: 0 },
      },
      Tint1: { kind: "tint", parentName: "SpotBase", tint: 50 },
      Tint2: { kind: "tint", parentName: "Tint1", tint: 50 },
      ProcessBase: { c: 255, m: 0, y: 0, k: 0 },
      ProcessTint1: { kind: "tint", parentName: "ProcessBase", tint: 50 },
      ProcessTint2: { kind: "tint", parentName: "ProcessTint1", tint: 50 },
      RegistrationTint: { kind: "tint", parentName: "[Registration]", tint: 50 },
      CycleA: { kind: "tint", parentName: "CycleB", tint: 50 },
      CycleB: { kind: "tint", parentName: "CycleA", tint: 50 },
      MixedBase: {
        kind: "mixed-ink",
        components: [{ name: "SpotBase", type: "spot", tint: 50 }],
      },
      TintOfMix: { kind: "tint", parentName: "MixedBase", tint: 50 },
      MixedNestedTint: {
        kind: "mixed-ink",
        components: [{ name: "Tint2", type: "spot", tint: 50 }],
      },
    });

    expect(engine.isSpot("Tint1")).toBe(true);
    expect(engine.isSpot("Tint2")).toBe(false);
    expect(engine.isSpot("TintOfMix")).toBe(false);
    // P1-L5 confirmed policy: mixed-ink spot components must be direct Base spot swatches, not tint chains
    expect(engine.isSpot("MixedNestedTint")).toBe(false);
    expect(engine.isSpot("ProcessTint2")).toBe(false);
    expect(engine.isSpot("RegistrationTint")).toBe(false);
    expect(engine.isSpot("CycleA")).toBe(false);
  });
});

describe("normalizeSpotColorantName 127-byte PDF Name limit (P21-T01)", () => {
  it("enforces ISO 32000-1 §7.3.5 / Annex C.2 127-byte internal UTF-8 limit and rejects lone surrogates", () => {
    expect(normalizeSpotColorantName("가".repeat(14))).toBe("가".repeat(14));
    expect(normalizeSpotColorantName("가".repeat(15))).toBe("가".repeat(15));
    expect(normalizeSpotColorantName("가".repeat(42))).toBe("가".repeat(42));
    expect(normalizeSpotColorantName("가".repeat(42) + "A")).toBe("가".repeat(42) + "A");
    expect(normalizeSpotColorantName("가".repeat(43))).toBeNull();
    expect(normalizeSpotColorantName("A".repeat(127))).toBe("A".repeat(127));
    expect(normalizeSpotColorantName("A".repeat(128))).toBeNull();
    expect(normalizeSpotColorantName("Spot\uD800Red")).toBeNull();
    expect(normalizeSpotColorantName("Spot\uDC00Red")).toBeNull();
    expect(normalizeSpotColorantName("🎨Spot")).toBe("🎨Spot");
  });
});

describe("sanitizeSwatchForSerialization parity hardening (P21-T03)", () => {
  it("rejects null/non-objects, unknown kinds, out-of-range tint/lab/solidity", () => {
    expect(() => sanitizeSwatchForSerialization(null as unknown as ColorSwatchEntry)).toThrow(RangeError);
    expect(() => sanitizeSwatchForSerialization(undefined as unknown as ColorSwatchEntry)).toThrow(RangeError);
    expect(() => sanitizeSwatchForSerialization([] as unknown as ColorSwatchEntry)).toThrow(RangeError);
    expect(() => sanitizeSwatchForSerialization({ kind: "bogus" } as unknown as ColorSwatchEntry)).toThrow(RangeError);
    expect(() =>
      sanitizeSwatchForSerialization({ kind: "tint", parentName: "SpotBase", tint: -1 }),
    ).toThrow(RangeError);
    expect(() =>
      sanitizeSwatchForSerialization({ kind: "tint", parentName: "SpotBase", tint: 101 }),
    ).toThrow(RangeError);
    expect(
      sanitizeSwatchForSerialization({ kind: "tint", parentName: "SpotBase", tint: 0 }),
    ).toEqual({ kind: "tint", parentName: "SpotBase", tint: 0 });
    expect(
      sanitizeSwatchForSerialization({ kind: "tint", parentName: "SpotBase", tint: 100 }),
    ).toEqual({ kind: "tint", parentName: "SpotBase", tint: 100 });
    expect(() =>
      sanitizeSwatchForSerialization({
        kind: "mixed-ink",
        components: [
          { name: "Cyan", type: "process", tint: -1 },
          { name: "SpotA", type: "spot", tint: 50 },
        ],
      }),
    ).toThrow(RangeError);
    expect(() =>
      sanitizeSwatchForSerialization({
        kind: "mixed-ink",
        components: [
          { name: "Cyan", type: "process", tint: 101 },
          { name: "SpotA", type: "spot", tint: 50 },
        ],
      }),
    ).toThrow(RangeError);
    expect(() =>
      sanitizeSwatchForSerialization({
        kind: "base",
        colorType: "spot",
        colorModel: "lab",
        spotName: "MissingLab",
      } as unknown as BaseColorSwatch),
    ).toThrow(RangeError);
    expect(() =>
      sanitizeSwatchForSerialization({
        kind: "base",
        colorType: "spot",
        colorModel: "lab",
        lab: { l: 101, a: 0, b: 0 },
        spotName: "BadLab",
      } as unknown as BaseColorSwatch),
    ).toThrow(RangeError);
    expect(() =>
      sanitizeSwatchForSerialization({
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        solidity: 1.1,
        spotName: "BadSolidity",
      }),
    ).toThrow(RangeError);
  });

  it("rejects array-shaped legacy CMYK and out-of-range CMYK channels (P23-T02)", () => {
    const arrayCmyk = Object.assign([], { c: 0, m: 0, y: 0, k: 0 }) as unknown as ColorSwatchEntry;
    expect(isLegacyCmykColor(arrayCmyk)).toBe(false);
    expect(() => sanitizeSwatchForSerialization({ c: -1, m: 0, y: 0, k: 0 })).toThrow(RangeError);
    expect(() => sanitizeSwatchForSerialization({ c: 0, m: 256, y: 0, k: 0 })).toThrow(RangeError);
    expect(() =>
      sanitizeSwatchForSerialization({
        kind: "base",
        colorType: "process",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 300, k: 0 },
      }),
    ).toThrow(RangeError);
    expect(sanitizeSwatchForSerialization({ c: 0, m: 255, y: 0, k: 255 })).toEqual({
      c: 0,
      m: 255,
      y: 0,
      k: 255,
    });
  });
});

describe("ColorResolver recursive tint resolution (WU-P8-02)", () => {
  it("resolves chained tints, mixed-ink tints, and cycles in get and getCSSColor", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      SpotBase: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 255, k: 0 },
      },
      Tint50: { kind: "tint", parentName: "SpotBase", tint: 50 },
      Tint50Of50: { kind: "tint", parentName: "Tint50", tint: 50 },
      TintOfPaper: { kind: "tint", parentName: "[Paper]", tint: 50 },
      TintOfNone: { kind: "tint", parentName: "[None]", tint: 50 },
      MixedBase: {
        kind: "mixed-ink",
        components: [
          { name: "Cyan", type: "process", tint: 100 },
          { name: "SpotBase", type: "spot", tint: 100 },
        ],
      },
      TintMixed: { kind: "tint", parentName: "MixedBase", tint: 50 },
      CycleA: { kind: "tint", parentName: "CycleB", tint: 50 },
      CycleB: { kind: "tint", parentName: "CycleA", tint: 50 },
    });

    expect(engine.get("Tint50Of50")).toEqual({ c: 0, m: 64, y: 64, k: 0 });
    expect(engine.getCSSColor("Tint50Of50")).toBe("#FFBFBF");
    expect(engine.get("TintOfPaper")).toEqual({ c: 0, m: 0, y: 0, k: 0 });
    expect(engine.get("TintOfNone")).toEqual({ c: 0, m: 0, y: 0, k: 0 });

    expect(engine.get("TintMixed")).toEqual({ c: 128, m: 128, y: 128, k: 0 });
    const expectedMixedRgb = blendSubtractiveInksToRgb([
      { rgb: { r: 0, g: 255, b: 255 }, tintPct: 50 },
      { rgb: { r: 255, g: 0, b: 0 }, tintPct: 50 },
    ]);
    expect(engine.getCSSColor("TintMixed")).toBe(rgbToHex(expectedMixedRgb));

    expect(engine.get("CycleA")).toEqual({ c: 0, m: 0, y: 0, k: 64 });
    expect(engine.getCSSColor("CycleA")).toBe(rgbToHex(applyTintToRgb({ r: 0, g: 0, b: 0 }, 25)));
  });
});

describe("ColorResolver system swatch fallback for explicit undefined entries (WU-P8-05)", () => {
  it("falls back to built-in system swatches when colorSet shadows them with undefined", async () => {
    const colors = {
      "[Black]": undefined as unknown as ColorSwatchEntry,
      "[Registration]": undefined as unknown as ColorSwatchEntry,
    };
    const engine = ColorRegistryEngineImpl.create();
    engine.init(colors);
    const browser = ColorRegistry.getInstance();
    await browser.init(colors);

    expect(engine.get("[Black]")).toEqual({ c: 0, m: 0, y: 0, k: 255 });
    expect(engine.getPrintColorSpec("[Registration]")).toEqual({
      kind: "registration",
      tint: 100,
    });
    expect(engine.getCSSColor("[Black]")).toBe("#000000");
    expect(engine.getPrintColorSpec("[Registration]")).toEqual(
      browser.getPrintColorSpec("[Registration]"),
    );
  });
});

describe("ColorResolver mixed ink spot component recursion (WU-P8-06)", () => {
  it("preserves base spot metadata and accumulated tint for tint-chain components", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      SpotRed: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 255, k: 0 },
        spotName: "PANTONE 185 C",
        solidity: 0.9,
      },
      Tint50OfSpot: { kind: "tint", parentName: "SpotRed", tint: 50 },
      MixedWithTintSpot: {
        kind: "mixed-ink",
        components: [
          { name: "Tint50OfSpot", type: "spot", tint: 80 },
          { name: "Black", type: "process", tint: 20 },
        ],
      },
      MixedWithTintChainCycle: {
        kind: "mixed-ink",
        components: [{ name: "CycleTint", type: "spot", tint: 50 }],
      },
      CycleTintA: { kind: "tint", parentName: "CycleTintB", tint: 50 },
      CycleTintB: { kind: "tint", parentName: "CycleTintA", tint: 50 },
    });

    const spec = engine.getPrintColorSpec("MixedWithTintSpot");
    // Patch 55 (WU-P55-02 / P2A-01): process-only mixed-ink degrades to kind: "process"
    expect(spec).toEqual({ kind: "process", cmyk: { c: 0, m: 0, y: 0, k: 51 } });

    const cycleSpec = engine.getPrintColorSpec("MixedWithTintChainCycle");
    expect(cycleSpec).toEqual({ kind: "none" });
  });
});

describe("ColorResolver cyclic overprint and nested mixed-ink contract (WU-11-04)", () => {
  it("preserves overprint options on cyclic tint-chain fallback", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      CycleA: { kind: "tint", parentName: "CycleB", tint: 50 },
      CycleB: { kind: "tint", parentName: "CycleA", tint: 50 },
    });
    const spec = engine.getPrintColorSpec("CycleA", { overprint: true });
    expect(spec).toMatchObject({ kind: "process", overprint: true, overprintMode: 1 });
  });

  it("rejects nested mixed-ink spot components consistently in isSpot and PrintColorSpec", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      BaseSpot: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 255, k: 0 },
      },
      InnerMixed: {
        kind: "mixed-ink",
        components: [{ name: "BaseSpot", type: "spot", tint: 100 }],
      },
      OuterMixed: {
        kind: "mixed-ink",
        components: [{ name: "InnerMixed", type: "spot", tint: 100 }],
      },
    });
    expect(engine.isSpot("InnerMixed")).toBe(true);
    expect(engine.isSpot("OuterMixed")).toBe(false);
    expect(engine.getPrintColorSpec("OuterMixed")).toEqual({ kind: "none" });
  });
});

describe("ColorResolver spot PrintColorSpec overprintMode (WU-P8-09)", () => {
  it("emits the ink manager defaultOverprintMode for overprinted spots", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init(colorSet);
    const spec = engine.getPrintColorSpec("spotRed", {
      overprint: true,
      inkManager: { defaultOverprintMode: 0 },
    });
    expect(spec.kind).toBe("spot");
    if (spec.kind === "spot") {
      expect(spec.overprint).toBe(true);
      expect(spec.overprintMode).toBe(0);
    }
    const knockout = engine.getPrintColorSpec("spotRed", { overprint: false });
    expect(knockout.kind).toBe("spot");
    if (knockout.kind === "spot") {
      expect(knockout.overprint).toBe(false);
      expect("overprintMode" in knockout).toBe(false);
    }
  });
});

describe("ColorResolver mixed-ink spot tint chain RGB (WU-P8.1-10) and spot validation (WU-P8.1-13)", () => {
  it("resolves mixed-ink spot components through chained tints in getCSSColor", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      spotRed: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 255, k: 0 },
        spotName: "PANTONE 185 C",
      },
      tint50: { kind: "tint", parentName: "spotRed", tint: 50 },
      tint25: { kind: "tint", parentName: "tint50", tint: 50 },
      mixedFromTint: {
        kind: "mixed-ink",
        components: [
          { name: "tint25", type: "spot", tint: 80 },
          { name: "Cyan", type: "process", tint: 20 },
        ],
      },
    });

    // P1-L5 confirmed policy: tint25 is rejected as a mixed-ink spot component, so only Cyan 20% remains
    const expectedHex = rgbToHex(
      blendSubtractiveInksToRgb([{ rgb: { r: 0, g: 255, b: 255 }, tintPct: 20 }]),
    );
    expect(engine.getCSSColor("mixedFromTint")).toBe(expectedHex);
    expect(engine.get("mixedFromTint")).toEqual({ c: 51, m: 0, y: 0, k: 0 });
    const spec = engine.getPrintColorSpec("mixedFromTint");
    expect(spec).toEqual({ kind: "process", cmyk: { c: 51, m: 0, y: 0, k: 0 } });
  });

  it("falls back safely for cyclic tint chains in mixed-ink RGB resolution", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      CycleA: { kind: "tint", parentName: "CycleB", tint: 50 },
      CycleB: { kind: "tint", parentName: "CycleA", tint: 50 },
      mixedCycle: {
        kind: "mixed-ink",
        components: [{ name: "CycleA", type: "spot", tint: 50 }],
      },
    });
    expect(engine.getCSSColor("mixedCycle")).toBe("transparent");
  });

  it("rejects process base swatches and nested mixed-ink targets in cmyk, rgb, and print spec", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      ProcessBase: {
        kind: "base",
        colorType: "process",
        colorModel: "cmyk",
        cmyk: { c: 255, m: 0, y: 0, k: 0 },
      },
      ProcessTint: { kind: "tint", parentName: "ProcessBase", tint: 50 },
      NestedInk: {
        kind: "mixed-ink",
        components: [{ name: "Cyan", type: "process", tint: 100 }],
      },
      MixedProcessBase: {
        kind: "mixed-ink",
        components: [{ name: "ProcessBase", type: "spot", tint: 100 }],
      },
      MixedProcessTint: {
        kind: "mixed-ink",
        components: [{ name: "ProcessTint", type: "spot", tint: 80 }],
      },
      MixedNestedInk: {
        kind: "mixed-ink",
        components: [{ name: "NestedInk", type: "spot", tint: 60 }],
      },
    });

    for (const name of ["MixedProcessBase", "MixedProcessTint", "MixedNestedInk"] as const) {
      expect(engine.get(name)).toEqual({ c: 0, m: 0, y: 0, k: 0 });
      expect(engine.getCSSColor(name)).toBe("transparent");
      expect(engine.getPrintColorSpec(name)).toEqual({ kind: "none" });
    }
  });

  it("rejects registration swatches as mixed-ink spot targets", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      RegistrationCustom: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 0, k: 255 },
        spotName: "All",
        systemRole: "registration",
        solidity: 0.75,
      },
      MixedRegistration: {
        kind: "mixed-ink",
        components: [{ name: "[Registration]", type: "spot", tint: 40 }],
      },
      MixedCustomRegistration: {
        kind: "mixed-ink",
        components: [{ name: "RegistrationCustom", type: "spot", tint: 25 }],
      },
    });

    expect(engine.getPrintColorSpec("MixedRegistration")).toEqual({ kind: "none" });
    expect(engine.get("MixedRegistration")).toEqual({ c: 0, m: 0, y: 0, k: 0 });
    expect(engine.getCSSColor("MixedRegistration")).toBe("transparent");
    expect(engine.getPrintColorSpec("MixedCustomRegistration")).toEqual({ kind: "none" });
  });

  it("resolves canonical system swatches ahead of document overrides", () => {
    const clean = ColorRegistryEngineImpl.create();
    clean.init({});
    const overridden = ColorRegistryEngineImpl.create();
    const names = ["[Black]", "[Registration]", "[Paper]", "[None]"];
    overridden.init(Object.fromEntries(names.map((name) => [name, {
      kind: "base" as const,
      colorType: "spot" as const,
      colorModel: "cmyk" as const,
      cmyk: { c: 255, m: 0, y: 0, k: 0 },
      spotName: "Fake",
    }])));
    for (const name of names) {
      expect(overridden.getPrintColorSpec(name)).toEqual(clean.getPrintColorSpec(name));
      expect(overridden.get(name)).toEqual(clean.get(name));
      expect(overridden.getCSSColor(name)).toEqual(clean.getCSSColor(name));
    }
  });

  it("rejects system swatch overrides referenced as mixed-ink spot components", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      "[Black]": {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 0, k: 255 },
        spotName: "FakeBlack",
        solidity: 0.9,
      },
      MixedBlackOverride: {
        kind: "mixed-ink",
        components: [{ name: "[Black]", type: "spot", tint: 80 }],
      },
    });

    expect(engine.getPrintColorSpec("MixedBlackOverride")).toEqual({ kind: "none" });
    expect(engine.get("MixedBlackOverride")).toEqual({ c: 0, m: 0, y: 0, k: 0 });
    expect(engine.getCSSColor("MixedBlackOverride")).toBe("transparent");
  });

  it("rejects PDF-reserved spotName values in mixed-ink spot targets", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      FakeAll: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 0, k: 255 },
        spotName: "All",
      },
      FakeNone: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 0, k: 255 },
        spotName: "None",
      },
      MixedFakeAll: {
        kind: "mixed-ink",
        components: [{ name: "FakeAll", type: "spot", tint: 100 }],
      },
      MixedFakeNone: {
        kind: "mixed-ink",
        components: [{ name: "FakeNone", type: "spot", tint: 100 }],
      },
    });

    expect(engine.getPrintColorSpec("MixedFakeAll")).toEqual({ kind: "none" });
    expect(engine.getPrintColorSpec("MixedFakeNone")).toEqual({ kind: "none" });
  });

  it("rejects PDF-reserved swatch key names when spotName is omitted in both direct and mixed-ink specs", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      All: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 255, k: 0 },
      },
      None: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 0, k: 255 },
      },
      Cyan: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 255, m: 0, y: 0, k: 0 },
      },
      Magenta: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
      },
      Yellow: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 255, k: 0 },
      },
      Black: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 0, k: 255 },
      },
      TintOfAll: { kind: "tint", parentName: "All", tint: 50 },
      MixedKeyAll: {
        kind: "mixed-ink",
        components: [{ name: "All", type: "spot", tint: 100 }],
      },
      MixedKeyCyan: {
        kind: "mixed-ink",
        components: [{ name: "Cyan", type: "spot", tint: 80 }],
      },
      MixedKeyMagenta: {
        kind: "mixed-ink",
        components: [{ name: "Magenta", type: "spot", tint: 80 }],
      },
      MixedKeyYellow: {
        kind: "mixed-ink",
        components: [{ name: "Yellow", type: "spot", tint: 80 }],
      },
      MixedKeyBlack: {
        kind: "mixed-ink",
        components: [{ name: "Black", type: "spot", tint: 80 }],
      },
      MixedTintOfAll: {
        kind: "mixed-ink",
        components: [{ name: "TintOfAll", type: "spot", tint: 100 }],
      },
    });

    expect(engine.getPrintColorSpec("All")).toEqual({
      kind: "process",
      cmyk: { c: 0, m: 255, y: 255, k: 0 },
    });
    expect(engine.getPrintColorSpec("None")).toEqual({
      kind: "process",
      cmyk: { c: 0, m: 0, y: 0, k: 255 },
    });
    expect(engine.getPrintColorSpec("Cyan")).toEqual({
      kind: "process",
      cmyk: { c: 255, m: 0, y: 0, k: 0 },
    });
    expect(engine.getPrintColorSpec("Magenta")).toEqual({
      kind: "process",
      cmyk: { c: 0, m: 255, y: 0, k: 0 },
    });
    expect(engine.getPrintColorSpec("Yellow")).toEqual({
      kind: "process",
      cmyk: { c: 0, m: 0, y: 255, k: 0 },
    });
    expect(engine.getPrintColorSpec("Black")).toEqual({
      kind: "process",
      cmyk: { c: 0, m: 0, y: 0, k: 255 },
    });
    expect(engine.getPrintColorSpec("TintOfAll")).toEqual({
      kind: "process",
      cmyk: { c: 0, m: 127.5, y: 127.5, k: 0 },
    });

    for (const name of [
      "MixedKeyAll",
      "MixedKeyCyan",
      "MixedKeyMagenta",
      "MixedKeyYellow",
      "MixedKeyBlack",
      "MixedTintOfAll",
    ] as const) {
      expect(engine.getPrintColorSpec(name)).toEqual({ kind: "none" });
    }
  });

  it("skips [Paper] and [None] mixed-ink spot components consistently", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      MixedPaper: {
        kind: "mixed-ink",
        components: [{ name: "[Paper]", type: "spot", tint: 100 }],
      },
      MixedNone: {
        kind: "mixed-ink",
        components: [{ name: "[None]", type: "spot", tint: 100 }],
      },
      MixedPaperProcess: {
        kind: "mixed-ink",
        components: [
          { name: "[Paper]", type: "spot", tint: 80 },
          { name: "Cyan", type: "process", tint: 50 },
        ],
      },
      MixedNoneProcess: {
        kind: "mixed-ink",
        components: [
          { name: "[None]", type: "spot", tint: 30 },
          { name: "Cyan", type: "process", tint: 50 },
        ],
      },
    });

    for (const name of ["MixedPaper", "MixedNone"] as const) {
      expect(engine.get(name)).toEqual({ c: 0, m: 0, y: 0, k: 0 });
      expect(engine.getCSSColor(name)).toBe("transparent");
      expect(engine.getPrintColorSpec(name)).toEqual({ kind: "none" });
    }
    for (const name of ["MixedPaperProcess", "MixedNoneProcess"] as const) {
      expect(engine.get(name)).toEqual({ c: 128, m: 0, y: 0, k: 0 });
      expect(engine.getCSSColor(name)).toBe(
        rgbToHex(
          blendSubtractiveInksToRgb([
            { rgb: { r: 0, g: 255, b: 255 }, tintPct: 50 },
          ]),
        ),
      );
      expect(engine.getPrintColorSpec(name)).toEqual({
        kind: "process",
        cmyk: { c: 127.5, m: 0, y: 0, k: 0 },
      });
    }
  });
});

describe("ColorResolver systemRole and non-finite tint parity (WU-10-03/04)", () => {
  it("never classifies systemRole swatches as spot even when colorType is spot", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      RegSpot: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 0, k: 255 },
        spotName: "CustomReg",
        systemRole: "registration",
      },
      PaperSpot: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 0, k: 0 },
        spotName: "CustomPaper",
        systemRole: "paper",
      },
      BlackSpot: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 0, k: 255 },
        spotName: "CustomBlack",
        systemRole: "black",
      },
      NoneSpot: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 0, k: 0 },
        spotName: "CustomNone",
        systemRole: "none",
      },
      ReservedProcess: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 255, m: 0, y: 0, k: 0 },
        spotName: "Cyan",
      },
      TintReserved: { kind: "tint", parentName: "ReservedProcess", tint: 50 },
      GoodSpot: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "PANTONE 185 C",
      },
      TintGood: { kind: "tint", parentName: "GoodSpot", tint: 50 },
      MixedReserved: {
        kind: "mixed-ink",
        components: [
          { name: "Cyan", type: "process", tint: 100 },
          { name: "ReservedProcess", type: "spot", tint: 50 },
        ],
      },
    });
    for (const name of ["RegSpot", "PaperSpot", "BlackSpot", "NoneSpot", "ReservedProcess", "TintReserved", "MixedReserved"]) {
      expect(engine.isSpot(name)).toBe(false);
    }
    expect(engine.isSpot("GoodSpot")).toBe(true);
    expect(engine.isSpot("TintGood")).toBe(true);
  });

  it("clamps omitted tint to 100 and explicit non-finite tint to 0", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      GoodSpot: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "PANTONE 185 C",
      },
    });
    expect(engine.getPrintColorSpec("GoodSpot", { tint: undefined })).toMatchObject({ tint: 100 });
    for (const tint of [Number.NaN, Infinity, -Infinity]) {
      expect(engine.getPrintColorSpec("GoodSpot", { tint })).toMatchObject({ tint: 0 });
    }
    expect(engine.getPrintColorSpec("GoodSpot", { tint: -10 })).toMatchObject({ tint: 0 });
    expect(engine.getPrintColorSpec("GoodSpot", { tint: 150 })).toMatchObject({ tint: 100 });
    expect(engine.getPrintColorSpec("GoodSpot", { tint: 42.5 })).toMatchObject({ tint: 42.5 });
  });
});

describe("ColorResolver missing mixed-ink spot component consistency (WU-12-13)", () => {
  it("skips missing spot components identically in CMYK, RGB, and print spec", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      SpotValid: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "PANTONE 185 C",
      },
      MixedMissingPlusProcess: {
        kind: "mixed-ink",
        components: [
          { name: "MissingSpot", type: "spot", tint: 100 },
          { name: "Cyan", type: "process", tint: 50 },
        ],
      },
      MixedMissingPlusValidSpot: {
        kind: "mixed-ink",
        components: [
          { name: "MissingSpot", type: "spot", tint: 100 },
          { name: "SpotValid", type: "spot", tint: 100 },
        ],
      },
    });
    expect(engine.get("MixedMissingPlusProcess")).toEqual({ c: 128, m: 0, y: 0, k: 0 });
    expect(engine.getCSSColor("MixedMissingPlusProcess")).toBe(
      rgbToHex(blendSubtractiveInksToRgb([{ rgb: { r: 0, g: 255, b: 255 }, tintPct: 50 }])),
    );
    const processSpec = engine.getPrintColorSpec("MixedMissingPlusProcess");
    expect(processSpec).toEqual({ kind: "process", cmyk: { c: 127.5, m: 0, y: 0, k: 0 } });
    expect(engine.get("MixedMissingPlusValidSpot")).toEqual({ c: 0, m: 255, y: 0, k: 0 });
    expect(engine.getCSSColor("MixedMissingPlusValidSpot")).toBe(
      rgbToHex(blendSubtractiveInksToRgb([{ rgb: { r: 255, g: 0, b: 255 }, tintPct: 100 }])),
    );
    const spotSpec = engine.getPrintColorSpec("MixedMissingPlusValidSpot");
    expect(spotSpec.kind).toBe("devicen");
    if (spotSpec.kind === "devicen") {
      expect(spotSpec.colorants).toHaveLength(1);
      expect(spotSpec.colorants[0]).toMatchObject({ name: "PANTONE 185 C", type: "spot", tint: 100 });
    }
  });
});

describe("cmykToRgb finite guard (WU-12-16)", () => {
  it("returns finite integer RGB for NaN/Infinity and out-of-range inputs", () => {
    expect(cmykToRgb({ c: Number.NaN, m: Number.POSITIVE_INFINITY, y: -10, k: 300 })).toEqual({
      r: 0,
      g: 0,
      b: 0,
    });
    const result = cmykToRgb({
      c: Number.NaN,
      m: Number.NaN,
      y: Number.NaN,
      k: Number.NaN,
    });
    expect(result).toEqual({ r: 255, g: 255, b: 255 });
    for (const value of Object.values(result)) {
      expect(Number.isFinite(value)).toBe(true);
      expect(Number.isInteger(value)).toBe(true);
    }
  });
});

describe("ColorResolver prototype-safe process lookups (WU-13-09)", () => {
  it("skips prototype-named process/spot components without returning Object prototype methods", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      MixedProto: {
        kind: "mixed-ink",
        components: [
          { name: "constructor", type: "process", tint: 100 },
          { name: "toString", type: "process", tint: 100 },
          { name: "__proto__", type: "process", tint: 100 },
          { name: "Cyan", type: "process", tint: 50 },
        ],
      },
      MixedOnlyProto: {
        kind: "mixed-ink",
        components: [
          { name: "constructor", type: "process", tint: 100 },
          { name: "toString", type: "spot", tint: 100 },
          { name: "__proto__", type: "spot", tint: 100 },
        ],
      },
    });
    const cmyk = engine.get("MixedProto");
    expect(typeof cmyk).toBe("object");
    expect(cmyk.m).toBe(0);
    expect(cmyk.y).toBe(0);
    expect(cmyk.k).toBe(0);
    expect(cmyk.c).toBeGreaterThan(0);
    expect(engine.getCSSColor("MixedProto")).toMatch(/^#[0-9A-F]{6}$/i);
    expect(engine.getPrintColorSpec("MixedProto")).toEqual({
      kind: "process",
      cmyk: { c: 127.5, m: 0, y: 0, k: 0 },
    });
    expect(engine.getPrintColorSpec("MixedOnlyProto")).toEqual({ kind: "none" });
  });

  it("handles malformed mixed-ink components safely without throwing (WU-P18-01 / W3-H1)", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      SpotA: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "SpotA",
      },
      BadArray: {
        kind: "mixed-ink",
        components: undefined as unknown as [],
      },
      NullEntry: {
        kind: "mixed-ink",
        components: [
          null as unknown as { name: string; type: "spot"; tint: number },
          { name: "SpotA", type: "spot", tint: 50 },
        ],
      },
    });
    expect(() => engine.get("BadArray")).not.toThrow();
    expect(() => engine.getCSSColor("BadArray")).not.toThrow();
    expect(engine.getPrintColorSpec("BadArray")).toEqual({ kind: "none" });
    expect(engine.isSpot("BadArray")).toBe(false);

    expect(() => engine.get("NullEntry")).not.toThrow();
    expect(() => engine.getCSSColor("NullEntry")).not.toThrow();
    expect(engine.getPrintColorSpec("NullEntry")).toEqual({
      kind: "devicen",
      colorants: [
        {
          name: "SpotA",
          type: "spot",
          tint: 50,
          alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 } },
        },
      ],
    });
    // Patch 51 (WU-P51-02 / P1A-01): isSpot is fail-closed 1:1 with @publix/core
    // so mixed-ink containing a null component returns false.
    expect(engine.isSpot("NullEntry")).toBe(false);
  });

  it("handles custom systemRole none/paper consistently across get/getCSSColor/getPrintColorSpec (WU-P19-02 / W4-M1)", () => {
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      CustomNone: {
        kind: "base",
        colorType: "process",
        colorModel: "cmyk",
        cmyk: { c: 100, m: 0, y: 0, k: 0 },
        systemRole: "none",
      },
    });
    expect(engine.get("CustomNone")).toEqual({ c: 0, m: 0, y: 0, k: 0 });
    expect(engine.getCSSColor("CustomNone")).toBe("transparent");
    expect(engine.getPrintColorSpec("CustomNone")).toEqual({ kind: "none" });
  });

  it("enforces MAX_DEVICEN_CHANNELS, clones getSwatch cache entries, guards init(null), and falls back invalid Lab spots to K100 (P44 / CORE-LE-01~04)", () => {
    const engine = ColorRegistryEngineImpl.create();
    // CORE-LE-03: init(null) does not throw
    engine.init(null as unknown as Record<string, never>);
    expect(engine.get("[Black]")).toEqual({ c: 0, m: 0, y: 0, k: 255 });

    // CORE-LE-01: 16 spot + 4 process = 20 channels -> { kind: "none" }
    const spots: Record<string, unknown> = {};
    const twentyComps: Array<{ name: string; type: "spot" | "process"; tint: number }> = [];
    for (let i = 1; i <= 16; i += 1) {
      const name = `S${i}`;
      spots[name] = {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 100, y: 0, k: 0 },
        spotName: name,
      };
      twentyComps.push({ name, type: "spot", tint: 50 });
    }
    for (const p of ["Cyan", "Magenta", "Yellow", "Black"]) {
      twentyComps.push({ name: p, type: "process", tint: 20 });
    }
    engine.init({
      ...spots,
      Mix20: { kind: "mixed-ink", components: twentyComps },
      Mix16: { kind: "mixed-ink", components: twentyComps.slice(0, 16) },
      InvalidLabSpot: {
        kind: "base",
        colorType: "spot",
        colorModel: "lab",
        lab: { l: 53, a: 80, b: 67 },
        spotName: "All",
      },
    } as unknown as Parameters<typeof engine.init>[0]);

    expect(engine.getPrintColorSpec("Mix20")).toEqual({ kind: "none" });
    const spec16 = engine.getPrintColorSpec("Mix16");
    expect(spec16.kind).toBe("devicen");
    if (spec16.kind === "devicen") {
      expect(spec16.colorants).toHaveLength(16);
    }

    // CORE-LE-02: mutating getSwatch() return does not corrupt internal cache
    const sw = engine.getSwatch("S1");
    expect(sw?.kind).toBe("base");
    if (sw?.kind === "base" && sw.cmyk) {
      sw.cmyk.c = 123;
    }
    const swAgain = engine.getSwatch("S1");
    if (swAgain?.kind === "base") {
      expect(swAgain.cmyk?.c).toBe(0);
    }
    const mixSw = engine.getSwatch("Mix16");
    if (mixSw?.kind === "mixed-ink") {
      mixSw.components.push({ name: "S1", type: "spot", tint: 10 });
    }
    const mixAgain = engine.getSwatch("Mix16");
    if (mixAgain?.kind === "mixed-ink") {
      expect(mixAgain.components).toHaveLength(16);
    }

    // CORE-LE-04: invalid Lab-only spot ("All") falls back consistently to K100
    expect(engine.getCSSColor("InvalidLabSpot")).toBe("#000000");
    expect(engine.get("InvalidLabSpot")).toEqual({ c: 0, m: 0, y: 0, k: 255 });
    expect(engine.getPrintColorSpec("InvalidLabSpot")).toEqual({
      kind: "process",
      cmyk: { c: 0, m: 0, y: 0, k: 255 },
    });
  });

  it("blocks forbidden keys in _resolveEntry, handles corrupted getSwatch safely, and enforces 16-ch isSpot (P45 / CORE-LE-01~05)", () => {
    const engine = ColorRegistryEngineImpl.create();
    const protoSet = JSON.parse(
      '{"__proto__":{"kind":"base","colorType":"spot","colorModel":"cmyk","cmyk":{"c":0,"m":255,"y":0,"k":0},"spotName":"Evil"},"123":{"c":0,"m":255,"y":0,"k":0},"TintOfProto":{"kind":"tint","parentName":"__proto__","tint":50}}',
    );
    engine.init(protoSet);
    expect(engine.isSpot("__proto__")).toBe(false);
    expect(engine.isSpot("TintOfProto")).toBe(false);
    expect(engine.get("__proto__")).toEqual({ c: 0, m: 0, y: 0, k: 255 });
    expect(engine.get(123 as never)).toEqual({ c: 0, m: 0, y: 0, k: 255 });

    const spots: Record<string, unknown> = {};
    for (let i = 1; i <= 17; i += 1) {
      spots[`S${i}`] = {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 100, y: 0, k: 0 },
        spotName: `S${i}`,
      };
    }
    const makeComps = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ name: `S${i + 1}`, type: "spot" as const, tint: 50 }));
    engine.init({
      ...spots,
      Mix16: { kind: "mixed-ink", components: makeComps(16) },
      Mix17: { kind: "mixed-ink", components: makeComps(17) },
      BadNull: { kind: "mixed-ink", components: null },
    } as unknown as Parameters<typeof engine.init>[0]);
    expect(engine.isSpot("Mix16")).toBe(true);
    expect(engine.isSpot("Mix17")).toBe(false);
    expect(() => engine.getSwatch("BadNull")).not.toThrow();
    expect((engine.getSwatch("BadNull") as unknown as { components: unknown }).components).toBeNull();
  });

  it("enforces Patch 49 mixed-ink & base systemRole invariants, tint description, non-enum legacy, and Lab-only SC-D4 contract (WU-P49-02, WU-P49-03)", () => {
    // 1. mixed-ink invariants (WU-P49-02)
    expect(() =>
      sanitizeSwatchForSerialization({
        kind: "mixed-ink",
        components: [
          { name: "SpotA", type: "spot", tint: 30 },
          { name: "SpotA", type: "spot", tint: 60 },
        ],
      }),
    ).toThrow(RangeError);
    expect(() =>
      sanitizeSwatchForSerialization({
        kind: "mixed-ink",
        components: [
          { name: "Red", type: "process", tint: 30 },
          { name: "SpotA", type: "spot", tint: 60 },
        ],
      }),
    ).toThrow(RangeError);
    expect(() =>
      sanitizeSwatchForSerialization({
        kind: "mixed-ink",
        components: [{ name: "[Black]", type: "spot", tint: 50 }],
      }),
    ).toThrow(RangeError);
    expect(() =>
      sanitizeSwatchForSerialization({
        kind: "mixed-ink",
        components: [{ name: "Cyan", type: "process", tint: 50 }],
      }),
    ).toThrow(RangeError);
    const sparseComps = new Array<{ name: string; type: "spot"; tint: number }>(2);
    sparseComps[1] = { name: "SpotA", type: "spot", tint: 50 };
    expect(() =>
      sanitizeSwatchForSerialization({
        kind: "mixed-ink",
        components: sparseComps,
      }),
    ).toThrow(RangeError);

    // 2. base systemRole invariants (WU-P49-02)
    expect(() =>
      sanitizeSwatchForSerialization({
        kind: "base",
        colorType: "process",
        colorModel: "cmyk",
        systemRole: "registration",
        cmyk: { c: 255, m: 255, y: 255, k: 255 },
      }),
    ).toThrow(RangeError);
    expect(() =>
      sanitizeSwatchForSerialization({
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        systemRole: "registration",
        spotName: "CustomReg",
        cmyk: { c: 255, m: 255, y: 255, k: 255 },
      }),
    ).toThrow(RangeError);
    for (const role of ["none", "paper", "black"] as const) {
      expect(() =>
        sanitizeSwatchForSerialization({
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          systemRole: role,
          cmyk: { c: 0, m: 0, y: 0, k: 0 },
        }),
      ).toThrow(RangeError);
    }

    // 3. non-enumerable legacy extra rejected (WU-P49-03 / L-03)
    const legacyNonEnum: Record<string, unknown> = { c: 0, m: 255, y: 0, k: 0 };
    Object.defineProperty(legacyNonEnum, "extra", { value: 1, enumerable: false });
    expect(() =>
      sanitizeSwatchForSerialization(legacyNonEnum as unknown as ColorSwatchEntry),
    ).toThrow(RangeError);

    // 4. tint description preserved & Lab-only Spot SC-D4 contract (WU-P49-03 / L-01, M-02)
    const engine = ColorRegistryEngineImpl.create();
    engine.init({
      LabSpot: {
        kind: "base",
        colorType: "spot",
        colorModel: "lab",
        lab: { l: 53, a: 80, b: 67 },
        spotName: "PANTONE 185 C",
      },
      LabSpotTint: {
        kind: "tint",
        parentName: "LabSpot",
        tint: 50,
        description: "반농도 별색",
      },
    });
    expect(engine.getSwatch("LabSpotTint")?.description).toBe("반농도 별색");
    expect(engine.getCSSColor("LabSpot")).toMatch(/^#[0-9a-f]{6}$/i);
    expect(engine.getCSSColor("LabSpot")).not.toBe("#000000");
    expect(engine.getPrintColorSpec("LabSpot")).toMatchObject({
      kind: "spot",
      spotName: "PANTONE 185 C",
      alternate: { model: "lab", lab: { l: 53, a: 80, b: 67 } },
    });
    // SC-D4: no approximate Lab -> CMYK formula in legacy get()
    expect(engine.get("LabSpot")).toEqual({ c: 0, m: 0, y: 0, k: 255 });
  });
});

describe("P50 matrix A: ColorResolver forbidden/non-string keys and non-enumerable legacy guards", () => {
  it("A-01: rejects non-enumerable legacy own keys and extra keys across normalizeSwatchEntry and ColorResolver.get", () => {
    const engine = new ColorResolver();
    const nonEnumC: Record<string, unknown> = { m: 0, y: 0, k: 0 };
    Object.defineProperty(nonEnumC, "c", { value: 0, enumerable: false });
    expect(isLegacyCmykColor(nonEnumC as unknown as ColorSwatchEntry)).toBe(false);
    expect(() => normalizeSwatchEntry(nonEnumC as unknown as ColorSwatchEntry)).toThrow(RangeError);
    expect(() => sanitizeSwatchForSerialization(nonEnumC as unknown as ColorSwatchEntry)).toThrow(
      RangeError,
    );

    const nonEnumExtra: Record<string, unknown> = { c: 0, m: 255, y: 0, k: 0 };
    Object.defineProperty(nonEnumExtra, "extra", { value: true, enumerable: false });
    expect(isLegacyCmykColor(nonEnumExtra as unknown as ColorSwatchEntry)).toBe(false);
    expect(() => normalizeSwatchEntry(nonEnumExtra as unknown as ColorSwatchEntry)).toThrow(
      RangeError,
    );
    expect(() =>
      sanitizeSwatchForSerialization(nonEnumExtra as unknown as ColorSwatchEntry),
    ).toThrow(RangeError);

    engine.init({ BadLegacy: nonEnumExtra as unknown as ColorSwatchEntry });
    expect(engine.get("BadLegacy")).toEqual({ c: 0, m: 0, y: 0, k: 255 });
  });

  it("A-09: isolates forbidden and non-string keys across all ColorResolver query APIs", () => {
    const engine = new ColorResolver();
    const set = JSON.parse(
      '{"__proto__":{"kind":"base","colorType":"spot","colorModel":"cmyk","cmyk":{"c":0,"m":255,"y":0,"k":0}},"constructor":{"c":0,"m":0,"y":0,"k":0},"prototype":{"c":0,"m":0,"y":0,"k":0},"SpotA":{"kind":"base","colorType":"spot","colorModel":"cmyk","cmyk":{"c":0,"m":255,"y":0,"k":0},"spotName":"SpotA"}}',
    ) as CMYKColorSet;
    engine.init(set);

    const badKeys: unknown[] = ["__proto__", "constructor", "prototype", "toString", null, undefined, 123, {}];
    for (const key of badKeys) {
      expect(engine.has(key as string)).toBe(false);
      expect(engine.isSpot(key as string)).toBe(false);
      expect(engine.rawEntry(key as string)).toBeUndefined();
      expect(() => engine.getSwatch(key as string)).not.toThrow();
      expect(engine.getSwatch(key as string)).toBeUndefined();
      expect(engine.get(key as string)).toEqual({ c: 0, m: 0, y: 0, k: 255 });
      expect(engine.getCSSColor(key as string)).toBe("#000000");
      expect(engine.getPrintColorSpec(key as string)).toEqual({
        kind: "process",
        cmyk: { c: 0, m: 0, y: 0, k: 255 },
      });
    }
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, "SpotA")).toBe(false);
    expect(engine.has("default")).toBe(false);
    expect(() => engine.isSpot("default")).toThrow(/reserved name/);
  });

  it("P69-M-G (WU-P69-08): _applyInkManagerOverridesToSpec resolves colliding NFC keys deterministically by UTF-16 order", () => {
    const engine = new ColorResolver();
    engine.init({
      SPOT: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "SPOT",
      },
    });
    const spec1 = engine.getPrintColorSpec("SPOT", {
      applyInkManagerOverrides: true,
      inkManager: { inks: { spot: { solidity: 0.1 }, SPOT: { solidity: 0.9 } } },
    });
    const spec2 = engine.getPrintColorSpec("SPOT", {
      applyInkManagerOverrides: true,
      inkManager: { inks: { SPOT: { solidity: 0.9 }, spot: { solidity: 0.1 } } },
    });
    expect(spec1.kind === "spot" ? spec1.solidity : undefined).toBe(0.9);
    expect(spec2.kind === "spot" ? spec2.solidity : undefined).toBe(0.9);
  });
});
