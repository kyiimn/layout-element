import { describe, expect, it } from "vitest";
import { type DocumentData, type ListStyleConfig } from "@/types";
import { normalizeDocumentData } from "./document-normalize";
import { computeBlockListMarkersWithState } from "./list-numbering";
import { DocumentEngine } from "./document-engine";
import { PageEngine } from "./page-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { TextFrameEngine } from "./text-frame-engine";

const buildDocEngine = (docData: DocumentData): DocumentEngine => {
  const fontLoader = FontLoaderEngineImpl.create();
  const colorRegistry = ColorRegistryEngineImpl.create();
  const docEngine = DocumentEngine.create(docData, fontLoader, colorRegistry);
  const pageEngines = (docData.pages ?? []).map((p) => {
    const pe = PageEngine.create(p, fontLoader, colorRegistry);
    pe.layout(p.children);
    return pe;
  });
  docEngine.adoptPageEngines(pageEngines);
  docEngine.layout();
  return docEngine;
};

describe("Phase 1: Define Lists (listName) & DocumentEngine cross-frame propagation", () => {
  it("keeps independent counters per listName across plain paragraphs, bullets, and other lists", () => {
    const styles: (ListStyleConfig | undefined)[] = [
      { type: "decimal", listName: "figure", format: "그림 {n}." },
      undefined,
      { type: "bullet" },
      { type: "decimal", listName: "table", format: "표 {n}." },
      { type: "decimal", listName: "figure", format: "그림 {n}." },
      { type: "decimal" }, // 익명 목록
      { type: "decimal", listName: "figure", format: "그림 {n}." },
      { type: "decimal", listName: "table", format: "표 {n}." },
      { type: "decimal" }, // 명명 목록/일반 문단 개입 후 익명 목록은 1부터 재시작
    ];

    const { markers, finalNamedStates } = computeBlockListMarkersWithState(
      styles.length,
      (i) => styles[i],
    );

    expect(markers.map((m) => m?.text)).toEqual([
      "그림 1.",
      undefined,
      "•",
      "표 1.",
      "그림 2.",
      "1.",
      "그림 3.",
      "표 2.",
      "1.",
    ]);
    expect(finalNamedStates.get("figure")?.counters).toEqual([3]);
    expect(finalNamedStates.get("table")?.counters).toEqual([2]);
  });

  it("propagates listName counters across non-threaded and threaded frames across pages", () => {
    const docData: DocumentData = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      lists: [{ name: "figure" }],
      pages: [
        {
          id: "p1",
          width: 210,
          height: 297,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.2 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "f1",
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 40,
              children: {
                type: "text-frame",
                id: "tf1",
                content: "첫번째 그림\n일반 본문",
                paragraphs: [
                  { paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", listName: "figure", format: "그림 {n}." } } },
                  {},
                ],
              },
            },
          ],
        },
        {
          id: "p2",
          width: 210,
          height: 297,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.2 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "f2",
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 40,
              children: {
                type: "text-frame",
                id: "tf2",
                content: "두번째 그림",
                paragraphs: [
                  { paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", listName: "figure", format: "그림 {n}." } } },
                ],
              },
            },
          ],
        },
        {
          id: "p3",
          width: 210,
          height: 297,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.2 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "f3",
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 40,
              children: {
                type: "text-frame",
                id: "tf3",
                content: "",
                paragraphs: [],
              },
            },
          ],
        },
      ],
      stories: [
        {
          id: "s1",
          textFrameIds: ["tf3"],
          content: "세번째 그림\n네번째 그림",
          paragraphs: [
            { paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", listName: "figure", format: "그림 {n}." } } },
            { paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", listName: "figure", format: "그림 {n}." } } },
          ],
        },
      ],
    };

    const docEngine = buildDocEngine(docData);

    const tf1 = docEngine.findEngineById("tf1") as TextFrameEngine;
    const tf2 = docEngine.findEngineById("tf2") as TextFrameEngine;
    const tf3 = docEngine.findEngineById("tf3") as TextFrameEngine;

    expect(tf1.columnContents[0]![0]!.listMarker?.text).toBe("그림 1.");
    expect(tf2.columnContents[0]![0]!.listMarker?.text).toBe("그림 2.");
    expect(tf3.columnContents[0]![0]!.listMarker?.text).toBe("그림 3.");
    expect(tf3.columnContents[0]![1]!.listMarker?.text).toBe("그림 4.");

    // 앞 프레임에 그림 항목을 추가하고 resolveDocumentListCounters 호출 시 뒤 프레임이 즉시 갱신된다
    tf1.textContent = "첫번째 그림\n추가 그림";
    tf1.paragraphs = [
      { paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", listName: "figure", format: "그림 {n}." } } },
      { paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", listName: "figure", format: "그림 {n}." } } },
    ];
    tf1.layoutText();
    expect(docEngine.resolveDocumentListCounters()).toBe(true);
    expect(tf2.columnContents[0]![0]!.listMarker?.text).toBe("그림 3.");
    expect(tf3.columnContents[0]![0]!.listMarker?.text).toBe("그림 4.");
    expect(tf3.columnContents[0]![1]!.listMarker?.text).toBe("그림 5.");
  });

  it("respects continueAcrossStories: false and continueAcrossPages: false", () => {
    const makeDoc = (opts: { continueAcrossStories?: boolean; continueAcrossPages?: boolean }): DocumentData => ({
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      lists: [{ name: "sec", ...opts }],
      pages: [
        {
          id: "p1",
          width: 210,
          height: 297,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.2 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "f1a",
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 20,
              children: {
                type: "text-frame",
                id: "tf1a",
                content: "A",
                paragraphs: [{ paragraphStyle: { listStyle: { type: "decimal", listName: "sec" } } }],
              },
            },
            {
              type: "frame",
              id: "f1b",
              position: "absolute",
              left: 10,
              top: 40,
              width: 80,
              height: 20,
              children: {
                type: "text-frame",
                id: "tf1b",
                content: "B",
                paragraphs: [{ paragraphStyle: { listStyle: { type: "decimal", listName: "sec" } } }],
              },
            },
          ],
        },
        {
          id: "p2",
          width: 210,
          height: 297,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.2 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "f2",
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 20,
              children: {
                type: "text-frame",
                id: "tf2",
                content: "C",
                paragraphs: [{ paragraphStyle: { listStyle: { type: "decimal", listName: "sec" } } }],
              },
            },
          ],
        },
      ],
    });

    const dNoStory = buildDocEngine(makeDoc({ continueAcrossStories: false }));
    expect((dNoStory.findEngineById("tf1a") as TextFrameEngine).columnContents[0]![0]!.listMarker?.text).toBe("1.");
    expect((dNoStory.findEngineById("tf1b") as TextFrameEngine).columnContents[0]![0]!.listMarker?.text).toBe("1.");
    expect((dNoStory.findEngineById("tf2") as TextFrameEngine).columnContents[0]![0]!.listMarker?.text).toBe("1.");

    const dNoPage = buildDocEngine(makeDoc({ continueAcrossPages: false }));
    expect((dNoPage.findEngineById("tf1a") as TextFrameEngine).columnContents[0]![0]!.listMarker?.text).toBe("1.");
    expect((dNoPage.findEngineById("tf1b") as TextFrameEngine).columnContents[0]![0]!.listMarker?.text).toBe("2.");
    expect((dNoPage.findEngineById("tf2") as TextFrameEngine).columnContents[0]![0]!.listMarker?.text).toBe("1.");
  });

  it("detects listName from frame-level styleName even when paragraphs is omitted", () => {
    const docData: DocumentData = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      styles: [
        {
          name: "그림 캡션",
          paragraphStyle: { listStyle: { type: "decimal", listName: "figure", format: "그림 {n}." } },
        },
      ],
      pages: [
        {
          id: "p1",
          width: 210,
          height: 297,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.2 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "f1",
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 40,
              children: {
                type: "text-frame",
                id: "tf1",
                styleName: "그림 캡션",
                content: "첫번째",
              },
            },
          ],
        },
        {
          id: "p2",
          width: 210,
          height: 297,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.2 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "f2",
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 40,
              children: {
                type: "text-frame",
                id: "tf2",
                styleName: "그림 캡션",
                content: "두번째",
              },
            },
          ],
        },
      ],
    };

    const docEngine = buildDocEngine(docData);
    const tf1 = docEngine.findEngineById("tf1") as TextFrameEngine;
    const tf2 = docEngine.findEngineById("tf2") as TextFrameEngine;

    expect(tf1.getUsedListNames()).toEqual(new Set(["figure"]));
    expect(tf1.columnContents[0]![0]!.listMarker?.text).toBe("그림 1.");
    expect(tf2.columnContents[0]![0]!.listMarker?.text).toBe("그림 2.");
  });

  it("preserves byte-identical normalization, layout input hash, and prefix hash when listName/lists are unused", () => {
    const rawDoc: DocumentData = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      lists: [],
      pages: [
        {
          id: "p1",
          width: 210,
          height: 297,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.2 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "f1",
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 40,
              children: {
                type: "text-frame",
                id: "tf1",
                content: "항목 1\n항목 2",
                paragraphs: [
                  { paragraphStyle: { listStyle: { type: "decimal", listName: "   " } } },
                  { paragraphStyle: { listStyle: { type: "decimal" } } },
                ],
              },
            },
          ],
        },
      ],
    };

    const normalized = normalizeDocumentData(rawDoc);
    expect("lists" in normalized).toBe(false);

    const docEngine = buildDocEngine(normalized);
    const tf1 = docEngine.findEngineById("tf1") as TextFrameEngine;
    expect(tf1.getUsedListNames().size).toBe(0);
    expect(tf1.columnContents[0]![0]!.listMarker?.text).toBe("1.");
    expect(tf1.columnContents[0]![1]!.listMarker?.text).toBe("2.");

    const hashA = (tf1 as unknown as { _computeLayoutInputHash: () => string })._computeLayoutInputHash();
    const prefixA = (tf1 as unknown as { _computePrefixHash: () => string })._computePrefixHash();
    expect(hashA).not.toContain("lseed:");
    expect(prefixA).not.toContain("lseed:");
    expect(tf1.setExternalListSeeds(new Map([["other", { counters: [5], levelTypes: ["decimal"], prevLevel: 0 }]]))).toBe(false);
  });

  it("propagates listName across a multi-frame threaded story spanning pages and subsequent standalone frames", () => {
    const docData: DocumentData = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      lists: [{ name: "fig" }],
      pages: [
        {
          id: "p1",
          width: 210,
          height: 297,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.2 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "f_before",
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 20,
              children: {
                type: "text-frame",
                id: "tf_before",
                content: "사전",
                paragraphs: [{ paragraphStyle: { listStyle: { type: "decimal", listName: "fig", format: "그림 {n}." } } }],
              },
            },
            {
              type: "frame",
              id: "f_s1",
              position: "absolute",
              left: 10,
              top: 40,
              width: 80,
              height: 6,
              children: {
                type: "text-frame",
                id: "tf_s1",
                content: "",
                paragraphs: [],
              },
            },
          ],
        },
        {
          id: "p2",
          width: 210,
          height: 297,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.2 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "f_s2",
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 40,
              children: {
                type: "text-frame",
                id: "tf_s2",
                content: "",
                paragraphs: [],
              },
            },
            {
              type: "frame",
              id: "f_after",
              position: "absolute",
              left: 10,
              top: 60,
              width: 80,
              height: 20,
              children: {
                type: "text-frame",
                id: "tf_after",
                content: "사후",
                paragraphs: [{ paragraphStyle: { listStyle: { type: "decimal", listName: "fig", format: "그림 {n}." } } }],
              },
            },
          ],
        },
      ],
      stories: [
        {
          id: "s_multi",
          textFrameIds: ["tf_s1", "tf_s2"],
          content: "스레드1\n스레드2",
          paragraphs: [
            { paragraphStyle: { listStyle: { type: "decimal", listName: "fig", format: "그림 {n}." } } },
            { paragraphStyle: { listStyle: { type: "decimal", listName: "fig", format: "그림 {n}." } } },
          ],
        },
      ],
    };

    const docEngine = buildDocEngine(docData);
    const tfBefore = docEngine.findEngineById("tf_before") as TextFrameEngine;
    const tfS1 = docEngine.findEngineById("tf_s1") as TextFrameEngine;
    const tfS2 = docEngine.findEngineById("tf_s2") as TextFrameEngine;
    const tfAfter = docEngine.findEngineById("tf_after") as TextFrameEngine;

    expect(tfBefore.columnContents[0]![0]!.listMarker?.text).toBe("그림 1.");
    expect(tfS1.columnContents[0]![0]!.listMarker?.text).toBe("그림 2.");
    expect(tfS2.columnContents[0]![0]!.listMarker?.text).toBe("그림 3.");
    expect(tfAfter.columnContents[0]![0]!.listMarker?.text).toBe("그림 4.");
  });
});
