import { describe, expect, it } from "vitest";
import type { ParagraphBlockStyle, TextInlineData } from "@/types";
import { findTextMatchesInContent, replaceTextInRange } from "./find-replace";
import { getBlockRangesFromPlain, inlineToPlain, plainToInline } from "./run-map";

describe("findTextMatchesInContent (W-1)", () => {
  it("복수 매치 오프셋을 반개구간 [start, end)으로 반환한다", () => {
    expect(findTextMatchesInContent("the cat in the hat", { query: "the" })).toEqual([
      { start: 0, end: 3 },
      { start: 11, end: 14 },
    ]);
  });

  it("비중복 전진 스캔 — 인접한 한글 매치를 겹치지 않게 수집한다", () => {
    expect(findTextMatchesInContent("가나가나", { query: "가나" })).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
  });

  it("기본 대소문자 무시, matchCase 시 원문 대소문자로 매칭한다", () => {
    expect(findTextMatchesInContent("ABC", { query: "aBc" })).toEqual([{ start: 0, end: 3 }]);
    expect(findTextMatchesInContent("ABC", { query: "aBc", matchCase: true })).toEqual([]);
    expect(findTextMatchesInContent("aBc", { query: "aBc", matchCase: true })).toEqual([
      { start: 0, end: 3 },
    ]);
  });

  it("wholeWord: 알파벳 연속은 제외하고 공백 경계는 포함한다", () => {
    expect(findTextMatchesInContent("there", { query: "the", wholeWord: true })).toEqual([]);
    expect(findTextMatchesInContent("the end", { query: "the", wholeWord: true })).toEqual([
      { start: 0, end: 3 },
    ]);
    // 기본 wholeWord OFF — "there" 안의 "the"도 매치
    expect(findTextMatchesInContent("there", { query: "the" })).toEqual([{ start: 0, end: 3 }]);
  });

  it("wholeWord: CJK 인접 매치는 제외한다 (공백 경계는 포함)", () => {
    expect(findTextMatchesInContent("한글the한글", { query: "the", wholeWord: true })).toEqual([]);
    expect(findTextMatchesInContent("한글 the 한글", { query: "the", wholeWord: true })).toEqual([
      { start: 3, end: 6 },
    ]);
  });

  it("변수 런과 교차하는 매치는 제외하고, 경계 접촉 매치는 포함한다", () => {
    const content: (string | TextInlineData)[] = [
      { content: "고정" },
      { content: "12", variable: "pageNumber" },
      { content: "尾部" },
    ];
    // 변수 표시 텍스트("12") 매치 → 변수 런 [2,4) 교차 → 0건
    expect(findTextMatchesInContent(content, { query: "12" })).toEqual([]);
    // 부분 교차("정1" [1,3)) → 0건
    expect(findTextMatchesInContent(content, { query: "정1" })).toEqual([]);
    // 변수 앞 평문("고정" [0,2)) → 경계 접촉(end === 2) → 포함
    expect(findTextMatchesInContent(content, { query: "고정" })).toEqual([{ start: 0, end: 2 }]);
    // 변수 뒤 평문("尾部" [4,6)) → 경계 접촉(start === 4) → 포함
    expect(findTextMatchesInContent(content, { query: "尾部" })).toEqual([{ start: 4, end: 6 }]);
  });

  it("빈 질의는 빈 배열을 반환한다", () => {
    expect(findTextMatchesInContent("anything", { query: "" })).toEqual([]);
  });

  it("질의가 content보다 길면 빈 배열을 반환한다", () => {
    expect(findTextMatchesInContent("ab", { query: "abc" })).toEqual([]);
  });
});

describe("replaceTextInRange (W-2)", () => {
  it("스타일 런 내 치환 — 새 텍스트가 동일 스타일 런에 흡수된다", () => {
    const content: (string | TextInlineData)[] = [
      { content: "가나다", textInlineStyle: { fontSize: 8 } },
      "라",
    ];
    const before = inlineToPlain(content);
    const result = replaceTextInRange(content, undefined, before.text, 1, 2, "바꿈");
    const after = inlineToPlain(result.content);
    expect(after.text).toBe("가바꿈다라");
    const reprojected = plainToInline(after.text, after.runMap);
    expect(reprojected).toEqual([
      { content: "가바꿈다", textInlineStyle: { fontSize: 8 } },
      "라",
    ]);
  });

  it("인접 동일 스타일 런이 치환 후 병합된다", () => {
    const content: (string | TextInlineData)[] = [
      { content: "가", textInlineStyle: { fontSize: 8 } },
      "나",
      { content: "다", textInlineStyle: { fontSize: 8 } },
    ];
    const before = inlineToPlain(content);
    const result = replaceTextInRange(content, undefined, before.text, 1, 2, "X");
    const after = inlineToPlain(result.content);
    expect(after.text).toBe("가X다");
    expect(after.runMap).toEqual([{ start: 0, end: 3, style: { fontSize: 8 } }]);
  });

  it("경계 런의 characterStyleName이 치환 후 보존된다", () => {
    const content: (string | TextInlineData)[] = [
      { content: "가", characterStyleName: "Strong" },
      "나",
    ];
    const before = inlineToPlain(content);
    const result = replaceTextInRange(content, undefined, before.text, 1, 2, "다");
    const after = inlineToPlain(result.content);
    expect(after.text).toBe("가다");
    expect(after.runMap).toEqual([
      { start: 0, end: 2, style: undefined, characterStyleName: "Strong" },
    ]);
  });

  it("변수 런 뒤 텍스트 치환 — 변수 런 플래그·내용이 그대로 보존된다", () => {
    const content: (string | TextInlineData)[] = [
      { content: "12", variable: "pageNumber" },
      " 가나다",
    ];
    const before = inlineToPlain(content);
    const result = replaceTextInRange(content, undefined, before.text, 3, 6, "바꿈");
    expect(result.content).toEqual([
      { content: "12", variable: "pageNumber" },
      " 바꿈",
    ]);
  });

  it("매치에 \\n 포함 — 블록 병합(startBlock 스타일 유지)", () => {
    const content = "가나\n다라";
    const paragraphs: ParagraphBlockStyle[] = [{ styleName: "A" }, { styleName: "B" }];
    const result = replaceTextInRange(content, paragraphs, "가나\n다라", 1, 4, "X");
    const afterText = inlineToPlain(result.content).text;
    expect(afterText).toBe("가X라");
    expect(getBlockRangesFromPlain(afterText)).toHaveLength(1);
    expect(result.paragraphs).toEqual([{ styleName: "A" }]);
  });

  it("치환어에 \\n 포함 — 블록 분할(스타일 복제·startAt 리셋)", () => {
    const content = "가나다";
    const paragraphs: ParagraphBlockStyle[] = [
      { styleName: "A", paragraphStyle: { listStyle: { type: "decimal", startAt: 5 } } },
    ];
    const result = replaceTextInRange(content, paragraphs, "가나다", 1, 3, "X\nY");
    const afterText = inlineToPlain(result.content).text;
    expect(afterText).toBe("가X\nY");
    expect(getBlockRangesFromPlain(afterText)).toHaveLength(2);
    expect(result.paragraphs).toHaveLength(2);
    expect(result.paragraphs?.[0]?.styleName).toBe("A");
    expect(result.paragraphs?.[0]?.paragraphStyle?.listStyle?.startAt).toBe(5);
    expect(result.paragraphs?.[1]?.styleName).toBe("A");
    expect(result.paragraphs?.[1]?.paragraphStyle?.listStyle?.startAt).toBeUndefined();
  });

  it("길이 변동 치환(4→2) 후 주변 런 오프셋 무결", () => {
    const content: (string | TextInlineData)[] = [
      { content: "앞", textInlineStyle: { fontSize: 10 } },
      { content: "가나다라", textInlineStyle: { fontSize: 8 } },
      { content: "뒤", textInlineStyle: { fontSize: 12 } },
    ];
    const before = inlineToPlain(content);
    const result = replaceTextInRange(content, undefined, before.text, 1, 5, "xy");
    const after = inlineToPlain(result.content);
    expect(after.text).toBe("앞xy뒤");
    expect(after.runMap).toEqual([
      { start: 0, end: 3, style: { fontSize: 10 } },
      { start: 3, end: 4, style: { fontSize: 12 } },
    ]);
  });
});
