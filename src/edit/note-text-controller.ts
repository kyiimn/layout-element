import {
  enumerateFootnoteGlyphs,
  footnotePrefixLength,
  getFootnoteBlockHitFromPoint,
  getFootnoteBandInclusion,
  getFootnoteCaretRect,
  enumerateFootnoteNoteLines,
  enumerateTableFootnoteEmptyLines,
  enumerateFootnoteEmptyLines,
  enumerateTableFootnoteGlyphs,
  enumerateTableFootnoteNoteLines,
  getTableFootnoteBlockHitFromPoint,
  getTableFootnoteCaretRect,
  resolveNoteOffsetFromHit,
} from "@/engine/footnote-layout";
import { Z_INDEX_NOTE_CURSOR, Z_INDEX_TEXTAREA, CURSOR_WIDTH_PX, TEXT_INLINE_STYLE_FIELDS } from "@/constants/defaults";
import { resolveCssColorName } from "@/utils";
import { resolveTextFramePpm } from "@/utils/resolve-paragraph-ppm";
import { clientToFrameLocalMm } from "@/utils/note-band-routing";
import { inlineToPlain, getBlockRangesFromPlain, getBlockIndexAtPlainOffset, getStyleAtOffset, runMapFromContent } from "./run-map";
import { replaceTextInRange } from "./find-replace";
import {
  applyStyleShortcutCommand,
  beginComposition,
  cancelComposition,
  copySelection,
  createClickCounter,
  cutSelection,
  endComposition,
  findOwningHost,
  findWordBoundaries,
  normalizePastedText,
  paintCursor,
  parseStyleShortcut,
  pastePlainText,
  updateComposition,
  type ClickCounter,
  type CommitReason,
  type CompositionState,
  type CursorBias,
  type CursorRect,
  type EditableTextSurface,
  type LogicalLine,
  type ParagraphStyleQueryResult,
  type SelectionRect,
  type StyleQueryResult,
  type SurfaceHit,
  type SurfaceHost,
  type TextRange,
  type ViewportPoint,
} from "./core";
import { LayoutCursorElement, LayoutSelectionElement } from "@/components";
import { navigateArrowLeft, navigateArrowRight, navigateVertical, navigateHome, navigateEnd, type NavContext } from "./text-navigation";
import type { NoteBlockCoverage, EditManager, NoteEditHost, NoteSelectionRange } from "./edit-manager";
import type { ParagraphStyle, TextInlineStyle } from "@/types/style";
import type { NoteItemData, ParagraphBlockStyle } from "@/types";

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

  private _hostFrame: HostElement | null = null;
  private _textarea: HTMLTextAreaElement | null = null;
  private _caretEl: LayoutCursorElement | null = null;
  private _selectionEls: LayoutSelectionElement[] = [];
  private _composition: CompositionState = { composing: false, startOffset: 0, data: "" };
  /** 조합 시작 시점의 노트 본문 스냅샷 — 조합 취소의 원상 복원 소스 (조합 중 본문 미기록 계약). */
  private _compositionBeforeContent: NoteItemData["content"] | null = null;
  private _compositionBeforeParagraphs: ParagraphBlockStyle[] | undefined = undefined;
  private _dragAnchor: number | null = null;
  private _wasDragged = false;
  private _clickCounter: ClickCounter = createClickCounter(300);
  private _destroyed = false;

  private readonly _handleInput = (): void => {
    const textarea = this._textarea;
    if (textarea === null) return;
    this._commit(textarea.value, textarea.selectionStart);
    this._mountInOwnedFrame();
    this._updateOverlays();
  };

  private readonly _handleDragMove = (ev: MouseEvent): void => {
    if (this._dragAnchor === null) return;
    const hit = this.hitTest({ x: ev.clientX, y: ev.clientY });
    if (hit === null) return;
    if (hit.offset !== this._dragAnchor) this._wasDragged = true;
    this._manager.moveNoteCaret(hit.offset, {
      start: Math.min(this._dragAnchor, hit.offset),
      end: Math.max(this._dragAnchor, hit.offset),
    });
    this._mountInOwnedFrame();
    this._updateOverlays();
  };

  private readonly _handleDragUp = (): void => {
    this._dragAnchor = null;
    document.removeEventListener("mousemove", this._handleDragMove);
    document.removeEventListener("mouseup", this._handleDragUp);
  };

  /** 밴드 라우팅(mousedown)이 위임 — 드래그 앵커를 설정하고 문서 mousemove/mouseup을 부착한다. */
  beginNoteDrag(shift: boolean, prevSelection: { start: number; end: number } | null): void {
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return;
    this._dragAnchor = focused.noteOffset;
    this._wasDragged = false;
    if (shift && prevSelection !== null && prevSelection !== undefined) {
      const target = focused.noteOffset;
      const anchor = prevSelection.start;
      this._manager.moveNoteCaret(target, {
        start: Math.min(anchor, target),
        end: Math.max(anchor, target),
      });
      this._syncTextareaFromNote();
      this._updateOverlays();
    }
    document.addEventListener("mousemove", this._handleDragMove);
    document.addEventListener("mouseup", this._handleDragUp);
  }

  /** 밴드 라우팅(click)이 위임 — 클릭 카운트에 따른 단어·문단 선택. */
  handleNoteClick(): void {
    if (this._wasDragged) {
      this._wasDragged = false;
      return;
    }
    const count = this._clickCounter.record();
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return;
    const offset = focused.noteOffset;
    if (count >= 3) {
      this._clickCounter.reset();
      const para = this.paragraphRangeAt(offset);
      if (para !== null) this._manager.moveNoteCaret(para.end, { start: para.start, end: para.end });
    } else if (count === 2) {
      const word = this.wordRangeAt(offset);
      if (word !== null) this._manager.moveNoteCaret(word.end, { start: word.start, end: word.end });
    }
    this._syncTextareaFromNote();
    this._updateOverlays();
  }

  private readonly _handleCompositionStart = (): void => {
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return;
    const note = this._manager.readFootnote(this._footnoteId);
    if (note === undefined) return;
    let startOffset = focused.noteOffset;
    if (focused.selection !== null && focused.selection !== undefined) {
      // 조합이 선택 구간을 대체한다 — 본문 `_onCompositionStart`와 동일 계약.
      // 조합 확정(textChange)은 compositionend가 단일 발행하므로 여기선 무통지.
      const plain = inlineToPlain(note.content).text;
      const result = replaceTextInRange(note.content, note.paragraphs, plain, focused.selection.start, focused.selection.end, "");
      this._manager.updateFootnoteContent(this._footnoteId, result.content, result.paragraphs, false);
      startOffset = focused.selection.start;
      this._manager.moveNoteCaret(startOffset, null);
    }
    const afterNote = this._manager.readFootnote(this._footnoteId);
    this._compositionBeforeContent = afterNote?.content ?? null;
    this._compositionBeforeParagraphs = afterNote?.paragraphs;
    this._composition = beginComposition(startOffset);
  };

  private readonly _handleCompositionUpdate = (ev: CompositionEvent): void => {
    if (!this._composition.composing) return;
    const data = ev.data ?? "";
    const start = this._composition.startOffset;
    const prevLen = this._composition.data.length;
    const note = this._manager.readFootnote(this._footnoteId);
    if (note === undefined) return;
    // 조합 텍스트를 노트 본문에 즉시 반영해 각주 밴드에 표시한다 — 본문 표면이
    // `model.textContent`에 조합 텍스트를 반영해 화면에 그리는 것과 같은 계약.
    // 조합 확정은 compositionend가 발행하므로 여기선 textChange를 발행하지 않는다.
    const plain = inlineToPlain(note.content).text;
    const result = replaceTextInRange(note.content, note.paragraphs, plain, start, start + prevLen, data);
    this._manager.updateFootnoteContent(this._footnoteId, result.content, result.paragraphs, false);
    this._composition = updateComposition(this._composition, data);
    this._manager.moveNoteCaret(start + data.length, null);
    this._mountInOwnedFrame();
    this._updateOverlays();
  };

  private readonly _handleCompositionEnd = (): void => {
    this._composition = endComposition(this._composition);
    this._compositionBeforeContent = null;
    this._compositionBeforeParagraphs = undefined;
    // textarea.value가 최종 확정 텍스트를 보유한다 — 통지(textChange)는 이 확정에서 1회.
    this._handleInput();
  };

  private readonly _handleCompositionCancel = (): void => {
    this._composition = cancelComposition(this._composition);
    // 조합 취소는 원상 복원 — 조합 중 본문에 반영했던 조합 텍스트를 조합 시작 스냅샷으로
    // 되돌린다(본문 `_onCompositionCancel`의 revert와 같은 계약).
    if (this._compositionBeforeContent !== null) {
      this._manager.updateFootnoteContent(this._footnoteId, this._compositionBeforeContent, this._compositionBeforeParagraphs, false);
      this._compositionBeforeContent = null;
      this._compositionBeforeParagraphs = undefined;
    }
    this._syncTextareaFromNote();
  };

  private readonly _handleKeydown = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape") {
      ev.stopPropagation();
      this._manager.blurNote();
      return;
    }
    const cmd = parseStyleShortcut(ev, this._manager.shortcutSteps);
    if (cmd !== null) {
      ev.preventDefault();
      ev.stopPropagation();
      applyStyleShortcutCommand(cmd, this._manager.noteStyleShortcutTarget);
      return;
    }
    if (this._handleClipboardKey(ev)) return;
    if (this._navigate(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  };

  /** Ctrl/Cmd+A(전체선택)·C(복사)·X(잘라내기) — 본문 클립보드 코어와 같은 경로. */
  private _handleClipboardKey(ev: KeyboardEvent): boolean {
    const hasShortcut = ev.ctrlKey || ev.metaKey;
    if (!hasShortcut) return false;
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return false;
    const key = ev.key.toLowerCase();

    if (key === "a") {
      ev.preventDefault();
      ev.stopPropagation();
      const length = this.length;
      this._manager.moveNoteCaret(length, { start: 0, end: length });
      this._syncTextareaFromNote();
      this._updateOverlays();
      return true;
    }

    const sel = focused.selection;
    const start = sel !== null && sel !== undefined ? sel.start : focused.noteOffset;
    const end = sel !== null && sel !== undefined ? sel.end : focused.noteOffset;

    if (key === "c") {
      ev.preventDefault();
      ev.stopPropagation();
      copySelection(this, start, end);
      return true;
    }
    if (key === "x") {
      ev.preventDefault();
      ev.stopPropagation();
      cutSelection(this, start, end);
      this._manager.moveNoteCaret(start, null);
      this._syncTextareaFromNote();
      this._updateOverlays();
      return true;
    }
    return false;
  }

  private readonly _handlePaste = (ev: ClipboardEvent): void => {
    ev.preventDefault();
    if (this._composition.composing) return;
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return;
    const raw = ev.clipboardData?.getData("text/plain") ?? "";
    if (raw.length === 0) return;
    const sel = focused.selection;
    const start = sel !== null && sel !== undefined ? sel.start : focused.noteOffset;
    const end = sel !== null && sel !== undefined ? sel.end : focused.noteOffset;
    pastePlainText(this, start, end, raw, this._manager.pendingNextStyle);
    const normalizedLen = normalizePastedText(raw).length;
    this._manager.moveNoteCaret(start + normalizedLen, null);
    this._syncTextareaFromNote();
    this._updateOverlays();
  };

  /** 커스텀 커서 내비게이션 — 본문 `text-navigation.ts`와 같은 bias 기반 경로(D3). */
  private _navigate(ev: KeyboardEvent): boolean {
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return false;
    const key = ev.key;
    if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "ArrowUp" && key !== "ArrowDown" && key !== "Home" && key !== "End") {
      return false;
    }

    const cursor: { offset: number; bias: 'start' | 'end'; selection: NoteSelectionRange | null } = {
      offset: focused.noteOffset,
      bias: focused.bias,
      selection: focused.selection,
    };
    const syncCursor = (): void => {
      this._manager.moveNoteCaret(cursor.offset, cursor.selection, cursor.bias);
    };

    const ctx: NavContext = {
      content: this._notePlainText(),
      offset: cursor.offset,
      hasShortcut: ev.ctrlKey || ev.metaKey,
      isShift: ev.shiftKey,
      cursor,
      mapper: { findVisualLineBounds: (o) => this.getLineAt(o) },
      isThreadtextFrame: false,
      cursorMaxOffset: () => null,
      extendSelection: (newOffset) => {
        const sel = cursor.selection;
        const anchor = sel !== null && sel !== undefined ? sel.start : cursor.offset;
        cursor.offset = newOffset;
        cursor.bias = 'start';
        cursor.selection = { start: Math.min(anchor, newOffset), end: Math.max(anchor, newOffset) };
        syncCursor();
      },
      releasePendingOnCursorMove: () => {
        const had = this._manager.pendingNextStyle !== undefined;
        this._manager._releaseNotePending();
        return had;
      },
      transferCursorAcrossThreadBoundary: () => false,
      extendSelectionAcrossThreadBoundary: () => false,
      computeVerticalOffset: (dir) => this._computeVerticalNoteOffset(cursor.offset, dir),
      threadBoundaryDown: () => null,
      threadBoundaryUp: () => null,
      findLineStart: (_content, offset) => this.paragraphRangeAt(offset)?.start ?? 0,
      findLineEnd: (_content, offset) => this.paragraphRangeAt(offset)?.end ?? this.length,
      getLogicalLineStart: (offset) => this._noteVisualLineBounds(offset)?.start ?? 0,
      getEndKeyOffset: (offset) => this._noteVisualLineBounds(offset)?.end ?? this.length,
      syncTextareaSelection: () => {
        syncCursor();
        this._syncTextareaFromNote();
      },
      updateCursorPosition: () => {
        syncCursor();
        this._paintCaret();
      },
      updateSelection: () => {
        syncCursor();
        this._paintSelection();
      },
      emitStyleChange: () => this._manager._notifyNoteStyleChange(),
      notifyCursorMove: () => {},
    };

    switch (key) {
      case "ArrowLeft":
        navigateArrowLeft(ctx);
        break;
      case "ArrowRight":
        navigateArrowRight(ctx);
        break;
      case "ArrowUp":
        navigateVertical(ctx, -1);
        break;
      case "ArrowDown":
        navigateVertical(ctx, 1);
        break;
      case "Home":
        navigateHome(ctx);
        break;
      case "End":
        navigateEnd(ctx);
        break;
      default:
        return false;
    }
    syncCursor();
    this._mountInOwnedFrame();
    this._updateOverlays();
    return true;
  }

  /** 수직 이동 목표 offset — 엔진 라인 밴드(빈 라인 포함)의 인접 인덱스 이동. 본문 carry 공식과 동일. */
  private _computeVerticalNoteOffset(offset: number, direction: -1 | 1): number | null {
    // 이월 체인 커버리지의 라인을 본문 오프셋 공간으로 병합해 하나의 논리 라인
    // 목록으로 잇는다(getLineAt glyph 탐색은 빈 라인을 건너뛰어 2줄 위/아래로
    // 점프했다 — 개행 라인 사이 빈 라인·래핑 경계가 모두 결함이었다). 엔진
    // `enumerateFootnoteNoteLines`가 라인 범위를 표시 공간 1:1로 분할하므로
    // 인접 인덱스 이동이 곧 정확한 이동이다.
    const coverages = this._manager.getNoteBlockCoverages(this._footnoteId);
    if (coverages.length === 0) return null;
    const prefix = coverages[0]?.prefix;
    if (prefix === undefined) return null;
    const prefixLen = footnotePrefixLength(prefix.noteNumberText, prefix.separator);
    type VLine = { start: number; pastLast: number; end: number; empty: boolean };
    const lines: VLine[] = [];
    for (const cov of coverages) {
      const covLines = cov.channel === "stream"
        ? (cov.tableEngine === undefined ? [] : enumerateTableFootnoteNoteLines(cov.tableEngine, this._footnoteId))
        : (cov.textEngine === undefined ? [] : enumerateFootnoteNoteLines(cov.textEngine, this._footnoteId));
      for (const l of covLines) {
        // 본문 오프셋 공간(≥0) — 첫 라인은 prefix glyph("1"+구분자)가 같은 라인에
        // 병합되므로 startDisplay − prefix가 음수가 된다. 본문 carry 기준은 라인의
        // 첫 본문 글자(offset 0)이므로 0으로 클램프한다(소유 범위 유지에는 무영향 —
        // note 오프셋은 항상 ≥0).
        lines.push({
          start: Math.max(0, l.startDisplay - prefixLen + cov.chainBase),
          pastLast: l.pastLastDisplay - prefixLen + cov.chainBase,
          end: l.endDisplay - prefixLen + cov.chainBase,
          empty: l.empty,
        });
      }
    }
    if (lines.length === 0) return null;
    // 소유 라인 — [start, end). 래핑 경계(offset == end == 다음 라인 start)는 다음 라인 소유(본문과 동일).
    let curIdx = lines.findIndex((l) => offset >= l.start && offset < l.end);
    if (curIdx === -1) {
      // 본문 끝(마지막 개행 슬롯 뒤) — 마지막 라인 소유로 스냅(본문 텍스트 끝 계약).
      curIdx = lines.length - 1;
    }
    const targetIdx = curIdx + direction;
    if (targetIdx < 0 || targetIdx >= lines.length) return null;
    const cur = lines[curIdx]!;
    const target = lines[targetIdx]!;
    return target.start + Math.min(offset - cur.start, target.pastLast - target.start);
  }

  /**
   * offset이 속한 시각 라인의 논리 경계 — 본문 `mapper` 라인 walk와 동일 의미.
   *
   * glyph 그룹(`getLineAt`)은 래핑된(소프트 워랩) 라인 경계를 주지만, 빈 블록
   * (엔터 전용 라인)은 glyph이 없어 이웃 라인의 bounds를 돌려준다 — 그 bounds를
   * 블록 경계(`paragraphRangeAt`)로 클램프하고 역전되면 블록 경계를 쓴다.
   * Home/End의 본문 패리티(래핑 라인의 시작/끝)와 빈 블록의 정확 경계를 동시에
   * 만족한다.
   *
   * @param offset - note 논리 오프셋
   * @returns 블록으로 클램프된 `[start, end)` 라인 경계. 블록이 없으면 null.
   * @throws 없음
   */
  private _noteVisualLineBounds(offset: number): TextRange | null {
    const para = this.paragraphRangeAt(offset);
    if (para === null) return null;
    const line = this.getLineAt(offset);
    if (line === null) return { start: para.start, end: para.end };
    const start = Math.max(line.start, para.start);
    const end = Math.min(line.end, para.end);
    if (start > end) return { start: para.start, end: para.end };
    return { start, end };
  }

  private readonly _handleBlur = (): void => {
    const focused = this._manager.focusedNote;
    if (this._destroyed || focused === null || focused.footnoteId !== this._footnoteId) return;
    if (this._textarea === null || !this._textarea.isConnected) return;
    // 재포커스를 다음 매크로태스크로 미룬다 — 같은 이벤트 루프에서 다른 텍스트 프레임
    // 클릭(focusTextFrame → blurNote → 세션 destroy)이 먼저 소멸 권한을 쓰면 `_destroyed`
    // 가 참이 되어 재포커스를 건너뛴다(포커스 전이 허용). 렌더 재부착처럼 소멸 없이
    // blur만 된 경우(노트 여전히 포커스)에만 복귀 focus해 편집을 유지한다.
    setTimeout(() => {
      if (this._destroyed) return;
      const stillFocused = this._manager.focusedNote;
      if (stillFocused === null || stillFocused.footnoteId !== this._footnoteId) return;
      if (this._textarea === null || !this._textarea.isConnected) return;
      this._textarea.focus({ preventScroll: true });
    }, 0);
  };

  constructor(editManager: EditManager, footnoteId: string) {
    this._manager = editManager;
    this._footnoteId = footnoteId;
  }

  get footnoteId(): string {
    return this._footnoteId;
  }

  /** 커밋 DOM이 현재 장착된 텍스처 프레임 요소. 미마운트면 `null`. */
  get hostFrame(): HostElement | null {
    return this._hostFrame;
  }

  private _coverageForOffset(offset: number): NoteBlockCoverage | null {
    const coverages = this._manager.getNoteBlockCoverages(this._footnoteId);
    const spans = coverages.map((c) => ({ host: c, start: c.start, end: c.end }));
    return findOwningHost(spans, offset)?.host ?? null;
  }

  private _notePlainText(): string {
    const note = this._manager.readFootnote(this._footnoteId);
    return note === undefined ? "" : inlineToPlain(note.content).text;
  }

  get id(): string {
    return this._footnoteId;
  }

  get length(): number {
    return this._notePlainText().length;
  }

  getPlainText(start: number, end: number): string {
    return this._notePlainText().slice(start, end);
  }

  replaceRange(start: number, end: number, text: string, insertStyle?: Partial<TextInlineStyle>): void {
    const note = this._manager.readFootnote(this._footnoteId);
    if (note === undefined) return;
    const plain = inlineToPlain(note.content).text;
    const result = replaceTextInRange(note.content, note.paragraphs, plain, start, end, text, insertStyle);
    this._manager.updateFootnoteContent(this._footnoteId, result.content, result.paragraphs);
  }

  getCursorRect(offset: number, bias: CursorBias): CursorRect | null {
    const coverage = this._coverageForOffset(offset);
    if (coverage === null) return null;
    const preferLineEnd = bias === "end";
    const prefixLen = footnotePrefixLength(coverage.prefix.noteNumberText, coverage.prefix.separator);
    const localDisplay = offset + prefixLen - coverage.chainBase;
    const caret = coverage.channel === "stream"
      ? (coverage.tableEngine === undefined
          ? undefined
          : getTableFootnoteCaretRect(coverage.tableEngine, this._footnoteId, localDisplay, preferLineEnd))
      : (coverage.textEngine === undefined
          ? undefined
          : getFootnoteCaretRect(coverage.textEngine, this._footnoteId, localDisplay, preferLineEnd));
    if (caret === undefined) return null;
    const contentOffset = coverage.channel === "stream"
      ? (coverage.tableEngine?.tableFootnoteArea?.frameContentOffsetMm ?? { left: 0, top: 0 })
      : { left: 0, top: 0 };
    const ppm = resolveTextFramePpm(coverage.frameElement);
    return {
      left: (caret.xMm + contentOffset.left) * ppm,
      top: (caret.yMm + contentOffset.top) * ppm,
      width: CURSOR_WIDTH_PX,
      height: caret.heightMm * ppm,
    };
  }

  hitTest(point: ViewportPoint): SurfaceHit | null {
    // 각 커버리지(이월 블록)는 자기 frame 요소·엔진을 가진다. 히트는 커서가 아닌
    // **점이 속한 커버리지**로 판정해야 하므로 모든 커버리지를 순회해 각각의 로컬
    // mm로 환산·히트테스트한다(텍스트 채널은 밴드 포함 판정으로 오분류 차단).
    for (const coverage of this._manager.getNoteBlockCoverages(this._footnoteId)) {
      const ppm = resolveTextFramePpm(coverage.frameElement);
      const frameRect = coverage.frameElement.getBoundingClientRect();
      const scale = this._manager.scale || 1;
      const { mmX, mmY } = clientToFrameLocalMm(frameRect, ppm, scale, point.x, point.y);
      const inBand = coverage.channel === "stream"
        ? true
        : coverage.textEngine !== undefined
            && getFootnoteBandInclusion(coverage.textEngine, mmX, mmY)?.footnoteId === this._footnoteId;
      if (!inBand) continue;
      // 스트림 glyph는 프레임 콘텐츠 박스 기준(단일 소스)이라 표 요소 원점 오프셋
      // (`frameContentOffsetMm`)을 차감해야 한다 — `getCursorRect`의 원점 합산과
      // 표 요소 `_resolveNoteStreamHit`의 차감과 동일 계약. 누락 시 드래그 히트가
      // 패딩 인셋만큼 어긋난다.
      const streamOffset = coverage.channel === "stream"
        ? (coverage.tableEngine?.tableFootnoteArea?.frameContentOffsetMm ?? { left: 0, top: 0 })
        : { left: 0, top: 0 };
      const hit = coverage.channel === "stream"
        ? (coverage.tableEngine === undefined
            ? undefined
            : getTableFootnoteBlockHitFromPoint(coverage.tableEngine, mmX - streamOffset.left, mmY - streamOffset.top))
        : (coverage.textEngine === undefined
            ? undefined
            : getFootnoteBlockHitFromPoint(coverage.textEngine, mmX, mmY));
      const resolved = resolveNoteOffsetFromHit(hit, this._footnoteId, coverage.prefix, coverage.chainBase);
      if (resolved !== undefined) return { offset: resolved.noteOffset };
    }
    return null;
  }

  getLineAt(offset: number): LogicalLine | null {
    const coverage = this._coverageForOffset(offset);
    if (coverage === null) return null;
    const prefixLen = footnotePrefixLength(coverage.prefix.noteNumberText, coverage.prefix.separator);
    const localDisplay = offset + prefixLen - coverage.chainBase;
    // 빈 라인(개행만 있는 라인 — glyph 없음)은 glyph 그룹으로 판정할 수 없으므로
    // 기록된 빈 라인(\n 슬롯)으로 판정한다. 빈 라인은 0폭 논리 라인으로 돌려줘
    // 위/아래 이동이 빈 라인을 건너뛰지 않게 한다.
    const emptyLines = coverage.channel === "stream"
      ? (coverage.tableEngine === undefined ? [] : enumerateTableFootnoteEmptyLines(coverage.tableEngine, this._footnoteId))
      : (coverage.textEngine === undefined ? [] : enumerateFootnoteEmptyLines(coverage.textEngine, this._footnoteId));
    if (emptyLines.some((e) => e.sourceOffset === localDisplay)) {
      return { start: offset, end: offset };
    }
    const glyphs = coverage.channel === "stream"
      ? (coverage.tableEngine === undefined ? [] : enumerateTableFootnoteGlyphs(coverage.tableEngine, this._footnoteId))
      : (coverage.textEngine === undefined ? [] : enumerateFootnoteGlyphs(coverage.textEngine, this._footnoteId));
    let target = glyphs.find((g) => g.sourceOffset >= localDisplay);
    // 개행 `\n` 슬롯(표시 공간 1칸 갭 — glyph 없음)에 걸린 offset은 그 슬롯이 종료하는
    // 이전 라인에 속한다. `find(>=)`가 다음 라인 첫 글자로 넘기면 위/아래 이동이
    // 라인 경계에서 실패한다(마지막 라인으로 오판정). 갭이면 이전 glyph로 스냅한다.
    if (target !== undefined && target.sourceOffset > localDisplay && localDisplay > 0) {
      const idx = glyphs.indexOf(target);
      const prev = idx > 0 ? glyphs[idx - 1] : undefined;
      if (prev !== undefined) target = prev;
    }
    if (target === undefined) target = glyphs[glyphs.length - 1];
    if (target === undefined) return null;
    let start = Number.POSITIVE_INFINITY;
    let end = Number.NEGATIVE_INFINITY;
    for (const g of glyphs) {
      if (Math.abs(g.yMm - target.yMm) < 1e-6) {
        start = Math.min(start, g.sourceOffset);
        end = Math.max(end, g.sourceOffset + 1);
      }
    }
    if (start === Number.POSITIVE_INFINITY) return null;
    return {
      start: Math.max(0, start + coverage.chainBase - prefixLen),
      end: Math.max(0, end + coverage.chainBase - prefixLen),
    };
  }

  getSelectionRects(start: number, end: number): SelectionRect[] {
    if (start >= end) return [];
    const rects: SelectionRect[] = [];
    for (const entry of this._selectionRectsByCoverage(start, end)) {
      rects.push(...entry.rects);
    }
    return rects;
  }

  /**
   * [start, end) 선택을 각 커버리지(이월 블록)별 px rect로 환산한다 — 표시 오버레이와
   * 표면 `getSelectionRects`가 같은 단일 소스를 소비한다(D9 해소).
   */
  private _selectionRectsByCoverage(
    start: number,
    end: number,
  ): Array<{ frameElement: HostElement; rects: SelectionRect[] }> {
    const coverages = this._manager.getNoteBlockCoverages(this._footnoteId);
    if (coverages.length === 0) return [];
    const prefix = coverages[0]?.prefix;
    if (prefix === undefined) return [];
    const prefixLen = footnotePrefixLength(prefix.noteNumberText, prefix.separator);
    const selFrom = start + prefixLen;
    const selTo = end + prefixLen;
    const out: Array<{ frameElement: HostElement; rects: SelectionRect[] }> = [];
    for (const entry of coverages) {
      const chainBase = entry.chainBase;
      const fromLocal = Math.max(selFrom - chainBase, entry.localDisplayStart);
      const toLocal = Math.min(selTo - chainBase, entry.localDisplayStart + entry.displayChars);
      if (fromLocal >= toLocal) continue;
      const glyphList = entry.channel === "stream"
        ? (entry.tableEngine === undefined ? [] : enumerateTableFootnoteGlyphs(entry.tableEngine, this._footnoteId))
        : (entry.textEngine === undefined ? [] : enumerateFootnoteGlyphs(entry.textEngine, this._footnoteId));
      const glyphs = glyphList.filter((g) => g.sourceOffset >= fromLocal && g.sourceOffset < toLocal);
      if (glyphs.length === 0) continue;
      const entryOffset = entry.channel === "stream"
        ? (entry.tableEngine?.tableFootnoteArea?.frameContentOffsetMm ?? { left: 0, top: 0 })
        : { left: 0, top: 0 };
      const ppm = resolveTextFramePpm(entry.frameElement);
      const rects: SelectionRect[] = [];
      let band: { yMm: number; heightMm: number; from: number; to: number } | null = null;
      const flush = (b: { yMm: number; heightMm: number; from: number; to: number }): void => {
        rects.push({
          left: (b.from + entryOffset.left) * ppm,
          top: (b.yMm + entryOffset.top) * ppm,
          width: Math.max(0, (b.to - b.from) * ppm),
          height: b.heightMm * ppm,
        });
      };
      for (const g of glyphs) {
        if (band !== null && Math.abs(band.yMm - g.yMm) < 1e-6) {
          band.to = g.xMm + g.widthMm;
        } else {
          if (band !== null) flush(band);
          band = { yMm: g.yMm, heightMm: g.lineMaxFontSizeMm, from: g.xMm, to: g.xMm + g.widthMm };
        }
      }
      if (band !== null) flush(band);
      out.push({ frameElement: entry.frameElement, rects });
    }
    return out;
  }

  getHosts(): readonly SurfaceHost[] {
    const hosts: SurfaceHost[] = [];
    for (const c of this._manager.getNoteBlockCoverages(this._footnoteId)) {
      if (c.frameId !== undefined) hosts.push({ id: c.frameId });
    }
    return hosts;
  }

  wordRangeAt(offset: number): TextRange | null {
    const range = findWordBoundaries(this._notePlainText(), offset);
    return range.start === range.end ? null : range;
  }

  paragraphRangeAt(offset: number): TextRange | null {
    const plain = this._notePlainText();
    const idx = getBlockIndexAtPlainOffset(plain, offset);
    const range = getBlockRangesFromPlain(plain)[idx];
    return range ? { start: range.start, end: range.end } : null;
  }

  getInsertionStyle(offset: number): Partial<TextInlineStyle> {
    const note = this._manager.readFootnote(this._footnoteId);
    if (note === undefined) return {};
    // 본문 `getEffectiveStyleAt` 동일 의미론 — 노트 유효 기저 + 런 오버라이드.
    const base = this._manager._noteFootnoteEffectiveText(this._footnoteId);
    const runMap = runMapFromContent(note.content);
    const style = offset > 0 ? getStyleAtOffset(runMap, offset - 1) : getStyleAtOffset(runMap, offset);
    return { ...base, ...(style ?? {}) };
  }

  getCommonStyle(start: number, end: number): StyleQueryResult {
    // 본문 `TextFrameEngine.getCommonStyleInRange` 동일 의미론 — 런별 **유효 스타일**
    // (노트 유효 기저 + 런 오버라이드) 교집합, 서로 다른 값이면 필드 제거(공통 없음),
    // 덮는 런이 없으면 전체 effective 스타일. 기저를 끼워 넣지 않으면 노트 기저
    // 필드가 "공통 없음"으로 밀려나 본문 표면 조회와 어긋난다.
    const note = this._manager.readFootnote(this._footnoteId);
    if (note === undefined) return { textStyle: {} };
    const base = this._manager._noteFootnoteEffectiveText(this._footnoteId);
    if (end <= start) return { textStyle: { ...base } };
    const runMap = runMapFromContent(note.content);
    const common: Partial<Record<string, string | number | boolean | undefined>> = {};
    let first = true;
    for (const entry of runMap) {
      if (entry.end <= start) continue;
      if (entry.start >= end) break;
      const eff: Partial<TextInlineStyle> = { ...base, ...(entry.style ?? {}) };
      for (const field of TEXT_INLINE_STYLE_FIELDS) {
        if (first) {
          common[field] = eff[field];
        } else if (common[field] !== undefined && common[field] !== eff[field]) {
          delete common[field];
        }
      }
      first = false;
    }
    if (first) return { textStyle: { ...base } };
    return { textStyle: { ...common } as Partial<TextInlineStyle> };
  }

  getParagraphStyle(range: TextRange): ParagraphStyleQueryResult {
    const note = this._manager.readFootnote(this._footnoteId);
    if (note === undefined) return { paragraphStyle: {}, styleName: null };
    const plain = inlineToPlain(note.content).text;
    const idx = getBlockIndexAtPlainOffset(plain, range.start);
    const block = note.paragraphs?.[idx];
    return {
      paragraphStyle: { ...(block?.paragraphStyle ?? {}) },
      styleName: block?.styleName ?? null,
    };
  }

  applyParagraphStyle(range: TextRange, patch: Partial<ParagraphStyle>): void {
    this._manager.applyNoteParagraphStyle(patch, range);
  }

  applyParagraphStyleName(range: TextRange, name: string | null): void {
    this._manager.applyNoteParagraphStyleName(name, range);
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

  /** 커밋 DOM을 텍스처 프레임 shadow root에 장착하고 커서(포커스 상태)를 배치한다. */
  mountIn(hostFrame: HostElement): void {
    if (this._destroyed) return;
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
   */
  resync(): void {
    if (this._destroyed) return;
    this._mountInOwnedFrame();
    this._updateOverlays();
  }

  /** 재호스트 판정 후 커서·선택 오버레이를 갱신한다. */
  private _updateOverlays(): void {
    this._paintCaret();
    this._paintSelection();
  }

  destroy(): void {
    if (this._destroyed) return;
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
    if (this._dragAnchor !== null) {
      document.removeEventListener("mousemove", this._handleDragMove);
      document.removeEventListener("mouseup", this._handleDragUp);
      this._dragAnchor = null;
    }
    if (this._textarea !== null) {
      this._textarea.removeEventListener("input", this._handleInput);
      this._textarea.removeEventListener("compositionstart", this._handleCompositionStart);
      this._textarea.removeEventListener("compositionupdate", this._handleCompositionUpdate as EventListener);
      this._textarea.removeEventListener("compositionend", this._handleCompositionEnd);
      this._textarea.removeEventListener("compositioncancel", this._handleCompositionCancel);
      this._textarea.removeEventListener("keydown", this._handleKeydown as EventListener);
      this._textarea.removeEventListener("paste", this._handlePaste as EventListener);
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
    if (this._textarea !== null || this._hostFrame === null) return;
    const root = this._hostFrame.shadowRoot;
    if (root === null) return;

    const textarea = document.createElement("textarea");
    textarea.dataset.footnoteEdit = this._footnoteId;
    textarea.spellcheck = false;
    textarea.rows = 1;
    const taStyle = textarea.style;
    taStyle.position = "absolute";
    taStyle.zIndex = String(Z_INDEX_TEXTAREA);
    taStyle.opacity = "0";
    taStyle.width = "1px";
    taStyle.height = "1px";
    taStyle.pointerEvents = "none";
    taStyle.border = "none";
    taStyle.padding = "0";
    taStyle.margin = "0";
    taStyle.resize = "none";
    taStyle.overflow = "hidden";
    textarea.setAttribute("tabindex", "-1");
    textarea.setAttribute("role", "textbox");
    textarea.addEventListener("input", this._handleInput);
    textarea.addEventListener("compositionstart", this._handleCompositionStart);
    textarea.addEventListener("compositionupdate", this._handleCompositionUpdate as EventListener);
    textarea.addEventListener("compositionend", this._handleCompositionEnd);
    textarea.addEventListener("compositioncancel", this._handleCompositionCancel);
    textarea.addEventListener("keydown", this._handleKeydown as EventListener);
    textarea.addEventListener("paste", this._handlePaste as EventListener);
    textarea.addEventListener("blur", this._handleBlur);

    const caretEl = document.createElement("x-layout-cursor") as LayoutCursorElement;
    caretEl.visible = false;
    caretEl.style.zIndex = String(Z_INDEX_NOTE_CURSOR);
    caretEl.dataset.footnoteCaret = this._footnoteId;

    root.appendChild(textarea);
    root.appendChild(caretEl);
    this._textarea = textarea;
    this._caretEl = caretEl;
  }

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
      const caret = Math.max(0, Math.min(focused?.noteOffset ?? 0, textarea.value.length));
      textarea.setSelectionRange(caret, caret);
      this._manager.moveNoteCaret(caret, null);
    }
  }

  private _commit(bodyText: string, caretNoteOffset: number): void {
    if (this._composition.composing) return;
    this._manager.setNoteBodyText(bodyText, caretNoteOffset);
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
    caretEl.style.color = resolveCssColorName(
      this._manager.currentStyle?.textStyle?.color ?? "",
    );

    const rect = paintCursor(this, caretEl, focused.noteOffset, focused.bias, true);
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
    const sel = this._manager.focusedNote?.selection;
    for (const s of this._selectionEls) s.remove();
    this._selectionEls = [];
    if (sel === null || sel === undefined || sel.start >= sel.end) return;
    for (const entry of this._selectionRectsByCoverage(sel.start, sel.end)) {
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
}
