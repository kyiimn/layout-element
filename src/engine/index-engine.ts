/**
 * 순수 색인(Index) 수집·페이지 범위 계산·생성 엔진.
 *
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/index-engine.ts
 */

import type {
  BookData,
  DocumentData,
  IndexCrossRefType,
  IndexGenerateOptions,
  IndexKoreanSortMode,
  IndexMarkerData,
  IndexTopicCrossRef,
  IndexTopicData,
  ParagraphBlockStyle,
  StoryData,
  TextInlineData,
} from "../types";
import type { DocumentEngine } from "./document-engine";
import { resolveBookNumbering } from "./book-numbering";
import {
  buildStoryByFrameId,
  collectTextFramesInReadingOrder,
  resolveStoryBlockPageIndex,
  splitInlineContentIntoBlocks,
  walkInlineContentWithBlockIndex,
} from "./document-walker";
import {
  ALPHA_INDEX_SECTIONS,
  KOREAN_INDEX_SECTIONS,
  KOREAN_INDEX_SYLLABLE_SECTIONS,
  compareIndexStrings,
  compareIndexTopics,
  resolveIndexSectionHeading,
} from "./index-collator";
import { fnv1aHex } from "./id-hash";
import { resolvePageEffectiveNumbers, resolvePageEffectiveSections } from "./page-order";

/** 다중 레벨 토픽 키 구분자. */
const LEVEL_KEY_SEPARATOR = "\0";
/** 합성 상위 토픽 ID 접두사. */
const SYNTH_TOPIC_ID_PREFIX = "__synth_";
/** 기본 색인 스토리 ID. */
const INDEX_STORY_ID = "story-index";
/** 기호/숫자 기본 색인 섹션 머리말. */
const INDEX_BASE_SECTIONS: readonly string[] = ["기호", "숫자"];

export type PageRangeSegment = {
  startPageIdx: number;
  endPageIdx: number;
  styleOverride?: string;
};

export type FormattedPageRange = {
  startNum: number;
  endNum: number;
  text: string;
  styleOverride?: string;
};

type CollectedMarkerRef = {
  marker: IndexMarkerData;
  startPageIdx: number;
  endPageIdx: number;
};

const CROSS_REF_LABELS: Record<IndexCrossRefType, string> = {
  see: "참고: ",
  seeAlso: "함께 보기: ",
  seeHerein: "이 항목 참고: ",
  seeAlsoHerein: "이 항목 함께 보기: ",
  seeAlsoAuto: "참고: ",
  custom: "",
};

const resolveCrossRefLabel = (cr: IndexTopicCrossRef, hasContent: boolean): string => {
  if (cr.type === "custom") return cr.label ?? "";
  if (cr.type === "seeAlsoAuto") return hasContent ? "함께 보기: " : "참고: ";
  return CROSS_REF_LABELS[cr.type];
};

/**
 * InDesign 색인 기본 구분자 (Adobe 공식 문서 "Index formatting options in InDesign" 표 기준).
 * Following Topic = 두 칸 공백, Between Page Numbers = 쉼표 + 인(EN) 공백(U+2002),
 * Run-in Between Entries = 세미콜론 + 공백, Page Range = 인대시(U+2013).
 */
const DEFAULT_INDEX_FOLLOWING_TOPIC = "  ";
const DEFAULT_INDEX_BETWEEN_PAGE_NUMBERS = ",\u2002";
const DEFAULT_INDEX_BETWEEN_ENTRIES = "; ";
const DEFAULT_INDEX_PAGE_RANGE = "–";
const DEFAULT_INDEX_BEFORE_CROSS_REF = ". ";
const DEFAULT_INDEX_ENTRY_END = "";

/**
 * 동일 토픽의 페이지 범위 구간들을 중복 제거 및 연속 병합한다.
 * (`[10, 11, 12, 15, 16, 16]` -> `10–12, 15–16`; `styleOverride`가 다르면 별도 유지)
 */
export const mergePageRanges = (
  segments: readonly PageRangeSegment[],
  effectiveNumbers: readonly number[],
  pageRangeSep: string = DEFAULT_INDEX_PAGE_RANGE,
): FormattedPageRange[] => {
  if (segments.length === 0) return [];

  const expanded = segments
    .map((seg) => {
      const s = effectiveNumbers[seg.startPageIdx] ?? seg.startPageIdx + 1;
      const e = effectiveNumbers[seg.endPageIdx] ?? seg.endPageIdx + 1;
      return {
        startNum: Math.min(s, e),
        endNum: Math.max(s, e),
        ...(seg.styleOverride !== undefined && { styleOverride: seg.styleOverride }),
      };
    })
    .sort((a, b) => (a.startNum !== b.startNum ? a.startNum - b.startNum : a.endNum - b.endNum));

  const merged: { startNum: number; endNum: number; styleOverride?: string }[] = [];
  for (const cur of expanded) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      cur.startNum <= prev.endNum + 1 &&
      prev.styleOverride === cur.styleOverride
    ) {
      prev.endNum = Math.max(prev.endNum, cur.endNum);
    } else {
      merged.push({ ...cur });
    }
  }

  return merged.map((m) => ({
    ...m,
    text: m.startNum === m.endNum ? String(m.startNum) : `${m.startNum}${pageRangeSep}${m.endNum}`,
  }));
};

const collectMarkerBlockHits = (
  content: string | (string | TextInlineData)[] | undefined,
): { markerId: string; blockIdx: number }[] => {
  const hits: { markerId: string; blockIdx: number }[] = [];
  walkInlineContentWithBlockIndex(content, (item, blockIdx) => {
    if (item.indexMarkerIds) {
      for (const markerId of item.indexMarkerIds) {
        hits.push({ markerId, blockIdx });
      }
    }
  });
  return hits;
};

const resolveBlockStyleNames = (
  blockCount: number,
  paragraphs: readonly ParagraphBlockStyle[] | undefined,
  frameStyleName: string | undefined,
  pageStyleName: string | undefined,
  docStyleName: string | undefined,
): (string | undefined)[] => {
  const out: (string | undefined)[] = [];
  for (let i = 0; i < blockCount; i++) {
    out.push(paragraphs?.[i]?.styleName ?? frameStyleName ?? pageStyleName ?? docStyleName);
  }
  return out;
};

const computeMarkerEndPage = (
  marker: IndexMarkerData,
  startPageIdx: number,
  blockIdx: number,
  blockStyleNames: readonly (string | undefined)[],
  lastPageIdx: number,
  effectiveSections: readonly string[],
  resolveBlockPage: (bIdx: number) => number,
): number => {
  const lastBlockIdx = Math.max(0, blockStyleNames.length - 1);
  switch (marker.pageRangeType) {
    case "currentPage":
    case "suppressPageNumber":
      return startPageIdx;
    case "toNextStyleChange": {
      const curStyle = blockStyleNames[blockIdx];
      let endBlock = lastBlockIdx;
      for (let b = blockIdx + 1; b < blockStyleNames.length; b++) {
        if (blockStyleNames[b] !== curStyle) {
          endBlock = b - 1;
          break;
        }
      }
      return Math.max(startPageIdx, resolveBlockPage(endBlock));
    }
    case "toNextUseOfStyle": {
      const targetStyle = marker.pageRangeStyleName;
      let endBlock = lastBlockIdx;
      if (targetStyle) {
        for (let b = blockIdx + 1; b < blockStyleNames.length; b++) {
          if (blockStyleNames[b] === targetStyle) {
            endBlock = b - 1;
            break;
          }
        }
      }
      return Math.max(startPageIdx, resolveBlockPage(endBlock));
    }
    case "forNextParagraphs": {
      const count = Math.max(0, marker.pageRangeCount ?? 1);
      const endBlock = Math.min(lastBlockIdx, blockIdx + count);
      return Math.max(startPageIdx, resolveBlockPage(endBlock));
    }
    case "forNextPages": {
      const count = Math.max(0, marker.pageRangeCount ?? 1);
      return Math.min(lastPageIdx, startPageIdx + count);
    }
    case "toEndOfStory":
      return Math.max(startPageIdx, resolveBlockPage(lastBlockIdx));
    case "toEndOfDocument":
      return lastPageIdx;
    case "toEndOfSection": {
      const startSection = effectiveSections[startPageIdx] ?? "";
      let endPage = startPageIdx;
      for (let p = startPageIdx; p <= lastPageIdx; p++) {
        if ((effectiveSections[p] ?? "") === startSection) endPage = p;
        else break;
      }
      return endPage;
    }
  }
};

const collectAllMarkerRefs = (
  doc: DocumentData,
  documentEngine?: DocumentEngine,
  includeHidden = false,
): CollectedMarkerRef[] => {
  const pages = doc.pages ?? [];
  if (pages.length === 0 || !doc.indexMarkers || doc.indexMarkers.length === 0) return [];
  const lastPageIdx = pages.length - 1;
  const effectiveSections = resolvePageEffectiveSections(
    pages.map((p, i) => ({
      id: p.id ?? `page-${i}`,
      ...(p.sectionName !== undefined && { sectionName: p.sectionName }),
    })),
  );

  const markerById = new Map<string, IndexMarkerData>();
  for (const m of doc.indexMarkers) markerById.set(m.id, m);

  const storyByFrameId = buildStoryByFrameId(doc, ["toc", "index"]);

  const visitedStories = new Set<string>();
  const refs: CollectedMarkerRef[] = [];

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const page = pages[pIdx];
    if (page === undefined) continue;
    const framePairs = collectTextFramesInReadingOrder(page.children, { includeHidden, includeTables: true });
    for (const { textFrame: ch } of framePairs) {
      const tfId = ch.id;
      const story = tfId ? storyByFrameId.get(tfId) : undefined;
      if (story) {
        const sKey = story.id ?? (story.textFrameIds ?? []).join("|");
        if (visitedStories.has(sKey)) continue;
        visitedStories.add(sKey);

        const blocks = splitInlineContentIntoBlocks(story.content);
        const styleNames = resolveBlockStyleNames(
          blocks.length,
          story.paragraphs,
          ch.styleName,
          page.styleName,
          doc.styleName,
        );
        const resolveBlockPage = (bIdx: number, preferLast = false): number => {
          const fromEngine = resolveStoryBlockPageIndex(documentEngine, story, bIdx, preferLast);
          if (fromEngine >= 0) return fromEngine;
          const headFallback = resolveStoryBlockPageIndex(documentEngine, story, 0, false);
          return headFallback >= 0 ? headFallback : pIdx;
        };

        for (const hit of collectMarkerBlockHits(story.content)) {
          const marker = markerById.get(hit.markerId);
          if (!marker) continue;
          const startPageIdx = resolveBlockPage(hit.blockIdx, false);
          const endPageIdx = computeMarkerEndPage(
            marker,
            startPageIdx,
            hit.blockIdx,
            styleNames,
            lastPageIdx,
            effectiveSections,
            (bIdx) => resolveBlockPage(bIdx, true),
          );
          refs.push({ marker, startPageIdx, endPageIdx });
        }
        continue;
      }

      const blocks = splitInlineContentIntoBlocks(ch.content);
      const styleNames = resolveBlockStyleNames(
        blocks.length,
        ch.paragraphs,
        ch.styleName,
        page.styleName,
        doc.styleName,
      );
      for (const hit of collectMarkerBlockHits(ch.content)) {
        const marker = markerById.get(hit.markerId);
        if (!marker) continue;
        const endPageIdx = computeMarkerEndPage(
          marker,
          pIdx,
          hit.blockIdx,
          styleNames,
          lastPageIdx,
          effectiveSections,
          () => pIdx,
        );
        refs.push({ marker, startPageIdx: pIdx, endPageIdx });
      }
    }
  }

  return refs;
};

/**
 * 마커 id → 유효 페이지 번호 텍스트("N" 또는 "N–M") 맵을 계산한다.
 * `suppressPageNumber` 마커는 빈 문자열. 숨김 프레임 마커도 포함해 해석한다(패널 표시용).
 */
export const resolveIndexMarkerPageTexts = (
  doc: DocumentData,
  documentEngine?: DocumentEngine,
): Map<string, string> => {
  const pages = doc.pages ?? [];
  const effectiveNumbers = resolvePageEffectiveNumbers(
    pages.map((p, i) => ({ id: p.id ?? `page-${i}`, ...(p.pageNumber !== undefined && { pageNumber: p.pageNumber }) })),
  );
  const refs = collectAllMarkerRefs(doc, documentEngine, true);
  const map = new Map<string, string>();
  for (const r of refs) {
    if (r.marker.pageRangeType === "suppressPageNumber") {
      map.set(r.marker.id, "");
      continue;
    }
    const s = effectiveNumbers[r.startPageIdx] ?? r.startPageIdx + 1;
    const e = effectiveNumbers[r.endPageIdx] ?? r.endPageIdx + 1;
    map.set(r.marker.id, s === e ? String(s) : `${s}${DEFAULT_INDEX_PAGE_RANGE}${e}`);
  }
  return map;
};

// ---------------------------------------------------------------------------
// Book-scope index collection / page-range merging
// ---------------------------------------------------------------------------

export type IndexSourceDocument = {
  doc: DocumentData;
  documentEngine?: DocumentEngine;
  documentId?: string;
  formattedPageNumbers?: readonly string[];
  effectivePageNumbers?: readonly number[];
  effectiveSections?: readonly string[];
  pageNumberFormatKey?: string;
};

export type IndexSourceScope = readonly IndexSourceDocument[];

export type BookIndexPageSegment = {
  globalOrderIndex: number;
  numericPageNum: number;
  formattedLabel: string;
  styleOverride?: string;
  formatKey?: string;
};

export type FormattedBookPageRange = {
  text: string;
  styleOverride?: string;
};

export type CollectedBookIndexEntry = {
  topic: IndexTopicData;
  pageLabels: FormattedBookPageRange[];
  markers: {
    markerId: string;
    documentId?: string;
    documentIndex: number;
    startPageIndex: number;
    endPageIndex: number;
  }[];
};

const inferFormatFamily = (label: string): string => {
  if (/^\d+$/.test(label)) return "decimal";
  if (/^[ivxlcdm]+$/.test(label)) return "roman-lower";
  if (/^[IVXLCDM]+$/.test(label)) return "roman-upper";
  if (/^[a-z]+$/.test(label)) return "alpha-lower";
  if (/^[A-Z]+$/.test(label)) return "alpha-upper";
  return label;
};

const sameBookFormatFamily = (a: BookIndexPageSegment, b: BookIndexPageSegment): boolean => {
  if (a.formatKey !== undefined && b.formatKey !== undefined) return a.formatKey === b.formatKey;
  if (a.formatKey !== undefined || b.formatKey !== undefined) return false;
  return inferFormatFamily(a.formattedLabel) === inferFormatFamily(b.formattedLabel);
};

/**
 * 북 전역 페이지 세그먼트를 병합해 표시 페이지 범위 문자열을 만든다.
 *
 * 인접 세그먼트가 동일 서식 계열·동일 `styleOverride`이고 수치 번호가 연속이면
 * `12–13`으로 병합한다. 서식/접두사가 다르면(예: 서문 `iv`와 본문 `1`) 병합하지
 * 않고 별도 항목으로 유지한다.
 *
 * @param segments - 북 전역 페이지 세그먼트(페이지당 1개)
 * @param pageRangeSep - 범위 구분자 (기본 `–`)
 * @returns 병합된 표시 페이지 범위 목록
 * @throws 없음
 * @example
 * ```ts
 * mergeBookPageRanges([
 *   { globalOrderIndex: 4, numericPageNum: 5, formattedLabel: '5', formatKey: 'decimal|' },
 *   { globalOrderIndex: 5, numericPageNum: 6, formattedLabel: '6', formatKey: 'decimal|' },
 * ]); // [{ text: '5–6' }]
 * ```
 */
export const mergeBookPageRanges = (
  segments: readonly BookIndexPageSegment[],
  pageRangeSep: string = DEFAULT_INDEX_PAGE_RANGE,
): FormattedBookPageRange[] => {
  if (segments.length === 0) return [];
  const sorted = [...segments].sort((a, b) =>
    a.globalOrderIndex !== b.globalOrderIndex
      ? a.globalOrderIndex - b.globalOrderIndex
      : a.numericPageNum - b.numericPageNum,
  );
  type Run = { first: BookIndexPageSegment; last: BookIndexPageSegment; globalSeen: Set<number> };
  const runs: Run[] = [];
  for (const seg of sorted) {
    const prev = runs[runs.length - 1];
    if (prev !== undefined) {
      if (prev.globalSeen.has(seg.globalOrderIndex) && prev.last.styleOverride === seg.styleOverride) continue;
      const canMerge =
        prev.last.styleOverride === seg.styleOverride &&
        sameBookFormatFamily(prev.last, seg) &&
        seg.globalOrderIndex === prev.last.globalOrderIndex + 1 &&
        seg.numericPageNum === prev.last.numericPageNum + 1;
      if (canMerge) {
        prev.last = seg;
        prev.globalSeen.add(seg.globalOrderIndex);
        continue;
      }
    }
    runs.push({ first: seg, last: seg, globalSeen: new Set([seg.globalOrderIndex]) });
  }
  return runs.map((run) => {
    const sameLabel = run.first.formattedLabel === run.last.formattedLabel;
    const text = sameLabel
      ? run.first.formattedLabel
      : `${run.first.formattedLabel}${pageRangeSep}${run.last.formattedLabel}`;
    return {
      text,
      ...(run.first.styleOverride !== undefined && { styleOverride: run.first.styleOverride }),
    };
  });
};

/**
 * 북 매니페스트와 문서 맵으로 북 색인 소스 범위를 구성한다.
 *
 * @param book - 북 매니페스트
 * @param docsById - 문서 ID → 문서 데이터 맵
 * @param enginesById - 문서 ID → 레이아웃 엔진 맵 (선택)
 * @returns 북 순서 색인 소스 범위
 * @throws 없음
 */
export const buildBookIndexScope = (
  book: BookData,
  docsById: ReadonlyMap<string, DocumentData>,
  enginesById?: ReadonlyMap<string, DocumentEngine>,
): IndexSourceScope => {
  const numbering = resolveBookNumbering(book, docsById);
  const scope: IndexSourceDocument[] = [];
  for (let i = 0; i < book.documents.length; i++) {
    const entry = book.documents[i];
    if (entry === undefined) continue;
    const doc = docsById.get(entry.id);
    if (doc === undefined) continue;
    const num = numbering.documents[i];
    const engine = enginesById?.get(entry.id);
    const format = entry.numbering?.pageNumberFormat ?? "decimal";
    const prefix = entry.numbering?.pageNumberPrefix ?? "";
    scope.push({
      doc,
      ...(engine !== undefined && { documentEngine: engine }),
      documentId: entry.id,
      ...(num !== undefined && {
        formattedPageNumbers: num.formattedPageNumbers,
        effectivePageNumbers: num.effectivePageNumbers,
        effectiveSections: num.effectiveSections,
      }),
      pageNumberFormatKey: `${format}|${prefix}`,
    });
  }
  return scope;
};

const mergeBookTopics = (
  scope: IndexSourceScope,
): { topics: IndexTopicData[]; aliasesByDoc: Map<string, string>[] } => {
  const canonicalByKey = new Map<string, IndexTopicData>();
  const usedCanonicalIds = new Set<string>();
  const aliasesByDoc: Map<string, string>[] = [];
  scope.forEach((source, docIndex) => {
    const alias = new Map<string, string>();
    for (const raw of source.doc.indexTopics ?? []) {
      const clean = raw.levels.filter((lv): lv is string => typeof lv === "string" && lv.length > 0);
      const key = clean.join(LEVEL_KEY_SEPARATOR);
      const existing = canonicalByKey.get(key);
      if (existing === undefined) {
        let canonicalId = raw.id;
        if (usedCanonicalIds.has(canonicalId)) {
          let suffix = 1;
          canonicalId = `${docIndex}:${raw.id}`;
          while (usedCanonicalIds.has(canonicalId)) {
            canonicalId = `${docIndex}:${raw.id}:${suffix}`;
            suffix++;
          }
        }
        usedCanonicalIds.add(canonicalId);
        canonicalByKey.set(key, {
          id: canonicalId,
          levels: [...raw.levels] as IndexTopicData["levels"],
        });
        alias.set(raw.id, canonicalId);
      } else {
        alias.set(raw.id, existing.id);
      }
    }
    aliasesByDoc.push(alias);
  });

  scope.forEach((source, docIndex) => {
    const alias = aliasesByDoc[docIndex] ?? new Map<string, string>();
    for (const raw of source.doc.indexTopics ?? []) {
      const clean = raw.levels.filter((lv): lv is string => typeof lv === "string" && lv.length > 0);
      const canonical = canonicalByKey.get(clean.join(LEVEL_KEY_SEPARATOR));
      if (canonical === undefined) continue;
      if (raw.sortBy !== undefined) {
        if (canonical.sortBy === undefined) {
          canonical.sortBy = [...raw.sortBy] as IndexTopicData["sortBy"];
        } else {
          const merged = [...canonical.sortBy] as [string?, string?, string?, string?];
          for (let i = 0; i < 4; i++) {
            if (merged[i] === undefined && raw.sortBy[i] !== undefined) merged[i] = raw.sortBy[i];
          }
          canonical.sortBy = merged;
        }
      }
      if (raw.crossRefs !== undefined && raw.crossRefs.length > 0) {
        const next = [...(canonical.crossRefs ?? [])];
        const seen = new Set(next.map((cr) => `${cr.type}|${cr.targetTopicId}|${cr.label ?? ""}`));
        for (const cr of raw.crossRefs) {
          const mapped: IndexTopicCrossRef = {
            ...cr,
            targetTopicId: alias.get(cr.targetTopicId) ?? cr.targetTopicId,
          };
          const key = `${mapped.type}|${mapped.targetTopicId}|${mapped.label ?? ""}`;
          if (seen.has(key)) continue;
          seen.add(key);
          next.push(mapped);
        }
        canonical.crossRefs = next;
      }
    }
  });

  return { topics: [...canonicalByKey.values()], aliasesByDoc };
};

/**
 * 북 범위 색인 토픽과 마커를 통합 수집한다.
 *
 * 각 문서의 `indexTopics`를 레벨 키로 병합하고, 각 문서의 마커를 문서 내부 경계로
 * 해석한 뒤 북 전역 번호로 매핑한다. `toEndOfDocument` 범위는 소속 문서 끝에서
 * 멈춘다. 표시 페이지 범위는 `mergeBookPageRanges`로 병합한다.
 *
 * @param scope - 북 색인 소스 범위
 * @param options - `includeHiddenEntries` 옵션
 * @returns 통합 토픽별 페이지 라벨·마커 목록
 * @throws 없음
 */
export const collectBookIndexEntries = (
  scope: IndexSourceScope,
  options: Pick<IndexGenerateOptions, "includeHiddenEntries"> & { pageRangeSep?: string } = {},
): CollectedBookIndexEntry[] => {
  const { topics, aliasesByDoc } = mergeBookTopics(scope);
  const includeHidden = options.includeHiddenEntries === true;
  const segmentsByTopic = new Map<string, BookIndexPageSegment[]>();
  const markersByTopic = new Map<string, CollectedBookIndexEntry["markers"]>();
  let globalBase = 0;

  scope.forEach((source, docIndex) => {
    const doc = source.doc;
    const pages = doc.pages ?? [];
    const effectiveNumbers =
      source.effectivePageNumbers !== undefined
        ? [...source.effectivePageNumbers]
        : resolvePageEffectiveNumbers(
            pages.map((p, i) => ({
              id: p.id ?? `page-${i}`,
              ...(p.pageNumber !== undefined && { pageNumber: p.pageNumber }),
            })),
          );
    const formattedPages = source.formattedPageNumbers;
    const alias = aliasesByDoc[docIndex] ?? new Map<string, string>();
    const refs = collectAllMarkerRefs(doc, source.documentEngine, includeHidden);

    for (const ref of refs) {
      const canonicalTopicId = alias.get(ref.marker.topicId) ?? ref.marker.topicId;
      const markerList = markersByTopic.get(canonicalTopicId) ?? [];
      markerList.push({
        markerId: ref.marker.id,
        ...(source.documentId !== undefined && { documentId: source.documentId }),
        documentIndex: docIndex,
        startPageIndex: ref.startPageIdx,
        endPageIndex: ref.endPageIdx,
      });
      markersByTopic.set(canonicalTopicId, markerList);
      if (ref.marker.pageRangeType === "suppressPageNumber") continue;
      const segments = segmentsByTopic.get(canonicalTopicId) ?? [];
      for (let p = ref.startPageIdx; p <= ref.endPageIdx; p++) {
        if (p < 0 || p >= pages.length) continue;
        const numeric = effectiveNumbers[p] ?? p + 1;
        const label = formattedPages !== undefined ? (formattedPages[p] ?? String(numeric)) : String(numeric);
        segments.push({
          globalOrderIndex: globalBase + p,
          numericPageNum: numeric,
          formattedLabel: label,
          ...(ref.marker.numberStyleOverride !== undefined && { styleOverride: ref.marker.numberStyleOverride }),
          ...(source.pageNumberFormatKey !== undefined && { formatKey: source.pageNumberFormatKey }),
        });
      }
      segmentsByTopic.set(canonicalTopicId, segments);
    }
    globalBase += pages.length;
  });

  return topics.map((topic) => ({
    topic,
    pageLabels: mergeBookPageRanges(segmentsByTopic.get(topic.id) ?? [], options.pageRangeSep),
    markers: markersByTopic.get(topic.id) ?? [],
  }));
};

type TopicGraphData = {
  subentryTopicIds: Set<string>;
  sortedTopics: IndexTopicData[];
  topicById: Map<string, IndexTopicData>;
};

const buildTopicGraph = (
  topics: readonly IndexTopicData[],
  refsByTopic: ReadonlyMap<string, readonly unknown[]>,
  sortMode: IndexKoreanSortMode,
): TopicGraphData => {
  const topicById = new Map<string, IndexTopicData>();
  for (const t of topics) topicById.set(t.id, t);

  const activeTopics = topics.filter(
    (t) => (refsByTopic.get(t.id)?.length ?? 0) > 0 || (t.crossRefs?.length ?? 0) > 0,
  );
  const subentryTopicIds = new Set<string>();
  for (const parent of activeTopics) {
    const parentLevels = parent.levels.filter((lv): lv is string => typeof lv === "string" && lv.length > 0);
    if (parentLevels.length === 0) continue;
    for (const child of activeTopics) {
      if (child.id === parent.id) continue;
      const childLevels = child.levels.filter((lv): lv is string => typeof lv === "string" && lv.length > 0);
      if (childLevels.length > parentLevels.length && parentLevels.every((lv, i) => childLevels[i] === lv)) {
        subentryTopicIds.add(parent.id);
        break;
      }
    }
  }
  const byLevelKey = new Map<string, IndexTopicData>();
  for (const t of activeTopics) {
    const clean = t.levels.filter((lv): lv is string => typeof lv === "string" && lv.length > 0);
    byLevelKey.set(clean.join(LEVEL_KEY_SEPARATOR), t);
  }
  for (const t of activeTopics) {
    const clean = t.levels.filter((lv): lv is string => typeof lv === "string" && lv.length > 0);
    for (let depth = 1; depth < clean.length; depth++) {
      const prefix = clean.slice(0, depth);
      const pKey = prefix.join(LEVEL_KEY_SEPARATOR);
      const head = prefix[0];
      if (!byLevelKey.has(pKey) && head !== undefined) {
        const tuple: [string, string?, string?, string?] = [head];
        if (prefix[1] !== undefined) tuple.push(prefix[1]);
        if (prefix[2] !== undefined) tuple.push(prefix[2]);
        if (prefix[3] !== undefined) tuple.push(prefix[3]);
        const synthSortBy: [string?, string?, string?, string?] | undefined =
          t.sortBy !== undefined
            ? (() => {
                const tup: [string?, string?, string?, string?] = [t.sortBy[0]];
                if (depth > 1 && t.sortBy[1] !== undefined) tup[1] = t.sortBy[1];
                if (depth > 2 && t.sortBy[2] !== undefined) tup[2] = t.sortBy[2];
                return tup;
              })()
            : undefined;
        byLevelKey.set(pKey, {
          id: `${SYNTH_TOPIC_ID_PREFIX}${pKey}`,
          levels: tuple,
          ...(synthSortBy !== undefined && { sortBy: synthSortBy }),
        });
      }
    }
  }
  const sortedTopics = [...byLevelKey.values()].sort((a, b) => compareIndexTopics(a, b, sortMode));
  return { subentryTopicIds, sortedTopics, topicById };
};

/**
 * 문서(또는 북 스코프) 내 색인 토픽 및 마커를 수집·정렬하여
 * `StoryData.content`와 `paragraphs`를 조립한다.
 */
export const buildIndexStoryPayload = (
  doc: DocumentData,
  options: IndexGenerateOptions,
  documentEngine?: DocumentEngine,
  bookScope?: IndexSourceScope,
): { content: (string | TextInlineData)[]; paragraphs: ParagraphBlockStyle[] } => {
  const seps = {
    followingTopic: options.separators?.followingTopic ?? DEFAULT_INDEX_FOLLOWING_TOPIC,
    betweenPageNumbers: options.separators?.betweenPageNumbers ?? DEFAULT_INDEX_BETWEEN_PAGE_NUMBERS,
    betweenEntries: options.separators?.betweenEntries ?? DEFAULT_INDEX_BETWEEN_ENTRIES,
    pageRange: options.separators?.pageRange ?? DEFAULT_INDEX_PAGE_RANGE,
    beforeCrossRef: options.separators?.beforeCrossRef ?? DEFAULT_INDEX_BEFORE_CROSS_REF,
    entryEnd: options.separators?.entryEnd ?? DEFAULT_INDEX_ENTRY_END,
  };

  const useBookScope =
    bookScope !== undefined && bookScope.length > 0 && options.includeBookDocuments === true;

  let topics: readonly IndexTopicData[];
  let refsByTopic: Map<string, readonly unknown[]>;
  let pageLabelsByTopicId: Map<string, FormattedBookPageRange[]>;

  if (useBookScope && bookScope !== undefined) {
    const collected = collectBookIndexEntries(bookScope, {
      includeHiddenEntries: options.includeHiddenEntries === true,
      pageRangeSep: seps.pageRange,
    });
    topics = collected.map((c) => c.topic);
    refsByTopic = new Map(collected.map((c) => [c.topic.id, c.markers]));
    pageLabelsByTopicId = new Map(collected.map((c) => [c.topic.id, c.pageLabels]));
  } else {
    topics = doc.indexTopics ?? [];
    const pages = doc.pages ?? [];
    const effectiveNumbers = resolvePageEffectiveNumbers(
      pages.map((p, i) => ({
        id: p.id ?? `page-${i}`,
        ...(p.pageNumber !== undefined && { pageNumber: p.pageNumber }),
      })),
    );
    const refs = collectAllMarkerRefs(doc, documentEngine, options.includeHiddenEntries === true);
    const byTopic = new Map<string, CollectedMarkerRef[]>();
    for (const r of refs) {
      const list = byTopic.get(r.marker.topicId) ?? [];
      list.push(r);
      byTopic.set(r.marker.topicId, list);
    }
    refsByTopic = byTopic;
    pageLabelsByTopicId = new Map<string, FormattedBookPageRange[]>();
    for (const t of topics) {
      const topicRefs = (byTopic.get(t.id) ?? []).filter(
        (r) => r.marker.pageRangeType !== "suppressPageNumber",
      );
      const segments: PageRangeSegment[] = topicRefs.map((r) => ({
        startPageIdx: r.startPageIdx,
        endPageIdx: r.endPageIdx,
        ...(r.marker.numberStyleOverride !== undefined && { styleOverride: r.marker.numberStyleOverride }),
      }));
      pageLabelsByTopicId.set(
        t.id,
        mergePageRanges(segments, effectiveNumbers, seps.pageRange).map((fp) => ({
          text: fp.text,
          ...(fp.styleOverride !== undefined && { styleOverride: fp.styleOverride }),
        })),
      );
    }
  }

  const sortMode = doc.indexSortMode ?? "consonant";
  const { subentryTopicIds, sortedTopics, topicById } = buildTopicGraph(topics, refsByTopic, sortMode);
  const content: (string | TextInlineData)[] = [];
  const paragraphs: ParagraphBlockStyle[] = [];

  if (options.title.length > 0) {
    content.push(options.title);
    paragraphs.push({
      ...(options.titleStyleName !== undefined && { styleName: options.titleStyleName }),
    });
  }

  const pushParagraph = (runs: (string | TextInlineData)[], styleName?: string): void => {
    if (content.length > 0) content.push("\n");
    content.push(...runs);
    paragraphs.push({ ...(styleName !== undefined && { styleName }) });
  };

  const buildTopicRuns = (topic: IndexTopicData, label: string): (string | TextInlineData)[] => {
    const runs: (string | TextInlineData)[] = [label];
    const formattedPages = pageLabelsByTopicId.get(topic.id) ?? [];

    if (formattedPages.length > 0) {
      runs.push(seps.followingTopic);
      formattedPages.forEach((fp, i) => {
        if (i > 0) runs.push(seps.betweenPageNumbers);
        const charStyle = fp.styleOverride ?? options.pageNumberStyleName;
        runs.push(
          charStyle !== undefined
            ? { content: fp.text, characterStyleName: charStyle }
            : fp.text,
        );
      });
    }

    if (topic.crossRefs && topic.crossRefs.length > 0) {
      runs.push(seps.beforeCrossRef);
      const hasContent = formattedPages.length > 0 || subentryTopicIds.has(topic.id);
      topic.crossRefs.forEach((cr, i) => {
        if (i > 0) runs.push(seps.betweenEntries);
        const prefix = resolveCrossRefLabel(cr, hasContent);
        const targetTopic = topicById.get(cr.targetTopicId);
        const targetLabel = targetTopic?.levels.filter(Boolean).join(": ");
        runs.push(
          options.crossRefStyleName !== undefined
            ? { content: prefix, characterStyleName: options.crossRefStyleName }
            : prefix,
        );
        if (targetLabel !== undefined) {
          runs.push(
            options.crossRefTopicStyleName !== undefined
              ? { content: targetLabel, characterStyleName: options.crossRefTopicStyleName }
              : targetLabel,
          );
        }
      });
    }

    if (seps.entryEnd.length > 0) {
      runs.push(seps.entryEnd);
    }
    return runs;
  };

  const topicsBySection = new Map<string, IndexTopicData[]>();
  for (const t of sortedTopics) {
    const rawSort = t.sortBy?.[0]?.trim() ?? "";
    const secKey = resolveIndexSectionHeading(rawSort.length > 0 ? rawSort : t.levels[0], sortMode);
    const arr = topicsBySection.get(secKey);
    if (arr) arr.push(t);
    else topicsBySection.set(secKey, [t]);
  }

  const baseSectionList =
    sortMode === "consonantPlusVowel" ? KOREAN_INDEX_SYLLABLE_SECTIONS : KOREAN_INDEX_SECTIONS;
  const koSectionKeys = new Set<string>(baseSectionList);
  for (const s of topicsBySection.keys()) {
    if (s === "기호" || s === "숫자" || (ALPHA_INDEX_SECTIONS as readonly string[]).includes(s)) continue;
    koSectionKeys.add(s);
  }
  const koOrdered = [...koSectionKeys].sort((a, b) => compareIndexStrings(a, b, sortMode));
  const orderedSections: string[] =
    options.includeSectionHeadings && options.includeEmptySections === true
      ? [...INDEX_BASE_SECTIONS, ...koOrdered, ...ALPHA_INDEX_SECTIONS]
      : [...topicsBySection.keys()];

  for (const section of orderedSections) {
    if (options.includeSectionHeadings) {
      pushParagraph([section], options.sectionHeadingStyleName);
    }
    const secTopics = topicsBySection.get(section) ?? [];
    let i = 0;
    while (i < secTopics.length) {
      const topic = secTopics[i];
      if (topic === undefined) break;
      const lv1 = topic.levels[0];
      if (options.format === "run-in") {
        const l1Key = lv1;
        const runs: (string | TextInlineData)[] = [];
        let first = true;
        while (i < secTopics.length) {
          const cur = secTopics[i];
          if (cur === undefined || cur.levels[0] !== l1Key) break;
          const depth = cur.levels[3] ? 3 : cur.levels[2] ? 2 : cur.levels[1] ? 1 : 0;
          const label = cur.levels[depth] ?? cur.levels[0];
          if (!first) runs.push(seps.betweenEntries);
          first = false;
          runs.push(...buildTopicRuns(cur, label));
          i++;
        }
        pushParagraph(runs, options.levelStyleNames?.[0]);
      } else {
        const depth = topic.levels[3] ? 3 : topic.levels[2] ? 2 : topic.levels[1] ? 1 : 0;
        const label = topic.levels[depth] ?? lv1;
        pushParagraph(buildTopicRuns(topic, label), options.levelStyleNames?.[depth]);
        i++;
      }
    }
  }

  return { content, paragraphs };
};

/**
 * 북 범위 색인 스토리를 생성하거나 기존 색인 스토리를 제자리 갱신한다.
 *
 * 반환 `documents`는 변경되지 않은 문서를 포함한 전체 working 맵이다.
 */
export const generateOrUpdateBookIndex = (
  book: BookData,
  docsById: ReadonlyMap<string, DocumentData>,
  options: IndexGenerateOptions,
  targetDocumentId: string,
  targetFrameId?: string,
  enginesById?: ReadonlyMap<string, DocumentEngine>,
): { documents: Map<string, DocumentData>; story: StoryData } | null => {
  const working = new Map<string, DocumentData>(docsById);
  const targetDoc = working.get(targetDocumentId);
  if (targetDoc === undefined) return null;
  const scope = options.includeBookDocuments === true ? buildBookIndexScope(book, working, enginesById) : undefined;
  const res = generateOrUpdateIndex(
    targetDoc,
    options,
    targetFrameId,
    enginesById?.get(targetDocumentId),
    scope,
  );
  working.set(targetDocumentId, res.doc);
  return { documents: working, story: res.story };
};

const resolveNewIndexStoryId = (doc: DocumentData, options: IndexGenerateOptions): string => {
  if (options.replaceExisting !== false) return INDEX_STORY_ID;
  const existingIds = new Set(
    (doc.stories ?? []).map((s) => s.id).filter((id): id is string => typeof id === "string"),
  );
  let storyId = `story-index-${fnv1aHex(options.title)}`;
  let serial = 1;
  while (existingIds.has(storyId)) {
    storyId = `story-index-${fnv1aHex(`${options.title}:${serial}`)}`;
    serial++;
  }
  return storyId;
};

/** Place Gun 배치가 필요한지(신규 색인 스토리가 생성되는지) 판정한다. */
export const needsIndexPlacement = (
  doc: DocumentData,
  options: Pick<IndexGenerateOptions, "replaceExisting">,
): boolean => {
  if (options.replaceExisting === false) return true;
  return !(doc.stories ?? []).some((s) => s.role === "index");
};

/**
 * 색인 스토리(`role: 'index'`)를 생성하거나 기존 색인 스토리를 제자리 갱신한다.
 * `replaceExisting === false`면 기존 색인 스토리와 무관하게 신규 스토리를 생성한다.
 */
export const generateOrUpdateIndex = (
  doc: DocumentData,
  options: IndexGenerateOptions,
  targetFrameId?: string,
  documentEngine?: DocumentEngine,
  bookScope?: IndexSourceScope,
): { doc: DocumentData; story: StoryData } => {
  const payload = buildIndexStoryPayload(doc, options, documentEngine, bookScope);
  const replaceExisting = options.replaceExisting !== false;
  const existingIdx = replaceExisting ? (doc.stories ?? []).findIndex((s) => s.role === "index") : -1;

  const existing = existingIdx >= 0 ? doc.stories?.[existingIdx] : undefined;
  if (existing !== undefined && doc.stories) {
    const updated: StoryData = {
      ...existing,
      role: "index",
      content: payload.content,
      paragraphs: payload.paragraphs,
    };
    const nextStories = [...doc.stories];
    nextStories[existingIdx] = updated;
    return {
      doc: { ...doc, indexOptions: options, stories: nextStories },
      story: updated,
    };
  }

  const story: StoryData = {
    id: resolveNewIndexStoryId(doc, options),
    role: "index",
    textFrameIds: targetFrameId ? [targetFrameId] : [],
    content: payload.content,
    paragraphs: payload.paragraphs,
  };
  return {
    doc: {
      ...doc,
      indexOptions: options,
      stories: [...(doc.stories ?? []), story],
    },
    story,
  };
};
