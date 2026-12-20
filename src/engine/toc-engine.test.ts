import { describe, expect, it } from "vitest";
import { NORMAL_TAB_CHAR } from "@/constants";
import type { DocumentData, NamedStyleDefinition, ParagraphBlockStyle, TextInlineData, TocStyleDefinition } from "@/types";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { DocumentEngine } from "./document-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { PageEngine } from "./page-engine";
import { TextFrameEngine } from "./text-frame-engine";
import { splitInlineContentIntoBlocks } from "./document-walker";
import {
  attachTextAnchorsForToc,
  buildTocStoryPayload,
  canonicalizeTocStyle,
  collectTocEntries,
  collectTocEntryLinkRects,
  findTocInstanceForFrame,
  generateOrUpdateToc,
  isTocOutOfDate,
  needsTocPlacement,
  refreshTocInstances,
  resolveTocOutlineNodes,
  toTocSourceScope,
  upsertTocStylePure,
} from "./toc-engine";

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

const H1_STYLE: NamedStyleDefinition = { name: "H1", type: "paragraph", textStyle: { fontSize: 6, fontWeight: 700 } };
const H2_STYLE: NamedStyleDefinition = { name: "H2", type: "paragraph", textStyle: { fontSize: 5, fontWeight: 600 } };

const buildDocForToc = (): DocumentData => ({
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: "sans-serif", fontSize: 5 },
  styles: [
    H1_STYLE,
    H2_STYLE,
    { name: "TocEntry", type: "paragraph", textStyle: { fontSize: 4 } },
    { name: "TocPageNum", type: "character", textStyle: { fontWeight: 700 } },
  ],
  tocStyles: [
    {
      id: "toc-main",
      name: "기본 목차",
      title: "목차",
      titleStyleName: "H1",
      replaceExisting: true,
      createTextAnchors: true,
      createPdfBookmarks: true,
      entries: [
        {
          sourceStyleName: "H1",
          level: 1,
          entryStyleName: "TocEntry",
          pageNumberPosition: "after",
          betweenEntryAndNumber: NORMAL_TAB_CHAR,
          pageNumberStyleName: "TocPageNum",
        },
        {
          sourceStyleName: "H2",
          level: 2,
          entryStyleName: "TocEntry",
          pageNumberPosition: "before",
          betweenEntryAndNumber: " - ",
          sortAlphabetically: true,
        },
      ],
    },
  ],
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
          width: 60,
          height: 10,
          children: {
            type: "text-frame",
            id: "tf1",
            content: "",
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
          height: 60,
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
      id: "s-body",
      textFrameIds: ["tf1", "tf2"],
      content: "서론\n본문\n다. 셋째 절\n가. 첫째 절\n나. 둘째 절",
      paragraphs: [
        { styleName: "H1" },
        {},
        { styleName: "H2" },
        { styleName: "H2" },
        { styleName: "H2" },
      ],
    },
  ],
});

/** 단일 페이지 + 단일 스토리 최소 문서 (2-문서 scope·번호 문단 테스트용). */
const buildMinimalDoc = (over: {
  id: string;
  pageId: string;
  frameId: string;
  textFrameId: string;
  storyId: string;
  storyContent: string;
  paragraphs: ParagraphBlockStyle[];
  tocStyles: TocStyleDefinition[];
  extraStories?: DocumentData["stories"];
}): DocumentData => ({
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: "sans-serif", fontSize: 5 },
  styles: [H1_STYLE, H2_STYLE],
  tocStyles: over.tocStyles,
  pages: [
    {
      id: over.pageId,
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
          id: over.frameId,
          position: "absolute",
          left: 10,
          top: 10,
          width: 60,
          height: 60,
          children: { type: "text-frame", id: over.textFrameId, content: "" },
        },
      ],
    },
  ],
  stories: [
    {
      id: over.storyId,
      textFrameIds: [over.textFrameId],
      content: over.storyContent,
      paragraphs: over.paragraphs,
    },
    ...(over.extraStories ?? []),
  ],
});

const tocStyleOf = (over: Partial<TocStyleDefinition>): TocStyleDefinition => ({
  id: "toc",
  name: "TOC",
  title: "목차",
  entries: [{ sourceStyleName: "H1", level: 1 }],
  ...over,
});

describe("toc-engine", () => {
  it("collects threaded story headings with exact laid-out page numbers and sorts alphabetical runs", () => {
    const doc = buildDocForToc();
    const engine = createAndLayoutDocEngine(doc);
    const entries = collectTocEntries(toTocSourceScope(doc, engine), doc.tocStyles![0]!);

    expect(entries.map((e) => `${e.text}:${e.pageNumber}`)).toEqual([
      "서론:1",
      "가. 첫째 절:2",
      "나. 둘째 절:2",
      "다. 셋째 절:2",
    ]);
    expect(entries.every((e) => e.documentIndex === 0)).toBe(true);
  });

  it("builds payload with before/after/none, creates text anchors, and detects outOfDate", () => {
    const doc = buildDocForToc();
    const engine = createAndLayoutDocEngine(doc);

    const payload = buildTocStoryPayload(toTocSourceScope(doc, engine), doc.tocStyles![0]!);
    expect(payload.content[0]).toBe("목차");
    expect(payload.content).toContain(NORMAL_TAB_CHAR);
    expect(payload.content).toContain(" - ");

    const noneStyle: NonNullable<typeof doc.tocStyles>[number] = {
      id: "toc-none",
      name: "번호 없음",
      title: "목차",
      entries: [{ sourceStyleName: "H1", level: 1, pageNumberPosition: "none" }],
    };
    const nonePayload = buildTocStoryPayload(toTocSourceScope(doc, engine), noneStyle);
    expect(nonePayload.content.some((item) => typeof item === "object")).toBe(false);

    const gen = generateOrUpdateToc(doc, "toc-main", "tf-toc", engine);
    expect(gen).not.toBeNull();
    expect(gen!.createdStory?.role).toBe("toc");
    expect(gen!.doc.textAnchors?.length).toBe(4);
    expect(isTocOutOfDate(gen!.doc, gen!.tocInstance, engine)).toBe(false);

    // Modify body heading -> becomes outOfDate
    const editedDoc: DocumentData = {
      ...gen!.doc,
      stories: gen!.doc.stories!.map((s) =>
        s.id === "s-body"
          ? { ...s, content: "서론(수정)\n본문\n다. 셋째 절\n가. 첫째 절\n나. 둘째 절" }
          : s,
      ),
    };
    const editedEngine = createAndLayoutDocEngine(editedDoc);
    expect(isTocOutOfDate(editedDoc, gen!.tocInstance, editedEngine)).toBe(true);

    // Update in-place -> back to up-to-date
    const updated = generateOrUpdateToc(editedDoc, "toc-main", undefined, editedEngine);
    expect(updated?.createdStory).toBeUndefined();
    expect(isTocOutOfDate(updated!.doc, updated!.tocInstance, editedEngine)).toBe(false);
  });

  it("recreates the story when the replaceExisting target story is missing instead of silently updating the hash", () => {
    const doc = buildDocForToc();
    const engine = createAndLayoutDocEngine(doc);
    const gen = generateOrUpdateToc(doc, "toc-main", "tf-toc", engine);
    expect(gen).not.toBeNull();

    // 목차 스토리가 문서에서 소실된 상태 (tocInstances는 그 인스턴스를 유지)
    const orphanedDoc: DocumentData = {
      ...gen!.doc,
      stories: gen!.doc.stories!.filter((s) => s.id !== gen!.createdStory!.id),
    };
    expect(orphanedDoc.tocInstances?.some((inst) => inst.id === gen!.tocInstance.id)).toBe(true);

    const resurrected = generateOrUpdateToc(orphanedDoc, "toc-main", undefined, engine);
    if (resurrected === null || resurrected.createdStory === undefined) {
      expect.unreachable("generateOrUpdateToc must resurrect a missing replaceExisting story");
    }
    const original = gen!.createdStory!;
    expect(resurrected.createdStory!.content!.length).toBe(original.content!.length);
    expect(resurrected.createdStory.id).toBe(original.id);
    expect(resurrected.tocInstance.id).toBe(gen!.tocInstance.id);
    expect((resurrected.doc.stories ?? []).some((s) => s.id === original.id)).toBe(true);
    expect(isTocOutOfDate(resurrected.doc, resurrected.tocInstance, engine)).toBe(false);
  });

  it("tags documentIndex across a 2-document source scope and preserves array order", () => {
    const style = tocStyleOf({ includeBookDocuments: true });
    const docA = buildMinimalDoc({
      id: "a",
      pageId: "pa",
      frameId: "fa",
      textFrameId: "tfa",
      storyId: "sa",
      storyContent: "문서 A 제목",
      paragraphs: [{ styleName: "H1" }],
      tocStyles: [style],
    });
    const docB = buildMinimalDoc({
      id: "b",
      pageId: "pb",
      frameId: "fb",
      textFrameId: "tfb",
      storyId: "sb",
      storyContent: "문서 B 제목",
      paragraphs: [{ styleName: "H1" }],
      tocStyles: [style],
    });
    const engineA = createAndLayoutDocEngine(docA);
    const engineB = createAndLayoutDocEngine(docB);

    const entries = collectTocEntries(
      [toTocSourceScope(docA, engineA)[0]!, toTocSourceScope(docB, engineB)[0]!],
      style,
    );

    expect(entries.map((e) => e.text)).toEqual(["문서 A 제목", "문서 B 제목"]);
    expect(entries.map((e) => e.documentIndex)).toEqual([0, 1]);
  });

  it("excludes endnote-role stories from TOC collection (C-13)", () => {
    const base = buildDocForToc();
    const doc: DocumentData = {
      ...base,
      pages: base.pages!.map((p, i) =>
        i === 0
          ? {
              ...p,
              children: [
                ...(p.children ?? []),
                {
                  type: "frame",
                  id: "f-end",
                  position: "absolute",
                  left: 10,
                  top: 70,
                  width: 60,
                  height: 10,
                  children: { type: "text-frame", id: "tf-end", content: "" },
                },
              ],
            }
          : p,
      ),
      stories: [
        ...(base.stories ?? []),
        { id: "s-endnote", role: "endnote", textFrameIds: ["tf-end"], content: "미주 H1 제목", paragraphs: [{ styleName: "H1" }] },
      ],
    };
    const engine = createAndLayoutDocEngine(doc);
    const entries = collectTocEntries(toTocSourceScope(doc, engine), doc.tocStyles![0]!);
    expect(entries.some((e) => e.text === "미주 H1 제목")).toBe(false);
  });

  it("resolves numbered-paragraph text per the 3-way mode (includeNumbersOnly / excludeNumbers / includeFullParagraph)", () => {
    const numberedParas: ParagraphBlockStyle[] = [
      { styleName: "H1", paragraphStyle: { listStyle: { type: "decimal", level: 1 } } },
      { styleName: "H1" },
    ];

    const onlyStyle = tocStyleOf({ numberedParagraphs: "includeNumbersOnly" });
    const onlyDoc = buildMinimalDoc({
      id: "only",
      pageId: "p-only",
      frameId: "f-only",
      textFrameId: "tf-only",
      storyId: "s-only",
      storyContent: "첫 항목\n둘 항목",
      paragraphs: numberedParas,
      tocStyles: [onlyStyle],
    });
    const onlyEngine = createAndLayoutDocEngine(onlyDoc);
    const onlyEntries = collectTocEntries(toTocSourceScope(onlyDoc, onlyEngine), onlyStyle);
    // 번호 있는 문단 → 번호만, 번호 없는 문단 → 전체 텍스트
    expect(onlyEntries.map((e) => e.text)).toEqual(["1.", "둘 항목"]);

    const excludeStyle = tocStyleOf({ numberedParagraphs: "excludeNumbers" });
    const excludeDoc = buildMinimalDoc({
      id: "exclude",
      pageId: "p-ex",
      frameId: "f-ex",
      textFrameId: "tf-ex",
      storyId: "s-ex",
      storyContent: "첫 항목\n둘 항목",
      paragraphs: numberedParas,
      tocStyles: [excludeStyle],
    });
    const excludeEngine = createAndLayoutDocEngine(excludeDoc);
    const excludeEntries = collectTocEntries(toTocSourceScope(excludeDoc, excludeEngine), excludeStyle);
    expect(excludeEntries.map((e) => e.text)).toEqual(["첫 항목", "둘 항목"]);

    const fullStyle = tocStyleOf({});
    const fullDoc = buildMinimalDoc({
      id: "full",
      pageId: "p-full",
      frameId: "f-full",
      textFrameId: "tf-full",
      storyId: "s-full",
      storyContent: "첫 항목",
      paragraphs: [numberedParas[0]!],
      tocStyles: [fullStyle],
    });
    const fullEngine = createAndLayoutDocEngine(fullDoc);
    const fullEntries = collectTocEntries(toTocSourceScope(fullDoc, fullEngine), fullStyle);
    expect(fullEntries.map((e) => e.text)).toEqual(["1. 첫 항목"]);
  });

  it("applies [Same Style] entry style as the source paragraph style name", () => {
    const style = tocStyleOf({
      entries: [{ sourceStyleName: "H1", level: 1, entryStyle: { type: "sameAsSource" } }],
    });
    const doc = buildMinimalDoc({
      id: "same",
      pageId: "p-same",
      frameId: "f-same",
      textFrameId: "tf-same",
      storyId: "s-same",
      storyContent: "제목",
      paragraphs: [{ styleName: "H1" }],
      tocStyles: [style],
    });
    const engine = createAndLayoutDocEngine(doc);
    const payload = buildTocStoryPayload(toTocSourceScope(doc, engine), style);
    expect(payload.paragraphs.length).toBe(2); // 제목 + 항목 1
    expect(payload.paragraphs[1]?.styleName).toBe("H1");
  });

  it("produces a deterministic sourceHash that is equivalent for legacy entryStyleName and new named entryStyle", () => {
    const doc = buildDocForToc();
    const engine = createAndLayoutDocEngine(doc);
    const legacyStyle = doc.tocStyles![0]!;
    const newStyle: TocStyleDefinition = {
      ...legacyStyle,
      entries: legacyStyle.entries.map((e) => {
        const { entryStyleName: _omit, ...rest } = e;
        return { ...rest, entryStyle: { type: "named", styleName: "TocEntry" } };
      }),
    };

    const legacyHash = buildTocStoryPayload(toTocSourceScope(doc, engine), legacyStyle).sourceHash;
    const newHash = buildTocStoryPayload(toTocSourceScope(doc, engine), newStyle).sourceHash;
    expect(newHash).toBe(legacyHash);
    expect(legacyHash).toBe("165b19b7");

    const again = buildTocStoryPayload(toTocSourceScope(doc, engine), legacyStyle).sourceHash;
    expect(again).toBe(legacyHash);
  });

  it("assembles run-in entries as a single paragraph with ; separators and first-entry style", () => {
    const style = tocStyleOf({
      runIn: true,
      entries: [
        { sourceStyleName: "H1", level: 1, pageNumberPosition: "none" },
        { sourceStyleName: "H2", level: 2, pageNumberPosition: "none" },
      ],
    });
    const doc = buildMinimalDoc({
      id: "runin",
      pageId: "p-runin",
      frameId: "f-runin",
      textFrameId: "tf-runin",
      storyId: "s-runin",
      storyContent: "가\n나",
      paragraphs: [{ styleName: "H1" }, { styleName: "H2" }],
      tocStyles: [style],
    });
    const engine = createAndLayoutDocEngine(doc);
    const payload = buildTocStoryPayload(toTocSourceScope(doc, engine), style);

    // 제목 + 항목 단일 문단 = 2 문단
    expect(payload.paragraphs.length).toBe(2);
    expect(splitInlineContentIntoBlocks(payload.content).length).toBe(payload.paragraphs.length);
    const flat = payload.content.map((c) => (typeof c === "string" ? c : c.content)).join("");
    expect(flat).toBe("목차\n가; 나");
    expect(payload.entryTextRanges.length).toBe(2);
  });

  it("computes entryTextRanges that exclude the number/separator for each position", () => {
    const doc = buildDocForToc();
    const engine = createAndLayoutDocEngine(doc);
    const payload = buildTocStoryPayload(toTocSourceScope(doc, engine), doc.tocStyles![0]!);

    expect(payload.entryTextRanges.length).toBe(payload.entries.length);
    const flatContent = payload.content.map((c) => (typeof c === "string" ? c : c.content)).join("");
    for (let i = 0; i < payload.entries.length; i++) {
      const range = payload.entryTextRanges[i]!;
      const entry = payload.entries[i]!;
      expect(flatContent.slice(range.start, range.end)).toBe(entry.text);
    }
    // 첫 항목(H1, after)의 range는 제목("목차")·구분 개행·번호를 제외한 항목 텍스트만 가리킨다
    expect(payload.entryTextRanges[0]!.start).toBe(3);
  });

  it("records generatedEntries snapshot 1:1 with collected entries", () => {
    const doc = buildDocForToc();
    const engine = createAndLayoutDocEngine(doc);
    const gen = generateOrUpdateToc(doc, "toc-main", "tf-toc", engine);
    expect(gen).not.toBeNull();
    expect(gen!.tocInstance.generatedEntries).toHaveLength(4);
    expect(gen!.tocInstance.generatedEntries!.map((g) => g.text)).toEqual([
      "서론",
      "가. 첫째 절",
      "나. 둘째 절",
      "다. 셋째 절",
    ]);
    expect(gen!.tocInstance.generatedEntries![0]!.pageIndex).toBe(0);
    expect(gen!.tocInstance.generatedEntries![1]!.pageIndex).toBe(1);
  });

  it("refreshTocInstances updates a replaceExisting=false instance in place (C-1)", () => {
    const style = tocStyleOf({ replaceExisting: false });
    const doc = buildMinimalDoc({
      id: "c1",
      pageId: "p-c1",
      frameId: "f-c1",
      textFrameId: "tf-c1",
      storyId: "s-c1",
      storyContent: "첫 제목",
      paragraphs: [{ styleName: "H1" }],
      tocStyles: [style],
    });
    const engine = createAndLayoutDocEngine(doc);
    const gen = generateOrUpdateToc(doc, style.id, "tf-c1", engine);
    expect(gen).not.toBeNull();
    const storyCount = gen!.doc.stories!.length;
    const instanceCount = gen!.doc.tocInstances!.length;

    const refreshed = refreshTocInstances(gen!.doc, [gen!.tocInstance.id], engine);
    expect(refreshed).not.toBeNull();
    expect(refreshed!.refreshedCount).toBe(1);
    expect(refreshed!.doc.stories!.length).toBe(storyCount);
    expect(refreshed!.doc.tocInstances!.length).toBe(instanceCount);
  });

  it("keeps story/snapshot/bookmarks when the style is deleted (C-2)", () => {
    const doc = buildDocForToc();
    const engine = createAndLayoutDocEngine(doc);
    const gen = generateOrUpdateToc(doc, "toc-main", "tf-toc", engine);
    expect(gen).not.toBeNull();
    const before = gen!.tocInstance;

    const docWithoutStyle: DocumentData = {
      ...gen!.doc,
      tocStyles: gen!.doc.tocStyles!.filter((s) => s.id !== "toc-main"),
    };
    expect(refreshTocInstances(docWithoutStyle, [before.id], engine)).toBeNull();

    const surviving = docWithoutStyle.tocInstances!.find((i) => i.id === before.id);
    expect(surviving).toBeDefined();
    expect(surviving!.generatedEntries).toEqual(before.generatedEntries);
    expect(surviving!.bookmarks).toBe(before.bookmarks);
    expect(docWithoutStyle.stories!.some((s) => s.id === before.storyId)).toBe(true);
  });

  it("collects TOC entry link rects with source/target page indexes", () => {
    const base = buildDocForToc();
    const docWithTocFrame: DocumentData = {
      ...base,
      pages: base.pages!.map((p, i) =>
        i === 0
          ? {
              ...p,
              children: [
                ...(p.children ?? []),
                {
                  type: "frame",
                  id: "f-toc",
                  position: "absolute",
                  left: 10,
                  top: 30,
                  width: 80,
                  height: 60,
                  children: { type: "text-frame", id: "tf-toc", content: "" },
                },
              ],
            }
          : p,
      ),
    };
    const engine0 = createAndLayoutDocEngine(docWithTocFrame);
    const gen = generateOrUpdateToc(docWithTocFrame, "toc-main", "tf-toc", engine0);
    expect(gen).not.toBeNull();

    const engine = createAndLayoutDocEngine(gen!.doc);
    const links = collectTocEntryLinkRects(gen!.doc, engine);

    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link.rects.length).toBeGreaterThan(0);
      expect(link.sourcePageIndex).toBe(0);
    }
    const targetIndexes = links.map((l) => l.targetPageIndex);
    expect(targetIndexes).toContain(0);
    expect(targetIndexes).toContain(1);
  });

  it("resolves placement need across style/instance states", () => {
    const doc = buildDocForToc();
    expect(needsTocPlacement(doc, "missing-style")).toBe(false);

    const engine = createAndLayoutDocEngine(doc);
    expect(needsTocPlacement(doc, "toc-main")).toBe(true);
    const gen = generateOrUpdateToc(doc, "toc-main", "tf-toc", engine);
    expect(needsTocPlacement(gen!.doc, "toc-main")).toBe(false);

    const replaceFalseStyle = tocStyleOf({ id: "toc-rf", replaceExisting: false });
    const rfDoc = buildMinimalDoc({
      id: "rf",
      pageId: "p-rf",
      frameId: "f-rf",
      textFrameId: "tf-rf",
      storyId: "s-rf",
      storyContent: "제목",
      paragraphs: [{ styleName: "H1" }],
      tocStyles: [replaceFalseStyle],
    });
    const rfEngine = createAndLayoutDocEngine(rfDoc);
    const rfGen = generateOrUpdateToc(rfDoc, replaceFalseStyle.id, "tf-rf", rfEngine);
    expect(needsTocPlacement(rfGen!.doc, replaceFalseStyle.id)).toBe(true);
  });

  it("finds a TOC instance for a frame id", () => {
    const doc = buildDocForToc();
    const engine = createAndLayoutDocEngine(doc);
    const gen = generateOrUpdateToc(doc, "toc-main", "tf-toc", engine);
    expect(gen).not.toBeNull();

    const withFrame: DocumentData = {
      ...gen!.doc,
      stories: gen!.doc.stories!.map((s) =>
        s.id === gen!.tocInstance.storyId ? { ...s, textFrameIds: ["tf-toc"] } : s,
      ),
    };
    expect(findTocInstanceForFrame(withFrame, "tf-toc")?.id).toBe(gen!.tocInstance.id);
    expect(findTocInstanceForFrame(withFrame, "tf1")).toBeUndefined();
    expect(findTocInstanceForFrame(withFrame, undefined)).toBeUndefined();
  });

  it("resolves outline nodes from snapshot, legacy fallback, and bookmarks=false gate", () => {
    const doc = buildDocForToc();
    const engine = createAndLayoutDocEngine(doc);
    const gen = generateOrUpdateToc(doc, "toc-main", "tf-toc", engine);
    expect(gen).not.toBeNull();

    // 스냅샷 우선
    const snapshotNodes = resolveTocOutlineNodes(gen!.doc, gen!.tocInstance, engine);
    expect(snapshotNodes.map((n) => n.title)).toEqual(["서론", "가. 첫째 절", "나. 둘째 절", "다. 셋째 절"]);

    // bookmarks: false → 빈 배열
    const noBookmarks = { ...gen!.tocInstance, bookmarks: false as const };
    expect(resolveTocOutlineNodes(gen!.doc, noBookmarks, engine)).toEqual([]);

    // 레거시(스냅샷 없음) + createPdfBookmarks true → 재수집 폴백
    const legacyInstance = { id: gen!.tocInstance.id, tocStyleId: "toc-main", storyId: gen!.tocInstance.storyId, sourceHash: gen!.tocInstance.sourceHash };
    const legacyNodes = resolveTocOutlineNodes(gen!.doc, legacyInstance, engine);
    expect(legacyNodes.map((n) => n.title)).toEqual(["서론", "가. 첫째 절", "나. 둘째 절", "다. 셋째 절"]);
  });

  it("attachTextAnchorsForToc anchors only the entries of the requested documentIndex (book seed)", () => {
    const style = tocStyleOf({
      createTextAnchors: true,
      includeBookDocuments: true,
      entries: [{ sourceStyleName: "H1", level: 1, pageNumberPosition: "none" }],
    });
    const doc0 = buildMinimalDoc({
      id: "doc0",
      pageId: "p0",
      frameId: "f0",
      textFrameId: "tf0",
      storyId: "s0",
      storyContent: "문서0 제목",
      paragraphs: [{ styleName: "H1" }],
      tocStyles: [style],
    });
    const doc1 = buildMinimalDoc({
      id: "doc1",
      pageId: "p1",
      frameId: "f1",
      textFrameId: "tf1",
      storyId: "s1",
      storyContent: "문서1 제목",
      paragraphs: [{ styleName: "H1" }],
      tocStyles: [style],
    });
    const scope = [
      ...toTocSourceScope(doc0, createAndLayoutDocEngine(doc0)),
      ...toTocSourceScope(doc1, createAndLayoutDocEngine(doc1)),
    ];
    const entries = collectTocEntries(scope, style);
    expect(entries.map((e) => e.documentIndex)).toEqual([0, 1]);

    const anchored0 = attachTextAnchorsForToc(doc0, entries, 0);
    expect(anchored0.doc.textAnchors?.map((a) => a.name)).toEqual(["문서0 제목"]);
    expect(anchored0.entries.map((e) => e.targetAnchorId !== undefined)).toEqual([true, false]);
    const story0 = anchored0.doc.stories?.find((s) => s.id === "s0");
    const firstRun = Array.isArray(story0?.content) ? story0?.content[0] : undefined;
    expect(typeof firstRun === "object" && firstRun?.textAnchorId).toMatch(/^ta-toc-/);

    const anchored1 = attachTextAnchorsForToc(doc1, entries, 1);
    expect(anchored1.doc.textAnchors?.map((a) => a.name)).toEqual(["문서1 제목"]);
    expect(anchored1.entries.map((e) => e.targetAnchorId !== undefined)).toEqual([false, true]);
  });

  it("WU-08: collectTocEntryLinkRects emits exact numeric rects across a 2-frame threaded TOC story", () => {
    const style = tocStyleOf({
      title: "",
      entries: [{ sourceStyleName: "H1", level: 1, pageNumberPosition: "after" }],
    });
    const doc: DocumentData = {
      id: "toc-2frame",
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.5 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      styles: [{ name: "H1", textStyle: { fontSize: 5 } }],
      colors: { K100: { c: 0, m: 0, y: 0, k: 255 } },
      tocStyles: [style],
      stories: [
        {
          id: "s-src",
          role: "body",
          content: "첫째 장\n둘째 장",
          paragraphs: [{ styleName: "H1" }, { styleName: "H1" }],
          textFrameIds: ["tf-src"],
        },
      ],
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
              id: "f-src",
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 40,
              children: { type: "text-frame", id: "tf-src", content: "" },
            },
            {
              type: "frame",
              id: "f-toc-1",
              position: "absolute",
              left: 15,
              top: 60,
              width: 80,
              height: 8,
              children: { type: "text-frame", id: "tf-toc-1", content: "" },
            },
            {
              type: "frame",
              id: "f-toc-2",
              position: "absolute",
              left: 110,
              top: 60,
              width: 80,
              height: 40,
              children: { type: "text-frame", id: "tf-toc-2", content: "" },
            },
          ],
        },
      ],
    };

    const eng0 = createAndLayoutDocEngine(doc);
    const gen = generateOrUpdateToc(doc, style.id, "tf-toc-1", eng0);
    expect(gen).not.toBeNull();
    const threadedDoc: DocumentData = {
      ...gen!.doc,
      stories: (gen!.doc.stories ?? []).map((s) =>
        s.id === gen!.tocInstance.storyId ? { ...s, textFrameIds: ["tf-toc-1", "tf-toc-2"] } : s,
      ),
    };
    const eng1 = createAndLayoutDocEngine(threadedDoc);
    const links = collectTocEntryLinkRects(threadedDoc, eng1);
    expect(links).toHaveLength(2);

    const f1Rects = links[0]!.rects;
    const f2Rects = links[1]!.rects;
    expect(f1Rects.length).toBeGreaterThan(0);
    expect(f2Rects.length).toBeGreaterThan(0);

    // 첫 항목은 f-toc-1(left: 15, top: 60) 내부, 둘째 항목은 f-toc-2(left: 110, top: 60) 내부에 배치된다
    expect(f1Rects[0]!.absLeft).toBeGreaterThanOrEqual(15);
    expect(f1Rects[0]!.absLeft).toBeLessThan(95);
    expect(f1Rects[0]!.absTop).toBeGreaterThanOrEqual(60);
    expect(f1Rects[0]!.absWidth).toBeGreaterThan(0);
    expect(f1Rects[0]!.absHeight).toBeGreaterThan(0);

    expect(f2Rects[0]!.absLeft).toBeGreaterThanOrEqual(110);
    expect(f2Rects[0]!.absLeft).toBeLessThan(190);
    expect(f2Rects[0]!.absTop).toBeGreaterThanOrEqual(60);
    expect(f2Rects[0]!.absWidth).toBeGreaterThan(0);
    expect(f2Rects[0]!.absHeight).toBeGreaterThan(0);

    // textRange와 엔진 getSelectionRects가 정확히 일치하는지 검증
    const tf1 = eng1.findEngineById("tf-toc-1") as TextFrameEngine;
    const ge0 = gen!.tocInstance.generatedEntries![0]!;
    const sel0 = tf1.getSelectionRects(ge0.textRange.start, ge0.textRange.end);
    expect(f1Rects[0]!.absLeft).toBeCloseTo(sel0[0]!.left, 4);
    expect(f1Rects[0]!.absTop).toBeCloseTo(sel0[0]!.top, 4);
    expect(f1Rects[0]!.absWidth).toBeCloseTo(sel0[0]!.width, 4);
    expect(f1Rects[0]!.absHeight).toBeCloseTo(sel0[0]!.height, 4);
  });

  it("수동 편집된 TOC 스토리의 텍스트가 링크 rect와 아웃라인 제목에 반영된다", () => {
    const style = tocStyleOf({
      title: "",
      entries: [{ sourceStyleName: "H1", level: 1, pageNumberPosition: "after" }],
    });
    const doc: DocumentData = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.5 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      styles: [{ name: "H1", textStyle: { fontSize: 5 } }],
      colors: { K100: { c: 0, m: 0, y: 0, k: 255 } },
      tocStyles: [style],
      stories: [
        {
          id: "s-src",
          role: "body",
          content: "첫째 장\n둘째 장",
          paragraphs: [{ styleName: "H1" }, { styleName: "H1" }],
          textFrameIds: ["tf-src"],
        },
      ],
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
              id: "f-src",
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 40,
              children: { type: "text-frame", id: "tf-src", content: "" },
            },
            {
              type: "frame",
              id: "f-toc",
              position: "absolute",
              left: 15,
              top: 60,
              width: 80,
              height: 40,
              children: { type: "text-frame", id: "tf-toc", content: "" },
            },
          ],
        },
      ],
    };
    const gen = generateOrUpdateToc(doc, style.id, "tf-toc", createAndLayoutDocEngine(doc));
    expect(gen).not.toBeNull();
    expect(collectTocEntryLinkRects(gen!.doc, createAndLayoutDocEngine(gen!.doc))).toHaveLength(2);

    const editTocStoryText = (replacements: Record<number, string>): DocumentData => ({
      ...gen!.doc,
      stories: gen!.doc.stories!.map((s) =>
        s.id !== gen!.tocInstance.storyId
          ? s
          : {
              ...s,
              content: (s.content as (string | TextInlineData)[]).map((item, i) =>
                typeof item === "string" && replacements[i] !== undefined ? replacements[i]! : item,
              ),
            },
      ),
    });

    // 첫 항목을 편집하면 이후 오프셋이 밀리지만 현재 스토리 블록 순서로 항목을 재대응해 링크를 유지한다.
    const editedFirst = editTocStoryText({ 0: "첫째" });
    const editedFirstEngine = createAndLayoutDocEngine(editedFirst);
    expect(collectTocEntryLinkRects(editedFirst, editedFirstEngine)).toHaveLength(2);
    expect(
      resolveTocOutlineNodes(editedFirst, gen!.tocInstance, editedFirstEngine).map((n) => n.title),
    ).toEqual(["첫째", "둘째 장"]);

    // 둘째 항목만 편집해도 첫 항목과 둘째 항목 링크가 모두 유지되고 아웃라인 제목이 갱신된다.
    const editedSecond = editTocStoryText({ 4: "둘째" });
    const editedSecondEngine = createAndLayoutDocEngine(editedSecond);
    expect(collectTocEntryLinkRects(editedSecond, editedSecondEngine)).toHaveLength(2);
    expect(
      resolveTocOutlineNodes(editedSecond, gen!.tocInstance, editedSecondEngine).map((n) => n.title),
    ).toEqual(["첫째 장", "둘째"]);

    // 명시적 갱신(TOC 업데이트) 시 스냅샷·스토리가 현재 문서 기준으로 재생성되어 수동 편집이 덮어써진다.
    const refreshed = generateOrUpdateToc(editedSecond, style.id, undefined, createAndLayoutDocEngine(editedSecond));
    expect(refreshed).not.toBeNull();
    const refreshedEngine = createAndLayoutDocEngine(refreshed!.doc);
    expect(collectTocEntryLinkRects(refreshed!.doc, refreshedEngine)).toHaveLength(2);
    expect(
      resolveTocOutlineNodes(refreshed!.doc, refreshed!.tocInstance, refreshedEngine).map((n) => n.title),
    ).toEqual(["첫째 장", "둘째 장"]);
  });

  it("canonicalizeTocStyle omits defaults and strips legacy fields; upsertTocStylePure is immutable", () => {
    const canonical = canonicalizeTocStyle({
      id: "toc-canon",
      name: "목차",
      title: "목차",
      replaceExisting: true,
      includeHidden: false,
      includeListNumbering: true,
      numberedParagraphs: "includeFullParagraph",
      createTextAnchors: false,
      createPdfBookmarks: true,
      runIn: false,
      includeBookDocuments: false,
      entries: [
        {
          sourceStyleName: "H1",
          level: 1,
          entryStyleName: "Toc1",
          sortAlphabetically: false,
        },
      ],
    });
    expect(canonical).toEqual({
      id: "toc-canon",
      name: "목차",
      title: "목차",
      entries: [
        {
          sourceStyleName: "H1",
          level: 1,
          entryStyle: { type: "named", styleName: "Toc1" },
        },
      ],
    });
    expect("entryStyleName" in canonical.entries[0]!).toBe(false);
    expect("includeListNumbering" in canonical).toBe(false);
    expect("replaceExisting" in canonical).toBe(false);
    expect("createPdfBookmarks" in canonical).toBe(false);

    const initial: TocStyleDefinition[] = [canonical];
    const updated = { ...canonical, title: "새 목차" };
    const added = { ...canonical, id: "toc-2", name: "목차2" };
    const afterReplace = upsertTocStylePure(initial, updated);
    expect(afterReplace).toHaveLength(1);
    expect(afterReplace[0]!.title).toBe("새 목차");
    expect(initial[0]!.title).toBe("목차");

    const afterInsert = upsertTocStylePure(initial, added);
    expect(afterInsert).toHaveLength(2);
    expect(initial).toHaveLength(1);
  });
});
