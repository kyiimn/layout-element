import { describe, expect, it } from "vitest";
import { INLINE_MARKER_SENTINEL } from "@/constants";
import type { DocumentData } from "@/types";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { DocumentEngine } from "./document-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { PageEngine } from "./page-engine";
import { compareIndexStrings, compareIndexTopics, resolveIndexSectionHeading } from "./index-collator";
import { buildIndexStoryPayload, generateOrUpdateIndex, mergePageRanges, needsIndexPlacement, resolveIndexMarkerPageTexts } from "./index-engine";

describe("index-collator & index-engine", () => {
  it("resolves Korean initial consonant, English, number, and symbol sections", () => {
    expect(resolveIndexSectionHeading("각주")).toBe("ㄱ");
    expect(resolveIndexSectionHeading("한글")).toBe("ㅎ");
    expect(resolveIndexSectionHeading("typography")).toBe("T");
    expect(resolveIndexSectionHeading("42px")).toBe("숫자");
    expect(resolveIndexSectionHeading("@mention")).toBe("기호");

    const sorted = [
      { id: "t2", levels: ["B"] as [string] },
      { id: "t1", levels: ["가나다"] as [string], sortBy: ["하"] as [string] },
      { id: "t3", levels: ["각주"] as [string] },
    ].sort(compareIndexTopics);
    expect(sorted.map((t) => t.id)).toEqual(["t3", "t1", "t2"]);
  });

  it("merges contiguous and duplicate page ranges while preserving distinct style overrides", () => {
    const eff = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
    const merged = mergePageRanges(
      [
        { startPageIdx: 9, endPageIdx: 11 }, // 10-12
        { startPageIdx: 14, endPageIdx: 15 }, // 15-16
        { startPageIdx: 15, endPageIdx: 15 }, // 16 (dup)
      ],
      eff,
    );
    expect(merged.map((m) => m.text)).toEqual(["10–12", "15–16"]);

    const withOverride = mergePageRanges(
      [
        { startPageIdx: 0, endPageIdx: 0 },
        { startPageIdx: 1, endPageIdx: 1, styleOverride: "BoldNum" },
      ],
      eff,
    );
    expect(withOverride).toEqual([
      { startNum: 1, endNum: 1, text: "1" },
      { startNum: 2, endNum: 2, text: "2", styleOverride: "BoldNum" },
    ]);
  });

  it("handles all 8 pageRangeTypes, nested/run-in formats, and crossRefs", () => {
    const doc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      indexTopics: [
        { id: "tp-1", levels: ["각주"], crossRefs: [{ type: "seeAlso", targetTopicId: "tp-2" }] },
        { id: "tp-2", levels: ["미주"] },
        { id: "tp-3", levels: ["미주", "연속 번호"] },
        { id: "tp-sup", levels: ["숨김"], crossRefs: [{ type: "see", targetTopicId: "tp-1" }] },
      ],
      indexMarkers: [
        { id: "m-cur", topicId: "tp-1", pageRangeType: "currentPage" },
        { id: "m-doc", topicId: "tp-2", pageRangeType: "toEndOfDocument" },
        { id: "m-pages", topicId: "tp-3", pageRangeType: "forNextPages", pageRangeCount: 1 },
        { id: "m-sup", topicId: "tp-sup", pageRangeType: "suppressPageNumber" },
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
                  "첫 페이지",
                  { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m-cur", "m-sup"] },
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
              left: 10,
              top: 10,
              width: 80,
              height: 80,
              children: {
                type: "text-frame",
                id: "tf2",
                content: [
                  "둘째 페이지",
                  { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m-doc", "m-pages"] },
                ],
              },
            },
          ],
        },
        {
          id: "p3",
          pageNumber: 3,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [],
        },
      ],
    };

    const nested = buildIndexStoryPayload(doc, {
      title: "색인",
      format: "nested",
      includeSectionHeadings: true,
    });
    const nestedPlain = nested.content.map((c) => (typeof c === "string" ? c : c.content)).join("");
    expect(nestedPlain).toContain("ㄱ\n각주  1. 함께 보기: 미주");
    expect(nestedPlain).toContain("ㅁ\n미주  2–3\n연속 번호  2–3");
    expect(nestedPlain).toContain("ㅅ\n숨김. 참고: 각주");

    const runIn = buildIndexStoryPayload(doc, {
      title: "색인",
      format: "run-in",
      includeSectionHeadings: false,
    });
    const runInPlain = runIn.content.map((c) => (typeof c === "string" ? c : c.content)).join("");
    expect(runInPlain).toContain("미주  2–3; 연속 번호  2–3");
  });

  it("resolves toNextStyleChange, toNextUseOfStyle, forNextParagraphs, and toEndOfStory across threaded pages", () => {
    const doc: DocumentData = {
      id: "doc-ranges",
      width: 100,
      height: 40,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.5 },
      textStyle: { fontSize: 8 },
      indexTopics: [
        { id: "t-style-change", levels: ["스타일변경"] },
        { id: "t-next-use", levels: ["다음사용"] },
        { id: "t-next-paras", levels: ["다음문단"] },
        { id: "t-end-story", levels: ["스토리끝"] },
      ],
      indexMarkers: [
        { id: "m-sc", topicId: "t-style-change", pageRangeType: "toNextStyleChange" },
        { id: "m-nu", topicId: "t-next-use", pageRangeType: "toNextUseOfStyle", pageRangeStyleName: "Target" },
        { id: "m-np", topicId: "t-next-paras", pageRangeType: "forNextParagraphs", pageRangeCount: 2 },
        { id: "m-es", topicId: "t-end-story", pageRangeType: "toEndOfStory" },
      ],
      stories: [
        {
          id: "s1",
          textFrameIds: ["tf1", "tf2", "tf3", "tf4", "tf5"],
          paragraphs: [
            { styleName: "Body" },
            { styleName: "Body" },
            { styleName: "Heading" },
            { styleName: "Target" },
            { styleName: "Body" },
          ],
          content: [
            { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m-sc", "m-nu", "m-np", "m-es"] },
            "본문1\n",
            "본문2\n",
            "다른스타일\n",
            "타겟스타일\n",
            "끝문단",
          ],
        },
      ],
      pages: [1, 2, 3, 4, 5].map((num) => ({
        id: `p${num}`,
        pageNumber: num,
        width: 100,
        height: 40,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.5 },
        textStyle: { fontSize: 8 },
        children: [
          {
            type: "frame" as const,
            id: `f${num}`,
            position: "absolute" as const,
            left: 10,
            top: 5,
            width: 80,
            height: 15,
            children: {
              type: "text-frame" as const,
              id: `tf${num}`,
              storyId: "s1",
              ...(num > 1 ? { prevFrameId: `tf${num - 1}` } : {}),
              ...(num < 5 ? { nextFrameId: `tf${num + 1}` } : {}),
            },
          },
        ],
      })),
    };

    const fl = FontLoaderEngineImpl.create();
    const cr = ColorRegistryEngineImpl.create();
    const docEngine = DocumentEngine.create(doc, fl, cr);
    const pageEngines = (doc.pages ?? []).map((p) => {
      const pe = PageEngine.create(p, fl, cr);
      pe.layout(p.children);
      return pe;
    });
    docEngine.adoptPageEngines(pageEngines);
    docEngine.layout();

    const payload = buildIndexStoryPayload(doc, {
      title: "색인",
      format: "nested",
      includeSectionHeadings: false,
    }, docEngine);
    const plain = payload.content.map((c) => (typeof c === "string" ? c : c.content)).join("");
    expect(plain).toContain("다음문단  1–3");
    expect(plain).toContain("다음사용  1–3");
    expect(plain).toContain("스타일변경  1–2");
    expect(plain).toContain("스토리끝  1–5");
  });

  it("synthesizes missing parent headings and emits empty sections when includeEmptySections is true", () => {
    const doc: DocumentData = {
      id: "doc-empty-sec",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      indexTopics: [
        { id: "tp-sub", levels: ["과일", "사과"] },
        { id: "tp-unused", levels: ["사용안함"] },
      ],
      indexMarkers: [
        { id: "m-sub", topicId: "tp-sub", pageRangeType: "currentPage" },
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
              id: "f1",
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 80,
              children: {
                type: "text-frame",
                id: "tf1",
                content: ["본문", { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m-sub"] }],
              },
            },
          ],
        },
      ],
    };

    const payload = buildIndexStoryPayload(doc, {
      title: "색인",
      format: "nested",
      includeSectionHeadings: true,
      includeEmptySections: true,
    });
    const plain = payload.content.map((c) => (typeof c === "string" ? c : c.content)).join("");
    expect(plain).toContain("ㄱ\n과일\n사과  1");
    expect(plain).toContain("\nㄴ\nㄷ\n");
    expect(plain).toContain("\nZ");
    expect(plain).not.toContain("사용안함");
  });

  describe("index missing cross-ref target", () => {
    it("omits dangling cross-references instead of printing raw topic ids", () => {
      const doc: DocumentData = {
        width: 100,
        height: 100,
        columns: 1,
        gap: 0,
        paragraphStyle: {},
        textStyle: {},
        indexTopics: [
          { id: "tp-1", levels: ["항목"], crossRefs: [{ type: "see", targetTopicId: "tp-deleted" }] },
          { id: "__synthetic__", levels: ["대상 항목"] },
        ],
        indexMarkers: [{ id: "m-1", topicId: "tp-1", pageRangeType: "currentPage" }],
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
                  content: ["본문", { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m-1"] }],
                },
              },
            ],
          },
        ],
      };

      const payload = buildIndexStoryPayload(doc, { title: "색인", format: "nested", includeSectionHeadings: false });
      const text = payload.content.map((c) => (typeof c === "string" ? c : c.content)).join("");
      expect(text).toContain("항목");
      expect(text).not.toContain("tp-deleted");
    });
  });

  it("resolves toEndOfSection to the last page of the same effective section", () => {
    const doc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      indexTopics: [{ id: "tp-sec", levels: ["섹션범위"] }],
      indexMarkers: [{ id: "m-sec", topicId: "tp-sec", pageRangeType: "toEndOfSection" }],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          sectionName: "A",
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
                content: ["본문", { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m-sec"] }],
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
          children: [],
        },
        {
          id: "p3",
          pageNumber: 3,
          sectionName: "B",
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [],
        },
      ],
    };

    const payload = buildIndexStoryPayload(doc, {
      title: "색인",
      format: "nested",
      includeSectionHeadings: false,
    });
    const plain = payload.content.map((c) => (typeof c === "string" ? c : c.content)).join("");
    expect(plain).toContain("섹션범위  1–2");
  });

  it("resolves seeAlsoAuto (with/without page refs) and custom cross-ref labels at generation time", () => {
    const doc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      indexTopics: [
        { id: "tp-withref", levels: ["참조있음"], crossRefs: [{ type: "seeAlsoAuto", targetTopicId: "tp-target" }] },
        { id: "tp-noref", levels: ["참조없음"], crossRefs: [{ type: "seeAlsoAuto", targetTopicId: "tp-target" }] },
        { id: "tp-custom", levels: ["사용자정의"], crossRefs: [{ type: "custom", targetTopicId: "tp-target", label: "직접 참조: " }] },
        { id: "tp-target", levels: ["대상"] },
      ],
      indexMarkers: [{ id: "m-ref", topicId: "tp-withref", pageRangeType: "currentPage" }],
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
                content: ["본문", { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m-ref"] }],
              },
            },
          ],
        },
      ],
    };

    const payload = buildIndexStoryPayload(doc, {
      title: "색인",
      format: "nested",
      includeSectionHeadings: false,
    });
    const plain = payload.content.map((c) => (typeof c === "string" ? c : c.content)).join("");
    expect(plain).toContain("참조있음  1. 함께 보기: 대상");
    expect(plain).toContain("참조없음. 참고: 대상");
    expect(plain).toContain("사용자정의. 직접 참조: 대상");
  });

  it("supports Korean consonant vs consonantPlusVowel section modes with byte-identical default", () => {
    expect(resolveIndexSectionHeading("강남")).toBe("ㄱ");
    expect(resolveIndexSectionHeading("강남", "consonant")).toBe("ㄱ");
    expect(resolveIndexSectionHeading("강남", "consonantPlusVowel")).toBe("가");
    expect(resolveIndexSectionHeading("고구려", "consonantPlusVowel")).toBe("고");

    expect(compareIndexStrings("강남", "나비", "consonant")).toBeLessThan(0);
    expect(compareIndexStrings("강남", "나비", "consonantPlusVowel")).toBeLessThan(0);

    const topics = [
      { id: "t-go", levels: ["고구려"] as [string] },
      { id: "t-ga", levels: ["강남"] as [string] },
      { id: "t-na", levels: ["나비"] as [string] },
    ];
    expect(topics.sort((a, b) => compareIndexTopics(a, b, "consonant")).map((t) => t.id)).toEqual(["t-ga", "t-go", "t-na"]);
  });

  it("creates a new index story when replaceExisting is false, replacing otherwise", () => {
    const base: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      indexTopics: [
        { id: "tp-a", levels: ["주제"], crossRefs: [{ type: "see", targetTopicId: "tp-b" }] },
        { id: "tp-b", levels: ["대상"] },
      ],
      pages: [],
    };

    expect(needsIndexPlacement(base, {})).toBe(true);
    expect(needsIndexPlacement(base, { replaceExisting: false })).toBe(true);

    const first = generateOrUpdateIndex(base, {
      title: "색인",
      format: "nested",
      includeSectionHeadings: false,
      replaceExisting: false,
    });
    const firstIndex = (first.doc.stories ?? []).filter((s) => s.role === "index");
    expect(firstIndex).toHaveLength(1);
    expect(needsIndexPlacement(first.doc, {})).toBe(false);
    expect(needsIndexPlacement(first.doc, { replaceExisting: false })).toBe(true);

    const second = generateOrUpdateIndex(first.doc, {
      title: "색인",
      format: "nested",
      includeSectionHeadings: false,
      replaceExisting: false,
    });
    const secondIndex = (second.doc.stories ?? []).filter((s) => s.role === "index");
    expect(secondIndex).toHaveLength(2);
    expect(secondIndex[0]?.id).not.toBe(secondIndex[1]?.id);

    const replaced = generateOrUpdateIndex(second.doc, {
      title: "색인",
      format: "nested",
      includeSectionHeadings: false,
    });
    const replacedIndex = (replaced.doc.stories ?? []).filter((s) => s.role === "index");
    expect(replacedIndex).toHaveLength(2);
    expect(replacedIndex[0]?.id).toBe(secondIndex[0]?.id);
  });

  it("includes hidden-frame markers only when includeHiddenEntries is true", () => {
    const doc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      indexTopics: [{ id: "tp-h", levels: ["숨김항목"] }],
      indexMarkers: [{ id: "m-h", topicId: "tp-h", pageRangeType: "currentPage" }],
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
              visible: false,
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 80,
              children: {
                type: "text-frame",
                id: "tf1",
                content: ["본문", { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m-h"] }],
              },
            },
          ],
        },
      ],
    };

    const excluded = buildIndexStoryPayload(doc, {
      title: "색인",
      format: "nested",
      includeSectionHeadings: false,
    });
    const excludedPlain = excluded.content.map((c) => (typeof c === "string" ? c : c.content)).join("");
    expect(excludedPlain).not.toContain("숨김항목");

    const included = buildIndexStoryPayload(doc, {
      title: "색인",
      format: "nested",
      includeSectionHeadings: false,
      includeHiddenEntries: true,
    });
    const includedPlain = included.content.map((c) => (typeof c === "string" ? c : c.content)).join("");
    expect(includedPlain).toContain("숨김항목  1");
  });

  it("resolves seeAlsoAuto as '참고: ' when only suppressPageNumber marker exists", () => {
    const doc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      indexTopics: [
        { id: "tp-s", levels: ["숨김번호"], crossRefs: [{ type: "seeAlsoAuto", targetTopicId: "tp-t" }] },
        { id: "tp-t", levels: ["대상"] },
      ],
      indexMarkers: [{ id: "m-sup", topicId: "tp-s", pageRangeType: "suppressPageNumber" }],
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
                content: ["본문", { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m-sup"] }],
              },
            },
          ],
        },
      ],
    };
    const payload = buildIndexStoryPayload(doc, {
      title: "색인",
      format: "nested",
      includeSectionHeadings: false,
    });
    const plain = payload.content.map((c) => (typeof c === "string" ? c : c.content)).join("");
    expect(plain).toContain("숨김번호. 참고: 대상");
  });

  it("resolves actual page number text per marker", () => {
    const doc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      indexTopics: [
        { id: "tp-cur", levels: ["현재"] },
        { id: "tp-doc", levels: ["문서"] },
        { id: "tp-sup", levels: ["숨김번호"] },
      ],
      indexMarkers: [
        { id: "m-cur", topicId: "tp-cur", pageRangeType: "currentPage" },
        { id: "m-doc", topicId: "tp-doc", pageRangeType: "toEndOfDocument" },
        { id: "m-sup", topicId: "tp-sup", pageRangeType: "suppressPageNumber" },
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
              id: "f1",
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 80,
              children: {
                type: "text-frame",
                id: "tf1",
                content: ["본문", { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m-cur", "m-sup"] }],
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
              left: 10,
              top: 10,
              width: 80,
              height: 80,
              children: {
                type: "text-frame",
                id: "tf2",
                content: ["본문", { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m-doc"] }],
              },
            },
          ],
        },
        {
          id: "p3",
          pageNumber: 3,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [],
        },
      ],
    };

    const texts = resolveIndexMarkerPageTexts(doc);
    expect(texts.get("m-cur")).toBe("1");
    expect(texts.get("m-doc")).toBe("2–3");
    expect(texts.get("m-sup")).toBe("");
  });

  it("resolves seeAlsoAuto to See also when a subentry exists without direct page refs", () => {
    const doc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      indexTopics: [
        { id: "tp-parent", levels: ["동물"], crossRefs: [{ type: "seeAlsoAuto", targetTopicId: "tp-target" }] },
        { id: "tp-child", levels: ["동물", "고양이"] },
        { id: "tp-target", levels: ["대상"] },
      ],
      indexMarkers: [{ id: "m-child", topicId: "tp-child", pageRangeType: "currentPage" }],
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
                content: ["본문", { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m-child"] }],
              },
            },
          ],
        },
      ],
    };

    const payload = buildIndexStoryPayload(doc, {
      title: "색인",
      format: "nested",
      includeSectionHeadings: false,
    });
    const plain = payload.content.map((c) => (typeof c === "string" ? c : c.content)).join("");
    expect(plain).toContain("함께 보기: 대상");
  });
});
