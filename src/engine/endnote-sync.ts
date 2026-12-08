/**
 * 순수 미주(Endnotes) 스토리 동기화 엔진.
 *
 * 본문 참조 순서(`orderedEndnoteIds`)에 맞춰 `StoryData` (`role: 'endnote'`)를
 * 생성·갱신·정리한다. DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/endnote-sync.ts
 */

import {
  DEFAULT_ENDNOTE_OPTIONS,
  type DocumentData,
  type EndnoteOptions,
  type NoteItemData,
  type ParagraphBlockStyle,
  type StoryData,
  type TextInlineData,
} from "../types";
import { computeDocumentNoteNumbers } from "./note-numbering";

const buildEndnoteStoryContent = (
  orderedIds: readonly string[],
  endnoteById: ReadonlyMap<string, NoteItemData>,
  noteNumbers: ReturnType<typeof computeDocumentNoteNumbers>["endnotes"],
  options: EndnoteOptions,
): { content: (string | TextInlineData)[]; paragraphs: ParagraphBlockStyle[] } => {
  const content: (string | TextInlineData)[] = [];
  const paragraphs: ParagraphBlockStyle[] = [];

  if (options.title.length > 0) {
    content.push(options.title);
    paragraphs.push({
      ...(options.titleStyleName !== undefined && { styleName: options.titleStyleName }),
    });
  }

  for (const id of orderedIds) {
    const item = endnoteById.get(id);
    const numInfo = noteNumbers.get(id);
    if (!item || !numInfo) continue;

    if (content.length > 0) content.push("\n");
    const prefix = `${numInfo.noteText}${options.separator}`;
    content.push(prefix);
    let extraLines = 0;
    if (typeof item.content === "string") {
      if (item.content.length > 0) content.push(item.content);
      for (let i = 0; i < item.content.length; i++) {
        if (item.content[i] === "\n") extraLines++;
      }
    } else {
      content.push(...item.content);
      for (const part of item.content) {
        const s = typeof part === "string" ? part : part.content;
        for (let i = 0; i < s.length; i++) {
          if (s[i] === "\n") extraLines++;
        }
      }
    }
    const paraStyle: ParagraphBlockStyle = {
      ...(options.endnoteParagraphStyleName !== undefined && {
        styleName: options.endnoteParagraphStyleName,
      }),
    };
    for (let k = 0; k <= extraLines; k++) {
      paragraphs.push({ ...paraStyle });
    }
  }

  return { content, paragraphs };
};

/**
 * `doc.endnotes`와 본문 `endnoteId` 참조 순서를 기준으로 `role: 'endnote'` 스토리를 동기화한다.
 * 미주가 없으면 기존 미주 스토리를 제거(없으면 입력 그대로 반환 — byte-identical)한다.
 */
export const syncEndnoteStories = (doc: DocumentData): DocumentData => {
  const options: EndnoteOptions = doc.endnoteOptions ?? DEFAULT_ENDNOTE_OPTIONS;
  const endnotes = doc.endnotes ?? [];
  const endnoteById = new Map<string, NoteItemData>();
  for (const en of endnotes) endnoteById.set(en.id, en);

  const nonEndnoteStories = (doc.stories ?? []).filter((s) => s.role !== "endnote");
  const existingEndnoteStories = (doc.stories ?? []).filter((s) => s.role === "endnote");

  const numbers = computeDocumentNoteNumbers(doc);
  if (endnotes.length === 0 || numbers.orderedEndnoteIds.length === 0) {
    if (existingEndnoteStories.length === 0) return doc;
    const { stories: _omitStories, ...restDoc } = doc;
    return nonEndnoteStories.length > 0
      ? { ...restDoc, stories: nonEndnoteStories }
      : restDoc;
  }

  const nextEndnoteStories: StoryData[] = [];

  if (options.scope === "story") {
    const byStory = new Map<string, string[]>();
    for (const id of numbers.orderedEndnoteIds) {
      const sId = numbers.endnotes.get(id)?.storyId ?? "document";
      const list = byStory.get(sId) ?? [];
      list.push(id);
      byStory.set(sId, list);
    }
    for (const [sId, ids] of byStory) {
      const storyId = `story-endnotes-${sId}`;
      const existing = existingEndnoteStories.find((s) => s.id === storyId);
      const { content, paragraphs } = buildEndnoteStoryContent(
        ids,
        endnoteById,
        numbers.endnotes,
        options,
      );
      nextEndnoteStories.push({
        id: storyId,
        role: "endnote",
        textFrameIds: existing?.textFrameIds ?? [],
        content,
        paragraphs,
      });
    }
  } else {
    const storyId = "story-endnotes";
    const existing = existingEndnoteStories.find((s) => s.id === storyId);
    const { content, paragraphs } = buildEndnoteStoryContent(
      numbers.orderedEndnoteIds,
      endnoteById,
      numbers.endnotes,
      options,
    );
    nextEndnoteStories.push({
      id: storyId,
      role: "endnote",
      textFrameIds: existing?.textFrameIds ?? [],
      content,
      paragraphs,
    });
  }

  return {
    ...doc,
    stories: [...nonEndnoteStories, ...nextEndnoteStories],
  };
};
