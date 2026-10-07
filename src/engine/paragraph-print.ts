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

import { DEFAULT_FONT_STYLE } from "@/constants";
import type {
  TextFrameData,
  PrintPostData,
  PrintPostDataChar,
  PrintPostDecoration,
  TextInlineData,
} from "@/types";
import { computeStripRange, firstNonEmpty } from "./paragraph-text-utils";
import type { TextFrameEngine } from "./text-frame-engine";
import type { AbsTransform } from "./affine-transform";
import { applyTransform, effectiveRotationDeg } from "./affine-transform";

/**
 * 좌우 밀기 탭 문자 (`\t`).
 *
 * InDesign의 Shift+Tab(좌우 밀기 탭)과 동일한 의미론을 가지는
 * 특수 마커 문자이다. 레이아웃 폭은 항상 **0**이며, `_computeCharOffsets()`
 * 후처리에서 이 문자 이후의 같은 파트 내 텍스트를 파트 오른쪽 끝에
 * 우측 정렬시키는 기준점으로 사용된다.
 *
 * 폭 0 규칙: 모든 폭 계산 경로(`_charWidthMm`, `_layoutColumnsPass`,
 * `_computeCharOffsets`, `getCharWidths`, `genCharStyle`, `genCharStyleFlat`)는
 * 이 문자를 특수 처리하여 0을 반환해야 한다. 폰트 글리프 조회 폴백
 * (`minWidthMm`)이 적용되면 의도치 않은 공백 폭이 생기므로 금지.
 */
const RIGHT_INDENT_TAB_CHAR = "\t";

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
    const alignOffsetMm = engine._computeAlignOffsetMm(col, effectiveColumnHeightMm, baseFontSizeMm, columnHeightMm);

    let cumulativeTopMm = 0;
    let hasOverflowed = false;
    for (let li = 0; li < col.length; li++) {
      const lineData = col[li];
      if (!lineData) continue;

      const lineH = lineData.lineHeight ?? defaultLineHeightMm;
      const lineMaxFs = lineData.maxFontSize ?? baseFontSizeMm;

      if (hasOverflowed) break;
      if (effectiveColumnHeightMm > 0 && cumulativeTopMm + lineH > effectiveColumnHeightMm + 1e-6) {
        hasOverflowed = true;
        break;
      }

      const lineTopMm = absTopMm + alignOffsetMm + cumulativeTopMm;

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
          if (char === RIGHT_INDENT_TAB_CHAR) continue;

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
              lineTopMm + engine._getCharVerticalOffset(lineMaxFs, charFontSize),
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

      cumulativeTopMm += lineH;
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
    const alignOffsetMm2 = engine._computeAlignOffsetMm(col, effectiveColumnHeightMm2, baseFontSizeMm2, parentHeightMm);

    let cumulativeTopMm = 0;
    for (const lineData of col) {
      if (!lineData) continue;
      const lineH = lineData.lineHeight ?? defaultLineHeightMm;
      for (const part of lineData.parts) {
        if (!part || part.content.length === 0) continue;
        for (const deco of part.decorationRects ?? []) {
          const decoCmyk = deco.colorName !== ''
            ? colorRegistry.get(deco.colorName)
            : { c: 0, m: 0, y: 0, k: 255 };
          decorations.push({
            kind: deco.kind,
            ...printCharRectOf(
              colLeftMm + part.left + deco.x,
              absTopMm + alignOffsetMm2 + cumulativeTopMm + deco.y,
              deco.width,
              deco.height,
              engine.absTransform,
            ),
            color: decoCmyk,
          });
        }
      }
      cumulativeTopMm += lineH;
    }
  }

  return [{
    data: textFrameData,
    rect: printRectOf(absLeftMm, absTopMm, parentWidthMm, parentHeightMm, engine.absTransform),
    chars,
    decorations,
    ...(rotationFieldOf(engine.absTransform) ? { rotation: rotationFieldOf(engine.absTransform) } : {}),
  }];
}

/**
 * 로컬 rect(부모-로컬 mm)에 소유 프레임의 S→P 아핀을 적용한 print rect를 만든다.
 *
 * 계약 (docs/FRAME_ROTATION.md §3.1): 회전이 있으면 `x`/`y`는 T·로컬 원점,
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
 * print 스냅샷 byte-identity의 뼈대, docs/FRAME_ROTATION.md §8).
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
 * 계약 (docs/FRAME_ROTATION.md §3.1): 회전이 있으면 원점은 T·로컬 점,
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
      if (typeof item === 'string' || item.textInlineStyle === undefined) {
        result.push(slice);
      } else {
        result.push({ content: slice, textInlineStyle: item.textInlineStyle });
      }
    }
    offset += text.length;
  }
  return result;
}