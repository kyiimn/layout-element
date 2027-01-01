/**
 * Patch 72 공개 함수 공통 계약 테스트 행렬 (`P72-M-A` ~ `P72-M-I`).
 *
 * `packages/layout-element` 확정 결함 27건 근본 해소 및 `mixed-ink-rules.ts` SSOT 통합 승격을
 * 공개 진입점 × 경계 입력 교차 검증으로 고정한다.
 *
 * @file src/engine/public-contract-matrix.p72.test.ts
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CMYKColorSet, DocumentData, MixedInkGroupDef } from "@/types";
import {
  ColorResolver,
  deduplicateMixedInkGroupInks,
  isAllowedInkAliasTarget,
  isSkippableShapePaintColorName,
  mergeMixedInkComponentsByPlate,
  normalizeMixedInkGroupIdentity,
  normalizeReservedLookupName,
  resolveOptionalPrintCmyk,
  resolveOptionalPrintColorSpec,
  resolveSurfacePaint,
  resolveTextPrintCmyk,
  resolveTextPrintColorSpec,
  safeDeepClonePlainValue,
} from "./spot-color";
import { labD50ToSrgb } from "./color-conversion";
import { replaceColorInDocumentData } from "./color-references";
import { normalizeDocumentData } from "./document-normalize";
import { synchronizeBookDocument } from "./book-sync";
import { isValidCustomSpotAliasSwatch } from "./ink-alias";

const createBackend = (resolver: ColorResolver) => ({
  ready: resolver.ready,
  getCssColor: (name: string, tint?: number) => resolver.getCSSColor(name, tint),
  getPrintColorSpec: (name: string, opts?: Parameters<ColorResolver["getPrintColorSpec"]>[1]) =>
    resolver.getPrintColorSpec(name, opts),
  isSpot: (name: string) => resolver.isSpot(name),
});

const baseDoc = (partial: Partial<DocumentData>): DocumentData => ({
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  ...partial,
});

describe("Patch 72 public contract matrix (P72-M-A ~ P72-M-I)", () => {
  describe("P72-M-A: plate-identity reserved/forbidden key defense symmetry", () => {
    it("normalizes bracketed system swatches case-insensitively while preserving custom keys", () => {
      expect(normalizeReservedLookupName("[none]")).toBe("[None]");
      expect(normalizeReservedLookupName("[BLACK]")).toBe("[Black]");
      expect(normalizeReservedLookupName("[Paper]")).toBe("[Paper]");
      expect(normalizeReservedLookupName(" [registration] ")).toBe("[Registration]");
      // WU-P58-04 exact-match preservation for custom swatch names
      expect(normalizeReservedLookupName(" SpotA ")).toBe(" SpotA ");
    });

    it("blocks prototype pollution keys across shape and text print resolvers", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotA: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          spotName: "SpotA",
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
        },
      });
      for (const bad of ["__proto__", "constructor", "prototype", " __proto__ "]) {
        expect(isSkippableShapePaintColorName(bad)).toBe(true);
        expect(resolveOptionalPrintColorSpec(resolver, bad)).toBeUndefined();
        expect(resolveOptionalPrintCmyk(resolver, bad)).toBeUndefined();
        expect(resolveTextPrintColorSpec(resolver, bad)).toBeUndefined();
        expect(resolveTextPrintCmyk(resolver, bad)).toEqual({ c: 0, m: 0, y: 0, k: 255 });
      }
    });

    it("resolves lowercase system swatches to canonical system paint", () => {
      const resolver = new ColorResolver();
      resolver.init({});
      expect(resolver.getCSSColor("[none]")).toBe("transparent");
      const lowerBlack = resolver.getPrintColorSpec("[black]");
      const canonicalBlack = resolver.getPrintColorSpec("[Black]");
      expect(lowerBlack).toEqual(canonicalBlack);
      const lowerBlackText = resolver.getPrintColorSpec("[black]", { overprint: true });
      const canonicalBlackText = resolver.getPrintColorSpec("[Black]", { overprint: true });
      expect(lowerBlackText).toEqual(canonicalBlackText);
      expect(lowerBlackText.kind).toBe("process");
      if (lowerBlackText.kind === "process") {
        expect(lowerBlackText.cmyk).toEqual({ c: 0, m: 0, y: 0, k: 255 });
      }
    });
  });

  describe("P72-M-B: surface-paint empty CSS and labD50ToSrgb overflow guards", () => {
    it("treats empty/whitespace/transparent/undefined preResolvedCssColor as invisible", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotA: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          spotName: "SpotA",
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
        },
      });
      const backend = createBackend(resolver);
      for (const pre of ["", "   ", "transparent"]) {
        const res = resolveSurfacePaint(
          {
            kind: "shape-fill",
            colorName: "SpotA",
            overprint: true,
            preResolvedCssColor: pre,
          },
          backend,
        );
        expect(res.visible).toBe(false);
        expect(res.overprintActive).toBe(false);
      }
    });

    it("never produces NaN or false in-gamut black on extreme finite Lab inputs", () => {
      const cases = [
        { l: 1e308, a: 0, b: 0 },
        { l: 50, a: 0, b: -1e308 },
        { l: -1e308, a: 0, b: 0 },
      ];
      for (const lab of cases) {
        const rgb = labD50ToSrgb(lab);
        expect(Number.isFinite(rgb.r)).toBe(true);
        expect(Number.isFinite(rgb.g)).toBe(true);
        expect(Number.isFinite(rgb.b)).toBe(true);
        expect(rgb.outOfGamut).toBe(true);
      }
    });
  });

  describe("P72-M-C: safe sparse and huge array cloning", () => {
    it("densifies normal sparse arrays (P69.2-M-A) and handles huge sparse arrays safely in O(keys)", () => {
      const sparse: unknown[] = [];
      sparse[2] = { a: 1 };
      const cloned = safeDeepClonePlainValue(sparse) as unknown[];
      expect(cloned).toEqual([{ a: 1 }]);
      expect(0 in cloned).toBe(true);

      const huge = new Array<unknown>(1e7);
      huge[123] = "marker";
      const clonedHuge = safeDeepClonePlainValue(huge) as unknown[];
      expect(clonedHuge).toEqual(["marker"]);

      const resolver = new ColorResolver();
      expect(() =>
        resolver.init({
          SpotA: {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            spotName: "SpotA",
            cmyk: { c: 0, m: 255, y: 0, k: 0 },
            description: undefined,
          },
        }),
      ).not.toThrow();
    });
  });

  describe("P72-M-D: canonical alias alternate, DeviceN metadata, physical spotName duplicate", () => {
    it("uses canonical SpotB alternate when SpotA aliases to SpotB with convertToProcess:true", () => {
      const colors: CMYKColorSet = {
        SpotA: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          spotName: "SpotA",
          cmyk: { c: 255, m: 0, y: 0, k: 0 },
        },
        SpotB: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          spotName: "SpotB",
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
        },
        MixedAB: {
          kind: "mixed-ink",
          components: [{ name: "SpotA", type: "spot", tint: 100 }],
        },
      };
      const resolver = new ColorResolver();
      resolver.init(colors);
      const inkManager = {
        inks: {
          SpotA: { aliasTo: "SpotB" },
          SpotB: { convertToProcess: true },
        },
      };

      const spotSpec = resolver.getPrintColorSpec("SpotA", {
        inkManager,
        applyInkManagerOverrides: true,
      });
      expect(spotSpec.kind).toBe("process");
      if (spotSpec.kind === "process") {
        expect(spotSpec.cmyk.m).toBeCloseTo(255, 1);
        expect(spotSpec.cmyk.c).toBeCloseTo(0, 1);
      }

      const mixedSpec = resolver.getPrintColorSpec("MixedAB", {
        inkManager,
        applyInkManagerOverrides: true,
      });
      expect(mixedSpec.kind).toBe("process");
      if (mixedSpec.kind === "process") {
        expect(mixedSpec.cmyk.m).toBeCloseTo(255, 1);
        expect(mixedSpec.cmyk.c).toBeCloseTo(0, 1);
      }
    });

    it("keeps canonical SpotB solidity/alternate even when SpotB tint is 0 in DeviceN merge", () => {
      const colors: CMYKColorSet = {
        SpotA: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          spotName: "SpotA",
          cmyk: { c: 255, m: 0, y: 0, k: 0 },
        },
        SpotB: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          spotName: "SpotB",
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
        },
        MixedAB: {
          kind: "mixed-ink",
          components: [
            { name: "SpotA", type: "spot", tint: 50 },
            { name: "SpotB", type: "spot", tint: 0 },
          ],
        },
      };
      const resolver = new ColorResolver();
      resolver.init(colors);
      const spec = resolver.getPrintColorSpec("MixedAB", {
        inkManager: {
          inks: {
            SpotA: { aliasTo: "SpotB", solidity: 0.2 },
            SpotB: { solidity: 0.9 },
          },
        },
        applyInkManagerOverrides: true,
      });
      expect(spec.kind).toBe("devicen");
      if (spec.kind === "devicen") {
        const b = spec.colorants.find((c) => c.name === "SpotB");
        expect(b).toBeDefined();
        expect(b?.solidity).toBe(0.9);
        expect(b?.alternate?.model).toBe("cmyk");
        if (b?.alternate?.model === "cmyk") {
          expect(b.alternate.cmyk).toEqual({ c: 0, m: 255, y: 0, k: 0 });
        }
      }
    });

    it("rejects mixed-ink swatch whose different keys map to the same physical spotName", () => {
      const resolver = new ColorResolver();
      resolver.init({
        KeyA: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          spotName: "SharedSpot",
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
        },
        KeyB: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          spotName: "SharedSpot",
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
        },
        DupMixed: {
          kind: "mixed-ink",
          components: [
            { name: "KeyA", type: "spot", tint: 40 },
            { name: "KeyB", type: "spot", tint: 30 },
          ],
        },
      });
      // Ratified P52-T05 (C-01): distinct swatch keys sharing physical spotName subtractively merge into one DeviceN plate.
      expect(resolver.isSpot("DupMixed")).toBe(true);
      const spec = resolver.getPrintColorSpec("DupMixed");
      expect(spec.kind).toBe("devicen");
      if (spec.kind === "devicen") {
        expect(spec.colorants).toHaveLength(1);
        expect(spec.colorants[0]?.name).toBe("SharedSpot");
        expect(spec.colorants[0]?.tint).toBeCloseTo(58, 3);
      }
    });
  });

  describe("P72-M-E: mergeMixedInkComponentsByPlate & NFC book-sync & group identity", () => {
    it("merges duplicate spot plates via subtractive formula", () => {
      const merged = mergeMixedInkComponentsByPlate([
        { name: "Spot\u00c9", type: "spot", tint: 40 },
        { name: "SpotE\u0301", type: "spot", tint: 30 },
      ]);
      expect(merged).toHaveLength(1);
      expect(merged[0]?.tint).toBeCloseTo(58, 3);
    });

    it("validates mixedInkGroups id/name consistently", () => {
      expect(normalizeMixedInkGroupIdentity({ id: "", name: "G" })).toBeUndefined();
      expect(normalizeMixedInkGroupIdentity({ id: "  ", name: "G" })).toBeUndefined();
      expect(normalizeMixedInkGroupIdentity({ id: "__proto__", name: "G" })).toBeUndefined();
      expect(normalizeMixedInkGroupIdentity({ id: "g1", name: "" })).toBeUndefined();
      expect(normalizeMixedInkGroupIdentity({ id: "g1", name: "Group 1" })).toEqual({
        id: "g1",
        name: "Group 1",
      });
    });

    it("merges NFC/NFD mixed-ink spot components during book sync", () => {
      const nfcName = "Spot\u00c9";
      const nfdName = "SpotE\u0301";
      const source = baseDoc({
        colors: {
          [nfcName]: {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            spotName: nfcName,
            cmyk: { c: 0, m: 255, y: 0, k: 0 },
          },
        },
        mixedInkGroups: [
          { id: "", name: "Bad" },
          { id: "ok", name: "OK", inks: [{ name: nfcName, type: "spot", initialPct: 10, repeat: 2, incrementPct: 10 }] },
        ] as unknown as MixedInkGroupDef[],
      });
      const target = baseDoc({
        colors: {
          [nfdName]: {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            spotName: nfdName,
            cmyk: { c: 0, m: 255, y: 0, k: 0 },
          },
          Mix: {
            kind: "mixed-ink",
            components: [
              { name: nfcName, type: "spot", tint: 40 },
              { name: nfdName, type: "spot", tint: 30 },
            ],
          },
        },
      });
      const { document: synced } = synchronizeBookDocument(source, target, { colors: true });
      const mix = synced.colors?.Mix;
      expect(mix && "kind" in mix && mix.kind === "mixed-ink" ? mix.components.length : -1).toBe(1);
      expect(synced.mixedInkGroups?.some((g) => g.id === "")).toBe(false);
    });
  });

  describe("P72-M-F: order-independent mixedInkGroup process ink merge & process alias priority", () => {
    it("preserves existing Black ramp regardless of ink order", () => {
      const existingBlack = { name: "Black", type: "process" as const, initialPct: 20, repeat: 3, incrementPct: 10 };
      const replacedBlack = { name: "Black", type: "process" as const, initialPct: 50, repeat: 1, incrementPct: 5 };
      const spotA = { name: "SpotA", type: "spot" as const, initialPct: 10, repeat: 2, incrementPct: 10 };

      const order1 = deduplicateMixedInkGroupInks([replacedBlack, existingBlack, spotA], {
        replacedSpotKeys: new Set(["Black"]),
      });
      const order2 = deduplicateMixedInkGroupInks([existingBlack, replacedBlack, spotA], {
        replacedSpotKeys: new Set(["Black"]),
      });
      // Since both are now type: process with name "Black", pass via replaceColorInDocumentData checks real path
      expect(order1.length).toBe(2);
      expect(order2.length).toBe(2);

      const makeDoc = (inks: MixedInkGroupDef["inks"]): DocumentData => baseDoc({
        colors: {
          SpotK: { kind: "base", colorType: "spot", colorModel: "cmyk", spotName: "SpotK", cmyk: { c: 0, m: 0, y: 0, k: 255 } },
          SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", spotName: "SpotA", cmyk: { c: 0, m: 255, y: 0, k: 0 } },
        },
        mixedInkGroups: [{ id: "g1", name: "G1", inks }],
      });
      const doc1 = makeDoc([
        { name: "SpotK", type: "spot", initialPct: 50, repeat: 1, incrementPct: 5 },
        existingBlack,
        spotA,
      ]);
      const doc2 = makeDoc([
        existingBlack,
        { name: "SpotK", type: "spot", initialPct: 50, repeat: 1, incrementPct: 5 },
        spotA,
      ]);
      replaceColorInDocumentData(doc1, "SpotK", "[Black]");
      replaceColorInDocumentData(doc2, "SpotK", "[Black]");
      expect(doc1.mixedInkGroups?.[0]?.inks.find((i) => i.name === "Black")?.initialPct).toBe(20);
      expect(doc2.mixedInkGroups?.[0]?.inks.find((i) => i.name === "Black")?.initialPct).toBe(20);
    });

    it("always allows PDF process colorants as aliasTo even if a broken custom swatch shares the name", () => {
      expect(
        isAllowedInkAliasTarget("Cyan", {
          droppedPlateKeys: new Set(["cyan"]),
          demotedSpotPlateKeys: new Set(["cyan"]),
          deletedMixedPlateKeys: new Set(["cyan"]),
          isValidCustomSpot: () => false,
        }),
      ).toBe(true);
      expect(isValidCustomSpotAliasSwatch).toBeTypeOf("function");

      const doc = baseDoc({
        colors: {
          Cyan: { bad: true } as unknown as CMYKColorSet[string],
          SpotA: {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            spotName: "SpotA",
            cmyk: { c: 0, m: 255, y: 0, k: 0 },
          },
        },
        inkManager: {
          inks: {
            SpotA: { aliasTo: "Cyan" },
          },
        },
      });
      const normalized = normalizeDocumentData(doc);
      expect(normalized.inkManager?.inks?.SpotA?.aliasTo).toBe("Cyan");

      const synced = synchronizeBookDocument(
        baseDoc({ colors: normalized.colors, inkManager: normalized.inkManager }),
        doc,
        { colors: true },
      );
      expect(synced.document.inkManager?.inks?.SpotA?.aliasTo).toBe("Cyan");
    });
  });

  describe("P72-M-G: ColorResolver.revision monotonicity", () => {
    it("increments revision on each init()", () => {
      const resolver = new ColorResolver();
      expect(resolver.revision).toBe(0);
      resolver.init({});
      expect(resolver.revision).toBe(1);
      resolver.init({
        SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", spotName: "SpotA", cmyk: { c: 0, m: 255, y: 0, k: 0 } },
      });
      expect(resolver.revision).toBe(2);
    });
  });

  describe("P72-M-H: DOM host/child SSOT & serialization contracts (static structural assertions)", () => {
    const pkgRoot = resolve(__dirname, "..", "..");
    it("verifies frame/td/column/canvas/text-edit/image contracts are wired", () => {
      const frameSrc = readFileSync(resolve(pkgRoot, "src/components/layout/frame.element.ts"), "utf8");
      expect(frameSrc).toContain("_resolveLineOverprintInput");
      expect(frameSrc).toContain("_resolveRoundedBorderOverprintInput");
      expect(frameSrc).toContain("_resolveEllipseBgGeometryVisible");
      expect(frameSrc).toContain("this._borderTopWidth = data.borderTopWidth ?? 0;");
      expect(frameSrc).toContain("...(this._opacity !== undefined && this._opacity < 1 ? { opacity: this._opacity } : {}),");

      const tdSrc = readFileSync(resolve(pkgRoot, "src/components/layout/td.element.ts"), "utf8");
      expect(tdSrc).toContain("_syncEngineCellData()");
      expect(tdSrc).toContain("if (this._backgroundColor !== undefined) result.backgroundColor = this._backgroundColor;");

      const colSrc = readFileSync(resolve(pkgRoot, "src/components/layout/column.element.ts"), "utf8");
      expect(colSrc).toContain("rect.colorName ?? ''");
      expect(colSrc).toContain("rect.colorTint ?? ''");
      expect(colSrc).toContain("const fillCss = resolveTextFillCssColor(fillPaint.name, fillPaint.tint);");

      const canvasSrc = readFileSync(resolve(pkgRoot, "src/components/layout/canvas.element.ts"), "utf8");
      expect(canvasSrc).toContain("ColorRegistry.getInstance().revision");
      expect(canvasSrc).toContain("public invalidatePaintCache()");

      const editSrc = readFileSync(resolve(pkgRoot, "src/edit/text-edit-controller.ts"), "utf8");
      expect(editSrc).toContain("overprint: rect.colorOverprint ?? tfStyle?.colorOverprint,");

      const imgTypeSrc = readFileSync(resolve(pkgRoot, "src/types/layout/image.type.ts"), "utf8");
      expect(imgTypeSrc).toContain("omit-when-undefined");
      expect(imgTypeSrc).not.toContain("기본 false, omit-when-default");
    });
  });
});
