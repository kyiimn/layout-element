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

function fail(reason: string): never {
  throw new Error(reason);
}

function makeBodySurface(arg: { text: string }): ParitySurface {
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

function makeNoteSurface(arg: { text: string }): ParitySurface {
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
            children: { type: "text-frame", id: "tf1", content: undefined },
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
  if (fromRect === null || toRect === null) fail("drag rect missing");
  const fromPoint = { x: fromRect.left + fromRect.width / 2, y: fromRect.top + fromRect.height / 2 };
  const toPoint = { x: toRect.left + toRect.width / 2, y: toRect.top + toRect.height / 2 };
  if (t.kind === "note") {
    t.manager.moveNoteCaret(from, null, "start");
    t.manager.noteEditSession?.beginNoteDrag(false, null);
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: toPoint.x, clientY: toPoint.y, bubbles: true }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    return;
  }
  const interactionLayer = t.frameEl.shadowRoot?.querySelector("[data-interaction-layer]");
  const target = interactionLayer ?? t.frameEl;
  target.dispatchEvent(new MouseEvent("mousedown", {
    button: 0,
    clientX: fromPoint.x,
    clientY: fromPoint.y,
    bubbles: true,
    cancelable: true,
  }));
  document.dispatchEvent(new MouseEvent("mousemove", { clientX: toPoint.x, clientY: toPoint.y, bubbles: true }));
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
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
      expect(rect!.width).toBe(CURSOR_WIDTH_PX);
    },
  },
  {
    name: "getLineAt가 오프셋을 포함하는 라인을 돌려준다",
    group: "cursor",
    run: (t) => {
      const line = t.surface.getLineAt(1);
      expect(line).not.toBeNull();
      expect(line!.start).toBeLessThanOrEqual(1);
      expect(line!.end).toBeGreaterThan(1);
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
      const hit = t.surface.hitTest({ x: caret!.left + caret!.width * 0.25, y: caret!.top + caret!.height / 2 });
      expect(hit).not.toBeNull();
      expect(Math.abs(hit!.offset - 2)).toBeLessThanOrEqual(1);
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
      expect(currentOffset(t)).toBeGreaterThan(0);
      expect(currentOffset(t)).toBeLessThan(7);
    },
  },
  {
    name: "ArrowDown/Up이 세로로 이동하고 같은 열로 복귀한다",
    group: "cursor",
    text: "aaaa\nbbbb\ncccc",
    run: (t) => {
      dispatchKey(t, "ArrowDown");
      const down = currentOffset(t);
      expect(down).toBeGreaterThan(0);
      dispatchKey(t, "ArrowUp");
      expect(currentOffset(t)).toBe(0);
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
      const rects = t.surface.getSelectionRects(range!.start, range!.end);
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
      expect(range!.start).toBeLessThanOrEqual(4);
      expect(range!.end).toBeGreaterThanOrEqual(4);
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
      expect(sel!.end).toBeGreaterThan(sel!.start);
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
      cutSelection(t.surface, 6, 12);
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
      copySelection(t.surface, 6, 12);
      expect(copied).toEqual(["banana"]);
      writeTextSpy.mockRestore();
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
      expect(rect!.width).toBe(CURSOR_WIDTH_PX);
      expect(rect!.height).toBeGreaterThan(0);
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
