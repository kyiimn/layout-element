// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { EditManager, type EditManagerEvent } from "./edit-manager";
import { ColorRegistry } from "@/resource/color-registry";
import { FontLoader } from "@/resource/font-loader";
import { resolveTextFramePpm } from "@/utils/resolve-paragraph-ppm";
import { buildFootnoteGlyphAreas } from "@/engine/footnote-layout";
import { DEFAULT_FOOTNOTE_OPTIONS } from "@/types";
import type { DocumentData, ParagraphBlockStyle, TextInlineData, TextInlineStyle } from "@/types";
import type { LayoutTextFrameElement } from "@/components/layout/text-frame.element";
import type { LayoutCursorElement, LayoutSelectionElement } from "@/components/edit";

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

const makeDoc = (boldStyle: TextInlineStyle): DocumentData => ({
  id: "doc-note-edit",
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.4 },
  textStyle: { fontFamily: "sans-serif", fontSize: 4 },
  footnotes: [
    {
      id: "fn-1",
      content: ["가", "중", { content: "볼드", textInlineStyle: boldStyle }, "다"],
      paragraphs: [{ styleName: "주석" }] as ParagraphBlockStyle[],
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
          width: 80,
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
  docEl.data = makeDoc(noteRunStyle);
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
  return glyph!;
};

/** glyph 좌표 → 프레임 로컬 px 클릭 좌표 역산(_resolveNoteHit과 동일 환산) */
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

    expect(manager.focusedNote).toEqual({ footnoteId: "fn-1", noteOffset: 0, selection: null });
    const textarea = findTextarea(tfEl);
    expect(textarea).toBeTruthy();
    // textarea 값 = 본문 평문(런 이어붙임, 번호 prefix 제외)
    expect(textarea.value).toBe("가중볼드다");
    // 커서 오버레이가 표시된다
    const caretEl = (tfEl.shadowRoot ?? tfEl).querySelector("x-layout-cursor[data-footnote-caret='fn-1']") as LayoutCursorElement | null;
    expect(caretEl?.visible).toBe(true);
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
    const textarea = findTextarea(tfEl);
    const caretEl = (tfEl.shadowRoot ?? tfEl).querySelector("x-layout-cursor[data-footnote-caret='fn-1']") as LayoutCursorElement;

    // 채색 런 내부 커서(볼|드 경계 — note offset 3) — 삽입점 런 색상을 따른다
    textarea.setSelectionRange(3, 3);
    textarea.dispatchEvent(new Event("selectionchange", { bubbles: true }));
    expect(manager.focusedNote?.noteOffset).toBe(3);
    expect(caretEl.style.color).toBe(cssRgb(redHex));

    // 색상 지정 없는 런의 커서 — 검정 폴백
    textarea.setSelectionRange(0, 0);
    textarea.dispatchEvent(new Event("selectionchange", { bubbles: true }));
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

  it("dispatches footnote-click with display/note offsets as the non-edit-mode fallback (G4)", () => {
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

    // 기존 소비자 계약 유지(footnoteId) + 확장 필드(표시·본문 오프셋)
    expect(detail).toMatchObject({
      footnoteId: "fn-1",
      displayOffset: 2,
      noteOffset: 0,
    });
    expect(manager.focusedNote).toBeNull();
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

    // 커서가 tf2 커버리지로 이동 → selectionchange에서 재호스트
    const textarea = findTextarea(tf1El)!;
    textarea.value = bodyPlain;
    textarea.setSelectionRange(tf2Coverage.start, tf2Coverage.start);
    textarea.dispatchEvent(new Event("selectionchange", { bubbles: true }));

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

    // 두 번째 컬럼 블록 클릭 재초점 — 같은 호스트라도 caret·textarea가 소유 블록 위로 이동한다
    const second = coverages[1]!;
    manager.focusNote("fn-1", second.start, tf1El as unknown as LayoutTextFrameElement);
    const textarea = findTextarea(tf1El)!;
    expect(textarea.selectionStart).toBe(second.start);
    expect(textarea.style.left).toBe(`${second.minXmm}mm`);
    expect(textarea.style.top).toBe(`${second.yMm}mm`);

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
    textarea.setSelectionRange(0, textarea.value.length);
    textarea.dispatchEvent(new Event("selectionchange", { bubbles: true }));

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
    const textarea = findTextarea(tf1El)!;

    // selection 시작이 소유 커버리지 키다 — 시작의 소유 커버리지가 바뀌면 재호스트하고
    // 붕괴 시(결함) 역방향 교차 확장 선택이 경계에서 소실된다.
    const selStart = tf2Coverage.start;
    const selEnd = tf2Coverage.start + 2;
    textarea.setSelectionRange(selStart, selEnd);
    textarea.dispatchEvent(new Event("selectionchange", { bubbles: true }));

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
    const textarea = findTextarea(tf1El)!;
    textarea.setSelectionRange(carriedStart, carriedStart);
    textarea.dispatchEvent(new Event("selectionchange", { bubbles: true }));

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
    const { docEl, manager, tfEl } = setup();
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

    // 커밋 에코 selectionchange — pending 유지
    textarea.dispatchEvent(new Event("selectionchange", { bubbles: true }));
    expect(manager.pendingNextStyle).toBeDefined();

    // 사용자 커서 이동 — pending 해제 + styleChange에서 pendingStyle 소실
    textarea.setSelectionRange(0, 0);
    textarea.dispatchEvent(new Event("selectionchange", { bubbles: true }));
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
});
