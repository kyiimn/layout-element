import type { ParagraphBlockStyle, TextInlineData, TextInlineStyle } from "@/types";
import {
  deleteTextFromInline,
  inlineToPlain,
  insertTextIntoInline,
  spliceParagraphBlocks,
} from "./run-map";

/**
 * 각주/미주 본문을 평문 편집 결과로 스플라이스한다.
 * 변경 범위만 insert/delete하고 나머지 런은 원본 참조를 유지한다 (타이핑 조합 재사용).
 */
export type NoteContentSpliceResult = {
  content: string | (string | TextInlineData)[];
  paragraphs?: ParagraphBlockStyle[];
};

export type NoteContentSpliceOptions = {
  /** 삽입 텍스트에 적용할 런 스타일 — 노트 pending style 타이핑 커밋이 전달한다 (생략 시 직전 런 스타일 이어받기) */
  insertStyle?: TextInlineStyle;
};

export const spliceNoteContent = (
  note: { content: string | (string | TextInlineData)[]; paragraphs?: ParagraphBlockStyle[] },
  nextText: string,
  options?: NoteContentSpliceOptions,
): NoteContentSpliceResult | null => {
  const base = Array.isArray(note.content) ? note.content : [note.content];
  const { text: prevPlain } = inlineToPlain(base);
  if (prevPlain === nextText) return null;

  // 첫/마지막 공통 접두·접미 산출 (로컬 순수 로직 — O(n))
  let prefix = 0;
  const maxPrefix = Math.min(prevPlain.length, nextText.length);
  while (prefix < maxPrefix && prevPlain[prefix] === nextText[prefix]) prefix++;
  let suffix = 0;
  const maxSuffix = Math.min(prevPlain.length - prefix, nextText.length - prefix);
  while (
    suffix < maxSuffix &&
    prevPlain[prevPlain.length - 1 - suffix] === nextText[nextText.length - 1 - suffix]
  ) suffix++;

  const delStart = prefix;
  const delLen = prevPlain.length - prefix - suffix;
  const insertText = nextText.slice(prefix, nextText.length - suffix);

  const afterDelete =
    delLen > 0 ? deleteTextFromInline(base, delStart, delLen) : base;
  const nextContent =
    insertText.length > 0
      ? insertTextIntoInline(afterDelete, delStart, insertText, options?.insertStyle)
      : afterDelete;

  const paragraphsChanged =
    countNewlines(prevPlain) !== countNewlines(nextText);
  const nextParagraphs =
    paragraphsChanged && note.paragraphs
      ? spliceParagraphBlocks(note.paragraphs, prevPlain, delStart, delLen, insertText)
      : note.paragraphs;

  return {
    content: nextContent,
    ...(nextParagraphs !== undefined && { paragraphs: nextParagraphs }),
  };
};

const countNewlines = (s: string): number => {
  let n = 0;
  for (const ch of s) if (ch === "\n") n++;
  return n;
};
