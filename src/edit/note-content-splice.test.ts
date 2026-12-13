import { describe, expect, it } from "vitest";
import type { ParagraphBlockStyle, TextInlineData } from "@/types";
import { spliceNoteContent } from "./note-content-splice";

describe("spliceNoteContent", () => {
  it("returns null and leaves the input untouched when the text is unchanged", () => {
    const content = ["가", { content: "볼드", textInlineStyle: { fontWeight: 700 } }, "다"];
    const note = { content, paragraphs: [{ styleName: "본문" }] as ParagraphBlockStyle[] };

    // 무변경 — null 반환으로 호출부가 입력 content 배열 원본 참조를 유지한다
    expect(spliceNoteContent(note, "가볼드다")).toBeNull();
    expect(spliceNoteContent({ content: "가나다" }, "가나다")).toBeNull();
    expect(note.content).toBe(content);
  });

  it("preserves untouched styled runs when editing trailing plain text", () => {
    const boldStyle = { fontWeight: 700 };
    const content: (string | TextInlineData)[] = [
      "가",
      "중간",
      { content: "볼드", textInlineStyle: boldStyle },
      "다",
    ];
    const paragraphs = [{ styleName: "본문" }] as ParagraphBlockStyle[];

    const spliced = spliceNoteContent({ content, paragraphs }, "가중간볼드다라");
    expect(spliced).not.toBeNull();
    // 뒤쪽 평문만 편집 — 진한 런은 필드·스타일 객체가 원본 그대로 유지된다 (G1)
    expect(spliced?.content).toEqual([
      "가중간",
      { content: "볼드", textInlineStyle: { fontWeight: 700 } },
      "다라",
    ]);
    const nextInline = (spliced?.content as (string | TextInlineData)[])[1] as TextInlineData;
    expect(nextInline.content).toBe("볼드");
    expect(nextInline.textInlineStyle).toBe(boldStyle);
    // \n 변화 없음 — paragraphs는 원본 참조 유지 (null 아님, 무변경 계약)
    expect(spliced?.paragraphs).toBe(paragraphs);
  });

  it("inherits the boundary run style on insertion at a plain run end (G2)", () => {
    const boldStyle = { fontWeight: 700 };
    const content: (string | TextInlineData)[] = [
      "ab",
      { content: "굵게", textInlineStyle: boldStyle },
      "cd",
    ];

    // 일반 평문("ab") 끝에 삽입 → 삽입 텍스트는 일반(무런) 스타일로 병합되고 기존 런은 불변
    const spliced = spliceNoteContent({ content }, "abXY굵게cd");
    const result = spliced?.content as (string | TextInlineData)[];
    expect(result[0]).toBe("abXY");
    const bold = result[1] as TextInlineData;
    expect(bold.content).toBe("굵게");
    expect(bold.textInlineStyle).toBe(boldStyle);
    expect(result[2]).toBe("cd");
  });

  it("removes an atomic note token whole when the delete range pierces it (G3)", () => {
    const content: (string | TextInlineData)[] = [
      "가",
      { content: "(1)", footnoteId: "fn-1" },
      "다",
    ];
    const hasFootnoteId = (items: (string | TextInlineData)[]): boolean =>
      items.some((item) => typeof item !== "string" && item.footnoteId !== undefined);

    // 토큰 범위 전체 삭제 → 토큰 사라짐
    const whole = spliceNoteContent({ content }, "가다");
    expect(whole?.content).toEqual(["가다"]);
    expect(hasFootnoteId(whole?.content as (string | TextInlineData)[])).toBe(false);

    // 토큰 내부를 관통하는 부분 삭제도 부분 스플라이스 없이 토큰 통째로 제거
    const pierced = spliceNoteContent({ content }, "가()다");
    expect(pierced?.content).toEqual(["가다"]);
    expect(hasFootnoteId(pierced?.content as (string | TextInlineData)[])).toBe(false);
    const piercedText = (pierced?.content as (string | TextInlineData)[]).join("");
    expect(piercedText).toBe("가다");
    expect(piercedText.includes("(1")).toBe(false);
    expect(piercedText.includes("1)")).toBe(false);
  });

  it("splices paragraph blocks on newline insert/delete (G4)", () => {
    const paragraphs = [
      { styleName: "본문" },
      { styleName: "캡션" },
    ] as ParagraphBlockStyle[];

    // \n 삽입 → 분할 전 블록 스타일을 새 블록이 계승
    const inserted = spliceNoteContent(
      { content: "첫 문단\n둘째 문단", paragraphs },
      "첫 문단\n둘째 문단\n셋째",
    );
    expect(inserted?.content).toEqual(["첫 문단\n둘째 문단\n셋째"]);
    expect(inserted?.paragraphs).toHaveLength(3);
    expect(inserted?.paragraphs?.[0]?.styleName).toBe("본문");
    expect(inserted?.paragraphs?.[1]?.styleName).toBe("캡션");
    expect(inserted?.paragraphs?.[2]?.styleName).toBe("캡션");

    // \n 삭제 병합 → 합쳐진 블록은 앞 블록 스타일 유지
    const merged = spliceNoteContent(
      { content: "첫 문단\n둘째 문단", paragraphs },
      "첫 문단둘째 문단",
    );
    expect(merged?.content).toEqual(["첫 문단둘째 문단"]);
    expect(merged?.paragraphs).toHaveLength(1);
    expect(merged?.paragraphs?.[0]?.styleName).toBe("본문");

    // paragraphs가 없던 노트에 \n 추가 → paragraphs 키는 생략 (기존 updateFootnoteContent 계약 유지)
    const withoutParagraphs = spliceNoteContent({ content: "한 문단" }, "한 문단\n둘째");
    expect(withoutParagraphs?.content).toEqual(["한 문단\n둘째"]);
    expect(withoutParagraphs?.paragraphs).toBeUndefined();
  });

  it("applies the next paragraph style name to the first new block on Enter (nextStyleName)", () => {
    const paragraphs = [{ styleName: "제목" }] as ParagraphBlockStyle[];

    const spliced = spliceNoteContent({ content: "가나다", paragraphs }, "가나다\n", { nextStyleName: "본문" });
    expect(spliced?.paragraphs?.map((p) => p.styleName)).toEqual(["제목", "본문"]);

    // 옵션이 없으면 현행 계약 — 이전 블록 스타일 복제
    const cloned = spliceNoteContent({ content: "가나다", paragraphs }, "가나다\n");
    expect(cloned?.paragraphs?.map((p) => p.styleName)).toEqual(["제목", "제목"]);
  });

  it("splits identical-character runs at cursorOffset instead of greedy prefix", () => {
    const content = [{ content: "a", textInlineStyle: { fontWeight: 700 } }, "a"];
    const spliced = spliceNoteContent({ content }, "aaa", { cursorOffset: 0 });
    expect(spliced?.content).toEqual([
      "a",
      { content: "a", textInlineStyle: { fontWeight: 700 } },
      "a",
    ]);
  });
});
