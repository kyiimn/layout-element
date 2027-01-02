/**
 * Patch 74 공개 계약 테스트 행렬 (`P74-M-A` ~ `P74-M-K`).
 *
 * Patch 74 3단계 다회조사 확정 결함 34건의 해소를 공개 진입점 × 정상·경계·적대적 입력
 * 교차 검증으로 고정한다.
 *
 * @file src/engine/public-contract-matrix.p74.test.ts
 */

import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import type {
  CMYKColorSet,
  DocumentData,
  FrameData,
  MasterPageData,
  PageData,
  PrintColorSpec,
  PrintColorSpecOptions,
} from "@/types";
import {
  ColorResolver,
  breakPlateAliasCycles,
  deduplicateMixedInkGroupInks,
  isLegacyCmykColor,
  maxPositiveFiniteMm,
  normalizeMixedInkGroupIdentity,
  resolveSurfacePaint,
  safeDeleteOwnProp,
} from "./spot-color";
import { breakInkAliasCycles } from "./ink-alias";
import { TableBorderStore } from "./border-store";
import {
  duplicateMasterPage,
  mergeMasterCanvasData,
  overrideMasterFrameOnPage,
} from "./master-ops";
import { synchronizeBookDocument } from "./book-sync";
import {
  countSwatchReferences,
  findUnusedSwatches,
  hasRemappableDocumentColorNames,
  remapDocumentColorNamesInPlace,
  renameColorInDocumentData,
} from "./color-references";
import {
  runP74DomRuntimeContracts,
  runP74JDomRuntimeContracts,
} from "@/components/layout/p72-runtime-contract-probe";

type SpotExtra = Partial<{
  solidity: number;
  inkType: "normal" | "opaque" | "opaque-ignore" | "transparent";
}>;

const baseDoc = (partial: Partial<DocumentData> = {}): DocumentData => ({
  id: "p74-doc",
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  pages: [],
  ...partial,
});

const spot = (
  name: string,
  cmyk = { c: 0, m: 255, y: 0, k: 0 },
  extra?: SpotExtra,
) => ({
  kind: "base" as const,
  colorType: "spot" as const,
  colorModel: "cmyk" as const,
  spotName: name,
  cmyk,
  ...(extra ?? {}),
});

const runNodeScript = (
  scriptPath: string,
  args: string[] = [],
): Promise<{ status: number; stdout: string; stderr: string }> =>
  new Promise((resolveRun) => {
    execFile(
      process.execPath,
      [scriptPath, ...args],
      { encoding: "utf8", timeout: 300_000 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolveRun({ status: code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });

type FrameLike = {
  id?: string;
  type?: string;
  lineStyle?: { strokeColor?: string };
  children?: unknown;
};

const collectIds = (node: unknown, out: string[] = []): string[] => {
  if (!node || typeof node !== "object") return out;
  const record = node as Record<string, unknown>;
  if (typeof record.id === "string") out.push(record.id);
  const children = record.children;
  if (Array.isArray(children)) {
    for (const child of children) collectIds(child, out);
  } else if (children && typeof children === "object") {
    collectIds(children, out);
  }
  return out;
};

describe("Patch 74 public contract matrix (P74-M-A ~ P74-M-K)", () => {
  describe("P74-M-A: swatchKey ↔ spotName 2-hop alias cycle", () => {
    it("converges deterministically without swapping plates regardless of ink order", () => {
      const colors: CMYKColorSet = {
        Red: spot("PANTONE 185 C", { c: 0, m: 242, y: 204, k: 0 }),
        SpotB: spot("SpotB", { c: 255, m: 0, y: 0, k: 0 }),
      };
      const resolver = new ColorResolver();
      resolver.init(colors);
      const orders = [
        { Red: { aliasTo: "SpotB" }, SpotB: { aliasTo: "PANTONE 185 C" } },
        { SpotB: { aliasTo: "PANTONE 185 C" }, Red: { aliasTo: "SpotB" } },
      ];
      for (const inks of orders) {
        const redSpec = resolver.getPrintColorSpec("Red", {
          applyInkManagerOverrides: true,
          inkManager: { inks },
        });
        const spotBSpec = resolver.getPrintColorSpec("SpotB", {
          applyInkManagerOverrides: true,
          inkManager: { inks },
        });
        expect(redSpec.kind).toBe("spot");
        expect(spotBSpec.kind).toBe("spot");
        if (redSpec.kind === "spot" && spotBSpec.kind === "spot") {
          expect(redSpec.spotName).toBe("SpotB");
          expect(spotBSpec.spotName).toBe("SpotB");
        }
      }
    });
  });

  describe("P74-M-B: multi-hop override through swatchKey → physical spot plate", () => {
    it("applies a plate-keyed override reached via aliasTo swatch key", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotA: spot("SpotA"),
        Red: spot("PANTONE 185 C", { c: 0, m: 95, y: 80, k: 0 }),
      });
      const soliditySpec = resolver.getPrintColorSpec("SpotA", {
        applyInkManagerOverrides: true,
        inkManager: {
          inks: {
            SpotA: { aliasTo: "Red" },
            "PANTONE 185 C": { solidity: 0.9, inkType: "transparent" },
          },
        },
      });
      expect(soliditySpec.kind).toBe("spot");
      if (soliditySpec.kind === "spot") {
        expect(soliditySpec.spotName).toBe("PANTONE 185 C");
        expect(soliditySpec.solidity).toBe(0.9);
        expect(soliditySpec.inkType).toBe("transparent");
      }
      const processSpec = resolver.getPrintColorSpec("SpotA", {
        applyInkManagerOverrides: true,
        inkManager: {
          inks: {
            SpotA: { aliasTo: "Red" },
            "PANTONE 185 C": { convertToProcess: true },
          },
        },
      });
      expect(processSpec.kind).toBe("process");
    });
  });

  describe("P74-M-C: Tint ultimate base swatch key resolution", () => {
    it("applies Beta override to TintOfBeta even when Alpha shares the same spotName", () => {
      const resolver = new ColorResolver();
      resolver.init({
        Alpha: spot("PANTONE 185 C"),
        Beta: spot("PANTONE 185 C"),
        TintOfBeta: { kind: "tint", parentName: "Beta", tint: 50 },
      });
      const spec = resolver.getPrintColorSpec("TintOfBeta", {
        applyInkManagerOverrides: true,
        inkManager: { inks: { Beta: { convertToProcess: true } } },
      });
      expect(spec.kind).toBe("process");
      if (spec.kind === "process") {
        expect(spec.cmyk.m).toBeCloseTo(127.5, 6);
      }
    });
  });

  describe("P74-M-D: alias inkType, base inkType guard, deviceN tint clamp", () => {
    it("updates spot inkType from canonical swatch, clears stale, and honors override priority", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotA: spot("SpotA", undefined, { inkType: "opaque" }),
        SpotB: spot("SpotB", undefined, { inkType: "transparent" }),
        SpotC: spot("SpotC"),
      });
      const aliased = resolver.getPrintColorSpec("SpotA", {
        applyInkManagerOverrides: true,
        inkManager: { inks: { SpotA: { aliasTo: "SpotB" } } },
      });
      expect(aliased.kind).toBe("spot");
      if (aliased.kind === "spot") {
        expect(aliased.spotName).toBe("SpotB");
        expect(aliased.inkType).toBe("transparent");
      }
      const cleared = resolver.getPrintColorSpec("SpotA", {
        applyInkManagerOverrides: true,
        inkManager: { inks: { SpotA: { aliasTo: "SpotC" } } },
      });
      expect(cleared.kind).toBe("spot");
      if (cleared.kind === "spot") {
        expect(cleared.inkType).toBeUndefined();
        expect(Object.prototype.hasOwnProperty.call(cleared, "inkType")).toBe(false);
      }
      const overridden = resolver.getPrintColorSpec("SpotA", {
        applyInkManagerOverrides: true,
        inkManager: {
          inks: { SpotA: { aliasTo: "SpotC", inkType: "opaque-ignore" } },
        },
      });
      expect(overridden.kind).toBe("spot");
      if (overridden.kind === "spot") {
        expect(overridden.inkType).toBe("opaque-ignore");
      }
    });

    it("updates deviceN inkType, strips invalid base inkType, and clamps initial deviceN tint", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotA: spot("SpotA", undefined, { inkType: "opaque" }),
        SpotB: spot("SpotB", undefined, { inkType: "transparent" }),
        SpotC: spot("SpotC"),
        MixAB: {
          kind: "mixed-ink",
          components: [{ name: "SpotA", type: "spot", tint: 50 }],
        },
      });
      const mix = resolver.getPrintColorSpec("MixAB", {
        applyInkManagerOverrides: true,
        inkManager: { inks: { SpotA: { aliasTo: "SpotB" } } },
      });
      expect(mix.kind).toBe("devicen");
      if (mix.kind === "devicen") {
        expect(mix.colorants[0]?.name).toBe("SpotB");
        expect(mix.colorants[0]?.inkType).toBe("transparent");
      }
      const mixCleared = resolver.getPrintColorSpec("MixAB", {
        applyInkManagerOverrides: true,
        inkManager: { inks: { SpotA: { aliasTo: "SpotC" } } },
      });
      expect(mixCleared.kind).toBe("devicen");
      if (mixCleared.kind === "devicen") {
        expect(mixCleared.colorants[0]?.name).toBe("SpotC");
        expect(mixCleared.colorants[0]?.inkType).toBeUndefined();
      }

      const internal = resolver as unknown as {
        _resolveBasePrintSpec(
          name: string,
          swatch: unknown,
          tint: number,
          options: PrintColorSpecOptions,
        ): PrintColorSpec;
        _applyInkManagerOverridesToSpec(
          spec: PrintColorSpec,
          options: PrintColorSpecOptions,
          sourceSwatchKey?: string,
        ): PrintColorSpec;
      };
      const baseSpec = internal._resolveBasePrintSpec(
        "SpotBadInk",
        {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          spotName: "SpotBadInk",
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
          inkType: "bogus",
        },
        100,
        {},
      );
      expect(baseSpec.kind).toBe("spot");
      if (baseSpec.kind === "spot") {
        expect(Object.prototype.hasOwnProperty.call(baseSpec, "inkType")).toBe(false);
      }

      const clamped = internal._applyInkManagerOverridesToSpec(
        {
          kind: "devicen",
          colorants: [{ name: "SpotA", type: "spot", tint: 150 }],
        },
        { inkManager: { inks: {} } },
        "SpotA",
      );
      expect(clamped.kind).toBe("devicen");
      if (clamped.kind === "devicen") {
        expect(clamped.colorants[0]?.tint).toBe(100);
      }
    });
  });

  describe("P74-M-E: resolveSurfacePaint forbidden keys for text-fill/text-decoration", () => {
    it("hides forbidden keys while preserving implicit Black fallback", () => {
      for (const kind of ["text-fill", "text-decoration"] as const) {
        for (const colorName of ["[None]", "__proto__", "constructor", "prototype"]) {
          expect(resolveSurfacePaint({ kind, colorName, overprint: true })).toEqual({
            visible: false,
            cssColor: undefined,
            overprintActive: false,
            strokeWidthPx: undefined,
          });
        }
        for (const colorName of ["", "   ", "default", undefined, null as unknown as string]) {
          const paint = resolveSurfacePaint({ kind, colorName });
          expect(paint.visible).toBe(true);
          expect(paint.cssColor).toBe("#000000");
          expect(paint.overprintActive).toBe(false);
        }
      }
    });
  });

  describe("P74-M-F: snapshot isolation, proxy safety, and dedupe type guard", () => {
    it("deep-isolates unknown nested swatch keys and bookRef in getSwatch snapshots", () => {
      const resolver = new ColorResolver();
      resolver.init({ SpotA: spot("SpotA") });
      resolver.getSwatch("SpotA");
      const internal = resolver as unknown as {
        _normalizedCache: Map<string, Record<string, unknown>>;
      };
      const cached = internal._normalizedCache.get("SpotA");
      expect(cached).toBeDefined();
      cached!.extraNested = { inner: { flag: 1 } };
      cached!.bookRef = {
        bookId: "book",
        bookName: "Book",
        code: "1",
        inner: { nested: 2 },
      };
      const first = resolver.getSwatch("SpotA") as unknown as {
        extraNested: { inner: { flag: number } };
        bookRef: { inner: { nested: number } };
      };
      first.extraNested.inner.flag = 99;
      first.bookRef.inner.nested = 99;
      const second = resolver.getSwatch("SpotA") as unknown as {
        extraNested: { inner: { flag: number } };
        bookRef: { inner: { nested: number } };
      };
      expect(second.extraNested.inner.flag).toBe(1);
      expect(second.bookRef.inner.nested).toBe(2);
    });

    it("isolates non-plain proxy snapshots and non-throwing delete/proxy guards", () => {
      const resolver = new ColorResolver();
      const throwingProxy = new Proxy(
        {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
        },
        {
          getPrototypeOf() {
            throw new Error("proto");
          },
        },
      );
      expect(() =>
        resolver.init({ SpotProxy: throwingProxy } as unknown as CMYKColorSet),
      ).not.toThrow();
      expect(resolver.rawEntry("SpotProxy")).toBeUndefined();

      const mutable: Record<string, unknown> = { aliasTo: "SpotB" };
      expect(safeDeleteOwnProp(mutable, "aliasTo")).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(mutable, "aliasTo")).toBe(false);
      const frozen = Object.freeze({ aliasTo: "SpotB" }) as Record<string, unknown>;
      expect(safeDeleteOwnProp(frozen, "aliasTo")).toBe(false);
      const nonConfig: Record<string, unknown> = {};
      Object.defineProperty(nonConfig, "aliasTo", {
        value: "SpotB",
        writable: true,
        configurable: false,
        enumerable: true,
      });
      expect(safeDeleteOwnProp(nonConfig, "aliasTo")).toBe(false);
      expect(nonConfig.aliasTo).toBeUndefined();
      const throwingDelete = new Proxy(
        { aliasTo: "SpotA" },
        {
          getOwnPropertyDescriptor() {
            throw new Error("desc");
          },
          deleteProperty() {
            throw new Error("delete");
          },
          set() {
            throw new Error("set");
          },
        },
      );
      expect(() =>
        safeDeleteOwnProp(throwingDelete as unknown as Record<string, unknown>, "aliasTo"),
      ).not.toThrow();
      expect(
        safeDeleteOwnProp(throwingDelete as unknown as Record<string, unknown>, "aliasTo"),
      ).toBe(false);

      const plateMap = new Map<string, { aliasTo?: string }>([
        ["spota", throwingDelete as unknown as { aliasTo?: string }],
      ]);
      expect(() => breakPlateAliasCycles(plateMap)).not.toThrow();
      const throwingInks = new Proxy(
        { SpotA: { aliasTo: "SpotB" } },
        {
          ownKeys() {
            throw new Error("keys");
          },
        },
      );
      expect(() => breakInkAliasCycles(throwingInks as never)).not.toThrow();

      const widths = [0.4, 0.6];
      Object.defineProperty(widths, 0, {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error("width");
        },
      });
      Object.defineProperty(widths, 1, {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error("width");
        },
      });
      expect(() => maxPositiveFiniteMm(widths)).not.toThrow();
      expect(maxPositiveFiniteMm(widths)).toBe(0);

      const group: Record<string, unknown> = {};
      Object.defineProperty(group, "id", {
        enumerable: true,
        get() {
          throw new Error("id");
        },
      });
      Object.defineProperty(group, "name", { enumerable: true, value: "Group" });
      expect(() => normalizeMixedInkGroupIdentity(group)).not.toThrow();
      expect(normalizeMixedInkGroupIdentity(group)).toBeUndefined();

      const throwingHas = new Proxy({}, { has() { throw new Error("has"); } });
      const throwingOwnKeys = new Proxy({}, { ownKeys() { throw new Error("keys"); } });
      expect(() => isLegacyCmykColor(throwingHas as never)).not.toThrow();
      expect(isLegacyCmykColor(throwingHas as never)).toBe(false);
      expect(() => isLegacyCmykColor(throwingOwnKeys as never)).not.toThrow();
      expect(isLegacyCmykColor(throwingOwnKeys as never)).toBe(false);

      const legacyGetter = {};
      Object.defineProperty(legacyGetter, "c", { enumerable: true, get() { throw new Error("c"); } });
      Object.assign(legacyGetter, { m: 0, y: 0, k: 0 });
      expect(() => isLegacyCmykColor(legacyGetter as never)).not.toThrow();
      expect(isLegacyCmykColor(legacyGetter as never)).toBe(false);
    });

    it("skips non-spot/non-process ink types in deduplicateMixedInkGroupInks", () => {
      const deduped = deduplicateMixedInkGroupInks([
        { type: "spot", name: "SpotA", initialPct: 10, repeat: 1, incrementPct: 0 },
        { type: "bogus", name: "SpotB", initialPct: 20, repeat: 1, incrementPct: 0 },
        { type: "process", name: "Black", initialPct: 100, repeat: 1, incrementPct: 0 },
      ] as never);
      expect(deduped).toHaveLength(2);
      expect(deduped.map((ink) => ink.name)).toEqual(["SpotA", "Black"]);
    });
  });

  describe("P74-M-G: master deep clone, recursive table IDs, override strip IDs, styleName", () => {
    it("duplicateMasterPage deep-clones and re-IDs table rows/cells/cell frames", () => {
      const originalFrame = {
        type: "frame",
        id: "f-root",
        left: 0,
        top: 0,
        width: 80,
        height: 40,
        lineStyle: { strokeColor: "SpotA", strokeWidth: 1 },
        children: [
          {
            type: "frame",
            id: "f-child",
            left: 0,
            top: 0,
            width: 20,
            height: 20,
            children: { type: "text-frame", id: "tf-child", content: "x" },
          },
          {
            type: "frame",
            id: "f-table-host",
            left: 0,
            top: 0,
            width: 60,
            height: 20,
            children: {
              type: "table",
              id: "tbl-1",
              colWidths: [60],
              borders: {
                h: [[{ width: 0.5, color: "SpotA", style: "solid" }]],
                v: [[{ width: 0.5, color: "SpotA", style: "solid" }]],
              },
              children: [
                {
                  type: "tr",
                  id: "row-1",
                  height: 20,
                  children: [
                    {
                      type: "td",
                      id: "cell-1",
                      children: [
                        {
                          type: "frame",
                          id: "cf-1",
                          left: 0,
                          top: 0,
                          width: 10,
                          height: 10,
                          lineStyle: { strokeColor: "SpotA", strokeWidth: 1 },
                          children: { type: "text-frame", id: "ctf-1", content: "c" },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        ],
      } as unknown as FrameData;
      const master = {
        id: "m-1",
        prefix: "A",
        name: "Master",
        pages: [
          {
            id: "slot-1",
            width: 100,
            height: 100,
            columns: 1,
            gap: 0,
            children: [originalFrame],
          },
        ],
      } as unknown as MasterPageData;
      const doc = baseDoc({ masters: [master] });
      const duplicated = duplicateMasterPage(doc, "m-1");
      expect(duplicated).not.toBeNull();
      const clonedMaster = duplicated!.doc.masters?.find(
        (m) => m.id === duplicated!.duplicatedMasterId,
      );
      expect(clonedMaster).toBeDefined();
      const originalIds = collectIds(master).sort();
      const clonedIds = collectIds(clonedMaster).sort();
      expect(new Set(clonedIds).size).toBe(clonedIds.length);
      expect(clonedIds.some((id) => originalIds.includes(id))).toBe(false);
      expect(clonedMaster!.pages[0]?.id).not.toBe("slot-1");

      const clonedFrame = clonedMaster!.pages[0]?.children?.[0] as unknown as FrameLike;
      expect(clonedFrame.id).not.toBe("f-root");
      expect(clonedFrame.lineStyle).not.toBe(originalFrame.lineStyle);
      clonedFrame.lineStyle!.strokeColor = "SpotB";
      expect(originalFrame.lineStyle?.strokeColor).toBe("SpotA");

      const clonedTable = (clonedFrame.children as FrameLike[])[1]?.children as unknown as {
        id?: string;
        borders?: { h: Array<Array<{ color?: string }>> };
        children?: Array<{
          id?: string;
          children?: Array<{ id?: string; children?: Array<{ id?: string }> }>;
        }>;
      };
      expect(clonedTable.id).not.toBe("tbl-1");
      expect(clonedTable.children?.[0]?.id).not.toBe("row-1");
      expect(clonedTable.children?.[0]?.children?.[0]?.id).not.toBe("cell-1");
      expect(clonedTable.children?.[0]?.children?.[0]?.children?.[0]?.id).not.toBe("cf-1");
      const originalTable = (originalFrame.children as FrameLike[])[1]?.children as unknown as {
        borders?: { h: Array<Array<{ color?: string }>> };
      };
      clonedTable.borders!.h[0]![0]!.color = "SpotB";
      expect(originalTable.borders?.h[0]?.[0]?.color).toBe("SpotA");
    });

    it("overrideMasterFrameOnPage strips table row/cell IDs and isolates nested objects", () => {
      const masterFrame = {
        type: "frame",
        id: "mf-1",
        left: 0,
        top: 0,
        width: 50,
        height: 30,
        allowMasterOverride: true,
        lineStyle: { strokeColor: "SpotA", strokeWidth: 1 },
        children: [
          {
            type: "frame",
            id: "mf-2",
            left: 0,
            top: 0,
            width: 20,
            height: 20,
            children: { type: "text-frame", id: "mf-tf", content: "A" },
          },
          {
            type: "frame",
            id: "mf-table-host",
            left: 0,
            top: 0,
            width: 30,
            height: 20,
            children: {
              type: "table",
              id: "mf-table",
              colWidths: [30],
              children: [
                {
                  type: "tr",
                  id: "mf-row",
                  height: 20,
                  children: [
                    {
                      type: "td",
                      id: "mf-cell",
                      children: [
                        {
                          type: "frame",
                          id: "mf-cf",
                          left: 0,
                          top: 0,
                          width: 10,
                          height: 10,
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        ],
      } as unknown as FrameData;
      const master = {
        id: "m-over",
        prefix: "A",
        name: "Master",
        pages: [
          {
            id: "slot-over",
            width: 100,
            height: 100,
            columns: 1,
            gap: 0,
            children: [masterFrame],
          },
        ],
      } as unknown as MasterPageData;
      const page = {
        id: "page-1",
        pageNumber: 1,
        width: 100,
        height: 100,
        columns: 1,
        gap: 0,
        masterId: "m-over",
        paragraphStyle: {},
        textStyle: {},
        children: [],
      } as unknown as PageData;
      const doc = baseDoc({ masters: [master], pages: [page] });
      const result = overrideMasterFrameOnPage(doc, "page-1", "mf-1", 0);
      expect(result).not.toBeNull();
      const created = result!.doc.pages![0]!.children!.find(
        (f) => f.id === result!.createdFrameId,
      ) as unknown as FrameLike;
      expect(created).toBeDefined();
      expect(created.id).not.toBe("mf-1");
      expect(created.lineStyle).not.toBe(masterFrame.lineStyle);
      created.lineStyle!.strokeColor = "SpotB";
      expect(masterFrame.lineStyle?.strokeColor).toBe("SpotA");
      const createdChildren = (created.children as FrameLike[]) ?? [];
      expect(createdChildren[0]?.id).not.toBe("mf-2");
      const clonedTable = createdChildren[1]?.children as unknown as {
        id?: string;
        children?: Array<{
          id?: string;
          children?: Array<{ id?: string; children?: Array<{ id?: string }> }>;
        }>;
      };
      expect(clonedTable.id).toBeUndefined();
      expect(clonedTable.children?.[0]?.id).toBeUndefined();
      expect(clonedTable.children?.[0]?.children?.[0]?.id).toBeUndefined();
      expect(clonedTable.children?.[0]?.children?.[0]?.children?.[0]?.id).toBeUndefined();
    });

    it("mergeMasterCanvasData preserves master styleName", () => {
      const fullDoc = baseDoc({
        masters: [
          {
            id: "m-1",
            prefix: "A",
            name: "Master",
            styleName: "BodyStyle",
            textStyle: { color: "SpotA" },
            paragraphStyle: { lineGap: 1.2 },
            pages: [
              {
                id: "slot-old",
                width: 100,
                height: 100,
                columns: 1,
                gap: 0,
                children: [],
              },
            ],
          } as unknown as MasterPageData,
        ],
      });
      const canvas = baseDoc({
        pages: [
          {
            id: "slot-new",
            width: 100,
            height: 100,
            columns: 1,
            gap: 0,
            masterId: "m-1",
            children: [],
          } as unknown as PageData,
        ],
      });
      const merged = mergeMasterCanvasData(fullDoc, "m-1", canvas);
      const master = merged.masters?.[0] as unknown as {
        styleName?: string;
        textStyle?: { color?: string };
        paragraphStyle?: { lineGap?: number };
        pages: PageData[];
      };
      expect(master.styleName).toBe("BodyStyle");
      expect(master.textStyle?.color).toBe("SpotA");
      expect(master.paragraphStyle?.lineGap).toBe(1.2);
      expect(master.pages[0]?.id).toBe("slot-new");
    });
  });

  describe("P74-M-H: book-sync style kinds, identity remap, linkedExternal, NFC collision", () => {
    it("remaps only enabled character styles when paragraphStyles is false", () => {
      const nfc = "Caf\u00e9";
      const nfd = "Cafe\u0301";
      const source = baseDoc({ colors: { [nfc]: spot(nfc) } });
      const target = baseDoc({
        colors: { [nfd]: spot(nfd) },
        styles: [
          { name: "Para", textStyle: { color: nfd } },
          { name: "Char", type: "character", textStyle: { color: nfd } },
        ],
      });
      const { document: synced } = synchronizeBookDocument(source, target, {
        colors: true,
        paragraphStyles: false,
        characterStyles: true,
      });
      expect(synced.colors && Object.prototype.hasOwnProperty.call(synced.colors, nfc)).toBe(true);
      expect(synced.styles?.[0]?.textStyle?.color).toBe(nfd);
      expect(synced.styles?.[1]?.textStyle?.color).toBe(nfc);
    });

    it("keeps target mixedInkGroups and inkManager intact during nfc remap without mutating input", () => {
      const nfc = "Caf\u00e9";
      const nfd = "Cafe\u0301";
      const source = baseDoc({ colors: { [nfc]: spot(nfc) } });
      const target = baseDoc({
        colors: { [nfd]: spot(nfd) },
        mixedInkGroups: [
          {
            id: "g1",
            name: "G1",
            inks: [
              { name: nfd, type: "spot", initialPct: 10, repeat: 1, incrementPct: 0 },
            ],
          },
        ],
        inkManager: { inks: { [nfd]: { solidity: 0.4 } } },
      });
      const before = structuredClone(target);
      const { document: synced } = synchronizeBookDocument(source, target, { colors: true });
      expect(target).toEqual(before);
      expect(synced.mixedInkGroups?.[0]?.inks?.[0]?.name).toBe(nfc);
      expect(synced.inkManager?.inks?.[nfc]?.solidity).toBe(0.4);
    });

    it("ignores linkedExternal on non-spot process swatches in rename/count/findUnused", () => {
      const procKey = "PANTONE Linked";
      const linkedDoc = baseDoc({
        colors: {
          ProcLinked: {
            kind: "base",
            colorType: "process",
            colorModel: "cmyk",
            cmyk: { c: 0, m: 0, y: 0, k: 255 },
            linkedExternal: true,
          },
          SpotA: spot("SpotA"),
        },
      });
      const renamed = renameColorInDocumentData(linkedDoc, "ProcLinked", "ProcRenamed");
      const renamedEntry = renamed.colors?.ProcRenamed as Record<string, unknown>;
      expect(renamedEntry.spotName).toBeUndefined();
      expect(Object.prototype.hasOwnProperty.call(renamedEntry, "spotName")).toBe(false);

      const placedDoc = baseDoc({
        colors: {
          [procKey]: {
            kind: "base",
            colorType: "process",
            colorModel: "cmyk",
            cmyk: { c: 0, m: 0, y: 0, k: 255 },
            linkedExternal: true,
          },
          SpotA: spot("SpotA"),
        },
        pages: [
          {
            id: "p1",
            pageNumber: 1,
            width: 100,
            height: 100,
            columns: 1,
            gap: 0,
            paragraphStyle: {},
            textStyle: {},
            children: [
              {
                type: "frame",
                id: "f1",
                left: 0,
                top: 0,
                width: 50,
                height: 50,
                children: {
                  type: "image",
                  id: "img1",
                  url: "x.png",
                  placedSpotInks: [
                    {
                      spotName: procKey,
                      alternate: { model: "cmyk", cmyk: { c: 0, m: 0, y: 0, k: 255 } },
                      sourceFormat: "pdf",
                    },
                  ],
                },
              },
            ],
          } as unknown as PageData,
        ],
      });
      expect(countSwatchReferences(placedDoc, procKey)).toBe(0);
      expect(findUnusedSwatches(placedDoc)).toContain(procKey);
    });

    it("keeps inkManager untouched on identity remap and defaults hasRemappable to inkManager", () => {
      const inks = {
        SpotA: { aliasTo: "SpotA", solidity: 0.5 },
        Empty: {},
        "Bad/Key": { solidity: 0.2 },
      };
      const doc = baseDoc({
        colors: { SpotA: spot("SpotA") },
        inkManager: { inks },
      });
      const inkManagerRef = doc.inkManager;
      const snapshot = structuredClone(doc.inkManager);
      expect(remapDocumentColorNamesInPlace(doc, (name) => name)).toBe(false);
      expect(doc.inkManager).toBe(inkManagerRef);
      expect(doc.inkManager?.inks).toBe(inks);
      expect(doc.inkManager).toEqual(snapshot);

      const remapDoc = baseDoc({
        inkManager: { inks: { OldName: { solidity: 0.4 } } },
      });
      expect(
        hasRemappableDocumentColorNames(remapDoc, (name) =>
          name === "OldName" ? "NewName" : name,
        ),
      ).toBe(true);
      expect(hasRemappableDocumentColorNames(remapDoc, (name) => name)).toBe(false);
    });

    it("blocks non-spot NFC/NFD plate collisions on rename", () => {
      const nfc = "Caf\u00e9";
      const nfd = "Cafe\u0301";
      const doc = baseDoc({
        colors: {
          ProcessRed: { c: 0, m: 255, y: 255, k: 0 },
          [nfd]: { c: 255, m: 0, y: 0, k: 0 },
        },
      });
      expect(() => renameColorInDocumentData(doc, "ProcessRed", nfc)).toThrow(/colliding/);
      expect(() =>
        renameColorInDocumentData(doc, "ProcessRed", nfd.toUpperCase()),
      ).toThrow(/colliding/);
      const doc2 = baseDoc({
        colors: {
          ProcessRed: { c: 0, m: 255, y: 255, k: 0 },
          [nfc]: { c: 0, m: 255, y: 0, k: 0 },
        },
      });
      expect(() => renameColorInDocumentData(doc2, "ProcessRed", nfd)).toThrow(/colliding/);
      expect(renameColorInDocumentData(doc, "ProcessRed", "ProcessGreen").colors?.ProcessGreen)
        .toBeDefined();
    });
  });

  describe("P74-M-I: zero-length border segments and 0×0 rect host runtime", () => {
    it("does not emit zero-length border segments", async () => {
      const store = TableBorderStore.create(1, 1);
      const face = { width: 0.5, color: "SpotA", style: "solid" as const };
      store.setHFace(0, 0, face);
      store.setVFace(0, 0, face);
      expect(store.toSegments([0], [0])).toEqual([]);
      expect(store.toSegments([10], [10])).toHaveLength(2);
      expect(store.toSegments([Number.NaN], [Number.POSITIVE_INFINITY])).toEqual([]);
      await runP74DomRuntimeContracts();
    });
  });

  describe("P74-M-J: DOM runtime contracts probe", () => {
    it("skips transparent decoration nodes, shows [None] caret, and merges same-URL image loads", async () => {
      await runP74JDomRuntimeContracts();
    });
  });

  describe("P74-M-K: static AST gate bypass blocking", () => {
    it("blocks new S-1/S-2 and DOM-free bypass vectors while keeping src at 0 violations", async () => {
      const pkgRoot = resolve(__dirname, "..", "..");
      const ssot = resolve(pkgRoot, "scripts/verify-spot-color-ssot.mjs");
      const ssotTest = resolve(pkgRoot, "scripts/verify-spot-color-ssot.test.mjs");
      const domFree = resolve(pkgRoot, "scripts/verify-engine-dom-free.mjs");
      const domFreeTest = resolve(pkgRoot, "scripts/verify-engine-dom-free.test.mjs");

      const ssotRun = await runNodeScript(ssot);
      expect(ssotRun.status).toBe(0);
      expect(ssotRun.stdout).toContain("0 violations");
      const ssotTestRun = await runNodeScript(ssotTest);
      expect(ssotTestRun.status).toBe(0);
      expect(ssotTestRun.stdout).toContain("PASS (86 blocked, 35 allowed)");

      const domFreeRun = await runNodeScript(domFree);
      expect(domFreeRun.status).toBe(0);
      expect(domFreeRun.stdout).toContain("0 violations");
      const domFreeTestRun = await runNodeScript(domFreeTest);
      expect(domFreeTestRun.status).toBe(0);
      expect(domFreeTestRun.stdout).toContain("PASS (221 blocked, 60 allowed)");
    }, 300_000);
  });
});
