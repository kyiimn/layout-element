// @vitest-environment jsdom
/**
 * 표 스토리 조각 프레임 하단 각주 스트림의 인컨텍스트 편집 (플랜 WU-F9 — NF6(c) 해소).
 *
 * 세션이 표 요소를 호스트로 마운트되고(텍스트 프레임과 대등 — EditManager 단일 소유),
 * 커버리지가 스트림 채널로 수집되며, 타이핑 커밋이 각주 본문 레지스트리에 반영된다.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { LayoutTableElement } from "@/components/layout/table.element";
import { EditManager } from "./edit-manager";
import {
  enumerateTableFootnoteBlocks,
  enumerateTableFootnoteGlyphs,
  footnoteDisplayOffsetToNoteOffset,
  getTableFootnoteBlockHitFromPoint,
} from "@/engine/footnote-layout";
import { resolveTextFramePpm } from "@/utils";
import { ColorRegistry } from "@/resource/color-registry";
import { FontLoader } from "@/resource/font-loader";
import type { DocumentData, FrameData, TableData, TextInlineData } from "@/types";
import { DEFAULT_FOOTNOTE_OPTIONS } from "@/types";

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

const makeTable = (): TableData => ({
  type: "table",
  id: "tbl",
  colWidths: [50, 50],
  children: [
    {
      type: "tr",
      id: "r0",
      height: 12,
      heightMode: "at-least",
      children: [
        {
          type: "td",
          id: "td-r0",
          children: [
            {
              type: "frame",
              id: "cf-r0",
              position: "static",
              left: 0,
              top: 0,
              width: 1,
              height: 1,
              children: {
                type: "text-frame",
                id: "tf-r0",
                content: ["본문 한 줄 ", { content: "1", footnoteId: "fn-1" }],
                column: 1,
                gap: 0,
              },
            },
          ],
        },
        { type: "td", id: "td-r02", children: [] },
      ],
    },
  ],
});

const makeDoc = (): DocumentData => ({
  id: "doc-table-note-edit",
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: "sans-serif", fontSize: 4 },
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
          id: "frame-1",
          type: "frame",
          position: "absolute",
          left: 15,
          top: 15,
          width: 120,
          height: 48,
          children: makeTable(),
        },
      ],
    },
  ],
  tableStories: [{ id: "ts-1", frameIds: ["frame-1"], table: makeTable() }],
  footnotes: [{ id: "fn-1", content: ["각주 본문 한 줄"] }],
  footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
});

/**
 * 2조각 carry 시나리오 — 조각 0에서 각주가 분할되고 잔여가 조각 1 하단 스트림에
 * 연속 블록(`isContinuation`)으로 이어진다. 조각 1 스트림 블록 클릭의 체인 베이스
 * (조각 0 블록 문자 수) 매핑을 검증한다.
 */
const makeCarryDoc = (): DocumentData => {
  const carryTable = (): TableData => ({
    type: "table",
    id: "tbl",
    colWidths: [50, 50],
    footerRowCount: 1,
    children: [
      {
        type: "tr",
        id: "r0",
        height: 10,
        heightMode: "at-least",
        children: [
          {
            type: "td",
            id: "td-r0",
            children: [
              {
                type: "frame",
                id: "cf-r0",
                position: "static",
                left: 0,
                top: 0,
                width: 1,
                height: 1,
                children: {
                  type: "text-frame",
                  id: "tf-r0",
                  content: ["본문 한 줄 ", { content: "1", footnoteId: "fn-1" }],
                  column: 1,
                  gap: 0,
                },
              },
            ],
          },
          { type: "td", id: "td-r02", children: [] },
        ],
      },
      {
        type: "tr",
        id: "ftr",
        height: 10,
        children: [
          {
            type: "td",
            id: "td-ftr",
            children: [
              {
                type: "frame",
                id: "cf-ftr",
                position: "static",
                left: 0,
                top: 0,
                width: 1,
                height: 1,
                children: {
                  type: "text-frame",
                  id: "tf-ftr",
                  content: "푸터 본문",
                  column: 1,
                  gap: 0,
                },
              },
            ],
          },
          { type: "td", id: "td-ftr2", children: [] },
        ],
      },
    ],
  });
  return {
    id: "doc-table-note-edit-carry",
    width: 210,
    height: 297,
    columns: 1,
    gap: 0,
    paragraphStyle: { lineGap: 1.25 },
    textStyle: { fontFamily: "sans-serif", fontSize: 4 },
    pages: [1, 2].map((i) => ({
      id: `page-${i}`,
      pageNumber: i,
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      children: [
        {
          id: `frame-${i}`,
          type: "frame",
          position: "absolute",
          left: 15,
          top: 15,
          width: 120,
          height: 30,
          children: i === 1 ? carryTable() : ([] as FrameData[]),
        },
      ],
    })),
    tableStories: [{ id: "ts-1", frameIds: ["frame-1", "frame-2"], table: carryTable() }],
    footnotes: [
      {
        id: "fn-1",
        content: [
          "첫째 줄 각주본문",
          "\n둘째 줄 각주본문",
          "\n셋째 줄 각주본문",
          "\n넷째 줄 각주본문",
          "\n다섯째 줄 각주본문",
          "\n여섯째 줄 각주본문",
        ],
      },
    ],
    footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
  } as DocumentData;
};

describe("fragment stream footnote in-context editing (WU-F9)", () => {
  beforeEach(async () => {
    ensureJsdomShims();
    await ColorRegistry.getInstance().init({ K100: { c: 0, m: 0, y: 0, k: 255 } });
  });

  it("focusNote hosts the edit session in the table element and the stream channel feeds coverage", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeDoc();
    docEl.layout();
    const manager = new EditManager(docEl);

    const tableEl = docEl.querySelector("x-layout-table") as LayoutTableElement | null;
    expect(tableEl).not.toBeNull();
    const engine = tableEl!.engine;
    expect(engine).toBeDefined();

    // 스트림이 설치되어 있어야 한다 — 셀 밴드는 없다(마커 뷰만).
    const area = engine!.tableFootnoteArea;
    expect(area).toBeDefined();
    const blocks = enumerateTableFootnoteBlocks(engine!, "fn-1");
    expect(blocks.length).toBeGreaterThan(0);
    expect(area!.result.blocks[0]?.footnoteId).toBe("fn-1");

    // 커버리지가 스트림 채널로 수집된다.
    const coverages = manager.getNoteBlockCoverages("fn-1");
    expect(coverages.length).toBeGreaterThan(0);
    expect(coverages[0]?.channel).toBe("stream");
    expect(coverages[0]?.prefix.noteNumberText.length).toBeGreaterThan(0);

    // 세션이 표 요소를 호스트로 마운트된다(커밋 DOM — textarea가 표 shadow에 실린다).
    manager.focusNote("fn-1", 0, tableEl!);
    expect(manager.focusedNote).toEqual({ footnoteId: "fn-1", noteOffset: 0, bias: "start", selection: null });
    const session = manager.noteEditSession;
    expect(session).not.toBeNull();
    expect(session!.hostFrame).toBe(tableEl);
    const textarea = tableEl!.shadowRoot?.querySelector("textarea[data-footnote-edit]");
    expect(textarea).not.toBeNull();

    manager.blurNote();
    expect(manager.noteEditSession).toBeNull();
    expect(tableEl!.shadowRoot?.querySelector("textarea[data-footnote-edit]")).toBeNull();
    docEl.remove();
  });

  it("typing in the stream-hosted session commits to the footnote registry (channel-agnostic path)", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeDoc();
    docEl.layout();
    const manager = new EditManager(docEl);
    const tableEl = docEl.querySelector("x-layout-table") as LayoutTableElement | null;
    expect(tableEl).not.toBeNull();

    manager.focusNote("fn-1", 0, tableEl!);
    expect(manager.noteEditSession).not.toBeNull();

    const mutationSpy = vi.fn();
    manager.addEventListener("textChange", mutationSpy);
    expect(manager.setNoteBodyText("각주 본문 한 줄과", 7)).toBe(true);
    expect(mutationSpy).toHaveBeenCalledTimes(1);
    const committed = docEl.data.footnotes?.find((f) => f.id === "fn-1");
    expect((committed?.content as (string | TextInlineData)[]).join("")).toContain("과");
    docEl.remove();
  });

  it("clicking a later-fragment continuation block maps the chain base into the note offset", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeCarryDoc();
    docEl.layout();
    const tableEls = Array.from(docEl.querySelectorAll("x-layout-table")) as LayoutTableElement[];
    expect(tableEls.length).toBe(2);
    const [firstEl, secondEl] = tableEls;
    const secondEngine = secondEl!.engine;
    expect(secondEngine?.tableFootnoteArea).toBeDefined();
    const area = secondEngine!.tableFootnoteArea!;
    const carriedBlock = area.result.blocks[0];
    expect(carriedBlock?.isContinuation).toBe(true);

    const manager2 = secondEl!.editManager;
    expect(manager2).not.toBeNull();
    if (manager2 === null) return;

    void firstEl!.render();
    void secondEl!.render();
    const blockEl = secondEl!.shadowRoot?.querySelector(
      'div[data-table-footnote-area="fn-1"]',
    ) as HTMLDivElement | null;
    expect(blockEl).not.toBeNull();
    if (blockEl === null) return;

    const base = manager2.getFootnoteChainDisplayBase("fn-1", secondEl!);
    expect(base).toBeGreaterThan(0);

    // 인컨텍스트 진입은 편집 모드에서만 — 본문 밴드 클릭 계약과 동일 게이트라
    // 비-편집 모드 클릭은 다이얼로그(footnote-click) 폴백을 소유한다.
    manager2.textEditMode = true;
    const glyphs = enumerateTableFootnoteGlyphs(secondEngine!, "fn-1");
    const target = glyphs[Math.floor(glyphs.length / 2)]!;
    const ppm = resolveTextFramePpm(secondEl!);
    const scale = manager2.scale || 1;
    const offset = secondEngine!.tableFootnoteArea!.frameContentOffsetMm;
    const clientX = (offset.left + target.xMm + target.widthMm / 2) * scale * ppm;
    const clientY = (offset.top + target.yMm + target.lineMaxFontSizeMm / 2) * scale * ppm;
    const fallbackSpy = vi.fn();
    secondEl!.addEventListener('footnote-click', fallbackSpy);
    const ev = new MouseEvent("click", { bubbles: true, composed: true, clientX, clientY });
    blockEl!.dispatchEvent(ev);
    // LSC 캡처 소비(프레임 선택 라우팅)가 클릭을 먹으면 세션 진입이 실행되지 않는다 —
    // 폴백 이벤트가 0이어야 블록 리스너가 실제로 소유했다는 뜻이다.
    expect(fallbackSpy).not.toHaveBeenCalled();

    const focused = manager2.focusedNote;
    expect(focused?.footnoteId).toBe("fn-1");
    const hit = getTableFootnoteBlockHitFromPoint(
      secondEngine!,
      Math.max(0, clientX / (scale * ppm) - offset.left),
      Math.max(0, clientY / (scale * ppm) - offset.top),
    );
    expect(hit).toBeDefined();
    const prefix = area.notePrefixes.get("fn-1")!;
    const expectedNoteOffset = footnoteDisplayOffsetToNoteOffset(
      base + hit!.displayOffset,
      prefix.noteNumberText,
      prefix.separator,
    );
    expect(focused?.noteOffset).toBe(expectedNoteOffset);
    // 클릭한 연속 블록의 문자 위치는 체인 앞 조각 문자 수 이후여야 한다 —
    // 베이스 누락 시 이 값은 블록 로컬(≪ base)에 머무른다.
    expect(focused!.noteOffset).toBeGreaterThanOrEqual(base);
    docEl.remove();
  });
});
