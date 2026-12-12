import { inlineToPlain } from "../run-map";
import { replaceTextInRange } from "../find-replace";
import {
  beginComposition,
  cancelComposition,
  endComposition,
  updateComposition,
  type CompositionState,
} from "./ime-composition";
import { createCompositionUnderlinePainter, type CompositionUnderlinePainter } from "./composition-underline";
import type { NoteTextSurface } from "./note-text-surface";
import type { EditManager } from "../edit-manager";
import type { CursorBias } from "../core";
import type { NoteItemData, ParagraphBlockStyle } from "@/types";

/** 각주 IME 조합 상태 머신이 컨트롤러에서 요구하는 훅. */
export type NoteCompositionDeps = {
  manager: EditManager;
  footnoteId: string;
  plainText: () => string;
  textarea: () => HTMLTextAreaElement | null;
  typingBoundaryBias: (offset: number) => CursorBias;
  syncTextareaFromNote: () => void;
  updateOverlays: () => void;
  mountInOwnedFrame: () => void;
  commitInput: () => void;
  notifyTextChange: () => void;
  hasHost: () => boolean;
  insertionColor: (offset: number) => string;
};

/**
 * 각주 IME 조합 수명 — 시작·갱신·확정·취소와 조합 밑줄 오버레이를 소유한다.
 *
 * 조합 중에는 엔진 기록만 하고 `textChange`는 확정/취소가 1회 발행한다(본문 표면과
 * 동일 계약). 취소는 조합 시작 스냅샷으로 원상 복원한다.
 */
export class NoteCompositionController {
  private _state: CompositionState = { composing: false, startOffset: 0, data: "" };
  private _beforeContent: NoteItemData["content"] | null = null;
  private _beforeParagraphs: ParagraphBlockStyle[] | undefined = undefined;
  private readonly _underline: CompositionUnderlinePainter;

  /**
   * @param deps - 매니저·커밋·오버레이 콜백
   * @param surface - 조합 밑줄이 소비할 glyph 기하 표면
   * @throws 없음
   */
  constructor(
    private readonly _deps: NoteCompositionDeps,
    surface: NoteTextSurface,
  ) {
    this._underline = createCompositionUnderlinePainter(surface);
  }

  /** 조합 중인가. */
  get isComposing(): boolean {
    return this._state.composing;
  }

  /** 조합 시작 note 오프셋. */
  get startOffset(): number {
    return this._state.startOffset;
  }

  /** 현재 조합 데이터 길이. */
  get dataLength(): number {
    return this._state.data.length;
  }

  /** 조합 시작 — 선택 구간은 조합 텍스트로 대체된다. */
  start(): void {
    const { manager, footnoteId } = this._deps;
    const focused = manager.focusedNote;
    if (focused === null || focused.footnoteId !== footnoteId) return;
    const note = manager.readFootnote(footnoteId);
    if (note === undefined) return;
    let startOffset = focused.noteOffset;
    if (focused.selection !== null && focused.selection !== undefined) {
      const plain = inlineToPlain(note.content).text;
      const result = replaceTextInRange(note.content, note.paragraphs, plain, focused.selection.start, focused.selection.end, "");
      manager.updateFootnoteContent(footnoteId, result.content, result.paragraphs, false);
      startOffset = focused.selection.start;
      manager.moveNoteCaret(startOffset, null);
      this._deps.syncTextareaFromNote();
      this._deps.updateOverlays();
    }
    const afterNote = manager.readFootnote(footnoteId);
    this._beforeContent = afterNote?.content ?? null;
    this._beforeParagraphs = afterNote?.paragraphs;
    this._state = beginComposition(startOffset);
  }

  /**
   * @param ev - compositionupdate 이벤트
   * @throws 없음
   */
  update(ev: CompositionEvent): void {
    if (!this._state.composing) return;
    const { manager, footnoteId } = this._deps;
    const data = ev.data ?? "";
    const start = this._state.startOffset;
    const prevLen = this._state.data.length;
    const note = manager.readFootnote(footnoteId);
    if (note === undefined) return;
    const plain = inlineToPlain(note.content).text;
    const result = replaceTextInRange(note.content, note.paragraphs, plain, start, start + prevLen, data);
    manager.updateFootnoteContent(footnoteId, result.content, result.paragraphs, false);
    this._state = updateComposition(this._state, data);
    const compositionCaret = start + data.length;
    manager.moveNoteCaret(compositionCaret, null, this._deps.typingBoundaryBias(compositionCaret));
    manager._notifyNoteCursorMove(footnoteId);
    this._deps.mountInOwnedFrame();
    this._deps.updateOverlays();
    this.paintUnderline();
  }

  /** 조합 확정 — 엔진 커밋과 `textChange` 1회를 보장한다. */
  end(): void {
    this._state = endComposition(this._state);
    this._beforeContent = null;
    this._beforeParagraphs = undefined;
    const textarea = this._deps.textarea();
    if (textarea === null) return;
    const diffExists = textarea.value !== this._deps.plainText();
    this._deps.commitInput();
    this._underline.clear();
    if (!diffExists) this._deps.notifyTextChange();
  }

  /** 조합 취소 — 시작 스냅샷으로 원상 복원하고 `textChange` 1회를 발행한다. */
  cancel(): void {
    const { manager, footnoteId } = this._deps;
    const startOffset = this._state.startOffset;
    this._state = cancelComposition(this._state);
    if (this._beforeContent !== null) {
      manager.updateFootnoteContent(footnoteId, this._beforeContent, this._beforeParagraphs, false);
      this._beforeContent = null;
      this._beforeParagraphs = undefined;
    }
    manager.moveNoteCaret(startOffset, null);
    this._deps.syncTextareaFromNote();
    this._underline.clear();
    this._deps.notifyTextChange();
    manager._notifyNoteCursorMove(footnoteId);
  }

  /** blur·visibilitychange 공통 확정 — textarea에 조합 텍스트를 반영한 뒤 확정한다. */
  finalize(): void {
    if (!this._state.composing) return;
    const textarea = this._deps.textarea();
    if (textarea !== null) {
      const plain = this._deps.plainText();
      textarea.value = plain.slice(0, this._state.startOffset)
        + this._state.data
        + plain.slice(this._state.startOffset + this._state.data.length);
    }
    this.end();
  }

  /** 조합 범위의 라인별 1px 밑줄을 다시 그린다. */
  paintUnderline(): void {
    if (!this._deps.hasHost() || !this._state.composing || this._state.data.length === 0) {
      this._underline.clear();
      return;
    }
    const start = this._state.startOffset;
    this._underline.paint(this._deps.footnoteId, start, this._state.data.length, this._deps.insertionColor(start));
  }

  /** 조합 밑줄을 제거한다. */
  clearUnderline(): void {
    this._underline.clear();
  }
}
