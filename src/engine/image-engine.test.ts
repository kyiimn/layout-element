import { describe, expect, it } from "vitest";
import { ImageEngine, colorizeGrayscalePixels } from "./image-engine";

describe("colorizeGrayscalePixels tint percentage scaling (WU-11-01)", () => {
  const black = new Uint8Array([0, 0, 0, 255]);
  const red = { r: 255, g: 0, b: 0 };

  it("uses 0-100 percent tint: 50% black -> (255,128,128,255)", () => {
    const out = colorizeGrayscalePixels(black, red, 50);
    expect(Array.from(out)).toEqual([255, 128, 128, 255]);
  });

  it("maps 0% to white and 100% to the solid spot color", () => {
    expect(Array.from(colorizeGrayscalePixels(black, red, 0))).toEqual([255, 255, 255, 255]);
    expect(Array.from(colorizeGrayscalePixels(black, red, 100))).toEqual([255, 0, 0, 255]);
  });

  it("clamps NaN/-10 to 0% and >100 to 100%", () => {
    expect(Array.from(colorizeGrayscalePixels(black, red, Number.NaN))).toEqual([255, 255, 255, 255]);
    expect(Array.from(colorizeGrayscalePixels(black, red, -10))).toEqual([255, 255, 255, 255]);
    expect(Array.from(colorizeGrayscalePixels(black, red, 150))).toEqual([255, 0, 0, 255]);
  });
});


describe("ImageEngine colorizeTint normalization (WU-11-05)", () => {
  it("normalizes NaN/Infinity colorizeTint to 0 and omits 100", () => {
    const engine = ImageEngine.create({
      url: "a.png",
      dpi: 300,
      colorizeColor: "SpotA",
      textWrapMode: "none",
      objectFit: "fill",
      colorizeTint: Number.NaN,
    });
    engine.contentAbsRect = { absLeft: 0, absTop: 0, absWidth: 10, absHeight: 10 };
    engine.layout();
    expect(engine.extractData.colorizeTint).toBe(0);

    const inf = ImageEngine.create({
      url: "a.png",
      dpi: 300,
      colorizeColor: "SpotA",
      textWrapMode: "none",
      objectFit: "fill",
      colorizeTint: Number.POSITIVE_INFINITY,
    });
    inf.contentAbsRect = { absLeft: 0, absTop: 0, absWidth: 10, absHeight: 10 };
    inf.layout();
    expect(inf.extractData.colorizeTint).toBe(0);

    const full = ImageEngine.create({
      url: "a.png",
      dpi: 300,
      colorizeColor: "SpotA",
      textWrapMode: "none",
      objectFit: "fill",
      colorizeTint: 100,
    });
    full.contentAbsRect = { absLeft: 0, absTop: 0, absWidth: 10, absHeight: 10 };
    full.layout();
    expect("colorizeTint" in full.extractData).toBe(false);
  });

  it("P50 matrix E-01 (L-11): tolerates ready:false and minimal colorRegistry stubs in buildPrintPostData", () => {
    const img = ImageEngine.create({
      url: "a.png",
      dpi: 300,
      colorizeColor: "SpotA",
      textWrapMode: "none",
      objectFit: "fill",
    });
    img.contentAbsRect = { absLeft: 0, absTop: 0, absWidth: 10, absHeight: 10 };
    img.layout();
    const absRect = { absLeft: 0, absTop: 0, absWidth: 10, absHeight: 10 };
    expect(() =>
      img.buildPrintPostData(absRect, undefined, undefined, {
        colorRegistry: { ready: false },
      } as never),
    ).not.toThrow();
    expect(() =>
      img.buildPrintPostData(absRect, undefined, undefined, {
        colorRegistry: { ready: true },
      } as never),
    ).not.toThrow();
  });
});
