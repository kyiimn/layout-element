import { describe, expect, it } from "vitest";
import { INLINE_MARKER_SENTINEL } from "@/constants";
import type { DocumentData } from "@/types";
import { findIndexOccurrences } from "./index-find-occurrences";

const doc: DocumentData = {
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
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
          left: 10,
          top: 10,
          width: 80,
          height: 80,
          children: {
            type: "text-frame",
            id: "tf1",
            content: [
              "cat and catdog. ",
              { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["existing"] },
              "Cat",
            ],
          },
        },
      ],
    },
  ],
};

describe("index-find-occurrences", () => {
  it("finds whole-word, case-sensitive occurrences and skips zero-width sentinels", () => {
    const matches = findIndexOccurrences(doc, "cat", { wholeWord: true, caseSensitive: true });
    expect(matches).toEqual([{ frameId: "tf1", offset: 0 }]);
  });

  it("is case-insensitive when requested", () => {
    const matches = findIndexOccurrences(doc, "cat", { wholeWord: true, caseSensitive: false });
    expect(matches).toEqual([
      { frameId: "tf1", offset: 0 },
      { frameId: "tf1", offset: 17 },
    ]);
  });

  it("does not return overlapping matches and treats underscore as word char", () => {
    const overlapDoc: DocumentData = {
      ...doc,
      pages: [
        {
          ...doc.pages![0]!,
          children: [
            {
              type: "frame",
              id: "f1",
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 80,
              children: {
                type: "text-frame",
                id: "tf1",
                content: ["aaaa cat_1 cat"],
              },
            },
          ],
        },
      ],
    };
    expect(findIndexOccurrences(overlapDoc, "aa", { wholeWord: false })).toEqual([
      { frameId: "tf1", offset: 0 },
      { frameId: "tf1", offset: 2 },
    ]);
    expect(findIndexOccurrences(overlapDoc, "cat", { wholeWord: true })).toEqual([
      { frameId: "tf1", offset: 11 },
    ]);
  });
});
