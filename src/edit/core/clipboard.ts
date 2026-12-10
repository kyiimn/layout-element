import type { EditableTextSurface } from "./editable-text-surface";

export const normalizePastedText = (text: string): string => text.replace(/\r\n?/g, "\n");

export const pastePlainText = (
  surface: EditableTextSurface,
  start: number,
  end: number,
  text: string,
): void => {
  surface.replaceRange(start, end, normalizePastedText(text));
};
