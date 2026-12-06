import type { TableRowData } from "@/types";
import { MIN_TABLE_ROW_HEIGHT } from "@/constants";
import type { CellPlacement } from "./table-grid-resolver";
import type { TableCellEngine, TableEngine } from "./table-engine";
import { TextFrameEngine } from "./text-frame-engine";
import { ImageEngine } from "./image-engine";
import { FrameEngine } from "./frame-engine";

/**
 * 단일 테이블 셀이 콘텐츠를 온전히 표시하는 데 필요한 최소 높이(mm)를 측정한다.
 *
 * - 텍스트 셀: `TextFrameEngine.measureContentHeightMm()` (실제 조판 줄 높이 합)
 * - 중첩 표: `TableEngine.totalHeightMm`
 * - 이미지/중첩 프레임: 자식 프레임 높이
 * - 빈 셀(콘텐츠 높이 0): 0 반환 (행의 `height` / `MIN_TABLE_ROW_HEIGHT` 유지)
 *
 * @param cellEngine - 측정할 테이블 셀 엔진
 * @returns 셀 필요 높이 (mm)
 */
export const measureCellRequiredHeightMm = (cellEngine: TableCellEngine): number => {
  const cellFrame = cellEngine.frameEngine;
  if (!cellFrame) return 0;

  const cellPadding = cellEngine.cellPaddingTop + cellEngine.cellPaddingBottom;
  const framePadding = cellFrame.paddingTop + cellFrame.paddingBottom;

  let contentHeight = 0;
  for (const child of cellFrame.childEngines) {
    if (child instanceof TextFrameEngine) {
      contentHeight = Math.max(contentHeight, child.measureContentHeightMm());
    } else if (child instanceof ImageEngine) {
      const imgH = cellFrame.data.position === 'absolute'
        ? cellFrame.data.height
        : cellFrame.absRect.absHeight;
      contentHeight = Math.max(contentHeight, imgH);
    } else if (child instanceof FrameEngine) {
      const relBottom = (child.absRect.absTop - cellFrame.absRect.absTop) + child.absRect.absHeight;
      contentHeight = Math.max(contentHeight, relBottom);
    } else {
      // 중첩 TableEngine (순환 import 방지를 위해 duck-typing 또는 totalHeightMm 프로퍼티 조회)
      const maybeTable = child as unknown as TableEngine;
      if (typeof maybeTable.totalHeightMm === 'number') {
        contentHeight = Math.max(contentHeight, maybeTable.totalHeightMm);
      }
    }
  }

  if (contentHeight <= 0) return 0;
  return cellPadding + framePadding + contentHeight;
};

/**
 * 2-Pass 행 높이 자동 확장 계산기.
 *
 * Pass 1: `rowspan === 1` 셀들의 필요 높이를 반영해 각 행 높이를 결정한다.
 *   - `heightMode === 'at-least'`: `max(row.height, maxSingleCellHeight, MIN_TABLE_ROW_HEIGHT)` (단, `maxHeight` 상한 적용)
 *   - `heightMode !== 'at-least'`: `max(baseRowHeight, MIN_TABLE_ROW_HEIGHT)`
 * Pass 2: `rowspan > 1` 병합 셀의 필요 높이가 점유 행들의 합을 초과하면,
 *   부족분을 스팬 범위 내 마지막 `'at-least'` 행에 가산한다.
 *
 * @param rows - 행 데이터 배열
 * @param placements - 그리드 배치 목록
 * @param cellHeightsByPlacement - 셀 배치별 필요 높이 맵 (mm)
 * @param baseRowHeights - 기본 행 높이 배열 (mm)
 * @returns 최종 확정된 행 높이 배열 (mm)
 */
export const resolveAutoRowHeights = (
  rows: readonly TableRowData[],
  placements: readonly CellPlacement[],
  cellHeightsByPlacement: ReadonlyMap<CellPlacement, number>,
  baseRowHeights: readonly number[],
): number[] => {
  const heights = new Array<number>(rows.length);

  // Pass 1: rowspan === 1 셀 기준 행 높이 산출
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    if (row.heightMode === 'at-least') {
      let maxSingleH = 0;
      for (const p of placements) {
        if (p.gridRow === r && p.spanRows === 1) {
          const ch = cellHeightsByPlacement.get(p) ?? 0;
          if (ch > maxSingleH) maxSingleH = ch;
        }
      }
      let h = Math.max(row.height, maxSingleH, MIN_TABLE_ROW_HEIGHT);
      if (row.maxHeight !== undefined && row.maxHeight > 0) {
        h = Math.min(h, Math.max(row.maxHeight, MIN_TABLE_ROW_HEIGHT));
      }
      heights[r] = h;
    } else {
      heights[r] = Math.max(baseRowHeights[r] ?? row.height, MIN_TABLE_ROW_HEIGHT);
    }
  }

  // Pass 2: rowspan > 1 셀 부족분을 스팬 내 마지막 'at-least' 행에 분배
  const multiRowPlacements = placements
    .filter((p) => p.spanRows > 1)
    .sort((a, b) => (a.gridRow + a.spanRows) - (b.gridRow + b.spanRows));

  for (const p of multiRowPlacements) {
    const reqH = cellHeightsByPlacement.get(p) ?? 0;
    if (reqH <= 0) continue;
    const spanEnd = Math.min(rows.length - 1, p.gridRow + p.spanRows - 1);
    let currentSpanSum = 0;
    for (let r = p.gridRow; r <= spanEnd; r++) {
      currentSpanSum += heights[r]!;
    }
    const deficit = reqH - currentSpanSum;
    if (deficit <= 1e-6) continue;

    for (let r = spanEnd; r >= p.gridRow; r--) {
      const row = rows[r]!;
      if (row.heightMode === 'at-least') {
        let nextH = heights[r]! + deficit;
        if (row.maxHeight !== undefined && row.maxHeight > 0) {
          nextH = Math.min(nextH, Math.max(row.maxHeight, MIN_TABLE_ROW_HEIGHT));
        }
        heights[r] = nextH;
        break;
      }
    }
  }

  return heights;
};
