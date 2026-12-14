import { describe, expect, it } from "vitest";
import { INLINE_MARKER_SENTINEL } from "@/constants";
import type { DocumentData } from "@/types";
import { findNoteReferenceLocation } from "./document-walker";

const baseDoc = {
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
} as const;

describe("findNoteReferenceLocation", () => {
  it("finds a footnote token in a story with the story-absolute plain offset", () => {
    const doc: DocumentData = {
      ...baseDoc,
      pages: [],
      stories: [
        {
          id: "s1",
          textFrameIds: ["tf1"],
          content: ["본문 ", { content: INLINE_MARKER_SENTINEL, footnoteId: "fn-1" }, " 뒤"],
        },
      ],
    };

    expect(findNoteReferenceLocation(doc, "fn-1")).toEqual({ storyId: "s1", storyOffset: 3 });
  });

  it("finds an endnote token in a standalone frame", () => {
    const doc: DocumentData = {
      ...baseDoc,
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [
            {
              type: "frame",
              id: "f1",
              position: "absolute",
              left: 0,
              top: 0,
              width: 10,
              height: 10,
              children: {
                type: "text-frame",
                id: "tf1",
                content: ["앞", { content: "1", endnoteId: "en-1" }],
              },
            },
          ],
        },
      ],
    };

    expect(findNoteReferenceLocation(doc, "en-1")).toEqual({ frameId: "tf1", storyOffset: 1 });
  });

  it("returns undefined when the note id is absent", () => {
    const doc: DocumentData = {
      ...baseDoc,
      pages: [],
      stories: [{ id: "s1", textFrameIds: ["tf1"], content: "본문" }],
    };

    expect(findNoteReferenceLocation(doc, "fn-missing")).toBeUndefined();
  });
});
