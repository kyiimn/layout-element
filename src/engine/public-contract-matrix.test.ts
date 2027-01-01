/**
 * Patch 51 — Public Contract Matrix & Regression Tests (Matrices M-01..M-08 + P51-T01..P51-T17).
 *
 * Exercises all public Spot Color APIs across `packages/layout-element`:
 * - M-01: Forbidden keys & prototype pollution blocking
 * - M-02: System 4-swatch immutability & protection
 * - M-03: `@throws 없음` abnormal / sparse / null-element input guards
 * - M-04: Tint SSOT boundary & non-finite consistency
 * - M-05: PDF Name 127B & DeviceN 16-channel limits
 * - M-06: Input immutability (frozen inputs)
 * - M-07: 3-way (DOM / Canvas / Print) paint & overprint parity
 * - M-08: DAG & Book Sync fixpoint idempotency
 */

import { describe, expect, it } from "vitest";
import {
  ColorResolver,
  cloneInkManagerConfig,
  combineSubtractiveTintPercent,
  computePositiveOutlineStrokeMm,
  createDefaultSystemSwatches,
  isForbiddenSwatchKey,
  isLegacyCmykColor,
  isPlainObjectRecord,
  isReservedSpotColorantName,
  isSkippableShapePaintColorName,
  isSystemSwatchName,
  isValidIdentifierString,
  isValidInkManagerKey as colorResolverIsValidInkManagerKey,
  isValidMixedInkSpotComponent,
  isZeroInkPrintColorSpec,
  normalizeSpotColorantName,
  normalizeSpotPlateKey,
  normalizeSwatchEntry,
  normalizeTextPrintColorName,
  resolveEffectiveSpotName,
  resolveOptionalPrintCmyk,
  resolveOptionalPrintColorSpec,
  resolveTextPrintCmyk,
  resolveTextPrintColorSpec,
  safeHasOwn,
  sanitizeSwatchForSerialization,
  tryNormalizeSwatchEntry,
} from "./color-resolver";
import {
  breakInkAliasCycles,
  compareSpotPlateKeys,
  isSameInkPlate,
  isValidCustomSpotAliasSwatch,
  isValidInkAliasTargetName,
  isValidInkManagerKey,
  remapInkOverridesMap,
} from "./ink-alias";
import { clampTintPercent, clampUnitTint, normalizeOptionalTint } from "./tint";
import {
  mergeCoupledTextColorLayer,
  resolveInheritedSlotPaint,
  resolveTextDecorationPaint,
  resolveTextRunPaint,
} from "./text-color-inheritance";
import {
  collectSwatchInternalReferences,
  countSwatchReferences,
  decomposeProcessSwatch,
  findUnusedSwatches,
  isLegacySwatchEntry,
  listDocumentSwatchKeys,
  mergeColorsInDocumentData,
  mergeMixedComponents,
  normalizeColorSetEntries,
  remapDocumentColorNamesInPlace,
  renameColorInDocumentData,
  replaceColorInDocumentData,
  visitDocumentColorSlots,
} from "./color-references";
import { pruneOrphanedLongDocEntries } from "./document-cleanup";
import { _LRU } from "./lru-engine";
import { DocumentEngine } from "./document-engine";
import { PageEngine } from "./page-engine";
import { TableCellEngine } from "./table-engine";
import { TextFrameEngine } from "./text-frame-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { detectBookSyncDrift, resolveBookStyleSourceId, synchronizeBookDocument } from "./book-sync";
import { updateMasterPage } from "./master-ops";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isLegacyDocumentData, normalizeDocumentData } from "./document-normalize";
import { normalizeLineStyle, resolveLineStyle } from "./line-geometry";
import { ColorRegistry } from "@/resource";
import { computePositivePxFromMm, isTextFillOverprintActive, isVisibleColorOverprint, normalizeLookupColorName, resolveCssColorName, resolveOptionalCssColor, resolveShapePaintCssColor, resolveTextFillCssColor } from "@/utils";
import { isNodeJs } from "./image-decoder";
import { mergeMasterCanvasData } from "./master-ops";
import {
  applyTintToRgb,
  blendSubtractiveInksToRgb,
  cmykToRgb,
  hexToRgb,
  labD50ToSrgb,
  opacityToHex,
  rgbToHex,
} from "./color-conversion";
import { normalizeBookData } from "./book-normalize";
import {
  INVALID_SPOT_NAME_CHAR_RE,
  compareSpotPlateKeys as compareSpotPlateKeysFromEngine,
  evaluateSwatchOverprintAllowed,
  formatBlackFallbackTintHex,
  isEffectiveOpacityVisible,
  isNfcCanonical,
  isSameInkPlate as isSameInkPlateFromEngine,
  normalizeReservedLookupName,
  resolveCssColorWithBackend,
  resolveHostOverprintActive,
  resolveImplicitBlackColorName,
  resolveSurfacePaint,
  safeDeepClonePlainValue,
  safeReadProp,
  toNfcCanonical,
  type SurfacePaintColorBackend,
} from "./spot-color";
import { queryNoteRunStyleAt } from "@/edit/note/note-style-query";
import { extractStyleOverridePayload } from "@/edit/core/paragraph-style";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import {
  SYSTEM_SWATCH_BLACK,
  SYSTEM_SWATCH_NONE,
  SYSTEM_SWATCH_PAPER,
  SYSTEM_SWATCH_REGISTRATION,
  type CMYKColorSet,
  type ColorSwatchEntry,
  type DocumentData,
} from "@/types";

const makeSpot = (spotName?: string): ColorSwatchEntry => ({
  kind: "base",
  colorType: "spot",
  colorModel: "cmyk",
  cmyk: { c: 0, m: 255, y: 128, k: 0 },
  ...(spotName !== undefined ? { spotName } : {}),
});

const makeProcess = (c = 0, m = 0, y = 0, k = 255): ColorSwatchEntry => ({
  kind: "base",
  colorType: "process",
  colorModel: "cmyk",
  cmyk: { c, m, y, k },
});

const makeMinimalDoc = (overrides: Partial<DocumentData> = {}): DocumentData => ({
  id: "doc-p51",
  name: "Patch 51",
  pageWidth: 210,
  pageHeight: 297,
  textStyle: { fontFamily: "Noto Sans KR", fontSize: 10 },
  pages: [],
  colors: {
    ...createDefaultSystemSwatches(),
    SpotA: makeSpot("PANTONE 185 C"),
    SpotB: makeSpot("PANTONE 286 C"),
    ProcessBlue: makeProcess(255, 128, 0, 0),
  },
  ...overrides,
} as DocumentData);

describe("Patch 51 Public Contract Matrix (M-01..M-08)", () => {
  describe("M-01: Forbidden keys & prototype pollution blocking", () => {
    const forbidden = ["__proto__", "constructor", "prototype", "default"] as const;

    it.each(forbidden)("rejects forbidden key %s across validators and resolvers", (key) => {
      expect(isValidIdentifierString(key)).toBe(false);
      expect(normalizeSpotColorantName(key)).toBeNull();
      expect(isValidInkManagerKey(key)).toBe(false);
      expect(isValidInkAliasTargetName(key)).toBe(false);
      expect(isValidCustomSpotAliasSwatch(key, makeSpot())).toBe(false);

      const resolver = new ColorResolver();
      resolver.init({ ...createDefaultSystemSwatches(), SpotA: makeSpot() });
      expect(resolver.has(key)).toBe(false);
      expect(resolver.rawEntry(key)).toBeUndefined();
      expect(resolver.keys()).not.toContain(key);
      expect(Object.prototype.hasOwnProperty.call(Object.prototype, "polluted")).toBe(false);
    });

    it("P51-T11b: strips forbidden keys on rename/replace from === to no-op path", () => {
      const doc = makeMinimalDoc();
      Object.defineProperty(doc.colors!, "constructor", {
        value: makeSpot("Bad"),
        enumerable: true,
        configurable: true,
        writable: true,
      });
      const renamed = renameColorInDocumentData(doc, "SpotA", "SpotA");
      const replaced = replaceColorInDocumentData(doc, "SpotA", "SpotA");
      expect(Object.prototype.hasOwnProperty.call(renamed.colors!, "constructor")).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(replaced.colors!, "constructor")).toBe(false);
    });
  });

  describe("M-02: System 4-swatch immutability & protection", () => {
    const systemNames = [
      SYSTEM_SWATCH_NONE,
      SYSTEM_SWATCH_PAPER,
      SYSTEM_SWATCH_BLACK,
      SYSTEM_SWATCH_REGISTRATION,
    ] as const;

    it("P51-T03b: isolates system swatches from polluted entries in rawEntry and isSpot", () => {
      const polluted = {
        ...createDefaultSystemSwatches(),
        [SYSTEM_SWATCH_BLACK]: { c: 255, m: 0, y: 0, k: 0 } as unknown as ColorSwatchEntry,
      };
      const resolver = new ColorResolver();
      resolver.init(polluted);
      for (const sysName of systemNames) {
        expect(isSystemSwatchName(sysName)).toBe(true);
        expect(resolver.isSpot(sysName)).toBe(false);
      }
      const rawBlack = resolver.rawEntry(SYSTEM_SWATCH_BLACK);
      expect(rawBlack).toMatchObject({ kind: "base", systemRole: "black" });
    });

    it("protects system swatches from rename/replace/merge and excludes from findUnusedSwatches", () => {
      const doc = makeMinimalDoc();
      const unused = findUnusedSwatches(doc);
      for (const sysName of systemNames) {
        expect(unused).not.toContain(sysName);
        expect(() => renameColorInDocumentData(doc, sysName, "X")).toThrow(Error);
        expect(() => replaceColorInDocumentData(doc, sysName, "SpotA")).toThrow(Error);
        expect(() => mergeColorsInDocumentData(doc, [sysName], "SpotA")).toThrow(Error);
      }
    });

    it("P51.1-T01: rawEntry returns a snapshot clone for system swatches so caller mutation cannot pollute resolver", () => {
      const resolver = new ColorResolver();
      resolver.init(createDefaultSystemSwatches());
      const rawBlack = resolver.rawEntry(SYSTEM_SWATCH_BLACK);
      expect(rawBlack).toBeDefined();
      if (rawBlack && "kind" in rawBlack && rawBlack.kind === "base" && rawBlack.colorModel === "cmyk") {
        rawBlack.cmyk.k = 0;
      }
      expect(resolver.get(SYSTEM_SWATCH_BLACK).k).toBe(255);
      expect(resolver.getCSSColor(SYSTEM_SWATCH_BLACK)).toBe("#000000");
      expect(resolver.getPrintColorSpec(SYSTEM_SWATCH_BLACK)).toMatchObject({
        kind: "process",
        cmyk: { c: 0, m: 0, y: 0, k: 255 },
      });
    });
  });

  describe("M-03: @throws 없음 abnormal / sparse / null-element input guards", () => {
    it("P51-T03a: ColorRegistry.colorMap tolerates null and array swatch entries", () => {
      const registry = ColorRegistry.getInstance();
      registry.init({
        ...createDefaultSystemSwatches(),
        BrokenNull: null as unknown as ColorSwatchEntry,
        BrokenArr: [] as unknown as ColorSwatchEntry,
        Legacy: { c: 0, m: 128, y: 255, k: 0 },
      });
      expect(() => registry.colorMap).not.toThrow();
      expect(registry.colorMap.length).toBeGreaterThan(0);
    });

    it("P51-T10a/b: normalizeDocumentData & reference visitors tolerate malformed arrays/nulls", () => {
      const doc = makeMinimalDoc({
        tableStories: "broken" as unknown as DocumentData["tableStories"],
        pages: [null as unknown as NonNullable<DocumentData["pages"]>[number]],
        stories: [null as unknown as NonNullable<DocumentData["stories"]>[number]],
        mixedInkGroups: "not-array" as unknown as DocumentData["mixedInkGroups"],
      });
      const normalized = normalizeDocumentData(doc);
      expect(normalized.tableStories).toBeUndefined();
      expect(() => countSwatchReferences(doc, "SpotA")).not.toThrow();
      expect(() => findUnusedSwatches(doc)).not.toThrow();
    });

    it("P51.1-T03: drops invalid new source mixedInkGroup with non-array inks without phantom drift", () => {
      const source = makeMinimalDoc({
        id: "src",
        mixedInkGroups: [
          {
            id: "bad-inks",
            name: "Bad",
            inks: "not-array" as unknown as NonNullable<DocumentData["mixedInkGroups"]>[number]["inks"],
          },
        ],
      });
      const target = makeMinimalDoc({ id: "tgt", mixedInkGroups: undefined });
      const { document: synced } = synchronizeBookDocument(source, target, { colors: true });
      expect(synced.mixedInkGroups).toBeUndefined();
      const drift = detectBookSyncDrift(
        {
          id: "b",
          name: "b",
          styleSourceDocumentId: "src",
          documents: [
            { id: "src", name: "s", path: "s" },
            { id: "tgt", name: "t", path: "t" },
          ],
        } as never,
        new Map([
          ["src", source],
          ["tgt", synced],
        ]),
        { colors: true },
      );
      expect(drift.driftedDocumentIds).toEqual([]);
    });

    it("guards non-plain objects and sparse components safely", () => {
      expect(isPlainObjectRecord(null)).toBe(false);
      expect(isPlainObjectRecord([])).toBe(false);
      expect(isLegacyCmykColor(null as unknown as ColorSwatchEntry)).toBe(false);
      expect(tryNormalizeSwatchEntry(null as unknown as ColorSwatchEntry)).toBeUndefined();
      expect(tryNormalizeSwatchEntry({ kind: "unknown" } as unknown as ColorSwatchEntry)).toBeUndefined();
      expect(isValidMixedInkSpotComponent({}, null as unknown as string)).toBe(false);
    });
  });

  describe("M-04: Tint SSOT boundary & non-finite consistency", () => {
    const cases: Array<[number | undefined, number, number | undefined]> = [
      [undefined, 100, undefined],
      [Number.NaN, 0, 0],
      [Number.POSITIVE_INFINITY, 0, 0],
      [Number.NEGATIVE_INFINITY, 0, 0],
      [-10, 0, 0],
      [-0, 0, 0],
      [0, 0, 0],
      [50, 50, 50],
      [100, 100, undefined],
      [150, 100, undefined],
    ];

    it.each(cases)("tint=%s clamps consistently across SSOT helpers", (input, expectedClamp, expectedOptional) => {
      if (input !== undefined) {
        expect(clampTintPercent(input)).toBe(expectedClamp);
        expect(clampUnitTint(input / 100)).toBeCloseTo(expectedClamp / 100, 12);
        expect(resolveLineStyle({ strokeColor: "SpotA", strokeTint: input }).strokeTint).toBe(expectedClamp);
        expect(normalizeLineStyle({ strokeColor: "SpotA", strokeTint: input })?.strokeTint).toBe(expectedOptional);
      }
      expect(normalizeOptionalTint(input)).toBe(expectedOptional);
    });

    it("combineSubtractiveTintPercent handles non-finite inputs as 0%", () => {
      expect(combineSubtractiveTintPercent(Number.NaN, 50)).toBe(50);
      expect(combineSubtractiveTintPercent(50, Number.POSITIVE_INFINITY)).toBe(50);
    });
  });

  describe("M-05: PDF Name 127B & DeviceN 16-channel limits", () => {
    it("P51-T02a/b: enforces fail-closed isSpot parity and raw 16ch cap", () => {
      const colors: CMYKColorSet = {
        ...createDefaultSystemSwatches(),
        Spot1: makeSpot("Spot1"),
        spot1: makeSpot("Spot1"),
        Spot1Alias: makeSpot("spot1"),
      };
      const mixed17: ColorSwatchEntry = {
        kind: "mixed-ink",
        components: [
          ...Array.from({ length: 16 }, (_, i) => ({
            name: i < 4 ? (["Cyan", "Magenta", "Yellow", "Black"][i]!) : "Spot1",
            type: (i < 4 ? "process" : "spot") as "process" | "spot",
            tint: 10,
          })),
          { name: "Spot1Alias", type: "spot", tint: 10 },
        ],
      };
      const sparse: Array<{ name: string; type: "spot"; tint: number }> = [];
      sparse[1] = { name: "Spot1", type: "spot", tint: 50 };

      const resolver = new ColorResolver();
      resolver.init({
        ...colors,
        Mix17To16: mixed17,
        MixSparse: { kind: "mixed-ink", components: sparse },
        MixBadTint: { kind: "mixed-ink", components: [{ name: "Spot1", type: "spot", tint: Number.NaN }] },
        MixDupPlate: {
          kind: "mixed-ink",
          components: [
            { name: "Spot1", type: "spot", tint: 30 },
            { name: "spot1", type: "spot", tint: 20 },
          ],
        },
        MixSameSpotName: {
          kind: "mixed-ink",
          components: [
            { name: "Spot1", type: "spot", tint: 50 },
            { name: "Spot1Alias", type: "spot", tint: 50 },
          ],
        },
        MixBadProcess: {
          kind: "mixed-ink",
          components: [
            { name: "Spot1", type: "spot", tint: 30 },
            { name: "Purple", type: "process", tint: 20 },
          ],
        },
      });

      expect(resolver.isSpot("Mix17To16")).toBe(false);
      expect(resolver.getCSSColor("Mix17To16")).toBe("transparent");
      expect(resolver.getPrintColorSpec("Mix17To16")).toEqual({ kind: "none" });
      expect(resolver.isSpot("MixSparse")).toBe(false);
      expect(resolver.isSpot("MixBadTint")).toBe(false);
      // P52-T04 (C-01) / P52.1-T01 (REG-02): duplicate normalized swatch keys & sparse arrays fail-closed across all 4 APIs
      expect(resolver.isSpot("MixDupPlate")).toBe(false);
      expect(resolver.getPrintColorSpec("MixDupPlate")).toEqual({ kind: "none" });
      expect(resolver.getCSSColor("MixDupPlate")).toBe("transparent");
      expect(resolver.get("MixDupPlate")).toEqual({ c: 0, m: 0, y: 0, k: 0 });
      expect(resolver.isSpot("MixSparse")).toBe(false);
      expect(resolver.getPrintColorSpec("MixSparse")).toEqual({ kind: "none" });
      expect(resolver.getCSSColor("MixSparse")).toBe("transparent");
      expect(resolver.get("MixSparse")).toEqual({ c: 0, m: 0, y: 0, k: 0 });
      // P52-T05 (C-01): distinct swatch keys sharing spotName subtractively merge (WU-14-20)
      expect(resolver.isSpot("MixSameSpotName")).toBe(true);
      expect(resolver.getPrintColorSpec("MixSameSpotName")).toMatchObject({
        kind: "devicen",
        colorants: [{ name: "Spot1", type: "spot", tint: 75 }],
      });
      expect(resolver.isSpot("MixBadProcess")).toBe(false);
    });

    it("P51-T04 & P51-T05: rejects spotName: null and duplicate normalized spot plates", () => {
      expect(resolveEffectiveSpotName(null, "SpotA")).toBeUndefined();
      expect(
        isValidCustomSpotAliasSwatch("SpotA", {
          kind: "base",
          colorType: "spot",
          spotName: null,
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
        }),
      ).toBe(false);
      expect(() =>
        sanitizeSwatchForSerialization({
          kind: "mixed-ink",
          components: [
            { name: "SpotA", type: "spot", tint: 50 },
            { name: "spota", type: "spot", tint: 30 },
          ],
        } as unknown as ColorSwatchEntry),
      ).toThrow(RangeError);
    });

    it("P51.1-T02: rejects non-enumerable component props in isSpot and NFC/NFD duplicate spot plates in sanitizeSwatchForSerialization", () => {
      const nonEnumComp: Record<string, unknown> = { name: "Spot1", tint: 50 };
      Object.defineProperty(nonEnumComp, "type", { value: "spot", enumerable: false });
      const resolver = new ColorResolver();
      resolver.init({
        ...createDefaultSystemSwatches(),
        Spot1: makeSpot("Spot1"),
        MixNonEnum: {
          kind: "mixed-ink",
          components: [nonEnumComp as { name: string; type: "spot"; tint: number }],
        },
      });
      expect(resolver.isSpot("MixNonEnum")).toBe(false);

      expect(() =>
        sanitizeSwatchForSerialization({
          kind: "mixed-ink",
          components: [
            { name: "Cafe\u0301", type: "spot", tint: 50 },
            { name: "Café", type: "spot", tint: 30 },
          ],
        } as unknown as ColorSwatchEntry),
      ).toThrow(RangeError);
    });

    it("enforces 127-byte PDF Name boundary and NFC plate equality", () => {
      expect(normalizeSpotColorantName("A".repeat(127))).not.toBeNull();
      expect(normalizeSpotColorantName("A".repeat(128))).toBeNull();
      expect(normalizeSpotColorantName("Bad\uD800Name")).toBeNull();
      expect(isReservedSpotColorantName("All")).toBe(true);
      expect(isReservedSpotColorantName("Cyan")).toBe(true);
      expect(isSameInkPlate("Cafe\u0301", "Café")).toBe(true);
      expect(normalizeSpotPlateKey("  SPOT  ")).toBe("spot");

      const inks = { A: { aliasTo: "B" }, B: { aliasTo: "A" } };
      breakInkAliasCycles(inks);
      expect(inks.A.aliasTo === undefined || inks.B.aliasTo === undefined).toBe(true);
    });
  });

  describe("M-06: Input immutability", () => {
    it("does not mutate frozen swatch/style inputs", () => {
      const base = Object.freeze({ color: "SpotA", colorTint: 40, colorOverprint: true });
      const override = Object.freeze({ color: "SpotB" });
      const merged = mergeCoupledTextColorLayer(base, override);
      expect(merged).toEqual({ color: "SpotB" });
      expect(base.colorTint).toBe(40);
      expect(normalizeSwatchEntry(makeSpot("P1"))).toMatchObject({ spotName: "P1" });
    });

    it("P51.1-T09: preserves deep-frozen inputs across all 7 public mutation/sync/normalize APIs", () => {
      const deepFreeze = <T>(val: T): T => {
        if (val !== null && typeof val === "object") {
          Object.freeze(val);
          for (const key of Object.keys(val as Record<string, unknown>)) {
            deepFreeze((val as Record<string, unknown>)[key]);
          }
        }
        return val;
      };
      const source = deepFreeze(makeMinimalDoc({ id: "src-frozen" }));
      const target = deepFreeze(
        makeMinimalDoc({
          id: "tgt-frozen",
          textStyle: { fontFamily: "Noto Sans KR", fontSize: 10, color: "SpotA" },
        }),
      );
      const layerA = deepFreeze({ color: "SpotA", colorTint: 40, colorOverprint: true });
      const layerB = deepFreeze({ color: "SpotB" });

      expect(() => renameColorInDocumentData(target, "SpotA", "SpotC")).not.toThrow();
      expect(() => replaceColorInDocumentData(target, "SpotA", "SpotB")).not.toThrow();
      expect(() => mergeColorsInDocumentData(target, ["SpotA"], "SpotB")).not.toThrow();
      expect(() => synchronizeBookDocument(source, target, { colors: true })).not.toThrow();
      expect(() =>
        detectBookSyncDrift(
          deepFreeze({
            id: "b",
            name: "b",
            styleSourceDocumentId: "src-frozen",
            documents: [
              { id: "src-frozen", name: "s", path: "s" },
              { id: "tgt-frozen", name: "t", path: "t" },
            ],
          }) as never,
          new Map([
            ["src-frozen", source],
            ["tgt-frozen", target],
          ]),
          { colors: true },
        ),
      ).not.toThrow();
      expect(() => normalizeDocumentData(target)).not.toThrow();
      expect(() => mergeCoupledTextColorLayer(layerA, layerB)).not.toThrow();
      expect(target.colors!.SpotA).toBeDefined();
      expect(target.textStyle?.color).toBe("SpotA");
    });
  });

  describe("M-07: 3-way paint & overprint parity", () => {
    it("P51-T01a/b/c: suppresses auto-overprint on error fallback K100 while preserving explicit overprint and normal [Black]", () => {
      const resolver = new ColorResolver();
      resolver.init({
        ...createDefaultSystemSwatches(),
        BadSpot: { kind: "base", colorType: "spot", colorModel: "cmyk", spotName: "All", cmyk: { c: 0, m: 0, y: 0, k: 255 } },
        OrphanTint: { kind: "tint", parentName: "MissingParent", tint: 100 },
        LoopA: { kind: "tint", parentName: "LoopB", tint: 100 },
        LoopB: { kind: "tint", parentName: "LoopA", tint: 100 },
      });

      for (const name of ["NoSuch", "OrphanTint", "LoopA", "BadSpot"]) {
        const spec = resolver.getPrintColorSpec(name, { isTextOrLine: true });
        expect(spec.kind).toBe("process");
        if (spec.kind === "process") {
          expect(spec.overprint).toBeUndefined();
          expect(spec.overprintMode).toBeUndefined();
        }
        const explicitSpec = resolver.getPrintColorSpec(name, { isTextOrLine: true, overprint: true });
        expect(explicitSpec).toMatchObject({ overprint: true, overprintMode: 1 });
      }

      const normalBlack = resolver.getPrintColorSpec(SYSTEM_SWATCH_BLACK, { isTextOrLine: true });
      expect(normalBlack).toMatchObject({ kind: "process", overprint: true, overprintMode: 1 });
    });

    it("P51-T06: clamps invalid defaultOverprintMode to 1 across all print spec kinds", () => {
      const resolver = new ColorResolver();
      resolver.init({
        ...createDefaultSystemSwatches(),
        SpotA: makeSpot("SpotA"),
        MixA: { kind: "mixed-ink", components: [{ name: "SpotA", type: "spot", tint: 50 }] },
      });
      const badInkManager = { defaultOverprintMode: 2 as unknown as 0 | 1 };
      for (const name of [SYSTEM_SWATCH_REGISTRATION, "SpotA", SYSTEM_SWATCH_BLACK, "MixA"]) {
        const spec = resolver.getPrintColorSpec(name, {
          overprint: true,
          isTextOrLine: true,
          inkManager: badInkManager,
        });
        expect("overprintMode" in spec ? spec.overprintMode : undefined).toBe(1);
      }
      const mode0 = resolver.getPrintColorSpec("SpotA", {
        overprint: true,
        inkManager: { defaultOverprintMode: 0 },
      });
      expect("overprintMode" in mode0 ? mode0.overprintMode : undefined).toBe(0);
    });

    it("P51-T12a & P51-T13a: preserves explicit tint on empty colorName and routes resolveCssColorName via ColorRegistry", () => {
      const slot = resolveInheritedSlotPaint("", 40, undefined, { name: "SpotA", tint: 80, overprint: true });
      expect(slot).toEqual({ name: "SpotA", tint: 40, overprint: true });

      const inherited = resolveInheritedSlotPaint("", undefined, undefined, { name: "SpotA", tint: 80, overprint: true });
      expect(inherited).toEqual({ name: "SpotA", tint: 80, overprint: true });

      const runPaint = resolveTextRunPaint(undefined, { color: "SpotA", colorTint: 60 }, {}, "color");
      expect(runPaint.name).toBe("SpotA");
      expect(runPaint.tint).toBe(60);

      const decoPaint = resolveTextDecorationPaint(undefined, { color: "SpotA", colorTint: 60 }, {}, "underline");
      expect(decoPaint.name).toBe("SpotA");

      ColorRegistry.getInstance().init(createDefaultSystemSwatches());
      expect(resolveCssColorName("", 50)).toBe(
        ColorRegistry.getInstance().getCSSColor(SYSTEM_SWATCH_BLACK, 50),
      );
      expect(resolveCssColorName("", 50)).not.toBe("#000000");
    });
  });

  describe("M-08: DAG & Book Sync fixpoint idempotency", () => {
    it("P51-T07a/b/c: cleans MixedInk transitively depending on Spot via Tint on replace/merge", () => {
      const doc = makeMinimalDoc({
        colors: {
          ...createDefaultSystemSwatches(),
          SpotA: makeSpot("SpotA"),
          SpotB: makeSpot("SpotB"),
          TintA: { kind: "tint", parentName: "SpotA", tint: 50 },
          MixedOnlyA: {
            kind: "mixed-ink",
            components: [
              { name: "TintA", type: "spot", tint: 40 },
              { name: "Cyan", type: "process", tint: 20 },
            ],
          },
          MixedAB: {
            kind: "mixed-ink",
            components: [
              { name: "TintA", type: "spot", tint: 40 },
              { name: "SpotB", type: "spot", tint: 30 },
            ],
          },
        },
        textStyle: { fontFamily: "Noto Sans KR", fontSize: 10, color: "MixedOnlyA" },
      });

      const replaced = replaceColorInDocumentData(doc, "SpotA", SYSTEM_SWATCH_PAPER);
      expect(replaced.colors!.TintA).toBeUndefined();
      expect(replaced.colors!.MixedOnlyA).toBeUndefined();
      expect(replaced.textStyle?.color).toBe(SYSTEM_SWATCH_PAPER);
      expect(replaced.colors!.MixedAB).toMatchObject({
        kind: "mixed-ink",
        components: [{ name: "SpotB", type: "spot", tint: 30 }],
      });

      const merged = mergeColorsInDocumentData(doc, ["SpotA"], SYSTEM_SWATCH_PAPER);
      expect(merged.colors!.TintA).toBeUndefined();
      expect(merged.colors!.MixedOnlyA).toBeUndefined();
      expect(merged.textStyle?.color).toBe(SYSTEM_SWATCH_PAPER);
    });

    it("P51-T08a: drops invalid new source mixedInkGroup without phantom drift", () => {
      const source = makeMinimalDoc({
        id: "src",
        mixedInkGroups: [
          {
            id: "bad-grp",
            name: "Bad",
            inks: [{ name: "MissingSpot", type: "spot", initialPct: 10, repeat: 1, incrementPct: 10 }],
          },
        ],
      });
      const target = makeMinimalDoc({ id: "tgt" });
      const { document: synced } = synchronizeBookDocument(source, target, { colors: true });
      expect(synced.mixedInkGroups).toBeUndefined();
      const drift = detectBookSyncDrift(
        { id: "b", name: "b", styleSourceDocumentId: "src", documents: [{ id: "src", name: "s", path: "s" }, { id: "tgt", name: "t", path: "t" }] } as never,
        new Map([["src", source], ["tgt", synced]]),
        { colors: true },
      );
      expect(drift.driftedDocumentIds).toEqual([]);
    });

    it("P51-T09a/b: demoting spot -> tint cleans dependent mixed-ink and remaps dangling refs to [Black]", () => {
      const source = makeMinimalDoc({
        id: "src",
        colors: {
          ...createDefaultSystemSwatches(),
          SpotB: makeSpot("SpotB"),
          SpotA: { kind: "tint", parentName: "SpotB", tint: 50 },
        },
      });
      const target = makeMinimalDoc({
        id: "tgt",
        colors: {
          ...createDefaultSystemSwatches(),
          SpotA: makeSpot("SpotA"),
          SpotB: makeSpot("SpotB"),
          MixedLocal: {
            kind: "mixed-ink",
            components: [
              { name: "SpotA", type: "spot", tint: 50 },
              { name: "Cyan", type: "process", tint: 20 },
            ],
          },
        },
        textStyle: { fontFamily: "Noto Sans KR", fontSize: 10, color: "MixedLocal" },
      });
      const { document: synced } = synchronizeBookDocument(source, target, { colors: true });
      expect(synced.colors!.MixedLocal).toBeUndefined();
      expect(synced.textStyle?.color).toBe(SYSTEM_SWATCH_BLACK);
    });

    it("P51.1-T04: fixpoint-cleans multi-hop MixedOuter -> MixedLocal -> SpotA demotion without polluting colors with [Black] spot", () => {
      for (const demoted of [
        makeProcess(0, 100, 100, 0),
        { kind: "tint", parentName: "SpotB", tint: 50 } as ColorSwatchEntry,
      ]) {
        const source = makeMinimalDoc({
          id: "src",
          colors: {
            ...createDefaultSystemSwatches(),
            SpotB: makeSpot("SpotB"),
            SpotA: demoted,
          },
        });
        const target = makeMinimalDoc({
          id: "tgt",
          colors: {
            ...createDefaultSystemSwatches(),
            SpotA: makeSpot("SpotA"),
            SpotB: makeSpot("SpotB"),
            MixedLocal: {
              kind: "mixed-ink",
              components: [
                { name: "SpotA", type: "spot", tint: 50 },
                { name: "Cyan", type: "process", tint: 20 },
              ],
            },
            MixedOuter: {
              kind: "mixed-ink",
              components: [
                { name: "MixedLocal", type: "spot", tint: 60 },
                { name: "Cyan", type: "process", tint: 10 },
              ],
            },
          },
          textStyle: { fontFamily: "Noto Sans KR", fontSize: 10, color: "MixedOuter" },
        });
        const { document: synced } = synchronizeBookDocument(source, target, { colors: true });
        expect(synced.colors!.MixedLocal).toBeUndefined();
        expect(synced.colors!.MixedOuter).toBeUndefined();
        expect(synced.textStyle?.color).toBe(SYSTEM_SWATCH_BLACK);
        for (const entry of Object.values(synced.colors ?? {})) {
          if (entry && typeof entry === "object" && "kind" in entry && entry.kind === "mixed-ink") {
            expect(entry.components.some((c) => c.type === "spot" && c.name === SYSTEM_SWATCH_BLACK)).toBe(false);
          }
        }
        const drift = detectBookSyncDrift(
          {
            id: "b",
            name: "b",
            styleSourceDocumentId: "src",
            documents: [
              { id: "src", name: "s", path: "s" },
              { id: "tgt", name: "t", path: "t" },
            ],
          } as never,
          new Map([
            ["src", source],
            ["tgt", synced],
          ]),
          { colors: true },
        );
        expect(drift.driftedDocumentIds).toEqual([]);
        expect(countSwatchReferences(synced, "MixedOuter")).toBe(0);
      }
    });

    it("P51-T11a: deduplicates mixedInkGroups[].inks when renaming into existing group ink", () => {
      const doc = makeMinimalDoc({
        colors: {
          ...createDefaultSystemSwatches(),
          SpotA: makeSpot("SpotA"),
        },
        mixedInkGroups: [
          {
            id: "g1",
            name: "G1",
            inks: [
              { name: "SpotA", type: "spot", initialPct: 10, repeat: 1, incrementPct: 10 },
              { name: "SpotB", type: "spot", initialPct: 20, repeat: 1, incrementPct: 10 },
            ],
          },
        ],
      });
      const renamed = renameColorInDocumentData(doc, "SpotA", "SpotB");
      expect(renamed.mixedInkGroups![0]!.inks).toHaveLength(1);
      expect(renamed.mixedInkGroups![0]!.inks[0]!.name).toBe("SpotB");
    });

    it("P52-T01 (C-14): rejects '/', '#', and control chars in isValidInkManagerKey via INVALID_SPOT_NAME_CHAR_RE SSOT", () => {
      expect(isValidInkManagerKey("Brand/Red")).toBe(false);
      expect(isValidInkManagerKey("Spot/Red")).toBe(false);
      expect(isValidInkManagerKey("Spot#1")).toBe(false);
      expect(isValidInkManagerKey("Spot\nA")).toBe(false);
      expect(isValidInkManagerKey("SpotRed")).toBe(true);
    });

    it("P52-T02 (C-15, C-17): tolerates null/malformed table borders, rows, and frames", () => {
      const doc = makeMinimalDoc({
        pages: [
          {
            id: "p1",
            width: 210,
            height: 297,
            children: [
              null as unknown as NonNullable<NonNullable<DocumentData["pages"]>[number]["children"]>[number],
              {
                type: "frame",
                id: "f1",
                position: "absolute",
                left: 0,
                top: 0,
                width: 50,
                height: 20,
                children: {
                  type: "table",
                  id: "t1",
                  colWidths: [50],
                  borders: { h: [null as never, [null as never]], v: [] },
                  children: [null as never],
                },
              },
            ],
          } as unknown as NonNullable<DocumentData["pages"]>[number],
        ],
      });
      expect(() => countSwatchReferences(doc, "SpotA")).not.toThrow();
      expect(() => renameColorInDocumentData(doc, "ProcessBlue", "ProcessBlue2")).not.toThrow();
      expect(() => normalizeDocumentData(doc)).not.toThrow();
    });

    it("P52-T03 (C-17): normalizes -0 tints to +0 in normalizeDocumentData", () => {
      const doc = makeMinimalDoc({
        textStyle: { fontFamily: "Noto Sans KR", fontSize: 10, color: "SpotA", colorTint: -0 },
        pages: [
          {
            id: "p1",
            width: 210,
            height: 297,
            children: [
              {
                type: "frame",
                id: "f1",
                position: "absolute",
                left: 0,
                top: 0,
                width: 50,
                height: 20,
                backgroundColor: "SpotA",
                backgroundTint: -0,
              },
            ],
          } as unknown as NonNullable<DocumentData["pages"]>[number],
        ],
      });
      const norm = normalizeDocumentData(doc);
      expect(Object.is(norm.textStyle?.colorTint, +0)).toBe(true);
      const frame = norm.pages![0]!.children![0] as { backgroundTint?: number };
      expect(Object.is(frame.backgroundTint, +0)).toBe(true);
    });

    it("P52-T11 (C-03): fixpoint-cleans TintOfMixed when MixedOnlyA degenerates on replace/merge", () => {
      const doc = makeMinimalDoc({
        colors: {
          ...createDefaultSystemSwatches(),
          SpotA: makeSpot("SpotA"),
          MixedOnlyA: {
            kind: "mixed-ink",
            components: [
              { name: "SpotA", type: "spot", tint: 50 },
              { name: "Cyan", type: "process", tint: 20 },
            ],
          },
          TintOfMixed: { kind: "tint", parentName: "MixedOnlyA", tint: 40 },
        },
      });
      const replaced = replaceColorInDocumentData(doc, "SpotA", SYSTEM_SWATCH_PAPER);
      expect(replaced.colors!.MixedOnlyA).toBeUndefined();
      expect(replaced.colors!.TintOfMixed).toBeUndefined();

      const merged = mergeColorsInDocumentData(doc, ["SpotA"], SYSTEM_SWATCH_PAPER);
      expect(merged.colors!.MixedOnlyA).toBeUndefined();
      expect(merged.colors!.TintOfMixed).toBeUndefined();
    });

    it("P52-T12 (C-04): removes target local Tint pointing to spot demoted to mixed-ink/tint while keeping process Tint", () => {
      const makeTarget = () =>
        makeMinimalDoc({
          id: "tgt",
          colors: {
            ...createDefaultSystemSwatches(),
            SpotA: makeSpot("SpotA"),
            SpotB: makeSpot("SpotB"),
            TintA: { kind: "tint", parentName: "SpotA", tint: 50 },
          },
          textStyle: { fontFamily: "Noto Sans KR", fontSize: 10, color: "TintA" },
        });

      const srcTint = makeMinimalDoc({
        id: "src-tint",
        colors: {
          ...createDefaultSystemSwatches(),
          SpotB: makeSpot("SpotB"),
          SpotA: { kind: "tint", parentName: "SpotB", tint: 40 },
        },
      });
      const { document: syncedTint } = synchronizeBookDocument(srcTint, makeTarget(), { colors: true });
      expect(syncedTint.colors!.TintA).toBeUndefined();
      expect(syncedTint.textStyle?.color).toBe(SYSTEM_SWATCH_BLACK);

      const srcProcess = makeMinimalDoc({
        id: "src-proc",
        colors: {
          ...createDefaultSystemSwatches(),
          SpotB: makeSpot("SpotB"),
          SpotA: makeProcess(0, 100, 100, 0),
        },
      });
      const { document: syncedProc } = synchronizeBookDocument(srcProcess, makeTarget(), { colors: true });
      expect(syncedProc.colors!.TintA).toBeDefined();
    });
  });

  describe("M-10: Book-Sync <-> Normalize SSOT & Rename/Merge spot integrity", () => {
    it("P52-T17 (C-05): rejects invalid PDF spot target names & plate collisions on rename while allowing process '/'", () => {
      const doc = makeMinimalDoc({
        colors: {
          ...createDefaultSystemSwatches(),
          SpotNoName: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 } },
          SpotOther: makeSpot("Other"),
          Proc: makeProcess(10, 20, 30, 0),
        },
      });
      expect(() => renameColorInDocumentData(doc, "SpotNoName", "Bad/Name")).toThrow(Error);
      expect(() => renameColorInDocumentData(doc, "SpotNoName", "spotother")).toThrow(Error);
      expect(() => renameColorInDocumentData(doc, "Proc", "Red/Blue")).not.toThrow();
    });

    it("P52-T06 / P52-T18 (C-06): preserves linkedExternal spotName when merge creates a new target without mutating frozen input", () => {
      const doc = makeMinimalDoc({
        colors: {
          ...createDefaultSystemSwatches(),
          ExtSpot: {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            cmyk: { c: 0, m: 255, y: 0, k: 0 },
            linkedExternal: true,
          },
        },
      });
      Object.freeze(doc.colors!.ExtSpot);
      const merged = mergeColorsInDocumentData(doc, ["ExtSpot"], "MergedSpot");
      expect(merged.colors!.MergedSpot).toMatchObject({
        kind: "base",
        linkedExternal: true,
        spotName: "ExtSpot",
      });
      expect((doc.colors!.ExtSpot as { spotName?: string }).spotName).toBeUndefined();
    });

    it("P52-T19 (C-07, C-08): aligns planInkManager & planMixedInkGroups validation with normalizeDocumentData", () => {
      const source = makeMinimalDoc({
        id: "src",
        colors: {
          ...createDefaultSystemSwatches(),
          SpotA: makeSpot("SpotA"),
          ProcessBlue: makeProcess(255, 128, 0, 0),
        },
        inkManager: {
          allSpotsToProcess: "yes" as unknown as boolean,
          defaultOverprintMode: 9 as unknown as 0 | 1,
          inks: {
            SpotA: { aliasTo: "ExternalPlaced", solidity: 2 },
            SpotToProc: { aliasTo: "ProcessBlue" },
          },
        },
        mixedInkGroups: [
          {
            id: "bad-ramp",
            name: "BadRamp",
            inks: [{ name: "SpotA", type: "spot", initialPct: 80, repeat: 5, incrementPct: 10 }],
          },
        ],
      });
      const target = makeMinimalDoc({ id: "tgt", colors: source.colors });
      const { document: synced } = synchronizeBookDocument(source, target, { colors: true });
      expect(synced.mixedInkGroups).toBeUndefined();
      expect(synced.inkManager?.allSpotsToProcess).toBeUndefined();
      expect(synced.inkManager?.defaultOverprintMode).toBeUndefined();
      expect(synced.inkManager?.inks?.SpotA?.solidity).toBe(1);
      expect(synced.inkManager?.inks?.SpotA?.aliasTo).toBe("ExternalPlaced");
      expect(synced.inkManager?.inks?.SpotToProc).toBeUndefined();

      const drift = detectBookSyncDrift(
        {
          id: "b",
          name: "b",
          styleSourceDocumentId: "src",
          documents: [
            { id: "src", name: "s", path: "s" },
            { id: "tgt", name: "t", path: "t" },
          ],
        } as never,
        new Map([
          ["src", source],
          ["tgt", synced],
        ]),
        { colors: true },
      );
      expect(drift.driftedDocumentIds).toEqual([]);
    });

    it("P52.1-T02 (WU-P52.1-01): keeps permissive 3-way synthesis for NullEntry and MissingSpot while isSpot stays strict false", () => {
      const resolver = new ColorResolver();
      resolver.init({
        ...createDefaultSystemSwatches(),
        SpotA: makeSpot("SpotA"),
        NullEntry: {
          kind: "mixed-ink",
          components: [
            null as unknown as { name: string; type: "spot"; tint: number },
            { name: "SpotA", type: "spot", tint: 50 },
          ],
        },
        MixedMissingPlusProcess: {
          kind: "mixed-ink",
          components: [
            { name: "MissingSpot", type: "spot", tint: 40 },
            { name: "Cyan", type: "process", tint: 50 },
          ],
        },
      });

      expect(resolver.isSpot("NullEntry")).toBe(false);
      expect(resolver.getPrintColorSpec("NullEntry")).toMatchObject({
        kind: "devicen",
        colorants: [{ name: "SpotA", type: "spot", tint: 50 }],
      });
      expect(resolver.getCSSColor("NullEntry")).not.toBe("transparent");

      expect(resolver.isSpot("MixedMissingPlusProcess")).toBe(false);
      expect(resolver.getPrintColorSpec("MixedMissingPlusProcess")).toMatchObject({
        kind: "process",
        cmyk: { c: 127.5, m: 0, y: 0, k: 0 },
      });
      expect(resolver.getCSSColor("MixedMissingPlusProcess")).not.toBe("transparent");
    });

    it("P52.1-T04 (REG-03): resolveCssColorName falls back to #000000 when ColorRegistry throws on uninitialized state", () => {
      const reg = ColorRegistry.getInstance();
      const origGetCSSColor = reg.getCSSColor.bind(reg);
      reg.getCSSColor = () => {
        throw new Error("not initialized");
      };
      try {
        // WU-P62-06 (T1-05): uninitialized fallback computes grayscale from clampTintPercent(80) -> #333333
        expect(resolveCssColorName("", 80)).toBe("#333333");
      } finally {
        reg.getCSSColor = origGetCSSColor;
      }
    });
  });

  describe("Patch 53 Public Contract Matrix (P53-T01..T16)", () => {
    it("P53-T01 (E-01): _snapshotNormalizedSwatch strips forbidden __proto__ key", () => {
      const poisoned = JSON.parse(
        '{"kind":"base","colorType":"spot","colorModel":"cmyk","cmyk":{"c":0,"m":255,"y":0,"k":0},"__proto__":{"polluted":true}}',
      ) as ColorSwatchEntry;
      const resolver = new ColorResolver();
      resolver.init({ ...createDefaultSystemSwatches(), Custom: poisoned });
      const snap = resolver.getSwatch("Custom");
      expect(snap).toBeDefined();
      expect(Object.getPrototypeOf(snap)).toBe(Object.prototype);
      expect("polluted" in (snap as object)).toBe(false);
    });

    it("P53-T02 (E-02): CustomReg with systemRole='registration' matches standard [Registration] across 4 APIs", () => {
      const resolver = new ColorResolver();
      resolver.init({
        ...createDefaultSystemSwatches(),
        CustomReg: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          systemRole: "registration",
          cmyk: { c: 255, m: 0, y: 0, k: 0 },
        },
      });
      expect(resolver.get("CustomReg")).toEqual({ c: 0, m: 0, y: 0, k: 255 });
      expect(resolver.getCSSColor("CustomReg")).toBe("#000000");
      expect(resolver.getPrintColorSpec("CustomReg")).toMatchObject({ kind: "registration", tint: 100 });
      expect(resolver.getPrintColorSpec("CustomReg", { tint: 50 })).toMatchObject({ kind: "registration", tint: 50 });
    });

    it("P53-T03 (E-03): color-conversion boundary guards do not throw on null/non-finite inputs", () => {
      expect(cmykToRgb(null as never)).toEqual({ r: 0, g: 0, b: 0 });
      expect(rgbToHex(null as never)).toBe("#000000");
      expect(opacityToHex(Number.NaN)).toBe("00");
      expect(hexToRgb("transparent")).toBeNull();
    });

    it("P53-T04 (E-04): labD50ToSrgb and blendSubtractiveInksToRgb read each property once", () => {
      let lReads = 0;
      const lab = {
        get l() {
          lReads += 1;
          return lReads === 1 ? 50 : Number.NaN;
        },
        a: 0,
        b: 0,
      };
      expect(() => labD50ToSrgb(lab)).not.toThrow();
      expect(lReads).toBe(1);

      let rgbReads = 0;
      const ink = {
        get rgb() {
          rgbReads += 1;
          return rgbReads === 1 ? { r: 100, g: 150, b: 200 } : { r: Number.NaN, g: 0, b: 0 };
        },
        tintPct: 50,
      };
      expect(() => blendSubtractiveInksToRgb([ink])).not.toThrow();
      expect(rgbReads).toBe(1);
      expect(applyTintToRgb({ r: 0, g: 0, b: 0 }, 0)).toEqual({ r: 255, g: 255, b: 255 });
    });

    it("P53-T05 (E-05): normalizeOptionalTint returns 0 fail-safe for non-number runtime values", () => {
      expect(normalizeOptionalTint(undefined)).toBeUndefined();
      expect(normalizeOptionalTint(null)).toBeUndefined();
      expect(normalizeOptionalTint(-0)).toBe(0);
      expect(normalizeOptionalTint("50" as never)).toBe(0);
      expect(normalizeOptionalTint({} as never)).toBe(0);
      expect(clampTintPercent("50" as never)).toBe(0);
    });

    it("P53-T06 (E-06): breakInkAliasCycles ignores null and forbidden __proto__ keys", () => {
      expect(() => breakInkAliasCycles(null as never)).not.toThrow();
      const inks = JSON.parse('{"SpotA":{"aliasTo":"__proto__"},"__proto__":{"aliasTo":"SpotA"}}');
      expect(() => breakInkAliasCycles(inks)).not.toThrow();
      expect(inks.SpotA.aliasTo).toBe("__proto__");
    });

    it("P53-T07 (E-09): mergeCoupledTextColorLayer ignores blank color overrides while resetting on non-empty override", () => {
      const base = { color: "SpotA", colorTint: 40, colorOverprint: true };
      expect(mergeCoupledTextColorLayer(base, { color: "" })).toEqual(base);
      expect(mergeCoupledTextColorLayer(base, { color: "   " })).toEqual(base);
      expect(mergeCoupledTextColorLayer(base, { color: "SpotB" })).toEqual({ color: "SpotB" });
    });

    it("P53-T08 (E-07, E-08): note query uses coupled color merge & character style extraction drops orphan tint/overprint", () => {
      const noteResult = queryNoteRunStyleAt(
        {
          note: {
            id: "fn-1",
            content: [{ content: "Hi", textInlineStyle: { color: "SpotB" } }],
          },
          effectiveTextStyle: { color: "SpotA", colorTint: 50, colorOverprint: true },
          effectiveParagraphStyle: {},
          documentStyles: undefined,
        },
        0,
      );
      expect(noteResult.style.color).toBe("SpotB");
      expect(noteResult.style.colorTint).toBeUndefined();
      expect(noteResult.style.colorOverprint).toBeUndefined();

      const extracted = extractStyleOverridePayload({
        targetType: "character",
        styleName: "CharStyle",
        mixed: false,
        override: { color: "SpotA" },
        plain: "AB",
        runMap: [
          { start: 0, end: 1, style: { color: "SpotA", colorTint: 50, colorOverprint: true } },
          { start: 1, end: 2, style: { color: "SpotB", colorTint: 50, colorOverprint: true } },
        ],
        offset: 0,
        selection: { start: 0, end: 2 },
        startBlock: 0,
        baseTextStyle: {},
        baseParagraphStyle: {},
        block: undefined,
      } as never);
      expect(extracted?.textStylePatch.color).toBeUndefined();
      expect(extracted?.textStylePatch.colorTint).toBeUndefined();
      expect(extracted?.textStylePatch.colorOverprint).toBeUndefined();
    });

    it("P53-T10 (E-11, E-12): traverses and normalizes paragraphStyle.listStyle.markerStyle", () => {
      const doc = makeMinimalDoc({
        paragraphStyle: {
          listStyle: {
            type: "bullet",
            markerStyle: {
              color: "SpotMarker",
              colorTint: -0,
              colorOverprint: "bad" as unknown as boolean,
            },
          },
        },
        colors: {
          ...createDefaultSystemSwatches(),
          SpotMarker: makeSpot("Marker"),
        },
      });
      expect(countSwatchReferences(doc, "SpotMarker")).toBeGreaterThanOrEqual(1);
      expect(findUnusedSwatches(doc)).not.toContain("SpotMarker");
      const renamed = renameColorInDocumentData(doc, "SpotMarker", "SpotRenamed");
      expect(renamed.paragraphStyle?.listStyle?.markerStyle?.color).toBe("SpotRenamed");
      const norm = normalizeDocumentData(doc);
      expect(Object.is(norm.paragraphStyle?.listStyle?.markerStyle?.colorTint, +0)).toBe(true);
      expect(norm.paragraphStyle?.listStyle?.markerStyle?.colorOverprint).toBeUndefined();
    });

    it("P53-T11 (E-13, REG-53-01): synchronizeBookDocument and detectBookSyncDrift agree on deletedMixedKeys in inkManager including source.inkManager === undefined", () => {
      const source = makeMinimalDoc({
        id: "src",
        colors: {
          ...createDefaultSystemSwatches(),
          SpotA: makeProcess(0, 100, 100, 0),
        },
        inkManager: { inks: { SpotB: { solidity: 0.8 } } },
      });
      const target = makeMinimalDoc({
        id: "tgt",
        colors: {
          ...createDefaultSystemSwatches(),
          SpotA: makeSpot("SpotA"),
          MixedLocal: {
            kind: "mixed-ink",
            components: [
              { name: "SpotA", type: "spot", tint: 50 },
              { name: "Cyan", type: "process", tint: 20 },
            ],
          },
        },
        inkManager: { inks: { MixedLocal: { solidity: 0.5 } } },
      });
      const preDrift = detectBookSyncDrift(
        {
          id: "b",
          name: "b",
          styleSourceDocumentId: "src",
          documents: [
            { id: "src", name: "s", path: "s" },
            { id: "tgt", name: "t", path: "t" },
          ],
        } as never,
        new Map([
          ["src", source],
          ["tgt", target],
        ]),
        { colors: true },
      );
      expect(preDrift.driftedDocumentIds).toContain("tgt");
      const { document: synced } = synchronizeBookDocument(source, target, { colors: true });
      expect(synced.inkManager?.inks?.MixedLocal).toBeUndefined();
      const drift = detectBookSyncDrift(
        {
          id: "b",
          name: "b",
          styleSourceDocumentId: "src",
          documents: [
            { id: "src", name: "s", path: "s" },
            { id: "tgt", name: "t", path: "t" },
          ],
        } as never,
        new Map([
          ["src", source],
          ["tgt", synced],
        ]),
        { colors: true },
      );
      expect(drift.driftedDocumentIds).toEqual([]);

      // (b) REG-53-01: source.inkManager === undefined + target has deleted MixedLocal key & aliasTo
      const srcNoInk = makeMinimalDoc({
        id: "src2",
        colors: {
          ...createDefaultSystemSwatches(),
          SpotA: makeProcess(0, 100, 100, 0),
        },
        inkManager: undefined,
      });
      const tgtWithAlias = makeMinimalDoc({
        id: "tgt2",
        colors: target.colors,
        inkManager: {
          inks: {
            MixedLocal: { convertToProcess: true },
            SpotB: { aliasTo: "MixedLocal" },
          },
        },
      });
      const preDriftNoInk = detectBookSyncDrift(
        {
          id: "b2",
          name: "b2",
          styleSourceDocumentId: "src2",
          documents: [
            { id: "src2", name: "s", path: "s" },
            { id: "tgt2", name: "t", path: "t" },
          ],
        } as never,
        new Map([
          ["src2", srcNoInk],
          ["tgt2", tgtWithAlias],
        ]),
        { colors: true },
      );
      expect(preDriftNoInk.driftedDocumentIds).toContain("tgt2");
      const { document: syncedNoInk } = synchronizeBookDocument(srcNoInk, tgtWithAlias, { colors: true });
      expect(syncedNoInk.inkManager).toBeUndefined();
    });

    it("P53-T12 (E-14): rejects aliasTo pointing to dropped corrupted color while keeping external placed spot", () => {
      const doc = makeMinimalDoc({
        colors: {
          ...createDefaultSystemSwatches(),
          SpotA: makeSpot("SpotA"),
          BadProc: { kind: "base", colorType: "process", colorModel: "cmyk", cmyk: { c: 999, m: 0, y: 0, k: 0 } } as never,
        },
        inkManager: {
          inks: {
            SpotA: { aliasTo: "BadProc" },
            SpotB: { aliasTo: "PlacedSpot" },
          },
        },
      });
      const norm = normalizeDocumentData(doc);
      expect(norm.inkManager?.inks?.SpotA?.aliasTo).toBeUndefined();
      expect(norm.inkManager?.inks?.SpotB?.aliasTo).toBe("PlacedSpot");
    });

    it("P53-T14 (E-15): normalizeBookData handles malformed/null fields without throwing", () => {
      const bad = {
        id: "b",
        name: "B",
        documents: {} as never,
        numberingOptions: null as never,
        syncOptions: null as never,
      };
      const norm = normalizeBookData(bad);
      expect(norm.documents).toEqual([]);
      expect(norm.numberingOptions).toBeUndefined();
      expect(norm.syncOptions).toBeUndefined();
    });

    it("P53-T15 (E-20): ColorRegistryEngineImpl tolerates null init and blank/forbidden keys", () => {
      const impl = ColorRegistryEngineImpl.create();
      expect(() => impl.init(null as never)).not.toThrow();
      expect(impl.getSwatch("__proto__")).toBeUndefined();
    });

    it("P53-T16 (E-16): isVisibleColorOverprint & isTextFillOverprintActive reject whitespace and transparent", () => {
      expect(isVisibleColorOverprint("   ", true)).toBe(false);
      expect(isVisibleColorOverprint("SpotA", true, "transparent")).toBe(false);
      expect(isVisibleColorOverprint("[None]", true)).toBe(false);
      expect(isVisibleColorOverprint("SpotA", true, "#FF0000")).toBe(true);
      expect(isTextFillOverprintActive("SpotA", true, "transparent")).toBe(false);
      expect(isTextFillOverprintActive("SpotA", true, "#FF0000")).toBe(true);
    });

    it("P53-T09 (E-10): TextFrameEngine.drawList invalidates deco paint cache on textStyle color/tint/overprint change", async () => {
      const font = FontLoaderEngineImpl.create();
      await font.init([{ family: "sans-serif", ttfFilename: "", base64Data: "" }]);
      const color = ColorRegistryEngineImpl.create();
      color.init({
        ...createDefaultSystemSwatches(),
        SpotA: makeSpot("SpotA"),
        SpotB: makeSpot("SpotB"),
      });
      const doc: DocumentData = {
        width: 210,
        height: 297,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.2 },
        textStyle: { fontFamily: "sans-serif", fontSize: 4 },
        pages: [
          {
            id: "p1",
            width: 210,
            height: 297,
            columns: 1,
            gap: 0,
            paragraphStyle: { lineGap: 1.2 },
            textStyle: { fontFamily: "sans-serif", fontSize: 4 },
            children: [
              {
                id: "f1",
                type: "frame",
                position: "absolute",
                left: 10,
                top: 10,
                width: 100,
                height: 20,
                children: {
                  type: "text-frame",
                  id: "tf1",
                  content: "AB",
                  column: [100],
                  gap: [],
                  paragraphStyle: {},
                  textStyle: { fontFamily: "sans-serif", fontSize: 4, underline: true, color: "SpotA", colorTint: 40, colorOverprint: true },
                },
              },
            ],
          },
        ],
      };
      const docEngine = DocumentEngine.create(doc, font, color, 96 / 25.4);
      const pe = PageEngine.create(doc.pages![0]!, font, color, 96 / 25.4);
      pe.layout(doc.pages![0]!.children ?? []);
      docEngine.adoptPageEngines([pe]);
      docEngine.layout();
      const engine = pe.collectVisibleTextFrameEngines()[0]!;

      const first = engine.drawList;
      expect(first.decos.length).toBeGreaterThan(0);
      expect(first.decos[0]).toMatchObject({ colorName: "SpotA", colorTint: 40, colorOverprint: true });

      engine.textStyle = { fontFamily: "sans-serif", fontSize: 4, underline: true, color: "SpotB", colorTint: 80, colorOverprint: false };
      engine.layoutText();
      const second = engine.drawList;
      expect(second.decos.length).toBeGreaterThan(0);
      expect(second.decos[0]).toMatchObject({ colorName: "SpotB", colorTint: 80, colorOverprint: false });
    });

    it("P53-T13 (E-15, RES-53-01): low-level color-references APIs and cleanupMixedInkGroups tolerate malformed null/non-array inputs", () => {
      expect(() => mergeMixedComponents([], {})).not.toThrow();
      expect(() =>
        decomposeProcessSwatch(
          { kind: "base", colorType: "process", colorModel: "cmyk", cmyk: { c: 128, m: 0, y: 0, k: 0 } },
          50,
        ),
      ).not.toThrow();
      const badDoc = makeMinimalDoc({
        mixedInkGroups: [
          null as never,
          { id: "g", name: "G", inks: null as never },
        ],
        stories: [
          {
            id: "s1",
            content: [null as never],
            paragraphs: [null as never],
          } as never,
        ],
      });
      expect(() => remapDocumentColorNamesInPlace(structuredClone(badDoc), (n) => n)).not.toThrow();
      expect(() => listDocumentSwatchKeys(badDoc)).not.toThrow();
      expect(isLegacySwatchEntry({ c: 0, m: 0, y: 0, k: 255 })).toBe(true);
      expect(() => collectSwatchInternalReferences(Object.create(null))).not.toThrow();
      expect(() => normalizeColorSetEntries(Object.create(null))).not.toThrow();
      expect(() => replaceColorInDocumentData(badDoc, "SpotA", SYSTEM_SWATCH_PAPER)).not.toThrow();
    });

    it("P53.1-T01 (REG-53-02): cleanParagraphBlocksColorDefaults preserves empty textStyle when only paragraphStyle changes", () => {
      const doc = makeMinimalDoc({
        stories: [
          {
            id: "s1",
            content: "Hello",
            paragraphs: [
              {
                textStyle: {},
                paragraphStyle: {
                  listStyle: {
                    type: "bullet",
                    markerStyle: { color: "SpotA", colorTint: -0 },
                  },
                },
              },
            ],
          } as never,
        ],
      });
      const norm = normalizeDocumentData(doc);
      const block = (norm.stories![0] as { paragraphs: Array<{ textStyle?: object; paragraphStyle?: { listStyle?: { markerStyle?: { colorTint?: number } } } }> }).paragraphs[0]!;
      expect(Object.is(block.paragraphStyle?.listStyle?.markerStyle?.colorTint, +0)).toBe(true);
      expect(block.textStyle).toEqual({});
    });

    it("P53.1-T02 (RES-53-01): truthy primitive doc.textStyle does not throw in normalizeDocumentData or countSwatchReferences", () => {
      const doc = makeMinimalDoc({
        textStyle: "bad" as never,
      });
      expect(() => normalizeDocumentData(doc)).not.toThrow();
      expect(() => countSwatchReferences(doc, "SpotA")).not.toThrow();
    });
  });

  describe("Patch 54 C-14 SSOT Alignment (P54-T01..T03)", () => {
    it("P54-T01: rejects '/', '#', and control chars identically across ink-alias validators", () => {
      for (const bad of ["Brand/Red", "Spot/1", "Spot#1", "Spot\x00A", "Spot\nA"]) {
        expect(isValidInkManagerKey(bad)).toBe(false);
        expect(isValidInkAliasTargetName(bad)).toBe(false);
        expect(isValidCustomSpotAliasSwatch(bad, makeSpot("SafeName"))).toBe(false);
      }
      expect(isValidInkManagerKey("SpotRed")).toBe(true);
      expect(isValidInkManagerKey("Cyan")).toBe(true);
      expect(isValidInkAliasTargetName("Cyan")).toBe(true);
      expect(isValidCustomSpotAliasSwatch("SpotRed", makeSpot("SpotRed"))).toBe(true);
    });

    it("P54-T02: strips slash inkManager keys/aliasTo while preserving P38-T04 doc.colors and mixedInkGroups", () => {
      const doc = makeMinimalDoc({
        id: "src",
        colors: {
          ...createDefaultSystemSwatches(),
          "Brand/Red": makeSpot("BrandRed"),
          SpotA: makeSpot("SpotA"),
        },
        inkManager: {
          inks: {
            "Brand/Red": { solidity: 0.5 },
            SpotA: { aliasTo: "Brand/Red" },
          },
        },
        mixedInkGroups: [
          {
            id: "g",
            name: "G",
            inks: [{ name: "Brand/Red", type: "spot", initialPct: 10, repeat: 1, incrementPct: 10 }],
          },
        ],
      });
      const norm = normalizeDocumentData(doc);
      expect(norm.inkManager).toBeUndefined();
      expect(norm.colors!["Brand/Red"]).toBeDefined();
      expect(norm.mixedInkGroups).toHaveLength(1);

      const target = makeMinimalDoc({ id: "tgt", colors: {} });
      const { document: synced } = synchronizeBookDocument(doc, target, { colors: true });
      expect(synced.inkManager).toBeUndefined();
      expect(synced.colors!["Brand/Red"]).toBeDefined();
      expect(synced.mixedInkGroups).toHaveLength(1);

      const drift = detectBookSyncDrift(
        {
          id: "b",
          name: "b",
          styleSourceDocumentId: "src",
          documents: [
            { id: "src", name: "s", path: "s" },
            { id: "tgt", name: "t", path: "t" },
          ],
        } as never,
        new Map([
          ["src", doc],
          ["tgt", synced],
        ]),
        { colors: true },
      );
      expect(drift.driftedDocumentIds).toEqual([]);
    });

    it("P54-T03: safely handles slash keys in breakInkAliasCycles/replace while rejecting un-named spot rename to slash", () => {
      const inks = { "Brand/Red": { aliasTo: "SpotA" }, SpotA: { aliasTo: "Brand/Red" } };
      expect(() => breakInkAliasCycles(inks)).not.toThrow();

      const doc = makeMinimalDoc({
        colors: {
          ...createDefaultSystemSwatches(),
          SpotNoName: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 } },
        },
        inkManager: {
          inks: {
            "Brand/Red": { solidity: 0.5 },
            SpotNoName: { aliasTo: "Brand/Red" },
          },
        },
      });
      expect(() => replaceColorInDocumentData(doc, "SpotNoName", SYSTEM_SWATCH_PAPER)).not.toThrow();
      expect(() => renameColorInDocumentData(doc, "SpotNoName", "Bad/Slash")).toThrow(Error);
    });
  });

  describe("Patch 55 Contract Matrix (WU-P55-01..14)", () => {
    it("P55-T01 (P2A-01 / core parity): sanitizeSwatchForSerialization blocks system swatch keys while isValidMixedInkSpotComponent rejects PDF reserved/delimiter spotNames", () => {
      for (const sys of ["[None]", "[Paper]", "[Black]", "[Registration]"]) {
        expect(() =>
          sanitizeSwatchForSerialization({
            kind: "mixed-ink",
            components: [{ name: sys, type: "spot", tint: 50 }],
          } as ColorSwatchEntry),
        ).toThrow(RangeError);
      }
      // Valid swatch dictionary keys survive sanitizeSwatchForSerialization (core parity)
      const ok = sanitizeSwatchForSerialization({
        kind: "mixed-ink",
        components: [{ name: "Brand/Red", type: "spot", tint: 50 }],
      } as ColorSwatchEntry);
      expect("kind" in ok && ok.kind === "mixed-ink").toBe(true);
      // Context-aware PDF colorant validation rejects reserved/delimiter spot names
      const colors: CMYKColorSet = {
        ...createDefaultSystemSwatches(),
        BadSlash: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: "Brand/Red" },
        BadReserved: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: "Cyan" },
        GoodSlashKey: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: "PANTONE 185 C" },
      };
      expect(isValidMixedInkSpotComponent(colors, "BadSlash")).toBe(false);
      expect(isValidMixedInkSpotComponent(colors, "BadReserved")).toBe(false);
      expect(isValidMixedInkSpotComponent(colors, "GoodSlashKey")).toBe(true);
    });

    it("P55-T02 (P2A-06): mixed-ink keeps metadata of positive-tint alias over 0%-tint leading entry", () => {
      const resolver = new ColorResolver();
      resolver.init({
        ...createDefaultSystemSwatches(),
        SpotLead: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          spotName: "SharedSpot",
          solidity: 0.2,
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
        },
        SpotReal: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          spotName: "SharedSpot",
          solidity: 0.9,
          cmyk: { c: 255, m: 0, y: 0, k: 0 },
        },
        MixZeroLead: {
          kind: "mixed-ink",
          components: [
            { name: "SpotLead", type: "spot", tint: 0 },
            { name: "SpotReal", type: "spot", tint: 80 },
          ],
        },
      });
      const spec = resolver.getPrintColorSpec("MixZeroLead");
      expect(spec.kind).toBe("devicen");
      if (spec.kind === "devicen") {
        expect(spec.colorants[0]).toMatchObject({ name: "SharedSpot", tint: 80, solidity: 0.9 });
      }
    });

    it("P55-T03 (P1A-05): getPrintColorSpec applies InkManager overrides only when applyInkManagerOverrides is true", () => {
      const resolver = new ColorResolver();
      resolver.init({
        ...createDefaultSystemSwatches(),
        SpotA: makeSpot("SpotA"),
        SpotB: makeSpot("SpotB"),
        MixA: {
          kind: "mixed-ink",
          components: [
            { name: "SpotA", type: "spot", tint: 50 },
            { name: "Cyan", type: "process", tint: 20 },
          ],
        },
      });
      const allProcess = { allSpotsToProcess: true };
      expect(resolver.getPrintColorSpec("SpotA", { inkManager: allProcess }).kind).toBe("spot");
      expect(
        resolver.getPrintColorSpec("SpotA", { inkManager: allProcess, applyInkManagerOverrides: true }),
      ).toMatchObject({ kind: "process", cmyk: { c: 0, m: 255, y: 128, k: 0 } });

      const aliasIm = { inks: { SpotA: { aliasTo: "SpotB" } } };
      expect(
        resolver.getPrintColorSpec("SpotA", { inkManager: aliasIm, applyInkManagerOverrides: true }),
      ).toMatchObject({ kind: "spot", spotName: "SpotB" });

      const convIm = { inks: { SpotA: { convertToProcess: true } } };
      expect(
        resolver.getPrintColorSpec("MixA", { inkManager: convIm, applyInkManagerOverrides: true }).kind,
      ).toBe("process");
    });

    it("P55-T04 (P1B-07, P2C-04): trims whitespace-only and padded names in resolveInheritedSlotPaint and resolveCssColorName", () => {
      expect(
        resolveInheritedSlotPaint("   ", undefined, undefined, { name: "SpotA", tint: 60, overprint: true }),
      ).toEqual({ name: "SpotA", tint: 60, overprint: true });
      expect(
        resolveInheritedSlotPaint(" [None] ", 50, true, { name: "SpotA", tint: 60, overprint: true }),
      ).toEqual({ name: "[None]", tint: 50, overprint: true });
      ColorRegistry.getInstance().init(createDefaultSystemSwatches());
      expect(resolveCssColorName("   ")).toBe(ColorRegistry.getInstance().getCSSColor(SYSTEM_SWATCH_BLACK));
    });

    it("P55-T05 (P2B-01, P1C-02): book-sync clears aliasTo on demoted spot and validates mixedInkGroups when colors undefined", () => {
      const src = makeMinimalDoc({
        id: "src",
        colors: {
          ...createDefaultSystemSwatches(),
          SpotA: makeProcess(0, 100, 100, 0),
        },
        inkManager: undefined,
      });
      const tgt = makeMinimalDoc({
        id: "tgt",
        colors: {
          ...createDefaultSystemSwatches(),
          SpotA: makeSpot("SpotA"),
          SpotB: makeSpot("SpotB"),
        },
        inkManager: { inks: { SpotB: { aliasTo: "SpotA" } } },
      });
      const { document: synced } = synchronizeBookDocument(src, tgt, { colors: true });
      expect(synced.inkManager?.inks?.SpotB?.aliasTo).toBeUndefined();

      const srcNoColors = {
        id: "s-nc",
        pages: [],
        mixedInkGroups: [
          {
            id: "bad-g",
            name: "BadG",
            inks: [{ name: "MissingSpot", type: "spot", initialPct: 10, repeat: 200, incrementPct: 10 }],
          },
        ],
      } as unknown as DocumentData;
      const tgtNoColors = { id: "t-nc", pages: [] } as unknown as DocumentData;
      const { document: syncedNoColors } = synchronizeBookDocument(srcNoColors, tgtNoColors, { colors: true });
      expect(syncedNoColors.mixedInkGroups).toBeUndefined();
    });

    it("P55-T06 (P2B-04): normalizeDocumentData prefers NFC key over NFD duplicate base spot key", () => {
      const nfc = "\uD310\uD1A4";
      const nfd = nfc.normalize("NFD");
      const doc = makeMinimalDoc({
        colors: {
          ...createDefaultSystemSwatches(),
          [nfd]: makeSpot("Shared"),
          [nfc]: makeSpot("Shared"),
        },
      });
      const norm = normalizeDocumentData(doc);
      expect(Object.prototype.hasOwnProperty.call(norm.colors!, nfc)).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(norm.colors!, nfd)).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // Patch 55.1 (WU-P55.1-07): Public Contract Matrix A–E
  // ---------------------------------------------------------------------------
  describe("Patch 55.1 — Public Contract Matrix (Matrix A–E)", () => {
    it("P55.1-M-A (R55-06): isValidInkManagerKey SSOT reference equality and 128B key guard", () => {
      expect(colorResolverIsValidInkManagerKey).toBe(isValidInkManagerKey);
      const longKey = "A".repeat(128);
      expect(isValidInkManagerKey(longKey)).toBe(false);
      const resolver = new ColorResolver();
      resolver.init({
        ...createDefaultSystemSwatches(),
        SpotA: makeSpot("SpotA"),
      });
      const spec = resolver.getPrintColorSpec("SpotA", {
        applyInkManagerOverrides: true,
        inkManager: {
          inks: {
            [longKey]: { convertToProcess: true },
            SpotA: { aliasTo: "SpotB" },
          },
        },
      });
      expect(spec.kind).toBe("spot");
      if (spec.kind === "spot") expect(spec.spotName).toBe("SpotB");
    });

    it("P55.1-M-B (P1A-05, R55-05, R55-06): alias cycles, multi-hop convertToProcess, Lab, solidity, stale solidity removal, single rounding", () => {
      const resolver = new ColorResolver();
      resolver.init({
        ...createDefaultSystemSwatches(),
        SpotA: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 127, m: 0, y: 0, k: 0 },
          spotName: "SpotA",
          solidity: 0.2,
        },
        SpotB: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 127, m: 0, y: 0, k: 0 },
          spotName: "SpotB",
        },
        SpotLab: {
          kind: "base",
          colorType: "spot",
          colorModel: "lab",
          lab: { l: 50, a: 40, b: 30 },
          spotName: "SpotLab",
        },
        MixZeroThenPos: {
          kind: "mixed-ink",
          components: [
            { name: "SpotA", type: "spot", tint: 0 },
            { name: "SpotB", type: "spot", tint: 80 },
          ],
        },
        MixTwoSpots: {
          kind: "mixed-ink",
          components: [
            { name: "SpotA", type: "spot", tint: 50 },
            { name: "SpotB", type: "spot", tint: 50 },
          ],
        },
      });

      // Cycle A <-> B terminates safely
      const cycleSpec = resolver.getPrintColorSpec("SpotA", {
        applyInkManagerOverrides: true,
        inkManager: {
          inks: {
            SpotA: { aliasTo: "SpotB" },
            SpotB: { aliasTo: "SpotA" },
          },
        },
      });
      expect(cycleSpec.kind).toBe("spot");

      // Multi-hop A -> B(convertToProcess) -> C propagates convertToProcess
      const chainSpec = resolver.getPrintColorSpec("SpotA", {
        applyInkManagerOverrides: true,
        inkManager: {
          inks: {
            SpotA: { aliasTo: "SpotB" },
            SpotB: { convertToProcess: true, aliasTo: "SpotC" },
          },
        },
      });
      expect(chainSpec.kind).toBe("process");

      // aliasTo -> Cyan process plate
      const plateSpec = resolver.getPrintColorSpec("SpotA", {
        applyInkManagerOverrides: true,
        tint: 50,
        inkManager: { inks: { SpotA: { aliasTo: "Cyan" } } },
      });
      expect(plateSpec.kind).toBe("process");
      if (plateSpec.kind === "process") {
        // WU-P57-01 (P1A-01): _resolveProcessSpec delegates to scaleCmyk, preserving fractional precision
        expect(plateSpec.cmyk.c).toBeCloseTo(127.5, 6);
        expect(plateSpec.cmyk.k).toBe(0);
      }

      // solidity override & overprint preservation
      const solSpec = resolver.getPrintColorSpec("SpotA", {
        applyInkManagerOverrides: true,
        overprint: true,
        inkManager: { inks: { SpotA: { solidity: 0.75 } } },
      });
      expect(solSpec.kind).toBe("spot");
      if (solSpec.kind === "spot") {
        expect(solSpec.solidity).toBe(0.75);
        expect(solSpec.overprint).toBe(true);
        expect(solSpec.overprintMode).toBe(1);
      }

      // Lab alternate with allSpotsToProcess
      const labSpec = resolver.getPrintColorSpec("SpotLab", {
        applyInkManagerOverrides: true,
        inkManager: { allSpotsToProcess: true },
      });
      expect(labSpec.kind).toBe("process");

      // R55-05: prevTint === 0 && incoming.tint > 0 with incoming.solidity === undefined deletes stale solidity
      const mergedSpot = resolver.getPrintColorSpec("MixZeroThenPos", {
        applyInkManagerOverrides: true,
        inkManager: { inks: { SpotB: { aliasTo: "SpotA" } } },
      });
      expect(mergedSpot.kind).toBe("devicen");
      if (mergedSpot.kind === "devicen") {
        expect(mergedSpot.colorants.length).toBe(1);
        expect(mergedSpot.colorants[0]?.tint).toBe(80);
        expect("solidity" in mergedSpot.colorants[0]!).toBe(false);
        expect(mergedSpot.colorants[0]?.solidity).toBeUndefined();
      }

      // R55-06: single-rounding CMYK alternate folding in devicen
      // SpotA 50% (127 * 0.5 / 255) + SpotB 50% (127 * 0.5 / 255) subtractive = ~43.6% -> round(111.17) = 111
      const folded = resolver.getPrintColorSpec("MixTwoSpots", {
        applyInkManagerOverrides: true,
        inkManager: { allSpotsToProcess: true },
      });
      expect(folded.kind).toBe("process");
      if (folded.kind === "process") {
        // WU-P58-07 (A-08): §6.2 floating-point precision preserved instead of Math.round
        const p = (127 / 255) * 0.5;
        const expected = (1 - (1 - p) * (1 - p)) * 255;
        expect(folded.cmyk.c).toBeCloseTo(expected, 6);
      }
    });

    it("P55.1-M-C (R55-07): resolveCssColorName handles non-string/whitespace and resolveOptionalCssColor returns undefined on blank", () => {
      expect(resolveCssColorName(undefined as unknown as string)).toBe("#000000");
      expect(resolveCssColorName(null as unknown as string)).toBe("#000000");
      expect(resolveCssColorName("   ")).toBe("#000000");
      expect(resolveOptionalCssColor(undefined)).toBeUndefined();
      expect(resolveOptionalCssColor("")).toBeUndefined();
      expect(resolveOptionalCssColor("   ")).toBeUndefined();
    });

    it("P55.1-M-D (P1C-01, P2B-03, P2B-05): normalizeDocumentData cleans TextFrame.paragraphStyle & rename deletes empty inkManager", () => {
      const doc = makeMinimalDoc({
        colors: {
          ...createDefaultSystemSwatches(),
          SpotA: makeSpot("SpotA"),
          SpotB: makeSpot("SpotB"),
        },
        inkManager: { inks: { "Bad/Key": { solidity: 0.5 } } },
        pages: [
          {
            id: "p1",
            width: 210,
            height: 297,
            columns: 1,
            gap: 0,
            paragraphStyle: {},
            textStyle: {},
            children: [
              {
                id: "f1",
                type: "frame",
                children: {
                  id: "tf1",
                  type: "text-frame",
                  paragraphStyle: {
                    listStyle: {
                      type: "disc",
                      markerStyle: { color: "SpotA", colorTint: -0, colorOverprint: "yes" },
                    },
                  },
                },
              },
            ],
          },
        ],
      } as unknown as Partial<DocumentData>);
      const norm = normalizeDocumentData(doc);
      const tfPara = (norm.pages?.[0]?.children?.[0] as {
        children?: { paragraphStyle?: { listStyle?: { markerStyle?: Record<string, unknown> } } };
      })?.children?.paragraphStyle;
      expect(Object.is(tfPara?.listStyle?.markerStyle?.colorTint, -0)).toBe(false);
      expect(tfPara?.listStyle?.markerStyle?.colorOverprint).toBeUndefined();

      expect(() => renameColorInDocumentData(doc, "SpotA", "a/b")).toThrow(/Invalid spot target swatch name/);
      const renamedClean = renameColorInDocumentData(doc, "SpotA", "SpotC");
      expect(renamedClean.inkManager).toBeUndefined();
    });

    it("P55.1-M-E (P2B-01, P2B-02, R55-03): demotedSpotKeys removes own key and aliasTo symmetrically across drift and sync", () => {
      const src = makeMinimalDoc({
        id: "src",
        colors: {
          ...createDefaultSystemSwatches(),
          SpotA: {
            kind: "base",
            colorType: "process",
            colorModel: "cmyk",
            cmyk: { c: 0, m: 100, y: 0, k: 0 },
          },
          SpotB: makeSpot("SpotB"),
        },
        inkManager: undefined,
      });
      const tgt = makeMinimalDoc({
        id: "tgt",
        colors: {
          ...createDefaultSystemSwatches(),
          SpotA: makeSpot("SpotA"),
          SpotB: makeSpot("SpotB"),
        },
        inkManager: {
          inks: {
            SpotA: { solidity: 0.4 },
            SpotB: { aliasTo: "SpotA" },
          },
        },
      });
      const book = {
        id: "book-1",
        name: "Book 1",
        styleSourceDocumentId: "src",
        documents: [
          { id: "src", title: "src", sourceRef: "src.json" },
          { id: "tgt", title: "tgt", sourceRef: "tgt.json" },
        ],
      };
      const drift = detectBookSyncDrift(book, new Map([["src", src], ["tgt", tgt]]), { colors: true });
      const { document: synced } = synchronizeBookDocument(src, tgt, { colors: true });
      expect(drift.documents[0]?.items.some((e) => e.category === "colors" && e.key === "inkManager" && e.kind === "updated")).toBe(true);
      expect(synced.inkManager?.inks?.SpotA).toBeUndefined();
      expect(synced.inkManager?.inks?.SpotB?.aliasTo).toBeUndefined();
      expect(synced.inkManager).toBeUndefined();

      // Empty / invalid-only inkManager drift <-> sync parity (source.inkManager = {})
      const tgtInvalid = makeMinimalDoc({
        id: "tgt-inv",
        colors: { ...createDefaultSystemSwatches() },
        inkManager: { inks: { "Bad/Slash": { solidity: 0.5 } } },
      });
      const srcEmpty = makeMinimalDoc({
        id: "src-e",
        colors: { ...createDefaultSystemSwatches() },
        inkManager: {},
      });
      const bookInv = {
        id: "book-2",
        name: "Book 2",
        styleSourceDocumentId: "src-e",
        documents: [
          { id: "src-e", title: "src-e", sourceRef: "src-e.json" },
          { id: "tgt-inv", title: "tgt-inv", sourceRef: "tgt-inv.json" },
        ],
      };
      const driftInv = detectBookSyncDrift(bookInv, new Map([["src-e", srcEmpty], ["tgt-inv", tgtInvalid]]), { colors: true });
      const { document: syncedInv } = synchronizeBookDocument(srcEmpty, tgtInvalid, { colors: true });
      expect(driftInv.documents[0]?.items.some((e) => e.key === "inkManager")).toBe(true);
      expect(syncedInv.inkManager).toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------
  // Patch 56 (WU-P56-10): Public Contract Matrix A–E
  // ---------------------------------------------------------------------------
  describe("Patch 56 — Public Contract Matrix (Matrix A–E)", () => {
    it("P56-M-A (P2A-01): mixed-ink swatch keys 'Brand/Red' and 'Cyan' survive sanitizeSwatchForSerialization while system swatches fail", () => {
      for (const key of ["Brand/Red", "Cyan"]) {
        const res = sanitizeSwatchForSerialization({
          kind: "mixed-ink",
          components: [{ name: key, type: "spot", tint: 40 }],
        } as ColorSwatchEntry);
        expect("kind" in res && res.kind === "mixed-ink").toBe(true);
      }
      for (const sys of ["[Black]", "[None]"]) {
        expect(() =>
          sanitizeSwatchForSerialization({
            kind: "mixed-ink",
            components: [{ name: sys, type: "spot", tint: 40 }],
          } as ColorSwatchEntry),
        ).toThrow(RangeError);
      }
    });

    it("P56-M-B (1A-02, 1A-10, 1A-11): init() snapshots input against external mutation & process+lab displays Lab sRGB", () => {
      const mutable: CMYKColorSet = {
        ...createDefaultSystemSwatches(),
        SpotA: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
          spotName: "SpotA",
        },
        ProcessLabOnly: {
          kind: "base",
          colorType: "process",
          colorModel: "lab",
          lab: { l: 50, a: 40, b: 30 },
        } as ColorSwatchEntry,
      };
      const resolver = new ColorResolver();
      resolver.init(mutable);
      // Mutate caller object after init
      (mutable.SpotA as { cmyk: { m: number } }).cmyk.m = 0;
      expect(resolver.get("SpotA").m).toBe(255);
      // Process+Lab without CMYK renders Lab sRGB instead of K100 #000000
      expect(resolver.getCSSColor("ProcessLabOnly")).not.toBe("#000000");
    });

    it("P56-M-C (1A-01, P2A-04, 1A-04, 1A-05): fallbackCmyk priority, >16ch folding, spot->Black auto-overprint, NFC priority", () => {
      const resolver = new ColorResolver();
      const colors: CMYKColorSet = {
        ...createDefaultSystemSwatches(),
        SpotLabFb: {
          kind: "base",
          colorType: "spot",
          colorModel: "lab",
          lab: { l: 50, a: 40, b: 30 },
          cmyk: { c: 10, m: 120, y: 200, k: 0 },
          spotName: "SpotLabFb",
        },
        SpotK: makeSpot("SpotK"),
      };
      for (let i = 1; i <= 16; i += 1) {
        colors[`S${i}`] = {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 5, m: 10, y: 15, k: 0 },
          spotName: `S${i}`,
        };
      }
      colors.Big16 = {
        kind: "mixed-ink",
        components: Array.from({ length: 16 }, (_, idx) => ({
          name: `S${idx + 1}`,
          type: "spot" as const,
          tint: 10,
        })),
      };
      resolver.init(colors);

      // 1A-01: fallbackCmyk is preferred over sRGB->CMYK
      const fbSpec = resolver.getPrintColorSpec("SpotLabFb", {
        applyInkManagerOverrides: true,
        inkManager: { allSpotsToProcess: true },
      });
      expect(fbSpec.kind).toBe("process");
      if (fbSpec.kind === "process") {
        expect(fbSpec.cmyk.c).toBeCloseTo(10, 6);
        expect(fbSpec.cmyk.m).toBeCloseTo(120, 6);
        expect(fbSpec.cmyk.y).toBeCloseTo(200, 6);
        expect(fbSpec.cmyk.k).toBeCloseTo(0, 6);
      }

      // P2A-04: converting 2 spots inside a 16-spot DeviceN would produce >16 channels -> fold to process
      const folded = resolver.getPrintColorSpec("Big16", {
        applyInkManagerOverrides: true,
        inkManager: {
          inks: {
            S1: { convertToProcess: true },
            S2: { convertToProcess: true },
          },
        },
      });
      expect(folded.kind).toBe("process");

      // 1A-04: spot -> Black alias triggers automatic overprint for 100% text/line
      const blackAlias = resolver.getPrintColorSpec("SpotK", {
        applyInkManagerOverrides: true,
        isTextOrLine: true,
        tint: 100,
        inkManager: { inks: { SpotK: { aliasTo: "Black" } } },
      });
      expect(blackAlias.kind).toBe("process");
      if (blackAlias.kind === "process") {
        expect(blackAlias.overprint).toBe(true);
        expect(blackAlias.overprintMode).toBe(1);
      }

      // 1A-05: NFC key wins over NFD key regardless of insertion order
      const nfc = "\uD310\uD1A4";
      const nfd = nfc.normalize("NFD");
      colors[nfc] = makeSpot(nfc);
      resolver.init(colors);
      const nfcSpec = resolver.getPrintColorSpec(nfc, {
        applyInkManagerOverrides: true,
        inkManager: {
          inks: {
            [nfc]: { convertToProcess: true },
            [nfd]: { convertToProcess: false },
          },
        },
      });
      expect(nfcSpec.kind).toBe("process");
    });

    it("P56-M-D (P2A-05, P2A-07): replace degenerates >16ch mixed-ink & rename guards invalid linkedExternal spotName", () => {
      const colors: CMYKColorSet = {
        ...createDefaultSystemSwatches(),
        Proc4: {
          kind: "base",
          colorType: "process",
          colorModel: "cmyk",
          cmyk: { c: 50, m: 60, y: 70, k: 80 },
        },
      };
      for (let i = 1; i <= 16; i += 1) {
        colors[`S${i}`] = makeSpot(`S${i}`);
      }
      colors.BigMix = {
        kind: "mixed-ink",
        components: Array.from({ length: 16 }, (_, idx) => ({
          name: `S${idx + 1}`,
          type: "spot" as const,
          tint: 10,
        })),
      };
      const doc = makeMinimalDoc({
        colors,
        textStyle: { color: "BigMix" },
      });
      const replaced = replaceColorInDocumentData(doc, "S1", "Proc4");
      expect(replaced.colors?.BigMix).toBeUndefined();
      expect(replaced.textStyle?.color).toBe("Proc4");

      // P2A-07: linkedExternal with invalid key 'Brand/Red' -> 'BrandRedSafe' must NOT copy invalid spotName
      const extDoc = makeMinimalDoc({
        colors: {
          ...createDefaultSystemSwatches(),
          "Brand/Red": {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            cmyk: { c: 0, m: 255, y: 255, k: 0 },
            linkedExternal: true,
          },
        },
      });
      const renamedExt = renameColorInDocumentData(extDoc, "Brand/Red", "BrandRedSafe");
      const normExt = normalizeDocumentData(renamedExt);
      expect(normExt.colors?.BrandRedSafe).toBeDefined();
    });

    it("P56-M-E (P2A-03, 1B-01, P2A-02): NFD->NFC remaps references, process base demotion cleans tint, sync->normalize->drift=0", () => {
      const nfc = "\uD310\uD1A4";
      const nfd = nfc.normalize("NFD");
      const src = makeMinimalDoc({
        id: "src",
        colors: {
          ...createDefaultSystemSwatches(),
          [nfc]: makeSpot(nfc),
        },
        styles: [
          {
            type: "character",
            name: "BodyChar",
            textStyle: { color: nfc, colorTint: 150 },
          } as unknown as DocumentData["styles"] extends Array<infer U> ? U : never,
        ],
      });
      const tgt = makeMinimalDoc({
        id: "tgt",
        colors: {
          ...createDefaultSystemSwatches(),
          [nfd]: makeSpot(nfd),
          TintNfd: { kind: "tint", parentName: nfd, tint: 50 },
        },
        textStyle: { color: nfd },
        inkManager: { inks: { [nfd]: { solidity: 0.6 } } },
      });
      const { document: synced } = synchronizeBookDocument(src, tgt, { colors: true, characterStyles: true });
      expect(synced.colors?.[nfc]).toBeDefined();
      expect(synced.colors?.[nfd]).toBeUndefined();
      expect(synced.textStyle?.color).toBe(nfc);
      expect((synced.colors?.TintNfd as { parentName?: string } | undefined)?.parentName).toBe(nfc);
      expect(synced.inkManager?.inks?.[nfc]?.solidity).toBe(0.6);

      // P2A-02: sync -> normalize -> detectBookSyncDrift has 0 drift items
      const normalized = normalizeDocumentData(synced);
      const book = {
        id: "b-56",
        name: "B56",
        styleSourceDocumentId: "src",
        documents: [
          { id: "src", title: "src", sourceRef: "src.json" },
          { id: "tgt", title: "tgt", sourceRef: "tgt.json" },
        ],
      };
      const drift = detectBookSyncDrift(book, new Map([["src", src], ["tgt", normalized]]), {
        colors: true,
        characterStyles: true,
      });
      expect(drift.documents[0]?.items.length ?? 0).toBe(0);

      // 1B-01: process base demoted to [None] / non-base cleans dependent tint
      const srcDemote = makeMinimalDoc({
        id: "s-d",
        colors: {
          ...createDefaultSystemSwatches(),
          ProcA: { kind: "tint", parentName: "[Black]", tint: 30 },
        },
      });
      const tgtDemote = makeMinimalDoc({
        id: "t-d",
        colors: {
          ...createDefaultSystemSwatches(),
          ProcA: { kind: "base", colorType: "process", colorModel: "cmyk", cmyk: { c: 0, m: 100, y: 0, k: 0 } },
          TintProcA: { kind: "tint", parentName: "ProcA", tint: 50 },
        },
      });
      const { document: syncedDemote } = synchronizeBookDocument(srcDemote, tgtDemote, { colors: true });
      expect(syncedDemote.colors?.TintProcA).toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------
  // Patch 56.1 (WU-P56.1-06): Matrix F + Matrix B/C/D/E edge regressions
  // ---------------------------------------------------------------------------
  describe("Patch 56.1 — Matrix F & R56-01/02/04/1A-05/1A-11", () => {
    it("P56.1-M-B (R56-04, 1A-11): deep-clones non-enum swatches and keeps positive-tint metadata over 0%-leading alias", () => {
      const nonEnumSpot: Record<string, unknown> = {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "NonEnumSpot",
      };
      Object.defineProperty(nonEnumSpot, "hiddenTag", { value: 1, enumerable: false });
      const resolver = new ColorResolver();
      resolver.init({
        ...createDefaultSystemSwatches(),
        NonEnumSpot: nonEnumSpot as ColorSwatchEntry,
        AliasLead0: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
          spotName: "SharedMeta",
          solidity: 0.1,
        },
        AliasReal50: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 255, m: 0, y: 0, k: 0 },
          spotName: "SharedMeta",
          solidity: 0.85,
        },
        Mix050: {
          kind: "mixed-ink",
          components: [
            { name: "AliasLead0", type: "spot", tint: 0 },
            { name: "AliasReal50", type: "spot", tint: 50 },
          ],
        },
      });
      // Mutate nested cmyk object on original non-enumerable swatch
      (nonEnumSpot.cmyk as { m: number }).m = 0;
      expect(resolver.get("NonEnumSpot").m).toBe(255);
      expect(resolver.getCSSColor("NonEnumSpot")).toBe("#FF00FF");

      // 1A-11: 0% leading metadata replaced by 50% positive metadata
      const merged = resolver.getPrintColorSpec("Mix050");
      expect(merged.kind).toBe("devicen");
      if (merged.kind === "devicen") {
        expect(merged.colorants[0]).toMatchObject({ name: "SharedMeta", tint: 50, solidity: 0.85 });
      }
    });

    it("P56.1-M-C (1A-05): NFC inkManager key wins in both [nfc, nfd] and [nfd, nfc] insertion orders", () => {
      const nfc = "\uD310\uD1A4";
      const nfd = nfc.normalize("NFD");
      const resolver = new ColorResolver();
      resolver.init({ ...createDefaultSystemSwatches(), [nfc]: makeSpot(nfc) });

      const spec1 = resolver.getPrintColorSpec(nfc, {
        applyInkManagerOverrides: true,
        inkManager: { inks: { [nfc]: { convertToProcess: true }, [nfd]: { convertToProcess: false } } },
      });
      const spec2 = resolver.getPrintColorSpec(nfc, {
        applyInkManagerOverrides: true,
        inkManager: { inks: { [nfd]: { convertToProcess: false }, [nfc]: { convertToProcess: true } } },
      });
      expect(spec1.kind).toBe("process");
      expect(spec2.kind).toBe("process");
    });

    it("P56.1-M-D (R56-01, P2A-07): rejects linkedExternal invalid-key rename colliding with another swatch spotName", () => {
      const collidingDoc = makeMinimalDoc({
        colors: {
          ...createDefaultSystemSwatches(),
          "Brand/Red": {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            cmyk: { c: 0, m: 255, y: 255, k: 0 },
            linkedExternal: true,
          },
          Other: {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            cmyk: { c: 255, m: 0, y: 0, k: 0 },
            spotName: "BrandRedSafe",
          },
        },
      });
      expect(() => renameColorInDocumentData(collidingDoc, "Brand/Red", "BrandRedSafe")).toThrow(
        /colliding spot plate/,
      );

      // Valid linkedExternal spotName preservation still works
      const validExt = makeMinimalDoc({
        colors: {
          ...createDefaultSystemSwatches(),
          "PANTONE 185 C": {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            cmyk: { c: 0, m: 255, y: 255, k: 0 },
            linkedExternal: true,
          },
        },
      });
      const renamedValid = renameColorInDocumentData(validExt, "PANTONE 185 C", "BrandAlias");
      const entry = renamedValid.colors?.BrandAlias as { spotName?: string } | undefined;
      expect(entry?.spotName).toBe("PANTONE 185 C");
    });

    it("P56.1-M-E (R56-02): detectBookSyncDrift and synchronizeBookDocument are symmetric under NFD->NFC remap without mutating target", () => {
      const nfc = "\uAC00";
      const nfd = nfc.normalize("NFD");
      const src = makeMinimalDoc({
        id: "s-nfc",
        colors: { ...createDefaultSystemSwatches(), [nfc]: makeSpot(nfc) },
        inkManager: { inks: { [nfc]: { convertToProcess: true } } },
        mixedInkGroups: [
          { id: "g1", name: "G1", inks: [{ name: nfc, type: "spot", initialPct: 10, repeat: 1, incrementPct: 10 }] },
        ],
      });
      const tgt = makeMinimalDoc({
        id: "t-nfd",
        colors: { ...createDefaultSystemSwatches(), [nfd]: makeSpot(nfd) },
        inkManager: { inks: { [nfd]: { convertToProcess: true } } },
        mixedInkGroups: [
          { id: "g1", name: "G1", inks: [{ name: nfd, type: "spot", initialPct: 10, repeat: 1, incrementPct: 10 }] },
        ],
      });
      const tgtSnap = JSON.stringify(tgt);
      const book = {
        id: "b-r5602",
        name: "B",
        styleSourceDocumentId: "s-nfc",
        documents: [
          { id: "s-nfc", title: "s", sourceRef: "s.json" },
          { id: "t-nfd", title: "t", sourceRef: "t.json" },
        ],
      };
      const drift = detectBookSyncDrift(book, new Map([["s-nfc", src], ["t-nfd", tgt]]), { colors: true });
      const inkDrift = drift.documents[0]?.items.filter((i) => i.key === "inkManager") ?? [];
      expect(inkDrift.length).toBe(0);
      // target must not be mutated by detectBookSyncDrift
      expect(JSON.stringify(tgt)).toBe(tgtSnap);

      const { document: synced, report } = synchronizeBookDocument(src, tgt, { colors: true });
      expect(report.unchanged).toContain("color:inkManager");
      expect(synced.mixedInkGroups?.[0]?.inks?.[0]?.name).toBe(nfc);
    });

    it("P56.2-M-E (R56.1-01): remapInkManagerByNfcMap strips __proto__ without polluting prototype or dropping target inks", () => {
      const nfc = "\uAC00";
      const nfd = nfc.normalize("NFD");
      const src = makeMinimalDoc({
        id: "src-proto",
        colors: { ...createDefaultSystemSwatches(), [nfc]: makeSpot(nfc) },
        inkManager: { inks: { [nfc]: { convertToProcess: true } } },
      });
      const poisonedInks = JSON.parse(
        `{"${nfd}":{"convertToProcess":true},"TargetOnly":{"solidity":0.7},"__proto__":{"convertToProcess":true}}`,
      );
      const tgt = makeMinimalDoc({
        id: "tgt-proto",
        colors: {
          ...createDefaultSystemSwatches(),
          [nfd]: makeSpot(nfd),
          TargetOnly: makeSpot("TargetOnly"),
        },
        inkManager: { inks: poisonedInks },
      });

      const { document: synced } = synchronizeBookDocument(src, tgt, { colors: true });
      expect(synced.inkManager?.inks?.[nfc]?.convertToProcess).toBe(true);
      expect(synced.inkManager?.inks?.TargetOnly?.solidity).toBe(0.7);
      expect(Object.prototype.hasOwnProperty.call(synced.inkManager?.inks ?? {}, "__proto__")).toBe(false);

      const srcNoInk = makeMinimalDoc({
        id: "src-no-ink",
        colors: { ...createDefaultSystemSwatches(), [nfc]: makeSpot(nfc) },
      });
      const { document: syncedNoInk } = synchronizeBookDocument(srcNoInk, tgt, { colors: true });
      const proto = Object.getPrototypeOf(syncedNoInk.inkManager?.inks ?? {});
      expect(proto === null || proto === Object.prototype).toBe(true);
      expect(syncedNoInk.inkManager?.inks?.TargetOnly?.solidity).toBe(0.7);
    });

    it("P56.1-M-F (1B-04, P2B-03, 1B-03): TableCellEngine 7 props, FrameEngine/TableEngine 0-width guards, TextFrameEngine _prefixCache gate", () => {
      // 1B-04: TableCellEngine 7 spot/diagonal getters & setters
      const cell = new TableCellEngine();
      cell._markClean();
      expect(cell.dirty).toBe(false);
      cell.cellBackgroundTint = 120;
      // WU-P59-09A (T2-05): normalizeOptionalTint omits default >= 100 as undefined
      expect(cell.cellBackgroundTint).toBeUndefined();
      cell.cellBackgroundTint = -10;
      expect(cell.cellBackgroundTint).toBe(0);
      expect(cell.dirty).toBe(true);
      cell.cellBackgroundOverprint = true;
      expect(cell.cellBackgroundOverprint).toBe(true);
      const dirs: Array<"tl-br" | "tr-bl"> = ["tl-br"];
      cell.cellDiagonals = dirs;
      dirs.push("tr-bl");
      expect(cell.cellDiagonals).toEqual(["tl-br"]);
      cell.cellDiagonalColor = "SpotA";
      expect(cell.cellDiagonalColor).toBe("SpotA");
      cell.cellDiagonalTint = 150;
      expect(cell.cellDiagonalTint).toBeUndefined();
      cell.cellDiagonalOverprint = true;
      expect(cell.cellDiagonalOverprint).toBe(true);
      cell.cellDiagonalWidth = 0.5;
      expect(cell.cellDiagonalWidth).toBe(0.5);

      // P1B-01 (supersedes P2B-03): FrameEngine borderStyle='none' suppresses both
      // borderColorSpec and legacy color (hasVisibleBorder === false gates both).
      const colorEng = ColorRegistryEngineImpl.create();
      colorEng.init({ ...createDefaultSystemSwatches(), SpotA: makeSpot("SpotA") });
      const fontEng = FontLoaderEngineImpl.create();
      const pageData = {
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
            id: "f-p561",
            type: "frame",
            position: "absolute",
            left: 0,
            top: 0,
            width: 20,
            height: 10,
            borderColor: "SpotA",
            borderOverprint: true,
            borderStyle: "none",
            borderTopWidth: 1,
          },
          {
            id: "t-p561",
            type: "table",
            left: 0,
            top: 20,
            width: 20,
            height: 10,
            colWidths: [20],
            rowHeights: [10],
            children: [
              {
                type: "tr",
                children: [
                  {
                    type: "td",
                    diagonals: ["tl-br"],
                    diagonalColor: "SpotA",
                    diagonalWidth: 0,
                    children: [],
                  },
                ],
              },
            ],
          },
        ],
      };
      const docData = {
        id: "d-p561",
        width: 100,
        height: 100,
        colors: { ...createDefaultSystemSwatches(), SpotA: makeSpot("SpotA") },
        pages: [pageData],
      };
      const docEng = DocumentEngine.create(docData as never, fontEng, colorEng);
      const pe = PageEngine.create(pageData as never, fontEng, colorEng, 96 / 25.4);
      pe.layout(pageData.children as never);
      docEng.adoptPageEngines([pe]);
      docEng.layout();
      const post = pe.printPostData;
      const framePost = post.find((item) => item.data.id === "f-p561");
      expect(framePost).toBeDefined();
      expect(framePost?.colorSpec).toBeUndefined();
      expect(framePost?.color).toBeUndefined();

      // P2B-03: TableEngine diagonalWidth: 0 omits diagonal print entry
      const tblPost = post.find((item) => item.diagonals !== undefined);
      expect(tblPost?.diagonals?.length ?? 0).toBe(0);

      // 1B-03: TextFrameEngine _prefixCache stores style/paragraph refs for invalidation
      const tfEngine = TextFrameEngine.create({
        id: "tf-p561",
        type: "text-frame",
        content: "hello",
        column: [20],
        gap: [],
        textStyle: { fontSize: 4 },
        paragraphStyle: {},
      } as never);
      const internal = tfEngine as unknown as {
        _prefixCache: {
          effTextStyleRef?: unknown;
          effParagraphStyleRef?: unknown;
          stylesRef?: unknown;
          paragraphsRef?: unknown;
        } | null;
      };
      expect(internal._prefixCache).toBeNull();
    });
  });

  describe("Patch 57 — Public Contract Matrix (P57-M-A..G, P57-M-J)", () => {
    it("P57-M-A (P1A-01): spot -> Black alias triggers auto-overprint only at exact 100% and preserves fractional k", () => {
      const resolver = new ColorResolver();
      resolver.init({ ...createDefaultSystemSwatches(), SpotA: makeSpot("SpotA") });
      const inkManager = { inks: { SpotA: { aliasTo: "Black" } } };

      const near100 = resolver.getPrintColorSpec("SpotA", {
        applyInkManagerOverrides: true,
        isTextOrLine: true,
        tint: 99.85,
        inkManager,
      });
      expect(near100.kind).toBe("process");
      if (near100.kind === "process") {
        expect(near100.cmyk.k).toBeCloseTo((99.85 / 100) * 255, 6);
        expect(near100.overprint).toBeUndefined();
      }

      const exact100 = resolver.getPrintColorSpec("SpotA", {
        applyInkManagerOverrides: true,
        isTextOrLine: true,
        tint: 100,
        inkManager,
      });
      expect(exact100).toMatchObject({ kind: "process", overprint: true, overprintMode: 1 });

      const explicitKo = resolver.getPrintColorSpec("SpotA", {
        applyInkManagerOverrides: true,
        isTextOrLine: true,
        tint: 100,
        overprint: false,
        inkManager,
      });
      expect(explicitKo).toMatchObject({ kind: "process", overprint: false });
      expect("overprintMode" in explicitKo ? explicitKo.overprintMode : undefined).toBeUndefined();
    });

    it("P57-M-B (P2A-07): mixed-ink folded to 100% Black triggers auto-overprint; 99.9% does not", () => {
      const resolver = new ColorResolver();
      resolver.init({
        ...createDefaultSystemSwatches(),
        SpotA: makeSpot("SpotA"),
        MixA: { kind: "mixed-ink", components: [{ name: "SpotA", type: "spot", tint: 100 }] },
      });
      const inkManager = { inks: { SpotA: { aliasTo: "Black" } } };

      const exact100 = resolver.getPrintColorSpec("MixA", {
        applyInkManagerOverrides: true,
        isTextOrLine: true,
        tint: 100,
        inkManager,
      });
      expect(exact100).toMatchObject({ kind: "process", overprint: true, overprintMode: 1 });

      const near100 = resolver.getPrintColorSpec("MixA", {
        applyInkManagerOverrides: true,
        isTextOrLine: true,
        tint: 99.9,
        inkManager,
      });
      expect(near100.kind).toBe("process");
      if (near100.kind === "process") {
        expect(near100.overprint).toBeUndefined();
      }

      const explicitKo = resolver.getPrintColorSpec("MixA", {
        applyInkManagerOverrides: true,
        isTextOrLine: true,
        tint: 100,
        overprint: false,
        inkManager,
      });
      expect(explicitKo).toMatchObject({ kind: "process", overprint: false });
    });

    it("P57-M-C (P1A-02): mixed-ink duplicate spotName replaces 0% leading base with positive-tint base", () => {
      const resolver = new ColorResolver();
      resolver.init({
        ...createDefaultSystemSwatches(),
        KeyRed: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 255, y: 255, k: 0 },
          spotName: "SharedSpot",
        },
        KeyBlue: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 255, m: 0, y: 0, k: 0 },
          spotName: "SharedSpot",
        },
        MixZeroFirst: {
          kind: "mixed-ink",
          components: [
            { name: "KeyRed", type: "spot", tint: 0 },
            { name: "KeyBlue", type: "spot", tint: 50 },
          ],
        },
      });
      const printSpec = resolver.getPrintColorSpec("MixZeroFirst");
      expect(printSpec.kind).toBe("devicen");
      const cssBlue = resolver.getCSSColor("KeyBlue", 50);
      expect(resolver.getCSSColor("MixZeroFirst")).toBe(cssBlue);
      expect(resolver.get("MixZeroFirst").c).toBeGreaterThan(0);
      expect(resolver.get("MixZeroFirst").m).toBe(0);
    });

    it("P57-M-D (P1A-03, P2A-08): rawEntry clones non-system swatches and padded keys fail spot matching", () => {
      const resolver = new ColorResolver();
      resolver.init({
        ...createDefaultSystemSwatches(),
        SpotA: makeSpot("SpotA"),
        "  SpotA  ": makeSpot("SpotA"),
      });
      const raw = resolver.rawEntry("SpotA");
      expect(raw).toBeDefined();
      if (raw && "cmyk" in raw && raw.cmyk) {
        raw.cmyk.c = 999;
      }
      const rawAgain = resolver.rawEntry("SpotA");
      if (rawAgain && "cmyk" in rawAgain && rawAgain.cmyk) {
        expect(rawAgain.cmyk.c).toBe(0);
      }
      expect(resolver.isSpot("  SpotA  ")).toBe(false);
      expect(resolver.getPrintColorSpec("  SpotA  ").kind).toBe("process");
    });

    it("P57-M-E (P1B-02, P2A-03, P2A-04): book-sync handles 17ch demotion, NFC case collision, NFD value update, and newly added process aliasTo", () => {
      // 1) 14-channel mixed-ink + 1 spot demoted to 4ch CMYK -> 17ch deleted
      const extraSpots: CMYKColorSet = {};
      const comps: Array<{ name: string; type: "spot"; tint: number }> = [];
      for (let i = 1; i <= 14; i += 1) {
        const key = `S${i}`;
        extraSpots[key] = makeSpot(key);
        comps.push({ name: key, type: "spot", tint: 10 });
      }
      const srcDemote = makeMinimalDoc({
        id: "src",
        colors: {
          ...createDefaultSystemSwatches(),
          ...extraSpots,
          S1: { kind: "base", colorType: "process", colorModel: "cmyk", cmyk: { c: 100, m: 100, y: 100, k: 100 } },
        },
      });
      const tgtDemote = makeMinimalDoc({
        id: "tgt",
        colors: {
          ...createDefaultSystemSwatches(),
          ...extraSpots,
          Mix14: { kind: "mixed-ink", components: comps },
        },
      });
      const { document: syncedDemote } = synchronizeBookDocument(srcDemote, tgtDemote, { colors: true });
      expect(syncedDemote.colors?.Mix14).toBeUndefined();

      // 2) Both NFC case-only collision -> source wins + remap + 0 drift
      const srcCase = makeMinimalDoc({
        id: "src",
        colors: { ...createDefaultSystemSwatches(), "PANTONE 485 C": makeSpot("PANTONE 485 C") },
      });
      const tgtCase = makeMinimalDoc({
        id: "tgt",
        colors: { ...createDefaultSystemSwatches(), "pantone 485 c": makeSpot("pantone 485 c") },
        textStyle: { fontFamily: "Noto Sans KR", fontSize: 10, color: "pantone 485 c" },
      });
      const { document: syncedCase } = synchronizeBookDocument(srcCase, tgtCase, { colors: true });
      expect(syncedCase.colors?.["PANTONE 485 C"]).toBeDefined();
      expect(syncedCase.colors?.["pantone 485 c"]).toBeUndefined();
      expect(syncedCase.textStyle?.color).toBe("PANTONE 485 C");
      const caseDrift = detectBookSyncDrift(
        { id: "b", name: "b", styleSourceDocumentId: "src", documents: [{ id: "src", name: "s", path: "s" }, { id: "tgt", name: "t", path: "t" }] } as never,
        new Map([["src", srcCase], ["tgt", syncedCase]]),
        { colors: true },
      );
      expect(caseDrift.driftedDocumentIds).toEqual([]);

      // 3) NFD source + NFC target value change -> keeps NFC key, updates value, 0 drift
      const nfcName = "Caf\u00e9";
      const nfdName = "Cafe\u0301";
      const srcNfd = makeMinimalDoc({
        id: "src",
        colors: {
          ...createDefaultSystemSwatches(),
          [nfdName]: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 10, m: 20, y: 30, k: 0 }, spotName: nfdName },
        },
      });
      const tgtNfc = makeMinimalDoc({
        id: "tgt",
        colors: {
          ...createDefaultSystemSwatches(),
          [nfcName]: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 99, m: 0, y: 0, k: 0 }, spotName: nfcName },
        },
      });
      const { document: syncedNfc } = synchronizeBookDocument(srcNfd, tgtNfc, { colors: true });
      expect(syncedNfc.colors?.[nfcName]).toMatchObject({ cmyk: { c: 10, m: 20, y: 30, k: 0 } });
      expect(syncedNfc.colors?.[nfdName]).toBeUndefined();

      // 4) source.inkManager undefined + newly added process swatch conflicting with target aliasTo
      const srcProc = makeMinimalDoc({
        id: "src",
        colors: {
          ...createDefaultSystemSwatches(),
          BrandProc: { kind: "base", colorType: "process", colorModel: "cmyk", cmyk: { c: 100, m: 0, y: 0, k: 0 } },
        },
      });
      const tgtAlias = makeMinimalDoc({
        id: "tgt",
        colors: { ...createDefaultSystemSwatches(), SpotA: makeSpot("SpotA") },
        inkManager: { inks: { SpotA: { aliasTo: "BrandProc" } } },
      });
      const { document: syncedAlias } = synchronizeBookDocument(srcProc, tgtAlias, { colors: true });
      expect(syncedAlias.inkManager).toBeUndefined();
      const aliasDrift = detectBookSyncDrift(
        { id: "b", name: "b", styleSourceDocumentId: "src", documents: [{ id: "src", name: "s", path: "s" }, { id: "tgt", name: "t", path: "t" }] } as never,
        new Map([["src", srcProc], ["tgt", syncedAlias]]),
        { colors: true },
      );
      expect(aliasDrift.driftedDocumentIds).toEqual([]);
    });

    it("P57-M-F (P1B-01): mergeColorsInDocumentData only preserves linkedExternal spotName when valid", () => {
      const doc = makeMinimalDoc({
        colors: {
          ...createDefaultSystemSwatches(),
          "Brand/Red": {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            cmyk: { c: 0, m: 255, y: 255, k: 0 },
            linkedExternal: true,
          },
          "PANTONE 185 C": {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            cmyk: { c: 0, m: 255, y: 255, k: 0 },
            linkedExternal: true,
          },
        },
      });
      const mergedInvalid = mergeColorsInDocumentData(doc, ["Brand/Red"], "MergedBad");
      const entryBad = mergedInvalid.colors?.MergedBad;
      expect(entryBad && "spotName" in entryBad ? entryBad.spotName : undefined).toBeUndefined();

      const mergedValid = mergeColorsInDocumentData(doc, ["PANTONE 185 C"], "MergedGood");
      const entryGood = mergedValid.colors?.MergedGood;
      expect(entryGood && "spotName" in entryGood ? entryGood.spotName : undefined).toBe("PANTONE 185 C");
    });

    it("P57-M-G (P2A-02, P2A-05, P2A-06): normalizeDocumentData drops invalid omitted-spotName keys, dedupes inkManager NFC-first, and remaps deduped spot refs", () => {
      const nfcKey = "Caf\u00e9";
      const nfdKey = "Cafe\u0301";
      const doc = makeMinimalDoc({
        colors: {
          ...createDefaultSystemSwatches(),
          All: makeSpot(),
          Cyan: makeSpot(),
          "Spot/Slash": makeSpot(),
          "Spot#Hash": makeSpot(),
          "Brand/Red": makeSpot("PANTONE 485 C"),
          SpotA: makeSpot("SpotA"),
          spota: makeSpot("spota"),
          TintOfLower: { kind: "tint", parentName: "spota", tint: 40 },
        },
        textStyle: { fontFamily: "Noto Sans KR", fontSize: 10, color: "spota" },
        inkManager: {
          inks: {
            [nfdKey]: { solidity: 0.4 },
            [nfcKey]: { solidity: 0.8 },
          },
        },
      });
      const norm = normalizeDocumentData(doc);
      expect(norm.colors?.All).toBeUndefined();
      expect(norm.colors?.Cyan).toBeUndefined();
      expect(norm.colors?.["Spot/Slash"]).toBeUndefined();
      expect(norm.colors?.["Spot#Hash"]).toBeUndefined();
      expect(norm.colors?.["Brand/Red"]).toBeDefined();
      expect(norm.colors?.SpotA).toBeDefined();
      expect(norm.colors?.spota).toBeUndefined();
      expect(norm.colors?.TintOfLower).toMatchObject({ parentName: "SpotA", tint: 40 });
      expect(norm.textStyle?.color).toBe("SpotA");
      expect(Object.keys(norm.inkManager?.inks ?? {})).toEqual([nfcKey]);
      expect(norm.inkManager?.inks?.[nfcKey]).toEqual({ solidity: 0.8 });

      // Legacy CMYK byte-identity check
      const legacy = {
        id: "leg",
        name: "leg",
        pageWidth: 210,
        pageHeight: 297,
        textStyle: { fontFamily: "Noto Sans KR", fontSize: 10 },
        pages: [],
        colors: { BodyRed: { c: 0, m: 255, y: 255, k: 0 } },
        pageStart: "right",
        spreadPages: 1,
      } as unknown as DocumentData;
      const before = JSON.stringify(legacy);
      const after = JSON.stringify(normalizeDocumentData(legacy));
      expect(after).toBe(before);
    });

    it("P57-M-J (P2B-04): TextFrameEngine.getEffectiveStyleAt restores DEFAULT_TEXT_STYLE.colorTint=100 after inline color override", () => {
      const tf = TextFrameEngine.create({
        id: "tf-p57j",
        type: "text-frame",
        content: ["a", { content: "b", textStyle: { color: "SpotB" } }],
        column: [40],
        gap: [],
        textStyle: { fontSize: 4, color: "", colorTint: 100 },
        paragraphStyle: {},
      } as never);
      expect(tf.getEffectiveStyleAt(1).colorTint).toBe(100);
      expect(tf.getCommonStyleInRange(0, 2).colorTint).toBe(100);
    });
  });

  describe("Patch 57.1 — Public Contract Matrix (P57.1-M-B, P57.1-M-C)", () => {
    it("P57.1-M-B (R57-02): case-only NFC collision reports updated (not added) in both drift and sync", () => {
      const makeCasePair = (srcM: number, tgtM: number) => ({
        src: makeMinimalDoc({
          id: "src",
          colors: {
            ...createDefaultSystemSwatches(),
            "PANTONE 485 C": {
              kind: "base",
              colorType: "spot",
              colorModel: "cmyk",
              cmyk: { c: 0, m: srcM, y: 200, k: 0 },
              spotName: "PANTONE 485 C",
            },
          },
        }),
        tgt: makeMinimalDoc({
          id: "tgt",
          colors: {
            ...createDefaultSystemSwatches(),
            "pantone 485 c": {
              kind: "base",
              colorType: "spot",
              colorModel: "cmyk",
              cmyk: { c: 0, m: tgtM, y: 200, k: 0 },
              spotName: "pantone 485 c",
            },
          },
          textStyle: { fontFamily: "Noto Sans KR", fontSize: 10, color: "pantone 485 c" },
        }),
      });

      const book = {
        id: "b-571",
        name: "b-571",
        styleSourceDocumentId: "src",
        documents: [{ id: "src", name: "s", path: "s" }, { id: "tgt", name: "t", path: "t" }],
      } as never;

      for (const [srcM, tgtM] of [[255, 255], [100, 255]] as const) {
        const { src, tgt } = makeCasePair(srcM, tgtM);
        const beforeDrift = detectBookSyncDrift(book, new Map([["src", src], ["tgt", tgt]]), { colors: true });
        expect(beforeDrift.documents[0]?.counts.updated).toBeGreaterThanOrEqual(1);
        expect(beforeDrift.documents[0]?.counts.added).toBe(0);

        const { document: synced, report } = synchronizeBookDocument(src, tgt, { colors: true });
        expect(report.counts.updated).toBeGreaterThanOrEqual(1);
        expect(report.counts.added).toBe(0);
        expect(synced.colors?.["PANTONE 485 C"]).toBeDefined();
        expect(synced.colors?.["pantone 485 c"]).toBeUndefined();
        expect(synced.textStyle?.color).toBe("PANTONE 485 C");

        const afterDrift = detectBookSyncDrift(book, new Map([["src", src], ["tgt", synced]]), { colors: true });
        expect(afterDrift.driftedDocumentIds).toEqual([]);
      }
    });

    it("P57.1-M-C (R57-03): NFD source -> preserved NFC target normalizes spotName to NFC and avoids spurious drift", () => {
      const nfcName = "caf\u00e9";
      const nfdName = "cafe\u0301";
      const book = {
        id: "b-571c",
        name: "b-571c",
        styleSourceDocumentId: "src",
        documents: [{ id: "src", name: "s", path: "s" }, { id: "tgt", name: "t", path: "t" }],
      } as never;

      // Same CMYK: unchanged, 0 drift, NFC spotName preserved
      const srcSame = makeMinimalDoc({
        id: "src",
        colors: {
          ...createDefaultSystemSwatches(),
          [nfdName]: {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            cmyk: { c: 10, m: 20, y: 30, k: 0 },
            spotName: nfdName,
          },
        },
      });
      const tgtSame = makeMinimalDoc({
        id: "tgt",
        colors: {
          ...createDefaultSystemSwatches(),
          [nfcName]: {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            cmyk: { c: 10, m: 20, y: 30, k: 0 },
            spotName: nfcName,
          },
        },
      });
      const { document: syncedSame, report: reportSame } = synchronizeBookDocument(srcSame, tgtSame, { colors: true });
      expect(reportSame.counts.updated).toBe(0);
      expect(syncedSame.colors?.[nfcName]).toMatchObject({ spotName: nfcName });
      expect(detectBookSyncDrift(book, new Map([["src", srcSame], ["tgt", syncedSame]]), { colors: true }).driftedDocumentIds).toEqual([]);

      // Different CMYK: 1 updated, NFC spotName + new CMYK, 0 drift after
      const srcDiff = makeMinimalDoc({
        id: "src",
        colors: {
          ...createDefaultSystemSwatches(),
          [nfdName]: {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            cmyk: { c: 55, m: 66, y: 77, k: 0 },
            spotName: nfdName,
          },
        },
      });
      const { document: syncedDiff, report: reportDiff } = synchronizeBookDocument(srcDiff, tgtSame, { colors: true });
      expect(reportDiff.counts.updated).toBe(1);
      expect(syncedDiff.colors?.[nfcName]).toMatchObject({
        cmyk: { c: 55, m: 66, y: 77, k: 0 },
        spotName: nfcName,
      });
      expect(syncedDiff.colors?.[nfdName]).toBeUndefined();
      expect(detectBookSyncDrift(book, new Map([["src", srcDiff], ["tgt", syncedDiff]]), { colors: true }).driftedDocumentIds).toEqual([]);
    });
  });

  describe("Patch 58 — Public Contract Matrix (P58-M-A..F)", () => {
    it("P58-M-A (B-02, B-01): normalizeDocumentData preserves frozen input purity and remaps masters + keeps master.paragraphStyle", () => {
      const nfcKey = "Caf\u00e9";
      const nfdKey = "Cafe\u0301";
      const deepFreeze = <T>(obj: T): T => {
        if (obj && typeof obj === "object") {
          Object.freeze(obj);
          for (const val of Object.values(obj as Record<string, unknown>)) {
            deepFreeze(val);
          }
        }
        return obj;
      };
      const raw = deepFreeze(
        makeMinimalDoc({
          colors: {
            ...createDefaultSystemSwatches(),
            [nfcKey]: makeSpot(nfcKey),
            [nfdKey]: makeSpot(nfdKey),
          },
          textStyle: { fontFamily: "Noto Sans KR", fontSize: 10, color: nfdKey },
          masters: [
            {
              id: "m1",
              prefix: "A",
              name: "Master A",
              textStyle: { fontSize: 10, color: nfdKey },
              paragraphStyle: { listStyle: { markerStyle: { color: nfdKey } } } as never,
              pages: [
                {
                  id: "mp1",
                  width: 210,
                  height: 297,
                  columns: 1,
                  gap: 5,
                  textStyle: { color: nfdKey },
                  children: [],
                },
              ],
            } as never,
          ],
        }),
      );
      const norm = normalizeDocumentData(raw);
      expect(raw.textStyle?.color).toBe(nfdKey);
      expect(norm.textStyle?.color).toBe(nfcKey);
      expect(norm.colors?.[nfdKey]).toBeUndefined();
      expect(norm.colors?.[nfcKey]).toBeDefined();
      const master = norm.masters?.[0] as {
        textStyle?: { color?: string };
        paragraphStyle?: { listStyle?: { markerStyle?: { color?: string } } };
        pages?: Array<{ textStyle?: { color?: string } }>;
      } | undefined;
      expect(master?.textStyle?.color).toBe(nfcKey);
      expect(master?.paragraphStyle?.listStyle?.markerStyle?.color).toBe(nfcKey);
      expect(master?.pages?.[0]?.textStyle?.color).toBe(nfcKey);
    });

    it("P58-M-B (B-03, B-04): preserves master.textStyle colorTint=100 and visits legacy doc.children", () => {
      const doc = makeMinimalDoc({
        textStyle: { fontFamily: "Noto Sans KR", fontSize: 10, color: "SpotA", colorTint: 100 },
        masters: [
          {
            id: "m1",
            prefix: "A",
            name: "Master A",
            textStyle: { color: "SpotA", colorTint: 100 },
            pages: [{ id: "mp1", width: 210, height: 297, columns: 1, gap: 5, textStyle: {}, paragraphStyle: {}, children: [] }],
          },
        ],
      });
      const norm = normalizeDocumentData(doc);
      expect(norm.textStyle?.colorTint).toBeUndefined();
      expect(norm.masters?.[0]?.textStyle?.colorTint).toBe(100);

      // Legacy document with children instead of pages
      const legacyDoc = {
        id: "leg-children",
        name: "legacy",
        pageWidth: 210,
        pageHeight: 297,
        textStyle: { fontFamily: "Noto Sans KR", fontSize: 10 },
        colors: { ...createDefaultSystemSwatches(), SpotA: makeSpot("SpotA"), SpotB: makeSpot("SpotB") },
        children: [
          {
            id: "f1",
            type: "frame",
            backgroundColor: "SpotA",
            children: [],
          },
        ],
      } as unknown as DocumentData;
      expect(countSwatchReferences(legacyDoc, "SpotA")).toBe(1);
      expect(findUnusedSwatches(legacyDoc)).not.toContain("SpotA");
      const renamed = renameColorInDocumentData(legacyDoc, "SpotA", "SpotC");
      expect((renamed as unknown as { children: Array<{ backgroundColor?: string }> }).children[0]?.backgroundColor).toBe("SpotC");
      const replaced = replaceColorInDocumentData(legacyDoc, "SpotA", "SpotB");
      expect((replaced as unknown as { children: Array<{ backgroundColor?: string }> }).children[0]?.backgroundColor).toBe("SpotB");
    });

    it("P58-M-C (A-01): padded system swatch names match across ColorResolver and css-color.ts while padded custom swatches stay unregistered", () => {
      const resolver = new ColorResolver();
      const set = { ...createDefaultSystemSwatches(), SpotA: makeSpot("SpotA") };
      resolver.init(set);
      ColorRegistry.getInstance().init(set);

      for (const [padded, canonical] of [
        [" [None] ", SYSTEM_SWATCH_NONE],
        [" [Paper] ", SYSTEM_SWATCH_PAPER],
        [" [Black] ", SYSTEM_SWATCH_BLACK],
        [" [Registration] ", SYSTEM_SWATCH_REGISTRATION],
      ] as const) {
        expect(resolver.get(padded)).toEqual(resolver.get(canonical));
        expect(resolver.getCSSColor(padded)).toBe(resolver.getCSSColor(canonical));
        expect(resolver.getPrintColorSpec(padded)).toEqual(resolver.getPrintColorSpec(canonical));
        expect(resolver.isSpot(padded)).toBe(false);
        expect(resolver.has(padded)).toBe(true);
        expect(resolver.getSwatch(padded)).toEqual(resolver.getSwatch(canonical));
        expect(resolver.rawEntry(padded)).toEqual(resolver.rawEntry(canonical));
        expect(resolveCssColorName(padded)).toBe(resolver.getCSSColor(canonical));
        expect(resolveOptionalCssColor(padded)).toBe(resolver.getCSSColor(canonical));
        expect(resolveTextFillCssColor(padded)).toBe(resolver.getCSSColor(canonical));
      }

      expect(resolver.has(" SpotA ")).toBe(false);
      expect(resolver.isSpot(" SpotA ")).toBe(false);
      expect(resolver.getPrintColorSpec(" SpotA ").kind).toBe("process");
      expect(resolveOptionalCssColor(" SpotA ")).toBe("#000000");
    });

    it("P58-M-D (A-05): suppresses vanishing white overprint on CMYK(0,0,0,0) and tint=0 across Print and DOM guards", () => {
      const whiteProcess: ColorSwatchEntry = {
        kind: "base",
        colorType: "process",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 0, k: 0 },
      };
      const set = {
        ...createDefaultSystemSwatches(),
        WhiteProc: whiteProcess,
        CyanProc: makeProcess(255, 0, 0, 0),
      };
      const resolver = new ColorResolver();
      resolver.init(set);
      ColorRegistry.getInstance().init(set);

      const whiteOp = resolver.getPrintColorSpec("WhiteProc", { overprint: true });
      expect(whiteOp).toEqual({ kind: "process", cmyk: { c: 0, m: 0, y: 0, k: 0 } });
      const whiteKo = resolver.getPrintColorSpec("WhiteProc", { overprint: false });
      expect(whiteKo).toEqual({ kind: "process", cmyk: { c: 0, m: 0, y: 0, k: 0 }, overprint: false });

      const cyanTint0 = resolver.getPrintColorSpec("CyanProc", { tint: 0, overprint: true });
      expect(cyanTint0).toEqual({ kind: "process", cmyk: { c: 0, m: 0, y: 0, k: 0 } });

      const black100 = resolver.getPrintColorSpec(SYSTEM_SWATCH_BLACK, { isTextOrLine: true });
      expect(black100).toMatchObject({ kind: "process", overprint: true, overprintMode: 1 });

      expect(isVisibleColorOverprint("WhiteProc", true)).toBe(false);
      expect(isTextFillOverprintActive("WhiteProc", true)).toBe(false);
      expect(isVisibleColorOverprint("CyanProc", true)).toBe(true);
    });

    it("P58-M-E (A-06, A-07, A-08, A-10): handles missing alt, 20-hop alias chain, fractional precision, and normalizeSwatchEntry cloning", () => {
      const resolver = new ColorResolver();
      const inks: Record<string, { aliasTo: string }> = {};
      const swatches: CMYKColorSet = { ...createDefaultSystemSwatches() };
      for (let i = 0; i <= 20; i += 1) {
        swatches[`S${i}`] = makeSpot(`S${i}`);
        if (i < 20) inks[`S${i}`] = { aliasTo: `S${i + 1}` };
      }
      swatches.Spot127 = {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 127, m: 0, y: 0, k: 0 },
        spotName: "Spot127",
      };
      swatches.MixProcOnly = {
        kind: "mixed-ink",
        components: [{ name: "Cyan", type: "process", tint: 50 }],
      };
      resolver.init(swatches);

      // A-07: 20-hop non-cyclic alias chain resolves to S20
      const hopSpec = resolver.getPrintColorSpec("S0", {
        applyInkManagerOverrides: true,
        inkManager: { inks },
      });
      expect(hopSpec.kind).toBe("spot");
      if (hopSpec.kind === "spot") {
        expect(hopSpec.spotName).toBe("S20");
      }

      // A-08: floating-point precision preserved (127 * 0.5 = 63.5)
      const convSpec = resolver.getPrintColorSpec("Spot127", {
        applyInkManagerOverrides: true,
        tint: 50,
        inkManager: { allSpotsToProcess: true },
      });
      expect(convSpec.kind).toBe("process");
      if (convSpec.kind === "process") {
        expect(convSpec.cmyk.c).toBeCloseTo(63.5, 6);
      }

      const mixProc = resolver.getPrintColorSpec("MixProcOnly");
      expect(mixProc.kind).toBe("process");
      if (mixProc.kind === "process") {
        expect(mixProc.cmyk.c).toBeCloseTo(127.5, 6);
      }

      // A-10: normalizeSwatchEntry returns a clone for non-legacy entries
      const orig = makeSpot("Orig");
      const normalized = normalizeSwatchEntry(orig);
      if ("cmyk" in normalized && normalized.cmyk) {
        normalized.cmyk.c = 123;
      }
      expect((orig as { cmyk: { c: number } }).cmyk.c).toBe(0);
    });

    it("P58-M-F (C-01): isNodeJs() returns true in Node without referencing window", () => {
      expect(isNodeJs()).toBe(true);
    });
  });

  describe("Patch 59 — Public Contract Matrix (P59-M-A..F)", () => {
    it("P59-M-A (T1-02): convertToProcess delegates to _resolveProcessSpec SSOT (blocks vanishing white, preserves knockout, suppresses auto-OP)", () => {
      const resolver = new ColorResolver();
      resolver.init({
        ...createDefaultSystemSwatches(),
        SpotZero: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 0, y: 0, k: 0 },
          spotName: "SpotZero",
        },
        SpotLabWhite: {
          kind: "base",
          colorType: "spot",
          colorModel: "lab",
          lab: { l: 100, a: 0, b: 0 },
          spotName: "SpotLabWhite",
        },
        SpotBlack: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 0, y: 0, k: 255 },
          spotName: "SpotBlack",
        },
        SpotColor: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 120, m: 40, y: 0, k: 0 },
          spotName: "SpotColor",
        },
      });
      const conv = (name: string) => ({
        applyInkManagerOverrides: true,
        inkManager: { inks: { [name]: { convertToProcess: true } } },
      });

      const zeroOp = resolver.getPrintColorSpec("SpotZero", { ...conv("SpotZero"), overprint: true });
      expect(zeroOp).toEqual({ kind: "process", cmyk: { c: 0, m: 0, y: 0, k: 0 } });

      const labWhiteOp = resolver.getPrintColorSpec("SpotLabWhite", { ...conv("SpotLabWhite"), overprint: true });
      expect(labWhiteOp).toEqual({ kind: "process", cmyk: { c: 0, m: 0, y: 0, k: 0 } });

      const tint0Op = resolver.getPrintColorSpec("SpotColor", { ...conv("SpotColor"), tint: 0, overprint: true });
      expect(tint0Op).toEqual({ kind: "process", cmyk: { c: 0, m: 0, y: 0, k: 0 } });

      const tintNanOp = resolver.getPrintColorSpec("SpotColor", { ...conv("SpotColor"), tint: Number.NaN, overprint: true });
      expect(tintNanOp).toEqual({ kind: "process", cmyk: { c: 0, m: 0, y: 0, k: 0 } });

      const ko = resolver.getPrintColorSpec("SpotColor", { ...conv("SpotColor"), overprint: false });
      expect(ko).toMatchObject({ kind: "process", overprint: false });
      expect("overprintMode" in ko ? ko.overprintMode : undefined).toBeUndefined();

      const k100NoAuto = resolver.getPrintColorSpec("SpotBlack", { ...conv("SpotBlack"), isTextOrLine: true });
      expect(k100NoAuto.kind).toBe("process");
      expect("overprint" in k100NoAuto ? k100NoAuto.overprint : undefined).toBeUndefined();

      const nonZeroOp = resolver.getPrintColorSpec("SpotColor", { ...conv("SpotColor"), overprint: true });
      expect(nonZeroOp).toMatchObject({ kind: "process", overprint: true, overprintMode: 1 });
    });

    it("P59-M-B (T1-01/T3-01): isVisibleColorOverprint & isTextFillOverprintActive respect tint=0/NaN for process and implicit [Black] only", () => {
      ColorRegistry.getInstance().init({
        ...createDefaultSystemSwatches(),
        CyanProc: makeProcess(255, 0, 0, 0),
        SpotA: makeSpot("SpotA"),
      });

      expect(isVisibleColorOverprint("CyanProc", true, "#00FFFF", 0)).toBe(false);
      expect(isVisibleColorOverprint("CyanProc", true, "#00FFFF", Number.NaN)).toBe(false);
      expect(isVisibleColorOverprint("CyanProc", true, "#00FFFF", -5)).toBe(false);
      expect(isVisibleColorOverprint("CyanProc", true, "#00FFFF", 50)).toBe(true);
      expect(isVisibleColorOverprint("CyanProc", true, "#00FFFF", undefined)).toBe(true);

      expect(isTextFillOverprintActive("", true, undefined, 0)).toBe(false);
      expect(isTextFillOverprintActive("", true, undefined, Number.NaN)).toBe(false);
      expect(isTextFillOverprintActive("", true, undefined, 100)).toBe(true);

      // Spot ink tint=0 keeps existing spot contract
      expect(isVisibleColorOverprint("SpotA", true, "#FF00FF", 0)).toBe(true);
    });

    it("P59-M-C (T2-01, T2-02): mergeMasterCanvasData preserves master.paragraphStyle and normalizeDocumentData cleans it immutably", () => {
      const fullDoc = makeMinimalDoc({
        masters: [
          {
            id: "m1",
            prefix: "A",
            name: "Master A",
            textStyle: { color: "SpotA", colorTint: 100 },
            paragraphStyle: {
              listStyle: {
                markerStyle: {
                  color: "SpotA",
                  colorTint: 150,
                  colorOverprint: "bad" as unknown as boolean,
                },
              },
            } as never,
            pages: [{ id: "mp1", width: 210, height: 297, columns: 1, gap: 5, textStyle: {}, paragraphStyle: {}, children: [] }],
          } as never,
        ],
      });
      const canvasData = makeMinimalDoc({
        pages: [{ id: "mp1", width: 210, height: 297, columns: 1, gap: 5, textStyle: {}, paragraphStyle: {}, children: [] }],
      });
      const merged = mergeMasterCanvasData(fullDoc, "m1", canvasData);
      const mergedPs = (merged.masters?.[0] as { paragraphStyle?: { listStyle?: { markerStyle?: Record<string, unknown> } } } | undefined)?.paragraphStyle;
      expect(mergedPs).toBeDefined();

      const norm1 = normalizeDocumentData(merged);
      const normMarker = (norm1.masters?.[0] as { paragraphStyle?: { listStyle?: { markerStyle?: Record<string, unknown> } } } | undefined)?.paragraphStyle?.listStyle?.markerStyle;
      expect(normMarker?.colorTint).toBe(100);
      expect(normMarker?.colorOverprint).toBeUndefined();

      const norm2 = normalizeDocumentData(norm1);
      expect(JSON.stringify(norm2)).toBe(JSON.stringify(norm1));
    });

    it("P59-M-D (T2-03): book-sync canonicalizes listStyle.markerStyle tint fields symmetrically across drift and sync", () => {
      const src = makeMinimalDoc({
        id: "src",
        styles: [
          {
            name: "ListP",
            type: "paragraph",
            textStyle: {},
            paragraphStyle: {
              listStyle: {
                markerStyle: { colorTint: 150, outlineColorTint: -0 },
              },
            } as never,
          },
        ],
      });
      const tgt = makeMinimalDoc({
        id: "tgt",
        styles: [
          {
            name: "ListP",
            type: "paragraph",
            textStyle: {},
            paragraphStyle: {
              listStyle: {
                markerStyle: { colorTint: 100, outlineColorTint: 0 },
              },
            } as never,
          },
        ],
      });
      const book = {
        id: "b-59d",
        name: "b-59d",
        styleSourceDocumentId: "src",
        documents: [{ id: "src", name: "s", path: "s" }, { id: "tgt", name: "t", path: "t" }],
      } as never;
      const before = detectBookSyncDrift(book, new Map([["src", src], ["tgt", tgt]]), { paragraphStyles: true });
      expect(before.driftedDocumentIds).toEqual([]);
      const { document: synced } = synchronizeBookDocument(src, tgt, { paragraphStyles: true });
      const normalized = normalizeDocumentData(synced);
      const after = detectBookSyncDrift(book, new Map([["src", src], ["tgt", normalized]]), { paragraphStyles: true });
      expect(after.driftedDocumentIds).toEqual([]);
    });

    it("P59-M-E (T2-05): TableCellEngine cellBackgroundTint/cellDiagonalTint omit 100/150 and clamp negative/NaN to 0", () => {
      const cell = new TableCellEngine();
      cell.cellBackgroundTint = 100;
      expect(cell.cellBackgroundTint).toBeUndefined();
      cell.cellBackgroundTint = 150;
      expect(cell.cellBackgroundTint).toBeUndefined();
      cell.cellBackgroundTint = 50;
      expect(cell.cellBackgroundTint).toBe(50);
      cell.cellBackgroundTint = -5;
      expect(cell.cellBackgroundTint).toBe(0);
      cell.cellBackgroundTint = Number.NaN;
      expect(cell.cellBackgroundTint).toBe(0);

      cell.cellDiagonalTint = 100;
      expect(cell.cellDiagonalTint).toBeUndefined();
      cell.cellDiagonalTint = 150;
      expect(cell.cellDiagonalTint).toBeUndefined();
      cell.cellDiagonalTint = 35;
      expect(cell.cellDiagonalTint).toBe(35);
      cell.cellDiagonalTint = -5;
      expect(cell.cellDiagonalTint).toBe(0);
      cell.cellDiagonalTint = Number.NaN;
      expect(cell.cellDiagonalTint).toBe(0);
    });

    it("P59-M-F (T2-06): normalizeDocumentData resolves colliding non-surviving inkManager keys deterministically", () => {
      const nfc = "Caf\u00e9";
      const lower = "caf\u00e9";
      const upper = "CAF\u00c9";
      const build = (inks: Record<string, { solidity: number }>) =>
        normalizeDocumentData(
          makeMinimalDoc({
            colors: {
              ...createDefaultSystemSwatches(),
              [nfc]: makeSpot(nfc),
              [lower]: makeSpot(lower),
              [upper]: makeSpot(upper),
            },
            inkManager: { inks },
          }),
        );
      const a = build({ [lower]: { solidity: 0.2 }, [upper]: { solidity: 0.9 } });
      const b = build({ [upper]: { solidity: 0.9 }, [lower]: { solidity: 0.2 } });
      // Patch 69 (WU-P69-08): orderEntriesNfcFirst uses compareSpotPlateKeys (NFC first, then UTF-16 ascending),
      // so "CAFÉ" deterministically wins over "Café" and "café" regardless of insertion order.
      expect(a.inkManager?.inks?.[upper]).toEqual({ solidity: 0.9 });
      expect(b.inkManager?.inks?.[upper]).toEqual({ solidity: 0.9 });
      expect(a.inkManager?.inks?.[nfc]).toBeUndefined();
      expect(b.inkManager?.inks?.[nfc]).toBeUndefined();
    });
  });

  describe("Patch 60 — Public Contract Matrix (P60-M-A..C, G..I)", () => {
    it("P60-M-A (T2-01): updateMasterPage preserves textStyle/paragraphStyle and omits keys when absent", () => {
      const baseMaster = {
        id: "m1",
        prefix: "A",
        name: "Master A",
        pages: [{ width: 210, height: 297, columns: 1, gap: 0, side: "right" as const, children: [], guides: [] }],
      } as unknown as NonNullable<DocumentData["masters"]>[number];
      const docWithStyles = makeMinimalDoc({
        masters: [
          {
            ...baseMaster,
            textStyle: { color: "SpotA", colorTint: 40 },
            paragraphStyle: { listStyle: { markerStyle: { color: "SpotA", colorTint: 60 } } },
          } as never,
        ],
      });
      const updatedWith = updateMasterPage(docWithStyles, "m1", { name: "Renamed", prefix: "B" });
      const mWith = updatedWith.masters?.[0] as Record<string, unknown>;
      expect(mWith.name).toBe("Renamed");
      expect(mWith.prefix).toBe("B");
      expect(mWith.textStyle).toEqual({ color: "SpotA", colorTint: 40 });
      expect(mWith.paragraphStyle).toEqual({
        listStyle: { markerStyle: { color: "SpotA", colorTint: 60 } },
      });

      const docWithoutStyles = makeMinimalDoc({ masters: [baseMaster] });
      const updatedWithout = updateMasterPage(docWithoutStyles, "m1", { name: "Renamed" });
      const mWithout = updatedWithout.masters?.[0] as Record<string, unknown>;
      expect(Object.prototype.hasOwnProperty.call(mWithout, "textStyle")).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mWithout, "paragraphStyle")).toBe(false);
    });

    it("P60-M-B (T2-02): book-sync styles SSOT matches cleanStyleColorDefaults and reaches 0 drift", () => {
      const source = makeMinimalDoc({
        id: "src-p60b",
        styles: [
          {
            id: "ps-1",
            name: "Body",
            type: "paragraph",
            textStyle: {
              color: "SpotA",
              colorTint: null as unknown as number,
              outlineColorTint: 100,
              underlineColorTint: -5,
              breaklineColorTint: 150,
              colorOverprint: "true" as unknown as boolean,
              outlineColorOverprint: false,
            },
            paragraphStyle: {
              listStyle: {
                type: "bullet",
                markerStyle: {
                  color: "SpotA",
                  colorTint: null as unknown as number,
                  outlineColorTint: 100,
                  underlineColorTint: -5,
                  breaklineColorTint: 150,
                  colorOverprint: 123 as unknown as boolean,
                  outlineColorOverprint: false,
                },
              },
            },
          } as never,
        ],
      });
      const target = makeMinimalDoc({ id: "tgt-p60b" });
      const { document: synced } = synchronizeBookDocument(source, target, {
        colors: false,
        paragraphStyles: true,
      });
      const ps = synced.styles?.[0];
      expect(ps?.textStyle).not.toHaveProperty("colorTint");
      expect(ps?.textStyle?.outlineColorTint).toBe(100);
      expect(ps?.textStyle?.underlineColorTint).toBe(0);
      expect(ps?.textStyle?.breaklineColorTint).toBe(100);
      expect(ps?.textStyle).not.toHaveProperty("colorOverprint");
      expect(ps?.textStyle?.outlineColorOverprint).toBe(false);

      const ms = ps?.paragraphStyle?.listStyle?.markerStyle;
      expect(ms).not.toHaveProperty("colorTint");
      expect(ms?.outlineColorTint).toBe(100);
      expect(ms?.underlineColorTint).toBe(0);
      expect(ms?.breaklineColorTint).toBe(100);
      expect(ms).not.toHaveProperty("colorOverprint");
      expect(ms?.outlineColorOverprint).toBe(false);

      const normalized = normalizeDocumentData(synced);
      const drift = detectBookSyncDrift(
        {
          id: "b-p60b",
          name: "b-p60b",
          styleSourceDocumentId: "src-p60b",
          documents: [
            { id: "src-p60b", name: "s", path: "s" },
            { id: "tgt-p60b", name: "t", path: "t" },
          ],
        } as never,
        new Map([
          ["src-p60b", source],
          ["tgt-p60b", normalized],
        ]),
        { colors: false, paragraphStyles: true },
      );
      expect(drift.driftedDocumentIds).toEqual([]);
    });

    it("P60-M-C (T2-03): book-sync masters and footnote/endnote options canonicalize tint/overprint to 0 drift", () => {
      const source = makeMinimalDoc({
        id: "src-p60c",
        masters: [
          {
            id: "m1",
            prefix: "A",
            name: "Master A",
            textStyle: { color: "SpotA", colorTint: null as unknown as number, colorOverprint: "bad" as unknown as boolean },
            pages: [{ width: 210, height: 297, columns: 1, gap: 0, side: "right", children: [] }],
          } as never,
        ],
        footnoteOptions: {
          rule: { color: "SpotA", tint: 100, overprint: false },
          ruleAbove: { color: "SpotA", tint: 150, overprint: "yes" as unknown as boolean },
          continuationRuleAbove: { color: "SpotA", tint: Number.NaN, overprint: false },
        } as never,
        endnoteOptions: {
          rule: { color: "SpotA", tint: null as unknown as number, overprint: false },
        } as never,
      });
      const target = makeMinimalDoc({ id: "tgt-p60c" });
      const { document: synced } = synchronizeBookDocument(source, target, {
        colors: false,
        masters: true,
        footnoteOptions: true,
        endnoteOptions: true,
      });
      const fnOpts = synced.footnoteOptions as unknown as Record<string, Record<string, unknown>>;
      expect(fnOpts.rule).not.toHaveProperty("tint");
      expect(fnOpts.rule.overprint).toBe(false);
      expect(fnOpts.ruleAbove).not.toHaveProperty("tint");
      expect(fnOpts.ruleAbove).not.toHaveProperty("overprint");
      expect(fnOpts.continuationRuleAbove.tint).toBe(0);
      expect(fnOpts.continuationRuleAbove.overprint).toBe(false);

      const enOpts = synced.endnoteOptions as unknown as Record<string, Record<string, unknown>>;
      expect(enOpts.rule).not.toHaveProperty("tint");
      expect(enOpts.rule.overprint).toBe(false);

      const normalized = normalizeDocumentData(synced);
      const drift = detectBookSyncDrift(
        {
          id: "b-p60c",
          name: "b-p60c",
          styleSourceDocumentId: "src-p60c",
          documents: [
            { id: "src-p60c", name: "s", path: "s" },
            { id: "tgt-p60c", name: "t", path: "t" },
          ],
        } as never,
        new Map([
          ["src-p60c", source],
          ["tgt-p60c", normalized],
        ]),
        { colors: false, masters: true, footnoteOptions: true, endnoteOptions: true },
      );
      expect(drift.driftedDocumentIds).toEqual([]);
    });

    it("P60-M-G (T1-05): breakInkAliasCycles prefers NFC key regardless of input key order", () => {
      const nfc = "Caf\u00e9";
      const nfd = nfc.normalize("NFD");
      const upper = "CAF\u00c9"; // not an own key -> forces plateToKey lookup
      // If plateToKey picks NFC (Caf\u00e9) -> follows nfc.aliasTo -> Other (cycle detected & deleted on nfc).
      // If plateToKey picked NFD (Cafe\u0301) -> follows nfd.aliasTo -> DeadEnd (no cycle on nfc, nfc.aliasTo kept!).
      const inksNfdFirst = {
        Other: { aliasTo: upper },
        [nfd]: { aliasTo: "DeadEnd" },
        [nfc]: { aliasTo: "Other" },
      };
      const inksNfcFirst = {
        Other: { aliasTo: upper },
        [nfc]: { aliasTo: "Other" },
        [nfd]: { aliasTo: "DeadEnd" },
      };
      breakInkAliasCycles(inksNfdFirst);
      breakInkAliasCycles(inksNfcFirst);
      expect(inksNfdFirst).toEqual(inksNfcFirst);
      expect(inksNfdFirst[nfc]?.aliasTo).toBeUndefined();
      expect(inksNfdFirst[nfd]?.aliasTo).toBe("DeadEnd");
      expect(inksNfdFirst.Other?.aliasTo).toBe(upper);
    });

    it("P60-M-H (T2-04): normalizeDocumentData guards remappedInks against __proto__ pollution", () => {
      const rawInks = JSON.parse('{"__proto__":{"aliasTo":"SpotA"},"SpotB":{"aliasTo":"SpotA"}}') as Record<
        string,
        { aliasTo: string }
      >;
      const normalized = normalizeDocumentData(
        makeMinimalDoc({
          colors: {
            ...createDefaultSystemSwatches(),
            SpotA: makeSpot("SpotA"),
            "  SpotA  ": makeSpot("SpotA"),
            SpotB: makeSpot("SpotB"),
          },
          inkManager: { inks: rawInks },
        }),
      );
      expect(({} as Record<string, unknown>).aliasTo).toBeUndefined();
      expect(Object.prototype.hasOwnProperty.call(normalized.inkManager?.inks ?? {}, "__proto__")).toBe(false);
      expect(normalized.inkManager?.inks?.SpotB).toEqual({ aliasTo: "SpotA" });
    });

    it("P60-M-I (T3-01): verify-engine-dom-free catches DOM refs after regex literals without division false positives", async () => {
      const scriptPath = join(process.cwd(), "scripts", "verify-engine-dom-free.mjs");
      const runCheck = (dir: string): { ok: boolean; output: string } => {
        try {
          const out = execFileSync(process.execPath, [scriptPath, join(dir, "src", "engine")], {
            cwd: dir,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
          });
          return { ok: true, output: out };
        } catch (err) {
          const e = err as { stdout?: string; stderr?: string };
          return { ok: false, output: `${e.stdout ?? ""}${e.stderr ?? ""}` };
        }
      };

      const badSnippets = [
        "const r = /'/; document.body;",
        'const r = /"/; window.x;',
        "const r = /`/; document.x;",
        `const r = /['"]/g; document.x;`,
        `const r = /[/"']/; document.x;`,
      ];
      for (const code of badSnippets) {
        const tmp = mkdtempSync(join(tmpdir(), "dom-free-p60-bad-"));
        try {
          const engDir = join(tmp, "src", "engine");
          execFileSync("mkdir", ["-p", engDir]);
          writeFileSync(join(engDir, "probe.ts"), `${code}\n`, "utf8");
          const res = runCheck(tmp);
          expect(res.ok, `Expected violation for: ${code}`).toBe(false);
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
      }

      const tmpOk = mkdtempSync(join(tmpdir(), "dom-free-p60-ok-"));
      try {
        const engDir = join(tmpOk, "src", "engine");
        execFileSync("mkdir", ["-p", engDir]);
        writeFileSync(join(engDir, "ok.ts"), "export const v = (a: number, b: number) => a / b + b / a;\n", "utf8");
        const res = runCheck(tmpOk);
        expect(res.ok, res.output).toBe(true);
      } finally {
        rmSync(tmpOk, { recursive: true, force: true });
      }
    });
  });

  describe("Patch 61 — Public Contract Matrix (P61-M-A..H)", () => {
    it("P61-M-A (T1-01): breakInkAliasCycles follows NFC canonical graph without letting shadowed key delete canonical edge", () => {
      const nfc = "Caf\u00e9";
      const nfd = nfc.normalize("NFD");
      const inks = {
        SpotB: { aliasTo: nfd },
        [nfd]: { aliasTo: "SpotB" },
        [nfc]: { aliasTo: "DeadEnd" },
      };
      breakInkAliasCycles(inks);
      expect(inks.SpotB.aliasTo).toBe(nfd);
      expect(inks[nfc].aliasTo).toBe("DeadEnd");

      // Shadowed self-plate alias is deleted while canonical entry stays intact
      const inksSelf = {
        [nfd]: { aliasTo: nfd },
        [nfc]: { aliasTo: "DeadEnd" },
      };
      breakInkAliasCycles(inksSelf);
      expect(inksSelf[nfd].aliasTo).toBeUndefined();
      expect(inksSelf[nfc].aliasTo).toBe("DeadEnd");
    });

    it("P61-M-B (T1-02): breakInkAliasCycles ignores invalid padded keys and non-object entries", () => {
      const inks = {
        "SpotA ": { aliasTo: "SpotB" },
        SpotA: { aliasTo: "DeadEnd" },
        SpotB: { aliasTo: "SpotA" },
        Bad: null as never,
      };
      expect(() => breakInkAliasCycles(inks)).not.toThrow();
      expect(inks.SpotB.aliasTo).toBe("SpotA");
    });

    it("P61-M-C (T1-03): ColorResolver blocks poisoned 'default' key in init and _resolveEntry", () => {
      const resolver = new ColorResolver();
      resolver.init({
        default: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
          spotName: "PoisonedDefault",
        },
        TintD: { kind: "tint", parentName: "default", tint: 50 },
      } as CMYKColorSet);
      expect(resolver.isSpot("TintD")).toBe(false);
      expect(resolver.getPrintColorSpec("TintD").kind).toBe("process");
      expect(() => resolver.get("default")).toThrow();
    });

    it("P61-M-D (T1-05): devicen alias merge picks canonical alternate/solidity regardless of component order", () => {
      const altA = { model: "cmyk" as const, cmyk: { c: 255, m: 0, y: 0, k: 0 } };
      const altB = { model: "cmyk" as const, cmyk: { c: 0, m: 255, y: 0, k: 0 } };
      const buildSpec = (components: Array<{ name: string; type: "spot"; tint: number }>) => {
        const resolver = new ColorResolver();
        resolver.init({
          ...createDefaultSystemSwatches(),
          SpotA: {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            cmyk: { c: 255, m: 0, y: 0, k: 0 },
            spotName: "SpotA",
            solidity: 0.3,
          },
          SpotB: {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            cmyk: { c: 0, m: 255, y: 0, k: 0 },
            spotName: "SpotB",
            solidity: 0.9,
          },
          SpotC: {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            cmyk: { c: 0, m: 0, y: 255, k: 0 },
            spotName: "SpotC",
            solidity: 0.5,
          },
          Mix: { kind: "mixed-ink", components },
        } as CMYKColorSet);
        const spec = resolver.getPrintColorSpec("Mix", {
          inkManager: { inks: { SpotA: { aliasTo: "SpotB" } } },
          applyInkManagerOverrides: true,
        });
        expect(spec.kind).toBe("devicen");
        if (spec.kind !== "devicen") throw new Error("expected devicen");
        return spec.colorants.find((c) => c.name === "SpotB");
      };
      const forward = buildSpec([
        { name: "SpotA", type: "spot", tint: 40 },
        { name: "SpotB", type: "spot", tint: 60 },
        { name: "SpotC", type: "spot", tint: 20 },
      ]);
      const reverse = buildSpec([
        { name: "SpotB", type: "spot", tint: 60 },
        { name: "SpotA", type: "spot", tint: 40 },
        { name: "SpotC", type: "spot", tint: 20 },
      ]);
      expect(forward).toEqual(reverse);
      expect(forward?.tint).toBe(76);
      expect(forward?.solidity).toBe(0.9);
      expect(forward?.alternate).toEqual(altB);
      expect(forward?.alternate).not.toEqual(altA);
    });

    it("P61-M-E (T2-01): planMasters and planOptionsObject canonicalize both sides symmetrically", () => {
      const makeDoc = (id: string) =>
        makeMinimalDoc({
          id,
          masters: [
            {
              id: "m1",
              prefix: "A",
              name: "Master A",
              textStyle: { color: "SpotA", colorTint: 150, colorOverprint: "bad" as unknown as boolean },
              pages: [{ width: 210, height: 297, columns: 1, gap: 0, side: "right", children: [] }],
            } as never,
          ],
          footnoteOptions: {
            rule: { color: "SpotA", tint: 150, overprint: "yes" as unknown as boolean },
          } as never,
          endnoteOptions: {
            rule: { color: "SpotA", tint: null as unknown as number },
          } as never,
        });
      const source = makeDoc("src-p61e");
      const target = makeDoc("tgt-p61e");
      const targetSnapshot = structuredClone(target);
      const opts = { colors: false, masters: true, footnoteOptions: true, endnoteOptions: true };
      const { report } = synchronizeBookDocument(source, target, opts);
      expect(report.counts.updated).toBe(0);
      expect(report.counts.added).toBe(0);

      const drift = detectBookSyncDrift(
        {
          id: "b-p61e",
          name: "b-p61e",
          styleSourceDocumentId: "src-p61e",
          documents: [
            { id: "src-p61e", name: "s", path: "s" },
            { id: "tgt-p61e", name: "t", path: "t" },
          ],
        } as never,
        new Map([
          ["src-p61e", source],
          ["tgt-p61e", target],
        ]),
        opts,
      );
      expect(drift.driftedDocumentIds).toEqual([]);
      expect(target).toEqual(targetSnapshot);
    });

    it("P61-M-F (T2-02): planDocumentSyncEvents remaps masters and note options identically to synchronizeBookDocument", () => {
      const nfc = "Caf\u00e9";
      const nfd = nfc.normalize("NFD");
      const makeDoc = (id: string, colorName: string) =>
        makeMinimalDoc({
          id,
          colors: { ...createDefaultSystemSwatches(), [colorName]: makeSpot(colorName) },
          masters: [
            {
              id: "m1",
              prefix: "A",
              name: "Master A",
              textStyle: { color: colorName },
              pages: [{ width: 210, height: 297, columns: 1, gap: 0, side: "right", children: [] }],
            } as never,
          ],
          footnoteOptions: { rule: { color: colorName } } as never,
          endnoteOptions: { rule: { color: colorName } } as never,
        });
      const source = makeDoc("src-p61f", nfc);
      const target = makeDoc("tgt-p61f", nfd);
      const opts = { colors: true, masters: true, footnoteOptions: true, endnoteOptions: true };
      const { report } = synchronizeBookDocument(source, target, opts);
      const drift = detectBookSyncDrift(
        {
          id: "b-p61f",
          name: "b-p61f",
          styleSourceDocumentId: "src-p61f",
          documents: [
            { id: "src-p61f", name: "s", path: "s" },
            { id: "tgt-p61f", name: "t", path: "t" },
          ],
        } as never,
        new Map([
          ["src-p61f", source],
          ["tgt-p61f", target],
        ]),
        opts,
      );
      const driftedCategories = new Set(
        drift.documents.flatMap(({ items: docItems }) => docItems.map((it) => it.category)),
      );
      expect(report.updated.some((k) => k.startsWith("masters:"))).toBe(false);
      expect(report.updated.some((k) => k.startsWith("footnoteOptions"))).toBe(false);
      expect(report.updated.some((k) => k.startsWith("endnoteOptions"))).toBe(false);
      expect(driftedCategories.has("masters")).toBe(false);
      expect(driftedCategories.has("footnoteOptions")).toBe(false);
      expect(driftedCategories.has("endnoteOptions")).toBe(false);
    });

    it("P61-M-G (T2-03): remapInkManagerByNfcMap resolves non-surviving key collisions deterministically", () => {
      const nfc = "\u00e9\u0323"; // e-acute + dot below (canonical NFC is \u1ebf/combined or let's use exact NFD pair)
      const base = "\u1ec7"; // NFC: LATIN SMALL LETTER E WITH CIRCUMFLEX AND DOT BELOW
      const k1 = "e\u0302\u0323"; // NFD order 1
      const k2 = "e\u0323\u0302"; // NFD order 2 (canonically equivalent, k2 > k1 -> k1 wins)
      expect(k1.normalize("NFC")).toBe(base);
      expect(k2.normalize("NFC")).toBe(base);
      expect(k1 < k2).toBe(true);
      void nfc;

      const source = makeMinimalDoc({
        id: "src-p61g",
        colors: { ...createDefaultSystemSwatches(), [base]: makeSpot(base) },
      });
      const runSync = (inks: Record<string, { solidity: number }>) => {
        const target = makeMinimalDoc({
          id: "tgt-p61g",
          colors: { ...createDefaultSystemSwatches(), [k1]: makeSpot(k1), [k2]: makeSpot(k2) },
          inkManager: { inks },
        });
        const syncedResult = synchronizeBookDocument(source, target, { colors: true });
        return syncedResult.document;
      };
      const a = runSync({ [k1]: { solidity: 0.2 }, [k2]: { solidity: 0.9 } });
      const b = runSync({ [k2]: { solidity: 0.9 }, [k1]: { solidity: 0.2 } });
      expect(a.inkManager?.inks?.[base]).toEqual({ solidity: 0.2 });
      expect(b.inkManager?.inks?.[base]).toEqual({ solidity: 0.2 });
    });

    it("P61-M-H (T3-01): verify-engine-dom-free handles member dot, ++/--, else/do, and control paren/block regexes", async () => {
      const scriptPath = join(process.cwd(), "scripts", "verify-engine-dom-free.mjs");
      const runCheck = (code: string): { ok: boolean; output: string } => {
        const tmp = mkdtempSync(join(tmpdir(), "dom-free-p61-"));
        try {
          const engDir = join(tmp, "src", "engine");
          execFileSync("mkdir", ["-p", engDir]);
          writeFileSync(join(engDir, "probe.ts"), `${code}\n`, "utf8");
          const out = execFileSync(process.execPath, [scriptPath, engDir], {
            cwd: tmp,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
          });
          return { ok: true, output: out };
        } catch (err) {
          const e = err as { stdout?: string; stderr?: string };
          return { ok: false, output: `${e.stdout ?? ""}${e.stderr ?? ""}` };
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
      };

      const badSnippets = [
        "a.return / 2; document.body;",
        "a.in / b; document.body;",
        "a++ / b; document.body;",
        "a-- / b; document.body;",
        "if (a) /'/; document.body;",
        "if (a) {} /'/; document.body;",
        "if (a) x; else /'/; document.body;",
        "do /'/; while (0); document.body;",
      ];
      for (const code of badSnippets) {
        const res = runCheck(code);
        expect(res.ok, `Expected violation for: ${code}`).toBe(false);
      }
      const okRes = runCheck("export const x = (a + b) / 2; export const y = (a++ / b) + obj.return / 2;");
      expect(okRes.ok, okRes.output).toBe(true);
    });
  });

  describe("Patch 62 — Public Contract Matrix (P62-M-A..G)", () => {
    it("P62-M-A (T2-01): source NFD spot + dependent tint/mixed/group/styles/masters/inkManager remap to target NFC with 0 drift", () => {
      const nfc = "Caf\u00e9";
      const nfd = nfc.normalize("NFD");
      const source = makeMinimalDoc({
        id: "src-p62a",
        colors: {
          ...createDefaultSystemSwatches(),
          [nfd]: makeSpot(nfd),
          TintFromNfd: { kind: "tint", parentName: nfd, tint: 50 },
          MixedFromNfd: { kind: "mixed-ink", components: [{ name: nfd, type: "spot", tint: 40 }] },
        } as CMYKColorSet,
        mixedInkGroups: [
          {
            id: "g1",
            name: "G1",
            inks: [{ name: nfd, type: "spot", initialPct: 10, repeat: 2, incrementPct: 10 }],
          },
        ] as never,
        styles: [{ id: "s1", name: "Body", type: "paragraph", textStyle: { color: nfd } }] as never,
        masters: [
          {
            id: "m1",
            prefix: "A",
            name: "Master A",
            textStyle: { color: nfd },
            pages: [{ width: 210, height: 297, columns: 1, gap: 0, side: "right", children: [] }],
          } as never,
        ],
        inkManager: { inks: { [nfd]: { solidity: 0.7 } } },
      });
      const sourceSnapshot = structuredClone(source);
      const target = makeMinimalDoc({
        id: "tgt-p62a",
        colors: { ...createDefaultSystemSwatches(), [nfc]: makeSpot(nfc) },
      });
      const opts = { colors: true, paragraphStyles: true, masters: true };
      const syncedResult = synchronizeBookDocument(source, target, opts);
      const synced = syncedResult.document;
      expect(source).toEqual(sourceSnapshot);
      expect(Object.prototype.hasOwnProperty.call(synced.colors ?? {}, nfc)).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(synced.colors ?? {}, nfd)).toBe(false);
      expect((synced.colors?.TintFromNfd as { parentName?: string })?.parentName).toBe(nfc);
      expect(
        (synced.colors?.MixedFromNfd as { components?: Array<{ name: string }> })?.components?.[0]?.name,
      ).toBe(nfc);
      expect(synced.mixedInkGroups?.[0]?.inks?.[0]?.name).toBe(nfc);
      expect(synced.styles?.[0]?.textStyle?.color).toBe(nfc);
      expect(synced.masters?.[0]?.textStyle?.color).toBe(nfc);
      expect(synced.inkManager?.inks?.[nfc]).toEqual({ solidity: 0.7 });

      const drift = detectBookSyncDrift(
        {
          id: "b-p62a",
          name: "b-p62a",
          styleSourceDocumentId: "src-p62a",
          documents: [
            { id: "src-p62a", name: "s", path: "s" },
            { id: "tgt-p62a", name: "t", path: "t" },
          ],
        } as never,
        new Map([
          ["src-p62a", source],
          ["tgt-p62a", synced],
        ]),
        opts,
      );
      expect(drift.driftedDocumentIds).toEqual([]);
    });

    it("P62-M-B (T2-01): symmetric source NFC -> target NFD promotes NFC key and reaches 0 drift", () => {
      const nfc = "Caf\u00e9";
      const nfd = nfc.normalize("NFD");
      const source = makeMinimalDoc({
        id: "src-p62b",
        colors: { ...createDefaultSystemSwatches(), [nfc]: makeSpot(nfc) },
        styles: [{ id: "s1", name: "Body", type: "paragraph", textStyle: { color: nfc } }] as never,
        masters: [
          {
            id: "m1",
            prefix: "A",
            name: "Master A",
            textStyle: { color: nfc },
            pages: [{ width: 210, height: 297, columns: 1, gap: 0, side: "right", children: [] }],
          } as never,
        ],
      });
      const target = makeMinimalDoc({
        id: "tgt-p62b",
        colors: {
          ...createDefaultSystemSwatches(),
          [nfd]: makeSpot(nfd),
          TintTarget: { kind: "tint", parentName: nfd, tint: 50 },
        } as CMYKColorSet,
        styles: [{ id: "s1", name: "Body", type: "paragraph", textStyle: { color: nfd } }] as never,
        masters: [
          {
            id: "m1",
            prefix: "A",
            name: "Master A",
            textStyle: { color: nfd },
            pages: [{ width: 210, height: 297, columns: 1, gap: 0, side: "right", children: [] }],
          } as never,
        ],
      });
      const opts = { colors: true, paragraphStyles: true, masters: true };
      const syncedResult = synchronizeBookDocument(source, target, opts);
      const synced = syncedResult.document;
      expect(Object.prototype.hasOwnProperty.call(synced.colors ?? {}, nfc)).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(synced.colors ?? {}, nfd)).toBe(false);
      expect((synced.colors?.TintTarget as { parentName?: string })?.parentName).toBe(nfc);
      const drift = detectBookSyncDrift(
        {
          id: "b-p62b",
          name: "b-p62b",
          styleSourceDocumentId: "src-p62b",
          documents: [
            { id: "src-p62b", name: "s", path: "s" },
            { id: "tgt-p62b", name: "t", path: "t" },
          ],
        } as never,
        new Map([
          ["src-p62b", source],
          ["tgt-p62b", synced],
        ]),
        opts,
      );
      expect(drift.driftedDocumentIds).toEqual([]);
    });

    it("P62-M-C (T2-02): source.styles referencing deletedMixedKeys reaches 0 drift after synchronizeBookDocument", () => {
      const source = makeMinimalDoc({
        id: "src-p62c",
        colors: {
          ...createDefaultSystemSwatches(),
          SpotA: makeProcess(255, 0, 0, 0),
        },
        styles: [{ id: "s1", name: "Body", type: "paragraph", textStyle: { color: "MixA" } }] as never,
      });
      const target = makeMinimalDoc({
        id: "tgt-p62c",
        colors: {
          ...createDefaultSystemSwatches(),
          SpotA: makeSpot("SpotA"),
          MixA: { kind: "mixed-ink", components: [{ name: "SpotA", type: "spot", tint: 50 }] },
        } as CMYKColorSet,
        styles: [{ id: "s1", name: "Body", type: "paragraph", textStyle: { color: "MixA" } }] as never,
      });
      const opts = { colors: true, paragraphStyles: true };
      const syncedResult = synchronizeBookDocument(source, target, opts);
      const synced = syncedResult.document;
      expect(synced.styles?.[0]?.textStyle?.color).toBe("[Black]");
      // First-call drift parity: detectBookSyncDrift(source, target) matches synchronizeBookDocument
      // by remapping source.styles' MixA -> [Black] via deletedMixedKeys.
      const drift = detectBookSyncDrift(
        {
          id: "b-p62c",
          name: "b-p62c",
          styleSourceDocumentId: "src-p62c",
          documents: [
            { id: "src-p62c", name: "s", path: "s" },
            { id: "tgt-p62c", name: "t", path: "t" },
          ],
        } as never,
        new Map([
          ["src-p62c", source],
          ["tgt-p62c", target],
        ]),
        opts,
      );
      const driftedCats = new Set(drift.documents.flatMap(({ items: docItems }) => docItems.map((it) => it.category)));
      expect(driftedCats.has("paragraphStyles")).toBe(false);
    });

    it("P62-M-D (T2-03): remapInkManagerByNfcMap promotes valid NFD override over invalid surviving NFC entry", () => {
      const nfc = "Caf\u00e9";
      const nfd = nfc.normalize("NFD");
      const source = makeMinimalDoc({
        id: "src-p62d",
        colors: { ...createDefaultSystemSwatches(), [nfc]: makeSpot(nfc) },
      });
      const targetWithBoth = makeMinimalDoc({
        id: "tgt-p62d-both",
        colors: { ...createDefaultSystemSwatches(), [nfd]: makeSpot(nfd) },
        inkManager: {
          inks: {
            [nfc]: {} as never,
            [nfd]: { convertToProcess: true },
          },
        },
      });
      const { document: docBoth } = synchronizeBookDocument(source, targetWithBoth, { colors: true });
      expect(docBoth.inkManager?.inks?.[nfc]).toEqual({ convertToProcess: true });

      const targetOnlyInvalid = makeMinimalDoc({
        id: "tgt-p62d-inv",
        colors: { ...createDefaultSystemSwatches(), [nfd]: makeSpot(nfd) },
        inkManager: {
          inks: { [nfc]: {} as never },
        },
      });
      const { document: docInv, report: reportInv } = synchronizeBookDocument(source, targetOnlyInvalid, {
        colors: true,
      });
      expect(docInv.inkManager).toBeUndefined();
      expect(reportInv.updated).toContain("color:inkManager");
    });

    it("P62-M-E (T1-03): mergeDeviceNColorantEntry updates existing.name when canonical metadata replaces alias", () => {
      const resolver = new ColorResolver();
      resolver.init({
        ...createDefaultSystemSwatches(),
        AliasSpot: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 255, m: 0, y: 0, k: 0 },
          spotName: "AliasSpot",
          solidity: 0.2,
        },
        SpotB: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
          spotName: "SpotB",
          solidity: 0.9,
        },
        SpotC: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 0, y: 255, k: 0 },
          spotName: "SpotC",
          solidity: 0.5,
        },
        MixZeroFirst: {
          kind: "mixed-ink",
          components: [
            { name: "AliasSpot", type: "spot", tint: 0 },
            { name: "SpotB", type: "spot", tint: 50 },
            { name: "SpotC", type: "spot", tint: 20 },
          ],
        },
      } as CMYKColorSet);
      const spec = resolver.getPrintColorSpec("MixZeroFirst", {
        inkManager: { inks: { AliasSpot: { aliasTo: "SpotB" } } },
        applyInkManagerOverrides: true,
      });
      expect(spec.kind).toBe("devicen");
      if (spec.kind !== "devicen") throw new Error("expected devicen");
      const colB = spec.colorants.find((c) => c.name === "SpotB");
      expect(colB?.name).toBe("SpotB");
      expect(colB?.solidity).toBe(0.9);
      expect(colB?.tint).toBe(50);
    });

    it("P62-M-F (T1-04): breakInkAliasCycles stops on invalid aliasTo target and still breaks real cycles", () => {
      const paddedInks = {
        SpotA: { aliasTo: " SpotB " },
        SpotB: { aliasTo: "SpotA" },
      };
      breakInkAliasCycles(paddedInks);
      expect(paddedInks.SpotB.aliasTo).toBe("SpotA");

      const realCycle = {
        SpotA: { aliasTo: "SpotB" },
        SpotB: { aliasTo: "SpotA" },
      };
      breakInkAliasCycles(realCycle);
      expect(realCycle.SpotB.aliasTo).toBeUndefined();
    });

    it("P62-M-G (T2-04): FrameEngine.printPostData omits colorSpec and backgroundColorSpec for [None]", () => {
      const colorEng = ColorRegistryEngineImpl.create();
      colorEng.init({ ...createDefaultSystemSwatches(), SpotA: makeSpot("SpotA") });
      const fontEng = FontLoaderEngineImpl.create();
      const pageData = {
        id: "p-p62g",
        pageNumber: 1,
        width: 210,
        height: 297,
        columns: 1,
        gap: 0,
        paragraphStyle: {},
        textStyle: {},
        children: [
          {
            id: "f-none",
            type: "frame",
            position: "absolute",
            left: 0,
            top: 0,
            width: 50,
            height: 50,
            borderTopWidth: 1,
            borderStyle: "solid",
            borderColor: "[None]",
            backgroundColor: "[None]",
            children: [],
          },
        ],
      };
      const docEng = DocumentEngine.create(makeMinimalDoc({ pages: [pageData as never] }), fontEng, colorEng);
      const pe = PageEngine.create(pageData as never, fontEng, colorEng, 96 / 25.4);
      pe.layout(pageData.children as never);
      docEng.adoptPageEngines([pe]);
      docEng.layout();
      const framePost = pe.printPostData.find((item) => item.data.id === "f-none");
      expect(framePost).toBeDefined();
      expect(framePost?.colorSpec).toBeUndefined();
      expect(framePost?.backgroundColorSpec).toBeUndefined();
    });
  });

  describe("Patch 62.1 — SSOT Short-Circuit Contract Matrix (P62.1-M-A..B)", () => {
    it("P62.1-M-A (R62-02): FrameEngine line printPostData omits colorSpec for [None] and emits spot for SpotRed", () => {
      const colorEng = ColorRegistryEngineImpl.create();
      colorEng.init({ ...createDefaultSystemSwatches(), SpotRed: makeSpot("SpotRed") });
      const fontEng = FontLoaderEngineImpl.create();
      const makeLinePage = (strokeColor: string) => ({
        id: "p-p621a",
        pageNumber: 1,
        width: 210,
        height: 297,
        columns: 1,
        gap: 0,
        paragraphStyle: {},
        textStyle: {},
        children: [
          {
            id: "line-p621a",
            type: "frame",
            shape: "line",
            position: "absolute",
            left: 0,
            top: 0,
            width: 50,
            height: 1,
            lineStyle: { strokeColor, strokeWidth: 1 },
            children: [],
          },
        ],
      });
      const runLine = (strokeColor: string) => {
        const pageData = makeLinePage(strokeColor);
        const docEng = DocumentEngine.create(makeMinimalDoc({ pages: [pageData as never] }), fontEng, colorEng);
        const pe = PageEngine.create(pageData as never, fontEng, colorEng, 96 / 25.4);
        pe.layout(pageData.children as never);
        docEng.adoptPageEngines([pe]);
        docEng.layout();
        return pe.printPostData.find((item) => item.data.id === "line-p621a");
      };
      const noneLine = runLine("[None]");
      expect(noneLine).toBeDefined();
      expect(noneLine?.colorSpec).toBeUndefined();
      const spotLine = runLine("SpotRed");
      expect(spotLine?.colorSpec?.kind).toBe("spot");
    });

    it("P62.1-M-B (R62-02): resolveOptionalPrintColorSpec short-circuits unready, empty, and [None] inputs", () => {
      const resolver = new ColorResolver();
      resolver.init({ ...createDefaultSystemSwatches(), SpotRed: makeSpot("SpotRed") });
      expect(resolveOptionalPrintColorSpec(undefined, "SpotRed")).toBeUndefined();
      expect(
        resolveOptionalPrintColorSpec(
          { ready: false, getPrintColorSpec: resolver.getPrintColorSpec.bind(resolver) },
          "SpotRed",
        ),
      ).toBeUndefined();
      expect(resolveOptionalPrintColorSpec(resolver, "")).toBeUndefined();
      expect(resolveOptionalPrintColorSpec(resolver, "[None]")).toBeUndefined();
      expect(resolveOptionalPrintColorSpec(resolver, " [None] ")).toBeUndefined();
      expect(resolveOptionalPrintColorSpec(resolver, "SpotRed")?.kind).toBe("spot");
    });
  });

  describe("Patch 63 — Shape Paint & Ink Override SSOT Matrix (P63-M-A..C)", () => {
    it("P63-M-A (T1-01, T1-02): resolveOptionalPrintColorSpec and resolveOptionalPrintCmyk share short-circuit and exact-match contract", () => {
      const resolver = new ColorResolver();
      resolver.init({ ...createDefaultSystemSwatches(), SpotRed: makeSpot("SpotRed") });
      for (const skipped of ["", "   ", "[None]", " [None] ", "default", " default "]) {
        expect(resolveOptionalPrintColorSpec(resolver, skipped)).toBeUndefined();
        expect(resolveOptionalPrintCmyk(resolver, skipped)).toBeUndefined();
      }
      expect(resolveOptionalPrintColorSpec(resolver, " [Paper] ")?.kind).toBe("paper");
      // Padded custom spot fails exact-match and falls back to K100 process
      const paddedSpec = resolveOptionalPrintColorSpec(resolver, " SpotRed ");
      expect(paddedSpec?.kind).toBe("process");
      if (paddedSpec?.kind === "process") {
        expect(paddedSpec.cmyk).toEqual({ c: 0, m: 0, y: 0, k: 255 });
      }
      expect(resolveOptionalPrintCmyk(resolver, " SpotRed ")).toEqual({ c: 0, m: 0, y: 0, k: 255 });
    });

    it("P63-M-B (T1-01, T1-02): FrameEngine and TableEngine omit default and keep exact-match for padded custom spot", () => {
      const colorEng = ColorRegistryEngineImpl.create();
      colorEng.init({ ...createDefaultSystemSwatches(), SpotRed: makeSpot("SpotRed") });
      const fontEng = FontLoaderEngineImpl.create();
      const pageData = {
        id: "p-p63b",
        pageNumber: 1,
        width: 210,
        height: 297,
        columns: 1,
        gap: 0,
        paragraphStyle: {},
        textStyle: {},
        children: [
          {
            id: "f-def",
            type: "frame",
            position: "absolute",
            left: 0,
            top: 0,
            width: 50,
            height: 50,
            borderTopWidth: 1,
            borderStyle: "solid",
            borderColor: "default",
            backgroundColor: " default ",
            children: [],
          },
          {
            id: "l-def",
            type: "frame",
            shape: "line",
            position: "absolute",
            left: 0,
            top: 60,
            width: 50,
            height: 1,
            lineStyle: { strokeColor: "default", strokeWidth: 1 },
            children: [],
          },
          {
            id: "f-pad",
            type: "frame",
            position: "absolute",
            left: 0,
            top: 70,
            width: 50,
            height: 50,
            borderTopWidth: 1,
            borderStyle: "solid",
            borderColor: " SpotRed ",
            backgroundColor: " SpotRed ",
            children: [],
          },
          {
            id: "tbl-p63b",
            type: "table",
            position: "absolute",
            left: 60,
            top: 0,
            width: 40,
            height: 20,
            colWidths: [40],
            rowHeights: [20],
            children: [
              {
                type: "tr",
                children: [
                  {
                    type: "td",
                    backgroundColor: "default",
                    diagonals: ["tl-br"],
                    diagonalColor: " default ",
                    diagonalWidth: 0.5,
                    children: [],
                  },
                ],
              },
            ],
          },
        ],
      };
      const docEng = DocumentEngine.create(makeMinimalDoc({ pages: [pageData as never] }), fontEng, colorEng);
      const pe = PageEngine.create(pageData as never, fontEng, colorEng, 96 / 25.4);
      pe.layout(pageData.children as never);
      docEng.adoptPageEngines([pe]);
      docEng.layout();

      const fDef = pe.printPostData.find((it) => it.data.id === "f-def");
      expect(fDef?.colorSpec).toBeUndefined();
      expect(fDef?.backgroundColorSpec).toBeUndefined();
      expect(fDef?.color).toBeUndefined();
      expect(fDef?.backgroundColor).toBeUndefined();

      const lDef = pe.printPostData.find((it) => it.data.id === "l-def");
      expect(lDef?.colorSpec).toBeUndefined();
      expect(lDef?.color).toBeUndefined();

      const fPad = pe.printPostData.find((it) => it.data.id === "f-pad");
      expect(fPad?.colorSpec?.kind).toBe("process");
      expect(fPad?.backgroundColorSpec?.kind).toBe("process");

      const tblCell = pe.printPostData.find((it) => it.diagonals !== undefined);
      expect(tblCell?.backgroundColorSpec).toBeUndefined();
      expect(tblCell?.backgroundColor).toBeUndefined();
      expect(tblCell?.diagonals?.length ?? 0).toBe(0);
    });

    it("P63-M-C (T2-01/06, T2-02, T2-04): remapInkOverridesMap 3-pass removes self-alias before validity check", () => {
      const nfc = "Caf\u00e9";
      const nfd = nfc.normalize("NFD");
      const mapFn = (k: string) => (k === nfd ? nfc : k);
      const isValid = (_k: string, e: Record<string, unknown>) =>
        Object.keys(e).length > 0 && (e.convertToProcess === true || typeof e.aliasTo === "string");

      // Empty surviving entry yields to valid NFD entry
      expect(
        remapInkOverridesMap({ [nfc]: {}, [nfd]: { convertToProcess: true } }, mapFn, { isEntryValid: isValid }),
      ).toEqual({ [nfc]: { convertToProcess: true } });

      // Self-alias-only surviving entry becomes empty first, yielding to valid NFD entry
      expect(
        remapInkOverridesMap(
          { [nfc]: { aliasTo: nfd }, [nfd]: { convertToProcess: true } },
          mapFn,
          { isEntryValid: isValid },
        ),
      ).toEqual({ [nfc]: { convertToProcess: true } });

      // Surviving entry with self-alias + convertToProcess keeps convertToProcess
      expect(
        remapInkOverridesMap(
          { [nfc]: { aliasTo: nfd, convertToProcess: true }, [nfd]: { aliasTo: "Cyan" } },
          mapFn,
          { isEntryValid: isValid },
        ),
      ).toEqual({ [nfc]: { convertToProcess: true } });

      // Non-object surviving entry yields to valid NFD entry
      expect(
        remapInkOverridesMap(
          { [nfc]: null, [nfd]: { convertToProcess: true } },
          mapFn,
          { isEntryValid: isValid },
        ),
      ).toEqual({ [nfc]: { convertToProcess: true } });

      // preserveInvalidSurvivingFallback preserves lone invalid surviving entry
      const withFallback = remapInkOverridesMap(
        { [nfc]: {} },
        mapFn,
        { isEntryValid: isValid, preserveInvalidSurvivingFallback: true },
      );
      expect(withFallback[nfc]).toEqual({});

      // Forbidden keys are stripped
      const rawPoison = JSON.parse('{"__proto__":{"convertToProcess":true}}') as Record<string, unknown>;
      const cleaned = remapInkOverridesMap(rawPoison, mapFn, { isEntryValid: isValid });
      expect(Object.prototype.hasOwnProperty.call(cleaned, "__proto__")).toBe(false);
    });
  });

  describe("Patch 63.1 — Deterministic Plate Sort & Empty aliasTo Guards (P63.1-M-D..E)", () => {
    it("P63.1-M-D: compareSpotPlateKeys and planColors break non-NFC ties deterministically", () => {
      const nfc = "Caf\u00e9";
      const nfdLower = "Cafe\u0301";
      const nfdUpper = "CAFE\u0301";
      expect(compareSpotPlateKeys(nfc, nfdLower)).toBeLessThan(0);
      expect(compareSpotPlateKeys(nfdLower, nfc)).toBeGreaterThan(0);
      expect(compareSpotPlateKeys(nfdUpper, nfdLower)).toBeLessThan(0);
      expect(compareSpotPlateKeys(nfdLower, nfdUpper)).toBeGreaterThan(0);

      const spotUpper = makeSpot(nfdUpper);
      const spotLower = makeSpot(nfdLower);
      const runSync = (colors: CMYKColorSet) =>
        synchronizeBookDocument(
          makeMinimalDoc({ id: "src-p631d", colors }),
          makeMinimalDoc({ id: "tgt-p631d", colors: {} }),
          { colors: true },
        );
      const { document: d1 } = runSync({ [nfdLower]: spotLower, [nfdUpper]: spotUpper });
      const { document: d2 } = runSync({ [nfdUpper]: spotUpper, [nfdLower]: spotLower });
      expect(d1.colors?.[nfdUpper]).toEqual(spotUpper);
      expect(d2.colors?.[nfdUpper]).toEqual(spotUpper);
      expect(d1.colors?.[nfdLower]).toBeUndefined();
      expect(d2.colors?.[nfdLower]).toBeUndefined();
    });

    it("P63.1-M-E: remapInkOverridesMap strips empty, whitespace, and non-string aliasTo before validity check", () => {
      const nfc = "Caf\u00e9";
      const nfd = nfc.normalize("NFD");
      const mapFn = (k: string) => (k === nfd ? nfc : k);
      const isValid = (_k: string, e: Record<string, unknown>) => Object.keys(e).length > 0;

      for (const badAlias of ["", "   ", 123 as unknown as string, null as unknown as string]) {
        const res = remapInkOverridesMap(
          { [nfc]: { aliasTo: badAlias }, [nfd]: { convertToProcess: true } },
          mapFn,
          { isEntryValid: isValid },
        );
        expect(res[nfc]).toEqual({ convertToProcess: true });
      }

      const fallback = remapInkOverridesMap(
        { [nfc]: { aliasTo: "" } },
        mapFn,
        { isEntryValid: isValid, preserveInvalidSurvivingFallback: true },
      );
      expect(fallback[nfc]).toEqual({});

      // Blank aliasTo alongside valid sibling field strips aliasTo and preserves sibling field
      const coexisting = remapInkOverridesMap(
        { [nfc]: { aliasTo: "   ", convertToProcess: true }, [nfd]: { solidity: 0.2 } },
        mapFn,
        { isEntryValid: isValid },
      );
      expect(coexisting[nfc]).toEqual({ convertToProcess: true });
    });
  });

  describe("Patch 64 — Public Contract Matrix (Matrix A–C)", () => {
    it("P64-M-A: alias chains prefer canonical target solidity and stay order-independent in DeviceN", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: "SpotA" },
        SpotB: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 255, m: 0, y: 0, k: 0 }, spotName: "SpotB" },
        SpotC: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 0, y: 255, k: 0 }, spotName: "SpotC" },
        MixAB: {
          kind: "mixed-ink",
          components: [
            { name: "SpotA", type: "spot", tint: 50 },
            { name: "SpotB", type: "spot", tint: 30 },
          ],
        },
        MixBA: {
          kind: "mixed-ink",
          components: [
            { name: "SpotB", type: "spot", tint: 30 },
            { name: "SpotA", type: "spot", tint: 50 },
          ],
        },
      });

      const ink2Hop = {
        inks: {
          SpotA: { aliasTo: "SpotB", solidity: 0.2 },
          SpotB: { solidity: 0.9 },
        },
      };
      const specA = resolver.getPrintColorSpec("SpotA", { applyInkManagerOverrides: true, inkManager: ink2Hop });
      const specB = resolver.getPrintColorSpec("SpotB", { applyInkManagerOverrides: true, inkManager: ink2Hop });
      expect(specA.kind === "spot" ? { spotName: specA.spotName, solidity: specA.solidity } : null).toEqual({
        spotName: "SpotB",
        solidity: 0.9,
      });
      expect(specB.kind === "spot" ? { spotName: specB.spotName, solidity: specB.solidity } : null).toEqual({
        spotName: "SpotB",
        solidity: 0.9,
      });

      const ink3Hop = {
        inks: {
          SpotA: { aliasTo: "SpotB", solidity: 0.2 },
          SpotB: { aliasTo: "SpotC" },
          SpotC: { solidity: 0.85 },
        },
      };
      const spec3 = resolver.getPrintColorSpec("SpotA", { applyInkManagerOverrides: true, inkManager: ink3Hop });
      expect(spec3.kind === "spot" ? { spotName: spec3.spotName, solidity: spec3.solidity } : null).toEqual({
        spotName: "SpotC",
        solidity: 0.85,
      });

      const inkAncestorFallback = {
        inks: {
          SpotA: { aliasTo: "SpotB", solidity: 0.2 },
          SpotB: {},
        },
      };
      const specFallback = resolver.getPrintColorSpec("SpotA", { applyInkManagerOverrides: true, inkManager: inkAncestorFallback });
      expect(specFallback.kind === "spot" ? { spotName: specFallback.spotName, solidity: specFallback.solidity } : null).toEqual({
        spotName: "SpotB",
        solidity: 0.2,
      });

      const mixAB = resolver.getPrintColorSpec("MixAB", { applyInkManagerOverrides: true, inkManager: ink2Hop });
      const mixBA = resolver.getPrintColorSpec("MixBA", { applyInkManagerOverrides: true, inkManager: ink2Hop });
      expect(mixAB.kind).toBe("devicen");
      expect(mixBA.kind).toBe("devicen");
      if (mixAB.kind === "devicen" && mixBA.kind === "devicen") {
        expect(mixAB.colorants).toHaveLength(1);
        expect(mixBA.colorants).toHaveLength(1);
        expect(mixAB.colorants[0]?.name).toBe("SpotB");
        expect(mixBA.colorants[0]?.name).toBe("SpotB");
        expect(mixAB.colorants[0]?.solidity).toBe(0.9);
        expect(mixBA.colorants[0]?.solidity).toBe(0.9);
      }
    });

    it("P64-M-B: cyclic aliasTo converges 1:1 with breakInkAliasCycles without mutating frozen inkManager", () => {
      const nfc = "Caf\u00e9";
      const nfd = nfc.normalize("NFD");
      const resolver = new ColorResolver();
      resolver.init({
        SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: "SpotA" },
        SpotB: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 255, m: 0, y: 0, k: 0 }, spotName: "SpotB" },
        SpotC: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 0, y: 255, k: 0 }, spotName: "SpotC" },
        [nfc]: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 100, m: 0, y: 0, k: 0 }, spotName: nfc },
      });

      // 2-node cycle with frozen input
      const cyc2 = Object.freeze({
        inks: Object.freeze({
          SpotA: Object.freeze({ aliasTo: "SpotB", solidity: 0.2 }),
          SpotB: Object.freeze({ aliasTo: "SpotA", solidity: 0.9 }),
        }),
      });
      const r2A = resolver.getPrintColorSpec("SpotA", { applyInkManagerOverrides: true, inkManager: cyc2 });
      const r2B = resolver.getPrintColorSpec("SpotB", { applyInkManagerOverrides: true, inkManager: cyc2 });
      expect(r2A.kind === "spot" ? { spotName: r2A.spotName, solidity: r2A.solidity } : null).toEqual({
        spotName: "SpotB",
        solidity: 0.9,
      });
      expect(r2B.kind === "spot" ? { spotName: r2B.spotName, solidity: r2B.solidity } : null).toEqual({
        spotName: "SpotB",
        solidity: 0.9,
      });
      expect(cyc2.inks.SpotB.aliasTo).toBe("SpotA");

      // 3-node cycle parity with breakInkAliasCycles
      const cyc3 = {
        SpotA: { aliasTo: "SpotB" },
        SpotB: { aliasTo: "SpotC" },
        SpotC: { aliasTo: "SpotA" },
      };
      const cyc3Copy = structuredClone(cyc3);
      breakInkAliasCycles(cyc3Copy);
      expect(cyc3Copy.SpotC.aliasTo).toBeUndefined();
      for (const name of ["SpotA", "SpotB", "SpotC"]) {
        const res = resolver.getPrintColorSpec(name, {
          applyInkManagerOverrides: true,
          inkManager: { inks: cyc3 },
        });
        expect(res.kind).toBe("spot");
        if (res.kind === "spot") expect(res.spotName).toBe("SpotC");
      }

      // Self-alias preserves solidity
      const selfInk = { inks: { SpotA: { aliasTo: "SpotA", solidity: 0.6 } } };
      const selfRes = resolver.getPrintColorSpec("SpotA", { applyInkManagerOverrides: true, inkManager: selfInk });
      expect(selfRes.kind === "spot" ? { spotName: selfRes.spotName, solidity: selfRes.solidity } : null).toEqual({
        spotName: "SpotA",
        solidity: 0.6,
      });

      // NFC/NFD mixed cycle matches breakInkAliasCycles
      const nfcCycle = {
        [nfc]: { aliasTo: "SpotB" },
        [nfd]: { aliasTo: "SpotC" },
        SpotB: { aliasTo: nfd },
      };
      const nfcCopy = structuredClone(nfcCycle);
      breakInkAliasCycles(nfcCopy);
      expect(nfcCopy.SpotB.aliasTo).toBeUndefined();
      const nfcRes = resolver.getPrintColorSpec(nfc, {
        applyInkManagerOverrides: true,
        inkManager: { inks: nfcCycle },
      });
      const bRes = resolver.getPrintColorSpec("SpotB", {
        applyInkManagerOverrides: true,
        inkManager: { inks: nfcCycle },
      });
      expect(nfcRes.kind === "spot" ? nfcRes.spotName : null).toBe("SpotB");
      expect(bRes.kind === "spot" ? bRes.spotName : null).toBe("SpotB");
    });

    it("P64-M-C: reserved 'default' trims consistently across resolver/DOM/print while preserving WU-P58-04 exact-match", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: "SpotA" },
      });

      for (const variant of ["default", " default ", "\tdefault\n"]) {
        expect(() => resolver.get(variant)).toThrow(/reserved name/);
        expect(() => resolver.getCSSColor(variant)).toThrow(/reserved name/);
        expect(() => resolver.isSpot(variant)).toThrow(/reserved name/);
        expect(() => resolver.getPrintColorSpec(variant)).toThrow(/reserved name/);
      }

      for (const skippable of ["default", " default ", "[None]", " [None] "]) {
        expect(isSkippableShapePaintColorName(skippable)).toBe(true);
        expect(resolveOptionalPrintColorSpec(resolver, skippable)).toBeUndefined();
        expect(resolveOptionalPrintCmyk(resolver, skippable)).toBeUndefined();
        expect(resolveShapePaintCssColor(skippable)).toBeUndefined();
      }

      const prevRegistry = ColorRegistry.getInstance();
      const prevReady = prevRegistry.ready;
      prevRegistry.init({
        SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: "SpotA" },
      });
      try {
        expect(resolveCssColorName(" default ", 50)).toBe("#808080");
        expect(resolveTextFillCssColor(" default ", 50)).toBe("#808080");
        expect(isVisibleColorOverprint(" default ", true, "#000000", undefined)).toBe(true);
        expect(isVisibleColorOverprint(" default ", true, "#FFFFFF", 0)).toBe(false);
      } finally {
        if (!prevReady) {
          (prevRegistry as unknown as { _ready: boolean })._ready = false;
        }
      }

      // WU-P58-04 exact-match preserved for custom swatch keys
      expect(resolver.isSpot(" SpotA ")).toBe(false);
      expect(resolver.getCSSColor(" SpotA ")).toBe("#000000");
    });
  });

  describe("Patch 65 — Public Contract Matrix (P65-M-A, C, D, E)", () => {
    it("P65-M-A: container round-trip invariant across init/keys/has/rawEntry/normalizeDocumentData/collectSwatchInternalReferences", async () => {
      const hostile: Record<string, unknown> = {
        default: { c: 0, m: 255, y: 0, k: 0 },
        " default ": { c: 0, m: 255, y: 0, k: 0 },
        "\tdefault\n": { c: 0, m: 255, y: 0, k: 0 },
        constructor: { c: 0, m: 255, y: 0, k: 0 },
        prototype: { c: 0, m: 255, y: 0, k: 0 },
        " [None] ": { c: 0, m: 255, y: 0, k: 0 },
        " SpotA ": { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: "SpotA" },
        "": { c: 0, m: 255, y: 0, k: 0 },
        SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: "SpotA" },
        ProcessBlue: { c: 255, m: 128, y: 0, k: 0 },
      };
      Object.defineProperty(hostile, "__proto__", {
        enumerable: true,
        configurable: true,
        value: { c: 255, m: 0, y: 0, k: 0 },
      });

      const resolver = new ColorResolver();
      expect(() => resolver.init(hostile as CMYKColorSet)).not.toThrow();

      const reg = ColorRegistry.getInstance();
      const prevReady = reg.ready;
      try {
        await expect(reg.init(hostile as CMYKColorSet)).resolves.toBeDefined();
        for (const k of resolver.keys()) {
          expect(isForbiddenSwatchKey(k)).toBe(false);
          expect(resolver.has(k)).toBe(true);
          expect(() => resolver.get(k)).not.toThrow();
          expect(() => resolver.getCSSColor(k)).not.toThrow();
          expect(() => resolver.getPrintColorSpec(k)).not.toThrow();
          expect(() => resolver.isSpot(k)).not.toThrow();
          expect(() => resolver.rawEntry(k)).not.toThrow();
        }
        for (const forbidden of ["default", " default ", "\tdefault\n", "__proto__", "constructor", "prototype"]) {
          expect(isForbiddenSwatchKey(forbidden)).toBe(true);
          expect(resolver.keys()).not.toContain(forbidden);
          expect(resolver.has(forbidden)).toBe(false);
          expect(resolver.rawEntry(forbidden)).toBeUndefined();
        }
      } finally {
        if (!prevReady) {
          (reg as unknown as { _resolver: { _ready: boolean } })._resolver._ready = false;
        }
      }

      const norm = normalizeDocumentData(
        makeMinimalDoc({ id: "p65-m-a", colors: hostile as CMYKColorSet }),
      );
      expect(Object.prototype.hasOwnProperty.call(norm.colors ?? {}, "default")).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(norm.colors ?? {}, " default ")).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(norm.colors ?? {}, "\tdefault\n")).toBe(false);

      const refs = collectSwatchInternalReferences({
        default: { kind: "tint", parentName: "SpotA", tint: 50 },
        " default ": { kind: "mixed-ink", components: [{ name: "SpotA", type: "spot", tint: 50 }] },
      } as CMYKColorSet);
      expect(refs.size).toBe(0);
    });

    it("P65-M-D: padded custom Lab and CMYK spot keys align across getCSSColor, getPrintColorSpec, and isSpot", () => {
      const resolver = new ColorResolver();
      resolver.init({
        " SpotLab ": { kind: "base", colorType: "spot", colorModel: "lab", lab: { l: 55, a: 40, b: 30 }, spotName: "SpotLab" },
        SpotLab: { kind: "base", colorType: "spot", colorModel: "lab", lab: { l: 55, a: 40, b: 30 }, spotName: "SpotLab" },
        " SpotCmyk ": { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: "SpotCmyk" },
        SpotCmyk: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: "SpotCmyk" },
      });

      // Lab-only padded key falls back consistently to K100 / #000000 / non-spot
      expect(resolver.isSpot(" SpotLab ")).toBe(false);
      expect(resolver.getCSSColor(" SpotLab ")).toBe("#000000");
      const labSpec = resolver.getPrintColorSpec(" SpotLab ");
      expect(labSpec.kind).toBe("process");
      if (labSpec.kind === "process") {
        expect(labSpec.cmyk).toEqual({ c: 0, m: 0, y: 0, k: 255 });
      }

      // CMYK-backed padded key degrades consistently to process CMYK / #FF00FF / non-spot
      expect(resolver.isSpot(" SpotCmyk ")).toBe(false);
      expect(resolver.getCSSColor(" SpotCmyk ")).toBe("#FF00FF");
      const cmykSpec = resolver.getPrintColorSpec(" SpotCmyk ");
      expect(cmykSpec.kind).toBe("process");
      if (cmykSpec.kind === "process") {
        expect(cmykSpec.cmyk).toEqual({ c: 0, m: 255, y: 0, k: 0 });
      }

      expect(resolver.isSpot("SpotLab")).toBe(true);
      expect(resolver.getCSSColor("SpotLab")).not.toBe("#000000");
      expect(resolver.getPrintColorSpec("SpotLab").kind).toBe("spot");

      expect(resolver.isSpot("SpotCmyk")).toBe(true);
      expect(resolver.getPrintColorSpec("SpotCmyk").kind).toBe("spot");
    });

    it("P65-M-E: css-color public helpers safely tolerate non-string inputs", () => {
      const badInputs: unknown[] = [null, undefined, 123, {}];
      for (const bad of badInputs) {
        expect(normalizeLookupColorName(bad as string)).toBe("");
        expect(() => isVisibleColorOverprint(bad as string, true)).not.toThrow();
        expect(() => isTextFillOverprintActive(bad as string, true)).not.toThrow();
        expect(() => resolveCssColorName(bad as string)).not.toThrow();
        expect(resolveOptionalCssColor(bad as string)).toBeUndefined();
        expect(() => resolveTextFillCssColor(bad as string)).not.toThrow();
        expect(resolveShapePaintCssColor(bad as string)).toBeUndefined();
      }
    });
  });

  describe("Patch 66 — Public Contract Matrix (P66-M-C, D)", () => {
    it("P66-M-D (T1-01): duplicate process components in mixed-ink fail consistently across 4 APIs while keeping WU-P18-01 null skip", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: "SpotA" },
        DupProcMix: {
          kind: "mixed-ink",
          components: [
            { name: "Cyan", type: "process", tint: 50 },
            { name: "Cyan", type: "process", tint: 50 },
            { name: "SpotA", type: "spot", tint: 100 },
          ],
        },
        NullSkipMix: {
          kind: "mixed-ink",
          components: [
            null as unknown as { name: string; type: "spot"; tint: number },
            { name: "SpotA", type: "spot", tint: 100 },
          ],
        },
      });

      // Duplicate process component -> _hasValidMixedInkStructure returns false,
      // matching duplicate spot component semantics (_resolvesToNone -> transparent / kind: "none" / zero CMYK / isSpot: false)
      expect(resolver.isSpot("DupProcMix")).toBe(false);
      expect(resolver.getCSSColor("DupProcMix")).toBe("transparent");
      expect(resolver.get("DupProcMix")).toEqual({ c: 0, m: 0, y: 0, k: 0 });
      const dupSpec = resolver.getPrintColorSpec("DupProcMix");
      expect(dupSpec.kind).toBe("none");

      // WU-P18-01 compatibility: non-plain null element is still skipped safely without crashing
      expect(resolver.isSpot("NullSkipMix")).toBe(false);
      expect(() => resolver.getPrintColorSpec("NullSkipMix")).not.toThrow();
      expect(() => resolver.getCSSColor("NullSkipMix")).not.toThrow();
    });
  });

  describe("Patch 67 — Public Contract Matrix (P67-M-A, B, D)", () => {
    it("P67-M-A (C-10): text/rule/shape print SSOTs handle 'default', padded ' default ', '[None]', and custom padded exact-match", () => {
      const resolver = new ColorResolver();
      resolver.init({
        Brand: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: "Brand" },
      });

      for (const variant of ["default", " default ", "\tdefault\n", "", "   "]) {
        expect(normalizeTextPrintColorName(variant)).toBe("[Black]");
        const spec = resolveTextPrintColorSpec(resolver, variant);
        expect(spec?.kind).toBe("process");
        expect(resolveTextPrintCmyk(resolver, variant)).toEqual({ c: 0, m: 0, y: 0, k: 255 });
      }
      // Custom whitespace-padded key preserves WU-P58-04 exact-match
      expect(normalizeTextPrintColorName(" Brand ")).toBe(" Brand ");
      expect(resolveTextPrintColorSpec(resolver, " Brand ")?.kind).toBe("process");
      expect(resolveTextPrintColorSpec(resolver, "Brand")?.kind).toBe("spot");
    });

    it("P67-M-B (C-04): zero-ink devicen suppresses overprint/overprintMode while preserving explicit knockout", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: "SpotA" },
        ZeroMix: {
          kind: "mixed-ink",
          components: [
            { name: "Cyan", type: "process", tint: 0 },
            { name: "SpotA", type: "spot", tint: 0 },
          ],
        },
        ActiveMix: {
          kind: "mixed-ink",
          components: [
            { name: "Cyan", type: "process", tint: 20 },
            { name: "SpotA", type: "spot", tint: 50 },
          ],
        },
      });

      const zeroDirect = resolver.getPrintColorSpec("ZeroMix", { overprint: true });
      expect(zeroDirect.kind).toBe("devicen");
      expect(isZeroInkPrintColorSpec(zeroDirect)).toBe(true);
      if (zeroDirect.kind === "devicen") {
        expect(zeroDirect.overprint).toBeUndefined();
        expect(zeroDirect.overprintMode).toBeUndefined();
      }

      const zeroLocal = resolver.getPrintColorSpec("ActiveMix", { tint: 0, overprint: true });
      expect(zeroLocal.kind).toBe("devicen");
      expect(isZeroInkPrintColorSpec(zeroLocal)).toBe(true);
      if (zeroLocal.kind === "devicen") {
        expect(zeroLocal.overprint).toBeUndefined();
        expect(zeroLocal.overprintMode).toBeUndefined();
      }

      // Explicit knockout (overprint: false) is preserved
      const zeroKnockout = resolver.getPrintColorSpec("ZeroMix", { overprint: false });
      expect(zeroKnockout.kind).toBe("devicen");
      if (zeroKnockout.kind === "devicen") {
        expect(zeroKnockout.overprint).toBe(false);
      }

      // With inkManager override path
      const zeroOverride = resolver.getPrintColorSpec("ZeroMix", {
        overprint: true,
        applyInkManagerOverrides: true,
        inkManager: { inks: { SpotA: { solidity: 0.7 } } },
      });
      expect(zeroOverride.kind).toBe("devicen");
      if (zeroOverride.kind === "devicen") {
        expect(zeroOverride.overprint).toBeUndefined();
        expect(zeroOverride.overprintMode).toBeUndefined();
      }
    });

    it("P67-M-D (C-01, C-02): alias chain resolves convertToProcess and inkType with canonical target precedence", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: "SpotA", inkType: "normal" },
        SpotB: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 255, m: 0, y: 0, k: 0 }, spotName: "SpotB", inkType: "normal" },
        SpotC: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 0, y: 255, k: 0 }, spotName: "SpotC" },
      });

      // (1) SpotA(true) -> SpotB(false): canonical false wins
      const res1 = resolver.getPrintColorSpec("SpotA", {
        applyInkManagerOverrides: true,
        inkManager: {
          inks: {
            SpotA: { aliasTo: "SpotB", convertToProcess: true, inkType: "transparent" },
            SpotB: { convertToProcess: false, inkType: "opaque" },
          },
        },
      });
      expect(res1.kind).toBe("spot");
      if (res1.kind === "spot") {
        expect(res1.spotName).toBe("SpotB");
        expect(res1.inkType).toBe("opaque");
      }

      // (2) allSpotsToProcess: true still forces process conversion globally
      const res2 = resolver.getPrintColorSpec("SpotA", {
        applyInkManagerOverrides: true,
        inkManager: {
          allSpotsToProcess: true,
          inks: {
            SpotA: { aliasTo: "SpotB", convertToProcess: true },
            SpotB: { convertToProcess: false },
          },
        },
      });
      expect(res2.kind).toBe("process");

      // (3) SpotA -> SpotB(true) -> SpotC(no override): ancestor true propagates
      const res3 = resolver.getPrintColorSpec("SpotA", {
        applyInkManagerOverrides: true,
        inkManager: {
          inks: {
            SpotA: { aliasTo: "SpotB" },
            SpotB: { aliasTo: "SpotC", convertToProcess: true },
            SpotC: {},
          },
        },
      });
      expect(res3.kind).toBe("process");
    });
  });

  describe("Patch 68 — Public Contract Matrix (P68-M-A..E)", () => {
    it("P68-M-A (table-engine print): skips [None], padded [None], default, and padded default borderEdges while keeping '' as [Black]", () => {
      const colorEng = ColorRegistryEngineImpl.create();
      colorEng.init({
        ...createDefaultSystemSwatches(),
        SpotA: makeSpot("SpotA"),
      });
      const fontEng = FontLoaderEngineImpl.create();
      const pageData = {
        id: "p68-table-page",
        width: 210,
        height: 297,
        paddingTop: 10,
        paddingBottom: 10,
        paddingLeft: 10,
        paddingRight: 10,
        columns: 1,
        gap: 0,
        paragraphStyle: {},
        textStyle: {},
        children: [
          {
            type: "frame",
            id: "f-p68a",
            position: "absolute",
            left: 10,
            top: 10,
            width: 60,
            height: 20,
            children: {
              type: "table",
              id: "tbl-p68a",
              colWidths: [60],
              borders: {
                h: [
                  [{ width: 0.5, style: "solid", color: "[None]" }],
                  [{ width: 0.5, style: "solid", color: "default" }],
                ],
                v: [[
                  { width: 0.5, style: "solid", color: " [None] " },
                  { width: 0.5, style: "solid", color: " default " },
                ]],
              },
              children: [
                {
                  type: "tr",
                  id: "r1",
                  height: 20,
                  heightMode: "exact",
                  children: [{ type: "td", id: "c1", children: [] }],
                },
              ],
            },
          },
          {
            type: "frame",
            id: "f-p68a-valid",
            position: "absolute",
            left: 10,
            top: 40,
            width: 60,
            height: 20,
            children: {
              type: "table",
              id: "tbl-p68a-valid",
              colWidths: [60],
              borders: {
                h: [
                  [{ width: 0.5, style: "solid", color: "" }],
                  [{ width: 0.5, style: "solid", color: "SpotA" }],
                ],
                v: [[
                  { width: 0, style: "solid", color: "[None]" },
                  { width: 0, style: "solid", color: "[None]" },
                ]],
              },
              children: [
                {
                  type: "tr",
                  id: "r2",
                  height: 20,
                  heightMode: "exact",
                  children: [{ type: "td", id: "c2", children: [] }],
                },
              ],
            },
          },
        ],
      };
      const docEng = DocumentEngine.create(makeMinimalDoc({ pages: [pageData as never] }), fontEng, colorEng);
      const pe = PageEngine.create(pageData as never, fontEng, colorEng, 96 / 25.4);
      pe.layout(pageData.children as never);
      docEng.adoptPageEngines([pe]);
      docEng.layout();

      const skippedTable = pe.printPostData.find((it) => it.data.id === "tbl-p68a");
      expect(skippedTable?.borderEdges?.length ?? 0).toBe(0);

      const validTable = pe.printPostData.find((it) => it.data.id === "tbl-p68a-valid");
      expect(validTable?.borderEdges?.length).toBe(2);
    });

    it("P68-M-B: resolveTextPrintCmyk and resolveTextPrintColorSpec converge even with non-Black fallback", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: "SpotA" },
      });
      const nonBlackFallback = { c: 0, m: 255, y: 255, k: 0 };

      for (const variant of ["", "   ", "default", " default ", "[Black]"]) {
        expect(resolveTextPrintCmyk(resolver, variant, nonBlackFallback)).toEqual({ c: 0, m: 0, y: 0, k: 255 });
        const spec = resolveTextPrintColorSpec(resolver, variant);
        expect(spec?.kind).toBe("process");
        if (spec?.kind === "process") {
          expect(spec.cmyk).toEqual({ c: 0, m: 0, y: 0, k: 255 });
        }
      }
      expect(resolveTextPrintCmyk(resolver, "SpotA", nonBlackFallback)).toEqual({ c: 0, m: 255, y: 0, k: 0 });
      expect(resolveTextPrintColorSpec(resolver, "SpotA")?.kind).toBe("spot");

      // Unready registry falls back to non-Black fallback
      expect(resolveTextPrintCmyk(undefined, "default", nonBlackFallback)).toEqual(nonBlackFallback);
      expect(resolveTextPrintCmyk({ ready: false, get: resolver.get.bind(resolver) }, "", nonBlackFallback)).toEqual(nonBlackFallback);
    });

    it("P68-M-C: isZeroInkPrintColorSpec guards NaN/negative/0 while preserving spot/registration tint 0, and decomposeProcessSwatch clamps Infinity", () => {
      expect(isZeroInkPrintColorSpec({ kind: "process", cmyk: { c: Number.NaN, m: -1, y: 0, k: 0 } })).toBe(true);
      expect(isZeroInkPrintColorSpec({ kind: "process", cmyk: { c: 0, m: 0, y: 0, k: 0 } })).toBe(true);
      expect(isZeroInkPrintColorSpec({ kind: "process", cmyk: { c: 0, m: 0, y: 0, k: 1 } })).toBe(false);
      expect(isZeroInkPrintColorSpec({ kind: "devicen", colorants: [{ name: "SpotA", type: "spot", tint: Number.NaN }] })).toBe(true);
      expect(isZeroInkPrintColorSpec({ kind: "devicen", colorants: [{ name: "SpotA", type: "spot", tint: -5 }] })).toBe(true);
      expect(isZeroInkPrintColorSpec({ kind: "devicen", colorants: [] })).toBe(true);
      expect(isZeroInkPrintColorSpec({ kind: "devicen", colorants: [{ name: "SpotA", type: "spot", tint: 1 }] })).toBe(false);
      // Spot and registration keep false per WU-P59-02
      expect(isZeroInkPrintColorSpec({ kind: "spot", spotName: "SpotA", tint: 0, alternate: { model: "cmyk", cmyk: { c: 0, m: 0, y: 0, k: 255 } } })).toBe(false);
      expect(isZeroInkPrintColorSpec({ kind: "registration", tint: 0 })).toBe(false);

      // decomposeProcessSwatch clamps Infinity channel and Infinity componentTint
      const decomposed = decomposeProcessSwatch(
        { kind: "base", colorType: "process", colorModel: "cmyk", cmyk: { c: Number.POSITIVE_INFINITY, m: Number.NaN, y: -10, k: 127.5 } },
        Number.POSITIVE_INFINITY,
      );
      for (const comp of decomposed) {
        expect(Number.isFinite(comp.tint)).toBe(true);
        expect(comp.tint).toBeGreaterThanOrEqual(0);
        expect(comp.tint).toBeLessThanOrEqual(100);
      }

      // cmykToRgb with NaN does not produce NaN via clamp01
      const rgb = cmykToRgb({ c: Number.NaN, m: 0, y: 0, k: 0 });
      expect(Number.isFinite(rgb.r) && Number.isFinite(rgb.g) && Number.isFinite(rgb.b)).toBe(true);
    });

    it("P68-M-D: @throws-free entrypoints handle null/primitives/arrays/throwing getters and sanitize malformed arrays", () => {
      const badValues: unknown[] = [null, undefined, 123, "x", []];
      for (const bad of badValues) {
        expect(() => normalizeDocumentData(bad as never)).not.toThrow();
        expect(isLegacyDocumentData(bad as never)).toBe(false);
        expect(() => normalizeBookData(bad as never)).not.toThrow();
        expect(resolveBookStyleSourceId(bad as never)).toBeNull();
      }

      const throwingDoc: Record<string, unknown> = { id: "t-lockups", pages: [] };
      Object.defineProperty(throwingDoc, "lockups", {
        enumerable: true,
        get() {
          throw new Error("lockups boom");
        },
      });
      expect(() => normalizeDocumentData(throwingDoc as never)).not.toThrow();
      expect(() => isLegacyDocumentData(throwingDoc as never)).not.toThrow();

      const throwingBook: Record<string, unknown> = { documents: [] };
      Object.defineProperty(throwingBook, "id", { enumerable: true, get() { throw new Error("id boom"); } });
      Object.defineProperty(throwingBook, "documents", { enumerable: true, get() { throw new Error("docs boom"); } });
      expect(() => normalizeBookData(throwingBook as never)).not.toThrow();
      expect(resolveBookStyleSourceId(throwingBook as never)).toBeNull();

      const normalized = normalizeDocumentData(
        makeMinimalDoc({
          id: "p68-arrays",
          indexTopics: [{ levels: [123 as unknown as string] }],
          indexOptions: { levelStyleNames: [123 as unknown as string, null as unknown as string] },
          tableStories: [null as unknown as { id: string; frameIds: string[] }, { id: "ts1", frameIds: [123 as unknown as string] }],
        } as never),
      );
      expect(normalized.indexTopics).toEqual([{ levels: [""] }]);
      expect(normalized.indexOptions).toBeUndefined();
      expect(normalized.tableStories).toBeUndefined();
    });

    it("P68-M-E (normalizeInkManager): drops NFD aliasTo referencing a dropped NFC swatch", () => {
      const nfc = "Caf\u00e9";
      const nfd = nfc.normalize("NFD");
      const norm = normalizeDocumentData(
        makeMinimalDoc({
          id: "p68-norm-ink",
          colors: {
            [nfc]: { kind: "base", colorType: "process", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 } },
            SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 255, m: 0, y: 0, k: 0 }, spotName: "SpotA" },
          },
          inkManager: {
            inks: {
              SpotA: { aliasTo: nfd, solidity: 0.7 },
            },
          },
        }),
      );
      expect(norm.inkManager?.inks?.SpotA?.aliasTo).toBeUndefined();
      expect(norm.inkManager?.inks?.SpotA?.solidity).toBe(0.7);
    });
  });

  describe("Patch 69 — Public Contract Matrix (P69-M-E, F)", () => {
    it("P69-M-E (WU-P69-05): isZeroInkPrintColorSpec and lockup-data tolerate null/malformed/sparse inputs", async () => {
      const { collectFrameLocations, readParentChildOrder, rewritePages, reorderChildrenByOrder } = await import(
        "@/types/layout/lockup-data"
      );
      expect(isZeroInkPrintColorSpec(null as never)).toBe(false);
      expect(isZeroInkPrintColorSpec({ kind: "process", cmyk: null } as never)).toBe(false);
      expect(isZeroInkPrintColorSpec({ kind: "devicen", colorants: "bad" } as never)).toBe(false);
      expect(isZeroInkPrintColorSpec({ kind: "devicen", colorants: [null] } as never)).toBe(false);

      expect(() => collectFrameLocations(null as never)).not.toThrow();
      expect(collectFrameLocations(null as never).size).toBe(0);
      expect(() => readParentChildOrder(null as never, new Map(), "p1")).not.toThrow();
      expect(readParentChildOrder([null] as never, new Map(), "p1")).toBeUndefined();
      expect(() => rewritePages(null as never, new Map([["f1", { type: "frame", id: "f1" } as never]]))).not.toThrow();
      expect(() => reorderChildrenByOrder(null as never, "p1", ["a"])).not.toThrow();
      expect(() => reorderChildrenByOrder([null] as never, "p1", null as never)).not.toThrow();
    });

    it("P69-M-F (WU-P69-07): normalizeDocumentData avoids undefined own-keys and handles sparse arrays densely", () => {
      const docWithoutOptionalKeys = { id: "p69-no-undef", pages: [] };
      const normalized = normalizeDocumentData(docWithoutOptionalKeys as never);
      expect(Object.prototype.hasOwnProperty.call(normalized, "textStyle")).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(normalized, "footnoteOptions")).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(normalized, "endnoteOptions")).toBe(false);

      const sparseSortBy = new Array<string | undefined>(3);
      sparseSortBy[1] = "mid";
      const sparseLevelStyles = new Array<string | undefined>(3);
      sparseLevelStyles[1] = "H1";
      const sparseNormalized = normalizeDocumentData(
        makeMinimalDoc({
          id: "p69-sparse",
          indexTopics: [{ levels: ["A"], sortBy: sparseSortBy as never }],
          indexOptions: { levelStyleNames: sparseLevelStyles as never },
        } as never),
      );
      expect(sparseNormalized.indexTopics?.[0]?.sortBy).toEqual([undefined, "mid"]);
      expect(sparseNormalized.indexOptions?.levelStyleNames).toEqual([undefined, "H1", undefined]);
    });
  });

  describe("Patch 69.1 — Public Contract Matrix (P69.1-M-A..E)", () => {
    it("P69.1-M-A (R1): mapDenseWithChange densifies hole-only and mixed sparse arrays while preserving dense identity", async () => {
      const { mapDenseWithChange } = await import("./dense-array");
      const holeOnly = new Array<number>(2);
      const { items: r1Items, changed: r1Changed } = mapDenseWithChange(holeOnly, (v) => v);
      expect(r1Changed).toBe(true);
      expect(r1Items).not.toBe(holeOnly);
      expect(0 in r1Items && 1 in r1Items).toBe(true);

      const dense = [1, 2, 3];
      const r2 = mapDenseWithChange(dense, (v) => v);
      expect(r2.changed).toBe(false);

      // Hole-only pages array normalized densely in normalizeDocumentData
      const sparsePages = new Array<never>(2);
      const norm = normalizeDocumentData({ id: "p691-sparse-pages", pages: sparsePages } as never);
      expect(norm.pages).not.toBe(sparsePages);
    });

    it("P69.1-M-B (R2): blocks __proto__/constructor/prototype setter sinks across R2 modules", async () => {
      const { mergeCoupledTextColorLayer } = await import("./text-color-inheritance");
      const malicious = JSON.parse('{"__proto__":{"polluted691":true},"constructor":"bad","prototype":"bad","color":"SpotA"}');
      const merged = mergeCoupledTextColorLayer({}, malicious);
      expect(({} as { polluted691?: boolean }).polluted691).toBeUndefined();
      expect(Object.prototype.hasOwnProperty.call(merged, "__proto__")).toBe(false);
      expect(merged.color).toBe("SpotA");

      const badTopic = JSON.parse('{"levels":["A"],"__proto__":{"pollutedTopic":true},"constructor":"bad","custom":1}');
      const badTableStory = JSON.parse('{"id":"ts1","frameIds":["f1"],"__proto__":{"pollutedTs":true},"prototype":"bad","extra":2}');
      const norm = normalizeDocumentData(
        makeMinimalDoc({
          id: "p691-proto",
          indexTopics: [badTopic],
          tableStories: [badTableStory],
        } as never),
      );
      expect(({} as { pollutedTopic?: boolean }).pollutedTopic).toBeUndefined();
      expect(({} as { pollutedTs?: boolean }).pollutedTs).toBeUndefined();
      expect((norm.indexTopics?.[0] as Record<string, unknown>)?.custom).toBe(1);
      expect((norm.tableStories?.[0] as unknown as Record<string, unknown>)?.extra).toBe(2);
    });

    it("P69.1-M-C (R3): preserves padded custom swatch names while normalizing reserved names and blanks", async () => {
      const { resolveInheritedSlotPaint, resolveTextRunPaint, resolveTextDecorationPaint } = await import(
        "./text-color-inheritance"
      );
      const { resolveLineStyle } = await import("./line-geometry");

      expect(resolveInheritedSlotPaint(" Brand Red ", 50, undefined, undefined).name).toBe(" Brand Red ");
      expect(resolveInheritedSlotPaint("  [Black]  ", undefined, undefined, undefined).name).toBe("[Black]");
      expect(resolveInheritedSlotPaint("   ", undefined, undefined, { name: "Parent", tint: 100 }).name).toBe("Parent");

      expect(resolveTextRunPaint({ color: " Brand Red " }, undefined, {}, "color").name).toBe(" Brand Red ");
      expect(resolveTextRunPaint({ outlineColor: " Brand Outline " }, undefined, {}, "outline").name).toBe(
        " Brand Outline ",
      );
      expect(resolveTextRunPaint({ color: "  [None] " }, undefined, {}, "color").name).toBe("[None]");

      expect(resolveTextDecorationPaint({ underlineColor: " Brand Deco " }, undefined, {}, "underline").name).toBe(
        " Brand Deco ",
      );
      expect(resolveTextDecorationPaint({ underlineColor: "  default  " }, undefined, {}, "underline").name).toBe(
        "default",
      );

      expect(resolveLineStyle({ strokeColor: " Hairline Spot " }).strokeColor).toBe(" Hairline Spot ");
      expect(resolveLineStyle({ strokeColor: "  [None] " }).strokeColor).toBe("[None]");
      expect(resolveLineStyle({ strokeColor: "   " }).strokeColor).toBe("black");
    });

    it("P69.1-M-E (throws-free): pruneOrphanedLongDocEntries and resolveLineStyle tolerate malformed inputs", async () => {
      const { pruneOrphanedLongDocEntries } = await import("./document-cleanup");
      const { resolveLineStyle } = await import("./line-geometry");
      for (const bad of [null, undefined, 0, "", true, { pages: [null, 123] }]) {
        expect(() => pruneOrphanedLongDocEntries(bad as never)).not.toThrow();
        expect(() => resolveLineStyle(bad as never)).not.toThrow();
      }
    });
  });

  describe("Patch 69.2 — Public Contract Matrix (P69.2-M-A..E)", () => {
    it("P69.2-M-A (R1): sparse hole+valid mixed arrays densify across normalizeDocumentData, lockup-data, book-sync, and color-references", async () => {
      const { rewritePages } = await import("@/types/layout/lockup-data");
      const { replaceColorInDocumentData } = await import("./color-references");

      // 1) normalizeDocumentData: hole + valid page + nested sparse table borders/children
      const validPage = { width: 210, height: 297, columns: 1, gap: 0, children: [] };
      const sparseMixedPages = new Array<typeof validPage>(2);
      sparseMixedPages[1] = validPage;
      const sparseRow = new Array<unknown>(2);
      const sparseH = new Array<unknown>(2);
      sparseH[1] = sparseRow;
      const norm = normalizeDocumentData({
        id: "p692-sparse-nested",
        pages: sparseMixedPages,
        tableStories: [
          {
            id: "ts1",
            frameIds: ["f1"],
            table: {
              type: "table",
              borders: { h: sparseH, v: [] },
              children: [],
            },
          },
        ],
      } as never);
      expect(norm.pages).not.toBe(sparseMixedPages);
      expect(norm.pages.length).toBe(1);
      expect(0 in norm.pages).toBe(true);
      const hOut = (norm.tableStories?.[0] as unknown as { table: { borders: { h: unknown[] } } })?.table?.borders?.h;
      expect(hOut).not.toBe(sparseH);
      expect(0 in hOut && 1 in hOut).toBe(true);
      expect(0 in (hOut[1] as unknown[]) && 1 in (hOut[1] as unknown[])).toBe(true);

      // 2) lockup-data: rewritePages densifies sparse pages and children
      const rwInput = new Array<typeof validPage>(2);
      rwInput[1] = validPage;
      const rwOut = rewritePages(rwInput as never, new Map([["f1", { type: "frame", id: "f1" } as never]]));
      expect(rwOut).not.toBe(rwInput);
      expect(0 in rwOut && 1 in rwOut).toBe(true);

      // 3) color-references: replaceColorInDocumentData with sparse mixed-ink components
      const sparseComps = new Array<{ type: "spot"; name: string; tint: number }>(2);
      sparseComps[1] = { type: "spot", name: "SpotA", tint: 50 };
      const docForReplace = makeMinimalDoc({
        id: "p692-color-ref",
        colors: {
          SpotA: makeSpot("SpotA"),
          SpotB: makeSpot("SpotB"),
          Mix1: { kind: "mixed-ink", components: sparseComps } as never,
        },
      });
      expect(() => replaceColorInDocumentData(docForReplace, "SpotA", "SpotB")).not.toThrow();

      // 4) book-sync: synchronizeBookDocument densifies sparse mixed-ink components via remapSwatchColorRefs
      const { synchronizeBookDocument } = await import("./book-sync");
      const nfc = "Caf\u00e9";
      const nfd = nfc.normalize("NFD");
      const sparseSyncComps = new Array<{ type: "spot"; name: string; tint: number }>(2);
      sparseSyncComps[1] = { type: "spot", name: nfd, tint: 50 };
      const srcBook = makeMinimalDoc({
        id: "p692-bs-src",
        colors: {
          [nfc]: makeSpot(nfc),
          MixSync: { kind: "mixed-ink", components: sparseSyncComps } as never,
        },
      });
      const tgtBook = makeMinimalDoc({
        id: "p692-bs-tgt",
        colors: {
          [nfd]: makeSpot(nfd),
        },
      });
      const { document: syncedDoc } = synchronizeBookDocument(srcBook, tgtBook, { colors: true });
      const syncedComps = (syncedDoc.colors?.MixSync as { components?: unknown[] } | undefined)?.components;
      expect(Array.isArray(syncedComps)).toBe(true);
      expect(syncedComps).not.toBe(sparseSyncComps);
      expect(0 in syncedComps! && 1 in syncedComps!).toBe(true);
    });

    it("P69.2-M-B (R2): isPrototypePollutionKey blocks pollution keys while preserving non-swatch 'default' IDs and keys", async () => {
      const { isPrototypePollutionKey, isForbiddenSwatchKey } = await import("./color-resolver");
      const { applyTextReplacements } = await import("./layout-document");
      const { resolveNamedStyle } = await import("./style-resolver");
      const { mergeCoupledTextColorLayer } = await import("./text-color-inheritance");

      expect(isPrototypePollutionKey("__proto__")).toBe(true);
      expect(isPrototypePollutionKey("constructor")).toBe(true);
      expect(isPrototypePollutionKey("prototype")).toBe(true);
      expect(isPrototypePollutionKey("default")).toBe(false);
      expect(isForbiddenSwatchKey("default")).toBe(true);
      expect(isForbiddenSwatchKey(" default ")).toBe(true);

      // layout-document applyTextReplacements
      const poisonedFrame = JSON.parse('{"type":"frame","id":"default","__proto__":{"polluted692":true},"constructor":"x","content":"hi"}');
      applyTextReplacements([poisonedFrame], { hi: "bye" });
      expect(({} as { polluted692?: boolean }).polluted692).toBeUndefined();
      expect(poisonedFrame.id).toBe("default");

      // style-resolver resolveNamedStyle
      const poisonedStyle = JSON.parse('{"name":"s1","type":"character","textStyle":{"default":1,"__proto__":{"pollutedStyle692":true},"fontSize":12}}');
      const resolved = resolveNamedStyle("s1", [poisonedStyle], "character");
      expect(({} as { pollutedStyle692?: boolean }).pollutedStyle692).toBeUndefined();
      expect((resolved?.textStyle as Record<string, unknown>)?.default).toBe(1);
      expect(resolved?.textStyle?.fontSize).toBe(12);

      // text-color-inheritance mergeCoupledTextColorLayer preserves non-swatch 'default'
      const poisonedLayer = JSON.parse('{"__proto__":{"pollutedLayer692":true},"default":99,"color":"SpotA"}');
      const merged = mergeCoupledTextColorLayer({}, poisonedLayer);
      expect(({} as { pollutedLayer692?: boolean }).pollutedLayer692).toBeUndefined();
      expect((merged as Record<string, unknown>).default).toBe(99);
    });

    it("P69.2-M-E (throws-free): pruneOrphanedLongDocEntries executes real body on malformed non-early-return inputs", async () => {
      const { pruneOrphanedLongDocEntries } = await import("./document-cleanup");
      const malformedDoc = {
        id: "p692-cleanup",
        pages: [null, { children: [null, { content: [null] }] }],
        footnotes: [null, { id: "fn1" }],
        endnotes: [123],
        indexMarkers: ["bad"],
        crossReferences: [null],
      };
      expect(() => pruneOrphanedLongDocEntries(malformedDoc as never)).not.toThrow();
      const out = pruneOrphanedLongDocEntries(malformedDoc as never) as Record<string, unknown>;
      expect(out).toBeDefined();
    });
  });

  describe("Patch 70 — Public Contract Matrix (P70-M-A..F)", () => {
    it("P70-M-A (T2-01): normalizePlacedSpotInks / collectPlacedSpotPlateKeys / countSwatchReferences / findUnusedSwatches / ImageEngine tolerate malformed inputs", async () => {
      const { normalizePlacedSpotInks, collectPlacedSpotPlateKeys } = await import("./document-normalize");
      const { countSwatchReferences, findUnusedSwatches } = await import("./color-references");
      const { ImageEngine } = await import("./image-engine");

      const validEntry = {
        spotName: "PANTONE 185 C",
        alternate: { model: "cmyk" as const, cmyk: { c: 0, m: 255, y: 200, k: 0 } },
        sourceFormat: "pdf" as const,
      };
      const sparseWithNull = new Array<unknown>(3);
      sparseWithNull[1] = null;
      sparseWithNull[2] = validEntry;
      const throwingItem = Object.defineProperty({}, "spotName", {
        enumerable: true,
        get() {
          throw new Error("boom:spotName");
        },
      });
      const badInputs: unknown[] = [
        123,
        {},
        "bad",
        null,
        [],
        [null, undefined, 42, { spotName: "  " }, { spotName: "All" }, { spotName: "Cyan" }, throwingItem],
      ];
      for (const bad of badInputs) {
        expect(() => normalizePlacedSpotInks(bad)).not.toThrow();
        expect(normalizePlacedSpotInks(bad)).toBeUndefined();
        const set = new Set<string>();
        expect(() => collectPlacedSpotPlateKeys(bad, set)).not.toThrow();
        expect(set.size).toBe(0);
      }

      const normSparse = normalizePlacedSpotInks(sparseWithNull);
      expect(normSparse).toHaveLength(1);
      expect(normSparse?.[0]?.spotName).toBe("PANTONE 185 C");

      const docWithBadPlaced = makeMinimalDoc({
        id: "p70-placed",
        colors: {
          "PANTONE 185 C": { ...makeSpot("PANTONE 185 C"), linkedExternal: true } as never,
        },
        pages: [
          {
            width: 210,
            height: 297,
            columns: 1,
            gap: 0,
            children: [
              {
                type: "frame",
                id: "f1",
                children: { type: "image", id: "i1", url: "a.pdf", width: 10, height: 10, placedSpotInks: "bad" },
              },
            ],
          } as never,
        ],
      });
      expect(() => countSwatchReferences(docWithBadPlaced, "PANTONE 185 C")).not.toThrow();
      expect(() => findUnusedSwatches(docWithBadPlaced)).not.toThrow();

      const imgEng = ImageEngine.create({
        url: "a.pdf",
        x: 0,
        y: 0,
        width: 10,
        height: 10,
        dpi: 300,
        textWrapOffset: 0,
        textWrapMode: "none",
        objectFit: "contain",
        placedSpotInks: "bad" as never,
      });
      expect(imgEng.extractData.placedSpotInks).toBeUndefined();
    });

    it("P70-M-B (T1-01): breakInkAliasCycles and breakPlateAliasCycles tolerate throwing aliasTo in Pass 1 and Pass 2", async () => {
      const { breakInkAliasCycles, remapInkOverridesMap } = await import("./ink-alias");
      const { breakPlateAliasCycles, safeReadAliasTo } = await import("./color-resolver");

      const throwingCanon: Record<string, unknown> = { solidity: 0.5 };
      Object.defineProperty(throwingCanon, "aliasTo", {
        enumerable: true,
        get() {
          throw new Error("boom:canon-aliasTo");
        },
      });
      expect(safeReadAliasTo(throwingCanon)).toBeUndefined();
      const map = new Map<string, { aliasTo?: string }>([["spota", throwingCanon as { aliasTo?: string }]]);
      expect(() => breakPlateAliasCycles(map)).not.toThrow();

      const inks = {
        SpotA: throwingCanon,
        SpotB: { aliasTo: "SpotC" },
        SpotC: { aliasTo: "SpotB" },
      };
      expect(() => breakInkAliasCycles(inks as never)).not.toThrow();
      expect(inks.SpotC.aliasTo).toBeUndefined();

      expect(() =>
        remapInkOverridesMap({ SpotA: throwingCanon }, (k) => k, { isEntryValid: () => true }),
      ).not.toThrow();
    });

    it("P70-M-C (T1-02, T1-04): ColorResolver.getSwatch densifies sparse components and _resolveSpotBaseAndTint snapshots once", async () => {
      const resolver = new ColorResolver();
      const sparseComps = new Array<unknown>(2);
      sparseComps[1] = { type: "spot", name: "SpotA", tint: 50 };
      let reads = 0;
      const toctouSwatch: Record<string, unknown> = {
        kind: "base",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "SpotToctou",
      };
      Object.defineProperty(toctouSwatch, "colorType", {
        enumerable: true,
        get() {
          reads += 1;
          return reads <= 2 ? "spot" : "process";
        },
      });
      resolver.init({
        SpotA: makeSpot("SpotA"),
        SpotToctou: toctouSwatch as never,
        SparseMix: { kind: "mixed-ink", components: sparseComps } as never,
        ToctouMix: { kind: "mixed-ink", components: [{ type: "spot", name: "SpotToctou", tint: 50 }] } as never,
      });

      const sparseSnap = resolver.getSwatch("SparseMix") as { components?: unknown[] } | undefined;
      expect(Array.isArray(sparseSnap?.components)).toBe(true);
      expect(0 in sparseSnap!.components! && 1 in sparseSnap!.components!).toBe(true);
      expect(resolver.getPrintColorSpec("SparseMix")).toEqual({ kind: "none" });
      expect(() => resolver.getPrintColorSpec("ToctouMix")).not.toThrow();
    });

    it("P70-M-E (T1-06): resolveLineStyle matches normalizeLineStyle for strokeTint:null and geometry guards NaN", async () => {
      const {
        resolveLineStyle,
        normalizeLineStyle,
        computeLineDashArray,
        computeDoubleLineMetrics,
        computeArrowheadGeometry,
      } = await import("./line-geometry");
      expect(resolveLineStyle({ strokeTint: null as never }).strokeTint).toBeUndefined();
      expect(normalizeLineStyle({ strokeTint: null as never })?.strokeTint).toBeUndefined();

      const dash = computeLineDashArray("dashed", Number.NaN);
      expect(dash.every(Number.isFinite)).toBe(true);
      const dbl = computeDoubleLineMetrics(Number.NaN);
      expect(Number.isFinite(dbl.bandWidth) && Number.isFinite(dbl.offset)).toBe(true);
      expect(computeArrowheadGeometry("triangle", Number.NaN, Number.NaN, Number.NaN, 0, 1)).toBeNull();
      const arrow = computeArrowheadGeometry("triangle", Number.NaN, Number.NaN, 10, 5, 1);
      expect(arrow).not.toBeNull();
    });

    it("P70.1 (WU-P70.1-01/02/04): safeShallowClonePlainRecord guards alternate/solidity/frozen/fallback throwing getters and P70-M-F footnoteRule parity", async () => {
      const { normalizePlacedSpotInks, arePlacedSpotInksEqual } = await import("./document-normalize");
      const { breakInkAliasCycles, remapInkOverridesMap } = await import("./ink-alias");
      const { buildFootnotePrintParts } = await import("./paragraph-print");
      const { buildTextFrameDrawList } = await import("./paragraph-canvas");

      // P70-R1a: throwing getter inside alternate
      const throwingAlt: Record<string, unknown> = { model: "cmyk" };
      Object.defineProperty(throwingAlt, "cmyk", {
        enumerable: true,
        get() {
          throw new Error("boom:alt-cmyk");
        },
      });
      const normAlt = normalizePlacedSpotInks([{ spotName: "SpotA", alternate: throwingAlt }]);
      expect(normAlt).toEqual([{ spotName: "SpotA" }]);

      // P70-R1b: throwing getter on solidity in normalizeDocumentData + arePlacedSpotInksEqual
      const throwingInk: Record<string, unknown> = { spotName: "SpotA" };
      Object.defineProperty(throwingInk, "solidity", {
        enumerable: true,
        get() {
          throw new Error("boom:solidity");
        },
      });
      expect(arePlacedSpotInksEqual([throwingInk], [{ spotName: "SpotA" } as never])).toBe(false);
      expect(arePlacedSpotInksEqual(undefined, undefined)).toBe(true);
      expect(() =>
        normalizeDocumentData(
          makeMinimalDoc({
            id: "p701-throwing-ink",
            pages: [
              {
                width: 210,
                height: 297,
                columns: 1,
                gap: 0,
                children: [
                  {
                    type: "frame",
                    id: "f1",
                    children: { type: "image", id: "i1", url: "a.pdf", width: 10, height: 10, placedSpotInks: [throwingInk] },
                  },
                ],
              } as never,
            ],
          }),
        ),
      ).not.toThrow();

      // P70-R1c: frozen 2-cycle entry with separate enumerable throwing getter
      const frozenThrowingA: Record<string, unknown> = { aliasTo: "SpotB" };
      Object.defineProperty(frozenThrowingA, "solidity", {
        enumerable: true,
        get() {
          throw new Error("boom:frozen-solidity");
        },
      });
      const frozenThrowingB: Record<string, unknown> = { aliasTo: "SpotA" };
      Object.defineProperty(frozenThrowingB, "solidity", {
        enumerable: true,
        get() {
          throw new Error("boom:frozen-solidity-b");
        },
      });
      const inks: Record<string, { aliasTo?: string }> = {
        SpotA: Object.freeze(frozenThrowingA) as { aliasTo?: string },
        SpotB: Object.freeze(frozenThrowingB) as { aliasTo?: string },
      };
      expect(() => breakInkAliasCycles(inks)).not.toThrow();
      expect(inks.SpotB?.aliasTo).toBeUndefined();

      // P70-R1d: remapInkOverridesMap preserveInvalidSurvivingFallback with throwing getter
      const throwingOverride: Record<string, unknown> = {};
      Object.defineProperty(throwingOverride, "aliasTo", {
        enumerable: true,
        get() {
          throw new Error("boom:override-aliasTo");
        },
      });
      expect(() =>
        remapInkOverridesMap({ SpotA: throwingOverride }, (k) => k, {
          isEntryValid: () => false,
          preserveInvalidSurvivingFallback: true,
        }),
      ).not.toThrow();

      // P70-M-F: Print vs Canvas footnoteRule skip parity for [None], padded [None], default
      const resolver = new ColorResolver();
      resolver.init({ SpotRed: makeSpot("SpotRed") });
      const makeRuleArea = (colorName: string) => ({
        columnIndex: 0,
        rule: { xMm: 0, yMm: 0, widthMm: 10, weightMm: 0.5, style: "solid" as const, colorName, tint: 100 },
        blocks: [],
      });
      for (const skipColor of ["[None]", " [None] ", "default"]) {
        const printParts = buildFootnotePrintParts({
          glyphAreas: [makeRuleArea(skipColor)] as never,
          absLeftMm: 0,
          absTopMm: 0,
          absTransform: undefined,
          colorRegistry: resolver as never,
          fontLoader: { getFontFamily: () => "sans-serif" },
          fnEffText: {},
          frameEffectiveText: {},
          widthRatio: 1,
          spaceRatio: 0.5,
        });
        expect(printParts.rules, `print skip ${JSON.stringify(skipColor)}`).toHaveLength(0);
      }
      for (const keepColor of ["", "SpotRed"]) {
        const printParts = buildFootnotePrintParts({
          glyphAreas: [makeRuleArea(keepColor)] as never,
          absLeftMm: 0,
          absTopMm: 0,
          absTransform: undefined,
          colorRegistry: resolver as never,
          fontLoader: { getFontFamily: () => "sans-serif" },
          fnEffText: {},
          frameEffectiveText: {},
          widthRatio: 1,
          spaceRatio: 0.5,
        });
        expect(printParts.rules, `print keep ${JSON.stringify(keepColor)}`).toHaveLength(1);
      }
      const fakeDrawEngine = {
        columnContents: [],
        columnWidths: [],
        gaps: [],
        inheritStyle: {},
        declaredTextStyle: {},
        effectiveTextStyle: {},
        baseLineHeight: 4,
        footnoteAreaResults: [
          {
            rule: { enabled: true, weightMm: 0.2, widthMm: 30, style: "solid", color: "[None]" },
            ruleY: 1,
            blocks: [{ footnoteId: "fn1", noteIndex: 0, lines: [] }],
          },
        ],
        data: { footnoteContext: undefined },
        resolveFootnoteEffectiveStyles: () => ({ textStyle: {}, paragraphStyle: {} }),
      };
      const drawList = buildTextFrameDrawList(fakeDrawEngine as never);
      expect(drawList.footnoteRules ?? []).toHaveLength(0);
    });
  });

  describe("Patch 71 — Public Contract Matrix (P71-M-A..F)", () => {
    it("P71-M-A (Family A): Print and Canvas footnote rules agree on non-empty glyphAreas across skip/keep/non-positive weight", async () => {
      const { buildFootnotePrintParts } = await import("./paragraph-print");
      const { buildTextFrameDrawList } = await import("./paragraph-canvas");
      const { isPositiveFiniteNumber } = await import("./color-resolver");

      expect(isPositiveFiniteNumber(0)).toBe(false);
      expect(isPositiveFiniteNumber(-1)).toBe(false);
      expect(isPositiveFiniteNumber(Number.NaN)).toBe(false);
      expect(isPositiveFiniteNumber(Number.POSITIVE_INFINITY)).toBe(false);
      expect(isPositiveFiniteNumber(0.25)).toBe(true);

      const resolver = new ColorResolver();
      resolver.init({
        SpotRed: makeSpot("SpotRed"),
      });

      const makeRuleArea = (ruleColor: string, weightMm = 0.2) => ({
        columnIndex: 0,
        xMm: 0,
        yMm: 10,
        widthMm: 50,
        heightMm: 10,
        rule: { widthMm: 30, weightMm, colorName: ruleColor, yOffsetMm: 1 },
        blocks: [],
      });

      const makeDrawEngine = (ruleColor: string, weightMm = 0.2) => ({
        columnContents: [],
        columnWidths: [],
        gaps: [],
        inheritStyle: {},
        declaredTextStyle: {},
        effectiveTextStyle: {},
        baseLineHeight: 4,
        footnoteAreaResults: [
          {
            rule: { enabled: true, weightMm, widthMm: 30, style: "solid", color: ruleColor },
            ruleY: 1,
            blocks: [{ footnoteId: "fn1", noteIndex: 0, lines: [] }],
          },
        ],
        data: { footnoteContext: undefined },
        resolveFootnoteEffectiveStyles: () => ({ textStyle: {}, paragraphStyle: {} }),
      });

      for (const color of ["[None]", " [None] ", "default", " default ", "SpotRed", ""]) {
        const printParts = buildFootnotePrintParts({
          glyphAreas: [makeRuleArea(color)] as never,
          absLeftMm: 0,
          absTopMm: 0,
          absTransform: undefined,
          colorRegistry: resolver as never,
          fontLoader: { getFontFamily: () => "sans-serif" },
          fnEffText: {},
          frameEffectiveText: {},
          widthRatio: 1,
          spaceRatio: 0.5,
        });
        const drawList = buildTextFrameDrawList(makeDrawEngine(color) as never);
        const shouldSkip = color.trim() === "[None]" || color.trim() === "default";
        expect(printParts.rules.length, `print ${JSON.stringify(color)}`).toBe(shouldSkip ? 0 : 1);
        expect((drawList.footnoteRules ?? []).length, `canvas ${JSON.stringify(color)}`).toBe(
          shouldSkip ? 0 : 1,
        );
      }

      // Non-positive / NaN / Infinity rule weights are skipped in both Print & Canvas
      for (const badWeight of [0, -0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        const printParts = buildFootnotePrintParts({
          glyphAreas: [makeRuleArea("SpotRed", badWeight)] as never,
          absLeftMm: 0,
          absTopMm: 0,
          absTransform: undefined,
          colorRegistry: resolver as never,
          fontLoader: { getFontFamily: () => "sans-serif" },
          fnEffText: {},
          frameEffectiveText: {},
          widthRatio: 1,
          spaceRatio: 0.5,
        });
        const drawList = buildTextFrameDrawList(makeDrawEngine("SpotRed", badWeight) as never);
        expect(printParts.rules, `print bad weight ${badWeight}`).toHaveLength(0);
        expect(drawList.footnoteRules ?? [], `canvas bad weight ${badWeight}`).toHaveLength(0);
      }
    });

    it("P71-M-B (Family B): safeObjectKeys/safeObjectEntries/safeReadProp and non-string guards never throw", async () => {
      const { safeObjectKeys, safeObjectEntries, safeReadProp, normalizeSpotPlateKey } = await import(
        "./color-resolver"
      );
      const { isSameInkPlate } = await import("./ink-alias");

      expect(safeObjectKeys(null)).toEqual([]);
      expect(safeObjectEntries(undefined)).toEqual([]);
      const throwingObj: Record<string, unknown> = {};
      Object.defineProperty(throwingObj, "boom", {
        enumerable: true,
        get() {
          throw new Error("getter-boom");
        },
      });
      expect(safeReadProp(throwingObj, "boom")).toBeUndefined();
      expect(() => safeObjectEntries(throwingObj)).not.toThrow();
      expect(normalizeSpotPlateKey(123 as never)).toBe("");
      expect(isSameInkPlate(null as never, "SpotA")).toBe(false);
    });

    it("P71-M-C (Family C): iterative assertNoColorSwatchCycle handles deep non-cyclic swatch chains without RangeError", async () => {
      const { synchronizeBookDocument } = await import("./book-sync");
      const deepColors: Record<string, unknown> = {
        BaseSpot: makeSpot("BaseSpot"),
      };
      let prev = "BaseSpot";
      for (let i = 0; i < 15_000; i += 1) {
        const next = `Tint_${i}`;
        deepColors[next] = { kind: "tint", parentName: prev, tint: 90 };
        prev = next;
      }
      const source = makeMinimalDoc({ id: "src-deep", colors: deepColors as never });
      const target = makeMinimalDoc({ id: "tgt-deep", colors: {} });
      expect(() => synchronizeBookDocument(source, target, { colors: true })).not.toThrow();
    });

    it("P71-M-D (Family D): line-geometry guards invalid stepDeg, negative arrowScale, and wraps rotation 180 to -180", async () => {
      const {
        computeArrowheadGeometry,
        computeTrimmedLineSegmentMm,
        constrainLineEndpointByAngle,
        endpointsToLineFrameRect,
      } = await import("./line-geometry");

      expect(computeTrimmedLineSegmentMm(Number.NaN, 1, 1)).toBeNull();
      expect(computeTrimmedLineSegmentMm(0, 0, 0)).toBeNull();
      const snapped = constrainLineEndpointByAngle({ x: 0, y: 0 }, { x: 10, y: 0 }, 0);
      expect(Number.isFinite(snapped.point.x)).toBe(true);
      expect(Number.isFinite(snapped.point.y)).toBe(true);
      const arrow = computeArrowheadGeometry("triangle", 0.5, -2, 10, 0, 1);
      expect(arrow).not.toBeNull();
      expect(arrow!.trimMm).toBeGreaterThan(0);
      const rect = endpointsToLineFrameRect({ x: 10, y: 0 }, { x: 0, y: 0 }, 0.5);
      expect(rect.rotation).toBe(-180);
    });

    it("P71-M-E (Family E): PageEngine/DocumentEngine/FrameEngine return defensive copies", async () => {
      const { FrameEngine } = await import("./frame-engine");
      const frameEng = FrameEngine.create(
        {
          id: "f-line-copy",
          x: 0,
          y: 0,
          width: 50,
          height: 1,
          shape: "line",
          lineStyle: { strokeWidth: 0.5, strokeColor: "Black" },
        } as never,
        {} as never,
      );
      const copy = frameEng.lineStyle;
      if (copy) {
        copy.strokeWidth = 99;
      }
      expect(frameEng.lineStyle?.strokeWidth).toBe(0.5);
    });

    it("P71-M-F (Family F): document-cleanup and color-references survive cyclic frame structures without stack overflow", async () => {
      const { collectReferencedInlineIds } = await import("./document-cleanup");
      const { countSwatchReferences } = await import("./color-references");
      const emptyRefs = collectReferencedInlineIds(null as never);
      expect(emptyRefs.footnoteIds.size).toBe(0);
      expect(emptyRefs.endnoteIds.size).toBe(0);
      const cyclicFrame: Record<string, unknown> = { type: "frame", id: "cyc" };
      cyclicFrame.children = [cyclicFrame];
      const cyclicDoc = makeMinimalDoc({
        id: "cyc-doc",
        pages: [{ width: 210, height: 297, columns: 1, gap: 0, children: [cyclicFrame] } as never],
      });
      expect(() => countSwatchReferences(cyclicDoc, "SpotA")).not.toThrow();
    });
  });

  describe("Patch 71.1 — Public Contract Matrix (P71.1-M-A..D)", () => {
    it("P71.1-M-A (Class 1): frame -> table -> row -> cell -> frame cycle terminates across references/normalize/cleanup", async () => {
      const { countSwatchReferences, findUnusedSwatches } = await import("./color-references");
      const { collectReferencedInlineIds } = await import("./document-cleanup");

      const frame: Record<string, unknown> = { type: "frame", id: "f-cyc" };
      const cell: Record<string, unknown> = { type: "td", children: [frame] };
      const row: Record<string, unknown> = { type: "tr", children: [cell] };
      const table: Record<string, unknown> = { type: "table", children: [row] };
      frame.children = table;

      const cyclicDoc = makeMinimalDoc({
        id: "p71-1-table-cycle",
        colors: { SpotA: makeSpot("SpotA") },
        pages: [{ width: 210, height: 297, columns: 1, gap: 0, children: [frame] } as never],
      });

      expect(() => countSwatchReferences(cyclicDoc, "SpotA")).not.toThrow();
      expect(() => findUnusedSwatches(cyclicDoc)).not.toThrow();
      expect(() => normalizeDocumentData(cyclicDoc)).not.toThrow();
      expect(() => collectReferencedInlineIds(cyclicDoc)).not.toThrow();
    });

    it("P71.1-M-B (Class 3): assertNoColorSwatchCycle tolerates throwing ownKeys Proxy", async () => {
      const { synchronizeBookDocument } = await import("./book-sync");
      const throwingColors = new Proxy({}, {
        ownKeys() {
          throw new Error("boom:ownKeys");
        },
      });
      const source = makeMinimalDoc({ id: "src-proxy", colors: throwingColors as never });
      const target = makeMinimalDoc({ id: "tgt-proxy", colors: {} });
      expect(() => synchronizeBookDocument(source, target, { colors: true })).not.toThrow();
    });

    it("P71.1-M-C (Class 3): remapInkOverridesMap reads stateful getter exactly once", async () => {
      const { remapInkOverridesMap } = await import("./ink-alias");
      let reads = 0;
      const statefulEntry: Record<string, unknown> = { solidity: 0.5 };
      Object.defineProperty(statefulEntry, "boom", {
        enumerable: true,
        get() {
          reads += 1;
          if (reads === 1) throw new Error("first-read-boom");
          return true;
        },
      });
      const out = remapInkOverridesMap(
        { SpotA: statefulEntry },
        (k) => k,
        {
          isEntryValid: () => false,
          preserveInvalidSurvivingFallback: true,
        },
      );
      expect(reads).toBe(1);
      expect(out.SpotA?.solidity).toBe(0.5);
    });

    it("P71.1-M-D (Class 2/3): sanitizeInkManagerScalars(null) and cloneInkManagerConfig/cellDiagonals isolate mutations", async () => {
      const { sanitizeInkManagerScalars } = await import("./document-normalize");

      expect(sanitizeInkManagerScalars(null as never)).toEqual({});
      const original = {
        allSpotsToProcess: false,
        inks: { SpotA: { solidity: 0.5, aliasTo: "SpotB" } },
      };
      const cloned = cloneInkManagerConfig(original as never)!;
      cloned.inks!.SpotA!.solidity = 0.99;
      expect(original.inks.SpotA.solidity).toBe(0.5);

      let inksReads = 0;
      const throwingInkManager: Record<string, unknown> = {};
      Object.defineProperty(throwingInkManager, "inks", {
        enumerable: true,
        get() {
          inksReads += 1;
          if (inksReads === 1) throw new Error("inks boom");
          return { SpotA: { solidity: 0.5 } };
        },
      });
      expect(() => normalizeDocumentData(makeMinimalDoc({
        id: "p71-1-d-throwing-inks",
        inkManager: throwingInkManager as never,
      }))).not.toThrow();
      expect(inksReads).toBe(1);

      const throwingInksProxy = new Proxy({}, {
        ownKeys() {
          throw new Error("boom:ownKeys");
        },
      });
      expect(() => normalizeDocumentData(makeMinimalDoc({
        id: "p71-1-d-proxy-inks",
        inkManager: { inks: throwingInksProxy } as never,
      }))).not.toThrow();

      const fontEng = FontLoaderEngineImpl.create();
      const colorEng = ColorRegistryEngineImpl.create();
      colorEng.init({ ...createDefaultSystemSwatches(), SpotA: makeSpot("SpotA") });
      const docEngine = DocumentEngine.create(
        makeMinimalDoc({
          id: "p71-1-d-doc-res",
          inkManager: { inks: { SpotA: { solidity: 0.5, aliasTo: "SpotB" } } },
        }),
        fontEng,
        colorEng,
      );
      const docResources = docEngine.resources.inkManager!;
      docResources.inks!.SpotA!.solidity = 0.99;
      docResources.inks!.SpotA!.aliasTo = "MUTATED";
      expect(docEngine.resources.inkManager?.inks?.SpotA?.solidity).toBe(0.5);
      expect(docEngine.resources.inkManager?.inks?.SpotA?.aliasTo).toBe("SpotB");

      const pageEngine = PageEngine.create(
        {
          id: "p71-1-d-page",
          pageNumber: 1,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [],
        } as never,
        fontEng,
        colorEng,
      );
      pageEngine.docDefaults = { inkManager: { inks: { SpotA: { solidity: 0.5 } } } };
      const pageInk = pageEngine.inkManager!;
      pageInk.inks!.SpotA!.solidity = 0.99;
      expect(pageEngine.inkManager?.inks?.SpotA?.solidity).toBe(0.5);

      const cell = new TableCellEngine();
      cell.cellDiagonals = [{ direction: "tl-br", width: 0.5, meta: { x: 1 } }] as never;
      const firstRead = cell.cellDiagonals![0] as unknown as { meta: { x: number } };
      firstRead.meta.x = 777;
      const secondRead = cell.cellDiagonals![0] as unknown as { meta: { x: number } };
      expect(secondRead.meta.x).toBe(1);

      const diagonalInput = [{ direction: "tl-br", width: 0.5, meta: { x: 2 } }] as never;
      cell.cellDiagonals = diagonalInput;
      (diagonalInput as unknown as Array<{ meta: { x: number } }>)[0]!.meta.x = 777;
      const afterInputMutation = cell.cellDiagonals![0] as unknown as { meta: { x: number } };
      expect(afterInputMutation.meta.x).toBe(2);
    });
  });

  describe("Patch 71.2 — Public Contract Matrix (P71.2-M-A..C)", () => {
    it("P71.2-M-A: cloneInkManagerConfig reads stateful inks/ink getters exactly once and deep-isolates", () => {
      let inksReads = 0;
      let spotAReads = 0;
      const inkEntry = {
        solidity: 0.5,
        alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 } },
      };
      const inksContainer: Record<string, unknown> = {};
      Object.defineProperty(inksContainer, "SpotA", {
        enumerable: true,
        get() {
          spotAReads += 1;
          return inkEntry;
        },
      });
      const raw: Record<string, unknown> = { allSpotsToProcess: false };
      Object.defineProperty(raw, "inks", {
        enumerable: true,
        get() {
          inksReads += 1;
          return inksContainer;
        },
      });

      const cloned = cloneInkManagerConfig(raw as never)!;
      expect(cloned.allSpotsToProcess).toBe(false);
      expect(inksReads).toBe(1);
      expect(spotAReads).toBe(1);
      expect(cloned.inks?.SpotA?.solidity).toBe(0.5);

      const clonedEntry = cloned.inks!.SpotA as unknown as {
        solidity: number;
        alternate: { cmyk: { m: number } };
      };
      clonedEntry.solidity = 0.99;
      clonedEntry.alternate.cmyk.m = 999;
      expect(inkEntry.solidity).toBe(0.5);
      expect(inkEntry.alternate.cmyk.m).toBe(255);
      expect(inksReads).toBe(1);
      expect(spotAReads).toBe(1);
    });

    it("P71.2-M-B: proxy/throwing-getter safe normalization, rename, book-sync clone, and padded reserved target", () => {
      const tableStoryProxy = new Proxy({ frameIds: ["f1"] }, {
        ownKeys() {
          throw new Error("boom:tableStories");
        },
      });
      expect(() => normalizeDocumentData(makeMinimalDoc({
        id: "p71-2-table-story-proxy",
        tableStories: [tableStoryProxy as never],
      }))).not.toThrow();

      const colors: Record<string, unknown> = { SpotA: makeSpot("SpotA"), SpotB: makeSpot("SpotB") };
      Object.defineProperty(colors, "SpotA", {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error("from boom");
        },
      });
      const renameDoc = makeMinimalDoc({ id: "p71-2-rename-throwing", colors: colors as never });
      expect(() => renameColorInDocumentData(renameDoc, "SpotA", "SpotC")).not.toThrow();

      const source = makeMinimalDoc({
        id: "src-p71-2",
        colors: { ...createDefaultSystemSwatches(), SpotA: makeSpot("SpotA") },
      });
      const proxyColors = new Proxy({ SpotA: makeSpot("SpotA") }, {
        ownKeys() {
          throw new Error("boom:clone");
        },
      });
      const target = makeMinimalDoc({ id: "tgt-p71-2", colors: proxyColors as never });
      expect(() => synchronizeBookDocument(source, target, { colors: true })).not.toThrow();

      const paddedDoc = makeMinimalDoc({
        id: "p71-2-padded-none",
        colors: {
          SpotA: makeSpot("SpotA"),
          TintA: { kind: "tint", parentName: "SpotA", tint: 50 } as never,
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
                id: "f-padded",
                position: "absolute",
                left: 0,
                top: 0,
                width: 10,
                height: 10,
                backgroundColor: "SpotA",
              },
            ],
          } as never,
        ],
      });
      const replaced = replaceColorInDocumentData(paddedDoc, "SpotA", " [None] ");
      expect(replaced.colors?.TintA).toBeUndefined();
      expect(Object.prototype.hasOwnProperty.call(replaced.colors ?? {}, " [None] ")).toBe(false);
      const frame = replaced.pages?.[0]?.children?.[0] as { backgroundColor?: string };
      expect(frame.backgroundColor).toBe("[None]");
    });

    it("P71.2-M-C: non-finite geometry guards across overlap, ellipse, corner-radius, and column rule", async () => {
      const { computeTextWrapSizeMm } = await import("./overlap-engine");
      const { isPointInsideEllipseMm } = await import("./ellipse-geometry");
      const { hasNonZeroCornerRadius, isPointInsideRoundedRectMm, computeRoundedRectOverlaySpanMm } = await import("./corner-radius");
      const { normalizeColumnRule } = await import("./text-frame-engine");

      const rgbaData = { width: 2, height: 2, data: new Uint8Array(16).fill(255) };
      const contourImage = { rgbaData, textWrapMode: "contour" } as never;
      const lineRect = { left: 0, top: 0, right: 100, bottom: 10, width: 100, height: 10 };
      for (const width of [Number.NaN, Number.POSITIVE_INFINITY]) {
        const overlap = computeTextWrapSizeMm(lineRect, {
          absRect: { absLeft: 0, absTop: 0, absWidth: width, absHeight: 10 },
          textWrapMode: "contour",
          contentType: "image",
          image: contourImage,
        } as never);
        expect(overlap).toEqual({ direction: "NONE", parts: [] });
      }

      expect(isPointInsideEllipseMm(1, 1, {
        left: 0, top: 0, right: Number.POSITIVE_INFINITY, bottom: 20,
      })).toBe(false);
      expect(isPointInsideEllipseMm(1, 1, {
        left: 0, top: 0, right: Number.NaN, bottom: 20,
      })).toBe(false);

      const nonFiniteRadii = {
        tl: Number.POSITIVE_INFINITY,
        tr: Number.NaN,
        br: Number.POSITIVE_INFINITY,
        bl: Number.NEGATIVE_INFINITY,
      } as never;
      expect(hasNonZeroCornerRadius(nonFiniteRadii)).toBe(false);
      const rect = { left: 0, top: 0, right: 40, bottom: 20 };
      expect(isPointInsideRoundedRectMm(5, 5, rect, nonFiniteRadii)).toBe(true);
      expect(() => computeRoundedRectOverlaySpanMm({
        rect,
        radii: nonFiniteRadii,
        bandTop: 0,
        bandBottom: 4,
      })).not.toThrow();

      expect(normalizeColumnRule({ width: Number.NaN, color: "SpotA" })).toBeUndefined();
      expect(normalizeColumnRule({ width: Number.POSITIVE_INFINITY, color: "SpotA" })).toBeUndefined();
      const tf = TextFrameEngine.create({
        id: "tf-p712-colrule",
        type: "text-frame",
        content: "ABCDEF",
        column: [20, 20],
        gap: [2],
        textStyle: { fontSize: 4 },
        paragraphStyle: {},
        inheritStyle: { parentHeight: 50 },
      } as never);
      tf.columnRule = { width: Number.NaN, color: "SpotA" };
      expect(tf.computeColumnRuleSegments()).toEqual([]);
      tf.columnRule = { width: Number.POSITIVE_INFINITY, color: "SpotA" };
      expect(tf.computeColumnRuleSegments()).toEqual([]);
      (tf as unknown as { _columnRule: { width: number; color: string } })._columnRule = {
        width: Number.NaN,
        color: "SpotA",
      };
      expect(tf.computeColumnRuleSegments()).toEqual([]);
    });
  });

  describe("Patch 71.2.1 — Public Contract Matrix (P71.2.1-M-A..C)", () => {
    it("P71.2.1-M-A: cloneInkManagerConfig keeps circular self reference and symmetrically omits non-plain root/ink fields", () => {
      let inksReads = 0;
      const inksContainer: Record<string, unknown> = {
        SpotGood: { solidity: 0.5 },
        SpotBad: new Date(0),
      };
      const raw: Record<string, unknown> = {
        allSpotsToProcess: false,
        badRoot: new Date(0),
      };
      raw.self = raw;
      Object.defineProperty(raw, "inks", {
        enumerable: true,
        get() {
          inksReads += 1;
          return inksContainer;
        },
      });

      const cloned = cloneInkManagerConfig(raw as never)!;
      const clonedRecord = cloned as unknown as Record<string, unknown>;
      expect(inksReads).toBe(1);
      expect(clonedRecord.self).toBe(cloned);
      expect("badRoot" in clonedRecord).toBe(false);
      expect(cloned.inks?.SpotGood?.solidity).toBe(0.5);
      expect("SpotBad" in (cloned.inks ?? {})).toBe(false);
    });

    it("P71.2.1-M-B: pruneOrphanedLongDocEntries preserves non-plain extension fields on frozen documents", () => {
      const extraDate = new Date("2027-01-01T00:00:00Z");
      const extraMap = new Map<string, number>([["k", 1]]);
      const doc = Object.freeze({
        ...makeMinimalDoc({ id: "p71-2-1-cleanup" }),
        footnotes: [{ id: "fn-orphan", content: "Orphan" }],
        extraDate,
        extraMap,
      });
      const out = pruneOrphanedLongDocEntries(doc as never) as unknown as Record<string, unknown>;
      expect("footnotes" in out).toBe(false);
      expect(out.extraDate).toBe(extraDate);
      expect(out.extraMap).toBe(extraMap);
      expect(out.extraDate instanceof Date).toBe(true);
      expect(out.extraMap instanceof Map).toBe(true);
      expect("footnotes" in doc).toBe(true);
    });

    it("P71.2.1-M-C: throwing linkedExternal/spotName getters and throwing colors stay non-throwing; outline stroke SSOT rejects overflow", () => {
      const spot: Record<string, unknown> = { ...makeSpot("PANTONE 185 C") };
      Object.defineProperty(spot, "linkedExternal", {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error("linkedExternal boom");
        },
      });
      Object.defineProperty(spot, "spotName", {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error("spotName boom");
        },
      });
      const doc = makeMinimalDoc({ id: "p71-2-1-throwing-spot", colors: { SpotA: spot as never } });
      expect(() => renameColorInDocumentData(doc, "SpotA", "SpotC")).not.toThrow();

      const throwingColors = new Proxy(
        { SpotA: makeSpot("SpotA") },
        {
          getOwnPropertyDescriptor() {
            throw new Error("descriptor boom");
          },
        },
      );
      const doc2 = makeMinimalDoc({ id: "p71-2-1-throwing-colors", colors: throwingColors as never });
      expect(() => renameColorInDocumentData(doc2, "SpotA", "SpotC")).not.toThrow();

      expect(computePositiveOutlineStrokeMm(0.1, 10)).toBe(1);
      expect(computePositiveOutlineStrokeMm(1e308, 10)).toBeUndefined();
      expect(computePositiveOutlineStrokeMm(Number.NaN, 10)).toBeUndefined();
      expect(computePositiveOutlineStrokeMm(Number.POSITIVE_INFINITY, 10)).toBeUndefined();
      expect(computePositiveOutlineStrokeMm(0, 10)).toBeUndefined();
    });
  });

  describe("Patch 71.2.2 — Public Contract Matrix (P71.2.2-M-A..C)", () => {
    it("P71.2.2-M-A: breakInkAliasCycles reads stateful inks once, preserves frozen self-reference graph, and tolerates throwing Proxy", () => {
      const entries: Record<string, { aliasTo?: string }> = {
        SpotA: { aliasTo: "SpotB" },
        SpotB: { aliasTo: "SpotA" },
      };
      const reads: Record<string, number> = {};
      const inks: Record<string, { aliasTo?: string }> = {};
      for (const key of ["SpotA", "SpotB"]) {
        let count = 0;
        Object.defineProperty(inks, key, {
          enumerable: true,
          configurable: true,
          get() {
            count += 1;
            reads[key] = count;
            if (count > 1) throw new Error(`double read ${key}`);
            return entries[key];
          },
          set(value: { aliasTo?: string }) {
            entries[key] = value;
          },
        });
      }
      expect(() => breakInkAliasCycles(inks as never)).not.toThrow();
      expect(reads.SpotA).toBe(1);
      expect(reads.SpotB).toBe(1);
      expect(entries.SpotB?.aliasTo).toBeUndefined();

      const extraDate = new Date(0);
      const rawEntry: Record<string, unknown> = { aliasTo: "SpotA", extraDate };
      rawEntry.self = rawEntry;
      rawEntry.meta = { owner: rawEntry };
      const frozenEntry = Object.freeze(rawEntry);
      const frozenInks: Record<string, unknown> = { SpotA: frozenEntry };
      expect(() => breakInkAliasCycles(frozenInks as never)).not.toThrow();
      const replaced = frozenInks.SpotA as Record<string, unknown>;
      expect(replaced).not.toBe(frozenEntry);
      expect(replaced.aliasTo).toBeUndefined();
      expect(replaced.self).toBe(replaced);
      expect((replaced.meta as { owner: unknown }).owner).toBe(replaced);
      expect(replaced.extraDate).toBe(extraDate);
      expect(frozenEntry.aliasTo).toBe("SpotA");
      expect(Object.isFrozen(frozenEntry)).toBe(true);

      const throwingProxy = new Proxy(
        { SpotA: { aliasTo: "SpotA" } },
        {
          getOwnPropertyDescriptor() {
            throw new Error("descriptor boom");
          },
        },
      );
      expect(() => breakInkAliasCycles(throwingProxy as never)).not.toThrow();
    });

    it("P71.2.2-M-B: safeHasOwn is throws-free across primitives/null-proto/throwing proxies; ColorResolver paths tolerate throwing colors", () => {
      expect(safeHasOwn(null, "x")).toBe(false);
      expect(safeHasOwn(undefined, "x")).toBe(false);
      expect(safeHasOwn(1, "x")).toBe(false);
      expect(safeHasOwn("x", "x")).toBe(false);
      const normal = { a: 1 };
      expect(safeHasOwn(normal, "a")).toBe(true);
      expect(safeHasOwn(normal, "b")).toBe(false);
      expect(safeHasOwn(normal, "toString")).toBe(false);
      const nullProto = Object.create(null) as Record<string, unknown>;
      nullProto.a = 1;
      expect(safeHasOwn(nullProto, "a")).toBe(true);
      expect(safeHasOwn(nullProto, "b")).toBe(false);
      const throwing = new Proxy(
        { a: 1 },
        {
          getOwnPropertyDescriptor() {
            throw new Error("descriptor boom");
          },
        },
      );
      expect(safeHasOwn(throwing, "a")).toBe(false);

      const throwingColors = new Proxy(
        { SpotA: makeSpot("SpotA") },
        {
          getOwnPropertyDescriptor() {
            throw new Error("descriptor boom");
          },
          ownKeys() {
            throw new Error("keys boom");
          },
        },
      );
      const resolver = new ColorResolver();
      expect(() => resolver.init(throwingColors as never)).not.toThrow();
      const doc = makeMinimalDoc({ id: "p71-2-2-proxy-colors", colors: throwingColors as never });
      expect(() => normalizeDocumentData(doc)).not.toThrow();
    });

    it("P71.2.2-M-C: mergeColorsInDocumentData tolerates throwing getters without mutating the source document", () => {
      const extSpot: Record<string, unknown> = {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 255, k: 0 },
        linkedExternal: true,
      };
      Object.defineProperty(extSpot, "spotName", {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error("spotName boom");
        },
      });
      const colors: Record<string, unknown> = {
        ...createDefaultSystemSwatches(),
        ExtSpot: extSpot as never,
      };
      Object.defineProperty(colors, "PoisonSource", {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error("poison source boom");
        },
      });
      const doc = makeMinimalDoc({ id: "p71-2-2-merge", colors: colors as never });
      const merged = mergeColorsInDocumentData(doc, ["PoisonSource", "ExtSpot"], "SpotMerged");
      expect(merged === doc).toBe(false);
      expect(merged.colors?.SpotMerged).toMatchObject({
        kind: "base",
        colorType: "spot",
        linkedExternal: true,
        spotName: "ExtSpot",
      });
      expect(Object.prototype.hasOwnProperty.call(doc.colors ?? {}, "SpotMerged")).toBe(false);
      expect(doc.colors?.ExtSpot).toBe(extSpot);
      expect(() => (extSpot as { spotName?: unknown }).spotName).toThrow("spotName boom");

      const poisonSpot: Record<string, unknown> = {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 255, m: 0, y: 0, k: 0 },
      };
      Object.defineProperty(poisonSpot, "linkedExternal", {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error("linkedExternal boom");
        },
      });
      Object.defineProperty(poisonSpot, "spotName", {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error("spotName boom");
        },
      });
      const doc2 = makeMinimalDoc({
        id: "p71-2-2-merge-poison-spot",
        colors: { ...createDefaultSystemSwatches(), PoisonSpot: poisonSpot as never },
      });
      const merged2 = mergeColorsInDocumentData(doc2, ["PoisonSpot"], "SpotMerged");
      expect(merged2.colors?.SpotMerged).toBeDefined();
      expect(doc2.colors?.SpotMerged).toBeUndefined();
    });
  });

  describe("Patch 71.3 — Public Contract Matrix (P71.3-M-A..B)", () => {
    it("P71.3-M-A: _LRU rejects non-positive/non-integer capacities and computePositivePxFromMm rejects overflow/invalid inputs", () => {
      for (const bad of [
        Number.NaN,
        1.5,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        -1,
        0,
      ]) {
        expect(() => new _LRU<number, number>(bad)).toThrow(RangeError);
      }

      const lru = new _LRU<number, number>(2);
      lru.set(1, 10);
      lru.set(2, 20);
      expect(lru.get(1)).toBe(10);
      lru.set(3, 30);
      expect(lru.get(2)).toBeUndefined();
      expect(lru.get(3)).toBe(30);

      expect(computePositivePxFromMm(1e308, 10)).toBeUndefined();
      expect(computePositivePxFromMm(Number.NaN, 10)).toBeUndefined();
      expect(computePositivePxFromMm(0, 10)).toBeUndefined();
      expect(computePositivePxFromMm(1, 3.7795)).toBe(4);
    });

    it("P71.3-M-B: note options tolerate throwing rule getters and preserve frozen rules while renaming mutable continuation rules", () => {
      const makeOptions = () => {
        const options: Record<string, unknown> = {
          ruleAbove: Object.freeze({ color: "SpotA" }),
          continuationRuleAbove: { color: "SpotA" },
        };
        Object.defineProperty(options, "rule", {
          enumerable: true,
          configurable: true,
          get() {
            throw new Error("rule boom");
          },
        });
        return options;
      };
      const footnoteOptions = makeOptions();
      const endnoteOptions = makeOptions();
      const doc = makeMinimalDoc({
        id: "p71-3-note-options",
        colors: { ...createDefaultSystemSwatches(), SpotA: makeSpot("PANTONE 185 C") },
        footnoteOptions: footnoteOptions as never,
        endnoteOptions: endnoteOptions as never,
      });

      expect(() => renameColorInDocumentData(doc, "SpotA", "SpotC")).not.toThrow();
      const renamed = renameColorInDocumentData(doc, "SpotA", "SpotC");
      expect((renamed.footnoteOptions as { continuationRuleAbove?: { color?: string } })?.continuationRuleAbove?.color).toBe("SpotC");
      expect((renamed.endnoteOptions as { continuationRuleAbove?: { color?: string } })?.continuationRuleAbove?.color).toBe("SpotC");
      expect((footnoteOptions.ruleAbove as { color: string }).color).toBe("SpotA");

      expect(() => replaceColorInDocumentData(doc, "SpotA", "[None]")).not.toThrow();
      const replaced = replaceColorInDocumentData(doc, "SpotA", "[None]");
      expect((replaced.footnoteOptions as { continuationRuleAbove?: { color?: string } })?.continuationRuleAbove?.color).toBe("[None]");
      expect((replaced.endnoteOptions as { continuationRuleAbove?: { color?: string } })?.continuationRuleAbove?.color).toBe("[None]");

      const directFootnote = {
        ruleAbove: Object.freeze({ color: "SpotA" }),
        continuationRuleAbove: { color: "SpotA" },
      };
      const directDoc = makeMinimalDoc({
        id: "p71-3-direct-note-options",
        colors: { ...createDefaultSystemSwatches(), SpotA: makeSpot("PANTONE 185 C") },
        footnoteOptions: directFootnote as never,
      });
      expect(() => visitDocumentColorSlots(directDoc, (name) => (name === "SpotA" ? "SpotC" : name))).not.toThrow();
      expect(directFootnote.ruleAbove.color).toBe("SpotA");
      expect(directFootnote.continuationRuleAbove.color).toBe("SpotC");
    });
  });

  describe("Common Spot Color Engine — Public Contract Matrix (CE-M-A..D)", () => {
    it("CE-M-A: plate-identity normalizes NFC/NFD plate keys deterministically and rejects reserved/invalid spot names", () => {
      const nfc = "별색";
      const nfd = "별색".normalize("NFD");
      expect(nfd).not.toBe(nfc);
      expect(isNfcCanonical(nfc)).toBe(true);
      expect(isNfcCanonical(nfd)).toBe(false);
      expect(toNfcCanonical(nfd)).toBe(nfc);
      expect(toNfcCanonical(null as never)).toBe("");
      expect(isSameInkPlateFromEngine(nfc, nfd)).toBe(true);
      expect(isSameInkPlate("", "")).toBe(false);
      expect(isSameInkPlate("   ", "   ")).toBe(false);
      expect(compareSpotPlateKeysFromEngine(nfc, nfd)).toBeLessThan(0);
      expect(compareSpotPlateKeysFromEngine(nfd, nfc)).toBeGreaterThan(0);

      expect(INVALID_SPOT_NAME_CHAR_RE.test("\0")).toBe(true);
      expect(INVALID_SPOT_NAME_CHAR_RE.test("Spot/A")).toBe(true);
      expect(INVALID_SPOT_NAME_CHAR_RE.test("Spot#A")).toBe(true);
      expect(normalizeSpotColorantName("Spot/A")).toBeNull();
      expect(normalizeSpotColorantName("Spot#A")).toBeNull();
      expect(normalizeSpotColorantName("\0Spot")).toBeNull();
      expect(normalizeSpotColorantName("PANTONE 185 C")).toBe("PANTONE 185 C");

      expect(normalizeReservedLookupName(" [None] ")).toBe(SYSTEM_SWATCH_NONE);
      expect(normalizeReservedLookupName(" [Paper] ")).toBe(SYSTEM_SWATCH_PAPER);
      expect(normalizeReservedLookupName(" default ")).toBe("default");
      expect(normalizeSpotPlateKey(" [None] ")).toBe("[none]");
      expect(isSameInkPlateFromEngine(SYSTEM_SWATCH_NONE, " [none] ")).toBe(true);
    });

    it("CE-M-B: safe-record defends throwing getters, null-prototype records, cycles, overflow, and opacity boundaries", () => {
      const record: Record<string, unknown> = Object.create(null);
      record.ok = 42;
      Object.defineProperty(record, "boom", {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error("boom");
        },
      });
      expect(safeReadProp(record, "ok")).toBe(42);
      expect(safeReadProp(record, "boom")).toBeUndefined();
      expect(safeHasOwn(record, "boom")).toBe(true);
      expect(safeHasOwn(record, "missing")).toBe(false);

      const circular: Record<string, unknown> = { label: "x" };
      circular.self = circular;
      const cloned = safeDeepClonePlainValue(circular) as Record<string, unknown>;
      expect(cloned).not.toBe(circular);
      expect(cloned.self).toBe(cloned);
      expect(cloned.label).toBe("x");

      const throwingClone = safeDeepClonePlainValue(record, "skip") as Record<string, unknown>;
      expect(throwingClone.ok).toBe(42);
      expect("boom" in throwingClone).toBe(false);
      expect(safeDeepClonePlainValue(record, "abort")).toBeUndefined();

      expect(computePositivePxFromMm(1e308, 10)).toBeUndefined();
      expect(computePositivePxFromMm(Number.NaN, 10)).toBeUndefined();
      expect(computePositivePxFromMm(1, 3.7795)).toBe(4);

      expect(isEffectiveOpacityVisible(undefined)).toBe(true);
      expect(isEffectiveOpacityVisible(0.01)).toBe(true);
      expect(isEffectiveOpacityVisible(1)).toBe(true);
      expect(isEffectiveOpacityVisible(0)).toBe(false);
      expect(isEffectiveOpacityVisible(-0.1)).toBe(false);
      expect(isEffectiveOpacityVisible(Number.NaN)).toBe(false);
      expect(isEffectiveOpacityVisible(Number.POSITIVE_INFINITY)).toBe(false);
    });

    it("CE-M-C: surface-paint-engine resolves all five kinds across opacity, overflow, inkManager, tint, and uninitialized backend", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotA: makeSpot("SpotA"),
        ZeroSpot: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 0, y: 0, k: 0 },
          spotName: "ZeroSpot",
        } as ColorSwatchEntry,
      });
      const backend: SurfacePaintColorBackend = {
        getCssColor: (name, tint) => resolver.getCSSColor(name, tint),
        getPrintColorSpec: (name, options) => resolver.getPrintColorSpec(name, options),
      };
      const kinds = ["shape-fill", "shape-stroke", "text-fill", "text-outline", "text-decoration"] as const;
      for (const kind of kinds) {
        const base = {
          kind,
          colorName: "SpotA",
          tint: 100,
          overprint: true,
          strokeWidthMm: 1,
          ppm: 10,
        };
        const visible = resolveSurfacePaint(base, backend);
        expect(visible.visible).toBe(true);
        expect(visible.overprintActive).toBe(true);
        expect(visible.cssColor).toBeTruthy();
        expect(resolveSurfacePaint({ ...base, opacity: 0 }, backend)).toMatchObject({
          visible: false,
          cssColor: undefined,
          overprintActive: false,
        });
        expect(resolveSurfacePaint({ ...base, channelOpacity: 0 }, backend)).toMatchObject({
          visible: false,
          cssColor: undefined,
          overprintActive: false,
        });
      }

      for (const kind of ["shape-stroke", "text-outline"] as const) {
        expect(resolveSurfacePaint({ kind, colorName: "SpotA", overprint: true, strokeWidthMm: 0 }, backend)).toMatchObject({
          visible: false,
          overprintActive: false,
          strokeWidthPx: undefined,
        });
        expect(resolveSurfacePaint({ kind, colorName: "SpotA", overprint: true, strokeWidthMm: 1e308, ppm: 10 }, backend)).toMatchObject({
          visible: false,
          overprintActive: false,
          strokeWidthPx: undefined,
        });
        const sized = resolveSurfacePaint({ kind, colorName: "SpotA", overprint: true, strokeWidthMm: 1, ppm: 10 }, backend);
        expect(sized.visible).toBe(true);
        expect(sized.strokeWidthPx).toBe(10);
      }

      expect(resolveSurfacePaint({
        kind: "shape-fill",
        colorName: "SpotA",
        overprint: true,
        inkManager: { allSpotsToProcess: true },
      }, backend).overprintActive).toBe(true);
      expect(resolveSurfacePaint({
        kind: "shape-fill",
        colorName: "ZeroSpot",
        overprint: true,
        inkManager: { allSpotsToProcess: true },
      }, backend).overprintActive).toBe(false);

      expect(resolveSurfacePaint({ kind: "shape-fill", colorName: "SpotA", tint: 0, overprint: true }, backend).overprintActive).toBe(true);
      expect(resolveSurfacePaint({ kind: "shape-fill", colorName: SYSTEM_SWATCH_BLACK, tint: 0, overprint: true }, backend).overprintActive).toBe(false);

      const uninitializedText = resolveSurfacePaint({
        kind: "text-fill",
        colorName: "",
        overprint: true,
      });
      expect(uninitializedText.visible).toBe(true);
      expect(uninitializedText.cssColor).toBe("#000000");
      expect(uninitializedText.overprintActive).toBe(true);
      const uninitializedBlackZero = resolveSurfacePaint({
        kind: "text-fill",
        colorName: SYSTEM_SWATCH_BLACK,
        tint: 0,
        overprint: true,
      });
      expect(uninitializedBlackZero.cssColor).toBe("#FFFFFF");
      expect(uninitializedBlackZero.overprintActive).toBe(false);
      expect(resolveSurfacePaint({ kind: "shape-fill", colorName: "SpotA", overprint: true }).visible).toBe(false);
    });

    it("CE-M-D: resolveHostOverprintActive aggregates channel overprint flags for host/child parity", () => {
      const backend: SurfacePaintColorBackend = {
        getCssColor: () => "#FF0000",
        getPrintColorSpec: () => ({ kind: "process", cmyk: { c: 0, m: 255, y: 255, k: 0 } }),
      };
      const bgOff = resolveSurfacePaint({ kind: "shape-fill", colorName: "SpotA", overprint: false }, backend);
      const borderOverflow = resolveSurfacePaint({
        kind: "shape-stroke",
        colorName: "SpotA",
        overprint: true,
        strokeWidthMm: 1e308,
        ppm: 10,
      }, backend);
      expect(borderOverflow.overprintActive).toBe(false);
      expect(resolveHostOverprintActive([bgOff, borderOverflow])).toBe(false);

      const bgZeroOpacity = resolveSurfacePaint({
        kind: "shape-fill",
        colorName: "SpotA",
        overprint: true,
        opacity: 0,
      }, backend);
      const diagHidden = resolveSurfacePaint({
        kind: "shape-stroke",
        colorName: "SpotA",
        overprint: true,
        strokeWidthMm: 1,
        geometryVisible: false,
      }, backend);
      expect(resolveHostOverprintActive([bgZeroOpacity, diagHidden])).toBe(false);

      const borderOn = resolveSurfacePaint({
        kind: "shape-stroke",
        colorName: "SpotA",
        overprint: true,
        strokeWidthMm: 1,
        ppm: 10,
      }, backend);
      expect(resolveHostOverprintActive([bgOff, borderOn])).toBe(true);
    });
  });

  describe("Common Spot Color Engine — Dedup Contract Matrix (CED-M-A..B)", () => {
    it("CED-M-A: evaluateSwatchOverprintAllowed matches css-color wrappers and formatBlackFallbackTintHex boundaries", async () => {
      const zeroSpot: ColorSwatchEntry = {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 0, k: 0 },
        spotName: "ZeroSpot",
      };
      const swatches: CMYKColorSet = {
        ...createDefaultSystemSwatches(),
        SpotA: makeSpot("SpotA"),
        ZeroSpot: zeroSpot,
      };
      const resolver = new ColorResolver();
      resolver.init(swatches);
      const backend: SurfacePaintColorBackend = {
        getCssColor: (name, tint) => resolver.getCSSColor(name, tint),
        getPrintColorSpec: (name, options) => resolver.getPrintColorSpec(name, options),
      };
      await ColorRegistry.getInstance().init(swatches);

      const visibleWithEvaluate = (
        name: string,
        tint?: number,
        options?: { inkManager?: { allSpotsToProcess?: boolean }; applyInkManagerOverrides?: boolean },
      ): boolean =>
        evaluateSwatchOverprintAllowed(
          normalizeLookupColorName(name),
          {
            tint,
            inkManager: options?.inkManager,
            applyInkManagerOverrides: options?.applyInkManagerOverrides,
          },
          backend,
        );

      expect(isVisibleColorOverprint("SpotA", true, "#FF0000", 100)).toBe(true);
      expect(visibleWithEvaluate("SpotA", 100)).toBe(true);
      expect(isVisibleColorOverprint(SYSTEM_SWATCH_NONE, true, "#000000", 100)).toBe(false);
      expect(visibleWithEvaluate(SYSTEM_SWATCH_NONE, 100)).toBe(false);
      expect(isVisibleColorOverprint(SYSTEM_SWATCH_PAPER, true, "#FFFFFF", 100)).toBe(false);
      expect(visibleWithEvaluate(SYSTEM_SWATCH_PAPER, 100)).toBe(false);
      expect(isVisibleColorOverprint(SYSTEM_SWATCH_BLACK, true, "#000000", 0)).toBe(false);
      expect(visibleWithEvaluate(SYSTEM_SWATCH_BLACK, 0)).toBe(false);

      const zeroInkOpts = {
        inkManager: { allSpotsToProcess: true },
        applyInkManagerOverrides: true,
      };
      expect(isVisibleColorOverprint("ZeroSpot", true, "#000000", 100, zeroInkOpts)).toBe(false);
      expect(visibleWithEvaluate("ZeroSpot", 100, zeroInkOpts)).toBe(false);
      expect(isTextFillOverprintActive("SpotA", true, "#FF0000", 100)).toBe(true);
      expect(evaluateSwatchOverprintAllowed("SpotA", { tint: 100 }, backend)).toBe(true);
      expect(isTextFillOverprintActive(SYSTEM_SWATCH_NONE, true, "#000000", 100)).toBe(false);
      expect(isTextFillOverprintActive("", true, undefined, 0)).toBe(false);
      expect(evaluateSwatchOverprintAllowed("", { tint: 0 }, backend)).toBe(false);
      expect(isTextFillOverprintActive("", true, undefined, 100)).toBe(true);
      expect(evaluateSwatchOverprintAllowed("", { tint: 100 }, backend)).toBe(true);

      expect(isVisibleColorOverprint("SpotA", true)).toBe(true);
      expect(isTextFillOverprintActive("SpotA", true)).toBe(true);
      expect(evaluateSwatchOverprintAllowed("SpotA")).toBe(true);
      expect(evaluateSwatchOverprintAllowed(SYSTEM_SWATCH_BLACK, { tint: 0 })).toBe(false);
      expect(evaluateSwatchOverprintAllowed(SYSTEM_SWATCH_BLACK, { tint: 100 })).toBe(true);

      expect(formatBlackFallbackTintHex(0)).toBe("#FFFFFF");
      expect(formatBlackFallbackTintHex(50)).toBe("#808080");
      expect(formatBlackFallbackTintHex(100)).toBe("#000000");
      expect(formatBlackFallbackTintHex(Number.NaN)).toBe("#FFFFFF");
      expect(formatBlackFallbackTintHex(undefined)).toBe("#000000");
    });

    it("CED-M-B: resolveImplicitBlackColorName and resolveCssColorWithBackend share implicit-[Black] and uninitialized fallback rules", () => {
      expect(resolveImplicitBlackColorName("")).toBe(SYSTEM_SWATCH_BLACK);
      expect(resolveImplicitBlackColorName("   ")).toBe(SYSTEM_SWATCH_BLACK);
      expect(resolveImplicitBlackColorName("default")).toBe(SYSTEM_SWATCH_BLACK);
      expect(resolveImplicitBlackColorName(" DEFAULT ")).toBe(SYSTEM_SWATCH_BLACK);
      expect(resolveImplicitBlackColorName(undefined)).toBe(SYSTEM_SWATCH_BLACK);
      expect(resolveImplicitBlackColorName(null)).toBe(SYSTEM_SWATCH_BLACK);
      expect(resolveImplicitBlackColorName(" SpotA ")).toBe(" SpotA ");
      expect(resolveImplicitBlackColorName("SpotA")).toBe("SpotA");

      expect(resolveCssColorWithBackend(SYSTEM_SWATCH_BLACK, undefined, { allowSystemFallback: true })).toBe("#000000");
      expect(resolveCssColorWithBackend("", undefined, { allowSystemFallback: true })).toBe("#000000");
      expect(resolveCssColorWithBackend(" DEFAULT ", undefined, { allowSystemFallback: true })).toBe("#000000");
      expect(resolveCssColorWithBackend(SYSTEM_SWATCH_BLACK, undefined, { tint: 50, allowSystemFallback: true })).toBe("#808080");
      expect(resolveCssColorWithBackend(SYSTEM_SWATCH_REGISTRATION, undefined, { allowSystemFallback: true })).toBe("#000000");
      expect(resolveCssColorWithBackend(SYSTEM_SWATCH_PAPER, undefined, { allowSystemFallback: true })).toBe("#FFFFFF");
      expect(resolveCssColorWithBackend(SYSTEM_SWATCH_NONE, undefined, { allowSystemFallback: true })).toBe("transparent");
      expect(resolveCssColorWithBackend("SpotA", undefined, { allowSystemFallback: true, returnUnknownAsIs: true })).toBe("SpotA");
      expect(resolveCssColorWithBackend("SpotA", undefined, { allowSystemFallback: true })).toBeUndefined();
      expect(resolveCssColorWithBackend("SpotA", undefined, { allowSystemFallback: false })).toBeUndefined();

      const throwingBackend: SurfacePaintColorBackend = {
        getCssColor: () => {
          throw new Error("not ready");
        },
        getPrintColorSpec: () => {
          throw new Error("not ready");
        },
      };
      expect(resolveCssColorWithBackend("[Paper]", throwingBackend, { allowSystemFallback: true })).toBe("#FFFFFF");
      expect(resolveCssColorWithBackend("SpotA", throwingBackend, { allowSystemFallback: false })).toBeUndefined();
    });
  });

  describe("Audit SSOT Hardening Matrix (P72-M-A..F)", () => {
    it("P72-M-A: case-insensitive 'default' and system swatch 4-species SSOT across plate-identity", () => {
      expect(isForbiddenSwatchKey("DEFAULT")).toBe(true);
      expect(isForbiddenSwatchKey("  Default  ")).toBe(true);
      expect(normalizeReservedLookupName("DEFAULT")).toBe("default");
      expect(normalizeReservedLookupName("  Default  ")).toBe("default");
      expect(isSkippableShapePaintColorName("DEFAULT")).toBe(true);
      expect(isSkippableShapePaintColorName("  Default  ")).toBe(true);
      expect(normalizeTextPrintColorName("DEFAULT")).toBe(SYSTEM_SWATCH_BLACK);
      expect(resolveImplicitBlackColorName("DEFAULT")).toBe(SYSTEM_SWATCH_BLACK);
      expect(normalizeSpotColorantName("[black]")).toBeNull();
      expect(normalizeSpotColorantName("[NONE]")).toBeNull();
      expect(isValidInkManagerKey("[paper]")).toBe(false);
      expect(isValidInkManagerKey("[REGISTRATION]")).toBe(false);
    });

    it("P72-M-B: normalizeOptionalSolidity SSOT clamps/rejects invalid solidity across ColorResolver & normalizeDocumentData", () => {
      const resolver = new ColorResolver();
      resolver.init({
        ...createDefaultSystemSwatches(),
        SpotNaN: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
          spotName: "SpotNaN",
          solidity: Number.NaN,
        },
        SpotHigh: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
          spotName: "SpotHigh",
          solidity: 2.5,
        },
        SpotNegZero: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
          spotName: "SpotNegZero",
          solidity: -0,
        },
      });
      const nanSpec = resolver.getPrintColorSpec("SpotNaN");
      expect(nanSpec.kind).toBe("spot");
      if (nanSpec.kind === "spot") expect("solidity" in nanSpec).toBe(false);

      const highSpec = resolver.getPrintColorSpec("SpotHigh");
      expect(highSpec.kind).toBe("spot");
      if (highSpec.kind === "spot") expect(highSpec.solidity).toBe(1);

      const negZeroSpec = resolver.getPrintColorSpec("SpotNegZero");
      expect(negZeroSpec.kind).toBe("spot");
      if (negZeroSpec.kind === "spot") expect(Object.is(negZeroSpec.solidity, 0)).toBe(true);

      const normDoc = normalizeDocumentData(
        makeMinimalDoc({
          colors: {
            ...createDefaultSystemSwatches(),
            SpotHigh: makeSpot("SpotHigh"),
            SpotInf: makeSpot("SpotInf"),
          },
          inkManager: {
            inks: {
              SpotHigh: { solidity: 2.5 },
              SpotInf: { solidity: Number.POSITIVE_INFINITY },
            },
          },
        }),
      );
      expect(normDoc.inkManager?.inks?.SpotHigh?.solidity).toBe(1);
      expect(normDoc.inkManager?.inks?.SpotInf).toBeUndefined();
    });

    it("P72-M-C: replaceColorInDocumentData handles unmaterialized [Black] in MixedInk and mixedInkGroups", () => {
      const doc = makeMinimalDoc({
        colors: {
          // Intentionally omit [Black] from doc.colors (unmaterialized system swatch)
          SpotA: makeSpot("SpotA"),
          SpotB: makeSpot("SpotB"),
          MixAB: {
            kind: "mixed-ink",
            components: [
              { name: "SpotA", type: "spot", tint: 50 },
              { name: "SpotB", type: "spot", tint: 50 },
            ],
          },
        },
        mixedInkGroups: [
          {
            id: "g1",
            name: "GroupAB",
            inks: [
              { name: "SpotA", type: "spot", initialPct: 50, repeat: 1, incrementPct: 10 },
              { name: "SpotB", type: "spot", initialPct: 50, repeat: 1, incrementPct: 10 },
            ],
          },
        ],
      });
      const replaced = replaceColorInDocumentData(doc, "SpotA", SYSTEM_SWATCH_BLACK);
      const mix = replaced.colors?.MixAB;
      expect(mix && "kind" in mix ? mix.kind : undefined).toBe("mixed-ink");
      if (mix && "kind" in mix && mix.kind === "mixed-ink") {
        expect(mix.components).toEqual([
          { name: "Black", type: "process", tint: 50 },
          { name: "SpotB", type: "spot", tint: 50 },
        ]);
      }
      expect(replaced.mixedInkGroups?.[0]?.inks[0]).toMatchObject({
        name: "Black",
        type: "process",
      });
    });

    it("P72-M-D: normalizeDocumentData preserves explicit tint:100 on columnRule and noteOptions.rule when color is omitted", () => {
      const doc = makeMinimalDoc({
        footnoteOptions: {
          ruleAbove: { enabled: true, weightMm: 0.5, tint: 100 },
        } as never,
        pages: [
          {
            id: "p1",
            width: 210,
            height: 297,
            children: [
              {
                id: "f1",
                type: "frame",
                left: 0,
                top: 0,
                width: 100,
                height: 100,
                children: {
                  id: "tf1",
                  columnRule: { enabled: true, width: 0.5, tint: 100 },
                  children: [],
                } as never,
              },
            ],
          } as never,
        ],
      });
      const normalized = normalizeDocumentData(doc);
      expect(normalized.footnoteOptions?.ruleAbove?.tint).toBe(100);
      const tf = normalized.pages?.[0]?.children?.[0]?.children as { columnRule?: { tint?: number } } | undefined;
      expect(tf?.columnRule?.tint).toBe(100);
    });

    it("P72-M-E: cloneSwatchSnapshot & _resolveEntry safely snapshot accessor getters and tolerate throwing getters", () => {
      let getterReads = 0;
      const statefulSpot: Record<string, unknown> = {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "StatefulSpot",
      };
      Object.defineProperty(statefulSpot, "solidity", {
        enumerable: true,
        get() {
          getterReads += 1;
          return 0.6;
        },
      });
      const throwingSpot: Record<string, unknown> = {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "ThrowSpot",
      };
      Object.defineProperty(throwingSpot, "solidity", {
        enumerable: true,
        get() {
          throw new Error("boom");
        },
      });
      const resolver = new ColorResolver();
      expect(() =>
        resolver.init({
          ...createDefaultSystemSwatches(),
          StatefulSpot: statefulSpot as never,
          ThrowSpot: throwingSpot as never,
        }),
      ).not.toThrow();
      const raw1 = resolver.rawEntry("StatefulSpot") as { solidity?: number } | undefined;
      const readsAfterInit = getterReads;
      expect(raw1?.solidity).toBe(0.6);
      expect(raw1?.solidity).toBe(0.6);
      expect(getterReads).toBe(readsAfterInit);
      expect(() => resolver.getPrintColorSpec("ThrowSpot")).not.toThrow();
    });

    it("P72-M-F: InkManager aliasTo chain resolves canonical NFC key from overrideByPlate", () => {
      const nfc = "Caf\u00e9";
      const nfd = nfc.normalize("NFD");
      const resolver = new ColorResolver();
      resolver.init({
        ...createDefaultSystemSwatches(),
        SpotA: makeSpot("SpotA"),
        [nfc]: makeSpot(nfc),
      });
      const spec = resolver.getPrintColorSpec("SpotA", {
        applyInkManagerOverrides: true,
        inkManager: {
          inks: {
            SpotA: { aliasTo: nfd },
            [nfc]: { solidity: 0.7 },
          },
        },
      });
      expect(spec.kind).toBe("spot");
      if (spec.kind === "spot") {
        expect(spec.spotName).toBe(nfc);
        expect(spec.solidity).toBe(0.7);
      }
    });
  });
});
