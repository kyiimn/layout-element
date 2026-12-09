import { describe, expect, it } from 'vitest';
import { buildTableData } from './insert-table-data';

describe('buildTableData', () => {
  it('heightMode 미전달 시 heightMode 키 없는 기본 고정 높이 행을 만든다', () => {
    const table = buildTableData(2, 3, true);
    const rows = table.children ?? [];
    expect(table.type).toBe('table');
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.height).toBe(5);
      expect('heightMode' in row).toBe(false);
      expect(row.children).toHaveLength(3);
      expect(row.children[0]!.children).toHaveLength(1);
      expect(row.children[0]!.children[0]!.type).toBe('frame');
    }
  });

  it("heightMode 'at-least' 전달 시 모든 행이 자동 확장(at-least)으로 기록된다", () => {
    const rows = buildTableData(3, 2, false, 'at-least').children ?? [];
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.heightMode === 'at-least')).toBe(true);
    expect(rows.every((row) => row.height === 5)).toBe(true);
  });

  it("'exact' 전달은 heightMode 키를 기록하지 않아 미전달 경로와 동일하다", () => {
    expect(buildTableData(2, 2, false, 'exact')).toEqual(buildTableData(2, 2, false));
  });

  it('fillCells=false면 빈 셀(children: [])로 생성된다', () => {
    const rows = buildTableData(1, 2, false).children ?? [];
    for (const row of rows) {
      for (const td of row.children) {
        expect(td.children).toEqual([]);
      }
    }
  });
});
