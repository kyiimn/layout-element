import { describe, expect, it } from "vitest";
import { ColorResolver } from "../../color-resolver";
import {
  isSkippableImplicitBlackPaintColorName,
  isSkippableShapePaintColorName,
  normalizeSpotPlateKey,
  resolveImplicitBlackColorName,
} from "../plate-identity";
import {
  createDeviceNPlateMergeState,
  mergeDeviceNColorantEntry,
  type DeviceNPlateMergeState,
  type MutableDeviceNColorant,
} from "../devicen-merge";
import { walkTintChainGeneric } from "../tint-chain-walker";
import { SYSTEM_SWATCH_BLACK, SYSTEM_SWATCH_NONE } from "@/types";

describe("domain-invariants matrix (WU-17)", () => {
  it("enforces [Black] / [None] / 'default' / empty / whitespace policy matrix", () => {
    expect(isSkippableShapePaintColorName(SYSTEM_SWATCH_NONE)).toBe(true);
    expect(isSkippableShapePaintColorName(` ${SYSTEM_SWATCH_NONE} `)).toBe(true);
    expect(isSkippableShapePaintColorName("")).toBe(true);
    expect(isSkippableShapePaintColorName("   ")).toBe(true);

    expect(resolveImplicitBlackColorName("")).toBe(SYSTEM_SWATCH_BLACK);
    expect(resolveImplicitBlackColorName("   ")).toBe(SYSTEM_SWATCH_BLACK);
    expect(resolveImplicitBlackColorName(undefined)).toBe(SYSTEM_SWATCH_BLACK);

    expect(isSkippableImplicitBlackPaintColorName(SYSTEM_SWATCH_NONE)).toBe(true);
    // "default" / " DEFAULT " / "" / [Black] are implicit [Black], NOT skipped
    expect(isSkippableImplicitBlackPaintColorName("default")).toBe(false);
    expect(isSkippableImplicitBlackPaintColorName(" DEFAULT ")).toBe(false);
    expect(isSkippableImplicitBlackPaintColorName("")).toBe(false);
    expect(isSkippableImplicitBlackPaintColorName(SYSTEM_SWATCH_BLACK)).toBe(false);
  });

  it("merges NFC/NFD and case-variant spot plates deterministically and caps subtractive tint at 100%", () => {
    const nfc = "금색".normalize("NFC");
    const nfd = "금색".normalize("NFD");
    expect(normalizeSpotPlateKey(nfc)).toBe(normalizeSpotPlateKey(nfd));

    const list: MutableDeviceNColorant[] = [];
    const indexByKey = new Map<string, number>();
    const stateByKey = new Map<string, DeviceNPlateMergeState>();
    const canonicalKeys = new Set<string>();

    mergeDeviceNColorantEntry(
      list,
      indexByKey,
      { name: nfd, type: "spot", tint: 50 },
      canonicalKeys,
      false,
      nfd,
      stateByKey,
    );
    mergeDeviceNColorantEntry(
      list,
      indexByKey,
      { name: nfc, type: "spot", tint: 50 },
      canonicalKeys,
      true,
      nfc,
      stateByKey,
    );

    expect(list).toHaveLength(1);
    expect(list[0]?.name).toBe(nfc);
    // 감산 합성: 1 - (1 - 0.5) * (1 - 0.5) = 0.75 → 75%
    expect(list[0]?.tint).toBeCloseTo(75, 5);

    // 100% + 100% 상한 100% 유지
    mergeDeviceNColorantEntry(
      list,
      indexByKey,
      { name: nfc, type: "spot", tint: 100 },
      canonicalKeys,
      true,
      nfc,
      stateByKey,
    );
    expect(list[0]?.tint).toBe(100);
    expect(createDeviceNPlateMergeState()).toBeDefined();
  });

  it("filters zero-ink components in ColorResolver DeviceN specs and resolves tint chains deterministically", () => {
    const resolver = new ColorResolver();
    resolver.init({
      BrandSpot: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "BrandSpot",
      },
      ZeroMix: {
        kind: "mixed-ink",
        components: [
          { type: "spot", name: "BrandSpot", tint: 0 },
          { type: "process", name: "Cyan", tint: 40 },
        ],
      },
      HalfTint: {
        kind: "tint",
        parentName: "BrandSpot",
        tint: 50,
      },
      QuarterTint: {
        kind: "tint",
        parentName: "HalfTint",
        tint: 50,
      },
    });

    const zeroSpec = resolver.getPrintColorSpec("ZeroMix");
    expect(zeroSpec.kind).toBe("devicen");
    if (zeroSpec.kind === "devicen") {
      expect(zeroSpec.colorants.some((c) => c.name === "Cyan" && c.tint === 40)).toBe(true);
      const spotCol = zeroSpec.colorants.find((c) => c.name === "BrandSpot");
      expect(spotCol?.tint ?? 0).toBe(0);
    }

    expect(resolver.getPrintColorSpec("QuarterTint", { tint: 100 })).toMatchObject({
      kind: "spot",
    });

    const tintMap = new Map<string, { kind: string; parentName?: string; tint?: number }>([
      ["Base", { kind: "base" }],
      ["T50", { kind: "tint", parentName: "Base", tint: 50 }],
      ["T25", { kind: "tint", parentName: "T50", tint: 50 }],
    ]);

    expect(walkTintChainGeneric("T25", 100, (k) => tintMap.get(k))).toMatchObject({
      rootName: "Base",
      effectiveTint: 25,
      cyclic: false,
      missingParent: false,
    });
    expect(walkTintChainGeneric("T25", 0, (k) => tintMap.get(k)).effectiveTint).toBe(0);
    expect(walkTintChainGeneric("T25", Number.NaN, (k) => tintMap.get(k)).effectiveTint).toBe(0);
    expect(walkTintChainGeneric("T25", 150, (k) => tintMap.get(k)).effectiveTint).toBe(25);

    // 네거티브 케이스: Tint 순환 및 끊어진 부모 참조
    const negativeMap = new Map<string, { kind: string; parentName?: string; tint?: number }>([
      ["CycleA", { kind: "tint", parentName: "CycleB", tint: 50 }],
      ["CycleB", { kind: "tint", parentName: "CycleA", tint: 50 }],
      ["DanglingTint", { kind: "tint", parentName: "MissingBase", tint: 50 }],
    ]);
    expect(walkTintChainGeneric("CycleA", 100, (k) => negativeMap.get(k))).toMatchObject({
      rootSwatch: undefined,
      cyclic: true,
      missingParent: false,
    });
    expect(walkTintChainGeneric("DanglingTint", 100, (k) => negativeMap.get(k))).toMatchObject({
      rootName: "MissingBase",
      rootSwatch: undefined,
      cyclic: false,
      missingParent: true,
    });
  });
});
