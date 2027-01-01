/**
 * Patch 75 전역 불변식 속성 기반 테스트(PBT).
 *
 * 결정적 시드 PRNG(`mulberry32`, 외부 의존성 없음)로 각 불변식당 200~500회 무작위
 * 케이스를 생성해 CI 100% 재현 가능하게 검증한다. 단일 사례 회귀 테스트로는
 * 놓치기 쉬운 색상·회전·동기화·방어 계약을 전역적으로 고정한다.
 *
 * @file src/engine/spot-color-invariants.pbt.test.ts
 */

import { describe, expect, it } from "vitest";
import type { CMYKColorSet, ColorSwatchEntry, DocumentData, PrintColorSpec } from "@/types";
import { DEFAULT_FOOTNOTE_OPTIONS } from "@/types/layout/note.type";
import {
  ColorResolver,
  createDefaultSystemSwatches,
  deduplicateMixedInkGroupInks,
  getInkManagerKey,
  hasControlChar,
  hasLoneUtf16Surrogate,
  getPdfNameInternalByteLength,
  isReservedSpotColorantName,
  mergeMixedInkComponentsByPlate,
  normalizeMixedInkGroupIdentity,
  safeDeepClonePlainValue,
  safeReadProp,
} from "./spot-color";
import {
  applyTransform,
  identityTransform,
  isTranslationOnly,
  rotationAboutCenterTransform,
  rotationFieldOf,
  transformPrintRect,
  transformSegment,
} from "./affine-transform";
import { synchronizeBookDocument } from "./book-sync";
import { renameColorInDocumentData, replaceColorInDocumentData } from "./color-references";
import { PageEngine } from "./page-engine";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";

/** 결정적 32비트 PRNG (mulberry32) — 외부 의존성 없이 CI 재현 가능. */
const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const randInt = (rng: () => number, min: number, max: number): number =>
  Math.floor(rng() * (max - min + 1)) + min;

const randByte = (rng: () => number): number => randInt(rng, 0, 255);

const pick = <T>(rng: () => number, arr: readonly T[]): T =>
  arr[Math.floor(rng() * arr.length)]!;

const shuffle = <T>(rng: () => number, arr: readonly T[]): T[] => {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
};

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

/** 별색명이 키와 다른(공유 spotName) 커스텀 스팟 스와치. */
const spotAlias = (
  spotName: string,
  cmyk = { c: 0, m: 255, y: 0, k: 0 },
  extra?: SpotExtra,
): ColorSwatchEntry => ({
  kind: "base",
  colorType: "spot",
  colorModel: "cmyk",
  spotName,
  cmyk,
  ...(extra ?? {}),
});

const baseDoc = (partial: Partial<DocumentData> = {}): DocumentData => ({
  id: "pbt-doc",
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  pages: [],
  ...partial,
});

/** 유효/오염 Base 스와치, Tint, MixedInk를 무작위 생성한다. */
const randomSwatch = (
  rng: () => number,
  name: string,
): ColorSwatchEntry => {
  const kind = pick(rng, [
    "base-spot-valid",
    "base-spot-corrupt",
    "base-spot-invalid-lab-valid-cmyk",
    "base-spot-invalid-lab-invalid-cmyk",
    "base-process",
    "tint",
    "mixed-ink",
  ]);
  const corrupt = rng() < 0.5;
  switch (kind) {
    case "base-spot-valid":
      return {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        spotName: name,
        cmyk: { c: randByte(rng), m: randByte(rng), y: randByte(rng), k: randByte(rng) },
      };
    case "base-spot-corrupt":
      return {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        spotName: name,
        cmyk: corrupt
          ? { c: rng() < 0.5 ? -50 : 999, m: 0, y: 0, k: 0 }
          : { c: 0, m: 0, y: 0, k: 0 },
      };
    case "base-spot-invalid-lab-valid-cmyk":
      return {
        kind: "base",
        colorType: "spot",
        colorModel: "lab",
        spotName: name,
        lab: { l: 120, a: -200, b: 200 },
        cmyk: { c: randByte(rng), m: randByte(rng), y: randByte(rng), k: randByte(rng) },
      };
    case "base-spot-invalid-lab-invalid-cmyk":
      return {
        kind: "base",
        colorType: "spot",
        colorModel: "lab",
        spotName: name,
        lab: { l: 120, a: -200, b: 200 },
        cmyk: { c: -10, m: 300, y: 0, k: 0 },
      };
    case "base-process":
      return {
        kind: "base",
        colorType: "process",
        colorModel: "cmyk",
        cmyk: { c: randByte(rng), m: randByte(rng), y: randByte(rng), k: randByte(rng) },
      };
    case "tint":
      return { kind: "tint", parentName: pick(rng, ["SpotA", "[None]", "Missing"]), tint: randInt(rng, 0, 100) };
    case "mixed-ink":
    default:
      return {
        kind: "mixed-ink",
        components: [
          { name: "SpotA", type: "spot" as const, tint: randInt(rng, 0, 100) },
          ...(rng() < 0.5
            ? [{ name: "Black", type: "process" as const, tint: randInt(rng, 0, 100) }]
            : []),
        ],
      };
  }
};

/** devicen colorant 정규화(순서 무관 비교용). */
const normalizeColorants = (
  spec: PrintColorSpec,
): Array<{ name: string; tint: number | undefined; solidity: number | undefined; inkType: string | undefined }> =>
  spec.kind === "devicen"
    ? spec.colorants
        .map((c) => ({ name: c.name, tint: c.tint, solidity: c.solidity, inkType: c.inkType }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    : [];

describe("Patch 75 spot-color property-based invariants (deterministic mulberry32)", () => {
  it("invariant 1: 4-API consistency (isSpot ↔ printSpec, get/getCSSColor no-throw)", () => {
    const rng = mulberry32(0x75a1);
    for (let i = 0; i < 300; i += 1) {
      const colors: CMYKColorSet = {
        SpotA: spot("SpotA"),
        SpotB: spot("SpotB", { c: 255, m: 0, y: 0, k: 0 }),
      };
      const key = `k${i}`;
      colors[key] = randomSwatch(rng, `Plate${i}`);
      const resolver = new ColorResolver();
      resolver.init(colors);
      const isSpot = resolver.isSpot(key);
      const spec = resolver.getPrintColorSpec(key);
      expect(() => resolver.get(key)).not.toThrow();
      expect(() => resolver.getCSSColor(key)).not.toThrow();
      if (isSpot) {
        expect(spec.kind === "spot" || spec.kind === "devicen").toBe(true);
      } else {
        // Base/Tint는 isSpot false면 spot 판을 방출하지 않는다.
        // mixed-ink는 WU-P18-01 permissive-structure 예외(getCSSColor/getPrintColorSpec가
        // 비-plain 원소를 skip 허용)로 isSpot(strict)과 다를 수 있다.
        const entry = resolver.getSwatch(key);
        if (entry && (entry.kind === "base" || entry.kind === "tint")) {
          expect(spec.kind === "spot").toBe(false);
        }
      }
    }
  });

  it("invariant 2: MixedInk component order commutativity (reference vs shuffled)", () => {
    const rng = mulberry32(0x75a2);
    const components = [
      { name: "SpotA", type: "spot" as const, tint: 20 },
      { name: "SpotB", type: "spot" as const, tint: 40 },
      { name: "Black", type: "process" as const, tint: 60 },
      { name: "SpotC", type: "spot" as const, tint: 10 },
    ];
    const baseColors: CMYKColorSet = {
      SpotA: spot("SpotA"),
      SpotB: spot("SpotB"),
      SpotC: spot("SpotC"),
    };
    const reference = new ColorResolver();
    reference.init({ ...baseColors, mix: { kind: "mixed-ink", components } });
    const referenceSpec = reference.getPrintColorSpec("mix");
    const referenceNormalized = normalizeColorants(referenceSpec);

    for (let i = 0; i < 250; i += 1) {
      const shuffled = shuffle(rng, components);
      const resolver = new ColorResolver();
      resolver.init({ ...baseColors, mix: { kind: "mixed-ink", components: shuffled } });
      const spec = resolver.getPrintColorSpec("mix");
      expect(spec.kind).toBe("devicen");
      expect(normalizeColorants(spec)).toEqual(referenceNormalized);
    }
  });

  it("invariant 2b: shared-spotName metadata order commutativity (solidity/inkType)", () => {
    const rng = mulberry32(0x752b);
    const inkTypes: Array<NonNullable<SpotExtra["inkType"]>> = [
      "normal",
      "opaque",
      "opaque-ignore",
      "transparent",
    ];
    for (let i = 0; i < 120; i += 1) {
      const colors: CMYKColorSet = {
        BrandRed: spotAlias(
          "BrandRed",
          { c: 0, m: 255, y: 0, k: 0 },
          { solidity: Number(rng().toFixed(2)), inkType: pick(rng, inkTypes) },
        ),
        LogoRed: spotAlias(
          "BrandRed",
          { c: 0, m: 255, y: 0, k: 0 },
          { solidity: Number(rng().toFixed(2)), inkType: pick(rng, inkTypes) },
        ),
        SpotExtra: spotAlias(
          "BrandRed",
          { c: 0, m: 255, y: 0, k: 0 },
          { solidity: Number(rng().toFixed(2)), inkType: pick(rng, inkTypes) },
        ),
        SpotB: spot("SpotB", { c: 255, m: 0, y: 0, k: 0 }),
      };
      const count = randInt(rng, 2, 4);
      const candidates = [
        { name: "BrandRed", type: "spot" as const, tint: randInt(rng, 0, 100) },
        { name: "LogoRed", type: "spot" as const, tint: randInt(rng, 0, 100) },
        { name: "SpotExtra", type: "spot" as const, tint: randInt(rng, 0, 100) },
        { name: "SpotB", type: "spot" as const, tint: randInt(rng, 0, 100) },
      ].slice(0, count);

      const resolve = (comps: typeof candidates): PrintColorSpec => {
        const resolver = new ColorResolver();
        resolver.init({ ...colors, mix: { kind: "mixed-ink", components: comps } });
        return resolver.getPrintColorSpec("mix");
      };
      const forward = resolve(candidates);
      const shuffled = resolve(shuffle(rng, candidates));
      expect(forward.kind).toBe("devicen");
      expect(shuffled.kind).toBe("devicen");
      const forwardList = normalizeColorants(forward);
      const shuffledList = normalizeColorants(shuffled);
      expect(shuffledList.length).toBe(forwardList.length);
      for (let j = 0; j < forwardList.length; j += 1) {
        expect(shuffledList[j]!.name).toBe(forwardList[j]!.name);
        expect(shuffledList[j]!.solidity).toBe(forwardList[j]!.solidity);
        expect(shuffledList[j]!.inkType).toBe(forwardList[j]!.inkType);
        if (forwardList[j]!.tint === undefined) {
          expect(shuffledList[j]!.tint).toBeUndefined();
        } else {
          expect(shuffledList[j]!.tint).toBeCloseTo(forwardList[j]!.tint!, 6);
        }
      }
    }
  });

  it("invariant 3: InkManager alias chains terminate and never emit document-defined non-spot ghost plates", () => {
    const rng = mulberry32(0x75a3);
    const spotNames = ["P1", "P2", "P3", "P4", "P5"];
    for (let i = 0; i < 200; i += 1) {
      const colors: CMYKColorSet = {
        SpotA: spot("SpotA"),
        MyProcess: { kind: "base", colorType: "process", colorModel: "cmyk", cmyk: { c: 0, m: 0, y: 0, k: 255 } },
        MyTint: { kind: "tint", parentName: "MyProcess", tint: 50 },
        MyMixed: { kind: "mixed-ink", components: [{ name: "SpotA", type: "spot", tint: 50 }] },
        ...Object.fromEntries(spotNames.map((n) => [n, spot(n)])),
      };
      const nonSpotNames = ["MyProcess", "MyTint", "MyMixed"];
      const inks: Record<string, { aliasTo?: string; convertToProcess?: boolean; solidity?: number }> = {};
      for (const n of spotNames) {
        const r = rng();
        if (r < 0.3) {
          inks[n] = { aliasTo: pick(rng, ["SpotA", "MyProcess", "P1", n]) };
        } else if (r < 0.5) {
          inks[n] = { convertToProcess: true };
        } else if (r < 0.7) {
          inks[n] = { solidity: rng() };
        }
      }
      const resolver = new ColorResolver();
      resolver.init(colors);
      for (const n of spotNames) {
        const spec = resolver.getPrintColorSpec(n, {
          applyInkManagerOverrides: true,
          inkManager: { inks },
        });
        // 문서 내 비-스팟 스와치명이 별색 colorant/spotName으로 방출되지 않는다.
        if (spec.kind === "spot") {
          expect(nonSpotNames).not.toContain(spec.spotName);
        }
        if (spec.kind === "devicen") {
          for (const c of spec.colorants) {
            if (c.type === "spot") {
              expect(nonSpotNames).not.toContain(c.name);
            }
          }
        }
      }
    }
  });

  it("invariant 4: affine geometry + real PrintPostData rotation meta", () => {
    const rng = mulberry32(0x75a4);
    const angles = [0, 30, 90, 180, 270, 315];
    for (let i = 0; i < 240; i += 1) {
      const deg = pick(rng, angles);
      const t = rotationAboutCenterTransform(deg, randInt(rng, 0, 100), randInt(rng, 0, 100));
      const x1 = randInt(rng, -50, 50);
      const y1 = randInt(rng, -50, 50);
      const x2 = randInt(rng, -50, 50);
      const y2 = randInt(rng, -50, 50);
      const w = randInt(rng, 1, 50);
      const h = randInt(rng, 1, 50);

      if (deg === 180) {
        expect(isTranslationOnly(t)).toBe(false);
        expect(rotationFieldOf(t)).toBe(180);
      }
      if (deg === 0) {
        expect(isTranslationOnly(identityTransform())).toBe(true);
        expect(rotationFieldOf(identityTransform())).toBeUndefined();
      }

      const p1 = applyTransform(t, x1, y1);
      const p2 = applyTransform(t, x2, y2);
      const seg = transformSegment(x1, y1, x2, y2, t);
      expect(seg.x1).toBeCloseTo(p1.x, 6);
      expect(seg.y1).toBeCloseTo(p1.y, 6);
      expect(seg.x2).toBeCloseTo(p2.x, 6);
      expect(seg.y2).toBeCloseTo(p2.y, 6);

      const rect = transformPrintRect(x1, y1, w, h, t);
      const origin = applyTransform(t, x1, y1);
      expect(rect.x).toBeCloseTo(origin.x, 6);
      expect(rect.y).toBeCloseTo(origin.y, 6);
      expect(rect.width).toBe(w);
      expect(rect.height).toBe(h);
    }

    // 실제 PrintPostData: 회전 프레임 내부 텍스트 프레임 엔트리의 rotation meta를 검증한다.
    const colorEng = ColorRegistryEngineImpl.create();
    colorEng.init({ ...createDefaultSystemSwatches(), SpotA: spot("SpotA") });
    const fontEng = FontLoaderEngineImpl.create();
    for (const deg of angles) {
      const pageData = {
        id: `p-${deg}`,
        pageNumber: 1,
        width: 100,
        height: 100,
        columns: 1,
        gap: 0,
        paragraphStyle: {},
        textStyle: {},
        children: [
          {
            id: `f-${deg}`,
            type: "frame",
            position: "absolute",
            left: 10,
            top: 20,
            width: 50,
            height: 30,
            rotation: deg,
            children: [{ id: `tf-${deg}`, type: "text-frame", content: "A" }],
          },
        ],
      };
      const pe = PageEngine.create(pageData as never, fontEng, colorEng, 96 / 25.4);
      pe.layout(pageData.children as never);
      const tfPost = pe.printPostData.find((item) => item.data.id === `tf-${deg}`);
      expect(tfPost).toBeDefined();
      if (deg === 0) {
        expect(tfPost?.rotation).toBeUndefined();
      } else {
        const expectedRot = deg === 180 ? 180 : ((deg + 180) % 360) - 180;
        expect(tfPost?.rotation).toBeCloseTo(expectedRot, 6);
      }
    }
  });

  it("invariant 5: no dangling color refs after rename/replace/synchronizeBookDocument", () => {
    for (let i = 0; i < 200; i += 1) {
      const from = `Old${i}`;
      const to = `New${i}`;
      const doc = baseDoc({
        colors: { [from]: spot(from) },
        footnoteOptions: {
          ...DEFAULT_FOOTNOTE_OPTIONS,
          ruleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.ruleAbove, color: from },
          continuationRuleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.continuationRuleAbove, color: from },
        },
        inkManager: { inks: { [from]: { solidity: 0.5 } } },
      });
      const renamed = renameColorInDocumentData(doc, from, to);
      expect(renamed.footnoteOptions?.ruleAbove?.color).toBe(to);
      expect(renamed.footnoteOptions?.continuationRuleAbove?.color).toBe(to);
      expect(renamed.inkManager?.inks?.[to]?.solidity).toBe(0.5);

      const replaced = replaceColorInDocumentData(doc, from, "[Black]");
      expect(replaced.footnoteOptions?.ruleAbove?.color).toBe("[Black]");
    }

    // synchronizeBookDocument: NFC source vs NFD target + spot→process 강등으로 인한 deletedMixedKeys가
    // 각주 규칙·미주 옵션·스타일 색상 참조에서 댕글링을 남기지 않는다.
    for (let i = 0; i < 100; i += 1) {
      const nfc = `Caf\u00e9${i}`;
      const nfd = `Cafe\u0301${i}`;
      const source = baseDoc({
        colors: {
          [nfc]: spot(nfc),
          SpotA: { kind: "base", colorType: "process", colorModel: "cmyk", cmyk: { c: 0, m: 0, y: 0, k: 255 } },
        },
        endnoteOptions: {
          title: "Endnotes",
          numberingStyle: "arabic",
          startAt: 1,
          restartEvery: "continuous",
          referencePosition: "superscript",
          separator: "\t",
          scope: "document",
        },
      });
      const target = baseDoc({
        colors: {
          [nfd]: spot(nfd),
          SpotA: spot("SpotA"),
          DeadMix: { kind: "mixed-ink", components: [{ name: "SpotA", type: "spot", tint: 50 }] },
        },
        footnoteOptions: {
          ...DEFAULT_FOOTNOTE_OPTIONS,
          ruleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.ruleAbove, color: nfd },
          continuationRuleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.continuationRuleAbove, color: "DeadMix" },
        },
        styles: [
          { name: "NoteRef", type: "character", textStyle: { color: nfd } },
          { name: "DeadRef", type: "character", textStyle: { color: "DeadMix" } },
        ],
      });
      const { document: synced } = synchronizeBookDocument(source, target, {
        colors: true,
        endnoteOptions: true,
      });
      expect(synced.colors?.DeadMix).toBeUndefined();
      expect(synced.footnoteOptions?.ruleAbove?.color).toBe(nfc);
      expect(synced.footnoteOptions?.continuationRuleAbove?.color).toBe("[Black]");
      expect(synced.styles?.find((s) => s.name === "NoteRef")?.textStyle?.color).toBe(nfc);
      expect(synced.styles?.find((s) => s.name === "DeadRef")?.textStyle?.color).toBe("[Black]");
      expect(synced.endnoteOptions?.title).toBe("Endnotes");
    }
  });

  it("invariant 6: @throws 없음 defense for random non-string/null/sparse/throwing inputs", () => {
    const rng = mulberry32(0x75a6);
    const throwingGet = new Proxy({}, { get() { throw new Error("get"); } });
    const throwingKeys = new Proxy([], { ownKeys() { throw new Error("keys"); } });
    for (let i = 0; i < 250; i += 1) {
      const junk = pick(rng, [null, 42, "x", {}, throwingGet, throwingKeys, undefined]);
      expect(() => deduplicateMixedInkGroupInks(junk as never)).not.toThrow();
      expect(() => normalizeMixedInkGroupIdentity(junk)).not.toThrow();
      expect(() => safeReadProp(junk, "k")).not.toThrow();
      expect(() => safeDeepClonePlainValue(junk)).not.toThrow();
      expect(() => getInkManagerKey(junk as never)).not.toThrow();
      expect(() => mergeMixedInkComponentsByPlate(junk as never)).not.toThrow();
      expect(() => hasLoneUtf16Surrogate(junk as never)).not.toThrow();
      expect(() => hasControlChar(junk as never)).not.toThrow();
      expect(() => getPdfNameInternalByteLength(junk as never)).not.toThrow();
      expect(() => isReservedSpotColorantName(junk as never)).not.toThrow();
    }
  });
});
