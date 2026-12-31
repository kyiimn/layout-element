/**
 * 북 매니페스트(`BookData`) 정규화 순수 함수.
 *
 * 잘못된 입력을 throw 없이 결정론적으로 치유한다. DOM·window 참조 금지.
 *
 * @file src/engine/book-normalize.ts
 */

import type {
  BookData,
  BookDocumentEntry,
  BookDocumentNumberingOverride,
  BookNumberFormat,
  BookNumberingOptions,
  BookPageOrderPolicy,
  BookSyncOptions,
} from "../types";
import { cloneListCounterState, type ListCounterState } from "./list-numbering";

const DEFAULT_PAGE_ORDER: BookPageOrderPolicy = "continue-from-previous";
const DEFAULT_PAGE_COUNT_SCOPE = "book";
const DEFAULT_PAGE_FORMAT: BookNumberFormat = "decimal";
const DEFAULT_CHAPTER_FORMAT: BookNumberFormat = "decimal";

const normalizeNumberingOptions = (
  raw: BookNumberingOptions | undefined,
): BookNumberingOptions | undefined => {
  if (!raw || typeof raw !== "object") return undefined;
  const normalized: BookNumberingOptions = {
    ...(raw.pageOrder !== undefined && raw.pageOrder !== DEFAULT_PAGE_ORDER && { pageOrder: raw.pageOrder }),
    ...(raw.insertBlankPage === true && { insertBlankPage: true }),
    ...(raw.autoUpdatePageAndSectionNumbers === false && { autoUpdatePageAndSectionNumbers: false }),
    ...(raw.pageCountScope !== undefined && raw.pageCountScope !== DEFAULT_PAGE_COUNT_SCOPE && { pageCountScope: raw.pageCountScope }),
  };
  return Object.keys(normalized).length > 0 ? normalized : undefined;
};

const normalizeSyncOptions = (
  raw: BookSyncOptions | undefined,
): BookSyncOptions | undefined => {
  if (!raw || typeof raw !== "object") return undefined;
  const normalized: BookSyncOptions = {
    ...(raw.paragraphStyles === false && { paragraphStyles: false }),
    ...(raw.characterStyles === false && { characterStyles: false }),
    ...(raw.colors === false && { colors: false }),
    ...(raw.masters === false && { masters: false }),
    ...(raw.tocStyles === false && { tocStyles: false }),
    ...(raw.crossReferenceFormats === false && { crossReferenceFormats: false }),
    ...(raw.lists === false && { lists: false }),
    ...(raw.footnoteOptions === true && { footnoteOptions: true }),
    ...(raw.endnoteOptions === true && { endnoteOptions: true }),
  };
  return Object.keys(normalized).length > 0 ? normalized : undefined;
};

const normalizePositiveInt = (value: number | undefined): number | undefined => {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.max(1, Math.floor(value));
};

const normalizeDocumentNumbering = (
  raw: BookDocumentNumberingOverride | undefined,
): BookDocumentNumberingOverride | undefined => {
  if (!raw || typeof raw !== "object") return undefined;
  const prefix = typeof raw.pageNumberPrefix === "string" ? raw.pageNumberPrefix.trim() : undefined;
  const startPageNumber = normalizePositiveInt(raw.startPageNumber);
  const startChapterNumber = normalizePositiveInt(raw.startChapterNumber);
  const normalized: BookDocumentNumberingOverride = {
    ...(raw.pageMode === "start-at" && { pageMode: "start-at" as const }),
    ...(raw.pageMode === "start-at" && startPageNumber !== undefined && { startPageNumber }),
    ...(raw.pageNumberFormat !== undefined && raw.pageNumberFormat !== DEFAULT_PAGE_FORMAT && { pageNumberFormat: raw.pageNumberFormat }),
    ...(prefix !== undefined && prefix.length > 0 && { pageNumberPrefix: prefix }),
    ...(raw.includePrefixInPageNumbers === false && { includePrefixInPageNumbers: false }),
    ...(raw.chapterMode !== undefined && raw.chapterMode !== "continue" && { chapterMode: raw.chapterMode }),
    ...(raw.chapterMode === "start-at" && startChapterNumber !== undefined && { startChapterNumber }),
    ...(raw.chapterNumberFormat !== undefined && raw.chapterNumberFormat !== DEFAULT_CHAPTER_FORMAT && { chapterNumberFormat: raw.chapterNumberFormat }),
  };
  return Object.keys(normalized).length > 0 ? normalized : undefined;
};

const normalizeListSeeds = (
  raw: Readonly<Record<string, ListCounterState>> | undefined,
): Readonly<Record<string, ListCounterState>> | undefined => {
  if (!raw || typeof raw !== "object") return undefined;
  const cloned: Record<string, ListCounterState> = {};
  for (const [key, state] of Object.entries(raw)) {
    if (state === undefined) continue;
    cloned[key] = cloneListCounterState(state);
  }
  return Object.keys(cloned).length > 0 ? cloned : undefined;
};

const normalizeNoteSeedValue = (value: number | undefined): number | undefined =>
  value !== undefined && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : undefined;

const normalizeNoteSeeds = (
  raw: BookDocumentEntry["cachedNoteSeeds"],
): BookDocumentEntry["cachedNoteSeeds"] => {
  if (!raw || typeof raw !== "object") return undefined;
  const footnote = normalizeNoteSeedValue(raw.footnote);
  const endnote = normalizeNoteSeedValue(raw.endnote);
  if (footnote === undefined && endnote === undefined) return undefined;
  return {
    ...(footnote !== undefined && { footnote }),
    ...(endnote !== undefined && { endnote }),
  };
};

const normalizeDocumentEntry = (entry: BookDocumentEntry): BookDocumentEntry => {
  const numbering = normalizeDocumentNumbering(entry.numbering);
  const cachedListSeeds = normalizeListSeeds(entry.cachedListSeeds);
  const cachedNoteSeeds = normalizeNoteSeeds(entry.cachedNoteSeeds);
  return {
    id: entry.id,
    title: entry.title,
    sourceRef: entry.sourceRef,
    ...(numbering !== undefined && { numbering }),
    ...(entry.cachedPageRange !== undefined && { cachedPageRange: entry.cachedPageRange }),
    ...(cachedListSeeds !== undefined && { cachedListSeeds }),
    ...(cachedNoteSeeds !== undefined && { cachedNoteSeeds }),
  };
};

/**
 * `BookData`를 결정론적으로 정규화한다.
 *
 * - 중복 `documents[].id`는 첫 등장만 유지한다.
 * - `styleSourceDocumentId`가 미지정이거나 목록에 없으면 `documents[0]?.id`로 치유한다(빈 목록이면 생략).
 * - 기본값과 같은 옵션 필드는 omit-when-default로 제거한다.
 *
 * @param raw - 정규화할 북 데이터
 * @returns 새로 조립한 정규화 `BookData` (입력 불변)
 * @throws 없음 — 잘못된 항목은 결정론적으로 치유·생략한다
 * @example
 * ```ts
 * const normalized = normalizeBookData({
 *   id: 'book-1',
 *   name: '내 책',
 *   documents: [
 *     { id: 'doc-1', title: '서문', sourceRef: 'chapters/01.pubx' },
 *     { id: 'doc-1', title: '중복', sourceRef: 'chapters/dup.pubx' },
 *   ],
 *   styleSourceDocumentId: 'missing-doc',
 * });
 * // documents → [{ id: 'doc-1', ... }], styleSourceDocumentId → 'doc-1'
 * ```
 */
const safeReadProp = <T>(obj: unknown, key: string): T | undefined => {
  if (obj === null || obj === undefined || typeof obj !== "object") return undefined;
  try {
    return (obj as Record<string, unknown>)[key] as T | undefined;
  } catch {
    return undefined;
  }
};

export const normalizeBookData = (raw: BookData): BookData => {
  if (raw === null || raw === undefined || typeof raw !== "object" || Array.isArray(raw)) {
    return { id: "", name: "", documents: [] };
  }
  const seenIds = new Set<string>();
  const documents: BookDocumentEntry[] = [];
  const rawDocs = safeReadProp<unknown>(raw, "documents");
  for (const entry of Array.isArray(rawDocs) ? rawDocs : []) {
    if (entry === null || entry === undefined || typeof entry !== "object" || Array.isArray(entry)) continue;
    const entryId = safeReadProp<unknown>(entry, "id");
    if (typeof entryId !== "string" || entryId.length === 0) continue;
    if (seenIds.has(entryId)) continue;
    seenIds.add(entryId);
    const title = safeReadProp<unknown>(entry, "title");
    const sourceRef = safeReadProp<unknown>(entry, "sourceRef");
    const numbering = safeReadProp<BookDocumentEntry["numbering"]>(entry, "numbering");
    const cachedPageRange = safeReadProp<BookDocumentEntry["cachedPageRange"]>(entry, "cachedPageRange");
    const cachedListSeeds = safeReadProp<BookDocumentEntry["cachedListSeeds"]>(entry, "cachedListSeeds");
    const cachedNoteSeeds = safeReadProp<BookDocumentEntry["cachedNoteSeeds"]>(entry, "cachedNoteSeeds");
    documents.push(
      normalizeDocumentEntry({
        id: entryId,
        title: typeof title === "string" ? title : "",
        sourceRef: typeof sourceRef === "string" ? sourceRef : "",
        ...(numbering !== undefined && { numbering }),
        ...(cachedPageRange !== undefined && { cachedPageRange }),
        ...(cachedListSeeds !== undefined && { cachedListSeeds }),
        ...(cachedNoteSeeds !== undefined && { cachedNoteSeeds }),
      }),
    );
  }

  const rawRequestedSourceId = safeReadProp<unknown>(raw, "styleSourceDocumentId");
  const requestedSourceId = typeof rawRequestedSourceId === "string" ? rawRequestedSourceId : undefined;
  const styleSourceDocumentId =
    requestedSourceId !== undefined && seenIds.has(requestedSourceId)
      ? requestedSourceId
      : documents[0]?.id;

  const numberingOptions = normalizeNumberingOptions(
    safeReadProp<BookData["numberingOptions"]>(raw, "numberingOptions"),
  );
  const syncOptions = normalizeSyncOptions(
    safeReadProp<BookData["syncOptions"]>(raw, "syncOptions"),
  );

  const rawId = safeReadProp<unknown>(raw, "id");
  const rawName = safeReadProp<unknown>(raw, "name");

  return {
    id: typeof rawId === "string" ? rawId : "",
    name: typeof rawName === "string" ? rawName : "",
    documents,
    ...(styleSourceDocumentId !== undefined && { styleSourceDocumentId }),
    ...(numberingOptions !== undefined && { numberingOptions }),
    ...(syncOptions !== undefined && { syncOptions }),
  };
};
