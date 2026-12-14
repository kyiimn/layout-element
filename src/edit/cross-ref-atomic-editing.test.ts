// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { FontLoader } from "@/resource/font-loader";
import { ColorRegistry } from "@/resource/color-registry";
import { EditManager } from "./edit-manager";
import type { DocumentData, TextInlineData } from "@/types";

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
          deleteRule: (index: number) => { rules.splice(index, 1); },
        } as unknown as CSSStyleSheet;
        sheetStore.set(this, s);
      }
      return s;
    },
  });
};

type InlineItem = string | TextInlineData;

// "앞 " [0,2) · "3.2절" [2,6) · " 뒤" [6,8)
const content: InlineItem[] = ["앞 ", { content: "3.2절", crossReferenceId: "xr-1" }, " 뒤"];

const setup = (): {
  docEl: LayoutDocumentElement;
  manager: EditManager;
  controller: import("./text-edit-controller").TextEditController;
  model: import("@/engine/text-frame-engine").TextFrameEngine;
} => {
  ensureJsdomShims();
  const docEl = new LayoutDocumentElement();
  document.body.appendChild(docEl);
  const docData: DocumentData = {
    id: "doc-xref-atomic",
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
        children: [
          {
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
              content,
            },
          },
        ],
      },
    ],
  };
  docEl.data = docData;
  docEl.layout();
  const manager = new EditManager(docEl);
  const tfEl = docEl.querySelector("#tf1") as unknown as {
    editController?: unknown;
    model?: import("@/engine/text-frame-engine").TextFrameEngine;
  };
  manager.focusTextFrame(tfEl as never, { cursorOffset: 0 });
  if (!manager.focusedController && tfEl.editController) {
    (manager as unknown as { _requestFocus: (c: unknown) => void })._requestFocus(tfEl.editController);
  }
  return { docEl, manager, controller: manager.focusedController!, model: tfEl.model! };
};

describe("cross-reference atomic editing (body)", () => {
  it("setCursor snaps interior offsets to the token boundary", () => {
    const { controller, docEl } = setup();
    controller.setCursor({ textOffset: 4 });
    expect(controller.cursorOffset).toBe(2);
    controller.setCursor({ textOffset: 5 });
    expect(controller.cursorOffset).toBe(6);
    controller.setCursor({ textOffset: 2 });
    expect(controller.cursorOffset).toBe(2);
    controller.setCursor({ textOffset: 6 });
    expect(controller.cursorOffset).toBe(6);
    docEl.remove();
  });

  it("arrow keys skip across the token in one hop", () => {
    const { controller, docEl } = setup();
    const ta = (controller as unknown as { _textarea: HTMLTextAreaElement })._textarea;
    controller.setCursor({ textOffset: 2 });
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(controller.cursorOffset).toBe(6);
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    expect(controller.cursorOffset).toBe(2);
    docEl.remove();
  });

  it("typing at the token boundary inserts outside and preserves the token", () => {
    const { controller, model, docEl } = setup();
    const ta = (controller as unknown as { _textarea: HTMLTextAreaElement })._textarea;
    controller.setCursor({ textOffset: 2 });
    ta.value = "앞 X3.2절 뒤";
    ta.setSelectionRange(3, 3);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    expect(model.textContent).toEqual([
      "앞 X",
      { content: "3.2절", crossReferenceId: "xr-1" },
      " 뒤",
    ]);
    docEl.remove();
  });
});

describe("cross-reference atomic editing (note)", () => {
  const makeNoteDoc = (): DocumentData => ({
    id: "doc-xref-note",
    width: 210,
    height: 297,
    columns: 1,
    gap: 0,
    paragraphStyle: { lineGap: 1.25 },
    textStyle: { fontFamily: "sans-serif", fontSize: 4 },
    footnotes: [
      {
        id: "fn-1",
        content: ["앞 ", { content: "3.2절", crossReferenceId: "xr-1" }, " 뒤"],
        paragraphs: [{ styleName: "주석" }],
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
            id: "f1",
            position: "absolute",
            left: 15,
            top: 15,
            width: 120,
            height: 60,
            children: {
              type: "text-frame",
              id: "tf1",
              content: ["본문", { content: "1", footnoteId: "fn-1" }],
            },
          },
        ],
      },
    ],
  });

  it("focusNote snaps interior offsets to the token boundary", async () => {
    ensureJsdomShims();
    await ColorRegistry.getInstance().init({ K100: { c: 0, m: 0, y: 0, k: 255 } });
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeNoteDoc();
    docEl.layout();
    const manager = new EditManager(docEl);
    manager.focusNote("fn-1", 4);
    expect(manager.focusedNote?.noteOffset).toBe(2);
    manager.focusNote("fn-1", 5);
    expect(manager.focusedNote?.noteOffset).toBe(6);
    manager.focusNote("fn-1", 2);
    expect(manager.focusedNote?.noteOffset).toBe(2);
    docEl.remove();
  });

  it("note arrow navigation skips over atomic cross-reference token and Shift+Click expands selection", async () => {
    ensureJsdomShims();
    await ColorRegistry.getInstance().init({ K100: { c: 0, m: 0, y: 0, k: 255 } });
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeNoteDoc();
    docEl.layout();
    const manager = new EditManager(docEl);

    // "앞 " (0..2), "3.2절" (2..6), " 뒤" (6..8)
    const tfEl = docEl.querySelector("#tf1");
    manager.focusNote("fn-1", 2, tfEl as never);
    expect(manager.focusedNote?.noteOffset).toBe(2);

    const ta = (tfEl?.shadowRoot ?? tfEl)?.querySelector("textarea[data-footnote-edit='fn-1']") as HTMLTextAreaElement | null;
    expect(ta).not.toBeNull();
    if (ta) {
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      expect(manager.focusedNote?.noteOffset).toBe(6);

      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
      expect(manager.focusedNote?.noteOffset).toBe(2);

      // Shift+ArrowRight at token start selects entire atomic token [2, 6)
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true }));
      expect(manager.focusedNote?.selection).toEqual({ start: 2, end: 6 });
      expect(manager.focusedNote?.noteOffset).toBe(6);
    }

    docEl.remove();
  });

  it("note _handleInput blocks insertion when cursor is inside an atomic token", async () => {
    ensureJsdomShims();
    await ColorRegistry.getInstance().init({ K100: { c: 0, m: 0, y: 0, k: 255 } });
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeNoteDoc();
    docEl.layout();
    const manager = new EditManager(docEl);
    const tfEl = docEl.querySelector("#tf1");
    manager.focusNote("fn-1", 2, tfEl as never);

    // Simulate an interior offset state directly on manager.focusedNote and trigger input on textarea
    manager.moveNoteCaret(4, null);
    const ta = (tfEl?.shadowRoot ?? tfEl)?.querySelector("textarea[data-footnote-edit='fn-1']") as HTMLTextAreaElement | null;
    expect(ta).not.toBeNull();
    if (ta) {
      ta.value = "앞 3.X2절 뒤";
      ta.selectionStart = 5;
      ta.selectionEnd = 5;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    }

    // Content must remain unchanged and caret snapped outside the token
    expect(manager.readFootnote("fn-1")?.content).toEqual([
      "앞 ",
      { content: "3.2절", crossReferenceId: "xr-1" },
      " 뒤",
    ]);
    expect(manager.focusedNote?.noteOffset).toBe(2);

    docEl.remove();
  });
});
