/**
 * 북 전체 페이지 번호·서식·접두사·챕터 번호·섹션·자동 빈 페이지·PDF 글로벌
 * 오프셋을 산출하는 단일 소스 번호 계산 엔진.
 *
 * 화면 렌더링(`DocumentEngine`), 목차(`toc-engine`), 상호 참조(`cross-ref-engine`),
 * 색인(`index-engine`), PDF 출력(`pdf-gen`) 5곳이 공유한다.
 *
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/book-numbering.ts
 */

import type {
  BookData,
  BookDocumentEntry,
  BookDocumentNumberingOverride,
  BookNumberFormat,
  BookNumberingOptions,
  DocumentData,
  PageData,
} from "../types";
import { resolvePageEffectiveNumbers, resolvePageEffectiveSections } from "./page-order";
import { toBijectiveAlpha, toRoman } from "./number-formatting";

export type BookDocumentNumberingResult = {
  documentId: string;
  documentIndex: number;
  /** 문서 내 각 페이지의 수치 유효 번호 (길이 === doc.pages.length) */
  effectivePageNumbers: number[];
  /** 서식·접두사 적용된 표시 문자열 (예: 'i', 'ii', 'A-1', '12') */
  formattedPageNumbers: string[];
  /** 전방 상속된 섹션 이름 (앞 문서 마지막 섹션은 문서 경계에서 자동 상속하지 않음 — InDesign 규격) */
  effectiveSections: string[];
  /** 챕터 번호 수치 및 포맷 문자열 */
  chapterNumber: number;
  formattedChapterNumber: string;
  /** `insertBlankPage` 정책으로 이 문서 끝에 삽입되어야 하는 자동 빈 페이지 수 (0 또는 1) */
  trailingBlankPages: 0 | 1;
  /** 북 통합 PDF 기준 이 문서의 첫 페이지 0-based 글로벌 인덱스 */
  globalPdfPageOffset: number;
};

export type BookResolvedNumbering = {
  documents: BookDocumentNumberingResult[];
  /** 북 전체 콘텐츠 페이지 수 (빈 페이지 제외) */
  totalContentPages: number;
  /** 북 통합 PDF 전체 물리 페이지 수 (자동 빈 페이지 포함) */
  totalPdfPages: number;
};

const DEFAULT_PAGE_ORDER = "continue-from-previous";

/**
 * 정수 값을 지정 서식의 표시 문자열로 변환하고 선택적 접두사를 붙인다.
 *
 * 기존 `number-formatting.ts`의 `toRoman`·`toBijectiveAlpha`를 재사용한다.
 *
 * @param value - 1 이상의 정수(방어적으로 max(1, floor) 정규화)
 * @param format - 번호 서식
 * @param prefix - 페이지 접두사(예: 'A-')
 * @returns 서식·접두사가 적용된 표시 문자열
 * @throws 없음
 * @example
 * formatBookNumber(3, 'lower-roman');            // 'iii'
 * formatBookNumber(2, 'decimal-zero');           // '02'
 * formatBookNumber(1, 'decimal', 'A-');          // 'A-1'
 */
export const formatBookNumber = (
  value: number,
  format: BookNumberFormat,
  prefix?: string,
): string => {
  const n = Math.max(1, Math.floor(value));
  let core: string;
  switch (format) {
    case "decimal-zero":
      core = String(n).padStart(2, "0");
      break;
    case "lower-roman":
      core = toRoman(n, false);
      break;
    case "upper-roman":
      core = toRoman(n, true);
      break;
    case "lower-alpha":
      core = toBijectiveAlpha(n, false);
      break;
    case "upper-alpha":
      core = toBijectiveAlpha(n, true);
      break;
    case "decimal":
    default:
      core = String(n);
      break;
  }
  return `${prefix ?? ""}${core}`;
};

const normalizeStartNumber = (value: number | undefined): number | undefined => {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.max(1, Math.floor(value));
};

type PageSpec = { id: string; pageNumber?: number };

const toPageSpecs = (pages: ReadonlyArray<Pick<PageData, "id" | "pageNumber" | "sectionName">>): {
  numberSpecs: PageSpec[];
  sectionSpecs: { id: string; sectionName?: string }[];
} => ({
  numberSpecs: pages.map((p, i) => ({
    id: p.id ?? `page-${i}`,
    ...(p.pageNumber !== undefined && { pageNumber: p.pageNumber }),
  })),
  sectionSpecs: pages.map((p, i) => ({
    id: p.id ?? `page-${i}`,
    ...(p.sectionName !== undefined && { sectionName: p.sectionName }),
  })),
});

const resolveChapterNumber = (
  numbering: BookDocumentNumberingOverride | undefined,
  isFirst: boolean,
  prevChapter: number,
): number => {
  const mode = numbering?.chapterMode ?? "continue";
  if (mode === "start-at") {
    const explicit = normalizeStartNumber(numbering?.startChapterNumber);
    return explicit ?? (isFirst ? 1 : prevChapter + 1);
  }
  if (mode === "same-as-previous") {
    return isFirst ? 1 : prevChapter;
  }
  return isFirst ? 1 : prevChapter + 1;
};

const resolveBookPageStart = (
  options: BookNumberingOptions | undefined,
  numbering: BookDocumentNumberingOverride | undefined,
  cursor: number,
  isFirst: boolean,
): { start: number; skippedForParity: boolean } => {
  if (numbering?.pageMode === "start-at") {
    const explicit = normalizeStartNumber(numbering.startPageNumber);
    if (explicit !== undefined) return { start: explicit, skippedForParity: false };
  }
  // 패리티 정책은 문서 경계(앞 문서 → 다음 문서)에서만 적용한다. 첫 문서는 앞 문서가
  // 없으므로 빈 페이지를 삽입할 소유 문서가 없다 — 커서(기본 1)에서 시작한다.
  if (isFirst) return { start: cursor, skippedForParity: false };
  const policy = options?.pageOrder ?? DEFAULT_PAGE_ORDER;
  if (policy === "continue-on-next-odd" && cursor % 2 === 0) {
    return { start: cursor + 1, skippedForParity: true };
  }
  if (policy === "continue-on-next-even" && cursor % 2 === 1) {
    return { start: cursor + 1, skippedForParity: true };
  }
  return { start: cursor, skippedForParity: false };
};

/**
 * 북 매니페스트와 문서 메타로 북 전체 번호 체계를 확정한다.
 *
 * - `continue-from-previous`: 이전 문서 마지막 수치 + 1
 * - `continue-on-next-odd`: 다음 번호가 짝수면 +1(홀수로 맞춤)
 * - `continue-on-next-even`: 다음 번호가 홀수면 +1(짝수로 맞춤)
 * - `insertBlankPage === true`일 때 패리티 보정이 필요한 경우 북 순서상 바로 앞 문서
 *   엔트리에 `trailingBlankPages = 1`을 귀속한다(앞 문서가 0페이지여도 동일)
 * - 개별 문서 `pageMode === 'start-at'`은 역행 리셋을 허용한다
 * - 누락 문서(`docsById.get(entry.id) === undefined`)는 빈 페이지 배열로 안전 처리한다
 *
 * @param book - 북 매니페스트
 * @param docsById - 문서 ID → 문서 데이터(`pages`만 사용)
 * @returns 북 번호 계산 결과 (`documents`·`totalContentPages`·`totalPdfPages`)
 * @throws 없음 — 누락 문서·빈 페이지를 안전 처리한다
 * @example
 * ```ts
 * const numbering = resolveBookNumbering(book, new Map([
 *   ['doc-1', { pages: [{ id: 'p1' }, { id: 'p2' }] }],
 *   ['doc-2', { pages: [{ id: 'p3' }] }],
 * ]));
 * numbering.documents[0].formattedPageNumbers; // ['1', '2']
 * numbering.documents[1].formattedPageNumbers; // ['3']
 * ```
 */
export const resolveBookNumbering = (
  book: BookData,
  docsById: ReadonlyMap<string, Pick<DocumentData, "pages">>,
): BookResolvedNumbering => {
  const options = book.numberingOptions;
  const insertBlankPage = options?.insertBlankPage === true;
  const entries: BookDocumentEntry[] = book.documents;

  const results: BookDocumentNumberingResult[] = [];
  let cursor = 1;
  let prevChapter = 0;

  for (let documentIndex = 0; documentIndex < entries.length; documentIndex++) {
    const entry = entries[documentIndex];
    if (entry === undefined) continue;
    const doc = docsById.get(entry.id);
    const rawPages = doc?.pages ?? [];
    const { numberSpecs, sectionSpecs } = toPageSpecs(rawPages);
    const pageCount = rawPages.length;

    const { start, skippedForParity } = resolveBookPageStart(
      options,
      entry.numbering,
      cursor,
      documentIndex === 0,
    );
    if (skippedForParity && insertBlankPage && documentIndex > 0) {
      // 빈 페이지는 북 순서상 바로 앞 문서 엔트리에 귀속한다 — 앞 문서가 0페이지여도
      // 이전의 마지막 유페이지 문서로 밀려나가지 않는다(배지·PDF 오프셋 귀속 일치).
      const prev = results[results.length - 1];
      if (prev !== undefined) prev.trailingBlankPages = 1;
    }

    const effectivePageNumbers = resolvePageEffectiveNumbers(numberSpecs, { startNumber: start });
    const effectiveSections = resolvePageEffectiveSections(sectionSpecs);
    const pageFormat = entry.numbering?.pageNumberFormat ?? "decimal";
    const pagePrefix = entry.numbering?.pageNumberPrefix;
    const includePrefix = entry.numbering?.includePrefixInPageNumbers !== false;
    const formattedPageNumbers = effectivePageNumbers.map((n) =>
      formatBookNumber(n, pageFormat, includePrefix ? pagePrefix : undefined),
    );

    const chapterNumber = resolveChapterNumber(entry.numbering, documentIndex === 0, prevChapter);
    const chapterFormat = entry.numbering?.chapterNumberFormat ?? "decimal";
    const formattedChapterNumber = formatBookNumber(chapterNumber, chapterFormat);

    results.push({
      documentId: entry.id,
      documentIndex,
      effectivePageNumbers,
      formattedPageNumbers,
      effectiveSections,
      chapterNumber,
      formattedChapterNumber,
      trailingBlankPages: 0,
      globalPdfPageOffset: 0,
    });

    prevChapter = chapterNumber;
    if (pageCount > 0) {
      const last = effectivePageNumbers[effectivePageNumbers.length - 1];
      cursor = (last ?? start) + 1;
    } else {
      cursor = start;
    }
  }

  let offset = 0;
  let totalContentPages = 0;
  let totalPdfPages = 0;
  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    if (result === undefined) continue;
    const entry = entries[i];
    const pageCount = entry !== undefined ? (docsById.get(entry.id)?.pages?.length ?? 0) : 0;
    result.globalPdfPageOffset = offset;
    offset += pageCount + result.trailingBlankPages;
    totalContentPages += pageCount;
    totalPdfPages += pageCount + result.trailingBlankPages;
  }

  return { documents: results, totalContentPages, totalPdfPages };
};

export interface BookResolvedDocumentEntry<
  TDoc extends Pick<DocumentData, "pages"> = DocumentData,
  TEngine = unknown,
> {
  readonly index: number;
  readonly entry: BookDocumentEntry;
  readonly doc: TDoc;
  readonly numbering: BookDocumentNumberingResult;
  readonly engine: TEngine | undefined;
}

/**
 * 북 번호 계산과 문서/엔진 맵 조회를 단일 경로로 결합한다.
 */
export const resolveBookDocumentEntries = <
  TDoc extends Pick<DocumentData, "pages"> = DocumentData,
  TEngine = unknown,
>(
  book: BookData,
  docsById: ReadonlyMap<string, TDoc>,
  enginesById?: ReadonlyMap<string, TEngine>,
): {
  readonly resolved: BookResolvedNumbering;
  readonly entries: BookResolvedDocumentEntry<TDoc, TEngine>[];
} => {
  const resolved = resolveBookNumbering(book, docsById);
  const entries: BookResolvedDocumentEntry<TDoc, TEngine>[] = [];
  const docs = book.documents;
  for (let i = 0; i < docs.length; i++) {
    const entry = docs[i];
    if (entry === undefined) continue;
    const doc = docsById.get(entry.id);
    const numbering = resolved.documents[i];
    if (doc === undefined || numbering === undefined) continue;
    entries.push({
      index: i,
      entry,
      doc,
      numbering,
      engine: enginesById?.get(entry.id),
    });
  }
  return { resolved, entries };
};

/**
 * 번호 계산 없이 북 내 존재하는 `(entry, doc)` 쌍만 순회한다.
 */
export function* iterExistingBookDocuments<
  TDoc extends Pick<DocumentData, "pages"> = DocumentData,
>(
  book: BookData,
  docsById: ReadonlyMap<string, TDoc>,
): Generator<{ readonly entry: BookDocumentEntry; readonly doc: TDoc }> {
  for (const entry of book.documents) {
    const doc = docsById.get(entry.id);
    if (doc === undefined) continue;
    yield { entry, doc };
  }
}
