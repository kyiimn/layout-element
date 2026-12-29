/**
 * TextFrameEngine print 데이터 빌더 — 모듈 함수.
 *
 * `buildTextFramePrintPostData`를 `text-frame-engine.ts`에서 본문 그대로
 * 이동한 파일이다. DOM 없이 `columnContents` 기반으로 글자별 위치·폰트·
 * 색상을 mm 좌표로 변환한다. 좌표 공식(charOffsets 소비·strip 규칙·탭
 * 스킵)과 `PrintPostData` 타입 계약은 1바이트도 변경하지 않는다.
 *
 * 소비처:
 * - `text-frame-engine.ts` — `printPostData` 게터 위임 + `export` 재-export
 *   (기존 소비처 import 경로 호환 유지)
 *
 * @file src/engine/paragraph-print.ts
 */

import {
  DEFAULT_FONT_SIZE,
  DEFAULT_FONT_STYLE,
  DEFAULT_FONT_WEIGHT,
  DEFAULT_LETTER_SPACING,
  DEFAULT_OUTLINE,
  INLINE_MARKER_SENTINEL,
  NORMAL_TAB_CHAR,
  RIGHT_INDENT_TAB_CHAR,
} from "@/constants";
import type {
  TextFrameData,
  TextStyle,
  PrintPostData,
  PrintPostDataChar,
  PrintPostDecoration,
  PrintPostColumnRule,
  PrintColorSpec,
  PrintColorSpecOptions,
  TextInlineData,
} from "@/types";
import { buildFootnoteGlyphAreas, type FootnoteGlyphArea } from "./footnote-layout";
import { computeStripRange, firstDefinedBoolean, firstFinite, firstNonEmptyColorName, firstTint } from "./paragraph-text-utils";
import { resolveTextRunPaintColor, resolveTextOutlineOverprint } from "./text-color-inheritance";
import type { TextFrameEngine } from "./text-frame-engine";
import type { AbsTransform } from "./affine-transform";
import { applyTransform, effectiveRotationDeg } from "./affine-transform";
import { lineSpaceAfterMm } from "./style-resolver";
import { DEFAULT_COLOR_CMYK } from "./color-resolver";

/** print 빌더가 소비하는 최소 색상 레지스트리 계약. */
type PrintColorRegistry = {
  get: (name: string) => { c: number; m: number; y: number; k: number };
  ready?: boolean;
  getPrintColorSpec?: (name: string, options?: PrintColorSpecOptions) => PrintColorSpec;
};

/**
 * PrintColorSpec을 색상 이름/옵션으로 생성한다 (레지스트리에 미지원 시 undefined).
 *
 * @param colorRegistry - 색상 레지스트리
 * @param name - 스와치 이름
 * @param options - Tint/Overprint/텍스트·선 여부/Ink Manager 옵션
 * @returns PrintColorSpec 또는 undefined
 * @throws 없음
 */
const resolvePrintColorSpec = (
  colorRegistry: PrintColorRegistry,
  name: string,
  options: PrintColorSpecOptions,
): PrintColorSpec | undefined =>
  colorRegistry.getPrintColorSpec && colorRegistry.ready !== false
    ? colorRegistry.getPrintColorSpec(name, options)
    : undefined;

/** 컬럼 오버플로 경계 비교 부동소수점 허용 오차 (mm). */
const OVERFLOW_EPSILON_MM = 1e-6;
/** 회전 각도 0 판정 허용 오차 (deg). */
const ROTATION_EPSILON_DEG = 1e-9;

/**
 * TextFrameEngine의 printPostData를 생성한다.
 * columnContents를 순회하여 글자별 위치·폰트·색상을 픽셀 좌표로 변환한다.
 *
 * @param engine - TextFrameEngine 인스턴스
 * @param ppm - pixels-per-mm
 * @param colorRegistry - 색상 레지스트리 엔진
 * @param fontLoader - 폰트 로더 엔진
 * @param textFrameData - 단락 원본 데이터
 * @param absLeftMm - 단락 절대 X (mm)
 * @param absTopMm - 단락 절대 Y (mm)
 * @param parentWidthMm - 부모 너비 (mm)
 * @param parentHeightMm - 부모 높이 (mm)
 * @returns PrintPostData 배열
 */
export function buildTextFramePrintPostData(
  engine: TextFrameEngine,
  colorRegistry: PrintColorRegistry,
  fontLoader: { getFontFamily: (name?: string) => string },
  textFrameData: TextFrameData,
  absLeftMm: number,
  absTopMm: number,
  parentWidthMm: number,
  parentHeightMm: number,
): PrintPostData[] {
  const chars: PrintPostDataChar[] = [];
  const columnContents = engine.columnContents;
  const columnWidths = engine.columnWidths;
  const gaps = engine.gaps;
  const inheritStyle = engine.inheritStyle;
  const textStyle = engine.textStyle;
  const inkManager = engine.resources.inkManager;
  const defaultLineHeightMm = engine.baseLineHeight;

  for (let colIdx = 0; colIdx < columnContents.length; colIdx++) {
    const col = columnContents[colIdx];
    if (!col) continue;

    let colLeftMm = absLeftMm;
    for (let i = 0; i < colIdx; i++) {
      colLeftMm += (columnWidths[i] ?? 0) + (gaps[i] ?? 0);
    }

    const baseFontSizeMm = engine.fontSize;
    // 각주 밴드로 축소된 본문 높이 한계(단일 소스) — 화면(canvas)과 같은 경계를
    // 인쇄도 소비해야 출력 PDF에 오버플로 본문이 각주 영역 위로 겹치지 않는다.
    const effHeight = engine._effectiveColumnHeightMm(colIdx);
    const effectiveColumnHeightMm = effHeight === Number.NEGATIVE_INFINITY ? 0 : effHeight;
    const { alignOffsetMm, lineExtraGapMm } = engine._computeColumnVerticalLayoutMm(col, effectiveColumnHeightMm, baseFontSizeMm, engine._bodyColumnHeightMm(colIdx));

    let cumulativeTopMm = 0;
    let hasOverflowed = false;
    for (let li = 0; li < col.length; li++) {
      const lineData = col[li];
      if (!lineData) continue;

      const lineH = lineData.lineHeight ?? defaultLineHeightMm;
      const lineMaxFs = lineData.maxFontSize ?? baseFontSizeMm;
      const sb = lineData.spaceBefore ?? 0;
      const sa = lineSpaceAfterMm(lineData);

      if (hasOverflowed) break;
      if (cumulativeTopMm + sb + lineH > effHeight + OVERFLOW_EPSILON_MM) {
        hasOverflowed = true;
        break;
      }

      const lineTopMm = absTopMm + alignOffsetMm + cumulativeTopMm + sb + li * lineExtraGapMm;

      if (lineData.firstOfBlock === true && lineData.listMarker !== undefined) {
        const marker = lineData.listMarker;
        const mStyle = marker.style;
        const mFontFamilyName = mStyle.fontFamily ?? textStyle?.fontFamily ?? inheritStyle?.fontFamily;
        const mFontFamily = mFontFamilyName !== undefined
          ? fontLoader.getFontFamily(mFontFamilyName)
          : fontLoader.getFontFamily();
        const mFontSize = mStyle.fontSize ?? engine.effectiveTextStyle.fontSize ?? DEFAULT_FONT_SIZE;
        const mFontWeight = mStyle.fontWeight ?? textStyle?.fontWeight ?? inheritStyle?.fontWeight ?? DEFAULT_FONT_WEIGHT;
        const mFontStyle = mStyle.fontStyle ?? textStyle?.fontStyle ?? inheritStyle?.fontStyle ?? DEFAULT_FONT_STYLE;
        const { name: mColorName, tint: mColorTint } =
          resolveTextRunPaintColor(mStyle, textStyle, inheritStyle ?? {}, "color");
        const mCmyk = mColorName !== '' ? colorRegistry.get(mColorName) : DEFAULT_COLOR_CMYK;
        const mColorOverprint = firstDefinedBoolean([mStyle.colorOverprint, textStyle?.colorOverprint, inheritStyle?.colorOverprint]);
        const mColorSpec = resolvePrintColorSpec(colorRegistry, mColorName, {
          tint: mColorTint,
          ...(mColorOverprint !== undefined ? { overprint: mColorOverprint } : {}),
          isTextOrLine: true,
          ...(inkManager !== undefined ? { inkManager } : {}),
        });
        const mWr = mStyle.widthRatio ?? engine.widthRatio;
        const mLs = mStyle.letterSpacing ?? engine.effectiveTextStyle.letterSpacing ?? DEFAULT_LETTER_SPACING;
        const mSr = mStyle.spaceRatio ?? engine.spaceRatio;
        const mOutline = mStyle.outline ?? textStyle?.outline ?? inheritStyle?.outline ?? DEFAULT_OUTLINE;
        const { name: mOutlineColorName, tint: mOutlineTint } =
          resolveTextRunPaintColor(mStyle, textStyle, inheritStyle ?? {}, "outline");
        const mOutlineCmyk = mOutlineColorName !== '' ? colorRegistry.get(mOutlineColorName) : DEFAULT_COLOR_CMYK;
        const mOutlineOverprint = resolveTextOutlineOverprint(mStyle, textStyle, inheritStyle ?? {});
        const mOutlineColorSpec = resolvePrintColorSpec(colorRegistry, mOutlineColorName, {
          tint: mOutlineTint,
          ...(mOutlineOverprint !== undefined ? { overprint: mOutlineOverprint } : {}),
          isTextOrLine: true,
          ...(inkManager !== undefined ? { inkManager } : {}),
        });

        let markerCursorMm = 0;
        for (let mi = 0; mi < marker.text.length; mi++) {
          const ch = marker.text[mi];
          if (ch === undefined) continue;
          const chW = marker.charWidths[mi] ?? engine.getCharWidths(ch, mStyle).swidth;
          if (ch.length > 0 && ch !== ' ') {
            chars.push({
              char: ch,
              rect: printCharRectOf(
                colLeftMm + marker.x + markerCursorMm,
                lineTopMm + engine._getCharVerticalOffset(lineMaxFs, mFontSize),
                chW,
                mFontSize,
                engine.absTransform,
              ),
              fontSize: mFontSize,
              fontFamily: mFontFamily,
              fontWeight: mFontWeight,
              fontStyle: mFontStyle,
              widthRatio: mWr,
              letterSpacing: mLs,
              spaceRatio: mSr,
              color: mCmyk,
              ...(mColorSpec !== undefined ? { colorSpec: mColorSpec } : {}),
              outline: mOutline * mFontSize,
              outlineColor: mOutlineCmyk,
              ...(mOutlineColorSpec !== undefined ? { outlineColorSpec: mOutlineColorSpec } : {}),
            });
          }
          markerCursorMm += chW;
        }
      }

      let partStartMm = 0;
      for (let pi = 0; pi < lineData.parts.length; pi++) {
        const part = lineData.parts[pi];
        if (!part || part.content.length === 0) {
          if (part) partStartMm += part.left + part.width;
          continue;
        }

        partStartMm += part.left;
        const partAbsLeftMm = partStartMm;

        const { content, charOffsets, inlineStyles } = part;

        const { stripStart, stripEnd } = computeStripRange(part, lineData, pi);

        for (let j = stripStart; j < stripEnd; j++) {
          const char = content[j];
          if (!char || char.length === 0) continue;
          if (char === RIGHT_INDENT_TAB_CHAR || char === NORMAL_TAB_CHAR || char === INLINE_MARKER_SENTINEL) continue;

          const inlineStyle = inlineStyles?.[j];

          const k = j - stripStart;
          const charOffsetMm = charOffsets !== undefined && k < charOffsets.length
            ? (charOffsets[k] ?? 0)
            : 0;
          const charXMm = colLeftMm + partAbsLeftMm + charOffsetMm;

          const { swidth } = engine.getCharWidths(char, inlineStyle);
          const charWidthMm = swidth;

          const widthRatio = inlineStyle?.widthRatio
            ?? engine.widthRatio;
          const letterSpacing = inlineStyle?.letterSpacing
            ?? engine.effectiveTextStyle.letterSpacing
            ?? DEFAULT_LETTER_SPACING;
          const spaceRatio = inlineStyle?.spaceRatio
            ?? engine.spaceRatio;

          const charFontFamilyName = inlineStyle?.fontFamily
            ?? textStyle?.fontFamily
            ?? inheritStyle?.fontFamily;
          const charFontFamily = charFontFamilyName !== undefined
            ? fontLoader.getFontFamily(charFontFamilyName)
            : fontLoader.getFontFamily();
          const charFontSize = inlineStyle?.fontSize
            ?? engine.effectiveTextStyle.fontSize
            ?? DEFAULT_FONT_SIZE;
          const charFontWeight = inlineStyle?.fontWeight
            ?? textStyle?.fontWeight
            ?? inheritStyle?.fontWeight
            ?? DEFAULT_FONT_WEIGHT;
          const charFontStyle = inlineStyle?.fontStyle
            ?? textStyle?.fontStyle
            ?? inheritStyle?.fontStyle
            ?? DEFAULT_FONT_STYLE;
          const { name: colorName, tint: colorTint } =
            resolveTextRunPaintColor(inlineStyle, textStyle, inheritStyle ?? {}, "color");
          const cmyk = colorName !== '' ? colorRegistry.get(colorName) : DEFAULT_COLOR_CMYK;
          const colorOverprint = firstDefinedBoolean([inlineStyle?.colorOverprint, textStyle?.colorOverprint, inheritStyle?.colorOverprint]);
          const colorSpec = resolvePrintColorSpec(colorRegistry, colorName, {
            tint: colorTint,
            ...(colorOverprint !== undefined ? { overprint: colorOverprint } : {}),
            isTextOrLine: true,
            ...(inkManager !== undefined ? { inkManager } : {}),
          });

          const outlineEm = inlineStyle?.outline
            ?? textStyle?.outline
            ?? inheritStyle?.outline
            ?? DEFAULT_OUTLINE;
          const { name: outlineColorName, tint: outlineTint } =
            resolveTextRunPaintColor(inlineStyle, textStyle, inheritStyle ?? {}, "outline");
          const outlineCmyk = outlineColorName !== ''
            ? colorRegistry.get(outlineColorName)
            : DEFAULT_COLOR_CMYK;
          const outlineOverprint = resolveTextOutlineOverprint(inlineStyle, textStyle, inheritStyle ?? {});
          const outlineColorSpec = resolvePrintColorSpec(colorRegistry, outlineColorName, {
            tint: outlineTint,
            ...(outlineOverprint !== undefined ? { overprint: outlineOverprint } : {}),
            isTextOrLine: true,
            ...(inkManager !== undefined ? { inkManager } : {}),
          });

          chars.push({
            char,
            rect: printCharRectOf(
              charXMm,
              lineTopMm + engine._getCharVerticalOffset(lineMaxFs, charFontSize, inlineStyle?.baselineShift ?? 0),
              charWidthMm,
              charFontSize,
              engine.absTransform,
            ),
            fontFamily: charFontFamily,
            fontSize: charFontSize,
            fontWeight: charFontWeight,
            fontStyle: charFontStyle,
            widthRatio,
            letterSpacing,
            spaceRatio,
            color: cmyk,
            ...(colorSpec !== undefined ? { colorSpec } : {}),
            outline: outlineEm * charFontSize,
            outlineColor: outlineCmyk,
            ...(outlineColorSpec !== undefined ? { outlineColorSpec } : {}),
          });
        }
        partStartMm += part.width;
      }

      cumulativeTopMm += sb + lineH + sa;
    }
  }

  const decorations: PrintPostDecoration[] = [];
  const effTextColorName = firstNonEmptyColorName(textStyle?.color, inheritStyle?.color);
  const effTextTint = firstTint([textStyle?.colorTint, inheritStyle?.colorTint], 100);
  const effTextOverprint = firstDefinedBoolean([textStyle?.colorOverprint, inheritStyle?.colorOverprint]);

  for (let colIdx = 0; colIdx < columnContents.length; colIdx++) {
    const col = columnContents[colIdx];
    if (!col) continue;

    let colLeftMm = absLeftMm;
    for (let i = 0; i < colIdx; i++) {
      colLeftMm += (columnWidths[i] ?? 0) + (gaps[i] ?? 0);
    }

    const baseFontSizeMm2 = engine.fontSize;
    const effHeight2 = engine._effectiveColumnHeightMm(colIdx);
    const effectiveColumnHeightMm2 = effHeight2 === Number.NEGATIVE_INFINITY ? 0 : effHeight2;
    const { alignOffsetMm: alignOffsetMm2, lineExtraGapMm: lineExtraGapMm2 } = engine._computeColumnVerticalLayoutMm(col, effectiveColumnHeightMm2, baseFontSizeMm2, engine._bodyColumnHeightMm(colIdx));

    let cumulativeTopMm = 0;
    for (let li = 0; li < col.length; li++) {
      const lineData = col[li];
      if (!lineData) continue;
      const lineH = lineData.lineHeight ?? defaultLineHeightMm;
      const sb = lineData.spaceBefore ?? 0;
      const sa = lineSpaceAfterMm(lineData);
      // 글자 루프(:88-92)와 동일한 컬럼 오버플로 게이트 — 넘친 라인의 장식선까지
      // 인쇄하면 화면에 없는 밑줄/취소선이 출력된다.
      if (cumulativeTopMm + sb + lineH > effHeight2 + OVERFLOW_EPSILON_MM) {
        break;
      }
      // deco.x는 파트 로컬 좌표 — part.left(갭) + part.width 누적으로 절대화한다.
      let decoStartMm = 0;
      for (const part of lineData.parts) {
        if (!part || part.content.length === 0) {
          if (part) decoStartMm += part.left + part.width;
          continue;
        }
        decoStartMm += part.left;
        for (const deco of part.decorationRects ?? []) {
          const explicitDecoColor = firstNonEmptyColorName(deco.colorName);
          const decoColName = explicitDecoColor ?? effTextColorName;
          const decoTint = explicitDecoColor !== undefined
            ? firstTint([deco.colorTint], 100)
            : firstTint([deco.colorTint, effTextTint], 100);
          const decoOverprint = explicitDecoColor !== undefined
            ? deco.colorOverprint
            : firstDefinedBoolean([deco.colorOverprint, effTextOverprint]);
          const decoCmyk = decoColName !== undefined
            ? colorRegistry.get(decoColName)
            : { ...DEFAULT_COLOR_CMYK };
          const decoColorSpec = resolvePrintColorSpec(colorRegistry, decoColName ?? '', {
            tint: decoTint,
            ...(decoOverprint !== undefined ? { overprint: decoOverprint } : {}),
            isTextOrLine: true,
            ...(inkManager !== undefined ? { inkManager } : {}),
          });
          decorations.push({
            kind: deco.kind,
            ...printCharRectOf(
              colLeftMm + decoStartMm + deco.x,
              absTopMm + alignOffsetMm2 + cumulativeTopMm + sb + li * lineExtraGapMm2 + deco.y,
              deco.width,
              deco.height,
              engine.absTransform,
            ),
            color: decoCmyk,
            ...(decoColorSpec !== undefined ? { colorSpec: decoColorSpec } : {}),
          });
        }
        decoStartMm += part.width;
      }
      cumulativeTopMm += sb + lineH + sa;
    }
  }

  const ruleSegments = engine.computeColumnRuleSegments();
  const columnRules: PrintPostColumnRule[] = ruleSegments.map((seg) => {
    const transformed = printRectOf(
      absLeftMm + seg.x,
      absTopMm + seg.y1,
      0,
      seg.y2 - seg.y1,
      engine.absTransform,
    );
    const explicitRuleColor = firstNonEmptyColorName(seg.color);
    const ruleColorName = explicitRuleColor ?? firstNonEmptyColorName(effTextColorName) ?? '';
    const inheritTextPaint = explicitRuleColor === undefined;
    const ruleTint = firstTint(
      [seg.tint, inheritTextPaint ? effTextTint : undefined],
      inheritTextPaint ? effTextTint : 100,
    );
    const ruleOverprint = firstDefinedBoolean([
      seg.overprint,
      inheritTextPaint ? effTextOverprint : undefined,
    ]);
    const colorSpec = resolvePrintColorSpec(colorRegistry, ruleColorName, {
      tint: ruleTint,
      ...(ruleOverprint !== undefined ? { overprint: ruleOverprint } : {}),
      isTextOrLine: true,
      ...(inkManager !== undefined ? { inkManager } : {}),
    });
    return {
      x: transformed.x,
      y1: transformed.y,
      y2: transformed.y + transformed.height,
      width: seg.width,
      color: ruleColorName !== '' ? colorRegistry.get(ruleColorName) : { ...DEFAULT_COLOR_CMYK },
      ...(colorSpec !== undefined ? { colorSpec } : {}),
      style: seg.style,
    };
  });

  const footnoteRules: PrintPostColumnRule[] = [];
  const footprintParts = buildFootnotePrintParts({
    glyphAreas: buildFootnoteGlyphAreas(engine),
    absLeftMm,
    absTopMm,
    absTransform: engine.absTransform,
    colorRegistry,
    fontLoader,
    fnEffText: engine.resolveFootnoteEffectiveStyles().textStyle,
    fallbackTextStyle: textStyle,
    fallbackInheritStyle: inheritStyle,
    frameEffectiveText: engine.effectiveTextStyle,
    widthRatio: engine.widthRatio,
    spaceRatio: engine.spaceRatio,
    ...(inkManager !== undefined ? { inkManager } : {}),
  });
  chars.push(...footprintParts.chars);
  decorations.push(...footprintParts.decorations);
  footnoteRules.push(...footprintParts.rules);

  return [{
    data: textFrameData,
    rect: printRectOf(absLeftMm, absTopMm, parentWidthMm, parentHeightMm, engine.absTransform),
    chars,
    decorations,
    ...(columnRules.length > 0 ? { columnRules } : {}),
    ...(footnoteRules.length > 0 ? { footnoteRules } : {}),
    ...(rotationFieldOf(engine.absTransform) ? { rotation: rotationFieldOf(engine.absTransform) } : {}),
  }];
}

/**
 * 각주 영역 글자 기하(`FootnoteGlyphArea[]`)를 인쇄 parts(chars/decorations/rules)로
 * 변환하는 공유 경로 — 텍스트 프레임(`buildTextFramePrintPostData`)과 표 스토리 조각
 * 프레임 하단 스트림(`TableEngine.printPostData`)이 같은 변환을 공유한다(플랜 WU-F4).
 * 기본 스타일 폴백 체인은 기존 텍스트 프레임 경로와 동일하다 — byte-identity 회귀
 * 게이트는 기존 인쇄 스냅샷 테스트가 담당한다.
 */
export function buildFootnotePrintParts(args: {
  glyphAreas: readonly FootnoteGlyphArea[];
  absLeftMm: number;
  absTopMm: number;
  absTransform: AbsTransform | undefined;
  colorRegistry: PrintColorRegistry;
  fontLoader: { getFontFamily: (name?: string) => string };
  inkManager?: PrintColorSpecOptions["inkManager"];
  fnEffText: TextStyle;
  fallbackTextStyle?: TextStyle;
  fallbackInheritStyle?: TextStyle;
  frameEffectiveText: TextStyle;
  widthRatio: number;
  spaceRatio: number;
}): { chars: PrintPostDataChar[]; decorations: PrintPostDecoration[]; rules: PrintPostColumnRule[] } {
  const parts: { chars: PrintPostDataChar[]; decorations: PrintPostDecoration[]; rules: PrintPostColumnRule[] } = {
    chars: [],
    decorations: [],
    rules: [],
  };
  const {
    glyphAreas,
    absLeftMm,
    absTopMm,
    absTransform,
    colorRegistry,
    fontLoader,
    fnEffText,
    fallbackTextStyle,
    fallbackInheritStyle,
    frameEffectiveText,
    widthRatio,
    spaceRatio,
    inkManager,
  } = args;
  const defaultFnColor = firstNonEmptyColorName(fnEffText.color, fallbackTextStyle?.color, fallbackInheritStyle?.color) ?? '';
  const defaultFnCmyk = defaultFnColor !== '' ? colorRegistry.get(defaultFnColor) : { ...DEFAULT_COLOR_CMYK };
  const defaultFnTint = firstTint([fnEffText.colorTint, fallbackTextStyle?.colorTint, fallbackInheritStyle?.colorTint], 100);
  const defaultFnOverprint = firstDefinedBoolean([fnEffText.colorOverprint, fallbackTextStyle?.colorOverprint, fallbackInheritStyle?.colorOverprint]);
  const defaultFnFamilyName = fnEffText.fontFamily ?? fallbackTextStyle?.fontFamily ?? fallbackInheritStyle?.fontFamily;
  const defaultFnFamily = defaultFnFamilyName !== undefined ? fontLoader.getFontFamily(defaultFnFamilyName) : fontLoader.getFontFamily();
  const defaultFnWeight = fnEffText.fontWeight ?? fallbackTextStyle?.fontWeight ?? fallbackInheritStyle?.fontWeight ?? DEFAULT_FONT_WEIGHT;
  const defaultFnStyle = fnEffText.fontStyle ?? fallbackTextStyle?.fontStyle ?? fallbackInheritStyle?.fontStyle ?? DEFAULT_FONT_STYLE;

  for (const gArea of glyphAreas) {
    if (gArea.rule !== null) {
      const ruleX = absLeftMm + gArea.rule.xMm;
      const ruleW = gArea.rule.widthMm;
      const tr = printRectOf(ruleX, absTopMm + gArea.rule.yMm, ruleW, 0, absTransform);
      const explicitRuleColor = firstNonEmptyColorName(gArea.rule.colorName);
      const ruleColorName = explicitRuleColor ?? defaultFnColor;
      const ruleTint = firstTint(
        [gArea.rule.tint, explicitRuleColor === undefined ? defaultFnTint : 100],
        100,
      );
      const ruleOverprint = firstDefinedBoolean([
        gArea.rule.overprint,
        explicitRuleColor === undefined ? defaultFnOverprint : undefined,
      ]);
      const ruleSpec = resolvePrintColorSpec(colorRegistry, ruleColorName, {
        tint: ruleTint,
        ...(ruleOverprint !== undefined ? { overprint: ruleOverprint } : {}),
        isTextOrLine: true,
        ...(inkManager !== undefined ? { inkManager } : {}),
      });
      parts.rules.push({
        x: tr.x,
        x2: tr.x + tr.width,
        y1: tr.y,
        y2: tr.y,
        width: gArea.rule.weightMm,
        color: ruleColorName !== '' ? colorRegistry.get(ruleColorName) : { ...DEFAULT_COLOR_CMYK },
        ...(ruleSpec !== undefined ? { colorSpec: ruleSpec } : {}),
        style: gArea.rule.style,
      });
    }
    for (const gBlock of gArea.blocks) {
      for (const glyph of gBlock.glyphs) {
        const ist = glyph.inlineStyle;
        const chFs = glyph.fontSizeMm;
        const { name: chColName, tint: chTint } = resolveTextRunPaintColor(
          ist,
          fnEffText,
          fallbackTextStyle ?? {},
          "color",
          fallbackInheritStyle,
        );
        const chCmyk = chColName !== '' ? colorRegistry.get(chColName) : defaultFnCmyk;
        const chOverprint = firstDefinedBoolean([ist?.colorOverprint, defaultFnOverprint]);
        const chColorSpec = resolvePrintColorSpec(colorRegistry, chColName, {
          tint: chTint,
          ...(chOverprint !== undefined ? { overprint: chOverprint } : {}),
          isTextOrLine: true,
          ...(inkManager !== undefined ? { inkManager } : {}),
        });
        const outlineEm = firstFinite(
          [
            ist?.outline,
            fnEffText.outline,
            fallbackTextStyle?.outline,
            fallbackInheritStyle?.outline,
          ],
          0,
        );
        const { name: chOlColorName, tint: chOlTint } = resolveTextRunPaintColor(
          ist,
          fnEffText,
          fallbackTextStyle ?? {},
          "outline",
          fallbackInheritStyle,
        );
        // Fill and outline must resolve the exact same effective color name
        // when outlineColor is omitted; otherwise outline falls back to K100
        // while outlineColor (cmyk) uses the fill color.
        const effectiveOlColorName = chOlColorName !== '' ? chOlColorName : chColName;
        const chOlCmyk = effectiveOlColorName !== '' ? colorRegistry.get(effectiveOlColorName) : chCmyk;
        const chOlOverprint = resolveTextOutlineOverprint(
          ist,
          fnEffText,
          fallbackTextStyle ?? {},
          fallbackInheritStyle,
        );
        const chOlColorSpec = resolvePrintColorSpec(colorRegistry, effectiveOlColorName, {
          tint: chOlTint,
          ...(chOlOverprint !== undefined ? { overprint: chOlOverprint } : {}),
          isTextOrLine: true,
          ...(inkManager !== undefined ? { inkManager } : {}),
        });
        parts.chars.push({
          char: glyph.char,
          rect: printCharRectOf(
            absLeftMm + glyph.xMm,
            absTopMm + glyph.yMm,
            glyph.widthMm,
            chFs,
            absTransform,
          ),
          fontFamily: ist?.fontFamily ? fontLoader.getFontFamily(ist.fontFamily) : defaultFnFamily,
          fontSize: chFs,
          fontWeight: ist?.fontWeight ?? defaultFnWeight,
          fontStyle: ist?.fontStyle ?? defaultFnStyle,
          widthRatio: ist?.widthRatio ?? widthRatio,
          letterSpacing: ist?.letterSpacing ?? fnEffText.letterSpacing ?? frameEffectiveText.letterSpacing ?? 0,
          spaceRatio: ist?.spaceRatio ?? fnEffText.spaceRatio ?? spaceRatio,
          color: chCmyk,
          ...(chColorSpec !== undefined ? { colorSpec: chColorSpec } : {}),
          outline: outlineEm * chFs,
          outlineColor: chOlCmyk,
          ...(chOlColorSpec !== undefined ? { outlineColorSpec: chOlColorSpec } : {}),
        });
      }
      for (const deco of gBlock.decos) {
        const explicitDecoColor = firstNonEmptyColorName(deco.colorName);
        const decoColName = explicitDecoColor ?? (defaultFnColor !== '' ? defaultFnColor : undefined);
        const decoTint = explicitDecoColor !== undefined
          ? firstTint([deco.colorTint], 100)
          : firstTint([deco.colorTint, defaultFnTint], 100);
        const decoOverprint = explicitDecoColor !== undefined
          ? deco.colorOverprint
          : firstDefinedBoolean([deco.colorOverprint, defaultFnOverprint]);
        const decoSpec = resolvePrintColorSpec(colorRegistry, decoColName ?? '', {
          tint: decoTint,
          ...(decoOverprint !== undefined ? { overprint: decoOverprint } : {}),
          isTextOrLine: true,
          ...(inkManager !== undefined ? { inkManager } : {}),
        });
        parts.decorations.push({
          kind: deco.kind as PrintPostDecoration["kind"],
          ...printCharRectOf(
            absLeftMm + deco.xMm,
            absTopMm + deco.yMm,
            deco.widthMm,
            deco.heightMm,
            absTransform,
          ),
          color: decoColName !== undefined ? colorRegistry.get(decoColName) : defaultFnCmyk,
          ...(decoSpec !== undefined ? { colorSpec: decoSpec } : {}),
        });
      }
    }
  }
  return parts;
}

/**
 * 로컬 rect(부모-로컬 mm)에 소유 프레임의 S→P 아핀을 적용한 print rect를 만든다.
 *
 * 계약 (docs/ENGINE.md § 13.3): 회전이 있으면 `x`/`y`는 T·로컬 원점,
 * `width`/`height`는 로컬 크기. 회전이 없으면 기존 원점 그대로
 * (byte-identical — 기존 경로와 동일한 값).
 *
 * @param x - 로컬 원점 X (mm)
 * @param y - 로컬 원점 Y (mm)
 * @param width - 로컬 너비 (mm)
 * @param height - 로컬 높이 (mm)
 * @param transform - 소유 프레임 아핀 (undefined = 회전 없음)
 * @returns print rect
 * @throws 없음
 *
 * @example
 * ```ts
 * // 회전 30° 프레임의 로컬 원점 (10, 20)은 최종 공전 위치로 전환된다:
 * printRectOf(10, 20, 50, 30, frame.absTransform);
 * ```
 */
const printRectOf = (
  x: number,
  y: number,
  width: number,
  height: number,
  transform: AbsTransform | undefined,
): { x: number; y: number; width: number; height: number } => {
  if (!transform || isIdentityTransform(transform)) {
    return { x, y, width, height };
  }
  const p = applyTransform(transform, x, y);
  return { x: p.x, y: p.y, width, height };
}

/**
 * 유효 각도가 0(ε 이내)이면 undefined를 반환한다 (omit-when-zero 규약 —
 * print 스냅샷 byte-identity의 뼈대, docs/ENGINE.md § 13.6).
 *
 * @param transform - 소유 프레임 아핀 (undefined 허용)
 * @returns 유효 각도 (도) 또는 undefined
 * @throws 없음
 *
 * @example
 * ```ts
 * rotationFieldOf(undefined);                        // → undefined (필드 생략)
 * rotationFieldDeg(frame.absTransform) === 45;         // 회전 존재 시 각도
 * ```
 */
export function rotationFieldOf(transform: AbsTransform | undefined): number | undefined {
  if (!transform || isIdentityTransform(transform)) return undefined;
  const deg = effectiveRotationDeg(transform);
  return Math.abs(deg) < ROTATION_EPSILON_DEG ? undefined : deg;
}

/**
 * 로컬 mm 점 rect(char/deco)에 소유 프레임의 S→P 아핀을 적용한다.
 *
 * 계약 (docs/ENGINE.md § 13.3): 회전이 있으면 원점은 T·로컬 점,
 * 크기는 로컬 유지 (글자 각도는 엔트리 `rotation` 상속).
 * 회전이 없으면 기존 원점 그대로 (byte-identical).
 *
 * @param x - 로컬 X (mm)
 * @param y - 로컬 Y (mm)
 * @param width - 로컬 너비 (mm)
 * @param height - 로컬 높이 (mm)
 * @param transform - 소유 프레임 아핀 (undefined = 회전 없음)
 * @returns print rect
 * @throws 없음
 *
 * @example
 * ```ts
 * printCharRectOf(charXMm, lineTopMm, swidth, fs, engine.absTransform);
 * ```
 */
const printCharRectOf = (
  x: number,
  y: number,
  width: number,
  height: number,
  transform: AbsTransform | undefined,
): { x: number; y: number; width: number; height: number } => {
  if (!transform || isIdentityTransform(transform)) {
    return { x, y, width, height };
  }
  const p = applyTransform(transform, x, y);
  return { x: p.x, y: p.y, width, height };
}

/**
 * 변환이 병진 전용(회전 없음)인지 ε 판정한다 — 오버랩 fast-path와 동일 게이트.
 *
 * @param t - 판정할 아핀
 * @returns 회전 없음(병진 전용)이면 true
 * @throws 없음
 *
 * @example
 * ```ts
 * isIdentityTransform({ a: 1, b: 0, c: 0, d: 1, e: 10, f: 5 }); // true
 * ```
 */
const isIdentityTransform = (t: AbsTransform, epsilon: number = ROTATION_EPSILON_DEG): boolean => {
  return Math.abs(t.b) <= epsilon && Math.abs(t.c) <= epsilon;
};

/**
 * inline 콘텐츠를 plain 오프셋 범위로 슬라이싱한다 (런 경계 보존).
 *
 * 스레딩 feed-forward가 tail을 잘라 다음 프레임에 전달할 때 사용한다.
 * plain 오프셋은 `\n`을 포함한 편집 공간(plainText getter와 동일) 기준이다.
 * 런의 절반 지점 분할은 스타일이 동일한 문자열 런 내부에서만 발생하므로
 * 배치 결과에 영향이 없다.
 *
 * @param content - 원본 콘텐츠 (string 또는 인라인 런 배열)
 * @param start - 시작 plain 오프셋 (포함)
 * @param end - 끝 plain 오프셋 (제외)
 * @returns 슬라이스된 콘텐츠 배열. 빈 범위면 빈 배열.
 * @throws 없음
 */
export const sliceInlineContent = (
  content: string | (string | TextInlineData)[] | undefined,
  start: number,
  end: number,
): (string | TextInlineData)[] => {
  if (content === undefined) return [];
  const raw: (string | TextInlineData)[] = typeof content === 'string'
    ? [content]
    : content;
  const result: (string | TextInlineData)[] = [];
  let offset = 0;
  for (const item of raw) {
    if (offset >= end) break;
    const text = typeof item === 'string' ? item : item.content;
    const itemEnd = offset + text.length;
    if (itemEnd <= start) {
      offset += text.length;
      continue;
    }
    const sliceStart = Math.max(0, start - offset);
    const sliceEnd = Math.min(text.length, end - offset);
    const slice = text.slice(sliceStart, sliceEnd);
    if (slice.length > 0) {
      if (
        typeof item === 'string' ||
        (item.textInlineStyle === undefined &&
          item.characterStyleName === undefined &&
          item.variable === undefined &&
          item.footnoteId === undefined &&
          item.endnoteId === undefined &&
          item.crossReferenceId === undefined &&
          item.indexMarkerIds === undefined &&
          item.textAnchorId === undefined)
      ) {
        result.push(slice);
      } else {
        result.push({
          content: slice,
          ...(item.characterStyleName !== undefined && { characterStyleName: item.characterStyleName }),
          ...(item.textInlineStyle !== undefined && { textInlineStyle: item.textInlineStyle }),
          ...(item.variable !== undefined && { variable: item.variable }),
          ...(item.footnoteId !== undefined && { footnoteId: item.footnoteId }),
          ...(item.endnoteId !== undefined && { endnoteId: item.endnoteId }),
          ...(item.crossReferenceId !== undefined && { crossReferenceId: item.crossReferenceId }),
          ...(item.indexMarkerIds !== undefined && { indexMarkerIds: item.indexMarkerIds }),
          ...(item.textAnchorId !== undefined && { textAnchorId: item.textAnchorId }),
        });
      }
    }
    offset += text.length;
  }
  return result;
}