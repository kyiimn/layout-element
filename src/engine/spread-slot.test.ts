import { describe, expect, it } from 'vitest';
import { buildRowTable, pageSpreadRowOf, positionalRowOf } from './cross-page-geometry';
import { normalizeDocumentData } from './document-normalize';
import { buildMasterEditViewData } from './master-ops';
import type { DocumentData, MasterPageData, PageData } from '../types';

const pageOf = (id: string, pageNumber?: number): PageData => ({
  id,
  ...(pageNumber !== undefined && { pageNumber }),
  width: 100,
  height: 200,
  columns: 2,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  children: [],
});

describe('pageSpreadRowOf — 페이지 번호 홀짝 단일 소스(인디자인)', () => {
  it('spread 2: 홀수=우측(pos 1), 짝수=좌측(pos 0)', () => {
    expect(pageSpreadRowOf(1, 2)).toEqual({ row: 0, pos: 1 });
    expect(pageSpreadRowOf(2, 2)).toEqual({ row: 1, pos: 0 });
    expect(pageSpreadRowOf(3, 2)).toEqual({ row: 1, pos: 1 });
    expect(pageSpreadRowOf(4, 2)).toEqual({ row: 2, pos: 0 });
  });

  it('spread 3: 1페이지=우측 끝(pos 2), 이후 순환', () => {
    expect(pageSpreadRowOf(1, 3)).toEqual({ row: 0, pos: 2 });
    expect(pageSpreadRowOf(2, 3)).toEqual({ row: 1, pos: 0 });
    expect(pageSpreadRowOf(3, 3)).toEqual({ row: 1, pos: 1 });
    expect(pageSpreadRowOf(4, 3)).toEqual({ row: 1, pos: 2 });
  });

  it('spread 1: 단면은 항상 pos 0', () => {
    expect(pageSpreadRowOf(1, 1)).toEqual({ row: 0, pos: 0 });
    expect(pageSpreadRowOf(5, 1)).toEqual({ row: 4, pos: 0 });
  });

  it('NaN·Infinity 입력을 안전하게 정규화한다', () => {
    expect(pageSpreadRowOf(Number.NaN, Number.NaN)).toEqual({ row: 0, pos: 0 });
    expect(pageSpreadRowOf(Number.POSITIVE_INFINITY, 2)).toEqual({ row: 0, pos: 1 });
    expect(pageSpreadRowOf(2, Number.POSITIVE_INFINITY)).toEqual({ row: 1, pos: 0 });
  });
});

describe('positionalRowOf — 배열 인덱스 위치 단일 소스(마스터 투영)', () => {
  it('인덱스 0-based → 행/슬롯(0=첫 슬롯=좌)', () => {
    expect(positionalRowOf(0, 2)).toEqual({ row: 0, pos: 0 });
    expect(positionalRowOf(1, 2)).toEqual({ row: 0, pos: 1 });
    expect(positionalRowOf(2, 2)).toEqual({ row: 1, pos: 0 });
    expect(positionalRowOf(3, 2)).toEqual({ row: 1, pos: 1 });
  });

  it('spread 3 및 경계(0·음수·최소 spread·NaN·Infinity)', () => {
    expect(positionalRowOf(0, 3)).toEqual({ row: 0, pos: 0 });
    expect(positionalRowOf(2, 3)).toEqual({ row: 0, pos: 2 });
    expect(positionalRowOf(3, 3)).toEqual({ row: 1, pos: 0 });
    expect(positionalRowOf(-5, 3)).toEqual({ row: 0, pos: 0 });
    expect(positionalRowOf(2, 0)).toEqual({ row: 2, pos: 0 });
    expect(positionalRowOf(Number.NaN, Number.NaN)).toEqual({ row: 0, pos: 0 });
    expect(positionalRowOf(2, Number.POSITIVE_INFINITY)).toEqual({ row: 2, pos: 0 });
  });
});

describe('buildRowTable — slotMode 분기', () => {
  it('page-number(기본): 전역 홀짝 — 짝수 시작 문서는 좌측 슬롯부터 채운다', () => {
    const table = buildRowTable(
      { width: 100, height: 200, spread: 2 },
      [pageOf('p1', 6), pageOf('p2', 7)],
    );
    expect(table.get(6)).toMatchObject({ row: 3, pos: 0 });
    expect(table.get(7)).toMatchObject({ row: 3, pos: 1 });
  });

  it('page-number(기본): 홀수 시작 문서는 우측 슬롯에서 시작한다', () => {
    const table = buildRowTable(
      { width: 100, height: 200, spread: 2 },
      [pageOf('p1', 5), pageOf('p2', 6)],
    );
    expect(table.get(5)).toMatchObject({ row: 2, pos: 1 });
    expect(table.get(6)).toMatchObject({ row: 3, pos: 0 });
  });

  it('positional: 인덱스가 곧 슬롯 위치 — 배열 순서대로 좌→우', () => {
    const table = buildRowTable(
      { width: 100, height: 200, spread: 2, slotMode: 'positional' },
      [pageOf('p1', 6), pageOf('p2', 7)],
    );
    expect(table.get(6)).toMatchObject({ row: 0, pos: 0 });
    expect(table.get(7)).toMatchObject({ row: 0, pos: 1 });
  });
});

describe('buildMasterEditViewData — 마스터 프리뷰는 positional 마킹', () => {
  const master: MasterPageData = {
    id: 'm-2p',
    prefix: 'A',
    name: '양면',
    pages: [pageOf('slot-l'), pageOf('slot-r')],
  };
  const doc: DocumentData = {
    width: 100,
    height: 200,
    columns: 2,
    gap: 0,
    spreadPages: 2,
    paragraphStyle: {},
    textStyle: {},
    masters: [master],
    pages: [pageOf('p1')],
  };

  it('slotMode: positional을 마킹하고 pageStart(left)를 제거한다', () => {
    const legacyDoc: DocumentData = { ...doc, pageStart: 'left' };
    const view = buildMasterEditViewData(legacyDoc, 'm-2p');
    expect(view).not.toBeNull();
    expect(view?.slotMode).toBe('positional');
    expect('pageStart' in (view as object)).toBe(false);
    expect(view?.pages?.map((p) => p.id)).toEqual(['slot-l', 'slot-r']);
  });

  it('마스터 슬롯은 슬롯0=좌(pos 0)·슬롯1=우(pos 1)로 배치된다', () => {
    const view = buildMasterEditViewData(doc, 'm-2p');
    expect(view).not.toBeNull();
    if (view === null) return;
    const table = buildRowTable(
      { width: 100, height: 200, spread: 2, slotMode: view.slotMode },
      view.pages ?? [],
    );
    const entries = [...table.values()].sort((a, b) => a.pageIndex - b.pageIndex);
    expect(entries[0]).toMatchObject({ pageIndex: 0, pos: 0 });
    expect(entries[1]).toMatchObject({ pageIndex: 1, pos: 1 });
  });
});

describe('normalizeDocumentData — slotMode omit-when-default', () => {
  const base = (): DocumentData => ({
    width: 100,
    height: 200,
    columns: 2,
    gap: 0,
    paragraphStyle: {},
    textStyle: {},
    pages: [pageOf('p1')],
  });

  it("slotMode 'positional'만 보존한다", () => {
    const normalized = normalizeDocumentData({ ...base(), slotMode: 'positional' });
    expect(normalized.slotMode).toBe('positional');
  });

  it("기본값 'page-number'는 방출하지 않는다", () => {
    const normalized = normalizeDocumentData({ ...base(), slotMode: 'page-number' });
    expect('slotMode' in normalized).toBe(false);
  });

  it('미지정 문서에는 slotMode 키가 없다', () => {
    const normalized = normalizeDocumentData(base());
    expect('slotMode' in normalized).toBe(false);
  });
});
