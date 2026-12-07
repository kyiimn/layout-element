// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { LayoutFrameElement } from "@/components/layout/frame.element";
import { LayoutTableElement } from "@/components/layout/table.element";
import { LayoutTableCellElement } from "@/components/layout/td.element";
import { FontLoader } from "@/resource/font-loader";
import { ColorRegistry } from "@/resource/color-registry";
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
  const cr = ColorRegistry.getInstance();
  cr.init({ black: { c: 0, m: 0, y: 0, k: 255 } });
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

const createDocData = (): DocumentData => ({
  id: "doc-guide",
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
          id: "table-frame",
          type: "frame",
          left: 10,
          top: 10,
          width: 100,
          height: 30,
          autoHeight: true,
          position: "absolute",
          zIndex: 1,
          children: {
            id: "tbl-1",
            type: "table",
            colWidths: [50, 50],
            borders: {
              h: [
                [{ width: 0.5, color: "black", style: "solid" }, { width: 0.5, color: "black", style: "solid" }],
                [{ width: 0, color: "black", style: "solid" }, { width: 0, color: "black", style: "solid" }],
              ],
              v: [
                [{ width: 0, color: "black", style: "solid" }, { width: 0, color: "black", style: "solid" }, { width: 0, color: "black", style: "solid" }],
              ],
            },
            children: [
              {
                id: "tr-1",
                type: "tr",
                height: 10,
                heightMode: "at-least",
                children: [
                  {
                    id: "td-1",
                    type: "td",
                    children: [
                      {
                        id: "cf-1",
                        type: "frame",
                        left: 0,
                        top: 0,
                        width: 1,
                        height: 1,
                        position: "static",
                        children: {
                          id: "tf-1",
                          type: "text-frame",
                          content: "1줄",
                          column: 1,
                          gap: 0,
                        },
                      },
                    ],
                  },
                  { id: "td-2", type: "td", children: [] },
                ],
              },
            ],
          },
        },
        {
          id: "rect-frame",
          type: "frame",
          left: 120,
          top: 10,
          width: 60,
          height: 40,
          position: "absolute",
          zIndex: 2,
          borderRadius: 4,
          children: [],
        },
      ],
    },
  ],
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("SVG guide and border overlays", () => {
  it("renders table borders and cell guides in SVG overlays and updates cleanly on row auto-grow", async () => {
    ensureJsdomShims();
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    docEl.data = createDocData();
    await docEl.render();

    const manager = docEl.editManager!;
    manager.showPlaceholderBorders = true;

    const tableEl = docEl.querySelector("#tbl-1") as LayoutTableElement;
    const firstTd = docEl.querySelector("#td-1") as LayoutTableCellElement;
    const tf = docEl.querySelector("#tf-1") as HTMLElement & { model: { textContent: string } };

    const tableBorderSvg = tableEl.shadowRoot?.querySelector("svg[data-table-border]") as SVGSVGElement | null;
    expect(tableBorderSvg).not.toBeNull();
    expect(tableBorderSvg?.querySelectorAll("line").length).toBe(2);

    const cellGuideSvg = firstTd.shadowRoot?.querySelector("svg[data-cell-guide]") as SVGSVGElement | null;
    expect(cellGuideSvg).not.toBeNull();
    const initialHeightPx = parseFloat(cellGuideSvg!.getAttribute("viewBox")!.split(" ")[3]!);
    const bottomLineBefore = Array.from(cellGuideSvg!.querySelectorAll("line")).find(
      (l) => l.getAttribute("x1") === "0" && Number(l.getAttribute("y1")) > 1,
    );
    expect(bottomLineBefore).toBeDefined();
    expect(Number(bottomLineBefore!.getAttribute("y1"))).toBeCloseTo(initialHeightPx - 0.5, 4);
    expect(bottomLineBefore!.getAttribute("vector-effect")).toBe("non-scaling-stroke");

    // 실시간 텍스트 확장 트리거
    tf.model.textContent = "1줄\n2줄\n3줄\n4줄\n5줄";
    manager.notifyTextChange(tf as never);

    const grownHeightPx = parseFloat(cellGuideSvg!.getAttribute("viewBox")!.split(" ")[3]!);
    expect(grownHeightPx).toBeGreaterThan(initialHeightPx);

    const bottomLinesAfter = Array.from(cellGuideSvg!.querySelectorAll("line")).filter(
      (l) => l.getAttribute("x1") === "0" && Number(l.getAttribute("y1")) > 1,
    );
    expect(bottomLinesAfter).toHaveLength(1);
    expect(Number(bottomLinesAfter[0]!.getAttribute("y1"))).toBeCloseTo(grownHeightPx - 0.5, 4);
    expect(parseFloat(tableBorderSvg!.style.height)).toBeCloseTo(grownHeightPx, 2);

    // hovered / selected 전환 시 dashed line 대신 solid rect 1개만 유지
    firstTd.setAttribute("hovered", "");
    expect(cellGuideSvg!.querySelectorAll("line")).toHaveLength(0);
    expect(cellGuideSvg!.querySelectorAll("rect")).toHaveLength(1);
    expect(cellGuideSvg!.querySelector("rect")!.getAttribute("stroke")).toBe("#4a90d9");

    firstTd.removeAttribute("hovered");
    expect(cellGuideSvg!.querySelectorAll("rect")).toHaveLength(0);
    expect(cellGuideSvg!.querySelectorAll("line").length).toBeGreaterThan(0);
  });

  it("renders general frame guides/hover/selected in SVG overlay without :host outline rules", async () => {
    ensureJsdomShims();
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    docEl.data = createDocData();
    await docEl.render();

    const manager = docEl.editManager!;
    manager.showPlaceholderBorders = true;

    const rectFrame = docEl.querySelector("#rect-frame") as LayoutFrameElement;
    const styleEl = rectFrame.shadowRoot?.querySelector("style");
    const cssTexts = Array.from(styleEl!.sheet!.cssRules).map((r) => r.cssText);
    expect(cssTexts.some((t) => t.includes(":host([show-placeholder-borders]") && t.includes("outline"))).toBe(false);
    expect(cssTexts.some((t) => t.includes(":host([hovered]) { outline"))).toBe(false);

    const frameGuideSvg = rectFrame.shadowRoot?.querySelector("svg[data-frame-guide]") as SVGSVGElement | null;
    expect(frameGuideSvg).not.toBeNull();
    expect(frameGuideSvg!.style.overflow).toBe("visible");
    // borderRadius > 0 이므로 <path>로 둥근 안내선 렌더링
    const placeholderShape = frameGuideSvg!.firstElementChild!;
    expect(placeholderShape.tagName.toLowerCase()).toBe("path");
    expect(placeholderShape.getAttribute("stroke")).toBe("#aaaaaa");
    expect(placeholderShape.getAttribute("vector-effect")).toBe("non-scaling-stroke");

    // selected 전환 시 빨간 실선으로 교체
    rectFrame.setAttribute("selected", "");
    const selectedShape = frameGuideSvg!.firstElementChild!;
    expect(selectedShape.getAttribute("stroke")).toBe("red");
    expect(selectedShape.getAttribute("stroke-dasharray")).toBeNull();

    // show-placeholder-borders 해제 + 선택 해제 시 안내선 정리
    rectFrame.removeAttribute("selected");
    manager.showPlaceholderBorders = false;
    expect(frameGuideSvg!.children).toHaveLength(0);
  });

  it("applies 8px red overset indicator rule on table when data-overset is true", async () => {
    ensureJsdomShims();
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    const data = createDocData();
    // 고정 높이 프레임(autoHeight: false)으로 설정해 행 확장 시 overset 유도
    const tableFrame = data.pages![0]!.children![0]!;
    tableFrame.autoHeight = false;
    tableFrame.height = 15;
    docEl.data = data;
    await docEl.render();

    const manager = docEl.editManager!;
    const tableEl = docEl.querySelector("#tbl-1") as LayoutTableElement;
    const tf = docEl.querySelector("#tf-1") as HTMLElement & { model: { textContent: string } };
    const styleEl = tableEl.shadowRoot?.querySelector("style");
    const cssTexts = Array.from(styleEl!.sheet!.cssRules).map((r) => r.cssText);
    expect(cssTexts.some((t) => t.includes('[data-overset="true"]') && t.includes("8px") && t.includes("#ff0000"))).toBe(true);

    tf.model.textContent = "1줄\n2줄\n3줄\n4줄\n5줄\n6줄";
    manager.notifyTextChange(tf as never);
    expect(tableEl.getAttribute("data-overset")).toBe("true");
  });
});
