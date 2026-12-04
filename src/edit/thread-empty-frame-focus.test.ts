// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { LayoutTextFrameElement } from "@/components/layout/text-frame.element";
import { DocumentEngine, TextFrameEngine } from "@/engine";
import { FontLoader } from "@/resource/font-loader";
import type { DocumentData } from "@/types";
import { EditManager } from "./edit-manager";
import { resolveThreadFocusTarget } from "./edit-manager-introspect";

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
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement) {
    this.dispatchEvent(new FocusEvent("focus"));
  });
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

const createMockEngine = (
  stories: { id: string; textFrameIds: string[] }[],
  engines: Record<string, { contentFrom: number; overflowContentFrom: number; totalChars: number; isThreadtextFrame: boolean }>,
): DocumentEngine => {
  const map = new Map<string, TextFrameEngine>();
  for (const [id, spec] of Object.entries(engines)) {
    const pe = Object.create(TextFrameEngine.prototype) as TextFrameEngine;
    Object.defineProperty(pe, "isThreadtextFrame", { get: () => spec.isThreadtextFrame });
    Object.defineProperty(pe, "contentFrom", { get: () => spec.contentFrom });
    Object.defineProperty(pe, "overflowContentFrom", { get: () => spec.overflowContentFrom });
    Object.defineProperty(pe, "totalChars", { get: () => spec.totalChars });
    map.set(id, pe);
  }
  return {
    data: { stories },
    findEngineById: (id: string) => map.get(id) ?? null,
  } as unknown as DocumentEngine;
};

const setupThreadedDom = (content: string, frameHeightMm = 60) => {
  ensureJsdomShims();
  const docEl = new LayoutDocumentElement();
  document.body.appendChild(docEl);
  const docData: DocumentData = {
    id: "doc-thread-empty-focus",
    width: 210,
    height: 297,
    columns: 1,
    gap: 0,
    paragraphStyle: { lineGap: 1.25 },
    textStyle: { fontFamily: "sans-serif", fontSize: 4 },
    stories: [
      {
        id: "story-1",
        textFrameIds: ["tf-a", "tf-b", "tf-c"],
        content,
      },
    ],
    pages: [
      {
        id: "page-1",
        pageNumber: 1,
        width: 210,
        height: 297,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.25 },
        textStyle: { fontFamily: "sans-serif", fontSize: 4 },
        children: [
          {
            type: "frame",
            id: "frame-a",
            position: "absolute",
            left: 10,
            top: 10,
            width: 80,
            height: frameHeightMm,
            children: { type: "text-frame", id: "tf-a", content: "" },
          },
          {
            type: "frame",
            id: "frame-b",
            position: "absolute",
            left: 100,
            top: 10,
            width: 80,
            height: frameHeightMm,
            children: { type: "text-frame", id: "tf-b", content: "" },
          },
          {
            type: "frame",
            id: "frame-c",
            position: "absolute",
            left: 10,
            top: 100,
            width: 80,
            height: frameHeightMm,
            children: { type: "text-frame", id: "tf-c", content: "" },
          },
        ],
      },
    ],
  };
  docEl.data = docData;
  docEl.layout();
  const manager = new EditManager(docEl);
  const tfA = docEl.querySelector("#tf-a") as LayoutTextFrameElement;
  const tfB = docEl.querySelector("#tf-b") as LayoutTextFrameElement;
  const tfC = docEl.querySelector("#tf-c") as LayoutTextFrameElement;
  return { docEl, manager, tfA, tfB, tfC };
};

describe("resolveThreadFocusTarget", () => {
  it("redirects empty B and C to the end of non-empty A", () => {
    const engine = createMockEngine(
      [{ id: "s1", textFrameIds: ["tf-a", "tf-b", "tf-c"] }],
      {
        "tf-a": { isThreadtextFrame: true, contentFrom: 0, overflowContentFrom: -1, totalChars: 12 },
        "tf-b": { isThreadtextFrame: true, contentFrom: 12, overflowContentFrom: -1, totalChars: 12 },
        "tf-c": { isThreadtextFrame: true, contentFrom: 12, overflowContentFrom: -1, totalChars: 12 },
      },
    );

    expect(resolveThreadFocusTarget(engine, "tf-a")).toBeNull();
    expect(resolveThreadFocusTarget(engine, "tf-b")).toEqual({ targetTextFrameId: "tf-a", cursorOffset: 12 });
    expect(resolveThreadFocusTarget(engine, "tf-c")).toEqual({ targetTextFrameId: "tf-a", cursorOffset: 12 });
  });

  it("redirects empty C to the end of B when A overflows into B", () => {
    const engine = createMockEngine(
      [{ id: "s1", textFrameIds: ["tf-a", "tf-b", "tf-c"] }],
      {
        "tf-a": { isThreadtextFrame: true, contentFrom: 0, overflowContentFrom: 20, totalChars: 35 },
        "tf-b": { isThreadtextFrame: true, contentFrom: 20, overflowContentFrom: -1, totalChars: 35 },
        "tf-c": { isThreadtextFrame: true, contentFrom: 35, overflowContentFrom: -1, totalChars: 35 },
      },
    );

    expect(resolveThreadFocusTarget(engine, "tf-b")).toBeNull();
    expect(resolveThreadFocusTarget(engine, "tf-c")).toEqual({ targetTextFrameId: "tf-b", cursorOffset: 35 });
  });

  it("redirects to head A at offset 0 when the entire story is empty", () => {
    const engine = createMockEngine(
      [{ id: "s1", textFrameIds: ["tf-a", "tf-b", "tf-c"] }],
      {
        "tf-a": { isThreadtextFrame: true, contentFrom: 0, overflowContentFrom: -1, totalChars: 0 },
        "tf-b": { isThreadtextFrame: true, contentFrom: 0, overflowContentFrom: -1, totalChars: 0 },
        "tf-c": { isThreadtextFrame: true, contentFrom: 0, overflowContentFrom: -1, totalChars: 0 },
      },
    );

    expect(resolveThreadFocusTarget(engine, "tf-b")).toEqual({ targetTextFrameId: "tf-a", cursorOffset: 0 });
    expect(resolveThreadFocusTarget(engine, "tf-c")).toEqual({ targetTextFrameId: "tf-a", cursorOffset: 0 });
  });

  it("returns null for non-threaded frames", () => {
    const engine = createMockEngine(
      [{ id: "s1", textFrameIds: ["tf-a", "tf-b"] }],
      {
        "tf-other": { isThreadtextFrame: false, contentFrom: 0, overflowContentFrom: -1, totalChars: 0 },
      },
    );

    expect(resolveThreadFocusTarget(engine, "tf-other")).toBeNull();
  });

  it("redirects to first focusable frame B when entire story is empty and head A is hidden", () => {
    const engine = createMockEngine(
      [{ id: "s1", textFrameIds: ["tf-a", "tf-b", "tf-c"] }],
      {
        "tf-a": { isThreadtextFrame: true, contentFrom: 0, overflowContentFrom: -1, totalChars: 0 },
        "tf-b": { isThreadtextFrame: true, contentFrom: 0, overflowContentFrom: -1, totalChars: 0 },
        "tf-c": { isThreadtextFrame: true, contentFrom: 0, overflowContentFrom: -1, totalChars: 0 },
      },
    );

    expect(
      resolveThreadFocusTarget(engine, "tf-c", (id) => id !== "tf-a"),
    ).toEqual({ targetTextFrameId: "tf-b", cursorOffset: 0 });
  });
});

describe("EditManager empty threaded frame focus redirect", () => {
  it("focusTextFrame on empty B or C moves focus and cursor to the end of A", () => {
    const { docEl, manager, tfA, tfB, tfC } = setupThreadedDom("Hello");
    manager.textEditMode = true;
    const focusSpyA = vi.spyOn(tfA.editController!, "focus");
    const focusSpyB = vi.spyOn(tfB.editController!, "focus");
    const focusSpyC = vi.spyOn(tfC.editController!, "focus");

    expect(manager.focusTextFrame(tfB)).toBe(true);
    expect(focusSpyA).toHaveBeenCalledTimes(1);
    expect(focusSpyB).not.toHaveBeenCalled();
    expect(tfA.editController?.cursorOffset).toBe(5);

    expect(manager.focusTextFrame(tfC)).toBe(true);
    expect(focusSpyA).toHaveBeenCalledTimes(2);
    expect(focusSpyC).not.toHaveBeenCalled();
    expect(tfA.editController?.cursorOffset).toBe(5);

    docEl.remove();
  });

  it("mousedown on empty B (with editableText=true) redirects focus and cursor to the end of A", () => {
    const { docEl, manager, tfA, tfB } = setupThreadedDom("Hello");
    manager.textEditMode = true;
    const focusSpyA = vi.spyOn(tfA.editController!, "focus");
    const focusSpyB = vi.spyOn(tfB.editController!, "focus");

    const targetEl = tfB.interactionLayerElement ?? tfB;
    targetEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, composed: true, button: 0, clientX: 50, clientY: 50 }));

    expect(focusSpyA).toHaveBeenCalledTimes(1);
    expect(focusSpyB).not.toHaveBeenCalled();
    expect(tfA.editController?.cursorOffset).toBe(5);

    docEl.remove();
  });

  it("does not transfer cursor from end of A to empty B on right boundary transfer", () => {
    const { docEl, manager, tfA, tfB } = setupThreadedDom("Hello");
    manager.textEditMode = true;
    manager.focusTextFrame(tfA, { cursorOffset: 5 });
    if (!manager.focusedController && tfA.editController) {
      (manager as unknown as { _requestFocus: (c: unknown) => void })._requestFocus(tfA.editController);
    }
    const focusSpyB = vi.spyOn(tfB.editController!, "focus");

    expect(manager.focusedTextFrame).toBe(tfA);
    expect(manager.transferCursorToOwningThreadtextFrame(5, "right")).toBe(false);
    expect(manager.focusedTextFrame).toBe(tfA);
    expect(focusSpyB).not.toHaveBeenCalled();

    docEl.remove();
  });

  it("focusTextFrame on empty C when entire story is empty focuses A at offset 0", () => {
    const { docEl, manager, tfA, tfC } = setupThreadedDom("");
    manager.textEditMode = true;
    const focusSpyA = vi.spyOn(tfA.editController!, "focus");
    const focusSpyC = vi.spyOn(tfC.editController!, "focus");

    expect(manager.focusTextFrame(tfC)).toBe(true);
    expect(focusSpyA).toHaveBeenCalledTimes(1);
    expect(focusSpyC).not.toHaveBeenCalled();
    expect(tfA.editController?.cursorOffset).toBe(0);

    docEl.remove();
  });

  it("dblclick and click on empty B (with editableText=true) redirect focus and cursor to the end of A", () => {
    const { docEl, manager, tfA, tfB } = setupThreadedDom("Hello");
    manager.textEditMode = true;
    const focusSpyA = vi.spyOn(tfA.editController!, "focus");
    const focusSpyB = vi.spyOn(tfB.editController!, "focus");

    const targetEl = tfB.interactionLayerElement ?? tfB;
    targetEl.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, composed: true, button: 0, clientX: 50, clientY: 50 }));
    expect(focusSpyA).toHaveBeenCalledTimes(1);
    expect(focusSpyB).not.toHaveBeenCalled();
    expect(tfA.editController?.cursorOffset).toBe(5);

    targetEl.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true, button: 0, clientX: 50, clientY: 50 }));
    expect(focusSpyA).toHaveBeenCalledTimes(2);
    expect(focusSpyB).not.toHaveBeenCalled();
    expect(tfA.editController?.cursorOffset).toBe(5);

    docEl.remove();
  });

  it("LayoutSelectionController mousedown and dblclick on empty B (editableText=false) redirect to A without overwriting cursor", () => {
    const { docEl, manager, tfA, tfB } = setupThreadedDom("Hello");
    manager.textEditMode = true;
    tfB.editableText = false;
    expect(tfB.editController).toBeNull();

    // getOffsetFromPoint가 1을 반환하더라도 리다이렉트 후 A.end(5)가 덮어써지면 안 된다.
    const focusSpyA = vi.spyOn(tfA.editController!, "focus");
    const getOffsetSpyA = vi.spyOn(tfA.editController!, "getOffsetFromPoint").mockReturnValue(1);
    const clickTargetB = tfB.interactionLayerElement ?? tfB;

    // 경로 1: textEditMode=true, focusedTextFrame=null (L198-215)
    expect(manager.focusedTextFrame).toBeNull();
    clickTargetB.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, composed: true, button: 0, clientX: 50, clientY: 50 }));
    expect(focusSpyA).toHaveBeenCalledTimes(1);
    expect(getOffsetSpyA).not.toHaveBeenCalled();
    expect(tfA.editController?.cursorOffset).toBe(5);
    expect(tfB.editController).toBeNull();

    // 경로 2: _onClick (textEditMode=true, layoutEditMode=false, tfA가 이미 포커스된 상태에서 tfB click)
    manager.layoutEditMode = false;
    (manager as unknown as { _requestFocus: (c: unknown) => void })._requestFocus(tfA.editController);
    tfA.editController!.setCursor({ textOffset: 1 });
    clickTargetB.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true, button: 0, clientX: 50, clientY: 50 }));
    expect(focusSpyA).toHaveBeenCalledTimes(2);
    expect(getOffsetSpyA).not.toHaveBeenCalled();
    expect(tfA.editController?.cursorOffset).toBe(5);
    expect(tfB.editController).toBeNull();

    // 경로 3: _onDblClick (textEditMode=true, editableText=false인 tfB에 dblclick)
    focusSpyA.mockClear();
    tfA.editController!.setCursor({ textOffset: 1 });
    tfB.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, composed: true, button: 0, clientX: 50, clientY: 50 }));
    expect(focusSpyA).toHaveBeenCalled();
    expect(getOffsetSpyA).not.toHaveBeenCalled();
    expect(tfA.editController?.cursorOffset).toBe(5);

    docEl.remove();
  });

  it("does not transfer selection from end of A to empty B on Shift+ArrowRight", () => {
    const { docEl, manager, tfA, tfB } = setupThreadedDom("Hello");
    manager.textEditMode = true;
    manager.focusTextFrame(tfA, { cursorOffset: 5 });
    if (!manager.focusedController && tfA.editController) {
      (manager as unknown as { _requestFocus: (c: unknown) => void })._requestFocus(tfA.editController);
    }
    const focusSpyB = vi.spyOn(tfB.editController!, "focus");

    expect(manager.focusedTextFrame).toBe(tfA);
    expect(manager.transferSelectionToOwningThreadtextFrame(6, "right")).toBe(false);
    expect(manager.focusedTextFrame).toBe(tfA);
    expect(focusSpyB).not.toHaveBeenCalled();

    docEl.remove();
  });

  it("redirects C to B end when A overflows into B, while B itself stays focused on B", () => {
    const longText = "Word ".repeat(40);
    const { docEl, manager, tfB, tfC } = setupThreadedDom(longText, 12);
    manager.textEditMode = true;
    const focusSpyB = vi.spyOn(tfB.editController!, "focus");
    const focusSpyC = vi.spyOn(tfC.editController!, "focus");

    expect(manager.focusTextFrame(tfC)).toBe(true);
    expect(focusSpyB).toHaveBeenCalledTimes(1);
    expect(focusSpyC).not.toHaveBeenCalled();
    expect(tfB.editController?.cursorOffset).toBe(longText.length);

    expect(manager.focusTextFrame(tfB)).toBe(true);
    expect(focusSpyB).toHaveBeenCalledTimes(2);
    expect(focusSpyC).not.toHaveBeenCalled();

    docEl.remove();
  });

  it("does not redirect into a hidden preceding frame", () => {
    const { docEl, manager, tfA, tfB } = setupThreadedDom("Hello");
    manager.setFrameVisibility(["frame-a"], false);
    manager.textEditMode = true;
    const focusSpyB = vi.spyOn(tfB.editController!, "focus");

    expect(manager.focusTextFrame(tfB)).toBe(true);
    expect(tfA.editController).toBeNull();
    expect(focusSpyB).toHaveBeenCalledTimes(1);

    docEl.remove();
  });

  it("does not transfer cursor to empty preceding frame on left boundary transfer", () => {
    const { docEl, manager, tfA, tfB } = setupThreadedDom("Hello", 60);
    // frame-a 높이를 극소화(1mm)해 텍스트가 A에 들어가지 못하고 B부터 시작되도록 만든다.
    const frameA = docEl.querySelector("#frame-a") as HTMLElement & { height: number };
    frameA.height = 1;
    docEl.layout();
    manager.textEditMode = true;

    expect(tfA.engine?.contentFrom).toBe(0);
    expect(tfA.engine?.overflowContentFrom).toBe(0);
    expect(tfB.engine?.contentFrom).toBe(0);

    manager.focusTextFrame(tfB, { cursorOffset: 0 });
    if (!manager.focusedController && tfB.editController) {
      (manager as unknown as { _requestFocus: (c: unknown) => void })._requestFocus(tfB.editController);
    }
    const focusSpyA = vi.spyOn(tfA.editController!, "focus");

    expect(manager.focusedTextFrame).toBe(tfB);
    expect(manager.transferCursorToOwningThreadtextFrame(0, "left")).toBe(false);
    expect(manager.focusedTextFrame).toBe(tfB);
    expect(focusSpyA).not.toHaveBeenCalled();

    docEl.remove();
  });

  it("navigateByTab skips empty trailing threaded frames", () => {
    ensureJsdomShims();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = {
      id: "doc-thread-tab-skip",
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      stories: [{ id: "story-1", textFrameIds: ["tf-a", "tf-b", "tf-c"], content: "Hello" }],
      pages: [
        {
          id: "page-1",
          pageNumber: 1,
          width: 210,
          height: 297,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.25 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            { type: "frame", id: "frame-a", position: "absolute", left: 10, top: 10, width: 80, height: 60, children: { type: "text-frame", id: "tf-a", content: "" } },
            { type: "frame", id: "frame-b", position: "absolute", left: 100, top: 10, width: 80, height: 60, children: { type: "text-frame", id: "tf-b", content: "" } },
            { type: "frame", id: "frame-c", position: "absolute", left: 10, top: 100, width: 80, height: 60, children: { type: "text-frame", id: "tf-c", content: "" } },
            { type: "frame", id: "frame-d", position: "absolute", left: 100, top: 100, width: 80, height: 60, children: { type: "text-frame", id: "tf-d", content: "Other" } },
          ],
        },
      ],
    };
    docEl.layout();
    const manager = new EditManager(docEl);
    manager.textEditMode = true;

    const tfA = docEl.querySelector("#tf-a") as LayoutTextFrameElement;
    const tfB = docEl.querySelector("#tf-b") as LayoutTextFrameElement;
    const tfC = docEl.querySelector("#tf-c") as LayoutTextFrameElement;
    const tfD = docEl.querySelector("#tf-d") as LayoutTextFrameElement;
    const focusSpyA = vi.spyOn(tfA.editController!, "focus");
    const focusSpyB = vi.spyOn(tfB.editController!, "focus");
    const focusSpyC = vi.spyOn(tfC.editController!, "focus");
    const focusSpyD = vi.spyOn(tfD.editController!, "focus");

    manager.focusTextFrame(tfA, { cursorOffset: 0 });
    if (!manager.focusedController && tfA.editController) {
      (manager as unknown as { _requestFocus: (c: unknown) => void })._requestFocus(tfA.editController);
    }

    expect(manager.navigateByTab(false)).toBe(true);
    expect(focusSpyD).toHaveBeenCalledTimes(1);
    expect(focusSpyB).not.toHaveBeenCalled();
    expect(focusSpyC).not.toHaveBeenCalled();

    (manager as unknown as { _requestFocus: (c: unknown) => void })._requestFocus(tfD.editController);
    expect(manager.navigateByTab(true)).toBe(true);
    expect(focusSpyA).toHaveBeenCalledTimes(2);
    expect(focusSpyB).not.toHaveBeenCalled();
    expect(focusSpyC).not.toHaveBeenCalled();

    docEl.remove();
  });

  it("setThreadSelection clamps beyond-end focus to the last non-empty frame instead of empty trailing C", () => {
    const { docEl, manager, tfA, tfC } = setupThreadedDom("Hello");
    manager.textEditMode = true;
    const focusSpyA = vi.spyOn(tfA.editController!, "focus");
    const focusSpyC = vi.spyOn(tfC.editController!, "focus");

    expect(manager.setThreadSelection("story-1", 0, 999)).toBe(true);
    expect(focusSpyA).toHaveBeenCalledTimes(1);
    expect(focusSpyC).not.toHaveBeenCalled();
    expect(tfA.editController?.selection?.anchor.textOffset).toBe(0);
    expect(tfA.editController?.selection?.focus.textOffset).toBe(999);

    docEl.remove();
  });

  it("skips a hidden non-empty middle frame and redirects to an earlier visible non-empty frame", () => {
    const longText = "Word ".repeat(40);
    const { docEl, manager, tfA, tfB, tfC } = setupThreadedDom(longText, 12);
    // B에도 텍스트가 흘러간 상태에서 B의 부모 frame-b만 숨김 처리
    expect(tfB.engine?.contentFrom).toBeGreaterThan(0);
    const frameB = docEl.querySelector("#frame-b") as HTMLElement;
    frameB.setAttribute("data-hidden", "true");
    vi.spyOn(manager as unknown as { _isAncestorHidden: (el: Element) => boolean }, "_isAncestorHidden").mockImplementation(
      (el: Element) => el === tfB || el.closest("[data-hidden='true']") !== null,
    );

    manager.textEditMode = true;
    const focusSpyA = vi.spyOn(tfA.editController!, "focus");
    const focusSpyC = vi.spyOn(tfC.editController!, "focus");

    expect(manager.focusTextFrame(tfC)).toBe(true);
    expect(focusSpyA).toHaveBeenCalledTimes(1);
    expect(tfB.editController).toBeNull();
    expect(focusSpyC).not.toHaveBeenCalled();
    expect(tfA.editController?.cursorOffset).toBe(tfA.engine!.overflowContentFrom);

    docEl.remove();
  });

  it("navigateByTab does not skip empty B when entire story is empty and head A is hidden", () => {
    const { docEl, manager, tfA, tfB } = setupThreadedDom("");
    manager.setFrameVisibility(["frame-a"], false);
    manager.textEditMode = true;
    const focusSpyB = vi.spyOn(tfB.editController!, "focus");

    expect(manager.navigateByTab(false)).toBe(true);
    expect(tfA.editController).toBeNull();
    expect(focusSpyB).toHaveBeenCalledTimes(1);

    docEl.remove();
  });

  it("transferCursorToOwningThreadtextFrame clamps out-of-range offsets to first/last non-empty frame", () => {
    const { docEl, manager, tfA, tfB, tfC } = setupThreadedDom("Hello", 60);
    // frame-a 높이를 극소화(1mm)해 A는 비고 B만 텍스트를 갖게 만든다(A: 빈, B: 0..5, C: 빈).
    const frameA = docEl.querySelector("#frame-a") as HTMLElement & { height: number };
    frameA.height = 1;
    docEl.layout();
    manager.textEditMode = true;
    const focusSpyA = vi.spyOn(tfA.editController!, "focus");
    const focusSpyB = vi.spyOn(tfB.editController!, "focus");
    const focusSpyC = vi.spyOn(tfC.editController!, "focus");

    // C에서 story 앞(-1)으로 클램프 시 빈 A가 아니라 비어 있지 않은 첫 프레임 B(start=0)로 이동
    manager.focusTextFrame(tfC, { cursorOffset: 0 });
    if (!manager.focusedController && tfC.editController) {
      (manager as unknown as { _requestFocus: (c: unknown) => void })._requestFocus(tfC.editController);
    }
    focusSpyA.mockClear();
    focusSpyB.mockClear();
    expect(manager.transferCursorToOwningThreadtextFrame(-1, null)).toBe(true);
    expect(focusSpyB).toHaveBeenCalledTimes(1);
    expect(focusSpyA).not.toHaveBeenCalled();
    expect(tfB.editController?.cursorOffset).toBe(0);

    // A에서 story 뒤(999)로 클램프 시 빈 C가 아니라 비어 있지 않은 마지막 프레임 B(end=5)로 이동
    manager.focusTextFrame(tfA, { cursorOffset: 0 });
    if (!manager.focusedController && tfA.editController) {
      (manager as unknown as { _requestFocus: (c: unknown) => void })._requestFocus(tfA.editController);
    }
    focusSpyB.mockClear();
    focusSpyC.mockClear();
    expect(manager.transferCursorToOwningThreadtextFrame(999, null)).toBe(true);
    expect(focusSpyB).toHaveBeenCalledTimes(1);
    expect(focusSpyC).not.toHaveBeenCalled();
    expect(tfB.editController?.cursorOffset).toBe(5);

    docEl.remove();
  });
});
