// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { LayoutFrameElement } from "@/components/layout/frame.element";
import { LayoutTableElement } from "@/components/layout/table.element";
import { LayoutTableCellElement } from "@/components/layout/td.element";
import { FontLoader } from "@/resource/font-loader";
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
        const rules: { cssText: string; style: Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string, v: string) => string } }[] = [];
        s = {
          cssRules: rules as unknown as CSSRuleList,
          insertRule: (rule: string, index = rules.length) => {
            const styleObj = new Proxy(
              { setProperty: () => {}, removeProperty: () => "" } as unknown as Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string, v: string) => string },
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

const createTableDocData = (): DocumentData => ({
  id: "doc-1",
  width: 210,
  height: 297,
  columns: 4,
  gap: 4,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: "sans-serif", fontSize: 4 },
  pages: [
    {
      id: "page-1",
      width: 210,
      height: 297,
      columns: 4,
      gap: 4,
      paddingTop: 10,
      paddingRight: 10,
      paddingBottom: 10,
      paddingLeft: 10,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      children: [
        {
          id: "outer-frame",
          type: "frame",
          left: 0,
          top: 0,
          width: 4,
          height: 80,
          position: "static",
          zIndex: 1,
          children: {
            type: "table",
            colWidths: [50, 50],
            children: [
              {
                type: "tr",
                height: 20,
                children: [
                  {
                    type: "td",
                    children: [
                      {
                        id: "cell-a-frame",
                        type: "frame",
                        left: 0,
                        top: 0,
                        width: 1,
                        height: 1,
                        position: "static",
                        zIndex: 1,
                        children: { type: "text-frame", content: "A1" },
                      },
                    ],
                  },
                  {
                    type: "td",
                    children: [
                      {
                        id: "cell-b-frame",
                        type: "frame",
                        left: 0,
                        top: 0,
                        width: 1,
                        height: 1,
                        position: "static",
                        zIndex: 1,
                        children: { type: "text-frame", content: "A2" },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
        {
          id: "outside-frame",
          type: "frame",
          left: 0,
          top: 100,
          width: 2,
          height: 30,
          position: "absolute",
          zIndex: 2,
          children: { type: "text-frame", content: "Outside" },
        },
      ],
    },
  ],
});

describe("Table cell hover & selection overlay cleanup", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("단일 hover 불변식과 mouseleave 시 hovered 회수(자식 재호버 방지)를 보장한다", () => {
    ensureJsdomShims();
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    docEl.data = createTableDocData();

    const cellAFrame = docEl.querySelector("#cell-a-frame") as LayoutFrameElement;
    const cellBFrame = docEl.querySelector("#cell-b-frame") as LayoutFrameElement;
    const outerFrame = docEl.querySelector("#outer-frame") as LayoutFrameElement;
    const outsideFrame = docEl.querySelector("#outside-frame") as LayoutFrameElement;

    // 1. 셀 A hover -> 셀 B hover (mouseleave가 누락되어도 셀 A의 hovered는 제거되어야 함)
    cellAFrame.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
    expect(cellAFrame.hasAttribute("hovered")).toBe(true);

    cellBFrame.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
    expect(cellBFrame.hasAttribute("hovered")).toBe(true);
    expect(cellAFrame.hasAttribute("hovered")).toBe(false);

    // 2. outerFrame의 mouseleave가 발생해도 내부 자식 프레임에 hovered를 다시 붙이지 않아야 함
    outerFrame.setAttribute("hovered", "");
    outerFrame.dispatchEvent(
      new MouseEvent("mouseleave", { bubbles: false, relatedTarget: outsideFrame }),
    );
    expect(outerFrame.hasAttribute("hovered")).toBe(false);
    expect(cellAFrame.hasAttribute("hovered")).toBe(false);

    // 3. docEl을 벗어나면 모든 hovered가 정리되어야 함
    cellBFrame.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
    expect(cellBFrame.hasAttribute("hovered")).toBe(true);
    docEl.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
    expect(cellBFrame.hasAttribute("hovered")).toBe(false);
    expect(docEl.querySelectorAll("[hovered]").length).toBe(0);
  });

  it("clearLayoutSelection 및 표 외부 요소 선택 시 표 셀 블록 오버레이와 selection을 함께 해제한다", () => {
    ensureJsdomShims();
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    docEl.data = createTableDocData();

    const manager = docEl.editManager!;
    const tableEl = docEl.querySelector("x-layout-table") as LayoutTableElement;
    const firstTd = tableEl.querySelector("x-layout-td") as LayoutTableCellElement;
    const outsideFrame = docEl.querySelector("#outside-frame") as LayoutFrameElement;

    const cellSelectionEvents: Array<{ selection: unknown }> = [];
    manager.addEventListener("cellSelectionChange", (e) => {
      if (e.cellSelectionDetail) {
        cellSelectionEvents.push({ selection: e.cellSelectionDetail.selection });
      }
    });

    // 1. 셀 블록 선택 -> 오버레이 생성 확인
    tableEl.keyboardController!.selectCell(firstTd);
    expect(tableEl.keyboardController!.selection).not.toBeNull();
    expect(tableEl.shadowRoot!.querySelectorAll("[data-cell]").length).toBeGreaterThan(0);

    // 2. clearLayoutSelection(false) 호출 -> 셀 블록 selection, 오버레이 해제 및 이벤트 발행 확인
    manager.clearLayoutSelection(false);
    expect(tableEl.keyboardController!.selection).toBeNull();
    expect(tableEl.shadowRoot!.querySelectorAll("[data-cell]").length).toBe(0);
    expect(cellSelectionEvents.at(-1)?.selection).toBeNull();

    // 3. 다시 셀 블록 선택 후 표 외부 프레임 선택 -> 기존 표 셀 블록 selection 및 오버레이 해제 확인
    tableEl.keyboardController!.selectCell(firstTd);
    expect(tableEl.keyboardController!.selection).not.toBeNull();
    expect(tableEl.shadowRoot!.querySelectorAll("[data-cell]").length).toBeGreaterThan(0);

    manager.selectLayout(outsideFrame);
    expect(tableEl.keyboardController!.selection).toBeNull();
    expect(tableEl.shadowRoot!.querySelectorAll("[data-cell]").length).toBe(0);
    expect(cellSelectionEvents.at(-1)?.selection).toBeNull();

    // 4. 동일 표 내 다른 셀의 프레임을 선택해도 기존 셀 블록 selection 및 오버레이가 해제됨
    const cellBFrame = docEl.querySelector("#cell-b-frame") as LayoutFrameElement;
    tableEl.keyboardController!.selectCell(firstTd);
    expect(tableEl.keyboardController!.selection).not.toBeNull();
    expect(tableEl.shadowRoot!.querySelectorAll("[data-cell]").length).toBeGreaterThan(0);

    manager.selectLayout(cellBFrame);
    expect(tableEl.keyboardController!.selection).toBeNull();
    expect(tableEl.shadowRoot!.querySelectorAll("[data-cell]").length).toBe(0);
    expect(cellSelectionEvents.at(-1)?.selection).toBeNull();

    // 5. 텍스트 편집 모드에서 다른 셀의 textFrame에 포커스(클릭)해도 기존 셀 블록 selection 및 오버레이가 해제됨
    const cellBTextFrame = cellBFrame.querySelector("x-layout-text-frame")!;
    tableEl.keyboardController!.selectCell(firstTd);
    expect(tableEl.keyboardController!.selection).not.toBeNull();
    expect(tableEl.shadowRoot!.querySelectorAll("[data-cell]").length).toBeGreaterThan(0);

    manager.focusTextFrame(cellBTextFrame as never);
    expect(tableEl.keyboardController!.selection).toBeNull();
    expect(tableEl.shadowRoot!.querySelectorAll("[data-cell]").length).toBe(0);
    expect(cellSelectionEvents.at(-1)?.selection).toBeNull();
  });

  it("셀 내부 텍스트프레임 라벨의 상위 선택 화살표(▲)를 클릭하면 표(외부 프레임)가 선택된다", async () => {
    ensureJsdomShims();
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    docEl.data = createTableDocData();
    docEl.editManager!.layoutEditMode = true;
    await docEl.render();

    const manager = docEl.editManager!;
    const cellAFrame = docEl.querySelector("#cell-a-frame") as LayoutFrameElement;
    const outerFrame = docEl.querySelector("#outer-frame") as LayoutFrameElement;
    manager.selectLayout(cellAFrame);
    expect(manager.selectedLayouts).toContain(cellAFrame);

    const parentBtn = cellAFrame.shadowRoot?.querySelector(".parent-btn") as HTMLElement | null;
    expect(parentBtn).not.toBeNull();

    // 실제 클릭 시퀀스(mousedown → click): LayoutSelectionController._onMouseDown이 가로채지 않아야 함
    parentBtn!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, composed: true, button: 0 }));
    parentBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));

    expect(manager.selectedLayouts).toEqual([outerFrame]);
  });

  it("selected와 hovered가 동시에 존재하는 프레임의 .type-label 규칙은 selected(빨간색)가 hovered(파란색)보다 우선한다", async () => {
    ensureJsdomShims();
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    docEl.data = createTableDocData();
    await docEl.render();

    const outsideFrame = docEl.querySelector("#outside-frame") as LayoutFrameElement;
    const styleEl = outsideFrame.shadowRoot?.querySelector("style") as HTMLStyleElement | null;
    expect(styleEl?.sheet).not.toBeNull();
    const cssTexts = Array.from(styleEl!.sheet!.cssRules).map((r) => r.cssText);
    const hoveredIdx = cssTexts.findIndex((t) => t.includes(":host([hovered]) .type-label"));
    const selectedIdx = cssTexts.findIndex((t) => t.includes(":host([selected]) .type-label"));
    expect(hoveredIdx).toBeGreaterThanOrEqual(0);
    expect(selectedIdx).toBeGreaterThan(hoveredIdx);
  });

  it("structureEditor로 행/표 옵션을 변경해도 셀 선택(selectedLayouts, cellSelection)과 텍스트 포커스가 유지된다", async () => {
    ensureJsdomShims();
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    docEl.data = createTableDocData();

    const manager = docEl.editManager!;
    const tableEl = docEl.querySelector("x-layout-table") as LayoutTableElement;
    const firstTd = tableEl.querySelector("x-layout-td") as LayoutTableCellElement;
    const cellAFrame = docEl.querySelector("#cell-a-frame") as LayoutFrameElement;
    const cellATextFrame = cellAFrame.querySelector("x-layout-text-frame")!;

    // 1. 셀 블록 선택 상태에서 행/표 옵션 변경
    await docEl.render();
    tableEl.keyboardController!.selectCell(firstTd);
    expect(manager.selectedLayouts).toContain(cellAFrame);
    expect(tableEl.keyboardController!.selection).not.toBeNull();

    tableEl.structureEditor!.setRowOptions([0], { heightMode: "at-least" });
    await docEl.render();
    tableEl.structureEditor!.setTableOptions({ headerRowCount: 1 });
    await docEl.render();

    expect(manager.selectedLayouts).toContain(cellAFrame);
    expect(cellAFrame.hasAttribute("selected")).toBe(true);
    expect(tableEl.keyboardController!.selection).not.toBeNull();

    // 2. 텍스트 편집 포커스 상태에서 행/표 옵션 변경
    tableEl.keyboardController!.selection = null;
    manager.focusTextFrame(cellATextFrame as never);
    await docEl.render();
    expect(manager.focusedTextFrame).toBe(cellATextFrame);
    expect(manager.selectedLayouts).toContain(cellAFrame);

    (docEl.querySelector("x-layout-page") as unknown as { model?: { ensureCommitted?: () => void } }).model?.ensureCommitted?.();
    tableEl.structureEditor!.setRowOptions([0], { keepWithNext: true });
    expect(manager.focusedTextFrame).toBe(cellATextFrame);
    expect(manager.selectedLayouts).toContain(cellAFrame);
  });

  it("links at-least row minimum height with layout-mode pointer and keyboard resize", async () => {
    ensureJsdomShims();
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    const data = createTableDocData();
    const outerFrame = data.pages?.[0]?.children?.[0] as { children: { children: unknown[] } };
    const firstRow = outerFrame.children.children[0] as Record<string, unknown>;
    outerFrame.children.children.push({
      ...structuredClone(firstRow),
      children: (firstRow.children as Array<Record<string, unknown>>).map((td, idx) => ({
        ...structuredClone(td),
        children: [
          {
            id: `cell-r2-${idx}`,
            type: "frame",
            left: 0,
            top: 0,
            width: 1,
            height: 1,
            position: "static",
            zIndex: 1,
            children: { type: "text-frame", content: `B${idx + 1}` },
          },
        ],
      })),
    });
    docEl.data = data;
    docEl.editManager!.layoutEditMode = true;
    await docEl.render();

    const manager = docEl.editManager!;
    const tableEl = docEl.querySelector("x-layout-table") as LayoutTableElement;
    const firstTd = tableEl.querySelector("x-layout-td") as LayoutTableCellElement;

    // 1. 마지막 행을 at-least로 전환하면 마지막 행 하단 핸들(h-2)이 생성된다
    (docEl.querySelector("x-layout-page") as unknown as { model?: { ensureCommitted?: () => void } }).model?.ensureCommitted?.();
    tableEl.structureEditor!.setRowOptions([0, 1], { heightMode: "at-least", maxHeight: 35 });
    await tableEl.render();
    const lastHandle = tableEl.shadowRoot?.querySelector('[data-handle="h-2"]');
    expect(lastHandle).not.toBeNull();

    // 2. 포인터 리사이즈 시 콘텐츠 최소 높이 이하로 축소하면 기존 minHeight가 상향 오염되지 않는다
    const bounds = tableEl.engine!.getRowResizeBounds(0);
    const startConfigured = tableEl.items[0]._rawData().height;
    (tableEl as unknown as {
      _resizeState: unknown;
      _applyRowResize(row: number, deltaMm: number): void;
    })._resizeState = {
      isResizing: true,
      handle: "h-1",
      moved: true,
      startMouseX: 0,
      startMouseY: 0,
      startColWidths: [...tableEl.engine!.gridResolution!.colWidths],
      startRowHeights: [...tableEl.engine!.gridResolution!.rowHeights],
      startConfiguredRowHeights: tableEl.items.map((e) => e._rawData().height),
      lastClientX: 0,
      lastClientY: 0,
      rafId: null,
    };

    // 크게 줄여도 contentMinHeight 이하로 내려가지 않고, startConfigured와 contentMinHeight 중 작은 값으로 클램프됨
    (tableEl as unknown as { _applyRowResize(row: number, deltaMm: number): void })._applyRowResize(1, -50);
    expect(tableEl.items[0]._rawData().height).toBe(
      Math.min(startConfigured, bounds.contentMinHeight),
    );

    // maxHeight(35mm)를 초과하여 늘려도 35mm로 상한 클램프됨
    (tableEl as unknown as { _applyRowResize(row: number, deltaMm: number): void })._applyRowResize(1, 50);
    expect(tableEl.items[0]._rawData().height).toBe(35);
    (tableEl as unknown as { _resizeState: unknown })._resizeState = null;

    // 3. 키보드 리사이즈(Alt+Down) 시 at-least 행은 아래 행 높이를 빼앗지 않고 독립 확장된다
    tableEl.structureEditor!.setRowOptions([0], { height: 10, maxHeight: 0 });
    await docEl.render();
    const row1Before = tableEl.items[1]._rawData().height;
    tableEl.keyboardController!.selectCell(firstTd);
    tableEl.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true, composed: true }),
    );
    expect(tableEl.items[0]._rawData().height).toBeGreaterThan(10);
    expect(tableEl.items[1]._rawData().height).toBe(row1Before);
    expect(manager.layoutEditMode).toBe(true);
  });

  it("셀 선택 모드 + 텍스트 편집 모드에서 Enter를 누르면 셀 선택이 해제되고 빨간콩(focus) 셀의 textFrame에 포커스된다", async () => {
    ensureJsdomShims();
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    docEl.data = createTableDocData();
    docEl.editManager!.layoutEditMode = true;
    docEl.editManager!.textEditMode = true;
    await docEl.render();

    const manager = docEl.editManager!;
    const tableEl = docEl.querySelector("x-layout-table") as LayoutTableElement;
    const cellAFrame = docEl.querySelector("#cell-a-frame") as LayoutFrameElement;
    const cellBFrame = docEl.querySelector("#cell-b-frame") as LayoutFrameElement;
    const cellATextFrame = cellAFrame.querySelector("x-layout-text-frame")!;
    const cellBTextFrame = cellBFrame.querySelector("x-layout-text-frame")!;

    // 1. 단일 셀 선택 + textEditMode -> Enter로 셀 선택 해제 & A1 textFrame 포커스
    const firstTd = tableEl.querySelector("x-layout-td") as LayoutTableCellElement;
    tableEl.keyboardController!.selectCell(firstTd);
    expect(tableEl.keyboardController!.selection).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(tableEl.keyboardController!.selection).toBeNull();
    expect(manager.focusedTextFrame).toBe(cellATextFrame);

    // 2. 멀티 셀 선택(anchor: A1, focus/빨간콩: A2) -> Enter로 A2(빨간콩 셀) textFrame 포커스
    manager.blurTextFrame();
    (tableEl.keyboardController as unknown as {
      _updateSelection(sel: { mode: "range"; anchor: { row: number; col: number }; focus: { row: number; col: number }; selectMode: "cell" }): void;
    })._updateSelection({
      mode: "range",
      anchor: { row: 0, col: 0 },
      focus: { row: 0, col: 1 },
      selectMode: "cell",
    });
    expect(tableEl.keyboardController!.selection?.mode).toBe("range");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(tableEl.keyboardController!.selection).toBeNull();
    expect(manager.focusedTextFrame).toBe(cellBTextFrame);

    // 3. 외부 input에서 Enter 입력 시 셀 선택을 가로채지 않는다
    manager.blurTextFrame();
    tableEl.keyboardController!.selectCell(firstTd);
    const externalInput = document.createElement("input");
    document.body.appendChild(externalInput);
    externalInput.focus();
    const enterEvent = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    externalInput.dispatchEvent(enterEvent);
    expect(enterEvent.defaultPrevented).toBe(false);
    expect(tableEl.keyboardController!.selection).not.toBeNull();
    externalInput.remove();
  });

  it("at-least로 자동 확장된 표를 선택하거나 이동(left/top 변경)해도 확장된 행 높이가 줄어들지 않는다", async () => {
    ensureJsdomShims();
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    const data = createTableDocData();
    const outerFrameData = data.pages![0]!.children![0] as {
      position?: string;
      width?: number;
      autoHeight?: boolean;
      children: { children: Array<{ height: number; heightMode?: string; children: Array<{ children: Array<{ children: { content: string } }> }> }> };
    };
    outerFrameData.position = "absolute";
    outerFrameData.width = 100;
    outerFrameData.autoHeight = true;
    outerFrameData.children.children[0]!.height = 8;
    outerFrameData.children.children[0]!.heightMode = "at-least";
    outerFrameData.children.children[0]!.children[0]!.children[0]!.children.content =
      "Line 1\nLine 2\nLine 3\nLine 4\nLine 5";
    docEl.data = data;
    docEl.editManager!.layoutEditMode = true;
    await docEl.render();

    const manager = docEl.editManager!;
    const outerFrame = docEl.querySelector("#outer-frame") as LayoutFrameElement;
    const tableEl = docEl.querySelector("x-layout-table") as LayoutTableElement;

    const initialRowH = tableEl.engine!.gridResolution!.rowHeights[0]!;
    expect(initialRowH).toBeGreaterThan(15);
    expect(tableEl.items[0]!.height).toBeCloseTo(initialRowH, 4);

    // 1. 표 선택
    manager.selectLayout(outerFrame);
    expect(tableEl.engine!.gridResolution!.rowHeights[0]).toBeCloseTo(initialRowH, 4);
    expect(tableEl.items[0]!.height).toBeCloseTo(initialRowH, 4);

    // 2. 표 이동 (left/top 변경 → outerFrame.layout() → _rebuildChildEngines())
    outerFrame.left = 20;
    outerFrame.top = 20;
    await outerFrame.render();
    expect(tableEl.engine!.gridResolution!.rowHeights[0]).toBeCloseTo(initialRowH, 4);
    expect(tableEl.items[0]!.height).toBeCloseTo(initialRowH, 4);
    expect(outerFrame.engine!.absHeight).toBeGreaterThanOrEqual(initialRowH);

    // 3. 레이아웃 편집 모드에서 표(외부 프레임)의 높이를 직접 조정하면 autoHeight 고정이 해제되고 새 높이가 적용됨
    outerFrame.height = 55;
    await outerFrame.render();
    expect(outerFrame.autoHeight).toBe(false);
    expect(outerFrame.engine!.absHeight).toBeCloseTo(55, 4);

    // 4. InDesign 표준: 프레임을 표보다 작게 줄이면 행 높이는 유지되고 Overset 상태 + out-port overset이 표시됨
    manager.selectLayout(outerFrame);
    outerFrame.height = 12;
    await outerFrame.render();
    expect(tableEl.engine!.gridResolution!.rowHeights[0]).toBeCloseTo(initialRowH, 4);
    expect(tableEl.engine!.isOverset).toBe(true);
    expect(tableEl.getAttribute("data-overset")).toBe("true");
    const outPort = outerFrame.shadowRoot?.querySelector('[data-port-kind="out"]');
    expect(outPort?.getAttribute("data-port-state")).toBe("overset");
  });

  it("insertRowBelow는 기존 at-least 행의 최소 높이를 확장 높이로 오염시키지 않고 heightMode를 승계한다", async () => {
    ensureJsdomShims();
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    const data = createTableDocData();
    const outerFrameData = data.pages![0]!.children![0] as {
      position?: string;
      width?: number;
      children: { children: Array<{ height: number; heightMode?: string; children: Array<{ children: Array<{ children: { content: string } }> }> }> };
    };
    outerFrameData.position = "absolute";
    outerFrameData.width = 100;
    outerFrameData.children.children[0]!.height = 8;
    outerFrameData.children.children[0]!.heightMode = "at-least";
    outerFrameData.children.children[0]!.children[0]!.children[0]!.children.content =
      "Line 1\nLine 2\nLine 3\nLine 4";
    docEl.data = data;
    await docEl.render();

    const tableEl = docEl.querySelector("x-layout-table") as LayoutTableElement;
    const firstTd = tableEl.querySelector("x-layout-td") as LayoutTableCellElement;
    const initialRowH = tableEl.engine!.gridResolution!.rowHeights[0]!;
    expect(initialRowH).toBeGreaterThan(15);

    (docEl.querySelector("x-layout-page") as unknown as { model?: { ensureCommitted?: () => void } }).model?.ensureCommitted?.();
    tableEl.keyboardController!.selectCell(firstTd);
    tableEl.structureEditor!.insertRowBelow();
    await docEl.render();

    expect(tableEl.items.length).toBe(2);
    expect(tableEl.items[0]!._rawData().height).toBe(8);
    expect(tableEl.items[1]!._rawData().heightMode).toBe("at-least");
  });

  it("notifyTextChange 및 레이아웃 모드 스타일 변경 시 at-least 행·autoHeight 프레임·겹친 텍스트 프레임이 연동 갱신된다", async () => {
    ensureJsdomShims();
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    const data = createTableDocData();
    const outerFrameData = data.pages![0]!.children![0] as {
      position?: string;
      left?: number;
      top?: number;
      width?: number;
      height?: number;
      autoHeight?: boolean;
      zIndex?: number;
      children: { children: Array<{ height: number; heightMode?: string }> };
    };
    outerFrameData.position = "absolute";
    outerFrameData.left = 10;
    outerFrameData.top = 10;
    outerFrameData.width = 80;
    outerFrameData.height = 10;
    outerFrameData.autoHeight = true;
    outerFrameData.zIndex = 2;
    outerFrameData.children.children[0]!.height = 8;
    outerFrameData.children.children[0]!.heightMode = "at-least";

    const outsideFrameData = data.pages![0]!.children![1] as {
      position?: string;
      left?: number;
      top?: number;
      width?: number;
      height?: number;
      zIndex?: number;
      children?: { type: string; content: string };
    };
    outsideFrameData.position = "absolute";
    outsideFrameData.left = 10;
    outsideFrameData.top = 10;
    outsideFrameData.width = 100;
    outsideFrameData.height = 60;
    outsideFrameData.zIndex = 1;
    outsideFrameData.children = { type: "text-frame", content: "Sibling text wrapping around table" };

    docEl.data = data;
    docEl.editManager!.layoutEditMode = true;
    await docEl.render();

    const manager = docEl.editManager!;
    const outerFrame = docEl.querySelector("#outer-frame") as LayoutFrameElement;
    const cellAFrame = docEl.querySelector("#cell-a-frame") as LayoutFrameElement;
    const cellATextFrame = cellAFrame.querySelector("x-layout-text-frame") as unknown as {
      content: string;
    };
    const outsideFrame = docEl.querySelector("#outside-frame") as LayoutFrameElement;

    const absHeightBefore = outerFrame.engine!.absHeight;

    // 1. 외부 텍스트 주입(PlaceGun/Find-Replace 경로) → notifyTextChange
    cellATextFrame.content = "Line 1\nLine 2\nLine 3\nLine 4\nLine 5";
    manager.notifyTextChange(cellATextFrame as never);
    expect(outerFrame.engine!.absHeight).toBeGreaterThan(absHeightBefore + 10);
    expect(outsideFrame.engine!.overlayElements.map((e) => e.data.id)).toContain("outer-frame");

    // 2. 레이아웃 선택 상태에서 스타일 변경(fontSize 확대) → 추가 확장
    const absHeightAfterText = outerFrame.engine!.absHeight;
    manager.selectLayout(cellAFrame);
    manager.applyTextStyle({ fontSize: 8 }, {});
    expect(outerFrame.engine!.absHeight).toBeGreaterThan(absHeightAfterText);
  });

  it("일부 행만 at-least여도 마지막 행 하단 핸들(h-N)이 생성되어 마지막 행을 독립 리사이즈할 수 있다", async () => {
    ensureJsdomShims();
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    const data = createTableDocData();
    const outerFrameData = data.pages![0]!.children![0] as {
      position?: string;
      width?: number;
      height?: number;
      children: { children: Array<Record<string, unknown>> };
    };
    outerFrameData.position = "absolute";
    outerFrameData.width = 100;
    outerFrameData.height = 80;
    const firstRow = outerFrameData.children.children[0]!;
    firstRow.height = 10;
    firstRow.heightMode = "at-least";
    // 2번째(마지막) 행은 exact 모드
    outerFrameData.children.children.push({
      type: "tr",
      height: 15,
      children: [
        { type: "td", children: [] },
        { type: "td", children: [] },
      ],
    });
    docEl.data = data;
    docEl.editManager!.layoutEditMode = true;
    await docEl.render();

    const tableEl = docEl.querySelector("x-layout-table") as LayoutTableElement;
    const lastHandle = tableEl.shadowRoot?.querySelector('[data-handle="h-2"]');
    expect(lastHandle).not.toBeNull();

    (tableEl as unknown as {
      _resizeState: unknown;
      _applyRowResize(row: number, deltaMm: number): void;
    })._resizeState = {
      isResizing: true,
      handle: "h-2",
      moved: true,
      startMouseX: 0,
      startMouseY: 0,
      startColWidths: [...tableEl.engine!.gridResolution!.colWidths],
      startRowHeights: [...tableEl.engine!.gridResolution!.rowHeights],
      startConfiguredRowHeights: tableEl.items.map((e) => e._rawData().height),
      lastClientX: 0,
      lastClientY: 0,
      rafId: null,
    };

    (tableEl as unknown as { _applyRowResize(row: number, deltaMm: number): void })._applyRowResize(2, 12);
    expect(tableEl.items[1]!._rawData().height).toBeCloseTo(27, 4);
    expect(tableEl.items[0]!._rawData().height).toBe(10);
    (tableEl as unknown as { _resizeState: unknown })._resizeState = null;

    // 키보드 리사이즈(Alt+Down)도 2번째(exact) 행에서 1번째(at-least) 행 높이를 빼앗지 않고 독립 확장됨
    const secondTd = tableEl.querySelectorAll("x-layout-td")[2] as LayoutTableCellElement;
    tableEl.keyboardController!.selectCell(secondTd);
    tableEl.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true, composed: true }),
    );
    expect(tableEl.items[1]!._rawData().height).toBeGreaterThan(27);
    expect(tableEl.items[0]!._rawData().height).toBe(10);
  });
});
