import {
  enumerateFootnoteGlyphs,
  footnoteNoteOffsetToDisplayOffset,
  getFootnoteBlockRect,
  getFootnoteCaretRect,
} from "@/engine/footnote-layout";
import { Z_INDEX_NOTE_CURSOR, Z_INDEX_TEXTAREA } from "@/constants/defaults";
import { inlineToPlain } from "./run-map";
import type { EditManager } from "./edit-manager";
import type { LayoutTextFrameElement } from "@/components/layout/text-frame.element";

/** 투명 입력 캡처 textarea의 임시 물리 크기 — 좌표·인덱스 계산과 무관한 초기값. */
const NOTE_TEXTAREA_FONT_SIZE_MM = 3.5;
const NOTE_TEXTAREA_LINE_HEIGHT = 1.4;

/**
 * 각주 본문 인컨텍스트 편집 세션 (`EditManager.focusNote`로 시작).
 *
 * 포커스된 각주 블록 위에 투명 textarea(입력·IME 캡처)와 엔진 glyph 기하를
 * 소비하는 커서/선택 오버레이를 올린다. 커밋은 평문 단일 축(`noteOffset`)의
 * `EditManager.setNoteBodyText`(`spliceNoteContent` + `updateFootnoteContent`,
 * 1 Undo·런 보존)을 거친다. 기하는 매 렌더 재산출을 소비만 한다(캐시 금지).
 */
export class NoteTextController {
  private readonly _manager: EditManager;
  private readonly _element: LayoutTextFrameElement;
  private readonly _footnoteId: string;

  private _textarea: HTMLTextAreaElement | null = null;
  private _caretEl: HTMLDivElement | null = null;
  private _selectionEls: HTMLDivElement[] = [];
  private _composing = false;
  private _destroyed = false;

  private readonly _handleInput = (): void => {
    const textarea = this._textarea;
    if (textarea === null) return;
    this._commit(textarea.value, textarea.selectionStart);
    this._paintCaret();
    this._paintSelectionFromTextarea();
  };

  private readonly _handleSelectionChange = (): void => {
    if (this._composing) return;
    const textarea = this._textarea;
    if (textarea === null) return;
    this._manager.moveNoteCaret(textarea.selectionStart);
    this._paintCaret();
    this._paintSelectionFromTextarea();
  };

  private readonly _handleCompositionStart = (): void => {
    this._composing = true;
  };

  private readonly _handleCompositionEnd = (): void => {
    this._composing = false;
    this._handleInput();
  };

  private readonly _handleKeydown = (ev: KeyboardEvent): void => {
    if (ev.key !== "Escape") return;
    ev.stopPropagation();
    this._manager.blurNote();
  };

  private readonly _handleBlur = (): void => {
    // 매니저가 여전히 이 노트를 포커스 중인 blur는 데이터 재적용·렌더 재부착 경로다 —
    // 편집 유지를 위해 복귀 focus한다. 벗어난 경로(body click 등)는 매니저가 먼저
    // focusedNote를 해제하므로 이 가드가 소멸을 맡는다.
    const focused = this._manager.focusedNote;
    if (this._destroyed || focused === null || focused.footnoteId !== this._footnoteId) return;
    if (this._textarea === null || !this._textarea.isConnected) return;
    this._textarea.focus({ preventScroll: true });
  };

  constructor(editManager: EditManager, element: LayoutTextFrameElement, footnoteId: string) {
    this._manager = editManager;
    this._element = element;
    this._footnoteId = footnoteId;
  }

  get footnoteId(): string {
    return this._footnoteId;
  }

  /** 편집 세션 DOM을 생성하고 textarea에 포커스한다. */
  focus(initialNoteOffset: number): void {
    if (this._destroyed) return;
    this._buildDom();
    const textarea = this._textarea;
    if (textarea === null) return;
    const note = this._manager.readFootnote(this._footnoteId);
    if (note === undefined) return;
    textarea.value = inlineToPlain(note.content).text;
    const caret = Math.max(0, Math.min(initialNoteOffset, textarea.value.length));
    textarea.setSelectionRange(caret, caret);
    this._manager.moveNoteCaret(caret);
    textarea.focus({ preventScroll: true });
    this._paintCaret();
    this._paintSelectionFromTextarea();
  }

  /** 렌더 파이프라인(커밋 → 재래핑 → 렌더) 후 기하를 재산출해 오버레이를 재배치한다. */
  resync(): void {
    if (this._destroyed) return;
    this._paintCaret();
    this._paintSelectionFromTextarea();
  }

  destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;
    if (this._textarea !== null) {
      this._textarea.removeEventListener("input", this._handleInput);
      this._textarea.removeEventListener("selectionchange", this._handleSelectionChange as EventListener);
      this._textarea.removeEventListener("compositionstart", this._handleCompositionStart);
      this._textarea.removeEventListener("compositionend", this._handleCompositionEnd);
      this._textarea.removeEventListener("keydown", this._handleKeydown as EventListener);
      this._textarea.removeEventListener("blur", this._handleBlur);
      this._textarea.blur();
      this._textarea.remove();
      this._textarea = null;
    }
    this._caretEl?.remove();
    this._caretEl = null;
    for (const sel of this._selectionEls) sel.remove();
    this._selectionEls = [];
  }

  private _buildDom(): void {
    if (this._textarea !== null) return;
    const root = this._element.shadowRoot;
    if (root === null) return;

    const textarea = document.createElement("textarea");
    textarea.dataset.footnoteEdit = this._footnoteId;
    textarea.spellcheck = false;
    textarea.rows = 1;
    const taStyle = textarea.style;
    taStyle.position = "absolute";
    taStyle.zIndex = String(Z_INDEX_TEXTAREA);
    taStyle.background = "transparent";
    taStyle.color = "transparent";
    taStyle.caretColor = "transparent";
    taStyle.border = "none";
    taStyle.outline = "none";
    taStyle.padding = "0";
    taStyle.margin = "0";
    taStyle.resize = "none";
    taStyle.overflow = "hidden";
    taStyle.fontFamily = "sans-serif";
    taStyle.fontSize = `${NOTE_TEXTAREA_FONT_SIZE_MM}mm`;
    taStyle.lineHeight = String(NOTE_TEXTAREA_LINE_HEIGHT);
    taStyle.left = "0mm";
    taStyle.top = "0mm";
    taStyle.width = "10mm";
    taStyle.height = "5mm";
    taStyle.pointerEvents = "auto";
    textarea.addEventListener("input", this._handleInput);
    textarea.addEventListener("selectionchange", this._handleSelectionChange as EventListener);
    textarea.addEventListener("compositionstart", this._handleCompositionStart);
    textarea.addEventListener("compositionend", this._handleCompositionEnd);
    textarea.addEventListener("keydown", this._handleKeydown as EventListener);
    textarea.addEventListener("blur", this._handleBlur);

    const caretEl = document.createElement("div");
    caretEl.dataset.footnoteCaret = this._footnoteId;
    const cpStyle = caretEl.style;
    cpStyle.position = "absolute";
    cpStyle.width = "1px";
    cpStyle.background = "#000000";
    cpStyle.zIndex = String(Z_INDEX_NOTE_CURSOR);
    cpStyle.pointerEvents = "none";
    cpStyle.display = "none";

    root.appendChild(textarea);
    root.appendChild(caretEl);
    this._textarea = textarea;
    this._caretEl = caretEl;
  }

  private _commit(bodyText: string, caretNoteOffset: number): void {
    if (this._composing) return;
    this._manager.setNoteBodyText(bodyText, caretNoteOffset);
  }

  /** textarea 커서(논리)를 엔진 표시 오프셋 기하로 환산해 커서 요소와 textarea를 배치한다. */
  private _paintCaret(): void {
    const engine = this._element.engine;
    const textarea = this._textarea;
    const caretEl = this._caretEl;
    if (engine === undefined || textarea === null || caretEl === null) return;
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return;
    const prefix = engine.getFootnotePrefix(this._footnoteId);
    if (prefix === undefined) return;
    const display = footnoteNoteOffsetToDisplayOffset(focused.noteOffset, prefix.noteNumberText, prefix.separator);
    const caret = getFootnoteCaretRect(engine, this._footnoteId, display);
    if (caret === undefined) return;

    const style = caretEl.style;
    style.left = `${caret.xMm}mm`;
    style.top = `${caret.yMm}mm`;
    style.height = `${caret.heightMm}mm`;
    style.display = "block";

    const block = getFootnoteBlockRect(engine, this._footnoteId);
    if (block !== undefined) {
      const taStyle = textarea.style;
      taStyle.left = `${block.leftMm}mm`;
      taStyle.top = `${block.topMm}mm`;
      taStyle.width = `${block.widthMm}mm`;
      taStyle.height = `${block.heightMm}mm`;
    }
  }

  /** textarea 선택(논리)을 glyph 기하 라인 밴드 rect로 환산해 선택 오버레이를 그린다. */
  private _paintSelectionFromTextarea(): void {
    const engine = this._element.engine;
    const textarea = this._textarea;
    if (engine === undefined || textarea === null) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    for (const sel of this._selectionEls) sel.remove();
    this._selectionEls = [];
    if (start >= end) return;
    const prefix = engine.getFootnotePrefix(this._footnoteId);
    if (prefix === undefined) return;
    const glyphs = enumerateFootnoteGlyphs(engine, this._footnoteId);
    if (glyphs.length === 0) return;
    const displayStart = footnoteNoteOffsetToDisplayOffset(start, prefix.noteNumberText, prefix.separator);
    const displayEnd = footnoteNoteOffsetToDisplayOffset(end, prefix.noteNumberText, prefix.separator);
    const selected = glyphs.filter((g) => g.sourceOffset >= displayStart && g.sourceOffset < displayEnd);
    if (selected.length === 0) return;

    const root = this._element.shadowRoot;
    if (root === null) return;
    type Band = { yMm: number; heightMm: number; from: number; to: number };
    let band: Band | null = null;
    const bands: Band[] = [];
    for (const g of selected) {
      if (band !== null && Math.abs(band.yMm - g.yMm) < 1e-6) {
        band.to = g.xMm + g.widthMm;
      } else {
        band = { yMm: g.yMm, heightMm: g.lineMaxFontSizeMm, from: g.xMm, to: g.xMm + g.widthMm };
        bands.push(band);
      }
    }
    for (const b of bands) {
      const el = document.createElement("div");
      el.dataset.footnoteSelection = this._footnoteId;
      const s = el.style;
      s.position = "absolute";
      s.left = `${b.from}mm`;
      s.top = `${b.yMm}mm`;
      s.width = `${Math.max(0, b.to - b.from)}mm`;
      s.height = `${b.heightMm}mm`;
      s.background = "rgba(13, 110, 253, 0.25)";
      s.zIndex = String(Z_INDEX_NOTE_CURSOR);
      s.pointerEvents = "none";
      root.appendChild(el);
      this._selectionEls.push(el);
    }
  }
}
