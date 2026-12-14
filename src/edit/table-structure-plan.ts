/**
 * 테이블 구조 편집의 순수 계획 로직 (DOM 비의존).
 *
 * `TableStructureEditor`가 DOM 요소(`LayoutTableElement`)에서 분리해 소비한다 —
 * 행/열 삭제·병합 해제의 좌표 계산을 데이터만으로 검증 가능하게 만든다.
 *
 * @file src/edit/table-structure-plan.ts
 */

import type { TableCellData, TableRowData } from '@/types';

/** 논리 그리드 좌표가 가리키는 실제 td 위치. */
export type LogicalCellPosition = {
  /** 행 인덱스 */
  trIndex: number;
  /** 해당 행 `children` 내 td 인덱스 */
  tdIndex: number;
  /** td의 논리 열 시작 (0-based) */
  logicalCol: number;
};

/**
 * 논리 좌표에 놓인 실제 td를 찾는다 (rowspan으로 덮인 좌표는 원점 td).
 *
 * @param rows - 테이블 행 데이터
 * @param coord - 논리 좌표 (row/col)
 * @returns td 위치, 없으면 null
 * @throws 없음
 * @example
 * // rowspan=2 셀이 (0,0)을 덮는 경우
 * findPhysicalCell(rows, { row: 1, col: 0 }); // → { trIndex: 0, tdIndex: 0, logicalCol: 0 }
 */
export function findPhysicalCell(
  rows: readonly TableRowData[],
  coord: { row: number; col: number },
): LogicalCellPosition | null {
  const occupied: boolean[][] = rows.map(() => []);
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (row === undefined) continue;
    const occupiedRow = occupied[r];
    let logicalCol = 0;
    for (let c = 0; c < row.children.length; c++) {
      const td = row.children[c];
      if (td === undefined) continue;
      const cs = td.colspan ?? 1;
      const rs = td.rowspan ?? 1;
      while (occupiedRow?.[logicalCol]) logicalCol++;
      if (coord.row >= r && coord.row < r + rs && coord.col >= logicalCol && coord.col < logicalCol + cs) {
        return { trIndex: r, tdIndex: c, logicalCol };
      }
      for (let dr = 0; dr < rs; dr++) {
        for (let dc = 0; dc < cs; dc++) {
          if (r + dr < rows.length) {
            (occupied[r + dr] ??= [])[logicalCol + dc] = true;
          }
        }
      }
      logicalCol += cs;
    }
  }
  return null;
}

/**
 * 각 행 td의 논리 열 시작 위치를 계산한다 (rowspan 점유 열은 건너뜀).
 *
 * @param rows - 테이블 행 데이터
 * @returns `[rowIndex][tdIndex] = logicalCol`
 * @throws 없음
 * @example
 * // r0: A(rowspan 2, colspan 2), B / r1: C
 * computeLogicalColumns(rows); // [[0, 2], [2]]
 */
export function computeLogicalColumns(rows: readonly TableRowData[]): number[][] {
  const occupied: boolean[][] = rows.map(() => []);
  const positions: number[][] = rows.map(() => []);
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const occupiedRow = occupied[r];
    const posRow = positions[r];
    if (row === undefined || posRow === undefined) continue;
    let logicalCol = 0;
    for (let c = 0; c < row.children.length; c++) {
      const td = row.children[c];
      if (td === undefined) continue;
      while (occupiedRow?.[logicalCol]) logicalCol++;
      posRow[c] = logicalCol;
      const cs = td.colspan ?? 1;
      const rs = td.rowspan ?? 1;
      for (let dr = 0; dr < rs; dr++) {
        for (let dc = 0; dc < cs; dc++) {
          if (r + dr < rows.length) {
            (occupied[r + dr] ??= [])[logicalCol + dc] = true;
          }
        }
      }
      logicalCol += cs;
    }
  }
  return positions;
}

/**
 * 지정 논리 열 앞에 놓인 td 개수 — 복원 셀의 splice 인덱스.
 *
 * @param rowLogicalColumns - 한 행의 td 논리 열 목록
 * @param logicalCol - 대상 논리 열
 * @returns 삽입 인덱스
 * @throws 없음
 * @example
 * // 논리 열 [0, 2]인 행에서 논리 열 1 앞에 삽입 → index 1
 * insertionIndexForLogicalColumn([0, 2], 1); // → 1
 */
export function insertionIndexForLogicalColumn(
  rowLogicalColumns: readonly number[],
  logicalCol: number,
): number {
  let count = 0;
  for (const col of rowLogicalColumns) if (col < logicalCol) count++;
  return count;
}

/**
 * 열 삭제 계획 — rowspan 점유 열을 행마다 건너뛰고 대상 열만 제거/축소한다.
 *
 * `rowspanRemaining`은 **이전 행에서 내려온 점유 행 수**다. 셀을 배치할 때는
 * `rs`를 기록하고 행 끝에서 1씩 감소시켜, 다음 행이 `rs-1`을 보게 한다
 * (기록 시 `rs-1` 후 같은 행에서 감소하면 다음 행이 `rs-2`가 되어 off-by-1).
 *
 * @param rows - 원본 행 데이터 (변이하지 않음)
 * @param colIndex - 삭제할 논리 열
 * @param colCount - 삭제 전 논리 열 수
 * @returns 열이 제거/축소된 새 행 데이터
 * @throws 없음
 * @example
 * // r0: [A(rowspan 2), B] / r1: [C] 에서 col 1 삭제
 * planColumnDelete(rows, 1, 2); // r0 [A], r1 [] — C도 같은 열이므로 삭제
 */
export function planColumnDelete(
  rows: readonly TableRowData[],
  colIndex: number,
  colCount: number,
): TableRowData[] {
  const newRows: TableRowData[] = rows.map(tr => ({
    ...tr,
    children: tr.children.map(td => ({ ...td, children: [...td.children] })),
  }));
  const rowspanRemaining = new Array<number>(colCount).fill(0);

  for (const tr of newRows) {
    let logicalCol = 0;
    const newChildren: TableCellData[] = [];
    for (const td of tr.children) {
      while (logicalCol < colCount && (rowspanRemaining[logicalCol] ?? 0) > 0) logicalCol++;
      const cs = td.colspan ?? 1;
      const rs = td.rowspan ?? 1;
      if (logicalCol <= colIndex && logicalCol + cs > colIndex) {
        if (cs > 1) {
          newChildren.push({ ...td, colspan: cs - 1 });
        }
      } else {
        newChildren.push(td);
      }
      if (rs > 1) {
        for (let dc = 0; dc < cs; dc++) {
          const col = logicalCol + dc;
          if (col < rowspanRemaining.length) {
            rowspanRemaining[col] = Math.max(rowspanRemaining[col] ?? 0, rs);
          }
        }
      }
      logicalCol += cs;
    }
    for (let c = 0; c < rowspanRemaining.length; c++) {
      const rem = rowspanRemaining[c] ?? 0;
      if (rem > 0) rowspanRemaining[c] = rem - 1;
    }
    tr.children = newChildren;
  }
  return newRows;
}
