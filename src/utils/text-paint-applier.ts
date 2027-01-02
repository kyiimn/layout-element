/**
 * 텍스트 글리프 채움/외곽선 페인트의 DOM 적용 SSOT.
 *
 * `column.element.ts`의 `_applyInlineOverrides`와 `text-edit-controller.ts`의
 * `_applyOptimisticInlineOverrides`가 공유하던 중복 페인트 해석을 단일 진실
 * 공급원으로 통합한다. 런 스타일 채움/외곽선 해석(`resolveTextRunPaint`),
 * `resolveTextFillCssColor` 단일 호출, `computePositiveOutlineStrokeMm` 공통,
 * `hasExplicitOutlineColor = firstNonEmptyColorName(...) !== undefined`
 * (`P1C-06`) 단일 규칙을 한 곳에서 소유한다.
 *
 * @file src/utils/text-paint-applier.ts
 */

import {
  computePositiveOutlineStrokeMm,
  isPositiveFiniteNumber,
  isSkippableTextOutlineColorName,
  resolveImplicitBlackColorName,
} from "@/engine/color-resolver";
import { firstNonEmptyColorName } from "@/engine/paragraph-text-utils";
import { resolveTextRunPaint, type ResolvedTextPaint } from "@/engine/text-color-inheritance";
import type { InheritStyle, TextInlineStyle, TextStyle } from "@/types";
import { resolveOptionalCssColor, resolveTextFillCssColor } from "@/utils/css-color";
import { resolveDomSurfacePaint, syncDomOverprintAttr } from "@/utils/dom-paint-applier";

/** 글리프 페인트 해석에 필요한 런/문단 스타일 컨텍스트. */
export interface TextGlyphPaintContext {
  /** 런 인라인 스타일 오버라이드 (undefined = 문단 기본) */
  inline: TextInlineStyle | undefined;
  /** 문단 선언 텍스트 스타일 (`declaredTextStyle`) */
  declared: TextStyle | undefined;
  /** 상속 스타일 레이어 */
  inherit: Partial<InheritStyle>;
  /** 유효 글자 크기(mm) — 외곽선 두께 계산용 */
  fontSize: number;
}

/** 글리프 페인트 해석 결과 — DOM 적용(`applyDomTextGlyphPaint`)에 전달한다. */
export interface ResolvedTextGlyphPaint {
  /** 채움 CSS 색상 (미해석/상속이면 undefined) */
  fillCss: string | undefined;
  /** 외곽선 CSS 색상 (스킵/미해석이면 undefined) */
  outlineCss: string | undefined;
  /** 외곽선 두께(mm) — 유효하지 않으면 undefined */
  outlineStrokeMm: number | undefined;
  /** 외곽선 Em 두께 원시값 (hasOutlineOverride 판정용) */
  outlineEm: number;
  /** 채움 overprint 활성 여부 */
  fillOverprintActive: boolean;
  /** 외곽선 overprint 활성 여부 */
  outlineOverprintActive: boolean;
  /** 명시적 외곽선 색상 존재 여부 (`P1C-06`) */
  hasExplicitOutlineColor: boolean;
}

/**
 * 글리프 채움/외곽선 페인트를 단일 규칙으로 해석한다.
 *
 * `resolveTextFillCssColor`는 1회만 호출하며(기존 column의 2회 호출 제거),
 * `computePositiveOutlineStrokeMm`로 외곽선 두께를 공통 계산하고,
 * `hasExplicitOutlineColor`는 `firstNonEmptyColorName(...) !== undefined`로
 * 통일한다(`P1C-06`).
 *
 * @param host - 문서 `inkManager` 조회 기준 요소/섀도 루트
 * @param ctx - 런/문단/상속 스타일 컨텍스트
 * @returns 해석된 채움/외곽선 페인트
 * @throws 없음
 */
export const resolveTextGlyphPaint = (
  host: Element | ShadowRoot | null | undefined,
  ctx: TextGlyphPaintContext,
): ResolvedTextGlyphPaint => {
  const { inline, declared, inherit, fontSize } = ctx;
  const fillPaint: ResolvedTextPaint = resolveTextRunPaint(inline, declared, inherit, "color");
  const outlinePaint: ResolvedTextPaint = resolveTextRunPaint(inline, declared, inherit, "outline");
  const outlineEm = inline?.outline ?? declared?.outline ?? inherit.outline ?? 0;
  const fs = inline?.fontSize ?? fontSize;
  const fillCss = resolveTextFillCssColor(fillPaint.name, fillPaint.tint);
  const outlineKey = resolveImplicitBlackColorName(outlinePaint.name);
  const outlineStrokeMm = computePositiveOutlineStrokeMm(outlineEm, fs);
  const hasValidOutlineSize = outlineStrokeMm !== undefined;
  const outlineCss = hasValidOutlineSize && !isSkippableTextOutlineColorName(outlinePaint.name)
    ? resolveOptionalCssColor(outlineKey, outlinePaint.tint)
    : undefined;
  const fillPaintResult = resolveDomSurfacePaint(host, {
    kind: "text-fill",
    colorName: fillPaint.name,
    tint: fillPaint.tint,
    overprint: fillPaint.overprint,
    geometryVisible: isPositiveFiniteNumber(fs),
    preResolvedCssColor: fillCss,
  });
  const outlinePaintResult = resolveDomSurfacePaint(host, {
    kind: "text-outline",
    colorName: outlineKey,
    tint: outlinePaint.tint,
    overprint: outlinePaint.overprint,
    preResolvedCssColor: outlineCss,
    geometryVisible: hasValidOutlineSize,
  });
  const hasExplicitOutlineColor = firstNonEmptyColorName(
    inline?.outlineColor,
    declared?.outlineColor,
    inherit.outlineColor,
  ) !== undefined;
  return {
    fillCss,
    outlineCss,
    outlineStrokeMm,
    outlineEm,
    fillOverprintActive: fillPaintResult.overprintActive,
    outlineOverprintActive: outlinePaintResult.overprintActive,
    hasExplicitOutlineColor,
  };
};

/** `applyDomTextGlyphPaint` 적용 옵션. */
export interface ApplyDomTextGlyphPaintOptions {
  /** 런 인라인 스타일 (undefined면 문단 기본 — overprint 동기화만 수행) */
  inlineStyle: TextInlineStyle | undefined;
  /** 문단 기본 글자 크기(mm) — fontSize 오버라이드 비교 기준 */
  modelFontSize: number | undefined;
}

/**
 * 해석된 글리프 페인트를 span DOM 요소에 적용한다.
 *
 * `!inlineStyle` fast path는 채움/외곽선 overprint 속성 동기화만 수행한다.
 * 명시적 인라인 스타일이 있으면 `fontFamily`/`fontWeight`/`fontStyle`/`color`/
 * `fontSize`/`lineHeight`/`display`/`height`/`webkitTextStroke`를 기존
 * 계약 그대로 적용하고 `data-overprint`를 동기화한다.
 *
 * @param el - 스타일을 적용할 span 요소
 * @param resolved - `resolveTextGlyphPaint` 해석 결과
 * @param options - 인라인 스타일/문단 글자 크기 옵션
 * @returns 없음
 * @throws 없음
 */
export const applyDomTextGlyphPaint = (
  el: HTMLSpanElement,
  resolved: ResolvedTextGlyphPaint,
  options: ApplyDomTextGlyphPaintOptions,
): void => {
  const { inlineStyle, modelFontSize } = options;
  const {
    fillCss,
    outlineCss,
    outlineStrokeMm,
    outlineEm,
    fillOverprintActive,
    outlineOverprintActive,
    hasExplicitOutlineColor,
  } = resolved;

  if (!inlineStyle) {
    syncDomOverprintAttr(el, fillOverprintActive || outlineOverprintActive);
    return;
  }

  if (inlineStyle.fontFamily) {
    el.style.fontFamily = inlineStyle.fontFamily;
  }
  if (inlineStyle.fontWeight !== undefined) {
    el.style.fontWeight = String(inlineStyle.fontWeight);
  }
  if (inlineStyle.fontStyle !== undefined) {
    el.style.fontStyle = inlineStyle.fontStyle;
  }
  const hasColorOverride =
    inlineStyle.color !== undefined ||
    inlineStyle.colorTint !== undefined ||
    inlineStyle.colorOverprint !== undefined;
  if (hasColorOverride) {
    el.style.color = fillCss ?? "";
  }
  if (inlineStyle.fontSize !== undefined && inlineStyle.fontSize !== modelFontSize) {
    el.style.fontSize = `${inlineStyle.fontSize}mm`;
    el.style.lineHeight = `${inlineStyle.fontSize}mm`;
    el.style.display = "inline-block";
    el.style.height = `${inlineStyle.fontSize}mm`;
  }
  const hasOutlineOverride =
    inlineStyle.outline !== undefined ||
    inlineStyle.outlineColor !== undefined ||
    inlineStyle.outlineColorTint !== undefined ||
    inlineStyle.outlineColorOverprint !== undefined ||
    (!hasExplicitOutlineColor &&
      isPositiveFiniteNumber(outlineEm) &&
      (inlineStyle.color !== undefined ||
        inlineStyle.colorTint !== undefined ||
        inlineStyle.colorOverprint !== undefined));
  if (hasOutlineOverride) {
    el.style.webkitTextStroke =
      outlineStrokeMm !== undefined && outlineCss !== undefined && outlineCss !== "transparent"
        ? `${outlineStrokeMm}mm ${outlineCss}`
        : "";
  }
  syncDomOverprintAttr(el, fillOverprintActive || outlineOverprintActive);
};
