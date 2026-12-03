// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { FontLoader } from "@/resource/font-loader";
import { EditManager } from "./edit-manager";
import type { DocumentData } from "@/types";
import type { LayoutTextFrameElement } from "@/components";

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
              { setProperty: () => {}, removeProperty: () => "" } as unknown as Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: () => string },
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

describe("Define Lists (listName) — DOM & EditManager realtime propagation", () => {
  it("propagates listName counters to subsequent non-threaded page DOM when editing the first frame", () => {
    ensureJsdomShims();
    document.body.innerHTML = "";
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);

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
                content: "첫번째",
                paragraphs: [
                  { paragraphStyle: { listStyle: { type: "decimal", listName: "figure", format: "그림 {n}." } } },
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
                content: "두번째",
                paragraphs: [
                  { paragraphStyle: { listStyle: { type: "decimal", listName: "figure", format: "그림 {n}." } } },
                ],
              },
            },
          ],
        },
      ],
    };

    docEl.data = docData;
    docEl.layout();

    const mgr = new EditManager(docEl);
    const tf1 = docEl.querySelector("#tf1") as unknown as LayoutTextFrameElement;
    const tf2 = docEl.querySelector("#tf2") as unknown as LayoutTextFrameElement;

    expect(tf1.model?.columnContents[0]?.[0]?.listMarker?.text).toBe("그림 1.");
    expect(tf2.model?.columnContents[0]?.[0]?.listMarker?.text).toBe("그림 2.");

    // 1페이지 비스레드 프레임에 포커스 후 Enter를 입력해 항목 1줄을 추가하고 커밋
    mgr.focusTextFrame(tf1, { cursorOffset: 3 });
    if (!mgr.focusedController && tf1.editController) {
      (mgr as unknown as { _requestFocus: (c: unknown) => void })._requestFocus(tf1.editController);
    }
    const ctrl = mgr.focusedController!;
    ctrl.setCursor({ textOffset: 3 });
    const ta = (ctrl as unknown as { _textarea: HTMLTextAreaElement })._textarea;
    const syncSpy = vi.spyOn(docEl, "syncDocumentListCounters");
    const tf2RenderSpy = vi.spyOn(tf2, "render");
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(tf1.model?.plainText).toBe("첫번째\n");
    (ctrl as unknown as { _commitPendingInput: () => void })._commitPendingInput();

    // 수동 resolveDocumentListCounters 호출 없이도 2페이지 비스레드 프레임이 즉시 "그림 3."으로 갱신되고 DOM render()도 호출되어야 한다
    expect((docEl as unknown as { _engine: { findEngineById: (id: string) => unknown } })._engine.findEngineById("tf1")).toBe(tf1.model);
    expect(tf1.model?.getFinalNamedListStates().get("figure")?.counters).toEqual([2]);
    expect(syncSpy).toHaveBeenCalled();
    expect(syncSpy).toHaveReturnedWith(true);
    expect(tf1.model?.paragraphs).toHaveLength(2);
    expect(tf2.model?.columnContents[0]?.[0]?.listMarker?.text).toBe("그림 3.");
    expect(tf2RenderSpy).toHaveBeenCalled();

    // lists가 docEl.data round-trip에 보존되고 updateListDefinitions로 즉시 반영된다
    expect(docEl.data.lists).toEqual([{ name: "figure" }]);
    docEl.updateListDefinitions([{ name: "figure", continueAcrossPages: false }]);
    expect(docEl.data.lists).toEqual([{ name: "figure", continueAcrossPages: false }]);
    expect(tf2.model?.columnContents[0]?.[0]?.listMarker?.text).toBe("그림 1.");
  });
});
