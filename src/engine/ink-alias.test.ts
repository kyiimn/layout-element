import { describe, expect, it } from "vitest";
import { breakInkAliasCycles, INVALID_ALIAS_TARGETS, remapInkOverridesMap } from "./ink-alias";

describe("INVALID_ALIAS_TARGETS", () => {
  it("contains all system swatches and PDF reserved spot names", () => {
    expect([...INVALID_ALIAS_TARGETS].sort()).toEqual(
      ["[Black]", "[None]", "[Paper]", "[Registration]", "All", "None"].sort(),
    );
  });
});

describe("P65-M-C: breakInkAliasCycles frozen input safety", () => {
  it("breaks mutable cycles in place", () => {
    const entryA = { aliasTo: "SpotB", solidity: 0.4 };
    const entryB = { aliasTo: "SpotA", solidity: 0.8 };
    const inks: Record<string, { aliasTo?: string; solidity?: number }> = { SpotA: entryA, SpotB: entryB };
    breakInkAliasCycles(inks);
    expect(inks.SpotB?.aliasTo).toBeUndefined();
    expect(inks.SpotB).toBe(entryB);
  });

  it("replaces frozen entries without throwing when container is mutable", () => {
    const inks: Record<string, { aliasTo?: string; solidity?: number }> = {
      SpotA: Object.freeze({ aliasTo: "SpotB", solidity: 0.4 }),
      SpotB: Object.freeze({ aliasTo: "SpotA", solidity: 0.8 }),
    };
    expect(() => breakInkAliasCycles(inks)).not.toThrow();
    expect(inks.SpotB?.aliasTo).toBeUndefined();
    expect(inks.SpotB?.solidity).toBe(0.8);
  });

  it("does not throw on deeply frozen container and entries", () => {
    const inks = Object.freeze({
      SpotA: Object.freeze({ aliasTo: "SpotA", solidity: 0.5 }),
    });
    expect(() => breakInkAliasCycles(inks as unknown as Record<string, { aliasTo?: string }>)).not.toThrow();
  });

  it("does not throw on frozen NFC/NFD shadowed self-alias entry", () => {
    const nfc = "Caf\u00e9";
    const nfd = nfc.normalize("NFD");
    const inks: Record<string, { aliasTo?: string }> = {
      [nfc]: { solidity: 0.5 } as { aliasTo?: string },
      [nfd]: Object.freeze({ aliasTo: nfc }),
    };
    expect(() => breakInkAliasCycles(inks)).not.toThrow();
    expect(inks[nfd]?.aliasTo).toBeUndefined();
  });
});

describe("P66-M-C (T1-02): remapInkOverridesMap blocks default variants without caller options", () => {
  it("drops forbidden default keys and strips default/padded aliasTo targets", () => {
    const res = remapInkOverridesMap(
      {
        default: { solidity: 0.5 },
        " default ": { solidity: 0.4 },
        "\tdefault\n": { solidity: 0.3 },
        SpotA: { aliasTo: " default ", solidity: 0.7 },
        SpotB: { aliasTo: "default", solidity: 0.8 },
      },
      (k) => k,
      { isEntryValid: (_k, e) => Object.keys(e).length > 0 },
    );
    expect(Object.prototype.hasOwnProperty.call(res, "default")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(res, " default ")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(res, "\tdefault\n")).toBe(false);
    expect(res.SpotA).toEqual({ solidity: 0.7 });
    expect(res.SpotB).toEqual({ solidity: 0.8 });
  });
});

describe("P69-M-G (WU-P69-08): breakInkAliasCycles determinism and throwing aliasTo safety", () => {
  it("picks UTF-16 winning key deterministically in Pass 1 and tolerates throwing aliasTo in Pass 2", () => {
    const a = { spot: { aliasTo: "spot" }, SPOT: { aliasTo: "Other" } };
    const b = { SPOT: { aliasTo: "Other" }, spot: { aliasTo: "spot" } };
    breakInkAliasCycles(a);
    breakInkAliasCycles(b);
    expect(a.SPOT.aliasTo).toBe("Other");
    expect(b.SPOT.aliasTo).toBe("Other");
    expect(a.spot.aliasTo).toBeUndefined();
    expect(b.spot.aliasTo).toBeUndefined();

    const nfc = "Caf\u00e9";
    const nfd = nfc.normalize("NFD");
    const throwingEntry: Record<string, unknown> = { solidity: 0.5 };
    Object.defineProperty(throwingEntry, "aliasTo", {
      enumerable: true,
      get() {
        throw new Error("boom:aliasTo");
      },
    });
    const inks = { [nfc]: { solidity: 0.8 }, [nfd]: throwingEntry };
    expect(() => breakInkAliasCycles(inks as unknown as Record<string, { aliasTo?: string }>)).not.toThrow();
  });
});
