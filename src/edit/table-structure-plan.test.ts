import { describe, expect, it } from 'vitest';
import type { TableCellData, TableRowData } from '@/types';
import {
  computeLogicalColumns,
  findPhysicalCell,
  insertionIndexForLogicalColumn,
  planColumnDelete,
} from './table-structure-plan';

/**
 * 테스트 셀을 만든다.
 *
 * @param extra - 추가 필드 (colspan/rowspan)
 * @returns TableCellData
 * @throws 없음
 */
const cell = (extra: Partial<TableCellData> = {}): TableCellData => ({
  type: 'td',
  children: [],
  ...extra,
});

/**
 * 테스트 행을 만든다.
 *
 * @param children - 셀 배열
 * @returns TableRowData
 * @throws 없음
 */
const row = (children: TableCellData[]): TableRowData => ({
  type: 'tr',
  height: 1,
  children,
});

describe('planColumnDelete — rowspan 점유 추적', () => {
  it('rowspan=2 셀 아래 행의 같은 논리 열 셀도 삭제한다 (off-by-1 방어)', () => {
    const rows = [
      row([cell({ rowspan: 2 }), cell()]),
      row([cell()]),
    ];

    const result = planColumnDelete(rows, 1, 2);

    expect(result[0]!.children).toHaveLength(1);
    expect(result[0]!.children[0]!.rowspan).toBe(2);
    expect(result[1]!.children).toHaveLength(0);
  });

  it('rowspan=3 셀 아래 두 행 모두 점유 열을 건너뛴다', () => {
    const rows = [
      row([cell({ rowspan: 3 }), cell()]),
      row([cell()]),
      row([cell()]),
    ];

    const result = planColumnDelete(rows, 1, 2);

    expect(result[1]!.children).toHaveLength(0);
    expect(result[2]!.children).toHaveLength(0);
  });

  it('colspan 셀이 삭제 열을 덮으면 colspan만 1 줄인다', () => {
    const rows = [row([cell({ colspan: 2 }), cell()])];

    const result = planColumnDelete(rows, 1, 3);

    expect(result[0]!.children).toHaveLength(2);
    expect(result[0]!.children[0]!.colspan).toBe(1);
  });

  it('원본 행 데이터를 변이하지 않는다', () => {
    const rows = [row([cell({ rowspan: 2 }), cell()]), row([cell()])];

    const result = planColumnDelete(rows, 1, 2);

    expect(rows[0]!.children).toHaveLength(2);
    expect(result[0]!.children).not.toBe(rows[0]!.children);
  });
});

describe('computeLogicalColumns / 삽입 인덱스', () => {
  it('rowspan·colspan 점유를 반영한 논리 열을 산출한다', () => {
    const rows = [
      row([cell({ rowspan: 2, colspan: 2 }), cell()]),
      row([cell()]),
    ];

    expect(computeLogicalColumns(rows)).toEqual([[0, 2], [2]]);
  });

  it('복원 셀 삽입 인덱스는 논리 열 기준이다 (행 선두 td 뒤, span 앞)', () => {
    expect(insertionIndexForLogicalColumn([2], 0)).toBe(0);
    expect(insertionIndexForLogicalColumn([0, 2], 1)).toBe(1);
    expect(insertionIndexForLogicalColumn([0, 2], 2)).toBe(1);
  });
});

describe('findPhysicalCell', () => {
  it('rowspan으로 덮인 좌표를 원점 td로 해석한다', () => {
    const rows = [row([cell({ rowspan: 2 }), cell()]), row([cell()])];

    expect(findPhysicalCell(rows, { row: 1, col: 0 })).toEqual({ trIndex: 0, tdIndex: 0, logicalCol: 0 });
    expect(findPhysicalCell(rows, { row: 1, col: 1 })).toEqual({ trIndex: 1, tdIndex: 0, logicalCol: 1 });
    expect(findPhysicalCell(rows, { row: 5, col: 0 })).toBeNull();
  });
});
