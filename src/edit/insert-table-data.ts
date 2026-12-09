import type { TableData, TableRowData, TableCellData, TableRowHeightMode } from "@/types";

/**
 * 표 데이터를 생성한다 (DOM-free 순수 함수 — 테이블 생성의 단일 소스).
 * 모든 행은 기본 높이 5mm이며, `heightMode`가 `'at-least'`일 때만
 * `heightMode: 'at-least'`(최소 높이 이상 자동 확장)를 기록한다 — 생략/
 * 'exact'면 키를 기록하지 않아 기존 생성 데이터와 byte-identical이다.
 *
 * @param rows - 행 수
 * @param cols - 열 수
 * @param fillCells - 각 셀을 빈 textFrame frame로 채울지 여부
 * @param heightMode - 생성 행의 기본 높이 모드 (undefined: 고정 높이)
 * @returns 표 데이터
 */
export const buildTableData = (rows: number, cols: number, fillCells: boolean, heightMode?: TableRowHeightMode): TableData => {
  const children: TableRowData[] = [];
  for (let r = 0; r < rows; r++) {
    const cells: TableCellData[] = [];
    for (let c = 0; c < cols; c++) {
      cells.push({
        type: 'td',
        children: fillCells
          ? [{
              type: 'frame',
              left: 0, top: 0,
              width: 1, height: 1,
              position: 'static',
              zIndex: 1,
              children: { type: 'text-frame', content: '' },
            }]
          : [],
      });
    }
    children.push({
      type: 'tr',
      height: 5,
      ...(heightMode === 'at-least' ? { heightMode: 'at-least' as const } : {}),
      children: cells,
    });
  }
  return { type: 'table', children };
};
