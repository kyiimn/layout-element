// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/components";
import type { CMYKColorSet } from "@/types";
import { ColorRegistry } from "@/resource/color-registry";
import type { LayoutDocumentElement } from "./document.element";
import type { LayoutFrameElement } from "./frame.element";
import type { LayoutTableCellElement } from "./td.element";
import type { LayoutImageElement } from "./image.element";
import { ensureDomShims } from "./dom-test-shims";

const colorSet: CMYKColorSet = {
  SpotA: {
    kind: "base",
    colorType: "spot",
    colorModel: "cmyk",
    cmyk: { c: 0, m: 255, y: 255, k: 0 },
    spotName: "PANTONE 185 C",
  },
};

/**
 * 색상/프레임/표 셀을 포함한 테스트용 문서 엘리먼트를 마운트한다.
 *
 * @returns 마운트된 LayoutDocumentElement
 * @throws 없음
 */
const mountDocument = async (): Promise<LayoutDocumentElement> => {
  ensureDomShims(null);
  await ColorRegistry.getInstance().init(colorSet);
  const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
  document.body.appendChild(docEl);
  docEl.data = {
    id: "doc-dom",
    width: 120,
    height: 120,
    columns: 1,
    gap: 0,
    paragraphStyle: { lineGap: 1.25 },
    textStyle: { fontFamily: "sans-serif", fontSize: 4 },
    colors: colorSet,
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
            id: "f-dom",
            position: "absolute",
            left: 0,
            top: 0,
            width: 50,
            height: 20,
            backgroundColor: "SpotA",
            children: { type: "text-frame", id: "tf-dom", content: "A" },
          },
          {
            type: "frame",
            id: "f-table-dom",
            position: "absolute",
            left: 0,
            top: 30,
            width: 50,
            height: 20,
            children: {
              type: "table",
              id: "table-dom",
              colWidths: [50],
              children: [{
                type: "tr",
                id: "tr-dom",
                height: 20,
                children: [{
                  type: "td",
                  id: "td-dom",
                  backgroundColor: "SpotA",
                  children: [],
                }],
              }],
            },
          },
        ],
      },
    ],
  };
  docEl.layout();
  return docEl;
};

/**
 * 엘리먼트 shadow root의 호스트 CSSStyleRule 스타일 선언을 반환한다.
 *
 * @param el - 대상 레이아웃 엘리먼트
 * @returns 호스트 스타일 선언 또는 미발견 시 undefined
 * @throws 없음
 */
const hostRuleStyle = (el: HTMLElement): CSSStyleDeclaration | undefined => {
  const styleEl = el.shadowRoot?.querySelector<HTMLStyleElement>("style#__layout_host_style__");
  const rule = styleEl?.sheet?.cssRules[0] as CSSStyleRule | undefined;
  return rule?.style;
};

beforeEach(() => {
  ensureDomShims(null);
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("spot color DOM component regressions", () => {
  it("clears frame background-color when switching from SpotA to [None]", async () => {
    const docEl = await mountDocument();
    const frame = docEl.querySelector("#f-dom") as LayoutFrameElement | null;
    if (!frame) throw new Error("frame element missing");
    const style = hostRuleStyle(frame);
    expect(style).toBeDefined();

    frame.backgroundColor = "SpotA";
    frame.layout();
    expect(style?.backgroundColor).not.toBe("");

    frame.backgroundColor = "[None]";
    frame.layout();
    expect(style?.backgroundColor).toBe("");
    expect(style?.getPropertyValue("background-color")).toBe("");

    frame.borderOverprint = false;
    expect(frame.borderOverprint).toBe(false);
    frame.layout();
    expect(frame._rawData().borderOverprint).toBe(false);
    expect(frame.data.borderOverprint).toBe(false);
  });

  it("clears table cell background-color when switching from SpotA to [None]", async () => {
    const docEl = await mountDocument();
    const td = docEl.querySelector("#td-dom") as LayoutTableCellElement | null;
    if (!td) throw new Error("td element missing");
    const style = hostRuleStyle(td);
    expect(style).toBeDefined();

    td.backgroundColor = "SpotA";
    td.layout();
    expect(style?.backgroundColor).not.toBe("");

    td.backgroundColor = "[None]";
    td.layout();
    expect(style?.backgroundColor).toBe("");
    expect(style?.getPropertyValue("background-color")).toBe("");

    td.diagonalOverprint = false;
    expect(td.diagonalOverprint).toBe(false);
    expect(td._rawData().diagonalOverprint).toBe(false);
  });

  it("normalizes image colorizeTint=100 / colorizeOverprint=false in set data", () => {
    const image = document.createElement("x-layout-image") as LayoutImageElement;
    image.data = {
      type: "image",
      id: "img-dom",
      dpi: 300,
      url: "a.png",
      colorizeColor: "SpotA",
      colorizeTint: 100,
      colorizeOverprint: false,
    };
    expect(image.colorizeTint).toBeUndefined();
    expect(image.colorizeOverprint).toBeUndefined();

    image.data = {
      type: "image",
      id: "img-dom-2",
      dpi: 300,
      url: "a.png",
      colorizeColor: "SpotA",
      colorizeTint: 40,
      colorizeOverprint: true,
    };
    expect(image.colorizeTint).toBe(40);
    expect(image.colorizeOverprint).toBe(true);
  });
});
