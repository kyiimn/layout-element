// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { FontLoader } from "@/resource/font-loader";
import { EditManager } from "./edit-manager";
import { spliceParagraphBlocks } from "./run-map";
import { SelectionRange } from "@/types/edit/selection.type";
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

const mountDocAndFocus = (data: DocumentData, textFrameId: string) => {
  ensureJsdomShims();
  document.body.innerHTML = "";
  const docEl = new LayoutDocumentElement();
  document.body.appendChild(docEl);
  docEl.data = data;
  docEl.layout();
  const mgr = new EditManager(docEl);
  const frameEl = docEl.querySelector(`#${textFrameId}`) as unknown as {
    model?: import("@/engine/text-frame-engine").TextFrameEngine;
    editController?: unknown;
  };
  mgr.focusTextFrame(frameEl as never, { cursorOffset: 0 });
  if (!mgr.focusedController && frameEl.editController) {
    (mgr as unknown as { _requestFocus: (c: unknown) => void })._requestFocus(frameEl.editController);
  }
  const ctrl = mgr.focusedController!;
  return { docEl, mgr, frameEl, ctrl };
};

const dispatchKey = (
  ctrl: unknown,
  key: string,
  mods?: { ctrlKey?: boolean; shiftKey?: boolean; metaKey?: boolean },
) => {
  const ta = (ctrl as { _textarea: HTMLTextAreaElement })._textarea;
  ta.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...mods,
    }),
  );
};

describe("Phase 2: NamedStyleDefinition.nextStyle on Enter", () => {
  it("switches to nextStyle without cloning local overrides when Enter is pressed at end of paragraph", () => {
    const next = spliceParagraphBlocks(
      [{ styleName: "제목 1", paragraphStyle: { spaceAfter: 5 }, textStyle: { fontWeight: 700 } }],
      "제목입니다",
      5,
      0,
      "\n",
      { nextStyleName: "본문" },
    );
    expect(next).toEqual([
      { styleName: "제목 1", paragraphStyle: { spaceAfter: 5 }, textStyle: { fontWeight: 700 } },
      { styleName: "본문" },
    ]);
  });

  it("switches on Enter at paragraph end, keeps current style in middle/start, and supports cyclic Q&A styles", () => {
    const docData: DocumentData = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      styles: [
        { name: "제목 1", nextStyle: "본문", paragraphStyle: { textAlign: "left" } },
        { name: "본문", paragraphStyle: { textAlign: "justify" } },
        { name: "질문", nextStyle: "답변" },
        { name: "답변", nextStyle: "질문" },
      ],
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
              width: 100,
              height: 100,
              children: {
                type: "text-frame",
                id: "tf1",
                content: "제목입니다",
                paragraphs: [{ styleName: "제목 1", paragraphStyle: { spaceAfter: 3 } }],
              },
            },
          ],
        },
      ],
    };

    const { frameEl, ctrl } = mountDocAndFocus(docData, "tf1");
    // 단락 중간(offset 2)에서 Enter → 제목 1 유지
    ctrl.setCursor({ textOffset: 2 });
    dispatchKey(ctrl, "Enter");
    expect(frameEl.model?.paragraphs?.[0]?.styleName).toBe("제목 1");
    expect(frameEl.model?.paragraphs?.[1]?.styleName).toBe("제목 1");

    // 2번째 블록 끝(offset 6)에서 Enter → 본문으로 전환 (로컬 spaceAfter 미복제)
    ctrl.setCursor({ textOffset: 6 });
    dispatchKey(ctrl, "Enter");
    expect(frameEl.model?.paragraphs?.[2]).toEqual({ styleName: "본문" });
  });

  it("handles frame-level styleName promotion and cyclic nextStyle transitions", () => {
    const docData: DocumentData = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      styles: [
        { name: "질문", nextStyle: "답변" },
        { name: "답변", nextStyle: "질문" },
      ],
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
              width: 100,
              height: 100,
              children: {
                type: "text-frame",
                id: "tf1",
                styleName: "질문",
                content: "Q1",
              },
            },
          ],
        },
      ],
    };

    const { frameEl, ctrl } = mountDocAndFocus(docData, "tf1");
    // 프레임 수준 styleName: "질문"의 끝(offset 2)에서 Enter → 0번은 프레임 기본("질문") 유지, 1번만 "답변"
    ctrl.setCursor({ textOffset: 2 });
    dispatchKey(ctrl, "Enter");
    expect(frameEl.model?.paragraphs?.[0]).toEqual({});
    expect(frameEl.model?.paragraphs?.[1]).toEqual({ styleName: "답변" });

    // 1번 블록("답변") 끝(offset 3)에서 Enter → 2번 블록은 다시 "질문"
    ctrl.setCursor({ textOffset: 3 });
    dispatchKey(ctrl, "Enter");
    expect(frameEl.model?.paragraphs?.[2]).toEqual({ styleName: "질문" });
  });

  it("prioritizes empty-line list exit over nextStyle on Enter", () => {
    const docData: DocumentData = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      styles: [
        { name: "목록", nextStyle: "본문", paragraphStyle: { listStyle: { type: "bullet" } } },
        { name: "본문" },
      ],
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
              width: 100,
              height: 100,
              children: {
                type: "text-frame",
                id: "tf1",
                content: "항목\n",
                paragraphs: [{ styleName: "목록" }, { styleName: "목록" }],
              },
            },
          ],
        },
      ],
    };

    const { frameEl, ctrl } = mountDocAndFocus(docData, "tf1");
    ctrl.setCursor({ textOffset: 3 });
    dispatchKey(ctrl, "Enter");
    // 새 줄바꿈 없이 2번째 블록의 listStyle만 해제된다
    expect(frameEl.model?.plainText).toBe("항목\n");
    expect(frameEl.model?.paragraphs?.[1]?.paragraphStyle?.listStyle).toEqual({ type: "none" });
  });

  it("commits both newline and nextStyle transition atomically for single-step Undo/Redo snapshot", () => {
    const docData: DocumentData = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      styles: [
        { name: "제목 1", nextStyle: "본문" },
        { name: "본문" },
      ],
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
              width: 100,
              height: 100,
              children: {
                type: "text-frame",
                id: "tf1",
                content: "제목",
                paragraphs: [{ styleName: "제목 1" }],
              },
            },
          ],
        },
      ],
    };

    const { docEl, frameEl, ctrl } = mountDocAndFocus(docData, "tf1");
    const activeMgr = (ctrl as unknown as { _manager: EditManager })._manager;
    const snapshots: DocumentData[] = [structuredClone(docEl.data)];
    activeMgr.addEventListener("textChange", () => {
      snapshots.push(structuredClone(docEl.data));
    });

    ctrl.setCursor({ textOffset: 2 });
    dispatchKey(ctrl, "Enter");
    (ctrl as unknown as { _commitPendingInput: () => void })._commitPendingInput();

    expect(snapshots).toHaveLength(2);
    expect(frameEl.model?.plainText).toBe("제목\n");
    expect(frameEl.model?.paragraphs).toEqual([
      { styleName: "제목 1" },
      { styleName: "본문" },
    ]);

    // Undo 스냅샷 복원 → 텍스트와 styleName이 단일 스텝으로 함께 원복
    docEl.data = snapshots[0]!;
    docEl.layout();
    const restoredTf = docEl.querySelector("#tf1") as unknown as {
      model?: import("@/engine/text-frame-engine").TextFrameEngine;
    };
    expect(restoredTf.model?.plainText).toBe("제목");
    expect(restoredTf.model?.paragraphs).toEqual([{ styleName: "제목 1" }]);

    // Redo 스냅샷 복원 → 텍스트와 styleName 전환이 함께 재적용
    docEl.data = snapshots[1]!;
    docEl.layout();
    const redoneTf = docEl.querySelector("#tf1") as unknown as {
      model?: import("@/engine/text-frame-engine").TextFrameEngine;
    };
    expect(redoneTf.model?.plainText).toBe("제목\n");
    expect(redoneTf.model?.paragraphs).toEqual([
      { styleName: "제목 1" },
      { styleName: "본문" },
    ]);
  });

  it("uses startBlock styleName when Enter is pressed with a multi-block selection ending at endBlock end", () => {
    const docData: DocumentData = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      styles: [
        { name: "제목 1", nextStyle: "본문" },
        { name: "본문", nextStyle: "각주" },
        { name: "각주" },
      ],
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
              width: 100,
              height: 100,
              children: {
                type: "text-frame",
                id: "tf1",
                content: "제목\n본문",
                paragraphs: [{ styleName: "제목 1" }, { styleName: "본문" }],
              },
            },
          ],
        },
      ],
    };

    const { frameEl, ctrl } = mountDocAndFocus(docData, "tf1");
    // block 0 ("제목") 중간(offset 2)부터 block 1 ("본문") 끝(offset 5)까지 선택 후 Enter
    ctrl.setSelection(SelectionRange.fromOffsets(2, 5));
    dispatchKey(ctrl, "Enter");

    expect(frameEl.model?.paragraphs).toEqual([
      { styleName: "제목 1" },
      { styleName: "본문" },
    ]);
  });

  it("applies nextStyle chain across selected blocks via EditManager.applyStyleNameThenNext", () => {
    const docData: DocumentData = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      styles: [
        { name: "제목", nextStyle: "부제" },
        { name: "부제", nextStyle: "본문" },
        { name: "본문" },
      ],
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
              width: 100,
              height: 100,
              children: {
                type: "text-frame",
                id: "tf1",
                content: "첫줄\n둘째\n셋째\n넷째",
                paragraphs: [
                  { paragraphStyle: { spaceAfter: 4 } },
                  {},
                  {},
                  {},
                ],
              },
            },
          ],
        },
      ],
    };

    const { mgr, frameEl, ctrl } = mountDocAndFocus(docData, "tf1");
    ctrl.setSelection(SelectionRange.fromOffsets(0, 11));
    expect(mgr.applyStyleNameThenNext("제목")).toBe(true);
    expect(frameEl.model?.paragraphs).toEqual([
      { styleName: "제목" },
      { styleName: "부제" },
      { styleName: "본문" },
      { styleName: "본문" },
    ]);
  });

  it("applies nextStyle chain across multiple selected frames without clobbering and syncs document list counters", () => {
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
      lists: [{ name: "sec" }],
      styles: [
        {
          name: "제목",
          nextStyle: "부제",
          paragraphStyle: { listStyle: { type: "decimal", listName: "sec", format: "{n}." } },
        },
        { name: "부제", nextStyle: "본문" },
        { name: "본문" },
      ],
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
                content: "단일",
              },
            },
            {
              type: "frame",
              id: "f2",
              position: "absolute",
              left: 10,
              top: 60,
              width: 80,
              height: 40,
              children: {
                type: "text-frame",
                id: "tf2",
                content: "첫줄\n둘째\n셋째",
              },
            },
            {
              type: "frame",
              id: "f3",
              position: "absolute",
              left: 10,
              top: 110,
              width: 80,
              height: 40,
              children: {
                type: "text-frame",
                id: "tf3",
                content: "후속",
                paragraphs: [{ paragraphStyle: { listStyle: { type: "decimal", listName: "sec", format: "{n}." } } }],
              },
            },
          ],
        },
      ],
    };

    docEl.data = docData;
    docEl.layout();
    const mgr = new EditManager(docEl);
    const tf1 = docEl.querySelector("#tf1") as unknown as {
      styleName?: string;
      model?: import("@/engine/text-frame-engine").TextFrameEngine;
    };
    const tf2 = docEl.querySelector("#tf2") as unknown as {
      model?: import("@/engine/text-frame-engine").TextFrameEngine;
    };
    const tf3 = docEl.querySelector("#tf3") as unknown as {
      model?: import("@/engine/text-frame-engine").TextFrameEngine;
    };

    expect(tf3.model?.columnContents[0]?.[0]?.listMarker?.text).toBe("1.");

    expect(mgr.selectLayout(["f1", "f2"])).toBe(true);
    expect(mgr.applyStyleNameThenNext("제목")).toBe(true);

    expect(tf1.styleName).toBe("제목");
    expect(tf2.model?.paragraphs).toEqual([
      { styleName: "제목" },
      { styleName: "부제" },
      { styleName: "본문" },
    ]);
    expect(tf3.model?.columnContents[0]?.[0]?.listMarker?.text).toBe("3.");
  });
});
