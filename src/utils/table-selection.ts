/**
 * 테이블 셀 선택 범위 좌표 전개 유틸 SSOT.
 *
 * `table.element.ts`, `table-keyboard-controller.ts`, `table-structure-editor.ts`의
 * 3중 복제 `_getSelectionCoords`를 단일 순수 함수로 통합한다.
 *
 * @file src/utils/table-selection.ts
 */

export interface TableCellCoord {
  readonly row: number;
  readonly col: number;
}

export interface TableCellSelectionRange {
  readonly anchor: TableCellCoord;
  readonly focus: TableCellCoord;
}

export function getTableSelectionCoords(
  selection: TableCellSelectionRange,
): { row: number; col: number }[] {
  const minRow = Math.min(selection.anchor.row, selection.focus.row);
  const maxRow = Math.max(selection.anchor.row, selection.focus.row);
  const minCol = Math.min(selection.anchor.col, selection.focus.col);
  const maxCol = Math.max(selection.anchor.col, selection.focus.col);
  const coords: { row: number; col: number }[] = [];
  for (let row = minRow; row <= maxRow; row++) {
    for (let col = minCol; col <= maxCol; col++) {
      coords.push({ row, col });
    }
  }
  return coords;
}
