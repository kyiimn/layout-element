import { describe, expect, it } from 'vitest';
import { normalizeBookData } from './book-normalize';
import type { BookData } from '../types';

const baseBook = (): BookData => ({
  id: 'book-1',
  name: '테스트 북',
  documents: [
    { id: 'doc-1', title: '서문', sourceRef: 'chapters/01-preface.pubx' },
    { id: 'doc-2', title: '제1장', sourceRef: 'chapters/02-chapter1.pubx' },
  ],
  styleSourceDocumentId: 'doc-2',
});

describe('normalizeBookData — 북 매니페스트 정규화', () => {
  it('정상 북 데이터를 round-trip 정규화한다', () => {
    const normalized = normalizeBookData(baseBook());
    expect(normalized).toEqual({
      id: 'book-1',
      name: '테스트 북',
      documents: [
        { id: 'doc-1', title: '서문', sourceRef: 'chapters/01-preface.pubx' },
        { id: 'doc-2', title: '제1장', sourceRef: 'chapters/02-chapter1.pubx' },
      ],
      styleSourceDocumentId: 'doc-2',
    });
    expect(normalizeBookData(normalized)).toEqual(normalized);
  });

  it('중복 문서 ID는 첫 등장만 유지하고 무효 styleSourceDocumentId는 첫 문서로 폴백한다', () => {
    const normalized = normalizeBookData({
      id: 'book-1',
      name: '중복 북',
      documents: [
        { id: 'doc-1', title: '첫 번째', sourceRef: 'a.pubx' },
        { id: 'doc-2', title: '두 번째', sourceRef: 'b.pubx' },
        { id: 'doc-1', title: '중복', sourceRef: 'dup.pubx' },
      ],
      styleSourceDocumentId: 'not-in-list',
    });
    expect(normalized.documents.map((d) => d.id)).toEqual(['doc-1', 'doc-2']);
    expect(normalized.documents[0]?.title).toBe('첫 번째');
    expect(normalized.styleSourceDocumentId).toBe('doc-1');
  });

  it('문서 목록이 비면 styleSourceDocumentId를 생략한다', () => {
    const normalized = normalizeBookData({ id: 'empty', name: '빈 북', documents: [] });
    expect('styleSourceDocumentId' in normalized).toBe(false);
  });

  it('기본값 옵션(pageOrder·insertBlankPage·autoUpdate·pageCountScope)은 omit-when-default로 제거한다', () => {
    const normalized = normalizeBookData({
      ...baseBook(),
      numberingOptions: {
        pageOrder: 'continue-from-previous',
        insertBlankPage: false,
        autoUpdatePageAndSectionNumbers: true,
        pageCountScope: 'book',
      },
      syncOptions: {
        paragraphStyles: true,
        characterStyles: true,
        colors: true,
        masters: true,
        tocStyles: true,
        crossReferenceFormats: true,
        lists: true,
        footnoteOptions: false,
        endnoteOptions: false,
      },
    });
    expect('numberingOptions' in normalized).toBe(false);
    expect('syncOptions' in normalized).toBe(false);
  });

  it('기본값과 다른 옵션과 문서 번호 오버라이드의 비-기본 필드만 보존한다', () => {
    const normalized = normalizeBookData({
      ...baseBook(),
      documents: [
        {
          id: 'doc-1',
          title: '서문',
          sourceRef: 'a.pubx',
          numbering: {
            pageMode: 'start-at',
            startPageNumber: 1,
            pageNumberFormat: 'lower-roman',
            pageNumberPrefix: '   ',
            chapterMode: 'same-as-previous',
            chapterNumberFormat: 'decimal-zero',
          },
        },
      ],
      numberingOptions: {
        pageOrder: 'continue-on-next-odd',
        insertBlankPage: true,
        autoUpdatePageAndSectionNumbers: false,
        pageCountScope: 'document',
      },
      syncOptions: { paragraphStyles: false, footnoteOptions: true },
    });
    expect(normalized.numberingOptions).toEqual({
      pageOrder: 'continue-on-next-odd',
      insertBlankPage: true,
      autoUpdatePageAndSectionNumbers: false,
      pageCountScope: 'document',
    });
    expect(normalized.syncOptions).toEqual({ paragraphStyles: false, footnoteOptions: true });
    expect(normalized.documents[0]?.numbering).toEqual({
      pageMode: 'start-at',
      startPageNumber: 1,
      pageNumberFormat: 'lower-roman',
      chapterMode: 'same-as-previous',
      chapterNumberFormat: 'decimal-zero',
    });
  });

  it('cachedListSeeds와 cachedNoteSeeds를 딥클론 보존하고 빈 값은 생략한다', () => {
    const input: BookData = {
      ...baseBook(),
      documents: [
        {
          id: 'doc-1',
          title: '서문',
          sourceRef: 'a.pubx',
          cachedListSeeds: {
            ol: { counters: [2, 1], levelTypes: ['decimal', 'lower-alpha'], prevLevel: 1 },
          },
          cachedNoteSeeds: { footnote: 4, endnote: 2 },
        },
        {
          id: 'doc-2',
          title: '제1장',
          sourceRef: 'b.pubx',
          cachedListSeeds: {},
          cachedNoteSeeds: {},
        },
      ],
    };
    const normalized = normalizeBookData(input);
    expect(normalized.documents[0]?.cachedListSeeds).toEqual({
      ol: { counters: [2, 1], levelTypes: ['decimal', 'lower-alpha'], prevLevel: 1 },
    });
    expect(normalized.documents[0]?.cachedNoteSeeds).toEqual({ footnote: 4, endnote: 2 });
    expect('cachedListSeeds' in (normalized.documents[1] ?? {})).toBe(false);
    expect('cachedNoteSeeds' in (normalized.documents[1] ?? {})).toBe(false);
    expect(normalized).toEqual(normalizeBookData(normalized));
    expect(normalized.documents[0]?.cachedListSeeds).not.toBe(input.documents[0]?.cachedListSeeds);
    expect(normalized.documents[0]?.cachedListSeeds?.['ol']).not.toBe(
      input.documents[0]?.cachedListSeeds?.['ol'],
    );
  });

  it('cachedNoteSeeds에서 1 미만 값은 생략한다', () => {
    const normalized = normalizeBookData({
      ...baseBook(),
      documents: [
        {
          id: 'doc-1',
          title: '서문',
          sourceRef: 'a.pubx',
          cachedNoteSeeds: { footnote: 0, endnote: 3 },
        },
      ],
    });
    expect(normalized.documents[0]?.cachedNoteSeeds).toEqual({ endnote: 3 });
  });

  it('includePrefixInPageNumbers는 false만 보존한다(omit-when-true)', () => {
    const normalized = normalizeBookData({
      ...baseBook(),
      documents: [
        {
          id: 'doc-1',
          title: '서문',
          sourceRef: 'a.pubx',
          numbering: { pageNumberPrefix: 'A-', includePrefixInPageNumbers: false },
        },
        {
          id: 'doc-2',
          title: '제1장',
          sourceRef: 'b.pubx',
          numbering: { pageNumberPrefix: 'B-', includePrefixInPageNumbers: true },
        },
      ],
    });
    expect(normalized.documents[0]?.numbering?.includePrefixInPageNumbers).toBe(false);
    expect('includePrefixInPageNumbers' in (normalized.documents[1]?.numbering ?? {})).toBe(false);
  });

  it('입력 객체를 변이하지 않는다', () => {
    const raw = baseBook();
    normalizeBookData(raw);
    expect(raw.documents).toHaveLength(2);
    expect(raw.styleSourceDocumentId).toBe('doc-2');
  });
});
