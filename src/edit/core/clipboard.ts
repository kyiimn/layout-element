import type { EditableTextSurface } from "./editable-text-surface";
import type { EditableClipboardAction } from "./key-router";
import type { TextInlineStyle } from "@/types/style";

/**
 * 붙여넣기 텍스트의 개행(`\r\n`, `\r`)을 `\n`으로 정규화한다.
 *
 * @param text - 클립보드 원본 문자열
 * @returns LF(`\n`)로 정규화된 문자열
 */
export const normalizePastedText = (text: string): string => text.replace(/\r\n?/g, "\n");

/**
 * 클립보드에 평문을 쓴다. `writeText` 불가 환경은 `onFail`로 강등한다(최선 노력 복사).
 * `onFail`은 표면이 소유한 대체 경로(예: execCommand 폴백)를 제공할 때만 쓴다.
 */
const copyPlainText = (
  text: string,
  onFail?: (text: string) => void,
  writeText?: (text: string) => Promise<void>,
): void => {
  if (writeText !== undefined) {
    writeText(text).catch(() => onFail?.(text));
  } else {
    onFail?.(text);
  }
};

/** [start, end) 평문을 클립보드로 복사한다(빈 구간은 무시). */
export const copySelection = (
  surface: EditableTextSurface,
  start: number,
  end: number,
  onFail?: (text: string) => void,
  writeText?: (text: string) => Promise<void>,
): void => {
  if (start >= end) return;
  copyPlainText(surface.getPlainText(start, end), onFail, writeText);
};

/** [start, end)를 복사 후 삭제한다(잘라내기) — 각주/미주 참조 토큰은 보존한다. */
export const cutSelection = (
  surface: EditableTextSurface,
  start: number,
  end: number,
  onFail?: (text: string) => void,
  writeText?: (text: string) => Promise<void>,
): void => {
  if (start >= end) return;
  const cutText = surface.cutRange(start, end);
  if (cutText.length > 0) {
    copyPlainText(cutText, onFail, writeText);
  }
};

/** 평문을 CRLF 정규화해 [start, end)를 치환한다. `insertStyle`은 삽입 런에 적용된다. */
export const pastePlainText = (
  surface: EditableTextSurface,
  start: number,
  end: number,
  text: string,
  insertStyle?: Partial<TextInlineStyle>,
): void => {
  surface.replaceRange(start, end, normalizePastedText(text), insertStyle);
};

/**
 * 붙여넣기 평문과 선택 범위를 정규화한다. 빈 문자열이면 `null`을 반환한다.
 */
export const resolvePlainPasteRange = (
  rawText: string,
  selStart: number | null,
  selEnd: number | null,
  caretOffset: number,
): { text: string; start: number; end: number } | null => {
  if (rawText.length === 0) return null;
  const start = selStart ?? caretOffset;
  const end = selEnd ?? caretOffset;
  return { text: rawText, start, end };
};

/**
 * 클립보드 단축키(selectAll/copy/cut)의 공유 실행기 — 본문·각주 양 표면이 동일 경로를 소비한다.
 *
 * @param surface - 편집 표면
 * @param action - 클립보드 의미 동작
 * @param start - 선택 시작 오프셋
 * @param end - 선택 끝 오프셋
 * @param onSelectAll - 전체선택 표면 콜백
 * @param onCopyFallback - `navigator.clipboard.writeText` 불가 시 폴백
 * @returns 실제로 복사/잘라내기/전체선택을 수행했으면 true
 * @throws 없음
 */
export const executeClipboardAction = (
  surface: EditableTextSurface,
  action: EditableClipboardAction,
  start: number,
  end: number,
  onSelectAll: () => void,
  onCopyFallback?: (text: string) => void,
  writeText?: (text: string) => Promise<void>,
): boolean => {
  if (action === "selectAll") {
    onSelectAll();
    return true;
  }
  if (start >= end) return false;
  if (action === "copy") {
    copySelection(surface, start, end, onCopyFallback, writeText);
    return true;
  }
  cutSelection(surface, start, end, onCopyFallback, writeText);
  return true;
};
