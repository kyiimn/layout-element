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
});
