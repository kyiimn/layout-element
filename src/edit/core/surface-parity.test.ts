// @vitest-environment jsdom
import "@/components";
import { describe, expect, it, vi, afterEach } from "vitest";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { FontLoader } from "@/resource/font-loader";
import { ColorRegistry } from "@/resource/color-registry";
import { EditManager } from "../edit-manager";
import { inlineToPlain } from "../run-map";
import type { EditableTextSurface } from "./editable-text-surface";
import type { DocumentData } from "@/types";
import { copySelection, cutSelection, pastePlainText } from "./clipboard";
import { CURSOR_WIDTH_PX } from "@/constants/defaults";

/**
 * 표면 파리티 코퍼스 (§9.2 — S-MECH 규율의 실행 장치).
 *
 * 같은 시나리오(행)를 본문·각주 픽스처 두 표면에 동일 실행·평가한다. 실행기는
 * 항상 두 표면을 모두 순회하므로 어느 한 표면이 같은 시나리오를 만족하지
 * 못하면(미구현·결과 불일치) 해당 행이 실패한다. 그룹별 최소 행 수 표가 함께
 * 단언되어 코퍼스의 축소(행 삭제)를 막는다.
 */

/** 본문 픽스처가 포커스 기록에 소비하는 텍스트 프레임 요소형 — 표면 고유 단어를 코어 디렉터리에 두지 않는다(§9.4). */
type FocusableTextFrame = Exclude<Parameters<EditManager["focusTextFrame"]>[0], string>;

type ParityKind = "body" | "note";

/** 행 실행에 필요한 표면 핸들 — 본문·각주가 같은 모양으로 공급된다. */
type ParitySurface = {
  readonly kind: ParityKind;
  readonly surface: EditableTextSurface;
  readonly manager: EditManager;
  /** 커밋 DOM textarea(IME·입력 경로). */
  readonly textarea: HTMLTextAreaElement;
  /** 표면의 프레임 요소 — 수명(ND-1) 행이 현재 DOM의 textarea 동일성을 재질의한다. */
  readonly frameEl: HTMLElement;
  /** 엔진에 기록된 현재 논리 평문. */
  readonly committedPlainText: () => string;
};

type ParityGroup =
  | "cursor"
  | "selection"
  | "ime"
  | "clipboard"
  | "style"
  | "display"
  | "lifetime"
  | "paragraph-style";

type ParityRow = {
  name: string;
  group: ParityGroup;
  /** 행 전용 픽스처 텍스트(생략 시 기본 "apple banana cherry"). */
  text?: string;
  run: (t: ParitySurface) => void | Promise<void>;
};

/** §9.2 그룹별 최소 행 수 — 두 표면 모두에서 채워진다. */
const GROUP_MIN_ROWS: readonly { group: ParityGroup; min: number }[] = [
  { group: "cursor", min: 8 },
  { group: "selection", min: 6 },
  { group: "ime", min: 5 },
  { group: "clipboard", min: 4 },
  { group: "style", min: 3 },
  { group: "display", min: 1 },
  { group: "lifetime", min: 3 },
  { group: "paragraph-style", min: 2 },
];

/**
 * 외부 sync 트리거 — 소유권 행이 소비하는 표면별 진입점.
 * 본문은 렌 후 window sync(`postRender`), 각주는 외부 재동기(`resync`)가
 * 같은 "조합 중 textarea 무변경" 계약 위에서 만난다(계획 §5 WU-3.1).
 */
const triggerExternalSync = (t: ParitySurface): void => {
  if (t.kind === "body") {
    (t.surface as unknown as { postRender: (fullRebuild?: boolean) => void }).postRender(false);
  } else {
    (t.surface as unknown as { resync: () => void }).resync();
  }
};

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
  cr.init({ K100: { c: 0, m: 0, y: 0, k: 255 } }).catch(() => {});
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
  if (navigator.clipboard === undefined) {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (_text: string) => undefined },
    });
  }
};

const findTextarea = (frameEl: HTMLElement, kind: ParityKind): HTMLTextAreaElement | null => {
  // 프레임 고유 TextEditController textarea와 세션 textarea가 같은 shadow root에
  // 존재할 수 있다 — dataset으로 각 표면의 것을 정확히 선택한다.
  return kind === "note"
    ? (frameEl.shadowRoot ?? frameEl).querySelector("textarea[data-footnote-edit]")
    : (frameEl.shadowRoot ?? frameEl).querySelector("textarea:not([data-footnote-edit])");
};

const fail = (reason: string): never => {
  throw new Error(reason);
};

const makeBodySurface = (arg: { text: string }): ParitySurface => {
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
            children: { type: "text-frame", id: "tf1", content: arg.text },
          },
        ],
      },
    ],
  };
  docEl.data = docData;
  docEl.layout();
  const manager = docEl.editManager ?? new EditManager(docEl);
  const tfEl = docEl.querySelector("#tf1") as FocusableTextFrame | null;
  if (tfEl === null) throw new Error("body fixture frame missing");
  manager.focusTextFrame(tfEl, { cursorOffset: 0 });
  return {
    kind: "body",
    surface: tfEl.editController as unknown as EditableTextSurface,
    manager,
    textarea: findTextarea(tfEl, "body") ?? fail("body fixture textarea missing"),
    frameEl: tfEl,
    committedPlainText: () => tfEl.model?.plainText ?? "",
  };
}

const makeNoteSurface = (arg: { text: string }): ParitySurface => {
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
    footnotes: [{ id: "fn-1", content: arg.text }],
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
            children: { type: "text-frame", id: "tf1" },
          },
        ],
      },
    ],
  };
  docEl.data = docData;
  docEl.layout();
  docEl.layout();
  const manager = docEl.editManager ?? new EditManager(docEl);
  manager.textEditMode = true;
  const tfEl = docEl.querySelector("#tf1") as FocusableTextFrame | null;
  if (tfEl === null) throw new Error("note fixture frame missing");
  tfEl.renderMode = "dom";
  tfEl.flushRender?.();
  manager.focusNote("fn-1", 0, tfEl);
  const session = manager.noteEditSession;
  if (session === null) throw new Error("note fixture session missing");
  return {
    kind: "note",
    surface: session as unknown as EditableTextSurface,
    manager,
    textarea: findTextarea(tfEl, "note") ?? fail("note fixture textarea missing"),
    frameEl: tfEl,
    committedPlainText: () => {
      const note = manager.readFootnote("fn-1");
      return note === undefined ? "" : inlineToPlain(note.content).text;
    },
  };
}

const composeData = (
  textarea: HTMLTextAreaElement,
  type: "compositionstart" | "compositionupdate" | "compositionend" | "compositioncancel",
  data: string,
): void => {
  const evt = new Event(type, { bubbles: true }) as CompositionEvent;
  Object.defineProperty(evt, "data", { value: data });
  textarea.dispatchEvent(evt);
};

/** textarea에 평문 타이핑(offset 위치에 삽입 — 값 + caret + input 이벤트 + 확정). */
const typeTextAt = (t: ParitySurface, offset: number, text: string): void => {
  t.textarea.value = t.textarea.value.slice(0, offset) + text + t.textarea.value.slice(offset);
  const caret = offset + text.length;
  t.textarea.setSelectionRange(caret, caret);
  t.textarea.dispatchEvent(new Event("input", { bubbles: true }));
  t.surface.commit("input");
};

const dispatchKey = (t: ParitySurface, key: string, init: KeyboardEventInit = {}): void => {
  t.textarea.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
};

const currentTextarea = (t: ParitySurface): HTMLTextAreaElement =>
  findTextarea(t.frameEl, t.kind) ?? fail("textarea lost");

const currentOffset = (t: ParitySurface): number => {
  if (t.kind === "note") return t.manager.focusedNote?.noteOffset ?? -1;
  return t.manager.cursorOffset ?? -1;
};

const currentSelection = (t: ParitySurface): { start: number; end: number } | null => {
  if (t.kind === "note") return t.manager.focusedNote?.selection ?? null;
  const selection = t.manager.selection?.normalized();
  return selection === undefined
    ? null
    : { start: selection.start.textOffset, end: selection.end.textOffset };
};

/** 표면 API가 돌려주는 캐럿 rect 중심으로 실제 mousedown/mousemove/mouseup 드래그를 만든다. */
const dragSelect = async (t: ParitySurface, from: number, to: number): Promise<void> => {
  const fromRect = t.surface.getCursorRect(from, "start");
  const toRect = t.surface.getCursorRect(to, "start");
  if (fromRect === null || toRect === null) throw new Error("drag rect missing");
  const fromPoint = { x: fromRect.left + fromRect.width / 2, y: fromRect.top + fromRect.height / 2 };
  const toPoint = { x: toRect.left + toRect.width / 2, y: toRect.top + toRect.height / 2 };
  const target = t.kind === "note"
    ? (t.frameEl.shadowRoot?.querySelector("[data-footnote-id]") ?? t.frameEl)
    : (t.frameEl.shadowRoot?.querySelector("[data-interaction-layer]") ?? t.frameEl);
  target.dispatchEvent(new MouseEvent("mousedown", {
    button: 0,
    clientX: fromPoint.x,
    clientY: fromPoint.y,
    bubbles: true,
    cancelable: true,
  }));
  document.dispatchEvent(new MouseEvent("mousemove", { clientX: toPoint.x, clientY: toPoint.y, bubbles: true }));
  // mouseup은 대기 중인 rAF 드래그를 두 표면 모두에서 즉시 플러시한다.
  document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
};

// ── 행 정의 ────────────────────────────────────────────────────────────────

const PARITY_ROWS: readonly ParityRow[] = [
  // ── 커서 ──
  {
    name: "getCursorRect가 공유 커서 폭(2px)으로 사각을 돌려준다",
    group: "cursor",
    run: (t) => {
      const rect = t.surface.getCursorRect(1, "start");
      expect(rect).not.toBeNull();
      if (!rect) return;
      expect(rect.width).toBe(CURSOR_WIDTH_PX);
    },
  },
  {
    name: "getLineAt가 오프셋을 포함하는 라인을 돌려준다",
    group: "cursor",
    run: (t) => {
      const line = t.surface.getLineAt(1);
      expect(line).not.toBeNull();
      if (!line) return;
      expect(line.start).toBeLessThanOrEqual(1);
      expect(line.end).toBeGreaterThan(1);
    },
  },
  {
    name: "wordRangeAt·paragraphRangeAt가 단어·문단 경계를 동일하게 산정한다",
    group: "cursor",
    run: (t) => {
      expect(t.surface.wordRangeAt(0)).toEqual({ start: 0, end: 5 });
      expect(t.surface.wordRangeAt(8)).toEqual({ start: 6, end: 12 });
      expect(t.surface.paragraphRangeAt(0)).toEqual({ start: 0, end: 19 });
      expect(t.surface.paragraphRangeAt(14)).toEqual({ start: 0, end: 19 });
    },
  },
  {
    name: "hitTest가 캐럿 기하 근처 점을 같은 오프셋으로 배치한다",
    group: "cursor",
    run: (t) => {
      // 엔진 기하 파생 점 — 오프셋 2 캐럿의 좌반점을 히트하면 2를 돌려준다.
      const caret = t.surface.getCursorRect(2, "start");
      expect(caret).not.toBeNull();
      if (!caret) return;
      const hit = t.surface.hitTest({ x: caret.left + caret.width * 0.25, y: caret.top + caret.height / 2 });
      expect(hit).not.toBeNull();
      if (!hit) return;
      expect(hit.offset).toBe(2);
    },
  },

  {
    name: "ArrowLeft/Right가 오프셋을 1씩 이동한다",
    group: "cursor",
    text: "abcdef",
    run: (t) => {
      dispatchKey(t, "ArrowRight");
      expect(currentOffset(t)).toBe(1);
      dispatchKey(t, "ArrowLeft");
      expect(currentOffset(t)).toBe(0);
    },
  },
  {
    name: "Home/End가 시각 라인 경계로 이동한다",
    group: "cursor",
    text: "abcdef",
    run: (t) => {
      dispatchKey(t, "ArrowRight");
      dispatchKey(t, "ArrowRight");
      dispatchKey(t, "End");
      expect(currentOffset(t)).toBe(6);
      dispatchKey(t, "Home");
      expect(currentOffset(t)).toBe(0);
    },
  },
  {
    name: "Ctrl+화살표가 단어 경계로 이동한다",
    group: "cursor",
    text: "alpha beta gamma",
    run: (t) => {
      dispatchKey(t, "ArrowRight", { ctrlKey: true });
      const afterFirst = currentOffset(t);
      expect(afterFirst).toBe(6);
    },
  },
  {
    name: "ArrowDown/Up이 세로로 이동하고 같은 열로 복귀한다",
    group: "cursor",
    text: "aaaa\nbbbb\ncccc",
    run: (t) => {
      dispatchKey(t, "ArrowRight");
      dispatchKey(t, "ArrowRight");
      expect(currentOffset(t)).toBe(2);
      dispatchKey(t, "ArrowDown");
      const down = currentOffset(t);
      expect(down).toBe(7);
      dispatchKey(t, "ArrowUp");
      expect(currentOffset(t)).toBe(2);
    },
  },

  // ── 선택 ──
  {
    name: "getSelectionRects가 선택 범위의 사각을 계산한다",
    group: "selection",
    run: (t) => {
      const rects = t.surface.getSelectionRects(1, 5);
      expect(rects.length).toBeGreaterThan(0);
      for (const r of rects) {
        expect(Number.isFinite(r.left)).toBe(true);
        expect(Number.isFinite(r.top)).toBe(true);
        expect(r.width).toBeGreaterThanOrEqual(0);
        expect(r.height).toBeGreaterThanOrEqual(0);
      }
    },
  },
  {
    name: "Ctrl+A가 논리 텍스트 전체를 선택한다",
    group: "selection",
    run: (t) => {
      dispatchKey(t, "a", { ctrlKey: true });
      const sel =
        t.kind === "body"
          ? (() => {
              const s = t.manager.selection?.normalized();
              return s === undefined ? null : { start: s.start.textOffset, end: s.end.textOffset };
            })()
          : (t.manager.focusedNote?.selection ?? null);
      expect(sel).toEqual({ start: 0, end: t.surface.length });
    },
  },

  {
    name: "Shift+ArrowRight가 선택을 한 글자 확장한다",
    group: "selection",
    text: "abcdef",
    run: (t) => {
      dispatchKey(t, "ArrowRight", { shiftKey: true });
      expect(currentSelection(t)).toEqual({ start: 0, end: 1 });
    },
  },
  {
    name: "Shift+End가 라인 끝까지 선택한다",
    group: "selection",
    text: "abcdef",
    run: (t) => {
      dispatchKey(t, "End", { shiftKey: true });
      expect(currentSelection(t)).toEqual({ start: 0, end: 6 });
    },
  },
  {
    name: "드래그가 시작·끝 오프셋 범위를 선택한다",
    group: "selection",
    text: "abcdef",
    run: async (t) => {
      await dragSelect(t, 1, 4);
      expect(currentSelection(t)).toEqual({ start: 1, end: 4 });
    },
  },
  {
    name: "더블클릭 단어 범위가 선택 사각을 만든다",
    group: "selection",
    text: "alpha beta",
    run: (t) => {
      const range = t.surface.wordRangeAt(2);
      expect(range).toEqual({ start: 0, end: 5 });
      if (!range) return;
      const rects = t.surface.getSelectionRects(range.start, range.end);
      expect(rects.length).toBeGreaterThan(0);
    },
  },
  {
    name: "트리플클릭 문단 범위가 문단 경계를 덮는다",
    group: "selection",
    text: "aa\nbb\ncc",
    run: (t) => {
      const range = t.surface.paragraphRangeAt(4);
      expect(range).not.toBeNull();
      if (!range) return;
      expect(range.start).toBe(3);
      expect(range.end).toBe(5);
    },
  },
  {
    name: "Shift+Down이 개행 경계를 넘어 선택을 확장한다",
    group: "selection",
    text: "aa\nbb\ncc",
    run: (t) => {
      dispatchKey(t, "ArrowDown", { shiftKey: true });
      const sel = currentSelection(t);
      expect(sel).not.toBeNull();
      if (!sel) return;
      expect(sel.start).toBe(0);
      expect(sel.end).toBe(3);
    },
  },
  {
    name: "동일 글자 내 미세 드래그(focusOffset === anchor) 시 선택을 만들지 않고 커서를 유지한다",
    group: "selection",
    text: "alpha",
    run: async (t) => {
      const selEnd = vi.fn();
      const selStart = vi.fn();
      t.manager.addEventListener("selectionStart", selStart);
      t.manager.addEventListener("selectionEnd", selEnd);
      try {
        await dragSelect(t, 2, 2);
        expect(currentSelection(t)).toBeNull();
        expect(currentOffset(t)).toBe(2);
        expect(selStart).not.toHaveBeenCalled();
        expect(selEnd).not.toHaveBeenCalled();
      } finally {
        t.manager.removeEventListener("selectionStart", selStart);
        t.manager.removeEventListener("selectionEnd", selEnd);
      }
    },
  },
  {
    name: "역방향 드래그 후 Shift+ArrowLeft·Shift+Click이 원래 앵커를 유지하고 selection 이벤트를 발행한다",
    group: "selection",
    text: "abcdef",
    run: async (t) => {
      await dragSelect(t, 5, 2);
      expect(currentSelection(t)).toEqual({ start: 2, end: 5 });
      dispatchKey(t, "ArrowLeft", { shiftKey: true });
      expect(currentSelection(t)).toEqual({ start: 1, end: 5 });

      const selStart = vi.fn();
      const selEnd = vi.fn();
      t.manager.addEventListener("selectionStart", selStart);
      t.manager.addEventListener("selectionEnd", selEnd);
      try {
        const targetRect = t.surface.getCursorRect(0, "start");
        if (targetRect === null) throw new Error("shift-click rect missing");
        const target = t.kind === "note"
          ? (t.frameEl.shadowRoot?.querySelector("[data-footnote-id]") ?? t.frameEl)
          : (t.frameEl.shadowRoot?.querySelector("[data-interaction-layer]") ?? t.frameEl);
        target.dispatchEvent(new MouseEvent("mousedown", {
          button: 0,
          shiftKey: true,
          clientX: targetRect.left + targetRect.width / 2,
          clientY: targetRect.top + targetRect.height / 2,
          bubbles: true,
          cancelable: true,
        }));
        document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        target.dispatchEvent(new MouseEvent("click", {
          button: 0,
          shiftKey: true,
          clientX: targetRect.left + targetRect.width / 2,
          clientY: targetRect.top + targetRect.height / 2,
          bubbles: true,
          cancelable: true,
        }));
        expect(currentSelection(t)).toEqual({ start: 0, end: 5 });
        expect(selStart).toHaveBeenCalledTimes(1);
        expect(selEnd).toHaveBeenCalledTimes(1);
      } finally {
        t.manager.removeEventListener("selectionStart", selStart);
        t.manager.removeEventListener("selectionEnd", selEnd);
      }
    },
  },
  {
    name: "우클릭(button === 2) mousedown은 선택·커서를 변경하지 않는다",
    group: "selection",
    text: "abcdef",
    run: (t) => {
      dispatchKey(t, "ArrowRight");
      expect(currentOffset(t)).toBe(1);
      const rect = t.surface.getCursorRect(4, "start");
      if (rect === null) throw new Error("right-click rect missing");
      const target = t.kind === "note"
        ? (t.frameEl.shadowRoot?.querySelector("[data-footnote-id]") ?? t.frameEl)
        : (t.frameEl.shadowRoot?.querySelector("[data-interaction-layer]") ?? t.frameEl);
      target.dispatchEvent(new MouseEvent("mousedown", {
        button: 2,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        bubbles: true,
        cancelable: true,
      }));
      expect(currentOffset(t)).toBe(1);
      expect(currentSelection(t)).toBeNull();
    },
  },
  // ── IME ──
  {
    name: "조합이 끝나면 같은 최종 본문으로 확정한다",
    group: "ime",
    run: (t) => {
      t.textarea.setSelectionRange(0, 0);
      composeData(t.textarea, "compositionstart", "");
      t.textarea.value = `ㅎ${t.textarea.value}`;
      t.textarea.setSelectionRange(1, 1);
      t.textarea.dispatchEvent(new Event("input", { bubbles: true }));
      t.textarea.value = `하${t.textarea.value.slice(1)}`;
      composeData(t.textarea, "compositionupdate", "하");
      composeData(t.textarea, "compositionend", "하");
      t.surface.commit("composition");
      expect(t.committedPlainText()).toBe("하apple banana cherry");
    },
  },
  {
    name: "조합 취소는 엔진 본문을 바꾸지 않는다",
    group: "ime",
    run: (t) => {
      t.textarea.setSelectionRange(0, 0);
      composeData(t.textarea, "compositionstart", "");
      t.textarea.value = `ㅎ${t.textarea.value}`;
      t.textarea.setSelectionRange(1, 1);
      t.textarea.dispatchEvent(new Event("input", { bubbles: true }));
      composeData(t.textarea, "compositioncancel", "");
      t.surface.commit("composition");
      expect(t.committedPlainText()).toBe("apple banana cherry");
    },
  },
  {
    name: "조합 중 본문에 조합 텍스트가 반영되고 후속 update에서 교체된다",
    group: "ime",
    run: (t) => {
      t.textarea.setSelectionRange(0, 0);
      composeData(t.textarea, "compositionstart", "");
      composeData(t.textarea, "compositionupdate", "하");
      expect(t.committedPlainText()).toBe("하apple banana cherry");
      // 후속 compositionupdate는 이전 조합 텍스트를 교체한다 (중복 삽입 없음).
      composeData(t.textarea, "compositionupdate", "하늘");
      expect(t.committedPlainText()).toBe("하늘apple banana cherry");
      // 취소로 조합 시작 스냅샷으로 원상 복원.
      composeData(t.textarea, "compositioncancel", "");
      expect(t.committedPlainText()).toBe("apple banana cherry");
    },
  },
  {
    name: "조합 중 외부 sync는 textarea value/selection을 바꾸지 않는다",
    group: "ime",
    run: (t) => {
      t.textarea.setSelectionRange(0, 0);
      composeData(t.textarea, "compositionstart", "");
      t.textarea.value = `하${t.textarea.value}`;
      t.textarea.setSelectionRange(1, 1);
      composeData(t.textarea, "compositionupdate", "하");
      const valueDuring = t.textarea.value;
      const selDuring = t.textarea.selectionStart;
      const setSel = vi.spyOn(t.textarea, "setSelectionRange");
      triggerExternalSync(t);
      expect(t.textarea.value).toBe(valueDuring);
      expect(t.textarea.selectionStart).toBe(selDuring);
      expect(t.textarea.selectionEnd).toBe(selDuring);
      expect(setSel).not.toHaveBeenCalled();
      setSel.mockRestore();
      composeData(t.textarea, "compositioncancel", "");
    },
  },
  {
    name: "조합 종료 후 보류 sync가 1회 반영된다",
    group: "ime",
    run: (t) => {
      t.textarea.setSelectionRange(0, 0);
      composeData(t.textarea, "compositionstart", "");
      t.textarea.value = `하${t.textarea.value}`;
      t.textarea.setSelectionRange(1, 1);
      composeData(t.textarea, "compositionupdate", "하");
      triggerExternalSync(t);
      // 네이티브 확정 — 조합 종료로 보류분이 최종 상태에 정착한다.
      composeData(t.textarea, "compositionend", "하");
      t.surface.commit("composition");
      expect(t.committedPlainText()).toBe("하apple banana cherry");
      expect(t.textarea.value).toBe("하apple banana cherry");
      expect(t.textarea.selectionStart).toBe(1);
      expect(t.textarea.selectionEnd).toBe(1);
    },
  },

  // ── 클립보드 ──
  {
    name: "id·length·getPlainText가 논리 텍스트를 동일하게 노출한다",
    group: "clipboard",
    run: (t) => {
      expect(t.surface.length).toBe(19);
      expect(t.surface.getPlainText(0, 5)).toBe("apple");
      expect(t.surface.getPlainText(6, 12)).toBe("banana");
    },
  },
  {
    name: "replaceRange가 같은 치환 결과를 만든다",
    group: "clipboard",
    run: (t) => {
      t.surface.replaceRange(0, 5, "orange");
      expect(t.surface.getPlainText(0, 6)).toBe("orange");
      expect(t.surface.length).toBe(20);
      expect(t.committedPlainText()).toContain("orange");
    },
  },
  {
    name: "같은 범위 삭제가 같은 결과를 만든다",
    group: "clipboard",
    run: (t) => {
      t.surface.replaceRange(6, 13, "");
      expect(t.surface.getPlainText(0, t.surface.length)).toBe("apple cherry");
    },
  },
  {
    name: "cutSelection이 동일한 평문을 복사하고 같은 범위를 삭제한다",
    group: "clipboard",
    run: (t) => {
      const copied: string[] = [];
      const writeTextSpy = vi
        .spyOn(navigator.clipboard, "writeText")
        .mockImplementation(async (text: string) => { copied.push(text); });
      cutSelection(t.surface, 6, 12, undefined, (text) => navigator.clipboard.writeText(text));
      expect(copied).toEqual(["banana"]);
      expect(t.surface.getPlainText(0, t.surface.length)).toBe("apple  cherry");
      writeTextSpy.mockRestore();
    },
  },
  {
    name: "pastePlainText가 CRLF를 LF로 정규화해 상호(본문↔각주) 붙여넣는다",
    group: "clipboard",
    run: (t) => {
      pastePlainText(t.surface, 0, 0, "x\r\ny");
      t.surface.commit("paste");
      expect(t.surface.getPlainText(0, 3)).toBe("x\ny");
    },
  },
  {
    name: "pastePlainText가 insertStyle을 동일하게 적용한다",
    group: "clipboard",
    run: (t) => {
      const len = t.surface.length;
      pastePlainText(t.surface, 0, len, "orange", { fontWeight: 700 });
      t.surface.commit("paste");
      expect(t.surface.getPlainText(0, 6)).toBe("orange");
      expect(t.surface.getCommonStyle(0, 6).textStyle.fontWeight).toBe(700);
    },
  },
  {
    name: "copySelection이 같은 평문을 복사한다",
    group: "clipboard",
    run: (t) => {
      const copied: string[] = [];
      const writeTextSpy = vi
        .spyOn(navigator.clipboard, "writeText")
        .mockImplementation(async (text: string) => { copied.push(text); });
      copySelection(t.surface, 6, 12, undefined, (text) => navigator.clipboard.writeText(text));
      expect(copied).toEqual(["banana"]);
      writeTextSpy.mockRestore();
    },
  },
  {
    name: "네이티브 copy/cut 이벤트가 선택 텍스트를 clipboardData에 기록하고 cut은 구간을 삭제한다 (NW-12)",
    group: "clipboard",
    run: (t) => {
      dispatchKey(t, "Home");
      for (let i = 0; i < 6; i += 1) dispatchKey(t, "ArrowRight");
      for (let i = 0; i < 6; i += 1) dispatchKey(t, "ArrowRight", { shiftKey: true });
      const copied = new Map<string, string>();
      const makeClipboardEvent = (type: "copy" | "cut") => {
        const ev = new Event(type, { bubbles: true, cancelable: true }) as ClipboardEvent;
        Object.defineProperty(ev, "clipboardData", {
          value: {
            setData: (format: string, value: string) => {
              copied.set(format, value);
            },
            getData: (format: string) => copied.get(format) ?? "",
          },
          configurable: true,
        });
        return ev;
      };

      const copyEv = makeClipboardEvent("copy");
      t.textarea.dispatchEvent(copyEv);
      expect(copyEv.defaultPrevented).toBe(true);
      expect(copied.get("text/plain")).toBe("banana");
      expect(t.surface.getPlainText(0, t.surface.length)).toBe("apple banana cherry");

      copied.clear();
      const cutEv = makeClipboardEvent("cut");
      t.textarea.dispatchEvent(cutEv);
      expect(cutEv.defaultPrevented).toBe(true);
      expect(copied.get("text/plain")).toBe("banana");
      expect(t.surface.getPlainText(0, t.surface.length)).toBe("apple  cherry");
    },
  },

  // ── 서식 ──
  {
    name: "pending 시드가 타이핑 런에 적용되고 커서 이동(ArrowLeft)에서 해제된다",
    group: "style",
    run: (t) => {
      t.manager.togglePendingInlineStyle("fontWeight", 700);
      expect(t.manager.pendingNextStyle?.fontWeight).toBe(700);
      typeTextAt(t, 0, "가");
      expect(t.surface.getCommonStyle(0, 1).textStyle.fontWeight).toBe(700);
      dispatchKey(t, "ArrowLeft");
      expect(t.manager.pendingNextStyle).toBeUndefined();
    },
  },

  {
    name: "Ctrl+B가 선택 런의 굵기를 토글한다",
    group: "style",
    text: "abcd",
    run: (t) => {
      dispatchKey(t, "a", { ctrlKey: true });
      dispatchKey(t, "b", { ctrlKey: true });
      const weight = t.surface.getCommonStyle(0, 4).textStyle.fontWeight;
      expect(weight).toBeGreaterThanOrEqual(700);
    },
  },
  {
    name: "Ctrl+Shift+Period가 선택 런의 글자 크기를 키운다",
    group: "style",
    text: "abcd",
    run: (t) => {
      dispatchKey(t, "a", { ctrlKey: true });
      const before = t.surface.getCommonStyle(0, 4).textStyle.fontSize ?? 0;
      dispatchKey(t, "Period", { ctrlKey: true, shiftKey: true, code: "Period" });
      const after = t.surface.getCommonStyle(0, 4).textStyle.fontSize ?? 0;
      expect(after).toBeGreaterThan(before);
    },
  },
  // ── 표시 ──
  {
    name: "커서 폭·선택 사각 계산이 같은 상수·계약을 쓴다",
    group: "display",
    run: (t) => {
      const rect = t.surface.getCursorRect(t.surface.length, "end");
      expect(rect).not.toBeNull();
      if (!rect) return;
      expect(rect.width).toBe(CURSOR_WIDTH_PX);
      expect(rect.height).toBeGreaterThan(0);
      const rects = t.surface.getSelectionRects(0, 3);
      expect(rects.every((r) => r.height >= 0)).toBe(true);
    },
  },

  // ── 수명 ──
  {
    name: "키 입력마다 입력 요소가 재생성되지 않는다(ND-1 — 요소 동일성)",
    group: "lifetime",
    run: (t) => {
      const len = t.surface.length;
      const before = t.textarea;
      typeTextAt(t, len, "1");
      typeTextAt(t, len + 1, "2");
      expect(t.committedPlainText()).toContain("12");
      expect(currentTextarea(t)).toBe(before);
    },
  },
  {
    name: "조합 중 host 이동·재구축은 보류되고 종료 후 같은 입력 요소로 정착한다",
    group: "lifetime",
    run: (t) => {
      const before = t.textarea;
      t.textarea.setSelectionRange(0, 0);
      composeData(t.textarea, "compositionstart", "");
      t.textarea.value = `하${t.textarea.value}`;
      t.textarea.setSelectionRange(1, 1);
      composeData(t.textarea, "compositionupdate", "하");
      // 표면별 host 갱신 진입 — 각주 mountIn(재호스트), 본문 postRender(window 재동기).
      // 조합 중에는 세션이 보류해 입력 요소·value 동일성이 유지된다.
      if (t.kind === "note") {
        (t.surface as unknown as { mountIn: (hostFrame: HTMLElement) => void })
          .mountIn(t.frameEl);
      } else {
        triggerExternalSync(t);
      }
      expect(t.textarea).toBe(before);
      expect(t.textarea.value).toBe("하apple banana cherry");
      composeData(t.textarea, "compositioncancel", "");
      // 종료 후 — 같은 입력 요소로 정착(재구축 없음).
      expect(currentTextarea(t)).toBe(before);
      expect(currentTextarea(t).value).toBe("apple banana cherry");
    },
  },

  {
    name: "blur가 데이터를 잃지 않고 표면을 정리한다",
    group: "lifetime",
    text: "abcdef",
    run: (t) => {
      typeTextAt(t, 0, "x");
      const before = t.textarea;
      if (t.kind === "note") t.manager.blurNote();
      else t.manager.blurTextFrame();
      expect(t.committedPlainText()).toContain("x");
      if (t.kind === "note") expect(t.manager.noteEditSession).toBeNull();
      else expect(currentTextarea(t)).toBe(before);
    },
  },
  // ── 문단 스타일 (B-4a) ──
  {
    name: "명명 문단 스타일 적용·조회·해제가 두 표면에서 동일하다",
    group: "paragraph-style",
    run: (t) => {
      t.surface.applyParagraphStyleName({ start: 0, end: 6 }, "제목");
      expect(t.surface.getParagraphStyle({ start: 0, end: 6 }).styleName).toBe("제목");
      t.surface.applyParagraphStyleName({ start: 0, end: 6 }, null);
      expect(t.surface.getParagraphStyle({ start: 0, end: 6 }).styleName).toBeNull();
    },
  },
  {
    name: "문단 속성 패치 적용·조회가 두 표면에서 동일하다",
    group: "paragraph-style",
    run: (t) => {
      t.surface.applyParagraphStyle({ start: 0, end: 6 }, { textAlign: "right" });
      expect(t.surface.getParagraphStyle({ start: 0, end: 6 }).paragraphStyle.textAlign).toBe("right");
    },
  },
  // ── 통합 후속 검증 (keyup · Tab · pending/selection 스타일 단축키) ──
  {
    name: "ArrowRight keyup 시 cursorMove 이벤트가 두 표면에서 동일하게 발행된다",
    group: "cursor",
    run: (t) => {
      const listener = vi.fn();
      t.manager.addEventListener("cursorMove", listener);
      t.textarea.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }));
      expect(listener).toHaveBeenCalledTimes(1);
    },
  },
  {
    name: "Shift+Tab 시 pendingNextStyle을 유지해 right-indent tab을 삽입하고 cursorMove를 발행하며, 일반 Tab은 소비된다",
    group: "cursor",
    run: (t) => {
      const cursorListener = vi.fn();
      t.manager.addEventListener("cursorMove", cursorListener);
      t.manager.togglePendingInlineStyle("underline", true);
      const shiftTabEv = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
      t.textarea.dispatchEvent(shiftTabEv);
      expect(shiftTabEv.defaultPrevented).toBe(true);
      expect(t.committedPlainText()).toContain("\t");
      expect(t.surface.getCommonStyle(0, 1).textStyle.underline).toBe(true);
      expect(cursorListener).toHaveBeenCalledTimes(1);

      const tabEv = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
      t.textarea.dispatchEvent(tabEv);
      expect(tabEv.defaultPrevented).toBe(true);
    },
  },
  {
    name: "Shift+Enter가 빈 목록 블록에서 개행 대신 listStyle을 해제한다",
    group: "paragraph-style",
    text: "ab",
    run: (t) => {
      dispatchKey(t, "End");
      dispatchKey(t, "Enter");
      t.surface.applyParagraphStyle({ start: 3, end: 3 }, { listStyle: { type: "bullet", level: 0 } });
      expect(t.surface.getParagraphStyle({ start: 3, end: 3 }).paragraphStyle.listStyle?.type).toBe("bullet");
      dispatchKey(t, "Enter", { shiftKey: true });
      expect(t.surface.getParagraphStyle({ start: 3, end: 3 }).paragraphStyle.listStyle).toBeUndefined();
      expect(t.committedPlainText()).toBe("ab\n");
    },
  },
  {
    name: "목록 블록 시작에서 Backspace 시 level을 1단계 줄이고 0이면 listStyle을 해제한다",
    group: "paragraph-style",
    text: "item",
    run: (t) => {
      t.surface.applyParagraphStyle({ start: 0, end: 4 }, { listStyle: { type: "bullet", level: 1 } });
      dispatchKey(t, "Home");
      dispatchKey(t, "Backspace");
      expect(t.surface.getParagraphStyle({ start: 0, end: 4 }).paragraphStyle.listStyle?.level).toBe(0);
      dispatchKey(t, "Backspace");
      expect(t.surface.getParagraphStyle({ start: 0, end: 4 }).paragraphStyle.listStyle).toBeUndefined();
      expect(t.committedPlainText()).toBe("item");
    },
  },
  {
    name: "Ctrl+A 전체선택 시 두 표면에서 cursorMove 이벤트가 발행된다",
    group: "cursor",
    text: "abcd",
    run: (t) => {
      const listener = vi.fn();
      t.manager.addEventListener("cursorMove", listener);
      dispatchKey(t, "a", { ctrlKey: true });
      expect(listener).toHaveBeenCalledTimes(1);
    },
  },
  {
    name: "EditManager.applyInlineStyle·toggleInlineStyle이 두 표면의 선택 범위에 동일하게 적용된다",
    group: "style",
    text: "abcd",
    run: (t) => {
      dispatchKey(t, "a", { ctrlKey: true });
      t.manager.applyInlineStyle({ underline: true });
      expect(t.surface.getCommonStyle(0, 4).textStyle.underline).toBe(true);
      t.manager.toggleInlineStyle("underline", true);
      expect(t.surface.getCommonStyle(0, 4).textStyle.underline).not.toBe(true);
    },
  },
  {
    name: "커서 상태에서 pending 스타일 토글·메트릭 증감이 두 표면에서 동일하게 동작한다",
    group: "style",
    run: (t) => {
      t.manager.togglePendingInlineStyle("underline", true);
      expect(t.manager.pendingNextStyle?.underline).toBe(true);
      t.manager.togglePendingInlineStyle("underline", true);
      expect(t.manager.pendingNextStyle?.underline).toBeUndefined();
      dispatchKey(t, "Period", { ctrlKey: true, shiftKey: true, code: "Period" });
      expect(t.manager.pendingNextStyle?.fontSize).toBeGreaterThan(0);
    },
  },
  {
    name: "선택 범위에서 인라인 스타일 토글·왕복 해제가 두 표면에서 동일하게 동작한다",
    group: "style",
    text: "abcd",
    run: (t) => {
      dispatchKey(t, "a", { ctrlKey: true });
      dispatchKey(t, "u", { ctrlKey: true });
      expect(t.surface.getCommonStyle(0, 4).textStyle.underline).toBe(true);
      dispatchKey(t, "u", { ctrlKey: true });
      expect(t.surface.getCommonStyle(0, 4).textStyle.underline).not.toBe(true);
    },
  },
  {
    name: "Ctrl+] / Ctrl+[ 단축키로 목록 들여쓰기/내어쓰기가 두 표면에서 동일하게 동작한다",
    group: "paragraph-style",
    text: "item",
    run: (t) => {
      t.surface.applyParagraphStyle({ start: 0, end: 4 }, { listStyle: { type: "bullet", level: 0 } });
      dispatchKey(t, "]", { ctrlKey: true, code: "BracketRight" });
      expect(t.surface.getParagraphStyle({ start: 0, end: 4 }).paragraphStyle.listStyle?.level).toBe(1);
      dispatchKey(t, "[", { ctrlKey: true, code: "BracketLeft" });
      expect(t.surface.getParagraphStyle({ start: 0, end: 4 }).paragraphStyle.listStyle?.level).toBe(0);
    },
  },
  {
    name: "Ctrl+X 잘라내기 시 선택 텍스트가 삭제되고 cursorMove가 발행된다",
    group: "clipboard",
    text: "abcd",
    run: (t) => {
      const listener = vi.fn();
      t.manager.addEventListener("cursorMove", listener);
      dispatchKey(t, "a", { ctrlKey: true });
      listener.mockClear();
      dispatchKey(t, "x", { ctrlKey: true });
      expect(t.committedPlainText()).toBe("");
      expect(listener).toHaveBeenCalledTimes(1);
    },
  },
  {
    name: "paste ClipboardEvent 시 두 표면에서 정규화된 텍스트가 삽입되고 커서가 이동한다",
    group: "clipboard",
    text: "ad",
    run: (t) => {
      dispatchKey(t, "Home");
      dispatchKey(t, "ArrowRight");
      const pasteEv = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(pasteEv, "clipboardData", {
        value: { getData: () => "b\r\nc" },
      });
      t.textarea.dispatchEvent(pasteEv);
      expect(t.committedPlainText()).toBe("ab\ncd");
      expect(t.textarea.selectionStart).toBe(4);
    },
  },
  {
    group: "cursor",
    name: "Escape — 선택 활성 시 선택만 해제(포커스 유지), 선택 없으면 blur",
    text: "alpha beta",
    run: (t) => {
      dispatchKey(t, "a", { ctrlKey: true });
      expect(currentSelection(t)).toEqual({ start: 0, end: 10 });
      dispatchKey(t, "Escape");
      expect(currentSelection(t)).toBeNull();
      expect(currentOffset(t)).toBe(10);
      dispatchKey(t, "Escape");
      expect(currentOffset(t)).toBe(-1);
      if (t.kind === "note") {
        expect(t.manager.focusedNote).toBeNull();
      } else {
        expect(t.manager.focusedTextFrame).toBeNull();
      }
    },
  },
  {
    group: "selection",
    name: "Shift+Click — 기존 선택 없이 클릭해도 이전 오프셋에서 확장 선택된다",
    text: "alpha beta",
    run: (t) => {
      const targetRect = t.surface.getCursorRect(5, "start");
      if (targetRect === null) throw new Error("target rect missing");
      const targetPoint = {
        x: targetRect.left + targetRect.width / 2,
        y: targetRect.top + targetRect.height / 2,
      };
      const targetEl = t.kind === "note"
        ? (t.frameEl.shadowRoot?.querySelector("[data-footnote-id]") ?? t.frameEl)
        : (t.frameEl.shadowRoot?.querySelector("[data-interaction-layer]") ?? t.frameEl);
      targetEl.dispatchEvent(new MouseEvent("mousedown", {
        button: 0,
        shiftKey: true,
        clientX: targetPoint.x,
        clientY: targetPoint.y,
        bubbles: true,
        cancelable: true,
      }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      const sel = currentSelection(t);
      expect(sel).not.toBeNull();
      expect(sel?.start).toBe(0);
      expect(sel?.end).toBeGreaterThan(0);
    },
  },
  {
    name: "textarea DOM blur 시 커서 오버레이(visible)가 두 표면 모두 숨겨진다",
    group: "lifetime",
    run: (t) => {
      t.textarea.dispatchEvent(new FocusEvent("blur"));
      const cursorEl = t.frameEl.shadowRoot?.querySelector("x-layout-cursor") as { visible?: boolean } | null;
      expect(cursorEl?.visible).toBe(false);
    },
  },
  {
    name: "Ctrl+X(cut) 후 논리 선택과 textarea 선택이 모두 해제된다",
    group: "clipboard",
    text: "alpha beta",
    run: async (t) => {
      await dragSelect(t, 0, 5);
      dispatchKey(t, "x", { ctrlKey: true });
      expect(t.committedPlainText()).toBe(" beta");
      expect(currentSelection(t)).toBeNull();
      const ta = currentTextarea(t);
      expect(ta.selectionStart).toBe(ta.selectionEnd);
    },
  },
  {
    name: "선택 없이 clearCharacterStyleOverrides 호출 시 인접 동일 런의 오버라이드가 함께 지워진다",
    group: "paragraph-style",
    text: "alpha beta",
    run: async (t) => {
      await dragSelect(t, 0, 5);
      t.manager.applyInlineStyle({ underline: true });
      // 커서를 인덱스 3(선택 해제)으로 이동
      if (t.kind === "note") t.manager.moveNoteCaret(3, null);
      else t.manager.focusTextFrame(t.frameEl as never, { cursorOffset: 3 });
      expect(t.manager.clearCharacterStyleOverrides()).toBe(true);
      if (t.kind === "note") t.manager.moveNoteCaret(1, null);
      else t.manager.focusTextFrame(t.frameEl as never, { cursorOffset: 1 });
      expect(t.manager.currentStyle?.textStyle?.underline).not.toBe(true);
    },
  },
  {
    name: "선택 상태에서 clearParagraphStyleOverrides 호출 시 선택 구간 외 인라인 오버라이드는 유지된다",
    group: "paragraph-style",
    text: "alpha beta",
    run: async (t) => {
      await dragSelect(t, 6, 9);
      t.manager.applyInlineStyle({ underline: true });
      await dragSelect(t, 0, 5);
      expect(t.manager.clearParagraphStyleOverrides()).toBe(true);
      expect(t.surface.getCommonStyle(6, 9).textStyle.underline).toBe(true);
    },
  },
  {
    name: "선택 없이 applyStyleNameThenNext 호출 시 현재 문단 블록에만 스타일이 적용된다",
    group: "paragraph-style",
    text: "first\nsecond",
    run: (t) => {
      const docEl = document.querySelector("x-layout-document") as { engine?: { data: { styles?: unknown[] } } | null } | null;
      const engine = docEl?.engine;
      if (engine !== null && engine !== undefined) {
        engine.data.styles = [
          { name: "제목", type: "paragraph", nextStyle: "본문", paragraphStyle: { textAlign: "center" } },
          { name: "본문", type: "paragraph", paragraphStyle: { textAlign: "left" } },
        ];
      }
      if (t.kind === "note") t.manager.moveNoteCaret(2, null);
      else t.manager.focusTextFrame(t.frameEl as never, { cursorOffset: 2 });
      expect(t.manager.applyStyleNameThenNext("제목")).toBe(true);
      expect(t.surface.getParagraphStyle({ start: 0, end: 5 }).styleName).toBe("제목");
      expect(t.surface.getParagraphStyle({ start: 6, end: 12 }).styleName).not.toBe("본문");
    },
  },
  {
    name: "선택·편집 이벤트(selectionStart/selectionEnd/styleChange/cursorMove)가 두 표면에서 동일하게 발행된다",
    group: "cursor",
    text: "alpha beta",
    run: async (t) => {
      const order: string[] = [];
      const selStart = vi.fn(() => { order.push("selectionStart"); });
      const selEnd = vi.fn(() => { order.push("selectionEnd"); });
      const styleChg = vi.fn(() => { order.push("styleChange"); });
      const cursorMv = vi.fn(() => { order.push("cursorMove"); });
      t.manager.addEventListener("selectionStart", selStart);
      t.manager.addEventListener("selectionEnd", selEnd);
      t.manager.addEventListener("styleChange", styleChg);
      t.manager.addEventListener("cursorMove", cursorMv);

      // Ctrl+A
      dispatchKey(t, "a", { ctrlKey: true });
      expect(selStart).toHaveBeenCalledTimes(1);
      expect(selEnd).toHaveBeenCalledTimes(1);
      expect(cursorMv).toHaveBeenCalledTimes(1);
      expect(order).toEqual(["selectionStart", "selectionEnd", "styleChange", "cursorMove"]);

      // Escape (clear selection)
      order.length = 0;
      selStart.mockClear();
      selEnd.mockClear();
      styleChg.mockClear();
      cursorMv.mockClear();
      dispatchKey(t, "Escape");
      expect(selEnd).toHaveBeenCalledTimes(1);
      expect(styleChg).toHaveBeenCalledTimes(1);
      expect(cursorMv).toHaveBeenCalledTimes(1);
      expect(order).toEqual(["selectionEnd", "styleChange", "cursorMove"]);

      // dragSelect
      selStart.mockClear();
      selEnd.mockClear();
      styleChg.mockClear();
      cursorMv.mockClear();
      await dragSelect(t, 0, 5);
      expect(selStart).toHaveBeenCalledTimes(1);
      expect(selEnd).toHaveBeenCalledTimes(1);
      expect(styleChg).toHaveBeenCalled();
      expect(cursorMv).toHaveBeenCalled();

      // Ctrl+X
      styleChg.mockClear();
      cursorMv.mockClear();
      dispatchKey(t, "x", { ctrlKey: true });
      expect(styleChg).toHaveBeenCalledTimes(1);
      expect(cursorMv).toHaveBeenCalledTimes(1);

      // paste (스타일 동일 시 styleChange dedupe, pending 설정 시 styleChange 발행)
      styleChg.mockClear();
      cursorMv.mockClear();
      const plainPasteEv = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(plainPasteEv, "clipboardData", { value: { getData: () => "x" } });
      t.textarea.dispatchEvent(plainPasteEv);
      expect(styleChg).toHaveBeenCalledTimes(0);
      expect(cursorMv).toHaveBeenCalledTimes(1);

      t.manager.togglePendingInlineStyle("underline", true);
      styleChg.mockClear();
      cursorMv.mockClear();
      const pasteEv = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(pasteEv, "clipboardData", { value: { getData: () => "hi" } });
      t.textarea.dispatchEvent(pasteEv);
      expect(styleChg).toHaveBeenCalledTimes(1);
      expect(cursorMv).toHaveBeenCalledTimes(1);
    },
  },
  {
    name: "더블클릭(단어)·트리플클릭(문단) 선택과 이벤트가 두 표면에서 동일하다",
    group: "selection",
    text: "alpha beta\ngamma",
    run: (t) => {
      const targetRect = t.surface.getCursorRect(2, "start");
      if (targetRect === null) throw new Error("target rect missing");
      const x = targetRect.left + targetRect.width / 2;
      const y = targetRect.top + targetRect.height / 2;
      const targetEl = t.kind === "note"
        ? (t.frameEl.shadowRoot?.querySelector("[data-footnote-id]") ?? t.frameEl)
        : (t.frameEl.shadowRoot?.querySelector("[data-interaction-layer]") ?? t.frameEl);

      const selStart = vi.fn();
      const selEnd = vi.fn();
      const styleChg = vi.fn();
      const cursorMv = vi.fn();
      t.manager.addEventListener("selectionStart", selStart);
      t.manager.addEventListener("selectionEnd", selEnd);
      t.manager.addEventListener("styleChange", styleChg);
      t.manager.addEventListener("cursorMove", cursorMv);

      // 1st + 2nd click -> word selection (both surfaces use ClickCounter on click)
      targetEl.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientX: x, clientY: y, bubbles: true, cancelable: true }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      targetEl.dispatchEvent(new MouseEvent("click", { button: 0, clientX: x, clientY: y, bubbles: true }));
      selStart.mockClear();
      selEnd.mockClear();
      styleChg.mockClear();
      cursorMv.mockClear();
      targetEl.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientX: x, clientY: y, bubbles: true, cancelable: true }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      targetEl.dispatchEvent(new MouseEvent("click", { button: 0, clientX: x, clientY: y, bubbles: true }));
      expect(currentSelection(t)).toEqual({ start: 0, end: 5 });
      expect(selStart).toHaveBeenCalledTimes(1);
      expect(selEnd).toHaveBeenCalledTimes(1);
      expect(cursorMv).toHaveBeenCalledTimes(1);

      // 3rd click -> paragraph selection (ClickCounter reaches 3 on both surfaces)
      selStart.mockClear();
      selEnd.mockClear();
      styleChg.mockClear();
      cursorMv.mockClear();
      targetEl.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientX: x, clientY: y, bubbles: true, cancelable: true }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      targetEl.dispatchEvent(new MouseEvent("click", { button: 0, clientX: x, clientY: y, bubbles: true }));
      expect(currentSelection(t)).toEqual({ start: 0, end: 10 });
      expect(selStart).toHaveBeenCalledTimes(1);
      expect(selEnd).toHaveBeenCalledTimes(1);
      expect(cursorMv).toHaveBeenCalledTimes(1);
    },
  },
  {
    name: "문자 스타일 이름 적용·재정의 페이로드 추출이 두 표면에서 동일하다",
    group: "style",
    text: "alpha",
    run: (t) => {
      const docEl = document.querySelector("x-layout-document") as { engine?: { data: { styles?: unknown[] } } | null } | null;
      const engine = docEl?.engine;
      if (engine !== null && engine !== undefined) {
        engine.data.styles = [
          { name: "강조", type: "character", textStyle: { italic: true } },
        ];
      }
      // applyCharacterStyleName + extractStyleOverrideForRedefine
      dispatchKey(t, "a", { ctrlKey: true });
      t.manager.applyInlineStyle({ fontWeight: 700 });
      expect(t.manager.applyCharacterStyleName("강조")).toBe(true);
      const override = t.manager.extractStyleOverrideForRedefine("character");
      expect(override?.textStylePatch.fontWeight).toBe(700);
      expect(override?.textStylePatch.fontStyle).toBeUndefined();
    },
  },
  {
    name: "visibilitychange(hidden) 시 진행 중인 IME 조합이 확정되고 데이터가 보존된다",
    group: "ime",
    text: "ab",
    run: (t) => {
      dispatchKey(t, "End");
      t.textarea.setSelectionRange(2, 2);
      composeData(t.textarea, "compositionstart", "");
      t.textarea.value = `${t.textarea.value}가`;
      t.textarea.setSelectionRange(3, 3);
      composeData(t.textarea, "compositionupdate", "가");
      let textChangeCount = 0;
      const onTextChange = (): void => {
        textChangeCount += 1;
      };
      t.manager.addEventListener("textChange", onTextChange);
      try {
        Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
        expect(t.committedPlainText()).toBe("ab가");
        expect(textChangeCount).toBeGreaterThanOrEqual(1);
      } finally {
        Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
        t.manager.removeEventListener("textChange", onTextChange);
      }
    },
  },
  {
    name: "선택 영역 위에서 compositioncancel 시 원문이 복원되고 선택은 해제된다",
    group: "ime",
    text: "alpha",
    run: async (t) => {
      await dragSelect(t, 1, 4);
      composeData(t.textarea, "compositionstart", "");
      t.textarea.value = "a가a";
      t.textarea.setSelectionRange(2, 2);
      composeData(t.textarea, "compositionupdate", "가");
      composeData(t.textarea, "compositioncancel", "");
      expect(t.committedPlainText()).toBe("alpha");
      expect(currentSelection(t)).toBeNull();
    },
  },
  {
    name: "Shift+Arrow로 앵커까지 되돌리면 선택이 null로 접히고 pending 스타일이 해제된다",
    group: "selection",
    text: "alpha",
    run: (t) => {
      t.manager.togglePendingInlineStyle("underline", true);
      expect(t.manager.pendingNextStyle?.underline).toBe(true);
      dispatchKey(t, "ArrowRight", { shiftKey: true });
      expect(currentSelection(t)).toEqual({ start: 0, end: 1 });
      expect(t.manager.pendingNextStyle?.underline).toBeUndefined();
      dispatchKey(t, "ArrowLeft", { shiftKey: true });
      expect(currentSelection(t)).toBeNull();
    },
  },
  {
    name: "상속 없는 목록 블록에서 Backspace/Enter 해제 시 type:'none' 잔여가 남지 않는다",
    group: "paragraph-style",
    text: "alpha",
    run: (t) => {
      t.manager.applyTextStyle({}, { listStyle: { type: "bullet", level: 0 } });
      expect(t.manager.currentStyle?.paragraphStyle?.listStyle?.type).toBe("bullet");
      dispatchKey(t, "Backspace");
      expect(t.manager.currentStyle?.paragraphStyle?.listStyle).toBeUndefined();
      if (t.kind === "note") {
        const fn = t.manager.readFootnote(t.manager.focusedNote?.footnoteId ?? "");
        expect(fn?.paragraphs?.[0]?.paragraphStyle?.listStyle).toBeUndefined();
      }
    },
  },
  {
    name: "captureEditingFocus/restoreEditingFocus 왕복 시 선택과 bias가 보존된다",
    group: "lifetime",
    text: "alpha beta",
    run: async (t) => {
      await dragSelect(t, 2, 7);
      const snap = t.manager.captureEditingFocus();
      expect(snap).not.toBeNull();
      if (snap === null) return;
      if (t.kind === "note") t.manager.blurNote();
      else t.manager.blurTextFrame();
      t.manager.restoreEditingFocus(snap);
      expect(currentSelection(t)).toEqual({ start: 2, end: 7 });
    },
  },
  {
    name: "EditableTextSurface.applyParagraphStyle: 상속된 기본값과 동일한 필드는 오버라이드에서 제거된다",
    group: "style",
    text: "alpha",
    run: (t) => {
      const inheritedLineGap = t.surface.getParagraphStyle({ start: 0, end: 5 }).paragraphStyle.lineGap;
      expect(inheritedLineGap).toBeDefined();
      t.surface.applyParagraphStyle({ start: 0, end: 5 }, { lineGap: 3 });
      expect(t.surface.getParagraphStyle({ start: 0, end: 5 }).paragraphStyle.lineGap).toBe(3);
      t.surface.applyParagraphStyle({ start: 0, end: 5 }, { lineGap: inheritedLineGap });
      if (t.kind === "note") {
        const fn = t.manager.readFootnote(t.manager.focusedNote?.footnoteId ?? "");
        expect(fn?.paragraphs?.[0]?.paragraphStyle?.lineGap).toBeUndefined();
      } else {
        expect(t.manager.focusedTextFrame?.paragraphs?.[0]?.paragraphStyle?.lineGap).toBeUndefined();
      }
    },
  },
  {
    name: "EditableTextSurface.replaceRange: 개행 삽입 시 bias는 start, 일반 문자 삽입 시 boundary bias와 일치한다",
    group: "cursor",
    text: "alpha",
    run: (t) => {
      t.surface.replaceRange(2, 2, "\n");
      expect(currentOffset(t)).toBe(3);
      expect(t.manager.captureEditingFocus()?.bias).toBe("start");
      t.surface.replaceRange(0, 1, "B");
      expect(currentOffset(t)).toBe(1);
    },
  },
  {
    name: "EditableTextSurface.getInsertionStyle: 개행 직후 문단 시작 오프셋은 이전 문단 끝 스타일을 상속하지 않는다",
    group: "style",
    text: "first\nsecond",
    run: async (t) => {
      await dragSelect(t, 0, 5);
      t.manager.applyInlineStyle({ fontWeight: 700 });
      expect(t.surface.getInsertionStyle(6).fontWeight).not.toBe(700);
    },
  },
  {
    name: "captureEditingFocus/restoreEditingFocus 왕복 시 접힌 커서의 bias('end')도 보존된다",
    group: "lifetime",
    text: "alpha beta",
    run: (t) => {
      if (t.kind === "note") t.manager.moveNoteCaret(5, null, "end");
      else if (t.manager.focusedTextFrame !== null) {
        t.manager.focusTextFrame(t.manager.focusedTextFrame, { cursorOffset: 5, cursorBias: "end" });
      }
      const snap = t.manager.captureEditingFocus();
      expect(snap).not.toBeNull();
      if (snap === null) return;
      if (t.kind === "note") t.manager.blurNote();
      else t.manager.blurTextFrame();
      t.manager.restoreEditingFocus(snap);
      expect(currentOffset(t)).toBe(5);
      if (t.kind === "note") expect(t.manager.focusedNote?.bias).toBe("end");
      else expect(t.manager.focusedController?.cursorBias).toBe("end");
    },
  },
  {
    name: "applyInlineStyle: 기본값과 동일한 인라인 스타일 적용 시 중복 런 오버라이드가 정규화된다",
    group: "style",
    text: "alpha beta",
    run: async (t) => {
      await dragSelect(t, 0, 5);
      t.manager.applyInlineStyle({ fontWeight: 700 });
      const baseWeight = t.surface.getInsertionStyle(0).fontWeight === 700 ? 400 : undefined;
      t.manager.applyInlineStyle({ fontWeight: baseWeight ?? 400 });
      if (t.kind === "note") {
        const fn = t.manager.readFootnote(t.manager.focusedNote?.footnoteId ?? "");
        const hasOverride = Array.isArray(fn?.content) && fn.content.some((item) => typeof item !== "string");
        expect(hasOverride).toBe(false);
      } else {
        const raw = t.manager.focusedTextFrame?.model?.textContent;
        const hasOverride = Array.isArray(raw) && raw.some((item) => typeof item !== "string");
        expect(hasOverride).toBe(false);
      }
    },
  },
  {
    name: "Backspace/Delete — 문자 삭제 시 본문 갱신 및 cursorMove 이벤트를 발행한다",
    group: "cursor",
    text: "abcd",
    run: (t) => {
      let cursorMoves = 0;
      const listener = (): void => { cursorMoves++; };
      t.manager.addEventListener("cursorMove", listener);
      try {
        dispatchKey(t, "ArrowRight");
        dispatchKey(t, "ArrowRight");
        const beforeMoves = cursorMoves;
        dispatchKey(t, "Backspace");
        expect(t.committedPlainText()).toBe("acd");
        expect(currentOffset(t)).toBe(1);
        expect(cursorMoves).toBeGreaterThan(beforeMoves);

        const beforeDelMoves = cursorMoves;
        dispatchKey(t, "Delete");
        expect(t.committedPlainText()).toBe("ad");
        expect(currentOffset(t)).toBe(1);
        expect(cursorMoves).toBeGreaterThan(beforeDelMoves);
      } finally {
        t.manager.removeEventListener("cursorMove", listener);
      }
    },
  },
  {
    name: "IME 조합 중 blur 시 미커밋 textarea 내용을 유실 없이 확정한다",
    group: "ime",
    text: "ab",
    run: (t) => {
      dispatchKey(t, "ArrowRight");
      composeData(t.textarea, "compositionstart", "");
      composeData(t.textarea, "compositionupdate", "한");
      t.textarea.value = "a한글b";
      t.textarea.setSelectionRange(3, 3);
      composeData(t.textarea, "compositionupdate", "한글");
      t.textarea.dispatchEvent(new Event("blur"));
      expect(t.committedPlainText()).toBe("a한글b");
    },
  },
  {
    name: "insertTextVariable — 본문·각주 모두 원자 변수 토큰을 삽입하고 Arrow 좌우 이동이 토큰을 건너뛴다",
    group: "cursor",
    text: "ab",
    run: (t) => {
      const getOffset = (): number =>
        t.manager.focusedNote !== null ? t.manager.focusedNote.noteOffset : (t.manager.cursorOffset ?? 0);
      dispatchKey(t, "ArrowRight");
      const beforeOffset = getOffset();
      const inserted = t.manager.insertTextVariable("pageNumber");
      expect(inserted).toBe(true);
      const afterInsertPlain = t.committedPlainText();
      expect(afterInsertPlain.length).toBeGreaterThan(2);
      const afterInsertOffset = getOffset();
      const tokenLen = afterInsertOffset - beforeOffset;
      expect(tokenLen).toBeGreaterThanOrEqual(1);
      // ArrowLeft 1회로 원자 변수 토큰 시작점으로 스냅되어야 한다(토큰 내부로 진입 불가).
      dispatchKey(t, "ArrowLeft");
      expect(getOffset()).toBe(beforeOffset);
      // ArrowRight 1회로 원자 변수 토큰 끝으로 스냅되어야 한다.
      dispatchKey(t, "ArrowRight");
      expect(getOffset()).toBe(afterInsertOffset);
    },
  },
  {
    name: "프로그램적 blur(blurTextFrame/blurNote) 시 진행 중인 IME 조합이 유실 없이 확정된다",
    group: "ime",
    text: "ab",
    run: (t) => {
      dispatchKey(t, "ArrowRight");
      composeData(t.textarea, "compositionstart", "");
      composeData(t.textarea, "compositionupdate", "가");
      t.textarea.value = "a가나b";
      t.textarea.setSelectionRange(3, 3);
      composeData(t.textarea, "compositionupdate", "가나");
      if (t.manager.focusedNote !== null) {
        t.manager.blurNote();
      } else {
        t.manager.blurTextFrame();
      }
      expect(t.committedPlainText()).toBe("a가나b");
    },
  },
  {
    name: "extractStyleOverrideForRedefine('paragraph')가 문단 오버라이드 페이로드를 추출한다",
    group: "style",
    text: "alpha",
    run: (t) => {
      const docEl = document.querySelector("x-layout-document") as { engine?: { data: { styles?: unknown[] } } | null } | null;
      const engine = docEl?.engine;
      if (engine !== null && engine !== undefined) {
        engine.data.styles = [
          { name: "본문", type: "paragraph", paragraphStyle: { textAlign: "left" }, textStyle: { fontSize: 10 } },
        ];
      }
      t.surface.applyParagraphStyleName({ start: 0, end: 5 }, "본문");
      t.manager.applyTextStyle({}, { textAlign: "center" });
      const override = t.manager.extractStyleOverrideForRedefine("paragraph");
      expect(override?.targetType).toBe("paragraph");
      expect(override?.styleName).toBe("본문");
      expect(override?.paragraphStylePatch.textAlign).toBe("center");
    },
  },
  {
    name: "Enter 시 선택 영역 대체 및 문단 끝 nextStyleName 체인이 두 표면에서 동일하다",
    group: "paragraph-style",
    text: "hello world",
    run: (t) => {
      const docEl = document.querySelector("x-layout-document") as { engine?: { data: { styles?: unknown[] } } | null } | null;
      const engine = docEl?.engine;
      if (engine !== null && engine !== undefined) {
        engine.data.styles = [
          { name: "제목", type: "paragraph", nextStyle: "본문", paragraphStyle: {} },
          { name: "본문", type: "paragraph", paragraphStyle: {} },
        ];
      }
      t.surface.applyParagraphStyleName({ start: 0, end: 5 }, "제목");
      dispatchKey(t, "End");
      dispatchKey(t, "Enter");
      (t.frameEl as { flushRender?: () => void }).flushRender?.();
      expect(t.committedPlainText()).toBe("hello world\n");
      expect(t.manager.currentStyle?.paragraphStyleName).toBe("본문");
      // 선택 상태에서 Enter 시 선택 삭제 + 개행
      dispatchKey(t, "ArrowUp");
      dispatchKey(t, "Home");
      for (let i = 0; i < 5; i += 1) dispatchKey(t, "ArrowRight", { shiftKey: true });
      dispatchKey(t, "Enter");
      (t.frameEl as { flushRender?: () => void }).flushRender?.();
      expect(t.committedPlainText()).toBe("\n world\n");
    },
  },
];

const SURFACE_KINDS: readonly ParityKind[] = ["body", "note"];

const makeSurface = (kind: ParityKind, text = "apple banana cherry"): ParitySurface =>
  kind === "body" ? makeBodySurface({ text }) : makeNoteSurface({ text });

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("surface-parity (두 표면 — 같은 시나리오, §9.2)", () => {
  it("그룹별 최소 행 수와 두 표면·모든 행 커버리지를 충족한다", () => {
    const counts = new Map<ParityGroup, number>();
    for (const row of PARITY_ROWS) counts.set(row.group, (counts.get(row.group) ?? 0) + 1);
    for (const { group, min } of GROUP_MIN_ROWS) {
      expect(counts.get(group) ?? 0).toBeGreaterThanOrEqual(min);
    }
    expect(PARITY_ROWS.length).toBeGreaterThanOrEqual(GROUP_MIN_ROWS.reduce((a, b) => a + b.min, 0));
  });

  for (const row of PARITY_ROWS) {
    it(`${row.group} — ${row.name}`, async () => {
      for (const kind of SURFACE_KINDS) {
        document.body.innerHTML = "";
        const t = makeSurface(kind, row.text);
        try {
          await row.run(t);
        } catch (err) {
          const wrapped = new Error(`[${kind}] ${row.name}`);
          (wrapped as { cause?: unknown }).cause = err;
          throw wrapped;
        }
      }
    });
  }
});
