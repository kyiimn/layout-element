import { describe, expect, it } from "vitest";
import type { IndexTopicData } from "@/types";
import {
  compareIndexStrings,
  compareIndexTopics,
  resolveIndexSectionHeading,
} from "./index-collator";

describe("index-collator", () => {
  it("groups Korean entries by consonant (ㄱ..ㅎ) in consonant mode (default)", () => {
    expect(resolveIndexSectionHeading("강남")).toBe("ㄱ");
    expect(resolveIndexSectionHeading("고구려", "consonant")).toBe("ㄱ");
    expect(resolveIndexSectionHeading("나비", "consonant")).toBe("ㄴ");
    expect(resolveIndexSectionHeading("Apple", "consonant")).toBe("A");
    expect(resolveIndexSectionHeading("123", "consonant")).toBe("숫자");
    expect(resolveIndexSectionHeading("!@#", "consonant")).toBe("기호");
  });

  it("groups Korean entries by initial consonant + vowel in consonantPlusVowel mode", () => {
    expect(resolveIndexSectionHeading("강남", "consonantPlusVowel")).toBe("가");
    expect(resolveIndexSectionHeading("고구려", "consonantPlusVowel")).toBe("고");
    expect(resolveIndexSectionHeading("가나다", "consonantPlusVowel")).toBe("가");
    expect(resolveIndexSectionHeading("나비", "consonantPlusVowel")).toBe("나");
  });

  it("maintains global section order (기호 < 숫자 < 한글 < A..Z) in both modes", () => {
    const items = ["Apple", "나비", "10", "!특수", "강남", "Banana"];
    const sortedConsonant = [...items].sort((a, b) => compareIndexStrings(a, b, "consonant"));
    const sortedPlusVowel = [...items].sort((a, b) =>
      compareIndexStrings(a, b, "consonantPlusVowel"),
    );

    expect(sortedConsonant).toEqual(["!특수", "10", "강남", "나비", "Apple", "Banana"]);
    expect(sortedPlusVowel).toEqual(["!특수", "10", "강남", "나비", "Apple", "Banana"]);
  });

  it("compares multi-level topics respecting sortBy overrides", () => {
    const t1: IndexTopicData = { id: "1", levels: ["10장"], sortBy: ["십장"] };
    const t2: IndexTopicData = { id: "2", levels: ["가나다"] };
    const t3: IndexTopicData = { id: "3", levels: ["가나다", "부제"] };

    const sorted = [t1, t3, t2].sort((a, b) => compareIndexTopics(a, b, "consonant"));
    expect(sorted.map((t) => t.id)).toEqual(["2", "3", "1"]);
  });
});
