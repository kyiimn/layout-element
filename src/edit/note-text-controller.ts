import { RIGHT_INDENT_TAB_CHAR, Z_INDEX_NOTE_CURSOR } from "@/constants";
import type { InheritStyle } from "@/types";
import { resolveTextDecorationPaint } from "@/engine";
import { resolveCssColorName, resolveCaretCssColor } from "@/utils";
import {
  deleteRangeFromRunMap,
  inlineToPlain,
  isOffsetInsideAtomicToken,
  runMapFromContent,
  snapOffsetOutsideAtomicToken,
} from "./run-map";
import {
  bindClipboardDomListeners,
  createHiddenEditTextarea,
  copyTextWithExecCommandFallback,
  createNavigatorClipboardWriter,
  isDocumentHiddenNow,
} from "./hidden-textarea";
import { replaceTextInRange } from "./find-replace";
import {
  applyStyleShortcutCommand,
  copySelection,
  cutSelection,
  executeClipboardAction,
  findOwningHost,
  parseStyleShortcut,
  pastePlainText,
  resolvePlainPasteRange,
  resolveDeleteKeyAction,
  resolveEffectiveBlockListStyle,
  resolveEnterAction,
  type CommitReason,
  type CursorBias,
  type CursorRect,
  type EditableNavigationKey,
  type EditableTextSurface,
  type LogicalLine,
  type ParagraphStyleQueryResult,
  type SelectionRect,
  type StyleQueryResult,
  type SurfaceHit,
  type SurfaceHost,
  type TextRange,
  type ViewportPoint,
  createTextInputSession,
  finalizeOnBlur,
  finalizeOnVisibilityHidden,
  guardCompositionInput,
  isCursorNavigationKey,
  routeEditableKeyDown,
  type EditableClipboardAction,
  type EditableDeleteKey,
  type EditableKeyEvent,
  type KeyRouting,
} from "./core";
import {
  paintCursor,
  NotePointerController,
  NoteCompositionController,
  createNoteTextSurface,
  handleNoteNavigation,
  type NoteTextSurface,
} from "./note";
import { LayoutCursorElement, LayoutSelectionElement } from "@/components";
import type { NoteBlockCoverage, EditManager, NoteEditHost } from "./edit-manager";
import type { NoteContentSpliceOptions } from "./note-content-splice";
import type { ParagraphStyle, TextInlineStyle } from "@/types/style";

/** 넓혀진 노트 편집 호스트 — 텍스트 프레임(스토리 채널) 또는 표(조각 스트림 채널). */
type HostElement = NoteEditHost;

/**
 * 노트 본문 인컨텍스트 편집 세션 — `EditManager` 단일 소유 (`_noteEditSession`).
 *
 * 포커스된 노트 블록 위에 투명 textarea(입력·IME 캡처)와 엔진 glyph 기하를
 * 소비하는 커서/선택 오버레이를 올린다. 커밋은 평문 단일 축(`noteOffset`)의
 * `EditManager.setNoteBodyText`(`spliceNoteContent` + `updateFootnoteContent`,
 * 1 Undo·런 보존)을 거친다.
 *
 * 분할 노트(carryOver) 지원 — 커서가 다른 커버리지(컬럼/프레임 체인 이월 블록)로
 * 넘어가면 textarea·커서 오버레이를 그 커버리지의 텍스처 프레임 shadow root로
 * 이관한다(재호스트). 기하는 매 렌더 재산출을 소비만 한다(캐시 금지).
 */
export class NoteTextController implements EditableTextSurface {
  private readonly _manager: EditManager;
  private readonly _footnoteId: string;
  private readonly _surface: NoteTextSurface;
  private readonly _ime: NoteCompositionController;
  private readonly _pointer: NotePointerController;
  /** 공유 입력 세션 — 조합 중 textarea 소유권·보류 sync를 단일 소스로 소유한다. */
  private readonly _textInput = createTextInputSession();
  /** 공유 keydown 라우터 훅 묶음 — 판정·순서는 코어, 실행은 각주 표면이 소유한다. */
  private readonly _keyRouting: KeyRouting;

  private _hostFrame: HostElement | null = null;
  private _textarea: HTMLTextAreaElement | null = null;
  private _caretEl: LayoutCursorElement | null = null;
  private _selectionEls: LayoutSelectionElement[] = [];
  private _unbindClipboardListeners: (() => void) | null = null;
  private _destroyed = false;

  /**
   * input 핸들러의 isComposing 가드 — 본문 `_onInput`(`:2188`)의 동일 계약.
   * IME 조합 중 트리거된 input 이벤트를 무시합니다(브라우저에 따라 조합 중
   * input이 선행할 수 있음). 조합 판정은 공유 세션 단일 소스다.
   */
  private readonly _handleInputWithEvent = (ev: Event): void => {
    if (guardCompositionInput(this._textInput, ev as InputEvent)) return;
    this._handleInput();
  };

  private readonly _handleInput = (): void => {
    const textarea = this._textarea;
    if (textarea === null) return;
    // 개행 수 비교로 Enter 바인딩을 판정한다 — Enter의 캐럿은 새 라인 소속('start')이라
    // 타이핑 전용 boundary bias resolver를 적용하지 않는다(본문 Enter `:1309-1311` 대응).
    // keydown Enter 인터셉트(`_handleKeydown`)가 1차 경로이고, 이것은 네이티브 개행
    // (Shift+Enter·브라우저 조합 확정)이 input으로 도달하는 경우의 안전망이다.
    const prevPlain = this._notePlainText();
    const prevSel = this._normalizeNoteSelection(
      this._manager.focusedNote?.selection,
      prevPlain.length,
    );
    const focusedNow = this._manager.focusedNote;
    if (prevSel === null && focusedNow !== null && focusedNow.footnoteId === this._footnoteId) {
      const note = this._manager.readFootnote(this._footnoteId);
      if (note !== undefined) {
        const runMap = runMapFromContent(note.content);
        if (isOffsetInsideAtomicToken(runMap, focusedNow.noteOffset)) {
          const snapped = snapOffsetOutsideAtomicToken(runMap, focusedNow.noteOffset);
          this._manager.moveNoteCaret(snapped, null);
          this._syncAfterNoteEdit({ mount: false, notifyStyle: false });
          return;
        }
      }
    }
    const caretOffset = textarea.selectionStart;
    this._commit(
      textarea.value,
      caretOffset,
      ...(prevSel !== null ? [{ replaceRange: prevSel }] : []),
    );
    const focused = this._manager.focusedNote;
    if (focused !== null && focused.footnoteId === this._footnoteId) {
      const committedPlain = this._notePlainText();
      const prevNl = (prevPlain.match(/\r\n|\r|\n/g) ?? []).length;
      const newNl = (committedPlain.match(/\r\n|\r|\n/g) ?? []).length;
      const nextOffset = committedPlain !== prevPlain ? focused.noteOffset : Math.max(0, caretOffset);
      const nextSelection = committedPlain !== prevPlain ? focused.selection : null;
      if (newNl > prevNl) {
        this._manager.moveNoteCaret(nextOffset, nextSelection, "start");
      } else {
        // 커밋이 갱신한 기하로 행 소유권 1회 확정(타이핑 경계 bias) — 캐럿이 방금
        // 입력한 글자의 행을 따라간다(본문 `postRender` 재확정과 동등 — 각주 커밋은
        // 동기 완결이라 1단계 판정이다).
        this._manager.moveNoteCaret(
          nextOffset,
          nextSelection,
          this._typingBoundaryBias(nextOffset),
        );
      }
    }
    this._syncAfterNoteEdit({ mount: true, notifyStyle: false });
  };

  /** 밴드 라우팅(mousedown)이 위임 — 드래그 앵커를 설정하고 문서 리스너를 부착한다. */
  beginNoteDrag(
    shift: boolean,
    prevSelection: { start: number; end: number } | null,
    prevOffset?: number | null,
  ): void {
    if (!this._textInput.canWriteTextarea) return;
    this._pointer.beginDrag(shift, prevSelection, prevOffset);
  }

  /**
   * 밴드 라우팅(click)이 위임 — 클릭 카운트에 따른 단어·문단 선택.
   *
   * @param x - 클라이언트 좌표 X(다중 클릭 위치 판정 — 결여 시 창 전용 판정)
   * @param y - 클라이언트 좌표 Y
   * @throws 없음
   */
  handleNoteClick(x?: number, y?: number, shiftKey?: boolean): void {
    if (!this._textInput.canWriteTextarea) return;
    this._pointer.handleClick(x, y, shiftKey);
  }

  /**
   * 밴드 라우팅(dblclick)이 위임 — 네이티브 dblclick 시 단어 선택.
   *
   * @throws 없음
   */
  handleNoteDoubleClick(): void {
    if (!this._textInput.canWriteTextarea) return;
    this._pointer.handleDoubleClick();
  }

  private readonly _handleCompositionStart = (): void => {
    this._ime.start();
  };

  private readonly _handleCompositionUpdate = (ev: CompositionEvent): void => {
    this._ime.update(ev);
  };

  private readonly _handleCompositionEnd = (): void => {
    this._ime.end();
  };

  private readonly _handleCompositionCancel = (): void => {
    this._ime.cancel();
  };

  private readonly _handleKeydown = (ev: KeyboardEvent): void => {
    routeEditableKeyDown(this._keyRouting, ev);
  };

  private readonly _handleKeyup = (ev: KeyboardEvent): void => {
    if (isCursorNavigationKey(ev.key)) {
      this._manager._notifyNoteCursorMove(this._footnoteId);
    }
  };

  private _normalizeNoteSelection(
    selection: { start: number; end: number } | null | undefined,
    maxLen?: number,
  ): { start: number; end: number } | null {
    if (selection === null || selection === undefined || selection.start === selection.end) return null;
    const rawStart = Math.min(selection.start, selection.end);
    const rawEnd = Math.max(selection.start, selection.end);
    const start = Math.max(0, rawStart);
    const end = maxLen !== undefined ? Math.min(maxLen, rawEnd) : rawEnd;
    return start < end ? { start, end } : null;
  }

  /**
   * Backspace/Delete — 본문 `_handleDeleteKey`와 공유 `resolveDeleteKeyAction`을 사용한다.
   *
   * 선택이 있으면 선택을 삭제하고, 없으면 커서 앞(Backspace)/뒤(Delete) 한 글자를
   * 삭제한다. 기록은 `updateFootnoteContent`(textChange 1회) 단일 경로를 쓴다.
   *
   * @param key - 삭제 의미 키(`backspace` = 커서 앞, `delete` = 커서 뒤)
   * @param ev - textarea keydown 이벤트
   * @returns 삭제를 소비했으면 true
   * @throws 없음 — 노트 미포커스·조합 중·경계면 false
   */
  private _handleDeleteKey(key: EditableDeleteKey, ev: EditableKeyEvent): boolean {
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return false;
    const note = this._manager.readFootnote(this._footnoteId);
    if (note === undefined) return false;
    const plain = inlineToPlain(note.content).text;
    const prevRuns = runMapFromContent(note.content);
    const normalizedSel = this._normalizeNoteSelection(focused.selection, plain.length);
    const { paragraphStyle: fnEffPara } = this._manager._noteFootnoteEffectiveStyles(this._footnoteId);
    const styles = this._manager._noteDocumentStyles();
    const action = resolveDeleteKeyAction({
      key,
      plain,
      offset: focused.noteOffset,
      selection: normalizedSel,
      prevRuns,
      resolveBlockListStyle: (blockIdx) =>
        resolveEffectiveBlockListStyle(fnEffPara, note.paragraphs?.[blockIdx], styles),
    });

    ev.preventDefault();
    ev.stopPropagation();

    if (action.kind === "noop") return true;
    if (action.kind === "listPatch") {
      const finalPatch = action.patch.action === "clear"
        ? { listStyle: { type: "none" } as const }
        : { listStyle: action.patch.listStyle };
      this._manager.applyNoteParagraphStyle(
        finalPatch,
        { start: action.blockStart, end: action.blockStart },
      );
      this._syncAfterNoteEdit({ mount: true, notifyStyle: true });
      return true;
    }

    const { adjustedDelStart, adjustedDelEnd } = action.kind === "selection"
      ? deleteRangeFromRunMap(prevRuns, action.start, action.end)
      : { adjustedDelStart: action.start, adjustedDelEnd: action.end };
    if (adjustedDelStart >= adjustedDelEnd) return true;

    const result = replaceTextInRange(
      note.content,
      note.paragraphs,
      plain,
      adjustedDelStart,
      adjustedDelEnd,
      "",
    );
    const committed = this._manager.updateFootnoteContent(
      this._footnoteId,
      result.content,
      result.paragraphs ?? (note.paragraphs !== undefined ? [] : undefined),
      false,
    );
    if (!committed) return true;
    this._manager._pruneOrphanedNoteTokens(prevRuns, adjustedDelStart, adjustedDelEnd);
    this._manager.moveNoteCaret(adjustedDelStart, null, "start");
    this._syncAfterNoteEdit({ mount: true, notifyStyle: true, notifyText: true });
    return true;
  }

  /**
   * Enter 개행 — 본문 `_onKeydown` Enter case(`text-edit-controller.ts:1273-1317`) 계약 이식.
   *
   * 1. selection이 있으면 삭제하고 커서를 시작 위치로 옮긴다(본문 replaceStart 계약).
   * 2. 캐럿이 **빈 블록**(blockRange.start === end)이고 그 블록에 listStyle이 있으면
   *    목록 스타일을 해제하고 종료한다(개행 삽입 없음 — 목록 탈출, 본문 `:1282-1287`).
   * 3. 커서가 블록 끝이면 `nextStyle` 체인을 해석해 새 블록의 스타일 이름으로 전달한다
   *    (본문 `_resolveNextStyleForEnter`·`spliceParagraphBlocks({nextStyleName})`).
   * 4. 캐럿은 개행 뒤(`offset + 1`)이며 새 라인 소속('start')이다.
   *
   * @throws 없음 — 노트 미포커스·조합 중이면 무동작
   */
  private _handleEnter(): void {
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return;
    if (!this._textInput.canWriteTextarea) return;
    const note = this._manager.readFootnote(this._footnoteId);
    if (note === undefined) return;

    const plainBefore = inlineToPlain(note.content).text;
    const normalizedSel = this._normalizeNoteSelection(focused.selection, plainBefore.length);
    const { paragraphStyle: fnEffPara } = this._manager._noteFootnoteEffectiveStyles(this._footnoteId);
    const styles = this._manager._noteDocumentStyles();
    const fallbackStyleName = this._manager._noteFallbackParagraphStyleName(this._footnoteId);
    const enterAction = resolveEnterAction({
      plain: plainBefore,
      offset: focused.noteOffset,
      selection: normalizedSel,
      blocks: note.paragraphs,
      effectiveParagraphStyle: fnEffPara,
      styles,
      ...(fallbackStyleName !== undefined && { fallbackStyleName }),
    });
    if (enterAction.kind === "exitList") {
      this._manager.applyNoteParagraphStyle(
        { listStyle: { type: "none" } },
        { start: enterAction.blockStart, end: enterAction.blockStart },
      );
      this._syncAfterNoteEdit({ mount: true, notifyStyle: true });
      return;
    }
    let { replaceStart, replaceEnd, nextStyleName } = enterAction;
    if (normalizedSel !== null) {
      const prevRuns = runMapFromContent(note.content);
      const { adjustedDelStart, adjustedDelEnd } = deleteRangeFromRunMap(prevRuns, replaceStart, replaceEnd);
      replaceStart = adjustedDelStart;
      replaceEnd = adjustedDelEnd;
    }
    this._manager.setNoteBodyText(
      `${plainBefore.slice(0, replaceStart)}\n${plainBefore.slice(replaceEnd)}`,
      replaceStart + 1,
      {
        ...(nextStyleName !== undefined && { nextStyleName }),
        ...(normalizedSel !== null && { replaceRange: { start: replaceStart, end: replaceEnd } }),
      },
    );
    this._syncAfterNoteEdit({ mount: true, notifyStyle: false });
  }

  /** Ctrl/Cmd+A/C/X — 전체선택·복사·잘라내기(본문 클립보드 코어와 같은 경로). */
  private _handleClipboardAction(action: EditableClipboardAction, ev: EditableKeyEvent): void {
    ev.preventDefault();
    ev.stopPropagation();
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return;

    const sel = this._normalizeNoteSelection(focused.selection);
    const start = sel !== null ? sel.start : focused.noteOffset;
    const end = sel !== null ? sel.end : focused.noteOffset;

    executeClipboardAction(
      this,
      action,
      start,
      end,
      () => {
        const length = this.length;
        this._manager.moveNoteCaret(length, { start: 0, end: length });
        this._manager._notifyNoteSelectionStart(this._footnoteId);
        this._manager._notifyNoteSelectionEnd(this._footnoteId);
        this._syncAfterNoteEdit({ mount: false, notifyStyle: true });
      },
      this._noteCopyFallback,
      createNavigatorClipboardWriter(),
    );
  }

  /** Enter / Shift+Enter keydown 훅 — 본문과 동일하게 개행·목록 탈출·nextStyle을 단일 처리한다. */
  private _handleEnterKey(ev: EditableKeyEvent): boolean {
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId || !this._textInput.canWriteTextarea) {
      return false;
    }
    ev.preventDefault();
    ev.stopPropagation();
    this._handleEnter();
    return true;
  }

  private _handleTabKey(ev: EditableKeyEvent): boolean {
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return false;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.shiftKey !== true) {
      this._manager.navigateByTab(false);
      return true;
    }
    const sel = this._normalizeNoteSelection(focused.selection);
    const start = sel !== null ? sel.start : focused.noteOffset;
    const end = sel !== null ? sel.end : focused.noteOffset;
    this.replaceRange(start, end, RIGHT_INDENT_TAB_CHAR, this._manager.pendingNextStyle);
    return true;
  }

  /** 서식 단축키 훅 — 코어 파서·명령 적용. */
  private _handleStyleShortcut(ev: EditableKeyEvent): boolean {
    const cmd = parseStyleShortcut(ev, this._manager.shortcutSteps);
    if (cmd === null) return false;
    const applied = applyStyleShortcutCommand(cmd, this._manager.noteStyleShortcutTarget);
    if (!applied) return false;
    ev.preventDefault();
    ev.stopPropagation();
    return true;
  }

  /**
   * navigator.clipboard.writeText 실패 시의 execCommand 복사 폴백 — 본문
   * `_copyWithFallback`과 동일 계약. textarea 값/선택 임시 치환 후
   * `execCommand("copy")`를 호출하고 원상 복구한다. jsdom 미구현 환경의 TypeError를
   * 방지하기 위해 `execCommand` 존재를 확인한다.
   */
  private readonly _noteCopyFallback = (text: string): void => {
    const textarea = this._textarea;
    if (textarea === null) return;
    copyTextWithExecCommandFallback(textarea, text);
  };

  private readonly _handleCopy = (ev: ClipboardEvent): void => {
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return;
    const sel = this._normalizeNoteSelection(focused.selection);
    if (sel === null || sel.start >= sel.end) return;
    ev.preventDefault();
    if (ev.clipboardData && typeof ev.clipboardData.setData === "function") {
      const text = this.getPlainText(sel.start, sel.end);
      if (text.length > 0) ev.clipboardData.setData("text/plain", text);
      return;
    }
    copySelection(this, sel.start, sel.end, this._noteCopyFallback, createNavigatorClipboardWriter());
  };

  private readonly _handleCut = (ev: ClipboardEvent): void => {
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return;
    const sel = this._normalizeNoteSelection(focused.selection);
    if (sel === null || sel.start >= sel.end) return;
    ev.preventDefault();
    if (ev.clipboardData && typeof ev.clipboardData.setData === "function") {
      const cutText = this.cutRange(sel.start, sel.end);
      if (cutText.length > 0) ev.clipboardData.setData("text/plain", cutText);
      return;
    }
    cutSelection(this, sel.start, sel.end, this._noteCopyFallback, createNavigatorClipboardWriter());
  };

  private readonly _handlePaste = (ev: ClipboardEvent): void => {
    ev.preventDefault();
    if (!this._textInput.canWriteTextarea) return;
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return;
    const raw = ev.clipboardData?.getData("text/plain") ?? "";
    const sel = this._normalizeNoteSelection(focused.selection);
    const resolved = resolvePlainPasteRange(
      raw,
      sel?.start ?? null,
      sel?.end ?? null,
      focused.noteOffset,
    );
    if (resolved === null) return;
    pastePlainText(this, resolved.start, resolved.end, resolved.text, this._manager.pendingNextStyle);
  };

  /** 외부(EditManager 등)에서 노트 본문을 갱신한 뒤 textarea·오버레이·이벤트를 동기화한다. */
  syncAfterExternalEdit(notifyText = false): void {
    this._syncAfterNoteEdit({ mount: true, notifyStyle: true, notifyText });
  }

  /** 편집·선택 변경 후 textarea, 프레임 마운트, 오버레이, 커서/스타일 이벤트를 일관 동기화한다. */
  private _syncAfterNoteEdit(options: { mount: boolean; notifyStyle: boolean; notifyText?: boolean }): void {
    this._syncTextareaFromNote();
    if (options.mount) {
      this._mountInOwnedFrame();
    }
    this._updateOverlays();
    if (options.notifyStyle) {
      this._manager._notifyNoteStyleChange();
    }
    if (options.notifyText) {
      this._manager.notifyNoteTextChange();
    }
    this._manager._notifyNoteCursorMove(this._footnoteId);
  }

  /** 커스텀 커서 내비게이션 — 본문 `text-navigation.ts`와 같은 bias 기반 경로(D3). */
  private _navigate(key: EditableNavigationKey, ev: EditableKeyEvent): boolean {
    return handleNoteNavigation(
      {
        manager: this._manager,
        footnoteId: this._footnoteId,
        surface: this._surface,
        plainText: () => this._notePlainText(),
        mountInOwnedFrame: () => this._mountInOwnedFrame(),
        syncTextareaFromNote: () => this._syncTextareaFromNote(),
        paintCaret: () => this._paintCaret(),
        paintSelection: () => this._paintSelection(),
      },
      key,
      ev,
    );
  }

  private readonly _handleFocus = (): void => {
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return;
    const hasSelection = this._normalizeNoteSelection(focused.selection) !== null;
    if (this._caretEl !== null) {
      this._caretEl.visible = !hasSelection;
    }
    this._paintCaret();
  };

  private readonly _handleBlur = (): void => {
    // 조합 중 blur — 조합 완료(textChange 1회 보장)와 flush 순서는 공유 key-policy가
    // 소유하고, 각주는 조합 종료(finalize) 훅만 제공한다.
    finalizeOnBlur(this._textInput, {
      onCompositionPending: () => this._finalizeComposition(),
      onCommit: () => false,
    });
    if (this._caretEl !== null) {
      this._caretEl.visible = false;
    }
  };

  /** 조합 중 visibilitychange — 공유 수명 훅으로 조합을 완료 처리한다. */
  private readonly _handleVisibility = (): void => {
    if (this._destroyed || !isDocumentHiddenNow()) return;
    finalizeOnVisibilityHidden(this._textInput, {
      onCompositionPending: () => this._finalizeComposition(),
      onCommit: () => false,
    });
  };

  /**
   * 조합 중 blur·visibilitychange 공통 확정 — 조합 텍스트를 textarea에 반영한 뒤
   * `_handleCompositionEnd`로 엔진 커밋과 textChange 1회 보장을 수행한다(본문
   * `_onBlur:1019-1023` — caret = startOffset + max(compositionLength, taComposed)).
   */
  private _finalizeComposition(): void {
    this._ime.finalize();
  }

  constructor(editManager: EditManager, footnoteId: string) {
    this._manager = editManager;
    this._footnoteId = footnoteId;
    this._surface = createNoteTextSurface({
      manager: editManager,
      footnoteId,
      coverageForOffset: (offset) => this._coverageForOffset(offset),
      plainText: () => this._notePlainText(),
    });
    this._ime = new NoteCompositionController(
      {
        manager: editManager,
        footnoteId,
        session: this._textInput,
        plainText: () => this._notePlainText(),
        textarea: () => this._textarea,
        typingBoundaryBias: (offset) => this._surface.typingBoundaryBias(offset),
        syncTextareaFromNote: () => this._syncTextareaFromNote(),
        updateOverlays: () => this._updateOverlays(),
        mountInOwnedFrame: () => this._mountInOwnedFrame(),
        commitInput: () => this._handleInput(),
        notifyTextChange: () => this._manager.notifyNoteTextChange(),
        hasHost: () => this._hostFrame !== null,
        insertionColor: (offset) => {
          const style = this.getInsertionStyle(offset);
          const declared = this._manager.currentStyle?.textStyle;
          const host = this._hostFrame as {
            model?: { inheritStyle?: Partial<InheritStyle> };
            inheritStyle?: Partial<InheritStyle>;
          } | null;
          const inherit = host?.model?.inheritStyle ?? host?.inheritStyle ?? {};
          const paint = resolveTextDecorationPaint(style, declared, inherit, "underline");
          return resolveCssColorName(paint.name, paint.tint);
        },
        pendingStyle: () => this._manager.pendingNextStyle,
      },
      this._surface,
    );
    this._pointer = new NotePointerController({
      manager: editManager,
      footnoteId,
      hitTest: (point) => this._surface.hitTest(point),
      hitTestClamped: (point) => this._surface.hitTestClamped(point),
      typingBoundaryBias: (offset) => this._surface.typingBoundaryBias(offset),
      wordRangeAt: (offset) => this._surface.wordRangeAt(offset),
      paragraphRangeAt: (offset) => this._surface.paragraphRangeAt(offset),
      syncTextareaFromNote: () => this._syncTextareaFromNote(),
      updateOverlays: () => this._updateOverlays(),
    });
    this._keyRouting = {
      session: this._textInput,
      onEscape: (event) => {
        event.preventDefault();
        event.stopPropagation();
        const focused = this._manager.focusedNote;
        if (focused !== null && focused.footnoteId === this._footnoteId && focused.selection !== null) {
          this._manager.moveNoteCaret(focused.noteOffset, null, focused.bias);
          this._manager._notifyNoteSelectionEnd(this._footnoteId);
          this._syncAfterNoteEdit({ mount: false, notifyStyle: true });
          return;
        }
        this._manager.blurNote();
      },
      onCompositionCancel: (event) => {
        event.preventDefault();
        event.stopPropagation();
        this._handleCompositionCancel();
      },
      parkCompositionSelection: (offset, event) => {
        event.preventDefault();
        event.stopPropagation();
        this._textarea?.setSelectionRange(offset, offset);
      },
      clipboard: (action, event) => this._handleClipboardAction(action, event),
      styleShortcut: (event) => this._handleStyleShortcut(event),
      navigate: (key, event) => {
        if (!this._navigate(key, event)) return false;
        event.preventDefault();
        event.stopPropagation();
        return true;
      },
      deleteKey: (key, event) => this._handleDeleteKey(key, event),
      enter: (event) => this._handleEnterKey(event),
      tab: (event) => this._handleTabKey(event),
    };
  }

  /** 이 컨트롤러가 편집 중인 각주 ID. */
  get footnoteId(): string {
    return this._footnoteId;
  }

  /** 커밋 DOM이 현재 장착된 텍스처 프레임 요소. 미마운트면 `null`. */
  get hostFrame(): HostElement | null {
    return this._hostFrame;
  }

  /** 오프셋을 소유하는 각주 블록 커버리지를 조회한다. */
  private _coverageForOffset(offset: number): NoteBlockCoverage | null {
    const coverages = this._manager.getNoteBlockCoverages(this._footnoteId);
    const spans = coverages.map((c) => ({ host: c, start: c.start, end: c.end }));
    return findOwningHost(spans, offset)?.host ?? null;
  }

  /** 현재 각주 본문의 평문을 반환한다. */
  private _notePlainText(): string {
    const note = this._manager.readFootnote(this._footnoteId);
    return note === undefined ? "" : inlineToPlain(note.content).text;
  }

  /** @inheritdoc */
  get id(): string {
    return this._footnoteId;
  }

  /** @inheritdoc */
  get length(): number {
    return this._surface.length;
  }

  /** @inheritdoc */
  getPlainText(start: number, end: number): string {
    return this._surface.getPlainText(start, end);
  }

  /** 지정 범위의 텍스트를 치환하고 캐럿·오버레이·이벤트를 본문과 동일 계약으로 동기화한다. */
  replaceRange(start: number, end: number, text: string, insertStyle?: Partial<TextInlineStyle>): void {
    const { adjStart, committed } = this._surface.replaceRangeResolved(start, end, text, insertStyle);
    if (!committed) return;
    const nextCaret = adjStart + text.length;
    const bias = text.includes("\n") ? "start" : this._typingBoundaryBias(nextCaret);
    this._manager.moveNoteCaret(nextCaret, null, bias);
    this._syncAfterNoteEdit({ mount: true, notifyStyle: true, notifyText: true });
  }

  /** @inheritdoc */
  cutRange(start: number, end: number): string {
    const text = this.getPlainText(start, end);
    this.replaceRange(start, end, "");
    return text;
  }

  /** @inheritdoc */
  getCursorRect(offset: number, bias: CursorBias): CursorRect | null {
    return this._surface.getCursorRect(offset, bias);
  }

  /** @inheritdoc */
  hitTest(point: ViewportPoint): SurfaceHit | null {
    return this._surface.hitTest(point);
  }

  /** @inheritdoc */
  getLineAt(offset: number): LogicalLine | null {
    return this._surface.getLineAt(offset);
  }

  /** @inheritdoc */
  getSelectionRects(start: number, end: number): SelectionRect[] {
    return this._surface.getSelectionRects(start, end);
  }

  /** @inheritdoc */
  getHosts(): readonly SurfaceHost[] {
    return this._surface.getHosts();
  }

  /** @inheritdoc */
  wordRangeAt(offset: number): TextRange | null {
    return this._surface.wordRangeAt(offset);
  }

  /** @inheritdoc */
  paragraphRangeAt(offset: number): TextRange | null {
    return this._surface.paragraphRangeAt(offset);
  }

  /** @inheritdoc */
  getInsertionStyle(offset: number): Partial<TextInlineStyle> {
    return this._surface.getInsertionStyle(offset);
  }

  /** @inheritdoc */
  getCommonStyle(start: number, end: number): StyleQueryResult {
    return this._surface.getCommonStyle(start, end);
  }

  /** @inheritdoc */
  getParagraphStyle(range: TextRange): ParagraphStyleQueryResult {
    return this._surface.getParagraphStyle(range);
  }

  /** @inheritdoc */
  applyParagraphStyle(range: TextRange, patch: Partial<ParagraphStyle>): void {
    this._surface.applyParagraphStyle(range, patch);
  }

  /** @inheritdoc */
  applyParagraphStyleName(range: TextRange, name: string | null): void {
    this._surface.applyParagraphStyleName(range, name);
  }

  /**
   * 확정 요청 — 무동작이다(A-2 동기 완결 계약).
   *
   * 각주 입력은 `input` 이벤트마다 `setNoteBodyText` → `engine.updateFootnoteBody`
   * 로 **동기 완결**된다(편집 직후 `extractData`·`printPostData` 읽기 계약이 유효해야
   * 함 — 계획 §12 DirtyPendingError 리스크). 본문 rAF 스케줄러로 지연·병합하면
   * 이 읽기 계약이 깨지므로 보류 입력 상태가 없고, 확정 요청에 소화할 것이 없다.
   */
  commit(_reason: CommitReason): void {}

  /**
   * 커밋 DOM을 텍스처 프레임 shadow root에 장착하고 커서(포커스 상태)를 배치한다.
   * 재호스트는 공유 입력 세션의 `moveHost` 정책을 따른다 — 조합 중이면 최신
   * 작업으로 보류하고 조합 종료 후 `flush`로 1회 이관한다(본문
   * `_transferCursorAcrossThreadBoundary` 선례 — 네이티브 IME 소유 DOM 재구축 금지).
   */
  mountIn(hostFrame: HostElement): void {
    if (this._destroyed) return;
    this._textInput.moveHost(() => this._mountInNow(hostFrame));
  }

  /**
   * @param hostFrame - 커밋 DOM을 장착할 텍스처 프레임
   * @throws 없음
   */
  private _mountInNow(hostFrame: HostElement): void {
    if (this._hostFrame === hostFrame && this._textarea !== null && this._textarea.isConnected) {
      // 동일 호스트 재진입(같은 노트의 다른 컬럼 블록 클릭 재초점) — 커밋 DOM 재구축 없이
      // textarea 커서를 매니저 상태(클릭 오프셋)에 정렬하고 소유 커버리지 블록 위로 재배치한다.
      this._syncTextareaFromNote();
      this._paintCaret();
      this._paintSelection();
      this._textarea.focus({ preventScroll: true });
      return;
    }
    this._teardownDom();
    this._hostFrame = hostFrame;
    this._buildDom();
    this._syncTextareaFromNote();
    this._paintCaret();
    this._paintSelection();
    this._textarea?.focus({ preventScroll: true });
  }

  /**
   * 렌더 파이프라인(커밋 → 재래핑 → 렌더) 후 기하를 재산출해 오버레이를 재배치한다.
   * 커서의 소유 커버리지가 현재 호스트 프레임 밖이면 재호스트한다.
   *
   * 재동기는 공유 입력 세션의 소유권 정책을 따른다 — 조합 중에는 textarea
   * value/selection 쓰기와 재호스트가 최신 작업으로 보류되고, 조합 종료 직후
   * `flush("composition-end"|"composition-cancel")`로 한 번 실행된다.
   */
  resync(): void {
    if (this._destroyed) return;
    this._textInput.moveHost(() => this._mountInOwnedFrame());
    // 외부 engine 변경(undo/redo·찾기/바꾸기·updateFootnoteContent 등) 후 textarea
    // value를 노트 현재 본문에 재동기한다 — 미동기하면 다음 키 입력이 stale
    // textarea.value로 커밋해 engine 변경을 되돌린다(본문 `applyExternalContent`/
    // `_taSetValue`(`text-edit-controller.ts:1966-1990`) 대응; undo·치환·resync
    // 렌더 훅(`text-frame.element.ts:649`)의 공통 경유지).
    this._textInput.syncTextarea(() => this._syncTextareaFromNote());
    this._updateOverlays();
  }

  /** 재호스트 판정 후 커서·선택 오버레이를 갱신한다. */
  private _updateOverlays(): void {
    this._paintCaret();
    this._paintSelection();
  }

  private _destroying = false;

  destroy(): void {
    this._pointer.detach();
    if (this._destroyed) return;
    this._destroying = true;
    finalizeOnBlur(this._textInput, {
      onCompositionPending: () => this._finalizeComposition(),
      onCommit: () => false,
    });
    this._destroyed = true;
    this._teardownDom();
  }

  /** 커서의 소유 커버리지(블록) — note-논리 오프셋이 [start, end)에 든다. 끝 경계는 마지막 커버리지로 스냅. */
  private _ownedCoverage(): NoteBlockCoverage | null {
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return null;
    return this._coverageForOffset(focused.noteOffset);
  }

  private _mountInOwnedFrame(): void {
    if (this._destroyed || this._destroying) return;
    // 실구간 밖 커서의 parked 소유 프레임을 먼저 머터리얼라이즈한다 — 확장 꼬리
    // 커버리지(마지막 가시 블록이 본문 끝까지 닫힘)가 재판정 전에 소유 프레임을 가린다
    this._manager._materializeOwnedNoteFrame(this._footnoteId);
    const owned = this._ownedCoverage();
    if (owned === null) {
      // 불변식 ND-1 — 세션 수명은 포커스가 결정한다. 재배치 중간의 일시적 커버리지
      // 상실은 갱신 생략(DOM을 유지하고 다음 동기화에서 다시 그린다)이고, 해체는
      // 포커스 상실·노트 삭제에서만 이루어진다(매니저 소유 — blurNote·삭제 경로).
      return;
    }
    if (this._hostFrame !== owned.frameElement) {
      this.mountIn(owned.frameElement);
    }
  }

  private _teardownDom(): void {
    this._pointer.detach();
    document.removeEventListener("visibilitychange", this._handleVisibility);
    if (this._textarea !== null) {
      this._textarea.removeEventListener("input", this._handleInputWithEvent);
      this._textarea.removeEventListener("compositionstart", this._handleCompositionStart);
      this._textarea.removeEventListener("compositionupdate", this._handleCompositionUpdate as EventListener);
      this._textarea.removeEventListener("compositionend", this._handleCompositionEnd);
      this._textarea.removeEventListener("compositioncancel", this._handleCompositionCancel);
      this._textarea.removeEventListener("keydown", this._handleKeydown as EventListener);
      this._textarea.removeEventListener("keyup", this._handleKeyup);
      this._unbindClipboardListeners?.();
      this._unbindClipboardListeners = null;
      this._textarea.removeEventListener("focus", this._handleFocus);
      this._textarea.removeEventListener("blur", this._handleBlur);
      this._textarea.blur();
      this._textarea.remove();
      this._textarea = null;
    }
    this._caretEl?.remove();
    this._caretEl = null;
    for (const sel of this._selectionEls) sel.remove();
    this._selectionEls = [];
    this._clearCompositionUnderline();
  }

  private _buildDom(): void {
    if (this._textarea !== null || this._hostFrame === null) return;
    const root = this._hostFrame.shadowRoot;
    if (root === null) return;

    const textarea = createHiddenEditTextarea({
      spellcheck: false,
      rows: 1,
      footnoteId: this._footnoteId,
    });
    textarea.addEventListener("input", this._handleInputWithEvent);
    textarea.addEventListener("compositionstart", this._handleCompositionStart);
    textarea.addEventListener("compositionupdate", this._handleCompositionUpdate as EventListener);
    textarea.addEventListener("compositionend", this._handleCompositionEnd);
    textarea.addEventListener("compositioncancel", this._handleCompositionCancel);
    textarea.addEventListener("keydown", this._handleKeydown as EventListener);
    textarea.addEventListener("keyup", this._handleKeyup);
    this._unbindClipboardListeners = bindClipboardDomListeners(textarea, {
      onPaste: this._handlePaste,
      onCopy: this._handleCopy,
      onCut: this._handleCut,
    });
    textarea.addEventListener("focus", this._handleFocus);
    textarea.addEventListener("blur", this._handleBlur);
    document.addEventListener("visibilitychange", this._handleVisibility);

    const caretEl = document.createElement("x-layout-cursor") as LayoutCursorElement;
    caretEl.visible = false;
    caretEl.style.zIndex = String(Z_INDEX_NOTE_CURSOR);
    caretEl.dataset.footnoteCaret = this._footnoteId;

    root.appendChild(textarea);
    root.appendChild(caretEl);
    this._textarea = textarea;
    this._caretEl = caretEl;
  }

  /** 논리 각주 본문·커서·선택을 숨은 textarea에 동기화한다. */
  private _syncTextareaFromNote(): void {
    const textarea = this._textarea;
    if (textarea === null) return;
    const note = this._manager.readFootnote(this._footnoteId);
    if (note === undefined) return;
    textarea.value = inlineToPlain(note.content).text;
    const focused = this._manager.focusedNote;
    const sel = focused?.selection;
    if (sel !== null && sel !== undefined) {
      // 재호스트는 진행 중 선택을 보존한다(§3.2 값·선택 보존) — 붕괴 시 역방향
      // 교차 확장 선택이 경계에서 소실된다. 매니저 상태는 이미 갱신됨 — DOM만 정렬.
      const start = Math.max(0, Math.min(sel.start, textarea.value.length));
      const end = Math.max(0, Math.min(sel.end, textarea.value.length));
      textarea.setSelectionRange(start, end);
    } else {
      const noteOffset = focused?.noteOffset ?? 0;
      const caret = Math.max(0, Math.min(noteOffset, textarea.value.length));
      textarea.setSelectionRange(caret, caret);
      // 논리 커서가 권위다 — textarea는 파생 상태(본문 `_taSetSelection` 동일
      // 방향: 논리→DOM). 클램프가 실제로 바꾼 경우에만 상태에 반영하고 bias·
      // selection은 보존한다(구 무조건 moveNoteCaret(caret, null)의 bias 소실·
      // selection 소가 소거 — 내비게이션 bias 'end'가 여기서 지워지던 결함).
      if (focused !== null && caret !== noteOffset) {
        this._manager.moveNoteCaret(caret, focused.selection ?? null, focused.bias);
      }
    }
  }

  /** 조합/입력 결과를 EditManager 단일 경로로 커밋한다. */
  private _commit(
    bodyText: string,
    caretNoteOffset: number,
    options?: NoteContentSpliceOptions,
  ): void {
    if (!this._textInput.canWriteTextarea) return;
    this._manager.setNoteBodyText(bodyText, caretNoteOffset, options);
  }

  /**
   * 커밋·클릭·드래그 종료 직후 행 소유권 bias를 확정한다 — 판정은 엔진의
   * `resolveFootnoteTypingBias`(glyph baseline 소속 비교)가 단일 소유한다.
   *
   * @param offset - note 논리 오프셋(포커스 커서)
   * @returns `end`면 이전 행 끝 소유, `start`면 다음 행 앞 소유
   * @throws 없음 (기하 커버리지가 없는 일시 상태는 `start`로 수렴한다)
   */
  private _typingBoundaryBias(offset: number): CursorBias {
    return this._surface.typingBoundaryBias(offset);
  }

  /** 커서(논리)를 소유 커버리지의 glyph 기하로 환산해 커서 요소를 배치한다. */
  private _paintCaret(): void {
    const owned = this._ownedCoverage();
    if (owned === null) return;
    if (this._hostFrame !== owned.frameElement) {
      // 재호스트 — 커서가 다른 컬럼/프레임 커버리지로 넘어갔다 (WU-E)
      this.mountIn(owned.frameElement);
      return;
    }
    const caretEl = this._caretEl;
    if (caretEl === null) return;
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return;
    const ts = this._manager.currentStyle?.textStyle;
    caretEl.style.color = resolveCaretCssColor(ts, ts?.colorTint);

    const hasSelection = this._normalizeNoteSelection(focused.selection) !== null;
    const rect = paintCursor(this, caretEl, focused.noteOffset, focused.bias, !hasSelection);
    // 커밋 textarea를 캐럿 rect에 배치 — 본문 표면과 같은 계약. 1px hidden
    // textarea가 프레임 좌상단(정적 위치)에 머물면 타이핑마다 브라우저가 그
    // textarea(=프레임 최상단)의 포커스 캐럿을 화면에 들여 뷰가 프레임 최상단으로
    // 점프한다(각주 캐럿이 화면 안이어도). textarea가 캐럿에 있으면 브라우저의
    // 네이티브 캐럿 스크롤이 본문과 동일하게 실제 캐럿을 추적한다.
    this._positionTextareaAtCaret(rect);
  }

  /** 커밋 textarea를 커서 rect에 배치한다. rect 없는 일시 상태는 기존 위치를 유지한다(ND-1 갱신 생략). */
  private _positionTextareaAtCaret(rect: CursorRect | null): void {
    const textarea = this._textarea;
    if (textarea === null || rect === null) return;
    textarea.style.top = `${rect.top}px`;
    textarea.style.left = `${rect.left}px`;
  }

  /** 포커스 선택(논리)을 커버리지별 glyph 기하 라인 밴드 rect로 환산해 오버레이를 그린다. */
  private _paintSelection(): void {
    if (this._hostFrame === null) return;
    const sel = this._normalizeNoteSelection(this._manager.focusedNote?.selection);
    for (const s of this._selectionEls) s.remove();
    this._selectionEls = [];
    if (sel === null) return;
    for (const entry of this._surface.selectionRectsByCoverage(sel.start, sel.end)) {
      const root = entry.frameElement.shadowRoot;
      if (root === null) continue;
      const el = document.createElement("x-layout-selection") as LayoutSelectionElement;
      el.style.zIndex = String(Z_INDEX_NOTE_CURSOR);
      el.dataset.footnoteSelection = this._footnoteId;
      el.setRanges(entry.rects);
      root.appendChild(el);
      this._selectionEls.push(el);
    }
  }

  private _clearCompositionUnderline(): void {
    this._ime.clearUnderline();
  }

}
