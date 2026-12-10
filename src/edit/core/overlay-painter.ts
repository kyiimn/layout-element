import type { CursorBias } from "./cursor-model";
import type { EditableTextSurface } from "./editable-text-surface";

export type CursorOverlay = {
  top: number;
  left: number;
  height: number;
  visible: boolean;
};

export const paintCursor = (
  surface: EditableTextSurface,
  overlay: CursorOverlay,
  offset: number,
  bias: CursorBias,
  visible: boolean,
): void => {
  const rect = surface.getCursorRect(offset, bias);
  if (rect === null || !visible) {
    overlay.visible = false;
    return;
  }
  overlay.left = rect.left;
  overlay.top = rect.top;
  overlay.height = rect.height;
  overlay.visible = true;
};
