import { Z_INDEX_NOTE_UNDERLINE } from "@/constants/defaults";
import { groupFootnoteGlyphsIntoUnderlineBands } from "@/engine/footnote-layout";
import type { NoteTextSurface } from "./note-text-surface";

const COMPOSITION_UNDERLINE_OPACITY = "0.7";
const COMPOSITION_UNDERLINE_HEIGHT_PX = "1px";

/** 조합 밑줄 페인터 — IME 조합 범위의 라인별 1px 하단선을 표면 기하에서 그린다. */
export type CompositionUnderlinePainter = {
  /**
   * @param footnoteId - 조합을 소유한 노트 id (DOM dataset 표식)
   * @param start - 조합 시작 note 오프셋
   * @param length - 조합 데이터 길이
   * @param color - 밑줄 색(CSS)
   * @throws 없음
   */
  paint(footnoteId: string, start: number, length: number, color: string): void;
  /** @throws 없음 */
  clear(): void;
};

/**
 * 각주 조합 밑줄 오버레이를 소유하는 페인터를 만든다.
 *
 * @param surface - glyph 슬라이스·px 기하를 제공하는 각주 표면 어댑터
 * @returns 조합 밑줄 페인터
 * @throws 없음
 */
export const createCompositionUnderlinePainter = (
  surface: NoteTextSurface,
): CompositionUnderlinePainter => {
  let elements: HTMLElement[] = [];

  const clear = (): void => {
    for (const el of elements) el.remove();
    elements = [];
  };

  const paint = (footnoteId: string, start: number, length: number, color: string): void => {
    clear();
    for (const { frameElement, glyphs, offset, ppm } of surface.coveredGlyphSlices(start, start + length)) {
      const root = frameElement.shadowRoot;
      if (root === null) continue;
      for (const line of groupFootnoteGlyphsIntoUnderlineBands(glyphs)) {
        const el = document.createElement("div");
        el.style.position = "absolute";
        el.style.zIndex = String(Z_INDEX_NOTE_UNDERLINE);
        el.style.left = `${(line.leftMm + offset.left) * ppm}px`;
        el.style.top = `${(line.bottomMm + offset.top) * ppm}px`;
        el.style.width = `${Math.max(0, (line.rightMm - line.leftMm) * ppm)}px`;
        el.style.height = COMPOSITION_UNDERLINE_HEIGHT_PX;
        el.style.backgroundColor = color;
        el.style.opacity = COMPOSITION_UNDERLINE_OPACITY;
        el.style.pointerEvents = "none";
        el.dataset.footnoteComposition = footnoteId;
        root.appendChild(el);
        elements.push(el);
      }
    }
  };

  return { paint, clear };
};
