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
import type { DocumentEngine } from "./document-engine";
import { buildStoryByFrameId, collectTextFramesInReadingOrder, resolveStoryCharOffsetPageIndex } from "./document-walker";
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

type NoteTokenOccurrence = {
  id: string;
  kind: "footnote" | "endnote";
  pageIndex: number;
  storyKey: string;
  storyId?: string;
};

const scanTokensInContent = (
  content: string | (string | TextInlineData)[] | undefined,
  defaultPageIndex: number,
  story: StoryData | undefined,
  storyKey: string,
  documentEngine: DocumentEngine | undefined,
  out: NoteTokenOccurrence[],
): void => {
  if (!Array.isArray(content)) return;
  let plainOffset = 0;
  for (const item of content) {
    if (typeof item === "string") {
      plainOffset += item.length;
      continue;
    }
    const resolvedPageIndex =
      story && documentEngine
        ? (() => {
            const p = resolveStoryCharOffsetPageIndex(documentEngine, story, plainOffset);
            return p >= 0 ? p : defaultPageIndex;
          })()
        : defaultPageIndex;
    if (item.footnoteId !== undefined) {
      out.push({
        id: item.footnoteId,
        kind: "footnote",
        pageIndex: resolvedPageIndex,
        storyKey,
        ...(story?.id !== undefined && { storyId: story.id }),
      });
    }
    if (item.endnoteId !== undefined) {
      out.push({
        id: item.endnoteId,
        kind: "endnote",
        pageIndex: resolvedPageIndex,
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
 */
export const computeDocumentNoteNumbers = (
  doc: DocumentData,
  documentEngine?: DocumentEngine,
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
        pageSpreadRowOf(effectiveNumbers[i] ?? i + 1, spreadPages, doc.pageStart).row,
      );
    }
  }

  const storyByFrameId = buildStoryByFrameId(doc, ["toc", "index", "endnote"]);

  const visitedStories = new Set<string>();
  const occurrences: NoteTokenOccurrence[] = [];

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const page = pages[pIdx]!;
    const tfPairs = collectTextFramesInReadingOrder(page.children, { includeHidden: true, includeTables: true });
    let standaloneOrdinal = 0;
    for (const { textFrame } of tfPairs) {
      const story = textFrame.id ? storyByFrameId.get(textFrame.id) : undefined;
      if (story) {
        const sKey = StoryEngine.threadKeyOf(story);
        if (visitedStories.has(sKey)) continue;
        visitedStories.add(sKey);
        scanTokensInContent(story.content, pIdx, story, sKey, documentEngine, occurrences);
      } else {
        standaloneOrdinal++;
        const frameStoryKey = `frame:${textFrame.id ?? `${pIdx}-${standaloneOrdinal}`}`;
        scanTokensInContent(textFrame.content, pIdx, undefined, frameStoryKey, undefined, occurrences);
      }
    }
  }

  occurrences.sort((a, b) => {
    if (a.pageIndex !== b.pageIndex) return a.pageIndex - b.pageIndex;
    return 0;
  });

  const footnotes = new Map<string, ResolvedNoteNumber>();
  const endnotes = new Map<string, ResolvedNoteNumber>();
  const orderedFootnoteIds: string[] = [];
  const orderedEndnoteIds: string[] = [];

  let fnCounter = Math.max(1, fnOpts.startAt);
  let lastFnStoryKey: string | null = null;
  let lastFnGroupKey: string | number | null = null;

  let enCounter = Math.max(1, enOpts.startAt);
  let lastEnStoryKey: string | null = null;

  for (const occ of occurrences) {
    if (occ.kind === "footnote") {
      if (footnotes.has(occ.id)) continue;
      if (lastFnStoryKey !== null && occ.storyKey !== lastFnStoryKey) {
        fnCounter = Math.max(1, fnOpts.startAt);
      }
      lastFnStoryKey = occ.storyKey;

      let groupKey: string | number = "global";
      if (fnOpts.restartEvery === "page") groupKey = occ.pageIndex;
      else if (fnOpts.restartEvery === "spread") {
        groupKey = spreadRowByPageIndex.get(occ.pageIndex) ?? occ.pageIndex;
      } else if (fnOpts.restartEvery === "section") {
        groupKey = sections[occ.pageIndex] ?? "";
      }
      if (fnOpts.restartEvery !== "none" && lastFnGroupKey !== null && groupKey !== lastFnGroupKey) {
        fnCounter = Math.max(1, fnOpts.startAt);
      }
      lastFnGroupKey = groupKey;

      const idx = fnCounter++;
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
      if (enOpts.restartEvery === "story" && lastEnStoryKey !== null && occ.storyKey !== lastEnStoryKey) {
        enCounter = Math.max(1, enOpts.startAt);
      }
      lastEnStoryKey = occ.storyKey;

      const idx = enCounter++;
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

  return { footnotes, endnotes, orderedFootnoteIds, orderedEndnoteIds };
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
