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
import { isForbiddenSwatchKey } from "./color-resolver";
import { cloneListCounterState, type ListCounterState } from "./list-numbering";

const DEFAULT_PAGE_ORDER: BookPageOrderPolicy = "continue-from-previous";
const DEFAULT_PAGE_COUNT_SCOPE = "book";
const DEFAULT_PAGE_FORMAT: BookNumberFormat = "decimal";
const DEFAULT_CHAPTER_FORMAT: BookNumberFormat = "decimal";

const safeReadProp = <T>(obj: unknown, key: string): T | undefined => {
  if (obj === null || typeof obj !== "object") return undefined;
  try {
    return (obj as Record<string, unknown>)[key] as T | undefined;
  } catch {
    return undefined;
  }
};

const normalizeNumberingOptions = (
  raw: BookNumberingOptions | undefined,
): BookNumberingOptions | undefined => {
  if (!raw || typeof raw !== "object") return undefined;
  const pageOrder = safeReadProp<BookPageOrderPolicy>(raw, "pageOrder");
  const insertBlankPage = safeReadProp<boolean>(raw, "insertBlankPage");
  const autoUpdatePageAndSectionNumbers = safeReadProp<boolean>(raw, "autoUpdatePageAndSectionNumbers");
  const pageCountScope = safeReadProp<BookNumberingOptions["pageCountScope"]>(raw, "pageCountScope");
  const normalized: BookNumberingOptions = {
    ...(pageOrder !== undefined && pageOrder !== DEFAULT_PAGE_ORDER && { pageOrder }),
    ...(insertBlankPage === true && { insertBlankPage: true }),
    ...(autoUpdatePageAndSectionNumbers === false && { autoUpdatePageAndSectionNumbers: false }),
    ...(pageCountScope !== undefined && pageCountScope !== DEFAULT_PAGE_COUNT_SCOPE && { pageCountScope }),
  };
  return Object.keys(normalized).length > 0 ? normalized : undefined;
};

const normalizeSyncOptions = (
  raw: BookSyncOptions | undefined,
): BookSyncOptions | undefined => {
  if (!raw || typeof raw !== "object") return undefined;
  const normalized: BookSyncOptions = {
    ...(safeReadProp<boolean>(raw, "paragraphStyles") === false && { paragraphStyles: false }),
    ...(safeReadProp<boolean>(raw, "characterStyles") === false && { characterStyles: false }),
    ...(safeReadProp<boolean>(raw, "colors") === false && { colors: false }),
    ...(safeReadProp<boolean>(raw, "masters") === false && { masters: false }),
    ...(safeReadProp<boolean>(raw, "tocStyles") === false && { tocStyles: false }),
    ...(safeReadProp<boolean>(raw, "crossReferenceFormats") === false && { crossReferenceFormats: false }),
    ...(safeReadProp<boolean>(raw, "lists") === false && { lists: false }),
    ...(safeReadProp<boolean>(raw, "footnoteOptions") === true && { footnoteOptions: true }),
    ...(safeReadProp<boolean>(raw, "endnoteOptions") === true && { endnoteOptions: true }),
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
  const rawPrefix = safeReadProp<unknown>(raw, "pageNumberPrefix");
  const prefix = typeof rawPrefix === "string" ? rawPrefix.trim() : undefined;
  const pageMode = safeReadProp<BookDocumentNumberingOverride["pageMode"]>(raw, "pageMode");
  const startPageNumber = normalizePositiveInt(safeReadProp<number>(raw, "startPageNumber"));
  const pageNumberFormat = safeReadProp<BookNumberFormat>(raw, "pageNumberFormat");
  const includePrefixInPageNumbers = safeReadProp<boolean>(raw, "includePrefixInPageNumbers");
  const chapterMode = safeReadProp<BookDocumentNumberingOverride["chapterMode"]>(raw, "chapterMode");
  const startChapterNumber = normalizePositiveInt(safeReadProp<number>(raw, "startChapterNumber"));
  const chapterNumberFormat = safeReadProp<BookNumberFormat>(raw, "chapterNumberFormat");
  const normalized: BookDocumentNumberingOverride = {
    ...(pageMode === "start-at" && { pageMode: "start-at" as const }),
    ...(pageMode === "start-at" && startPageNumber !== undefined && { startPageNumber }),
    ...(pageNumberFormat !== undefined && pageNumberFormat !== DEFAULT_PAGE_FORMAT && { pageNumberFormat }),
    ...(prefix !== undefined && prefix.length > 0 && { pageNumberPrefix: prefix }),
    ...(includePrefixInPageNumbers === false && { includePrefixInPageNumbers: false }),
    ...(chapterMode !== undefined && chapterMode !== "continue" && { chapterMode }),
    ...(chapterMode === "start-at" && startChapterNumber !== undefined && { startChapterNumber }),
    ...(chapterNumberFormat !== undefined && chapterNumberFormat !== DEFAULT_CHAPTER_FORMAT && { chapterNumberFormat }),
  };
  return Object.keys(normalized).length > 0 ? normalized : undefined;
};

const normalizeListSeeds = (
  raw: Readonly<Record<string, ListCounterState>> | undefined,
): Readonly<Record<string, ListCounterState>> | undefined => {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  let keys: string[];
  try {
    keys = Object.keys(raw);
  } catch {
    return undefined;
  }
  const cloned: Record<string, ListCounterState> = Object.create(null);
  let hasEntry = false;
  for (const key of keys) {
    if (isForbiddenSwatchKey(key)) continue;
    const state = safeReadProp<unknown>(raw, key);
    if (state === null || typeof state !== "object" || Array.isArray(state)) continue;
    cloned[key] = cloneListCounterState(state as ListCounterState);
    hasEntry = true;
  }
  return hasEntry ? { ...cloned } : undefined;
};

const normalizeNoteSeedValue = (value: number | undefined): number | undefined =>
  value !== undefined && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : undefined;

const normalizeNoteSeeds = (
  raw: BookDocumentEntry["cachedNoteSeeds"],
): BookDocumentEntry["cachedNoteSeeds"] => {
  if (!raw || typeof raw !== "object") return undefined;
  const footnote = normalizeNoteSeedValue(safeReadProp<number>(raw, "footnote"));
  const endnote = normalizeNoteSeedValue(safeReadProp<number>(raw, "endnote"));
  if (footnote === undefined && endnote === undefined) return undefined;
  return {
    ...(footnote !== undefined && { footnote }),
    ...(endnote !== undefined && { endnote }),
  };
};

const normalizeDocumentEntry = (entry: BookDocumentEntry): BookDocumentEntry => {
  const numbering = normalizeDocumentNumbering(safeReadProp<BookDocumentNumberingOverride>(entry, "numbering"));
  const cachedListSeeds = normalizeListSeeds(safeReadProp<Readonly<Record<string, ListCounterState>>>(entry, "cachedListSeeds"));
  const cachedNoteSeeds = normalizeNoteSeeds(safeReadProp<BookDocumentEntry["cachedNoteSeeds"]>(entry, "cachedNoteSeeds"));
  const cachedPageRange = safeReadProp<BookDocumentEntry["cachedPageRange"]>(entry, "cachedPageRange");
  return {
    id: entry.id,
    title: entry.title,
    sourceRef: entry.sourceRef,
    ...(numbering !== undefined && { numbering }),
    ...(cachedPageRange !== undefined && { cachedPageRange }),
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
