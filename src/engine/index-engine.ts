/**
 * 순수 색인(Index) 수집·페이지 범위 계산·생성 엔진.
 *
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/index-engine.ts
 */

import type {
  DocumentData,
  IndexCrossRefType,
  IndexGenerateOptions,
  IndexMarkerData,
  IndexTopicData,
  ParagraphBlockStyle,
  StoryData,
  TextInlineData,
} from "../types";
import type { DocumentEngine } from "./document-engine";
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
  compareIndexTopics,
  resolveIndexSectionHeading,
} from "./index-collator";
import { resolvePageEffectiveNumbers } from "./page-order";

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
  }
};

const collectAllMarkerRefs = (
  doc: DocumentData,
  documentEngine?: DocumentEngine,
): CollectedMarkerRef[] => {
  const pages = doc.pages ?? [];
  if (pages.length === 0 || !doc.indexMarkers || doc.indexMarkers.length === 0) return [];
  const lastPageIdx = pages.length - 1;

  const markerById = new Map<string, IndexMarkerData>();
  for (const m of doc.indexMarkers) markerById.set(m.id, m);

  const storyByFrameId = buildStoryByFrameId(doc, ["toc", "index"]);

  const visitedStories = new Set<string>();
  const refs: CollectedMarkerRef[] = [];

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const page = pages[pIdx];
    if (page === undefined) continue;
    const framePairs = collectTextFramesInReadingOrder(page.children, { includeHidden: false, includeTables: true });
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
          () => pIdx,
        );
        refs.push({ marker, startPageIdx: pIdx, endPageIdx });
      }
    }
  }

  return refs;
};

/**
 * 문서 내 색인 토픽 및 마커를 수집·정렬하여 `StoryData.content`와 `paragraphs`를 조립한다.
 */
export const buildIndexStoryPayload = (
  doc: DocumentData,
  options: IndexGenerateOptions,
  documentEngine?: DocumentEngine,
): { content: (string | TextInlineData)[]; paragraphs: ParagraphBlockStyle[] } => {
  const topics = doc.indexTopics ?? [];
  const pages = doc.pages ?? [];
  const effectiveNumbers = resolvePageEffectiveNumbers(
    pages.map((p, i) => ({ id: p.id ?? `page-${i}`, ...(p.pageNumber !== undefined && { pageNumber: p.pageNumber }) })),
  );

  const refs = collectAllMarkerRefs(doc, documentEngine);
  const refsByTopic = new Map<string, CollectedMarkerRef[]>();
  for (const r of refs) {
    const list = refsByTopic.get(r.marker.topicId) ?? [];
    list.push(r);
    refsByTopic.set(r.marker.topicId, list);
  }

  const topicById = new Map<string, IndexTopicData>();
  for (const t of topics) topicById.set(t.id, t);

  const seps = {
    followingTopic: options.separators?.followingTopic ?? DEFAULT_INDEX_FOLLOWING_TOPIC,
    betweenPageNumbers: options.separators?.betweenPageNumbers ?? DEFAULT_INDEX_BETWEEN_PAGE_NUMBERS,
    betweenEntries: options.separators?.betweenEntries ?? DEFAULT_INDEX_BETWEEN_ENTRIES,
    pageRange: options.separators?.pageRange ?? DEFAULT_INDEX_PAGE_RANGE,
    beforeCrossRef: options.separators?.beforeCrossRef ?? DEFAULT_INDEX_BEFORE_CROSS_REF,
    entryEnd: options.separators?.entryEnd ?? DEFAULT_INDEX_ENTRY_END,
  };

  const activeTopics = topics.filter(
    (t) => (refsByTopic.get(t.id)?.length ?? 0) > 0 || (t.crossRefs?.length ?? 0) > 0,
  );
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

  const sortedTopics = [...byLevelKey.values()].sort(compareIndexTopics);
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
    const topicRefs = (refsByTopic.get(topic.id) ?? []).filter(
      (r) => r.marker.pageRangeType !== "suppressPageNumber",
    );
    const segments: PageRangeSegment[] = topicRefs.map((r) => ({
      startPageIdx: r.startPageIdx,
      endPageIdx: r.endPageIdx,
      ...(r.marker.numberStyleOverride !== undefined && { styleOverride: r.marker.numberStyleOverride }),
    }));
    const formattedPages = mergePageRanges(segments, effectiveNumbers, seps.pageRange);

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
      topic.crossRefs.forEach((cr, i) => {
        if (i > 0) runs.push(seps.betweenEntries);
        const prefix = CROSS_REF_LABELS[cr.type];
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
    const secKey = resolveIndexSectionHeading(rawSort.length > 0 ? rawSort : t.levels[0]);
    const arr = topicsBySection.get(secKey);
    if (arr) arr.push(t);
    else topicsBySection.set(secKey, [t]);
  }

  const orderedSections: string[] =
    options.includeSectionHeadings && options.includeEmptySections === true
      ? [...INDEX_BASE_SECTIONS, ...KOREAN_INDEX_SECTIONS, ...ALPHA_INDEX_SECTIONS]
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
 * 색인 스토리(`role: 'index'`)를 생성하거나 기존 색인 스토리를 제자리 갱신한다.
 */
export const generateOrUpdateIndex = (
  doc: DocumentData,
  options: IndexGenerateOptions,
  targetFrameId?: string,
  documentEngine?: DocumentEngine,
): { doc: DocumentData; story: StoryData } => {
  const payload = buildIndexStoryPayload(doc, options, documentEngine);
  const existingIdx = (doc.stories ?? []).findIndex((s) => s.role === "index");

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
    id: INDEX_STORY_ID,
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
