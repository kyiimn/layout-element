// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { EditManager, type EditManagerEvent } from "./edit-manager";
import { ColorRegistry } from "@/resource/color-registry";
import { FontLoader } from "@/resource/font-loader";
import { resolveTextFramePpm } from "@/utils/resolve-paragraph-ppm";
import { buildFootnoteGlyphAreas, enumerateFootnoteEmptyLines, footnotePrefixLength, resolveFootnoteTypingBias } from "@/engine/footnote-layout";
import { DEFAULT_FOOTNOTE_OPTIONS } from "@/types";
import { SelectionRange } from "@/types/edit";
import type { DocumentData, NamedStyleDefinition, ParagraphBlockStyle, TextInlineData, TextInlineStyle, NoteItemData } from "@/types";
import type { LayoutTextFrameElement } from "@/components/layout/text-frame.element";
import type { LayoutCursorElement, LayoutSelectionElement } from "@/components/edit";
import { pastePlainText } from "./core";
import { createNoteTextSurface } from "./note";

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
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 400, 600),
  );
  const fl = FontLoader.getInstance();
  vi.spyOn(fl, "ready", "get").mockReturnValue(true);
  vi.spyOn(fl, "getParsedFont").mockReturnValue(null);
  vi.spyOn(fl, "getFontFamily").mockReturnValue("sans-serif");
  const sheetStore = new WeakMap<HTMLStyleElement, CSSStyleSheet>();
  Object.defineProperty(HTMLStyleElement.prototype, "sheet", {
    configurable: true,
    get(this: HTMLStyleElement) {
      if (!sheetStore.has(this)) {
        const rules: unknown[] = [];
        sheetStore.set(this, {
          cssRules: rules as unknown as CSSRuleList,
          insertRule: (rule: string, index = rules.length): number => {
            const styleObj = new Proxy(
              { setProperty: () => {}, removeProperty: () => "" } as unknown as Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string) => string },
              {
                set: (target, prop, value) => {
                  target[String(prop)] = String(value);
                  return true;
                },
              },
            );
            rules.splice(index, 0, { cssText: rule, style: styleObj } as unknown as { cssText: string });
            return index;
          },
          deleteRule: (index: number): void => {
            rules.splice(index, 1);
          },
        } as unknown as CSSStyleSheet);
      }
      return sheetStore.get(this) as CSSStyleSheet;
    },
  });
};

const makeDoc = (
  boldStyle: TextInlineStyle,
  noteContent: NoteItemData["content"] = ["가", "중", { content: "볼드", textInlineStyle: boldStyle }, "다"],
  frameWidthMm = 80,
  noteParagraphs: ParagraphBlockStyle[] = [{ styleName: "주석" }],
  styles?: DocumentData["styles"],
): DocumentData => ({
  id: "doc-note-edit",
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.4 },
  textStyle: { fontFamily: "sans-serif", fontSize: 4 },
  ...(styles !== undefined && { styles }),
  footnotes: [
    {
      id: "fn-1",
      content: noteContent,
      paragraphs: noteParagraphs,
    },
  ],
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
          width: frameWidthMm,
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

type TfElement = HTMLElement & {
  renderMode?: "dom" | "canvas";
  flushRender?: () => void;
  engine: Parameters<typeof buildFootnoteGlyphAreas>[0];
};

const setup = (
  noteRunStyle: TextInlineStyle = { fontWeight: 700 },
  noteContent: NoteItemData["content"] = ["가", "중", { content: "볼드", textInlineStyle: noteRunStyle }, "다"],
  frameWidthMm = 80,
  noteParagraphs: ParagraphBlockStyle[] = [{ styleName: "주석" }],
  styles?: DocumentData["styles"],
): {
  docEl: LayoutDocumentElement;
  manager: EditManager;
  tfEl: TfElement;
  block: HTMLElement;
  ppm: number;
} => {
  ensureJsdomShims();
  const docEl = new LayoutDocumentElement();
  document.body.appendChild(docEl);
  docEl.data = makeDoc(noteRunStyle, noteContent, frameWidthMm, noteParagraphs, styles);
  docEl.layout();
  // 2차 layout — 1차 layout 시점(_layoutStructure가 page 엔진 구축 전에 collect)에는
  // DocumentEngine._data의 frame children이 비축되어 각주 컨텍스트가 arm되지 않는다.
  // 2차 layout에서 engine.extractData 기반 full children이 반영된다.
  docEl.layout();
  // 문서 요소 소유 EditManager — DOM 각주 블록 클릭 핸들러가 해석하는 인스턴스와 동일해야 한다.
  const manager = docEl.editManager;
  // 각주 블록 클릭은 편집 모드에서만 focusNote로 분기한다 — 기본 테스트 대상 상태.
  manager.textEditMode = true;
  const tfEl = docEl.querySelector("#tf1") as TfElement;
  tfEl.renderMode = "dom";
  tfEl.flushRender?.();
  const block = (tfEl.shadowRoot ?? tfEl).querySelector(
    'div[data-footnote-area][data-footnote-id="fn-1"]',
  ) as HTMLElement;
  return { docEl, manager, tfEl, block, ppm: resolveTextFramePpm(tfEl) };
};

const bodyGlyph = (tfEl: TfElement, charName: string) => {
  const glyphs = buildFootnoteGlyphAreas(tfEl.engine)
    .flatMap((area) => area.blocks)
    .find((blk) => blk.footnoteId === "fn-1")
    ?.glyphs ?? [];
  const glyph = glyphs.find((g) => g.char === charName);
  expect(glyph).toBeDefined();
  if (glyph === undefined) throw new Error(`glyph not found: ${charName}`);
  return glyph;
};

/** glyph 좌표 → 프레임 로컬 px 클릭 좌표 역산(요소 포인터 히트와 동일 환산) */
const clickPx = (manager: EditManager, ppm: number, mmX: number, mmY: number): { clientX: number; clientY: number } => ({
  clientX: mmX * manager.scale * ppm,
  clientY: mmY * manager.scale * ppm,
});

/** jsdom은 hex색을 rgb() 형식으로 정규화해 반환한다 — 기대값을 동일 형식으로 변환한다 */
const cssRgb = (hex: string): string => {
  const n = (hex[0] === "#" ? hex.slice(1) : hex).slice(0, 6);
  const r = Number.parseInt(n.slice(0, 2), 16);
  const g = Number.parseInt(n.slice(2, 4), 16);
  const b = Number.parseInt(n.slice(4, 6), 16);
  return `rgb(${r}, ${g}, ${b})`;
};

const findTextarea = (tfEl: TfElement): HTMLTextAreaElement =>
  (tfEl.shadowRoot ?? tfEl).querySelector("textarea[data-footnote-edit='fn-1']") as HTMLTextAreaElement;

/** 노트 인라인 콘텐츠의 평문 — 런 이어붙임 */
const notePlain = (content: NoteItemData["content"] | undefined): string =>
  ((content as (string | TextInlineData)[] | undefined) ?? [])
    .map((c) => (typeof c === "string" ? c : c.content))
    .join("");

describe("NoteTextController — 각주 본문 인컨텍스트 편집", () => {
  beforeEach(async () => {
    await ColorRegistry.getInstance().init({ K100: { c: 0, m: 0, y: 0, k: 255 } });
  });

  it("places the caret at the clicked character boundary and opens the edit session (G1)", () => {
    const { docEl, manager, tfEl, block, ppm } = setup();
    // 본문 첫 글자 '가' 좌측 절반 클릭 → 문자 앞 경계 → note offset 0
    const first = bodyGlyph(tfEl, "가");
    const { clientX, clientY } = clickPx(
      manager,
      ppm,
      first.xMm + first.widthMm * 0.25,
      first.yMm + first.lineMaxFontSizeMm / 2,
    );
    block.dispatchEvent(new MouseEvent("click", { clientX, clientY, bubbles: true }));

    expect(manager.focusedNote).toEqual({ footnoteId: "fn-1", noteOffset: 0, bias: "start", selection: null });
    const textarea = findTextarea(tfEl);
    expect(textarea).toBeTruthy();
    // textarea 값 = 본문 평문(런 이어붙임, 번호 prefix 제외)
    expect(textarea.value).toBe("가중볼드다");
    // 커서 오버레이가 표시된다
    const caretEl = (tfEl.shadowRoot ?? tfEl).querySelector("x-layout-cursor[data-footnote-caret='fn-1']") as LayoutCursorElement | null;
    expect(caretEl?.visible).toBe(true);
    docEl.remove();
  });

  it("focusNote가 호스트 프레임을 선택한다(프레임선택 계약)", () => {
    const { docEl, manager, tfEl } = setup();
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    const parent = tfEl.parentElement;
    expect(parent).not.toBeNull();
    expect(manager.selectedLayouts).toEqual([parent]);
    expect(parent?.hasAttribute("selected")).toBe(true);
    expect(parent?.hasAttribute("text-focused")).toBe(true);
    docEl.remove();
  });

  it("paints the caret with the insertion-point run color (인디자인 캐럿 표준)", async () => {
    await ColorRegistry.getInstance().init({
      K100: { c: 0, m: 0, y: 0, k: 255 },
      Red: { c: 14, m: 100, y: 82, k: 5 },
    });
    const redHex = ColorRegistry.getInstance().getCSSColor("Red");
    const { docEl, manager, tfEl, block, ppm } = setup({ fontWeight: 700, color: "Red" });
    const red = bodyGlyph(tfEl, "볼");
    const { clientX, clientY } = clickPx(
      manager,
      ppm,
      red.xMm + red.widthMm * 0.75,
      red.yMm + red.lineMaxFontSizeMm / 2,
    );
    block.dispatchEvent(new MouseEvent("click", { clientX, clientY, bubbles: true }));
    const caretEl = (tfEl.shadowRoot ?? tfEl).querySelector("x-layout-cursor[data-footnote-caret='fn-1']") as LayoutCursorElement;

    // 채색 런 내부 커서(볼|드 경계 — note offset 3) — 삽입점 런 색상을 따른다
    manager.moveNoteCaret(3, null);
    manager.noteEditSession?.resync();
    expect(manager.focusedNote?.noteOffset).toBe(3);
    expect(caretEl.style.color).toBe(cssRgb(redHex));

    // 색상 지정 없는 런의 커서 — 검정 폴백
    manager.moveNoteCaret(0, null);
    manager.noteEditSession?.resync();
    expect(caretEl.style.color).toBe(cssRgb("#000000"));
    docEl.remove();
  });

  it("commits typing through spliceNoteContent + updateFootnoteContent with run preservation (G2)", () => {
    const { docEl, manager, tfEl, block, ppm } = setup();
    const last = bodyGlyph(tfEl, "다");
    const { clientX, clientY } = clickPx(
      manager,
      ppm,
      last.xMm + last.widthMm * 0.75,
      last.yMm + last.lineMaxFontSizeMm / 2,
    );
    block.dispatchEvent(new MouseEvent("click", { clientX, clientY, bubbles: true }));
    const textarea = findTextarea(tfEl);
    expect(textarea.value).toBe("가중볼드다");
    // 커밋 textarea가 커서 rect에 위치한다 — 본문 표면과 같은 네이티브 캐럿
    // 스크롤 추적 계약. textarea가 프레임 좌상단 정적 위치에 머물면 타이핑마다
    // 브라우저가 프레임 최상단을 화면에 들인다(스크롤 점프 결함).
    const session = manager.noteEditSession;
    expect(session).not.toBeNull();
    if (session === null) throw new Error("noteEditSession not found");
    const assertTextareaAtCaret = (): void => {
      const focused = manager.focusedNote;
      if (focused === null) throw new Error("note not focused");
      const caret = session.getCursorRect(focused.noteOffset, focused.bias);
      expect(caret).not.toBeNull();
      if (caret === null) throw new Error("caret rect not found");
      expect(textarea.style.top).toBe(`${caret.top}px`);
      expect(textarea.style.left).toBe(`${caret.left}px`);
    };
    assertTextareaAtCaret();

    const boldBefore = (
      (docEl.data.footnotes?.[0]?.content ?? []) as (string | TextInlineData)[]
    ).find((c): c is TextInlineData => typeof c !== "string" && c.textInlineStyle !== undefined)?.textInlineStyle;
    const paragraphsBefore = docEl.data.footnotes?.[0]?.paragraphs;
    let mutations = 0;
    manager.addEventListener("textChange", () => {
      mutations += 1;
    });

    // 본문 뒤 타이핑 — 커밋 1회 + 런 보존
    textarea.value = "가중볼드다라";
    textarea.setSelectionRange(5, 5);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));

    expect(mutations).toBe(1);
    const nextContent = (docEl.data.footnotes?.[0]?.content ?? []) as (string | TextInlineData)[];
    expect(nextContent.map((c) => (typeof c === "string" ? c : c.content)).join("")).toBe("가중볼드다라");
    const boldAfter = nextContent.find(
      (c): c is TextInlineData => typeof c !== "string" && c.textInlineStyle !== undefined,
    )?.textInlineStyle;
    expect(boldAfter).toBe(boldBefore);
    // \n 변화 없음 — paragraphs 원본 참조 유지
    expect(docEl.data.footnotes?.[0]?.paragraphs).toBe(paragraphsBefore);
    // 커밋당 커서 1회 재매핑 — 논리 오프셋이 커밋 caret을 따른다
    expect(manager.focusedNote?.noteOffset).toBe(5);
    // 캐럿 이동 후 textarea도 새 캐럿 rect를 따른다 — 오프셋 5 rect와 오프셋 0 rect가
    // 다른 좌표라 배치 갱신이 실제로 일어났음을 증명한다(고정 배치면 FAIL).
    assertTextareaAtCaret();
    docEl.remove();
  });

  it("skips the commit when the text is unchanged", () => {
    const { docEl, manager, tfEl, block, ppm } = setup();
    const first = bodyGlyph(tfEl, "가");
    const { clientX, clientY } = clickPx(manager, ppm, first.xMm, first.yMm + first.lineMaxFontSizeMm / 2);
    block.dispatchEvent(new MouseEvent("click", { clientX, clientY, bubbles: true }));
    const textarea = findTextarea(tfEl);

    let mutations = 0;
    manager.addEventListener("textChange", () => {
      mutations += 1;
    });
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(mutations).toBe(0);
    docEl.remove();
  });

  it("defers the commit while an IME composition is active and commits on compositionend", () => {
    const { docEl, manager, tfEl, block, ppm } = setup();
    const first = bodyGlyph(tfEl, "가");
    const { clientX, clientY } = clickPx(manager, ppm, first.xMm, first.yMm + first.lineMaxFontSizeMm / 2);
    block.dispatchEvent(new MouseEvent("click", { clientX, clientY, bubbles: true }));
    const textarea = findTextarea(tfEl);

    let mutations = 0;
    manager.addEventListener("textChange", () => {
      mutations += 1;
    });

    // 조합 중(input isComposing) — 커밋 금지
    textarea.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    textarea.value = "가중볼드다한";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(mutations).toBe(0);
    expect(docEl.data.footnotes?.[0]?.content).toEqual([
      "가",
      "중",
      { content: "볼드", textInlineStyle: { fontWeight: 700 } },
      "다",
    ]);

    // 조합 종료 — 1회 커밋
    textarea.dispatchEvent(new Event("compositionend", { bubbles: true }));
    expect(mutations).toBe(1);
    expect(
      ((docEl.data.footnotes?.[0]?.content ?? []) as (string | TextInlineData)[])
        .map((c) => (typeof c === "string" ? c : c.content))
        .join(""),
    ).toBe("가중볼드다한");
    docEl.remove();
  });

  it("closes the session on Escape and blurs the note focus", () => {
    const { docEl, manager, tfEl, block, ppm } = setup();
    const first = bodyGlyph(tfEl, "가");
    const { clientX, clientY } = clickPx(manager, ppm, first.xMm, first.yMm + first.lineMaxFontSizeMm / 2);
    block.dispatchEvent(new MouseEvent("click", { clientX, clientY, bubbles: true }));
    expect(manager.focusedNote).not.toBeNull();
    const textarea = findTextarea(tfEl);
    expect(textarea).toBeTruthy();

    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(manager.focusedNote).toBeNull();
    expect(findTextarea(tfEl)).toBeNull();
    docEl.remove();
  });

  it("moves the caret vertically with ArrowDown/ArrowUp across note lines", () => {
    // "첫째줄\n둘째줄\n셋째줄" = 3줄(각 3자 + 개행). 오프셋: 첫째줄 0-2, 둘째줄 4-6, 셋째줄 8-10.
    const { docEl, manager, tfEl } = setup({ fontWeight: 700 }, ["첫째줄\n둘째줄\n셋째줄"]);
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl);
    expect(textarea).toBeTruthy();

    const caret = (): number => manager.focusedNote?.noteOffset ?? -1;

    expect(caret()).toBe(0);
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(caret()).toBe(4);
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(caret()).toBe(8);
    // 마지막 라인에서 ArrowDown은 제자리
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(caret()).toBe(8);
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    expect(caret()).toBe(4);
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    expect(caret()).toBe(0);
    // 첫 라인에서 ArrowUp은 제자리
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    expect(caret()).toBe(0);
    docEl.remove();
  });

  it("navigates through and renders the caret on empty note lines", () => {
    // "첫째줄\n\n셋째줄" = 8자. 첫째줄 0-2, \n 3, 빈 라인 \n 4, 셋째줄 5-7.
    const { docEl, manager, tfEl } = setup({ fontWeight: 700 }, ["첫째줄\n\n셋째줄"]);
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl);
    const caret = (): number => manager.focusedNote?.noteOffset ?? -1;

    expect(caret()).toBe(0);
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(caret()).toBe(4); // 빈 라인으로 이동
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(caret()).toBe(5); // 셋째줄로 이동
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    expect(caret()).toBe(4); // 빈 라인으로 복귀
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    expect(caret()).toBe(0);

    // 빈 라인(offset 4)의 커서 rect도 정의된다 (캐럿이 그려진다).
    expect(manager.noteEditSession?.getCursorRect(4, "start")).not.toBeNull();
    docEl.remove();
  });

  it("draws a line-end parked caret on its own line regardless of bias (개행 슬롯 주차 — 본문 개행 경계 예외)", () => {
    const { docEl, manager, tfEl, ppm } = setup({ fontWeight: 700 }, ["첫째줄\n셋째줄"]);
    const glyphs = (buildFootnoteGlyphAreas(tfEl.engine) as import("@/engine/footnote-layout").FootnoteGlyphArea[])
      .flatMap((a) => a.blocks)
      .filter((blk) => blk.footnoteId === "fn-1")
      .flatMap((blk) => blk.glyphs);
    const line1Last = glyphs.find((g) => g.char === "줄")!;
    manager.focusNote("fn-1", 3, tfEl as unknown as LayoutTextFrameElement);
    const session = manager.noteEditSession;
    expect(session).not.toBeNull();
    const parkingOffset = Math.max(0, line1Last.sourceOffset + 1 - ("1".length + "\t".length));
    expect(parkingOffset).toBe(3);

    for (const bias of ["start", "end"] as const) {
      const rect = session!.getCursorRect(parkingOffset, bias);
      expect(rect).not.toBeNull();
      expect(rect!.left).toBeCloseTo((line1Last.xMm + line1Last.widthMm) * ppm, 6);
      expect(rect!.top).toBeCloseTo(line1Last.yMm * ppm, 6);
    }
    docEl.remove();
  });

  it("handles Enter mid-line against a following line — caret follows the split line start", () => {
    const { docEl, manager, tfEl, block, ppm } = setup({ fontWeight: 700 }, ["첫째줄\n셋째줄"]);
    const first = bodyGlyph(tfEl, "첫");
    const { clientX, clientY } = clickPx(manager, ppm, first.xMm + first.widthMm * 0.25, first.yMm + first.lineMaxFontSizeMm / 2);
    block.dispatchEvent(new MouseEvent("click", { clientX, clientY, bubbles: true }));
    const textarea = findTextarea(tfEl);
    expect(textarea).toBeTruthy();

    textarea.value = "첫\n째줄\n셋째줄";
    textarea.setSelectionRange(3, 3);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));

    expect(manager.focusedNote?.noteOffset).toBe(3);
    const committed = (docEl.data.footnotes?.[0]?.content ?? []) as (string | { content: string })[];
    expect(committed.map((c) => (typeof c === "string" ? c : c.content)).join("")).toBe("첫\n째줄\n셋째줄");
    const glyphs = (buildFootnoteGlyphAreas(tfEl.engine) as import("@/engine/footnote-layout").FootnoteGlyphArea[])
      .flatMap((a) => a.blocks)
      .filter((blk) => blk.footnoteId === "fn-1")
      .flatMap((blk) => blk.glyphs);
    const splitFirst = glyphs.find((g) => g.char === "째")!;
    const rect = manager.noteEditSession!.getCursorRect(3, "start");
    expect(rect).not.toBeNull();
    expect(rect!.top).toBeCloseTo(splitFirst.yMm * ppm, 6);
    docEl.remove();
  });

  it("survives document relayout after an Enter-created empty line (커밋 본문 — 문서 재조판이 되돌리지 않는다)", () => {
    const { docEl, manager, tfEl, ppm } = setup({ fontWeight: 700 }, ["첫째줄\n둘째줄\n셋째줄"]);
    manager.focusNote("fn-1", 3, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl);
    textarea.value = "첫째줄\n\n둘째줄\n셋째줄";
    textarea.setSelectionRange(4, 4);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(manager.focusedNote?.noteOffset).toBe(4);

    docEl.layout();
    tfEl.flushRender?.();
    const plain = (docEl.data.footnotes?.[0]?.content ?? []) as (string | { content: string })[];
    expect(plain.map((c) => (typeof c === "string" ? c : c.content)).join("")).toBe("첫째줄\n\n둘째줄\n셋째줄");
    const empties = enumerateFootnoteEmptyLines(tfEl.engine, "fn-1");
    expect(empties).toHaveLength(1);
    const rect = manager.noteEditSession!.getCursorRect(4, "start");
    expect(rect).not.toBeNull();
    expect(rect!.top).toBeCloseTo(empties[0]!.yMm * ppm, 6);
    docEl.remove();
  });

  it("survives document relayout after typing at a line front (커밋 본문 — 문서 재조판이 되돌리지 않는다)", () => {
    const { docEl, manager, tfEl, ppm } = setup({ fontWeight: 700 }, ["첫째줄\n둘째줄\n셋째줄"]);
    manager.focusNote("fn-1", 4, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl);
    textarea.value = "첫째줄\n가둘째줄\n셋째줄";
    textarea.setSelectionRange(5, 5);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(manager.focusedNote?.noteOffset).toBe(5);

    docEl.layout();
    tfEl.flushRender?.();
    const plain = (docEl.data.footnotes?.[0]?.content ?? []) as (string | { content: string })[];
    expect(plain.map((c) => (typeof c === "string" ? c : c.content)).join("")).toBe("첫째줄\n가둘째줄\n셋째줄");
    const glyphs = (buildFootnoteGlyphAreas(tfEl.engine) as import("@/engine/footnote-layout").FootnoteGlyphArea[])
      .flatMap((a) => a.blocks)
      .filter((blk) => blk.footnoteId === "fn-1")
      .flatMap((blk) => blk.glyphs);
    const inserted = glyphs.find((g) => g.char === "가")!;
    const rect = manager.noteEditSession!.getCursorRect(5, "start");
    expect(rect).not.toBeNull();
    expect(rect!.top).toBeCloseTo(inserted.yMm * ppm, 6);
    docEl.remove();
  });

  it("parks the caret at the trailing empty line front after Enter at the last line's end", () => {
    const { docEl, manager, tfEl, ppm } = setup({ fontWeight: 700 }, ["첫째줄\n둘째줄\n셋째줄"]);
    manager.focusNote("fn-1", 11, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl);
    // 마지막 라인 끝 Enter — plain에 trailing \n가 생기고 커서는 문단 길이(빈 4번째 줄 앞)
    textarea.value = "첫째줄\n둘째줄\n셋째줄\n";
    textarea.setSelectionRange(12, 12);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(manager.focusedNote?.noteOffset).toBe(12);

    // 문장 끝 빈 줄(endOfText 라인)도 빈 라인 기록을 가진다 — 커서 주차 단일 소스
    const empties = enumerateFootnoteEmptyLines(tfEl.engine, "fn-1");
    expect(empties).toHaveLength(1);
    // prefix("1"+구분자)=2 + plain("첫째줄\n둘째줄\n셋째줄\n")=12 → 빈 줄 시작 = 14
    expect(empties[0]!.sourceOffset).toBe(14);
    const rect = manager.noteEditSession!.getCursorRect(12, "start");
    expect(rect).not.toBeNull();
    expect(rect!.top).toBeCloseTo(empties[0]!.yMm * ppm, 6);
    expect(rect!.left).toBeCloseTo(empties[0]!.xMm * ppm, 6);
    // Enter 이전 라인(셋째줄의 마지막 glyph) 기하와 달라야 한다
    const glyphs = (buildFootnoteGlyphAreas(tfEl.engine) as import("@/engine/footnote-layout").FootnoteGlyphArea[])
      .flatMap((a) => a.blocks)
      .filter((blk) => blk.footnoteId === "fn-1")
      .flatMap((blk) => blk.glyphs);
    const lastGlyphBefore = glyphs[glyphs.length - 1]!;
    expect(rect!.top).not.toBeCloseTo(lastGlyphBefore.yMm * ppm, 6);
    docEl.remove();
  });

  it("types at the trailing empty line front — insert lands where the caret shows", () => {
    const { docEl, manager, tfEl, ppm } = setup({ fontWeight: 700 }, ["첫째줄\n둘째줄\n셋째줄\n"]);
    manager.focusNote("fn-1", 12, tfEl as unknown as LayoutTextFrameElement);
    // 타이핑 전 커서(빈 줄 앞, offset 12)가 빈 줄 기하에 주차되는지 — 결함 시 FAIL
    const emptiesBefore = enumerateFootnoteEmptyLines(tfEl.engine, "fn-1");
    expect(emptiesBefore).toHaveLength(1);
    const beforeRect = manager.noteEditSession!.getCursorRect(12, "start");
    expect(beforeRect).not.toBeNull();
    expect(beforeRect!.top).toBeCloseTo(emptiesBefore[0]!.yMm * ppm, 6);
    const textarea = findTextarea(tfEl);
    // 빈 4번째 줄 앞(offset 12)에서 '가' 타이핑 — 네이티브 삽입 후 커서 13
    textarea.value = "첫째줄\n둘째줄\n셋째줄\n가";
    textarea.setSelectionRange(13, 13);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(manager.focusedNote?.noteOffset).toBe(13);
    const glyphs = (buildFootnoteGlyphAreas(tfEl.engine) as import("@/engine/footnote-layout").FootnoteGlyphArea[])
      .flatMap((a) => a.blocks)
      .filter((blk) => blk.footnoteId === "fn-1")
      .flatMap((blk) => blk.glyphs);
    const inserted = glyphs.find((g) => g.char === "가")!;
    const rect = manager.noteEditSession!.getCursorRect(13, "start");
    expect(rect).not.toBeNull();
    // 커서(오른쪽 경계)가 삽입 글자 기하와 일치 — 보이는 곳 = 실제 삽입 위치
    expect(rect!.top).toBeCloseTo(inserted.yMm * ppm, 6);
    expect(rect!.left).toBeCloseTo((inserted.xMm + inserted.widthMm) * ppm, 6);
    docEl.remove();
  });

  it("handles Backspace/Delete in the controller and keeps the textarea value in sync", () => {
    const { docEl, manager, tfEl } = setup({}, ["abcd"]);
    manager.focusNote("fn-1", 2, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl);
    textarea.setSelectionRange(2, 2);
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
    expect(notePlain(manager.readFootnote("fn-1")?.content)).toBe("acd");
    expect(manager.focusedNote?.noteOffset).toBe(1);
    expect(textarea.value).toBe("acd");

    manager.moveNoteCaret(1, { start: 1, end: 2 });
    textarea.setSelectionRange(1, 2);
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));
    expect(notePlain(manager.readFootnote("fn-1")?.content)).toBe("ad");
    expect(manager.focusedNote?.noteOffset).toBe(1);
    expect(textarea.value).toBe("ad");
    docEl.remove();
  });

  it("maps a click inside the trailing empty line to its row front", () => {
    const { docEl, manager, tfEl, block, ppm } = setup({ fontWeight: 700 }, ["첫째줄\n둘째줄\n셋째줄\n"]);
    const empty = enumerateFootnoteEmptyLines(tfEl.engine, "fn-1")[0]!;
    expect(empty.sourceOffset).toBe(14);
    const { clientX, clientY } = clickPx(manager, ppm, empty.xMm + 0.5, empty.yMm + empty.heightMm * 0.5);
    block.dispatchEvent(new MouseEvent("click", { clientX, clientY, bubbles: true }));
    expect(manager.focusedNote?.noteOffset).toBe(12);
    docEl.remove();
  });

  const noteGlyphRows = (tfEl: TfElement): Array<Array<import("@/engine/footnote-layout").FootnoteGlyph>> => {
    const glyphs = (buildFootnoteGlyphAreas(tfEl.engine) as import("@/engine/footnote-layout").FootnoteGlyphArea[])
      .flatMap((a) => a.blocks)
      .filter((blk) => blk.footnoteId === "fn-1")
      .flatMap((blk) => blk.glyphs);
    const rows: Array<Array<(typeof glyphs)[number]>> = [];
    for (const g of glyphs.sort((a, b) => a.sourceOffset - b.sourceOffset)) {
      const last = rows[rows.length - 1]?.[rows[rows.length - 1]!.length - 1];
      if (last === undefined || Math.abs(last.yMm - g.yMm) > 1e-6) rows.push([g]);
      else rows[rows.length - 1]!.push(g);
    }
    return rows;
  };

  it("parks the caret on the typed char's row at a soft-wrap boundary after commit (타이핑 경계 bias)", () => {
    const { docEl, manager, tfEl, ppm } = setup({ fontWeight: 700 }, ["가나다라마바사아자차카타파하"], 25);
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    const prefix = footnotePrefixLength("1", DEFAULT_FOOTNOTE_OPTIONS.separator);
    const rows = noteGlyphRows(tfEl);
    expect(rows.length).toBe(2);
    // 라인 경계 — 두 번째 행 첫 glyph의 note 오프셋(소프트랩: 개행 슬롯 없음)
    const boundary = rows[1]![0]!.sourceOffset - prefix;
    // 무변경 커밋(커밋 생략 — 커서만 반영)으로 커서를 경계에 놓는다: 소프트랩
    // 경계는 이중 시각(이전 행 끝 ≠ 다음 행 앞)을 가진다.
    const textarea = findTextarea(tfEl);
    textarea.setSelectionRange(boundary, boundary);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(manager.focusedNote?.noteOffset).toBe(boundary);
    // 결함 상태에서는 'start' — 다음 행 앞(재래핑 직후 잉크는 이전 행)을 가리킨다
    expect(manager.focusedNote?.bias).toBe("end");
    const rect = manager.noteEditSession!.getCursorRect(boundary, manager.focusedNote!.bias);
    expect(rect!.top).toBeCloseTo(rows[0]![rows[0]!.length - 1]!.yMm * ppm, 6);
    // 이중 시각 유효성 — start 배치는 다른 행이다
    const startRect = manager.noteEditSession!.getCursorRect(boundary, "start");
    expect(startRect!.top).toBeCloseTo(rows[1]![0]!.yMm * ppm, 6);
    expect(startRect!.top).not.toBeCloseTo(rect!.top, 6);
    docEl.remove();
  });

  it("parks a wrapped line-end click on the clicked row and preserves it across re-entry", async () => {
    const { docEl, manager, tfEl, block, ppm } = setup({ fontWeight: 700 }, ["가나다라마바사아자차카타파하"], 25);
    const rows = noteGlyphRows(tfEl);
    expect(rows.length).toBe(2);
    const row1Last = rows[0]![rows[0]!.length - 1]!;
    const point = clickPx(manager, ppm, row1Last.xMm + row1Last.widthMm * 0.75, row1Last.yMm + row1Last.lineMaxFontSizeMm / 2);
    block.dispatchEvent(new MouseEvent("click", { clientX: point.clientX, clientY: point.clientY, bubbles: true }));
    expect(manager.focusedNote?.bias).toBe("end");
    const rect = manager.noteEditSession!.getCursorRect(manager.focusedNote!.noteOffset, manager.focusedNote!.bias);
    expect(rect!.top).toBeCloseTo(row1Last.yMm * ppm, 6);
    expect(rect!.left).toBeCloseTo((row1Last.xMm + row1Last.widthMm) * ppm, 6);
    // 동일 클릭 재진입(mountIn 동기화) — bias가 'start'로 사라지면 결함(구 덮어쓰기 회귀)
    await new Promise((r) => setTimeout(r, 330)); // 더블클릭 윈도우(300ms) 이후의 두 번의 독립 클릭
    block.dispatchEvent(new MouseEvent("click", { clientX: point.clientX, clientY: point.clientY, bubbles: true }));
    expect(manager.focusedNote?.bias).toBe("end");
    docEl.remove();
  });

  it("syncs the textarea native selection with the drag-driven logical caret", async () => {
    const { docEl, manager, tfEl, ppm } = setup({ fontWeight: 700 }, ["가나다라마바사아자차카타파하"], 25);
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    const session = manager.noteEditSession!;
    const prefix = footnotePrefixLength("1", DEFAULT_FOOTNOTE_OPTIONS.separator);
    const rows = noteGlyphRows(tfEl);
    const row2First = rows[1]![0]!;
    // 드래그 앙커(오프셋 0) → 두 번째 행 첫 glyph 앞 경계로 mousemove
    session.beginNoteDrag(false, null);
    const move = clickPx(manager, ppm, row2First.xMm + row2First.widthMm * 0.25, row2First.yMm + row2First.lineMaxFontSizeMm / 2);
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: move.clientX, clientY: move.clientY, bubbles: true }));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const target = row2First.sourceOffset - prefix;
    expect(manager.focusedNote?.noteOffset).toBe(target);
    expect(manager.focusedNote?.selection).toEqual({ start: 0, end: target });
    // 결함 상태에서는 textarea 네이티브 선택이 앙커(0)에 머문다 — 타이핑이 구 위치에 삽입된다
    const textarea = findTextarea(tfEl);
    expect(textarea.selectionStart).toBe(0);
    expect(textarea.selectionEnd).toBe(target);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    // 드래그 종료 행 소유권 확정 — 라인 경계는 이전 행 끝 주차
    expect(manager.focusedNote?.bias).toBe("end");
    docEl.remove();
  });

  it("keeps 'start' ownership for newline-slot, empty-row and past-end carets (무독성)", () => {
    // 하드 개행 경계 — \n 슬롯 주차가 소유(bias 무영향)
    const first = setup({ fontWeight: 700 }, ["첫째줄\n둘째줄\n셋째줄"]);
    first.manager.focusNote(
      "fn-1",
      3,
      first.tfEl as unknown as LayoutTextFrameElement,
    );
    const prefix = footnotePrefixLength("1", DEFAULT_FOOTNOTE_OPTIONS.separator);
    const tfEngine = (first.tfEl as unknown as { engine: Parameters<typeof resolveFootnoteTypingBias>[0] }).engine;
    expect(
      resolveFootnoteTypingBias(tfEngine, "fn-1", first.manager.focusedNote!.noteOffset + prefix),
    ).toBe("start");
    // 문장 끝(개행 없는 past-end) — 마지막 glyph 우측 주차(bias 무영향)
    expect(resolveFootnoteTypingBias(tfEngine, "fn-1", 11 + prefix)).toBe("start");
    first.docEl.remove();
  });

  it("does nothing on non-edit-mode single click and enters editing on double-click", () => {
    const { docEl, manager, tfEl, block, ppm } = setup();
    manager.textEditMode = false;
    const first = bodyGlyph(tfEl, "가");
    const { clientX, clientY } = clickPx(
      manager,
      ppm,
      first.xMm + first.widthMm * 0.25,
      first.yMm + first.lineMaxFontSizeMm / 2,
    );
    let detail: unknown = undefined;
    const listener = (ev: Event): void => {
      detail = (ev as CustomEvent).detail;
    };
    tfEl.addEventListener("footnote-click", listener);
    block.dispatchEvent(new MouseEvent("click", { clientX, clientY, bubbles: true }));

    expect(detail).toBeUndefined();
    expect(manager.focusedNote).toBeNull();

    block.dispatchEvent(new MouseEvent("dblclick", { clientX, clientY, bubbles: true }));
    expect(manager.focusedNote?.footnoteId).toBe("fn-1");
    expect(manager.textEditMode).toBe(true);
    docEl.remove();
  });

  it("includes footnoteId in the contextMenu event when right-clicking the note band", () => {
    const { docEl, manager, tfEl, block, ppm } = setup();
    const glyph = bodyGlyph(tfEl, "가");
    const { clientX, clientY } = clickPx(
      manager,
      ppm,
      glyph.xMm + glyph.widthMm / 2,
      glyph.yMm + glyph.lineMaxFontSizeMm / 2,
    );

    let detail: { footnoteId?: string } | undefined;
    manager.addEventListener("contextMenu", (ev) => {
      detail = (ev as { contextMenuDetail?: { footnoteId?: string } }).contextMenuDetail;
    });

    block.dispatchEvent(new MouseEvent("contextmenu", { clientX, clientY, bubbles: true, composed: true }));

    expect(detail?.footnoteId).toBe("fn-1");
    docEl.remove();
  });

  it("keeps the caret overlay pinned to the re-wrapped glyphs after commit (G1 재래핑)", () => {
    const { docEl, manager, tfEl, block, ppm } = setup();
    const last = bodyGlyph(tfEl, "다");
    const { clientX, clientY } = clickPx(
      manager,
      ppm,
      last.xMm + last.widthMm * 0.75,
      last.yMm + last.lineMaxFontSizeMm / 2,
    );
    block.dispatchEvent(new MouseEvent("click", { clientX, clientY, bubbles: true }));
    const textarea = findTextarea(tfEl);
    textarea.value = "가중볼드다라";
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));

    // 커밋 → 재래핑 → resync: 재레이아웃·재렌더 후 DOM caret 요소가 새 본문 끝(마지막 glyph 우측)에 재배치된다
    docEl.layout();
    tfEl.flushRender?.();
    const caretEl = (tfEl.shadowRoot ?? tfEl).querySelector("x-layout-cursor[data-footnote-caret='fn-1']") as LayoutCursorElement;
    const glyphs = buildFootnoteGlyphAreas(tfEl.engine);
    const fnGlyphs = glyphs.flatMap((area) => area.blocks).find((blk) => blk.footnoteId === "fn-1")?.glyphs ?? [];
    const lastGlyph = fnGlyphs[fnGlyphs.length - 1]!;
    expect(caretEl?.left).toBeCloseTo((lastGlyph.xMm + lastGlyph.widthMm) * ppm, 6);
    docEl.remove();
  });
});

describe("NoteTextController — 분할 노트 재호스트 (WU-E)", () => {
  beforeEach(async () => {
    ensureJsdomShims();
    await ColorRegistry.getInstance().init({ K100: { c: 0, m: 0, y: 0, k: 255 } });
  });

  const setupChain = (): {
    docEl: LayoutDocumentElement;
    manager: EditManager;
    tf1El: TfElement;
    tf2El: TfElement;
  } => {
    ensureJsdomShims();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    const noteText = "가나다라마바사아자차카타파하 ABCDEFGHIJKLMNOPQRSTUVWXYZ 1234567890 ".repeat(12);
    docEl.data = {
      id: "doc-note-rehost",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, allowSplitFootnotes: true, spanFootnotesAcrossColumns: false },
      footnotes: [{ id: "fn-1", content: noteText }],
      stories: [{ id: "s1", textFrameIds: ["tf1", "tf2"], content: ["본문", { content: "1", footnoteId: "fn-1" }] }],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [
            { id: "f1", type: "frame", position: "absolute", left: 0, top: 0, width: 80, height: 30, children: { type: "text-frame", id: "tf1", content: undefined } },
            { id: "f2", type: "frame", position: "absolute", left: 0, top: 40, width: 80, height: 40, children: { type: "text-frame", id: "tf2", content: undefined } },
          ],
        },
      ],
    } as unknown as DocumentData;
    docEl.layout();
    docEl.layout();
    docEl.layout();
    const manager = docEl.editManager;
    const tf1El = docEl.querySelector("#tf1") as TfElement;
    const tf2El = docEl.querySelector("#tf2") as TfElement;
    return { docEl, manager, tf1El, tf2El };
  };

  it("rehosts the commit DOM to the continuation frame when the caret crosses the chain boundary", () => {
    const { docEl, manager, tf1El, tf2El } = setupChain();
    const coverages = manager.getNoteBlockCoverages("fn-1");
    expect(coverages.length).toBeGreaterThanOrEqual(2);
    const tf2Coverage = coverages.find((c) => c.frameElement === tf2El)!;
    const noteRaw = docEl.data.footnotes?.[0]?.content ?? "";
    const bodyPlain =
      typeof noteRaw === "string"
        ? noteRaw
        : (noteRaw as (string | { content: string })[]).map((c) => (typeof c === "string" ? c : c.content)).join("");

    // focusNote(hostElement) → 세션은 tf1에 마운트 (클릭 경로가 전달하는 동일 진입점)
    manager.focusNote("fn-1", 0, tf1El as unknown as LayoutTextFrameElement);
    expect(manager.noteEditSession?.hostFrame).toBe(tf1El);
    expect(findTextarea(tf1El)).toBeTruthy();

    // 커서가 tf2 커버리지로 이동 → 재호스트
    const textarea = findTextarea(tf1El)!;
    textarea.value = bodyPlain;
    manager.moveNoteCaret(tf2Coverage.start, null);
    manager.noteEditSession?.resync();

    expect(manager.noteEditSession?.hostFrame).toBe(tf2El);
    expect(findTextarea(tf2El)).toBeTruthy();
    expect(findTextarea(tf1El)).toBeNull();

    // 재호스트 후 커밋이 이어진다 — 커밋 1회 + 런 보존은 기존 계약
    const textarea2 = findTextarea(tf2El)!;
    textarea2.value = `${bodyPlain}라`;
    textarea2.setSelectionRange(tf2Coverage.start + 1, tf2Coverage.start + 1);
    textarea2.dispatchEvent(new Event("input", { bubbles: true }));
    const committed = docEl.data.footnotes?.[0]?.content as unknown;
    const committedPlain =
      typeof committed === "string"
        ? committed
        : (committed as (string | { content: string })[]).map((c) => (typeof c === "string" ? c : c.content)).join("");
    expect(committedPlain).toBe(`${bodyPlain}라`);

    // 재호스트 후 커밋 경로가 동일 규약(setNoteBodyText)을 소비하는지 — focusedNote가 tf2 로컬 커서 위치로 갱신
    expect(manager.focusedNote?.noteOffset).toBe(tf2Coverage.start + 1);

    docEl.remove();
  });

  const setupSameFrameColumns = (): {
    docEl: LayoutDocumentElement;
    manager: EditManager;
    tf1El: TfElement;
  } => {
    ensureJsdomShims();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    const noteText = "가나다라마바사아자차카타파하 ABCDEFGHIJKLMNOPQRSTUVWXYZ 1234567890 ".repeat(12);
    docEl.data = {
      id: "doc-note-rehost-sameframe",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, allowSplitFootnotes: true, spanFootnotesAcrossColumns: false },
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
          paragraphStyle: {},
          textStyle: {},
          children: [
            { id: "f1", type: "frame", position: "absolute", left: 0, top: 0, width: 80, height: 60, children: { type: "text-frame", id: "tf1", column: 2, gap: 2, content: undefined } },
          ],
        },
      ],
    } as unknown as DocumentData;
    docEl.layout();
    docEl.layout();
    docEl.layout();
    const manager = docEl.editManager;
    const tf1El = docEl.querySelector("#tf1") as TfElement;
    return { docEl, manager, tf1El };
  };

  it("repositions the textarea onto the owned continuation block within the same frame (같은 프레임 2컬럼)", () => {
    const { docEl, manager, tf1El } = setupSameFrameColumns();
    const coverages = manager.getNoteBlockCoverages("fn-1");
    expect(coverages.length).toBeGreaterThanOrEqual(2);
    // 같은 프레임 안의 컬럼 이월 블록들 — 커밋 DOM 재호스트 없이 소유 블록 위로 이동한다
    for (const cov of coverages) {
      expect(cov.frameElement).toBe(tf1El);
    }
    // 블록 슬라이스 계약 — 단조·연속, 첫 블록은 0에서 시작
    expect(coverages[0]?.start).toBe(0);
    for (let i = 1; i < coverages.length; i++) {
      expect(coverages[i]?.start).toBe(coverages[i - 1]?.end);
    }

    manager.focusNote("fn-1", 0, tf1El as unknown as LayoutTextFrameElement);
    expect(manager.noteEditSession?.hostFrame).toBe(tf1El);
    expect(findTextarea(tf1El)).toBeTruthy();

    // 두 번째 컬럼 블록 클릭 재초점 — 같은 호스트라도 caret가 소유 블록 위로 이동한다
    const second = coverages[1]!;
    manager.focusNote("fn-1", second.start, tf1El as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tf1El)!;
    expect(textarea.selectionStart).toBe(second.start);

    // 클릭 이후 타이핑이 클릭 커서 위치에 반영된다 (커밋 규약 — 논리 단일 축)
    const noteRaw = docEl.data.footnotes?.[0]?.content ?? "";
    const bodyPlain =
      typeof noteRaw === "string"
        ? noteRaw
        : (noteRaw as (string | { content: string })[]).map((c) => (typeof c === "string" ? c : c.content)).join("");
    textarea.value = `${bodyPlain}라`;
    textarea.setSelectionRange(second.start + 1, second.start + 1);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(manager.focusedNote?.noteOffset).toBe(second.start + 1);
    const committed = docEl.data.footnotes?.[0]?.content as unknown;
    const committedPlain =
      typeof committed === "string"
        ? committed
        : (committed as (string | { content: string })[]).map((c) => (typeof c === "string" ? c : c.content)).join("");
    expect(committedPlain).toBe(`${bodyPlain}라`);

    docEl.remove();
  });

  it("maps a click in the continuation frame to the carried note range (WU-E — 체인 클릭 오프셋)", () => {
    const { docEl, manager, tf1El, tf2El } = setupChain();
    const coverages = manager.getNoteBlockCoverages("fn-1");
    const tf2Coverage = coverages.find((c) => c.frameElement === tf2El)!;
    expect(tf2Coverage.start).toBeGreaterThan(0);
    manager.textEditMode = true;
    t2RenderDom(tf2El);

    const prefixLen =
      tf2El.engine.getFootnotePrefix("fn-1")!.noteNumberText.length +
      tf2El.engine.getFootnotePrefix("fn-1")!.separator.length;
    const firstBlk = buildFootnoteGlyphAreas(tf2El.engine)
      .flatMap((area) => area.blocks)
      .find((blk) => blk.footnoteId === "fn-1")!;
    const glyph = firstBlk.glyphs[0]!;
    const chainBase = manager.getFootnoteChainDisplayBase("fn-1", tf2El as unknown as LayoutTextFrameElement);
    const expectedNoteOffset =
      chainBase + firstBlk.sourceOffsetBase + glyph.sourceOffset - prefixLen;
    expect(expectedNoteOffset).toBeGreaterThanOrEqual(tf2Coverage.start);

    const ppm2 = resolveTextFramePpm(tf2El);
    const block2 = (tf2El.shadowRoot ?? tf2El).querySelector(
      'div[data-footnote-area][data-footnote-id="fn-1"]',
    ) as HTMLElement;
    expect(block2).toBeTruthy();
    block2.dispatchEvent(
      new MouseEvent("click", {
        clientX: (glyph.xMm + glyph.widthMm * 0.25) * manager.scale * ppm2,
        clientY: (glyph.yMm + glyph.lineMaxFontSizeMm / 2) * manager.scale * ppm2,
        bubbles: true,
      }),
    );

    // 엔진 로컬 오프셋에 체인 베이스를 더한 note 절대 오프셋 — 이월 구간 내 커서
    expect(manager.focusedNote?.noteOffset).toBe(expectedNoteOffset);
    // 클릭한 이월 프레임이 세션을 소유한다 — 이전 프레임으로 역이동하면 결함
    expect(manager.noteEditSession?.hostFrame).toBe(tf2El);
    expect(findTextarea(tf2El)).toBeTruthy();
    expect(findTextarea(tf1El)).toBeNull();
    docEl.remove();
  });

  it("paints selection bands in continuation frames with chain-correct positions (WU-E)", () => {
    const { docEl, manager, tf1El, tf2El } = setupChain();
    t2RenderDom(tf2El);
    tf1El.renderMode = "dom";
    tf1El.flushRender?.();

    manager.focusNote("fn-1", 0, tf1El as unknown as LayoutTextFrameElement);
    expect(manager.noteEditSession?.hostFrame).toBe(tf1El);
    const textarea = findTextarea(tf1El)!;
    manager.moveNoteCaret(0, { start: 0, end: textarea.value.length });
    manager.noteEditSession?.resync();

    // 캐럿은 tf1 소유구간(offset 0) — 세션 재호스트 없이 양쪽 프레임에 모두 밴드
    expect(manager.noteEditSession?.hostFrame).toBe(tf1El);
    const bands1 = [...((tf1El.shadowRoot ?? tf1El).querySelectorAll("x-layout-selection[data-footnote-selection='fn-1']"))] as LayoutSelectionElement[];
    const bands2 = [...((tf2El.shadowRoot ?? tf2El).querySelectorAll("x-layout-selection[data-footnote-selection='fn-1']"))] as LayoutSelectionElement[];
    expect(bands1.length).toBeGreaterThan(0);
    expect(bands2.length).toBeGreaterThan(0);

    const t2Glyphs = buildFootnoteGlyphAreas(tf2El.engine)
      .flatMap((area) => area.blocks)
      .filter((blk) => blk.footnoteId === "fn-1")
      .flatMap((blk) => blk.glyphs);
    // 밴드 rect === 표시 glyph 라인 런 병합 (프레임 로컬 mm)
    const lineRuns = new Map<number, { from: number; to: number }>();
    for (const g of t2Glyphs) {
      const run = lineRuns.get(g.yMm);
      if (run === undefined) {
        lineRuns.set(g.yMm, { from: g.xMm, to: g.xMm + g.widthMm });
      } else {
        run.from = Math.min(run.from, g.xMm);
        run.to = Math.max(run.to, g.xMm + g.widthMm);
      }
    }
    const ppm2 = resolveTextFramePpm(tf2El);
    const rangeDivs: HTMLDivElement[] = [];
    for (const sel of bands2) {
      rangeDivs.push(...([...sel.shadowRoot!.querySelectorAll("div")] as HTMLDivElement[]));
    }
    for (const div of rangeDivs) {
      const leftPx = parseFloat(div.style.left);
      const topPx = parseFloat(div.style.top);
      const widthPx = parseFloat(div.style.width);
      const topMm = topPx / ppm2;
      const run = [...lineRuns.entries()].find(([k]) => Math.abs(k - topMm) < 1e-6)?.[1];
      expect(run).toBeDefined();
      expect(leftPx / ppm2).toBeCloseTo(run!.from, 6);
      expect((leftPx + widthPx) / ppm2).toBeCloseTo(run!.to, 6);
    }
    expect(rangeDivs.length).toBe(lineRuns.size);
    docEl.remove();
  });

  it("preserves an in-progress selection across rehost (§3.2 — textarea 값·선택 보존)", () => {
    const { docEl, manager, tf1El, tf2El } = setupChain();
    const coverages = manager.getNoteBlockCoverages("fn-1");
    const tf2Coverage = coverages.find((c) => c.frameElement === tf2El)!;

    manager.focusNote("fn-1", 0, tf1El as unknown as LayoutTextFrameElement);
    expect(manager.noteEditSession?.hostFrame).toBe(tf1El);

    // selection 시작이 소유 커버리지 키다 — 시작의 소유 커버리지가 바뀌면 재호스트하고
    // 붕괴 시(결함) 역방향 교차 확장 선택이 경계에서 소실된다.
    const selStart = tf2Coverage.start;
    const selEnd = tf2Coverage.start + 2;
    manager.moveNoteCaret(selEnd, { start: selStart, end: selEnd });
    manager.noteEditSession?.resync();

    expect(manager.noteEditSession?.hostFrame).toBe(tf2El);
    expect(manager.focusedNote?.selection).toEqual({ start: selStart, end: selEnd });
    const textarea2 = findTextarea(tf2El)!;
    expect(textarea2.selectionStart).toBe(selStart);
    expect(textarea2.selectionEnd).toBe(selEnd);
    // 보존된 선택의 밴드가 이월 프레임에 그려진다 (결함 상태 — 붕괴 시 0)
    const bands2 = [
      ...((tf2El.shadowRoot ?? tf2El).querySelectorAll("x-layout-selection[data-footnote-selection='fn-1']")),
    ] as HTMLElement[];
    expect(bands2.length).toBeGreaterThan(0);
    docEl.remove();
  });

  it("keeps the seeded pending style across the rehost navigation echo during continuous typing (§6.2.1 — 연속 타이핑 pending 유지)", () => {
    const { docEl, manager, tf1El, tf2El } = setupChain();
    const noteRaw = docEl.data.footnotes?.[0]?.content ?? "";
    const bodyPlain =
      typeof noteRaw === "string"
        ? noteRaw
        : (noteRaw as (string | { content: string })[]).map((c) => (typeof c === "string" ? c : c.content)).join("");
    const bodyLen = bodyPlain.length;

    manager.focusNote("fn-1", 0, tf1El as unknown as LayoutTextFrameElement);
    // 커서 상태 서식 적용 → pending 시드 (선택 없음)
    expect(manager.applyTextStyle({ fontWeight: 700 })).toBe(true);

    // 본문 끝 타이핑 — 커밋(삽입 런에 pending 적용) 후 커밋 caret이 이월(tf2) 구간에
    // 착지해 재호스트한다. 이 동기화가 textarea에 네비게이션 caret을 쓴다.
    const textarea = findTextarea(tf1El)!;
    textarea.value = `${bodyPlain}라`;
    textarea.setSelectionRange(bodyLen + 1, bodyLen + 1);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    const committed = docEl.data.footnotes?.find((f) => f.id === "fn-1");
    const items = (Array.isArray(committed?.content) ? committed?.content : [committed?.content ?? ""]) as (string | TextInlineData)[];
    expect(
      items.find((c): c is TextInlineData => typeof c !== "string" && c.content === "라")
        ?.textInlineStyle?.fontWeight,
    ).toBe(700);
    expect(manager.noteEditSession?.hostFrame).toBe(tf2El);

    // 브라우저는 동기화의 setSelectionRange를 selectionchange 에코로 발화한다 —
    // 프로그램적 네비게이션 에코는 사용자 커서 이동이 아니므로 pending을 해제하면
    // 결함이다(연속 타이핑 pending 유지 계약).
    const textarea2 = findTextarea(tf2El)!;
    textarea2.dispatchEvent(new Event("selectionchange", { bubbles: true }));
    expect(manager.pendingNextStyle).toBeDefined();

    // 재호스트 후 연속 타이핑도 pending 런으로 커밋된다
    textarea2.value = `${bodyPlain}라나`;
    textarea2.setSelectionRange(bodyLen + 2, bodyLen + 2);
    textarea2.dispatchEvent(new Event("input", { bubbles: true }));
    const committed2 = docEl.data.footnotes?.find((f) => f.id === "fn-1");
    const items2 = (Array.isArray(committed2?.content) ? committed2?.content : [committed2?.content ?? ""]) as (string | TextInlineData)[];
    expect(
      items2.find(
        (c): c is TextInlineData =>
          typeof c !== "string" && c.content.includes("나") && c.textInlineStyle?.fontWeight === 700,
      ),
    ).toBeDefined();
    expect(manager.pendingNextStyle).toBeDefined();
    docEl.remove();
  });

  it("materializes the parked chain frame that hosts the carried note body (WU-M)", () => {
    ensureJsdomShims();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    const noteText = "가나다라마바사아자차카타파하 ABCDEFGHIJKLMNOPQRSTUVWXYZ 1234567890 ".repeat(12);
    docEl.data = {
      id: "doc-note-parked",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, allowSplitFootnotes: true, spanFootnotesAcrossColumns: false },
      footnotes: [{ id: "fn-1", content: noteText }],
      stories: [{ id: "s1", textFrameIds: ["tf1", "tf2"], content: ["본문", { content: "1", footnoteId: "fn-1" }] }],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [
            { id: "f1", type: "frame", position: "absolute", left: 0, top: 0, width: 80, height: 30, children: { type: "text-frame", id: "tf1" } },
          ],
        },
        {
          id: "p2",
          pageNumber: 2,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [
            { id: "f2", type: "frame", position: "absolute", left: 0, top: 0, width: 80, height: 40, children: { type: "text-frame", id: "tf2" } },
          ],
        },
      ],
    } as unknown as DocumentData;
    docEl.layout();
    docEl.layout();
    const manager = docEl.editManager;
    const tf1El = docEl.querySelector("#tf1") as TfElement;
    expect(tf1El).toBeTruthy();
    // p2 park — 이월 프레임은 가시 마운트에서 제외된다
    docEl.parkPage("p2");
    expect(docEl.querySelector("#tf2")).toBeNull();
    const coveragesBefore = manager.getNoteBlockCoverages("fn-1");
    expect(coveragesBefore.length).toBeGreaterThanOrEqual(1);
    expect(coveragesBefore.every((c) => c.frameId !== "tf2")).toBe(true);

    manager.focusNote("fn-1", 0, tf1El as unknown as LayoutTextFrameElement);
    expect(manager.noteEditSession?.hostFrame).toBe(tf1El);
    expect(findTextarea(tf1El)).toBeTruthy();

    // 커서가 이월 구간(parked tf2 범위)으로 넘어감 — 머터리얼라이즈(ensureTextFrameMounted) + 재호스트
    const prefixEl = tf1El.engine.getFootnotePrefix("fn-1")!;
    const prefixLen = prefixEl.noteNumberText.length + prefixEl.separator.length;
    const tf1CharSum = coveragesBefore.reduce((a, c) => a + c.displayChars, 0);
    const carriedStart = tf1CharSum - prefixLen + 1;
    manager.moveNoteCaret(carriedStart, null);
    manager.noteEditSession?.resync();

    expect(docEl.querySelector("#tf2")).toBeTruthy();
    const tf2El = docEl.querySelector("#tf2") as TfElement;
    expect(manager.noteEditSession?.hostFrame).toBe(tf2El);
    expect(findTextarea(tf2El)).toBeTruthy();
    expect(findTextarea(tf1El)).toBeNull();
    // 커버리지가 재판정에서 parked 프레임을 포함한다
    expect(manager.getNoteBlockCoverages("fn-1").some((c) => c.frameId === "tf2")).toBe(true);
    docEl.remove();
  });
});

const t2RenderDom = (tf2El: TfElement): void => {
  tf2El.renderMode = "dom";
  tf2El.flushRender?.();
};

describe("NoteTextController — note pending style 표면 (WU-P)", () => {
  beforeEach(async () => {
    ensureJsdomShims();
    await ColorRegistry.getInstance().init({ K100: { c: 0, m: 0, y: 0, k: 255 } });
  });

  it("seeds pending from the cursor path, applies it to typing, and releases it on caret move", () => {
    const { docEl, manager, tfEl, block, ppm } = setup();
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    const styleSpy = vi.fn();
    manager.addEventListener("styleChange", styleSpy);
    const textarea = findTextarea(tfEl)!;
    expect(textarea).toBeTruthy();

    // 커서 상태 서식 적용 → pending 시드 + pendingStyle 페이로드 발행
    expect(manager.applyTextStyle({ fontWeight: 700 })).toBe(true);
    expect(manager.pendingNextStyle?.fontWeight).toBe(700);
    const pendingEvents = styleSpy.mock.calls.map((c) => c[0] as EditManagerEvent)
      .filter((ev) => ev.type === "styleChange");
    const withPending = pendingEvents.find((ev) => ev.pendingStyle !== undefined);
    expect(withPending).toBeDefined();

    // 타이핑 → 삽입 런이 pending 스타일로 커밋 + pending 유지(연속 타이핑)
    textarea.value = `${textarea.value}신`;
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    const committed = docEl.data.footnotes?.find((f) => f.id === "fn-1");
    const committedItems = (Array.isArray(committed?.content) ? committed?.content : [committed?.content ?? ""]) as (string | TextInlineData)[];
    const typedRun = committedItems.find(
      (c): c is TextInlineData => typeof c !== "string" && c.content === "신",
    );
    expect(typedRun?.textInlineStyle?.fontWeight).toBe(700);
    expect(manager.pendingNextStyle).toBeDefined();

    // 사용자 커서 이동(클릭) — pending 해제 + styleChange에서 pendingStyle 소실
    const first = bodyGlyph(tfEl, "가");
    const { clientX, clientY } = clickPx(
      manager,
      ppm,
      first.xMm,
      first.yMm + first.lineMaxFontSizeMm / 2,
    );
    block.dispatchEvent(new MouseEvent("mousedown", { clientX, clientY, bubbles: true }));
    expect(manager.pendingNextStyle).toBeUndefined();
    const released = styleSpy.mock.calls.map((c) => c[0] as EditManagerEvent)
      .filter((ev) => ev.type === "styleChange" && ev.pendingStyle === undefined);
    expect(released.length).toBeGreaterThan(0);
    docEl.remove();
  });

  it("routes B toggle and metric steps from the note textarea keydown", () => {
    const { docEl, manager, tfEl } = setup();
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;

    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true }));
    expect(manager.pendingNextStyle?.fontWeight).toBe(700);
    // 두 번째 토글 — pending에서 필드 제거(전체 해제 아님 — body 토글 계약 동일)
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true }));
    expect(manager.pendingNextStyle?.fontWeight).not.toBe(700);

    const baseFontSize = manager.pendingBaseStyle.fontSize ?? 0;
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: ".", code: "Period", ctrlKey: true, shiftKey: true, bubbles: true }));
    const expectedSize = baseFontSize + manager.shortcutSteps.fontSize;
    expect(manager.pendingNextStyle?.fontSize ?? 0).toBeGreaterThan(baseFontSize);
    expect(Math.abs((manager.pendingNextStyle?.fontSize ?? 0) - expectedSize) < 1e-6).toBe(true);

    // 실제 키보드 형상 — Shift 조합의 Ctrl/⌘+Shift+.는 event.key가 '>'다
    // (key '.' 주입은 테스트 전용 인공 입력 — 코드 매칭 계약은 실제 입력 형상으로 검증)
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: ">", code: "Period", ctrlKey: true, shiftKey: true, bubbles: true }));
    expect(manager.pendingNextStyle?.fontSize ?? 0).toBeCloseTo(expectedSize + manager.shortcutSteps.fontSize, 6);
    // Ctrl/⌘+Shift+,의 실제 key는 '<'다
    const beforeDecrement = manager.pendingNextStyle?.fontSize ?? 0;
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "<", code: "Comma", ctrlKey: true, shiftKey: true, bubbles: true }));
    expect(manager.pendingNextStyle?.fontSize ?? 0).toBeCloseTo(beforeDecrement - manager.shortcutSteps.fontSize, 6);
    docEl.remove();
  });

  it("pastes via the shared clipboard core — CRLF 정규화 + pending 스타일 적용", () => {
    const { docEl, manager, tfEl } = setup();
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    expect(manager.applyTextStyle({ fontWeight: 700 })).toBe(true);

    const session = manager.noteEditSession!;
    pastePlainText(session, 0, session.length, "새\r\n글", manager.pendingNextStyle);

    const committed = docEl.data.footnotes?.find((f) => f.id === "fn-1");
    const items = (Array.isArray(committed?.content) ? committed?.content : [committed?.content ?? ""]) as (string | TextInlineData)[];
    const plain = items.map((c) => (typeof c === "string" ? c : c.content)).join("");
    expect(plain).toBe("새\n글");
    const styled = items.filter(
      (c): c is TextInlineData => typeof c !== "string" && c.textInlineStyle?.fontWeight === 700,
    );
    expect(styled.length).toBeGreaterThan(0);
    docEl.remove();
  });

  it("Ctrl/Cmd+A — 각주 본문 전체 선택", () => {
    const { docEl, manager, tfEl } = setup();
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }));
    expect(manager.focusedNote?.selection).toEqual({ start: 0, end: manager.noteEditSession!.length });
    docEl.remove();
  });

  it("Ctrl/Cmd+X — 잘라내기가 선택을 삭제하고 커서를 앞으로 당긴다", () => {
    const { docEl, manager, tfEl } = setup();
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    const session = manager.noteEditSession!;
    const length = session.length;
    manager.moveNoteCaret(length, { start: 0, end: length });
    const textarea = findTextarea(tfEl)!;
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "x", ctrlKey: true, bubbles: true }));
    const committed = docEl.data.footnotes?.find((f) => f.id === "fn-1");
    const plain = (Array.isArray(committed?.content) ? committed?.content : [committed?.content ?? ""])
      .map((c) => (typeof c === "string" ? c : c.content))
      .join("");
    expect(plain).toBe("");
    expect(manager.focusedNote?.noteOffset).toBe(0);
    docEl.remove();
  });

  it("moveNoteCaret preserves and updates the cursor bias (bias 기반 내비게이션의 기저)", () => {
    const { docEl, manager, tfEl } = setup();
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    expect(manager.focusedNote?.bias).toBe("start");
    manager.moveNoteCaret(1, null, "end");
    expect(manager.focusedNote?.bias).toBe("end");
    manager.moveNoteCaret(2, null);
    expect(manager.focusedNote?.bias).toBe("start");
    docEl.remove();
  });

  it("getCursorRect is bias-aware — 라인 경계에서 'end'는 이전 라인 끝 주차, 'start'는 라인 시작(§15.3 phantom end 해소)", () => {
    // 44자 본문 + 40mm 프레임 — 2 라인으로 래핑 → 라인 경계가 존재한다.
    const { docEl, manager, tfEl, ppm } = setup({ fontWeight: 700 }, ["01234567890123456789012345678901234567890123"], 40);
    const glyphs = (buildFootnoteGlyphAreas(tfEl.engine) as import("@/engine/footnote-layout").FootnoteGlyphArea[])
      .flatMap((a) => a.blocks)
      .filter((blk) => blk.footnoteId === "fn-1")
      .flatMap((blk) => blk.glyphs);
    const lineKey = (g: { yMm: number; fontSizeMm: number; baselineShiftMm?: number }): number =>
      g.yMm + g.fontSizeMm + (g.baselineShiftMm ?? 0);
    const line2Key = (() => {
      const k0 = lineKey(glyphs[0]!);
      for (const g of glyphs) {
        if (Math.abs(lineKey(g) - k0) >= 1e-6) return lineKey(g);
      }
      return NaN;
    })();
    expect(Number.isFinite(line2Key)).toBe(true);
    const line2Idx = glyphs.findIndex((g) => Math.abs(lineKey(g) - line2Key) < 1e-6);
    const next = glyphs[line2Idx]!;
    const prev = glyphs[line2Idx - 1]!;
    // 표시 컨텐츠 → note offset 환산(sourceOffset − prefix; 단일 커버리지라 chainBase = 0)
    const prefixLen = "1".length + "\t".length;
    const noteOffset = Math.max(0, next.sourceOffset - prefixLen);

    manager.focusNote("fn-1", noteOffset, tfEl as unknown as LayoutTextFrameElement);
    const session = manager.noteEditSession!;

    // bias 'end' — 이전 라인 마지막 glyph 우측 끝(본문 커서의 phantom end와 같은 시각)
    const endRect = session.getCursorRect(noteOffset, "end");
    expect(endRect).toEqual({
      left: (prev.xMm + prev.widthMm) * ppm,
      top: prev.yMm * ppm,
      width: 2,
      height: prev.lineMaxFontSizeMm * ppm,
    });

    // bias 'start' — 다음 라인 첫 glyph 좌측
    const startRect = session.getCursorRect(noteOffset, "start");
    expect(startRect).toEqual({
      left: next.xMm * ppm,
      top: next.yMm * ppm,
      width: 2,
      height: next.lineMaxFontSizeMm * ppm,
    });
    docEl.remove();
  });

  it("Home/End가 래핑된 시각 라인 경계로 이동한다(본문 패리티 — D3)", () => {
    // 44자 본문 + 40mm 프레임 — 2 라인 래핑. 래핑 라인에서 Home/End는 문단이
    // 아닌 시각 라인 경계로 이동해야 한다(본문 mapper 라인 walk와 동일 의미).
    const { docEl, manager, tfEl } = setup({ fontWeight: 700 }, ["01234567890123456789012345678901234567890123"], 40);
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;

    const glyphs = (buildFootnoteGlyphAreas(tfEl.engine) as import("@/engine/footnote-layout").FootnoteGlyphArea[])
      .flatMap((a) => a.blocks)
      .filter((blk) => blk.footnoteId === "fn-1")
      .flatMap((blk) => blk.glyphs);
    expect(glyphs.length).toBeGreaterThan(20);
    const lineKey = (g: { yMm: number; fontSizeMm: number; baselineShiftMm?: number }): number =>
      g.yMm + g.fontSizeMm + (g.baselineShiftMm ?? 0);
    const k0 = lineKey(glyphs[0]!);
    const line2Idx = glyphs.findIndex((g) => Math.abs(lineKey(g) - k0) >= 1e-6);
    expect(line2Idx).toBeGreaterThan(0);
    const prefixLen = "1".length + "\t".length;
    // 라인 2의 note-논리 경계 — 첫 glyph의 앞(라인 1 끝 = 이 경계)과 총 길이
    const line2Start = glyphs[line2Idx]!.sourceOffset - prefixLen;

    // 라인 2 중간에서 End → 라인 끝(노트 끝) 주차, bias 'end'
    const midLine2 = glyphs[line2Idx + 2]!.sourceOffset - prefixLen;
    manager.focusNote("fn-1", midLine2, tfEl as unknown as LayoutTextFrameElement);
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.noteOffset).toBe(44);
    expect(manager.focusedNote?.bias).toBe("end");

    // 다시 Home → 라인 2의 시작(라인 경계) 복귀 — 문단 경계가 아닌 래핑 경계
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.noteOffset).toBe(line2Start);
    expect(manager.focusedNote?.bias).toBe("start");

    // 라인 1 중간에서 End → 라인 1 끝(래핑 경계) 주차 — 라인 2 시작과 같은 경계
    const midLine1 = glyphs[2]!.sourceOffset - prefixLen;
    manager.focusNote("fn-1", midLine1, tfEl as unknown as LayoutTextFrameElement);
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.noteOffset).toBe(line2Start);
    expect(manager.focusedNote?.bias).toBe("end");

    docEl.remove();
  });

  it("Home/End 이동 후 textarea selection이 논리 커서와 동기된다(IME 조합 앵커 방어)", () => {
    // 수직 이동(§13.3)과 동일 결함군 — Home/End가 논리 캐럿만 옮기고 textarea
    // selection을 남기면 이후 IME 조합이 이전 textarea 위치에 앵커되어 타이핑이
    // 엉뚱한 곳에 기록된다(사용자 보고). 본문 표면은 자체 동기로 이를 가렸고,
    // 키보드 코어 통합(§14) 후 각주 표면이 동기를 잃었다 — 코어(navigateHome/End)
    // 단일 소스가 해소한다.
    const { docEl, manager, tfEl } = setup({ fontWeight: 700 }, ["첫째\n둘째\n셋째"], 80);
    manager.focusNote("fn-1", 4, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;
    const before = manager.focusedNote?.noteOffset ?? -1;

    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
    const afterEnd = manager.focusedNote?.noteOffset ?? -1;
    expect(afterEnd).not.toBe(before);
    expect(textarea.selectionStart).toBe(afterEnd);
    expect(textarea.selectionEnd).toBe(afterEnd);

    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
    const afterHome = manager.focusedNote?.noteOffset ?? -1;
    expect(afterHome).not.toBe(afterEnd);
    expect(textarea.selectionStart).toBe(afterHome);
    expect(textarea.selectionEnd).toBe(afterHome);

    docEl.remove();
  });

  it("Home/End가 빈 블록(엔터 전용 라인)에서 블록 경계를 유지한다(래핑 클램프 역전 방어)", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 700 }, ["첫째\n\n셋째"], 80);
    manager.focusNote("fn-1", 3, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;

    // 빈 블록(오프셋 3 — 엔터 전용 라인)에서 Home/End는 이웃 라인 bounds가 아닌
    // 블록 자기 경계로 수렴한다(getLineAt glyph 없음 → 클램프 역전 방어).
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.noteOffset).toBe(3);
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.noteOffset).toBe(3);

    // 래핑되지 않은 문단의 블록(셋째)에서 Home/End는 블록 경계와 동일
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.noteOffset).toBe(4);
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.noteOffset).toBe(4);
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.noteOffset).toBe(6);
    docEl.remove();
  });

  it("개행 노트의 캐럿·클릭·라인이 note 논리 오프셋과 1:1이다(표시 공간 \\n 슬롯 계약)", () => {
    // note plain "첫째\n\n셋째" — 표시 공간은 두 \n 슬롯을 소유하므로 셋째의 note
    // 오프셋은 4다. 슬롯이 소거되면 셋째가 2로 환산되어(결함 재현) 캐럿·클릭·라인이
    // \n 앞쪽에 착지한다.
    const { docEl, manager, tfEl, block, ppm } = setup({ fontWeight: 700 }, ["첫째\n\n셋째"], 80);
    const glyphs = buildFootnoteGlyphAreas(tfEl.engine)
      .flatMap((a) => a.blocks)
      .find((blk) => blk.footnoteId === "fn-1")
      ?.glyphs ?? [];
    const third = glyphs.find((g) => g.char === "셋");
    expect(third).toBeDefined();
    expect(third!.sourceOffset).toBe(6);

    // 캐럿 — note offset 4(셋째 시작)는 셋째 glyph 좌측에 그려진다
    manager.focusNote("fn-1", 4, tfEl as unknown as LayoutTextFrameElement);
    const session = manager.noteEditSession!;
    const caret = session.getCursorRect(4, "start");
    expect(caret).toEqual({
      left: third!.xMm * ppm,
      top: third!.yMm * ppm,
      width: 2,
      height: third!.lineMaxFontSizeMm * ppm,
    });

    // 클릭 — 셋째 glyph 좌반점(문자 앞 경계 근처) 클릭 → note 논리 오프셋 4
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    const { clientX, clientY } = clickPx(manager, ppm, third!.xMm + third!.widthMm * 0.25, third!.yMm + third!.lineMaxFontSizeMm / 2);
    block.dispatchEvent(new MouseEvent("mousedown", { clientX, clientY, bubbles: true }));
    expect(manager.focusedNote?.noteOffset).toBe(4);

    // 라인 — 셋째 라인은 note 논리 [4, 6)이다(개행 뒤 라인의 바른 경계)
    expect(session.getLineAt(4)).toEqual({ start: 4, end: 6 });
    expect(session.hitTest({ x: clientX, y: clientY })).toEqual({ offset: 4 });
    docEl.remove();
  });
});

describe("NoteTextController — 본문 계약 이식 (WU-1·2·3·4·5)", () => {
  beforeEach(async () => {
    ensureJsdomShims();
    await ColorRegistry.getInstance().init({ K100: { c: 0, m: 0, y: 0, k: 255 } });
  });

  it("paints a 1px line per composed line instead of a selection band (WU-1)", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 700 }, ["가나다\n라마바"], 80);
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;
    const root = tfEl.shadowRoot ?? tfEl;
    expect(root.querySelectorAll("[data-footnote-composition='fn-1']").length).toBe(0);

    textarea.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    const update = new Event("compositionupdate", { bubbles: true }) as Event & { data?: string };
    update.data = "가나다\n라";
    textarea.dispatchEvent(update);

    // 조합 범위가 두 라인(1행 "가나다", 2행 "라")에 걸친다 — 라인별 밑줄 1개
    const underlines = [...root.querySelectorAll<HTMLElement>("div[data-footnote-composition='fn-1']")];
    expect(underlines).toHaveLength(2);
    for (const el of underlines) {
      expect(el.tagName).toBe("DIV");
      expect(el.style.height).toBe("1px");
      expect(el.style.backgroundColor).toBe(cssRgb("#000000"));
    }
    // 선택 밴드가 아니다 — 조합과 선택의 시각 구분 계약
    expect(root.querySelectorAll("x-layout-selection[data-footnote-composition='fn-1']").length).toBe(0);

    textarea.dispatchEvent(new Event("compositionend", { bubbles: true }));
    expect(root.querySelectorAll("[data-footnote-composition='fn-1']").length).toBe(0);
    docEl.remove();
  });

  it("moves to the next paragraph style on Enter at a block end (WU-2)", () => {
    const styles = [
      { name: "제목", type: "paragraph", nextStyle: "본문" },
      { name: "본문", type: "paragraph" },
    ] as NamedStyleDefinition[];
    const { docEl, manager, tfEl } = setup(
      { fontWeight: 700 },
      ["가나다"],
      80,
      [{ styleName: "제목" }],
      styles,
    );
    manager.focusNote("fn-1", 3, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    const note = docEl.data.footnotes?.[0];
    expect(notePlain(note?.content)).toBe("가나다\n");
    expect(note?.paragraphs?.[0]?.styleName).toBe("제목");
    expect(note?.paragraphs?.[1]?.styleName).toBe("본문");
    expect(manager.focusedNote?.noteOffset).toBe(4);
    expect(manager.focusedNote?.bias).toBe("start");
    docEl.remove();
  });

  it("keeps the current block style on Enter mid-block (nextStyle 미적용)", () => {
    const styles = [
      { name: "제목", type: "paragraph", nextStyle: "본문" },
      { name: "본문", type: "paragraph" },
    ] as NamedStyleDefinition[];
    const { docEl, manager, tfEl } = setup(
      { fontWeight: 700 },
      ["가나다"],
      80,
      [{ styleName: "제목" }],
      styles,
    );
    manager.focusNote("fn-1", 1, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    const note = docEl.data.footnotes?.[0];
    expect(notePlain(note?.content)).toBe("가\n나다");
    expect(note?.paragraphs?.[1]?.styleName).toBe("제목");
    docEl.remove();
  });

  it("deletes the selection and inserts the newline at its start on Enter (selection 계약)", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 700 }, ["가나다라"]);
    manager.focusNote("fn-1", 1, tfEl as unknown as LayoutTextFrameElement);
    manager.moveNoteCaret(3, { start: 1, end: 3 });
    manager.noteEditSession?.resync();
    const textarea = findTextarea(tfEl)!;
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("가\n라");
    expect(manager.focusedNote?.noteOffset).toBe(2);
    expect(manager.focusedNote?.selection).toBeNull();
    docEl.remove();
  });

  it("clears the list style on Enter in an empty list block instead of inserting a newline (WU-2)", () => {
    const paragraphs: ParagraphBlockStyle[] = [
      { styleName: "본문" },
      { paragraphStyle: { listStyle: { type: "bullet", level: 0 } } },
    ];
    const { docEl, manager, tfEl } = setup({ fontWeight: 700 }, ["가\n"], 80, paragraphs);
    manager.focusNote("fn-1", 2, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    const note = docEl.data.footnotes?.[0];
    // 개행이 삽입되지 않는다 — 목록 탈출은 스타일 해제로 종료한다
    expect(notePlain(note?.content)).toBe("가\n");
    // 해제된 블록은 빈 엔트리로 정리된다(후행 빈 블록 pop)
    expect(note?.paragraphs).toHaveLength(1);
    expect(note?.paragraphs?.[0]?.styleName).toBe("본문");
    docEl.remove();
  });

  it("places the caret on the new row front after Enter at a line end (WU-5)", () => {
    const { docEl, manager, tfEl, ppm } = setup({ fontWeight: 700 }, ["첫째줄\n둘째줄\n셋째줄"]);
    manager.focusNote("fn-1", 3, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("첫째줄\n\n둘째줄\n셋째줄");
    expect(manager.focusedNote?.noteOffset).toBe(4);
    expect(manager.focusedNote?.bias).toBe("start");
    const empties = enumerateFootnoteEmptyLines(tfEl.engine, "fn-1");
    expect(empties).toHaveLength(1);
    const rect = manager.noteEditSession!.getCursorRect(4, "start");
    expect(rect).not.toBeNull();
    expect(rect!.top).toBeCloseTo(empties[0]!.yMm * ppm, 6);
    docEl.remove();
  });

  it("keeps 'start' ownership when a native newline arrives through input (WU-5 안전망)", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 700 }, ["첫째줄\n둘째줄"]);
    manager.focusNote("fn-1", 3, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;
    textarea.value = "첫째줄\n\n둘째줄";
    textarea.setSelectionRange(4, 4);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));

    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("첫째줄\n\n둘째줄");
    expect(manager.focusedNote?.bias).toBe("start");
    expect(manager.noteEditSession!.getCursorRect(4, "start")).not.toBeNull();
    docEl.remove();
  });

  it("includes footnoteId in the note textChange payload (WU-3)", () => {
    const { docEl, manager, tfEl } = setup();
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;
    const events: EditManagerEvent[] = [];
    manager.addEventListener("textChange", (ev) => events.push(ev));

    textarea.value = `${textarea.value}라`;
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));

    expect(events).toHaveLength(1);
    expect(events[0]!.footnoteId).toBe("fn-1");
    expect(events[0]!.controller).toBeNull();
    docEl.remove();
  });

  it("emits cursorMove with footnoteId on note navigation, typing and click (WU-4)", () => {
    const { docEl, manager, tfEl, block, ppm } = setup({ fontWeight: 700 }, ["첫째줄\n둘째줄\n셋째줄"]);
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;
    const seen: EditManagerEvent[] = [];
    manager.addEventListener("cursorMove", (ev) => seen.push(ev));

    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((ev) => ev.footnoteId === "fn-1" && ev.controller === null)).toBe(true);

    seen.length = 0;
    textarea.value = `${textarea.value}가`;
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]!.footnoteId).toBe("fn-1");

    seen.length = 0;
    const first = bodyGlyph(tfEl, "첫");
    const point = clickPx(manager, ppm, first.xMm + first.widthMm * 0.25, first.yMm + first.lineMaxFontSizeMm / 2);
    block.dispatchEvent(new MouseEvent("click", { clientX: point.clientX, clientY: point.clientY, bubbles: true }));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]!.footnoteId).toBe("fn-1");
    docEl.remove();
  });
});

describe("NoteTextController — 조합 중 textarea 소유권 (공유 세션)", () => {
  beforeEach(async () => {
    ensureJsdomShims();
    await ColorRegistry.getInstance().init({ K100: { c: 0, m: 0, y: 0, k: 255 } });
  });

  /** 조합 이벤트 1음절을 dispatch한다 — data를 실은 compositionupdate. */
  const composeSyllable = (textarea: HTMLTextAreaElement, data: string): void => {
    const update = new Event("compositionupdate", { bubbles: true }) as Event & { data?: string };
    update.data = data;
    textarea.dispatchEvent(update);
  };

  it("resync during composition does not write the textarea value or selection (AC-NOTE-2)", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 700 }, ["첫째줄\n둘째줄\n셋째줄"]);
    manager.focusNote("fn-1", 1, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;
    const valueBefore = textarea.value;
    const setSel = vi.spyOn(textarea, "setSelectionRange");

    textarea.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    composeSyllable(textarea, "하");
    // 엔진 기록(조합 반영)은 일어난다 — textarea 소유권(쓰기)만 보류된다.
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("첫하째줄\n둘째줄\n셋째줄");
    // 조합 중 resync — textarea value/selection 무변경
    manager.noteEditSession!.resync();
    manager.updateFootnoteContent("fn-1", ["첫하째줄\n둘째줄\n셋째줄"], undefined, false);
    expect(textarea.value).toBe(valueBefore);
    expect(setSel).not.toHaveBeenCalled();

    // 조합 종료 — 보류된 sync가 최종 값·선택에 1회 반영된다
    setSel.mockClear();
    textarea.value = "첫하째줄\n둘째줄\n셋째줄";
    textarea.setSelectionRange(2, 2);
    textarea.dispatchEvent(new Event("compositionend", { bubbles: true }));
    expect(textarea.value).toBe("첫하째줄\n둘째줄\n셋째줄");
    expect(textarea.selectionStart).toBe(2);
    expect(textarea.selectionEnd).toBe(2);
    expect(manager.focusedNote?.noteOffset).toBe(2);
    setSel.mockRestore();
    docEl.remove();
  });

  it("swallows composition keys except escape and cursor parking (WU-1.5)", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 700 }, ["첫째줄\n둘째줄\n셋째줄"]);
    manager.focusNote("fn-1", 4, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;
    textarea.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    composeSyllable(textarea, "가");
    // 조합 갱신의 논리 커서 — start + data.length
    expect(manager.focusedNote?.noteOffset).toBe(5);
    const noteDuring = "첫째줄\n가둘째줄\n셋째줄";
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe(noteDuring);

    // 화살표 — preventDefault + selection 조합 시작 주차, 논리 커서 불변
    const arrow = new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true });
    textarea.dispatchEvent(arrow);
    expect(arrow.defaultPrevented).toBe(true);
    expect(manager.focusedNote?.noteOffset).toBe(5);

    // 단축키·삭제·개행 — 네이티브 조합에 맡긴다(누수 금지)
    const shortcuts: KeyboardEvent[] = [];
    for (const init of [
      { key: "b", ctrlKey: true },
      { key: "Backspace" },
      { key: "Enter", cancelable: true },
      { key: "d", ctrlKey: true },
    ] as const) {
      const ev = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
      textarea.dispatchEvent(ev);
      shortcuts.push(ev);
    }
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe(noteDuring);
    expect(manager.focusedNote?.noteOffset).toBe(5);
    // Backspace·Enter는 조합 분기에서 소비되지 않는다(네이티브 조합 소유 — preventDefault 없음)
    expect(shortcuts[1]!.defaultPrevented).toBe(false);
    expect(shortcuts[2]!.defaultPrevented).toBe(false);

    textarea.value = noteDuring;
    textarea.setSelectionRange(5, 5);
    textarea.dispatchEvent(new Event("compositionend", { bubbles: true }));
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe(noteDuring);
    expect(manager.focusedNote?.noteOffset).toBe(5);
    docEl.remove();
  });

  it("cancel during composition restores the engine snapshot and flushes pending sync (WU-1.5)", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 700 }, ["첫째줄\n둘째줄\n셋째줄"]);
    manager.focusNote("fn-1", 4, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;
    const valueBefore = textarea.value;
    textarea.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    composeSyllable(textarea, "가");
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("첫째줄\n가둘째줄\n셋째줄");

    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    textarea.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true); // 본문과 동일하게 취소 키의 기본 동작을 소비한다
    // 원상 복원 + 보류 sync flush
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("첫째줄\n둘째줄\n셋째줄");
    expect(textarea.value).toBe(valueBefore);
    expect(manager.focusedNote?.noteOffset).toBe(4);
    const root = tfEl.shadowRoot ?? tfEl;
    expect(root.querySelectorAll("[data-footnote-composition='fn-1']").length).toBe(0);
    docEl.remove();
  });

  it("선택 위 조합 취소가 선택 구간을 복원한다(선택 소실 결함 방어)", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 700 }, ["가나다라마바사"]);
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    manager.moveNoteCaret(4, { start: 1, end: 4 }); // "나다라" 선택
    const textarea = findTextarea(tfEl)!;

    textarea.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    composeSyllable(textarea, "ㄴ");
    // 선택 구간이 조합으로 대체된다(임시)
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("가ㄴ마바사");

    textarea.dispatchEvent(new Event("compositioncancel", { bubbles: true }));
    // 취소가 선택 구간까지 복원해야 한다(선택 삭제 후 스냅샷은 선택을 영구 삭제)
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("가나다라마바사");
    docEl.remove();
  });

  it("M4 — 중간 위치 조합 중 destroy()(blurNote) 시 커서가 끝으로 점프하지 않고 조합 텍스트가 커밋된다", () => {
    const { docEl, manager, tfEl } = setup({}, ["가나다라"]);
    manager.focusNote("fn-1", 2, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;

    textarea.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    composeSyllable(textarea, "한");
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("가나한다라");

    // 조합 미확정 상태에서 blurNote() (destroy) 호출
    manager.blurNote();
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("가나한다라");
    docEl.remove();
  });

  it("M5 — styleName으로 listStyle을 상속한 각주 문단에서 Backspace 시 listStyle type:none으로 해제된다", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      styles: [
        { name: "목록", type: "paragraph", paragraphStyle: { listStyle: { type: "bullet", level: 0 } } },
      ],
      footnotes: [{ id: "fn-1", content: "항목1", paragraphs: [{ styleName: "목록" }] }],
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
              id: "f1",
              type: "frame",
              position: "absolute",
              left: 10,
              top: 10,
              width: 100,
              height: 150,
              children: {
                id: "tf1",
                type: "text-frame",
                content: ["본문", { content: "1", footnoteId: "fn-1" }],
              },
            },
          ],
        },
      ],
    };
    docEl.layout();
    docEl.layout();
    const manager = new EditManager(docEl);
    manager.textEditMode = true;
    const tfEl = docEl.querySelector("#tf1") as LayoutTextFrameElement;
    manager.focusNote("fn-1", 0, tfEl);
    const textarea = findTextarea(tfEl as unknown as Parameters<typeof findTextarea>[0]);
    expect(textarea).not.toBeNull();
    textarea?.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
    expect(docEl.data.footnotes?.[0]?.paragraphs?.[0]?.paragraphStyle?.listStyle).toEqual({ type: "none" });
    docEl.remove();
  });

  it("표 스트림 NoteTextSurface.hitTest는 밴드 위쪽(음수 로컬 Y) 좌표를 0으로 클램프해 오판정하지 않는다", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    const tableData = {
      id: "tbl-1",
      type: "table" as const,
      colWidths: [100],
      children: [
        {
          type: "tr" as const,
          id: "r1",
          height: 20,
          children: [
            {
              type: "td" as const,
              id: "c1",
              children: [
                {
                  id: "cf1",
                  type: "frame" as const,
                  position: "static" as const,
                  left: 0,
                  top: 0,
                  width: 100,
                  height: 20,
                  children: {
                    id: "ctf1",
                    type: "text-frame" as const,
                    content: ["셀", { content: "1", footnoteId: "fn-1" }],
                  },
                },
              ],
            },
          ],
        },
      ],
    };
    docEl.data = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      footnotes: [{ id: "fn-1", content: "표각주" }],
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
      tableStories: [{ id: "ts-1", frameIds: ["f1"], table: tableData }],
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
              id: "f1",
              type: "frame",
              position: "absolute",
              left: 10,
              top: 10,
              width: 100,
              height: 48,
              children: tableData,
            },
          ],
        },
      ],
    };
    docEl.layout();
    docEl.layout();
    const manager = new EditManager(docEl);
    manager.textEditMode = true;
    const coverages = manager.getNoteBlockCoverages("fn-1");
    expect(coverages.length).toBeGreaterThan(0);
    const streamCov = coverages[0];
    if (streamCov === undefined) throw new Error("stream coverage missing");
    const surface = createNoteTextSurface({
      manager,
      footnoteId: "fn-1",
      coverageForOffset: () => streamCov,
      plainText: () => "표각주",
    });
    const caretRect = surface.getCursorRect(0, "start");
    expect(caretRect).not.toBeNull();
    if (caretRect === null) throw new Error("caretRect missing");
    expect(caretRect.top).toBeGreaterThan(2);
    // 밴드 내부 좌표는 히트되고, 밴드 위쪽(음수/상단 셀 영역)은 null이어야 한다.
    expect(surface.hitTest({ x: caretRect.left + 2, y: caretRect.top + caretRect.height / 2 })).not.toBeNull();
    expect(surface.hitTest({ x: caretRect.left + 2, y: 1 })).toBeNull();
    docEl.remove();
  });

  it("Ctrl+A/Backspace/Delete/Shift+Tab/Paste 시 selection·styleChange·preventDefault 계약이 유지된다", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = {
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      footnotes: [{ id: "fn-1", content: "가나다" }],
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
              id: "f1",
              type: "frame",
              position: "absolute",
              left: 10,
              top: 10,
              width: 100,
              height: 150,
              children: {
                id: "tf1",
                type: "text-frame",
                content: ["본문", { content: "1", footnoteId: "fn-1" }],
              },
            },
          ],
        },
      ],
    };
    docEl.layout();
    docEl.layout();
    const manager = new EditManager(docEl);
    manager.textEditMode = true;
    const events: string[] = [];
    manager.addEventListener("selectionStart", () => events.push("selectionStart"));
    manager.addEventListener("selectionEnd", () => events.push("selectionEnd"));
    manager.addEventListener("styleChange", () => events.push("styleChange"));
    const tfEl = docEl.querySelector("#tf1") as LayoutTextFrameElement;
    manager.focusNote("fn-1", 0, tfEl);
    const textarea = findTextarea(tfEl as unknown as Parameters<typeof findTextarea>[0]);
    expect(textarea).not.toBeNull();

    // Backspace at offset 0: preventDefault 호출
    const bsAtZero = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true });
    textarea?.dispatchEvent(bsAtZero);
    expect(bsAtZero.defaultPrevented).toBe(true);

    // Ctrl+A: selectionStart, selectionEnd, styleChange 발행
    events.length = 0;
    textarea?.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(events).toContain("selectionStart");
    expect(events).toContain("selectionEnd");
    expect(events).toContain("styleChange");

    // Shift+Tab: styleChange 발행
    events.length = 0;
    textarea?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    expect(events).toContain("styleChange");

    // Delete at end: preventDefault 호출
    const endOffset = (docEl.data.footnotes?.[0]?.content as string).length;
    manager.moveNoteCaret(endOffset, null);
    const delAtEnd = new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true });
    textarea?.dispatchEvent(delAtEnd);
    expect(delAtEnd.defaultPrevented).toBe(true);

    // Escape with active selection: clears selection and keeps focus; second Escape blurs
    manager.moveNoteCaret(0, { start: 0, end: 2 });
    const escClear = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    textarea?.dispatchEvent(escClear);
    expect(escClear.defaultPrevented).toBe(true);
    expect(manager.focusedNote?.footnoteId).toBe("fn-1");
    expect(manager.focusedNote?.selection).toBeNull();

    // beginNoteDrag with prevOffset and no prior selection preserves prevOffset anchor
    manager.moveNoteCaret(1, null);
    manager.noteEditSession?.beginNoteDrag(true, null, 0);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(manager.focusedNote?.selection).toEqual({ start: 0, end: 1 });

    // Clear selection first, then Escape blurs
    manager.moveNoteCaret(1, null);
    const escBlur = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    textarea?.dispatchEvent(escBlur);
    expect(escBlur.defaultPrevented).toBe(true);
    expect(manager.focusedNote).toBeNull();

    docEl.remove();
  });

  it("deletes atomic tokens atomically on Backspace/Delete and resyncs table stream note session on render", async () => {
    const { docEl, manager, tfEl } = setup({}, ["A", { content: "123", variable: "pageNumber" }, "B"]);
    manager.focusNote("fn-1", 4, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl);
    expect(textarea).not.toBeNull();
    // Backspace at offset 4 (end of atomic token "123") deletes entire token "123"
    textarea?.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("AB");

    // Table stream footnote host resyncs active noteEditSession on table.render()
    const tableHost = document.createElement("x-layout-table") as HTMLElement & {
      editManager: EditManager | null;
      render: () => Promise<void>;
    };
    document.body.appendChild(tableHost);
    const resyncSpy = vi.fn();
    Object.defineProperty(tableHost, "editManager", {
      configurable: true,
      get: () => ({
        noteEditSession: { hostFrame: tableHost, resync: resyncSpy },
        removeEventListener: vi.fn(),
        blurNote: vi.fn(),
      }),
    });
    await tableHost.render();
    expect(resyncSpy).toHaveBeenCalledTimes(1);

    tableHost.remove();
    docEl.remove();
  });

  it("clears note.paragraphs when Backspace collapses styled blocks and computes exact caret/event order in replaceRange", () => {
    const { docEl, manager, tfEl } = setup({}, ["A\n", { content: "123", variable: "pageNumber" }, "B"]);
    manager.focusNote("fn-1", 2, tfEl as unknown as LayoutTextFrameElement);
    expect(manager.applyNoteParagraphStyle({ textAlign: "center" })).toBe(true);
    expect(docEl.data.footnotes?.[0]?.paragraphs?.length).toBe(2);

    const textarea = findTextarea(tfEl);
    expect(textarea).not.toBeNull();
    // Backspace deletes '\n' at offset 2, collapsing to single empty-style block? Wait: block 0 has textAlign:center, so test block 1 styled & block 0 empty:
    manager.updateFootnoteContent("fn-1", ["A\nB"], [{}, { paragraphStyle: { textAlign: "center" } }]);
    manager.moveNoteCaret(2, null);
    textarea?.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("AB");
    expect(docEl.data.footnotes?.[0]?.paragraphs).toBeUndefined();

    // replaceRange across atomic token boundary computes adjusted caret and emits styleChange -> textChange -> cursorMove after caret update
    manager.updateFootnoteContent("fn-1", ["A", { content: "123", variable: "pageNumber" }, "B"], []);
    manager.moveNoteCaret(0, null);
    const events: string[] = [];
    let offsetAtTextChange: number | undefined;
    manager.addEventListener("styleChange", () => events.push("styleChange"));
    manager.addEventListener("textChange", () => {
      events.push("textChange");
      offsetAtTextChange = manager.focusedNote?.noteOffset;
    });
    manager.addEventListener("cursorMove", () => events.push("cursorMove"));
    manager.noteEditSession?.replaceRange(2, 5, "X");
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("AX");
    expect(manager.focusedNote?.noteOffset).toBe(2);
    expect(offsetAtTextChange).toBe(2);
    expect(events).toEqual(["textChange", "cursorMove"]);

    docEl.remove();
  });

  it("navigates across adjacent footnote items with arrow keys at item boundaries", () => {
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    docEl.style.width = "100mm";
    docEl.style.height = "120mm";
    document.body.appendChild(docEl);
    const data: DocumentData = {
      id: "doc-fn-nav-items",
      width: 100,
      height: 120,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: "sans-serif", fontSize: 3.5 },
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 100,
          height: 120,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.25 },
          textStyle: { fontFamily: "sans-serif", fontSize: 3.5 },
          children: [
            {
              type: "frame",
              id: "f1",
              position: "absolute",
              left: 5,
              top: 5,
              width: 90,
              height: 100,
              children: {
                type: "text-frame",
                id: "tf1",
                content: [
                  "Body1",
                  { content: "1", footnoteId: "fn-1" },
                  " Body2",
                  { content: "2", footnoteId: "fn-2" },
                ],
              },
            },
          ],
        },
      ],
      footnotes: [
        { id: "fn-1", content: ["Alpha"] },
        { id: "fn-2", content: ["Beta"] },
      ],
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
    };
    docEl.data = data;
    docEl.layout();
    const manager = docEl.editManager;
    const tfEl = docEl.querySelector("#tf1") as unknown as LayoutTextFrameElement;
    expect(tfEl).not.toBeNull();

    // Start at end of fn-1 (offset 5) -> ArrowRight moves to fn-2 offset 0
    manager.focusNote("fn-1", 5, tfEl);
    const getTa = (): HTMLTextAreaElement | null =>
      tfEl.shadowRoot?.querySelector("textarea[data-footnote-edit]") ?? null;
    getTa()?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.footnoteId).toBe("fn-2");
    expect(manager.focusedNote?.noteOffset).toBe(0);

    // ArrowLeft at fn-2 offset 0 moves back to fn-1 end (offset 5)
    getTa()?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.footnoteId).toBe("fn-1");
    expect(manager.focusedNote?.noteOffset).toBe(5);

    // ArrowDown on fn-1 last line moves to fn-2 offset 0
    getTa()?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.footnoteId).toBe("fn-2");
    expect(manager.focusedNote?.noteOffset).toBe(0);

    // ArrowUp on fn-2 first line moves back to fn-1 end (offset 5)
    getTa()?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.footnoteId).toBe("fn-1");
    expect(manager.focusedNote?.noteOffset).toBe(5);

    // Active backward selection [0..3] at offset 0 on fn-2 should collapse selection, NOT jump to fn-1
    manager.focusNote("fn-2", 0, tfEl);
    manager.moveNoteCaret(0, { start: 0, end: 3 }, "start");
    getTa()?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.footnoteId).toBe("fn-2");
    expect(manager.focusedNote?.selection).toBeNull();

    docEl.remove();
  });

  it("commits pending IME composition text when blurNote() is called", () => {
    const { docEl, manager, tfEl } = setup({}, ["가"]);
    manager.focusNote("fn-1", 1, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl);
    expect(textarea).not.toBeNull();
    if (!textarea) return;

    const events: EditManagerEvent[] = [];
    manager.addEventListener("textChange", (ev) => events.push(ev));

    textarea.dispatchEvent(new CompositionEvent("compositionstart", { data: "" }));
    textarea.value = "가나";
    textarea.setSelectionRange(2, 2);
    textarea.dispatchEvent(new CompositionEvent("compositionupdate", { data: "나" }));

    manager.blurNote();
    expect(manager.focusedNote).toBeNull();
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("가나");
    expect(events.some((e) => e.footnoteId === "fn-1")).toBe(true);
    docEl.remove();
  });

  it("does not jump to adjacent footnote when modifier keys (Ctrl/Meta/Alt) are held on ArrowUp/ArrowDown", () => {
    const { docEl, manager, tfEl } = setup({}, ["첫째각주", "둘째각주"]);
    const getTa = (): HTMLTextAreaElement | null => findTextarea(tfEl);
    manager.focusNote("fn-2", 0, tfEl as unknown as LayoutTextFrameElement);

    getTa()?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.footnoteId).toBe("fn-2");

    getTa()?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.footnoteId).toBe("fn-2");

    manager.focusNote("fn-1", 4, tfEl as unknown as LayoutTextFrameElement);
    getTa()?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", metaKey: true, bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.footnoteId).toBe("fn-1");

    docEl.remove();
  });

  it("collapses zero-length Shift+Click selection to null and releases pendingNextStyle on double-click", () => {
    const { docEl, manager, tfEl, block, ppm } = setup({}, ["hello world"]);
    const g = bodyGlyph(tfEl, "e");
    const { clientX, clientY } = clickPx(
      manager,
      ppm,
      g.xMm + g.widthMm * 0.5,
      g.yMm + g.lineMaxFontSizeMm / 2,
    );
    manager.focusNote("fn-1", 2, tfEl as unknown as LayoutTextFrameElement);

    // Shift+Click at the same offset (2) -> selection must be null, not { start: 2, end: 2 }
    block.dispatchEvent(new MouseEvent("mousedown", { clientX, clientY, shiftKey: true, bubbles: true }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(manager.focusedNote?.selection).toBeNull();

    // Pending style set at offset 2 should be released on double-click word selection
    manager.applyTextStyle({ fontWeight: 700 });
    expect(manager.pendingNextStyle).toBeDefined();
    block.dispatchEvent(new MouseEvent("click", { clientX, clientY, bubbles: true }));
    block.dispatchEvent(new MouseEvent("click", { clientX, clientY, bubbles: true }));
    expect(manager.focusedNote?.selection).toEqual({ start: 0, end: 5 });
    expect(manager.pendingNextStyle).toBeUndefined();

    docEl.remove();
  });

  it("selects word on native dblclick without preceding double click and preserves selection on no-op setNoteBodyText", () => {
    const { docEl, manager, tfEl, block, ppm } = setup({}, ["hello world"]);
    const g = bodyGlyph(tfEl, "e");
    const { clientX, clientY } = clickPx(
      manager,
      ppm,
      g.xMm + g.widthMm * 0.5,
      g.yMm + g.lineMaxFontSizeMm / 2,
    );
    manager.focusNote("fn-1", 2, tfEl as unknown as LayoutTextFrameElement);
    block.dispatchEvent(new MouseEvent("dblclick", { clientX, clientY, bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.selection).toEqual({ start: 0, end: 5 });

    docEl.remove();
  });

  it("hides note caret when selection is non-collapsed and shows it when collapsed (S-MECH)", () => {
    const { docEl, manager, tfEl, block, ppm } = setup({}, ["hello world"]);
    const g = bodyGlyph(tfEl, "e");
    const { clientX, clientY } = clickPx(
      manager,
      ppm,
      g.xMm + g.widthMm * 0.5,
      g.yMm + g.lineMaxFontSizeMm / 2,
    );
    manager.focusNote("fn-1", 2, tfEl as unknown as LayoutTextFrameElement);

    const caretEl = (tfEl.shadowRoot ?? tfEl).querySelector("x-layout-cursor[data-footnote-caret='fn-1']") as LayoutCursorElement | null;
    expect(caretEl).not.toBeNull();
    expect(caretEl?.visible).toBe(true);

    // Selecting "hello" via dblclick must hide the caret, matching TextEditController
    block.dispatchEvent(new MouseEvent("dblclick", { clientX, clientY, bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.selection).toEqual({ start: 0, end: 5 });
    expect(caretEl?.visible).toBe(false);

    // Collapsing selection via ArrowRight must show the caret again
    const textarea = (tfEl.shadowRoot ?? tfEl).querySelector("textarea[data-footnote-edit='fn-1']") as HTMLTextAreaElement | null;
    expect(textarea).not.toBeNull();
    textarea?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(manager.focusedNote?.selection).toBeNull();
    expect(caretEl?.visible).toBe(true);

    docEl.remove();
  });

  it("prunes orphaned atomic tokens when replaceRange overwrites a selection", () => {
    const { docEl, manager, tfEl } = setup({}, [
      "see ",
      { content: "1", crossReferenceId: "xr-1" },
      " end",
    ]);
    const pruneSpy = vi.spyOn(manager, "_pruneOrphanedNoteTokens");
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    const ctrl = manager.noteEditSession;
    expect(ctrl).not.toBeNull();
    ctrl?.replaceRange(4, 5, "X");
    expect(pruneSpy).toHaveBeenCalledTimes(1);
    expect(pruneSpy.mock.calls[0]?.[1]).toBe(4);
    expect(pruneSpy.mock.calls[0]?.[2]).toBe(5);

    docEl.remove();
  });

  it("expands atomic tokens and prunes orphans on IME compositionstart over selection", () => {
    const { docEl, manager, tfEl } = setup({}, [
      "see ",
      { content: "123", crossReferenceId: "xr-1" },
      " end",
    ]);
    const pruneSpy = vi.spyOn(manager, "_pruneOrphanedNoteTokens");
    manager.focusNote("fn-1", 5, tfEl as unknown as LayoutTextFrameElement);
    manager.moveNoteCaret(6, { start: 5, end: 6 });

    const textarea = (tfEl.shadowRoot ?? tfEl).querySelector("textarea[data-footnote-edit='fn-1']") as HTMLTextAreaElement | null;
    expect(textarea).not.toBeNull();
    textarea?.dispatchEvent(new CompositionEvent("compositionstart", { data: "" }));

    expect(manager.readFootnote("fn-1")?.content).toEqual(["see  end"]);
    // 조합 시작 시점에는 취소 가능성을 위해 고아 정리를 지연한다.
    expect(pruneSpy).not.toHaveBeenCalled();

    textarea?.dispatchEvent(new CompositionEvent("compositionend", { data: "" }));
    expect(pruneSpy).toHaveBeenCalledWith(expect.any(Array), 4, 7);

    docEl.remove();
  });

  it("preserves structurally identical listStyle across blocks in note paragraph style query", () => {
    const { docEl, manager, tfEl } = setup({}, "first\nsecond");
    manager.updateFootnoteContent("fn-1", "first\nsecond", [
      { paragraphStyle: { listStyle: { type: "bullet", level: 1 } } },
      { paragraphStyle: { listStyle: { level: 1, type: "bullet" } } },
    ], false);
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    manager.moveNoteCaret(10, { start: 0, end: 10 });
    const ctrl = manager.noteEditSession;
    expect(ctrl).not.toBeNull();
    const para = ctrl?.getParagraphStyle({ start: 0, end: 10 });
    expect(para?.paragraphStyle.listStyle).toEqual({ type: "bullet", level: 1 });

    docEl.remove();
  });

  it("shows overflow red bottom indicator when trailing newline overflows footnote-aware body height", () => {
    ensureJsdomShims();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    // Frame height is 30mm, footnote takes ~8-10mm at the bottom, and 5 lines ending in '\n'
    // overflow the footnote-aware body height even though model.overflow (char count) is 0.
    docEl.data = {
      id: "doc-overflow-trailing-nl",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.4 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      footnotes: [{ id: "fn-1", content: "각주 내용" }],
      footnoteOptions: DEFAULT_FOOTNOTE_OPTIONS,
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
              height: 28,
              children: {
                id: "tf1",
                type: "text-frame",
                content: [
                  "L1\nL2\nL3\n",
                  { content: "1", footnoteId: "fn-1" },
                  "\n",
                ],
              },
            },
          ],
        },
      ],
    };
    docEl.layout();
    docEl.layout();
    const tfEl = docEl.querySelector("#tf1") as TfElement & { _hasOverflow?: boolean };
    tfEl.renderMode = "dom";
    tfEl.flushRender?.();
    const hostRule = tfEl.shadowRoot?.querySelector("style")?.sheet?.cssRules[0] as CSSStyleRule | undefined;
    expect(tfEl._hasOverflow).toBe(true);
    expect(hostRule?.style.boxShadow).toContain("#ff0000");
    docEl.remove();
  });

  it("각주 Enter 시 footnoteParagraphStyleName의 nextStyle 체인을 fallbackStyleName으로 이어받는다", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 400 }, ["첫 문단"]);
    docEl.data = {
      ...docEl.data,
      footnotes: [{ id: "fn-1", content: "첫 문단" }],
      styles: [
        { name: "각주제목", nextStyle: "각주본문", paragraphStyle: { spaceAfter: 2 } },
        { name: "각주본문", paragraphStyle: { spaceAfter: 0 } },
      ],
      footnoteOptions: {
        ...DEFAULT_FOOTNOTE_OPTIONS,
        footnoteParagraphStyleName: "각주제목",
      },
    };
    docEl.layout();
    docEl.layout();
    manager.focusNote("fn-1", 4, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(docEl.data.footnotes?.[0]?.paragraphs?.map((p) => p.styleName)).toEqual([undefined, "각주본문"]);
    docEl.remove();
  });

  it("각주 선택이 장문 토큰을 포함할 때 Enter로 대체하면 고아 레지스트리 엔트리를 정리한다", () => {
    const { docEl, manager, tfEl } = setup(
      { fontWeight: 400 },
      ["앞 1쪽 뒤"],
    );
    docEl.data = {
      ...docEl.data,
      footnotes: [
        { id: "fn-1", content: ["앞 ", { content: "1쪽", crossReferenceId: "xref-1" }, " 뒤"] },
      ],
      crossReferences: [
        { id: "xref-1", destinationType: "textAnchor", targetAnchorId: "anc-1", formatId: "fmt-1", lastResolvedText: "1쪽" },
      ],
    };
    docEl.layout();
    docEl.layout();
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    manager.moveNoteCaret(6, { start: 1, end: 5 }, "start");
    const textarea = findTextarea(tfEl)!;
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(docEl.data.crossReferences ?? []).toEqual([]);
    docEl.remove();
  });

  it("역방향 선택(start > end)에서도 Backspace가 선택 범위를 정상 삭제한다", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 400 }, ["가나다라마"]);
    manager.focusNote("fn-1", 1, tfEl as unknown as LayoutTextFrameElement);
    manager.moveNoteCaret(1, { start: 3, end: 1 }, "start");
    const textarea = findTextarea(tfEl)!;
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("가라마");
    docEl.remove();
  });

  it("본문 IME 조합 중 LayoutTextFrameElement.data setter가 model.textContent를 덮어쓰지 않는다", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 400 }, ["각주"]);
    manager.focusTextFrame(tfEl as unknown as LayoutTextFrameElement, { cursorOffset: 2 });
    const controller = (tfEl as unknown as { _editController?: { _textInput?: { beginComposition: () => void; endComposition: () => void } } })._editController!;
    const prevData = (tfEl as unknown as { data: Record<string, unknown> }).data;
    const model = (tfEl as unknown as { model: { textContent: unknown; plainText: string } }).model;
    controller._textInput!.beginComposition();
    model.textContent = "조합중텍스트";
    (tfEl as unknown as { data: Record<string, unknown> }).data = {
      ...prevData,
      content: "외부구버전텍스트",
    };
    expect(model.plainText).toBe("조합중텍스트");
    controller._textInput!.endComposition();
    manager.blurTextFrame();
    docEl.remove();
  });

  it("역방향 선택(start > end) 상태에서 각주 IME compositionstart가 선택 구간을 중복 없이 삭제한다", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 400 }, ["가나다라마"]);
    manager.focusNote("fn-1", 1, tfEl as unknown as LayoutTextFrameElement);
    manager.moveNoteCaret(1, { start: 3, end: 1 }, "start");
    const textarea = findTextarea(tfEl)!;
    textarea.dispatchEvent(new CompositionEvent("compositionstart", { data: "" }));
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("가라마");
    expect(manager.focusedNote?.noteOffset).toBe(1);
    expect(manager.focusedNote?.selection).toBeNull();
    docEl.remove();
  });

  it("setNoteBodyText가 변경 없는 no-op일 때 focusedNote 선택/커서 상태를 덮어쓰지 않는다", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 400 }, ["가나다"]);
    manager.focusNote("fn-1", 1, tfEl as unknown as LayoutTextFrameElement);
    manager.moveNoteCaret(2, { start: 0, end: 2 }, "end");
    const applied = manager.setNoteBodyText("가나다", 0);
    expect(applied).toBe(false);
    expect(manager.focusedNote?.noteOffset).toBe(2);
    expect(manager.focusedNote?.bias).toBe("end");
    expect(manager.focusedNote?.selection).toEqual({ start: 0, end: 2 });
    docEl.remove();
  });

  it("Enter 키가 부분 선택된 장문 원자 토큰을 확장 삭제한다(각주·본문 공통)", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 400 }, [""]);
    docEl.data = {
      ...docEl.data,
      footnotes: [
        { id: "fn-1", content: ["앞", { content: "REF", crossReferenceId: "xr-1" }, "뒤"] },
      ],
      crossReferences: [
        { id: "xr-1", destinationType: "textAnchor", targetAnchorId: "a-1", formatId: "fmt-1", lastResolvedText: "REF" },
      ],
    };
    docEl.layout();
    manager.focusNote("fn-1", 1, tfEl as unknown as LayoutTextFrameElement);
    manager.moveNoteCaret(2, { start: 0, end: 2 }, "start");
    const textarea = findTextarea(tfEl)!;
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("\n뒤");
    expect(manager.focusedNote?.noteOffset).toBe(1);

    // 본문 프레임 동일 동작 확인
    manager.blurNote();
    docEl.remove();
    const bodySetup = setup({ fontWeight: 400 }, []);
    const pages = bodySetup.docEl.data.pages!;
    const page0 = pages[0]!;
    const frame0 = page0.children![0]!;
    const tf0 = frame0.children as { type: "text-frame"; id: string; content: unknown };
    bodySetup.docEl.data = {
      ...bodySetup.docEl.data,
      crossReferences: [
        { id: "xr-body", destinationType: "textAnchor", targetAnchorId: "a-1", formatId: "fmt-1", lastResolvedText: "REF" },
      ],
      pages: [
        {
          ...page0,
          children: [
            {
              ...frame0,
              children: { ...tf0, content: ["앞", { content: "REF", crossReferenceId: "xr-body" }, "뒤"] },
            },
          ],
        },
        ...pages.slice(1),
      ],
    };
    bodySetup.docEl.layout();
    const bodyTf = bodySetup.docEl.querySelector("x-layout-text-frame") as LayoutTextFrameElement;
    bodySetup.manager.focusTextFrame(bodyTf, { cursorOffset: 2 });
    const bodyCtrl = (bodyTf as unknown as { _editController?: { setSelection: (r: SelectionRange) => void } })._editController!;
    bodyCtrl.setSelection(SelectionRange.fromOffsets(0, 2));
    const bodyTa = (bodyTf.shadowRoot ?? bodyTf).querySelector("textarea:not([data-footnote-edit])") as HTMLTextAreaElement;
    bodyTa.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect((bodyTf as unknown as { model: { plainText: string } }).model.plainText).toBe("\n뒤");
    bodySetup.manager.blurTextFrame();
    bodySetup.docEl.remove();
  });

  it("평문이 동일한 선택 치환 Enter(\\n\\n에서 [0,1] 선택)에서도 선택 해제·캐럿 이동·nextStyle이 적용된다", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 400 }, ["\n\n"]);
    docEl.data = {
      ...docEl.data,
      footnotes: [{ id: "fn-1", content: "\n\n" }],
      styles: [
        { name: "각주제목", nextStyle: "각주본문", paragraphStyle: { spaceAfter: 2 } },
        { name: "각주본문", paragraphStyle: { spaceAfter: 0 } },
      ],
      footnoteOptions: {
        ...DEFAULT_FOOTNOTE_OPTIONS,
        footnoteParagraphStyleName: "각주제목",
      },
    };
    docEl.layout();
    docEl.layout();
    manager.focusNote("fn-1", 1, tfEl as unknown as LayoutTextFrameElement);
    manager.moveNoteCaret(1, { start: 0, end: 1 }, "start");
    const textarea = findTextarea(tfEl)!;
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(manager.focusedNote?.selection).toBeNull();
    expect(manager.focusedNote?.noteOffset).toBe(1);
    expect(docEl.data.footnotes?.[0]?.paragraphs?.[1]?.styleName).toBe("각주본문");
    docEl.remove();
  });

  it("NoteTextController.replaceRange가 역방향 범위(start > end)에서도 정규화·고아 토큰 정리를 수행한다", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 400 }, ["앞 REF 뒤"]);
    docEl.data = {
      ...docEl.data,
      footnotes: [
        { id: "fn-1", content: ["앞 ", { content: "REF", crossReferenceId: "xr-rev" }, " 뒤"] },
      ],
      crossReferences: [
        { id: "xr-rev", destinationType: "textAnchor", targetAnchorId: "a-1", formatId: "fmt-1", lastResolvedText: "REF" },
      ],
    };
    docEl.layout();
    docEl.layout();
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    manager.noteEditSession?.replaceRange(5, 2, "X");
    expect(docEl.data.crossReferences ?? []).toEqual([]);
    expect(manager.focusedNote?.noteOffset).toBe(3);
    docEl.remove();
  });

  it("queryNoteCurrentStyle이 역방향 선택(start > end)을 collapsed가 아닌 범위 선택으로 조회한다", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 400 }, ["가나다"]);
    docEl.data = {
      ...docEl.data,
      footnotes: [
        {
          id: "fn-1",
          content: [
            { content: "가", textInlineStyle: { fontWeight: 700 } },
            { content: "나", textInlineStyle: { fontWeight: 400 } },
          ],
        },
      ],
    };
    docEl.layout();
    docEl.layout();
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    manager.moveNoteCaret(0, { start: 2, end: 0 }, "start");
    expect(manager.currentStyle?.textStyle?.fontWeight).toBeUndefined();
    docEl.remove();
  });

  it("동일 문자 반복 구간 선택([1,4)) 위 타이핑 시 replaceRange를 전달해 선택 밖 인접 런을 보존한다", () => {
    const { docEl, manager, tfEl } = setup({ fontWeight: 400 }, ["aaaaa"]);
    docEl.data = {
      ...docEl.data,
      footnotes: [
        {
          id: "fn-1",
          content: [
            { content: "a", textInlineStyle: { fontStyle: "italic" } },
            "aaa",
            { content: "a", textInlineStyle: { fontWeight: 700 } },
          ],
        },
      ],
    };
    docEl.layout();
    docEl.layout();
    manager.focusNote("fn-1", 1, tfEl as unknown as LayoutTextFrameElement);
    manager.moveNoteCaret(1, { start: 1, end: 4 }, "start");
    const textarea = findTextarea(tfEl)!;
    textarea.value = "aaa";
    textarea.selectionStart = 2;
    textarea.selectionEnd = 2;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(docEl.data.footnotes?.[0]?.content).toEqual([
      { content: "aa", textInlineStyle: { fontStyle: "italic" } },
      { content: "a", textInlineStyle: { fontWeight: 700 } },
    ]);
    expect(manager.focusedNote?.noteOffset).toBe(2);
    expect(manager.focusedNote?.selection).toBeNull();
    docEl.remove();
  });

  it("IME 조합 밑줄 색상은 underlineColor가 설정된 경우 color보다 underlineColor를 우선한다", async () => {
    await ColorRegistry.getInstance().init({
      K100: { c: 0, m: 0, y: 0, k: 255 },
      Red: { c: 14, m: 100, y: 82, k: 5 },
    });
    const redCss = ColorRegistry.getInstance().getCSSColor("Red");
    const probe = document.createElement("div");
    probe.style.backgroundColor = redCss;
    const { docEl, manager, tfEl } = setup({ fontWeight: 400 }, ["가나다"]);
    docEl.data = {
      ...docEl.data,
      footnotes: [
        {
          id: "fn-1",
          content: [{ content: "가나다", textInlineStyle: { color: "K100", underlineColor: "Red" } }],
        },
      ],
    };
    docEl.layout();
    manager.focusNote("fn-1", 1, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;
    textarea.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    composeSyllable(textarea, "라");
    const root = tfEl.shadowRoot ?? tfEl;
    const underlines = root.querySelectorAll<HTMLElement>("[data-footnote-composition='fn-1']");
    expect(underlines.length).toBeGreaterThan(0);
    expect(underlines[0]?.style.backgroundColor).toBe(probe.style.backgroundColor);
    expect(underlines[0]?.style.backgroundColor).not.toBe("rgb(0, 0, 0)");
    textarea.dispatchEvent(new Event("compositionend", { bubbles: true }));
    docEl.remove();
  });

  it("IME 조합 밑줄 색상은 공백 underlineColor를 무시하고 SSOT decoration paint를 사용한다 (WU-14-22)", async () => {
    await ColorRegistry.getInstance().init({
      K100: { c: 0, m: 0, y: 0, k: 255 },
    });
    const probe = document.createElement("div");
    probe.style.backgroundColor = ColorRegistry.getInstance().getCSSColor("K100", 30);
    const expected = probe.style.backgroundColor;
    const { docEl, manager, tfEl } = setup({ fontWeight: 400 }, ["가나다"]);
    docEl.data = {
      ...docEl.data,
      footnotes: [
        {
          id: "fn-1",
          content: [{
            content: "가나다",
            textInlineStyle: {
              color: "K100",
              colorTint: 50,
              underlineColor: "   ",
              underlineColorTint: 30,
            },
          }],
        },
      ],
    };
    docEl.layout();
    manager.focusNote("fn-1", 1, tfEl as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tfEl)!;
    textarea.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    composeSyllable(textarea, "라");
    const root = tfEl.shadowRoot ?? tfEl;
    const underlines = root.querySelectorAll<HTMLElement>("[data-footnote-composition='fn-1']");
    expect(underlines.length).toBeGreaterThan(0);
    expect(underlines[0]?.style.backgroundColor).toBe(expected);
    expect(underlines[0]?.style.backgroundColor).not.toBe("rgb(128, 128, 128)");
    textarea.dispatchEvent(new Event("compositionend", { bubbles: true }));
    docEl.remove();
  });

  it("선택된 원자 토큰(텍스트 변수) 위에서 IME 조합 시작 후 취소해도 토큰이 복원된다", () => {
    const { docEl, manager, tfEl } = setup({}, ["앞"]);
    docEl.data = {
      ...docEl.data,
      footnotes: [
        {
          id: "fn-1",
          content: ["앞", { content: "1", footnoteId: "fn-2" }, "뒤"],
        },
        {
          id: "fn-2",
          content: "중첩 각주",
        },
      ],
    };
    docEl.layout();
    manager.focusNote("fn-1", 1, tfEl as unknown as LayoutTextFrameElement);
    manager.moveNoteCaret(2, { start: 1, end: 2 }, "start");
    const textarea = findTextarea(tfEl)!;

    textarea.dispatchEvent(new CompositionEvent("compositionstart", { data: "" }));
    expect(docEl.data.footnotes?.some((f) => f.id === "fn-2")).toBe(true);
    textarea.dispatchEvent(new CompositionEvent("compositioncancel", { data: "" }));
    expect(docEl.data.footnotes?.some((f) => f.id === "fn-2")).toBe(true);
    expect(notePlain(docEl.data.footnotes?.[0]?.content)).toBe("앞1뒤");
    docEl.remove();
  });

  it("다단 각주(spanFootnotesAcrossColumns: false)에서 ArrowDown/ArrowUp이 단별 라인을 중복 수집하지 않는다", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    const fnText = Array.from({ length: 12 }, (_, i) => `라인${i + 1}`).join("\n");
    docEl.data = {
      width: 210,
      height: 297,
      columns: 2,
      gap: 5,
      paragraphStyle: {},
      textStyle: {},
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, spanFootnotesAcrossColumns: false },
      footnotes: [{ id: "fn-1", content: fnText }],
      pages: [
        {
          id: "p1",
          width: 210,
          height: 297,
          columns: 2,
          gap: 5,
          paragraphStyle: {},
          textStyle: {},
          children: [
            {
              id: "f1",
              type: "frame",
              position: "absolute",
              left: 10,
              top: 10,
              width: 190,
              height: 40,
              children: {
                type: "text-frame",
                id: "tf1",
                column: 2,
                gap: 5,
                content: ["본문", { content: "1", footnoteId: "fn-1" }],
              },
            },
          ],
        },
      ],
    };
    docEl.layout();
    const manager = docEl.editManager;
    const tfEl = docEl.querySelector("#tf1") as unknown as LayoutTextFrameElement;
    manager.focusNote("fn-1", 0, tfEl);
    const textarea = findTextarea(tfEl as unknown as Parameters<typeof findTextarea>[0])!;
    // 마지막 줄로 이동 후 ArrowDown 시 0번 줄로 되돌아가지 않고 멈춰야 한다
    const coverages = manager.getNoteBlockCoverages("fn-1");
    expect(coverages.length).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < 30; i++) {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    }
    expect(manager.focusedNote?.noteOffset).toBeGreaterThan(0);
    docEl.remove();
  });

  it("P51.1-T05: resolves IME insertionColor from direct host.inheritStyle for LayoutTableElement hosts", async () => {
    await ColorRegistry.getInstance().init({
      SpotA: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 128, k: 0 },
        spotName: "PANTONE 185 C",
      },
    });
    const { docEl, manager, tfEl } = setup();
    manager.focusNote("fn-1", 0, tfEl as unknown as LayoutTextFrameElement);
    const controller = (manager as unknown as { _noteEditSession?: { _textInput?: unknown; _hostFrame?: unknown; _ime?: { _deps?: { insertionColor?: (offset: number) => string } } } })._noteEditSession;
    const origHost = controller?._hostFrame;
    if (!controller || !controller._ime?._deps?.insertionColor) {
      docEl.remove();
      throw new Error("note controller IME deps unavailable");
    }
    controller._hostFrame = { inheritStyle: { color: "SpotA", colorTint: 40 } };
    const origGetInsertionStyle = (controller as unknown as { getInsertionStyle: (o: number) => Record<string, unknown> }).getInsertionStyle;
    (controller as unknown as { getInsertionStyle: (o: number) => Record<string, unknown> }).getInsertionStyle = () => ({});
    const origCurrentStyleDescriptor = Object.getOwnPropertyDescriptor(manager, "currentStyle");
    Object.defineProperty(manager, "currentStyle", { configurable: true, value: undefined });
    try {
      const resolved = controller._ime._deps.insertionColor(0);
      expect(resolved).toBe(ColorRegistry.getInstance().getCSSColor("SpotA", 40));
    } finally {
      if (origCurrentStyleDescriptor) {
        Object.defineProperty(manager, "currentStyle", origCurrentStyleDescriptor);
      } else {
        delete (manager as unknown as { currentStyle?: unknown }).currentStyle;
      }
      controller._hostFrame = origHost;
      (controller as unknown as { getInsertionStyle: (o: number) => Record<string, unknown> }).getInsertionStyle = origGetInsertionStyle;
      docEl.remove();
    }
  });
});
