/**
 * TextFrameEngine canvas 드로잉 명령 빌더 — 모듈 함수.
 *
 * TEXT_ENGINE.md §28.2 (구 CANVAS_RENDERING.md §3.2): DrawCommand는 굵기·색상을 내장하지
 * 않고 `runStyleRef`(live inlineStyles 참조)를 보유한다 — 폰트/색상은
 * 페인트 시점에 해석하며 구조적으로 stale 불가능하다. 좌표는 printPostData와
 * 동일 워크(charOffsets 소비·strip 규칙·탭 스킵·오버플로 게이팅)로 mm
 * 단위로 산출하고 px 변환은 하지 않는다 (엔진-우선: mm 단일 소스).
 *
 * 소비처:
 * - `text-frame-engine.ts` — `drawList` 게터 위임 + `export` 재-export
 *
 * @file src/engine/paragraph-canvas.ts
 */

import { INLINE_MARKER_SENTINEL, RIGHT_INDENT_TAB_CHAR } from "@/constants";
import { computeStripRange, firstNonEmpty } from "./paragraph-text-utils";
import { lineSpaceAfterMm } from "./style-resolver";
import type { TextInlineStyle, TextLineData, TextVariableKind } from "@/types";
import type { TextFrameEngine } from "./text-frame-engine";

/**
 * canvas paint가 페인트 시점에 해석하는 글자 런 스타일 참조.
 *
 * 굵기/색상/폰트는 명령에 내장하지 않는다 — live 참조만 보유하므로
 * 굵게/색상 주입 후 캐시 히트가 발생해도 페인트가 항상 현재 스타일을
 * 반영한다 (§3.2 결함 방어). `undefined` 필드는 페인트 시점에 문단
 * effective 스타일로 폴백한다 (printPostData와 동일 체인).
 */
export type DrawRunStyleRef = {
  /** 이 글자의 인라인 런 스타일 (live 참조 — 파트 inlineStyles 배열의 요소) */
  inlineStyle: import("@/types").TextInlineStyle | undefined;
  /** 문단 단위 폴백 소스 (paint 시점 해석용) */
  textFrame: {
    textStyle: import("@/types").TextStyle;
    inheritStyle: import("./types").InheritStyle | undefined;
  };
};

/**
 * canvas 드로잉 명령. mm 단위 — px 변환은 paint 시점에 ppm×scale로 수행.
 */
export type DrawCommand =
  | {
      kind: 'char';
      /** 글자 (공백·탭은 드로잉 생략 — 좌표만 소비) */
      char: string;
      /** 파트 기준 글자 좌측 오프셋 (mm) */
      charOffsetMm: number;
      /** 라인 좌측 절대 오프셋 (mm — parentAbsRect.absLeft + columnLeft) */
      lineLeftMm: number;
      /** 라인 상단 절대 오프셋 (mm — parentAbsRect.absTop + alignOffset + cumulativeTop) */
      lineTopMm: number;
      /** 배치 소비 폭 (mm — swidth) */
      widthMm: number;
      /** 글자 폰트 크기 (mm — rect height와 baseline 산출에 소비) */
      fontSizeMm: number;
      /** 라인 최대 폰트 크기 (mm — 하단 앵커 vertical offset 산출용) */
      lineMaxFontSizeMm: number;
      /** 베이스라인 수직 이동 (mm, 양수 = 위첨자, 음수 = 아래첨자) */
      baselineShiftMm?: number;
      /** 페인트 시점 해석 스타일 참조 */
      runStyle: DrawRunStyleRef;
      /** 걸침 마킹 — 페인트가 컬럼 밖 돌출 위치를 그린다 */
      hangs: 'start' | 'end' | undefined;
    }
  | {
      kind: 'deco';
      /** 장식선 종류 */
      decoKind: 'underline' | 'breakline';
      /** 파트 기준 x (mm) */
      xMm: number;
      /** 라인 상단 기준 y (mm) */
      yMm: number;
      widthMm: number;
      heightMm: number;
      /** 색상 이름 (페인트 시점에 ColorRegistry가 hex로 해석 — bake 금지) */
      colorName: string;
    }
  | {
      kind: 'variable';
      /** 변수 토큰 종류 */
      varKind: TextVariableKind;
      /** 문단 프레임 로컬 기준 좌측 x (mm) */
      xMm: number;
      /** 문단 프레임 로컬 기준 상단 y (mm) */
      yMm: number;
      widthMm: number;
      heightMm: number;
    }
  | {
      kind: 'marker';
      /** 마커 종류 (색인 ^ 또는 텍스트 앵커 ⚓) */
      markerKind: 'indexMarker' | 'textAnchor';
      xMm: number;
      yMm: number;
      widthMm: number;
      heightMm: number;
    }
  | {
      kind: 'footnoteRule';
      xMm: number;
      yMm: number;
      widthMm: number;
      weightMm: number;
      style: 'solid' | 'dashed' | 'dotted';
      colorName: string;
    };

/**
 * buildTextFrameDrawList 결과 — 문단 1개의 전체 드로잉 명령 목록.
 */
export type TextFrameDrawList = {
  /** 글자 명령 (공백·탭 제외 — 좌표만 소비하므로 드로잉 명령에서 생략) */
  chars: Extract<DrawCommand, { kind: 'char' }>[];
  /** 장식선 명령 (underline/breakline) */
  decos: Extract<DrawCommand, { kind: 'deco' }>[];
  /** 동적 텍스트 변수 토큰 가이드 명령 (visibleGuide=true일 때만 페인트) */
  variables?: Extract<DrawCommand, { kind: 'variable' }>[];
  /** 색인/텍스트 앵커 마커 가이드 명령 (visibleGuide=true일 때만 페인트) */
  markers?: Extract<DrawCommand, { kind: 'marker' }>[];
  /** 각주 구분선 명령 */
  footnoteRules?: Extract<DrawCommand, { kind: 'footnoteRule' }>[];
  /**
   * 라인 단위 명령 경계 (⑧ 레버 2 — drawList diff 캐시의 재사용 인덱스).
   * 재래핑(라인 파문) 프레임의 라인 중 대다수(실측 99.2%)는 내용 불변 —
   * 다음 buildTextFrameDrawList 호출에서 라인 동등 판정(true)이면 이
   * 구간의 명령 객체를 그대로 재사용한다 (참조 공유 — 명령 객체의
   * 신규 할당 제거 = GC Scavenger 부하 절감).
   */
  lineSpans?: LineSpan[];
};

/**
 * 라인 1개의 명령 경계 + 동등 판정 좌표.
 */
export type LineSpan = {
  /** 컬럼 인덱스 */
  colIdx: number;
  /** 컬럼 내 라인 인덱스 */
  lineIdx: number;
  /** chars 배열 내 시작/끝 (end 배타) */
  start: number;
  end: number;
  /** decos 배열 내 시작/끝 (end 배타) */
  decoStart: number;
  decoEnd: number;
  /** variables 배열 내 시작/끝 (end 배타) */
  varStart?: number;
  varEnd?: number;
  /** 라인 상단 절대 mm (라인 소속 판정 — cumulativeTop 변화 감지) */
  lineTopMm: number;
  /** 이 스팬이 산출된 라인 데이터 (동등 판정 소스 — live 참조) */
  lineData: TextLineData;
};

/**
 * 두 라인 데이터의 내용 동등 판정 — GC-free 값 비교 (⑧ 레버 2).
 *
 * 재래핑은 항상 새 parts/content 배열을 만들므로 참조 비교는 무효 — 이 함수가
 * 유일한 동등 판정이다. 라인 파문에서 대다수 라인은 내용이 불변(실측 99.2%)
 * 이므로 이 비교를 통과한 라인의 명령 객체는 이전 drawList에서 공유된다.
 * 비교는 요소별 값 비교(문자열 !==, 숫자 !==)라 할당이 없다.
 *
 * @param prev - 이전 배치의 라인 데이터
 * @param next - 새 배치의 라인 데이터
 * @param prevTop - 이전 라인의 절대 top (mm)
 * @param nextTop - 새 라인의 절대 top (mm)
 * @returns 내용·좌표가 동등하면 true
 * @throws 없음
 *
 * @example
 * ```ts
 * // 파문 프레임의 불변 라인 판정 — true면 명령 재사용
 * if (lineEquals(prevLine, nextLine, prevTop, nextTop)) reuse(prevSpan);
 * ```
 */
const inlineStyleEquals = (
  sa: TextInlineStyle | undefined,
  sb: TextInlineStyle | undefined,
): boolean => {
  if (sa === sb) return true;
  if (!sa || !sb) return false;
  return (
    sa.fontSize === sb.fontSize &&
    sa.fontWeight === sb.fontWeight &&
    sa.fontStyle === sb.fontStyle &&
    sa.color === sb.color &&
    sa.letterSpacing === sb.letterSpacing &&
    sa.widthRatio === sb.widthRatio &&
    sa.spaceRatio === sb.spaceRatio &&
    sa.underline === sb.underline &&
    sa.breakline === sb.breakline &&
    sa.outline === sb.outline &&
    sa.fontFamily === sb.fontFamily &&
    sa.outlineColor === sb.outlineColor
  );
};

function lineEquals(
  prev: TextLineData,
  next: TextLineData,
  prevTop: number,
  nextTop: number,
): boolean {
  if (prevTop !== nextTop) return false;
  if (prev.parts.length !== next.parts.length) return false;
  if ((prev.lineHeight ?? -1) !== (next.lineHeight ?? -1)) return false;
  if ((prev.maxFontSize ?? -1) !== (next.maxFontSize ?? -1)) return false;
  if ((prev.spaceBefore ?? 0) !== (next.spaceBefore ?? 0)) return false;
  if ((prev.spaceAfter ?? 0) !== (next.spaceAfter ?? 0)) return false;
  if ((prev.endOfBlock ?? undefined) !== (next.endOfBlock ?? undefined)) return false;
  if ((prev.endOfText ?? undefined) !== (next.endOfText ?? undefined)) return false;
  if ((prev.clampTruncated ?? undefined) !== (next.clampTruncated ?? undefined)) return false;
  if (prev.listMarker === undefined !== (next.listMarker === undefined)) return false;
  if (prev.listMarker && next.listMarker) {
    if (
      prev.listMarker.text !== next.listMarker.text ||
      prev.listMarker.x !== next.listMarker.x ||
      prev.listMarker.width !== next.listMarker.width ||
      !inlineStyleEquals(prev.listMarker.style, next.listMarker.style)
    ) {
      return false;
    }
  }
  for (let pi = 0; pi < prev.parts.length; pi++) {
    const a = prev.parts[pi];
    const b = next.parts[pi];
    if (!a || !b) return false;
    if (a.left !== b.left || a.width !== b.width) return false;
    if (a.content.length !== b.content.length) return false;
    for (let j = 0; j < a.content.length; j++) {
      if (a.content[j] !== b.content[j]) return false;
    }
    // charOffsets — 정렬 산출값 요소 비교 (undefined/undefined는 동일 취급)
    if (a.charOffsets === undefined !== (b.charOffsets === undefined)) return false;
    if (a.charOffsets && b.charOffsets) {
      if (a.charOffsets.length !== b.charOffsets.length) return false;
      for (let j = 0; j < a.charOffsets.length; j++) {
        if (a.charOffsets[j] !== b.charOffsets[j]) return false;
      }
    }
    // inlineStyles — 참조 동등 우선(런 객체가 재래핑에서 유지되는 일반 케이스),
    // 달라지면 undefined/정의 여부 + 필드 얕은 비교 폴백.
    if (a.inlineStyles === undefined !== (b.inlineStyles === undefined)) return false;
    if (a.inlineStyles && b.inlineStyles) {
      if (a.inlineStyles.length !== b.inlineStyles.length) return false;
      for (let j = 0; j < a.inlineStyles.length; j++) {
        if (!inlineStyleEquals(a.inlineStyles[j], b.inlineStyles[j])) return false;
      }
    }
    // hangs — 걸침 마킹 요소 비교 (대다수 라인은 undefined — O(1) 스킵)
    if (a.hangs === undefined !== (b.hangs === undefined)) return false;
    if (a.hangs && b.hangs) {
      if (a.hangs.length !== b.hangs.length) return false;
      for (let j = 0; j < a.hangs.length; j++) {
        if (a.hangs[j] !== b.hangs[j]) return false;
      }
    }
    // decorationRects — 장식선 구간 비교 누락 시 stale deco 명령 공유 (참조
    // 동등 우선 + 요소 비교 폴백 — 대다수 라인은 undefined — O(1) 스킵)
    if (a.decorationRects === undefined !== (b.decorationRects === undefined)) return false;
    if (a.decorationRects && b.decorationRects) {
      if (a.decorationRects !== b.decorationRects) {
        if (a.decorationRects.length !== b.decorationRects.length) return false;
        for (let j = 0; j < a.decorationRects.length; j++) {
          const da = a.decorationRects[j];
          const db = b.decorationRects[j];
          if (da === db) continue;
          if (da?.kind !== db?.kind || da?.x !== db?.x || da?.y !== db?.y
            || da?.width !== db?.width || da?.height !== db?.height
            || da?.colorName !== db?.colorName) return false;
        }
      }
    }
    if (a.variableRects === undefined !== (b.variableRects === undefined)) return false;
    if (a.variableRects && b.variableRects) {
      if (a.variableRects !== b.variableRects) {
        if (a.variableRects.length !== b.variableRects.length) return false;
        for (let j = 0; j < a.variableRects.length; j++) {
          const va = a.variableRects[j];
          const vb = b.variableRects[j];
          if (va === vb) continue;
          if (va?.kind !== vb?.kind || va?.x !== vb?.x || va?.y !== vb?.y
            || va?.width !== vb?.width || va?.height !== vb?.height) return false;
        }
      }
    }
  }
  return true;
}

/**
 * 문단 1개의 canvas 드로잉 명령 목록을 생성한다.
 *
 * `buildTextFramePrintPostData`와 동일 워크를 수행하되 (a) px 변환 없이 mm
 * 유지, (b) 폰트/색상을 해석하지 않고 runStyleRef로 참조만 보유, (c) 공백·탭은
 * 명령에서 제외한다. 걸침 글자도 배치 좌표(charOffsets)를 그대로 소비한다 —
 * 걸친 글자의 charOffset은 파트 경계 밖 값(partWidth - 0.5×w₀ 또는 -swidth)이므로
 * 페인트가 그대로 컬럼 밖에 그린다.
 *
 * ⑧ 레버 2 — `previous`가 주어지면 라인 단위 동등 판정(lineEquals)으로 내용
 * 불변 라인의 명령 객체를 공유하여 재구성 대상을 변화 라인으로 한정한다(실측:
 * 재래핑 프레임의 라인 불변율 99.2% — 명령 객체 신규 할당의 대부분 제거).
 *
 * @param engine - 배치 완료된 TextFrameEngine (columnContents 조회에 소비)
 * @param previous - 이전 drawList (라인 재사용 소스 — 생략 시 전체 재구성)
 * @returns 드로잉 명령 목록
 * @throws 없음 — 배치 전(빈 columnContents)이면 빈 목록
 */
export function buildTextFrameDrawList(
  engine: TextFrameEngine,
  previous: TextFrameDrawList | null = null,
): TextFrameDrawList {
  const chars: TextFrameDrawList['chars'] = [];
  const decos: TextFrameDrawList['decos'] = [];
  const variables: NonNullable<TextFrameDrawList['variables']> = [];
  const markers: NonNullable<TextFrameDrawList['markers']> = [];
  const lineSpans: NonNullable<TextFrameDrawList['lineSpans']> = [];
  const columnContents = engine.columnContents;
  const columnWidths = engine.columnWidths;
  const gaps = engine.gaps;
  const inheritStyle = engine.inheritStyle;
  const textStyle = engine.textStyle;
  const defaultLineHeightMm = engine.baseLineHeight;
  const paragraphStyleRef = { textStyle, inheritStyle };
  // 이전 drawList의 라인 명령 위치 맵 — (colIdx, lineIdx) → LineSpan (⑧).
  const prevSpans = new Map<number, LineSpan>();
  if (previous?.lineSpans) {
    for (const span of previous.lineSpans) {
      prevSpans.set(span.colIdx * 10000 + span.lineIdx, span);
    }
  }

  for (let colIdx = 0; colIdx < columnContents.length; colIdx++) {
    const col = columnContents[colIdx];
    if (!col) continue;

    let colLeftMm = 0;
    for (let i = 0; i < colIdx; i++) {
      colLeftMm += (columnWidths[i] ?? 0) + (gaps[i] ?? 0);
    }

    const baseFontSizeMm = engine.fontSize;
    const parentHeightMm = inheritStyle?.parentHeight ?? 0;
    const effectiveColumnHeightMm = parentHeightMm > 0
      ? parentHeightMm + (defaultLineHeightMm - baseFontSizeMm)
      : 0;
    const { alignOffsetMm, lineExtraGapMm } = engine._computeColumnVerticalLayoutMm(col, effectiveColumnHeightMm, baseFontSizeMm, parentHeightMm);

    let cumulativeTopMm = 0;
    let hasOverflowed = false;
    for (let li = 0; li < col.length; li++) {
      const lineData: TextLineData | undefined = col[li];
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

      const lineTopMm = alignOffsetMm + cumulativeTopMm + sb + li * lineExtraGapMm;

      // ⑧ 레버 2 — 라인 재사용 판정: 이전 drawList의 동일 (컬럼, 라인 인덱스) 스팬에서
      // 라인 데이터가 내용 동등(lineEquals)이면 이 구간의 명령 객체를 그대로 공유한다 —
      // 명령 객체 신규 할당 0. 라인 명령은 (lineLeftMm, lineTopMm)이 bake되어 있으므로
      // 스팬 조회도 (컬럼, 라인 인덱스) 기준이고, lineTop이 다르면(라인 수 변화로
      // cumulativeTop이 이동) 판정 실패 — 재구성.
      const prevSpan = prevSpans.get(colIdx * 10000 + li);
      if (prevSpan && lineEquals(prevSpan.lineData, lineData, prevSpan.lineTopMm, lineTopMm)) {
        // 라인 내용 불변 — 명령 객체 공유 (slice 복사, 객체 할당 없음)
        const reuseStart = chars.length;
        const reuseDecoStart = decos.length;
        const reuseVarStart = variables.length;
        for (let ci = prevSpan.start; ci < prevSpan.end; ci++) {
          chars.push(previous!.chars[ci]);
        }
        for (let di = prevSpan.decoStart; di < prevSpan.decoEnd; di++) {
          decos.push(previous!.decos[di]);
        }
        if (previous?.variables && prevSpan.varStart !== undefined && prevSpan.varEnd !== undefined) {
          for (let vi = prevSpan.varStart; vi < prevSpan.varEnd; vi++) {
            variables.push(previous.variables[vi]);
          }
        }
        // 스팬 경계는 **새 chars/decos 배열의 인덱스**로 기록한다 — 이전
        // 배열의 인덱스(prevSpan.start/end)를 재기록하면 재구성 라인 수 차이로
        // 이후 스팬의 [start, end)가 어긋나 paint slice가 다른 라인의 명령을
        // 그리는 **라인 겹침**이 발생한다 (실측: Shift+Tab 후 6컬럼 문단의
        // 라인 438 중 193 명령↔라인 데이터 어긋남).
        lineSpans.push({ colIdx, lineIdx: li, start: reuseStart, end: chars.length, decoStart: reuseDecoStart, decoEnd: decos.length, varStart: reuseVarStart, varEnd: variables.length, lineTopMm, lineData });
        cumulativeTopMm += sb + lineH + sa;
        continue;
      }
      const spanCharsStart = chars.length;
      const spanDecosStart = decos.length;
      const spanVarsStart = variables.length;

      if (lineData.firstOfBlock === true && lineData.listMarker !== undefined) {
        const marker = lineData.listMarker;
        const mStyle = marker.style;
        const mFontSize = mStyle.fontSize ?? engine.effectiveTextStyle.fontSize!;
        let markerCursorMm = 0;
        for (let mi = 0; mi < marker.text.length; mi++) {
          const ch = marker.text[mi]!;
          const chW = marker.charWidths[mi] ?? engine.getCharWidths(ch, mStyle).swidth;
          if (ch.length > 0 && ch !== ' ') {
            chars.push({
              kind: 'char',
              char: ch,
              charOffsetMm: markerCursorMm,
              lineLeftMm: colLeftMm + marker.x,
              lineTopMm,
              widthMm: chW,
              fontSizeMm: mFontSize,
              lineMaxFontSizeMm: lineMaxFs,
              runStyle: { inlineStyle: mStyle, textFrame: paragraphStyleRef },
              hangs: undefined,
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

        const { content, charOffsets, inlineStyles, hangs } = part;

        const { stripStart, stripEnd } = computeStripRange(part, lineData, pi);

        for (let j = stripStart; j < stripEnd; j++) {
          const char = content[j];
          if (!char || char.length === 0) continue;
          if (char === RIGHT_INDENT_TAB_CHAR || char === INLINE_MARKER_SENTINEL) continue;
          // 공백은 드로잉 생략 — 히트테스트/커서는 엔진 getOffsetFromPoint가
          // 좌표를 소유하므로 명령 목록에 넣지 않는다 (§4.1).
          if (char === ' ') continue;

          const k = j - stripStart;
          const charOffsetMm = charOffsets !== undefined && k < charOffsets.length
            ? (charOffsets[k] ?? 0)
            : 0;

          const inlineStyle = inlineStyles?.[j];
          const { swidth } = engine.getCharWidths(char, inlineStyle);

          chars.push({
            kind: 'char',
            char,
            charOffsetMm,
            lineLeftMm: colLeftMm + partAbsLeftMm,
            lineTopMm,
            widthMm: swidth,
            fontSizeMm: inlineStyle?.fontSize ?? engine.effectiveTextStyle.fontSize!,
            lineMaxFontSizeMm: lineMaxFs,
            ...(inlineStyle?.baselineShift !== undefined && { baselineShiftMm: inlineStyle.baselineShift }),
            runStyle: { inlineStyle, textFrame: paragraphStyleRef },
            hangs: hangs?.[j],
          });
        }
        partStartMm += part.width;
      }

      // deco.x는 파트 로컬 좌표다 — 글자 루프와 동일하게 left+width를 누적해야
      // 둘째 파트부터 어긋나지 않는다 (part.left는 이전 파트 끝에서의 갭).
      let decoStartMm = 0;
      for (const part of lineData.parts) {
        if (!part || part.content.length === 0) {
          if (part) decoStartMm += part.left + part.width;
          continue;
        }
        decoStartMm += part.left;
        for (const deco of part.decorationRects ?? []) {
          decos.push({
            kind: 'deco',
            decoKind: deco.kind,
            xMm: colLeftMm + decoStartMm + deco.x,
            yMm: lineTopMm + deco.y,
            widthMm: deco.width,
            heightMm: deco.height,
            colorName: firstNonEmpty(deco.colorName, ''),
          });
        }
        for (const varRect of part.variableRects ?? []) {
          variables.push({
            kind: 'variable',
            varKind: varRect.kind,
            xMm: colLeftMm + decoStartMm + varRect.x,
            yMm: lineTopMm + varRect.y,
            widthMm: varRect.width,
            heightMm: varRect.height,
          });
        }
        for (const mr of part.markerRects ?? []) {
          markers.push({
            kind: 'marker',
            markerKind: mr.kind,
            xMm: colLeftMm + decoStartMm + mr.x,
            yMm: lineTopMm + mr.y,
            widthMm: mr.height,
            heightMm: mr.height,
          });
        }
        decoStartMm += part.width;
      }

      lineSpans.push({ colIdx, lineIdx: li, start: spanCharsStart, end: chars.length, decoStart: spanDecosStart, decoEnd: decos.length, varStart: spanVarsStart, varEnd: variables.length, lineTopMm, lineData });
      cumulativeTopMm += sb + lineH + sa;
    }
  }

  // 각주 영역 (구분선 + 각주 글자 + 장식선)
  const footnoteRules: Extract<DrawCommand, { kind: 'footnoteRule' }>[] = [];
  const fnAreas = engine.footnoteAreaResults;
  if (fnAreas.length > 0) {
    const fnStyles = engine.resolveFootnoteEffectiveStyles();
    const fnStyleRef = {
      textStyle: fnStyles.textStyle,
      inheritStyle: paragraphStyleRef.inheritStyle,
    };
    const defaultFnFs = fnStyles.textStyle.fontSize ?? Math.max(2.5, (engine.effectiveTextStyle.fontSize ?? 4) * 0.8);
    const defaultFnLg = fnStyles.paragraphStyle.lineGap ?? engine.effectiveParagraphStyle.lineGap ?? 1.25;
    const isSpanning = fnAreas.length === 1 && engine.columnContents.length > 1;
    const totalFrameW = columnWidths.reduce((a, b) => a + b, 0) + gaps.reduce((a, b) => a + b, 0);

    let fnColLeftMm = 0;
    for (let c = 0; c < fnAreas.length; c++) {
      const fnArea = fnAreas[c]!;
      const colW = isSpanning ? totalFrameW : (columnWidths[c] ?? 0);
      if (fnArea.blocks.length > 0) {
        if (fnArea.rule.enabled) {
          footnoteRules.push({
            kind: 'footnoteRule',
            xMm: fnColLeftMm + (fnArea.rule.leftIndentMm ?? 0),
            yMm: fnArea.ruleY,
            widthMm: fnArea.rule.widthMm ?? colW,
            weightMm: fnArea.rule.weightMm,
            style: fnArea.rule.style,
            colorName: fnArea.rule.color,
          });
        }
        for (const blk of fnArea.blocks) {
          let fnLineTopMm = blk.yMm;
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
              const partAbsLeftMm = fnPartStartMm;
              const { stripStart, stripEnd } = computeStripRange(part, fnLine, pi);
              for (let j = stripStart; j < stripEnd; j++) {
                const ch = part.content[j];
                if (!ch || ch === '\r' || ch === RIGHT_INDENT_TAB_CHAR || ch === INLINE_MARKER_SENTINEL || ch === ' ') continue;
                const ist = part.inlineStyles?.[j];
                const chFs = ist?.fontSize ?? defaultFnFs;
                const k = j - stripStart;
                const chX = part.charOffsets !== undefined && k < part.charOffsets.length ? (part.charOffsets[k] ?? 0) : 0;
                const { swidth } = engine.getCharWidths(ch, { fontSize: chFs, ...ist });
                chars.push({
                  kind: 'char',
                  char: ch,
                  charOffsetMm: chX,
                  lineLeftMm: fnColLeftMm + partAbsLeftMm,
                  lineTopMm: fnLineTopMm,
                  widthMm: swidth,
                  fontSizeMm: chFs,
                  lineMaxFontSizeMm: fnMaxFs,
                  ...(ist?.baselineShift !== undefined && { baselineShiftMm: ist.baselineShift }),
                  runStyle: { inlineStyle: ist, textFrame: fnStyleRef },
                  hangs: undefined,
                });
              }
              for (const deco of part.decorationRects ?? []) {
                decos.push({
                  kind: 'deco',
                  decoKind: deco.kind,
                  xMm: fnColLeftMm + partAbsLeftMm + deco.x,
                  yMm: fnLineTopMm + deco.y,
                  widthMm: deco.width,
                  heightMm: deco.height,
                  colorName: firstNonEmpty(deco.colorName, ''),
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

  return {
    chars,
    decos,
    ...(variables.length > 0 && { variables }),
    ...(markers.length > 0 && { markers }),
    ...(footnoteRules.length > 0 && { footnoteRules }),
    lineSpans,
  };
}