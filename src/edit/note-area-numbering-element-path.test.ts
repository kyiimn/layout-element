// @vitest-environment jsdom
/**
 * 각주/미주 결함 회귀 — 노트 번호 매김 소스 정합 + 미주 본문 동기화
 * (NOTE_NUMBERING_AND_ENDNOTE_CONTENT_SYNC_DEFECT_FIX_IMPLEMENTATION_PLAN.md §3.7).
 *
 * 요소 경로(DOM 문서 스냅숏 — 중첩 frame children 배제)와 커밋 경로(전체 스냅숏)가
 * `computeDocumentNoteNumbers` 동일 출력을 내는지, 그리고 미주 생성 시퀀스가
 * 기존 노트 본문을 보존하는지를 결함 재현 시나리오 전체로 고정한다.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { EditManager } from "./edit-manager";
import { ColorRegistry } from "@/resource/color-registry";
import { buildFootnoteGlyphAreas } from "@/engine/footnote-layout";
import { TextFrameEngine } from "@/engine/text-frame-engine";
import type { DocumentData, StoryData, TextInlineData } from "@/types";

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
            rules.splice(index, 0, { cssText: rule, style: styleObj } as unknown as CSSRule);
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

const storyDoc = (): DocumentData => ({
  id: "doc-note-area-parity",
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
          height: 80,
          children: {
            id: "tf-1",
            type: "text-frame",
            content: ["본문 문단"],
          },
        },
      ],
    },
  ],
  stories: [{ id: "story-1", textFrameIds: ["tf-1"], content: ["본문 문단"] }],
});

const standaloneDoc = (): DocumentData => {
  const doc = storyDoc();
  delete doc.stories;
  return doc;
};

const areaGlyphTexts = (docEl: LayoutDocumentElement, frameId: string): Record<string, string> => {
  const engine = docEl.engine?.findEngineById(frameId);
  if (!(engine instanceof TextFrameEngine)) return {};
  const out: Record<string, string> = {};
  for (const area of buildFootnoteGlyphAreas(engine)) {
    for (const block of area.blocks) {
      const text = block.glyphs.map((g) => g.char).join("");
      out[block.footnoteId] = (out[block.footnoteId] ?? "") + text;
    }
  }
  return out;
};

const endnoteStoryOf = (doc: DocumentData): StoryData | undefined =>
  doc.stories?.find((s) => s.role === "endnote");

const plainOf = (story: StoryData | undefined): string => {
  const content = Array.isArray(story?.content) ? story.content : [];
  return content
    .map((c) => (typeof c === "string" ? c : c.content))
    .join("");
};

describe("note area numbering parity — element path vs commit path", () => {
  beforeEach(async () => {
    ensureJsdomShims();
    await ColorRegistry.getInstance().init({ K100: { c: 0, m: 0, y: 0, k: 255 } });
  });

  it("story-bound frames: body token numbers and area block numbers agree", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = storyDoc();
    docEl.layout();
    const manager = new EditManager(docEl);

    const fn1 = manager.insertFootnote("첫번째각주", { frameId: "tf-1", offset: 2 });
    const fn2 = manager.insertFootnote("두번째각주", { frameId: "tf-1", offset: 4 });
    expect(fn1).not.toBeNull();
    expect(fn2).not.toBeNull();

    const doc = docEl.data;
    const storyContent = doc.stories?.[0]?.content;
    const storedTokens = (Array.isArray(storyContent) ? storyContent : [])
      .filter((c): c is Exclude<typeof c, string> => typeof c !== "string")
      .map((c) => ({ id: c.footnoteId, text: c.content }));
    const engineArea = areaGlyphTexts(docEl, "tf-1");

    for (const token of storedTokens) {
      expect(token.text).toMatch(/^\d+$/);
      expect(engineArea[token.id ?? ""]).toContain(token.text);
    }
    expect(Object.keys(engineArea)).toHaveLength(2);
    expect(engineArea[fn1!.id]).toContain("1");
    expect(engineArea[fn2!.id]).toContain("2");

    const engine = docEl.engine?.findEngineById("tf-1");
    if (!(engine instanceof TextFrameEngine)) throw new Error("tf engine missing");
    expect(engine.getFootnotePrefix(fn1!.id)?.noteNumberText).toBe("1");
    expect(engine.getFootnotePrefix(fn2!.id)?.noteNumberText).toBe("2");
    docEl.remove();
  });

  it("standalone frames: body token numbers and area block numbers agree", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = standaloneDoc();
    docEl.layout();
    const manager = new EditManager(docEl);

    const fn1 = manager.insertFootnote("첫번째각주", { frameId: "tf-1", offset: 2 });
    const fn2 = manager.insertFootnote("두번째각주", { frameId: "tf-1", offset: 4 });
    expect(fn1).not.toBeNull();
    expect(fn2).not.toBeNull();

    const doc = docEl.data;
    const frameData = doc.pages?.[0]?.children?.[0] as
      | { children?: { content?: (string | TextInlineData)[] } }
      | undefined;
    const frameContent = frameData?.children?.content ?? [];
    const tokenTexts = frameContent
      .filter((c): c is Exclude<typeof c, string> => typeof c !== "string")
      .map((c) => ({ id: c.footnoteId, text: c.content }));
    const engineArea = areaGlyphTexts(docEl, "tf-1");

    for (const token of tokenTexts) {
      expect(token.text).toMatch(/^\d+$/);
      expect(engineArea[token.id ?? ""]).toContain(token.text);
    }
    expect(engineArea[fn1!.id]).toContain("1");
    expect(engineArea[fn2!.id]).toContain("2");
    docEl.remove();
  });

  it("restartEvery page option yields identical numbering on engine and commit paths", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = storyDoc();
    docEl.layout();
    const manager = new EditManager(docEl);
    expect(manager.updateFootnoteOptions({ restartEvery: "page" })).toBe(true);

    manager.insertFootnote("p1 각주", { frameId: "tf-1", offset: 2 });
    const engineArea = areaGlyphTexts(docEl, "tf-1");
    expect(Object.values(engineArea)[0]).toContain("1");
    docEl.remove();
  });

  it("omits the default hangingIndent=false from serialized options and persists true", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = storyDoc();
    docEl.layout();
    const manager = new EditManager(docEl);

    expect(manager.updateFootnoteOptions({ hangingIndent: false })).toBe(true);
    expect((docEl.data as DocumentData).footnoteOptions?.hangingIndent).toBeUndefined();

    expect(manager.updateFootnoteOptions({ hangingIndent: true })).toBe(true);
    expect((docEl.data as DocumentData).footnoteOptions?.hangingIndent).toBe(true);
    docEl.remove();
  });
});

describe("endnote content sync — creation sequence preserves note bodies", () => {
  beforeEach(async () => {
    ensureJsdomShims();
    await ColorRegistry.getInstance().init({ K100: { c: 0, m: 0, y: 0, k: 255 } });
  });

  it("inserting a second endnote BEFORE the first moves only the number, never the body", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = storyDoc();
    docEl.layout();
    const manager = new EditManager(docEl);

    const en1 = manager.insertEndnote("", { frameId: "tf-1", offset: 2 });
    expect(en1).not.toBeNull();
    expect(manager.updateEndnoteContent(en1!.id, "미주첫번째설명")).toBe(true);
    expect(docEl.data.endnotes?.[0]?.content).toBe("미주첫번째설명");

    const en2 = manager.insertEndnote("", { frameId: "tf-1", offset: 2 });
    expect(en2).not.toBeNull();
    const afterInsert = docEl.data.endnotes ?? [];
    const inlineContentOf = (id: string): string | (string | TextInlineData)[] | undefined =>
      afterInsert.find((e) => e.id === id)?.content;
    const plainOfNote = (id: string): string => {
      const content = inlineContentOf(id);
      if (typeof content === "string") return content;
      return (content ?? []).map((c) => (typeof c === "string" ? c : c.content)).join("");
    };
    expect(plainOfNote(en2!.id)).toBe("");
    expect(plainOfNote(en1!.id)).toBe("미주첫번째설명");

    const storyAll = plainOf(endnoteStoryOf(docEl.data));
    expect(storyAll).toContain("미주첫번째설명");
    docEl.remove();
  });

  it("creating an endnote with content in the registry keeps the body through the next sync", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = storyDoc();
    docEl.layout();
    const manager = new EditManager(docEl);

    const en1 = manager.insertEndnote("미주본문A", { frameId: "tf-1", offset: 2 });
    expect(en1).not.toBeNull();
    expect(docEl.data.endnotes?.[0]?.content).toBe("미주본문A");

    const en2 = manager.insertEndnote("미주본문B", { frameId: "tf-1", offset: 2 });
    expect(en2).not.toBeNull();
    const after = docEl.data.endnotes ?? [];
    expect(after.find((e) => e.id === en1!.id)?.content).toBe("미주본문A");
    expect(after.find((e) => e.id === en2!.id)?.content).toBe("미주본문B");

    const storyAll = plainOf(endnoteStoryOf(docEl.data));
    expect(storyAll).toContain("미주본문A");
    expect(storyAll).toContain("미주본문B");
    docEl.remove();
  });
});
