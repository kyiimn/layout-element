import { describe, expect, it } from "vitest";
import {
  toBijectiveAlpha,
  toKoreanHangul,
  toRoman,
  toSymbolSequence,
} from "./number-formatting";

describe("number-formatting", () => {
  it("formats roman numerals with upper/lower and boundaries", () => {
    expect(toRoman(1, true)).toBe("I");
    expect(toRoman(1, false)).toBe("i");
    expect(toRoman(4, false)).toBe("iv");
    expect(toRoman(1999, true)).toBe("MCMXCIX");
    expect(toRoman(3999, false)).toBe("mmmcmxcix");
    expect(toRoman(0, true)).toBe("0");
    expect(toRoman(4000, true)).toBe("4000");
  });

  it("formats bijective alpha with upper/lower and boundaries", () => {
    expect(toBijectiveAlpha(1, true)).toBe("A");
    expect(toBijectiveAlpha(1, false)).toBe("a");
    expect(toBijectiveAlpha(26, true)).toBe("Z");
    expect(toBijectiveAlpha(27, false)).toBe("aa");
    expect(toBijectiveAlpha(52, true)).toBe("AZ");
  });

  it("formats Korean Hangul syllable sequence with 84-cycle", () => {
    expect(toKoreanHangul(1)).toBe("가");
    expect(toKoreanHangul(14)).toBe("하");
    expect(toKoreanHangul(15)).toBe("거");
    expect(toKoreanHangul(84)).toBe("히");
    expect(toKoreanHangul(85)).toBe("가");
  });

  it("formats symbol sequence with 6-symbol repeat", () => {
    expect(toSymbolSequence(1)).toBe("*");
    expect(toSymbolSequence(6)).toBe("#");
    expect(toSymbolSequence(7)).toBe("**");
    expect(toSymbolSequence(12)).toBe("##");
    expect(toSymbolSequence(13)).toBe("***");
  });
});
