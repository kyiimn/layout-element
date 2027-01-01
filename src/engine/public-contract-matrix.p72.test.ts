/**
 * Patch 72.1 공개 함수 공통 계약 테스트 행렬 (`P72.1-M-A` ~ `P72.1-M-I`).
 *
 * Patch 72 사후 재검증 확정 결함 20건(`VA-01`~`VC-08`) 해소와
 * `mixed-ink-rules.ts` SSOT·DOM/Engine 런타임 계약을 공개 진입점 × 경계 입력
 * 교차 검증으로 고정한다. 기존 `public-contract-matrix.test.ts`의 `P72-M-A..F`
 * 행렬 ID와 충돌하지 않도록 `P72.1-` 접두사를 사용한다.
 *
 * @file src/engine/public-contract-matrix.p72.test.ts
 */

import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CMYKColorSet, DocumentData, FrameData, MixedInkGroupDef, PageData } from "@/types";
import {
  ColorResolver,
  combineSubtractiveTintPercent,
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
import { buildTextFrameDrawList } from "./paragraph-canvas";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { PageEngine } from "./page-engine";
import { TableCellEngine } from "./table-engine";
import type { TextFrameEngine } from "./text-frame-engine";
import { ColorRegistry } from "@/resource/color-registry";
import { runP72DomRuntimeContracts } from "@/components/layout/p72-runtime-contract-probe";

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

const spot = (name: string, cmyk = { c: 0, m: 255, y: 0, k: 0 }) => ({
  kind: "base" as const,
  colorType: "spot" as const,
  colorModel: "cmyk" as const,
  spotName: name,
  cmyk,
});

const runNodeScript = (
  scriptPath: string,
): Promise<{ status: number; stdout: string; stderr: string }> =>
  new Promise((resolveRun) => {
    execFile(
      process.execPath,
      [scriptPath],
      { encoding: "utf8", timeout: 300_000 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolveRun({ status: code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });

describe("Patch 72.1 public contract matrix (P72.1-M-A ~ P72.1-M-I)", () => {
  describe("P72.1-M-A: plate-identity reserved/forbidden key defense symmetry", () => {
    it("normalizes bracketed system swatches case-insensitively while preserving custom keys", () => {
      expect(normalizeReservedLookupName("[none]")).toBe("[None]");
      expect(normalizeReservedLookupName("[BLACK]")).toBe("[Black]");
      expect(normalizeReservedLookupName("[Paper]")).toBe("[Paper]");
      expect(normalizeReservedLookupName(" [registration] ")).toBe("[Registration]");
      // WU-P58-04 exact-match preservation for custom swatch names
      expect(normalizeReservedLookupName(" SpotA ")).toBe(" SpotA ");
    });

    it("blocks prototype pollution keys with convergent text paint contracts (VA-02)", () => {
      const resolver = new ColorResolver();
      resolver.init({ SpotA: spot("SpotA") });
      for (const bad of ["__proto__", "constructor", "prototype", " __proto__ "]) {
        expect(isSkippableShapePaintColorName(bad)).toBe(true);
        expect(resolveOptionalPrintColorSpec(resolver, bad)).toBeUndefined();
        expect(resolveOptionalPrintCmyk(resolver, bad)).toBeUndefined();
        const spec = resolveTextPrintColorSpec(resolver, bad);
        const cmyk = resolveTextPrintCmyk(resolver, bad);
        expect(spec).toBeUndefined();
        expect(cmyk).toBeUndefined();
        expect(spec).toBe(cmyk);
        // non-Black fallback 도 금지 키에는 undefined 로 수렴한다.
        expect(resolveTextPrintCmyk(resolver, bad, { c: 0, m: 255, y: 255, k: 0 })).toBeUndefined();
      }
      // P68-M-B ratify contract: default/empty still map to implicit [Black] K100.
      for (const variant of ["", "   ", "default", " default ", "[Black]"]) {
        const spec = resolveTextPrintColorSpec(resolver, variant);
        expect(spec?.kind).toBe("process");
        if (spec?.kind === "process") {
          expect(spec.cmyk).toEqual({ c: 0, m: 0, y: 0, k: 255 });
        }
        expect(resolveTextPrintCmyk(resolver, variant)).toEqual({ c: 0, m: 0, y: 0, k: 255 });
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

  describe("P72.1-M-B: surface-paint empty CSS and labD50ToSrgb overflow guards", () => {
    it("treats empty/whitespace/transparent preResolvedCssColor as invisible and undefined as backend fallback", () => {
      const resolver = new ColorResolver();
      resolver.init({ SpotA: spot("SpotA") });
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
      // VC-07: preResolvedCssColor: undefined 는 사전 해석이 없는 것으로 보고 백엔드 해석을 탄다.
      const fallback = resolveSurfacePaint(
        {
          kind: "shape-fill",
          colorName: "SpotA",
          overprint: true,
          preResolvedCssColor: undefined,
        },
        backend,
      );
      expect(fallback.visible).toBe(true);
      expect(fallback.cssColor).toBeDefined();
      expect(fallback.cssColor).not.toBe("transparent");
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

  describe("P72.1-M-C: safe sparse and huge array cloning", () => {
    it("preserves small sparse array indices (VA-04) and handles huge sparse arrays safely in O(keys)", () => {
      const sparse: unknown[] = [];
      sparse[2] = { a: 1 };
      const cloned = safeDeepClonePlainValue(sparse) as unknown[];
      expect(cloned.length).toBe(3);
      expect(2 in cloned).toBe(true);
      expect(0 in cloned).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(cloned, "2")).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(cloned, "0")).toBe(false);
      expect(cloned[2]).toEqual({ a: 1 });

      const huge = new Array<unknown>(1e7);
      huge[123] = "marker";
      const clonedHuge = safeDeepClonePlainValue(huge) as unknown[];
      expect(clonedHuge).toEqual(["marker"]);

      const hugeComponents = new Array<unknown>(1e7);
      hugeComponents[123] = { name: "SpotA", type: "spot", tint: 50 };
      const resolver = new ColorResolver();
      expect(() =>
        resolver.init({
          SpotA: spot("SpotA"),
          MixedHuge: {
            kind: "mixed-ink",
            components: hugeComponents as unknown as MixedInkGroupDef["inks"],
          } as unknown as CMYKColorSet[string],
        }),
      ).not.toThrow();
      expect(typeof resolver.isSpot("MixedHuge")).toBe("boolean");
      expect(() => resolver.getPrintColorSpec("MixedHuge")).not.toThrow();
    });
  });

  describe("P72.1-M-D: canonical alias alternate, DeviceN metadata, physical spotName duplicate", () => {
    it("uses canonical SpotB alternate when SpotA aliases to SpotB with convertToProcess:true", () => {
      const colors: CMYKColorSet = {
        SpotA: spot("SpotA", { c: 255, m: 0, y: 0, k: 0 }),
        SpotB: spot("SpotB", { c: 0, m: 255, y: 0, k: 0 }),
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

    it("keeps canonical SpotB solidity/alternate when non-canonical alias merges into canonical tint 0 plate (VA-05)", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotA: spot("SpotA", { c: 255, m: 0, y: 0, k: 0 }),
        SpotB: { ...spot("SpotB", { c: 0, m: 255, y: 0, k: 0 }), solidity: 0.9 },
        MixedAB: {
          kind: "mixed-ink",
          components: [
            { name: "SpotA", type: "spot", tint: 50 },
            { name: "SpotB", type: "spot", tint: 0 },
          ],
        },
        MixedBA: {
          kind: "mixed-ink",
          components: [
            { name: "SpotB", type: "spot", tint: 0 },
            { name: "SpotA", type: "spot", tint: 50 },
          ],
        },
      });
      const resolveCanonical = (name: string) =>
        resolver.getPrintColorSpec(name, {
          inkManager: {
            inks: {
              SpotA: { aliasTo: "SpotB", solidity: 0.2 },
              SpotB: { solidity: 0.9 },
            },
          },
          applyInkManagerOverrides: true,
        });

      const spec = resolveCanonical("MixedAB");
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

      // Canonical SpotB(0%) first, non-canonical alias SpotA(50%, solidity 0.2) second:
      // canonical alternate/solidity 0.9 must not be overwritten by the alias.
      const specReverse = resolver.getPrintColorSpec("MixedBA", {
        inkManager: {
          inks: {
            SpotA: { aliasTo: "SpotB", solidity: 0.2 },
          },
        },
        applyInkManagerOverrides: true,
      });
      expect(specReverse.kind).toBe("devicen");
      if (specReverse.kind === "devicen") {
        const b = specReverse.colorants.find((c) => c.name === "SpotB");
        expect(b).toBeDefined();
        expect(b?.solidity).toBe(0.9);
        expect(b?.alternate?.model).toBe("cmyk");
        if (b?.alternate?.model === "cmyk") {
          expect(b.alternate.cmyk).toEqual({ c: 0, m: 255, y: 0, k: 0 });
        }
      }
    });

    it("merges mixed-ink swatch whose different keys share the same physical spotName per P52-T05", () => {
      const resolver = new ColorResolver();
      resolver.init({
        KeyA: { ...spot("KeyA"), spotName: "SharedSpot" },
        KeyB: { ...spot("KeyB"), spotName: "SharedSpot" },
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

  describe("P72.1-M-E: mergeMixedInkComponentsByPlate & NFC book-sync & group identity", () => {
    it("merges duplicate spot plates via subtractive formula", () => {
      const merged = mergeMixedInkComponentsByPlate([
        { name: "Spot\u00c9", type: "spot", tint: 40 },
        { name: "SpotE\u0301", type: "spot", tint: 30 },
      ]);
      expect(merged).toHaveLength(1);
      expect(merged[0]?.tint).toBeCloseTo(58, 3);
      expect(combineSubtractiveTintPercent(40, 30)).toBeCloseTo(merged[0]!.tint, 10);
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
          [nfcName]: spot(nfcName),
        },
        mixedInkGroups: [
          { id: "", name: "Bad" },
          { id: "ok", name: "OK", inks: [{ name: nfcName, type: "spot", initialPct: 10, repeat: 2, incrementPct: 10 }] },
        ] as unknown as MixedInkGroupDef[],
      });
      const target = baseDoc({
        colors: {
          [nfdName]: spot(nfdName),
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

  describe("P72.1-M-F: order-independent mixedInkGroup process ink merge & process alias priority", () => {
    it("preserves existing Black ramp regardless of ink order (VA-01)", () => {
      const existingBlack = { name: "Black", type: "process" as const, initialPct: 10, repeat: 2, incrementPct: 5 };
      const replacedBlack = { name: "Black", type: "process" as const, initialPct: 50, repeat: 1, incrementPct: 10 };
      const spotA = { name: "SpotA", type: "spot" as const, initialPct: 10, repeat: 2, incrementPct: 10 };

      const order1 = deduplicateMixedInkGroupInks([replacedBlack, existingBlack, spotA], {
        replacedIndices: new Set([0]),
      });
      const order2 = deduplicateMixedInkGroupInks([existingBlack, replacedBlack, spotA], {
        replacedIndices: new Set([1]),
      });
      for (const deduped of [order1, order2]) {
        expect(deduped).toHaveLength(2);
        const black = deduped.find((ink) => ink.name === "Black");
        expect(black).toBeDefined();
        expect(black?.initialPct).toBe(10);
        expect(black?.repeat).toBe(2);
        expect(black?.incrementPct).toBe(5);
      }

      // Two replaced spots with no existing Black: only the first replaced item survives once.
      const onlyReplaced = deduplicateMixedInkGroupInks(
        [replacedBlack, { ...replacedBlack, initialPct: 60 }, spotA],
        { replacedIndices: new Set([0, 1]) },
      );
      expect(onlyReplaced.filter((ink) => ink.name === "Black")).toHaveLength(1);
      expect(onlyReplaced.find((ink) => ink.name === "Black")?.initialPct).toBe(50);

      // Two replaced spots with existing Black: existing Black wins and replaced items drop.
      const withExisting = deduplicateMixedInkGroupInks(
        [replacedBlack, { ...replacedBlack, initialPct: 60 }, existingBlack, spotA],
        { replacedIndices: new Set([0, 1]) },
      );
      expect(withExisting.filter((ink) => ink.name === "Black")).toHaveLength(1);
      expect(withExisting.find((ink) => ink.name === "Black")?.initialPct).toBe(10);

      const makeDoc = (inks: MixedInkGroupDef["inks"]): DocumentData => baseDoc({
        colors: {
          SpotK: spot("SpotK", { c: 0, m: 0, y: 0, k: 255 }),
          SpotA: spot("SpotA", { c: 0, m: 255, y: 0, k: 0 }),
        },
        mixedInkGroups: [{ id: "g1", name: "G1", inks }],
      });
      const doc1 = makeDoc([
        { name: "SpotK", type: "spot", initialPct: 50, repeat: 1, incrementPct: 10 },
        existingBlack,
        spotA,
      ]);
      const doc2 = makeDoc([
        existingBlack,
        { name: "SpotK", type: "spot", initialPct: 50, repeat: 1, incrementPct: 10 },
        spotA,
      ]);
      replaceColorInDocumentData(doc1, "SpotK", "[Black]");
      replaceColorInDocumentData(doc2, "SpotK", "[Black]");
      for (const doc of [doc1, doc2]) {
        const black = doc.mixedInkGroups?.[0]?.inks.find((i) => i.name === "Black");
        expect(black).toBeDefined();
        expect(black?.initialPct).toBe(10);
        expect(black?.repeat).toBe(2);
        expect(black?.incrementPct).toBe(5);
      }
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
          SpotA: spot("SpotA"),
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

  describe("P72.1-M-G: ColorResolver/ColorRegistry revision & buildTextFrameDrawList runtime SSOT (VB-03, P2B-04)", () => {
    it("increments ColorResolver.revision and ColorRegistry revision monotonically", async () => {
      const resolver = new ColorResolver();
      expect(resolver.revision).toBe(0);
      resolver.init({});
      expect(resolver.revision).toBe(1);
      resolver.init({ SpotA: spot("SpotA") });
      expect(resolver.revision).toBe(2);

      const registry = ColorRegistry.getInstance();
      await registry.init({});
      const baseRevision = registry.revision;
      expect(baseRevision).toBeGreaterThan(0);
      registry.bumpStyleRevision();
      expect(registry.revision).toBeGreaterThan(baseRevision);
      const afterBump = registry.revision;
      await registry.init({});
      expect(registry.revision).toBeGreaterThan(afterBump);
    });

    it("rebuilds stale line commands when outline/font style changes via buildTextFrameDrawList", () => {
      const fontLoader = FontLoaderEngineImpl.create();
      const colorRegistry = ColorRegistryEngineImpl.create();
      colorRegistry.init({});
      const children: FrameData[] = [
        {
          type: "frame",
          id: "p72-f1",
          position: "absolute",
          left: 10,
          top: 10,
          width: 80,
          height: 40,
          children: {
            type: "text-frame",
            id: "p72-tf1",
            content: "가나다",
            paragraphStyle: {},
            textStyle: {},
          },
        },
      ];
      const pageData: PageData = {
        id: "p72-p1",
        pageNumber: 1,
        width: 120,
        height: 120,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.25 },
        textStyle: { fontFamily: "sans-serif", fontSize: 4 },
        children,
      };
      const page = PageEngine.create(pageData, fontLoader, colorRegistry);
      page.layout(children);
      const engine = page.findEngineById("p72-tf1") as TextFrameEngine;
      const prevTextStyle = engine.declaredTextStyle;
      const prevInheritStyle = engine.inheritStyle;
      const prevList = buildTextFrameDrawList(engine);
      expect(prevList.chars.length).toBeGreaterThan(0);
      expect(prevList.chars[0]?.runStyle.textFrame.textStyle).toBe(prevTextStyle);
      expect(prevList.chars[0]?.runStyle.textFrame.inheritStyle).toBe(prevInheritStyle);

      // (a) outlineColor / tint / overprint change
      const outlineTextStyle = {
        ...prevTextStyle,
        outlineColor: "SpotB",
        outlineColorTint: 50,
        outlineColorOverprint: true,
      };
      engine.data = { ...engine.data, textStyle: outlineTextStyle };
      engine.layoutText();
      const listA = buildTextFrameDrawList(engine, prevList);
      expect(listA.chars[0]?.runStyle.textFrame.textStyle).toBe(outlineTextStyle);
      expect(listA.chars[0]?.runStyle.textFrame.textStyle.outlineColor).toBe("SpotB");
      expect(listA.chars[0]?.runStyle.textFrame.textStyle.outlineColorTint).toBe(50);
      expect(listA.chars[0]?.runStyle.textFrame.textStyle.outlineColorOverprint).toBe(true);

      // (b) textStyle.outlineColor = "" with inheritStyle outline fallback change:
      // raw-key ?? would hide empty-string textStyle.outlineColor and keep a stale
      // snapshot when inheritStyle.outlineColor changes (VB-03).
      const blankOutlineTextStyle = { ...outlineTextStyle, outlineColor: "" };
      const inheritFallbackA = { ...prevInheritStyle, outlineColor: "SpotA" };
      engine.data = {
        ...engine.data,
        textStyle: blankOutlineTextStyle,
        inheritStyle: inheritFallbackA,
      };
      engine.layoutText();
      const listB1 = buildTextFrameDrawList(engine, listA);
      const tfRefB1 = listB1.chars[0]?.runStyle.textFrame;
      expect(tfRefB1?.textStyle).toBe(blankOutlineTextStyle);
      expect(tfRefB1?.inheritStyle?.outlineColor).toBe("SpotA");
      expect(tfRefB1).not.toBe(listA.chars[0]?.runStyle.textFrame);

      const inheritFallbackB = { ...prevInheritStyle, outlineColor: "SpotC" };
      engine.data = {
        ...engine.data,
        textStyle: blankOutlineTextStyle,
        inheritStyle: inheritFallbackB,
      };
      engine.layoutText();
      const listB = buildTextFrameDrawList(engine, listB1);
      const tfRefB = listB.chars[0]?.runStyle.textFrame;
      expect(tfRefB?.textStyle).toBe(blankOutlineTextStyle);
      expect(tfRefB?.inheritStyle?.outlineColor).toBe("SpotC");
      expect(tfRefB?.inheritStyle).not.toBe(inheritFallbackA);
      expect(tfRefB).not.toBe(tfRefB1);

      // (c) fontFamily / fontSize / widthRatio change
      const fontTextStyle = {
        ...blankOutlineTextStyle,
        fontFamily: "serif",
        fontSize: 6,
        widthRatio: 0.9,
      };
      engine.data = { ...engine.data, textStyle: fontTextStyle };
      engine.layoutText();
      const listC = buildTextFrameDrawList(engine, listB);
      const tfRefC = listC.chars[0]?.runStyle.textFrame;
      expect(tfRefC?.textStyle).toBe(fontTextStyle);
      expect(tfRefC?.textStyle.fontFamily).toBe("serif");
      expect(tfRefC?.textStyle.fontSize).toBe(6);
      expect(tfRefC?.textStyle.widthRatio).toBe(0.9);
    });
  });

  describe("P72.1-M-H: DOM host/child SSOT runtime contracts (VB-01, VB-02, VB-05, P1C-02..04, P2C-03, P2C-05)", () => {
    it("verifies TableCellEngine updateCellPaintData deletes undefined keys (VB-05)", () => {
      const cell = new TableCellEngine();
      cell.setCellMetrics(0, 0, 10, 10, "A1", ["A1"], { type: "td", children: [] });
      cell.updateCellPaintData({ backgroundColor: "SpotA", backgroundOverprint: true });
      const filled = cell.extractData;
      expect(filled.backgroundColor).toBe("SpotA");
      expect(filled.backgroundOverprint).toBe(true);

      cell.updateCellPaintData({ backgroundColor: undefined, backgroundOverprint: undefined });
      const cleared = cell.extractData;
      expect(Object.prototype.hasOwnProperty.call(cleared, "backgroundColor")).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(cleared, "backgroundOverprint")).toBe(false);
    });

    it("verifies DOM element runtime contracts with lightweight hosts and mocks", async () => {
      await runP72DomRuntimeContracts();
    });

    it("retains only the image.type.ts JSDoc structural assertion (P1C-07)", () => {
      const pkgRoot = resolve(__dirname, "..", "..");
      const imgTypeSrc = readFileSync(resolve(pkgRoot, "src/types/layout/image.type.ts"), "utf8");
      expect(imgTypeSrc).toContain("omit-when-undefined");
      expect(imgTypeSrc).not.toContain("기본 false, omit-when-default");
    });
  });

  describe("P72.1-M-I: static gate runtime execution (VC-04, VB-06)", () => {
    const pkgRoot = resolve(__dirname, "..", "..");
    const scripts = [
      "verify-spot-color-ssot.mjs",
      "verify-spot-color-ssot.test.mjs",
      "verify-engine-dom-free.mjs",
      "verify-engine-dom-free.test.mjs",
    ] as const;
    for (const script of scripts) {
      it(`executes scripts/${script} with exit code 0`, async () => {
        const result = await runNodeScript(resolve(pkgRoot, "scripts", script));
        expect(result.status).toBe(0);
        const output = `${result.stdout}${result.stderr}`;
        expect(output).not.toContain("FAIL");
        if (script.endsWith(".test.mjs")) {
          expect(result.stdout).toContain("PASS");
        } else {
          expect(result.stdout).toContain("0 violations");
        }
      }, 300_000);
    }
  });
});
