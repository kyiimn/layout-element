import type { EditableTextSurface } from "./editable-text-surface";
import type { TextInlineStyle } from "@/types/style";

export const normalizePastedText = (text: string): string => text.replace(/\r\n?/g, "\n");

/**
 * 클립보드에 평문을 쓴다. `writeText` 불가 환경은 `onFail`로 강등한다(최선 노력 복사).
 * `onFail`은 표면이 소유한 대체 경로(예: execCommand 폴백)를 제공할 때만 쓴다.
 */
export const copyPlainText = (text: string, onFail?: (text: string) => void): void => {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).catch(() => onFail?.(text));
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
): void => {
  if (start >= end) return;
  copyPlainText(surface.getPlainText(start, end), onFail);
};

/** [start, end)를 복사 후 삭제한다(잘라내기). */
export const cutSelection = (
  surface: EditableTextSurface,
  start: number,
  end: number,
  onFail?: (text: string) => void,
): void => {
  copySelection(surface, start, end, onFail);
  surface.replaceRange(start, end, "");
};

/** [start, end)를 삭제한다. */
export const deleteSelection = (
  surface: EditableTextSurface,
  start: number,
  end: number,
): void => {
  surface.replaceRange(start, end, "");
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
