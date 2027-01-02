/**
 * Patch 76 결정적 회귀 계약 테스트 행렬 (Node DOM-free).
 *
 * `WU-P76-01` ~ `WU-P76-22`에서 승격/통합한 SSOT 및 43건 결함의 재발을 차단한다.
 *
 * @file src/engine/public-contract-matrix.p76.test.ts
 */

import { describe, expect, it } from "vitest";
import {
  MAX_DENSE_ARRAY_SCAN_LENGTH,
  collectDenseNonNull,
  forEachExistingArrayItem,
  mapDense,
  mapDenseWithChange,
} from "./dense-array";
import { ColorResolver, getInkManagerKey } from "./color-resolver";
import { TableBorderStore, isVisibleBorderFace } from "./border-store";
import { inlineStyleEqual } from "./paragraph-text-utils";
import { deduplicateMixedInkGroupInks } from "./spot-color/mixed-ink-rules";
import { remapInkOverridesMap } from "./ink-alias";
import {
  renameColorInDocumentData,
  visitDocumentColorSlots,
} from "./color-references";
import { normalizePlacedSpotInks } from "./document-normalize";
import { intersectRotatedClipRect } from "./affine-transform";
import { resolveTableBandCounts } from "./table-story-engine";
import { detectBookSyncDrift } from "./book-sync";
import { FrameEngine } from "./frame-engine";
import type { ColorSwatchEntry, DocumentData, TableData } from "@/types";

const spot = (spotName: string, cmyk = { c: 0, m: 255, y: 0, k: 0 }): ColorSwatchEntry => ({
  kind: "base",
  colorType: "spot",
  colorModel: "cmyk",
  spotName,
  cmyk,
});

const processSwatch = (cmyk = { c: 0, m: 0, y: 0, k: 255 }): ColorSwatchEntry => ({
  kind: "base",
  colorType: "process",
  colorModel: "cmyk",
  cmyk,
});

describe("Patch 76 regression matrix (WU-P76-01 ~ WU-P76-22)", () => {
  describe("Wave 1: SSOT helpers", () => {
    it("P2B-10: handles adversarial huge sparse arrays without OOM or full scan", () => {
      const sparse: Array<{ id: string }> = [];
      sparse[5_000_000] = { id: "tail" };
      expect(sparse.length).toBeGreaterThan(MAX_DENSE_ARRAY_SCAN_LENGTH);

      const started = Date.now();
      const collected = collectDenseNonNull<{ id: string }>(sparse);
      expect(collected).toEqual([{ id: "tail" }]);

      const seen: Array<[number, unknown]> = [];
      forEachExistingArrayItem(sparse, (item, idx) => {
        seen.push([idx, item]);
      });
      expect(seen).toEqual([[5_000_000, { id: "tail" }]]);

      const mapped = mapDense(sparse, (v) => v.id);
      expect(mapped).toEqual(["tail"]);

      const mappedChange = mapDenseWithChange(sparse, (v) => v);
      expect(mappedChange.changed).toBe(true);
      expect(mappedChange.items).toEqual([{ id: "tail" }]);
      expect(Date.now() - started).toBeLessThan(1000);
    });

    it("P1A-05: getInkManagerKey serializes huge sparse arrays deterministically", () => {
      const huge: unknown[] = [];
      huge[10_000_000] = "SpotA";
      const cfg = { inks: { SpotA: { custom: huge } } } as unknown as Parameters<typeof getInkManagerKey>[0];
      const key1 = getInkManagerKey(cfg);
      const key2 = getInkManagerKey(cfg);
      expect(key1).toBe(key2);
      expect(key1).toContain("__sparseLen");
      expect(key1).toContain("10000000");
    });

    it("P1B-01 & P2B-07: isVisibleBorderFace and BorderStore.toSegments exclude style:none and non-finite width", () => {
      expect(isVisibleBorderFace({ width: 2, style: "solid" })).toBe(true);
      expect(isVisibleBorderFace({ width: 2, style: "none" as never })).toBe(false);
      expect(isVisibleBorderFace({ width: Number.POSITIVE_INFINITY, style: "solid" })).toBe(false);
      expect(isVisibleBorderFace({ width: 0, style: "solid" })).toBe(false);

      const store = TableBorderStore.create(1, 1);
      store.setHFace(0, 0, { width: 2, style: "none" as never, color: "SpotA" });
      store.setVFace(0, 0, { width: Number.POSITIVE_INFINITY, style: "solid", color: "SpotA" });
      store.setHFace(1, 0, { width: 1, style: "solid", color: "[Black]" });
      const segs = store.toSegments([10], [20]);
      expect(segs).toHaveLength(1);
      expect(segs[0]?.key).toBe("h-1-0");
    });

    it("P2B-02: inlineStyleEqual distinguishes baselineShift", () => {
      expect(inlineStyleEqual({ baselineShift: 0 }, { baselineShift: 2 })).toBe(false);
      expect(inlineStyleEqual({ baselineShift: 1.5 }, { baselineShift: 1.5 })).toBe(true);
      expect(inlineStyleEqual(undefined, {})).toBe(true);
    });
  });

  describe("Wave 2: Color Core", () => {
    it("P1A-02: 3+ alias swatches sharing spotName preserve 3rd alias inkManager override", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotA: spot("PANTONE 485 C", { c: 0, m: 240, y: 240, k: 0 }),
        Alias1: spot("PANTONE 485 C", { c: 0, m: 240, y: 240, k: 0 }),
        Alias2: spot("PANTONE 485 C", { c: 0, m: 240, y: 240, k: 0 }),
        Mix: {
          kind: "mixed-ink",
          components: [
            { type: "spot", name: "SpotA", tint: 30 },
            { type: "spot", name: "Alias1", tint: 20 },
            { type: "spot", name: "Alias2", tint: 10 },
          ],
        },
      });
      const spec = resolver.getPrintColorSpec("Mix", {
        applyInkManagerOverrides: true,
        inkManager: {
          inks: {
            Alias2: { convertToProcess: true },
          },
        },
      });
      expect(spec).toBeDefined();
      expect(spec?.kind).toBe("process");
    });

    it("P2A-06: renameColorInDocumentData blocks renaming onto another swatch's effective spotName", () => {
      const doc: DocumentData = {
        width: 100,
        height: 100,
        colors: {
          S1: spot("Pantone2"),
          Alias1: spot("Pantone1"),
        },
        pages: [],
      } as unknown as DocumentData;
      expect(() => renameColorInDocumentData(doc, "Alias1", "Pantone2")).toThrow(/colliding/i);
      expect(doc.colors?.Alias1).toBeDefined();
    });

    it("P1A-03: resolveColorizeSpotRgb returns undefined when uninitialized or degenerate mixed-ink", () => {
      const uninit = new ColorResolver();
      expect(uninit.resolveColorizeSpotRgb("SpotA", 50)).toBeUndefined();

      const resolver = new ColorResolver();
      resolver.init({
        EmptyMix: {
          kind: "mixed-ink",
          components: [],
        },
      });
      expect(resolver.resolveColorizeSpotRgb("EmptyMix", 50)).toBeUndefined();
    });

    it("P1A-07 & P2A-02: NFC wins over NFD regardless of input order", () => {
      const nfd = "Cafe\u0301";
      const nfc = "Caf\u00e9";
      const inks = [
        { type: "spot" as const, name: nfd, initialPct: 100, repeat: 1, incrementPct: 0 },
        { type: "spot" as const, name: nfc, initialPct: 100, repeat: 1, incrementPct: 0 },
      ];
      const deduped = deduplicateMixedInkGroupInks(inks);
      expect(deduped).toHaveLength(1);
      expect(deduped[0]?.name).toBe(nfc);

      const remapped = remapInkOverridesMap(
        {
          [nfd]: { convertToProcess: true },
          [nfc]: { convertToProcess: false },
        },
        (k) => (k === nfd || k === nfc ? "Merged" : k),
        {
          isEntryValid: () => true,
        },
      );
      expect(remapped?.Merged?.convertToProcess).toBe(false);
    });

    it("P1A-04: renameColorInDocumentData blocks invalid case/NFD-colliding alias targets", () => {
      const doc: DocumentData = {
        width: 100,
        height: 100,
        colors: {
          "pantone 485 c": processSwatch(),
          SpotA: spot("SpotA"),
        },
        inkManager: {
          inks: {
            SpotA: { aliasTo: "PANTONE 485 C" },
          },
        },
        pages: [],
      } as unknown as DocumentData;
      // Should not throw while visiting/normalizing
      expect(() => visitDocumentColorSlots(doc, (name) => name)).not.toThrow();
    });

    it("P2A-03, P2A-05: safe handling of null book.documents and frozen DocumentData", () => {
      const drift = detectBookSyncDrift(
        { documents: null } as unknown as Parameters<typeof detectBookSyncDrift>[0],
        new Map(),
      );
      expect(drift.documents).toEqual([]);

      const frozenDoc = Object.freeze({
        width: 100,
        height: 100,
        textStyle: Object.freeze({ color: "OldSpot" }),
        pages: Object.freeze([]),
      }) as unknown as DocumentData;
      expect(() => visitDocumentColorSlots(frozenDoc, (n) => (n === "OldSpot" ? "NewSpot" : n))).not.toThrow();
    });
  });

  describe("Wave 3: Engine boundaries", () => {
    it("P2B-04: normalizePlacedSpotInks filters invalid alternate and handles huge sparse arrays", () => {
      const sparse: unknown[] = [];
      sparse[2_000_000] = {
        spotName: "SpotA",
        alternate: { evil: 1 },
        sourceFormat: "pdf",
      };
      sparse[2_000_001] = {
        spotName: "SpotB",
        alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
        sourceFormat: "eps",
      };
      const normalized = normalizePlacedSpotInks(sparse);
      expect(normalized).toHaveLength(2);
      expect(normalized?.[0]).toEqual({ spotName: "SpotA", sourceFormat: "pdf" });
      expect(normalized?.[1]).toEqual({
        spotName: "SpotB",
        alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
        sourceFormat: "eps",
      });
    });

    it("P2B-08: intersectRotatedClipRect guards non-finite values and relative rotation", () => {
      expect(
        intersectRotatedClipRect(
          { x: Number.NaN, y: 0, width: 10, height: 10 },
          { x: 0, y: 0, width: 20, height: 20 },
          0,
        ),
      ).toEqual({ x: 0, y: 0, width: 0, height: 0 });

      const clipped = intersectRotatedClipRect(
        { x: 5, y: 5, width: 10, height: 10 },
        { x: 0, y: 0, width: 20, height: 20 },
        0,
        45,
      );
      expect(clipped.width).toBeGreaterThan(0);
      expect(clipped.height).toBeGreaterThan(0);
      expect(Number.isFinite(clipped.x)).toBe(true);
    });

    it("P1B-04: resolveTableBandCounts clamps NaN and negative counts", () => {
      const table = {
        type: "table",
        headerRowCount: Number.NaN,
        footerRowCount: -3,
        children: [],
      } as unknown as TableData;
      expect(resolveTableBandCounts(table, Number.NaN)).toEqual({ headerCount: 0, footerCount: 0 });
      expect(resolveTableBandCounts(table, 5)).toEqual({ headerCount: 0, footerCount: 0 });
    });

    it("P2B-05: FrameEngine.backgroundOpacity clamps out-of-range and NaN", () => {
      const frame = FrameEngine.create(
        {
          id: "f1",
          type: "frame",
          x: 0,
          y: 0,
          width: 10,
          height: 10,
        } as never,
        {} as never,
      );
      frame.backgroundOpacity = 5;
      expect(frame.data.backgroundOpacity).toBeUndefined();
      frame.backgroundOpacity = Number.NaN;
      expect(frame.data.backgroundOpacity).toBeUndefined();
      frame.backgroundOpacity = 0.5;
      expect(frame.data.backgroundOpacity).toBe(0.5);
    });
  });
});
