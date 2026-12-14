import { describe, expect, it } from "vitest";
import { DEFAULT_ENDNOTE_OPTIONS, type DocumentData } from "@/types";
import { computeDocumentNoteNumbers } from "./note-numbering";
import { resolveEndnoteIdAtStoryOffset, syncEndnoteStories } from "./endnote-sync";

const makeDoc = (): DocumentData => ({
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  pages: [
    {
      id: "p1",
      pageNumber: 1,
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      children: [
        {
          type: "frame",
          id: "f1",
          position: "absolute",
          left: 10,
          top: 10,
          width: 100,
          height: 50,
          children: {
            type: "text-frame",
            id: "tf1",
            content: ["본문", { content: "1", endnoteId: "en-1" }, " 중간 ", { content: "2", endnoteId: "en-2" }],
          },
        },
      ],
    },
  ],
  endnotes: [
    { id: "en-1", content: "첫 미주" },
    { id: "en-2", content: "두 번째 미주 본문" },
  ],
  endnoteOptions: { ...DEFAULT_ENDNOTE_OPTIONS, title: "" },
});

describe("resolveEndnoteIdAtStoryOffset", () => {
  it("maps a story offset to the owning endnote across the item boundary", () => {
    const doc = syncEndnoteStories(makeDoc());
    const story = (doc.stories ?? []).find((s) => s.role === "endnote");
    expect(story?.id).toBe("story-endnotes");
    if (story === undefined || story.id === undefined) return;

    const numbers = computeDocumentNoteNumbers(doc);
    const sep = doc.endnoteOptions?.separator ?? DEFAULT_ENDNOTE_OPTIONS.separator;
    const prefix1 = `${numbers.endnotes.get("en-1")?.noteText ?? ""}${sep}`;
    const prefix2 = `${numbers.endnotes.get("en-2")?.noteText ?? ""}${sep}`;
    const body1 = "첫 미주";
    const en2Start = prefix1.length + body1.length + 1;

    expect(resolveEndnoteIdAtStoryOffset(doc, story.id, 0)).toBe("en-1");
    expect(resolveEndnoteIdAtStoryOffset(doc, story.id, en2Start - 1)).toBe("en-1");
    expect(resolveEndnoteIdAtStoryOffset(doc, story.id, en2Start)).toBe("en-2");
    expect(resolveEndnoteIdAtStoryOffset(doc, story.id, en2Start + prefix2.length)).toBe("en-2");
  });

  it("returns undefined for a non-endnote story", () => {
    const doc = makeDoc();
    expect(resolveEndnoteIdAtStoryOffset(doc, "s-body", 0)).toBeUndefined();
  });
});
