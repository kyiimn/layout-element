import { vi } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { LayoutTextFrameElement } from "@/components/layout/text-frame.element";
import type { TextFrameEngine } from "@/engine/text-frame-engine";
import { getDefaultFontLoader } from "@/utils/host-context";
import type { DocumentData, TextInlineData } from "@/types";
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
  const fontLoader = getDefaultFontLoader();
  vi.spyOn(fontLoader, "ready", "get").mockReturnValue(true);
  vi.spyOn(fontLoader, "getParsedFont").mockReturnValue(null);
  vi.spyOn(fontLoader, "getFontFamily").mockReturnValue("sans-serif");
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 400, 600),
  );
  const sheetStore = new WeakMap<HTMLStyleElement, CSSStyleSheet>();
  vi.spyOn(HTMLStyleElement.prototype, "sheet", "get").mockImplementation(function (this: HTMLStyleElement) {
    let sheet = sheetStore.get(this);
    if (!sheet) {
      const rules: { cssText: string; style: Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string, v?: string) => string } }[] = [];
      sheet = {
        cssRules: rules as unknown as CSSRuleList,
        insertRule: (rule: string, index = rules.length) => {
          const style = new Proxy(
            { setProperty: () => {}, removeProperty: () => "" } as unknown as Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string) => string },
            { set: (target, prop, value) => { target[String(prop)] = String(value); return true; } },
          );
          rules.splice(index, 0, { cssText: rule, style });
          return index;
        },
        deleteRule: (index: number) => { rules.splice(index, 1); },
      } as unknown as CSSStyleSheet;
      sheetStore.set(this, sheet);
    }
    return sheet;
  });
};

type CompositionEditor = {
  readonly manager: EditManager;
  readonly tfEl: LayoutTextFrameElement;
  readonly controller: NonNullable<EditManager["focusedController"]>;
  readonly model: TextFrameEngine;
  readonly cursorEl: { readonly top: number; readonly left: number };
  readonly textarea: HTMLTextAreaElement;
  readonly commitPending: () => void;
};

export const setupEditor = (content: string | (string | TextInlineData)[]): CompositionEditor => {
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
  const tfEl = docEl.querySelector("#tf1");
  if (!(tfEl instanceof LayoutTextFrameElement)) {
    throw new Error("Composition fixture did not mount its text frame");
  }
  manager.focusTextFrame(tfEl, { cursorOffset: 0 });
  if (!manager.focusedController && tfEl.editController) {
    (manager as unknown as { _requestFocus: (c: unknown) => void })._requestFocus(tfEl.editController);
  }
  const controller = manager.focusedController;
  const model = tfEl.model;
  if (!controller || !model) {
    throw new Error("Composition fixture did not initialize a focused text editor");
  }
  const { _cursorEl: cursorEl, _textarea: textarea } = controller as unknown as {
    _cursorEl: CompositionEditor["cursorEl"];
    _textarea: HTMLTextAreaElement;
  };
  const commitPending = (): void => {
    (controller as unknown as { _commitPendingInput: () => void })._commitPendingInput();
  };
  return { manager, tfEl, controller, model, cursorEl, textarea, commitPending };
};

export const cleanupEditor = (): void => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
};

export const dispatchComposition = (
  textarea: HTMLTextAreaElement,
  type: "compositionstart" | "compositionupdate" | "compositionend",
  data: string,
): void => {
  const evt = new Event(type, { bubbles: true });
  Object.defineProperty(evt, "data", { value: data });
  textarea.dispatchEvent(evt);
};
