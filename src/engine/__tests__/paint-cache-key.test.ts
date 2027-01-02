import { describe, expect, it } from "vitest";
import {
  arePaintResourcesEquivalent,
  buildPaintCacheKey,
  capturePaintResourceSnapshot,
  getColorRegistryRevision,
} from "../paint-cache-key";
import { ColorRegistryEngineImpl } from "../color-registry-engine";
import { FontLoaderEngineImpl } from "../font-loader-engine";
import { TextFrameEngine } from "../text-frame-engine";
import type { EngineResources } from "../types";

describe("paint-cache-key", () => {
  it("normalizes non-finite/missing revisions to 0", () => {
    expect(getColorRegistryRevision(undefined)).toBe(0);
    expect(getColorRegistryRevision({ revision: Number.NaN } as never)).toBe(0);
    expect(getColorRegistryRevision({ revision: 1.5 } as never)).toBe(0);
    expect(getColorRegistryRevision({ revision: 7 } as never)).toBe(7);
  });

  it("detects revision changes even when EngineResources and ColorRegistry references are identical", () => {
    const colorRegistry = ColorRegistryEngineImpl.create();
    colorRegistry.init({ Red: { c: 0, m: 255, y: 255, k: 0 } });
    const fontLoader = FontLoaderEngineImpl.create();
    const resources: EngineResources = {
      ppm: 3.78,
      fontLoader,
      colorRegistry,
    };

    const snap = capturePaintResourceSnapshot(resources);
    const keyBefore = buildPaintCacheKey(colorRegistry, resources.inkManager);

    expect(arePaintResourcesEquivalent(resources, resources, snap.colorRegistryRevision)).toBe(true);

    colorRegistry.init({ Red: { c: 0, m: 200, y: 200, k: 0 } });
    const keyAfter = buildPaintCacheKey(colorRegistry, resources.inkManager);

    expect(keyAfter).not.toBe(keyBefore);
    expect(arePaintResourcesEquivalent(resources, resources, snap.colorRegistryRevision)).toBe(false);
  });

  it("invalidates TextFrameEngine _resourcesEquivalent when colorRegistry.init bumps revision on same reference", () => {
    const colorRegistry = ColorRegistryEngineImpl.create();
    colorRegistry.init({ Brand: { c: 0, m: 255, y: 0, k: 0 } });
    const fontLoader = FontLoaderEngineImpl.create();
    const resources: EngineResources = { ppm: 3.78, fontLoader, colorRegistry };

    const engine = TextFrameEngine.createOrphan("", resources);
    const internal = engine as unknown as {
      _resourcesEquivalent: (a: EngineResources, b: EngineResources) => boolean;
      _resources: EngineResources;
    };

    expect(internal._resourcesEquivalent(resources, internal._resources)).toBe(true);
    colorRegistry.init({ Brand: { c: 255, m: 0, y: 0, k: 0 } });
    expect(internal._resourcesEquivalent(resources, internal._resources)).toBe(false);
  });
});
