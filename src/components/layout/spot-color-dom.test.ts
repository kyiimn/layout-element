// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/components";
import type { CMYKColorSet, DocumentData, TextInlineStyle } from "@/types";

import { ColorRegistry } from "@/resource/color-registry";
import {
  isTextFillOverprintActive,
  isVisibleColorOverprint,
  resolveCssColorName,
  resolveOptionalCssColor,
  resolveTextFillCssColor,
} from "@/utils/css-color";
import { TableStructureEditor } from "@/edit/table-structure-editor";
import { TextEditController } from "@/edit/text-edit-controller";
import { TextEditCoordinateMapper } from "@/edit/text-edit-coordinate-mapper";
import { EditManager } from "@/edit/edit-manager";
import { renderFootnoteAreasToDom } from "@/utils/note-band-dom";
import { rotationAboutCenterTransform } from "@/engine/affine-transform";
import * as cssColorUtils from "@/utils/css-color";
import type { LayoutDocumentElement } from "./document.element";
import type { LayoutFrameElement } from "./frame.element";
import type { LayoutPageElement } from "./page.element";
import type { LayoutTableCellElement } from "./td.element";
import type { LayoutTextFrameElement } from "./text-frame.element";
import { LayoutImageElement } from "./image.element";
import { LayoutColumnElement } from "./column.element";
import { updateLockupBoxOverlay, type LockupBoxMember } from "@/utils/lockup-box";
import { createSvgRect } from "@/utils/guide-overlay";
import { ensureDomShims } from "./dom-test-shims";

const colorSet: CMYKColorSet = {
  SpotA: {
    kind: "base",
    colorType: "spot",
    colorModel: "cmyk",
    cmyk: { c: 0, m: 255, y: 255, k: 0 },
    spotName: "PANTONE 185 C",
  },
  SpotB: {
    kind: "base",
    colorType: "spot",
    colorModel: "cmyk",
    cmyk: { c: 255, m: 0, y: 0, k: 0 },
    spotName: "PANTONE 300 C",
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

  it("normalizes image set data colorizeTint through shared normalizeTint boundaries", () => {
    const image = document.createElement("x-layout-image") as LayoutImageElement;
    const base = {
      type: "image" as const,
      id: "img-tint-boundaries",
      dpi: 300,
      url: "a.png",
      colorizeColor: "SpotA",
    };
    image.data = { ...base, colorizeTint: 150 };
    expect(image.colorizeTint).toBeUndefined();
    image.data = { ...base, colorizeTint: Number.POSITIVE_INFINITY };
    expect(image.colorizeTint).toBe(0);
    image.data = { ...base, colorizeTint: -5 };
    expect(image.colorizeTint).toBe(0);
    image.data = { ...base, colorizeTint: 45 };
    expect(image.colorizeTint).toBe(45);

    image.colorizeTint = 150;
    expect(image.colorizeTint).toBeUndefined();
    image.colorizeTint = -5;
    expect(image.colorizeTint).toBe(0);
    image.colorizeTint = 100;
    expect(image.colorizeTint).toBeUndefined();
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
    expect(image.colorizeOverprint).toBe(false);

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

  it("normalizes frame set data tint and overprint inputs through the same rules as setters", async () => {
    const docEl = await mountDocument();
    const frame = docEl.querySelector("#f-dom") as LayoutFrameElement | null;
    if (!frame) throw new Error("frame element missing");
    const base = frame.data;

    frame.data = {
      ...base,
      backgroundTint: 150,
      borderTint: 100,
      backgroundOverprint: "true" as unknown as boolean,
      borderOverprint: 1 as unknown as boolean,
    };
    expect(frame.backgroundOverprint).toBeUndefined();
    expect(frame.borderOverprint).toBeUndefined();
    expect(frame.backgroundTint).toBeUndefined();
    expect(frame.borderTint).toBeUndefined();

    frame.data = { ...base, backgroundTint: -10, borderTint: 45, backgroundOverprint: true };
    expect(frame.backgroundTint).toBe(0);
    expect(frame.borderTint).toBe(45);
    expect(frame.backgroundOverprint).toBe(true);

    frame.data = { ...base, backgroundTint: Number.NaN };
    expect(frame.backgroundTint).toBe(0);
  });

  it("normalizes td set data backgroundTint and diagonalTint consistently", async () => {
    const docEl = await mountDocument();
    const td = docEl.querySelector("#td-dom") as LayoutTableCellElement | null;
    if (!td) throw new Error("td element missing");
    const base = td.data;

    td.data = { ...base, backgroundTint: 100, diagonalTint: 150 };
    expect(td.backgroundTint).toBeUndefined();
    expect(td.diagonalTint).toBeUndefined();
    expect(td._rawData().backgroundTint).toBeUndefined();
    expect(td._rawData().diagonalTint).toBeUndefined();

    td.data = { ...base, backgroundTint: -5, diagonalTint: Number.NaN };
    expect(td.backgroundTint).toBe(0);
    expect(td.diagonalTint).toBe(0);

    td.data = { ...base, diagonalTint: 60 };
    expect(td.diagonalTint).toBe(60);
  });

  it("removes stale data-overprint from a reused char span when no overprint remains active", async () => {
    const docEl = await mountDocument();
    const tf = docEl.querySelector("#tf-dom") as
      | (HTMLElement & { renderMode?: "dom" | "canvas"; flushRender?: () => void })
      | null;
    if (!tf) throw new Error("text frame missing");
    tf.renderMode = "dom";
    tf.flushRender?.();
    const column = (tf.querySelector("x-layout-column") ??
      tf.shadowRoot?.querySelector("x-layout-column")) as unknown as {
      _applyInlineOverrides(el: HTMLSpanElement, style: TextInlineStyle | undefined): void;
    } | null;
    if (!column) throw new Error("column element missing");

    const span = document.createElement("span");
    span.setAttribute("data-overprint", "true");
    column._applyInlineOverrides(span, { outline: 0.1, outlineColorOverprint: false });
    expect(span.hasAttribute("data-overprint")).toBe(false);

    const zeroOutlineSpan = document.createElement("span");
    zeroOutlineSpan.setAttribute("data-overprint", "true");
    column._applyInlineOverrides(zeroOutlineSpan, { outline: 0, outlineColorOverprint: false });
    expect(zeroOutlineSpan.hasAttribute("data-overprint")).toBe(false);

    const fillSpan = document.createElement("span");
    fillSpan.setAttribute("data-overprint", "true");
    column._applyInlineOverrides(fillSpan, {
      outline: 0.1,
      outlineColorOverprint: false,
      colorOverprint: true,
    });
    expect(fillSpan.getAttribute("data-overprint")).toBe("true");
  });

  it("evaluates effective outline overprint consistently with and without inline overrides", async () => {
    const docEl = await mountDocument();
    const tf = docEl.querySelector("#tf-dom") as
      | (HTMLElement & { renderMode?: "dom" | "canvas"; flushRender?: () => void })
      | null;
    if (!tf) throw new Error("text frame missing");
    tf.renderMode = "dom";
    tf.flushRender?.();
    const column = (tf.querySelector("x-layout-column") ??
      tf.shadowRoot?.querySelector("x-layout-column")) as unknown as {
      _applyInlineOverrides(el: HTMLSpanElement, style: TextInlineStyle | undefined): void;
    } | null;
    if (!column) throw new Error("column element missing");
    const modelOverride = {
      fontSize: 4,
      declaredTextStyle: {
        outline: 0.05,
        outlineColor: "SpotA",
        outlineColorOverprint: true,
      },
      inheritStyle: {},
      effectiveTextStyle: {
        outline: 0.05,
        outlineColor: "SpotA",
        outlineColorOverprint: true,
      },
    };
    const originalModelDescriptor = Object.getOwnPropertyDescriptor(column, "model");
    Object.defineProperty(column, "model", {
      configurable: true,
      value: modelOverride,
    });
    try {
      const effectiveOnly = document.createElement("span");
      column._applyInlineOverrides(effectiveOnly, undefined);
      expect(effectiveOnly.getAttribute("data-overprint")).toBe("true");

      const fontWeightOnly = document.createElement("span");
      column._applyInlineOverrides(fontWeightOnly, { fontWeight: 700 });
      expect(fontWeightOnly.getAttribute("data-overprint")).toBe("true");

      const zeroOutline = document.createElement("span");
      zeroOutline.setAttribute("data-overprint", "true");
      column._applyInlineOverrides(zeroOutline, { outline: 0 });
      expect(zeroOutline.hasAttribute("data-overprint")).toBe(false);

      const falseOutlineOverprint = document.createElement("span");
      falseOutlineOverprint.setAttribute("data-overprint", "true");
      column._applyInlineOverrides(falseOutlineOverprint, { outlineColorOverprint: false });
      expect(falseOutlineOverprint.hasAttribute("data-overprint")).toBe(false);
    } finally {
      if (originalModelDescriptor) {
        Object.defineProperty(column, "model", originalModelDescriptor);
      } else {
        delete (column as unknown as { model?: unknown }).model;
      }
    }
  });

  it("does not leak inherited fill tint/overprint into an inline color override preview", async () => {
    const docEl = await mountDocument();
    const tf = docEl.querySelector("#tf-dom") as
      | (HTMLElement & { renderMode?: "dom" | "canvas"; flushRender?: () => void })
      | null;
    if (!tf) throw new Error("text frame missing");
    tf.renderMode = "dom";
    tf.flushRender?.();
    const column = (tf.querySelector("x-layout-column") ??
      tf.shadowRoot?.querySelector("x-layout-column")) as unknown as {
      _applyInlineOverrides(el: HTMLSpanElement, style: TextInlineStyle | undefined): void;
    } | null;
    if (!column) throw new Error("column element missing");
    const originalModelDescriptor = Object.getOwnPropertyDescriptor(column, "model");
    Object.defineProperty(column, "model", {
      configurable: true,
      value: {
        fontSize: 4,
        declaredTextStyle: { color: "SpotB" },
        inheritStyle: { color: "SpotA", colorTint: 40, colorOverprint: true },
      },
    });
    try {
      const span = document.createElement("span");
      span.setAttribute("data-overprint", "true");
      column._applyInlineOverrides(span, { color: "SpotB" });
      const expected = document.createElement("span");
      expected.style.color = ColorRegistry.getInstance().getCSSColor("SpotB", 100);
      expect(span.style.color).toBe(expected.style.color);
      expect(span.hasAttribute("data-overprint")).toBe(false);
    } finally {
      if (originalModelDescriptor) {
        Object.defineProperty(column, "model", originalModelDescriptor);
      } else {
        delete (column as unknown as { model?: unknown }).model;
      }
    }
  });

  it("keeps optimistic inline overprint state and fill paint layer boundaries consistent", async () => {
    await mountDocument();
    type OptimisticHarness = {
      _applyOptimisticInlineOverrides(
        span: HTMLSpanElement,
        inlineStyle: TextInlineStyle | undefined,
        model: unknown,
      ): void;
    };
    const callInline = (
      model: unknown,
      inlineStyle: TextInlineStyle | undefined,
      span = document.createElement("span"),
    ): HTMLSpanElement => {
      const controller = Object.create(TextEditController.prototype) as OptimisticHarness;
      Object.defineProperty(controller, "_textFrame", {
        configurable: true,
        value: { model },
      });
      controller._applyOptimisticInlineOverrides(span, inlineStyle, model);
      return span;
    };

    const noInlineColor = callInline(
      {
        fontSize: 4,
        declaredTextStyle: { color: "SpotA", colorOverprint: true },
        inheritStyle: {},
      },
      undefined,
    );
    expect(noInlineColor.getAttribute("data-overprint")).toBe("true");

    const noInlineOutline = callInline(
      {
        fontSize: 4,
        declaredTextStyle: {
          outline: 0.05,
          outlineColor: "SpotA",
          outlineColorOverprint: true,
        },
        inheritStyle: {},
      },
      undefined,
    );
    expect(noInlineOutline.getAttribute("data-overprint")).toBe("true");

    const replacedFill = callInline(
      {
        fontSize: 4,
        declaredTextStyle: {},
        inheritStyle: { color: "SpotA", colorTint: 40, colorOverprint: true },
      },
      { color: "SpotB" },
    );
    const expected = document.createElement("span");
    expected.style.color = ColorRegistry.getInstance().getCSSColor("SpotB", 100);
    expect(replacedFill.style.color).toBe(expected.style.color);
    expect(replacedFill.hasAttribute("data-overprint")).toBe(false);

    const declaredOutline = {
      fontSize: 4,
      declaredTextStyle: {
        outline: 0.05,
        outlineColor: "SpotA",
        outlineColorOverprint: true,
      },
      inheritStyle: {},
    };
    for (const inlineStyle of [{ outline: 0 }, { outlineColorOverprint: false }] as TextInlineStyle[]) {
      const span = document.createElement("span");
      span.setAttribute("data-overprint", "true");
      callInline(declaredOutline, inlineStyle, span);
      expect(span.hasAttribute("data-overprint")).toBe(false);
    }
  });

  it("keeps optimistic decoration paint layer boundaries and forceUnderline behavior", async () => {
    await mountDocument();
    type OptimisticHarness = {
      _applyOptimisticDecorations(
        span: HTMLSpanElement,
        lineMaxFontSize: number,
        inlineStyle: TextInlineStyle | undefined,
        forceUnderline?: boolean,
      ): void;
    };
    const callDecorations = (
      model: unknown,
      inlineStyle: TextInlineStyle | undefined = undefined,
      forceUnderline = false,
    ): HTMLSpanElement => {
      const span = document.createElement("span");
      const controller = Object.create(TextEditController.prototype) as OptimisticHarness;
      Object.defineProperty(controller, "_textFrame", {
        configurable: true,
        value: { model },
      });
      controller._applyOptimisticDecorations(span, 4, inlineStyle, forceUnderline);
      return span;
    };
    const expectedCss: Record<string, string> = {};
    const fillExpected = (name: string, tint: number): string => {
      const key = `${name}:${tint}`;
      if (expectedCss[key] === undefined) {
        const probe = document.createElement("span");
        probe.style.backgroundColor = ColorRegistry.getInstance().getCSSColor(name, tint);
        expectedCss[key] = probe.style.backgroundColor;
      }
      return expectedCss[key]!;
    };
    const decoOf = (span: HTMLSpanElement, kind: "underline" | "breakline"): HTMLDivElement => {
      const deco = span.querySelector<HTMLDivElement>(`div[data-deco-key="opt-${kind}"]`);
      if (deco === null) throw new Error(`Missing optimistic ${kind} decoration`);
      return deco;
    };

    const explicitUnderline = callDecorations({
      fontSize: 4,
      declaredTextStyle: { underlineColor: "SpotB" },
      inheritStyle: {
        underline: true,
        underlineColor: "SpotA",
        underlineColorTint: 40,
        underlineColorOverprint: true,
      },
      effectiveTextStyle: {
        fontSize: 4,
        underline: true,
        underlineColor: "SpotB",
        underlineColorTint: 40,
        underlineColorOverprint: true,
      },
    });
    const underlineDeco = decoOf(explicitUnderline, "underline");
    expect(underlineDeco.style.backgroundColor).toBe(fillExpected("SpotB", 100));
    expect(underlineDeco.hasAttribute("data-overprint")).toBe(false);

    const implicitUnderline = callDecorations({
      fontSize: 4,
      declaredTextStyle: { color: "SpotB", underline: true },
      inheritStyle: {
        color: "SpotA",
        underlineColorTint: 40,
        underlineColorOverprint: true,
      },
      effectiveTextStyle: {
        fontSize: 4,
        color: "SpotB",
        underline: true,
        underlineColorTint: 40,
        underlineColorOverprint: true,
      },
    });
    const implicitDeco = decoOf(implicitUnderline, "underline");
    expect(implicitDeco.style.backgroundColor).toBe(fillExpected("SpotB", 100));
    expect(implicitDeco.hasAttribute("data-overprint")).toBe(false);

    const explicitBreakline = callDecorations({
      fontSize: 4,
      declaredTextStyle: { breaklineColor: "SpotB" },
      inheritStyle: {
        breakline: true,
        breaklineColor: "SpotA",
        breaklineColorTint: 30,
        breaklineColorOverprint: true,
      },
      effectiveTextStyle: {
        fontSize: 4,
        breakline: true,
        breaklineColor: "SpotB",
        breaklineColorTint: 30,
        breaklineColorOverprint: true,
      },
    });
    const breaklineDeco = decoOf(explicitBreakline, "breakline");
    expect(breaklineDeco.style.backgroundColor).toBe(fillExpected("SpotB", 100));
    expect(breaklineDeco.hasAttribute("data-overprint")).toBe(false);

    const forcedUnderline = callDecorations(
      {
        fontSize: 4,
        declaredTextStyle: { color: "SpotA", colorTint: 60, colorOverprint: true },
        inheritStyle: {},
        effectiveTextStyle: {
          fontSize: 4,
          underline: false,
          color: "SpotA",
          colorTint: 60,
          colorOverprint: true,
        },
      },
      undefined,
      true,
    );
    const forcedDeco = decoOf(forcedUnderline, "underline");
    expect(forcedDeco.style.backgroundColor).toBe(fillExpected("SpotA", 60));
    expect(forcedDeco.getAttribute("data-overprint")).toBe("true");
  });

  it("marks canvas composition overlay decorations with data-overprint", async () => {
    await mountDocument();
    type CompositionOverlayHarness = {
      _compositionOverlayEl: HTMLDivElement | null;
      _textInput: { compositionStartOffset: number; compositionData: string };
      _textFrame: {
        engine: {
          data: { parentAbsRect: { absLeft: number; absTop: number } };
          getCompositionMarkerRects: (start: number, length: number) => Array<{
            kind: "underline" | "breakline";
            x: number;
            y: number;
            width: number;
            height: number;
            color: string;
            colorOverprint?: boolean;
          }>;
        };
        model: { isThreadtextFrame: boolean };
      };
      _getMapperPpm(): number;
      _ensureCompositionOverlayEl(): void;
      _renderCompositionOverlay(): void;
    };
    const controller = Object.create(TextEditController.prototype) as CompositionOverlayHarness;
    const overlay = document.createElement("div");
    controller._compositionOverlayEl = overlay;
    controller._textInput = { compositionStartOffset: 0, compositionData: "A" };
    controller._textFrame = {
      engine: {
        data: { parentAbsRect: { absLeft: 0, absTop: 0 } },
        getCompositionMarkerRects: () => [{
          kind: "underline",
          x: 10,
          y: 20,
          width: 30,
          height: 1,
          color: "#ff0000",
          colorOverprint: true,
        }],
      },
      model: { isThreadtextFrame: false },
    };
    controller._getMapperPpm = () => 1;
    controller._ensureCompositionOverlayEl = () => {};
    controller._renderCompositionOverlay();
    const deco = overlay.querySelector<HTMLDivElement>('[data-composition-deco="underline"]');
    expect(deco).not.toBeNull();
    expect(deco?.getAttribute("data-overprint")).toBe("true");
  });

  it("syncs host data-overprint when diagonalOverprint setter toggles", async () => {
    const docEl = await mountDocument();
    const td = docEl.querySelector("#td-dom") as LayoutTableCellElement | null;
    if (!td) throw new Error("td element missing");
    td.backgroundOverprint = undefined;
    td.diagonals = ["tl-br"];
    td.diagonalColor = "SpotA";

    td.diagonalOverprint = true;
    expect(td.getAttribute("data-overprint")).toBe("true");

    td.diagonalOverprint = false;
    expect(td.hasAttribute("data-overprint")).toBe(false);

    // P51 (P1B-07): [None] diagonal suppresses host data-overprint even when diagonalOverprint is true
    td.diagonalColor = "[None]";
    td.diagonalOverprint = true;
    expect(td.hasAttribute("data-overprint")).toBe(false);
  });

  it("P50 matrix E-04 (M-08, L-12): updates implicit outline color on inline fill override and clears webkitTextStroke on [None]", async () => {
    const docEl = await mountDocument();
    const tf = docEl.querySelector("#tf-dom") as
      | (HTMLElement & { renderMode?: "dom" | "canvas"; flushRender?: () => void })
      | null;
    if (!tf) throw new Error("text frame missing");
    tf.renderMode = "dom";
    tf.flushRender?.();
    const column = (tf.querySelector("x-layout-column") ??
      tf.shadowRoot?.querySelector("x-layout-column")) as unknown as {
      _applyInlineOverrides(el: HTMLSpanElement, style: TextInlineStyle | undefined): void;
    } | null;
    if (!column) throw new Error("column element missing");
    const originalModelDescriptor = Object.getOwnPropertyDescriptor(column, "model");
    Object.defineProperty(column, "model", {
      configurable: true,
      value: {
        fontSize: 4,
        declaredTextStyle: { color: "SpotA", outline: 0.1 },
        inheritStyle: {},
      },
    });
    try {
      const span = document.createElement("span");
      column._applyInlineOverrides(span, { color: "SpotB", colorOverprint: true });
      const expected = document.createElement("span");
      expected.style.webkitTextStroke = `0.4mm ${ColorRegistry.getInstance().getCSSColor("SpotB", 100)}`;
      expect(span.style.webkitTextStroke).toBe(expected.style.webkitTextStroke);
      expect(span.getAttribute("data-overprint")).toBe("true");

      column._applyInlineOverrides(span, { outline: 0.1, outlineColor: "[None]" });
      expect(span.style.webkitTextStroke).toBe("");
    } finally {
      if (originalModelDescriptor) {
        Object.defineProperty(column, "model", originalModelDescriptor);
      } else {
        delete (column as unknown as { model?: unknown }).model;
      }
    }
  });

  it("P51.1-T06: uses inherited resolved color for text-frame host data-overprint when own color is absent", async () => {
    const docEl = await mountDocument();
    const tf = docEl.querySelector("#tf-dom") as HTMLElement & {
      model: { inheritStyle: Record<string, unknown>; textStyle: Record<string, unknown> };
      layout(): void;
    };
    expect(tf).toBeTruthy();
    tf.model.textStyle = { colorOverprint: true };
    tf.model.inheritStyle = { ...tf.model.inheritStyle, color: "[None]", colorOverprint: true };
    tf.layout();
    expect(tf.getAttribute("data-overprint")).toBeNull();
  });

  it("P51.1-T07: resolves empty outline color with outlinePaint.tint independently of fill cssColor on canvas", async () => {
    const docEl = await mountDocument();
    await ColorRegistry.getInstance().init({
      ...colorSet,
      "[Black]": {
        kind: "base",
        colorType: "process",
        colorModel: "cmyk",
        systemRole: "black",
        cmyk: { c: 0, m: 0, y: 0, k: 255 },
      },
    });
    const canvas = document.createElement("x-layout-canvas") as unknown as {
      _paintChar: (
        ctx: CanvasRenderingContext2D,
        cmd: unknown,
        engine: unknown,
        colorRegistry: ColorRegistry,
        ppm: number,
        bleedMm: number,
      ) => void;
      _paintMissingGlyphHighlight: () => void;
    };
    canvas._paintMissingGlyphHighlight = () => {};
    const expectedFill = ColorRegistry.getInstance().getCSSColor("[Black]", 50);
    const expectedStroke = ColorRegistry.getInstance().getCSSColor("[Black]", 80);

    const makeCtx = () =>
      ({
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 0,
        lineJoin: "miter",
        font: "",
        save: vi.fn(),
        restore: vi.fn(),
        translate: vi.fn(),
        transform: vi.fn(),
        scale: vi.fn(),
        fillText: vi.fn(),
        strokeText: vi.fn(),
      }) as unknown as CanvasRenderingContext2D;

    const engine = {
      widthRatio: 1,
      _getCharVerticalOffset: () => 0,
      getCharAscentMm: () => 3,
    };

    // Empty fill (tint 50) + empty outline (tint 80): strokeStyle must resolve [Black]@80, not reuse fill [Black]@50
    const ctx1 = makeCtx();
    canvas._paintChar(
      ctx1,
      {
        kind: "char",
        char: "A",
        fontSizeMm: 4,
        lineLeftMm: 0,
        lineTopMm: 0,
        charOffsetMm: 0,
        lineMaxFontSizeMm: 4,
        runStyle: {
          inlineStyle: { color: "", colorTint: 50, outline: 0.1, outlineColor: "", outlineColorTint: 80 },
          textFrame: { textStyle: {}, inheritStyle: {} },
        },
      },
      engine,
      ColorRegistry.getInstance(),
      1,
      0,
    );
    expect(ctx1.fillStyle).toBe(expectedFill);
    expect(ctx1.strokeStyle).toBe(expectedStroke);

    // [None] fill + explicit [Black] outline@80: fillStyle untouched, strokeStyle resolves [Black]@80
    const ctx2 = makeCtx();
    canvas._paintChar(
      ctx2,
      {
        kind: "char",
        char: "A",
        fontSizeMm: 4,
        lineLeftMm: 0,
        lineTopMm: 0,
        charOffsetMm: 0,
        lineMaxFontSizeMm: 4,
        runStyle: {
          inlineStyle: { color: "[None]", colorTint: 100, outline: 0.1, outlineColor: "[Black]", outlineColorTint: 80 },
          textFrame: { textStyle: {}, inheritStyle: {} },
        },
      },
      engine,
      ColorRegistry.getInstance(),
      1,
      0,
    );
    expect(ctx2.fillText).not.toHaveBeenCalled();
    expect(ctx2.strokeStyle).toBe(expectedStroke);
    docEl.remove();
  });

  it("P51.1-T08: guards frame host data-overprint on visible border width and borderStyle", async () => {
    const docEl = await mountDocument();
    const frame = docEl.querySelector("#f-dom") as LayoutFrameElement | null;
    if (!frame) throw new Error("frame element missing");
    frame.backgroundOverprint = undefined;
    frame.borderColor = "SpotA";
    frame.borderOverprint = true;
    frame.borderTopWidth = 0;
    frame.borderBottomWidth = 0;
    frame.borderLeftWidth = 0;
    frame.borderRightWidth = 0;
    frame.layout();
    expect(frame.hasAttribute("data-overprint")).toBe(false);

    frame.borderTopWidth = 1;
    frame.borderStyle = "solid";
    frame.layout();
    expect(frame.getAttribute("data-overprint")).toBe("true");
  });

  it("P52-T09 (C-18): treats whitespace-only textStyle.color as inherited in text-frame host", async () => {
    const docEl = await mountDocument();
    const tf = docEl.querySelector("#tf-dom") as HTMLElement & {
      model: { inheritStyle: Record<string, unknown>; textStyle: Record<string, unknown> };
      layout(): void;
    };
    tf.model.textStyle = { color: "   ", colorOverprint: true };
    tf.model.inheritStyle = { ...tf.model.inheritStyle, color: "[None]", colorOverprint: true };
    tf.layout();
    expect(tf.getAttribute("data-overprint")).toBeNull();
    docEl.remove();
  });

  it("P52-T13 / P52-T14 (C-10, C-11): guards ellipse/rounded/rect borders on borderStyle !== 'none' & [None] and syncs data-overprint", async () => {
    const docEl = await mountDocument();
    const frame = docEl.querySelector("#f-dom") as LayoutFrameElement | null;
    if (!frame) throw new Error("frame element missing");
    frame.backgroundColor = "SpotA";
    frame.backgroundOverprint = true;
    frame.borderColor = "[None]";
    frame.borderOverprint = true;
    frame.borderTopWidth = 1;
    frame.shape = "ellipse";
    frame.layout();
    expect(frame.hasAttribute("border")).toBe(false);
    const ellipses = frame.shadowRoot?.querySelectorAll("svg[data-ellipse-overlay] ellipse") ?? [];
    // bg ellipse (data-overprint="true") + placeholder dashed ellipse (#aaaaaa); no [None] border ellipse
    expect(ellipses.length).toBe(2);
    expect(ellipses[0]?.getAttribute("data-overprint")).toBe("true");
    expect(ellipses[1]?.getAttribute("stroke")).toBe("#aaaaaa");

    frame.borderColor = "SpotB";
    frame.borderOverprint = true;
    frame.borderStyle = "solid";
    frame.layout();
    const ellipsesWithBorder = frame.shadowRoot?.querySelectorAll("svg[data-ellipse-overlay] ellipse") ?? [];
    expect(ellipsesWithBorder.length).toBe(2);
    expect(ellipsesWithBorder[1]?.getAttribute("data-overprint")).toBe("true");

    frame.shape = "rect";
    frame.borderRadius = 4;
    frame.layout();
    const rounded = frame.shadowRoot?.querySelector('div[border="rounded"]');
    expect(rounded?.getAttribute("data-overprint")).toBe("true");

    frame.borderOverprint = false;
    frame.layout();
    expect(rounded?.hasAttribute("data-overprint")).toBe(false);
    docEl.remove();
  });

  it("P52-T16 (C-13): syncs td host data-overprint immediately when diagonals or diagonalColor change", async () => {
    const docEl = await mountDocument();
    const td = docEl.querySelector("#td-dom") as LayoutTableCellElement | null;
    if (!td) throw new Error("td element missing");
    td.backgroundOverprint = undefined;
    td.diagonals = ["tl-br"];
    td.diagonalColor = "SpotA";
    td.diagonalOverprint = true;
    expect(td.getAttribute("data-overprint")).toBe("true");

    td.diagonals = [];
    expect(td.hasAttribute("data-overprint")).toBe(false);

    td.diagonals = ["tl-br"];
    expect(td.getAttribute("data-overprint")).toBe("true");

    td.diagonalColor = "[None]";
    expect(td.hasAttribute("data-overprint")).toBe(false);
    docEl.remove();
  });

  it("P52-T07 / P52.1-T05 (C-02, REG-04): TextFrameEngine.effectiveTextStyle restores DEFAULT colorTint=100 on color override and preserves inherited tint without override", async () => {
    const docEl = await mountDocument();
    const tf = docEl.querySelector("#tf-dom") as unknown as {
      engine: {
        inheritStyle: Record<string, unknown>;
        textStyle: Record<string, unknown>;
        effectiveTextStyle: Record<string, unknown>;
        getEffectiveStyleAt: (offset: number) => Record<string, unknown>;
      };
    };
    tf.engine.inheritStyle = { color: "SpotA", colorTint: 40, colorOverprint: true };
    tf.engine.textStyle = { color: "SpotB" };
    expect(tf.engine.effectiveTextStyle.color).toBe("SpotB");
    expect(tf.engine.effectiveTextStyle.colorTint).toBe(100);
    expect(tf.engine.effectiveTextStyle.colorOverprint).toBeUndefined();
    const at0 = tf.engine.getEffectiveStyleAt(0);
    expect(at0.color).toBe("SpotB");
    expect(at0.colorTint).toBe(100);
    expect(at0.colorOverprint).toBeUndefined();

    // Without color override, inherited colorTint is preserved
    tf.engine.textStyle = {};
    expect(tf.engine.effectiveTextStyle.colorTint).toBe(40);
    docEl.remove();
  });

  it("P52-T08 (C-09): column _applyInlineOverrides resolves empty outlineColor to [Black] matching Canvas", async () => {
    const docEl = await mountDocument();
    await ColorRegistry.getInstance().init({
      ...colorSet,
      "[Black]": {
        kind: "base",
        colorType: "process",
        colorModel: "cmyk",
        systemRole: "black",
        cmyk: { c: 0, m: 0, y: 0, k: 255 },
      },
    });
    const tf = docEl.querySelector("#tf-dom") as
      | (HTMLElement & { renderMode?: "dom" | "canvas"; flushRender?: () => void })
      | null;
    if (!tf) throw new Error("text frame missing");
    tf.renderMode = "dom";
    tf.flushRender?.();
    const column = (tf.querySelector("x-layout-column") ??
      tf.shadowRoot?.querySelector("x-layout-column")) as unknown as {
      _applyInlineOverrides(el: HTMLSpanElement, style: TextInlineStyle | undefined): void;
    } | null;
    if (!column) throw new Error("column element missing");
    const span = document.createElement("span");
    column._applyInlineOverrides(span, { outline: 0.1, outlineColorTint: 80 });
    const expected = document.createElement("span");
    expected.style.webkitTextStroke = `0.4mm ${ColorRegistry.getInstance().getCSSColor("[Black]", 80)}`;
    expect(span.style.webkitTextStroke).toBe(expected.style.webkitTextStroke);
    docEl.remove();
  });

  it("P52.1-T03 / P52.1-T06 (REG-01): table SVG borders use resolvedSegColor for data-overprint on '' and skip [None]", async () => {
    const docEl = await mountDocument();
    await ColorRegistry.getInstance().init({
      ...colorSet,
      "[Black]": {
        kind: "base",
        colorType: "process",
        colorModel: "cmyk",
        systemRole: "black",
        cmyk: { c: 0, m: 0, y: 0, k: 255 },
      },
    });
    const table = docEl.querySelector("#table-dom") as unknown as {
      _gridResolution: { rowCount: number; colCount: number; rowHeights: number[]; colWidths: number[] };
      _renderBorderLayer: (svg: SVGSVGElement, segments: Array<Record<string, unknown>>) => void;
    };
    expect(table).toBeTruthy();
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    table._renderBorderLayer(svg, [
      { direction: "horizontal", lineIndex: 0, x: 0, y: 0, length: 50, width: 1, color: "", tint: 100, overprint: true, style: "solid" },
      { direction: "vertical", lineIndex: 0, x: 0, y: 0, length: 20, width: 1, color: "", tint: 100, overprint: true, style: "solid" },
      { direction: "horizontal", lineIndex: 1, x: 0, y: 20, length: 50, width: 1, color: "[None]", tint: 100, overprint: true, style: "solid" },
    ]);
    const lines = Array.from(svg.querySelectorAll("line"));
    expect(lines.length).toBe(2);
    for (const line of lines) {
      expect(line.getAttribute("data-overprint")).toBe("true");
      expect(line.getAttribute("stroke")).toBe("#000000");
    }
    docEl.remove();
  });

  it("P53-D01 (E-18): syncs data-overprint on 4-div rect borders and suppresses on transparent BrokenMixed", async () => {
    const docEl = await mountDocument();
    await ColorRegistry.getInstance().init({
      ...colorSet,
      BrokenMixed: { kind: "mixed-ink", components: [{ name: "MissingSpot", type: "spot", tint: 50 }] },
    });
    const frame = docEl.querySelector("#f-dom") as LayoutFrameElement | null;
    if (!frame) throw new Error("frame missing");
    frame.backgroundOverprint = undefined;
    frame.borderColor = "SpotB";
    frame.borderOverprint = true;
    frame.borderTopWidth = 1;
    frame.borderStyle = "solid";
    frame.borderRadius = 0;
    frame.layout();
    const topDiv = frame.shadowRoot?.querySelector('div[border="top"]');
    expect(topDiv?.getAttribute("data-overprint")).toBe("true");

    frame.borderOverprint = false;
    frame.layout();
    expect(topDiv?.hasAttribute("data-overprint")).toBe(false);

    frame.borderColor = "BrokenMixed";
    frame.borderOverprint = true;
    frame.layout();
    expect(frame.hasAttribute("data-overprint")).toBe(false);
    docEl.remove();
  });

  it("P53-D04 (E-18): skips 0mm diagonal rendering and suppresses host data-overprint", async () => {
    const docEl = await mountDocument();
    const td = docEl.querySelector("#td-dom") as LayoutTableCellElement | null;
    if (!td) throw new Error("td missing");
    td.backgroundOverprint = undefined;
    td.diagonals = ["tl-br"];
    td.diagonalColor = "SpotA";
    td.diagonalWidth = 0;
    td.diagonalOverprint = true;
    expect(td.hasAttribute("data-overprint")).toBe(false);
    expect(td.shadowRoot?.querySelectorAll(".diagonal").length).toBe(0);

    // P53-D04 (보강): BrokenMixed(transparent) background also suppresses host data-overprint
    await ColorRegistry.getInstance().init({
      ...colorSet,
      BrokenMixed: { kind: "mixed-ink", components: [{ name: "MissingSpot", type: "spot", tint: 50 }] },
    });
    td.backgroundColor = "BrokenMixed";
    td.backgroundOverprint = true;
    td.layout();
    expect(td.hasAttribute("data-overprint")).toBe(false);
    docEl.remove();
  });

  it("P53-D05 (E-18): suppresses data-overprint on table SVG borders resolving to transparent", async () => {
    const docEl = await mountDocument();
    await ColorRegistry.getInstance().init({
      ...colorSet,
      BrokenMixed: { kind: "mixed-ink", components: [{ name: "MissingSpot", type: "spot", tint: 50 }] },
    });
    const table = docEl.querySelector("#table-dom") as unknown as {
      _renderBorderLayer: (svg: SVGSVGElement, segments: Array<Record<string, unknown>>) => void;
    };
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    table._renderBorderLayer(svg, [
      { direction: "horizontal", lineIndex: 0, x: 0, y: 0, length: 50, width: 1, color: "BrokenMixed", tint: 100, overprint: true, style: "solid" },
    ]);
    const line = svg.querySelector("line");
    expect(line).toBeNull();
    docEl.remove();
  });

  it("P53-D02 (E-18): line frame suppresses data-overprint on transparent BrokenMixed and enables on SpotA", async () => {
    const docEl = await mountDocument();
    await ColorRegistry.getInstance().init({
      ...colorSet,
      BrokenMixed: { kind: "mixed-ink", components: [{ name: "MissingSpot", type: "spot", tint: 50 }] },
    });
    const frame = docEl.querySelector("#f-dom") as LayoutFrameElement | null;
    if (!frame) throw new Error("frame missing");
    frame.shape = "line";
    frame.lineStyle = { strokeColor: "BrokenMixed", strokeTint: 150, strokeWidth: 1, strokeOverprint: true };
    frame.layout();
    expect(frame.hasAttribute("data-overprint")).toBe(false);
    const linesBad = Array.from(frame.shadowRoot?.querySelectorAll("svg[data-line-overlay] line") ?? []);
    expect(linesBad.every((l) => !l.hasAttribute("data-overprint"))).toBe(true);

    frame.lineStyle = { strokeColor: "SpotA", strokeWidth: 1, strokeOverprint: true };
    frame.layout();
    expect(frame.getAttribute("data-overprint")).toBe("true");
    docEl.remove();
  });

  it("P53-D03 (E-18): note-band-dom skips 0mm footnote rule and suppresses data-overprint on transparent BrokenMixed", async () => {
    await mountDocument();
    await ColorRegistry.getInstance().init({
      ...colorSet,
      BrokenMixed: { kind: "mixed-ink", components: [{ name: "MissingSpot", type: "spot", tint: 50 }] },
    });
    const host = document.createElement("div");
    renderFootnoteAreasToDom({
      host,
      areas: [
        {
          colLeftMm: 0,
          colWidthMm: 50,
          rule: { xMm: 0, yMm: 0, widthMm: 20, weightMm: 0, style: "solid", colorName: "SpotA", overprint: true },
          blocks: [
            {
              footnoteId: "fn-1",
              yMm: 1,
              heightMm: 5,
              decos: [
                { xMm: 0, yMm: 2, widthMm: 10, heightMm: 1, colorName: "BrokenMixed", colorOverprint: true },
              ],
              glyphs: [
                {
                  char: "A",
                  xMm: 0,
                  yMm: 1,
                  widthMm: 2,
                  inlineStyle: { color: "BrokenMixed", colorOverprint: true },
                },
              ],
            },
          ],
        },
      ] as never,
      originMm: { left: 0, top: 0 },
      datasetAttr: "footnoteArea",
      fnEffText: { fontFamily: "sans-serif", fontSize: 4 },
      glyphTopRelativeToBlock: true,
      blockInteractive: false,
    });
    expect(host.querySelector('[data-footnote-area^="rule"]')).toBeNull();
    expect(host.querySelectorAll('[data-overprint="true"]').length).toBe(0);
  });

  it("P53-D06 (E-18): text-frame _renderColumnRules maps '' to [Black] with data-overprint and suppresses on BrokenMixed", async () => {
    const docEl = await mountDocument();
    await ColorRegistry.getInstance().init({
      ...colorSet,
      "[Black]": { kind: "base", colorType: "process", colorModel: "cmyk", systemRole: "black", cmyk: { c: 0, m: 0, y: 0, k: 255 } },
      BrokenMixed: { kind: "mixed-ink", components: [{ name: "MissingSpot", type: "spot", tint: 50 }] },
    });
    const tf = docEl.querySelector("#tf-dom") as unknown as {
      _model: { computeColumnRuleSegments: () => Array<Record<string, unknown>> };
      _renderColumnRules: () => void;
      _shadowRoot: ShadowRoot;
    };
    const orig = tf._model.computeColumnRuleSegments;
    tf._model.computeColumnRuleSegments = () => [
      { x: 10, y1: 0, y2: 10, width: 1, style: "solid", color: "", tint: 100, overprint: true },
      { x: 20, y1: 0, y2: 10, width: 1, style: "solid", color: "BrokenMixed", tint: 100, overprint: true },
    ];
    try {
      tf._renderColumnRules();
      const lines = Array.from(tf._shadowRoot.querySelectorAll("[data-column-rules] > div"));
      // Patch 55 (WU-P55-12): transparent BrokenMixed rule is skipped; only '' -> [Black] renders with data-overprint
      expect(lines.length).toBe(1);
      expect(lines[0]?.getAttribute("data-overprint")).toBe("true");
    } finally {
      tf._model.computeColumnRuleSegments = orig;
      docEl.remove();
    }
  });

  it("P53-D07 (E-17): column ignores whitespace-only fill/outline colors for data-overprint", async () => {
    const docEl = await mountDocument();
    const tf = docEl.querySelector("#tf-dom") as
      | (HTMLElement & { renderMode?: "dom" | "canvas"; flushRender?: () => void })
      | null;
    if (!tf) throw new Error("text frame missing");
    tf.renderMode = "dom";
    tf.flushRender?.();
    const column = (tf.querySelector("x-layout-column") ??
      tf.shadowRoot?.querySelector("x-layout-column")) as unknown as {
      _applyInlineOverrides(el: HTMLSpanElement, style: TextInlineStyle | undefined): void;
    } | null;
    if (!column) throw new Error("column missing");
    const span = document.createElement("span");
    column._applyInlineOverrides(span, { color: "   ", outlineColor: "   " });
    expect(span.style.color).toBe("");
    expect(span.hasAttribute("data-overprint")).toBe(false);
    docEl.remove();
  });

  it("P53-D08 (E-18, RES-53-01): text-edit-controller clears data-overprint on transparent BrokenMixed and whitespace", async () => {
    await mountDocument();
    await ColorRegistry.getInstance().init({
      ...colorSet,
      BrokenMixed: { kind: "mixed-ink", components: [{ name: "MissingSpot", type: "spot", tint: 50 }] },
    });
    const controller = Object.create(TextEditController.prototype) as {
      _applyOptimisticInlineOverrides(span: HTMLSpanElement, style: TextInlineStyle | undefined, model: unknown): void;
    };
    const span = document.createElement("span");
    span.setAttribute("data-overprint", "true");
    controller._applyOptimisticInlineOverrides(
      span,
      { color: "BrokenMixed", colorOverprint: true },
      { fontSize: 4, declaredTextStyle: {}, inheritStyle: {} },
    );
    expect(span.hasAttribute("data-overprint")).toBe(false);
  });

  it("P55.1-M-F (R55-01): _renderColumnRules preserves explicit seg.overprint/seg.tint when inheriting text color", async () => {
    const docEl = await mountDocument();
    await ColorRegistry.getInstance().init({
      ...colorSet,
      "[Black]": { kind: "base", colorType: "process", colorModel: "cmyk", systemRole: "black", cmyk: { c: 0, m: 0, y: 0, k: 255 } },
      C100: { kind: "base", colorType: "process", colorModel: "cmyk", cmyk: { c: 255, m: 0, y: 0, k: 0 } },
      BrokenMixed: { kind: "mixed-ink", components: [{ name: "MissingSpot", type: "spot", tint: 50 }] },
    });
    const tf = docEl.querySelector("#tf-dom") as unknown as {
      _model: {
        computeColumnRuleSegments: () => Array<Record<string, unknown>>;
      };
      _renderColumnRules: () => void;
      _shadowRoot: ShadowRoot;
    };
    const origSegs = tf._model.computeColumnRuleSegments;
    const origEffDesc = Object.getOwnPropertyDescriptor(tf._model, "effectiveTextStyle");
    try {
      Object.defineProperty(tf._model, "effectiveTextStyle", {
        configurable: true,
        get: () => ({ color: "C100", colorTint: 40, colorOverprint: undefined }),
      });
      tf._model.computeColumnRuleSegments = () => [
        { x: 10, y1: 0, y2: 10, width: 1, style: "solid", color: "", tint: undefined, overprint: true },
      ];
      tf._renderColumnRules();
      let lines = Array.from(tf._shadowRoot.querySelectorAll("[data-column-rules] > div"));
      expect(lines.length).toBe(1);
      expect(lines[0]?.getAttribute("data-overprint")).toBe("true");

      Object.defineProperty(tf._model, "effectiveTextStyle", {
        configurable: true,
        get: () => ({ color: "BrokenMixed", colorTint: 100, colorOverprint: true }),
      });
      tf._renderColumnRules();
      lines = Array.from(tf._shadowRoot.querySelectorAll("[data-column-rules] > div"));
      expect(lines.length).toBe(0);
    } finally {
      tf._model.computeColumnRuleSegments = origSegs;
      if (origEffDesc) Object.defineProperty(tf._model, "effectiveTextStyle", origEffDesc);
      else delete (tf._model as Record<string, unknown>).effectiveTextStyle;
      docEl.remove();
    }
  });

  it("P55.1-M-G (R55-02, R55-04): image colorizeColor/refreshStyleResources safe before layout; IME overlay suppresses data-overprint on BrokenMixed parent", async () => {
    await ColorRegistry.getInstance().init({
      ...colorSet,
      BrokenMixed: { kind: "mixed-ink", components: [{ name: "MissingSpot", type: "spot", tint: 50 }] },
    });
    const img = document.createElement("x-layout-image") as LayoutImageElement;
    // P2C-01: data-overprint requires a visible geometry (non-empty url).
    img.url = "a.png";
    expect(() => {
      img.colorizeOverprint = true;
      img.colorizeColor = "SpotA";
      img.refreshStyleResources();
    }).not.toThrow();
    expect(img.getAttribute("data-overprint")).toBe("true");
    img.colorizeColor = "[None]";
    expect(img.hasAttribute("data-overprint")).toBe(false);

    // R55-04: _renderCompositionOverlay with rect.color === '' and BrokenMixed parent
    const overlayHost = document.createElement("div");
    const fakeController = Object.create(TextEditController.prototype) as {
      _textInput: { compositionStartOffset: number; compositionData: string };
      _getMapperPpm: () => number;
      _textFrame: {
        engine: {
          data: { parentAbsRect: { absLeft: number; absTop: number } };
          getCompositionMarkerRects: () => Array<{ kind: string; x: number; y: number; width: number; height: number; color: string; colorOverprint?: boolean }>;
        };
        model: { isThreadtextFrame: boolean; contentFrom: number; effectiveTextStyle: { color: string; colorTint: number } };
      };
      _compositionOverlayEl: HTMLElement | null;
      _compositionUnderlineApplied: boolean;
      _ensureCompositionOverlayEl: () => void;
      _renderCompositionOverlay: () => void;
    };
    fakeController._textInput = { compositionStartOffset: 0, compositionData: "a" };
    fakeController._getMapperPpm = () => 1;
    fakeController._textFrame = {
      engine: {
        data: { parentAbsRect: { absLeft: 0, absTop: 0 } },
        getCompositionMarkerRects: () => [
          { kind: "underline", x: 0, y: 0, width: 10, height: 1, color: "", colorOverprint: true },
        ],
      },
      model: { isThreadtextFrame: false, contentFrom: 0, effectiveTextStyle: { color: "BrokenMixed", colorTint: 100 } },
    };
    fakeController._compositionOverlayEl = overlayHost;
    fakeController._compositionUnderlineApplied = false;
    fakeController._ensureCompositionOverlayEl = () => {};
    fakeController._renderCompositionOverlay();
    const deco = overlayHost.querySelector("[data-composition-deco]");
    expect(deco).not.toBeNull();
    expect(deco?.hasAttribute("data-overprint")).toBe(false);
  });

  it("P56-M-G (1A-08, 1C-11/12): [Paper] blocks overprint & TableStructureEditor preserves 7 spot cell fields", () => {
    expect(isVisibleColorOverprint("[Paper]", true)).toBe(false);
    expect(isTextFillOverprintActive("[Paper]", true)).toBe(false);

    const fakeEditor = Object.create(TableStructureEditor.prototype) as {
      _createEmptyFrame: () => Record<string, unknown>;
      _cloneCell: (ref: Record<string, unknown>) => Record<string, unknown>;
    };
    fakeEditor._createEmptyFrame = () => ({ id: "f", type: "frame" });
    const cloned = fakeEditor._cloneCell({
      type: "td",
      backgroundColor: "SpotA",
      backgroundTint: 40,
      backgroundOverprint: true,
      diagonals: ["tl-br"],
      diagonalColor: "SpotB",
      diagonalTint: 60,
      diagonalOverprint: true,
      diagonalWidth: 0.5,
    });
    expect(cloned.backgroundTint).toBe(40);
    expect(cloned.backgroundOverprint).toBe(true);
    expect(cloned.diagonals).toEqual(["tl-br"]);
    expect(cloned.diagonalColor).toBe("SpotB");
    expect(cloned.diagonalTint).toBe(60);
    expect(cloned.diagonalOverprint).toBe(true);
    expect(cloned.diagonalWidth).toBe(0.5);
  });

  it("P56-M-H / M-I / M-J (P2B-02, 1C-13, 1C-15, 1C-18, P2B-04): BrokenMixed skip, optimistic outline, diagonalTint overprint, table refreshStyleResources", async () => {
    const docEl = await mountDocument();
    await ColorRegistry.getInstance().init({
      ...colorSet,
      BrokenMixed: { kind: "mixed-ink", components: [{ name: "MissingSpot", type: "spot", tint: 50 }] },
    });

    // 1C-13: _applyOptimisticInlineOverrides sets webkitTextStroke
    const controller = Object.create(TextEditController.prototype) as {
      _textFrame: { model: { effectiveTextStyle: Record<string, unknown>; declaredTextStyle: Record<string, unknown>; inheritStyle: Record<string, unknown>; fontSize: number } };
      _applyOptimisticInlineOverrides(span: HTMLSpanElement, style: TextInlineStyle | undefined, model: unknown): void;
      _applyOptimisticDecorations(span: HTMLSpanElement, style: TextInlineStyle | undefined, model: unknown, lineMaxFontSize: number): void;
    };
    controller._textFrame = {
      model: { effectiveTextStyle: {}, declaredTextStyle: {}, inheritStyle: {}, fontSize: 5 },
    };
    const span = document.createElement("span");
    controller._applyOptimisticInlineOverrides(
      span,
      { outline: 0.1, outlineColor: "SpotA", outlineColorTint: 100 },
      controller._textFrame.model,
    );
    expect(span.style.webkitTextStroke).toContain("0.5mm");

    // 1C-15: _applyOptimisticDecorations empty colorName uses currentColor
    controller._applyOptimisticDecorations(
      span,
      { underline: true, underlineColor: "" },
      controller._textFrame.model,
      5,
    );
    const optDeco = span.querySelector('div[data-deco-key="opt-underline"]') as HTMLDivElement | null;
    expect(optDeco?.style.backgroundColor.toLowerCase()).toBe("currentcolor");

    // 1C-18: td.diagonalTint syncs data-overprint
    const td = document.createElement("x-layout-td") as LayoutTableCellElement;
    td.diagonals = ["tl-br"];
    td.diagonalWidth = 0.5;
    td.diagonalColor = "SpotA";
    td.diagonalOverprint = true;
    td.diagonalTint = 50;
    expect(td.getAttribute("data-overprint")).toBe("true");
    td.diagonalColor = "BrokenMixed";
    td.diagonalTint = 100;
    expect(td.hasAttribute("data-overprint")).toBe(false);

    // P2B-02: note-band-dom skips BrokenMixed transparent decoration
    const noteHost = document.createElement("div");
    renderFootnoteAreasToDom({
      host: noteHost,
      areas: [
        {
          colLeftMm: 0,
          colWidthMm: 50,
          rule: null,
          blocks: [
            {
              yMm: 0,
              decos: [{ xMm: 0, yMm: 0, widthMm: 10, heightMm: 0.2, colorName: "BrokenMixed", colorTint: 100, colorOverprint: true }],
              glyphs: [],
            },
          ],
        },
      ],
      fnEffText: {},
      glyphTopRelativeToBlock: true,
    } as unknown as Parameters<typeof renderFootnoteAreasToDom>[0]);
    expect(noteHost.querySelectorAll("[data-overprint]").length).toBe(0);

    // P2B-04: table exposes refreshStyleResources
    const tbl = document.createElement("x-layout-table") as HTMLElement & { refreshStyleResources?: () => void };
    expect(typeof tbl.refreshStyleResources).toBe("function");
    docEl.remove();
  });

  it("P56.1-M-G (1C-11/12): TableStructureEditor._insertRow copies all 7 spot/diagonal fields and omits undefined", () => {
    const applied: Array<Record<string, unknown>> = [];
    const fakeEditor = Object.create(TableStructureEditor.prototype) as {
      _tableEl: {
        data: Record<string, unknown>;
        gridResolution: { rowCount: number; colCount: number; rowHeights: number[]; placements: Array<Record<string, unknown>> };
      };
      _getFocusRow: () => number;
      _createEmptyFrame: () => Record<string, unknown>;
      _createEmptyCell: () => Record<string, unknown>;
      _applyNewData: (next: Record<string, unknown>) => void;
      _insertRow: (insertIdx: number) => void;
    };
    const row0 = {
      type: "tr",
      children: [
        {
          type: "td",
          colspan: 1,
          rowspan: 1,
          backgroundColor: "SpotA",
          backgroundTint: 35,
          backgroundOverprint: true,
          diagonals: ["tl-br"],
          diagonalColor: "SpotB",
          diagonalTint: 65,
          diagonalOverprint: true,
          diagonalWidth: 0.4,
          children: [],
        },
        {
          type: "td",
          colspan: 1,
          rowspan: 1,
          backgroundColor: "SpotA",
          children: [],
        },
      ],
    };
    fakeEditor._tableEl = {
      data: { id: "t", type: "table", colWidths: [10, 10], rowHeights: [10], children: [row0] },
      gridResolution: {
        rowCount: 1,
        colCount: 2,
        rowHeights: [10],
        placements: [
          { gridRow: 0, gridCol: 0, spanRows: 1, spanCols: 1, cell: row0.children[0] },
          { gridRow: 0, gridCol: 1, spanRows: 1, spanCols: 1, cell: row0.children[1] },
        ],
      },
    };
    fakeEditor._getFocusRow = () => 0;
    fakeEditor._createEmptyFrame = () => ({ id: "f", type: "frame" });
    fakeEditor._createEmptyCell = () => ({ type: "td", children: [{ id: "f", type: "frame" }] });
    fakeEditor._getFocusRow = () => 0;
    fakeEditor._applyNewData = (next) => applied.push(next);
    fakeEditor._insertRow(1);
    const inserted = (applied[0]?.children as Array<{ children: Array<Record<string, unknown>> }>)[1]!.children;
    expect(inserted[0]?.backgroundTint).toBe(35);
    expect(inserted[0]?.backgroundOverprint).toBe(true);
    expect(inserted[0]?.diagonals).toEqual(["tl-br"]);
    expect(inserted[0]?.diagonalColor).toBe("SpotB");
    expect(inserted[0]?.diagonalTint).toBe(65);
    expect(inserted[0]?.diagonalOverprint).toBe(true);
    expect(inserted[0]?.diagonalWidth).toBe(0.4);
    expect("backgroundTint" in inserted[1]!).toBe(false);
    expect("diagonalColor" in inserted[1]!).toBe(false);
  });

  it("P56.1-M-H (R56-03, 1C-01..09): 'default' colors never crash or set host data-overprint on frame/td; column throws on 'default'", async () => {
    const docEl = await mountDocument();
    const frame = docEl.querySelector("#f-dom") as LayoutFrameElement | null;
    if (!frame) throw new Error("frame missing");

    // rect with 'default' bg & border overprint
    frame.shape = "rect";
    frame.backgroundColor = "default";
    frame.backgroundOverprint = true;
    frame.borderColor = "default";
    frame.borderOverprint = true;
    frame.borderTopWidth = 1;
    frame.borderStyle = "solid";
    expect(() => frame.layout()).not.toThrow();
    expect(frame.hasAttribute("data-overprint")).toBe(false);

    // line with 'default' stroke overprint
    frame.shape = "line";
    frame.lineStyle = { strokeColor: "default", strokeWidth: 1, strokeOverprint: true };
    expect(() => frame.layout()).not.toThrow();
    expect(frame.hasAttribute("data-overprint")).toBe(false);

    // P56.1-M-I (P2B-03): resolveLineStyle clamps strokeWidth 0 -> MIN_LINE_STROKE_WIDTH_MM (0.05mm),
    // so visible line stays consistent (SVG line + data-overprint both present); [None] suppresses both.
    frame.lineStyle = { strokeColor: "SpotA", strokeWidth: 0, strokeOverprint: true };
    frame.layout();
    const lineSvg = frame.shadowRoot?.querySelector('svg[data-line-overlay]');
    const visibleLines = lineSvg?.querySelectorAll('line[stroke]:not([stroke="transparent"])').length ?? 0;
    expect(frame.hasAttribute("data-overprint")).toBe(visibleLines > 0);
    frame.lineStyle = { strokeColor: "[None]", strokeWidth: 1, strokeOverprint: true };
    frame.layout();
    expect(frame.hasAttribute("data-overprint")).toBe(false);
    expect(frame.shadowRoot?.querySelectorAll('svg[data-line-overlay] line[stroke]:not([stroke="transparent"])').length ?? 0).toBe(0);

    // td with 'default' bg & diagonal overprint
    const td = docEl.querySelector("x-layout-td") as LayoutTableCellElement | null;
    if (!td) throw new Error("td missing");
    td.backgroundColor = "default";
    td.backgroundOverprint = true;
    td.diagonals = ["tl-br"];
    td.diagonalColor = "default";
    td.diagonalOverprint = true;
    td.diagonalWidth = 0.5;
    expect(() => td.layout()).not.toThrow();
    expect(td.hasAttribute("data-overprint")).toBe(false);

    // column contract: ColorRegistry.getCSSColor('default') still throws
    expect(() => ColorRegistry.getInstance().getCSSColor("default")).toThrow();
    docEl.remove();
  });

  it("P56.1-M-J (R56-05, 1C-20, P2B-04): IME overlay blocks [Paper] overprint; updateStyleResources guards init reject and refreshes table", async () => {
    const docEl = await mountDocument();
    // R56-05: _renderCompositionOverlay checks rect.colorName === '[Paper]'
    const overlayHost = document.createElement("div");
    let testRect = {
      kind: "underline",
      x: 0,
      y: 0,
      width: 10,
      height: 0.2,
      color: "#ffffff",
      colorName: "[Paper]",
      colorTint: 100,
      colorOverprint: true,
    };
    const fakeController = Object.create(TextEditController.prototype) as {
      _textInput: { compositionStartOffset: number; compositionData: string };
      _getMapperPpm: () => number;
      _textFrame: {
        engine: {
          data: { parentAbsRect: { absLeft: number; absTop: number } };
          getCompositionMarkerRects: () => Array<typeof testRect>;
        };
        model: { isThreadtextFrame: boolean; contentFrom: number; effectiveTextStyle: Record<string, unknown> };
      };
      _compositionOverlayEl: HTMLElement | null;
      _compositionUnderlineApplied: boolean;
      _ensureCompositionOverlayEl: () => void;
      _renderCompositionOverlay: () => void;
    };
    fakeController._textInput = { compositionStartOffset: 0, compositionData: "a" };
    fakeController._getMapperPpm = () => 1;
    fakeController._textFrame = {
      engine: {
        data: { parentAbsRect: { absLeft: 0, absTop: 0 } },
        getCompositionMarkerRects: () => [testRect],
      },
      model: { isThreadtextFrame: false, contentFrom: 0, effectiveTextStyle: {} },
    };
    fakeController._compositionOverlayEl = overlayHost;
    fakeController._compositionUnderlineApplied = false;
    fakeController._ensureCompositionOverlayEl = () => {};
    fakeController._renderCompositionOverlay();
    expect(overlayHost.querySelector("[data-composition-deco]")?.hasAttribute("data-overprint")).toBe(false);

    // Same path with SpotA enables data-overprint
    testRect = { ...testRect, color: "#ff0000", colorName: "SpotA" };
    fakeController._renderCompositionOverlay();
    expect(overlayHost.querySelector("[data-composition-deco]")?.getAttribute("data-overprint")).toBe("true");

    // 1C-20 & P2B-04: updateStyleResources swallows init rejection & invokes table.refreshStyleResources()
    const table = docEl.querySelector("#table-dom") as (HTMLElement & { refreshStyleResources: () => void }) | null;
    if (!table) throw new Error("table missing");
    const refreshSpy = vi.spyOn(table, "refreshStyleResources");
    vi.spyOn(ColorRegistry.getInstance(), "init").mockRejectedValueOnce(new Error("boom"));
    expect(() => docEl.updateStyleResources(undefined, colorSet)).not.toThrow();
    await Promise.resolve();
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    docEl.remove();
  });

  it("P57-M-H (P1A-04 / P2B-01): blocks data-overprint on Tint([Paper]) and custom systemRole: paper swatches", () => {
    ColorRegistry.getInstance().init({
      ...colorSet,
      PaperTint: { kind: "tint", parentName: "[Paper]", tint: 50 },
      CustomPaper: {
        kind: "base",
        colorType: "process",
        colorModel: "cmyk",
        systemRole: "paper",
        cmyk: { c: 0, m: 0, y: 0, k: 0 },
      },
      BrokenMixed: { kind: "mixed-ink", components: [] },
    });
    for (const name of ["PaperTint", "CustomPaper", "[Paper]", "[None]", "BrokenMixed"]) {
      expect(isVisibleColorOverprint(name, true)).toBe(false);
      expect(isTextFillOverprintActive(name, true)).toBe(false);
    }
    expect(isVisibleColorOverprint("SpotA", true)).toBe(true);
    expect(isTextFillOverprintActive("SpotA", true)).toBe(true);
  });

  it("P57-M-I (P2B-02, P2B-03, P1C-01, P1C-03): resolveTextFillCssColor handles implicit [Black] tint<100 while preserving default inheritance", () => {
    ColorRegistry.getInstance().init(colorSet);
    const black50 = ColorRegistry.getInstance().getCSSColor("[Black]", 50);
    expect(resolveTextFillCssColor("", 50)).toBe(black50);
    expect(resolveTextFillCssColor("", 100)).toBeUndefined();
    expect(resolveTextFillCssColor("", undefined)).toBeUndefined();
    expect(resolveTextFillCssColor("SpotA", 50)).toBe(ColorRegistry.getInstance().getCSSColor("SpotA", 50));
  });

  it("P57.1-M-A (R57-01, WU-P58-06 / A-04): resolveTextFillCssColor clamps via SSOT (>100 inherits, <0 and non-finite -> 0% white)", () => {
    ColorRegistry.getInstance().init(colorSet);
    const black0 = ColorRegistry.getInstance().getCSSColor("[Black]", 0);
    const black50 = ColorRegistry.getInstance().getCSSColor("[Black]", 50);
    for (const name of ["", "   "]) {
      expect(resolveTextFillCssColor(name, undefined)).toBeUndefined();
      expect(resolveTextFillCssColor(name, Number.NaN)).toBe(black0);
      expect(resolveTextFillCssColor(name, Number.POSITIVE_INFINITY)).toBe(black0);
      expect(resolveTextFillCssColor(name, Number.NEGATIVE_INFINITY)).toBe(black0);
      expect(resolveTextFillCssColor(name, 100)).toBeUndefined();
      expect(resolveTextFillCssColor(name, 150)).toBeUndefined();
      expect(resolveTextFillCssColor(name, -10)).toBe(black0);
      expect(resolveTextFillCssColor(name, 0)).toBe(black0);
      expect(resolveTextFillCssColor(name, 50)).toBe(black50);
    }
  });

  it("P57.1-M-D (R57-04): optimistic decoration hides and suppresses overprint when inheriting [None] or transparent parent", () => {
    ColorRegistry.getInstance().init({
      ...colorSet,
      BrokenMixed: { kind: "mixed-ink", components: [] },
    });
    const runDeco = (parentColor: string): HTMLDivElement | null => {
      const span = document.createElement("span");
      const fakeController = {
        _textFrame: {
          model: {
            effectiveTextStyle: { fontSize: 10, underline: true, underlineColor: "", color: parentColor, colorOverprint: true },
            declaredTextStyle: { fontSize: 10, underline: true, underlineColor: "", color: parentColor, colorOverprint: true },
            inheritStyle: {},
          },
        },
      };
      (TextEditController.prototype as unknown as {
        _applyOptimisticDecorations: (
          this: typeof fakeController,
          span: HTMLSpanElement,
          inlineStyle: TextInlineStyle | undefined,
          lineMaxFontSize: number,
          forceUnderline?: boolean,
        ) => void;
      })._applyOptimisticDecorations.call(fakeController, span, undefined, 10, true);
      return span.querySelector<HTMLDivElement>('div[data-deco-key="opt-underline"]');
    };

    const noneDeco = runDeco("[None]");
    expect(noneDeco?.style.display).toBe("none");
    expect(noneDeco?.hasAttribute("data-overprint")).toBe(false);

    const brokenDeco = runDeco("BrokenMixed");
    expect(brokenDeco?.style.display).toBe("none");
    expect(brokenDeco?.hasAttribute("data-overprint")).toBe(false);

    const blackDeco = runDeco("[Black]");
    expect(blackDeco?.style.display).toBe("");
    expect(blackDeco?.getAttribute("data-overprint")).toBe("true");
  });

  it("P58-M-G (A-04, A-11): resolveCssColorName('default') falls back to [Black] instead of leaking 'default'", () => {
    ColorRegistry.getInstance().init(colorSet);
    const black100 = ColorRegistry.getInstance().getCSSColor("[Black]", 100);
    expect(resolveCssColorName("default")).toBe(black100);
    expect(resolveCssColorName("default")).not.toBe("default");
  });

  it("P58-M-H (C-04, C-05): optimistic outline updates on fill color change without explicit outlineColor and omits transparent footnote rule DOM", () => {
    ColorRegistry.getInstance().init({
      ...colorSet,
      BrokenMixed: { kind: "mixed-ink", components: [] },
    });
    // C-04: outline > 0, no explicit outlineColor, inline color changes to SpotA
    const span = document.createElement("span");
    const fakeController = {
      _textFrame: {
        model: {
          fontSize: 10,
          effectiveTextStyle: { fontSize: 10, outline: 0.1, color: "[Black]" },
          declaredTextStyle: { fontSize: 10, outline: 0.1, color: "[Black]" },
          inheritStyle: {},
        },
      },
    };
    (TextEditController.prototype as unknown as {
      _applyOptimisticInlineOverrides: (
        this: typeof fakeController,
        span: HTMLSpanElement,
        inlineStyle: TextInlineStyle | undefined,
        model: typeof fakeController._textFrame.model,
      ) => void;
    })._applyOptimisticInlineOverrides.call(fakeController, span, { color: "SpotA" }, fakeController._textFrame.model);
    expect(span.style.webkitTextStroke).toContain(ColorRegistry.getInstance().getCSSColor("SpotA"));

    // C-05: transparent (BrokenMixed) footnote rule emits no empty DOM div
    const host = document.createElement("div");
    renderFootnoteAreasToDom({
      host,
      datasetAttr: "footnoteArea",
      areas: [
        {
          colLeftMm: 0,
          colWidthMm: 50,
          rule: {
            xMm: 0,
            yMm: 0,
            widthMm: 20,
            weightMm: 0.5,
            style: "solid",
            colorName: "BrokenMixed",
          },
          blocks: [],
        },
      ] as never,
      fnEffText: { fontSize: 10 },
    });
    expect(host.querySelector("[data-footnote-area='rule-0']")).toBeNull();
  });

  it("P59-M-G (T3-02, T3-04, T3-06): image colorizeTint=0 clears overprint, implicit [Black] outline stays visible, transparent footnote outline omitted", () => {
    ColorRegistry.getInstance().init({
      ...colorSet,
      CyanProc: { kind: "base", colorType: "process", colorModel: "cmyk", cmyk: { c: 255, m: 0, y: 0, k: 0 } },
      NoneTint: { kind: "tint", parentName: "[None]", tint: 50 },
    });
    // T3-02: image.element.ts colorizeTint setter syncs host data-overprint
    const img = document.createElement("x-layout-image") as LayoutImageElement;
    img.url = "a.png";
    img.colorizeColor = "CyanProc";
    img.colorizeOverprint = true;
    img.colorizeTint = 50;
    expect(img.getAttribute("data-overprint")).toBe("true");
    img.colorizeTint = 0;
    expect(img.hasAttribute("data-overprint")).toBe(false);
    img.colorizeTint = 50;
    expect(img.getAttribute("data-overprint")).toBe("true");

    // T3-04: implicit [Black] outline in optimistic inline overrides
    const span = document.createElement("span");
    const fakeController = {
      _textFrame: {
        model: {
          fontSize: 10,
          effectiveTextStyle: { fontSize: 10, outline: 0.05, color: "" },
          declaredTextStyle: { fontSize: 10, outline: 0.05, color: "" },
          inheritStyle: {},
        },
      },
    };
    (TextEditController.prototype as unknown as {
      _applyOptimisticInlineOverrides: (
        this: typeof fakeController,
        span: HTMLSpanElement,
        inlineStyle: TextInlineStyle | undefined,
        model: typeof fakeController._textFrame.model,
      ) => void;
    })._applyOptimisticInlineOverrides.call(fakeController, span, { outline: 0.05 }, fakeController._textFrame.model);
    expect(span.style.webkitTextStroke).toContain(ColorRegistry.getInstance().getCSSColor("[Black]"));

    // T3-06: transparent (Tint([None])) footnote outline omits webkitTextStroke and data-overprint
    ColorRegistry.getInstance().init({
      ...colorSet,
      NoneTint: { kind: "tint", parentName: "[None]", tint: 50 },
    });
    const fnHost = document.createElement("div");
    renderFootnoteAreasToDom({
      host: fnHost,
      datasetAttr: "footnoteArea",
      areas: [
        {
          colLeftMm: 0,
          colWidthMm: 50,
          rule: null,
          blocks: [
            {
              footnoteId: "fn-t306",
              yMm: 0,
              heightMm: 10,
              decos: [],
              glyphs: [
                {
                  char: "A",
                  xMm: 0,
                  yMm: 0,
                  widthMm: 5,
                  fontSizeMm: 10,
                  lineMaxFontSizeMm: 10,
                  inlineStyle: { outline: 0.1, outlineColor: "NoneTint", outlineColorOverprint: true },
                },
              ],
            },
          ],
        },
      ] as never,
      fnEffText: { fontSize: 10 },
    });
    const fnSpan = fnHost.querySelector<HTMLSpanElement>("span");
    expect(fnSpan?.style.webkitTextStroke ?? "").toBe("");
    expect(fnSpan?.hasAttribute("data-overprint")).toBe(false);
  });

  it("P60-M-D (T3-03) & P60-M-J (T3-02): uninitialized ColorRegistry degrades safely in column, text-edit-controller, and note-band-dom", async () => {
    // Force uninitialized registry state via spy (ColorRegistry.ready is a getter)
    const cssSpy = vi.spyOn(ColorRegistry.getInstance(), "getCSSColor").mockImplementation(() => {
      throw new Error("color map is not ready");
    });
    const specSpy = vi.spyOn(ColorRegistry.getInstance(), "getPrintColorSpec").mockImplementation(() => {
      throw new Error("color map is not ready");
    });
    try {
      // P60-M-D: column.element.ts _applyInlineOverrides outline path
      const { LayoutColumnElement } = await import("./column.element");
      const charEl = document.createElement("span");
      const fakeCol = {
        model: { fontSize: 10, effectiveTextStyle: { fontSize: 10, outline: 0.1 }, declaredTextStyle: { fontSize: 10 }, inheritStyle: {} },
      };
      expect(() => {
        (LayoutColumnElement.prototype as unknown as {
          _applyInlineOverrides: (el: HTMLSpanElement, style: TextInlineStyle) => void;
        })._applyInlineOverrides.call(fakeCol, charEl, {
          outline: 0.1,
          outlineColor: "MySpotColor",
          outlineColorOverprint: true,
        });
      }).not.toThrow();
      expect(charEl.style.webkitTextStroke).toBe("");
      expect(charEl.hasAttribute("data-overprint")).toBe(false);

      // P60-M-J: text-edit-controller.ts _applyOptimisticInlineOverrides
      const tecSpan = document.createElement("span");
      const fakeTec = {
        _textFrame: { model: { fontSize: 10, effectiveTextStyle: { fontSize: 10 }, declaredTextStyle: { fontSize: 10 }, inheritStyle: {} } },
      };
      (TextEditController.prototype as unknown as {
        _applyOptimisticInlineOverrides: (
          this: typeof fakeTec,
          span: HTMLSpanElement,
          inlineStyle: TextInlineStyle | undefined,
          model: typeof fakeTec._textFrame.model,
        ) => void;
      })._applyOptimisticInlineOverrides.call(
        fakeTec,
        tecSpan,
        { outline: 0.1, outlineColor: "MySpotColor", outlineColorOverprint: true },
        fakeTec._textFrame.model,
      );
      expect(tecSpan.style.webkitTextStroke).not.toContain("MySpotColor");
      expect(tecSpan.hasAttribute("data-overprint")).toBe(false);

      // P60-M-J: note-band-dom.ts renderFootnoteAreasToDom
      const fnHost = document.createElement("div");
      renderFootnoteAreasToDom({
        host: fnHost,
        datasetAttr: "footnoteArea",
        areas: [
          {
            colLeftMm: 0,
            colWidthMm: 50,
            rule: null,
            blocks: [
              {
                footnoteId: "fn-p60j",
                yMm: 0,
                heightMm: 10,
                decos: [],
                glyphs: [
                  {
                    char: "A",
                    xMm: 0,
                    yMm: 0,
                    widthMm: 5,
                    fontSizeMm: 10,
                    lineMaxFontSizeMm: 10,
                    inlineStyle: { outline: 0.1, outlineColor: "MySpotColor", outlineColorOverprint: true },
                  },
                ],
              },
            ],
          },
        ] as never,
        fnEffText: { fontSize: 10 },
      });
      const fnSpan = fnHost.querySelector<HTMLSpanElement>("span");
      expect(fnSpan?.style.webkitTextStroke ?? "").not.toContain("MySpotColor");
      expect(fnSpan?.hasAttribute("data-overprint")).toBe(false);
    } finally {
      cssSpy.mockRestore();
      specSpy.mockRestore();
      ColorRegistry.getInstance().init(colorSet);
    }
  });

  it("P60-M-E (T1-03) & P60-M-F (T1-04): optional inkManager overprint context and default tint=0 parity", () => {
    const zeroSpot = {
      kind: "base" as const,
      colorType: "spot" as const,
      colorModel: "cmyk" as const,
      cmyk: { c: 0, m: 0, y: 0, k: 0 },
      spotName: "ZeroSpot",
    };
    ColorRegistry.getInstance().init({ ...colorSet, ZeroSpot: zeroSpot });

    // P60-M-E: opt-in inkManager convertToProcess -> (0,0,0,0) process disables overprint
    const inkManager = { inks: { ZeroSpot: { convertToProcess: true } } };
    expect(isVisibleColorOverprint("ZeroSpot", true, "#ffffff", 100)).toBe(true);
    expect(
      isVisibleColorOverprint("ZeroSpot", true, "#ffffff", 100, { inkManager, applyInkManagerOverrides: true }),
    ).toBe(false);
    expect(isTextFillOverprintActive("ZeroSpot", true, "#ffffff", 100)).toBe(true);
    expect(
      isTextFillOverprintActive("ZeroSpot", true, "#ffffff", 100, { inkManager, applyInkManagerOverrides: true }),
    ).toBe(false);

    // P60-M-F: "default" with tint=0 disables overprint; tint=50 / undefined keeps existing contract
    expect(isVisibleColorOverprint("default", true, "#000000", 0)).toBe(false);
    expect(isTextFillOverprintActive("default", true, "#000000", 0)).toBe(false);
    expect(isVisibleColorOverprint("default", true, "#000000", 50)).toBe(true);
    expect(isVisibleColorOverprint("default", true, "#000000", undefined)).toBe(true);
    expect(isTextFillOverprintActive("default", true, "#000000", 50)).toBe(true);
    expect(isTextFillOverprintActive("default", true, "#000000", undefined)).toBe(true);
  });

  it("P60-M-K (T3-04): disconnected td background setters and image colorizeOverprint sync data-overprint", () => {
    ColorRegistry.getInstance().init({
      ...colorSet,
      CyanProc: { kind: "base", colorType: "process", colorModel: "cmyk", cmyk: { c: 255, m: 0, y: 0, k: 0 } },
    });

    const td = document.createElement("x-layout-td") as LayoutTableCellElement;
    expect(td.isConnected).toBe(false);
    td.backgroundColor = "CyanProc";
    td.backgroundOverprint = true;
    td.backgroundTint = 50;
    expect(td.getAttribute("data-overprint")).toBe("true");
    td.backgroundTint = 0;
    expect(td.hasAttribute("data-overprint")).toBe(false);
    td.backgroundTint = 50;
    expect(td.getAttribute("data-overprint")).toBe("true");
    td.backgroundOverprint = false;
    expect(td.hasAttribute("data-overprint")).toBe(false);
    td.backgroundOverprint = true;
    td.backgroundColor = "[Paper]";
    expect(td.hasAttribute("data-overprint")).toBe(false);

    const img = document.createElement("x-layout-image") as LayoutImageElement;
    expect(img.isConnected).toBe(false);
    img.url = "a.png";
    img.colorizeColor = "CyanProc";
    img.colorizeTint = 50;
    img.colorizeOverprint = true;
    expect(img.getAttribute("data-overprint")).toBe("true");
    img.colorizeOverprint = false;
    expect(img.hasAttribute("data-overprint")).toBe(false);
    img.colorizeOverprint = true;
    expect(img.getAttribute("data-overprint")).toBe("true");
  });
});

describe("Patch 61 — DOM & Edit Overprint Parity (P61-M-I..L)", () => {
  beforeEach(() => {
    ensureDomShims();
    ColorRegistry.getInstance().init({
      ...colorSet,
      SpotRed: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 255, k: 0 },
        spotName: "SpotRed",
      },
      PaperCustom: {
        kind: "base",
        colorType: "process",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 0, k: 0 },
        systemRole: "paper",
      },
    });
  });

  it("P61-M-I (T1-04): resolveTextFillCssColor normalizes 'default' to [Black] while preserving empty string inheritance", () => {
    expect(resolveTextFillCssColor("default", 50)).toBe(resolveCssColorName("[Black]", 50));
    expect(resolveTextFillCssColor("default", 0)).toBe(resolveCssColorName("[Black]", 0));
    expect(resolveTextFillCssColor("default", 100)).toBe(resolveCssColorName("[Black]", 100));
    expect(resolveTextFillCssColor("", 100)).toBeUndefined();
  });

  it("P61-M-J (T3-02): column _applyInlineOverrides treats padded custom spot consistently for stroke and data-overprint", async () => {
    const { LayoutColumnElement } = await import("./column.element");
    const run = (outlineColor: string) => {
      const el = document.createElement("span");
      const fakeCol = {
        model: { fontSize: 10, effectiveTextStyle: { fontSize: 10 }, declaredTextStyle: { fontSize: 10 }, inheritStyle: {} },
      };
      (LayoutColumnElement.prototype as unknown as {
        _applyInlineOverrides: (el: HTMLSpanElement, style: TextInlineStyle) => void;
      })._applyInlineOverrides.call(fakeCol, el, {
        outline: 0.1,
        outlineColor,
        outlineColorOverprint: true,
      });
      return el;
    };

    // WU-P69.1-03 (R3 / WU-P58-04): resolveTextRunPaint uses normalizeReservedLookupName
    // instead of .trim(), so padded custom spot " SpotRed " is exact-match preserved
    // (does not alias to "SpotRed"), falling back to [Black] (#000000) consistently
    // across webkitTextStroke and data-overprint.
    const paddedCustom = run(" SpotRed ");
    expect(paddedCustom.style.webkitTextStroke).toBe("1mm #000000");
    expect(paddedCustom.getAttribute("data-overprint")).toBe("true");

    const exactSpot = run("SpotRed");
    expect(exactSpot.style.webkitTextStroke).not.toBe("");
    expect(exactSpot.getAttribute("data-overprint")).toBe("true");

    const paddedSystem = run(" [Black] ");
    expect(paddedSystem.style.webkitTextStroke).not.toBe("");
    expect(paddedSystem.getAttribute("data-overprint")).toBe("true");
  });

  it("P61-M-K (T3-03): td set data syncs data-overprint while disconnected and ignores padded custom paper swatches", () => {
    const td = document.createElement("x-layout-td") as LayoutTableCellElement;
    expect(td.isConnected).toBe(false);
    td.data = { id: "c1", backgroundColor: "SpotRed", backgroundOverprint: true } as never;
    expect(td.getAttribute("data-overprint")).toBe("true");
    td.data = { id: "c1", backgroundColor: "[Paper]", backgroundOverprint: true } as never;
    expect(td.hasAttribute("data-overprint")).toBe(false);

    // Untrimmed custom " PaperCustom " does not match exact key "PaperCustom" (systemRole: "paper")
    // and falls back to K100 process in ColorResolver, matching _applyStyle and _syncHostOverprintAttribute.
    td.data = { id: "c1", backgroundColor: " PaperCustom ", backgroundOverprint: true } as never;
    expect(td.getAttribute("data-overprint")).toBe("true");
    td.data = { id: "c1", backgroundColor: "PaperCustom", backgroundOverprint: true } as never;
    expect(td.hasAttribute("data-overprint")).toBe(false);
  });

  it("P61-M-L (T3-04): column and text-edit-controller suppress both stroke and data-overprint when fontSize <= 0", async () => {
    const { LayoutColumnElement } = await import("./column.element");
    const colEl = document.createElement("span");
    const fakeCol = {
      model: { fontSize: 0, effectiveTextStyle: { fontSize: 0 }, declaredTextStyle: { fontSize: 0 }, inheritStyle: {} },
    };
    (LayoutColumnElement.prototype as unknown as {
      _applyInlineOverrides: (el: HTMLSpanElement, style: TextInlineStyle) => void;
    })._applyInlineOverrides.call(fakeCol, colEl, {
      fontSize: 0,
      outline: 0.1,
      outlineColor: "SpotRed",
      outlineColorOverprint: true,
    });
    expect(colEl.style.webkitTextStroke).toBe("");
    expect(colEl.hasAttribute("data-overprint")).toBe(false);

    const tecEl = document.createElement("span");
    const fakeTec = {
      _textFrame: { model: { fontSize: 0, effectiveTextStyle: { fontSize: 0 }, declaredTextStyle: { fontSize: 0 }, inheritStyle: {} } },
    };
    (TextEditController.prototype as unknown as {
      _applyOptimisticInlineOverrides: (
        this: typeof fakeTec,
        span: HTMLSpanElement,
        inlineStyle: TextInlineStyle | undefined,
        model: typeof fakeTec._textFrame.model,
      ) => void;
    })._applyOptimisticInlineOverrides.call(
      fakeTec,
      tecEl,
      { fontSize: 0, outline: 0.1, outlineColor: "SpotRed", outlineColorOverprint: true },
      fakeTec._textFrame.model,
    );
    expect(tecEl.style.webkitTextStroke).toBe("");
    expect(tecEl.hasAttribute("data-overprint")).toBe(false);
  });
});

describe("Patch 62 — DOM & Edit Overprint Parity (P62-M-H..L)", () => {
  beforeEach(() => {
    ensureDomShims();
    ColorRegistry.getInstance().init({
      ...colorSet,
      SpotRed: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 255, k: 0 },
        spotName: "SpotRed",
      },
    });
  });

  it("P62-M-H (T1-02, T1-05): resolveOptionalCssColor normalizes 'default' and resolveCssColorName fallback respects tint", () => {
    expect(resolveOptionalCssColor("default")).toBe(resolveCssColorName("default"));
    expect(resolveOptionalCssColor("default", 0)).toBe("#FFFFFF");
    expect(isVisibleColorOverprint("default", true, "#FFFFFF", 0)).toBe(false);

    const cssSpy = vi.spyOn(ColorRegistry.getInstance(), "getCSSColor").mockImplementation(() => {
      throw new Error("color map is not ready");
    });
    try {
      expect(resolveCssColorName("", 0)).toBe("#FFFFFF");
      expect(resolveCssColorName("default", Number.NaN)).toBe("#FFFFFF");
      expect(resolveCssColorName("", 100)).toBe("#000000");
    } finally {
      cssSpy.mockRestore();
    }
  });

  it("P62-M-I (T3-01): disconnected LayoutFrameElement syncs data-overprint on set data and setters", () => {
    const frame = document.createElement("x-layout-frame") as LayoutFrameElement;
    expect(frame.isConnected).toBe(false);
    frame.data = {
      id: "f-p62i",
      type: "frame",
      x: 0,
      y: 0,
      width: 50,
      height: 50,
      backgroundColor: "SpotRed",
      backgroundOverprint: true,
      children: [],
    } as never;
    expect(frame.getAttribute("data-overprint")).toBe("true");
    frame.backgroundOverprint = false;
    expect(frame.hasAttribute("data-overprint")).toBe(false);
    frame.borderColor = "SpotRed";
    frame.borderTopWidth = 1;
    frame.borderStyle = "solid";
    frame.borderOverprint = true;
    expect(frame.getAttribute("data-overprint")).toBe("true");
    frame.borderTopWidth = 0;
    expect(frame.hasAttribute("data-overprint")).toBe(false);
    frame.borderTopWidth = 1;
    expect(frame.getAttribute("data-overprint")).toBe("true");
    frame.borderStyle = "none" as never;
    expect(frame.hasAttribute("data-overprint")).toBe(false);
  });

  it("P62-M-J (T3-02): disconnected LayoutImageElement syncs data-overprint on set data", () => {
    const img = document.createElement("x-layout-image") as LayoutImageElement;
    expect(img.isConnected).toBe(false);
    img.data = {
      type: "image",
      id: "img-p62j",
      dpi: 300,
      url: "a.png",
      colorizeColor: "SpotRed",
      colorizeOverprint: true,
    };
    expect(img.getAttribute("data-overprint")).toBe("true");
    img.data = {
      type: "image",
      id: "img-p62j",
      dpi: 300,
      url: "a.png",
      colorizeColor: "SpotRed",
      colorizeOverprint: false,
    };
    expect(img.hasAttribute("data-overprint")).toBe(false);
  });

  it("P62-M-K (T3-03): renderFootnoteAreasToDom skips outline stroke and overprint when fontSize <= 0", () => {
    const renderAtSize = (fontSize: number) => {
      const host = document.createElement("div");
      renderFootnoteAreasToDom({
        host,
        datasetAttr: "footnoteArea",
        areas: [
          {
            colLeftMm: 0,
            colWidthMm: 50,
            rule: null,
            blocks: [
              {
                footnoteId: "fn-p62k",
                yMm: 0,
                heightMm: 10,
                decos: [],
                glyphs: [
                  {
                    char: "A",
                    xMm: 0,
                    yMm: 0,
                    widthMm: 5,
                    fontSizeMm: fontSize,
                    lineMaxFontSizeMm: fontSize,
                    inlineStyle: { outline: 0.1, outlineColor: "SpotRed", outlineColorOverprint: true },
                  },
                ],
              },
            ],
          },
        ] as never,
        fnEffText: { fontSize },
      });
      return host.querySelector<HTMLSpanElement>("span")!;
    };
    const zeroSpan = renderAtSize(0);
    expect(zeroSpan.style.webkitTextStroke).toBe("");
    expect(zeroSpan.hasAttribute("data-overprint")).toBe(false);

    const posSpan = renderAtSize(3);
    expect(posSpan.style.webkitTextStroke).not.toBe("");
    expect(posSpan.getAttribute("data-overprint")).toBe("true");
  });

  it("P62-M-L (T3-05): TextEditController avoids pre-trim bypass for padded custom swatches", () => {
    // 1. _renderCompositionOverlay
    const overlayHost = document.createElement("div");
    const fakeOverlay = Object.create(TextEditController.prototype) as {
      _compositionOverlayEl: HTMLElement | null;
      _textInput: { compositionStartOffset: number; compositionData: string };
      _getMapperPpm: () => number;
      _ensureCompositionOverlayEl: () => void;
      _textFrame: {
        engine: {
          data: { parentAbsRect: { absLeft: number; absTop: number } };
          getCompositionMarkerRects: () => Array<{
            kind: string;
            x: number;
            y: number;
            width: number;
            height: number;
            color: string;
            colorName?: string;
            colorTint?: number;
            colorOverprint?: boolean;
          }>;
        };
        model: { isThreadtextFrame: boolean; effectiveTextStyle: { color: string; colorTint: number } };
      };
      _renderCompositionOverlay: () => void;
    };
    fakeOverlay._compositionOverlayEl = overlayHost;
    fakeOverlay._textInput = { compositionStartOffset: 0, compositionData: "a" };
    fakeOverlay._getMapperPpm = () => 1;
    fakeOverlay._ensureCompositionOverlayEl = () => {};
    fakeOverlay._textFrame = {
      engine: {
        data: { parentAbsRect: { absLeft: 0, absTop: 0 } },
        getCompositionMarkerRects: () => [
          { kind: "underline", x: 0, y: 0, width: 10, height: 0.2, color: "", colorOverprint: true },
        ],
      },
      model: { isThreadtextFrame: false, effectiveTextStyle: { color: " SpotRed ", colorTint: 100 } },
    };
    const seenOverlayNames: string[] = [];
    const origGetCSS = ColorRegistry.getInstance().getCSSColor.bind(ColorRegistry.getInstance());
    const spy = vi.spyOn(ColorRegistry.getInstance(), "getCSSColor").mockImplementation((name, tint) => {
      seenOverlayNames.push(name);
      if (name === " SpotRed ") return "transparent";
      return origGetCSS(name, tint);
    });
    try {
      fakeOverlay._renderCompositionOverlay();
      const deco = overlayHost.querySelector<HTMLDivElement>('[data-composition-deco="underline"]');
      expect(seenOverlayNames).toContain(" SpotRed ");
      expect(deco).not.toBeNull();
      expect(deco?.hasAttribute("data-overprint")).toBe(false);
    } finally {
      spy.mockRestore();
    }

    // 2. _applyOptimisticDecorations
    const span = document.createElement("span");
    const fakeDeco = Object.create(TextEditController.prototype) as {
      _textFrame: {
        model: {
          fontSize: number;
          effectiveTextStyle: Record<string, unknown>;
          declaredTextStyle: Record<string, unknown>;
          inheritStyle: Record<string, unknown>;
        };
      };
      _applyOptimisticDecorations: (
        el: HTMLSpanElement,
        inlineStyle: TextInlineStyle | undefined,
        lineMaxFontSize: number,
        forceUnderline?: boolean,
      ) => void;
    };
    fakeDeco._textFrame = {
      model: {
        fontSize: 10,
        effectiveTextStyle: { color: "[Black]", colorTint: 100, fontSize: 10 },
        declaredTextStyle: {},
        inheritStyle: {},
      },
    };
    const origGetCSS2 = ColorRegistry.getInstance().getCSSColor.bind(ColorRegistry.getInstance());
    const spy2 = vi.spyOn(ColorRegistry.getInstance(), "getCSSColor").mockImplementation((name, tint) => {
      if (name === " SpotRed ") return "transparent";
      return origGetCSS2(name, tint);
    });
    try {
      fakeDeco._applyOptimisticDecorations(
        span,
        { underline: true, underlineColor: " SpotRed ", underlineColorOverprint: true },
        10,
        true,
      );
      const optDeco = span.querySelector<HTMLDivElement>('div[data-deco-key="opt-underline"]');
      expect(optDeco).not.toBeNull();
      expect(optDeco?.hasAttribute("data-overprint")).toBe(false);
    } finally {
      spy2.mockRestore();
    }
  });
});

describe("Patch 62.1 — Shape Paint CSS SSOT Parity (P62.1-M-C)", () => {
  it("P62.1-M-C (R62-01): frame and td omit background-color and data-overprint consistently for 'default'", async () => {
    const docEl = await mountDocument();
    const frame = docEl.querySelector("#f-dom") as LayoutFrameElement | null;
    const td = docEl.querySelector("#td-dom") as LayoutTableCellElement | null;
    expect(frame).not.toBeNull();
    expect(td).not.toBeNull();

    frame!.backgroundColor = "default";
    frame!.backgroundOverprint = true;
    frame!.layout();
    const frameRule = frame!.shadowRoot?.querySelector("style")?.sheet?.cssRules[0] as CSSStyleRule | undefined;
    expect(frameRule?.style.backgroundColor ?? "").toBe("");
    expect(frame!.hasAttribute("data-overprint")).toBe(false);

    td!.backgroundColor = "default";
    td!.backgroundOverprint = true;
    td!.layout();
    const tdRule = td!.shadowRoot?.querySelector("style")?.sheet?.cssRules[0] as CSSStyleRule | undefined;
    expect(tdRule?.style.backgroundColor ?? "").toBe("");
    expect(td!.hasAttribute("data-overprint")).toBe(false);

    docEl.remove();
  });
});

describe("Patch 63 — Image/Table/Canvas SSOT Parity (P63-M-I..K)", () => {
  beforeEach(() => {
    ensureDomShims();
    ColorRegistry.getInstance().init({
      ...colorSet,
      SpotRed: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 255, k: 0 },
        spotName: "SpotRed",
      },
    });
  });

  it("P63-M-I (T3-01): image colorizeColor='default' omits data-overprint and padded custom spot stays exact-match", () => {
    const img = document.createElement("x-layout-image") as LayoutImageElement;
    img.url = "a.png";
    img.colorizeColor = "default";
    img.colorizeOverprint = true;
    expect(img.hasAttribute("data-overprint")).toBe(false);

    img.colorizeColor = " default ";
    img.colorizeOverprint = true;
    expect(img.hasAttribute("data-overprint")).toBe(false);

    img.colorizeColor = "SpotRed";
    img.colorizeOverprint = true;
    expect(img.getAttribute("data-overprint")).toBe("true");
  });

  it("P63-M-J (T3-02): table SVG border skips 'default' and ' default ', preserves '' as [Black], keeps exact-match", async () => {
    const { resolveShapePaintCssColor } = await import("@/utils/css-color");
    expect(resolveShapePaintCssColor("default")).toBeUndefined();
    expect(resolveShapePaintCssColor(" default ")).toBeUndefined();
    expect(resolveShapePaintCssColor(" SpotRed ")).toBe("#000000");
    expect(resolveShapePaintCssColor("SpotRed")).toBe("#FF0000");
    const docEl = await mountDocument();
    const tbl = docEl.querySelector("x-layout-table") as HTMLElement | null;
    expect(tbl).not.toBeNull();
    docEl.remove();
  });

  it("P63-M-K (T3-03): uninitialized resolveCssColorName matches [Black] tint fallback and padded custom spot fails exact-match", async () => {
    const { normalizeLookupColorName } = await import("@/utils/css-color");
    expect(normalizeLookupColorName(" SpotRed ")).toBe(" SpotRed ");
    expect(normalizeLookupColorName(" [Black] ")).toBe("[Black]");
    const cssSpy = vi.spyOn(ColorRegistry.getInstance(), "getCSSColor").mockImplementation(() => {
      throw new Error("color map is not ready");
    });
    try {
      expect(resolveCssColorName("", 0)).toBe("#FFFFFF");
      expect(resolveCssColorName("default", 50)).toBe("#808080");
      expect(resolveCssColorName("[Black]", 100)).toBe("#000000");
    } finally {
      cssSpy.mockRestore();
    }
  });

  it("P65-M-F (T3-01): optimistic inline [None] renders transparent and omits data-overprint", async () => {
    const { TextEditController } = await import("@/edit/text-edit-controller");
    const span = document.createElement("span");
    span.style.color = "rgb(255, 0, 0)";
    const fakeCtrl = Object.create(TextEditController.prototype) as {
      _applyOptimisticInlineOverrides: (
        el: HTMLSpanElement,
        inlineStyle: TextInlineStyle | undefined,
        model: { declaredTextStyle: Record<string, unknown>; inheritStyle: Record<string, unknown>; fontSize: number },
      ) => void;
    };
    fakeCtrl._applyOptimisticInlineOverrides(
      span,
      { color: "[None]", colorOverprint: true },
      { declaredTextStyle: {}, inheritStyle: { color: "SpotRed" }, fontSize: 12 },
    );
    expect(span.style.color).toBe("transparent");
    expect(span.hasAttribute("data-overprint")).toBe(false);
  });

  it("P67-M-B DOM (C-04): zero-ink devicen mixed-ink suppresses DOM data-overprint", async () => {
    await ColorRegistry.getInstance().init({
      ...colorSet,
      SpotRed: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 255, k: 0 },
        spotName: "SpotRed",
      },
      ZeroMix: {
        kind: "mixed-ink",
        components: [
          { name: "Cyan", type: "process", tint: 0 },
          { name: "SpotRed", type: "spot", tint: 0 },
        ],
      },
    });
    expect(isVisibleColorOverprint("ZeroMix", true, "#FFFFFF", 100)).toBe(false);
    expect(isTextFillOverprintActive("ZeroMix", true, "#FFFFFF", 100)).toBe(false);
  });

  it("P68-M-A (note-band-dom): footnote rule skips 'default' and padded '[None]' while preserving deco 'default'", async () => {
    await ColorRegistry.getInstance().init({
      ...colorSet,
      SpotRed: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 255, k: 0 },
        spotName: "SpotRed",
      },
    });
    const { renderFootnoteAreasToDom } = await import("@/utils/note-band-dom");
    const host = document.createElement("div");
    renderFootnoteAreasToDom({
      host,
      areas: [
        {
          colLeftMm: 0,
          colWidthMm: 50,
          rule: { xMm: 0, yMm: 0, widthMm: 20, weightMm: 0.3, style: "solid", colorName: "default", tint: 100, overprint: false },
          blocks: [],
        },
        {
          colLeftMm: 60,
          colWidthMm: 50,
          rule: { xMm: 60, yMm: 0, widthMm: 20, weightMm: 0.3, style: "solid", colorName: " [None] ", tint: 100, overprint: false },
          blocks: [],
        },
      ] as never,
      originMm: { left: 0, top: 0 },
      datasetAttr: "footnoteArea",
      glyphTopRelativeToBlock: true,
      blockInteractive: false,
      fnEffText: {},
      fallbackTextStyle: {},
    });
    expect(host.querySelectorAll("[data-footnote-area^='rule-']").length).toBe(0);
  });

  it("P68-M-F: optimistic underlineColorTint: 0 suppresses data-overprint and composition overlay ignores hex swatch lookup", async () => {
    await ColorRegistry.getInstance().init({
      ...colorSet,
      ProcessRed: { c: 0, m: 255, y: 255, k: 0 },
    });
    const { TextEditController } = await import("@/edit/text-edit-controller");
    const span = document.createElement("span");
    const fakeDeco = Object.create(TextEditController.prototype) as {
      _textFrame: { model: { fontSize: number; effectiveTextStyle: Record<string, unknown>; declaredTextStyle: Record<string, unknown>; inheritStyle: Record<string, unknown> } };
      _applyOptimisticDecorations: (el: HTMLSpanElement, inlineStyle: TextInlineStyle | undefined, lineMaxFontSize: number, forceUnderline?: boolean) => void;
    };
    fakeDeco._textFrame = {
      model: {
        fontSize: 10,
        effectiveTextStyle: { color: "ProcessRed", colorTint: 50, fontSize: 10 },
        declaredTextStyle: {},
        inheritStyle: {},
      },
    };
    fakeDeco._applyOptimisticDecorations(
      span,
      { color: "ProcessRed", colorTint: 50, underline: true, underlineColorTint: 0, underlineColorOverprint: true },
      10,
      true,
    );
    const optDeco = span.querySelector<HTMLDivElement>('div[data-deco-key="opt-underline"]');
    expect(optDeco).not.toBeNull();
    expect(optDeco?.hasAttribute("data-overprint")).toBe(false);

    // Direct _renderCompositionOverlay assertions for rect.colorTint: 0 and colorName: undefined
    const overlay = document.createElement("div");
    const fakeComp = Object.create(TextEditController.prototype) as {
      _textFrame: {
        model: { isThreadtextFrame: boolean; contentFrom: number; effectiveTextStyle: { color: string; colorTint: number } };
        engine: {
          data?: { parentAbsRect?: { absLeft: number; absTop: number } };
          getCompositionMarkerRects: (s: number, l: number) => Array<{ kind: string; x: number; y: number; width: number; height: number; color: string; colorName?: string; colorTint?: number; colorOverprint?: boolean }>;
        };
      };
      _textInput: { compositionStartOffset: number; compositionData: string };
      _ensureCompositionOverlayEl: () => void;
      _compositionOverlayEl: HTMLDivElement | null;
      _compositionUnderlineApplied: boolean;
      _getMapperPpm: () => number;
      _renderCompositionOverlay: () => void;
    };
    fakeComp._textFrame = {
      model: {
        isThreadtextFrame: false,
        contentFrom: 0,
        effectiveTextStyle: { color: "ProcessRed", colorTint: 50 },
      },
      engine: {
        data: { parentAbsRect: { absLeft: 0, absTop: 0 } },
        getCompositionMarkerRects: () => [
          { kind: "underline", x: 0, y: 0, width: 10, height: 1, color: "", colorTint: 0, colorOverprint: true },
          { kind: "underline", x: 10, y: 0, width: 10, height: 1, color: "#FFFFFF", colorName: undefined, colorTint: 100, colorOverprint: true },
        ],
      },
    };
    fakeComp._textInput = { compositionStartOffset: 0, compositionData: "ab" };
    fakeComp._ensureCompositionOverlayEl = () => {};
    fakeComp._compositionOverlayEl = overlay;
    fakeComp._compositionUnderlineApplied = false;
    fakeComp._getMapperPpm = () => 1;
    const getCssSpy = vi.spyOn(ColorRegistry.getInstance(), "getCSSColor");
    try {
      fakeComp._renderCompositionOverlay();
      const decos = overlay.querySelectorAll<HTMLDivElement>("div[data-composition-deco]");
      expect(decos.length).toBe(2);
      expect(decos[0]?.hasAttribute("data-overprint")).toBe(false);
      // Hex string "#FFFFFF" must never be passed as a swatch name to ColorRegistry.getCSSColor
      expect(getCssSpy).not.toHaveBeenCalledWith("#FFFFFF", expect.anything());
    } finally {
      getCssSpy.mockRestore();
    }
  });
});

describe("Patch 69 — Public Contract Matrix (P69-M-A..D)", () => {
  beforeEach(async () => {
    ensureDomShims();
    await ColorRegistry.getInstance().init({
      ...colorSet,
      " SpotP69 ": {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "SpotP69",
      },
      BrokenMixed: {
        kind: "mixed-ink",
        components: [{ name: "MissingSpot", type: "spot", tint: 50 }],
      },
    });
  });

  it("P69-M-A (WU-P69-01): _renderCompositionOverlay shares parentColorCss with overprint check", async () => {
    const { TextEditController } = await import("@/edit/text-edit-controller");
    const overlay = document.createElement("div");
    const fakeComp = Object.create(TextEditController.prototype) as {
      _textFrame: {
        model: { isThreadtextFrame: boolean; contentFrom: number; effectiveTextStyle: { color: string; colorTint: number } };
        engine: {
          data?: { parentAbsRect?: { absLeft: number; absTop: number } };
          getCompositionMarkerRects: (s: number, l: number) => Array<{ kind: string; x: number; y: number; width: number; height: number; color: string; colorName?: string; colorTint?: number; colorOverprint?: boolean }>;
        };
      };
      _textInput: { compositionStartOffset: number; compositionData: string };
      _ensureCompositionOverlayEl: () => void;
      _compositionOverlayEl: HTMLDivElement | null;
      _compositionUnderlineApplied: boolean;
      _getMapperPpm: () => number;
      _renderCompositionOverlay: () => void;
    };
    fakeComp._textFrame = {
      model: {
        isThreadtextFrame: false,
        contentFrom: 0,
        effectiveTextStyle: { color: "[Black]", colorTint: 100 },
      },
      engine: {
        data: { parentAbsRect: { absLeft: 0, absTop: 0 } },
        getCompositionMarkerRects: () => [
          { kind: "underline", x: 0, y: 0, width: 10, height: 1, color: "", colorName: " ", colorTint: 100, colorOverprint: true },
        ],
      },
    };
    fakeComp._textInput = { compositionStartOffset: 0, compositionData: "a" };
    fakeComp._ensureCompositionOverlayEl = () => {};
    fakeComp._compositionOverlayEl = overlay;
    fakeComp._compositionUnderlineApplied = false;
    fakeComp._getMapperPpm = () => 1;
    fakeComp._renderCompositionOverlay();
    const deco = overlay.querySelector<HTMLDivElement>("div[data-composition-deco]");
    expect(deco).not.toBeNull();
    expect(deco?.style.backgroundColor).toBe("rgb(0, 0, 0)");
    expect(deco?.getAttribute("data-overprint")).toBe("true");
  });

  it("P69-M-C (WU-P69-03): _paintFootnoteRule and _paintDeco preserve untrimmed custom spot names and skip [None]/BrokenMixed", async () => {
    const { LayoutCanvasElement } = await import("./canvas.element");
    const proto = LayoutCanvasElement.prototype as unknown as {
      _paintFootnoteRule: (
        ctx: CanvasRenderingContext2D,
        cmd: Record<string, unknown>,
        colorRegistry: ColorRegistry,
        ppm: number,
        bleedMm: number,
      ) => void;
      _paintDeco: (
        ctx: CanvasRenderingContext2D,
        cmd: Record<string, unknown>,
        colorRegistry: ColorRegistry,
        ppm: number,
        bleedMm: number,
      ) => void;
    };
    const makeCtx = () =>
      ({
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        fillRect: vi.fn(),
        setLineDash: vi.fn(),
        strokeStyle: "",
        fillStyle: "",
        lineWidth: 0,
      }) as unknown as CanvasRenderingContext2D;
    const reg = ColorRegistry.getInstance();
    const getCssSpy = vi.spyOn(reg, "getCSSColor");
    try {
      const ruleCtx = makeCtx();
      proto._paintFootnoteRule(
        ruleCtx,
        { kind: "footnoteRule", xMm: 0, yMm: 0, widthMm: 10, weightMm: 1, style: "solid", colorName: " SpotP69 ", tint: 100 },
        reg,
        1,
        0,
      );
      expect(getCssSpy).toHaveBeenCalledWith(" SpotP69 ", 100);
      expect(ruleCtx.stroke).toHaveBeenCalledTimes(1);

      const ruleNoneCtx = makeCtx();
      proto._paintFootnoteRule(
        ruleNoneCtx,
        { kind: "footnoteRule", xMm: 0, yMm: 0, widthMm: 10, weightMm: 1, style: "solid", colorName: "[None]", tint: 100 },
        reg,
        1,
        0,
      );
      expect(ruleNoneCtx.stroke).toHaveBeenCalledTimes(0);

      // P69.1-M-F: direct _paintDeco coverage (custom padded spot, implicit [Black] tint, [None] skip)
      const decoCtx = makeCtx();
      proto._paintDeco(
        decoCtx,
        { kind: "deco", xMm: 0, yMm: 0, widthMm: 10, heightMm: 1, colorName: " SpotP69 ", colorTint: 100 },
        reg,
        1,
        0,
      );
      expect(getCssSpy).toHaveBeenCalledWith(" SpotP69 ", 100);
      expect(decoCtx.fillRect).toHaveBeenCalledTimes(1);

      const decoBlackCtx = makeCtx();
      proto._paintDeco(
        decoBlackCtx,
        { kind: "deco", xMm: 0, yMm: 0, widthMm: 10, heightMm: 1, colorName: "", colorTint: 30 },
        reg,
        1,
        0,
      );
      expect(decoBlackCtx.fillRect).toHaveBeenCalledTimes(1);
      expect(String(decoBlackCtx.fillStyle).toLowerCase()).toBe("#b3b3b3");

      const decoNoneCtx = makeCtx();
      proto._paintDeco(
        decoNoneCtx,
        { kind: "deco", xMm: 0, yMm: 0, widthMm: 10, heightMm: 1, colorName: "[None]", colorTint: 100 },
        reg,
        1,
        0,
      );
      expect(decoNoneCtx.fillRect).toHaveBeenCalledTimes(0);

      // P69.2-M-F: BrokenMixed must be skipped without falling back to [Black]
      const ruleBrokenCtx = makeCtx();
      proto._paintFootnoteRule(
        ruleBrokenCtx,
        { kind: "footnoteRule", xMm: 0, yMm: 0, widthMm: 10, weightMm: 1, style: "solid", colorName: "BrokenMixed", tint: 100 },
        reg,
        1,
        0,
      );
      expect(ruleBrokenCtx.stroke).toHaveBeenCalledTimes(0);

      const decoBrokenCtx = makeCtx();
      proto._paintDeco(
        decoBrokenCtx,
        { kind: "deco", xMm: 0, yMm: 0, widthMm: 10, heightMm: 1, colorName: "BrokenMixed", colorTint: 100 },
        reg,
        1,
        0,
      );
      expect(decoBrokenCtx.fillRect).toHaveBeenCalledTimes(0);
    } finally {
      getCssSpy.mockRestore();
    }
  });

  it("P69-M-D (WU-P69-04): isTextFillOverprintActive delegates 'default' to SSOT without short-circuit", async () => {
    const { isTextFillOverprintActive } = await import("@/utils/css-color");
    const reg = ColorRegistry.getInstance();
    const spy = vi.spyOn(reg, "getPrintColorSpec");
    try {
      expect(isTextFillOverprintActive("default", true, "#000000", 0)).toBe(false);
      expect(spy).toHaveBeenCalledWith("[Black]", { tint: 0 });
      expect(isTextFillOverprintActive("default", true, "#000000", 100)).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it("P69.1-M-F (WU-P69.1-05): _applyOptimisticDecorations resolves implicit [Black] tint:30 and skips [None]", async () => {
    const { TextEditController } = await import("@/edit/text-edit-controller");
    const span = document.createElement("span");
    const fakeDeco = Object.create(TextEditController.prototype) as {
      _textFrame: {
        model: {
          fontSize: number;
          effectiveTextStyle: Record<string, unknown>;
          declaredTextStyle: Record<string, unknown>;
          inheritStyle: Record<string, unknown>;
        };
      };
      _applyOptimisticDecorations: (
        el: HTMLSpanElement,
        lineMaxFontSize: number,
        inlineStyle: TextInlineStyle | undefined,
        forceUnderline?: boolean,
      ) => void;
    };
    fakeDeco._textFrame = {
      model: {
        fontSize: 10,
        effectiveTextStyle: { fontSize: 10 },
        declaredTextStyle: {},
        inheritStyle: {},
      },
    };
    fakeDeco._applyOptimisticDecorations(span, 10, { underline: true, underlineColorTint: 30 }, true);
    const deco = span.querySelector<HTMLDivElement>('div[data-deco-key="opt-underline"]');
    expect(deco).not.toBeNull();
    expect(deco?.style.backgroundColor).toBe("rgb(179, 179, 179)");

    const spanNone = document.createElement("span");
    fakeDeco._applyOptimisticDecorations(
      spanNone,
      10,
      { underline: true, color: "[None]", underlineColorOverprint: true },
      true,
    );
    const decoNone = spanNone.querySelector<HTMLDivElement>('div[data-deco-key="opt-underline"]');
    expect(decoNone).not.toBeNull();
    expect(decoNone?.style.display).toBe("none");
    expect(decoNone?.hasAttribute("data-overprint")).toBe(false);
  });

  it("P69-M-B (WU-P69.2-03): genCharStyle and genCharStyleFlat match across implicit [Black] tint, [None], BrokenMixed, and padded spot", async () => {
    const { TextFrameEngine } = await import("@/engine/text-frame-engine");
    const reg = ColorRegistry.getInstance();
    const fakeEngine = {
      declaredTextStyle: {},
      inheritStyle: {},
      effectiveTextStyle: { fontSize: 10, letterSpacing: 0 },
      widthRatio: 1,
      spaceRatio: 0.5,
      _resources: { colorRegistry: reg },
      _charFontName: () => "Pretendard",
      _resolveOutlineEm: (s?: TextInlineStyle) => s?.outline ?? 0,
      _resolveCharOutlineStrokeCss: (TextFrameEngine.prototype as unknown as {
        _resolveCharOutlineStrokeCss: (s: TextInlineStyle | undefined, ol: number, fs: number) => string | undefined;
      })._resolveCharOutlineStrokeCss,
      _computeCharBox: () => ({}),
      _charBaseTop: () => 0,
      _charBaseLeft: () => 0,
    };
    const strokeOf = (style?: TextInlineStyle) =>
      (fakeEngine as unknown as {
        _resolveCharOutlineStrokeCss: (s: TextInlineStyle | undefined, ol: number, fs: number) => string | undefined;
      })._resolveCharOutlineStrokeCss(style, style?.outline ?? 0, 10);

    // B-1: implicit [Black] + outlineColorTint: 30
    expect(strokeOf({ outline: 0.1, outlineColorTint: 30 })).toBe("1mm #B3B3B3");
    // B-2: [None] skipped
    expect(strokeOf({ outline: 0.1, outlineColor: "[None]" })).toBeUndefined();
    // B-3: BrokenMixed skipped (no [Black] fallback)
    expect(strokeOf({ outline: 0.1, outlineColor: "BrokenMixed" })).toBeUndefined();
    // B-4: padded custom spot exact-match
    expect(strokeOf({ outline: 0.1, outlineColor: " SpotP69 " })).toBe("1mm #FF00FF");
  });

  it("P70-M-G (T2-01, T3-06): ImageElement sanitizes invalid placedSpotInks and FrameElement ignores non-positive/NaN border widths", () => {
    const img = document.createElement("x-layout-image") as LayoutImageElement;
    expect(() => {
      img.placedSpotInks = "bad" as never;
    }).not.toThrow();
    expect(img.placedSpotInks).toBeUndefined();

    // P70-R2: reassigning structurally equal placedSpotInks short-circuits _updateEngine()
    const updateSpy = vi.spyOn(img as unknown as { _updateEngine: () => void }, "_updateEngine");
    const validPlaced = [
      {
        spotName: "SpotP69",
        alternate: { model: "cmyk" as const, cmyk: { c: 0, m: 255, y: 0, k: 0 } },
        sourceFormat: "pdf" as const,
      },
    ];
    img.placedSpotInks = validPlaced;
    expect(updateSpy).toHaveBeenCalledTimes(1);
    img.placedSpotInks = [
      {
        spotName: "SpotP69",
        alternate: { model: "cmyk" as const, cmyk: { c: 0, m: 255, y: 0, k: 0 } },
        sourceFormat: "pdf" as const,
      },
    ];
    expect(updateSpy).toHaveBeenCalledTimes(1);
    updateSpy.mockRestore();

    const frame = document.createElement("x-layout-frame") as LayoutFrameElement;
    frame.borderTopWidth = -5;
    frame.borderBottomWidth = Number.NaN;
    frame.borderLeftWidth = 0;
    frame.borderRightWidth = Number.POSITIVE_INFINITY;
    expect(() => frame.layout()).not.toThrow();
    const borderDivs = frame.shadowRoot?.querySelectorAll("[data-border-dir]") ?? [];
    expect(borderDivs.length).toBe(0);
  });

  it("P70-M-D (T1-05): uninitialized resolveCssColorName maps [Registration] to Black/tint fallback", async () => {
    const { resolveCssColorName } = await import("@/utils/css-color");
    const reg = ColorRegistry.getInstance();
    const spy = vi.spyOn(reg, "getCSSColor").mockImplementation(() => {
      throw new Error("not initialized");
    });
    try {
      expect(resolveCssColorName("[Registration]")).toBe("#000000");
      expect(resolveCssColorName(" [Registration] ", 50)).toBe("#808080");
      expect(resolveCssColorName("[Registration]", 0)).toBe("#FFFFFF");
    } finally {
      spy.mockRestore();
    }
  });

  it("P71-M-G (Family E): ImageElement.placedSpotInks getter returns a defensive clone", () => {
    const img = document.createElement("x-layout-image") as LayoutImageElement;
    img.placedSpotInks = [
      {
        spotName: "SpotP69",
        alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 } },
        sourceFormat: "pdf",
      },
    ];
    const read1 = img.placedSpotInks!;
    read1[0]!.spotName = "MUTATED";
    read1.push({
      spotName: "EXTRA",
      alternate: { model: "cmyk", cmyk: { c: 0, m: 0, y: 0, k: 255 } },
      sourceFormat: "pdf",
    });
    const read2 = img.placedSpotInks!;
    expect(read2).toHaveLength(1);
    expect(read2[0]!.spotName).toBe("SpotP69");
  });

  it("P71.1-M-E (Class 2): ImageElement.placedSpotInks getter deep-clones nested alternate.cmyk", () => {
    const img = document.createElement("x-layout-image") as LayoutImageElement;
    img.placedSpotInks = [
      {
        spotName: "SpotP69",
        alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 } },
        sourceFormat: "pdf",
      },
    ];
    const read1 = img.placedSpotInks!;
    if (read1[0]?.alternate?.model === "cmyk") {
      read1[0].alternate.cmyk.m = 999;
    }
    const read2 = img.placedSpotInks!;
    expect(read2[0]?.alternate?.model === "cmyk" ? read2[0].alternate.cmyk.m : undefined).toBe(255);
  });

  it("P71.1-M-F (Class 4B): FrameElement _renderRoundedBorder never emits Infinitypx on huge border width", async () => {
    const docEl = await mountDocument();
    const frame = docEl.querySelector("#f-dom") as LayoutFrameElement | null;
    if (!frame) throw new Error("frame element missing");
    try {
      frame.borderRadius = 2;
      frame.borderStyle = "solid";
      frame.borderColor = "SpotA";
      frame.borderTopWidth = 1;
      frame.layout();
      const rounded = frame.shadowRoot?.querySelector('div[border="rounded"]') as HTMLDivElement | null;
      expect(rounded).not.toBeNull();
      expect(rounded?.style.borderTopWidth).not.toBe("");
      expect(rounded?.style.borderTopWidth).not.toBe("0px");
      expect(rounded?.style.borderTopWidth).not.toContain("Infinity");

      frame.borderTopWidth = 1e308;
      frame.layout();
      const html = frame.shadowRoot?.innerHTML ?? "";
      expect(html).not.toContain("Infinitypx");
      const roundedAfter = frame.shadowRoot?.querySelector('div[border="rounded"]') as HTMLDivElement | null;
      expect(roundedAfter?.style.borderTopWidth).toBe("0px");
    } finally {
      frame.remove();
      docEl.remove();
    }
  });

  it("P71.2-M-D (Class 4B): non-finite geometry never leaks Infinity/NaN into frame, outline, bleed, lockup, or guide CSS", async () => {
    const docEl = await mountDocument();
    try {
      const page = docEl.querySelector("x-layout-page") as LayoutPageElement | null;
      if (!page) throw new Error("page element missing");
      const frame = docEl.querySelector("#f-dom") as LayoutFrameElement;

      frame.backgroundColor = "[None]";
      frame.shape = "ellipse";
      frame.borderColor = "SpotA";
      frame.borderTopWidth = 1;
      frame.width = Number.POSITIVE_INFINITY;
      frame.height = Number.POSITIVE_INFINITY;
      expect(() => frame.layout()).not.toThrow();
      expect(frame.shadowRoot?.innerHTML ?? "").not.toContain('rx="Infinity"');
      expect(frame.shadowRoot?.innerHTML ?? "").not.toContain('ry="Infinity"');
      frame.shape = "rect";
      frame.width = 50;
      frame.height = 20;

      const controller = Object.create(TextEditController.prototype) as {
        _textFrame: { model: unknown };
        _applyOptimisticInlineOverrides(span: HTMLSpanElement, style: TextInlineStyle | undefined, model: unknown): void;
      };
      const model = {
        fontSize: 4,
        effectiveTextStyle: {},
        declaredTextStyle: { outline: 0.1, outlineColor: "SpotA" },
        inheritStyle: {},
      };
      controller._textFrame = { model };
      for (const outline of [Number.POSITIVE_INFINITY, 1e308]) {
        const span = document.createElement("span");
        controller._applyOptimisticInlineOverrides(span, { outline, outlineColor: "SpotA" }, model);
        expect(span.style.webkitTextStroke ?? "").not.toContain("Infinitymm");
      }

      page.bleedGuideVisible = true;
      page.bleedRight = 2;
      page.bleedTop = Number.POSITIVE_INFINITY;
      page.layout();
      const pageHtml = page.shadowRoot?.innerHTML ?? "";
      expect(pageHtml).not.toContain("Infinitymm");
      expect(pageHtml).not.toContain("-Infinitymm");
      expect(page.bleedTop).toBe(0);

      docEl.bleedGuideVisible = true;
      docEl.data = { ...docEl.data, bleedTop: Number.POSITIVE_INFINITY, bleedRight: 2 };
      docEl.layout();
      const docHtml = docEl.shadowRoot?.innerHTML ?? "";
      expect(docHtml).not.toContain("Infinitymm");
      expect(docHtml).not.toContain("-Infinitymm");
      const pageHtmlAfter = docEl.querySelector("x-layout-page")?.shadowRoot?.innerHTML ?? "";
      expect(pageHtmlAfter).not.toContain("Infinitymm");
      expect(pageHtmlAfter).not.toContain("-Infinitymm");

      const makeMember = (): LockupBoxMember => {
        const el = document.createElement("div");
        Object.defineProperty(el, "engine", {
          configurable: true,
          value: { relLeft: 0, relTop: 0, absWidth: 10, absHeight: 10 },
        });
        return el as unknown as LockupBoxMember;
      };
      const members = [makeMember(), makeMember()];
      const overlayRoot = document.createElement("div").attachShadow({ mode: "open" });
      expect(updateLockupBoxOverlay(overlayRoot, null, members, Number.NaN, 99996)).toBeNull();
      expect(updateLockupBoxOverlay(overlayRoot, null, members, Number.POSITIVE_INFINITY, 99996)).toBeNull();
      const layer = updateLockupBoxOverlay(overlayRoot, null, members, 4, 99996);
      expect(layer).not.toBeNull();
      expect(updateLockupBoxOverlay(overlayRoot, layer, members, Number.NaN, 99996)).toBeNull();

      for (const opts of [
        {
          x: 0,
          y: 0,
          width: Number.POSITIVE_INFINITY,
          height: Number.NaN,
          stroke: "#000",
          strokeWidth: 1,
          radiiPx: {
            tl: Number.POSITIVE_INFINITY,
            tr: Number.NaN,
            br: Number.POSITIVE_INFINITY,
            bl: Number.NaN,
          },
        },
        {
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          stroke: "#000",
          strokeWidth: 1,
          radiiPx: {
            tl: Number.POSITIVE_INFINITY,
            tr: Number.NaN,
            br: Number.NEGATIVE_INFINITY,
            bl: 0,
          },
        },
      ]) {
        const svg = createSvgRect(opts as never);
        const attrs = `${svg.getAttribute("d") ?? ""} ${svg.getAttribute("width") ?? ""} ${svg.getAttribute("height") ?? ""}`;
        expect(attrs).not.toContain("NaN");
        expect(attrs).not.toContain("Infinity");
      }
    } finally {
      docEl.remove();
    }
  });
});

describe("Patch 71.2.1 — Outline Stroke Overflow Parity (P71.2.1-M-D)", () => {
  beforeEach(() => {
    ensureDomShims(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("P71.2.1-M-D: 1e308 outline never leaks Infinitymm or stale outline overprint across all 3 render paths", async () => {
    await ColorRegistry.getInstance().init(colorSet);

    const span = document.createElement("span");
    const controller = Object.create(TextEditController.prototype) as {
      _textFrame: { model: unknown };
      _applyOptimisticInlineOverrides(
        span: HTMLSpanElement,
        style: TextInlineStyle | undefined,
        model: unknown,
      ): void;
    };
    const model = {
      fontSize: 10,
      effectiveTextStyle: { fontSize: 10 },
      declaredTextStyle: {},
      inheritStyle: {},
    };
    controller._textFrame = { model };
    controller._applyOptimisticInlineOverrides(
      span,
      { outline: 1e308, fontSize: 10, outlineColor: "SpotA", outlineColorOverprint: true },
      model,
    );
    expect(span.style.webkitTextStroke).toBe("");
    expect(span.hasAttribute("data-overprint")).toBe(false);

    const host = document.createElement("div");
    renderFootnoteAreasToDom({
      host,
      datasetAttr: "footnoteArea",
      areas: [
        {
          colLeftMm: 0,
          colWidthMm: 50,
          rule: null,
          blocks: [
            {
              footnoteId: "fn-p7121",
              yMm: 0,
              heightMm: 10,
              decos: [],
              glyphs: [
                {
                  char: "A",
                  xMm: 0,
                  yMm: 0,
                  widthMm: 5,
                  fontSizeMm: 10,
                  lineMaxFontSizeMm: 10,
                  inlineStyle: {
                    outline: 1e308,
                    fontSize: 10,
                    outlineColor: "SpotA",
                    outlineColorOverprint: true,
                  },
                },
              ],
            },
          ],
        },
      ] as never,
      fnEffText: { fontSize: 10 },
    });
    const noteSpan = host.querySelector<HTMLSpanElement>("span");
    if (!noteSpan) throw new Error("footnote span missing");
    expect(noteSpan.style.webkitTextStroke).toBe("");
    expect(noteSpan.style.webkitTextStroke ?? "").not.toContain("Infinitymm");
    expect(noteSpan.hasAttribute("data-overprint")).toBe(false);

    const { LayoutColumnElement } = await import("./column.element");
    const colEl = document.createElement("span");
    const fakeCol = {
      model: {
        fontSize: 10,
        effectiveTextStyle: { fontSize: 10 },
        declaredTextStyle: { fontSize: 10 },
        inheritStyle: {},
      },
    };
    (LayoutColumnElement.prototype as unknown as {
      _applyInlineOverrides: (el: HTMLSpanElement, style: TextInlineStyle) => void;
    })._applyInlineOverrides.call(fakeCol, colEl, {
      outline: 1e308,
      fontSize: 10,
      outlineColor: "SpotA",
      outlineColorOverprint: true,
    });
    expect(colEl.style.webkitTextStroke).toBe("");
    expect(colEl.style.webkitTextStroke ?? "").not.toContain("Infinitymm");
    expect(colEl.hasAttribute("data-overprint")).toBe(false);
  });
});

describe("Patch 71.3 — DOM Overprint, Opacity & Overflow Matrix (P71.3-M-C..E)", () => {
  beforeEach(() => {
    ensureDomShims(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("P71.3-M-C: inkManager overrides clear DOM data-overprint across frame/td/table/text-frame/column/note-band and restore when unset", async () => {
    const docEl = await mountDocument();
    const tf = docEl.querySelector("#tf-dom") as unknown as {
      renderMode?: "dom" | "canvas";
      flushRender?: () => void;
      querySelector(selector: string): Element | null;
      _model: { computeColumnRuleSegments: () => Array<Record<string, unknown>> };
      _renderColumnRules: () => void;
      _shadowRoot: ShadowRoot;
    };
    const origSegs = tf._model.computeColumnRuleSegments;
    try {
      const zeroSpot = {
        kind: "base" as const,
        colorType: "spot" as const,
        colorModel: "cmyk" as const,
        cmyk: { c: 0, m: 0, y: 0, k: 0 },
        spotName: "ZeroSpot",
      };
      await ColorRegistry.getInstance().init({ ...colorSet, ZeroSpot: zeroSpot });
      const inkManager = { inks: { ZeroSpot: { convertToProcess: true } } };
      expect(docEl.inkManager).toBeUndefined();

      const frame = docEl.querySelector("#f-dom") as LayoutFrameElement;
      frame.backgroundColor = "ZeroSpot";
      frame.backgroundTint = 100;
      frame.backgroundOverprint = true;
      frame.borderOverprint = undefined;
      frame.layout();
      expect(frame.getAttribute("data-overprint")).toBe("true");

      const td = docEl.querySelector("#td-dom") as LayoutTableCellElement;
      td.diagonals = undefined;
      td.backgroundOverprint = true;
      td.backgroundTint = 100;
      td.backgroundColor = "ZeroSpot";
      expect(td.getAttribute("data-overprint")).toBe("true");

      const table = docEl.querySelector("#table-dom") as unknown as {
        _renderBorderLayer: (svg: SVGSVGElement, segments: Array<Record<string, unknown>>) => void;
      };
      const borderSegments = [{
        direction: "horizontal",
        lineIndex: 0,
        x: 0,
        y: 0,
        length: 50,
        width: 1,
        color: "ZeroSpot",
        tint: 100,
        overprint: true,
        style: "solid",
      }];
      const makeBorderSvg = () => {
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        table._renderBorderLayer(svg, borderSegments);
        return svg;
      };
      expect(makeBorderSvg().querySelector("line")?.getAttribute("data-overprint")).toBe("true");

      tf._model.computeColumnRuleSegments = () => [
        { x: 10, y1: 0, y2: 10, width: 1, style: "solid", color: "ZeroSpot", tint: 100, overprint: true },
      ];
      tf._renderColumnRules();
      expect(tf._shadowRoot.querySelector("[data-column-rules] > div")?.getAttribute("data-overprint")).toBe("true");

      tf.renderMode = "dom";
      tf.flushRender?.();
      const column = (tf.querySelector("x-layout-column") ??
        tf._shadowRoot.querySelector("x-layout-column")) as unknown as {
        _applyInlineOverrides(el: HTMLSpanElement, style: TextInlineStyle | undefined): void;
      } | null;
      if (!column) throw new Error("column element missing");
      const columnSpan = document.createElement("span");
      column._applyInlineOverrides(columnSpan, { color: "ZeroSpot", colorOverprint: true });
      expect(columnSpan.getAttribute("data-overprint")).toBe("true");

      const noteHost = document.createElement("div");
      docEl.appendChild(noteHost);
      const renderNote = () => renderFootnoteAreasToDom({
        host: noteHost,
        areas: [
          {
            colLeftMm: 0,
            colWidthMm: 50,
            rule: { xMm: 0, yMm: 0, widthMm: 20, weightMm: 1, style: "solid", colorName: "ZeroSpot", overprint: true },
            blocks: [
              {
                footnoteId: "fn-p713",
                yMm: 1,
                heightMm: 5,
                decos: [{ xMm: 0, yMm: 2, widthMm: 10, heightMm: 1, colorName: "ZeroSpot", colorOverprint: true }],
                glyphs: [{
                  char: "A",
                  xMm: 0,
                  yMm: 1,
                  widthMm: 2,
                  inlineStyle: { color: "ZeroSpot", colorOverprint: true },
                }],
              },
            ],
          },
        ] as never,
        datasetAttr: "footnoteArea",
        fnEffText: { fontFamily: "sans-serif", fontSize: 4 },
        glyphTopRelativeToBlock: true,
      });
      renderNote();
      expect(noteHost.querySelector('[data-footnote-area^="rule"]')?.getAttribute("data-overprint")).toBe("true");
      expect(noteHost.querySelectorAll('[data-overprint="true"]').length).toBeGreaterThan(0);

      docEl.updateStyleResources(undefined, undefined, { inkManager: inkManager as never });
      expect(docEl.inkManager).toBe(inkManager);
      expect(frame.hasAttribute("data-overprint")).toBe(false);
      td.layout();
      expect(td.hasAttribute("data-overprint")).toBe(false);
      expect(makeBorderSvg().querySelector("line")?.hasAttribute("data-overprint") ?? false).toBe(false);
      tf._renderColumnRules();
      expect(tf._shadowRoot.querySelector("[data-column-rules] > div")?.hasAttribute("data-overprint") ?? false).toBe(false);
      const columnSpan2 = document.createElement("span");
      column._applyInlineOverrides(columnSpan2, { color: "ZeroSpot", colorOverprint: true });
      expect(columnSpan2.hasAttribute("data-overprint")).toBe(false);
      renderNote();
      expect(noteHost.querySelectorAll('[data-overprint="true"]').length).toBe(0);

      docEl.updateStyleResources(undefined, undefined, { inkManager: undefined });
      expect(docEl.inkManager).toBeUndefined();
      frame.layout();
      expect(frame.getAttribute("data-overprint")).toBe("true");
      td.layout();
      expect(td.getAttribute("data-overprint")).toBe("true");
    } finally {
      tf._model.computeColumnRuleSegments = origSegs;
      await ColorRegistry.getInstance().init(colorSet);
      docEl.remove();
    }
  });

  it("P71.3-M-D: zero opacity/backgroundOpacity immediately clears and restores overprint across frame shapes, borders, and td", async () => {
    const docEl = await mountDocument();
    try {
      const frame = docEl.querySelector("#f-dom") as LayoutFrameElement;
      frame.backgroundColor = "SpotA";
      frame.backgroundTint = 100;
      frame.backgroundOverprint = true;
      frame.borderOverprint = undefined;
      frame.layout();
      expect(frame.getAttribute("data-overprint")).toBe("true");

      frame.backgroundOpacity = 0;
      expect(frame.hasAttribute("data-overprint")).toBe(false);
      frame.backgroundOpacity = 0.5;
      expect(frame.getAttribute("data-overprint")).toBe("true");
      frame.backgroundOpacity = 1;
      expect(frame.getAttribute("data-overprint")).toBe("true");
      frame.backgroundOpacity = undefined;
      expect(frame.getAttribute("data-overprint")).toBe("true");

      frame.opacity = 0;
      expect(frame.hasAttribute("data-overprint")).toBe(false);
      frame.opacity = 0.5;
      expect(frame.getAttribute("data-overprint")).toBe("true");
      frame.opacity = undefined;
      expect(frame.getAttribute("data-overprint")).toBe("true");

      frame.shape = "ellipse";
      frame.opacity = 0;
      frame.layout();
      let ellipses = Array.from(frame.shadowRoot?.querySelectorAll("svg[data-ellipse-overlay] ellipse") ?? []);
      expect(ellipses[0]?.hasAttribute("data-overprint") ?? false).toBe(false);
      frame.opacity = 0.5;
      frame.layout();
      ellipses = Array.from(frame.shadowRoot?.querySelectorAll("svg[data-ellipse-overlay] ellipse") ?? []);
      expect(ellipses[0]?.getAttribute("data-overprint")).toBe("true");

      frame.shape = "rect";
      frame.borderRadius = 4;
      frame.backgroundColor = undefined;
      frame.borderColor = "SpotB";
      frame.borderOverprint = true;
      frame.borderTopWidth = 1;
      frame.borderStyle = "solid";
      frame.layout();
      let rounded = frame.shadowRoot?.querySelector('div[border="rounded"]');
      expect(rounded?.getAttribute("data-overprint")).toBe("true");
      frame.opacity = 0;
      frame.layout();
      rounded = frame.shadowRoot?.querySelector('div[border="rounded"]');
      expect(rounded?.hasAttribute("data-overprint") ?? false).toBe(false);
      expect(frame.hasAttribute("data-overprint")).toBe(false);
      frame.opacity = 0.5;
      frame.layout();
      rounded = frame.shadowRoot?.querySelector('div[border="rounded"]');
      expect(rounded?.getAttribute("data-overprint")).toBe("true");

      frame.shape = "line";
      frame.lineStyle = { strokeColor: "SpotB", strokeWidth: 1, strokeOverprint: true };
      frame.opacity = 0;
      frame.layout();
      expect(frame.hasAttribute("data-overprint")).toBe(false);
      const linesZero = Array.from(frame.shadowRoot?.querySelectorAll("svg[data-line-overlay] line") ?? []);
      expect(linesZero.every((line) => !line.hasAttribute("data-overprint"))).toBe(true);
      frame.opacity = 0.5;
      frame.layout();
      expect(frame.getAttribute("data-overprint")).toBe("true");

      const td = docEl.querySelector("#td-dom") as LayoutTableCellElement;
      td.diagonals = undefined;
      td.backgroundOverprint = true;
      td.backgroundTint = 100;
      td.backgroundColor = "SpotA";
      expect(td.getAttribute("data-overprint")).toBe("true");
      td.backgroundOpacity = 0;
      expect(td.hasAttribute("data-overprint")).toBe(false);
      td.backgroundOpacity = 0.5;
      expect(td.getAttribute("data-overprint")).toBe("true");
      td.backgroundOpacity = 1;
      expect(td.getAttribute("data-overprint")).toBe("true");
      td.backgroundOpacity = undefined;
      expect(td.getAttribute("data-overprint")).toBe("true");
    } finally {
      docEl.remove();
    }
  });

  it("P71.3-M-E: overflow-safe px conversion and zero-size/overflow diagonal guards prevent Infinitypx/NaNpx and diagonal DOM", async () => {
    const docEl = await mountDocument();
    try {
      const frame = docEl.querySelector("#f-dom") as LayoutFrameElement;
      frame.backgroundColor = undefined;
      frame.backgroundOverprint = undefined;
      frame.borderColor = "SpotA";
      frame.borderOverprint = true;
      frame.borderStyle = "solid";
      frame.borderRadius = 0;
      frame.borderTopWidth = 1e308;
      frame.borderBottomWidth = 1;
      frame.borderLeftWidth = 1;
      frame.borderRightWidth = 1;
      frame.layout();
      expect(frame.shadowRoot?.innerHTML ?? "").not.toContain("Infinitypx");
      expect(frame.shadowRoot?.querySelector('div[border="top"]')).toBeNull();

      const td = docEl.querySelector("#td-dom") as LayoutTableCellElement;
      td.backgroundOverprint = undefined;
      td.diagonals = ["tl-br"];
      td.diagonalColor = "SpotA";
      td.diagonalOverprint = true;
      td.diagonalWidth = 1e308;
      expect(td.shadowRoot?.querySelectorAll(".diagonal").length).toBe(0);
      expect(td.shadowRoot?.innerHTML ?? "").not.toContain("Infinitypx");
      expect(td.hasAttribute("data-overprint")).toBe(false);

      const engine = td.engine as unknown as { _width: number; _height: number } | undefined;
      if (engine) engine._width = 0;
      td.diagonalWidth = 0.5;
      expect(td.shadowRoot?.querySelectorAll(".diagonal").length).toBe(0);
      if (engine) {
        engine._width = 20;
        engine._height = 0;
      }
      td.diagonalWidth = 0.4;
      expect(td.shadowRoot?.querySelectorAll(".diagonal").length).toBe(0);
      expect(td.shadowRoot?.innerHTML ?? "").not.toContain("NaNpx");
      if (engine) {
        engine._width = 20;
        engine._height = 10;
      }
      td.diagonalWidth = 0.5;
      expect(td.shadowRoot?.querySelectorAll(".diagonal").length).toBe(1);
      expect(td.shadowRoot?.innerHTML ?? "").not.toContain("NaNpx");

      const imageCanvas = document.createElement("canvas");
      const fakeImage = {
        dpi: 254,
        canvas: imageCanvas,
        absWidth: 1e308,
        absHeight: 1e308,
      };
      const drawImage = (LayoutImageElement.prototype as unknown as {
        _drawImage: (ctx: CanvasRenderingContext2D, img: HTMLImageElement) => void;
      })._drawImage;
      expect(() => drawImage.call(fakeImage as never, {} as never, {} as never)).not.toThrow();
      expect(imageCanvas.width).toBe(300);
      expect(imageCanvas.height).toBe(150);
    } finally {
      docEl.remove();
    }
  });
});

describe("Patch 71.3.1 — Host/Child Overprint 2-Phase Parity (P71.3.1-M-A..B)", () => {
  beforeEach(() => {
    ensureDomShims(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("P71.3.1-M-A: frame host data-overprint matches 4-div border overflow absence", async () => {
    const docEl = await mountDocument();
    try {
      const frame = docEl.querySelector("#f-dom") as LayoutFrameElement;
      frame.backgroundColor = undefined;
      frame.backgroundOverprint = undefined;
      frame.borderColor = "SpotA";
      frame.borderOverprint = true;
      frame.borderStyle = "solid";
      frame.borderRadius = 0;
      frame.borderTopWidth = 1e308;
      frame.borderBottomWidth = 0;
      frame.borderLeftWidth = 0;
      frame.borderRightWidth = 0;
      frame.layout();
      expect(frame.shadowRoot?.querySelectorAll('div[border]').length).toBe(0);
      expect(frame.shadowRoot?.innerHTML ?? "").not.toContain("Infinitypx");
      expect(frame.hasAttribute("data-overprint")).toBe(false);

      frame.borderTopWidth = 1;
      frame.layout();
      expect(frame.shadowRoot?.querySelector('div[border="top"]')).not.toBeNull();
      expect(frame.getAttribute("data-overprint")).toBe("true");
    } finally {
      docEl.remove();
    }
  });

  it("P71.3.1-M-B: td host data-overprint matches diagonal geometry for zero-size connected cells and preserves standalone 1C-18 contract", async () => {
    const standalone = document.createElement("x-layout-td") as LayoutTableCellElement;
    standalone.diagonals = ["tl-br"];
    standalone.diagonalWidth = 0.5;
    standalone.diagonalColor = "SpotA";
    standalone.diagonalOverprint = true;
    expect(standalone.getAttribute("data-overprint")).toBe("true");

    const docEl = await mountDocument();
    try {
      const td = docEl.querySelector("#td-dom") as LayoutTableCellElement;
      td.backgroundOverprint = undefined;
      td.diagonals = ["tl-br"];
      td.diagonalColor = "SpotA";
      td.diagonalOverprint = true;
      td.diagonalWidth = 0.5;
      expect(td.shadowRoot?.querySelectorAll(".diagonal").length).toBe(1);
      expect(td.getAttribute("data-overprint")).toBe("true");

      const engine = td.engine as unknown as { _width: number; _height: number } | undefined;
      if (!engine) throw new Error("engine missing");
      engine._width = 0;
      td.layout();
      expect(td.shadowRoot?.querySelectorAll(".diagonal").length).toBe(0);
      expect(td.hasAttribute("data-overprint")).toBe(false);

      engine._width = 20;
      engine._height = 0;
      td.layout();
      expect(td.shadowRoot?.querySelectorAll(".diagonal").length).toBe(0);
      expect(td.hasAttribute("data-overprint")).toBe(false);

      engine._width = 20;
      engine._height = 10;
      td.layout();
      expect(td.shadowRoot?.querySelectorAll(".diagonal").length).toBe(1);
      expect(td.getAttribute("data-overprint")).toBe("true");
    } finally {
      docEl.remove();
    }
  });
});

describe("Common Spot Color Engine — Unified DOM Surface Parity (CE-M-E)", () => {
  beforeEach(() => {
    ensureDomShims(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("CE-M-E: inkManager toggle with zero opacity, overflow border width, and zero-size diagonal stays consistent across all eight DOM/Edit surfaces", async () => {
    const docEl = await mountDocument();
    const tf = docEl.querySelector("#tf-dom") as unknown as {
      renderMode?: "dom" | "canvas";
      flushRender?: () => void;
      textStyle: TextInlineStyle & Record<string, unknown>;
      layout(): void;
      hasAttribute(name: string): boolean;
      getAttribute(name: string): string | null;
      querySelector(selector: string): Element | null;
      _model: { computeColumnRuleSegments: () => Array<Record<string, unknown>> };
      _renderColumnRules: () => void;
      _shadowRoot: ShadowRoot;
    };
    const origSegs = tf._model.computeColumnRuleSegments;
    const helperHost = document.createElement("div");
    docEl.appendChild(helperHost);
    const noteHost = document.createElement("div");
    helperHost.appendChild(noteHost);
    try {
      const zeroSpot = {
        kind: "base" as const,
        colorType: "spot" as const,
        colorModel: "cmyk" as const,
        cmyk: { c: 0, m: 0, y: 0, k: 0 },
        spotName: "ZeroSpot",
      };
      await ColorRegistry.getInstance().init({ ...colorSet, ZeroSpot: zeroSpot });
      const inkManager = { inks: { ZeroSpot: { convertToProcess: true } } };
      docEl.updateStyleResources(undefined, undefined, { inkManager: inkManager as never });
      expect(docEl.inkManager).toBe(inkManager);

      const frame = docEl.querySelector("#f-dom") as LayoutFrameElement;
      frame.backgroundColor = "ZeroSpot";
      frame.backgroundTint = 100;
      frame.backgroundOverprint = true;
      frame.borderColor = "ZeroSpot";
      frame.borderTint = 100;
      frame.borderOverprint = true;
      frame.borderStyle = "solid";
      frame.borderRadius = 0;
      frame.borderTopWidth = 1e308;
      frame.borderBottomWidth = 0;
      frame.borderLeftWidth = 0;
      frame.borderRightWidth = 0;
      frame.opacity = 0;
      frame.layout();
      expect(frame.hasAttribute("data-overprint")).toBe(false);
      expect(frame.shadowRoot?.querySelector('div[border="top"]')).toBeNull();
      expect(frame.shadowRoot?.innerHTML ?? "").not.toContain("Infinitypx");

      const td = docEl.querySelector("#td-dom") as LayoutTableCellElement;
      td.backgroundColor = undefined;
      td.backgroundOverprint = undefined;
      td.backgroundOpacity = undefined;
      td.diagonals = ["tl-br"];
      td.diagonalColor = "ZeroSpot";
      td.diagonalOverprint = true;
      td.diagonalWidth = 0.5;
      const tdEngine = td.engine as unknown as { _width: number; _height: number } | undefined;
      if (!tdEngine) throw new Error("td engine missing");
      tdEngine._width = 0;
      tdEngine._height = 10;
      td.layout();
      expect(td.shadowRoot?.querySelectorAll(".diagonal").length).toBe(0);
      expect(td.hasAttribute("data-overprint")).toBe(false);

      const table = docEl.querySelector("#table-dom") as unknown as {
        _renderBorderLayer: (svg: SVGSVGElement, segments: Array<Record<string, unknown>>) => void;
      };
      const borderSegments = [{
        direction: "horizontal",
        lineIndex: 0,
        x: 0,
        y: 0,
        length: 50,
        width: 1,
        color: "ZeroSpot",
        tint: 100,
        overprint: true,
        style: "solid",
      }];
      const makeBorderSvg = () => {
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        table._renderBorderLayer(svg, borderSegments);
        return svg;
      };
      expect(makeBorderSvg().querySelector("line")?.hasAttribute("data-overprint") ?? false).toBe(false);

      tf.textStyle = { ...tf.textStyle, color: "ZeroSpot", colorOverprint: true };
      tf.layout();
      tf._model.computeColumnRuleSegments = () => [
        { x: 10, y1: 0, y2: 10, width: 1, style: "solid", color: "ZeroSpot", tint: 100, overprint: true },
      ];
      tf._renderColumnRules();
      expect(tf.hasAttribute("data-overprint")).toBe(false);
      expect(tf._shadowRoot.querySelector("[data-column-rules] > div")?.hasAttribute("data-overprint") ?? false).toBe(false);

      tf.renderMode = "dom";
      tf.flushRender?.();
      const column = (tf.querySelector("x-layout-column") ??
        tf._shadowRoot.querySelector("x-layout-column")) as unknown as {
        _applyInlineOverrides(el: HTMLSpanElement, style: TextInlineStyle | undefined): void;
      } | null;
      if (!column) throw new Error("column element missing");
      const columnSpan = document.createElement("span");
      column._applyInlineOverrides(columnSpan, { color: "ZeroSpot", colorOverprint: true });
      expect(columnSpan.hasAttribute("data-overprint")).toBe(false);

      const image = document.createElement("x-layout-image") as LayoutImageElement;
      helperHost.appendChild(image);
      image.url = "a.png";
      image.colorizeColor = "ZeroSpot";
      image.colorizeTint = 100;
      image.colorizeOverprint = true;
      expect(image.hasAttribute("data-overprint")).toBe(false);

      const renderNote = () => renderFootnoteAreasToDom({
        host: noteHost,
        areas: [
          {
            colLeftMm: 0,
            colWidthMm: 50,
            rule: { xMm: 0, yMm: 0, widthMm: 20, weightMm: 1, style: "solid", colorName: "ZeroSpot", overprint: true },
            blocks: [
              {
                footnoteId: "fn-ce-me",
                yMm: 1,
                heightMm: 5,
                decos: [{ xMm: 0, yMm: 2, widthMm: 10, heightMm: 1, colorName: "ZeroSpot", colorOverprint: true }],
                glyphs: [{
                  char: "A",
                  xMm: 0,
                  yMm: 1,
                  widthMm: 2,
                  inlineStyle: { color: "ZeroSpot", colorOverprint: true },
                }],
              },
            ],
          },
        ] as never,
        datasetAttr: "footnoteArea",
        fnEffText: { fontFamily: "sans-serif", fontSize: 4 },
        glyphTopRelativeToBlock: true,
      });
      renderNote();
      expect(noteHost.querySelectorAll('[data-overprint="true"]').length).toBe(0);

      const optimisticModel = {
        fontSize: 4,
        declaredTextStyle: { color: "ZeroSpot", colorOverprint: true },
        inheritStyle: {},
      };
      const editFrameHost = document.createElement("div");
      helperHost.appendChild(editFrameHost);
      Object.defineProperty(editFrameHost, "model", {
        configurable: true,
        value: optimisticModel,
      });
      const callOptimisticInline = (span: HTMLSpanElement): HTMLSpanElement => {
        const controller = Object.create(TextEditController.prototype) as {
          _applyOptimisticInlineOverrides(el: HTMLSpanElement, style: TextInlineStyle | undefined, model: unknown): void;
        };
        Object.defineProperty(controller, "_textFrame", {
          configurable: true,
          value: editFrameHost,
        });
        controller._applyOptimisticInlineOverrides(span, undefined, optimisticModel);
        return span;
      };
      const editSpan = document.createElement("span");
      helperHost.appendChild(editSpan);
      callOptimisticInline(editSpan);
      expect(editSpan.hasAttribute("data-overprint")).toBe(false);

      docEl.updateStyleResources(undefined, undefined, { inkManager: undefined });
      expect(docEl.inkManager).toBeUndefined();

      frame.layout();
      expect(frame.hasAttribute("data-overprint")).toBe(false);
      expect(frame.shadowRoot?.querySelector('div[border="top"]')).toBeNull();

      const tdEngineAfterLayout = td.engine as unknown as { _width: number; _height: number } | undefined;
      if (!tdEngineAfterLayout) throw new Error("td engine missing after style refresh");
      tdEngineAfterLayout._width = 0;
      tdEngineAfterLayout._height = 10;
      td.layout();
      expect(td.hasAttribute("data-overprint")).toBe(false);
      expect(td.shadowRoot?.querySelectorAll(".diagonal").length).toBe(0);

      expect(makeBorderSvg().querySelector("line")?.getAttribute("data-overprint")).toBe("true");

      tf.layout();
      tf._renderColumnRules();
      expect(tf.getAttribute("data-overprint")).toBe("true");
      expect(tf._shadowRoot.querySelector("[data-column-rules] > div")?.getAttribute("data-overprint")).toBe("true");

      const columnSpan2 = document.createElement("span");
      column._applyInlineOverrides(columnSpan2, { color: "ZeroSpot", colorOverprint: true });
      expect(columnSpan2.getAttribute("data-overprint")).toBe("true");

      image.colorizeOverprint = undefined;
      image.colorizeOverprint = true;
      expect(image.getAttribute("data-overprint")).toBe("true");

      renderNote();
      expect(noteHost.querySelectorAll('[data-overprint="true"]').length).toBeGreaterThan(0);

      const editSpan2 = document.createElement("span");
      helperHost.appendChild(editSpan2);
      callOptimisticInline(editSpan2);
      expect(editSpan2.getAttribute("data-overprint")).toBe("true");
    } finally {
      tf._model.computeColumnRuleSegments = origSegs;
      await ColorRegistry.getInstance().init(colorSet);
      docEl.remove();
    }
  });

  it("P73-M-E: default/empty underline and breakline decorations stay visible while [None] hides", async () => {
    await ColorRegistry.getInstance().init(colorSet);
    const column = document.createElement("x-layout-column") as LayoutColumnElement;
    const renderDeco = (colorName: string, color: string): HTMLDivElement | null => {
      const created: HTMLDivElement[] = [];
      const partEl = {
        querySelector: () => null,
        querySelectorAll: () => created,
        appendChild: (el: HTMLDivElement) => {
          created.push(el);
          return el;
        },
      } as unknown as HTMLDivElement;
      const part = {
        content: "A",
        decorationRects: [
          {
            kind: "underline",
            x: 0,
            y: 0,
            width: 5,
            height: 0.25,
            color,
            colorName,
            colorTint: 100,
            colorOverprint: false,
          },
        ],
      } as never;
      (
        LayoutColumnElement.prototype as unknown as {
          _renderDecorationRects(el: HTMLDivElement, p: never): void;
        }
      )._renderDecorationRects.call(column, partEl, part);
      return created[0] ?? null;
    };

    for (const colorName of ["", "default", " default "]) {
      const deco = renderDeco(colorName, "#000000");
      expect(deco?.style.display).toBe("");
      expect(deco?.style.backgroundColor).not.toBe("transparent");
    }
    const hiddenDeco = renderDeco("[None]", "transparent");
    expect(hiddenDeco).toBeNull();

    const makeOptimisticSpan = (
      effectiveTextStyle: Record<string, unknown>,
      declaredTextStyle: Record<string, unknown>,
    ): HTMLDivElement | null => {
      const span = document.createElement("span");
      const fakeController = {
        _textFrame: {
          model: {
            fontSize: 4,
            effectiveTextStyle,
            declaredTextStyle,
            inheritStyle: {},
          },
        },
      };
      (
        TextEditController.prototype as unknown as {
          _applyOptimisticDecorations(
            this: typeof fakeController,
            span: HTMLSpanElement,
            lineMaxFontSize: number,
            inlineStyle: TextInlineStyle | undefined,
            forceUnderline?: boolean,
          ): void;
        }
      )._applyOptimisticDecorations.call(fakeController, span, 4, undefined, false);
      return span.querySelector<HTMLDivElement>('div[data-deco-key="opt-underline"]');
    };

    const defaultUnderline = makeOptimisticSpan(
      { fontSize: 4, underline: true, breakline: true, underlineColor: "default", breaklineColor: "default" },
      { underlineColor: "default", breaklineColor: "default" },
    );
    expect(defaultUnderline?.style.display).toBe("");
    const noneUnderline = makeOptimisticSpan(
      { fontSize: 4, underline: true, underlineColor: "[None]" },
      { underlineColor: "[None]" },
    );
    expect(noneUnderline?.style.display).toBe("none");
  });

  it("P73-M-K: discards stale FontLoader.init() loads that resolve out of order", async () => {
    const { FontLoader } = await import("@/resource/font-loader");
    const g = globalThis as Record<string, unknown>;
    const pendingLoads: Array<() => void> = [];
    const prevFontFace = g.FontFace;
    const docRecord = document as unknown as Record<string, unknown>;
    const prevFonts = docRecord.fonts;
    class FakeFontFace {
      family: string;
      source: string;
      constructor(family: string, source: string) {
        this.family = family;
        this.source = source;
      }
      load(): Promise<unknown> {
        return new Promise((resolveLoad) => {
          pendingLoads.push(() => resolveLoad({ family: this.family }));
        });
      }
    }
    g.FontFace = FakeFontFace;
    docRecord.fonts = { clear: () => undefined, add: () => undefined };
    try {
      const loader = FontLoader.getInstance();
      const loaderInternal = loader as unknown as {
        _parseFonts: (fonts: unknown) => Promise<void>;
      };
      const originalParseFonts = loaderInternal._parseFonts;
      loaderInternal._parseFonts = async () => undefined;
      try {
      const loadA = loader.init([{ family: "FontA", base64Data: "AA==" }]);
      await Promise.resolve();
      const loadB = loader.init([{ family: "FontB", base64Data: "AA==" }]);
      await Promise.resolve();
      expect(pendingLoads.length).toBeGreaterThanOrEqual(2);
      pendingLoads[1]!();
      await loadB;
      pendingLoads[0]!();
      await loadA;
      const faces = (loader as unknown as { _fontFaces: Array<{ name: string }> })._fontFaces;
      expect(faces.map((face) => face.name)).toEqual(["FontB"]);
      } finally {
        loaderInternal._parseFonts = originalParseFonts;
      }
    } finally {
      if (prevFontFace === undefined) delete g.FontFace;
      else g.FontFace = prevFontFace;
      if (prevFonts === undefined) delete docRecord.fonts;
      else docRecord.fonts = prevFonts;
    }
  });

  it("P73-M-K: discards stale image loads when url changes or clears", async () => {
    const g = globalThis as Record<string, unknown>;
    const loadedImages: Array<{
      crossOrigin: string;
      onload: (() => void) | null;
      onerror: (() => void) | null;
      src: string;
    }> = [];
    class FakeImage {
      crossOrigin = "";
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      src = "";
      constructor() {
        loadedImages.push(this);
      }
    }
    const prevImage = g.Image;
    g.Image = FakeImage;
    try {
      const img = document.createElement("x-layout-image") as LayoutImageElement;
      const internal = img as unknown as {
        _loadImage(src: string): Promise<HTMLImageElement | null>;
      };
      const staleLoad = internal._loadImage("urlA");
      img.url = "urlB";
      expect(loadedImages.length).toBe(1);
      loadedImages[0]!.onload?.();
      expect(await staleLoad).toBeNull();

      const freshLoad = internal._loadImage("urlB");
      expect(loadedImages.length).toBe(2);
      loadedImages[1]!.onload?.();
      expect(await freshLoad).toBe(loadedImages[1]);

      const clearedLoad = internal._loadImage("urlC");
      expect(loadedImages.length).toBe(3);
      img.url = undefined;
      loadedImages[2]!.onload?.();
      expect(await clearedLoad).toBeNull();
    } finally {
      if (prevImage === undefined) delete g.Image;
      else g.Image = prevImage;
    }
  });
});

describe("Patch 74 DOM runtime contracts (P74-M-J)", () => {
  it("reapplies reused column span styles after ColorRegistry revision changes", async () => {
    await ColorRegistry.getInstance().init(colorSet);
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    const docData: DocumentData = {
      id: "p74-colorrev-doc",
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
              id: "f-rev",
              position: "absolute",
              left: 0,
              top: 0,
              width: 80,
              height: 20,
              children: {
                type: "text-frame",
                id: "tf-rev",
                content: [{ content: "A", textInlineStyle: { color: "SpotA", colorOverprint: false } }],
              },
            },
          ],
        },
      ],
    };
    docEl.data = docData;
    docEl.layout();
    try {
      const tf = docEl.querySelector("#tf-rev") as
        | (HTMLElement & { renderMode?: "dom" | "canvas"; flushRender?: () => void })
        | null;
      if (!tf) throw new Error("text frame missing");
      tf.renderMode = "dom";
      tf.flushRender?.();
      const columnEl = (tf.querySelector("x-layout-column") ??
        tf.shadowRoot?.querySelector("x-layout-column")) as unknown as {
        shadowRoot?: ShadowRoot;
        renderText(): void;
      } | null;
      if (!columnEl) throw new Error("column element missing");
      const spanBefore = columnEl.shadowRoot?.querySelector("span[data-source-offset]") as
        | HTMLSpanElement
        | null;
      if (!spanBefore) throw new Error("span missing");
      const oldExpected = document.createElement("span");
      oldExpected.style.color = ColorRegistry.getInstance().getCSSColor("SpotA", 100);
      expect(spanBefore.style.color).toBe(oldExpected.style.color);
      const revisionBefore = ColorRegistry.getInstance().revision;

      await ColorRegistry.getInstance().init({
        ...colorSet,
        SpotA: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 255, m: 0, y: 0, k: 0 },
          spotName: "PANTONE 185 C",
        },
      });
      expect(ColorRegistry.getInstance().revision).toBeGreaterThan(revisionBefore);
      columnEl.renderText();
      const spanAfter = columnEl.shadowRoot?.querySelector("span[data-source-offset]") as
        | HTMLSpanElement
        | null;
      expect(spanAfter).toBe(spanBefore);
      const newExpected = document.createElement("span");
      newExpected.style.color = ColorRegistry.getInstance().getCSSColor("SpotA", 100);
      expect(spanAfter?.style.color).toBe(newExpected.style.color);
      expect(spanAfter?.style.color).not.toBe(oldExpected.style.color);
    } finally {
      docEl.remove();
      await ColorRegistry.getInstance().init(colorSet);
    }
  });

  it("skips creating transparent/skippable decoration nodes and removes stale ones", async () => {
    await ColorRegistry.getInstance().init(colorSet);
    const column = document.createElement("x-layout-column") as LayoutColumnElement;
    const key = "underline|0|0|5|0.25|transparent|[None]|100|0";
    let removed = 0;
    const created: unknown[] = [];
    const stale = {
      remove: () => {
        removed += 1;
      },
    };
    const partEl = {
      querySelector: (selector: string) => (selector.includes(CSS.escape(key)) ? stale : null),
      querySelectorAll: () => [],
      appendChild: (node: unknown) => {
        created.push(node);
        return node;
      },
    };
    (
      LayoutColumnElement.prototype as unknown as {
        _renderDecorationRects(el: unknown, p: unknown): void;
      }
    )._renderDecorationRects.call(column, partEl, {
      content: "A",
      decorationRects: [
        {
          kind: "underline",
          x: 0,
          y: 0,
          width: 5,
          height: 0.25,
          color: "transparent",
          colorName: "[None]",
          colorTint: 100,
          colorOverprint: false,
        },
      ],
    });
    expect(created).toHaveLength(0);
    expect(removed).toBe(1);
  });

  it("uses a visible fallback color for a [None] footnote caret", async () => {
    const { NoteTextController } = await import("@/edit/note-text-controller");
    const caretEl = { style: {} as CSSStyleDeclaration };
    const hostFrame = {};
    const controller = Object.create(NoteTextController.prototype) as Record<string, unknown>;
    Object.assign(controller, {
      _ownedCoverage: () => ({ frameElement: hostFrame }),
      _hostFrame: hostFrame,
      _caretEl: caretEl,
      _footnoteId: "fn-p74",
      _manager: {
        focusedNote: {
          footnoteId: "fn-p74",
          noteOffset: 0,
          bias: "start",
          selection: null,
        },
        currentStyle: { textStyle: { color: "[None]" } },
      },
      _normalizeNoteSelection: () => null,
      _positionTextareaAtCaret: () => undefined,
      getCursorRect: () => null,
    });
    (
      NoteTextController.prototype as unknown as {
        _paintCaret(this: unknown): void;
      }
    )._paintCaret.call(controller);
    expect(caretEl.style.color).toBe("#000000");
  });

  it("keeps existing FontLoader fonts on failed init and returns '' for empty faces", async () => {
    vi.restoreAllMocks();
    const { FontLoader } = await import("@/resource/font-loader");
    const loaderInstance = FontLoader.getInstance();
    const loader = loaderInstance as unknown as {
      _fontFaces: Array<{ name: string; fontFace: { family: string } }>;
      _ready: boolean;
      _parsed: boolean;
      _lastFontsSignature?: string;
      _initGeneration: number;
      _parseGeneration: number;
      _parseFonts: (fonts: unknown) => Promise<void>;
    };
    const saved = {
      fontFaces: loader._fontFaces,
      ready: loader._ready,
      parsed: loader._parsed,
      lastSignature: loader._lastFontsSignature,
      initGeneration: loader._initGeneration,
      parseGeneration: loader._parseGeneration,
      parseFonts: loader._parseFonts,
    };
    const g = globalThis as Record<string, unknown>;
    const docRecord = document as unknown as Record<string, unknown>;
    const prevFontFace = g.FontFace;
    const prevFonts = docRecord.fonts;
    let clearCount = 0;
    const added: string[] = [];
    class FakeFontFace {
      family: string;
      constructor(family: string) {
        this.family = family;
      }
      async load(): Promise<{ family: string }> {
        return { family: this.family };
      }
    }
    g.FontFace = FakeFontFace;
    const deleted: string[] = [];
    docRecord.fonts = {
      clear: () => {
        clearCount += 1;
      },
      delete: (face: { family: string }) => {
        deleted.push(face.family);
      },
      add: (face: { family: string }) => {
        added.push(face.family);
      },
    };
    loader._fontFaces = [];
    loader._ready = false;
    loader._parsed = false;
    delete loader._lastFontsSignature;
    loader._initGeneration = 0;
    loader._parseGeneration = 0;
    loader._parseFonts = async () => undefined;
    try {
      await loaderInstance.init([]);
      // NW-02: 호스트 앱 폰트를 보존하기 위해 document.fonts.clear()는 절대 호출하지 않는다.
      expect(clearCount).toBe(0);
      expect(deleted).toEqual([]);
      expect(loaderInstance.getFontFamily()).toBe("");
      expect(loaderInstance.getFontFamily("missing")).toBe("");

      await loaderInstance.init([{ family: "FontA", base64Data: "AA==" }]);
      expect(clearCount).toBe(0);
      expect(deleted).toEqual([]);
      expect(added).toContain("FontA");
      FontLoader.registerLoader(async () => {
        throw new Error("font server down");
      });
      try {
        await expect(loaderInstance.init()).rejects.toThrow("font server down");
      } finally {
        FontLoader.resetLoader();
      }
      expect(clearCount).toBe(0);
      expect(deleted).toEqual([]);
      expect(loaderInstance.getFontFamily("FontA")).toBe("FontA");
      expect(loaderInstance.getFontFamily()).toBe("FontA");
    } finally {
      FontLoader.resetLoader();
      loader._fontFaces = saved.fontFaces;
      loader._ready = saved.ready;
      loader._parsed = saved.parsed;
      if (saved.lastSignature === undefined) delete loader._lastFontsSignature;
      else loader._lastFontsSignature = saved.lastSignature;
      loader._initGeneration = saved.initGeneration;
      loader._parseGeneration = saved.parseGeneration;
      loader._parseFonts = saved.parseFonts;
      if (prevFontFace === undefined) delete g.FontFace;
      else g.FontFace = prevFontFace;
      if (prevFonts === undefined) delete docRecord.fonts;
      else docRecord.fonts = prevFonts;
    }
  });

  it("merges concurrent same-URL image loads into one in-flight promise", async () => {
    const g = globalThis as Record<string, unknown>;
    const created: Array<{
      crossOrigin: string;
      src: string;
      onload: (() => void) | null;
      onerror: (() => void) | null;
    }> = [];
    class FakeImage {
      crossOrigin = "";
      src = "";
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        created.push(this);
      }
    }
    const prevImage = g.Image;
    g.Image = FakeImage;
    try {
      const img = document.createElement("x-layout-image") as LayoutImageElement;
      const internal = img as unknown as {
        _loadImage(src: string): Promise<HTMLImageElement | null>;
      };
      const first = internal._loadImage("same-url");
      const second = internal._loadImage("same-url");
      expect(created).toHaveLength(1);
      expect(second).toBe(first);
      created[0]!.onload?.();
      expect(await first).toBe(created[0]);
      expect(await second).toBe(created[0]);
    } finally {
      if (prevImage === undefined) delete g.Image;
      else g.Image = prevImage;
    }
  });
});

describe("Patch 75 — DOM P75 contracts (P75-M-I/J/K-L-DOM)", () => {
  it("P75-M-J (RC-04/P1B-02): set data colors+inkManager bumps ColorRegistry revision synchronously", () => {
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    const before = ColorRegistry.getInstance().revision;
    docEl.data = {
      id: "p75-doc",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      colors: { ...colorSet },
      inkManager: { inks: { SpotA: { solidity: 0.5 } } },
      pages: [],
    };
    expect(ColorRegistry.getInstance().revision).toBeGreaterThan(before);
    docEl.remove();
  });

  it("P75-M-J (P2C-01): url '' and parent frame opacity 0 clear image data-overprint", async () => {
    await ColorRegistry.getInstance().init(colorSet);
    const frame = document.createElement("x-layout-frame") as LayoutFrameElement;
    const img = document.createElement("x-layout-image") as LayoutImageElement;
    frame.appendChild(img);
    document.body.appendChild(frame);
    img.colorizeColor = "SpotA";
    img.colorizeOverprint = true;
    expect(img.hasAttribute("data-overprint")).toBe(false);

    img.url = "a.png";
    img.colorizeOverprint = false;
    img.colorizeOverprint = true;
    expect(img.getAttribute("data-overprint")).toBe("true");

    frame.opacity = 0;
    img.colorizeTint = 50;
    expect(img.hasAttribute("data-overprint")).toBe(false);
    frame.remove();
  });

  it("P75-M-J (P2C-02): [Paper] colorize skipped and TintColorSwatch single-stage tint matches base", async () => {
    await ColorRegistry.getInstance().init({
      ...colorSet,
      SpotRed: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "SpotRed",
      },
      Tint50: { kind: "tint", parentName: "SpotRed", tint: 50 },
    });
    const registry = ColorRegistry.getInstance();
    expect(registry.resolveColorizeSpotRgb("[Paper]", 100)).toBeUndefined();

    const tinted = registry.resolveColorizeSpotRgb("Tint50", 50);
    const base = registry.resolveColorizeSpotRgb("SpotRed", 25);
    expect(tinted).toBeDefined();
    expect(base).toBeDefined();
    expect(tinted?.rgb).toEqual(base?.rgb);
    expect(tinted?.effectiveTint).toBeCloseTo(base?.effectiveTint ?? 0, 6);
  });

  it("P75-M-J (P1C-07): [Paper]/tint 0 caret resolves to #000000", async () => {
    const { resolveCaretCssColor } = await import("@/utils/css-color");
    await ColorRegistry.getInstance().init(colorSet);
    expect(resolveCaretCssColor({ color: "[Paper]" }, 100)).toBe("#000000");
    expect(resolveCaretCssColor({ color: "SpotA", colorTint: 0 }, 100)).toBe("#000000");
    expect(resolveCaretCssColor({ color: "SpotA" }, 100)).toBe("#FF0000");
  });

  it("P75-M-I (P2C-04): style 'none' rule stroke skips and omits overprint", async () => {
    await ColorRegistry.getInstance().init(colorSet);
    const { resolveDomRuleStrokePaint } = await import("@/utils/dom-paint-applier");
    const result = resolveDomRuleStrokePaint(document.body, {
      colorName: "SpotA",
      tint: 100,
      overprint: true,
      style: "none",
      widthMm: 1,
    });
    expect(result.skip).toBe(true);
    expect(result.overprintActive).toBe(false);
    expect(result.cssColor).toBe("");
  });

  it("P75-M-K (P2A-07): superseded ColorRegistry.init never throws", async () => {
    const registry = ColorRegistry.getInstance();
    let resolveFirst: (v: CMYKColorSet) => void = () => {};
    const firstLoader = new Promise<CMYKColorSet>((resolvePromise) => {
      resolveFirst = resolvePromise;
    });
    ColorRegistry.registerLoader(() => firstLoader);
    try {
      const first = registry.init();
      const second = registry.init(colorSet);
      resolveFirst({ ...colorSet });
      await expect(first).resolves.toBeDefined();
      await expect(second).resolves.toBeDefined();
    } finally {
      ColorRegistry.resetLoader();
    }
  });

  it("P75-M-I (P1C-01): glyph outline lineWidth is inverse-scaled to match fillText pixel width", async () => {
    await ColorRegistry.getInstance().init(colorSet);
    const { LayoutCanvasElement } = await import("./canvas.element");
    const prevPath2D = (globalThis as { Path2D?: unknown }).Path2D;
    class FakePath2D {
      constructor(_data?: string) {}
    }
    vi.stubGlobal("Path2D", FakePath2D);

    try {
      type PaintHarness = {
        _paintCharGlyph(
          ctx: CanvasRenderingContext2D,
          cmd: unknown,
          engine: unknown,
          colorRegistry: ColorRegistry,
          ppm: number,
          bleedMm: number,
          fontLoader: unknown,
        ): void;
        _paintChar(
          ctx: CanvasRenderingContext2D,
          cmd: unknown,
          engine: unknown,
          colorRegistry: ColorRegistry,
          ppm: number,
          bleedMm: number,
          fontLoader: unknown,
        ): void;
      };
      const makeCtx = (): {
        ctx: CanvasRenderingContext2D;
        scaleX: number[];
        scaleY: number[];
        strokeLineWidths: number[];
      } => {
        const scaleX: number[] = [];
        const scaleY: number[] = [];
        const strokeLineWidths: number[] = [];
        const state = { lineWidth: 0, fillStyle: "", strokeStyle: "", lineJoin: "" };
        const ctx = {
          get lineWidth() { return state.lineWidth; },
          set lineWidth(value: number) { state.lineWidth = value; },
          get fillStyle() { return state.fillStyle; },
          set fillStyle(value: string) { state.fillStyle = value; },
          get strokeStyle() { return state.strokeStyle; },
          set strokeStyle(value: string) { state.strokeStyle = value; },
          get lineJoin() { return state.lineJoin; },
          set lineJoin(value: string) { state.lineJoin = value; },
          save: () => {},
          restore: () => {},
          translate: () => {},
          transform: () => {},
          setLineDash: () => {},
          scale: (x: number, y: number) => { scaleX.push(x); scaleY.push(y); },
          fill: () => {},
          stroke: () => { strokeLineWidths.push(state.lineWidth); },
          fillText: () => {},
          strokeText: () => { strokeLineWidths.push(state.lineWidth); },
        } as unknown as CanvasRenderingContext2D;
        return { ctx, scaleX, scaleY, strokeLineWidths };
      };
      const engine = {
        widthRatio: 1,
        isMissingGlyph: () => false,
        _getCharVerticalOffset: () => 0,
        getCharAscentMm: () => 3,
      };
      const fakeFont = {
        unitsPerEm: 1000,
        charToGlyph: () => ({ toPathData: () => "M0 0 L100 100 Z" }),
        tables: {},
      };
      const fontLoader = { getParsedFont: () => fakeFont };
      const cmd = {
        kind: "char" as const,
        char: "A",
        charOffsetMm: 0,
        lineLeftMm: 0,
        lineTopMm: 0,
        widthMm: 4,
        fontSizeMm: 4,
        lineMaxFontSizeMm: 4,
        runStyle: {
          inlineStyle: { color: "SpotA", outline: 0.05, outlineColor: "SpotB" },
          textFrame: { textStyle: {}, inheritStyle: undefined },
        },
      };
      const canvas = new LayoutCanvasElement() as unknown as PaintHarness;
      const registry = ColorRegistry.getInstance();
      const ppm = 96 / 25.4;
      const outlineMm = 0.05 * 4;
      const expectedPx = outlineMm * 2 * ppm;
      const fontSizePx = 4 * ppm;
      const expectedScaleY = fontSizePx / 1000;

      for (const wr of [1, 0.5]) {
        const wrEngine = {
          ...engine,
          widthRatio: wr,
        };
        const glyph = makeCtx();
        canvas._paintCharGlyph(glyph.ctx, cmd, wrEngine, registry, ppm, 0, fontLoader);
        const text = makeCtx();
        canvas._paintChar(text.ctx, cmd, wrEngine, registry, ppm, 0, fontLoader);

        const expectedScaleX = expectedScaleY * wr * 0.88;
        expect(glyph.scaleX[0]).toBeCloseTo(expectedScaleX, 6);
        expect(glyph.scaleY[0]).toBeCloseTo(expectedScaleY, 6);
        expect(glyph.strokeLineWidths).toHaveLength(1);
        expect(text.strokeLineWidths).toHaveLength(1);
        // P75.1-M-B: 세로 획(glyphScaleY) = outlineMm * 2 * ppm,
        // 가로 획(glyphScaleX) = (outlineMm * 2 * ppm) * wr * 0.88 로 _paintChar와 양축 일치.
        expect(glyph.strokeLineWidths[0]! * expectedScaleY).toBeCloseTo(expectedPx, 6);
        expect(glyph.strokeLineWidths[0]! * expectedScaleX).toBeCloseTo(expectedPx * wr * 0.88, 6);
        expect(text.strokeLineWidths[0]).toBeCloseTo(expectedPx, 6);
        expect(glyph.strokeLineWidths[0]! * expectedScaleY).toBeCloseTo(
          text.strokeLineWidths[0]!,
          6,
        );
        expect(glyph.strokeLineWidths[0]! * expectedScaleX).toBeCloseTo(
          text.strokeLineWidths[0]! * text.scaleX[0]!,
          6,
        );
      }
    } finally {
      if (prevPath2D === undefined) {
        vi.unstubAllGlobals();
      } else {
        vi.stubGlobal("Path2D", prevPath2D);
      }
    }
  });

  it("P75-M-K (P2C-03/P1C-03): FontLoader retries failed parse, preserves fonts on load failure, reloads on weight/style", async () => {
    vi.restoreAllMocks();
    const { FontLoader } = await import("@/resource/font-loader");
    const loaderInstance = FontLoader.getInstance();
    const internal = loaderInstance as unknown as {
      _fontFaces: Array<{ name: string; fontFace: { family: string } }>;
      _ready: boolean;
      _parsed: boolean;
      _lastFontsSignature?: string;
      _parseFonts: (fonts: unknown) => Promise<boolean>;
    };
    const saved = {
      fontFaces: internal._fontFaces,
      ready: internal._ready,
      parsed: internal._parsed,
      lastSignature: internal._lastFontsSignature,
      parseFonts: internal._parseFonts,
    };
    const g = globalThis as unknown as { FontFace?: unknown };
    const prevFontFace = g.FontFace;
    const docRecord = document as unknown as Record<string, unknown>;
    const prevFonts = docRecord.fonts;
    let failLoad = false;
    class FakeFontFace {
      readonly family: string;
      readonly source: string;
      constructor(family: string, source: string) {
        this.family = family;
        this.source = source;
      }
      async load(): Promise<FakeFontFace> {
        if (failLoad) throw new Error("fontFace.load failed");
        return this;
      }
    }
    const cleared: number[] = [];
    const deleted: unknown[] = [];
    const added: unknown[] = [];
    g.FontFace = FakeFontFace;
    docRecord.fonts = {
      clear: () => cleared.push(1),
      delete: (face: unknown) => deleted.push(face),
      add: (face: unknown) => added.push(face),
    };
    internal._fontFaces = [];
    internal._ready = false;
    internal._parsed = false;
    delete internal._lastFontsSignature;
    let parseCalls = 0;
    internal._parseFonts = async () => {
      parseCalls += 1;
      return parseCalls >= 2;
    };
    try {
      const fontA = { family: "FontA", base64Data: "AA==" };
      await loaderInstance.init([fontA]);
      expect(parseCalls).toBe(1);
      expect(loaderInstance.ready).toBe(true);
      expect(internal._lastFontsSignature).toBeUndefined();
      // NW-02: 호스트 앱 폰트를 보존하기 위해 clear()는 호출하지 않고 기존 소유 폰트만 delete()한다.
      expect(cleared).toHaveLength(0);
      expect(deleted).toHaveLength(0);
      expect(added).toHaveLength(1);

      await loaderInstance.init([fontA]);
      expect(parseCalls).toBe(2);
      expect(internal._lastFontsSignature).toBeDefined();
      expect(cleared).toHaveLength(0);
      expect(deleted).toHaveLength(1);
      expect(added).toHaveLength(2);

      await loaderInstance.init([fontA]);
      expect(parseCalls).toBe(2);
      expect(cleared).toHaveLength(0);
      expect(deleted).toHaveLength(1);
      expect(added).toHaveLength(2);

      const deletedBeforeFail = deleted.length;
      const addedBeforeFail = added.length;
      failLoad = true;
      await expect(
        loaderInstance.init([{ family: "BadFont", base64Data: "AA==" }]),
      ).rejects.toThrow("fontFace.load failed");
      expect(cleared).toHaveLength(0);
      expect(deleted).toHaveLength(deletedBeforeFail);
      expect(added).toHaveLength(addedBeforeFail);
      expect(loaderInstance.getFontFamily("FontA")).toBe("FontA");

      failLoad = false;
      await loaderInstance.init([{ family: "FontA", weight: 400, base64Data: "AA==" } as never]);
      const deletedAfterWeight400 = deleted.length;
      const addedAfterWeight400 = added.length;
      await loaderInstance.init([{ family: "FontA", weight: 700, base64Data: "AA==" } as never]);
      expect(deleted.length).toBe(deletedAfterWeight400 + 1);
      expect(added.length).toBe(addedAfterWeight400 + 1);
      await loaderInstance.init([
        { family: "FontA", weight: 700, style: "italic", base64Data: "AA==" } as never,
      ]);
      expect(deleted.length).toBe(deletedAfterWeight400 + 2);
      expect(added.length).toBe(addedAfterWeight400 + 2);
      expect(cleared).toHaveLength(0);
    } finally {
      FontLoader.resetLoader();
      internal._fontFaces = saved.fontFaces;
      internal._ready = saved.ready;
      internal._parsed = saved.parsed;
      if (saved.lastSignature === undefined) delete internal._lastFontsSignature;
      else internal._lastFontsSignature = saved.lastSignature;
      internal._parseFonts = saved.parseFonts;
      if (prevFontFace === undefined) delete g.FontFace;
      else g.FontFace = prevFontFace;
      if (prevFonts === undefined) delete docRecord.fonts;
      else docRecord.fonts = prevFonts;
    }
  });

  it("P75-M-I (P2C-04): style 'none' footnote/column rules omit DOM nodes and data-overprint", async () => {
    await ColorRegistry.getInstance().init(colorSet);
    const footnoteHost = document.createElement("div");
    renderFootnoteAreasToDom({
      host: footnoteHost,
      areas: [
        {
          isSpanning: false,
          colLeftMm: 0,
          colWidthMm: 50,
          rule: {
            xMm: 0,
            yMm: 0,
            widthMm: 10,
            weightMm: 1,
            style: "none" as unknown as "solid",
            colorName: "SpotA",
            overprint: true,
          },
          blocks: [],
        },
      ],
      fnEffText: {},
      datasetAttr: "footnoteArea",
    });
    expect(footnoteHost.querySelectorAll("[data-footnote-area]")).toHaveLength(0);
    expect(footnoteHost.querySelectorAll('[data-overprint="true"]')).toHaveLength(0);

    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    try {
      docEl.data = {
        id: "doc-rule-none",
        width: 100,
        height: 100,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.25 },
        textStyle: { fontFamily: "sans-serif", fontSize: 4 },
        colors: colorSet,
        pages: [
          {
            id: "p-rule-none",
            pageNumber: 1,
            width: 100,
            height: 100,
            columns: 1,
            gap: 0,
            paragraphStyle: { lineGap: 1.25 },
            textStyle: { fontFamily: "sans-serif", fontSize: 4 },
            children: [
              {
                type: "frame",
                id: "f-rule-none",
                position: "absolute",
                left: 0,
                top: 0,
                width: 60,
                height: 20,
                children: {
                  type: "text-frame",
                  id: "tf-rule-none",
                  content: "AAA\nBBB",
                  column: [25, 25],
                  gap: [4],
                  columnRule: {
                    width: 0.5,
                    color: "SpotA",
                    style: "none" as unknown as "solid",
                  },
                  paragraphStyle: { lineGap: 1.25 },
                  textStyle: { fontFamily: "sans-serif", fontSize: 4 },
                },
              },
            ],
          },
        ],
      };
      docEl.layout();
      docEl.render();
      const tf = docEl.querySelector("#tf-rule-none") as LayoutTextFrameElement | null;
      if (!tf) throw new Error("text frame missing");
      const probe = tf as unknown as {
        _model: { computeColumnRuleSegments: () => unknown[] } | undefined;
      };
      expect(probe._model?.computeColumnRuleSegments().length ?? 0).toBeGreaterThan(0);
      const ruleNodes = tf.shadowRoot?.querySelectorAll("[data-column-rules] > div") ?? [];
      expect(ruleNodes).toHaveLength(0);
      expect(tf.shadowRoot?.querySelectorAll('[data-column-rules] [data-overprint="true"]') ?? []).toHaveLength(0);
    } finally {
      docEl.remove();
    }
  });

  it("P75.1-M-A: 180deg rotated text frame executes inverseTransform in TextEditCoordinateMapper and EditManager", () => {
    const ppm = 4;
    const t180 = rotationAboutCenterTransform(180, 50, 50);
    // 로컬 (10, 20)이 180도 회전 후 페이지 좌표 (90, 80)에 매핑된다.
    const pageLeft = 100;
    const pageTop = 200;
    const clientX = pageLeft + 90 * ppm;
    const clientY = pageTop + 80 * ppm;

    const pageEl = document.createElement("x-layout-page") as LayoutPageElement;
    pageEl.getBoundingClientRect = () =>
      ({ left: pageLeft, top: pageTop, right: pageLeft + 100 * ppm, bottom: pageTop + 100 * ppm, width: 100 * ppm, height: 100 * ppm, x: pageLeft, y: pageTop, toJSON: () => ({}) }) as DOMRect;

    const getOffsetFromPoint = vi.fn((xMm: number, yMm: number) => ({
      textOffset: 3,
      xMm,
      yMm,
    }));
    const tfEl = document.createElement("x-layout-text-frame") as LayoutTextFrameElement;
    tfEl.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    Object.defineProperty(tfEl, "engine", {
      configurable: true,
      value: {
        absTransform: t180,
        data: { parentAbsRect: { absLeft: 0, absTop: 0 } },
        getOffsetFromPoint,
        getStoryOffsetAtPoint: (xMm: number, yMm: number) => ({
          sMm: { x: xMm, y: yMm },
          storyOffset: 3,
        }),
      },
    });
    pageEl.appendChild(tfEl);
    document.body.appendChild(pageEl);

    try {
      const mapper = new TextEditCoordinateMapper(tfEl, { scale: 1 } as unknown as EditManager);
      const mapped = mapper.getCharOffsetFromPoint(clientX, clientY);
      expect(mapped).toEqual({ textOffset: 3 });
      expect(getOffsetFromPoint).toHaveBeenCalledTimes(1);
      expect(getOffsetFromPoint.mock.calls[0]![0]).toBeCloseTo(10, 5);
      expect(getOffsetFromPoint.mock.calls[0]![1]).toBeCloseTo(20, 5);

      const managerProbe = {
        scale: 1,
        _pageEl: pageEl,
      } as unknown as {
        _resolveStoryPointAtOffset: (
          textFrame: LayoutTextFrameElement,
          cx: number,
          cy: number,
        ) => { sMm: { x: number; y: number }; storyOffset: number } | undefined;
      };
      const resolved = (EditManager.prototype as unknown as typeof managerProbe)._resolveStoryPointAtOffset.call(
        managerProbe,
        tfEl,
        clientX,
        clientY,
      );
      expect(resolved).toBeDefined();
      expect(resolved!.sMm.x).toBeCloseTo(10, 5);
      expect(resolved!.sMm.y).toBeCloseTo(20, 5);
    } finally {
      pageEl.remove();
    }
  });

  it("P75.1-M-F: renderFootnoteAreasToDom skips resolveCssColorName when rulePaint.skip is true", () => {
    const host = document.createElement("div");
    const spy = vi.spyOn(cssColorUtils, "resolveCssColorName");
    try {
      renderFootnoteAreasToDom({
        host,
        areas: [
          {
            colLeftMm: 0,
            colWidthMm: 40,
            rule: {
              xMm: 0,
              yMm: 0,
              widthMm: 30,
              weightMm: 0.5,
              style: "solid",
              colorName: "[None]",
              tint: 100,
              overprint: false,
            },
            blocks: [],
          },
        ] as never,
        fnEffText: {},
        fallbackTextStyle: {},
        datasetAttr: "footnoteArea",
        originMm: { left: 0, top: 0 },
        glyphTopRelativeToBlock: false,
        blockInteractive: false,
      });
      expect(spy).not.toHaveBeenCalled();
      expect(host.children).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("Patch 76.1 — DOM regression matrix (P1C-02/03/04, P2C-03/06/07/08)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("P1C-02 & P1C-03: zero-width/zero-height connected <x-layout-td> omits host data-overprint even with backgroundOverprint", async () => {
    await ColorRegistry.getInstance().init(colorSet);
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    const td = document.createElement("x-layout-td") as LayoutTableCellElement;
    docEl.appendChild(td);
    td.backgroundColor = "SpotA";
    td.backgroundTint = 100;
    td.backgroundOverprint = true;
    (td as unknown as { _width: number; _height: number })._width = 0;
    (td as unknown as { _width: number; _height: number })._height = 10;
    (td as unknown as { _syncHostOverprintAttribute: () => void })._syncHostOverprintAttribute();
    expect(td.hasAttribute("data-overprint")).toBe(false);

    (td as unknown as { _width: number; _height: number })._width = 20;
    (td as unknown as { _width: number; _height: number })._height = 10;
    (td as unknown as { _syncHostOverprintAttribute: () => void })._syncHostOverprintAttribute();
    expect(td.getAttribute("data-overprint")).toBe("true");
  });

  it("P2C-03: rect and ellipse frames omit host and child data-overprint when borderStyle is 'none'", async () => {
    await ColorRegistry.getInstance().init(colorSet);
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);

    for (const shape of ["rect", "ellipse"] as const) {
      const frame = document.createElement("x-layout-frame") as LayoutFrameElement;
      docEl.appendChild(frame);
      frame.shape = shape;
      frame.borderColor = "SpotA";
      frame.borderTint = 100;
      frame.borderOverprint = true;
      frame.borderStyle = "none" as never;
      frame.borderTopWidth = 2;
      frame.borderRightWidth = 2;
      frame.borderBottomWidth = 2;
      frame.borderLeftWidth = 2;
      frame.layout();
      expect(frame.hasAttribute("data-overprint")).toBe(false);
      expect(frame.shadowRoot?.querySelectorAll("[data-overprint]").length ?? 0).toBe(0);
    }
  });

  it("P2C-06 & P1C-04: image clears data-overprint when urlLoader resolves null and prefers document colorRegistry", async () => {
    await ColorRegistry.getInstance().init(colorSet);
    const docEl = document.createElement("x-layout-document") as LayoutDocumentElement;
    document.body.appendChild(docEl);
    const image = document.createElement("x-layout-image") as LayoutImageElement;
    docEl.appendChild(image);
    const imgPriv = image as unknown as {
      _url?: string;
      _colorizeColor?: string;
      _colorizeTint?: number;
      _colorizeOverprint?: boolean;
      _hasRenderedImage: boolean;
      _cachedResolvedUrlChecked: boolean;
      _syncHostOverprintAttribute: () => void;
      _applyColorize: (ctx: unknown, w: number, h: number) => void;
    };
    imgPriv._url = "missing.png";
    imgPriv._colorizeColor = "SpotA";
    imgPriv._colorizeTint = 100;
    imgPriv._colorizeOverprint = true;
    imgPriv._hasRenderedImage = false;
    imgPriv._cachedResolvedUrlChecked = true;
    imgPriv._syncHostOverprintAttribute();
    expect(image.hasAttribute("data-overprint")).toBe(false);

    // P1C-04: custom document colorRegistry is preferred over singleton
    const customSpy = vi.fn(() => ({ rgb: { r: 255, g: 0, b: 0 }, effectiveTint: 100 }));
    Object.defineProperty(docEl, "colorRegistry", {
      configurable: true,
      value: { ready: true, resolveColorizeSpotRgb: customSpy },
    });
    const fakeCtx = {
      getImageData: () => ({ data: new Uint8ClampedArray([128, 128, 128, 255]) }),
      putImageData: vi.fn(),
    };
    imgPriv._applyColorize(fakeCtx, 1, 1);
    expect(customSpy).toHaveBeenCalledWith("SpotA", 100);
  });

  it("P2C-07 & P2C-08: note-band-dom omits data-overprint for zero-width rules/decos and honors injected colorRegistry", async () => {
    await ColorRegistry.getInstance().init(colorSet);
    const host = document.createElement("div");
    const customRegistry = {
      ready: true,
      getCSSColor: vi.fn(() => "rgb(10, 20, 30)"),
    };
    renderFootnoteAreasToDom({
      host,
      areas: [
        {
          colLeftMm: 0,
          colWidthMm: 50,
          rule: { xMm: 0, yMm: 0, widthMm: 0, weightMm: 1, style: "solid", colorName: "SpotA", tint: 100, overprint: true },
          blocks: [
            {
              footnoteId: "fn-p761",
              yMm: 1,
              heightMm: 5,
              decos: [{ xMm: 0, yMm: 2, widthMm: 0, heightMm: 1, colorName: "SpotA", colorOverprint: true }],
              glyphs: [
                {
                  char: "A",
                  xMm: 0,
                  yMm: 1,
                  widthMm: 2,
                  inlineStyle: { outline: 0.1, outlineColor: "SpotA" },
                },
              ],
            },
          ],
        },
      ] as never,
      fnEffText: { fontSize: 4 },
      fallbackTextStyle: {},
      datasetAttr: "footnoteArea",
      originMm: { left: 0, top: 0 },
      glyphTopRelativeToBlock: true,
      colorRegistry: customRegistry as never,
    });
    expect(host.querySelectorAll('[data-overprint="true"]').length).toBe(0);
    expect(customRegistry.getCSSColor).toHaveBeenCalled();
  });
});
