// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { FontLoader } from "@/resource/font-loader";
import { SelectionRange } from "@/types/edit/selection.type";
import { EditManager } from "./edit-manager";
import { resolvePatchAgainstInherit, spliceParagraphBlocks } from "./run-map";
import type { DocumentData, ParagraphBlockStyle } from "@/types";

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

const setupEditor = (content: string, paragraphStyle?: Record<string, unknown>, paragraphs?: ParagraphBlockStyle[]) => {
  ensureJsdomShims();
  const docEl = new LayoutDocumentElement();
  document.body.appendChild(docEl);
  const docData: DocumentData = {
    id: "doc-edit-list",
    width: 120,
    height: 120,
    columns: 1,
    gap: 0,
    paragraphStyle: { lineGap: 1.25 },
    textStyle: { fontFamily: "sans-serif", fontSize: 4 },
    pages: [
      {
        id: "p1",
        pageNumber: 1,
        width: 120,
        height: 120,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.25 },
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
              ...(paragraphStyle !== undefined && { paragraphStyle }),
              ...(paragraphs !== undefined && { paragraphs }),
            },
          },
        ],
      },
    ],
  };
  docEl.data = docData;
  docEl.layout();
  const manager = new EditManager(docEl);
  const tfEl = docEl.querySelector("#tf1") as unknown as { editController?: unknown };
  manager.focusTextFrame(tfEl as never, { cursorOffset: 0 });
  if (!manager.focusedController && tfEl.editController) {
    (manager as unknown as { _requestFocus: (c: unknown) => void })._requestFocus(tfEl.editController);
  }
  const controller = manager.focusedController!;
  const model = (tfEl as unknown as { model?: import("@/engine/text-frame-engine").TextFrameEngine }).model!;
  return { docEl, manager, controller, model };
};

describe("Phase 4: run-map & TextEditController listStyle edit rules", () => {
  it("strips startAt when cloning listStyle across newline splice", () => {
    const paragraphs: ParagraphBlockStyle[] = [
      {
        paragraphStyle: {
          listStyle: { type: "decimal", level: 0, hierarchical: true, startAt: 5 },
        },
      },
    ];
    const next = spliceParagraphBlocks(paragraphs, "항목", 2, 0, "\n");
    expect(next).toHaveLength(2);
    expect(next![0]!.paragraphStyle?.listStyle?.startAt).toBe(5);
    expect(next![1]!.paragraphStyle?.listStyle).toEqual({
      type: "decimal",
      level: 0,
      hierarchical: true,
    });
  });

  it("detects equivalent listStyle objects in resolvePatchAgainstInherit", () => {
    const patch = {
      listStyle: { type: "decimal", level: 1, markerStyle: { color: "black" } },
    };
    const inherit = {
      listStyle: { type: "decimal", level: 1, markerStyle: { color: "black", fontSize: undefined } },
    };
    const resolved = resolvePatchAgainstInherit(patch, inherit);
    expect(resolved).toEqual({});
  });

  it("exits list on empty-line Enter even when listStyle was inherited from frame paragraphStyle", () => {
    const { docEl, controller, model } = setupEditor("항목1\n", {
      textAlign: "left",
      listStyle: { type: "decimal", indentMm: 6, gapMm: 2 },
    });
    // 커서를 두 번째 빈 줄(offset 4)에 두고 Enter 입력
    controller.setCursor({ textOffset: 4 });
    const ta = (controller as unknown as { _textarea: HTMLTextAreaElement })._textarea;
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    // 1번째 블록은 목록 유지, 2번째 빈 블록은 목록 해제
    expect(model.columnContents[0]![0]!.listMarker?.text).toBe("1.");
    expect(model.columnContents[0]![1]!.listMarker).toBeUndefined();

    docEl.remove();
  });

  it("decrements level or clears listStyle on Backspace at block start", () => {
    const { docEl, controller, model } = setupEditor("첫째\n둘째", undefined, [
      { paragraphStyle: { listStyle: { type: "decimal", level: 0 } } },
      { paragraphStyle: { listStyle: { type: "decimal", level: 1 } } },
    ]);
    const ta = (controller as unknown as { _textarea: HTMLTextAreaElement })._textarea;

    // offset 3 = 두 번째 블록("둘째") 시작 → level 1 → level 0
    controller.setCursor({ textOffset: 3 });
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
    expect(model.paragraphs![1]!.paragraphStyle?.listStyle?.level).toBe(0);
    expect(model.plainText).toBe("첫째\n둘째");

    // 다시 Backspace → level 0 → 목록 해제
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
    expect(model.paragraphs?.[1]?.paragraphStyle?.listStyle).toBeUndefined();
    expect(model.plainText).toBe("첫째\n둘째");

    docEl.remove();
  });

  it("indents selected blocks individually via EditManager.indentList and snaps marker clicks to offset 0", () => {
    const { docEl, manager, controller, model } = setupEditor("가나\n다라", undefined, [
      { paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", level: 0, indentMm: 6, gapMm: 2 } } },
      { paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", level: 1, indentMm: 6, gapMm: 2 } } },
    ]);
    // 마커 영역(x = 1mm < p0.left = 6mm) 클릭 시 첫 글자 offset 0으로 스냅
    const snapOffset = model.getOffsetFromPoint(1, 2);
    expect(snapOffset).toEqual({ textOffset: 0 });

    // 전체 선택 후 indentList(1) → 각 블록의 레벨이 +1 (0→1, 1→2)
    controller.setSelection(new SelectionRange({ textOffset: 0 }, { textOffset: 5 }));
    expect(manager.indentList(1)).toBe(true);
    expect(model.paragraphs![0]!.paragraphStyle?.listStyle?.level).toBe(1);
    expect(model.paragraphs![1]!.paragraphStyle?.listStyle?.level).toBe(2);

    // _applyTextStyle 커서만 있는 상태에서 동일 listStyle 적용 시 중복 오버라이드 미생성 확인
    controller._clearSelection();
    controller.setCursor({ textOffset: 0 });
    model.paragraphStyle = { listStyle: { type: "decimal", level: 1, indentMm: 6, gapMm: 2 } };
    controller._applyTextStyle({}, { listStyle: { type: "decimal", level: 1, indentMm: 6, gapMm: 2 } });
    expect(model.paragraphs?.[0]?.paragraphStyle?.listStyle).toBeUndefined();

    docEl.remove();
  });

  it("places caret after the marker on empty list lines and handles Ctrl/Cmd+] and [ shortcuts", () => {
    const { docEl, controller, model } = setupEditor("", {
      textAlign: "left",
      listStyle: { type: "bullet", indentMm: 6, gapMm: 2 },
    });
    const cursorEl = (controller as unknown as { _cursorEl: { left: number } })._cursorEl;
    const marker = model.columnContents[0]![0]!.listMarker!;
    const ppm = (controller as unknown as { _getMapperPpm: () => number })._getMapperPpm();
    expect(cursorEl.left).toBeCloseTo((marker.x + 6) * ppm, 1);
    expect(cursorEl.left).toBeGreaterThan((marker.x + marker.width) * ppm);

    const ta = (controller as unknown as { _textarea: HTMLTextAreaElement })._textarea;
    ta.dispatchEvent(new KeyboardEvent("keydown", { code: "BracketRight", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(model.paragraphStyle?.listStyle?.level).toBe(1);

    ta.dispatchEvent(new KeyboardEvent("keydown", { code: "BracketLeft", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(model.paragraphStyle?.listStyle?.level).toBe(0);

    docEl.remove();
  });

  it("exits list on empty-line Enter when listStyle is inherited from NamedStyle", () => {
    ensureJsdomShims();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    const docData: DocumentData = {
      id: "doc-named-list",
      width: 120,
      height: 120,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      styles: [
        {
          name: "BulletItem",
          paragraphStyle: { textAlign: "left", listStyle: { type: "bullet", indentMm: 5, gapMm: 2 } },
        },
      ],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 120,
          height: 120,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.25 },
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
                content: "항목\n",
                paragraphs: [
                  { styleName: "BulletItem" },
                  { styleName: "BulletItem" },
                ],
              },
            },
          ],
        },
      ],
    };
    docEl.data = docData;
    docEl.layout();
    const manager = new EditManager(docEl);
    const tfEl = docEl.querySelector("#tf1") as unknown as { editController?: unknown; model?: import("@/engine/text-frame-engine").TextFrameEngine };
    manager.focusTextFrame(tfEl as never, { cursorOffset: 3 });
    if (!manager.focusedController && tfEl.editController) {
      (manager as unknown as { _requestFocus: (c: unknown) => void })._requestFocus(tfEl.editController);
    }
    const controller = manager.focusedController!;
    const ta = (controller as unknown as { _textarea: HTMLTextAreaElement })._textarea;
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    expect(tfEl.model!.columnContents[0]![0]!.listMarker?.text).toBe("•");
    expect(tfEl.model!.columnContents[0]![1]!.listMarker).toBeUndefined();
    expect(tfEl.model!.paragraphs![1]!.paragraphStyle?.listStyle).toEqual({ type: "none" });

    docEl.remove();
  });

  it("restores model.paragraphs when docEl.data is re-injected on Undo snapshot restore", () => {
    const { docEl, manager, controller, model } = setupEditor("항목1\n", undefined, [
      { paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", level: 0 } } },
      { paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", level: 0 } } },
    ]);
    const initialSnapshot = structuredClone(docEl.data);
    controller.setCursor({ textOffset: 4 });
    expect(manager.indentList(1)).toBe(true);
    expect(model.paragraphs?.[1]?.paragraphStyle?.listStyle?.level).toBe(1);

    manager.blurTextFrame();
    docEl.data = initialSnapshot;
    const restoredTf = docEl.querySelector("#tf1") as unknown as { model?: import("@/engine/text-frame-engine").TextFrameEngine };
    expect(restoredTf.model!.paragraphs?.[1]?.paragraphStyle?.listStyle?.level).toBe(0);

    docEl.remove();
  });

  it("preserves { type: 'none' } override when clearing inherited NamedStyle listStyle via applyTextStyle, and omits it when not inherited", () => {
    ensureJsdomShims();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = {
      id: "doc-apply-none",
      width: 120,
      height: 120,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      styles: [
        {
          name: "BulletItem",
          paragraphStyle: { textAlign: "left", listStyle: { type: "bullet", indentMm: 6, gapMm: 2 } },
        },
      ],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 120,
          height: 120,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.25 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "f1",
              position: "absolute",
              left: 0,
              top: 0,
              width: 80,
              height: 40,
              children: {
                type: "text-frame",
                id: "tf1",
                content: "첫째\n둘째",
                paragraphs: [
                  { styleName: "BulletItem" },
                  { styleName: "BulletItem" },
                ],
              },
            },
            {
              type: "frame",
              id: "f2",
              position: "absolute",
              left: 0,
              top: 50,
              width: 80,
              height: 40,
              children: {
                type: "text-frame",
                id: "tf2",
                content: "일반",
                paragraphStyle: { textAlign: "left", listStyle: { type: "bullet" } },
              },
            },
          ],
        },
      ],
    };
    docEl.layout();
    const manager = new EditManager(docEl);
    const tf1 = docEl.querySelector("#tf1") as unknown as { editController?: unknown; model?: import("@/engine/text-frame-engine").TextFrameEngine };
    manager.focusTextFrame(tf1 as never, { cursorOffset: 3 });
    if (!manager.focusedController && tf1.editController) {
      (manager as unknown as { _requestFocus: (c: unknown) => void })._requestFocus(tf1.editController);
    }
    manager.applyTextStyle({}, { listStyle: { type: "none" } });
    expect(tf1.model!.columnContents[0]![0]!.listMarker?.text).toBe("•");
    expect(tf1.model!.columnContents[0]![1]!.listMarker).toBeUndefined();
    expect(tf1.model!.paragraphs![1]!.paragraphStyle?.listStyle).toEqual({ type: "none" });
    docEl.remove();

    const editor2 = setupEditor("일반", { textAlign: "left", listStyle: { type: "bullet" } });
    editor2.manager.applyTextStyle({}, { listStyle: { type: "none" } });
    expect(editor2.model.paragraphStyle?.listStyle).toBeUndefined();
    expect(editor2.model.columnContents[0]![0]!.listMarker).toBeUndefined();

    editor2.docEl.remove();
  });

  it("clears frame-level listStyle when external data injection reverts paragraphStyle to undefined while editing", () => {
    const { docEl, model } = setupEditor("항목", { textAlign: "left", listStyle: { type: "decimal" } });
    const tfEl = docEl.querySelector("#tf1") as unknown as { data: Record<string, unknown> };
    expect(model.paragraphStyle.listStyle).toEqual({ type: "decimal" });

    tfEl.data = {
      type: "text-frame",
      id: "tf1",
      content: "항목",
      paragraphStyle: undefined,
    };
    expect(model.paragraphStyle.listStyle).toBeUndefined();

    docEl.remove();
  });
});
