import { describe, expect, it } from "vitest";
import { NORMAL_TAB_CHAR } from "@/constants";
import type { DocumentData } from "@/types";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { DocumentEngine } from "./document-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { PageEngine } from "./page-engine";
import {
  buildTocStoryPayload,
  collectTocEntries,
  generateOrUpdateToc,
  isTocOutOfDate,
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

const buildDocForToc = (): DocumentData => ({
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: "sans-serif", fontSize: 5 },
  styles: [
    { name: "H1", type: "paragraph", textStyle: { fontSize: 6, fontWeight: 700 } },
    { name: "H2", type: "paragraph", textStyle: { fontSize: 5, fontWeight: 600 } },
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

describe("toc-engine", () => {
  it("collects threaded story headings with exact laid-out page numbers and sorts alphabetical runs", () => {
    const doc = buildDocForToc();
    const engine = createAndLayoutDocEngine(doc);
    const entries = collectTocEntries(doc, doc.tocStyles![0]!, engine);

    expect(entries.map((e) => `${e.text}:${e.pageNumber}`)).toEqual([
      "서론:1",
      "가. 첫째 절:2",
      "나. 둘째 절:2",
      "다. 셋째 절:2",
    ]);
  });

  it("builds payload with before/after/none, creates text anchors, and detects outOfDate", () => {
    const doc = buildDocForToc();
    const engine = createAndLayoutDocEngine(doc);

    const payload = buildTocStoryPayload(doc, doc.tocStyles![0]!, engine);
    expect(payload.content[0]).toBe("목차");
    expect(payload.content).toContain(NORMAL_TAB_CHAR);
    expect(payload.content).toContain(" - ");

    const noneStyle: NonNullable<typeof doc.tocStyles>[number] = {
      id: "toc-none",
      name: "번호 없음",
      title: "목차",
      entries: [{ sourceStyleName: "H1", level: 1, pageNumberPosition: "none" }],
    };
    const nonePayload = buildTocStoryPayload(doc, noneStyle, engine);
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
});
