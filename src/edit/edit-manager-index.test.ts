// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/components";
import { INLINE_MARKER_SENTINEL } from "@/constants";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { FontLoader } from "@/resource/font-loader";
import type { DocumentData, FrameData } from "@/types";
import { EditManager } from "./edit-manager";

const ensureJsdomShims = (): void => {
  if (!globalThis.CSS) {
    globalThis.CSS = { escape: (s: string) => s } as typeof CSS;
  }
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    clearRect: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    fillText: () => {},
    strokeText: () => {},
    measureText: () => ({ width: 10 }),
    save: () => {},
    restore: () => {},
    translate: () => {},
    scale: () => {},
    rotate: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    stroke: () => {},
    fill: () => {},
    clip: () => {},
    rect: () => {},
    setTransform: () => {},
  } as unknown as CanvasRenderingContext2D);
  const fl = FontLoader.getInstance();
  vi.spyOn(fl, "ready", "get").mockReturnValue(true);
  vi.spyOn(fl, "getParsedFont").mockReturnValue(null);
  vi.spyOn(fl, "getFontFamily").mockReturnValue("sans-serif");
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 400, 600),
  );
  if (!HTMLElement.prototype.scrollIntoView) {
    HTMLElement.prototype.scrollIntoView = () => {};
  }
  const sheetStore = new WeakMap<HTMLStyleElement, CSSStyleSheet>();
  Object.defineProperty(HTMLStyleElement.prototype, "sheet", {
    configurable: true,
    get(this: HTMLStyleElement) {
      let s = sheetStore.get(this);
      if (!s) {
        const rules: { cssText: string; style: Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string) => string } }[] = [];
        s = {
          cssRules: rules as unknown as CSSRuleList,
          insertRule: (rule: string, index = rules.length) => {
            const styleObj = new Proxy(
              { setProperty: () => {}, removeProperty: () => "" } as unknown as Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string) => string },
              { set: (target, prop, value) => { target[String(prop)] = String(value); return true; } },
            );
            rules.splice(index, 0, { cssText: rule, style: styleObj });
            return index;
          },
          deleteRule: (index: number) => {
            rules.splice(index, 1);
          },
        } as unknown as CSSStyleSheet;
        sheetStore.set(this, s);
      }
      return s;
    },
  });
};

const setupDoc = (docData: DocumentData): { docEl: LayoutDocumentElement; manager: EditManager } => {
  ensureJsdomShims();
  const docEl = new LayoutDocumentElement();
  document.body.appendChild(docEl);
  docEl.data = docData;
  docEl.layout();
  const manager = new EditManager(docEl);
  return { docEl, manager };
};

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const baseDoc = (content: FrameData): DocumentData => ({
  id: "doc-idx-em",
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: "sans-serif", fontSize: 4 },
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
      children: [content],
    },
  ],
});

describe("EditManager index operations", () => {
  it("inserts multiple occurrences in reverse offset order without shifting later offsets", () => {
    const doc = baseDoc({
      type: "frame",
      id: "f1",
      position: "absolute",
      left: 15,
      top: 15,
      width: 120,
      height: 60,
      children: {
        type: "text-frame",
        id: "tf1",
        content: ["cat and cat and cat"],
      },
    });
    const { docEl, manager } = setupDoc(doc);
    const count = manager.upsertIndexTopicAndInsertMarkersForAllOccurrences(
      { id: "tp-cat", levels: ["cat"] },
      "cat",
      { wholeWord: true, caseSensitive: true },
    );
    expect(count).toBe(3);

    const updated = docEl.data;
    expect(updated?.indexTopics?.map((t) => t.id)).toEqual(["tp-cat"]);
    expect(updated?.indexMarkers?.length).toBe(3);

    const tf = updated?.pages?.[0]?.children?.[0];
    const child = tf && tf.type === "frame" && !Array.isArray(tf.children) ? tf.children : undefined;
    const content = child && child.type === "text-frame" ? child.content : [];
    const plainWithSentinels = Array.isArray(content)
      ? content.map((c) => (typeof c === "string" ? c : c.content)).join("")
      : "";
    expect(plainWithSentinels).toBe(
      `${INLINE_MARKER_SENTINEL}cat and ${INLINE_MARKER_SENTINEL}cat and ${INLINE_MARKER_SENTINEL}cat`,
    );
  });

  it("preserves topics that own cross-references when removing unused topics", () => {
    const doc: DocumentData = {
      ...baseDoc({
        type: "frame",
        id: "f1",
        position: "absolute",
        left: 15,
        top: 15,
        width: 120,
        height: 60,
        children: { type: "text-frame", id: "tf1", content: ["본문"] },
      }),
      indexTopics: [
        { id: "tp-src", levels: ["자동차"], crossRefs: [{ type: "see", targetTopicId: "tp-dst" }] },
        { id: "tp-dst", levels: ["차량"] },
        { id: "tp-unused", levels: ["고아"] },
      ],
    };
    const { docEl, manager } = setupDoc(doc);
    expect(manager.removeUnusedIndexTopics()).toBe(true);
    expect(docEl.data?.indexTopics?.map((t) => t.id)).toEqual(["tp-src", "tp-dst"]);
  });

  it("returns false from capitalizeIndexTopics when no topic text changes", () => {
    const doc: DocumentData = {
      ...baseDoc({
        type: "frame",
        id: "f1",
        position: "absolute",
        left: 15,
        top: 15,
        width: 120,
        height: 60,
        children: { type: "text-frame", id: "tf1", content: ["본문"] },
      }),
      indexTopics: [{ id: "tp-1", levels: ["Already capitalized"] }],
    };
    const { manager } = setupDoc(doc);
    expect(manager.capitalizeIndexTopics("all")).toBe(false);
  });

  it("deletes topic, its markers, inline tokens, and incoming crossRefs atomically", () => {
    const doc: DocumentData = {
      ...baseDoc({
        type: "frame",
        id: "f1",
        position: "absolute",
        left: 15,
        top: 15,
        width: 120,
        height: 60,
        children: {
          type: "text-frame",
          id: "tf1",
          content: ["앞", { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m1"] }, "뒤"],
        },
      }),
      indexTopics: [
        { id: "tp-del", levels: ["삭제대상"] },
        { id: "tp-keep", levels: ["유지"], crossRefs: [{ type: "see", targetTopicId: "tp-del" }] },
      ],
      indexMarkers: [{ id: "m1", topicId: "tp-del", pageRangeType: "currentPage" }],
    };
    const { docEl, manager } = setupDoc(doc);
    expect(manager.deleteIndexTopic("tp-del")).toBe(true);
    expect(docEl.data?.indexTopics).toEqual([{ id: "tp-keep", levels: ["유지"] }]);
    expect(docEl.data?.indexMarkers).toBeUndefined();
    const tf = docEl.data?.pages?.[0]?.children?.[0];
    const child = tf && tf.type === "frame" && !Array.isArray(tf.children) ? tf.children : undefined;
    const content = child && child.type === "text-frame" ? child.content : [];
    const plain = Array.isArray(content)
      ? content.map((c) => (typeof c === "string" ? c : c.content)).join("")
      : "";
    expect(plain).toBe("앞뒤");
  });

  it("duplicates a topic with a new id preserving levels/sortBy/crossRefs", () => {
    const doc: DocumentData = {
      ...baseDoc({
        type: "frame",
        id: "f1",
        position: "absolute",
        left: 15,
        top: 15,
        width: 120,
        height: 60,
        children: { type: "text-frame", id: "tf1", content: ["본문"] },
      }),
      indexTopics: [
        {
          id: "tp-src",
          levels: ["동물", "고양이"],
          sortBy: ["가", "나"],
          crossRefs: [{ type: "see", targetTopicId: "tp-target" }],
        },
        { id: "tp-target", levels: ["대상"] },
      ],
    };
    const { docEl, manager } = setupDoc(doc);
    const copy = manager.duplicateIndexTopic("tp-src");
    expect(copy).not.toBeNull();
    expect(copy?.id).not.toBe("tp-src");
    expect(copy?.levels).toEqual(["동물", "고양이"]);
    expect(copy?.sortBy).toEqual(["가", "나"]);
    expect(copy?.crossRefs).toEqual([{ type: "see", targetTopicId: "tp-target" }]);
    expect((docEl.data?.indexTopics ?? []).some((t) => t.id === copy?.id)).toBe(true);
  });

  it("sets indexSortMode with omit-when-default and imports topics", () => {
    const doc = baseDoc({
      type: "frame",
      id: "f1",
      position: "absolute",
      left: 15,
      top: 15,
      width: 120,
      height: 60,
      children: { type: "text-frame", id: "tf1", content: ["본문"] },
    });
    const { docEl, manager } = setupDoc(doc);
    expect(manager.setIndexSortMode("consonantPlusVowel")).toBe(true);
    expect(docEl.data?.indexSortMode).toBe("consonantPlusVowel");
    expect(manager.setIndexSortMode("consonant")).toBe(true);
    expect(docEl.data?.indexSortMode).toBeUndefined();

    expect(manager.importIndexTopics([{ id: "ext-1", levels: ["임포트"] }])).toBe(true);
    expect(docEl.data?.indexTopics?.some((t) => t.levels[0] === "임포트")).toBe(true);
  });

  it("navigates to marker location via goToIndexMarker", () => {
    const doc: DocumentData = {
      ...baseDoc({
        type: "frame",
        id: "f1",
        position: "absolute",
        left: 15,
        top: 15,
        width: 120,
        height: 60,
        children: {
          type: "text-frame",
          id: "tf1",
          content: ["가나다", { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m1"] }, "라"],
        },
      }),
      indexTopics: [{ id: "tp1", levels: ["주제"] }],
      indexMarkers: [{ id: "m1", topicId: "tp1", pageRangeType: "currentPage" }],
    };
    const { manager } = setupDoc(doc);
    const focusSpy = vi.spyOn(manager, "focusTextFrame");
    expect(manager.goToIndexMarker("m1")).toBe(true);
    expect(focusSpy).toHaveBeenCalledWith(expect.anything(), { cursorOffset: 3 });
    expect(manager.goToIndexMarker("nonexistent")).toBe(false);
  });

  it("reads focusedSelectionText stripping zero-width markers and returns empty when collapsed", () => {
    const doc = baseDoc({
      type: "frame",
      id: "f1",
      position: "absolute",
      left: 15,
      top: 15,
      width: 120,
      height: 60,
      children: {
        type: "text-frame",
        id: "tf1",
        content: ["가", { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m1"] }, "나다"],
      },
    });
    const { docEl, manager } = setupDoc(doc);
    expect(manager.focusedSelectionText).toBe("");

    const tfEl = docEl.querySelector("#tf1") as { engine?: { plainText?: string } } | null;
    vi.spyOn(manager, "focusedTextFrame", "get").mockReturnValue(
      (tfEl ?? { engine: { plainText: `가${INLINE_MARKER_SENTINEL}나다` } }) as never,
    );
    vi.spyOn(manager, "selection", "get").mockReturnValue({
      normalized: () => ({
        start: { textOffset: 0 },
        end: { textOffset: 4 },
      }),
    } as never);
    expect(manager.focusedSelectionText).toBe("가나다");
  });

  it("resolves threaded page texts and overset status via live host engine", () => {
    const doc: DocumentData = {
      ...baseDoc({
        type: "frame",
        id: "f1",
        position: "absolute",
        left: 15,
        top: 15,
        width: 120,
        height: 60,
        children: { type: "text-frame", id: "tf-1" },
      }),
      indexTopics: [{ id: "tp1", levels: ["주제"] }],
      indexMarkers: [
        { id: "m-p2", topicId: "tp1", pageRangeType: "currentPage" },
        { id: "m-over", topicId: "tp1", pageRangeType: "currentPage" },
      ],
      stories: [
        {
          id: "s1",
          textFrameIds: ["tf-1", "tf-2"],
          content: [
            "본문1\n",
            { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m-p2"] },
            " 본문2 ",
            { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m-over"] },
          ],
        },
      ],
    };
    doc.pages?.push({
      id: "p2",
      pageNumber: 2,
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      children: [
        {
          type: "frame",
          id: "f2",
          position: "absolute",
          left: 15,
          top: 15,
          width: 120,
          height: 60,
          children: { type: "text-frame", id: "tf-2" },
        },
      ],
    });

    const { docEl, manager } = setupDoc(doc);
    vi.spyOn(docEl, "engine", "get").mockReturnValue({
      ensureCommitted: () => doc,
      pageEngines: [
        {
          findEngineById: (id: string) =>
            id === "tf-1"
              ? {
                  contentFrom: 0,
                  overflowContentFrom: 3,
                  columnContents: [[{ blockIndex: 0, isOverflow: false }]],
                }
              : undefined,
        },
        {
          findEngineById: (id: string) =>
            id === "tf-2"
              ? {
                  contentFrom: 3,
                  overflowContentFrom: 10,
                  columnContents: [[{ blockIndex: 1, isOverflow: false }]],
                }
              : undefined,
        },
      ],
    } as never);

    const texts = manager.resolveIndexMarkerPageTexts(doc);
    expect(texts.get("m-p2")).toBe("2");

    const statuses = manager.resolveIndexMarkerStatuses(doc);
    expect(statuses.get("m-p2")).toBe("ok");
    expect(statuses.get("m-over")).toBe("overset");
  });
});
