/**
 * Patch 73 공개 함수 공통 계약 테스트 행렬 (`P73-M-A` ~ `P73-M-K`).
 *
 * Patch 73 3단계 다회조사 확정 결함 26건과 수평 동일사례 15건의 해소를
 * 공개 진입점 × 정상·경계·적대적 입력 교차 검증으로 고정한다.
 *
 * @file src/engine/public-contract-matrix.p73.test.ts
 */

import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import type {
  BookData,
  CMYKColorSet,
  ColorSwatchEntry,
  DocumentData,
  FrameData,
  MasterPageData,
  PageData,
} from "@/types";
import { DEFAULT_ENDNOTE_OPTIONS, DEFAULT_FOOTNOTE_OPTIONS } from "@/types/layout/note.type";
import {
  ColorResolver,
  computePositiveOutlineStrokeMm,
  evaluateSwatchOverprintAllowed,
  indexColorsByEffectivePlate,
  isPlainObjectRecord,
  isSkippableImplicitBlackPaintColorName,
  isSkippableShapePaintColorName,
  isSkippableTextOutlineColorName,
  isValidInkType,
  maxPositiveFiniteMm,
  mergeMixedInkComponentsByPlate,
  normalizeSwatchEntry,
  resolveSurfacePaint,
  safeCloneArray,
  safeDeepClonePlainValue,
  safeObjectKeys,
  sanitizeSwatchForSerialization,
} from "./spot-color";
import { breakInkAliasCycles, isValidCustomSpotAliasSwatch } from "./ink-alias";
import { clampPercentZeroFallback } from "./tint";
import { applyTintToRgb, blendSubtractiveInksToRgb } from "./color-conversion";
import { normalizeDocumentData } from "./document-normalize";
import { renameColorInDocumentData } from "./color-references";
import { detectBookSyncDrift, synchronizeBookDocument } from "./book-sync";
import { updateMasterPage } from "./master-ops";
import { cloneFrameDataWithNewIds } from "@/utils/clone-layout-data";
import { DocumentEngine } from "./document-engine";
import { PageEngine } from "./page-engine";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import type { TextFrameEngine } from "./text-frame-engine";
import { ColorRegistry } from "@/resource/color-registry";
import { runP73DomRuntimeContracts } from "@/components/layout/p72-runtime-contract-probe";

const baseDoc = (partial: Partial<DocumentData> = {}): DocumentData => ({
  id: "p73-doc",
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
  extra?: Partial<{ solidity: number; inkType: "normal" | "opaque" | "opaque-ignore" | "transparent" }>,
) => ({
  kind: "base" as const,
  colorType: "spot" as const,
  colorModel: "cmyk" as const,
  spotName: name,
  cmyk,
  ...(extra ?? {}),
});

const revokedProxy = (): object => {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
};

const runNodeScript = (scriptPath: string): Promise<{ status: number; stdout: string; stderr: string }> =>
  new Promise((resolveRun) => {
    execFile(
      process.execPath,
      [scriptPath],
      { encoding: "utf8", timeout: 120_000 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolveRun({ status: code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });

describe("Patch 73 public contract matrix (P73-M-A ~ P73-M-K)", () => {
  describe("P73-M-A: safe-record non-throwing hardening & maxPositiveFiniteMm", () => {
    it("survives revoked/throwing proxies across safe-record and public entrypoints", () => {
      const revoked = revokedProxy();
      const throwingProto = new Proxy({}, { getPrototypeOf() { throw new Error("proto"); } });
      const throwingOwnKeys = new Proxy({}, { ownKeys() { throw new Error("keys"); } });
      expect(isPlainObjectRecord(revoked)).toBe(false);
      expect(isPlainObjectRecord(throwingProto)).toBe(false);
      expect(() => isPlainObjectRecord(throwingOwnKeys)).not.toThrow();
      expect(safeObjectKeys(throwingOwnKeys)).toEqual([]);

      const throwingKeysArray = new Proxy([1, 2], {
        ownKeys() {
          throw new Error("ownKeys");
        },
      });
      expect(safeCloneArray(throwingKeysArray, () => ({ ok: true, value: 1 }))).toEqual([]);
      expect(safeCloneArray(throwingKeysArray, () => ({ ok: true, value: 1 }), undefined, "abort")).toBeUndefined();

      const throwingLengthArray = new Proxy([1, 2], {
        get(target, prop, receiver) {
          if (prop === "length") throw new Error("length");
          return Reflect.get(target, prop, receiver);
        },
      });
      expect(safeCloneArray(throwingLengthArray, () => ({ ok: true, value: 1 }))).toEqual([]);
      expect(safeCloneArray(throwingLengthArray, () => ({ ok: true, value: 1 }), undefined, "abort")).toBeUndefined();

      expect(safeDeepClonePlainValue(revoked)).toBeUndefined();
      expect(() => new ColorResolver().init(revoked as never)).not.toThrow();
      expect(() => normalizeDocumentData(revoked as never)).not.toThrow();
      expect(() => breakInkAliasCycles(revoked as never)).not.toThrow();
      expect(() => sanitizeSwatchForSerialization(revoked as never)).toThrow(RangeError);
    });

    it("computes maxPositiveFiniteMm with the shared positive-finite guard", () => {
      expect(maxPositiveFiniteMm([Infinity, 2, NaN, -5])).toBe(2);
      expect(maxPositiveFiniteMm([NaN, Infinity, 0])).toBe(0);
      expect(maxPositiveFiniteMm([0.4, 0.4, -1])).toBe(0.4);
      expect(computePositiveOutlineStrokeMm(0.1, 10)).toBe(1);
    });
  });

  describe("P73-M-B: mixed-ink component merge hardening & book-sync plate key", () => {
    it("skips sparse holes in O(keys) and filters invalid components without throwing", () => {
      const sparse = new Array<unknown>(10_000);
      sparse[9_999] = { name: "SpotA", type: "spot", tint: 50 };
      const startedAt = Date.now();
      const merged = mergeMixedInkComponentsByPlate(sparse as never);
      expect(Date.now() - startedAt).toBeLessThan(1_000);
      expect(merged).toEqual([{ name: "SpotA", type: "spot", tint: 50 }]);
      expect(Object.keys(merged)).toEqual(["0"]);

      const invalid = [
        {},
        null,
        { name: 123, type: "spot", tint: 50 },
        { name: "  ", type: "spot", tint: 50 },
        { name: "SpotA", type: "other", tint: 50 },
      ];
      expect(mergeMixedInkComponentsByPlate(invalid as never)).toEqual([]);

      const throwingComp = new Proxy(
        { name: "SpotA", type: "spot", tint: 50 },
        {
          get() {
            throw new Error("getter");
          },
        },
      );
      expect(() => mergeMixedInkComponentsByPlate([throwingComp] as never)).not.toThrow();
      expect(mergeMixedInkComponentsByPlate([throwingComp] as never)).toEqual([]);
    });

    it("merges two NFC-remapped keys sharing one spotName in book-sync", () => {
      const nfc = "Caf\u00e9";
      const nfd = "Cafe\u0301";
      const source = baseDoc({
        colors: {
          [nfc]: spot("SharedSpot"),
          MixSync: {
            kind: "mixed-ink",
            components: [
              { name: nfc, type: "spot", tint: 50 },
              { name: nfd, type: "spot", tint: 30 },
            ],
          },
        },
      });
      const target = baseDoc({
        colors: {
          [nfd]: spot("SharedSpot"),
        },
      });
      const { document: synced } = synchronizeBookDocument(source, target, { colors: true });
      const mix = synced.colors?.MixSync;
      expect(mix && "kind" in mix && mix.kind === "mixed-ink").toBe(true);
      if (mix && "kind" in mix && mix.kind === "mixed-ink") {
        expect(mix.components).toHaveLength(1);
        expect(mix.components[0]?.name).toBe(nfc);
        expect(mix.components[0]?.tint).toBeCloseTo(65, 6);
      }
    });

    it("skips throwing array index getters without pushing undefined while preserving explicit densified undefined slots", () => {
      const throwingIndexArr: unknown[] = [{ name: "SpotA", type: "spot", tint: 40 }];
      Object.defineProperty(throwingIndexArr, 1, {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error("index getter boom");
        },
      });
      throwingIndexArr[2] = { name: "SpotA", type: "spot", tint: 30 };

      const fromThrowingGetter = mergeMixedInkComponentsByPlate(throwingIndexArr as never);
      expect(fromThrowingGetter).toHaveLength(1);
      expect(fromThrowingGetter[0]).toMatchObject({ name: "SpotA", type: "spot" });
      expect(fromThrowingGetter[0]?.tint).toBeCloseTo(58, 6);

      const throwingIndexProxy = new Proxy(
        [
          { name: "SpotA", type: "spot", tint: 40 },
          { name: "SpotB", type: "spot", tint: 20 },
        ],
        {
          get(target, prop, receiver) {
            if (prop === "1") throw new Error("proxy index boom");
            return Reflect.get(target, prop, receiver);
          },
        },
      );
      const fromProxy = mergeMixedInkComponentsByPlate(throwingIndexProxy as never);
      expect(fromProxy).toEqual([{ name: "SpotA", type: "spot", tint: 40 }]);

      // Ratified P69.2-M-A contract: explicit densified undefined own slot is preserved
      const explicitUndefined = [undefined, { name: "SpotA", type: "spot", tint: 50 }];
      const preserved = mergeMixedInkComponentsByPlate(explicitUndefined as never);
      expect(preserved).toHaveLength(2);
      expect(0 in preserved).toBe(true);
      expect(preserved[0]).toBeUndefined();
      expect(preserved[1]).toEqual({ name: "SpotA", type: "spot", tint: 50 });
    });
  });

  describe("P73-M-C: implicit-black paint skip, VALID_INK_TYPES, effective plate index", () => {
    it("keeps empty/default text paint visible while explicit skips remain skippable", () => {
      for (const visible of ["", "   ", "default", " default ", undefined, null]) {
        expect(isSkippableImplicitBlackPaintColorName(visible)).toBe(false);
      }
      for (const skipped of ["[None]", " [none] ", "__proto__", "constructor"]) {
        expect(isSkippableImplicitBlackPaintColorName(skipped)).toBe(true);
      }
      expect(isSkippableShapePaintColorName("default")).toBe(true);
      expect(isSkippableTextOutlineColorName("default")).toBe(true);
      expect(isValidInkType("normal")).toBe(true);
      expect(isValidInkType("opaque")).toBe(true);
      expect(isValidInkType("opaque-ignore")).toBe(true);
      expect(isValidInkType("transparent")).toBe(true);
      expect(isValidInkType("Opaque")).toBe(false);
      expect(isValidInkType("bogus")).toBe(false);
    });

    it("indexes custom spots over colliding process keys and by effective spotName", () => {
      const colors: CMYKColorSet = {
        ProcessConflict: {
          kind: "base",
          colorType: "process",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 0, y: 0, k: 255 },
        },
        SpotKey: spot("ProcessConflict"),
        PlainProcess: {
          kind: "base",
          colorType: "process",
          colorModel: "cmyk",
          cmyk: { c: 255, m: 0, y: 0, k: 0 },
        },
      };
      const index = indexColorsByEffectivePlate(colors, (key, entry) => {
        const normalized = normalizeSwatchEntry(entry as ColorSwatchEntry);
        if (
          normalized.kind !== "base" ||
          normalized.colorType !== "spot" ||
          normalized.systemRole !== undefined
        ) {
          return { isCustomSpot: false };
        }
        return {
          isCustomSpot: true,
          effectiveSpotName: normalized.spotName ?? key,
        };
      });
      const conflict = index.get("processconflict");
      expect(conflict?.isCustomSpot).toBe(true);
      expect(conflict?.key).toBe("SpotKey");
      expect(conflict?.effectivePlateName).toBe("ProcessConflict");
      expect(index.get("spotkey")?.key).toBe("SpotKey");
      expect(index.get("plainprocess")?.isCustomSpot).toBe(false);
    });
  });

  describe("P73-M-D: surface paint normalization & percentage clamp SSOT", () => {
    it("normalizes padded/lowercase system swatches before overprint eligibility", () => {
      expect(evaluateSwatchOverprintAllowed(" [Paper] ")).toBe(false);
      expect(evaluateSwatchOverprintAllowed("[paper]")).toBe(false);
      expect(evaluateSwatchOverprintAllowed(" [None] ")).toBe(false);
      expect(evaluateSwatchOverprintAllowed("[Black]", { tint: 100 })).toBe(true);
      expect(evaluateSwatchOverprintAllowed("[Black]", { tint: 0 })).toBe(false);
    });

    it("falls back to implicit [Black] for backend-less text-outline and normalizes numeric edge cases", () => {
      const outline = resolveSurfacePaint({
        kind: "text-outline",
        colorName: "",
        strokeWidthMm: 1,
      });
      expect(outline.visible).toBe(true);
      expect(outline.cssColor).toBe("#000000");

      expect(Object.is(clampPercentZeroFallback(-0), 0)).toBe(true);
      expect(clampPercentZeroFallback(Number.NaN)).toBe(0);
      expect(clampPercentZeroFallback(150)).toBe(100);

      const tinted = applyTintToRgb({ r: 0, g: 0, b: 0 }, 100);
      expect(Object.is(tinted.r, 0)).toBe(true);
      expect(Object.is(tinted.g, 0)).toBe(true);
      expect(Object.is(tinted.b, 0)).toBe(true);
      const nanTint = applyTintToRgb({ r: 0, g: 0, b: 0 }, Number.NaN);
      expect(nanTint).toEqual({ r: 255, g: 255, b: 255 });

      const blended = blendSubtractiveInksToRgb([{ rgb: { r: 0, g: 0, b: 0 }, tintPct: 100 }]);
      expect(Object.is(blended.r, 0)).toBe(true);
      expect(Object.is(blended.g, 0)).toBe(true);
      expect(Object.is(blended.b, 0)).toBe(true);
      expect(blendSubtractiveInksToRgb([{ rgb: { r: 0, g: 0, b: 0 }, tintPct: Number.NaN }])).toEqual({
        r: 255,
        g: 255,
        b: 255,
      });
    });
  });

  describe("P73-M-E: DOM runtime border/decoration SSOT", () => {
    it("runs the P73 DOM runtime contract probe (Infinity/NaN border widths)", async () => {
      await runP73DomRuntimeContracts();
    });
  });

  describe("P73-M-F: swatch payload validation & throwing getter fallback", () => {
    it("rejects invalid custom spot alias payloads while accepting valid cmyk/lab spots", () => {
      expect(
        isValidCustomSpotAliasSwatch("BadCmyk", {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          spotName: "BadCmyk",
          cmyk: { c: Number.NaN, m: 0, y: 0, k: 0 },
        }),
      ).toBe(false);
      expect(
        isValidCustomSpotAliasSwatch("BadLab", {
          kind: "base",
          colorType: "spot",
          colorModel: "lab",
          spotName: "BadLab",
          lab: { l: 50, a: 0, b: 0 },
        }),
      ).toBe(true);
      expect(
        isValidCustomSpotAliasSwatch("BadModel", {
          kind: "base",
          colorType: "spot",
          colorModel: "rgb",
          spotName: "BadModel",
        }),
      ).toBe(false);
    });

    it("falls back to process K100 instead of fabricating a spot spec for broken cmyk getters", () => {
      const throwingCmyk = Object.defineProperty(
        {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          spotName: "ThrowingCmyk",
        },
        "cmyk",
        {
          enumerable: true,
          get() {
            throw new Error("cmyk getter");
          },
        },
      );
      const resolver = new ColorResolver();
      resolver.init({
        ThrowingCmyk: throwingCmyk as unknown as ColorSwatchEntry,
        NanCmyk: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          spotName: "NanCmyk",
          cmyk: { c: Number.NaN, m: 0, y: 0, k: 0 },
        },
      });
      for (const name of ["ThrowingCmyk", "NanCmyk"]) {
        const spec = resolver.getPrintColorSpec(name);
        expect(spec.kind).toBe("process");
        if (spec.kind === "process") {
          expect(spec.cmyk).toEqual({ c: 0, m: 0, y: 0, k: 255 });
        }
      }
    });
  });

  describe("P73-M-G: K100 overprint symmetry, alias metadata, aliasTo validation, DeviceN inkType", () => {
    it("suppresses auto-overprint symmetrically for converted SpotK100 and Mix([SpotK100])", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotK100: spot("SpotK100", { c: 0, m: 0, y: 0, k: 255 }),
        MixK100: {
          kind: "mixed-ink",
          components: [{ name: "SpotK100", type: "spot", tint: 100 }],
        },
      });
      const inkManager = { allSpotsToProcess: true };
      const single = resolver.getPrintColorSpec("SpotK100", {
        applyInkManagerOverrides: true,
        isTextOrLine: true,
        inkManager,
      });
      const mix = resolver.getPrintColorSpec("MixK100", {
        applyInkManagerOverrides: true,
        isTextOrLine: true,
        inkManager,
      });
      expect(single.kind).toBe("process");
      expect(mix.kind).toBe("process");
      for (const spec of [single, mix]) {
        if (spec.kind === "process") {
          expect(spec.cmyk.k).toBeCloseTo(255, 6);
          expect(spec.overprint).toBeUndefined();
          expect(spec.overprintMode).toBeUndefined();
        }
      }
    });

    it("applies canonical alias alternate/solidity consistently across single and DeviceN specs", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotRed: spot("SpotRed", { c: 0, m: 255, y: 255, k: 0 }, { solidity: 0.4 }),
        SpotBlue: spot("SpotBlue", { c: 255, m: 0, y: 0, k: 0 }, { solidity: 0.8 }),
        MixRedOnly: {
          kind: "mixed-ink",
          components: [{ name: "SpotRed", type: "spot", tint: 100 }],
        },
        MixBoth: {
          kind: "mixed-ink",
          components: [
            { name: "SpotRed", type: "spot", tint: 50 },
            { name: "SpotBlue", type: "spot", tint: 50 },
          ],
        },
        MixBothReverse: {
          kind: "mixed-ink",
          components: [
            { name: "SpotBlue", type: "spot", tint: 50 },
            { name: "SpotRed", type: "spot", tint: 50 },
          ],
        },
      });
      const inkManager = { inks: { SpotRed: { aliasTo: "SpotBlue" } } };
      const expectedAlternate = { model: "cmyk", cmyk: { c: 255, m: 0, y: 0, k: 0 } };

      const single = resolver.getPrintColorSpec("SpotRed", {
        applyInkManagerOverrides: true,
        inkManager,
      });
      expect(single.kind).toBe("spot");
      if (single.kind === "spot") {
        expect(single.spotName).toBe("SpotBlue");
        expect(single.alternate).toEqual(expectedAlternate);
        expect(single.solidity).toBe(0.8);
      }

      for (const mixName of ["MixRedOnly", "MixBoth", "MixBothReverse"]) {
        const mix = resolver.getPrintColorSpec(mixName, {
          applyInkManagerOverrides: true,
          inkManager,
        });
        expect(mix.kind).toBe("devicen");
        if (mix.kind === "devicen") {
          expect(mix.colorants).toHaveLength(1);
          const colorant = mix.colorants[0];
          expect(colorant?.name).toBe("SpotBlue");
          expect(colorant?.alternate).toEqual(expectedAlternate);
          expect(colorant?.solidity).toBe(0.8);
        }
      }
    });

    it("ignores forbidden aliasTo targets and preserves DeviceN inkType overrides", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotRed: spot("SpotRed", { c: 0, m: 255, y: 255, k: 0 }, { solidity: 0.4 }),
        SpotIT1: spot("SpotIT1", { c: 0, m: 255, y: 0, k: 0 }, { inkType: "opaque" }),
        SpotIT2: spot("SpotIT2", { c: 255, m: 0, y: 0, k: 0 }, { inkType: "transparent" }),
        MixIT: {
          kind: "mixed-ink",
          components: [
            { name: "SpotIT1", type: "spot", tint: 50 },
            { name: "SpotIT2", type: "spot", tint: 50 },
          ],
        },
      });
      for (const badTarget of ["[None]", "[Black]", "[Paper]", "[Registration]"]) {
        const spec = resolver.getPrintColorSpec("SpotRed", {
          applyInkManagerOverrides: true,
          inkManager: { inks: { SpotRed: { aliasTo: badTarget } } },
        });
        expect(spec.kind).toBe("spot");
        if (spec.kind === "spot") {
          expect(spec.spotName).toBe("SpotRed");
        }
      }

      const baseMix = resolver.getPrintColorSpec("MixIT");
      expect(baseMix.kind).toBe("devicen");
      if (baseMix.kind === "devicen") {
        const byName = new Map(baseMix.colorants.map((c) => [c.name, c]));
        expect(byName.get("SpotIT1")?.inkType).toBe("opaque");
        expect(byName.get("SpotIT2")?.inkType).toBe("transparent");
      }

      const overridden = resolver.getPrintColorSpec("MixIT", {
        applyInkManagerOverrides: true,
        inkManager: {
          inks: {
            SpotIT1: { inkType: "opaque-ignore" },
            SpotIT2: { inkType: "normal" },
          },
        },
      });
      expect(overridden.kind).toBe("devicen");
      if (overridden.kind === "devicen") {
        const byName = new Map(overridden.colorants.map((c) => [c.name, c]));
        expect(byName.get("SpotIT1")?.inkType).toBe("opaque-ignore");
        expect(byName.get("SpotIT2")?.inkType).toBe("normal");
      }
    });
  });

  describe("P73-M-H: effective plate index application & rename guards", () => {
    it("preserves aliasTo ProcessConflict when a custom spot shares the process key plate", () => {
      const normalized = normalizeDocumentData(
        baseDoc({
          colors: {
            ProcessConflict: {
              kind: "base",
              colorType: "process",
              colorModel: "cmyk",
              cmyk: { c: 0, m: 0, y: 0, k: 255 },
            },
            SpotKey: spot("ProcessConflict"),
            AliasSource: spot("AliasSource"),
          },
          inkManager: {
            inks: {
              AliasSource: { aliasTo: "ProcessConflict" },
            },
          },
        }),
      );
      expect(normalized.inkManager?.inks?.AliasSource?.aliasTo).toBe("ProcessConflict");
    });

    it("preserves spotName-keyed overrides and resolves swatch-key overrides for spotName !== swatchKey", () => {
      const colors: CMYKColorSet = {
        SpotKey: spot("SharedSpot", { c: 0, m: 255, y: 0, k: 0 }, { solidity: 0.1 }),
        MixSpotKey: {
          kind: "mixed-ink",
          components: [{ name: "SpotKey", type: "spot", tint: 100 }],
        },
      };
      const resolver = new ColorResolver();
      resolver.init(colors);
      const inkManager = { inks: { SpotKey: { solidity: 0.65 } } };
      const single = resolver.getPrintColorSpec("SpotKey", {
        applyInkManagerOverrides: true,
        inkManager,
      });
      expect(single.kind).toBe("spot");
      if (single.kind === "spot") {
        expect(single.spotName).toBe("SharedSpot");
        expect(single.solidity).toBe(0.65);
      }
      const mix = resolver.getPrintColorSpec("MixSpotKey", {
        applyInkManagerOverrides: true,
        inkManager,
      });
      expect(mix.kind).toBe("devicen");
      if (mix.kind === "devicen") {
        expect(mix.colorants[0]?.name).toBe("SharedSpot");
        expect(mix.colorants[0]?.solidity).toBe(0.65);
      }

      const source = baseDoc({
        colors: {
          SpotKey: spot("SharedSpot"),
          AliasSource: spot("AliasSource"),
        },
        inkManager: {
          inks: {
            SharedSpot: { solidity: 0.4 },
            AliasSource: { aliasTo: "SharedSpot" },
          },
        },
      });
      const { document: synced } = synchronizeBookDocument(source, baseDoc(), { colors: true });
      expect(synced.inkManager?.inks?.SharedSpot?.solidity).toBe(0.4);
      expect(synced.inkManager?.inks?.AliasSource?.aliasTo).toBe("SharedSpot");
    });

    it("blocks inkManager collisions and non-spot NFC/plate collisions in renameColorInDocumentData", () => {
      const docWithInkConflict = baseDoc({
        colors: { SpotA: spot("SpotA") },
        inkManager: {
          inks: {
            SpotA: { solidity: 0.2 },
            SpotB: { solidity: 0.8 },
          },
        },
      });
      expect(() => renameColorInDocumentData(docWithInkConflict, "SpotA", "SpotB")).toThrow();
      expect(() =>
        renameColorInDocumentData(
          baseDoc({
            colors: { SpotA: spot("SpotA") },
            inkManager: { inks: { SpotB: { solidity: 0.8 } } },
          }),
          "SpotA",
          "SpotB",
        ),
      ).not.toThrow();

      const nfc = "Caf\u00e9";
      const nfd = "Cafe\u0301";
      const docWithSpotCollision = baseDoc({
        colors: {
          ProcessRed: { c: 0, m: 255, y: 255, k: 0 },
          Spoté: spot(nfc),
        },
      });
      expect(() => renameColorInDocumentData(docWithSpotCollision, "ProcessRed", nfd)).toThrow();
      expect(() => renameColorInDocumentData(docWithSpotCollision, "ProcessRed", nfc.toUpperCase())).toThrow();
      expect(() => renameColorInDocumentData(docWithSpotCollision, "ProcessRed", "ProcessGreen")).not.toThrow();
    });
  });

  describe("P73-M-I: docDefaults/tableStories relayout & color revision cache invalidation", () => {
    it("relayouts pages and table stories when docDefaults textStyle/paragraphStyle change", async () => {
      const font = FontLoaderEngineImpl.create();
      await font.init([{ family: "sans-serif", ttfFilename: "", base64Data: "" }]);
      const color = ColorRegistryEngineImpl.create();
      color.init({});
      const pageData: PageData = {
        id: "p73-p1",
        pageNumber: 1,
        width: 120,
        height: 120,
        columns: 1,
        gap: 0,
        paragraphStyle: {},
        textStyle: {},
        children: [
          {
            type: "frame",
            id: "p73-f1",
            position: "absolute",
            left: 10,
            top: 10,
            width: 80,
            height: 40,
            children: {
              type: "text-frame",
              id: "p73-tf1",
              content: "가나다",
              paragraphStyle: {},
              textStyle: {},
            },
          },
        ],
      };
      const doc = baseDoc({
        pages: [pageData],
        textStyle: { fontFamily: "sans-serif", fontSize: 4 },
        paragraphStyle: { lineGap: 1.25 },
      });
      const engine = DocumentEngine.create(doc, font, color, 96 / 25.4);
      const pe = PageEngine.create(pageData, font, color, 96 / 25.4);
      pe.layout(pageData.children ?? []);
      engine.adoptPageEngines([pe]);

      let relayoutCalls = 0;
      const originalRelayout = pe.relayoutWithLiveChildren.bind(pe);
      pe.relayoutWithLiveChildren = () => {
        relayoutCalls += 1;
        originalRelayout();
      };
      engine.data = {
        ...doc,
        textStyle: { ...doc.textStyle, fontSize: 6 },
        paragraphStyle: { ...doc.paragraphStyle, lineGap: 1.5 },
      };
      engine.adoptPageEngines([pe]);
      expect(relayoutCalls).toBeGreaterThan(0);
      const tf = pe.findEngineById("p73-tf1") as TextFrameEngine;
      tf.layoutText();
      expect(tf.effectiveTextStyle.fontSize).toBe(6);
      expect(tf.effectiveParagraphStyle.lineGap).toBe(1.5);

      const engineInternal = engine as unknown as {
        _data: DocumentData;
        _layoutTableStories: () => unknown;
      };
      engineInternal._data = {
        ...engineInternal._data,
        tableStories: [{ id: "p73-ts1", frameIds: ["p73-f1"] }],
      };
      let tableStoryCalls = 0;
      engineInternal._layoutTableStories = () => {
        tableStoryCalls += 1;
        return [];
      };
      engine.data = {
        ...engineInternal._data,
        textStyle: { ...engineInternal._data.textStyle, fontSize: 7 },
      };
      engine.adoptPageEngines([pe]);
      expect(tableStoryCalls).toBeGreaterThan(0);
    });

    it("invalidates text draw/style caches on colorRegistry.revision and clears char caches on reset", async () => {
      const font = FontLoaderEngineImpl.create();
      await font.init([{ family: "sans-serif", ttfFilename: "", base64Data: "" }]);
      const color = ColorRegistryEngineImpl.create();
      color.init({ SpotA: spot("SpotA") });
      const pageData: PageData = {
        id: "p73-cache-p1",
        pageNumber: 1,
        width: 120,
        height: 120,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.25 },
        textStyle: { fontFamily: "sans-serif", fontSize: 4 },
        children: [
          {
            type: "frame",
            id: "p73-cache-f1",
            position: "absolute",
            left: 10,
            top: 10,
            width: 80,
            height: 40,
            children: {
              type: "text-frame",
              id: "p73-cache-tf1",
              content: "가나다",
              paragraphStyle: {},
              textStyle: { outline: 0.1, outlineColor: "SpotA" },
            },
          },
        ],
      };
      const page = PageEngine.create(pageData, font, color, 96 / 25.4);
      page.layout(pageData.children ?? []);
      const tf = page.findEngineById("p73-cache-tf1") as TextFrameEngine;
      tf.layoutText();
      const internal = tf as unknown as {
        _layoutCache: { colorRev: number } | null;
        _drawListCache: unknown;
        _charOuterStyleCache: unknown;
        _charFlatStyleTextCache: unknown;
        _charFlatStyleTopCache: unknown;
        _charStyleKey(char: string, inlineStyle: unknown, lineMaxFontSize: unknown): string;
        resetIncrementalState(): void;
      };
      expect(internal._layoutCache?.colorRev).toBe(color.revision);
      const keyBefore = internal._charStyleKey("가", undefined, undefined);
      void tf.drawList;
      expect(internal._drawListCache).not.toBeNull();

      color.init({ SpotA: spot("SpotA") });
      tf.layoutText();
      expect(internal._drawListCache).toBeNull();
      expect(internal._layoutCache?.colorRev).toBe(color.revision);
      const keyAfter = internal._charStyleKey("가", undefined, undefined);
      expect(keyAfter).not.toBe(keyBefore);
      expect(keyAfter).toContain(`|r${color.revision}`);

      const cachesBefore = [
        internal._charOuterStyleCache,
        internal._charFlatStyleTextCache,
        internal._charFlatStyleTopCache,
      ];
      internal.resetIncrementalState();
      expect(internal._charOuterStyleCache).not.toBe(cachesBefore[0]);
      expect(internal._charFlatStyleTextCache).not.toBe(cachesBefore[1]);
      expect(internal._charFlatStyleTopCache).not.toBe(cachesBefore[2]);
    });
  });

  describe("P73-M-J: book-sync option gating, master patch symmetry, deep clone isolation", () => {
    it("keeps disabled slices untouched during NFC remap and matches drift detection", () => {
      const nfc = "Caf\u00e9";
      const nfd = "Cafe\u0301";
      const footnoteOptions = {
        ...DEFAULT_FOOTNOTE_OPTIONS,
        ruleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.ruleAbove, color: nfd },
        continuationRuleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.continuationRuleAbove, color: nfd },
      };
      const endnoteOptions = {
        ...DEFAULT_ENDNOTE_OPTIONS,
        title: "Endnotes",
        ruleAbove: { width: 1, color: nfd },
        continuationRuleAbove: { width: 1, color: nfd },
      } as unknown as NonNullable<DocumentData["endnoteOptions"]>;
      const endnoteOptionsSource = {
        ...DEFAULT_ENDNOTE_OPTIONS,
        title: "Endnotes",
        ruleAbove: { width: 1, color: nfc },
        continuationRuleAbove: { width: 1, color: nfc },
      } as unknown as NonNullable<DocumentData["endnoteOptions"]>;
      const source = baseDoc({
        colors: { [nfc]: spot(nfc) },
        styles: [{ name: "Body", textStyle: { color: nfc } }],
        masters: [
          {
            id: "src-m1",
            prefix: "A",
            name: "Master",
            textStyle: { color: nfc },
            pages: [{ width: 100, height: 100, columns: 1, gap: 0, paragraphStyle: {}, textStyle: {}, children: [] }],
          },
        ],
        footnoteOptions: {
          ...footnoteOptions,
          ruleAbove: { ...footnoteOptions.ruleAbove, color: nfc },
        },
        endnoteOptions: endnoteOptionsSource,
      });
      const target = baseDoc({
        colors: { [nfd]: spot(nfd) },
        styles: [{ name: "Body", textStyle: { color: nfd } }],
        masters: [
          {
            id: "tgt-m1",
            prefix: "A",
            name: "Master",
            textStyle: { color: nfd },
            pages: [{ width: 100, height: 100, columns: 1, gap: 0, paragraphStyle: {}, textStyle: {}, children: [] }],
          },
        ],
        footnoteOptions,
        endnoteOptions,
      });
      const options = {
        colors: true,
        masters: false,
        paragraphStyles: false,
        characterStyles: false,
        styles: false,
        footnoteOptions: false,
        endnoteOptions: false,
      } as unknown as Parameters<typeof synchronizeBookDocument>[2];
      const { document: synced } = synchronizeBookDocument(source, target, options);
      expect(synced.colors && Object.prototype.hasOwnProperty.call(synced.colors, nfc)).toBe(true);
      expect(synced.styles?.[0]?.textStyle?.color).toBe(nfd);
      expect(synced.masters?.[0]?.textStyle?.color).toBe(nfd);
      expect(
        (synced.footnoteOptions as unknown as { ruleAbove?: { color?: string } }).ruleAbove?.color,
      ).toBe(nfd);
      expect(
        (synced.endnoteOptions as unknown as { ruleAbove?: { color?: string } }).ruleAbove?.color,
      ).toBe(nfd);

      const book: BookData = {
        id: "p73-book",
        name: "Book",
        documents: [
          { id: "p73-src", title: "Src", sourceRef: "s" },
          { id: "p73-tgt", title: "Tgt", sourceRef: "t" },
        ],
        styleSourceDocumentId: "p73-src",
      };
      const drift = detectBookSyncDrift(
        book,
        new Map([
          ["p73-src", source],
          ["p73-tgt", synced],
        ]),
        options,
      );
      expect(drift.driftedDocumentIds).toEqual([]);
    });

    it("persists patched master styles and styleName on expansion", () => {
      const baseMaster = {
        id: "m1",
        prefix: "A",
        name: "Master",
        textStyle: { color: "SpotA" },
        pages: [
          {
            width: 100,
            height: 100,
            columns: 1,
            gap: 0,
            paragraphStyle: {},
            textStyle: {},
            children: [],
          },
        ],
      } as unknown as MasterPageData;
      const doc = baseDoc({ masters: [baseMaster] });
      const next = updateMasterPage(doc, "m1", {
        styleName: "BodyStyle",
        textStyle: { color: "SpotB" },
        paragraphStyle: { lineGap: 1.5 },
        pageCount: 2,
      });
      const master = next.masters?.[0] as unknown as {
        styleName?: string;
        textStyle?: { color?: string };
        paragraphStyle?: { lineGap?: number };
        pages: Array<{ styleName?: string }>;
      };
      expect(master.styleName).toBe("BodyStyle");
      expect(master.textStyle?.color).toBe("SpotB");
      expect(master.paragraphStyle?.lineGap).toBe(1.5);
      expect(master.pages).toHaveLength(2);
      expect(master.pages[1]?.styleName).toBe("BodyStyle");
    });

    it("deep clones nested style/line data in cloned frame subtrees", () => {
      const original = {
        type: "frame",
        id: "p73-clone-f",
        position: "absolute",
        left: 0,
        top: 0,
        width: 20,
        height: 20,
        lineStyle: { strokeColor: "SpotA", strokeWidth: 1 },
        children: [
          {
            type: "text-frame",
            id: "p73-clone-tf",
            content: [{ content: "A", textInlineStyle: { color: "SpotA" } }],
            paragraphStyle: { listStyle: { markerStyle: { color: "SpotA" } } },
            textStyle: { color: "SpotA" },
          },
          {
            type: "image",
            id: "p73-clone-img",
            url: "img.png",
            placedSpotInks: [
              {
                spotName: "SpotA",
                alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 } },
                sourceFormat: "pdf",
              },
            ],
          },
        ],
      } as unknown as FrameData;
      const cloned = cloneFrameDataWithNewIds(original);
      expect(cloned.id).not.toBe(original.id);
      const clonedChildren = cloned.children as unknown as Array<{
        id: string;
        textStyle?: { color?: string };
        content?: Array<{ textInlineStyle?: { color?: string } }>;
        paragraphStyle?: { listStyle?: { markerStyle?: { color?: string } } };
        placedSpotInks?: Array<{ spotName: string }>;
      }>;
      expect(clonedChildren[0]?.id).not.toBe("p73-clone-tf");
      expect(clonedChildren[1]?.id).not.toBe("p73-clone-img");
      (cloned.lineStyle as { strokeColor?: string }).strokeColor = "SpotB";
      clonedChildren[0]!.textStyle!.color = "SpotB";
      clonedChildren[0]!.content![0]!.textInlineStyle!.color = "SpotB";
      clonedChildren[0]!.paragraphStyle!.listStyle!.markerStyle!.color = "SpotB";
      clonedChildren[1]!.placedSpotInks![0]!.spotName = "SpotB";

      expect(original.lineStyle?.strokeColor).toBe("SpotA");
      const originalChildren = original.children as unknown as Array<{
        textStyle?: { color?: string };
        content?: Array<{ textInlineStyle?: { color?: string } }>;
        paragraphStyle?: { listStyle?: { markerStyle?: { color?: string } } };
        placedSpotInks?: Array<{ spotName: string }>;
      }>;
      expect(originalChildren[0]!.textStyle!.color).toBe("SpotA");
      expect(originalChildren[0]!.content![0]!.textInlineStyle!.color).toBe("SpotA");
      expect(originalChildren[0]!.paragraphStyle!.listStyle!.markerStyle!.color).toBe("SpotA");
      expect(originalChildren[1]!.placedSpotInks![0]!.spotName).toBe("SpotA");
    });
  });

  describe("P73-M-K: async generation guards & S-1/S-2 gate bypass blocking", () => {
    it("discards stale ColorRegistry.init() loads that resolve out of order", async () => {
      const registry = ColorRegistry.getInstance();
      const resolvers: Array<(value: CMYKColorSet) => void> = [];
      ColorRegistry.registerLoader(
        () =>
          new Promise<CMYKColorSet>((resolveLoad) => {
            resolvers.push(resolveLoad);
          }),
      );
      try {
        const loadA = registry.init();
        const loadB = registry.init();
        expect(resolvers).toHaveLength(2);
        resolvers[1]!({
          Latest: { c: 0, m: 0, y: 0, k: 0 },
        });
        await loadB;
        const revisionAfterB = registry.revision;
        resolvers[0]!({
          Stale: { c: 255, m: 0, y: 0, k: 0 },
        });
        await loadA;
        expect(registry.revision).toBe(revisionAfterB);
        expect(() => registry.get("Latest")).not.toThrow();
        expect(() => registry.get("Stale")).not.toThrow();
        expect(registry.get("Stale")).toEqual({ c: 0, m: 0, y: 0, k: 255 });
      } finally {
        ColorRegistry.resetLoader();
      }
    });

    it("blocks the new S-1/S-2 bypass vectors while keeping current src at 0 violations", async () => {
      const pkgRoot = resolve(__dirname, "..", "..");
      const script = resolve(pkgRoot, "scripts/verify-spot-color-ssot.mjs");
      const scriptTest = resolve(pkgRoot, "scripts/verify-spot-color-ssot.test.mjs");
      const mainRun = await runNodeScript(script);
      expect(mainRun.status).toBe(0);
      expect(mainRun.stdout).toContain("0 violations");
      const testRun = await runNodeScript(scriptTest);
      expect(testRun.status).toBe(0);
      expect(testRun.stdout).toContain("PASS (33 blocked, 16 allowed)");
    }, 180_000);
  });
});
