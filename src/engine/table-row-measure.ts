import type { TableRowData } from "@/types";
import { MIN_TABLE_ROW_HEIGHT } from "@/constants";
import type { CellPlacement } from "./table-grid-resolver";
import type { TableCellEngine } from "./table-engine";
import { TextFrameEngine } from "./text-frame-engine";
import { ImageEngine } from "./image-engine";
import { FrameEngine } from "./frame-engine";
import { isPositiveFiniteNumber } from "./spot-color/safe-record";

export const TABLE_LAYOUT_EPSILON = 1e-6;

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
      const rawH = cellFrame.data.height > 0
        ? cellFrame.data.height
        : cellFrame.absRect.absHeight;
      const imgContentH = Math.max(0, rawH - framePadding);
      contentHeight = Math.max(contentHeight, imgContentH);
    } else if (child instanceof FrameEngine) {
      const relBottom = (child.absRect.absTop - (cellFrame.absRect.absTop + cellFrame.paddingTop)) + child.absRect.absHeight;
      contentHeight = Math.max(contentHeight, Math.max(0, relBottom));
    } else if ('totalHeightMm' in child && typeof child.totalHeightMm === 'number') {
      // 중첩 TableEngine (순환 import 방지를 위해 duck-typing 조회)
      contentHeight = Math.max(contentHeight, child.totalHeightMm);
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
    const row = rows[r];
    if (!row) {
      heights[r] = MIN_TABLE_ROW_HEIGHT;
      continue;
    }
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
      currentSpanSum += heights[r] ?? 0;
    }
    let remainingDeficit = reqH - currentSpanSum;
    if (remainingDeficit <= TABLE_LAYOUT_EPSILON) continue;

    for (let r = spanEnd; r >= p.gridRow && remainingDeficit > TABLE_LAYOUT_EPSILON; r--) {
      const row = rows[r];
      if (row?.heightMode === 'at-least') {
        const prevH = heights[r] ?? MIN_TABLE_ROW_HEIGHT;
        let nextH = prevH + remainingDeficit;
        if (row.maxHeight !== undefined && row.maxHeight > 0) {
          nextH = Math.min(nextH, Math.max(row.maxHeight, MIN_TABLE_ROW_HEIGHT));
        }
        const absorbed = Math.max(0, nextH - prevH);
        heights[r] = nextH;
        remainingDeficit -= absorbed;
      }
    }
  }

  return heights;
};

/**
 * `natural` / `at-least` 행 리사이즈 시 새로 기록할 `TableRowData.height`(최소/고정 높이)를 계산한다.
 *
 * - `at-least` 행:
 *   - 목표 높이가 `contentMinHeight` 이하이면 시각적으로는 `contentMinHeight`에서 멈추며,
 *     드래그 시작 시 설정값(`startConfiguredHeight`)이 이미 `contentMinHeight`보다 작았다면
 *     줄이려는 의도에 따라 기존 설정값을 유지한다(최소 높이가 상향 오염되지 않음).
 *   - 목표 높이가 `contentMinHeight`를 초과하면 `maxHeight` 상한 내에서 `targetHeight`를 반환한다.
 * - `exact` 행 (`natural` 모드): `MIN_TABLE_ROW_HEIGHT` 이상으로 증감한다.
 */
export const computeTargetMinRowHeight = (params: {
  currentHeight: number;
  startConfiguredHeight: number;
  deltaMm: number;
  contentMinHeight: number;
  maxHeight: number;
  isAtLeast: boolean;
}): number => {
  const {
    currentHeight,
    startConfiguredHeight,
    deltaMm,
    contentMinHeight,
    maxHeight,
    isAtLeast,
  } = params;
  const targetHeight = currentHeight + deltaMm;
  if (!isAtLeast) {
    return Math.max(MIN_TABLE_ROW_HEIGHT, targetHeight);
  }
  const floor = Math.max(MIN_TABLE_ROW_HEIGHT, contentMinHeight);
  const ceil = isPositiveFiniteNumber(maxHeight)
    ? Math.max(floor, maxHeight)
    : Infinity;
  if (targetHeight <= floor) {
    return Math.max(MIN_TABLE_ROW_HEIGHT, Math.min(startConfiguredHeight, floor));
  }
  return Math.max(MIN_TABLE_ROW_HEIGHT, Math.min(ceil, targetHeight));
};
