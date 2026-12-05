import { describe, expect, it } from "vitest";
import { ImageEngine } from "./image-engine";
import type { RgbaData } from "./image-engine";
import { PageEngine } from "./page-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { overlayHashKey } from "./paragraph-overlap";

/**
 * 10x10 RGBA 이미지 생성 헬퍼:
 * - topLeftOpaque: 좌상단 사분면만 불투명 (x < 5 && y < 5) -> 비대칭 테스트용
 */
const makeQuadrantRgba = (): RgbaData => {
  const width = 10;
  const height = 10;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 5; x++) {
      const idx = (y * width + x) * 4;
      data[idx] = 255;
      data[idx + 3] = 255;
    }
  }
  return { data, width, height };
}

describe("image-transform — serialization, flipLayout, & honest overlap", () => {
  it("omits flipX/flipY/rotation when default (byte-identical serialization)", () => {
    const engine = ImageEngine.create({
      url: "test.png",
      dpi: 72,
      textWrapMode: "contour",
      objectFit: "fill",
      flipX: false,
      flipY: false,
      rotation: 0,
    });
    engine.contentAbsRect = { absLeft: 0, absTop: 0, absWidth: 20, absHeight: 20 };
    engine.layout();

    const extracted = engine.extractData;
    expect("flipX" in extracted).toBe(false);
    expect("flipY" in extracted).toBe(false);
    expect("rotation" in extracted).toBe(false);

    engine.flipX = true;
    engine.flipY = true;
    engine.rotation = 270; // normalizes to -90
    engine.layout();
    const updated = engine.extractData;
    expect(updated.flipX).toBe(true);
    expect(updated.flipY).toBe(true);
    expect(updated.rotation).toBe(-90);

    engine.flipX = false;
    engine.flipY = false;
    engine.rotation = 360; // normalizes to 0 -> omitted
    engine.layout();
    const reset = engine.extractData;
    expect("flipX" in reset).toBe(false);
    expect("flipY" in reset).toBe(false);
    expect("rotation" in reset).toBe(false);
  });

  it("mirrors contour overlap accurately on flipX and flipY", () => {
    const engine = ImageEngine.create({
      url: "quad.png",
      dpi: 72,
      textWrapMode: "contour",
      objectFit: "fill",
    });
    engine.contentAbsRect = { absLeft: 0, absTop: 0, absWidth: 20, absHeight: 20 };
    engine.rgbaData = makeQuadrantRgba();
    engine.layout();

    const topLine = { left: 0, right: 20, top: 2, bottom: 4, width: 20, height: 2 };
    const bottomLine = { left: 0, right: 20, top: 12, bottom: 14, width: 20, height: 2 };

    // Default: opaque in [0, 10] x [0, 10]
    const res0 = engine.computeTextWrap(topLine);
    expect(res0.direction).toBe("PART");
    expect(res0.parts[0].x1).toBeCloseTo(0, 5);
    expect(res0.parts[0].x2).toBeCloseTo(10, 5);
    expect(engine.computeTextWrap(bottomLine).direction).toBe("NONE");

    // flipX: opaque moves to [10, 20] x [0, 10]
    engine.flipX = true;
    engine.layout();
    const resFx = engine.computeTextWrap(topLine);
    expect(resFx.direction).toBe("PART");
    expect(resFx.parts[0].x1).toBeCloseTo(10, 5);
    expect(resFx.parts[0].x2).toBeCloseTo(20, 5);
    expect(engine.computeTextWrap(bottomLine).direction).toBe("NONE");

    // flipX + flipY: opaque moves to [10, 20] x [10, 20]
    engine.flipY = true;
    engine.layout();
    expect(engine.computeTextWrap(topLine).direction).toBe("NONE");
    const resFxFy = engine.computeTextWrap(bottomLine);
    expect(resFxFy.direction).toBe("PART");
    expect(resFxFy.parts[0].x1).toBeCloseTo(10, 5);
    expect(resFxFy.parts[0].x2).toBeCloseTo(20, 5);
  });

  it("computes rotated contour overlap and 4-way textWrapOffset accurately", () => {
    const engine = ImageEngine.create({
      url: "quad.png",
      dpi: 72,
      textWrapMode: "contour",
      objectFit: "fill",
      rotation: 90,
      textWrapOffset: { top: 0, right: 2, bottom: 0, left: 1 },
    });
    engine.contentAbsRect = { absLeft: 0, absTop: 0, absWidth: 20, absHeight: 20 };
    engine.rgbaData = makeQuadrantRgba();
    engine.layout();

    // Top-left [0, 10] x [0, 10] rotated +90° around (10, 10) -> top-right [10, 20] x [0, 10]
    const topLine = { left: 0, right: 20, top: 2, bottom: 4, width: 20, height: 2 };
    const bottomLine = { left: 0, right: 20, top: 14, bottom: 16, width: 20, height: 2 };

    const resTop = engine.computeTextWrap(topLine);
    expect(resTop.direction).toBe("PART");
    // Opaque x in [10, 20], expanded by left=1 -> 9, right=2 -> 20 (clamped to lineWidth 20)
    expect(resTop.parts[0].x1).toBeCloseTo(9, 1);
    expect(resTop.parts[0].x2).toBeCloseTo(20, 1);
    expect(engine.computeTextWrap(bottomLine).direction).toBe("NONE");
  });

  it("clips rotated bounding-box overlap to contentAbsRect honestly", () => {
    const engine = ImageEngine.create({
      url: "wide.png",
      dpi: 72,
      textWrapMode: "bounding-box",
      objectFit: "none",
      x: 0,
      y: 5,
      width: 20,
      height: 10,
      rotation: 45,
    });
    engine.contentAbsRect = { absLeft: 0, absTop: 0, absWidth: 20, absHeight: 20 };
    engine.layout();

    // At y in [0.5, 1.5], the 45°-rotated 20x10 rect has a narrower x-span than the full frame [0, 20]
    const topBand = { left: 0, right: 20, top: 0.5, bottom: 1.5, width: 20, height: 1 };
    const res = engine.computeTextWrap(topBand);
    expect(res.direction).toBe("PART");
    expect(res.parts[0].x1).toBeGreaterThan(0);
    expect(res.parts[0].x2).toBeLessThan(20);
  });

  it("updates overlayHashKey only when flipX/flipY/rotation are non-default and flips child ImageEngine in FrameEngine.flipLayout", () => {
    const fonts = FontLoaderEngineImpl.create();
    const colors = ColorRegistryEngineImpl.create();
    const page = PageEngine.create(
      {
        width: 100,
        height: 100,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.25 },
        textStyle: { fontFamily: "sans-serif", fontSize: 4 },
        children: [],
      },
      fonts,
      colors,
    );
    page.layout([
      {
        type: "frame",
        id: "f1",
        position: "absolute",
        left: 0,
        top: 0,
        width: 20,
        height: 20,
        children: {
          type: "image",
          id: "img1",
          url: "a.png",
          dpi: 72,
          objectFit: "fill",
        },
      },
    ]);
    const baseFrame = page.childFrameEngines[0]!;
    const keyDefault = overlayHashKey(baseFrame, 0, 0);
    expect(keyDefault).not.toContain(",fx:");
    expect(keyDefault).not.toContain(",fy:");
    expect(keyDefault).not.toContain(",ir:");

    baseFrame.flipLayout("horizontal", {
      columns: 1,
      heightLines: 1,
      innerWidth: 20,
      innerHeight: 20,
      width: 20,
      height: 20,
      isDocument: false,
    }, new Map());
    const imgEngine = baseFrame.contentElement as ImageEngine;
    expect(imgEngine.flipX).toBe(true);

    const keyFlipped = overlayHashKey(baseFrame, 0, 0);
    expect(keyFlipped).toContain(",fx:1");
    expect(keyFlipped).not.toBe(keyDefault);
  });

  it("clips rotated bounding-box overlap to ellipse clipShape honestly", () => {
    const engine = ImageEngine.create({
      url: "wide.png",
      dpi: 72,
      textWrapMode: "bounding-box",
      objectFit: "fill",
      rotation: 45,
    });
    engine.contentAbsRect = { absLeft: 0, absTop: 0, absWidth: 20, absHeight: 20 };
    engine.clipShape = "ellipse";
    engine.layout();

    // At y in [0, 0.5] (very top of 20x20 ellipse centered at (10,10) with r=10),
    // the ellipse chord at y=0.5 has half-width sqrt(10^2 - 9.5^2) ≈ 3.12 -> [6.88, 13.12]
    const topBand = { left: 0, right: 20, top: 0, bottom: 0.5, width: 20, height: 0.5 };
    const res = engine.computeTextWrap(topBand);
    expect(res.direction).toBe("PART");
    expect(res.parts[0].x1).toBeGreaterThan(6);
    expect(res.parts[0].x2).toBeLessThan(14);
  });

  it("uses rotated pixel pitch for non-square pixels rotated 90°", () => {
    // 10x2 image stretched to 40x10mm -> unrotated px width = 4mm, px height = 5mm.
    // Rotated 90° around (20, 5): px height becomes horizontal pitch = 5mm!
    const width = 10;
    const height = 2;
    const data = new Uint8Array(width * height * 4);
    // Only top-left pixel (0, 0) opaque
    data[3] = 255;
    const engine = ImageEngine.create({
      url: "stretch.png",
      dpi: 72,
      textWrapMode: "contour",
      objectFit: "none",
      x: 0,
      y: 0,
      width: 40,
      height: 10,
      rotation: 90,
    });
    engine.contentAbsRect = { absLeft: 0, absTop: 0, absWidth: 40, absHeight: 40 };
    engine.rgbaData = { data, width, height };
    engine.layout();

    // Pixel (0,0) center is (2, 2.5). Relative to (20, 5): (-18, -2.5).
    // Rotated +90°: (2.5, -18) + (20, 5) = (22.5, -13) -> clipped out by contentAbsRect (y >= 0).
    // Now put opaque pixel at (4, 0): center (18, 2.5) -> rel (-2, -2.5) -> rot90 (2.5, -2) + (20, 5) = (22.5, 3).
    data[3] = 0;
    data[(0 * width + 4) * 4 + 3] = 255;
    engine.rgbaData = { data, width, height };

    const band = { left: 0, right: 40, top: 2, bottom: 4, width: 40, height: 2 };
    const res = engine.computeTextWrap(band);
    expect(res.direction).toBe("PART");
    // Width of span around 22.5 should reflect 5mm rotated pitch ([20, 25]) rather than 4mm
    expect(res.parts[0].x2 - res.parts[0].x1).toBeCloseTo(5, 1);
  });

  it("wraps paragraph text around rotated frame + rotated image combined in PageEngine", async () => {
    const { readFileSync } = await import("node:fs");
    const { dirname, resolve } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const __dirname = dirname(fileURLToPath(import.meta.url));
    const fontB64 = readFileSync(resolve(__dirname, "../../examples/fonts/KMIBMyoungjo.ttf")).toString("base64");

    const fonts = FontLoaderEngineImpl.create();
    await fonts.init([{ family: "Myoungjo", base64Data: fontB64 }]);
    const colors = ColorRegistryEngineImpl.create();
    colors.init({ black: { c: 0, m: 0, y: 0, k: 255 } });

    const page = PageEngine.create(
      {
        width: 100,
        height: 100,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.2 },
        textStyle: { fontFamily: "Myoungjo", fontSize: 4 },
        children: [],
      },
      fonts,
      colors,
    );

    const baseChildren = (imgRot: number, flipX: boolean) => [
      {
        type: "frame" as const,
        id: "text-f",
        position: "absolute" as const,
        left: 0,
        top: 0,
        width: 80,
        height: 40,
        zIndex: 1,
        children: {
          type: "text-frame" as const,
          id: "tf1",
          content: "가나다라마바사아자차카타파하가나다라마바사아자차카타파하",
        },
      },
      {
        type: "frame" as const,
        id: "img-f",
        position: "absolute" as const,
        left: 10,
        top: 0,
        width: 20,
        height: 20,
        zIndex: 2,
        rotation: 90,
        children: {
          type: "image" as const,
          id: "img1",
          url: "quad.png",
          dpi: 72,
          objectFit: "fill" as const,
          textWrapMode: "contour" as const,
          flipX,
          rotation: imgRot,
        },
      },
    ];

    page.layout(baseChildren(0, false));
    const imgFrame1 = page.childFrameEngines[1]!;
    (imgFrame1.contentElement as ImageEngine).rgbaData = makeQuadrantRgba();
    page.layout(baseChildren(0, false));
    const charsBefore = page.printPostData.find((p) => p.data.id === "tf1")?.chars;

    page.layout(baseChildren(180, true));
    const charsAfter = page.printPostData.find((p) => p.data.id === "tf1")?.chars;
    expect(charsBefore).toBeDefined();
    expect(charsAfter).toBeDefined();
    expect(charsAfter).not.toEqual(charsBefore);
  });
});
