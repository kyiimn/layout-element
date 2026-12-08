import { describe, expect, it } from "vitest";
import { INLINE_MARKER_SENTINEL } from "@/constants";
import type { DocumentData } from "@/types";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { DocumentEngine } from "./document-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { PageEngine } from "./page-engine";
import {
  collectCrossReferenceLinkRects,
  evaluateCrossReference,
  resolveParagraphLocationInDocument,
  updateAllCrossReferences,
} from "./cross-ref-engine";

const buildDocWithThreadedHeading = (): DocumentData => ({
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: "sans-serif", fontSize: 5 },
  pages: [
    {
      id: "p1",
      pageNumber: 1,
      sectionName: "제1장",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: "sans-serif", fontSize: 5 },
      children: [
        {
          type: "frame",
          id: "f1",
          position: "absolute",
          left: 10,
          top: 10,
          width: 60,
          height: 10,
          children: {
            type: "text-frame",
            id: "tf1",
            content: "",
          },
        },
        {
          type: "frame",
          id: "f-ref",
          position: "absolute",
          left: 10,
          top: 40,
          width: 80,
          height: 20,
          children: {
            type: "text-frame",
            id: "tf-ref",
            content: [
              "자세한 내용은 ",
              { content: "OLD", crossReferenceId: "xr-1" },
              " 참조",
            ],
          },
        },
      ],
    },
    {
      id: "p2",
      pageNumber: 2,
      sectionName: "제2장",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: "sans-serif", fontSize: 5 },
      children: [
        {
          type: "frame",
          id: "f2",
          position: "absolute",
          left: 10,
          top: 10,
          width: 60,
          height: 40,
          children: {
            type: "text-frame",
            id: "tf2",
            content: "",
          },
        },
      ],
    },
  ],
  stories: [
    {
      id: "s1",
      textFrameIds: ["tf1", "tf2"],
      content: [
        "첫째 줄\n둘째 줄\n셋째 줄\n",
        { content: INLINE_MARKER_SENTINEL, textAnchorId: "ta-sec" },
        "심화 조판: 세부 규칙",
      ],
      paragraphs: [
        {},
        {},
        {},
        { paragraphStyle: { listStyle: { type: "decimal" } } },
      ],
    },
  ],
  textAnchors: [{ id: "ta-sec", name: "심화 조판" }],
  crossReferenceFormats: [
    {
      id: "fmt-partial",
      name: "콜론 이전 및 섹션",
      buildingBlocks: [
        { type: "partialPara", delimiter: ":" },
        { type: "text", value: " [" },
        { type: "sectionName" },
        { type: "text", value: " " },
        { type: "pageNum" },
        { type: "text", value: "p]" },
      ],
    },
  ],
  crossReferences: [
    {
      id: "xr-1",
      destinationType: "paragraph",
      targetStoryId: "s1",
      targetParagraphIndex: 3,
      formatId: "preset-full-para-page",
      lastResolvedText: "OLD",
      lastResolvedPage: "1",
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

describe("cross-ref-engine", () => {
  it("resolves exact page index of paragraph inside threaded story via DocumentEngine", () => {
    const doc = buildDocWithThreadedHeading();
    const engine = createAndLayoutDocEngine(doc);

    const loc = resolveParagraphLocationInDocument(doc, engine, undefined, "s1", 3);
    expect(loc).toBeDefined();
    expect(loc?.pageIndex).toBe(1);
    expect(loc?.pageNumber).toBe("2");
    expect(loc?.sectionName).toBe("제2장");
    expect(loc?.paraNum).toBe("1.");
    expect(loc?.paraText).toBe("심화 조판: 세부 규칙");
  });

  it("evaluates outOfDate -> updateAllCrossReferences -> ok, and supports partialPara & textAnchor", () => {
    const doc = buildDocWithThreadedHeading();
    const engine = createAndLayoutDocEngine(doc);

    const evBefore = evaluateCrossReference(doc, doc.crossReferences![0]!, engine);
    expect(evBefore.status).toBe("outOfDate");
    expect(evBefore.text).toBe("1. 심화 조판: 세부 규칙 (2쪽)");

    const updated = updateAllCrossReferences(doc, engine);
    const evAfter = evaluateCrossReference(updated, updated.crossReferences![0]!, engine);
    expect(evAfter.status).toBe("ok");
    expect(evAfter.text).toBe("1. 심화 조판: 세부 규칙 (2쪽)");

    const tfRef = updated.pages![0]!.children?.[1]!.children as { content: (string | { content: string; crossReferenceId?: string })[] };
    const xrefJoined = tfRef.content
      .filter((c): c is { content: string; crossReferenceId?: string } => typeof c !== "string" && c.crossReferenceId === "xr-1")
      .map((c) => c.content)
      .join("");
    expect(xrefJoined).toBe("1. 심화 조판: 세부 규칙 (2쪽)");

    const anchorEv = evaluateCrossReference(
      updated,
      {
        id: "xr-anchor",
        destinationType: "textAnchor",
        targetAnchorId: "ta-sec",
        formatId: "fmt-partial",
        lastResolvedText: "심화 조판 [제2장 2p]",
        lastResolvedPage: "2",
      },
      engine,
    );
    expect(anchorEv.status).toBe("ok");
    expect(anchorEv.text).toBe("심화 조판 [제2장 2p]");
  });

  it("reports unresolved when target textAnchor or paragraph does not exist", () => {
    const doc = buildDocWithThreadedHeading();
    const unresolvedAnchor = evaluateCrossReference(doc, {
      id: "xr-missing",
      destinationType: "textAnchor",
      targetAnchorId: "ta-nonexistent",
      formatId: "preset-full-para",
      lastResolvedText: "이전 텍스트",
    });
    expect(unresolvedAnchor.status).toBe("unresolved");
    expect(unresolvedAnchor.text).toBe("이전 텍스트");

    const unresolvedPara = evaluateCrossReference(doc, {
      id: "xr-missing-para",
      destinationType: "paragraph",
      targetStoryId: "s1",
      targetParagraphIndex: 99,
      formatId: "preset-para-num",
      lastResolvedText: "99.",
    });
    expect(unresolvedPara.status).toBe("unresolved");
  });

  it("collects PDF link rects for a cross-ref source inside threaded story content", () => {
    const doc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: "sans-serif", fontSize: 5 },
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.25 },
          textStyle: { fontFamily: "sans-serif", fontSize: 5 },
          children: [
            {
              type: "frame",
              id: "f1",
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 40,
              children: { type: "text-frame", id: "tf1", content: "" },
            },
          ],
        },
      ],
      stories: [
        {
          id: "s1",
          textFrameIds: ["tf1"],
          content: [
            "본문 문장입니다.",
            { content: "여기", crossReferenceId: "xr-1" },
            " 참조",
          ],
          paragraphs: [{}],
        },
      ],
      crossReferenceFormats: [
        { id: "fmt-page", name: "페이지", buildingBlocks: [{ type: "pageNum" }] },
      ],
      crossReferences: [
        {
          id: "xr-1",
          destinationType: "paragraph",
          targetStoryId: "s1",
          targetParagraphIndex: 0,
          formatId: "fmt-page",
          lastResolvedText: "1",
          lastResolvedPage: "1",
        },
      ],
    };

    const engine = createAndLayoutDocEngine(doc);
    const links = collectCrossReferenceLinkRects(doc, engine);

    expect(links.length).toBe(1);
    expect(links[0]?.sourcePageIndex).toBe(0);
    expect(links[0]?.targetPageIndex).toBe(0);
    expect(links[0]?.rects.length).toBeGreaterThan(0);
  });
});
