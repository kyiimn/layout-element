/**
 * 다단 컬럼 라인·파트 순회 이터레이터 SSOT (Layer 2, DOM-free).
 *
 * `paragraph-canvas.ts`와 `paragraph-print.ts`의 컬럼 X 좌표 누적,
 * 유효 컬럼 높이, 수직 정렬 오프셋, 오버플로 컷오프, 파트 커서 누적을 통합한다.
 * `TextFrameEngine` 값 import 금지 (`import type` 전용).
 *
 * @file src/engine/paragraph-column-iterator.ts
 */

import type { TextLineData } from "@/types";
import { lineSpaceAfterMm } from "./style-resolver";

/** 오버플로 높이 판정 공통 허용 오차 (mm). */
export const OVERFLOW_EPSILON_MM = 1e-6;

export type TextLinePartData = TextLineData["parts"][number];

export interface ColumnLayoutEngineLike {
  readonly columnContents: readonly (readonly TextLineData[] | undefined)[];
  readonly columnWidths: readonly number[];
  readonly gaps: readonly number[];
  readonly fontSize: number;
  readonly baseLineHeight: number;
  _effectiveColumnHeightMm(colIdx: number): number;
  _bodyColumnHeightMm(colIdx: number): number;
  _computeColumnVerticalLayoutMm(
    col: TextLineData[],
    effectiveColumnHeightMm: number,
    baseFontSizeMm: number,
    bodyColumnHeightMm: number,
  ): { alignOffsetMm: number; lineExtraGapMm: number };
}

export interface ColumnLineStep {
  readonly colIdx: number;
  readonly colLeftMm: number;
  readonly lineIdx: number;
  readonly lineData: TextLineData;
  readonly lineH: number;
  readonly sb: number;
  readonly sa: number;
  readonly lineTopMm: number;
}

export interface LinePartStep {
  readonly partIndex: number;
  readonly part: TextLinePartData;
  /** 라인 내 누적 시작 X (mm), `part.left` 포함. */
  readonly partLeftMm: number;
}

/**
 * 모든 컬럼의 가시 라인을 순회하며 컬럼 X·수직 정렬·오버플로 컷오프를 일관되게 산출한다.
 */
export function* iterColumnLines(
  engine: ColumnLayoutEngineLike,
  baseLeftMm: number,
  baseTopMm: number,
  baseFontSizeMm: number = engine.fontSize,
): Generator<ColumnLineStep> {
  const columnContents = engine.columnContents;
  const columnWidths = engine.columnWidths;
  const gaps = engine.gaps;
  const defaultLineHeightMm = engine.baseLineHeight;

  let colLeftMm = baseLeftMm;
  for (let colIdx = 0; colIdx < columnContents.length; colIdx++) {
    const col = columnContents[colIdx];
    if (col) {
      const effHeight = engine._effectiveColumnHeightMm(colIdx);
      const effectiveColumnHeightMm = effHeight === Number.NEGATIVE_INFINITY ? 0 : effHeight;
      const bodyColumnHeightMm = engine._bodyColumnHeightMm(colIdx);
      const { alignOffsetMm, lineExtraGapMm } = engine._computeColumnVerticalLayoutMm(
        col as TextLineData[],
        effectiveColumnHeightMm,
        baseFontSizeMm,
        bodyColumnHeightMm,
      );

      let cumulativeTopMm = 0;
      for (let li = 0; li < col.length; li++) {
        const lineData = col[li];
        if (!lineData) continue;
        const lineH = lineData.lineHeight ?? defaultLineHeightMm;
        const sb = lineData.spaceBefore ?? 0;
        const sa = lineSpaceAfterMm(lineData);
        if (cumulativeTopMm + sb + lineH > effHeight + OVERFLOW_EPSILON_MM) break;
        const lineTopMm = baseTopMm + alignOffsetMm + cumulativeTopMm + sb + li * lineExtraGapMm;
        yield {
          colIdx,
          colLeftMm,
          lineIdx: li,
          lineData,
          lineH,
          sb,
          sa,
          lineTopMm,
        };
        cumulativeTopMm += sb + lineH + sa;
      }
    }

    colLeftMm += (columnWidths[colIdx] ?? 0) + (gaps[colIdx] ?? 0);
  }
}

/**
 * 라인 내 각 파트를 순회하며 시작 X(mm)를 누적한다.
 * 빈 파트에서도 `part.left`와 `part.width`가 반드시 누적된다.
 */
export function* iterLineParts(lineData: TextLineData): Generator<LinePartStep> {
  let cursorMm = 0;
  const parts = lineData.parts;
  for (let partIndex = 0; partIndex < parts.length; partIndex++) {
    const part = parts[partIndex];
    if (!part) continue;
    cursorMm += part.left;
    yield {
      partIndex,
      part,
      partLeftMm: cursorMm,
    };
    cursorMm += part.width;
  }
}
