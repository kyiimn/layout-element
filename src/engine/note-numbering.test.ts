import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENDNOTE_OPTIONS,
  DEFAULT_FOOTNOTE_OPTIONS,
  type DocumentData,
  type FootnoteRestartEvery,
  type FrameData,
  type TextInlineData,
} from "@/types";
import { NOTE_REFERENCE_SIZE_RATIO, NOTE_REFERENCE_BASELINE_RATIO } from "@/constants";
import { computeDocumentNoteNumbers, substituteNoteReferences } from "./note-numbering";
import { resolveStoryCharOffsetLocation } from "./document-walker";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { DocumentEngine } from "./document-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { PageEngine } from "./page-engine";
import { TextFrameEngine } from "./text-frame-engine";

type NoteTokenRun = { content: string; footnoteId: string };

const frameWithTokens = (id: string, content: (string | NoteTokenRun)[], top = 0): FrameData => ({
  type: "frame" as const,
  id,
  position: "absolute" as const,
  left: 0,
  top,
  width: 80,
  height: 12,
  children: { type: "text-frame" as const, id: `tf-${id}`, content },
});

const buildStandaloneDoc = (restartEvery: FootnoteRestartEvery): DocumentData => ({
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  spreadPages: 2,
  paragraphStyle: {},
  textStyle: {},
  footnoteOptions: {
    ...DEFAULT_FOOTNOTE_OPTIONS,
    numberingStyle: "arabic",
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
        frameWithTokens("f1", ["A ", { content: "1", footnoteId: "fn-1" }, " B", { content: "2", footnoteId: "fn-2" }]),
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
      children: [frameWithTokens("f2", ["C", { content: "3", footnoteId: "fn-3" }])],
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
      children: [frameWithTokens("f3", ["D", { content: "4", footnoteId: "fn-4" }])],
    },
  ],
});

const createAndLayoutDocEngine = (doc: DocumentData): DocumentEngine => {
  const fl = FontLoaderEngineImpl.create();
  const cr = ColorRegistryEngineImpl.create();
  const engine = DocumentEngine.create(doc, fl, cr);
  const pageEngines = (doc.pages ?? []).map((p) => {
    const pe = PageEngine.create(p, fl, cr);
    pe.layout(p.children);
    return pe;
  });
  engine.adoptPageEngines(pageEngines);
  engine.layout();
  return engine;
};

const buildThreadedDoc = (restartEvery: FootnoteRestartEvery, numberingStyle: "arabic" | "symbols" = "arabic"): DocumentData => {
  const token = (id: string): NoteTokenRun => ({ content: "x", footnoteId: id });
  const page = (
    id: string,
    pageNumber: number,
    sectionName: string,
    frameId: string,
  ): NonNullable<DocumentData["pages"]>[number] => ({
    id,
    pageNumber,
    sectionName,
    width: 100,
    height: 100,
    columns: 1,
    gap: 0,
    paragraphStyle: {},
    textStyle: {},
    children: [frameWithTokens(frameId, [])],
  });
  return {
    width: 100,
    height: 100,
    columns: 1,
    gap: 0,
    spreadPages: 2,
    paragraphStyle: {},
    textStyle: {},
    footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, numberingStyle, restartEvery },
    footnotes: [
      { id: "fn-1", content: "fn-1 body" },
      { id: "fn-2", content: "fn-2 body" },
      { id: "fn-3", content: "fn-3 body" },
    ],
    pages: [page("p1", 1, "S1", "fA"), page("p2", 2, "S1", "fB"), page("p3", 3, "S2", "fC")],
    stories: [
      {
        id: "s1",
        textFrameIds: ["tf-fA", "tf-fB", "tf-fC"],
        content: ["A ", token("fn-1"), "\nB ", token("fn-2"), "\nC ", token("fn-3"), "\n"],
      },
    ],
  } satisfies DocumentData;
};

describe("note-numbering", () => {
  it("restarts footnote numbering in each story (InDesign default) even with restartEvery none", () => {
    const res = computeDocumentNoteNumbers(buildStandaloneDoc("none"));
    expect(res.orderedFootnoteIds).toEqual(["fn-1", "fn-2", "fn-3", "fn-4"]);
    expect(res.footnotes.get("fn-1")?.referenceText).toBe("[1]");
    expect(res.footnotes.get("fn-1")?.noteText).toBe("1");
    expect(res.footnotes.get("fn-3")?.referenceText).toBe("[1]");
    expect(res.footnotes.get("fn-4")?.referenceText).toBe("[1]");
  });

  it("numbers footnotes continuously within one threaded story", () => {
    const doc = buildThreadedDoc("none");
    const engine = createAndLayoutDocEngine(doc);
    const res = computeDocumentNoteNumbers(doc, engine);
    expect(res.footnotes.get("fn-1")?.formattedNumber).toBe("1");
    expect(res.footnotes.get("fn-2")?.formattedNumber).toBe("2");
    expect(res.footnotes.get("fn-3")?.formattedNumber).toBe("3");
    expect(res.footnotes.get("fn-1")?.pageIndex).toBe(0);
    expect(res.footnotes.get("fn-2")?.pageIndex).toBe(0);
    expect(res.footnotes.get("fn-3")?.pageIndex).toBe(1);
  });

  it("restarts footnote numbering per page, spread, and section inside one story", () => {
    const byPage = computeDocumentNoteNumbers(buildThreadedDoc("page"), createAndLayoutDocEngine(buildThreadedDoc("page")));
    expect(byPage.footnotes.get("fn-1")?.formattedNumber).toBe("1");
    expect(byPage.footnotes.get("fn-2")?.formattedNumber).toBe("2");
    expect(byPage.footnotes.get("fn-3")?.formattedNumber).toBe("1");

    const bySpread = computeDocumentNoteNumbers(buildThreadedDoc("spread"), createAndLayoutDocEngine(buildThreadedDoc("spread")));
    expect(bySpread.footnotes.get("fn-1")?.formattedNumber).toBe("1");
    expect(bySpread.footnotes.get("fn-2")?.formattedNumber).toBe("2");
    expect(bySpread.footnotes.get("fn-3")?.formattedNumber).toBe("1");

    const bySection = computeDocumentNoteNumbers(buildThreadedDoc("section", "symbols"), createAndLayoutDocEngine(buildThreadedDoc("section", "symbols")));
    expect(bySection.footnotes.get("fn-1")?.formattedNumber).toBe("*");
    expect(bySection.footnotes.get("fn-2")?.formattedNumber).toBe("†");
    expect(bySection.footnotes.get("fn-3")?.formattedNumber).toBe("‡");
  });

  it("substitutes note reference display text into inline content and stays no-op when current", () => {
    const doc = buildThreadedDoc("none");
    const numbers = computeDocumentNoteNumbers(doc);
    const content: (string | TextInlineData)[] = ["A ", { content: "1", footnoteId: "fn-1" }];
    expect(substituteNoteReferences(content, numbers)).toEqual([
      "A ",
      { content: "1", footnoteId: "fn-1" },
    ]);
    const stale: (string | TextInlineData)[] = ["A ", { content: "9", footnoteId: "fn-1" }];
    const substituted = substituteNoteReferences(stale, numbers);
    expect(substituted === stale).toBe(false);
    expect(substituted[1]).toEqual({ content: "1", footnoteId: "fn-1" });
  });

  it("multi-story interleaved reading order is pinned (pass-1 무변경 보증)", () => {
    const token = (id: string): NoteTokenRun => ({ content: "x", footnoteId: id });
    const doc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, restartEvery: "none" },
      footnotes: [
        { id: "fn-A1", content: "A1" },
        { id: "fn-B1", content: "B1" },
        { id: "fn-B2", content: "B2" },
      ],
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
            frameWithTokens("fA", []),
            frameWithTokens("fB", []),
          ],
        },
      ],
      stories: [
        { id: "s2", textFrameIds: ["tf-fB"], content: ["B ", token("fn-B1"), " and ", token("fn-B2")] },
        { id: "s1", textFrameIds: ["tf-fA"], content: ["A ", token("fn-A1")] },
      ],
    } satisfies DocumentData;
    const engine = createAndLayoutDocEngine(doc);
    const res = computeDocumentNoteNumbers(doc, engine);
    expect(res.footnotes.get("fn-A1")?.formattedNumber).toBe("1");
    expect(res.footnotes.get("fn-B1")?.formattedNumber).toBe("1");
    expect(res.footnotes.get("fn-B2")?.formattedNumber).toBe("2");
    expect(res.orderedFootnoteIds).toEqual(["fn-A1", "fn-B1", "fn-B2"]);
  });

  it("does not reset a story's footnote numbering when another story interleaves across pages", () => {
    // 면을 걸쳐 인터리브된 스토리(A: p1→p3, B: p2)에서 A의 번호가 1,2로 이어져야 하는 회귀 고정.
    const token = (id: string): NoteTokenRun => ({ content: "x", footnoteId: id });
    const page = (
      id: string,
      pageNumber: number,
      frameIds: string[],
    ): NonNullable<DocumentData["pages"]>[number] => ({
      id,
      pageNumber,
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      children: frameIds.map((fid) => frameWithTokens(fid, [])),
    });
    const doc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      spreadPages: 2,
      paragraphStyle: {},
      textStyle: {},
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, restartEvery: "none" },
      footnotes: [
        { id: "fn-A1", content: "A1" },
        { id: "fn-A2", content: "A2" },
        { id: "fn-B1", content: "B1" },
      ],
      pages: [page("p1", 1, ["fA1"]), page("p2", 2, ["fB1"]), page("p3", 3, ["fA2"])],
      stories: [
        {
          id: "sA",
          textFrameIds: ["tf-fA1", "tf-fA2"],
          content: ["A ", token("fn-A1"), "\nB", "\nC ", token("fn-A2"), "\n"],
        },
        { id: "sB", textFrameIds: ["tf-fB1"], content: ["B ", token("fn-B1"), "\n"] },
      ],
    };
    const engine = createAndLayoutDocEngine(doc);
    const res = computeDocumentNoteNumbers(doc, engine);

    expect(res.footnotes.get("fn-A1")?.pageIndex).toBe(0);
    expect(res.footnotes.get("fn-B1")?.pageIndex).toBe(1);
    expect(res.footnotes.get("fn-A2")?.pageIndex).toBe(2);

    expect(res.footnotes.get("fn-A1")?.formattedNumber).toBe("1");
    expect(res.footnotes.get("fn-A2")?.formattedNumber).toBe("2");
    expect(res.footnotes.get("fn-B1")?.formattedNumber).toBe("1");
  });

  it("does not reset a story's endnote numbering when another story interleaves across pages (restartEvery story)", () => {
    const token = (id: string): { content: string; endnoteId: string } => ({ content: "x", endnoteId: id });
    const page = (
      id: string,
      pageNumber: number,
      frameIds: string[],
    ): NonNullable<DocumentData["pages"]>[number] => ({
      id,
      pageNumber,
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      children: frameIds.map((fid) => frameWithTokens(fid, [])),
    });
    const doc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      spreadPages: 2,
      paragraphStyle: {},
      textStyle: {},
      endnoteOptions: { ...DEFAULT_ENDNOTE_OPTIONS, numberingStyle: "arabic", restartEvery: "story" },
      endnotes: [
        { id: "en-A1", content: "A1" },
        { id: "en-A2", content: "A2" },
        { id: "en-B1", content: "B1" },
      ],
      pages: [page("p1", 1, ["fA1"]), page("p2", 2, ["fB1"]), page("p3", 3, ["fA2"])],
      stories: [
        {
          id: "sA",
          textFrameIds: ["tf-fA1", "tf-fA2"],
          content: ["A ", token("en-A1"), "\nB", "\nC ", token("en-A2"), "\n"],
        },
        { id: "sB", textFrameIds: ["tf-fB1"], content: ["B ", token("en-B1"), "\n"] },
      ],
    };
    const engine = createAndLayoutDocEngine(doc);
    const res = computeDocumentNoteNumbers(doc, engine);

    expect(res.endnotes.get("en-A1")?.formattedNumber).toBe("1");
    expect(res.endnotes.get("en-A2")?.formattedNumber).toBe("2");
    expect(res.endnotes.get("en-B1")?.formattedNumber).toBe("1");
  });

  it("preserves same-page reading order when an interleaved story sits above a threaded continuation frame", () => {
    // p1: sA 헤드(fA1)
    // p2: sB(fB1, top: 0)가 sA 테일(fA2, top: 50)보다 위 — 읽기 순서는 A1(p1) → B1(p2 상단) → A2(p2 하단).
    const fnToken = (id: string): TextInlineData => ({ content: "x", footnoteId: id });
    const enToken = (id: string): TextInlineData => ({ content: "y", endnoteId: id });
    const page = (
      id: string,
      pageNumber: number,
      children: FrameData[],
    ): NonNullable<DocumentData["pages"]>[number] => ({
      id,
      pageNumber,
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      children,
    });
    const doc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      spreadPages: 2,
      paragraphStyle: {},
      textStyle: {},
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, restartEvery: "none" },
      endnoteOptions: { ...DEFAULT_ENDNOTE_OPTIONS, numberingStyle: "arabic", restartEvery: "continuous" },
      footnotes: [
        { id: "fn-A1", content: "A1" },
        { id: "fn-A2", content: "A2" },
        { id: "fn-B1", content: "B1" },
      ],
      endnotes: [
        { id: "en-A1", content: "A1" },
        { id: "en-A2", content: "A2" },
        { id: "en-B1", content: "B1" },
      ],
      pages: [
        page("p1", 1, [frameWithTokens("fA1", [], 0)]),
        page("p2", 2, [frameWithTokens("fA2", [], 50), frameWithTokens("fB1", [], 0)]),
      ],
      stories: [
        {
          id: "sA",
          textFrameIds: ["tf-fA1", "tf-fA2"],
          content: ["A ", fnToken("fn-A1"), " ", enToken("en-A1"), "\nB\nC ", fnToken("fn-A2"), " ", enToken("en-A2"), "\n"],
        },
        {
          id: "sB",
          textFrameIds: ["tf-fB1"],
          content: ["B ", fnToken("fn-B1"), " ", enToken("en-B1"), "\n"],
        },
      ],
    };
    const engine = createAndLayoutDocEngine(doc);
    const res = computeDocumentNoteNumbers(doc, engine);

    expect(res.orderedFootnoteIds).toEqual(["fn-A1", "fn-B1", "fn-A2"]);
    expect(res.orderedEndnoteIds).toEqual(["en-A1", "en-B1", "en-A2"]);
    expect(res.endnotes.get("en-A1")?.formattedNumber).toBe("1");
    expect(res.endnotes.get("en-B1")?.formattedNumber).toBe("2");
    expect(res.endnotes.get("en-A2")?.formattedNumber).toBe("3");
  });

  it("handles story interleaving under restartEvery page, spread, and section with startAt > 1", () => {
    const token = (id: string): NoteTokenRun => ({ content: "x", footnoteId: id });
    const makeDoc = (restartEvery: FootnoteRestartEvery): DocumentData => ({
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      spreadPages: 2,
      paragraphStyle: {},
      textStyle: {},
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, restartEvery, startAt: 5.9 },
      footnotes: [
        { id: "fn-A1", content: "A1" },
        { id: "fn-A2", content: "A2" },
        { id: "fn-B1", content: "B1" },
        { id: "fn-A3", content: "A3" },
      ],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          sectionName: "Sec1",
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [frameWithTokens("fA1", [])],
        },
        {
          id: "p2",
          pageNumber: 2,
          sectionName: "Sec1",
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [frameWithTokens("fB1", [])],
        },
        {
          id: "p3",
          pageNumber: 3,
          sectionName: "Sec1",
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [frameWithTokens("fA2", [])],
        },
        {
          id: "p4",
          pageNumber: 4,
          sectionName: "Sec2",
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [frameWithTokens("fA3", [])],
        },
      ],
      stories: [
        {
          id: "sA",
          textFrameIds: ["tf-fA1", "tf-fA2", "tf-fA3"],
          content: ["A1 ", token("fn-A1"), "\nB\nC ", token("fn-A2"), "\nD\nE ", token("fn-A3"), "\n"],
        },
        { id: "sB", textFrameIds: ["tf-fB1"], content: ["B ", token("fn-B1"), "\n"] },
      ],
    });

    // page: p1(5), p2-B(5), p3(5), p4(5)
    const byPage = computeDocumentNoteNumbers(makeDoc("page"), createAndLayoutDocEngine(makeDoc("page")));
    expect(byPage.footnotes.get("fn-A1")?.index).toBe(5);
    expect(byPage.footnotes.get("fn-B1")?.index).toBe(5);
    expect(byPage.footnotes.get("fn-A2")?.index).toBe(5);
    expect(byPage.footnotes.get("fn-A3")?.index).toBe(5);

    // spread (홀짝 슬롯: p1 solo row, p2+p3 row, p4+p5 row): A1(5), B1(5), A2(5), A3(5)
    const bySpread = computeDocumentNoteNumbers(makeDoc("spread"), createAndLayoutDocEngine(makeDoc("spread")));
    expect(bySpread.footnotes.get("fn-A1")?.index).toBe(5);
    expect(bySpread.footnotes.get("fn-B1")?.index).toBe(5);
    expect(bySpread.footnotes.get("fn-A2")?.index).toBe(5);
    expect(bySpread.footnotes.get("fn-A3")?.index).toBe(5);

    // section: p1..p3 same Sec1 => A1(5), B1(5), A2(6); p4 Sec2 => A3(5)
    const bySection = computeDocumentNoteNumbers(makeDoc("section"), createAndLayoutDocEngine(makeDoc("section")));
    expect(bySection.footnotes.get("fn-A1")?.index).toBe(5);
    expect(bySection.footnotes.get("fn-B1")?.index).toBe(5);
    expect(bySection.footnotes.get("fn-A2")?.index).toBe(6);
    expect(bySection.footnotes.get("fn-A3")?.index).toBe(5);
  });

  it("numbers endnotes continuously across interleaved stories when restartEvery is continuous", () => {
    const token = (id: string): { content: string; endnoteId: string } => ({ content: "x", endnoteId: id });
    const page = (
      id: string,
      pageNumber: number,
      frameIds: string[],
    ): NonNullable<DocumentData["pages"]>[number] => ({
      id,
      pageNumber,
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      children: frameIds.map((fid) => frameWithTokens(fid, [])),
    });
    const doc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      spreadPages: 2,
      paragraphStyle: {},
      textStyle: {},
      endnoteOptions: { ...DEFAULT_ENDNOTE_OPTIONS, numberingStyle: "arabic", restartEvery: "continuous", startAt: 3 },
      endnotes: [
        { id: "en-A1", content: "A1" },
        { id: "en-A2", content: "A2" },
        { id: "en-B1", content: "B1" },
      ],
      pages: [page("p1", 1, ["fA1"]), page("p2", 2, ["fB1"]), page("p3", 3, ["fA2"])],
      stories: [
        {
          id: "sA",
          textFrameIds: ["tf-fA1", "tf-fA2"],
          content: ["A ", token("en-A1"), "\nB", "\nC ", token("en-A2"), "\n"],
        },
        { id: "sB", textFrameIds: ["tf-fB1"], content: ["B ", token("en-B1"), "\n"] },
      ],
    };
    const engine = createAndLayoutDocEngine(doc);
    const res = computeDocumentNoteNumbers(doc, engine);

    expect(res.endnotes.get("en-A1")?.formattedNumber).toBe("3");
    expect(res.endnotes.get("en-B1")?.formattedNumber).toBe("4");
    expect(res.endnotes.get("en-A2")?.formattedNumber).toBe("5");
  });

  it("preserves coordinate reading order when an id-less standalone frame coexists with id-bearing frames", () => {
    const enToken = (id: string): TextInlineData => ({ content: "y", endnoteId: id });
    const doc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      spreadPages: 2,
      paragraphStyle: {},
      textStyle: {},
      endnoteOptions: { ...DEFAULT_ENDNOTE_OPTIONS, numberingStyle: "arabic", restartEvery: "continuous" },
      endnotes: [
        { id: "en-top", content: "top" },
        { id: "en-bottom", content: "bottom" },
      ],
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
              id: "f-top",
              position: "absolute",
              left: 0,
              top: 50,
              width: 80,
              height: 12,
              children: { type: "text-frame", id: "tf-top", content: ["top ", enToken("en-top")] },
            },
            {
              type: "frame",
              id: "f-bottom-no-id",
              position: "absolute",
              left: 0,
              top: 100,
              width: 80,
              height: 12,
              children: { type: "text-frame", content: ["bottom ", enToken("en-bottom")] },
            },
          ],
        },
      ],
    };
    const engine = createAndLayoutDocEngine(doc);
    const res = computeDocumentNoteNumbers(doc, engine);

    expect(res.orderedEndnoteIds).toEqual(["en-top", "en-bottom"]);
    expect(res.endnotes.get("en-top")?.formattedNumber).toBe("1");
    expect(res.endnotes.get("en-bottom")?.formattedNumber).toBe("2");
  });

  it("resolves interleaved stories and same-page order through pass-2 engine supplement on shallow page snapshots", () => {
    const fnToken = (id: string): TextInlineData => ({ content: "x", footnoteId: id });
    const enToken = (id: string): TextInlineData => ({ content: "y", endnoteId: id });
    const fullDoc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      spreadPages: 2,
      paragraphStyle: {},
      textStyle: {},
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, restartEvery: "none" },
      endnoteOptions: { ...DEFAULT_ENDNOTE_OPTIONS, numberingStyle: "arabic", restartEvery: "continuous" },
      footnotes: [
        { id: "fn-A1", content: "A1" },
        { id: "fn-B1", content: "B1" },
        { id: "fn-A2", content: "A2" },
      ],
      endnotes: [
        { id: "en-A1", content: "A1" },
        { id: "en-B1", content: "B1" },
        { id: "en-A2", content: "A2" },
      ],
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
          children: [frameWithTokens("fA1", [], 0)],
        },
        {
          id: "p2",
          pageNumber: 2,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [frameWithTokens("fA2", [], 50), frameWithTokens("fB1", [], 0)],
        },
      ],
      stories: [
        {
          id: "sA",
          textFrameIds: ["tf-fA1", "tf-fA2"],
          content: ["A ", fnToken("fn-A1"), " ", enToken("en-A1"), "\nB\nC ", fnToken("fn-A2"), " ", enToken("en-A2"), "\n"],
        },
        {
          id: "sB",
          textFrameIds: ["tf-fB1"],
          content: ["B ", fnToken("fn-B1"), " ", enToken("en-B1"), "\n"],
        },
      ],
    };
    const engine = createAndLayoutDocEngine(fullDoc);
    // Pass-1이 프레임을 보지 못하도록 pages[].children을 비워 pass-2 보강 경로를 강제한다.
    const shallowDoc: DocumentData = {
      ...fullDoc,
      pages: (fullDoc.pages ?? []).map((p) => ({ ...p, children: [] })),
    };

    const res = computeDocumentNoteNumbers(shallowDoc, engine);
    expect(res.orderedFootnoteIds).toEqual(["fn-A1", "fn-B1", "fn-A2"]);
    expect(res.footnotes.get("fn-A1")?.formattedNumber).toBe("1");
    expect(res.footnotes.get("fn-A2")?.formattedNumber).toBe("2");
    expect(res.footnotes.get("fn-B1")?.formattedNumber).toBe("1");
    expect(res.orderedEndnoteIds).toEqual(["en-A1", "en-B1", "en-A2"]);
    expect(res.endnotes.get("en-A1")?.formattedNumber).toBe("1");
    expect(res.endnotes.get("en-B1")?.formattedNumber).toBe("2");
    expect(res.endnotes.get("en-A2")?.formattedNumber).toBe("3");
  });

  it("skips empty/hidden frames in resolveStoryCharOffsetLocation and keeps last non-empty frame on overset", () => {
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
          children: [frameWithTokens("f1", [], 0)],
        },
        {
          id: "p2",
          pageNumber: 2,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [{ ...frameWithTokens("f2", [], 0), visible: false }],
        },
      ],
      stories: [
        {
          id: "s1",
          textFrameIds: ["tf-f1", "tf-f2"],
          content: ["1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n"],
        },
      ],
    };
    const engine = createAndLayoutDocEngine(doc);
    const story = doc.stories?.[0];
    if (!story) throw new Error("missing story");

    // f1은 일부 라인만 수용(overset)하고 f2는 visible: false(0자)이므로, overset 오프셋은 f1(p0)으로 폴백해야 한다.
    const loc = resolveStoryCharOffsetLocation(engine, story, 999);
    expect(loc).toEqual({ pageIndex: 0, frameId: "tf-f1" });
  });

  it("reports finalNoteSeeds as last assigned number + 1 and passes through seeds for empty docs", () => {
    const threaded = computeDocumentNoteNumbers(buildThreadedDoc("none"));
    expect(threaded.finalNoteSeeds).toEqual({ footnote: 4, endnote: 1 });

    const emptyDoc: DocumentData = {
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
          children: [frameWithTokens("f1", ["본문만"])],
        },
      ],
    };
    expect(computeDocumentNoteNumbers(emptyDoc).finalNoteSeeds).toEqual({
      footnote: 1,
      endnote: 1,
    });
    expect(
      computeDocumentNoteNumbers(emptyDoc, undefined, { footnote: 7, endnote: 4 }).finalNoteSeeds,
    ).toEqual({ footnote: 7, endnote: 4 });
  });

  it("continues footnote numbering across the book when continueAcrossBook is true with a seed", () => {
    const doc = buildStandaloneDoc("none");
    doc.footnoteOptions = { ...doc.footnoteOptions!, continueAcrossBook: true };
    const res = computeDocumentNoteNumbers(doc, undefined, { footnote: 5 });
    expect(res.footnotes.get("fn-1")?.formattedNumber).toBe("5");
    expect(res.footnotes.get("fn-2")?.formattedNumber).toBe("6");
    expect(res.footnotes.get("fn-3")?.formattedNumber).toBe("7");
    expect(res.footnotes.get("fn-4")?.formattedNumber).toBe("8");
    expect(res.finalNoteSeeds.footnote).toBe(9);

    const pageRestart = buildStandaloneDoc("page");
    pageRestart.footnoteOptions = { ...pageRestart.footnoteOptions!, continueAcrossBook: true };
    const pageRes = computeDocumentNoteNumbers(pageRestart, undefined, { footnote: 5 });
    expect(pageRes.footnotes.get("fn-3")?.formattedNumber).toBe("7");

    const noSeed = buildStandaloneDoc("none");
    noSeed.footnoteOptions = { ...noSeed.footnoteOptions!, continueAcrossBook: true };
    expect(computeDocumentNoteNumbers(noSeed).footnotes.get("fn-2")?.formattedNumber).toBe("2");
  });

  it("passes the incoming seed through unchanged for documents that do not continue across the book", () => {
    const doc = buildStandaloneDoc("none");
    const res = computeDocumentNoteNumbers(doc, undefined, { footnote: 5, endnote: 3 });
    expect(res.footnotes.get("fn-1")?.formattedNumber).toBe("1");
    expect(res.finalNoteSeeds).toEqual({ footnote: 5, endnote: 3 });
  });

  it("continues endnote numbering from a seed in continuous and first-story modes", () => {
    const buildEndnoteDoc = (
      restartEvery: "continuous" | "story",
      continueAcrossBook: boolean,
    ): DocumentData => ({
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      endnoteOptions: {
        ...DEFAULT_ENDNOTE_OPTIONS,
        restartEvery,
        continueAcrossBook,
        startAt: 1,
      },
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
              width: 80,
              height: 12,
              children: {
                type: "text-frame",
                id: "tf-f1",
                content: [
                  "A",
                  { content: "1", endnoteId: "en-1" },
                  "B",
                  { content: "2", endnoteId: "en-2" },
                ],
              },
            },
          ],
        },
        {
          id: "p2",
          pageNumber: 2,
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
              height: 12,
              children: {
                type: "text-frame",
                id: "tf-f2",
                content: ["C", { content: "1", endnoteId: "en-3" }],
              },
            },
          ],
        },
      ],
    });

    const continuous = computeDocumentNoteNumbers(
      buildEndnoteDoc("continuous", true),
      undefined,
      { endnote: 10 },
    );
    expect(continuous.endnotes.get("en-1")?.formattedNumber).toBe("10");
    expect(continuous.endnotes.get("en-2")?.formattedNumber).toBe("11");
    expect(continuous.endnotes.get("en-3")?.formattedNumber).toBe("12");
    expect(continuous.finalNoteSeeds.endnote).toBe(13);

    const story = computeDocumentNoteNumbers(
      buildEndnoteDoc("story", true),
      undefined,
      { endnote: 10 },
    );
    expect(story.endnotes.get("en-1")?.formattedNumber).toBe("10");
    expect(story.endnotes.get("en-2")?.formattedNumber).toBe("11");
    expect(story.endnotes.get("en-3")?.formattedNumber).toBe("1");
    expect(story.finalNoteSeeds.endnote).toBe(2);

    const notContinuing = computeDocumentNoteNumbers(
      buildEndnoteDoc("continuous", false),
      undefined,
      { endnote: 10 },
    );
    expect(notContinuing.endnotes.get("en-1")?.formattedNumber).toBe("1");
  });

  it("applies the superscript reference style on the first layout (참조 마커 윗첨자 — 재배치 불필요)", () => {
    // 참조 번호가 이미 최신이어 substituteNoteReferences가 no-op(입력 참조 반환)인
    // 경우에도, 컨텍스트 무장 전 파싱이 공유 파싱 캐시에 stale 콘텐츠(윗첨자 미적용)를
    // 남기면 첫 배치에서 윗첨자가 빠진다. 이 회귀는 단 1회 layout으로 윗첨자가
    // 적용됨을 단언한다.
    const baseFs = 4;
    const doc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1 },
      textStyle: { fontFamily: "sans-serif", fontSize: baseFs },
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, spanFootnotesAcrossColumns: false },
      footnotes: [{ id: "fn-1", content: ["각주 본문"] }],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1 },
          textStyle: { fontFamily: "sans-serif", fontSize: baseFs },
          children: [frameWithTokens("f1", ["본문", { content: "1", footnoteId: "fn-1" }])],
        },
      ],
    };
    const engine = createAndLayoutDocEngine(doc);
    const tf = engine.findEngineById("tf-f1");
    if (!(tf instanceof TextFrameEngine)) throw new Error("missing text frame engine");

    const refStyle = tf.columnContents[0]?.[0]?.parts[0]?.inlineStyles?.find(
      (s) => s?.baselineShift !== undefined,
    );
    expect(refStyle?.fontSize).toBeCloseTo(baseFs * NOTE_REFERENCE_SIZE_RATIO, 5);
    expect(refStyle?.baselineShift).toBeCloseTo(baseFs * NOTE_REFERENCE_BASELINE_RATIO, 5);
  });
});
