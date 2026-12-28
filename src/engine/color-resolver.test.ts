import { beforeEach, describe, expect, it } from "vitest";
import type { CMYKColorSet, MixedInkColorSwatch, BaseColorSwatch, TintColorSwatch } from "@/types";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { ColorRegistry } from "@/resource/color-registry";
import {
  applyTintToRgb,
  blendSubtractiveInksToRgb,
  labD50ToSrgb,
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

describe("ColorResolver.isSpot recursive tint chains", () => {
  it("classifies nested tint chains, guards cycles, and excludes registration tints", () => {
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
      MixedNestedTint: {
        kind: "mixed-ink",
        components: [{ name: "Tint2", type: "spot", tint: 50 }],
      },
    });

    expect(engine.isSpot("Tint1")).toBe(true);
    expect(engine.isSpot("Tint2")).toBe(true);
    expect(engine.isSpot("MixedNestedTint")).toBe(true);
    expect(engine.isSpot("ProcessTint2")).toBe(false);
    expect(engine.isSpot("RegistrationTint")).toBe(false);
    expect(engine.isSpot("CycleA")).toBe(false);
  });
});
