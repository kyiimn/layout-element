import { describe, expect, it } from "vitest";
import {
  mergeInkManagerConfigs,
  pruneOrphanInkManagerEntries,
  resolveInkAliasTarget,
  sanitizeInkManagerConfig,
} from "../ink-manager-engine";
import { normalizeSpotPlateKey } from "../plate-identity";

describe("ink-manager-engine", () => {
  it("breaks direct A -> B -> A cycles and detects cycle in resolveInkAliasTarget", () => {
    const frozen = Object.freeze({
      inks: Object.freeze({
        SpotA: Object.freeze({ aliasTo: "SpotB" }),
        SpotB: Object.freeze({ aliasTo: "SpotA" }),
      }),
    });

    const resolved = resolveInkAliasTarget(frozen.inks, "SpotA");
    expect(resolved.cyclic).toBe(true);
    expect(resolved.target).toBeUndefined();

    const sanitized = sanitizeInkManagerConfig(frozen);
    expect(sanitized?.inks?.SpotA?.aliasTo).toBe("SpotB");
    expect(sanitized?.inks?.SpotB?.aliasTo).toBeUndefined();
    // frozen input stays untouched
    expect(frozen.inks.SpotB.aliasTo).toBe("SpotA");
  });

  it("follows 2-hop A -> B -> C bridge and truncates deeper chains", () => {
    const inks = {
      SpotA: { aliasTo: "SpotB" },
      SpotB: { aliasTo: "SpotC" },
      SpotC: { aliasTo: "SpotD" },
      SpotD: { convertToProcess: true },
    };

    const twoHop = resolveInkAliasTarget(inks, "SpotA", 2);
    expect(twoHop.cyclic).toBe(false);
    expect(twoHop.truncated).toBe(true);
    expect(twoHop.hops).toBe(2);
    expect(twoHop.target).toBe("SpotC");

    const threeHop = resolveInkAliasTarget(inks, "SpotA", 3);
    expect(threeHop.cyclic).toBe(false);
    expect(threeHop.truncated).toBe(false);
    expect(threeHop.hops).toBe(3);
    expect(threeHop.target).toBe("SpotD");
  });

  it("resolves NFC/NFD alias collisions deterministically favoring NFC", () => {
    const nfc = "가".normalize("NFC");
    const nfd = "가".normalize("NFD");
    const sanitized = sanitizeInkManagerConfig({
      inks: {
        [nfd]: { convertToProcess: false },
        [nfc]: { convertToProcess: true },
      },
    });
    expect(Object.keys(sanitized?.inks ?? {})).toEqual([nfc]);
    expect(sanitized?.inks?.[nfc]?.convertToProcess).toBe(true);
  });

  it("prunes orphan inkManager entries and merges configs deterministically", () => {
    const valid = new Set([normalizeSpotPlateKey("SpotKeep"), normalizeSpotPlateKey("SpotTarget")]);
    const pruned = pruneOrphanInkManagerEntries(
      {
        allSpotsToProcess: false,
        inks: {
          SpotGone: { convertToProcess: true },
          SpotKeep: { aliasTo: "SpotGone", convertToProcess: false },
          SpotTarget: { convertToProcess: true },
        },
      },
      valid,
    );
    expect(pruned?.inks?.SpotGone).toBeUndefined();
    expect(pruned?.inks?.SpotKeep?.aliasTo).toBeUndefined();
    expect(pruned?.inks?.SpotKeep?.convertToProcess).toBe(false);

    const merged = mergeInkManagerConfigs(
      { overprintBlack100: true, inks: { SpotA: { convertToProcess: false } } },
      { overprintBlack100: false, inks: { SpotA: { inkType: "opaque" } } },
    );
    expect(merged?.overprintBlack100).toBe(false);
    expect(merged?.inks?.SpotA).toEqual({ convertToProcess: false, inkType: "opaque" });
  });
});
