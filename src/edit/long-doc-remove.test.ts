// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { EditManager } from "./edit-manager";
import { ColorRegistry } from "@/resource/color-registry";
import type { DocumentData, ParagraphBlockStyle, TextInlineData } from "@/types";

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
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 400, 600),
  );
  const sheetStore = new WeakMap<HTMLStyleElement, CSSStyleSheet>();
  Object.defineProperty(HTMLStyleElement.prototype, "sheet", {
    configurable: true,
    get(this: HTMLStyleElement) {
      if (!sheetStore.has(this)) {
        const rules: unknown[] = [];
        sheetStore.set(this, {
          cssRules: rules as unknown as CSSRuleList,
          insertRule: (rule: string, index = rules.length): number => {
            const styleObj = new Proxy(
              { setProperty: () => {}, removeProperty: () => "" } as unknown as Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string) => string },
              {
                set: (target, prop, value) => {
                  target[String(prop)] = String(value);
                  return true;
                },
              },
            );
            rules.splice(index, 0, { cssText: rule, style: styleObj } as unknown as { cssText: string });
            return index;
          },
          deleteRule: (index: number): void => {
            rules.splice(index, 1);
          },
        } as unknown as CSSStyleSheet);
      }
      return sheetStore.get(this) as CSSStyleSheet;
    },
  });
};

type InlineItem = string | TextInlineData;

const makeBaseDoc = (): DocumentData => ({
  id: "doc-long-doc-remove",
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: "sans-serif", fontSize: 4 },
  colors: { K100: { c: 0, m: 0, y: 0, k: 255 } },
  pages: [
    {
      id: "page-1",
      pageNumber: 1,
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      children: [
        {
          id: "frame-1",
          type: "frame",
          position: "absolute",
          left: 15,
          top: 15,
          width: 120,
          height: 50,
          children: {
            id: "tf-1",
            type: "text-frame",
            content: ["본문 시작 문장"],
          },
        },
      ],
    },
  ],
});

type TfContent = (string | TextInlineData)[];

const readTfContent = (doc: DocumentData): TfContent => {
  const tf = doc.pages?.[0]?.children?.[0]?.children as { content: TfContent } | undefined;
  return Array.isArray(tf?.content) ? tf.content : [];
};

const tokens = (
  content: TfContent,
  pick: (item: TextInlineData) => string | undefined,
): TextInlineData[] =>
  content.filter(
    (item): item is TextInlineData => typeof item !== "string" && pick(item) !== undefined,
  );

const storyContent = (doc: DocumentData): TfContent =>
  (doc.stories ?? [])
    .filter((s) => s.role !== "endnote")
    .flatMap((s) => (Array.isArray(s.content) ? [...s.content] : []));

const requireNonNull = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error("unexpected null");
  return value;
};

describe("EditManager long-doc remove commands (token + registry in one commit)", () => {
  beforeEach(async () => {
    ensureJsdomShims();
    await ColorRegistry.getInstance().init({
      K100: { c: 0, m: 0, y: 0, k: 255 },
    });
  });

  it("deleteCrossReference removes body tokens and the registry in one commit", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    let mutationCount = 0;
    manager.addEventListener("documentMutation", () => {
      mutationCount += 1;
    });

    const created = requireNonNull(
      manager.insertCrossReference({
        destinationType: "paragraph",
        targetFrameId: "tf-1",
        targetParagraphIndex: 0,
        formatId: "fmt-1",
        frameId: "tf-1",
        offset: 7,
      }),
    );
    expect(docEl.data.crossReferences?.map((x) => x.id)).toContain(created.id);

    mutationCount = 0;
    expect(manager.deleteCrossReference(created.id)).toBe(true);
    expect(mutationCount).toBe(1);

    const data = docEl.data;
    expect(data.crossReferences).toBeUndefined();
    expect(tokens(readTfContent(data), (item) => item.crossReferenceId)).toHaveLength(0);
    expect(tokens(storyContent(data), (item) => item.crossReferenceId)).toHaveLength(0);
    docEl.remove();
  });

  it("deleteTextAnchor converts pointing crossReferences to plain text and drops the anchor", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    const anchor = requireNonNull(
      manager.insertTextAnchor("sec1", { frameId: "tf-1", offset: 4 }),
    );
    const xref = requireNonNull(
      manager.insertCrossReference({
        destinationType: "textAnchor",
        targetAnchorId: anchor.id,
        formatId: "fmt-1",
        frameId: "tf-1",
        offset: 5,
      }),
    );
    expect(docEl.data.crossReferences?.length).toBe(1);
    expect(xref.targetAnchorId).toBe(anchor.id);

    let mutationCount = 0;
    manager.addEventListener("documentMutation", () => {
      mutationCount += 1;
    });
    expect(manager.deleteTextAnchor(anchor.id)).toBe(true);
    expect(mutationCount).toBe(1);

    const data = docEl.data;
    expect(data.textAnchors).toBeUndefined();
    expect(data.crossReferences).toBeUndefined();
    expect(tokens(readTfContent(data), (item) => item.textAnchorId)).toHaveLength(0);
    expect(tokens(readTfContent(data), (item) => item.crossReferenceId)).toHaveLength(0);
    // 변환된 참조의 해석 텍스트는 평문으로 본문에 보존된다.
    const plainAfter = readTfContent(data).map((c) => (typeof c === "string" ? c : c.content)).join("");
    expect(plainAfter.length).toBeGreaterThan(0);
    docEl.remove();
  });

  it("deleteFootnote renumbers the remaining reference token to 1", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    const first = requireNonNull(manager.insertFootnote("각주본문1", { frameId: "tf-1", offset: 7 }));
    const second = requireNonNull(manager.insertFootnote("각주본문2", { frameId: "tf-1", offset: 8 }));
    expect(docEl.data.footnotes?.length).toBe(2);
    expect(tokens(readTfContent(docEl.data), (item) => item.footnoteId).map((t) => t.content)).toEqual(["1", "2"]);

    let mutationCount = 0;
    manager.addEventListener("documentMutation", () => {
      mutationCount += 1;
    });
    expect(manager.deleteFootnote(first.id)).toBe(true);
    expect(mutationCount).toBe(1);

    const data = docEl.data;
    const after = tokens(readTfContent(data), (item) => item.footnoteId);
    expect(after).toHaveLength(1);
    expect(after[0]?.footnoteId).toBe(second.id);
    expect(after[0]?.content).toBe("1");
    expect(data.footnotes?.map((f) => f.id)).toEqual([second.id]);
    docEl.remove();
  });

  it("deleteEndnote removes the endnote story and the registry", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    const note = requireNonNull(manager.insertEndnote("미주본문", { frameId: "tf-1", offset: 7 }));
    expect(docEl.data.stories?.some((s) => s.role === "endnote")).toBe(true);
    expect(docEl.data.endnotes?.length).toBe(1);

    let mutationCount = 0;
    manager.addEventListener("documentMutation", () => {
      mutationCount += 1;
    });
    expect(manager.deleteEndnote(note.id)).toBe(true);
    expect(mutationCount).toBe(1);

    const data = docEl.data;
    expect((data.stories ?? []).some((s) => s.role === "endnote")).toBe(false);
    expect(data.endnotes).toBeUndefined();
    expect(tokens(readTfContent(data), (item) => item.endnoteId)).toHaveLength(0);
    expect(tokens(storyContent(data), (item) => item.endnoteId)).toHaveLength(0);
    docEl.remove();
  });

  it("updateEndnoteContent syncs the endnote story and keeps numbering", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    const note = requireNonNull(manager.insertEndnote("미주원본", { frameId: "tf-1", offset: 7 }));
    const tokensBefore = tokens(readTfContent(docEl.data), (item) => item.endnoteId);
    expect(tokensBefore[0]?.endnoteId).toBe(note.id);
    expect(tokensBefore[0]?.content).toBe("1");

    expect(manager.updateEndnoteContent(note.id, "미주수정")).toBe(true);

    const data = docEl.data;
    expect(data.endnotes?.[0]?.content).toBe("미주수정");
    // paragraphs 미전달 — 노트 paragraphs 미반영(omit-when-unchanged)
    expect(data.endnotes?.[0]?.paragraphs).toBeUndefined();
    const endnoteStory = data.stories?.find((s) => s.role === "endnote");
    const endnotePlain =
      typeof endnoteStory?.content === "string"
        ? endnoteStory.content
        : (endnoteStory?.content ?? [])
            .map((item: InlineItem) => (typeof item === "string" ? item : item.content))
            .join("");
    expect(endnotePlain).toContain("미주수정");
    expect(endnotePlain).not.toContain("미주원본");
    const tokensAfter = tokens(readTfContent(data), (item) => item.endnoteId);
    expect(tokensAfter[0]?.endnoteId).toBe(note.id);
    expect(tokensAfter[0]?.content).toBe("1");

    // paragraphs 전달 — 참조 반영
    const noteParagraphs = [{ styleName: "주석" }] as ParagraphBlockStyle[];
    expect(manager.updateEndnoteContent(note.id, "미주문단수정", noteParagraphs)).toBe(true);
    expect(docEl.data.endnotes?.[0]?.content).toBe("미주문단수정");
    expect(docEl.data.endnotes?.[0]?.paragraphs).toBe(noteParagraphs);

    // 동일 참조 재전달 — paragraphs 미반영
    expect(manager.updateEndnoteContent(note.id, "미주다시수정", noteParagraphs)).toBe(true);
    expect(docEl.data.endnotes?.[0]?.paragraphs).toBe(noteParagraphs);

    docEl.remove();
  });
});
