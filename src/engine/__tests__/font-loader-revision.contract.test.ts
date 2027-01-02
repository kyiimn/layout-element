import { describe, expect, it } from "vitest";
import { FontLoaderEngineImpl } from "../font-loader-engine";
import {
  arePaintResourcesEquivalent,
  buildPaintCacheKey,
  getFontLoaderRevision,
} from "../paint-cache-key";
import { TextFrameEngine } from "../text-frame-engine";
import type { ColorRegistryEngine, EngineResources, FontLoaderEngine, ParsedFont } from "../types";

const createMockParsedFont = (advanceWidth: number): ParsedFont =>
  ({
    unitsPerEm: 1000,
    charToGlyph: () => ({ advanceWidth }),
    charToGlyphIndex: () => 1,
  }) as unknown as ParsedFont;

const createMockColorRegistry = (revision = 1): ColorRegistryEngine =>
  ({
    revision,
    getColor: () => undefined,
    getSwatch: () => undefined,
  }) as unknown as ColorRegistryEngine;

describe("font-loader revision & cache invalidation contract (NG-01/NG-02)", () => {
  it("monotonically increments FontLoaderEngineImpl.revision across init() calls", async () => {
    const engine = FontLoaderEngineImpl.create();
    expect(engine.revision).toBe(0);

    await engine.init([]);
    const revAfterFirst = engine.revision;
    expect(revAfterFirst).toBeGreaterThan(0);

    await engine.init([]);
    expect(engine.revision).toBeGreaterThan(revAfterFirst);
  });

  it("returns false from arePaintResourcesEquivalent when fontLoader.revision changes on same ref", () => {
    let rev = 1;
    const fl: FontLoaderEngine = {
      ready: true,
      get revision() {
        return rev;
      },
      init: async () => {},
      getParsedFont: () => null,
      getFontFamily: () => "TestFont",
    };
    const cr = createMockColorRegistry(3);
    const res: EngineResources = {
      ppm: 4,
      fontLoader: fl,
      colorRegistry: cr,
    };

    expect(getFontLoaderRevision(fl)).toBe(1);
    expect(arePaintResourcesEquivalent(res, res, 3, 1)).toBe(true);

    rev = 2;
    expect(arePaintResourcesEquivalent(res, res, 3, 1)).toBe(false);
    expect(arePaintResourcesEquivalent(res, res, 3, 2)).toBe(true);
  });

  it("produces distinct buildPaintCacheKey values when fontLoader.revision changes", () => {
    let rev = 10;
    const fl = {
      get revision() {
        return rev;
      },
    };
    const cr = createMockColorRegistry(2);
    const key1 = buildPaintCacheKey(cr, undefined, fl);
    rev = 11;
    const key2 = buildPaintCacheKey(cr, undefined, fl);

    expect(key1).not.toBe(key2);
    expect(key1).toContain("fl:10");
    expect(key2).toContain("fl:11");
  });

  it("invalidates TextFrameEngine char width caches when fontLoader.revision increments on same resources ref", () => {
    let rev = 1;
    let glyphWidth = 500;
    const fl: FontLoaderEngine = {
      ready: true,
      get revision() {
        return rev;
      },
      init: async () => {},
      getParsedFont: () => createMockParsedFont(glyphWidth),
      getFontFamily: () => "MockFont",
    };
    const cr = createMockColorRegistry(1);
    const resources: EngineResources = {
      ppm: 4,
      fontLoader: fl,
      colorRegistry: cr,
    };

    const data = {
      id: "tf-rev-test",
      content: "A",
      styles: [],
      paragraphs: [],
      column: 1,
      gap: 0,
      paragraphStyle: { lineGap: 0 },
      textStyle: { fontName: "MockFont", fontSize: 10 },
      inheritStyle: { parentWidth: 100, parentHeight: 50 },
      overlayEngines: [],
      parentAbsRect: { absLeft: 0, absTop: 0, absWidth: 100, absHeight: 50 },
      resources,
    };

    const engine = TextFrameEngine.create(data);
    const firstWidth = engine.getCharWidths("A").rawWidth;
    expect(firstWidth).toBeCloseTo(5, 5);

    // Same resources/fontLoader object references, but font reloaded with new metrics & revision
    glyphWidth = 800;
    rev = 2;

    // Force data re-sync using the exact same resources reference
    engine.data = { ...data, resources };
    const secondWidth = engine.getCharWidths("A").rawWidth;
    expect(secondWidth).toBeCloseTo(8, 5);
  });
});
