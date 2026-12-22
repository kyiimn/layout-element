import { describe, expect, it } from 'vitest';
import { formatBookNumber, resolveBookNumbering } from './book-numbering';
import { resolvePageEffectiveNumbers } from './page-order';
import type { BookData, BookDocumentEntry, DocumentData, PageData } from '../types';

const makePage = (id: string, extra?: Partial<PageData>): PageData => ({
  id,
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  ...extra,
});

const pages = (count: number): Pick<DocumentData, 'pages'> => ({
  pages: Array.from({ length: count }, (_, i) => makePage(`p-${i}`)),
});

const docEntry = (
  id: string,
  numbering?: BookDocumentEntry['numbering'],
): BookDocumentEntry => ({
  id,
  title: id,
  sourceRef: `${id}.pubx`,
  ...(numbering !== undefined && { numbering }),
});

const book = (
  documents: BookDocumentEntry[],
  numberingOptions?: BookData['numberingOptions'],
): BookData => ({
  id: 'book-1',
  name: 'Book',
  documents,
  ...(numberingOptions !== undefined && { numberingOptions }),
});

describe('resolvePageEffectiveNumbers — startNumber 옵션', () => {
  it('startNumber 미지정은 기존과 동일하고 startNumber 지정 시 시작 번호를 주입한다', () => {
    expect(resolvePageEffectiveNumbers([{ id: 'a' }, { id: 'b' }])).toEqual([1, 2]);
    expect(resolvePageEffectiveNumbers([{ id: 'a' }, { id: 'b' }], { startNumber: 4 })).toEqual([4, 5]);
    expect(resolvePageEffectiveNumbers([{ id: 'a', pageNumber: 2 }], { startNumber: 10 })).toEqual([10]);
  });
});

describe('formatBookNumber', () => {
  it('서식별 표시 문자열과 접두사를 적용한다', () => {
    expect(formatBookNumber(3, 'decimal')).toBe('3');
    expect(formatBookNumber(2, 'decimal-zero')).toBe('02');
    expect(formatBookNumber(3, 'lower-roman')).toBe('iii');
    expect(formatBookNumber(4, 'upper-roman')).toBe('IV');
    expect(formatBookNumber(2, 'lower-alpha')).toBe('b');
    expect(formatBookNumber(26, 'upper-alpha')).toBe('Z');
    expect(formatBookNumber(1, 'decimal', 'A-')).toBe('A-1');
  });
});

describe('resolveBookNumbering — 북 번호 계산', () => {
  it('3개 문서 continue-from-previous 연속 번호(1..3, 4..5, 6..8)', () => {
    const b = book([docEntry('d1'), docEntry('d2'), docEntry('d3')]);
    const res = resolveBookNumbering(
      b,
      new Map([
        ['d1', pages(3)],
        ['d2', pages(2)],
        ['d3', pages(3)],
      ]),
    );
    expect(res.documents.map((d) => d.formattedPageNumbers)).toEqual([
      ['1', '2', '3'],
      ['4', '5'],
      ['6', '7', '8'],
    ]);
    expect(res.documents.map((d) => d.globalPdfPageOffset)).toEqual([0, 3, 5]);
    expect(res.totalContentPages).toBe(8);
    expect(res.totalPdfPages).toBe(8);
  });

  it('continue-on-next-odd: insertBlankPage=false는 번호만 건너뛰고 빈 페이지 0', () => {
    const b = book([docEntry('d1'), docEntry('d2')], { pageOrder: 'continue-on-next-odd' });
    const res = resolveBookNumbering(
      b,
      new Map([
        ['d1', pages(3)], // 1..3 → next 4 (even) → 5
        ['d2', pages(2)], // 5..6
      ]),
    );
    expect(res.documents[0]?.formattedPageNumbers).toEqual(['1', '2', '3']);
    expect(res.documents[1]?.formattedPageNumbers).toEqual(['5', '6']);
    expect(res.documents[0]?.trailingBlankPages).toBe(0);
    expect(res.documents[1]?.globalPdfPageOffset).toBe(3);
    expect(res.totalPdfPages).toBe(5);
  });

  it('continue-on-next-odd + insertBlankPage=true: 앞 문서 trailingBlankPages=1, offset +1', () => {
    const b = book([docEntry('d1'), docEntry('d2')], {
      pageOrder: 'continue-on-next-odd',
      insertBlankPage: true,
    });
    const res = resolveBookNumbering(
      b,
      new Map([
        ['d1', pages(3)],
        ['d2', pages(2)],
      ]),
    );
    expect(res.documents[0]?.trailingBlankPages).toBe(1);
    expect(res.documents[1]?.formattedPageNumbers).toEqual(['5', '6']);
    expect(res.documents[1]?.globalPdfPageOffset).toBe(4);
    expect(res.documents[1]?.globalPdfPageOffset).toBe(3 + 1);
    expect(res.totalContentPages).toBe(5);
    expect(res.totalPdfPages).toBe(6);
  });

  it('continue-on-next-even: 대칭 검증 (홀수면 +1, insertBlankPage=true면 앞 문서 빈 페이지)', () => {
    const b = book([docEntry('d1'), docEntry('d2')], {
      pageOrder: 'continue-on-next-even',
      insertBlankPage: true,
    });
    const res = resolveBookNumbering(
      b,
      new Map([
        ['d1', pages(2)], // 1,2 → next 3 (odd) → 4
        ['d2', pages(2)], // 4,5
      ]),
    );
    expect(res.documents[0]?.trailingBlankPages).toBe(1);
    expect(res.documents[1]?.formattedPageNumbers).toEqual(['4', '5']);
    expect(res.documents[1]?.globalPdfPageOffset).toBe(3);
    expect(res.totalPdfPages).toBe(5);
  });

  it('0페이지 문서가 앞에 있어도 패리티 빈 페이지는 직전 문서 엔트리에 귀속한다', () => {
    const b = book(
      [
        docEntry('d1'),
        // 0쪽 문서 — start-at 오버라이드로 자신은 패리티 보정을 유발하지 않는다.
        docEntry('d2', { pageMode: 'start-at', startPageNumber: 2 }),
        docEntry('d3'),
      ],
      {
        pageOrder: 'continue-on-next-odd',
        insertBlankPage: true,
      },
    );
    const res = resolveBookNumbering(
      b,
      new Map([
        ['d1', pages(1)], // 1 → 커서 2
        ['d2', pages(0)], // start-at 2 → 커서 유지 2
        ['d3', pages(1)], // 2(even) → 홀수 보정으로 3 시작
      ]),
    );
    expect(res.documents[0]?.trailingBlankPages).toBe(0);
    expect(res.documents[1]?.trailingBlankPages).toBe(1);
    expect(res.documents[2]?.formattedPageNumbers).toEqual(['3']);
    expect(res.documents.map((d) => d.globalPdfPageOffset)).toEqual([0, 1, 2]);
    expect(res.totalContentPages).toBe(2);
    expect(res.totalPdfPages).toBe(3);
  });

  it('서문(lower-roman, start-at:1, 3쪽) + 1장(decimal, start-at:1, prefix 1-) + 2장(continue) 복합 시나리오', () => {
    const b = book([
      docEntry('preface', {
        pageMode: 'start-at',
        startPageNumber: 1,
        pageNumberFormat: 'lower-roman',
      }),
      docEntry('ch1', {
        pageMode: 'start-at',
        startPageNumber: 1,
        pageNumberFormat: 'decimal',
        pageNumberPrefix: '1-',
      }),
      docEntry('ch2'),
    ]);
    const res = resolveBookNumbering(
      b,
      new Map([
        ['preface', pages(3)],
        ['ch1', pages(3)],
        ['ch2', pages(2)],
      ]),
    );
    expect(res.documents[0]?.formattedPageNumbers).toEqual(['i', 'ii', 'iii']);
    expect(res.documents[1]?.formattedPageNumbers).toEqual(['1-1', '1-2', '1-3']);
    expect(res.documents[2]?.formattedPageNumbers).toEqual(['4', '5']);
    expect(res.documents.map((d) => d.globalPdfPageOffset)).toEqual([0, 3, 6]);
  });

  it('includePrefixInPageNumbers=false removes the page prefix from all formatted labels', () => {
    const b = book([
      docEntry('ch1', {
        pageMode: 'start-at',
        startPageNumber: 1,
        pageNumberFormat: 'decimal',
        pageNumberPrefix: 'A-',
        includePrefixInPageNumbers: false,
      }),
      docEntry('ch2', {
        pageNumberFormat: 'lower-roman',
        pageNumberPrefix: 'B-',
      }),
    ]);
    const res = resolveBookNumbering(
      b,
      new Map([
        ['ch1', pages(2)],
        ['ch2', pages(2)],
      ]),
    );
    expect(res.documents[0]?.formattedPageNumbers).toEqual(['1', '2']);
    expect(res.documents[1]?.formattedPageNumbers).toEqual(['B-iii', 'B-iv']);
    const omitTrue = book([
      docEntry('ch1', {
        pageNumberPrefix: 'A-',
        includePrefixInPageNumbers: true,
      }),
    ]);
    const omitRes = resolveBookNumbering(omitTrue, new Map([['ch1', pages(1)]]));
    expect(omitRes.documents[0]?.formattedPageNumbers).toEqual(['A-1']);
  });

  it('챕터 번호 continue / same-as-previous / start-at / decimal-zero', () => {
    const b = book([
      docEntry('d1'),
      docEntry('d2', { chapterMode: 'same-as-previous' }),
      docEntry('d3', { chapterMode: 'start-at', startChapterNumber: 1, chapterNumberFormat: 'decimal-zero' }),
      docEntry('d4', { chapterNumberFormat: 'decimal-zero' }),
    ]);
    const res = resolveBookNumbering(
      b,
      new Map([
        ['d1', pages(1)],
        ['d2', pages(1)],
        ['d3', pages(1)],
        ['d4', pages(1)],
      ]),
    );
    expect(res.documents.map((d) => d.chapterNumber)).toEqual([1, 1, 1, 2]);
    expect(res.documents.map((d) => d.formattedChapterNumber)).toEqual(['1', '1', '01', '02']);
  });

  it('섹션 이름은 문서 경계에서 자동 상속하지 않고 문서 내부에서만 전방 상속한다', () => {
    const b = book([docEntry('d1'), docEntry('d2')]);
    const res = resolveBookNumbering(
      b,
      new Map([
        [
          'd1',
          {
            pages: [
              makePage('p1', { sectionName: '서문' }),
              makePage('p2'),
            ],
          },
        ],
        ['d2', { pages: [makePage('p3')] }],
      ]),
    );
    expect(res.documents[0]?.effectiveSections).toEqual(['서문', '서문']);
    expect(res.documents[1]?.effectiveSections).toEqual(['']);
  });

  it('누락 문서는 빈 페이지 배열로 안전 처리한다(throw 금지)', () => {
    const b = book([docEntry('missing'), docEntry('d2')]);
    const res = resolveBookNumbering(b, new Map([['d2', pages(2)]]));
    expect(res.documents[0]?.formattedPageNumbers).toEqual([]);
    expect(res.documents[1]?.formattedPageNumbers).toEqual(['1', '2']);
    expect(res.totalContentPages).toBe(2);
  });
});
