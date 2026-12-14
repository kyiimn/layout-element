import { deleteRangeFromRunMap, inlineToPlain, runMapFromContent, snapOffsetOutsideAtomicToken, type RunEntry } from "../run-map";
import { replaceTextInRange } from "../find-replace";
import { createCompositionUnderlinePainter, type CompositionUnderlinePainter } from "./composition-underline";
import type { NoteTextSurface } from "./note-text-surface";
import type { EditManager } from "../edit-manager";
import type { CursorBias, TextInputSession } from "../core";
import type { NoteItemData, ParagraphBlockStyle, TextInlineStyle } from "@/types";

/** 각주 IME 조합이 컨트롤러에서 요구하는 훅 — 조합 상태는 공유 세션이 소유한다. */
export type NoteCompositionDeps = {
  manager: EditManager;
  footnoteId: string;
  /** 조합 상태 + textarea 소유권/보류 정책을 소유하는 공유 입력 세션. */
  session: TextInputSession;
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
  pendingStyle?: () => Partial<TextInlineStyle> | undefined;
};

/**
 * 각주 IME 조합 수명 — 시작·갱신·확정·취소와 조합 밑줄 오버레이를 소유한다.
 *
 * 조합 **상태**는 공유 `TextInputSession`이 소유한다(S-MECH — 본문 표면과 같은
 * 세션). 이 컨트롤러는 각주 표면 고유의 기록·커밋·밑줄·정리를 수행하고, 조합
 * 종료·취소마다 세션의 보류 큐를 어댑터 계약 순서에 맞춰 비운다:
 * - 확정: 엔진 커밋·diff 이후 `flush("composition-end")`(§4.5)
 * - 취소: 엔진 원상 복원 이후 `flush("composition-cancel")`
 *
 * 조합 중에는 엔진 기록만 하고 `textChange`는 확정/취소가 1회 발행한다(본문 표면과
 * 동일 계약). 취소는 조합 시작 스냅샷으로 원상 복원한다.
 */
export class NoteCompositionController {
  private _beforeContent: NoteItemData["content"] | null = null;
  private _beforeParagraphs: ParagraphBlockStyle[] | undefined;
  private _pendingPrune: { prevRuns: RunEntry[]; delStart: number; delEnd: number } | null = null;
  private readonly _underline: CompositionUnderlinePainter;

  /**
   * @param deps - 세션·매니저·커밋·오버레이 콜백
   * @param surface - 조합 밑줄이 소비할 glyph 기하 표면
   * @throws 없음
   */
  constructor(
    private readonly _deps: NoteCompositionDeps,
    surface: NoteTextSurface,
  ) {
    this._underline = createCompositionUnderlinePainter(surface);
  }

  /** 조합 중인가 — 공유 세션의 상태를 위임한다. */
  get isComposing(): boolean {
    return this._deps.session.isComposing;
  }

  /** 조합 시작 note 오프셋 — 공유 세션의 상태를 위임한다. */
  get startOffset(): number {
    return this._deps.session.compositionStartOffset;
  }

  /** 현재 조합 데이터 길이 — 공유 세션의 상태를 위임한다. */
  get dataLength(): number {
    return this._deps.session.compositionData.length;
  }

  /** 조합 시작 — 선택 구간은 조합 텍스트로 대체된다. */
  start(): void {
    const { manager, footnoteId, session } = this._deps;
    const focused = manager.focusedNote;
    if (focused === null || focused.footnoteId !== footnoteId) return;
    const note = manager.readFootnote(footnoteId);
    if (note === undefined) return;
    let startOffset = focused.noteOffset;
    // 조합 시작 스냅샷은 선택 삭제 **이전** 내용이어야 한다 — 취소(compositioncancel)가
    // 조합 텍스트뿐 아니라 선택까지 복원하게 한다. 선택 삭제 후 스냅샷을 남기면 취소가
    // 선택 구간을 영구 삭제한다(선택 위 조합 → 취소 시 선택 소실 결함).
    this._beforeContent = note.content;
    this._beforeParagraphs = note.paragraphs;
    if (focused.selection !== null && focused.selection !== undefined) {
      const plain = inlineToPlain(note.content).text;
      const selStart = Math.max(0, Math.min(focused.selection.start, focused.selection.end, plain.length));
      const selEnd = Math.max(0, Math.min(Math.max(focused.selection.start, focused.selection.end), plain.length));
      if (selStart < selEnd) {
        const prevRuns = runMapFromContent(note.content);
        const { adjustedDelStart, adjustedDelEnd } = deleteRangeFromRunMap(
          prevRuns,
          selStart,
          selEnd,
        );
        const result = replaceTextInRange(note.content, note.paragraphs, plain, adjustedDelStart, adjustedDelEnd, "");
        manager.updateFootnoteContent(
          footnoteId,
          result.content,
          result.paragraphs ?? (note.paragraphs !== undefined ? [] : undefined),
          false,
        );
        this._pendingPrune = adjustedDelStart < adjustedDelEnd
          ? { prevRuns, delStart: adjustedDelStart, delEnd: adjustedDelEnd }
          : null;
        startOffset = adjustedDelStart;
        manager.moveNoteCaret(startOffset, null);
        // 조합 시작 전 — 세션이 아직 조합 중이 아니므로 즉시 동기가 허용된다.
        this._deps.syncTextareaFromNote();
        this._deps.updateOverlays();
      } else {
        const snapped = snapOffsetOutsideAtomicToken(runMapFromContent(note.content), startOffset);
        if (snapped !== startOffset) {
          startOffset = snapped;
          manager.moveNoteCaret(startOffset, null);
        }
      }
    } else {
      const snapped = snapOffsetOutsideAtomicToken(runMapFromContent(note.content), startOffset);
      if (snapped !== startOffset) {
        startOffset = snapped;
        manager.moveNoteCaret(startOffset, null);
      }
    }
    session.beginComposition(startOffset);
  }

  /**
   * @param ev - compositionupdate 이벤트
   * @throws 없음
   */
  update(ev: CompositionEvent): void {
    const { session, manager, footnoteId } = this._deps;
    if (!session.isComposing) return;
    const data = ev.data ?? "";
    const start = session.compositionStartOffset;
    const prevLen = session.compositionData.length;
    const note = manager.readFootnote(footnoteId);
    if (note === undefined) return;
    const plain = inlineToPlain(note.content).text;
    const result = replaceTextInRange(
      note.content,
      note.paragraphs,
      plain,
      start,
      start + prevLen,
      data,
      this._deps.pendingStyle?.(),
    );
    // 순서 계약(§5 WU-1.4.3): 세션 조합 데이터 → 논리 커서 → 엔진 기록.
    // updateFootnoteContent가 갱신 전 커서로 동기 sync하는 일은 세션 보류가
    // 막으며, 논리 상태는 기록에 앞서 정확해야 한다.
    session.updateComposition(data);
    const compositionCaret = start + data.length;
    manager.moveNoteCaret(compositionCaret, null);
    manager.updateFootnoteContent(
      footnoteId,
      result.content,
      result.paragraphs ?? (note.paragraphs !== undefined ? [] : undefined),
      false,
    );
    // 배치(엔진 기록)가 반영된 뒤 행 소유권 bias를 재확정한다 — 갱신 전 기하의
    // bias로 커서 주차하면 조합 끝이 줄 경계일 때 캐럿 행이 어긋난다.
    manager.moveNoteCaret(compositionCaret, null, this._deps.typingBoundaryBias(compositionCaret));
    manager._notifyNoteStyleChange();
    manager._notifyNoteCursorMove(footnoteId);
    this._deps.mountInOwnedFrame();
    this._deps.updateOverlays();
    this.paintUnderline();
  }

  /**
   * 조합 확정 — 엔진 커밋과 `textChange` 1회를 보장하고 세션 보류 큐를 비운다.
   *
   * @throws 없음
   */
  end(): void {
    const { session, manager } = this._deps;
    session.endComposition();
    this._beforeContent = null;
    this._beforeParagraphs = undefined;
    const pendingPrune = this._pendingPrune;
    this._pendingPrune = null;
    const textarea = this._deps.textarea();
    if (textarea !== null) {
      const diffExists = textarea.value !== this._deps.plainText();
      this._deps.commitInput();
      if (pendingPrune !== null) {
        manager._pruneOrphanedNoteTokens(pendingPrune.prevRuns, pendingPrune.delStart, pendingPrune.delEnd);
      }
      if (!diffExists) this._deps.notifyTextChange();
      manager._notifyNoteStyleChange();
    } else if (pendingPrune !== null) {
      manager._pruneOrphanedNoteTokens(pendingPrune.prevRuns, pendingPrune.delStart, pendingPrune.delEnd);
    }
    this._underline.clear();
    // 어댑터 계약 순서 — window diff(엔진 커밋) 이후에 보류 textarea sync 1회.
    session.flush("composition-end");
  }

  /**
   * 조합 취소 — 시작 스냅샷으로 원상 복원하고 `textChange` 1회를 발행한다.
   *
   * @throws 없음
   */
  cancel(): void {
    const { manager, footnoteId, session } = this._deps;
    const startOffset = session.compositionStartOffset;
    this._pendingPrune = null;
    session.cancelComposition();
    if (this._beforeContent !== null) {
      manager.updateFootnoteContent(
        footnoteId,
        this._beforeContent,
        this._beforeParagraphs ?? [],
        false,
      );
      this._beforeContent = null;
      this._beforeParagraphs = undefined;
    }
    manager.moveNoteCaret(startOffset, null);
    // 엔진 복원 이후 즉시 동기 — 세션이 이미 취소 상태이므로 직접 쓰기가 허용된다(§4.5).
    this._deps.syncTextareaFromNote();
    this._underline.clear();
    this._deps.notifyTextChange();
    manager._notifyNoteCursorMove(footnoteId);
    session.flush("composition-cancel");
  }

  /** blur·visibilitychange 공통 확정 — 미커밋 textarea 내용을 보존한 채 확정한다. */
  finalize(): void {
    const { session } = this._deps;
    if (!session.isComposing) return;
    const textarea = this._deps.textarea();
    if (textarea !== null) {
      // 의도적 예외(§4.5): blur/visibility에서는 조합 종료를 위해 네이티브 IME가
      // 소유한 textarea.value를 보존하고, 합성 테스트 등 미갱신 시에만 보정한다.
      const beforePlain = this._beforeContent !== null ? inlineToPlain(this._beforeContent).text : null;
      const startOffset = session.compositionStartOffset;
      const taComposed = beforePlain !== null
        ? Math.max(0, textarea.value.length - beforePlain.length)
        : session.compositionData.length;
      const resolvedLen = Math.max(session.compositionData.length, taComposed);
      if (beforePlain !== null && textarea.value === beforePlain && session.compositionData.length > 0) {
        textarea.value = beforePlain.slice(0, startOffset)
          + session.compositionData
          + beforePlain.slice(startOffset);
      }
      const caretOffset = Math.min(textarea.value.length, startOffset + resolvedLen);
      textarea.setSelectionRange(caretOffset, caretOffset);
    }
    this.end();
  }

  /** 조합 범위의 라인별 1px 밑줄을 다시 그린다. */
  paintUnderline(): void {
    const { session } = this._deps;
    if (!this._deps.hasHost() || !session.isComposing || session.compositionData.length === 0) {
      this._underline.clear();
      return;
    }
    const start = session.compositionStartOffset;
    this._underline.paint(this._deps.footnoteId, start, session.compositionData.length, this._deps.insertionColor(start));
  }

  /** 조합 밑줄을 제거한다. */
  clearUnderline(): void {
    this._underline.clear();
  }
}
