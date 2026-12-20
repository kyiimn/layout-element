/**
 * 순수 각주·미주 번호 매김 엔진.
 *
 * `number-formatting.ts`의 서식 변환, `StoryEngine.threadKeyOf`의 스토리 키,
 * `pageSpreadRowOf`의 스프레드 행 공식을 단일 소스로 재사용해 문서 전체의
 * 각주/미주 참조 문자열 및 본문 번호 문자열을 결정론적으로 산출한다.
 * InDesign 표준: 각주 번호는 스토리마다 새로 시작하며, page/spread/section
 * 재시작 모드는 스토리 내부에 추가로 적용된다.
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/note-numbering.ts
 */

import {
  DEFAULT_ENDNOTE_OPTIONS,
  DEFAULT_FOOTNOTE_OPTIONS,
  type DocumentData,
  type EndnoteOptions,
  type FootnoteOptions,
  type NoteNumberingStyle,
  type NotePrefixSuffixScope,
  type StoryData,
  type TextInlineData,
} from "../types";
import { pageSpreadRowOf } from "./cross-page-geometry";
import type { DocumentEngine, NoteScanFrameEntry } from "./document-engine";
import { buildStoryByFrameId, collectTextFramesInReadingOrder, hasNoteTokens, resolveStoryCharOffsetLocation } from "./document-walker";
import {
  toBijectiveAlpha,
  toKoreanHangul,
  toRoman,
  toSymbolSequence,
} from "./number-formatting";
import { resolvePageEffectiveNumbers, resolvePageEffectiveSections } from "./page-order";
import { StoryEngine } from "./thread-engine";

export type ResolvedNoteNumber = {
  index: number;
  formattedNumber: string;
  referenceText: string;
  noteText: string;
  storyId?: string;
  pageIndex: number;
};

export type DocumentNoteNumbers = {
  footnotes: Map<string, ResolvedNoteNumber>;
  endnotes: Map<string, ResolvedNoteNumber>;
  orderedFootnoteIds: string[];
  orderedEndnoteIds: string[];
  /** 다음 문서로 이어줄 각주/미주 다음 번호(문서 읽기 순서 마지막 번호 + 1). */
  finalNoteSeeds: { footnote: number; endnote: number };
};

export const formatNoteNumber = (n: number, style: NoteNumberingStyle): string => {
  const v = Math.max(1, Math.floor(n));
  switch (style) {
    case "arabic":
      return String(v);
    case "upperRoman":
      return toRoman(v, true);
    case "lowerRoman":
      return toRoman(v, false);
    case "upperAlpha":
      return toBijectiveAlpha(v, true);
    case "lowerAlpha":
      return toBijectiveAlpha(v, false);
    case "koreanHangul":
      return toKoreanHangul(v);
    case "symbols":
      return toSymbolSequence(v);
  }
};

const applyPrefixSuffix = (
  numStr: string,
  prefix: string | undefined,
  suffix: string | undefined,
  scope: NotePrefixSuffixScope | undefined,
  target: "reference" | "text",
): string => {
  const p = prefix ?? "";
  const s = suffix ?? "";
  const active = scope === "both" || scope === target;
  return active ? `${p}${numStr}${s}` : numStr;
};

const DERIVED_STORY_ROLES: readonly NonNullable<StoryData["role"]>[] = ["toc", "index", "endnote"];
const FRAME_STORY_KEY_PREFIX = "frame:";
const GLOBAL_GROUP_KEY = "global";

const READING_KEY_COORD_EPSILON = 1e-6;

const compareReadingKeys = (a: readonly number[], b: readonly number[]): number => {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (Math.abs(av - bv) > READING_KEY_COORD_EPSILON) return av - bv;
  }
  return a.length - b.length;
};

type NoteTokenOccurrence = {
  id: string;
  kind: "footnote" | "endnote";
  pageIndex: number;
  readingKey: readonly number[];
  tokenOrder: number;
  storyKey: string;
  storyId?: string;
};

type NoteScanVisit =
  | { pageIdx: number; readingKey: readonly number[]; story: StoryData }
  | { pageIdx: number; readingKey: readonly number[]; standalone: NoteScanFrameEntry };

const scanTokensInContent = (
  content: string | (string | TextInlineData)[] | undefined,
  defaultPageIndex: number,
  defaultReadingKey: readonly number[],
  frameId: string | undefined,
  story: StoryData | undefined,
  storyKey: string,
  documentEngine: DocumentEngine | undefined,
  frameReadingKeyMap: ReadonlyMap<string, readonly number[]> | undefined,
  out: NoteTokenOccurrence[],
): void => {
  if (!Array.isArray(content)) return;
  let plainOffset = 0;
  for (const item of content) {
    if (typeof item === "string") {
      plainOffset += item.length;
      continue;
    }
    let resolvedPageIndex = defaultPageIndex;
    let resolvedFrameId = frameId;
    if (story && documentEngine) {
      const loc = resolveStoryCharOffsetLocation(documentEngine, story, plainOffset);
      if (loc.pageIndex >= 0) {
        resolvedPageIndex = loc.pageIndex;
        resolvedFrameId = loc.frameId;
      }
    }
    const resolvedReadingKey =
      (resolvedFrameId !== undefined ? frameReadingKeyMap?.get(resolvedFrameId) : undefined) ??
      defaultReadingKey;
    if (item.footnoteId !== undefined) {
      out.push({
        id: item.footnoteId,
        kind: "footnote",
        pageIndex: resolvedPageIndex,
        readingKey: resolvedReadingKey,
        tokenOrder: out.length,
        storyKey,
        ...(story?.id !== undefined && { storyId: story.id }),
      });
    }
    if (item.endnoteId !== undefined) {
      out.push({
        id: item.endnoteId,
        kind: "endnote",
        pageIndex: resolvedPageIndex,
        readingKey: resolvedReadingKey,
        tokenOrder: out.length,
        storyKey,
        ...(story?.id !== undefined && { storyId: story.id }),
      });
    }
    plainOffset += item.content.length;
  }
};

/**
 * 문서 내 모든 각주 및 미주 참조 토큰을 실제 배치 페이지 순서(문서 읽기 순서)로
 * 순회해 번호 매김 맵을 계산한다.
 *
 * occurrence 수집은 2-패스다. pass-1은 `doc.pages` 데이터 걷기(기존 경로 —
 * 프레임 children까지 보존된 전체 스냅숏에서 전량 방문), pass-2는 `documentEngine`
 * 엔진 트리 보강(요소 경로 스냅숏처럼 중첩 frame children이 배제된 입력에서
 * pass-1이 발견하지 못한 스토리·standalone 프레임을 공급한다). 두 패스는
 * `visitedStories`·`visitedFrameIds`로 중복 방문이 차단되며, 완전 스냅숏 입력에서는
 * pass-2가 구조적으로 공허(0건)라 출력이 기존과 동일하다.
 */
export const computeDocumentNoteNumbers = (
  doc: DocumentData,
  documentEngine?: DocumentEngine,
  bookSeed?: { footnote?: number; endnote?: number },
): DocumentNoteNumbers => {
  const fnOpts: FootnoteOptions = doc.footnoteOptions ?? DEFAULT_FOOTNOTE_OPTIONS;
  const enOpts: EndnoteOptions = doc.endnoteOptions ?? DEFAULT_ENDNOTE_OPTIONS;
  const pages = doc.pages ?? [];

  const sections = resolvePageEffectiveSections(
    pages.map((p, i) => ({ id: p.id ?? `page-${i}`, ...(p.sectionName !== undefined && { sectionName: p.sectionName }) })),
  );
  const effectiveNumbers = resolvePageEffectiveNumbers(
    pages.map((p, i) => ({ id: p.id ?? `page-${i}`, ...(p.pageNumber !== undefined && { pageNumber: p.pageNumber }) })),
  );
  const spreadRowByPageIndex = new Map<number, number>();
  const spreadPages = doc.spreadPages;
  if (fnOpts.restartEvery === "spread" && spreadPages !== undefined && spreadPages > 1) {
    for (let i = 0; i < pages.length; i++) {
      spreadRowByPageIndex.set(
        i,
        pageSpreadRowOf(effectiveNumbers[i] ?? i + 1, spreadPages).row,
      );
    }
  }

  const storyByFrameId = buildStoryByFrameId(doc, DERIVED_STORY_ROLES);
  const frameReadingKeyMap = documentEngine?.collectFrameReadingKeyMap();

  const visitedStories = new Set<string>();
  const visitedFrameIds = new Set<string>();
  const occurrences: NoteTokenOccurrence[] = [];

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const page = pages[pIdx];
    if (page === undefined) continue;
    const tfPairs = collectTextFramesInReadingOrder(page.children, { includeHidden: true, includeTables: true });
    let standaloneOrdinal = 0;
    for (let tfIdx = 0; tfIdx < tfPairs.length; tfIdx++) {
      const pair = tfPairs[tfIdx];
      if (pair === undefined) continue;
      const { frame, textFrame } = pair;
      const frameId = textFrame.id !== undefined && textFrame.id !== "" ? textFrame.id : undefined;
      if (frameId !== undefined) visitedFrameIds.add(frameId);
      const story = frameId !== undefined ? storyByFrameId.get(frameId) : undefined;
      // frameReadingKeyMap이 있으면 좌표 스케일([top, left, ...])로 폴백 키를 맞춰 id 없는 프레임과의 혼용 역전을 방지한다.
      const fallbackReadingKey =
        frameReadingKeyMap !== undefined
          ? [frame.top ?? 0, frame.left ?? 0, tfIdx, 0]
          : [tfIdx];
      if (story) {
        const sKey = StoryEngine.threadKeyOf(story);
        if (visitedStories.has(sKey)) continue;
        visitedStories.add(sKey);
        scanTokensInContent(story.content, pIdx, fallbackReadingKey, frameId, story, sKey, documentEngine, frameReadingKeyMap, occurrences);
      } else {
        standaloneOrdinal++;
        const frameStoryKey = `${FRAME_STORY_KEY_PREFIX}${frameId ?? `${pIdx}-${standaloneOrdinal}`}`;
        scanTokensInContent(textFrame.content, pIdx, fallbackReadingKey, frameId, undefined, frameStoryKey, undefined, frameReadingKeyMap, occurrences);
      }
    }
  }

  if (documentEngine !== undefined) {
    const unvisitedTokenStories: StoryData[] = [];
    const storyFrameIds = new Set<string>();
    for (const s of doc.stories ?? []) {
      if (s.role !== undefined && DERIVED_STORY_ROLES.includes(s.role)) continue;
      if (visitedStories.has(StoryEngine.threadKeyOf(s))) continue;
      if (!hasNoteTokens(s.content)) continue;
      unvisitedTokenStories.push(s);
      for (const fid of s.textFrameIds ?? []) storyFrameIds.add(fid);
    }

    const supplement = documentEngine.collectNoteScanSupplement(storyFrameIds, visitedFrameIds);
    const metaByFrameId = new Map<string, { pageIdx: number; readingKey: readonly number[] }>();
    for (const entry of supplement) metaByFrameId.set(entry.frameId, entry);

    type StoryVisit = { story: StoryData; pageIdx: number; readingKey: readonly number[] };
    const storyVisits: StoryVisit[] = [];
    for (const s of unvisitedTokenStories) {
      let best: { pageIdx: number; readingKey: readonly number[] } | undefined;
      for (const fid of s.textFrameIds ?? []) {
        const meta = metaByFrameId.get(fid);
        if (meta === undefined) continue;
        if (best === undefined || meta.pageIdx < best.pageIdx) {
          best = meta;
        } else if (meta.pageIdx === best.pageIdx && compareReadingKeys(meta.readingKey, best.readingKey) < 0) {
          best = meta;
        }
      }
      if (best === undefined) continue;
      storyVisits.push({ story: s, pageIdx: best.pageIdx, readingKey: best.readingKey });
    }
    const standaloneVisits = supplement.filter((entry) => !storyByFrameId.has(entry.frameId));
    const mergedVisits: NoteScanVisit[] = [
      ...storyVisits.map(({ story, pageIdx, readingKey }) => ({ pageIdx, readingKey, story })),
      ...standaloneVisits.map((standalone) => ({ pageIdx: standalone.pageIdx, readingKey: standalone.readingKey, standalone })),
    ];
    mergedVisits.sort((a, b) =>
      a.pageIdx !== b.pageIdx ? a.pageIdx - b.pageIdx : compareReadingKeys(a.readingKey, b.readingKey),
    );
    for (const visit of mergedVisits) {
      if ("story" in visit) {
        const sKey = StoryEngine.threadKeyOf(visit.story);
        if (visitedStories.has(sKey)) continue;
        visitedStories.add(sKey);
        scanTokensInContent(visit.story.content, visit.pageIdx, visit.readingKey, undefined, visit.story, sKey, documentEngine, frameReadingKeyMap, occurrences);
      } else {
        if (visitedFrameIds.has(visit.standalone.frameId)) continue;
        visitedFrameIds.add(visit.standalone.frameId);
        const frameStoryKey = `${FRAME_STORY_KEY_PREFIX}${visit.standalone.frameId}`;
        scanTokensInContent(visit.standalone.content, visit.pageIdx, visit.readingKey, visit.standalone.frameId, undefined, frameStoryKey, undefined, frameReadingKeyMap, occurrences);
      }
    }
  }

  occurrences.sort((a, b) => {
    if (a.pageIndex !== b.pageIndex) return a.pageIndex - b.pageIndex;
    const keyCmp = compareReadingKeys(a.readingKey, b.readingKey);
    if (keyCmp !== 0) return keyCmp;
    return a.tokenOrder - b.tokenOrder;
  });

  const footnotes = new Map<string, ResolvedNoteNumber>();
  const endnotes = new Map<string, ResolvedNoteNumber>();
  const orderedFootnoteIds: string[] = [];
  const orderedEndnoteIds: string[] = [];

  const fnStartAt = Math.max(1, Math.floor(fnOpts.startAt));
  const enStartAt = Math.max(1, Math.floor(enOpts.startAt));

  const incomingFnSeed =
    bookSeed?.footnote !== undefined && Number.isFinite(bookSeed.footnote)
      ? Math.max(1, Math.floor(bookSeed.footnote))
      : undefined;
  const incomingEnSeed =
    bookSeed?.endnote !== undefined && Number.isFinite(bookSeed.endnote)
      ? Math.max(1, Math.floor(bookSeed.endnote))
      : undefined;
  const fnContinueAcrossBook = fnOpts.continueAcrossBook === true && incomingFnSeed !== undefined;
  const enContinueAcrossBook = enOpts.continueAcrossBook === true && incomingEnSeed !== undefined;
  const fnContinueKey = "book-continue";
  const enEffectiveStart = enContinueAcrossBook ? (incomingEnSeed ?? enStartAt) : enStartAt;

  const fnCounterByStory = new Map<string, number>();
  const fnGroupKeyByStory = new Map<string, string | number>();

  const enCounterByStory = new Map<string, number>();
  let enCounter = enEffectiveStart;
  let fnLastAssigned = 0;
  let enLastAssigned = 0;

  for (const occ of occurrences) {
    if (occ.kind === "footnote") {
      if (footnotes.has(occ.id)) continue;

      let fnCounter: number;
      if (fnContinueAcrossBook) {
        fnCounter = fnCounterByStory.get(fnContinueKey) ?? (incomingFnSeed ?? fnStartAt);
        fnCounterByStory.set(fnContinueKey, fnCounter + 1);
      } else {
        let groupKey: string | number = GLOBAL_GROUP_KEY;
        if (fnOpts.restartEvery === "page") groupKey = occ.pageIndex;
        else if (fnOpts.restartEvery === "spread") {
          groupKey = spreadRowByPageIndex.get(occ.pageIndex) ?? occ.pageIndex;
        } else if (fnOpts.restartEvery === "section") {
          groupKey = sections[occ.pageIndex] ?? "";
        }

        const existingCounter = fnCounterByStory.get(occ.storyKey);
        if (existingCounter === undefined) {
          fnCounter = fnStartAt;
        } else {
          const prevGroup = fnGroupKeyByStory.get(occ.storyKey);
          fnCounter =
            fnOpts.restartEvery !== "none" && prevGroup !== undefined && groupKey !== prevGroup
              ? fnStartAt
              : existingCounter;
        }
        fnGroupKeyByStory.set(occ.storyKey, groupKey);
        fnCounterByStory.set(occ.storyKey, fnCounter + 1);
      }

      const idx = fnCounter;
      fnLastAssigned = idx;
      const formattedNumber = formatNoteNumber(idx, fnOpts.numberingStyle);
      footnotes.set(occ.id, {
        index: idx,
        formattedNumber,
        referenceText: applyPrefixSuffix(formattedNumber, fnOpts.prefix, fnOpts.suffix, fnOpts.showPrefixSuffixIn, "reference"),
        noteText: applyPrefixSuffix(formattedNumber, fnOpts.prefix, fnOpts.suffix, fnOpts.showPrefixSuffixIn, "text"),
        ...(occ.storyId !== undefined && { storyId: occ.storyId }),
        pageIndex: occ.pageIndex,
      });
      orderedFootnoteIds.push(occ.id);
    } else {
      if (endnotes.has(occ.id)) continue;

      let idx: number;
      if (enOpts.restartEvery === "story") {
        const existingCounter = enCounterByStory.get(occ.storyKey);
        if (existingCounter === undefined) {
          idx = enContinueAcrossBook && enCounterByStory.size === 0 ? enEffectiveStart : enStartAt;
        } else {
          idx = existingCounter;
        }
        enCounterByStory.set(occ.storyKey, idx + 1);
      } else {
        idx = enCounter++;
      }
      enLastAssigned = idx;
      const formattedNumber = formatNoteNumber(idx, enOpts.numberingStyle);
      endnotes.set(occ.id, {
        index: idx,
        formattedNumber,
        referenceText: applyPrefixSuffix(formattedNumber, enOpts.prefix, enOpts.suffix, enOpts.showPrefixSuffixIn, "reference"),
        noteText: applyPrefixSuffix(formattedNumber, enOpts.prefix, enOpts.suffix, enOpts.showPrefixSuffixIn, "text"),
        storyId: occ.storyId ?? occ.storyKey,
        pageIndex: occ.pageIndex,
      });
      orderedEndnoteIds.push(occ.id);
    }
  }

  return {
    footnotes,
    endnotes,
    orderedFootnoteIds,
    orderedEndnoteIds,
    finalNoteSeeds: {
      footnote:
        incomingFnSeed !== undefined && fnOpts.continueAcrossBook !== true
          ? incomingFnSeed
          : orderedFootnoteIds.length > 0
            ? fnLastAssigned + 1
            : (incomingFnSeed ?? fnStartAt),
      endnote:
        incomingEnSeed !== undefined && enOpts.continueAcrossBook !== true
          ? incomingEnSeed
          : orderedEndnoteIds.length > 0
            ? enLastAssigned + 1
            : (incomingEnSeed ?? enStartAt),
    },
  };
};

/**
 * 본문 콘텐츠의 각주·미주 참조 토큰에 `numbers`의 참조 문자열("1", "[2]" 등)을
 * 적용한다. 토큰의 저장 문자열과 산출 문자열이 모두 동일하면 입력을 그대로
 * 반환한다(무변경 — byte-identical). 레이아웃 뷰(`_textContent`)에서 저장값이
 * 낡은 참조 번호를 최신 번호로 재조정하는 데 사용된다.
 */
export type NoteNumberMaps = {
  footnotes: ReadonlyMap<string, ResolvedNoteNumber>;
  endnotes: ReadonlyMap<string, ResolvedNoteNumber>;
};

export const substituteNoteReferences = (
  content: string | (string | TextInlineData)[],
  numbers: NoteNumberMaps,
): string | (string | TextInlineData)[] => {
  if (!Array.isArray(content)) return content;
  let changed = false;
  const next = content.map((item) => {
    if (typeof item === "string") return item;
    if (item.footnoteId !== undefined) {
      const ref = numbers.footnotes.get(item.footnoteId)?.referenceText;
      if (ref !== undefined && ref !== item.content) {
        changed = true;
        return { ...item, content: ref };
      }
    } else if (item.endnoteId !== undefined) {
      const ref = numbers.endnotes.get(item.endnoteId)?.referenceText;
      if (ref !== undefined && ref !== item.content) {
        changed = true;
        return { ...item, content: ref };
      }
    }
    return item;
  });
  return changed ? next : content;
};
