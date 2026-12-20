/**
 * 북 스타일 소스 동기화 엔진 (InDesign Synchronize Options 대응).
 *
 * 스타일 소스 문서의 스타일·색상·마스터·목차 스타일·상호참조 형식·목록·각주/미주
 * 옵션을 대상 문서로 비파괴 동기화한다. 추가 + 이름/키 일치 시 덮어쓰기만 수행하며
 * 대상 문서에만 존재하는 항목은 삭제하지 않는다.
 *
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/book-sync.ts
 */

import type {
  BookData,
  BookSyncOptions,
  CMYKColorSet,
  CrossReferenceFormatData,
  DocumentData,
  EndnoteOptions,
  FootnoteOptions,
  ListDefinition,
  MasterPageData,
  NamedStyleDefinition,
  NamedStyles,
  TocStyleDefinition,
} from "../types";

export type BookSyncDocumentReport = {
  documentId: string;
  added: string[];
  updated: string[];
  unchanged: string[];
  counts: { added: number; updated: number; unchanged: number };
};

export type BookSyncDocumentResult = {
  document: DocumentData;
  report: BookSyncDocumentReport;
};

export type BookSyncResult = {
  book: BookData;
  documents: ReadonlyMap<string, DocumentData>;
  changedDocumentIds: string[];
  reports: BookSyncDocumentReport[];
};

import { areStructuredValuesEqual } from "./style-resolver";

const clone = <T>(value: T): T => structuredClone(value);

const allocateUniqueId = (preferredId: string, usedIds: Set<string>, prefix: string): string => {
  if (!usedIds.has(preferredId)) {
    usedIds.add(preferredId);
    return preferredId;
  }
  let suffix = 1;
  let candidate = `${prefix}-${preferredId}-${suffix}`;
  while (usedIds.has(candidate)) {
    suffix++;
    candidate = `${prefix}-${preferredId}-${suffix}`;
  }
  usedIds.add(candidate);
  return candidate;
};

type SyncTracker = {
  added: string[];
  updated: string[];
  unchanged: string[];
  record: (kind: "added" | "updated" | "unchanged", key: string) => void;
};

const createTracker = (): SyncTracker => {
  const added: string[] = [];
  const updated: string[] = [];
  const unchanged: string[] = [];
  return {
    added,
    updated,
    unchanged,
    record: (kind, key) => {
      if (kind === "added") added.push(key);
      else if (kind === "updated") updated.push(key);
      else unchanged.push(key);
    },
  };
};

const isCharacterStyle = (style: NamedStyleDefinition): boolean => style.type === "character";

const syncNamedStyles = (
  source: NamedStyles | undefined,
  target: NamedStyles | undefined,
  options: BookSyncOptions,
  tracker: SyncTracker,
): NamedStyles | undefined => {
  if (!source || source.length === 0) return target;
  const next: NamedStyles = target ? target.map((s) => clone(s)) : [];
  for (const sourceStyle of source) {
    const character = isCharacterStyle(sourceStyle);
    const enabled = character
      ? options.characterStyles !== false
      : options.paragraphStyles !== false;
    if (!enabled) continue;
    const label = `${character ? "characterStyle" : "paragraphStyle"}:${sourceStyle.name}`;
    const idx = next.findIndex(
      (t) => t.name === sourceStyle.name && isCharacterStyle(t) === character,
    );
    const incoming = clone(sourceStyle);
    if (idx < 0) {
      next.push(incoming);
      tracker.record("added", label);
      continue;
    }
    const existing = next[idx];
    if (existing !== undefined && areStructuredValuesEqual(existing, incoming)) {
      tracker.record("unchanged", label);
    } else {
      next[idx] = incoming;
      tracker.record("updated", label);
    }
  }
  return next.length > 0 ? next : undefined;
};

const syncColors = (
  source: CMYKColorSet | undefined,
  target: CMYKColorSet | undefined,
  options: BookSyncOptions,
  tracker: SyncTracker,
): CMYKColorSet | undefined => {
  if (options.colors === false || !source) return target;
  const names = Object.keys(source);
  if (names.length === 0) return target;
  const next: CMYKColorSet = target ? clone(target) : {};
  for (const name of names) {
    const sourceColor = source[name];
    if (sourceColor === undefined) continue;
    const incoming = clone(sourceColor);
    const label = `color:${name}`;
    const existing = next[name];
    if (existing === undefined) {
      next[name] = incoming;
      tracker.record("added", label);
    } else if (areStructuredValuesEqual(existing, incoming)) {
      tracker.record("unchanged", label);
    } else {
      next[name] = incoming;
      tracker.record("updated", label);
    }
  }
  return Object.keys(next).length > 0 ? next : undefined;
};

const masterMatchKey = (master: MasterPageData): string =>
  master.prefix && master.prefix.length > 0 ? master.prefix : master.name;

const syncMasters = (
  source: MasterPageData[] | undefined,
  target: MasterPageData[] | undefined,
  options: BookSyncOptions,
  tracker: SyncTracker,
): MasterPageData[] | undefined => {
  if (options.masters === false || !source || source.length === 0) return target;
  const next: MasterPageData[] = target ? target.map((m) => clone(m)) : [];

  const usedMasterIds = new Set(next.map((m) => m.id));
  const claimedTargetIndices = new Set<number>();
  const sourceIdToTargetId = new Map<string, string>();
  const matchedTargetIndexBySourceId = new Map<string, number>();
  for (const sm of source) {
    let idx = next.findIndex((tm, i) => !claimedTargetIndices.has(i) && tm.prefix === sm.prefix && sm.prefix.length > 0);
    if (idx < 0) idx = next.findIndex((tm, i) => !claimedTargetIndices.has(i) && tm.name === sm.name);
    const matched = idx >= 0 ? next[idx] : undefined;
    const targetId = matched !== undefined ? matched.id : allocateUniqueId(sm.id, usedMasterIds, "master");
    sourceIdToTargetId.set(sm.id, targetId);
    if (idx >= 0) {
      claimedTargetIndices.add(idx);
      matchedTargetIndexBySourceId.set(sm.id, idx);
    }
  }

  for (const sm of source) {
    const label = `master:${masterMatchKey(sm)}`;
    const targetId = sourceIdToTargetId.get(sm.id) ?? sm.id;
    const remappedBasedOn =
      sm.basedOnMasterId !== undefined
        ? (sourceIdToTargetId.get(sm.basedOnMasterId) ?? sm.basedOnMasterId)
        : undefined;
    const incoming: MasterPageData = {
      ...clone(sm),
      id: targetId,
      ...(remappedBasedOn !== undefined && { basedOnMasterId: remappedBasedOn }),
    };
    if (remappedBasedOn === undefined) delete (incoming as Partial<MasterPageData>).basedOnMasterId;

    const idx = matchedTargetIndexBySourceId.get(sm.id);
    if (idx === undefined) {
      next.push(incoming);
      tracker.record("added", label);
    } else if (areStructuredValuesEqual(next[idx], incoming)) {
      tracker.record("unchanged", label);
    } else {
      next[idx] = incoming;
      tracker.record("updated", label);
    }
  }
  return next.length > 0 ? next : undefined;
};

const syncNamedRegistry = <T extends { id: string; name: string }>(
  source: T[] | undefined,
  target: T[] | undefined,
  enabled: boolean,
  labelPrefix: string,
  tracker: SyncTracker,
): T[] | undefined => {
  if (!enabled || !source || source.length === 0) return target;
  const next: T[] = target ? target.map((item) => clone(item)) : [];
  const usedIds = new Set(next.map((item) => item.id));
  for (const sourceItem of source) {
    const label = `${labelPrefix}:${sourceItem.name}`;
    const idx = next.findIndex((t) => t.name === sourceItem.name);
    if (idx < 0) {
      const assignedId = allocateUniqueId(sourceItem.id, usedIds, labelPrefix);
      next.push({ ...clone(sourceItem), id: assignedId });
      tracker.record("added", label);
      continue;
    }
    const existingItem = next[idx];
    if (existingItem === undefined) continue;
    const incoming = { ...clone(sourceItem), id: existingItem.id };
    if (areStructuredValuesEqual(existingItem, incoming)) {
      tracker.record("unchanged", label);
    } else {
      next[idx] = incoming;
      tracker.record("updated", label);
    }
  }
  return next.length > 0 ? next : undefined;
};

const syncLists = (
  source: ListDefinition[] | undefined,
  target: ListDefinition[] | undefined,
  options: BookSyncOptions,
  tracker: SyncTracker,
): ListDefinition[] | undefined => {
  if (options.lists === false || !source || source.length === 0) return target;
  const next: ListDefinition[] = target ? target.map((l) => clone(l)) : [];
  for (const sourceList of source) {
    const label = `list:${sourceList.name}`;
    const idx = next.findIndex((l) => l.name === sourceList.name);
    const incoming = clone(sourceList);
    if (idx < 0) {
      next.push(incoming);
      tracker.record("added", label);
    } else if (areStructuredValuesEqual(next[idx], incoming)) {
      tracker.record("unchanged", label);
    } else {
      next[idx] = incoming;
      tracker.record("updated", label);
    }
  }
  return next.length > 0 ? next : undefined;
};

const syncOptionsObject = <T extends object>(
  source: T | undefined,
  target: T | undefined,
  enabled: boolean,
  label: string,
  tracker: SyncTracker,
): T | undefined => {
  if (!enabled || source === undefined) return target;
  if (target === undefined) {
    tracker.record("added", label);
    return clone(source);
  }
  if (areStructuredValuesEqual(target, source)) {
    tracker.record("unchanged", label);
    return target;
  }
  tracker.record("updated", label);
  return clone(source);
};

/**
 * 스타일 소스 문서의 스타일·색상·마스터·목차 스타일·상호참조 형식·목록·각주/미주
 * 옵션을 대상 문서로 비파괴 동기화한다.
 *
 * - 이름/키가 일치하는 항목은 덮어쓰고, 없는 항목은 추가하며, 대상 전용 항목은 보존한다.
 * - 마스터(`masters`)는 `prefix`(폴백 `name`)로 매칭하되 대상 문서의 기존 `id`를
 *   보존하고 `basedOnMasterId`를 대상 문서 ID 맵으로 리매핑한다.
 * - `tocStyles`·`crossReferenceFormats`는 `name`으로 매칭하되 대상의 기존 `id`를 보존해
 *   기존 `tocStyleId`·`formatId` 참조를 끊지 않는다.
 * - 입력 `source`/`target` 객체는 변이하지 않는다(깊은 복제 후 새 객체 반환).
 *
 * @param source - 스타일 소스 문서
 * @param target - 동기화 대상 문서
 * @param options - 동기화 항목 옵션
 * @returns 동기화된 새 문서와 변경 리포트
 * @throws 없음
 * @example
 * ```ts
 * const { document, report } = synchronizeBookDocument(sourceDoc, targetDoc, {
 *   paragraphStyles: true,
 *   colors: true,
 * });
 * report.counts.updated; // 갱신된 항목 수
 * ```
 */
export const synchronizeBookDocument = (
  source: DocumentData,
  target: DocumentData,
  options: BookSyncOptions = {},
): BookSyncDocumentResult => {
  const working: DocumentData = clone(target);
  const tracker = createTracker();

  const styles = syncNamedStyles(source.styles, working.styles, options, tracker);
  if (styles !== undefined) working.styles = styles;
  else delete working.styles;

  const colors = syncColors(source.colors, working.colors, options, tracker);
  if (colors !== undefined) working.colors = colors;
  else delete working.colors;

  const masters = syncMasters(source.masters, working.masters, options, tracker);
  if (masters !== undefined) working.masters = masters;
  else delete working.masters;

  const tocStyles = syncNamedRegistry<TocStyleDefinition>(
    source.tocStyles,
    working.tocStyles,
    options.tocStyles !== false,
    "tocStyle",
    tracker,
  );
  if (tocStyles !== undefined) working.tocStyles = tocStyles;
  else delete working.tocStyles;

  const xrefFormats = syncNamedRegistry<CrossReferenceFormatData>(
    source.crossReferenceFormats,
    working.crossReferenceFormats,
    options.crossReferenceFormats !== false,
    "crossReferenceFormat",
    tracker,
  );
  if (xrefFormats !== undefined) working.crossReferenceFormats = xrefFormats;
  else delete working.crossReferenceFormats;

  const lists = syncLists(source.lists, working.lists, options, tracker);
  if (lists !== undefined) working.lists = lists;
  else delete working.lists;

  const footnoteOptions = syncOptionsObject<FootnoteOptions>(
    source.footnoteOptions,
    working.footnoteOptions,
    options.footnoteOptions === true,
    "footnoteOptions",
    tracker,
  );
  if (footnoteOptions !== undefined) working.footnoteOptions = footnoteOptions;

  const endnoteOptions = syncOptionsObject<EndnoteOptions>(
    source.endnoteOptions,
    working.endnoteOptions,
    options.endnoteOptions === true,
    "endnoteOptions",
    tracker,
  );
  if (endnoteOptions !== undefined) working.endnoteOptions = endnoteOptions;

  return {
    document: working,
    report: {
      documentId: target.id ?? "",
      added: tracker.added,
      updated: tracker.updated,
      unchanged: tracker.unchanged,
      counts: {
        added: tracker.added.length,
        updated: tracker.updated.length,
        unchanged: tracker.unchanged.length,
      },
    },
  };
};

/**
 * 북의 스타일 소스 문서를 대상 문서들에 동기화한다.
 *
 * `styleSourceDocumentId`는 정규화된 북에서 먼저 찾고, 없으면 `documents[0]`을 소스로 쓴다.
 * `targetDocIds`를 생략하면 소스 자신을 제외한 북의 모든 문서가 대상이다.
 *
 * @param book - 북 매니페스트
 * @param docsById - 문서 ID → 문서 데이터 맵
 * @param options - 동기화 옵션
 * @param targetDocIds - 동기화 대상 문서 ID 목록 (생략 시 소스 제외 전체)
 * @returns 동기화된 문서 맵·변경 문서 ID 목록·문서별 리포트
 * @throws 없음
 */
export const synchronizeBook = (
  book: BookData,
  docsById: ReadonlyMap<string, DocumentData>,
  options: BookSyncOptions = {},
  targetDocIds?: readonly string[],
): BookSyncResult => {
  const sourceId =
    book.styleSourceDocumentId !== undefined &&
    book.documents.some((d) => d.id === book.styleSourceDocumentId)
      ? book.styleSourceDocumentId
      : book.documents[0]?.id;
  const source = sourceId !== undefined ? docsById.get(sourceId) : undefined;
  if (source === undefined) {
    return { book, documents: new Map(), changedDocumentIds: [], reports: [] };
  }

  const candidateIds =
    targetDocIds !== undefined
      ? [...targetDocIds]
      : book.documents.map((d) => d.id).filter((id) => id !== sourceId);

  const documents = new Map<string, DocumentData>();
  const changedDocumentIds: string[] = [];
  const reports: BookSyncDocumentReport[] = [];
  const seen = new Set<string>();
  for (const id of candidateIds) {
    if (id === sourceId || seen.has(id)) continue;
    seen.add(id);
    const target = docsById.get(id);
    if (target === undefined) continue;
    const { document, report } = synchronizeBookDocument(source, target, options);
    const withId: BookSyncDocumentReport = { ...report, documentId: id };
    documents.set(id, document);
    reports.push(withId);
    if (report.counts.added > 0 || report.counts.updated > 0) {
      changedDocumentIds.push(id);
    }
  }
  return { book, documents, changedDocumentIds, reports };
};
