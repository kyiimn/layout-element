import { describe, expect, it } from "vitest";
import { INLINE_MARKER_SENTINEL } from "@/constants";
import type { DocumentData } from "@/types";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { DocumentEngine } from "./document-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { PageEngine } from "./page-engine";
import {
  collectCrossReferenceHighlightItems,
  collectCrossReferenceLinkRects,
  convertCrossReferenceToTextInDocument,
  evaluateCrossReference,
  findCrossReferenceTargetLocation,
  findCrossReferenceSourceLocation,
  findTextAnchorLocation,
  resolveCrossReferenceIdAtOffset,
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

  it("converts a cross-reference to plain text and removes the registry entry", () => {
    const doc = buildDocWithThreadedHeading();
    const res = convertCrossReferenceToTextInDocument(doc, "xr-1");
    expect(res.changed).toBe(true);
    if (!res.changed) return;
    const converted = res.doc;

    expect(converted.crossReferences).toBeUndefined();

    const tfRef = converted.pages![0]!.children?.[1]!.children as {
      content: (string | { content: string; crossReferenceId?: string })[];
    };
    expect(tfRef.content).toEqual(["자세한 내용은 OLD 참조"]);

    // 변환 후에는 더 이상 갱신 대상이 아니다 (레지스트리 부재 → updateAllCrossReferences no-op).
    const engine = createAndLayoutDocEngine(converted);
    const updated = updateAllCrossReferences(converted, engine);
    const tfRefUpdated = updated.pages![0]!.children?.[1]!.children as {
      content: (string | { content: string; crossReferenceId?: string })[];
    };
    expect(tfRefUpdated.content).toEqual(["자세한 내용은 OLD 참조"]);
  });

  it("returns changed:false when the cross-reference does not exist", () => {
    const doc = buildDocWithThreadedHeading();
    expect(convertCrossReferenceToTextInDocument(doc, "xr-nonexistent").changed).toBe(false);
  });

  it("evaluates per-building-block characterStyleName into styled runs", () => {
    const doc = buildDocWithThreadedHeading();
    const engine = createAndLayoutDocEngine(doc);
    const styledDoc: DocumentData = {
      ...doc,
      crossReferenceFormats: [
        {
          id: "fmt-styled",
          name: "스타일 형식",
          buildingBlocks: [{ type: "pageNum", characterStyleName: "강조" }],
        },
      ],
    };
    const ev = evaluateCrossReference(
      styledDoc,
      {
        id: "xr-styled",
        destinationType: "paragraph",
        targetStoryId: "s1",
        targetParagraphIndex: 3,
        formatId: "fmt-styled",
        lastResolvedText: "",
      },
      engine,
    );
    expect(ev.runs).toHaveLength(1);
    expect(ev.runs[0]?.content).toBe("2");
    expect(ev.runs[0]?.characterStyleName).toBe("강조");
  });

  it("preserves building-block characterStyleName in printPostData before and after convertCrossReferenceToTextInDocument", async () => {
    const base = buildDocWithThreadedHeading();
    const styledDoc: DocumentData = {
      ...base,
      styles: [
        {
          name: "강조",
          type: "character",
          textStyle: { fontWeight: 700, color: "C100" },
        },
      ],
      crossReferenceFormats: [
        {
          id: "fmt-mixed",
          name: "혼합",
          buildingBlocks: [
            { type: "text", value: "p." },
            { type: "pageNum", characterStyleName: "강조" },
          ],
        },
      ],
      crossReferences: [
        {
          id: "xr-1",
          destinationType: "paragraph",
          targetStoryId: "s1",
          targetParagraphIndex: 3,
          formatId: "fmt-mixed",
          lastResolvedText: "OLD",
        },
      ],
    };

    const font = FontLoaderEngineImpl.create();
    await font.init([{ family: "sans-serif", ttfFilename: "", base64Data: "" }]);
    const color = ColorRegistryEngineImpl.create();
    color.init({ K100: { c: 0, m: 0, y: 0, k: 255 }, C100: { c: 255, m: 0, y: 0, k: 0 } });

    const layoutDoc = createAndLayoutDocEngine(styledDoc);
    const updatedDoc = updateAllCrossReferences(styledDoc, layoutDoc);

    const collectRefFrameChars = (d: DocumentData) => {
      const eng = DocumentEngine.create(d, font, color, 96 / 25.4);
      const pages = (d.pages ?? []).map((p) => {
        const pe = PageEngine.create(p, font, color, 96 / 25.4);
        pe.layout(p.children ?? []);
        return pe;
      });
      eng.adoptPageEngines(pages);
      eng.layout();
      const refPost = pages[0]!.printPostData.find(
        (item) => item.data.type === "text-frame" && item.data.id === "tf-ref",
      );
      return (refPost?.chars ?? []).map((c) => ({
        char: c.char,
        fontWeight: c.fontWeight,
        color: c.color,
      }));
    };

    const beforeChars = collectRefFrameChars(updatedDoc);
    const pageDigit = beforeChars.find((c) => c.char === "2");
    expect(pageDigit?.fontWeight).toBe(700);
    expect(pageDigit?.color).toEqual({ c: 255, m: 0, y: 0, k: 0 });
    const prefixDot = beforeChars.find((c) => c.char === ".");
    expect(prefixDot?.fontWeight).not.toBe(700);

    const conv = convertCrossReferenceToTextInDocument(updatedDoc, "xr-1");
    expect(conv.changed).toBe(true);
    if (!conv.changed) return;

    const afterChars = collectRefFrameChars(conv.doc);
    expect(afterChars).toEqual(beforeChars);
  });

  it("resolves target location to story-absolute offset for paragraph and anchor destinations", () => {
    const doc = buildDocWithThreadedHeading();
    const engine = createAndLayoutDocEngine(doc);

    const paraLoc = findCrossReferenceTargetLocation(doc, doc.crossReferences![0]!, engine);
    expect(paraLoc).toEqual({ storyId: "s1", storyOffset: 15 });

    const anchorXref = {
      id: "xr-anchor",
      destinationType: "textAnchor" as const,
      targetAnchorId: "ta-sec",
      formatId: "preset-full-para",
      lastResolvedText: "x",
    };
    const anchorLoc = findCrossReferenceTargetLocation(doc, anchorXref, engine);
    expect(anchorLoc).toEqual({ storyId: "s1", storyOffset: 15 });

    expect(findTextAnchorLocation(doc, "ta-sec")).toEqual({ storyId: "s1", storyOffset: 15 });
    expect(findTextAnchorLocation(doc, "ta-nonexistent")).toBeUndefined();
  });

  it("resolves the source location of a cross-reference token (not the target)", () => {
    const doc = buildDocWithThreadedHeading();
    const engine = createAndLayoutDocEngine(doc);

    // 소스: tf-ref(비스레드 프레임)의 "자세한 내용은 " 뒤 offset 8에 참조 토큰.
    const sourceLoc = findCrossReferenceSourceLocation(doc, "xr-1");
    expect(sourceLoc).toEqual({ frameId: "tf-ref", storyOffset: 8 });

    // 대상: story s1 문단3(다른 위치) — 소스와 분리되어야 한다.
    const targetLoc = findCrossReferenceTargetLocation(doc, doc.crossReferences![0]!, engine);
    expect(targetLoc).toEqual({ storyId: "s1", storyOffset: 15 });
    expect(sourceLoc).not.toEqual(targetLoc);

    expect(findCrossReferenceSourceLocation(doc, "xr-nonexistent")).toBeUndefined();
  });

  it("resolves a crossReferenceId from a body plain offset and highlights reference/anchor tokens", () => {
    const doc = buildDocWithThreadedHeading();
    const engine = createAndLayoutDocEngine(doc);

    const refContent = ["자세한 내용은 ", { content: "OLD", crossReferenceId: "xr-1" }, " 참조"];
    expect(resolveCrossReferenceIdAtOffset(refContent, 8)).toBe("xr-1");
    expect(resolveCrossReferenceIdAtOffset(refContent, 0)).toBeUndefined();
    expect(resolveCrossReferenceIdAtOffset(refContent, 11)).toBeUndefined();

    const refItems = collectCrossReferenceHighlightItems(doc, engine, { type: "reference", id: "xr-1" });
    expect(refItems.length).toBe(1);
    expect(refItems[0]?.kind).toBe("cross-ref");
    expect(refItems[0]?.frameId).toBe("tf-ref");
    expect(refItems[0]?.rects.length).toBeGreaterThan(0);
    expect(refItems[0]?.rects[0]!.width).toBeGreaterThan(0);

    const anchorItems = collectCrossReferenceHighlightItems(doc, engine, { type: "anchor", id: "ta-sec" });
    expect(anchorItems.length).toBeGreaterThan(0);
    expect(anchorItems[0]?.rects.length).toBeGreaterThan(0);
    expect(anchorItems[0]?.rects[0]!.width).toBeGreaterThan(0);
  });

  it("highlights the entire paragraph (not a point sliver) for a text anchor hover", () => {
    const doc = buildDocWithThreadedHeading();
    const engine = createAndLayoutDocEngine(doc);

    const anchorItems = collectCrossReferenceHighlightItems(doc, engine, { type: "anchor", id: "ta-sec" });
    expect(anchorItems.length).toBeGreaterThan(0);

    const totalWidth = anchorItems.flatMap((i) => i.rects).reduce((sum, r) => sum + r.width, 0);
    // 앵커가 속한 문단("심화 조판: 세부 규칙") 전체 폭 — 0폭 센티넬 슬리버(0.5mm)가 아니라 실문단 폭.
    expect(totalWidth).toBeGreaterThan(1);
  });

  it("highlights the paragraph of a non-threaded text anchor", () => {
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
          paragraphStyle: {},
          textStyle: {},
          children: [
            {
              type: "frame",
              id: "f1",
              position: "absolute",
              left: 10,
              top: 10,
              width: 60,
              height: 20,
              children: {
                type: "text-frame",
                id: "tf1",
                content: [
                  "첫 문단\n",
                  { content: INLINE_MARKER_SENTINEL, textAnchorId: "ta-1" },
                  "둘째 문단",
                ],
              },
            },
          ],
        },
      ],
      textAnchors: [{ id: "ta-1", name: "둘째" }],
    };

    const engine = createAndLayoutDocEngine(doc);
    const items = collectCrossReferenceHighlightItems(doc, engine, { type: "anchor", id: "ta-1" });
    expect(items.length).toBeGreaterThan(0);
    const rects = items.flatMap((i) => i.rects);
    const totalWidth = rects.reduce((s, r) => s + r.width, 0);
    expect(totalWidth).toBeGreaterThan(1);
    // 첫 문단("첫 문단", top=10)은 제외되고 둘째 문단(top > 10)만 하이라이트된다.
    expect(rects).toHaveLength(1);
    expect(rects[0]!.top).toBeGreaterThan(10);
  });
});
