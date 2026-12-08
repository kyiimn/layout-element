// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { EditManager } from "./edit-manager";
import { ColorRegistry } from "@/resource/color-registry";
import { FontLoader } from "@/resource/font-loader";
import { resolveTextFramePpm } from "@/utils/resolve-paragraph-ppm";
import { buildFootnoteGlyphAreas } from "@/engine/footnote-layout";
import type { DocumentData, ParagraphBlockStyle, TextInlineData, TextInlineStyle } from "@/types";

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

const setup = (): {
  docEl: LayoutDocumentElement;
  manager: EditManager;
  tfEl: TfElement;
  block: HTMLElement;
  ppm: number;
} => {
  ensureJsdomShims();
  const docEl = new LayoutDocumentElement();
  document.body.appendChild(docEl);
  const boldStyle: TextInlineStyle = { fontWeight: 700 };
  docEl.data = makeDoc(boldStyle);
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

    expect(manager.focusedNote).toEqual({ footnoteId: "fn-1", noteOffset: 0 });
    const textarea = findTextarea(tfEl);
    expect(textarea).toBeTruthy();
    // textarea 값 = 본문 평문(런 이어붙임, 번호 prefix 제외)
    expect(textarea.value).toBe("가중볼드다");
    // 커서 오버레이가 표시된다
    const caretEl = (tfEl.shadowRoot ?? tfEl).querySelector("div[data-footnote-caret='fn-1']") as HTMLElement;
    expect(caretEl?.style.display).toBe("block");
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
    manager.addEventListener("documentMutation", () => {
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
    manager.addEventListener("documentMutation", () => {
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
    manager.addEventListener("documentMutation", () => {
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
    const caretEl = (tfEl.shadowRoot ?? tfEl).querySelector("div[data-footnote-caret='fn-1']") as HTMLElement;
    const glyphs = buildFootnoteGlyphAreas(tfEl.engine);
    const fnGlyphs = glyphs.flatMap((area) => area.blocks).find((blk) => blk.footnoteId === "fn-1")?.glyphs ?? [];
    const lastGlyph = fnGlyphs[fnGlyphs.length - 1]!;
    expect(caretEl?.style.left).toBe(`${lastGlyph.xMm + lastGlyph.widthMm}mm`);
    docEl.remove();
  });
});
