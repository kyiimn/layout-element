/**
 * 긴 문서(각주/미주/색인/텍스트앵커/상호참조) 고아 엔트리 원자적 정리 모듈.
 *
 * 본문(페이지 프레임·스토리·표)에서 인라인 토큰이 삭제될 때 `DocumentData`의
 * 대응 레지스트리에서 더 이상 참조되지 않는 엔트리를 제거한다.
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/document-cleanup.ts
 */

import type { DocumentData, FrameData, TableData, TextInlineData } from "../types";

export type LongDocCleanupDocument = DocumentData;

type IdEntry = { id: string };


export type ReferencedInlineIds = {
  footnoteIds: Set<string>;
  endnoteIds: Set<string>;
  indexMarkerIds: Set<string>;
  textAnchorIds: Set<string>;
  crossReferenceIds: Set<string>;
};

const scanInlineContent = (
  content: string | (string | TextInlineData)[] | undefined,
  refs: ReferencedInlineIds,
): void => {
  if (!Array.isArray(content)) return;
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    if (item.footnoteId !== undefined) refs.footnoteIds.add(item.footnoteId);
    if (item.endnoteId !== undefined) refs.endnoteIds.add(item.endnoteId);
    if (item.crossReferenceId !== undefined) refs.crossReferenceIds.add(item.crossReferenceId);
    if (item.textAnchorId !== undefined) refs.textAnchorIds.add(item.textAnchorId);
    if (Array.isArray(item.indexMarkerIds)) {
      for (const id of item.indexMarkerIds) {
        if (typeof id === "string") refs.indexMarkerIds.add(id);
      }
    }
  }
};

const scanTable = (table: TableData | undefined, refs: ReferencedInlineIds): void => {
  if (!table || typeof table !== "object" || !Array.isArray(table.children)) return;
  for (const row of table.children) {
    if (!row || typeof row !== "object" || !Array.isArray(row.children)) continue;
    for (const cell of row.children) {
      if (!cell || typeof cell !== "object" || !Array.isArray(cell.children)) continue;
      scanFrames(cell.children, refs);
    }
  }
};

const scanFrames = (frames: readonly FrameData[] | undefined, refs: ReferencedInlineIds): void => {
  if (!Array.isArray(frames)) return;
  for (const frame of frames) {
    if (!frame || typeof frame !== "object") continue;
    const ch = frame.children;
    if (!ch || typeof ch !== "object") continue;
    if (Array.isArray(ch)) {
      scanFrames(ch, refs);
    } else if (ch.type === "text-frame") {
      scanInlineContent(ch.content, refs);
    } else if (ch.type === "table") {
      scanTable(ch, refs);
    }
  }
};

const createEmptyReferencedInlineIds = (): ReferencedInlineIds => ({
  footnoteIds: new Set<string>(),
  endnoteIds: new Set<string>(),
  indexMarkerIds: new Set<string>(),
  textAnchorIds: new Set<string>(),
  crossReferenceIds: new Set<string>(),
});

/**
 * 프레임 서브트리(중첩 프레임·표 셀 포함)에서 참조 중인 인라인 토큰 ID 집합을 수집한다.
 */
export const collectReferencedInlineIdsFromFrames = (
  frames: readonly FrameData[] | undefined,
): ReferencedInlineIds => {
  const refs = createEmptyReferencedInlineIds();
  scanFrames(frames, refs);
  return refs;
};

/**
 * 문서 전체(페이지 프레임·스토리·표·각주/미주 본문)에서 실제로 참조 중인
 * 인라인 토큰 ID 집합을 수집한다.
 */
export const collectReferencedInlineIds = (doc: LongDocCleanupDocument): ReferencedInlineIds => {
  const refs = createEmptyReferencedInlineIds();

  if (Array.isArray(doc.pages)) {
    for (const page of doc.pages) {
      if (!page || typeof page !== "object") continue;
      scanFrames(page.children, refs);
      if (Array.isArray(page.stories)) {
        for (const story of page.stories) {
          if (!story || typeof story !== "object") continue;
          scanInlineContent(story.content, refs);
        }
      }
    }
  } else if (Array.isArray(doc.children)) {
    scanFrames(doc.children, refs);
  }

  if (Array.isArray(doc.stories)) {
    for (const story of doc.stories) {
      if (!story || typeof story !== "object") continue;
      scanInlineContent(story.content, refs);
    }
  }

  if (Array.isArray(doc.tableStories)) {
    for (const ts of doc.tableStories) {
      if (!ts || typeof ts !== "object") continue;
      scanTable(ts.table, refs);
    }
  }

  if (Array.isArray(doc.footnotes)) {
    for (const fn of doc.footnotes) {
      if (!fn || typeof fn !== "object") continue;
      scanInlineContent(fn.content, refs);
    }
  }

  if (Array.isArray(doc.endnotes)) {
    for (const en of doc.endnotes) {
      if (!en || typeof en !== "object") continue;
      scanInlineContent(en.content, refs);
    }
  }

  return refs;
};

const filterByIdSet = <T extends IdEntry>(
  arr: readonly T[] | undefined,
  ids: ReadonlySet<string>,
): { changed: boolean; next: T[] | undefined } => {
  if (!Array.isArray(arr) || arr.length === 0) {
    return { changed: arr !== undefined, next: undefined };
  }
  const filtered = arr.filter(
    (item) => item !== null && typeof item === "object" && typeof item.id === "string" && ids.has(item.id),
  );
  if (filtered.length === arr.length) {
    return { changed: false, next: arr as T[] };
  }
  return {
    changed: true,
    next: filtered.length > 0 ? filtered : undefined,
  };
};

/**
 * 본문에서 더 이상 참조되지 않는 고아 각주·미주·색인마커·텍스트앵커·상호참조를
 * 정리한 새 `DocumentData`를 반환한다.
 *
 * - `textAnchors`: 본문에서 참조가 사라진 앵커만 제거하고, 이를 가리키던
 *   `crossReferences`는 유지하여 InDesign 표준대로 `unresolved` 상태가 되게 한다.
 * - `crossReferences`: 본문에서 `crossReferenceId` 토큰이 제거된 항목만 삭제한다.
 * - 모든 배열이 비면 키를 생략(`omit-when-empty`)한다.
 * - 변경 사항이 없으면 입력 객체를 그대로 반환한다 (byte-identical).
 */
export const pruneOrphanedLongDocEntries = <T extends LongDocCleanupDocument>(doc: T): T => {
  if (!doc || typeof doc !== "object") return doc;
  const hasAny =
    doc.footnotes !== undefined ||
    doc.endnotes !== undefined ||
    doc.indexMarkers !== undefined ||
    doc.textAnchors !== undefined ||
    doc.crossReferences !== undefined;
  if (!hasAny) return doc;

  const refs = collectReferencedInlineIds(doc);

  const fnRes = filterByIdSet(doc.footnotes, refs.footnoteIds);
  const enRes = filterByIdSet(doc.endnotes, refs.endnoteIds);
  const imRes = filterByIdSet(doc.indexMarkers, refs.indexMarkerIds);
  const taRes = filterByIdSet(doc.textAnchors, refs.textAnchorIds);
  const xrRes = filterByIdSet(doc.crossReferences, refs.crossReferenceIds);

  if (!fnRes.changed && !enRes.changed && !imRes.changed && !taRes.changed && !xrRes.changed) {
    return doc;
  }

  const next = { ...doc } as LongDocCleanupDocument & Record<string, unknown>;
  if (fnRes.next !== undefined) next.footnotes = fnRes.next;
  else delete next.footnotes;

  if (enRes.next !== undefined) next.endnotes = enRes.next;
  else delete next.endnotes;

  if (imRes.next !== undefined) next.indexMarkers = imRes.next;
  else delete next.indexMarkers;

  if (taRes.next !== undefined) next.textAnchors = taRes.next;
  else delete next.textAnchors;

  if (xrRes.next !== undefined) next.crossReferences = xrRes.next;
  else delete next.crossReferences;

  return next as T;
};
