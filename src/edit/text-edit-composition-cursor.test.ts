// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { FontLoader } from "@/resource/font-loader";
import { EditManager } from "./edit-manager";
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
  const sheetStore = new WeakMap<HTMLStyleElement, CSSStyleSheet>();
  Object.defineProperty(HTMLStyleElement.prototype, "sheet", {
    configurable: true,
    get(this: HTMLStyleElement) {
      let s = sheetStore.get(this);
      if (!s) {
        const rules: { cssText: string; style: Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string, v?: string) => string } }[] = [];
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

const setupEditor = (content: string) => {
  ensureJsdomShims();
  const docEl = new LayoutDocumentElement();
  document.body.appendChild(docEl);
  const docData: DocumentData = {
    id: "doc-composition-cursor",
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
  const controller = manager.focusedController!;
  const model = tfEl.model!;
  const cursorEl = (controller as unknown as { _cursorEl: { top: number; left: number; visible: boolean } })._cursorEl;
  const textarea = (controller as unknown as { _textarea: HTMLTextAreaElement })._textarea;
  const commitPending = (): void => {
    (controller as unknown as { _commitPendingInput: () => void })._commitPendingInput();
  };
  return { docEl, manager, tfEl, controller, model, cursorEl, textarea, commitPending };
};

const dispatchComposition = (
  textarea: HTMLTextAreaElement,
  type: "compositionstart" | "compositionupdate" | "compositionend",
  data: string,
): void => {
  const evt = new Event(type, { bubbles: true }) as CompositionEvent;
  Object.defineProperty(evt, "data", { value: data });
  textarea.dispatchEvent(evt);
};

describe("TextEditController: Hangul IME composition at non-last paragraph ends", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("does not jump cursor to 2nd paragraph when composing at end of 1st paragraph", () => {
    const { manager, tfEl, model, cursorEl, textarea, commitPending } = setupEditor("abc\ndef\nghi");

    // Measure baseline top of paragraph 1 and paragraph 2
    manager.focusTextFrame(tfEl as never, { cursorOffset: 3 });
    const p1Top = cursorEl.top;
    const p1EndLeft = cursorEl.left;

    manager.focusTextFrame(tfEl as never, { cursorOffset: 4 });
    const p2Top = cursorEl.top;
    expect(p2Top).toBeGreaterThan(p1Top);

    // Move back to end of 1st paragraph (offset 3) and compose Hangul
    manager.focusTextFrame(tfEl as never, { cursorOffset: 3 });
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);

    dispatchComposition(textarea, "compositionstart", "");
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);

    // 1st jamo ('ㅎ') — before rAF commit (hasPendingChanges === true)
    textarea.value = "abcㅎ\ndef\nghi";
    dispatchComposition(textarea, "compositionupdate", "ㅎ");
    expect(model.hasPendingChanges).toBe(true);
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);

    // rAF commit completes
    commitPending();
    expect(model.hasPendingChanges).toBe(false);
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);
    expect(cursorEl.left).toBeGreaterThan(p1EndLeft);

    // 2nd jamo ('하')
    textarea.value = "abc하\ndef\nghi";
    dispatchComposition(textarea, "compositionupdate", "하");
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);

    commitPending();
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);

    dispatchComposition(textarea, "compositionend", "하");
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);
    expect(model.plainText).toBe("abc하\ndef\nghi");

    // Next syllable ('ㄱ') starting at offset 4 (new end of paragraph 1)
    dispatchComposition(textarea, "compositionstart", "");
    textarea.value = "abc하ㄱ\ndef\nghi";
    dispatchComposition(textarea, "compositionupdate", "ㄱ");
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);

    commitPending();
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);
    dispatchComposition(textarea, "compositionend", "ㄱ");
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);
  });

  it("does not jump cursor to 3rd paragraph when composing at end of 2nd paragraph", () => {
    const { manager, tfEl, model, cursorEl, textarea, commitPending } = setupEditor("abc\ndef\nghi");

    manager.focusTextFrame(tfEl as never, { cursorOffset: 7 });
    const p2Top = cursorEl.top;
    const p2EndLeft = cursorEl.left;

    manager.focusTextFrame(tfEl as never, { cursorOffset: 8 });
    const p3Top = cursorEl.top;
    expect(p3Top).toBeGreaterThan(p2Top);

    manager.focusTextFrame(tfEl as never, { cursorOffset: 7 });
    expect(cursorEl.top).toBeCloseTo(p2Top, 2);

    dispatchComposition(textarea, "compositionstart", "");
    textarea.value = "abc\ndefㅎ\nghi";
    dispatchComposition(textarea, "compositionupdate", "ㅎ");
    expect(model.hasPendingChanges).toBe(true);
    expect(cursorEl.top).toBeCloseTo(p2Top, 2);

    commitPending();
    expect(cursorEl.top).toBeCloseTo(p2Top, 2);
    expect(cursorEl.left).toBeGreaterThan(p2EndLeft);

    dispatchComposition(textarea, "compositionend", "ㅎ");
    expect(cursorEl.top).toBeCloseTo(p2Top, 2);
  });

  it("keeps last paragraph composition and single-char English input working", () => {
    const { manager, tfEl, model, cursorEl, textarea, commitPending } = setupEditor("abc\ndef\nghi");

    manager.focusTextFrame(tfEl as never, { cursorOffset: 11 });
    const p3Top = cursorEl.top;
    const p3EndLeft = cursorEl.left;

    dispatchComposition(textarea, "compositionstart", "");
    textarea.value = "abc\ndef\nghiㅎ";
    dispatchComposition(textarea, "compositionupdate", "ㅎ");
    expect(cursorEl.top).toBeCloseTo(p3Top, 2);
    commitPending();
    dispatchComposition(textarea, "compositionend", "ㅎ");
    expect(cursorEl.top).toBeCloseTo(p3Top, 2);
    expect(cursorEl.left).toBeGreaterThan(p3EndLeft);
    expect(model.plainText).toBe("abc\ndef\nghiㅎ");

    // English single-char input at end of 1st paragraph
    manager.focusTextFrame(tfEl as never, { cursorOffset: 3 });
    const p1Top = cursorEl.top;
    textarea.value = "abcx\ndef\nghiㅎ";
    textarea.setSelectionRange(4, 4);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);
    commitPending();
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);
    expect(model.plainText).toBe("abcx\ndef\nghiㅎ");
  });
});
