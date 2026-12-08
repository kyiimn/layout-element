import { describe, expect, it } from "vitest";
import { DEFAULT_FOOTNOTE_OPTIONS, type DocumentData } from "@/types";
import { computeDocumentNoteNumbers } from "./note-numbering";

const buildDocWithNotes = (
  restartEvery: "none" | "page" | "spread" | "section",
  numberingStyle: "arabic" | "lowerRoman" | "koreanHangul" | "symbols" = "arabic",
): DocumentData => ({
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  spreadPages: 2,
  pageStart: "right",
  paragraphStyle: {},
  textStyle: {},
  footnoteOptions: {
    ...DEFAULT_FOOTNOTE_OPTIONS,
    numberingStyle,
    restartEvery,
    prefix: "[",
    suffix: "]",
    showPrefixSuffixIn: "reference",
  },
  pages: [
    {
      id: "p1",
      pageNumber: 1,
      sectionName: "S1",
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
          width: 80,
          height: 80,
          children: {
            type: "text-frame",
            id: "tf1",
            content: ["A", { content: "1", footnoteId: "fn-1" }, " B", { content: "2", footnoteId: "fn-2" }],
          },
        },
      ],
    },
    {
      id: "p2",
      pageNumber: 2,
      sectionName: "S1",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      children: [
        {
          type: "frame",
          id: "f2",
          position: "absolute",
          left: 0,
          top: 0,
          width: 80,
          height: 80,
          children: {
            type: "text-frame",
            id: "tf2",
            content: ["C", { content: "3", footnoteId: "fn-3" }],
          },
        },
      ],
    },
    {
      id: "p3",
      pageNumber: 3,
      sectionName: "S2",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      children: [
        {
          type: "frame",
          id: "f3",
          position: "absolute",
          left: 0,
          top: 0,
          width: 80,
          height: 80,
          children: {
            type: "text-frame",
            id: "tf3",
            content: ["D", { content: "4", footnoteId: "fn-4" }],
          },
        },
      ],
    },
  ],
});

describe("note-numbering", () => {
  it("numbers footnotes continuously when restartEvery is none", () => {
    const res = computeDocumentNoteNumbers(buildDocWithNotes("none", "koreanHangul"));
    expect(res.orderedFootnoteIds).toEqual(["fn-1", "fn-2", "fn-3", "fn-4"]);
    expect(res.footnotes.get("fn-1")?.referenceText).toBe("[가]");
    expect(res.footnotes.get("fn-1")?.noteText).toBe("가");
    expect(res.footnotes.get("fn-4")?.referenceText).toBe("[라]");
  });

  it("restarts footnote numbering per page, spread, and section", () => {
    const byPage = computeDocumentNoteNumbers(buildDocWithNotes("page", "arabic"));
    expect(byPage.footnotes.get("fn-2")?.formattedNumber).toBe("2");
    expect(byPage.footnotes.get("fn-3")?.formattedNumber).toBe("1");
    expect(byPage.footnotes.get("fn-4")?.formattedNumber).toBe("1");

    // spreadPages=2, pageStart='right' -> p1 is spread 0, p2 & p3 share spread 1
    const bySpread = computeDocumentNoteNumbers(buildDocWithNotes("spread", "arabic"));
    expect(bySpread.footnotes.get("fn-3")?.formattedNumber).toBe("1");
    expect(bySpread.footnotes.get("fn-4")?.formattedNumber).toBe("2");

    // S1 covers p1 & p2, S2 covers p3
    const bySection = computeDocumentNoteNumbers(buildDocWithNotes("section", "symbols"));
    expect(bySection.footnotes.get("fn-3")?.formattedNumber).toBe("‡");
    expect(bySection.footnotes.get("fn-4")?.formattedNumber).toBe("*");
  });
});
