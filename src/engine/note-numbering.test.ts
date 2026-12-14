import { describe, expect, it } from "vitest";
import { DEFAULT_FOOTNOTE_OPTIONS, type DocumentData, type TextInlineData } from "@/types";
import { NOTE_REFERENCE_SIZE_RATIO, NOTE_REFERENCE_BASELINE_RATIO } from "@/constants";
import { computeDocumentNoteNumbers, substituteNoteReferences } from "./note-numbering";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { DocumentEngine } from "./document-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { PageEngine } from "./page-engine";
import { TextFrameEngine } from "./text-frame-engine";

type RestartEvery = "none" | "page" | "spread" | "section";
type NoteTokenRun = { content: string; footnoteId: string };

const frameWithTokens = (id: string, content: (string | NoteTokenRun)[]) => ({
  type: "frame" as const,
  id,
  position: "absolute" as const,
  left: 0,
  top: 0,
  width: 80,
  height: 12,
  children: { type: "text-frame" as const, id: `tf-${id}`, content },
});

const buildStandaloneDoc = (restartEvery: RestartEvery): DocumentData => ({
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

const buildThreadedDoc = (restartEvery: RestartEvery, numberingStyle: "arabic" | "symbols" = "arabic"): DocumentData => {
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
    pageStart: "right",
    paragraphStyle: {},
    textStyle: {},
    footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, numberingStyle, restartEvery },
    pages: [page("p1", 1, "S1", "fA"), page("p2", 2, "S1", "fB"), page("p3", 3, "S2", "fC")],
    stories: [
      {
        id: "s1",
        textFrameIds: ["tf-fA", "tf-fB", "tf-fC"],
        content: ["A ", token("fn-1"), "\nB ", token("fn-2"), "\nC ", token("fn-3"), "\n"],
      },
    ],
  } satisfies DocumentData as DocumentData;
}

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
    } satisfies DocumentData as DocumentData;
    const engine = createAndLayoutDocEngine(doc);
    const res = computeDocumentNoteNumbers(doc, engine);
    expect(res.footnotes.get("fn-A1")?.formattedNumber).toBe("1");
    expect(res.footnotes.get("fn-B1")?.formattedNumber).toBe("1");
    expect(res.footnotes.get("fn-B2")?.formattedNumber).toBe("2");
    expect(res.orderedFootnoteIds).toEqual(["fn-A1", "fn-B1", "fn-B2"]);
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
