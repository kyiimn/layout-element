import { createClickCounter, type ClickCounter, type CursorBias, type SurfaceHit } from "../core";
import type { EditManager } from "../edit-manager";

/** 각주 포인터(드래그·다중 클릭) 처리가 표면에서 요구하는 훅. */
export type NotePointerDeps = {
  manager: EditManager;
  footnoteId: string;
  hitTest(point: { x: number; y: number }): SurfaceHit | null;
  typingBoundaryBias(offset: number): CursorBias;
  wordRangeAt(offset: number): { start: number; end: number } | null;
  paragraphRangeAt(offset: number): { start: number; end: number } | null;
  syncTextareaFromNote: () => void;
  updateOverlays: () => void;
};

/**
 * 각주 포인터 선택 — 밴드 라우팅(mousedown/click)이 위임하는 드래그 앵커·
 * 클릭 카운터·다중 클릭 선택을 소유한다. 본문 표면의 `core/mouse-selection`
 * 클릭 카운터를 같은 코어로 소비한다.
 */
export class NotePointerController {
  private _dragAnchor: number | null = null;
  private _wasDragged = false;
  private readonly _clickCounter: ClickCounter = createClickCounter(300);

  /**
   * @param deps - 매니저·히트·선택 기하 콜백
   * @throws 없음
   */
  constructor(private readonly _deps: NotePointerDeps) {}

  private readonly _handleDragMove = (ev: MouseEvent): void => {
    if (this._dragAnchor === null) return;
    const hit = this._deps.hitTest({ x: ev.clientX, y: ev.clientY });
    if (hit === null) return;
    if (hit.offset !== this._dragAnchor) this._wasDragged = true;
    this._deps.manager.moveNoteCaret(hit.offset, {
      start: Math.min(this._dragAnchor, hit.offset),
      end: Math.max(this._dragAnchor, hit.offset),
    });
    this._deps.syncTextareaFromNote();
    this._deps.updateOverlays();
  };

  private readonly _handleDragUp = (): void => {
    this._dragAnchor = null;
    document.removeEventListener("mousemove", this._handleDragMove);
    document.removeEventListener("mouseup", this._handleDragUp);
    const focused = this._deps.manager.focusedNote;
    if (focused !== null && focused.footnoteId === this._deps.footnoteId) {
      this._deps.manager.moveNoteCaret(
        focused.noteOffset,
        focused.selection,
        this._deps.typingBoundaryBias(focused.noteOffset),
      );
      this._deps.manager._notifyNoteCursorMove(this._deps.footnoteId);
      this._deps.updateOverlays();
    }
  };

  /**
   * @param shift - Shift 확장 여부
   * @param prevSelection - 클릭 전 선택(Shift 확장 앵커)
   * @throws 없음
   */
  beginDrag(shift: boolean, prevSelection: { start: number; end: number } | null): void {
    const focused = this._deps.manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._deps.footnoteId) return;
    this._dragAnchor = focused.noteOffset;
    this._wasDragged = false;
    if (shift && prevSelection !== null && prevSelection !== undefined) {
      const target = focused.noteOffset;
      const anchor = prevSelection.start;
      this._deps.manager.moveNoteCaret(target, {
        start: Math.min(anchor, target),
        end: Math.max(anchor, target),
      });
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
  handleClick(x?: number, y?: number): void {
    if (this._wasDragged) {
      this._wasDragged = false;
      return;
    }
    const count = this._clickCounter.record(x, y);
    const focused = this._deps.manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._deps.footnoteId) return;
    const offset = focused.noteOffset;
    if (count >= 3) {
      this._clickCounter.reset();
      const para = this._deps.paragraphRangeAt(offset);
      if (para !== null) this._deps.manager.moveNoteCaret(para.end, { start: para.start, end: para.end });
    } else if (count === 2) {
      const word = this._deps.wordRangeAt(offset);
      if (word !== null) this._deps.manager.moveNoteCaret(word.end, { start: word.start, end: word.end });
    }
    const clickFocused = this._deps.manager.focusedNote;
    if (clickFocused !== null && clickFocused.footnoteId === this._deps.footnoteId) {
      this._deps.manager.moveNoteCaret(
        clickFocused.noteOffset,
        clickFocused.selection,
        this._deps.typingBoundaryBias(clickFocused.noteOffset),
      );
      this._deps.manager._notifyNoteCursorMove(this._deps.footnoteId);
    }
    this._deps.syncTextareaFromNote();
    this._deps.updateOverlays();
  }

  /** 세션 종료 — 진행 중 드래그 리스너를 해제한다. */
  detach(): void {
    this._dragAnchor = null;
    document.removeEventListener("mousemove", this._handleDragMove);
    document.removeEventListener("mouseup", this._handleDragUp);
  }
}
