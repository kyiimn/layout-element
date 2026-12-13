// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { FontLoader } from "@/resource/font-loader";
import { EditManager } from "./edit-manager";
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

describe("TextEditController — 조합 중 textarea 소유권 (공유 세션)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  const sessionOf = (controller: unknown): { isComposing: boolean } =>
    (controller as unknown as { _textInput: { isComposing: boolean } })._textInput;

  it("defers postRender window sync and rejects external content during composition, syncing once after compositionend (AC-BODY-3)", () => {
    const { manager, tfEl, controller, textarea } = setupEditor("abc");
    manager.focusTextFrame(tfEl as never, { cursorOffset: 3 });

    dispatchComposition(textarea, "compositionstart", "");
    textarea.value = "abc가";
    dispatchComposition(textarea, "compositionupdate", "가");
    expect(sessionOf(controller).isComposing).toBe(true);
    expect((controller as unknown as { _textInput: { compositionData: string } })._textInput.compositionData).toBe("가");

    // 조합 중 — postRender의 window sync는 세션 보류로 textarea를 쓰지 않는다
    const setSel = vi.spyOn(textarea, "setSelectionRange");
    (controller as unknown as { postRender: (fullRebuild?: boolean) => void }).postRender(false);
    expect(textarea.value).toBe("abc가"); // textarea 불변 — 네이티브 IME 소유
    expect(setSel).not.toHaveBeenCalled();

    // 조합 중 — 사용자 주입은 거부 계약(canApplyExternalContent = false)
    const applied = (controller as unknown as {
      applyExternalContent: (content: string) => boolean;
    }).applyExternalContent("외부주입");
    expect(applied).toBe(false);
    expect(textarea.value).toBe("abc가");
    expect(setSel).not.toHaveBeenCalled();

    // 조합 종료 — window diff 후 세션 flush, 이후 postRenderer sync는 즉시 복귀
    textarea.value = "abc가";
    textarea.setSelectionRange(4, 4);
    dispatchComposition(textarea, "compositionend", "가");
    expect(sessionOf(controller).isComposing).toBe(false);
    setSel.mockClear();
    (controller as unknown as { postRender: (fullRebuild?: boolean) => void }).postRender(false);
    expect(textarea.value).toBe("abc가");
    expect(setSel).toHaveBeenCalled();
    setSel.mockRestore();
  });
  it("parks textarea selection at the composition start on cursor keys (AC-K-1)", () => {
    const { manager, tfEl, controller, textarea } = setupEditor("abc");
    manager.focusTextFrame(tfEl as never, { cursorOffset: 3 });

    dispatchComposition(textarea, "compositionstart", "");
    textarea.value = "abc가";
    dispatchComposition(textarea, "compositionupdate", "가");
    const offsetBefore = (controller as unknown as { cursorOffset: number }).cursorOffset;

    const arrow = new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true });
    textarea.dispatchEvent(arrow);
    expect(arrow.defaultPrevented).toBe(true);
    expect(textarea.selectionStart).toBe(3);
    expect(textarea.selectionEnd).toBe(3);
    expect((controller as unknown as { cursorOffset: number }).cursorOffset).toBe(offsetBefore);
    expect(sessionOf(controller).isComposing).toBe(true);

    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    textarea.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(sessionOf(controller).isComposing).toBe(false);
  });

  it("선택 위 조합 취소가 선택 구간을 복원한다(S-MECH — 각주와 동일 결함)", () => {
    const { manager, tfEl, model, textarea } = setupEditor("가나다라마바사");
    manager.focusTextFrame(tfEl as never, { selection: SelectionRange.fromOffsets(1, 4) });

    dispatchComposition(textarea, "compositionstart", "");
    textarea.value = "가ㄴ마바사";
    dispatchComposition(textarea, "compositionupdate", "ㄴ");
    // 선택 구간 "나다라"가 조합으로 대체된다(임시)
    expect(model.plainText).toBe("가ㄴ마바사");

    textarea.dispatchEvent(new Event("compositioncancel", { bubbles: true }));
    // 취소가 선택 구간까지 복원해야 한다
    expect(model.plainText).toBe("가나다라마바사");
  });
});
