import {
  DOUBLE_CLICK_COUNT,
  MULTI_CLICK_INTERVAL_MS,
  TRIPLE_CLICK_COUNT,
  createClickCounter,
  createPointerDragBatcher,
  resolveShiftClickAnchor,
  type ClickCounter,
  type CursorBias,
  type PointerDragBatcher,
  type SurfaceHit,
} from "../core";
import type { EditManager } from "../edit-manager";
import { expandRangeOutsideAtomicTokens, runMapFromContent } from "../run-map";

/** 각주 포인터(드래그·다중 클릭) 처리가 표면에서 요구하는 훅. */
export type NotePointerDeps = {
  manager: EditManager;
  footnoteId: string;
  hitTest(point: { x: number; y: number }): SurfaceHit | null;
  hitTestClamped?(point: { x: number; y: number }): SurfaceHit | null;
  typingBoundaryBias(offset: number): CursorBias;
  wordRangeAt(offset: number): { start: number; end: number } | null;
  paragraphRangeAt(offset: number): { start: number; end: number } | null;
  syncTextareaFromNote: () => void;
  updateOverlays: () => void;
};

/**
 * 각주 포인터 선택 — 밴드 라우팅(mousedown/click)이 위임하는 드래그 앵커·
 * 클릭 카운터·다중 클릭 선택을 소유한다. 본문 표면의 `core/mouse-selection`
 * 클릭 카운터·드래그 배처·Shift 앵커 계산을 같은 코어로 소비한다.
 */
export class NotePointerController {
  private _dragAnchor: number | null = null;
  private _wasDragged = false;
  private _handledDoubleClickInClick = false;
  private _handledShiftInDrag = false;
  private _dragStarted = false;
  private readonly _dragBatcher: PointerDragBatcher;
  private readonly _clickCounter: ClickCounter = createClickCounter(MULTI_CLICK_INTERVAL_MS);

  /**
   * @param deps - 매니저·히트·선택 기하 콜백
   * @throws 없음
   */
  constructor(private readonly _deps: NotePointerDeps) {
    this._dragBatcher = createPointerDragBatcher(
      (x, y) => this._flushDragMoveAt(x, y),
      { scheduleFrame: (cb) => requestAnimationFrame(cb), cancelFrame: (id) => cancelAnimationFrame(id) },
    );
  }

  private _flushDragMoveAt(x: number, y: number): void {
    if (this._dragAnchor === null) return;
    const hit = this._deps.hitTestClamped
      ? this._deps.hitTestClamped({ x, y })
      : this._deps.hitTest({ x, y });
    if (hit === null) return;
    if (hit.offset !== this._dragAnchor) {
      if (!this._dragStarted) {
        this._dragStarted = true;
        this._deps.manager._releaseNotePending();
        this._deps.manager._notifyNoteSelectionStart(this._deps.footnoteId);
      }
      this._wasDragged = true;
    }
    const selection =
      this._dragAnchor === hit.offset
        ? null
        : this._expandNoteSelection(this._dragAnchor, hit.offset);
    const focusOffset = selection === null
      ? hit.offset
      : hit.offset >= this._dragAnchor
        ? selection.end
        : selection.start;
    this._deps.manager.moveNoteCaret(focusOffset, selection);
    this._deps.syncTextareaFromNote();
    this._deps.updateOverlays();
  }

  /**
   * 드래그 선택 범위를 원자 토큰 경계로 확장한다 — 본문 드래그와 동일한 S-MECH 규칙.
   *
   * @param a - 드래그 앵커 오프셋
   * @param b - 드래그 포커스 오프셋
   * @returns 확장된 `{ start, end }` (정규화된 범위)
   */
  private _expandNoteSelection(a: number, b: number): { start: number; end: number } {
    const note = this._deps.manager.readFootnote(this._deps.footnoteId);
    if (note === undefined) {
      return { start: Math.min(a, b), end: Math.max(a, b) };
    }
    const runMap = runMapFromContent(note.content);
    return expandRangeOutsideAtomicTokens(runMap, Math.min(a, b), Math.max(a, b));
  }

  private readonly _handleDragMove = (ev: MouseEvent): void => {
    if (this._dragAnchor === null) return;
    this._dragBatcher.schedule(ev.clientX, ev.clientY);
  };

  private readonly _handleDragUp = (): void => {
    this._dragBatcher.flush();
    const hadDragSelection = this._dragStarted;
    this._dragAnchor = null;
    this._dragStarted = false;
    document.removeEventListener("mousemove", this._handleDragMove);
    document.removeEventListener("mouseup", this._handleDragUp);
    if (this._wasDragged) {
      this._deps.manager._suppressLayoutClick();
    }
    const focused = this._deps.manager.focusedNote;
    if (focused !== null && focused.footnoteId === this._deps.footnoteId) {
      this._deps.manager.moveNoteCaret(
        focused.noteOffset,
        focused.selection,
        this._deps.typingBoundaryBias(focused.noteOffset),
      );
      if (hadDragSelection) {
        this._deps.manager._notifyNoteSelectionEnd(this._deps.footnoteId);
        this._deps.manager._notifyNoteStyleChange();
        this._deps.manager._notifyNoteCursorMove(this._deps.footnoteId);
      }
      this._deps.updateOverlays();
    }
  };

  /**
   * @param shift - Shift 확장 여부
   * @param prevSelection - 클릭 전 선택(Shift 확장 앵커)
   * @param prevOffset - 클릭 전 커서 오프셋(선택 없이 Shift+Click 시 앵커)
   * @throws 없음
   */
  beginDrag(
    shift: boolean,
    prevSelection: { start: number; end: number } | null,
    prevOffset?: number | null,
  ): void {
    const focused = this._deps.manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._deps.footnoteId) return;
    const anchor = shift
      ? resolveShiftClickAnchor(prevSelection, prevOffset, focused.noteOffset)
      : focused.noteOffset;
    this._dragAnchor = anchor;
    this._wasDragged = false;
    this._dragStarted = false;
    this._handledDoubleClickInClick = false;
    this._handledShiftInDrag = false;
    if (shift && (prevSelection !== null && prevSelection !== undefined || (prevOffset !== undefined && prevOffset !== null))) {
      this._handledShiftInDrag = true;
      this._deps.manager._releaseNotePending();
      const target = focused.noteOffset;
      const selection =
        anchor === target
          ? null
          : this._expandNoteSelection(anchor, target);
      const focusTarget = selection === null
        ? target
        : target >= anchor
          ? selection.end
          : selection.start;
      if (selection !== null) {
        this._deps.manager._notifyNoteSelectionStart(this._deps.footnoteId);
      }
      this._deps.manager.moveNoteCaret(focusTarget, selection);
      if (selection !== null) {
        this._deps.manager._notifyNoteSelectionEnd(this._deps.footnoteId);
      }
      this._deps.manager._notifyNoteStyleChange();
      this._deps.manager._notifyNoteCursorMove(this._deps.footnoteId);
      this._deps.syncTextareaFromNote();
      this._deps.updateOverlays();
    }
    document.addEventListener("mousemove", this._handleDragMove);
    document.addEventListener("mouseup", this._handleDragUp);
  }

  /**
   * 밴드 라우팅(click) — 클릭 카운트에 따른 단어·문단 선택과 행 소유권 확정.
   *
   * @param x - 클라이언트 좌표 X(다중 클릭 위치 판정 — 결여 시 창 전용 판정)
   * @param y - 클라이언트 좌표 Y
   * @throws 없음
   */
  handleClick(x?: number, y?: number, shiftKey?: boolean): void {
    if (this._wasDragged) {
      this._wasDragged = false;
      this._handledShiftInDrag = false;
      return;
    }
    if (this._handledShiftInDrag && shiftKey === true) {
      this._handledShiftInDrag = false;
      return;
    }
    this._handledShiftInDrag = false;
    if (shiftKey === true) return;
    const count = this._clickCounter.record(x, y);
    const focused = this._deps.manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._deps.footnoteId) return;
    const offset = focused.noteOffset;
    if (count >= TRIPLE_CLICK_COUNT) {
      this._clickCounter.reset();
      const para = this._deps.paragraphRangeAt(offset);
      if (para !== null) {
        this._deps.manager._releaseNotePending();
        this._deps.manager._notifyNoteSelectionStart(this._deps.footnoteId);
        this._deps.manager.moveNoteCaret(para.end, { start: para.start, end: para.end });
        this._deps.manager._notifyNoteSelectionEnd(this._deps.footnoteId);
      }
    } else if (count === DOUBLE_CLICK_COUNT) {
      const rawWord = this._deps.wordRangeAt(offset);
      if (rawWord !== null) {
        const word = this._expandNoteSelection(rawWord.start, rawWord.end);
        if (word.end > word.start) {
          this._handledDoubleClickInClick = true;
          this._deps.manager._releaseNotePending();
          this._deps.manager._notifyNoteSelectionStart(this._deps.footnoteId);
          this._deps.manager.moveNoteCaret(word.end, { start: word.start, end: word.end });
          this._deps.manager._notifyNoteSelectionEnd(this._deps.footnoteId);
        }
      }
    }
    const clickFocused = this._deps.manager.focusedNote;
    if (clickFocused !== null && clickFocused.footnoteId === this._deps.footnoteId) {
      this._deps.manager.moveNoteCaret(
        clickFocused.noteOffset,
        clickFocused.selection,
        this._deps.typingBoundaryBias(clickFocused.noteOffset),
      );
      this._deps.manager._notifyNoteStyleChange();
      this._deps.manager._notifyNoteCursorMove(this._deps.footnoteId);
    }
    this._deps.syncTextareaFromNote();
    this._deps.updateOverlays();
  }

  /**
   * 네이티브 dblclick 이벤트 진입 — `click` 경로에서 이미 처리된 경우 중복을 건너뛴다.
   *
   * @throws 없음
   */
  handleDoubleClick(): void {
    if (this._handledDoubleClickInClick) {
      this._handledDoubleClickInClick = false;
      return;
    }
    const focused = this._deps.manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._deps.footnoteId) return;
    const rawWord = this._deps.wordRangeAt(focused.noteOffset);
    if (rawWord === null) return;
    const word = this._expandNoteSelection(rawWord.start, rawWord.end);
    if (word.end <= word.start) return;
    this._deps.manager._releaseNotePending();
    this._deps.manager._notifyNoteSelectionStart(this._deps.footnoteId);
    this._deps.manager.moveNoteCaret(
      word.end,
      { start: word.start, end: word.end },
      this._deps.typingBoundaryBias(word.end),
    );
    this._deps.manager._notifyNoteSelectionEnd(this._deps.footnoteId);
    this._deps.manager._notifyNoteStyleChange();
    this._deps.manager._notifyNoteCursorMove(this._deps.footnoteId);
    this._deps.syncTextareaFromNote();
    this._deps.updateOverlays();
  }

  /** 세션 종료 — 진행 중 드래그 리스너를 해제한다. */
  detach(): void {
    this._dragBatcher.cancel();
    this._dragAnchor = null;
    this._dragStarted = false;
    this._wasDragged = false;
    this._handledDoubleClickInClick = false;
    this._handledShiftInDrag = false;
    document.removeEventListener("mousemove", this._handleDragMove);
    document.removeEventListener("mouseup", this._handleDragUp);
  }
}
