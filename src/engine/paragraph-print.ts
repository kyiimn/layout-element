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

import { DEFAULT_FONT_STYLE, INLINE_MARKER_SENTINEL, RIGHT_INDENT_TAB_CHAR } from "@/constants";
import type {
  TextFrameData,
  PrintPostData,
  PrintPostDataChar,
  PrintPostDecoration,
  PrintPostColumnRule,
  TextInlineData,
} from "@/types";
import { computeStripRange, firstNonEmpty } from "./paragraph-text-utils";
import type { TextFrameEngine } from "./text-frame-engine";
import type { AbsTransform } from "./affine-transform";
import { applyTransform, effectiveRotationDeg } from "./affine-transform";
import { lineSpaceAfterMm } from "./style-resolver";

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
  colorRegistry: { get: (name: string) => { c: number; m: number; y: number; k: number } },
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
  const defaultLineHeightMm = engine.baseLineHeight;

  for (let colIdx = 0; colIdx < columnContents.length; colIdx++) {
    const col = columnContents[colIdx];
    if (!col) continue;

    let colLeftMm = absLeftMm;
    for (let i = 0; i < colIdx; i++) {
      colLeftMm += (columnWidths[i] ?? 0) + (gaps[i] ?? 0);
    }

    const baseFontSizeMm = engine.fontSize;
    const effectiveColumnHeightMm = parentHeightMm > 0
      ? parentHeightMm + (defaultLineHeightMm - baseFontSizeMm)
      : 0;

    const columnHeightMm = parentHeightMm;
    const { alignOffsetMm, lineExtraGapMm } = engine._computeColumnVerticalLayoutMm(col, effectiveColumnHeightMm, baseFontSizeMm, columnHeightMm);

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
      if (effectiveColumnHeightMm > 0 && cumulativeTopMm + sb + lineH > effectiveColumnHeightMm + 1e-6) {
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
        const mFontSize = mStyle.fontSize ?? engine.effectiveTextStyle.fontSize!;
        const mFontWeight = mStyle.fontWeight ?? textStyle?.fontWeight ?? inheritStyle?.fontWeight ?? 400;
        const mFontStyle = mStyle.fontStyle ?? textStyle?.fontStyle ?? inheritStyle?.fontStyle ?? DEFAULT_FONT_STYLE;
        const mColorName = firstNonEmpty(mStyle.color, textStyle?.color, inheritStyle?.color);
        const mCmyk = mColorName !== '' ? colorRegistry.get(mColorName) : { c: 0, m: 0, y: 0, k: 255 };
        const mWr = mStyle.widthRatio ?? engine.widthRatio;
        const mLs = mStyle.letterSpacing ?? engine.effectiveTextStyle.letterSpacing!;
        const mSr = mStyle.spaceRatio ?? engine.spaceRatio;
        const mOutline = mStyle.outline ?? textStyle?.outline ?? inheritStyle?.outline ?? 0;
        const mOutlineColorName = firstNonEmpty(mStyle.outlineColor, textStyle?.outlineColor, inheritStyle?.outlineColor, mColorName);
        const mOutlineCmyk = mOutlineColorName !== '' ? colorRegistry.get(mOutlineColorName) : { c: 0, m: 0, y: 0, k: 255 };

        let markerCursorMm = 0;
        for (let mi = 0; mi < marker.text.length; mi++) {
          const ch = marker.text[mi]!;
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
              outline: mOutline * mFontSize,
              outlineColor: mOutlineCmyk,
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
          if (char === RIGHT_INDENT_TAB_CHAR || char === INLINE_MARKER_SENTINEL) continue;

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
            ?? engine.effectiveTextStyle.letterSpacing!;
          const spaceRatio = inlineStyle?.spaceRatio
            ?? engine.spaceRatio;

          const charFontFamilyName = inlineStyle?.fontFamily
            ?? textStyle?.fontFamily
            ?? inheritStyle?.fontFamily;
          const charFontFamily = charFontFamilyName !== undefined
            ? fontLoader.getFontFamily(charFontFamilyName)
            : fontLoader.getFontFamily();
          const charFontSize = inlineStyle?.fontSize
            ?? engine.effectiveTextStyle.fontSize!;
          const charFontWeight = inlineStyle?.fontWeight
            ?? textStyle?.fontWeight
            ?? inheritStyle?.fontWeight
            ?? 400;
          const charFontStyle = inlineStyle?.fontStyle
            ?? textStyle?.fontStyle
            ?? inheritStyle?.fontStyle
            ?? DEFAULT_FONT_STYLE;
          const colorName = firstNonEmpty(
            inlineStyle?.color,
            textStyle?.color,
            inheritStyle?.color,
          );
          const cmyk = colorName !== ''
            ? colorRegistry.get(colorName)
            : { c: 0, m: 0, y: 0, k: 255 };

          const outlineEm = inlineStyle?.outline
            ?? textStyle?.outline
            ?? inheritStyle?.outline
            ?? 0;
          const outlineColorName = firstNonEmpty(
            inlineStyle?.outlineColor,
            textStyle?.outlineColor,
            inheritStyle?.outlineColor,
            colorName,
          );
          const outlineCmyk = outlineColorName !== ''
            ? colorRegistry.get(outlineColorName)
            : { c: 0, m: 0, y: 0, k: 255 };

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
            outline: outlineEm * charFontSize,
            outlineColor: outlineCmyk,
          });
        }
        partStartMm += part.width;
      }

      cumulativeTopMm += sb + lineH + sa;
    }
  }

  const decorations: PrintPostDecoration[] = [];
  for (let colIdx = 0; colIdx < columnContents.length; colIdx++) {
    const col = columnContents[colIdx];
    if (!col) continue;

    let colLeftMm = absLeftMm;
    for (let i = 0; i < colIdx; i++) {
      colLeftMm += (columnWidths[i] ?? 0) + (gaps[i] ?? 0);
    }

    const baseFontSizeMm2 = engine.fontSize;
    const effectiveColumnHeightMm2 = parentHeightMm > 0
      ? parentHeightMm + (defaultLineHeightMm - baseFontSizeMm2)
      : 0;
    const { alignOffsetMm: alignOffsetMm2, lineExtraGapMm: lineExtraGapMm2 } = engine._computeColumnVerticalLayoutMm(col, effectiveColumnHeightMm2, baseFontSizeMm2, parentHeightMm);

    let cumulativeTopMm = 0;
    for (let li = 0; li < col.length; li++) {
      const lineData = col[li];
      if (!lineData) continue;
      const lineH = lineData.lineHeight ?? defaultLineHeightMm;
      const sb = lineData.spaceBefore ?? 0;
      const sa = lineSpaceAfterMm(lineData);
      // 글자 루프(:88-92)와 동일한 컬럼 오버플로 게이트 — 넘친 라인의 장식선까지
      // 인쇄하면 화면에 없는 밑줄/취소선이 출력된다.
      if (effectiveColumnHeightMm2 > 0 && cumulativeTopMm + sb + lineH > effectiveColumnHeightMm2 + 1e-6) {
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
          const decoCmyk = deco.colorName !== ''
            ? colorRegistry.get(deco.colorName)
            : { c: 0, m: 0, y: 0, k: 255 };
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
    return {
      x: transformed.x,
      y1: transformed.y,
      y2: transformed.y + transformed.height,
      width: seg.width,
      color: colorRegistry.get(seg.color),
      style: seg.style,
    };
  });

  const footnoteRules: PrintPostColumnRule[] = [];
  const fnAreas = engine.footnoteAreaResults;
  if (fnAreas.length > 0) {
    const colWidths = engine.columnWidths;
    const gaps = engine.gaps;
    const { textStyle: fnEffText, paragraphStyle: fnEffPara } = engine.resolveFootnoteEffectiveStyles();
    const defaultFnFs = fnEffText.fontSize ?? Math.max(2.5, (engine.effectiveTextStyle.fontSize ?? 4) * 0.8);
    const defaultFnLg = fnEffPara.lineGap ?? engine.effectiveParagraphStyle.lineGap ?? 1.25;
    const defaultFnColor = firstNonEmpty(fnEffText.color, textStyle?.color, inheritStyle?.color);
    const defaultFnCmyk = defaultFnColor !== '' ? colorRegistry.get(defaultFnColor) : { c: 0, m: 0, y: 0, k: 255 };
    const defaultFnFamilyName = fnEffText.fontFamily ?? textStyle?.fontFamily ?? inheritStyle?.fontFamily;
    const defaultFnFamily = defaultFnFamilyName !== undefined ? fontLoader.getFontFamily(defaultFnFamilyName) : fontLoader.getFontFamily();
    const defaultFnWeight = fnEffText.fontWeight ?? textStyle?.fontWeight ?? inheritStyle?.fontWeight ?? 400;
    const defaultFnStyle = fnEffText.fontStyle ?? textStyle?.fontStyle ?? inheritStyle?.fontStyle ?? DEFAULT_FONT_STYLE;
    const isSpanning = fnAreas.length === 1 && engine.columnContents.length > 1;

    let fnColLeftMm = 0;
    for (let c = 0; c < fnAreas.length; c++) {
      const fnArea = fnAreas[c]!;
      const colW = isSpanning ? parentWidthMm : (colWidths[c] ?? parentWidthMm);
      if (fnArea.blocks.length > 0) {
        if (fnArea.rule.enabled) {
          const ruleX = absLeftMm + fnColLeftMm + (fnArea.rule.leftIndentMm ?? 0);
          const ruleW = fnArea.rule.widthMm ?? colW;
          const tr = printRectOf(ruleX, absTopMm + fnArea.ruleY, ruleW, 0, engine.absTransform);
          footnoteRules.push({
            x: tr.x,
            x2: tr.x + tr.width,
            y1: tr.y,
            y2: tr.y,
            width: fnArea.rule.weightMm,
            color: colorRegistry.get(fnArea.rule.color),
            style: fnArea.rule.style,
          });
        }
        for (const blk of fnArea.blocks) {
          let fnLineTopMm = absTopMm + blk.yMm;
          for (const fnLine of blk.lines) {
            const fnLineH = fnLine.lineHeight ?? defaultFnFs * defaultFnLg;
            const fnMaxFs = fnLine.maxFontSize ?? defaultFnFs;
            let fnPartStartMm = 0;
            for (let pi = 0; pi < fnLine.parts.length; pi++) {
              const part = fnLine.parts[pi]!;
              if (part.content.length === 0) {
                fnPartStartMm += part.left + part.width;
                continue;
              }
              fnPartStartMm += part.left;
              const partAbsLeft = absLeftMm + fnColLeftMm + fnPartStartMm;
              const charOffsets = part.charOffsets;
              const { stripStart, stripEnd } = computeStripRange(part, fnLine, pi);
              for (let j = stripStart; j < stripEnd; j++) {
                const ch = part.content[j];
                if (!ch || ch === '\r' || ch === RIGHT_INDENT_TAB_CHAR || ch === INLINE_MARKER_SENTINEL) continue;
                const ist = part.inlineStyles?.[j];
                const chFs = ist?.fontSize ?? defaultFnFs;
                const k = j - stripStart;
                const chX = partAbsLeft + (charOffsets !== undefined && k < charOffsets.length ? (charOffsets[k] ?? 0) : 0);
                const { swidth } = engine.getCharWidths(ch, { fontSize: chFs, ...ist });
                const chColName = firstNonEmpty(ist?.color, defaultFnColor);
                const chCmyk = chColName !== '' ? colorRegistry.get(chColName) : defaultFnCmyk;
                const chOlColorName = firstNonEmpty(ist?.outlineColor, chColName);
                const chOlCmyk = chOlColorName !== '' ? colorRegistry.get(chOlColorName) : chCmyk;
                chars.push({
                  char: ch,
                  rect: printCharRectOf(
                    chX,
                    fnLineTopMm + engine._getCharVerticalOffset(fnMaxFs, chFs, ist?.baselineShift ?? 0),
                    swidth,
                    chFs,
                    engine.absTransform,
                  ),
                  fontFamily: ist?.fontFamily ? fontLoader.getFontFamily(ist.fontFamily) : defaultFnFamily,
                  fontSize: chFs,
                  fontWeight: ist?.fontWeight ?? defaultFnWeight,
                  fontStyle: ist?.fontStyle ?? defaultFnStyle,
                  widthRatio: ist?.widthRatio ?? engine.widthRatio,
                  letterSpacing: ist?.letterSpacing ?? fnEffText.letterSpacing ?? engine.effectiveTextStyle.letterSpacing!,
                  spaceRatio: ist?.spaceRatio ?? fnEffText.spaceRatio ?? engine.spaceRatio,
                  color: chCmyk,
                  outline: (ist?.outline ?? 0) * chFs,
                  outlineColor: chOlCmyk,
                });
              }
              for (const deco of part.decorationRects ?? []) {
                const decoColName = firstNonEmpty(deco.colorName, defaultFnColor);
                const decoColor = decoColName !== '' ? colorRegistry.get(decoColName) : defaultFnCmyk;
                decorations.push({
                  kind: deco.kind,
                  ...printCharRectOf(
                    partAbsLeft + deco.x,
                    fnLineTopMm + deco.y,
                    deco.width,
                    deco.height,
                    engine.absTransform,
                  ),
                  color: decoColor,
                });
              }
              fnPartStartMm += part.width;
            }
            fnLineTopMm += fnLineH;
          }
        }
      }
      fnColLeftMm += colW + (gaps[c] ?? 0);
    }
  }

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
function printRectOf(
  x: number,
  y: number,
  width: number,
  height: number,
  transform: AbsTransform | undefined,
): { x: number; y: number; width: number; height: number } {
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
function rotationFieldOf(transform: AbsTransform | undefined): number | undefined {
  if (!transform || isIdentityTransform(transform)) return undefined;
  const deg = effectiveRotationDeg(transform);
  return Math.abs(deg) < 1e-9 ? undefined : deg;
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
function printCharRectOf(
  x: number,
  y: number,
  width: number,
  height: number,
  transform: AbsTransform | undefined,
): { x: number; y: number; width: number; height: number } {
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
function isIdentityTransform(t: AbsTransform, epsilon: number = 1e-9): boolean {
  return Math.abs(t.b) <= epsilon && Math.abs(t.c) <= epsilon;
}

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
export function sliceInlineContent(
  content: string | (string | TextInlineData)[] | undefined,
  start: number,
  end: number,
): (string | TextInlineData)[] {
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