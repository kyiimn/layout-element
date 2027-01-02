import { describe, expect, it, vi } from "vitest";
import { FontLoaderEngineImpl } from "./font-loader-engine";

describe("FontLoaderEngineImpl (NW-01)", () => {
  it("records failedFamilies without throwing on invalid base64Data", async () => {
    const engine = FontLoaderEngineImpl.create();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await engine.init([{ family: "BrokenFont", base64Data: "!!!not-base64!!!" }]);
      expect(engine.ready).toBe(true);
      expect(engine.getParsedFont("BrokenFont")).toBeNull();
      expect(engine.failedFamilies).toContain("BrokenFont");
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("guards concurrent init() calls with GenerationGate so stale call cannot overwrite newer fonts", async () => {
    const engine = FontLoaderEngineImpl.create();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const p1 = engine.init([{ family: "StaleFont", base64Data: "!!!bad!!!" }]);
      const p2 = engine.init([{ family: "FreshFont" }]);
      await Promise.all([p1, p2]);
      expect(engine.ready).toBe(true);
      expect(engine.getFontFamily()).toBe("FreshFont");
      expect(engine.failedFamilies).toEqual([]);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
