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
  replaceColorInDocumentData,
  visitDocumentColorSlots,
} from "./color-references";
import { normalizeDocumentData, normalizePlacedSpotInks } from "./document-normalize";
import { intersectRotatedClipRect } from "./affine-transform";
import { resolveTableBandCounts } from "./table-story-engine";
import { detectBookSyncDrift } from "./book-sync";
import { FrameEngine } from "./frame-engine";
import { buildTextFrameDrawList } from "./paragraph-canvas";
import { TextFrameEngine } from "./text-frame-engine";
import { DocumentEngine } from "./document-engine";
import { PageEngine } from "./page-engine";
import { TableEngine } from "./table-engine";
import { ImageEngine } from "./image-engine";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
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

    it("P1A-04: replaceColorInDocumentData cleans up case/NFD-colliding invalid alias targets", () => {
      const doc: DocumentData = {
        width: 100,
        height: 100,
        colors: {
          "pantone 485 c": processSwatch(),
          SpotA: spot("SpotA"),
          SpotB: spot("SpotB"),
        },
        inkManager: {
          inks: {
            SpotA: { aliasTo: "PANTONE 485 C" },
          },
        },
        pages: [],
      } as unknown as DocumentData;
      const updated = replaceColorInDocumentData(doc, "SpotB", "[Black]");
      expect(updated.inkManager?.inks?.SpotA?.aliasTo).toBeUndefined();
    });

    it("P2A-04: detectBookSyncDrift skips throwing getters in source.colors safely", () => {
      const sourceColors: Record<string, unknown> = {
        GoodSpot: spot("GoodSpot"),
      };
      Object.defineProperty(sourceColors, "BadSpot", {
        enumerable: true,
        get() {
          throw new Error("boom getter");
        },
      });
      const sourceDoc = {
        id: "src",
        width: 100,
        height: 100,
        colors: sourceColors,
        pages: [],
      } as unknown as DocumentData;
      const targetDoc = {
        id: "tgt",
        width: 100,
        height: 100,
        colors: {},
        pages: [],
      } as unknown as DocumentData;
      const book = {
        styleSourceDocumentId: "src",
        documents: [{ id: "src" }, { id: "tgt" }],
      } as unknown as Parameters<typeof detectBookSyncDrift>[0];
      const docs = new Map<string, DocumentData>([
        ["src", sourceDoc],
        ["tgt", targetDoc],
      ]);
      expect(() => detectBookSyncDrift(book, docs)).not.toThrow();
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

    it("P2B-01 & P2B-09: buildTextFrameDrawList invalidates reused line spans on colLeftMm change and separates colIdx/lineIdx keys", () => {
      const makeLine = (text: string) => ({
        parts: [{ left: 0, width: 10, content: [text] }],
        lineHeight: 5,
        maxFontSize: 4,
      });
      let columnWidths = [40, 40];
      let gaps = [5];
      const engine = {
        columnContents: [[makeLine("A")], [makeLine("B")]],
        get columnWidths() { return columnWidths; },
        get gaps() { return gaps; },
        inheritStyle: {},
        declaredTextStyle: {},
        effectiveTextStyle: { fontSize: 4 },
        baseLineHeight: 5,
        fontSize: 4,
        footnoteAreaResults: [],
        _effectiveColumnHeightMm: () => 100,
        _bodyColumnHeightMm: () => 100,
        _computeColumnVerticalLayoutMm: () => ({ alignOffsetMm: 0, lineExtraGapMm: 0 }),
        getCharWidths: () => ({ swidth: 3 }),
        getFootnoteAreas: () => [],
      } as unknown as Parameters<typeof buildTextFrameDrawList>[0];

      const dl1 = buildTextFrameDrawList(engine, null);
      const charB1 = dl1.chars.find((c) => c.char === "B");
      expect(charB1?.lineLeftMm).toBe(45);
      expect(dl1.lineSpans?.find((s) => s.colIdx === 1)?.colLeftMm).toBe(45);

      gaps = [20];
      columnWidths = [40, 40];
      const dl2 = buildTextFrameDrawList(engine, dl1);
      const charB2 = dl2.chars.find((c) => c.char === "B");
      expect(charB2?.lineLeftMm).toBe(60);
      expect(dl2.lineSpans?.find((s) => s.colIdx === 1)?.colLeftMm).toBe(60);

      // P2B-09: (colIdx: 0, lineIdx: 10000) and (colIdx: 1, lineIdx: 0) never collide
      const prevWithLargeLineIdx = {
        ...dl2,
        lineSpans: [
          {
            colIdx: 0,
            lineIdx: 10000,
            start: 0,
            end: 0,
            decoStart: 0,
            decoEnd: 0,
            lineTopMm: 0,
            colLeftMm: 0,
            lineData: makeLine("Z"),
            defaultMainPaintKey: dl2.lineSpans?.[0]?.defaultMainPaintKey,
          },
          ...(dl2.lineSpans ?? []),
        ],
      };
      const dl3 = buildTextFrameDrawList(engine, prevWithLargeLineIdx as never);
      expect(dl3.chars.find((c) => c.char === "B")?.lineLeftMm).toBe(60);
    });

    it("P2B-03: TextFrameEngine.drawList cache key includes colorRegistry revision and inkManager", () => {
      const reg = ColorRegistryEngineImpl.create();
      reg.init({ SpotA: spot("SpotA") });
      const fontLoader = { getParsedFont: () => null, getFontFamily: () => "sans-serif" } as never;
      const pe = PageEngine.create(
        {
          id: "p1",
          pageNumber: 1,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          children: [],
        } as never,
        fontLoader,
        reg,
      );
      const parentFrame = FrameEngine.create(
        {
          id: "f-p2b03",
          type: "frame",
          positionMode: "absolute",
          absLeft: 0,
          absTop: 0,
          absWidth: 50,
          absHeight: 20,
        } as never,
        pe as never,
      );
      const tfEngine = TextFrameEngine.create({
        type: "text-frame",
        id: "tf-p2b03",
        content: "Hi",
        column: 1,
        gap: 0,
        width: 50,
        height: 20,
        parentFrame,
        parentAbsRect: { absLeft: 0, absTop: 0, absWidth: 50, absHeight: 20 },
        overlayEngines: [],
        textStyle: { color: "SpotA", colorOverprint: true, fontSize: 4 },
        inheritStyle: { parentWidth: 50, parentHeight: 20 },
        resources: { ppm: 96 / 25.4, fontLoader, colorRegistry: reg },
      } as never);
      tfEngine.layoutText();
      const first = tfEngine.drawList;
      reg.init({ SpotA: spot("SpotA", { c: 255, m: 0, y: 0, k: 0 }) });
      const afterColorRev = tfEngine.drawList;
      expect(afterColorRev).not.toBe(first);

      (tfEngine as unknown as { _resources: { inkManager?: unknown } })._resources = {
        ...(tfEngine as unknown as { _resources: object })._resources,
        inkManager: { convertAllSpotsToProcess: true },
      };
      const afterInk = tfEngine.drawList;
      expect(afterInk).not.toBe(afterColorRev);
    });

    it("P2B-06: DocumentEngine.adoptPageEngines detects in-place inkManager mutation and skips equal clones", () => {
      const reg = ColorRegistryEngineImpl.create();
      reg.init({});
      const fontLoader = { getParsedFont: () => null, getFontFamily: () => "sans-serif" } as never;
      const pageData = { id: "p1", width: 100, height: 100, columns: 1, gap: 0, children: [] };
      const pe = PageEngine.create(pageData as never, fontLoader, reg);
      pe.layout();
      const docEngine = DocumentEngine.create(
        {
          width: 100,
          height: 100,
          inkManager: { inks: { SpotA: { convertToProcess: false } } },
          pages: [pageData],
        } as never,
        fontLoader,
        reg,
      );
      docEngine.adoptPageEngines([pe]);
      let relayoutCount = 0;
      const origRelayout = pe.relayoutWithLiveChildren.bind(pe);
      pe.relayoutWithLiveChildren = () => {
        relayoutCount += 1;
        origRelayout();
      };

      // Value-equal clone -> no relayout
      const data = (docEngine as unknown as { _data: { inkManager: { inks: Record<string, { convertToProcess: boolean }> } } })._data;
      data.inkManager = { inks: { SpotA: { convertToProcess: false } } };
      docEngine.adoptPageEngines([pe]);
      expect(relayoutCount).toBe(0);

      // In-place mutation -> relayout triggered
      data.inkManager.inks.SpotA!.convertToProcess = true;
      docEngine.adoptPageEngines([pe]);
      expect(relayoutCount).toBe(1);
    });

    it("P1B-05: normalizeDocumentData cleans columnRule tint and overprint via SSOT", () => {
      const normalized = normalizeDocumentData({
        width: 100,
        height: 100,
        pages: [
          {
            id: "p1",
            children: [
              {
                id: "f1",
                type: "frame",
                x: 0,
                y: 0,
                width: 100,
                height: 50,
                children: {
                  type: "text-frame",
                  id: "tf1",
                  content: "a",
                  column: 2,
                  gap: 5,
                  columnRule: {
                    width: 0.5,
                    style: "solid",
                    tint: 150,
                    overprint: "yes" as never,
                  },
                },
              },
            ],
          },
        ],
      } as unknown as DocumentData);
      const tf = normalized.pages[0]?.children?.[0]?.children as { columnRule?: { tint?: number; overprint?: unknown } };
      expect(tf.columnRule?.tint).toBe(100);
      expect("overprint" in (tf.columnRule ?? {})).toBe(false);
    });

    it("P1B-03: ImageEngine omits rotation key when transform is reflection (det < 0)", () => {
      const reg = ColorRegistryEngineImpl.create();
      reg.init({});
      const imgEngine = ImageEngine.create({
        type: "image",
        id: "img1",
        url: "a.png",
        width: 10,
        height: 10,
        containerWidth: 10,
        containerHeight: 10,
        parentWidth: 10,
        parentHeight: 10,
      } as never);
      const items = imgEngine.buildPrintPostData(
        { absLeft: 0, absTop: 0, absWidth: 10, absHeight: 10, absTransform: { a: -1, b: 0, c: 0, d: 1, e: 10, f: 0 } } as never,
      );
      expect(items.length).toBeGreaterThan(0);
      expect("rotation" in items[0]!).toBe(false);
    });

    it("P1B-01 & P2B-07: TableEngine printPostData excludes style:none borderEdges", () => {
      const reg = ColorRegistryEngineImpl.create();
      reg.init({ SpotA: spot("SpotA") });
      const pe = PageEngine.create(
        {
          id: "p1",
          pageNumber: 1,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          children: [],
        } as never,
        { getParsedFont: () => null, getFontFamily: () => "sans-serif" } as never,
        reg,
      );
      const frameEngine = FrameEngine.create(
        {
          id: "f-tbl",
          type: "frame",
          positionMode: "absolute",
          absLeft: 0,
          absTop: 0,
          absWidth: 30,
          absHeight: 20,
        } as never,
        pe as never,
      );
      const tableEngine = TableEngine.create(
        {
          type: "table",
          id: "t1",
          columnWidths: [20],
          rowHeights: [10],
          borders: {
            h: [[{ width: 2, style: "none" as never, color: "SpotA" }], [{ width: 1, style: "solid", color: "[Black]" }]],
            v: [[{ width: 0, style: "solid", color: "[Black]" }, { width: 0, style: "solid", color: "[Black]" }]],
          },
          children: [
            {
              type: "tr",
              children: [{ type: "td", children: [] }],
            },
          ],
        } as never,
        frameEngine,
      );
      tableEngine.layout();
      const store = TableBorderStore.create(1, 1);
      store.setHFace(0, 0, { width: 2, style: "none" as never, color: "SpotA" });
      store.setHFace(1, 0, { width: 1, style: "solid", color: "[Black]" });
      (tableEngine as unknown as {
        _borderStore: TableBorderStore;
        _gridResolution: { rowHeights: number[]; colWidths: number[]; rowCount: number; colCount: number; placements: unknown[] };
      })._borderStore = store;
      (tableEngine as unknown as {
        _gridResolution: { rowHeights: number[]; colWidths: number[]; rowCount: number; colCount: number; placements: unknown[] };
      })._gridResolution = { rowHeights: [10], colWidths: [20], rowCount: 1, colCount: 1, placements: [] };
      const post = tableEngine.printPostData;
      expect(post.length).toBeGreaterThan(0);
      const tableItem = post.find((p) => p.data.type === "table") as { borderEdges?: Array<{ style?: string }> } | undefined;
      expect(tableItem?.borderEdges).toHaveLength(1);
      expect(tableItem?.borderEdges?.[0]?.style).toBe("solid");
    });
  });
});
