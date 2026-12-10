import {
  enumerateFootnoteGlyphs,
  footnotePrefixLength,
  getFootnoteCaretRect,
  enumerateTableFootnoteGlyphs,
  getTableFootnoteCaretRect,
} from "@/engine/footnote-layout";
import { Z_INDEX_NOTE_CURSOR, Z_INDEX_TEXTAREA, CURSOR_WIDTH_PX } from "@/constants/defaults";
import { resolveCssColorName } from "@/utils";
import { inlineToPlain } from "./run-map";
import type { NoteBlockCoverage, EditManager, NoteEditHost } from "./edit-manager";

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
export class NoteTextController {
  private readonly _manager: EditManager;
  private readonly _footnoteId: string;

  private _hostFrame: HostElement | null = null;
  private _textarea: HTMLTextAreaElement | null = null;
  private _caretEl: HTMLDivElement | null = null;
  private _selectionEls: HTMLDivElement[] = [];
  private _composing = false;
  /** 마지막 타이핑 커밋 직후의 textarea 선택 — 이후 selectionchange가 타이핑 에코인지 판정 */
  private _lastCommittedSelection: { start: number; end: number } | null = null;
  /** 마지막 프로그램 동기화(mountIn·재호스트)가 textarea에 쓴 선택 — 그 에코는 네비게이션이다 */
  private _syncedSelection: { start: number; end: number } | null = null;
  private _destroyed = false;

  private readonly _handleInput = (): void => {
    const textarea = this._textarea;
    if (textarea === null) return;
    this._syncedSelection = null;
    this._commit(textarea.value, textarea.selectionStart);
    // 타이핑 후속 selectionchange 에코 판정 기록 — 커밋 직후의 caret이면
    // pending 유지(연속 타이핑), 다른 caret이면 사용자 이동으로 해제한다.
    this._lastCommittedSelection = { start: textarea.selectionStart, end: textarea.selectionEnd };
    this._mountInOwnedFrame();
    this._updateOverlays();
  };

  private readonly _handleSelectionChange = (): void => {
    if (this._composing) return;
    const textarea = this._textarea;
    if (textarea === null) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    this._manager.moveNoteCaret(start, start < end ? { start, end } : null);
    const isTypingEcho = this._lastCommittedSelection !== null
      && start === this._lastCommittedSelection.start
      && end === this._lastCommittedSelection.end;
    const isSyncEcho = this._syncedSelection !== null
      && start === this._syncedSelection.start
      && end === this._syncedSelection.end;
    if (!isTypingEcho && !isSyncEcho) {
      this._manager._releaseNotePending();
      this._syncedSelection = null;
    }
    // 재호스트 판정 — 소유 커버리지가 parked 프레임이면 머터리얼라이즈 후 재판정한다
    this._mountInOwnedFrame();
    this._updateOverlays();
  };

  private readonly _handleCompositionStart = (): void => {
    this._composing = true;
  };

  private readonly _handleCompositionEnd = (): void => {
    this._composing = false;
    this._handleInput();
  };

  private readonly _handleKeydown = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape") {
      ev.stopPropagation();
      this._manager.blurNote();
      return;
    }
    // 타이핑 속성 단축키(B/I/U/X/O 토글·크기/자간/장평/공백비율 증감) — body textarea와 동일 키 계약
    this._manager._tryHandleNoteTextStyleShortcut(ev);
  };

  private readonly _handleBlur = (): void => {
    // 매니저가 여전히 이 노트를 포커스 중인 blur는 데이터 재적용·렌더 재부착 경로다 —
    // 편집 유지를 위해 복귀 focus한다. 벗어난 경로에선 매니저가 먼저 소멸 권한을 쓴다.
    const focused = this._manager.focusedNote;
    if (this._destroyed || focused === null || focused.footnoteId !== this._footnoteId) return;
    if (this._textarea === null || !this._textarea.isConnected) return;
    this._textarea.focus({ preventScroll: true });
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

  /** 커밋 DOM을 텍스처 프레임 shadow root에 장착하고 커서(포커스 상태)를 배치한다. */
  mountIn(hostFrame: HostElement): void {
    if (this._destroyed) return;
    if (this._hostFrame === hostFrame && this._textarea !== null && this._textarea.isConnected) {
      // 동일 호스트 재진입(같은 노트의 다른 컬럼 블록 클릭 재초점) — 커밋 DOM 재구축 없이
      // textarea 커서를 매니저 상태(클릭 오프셋)에 정렬하고 소유 커버리지 블록 위로 재배치한다.
      this._syncTextareaFromNote();
      this._paintCaret();
      this._paintSelectionFromTextarea();
      this._textarea.focus({ preventScroll: true });
      return;
    }
    this._teardownDom();
    this._hostFrame = hostFrame;
    this._buildDom();
    this._syncTextareaFromNote();
    this._paintCaret();
    this._paintSelectionFromTextarea();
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
    this._paintSelectionFromTextarea();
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
    const coverages = this._manager.getNoteBlockCoverages(this._footnoteId);
    if (coverages.length === 0) return null;
    const last = coverages[coverages.length - 1];
    if (last === undefined) return null;
    return (
      coverages.find((c) => focused.noteOffset >= c.start && focused.noteOffset < c.end)
      ?? (focused.noteOffset >= last.end ? last : null)
    );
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
    this._syncedSelection = null;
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
    taStyle.fontSize = "3.5mm";
    taStyle.lineHeight = "1.4";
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
    cpStyle.width = `${CURSOR_WIDTH_PX}px`;
    cpStyle.background = "#000000";
    cpStyle.zIndex = String(Z_INDEX_NOTE_CURSOR);
    cpStyle.pointerEvents = "none";
    cpStyle.display = "none";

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
      this._syncedSelection = { start, end };
    } else {
      const caret = Math.max(0, Math.min(focused?.noteOffset ?? 0, textarea.value.length));
      textarea.setSelectionRange(caret, caret);
      this._manager.moveNoteCaret(caret, null);
      this._syncedSelection = { start: caret, end: caret };
    }
    // 동기화된 caret은 네비게이션(마운트/재초점) 위치다 — 타이핑 에코 판정 기준 초기화
    this._lastCommittedSelection = null;
  }

  private _commit(bodyText: string, caretNoteOffset: number): void {
    if (this._composing) return;
    this._manager.setNoteBodyText(bodyText, caretNoteOffset);
  }

  /** 커서(논리)를 소유 커버리지의 glyph 기하로 환산해 커서 요소와 textarea를 배치한다. */
  private _paintCaret(): void {
    const owned = this._ownedCoverage();
    if (owned === null) return;
    if (this._hostFrame !== owned.frameElement) {
      // 재호스트 — 커서가 다른 컬럼/프레임 커버리지로 넘어갔다 (WU-E)
      this.mountIn(owned.frameElement);
      return;
    }
    const textarea = this._textarea;
    const caretEl = this._caretEl;
    if (textarea === null || caretEl === null) return;
    const focused = this._manager.focusedNote;
    if (focused === null || focused.footnoteId !== this._footnoteId) return;
    // 채널별 prefix·캐럿 기하 — 텍스트(스토리) 채널은 엔진 문맥, 스트림 채널은
    // 조각 스트림의 notePrefixes/글자 기하를 소비한다(WU-F9).
    const prefix = owned.prefix;
    const prefixLen = footnotePrefixLength(prefix.noteNumberText, prefix.separator);
    const chainBase = owned.chainBase;
    const localDisplay = focused.noteOffset + prefixLen - chainBase;
    const caret = owned.channel === 'stream'
      ? (owned.tableEngine === undefined
          ? undefined
          : getTableFootnoteCaretRect(owned.tableEngine, this._footnoteId, localDisplay))
      : (owned.textEngine === undefined
          ? undefined
          : getFootnoteCaretRect(owned.textEngine, this._footnoteId, localDisplay));
    if (caret === undefined) return;
    // 스트림 채널의 glyph 좌표는 프레임 콘텐츠 박스 기준 — 표 요소 내 원점 오프셋을 더한다.
    // 오버레이 기하와 밴드 블록 렌더가 같은 오프셋을 공유해야 패딩 프레임에서 어긋나지 않는다.
    const contentOffset = owned.channel === 'stream'
      ? (owned.tableEngine?.tableFootnoteArea?.frameContentOffsetMm ?? { left: 0, top: 0 })
      : { left: 0, top: 0 };

    // 캐럿 색상은 삽입점 유효 스타일의 색을 따른다(인디자인 캐럿 표준 — 본문 커서의
    // currentColor 규약과 동일 의미). 커밋 DOM은 프레임 shadow root 직속이라 CSS
    // currentColor 상속이 노트 런의 색을 반영하지 못해 명시 적용한다.
    caretEl.style.background = resolveCssColorName(
      this._manager.currentStyle?.textStyle?.color ?? "",
    );

    const style = caretEl.style;
    style.left = `${caret.xMm + contentOffset.left}mm`;
    style.top = `${caret.yMm + contentOffset.top}mm`;
    style.height = `${caret.heightMm}mm`;
    style.display = "block";

    // textarea는 소유 커버리지 블록 위로 — 첫 블록 고정이 아니다 (분할 노트 G5)
    const taStyle = textarea.style;
    taStyle.left = `${owned.minXmm + contentOffset.left}mm`;
    taStyle.top = `${owned.yMm + contentOffset.top}mm`;
    taStyle.width = `${Math.max(1, owned.maxXmm - owned.minXmm)}mm`;
    taStyle.height = `${Math.max(1, owned.heightMm)}mm`;
  }

  /** textarea 선택(논리)을 커버리지별 glyph 기하 라인 밴드 rect로 환산해 오버레이를 그린다. */
  private _paintSelectionFromTextarea(): void {
    const textarea = this._textarea;
    if (textarea === null || this._hostFrame === null) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    for (const sel of this._selectionEls) sel.remove();
    this._selectionEls = [];
    if (start >= end) return;
    const coverages = this._manager.getNoteBlockCoverages(this._footnoteId);
    if (coverages.length === 0) return;
    const prefix = coverages[0]?.prefix;
    if (prefix === undefined) return;
    const prefixLen = footnotePrefixLength(prefix.noteNumberText, prefix.separator);
    const selFrom = start + prefixLen;
    const selTo = end + prefixLen;
    for (const entry of coverages) {
      const chainBase = entry.chainBase;
      // 선택은 note 절대 표시 공간, glyph은 채널 로컬 공간 — 체인 베이스로 같은 공간에 맞춰 컬립한다
      const fromLocal = Math.max(selFrom - chainBase, entry.localDisplayStart);
      const toLocal = Math.min(selTo - chainBase, entry.localDisplayStart + entry.displayChars);
      if (fromLocal >= toLocal) continue;
      const glyphList = entry.channel === 'stream'
        ? (entry.tableEngine === undefined
            ? []
            : enumerateTableFootnoteGlyphs(entry.tableEngine, this._footnoteId))
        : (entry.textEngine === undefined
            ? []
            : enumerateFootnoteGlyphs(entry.textEngine, this._footnoteId));
      const glyphs = glyphList.filter(
        (g) => g.sourceOffset >= fromLocal && g.sourceOffset < toLocal,
      );
      if (glyphs.length === 0) continue;
      const entryOffset = entry.channel === 'stream'
        ? (entry.tableEngine?.tableFootnoteArea?.frameContentOffsetMm ?? { left: 0, top: 0 })
        : { left: 0, top: 0 };
      const root = entry.frameElement.shadowRoot;
      if (root === null) continue;
      const bands: { yMm: number; heightMm: number; from: number; to: number }[] = [];
      let band: { yMm: number; heightMm: number; from: number; to: number } | null = null;
      for (const g of glyphs) {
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
        s.left = `${b.from + entryOffset.left}mm`;
        s.top = `${b.yMm + entryOffset.top}mm`;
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
}
