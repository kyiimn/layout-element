/**
 * Patch 75 공개 계약 테스트 행렬 (`P75-M-A` ~ `P75-M-L`).
 *
 * Patch 75 SSOT 공통화 리팩터링으로 해소된 3차 감사 확정 결함(High/Medium/Low)과
 * 중복 전수조사 추가 포착 결함을 공개 진입점 × 정상·경계·적대적 입력 교차 검증으로 고정한다.
 *
 * @file src/engine/public-contract-matrix.p75.test.ts
 */

import { describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { INLINE_MARKER_SENTINEL } from "@/constants";
import type {
  CMYKColorSet,
  ColorSwatchEntry,
  DocumentData,
  PrintColorSpec,
} from "@/types";
import { DEFAULT_FOOTNOTE_OPTIONS } from "@/types/layout/note.type";
import {
  ColorResolver,
  createDefaultSystemSwatches,
  deduplicateMixedInkGroupInks,
  getInkManagerKey,
  isCustomSpotBaseSwatch,
  isValidMixedInkSpotComponent,
  mergeMixedInkComponentsByPlate,
  normalizeMixedInkGroupIdentity,
  normalizeSwatchEntry,
  resolveCustomSpotEntry,
  sanitizeSwatchForSerialization,
} from "./spot-color";
import {
  applyTransform,
  identityTransform,
  inverseRotateDelta,
  isTranslationOnly,
  rotateDelta,
  rotationAboutCenterTransform,
  rotationFieldOf,
  transformSegment,
  type AbsTransform,
} from "./affine-transform";
import { mergeFrameLayoutFromMaster } from "./master-ops";
import { synchronizeBookDocument } from "./book-sync";
import { renameColorInDocumentData } from "./color-references";
import { normalizeDocumentData } from "./document-normalize";
import {
  firstFinite,
  resolveFootnoteRulePaint,
  resolveInheritedSlotPrintPaint,
} from "./paragraph-text-utils";
import { DocumentEngine } from "./document-engine";
import { PageEngine } from "./page-engine";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import {
  hasLoneUtf16Surrogate,
  getPdfNameInternalByteLength,
  hasControlChar,
  isReservedSpotColorantName,
} from "./spot-color";

type SpotExtra = Partial<{
  solidity: number;
  inkType: "normal" | "opaque" | "opaque-ignore" | "transparent";
}>;

const spot = (
  name: string,
  cmyk = { c: 0, m: 255, y: 0, k: 0 },
  extra?: SpotExtra,
): ColorSwatchEntry => ({
  kind: "base",
  colorType: "spot",
  colorModel: "cmyk",
  spotName: name,
  cmyk,
  ...(extra ?? {}),
});

const baseDoc = (partial: Partial<DocumentData> = {}): DocumentData => ({
  id: "p75-doc",
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  pages: [],
  ...partial,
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

/** 130개 Tint 체인(t0 → t1 → … → t129 → terminal)을 만든다. */
const buildTintChain = (terminal: string, hops: number): CMYKColorSet => {
  const colors: CMYKColorSet = { SpotA: spot("SpotA") };
  for (let i = 0; i < hops; i += 1) {
    const parent = i === hops - 1 ? terminal : `t${i + 1}`;
    colors[`t${i}`] = { kind: "tint", parentName: parent, tint: 100 };
  }
  return colors;
};

describe("Patch 75 public contract matrix (P75-M-A ~ P75-M-L)", () => {
  describe("P75-M-A: 130-hop Tint chain 3-API depth-limit consistency (WU-P75-01, P2A-05)", () => {
    it("returns the same K100 fallback for get/getCSSColor/getPrintColorSpec at depth limit", () => {
      const resolver = new ColorResolver();
      resolver.init(buildTintChain("SpotA", 130));
      const cmyk = resolver.get("t0");
      expect(cmyk).toEqual({ c: 0, m: 0, y: 0, k: 255 });
      expect(resolver.getCSSColor("t0")).toBe("#000000");
      const spec = resolver.getPrintColorSpec("t0");
      expect(spec.kind).toBe("process");
      if (spec.kind === "process") {
        expect(spec.cmyk.k).toBe(255);
      }
    });

    it("does not leak past the 128-step limit into [None] terminal (no 'none' kind)", () => {
      const resolver = new ColorResolver();
      resolver.init(buildTintChain("[None]", 130));
      // depth-limit이 [None] 종단보다 먼저 걸려 "none"이 아니라 K100 process 폴백이 된다.
      expect(resolver.getCSSColor("t0")).toBe("#000000");
      const spec = resolver.getPrintColorSpec("t0");
      expect(spec.kind).toBe("process");
      expect(resolver.get("t0")).toEqual({ c: 0, m: 0, y: 0, k: 255 });
    });

    it("reaches a 127-hop base swatch while a 128-hop chain is cut off", () => {
      const within = new ColorResolver();
      within.init(buildTintChain("SpotA", 127));
      expect(within.getPrintColorSpec("t0").kind).toBe("spot");

      const atLimit = new ColorResolver();
      atLimit.init(buildTintChain("SpotA", 128));
      expect(atLimit.getPrintColorSpec("t0").kind).toBe("process");
    });

    it("canonicalizes hop>0 parentName for reserved system swatches", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotA: spot("SpotA"),
        TintOfPadded: { kind: "tint", parentName: " [None] ", tint: 50 },
      });
      // 시스템 예약명은 trim 후 조회되어 [None]으로 수렴한다.
      expect(resolver.getPrintColorSpec("TintOfPadded").kind).toBe("none");
    });
  });

  describe("P75-M-B: out-of-range spot payload + [Registration] exclusion (WU-P75-02, P2A-03)", () => {
    const badCmyk = {
      kind: "base",
      colorType: "spot",
      colorModel: "cmyk",
      spotName: "BadCmyk",
      cmyk: { c: -50, m: 999, y: 0, k: 0 },
    } as const;
    const badLab = {
      kind: "base",
      colorType: "spot",
      colorModel: "lab",
      spotName: "BadLab",
      lab: { l: 120, a: -200, b: 0 },
    } as const;
    const colors: CMYKColorSet = {
      BadCmyk: badCmyk as unknown as CMYKColorSet[string],
      BadLab: badLab as unknown as CMYKColorSet[string],
    };

    it("rejects out-of-range CMYK/Lab spot swatches across isSpot/isValidMixedInkSpotComponent/printSpec", () => {
      const resolver = new ColorResolver();
      resolver.init(colors);
      expect(resolver.isSpot("BadCmyk")).toBe(false);
      expect(resolver.isSpot("BadLab")).toBe(false);
      expect(isValidMixedInkSpotComponent(colors, "BadCmyk")).toBe(false);
      expect(isValidMixedInkSpotComponent(colors, "BadLab")).toBe(false);
      expect(resolver.getPrintColorSpec("BadCmyk").kind).toBe("process");
      expect(resolver.getPrintColorSpec("BadLab").kind).toBe("process");
    });

    it("excludes [Registration] from custom spot lookup SSOT", () => {
      const defaults = createDefaultSystemSwatches();
      const registration = defaults["[Registration]"];
      expect(registration).toBeDefined();
      expect(isCustomSpotBaseSwatch(registration, "[Registration]")).toBe(false);
      expect(resolveCustomSpotEntry("[Registration]", registration)).toEqual({
        isCustomSpot: false,
      });
    });
  });

  describe("P75-M-C: MixedInk dedupe @throws 없음 + explicit undefined slots (WU-P75-03, P2A-06)", () => {
    it("deduplicateMixedInkGroupInks never throws on null/sparse/throwing inputs", () => {
      const valid = [
        { type: "spot", name: "SpotA", initialPct: 10, repeat: 1, incrementPct: 0 },
        { type: "process", name: "Black", initialPct: 100, repeat: 1, incrementPct: 0 },
      ] as never;
      expect(() => deduplicateMixedInkGroupInks(null as never)).not.toThrow();
      expect(deduplicateMixedInkGroupInks(null as never)).toEqual([]);

      const sparse = new Array(3) as unknown[];
      sparse[1] = valid[0];
      expect(() => deduplicateMixedInkGroupInks(sparse as never)).not.toThrow();

      const throwingGet = new Proxy([valid[0]], {
        get(target, prop) {
          if (prop === "0") throw new Error("get 0");
          return Reflect.get(target, prop);
        },
      });
      expect(() => deduplicateMixedInkGroupInks(throwingGet as never)).not.toThrow();

      const throwingResolve = () => deduplicateMixedInkGroupInks(valid, {
        resolvePlateKey: () => {
          throw new Error("plate");
        },
      });
      expect(throwingResolve).not.toThrow();
    });

    it("mergeMixedInkComponentsByPlate preserves explicit undefined slots", () => {
      const merged = mergeMixedInkComponentsByPlate([
        { type: "spot", name: "SpotA", tint: 50 },
        undefined as never,
        { type: "spot", name: "SpotB", tint: 50 },
      ] as never);
      expect(merged).toHaveLength(3);
      expect(merged[1]).toBeUndefined();
      expect(merged[0]?.name).toBe("SpotA");
      expect(merged[2]?.name).toBe("SpotB");
    });

    it("merges two components sharing a spotName into a single devicen colorant", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotB: spot("BrandRed", { c: 0, m: 255, y: 0, k: 0 }, { solidity: 0.8, inkType: "transparent" }),
        SpotAlias: spot("BrandRed", { c: 0, m: 255, y: 0, k: 0 }, { solidity: 0.9, inkType: "opaque" }),
        Mix: {
          kind: "mixed-ink",
          components: [
            { name: "SpotB", type: "spot", tint: 0 },
            { name: "SpotAlias", type: "spot", tint: 50 },
          ],
        },
      });
      const a = resolver.getPrintColorSpec("Mix");
      expect(a.kind).toBe("devicen");
      if (a.kind === "devicen") {
        // 같은 물리 판(BrandRed)은 단일 colorant로 병합된다.
        expect(a.colorants.filter((c) => c.name === "BrandRed")).toHaveLength(1);
      }
    });

    it("P2A-02/R55-05: duplicate spotName colorant metadata order commutativity + screen↔print consistency", () => {
      const build = (
        comps: Array<{ name: string; type: "spot"; tint: number }>,
      ) => {
        const resolver = new ColorResolver();
        resolver.init({
          SpotB: spot("BrandRed", { c: 0, m: 255, y: 0, k: 0 }, { solidity: 0.8, inkType: "transparent" }),
          SpotAlias: spot("BrandRed", { c: 0, m: 255, y: 0, k: 0 }, { solidity: 0.9, inkType: "opaque" }),
          Mix: { kind: "mixed-ink", components: comps },
        });
        return resolver;
      };
      const norm = (spec: PrintColorSpec) =>
        spec.kind === "devicen"
          ? spec.colorants
              .map((c) => ({ name: c.name, tint: c.tint, solidity: c.solidity, inkType: c.inkType }))
              .sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))
          : [];

      const forward = build([
        { name: "SpotB", type: "spot", tint: 0 },
        { name: "SpotAlias", type: "spot", tint: 50 },
      ]);
      const reverse = build([
        { name: "SpotAlias", type: "spot", tint: 50 },
        { name: "SpotB", type: "spot", tint: 0 },
      ]);
      const forwardSpec = forward.getPrintColorSpec("Mix");
      const reverseSpec = reverse.getPrintColorSpec("Mix");
      expect(forwardSpec.kind).toBe("devicen");
      expect(reverseSpec.kind).toBe("devicen");
      expect(norm(forwardSpec)).toEqual(norm(reverseSpec));
      // 화면↔인쇄 4-API 일관성: 동일 색상 셋·역순 입력에서 화면 색상도 일치한다.
      expect(forward.getCSSColor("Mix")).toBe(reverse.getCSSColor("Mix"));
      expect(() => forward.getCSSColor("Mix")).not.toThrow();
      expect(() => forward.get("Mix")).not.toThrow();

      // R55-05: 비-canonical(tint>0) 컴포넌트가 solidity를 생략하면 stale canonical
      // solidity가 삭제되어 순서와 무관하게 동일한 결과를 낸다.
      const omitSolidityResolver = new ColorResolver();
      omitSolidityResolver.init({
        SpotB: spot("BrandRed", { c: 0, m: 255, y: 0, k: 0 }, { solidity: 0.8 }),
        SpotAlias: spot("BrandRed", { c: 0, m: 255, y: 0, k: 0 }),
        Mix: {
          kind: "mixed-ink",
          components: [
            { name: "SpotB", type: "spot", tint: 0 },
            { name: "SpotAlias", type: "spot", tint: 50 },
          ],
        },
      });
      const omitSpec = omitSolidityResolver.getPrintColorSpec("Mix");
      expect(omitSpec.kind).toBe("devicen");
      if (omitSpec.kind === "devicen") {
        // 병합된 colorant의 solidity가 비-canonical 생략으로 삭제된다.
        expect(omitSpec.colorants[0]?.solidity).toBeUndefined();
      }
    });
  });

  describe("P75-M-D: InkManager override side-table / ghost-plate / hop-0 merge (WU-P75-04)", () => {
    it("applies a swatch-keyed override to a shared spotName mixed-ink component (P1A-01)", () => {
      const build = (components: Array<{ name: string; type: "spot"; tint: number }>) => {
        const resolver = new ColorResolver();
        resolver.init({
          BrandRed: spot("BrandRed", { c: 0, m: 255, y: 255, k: 0 }),
          LogoRed: spot("BrandRed", { c: 255, m: 0, y: 0, k: 0 }, { solidity: 0.9 }),
          MixLogo: { kind: "mixed-ink", components },
        });
        return resolver;
      };

      // 단일 LogoRed 컴포넌트(spotName 공유 별칭 키) — LogoRed 키 오버라이드가 적용된다.
      const single = build([{ name: "LogoRed", type: "spot", tint: 50 }]);
      const singleSpec = single.getPrintColorSpec("MixLogo", {
        applyInkManagerOverrides: true,
        inkManager: { inks: { LogoRed: { solidity: 0.3 } } },
      });
      expect(singleSpec.kind).toBe("devicen");
      if (singleSpec.kind === "devicen") {
        expect(singleSpec.colorants[0]?.name).toBe("BrandRed");
        expect(singleSpec.colorants[0]?.solidity).toBe(0.3);
      }

      // BrandRed + LogoRed 혼합 — 병합된 물리 판에도 LogoRed 키 오버라이드가 매핑된다.
      const mixed = build([
        { name: "BrandRed", type: "spot", tint: 50 },
        { name: "LogoRed", type: "spot", tint: 50 },
      ]);
      const mixedSpec = mixed.getPrintColorSpec("MixLogo", {
        applyInkManagerOverrides: true,
        inkManager: { inks: { LogoRed: { solidity: 0.3 } } },
      });
      expect(mixedSpec.kind).toBe("devicen");
      if (mixedSpec.kind === "devicen") {
        expect(mixedSpec.colorants).toHaveLength(1);
        expect(mixedSpec.colorants[0]?.name).toBe("BrandRed");
        expect(mixedSpec.colorants[0]?.solidity).toBe(0.3);
      }

      // LogoRed convertToProcess도 정확히 적용되어 유령 spot 판을 남기지 않는다.
      const converted = mixed.getPrintColorSpec("MixLogo", {
        applyInkManagerOverrides: true,
        inkManager: { inks: { LogoRed: { convertToProcess: true } } },
      });
      expect(converted.kind).toBe("process");
    });

    it("P1A-07: merges hop-0 plate override with non-conflicting swatch override", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SwatchKey: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          spotName: "PhysicalPlate",
          cmyk: { c: 0, m: 255, y: 0, k: 0 },
        },
      });
      const spec = resolver.getPrintColorSpec("SwatchKey", {
        applyInkManagerOverrides: true,
        inkManager: {
          inks: {
            SwatchKey: { inkType: "transparent" },
            PhysicalPlate: { solidity: 0.9 },
          },
        },
      });
      expect(spec.kind).toBe("spot");
      if (spec.kind === "spot") {
        expect(spec.solidity).toBe(0.9);
        expect(spec.inkType).toBe("transparent");
      }
    });

    it("does not emit ghost spot plates for non-spot aliasTo targets (P2A-01)", () => {
      const resolver = new ColorResolver();
      resolver.init({
        SpotA: spot("SpotA"),
        MyProcess: { kind: "base", colorType: "process", colorModel: "cmyk", cmyk: { c: 0, m: 0, y: 0, k: 255 } },
        MyTint: { kind: "tint", parentName: "MyProcess", tint: 50 },
        MyMixed: {
          kind: "mixed-ink",
          components: [{ name: "SpotA", type: "spot", tint: 50 }],
        },
      });
      for (const target of ["MyProcess", "MyTint", "MyMixed"]) {
        const spec = resolver.getPrintColorSpec("SpotA", {
          applyInkManagerOverrides: true,
          inkManager: { inks: { SpotA: { aliasTo: target } } },
        });
        // 비-스팟 aliasTo 대상은 무시되어 기존 spot 판이 유지된다.
        expect(spec.kind).toBe("spot");
      }
    });

    it("preserves K100 auto-overprint for 0%-ink convertToProcess with aliasTo Black (P2A-04)", () => {
      const resolver = new ColorResolver();
      resolver.init({
        ZeroSpot: spot("ZeroSpot", { c: 0, m: 0, y: 0, k: 0 }),
        BlackSpot: spot("BlackSpot", { c: 0, m: 0, y: 0, k: 255 }),
      });
      // 0%-잉크 convertToProcess + aliasTo Black: K100 자동 오버프린트가 보존되어야 한다.
      const spec = resolver.getPrintColorSpec("ZeroSpot", {
        isTextOrLine: true,
        applyInkManagerOverrides: true,
        inkManager: {
          inks: {
            ZeroSpot: { convertToProcess: true, aliasTo: "Black" },
          },
        },
      });
      // aliasTo "Black"은 프로세스 원판으로 해석되어 K100 process + auto-overprint.
      expect(spec.kind).toBe("process");
      if (spec.kind === "process") {
        expect(spec.cmyk.k).toBe(255);
        expect(spec.overprint).toBe(true);
      }
    });
  });

  describe("P75-M-E: book-sync dangling-note cleanup + rename case/NFD inkManager remap (WU-P75-04)", () => {
    it("remaps nfc-renamed footnote ruleAbove keys without dangling refs", () => {
      const nfc = "Caf\u00e9";
      const nfd = "Cafe\u0301";
      const source = baseDoc({ colors: { [nfc]: spot(nfc) } });
      const target = baseDoc({
        colors: { [nfd]: spot(nfd) },
        footnoteOptions: {
          ...DEFAULT_FOOTNOTE_OPTIONS,
          ruleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.ruleAbove, color: nfd },
          continuationRuleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.continuationRuleAbove, color: nfd },
        },
      });
      const { document: synced } = synchronizeBookDocument(source, target, { colors: true });
      expect(synced.footnoteOptions?.ruleAbove?.color).toBe(nfc);
      expect(synced.footnoteOptions?.continuationRuleAbove?.color).toBe(nfc);
    });

    it("remaps deletedMixedKeys dangling note-option refs to [Black]", () => {
      const target = baseDoc({
        colors: {
          SpotA: spot("SpotA"),
          MixA: {
            kind: "mixed-ink",
            components: [{ name: "SpotA", type: "spot", tint: 50 }],
          },
        },
        footnoteOptions: {
          ...DEFAULT_FOOTNOTE_OPTIONS,
          ruleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.ruleAbove, color: "MixA" },
        },
      });
      const source = baseDoc({
        colors: {
          SpotA: {
            kind: "base",
            colorType: "process",
            colorModel: "cmyk",
            cmyk: { c: 0, m: 0, y: 0, k: 255 },
          },
        },
      });
      const { document: synced } = synchronizeBookDocument(source, target, { colors: true });
      expect(synced.colors && "MixA" in synced.colors).toBe(false);
      expect(synced.footnoteOptions?.ruleAbove?.color).toBe("[Black]");
    });

    it("remaps case/NFD inkManager.inks variant keys on rename (P2B-03)", () => {
      // 대소문자 변형 키(같은 plate)가 from과 정확 일치하지 않아도 함께 리매핑된다.
      const caseDoc = baseDoc({
        colors: { SpotA: spot("SpotA") },
        inkManager: { inks: { SPOTA: { solidity: 0.4 } } },
      });
      const caseRenamed = renameColorInDocumentData(caseDoc, "SpotA", "SpotB");
      expect(caseRenamed.inkManager?.inks?.SpotB?.solidity).toBe(0.4);
      expect(caseRenamed.inkManager?.inks?.SPOTA).toBeUndefined();

      // NFD 변형 키(같은 plate)도 함께 리매핑된다.
      const nfc = "Caf\u00e9";
      const nfd = "Cafe\u0301";
      const nfdDoc = baseDoc({
        colors: { [nfc]: spot(nfc) },
        inkManager: { inks: { [nfd]: { solidity: 0.6 } } },
      });
      const nfdRenamed = renameColorInDocumentData(nfdDoc, nfc, "CafeRenamed");
      expect(nfdRenamed.inkManager?.inks?.CafeRenamed?.solidity).toBe(0.6);
      expect(nfdRenamed.inkManager?.inks?.[nfd]).toBeUndefined();
    });
  });

  describe("P75-M-F: throwing Proxy / deep clone / plate guards / sparse array (WU-P75-05, 06)", () => {
    it("normalizes throwing Proxy sanitizeSwatchForSerialization to RangeError (P2A-08)", () => {
      const throwing = new Proxy(
        { kind: "base", colorType: "process", colorModel: "cmyk", cmyk: { c: 0, m: 0, y: 0, k: 255 } },
        {
          get(target, prop, receiver) {
            if (prop === "cmyk") throw new Error("cmyk getter");
            return Reflect.get(target, prop, receiver);
          },
        },
      );
      expect(() => sanitizeSwatchForSerialization(throwing as never)).toThrow(RangeError);
    });

    it("depth-limited cloneSwatchSnapshot never leaks original nested object references (P2A-09)", () => {
      let nested: Record<string, unknown> = { leaf: true };
      const originals = new Set<object>([nested]);
      for (let i = 0; i < 130; i += 1) {
        nested = { next: nested };
        originals.add(nested);
      }
      const entry = {
        kind: "base",
        colorType: "process",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 0, k: 255 },
        nested,
      };
      const normalized = normalizeSwatchEntry(entry as never) as unknown as Record<string, unknown>;
      expect(normalized.nested).not.toBe(nested);
      let cursor: unknown = normalized.nested;
      let seen = 0;
      let leaked = false;
      while (cursor && typeof cursor === "object") {
        if (originals.has(cursor)) leaked = true;
        cursor = (cursor as Record<string, unknown>).next;
        seen += 1;
        if (seen > 200) break;
      }
      expect(leaked).toBe(false);
      expect(seen).toBeLessThanOrEqual(128);
    });

    it("plate-identity guards are @throws 없음 for non-string inputs (P2A-10)", () => {
      expect(hasLoneUtf16Surrogate(123 as never)).toBe(false);
      expect(hasControlChar(null as never)).toBe(false);
      expect(getPdfNameInternalByteLength(undefined as never)).toBe(0);
      expect(isReservedSpotColorantName({} as never)).toBe(false);
    });

    it("normalizeDocumentData handles large sparse arrays without OOM/throw (RA-05)", () => {
      const doc = baseDoc({});
      const sparse = new Array(100_000) as unknown[];
      sparse[99_999] = { type: "spot", name: "SpotA", tint: 50 };
      const docWithSparse = {
        ...doc,
        mixedInkGroups: [{ id: "g1", name: "G1", inks: sparse }],
      } as unknown as DocumentData;
      expect(() => normalizeDocumentData(docWithSparse)).not.toThrow();
    });

    it("normalizeMixedInkGroupIdentity is @throws 없음 for non-object inputs", () => {
      expect(normalizeMixedInkGroupIdentity(null)).toBeUndefined();
      expect(normalizeMixedInkGroupIdentity(42)).toBeUndefined();
      const throwing = new Proxy({}, { getPrototypeOf() { throw new Error("proto"); } });
      expect(() => normalizeMixedInkGroupIdentity(throwing)).not.toThrow();
      expect(normalizeMixedInkGroupIdentity(throwing)).toBeUndefined();
    });

    it("getInkManagerKey distinguishes undefined and empty config deterministically", () => {
      expect(getInkManagerKey(undefined)).toBe("undefined");
      expect(getInkManagerKey({})).not.toBe("undefined");
      expect(getInkManagerKey({ inks: { A: { solidity: 1 } } }))
        .toBe(getInkManagerKey({ inks: { A: { solidity: 1 } } }));
    });
  });

  describe("P75-M-G: 180° rotation + rotated table diagonal endpoints (WU-P75-07, RB-01, P2B-02)", () => {
    it("isTranslationOnly rejects 180° and rotationFieldOf returns 180", () => {
      const t180 = rotationAboutCenterTransform(180, 50, 50);
      expect(isTranslationOnly(t180)).toBe(false);
      expect(rotationFieldOf(t180)).toBe(180);
      expect(rotationFieldOf(identityTransform())).toBeUndefined();
    });

    it("transformSegment matches applyTransform for both endpoints", () => {
      const t = rotationAboutCenterTransform(30, 100, 100);
      const seg = transformSegment(10, 20, 30, 40, t);
      const p1 = applyTransform(t, 10, 20);
      const p2 = applyTransform(t, 30, 40);
      expect(seg.x1).toBeCloseTo(p1.x, 6);
      expect(seg.y1).toBeCloseTo(p1.y, 6);
      expect(seg.x2).toBeCloseTo(p2.x, 6);
      expect(seg.y2).toBeCloseTo(p2.y, 6);
    });

    it("emits rotation:180 print entry for a text-frame inside a 180°-rotated frame", () => {
      const colorEng = ColorRegistryEngineImpl.create();
      colorEng.init({ ...createDefaultSystemSwatches(), SpotA: spot("SpotA") });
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
            id: "f-rot",
            type: "frame",
            position: "absolute",
            left: 10,
            top: 20,
            width: 50,
            height: 30,
            rotation: 180,
            children: [{ id: "tf-rot", type: "text-frame", content: "ABC" }],
          },
        ],
      };
      const docData = {
        id: "d-rot",
        width: 100,
        height: 100,
        colors: { ...createDefaultSystemSwatches(), SpotA: spot("SpotA") },
        pages: [pageData],
      };
      const docEng = DocumentEngine.create(docData as never, fontEng, colorEng);
      const pe = PageEngine.create(pageData as never, fontEng, colorEng, 96 / 25.4);
      pe.layout(pageData.children as never);
      docEng.adoptPageEngines([pe]);
      docEng.layout();
      const post = pe.printPostData;
      const tfPost = post.find((item) => item.data.id === "tf-rot");
      expect(tfPost).toBeDefined();
      expect(tfPost?.rotation).toBe(180);
    });

    it("emits rotation:180 for table/image/text/decorations/columnRules/footnoteRules inside 180° frames", () => {
      const colorEng = ColorRegistryEngineImpl.create();
      colorEng.init({ ...createDefaultSystemSwatches(), SpotA: spot("SpotA") });
      const fontEng = {
        ready: true,
        getFontFamily: (name?: string) => name ?? "sans-serif",
        getParsedFont: () => null,
      } as unknown as FontLoaderEngineImpl;
      const pageData = {
        id: "p-rot-all",
        pageNumber: 1,
        width: 100,
        height: 100,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.25 },
        textStyle: { fontFamily: "sans-serif", fontSize: 4 },
        children: [
          {
            id: "f-text-rot",
            type: "frame",
            position: "absolute",
            left: 10,
            top: 10,
            width: 80,
            height: 70,
            rotation: 180,
            children: {
              type: "text-frame",
              id: "tf-rot-all",
              content: [
                "본문 ",
                { content: INLINE_MARKER_SENTINEL, footnoteId: "fn-1" },
                " 끝",
              ],
              column: [24, 24],
              gap: [4],
              columnRule: { width: 0.5, color: "SpotA", style: "solid" },
              textStyle: { fontFamily: "sans-serif", fontSize: 4, underline: true, color: "SpotA" },
              paragraphStyle: { lineGap: 1.25 },
            },
          },
          {
            id: "f-table-rot",
            type: "frame",
            position: "absolute",
            left: 10,
            top: 10,
            width: 20,
            height: 10,
            rotation: 180,
              children: {
                type: "table",
                id: "tbl-rot-all",
                colWidths: [20],
                children: [
                  {
                    type: "tr",
                    height: 10,
                    children: [
                      {
                        type: "td",
                        id: "td-rot-all",
                        diagonals: ["tl-br", "tr-bl"],
                        diagonalColor: "SpotA",
                        diagonalWidth: 0.5,
                        children: [],
                      },
                    ],
                  },
                ],
              },
          },
          {
            id: "f-image-rot",
            type: "frame",
            position: "absolute",
            left: 10,
            top: 10,
            width: 10,
            height: 10,
            rotation: 180,
            children: {
              type: "image",
              id: "img-rot-all",
              x: 0,
              y: 0,
              width: 10,
              height: 10,
              url: "a.png",
              dpi: 72,
              objectFit: "none",
            },
          },
        ],
      };
      const docData = {
        id: "d-rot-all",
        width: 100,
        height: 100,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.25 },
        textStyle: { fontFamily: "sans-serif", fontSize: 4 },
        footnoteOptions: {
          ...DEFAULT_FOOTNOTE_OPTIONS,
          ruleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.ruleAbove, enabled: true, widthMm: 20 },
        },
        footnotes: [{ id: "fn-1", content: ["각주 텍스트"] }],
        pages: [pageData],
      };
      const docEng = DocumentEngine.create(docData as never, fontEng, colorEng);
      const pe = PageEngine.create(pageData as never, fontEng, colorEng, 96 / 25.4);
      pe.layout(pageData.children as never);
      docEng.adoptPageEngines([pe]);
      docEng.layout();

      const post = pe.printPostData;
      const textFramePost = post.find((item) => item.data.id === "f-text-rot");
      expect(textFramePost?.rotation).toBe(180);
      const textPost = post.find((item) => item.data.id === "tf-rot-all");
      expect(textPost?.rotation).toBe(180);
      expect(textPost?.decorations?.length ?? 0).toBeGreaterThan(0);
      expect(textPost?.columnRules?.length ?? 0).toBeGreaterThan(0);
      expect(textPost?.footnoteRules?.length ?? 0).toBeGreaterThan(0);
      for (const deco of textPost?.decorations ?? []) {
        expect(Number.isFinite(deco.x)).toBe(true);
        expect(Number.isFinite(deco.y)).toBe(true);
      }
      for (const rule of textPost?.columnRules ?? []) {
        expect(Number.isFinite(rule.x)).toBe(true);
        expect(Number.isFinite(rule.y1)).toBe(true);
      }
      for (const rule of textPost?.footnoteRules ?? []) {
        expect(Number.isFinite(rule.x)).toBe(true);
        expect(Number.isFinite(rule.y1)).toBe(true);
      }
      const tableFramePost = post.find((item) => item.data.id === "f-table-rot");
      expect(tableFramePost?.rotation).toBe(180);
      const tdPost = post.find((item) => (item.diagonals?.length ?? 0) > 0);
      expect(tdPost).toBeDefined();
      expect(tdPost?.rotation).toBe(180);
      const imagePost = post.find((item) => item.data.id === "img-rot-all");
      expect(imagePost?.rotation).toBe(180);
    });

    it("rotated table cell diagonal endpoints match applyTransform for 30/90/180 degrees", () => {
      const colorEng = ColorRegistryEngineImpl.create();
      colorEng.init({ ...createDefaultSystemSwatches(), SpotA: spot("SpotA") });
      const fontEng = {
        ready: true,
        getFontFamily: (name?: string) => name ?? "sans-serif",
        getParsedFont: () => null,
      } as unknown as FontLoaderEngineImpl;
      for (const deg of [30, 90, 180]) {
        const pageData = {
          id: `p-diag-${deg}`,
          pageNumber: 1,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [
            {
              id: `f-diag-${deg}`,
              type: "frame",
              position: "absolute",
              left: 10,
              top: 20,
              width: 40,
              height: 30,
              rotation: deg,
              children: {
                type: "table",
                id: `tbl-diag-${deg}`,
                colWidths: [20],
                children: [
                  {
                    type: "tr",
                    height: 10,
                    children: [
                      {
                        type: "td",
                        diagonals: ["tl-br", "tr-bl"],
                        diagonalColor: "SpotA",
                        diagonalWidth: 0.5,
                        children: [],
                      },
                    ],
                  },
                ],
              },
            },
          ],
        };
        const pe = PageEngine.create(pageData as never, fontEng, colorEng, 96 / 25.4);
        pe.layout(pageData.children as never);
        const frameEngine = pe.findEngineById(`f-diag-${deg}`) as unknown as {
          absTransformS: AbsTransform;
        };
        const tableEngine = pe.findEngineById(`tbl-diag-${deg}`) as unknown as {
          cellEngines: Array<{
            absRect: { absLeft: number; absTop: number; absWidth: number; absHeight: number };
          }>;
        };
        const rect = tableEngine.cellEngines[0]!.absRect;
        const expectedTlBr = transformSegment(
          rect.absLeft,
          rect.absTop,
          rect.absLeft + rect.absWidth,
          rect.absTop + rect.absHeight,
          frameEngine.absTransformS,
        );
        const expectedTrBl = transformSegment(
          rect.absLeft + rect.absWidth,
          rect.absTop,
          rect.absLeft,
          rect.absTop + rect.absHeight,
          frameEngine.absTransformS,
        );
        const tdPost = pe.printPostData.find((item) => (item.diagonals?.length ?? 0) === 2);
        expect(tdPost).toBeDefined();
        expect(tdPost?.rotation).toBeCloseTo(deg, 6);
        const tlBr = tdPost?.diagonals?.find((d) => d.direction === "tl-br");
        const trBl = tdPost?.diagonals?.find((d) => d.direction === "tr-bl");
        expect(tlBr).toBeDefined();
        expect(trBl).toBeDefined();
        if (tlBr && trBl) {
          expect(tlBr.x1).toBeCloseTo(expectedTlBr.x1, 6);
          expect(tlBr.y1).toBeCloseTo(expectedTlBr.y1, 6);
          expect(tlBr.x2).toBeCloseTo(expectedTlBr.x2, 6);
          expect(tlBr.y2).toBeCloseTo(expectedTlBr.y2, 6);
          expect(trBl.x1).toBeCloseTo(expectedTrBl.x1, 6);
          expect(trBl.y1).toBeCloseTo(expectedTrBl.y1, 6);
          expect(trBl.x2).toBeCloseTo(expectedTrBl.x2, 6);
          expect(trBl.y2).toBeCloseTo(expectedTrBl.y2, 6);
        }
      }
    });
  });

  describe("P75-M-H: outline finite fallback + inkManager cache + borderStyle none (WU-P75-08..12)", () => {
    it("firstFinite falls back to DEFAULT_OUTLINE for NaN/Infinity", () => {
      expect(firstFinite([Number.NaN, Number.POSITIVE_INFINITY], 0.05)).toBe(0.05);
      expect(firstFinite([0.1, Number.NaN], 0.05)).toBe(0.1);
    });

    it("resolveFootnoteRulePaint / resolveInheritedSlotPrintPaint share inheritance semantics", () => {
      const rule = resolveFootnoteRulePaint(
        { colorName: "", tint: 60 },
        { name: "Black", tint: 100 },
      );
      expect(rule.colorName).toBe("Black");
      expect(rule.tint).toBe(60);
      expect(rule.skip).toBe(false);

      const inherited = resolveInheritedSlotPrintPaint(
        undefined,
        undefined,
        undefined,
        { name: "Black", tint: 100 },
      );
      expect(inherited.name).toBe("Black");
      expect(inherited.tint).toBe(100);
    });

    it("repeated inkManager getter calls do not invalidate TextFrameEngine._layoutCache", () => {
      const colorEng = ColorRegistryEngineImpl.create();
      colorEng.init({ ...createDefaultSystemSwatches(), SpotA: spot("SpotA") });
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
            id: "f1",
            type: "frame",
            position: "absolute",
            left: 0,
            top: 0,
            width: 50,
            height: 20,
            children: [{ id: "tf1", type: "text-frame", content: "A" }],
          },
        ],
      };
      const docData = {
        id: "d-cache",
        width: 100,
        height: 100,
        colors: { ...createDefaultSystemSwatches(), SpotA: spot("SpotA") },
        inkManager: { inks: { SpotA: { solidity: 0.5 } } },
        pages: [pageData],
      };
      const docEng = DocumentEngine.create(docData as never, fontEng, colorEng);
      const pe = PageEngine.create(pageData as never, fontEng, colorEng, 96 / 25.4);
      pe.layout(pageData.children as never);
      docEng.adoptPageEngines([pe]);
      docEng.layout();

      type TfCacheProbe = {
        hasLayoutCache: boolean;
        layoutText: () => void;
        _refreshInlineStylesOnly: () => void;
        _layoutCache: { inkManagerKey?: string } | null;
        _resources: unknown;
      };
      const tfEngine = pe.findEngineById("tf1") as unknown as TfCacheProbe;
      expect(tfEngine.hasLayoutCache).toBe(true);
      const cacheBefore = tfEngine._layoutCache;
      expect(cacheBefore).not.toBeNull();
      const keyBefore = cacheBefore?.inkManagerKey;
      const refreshSpy = vi.spyOn(tfEngine, "_refreshInlineStylesOnly");
      // getter 호출마다 새로 클론된 inkManager 객체가 반환되고 resources도 새 객체여도
      // 동일 값이면 _layoutCache를 불필요하게 소각·재매핑하지 않는다.
      void pe.inkManager;
      void pe.inkManager;
      void pe.inkManager;
      tfEngine._resources = pe.resources;
      tfEngine.layoutText();
      expect(tfEngine._layoutCache).toBe(cacheBefore);
      expect(refreshSpy).not.toHaveBeenCalled();
      expect(tfEngine._layoutCache?.inkManagerKey).toBe(keyBefore);

      // 실제 inkManager 값이 바뀌면 즉시 재매핑 경로가 실행되고 키가 갱신된다.
      pe.docDefaults = {
        ...pe.docDefaults,
        inkManager: { inks: { SpotA: { solidity: 0.9 } } },
      };
      tfEngine._resources = pe.resources;
      tfEngine.layoutText();
      expect(refreshSpy).toHaveBeenCalledTimes(1);
      expect(tfEngine._layoutCache?.inkManagerKey).not.toBe(keyBefore);
    });

    it("P1B-01: borderStyle 'none' omits both borderColorSpec and legacy color in PrintPostData", () => {
      const colorEng = ColorRegistryEngineImpl.create();
      colorEng.init({ ...createDefaultSystemSwatches(), SpotA: spot("SpotA") });
      const fontEng = FontLoaderEngineImpl.create();
      const pageData = {
        id: "p-border-none",
        pageNumber: 1,
        width: 100,
        height: 100,
        columns: 1,
        gap: 0,
        paragraphStyle: {},
        textStyle: {},
        children: [
          {
            id: "f-border-none",
            type: "frame",
            position: "absolute",
            left: 10,
            top: 10,
            width: 40,
            height: 20,
            borderTopWidth: 1,
            borderRightWidth: 1,
            borderBottomWidth: 1,
            borderLeftWidth: 1,
            borderStyle: "none",
            borderColor: "SpotA",
            borderTint: 80,
          },
        ],
      };
      const pe = PageEngine.create(pageData as never, fontEng, colorEng, 96 / 25.4);
      pe.layout(pageData.children as never);
      const framePost = pe.printPostData.find((item) => item.data.id === "f-border-none") as
        | { borders?: Array<{ borderColorSpec?: unknown; color?: unknown }> }
        | undefined;
      expect(framePost).toBeDefined();
      for (const b of framePost?.borders ?? []) {
        expect(b.borderColorSpec).toBeUndefined();
        expect(b.color).toBeUndefined();
      }
    });

    it("P1B-03: mergeFrameLayoutFromMaster inherits colorize* atomically only when local colorizeColor is absent", () => {
      const masterFrame = {
        id: "m-img",
        type: "frame" as const,
        position: "absolute" as const,
        left: 0,
        top: 0,
        width: 30,
        height: 30,
        children: {
          id: "m-img-child",
          type: "image" as const,
          url: "master.png",
          colorizeColor: "MasterSpot",
          colorizeTint: 50,
          colorizeOverprint: true,
        },
      };
      const localWithoutColorize = {
        id: "l-img-1",
        type: "frame" as const,
        position: "absolute" as const,
        left: 0,
        top: 0,
        width: 30,
        height: 30,
        children: {
          id: "l-img-child-1",
          type: "image" as const,
          url: "local.png",
        },
      };
      const mergedInherit = mergeFrameLayoutFromMaster(localWithoutColorize as never, masterFrame as never);
      const inheritedImg = mergedInherit.children as {
        colorizeColor?: string;
        colorizeTint?: number;
        colorizeOverprint?: boolean;
      };
      expect(inheritedImg.colorizeColor).toBe("MasterSpot");
      expect(inheritedImg.colorizeTint).toBe(50);
      expect(inheritedImg.colorizeOverprint).toBe(true);
    });
  });

  describe("P75-M-L: AST gates + React wrapper compile/import (WU-P75-20)", () => {
    it("keeps spot-color and engine-dom-free gates at 0 violations with new counts", async () => {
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
      expect(ssotTestRun.stdout).toContain("PASS (91 blocked, 35 allowed)");

      const domFreeRun = await runNodeScript(domFree);
      expect(domFreeRun.status).toBe(0);
      expect(domFreeRun.stdout).toContain("0 violations");
      const domFreeTestRun = await runNodeScript(domFreeTest);
      expect(domFreeTestRun.status).toBe(0);
      expect(domFreeTestRun.stdout).toContain("PASS (221 blocked, 60 allowed)");
    }, 300_000);

    it("LayoutFrame forwards new spot/tint/overprint/radius props", () => {
      const frameSrc = readFileSync(
        resolve(__dirname, "..", "react", "components", "layout-frame.tsx"),
        "utf8",
      );
      for (const prop of ["backgroundTint", "backgroundOverprint", "borderTint", "borderOverprint", "borderRadius"]) {
        const occurrences = frameSrc.split(prop).length - 1;
        // 타입 선언 + 구조분해 + useLayoutElementProps 전달(최소 3회)이어야 실제 포워딩이다.
        expect(occurrences).toBeGreaterThanOrEqual(3);
      }
    });

    it("LayoutTableCell forwards new spot/tint/overprint/diagonal props", () => {
      const cellSrc = readFileSync(
        resolve(__dirname, "..", "react", "components", "layout-table-cell.tsx"),
        "utf8",
      );
      for (const prop of [
        "backgroundTint",
        "backgroundOverprint",
        "diagonals",
        "diagonalWidth",
        "diagonalColor",
        "diagonalTint",
        "diagonalOverprint",
      ]) {
        const occurrences = cellSrc.split(prop).length - 1;
        expect(occurrences).toBeGreaterThanOrEqual(3);
      }
    });
  });

  describe("Patch 75.1 contract verification matrix (P75.1-M-A..F)", () => {
    it("P75.1-M-A: isTranslationOnly, inverseRotateDelta, rotateDelta treat 180deg and Y-flip as non-translation", () => {
      const t180 = rotationAboutCenterTransform(180, 50, 50);
      expect(isTranslationOnly(t180)).toBe(false);
      const inv180 = inverseRotateDelta(t180, 10, 20);
      expect(inv180.dx).toBeCloseTo(-10, 6);
      expect(inv180.dy).toBeCloseTo(-20, 6);
      const fwd180 = rotateDelta(t180, 10, 20);
      expect(fwd180.dx).toBeCloseTo(-10, 6);
      expect(fwd180.dy).toBeCloseTo(-20, 6);

      const flipY: AbsTransform = { a: 1, b: 0, c: 0, d: -1, e: 0, f: 100 };
      expect(isTranslationOnly(flipY)).toBe(false);
      expect(inverseRotateDelta(flipY, 10, 20)).toEqual({ dx: 10, dy: -20 });
      expect(rotateDelta(flipY, 10, 20)).toEqual({ dx: 10, dy: -20 });
    });

    it("P75.1-M-C: invalid Lab + valid CMYK spot swatch is consistent across all 4 APIs, invalid CMYK is blocked", () => {
      const badLabGoodCmyk: ColorSwatchEntry = {
        kind: "base",
        colorType: "spot",
        colorModel: "lab",
        lab: { l: 120, a: -200, b: 0 },
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "BadLabGoodCmyk",
      };
      const badLabBadCmyk: ColorSwatchEntry = {
        kind: "base",
        colorType: "spot",
        colorModel: "lab",
        lab: { l: 120, a: -200, b: 0 },
        cmyk: { c: -10, m: 300, y: 0, k: 0 },
        spotName: "BadLabBadCmyk",
      };
      const outOfRangeCmyk: ColorSwatchEntry = {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: -50, m: 999, y: 0, k: 0 },
        spotName: "OutOfRange",
      };
      const colors: CMYKColorSet = {
        BadLabGoodCmyk: badLabGoodCmyk,
        BadLabBadCmyk: badLabBadCmyk,
        OutOfRange: outOfRangeCmyk,
        SourceSpot: spot("SourceSpot"),
      };
      const resolver = new ColorResolver();
      resolver.init(colors);

      // Invalid Lab + Valid CMYK: 4-API 모두 일관되게 유효 별색으로 판정
      expect(resolver.isSpot("BadLabGoodCmyk")).toBe(true);
      expect(isValidMixedInkSpotComponent(colors, "BadLabGoodCmyk")).toBe(true);
      expect(resolver.getPrintColorSpec("BadLabGoodCmyk").kind).toBe("spot");
      const aliasAllowed = resolver.getPrintColorSpec("SourceSpot", {
        applyInkManagerOverrides: true,
        inkManager: { inks: { SourceSpot: { aliasTo: "BadLabGoodCmyk" } } },
      });
      expect(aliasAllowed.kind).toBe("spot");
      if (aliasAllowed.kind === "spot") {
        expect(aliasAllowed.spotName).toBe("BadLabGoodCmyk");
      }

      // Invalid Lab + Invalid CMYK & Out-of-range CMYK: 4-API 모두 차단
      for (const badName of ["BadLabBadCmyk", "OutOfRange"]) {
        expect(resolver.isSpot(badName)).toBe(false);
        expect(isValidMixedInkSpotComponent(colors, badName)).toBe(false);
        expect(resolver.getPrintColorSpec(badName).kind).toBe("process");
        const aliasBlocked = resolver.getPrintColorSpec("SourceSpot", {
          applyInkManagerOverrides: true,
          inkManager: { inks: { SourceSpot: { aliasTo: badName } } },
        });
        expect(aliasBlocked.kind).toBe("spot");
        if (aliasBlocked.kind === "spot") {
          expect(aliasBlocked.spotName).toBe("SourceSpot");
        }
      }
    });

    it("P75.1-M-D: getInkManagerKey never throws and always returns string for hostile inputs", () => {
      const throwingGetterObj = {
        get inks(): unknown {
          throw new Error("boom");
        },
      };
      const throwingProxy = new Proxy({}, {
        get() {
          throw new Error("proxy boom");
        },
      });
      const circular: Record<string, unknown> = { a: 1 };
      circular.self = circular;

      for (const hostile of [
        throwingGetterObj,
        throwingProxy,
        new Map([["a", 1]]),
        new Date(0),
        circular,
      ]) {
        let key: unknown;
        expect(() => {
          key = getInkManagerKey(hostile as never);
        }).not.toThrow();
        expect(typeof key).toBe("string");
      }
    });

    it("P75.1-M-E: mergeFrameLayoutFromMaster does not mix master colorizeTint/Overprint when local colorizeColor is set", () => {
      const masterFrame = {
        id: "m-img",
        type: "frame" as const,
        position: "absolute" as const,
        left: 0,
        top: 0,
        width: 30,
        height: 30,
        children: {
          id: "m-img-child",
          type: "image" as const,
          url: "master.png",
          colorizeColor: "MasterSpot",
          colorizeTint: 50,
          colorizeOverprint: true,
        },
      };
      const localWithColorize = {
        id: "l-img",
        type: "frame" as const,
        position: "absolute" as const,
        left: 0,
        top: 0,
        width: 30,
        height: 30,
        children: {
          id: "l-img-child",
          type: "image" as const,
          url: "local.png",
          colorizeColor: "LocalSpot",
        },
      };
      const merged = mergeFrameLayoutFromMaster(localWithColorize as never, masterFrame as never);
      const mergedImg = merged.children as {
        colorizeColor?: string;
        colorizeTint?: number;
        colorizeOverprint?: boolean;
      };
      expect(mergedImg.colorizeColor).toBe("LocalSpot");
      expect(mergedImg.colorizeTint).toBeUndefined();
      expect(mergedImg.colorizeOverprint).toBeUndefined();
    });
  });
});
