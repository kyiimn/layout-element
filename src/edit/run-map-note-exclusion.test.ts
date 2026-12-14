import { describe, expect, it } from "vitest";
import type { TextInlineData } from "@/types";
import { deleteTextExcludingNoteTokens, excludeNoteTokenText, inlineToPlain } from "./run-map";

const content: (string | TextInlineData)[] = [
  "본문",
  { content: "1", footnoteId: "fn-1" },
  "중간",
  { content: "2", endnoteId: "en-1" },
  "끝",
];

describe("excludeNoteTokenText / deleteTextExcludingNoteTokens", () => {
  const { text: plainText, runMap } = inlineToPlain(content);

  it("excludes footnote/endnote tokens from the copied text", () => {
    expect(excludeNoteTokenText(plainText, runMap, 0, plainText.length)).toBe("본문중간끝");
    expect(excludeNoteTokenText(plainText, runMap, 1, 6)).toBe("문중간");
  });

  it("deletes non-note text while preserving footnote/endnote tokens", () => {
    const result = deleteTextExcludingNoteTokens(content, runMap, 0, plainText.length);
    const { text: resultText } = inlineToPlain(result);
    expect(resultText).toBe("12");

    const items = result as (string | TextInlineData)[];
    expect(items).toHaveLength(2);
    expect((items[0] as TextInlineData).footnoteId).toBe("fn-1");
    expect((items[1] as TextInlineData).endnoteId).toBe("en-1");
  });

  it("deletes the full range when no note tokens overlap", () => {
    const result = deleteTextExcludingNoteTokens(content, runMap, 3, 5);
    const { text: resultText } = inlineToPlain(result);
    expect(resultText).toBe("본문12끝");
  });
});
