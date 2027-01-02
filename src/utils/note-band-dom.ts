import type { FootnoteGlyphArea } from "@/engine/footnote-layout";
import { resolveInheritedSlotPaint, resolveTextRunPaint } from "@/engine/text-color-inheritance";
import { type InheritStyle, type TextStyle } from "@/types/style";
import {
  computePositiveOutlineStrokeMm,
  isPositiveFiniteNumber,
  isSkippableShapePaintColorName,
  resolveImplicitBlackColorName,
} from "@/engine/color-resolver";
import { firstFinite, resolveFootnoteRulePaint, resolveTextOutlineCssColor } from "@/engine/paragraph-text-utils";
import { resolveHostColorRegistryInstance, resolveHostFontLoaderInstance } from "@/utils/host-context";
import { resolveCssColorName } from "@/utils/css-color";
import {
  resolveDomSurfacePaint,
  resolveDomRuleStrokePaint,
  resolveOverprintHostElement,
  syncDomOverprintAttr,
} from "./dom-paint-applier";
import { DEFAULT_FONT_SIZE, DEFAULT_FONT_WEIGHT, MISSING_GLYPH_HIGHLIGHT_COLOR } from "@/constants/defaults";

const GLYPH_WIDTH_RATIO_SCALE = 0.88;
const MIN_BLOCK_HEIGHT_MM = 1;
const ZERO_MM = "0mm";
const UNIT_LINE_HEIGHT = "1";
const NORMAL_WIDTH_RATIO = 1;

/**
 * `renderFootnoteAreasToDom` 입력 옵션.
 *
 * @property host - 각주 DOM을 마운트할 부모 노드
 * @property areas - 엔진이 산출한 각주 글리프 영역 목록
 * @property fnEffText - 각주 기본 유효 텍스트 스타일
 * @property fallbackTextStyle - 누락 필드용 폴백 텍스트 스타일
 * @property datasetAttr - 호스트 구분용 dataset 키
 * @property originMm - 호스트 기준 원점 오프셋(mm)
 * @property glyphTopRelativeToBlock - 글리프 Y를 블록 상단 상대값으로 배치할지 여부
 * @property blockInteractive - 블록 포인터 이벤트 활성 여부
 * @property onBlockCreated - 블록 생성 시 호출되는 콜백
 */
export type FootnoteAreasDomOptions = {
  host: ParentNode;
  areas: readonly FootnoteGlyphArea[];
  fnEffText: Partial<TextStyle>;
  fallbackTextStyle?: Partial<TextStyle>;
  fallbackInheritStyle?: Partial<InheritStyle>;
  datasetAttr: "footnoteArea" | "tableFootnoteArea";
  originMm?: { left: number; top: number };
  glyphTopRelativeToBlock?: boolean;
  blockInteractive?: boolean;
  onBlockCreated?: (blkEl: HTMLDivElement, footnoteId: string) => void;
  colorRegistry?: Parameters<typeof resolveTextOutlineCssColor>[0];
};

/**
 * 텍스트 프레임과 표 스트림이 공유하는 각주 글리프/구분선 DOM 렌더러.
 *
 * 두 호스트 요소(`x-layout-text-frame`, `x-layout-table`)가 동일한 엔진 기하와
 * 글리프 스타일 규칙(`DEFAULT_FONT_SIZE`, `GLYPH_WIDTH_RATIO_SCALE`)을 소비하도록 단일화한다.
 *
 * @param options - 호스트, 엔진 글리프 영역, 유효 스타일 및 블록 배치 옵션
 */
export const renderFootnoteAreasToDom = (options: FootnoteAreasDomOptions): void => {
  const {
    host,
    areas,
    fnEffText,
    fallbackTextStyle,
    fallbackInheritStyle,
    datasetAttr,
    originMm = { left: 0, top: 0 },
    glyphTopRelativeToBlock = false,
    blockInteractive = false,
    onBlockCreated,
    colorRegistry,
  } = options;
  const inheritedDefaultPaint = resolveTextRunPaint(
    undefined,
    fnEffText,
    fallbackTextStyle ?? {},
    "color",
    fallbackInheritStyle,
  );
  const overprintHost = resolveOverprintHostElement(host as Element | ShadowRoot | null | undefined);

  const selector = datasetAttr === "tableFootnoteArea"
    ? ":scope > div[data-table-footnote-area]"
    : ":scope > div[data-footnote-area]";
  for (const old of Array.from(host.querySelectorAll(selector))) {
    old.remove();
  }
  if (areas.length === 0) return;

  const defaultFs = fnEffText.fontSize ?? fallbackTextStyle?.fontSize ?? DEFAULT_FONT_SIZE;
  const defaultWeight = fnEffText.fontWeight ?? fallbackTextStyle?.fontWeight ?? DEFAULT_FONT_WEIGHT;
  const defaultStyle = fnEffText.fontStyle ?? fallbackTextStyle?.fontStyle ?? "";
  const defaultFamilyName = fnEffText.fontFamily ?? fallbackTextStyle?.fontFamily ?? "";
  const hostFontLoader = resolveHostFontLoaderInstance(overprintHost);
  const defaultFamily = defaultFamilyName !== "" ? hostFontLoader.getFontFamily(defaultFamilyName) : "";
  const defaultLetterSpacing = fnEffText.letterSpacing ?? fallbackTextStyle?.letterSpacing ?? 0;
  const defaultWidthRatio = fnEffText.widthRatio ?? fallbackTextStyle?.widthRatio ?? NORMAL_WIDTH_RATIO;

  for (const gArea of areas) {
    if (gArea.rule !== null) {
      const rulePaint = resolveFootnoteRulePaint(
        { colorName: gArea.rule.colorName, tint: gArea.rule.tint, overprint: gArea.rule.overprint },
        { name: inheritedDefaultPaint.name, tint: inheritedDefaultPaint.tint, overprint: inheritedDefaultPaint.overprint },
      );
      if (!rulePaint.skip) {
        const ruleCssColor = resolveCssColorName(rulePaint.colorName, rulePaint.tint);
        const ruleStroke = resolveDomRuleStrokePaint(overprintHost, {
          colorName: rulePaint.colorName,
          tint: rulePaint.tint,
          overprint: rulePaint.overprint,
          style: gArea.rule.style,
          widthMm: gArea.rule.weightMm,
          preResolvedCssColor: ruleCssColor,
          geometryVisible: isPositiveFiniteNumber(gArea.rule.widthMm),
        });
        if (!ruleStroke.skip) {
          const ruleEl = document.createElement("div");
          ruleEl.dataset[datasetAttr] = datasetAttr === "tableFootnoteArea"
            ? "rule"
            : `rule-${gArea.colLeftMm}`;
          ruleEl.style.position = "absolute";
          ruleEl.style.left = `${originMm.left + gArea.rule.xMm}mm`;
          ruleEl.style.top = `${originMm.top + gArea.rule.yMm}mm`;
          ruleEl.style.width = `${gArea.rule.widthMm}mm`;
          ruleEl.style.borderTop = `${gArea.rule.weightMm}mm ${gArea.rule.style} ${ruleStroke.cssColor}`;
          syncDomOverprintAttr(ruleEl, ruleStroke.overprintActive);
          ruleEl.style.pointerEvents = "none";
          host.appendChild(ruleEl);
        }
      }
    }
    for (const gBlock of gArea.blocks) {
      const blkEl = document.createElement("div");
      if (datasetAttr === "tableFootnoteArea") {
        blkEl.dataset.tableFootnoteArea = gBlock.footnoteId;
      } else {
        blkEl.dataset.footnoteArea = String(gArea.colLeftMm);
        blkEl.dataset.footnoteId = gBlock.footnoteId;
      }
      blkEl.style.position = "absolute";
      if (glyphTopRelativeToBlock) {
        blkEl.style.left = `${originMm.left + gArea.colLeftMm}mm`;
        blkEl.style.top = `${originMm.top + gBlock.yMm}mm`;
      } else {
        blkEl.style.left = ZERO_MM;
        blkEl.style.top = ZERO_MM;
      }
      blkEl.style.width = `${gArea.colWidthMm}mm`;
      blkEl.style.height = `${Math.max(MIN_BLOCK_HEIGHT_MM, gBlock.heightMm)}mm`;
      blkEl.style.pointerEvents = blockInteractive ? "auto" : "none";
      if (blockInteractive) {
        blkEl.style.cursor = "pointer";
      }
      onBlockCreated?.(blkEl, gBlock.footnoteId);

      for (const deco of gBlock.decos) {
        const decoPaint = resolveInheritedSlotPaint(
          deco.colorName,
          deco.colorTint,
          deco.colorOverprint,
          inheritedDefaultPaint,
        );
        if (decoPaint.name.trim() !== "" && isSkippableShapePaintColorName(decoPaint.name)) continue;
        const decoCssColor = resolveCssColorName(decoPaint.name, decoPaint.tint);
        if (decoCssColor === "transparent") continue;
        const decoEl = document.createElement("div");
        const decoPaintResult = resolveDomSurfacePaint(overprintHost, {
          kind: "text-decoration",
          colorName: decoPaint.name,
          tint: decoPaint.tint,
          overprint: decoPaint.overprint,
          preResolvedCssColor: decoCssColor,
          geometryVisible: isPositiveFiniteNumber(deco.widthMm) && isPositiveFiniteNumber(deco.heightMm),
        });
        syncDomOverprintAttr(decoEl, decoPaintResult.overprintActive);
        decoEl.style.position = "absolute";
        decoEl.style.left = `${glyphTopRelativeToBlock ? deco.xMm - gArea.colLeftMm : deco.xMm}mm`;
        decoEl.style.top = `${glyphTopRelativeToBlock ? deco.yMm - gBlock.yMm : deco.yMm}mm`;
        decoEl.style.width = `${deco.widthMm}mm`;
        decoEl.style.height = `${deco.heightMm}mm`;
        decoEl.style.backgroundColor = decoCssColor;
        decoEl.style.pointerEvents = "none";
        blkEl.appendChild(decoEl);
      }

      for (const glyph of gBlock.glyphs) {
        const ist = glyph.inlineStyle;
        const span = document.createElement("span");
        span.style.position = "absolute";
        span.style.left = `${glyphTopRelativeToBlock ? glyph.xMm - gArea.colLeftMm : glyph.xMm}mm`;
        span.style.top = `${glyphTopRelativeToBlock ? glyph.yMm - gBlock.yMm : glyph.yMm}mm`;
        const fs = ist?.fontSize ?? defaultFs;
        span.style.fontSize = `${fs}mm`;
        span.style.lineHeight = UNIT_LINE_HEIGHT;
        const fillPaint = resolveTextRunPaint(
          ist,
          fnEffText,
          fallbackTextStyle ?? {},
          "color",
          fallbackInheritStyle,
        );
        const hasFill = !(fillPaint.name.trim() !== "" && isSkippableShapePaintColorName(fillPaint.name));
        const fillCssColor = hasFill
          ? resolveCssColorName(fillPaint.name, fillPaint.tint)
          : "transparent";
        span.style.color = fillCssColor;
        const fillPaintResult = resolveDomSurfacePaint(overprintHost, {
          kind: "text-fill",
          colorName: fillPaint.name,
          tint: fillPaint.tint,
          overprint: fillPaint.overprint,
          geometryVisible: hasFill && isPositiveFiniteNumber(fs),
          preResolvedCssColor: fillCssColor,
        });
        const ol = firstFinite(
          [ist?.outline, fnEffText.outline, fallbackTextStyle?.outline, fallbackInheritStyle?.outline],
          0,
        );
        let outlineOverprint = false;
        const outlineStrokeMm = computePositiveOutlineStrokeMm(ol, fs);
        if (outlineStrokeMm !== undefined) {
          const outlinePaint = resolveTextRunPaint(
            ist,
            fnEffText,
            fallbackTextStyle ?? {},
            "outline",
            fallbackInheritStyle,
          );
          const outlineCssColor = resolveTextOutlineCssColor(
            colorRegistry ?? resolveHostColorRegistryInstance(overprintHost),
            { name: outlinePaint.name, tint: outlinePaint.tint },
          );
          if (outlineCssColor !== undefined) {
            const outlineKey = resolveImplicitBlackColorName(outlinePaint.name);
            span.style.webkitTextStroke = `${outlineStrokeMm}mm ${outlineCssColor}`;
            const outlinePaintResult = resolveDomSurfacePaint(overprintHost, {
              kind: "text-outline",
              colorName: outlineKey,
              tint: outlinePaint.tint,
              overprint: outlinePaint.overprint,
              strokeWidthMm: outlineStrokeMm,
              geometryVisible: isPositiveFiniteNumber(outlineStrokeMm),
              preResolvedCssColor: outlineCssColor,
            });
            outlineOverprint = outlinePaintResult.overprintActive;
          }
        }
        syncDomOverprintAttr(span, fillPaintResult.overprintActive || outlineOverprint);
        const familyName = ist?.fontFamily ?? defaultFamilyName;
        const family = familyName !== "" ? hostFontLoader.getFontFamily(familyName) : defaultFamily;
        if (family !== "") span.style.fontFamily = family;
        const weight = ist?.fontWeight ?? defaultWeight;
        if (weight !== DEFAULT_FONT_WEIGHT) span.style.fontWeight = String(weight);
        const fontStyle = ist?.fontStyle ?? defaultStyle;
        if (fontStyle !== "") span.style.fontStyle = fontStyle;
        const letterSpacing = (ist?.letterSpacing ?? defaultLetterSpacing) * fs;
        if (letterSpacing !== 0) {
          span.style.letterSpacing = `${letterSpacing}mm`;
          span.style.marginRight = `-${letterSpacing}mm`;
        }
        const widthRatio = ist?.widthRatio ?? defaultWidthRatio;
        const spanInner = widthRatio !== NORMAL_WIDTH_RATIO
          ? (() => {
              const inner = document.createElement("span");
              inner.style.display = "inline-block";
              inner.style.transformOrigin = "left center";
              inner.style.transform = `scaleX(${widthRatio * GLYPH_WIDTH_RATIO_SCALE})`;
              span.appendChild(inner);
              return inner;
            })()
          : span;
        if (glyph.missing) {
          span.style.backgroundColor = MISSING_GLYPH_HIGHLIGHT_COLOR;
          span.dataset.missingGlyph = "true";
        }
        spanInner.textContent = glyph.char;
        blkEl.appendChild(span);
      }
      host.appendChild(blkEl);
    }
  }
};
