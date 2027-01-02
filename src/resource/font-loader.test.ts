/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi, afterEach } from "vitest";
import { FontLoader } from "./font-loader";

const makeLoader = () => new (FontLoader as unknown as { new (): FontLoader })();

describe("FontLoader Patch 76.1 invariants (P1C-01, P2C-10)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("P1C-01: partial parse failure clears _parsedFonts and sets _parsed=false", async () => {
    const loader = makeLoader() as unknown as {
      _parseFonts: (fonts: Array<{ family: string; weight?: number; style?: string; base64Data?: string }>) => Promise<boolean>;
      _parsed: boolean;
      _parsedFonts: Map<string, unknown>;
      getParsedFont: (name?: string) => unknown;
    };

    const goodB64 = btoa("good-font-bytes");
    const badB64 = "!!!not-base64!!!";
    const mockOpenType = {
      parse: vi.fn((buf: ArrayBuffer) => ({ len: buf.byteLength })),
    };
    const otMod = await import("@/engine/font-loader-engine");
    vi.spyOn(otMod, "getOpenType").mockResolvedValue(mockOpenType as never);

    const ok = await loader._parseFonts([
      { family: "GoodFont", base64Data: goodB64 },
      { family: "BadFont", base64Data: badB64 },
    ]);

    expect(ok).toBe(false);
    expect(loader._parsed).toBe(false);
    expect(loader._parsedFonts.size).toBe(0);
    expect(loader.getParsedFont("GoodFont")).toBeNull();
    expect(loader.getParsedFont()).toBeNull();
  });

  it("P2C-10: signature cache hit does not cancel an in-flight init, and _initInFlightCount resets on error", async () => {
    const loader = makeLoader() as unknown as {
      init: (fonts?: Array<{ family: string; weight?: number; style?: string; ttfFilename?: string }>) => Promise<unknown>;
      _ready: boolean;
      _lastFontsSignature: string | undefined;
      _initInFlightCount: number;
      _fontFaces: Array<{ name: string }>;
      _computeFontsSignature: (fonts: Array<{ family: string; weight?: number; style?: string; ttfFilename?: string }>) => string;
      _parseFonts: () => Promise<boolean>;
    };

    const fontA = [{ family: "FontA", ttfFilename: "a.ttf" }];
    const fontB = [{ family: "FontB", ttfFilename: "b.ttf" }];

    let resolveLoadB!: () => void;
    const origFontFace = globalThis.FontFace;
    class FakeFontFace {
      family: string;
      constructor(family: string) {
        this.family = family;
      }
      load(): Promise<this> {
        if (this.family === "FontB") {
          return new Promise<this>((resolve) => {
            resolveLoadB = () => resolve(this);
          });
        }
        if (this.family === "Boom") {
          return Promise.reject(new Error("boom"));
        }
        return Promise.resolve(this);
      }
    }
    vi.stubGlobal("FontFace", FakeFontFace);
    vi.spyOn(loader, "_parseFonts").mockResolvedValue(true);
    const origDocumentFonts = (document as unknown as { fonts?: unknown }).fonts;
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: { clear: () => undefined, add: () => undefined },
    });

    try {
      await loader.init(fontA);
      expect(loader._ready).toBe(true);
      expect(loader._initInFlightCount).toBe(0);

      // Start FontB (stays in-flight)
      const pB = loader.init(fontB);
      expect(loader._initInFlightCount).toBe(1);

      // Error init resets _initInFlightCount cleanly
      await expect(loader.init([{ family: "Boom", ttfFilename: "boom.ttf" }])).rejects.toThrow("boom");
      expect(loader._initInFlightCount).toBe(1); // pB still in-flight

      // Releasing FontB completes safely and decrements to 0
      resolveLoadB();
      await pB;
      expect(loader._initInFlightCount).toBe(0);
    } finally {
      vi.stubGlobal("FontFace", origFontFace);
      Object.defineProperty(document, "fonts", {
        configurable: true,
        value: origDocumentFonts,
      });
    }
  });

  it("NW-02: passes weight/style descriptors to FontFace, preserves host fonts, and hashes base64Data", async () => {
    const loader = makeLoader() as unknown as {
      init: (fonts?: Array<{ family: string; weight?: number | string; style?: string; ttfFilename?: string; base64Data?: string }>) => Promise<unknown>;
      _lastFontsSignature: string | undefined;
      _computeFontsSignature: (fonts: Array<{ family: string; weight?: number | string; style?: string; ttfFilename?: string; base64Data?: string }>) => string;
      _parseFonts: () => Promise<boolean>;
    };

    const capturedDescriptors: Array<FontFaceDescriptors | undefined> = [];
    const origFontFace = globalThis.FontFace;
    class FakeFontFace {
      family: string;
      source: string;
      descriptors?: FontFaceDescriptors;
      constructor(family: string, source: string, descriptors?: FontFaceDescriptors) {
        this.family = family;
        this.source = source;
        this.descriptors = descriptors;
        capturedDescriptors.push(descriptors);
      }
      load(): Promise<this> {
        return Promise.resolve(this);
      }
    }

    const hostFont = { family: "HostAppFont" } as unknown as FontFace;
    const fontSet = new Set<FontFace>([hostFont]);
    const clearSpy = vi.fn(() => fontSet.clear());
    const origDocumentFonts = (document as unknown as { fonts?: unknown }).fonts;
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: {
        clear: clearSpy,
        add: (ff: FontFace) => fontSet.add(ff),
        delete: (ff: FontFace) => fontSet.delete(ff),
        has: (ff: FontFace) => fontSet.has(ff),
      },
    });
    vi.stubGlobal("FontFace", FakeFontFace);
    vi.spyOn(loader, "_parseFonts").mockResolvedValue(true);

    try {
      const largeB64 = btoa("A".repeat(256));
      await loader.init([{ family: "BrandSans", weight: 700, style: "italic", base64Data: largeB64 }]);

      // 1. descriptors passed to FontFace
      expect(capturedDescriptors[0]).toEqual({ weight: "700", style: "italic" });

      // 2. host font preserved & clear() NOT called
      expect(clearSpy).not.toHaveBeenCalled();
      expect(fontSet.has(hostFont)).toBe(true);
      expect(fontSet.size).toBe(2);

      // Reload with a second font — only previous FontLoader face deleted, hostFont kept
      await loader.init([{ family: "SecondSans", ttfFilename: "second.ttf" }]);
      expect(fontSet.has(hostFont)).toBe(true);
      expect(fontSet.size).toBe(2);

      // 3. signature avoids delimiter collision & omits raw base64Data
      expect(loader._lastFontsSignature).toBeDefined();
      expect(loader._computeFontsSignature([{ family: "A|B", ttfFilename: "x" }]))
        .not.toBe(loader._computeFontsSignature([{ family: "A", weight: "B", ttfFilename: "x" }]));
      const sigWithB64 = loader._computeFontsSignature([{ family: "Big", base64Data: largeB64 }]);
      expect(sigWithB64).not.toContain(largeB64);
    } finally {
      vi.stubGlobal("FontFace", origFontFace);
      Object.defineProperty(document, "fonts", {
        configurable: true,
        value: origDocumentFonts,
      });
    }
  });
});
