// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { FontLoader } from "@/resource/font-loader";
import { ColorRegistry } from "@/resource/color-registry";
import { EditManager } from "../edit-manager";
import type { LayoutTextFrameElement } from "@/components/layout/text-frame.element";
import type { EditableTextSurface } from "./editable-text-surface";
import type { DocumentData } from "@/types";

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
  const cr = ColorRegistry.getInstance();
  vi.spyOn(cr, "ready", "get").mockReturnValue(true);
  const sheetStore = new WeakMap<HTMLStyleElement, CSSStyleSheet>();
  Object.defineProperty(HTMLStyleElement.prototype, "sheet", {
    configurable: true,
    get(this: HTMLStyleElement) {
      let s = sheetStore.get(this);
      if (!s) {
        const rules: { cssText: string; style: Record<string, string> }[] = [];
        s = {
          cssRules: rules as unknown as CSSRuleList,
          insertRule: (rule: string, index = rules.length) => {
            const styleObj = new Proxy(
              {
                setProperty(k: string, v: string) {
                  (this as Record<string, unknown>)[k] = v;
                },
                removeProperty(k: string): string {
                  const prev = (this as Record<string, unknown>)[k];
                  delete (this as Record<string, unknown>)[k];
                  return String(prev ?? "");
                },
              } as Record<string, unknown>,
              {
                set(target, prop, value) {
                  target[String(prop)] = value;
                  return true;
                },
              },
            );
            rules.splice(index, 0, { cssText: rule, style: styleObj as unknown as Record<string, string> });
            return index;
          },
          deleteRule: (index: number) => { rules.splice(index, 1); },
        } as unknown as CSSStyleSheet;
        sheetStore.set(this, s);
      }
      return s;
    },
  });
};

const bodyFixture = (text: string): EditableTextSurface => {
  ensureJsdomShims();
  const docEl = new LayoutDocumentElement();
  document.body.appendChild(docEl);
  const docData: DocumentData = {
    id: "doc-body-surface",
    width: 120,
    height: 120,
    columns: 1,
    gap: 0,
    paragraphStyle: { lineGap: 1.5 },
    textStyle: { fontFamily: "sans-serif", fontSize: 4 },
    pages: [
      {
        id: "p1",
        pageNumber: 1,
        width: 120,
        height: 120,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.5 },
        textStyle: { fontFamily: "sans-serif", fontSize: 4 },
        children: [
          {
            type: "frame",
            id: "f1",
            position: "absolute",
            left: 0,
            top: 0,
            width: 80,
            height: 60,
            children: { type: "text-frame", id: "tf1", content: text },
          },
        ],
      },
    ],
  };
  docEl.data = docData;
  docEl.layout();
  const manager = new EditManager(docEl);
  const tfEl = docEl.querySelector("#tf1") as LayoutTextFrameElement;
  manager.focusTextFrame(tfEl, { cursorOffset: 0 });
  return tfEl.editController as unknown as EditableTextSurface;
};

const noteFixture = (noteText: string): EditableTextSurface => {
  ensureJsdomShims();
  const docEl = new LayoutDocumentElement();
  document.body.appendChild(docEl);
  const docData: DocumentData = {
    id: "doc-note-surface",
    width: 100,
    height: 100,
    columns: 1,
    gap: 0,
    paragraphStyle: { lineGap: 1.4 },
    textStyle: { fontFamily: "sans-serif", fontSize: 4 },
    footnotes: [{ id: "fn-1", content: noteText }],
    stories: [{ id: "s1", textFrameIds: ["tf1"], content: ["본문", { content: "1", footnoteId: "fn-1" }] }],
    pages: [
      {
        id: "p1",
        pageNumber: 1,
        width: 100,
        height: 100,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.4 },
        textStyle: { fontFamily: "sans-serif", fontSize: 4 },
        children: [
          {
            type: "frame",
            id: "f1",
            position: "absolute",
            left: 5,
            top: 5,
            width: 80,
            height: 60,
            children: { type: "text-frame", id: "tf1", content: undefined },
          },
        ],
      },
    ],
  };
  docEl.data = docData;
  docEl.layout();
  docEl.layout();
  const manager = new EditManager(docEl);
  manager.textEditMode = true;
  const tfEl = docEl.querySelector("#tf1") as LayoutTextFrameElement;
  tfEl.renderMode = "dom";
  tfEl.flushRender?.();
  manager.focusNote("fn-1", 0, tfEl);
  return manager.noteEditSession as unknown as EditableTextSurface;
};

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("surface-parity (두 어댑터 데이터 메서드 일관성)", () => {
  it("id/length/getPlainText가 논리 텍스트를 동일하게 노출한다", () => {
    const body = bodyFixture("apple banana cherry");
    const note = noteFixture("apple banana cherry");

    expect(body.length).toBe(note.length);
    expect(body.getPlainText(0, 5)).toBe("apple");
    expect(note.getPlainText(0, 5)).toBe("apple");
    expect(body.getPlainText(6, 12)).toBe("banana");
    expect(note.getPlainText(6, 12)).toBe("banana");
  });

  it("wordRangeAt/paragraphRangeAt가 단어·문단 경계를 동일하게 산정한다", () => {
    const body = bodyFixture("apple banana\ncherry");
    const note = noteFixture("apple banana\ncherry");

    expect(body.wordRangeAt(0)).toEqual(note.wordRangeAt(0));
    expect(body.wordRangeAt(8)).toEqual(note.wordRangeAt(8));
    expect(body.paragraphRangeAt(0)).toEqual(note.paragraphRangeAt(0));
    expect(body.paragraphRangeAt(14)).toEqual(note.paragraphRangeAt(14));
  });

  it("replaceRange가 같은 치환 결과를 만든다", () => {
    const body = bodyFixture("apple banana");
    const note = noteFixture("apple banana");

    body.replaceRange(0, 5, "orange");
    note.replaceRange(0, 5, "orange");

    expect(body.getPlainText(0, 6)).toBe("orange");
    expect(note.getPlainText(0, 6)).toBe("orange");
    expect(body.length).toBe(note.length);
  });
});
