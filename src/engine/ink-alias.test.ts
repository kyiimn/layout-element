import { describe, expect, it } from "vitest";
import { breakInkAliasCycles, INVALID_ALIAS_TARGETS } from "./ink-alias";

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
