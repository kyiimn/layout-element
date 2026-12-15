/**
 * 색인 "Add All" — 본문에서 검색 문자열의 모든 출현 위치를 찾는다 (순수, DOM-free).
 *
 * @file src/engine/index-find-occurrences.ts
 */

import { INLINE_MARKER_SENTINEL } from "../constants/defaults";
import type { DocumentData, TextInlineData } from "../types";
import { buildStoryByFrameId, collectTextFramesInReadingOrder } from "./document-walker";

export type IndexOccurrence = {
  frameId: string;
  offset: number;
};

export type IndexFindOccurrencesOptions = {
  wholeWord?: boolean;
  caseSensitive?: boolean;
};

const isWordChar = (ch: string): boolean => /[0-9A-Za-z_\uac00-\ud7a3]/.test(ch);

const findOccurrencesInContent = (
  content: string | (string | TextInlineData)[] | undefined,
  searchText: string,
  wholeWord: boolean,
  caseSensitive: boolean,
): number[] => {
  if (!Array.isArray(content)) return [];

  let stripped = "";
  const strippedToRaw: number[] = [];
  let rawOffset = 0;

  for (const item of content) {
    const s = typeof item === "string" ? item : item.content;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === undefined) continue;
      if (ch === INLINE_MARKER_SENTINEL) {
        rawOffset++;
        continue;
      }
      stripped += ch;
      strippedToRaw.push(rawOffset);
      rawOffset++;
    }
  }

  const needle = caseSensitive ? searchText : searchText.toLowerCase();
  const hay = caseSensitive ? stripped : stripped.toLowerCase();
  const out: number[] = [];
  let from = 0;
  while (true) {
    const idx = hay.indexOf(needle, from);
    if (idx === -1) break;
    if (wholeWord) {
      const before = idx > 0 ? stripped.charAt(idx - 1) : "";
      const afterIdx = idx + needle.length;
      const after = afterIdx < stripped.length ? stripped.charAt(afterIdx) : "";
      if (isWordChar(before) || isWordChar(after)) {
        from = idx + 1;
        continue;
      }
    }
    const raw = strippedToRaw[idx];
    if (raw !== undefined) out.push(raw);
    from = idx + needle.length;
  }
  return out;
};

/** 문서 본문에서 `searchText`의 모든 출현(프레임 id + 평문 오프셋)을 찾는다. */
export const findIndexOccurrences = (
  doc: DocumentData,
  searchText: string,
  options: IndexFindOccurrencesOptions = {},
): IndexOccurrence[] => {
  if (searchText.length === 0) return [];
  const wholeWord = options.wholeWord !== false;
  const caseSensitive = options.caseSensitive !== false;

  const storyByFrameId = buildStoryByFrameId(doc, ["toc", "index", "endnote"]);
  const visitedStories = new Set<string>();
  const out: IndexOccurrence[] = [];

  for (const page of doc.pages ?? []) {
    for (const { textFrame } of collectTextFramesInReadingOrder(page.children, {
      includeHidden: false,
      includeTables: true,
    })) {
      const tfId = textFrame.id;
      const story = tfId !== undefined ? storyByFrameId.get(tfId) : undefined;
      if (story) {
        const key = story.id ?? (story.textFrameIds ?? []).join("|");
        if (visitedStories.has(key)) continue;
        visitedStories.add(key);
        const headId = story.textFrameIds?.[0];
        if (headId === undefined) continue;
        for (const offset of findOccurrencesInContent(story.content, searchText, wholeWord, caseSensitive)) {
          out.push({ frameId: headId, offset });
        }
        continue;
      }
      if (tfId === undefined) continue;
      for (const offset of findOccurrencesInContent(textFrame.content, searchText, wholeWord, caseSensitive)) {
        out.push({ frameId: tfId, offset });
      }
    }
  }
  return out;
};
