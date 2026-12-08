/**
 * 순수 각주·미주 번호 매김 엔진.
 *
 * `number-formatting.ts`와 `spread-facing.ts`를 재사용해 문서 전체의
 * 각주/미주 참조 문자열 및 본문 번호 문자열을 결정론적으로 산출한다.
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
import type { DocumentEngine } from "./document-engine";
import { collectTextFramesInReadingOrder, resolveStoryCharOffsetPageIndex } from "./document-walker";
import {
  toBijectiveAlpha,
  toKoreanHangul,
  toRoman,
  toSymbolSequence,
} from "./number-formatting";
import { resolvePageEffectiveSections } from "./page-order";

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

const computeSpreadRowIndex = (
  pageIndex: number,
  spreadPages: number | undefined,
  pageStart: "left" | "right" | undefined,
): number => {
  const sp = Math.max(1, spreadPages ?? 1);
  if (sp <= 1) return pageIndex;
  if ((pageStart ?? "right") === "right") {
    if (pageIndex === 0) return 0;
    return 1 + Math.floor((pageIndex - 1) / sp);
  }
  return Math.floor(pageIndex / sp);
};

type NoteTokenOccurrence = {
  id: string;
  kind: "footnote" | "endnote";
  pageIndex: number;
  storyId?: string;
};

const scanTokensInContent = (
  content: string | (string | TextInlineData)[] | undefined,
  defaultPageIndex: number,
  story: StoryData | undefined,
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
        ...(story?.id !== undefined && { storyId: story.id }),
      });
    }
    if (item.endnoteId !== undefined) {
      out.push({
        id: item.endnoteId,
        kind: "endnote",
        pageIndex: resolvedPageIndex,
        ...(story?.id !== undefined && { storyId: story.id }),
      });
    }
    plainOffset += item.content.length;
  }
};

/**
 * 문서 내 모든 각주 및 미주 참조 토큰을 순회해 번호 매김 맵을 계산한다.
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

  const storyByFrameId = new Map<string, StoryData>();
  for (const s of doc.stories ?? []) {
    if (s.role === "toc" || s.role === "index" || s.role === "endnote") continue;
    for (const fid of s.textFrameIds ?? []) storyByFrameId.set(fid, s);
  }

  const visitedStories = new Set<string>();
  const occurrences: NoteTokenOccurrence[] = [];

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const page = pages[pIdx]!;
    const tfPairs = collectTextFramesInReadingOrder(page.children, { includeHidden: true, includeTables: true });
    for (const { textFrame } of tfPairs) {
      const story = textFrame.id ? storyByFrameId.get(textFrame.id) : undefined;
      if (story) {
        const sKey = story.id ?? (story.textFrameIds ?? []).join("|");
        if (visitedStories.has(sKey)) continue;
        visitedStories.add(sKey);
        scanTokensInContent(story.content, pIdx, story, documentEngine, occurrences);
      } else {
        scanTokensInContent(textFrame.content, pIdx, undefined, undefined, occurrences);
      }
    }
  }

  const footnotes = new Map<string, ResolvedNoteNumber>();
  const endnotes = new Map<string, ResolvedNoteNumber>();
  const orderedFootnoteIds: string[] = [];
  const orderedEndnoteIds: string[] = [];

  let fnCounter = Math.max(1, fnOpts.startAt);
  let lastFnGroupKey: string | number | null = null;

  let enCounter = Math.max(1, enOpts.startAt);
  let lastEnStoryKey: string | undefined;

  for (const occ of occurrences) {
    if (occ.kind === "footnote") {
      if (footnotes.has(occ.id)) continue;
      let groupKey: string | number = "global";
      if (fnOpts.restartEvery === "page") groupKey = occ.pageIndex;
      else if (fnOpts.restartEvery === "spread") {
        groupKey = computeSpreadRowIndex(occ.pageIndex, doc.spreadPages, doc.pageStart);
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
      if (enOpts.restartEvery === "story" && lastEnStoryKey !== undefined && occ.storyId !== lastEnStoryKey) {
        enCounter = Math.max(1, enOpts.startAt);
      }
      lastEnStoryKey = occ.storyId;

      const idx = enCounter++;
      const formattedNumber = formatNoteNumber(idx, enOpts.numberingStyle);
      endnotes.set(occ.id, {
        index: idx,
        formattedNumber,
        referenceText: applyPrefixSuffix(formattedNumber, enOpts.prefix, enOpts.suffix, enOpts.showPrefixSuffixIn, "reference"),
        noteText: applyPrefixSuffix(formattedNumber, enOpts.prefix, enOpts.suffix, enOpts.showPrefixSuffixIn, "text"),
        ...(occ.storyId !== undefined && { storyId: occ.storyId }),
        pageIndex: occ.pageIndex,
      });
      orderedEndnoteIds.push(occ.id);
    }
  }

  return { footnotes, endnotes, orderedFootnoteIds, orderedEndnoteIds };
};
