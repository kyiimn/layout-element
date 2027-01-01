import { LayoutCursorElement, LayoutSelectionElement } from "@/components";
import { resolveOptionalCssColor, resolveTextFillCssColor } from "../utils/css-color";
import { resolveDomSurfacePaint, syncDomOverprintAttr } from "../utils/dom-paint-applier";
import {
  computePositiveOutlineStrokeMm,
  isPositiveFiniteNumber,
  isSkippableImplicitBlackPaintColorName,
  isSkippableTextOutlineColorName,
  resolveImplicitBlackColorName,
} from "@/engine/color-resolver";
import { areStructuredValuesEqual, mergeCoupledTextColorLayer } from "@/engine";
import { LayoutTextFrameElement } from "@/components/layout/text-frame.element";
import { TextInlineStyle, ParagraphStyle, TextStyle } from "@/types/style";
import { CursorPosition } from "@/types/edit/cursor.type";
import { SelectionRange } from "@/types/edit/selection.type";
import {
  type CommitReason,
  type CursorBias,
  type CursorModel,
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
  PendingStyleState,
  type PendingStyleTarget,
  DOUBLE_CLICK_COUNT,
  MULTI_CLICK_INTERVAL_MS,
  TRIPLE_CLICK_COUNT,
  adjustMetricValue,
  applyParagraphBlockOverlay,
  applyParagraphStyleOverridePatch,
  applyStyleNameThenNextToBlocks,
  applyStyleShortcutCommand,
  computeClearedBlockListStylePatch,
  createClickCounter,
  createPointerDragBatcher,
  createTextInputSession,
  executeClipboardAction,
  extractStyleOverridePayload,
  finalizeOnBlur,
  finalizeOnVisibilityHidden,
  findWordBoundaries,
  guardCompositionInput,
  indentListInBlocks,
  isCursorNavigationKey,
  resolveClearCharacterStyleOverrideRange,
  resolveClearParagraphOverrideInlineRange,
  resolveDeleteKeyAction,
  resolveEffectiveBlockListStyle,
  resolveEnterAction,
  resolveShiftClickAnchor,
  routeEditableKeyDown,
  pastePlainText,
  parseStyleShortcut,
  type ClickCounter,
  type EditableClipboardAction,
  type EditableDeleteKey,
  type EditableKeyEvent,
  type EditableNavigationKey,
  type KeyRouting,
  type PointerDragBatcher,
} from "./core";
import { createCommitScheduler, type CommitScheduler } from "./commit-scheduler";
import {
  createHiddenEditTextarea,
  copyTextWithExecCommandFallback,
  createNavigatorClipboardWriter,
} from "./hidden-textarea";
import type { TextLineData } from "@/types/layout/text/text-line.type";
import type { TextInlineData } from "@/types/layout/text/text-inline.type";
import type { PageVariableContext, TextVariableKind } from "@/types/layout/master-page.type";
import type { ParagraphBlockStyle } from "@/types/layout/text-frame.type";
import {
  canonicalizeVariablePlaceholder,
  resolveVariableContextValue,
  resolveVariableTokenDisplay,
  type VariableToken,
} from "@/engine/master-resolver";
import { TextEditCoordinateMapper } from "./text-edit-coordinate-mapper";
import { EditManager } from "./edit-manager";
import { DEFAULT_TEXT_ALIGN, DECORATION_THICKNESS_RATIO, DECORATION_MIN_THICKNESS_MM, TEXT_INLINE_STYLE_FIELDS, PARAGRAPH_STYLE_FIELDS, RIGHT_INDENT_TAB_CHAR, CURSOR_WIDTH_PX } from "@/constants";
import type { InheritStyle } from "@/types";
import { TextFrameEngine } from "@/engine/text-frame-engine";
import { resolveTextDecorationPaint, resolveTextRunPaint } from "@/engine/text-color-inheritance";
import { StoryEngine, findStoryFrameSlot, type DocumentEngine } from "@/engine";
import {
  normalizeParagraphBlocks,
  resolveBlockBaseParagraphStyle,
  resolveBlockBaseTextStyle,
  resolveRunBaseTextStyle,
} from "@/engine/style-resolver";
import type { CursorPlacement } from "@/engine/types";
import {
  RunEntry,
  RunMap,
  deleteRangeFromRunMap,
  insertAtomicTokenIntoContent,
  isAtomicTokenRun,
  isLongDocTokenRun,
  isOffsetInsideAtomicToken,
  snapOffsetOutsideAtomicToken,
  expandRangeOutsideAtomicTokens,
  inlineToPlain,
  plainToInline,
  getStyleAtOffset,
  applyStyleToRange,
  applyCharacterStyleNameToRange,
  clearInlineStyleOverridesInRange,
  getBlockRangesFromPlain,
  getBlockIndexAtPlainOffset,
  getBlockRangeForOffsets,
  spliceParagraphBlocks,
  normalizeRunMap,
  normalizeInlineContent,
  resolvePatchAgainstInherit,
  stripRunFields,
  insertTextIntoInline,
  deleteTextFromInline,
  deleteTextExcludingNoteTokens,
  excludeNoteTokenText,
  runMapFromContent,
  adjustMetricInRunMap,
  toggleStyleInRunMap,
  resolveRunBaseStyleForOffset,
  NumericInlineMetricField,
} from "./run-map";
import { navigateArrowLeft, navigateArrowRight, navigateVertical, navigateHome, navigateEnd, type NavContext } from "./text-navigation";
import { resolveTextFramePpm } from "@/utils/resolve-paragraph-ppm";
import { areParagraphFieldValuesEqual, shouldClearParagraphFieldOverride } from "@/engine/style-resolver";
import { normalizeListLevel } from "@/engine/list-numbering";

/**
 * postRender의 커서/선택 rect 읽기를 rAF로 지연할 span 재적용 수 임계값.
 * 이 값 이하(타이핑 등 소량 변경)는 동기 배치가, 초과(대량 스타일 주입)는
 * 지연 배치가 프레임당 총 비용이 더 낮다 (실측 기준).
 */
const POST_RENDER_DEFER_THRESHOLD = 8;

/**
 * 폴백 클릭 rect 판정의 외곽 허용치(px). 클릭 좌표는 Chromium이 정수로
 * 내림(실측: 클릭 y=525.875 → clientY=525 — 반올림이 아닌 floor, 오차
 * 최대 1px), 문단 rect 경계가 소수(예: rect.top=525.875)면 스냅된 clientY가
 * rect 밖으로 떨어져 폴백이 배제된다. 개행으로 쪼개진 라인의 0높이
 * leading-space span은 정확히 rect.top 경계에 걸리므로 이 상태에서 컨트롤러
 * 진입이 통째로 실패한다 (thread1-frame2 엔터 후 경계 클릭 실측: gateTop
 * false → focused null). 1px는 floor 스냅 오차의 상한이다 — 레이어 표면
 * (inset -1px 확장)이 히트를 수신한 클릭만 이 폴백에 도달하므로 외곽 1px
 * 허용은 문단 밖 클릭을 흡수하지 않는다.
 */
const HALF_PX_CLICK_TOLERANCE = 1;

/**
 * 커서 위치에서 유효한 스타일 정보.
 * 단락의 TextStyle/ParagraphStyle과 상속 스타일(InheritStyle)을 병합하고,
 * 커서가 위치한 인라인 런의 TextInlineStyle로 오버라이드한 결과.
 */
export type CurrentStyle = {
  /** 커서 또는 선택 영역의 유효 글자 스타일 (공통 필드만) */
  textStyle: TextStyle;
  /** 커서 또는 선택 영역이 걸친 문단 블록들의 유효 문단 스타일 (공통 필드만) */
  paragraphStyle: Partial<ParagraphStyle>;
  /** 커서/선택 문단 블록들의 명명 문단 스타일 이름 */
  paragraphStyleName?: string | null;
  paragraphStyleNameMixed?: boolean;
  paragraphStyleNameOverride?: boolean;
  /** 커서/선택 런들의 명명 문자 스타일 이름 */
  characterStyleName?: string | null;
  characterStyleNameMixed?: boolean;
  characterStyleNameOverride?: boolean;
};

/**
 * 단락 편집 상태를 관리하는 컨트롤러.
 *
 * `LayoutTextFrameElement`가 `editable = true`일 때 생성되며,
 * 단락의 shadow root에 숨겨진 `<textarea>`, 커서 요소, 선택 영역 요소를 추가한다.
 * 렌더링된 문자 위치와 소스 텍스트 오프셋 간의 매핑은 `TextEditCoordinateMapper`가 담당한다.
 */
export class TextEditController implements EditableTextSurface, PendingStyleTarget {
  private _textFrame: LayoutTextFrameElement;
  private _manager: EditManager;
  private _mapper: TextEditCoordinateMapper;

  private _textarea: HTMLTextAreaElement;
  private _cursorEl: LayoutCursorElement;
  private _selectionEl: LayoutSelectionElement;

  private _cursorModel: CursorModel = { offset: 0, bias: 'start', selection: null };

  /**
   * 마우스 리스너 등록 대상 — 생성 시점 히트 표면 스냅샷 (레이어 또는 호스트).
   * destroy()가 동일 대상을 해제해야 리스너가 누출되지 않는다.
   */
  private _interactionTarget: HTMLElement | null = null;


  private _handleClick: (event: MouseEvent) => void;
  private _handleFocus: () => void;
  private _handleBlur: () => void;
  private _handleKeydown: (event: KeyboardEvent) => void;
  private _handleKeyup: (event: KeyboardEvent) => void;

  private _handleInput: (event: InputEvent) => void;
  private _handleCompositionStart: () => void;
  private _handleCompositionUpdate: (event: CompositionEvent) => void;
  private _handleCompositionEnd: (event: CompositionEvent) => void;
  private _handleCompositionCancel: () => void;
  private _handlePaste: (event: ClipboardEvent) => void;

  private _handleMouseDown: (event: MouseEvent) => void;
  private _handleMouseMove: (event: MouseEvent) => void;
  private _handleMouseUp: (event: MouseEvent) => void;
  private _handleDoubleClick: (event: MouseEvent) => void;
  private _handleVisibilityChange: () => void;
  private _clickCounter: ClickCounter;
  private _handledDoubleClickInClick: boolean = false;
  private _handledShiftOnMouseDown: boolean = false;

  /** 공유 입력 세션 — 조합 상태 + textarea 소유권/보류 정책의 단일 소스(본문·각주 공통). */
  private readonly _textInput = createTextInputSession();
  /** 공유 keydown 라우터 훅 묶음 — 판정·순서는 코어, 실행은 이 컨트롤러가 소유한다. */
  private readonly _keyRouting: KeyRouting;
  private _compositionSession: number = 0;
  private _compositionBeforeContent: string = "";
  private _compositionBeforeInlineContent: string | (string | TextInlineData)[] = "";
  private _compositionBeforeParagraphs: ParagraphBlockStyle[] | undefined = undefined;
  private _compositionPendingPrune: { prevRuns: RunEntry[]; delStart: number; delEnd: number } | null = null;
  /** postRender에서 조합 범위 span에 밑줄을 적용했는지 추적 */
  private _compositionUnderlineApplied: boolean = false;
  /**
   * canvas 편집 모드의 조합 밑줄 overlay div (shadow root 소유).
   * `<x-layout-selection>`과 동일한 절대 배치 패턴 — 렌더 서피스 스왑과
   * 무관하며 `_renderCompositionOverlay`가 생성·갱신,
   * `_removeCompositionOverlay`가 제거를 소유한다.
   */
  private _compositionOverlayEl: HTMLDivElement | null = null;

  private _commitScheduler: CommitScheduler;
  private _wasFocused: boolean = false;
  private _optimisticSpan: HTMLSpanElement | null = null;
  // optimistic span의 현재 폭(mm) — 후속 span 밀어내기/되돌림에 사용
  private _optimisticSpanWidthMm: number = 0;
  private _pendingState = new PendingStyleState();
  private _runMap: RunMap = [];

  private _selectionAnchor: number | null = null;
  private _isMouseDown: boolean = false;
  private _wasDragged: boolean = false;
  private _isFocused: boolean = false;
  private _pendingTextChangeOnBlur: boolean = false;
  private readonly _dragBatcher: PointerDragBatcher = createPointerDragBatcher(
    (x, y) => {
      this._flushMouseDragSelection(x, y);
    },
    { scheduleFrame: (cb) => requestAnimationFrame(cb), cancelFrame: (id) => cancelAnimationFrame(id) },
  );

  /** 타이핑 커밋(postRender)에서 라인 끝 주차 bias를 확정하기 위한 대기 플래그. */
  private _pendingTypingBoundary: boolean = false;

  /** postRender의 커서/선택 배치 지연 rAF 핸들 (강제 리플로우 회피). */
  private _cursorSelectionRafId: number | null = null;
  /** 직전 커서 키 keydown의 event.key — 이관 시점 키 컨텍스트 기록용. */
  private _transferKey: string = '';

  constructor(textFrame: LayoutTextFrameElement, manager: EditManager) {
    this._textFrame = textFrame;
    this._manager = manager;
    this._mapper = new TextEditCoordinateMapper(textFrame, manager);
    this._commitScheduler = createCommitScheduler(() => this._commitPendingInput());
    this._clickCounter = createClickCounter(MULTI_CLICK_INTERVAL_MS);
    this._keyRouting = {
      session: this._textInput,
      onEscape: (event) => this._handleEscapeKey(event),
      onCompositionCancel: (event) => {
        event.preventDefault();
        event.stopPropagation();
        this._onCompositionCancel();
      },
      parkCompositionSelection: (offset, event) => {
        event.preventDefault();
        const localParkOffset = offset - this._taWindowStart();
        this._taSetSelectionWindow(localParkOffset, localParkOffset);
      },
      clipboard: (action, event) => this._handleClipboardAction(action, event),
      styleShortcut: (event) => this._hasEditableModel() && this._tryHandleTextStyleShortcut(event),
      navigate: (key, event) => this._handleNavigationKey(key, event),
      deleteKey: (key, event) => this._handleDeleteKey(key, event),
      enter: (event) => this._handleEnterKey(event),
      tab: (event) => this._handleTabKey(event),
    };

    this._textarea = this._createTextarea();
    this._cursorEl = document.createElement("x-layout-cursor") as LayoutCursorElement;
    this._selectionEl = document.createElement("x-layout-selection") as LayoutSelectionElement;

    this._handleClick = (event: MouseEvent) => this._onClick(event);
    this._handleFocus = () => this._onFocus();
    this._handleBlur = () => this._onBlur();
    this._handleKeydown = (event: KeyboardEvent) => this._onKeydown(event);
    this._handleKeyup = (event: KeyboardEvent) => this._onKeyup(event);

    this._handleInput = (event: InputEvent) => this._onInput(event);
    this._handleCompositionStart = () => this._onCompositionStart();
    this._handleCompositionUpdate = (event: CompositionEvent) => this._onCompositionUpdate(event);
    this._handleCompositionEnd = (event: CompositionEvent) => this._onCompositionEnd(event);
    this._handleCompositionCancel = () => this._onCompositionCancel();
    this._handlePaste = (event: ClipboardEvent) => this._onPaste(event);

    this._handleMouseDown = (event: MouseEvent) => this._onMouseDown(event);
    this._handleMouseMove = (event: MouseEvent) => this._onMouseMove(event);
    this._handleMouseUp = (event: MouseEvent) => this._onMouseUp(event);
    this._handleDoubleClick = (event: MouseEvent) => this._onDoubleClick(event);

    const shadowRoot = textFrame.shadowRoot;
    if (!shadowRoot) throw new Error("textFrame shadow root is not initialized");

    shadowRoot.appendChild(this._textarea);
    shadowRoot.appendChild(this._cursorEl);
    shadowRoot.appendChild(this._selectionEl);

    // 인터랙션 레이어 계약(EDITING_TEXT.md §5.0): 컨트롤러 마우스 리스너는
    // 히트 레이어에 등록한다 — 타깃이 렌더 모드와 무관하게 고정된다(조용한
    // 전환 계약). 레이어는 connectedCallback에서 먼저 생성되므로 이 시점에
    // 존재한다(이론상 null 불가 — 폴백만 호스트).
    this._interactionTarget =
      (textFrame.interactionLayerElement ?? textFrame) as HTMLElement;
    this._interactionTarget.addEventListener("click", this._handleClick);
    this._interactionTarget.addEventListener("mousedown", this._handleMouseDown);
    this._interactionTarget.addEventListener("dblclick", this._handleDoubleClick);
    document.addEventListener("mouseup", this._handleMouseUp);

    this._textarea.addEventListener("focus", this._handleFocus);
    this._textarea.addEventListener("blur", this._handleBlur);

    this._textarea.addEventListener("input", this._handleInput as EventListener);
    this._textarea.addEventListener("compositionstart", this._handleCompositionStart);
    this._textarea.addEventListener("compositionupdate", this._handleCompositionUpdate as EventListener);
    this._textarea.addEventListener("compositionend", this._handleCompositionEnd as EventListener);
    this._textarea.addEventListener("compositioncancel", this._handleCompositionCancel);
    this._textarea.addEventListener("keydown", this._handleKeydown);
    this._textarea.addEventListener("keyup", this._handleKeyup);
    this._textarea.addEventListener("paste", this._handlePaste as EventListener);

    this._handleVisibilityChange = () => {
      if (!document.hidden && document.visibilityState !== "hidden") return;
      // 수명 접착 순서(조합 종료 → 커밋 → flush)는 공유 key-policy가 소유한다.
      // 보류 입력 확정은 조합 여부와 무관하다 — 일반 입력 중 hidden 전환에서
      // 미커밋 dirty가 남으면 extractData dirty 가드가 throw한다.
      finalizeOnVisibilityHidden(this._textInput, {
        onCompositionPending: (compositionLength) => this._applyPendingCompositionOnFinalize(compositionLength, true),
        onCommit: () => this._commitScheduler.flush(),
        onNotifyTextChange: () => {
          this._textFrame.scheduleRender();
          this._manager._notifyTextChange(this);
        },
      });
    };
    document.addEventListener("visibilitychange", this._handleVisibilityChange);

    // Sync textarea value with model content so _onInput can compute correct diffs
    const model = textFrame.model;
    if (model) {
      const { runMap } = inlineToPlain(model.textContent);
      this._runMap = runMap;
      // window 뷰 초기화 — textarea는 이 프레임 window만 소유한다 (⑥).
      this._taSetValue();
      this._taSetSelection();
    }

    this._updateCursorPosition();

    this._manager._register(this);
  }

  /**
   * 커서의 현재 소스 오프셋을 반환한다.
   */
  get cursorOffset(): number {
    return this._cursorModel.offset;
  }

  /**
   * 이 컨트롤러가 편집 세션을 소유 중인지 (textarea 포커스 보유).
   * render() 게이트(`renderMode` 분기)가 소비한다 — 컨트롤러 존재만으로는
   * 편집 중이 아니다(edit 생성 후 blur해도 인스턴스는 남는다).
   *
   * @returns 포커스 보유 여부
   */
  get isFocused(): boolean {
    return this._isFocused;
  }

  /**
   * 현재 유효 편집 표면이 DOM span 트리인지 — DOM 전용 메커니즘(optimistic
   * span 생성·조합 span 밑줄·span 밀어내기)의 단일 게이트.
   *
   * 편집 표면은 textFrame의 `renderMode`를 따른다(§28.1 통합 계약). false(canvas
   * 편집 모드)면 커밋 전 시각 피드백은 `_debouncedRender`의 엔진 drawList
   * 재생성으로 대체되고, 조합 밑줄은 엔진 rect 기반 overlay
   * (`_renderCompositionOverlay`)가 소유한다.
   *
   * @returns DOM span 트리 편집이면 true (renderMode='dom')
   */
  private get _domEditing(): boolean {
    return this._textFrame.renderMode === 'dom';
  }

  /**
   * 커서 주차 bias — 라인 경계 offset에서 어느 라인 소속인지.
   * 외부 UI 표시용이며 bias를 변경하려면 `setCursorBias`를 사용한다.
   */
  get cursorBias(): CursorBias {
    return this._cursorModel.bias;
  }

  /**
   * 주차 상태 복원용 bias 설정 (text-frame.element의 disconnect/reconnect 복원 경로).
   * 커서 렌더를 다시 계산한다 — 소속 라인이 바뀔 수 있다.
   * @param bias - 복원할 소속 ('start' = 다음 라인 시작, 'end' = 이전 라인 끝)
   * @throws 없음
   */
  setCursorBias(bias: CursorBias): void {
    this._cursorModel.bias = bias;
    this._updateCursorPosition();
  }

  /**
   * 현재 선택 영역을 반환한다. 선택이 없으면 `null`이다.
   */
  get selection(): SelectionRange | null {
    return this._cursorModel.selection;
  }

  /**
   * 현재 커서 위치에서 유효한 TextStyle과 ParagraphStyle을 반환한다.
   *
   * 엔진(`TextFrameEngine`)이 단일 소스이다. 커서 위치의 effective 스타일은
   * `engine.getEffectiveStyleAt(offset)`, 선택 영역의 공통 스타일은
   * `engine.getCommonStyleInRange(start, end)`으로 조회한다. 문단 스타일은
   * `engine.effectiveParagraphStyle`에서 가져온다.
   *
   * 커서(선택 없음)는 **타이핑 삽입점 관점**으로 조회한다 — 삽입 텍스트는
   * 커서 앞 글자의 런 스타일을 이어받으므로(`spliceTextIntoRuns`의
   * `itemStyleAtBoundary` 타이핑 연속성), 표시도 `offset - 1`의 유효 스타일로
   * 조회해야 타이핑 결과와 툴바 표시가 일치한다. `getInlineStyleAt`의
   * 반개구간 `[start, end)` 조회는 경계에서 다음 런을 반환하므로 그대로 쓰면
   * 표시와 삽입이 반대가 된다 — 커서가 런 A 바로 앞이면 A 스타일이 표시되지만
   * 타이핑은 A 앞 런(=A 밖) 스타일로 삽입되는 불일치.
   *
   * 커서가 텍스트 끝이나 빈 단락에 있어도 단락 수준의 스타일을 반환한다
   * (offset - 1 = 마지막 글자). offset이 0이면 앞 글자가 없으므로 문단
   * effective 스타일을 반환한다 — 문단 시작 삽입도 문단 기본을 이어받는
   * 삽입 규칙과 일치한다. 편집 모드가 활성화되지 않았거나 엔진이 없으면
   * 빈 객체를 반환한다.
   */
  get currentStyle(): CurrentStyle {
    const engine = this._textFrame.engine;
    if (!engine) return { textStyle: {}, paragraphStyle: {} };

    const sel = this._cursorModel.selection;
    if (sel) {
      const { start, end } = sel.normalized();
      if (start.textOffset < end.textOffset) {
        const pInfo = engine.getCommonBlockStyleNameInRange(start.textOffset, end.textOffset);
        const cInfo = engine.getCommonCharacterStyleNameInRange(start.textOffset, end.textOffset);
        return {
          textStyle: engine.getCommonStyleInRange(start.textOffset, end.textOffset),
          paragraphStyle: engine.getCommonParagraphStyleInRange(start.textOffset, end.textOffset),
          paragraphStyleName: pInfo.name,
          paragraphStyleNameMixed: pInfo.mixed,
          paragraphStyleNameOverride: pInfo.hasOverride,
          characterStyleName: cInfo.name,
          characterStyleNameMixed: cInfo.mixed,
          characterStyleNameOverride: cInfo.hasOverride,
        };
      }
    }

    const offset = this._cursorModel.offset;
    const prevIsChar = offset > 0 && engine.plainText[offset - 1] !== "\n";
    const pInfo = engine.getCommonBlockStyleNameInRange(offset, offset);
    const cInfo = prevIsChar
      ? engine.getCommonCharacterStyleNameInRange(offset - 1, offset)
      : { name: null, mixed: false, hasOverride: false };
    return {
      textStyle: prevIsChar
        ? engine.getEffectiveStyleAt(offset - 1)
        : engine.getEffectiveStyleAt(offset),
      paragraphStyle: engine.getEffectiveParagraphStyleAt(offset),
      paragraphStyleName: pInfo.name,
      paragraphStyleNameMixed: pInfo.mixed,
      paragraphStyleNameOverride: pInfo.hasOverride,
      characterStyleName: cInfo.name,
      characterStyleNameMixed: cInfo.mixed,
      characterStyleNameOverride: cInfo.hasOverride,
    };
  }

  computeSelectionCommonStyle(startOffset: number, endOffset: number): CurrentStyle {
    const engine = this._textFrame.engine;
    if (!engine) return { textStyle: {}, paragraphStyle: {} };
    const lo = Math.min(startOffset, endOffset);
    const hi = Math.max(startOffset, endOffset);
    const pInfo = engine.getCommonBlockStyleNameInRange(lo, hi);
    const cInfo = engine.getCommonCharacterStyleNameInRange(lo, hi);
    return {
      textStyle: engine.getCommonStyleInRange(lo, hi),
      paragraphStyle: engine.getCommonParagraphStyleInRange(lo, hi),
      paragraphStyleName: pInfo.name,
      paragraphStyleNameMixed: pInfo.mixed,
      paragraphStyleNameOverride: pInfo.hasOverride,
      characterStyleName: cInfo.name,
      characterStyleNameMixed: cInfo.mixed,
      characterStyleNameOverride: cInfo.hasOverride,
    };
  }

  /**
   * 편집기를 제거하고 모든 이벤트 리스너를 해제한다.
   */
  destroy(): void {
    this._manager._unregister(this);

    // 등록 대상은 생성 시점 히트 표면(레이어, 폴백 호스트)과 동일해야 한다 —
    // 생성 시점 스냅샷을 필드로 보관한다.
    (this._interactionTarget ?? this._textFrame).removeEventListener("click", this._handleClick);
    (this._interactionTarget ?? this._textFrame).removeEventListener("mousedown", this._handleMouseDown);
    (this._interactionTarget ?? this._textFrame).removeEventListener("dblclick", this._handleDoubleClick);
    document.removeEventListener("mouseup", this._handleMouseUp);
    document.removeEventListener("mousemove", this._handleMouseMove);

    this._clickCounter.reset();

    this._textarea.removeEventListener("focus", this._handleFocus);
    this._textarea.removeEventListener("blur", this._handleBlur);
    this._textarea.removeEventListener("keydown", this._handleKeydown);
    this._textarea.removeEventListener("keyup", this._handleKeyup);
    this._textarea.removeEventListener("input", this._handleInput as EventListener);
    this._textarea.removeEventListener("compositionstart", this._handleCompositionStart);
    this._textarea.removeEventListener("compositionupdate", this._handleCompositionUpdate as EventListener);
    this._textarea.removeEventListener("compositionend", this._handleCompositionEnd as EventListener);
    this._textarea.removeEventListener("compositioncancel", this._handleCompositionCancel);
    this._textarea.removeEventListener("paste", this._handlePaste as EventListener);

    this._finalizeInputOnBlur(false);
    this._commitScheduler.cancel();

    this._dragBatcher.cancel();

    if (this._cursorSelectionRafId !== null) {
      cancelAnimationFrame(this._cursorSelectionRafId);
      this._cursorSelectionRafId = null;
    }

    document.removeEventListener("visibilitychange", this._handleVisibilityChange);

    this._isFocused = false;
    this._resetCompositionState();
    if (this._optimisticSpan && this._optimisticSpan.parentNode) {
      this._shiftFollowingSpans(this._optimisticSpan, -this._optimisticSpanWidthMm);
      this._optimisticSpan.remove();
    }
    this._optimisticSpan = null;
    this._optimisticSpanWidthMm = 0;
    this._removeCompositionOverlay();

    if (this._textarea.parentNode) {
      this._textarea.parentNode.removeChild(this._textarea);
    }
    if (this._cursorEl.parentNode) {
      this._cursorEl.parentNode.removeChild(this._cursorEl);
    }
    if (this._selectionEl.parentNode) {
      this._selectionEl.parentNode.removeChild(this._selectionEl);
    }
  }

  /**
   * 렌더링 이후 좌표 매퍼를 재구축하고 커서/선택 영역을 다시 배치한다.
   *
   * @param fullRebuild - DOM이 새로 생성되었으면 true, 기존 컬럼을
   *   재사용한 경우 false. 매퍼는 항상 전체 재구축을 수행한다.
   */
  postRender(fullRebuild: boolean = true, restyledSpans: number = 0): void {
    // 증분 렌더(컬럼 DOM 재사용, span diff) 시에는 span 캐시가 유효하므로
    // 매핑만 재구축한다 — 타이핑 핫패스의 querySelectorAll 재쿼리 제거.
    if (fullRebuild) {
      this._mapper.rebuild();
    } else {
      this._mapper.rebuildMappingsOnly();
      this._mapper.invalidateSpanCache();
    }
    this._optimisticSpan = null;
    const model = this._textFrame.model;
    if (model) {
      this._textInput.syncTextarea(() => {
        // plainText는 캐시 getter이므로 inlineToPlain 대신 사용해도 O(N) 순회가 아니다.
        // 런 맵이 정규화(normalizeNow)된 상태에서는 모델과 textarea가 일치하는 것이
        // 정상 경로이므로, 값이 다를 때만 전체 runMap 재구축이 실행된다.
        // ⑥ window 계약: 비교는 model의 window 슬라이스와 textarea로 한다.
        // 조합 중에는 세션이 최신 작업으로 보류한다 — compositionend의 window
        // diff가 textarea를 읽은 뒤 flush("composition-end")로 1회 실행된다.
        const modelText = model.plainText;
        const winStart = this._taWindowStart();
        const winEnd = this._taWindowEnd();
        const windowText = modelText.slice(winStart, winEnd);
        if (windowText !== this._textarea.value) {
          const { runMap: modelRunMap } = inlineToPlain(model.textContent);
          this._taSetWindowText(windowText);
          this._taSetSelection();
          this._runMap = modelRunMap;
        }
        this._syncTextareaSelection();
      });
    }

    // 커서/선택 배치(getBoundingClientRect)는 재적용 span 수에 따라 갈린다.
    // 소량(타이핑 1~2개): dirty cost < rAF 지연 비용이므로 동기 배치 — 지연 시
    // 다음 입력 프레임에서 2차 리플로우가 겹쳐 오히려 느려진다(실측: 6.4→14.6ms).
    // 대량(스타일 주입 수백 개): dirty 위 rect 읽기가 강제 리플로우를 유발하므로
    // (실측: fontSize 주입 18ms) 다음 프레임으로 지연해 clean layout에서 읽는다.
    if (this._pendingTypingBoundary) {
      this._pendingTypingBoundary = false;
      const pe = this._mapper.getCursorPlacement(this._cursorModel.offset, true);
      // 라인 끝 주차 확정은 phantom이 참조하는 글자가 직전에 입력한 글자와 같은
      // 라인인지로 판정한다 — `pe.sourceOffset === offset - 1`은 라인이 후행 공백으로
      // 끝나(stripped) `lastVisible`이 `offset - 1`보다 앞일 때 누락해 bias가 'start'로
      // 남아 커서가 다음 라인으로 튄다.
      if (pe && pe.atEndOfChar && this._isSameLine(this._cursorModel.offset - 1, pe.sourceOffset)) {
        this._cursorModel.bias = 'end';
      }
    }
    if (restyledSpans > POST_RENDER_DEFER_THRESHOLD) {
      this._scheduleCursorSelectionUpdate();
    } else {
      this._cancelCursorSelectionUpdate();
      this._updateCursorPosition();
      this._updateSelection();
    }

    if (!this._textInput.canWriteTextarea) {
      if (this._domEditing) {
        this._applyCompositionUnderline();
      } else {
        // canvas 편집 모드: 조합 본문은 엔진 drawList에 이미 반영되어 있다
        // (model.textContent 즉시 커밋 설계) — 밑줄 마킹만 엔진 rect 기반
        // overlay로 그린다.
        this._renderCompositionOverlay();
      }
    } else if (this._compositionUnderlineApplied) {
      this._clearCompositionUnderline();
    }

    if (this._wasFocused) {
      // preventScroll: textarea 자동 스크롤이 스크롤 컨테이너를 좌상단으로 점프시키는 버그 방지.
      this._textarea.focus({ preventScroll: true });
      this._wasFocused = false;
    }
  }

  /**
   * 커서/선택 영역 배치를 다음 rAF 프레임으로 지연 예약한다.
   * 보류 중인 예약이 있으면 병합한다. 파기 시에는 `destroy()`가 취소한다.
   * @returns void
   */
  private _scheduleCursorSelectionUpdate(): void {
    if (this._cursorSelectionRafId !== null) return;
    this._cursorSelectionRafId = requestAnimationFrame(() => {
      this._cursorSelectionRafId = null;
      this._updateCursorPosition();
      this._updateSelection();
    });
  }

  /** 보류 중인 커서/선택 지연 배치를 취소한다 (동기 배치로 전환 직전 호출). */
  private _cancelCursorSelectionUpdate(): void {
    if (this._cursorSelectionRafId !== null) {
      cancelAnimationFrame(this._cursorSelectionRafId);
      this._cursorSelectionRafId = null;
    }
  }

  /**
   * 숨겨진 textarea에 포커스를 준다.
   *
   * `preventScroll: true`로 브라우저 기본 스크롤-인토-뷰를 억제한다. textarea는
   * 1x1 투명 요소이므로 자동 스크롤 시 컨테이너가 좌상단으로 점프한다. 커서/선택의
   * 시각적 위치는 `_updateCursorPosition()`/`_updateSelection()`이 별도 관리한다.
   *
   * @example
   * controller.focus(); // 커서 표시, 스크롤 점프 없음
   *
   * @returns void
   */
  focus(): void {
    this._textarea.focus({ preventScroll: true });
  }

  /**
   * 숨겨진 textarea에서 포커스를 해제한다.
   */
  blur(): void {
    this._textarea.blur();
  }

  _blurInternal(): void {
    this._textarea.removeEventListener("blur", this._handleBlur);
    this._textarea.blur();
    this._textarea.addEventListener("blur", this._handleBlur);

    this._isFocused = false;
    this._wasFocused = false;
    this._finalizeInputOnBlur(true);
    this._cursorEl.visible = false;

    this._manager._releaseFocus(this);
  }

  /** blur 중 대기 중인 textChange를 소비한다. `_releaseFocus`가 focusChange 이후에 호출. @internal */
  _consumePendingTextChange(): boolean {
    if (this._pendingTextChangeOnBlur) {
      this._pendingTextChangeOnBlur = false;
      return true;
    }
    return false;
  }

  private _createTextarea(): HTMLTextAreaElement {
    return createHiddenEditTextarea();
  }

  private _onClick(event: MouseEvent): void {
    if (this._wasDragged) {
      this._wasDragged = false;
      this._handledShiftOnMouseDown = false;
      return;
    }
    if (this._handledShiftOnMouseDown) {
      this._handledShiftOnMouseDown = false;
      return;
    }

    const clickCount = event.shiftKey ? 1 : this._clickCounter.record(event.clientX, event.clientY);

    if (clickCount >= TRIPLE_CLICK_COUNT) {
      event.preventDefault();
      this._clickCounter.reset();
      this._onTripleClick(event);
      return;
    }

    if (clickCount === DOUBLE_CLICK_COUNT) {
      this._handledDoubleClickInClick = true;
      this._onDoubleClick(event);
      return;
    }

    const sourceOffset = this._getSourceOffsetFromEvent(event);
    if (sourceOffset === null) {
      if (this._textFrame.model?.isThreadtextFrame && this._manager._resolveThreadFocusRedirect(this._textFrame)) {
        return;
      }
      const rect = this._textFrame.getBoundingClientRect();
      if (
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top - HALF_PX_CLICK_TOLERANCE &&
        event.clientY <= rect.bottom + HALF_PX_CLICK_TOLERANCE
      ) {
        const content = this._textFrame.model?.textContent;
        if (content !== undefined) {
          // 빈 공간 클릭 시 가장 가까운 텍스트 위치 찾기
          const nearest = this._mapper.getNearestOffsetFromPoint(event.clientX, event.clientY);
          const targetOffset = snapOffsetOutsideAtomicToken(this._runMap, nearest ? nearest.textOffset : 0, 'nearest');
          if (event.shiftKey) {
            this._extendSelection(targetOffset);
          } else {
            this._cursorModel.offset = targetOffset;
            this._cursorModel.bias = 'start';
            this._cursorModel.selection = null;
          }
          this._syncTextareaSelection();
          this.focus();
          this._updateCursorPosition();
          this._updateSelection();
          this._emitStyleChange();
          this._manager._notifyCursorMove(this);
        }
      }
      return;
    }

    if (!event.shiftKey) {
      this._cursorModel.offset = sourceOffset;
      this._cursorModel.bias = 'start';
      this._cursorModel.selection = null;
      this._taSetSelectionWindow(sourceOffset - this._taWindowStart(), sourceOffset - this._taWindowStart());
      this._updateCursorPosition();
      this._updateSelection();
      this.focus();
      this._emitStyleChange();
      this._manager._notifyCursorMove(this);
      return;
    }

    this._extendSelection(sourceOffset);
    this._syncTextareaSelection();
    this.focus();
    this._updateCursorPosition();
    this._updateSelection();
    this._emitStyleChange();
    this._manager._notifyCursorMove(this);
  }

  private _onTripleClick(event: MouseEvent): void {
    event.preventDefault();
    if (this._textFrame.model?.isThreadtextFrame && this._manager._resolveThreadFocusRedirect(this._textFrame)) {
      return;
    }
    const sourceOffset = this._getSourceOffsetFromEvent(event) ?? this._cursorModel.offset;
    const range = this.paragraphRangeAt(sourceOffset);
    if (range === null) {
      this._selectAll();
      return;
    }
    this._cursorModel.selection = new SelectionRange(
      { textOffset: range.start },
      { textOffset: range.end },
    );
    this._cursorModel.offset = range.end;
    this._cursorModel.bias = "start";
    this._syncTextareaSelection();
    this.focus();
    this._updateCursorPosition();
    this._updateSelection();
    this._manager._notifySelectionStart(this);
    this._manager._notifySelectionEnd(this);
    this._emitStyleChange();
    this._manager._notifyCursorMove(this);
  }

  private _getSourceOffsetFromEvent(event: MouseEvent): number | null {
    // 인터랙션 레이어 계약(EDITING_TEXT.md §5.0): 렌더 서피스가
    // pointer-events: none이라 span이 히트될 수 없다 — 전 클릭이 엔진
    // 매핑(getNearestOffsetFromPoint) 단일 경로다. 구 span 직독 경로는
    // 레이어 상시화 소거(2026-09-16)로 제거되었다.
    const nearest = this._mapper.getNearestOffsetFromPoint(event.clientX, event.clientY);
    if (!nearest) return null;
    return snapOffsetOutsideAtomicToken(this._runMap, nearest.textOffset, 'nearest');
  }

  private _onMouseDown(event: MouseEvent): void {
    if (event.button !== 0) return;

    this._wasDragged = false;
    this._handledDoubleClickInClick = false;
    this._handledShiftOnMouseDown = false;

    const sourceOffset = this._getSourceOffsetFromEvent(event);
    event.preventDefault();
    if (sourceOffset === null) {
      if (this._textFrame.model?.isThreadtextFrame && this._manager._resolveThreadFocusRedirect(this._textFrame)) {
        return;
      }
      const rect = this._textFrame.getBoundingClientRect();
      if (
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top - HALF_PX_CLICK_TOLERANCE &&
        event.clientY <= rect.bottom + HALF_PX_CLICK_TOLERANCE
      ) {
        const content = this._textFrame.model?.textContent;
        if (content !== undefined) {
          const nearest = this._mapper.getNearestOffsetFromPoint(event.clientX, event.clientY);
          const targetOffset = snapOffsetOutsideAtomicToken(this._runMap, nearest ? nearest.textOffset : 0, 'nearest');
          if (event.shiftKey) {
            this._handledShiftOnMouseDown = true;
            this._extendSelection(targetOffset);
            this._selectionAnchor = this._cursorModel.selection
              ? this._cursorModel.selection.anchor.textOffset
              : targetOffset;
          } else {
            this._releasePendingIfCursorMoved(targetOffset);
            this._cursorModel.offset = targetOffset;
            this._cursorModel.bias = 'start';
            this._cursorModel.selection = null;
            this._selectionAnchor = targetOffset;
          }
          this._isMouseDown = true;
          this._syncTextareaSelection();
          this.focus();
          this._updateCursorPosition();
          this._updateSelection();
          if (event.shiftKey && this._cursorModel.selection !== null) {
            this._manager._notifySelectionStart(this);
            this._manager._notifySelectionEnd(this);
          }
          this._emitStyleChange();
          this._manager._notifyCursorMove(this);
          document.addEventListener("mousemove", this._handleMouseMove);
        }
      }
      return;
    }

    this._isMouseDown = true;
    if (event.shiftKey) {
      this._handledShiftOnMouseDown = true;
      this._extendSelection(sourceOffset);
      this._selectionAnchor = this._cursorModel.selection
        ? this._cursorModel.selection.anchor.textOffset
        : sourceOffset;
      this._syncTextareaSelection();
      this.focus();
      this._updateCursorPosition();
      this._updateSelection();
      if (this._cursorModel.selection !== null) {
        this._manager._notifySelectionStart(this);
        this._manager._notifySelectionEnd(this);
      }
      this._emitStyleChange();
      this._manager._notifyCursorMove(this);
      document.addEventListener("mousemove", this._handleMouseMove);
      return;
    }
    this._selectionAnchor = sourceOffset;
    this._releasePendingIfCursorMoved(sourceOffset);
    this._cursorModel.offset = sourceOffset;
    this._cursorModel.bias = 'start';
    this._cursorModel.selection = null;
    this._taSetSelectionWindow(sourceOffset - this._taWindowStart(), sourceOffset - this._taWindowStart());
    this.focus();
    this._updateCursorPosition();
    this._updateSelection();
    document.addEventListener("mousemove", this._handleMouseMove);
  }

  private _onMouseMove(event: MouseEvent): void {
    if (!this._isMouseDown) return;
    this._dragBatcher.schedule(event.clientX, event.clientY);
  }

  /** 보류 중인 드래그 좌표를 선택 범위로 반영한다(rAF 콜백·mouseup 플러시 공용). */
  private _flushMouseDragSelection(x: number, y: number): void {
    if (!this._isMouseDown) return;

    const result = this._mapper.getNearestOffsetFromPoint(x, y);
    let focusOffset: number | null = null;
    if (result !== null && this._isOwnTextFramePoint(x, y)) {
      focusOffset = result.textOffset;
    } else if (this._textFrame.model?.isThreadtextFrame) {
      // 자기 문단 밖 좌표 — 스레드 프레임만 체인 폴백으로 확장한다.
      // 엔진 getOffsetFromPoint의 nearest 폴백이 문단 밖에서도 non-null을
      // 반환하므로(라인 끝 클램프) "result === null" 트리거는 발화하지
      // 않는다 — rect 게이트가 외부 프레임 좌표를 걸러낸다 (실측: 게이트
      // 없으면 frame1 드래그가 frame2 위에서 garbage nearest로 수렴).
      focusOffset = this._mapCrossThreadFocus(x, y);
    } else {
      focusOffset = result ? result.textOffset : null;
    }
    if (focusOffset === null) return;

    const anchor = this._selectionAnchor ?? this._cursorModel.offset;
    // 같은 글자 내 이동(빈 선택)은 선택을 만들지 않는다 — _updateSelection이
    // 빈 선택에도 커서를 숨기므로, 미세한 마우스 이동이 있는 클릭이 "커서 소실"로
    // 이어졌다 (각주 NotePointerController의 offset 기반 dead zone과 동일 의미론).
    if (focusOffset === anchor) {
      this._cursorModel.selection = null;
      this._cursorModel.offset = focusOffset;
      this._cursorModel.bias = 'start';
      this._syncTextareaSelection();
      this._updateCursorPosition();
      this._updateSelection();
      return;
    }

    if (!this._wasDragged) {
      this._wasDragged = true;
      this._manager._notifySelectionStart(this);
    }
    // 원자 토큰 부분 선택 방지 — 드래그 범위를 토큰 전체로 확장하고 방향을 보존한다.
    const forward = anchor <= focusOffset;
    const expanded = expandRangeOutsideAtomicTokens(
      this._runMap,
      forward ? anchor : focusOffset,
      forward ? focusOffset : anchor,
    );
    const expandedAnchor = forward ? expanded.start : expanded.end;
    const expandedFocus = forward ? expanded.end : expanded.start;
    this._cursorModel.selection = SelectionRange.fromOffsets(expandedAnchor, expandedFocus);
    this._cursorModel.offset = expandedFocus;
    this._cursorModel.bias = 'start';
    this._syncTextareaSelection();
    this._updateCursorPosition();
    this._updateSelection();
    // 의도적으로 이벤트를 발생시키지 않는다.
    // 드래그 중 매 프레임 이벤트를 발생시키면 성능 부하가 크다.
    // selectionStart(드래그 시작)와 selectionEnd(마우스 업) 사이의
    // 변경은 통지하지 않고, selectionEnd에서 최종 선택 영역을 전달한다.
  }

  /**
   * 뷰포트 좌표가 자기 문단 rect 내부인지 판별한다 (드래그 히트 게이트).
   *
   * 엔진 히트테스트의 nearest 폴백이 문단 밖 좌표도 클램프 매핑하기 때문에,
   * "자기 문단 내부" 판정은 rect 포함으로 수행한다 — 내부 좌표는 기존
   * mapper 경로 그대로(byte-identical), 외부 좌표만 체인 폴백 후보다.
   *
   * 경계 규칙은 `thread-selection.ts mapPointToThreadtextFrames`의 rect 게이트와
   * **의도적으로 다르다** — 이 게이트는 4변 닫힘(`<=`)으로 정확한
   * right/bottom 경계 좌표도 자기 문단 소유로 흡수하고, 체인 히트테스트는
   * right/bottom 열림(`<`)으로 경계 공유 픽셀을 이후 프레임에 귀속시킨다.
   * 자기 문단 경계 클릭을 체인 폴백으로 떠넘기지 않는 것이 목적이다. 동작
   * 변경 금지 — verify-thread-selection-browser 항목 6-9가 잠근다 (감사
   * REF-7).
   *
   * @param x - 뷰포트 x 좌표
   * @param y - 뷰포트 y 좌표
   * @returns 자기 문단 rect 내부 여부
   * @throws 없음
   */
  private _isOwnTextFramePoint(x: number, y: number): boolean {
    const rect = this._textFrame.getBoundingClientRect();
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }

  /**
   * 자기 문단 밖 드래그 좌표를 체인 프레임 폴백으로 매핑한다.
   *
   * mapper 히트가 null인 좌표(자기 문단 rect 밖)에서만 호출된다 — 같은
   * 체인의 다른 프레임 위 좌표면 story 오프셋을 반환하고, 체인 밖이면 null
   * (기존 early return 동작 유지). threadId는 현재 교차 선택의 스레드를
   * 우선하고 없으면 자기 문단의 소속 조회다. IME 조합 중에는 폴백하지
   * 않는다 (조합 상태 훼손 방지 — 이관 금지 선례 준용).
   *
   * @returns story 절대 focus 오프셋. 폴백 불가면 null.
   * @throws 없음
   */
  private _mapCrossThreadFocus(x: number, y: number): number | null {
    if (!this._textInput.canWriteTextarea) return null;
    const model = this._textFrame.model;
    if (!model?.isThreadtextFrame) return null;
    const textFrameId = this._textFrame.id ?? '';
    const threadId = this._manager.threadSelection?.threadId
      ?? this._manager.findThreadIdByTextFrame(textFrameId);
    if (!threadId) return null;
    const hit = this._manager.mapPointToThreadOffset(threadId, x, y);
    return hit ? hit.textOffset : null;
  }

  private _onMouseUp(_event: MouseEvent): void {
    if (!this._isMouseDown) return;
    this._dragBatcher.flush();
    this._isMouseDown = false;
    this._selectionAnchor = null;
    document.removeEventListener("mousemove", this._handleMouseMove);

    // 텍스트 드래그 선택이 있었으면 후속 click 이벤트가 LayoutSelectionController
    // _onClick에 도달해 선택을 가로채는 것을 방지한다.
    // 드래그 중 마우스가 textFrame를 벗어나거나 오버랩된 다른 요소 위에서
    // mouseup이 발생해도, mousedown으로 시작된 드래그 시퀀스가 mouseup까지
    // 마우스 이벤트의 소유권을 가져가야 한다.
    if (this._wasDragged) {
      this._manager._suppressLayoutClick();
      this._manager._notifySelectionEnd(this);
      this._emitStyleChange();
      this._manager._notifyCursorMove(this);
    }
  }

  private _onDoubleClick(event: MouseEvent): void {
    event.preventDefault();
    if (this._handledDoubleClickInClick && event.type === "dblclick") {
      this._handledDoubleClickInClick = false;
      return;
    }

    const nearest = this._mapper.getNearestOffsetFromPoint(event.clientX, event.clientY);
    let sourceOffset: number | null = nearest ? nearest.textOffset : null;
    if (sourceOffset === null) {
      if (this._textFrame.model?.isThreadtextFrame) {
        this._manager._resolveThreadFocusRedirect(this._textFrame);
      }
      return;
    }

    const model = this._textFrame.model;
    if (!model) return;
    if (typeof model.textContent !== "string" && !Array.isArray(model.textContent)) return;

    const content = this._getPlainText();
    const insideToken = this._runMap.find(
      (e) => isAtomicTokenRun(e) && sourceOffset > e.start && sourceOffset < e.end,
    );
    const rawWord = insideToken
      ? { start: insideToken.start, end: insideToken.end }
      : findWordBoundaries(content, sourceOffset);
    const { start, end } = expandRangeOutsideAtomicTokens(this._runMap, rawWord.start, rawWord.end);
    if (end <= start) return;
    this._cursorModel.selection = SelectionRange.fromOffsets(start, end);
    this._cursorModel.offset = end;
    this._cursorModel.bias = 'start';
    this._taSetSelection();
    this.focus();
    this._updateCursorPosition();
    this._updateSelection();
    this._manager._notifySelectionStart(this);
    this._manager._notifySelectionEnd(this);
    this._emitStyleChange();
    this._manager._notifyCursorMove(this);
  }

  private _onFocus(): void {
    this._manager._requestFocus(this);
    this._isFocused = true;
    // 렌더 모드 = 편집 표면 계약(§28.1): 표면은 포커스와 무관하게 renderMode를
    // 따른다 — canvas 문단은 포커스 진입에도 canvas로 편집(전환 없음), dom 문단은
    // 애초에 DOM 표면이라 포커스 시 DOM 복귀 렌더 예약이 필요 없다.
    if (this._cursorModel.selection) {
      this._cursorEl.visible = false;
    } else {
      this._cursorEl.visible = true;
    }
    this.normalizeNow();
  }

  private _flushCompositionPendingPrune(): void {
    const pending = this._compositionPendingPrune;
    if (pending === null) return;
    this._compositionPendingPrune = null;
    this._pruneOrphanedIfTokenRemoved(pending.prevRuns, pending.delStart, pending.delEnd);
  }

  private _applyPendingCompositionOnFinalize(compositionLength: number, scheduleRender: boolean): void {
    this._resetCompositionState();
    this._flushCompositionPendingPrune();
    const model = this._textFrame.model;
    if (!model) return;
    const winStart = this._taWindowStart();
    const taComposed = this._textarea.value.length
      - this._compositionBeforeContent.slice(winStart, this._taWindowEnd()).length;
    this._cursorModel.offset = this._textInput.compositionStartOffset + Math.max(compositionLength, taComposed);
    this._cursorModel.bias = 'start';
    if (scheduleRender) {
      this._textFrame.scheduleRender();
    }
  }

  private _finalizeInputOnBlur(notifyViaPendingFlag: boolean): void {
    finalizeOnBlur(this._textInput, {
      onCompositionPending: (compositionLength) => this._applyPendingCompositionOnFinalize(compositionLength, false),
      onCommit: () => this._commitScheduler.flush(),
      onNotifyTextChange: () => {
        this._textFrame.scheduleRender();
        if (notifyViaPendingFlag) {
          this._pendingTextChangeOnBlur = true;
        } else {
          this._manager._notifyTextChange(this);
        }
      },
    });
    this.normalizeNow();
  }

  private _onBlur(): void {
    this._isFocused = false;
    this._wasFocused = false;
    // 수명 접착 순서(조합 종료 → 커밋 → 미확정 조합 통지 → flush)는 공유
    // key-policy가 소유한다. 커밋/알림은 정확히 한 경로만 수행해 blur →
    // _releaseFocus 경로의 textChange 중복 발행을 막는다.
    this._finalizeInputOnBlur(false);
    this._cursorEl.visible = false;
  }

  /**
   * 키 네비게이션 모듈 함수에 주입할 컨트롤러 상태·동작 경계를 구성한다.
   *
   * `text-navigation.ts`의 모듈 함수들이 `this._*` 직접 접근 대신 소비하는
   * 최소 집합이다 — 상태(`_cursorModel`/`_mapper`), 키보드 수식어
   * (Ctrl/Meta·Shift), 이동 후 갱신 메서드를 바인딩해 넘긴다.
   *
   * @param event - 현재 처리 중인 keydown 이벤트 (수식어 상태 원본)
   * @param isCursorKey - 커서 키 여부 (cursorMove 발화 조건 — 커서 키 경로는 항상 true)
   * @returns 네비게이션 컨텍스트
   */
  private _navContext(event: EditableKeyEvent, isCursorKey: boolean, isShiftOverride?: boolean): NavContext {
    return {
      // 절대 plain — 네비게이션 오프셋 계약은 story 절대 좌표계다 (textarea가
      // window 뷰로 강등된 이후에도 동일 — model이 단일 소스).
      content: this._getPlainText(),
      offset: this._cursorModel.offset,
      hasShortcut: event.ctrlKey === true || event.metaKey === true,
      // 키 hold 교정 값 우선 — repeat keydown의 shiftKey=false 재평가 결함
      // 방어(사용자 실측: hold 중 경계 이관 후 선택 해제). 미교정이면 원값.
      isShift: isShiftOverride ?? event.shiftKey === true,
      cursor: this._cursorModel,
      mapper: this._mapper,
      isThreadtextFrame: this._textFrame.model?.isThreadtextFrame ?? false,
      cursorMaxOffset: () => this._cursorMaxOffset(),
      extendSelection: (newOffset) => this._extendSelection(newOffset),
      releasePendingOnCursorMove: () => this._releasePendingOnCursorMove(),
      transferCursorAcrossThreadBoundary: (dir) => this._transferCursorAcrossThreadBoundary(dir),
      extendSelectionAcrossThreadBoundary: (target, dir) => this._extendSelectionAcrossThreadBoundary(target, dir),
      computeVerticalOffset: (dir) => this._computeVerticalOffset(dir),
      threadBoundaryDown: () => this._threadBoundaryDown(),
      threadBoundaryUp: () => this._threadBoundaryUp(),
      findLineStart: (content, offset) => this._findLineStart(content, offset),
      findLineEnd: (content, offset) => this._findLineEnd(content, offset),
      getLogicalLineStart: (offset) => this._getLogicalLineStart(offset),
      getEndKeyOffset: (offset) => this._getEndKeyOffset(offset),
      syncTextareaSelection: () => this._syncTextareaSelection(),
      updateCursorPosition: () => this._updateCursorPosition(),
      updateSelection: () => this._updateSelection(),
      emitStyleChange: () => this._emitStyleChange(),
      notifyCursorMove: () => {
        if (isCursorKey) this._manager._notifyCursorMove(this);
      },
      snapVariableOffset: (targetOffset, direction) =>
        snapOffsetOutsideAtomicToken(this._runMap, targetOffset, direction),
    };
  }

  private _onKeydown(event: KeyboardEvent): void {
    // 조합·클립보드·서식·Escape·내비게이션·삭제·Enter·Tab 판정과 순서는
    // 공유 라우터가 소유한다(표면 keydown 스위치 0건 — §14 WU-K2).
    routeEditableKeyDown(this._keyRouting, event);
  }

  /** Escape — 선택 해제 또는 텍스트 편집 blur. */
  private _handleEscapeKey(event: EditableKeyEvent): void {
    if (!this._hasEditableModel()) return;
    event.preventDefault();
    event.stopPropagation();
    if (this._cursorModel.selection) {
      this._clearSelection();
    } else {
      this._manager.blurTextFrame();
    }
  }

  /** Ctrl/Cmd+A/C/X — 전체선택·복사·잘라내기. */
  private _handleClipboardAction(action: EditableClipboardAction, event: EditableKeyEvent): void {
    if (action === "selectAll" && !this._hasEditableModel()) return;
    event.preventDefault();
    event.stopPropagation();
    const selection = this._cursorModel.selection;
    if (action !== "selectAll" && !selection) return;
    const normalized = selection?.normalized();
    const start = normalized?.start.textOffset ?? 0;
    const end = normalized?.end.textOffset ?? 0;
    executeClipboardAction(
      this,
      action,
      start,
      end,
      () => {
        this._selectAll();
      },
      (text) => this._copyWithFallback(text),
      createNavigatorClipboardWriter(),
    );
  }

  /** 화살표·Home/End 내비게이션 — 공유 코어 `text-navigation` 소비. */
  private _handleNavigationKey(key: EditableNavigationKey, event: EditableKeyEvent): boolean {
    // PageUp/Down는 본문 미처리 — 네이티브 위임(원 switch default 동등).
    if (key === "pageUp" || key === "pageDown") return false;
    if (!this._hasEditableModel()) return false;
    const isShift = event.shiftKey === true;
    const isShiftCorrection = event.repeat === true && !isShift
      ? this._manager._heldKeyIsShiftExtending(event.key)
      : false;
    const shiftOverride = isShiftCorrection ? true : undefined;
    event.preventDefault();
    this._transferKey = event.key;
    // 이동 후 갱신(textarea 동기·커서/선택 배치·스타일·cursorMove)은 공유 코어
    // `finishNavigation`이 단일 소유한다 — 표면 중복 갱신은 코어 계약 누락을
    // 가리므로 두지 않는다(§14 WU-K2/K0).
    switch (key) {
      case "left":
        navigateArrowLeft(this._navContext(event, true, shiftOverride));
        break;
      case "right":
        navigateArrowRight(this._navContext(event, true, shiftOverride));
        break;
      case "up":
      case "down":
        navigateVertical(this._navContext(event, true, shiftOverride), key === "up" ? -1 : 1);
        break;
      case "home":
        navigateHome(this._navContext(event, true, shiftOverride));
        break;
      case "end":
        navigateEnd(this._navContext(event, true, shiftOverride));
        break;
      default:
        return false;
    }
    return true;
  }

  /** Backspace/Delete — 선택 삭제 또는 방향별 한 글자 삭제. */
  private _handleDeleteKey(key: EditableDeleteKey, event: EditableKeyEvent): boolean {
    const model = this._textFrame.model;
    if (!model) return false;
    if (typeof model.textContent !== "string" && !Array.isArray(model.textContent)) return false;
    event.preventDefault();
    event.stopPropagation?.();
    const offset = this._cursorModel.offset;
    this._cursorModel.bias = 'start';
    const plainBefore = model.plainText;
    const prevRuns = this._runMap;
    const activeSelection = this._cursorModel.selection;
    const { start: selStart, end: selEnd } = activeSelection?.normalized() ?? { start: null, end: null };
    const normalizedSel = selStart !== null && selEnd !== null
      ? { start: selStart.textOffset, end: selEnd.textOffset }
      : null;
    const action = resolveDeleteKeyAction({
      key,
      plain: plainBefore,
      offset,
      selection: normalizedSel,
      prevRuns,
      resolveBlockListStyle: (blockIdx) => this._getResolvedBlockListStyle(model, blockIdx),
    });

    if (action.kind === "noop") return true;
    if (action.kind === "selection") {
      this._replaceSelection("");
      this._manager._notifyCursorMove(this);
      return true;
    }
    if (action.kind === "listPatch") {
      if (action.patch.action === "outdent") {
        this._setBlockListStyle(action.blockIndex, action.patch.listStyle);
      } else {
        this._clearBlockListStyle(action.blockIndex);
      }
      this._manager._notifyCursorMove(this);
      return true;
    }

    const delStart = action.start;
    const delLen = action.end - action.start;
    model.textContent = deleteTextFromInline(model.textContent, delStart, delLen);
    this._syncParagraphsOnSplice(model, plainBefore, delStart, delLen);
    this._runMap = runMapFromContent(model.textContent);
    this._taResyncAfterWindowChange();
    this._cursorModel.offset = delStart;
    this._debouncedRender();
    this._emitStyleChange();
    this._manager._notifyCursorMove(this);
    this._pruneOrphanedIfTokenRemoved(prevRuns, delStart, delStart + delLen);
    return true;
  }

  /** Enter — 개행 삽입·목록 탈출·nextStyle 체인(본문 계약). */
  private _handleEnterKey(event: EditableKeyEvent): boolean {
    const model = this._textFrame.model;
    if (!model) return false;
    if (typeof model.textContent !== "string" && !Array.isArray(model.textContent)) return false;
    event.preventDefault();
    const offset = this._cursorModel.offset;
    this._cursorModel.bias = 'start';
    const activeSelection = this._cursorModel.selection;
    const { start, end } = activeSelection?.normalized() ?? { start: null, end: null };
    const normalizedSel = start !== null && end !== null
      ? { start: start.textOffset, end: end.textOffset }
      : null;
    const plainBefore = model.plainText;
    const enterAction = resolveEnterAction({
      plain: plainBefore,
      offset,
      selection: normalizedSel,
      blocks: model.paragraphs,
      effectiveParagraphStyle: model.effectiveParagraphStyle,
      styles: this._manager._resolveDocumentStyles(model),
      ...(model.data.styleName !== undefined && { fallbackStyleName: model.data.styleName }),
    });
    if (enterAction.kind === "exitList") {
      this._clearBlockListStyle(enterAction.blockIndex);
      this._manager._notifyCursorMove(this);
      return true;
    }
    let { replaceStart, replaceEnd, nextStyleName } = enterAction;
    if (normalizedSel !== null) {
      const { adjustedDelStart, adjustedDelEnd } = deleteRangeFromRunMap(this._runMap, replaceStart, replaceEnd);
      replaceStart = adjustedDelStart;
      replaceEnd = adjustedDelEnd;
    }
    const deleteLen = replaceEnd - replaceStart;
    const prevRuns = deleteLen > 0 ? this._runMap : null;
    model.textContent = insertTextIntoInline(
      deleteTextFromInline(model.textContent, replaceStart, deleteLen),
      replaceStart,
      "\n",
      this._pendingState.value,
    );
    this._syncParagraphsOnSplice(
      model,
      plainBefore,
      replaceStart,
      deleteLen,
      "\n",
      nextStyleName !== undefined ? { nextStyleName } : undefined,
    );
    this._runMap = runMapFromContent(model.textContent);
    this._cursorModel.offset = replaceStart + 1;
    this._taResyncAfterWindowChange();
    this._cursorModel.selection = null;
    if (nextStyleName !== undefined) this._emitStyleChange();
    this._manager._notifyCursorMove(this);
    if (prevRuns !== null) {
      this._pruneOrphanedIfTokenRemoved(prevRuns, replaceStart, replaceEnd);
    }
    this._debouncedRender();
    return true;
  }

  /** Tab — 단락 포커스 이동(비-Shift) 또는 Right Indent Tab 삽입(Shift). */
  private _handleTabKey(event: EditableKeyEvent): boolean {
    const model = this._textFrame.model;
    if (!model) return false;
    if (typeof model.textContent !== "string" && !Array.isArray(model.textContent)) return false;
    event.preventDefault();
    event.stopPropagation();
    this._cursorModel.bias = 'start';
    if (event.shiftKey !== true) {
      this._manager.navigateByTab(false);
      return true;
    }
    const offset = this._cursorModel.offset;
    const tabSelection = this._cursorModel.selection;
    const { start: tStart, end: tEnd } = tabSelection?.normalized() ?? { start: null, end: null };
    const tabInsertAt = tStart?.textOffset ?? offset;
    const tabDeleteEnd = tEnd?.textOffset ?? offset;
    this.replaceRange(tabInsertAt, tabDeleteEnd, RIGHT_INDENT_TAB_CHAR, this._pendingState.value);
    return true;
  }

  /** 편집 가능 모델 존재 — 원 `_onKeydown` 선두 가드와 동일 계약. */
  private _hasEditableModel(): boolean {
    const model = this._textFrame.model;
    return model !== undefined && model !== null
      && (typeof model.textContent === "string" || Array.isArray(model.textContent));
  }

  /**
   * keyup 이벤트 핸들러.
   *
   * 커서 이동 키(ArrowLeft/Right/Up/Down/Home/End)의 keyup에서 `cursorMove`
   * 이벤트를 발생시킨다. keydown에서 반복 입력(`event.repeat === true`) 시에도
   * `cursorMove`가 발생하므로, 외부 UI 커서 위치 표시기가 화살표 키 연속 입력
   * 중에도 갱신된다. keyup은 연속 입력의 마지막 이벤트이므로 docs의
   * "최초 KeyDown과 마지막 KeyUp에만 발생" 패턴을 구현한다.
   *
   * @param event - keyup 키보드 이벤트
   */
  private _onKeyup(event: KeyboardEvent): void {
    if (isCursorNavigationKey(event.key)) {
      this._manager._notifyCursorMove(this);
    }
  }

  private _extendSelection(newOffset: number): void {
    this._releasePendingOnCursorMove();
    const current = this._cursorModel;
    const prevNorm = current.selection?.normalized() ?? null;
    const anchor = resolveShiftClickAnchor(
      prevNorm
        ? { start: prevNorm.start.textOffset, end: prevNorm.end.textOffset }
        : null,
      this._selectionAnchor ?? current.offset,
      current.offset,
    );
    current.selection = anchor === newOffset ? null : SelectionRange.fromOffsets(anchor, newOffset);
    current.offset = newOffset;
    // Shift 이동은 bias-blind (라인 경계 소속은 확정되지 않음 — selection이 활성인 동안 렌더가 숨는다).
    current.bias = 'start';
  }

  private _syncTextareaSelection(): void {
    this._taSetSelection();
  }

  private _copyWithFallback(text: string): void {
    // window 뷰 강등: 저장/복원은 "현재 window 로컬 값 + 로컬 selection"이다.
    copyTextWithExecCommandFallback(this._textarea, text, {
      readSelection: () => {
        const sel = this._taReadSelection();
        const winStart = this._taWindowStart();
        return { start: sel.start - winStart, end: sel.end - winStart };
      },
      setValue: (value) => this._taSetWindowText(value),
      restoreSelection: (start, end) => this._taSetSelectionWindow(start, end),
    });
  }

  private _onPaste(event: ClipboardEvent): void {
    event.preventDefault();
    if (!this._textInput.canWriteTextarea) return;

    const model = this._textFrame.model;
    if (!model) return;

    if (typeof model.textContent !== "string" && !Array.isArray(model.textContent)) return;

    const rawPastedText = event.clipboardData?.getData("text/plain") ?? "";
    if (rawPastedText.length === 0) return;

    const selection = this._cursorModel.selection;
    const { start, end } = selection?.normalized() ?? { start: null, end: null };
    const startOffset = start?.textOffset ?? this._cursorModel.offset;
    const endOffset = end?.textOffset ?? this._cursorModel.offset;

    pastePlainText(this, startOffset, endOffset, rawPastedText, this._pendingState.value);
  }

  private _selectAll(): void {
    const model = this._textFrame.model;
    if (!model) return;

    if (typeof model.textContent !== "string" && !Array.isArray(model.textContent)) return;

    const content = this._getPlainText();
    this._cursorModel.selection = SelectionRange.fromOffsets(0, content.length);
    this._cursorModel.offset = content.length;
    this._cursorModel.bias = 'start';
    // textarea는 window 뷰라 window 전체 선택 = 절대 0..length와 동일 뷰다.
    this._taSetSelection();
    this._updateCursorPosition();
    this._updateSelection();
    this._manager._notifySelectionStart(this);
    this._manager._notifySelectionEnd(this);
    this._emitStyleChange();
    this._manager._notifyCursorMove(this);
  }

  _clearSelection(): void {
    const hadSelection = this._cursorModel.selection !== null;
    this._cursorModel.selection = null;
    this._selectionEl.setRanges([]);
    this._taSetSelection();
    this._updateCursorPosition();
    this._manager._scheduleThreadMaskSync();
    if (hadSelection) {
      this._manager._notifySelectionEnd(this);
    }
    this._emitStyleChange();
    this._manager._notifyCursorMove(this);
  }

  /**
   * 스레드 경계 이관 — 커서가 현재 프레임의 visible 영역을
   * 벗어났으면 소유 프레임으로 포커스를 옮긴다.
   *
   * 스레드 프레임의 커서는 story 절대 좌표계(mapper 통일)를 쓴다.
   * 화살표/Backspace로 커서가 프레임 coverage 밖으로 이동하면
   * `EditManager.transferCursorToOwningThreadtextFrame`이 같은 story 오프셋으로
   * 포커스를 이관한다. 이관되면 현재 컨트롤러는 blur되므로 이후
   * 커서/selection 갱신을 건너뛴다.
   *
   * IME 조합 중에는 이관하지 않는다 — 조합 텍스트의 커밋이 완료된
   * 뒤(compositionend)에야 프레임을 옮긴다 (조합 상태 훼손 방지).
   *
   * @param approachDirection - 경계점에서의 소유 판정 방향 (타이핑은 null)
   * @returns 이관이 일어났으면 true (호출자는 후속 커서 갱신 생략)
   */
  private _transferCursorAcrossThreadBoundary(
    approachDirection: 'left' | 'right' | null = null,
  ): boolean {
    const model = this._textFrame.model;
    if (!model?.isThreadtextFrame) return false;
    if (!this._textInput.canWriteTextarea) return false;
    return this._manager.transferCursorToOwningThreadtextFrame(
      this._cursorModel.offset,
      approachDirection,
    );
  }

  /**
   * Shift 이동의 프레임 경계 선택 확장 — 목표 오프셋이 현재 프레임 coverage
   * 내부면 false (컨트롤러 내부 `_extendSelection`이 소유), 밖이면
   * `EditManager.transferSelectionToOwningThreadtextFrame`으로 이관+확장한다.
   *
   * anchor는 이관 전 컨트롤러의 selection(또는 현재 offset)에서 취득되며
   * story 절대 좌표라 프레임이 바뀌어도 유효하다. IME 조합 중에는
   * 확장하지 않는다 (커서 이관 금지 선례 준용).
   *
   * @param targetOffset - 확장 목표 story 절대 평문 오프셋
   * @param direction - 이동 방향 (경계점 소유 판정과 이관 착지에 사용)
   * @returns 이관+확장이 완료되면 true (호출자는 로컬 갱신 생략)
   */
  private _extendSelectionAcrossThreadBoundary(
    targetOffset: number,
    direction: 'left' | 'right' | 'up' | 'down',
  ): boolean {
    const model = this._textFrame.model;
    if (!model?.isThreadtextFrame) return false;
    if (!this._textInput.canWriteTextarea) return false;
    // 키 hold 방어 — 이관 시점의 키 컨텍스트를 기록해 이후 repeat keydown의
    // shiftKey 재평가 결함을 교정할 수 있게 한다.
    this._manager.recordTransferKeyContext(this._transferKey, true);
    return this._manager.transferSelectionToOwningThreadtextFrame(targetOffset, direction);
  }

  /**
   * ArrowDown이 프레임 마지막 라인에서 끝났을 때 넘어갈 story 오프셋.
   *
   * 다음 프레임이 존재하면 다음 프레임의 시작(contentFrom)이고,
   * 체인 끝이면 null (이동 없음 — 체인 tail 아래에는 라인이 없다).
   *
   * @returns 다음 프레임 시작 story 오프셋 또는 null
   */
  private _threadBoundaryDown(): number | null {
    const model = this._textFrame.model;
    // tail이 있으면 다음 프레임 시작점은 현재 tail
    const next = model?.overflowContentFrom;
    return next !== undefined && next >= 0 ? next : null;
  }

  /**
   * ArrowUp이 프레임 첫 라인에서 끝났을 때 올라갈 story 오프셋.
   *
   * 이전 프레임이 존재하면 이전 프레임 coverage의 끝(= 현재 contentFrom)이고,
   * 체인 head면 null.
   *
   * @returns 이전 프레임 끝 story 오프셋 또는 null
   */
  private _threadBoundaryUp(): number | null {
    const model = this._textFrame.model;
    const from = model?.contentFrom;
    return from !== undefined && from > 0 ? from : null;
  }

  /**
   * 화살표 키 이동의 최대 착지 오프셋 — 오버플로(숨김) 라인 진입 금지 경계.
   *
   * 엔진 `maxVisibleCursorOffset`(라인 높이 기준 첫 overflow 라인 직전 경계)를
   * 소비한다. 스레드 프레임은 커서 이동을 프레임 경계 이관
   * (`_transferCursorAcrossThreadBoundary` → `EditManager`)이 소유하므로 null을
   * 반환해 클램프를 스킵한다 — 기존 이관 흐름 무영향.
   *
   * @returns story 절대 최대 착지 오프셋. 클램프 대상이 아니면(스레드 프레임,
   *   오버플로 없음, 모델 없음) null.
   * @throws 없음
   */
  private _cursorMaxOffset(): number | null {
    const model = this._textFrame.model;
    if (!model || model.isThreadtextFrame) return null;
    const max = model.maxVisibleCursorOffset;
    return max >= 0 ? max : null;
  }

  private _computeVerticalOffset(direction: -1 | 1): number | null {
    const model = this._textFrame.model;
    if (!model) return null;
    if (typeof model.textContent !== "string" && !Array.isArray(model.textContent)) return null;

    const offset = this._cursorModel.offset;

    const visualBounds = this._mapper.findVisualLineBounds(offset);
    const visualBoundsPrev = offset > 0 ? this._mapper.findVisualLineBounds(offset - 1) : null;
    const atVisualLineEnd = visualBoundsPrev !== null && offset === visualBoundsPrev.end;
    const atVisualLineStart = visualBounds !== null && offset === visualBounds.start;

    // \n 위치나 trailing space처럼 매핑이 없는 offset은 커서가 직접
    // 위치할 수 없으므로, 마지막 visible 문자(offset === visualBounds.end - 1)를
    // 라인 끝으로 취급한다. endOfBlock 라인의 \n 주차(offset === prev.end &&
    // content[offset-1] === '\n')도 라인 끝 주차다 — targetVisualEnd 클램프가
    // 상대 위치(라인 끝 근처)를 유지한다.
    const contentStr = this._getPlainText();
    const isBlockEndBoundary = visualBoundsPrev !== null
      && offset === visualBoundsPrev.end
      && contentStr[offset - 1] === "\n";
    let isAtLineStart = atVisualLineStart;
    let isAtLineEnd = atVisualLineEnd || isBlockEndBoundary
      || (visualBounds !== null
        && offset === visualBounds.end - 1
        && this._mapper.getCursorPlacement(offset + 1) === null);

    let currentLineInfo = this._mapper.getLineInfoBySourceOffset(offset);
    if (currentLineInfo === null) return null;

    // 라인 끝 주차(End 착지) offset은 내부적으로 '다음 라인 시작'과 같은 값이므로
    // getLineInfoBySourceOffset가 다음 라인을 소속 라인으로 판정한다. bias가
    // 'end'(End 착지 주차)였으면 커서가 그려진 라인은 이전 라인이므로 출발 라인을
    // 한 라인 되돌려 판정한다 — 그렇지 않으면 ArrowDown이 2 라인 아래로, ArrowUp이
    // 같은 라인(순환)으로 이동한다. isAtLineStart/isAtLineEnd도 다음 라인 기준으로
    // 판정되었으므로(라인 시작 경계는 findVisualLineBounds가 다음 라인 소속으로 본다)
    // 출발 라인 기준으로 재판정한다: 라인 끝 주차는 항상 출발 라인의 끝 상태이므로
    // 상대 위치 유지 경로(isAtLineEnd)로 강제.
    const fromEndParked = this._cursorModel.bias === 'end'
      && (visualBounds === null || offset === visualBounds.start);
    if (fromEndParked) {
      const prevInfo = offset > 0 ? this._mapper.getLineInfoBySourceOffset(offset - 1) : null;
      if (prevInfo !== null) {
        currentLineInfo = prevInfo;
      }
      isAtLineStart = false;
      isAtLineEnd = true;
    }

    const flatIndex = this._toFlatLineIndex(currentLineInfo.columnIndex, currentLineInfo.lineIndex);
    const targetFlatIndex = flatIndex + direction;
    if (targetFlatIndex < 0 || targetFlatIndex >= this._mapper.totalLineCount) {
      return null;
    }

    const targetInfo = this._fromFlatLineIndex(targetFlatIndex);
    if (targetInfo === null) return null;

    const targetLineStart = this._mapper.getLineStartSourceOffset(targetInfo.columnIndex, targetInfo.lineIndex);
    if (targetLineStart === null) return null;
    const targetLineEnd = this._getLineEndSourceOffset(targetInfo.columnIndex, targetInfo.lineIndex);
    const targetVisualBounds = this._mapper.findVisualLineBounds(targetLineStart);
    const targetVisualEnd = targetVisualBounds && targetVisualBounds.start === targetLineStart
      ? targetVisualBounds.end - 1
      : targetLineEnd;

    if (isAtLineStart) {
      return targetLineStart;
    }
    if (isAtLineEnd) {
      const currentLineStart = this._mapper.getLineStartSourceOffset(currentLineInfo.columnIndex, currentLineInfo.lineIndex) ?? offset;
      const offsetInLine = offset - currentLineStart;
      return Math.min(targetLineStart + offsetInLine, targetVisualEnd);
    }

    const currentLineStart = this._mapper.getLineStartSourceOffset(currentLineInfo.columnIndex, currentLineInfo.lineIndex) ?? offset;
    const offsetInLine = offset - currentLineStart;
    return Math.min(targetLineStart + offsetInLine, targetVisualEnd);
  }

  /**
   * 컬럼/라인 인덱스를 전체 라인 기준 평탄화 인덱스로 변환한다.
   */
  private _toFlatLineIndex(columnIndex: number, lineIndex: number): number {
    let flat = 0;
    const columnContents = this._textFrame.model?.columnContents ?? [];
    for (let c = 0; c < columnIndex && c < columnContents.length; c++) {
      flat += columnContents[c].length;
    }
    return flat + lineIndex;
  }

  /**
   * 전체 라인 기준 평탄화 인덱스를 컬럼/라인 인덱스로 변환한다.
   */
  private _fromFlatLineIndex(flatIndex: number): { columnIndex: number; lineIndex: number } | null {
    const columnContents = this._textFrame.model?.columnContents ?? [];
    let remaining = flatIndex;
    for (let c = 0; c < columnContents.length; c++) {
      if (remaining < columnContents[c].length) {
        return { columnIndex: c, lineIndex: remaining };
      }
      remaining -= columnContents[c].length;
    }
    return null;
  }

  /**
   * 주어 라인에서 커서가 위치할 수 있는 최대 source offset을 반환한다.
   * endOfBlock 라인은 \n 위치(다음 라인 시작 - 1), 소프트 래핑 라인은
   * 라인 경계(다음 라인 시작 = 다음 라인 첫 글자 위 주차), 마지막 라인은
   * 텍스트 끝(content.length)이다.
   */
  private _getLineEndSourceOffset(columnIndex: number, lineIndex: number): number {
    const model = this._textFrame.model;
    if (!model) return 0;
    const content = this._getPlainText();
    if (typeof content !== "string") return 0;

    const lineStart = this._mapper.getLineStartSourceOffset(columnIndex, lineIndex);
    const columnContents = model.columnContents;
    const nextStart = this._findNextLineStart(columnContents, columnIndex, lineIndex);

    if (nextStart === null) {
      return content.length;
    }
    if (lineStart === null) {
      return Math.max(0, nextStart - 1);
    }
    // nextStart가 \n 바로 다음이면(현재 라인 endOfBlock) lineEnd는 \n 위치
    // (nextStart - 1)다. 소프트 래핑 라인의 경계는 커서가 다음 라인 첫 글자 위에
    // 주차하는 위치(nextStart)다.
    const isBlockEnd = content[nextStart - 1] === "\n";
    return isBlockEnd ? nextStart - 1 : nextStart;
  }

  /**
   * 다음 라인의 시작 source offset을 반환한다.
   */
  private _findNextLineStart(columnContents: TextLineData[][], columnIndex: number, lineIndex: number): number | null {
    // 같은 컬럼 내 다음 라인
    if (lineIndex + 1 < columnContents[columnIndex]?.length) {
      return this._mapper.getLineStartSourceOffset(columnIndex, lineIndex + 1);
    }
    // 다음 컬럼의 첫 라인
    if (columnIndex + 1 < columnContents.length && columnContents[columnIndex + 1].length > 0) {
      return this._mapper.getLineStartSourceOffset(columnIndex + 1, 0);
    }
    return null;
  }

  private _findLineStart(content: string, offset: number): number {
    let pos = offset - 1;
    while (pos >= 0 && content[pos] !== "\n") {
      pos--;
    }
    return pos + 1;
  }

  private _findLineEnd(content: string, offset: number): number {
    let pos = offset;
    while (pos < content.length && content[pos] !== "\n") {
      pos++;
    }
    return pos;
  }

  /**
   * 주어진 source offset이 속한 논리적 라인의 시작 source offset을 반환한다.
   * `findVisualLineBounds`와 달리 선행/후행 공백 제거에 영향받지 않는다.
   */
  private _getLogicalLineStart(offset: number): number {
    const info = this._mapper.getLineInfoBySourceOffset(offset);
    if (!info) return offset;
    return this._mapper.getLineStartSourceOffset(info.columnIndex, info.lineIndex) ?? offset;
  }

  /**
   * 주어진 source offset이 속한 논리적 라인의 끝 source offset을 반환한다.
   * 커서가 위치할 수 있는 마지막 offset(\n 위치 또는 텍스트 끝)이다.
   */
  private _getLogicalLineEnd(offset: number): number {
    const info = this._mapper.getLineInfoBySourceOffset(offset);
    if (!info) return offset;
    return this._getLineEndSourceOffset(info.columnIndex, info.lineIndex);
  }

  /**
   * End 키로 이동해야 할 라인 끝 offset을 반환한다.
   *
   * 규칙 (우선순위 순):
   * 1. `lineEnd`가 `\n` 위치거나 텍스트 끝이면 그대로 반환 — `\n`은 매핑이
   *    없는 위치이고, 텍스트 끝(`content.length`)은 endOfBlock phantom
   *    placement(`atEndOfChar: true`)가 이미 등록되어 있어 이 offset 자체가
   *    "마지막 가시 문자 오른쪽"을 의미한다. `+1`하면 매핑 밖 offset이 되어
   *    `_updateCursorPosition`이 line rect 폴백(라인 맨앞)으로 빠진다.
   * 2. `lineEnd`의 placement가 이미 `atEndOfChar: true`이면 그대로 반환 —
   *    trailing space로 끝나는 라인의 끝 offset은 후행 공백을 참조하는
   *    `atEndOfChar: true` placement가 있어 커서가 마지막 가시 문자 오른쪽에
   *    배치된다. `+1`하면 다음 라인 첫 글자 왼쪽(라인 경계 넘음)이 된다.
   * 3. `lineEnd`가 매핑된 가시 문자 위치이면 `+1` 반환 — preferLineEnd 조회로
   *    phantom end placement가 커서를 문자 오른쪽에 그린다.
   * 4. `lineEnd`가 매핑되지 않은 위치(\n, 생략된 공백)면 역방향으로 가장 가까운
   *    매핑된 위치 + 1을 반환.
   *
   * @param offset - 현재 커서 source offset
   * @returns End 키가 이동해야 할 라인 끝 source offset
   * @example
   * // 마지막 라인 끝 (텍스트 끝): endOfBlock phantom이 content.length에 있음
   * _getEndKeyOffset(5);  // plainText.length === 6 → 6 (그대로, +1 안 함)
   * // trailing space로 끝나는 중간 라인: placement가 atEndOfChar: true
   * _getEndKeyOffset(3);  // → 5 (그대로, 다음 라인으로 넘어가지 않음)
   * // 중간 라인 끝 (가시 문자 매핑, 다음 라인 첫 글자와 offset 공유)
   * _getEndKeyOffset(2);  // → 3 (+1, phantom end placement로 문자 오른쪽에 그림)
   */
  private _getEndKeyOffset(offset: number): number {
    const lineEnd = this._getLogicalLineEnd(offset);
    const plainText = this._textFrame.model?.plainText;
    // lineEnd가 \n 위치이면 그대로 반환 (\n 앞에서 멈춤)
    if (plainText?.[lineEnd] === "\n") {
      return lineEnd;
    }
    // lineEnd가 텍스트 끝이면 그대로 반환 — endOfBlock phantom placement가
    // lineEnd에 존재(atEndOfChar: true)하므로 +1하면 매핑 밖 offset이 되어
    // line rect 폴백(라인 맨앞)으로 빠진다.
    if (lineEnd >= (plainText?.length ?? 0)) {
      return lineEnd;
    }
    // lineEnd의 placement가 이미 atEndOfChar: true면 그대로 반환 —
    // trailing space로 끝나는 라인의 끝 offset은 후행 공백을 참조하는
    // placement로, 커서가 마지막 가시 문자 오른쪽에 배치된다.
    const lineEndPlacement = this._mapper.getCursorPlacement(lineEnd, true);
    if (lineEndPlacement?.atEndOfChar === true) {
      return lineEnd;
    }
    if (lineEndPlacement !== null) {
      return lineEnd + 1;
    }
    // lineEnd가 매핑되지 않은 위치(\n, 생략된 공백)면
    // 역방향으로 가장 가까운 매핑된 위치 + 1을 반환
    for (let back = lineEnd - 1; back >= 0; back--) {
      if (this._mapper.getCursorPlacement(back) !== null) {
        return back + 1;
      }
    }
    return lineEnd;
  }

  private _getPlainText(): string {
    const model = this._textFrame.model;
    if (!model) return this._taGetValue();
    // model.plainText는 캐시 getter — textContent setter에서 무효화되므로 항상 신선하다.
    // 키 입력마다 전체 인라인 콘텐츠를 재순회하던 O(N) inlineToPlain 호출을 제거한다.
    return model.plainText;
  }

  // ── textarea window 계약 (⑥ 근본 해법) ───────────────────────────────────
  // 스레드 프레임의 textarea가 story 전체(50k)를 value로 소유하면 매 키의
  // value 대입이 Blink 편집 컨트롤 트리를 재구성해 문서 전체 Layout을
  // 재계산한다 (실측: dirty 5,775/5,782, Layout 77ms — docs/PERFORMANCE.md §12
  // §8.0-⑥). window 모드는 textarea에 이 프레임의 배치 window만 주고,
  // 컨트롤러의 나머지 상태(offset/selection/runMap/model)는 기존 story 절대
  // 계약을 그대로 유지한다. 비-스레드 프레임은 contentFrom=0이라 항등
  // (기존 동작 byte-identical).
  //
  // 값 불변 불변식: textarea value === storyPlain.slice(windowStart, windowEnd).
  // 커서/selection 진입값은 항상 story 절대 — 게터가 즉시 절대로 돌려준다.

  /** 이 프레임 textarea의 value window 시작 (story 절대). 비-스레드는 0. */
  private _taWindowStart(): number {
    return this._textFrame.model?.isThreadtextFrame ? this._textFrame.model.contentFrom : 0;
  }

  /** 이 프레임 textarea의 value window 끝 (story 절대, 배타적). 비-스레드는 story 끝. */
  private _taWindowEnd(): number {
    const model = this._textFrame.model;
    if (!model?.isThreadtextFrame) return this._getPlainText().length;
    const tail = model.overflowContentFrom;
    // window 끝 = 배치 끝(overflow 시작). tail이 없으면(소진) story 끝이다 —
    // visibleChars로 자르면 말미 `\n`/스트립 공백이 편집 표면에서 사라진다.
    if (tail !== undefined && tail >= 0) return tail;
    return this._getPlainText().length;
  }

  /**
   * textarea value를 window 내용으로 설정한다 (값이 이미 일치하면 생략).
   * @param absoluteText - story 절대 plain 전체 (호출부가 이미 보유 시 재사용)
   * @throws 없음
   */
  private _taSetValue(absoluteText?: string): void {
    const full = absoluteText ?? this._getPlainText();
    const start = this._taWindowStart();
    const end = this._taWindowEnd();
    const windowText = full.slice(start, end);
    if (this._textarea.value !== windowText) {
      this._textarea.value = windowText;
    }
  }

  /**
   * 이 프레임 textarea가 소유한 window-local plain 값을 반환한다.
   *
   * IME diff 복구의 진실은 브라우저가 실제로 value에 반영한 값이다 — model
   * 슬라이스를 반환하면 `after === modelWin`이 항상 성립해 복구 분기가 죽고,
   * model 부재 시 `_getPlainText`와 상호 재귀로 stack overflow가 난다.
   *
   * @returns textarea.value (window-local plain)
   * @throws 없음
   * @example
   * // window [100, 110)에서 브라우저가 조합 1자를 더 반영한 경우
   * controller._taGetValue(); // "가나다라마바사아자차" (11자 — model window보다 1자 많음)
   */
  private _taGetValue(): string {
    return this._textarea.value;
  }

  /**
   * 커서/선택을 textarea에 반영한다 (절대 → window 로컬 변환).
   * @throws 없음 — 절대 오프셋이 window 밖이면 로컬 0으로 클램프
   */
  private _taSetSelection(): void {
    const start = this._taWindowStart();
    const sel = this._cursorModel.selection;
    if (sel) {
      const { start: s, end: e } = sel.normalized();
      this._textarea.setSelectionRange(
        Math.max(0, s.textOffset - start),
        Math.max(0, e.textOffset - start),
      );
    } else {
      this._textarea.setSelectionRange(
        Math.max(0, this._cursorModel.offset - start),
        Math.max(0, this._cursorModel.offset - start),
      );
    }
  }

  /**
   * textarea의 selection을 story 절대로 읽는다.
   * @returns { start, end } 절대 오프셋 쌍
   * @throws 없음
   */
  private _taReadSelection(): { start: number; end: number } {
    const start = this._taWindowStart();
    return {
      start: (this._textarea.selectionStart ?? 0) + start,
      end: (this._textarea.selectionEnd ?? 0) + start,
    };
  }

  /**
   * textarea의 window 로컬 텍스트를 직접 대입한다 — 절대 조립 없이 value에
   * 쓴다 (기존 `this._textarea.value = X` 코드의 window 호환 치환 대상).
   * @param windowText - window 로컬 텍스트
   * @throws 없음
   */
  private _taSetWindowText(windowText: string): void {
    // 값 대입이 Blink 편집 컨트롤의 내부 트리를 갱신한다 — window 크기(4.5k자)
    // 로 ⑥에서 강등된 이후의 잔여 비용이다 (실측: input 직후 rect 읽기 6.7ms —
    // docs/PERFORMANCE.md §12.3). setRangeText 국소 치환(L1-A)은 9% 완화에
    // 그쳤다 — Blink의 diff 갱신도 트리 dirty를 동일하게 만든다 (실측 반증).
    // 레이아웃 dirty 소진은 커밋 구간의 정상 레이아웃이라 배칭으로 제거 불가
    // — 레버 1 종결.
    this._textarea.value = windowText;
  }

  /**
   * textarea의 selection을 window 로컬 오프셋으로 직접 설정한다 — 절대 변환 없이
   * setSelectionRange를 호출한다 (기존 `setSelectionRange(a, b)` 치환 대상).
   * @param windowStart - window 로컬 시작
   * @param windowEnd - window 로컬 끝
   * @throws 없음
   */
  private _taSetSelectionWindow(windowStart: number, windowEnd: number): void {
    this._textarea.setSelectionRange(windowStart, windowEnd);
  }

  /**
   * 커서/선택/textarea 삼자를 story 절대 상태로 재동기화한다 — window 크기가
   * 변한 뒤(포커스 진입·커밋 동기·prefixed 재배치) 반드시 호출한다.
   * @throws 없음
   */
  private _taResyncAfterWindowChange(): void {
    this._taSetValue();
    this._taSetSelection();
  }

  /**
   * 편집 중인 문단에 외부에서 주입된 콘텐츠를 무음 반영한다.
   *
   * `data` setter가 편집 중(focused) 문단의 `model.textContent`를 직접 갱신하지
   * 않는 이유는 편집 컨트롤러의 textarea/runMap/커서가 모델과 따로 놀 수 있기
   * 때문이다. 이 메서드가 편집 상태까지 한 번에 재동기화한다:
   * 1. model.textContent 갱신 (dirty 후속 렌더는 호출부의 `scheduleRender()`가 처리)
   * 2. textarea 값과 런 맵을 모델 기준으로 재구축
   * 3. 커서 오프셋/선택 영역을 새 텍스트 길이로 클램핑
   *
   * 어떤 편집 이벤트도 발행하지 않는다 — 주 용도가 undo/redo 복원이므로,
   * 주입 자체가 새 변경으로 기록되어 히스토리 스택을 오염하는 것을 방지한다.
   * 렌더 갱신(`render-complete`)만 발생한다.
   *
   * IME 조합 중에는 조합 커밋 흐름(`_onCompositionEnd`)과 충돌하므로 무시한다 —
   * 조합 종료 후의 다음 주입부터 적용된다.
   *
   * @param content - 주입된 콘텐츠 (`string | (string | TextInlineData)[]`)
   * @returns 실제로 반영되었으면 `true` (조합 중이면 `false`)
   * @example
   * ```ts
   * // textFrame.data = {...data, content} 내부에서 편집 중 경로로 호출된다.
   * controller.applyExternalContent("외부에서 수정한 본문");
   * ```
   */
  applyExternalContent(content: string | (string | TextInlineData)[]): boolean {
    if (!this._textInput.canApplyExternalContent) return false;

    const model = this._textFrame.model;
    if (!model) return false;

    model.textContent = content;

    const { text, runMap } = inlineToPlain(model.textContent);
    this._runMap = runMap;
    // textarea 기록도 세션 정책을 따른다 — 조합 중에는 어차피 반환되지만,
    // 세션이 확정 직후(보류 flush 전)에 재호출되어도 네이티브 소유 textarea를
    // 덮지 않도록 보류 경로로 둔다(AC-BODY-3).
    this._textInput.syncTextarea(() => {
      // window 뷰 재동기 — undo/redo 주입도 이 프레임 window만 textarea에 반영한다.
      this._taSetValue(text);
      this._taSetSelection();
    });
    const plainLength = text.length;
    const sel = this._cursorModel.selection;
    if (sel) {
      const { start, end } = sel.normalized();
      const clamp = (offset: number): number => Math.max(0, Math.min(offset, plainLength));
      this._cursorModel.selection = SelectionRange.fromOffsets(clamp(start.textOffset), clamp(end.textOffset));
    } else {
      this._cursorModel.offset = Math.max(0, Math.min(this._cursorModel.offset, plainLength));
      this._cursorModel.bias = 'start';
    }

    return true;
  }

  // ═════════════════════════════════════════════════════════════════════
  // EditableTextSurface — 본문 표면 어댑터
  //
  // 논리 텍스트 = 스토리(스레드 프레임 포함) 또는 단일 프레임. 오프셋은 전부
  // story 절대 plain 공간이다. 기하는 mapper·engine이 환산한 px를 소비한다.
  // ═════════════════════════════════════════════════════════════════════

  /** 문서 엔진 해석 — 문서 호스트까지 상향 순회 (EditManager._storyEngine 동형). */
  private _surfaceDocumentEngine(): DocumentEngine | undefined {
    let el: Element | null = this._textFrame;
    while (el) {
      const host = el as unknown as { isDocumentHost?: () => boolean; engine?: DocumentEngine };
      if (host.isDocumentHost?.() === true) return host.engine;
      el = el.parentElement;
    }
    return undefined;
  }

  /** 논리 텍스트(스토리) 컨텍스트 — story id·체인 프레임 id·전체 평문. */
  private _surfaceStoryContext(): { storyId: string | null; frameIds: string[]; plainText: string } {
    const frameId = this._textFrame.id ?? "";
    const engine = this._surfaceDocumentEngine();
    if (engine !== undefined) {
      const stories = StoryEngine.validate(engine.data.stories);
      const slot = findStoryFrameSlot(stories, frameId);
      if (slot !== null) {
        const story = stories[slot.storyIndex];
        if (story !== undefined) {
          const frameIds = (story.textFrameIds ?? []).filter(
            (id) => engine.findEngineById(id) instanceof TextFrameEngine,
          );
          const head = engine.findEngineById(frameIds[0] ?? frameId);
          const plainText = head instanceof TextFrameEngine ? inlineToPlain(head.textContent).text : "";
          return { storyId: story.id ?? null, frameIds, plainText };
        }
      }
    }
    const frameEngine = this._textFrame.engine;
    const plainText = frameEngine !== undefined ? inlineToPlain(frameEngine.textContent).text : "";
    return { storyId: null, frameIds: [frameId], plainText };
  }

  /** @inheritdoc */
  get id(): string {
    return this._surfaceStoryContext().storyId ?? (this._textFrame.id ?? "");
  }

  /** @inheritdoc */
  get length(): number {
    return this._surfaceStoryContext().plainText.length;
  }

  /** @inheritdoc */
  getPlainText(start: number, end: number): string {
    const ctx = this._surfaceStoryContext();
    return excludeNoteTokenText(ctx.plainText, this._runMap, start, end);
  }

  /** @inheritdoc */
  replaceRange(start: number, end: number, text: string, insertStyle?: Partial<TextInlineStyle>): void {
    const model = this._textFrame.model;
    if (!model) return;
    const plainBefore = model.plainText;
    const prevRuns = this._runMap;
    // 원자 토큰(변수·각주·상호참조 등)이 삭제 범위와 겹치면 토큰 전체로 확장한다.
    const adjusted = deleteRangeFromRunMap(prevRuns, start, end);
    model.textContent = insertTextIntoInline(
      deleteTextFromInline(model.textContent, adjusted.adjustedDelStart, adjusted.adjustedDelEnd - adjusted.adjustedDelStart),
      adjusted.adjustedDelStart,
      text,
      insertStyle,
    );
    this._syncParagraphsOnSplice(model, plainBefore, adjusted.adjustedDelStart, adjusted.adjustedDelEnd - adjusted.adjustedDelStart, text);
    this._runMap = runMapFromContent(model.textContent);
    this._cursorModel.offset = adjusted.adjustedDelStart + text.length;
    this._cursorModel.bias = text.includes("\n")
      ? "start"
      : this._typingBoundaryBias(this._cursorModel.offset);
    this._cursorModel.selection = null;
    this._taResyncAfterWindowChange();
    this._textFrame.flushRender();
    this._updateCursorPosition();
    this._updateSelection();
    this._pruneOrphanedIfTokenRemoved(prevRuns, adjusted.adjustedDelStart, adjusted.adjustedDelEnd);
    this._emitStyleChange();
    this._manager._notifyTextChange(this);
    this._manager._notifyCursorMove(this);
  }

  /** @inheritdoc */
  cutRange(start: number, end: number): string {
    if (start >= end) return "";
    const model = this._textFrame.model;
    if (!model) return "";
    const ctx = this._surfaceStoryContext();
    const text = excludeNoteTokenText(ctx.plainText, this._runMap, start, end);
    if (text.length === 0) return "";

    const plainBefore = model.plainText;
    const prevRuns = this._runMap;
    model.textContent = deleteTextExcludingNoteTokens(model.textContent, prevRuns, start, end);
    this._syncParagraphsOnSplice(model, plainBefore, start, end - start, "");
    this._runMap = runMapFromContent(model.textContent);
    this._cursorModel.offset = start;
    this._cursorModel.bias = "start";
    this._cursorModel.selection = null;
    this._taResyncAfterWindowChange();
    this._textFrame.flushRender();
    this._updateCursorPosition();
    this._updateSelection();
    this._pruneOrphanedIfTokenRemoved(prevRuns, start, end);
    this._emitStyleChange();
    this._manager._notifyTextChange(this);
    this._manager._notifyCursorMove(this);
    return text;
  }

  /** @inheritdoc */
  getCursorRect(offset: number, bias: CursorBias): CursorRect | null {
    const placement = this._mapper.getCursorPlacement(offset, bias === "end");
    if (!placement) return null;
    const charRect = this._mapper.getCharRect(placement.sourceOffset);
    if (!charRect) return null;
    return {
      left: charRect.left + (placement.atEndOfChar ? charRect.width : 0),
      top: charRect.top,
      width: CURSOR_WIDTH_PX,
      height: charRect.height,
    };
  }

  /** @inheritdoc */
  hitTest(point: ViewportPoint): SurfaceHit | null {
    const offset = this.getOffsetFromPoint(point.x, point.y);
    return offset !== null ? { offset } : null;
  }

  /** @inheritdoc */
  getLineAt(offset: number): LogicalLine | null {
    const engine = this._textFrame.engine;
    if (!engine) return null;
    const contentFrom = engine.isThreadtextFrame ? engine.contentFrom : 0;
    for (const column of engine.cursorLineRanges) {
      for (const line of column) {
        const start = line.startOffset + contentFrom;
        const end = line.endOffset + contentFrom;
        if (offset >= start && offset < end) return { start, end };
      }
    }
    return null;
  }

  /** @inheritdoc */
  getSelectionRects(start: number, end: number): SelectionRect[] {
    return this._mapper
      .getTextRange(start, end)
      .map((r) => ({ left: r.left, top: r.top, width: r.width, height: r.height }));
  }

  /** @inheritdoc */
  getHosts(): readonly SurfaceHost[] {
    return this._surfaceStoryContext().frameIds.map((id) => ({ id }));
  }

  /** @inheritdoc */
  wordRangeAt(offset: number): TextRange | null {
    const range = findWordBoundaries(this._surfaceStoryContext().plainText, offset);
    return range.start === range.end ? null : range;
  }

  /** @inheritdoc */
  paragraphRangeAt(offset: number): TextRange | null {
    const plain = this._surfaceStoryContext().plainText;
    const idx = getBlockIndexAtPlainOffset(plain, offset);
    const range = getBlockRangesFromPlain(plain)[idx];
    return range ? { start: range.start, end: range.end } : null;
  }

  /** @inheritdoc */
  getInsertionStyle(offset: number): Partial<TextInlineStyle> {
    const engine = this._textFrame.engine;
    if (!engine) return {};
    const prevIsChar = offset > 0 && engine.plainText[offset - 1] !== "\n";
    const effective = prevIsChar
      ? engine.getEffectiveStyleAt(offset - 1)
      : engine.getEffectiveStyleAt(offset);
    return { ...effective };
  }

  /** @inheritdoc */
  getCommonStyle(start: number, end: number): StyleQueryResult {
    const engine = this._textFrame.engine;
    if (!engine) return { textStyle: {} };
    return { textStyle: { ...engine.getCommonStyleInRange(start, end) } };
  }

  /** @inheritdoc */
  getParagraphStyle(range: TextRange): ParagraphStyleQueryResult {
    const engine = this._textFrame.engine;
    if (!engine) return { paragraphStyle: {}, styleName: null };
    const pInfo = engine.getCommonBlockStyleNameInRange(range.start, range.end);
    return {
      paragraphStyle: engine.getCommonParagraphStyleInRange(range.start, range.end),
      styleName: pInfo.name,
    };
  }

  /** @inheritdoc */
  applyParagraphStyle(range: TextRange, patch: Partial<ParagraphStyle>): void {
    const model = this._textFrame.model;
    if (!model) return;
    this._applyParagraphPatch(range, (block) => {
      applyParagraphStyleOverridePatch(
        block,
        patch,
        model.effectiveParagraphStyle,
        model.data.styles,
      );
    });
  }

  /** @inheritdoc */
  applyParagraphStyleName(range: TextRange, name: string | null): void {
    this._applyParagraphPatch(range, (block) => {
      if (name === null) {
        delete block.styleName;
      } else {
        block.styleName = name;
      }
    });
  }

  /** @inheritdoc */
  commit(_reason: CommitReason): void {
    this._commitPendingInput();
  }

  private _applyParagraphPatch(
    range: TextRange,
    overlay: (block: ParagraphBlockStyle) => void,
  ): void {
    const model = this._textFrame.model;
    if (!model) return;
    const plain = model.plainText;
    const blockRanges = getBlockRangesFromPlain(plain);
    const startBlock = getBlockIndexAtPlainOffset(plain, range.start);
    const endBlock = getBlockIndexAtPlainOffset(plain, Math.max(range.start, range.end - 1));
    const next = normalizeParagraphBlocks(
      applyParagraphBlockOverlay(
        model.paragraphs,
        blockRanges.length,
        startBlock,
        endBlock,
        overlay,
      ),
    );
    model.paragraphs = next;
    this._textFrame.syncParagraphsFromModel(next);
    this._textFrame.flushRender();
    this._emitStyleChange();
    this._manager._notifyTextChange(this);
  }

  private _onInput(event: InputEvent): void {
    if (guardCompositionInput(this._textInput, event)) return;

    const model = this._textFrame.model;
    if (!model) return;

    // 원자 토큰 내부 커서 방어 — 커서를 경계로 스냅하고 입력을 차단(no-op)한다.
    // 클릭·setCursor·방향키가 모두 스냅하므로 정상 흐름에서는 도달하지 않는다.
    if (isOffsetInsideAtomicToken(this._runMap, this._cursorModel.offset)) {
      this._cursorModel.offset = snapOffsetOutsideAtomicToken(
        this._runMap,
        this._cursorModel.offset,
        'nearest',
      );
      this._taSetValue();
      this._taSetSelection();
      return;
    }

    // ⑥ window 계약: 사용자 입력 diff는 window 로컬 공간에서 계산한 뒤 절대로
    // 환산한다. before/after 양변 모두 window 슬라이스여야 동형 diff다.
    const winStart = this._taWindowStart();
    const winEnd = this._taWindowEnd();
    const before = this._getPlainText();
    const beforeWin = before.slice(winStart, winEnd);
    const after = this._textarea.value;
    const cursorAbs = this._cursorModel.offset;
    const cursorWin = Math.max(0, cursorAbs - winStart);

    const activeSelection = this._cursorModel.selection;
    if (activeSelection) {
      const { start, end } = activeSelection.normalized();
      const startOffset = start.textOffset;
      const endOffset = end.textOffset;

      let inserted = "";
      if (event.data !== null && event.data !== undefined) {
        inserted = event.data;
      }

      const insertedCount = inserted.length;
      const plainBefore = model.plainText;
      const prevRuns = this._runMap;
      // 원자 토큰 부분 선택 삭제 — 실제 평문 감쇠는 토큰 전체 확장 뒤의 길이다.
      const adjusted = deleteRangeFromRunMap(prevRuns, startOffset, endOffset);
      const adjustLen = adjusted.adjustedDelEnd - adjusted.adjustedDelStart;
      const newOffset = adjusted.adjustedDelStart + insertedCount;

      model.textContent = insertTextIntoInline(
        deleteTextFromInline(model.textContent, adjusted.adjustedDelStart, adjustLen),
        adjusted.adjustedDelStart,
        inserted,
        this._pendingState.value,
      );
      this._syncParagraphsOnSplice(model, plainBefore, adjusted.adjustedDelStart, adjustLen, inserted);
      this._runMap = runMapFromContent(model.textContent);
      // 커서 모델을 먼저 갱신한 뒤 textarea selection을 동기화한다 — _taSetSelection()은
      // _cursorModel을 읽으므로, 순서가 뒤집히면 대체된 선택 범위가 textarea에 남는다.
      this._cursorModel.offset = newOffset;
      this._pendingTypingBoundary = true;
      this._cursorModel.bias = this._typingBoundaryBias(newOffset);
      this._cursorModel.selection = null;
      this._taSetValue();
      this._taSetSelection();

      if (insertedCount === 1) {
        this._optimisticSpanUpdate(newOffset - 1, inserted);
      }

      // L-1 (감사 §2.2a — 키당 강제 리플로우 2회→1회): 동기 커서 갱신 대신 rAF
      // 스케줄. 같은 프레임의 rAF 커밋(_debouncedRender → postRender)이 커서를
      // 재배치하며, postRender의 _cancelCursorSelectionUpdate가 이 스케줄을 소비해
      // 갱신 1회로 수렴한다. 커밋 전 시각 피드백은 optimistic span이 담당한다.
      if (this._optimisticSpan) {
        this._scheduleCursorSelectionUpdate();
      }
      this._debouncedRender();
      this._emitStyleChange();
      if (adjustLen > 0) {
        this._pruneOrphanedIfTokenRemoved(prevRuns, adjusted.adjustedDelStart, adjusted.adjustedDelEnd);
      }
      return;
    }

    // window 밖 조합 삽입 방어 (결함 D 2차 — K7 재현): 조합이 프레임 배치
    // window 밖으로 성장하면 ta.value(⑥ 계약 — ta는 window 내용만 소유)에
    // 조합 문자열이 없고, Chromium의 조합 확정 후 기호 input이 ta의 클램프된
    // selection 위치(beforeWin 기준)에서 diff로 해석되어 **기호가 조합 확정
    // 문자열 앞에 삽입**된다 (사용자 보고 "조합 중 기호키 → 커서가 다음
    // 스레드로 넘어감"의 삽입 결함). 판정: 커서(window 로컬)가 ta.value
    // 길이보다 크면 커서가 ta 소유 범위 밖 — ta 기반 diff(beforeWin→after)를
    // 신뢰할 수 없다 — 커서 모델(model 진실, 조합 끝)을 삽입점으로 한다.
    const outOfWindow = cursorWin > this._taGetValue().length;
    if (outOfWindow) {
      const insertedRaw = event.data ?? '';
      if (insertedRaw.length > 0) {
        // 커서 모델은 글자 사이 경계를 가리킨다 — 삽입점 = 커서 위치 그대로
        // (ta.selection 기반 관행의 -1 보정 불요 — 실측: 커밋 후 커서 1119=
        // 조합 끝 경계, 삽입점도 1119여야 "...곡-" — -1이면 "고-곡").
        const spliceAtAbs = this._cursorModel.offset;
        const plainBefore = model.plainText;
        this._cursorModel.offset = spliceAtAbs + insertedRaw.length;
        this._cursorModel.bias = this._typingBoundaryBias(this._cursorModel.offset);
        model.textContent = insertTextIntoInline(model.textContent, spliceAtAbs, insertedRaw, this._pendingState.value);
        this._syncParagraphsOnSplice(model, plainBefore, spliceAtAbs, 0, insertedRaw);
        this._runMap = runMapFromContent(model.textContent);
        this._debouncedRender();
        this._emitStyleChange();
      }
      return;
    }

    if (beforeWin === after) return;

    // window 로컬 diff — 절대 변환은 winStart 일렬 이동(+winStart)이다.
    const change = this._computeTextChange(beforeWin, after, cursorWin);
    const deletedLen = change.deletedText?.length ?? 0;

    // 델타 경로: _computeTextChange의 removed/inserted는 같은 prefix 위치에서
    // 시작하므로, splice 위치 = newOffset - inserted.length 로 (삭제+삽입) 한 패스에 반영된다.
    const { text: insertedText, newOffset: newOffsetWin } = change;
    const spliceAt = newOffsetWin - insertedText.length + winStart;
    const plainBefore = model.plainText;
    const prevRuns = this._runMap;
    // 원자 토큰 부분 삭제 — 전체 확장 뒤의 실제 범위로 커서·문단 동기화를 보정한다.
    const adjusted = deleteRangeFromRunMap(prevRuns, spliceAt, spliceAt + deletedLen);
    const adjustLen = adjusted.adjustedDelEnd - adjusted.adjustedDelStart;
    const newOffset = adjusted.adjustedDelStart + insertedText.length;
    model.textContent = insertTextIntoInline(
      deleteTextFromInline(model.textContent, adjusted.adjustedDelStart, adjustLen),
      adjusted.adjustedDelStart,
      insertedText,
      this._pendingState.value,
    );
    this._syncParagraphsOnSplice(model, plainBefore, adjusted.adjustedDelStart, adjustLen, insertedText);
    this._runMap = runMapFromContent(model.textContent);
    if (adjustLen > 0) {
      this._pruneOrphanedIfTokenRemoved(prevRuns, adjusted.adjustedDelStart, adjusted.adjustedDelEnd);
    }
    this._cursorModel.offset = newOffset;
    this._pendingTypingBoundary = true;
    this._cursorModel.bias = this._typingBoundaryBias(newOffset);

    if (change.type === "insert" && change.text.length === 1) {
      this._optimisticSpanUpdate(newOffset - 1, change.text);
    } else if (change.type === "replace" && change.text.length === 1) {
      this._optimisticSpanUpdate(newOffset - 1, change.text);
    }

    // L-1 (감사 §2.2a — 키당 강제 리플로우 2회→1회): selection 교체 경로와 동일하게
    // rAF 스케줄로 병합 — postRender가 취소·재배치를 소유한다.
    if (this._optimisticSpan) {
      this._scheduleCursorSelectionUpdate();
    }
    this._debouncedRender();
    this._emitStyleChange();
  }

  private _replaceSelection(replacement: string): void {
    const model = this._textFrame.model;
    if (!model) return;

    if (typeof model.textContent !== "string" && !Array.isArray(model.textContent)) return;

    const activeSelection = this._cursorModel.selection;
    if (!activeSelection) return;

    const { start, end } = activeSelection.normalized();
    const plainBefore = model.plainText;
    const prevRuns = this._runMap;
    const adjusted = deleteRangeFromRunMap(prevRuns, start.textOffset, end.textOffset);
    const adjustLen = adjusted.adjustedDelEnd - adjusted.adjustedDelStart;

    model.textContent = insertTextIntoInline(
      deleteTextFromInline(model.textContent, adjusted.adjustedDelStart, adjustLen),
      adjusted.adjustedDelStart,
      replacement,
    );
    this._syncParagraphsOnSplice(model, plainBefore, adjusted.adjustedDelStart, adjustLen, replacement);
    this._pruneOrphanedIfTokenRemoved(prevRuns, adjusted.adjustedDelStart, adjusted.adjustedDelEnd);
    this._runMap = runMapFromContent(model.textContent);
    this._cursorModel.offset = adjusted.adjustedDelStart + replacement.length;
    this._cursorModel.bias = 'start';
    this._cursorModel.selection = null;
    this._taResyncAfterWindowChange();

    this._debouncedRender();
    this._emitStyleChange();
  }

  private _onCompositionStart(): void {
    this._compositionSession++;

    this._commitScheduler.cancel();
    if (this._textFrame.model?.hasPendingChanges) {
      this._textFrame.flushRender();
    }

    const model = this._textFrame.model;

    // 조합 시작 스냅샷은 선택 삭제 **이전** 내용이어야 한다 — 취소(compositioncancel)가
    // 조합 텍스트뿐 아니라 선택 구간까지 복원하게 한다(각주 §14.11과 동일 결함 — S-MECH).
    if (model) {
      this._compositionBeforeContent = this._getPlainText();
      this._compositionBeforeInlineContent = model.textContent;
      this._compositionBeforeParagraphs = model.paragraphs;
    } else {
      this._compositionBeforeContent = "";
      this._compositionBeforeInlineContent = "";
      this._compositionBeforeParagraphs = undefined;
    }

    let startOffset: number;
    if (this._cursorModel.selection) {
      const normalized = this._cursorModel.selection.normalized();

      if (model) {
        const plainBefore = model.plainText;
        const prevRuns = this._runMap;
        const adjusted = deleteRangeFromRunMap(prevRuns, normalized.start.textOffset, normalized.end.textOffset);
        model.textContent = deleteTextFromInline(model.textContent, adjusted.adjustedDelStart, adjusted.adjustedDelEnd - adjusted.adjustedDelStart);
        this._syncParagraphsOnSplice(model, plainBefore, adjusted.adjustedDelStart, adjusted.adjustedDelEnd - adjusted.adjustedDelStart);
        this._runMap = runMapFromContent(model.textContent);
        this._compositionPendingPrune = adjusted.adjustedDelStart < adjusted.adjustedDelEnd
          ? { prevRuns, delStart: adjusted.adjustedDelStart, delEnd: adjusted.adjustedDelEnd }
          : null;
        // 조합 시작 전 — 세션이 아직 조합 중이 아니므로 어댑터 직접 쓰기가
        // 허용된다(§4.3 — 네이티브 IME가 소유권을 가져가기 전).
        this._taResyncAfterWindowChange();
        startOffset = adjusted.adjustedDelStart;
      } else {
        startOffset = normalized.start.textOffset;
      }
    } else {
      const snapped = snapOffsetOutsideAtomicToken(this._runMap, this._cursorModel.offset);
      this._cursorModel.offset = snapped;
      startOffset = snapped;
    }

    // 조합 소유권 이전 — 선택 삭제·스냅샷 확정 후 세션이 시작 상태를 소유한다
    // (보류 큐가 남아 있으면 먼저 비운다).
    this._textInput.beginComposition(startOffset);
    this._cursorModel.selection = null;
    this._updateSelection();

    this._commitScheduler.cancel();
    this._wasFocused = false;
    // 조합 시작: selection 삭제로 엔진 텍스트가 변경된 경우만 렌더한다.
    // (커서 이동만의 조합 시작에서는 전체 renderText가 불필요하다)
    if (model?.hasPendingChanges) {
      this._textFrame.scheduleRender();
    }
    this._updateCursorPosition();
  }

  private _onCompositionUpdate(event: CompositionEvent): void {
    if (this._textInput.canWriteTextarea) return;

    const model = this._textFrame.model;
    if (model) {
      const start = this._textInput.compositionStartOffset;
      const data = event.data ?? "";
      const prevCompositionLen = this._textInput.compositionData.length;
      // 엔진 데이터는 매 음절 즉시 갱신하고, 표시도 즉시 디바운스 렌더로 커밋한다.
      // 조합 중 표시는 항상 엔진 렌더 경로다 — 조합 텍스트가 model.textContent에
      // 반영되어 있으므로 디바운스 렌더(rAF 프레임당 1회 병합)가 엔진 layoutText
      // 전체를 재계산하고 renderText diff가 결과를 화면에 반영한다. 과거
      // optimistic span 경로(라인 끝 근처 조합 시 _shiftFollowingSpans가 기존
      // span을 파트/컬럼 폭 밖으로 밀어냄 — overflow hidden에 가려질 뿐 데이터상
      // 라인 밖 배치)는 라인 폭 경계를 모르므로 근본적으로 올바르지 않아 제거했다.
      // 엔진 경로는 wrap·금칙·걸침·정렬을 정확히 계산한다. 영문 타이핑도 매 키마다
      // 동일 비용(_debouncedRender)을 지불하므로 조합의 프레임 비용은 영문 타이핑과
      // 동일 수준이다 (과거 지연 최적화의 "음절당 2회 렌더"는 scheduleRender
      // microtask + rAF 커밋의 이중 예약 때문이었고, 현재 _debouncedRender는
      // 프레당 1회로 병합되므로 재발하지 않는다).
      const plainBefore = model.plainText;
      model.textContent = insertTextIntoInline(
        deleteTextFromInline(model.textContent, start, prevCompositionLen),
        start,
        data,
        this._pendingState.value,
      );
      this._syncParagraphsOnSplice(model, plainBefore, start, prevCompositionLen, data);
      this._runMap = runMapFromContent(model.textContent);
      this._textInput.updateComposition(data);
      this._cursorModel.offset = start + data.length;
      this._cursorModel.bias = 'start';

      this._debouncedRender();
    } else {
      this._updateCursorPosition();
    }

    this._emitStyleChange();
  }

  private _onCompositionCancel(): void {
    this._textInput.cancelComposition();
    this._compositionPendingPrune = null;
    this._commitScheduler.cancel();

    const model = this._textFrame.model;
    if (model) {
      model.textContent = this._compositionBeforeInlineContent;
      this._runMap = runMapFromContent(model.textContent);
      if (model.paragraphs !== this._compositionBeforeParagraphs) {
        model.paragraphs = this._compositionBeforeParagraphs;
        this._textFrame.paragraphs = this._compositionBeforeParagraphs;
      }
      this._cursorModel.offset = this._textInput.compositionStartOffset;
      this._cursorModel.bias = 'start';
      this._taResyncAfterWindowChange();
      this._wasFocused = false;
      this._textFrame.flushRender();
      this._updateCursorPosition();
      this._manager._notifyTextChange(this);
      this._manager._notifyCursorMove(this);
    }
    this.normalizeNow();
    // 원상 복원이 마친 뒤 보류 textarea sync 1회 정착(§4.5 취소 순서 계약).
    this._textInput.flush("composition-cancel");
  }

  private _onCompositionEnd(_event: CompositionEvent): void {
    // update 경로가 기록한 조합 길이 — 세션 해제 **이전**에 캡처한다
    // (커서 계산의 이중 소스 중 하나 — 하단 주석 참조).
    const compositionEndLength = this._textInput.compositionData.length;
    this._textInput.endComposition();
    this._commitScheduler.cancel();

    const model = this._textFrame.model;
    if (!model) {
      this._flushCompositionPendingPrune();
      this._textInput.flush("composition-end");
      return;
    }
    if (typeof model.textContent !== "string" && !Array.isArray(model.textContent)) {
      this._flushCompositionPendingPrune();
      this._textInput.flush("composition-end");
      return;
    }

    const startOffset = this._textInput.compositionStartOffset;

    // 조합 diff는 window 로컬 공간 단일 소스다 (⑥): 조합 음절마다
    // `_onCompositionUpdate`가 model.textContent를 이미 반영하므로, 커밋 시점의
    // 양뷰(model plain 절대 / textarea window)는 **같은 상태의 두 뷰**다.
    // diff가 필요한 유일 케이스는 이벤트 순서상 model보다 textarea가 앞선 경우
    // (브라우저가 최종 치환을 먼저 반영)이며, window 슬라이스 차분(+winStart)으로
    // 반영한다. 절대 전체 재조립(plainToInline(afterAbs))은 window 모드에서
    // 조각(story 일부)을 전체 story로 갈아치우는 결함을 만든다 (실측: f1 조합
    // 커밋이 story를 window 1개 분량(1,114자)으로 축소 — grew -1,214).
    const winStart = this._taWindowStart();
    const winEnd = this._taWindowEnd();
    const beforeWin = this._compositionBeforeContent.slice(winStart, winEnd);
    // 조합 중 textarea는 window 끝을 초과할 수 있다 — 조합 텍스트가 배치
    // 끝(windowEnd, stale) 뒤에서 성장하면 ta.value가 window 슬라이스 길이를
    // 넘는다 (실측: after 1097 vs modelWin 1096 — 하 1자 초과). 초과분은
    // `_onCompositionUpdate`가 이미 model에 반영한 조합 내용이므로 diff에
    // 통째로 들어가 **조합 텍스트 중복 삽입**이 된다 (사용자 보고 "기존
    // 텍스트와 새 텍스트가 뒤섞임" — ㅎ→하 조합에서 하하). window 길이로
    // 클램프해 초과분을 diff에서 제외한다 — model은 update 경로가 진실을
    // 소유하므로 무손실.
    //
    // 반대 방향(after가 window보다 짧음 — 일부 IME가 조합 확정을 value에
    // 늦게 반영)은 원래 계약 그대로 유지한다: after 그대로 diff — 부족분이
    // 브라우저의 미반영분이므로.
    const windowLen = Math.max(0, winEnd - winStart);
    const rawAfter = this._taGetValue();
    const after = rawAfter.slice(0, windowLen);
    const composedLength = after.length - beforeWin.length;
    // 조합 길이의 이중 소스 병합 (실측: virtualization 데모 coverage 끝 조합
    // 중 기호 키 — 첫 정식 재현, 2026-10-03): 조합이 프레임 배치 window 밖으로
    // 성장하면 ta.value(window 슬라이스 ⑥ 계약)에 조합 문자열이 **없어**
    // composedLength = 0 — 커서가 조합 시작 위치로 역주행하고, 직후 기호
    // input(브라우저의 조합 확정 후 삽입)이 역주행 커서에 붙어 **기호가 조합
    // 확정 문자열 앞에 삽입**되며, 그 상태의 체인 재배치가 커서를 다음
    // 프레임으로 이관시킨다 (사용자 보고 "조합 중 기호키 → 커서가 다음
    // 스레드로 넘어감"). 조합 길이의 진단 소스는 update 경로
    // (_onCompositionUpdate가 매 음절 세션 compositionData에 기록하고 커서를
    // start + data.length로 세팅)다 — ta 기반 composedLength는 ta가 model보다
    // 앞선 케이스(브라우저가 최종 치환을 먼저 반영)에서만 크고, ta가 window
    // 밖 성장을 소유하지 못하는 결함 케이스에서는 작다 — max가 양방향에서
    // 정확한 조합 끝을 반환한다. 함수 첫 줄에서 클리어 전 캡처한
    // `compositionEndLength`를 사용한다 (클리어 후에는 항상 0).
    const compositionBasedLength = compositionEndLength;
    const composedEndLength = Math.max(compositionBasedLength, composedLength);
    const modelWin = model.plainText.slice(winStart, winEnd);

    if (after !== modelWin && after !== beforeWin) {
      // textarea가 model보다 앞서 있다 — window 차분을 절대 splice로 반영.
      const absDiff = this._computeTextChange(beforeWin, after, Math.max(0, this._cursorModel.offset - winStart));
      const absSpliceAt = absDiff.newOffset - absDiff.text.length + winStart;
      const absDeleteLen = absDiff.deletedText?.length ?? 0;
      const plainBefore = model.plainText;
      model.textContent = insertTextIntoInline(
        deleteTextFromInline(model.textContent, absSpliceAt, absDeleteLen),
        absSpliceAt,
        absDiff.text,
        this._pendingState.value,
      );
      this._syncParagraphsOnSplice(model, plainBefore, absSpliceAt, absDeleteLen, absDiff.text);
      this._runMap = runMapFromContent(model.textContent);
    }

    this._cursorModel.offset = startOffset + composedEndLength;
    this._cursorModel.bias = 'start';

    model.caretHint = this._cursorModel.offset;
    this._flushCompositionPendingPrune();
    this._taResyncAfterWindowChange();
    this._textFrame.flushRender();
    this._clearCompositionUnderline();
    this._updateCursorPosition();
    this._updateSelection();
    this._emitStyleChange();
    this._manager._notifyTextChange(this);
    this._manager._notifyCursorMove(this);
    this.normalizeNow();
    // 조합 커밋의 체인 재배치 후 이관 검사 (결정 실측, 2026-10-03): 이관 검사는
    // `_commitPendingInput`(input 경로)에만 존재했다 — 조합 커밋(이 경로)은
    // flushRender + notify 후 이관 검사를 발화하지 않아, 조합만으로 f1이
    // 넘쳐 커서가 다음 프레임 coverage에 들어가도 이관 없이 f1의 '밖 커서'로
    // 방치되고, 그 **다음 키(기호 삽입 input)의 커밋이 이관 검사를 대신
    // 발화**한다 — 사용자 보고 "조합 중 기호키 → 커서가 다음 스레드로
    // 넘어감" (실측 A/B 대조: 조합만 확정 — f1 유지, 조합+기호 —
    // CE 후 기호 input의 커밋에서 이관). `_commitPendingInput`과 동일 계약:
    // flush가 예약한 체인 재배치(queueMicrotask) 뒤에 소유 프레임 이관.
    if (model.isThreadtextFrame) {
      queueMicrotask(() => {
        if (!this._isFocused) return;
        this._transferCursorAcrossThreadBoundary();
      });
    }
    // window diff가 textarea를 읽고 엔진 커밋이 마친 뒤 보류 sync 1회
    // (§4.5 — flush가 diff보다 먼저면 조합 중복 삽입이 재발한다).
    this._textInput.flush("composition-end");
  }

  private _resetCompositionState(): void {
    this._textInput.cancelComposition();
  }

  /**
 * 조합 범위 [세션 compositionStartOffset, start + 세션 compositionData 길이)의
 * 엔진 렌더링 span에 밑줄 스타일을 적용한다.
   *
   * 조합 중인 텍스트가 model.textContent에 반영되어 엔진이 렌더링하므로,
   * 별도의 임시 span 없이 렌더링된 span에 스타일만 적용한다.
   */
  private _applyCompositionUnderline(): void {
    const start = this._textInput.compositionStartOffset;
    const len = this._textInput.compositionData.length;
    if (len === 0) return;

    const model = this._textFrame.model;
    if (!model) return;
    // 조합 중 밑줄은 **IME 피드백 마커**다 — 런 장식 설정과 무관하게 항상
    // 그린다 (§6.2 조합 표시 계약). `_applyOptimisticDecorations`에 런 스타일을
    // 전달하면 underline은 장식색 폴백 체인을 따르고 breakline은 런 설정 ON일
    // 때만 추가로 그려진다. 조합 밑줄 탐색은 렌더 span(프레임 로컬)과 비교한다
    // — compositionStart를 로컬로 환산한다 (스레드 프레임).
    const style = getStyleAtOffset(this._runMap, start);

    const columns = this._textFrame.querySelectorAll('x-layout-column');
    const localStart = model?.isThreadtextFrame
      ? start - model.contentFrom
      : start;
    for (const col of columns) {
      if (!col.shadowRoot) continue;
      const spans = col.shadowRoot.querySelectorAll<HTMLSpanElement>('span[data-source-offset]');
      for (const span of spans) {
        const rawOffset = span.dataset.sourceOffset;
        if (rawOffset === undefined) continue;
        const offset = parseInt(rawOffset, 10);
        if (offset >= localStart && offset < localStart + len) {
          if (span.dataset.temporary === 'true') continue;
          // 조합 경로 — forceUnderline=true로 IME 피드백 마커를 강제 활성한다.
          // 런 underline이 OFF여도 밑줄이 그려진다 (§6.2 표면 무관 계약 —
          // canvas 경로 getCompositionMarkerRects의 강제 활성과 동일).
          this._applyOptimisticDecorations(span, span.dataset.lineMaxFs !== undefined ? parseFloat(span.dataset.lineMaxFs) : this._getLineMaxFontSizeAt(offset), style, true);
        }
      }
    }
    this._compositionUnderlineApplied = true;
  }

  /**
   * 조합 종료 후 모든 span에서 밑줄 스타일을 제거한다.
   *
   * renderText의 diff 기반 span 재사용으로 밑줄이 남아 있을 수 있으므로
   * 명시적으로 제거해야 한다. canvas 편집 모드의 overlay도 함께 제거한다
   * (표면 무관 단일 해제 관문 — postRender·compositionend·compositioncancel·
   * destroy가 모두 이 메서드를 소비한다).
   *
   * @returns void
   * @throws 없음
   */
  private _clearCompositionUnderline(): void {
    if (!this._domEditing) {
      this._removeCompositionOverlay();
      return;
    }
    const columns = this._textFrame.querySelectorAll('x-layout-column');
    for (const col of columns) {
      if (!col.shadowRoot) continue;
      const spans = col.shadowRoot.querySelectorAll<HTMLSpanElement>('span[data-source-offset]');
      for (const span of spans) {
        for (const el of Array.from(span.querySelectorAll(':scope > div[data-deco-key^="opt-"]'))) {
          el.remove();
        }
      }
    }
    this._removeCompositionOverlay();
    this._compositionUnderlineApplied = false;
  }

  /**
   * canvas 편집 모드의 조합 밑줄 overlay를 shadow root에 생성한다.
   *
   * `<x-layout-selection>`과 동일한 shadow 소유 절대 배치 패턴이다 — 렌더
   * 서피스 스왑과 무관하며, 엔진 rect(mapper getCharRect — mm→px 변환 완료)를
   * 읽기 전용으로 소비한다. decoRects 조작이 아니다 (§28.4-3 계약 준수).
   *
   * @throws 없음 — shadow root 부재 시 아무 것도 하지 않는다
   */
  private _ensureCompositionOverlayEl(): void {
    if (this._compositionOverlayEl) return;
    const shadowRoot = this._textFrame.shadowRoot;
    if (!shadowRoot) return;
    const el = document.createElement('div');
    el.dataset.compositionOverlay = 'true';
    el.style.position = 'absolute';
    el.style.pointerEvents = 'none';
    el.style.width = '100%';
    el.style.height = '0';
    shadowRoot.appendChild(el);
    this._compositionOverlayEl = el;
  }

  /** 문단의 ppm을 조회한다 — mm→px 변환 헬퍼 (폴백·캐스팅은 공용 유틸 소유). */
  private _getMapperPpm(): number {
    return resolveTextFramePpm(this._textFrame);
  }

  /**
   * 조합 범위의 마커 밑줄 rect를 **엔진 게터**(`getCompositionMarkerRects`)에서
   * 산출해 overlay div에 그린다.
   *
   * 엔진 단일 소스 경로다 — 조합 마커의 기하(라인 하단 원점·두께·색상 폴백·
   * 트랙 병합)는 `_computeDecorations`와 동일 규칙을 엔진이 소유하고, 이
   * 메서드는 mm→px 변환과 DOM 배치만 수행한다. 구 구현(getCharRect 재조립)
   * 은 px top에 lineMaxFs(mm)를 단위 혼용으로 더해 글자 상단 ~30% 위치에 선이
   * 그려지는 결함을 만들었다(실측: decoTop 3.76px vs 하단 기대 14.88px) —
   * 컨트롤러 조립 경로 소거로 이 결함 클래스를 구조적으로 방어한다
   * (RULES §3 엔진 단일 소스).
   *
   * **IME 피드백 마커 계약**: underline은 런 장식 설정과 무관하게 항상
   * 그린다 — 조합 중임을 표시하는 마커다. breakline만 런 스타일 폴백 체인을
   * 따른다. 마커 색상은 런 underlineColor → 문단 underlineColor → 런 color →
   * 문단 color 폴백이며 모두 비어 있으면 ColorRegistry 기본색(K100 검정)으로
   * 렌더된다 (getCSSColor는 미등록 이름에도 항상 hex를 반환한다).
   *
   * 좌표계 계약: 엔진 rect는 지면 절대 mm — parentAbsRect 원점을 차감해 문단
   * 로컬 mm로 만들고 ppm으로 px 변환해 overlay(문단 shadow root 소유)에
   * 배치한다.
   *
   * @throws 없음 — 엔진 부재·미배치 오프셋 시 rect만 생략한다
   */
  private _renderCompositionOverlay(): void {
    this._ensureCompositionOverlayEl();
    const overlay = this._compositionOverlayEl;
    if (!overlay) return;

  const start = this._textInput.compositionStartOffset;
  const len = this._textInput.compositionData.length;
    const engine = this._textFrame.engine;
    if (!engine || len === 0) {
      overlay.replaceChildren();
      this._compositionUnderlineApplied = false;
      return;
    }

    // 엔진이 조합 범위의 마커 rect(지면 절대 mm)를 산출한다 — underline 강제
    // 활성·트랙 병합·색상 폴백은 엔진 단일 소스. 입력은 프레임-로컬 plain
    // 오프셋(contentFrom 미포함 — getCharRect와 동일 계약)이므로 story 절대
    // 커서 공간 오프셋을 로컬로 환산해 전달한다 (스레드 프레임; 비스레드는
    // contentFrom=0 항등). `_applyCompositionUnderline`의 DOM 경로와 동일 변환.
    const model = this._textFrame.model;
    const localStart = model?.isThreadtextFrame ? start - model.contentFrom : start;
    const markerRects = engine.getCompositionMarkerRects(localStart, len);
    if (markerRects.length === 0) {
      overlay.replaceChildren();
      this._compositionUnderlineApplied = false;
      return;
    }

    const parentAbsRect = engine.data?.parentAbsRect;
    const ppm = this._getMapperPpm();
    const absLeft = parentAbsRect?.absLeft ?? 0;
    const absTop = parentAbsRect?.absTop ?? 0;

    overlay.replaceChildren();
    for (const rect of markerRects) {
      const deco = document.createElement('div');
      deco.dataset.compositionDeco = rect.kind;
      deco.style.position = 'absolute';
      deco.style.left = `${(rect.x - absLeft) * ppm}px`;
      deco.style.top = `${(rect.y - absTop) * ppm}px`;
      deco.style.width = `${rect.width * ppm}px`;
      deco.style.height = `${rect.height * ppm}px`;
      if (rect.color === '') {
        const tfStyle = (this._textFrame as unknown as { model?: { effectiveTextStyle?: { color?: string; colorTint?: number; colorOverprint?: boolean } } } | null)
          ?.model?.effectiveTextStyle;
        const rawParentColorName = typeof tfStyle?.color === 'string' ? tfStyle.color : '';
        const effectiveTint = rect.colorTint ?? tfStyle?.colorTint;
        const parentColorCss = resolveTextFillCssColor(rawParentColorName, effectiveTint);
        deco.style.backgroundColor = parentColorCss ?? 'currentColor';
        const parentPaintResult = resolveDomSurfacePaint(this._textFrame, {
          kind: 'text-decoration',
          colorName: rawParentColorName,
          tint: effectiveTint,
          overprint: rect.colorOverprint ?? tfStyle?.colorOverprint,
          preResolvedCssColor: parentColorCss,
        });
        syncDomOverprintAttr(deco, parentPaintResult.overprintActive);
      } else {
        deco.style.backgroundColor = rect.color;
        const markerColorName = typeof rect.colorName === 'string' ? rect.colorName : '';
        const markerPaintResult = resolveDomSurfacePaint(this._textFrame, {
          kind: 'text-decoration',
          colorName: markerColorName,
          tint: rect.colorTint,
          overprint: rect.colorOverprint,
          preResolvedCssColor: rect.color,
        });
        syncDomOverprintAttr(deco, markerPaintResult.overprintActive);
      }
      overlay.appendChild(deco);
    }
    this._compositionUnderlineApplied = true;
  }

  /**
   * canvas 편집 모드의 조합 밑줄 overlay를 제거한다.
   *
   * @throws 없음
   */
  private _removeCompositionOverlay(): void {
    this._compositionOverlayEl?.remove();
    this._compositionOverlayEl = null;
    this._compositionUnderlineApplied = false;
  }

  /**
   * 타이핑이 라인 끝 경계에 착지했을 때의 커서 소유권(bias)을 결정한다.
   *
   * 입력 후 캐럿은 입력된 글자 바로 뒤(글자의 라인)에 그려져야 한다 — 새 글자가
   * 라인의 마지막 가시 글자가 되어 커서가 라인 끝 경계(소프트 래핑 경계·`\n`
   * 위치)에 놓이면 소유권은 입력된 글자의 라인('end')이고, 렌더가 라인 끝
   * 주차(phantom end placement, 말미 글자 우측)로 수렴한다. blanket 'start'면
   * same-line 가드가 phantom을 폐기해 글자는 원래 라인에 그려지고 커서만 다음
   * 라인 첫 글자 좌측에 그려지는 플래시가 발생한다.
   *
   * @param newOffset - 새 커서 offset
   * @returns 라인 끝 주차 착지면 'end', 그 외 'start'
   * @throws 없음
   */
  private _typingBoundaryBias(newOffset: number): 'start' | 'end' {
    const pe = this._mapper.getCursorPlacement(newOffset, true);
    if (pe && pe.sourceOffset === newOffset - 1 && pe.atEndOfChar) return 'end';
    return 'start';
  }

  /**
   * 두 소스 오프셋이 같은 논리 라인(컬럼·라인)에 속하는지 판정한다.
   * 라인 끝 주차 bias 확정에서 phantom 참조 글자와 직전 입력 글자의 라인 일치를
   * 판정하는 데 사용한다.
   *
   * @param a - 첫 오프셋
   * @param b - 둘째 오프셋
   * @returns 같은 라인이면 true
   * @throws 없음
   */
  private _isSameLine(a: number, b: number): boolean {
    const la = this._mapper.getLineInfoBySourceOffset(a);
    const lb = this._mapper.getLineInfoBySourceOffset(b);
    return la !== null && lb !== null &&
      la.columnIndex === lb.columnIndex && la.lineIndex === lb.lineIndex;
  }

  private _computeTextChange(
    before: string,
    after: string,
    cursorOffset: number,
  ): { type: "insert" | "delete" | "replace"; text: string; newOffset: number; deletedText: string } {
    if (before === after) {
      return { type: "insert", text: "", newOffset: cursorOffset, deletedText: "" };
    }

    // prefix/suffix greedy 스캔 후, 순수 삽입(removed 비어 있음)에서 greedy
    // prefix가 caret을 초과하면 caret으로 재분할한다 — caret은 삽입 지점의
    // 단일 소스이며, 동일 글자 런("ddddddd")의 caret 삽입이 greedy prefix로
    // 런 끝에 귀속되는 결함을 막는다. replace/delete(removed 존재)는
    // IME·선택 영역 귀속이 greedy 분할에 의존하므로 건드리지 않는다.
    const minLen = Math.min(before.length, after.length);
    let prefix = 0;
    while (prefix < minLen && before[prefix] === after[prefix]) prefix++;

    let suffix = 0;
    while (
      suffix < before.length - prefix &&
      suffix < after.length - prefix &&
      before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
    ) {
      suffix++;
    }

    const removed0 = before.slice(prefix, before.length - suffix);
    if (removed0.length === 0 && prefix > cursorOffset) {
      prefix = Math.min(cursorOffset, minLen);
      suffix = 0;
      while (
        suffix < before.length - prefix &&
        suffix < after.length - prefix &&
        before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
      ) {
        suffix++;
      }
    }

    const removed = before.slice(prefix, before.length - suffix);
    const inserted = after.slice(prefix, after.length - suffix);

    let type: "insert" | "delete" | "replace" = "replace";
    if (removed.length === 0) type = "insert";
    else if (inserted.length === 0) type = "delete";

    return {
      type,
      text: inserted,
      newOffset: prefix + inserted.length,
      deletedText: removed,
    };
  }

  private _optimisticSpanUpdate(sourceOffset: number, char: string): void {
    // canvas 편집 모드: span 트리가 없다 — 커밋 전 시각 피드백을 건너뛴다.
    // model.textContent는 이미 갱신되어 _debouncedRender(rAF)가 엔진 drawList
    // 재생성·페인트로 반영한다 (1프레임 지연 수용 — §28.1 계약).
    if (!this._domEditing) return;
    if (this._optimisticSpan && this._optimisticSpan.parentNode) {
      this._shiftFollowingSpans(this._optimisticSpan, -this._optimisticSpanWidthMm);
      this._optimisticSpan.remove();
    }
    this._optimisticSpan = null;
    this._optimisticSpanWidthMm = 0;
    this._mapper.invalidateSpanCache();

    if (!this._textFrame.model) return;

    const plainText = this._textFrame.model.plainText;

    const placement = this._mapper.getCursorPlacement(sourceOffset);

    // 낙관적 span은 삽입된 글자의 런 스타일을 사용한다. 호출 시점에 runMap이
    // model.textContent(삽입 반영됨)에서 재추출되었으므로 sourceOffset이
    // 삽입된 글자 자신의 런을 가리킨다 (insertTextIntoInline의 타이핑 연속성
    // 규칙상 직전 런 스타일을 이어받지만, 선택 영역 교체 등에서는 상이할 수 있다).
    const optimisticStyle = getStyleAtOffset(this._runMap, sourceOffset);

    // placement가 null: \n 바로 다음(새 라인 시작)이거나 빈 줄 시작.
    // 새 라인 시작인 경우 line div 첫 자식으로 삽입.
    if (!placement) {
      if (sourceOffset > 0 && plainText[sourceOffset - 1] === '\n') {
        this._insertOptimisticSpanAtLineStart(char, sourceOffset, optimisticStyle);
      }
      return;
    }

    const span = this._mapper.getSpanByOffset(placement.sourceOffset);

    // 삽입된 글자가 엔터 라인(\n) 바로 앞이면(말미 타이핑) placement 키가
    // 개행을 건너 다음 라인 첫 글자 span과 겹친다 — 그 span을 앵커로 쓰면
    // optimistic span(및 그 rect를 따르는 커서)이 다음 라인에 1프레임
    // 플래시된다. 같은 라인의 마지막 렌더된 글자로 재앵커해 뒤에 삽입한다.
    let anchorSpan = span;
    let anchorPlacement = placement;
    if (span && plainText[sourceOffset + 1] === '\n') {
      let off = sourceOffset - 1;
      let fallback: HTMLSpanElement | null = null;
      while (off >= 0) {
        const s = this._mapper.getSpanByOffset(off);
        if (s) {
          fallback = s;
          break;
        }
        off--;
      }
      if (fallback) {
        anchorSpan = fallback;
        anchorPlacement = { sourceOffset: off, atEndOfChar: true };
      }
    }
    const useSpan = anchorSpan;
    const usePlacement = anchorPlacement;
    if (!useSpan) return;

    // 우측/중앙 정렬 또는 Right Indent Tab이 포함된 라인에서는 optimistic span을
    // 생성하지 않는다. _shiftFollowingSpans/_computeTempSpanLeft은 좌측 정렬 가정
    // (오른쪽 밀어내기)으로 설계되어 방향이 반전된다. 대신 디바운스 렌더(같은 rAF
    // 프레임)에 맡긴다.
    const lineInfo = this._mapper.getLineInfoBySourceOffset(usePlacement.sourceOffset);
    const cursorLine = lineInfo
      ? this._textFrame.model.columnContents[lineInfo.columnIndex]?.[lineInfo.lineIndex]
      : null;
    const textAlign = this._textFrame.paragraphStyle?.textAlign || DEFAULT_TEXT_ALIGN;
    if ((textAlign === 'right' || textAlign === 'center')
      || cursorLine?.parts.some((part) => part.content.includes(RIGHT_INDENT_TAB_CHAR))) return;

    const newSpan = this._createOptimisticSpan(char, sourceOffset, optimisticStyle);
    const leftMm = this._computeTempSpanLeft(useSpan, usePlacement.atEndOfChar);
    if (leftMm !== undefined) {
      newSpan.style.position = 'absolute';
      newSpan.style.left = `${leftMm}mm`;
      newSpan.style.top = this._getOptimisticTopMm(sourceOffset, optimisticStyle);
    }
    if (usePlacement.atEndOfChar) {
      useSpan.after(newSpan);
    } else {
      useSpan.before(newSpan);
    }
    // 후속 span들을 임시 span 폭만큼 밀어냄
    const widthMm = this._computeTempSpanWidthMm(char, optimisticStyle);
    this._shiftFollowingSpans(newSpan, widthMm);
    this._optimisticSpanWidthMm = widthMm;
    this._optimisticSpan = newSpan;
  }

  /**
   * 임시 span(optimistic/composition)에 부여할 `left` 오프셋(mm)을 계산한다.
   *
   * charOffsets 경로(absolute 배치)에서는 임시 span이 기존 span을 밀어낼 수 없으므로,
   * 삽입 위치 기준 span의 `data-char-offset`과 `data-swidth`로부터 새 span의 x 좌표를 산출한다.
   *
   * 삽입 케이스:
   *  - `atEndOfChar === true`: 기존 span 이후 → `offset + swidth`
   *  - `atEndOfChar === false`: 기존 span 이전 → `offset` (기존 span의 위치를 임시 span이 차지)
   *  - 기준 span 없음(빈 파트/라인 시작): `0`
   *
   * @param anchorSpan - 삽입 기준 span (placement.sourceOffset의 span)
   * @param atEndOfChar - 기존 span의 끝에 삽입 여부
   * @returns `left` 오프셋(mm). charOffsets 경로가 아니면 `undefined`.
   */
  private _computeTempSpanLeft(anchorSpan: HTMLSpanElement | null, atEndOfChar: boolean): number | undefined {
    if (!anchorSpan) return 0;
    const offsetStr = anchorSpan.dataset.charOffset;
    if (offsetStr === undefined) return undefined;
    const offset = parseFloat(offsetStr);
    if (Number.isNaN(offset)) return undefined;
    if (!atEndOfChar) return offset;
    const swidthStr = anchorSpan.dataset.swidth;
    if (swidthStr === undefined) return offset;
    const swidth = parseFloat(swidthStr);
    if (Number.isNaN(swidth)) return offset;
    return offset + swidth;
  }

  /**
   * charOffsets 경로에서 임시 span 삽입/갱신 후 같은 파트 내 후속 span들의 `left`를 밀어낸다.
   *
   * absolute 배치에서는 in-flow 밀어내기가 불가능하므로, 임시 span의 폭 변화량만큼
   * 후속 span들의 `left`와 `data-char-offset`을 수동으로 이동시켜야 한다.
   * 그렇지 않으면 임시 span이 기존 글자 위에 겹쳐 보인다.
   *
   * @param tempSpan - 삽입된 임시 span
   * @param deltaMm - 이동량(mm). 양수=밀어내기, 음수=되돌리기, 0=불필요.
   */
  private _shiftFollowingSpans(tempSpan: HTMLSpanElement, deltaMm: number): void {
    if (deltaMm === 0) return;
    const partDiv = tempSpan.parentElement;
    if (!partDiv) return;

    let sibling = tempSpan.nextElementSibling as HTMLSpanElement | null;
    while (sibling) {
      if (sibling.dataset.charOffset !== undefined) {
        const curOffset = parseFloat(sibling.dataset.charOffset);
        if (!Number.isNaN(curOffset)) {
          const newOffset = curOffset + deltaMm;
          sibling.dataset.charOffset = String(newOffset);
          sibling.style.left = `${newOffset}mm`;
        }
      }
      sibling = sibling.nextElementSibling as HTMLSpanElement | null;
    }
  }

  /**
   * 임시 span의 폭(mm)을 계산한다.
   * 조합 중인 텍스트의 각 글자에 대해 `getCharWidths().swidth`를 합산.
   *
   * `inlineStyle`을 전달하면 letterSpacing/widthRatio/spaceRatio/fontSize의
   * 런 오버라이드가 폭에 반영된다. 미전달 시 문단 기본 폭을 사용한다
   * (기존 동작 — 스타일 없는 낙관적 렌더).
   *
   * @param text - 임시 span에 표시되는 텍스트 (조합 중인 문자열)
   * @param inlineStyle - 삽입 위치 런의 인라인 스타일 (선택)
   * @returns 폭(mm). 빈 문자열이면 0.
   */
  private _computeTempSpanWidthMm(text: string, inlineStyle?: TextInlineStyle): number {
    if (!text) return 0;
    const model = this._textFrame.model;
    if (!model) return 0;
    let total = 0;
    for (const ch of text) {
      const { swidth } = model.getCharWidths(ch, inlineStyle);
      total += swidth;
    }
    return total;
  }

  /**
   * source 오프셋이 속한 라인의 확정 `maxFontSize`(mm)를 반환한다.
   *
   * 낙관적(optimistic) span의 수직 하단 앵커 계산에 필요하다. 확정 렌더가
   * 아직 이번 입력을 반영하지 않았어도 직전 확정 라인 데이터를 기준으로
   * 반환하며, 확정 렌더 이후 diff 렌더링이 동일 규칙으로 다시 정렬한다.
   * 라인 데이터가 없으면 문단 기본 fontSize로 폴백한다.
   *
   * @param sourceOffset - 소스 텍스트 오프셋
   * @returns 라인 maxFontSize (mm). 라인 정보가 없으면 문단 기본 fontSize
   */
  private _getLineMaxFontSizeAt(sourceOffset: number): number {
    const model = this._textFrame.model;
    if (!model) return 0;
    const lineInfo = this._mapper.getLineInfoBySourceOffset(sourceOffset);
    const line = lineInfo ? model.columnContents[lineInfo.columnIndex]?.[lineInfo.lineIndex] : null;
    return line?.maxFontSize ?? model.fontSize;
  }

  /**
   * 낙관적(optimistic) span의 `top` 값을 계산한다.
   *
   * 확정 렌더 경로(`column.element.ts _applySpanStyle`)와 동일한 엔진 하단
   * 앵커 오프셋(`_getCharVerticalOffset` = 라인 maxFontSize − 글자 fontSize)을
   * 적용한다. 기존에는 `top: '0'` 하드코딩으로 라인 상단 기준 배치되어
   * 라인 높이보다 작은 글자 타이핑 시 확정 렌더까지 상단에 붙어 있었다.
   *
   * @param sourceOffset - 삽입 위치의 소스 텍스트 오프셋
   * @param inlineStyle - 삽입 위치 런의 인라인 스타일 (선택)
   * @returns CSS `top` 문자열 (mm). 라인 데이터가 없으면 '0'
   */
  private _getOptimisticTopMm(sourceOffset: number, inlineStyle?: TextInlineStyle): string {
    const model = this._textFrame.model;
    if (!model) return '0';
    const lineMaxFs = this._getLineMaxFontSizeAt(sourceOffset);
    const charFs = inlineStyle?.fontSize ?? model.fontSize;
    const topMm = model._getCharVerticalOffset(lineMaxFs, charFs);
    return topMm !== 0 ? `${topMm}mm` : '0';
  }

  /**
   * 낙관적(optimistic) 임시 span을 생성한다.
   *
   * `inlineStyle`이 있으면 `genCharStyleFlat`에 전달하여 런 폭
   * (letterSpacing/widthRatio/spaceRatio/fontSize 오버라이드)을 span에
   * 반영한다. 타이핑 연속성 규칙상 삽입 텍스트는 커서 직전 런 스타일을
   * 이어받으므로, 호출자가 `getStyleAtOffset`으로 조회해 전달한다.
   *
   * 라인이 확정되지 않은(이번 입력으로 라인 높이가 바뀔 수 있는) 상태라도
   * 직전 확정 렌더의 라인 데이터를 기준으로 하단 앵커 오프셋을 적용한다 —
   * 확정 렌더가 도착하면 diff 렌더링이 같은 규칙(`_getCharVerticalOffset`)으로
   * 다시 정렬하므로 시각 점프가 없다.
   *
   * @param char - 표시할 문자(열)
   * @param sourceOffset - 새 문자의 소스 오프셋
   * @param inlineStyle - 삽입 위치 런의 인라인 스타일 (선택)
   * @returns 생성된 span 요소
   */
  private _createOptimisticSpan(char: string, sourceOffset: number, inlineStyle?: TextInlineStyle): HTMLSpanElement {
    const model = this._textFrame.model;
    const span = document.createElement('span');
    // span의 data-source-offset은 렌더 공간(프레임 로컬)이다 — 절대 오프셋을
    // 기록하면 조합 밑줄 탐색(_applyCompositionUnderline)·렌더 diff와 어긋난다.
    const localOffset = model?.isThreadtextFrame
      ? sourceOffset - model.contentFrom
      : sourceOffset;
    span.dataset.sourceOffset = String(localOffset);
    span.dataset.temporary = "true";
    const lineMaxFs = this._getLineMaxFontSizeAt(sourceOffset);
    const charStyle = model?.genCharStyleFlat(char, inlineStyle, lineMaxFs);
    if (charStyle) {
      Object.assign<CSSStyleDeclaration, Partial<CSSStyleDeclaration>>(span.style, charStyle);
    }
    // 인라인 런 스타일 오버라이드: genCharStyleFlat은 치수/레이아웃 스타일만 반환하므로,
    // 폰트·색상 필드는 별도로 적용해야 한다. 이것이 없으면 조합 중 텍스트가
    // 문단 기본 스타일로 렌더링되어 인라인 스타일(굵게·색상 등)이 무시된다.
    this._applyOptimisticInlineOverrides(span, inlineStyle, model ?? null);
    // span에 실제 적용된 장평을 기록한다 — _updateCursorPosition가 시각 폭에서
    // 레이아웃 폭을 복원할 때 파싱한다. genCharStyleFlat과 동일 폴백 체인
    // (런 오버라이드 → 문단 effective → 1)이므로 적용값과 항상 일치한다.
    span.dataset.widthRatio = String(inlineStyle?.widthRatio ?? model?.widthRatio ?? 1);
    span.textContent = char;
    // underline/breakline 장식: 엔진 _computeDecorations와 동일 규칙(두께/y/색상)으로
    // 선 div를 그린다. textContent **이후에** 적용한다 — textContent 할당은 기존
    // 자식 노드를 모두 교체하므로 먼저 붙인 장식 div가 사라진다. 런 오버라이드가
    // 없어도 문단 effective 장식은 적용된다(확정 렌더 폴백과 동일).
    if (model) {
      const eff = model.effectiveTextStyle;
      const ulOn = (inlineStyle?.underline ?? eff.underline) === true;
      const blOn = (inlineStyle?.breakline ?? eff.breakline) === true;
      if (ulOn || blOn) {
        this._applyOptimisticDecorations(span, lineMaxFs, inlineStyle);
      }
    }
    return span;
  }

  /**
   * 낙관적 span에 인라인 스타일 오버라이드 필드를 적용한다.
   * column.element.ts의 `_applyInlineOverrides`와 동일한 로직이지만,
   * optimistic span은 column의 렌더 경로를 거치지 않으므로 여기서 직접 적용한다.
   *
   * 장식 필드(underline/breakline/outline)도 적용한다 — 조합 중 글자에도
   * 확정 시 적용될 스타일이 모두 보여야 한다는 요구. `outline`은
   * `genCharStyleFlat`이 `webkitTextStroke`로 반환하지만, 런 오버라이드가
   * 문단 effective와 다르면(런에 undefined여도 문단 effective > 0이면)
   * 이 경로가 폴백 값을 다시 쓴다. `underline`/`breakline`은 엔진 산출
   * mm rect 장식(`_computeDecorations` 규칙과 동일 두께/y)으로
   * `_applyOptimisticDecoration`이 그린다 — CSS text-decoration은 사용하지
   * 않는다 (확정 렌더 장식선 rect와 두께/위치가 다르기 때문).
   *
   * @param span - 스타일을 적용할 낙관적 span 요소
   * @param inlineStyle - 인라인 런 스타일 (undefined면 문단 기본값 사용)
   * @param model - TextFrameEngine 인스턴스 (fontSize 기본값 확인용)
   */
  private _applyOptimisticInlineOverrides(
    span: HTMLSpanElement,
    inlineStyle: TextInlineStyle | undefined,
    model: TextFrameEngine | null,
  ): void {
    const declared = model?.declaredTextStyle;
    const inherit: Partial<InheritStyle> = model?.inheritStyle ?? {};
    const fillPaint = resolveTextRunPaint(inlineStyle, declared, inherit, "color");
    const outlinePaint = resolveTextRunPaint(inlineStyle, declared, inherit, "outline");
    const outlineEm = inlineStyle?.outline ?? declared?.outline ?? inherit.outline ?? 0;
    const fs = inlineStyle?.fontSize ?? model?.fontSize ?? 0;
    const fillCss = resolveTextFillCssColor(fillPaint.name, fillPaint.tint);
    const outlineKey = resolveImplicitBlackColorName(outlinePaint.name);
    const outlineStrokeMm = computePositiveOutlineStrokeMm(outlineEm, fs);
    const hasValidOutlineSize = outlineStrokeMm !== undefined;
    const outlineCss =
      hasValidOutlineSize && !isSkippableTextOutlineColorName(outlinePaint.name)
        ? resolveOptionalCssColor(outlineKey, outlinePaint.tint)
        : undefined;
    const fillPaintResult = resolveDomSurfacePaint(this._textFrame, {
      kind: "text-fill",
      colorName: fillPaint.name,
      tint: fillPaint.tint,
      overprint: fillPaint.overprint,
      preResolvedCssColor: fillCss,
    });
    const outlinePaintResult = resolveDomSurfacePaint(this._textFrame, {
      kind: "text-outline",
      colorName: outlineKey,
      tint: outlinePaint.tint,
      overprint: outlinePaint.overprint,
      preResolvedCssColor: outlineCss,
      geometryVisible: hasValidOutlineSize,
    });
    const fillOverprintActive = fillPaintResult.overprintActive;
    const outlineOverprintActive = outlinePaintResult.overprintActive;

    if (!inlineStyle) {
      syncDomOverprintAttr(span, fillOverprintActive || outlineOverprintActive);
      return;
    }

    if (inlineStyle.fontFamily) {
      span.style.fontFamily = inlineStyle.fontFamily;
    }
    if (inlineStyle.fontWeight !== undefined) {
      span.style.fontWeight = String(inlineStyle.fontWeight);
    }
    if (inlineStyle.fontStyle !== undefined) {
      span.style.fontStyle = inlineStyle.fontStyle;
    }
    const hasColorOverride =
      inlineStyle.color !== undefined ||
      inlineStyle.colorTint !== undefined ||
      inlineStyle.colorOverprint !== undefined;
    if (hasColorOverride) {
      span.style.color = fillCss ?? "";
    }
    const hasExplicitOutlineColor = Boolean(
      inlineStyle.outlineColor?.trim() ||
        declared?.outlineColor?.trim() ||
        inherit?.outlineColor?.trim(),
    );
    const hasOutlineOverride =
      inlineStyle.outline !== undefined ||
      inlineStyle.outlineColor !== undefined ||
      inlineStyle.outlineColorTint !== undefined ||
      inlineStyle.outlineColorOverprint !== undefined ||
      (!hasExplicitOutlineColor &&
        isPositiveFiniteNumber(outlineEm) &&
        (inlineStyle.color !== undefined ||
          inlineStyle.colorTint !== undefined ||
          inlineStyle.colorOverprint !== undefined));
    if (hasOutlineOverride) {
      span.style.webkitTextStroke =
        outlineStrokeMm !== undefined && outlineCss !== undefined && outlineCss !== 'transparent'
          ? `${outlineStrokeMm}mm ${outlineCss}`
          : '';
    }
    if (inlineStyle.fontSize !== undefined && inlineStyle.fontSize !== model?.fontSize) {
      span.style.fontSize = `${inlineStyle.fontSize}mm`;
      span.style.lineHeight = `${inlineStyle.fontSize}mm`;
      span.style.display = 'inline-block';
      span.style.height = `${inlineStyle.fontSize}mm`;
    }
    syncDomOverprintAttr(span, fillOverprintActive || outlineOverprintActive);
  }

  /**
   * 낙관적 span에 underline/breakline 장식선 div를 붙인다.
   *
   * 엔진 `_computeDecorations`의 산출 규칙과 동일 기하를 사용한다:
   * - 두께 = `max(fontSize × DECORATION_THICKNESS_RATIO, DECORATION_MIN_THICKNESS_MM)`
   * - 밑줄 y = 글자 em frame 하단 − 두께 (`lineMaxFontSize − 두께`)
   * - 취소선 y = 글자 em frame 중앙 − 두께/2 (`lineMaxFontSize/2 − 두께/2`)
   * - 색상/tint/overprint = `resolveTextDecorationPaint` 단일 소스
   *   (엔진 `_computeDecorations`와 동일 레이어 결합 규칙)
   *
   * 선 div는 span 내부에 `position: absolute; left: 0; width: 100%`로
   * 배치되며, span이 `position: absolute`(charOffsets 경로) 또는
   * `position: relative`(flexbox 경로)라는 전제가 필요하다.
   * 확정 렌더가 도착하면 임시 span과 함께 제거되고 엔진 rect로 교체된다.
   *
   * @param span - 장식선을 붙일 낙관적 span
   * @param lineMaxFontSize - 라인의 최대 폰트 크기 (mm)
   * @param inlineStyle - 런 스타일 (undefined면 문단 effective 폴백)
   * @param forceUnderline - true면 underline을 런 설정과 무관하게 강제 활성
   *   (조합 밑줄 경로 전용 — IME 피드백 마커 계약 §6.2). 기본 false — 런 장식
   *   경로(optimistic span 생성)의 의미론(런 설정 ON만 표시)을 보존한다.
   * @returns void
   */
  private _applyOptimisticDecorations(
    span: HTMLSpanElement,
    lineMaxFontSize: number,
    inlineStyle: TextInlineStyle | undefined,
    forceUnderline: boolean = false,
  ): void {
    const model = this._textFrame.model;
    if (!model) return;
    const eff = model.effectiveTextStyle;
    const declared = model.declaredTextStyle;
    const inherit: Partial<InheritStyle> = model.inheritStyle ?? {};
    const fs = inlineStyle?.fontSize ?? eff.fontSize ?? lineMaxFontSize;
    const thickness = Math.max(fs * DECORATION_THICKNESS_RATIO, DECORATION_MIN_THICKNESS_MM);

    const fillPaint = resolveTextRunPaint(inlineStyle, declared, inherit, "color");
    const ulPaint = resolveTextDecorationPaint(inlineStyle, declared, inherit, "underline");
    const blPaint = resolveTextDecorationPaint(inlineStyle, declared, inherit, "breakline");
    const kinds: Array<{
      kind: 'underline' | 'breakline';
      on: boolean;
      colorName: string;
      colorTint: number;
      colorOverprint: boolean | undefined;
      y: number;
    }> = [
      {
        kind: 'underline',
        // 조합 경로(forceUnderline=true)는 IME 피드백 마커로 런 설정과 무관하게
        // 항상 그린다 — canvas 경로 getCompositionMarkerRects의 강제 활성과 동일
        // 표면 무관 계약 (§6.2). 런 장식 경로(기본 false)는 런 설정을 따른다.
        on: forceUnderline || (inlineStyle?.underline ?? eff.underline) === true,
        colorName: ulPaint.name,
        colorTint: ulPaint.tint,
        colorOverprint: ulPaint.overprint,
        y: lineMaxFontSize - thickness,
      },
      {
        kind: 'breakline',
        on: (inlineStyle?.breakline ?? eff.breakline) === true,
        colorName: blPaint.name,
        colorTint: blPaint.tint,
        colorOverprint: blPaint.overprint,
        y: lineMaxFontSize / 2 - thickness / 2,
      },
    ];

    for (const { kind, on, colorName, colorTint, colorOverprint, y } of kinds) {
      const decoKey = `opt-${kind}`;
      const existing = span.querySelector<HTMLDivElement>(`:scope > div[data-deco-key="${decoKey}"]`);
      if (!on) {
        if (existing) existing.remove();
        continue;
      }
      const rawColorName = typeof colorName === 'string' ? colorName : '';
      const hasExplicitColorName = rawColorName.trim() !== '';
      const resolvedCss = hasExplicitColorName ? resolveOptionalCssColor(rawColorName, colorTint) : undefined;
      const effectiveDecoColorName = hasExplicitColorName ? rawColorName : fillPaint.name;
      const effectiveDecoCss = hasExplicitColorName
        ? resolvedCss
        : resolveTextFillCssColor(effectiveDecoColorName, colorTint);
      const cssColor = !hasExplicitColorName
        ? (effectiveDecoCss ?? 'currentColor')
        : (resolvedCss ?? '');
      const isHiddenDeco =
        isSkippableImplicitBlackPaintColorName(effectiveDecoColorName) || effectiveDecoCss === 'transparent';
      let decoEl = existing;
      if (!decoEl) {
        decoEl = document.createElement('div');
        decoEl.dataset.decoKey = decoKey;
        decoEl.style.position = 'absolute';
        decoEl.style.left = '0';
        decoEl.style.width = '100%';
        decoEl.style.pointerEvents = 'none';
        span.appendChild(decoEl);
      }
      const needTop = `${y}mm`;
      const needHeight = `${thickness}mm`;
      const decoPaintResult = resolveDomSurfacePaint(this._textFrame, {
        kind: 'text-decoration',
        colorName: effectiveDecoColorName,
        tint: colorTint,
        overprint: colorOverprint,
        preResolvedCssColor: effectiveDecoCss,
        geometryVisible: !isHiddenDeco,
      });
      syncDomOverprintAttr(decoEl, decoPaintResult.overprintActive);
      const needDisplay = isHiddenDeco ? 'none' : '';
      if (decoEl.style.display !== needDisplay) decoEl.style.display = needDisplay;
      if (decoEl.style.top !== needTop) decoEl.style.top = needTop;
      if (decoEl.style.height !== needHeight) decoEl.style.height = needHeight;
      if (decoEl.style.backgroundColor !== cssColor) decoEl.style.backgroundColor = cssColor;
    }
  }

  /**
   * \n 바로 다음 위치(새 라인 시작)에 optimistic span을 삽입한다.
   *
   * sourceOffset이 속한 라인의 line div를 찾아, 그 div의 첫 자식으로
   * optimistic span을 삽입한다. 빈 라인인 경우 line div 자체를 생성하여
   * 컬럼에 추가한 뒤 span을 삽입한다.
   *
   * @param char - 삽입할 문자
   * @param sourceOffset - 새 문자의 소스 오프셋 (\n 바로 다음)
   * @param inlineStyle - 삽입 위치 런의 인라인 스타일 (선택)
   * @throws - model이 없으면 아무 동작도 하지 않음
   * @returns - 없음 (void)
   *
   * @example
   * // 텍스트가 "가나\n" 이고 커서가 \n 다음(sourceOffset=3)에 있을 때
   * // '다' 입력 → _insertOptimisticSpanAtLineStart('다', 3)
   * // → 새 라인의 line div 첫 자식으로 '다' span 삽입
   */
  private _insertOptimisticSpanAtLineStart(char: string, sourceOffset: number, inlineStyle?: TextInlineStyle): void {
    if (!this._domEditing) return;
    const lineInfo = this._mapper.getLineInfoBySourceOffset(sourceOffset);
    if (!lineInfo) return;

    const columns = this._textFrame.querySelectorAll('x-layout-column');
    const column = columns[lineInfo.columnIndex];
    if (!column || !column.shadowRoot) return;

    const lineDivs = Array.from(column.shadowRoot.children).filter(
      (child): child is HTMLDivElement => child.tagName === 'DIV',
    );
    const lineDiv = lineDivs[lineInfo.lineIndex];
    if (lineDiv) {
      const partDiv = lineDiv.querySelector('div');
      const container = partDiv instanceof HTMLElement ? partDiv : lineDiv;
      const newSpan = this._createOptimisticSpan(char, sourceOffset, inlineStyle);
      // 라인 시작 삽입 — 파트 첫 자식이므로 offset 0
      newSpan.style.position = 'absolute';
      newSpan.style.left = '0mm';
      newSpan.style.top = this._getOptimisticTopMm(sourceOffset, inlineStyle);
      container.insertBefore(newSpan, container.firstChild);
      // 후속 span들을 임시 span 폭만큼 밀어냄
      const widthMm = this._computeTempSpanWidthMm(char, inlineStyle);
      this._shiftFollowingSpans(newSpan, widthMm);
      this._optimisticSpanWidthMm = widthMm;
      this._optimisticSpan = newSpan;
    }
  }

  private _debouncedRender(): void {
    // 텍스트 변경 직후 _notifyTextChange가 동기 디스패치되고, 구독자(LayoutEditor의
    // 데이터 동기화 핸들러 등)가 즉시 element.data → engine.extractData를 읽는다.
    // textContent setter의 _dirty는 render()의 layoutText()에서만 커밋되므로,
    // dirty가 남은 채 이벤트를 쏘면 extractData dirty 가드가 throw된다.
    // 따라서 커밋(render)과 이벤트 발행을 rAF 프레임에서 1회로 병합한다 —
    // 연속 타이핑 시 키 입력당 layoutText 전체 재배치가 프레임당 1회로 수렴하고,
    // 대기 구간의 시각 피드백은 optimistic span이 담당한다.
    this._commitScheduler.schedule();
  }

  /**
   * 보류 중인 텍스트 입력을 커밋하고 구독자에게 변경을 알린다.
   *
   * 커밋(`flushRender` → `layoutText`)과 `textChange`/`cursorMove` 발행은
   * 반드시 이 순서대로 한 프레임 안에서 실행되어야 한다 — 커밋 전에 이벤트를
   * 발행하면 구독자의 `engine.extractData` dirty 가드가 throw된다. 변경이
   * 없으면 이벤트 없이 배치 렌더링에만 참여한다.
   *
   * @returns void
   */
  private _commitPendingInput(): void {
    this._wasFocused = this._isFocused;
    const model = this._textFrame.model;
    if (model?.hasPendingChanges) {
      model.caretHint = this._cursorModel.offset;
      this._textFrame.flushRender();
      this._manager._notifyTextChange(this);
      this._manager._notifyCursorMove(this);
      // 스레드 타이핑 흐름 넘김: flushRender가 예약한 스레드 체인 재배치가
      // 마이크로태스크(requestThreadRelayout)에서 실행된 뒤, 커서가 이
      // 프레임의 새 coverage 밖이 되었으면 소유 프레임으로 이관한다 —
      // head 끝에서 타이핑이 f2 영역을 채우면 커서가 따라간다.
      if (model.isThreadtextFrame) {
        queueMicrotask(() => {
          if (!this._isFocused) return;
          this._transferCursorAcrossThreadBoundary();
        });
      }
    } else {
      this._textFrame.scheduleRender();
    }
  }

  private _updateCursorPosition(): void {
    const offset = this._cursorModel.offset;

    // overflow 시 textarea가 컨테이너 밖에 배치되어 브라우저가
    // 포커스/입력 시 스크롤을 유발하는 것을 방지하기 위해
    // textarea 위치를 textFrame visible 영역으로 클램핑.
    const scale = this._manager.scale || 1;
    const visibleHeightPx = this._textFrame.getBoundingClientRect().height / scale;
    const clampTop = (top: number): number => {
      if (visibleHeightPx <= 0) return top;
      return Math.max(0, Math.min(top, visibleHeightPx - 1));
    };

    const hasVisibleSelection = this._cursorModel.selection !== null &&
      this._cursorModel.selection.anchor.textOffset !== this._cursorModel.selection.focus.textOffset;
    const cursorVisible = this._isFocused && !hasVisibleSelection;

    if (this._optimisticSpan && this._optimisticSpan.parentNode) {
      const spanRect = this._optimisticSpan.getBoundingClientRect();
      const textFrameRect = this._textFrame.getBoundingClientRect();
      const localLeft = (spanRect.left - textFrameRect.left) / scale;
      const visualWidth = spanRect.width / scale;
      // 낙관적 span은 런 widthRatio 오버라이드가 적용된 scale을 가진다.
      // 생성 시점에 기록된 dataset.widthRatio(적용된 장평)로 레이아웃 폭을 복원한다.
      const wrApplied = Number(this._optimisticSpan.dataset.widthRatio);
      const widthRatio = Number.isFinite(wrApplied) && wrApplied > 0
        ? wrApplied
        : (this._textFrame.model?.widthRatio ?? 1);
      const layoutWidth = widthRatio > 0 ? visualWidth / widthRatio : visualWidth;
      const layoutRight = localLeft + layoutWidth;
      this._cursorEl.top = (spanRect.top - textFrameRect.top) / scale;
      this._cursorEl.left = layoutRight;
      this._cursorEl.height = spanRect.height / scale;
      this._cursorEl.visible = cursorVisible;
      this._textarea.style.top = `${clampTop((spanRect.top - textFrameRect.top) / scale)}px`;
      this._textarea.style.left = `${localLeft}px`;
      return;
    }

    // 지연 렌더 대기 중(hasPendingChanges=true)에는 _mapper/engine이 직전
    // 레이아웃 상태(stale)이므로 새 offset으로 좌표를 재계산하지 않는다 —
    // rAF 커밋 후 postRender()가 _mapper 재구축 뒤 정확한 위치로 갱신한다.
    if (this._textFrame.model?.hasPendingChanges) {
      return;
    }

    // 기본 조회에서 preferLineEnd=true: 라인 끝 문자 다음 offset에서 phantom end placement를 우선하여
    // 커서가 라인 끝 문자의 오른쪽에 배치되도록 한다.
    let placement = this._resolveBiasedPlacement(offset, this._cursorModel.bias);

    // placement가 없는 경우(빈 줄 시작, offset=0 등): 폴백 체인(IME 조합 → line rect → first column)
    if (!placement) {
      if (this._applyCursorFallbackPlacement(offset, clampTop, cursorVisible)) return;
      this._cursorEl.visible = false;
      return;
    }

    this._renderCursorAtPlacement(placement, clampTop, cursorVisible);
  }

  /**
   * bias 소유권 판정 리졸버 (RULES §2.9-4 소유권 환원).
   *
   * 입력은 `(offset, bias)`이고 출력은 "bias 소유 라인에 그려질 placement"뿐이다
   * (계약: EDITING_TEXT.md §5 — "커서는 항상 bias 소속 라인에만 그려진다").
   * 결함 서술 주석의 6겹 폴백 계단에서 겹3(same-line 가드)과 겹4(default 재가드)가
   * 이 함수로 환원되었다.
   *
   * 판정 구조:
   * 1. `getCursorPlacement(offset, true)` — preferLineEnd 기본 조회. 라인 끝 경계
   *    offset은 phantom end placement(이전 라인 끝 글자, atEndOfChar)를 반환한다.
   * 2. bias `'end'`는 이전 라인 끝 소속이므로 phantom이 정상 — 그대로 반환.
   * 3. bias `'start'`는 다음 라인 시작 소속이므로, placement의 라인 소속이 offset
   *    소속과 다르면 phantom을 폐기한다. placement가 offset과 같은 라인이면
   *    phantom이 offset을 가리지 않는다 — 그대로 반환 (verify-canvas-parity 계약:
   *    라인 중간 offset은 placement 소속 라인을 이동시키지 않는다).
   * 4. default 재가드: `getCursorPlacement(offset, false)`의 소속 라인이 offset
   *    소속과 다르면(구멍 채우기 패스가 이전 라인 끝을 참조하는 케이스 — leading
   *    space 라인 시작) placement null을 반환해 line rect 폴백으로 떨어뜨린다.
   *
   * 개행(\n) 경계 예외: offset 자체가 `\n` 위치면 phantom end placement가
   * 클릭·주차 대상 위치(말미 글자 우측) 그 자체다 — bias 'start'로 폴백하면
   * 개행 뒤 첫 글자 좌측(다음 라인)으로 밀려 "엔터 라인의 마지막" 클릭·주차
   * 계약이 깨진다. 이 예외는 bias 소유권 판정 내부에 있다 — 가드 위에 얹힌
   * 별도 렌더링 조건이 아니다 (엔터 라인 경계 offset은 `\n`을 소유하는 라인의
   * endOffset이며, bias 'start'여도 이 위치의 소유 라인은 `\n` 라인이다).
   *
   * 순수 조회 함수 — 커서 DOM·textarea에 쓰지 않는다 (RULES §2.9-2: 판정과
   * 렌더링의 분리. 렌더링은 `_renderCursorAtPlacement`가 소유).
   *
   * @param offset - 커서 plain 오프셋
   * @param bias - 커서 주차 소속 ('start' = 다음 라인 시작, 'end' = 이전 라인 끝)
   * @returns bias 소유 라인의 placement, 폴백 대상이면 null
   * @throws 없음
   * @example
   * // "ABCDEFG\nXYZ" (라인 0 = A..G\n, 라인 1 = X..Z)
   * // bias 'end' @ offset 7(\n): phantom {sourceOffset: 6, atEndOfChar} — G 우측
   * _resolveBiasedPlacement(7, 'end');   // → { sourceOffset: 6, atEndOfChar: true }
   * // bias 'start' @ offset 7: phantom의 라인(0) ≠ offset 소속 라인(1) → 폐기,
   * // default placement {sourceOffset: 7}은 라인 1 소속 → 반환
   * _resolveBiasedPlacement(7, 'start'); // → { sourceOffset: 7, atEndOfChar: false }
   * // offset 3 = '\n' (엔터 라인 말미 클릭·주차): bias 'start'여도 phantom 유지
   * _resolveBiasedPlacement(3, 'start'); // → { sourceOffset: 2, atEndOfChar: true } (\n 라인 소유)
   */
  private _resolveBiasedPlacement(offset: number, bias: CursorBias): CursorPlacement | null {
    const placement = this._mapper.getCursorPlacement(offset, true);
    if (!placement) return null;
    if (bias === 'end') return placement;

    const plainText = this._textFrame.model?.plainText ?? '';
    const enterBoundary = plainText[offset] === '\n';
    if (enterBoundary) return placement;

    const offsetLine = this._mapper.getLineInfoBySourceOffset(offset);
    const placementLine = this._mapper.getLineInfoBySourceOffset(placement.sourceOffset);
    const sameLine = offsetLine !== null && placementLine !== null &&
      offsetLine.columnIndex === placementLine.columnIndex &&
      offsetLine.lineIndex === placementLine.lineIndex;
    if (sameLine) return placement;

    // phantom이 다른 라인을 참조 — bias 'start' 소유권으로 폐기하고 default로 재판정
    const defaultPlacement = this._mapper.getCursorPlacement(offset, false);
    if (!defaultPlacement) return null;
    const defaultLine = this._mapper.getLineInfoBySourceOffset(defaultPlacement.sourceOffset);
    const defaultSameLine = offsetLine !== null && defaultLine !== null &&
      offsetLine.columnIndex === defaultLine.columnIndex &&
      offsetLine.lineIndex === defaultLine.lineIndex;
    return defaultSameLine ? defaultPlacement : null;
  }

  /**
   * placement가 없을 때의 폴백 체인 — 렌더링 정책 (커서 textarea/커서 요소에 씀).
   *
   * 리졸버(`_resolveBiasedPlacement`)가 null을 반환한 경우(빈 줄 시작, offset=0,
   * 소유 라인 부재 등)에만 진입한다. 순서:
   * 1. IME 조합 시작 위치 — 조합 중 커서 offset은 조합 텍스트 끝을 가리키며,
   *    rAF 커밋 직후(stale mapper) placement가 없으면 조합 시작 위치로 폴백한다.
   * 2. line rect — placement 없이 라인 정보만 있으면 라인 rect + textAlign 분기로
   *    배치한다 (RULES §2.2 빈 공간 클릭 / §2.3 공백 zero-height 계약).
   * 3. first column rect — offset=0이고 라인 rect도 없으면 첫 컬럼 rect.
   * 전부 실패하면 커서를 숨긴다.
   *
   * @param offset - 커서 plain 오프셋
   * @param clampTop - textarea top 클램프 함수 (textFrame visible 높이 기준)
   * @param cursorVisible - 커서 가시 여부 (포커스 + 선택 없음)
   * @returns 배치했으면 true, 전 폴백 실패 시 false (호출자가 커서 숨김)
   * @throws 없음
   * @example
   * // 빈 줄 시작(offset=라인 시작, placement null) → line rect 폴백
   * if (!placement) {
   *   if (this._applyCursorFallbackPlacement(offset, clampTop, cursorVisible)) return;
   *   this._cursorEl.visible = false;
   * }
   */
  private _applyCursorFallbackPlacement(
    offset: number,
    clampTop: (top: number) => number,
    cursorVisible: boolean,
  ): boolean {
    // IME 조합 중: 커서 offset이 조합 텍스트 끝을 가리킨다. rAF 커밋 직후
    // mapper 재구축 전(또는 stale mapper) 상태에서 placement가 없으면 조합 시작
    // 위치의 placement로 폴백한다 — 커서가 조합 텍스트가 표시될 지점에 머문다.
    //
    // 라인 끝 성장 예외 (결함 A, virtualization 실측): 조합 문자열이 프레임
    // visible 커버리지 끝을 넘어 성장 중이면(라인 끝에서 연속 조합), offset은
    // 엔진이 아직 배치하지 않은 미래 텍스트를 가리켜 startPlacement조차 아니라
    // **커서가 조합 시작 위치로 뒤로 점프**한다 (실측: 라인 끝 조합 28키 —
    // 키20 placement 642.5px 정상 → 키22부터 plc null → 커서가 조합 시작
    // 위치(504.1px)로 역주행·고정). 조합 중 커서는 텍스트 흐름 끝에 있어야
    // 하므로, 조합이 시작 위치보다 크게 성장했으면 현재 프레임이 그릴 수 있는
    // 마지막 위치 — 마지막 visible 글자의 atEndOfChar 주차 — 로 폴백한다.
    // 커밋 시 체인 재배치 + 프레임 이관이 커서를 정착시킨다
    // (`_commitPendingInput` → `_transferCursorAcrossThreadBoundary`).
    if (!this._textInput.canWriteTextarea && this._textInput.compositionStartOffset > 0) {
      const grewBeyondStart = offset > this._textInput.compositionStartOffset;
      if (grewBeyondStart) {
        const model = this._textFrame.model;
        const contentFrom = model?.contentFrom ?? 0;
        const visibleChars = (model as unknown as { visibleChars?: number })?.visibleChars ?? 0;
        // 커버리지 끝 boundary — 로컬 visibleChars(라인 소속 판정상 마지막
        // 라인의 next start)가 phantom end 주차를 반환한다.
        const lastVisible = contentFrom + visibleChars;
        if (visibleChars > 0) {
          const endPlacement =
            this._mapper.getCursorPlacement(lastVisible, true) ??
            this._mapper.getCursorPlacement(lastVisible);
          if (endPlacement) {
            const endRect = this._mapper.getCharRect(endPlacement.sourceOffset);
            if (endRect) {
              const endTop = endRect.height <= 1 ? this._resolveFallbackTop(endPlacement.sourceOffset, endRect.height) : endRect.top;
              this._cursorEl.top = endTop;
              this._cursorEl.left = endPlacement.atEndOfChar ? endRect.left + endRect.width : endRect.left;
              this._cursorEl.height = endRect.height;
              this._cursorEl.visible = cursorVisible;
              this._textarea.style.top = `${clampTop(endRect.top)}px`;
              this._textarea.style.left = `${this._cursorEl.left}px`;
              return true;
            }
          }
        }
      }
      const startPlacement =
        this._mapper.getCursorPlacement(this._textInput.compositionStartOffset, true) ??
        this._mapper.getCursorPlacement(this._textInput.compositionStartOffset);
      if (startPlacement) {
        const startRect = this._mapper.getCharRect(startPlacement.sourceOffset);
        if (startRect) {
          const startTop = startRect.height <= 1 ? this._resolveFallbackTop(startPlacement.sourceOffset, startRect.height) : startRect.top;
          this._cursorEl.top = startTop;
          this._cursorEl.left = startPlacement.atEndOfChar ? startRect.left + startRect.width : startRect.left;
          this._cursorEl.height = startRect.height;
          this._cursorEl.visible = cursorVisible;
          this._textarea.style.top = `${clampTop(startRect.top)}px`;
          this._textarea.style.left = `${this._cursorEl.left}px`;
          return true;
        }
      }
    }

    const lineInfo = this._mapper.getLineInfoBySourceOffset(offset);
    if (lineInfo !== null) {
      const lineRect = this._mapper.getLineRect(lineInfo.columnIndex, lineInfo.lineIndex);
      if (lineRect) {
        const caretXMm = this._textFrame.model?.getEmptyLineCaretXMm(lineInfo.columnIndex, lineInfo.lineIndex) ?? null;
        let left: number;
        if (caretXMm !== null) {
          left = lineRect.left + caretXMm * this._getMapperPpm();
        } else {
          const textAlign = this._textFrame.paragraphStyle?.textAlign || DEFAULT_TEXT_ALIGN;
          if (textAlign === 'center') {
            left = lineRect.left + lineRect.width / 2;
          } else if (textAlign === 'right') {
            left = lineRect.left + lineRect.width;
          } else {
            left = lineRect.left;
          }
        }
        const fontSize = this._mapper.getFirstColumnRect()?.fontSize ?? lineRect.height;
        this._cursorEl.top = lineRect.top + (lineRect.height - fontSize) / 2;
        this._cursorEl.left = left;
        this._cursorEl.height = fontSize;
        this._cursorEl.visible = cursorVisible;
        this._textarea.style.top = `${clampTop(lineRect.top)}px`;
        this._textarea.style.left = `${left}px`;
        return true;
      }
    }

    if (offset === 0) {
      const firstCol = this._mapper.getFirstColumnRect();
      if (firstCol) {
        const caretXMm = this._textFrame.model?.getEmptyLineCaretXMm(0, 0) ?? null;
        const left = caretXMm !== null ? firstCol.left + caretXMm * this._getMapperPpm() : firstCol.left;
        this._cursorEl.top = firstCol.top;
        this._cursorEl.left = left;
        this._cursorEl.height = firstCol.fontSize;
        this._cursorEl.visible = cursorVisible;
        this._textarea.style.top = `${clampTop(firstCol.top)}px`;
        this._textarea.style.left = `${left}px`;
        return true;
      }
    }

    return false;
  }

  /**
   * 확정된 placement로 커서 요소와 textarea를 렌더링한다.
   *
   * height≈0 span(공백 문자) 처리: `getCharRect`의 `rect.height <= 1`이면
   * `_resolveFallbackTop()`으로 커서 top을 결정한다. `rect.top - cursorHeight`를
   * 사용하지 않는다 — 라인 끝 스페이스에서 위 라인으로 커서가 올라가는 버그
   * 방지 (RULES §2.3).
   *
   * @param placement - 리졸버가 확정한 배치
   * @param clampTop - textarea top 클램프 함수
   * @param cursorVisible - 커서 가시 여부
   * @throws 없음
   * @example
   * // 리졸버 통과 배치 렌더
   * const placement = this._resolveBiasedPlacement(offset, this._cursorModel.bias);
   * if (placement) this._renderCursorAtPlacement(placement, clampTop, cursorVisible);
   */
  private _renderCursorAtPlacement(
    placement: CursorPlacement,
    clampTop: (top: number) => number,
    cursorVisible: boolean,
  ): void {
    const rect = this._mapper.getCharRect(placement.sourceOffset);
    if (!rect) {
      this._cursorEl.visible = false;
      return;
    }

    const useFallback = rect.height <= 1;
    const cursorHeight = useFallback ? (this._mapper.getFirstColumnRect()?.fontSize ?? rect.height) : rect.height;
    const cursorTop = useFallback ? this._resolveFallbackTop(placement.sourceOffset, cursorHeight) : rect.top;
    this._cursorEl.top = cursorTop;

    this._cursorEl.left = placement.atEndOfChar ? rect.left + rect.width : rect.left;
    this._cursorEl.height = cursorHeight;
    this._cursorEl.visible = cursorVisible;

    this._textarea.style.top = `${clampTop(rect.top)}px`;
    this._textarea.style.left = `${rect.left}px`;
  }

  /**
   * 공백 등 height≈0인 span에서 커서 top을 결정한다.
   *
   * 우선순위:
   * 1. 인접한 일반 문자(sourceOffset ± 1)의 `rect.top` — 같은 라인에 가시 문자가 있으면 가장 정확
   * 2. sourceOffset이 속한 라인 div의 `getLineRect().top` — 라인 div는 height≈0 span과 무관하게
   *    `lineHeight` 높이를 가지므로 올바른 top을 반환
   * 3. `getCharRect(sourceOffset).top` — height≈0 span이라도 top은 라인 상단과 거의 일치
   * 4. `getFirstColumnRect().top` — 빈 단락 등의 최종 폴백
   *
   * @param sourceOffset - 커서가 참조하는 source offset (placement.sourceOffset)
   * @param cursorHeight - 폴백 없을 때 사용할 커서 높이 (현재 사용하지 않음, 시그니처 호환 유지)
   * @returns 커서 top (textFrame local coordinate, 픽셀)
   * @example
   * // offset 1715가 height=0인 스페이스 span이고, 같은 라인에 '다'(1713)가 있으면
   * // '다'의 rect.top(368)을 반환한다.
   * const top = this._resolveFallbackTop(1715, 15);
   */
  private _resolveFallbackTop(sourceOffset: number, _cursorHeight: number): number {
    // 1. 인접한 일반 문자의 top 사용
    const offsets = [sourceOffset - 1, sourceOffset + 1];
    for (const off of offsets) {
      if (off < 0) continue;
      const neighborRect = this._mapper.getCharRect(off);
      if (neighborRect && neighborRect.height > 1) {
        return neighborRect.top;
      }
    }

    // 2. sourceOffset이 속한 라인 div의 top 사용
    // height≈0 span은 같은 라인의 가시 문자와 동일한 라인 div에 속하므로
    // 라인 div의 top이 정확한 커서 top이다.
    const lineInfo = this._mapper.getLineInfoBySourceOffset(sourceOffset);
    if (lineInfo) {
      const lineRect = this._mapper.getLineRect(lineInfo.columnIndex, lineInfo.lineIndex);
      if (lineRect && lineRect.height > 0) {
        return lineRect.top;
      }
    }

    // 3. height≈0 span 자체의 rect.top 사용
    // 라인 div를 찾지 못한 경우, span 자체의 top은 라인 상단과 거의 일치한다.
    const rect = this._mapper.getCharRect(sourceOffset);
    if (rect && rect.top >= 0) {
      return rect.top;
    }

    // 4. 빈 단락 등의 최종 폴백
    const firstCol = this._mapper.getFirstColumnRect();
    return firstCol?.top ?? 0;
  }

  private _updateSelection(): void {
    if (!this._cursorModel.selection) {
      this._selectionEl.setRanges([]);
      this._manager._scheduleThreadMaskSync();
      return;
    }

    const { start, end } = this._cursorModel.selection.normalized();
    const ranges = this._mapper.getTextRange(start.textOffset, end.textOffset);
    this._selectionEl.setRanges(ranges);
    this._manager._scheduleThreadMaskSync();

    this._cursorEl.visible = false;
  }

  /**
   * 뷰포트 좌표(x, y)에서 가장 가까운 텍스트 위치의 소스 오프셋을 반환한다.
   *
   * 더블클릭 등 외부 이벤트에서 클릭 위치를 커서 오프셋으로 변환할 때 사용한다.
   * 내부적으로 `TextEditCoordinateMapper.getNearestOffsetFromPoint()`를 호출한다.
   *
   * @param x - 뷰포트 기준 x 좌표 (clientX)
   * @param y - 뷰포트 기준 y 좌표 (clientY)
   * @returns 가장 가까운 텍스트 위치의 소스 오프셋. 매핑할 수 없으면 `null`
   *
   * @example
   * ```ts
   * const offset = controller.getOffsetFromPoint(event.clientX, event.clientY);
   * if (offset !== null) {
   *   controller.setCursor({ textOffset: offset });
   *   controller.focus();
   * }
   * ```
   */
  getOffsetFromPoint(x: number, y: number): number | null {
    const result = this._mapper.getNearestOffsetFromPoint(x, y);
    return result ? result.textOffset : null;
  }

  private _pruneOrphanedIfTokenRemoved(prevRuns: RunMap, delStart: number, delEnd: number): void {
    if (delStart >= delEnd) return;
    const hadLongDocToken = prevRuns.some(
      (r) => r.start < delEnd && r.end > delStart && isLongDocTokenRun(r),
    );
    if (!hadLongDocToken) return;
    this._textFrame.flushRender();
    this._manager.pruneOrphanedLongDocEntries();
  }

  private _snapOffsetOutsideVariable(offset: number): number {
    return snapOffsetOutsideAtomicToken(this._runMap, offset, 'nearest');
  }

  /**
   * @internal `EditManager.insertTextVariable` 위임 진입점
   *
   * @param kind - 삽입할 변수 토큰 종류
   * @returns 삽입 성공 여부 (텍스트 모델이 없으면 `false`)
   * @throws 없음
   */
  _insertTextVariable(kind: TextVariableKind): boolean {
    const pageEl = this._textFrame.closest('x-layout-page') as { engine?: { variableContext?: PageVariableContext } } | null;
    const ctxVal = resolveVariableContextValue(pageEl?.engine?.variableContext, kind);
    const displayStr = ctxVal && ctxVal.length > 0 ? ctxVal : canonicalizeVariablePlaceholder(kind);
    return this._insertInlineToken(displayStr, { variable: kind });
  }

  /**
   * @internal `EditManager.insertDataField` 위임 진입점
   *
   * 표시 문자열은 엔진 치환 규칙(`resolveVariableTokenDisplay`)을 따른다 — 미리보기 중이면
   * 활성 레코드의 값(빈 값은 0폭 센티넬), 아니면 `«필드명»` 자리표시자다.
   *
   * @param fieldName - 데이터 병합 필드명 (빈 문자열이면 삽입하지 않는다)
   * @returns 삽입 성공 여부
   * @throws 없음
   */
  _insertDataField(fieldName: string): boolean {
    if (!fieldName) return false;
    const token: VariableToken = {
      content: canonicalizeVariablePlaceholder('dataField', fieldName),
      variable: 'dataField',
      dataFieldName: fieldName,
    };
    const pageEl = this._textFrame.closest('x-layout-page') as { engine?: { variableContext?: PageVariableContext } } | null;
    return this._insertInlineToken(resolveVariableTokenDisplay(token, pageEl?.engine?.variableContext), token);
  }

  /**
   * 원자 토큰을 현재 커서(또는 선택 영역을 대체하며)에 삽입한다 — 변수·데이터 필드 삽입의 공통 절차.
   *
   * @param displayStr - 화면에 표시될 토큰 문자열 (삽입 직후 커서는 그 길이만큼 뒤로 놓인다)
   * @param tokenFields - 토큰에 기록할 원자 필드 (`variable` + 선택적 `dataFieldName`)
   * @returns 삽입 성공 여부 (텍스트 모델이 없으면 `false`)
   * @throws 없음
   */
  private _insertInlineToken(
    displayStr: string,
    tokenFields: { variable: TextVariableKind; dataFieldName?: string },
  ): boolean {
    const model = this._textFrame.model;
    if (!model) return false;

    const activeSelection = this._cursorModel.selection;
    const { start, end } = activeSelection?.normalized() ?? { start: null, end: null };
    const insertAt = start?.textOffset ?? this._snapOffsetOutsideVariable(this._cursorModel.offset);
    const deleteLen = end && start ? end.textOffset - start.textOffset : 0;
    const plainBefore = model.plainText;

    model.textContent = insertAtomicTokenIntoContent(model.textContent, insertAt, deleteLen, displayStr, tokenFields);
    this._syncParagraphsOnSplice(model, plainBefore, insertAt, deleteLen, displayStr);
    this._runMap = runMapFromContent(model.textContent);
    this._cursorModel.selection = null;
    this._cursorModel.offset = insertAt + displayStr.length;
    this._cursorModel.bias = 'start';
    this._taResyncAfterWindowChange();
    this._textFrame.flushRender();
    this._updateCursorPosition();
    this._updateSelection();
    this._manager._notifyTextChange(this);
    return true;
  }

  /**
   * 외부에서 커서 위치를 설정할 때 사용한다. 원자 토큰 내부 오프셋은 경계로 스냅된다.
   *
   * @param position - 커서 위치. textOffset은 0 이상 model.textContent.length 이하로 클램핑된다.
   * @param bias - 라인 경계 소속 방향 (`start` | `end`)
   * @returns 없음 (void)
   *
   * @example
   * controller.setCursor({ textOffset: 5 });
   * controller.focus();
   */
  setCursor(position: CursorPosition, bias: import("./core").CursorBias = 'start'): void {
    const textContent = this._textFrame.model?.textContent;
    let maxOffset = 0;
    if (typeof textContent === 'string') {
      maxOffset = textContent.length;
    } else if (Array.isArray(textContent)) {
      maxOffset = textContent.reduce((sum, item) => sum + (typeof item === 'string' ? item.length : item.content.length), 0);
    }
    const previousOffset = this._cursorModel.offset;
    const clamped = Math.max(0, Math.min(position.textOffset, maxOffset));
    this._cursorModel.offset = this._snapOffsetOutsideVariable(clamped);
    this._cursorModel.bias = bias;
    this._releasePendingIfCursorMoved(previousOffset);
    this._syncTextareaSelection();
    this._updateCursorPosition();
    this._emitStyleChange();
    this._manager._notifyCursorMove(this);
  }

  /**
   * 커서 이동·selection 변화 시 pending 스타일을 해제한다.
   *
   * 입력으로 인한 커서 이동(타이핑)은 제외한다 — 입력 직후의 offset 갱신은
   * pending을 소진하지 않고 유지한다(연속 타이핑 적용).
   *
   * pending이 해제되면 `styleChange`를 발화한다 — 툴바가 pending 값을
   * 표시하고 있다가 해제 시 커서 위치 유효 스타일로 복귀해야 하기 때문이다.
   * 해제 직후 `currentStyle`은 커서 위치의 기존 유효 스타일이므로 이벤트
   * 페이로드로 툴바를 갱신할 수 있다.
   *
   * @returns pending이 해제되었으면 true (호출자가 styleChange 재발화 판단용)
   */
  private _releasePendingOnCursorMove(): boolean {
    return this._pendingState.release(() => this._emitStyleChange());
  }

  /**
   * 커서가 실제로 이동했을 때만 pending 스타일을 해제한다.
   *
   * blur → 재포커스 사이에 커서는 컨트롤러에 보존되므로, 같은 오프셋으로의
   * 재진입(mousedown, `setCursor` 복원)은 커서 이동이 아니다 — pending은
   * 유지되어야 재포커스 후 타이핑에 계속 적용된다 (문서 계약 §4.1.7:
   * "blur 시 pending도 유지 — 재포커스 시 계속 적용").
   * 오프셋이 다르면 기존과 동일하게 `_releasePendingOnCursorMove()`를 호출한다.
   *
   * @param targetOffset - 이동 대상 오프셋
   * @returns pending이 해제되었으면 true
   *
   * @example
   * ```ts
   * // 같은 위치 재클릭(blur 복원) — pending 유지
   * this._releasePendingIfCursorMoved(offset); // false (pending 유지)
   * // 다른 위치 클릭 — pending 해제
   * this._releasePendingIfCursorMoved(otherOffset); // true
   * ```
   */
  private _releasePendingIfCursorMoved(targetOffset: number): boolean {
    return this._pendingState.releaseIfCursorMoved(this._cursorModel.offset, targetOffset, () => this._emitStyleChange());
  }

  /**
   * 대기 스타일(pending style)을 설정한다. `undefined` 전달 시 해제.
   *
   * 툴바가 커서만 있는 상태에서 스타일을 변경할 때 즉시 적용 대신 호출한다.
   * 이후 타이핑/붙여넣기/IME 확정 텍스트가 이 스타일의 런으로 삽입되며,
   * 삽입 후에도 유지되어 연속 타이핑까지 적용된다. 툴바 표시는 호스트가
   * pending 값을 직접 반영한다 — 여기서 styleChange를 발화하지 않는다.
   * 대신 `_lastStyleJson`을 null로 리셋한다 — pending 해제 시의
   * `_emitStyleChange`가 커서 위치 유효 스타일을 이전과 비교할 때
   * pending 설정 전 값과 동일하면 이벤트가 생략(dedupe)되는 것을 막기 위함이다.
   * pending이 있는 동안 currentStyle 비교 기준은 무의미하므로 리셋이 안전하다.
   *
   * @param style - 이후 입력에 적용할 인라인 스타일 (부분 객체). `undefined`면 해제
   * @returns void
   */
  _setPendingNextStyle(style: Partial<TextInlineStyle> | undefined): void {
    this._pendingState.set(style);
  }

  /** 표면 공통 pending 계약 — 매니저가 포커스 표면을 추상화해 호출한다. */
  setPendingNextStyle(style: Partial<TextInlineStyle> | undefined): void {
    this._setPendingNextStyle(style);
  }

  /** 표면 공통 pending 해제 계약. pending이 있었으면 true. */
  releasePending(): boolean {
    return this._releasePendingOnCursorMove();
  }

  /** 표면 공통 pending 수치 증감 계약. */
  adjustPendingMetric(field: NumericInlineMetricField, delta: number): void {
    this._adjustPendingMetric(field, delta);
  }

  /** 표면 공통 pending 토글 계약. */
  togglePendingMetric<K extends keyof TextInlineStyle>(
    field: K,
    value: NonNullable<TextInlineStyle[K]>,
  ): void {
    this._togglePendingInlineStyle(field, value);
  }

  /** 현재 대기 스타일. 없으면 `undefined`. */
  get pendingNextStyle(): Partial<TextInlineStyle> | undefined {
    return this._pendingState.value;
  }

  /**
   * pending 스타일의 **기저(base) 스타일**을 반환한다.
   *
   * 항상 현재 삽입점의 유효 스타일을 반환한다 — 호스트는 `pendingNextStyle ??
   * pendingBaseStyle` 패턴으로 최초 설정 시만 이 값을 시드에 사용하므로,
   * pending이 이미 있으면 이 getter가 호출되지 않는다(호출되더라도 같은 값).
   * 복사본을 반환한다 — 호스트가 base에 patch를 병합해 pending으로 설정하므로
   * currentStyle 내부 객체의 참조 유출을 막는다.
   *
   * 최초 진입 시 pending은 빈 상태로 시작하지 않는다 — 호스트가
   * `currentStyle`로 시드한 값에서 사용자가 새로 설정하는 필드만
   * 덮어쓰는 "부분 병합" 모델이므로, pending 전체가 시드 스타일에서
   * 출발해야 한다.
   *
   * @returns pending 병합의 기저가 될 유효 스타일
   */
  get pendingBaseStyle(): Partial<TextInlineStyle> {
    return { ...this.currentStyle.textStyle };
  }

  /**
   * 외부에서 선택 영역을 설정할 때 사용한다.
   * T14 이후 선택 핸들러에서 사용될 예정.
   */
  setSelection(range: SelectionRange): void {
    this._cursorModel.selection = range;
    this._cursorModel.bias = 'start';
    // 선택의 focus가 커서 위치다 — offset을 갱신하지 않으면 이전 커서 옛값이
    // 남아 이후 Shift+Arrow가 옛 위치 기준으로 계산된다 (키 hold 반복 이관 시
    // 이전 프레임 옛값 ± 1이 coverage 밖 목표가 되어 선택 절반 소실 루프).
    this._cursorModel.offset = range.focus.textOffset;
    this._syncTextareaSelection();
    this._updateSelection();
    this._updateCursorPosition();
    this._emitStyleChange();
    this._manager._notifyCursorMove(this);
  }

  /**
   * 현재 커서 위치의 스타일이 이전과 다를 때만 styleChange 이벤트를 발생시킨다.
   */
  private _emitStyleChange(): void {
    this._pendingState.emitStyleChangeIfChanged(this.currentStyle, () => {
      this._manager._notifyStyleChange(this);
    });
  }

  /**
   * 텍스트/문단 스타일 주입의 단일 진입점.
   *
   * 커서/선택 상태에 따라 주입 대상을 라우팅한다:
   * 1. selection 있음 → 선택 범위에 인라인 가능 필드를 주입 (`applyStyleToRange`,
   *    기존 런은 필드 오버라이드). 문단 전용 필드(ParagraphStyle — 들여쓰기·여백 포함)는 textFrame에 적용.
   * 2. selection 없음 → focus 유무와 무관하게 textFrame 전역 적용:
   *    textFrame 자체 스타일 수정 + 명시 주입 필드를 모든 인라인 런에 캐스케이드.
   *
   * 처리 후 런 맵을 정규화하고(문단 기본과 동일한 런 해제 + 병합),
   * 커서/selection 위치를 보존한다. 텍스트 길이는 변하지 않으므로 오프셋은 불변.
   *
   * @param textPatch - 적용할 TextStyle 부분 객체
   * @param paragraphPatch - 적용할 ParagraphStyle 부분 객체
   */
  private _syncParagraphsOnSplice(
    model: TextFrameEngine,
    plainBefore: string,
    at: number,
    deleteCount: number,
    insertText?: string,
    options?: { nextStyleName?: string },
  ): void {
    if ((!model.paragraphs || model.paragraphs.length === 0) && !options?.nextStyleName) return;
    const next = spliceParagraphBlocks(model.paragraphs, plainBefore, at, deleteCount, insertText, options);
    if (next !== model.paragraphs) {
      model.paragraphs = next;
      this._textFrame.syncParagraphsFromModel(next);
    }
  }

  private _resolveRunBaseStyle(
    model: TextFrameEngine,
    plain: string,
    entry: { start: number; characterStyleName?: string },
  ): TextStyle {
    return resolveRunBaseStyleForOffset(
      model.effectiveTextStyle,
      model.paragraphs,
      model.data.styles,
      plain,
      entry,
    );
  }

  private _resolveSelectedBlockRange(plain: string): { startBlock: number; endBlock: number } {
    const sel = this._cursorModel.selection;
    const norm = sel ? sel.normalized() : null;
    if (norm && norm.start.textOffset < norm.end.textOffset) {
      return getBlockRangeForOffsets(plain, norm.start.textOffset, norm.end.textOffset);
    }
    const b = getBlockIndexAtPlainOffset(plain, this._cursorModel.offset);
    return { startBlock: b, endBlock: b };
  }

  private _promoteFrameStyleToBlocks(
    existing: readonly ParagraphBlockStyle[] | undefined,
    totalBlocks: number,
  ): ParagraphBlockStyle[] {
    const arr: ParagraphBlockStyle[] = [];
    const src = existing ?? [];
    const frameStyleName = this._textFrame.styleName;
    for (let i = 0; i < totalBlocks; i++) {
      const cur = src[i] ? { ...src[i] } : {};
      if (frameStyleName !== undefined && cur.styleName === undefined) {
        cur.styleName = frameStyleName;
      }
      arr.push(cur);
    }
    if (frameStyleName !== undefined) {
      this._textFrame.styleName = undefined;
    }
    return arr;
  }

  _applyParagraphStyleName(name: string | null): boolean {
    const model = this._textFrame.model;
    if (!model) return false;
    const nextName = name ?? undefined;
    const plain = model.plainText;
    const totalBlocks = plain.split("\n").length;

    // 단일 블록 프레임 fast-path (PB-9)
    if (totalBlocks === 1 && (!model.paragraphs || model.paragraphs.length === 0)) {
      const oldValue = this._textFrame.styleName;
      this._textFrame.styleName = nextName;
      this._manager._dispatchFramePropertyChange({
        frame: this._textFrame,
        property: "styleName",
        oldValue,
        newValue: nextName,
      });
      this._emitStyleChange();
      return true;
    }

    const { startBlock, endBlock } = this._resolveSelectedBlockRange(plain);
    const arr = this._promoteFrameStyleToBlocks(model.paragraphs, totalBlocks);

    for (let b = startBlock; b <= endBlock; b++) {
      arr[b] = { ...arr[b], styleName: nextName };
    }
    const normalized = normalizeParagraphBlocks(arr);
    model.paragraphs = normalized;
    this._textFrame.paragraphs = normalized;
    this._textFrame.flushRender();
    this._emitStyleChange();
    this._manager._notifyTextChange(this);
    return true;
  }

  /**
   * 선택된 문단 블록들(`startBlock..endBlock`)에 `startStyleName`을 시작으로
   * 각 스타일의 `nextStyle` 체인을 순차 일괄 적용한다 (InDesign "Apply Style then Next Style").
   */
  _applyParagraphStyleNameThenNext(startStyleName: string): boolean {
    const model = this._textFrame.model;
    if (!model) return false;
    const styles = this._manager._resolveDocumentStyles(model);
    const plain = model.plainText;
    const totalBlocks = plain.split("\n").length;

    if (totalBlocks === 1 && (!model.paragraphs || model.paragraphs.length === 0)) {
      return this._applyParagraphStyleName(startStyleName);
    }

    const { startBlock, endBlock } = this._resolveSelectedBlockRange(plain);
    const promoted = this._promoteFrameStyleToBlocks(model.paragraphs, totalBlocks);
    const arr = applyStyleNameThenNextToBlocks(
      promoted,
      totalBlocks,
      startBlock,
      endBlock,
      startStyleName,
      styles,
    );

    const normalized = normalizeParagraphBlocks(arr);
    model.paragraphs = normalized;
    this._textFrame.paragraphs = normalized;
    this._textFrame.flushRender();
    this._updateCursorPosition();
    this._updateSelection();
    this._emitStyleChange();
    this._manager._notifyTextChange(this);
    return true;
  }

  _applyCharacterStyleName(name: string | null): boolean {
    const model = this._textFrame.model;
    if (!model) return false;
    const sel = this._cursorModel.selection;
    if (!sel) return false;
    const { start, end } = sel.normalized();
    if (start.textOffset >= end.textOffset) return false;

    const offset = this._cursorModel.offset;
    this._runMap = applyCharacterStyleNameToRange(this._runMap, start.textOffset, end.textOffset, name);
    model.textContent = plainToInline(this._getPlainText(), this._runMap);
    this._textFrame.flushRender();

    this._cursorModel.offset = offset;
    this._cursorModel.selection = sel;
    this._syncTextareaSelection();
    this._updateCursorPosition();
    this._updateSelection();

    this._emitStyleChange();
    this._manager._notifyTextChange(this);
    return true;
  }

  /**
   * 포커스된 텍스트 프레임에서 현재 커서/선택 블록의 로컬 문단·글자 오버라이드를 지운다.
   * 프레임/블록의 `styleName`과 런의 `characterStyleName`·`variable`은 보존한다.
   */
  _clearParagraphStyleOverrides(): boolean {
    const model = this._textFrame.model;
    if (!model) return false;

    const plain = this._getPlainText();
    const totalBlocks = plain.split("\n").length;
    const offset = this._cursorModel.offset;
    const sel = this._cursorModel.selection;
    const normSel = sel?.normalized();
    const hasSelection = normSel !== undefined && normSel.start.textOffset < normSel.end.textOffset;

    if (totalBlocks === 1 && (!model.paragraphs || model.paragraphs.length === 0)) {
      this._textFrame.textStyle = {};
      this._textFrame.paragraphStyle = {};
      const rangeStart = hasSelection ? normSel.start.textOffset : 0;
      const rangeEnd = hasSelection ? normSel.end.textOffset : plain.length;
      if (rangeEnd > rangeStart) {
        this._runMap = clearInlineStyleOverridesInRange(this._runMap, rangeStart, rangeEnd);
        model.textContent = plainToInline(plain, this._runMap);
      }
      this._textFrame.flushRender();
      this._cursorModel.offset = offset;
      if (sel) this._cursorModel.selection = sel;
      this._syncTextareaSelection();
      this._updateCursorPosition();
      this._updateSelection();
      this._emitStyleChange();
      this._manager._notifyTextChange(this);
      return true;
    }

    const { startBlock, endBlock } = hasSelection
      ? getBlockRangeForOffsets(plain, normSel.start.textOffset, normSel.end.textOffset)
      : (() => {
          const b = getBlockIndexAtPlainOffset(plain, offset);
          return { startBlock: b, endBlock: b };
        })();

    const selRange = hasSelection
      ? { start: normSel.start.textOffset, end: normSel.end.textOffset }
      : null;
    const { start: rangeStart, end: rangeEnd } = resolveClearParagraphOverrideInlineRange(
      plain,
      startBlock,
      endBlock,
      selRange,
    );

    const existing = model.paragraphs ?? [];
    const frameStyleName = this._textFrame.styleName;
    const frameTextStyle = this._textFrame.textStyle;
    const frameParagraphStyle = this._textFrame.paragraphStyle;
    const hasFrameText = frameTextStyle && Object.keys(frameTextStyle).length > 0;
    const hasFramePara = frameParagraphStyle && Object.keys(frameParagraphStyle).length > 0;

    const arr = applyParagraphBlockOverlay(existing, totalBlocks, 0, totalBlocks - 1, (blk) => {
      if (frameStyleName !== undefined && blk.styleName === undefined) {
        blk.styleName = frameStyleName;
      }
    }).map((cur, i) => {
      if (i < startBlock || i > endBlock) {
        if (hasFrameText) {
          cur.textStyle = mergeCoupledTextColorLayer(frameTextStyle, cur.textStyle ?? {});
        }
        if (hasFramePara) {
          cur.paragraphStyle = { ...frameParagraphStyle, ...cur.paragraphStyle };
        }
        return cur;
      }
      return {
        ...(cur.styleName !== undefined && { styleName: cur.styleName }),
      };
    });

    if (frameStyleName !== undefined && arr.every((blk) => blk.styleName === frameStyleName)) {
      for (const blk of arr) delete blk.styleName;
    } else if (frameStyleName !== undefined) {
      this._textFrame.styleName = undefined;
    }
    if (hasFrameText) this._textFrame.textStyle = {};
    if (hasFramePara) this._textFrame.paragraphStyle = {};

    const normalized = normalizeParagraphBlocks(arr);
    model.paragraphs = normalized;
    this._textFrame.paragraphs = normalized;

    if (rangeEnd > rangeStart) {
      this._runMap = clearInlineStyleOverridesInRange(this._runMap, rangeStart, rangeEnd);
      model.textContent = plainToInline(plain, this._runMap);
    }

    this._textFrame.flushRender();
    this._cursorModel.offset = offset;
    if (sel) this._cursorModel.selection = sel;
    this._syncTextareaSelection();
    this._updateCursorPosition();
    this._updateSelection();
    this._emitStyleChange();
    this._manager._notifyTextChange(this);
    return true;
  }

  /**
   * 포커스된 텍스트 프레임에서 선택 구간(또는 커서 위치 문자 스타일 런)의 인라인 오버라이드만 지운다.
   * `characterStyleName`과 `variable`은 보존한다.
   */
  _clearCharacterStyleOverrides(): boolean {
    const model = this._textFrame.model;
    if (!model) return false;
    const plain = this._getPlainText();
    const offset = this._cursorModel.offset;
    const sel = this._cursorModel.selection;
    const normSel = sel?.normalized();
    const selRange = normSel !== undefined && normSel.start.textOffset < normSel.end.textOffset
      ? { start: normSel.start.textOffset, end: normSel.end.textOffset }
      : null;
    const range = resolveClearCharacterStyleOverrideRange(plain, this._runMap, offset, selRange);
    if (range === null) return false;

    this._runMap = clearInlineStyleOverridesInRange(this._runMap, range.start, range.end);
    model.textContent = plainToInline(plain, this._runMap);
    this._textFrame.flushRender();

    this._cursorModel.offset = offset;
    if (sel) this._cursorModel.selection = sel;
    this._syncTextareaSelection();
    this._updateCursorPosition();
    this._updateSelection();
    this._emitStyleChange();
    this._manager._notifyTextChange(this);
    return true;
  }

  /**
   * 현재 커서/선택의 로컬 오버라이드 패치를 추출하여 스타일 재정의(Redefine Style)용 페이로드를 만든다.
   */
  _extractStyleOverrideForRedefine(
    targetType: "paragraph" | "character",
  ): {
    targetType: "paragraph" | "character";
    styleName: string;
    textStylePatch: Partial<TextStyle>;
    paragraphStylePatch: Partial<ParagraphStyle>;
  } | null {
    const model = this._textFrame.model;
    if (!model) return null;
    const cur = this.currentStyle;
    const plain = this._getPlainText();
    const norm = this._cursorModel.selection?.normalized();
    const selRange = norm !== undefined && norm.start.textOffset < norm.end.textOffset
      ? { start: norm.start.textOffset, end: norm.end.textOffset }
      : null;
    const startBlock = selRange !== null
      ? getBlockRangeForOffsets(plain, selRange.start, selRange.end).startBlock
      : getBlockIndexAtPlainOffset(plain, this._cursorModel.offset);
    return extractStyleOverridePayload({
      targetType,
      styleName: targetType === "character" ? cur.characterStyleName : cur.paragraphStyleName,
      mixed: targetType === "character" ? cur.characterStyleNameMixed : cur.paragraphStyleNameMixed,
      override: targetType === "character" ? cur.characterStyleNameOverride : cur.paragraphStyleNameOverride,
      plain,
      runMap: this._runMap,
      offset: this._cursorModel.offset,
      selection: selRange,
      baseTextStyle: this._textFrame.textStyle ?? {},
      baseParagraphStyle: this._textFrame.paragraphStyle ?? {},
      block: model.paragraphs?.[startBlock],
      startBlock,
    });
  }

  private _getResolvedBlockListStyle(
    model: NonNullable<typeof this._textFrame.model>,
    blockIdx: number,
  ): ParagraphStyle["listStyle"] {
    return resolveEffectiveBlockListStyle(
      model.effectiveParagraphStyle,
      model.paragraphs?.[blockIdx],
      model.data.styles,
    );
  }

  private _cloneParagraphBlocks(
    model: NonNullable<typeof this._textFrame.model>,
    totalBlocks: number,
  ): ParagraphBlockStyle[] {
    const existing = model.paragraphs ?? [];
    const arr: ParagraphBlockStyle[] = [];
    for (let i = 0; i < totalBlocks; i++) {
      arr.push(existing[i] ? { ...existing[i] } : {});
    }
    return arr;
  }

  private _commitParagraphBlocks(
    model: NonNullable<typeof this._textFrame.model>,
    arr: ParagraphBlockStyle[],
  ): void {
    const norm = normalizeParagraphBlocks(arr);
    model.paragraphs = norm;
    this._textFrame.paragraphs = norm;
    this._textFrame.flushRender();
    this._updateCursorPosition();
    this._updateSelection();
    this._emitStyleChange();
    this._manager._notifyTextChange(this);
  }

  private _setBlockListStyle(blockIdx: number, nextListStyle: NonNullable<ParagraphStyle["listStyle"]>): void {
    const model = this._textFrame.model;
    if (!model) return;
    const plain = model.plainText;
    const totalBlocks = plain.split("\n").length;
    if (totalBlocks === 1 && (!model.paragraphs || model.paragraphs.length === 0)) {
      this._applyTextStyle({}, { listStyle: nextListStyle });
      return;
    }
    const arr = this._cloneParagraphBlocks(model, totalBlocks);
    const curBlk = arr[blockIdx];
    if (curBlk === undefined) return;
    const basePs = resolveBlockBaseParagraphStyle(model.effectiveParagraphStyle, curBlk.styleName, model.data.styles);
    const nextBlockPs: Partial<ParagraphStyle> = { ...curBlk.paragraphStyle };
    if (areParagraphFieldValuesEqual("listStyle", nextListStyle, basePs.listStyle)) {
      delete nextBlockPs.listStyle;
    } else {
      nextBlockPs.listStyle = nextListStyle;
    }
    arr[blockIdx] = { ...curBlk, paragraphStyle: nextBlockPs };
    this._commitParagraphBlocks(model, arr);
  }

  private _clearBlockListStyle(blockIdx: number): void {
    const model = this._textFrame.model;
    if (!model) return;
    const plain = model.plainText;
    const totalBlocks = plain.split("\n").length;
    if (totalBlocks === 1 && (!model.paragraphs || model.paragraphs.length === 0)) {
      const baseLs = resolveBlockBaseParagraphStyle(
        model.effectiveParagraphStyle,
        model.data.styleName,
        model.data.styles,
      ).listStyle;
      if (baseLs !== undefined && baseLs.type !== 'none') {
        this._applyTextStyle({}, { listStyle: { type: 'none' } });
      } else if (model.paragraphStyle?.listStyle !== undefined) {
        const nextPs = { ...model.paragraphStyle };
        delete nextPs.listStyle;
        this._textFrame.paragraphStyle = nextPs;
        this._debouncedRender();
        this._emitStyleChange();
      }
      return;
    }

    const arr = this._cloneParagraphBlocks(model, totalBlocks);

    // 프레임 수준 paragraphStyle.listStyle이 설정돼 있으면 다른 블록들로 강등하고 프레임 수준에서는 제거한다.
    const frameListStyle = model.paragraphStyle?.listStyle;
    if (frameListStyle !== undefined) {
      for (let i = 0; i < totalBlocks; i++) {
        if (i === blockIdx) continue;
        const blk = arr[i];
        if (blk !== undefined && blk.paragraphStyle?.listStyle === undefined) {
          arr[i] = {
            ...blk,
            paragraphStyle: { ...blk.paragraphStyle, listStyle: { ...frameListStyle } },
          };
        }
      }
      const nextFramePs: Partial<ParagraphStyle> = { ...model.paragraphStyle };
      delete nextFramePs.listStyle;
      this._textFrame.paragraphStyle = nextFramePs as ParagraphStyle;
    }

    const curBlk = arr[blockIdx];
    if (curBlk !== undefined) {
      const basePs = resolveBlockBaseParagraphStyle(model.effectiveParagraphStyle, curBlk.styleName, model.data.styles);
      arr[blockIdx] = {
        ...curBlk,
        paragraphStyle: computeClearedBlockListStylePatch(basePs, curBlk.paragraphStyle),
      };
    }

    this._commitParagraphBlocks(model, arr);
  }

  /**
   * 현재 커서 또는 선택 범위에 속한 목록 문단들의 들여쓰기 깊이(`listStyle.level`)를 증감한다.
   */
  _indentList(delta: 1 | -1): boolean {
    const model = this._textFrame.model;
    if (!model) return false;
    const plain = model.plainText;
    const activeSel = this._cursorModel.selection;
    const norm = activeSel ? activeSel.normalized() : null;
    const { startBlock, endBlock } = norm
      ? getBlockRangeForOffsets(plain, norm.start.textOffset, norm.end.textOffset)
      : (() => {
          const bi = getBlockIndexAtPlainOffset(plain, this._cursorModel.offset);
          return { startBlock: bi, endBlock: bi };
        })();

    const totalBlocks = plain.split("\n").length;
    if (totalBlocks === 1 && (!model.paragraphs || model.paragraphs.length === 0)) {
      const curLs = this._getResolvedBlockListStyle(model, 0);
      if (!curLs) return false;
      const nextLevel = normalizeListLevel((curLs.level ?? 0) + delta);
      if (nextLevel === (curLs.level ?? 0)) return false;
      this._applyTextStyle({}, { listStyle: { ...curLs, level: nextLevel } });
      return true;
    }

    const arr = this._cloneParagraphBlocks(model, totalBlocks);
    const changed = indentListInBlocks(
      arr,
      startBlock,
      endBlock,
      delta,
      model.effectiveParagraphStyle,
      model.data.styles,
    );

    if (!changed) return false;
    this._commitParagraphBlocks(model, arr);
    return true;
  }

  _applyTextStyle(textPatch: Partial<TextStyle>, paragraphPatch: Partial<ParagraphStyle>): void {
    const model = this._textFrame.model;
    if (!model) return;

    const INLINE_FIELDS = TEXT_INLINE_STYLE_FIELDS;
    const inheritStyle = model.inheritStyle as Record<string, unknown> | undefined;
    const resolvedTextPatch = resolvePatchAgainstInherit(
      textPatch as Record<string, unknown>,
      inheritStyle,
    ) as Partial<TextStyle>;
    const resolvedTextFramePatch = resolvePatchAgainstInherit(
      paragraphPatch as Record<string, unknown>,
      inheritStyle,
    ) as Partial<ParagraphStyle>;

    const revertTextFields: string[] = [];
    for (const field of INLINE_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(textPatch, field)) continue;
      if (textPatch[field] === undefined || textPatch[field] === inheritStyle?.[field]) {
        revertTextFields.push(field);
      }
    }

    const PARAGRAPH_FIELDS = PARAGRAPH_STYLE_FIELDS;
    const revertTextFrameFields: string[] = [];
    for (const field of PARAGRAPH_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(paragraphPatch, field)) continue;
      if (shouldClearParagraphFieldOverride(field, paragraphPatch[field as keyof ParagraphStyle], inheritStyle?.[field])) {
        revertTextFrameFields.push(field);
      }
    }

    const inlinePatch: Partial<TextInlineStyle> = {};
    for (const field of INLINE_FIELDS) {
      if (resolvedTextPatch[field] !== undefined) {
        (inlinePatch as Record<string, unknown>)[field] = resolvedTextPatch[field];
      }
    }

    const hasTextFramePatch = Object.keys(resolvedTextFramePatch).length > 0;
    const offset = this._cursorModel.offset;
    const savedSelection = this._cursorModel.selection;
    const hasSelection = savedSelection !== null &&
      savedSelection.normalized().start.textOffset < savedSelection.normalized().end.textOffset;

    const plain = model.plainText;
    const totalBlocks = plain.split("\n").length;
    const isSingleBlockFrame = totalBlocks === 1 && (!model.paragraphs || model.paragraphs.length === 0);

    // 1. 선택 영역 있음: textPatch → 선택 런, paragraphPatch → verticalAlign은 프레임 / 나머지는 블록(다중) 또는 프레임(단일)
    if (hasSelection) {
      if (Object.prototype.hasOwnProperty.call(paragraphPatch, "verticalAlign")) {
        const nextPs: Partial<ParagraphStyle> = { ...model.paragraphStyle };
        if (resolvedTextFramePatch.verticalAlign !== undefined) {
          nextPs.verticalAlign = resolvedTextFramePatch.verticalAlign;
        } else if (revertTextFrameFields.includes("verticalAlign")) {
          delete nextPs.verticalAlign;
        }
        this._textFrame.paragraphStyle = nextPs as ParagraphStyle;
      }

      if (isSingleBlockFrame) {
        const needsPs = hasTextFramePatch || revertTextFrameFields.length > 0;
        if (needsPs) {
          const nextParagraphStyle: Partial<ParagraphStyle> = { ...model.paragraphStyle, ...resolvedTextFramePatch };
          for (const field of revertTextFrameFields) {
            delete (nextParagraphStyle as Record<string, unknown>)[field];
          }
          this._textFrame.paragraphStyle = nextParagraphStyle as ParagraphStyle;
        }
      } else if ((hasTextFramePatch || revertTextFrameFields.length > 0) && savedSelection !== null) {
        const { start, end } = savedSelection.normalized();
        const { startBlock, endBlock } = getBlockRangeForOffsets(plain, start.textOffset, end.textOffset);
        const arr = applyParagraphBlockOverlay(
          model.paragraphs,
          totalBlocks,
          startBlock,
          endBlock,
          (blk) => applyParagraphStyleOverridePatch(
            blk,
            paragraphPatch,
            model.effectiveParagraphStyle,
            model.data.styles,
          ),
        );
        const norm = normalizeParagraphBlocks(arr);
        model.paragraphs = norm;
        this._textFrame.paragraphs = norm;
      }

      if (revertTextFields.length > 0) {
        for (const field of revertTextFields) {
          (inlinePatch as Record<string, unknown>)[field] = textPatch[field as keyof TextStyle];
        }
      }
      if (Object.keys(inlinePatch).length > 0 && savedSelection !== null) {
        const { start, end } = savedSelection.normalized();
        this._runMap = applyStyleToRange(this._runMap, start.textOffset, end.textOffset, inlinePatch);
        for (const entry of this._runMap) {
          if (!entry.style) continue;
          const runBase = this._resolveRunBaseStyle(model, plain, entry);
          for (const field of INLINE_FIELDS) {
            if (entry.style[field] === undefined || entry.style[field] === runBase[field]) {
              delete entry.style[field];
            }
          }
        }
      }
    } else if (isSingleBlockFrame) {
      // 2a. 커서만 + 단일 블록 프레임: 기존 프레임 전역 캐스케이드 경로 (PB-9)
      const paragraphOnlyTextPatch: Partial<TextStyle> = { ...resolvedTextPatch };
      for (const field of revertTextFields) {
        (paragraphOnlyTextPatch as Record<string, unknown>)[field] = undefined;
      }
      const nextTextStyle: Partial<TextStyle> = { ...model.textStyle };
      for (const [key, value] of Object.entries(paragraphOnlyTextPatch)) {
        if (value === undefined) delete (nextTextStyle as Record<string, unknown>)[key];
        else (nextTextStyle as Record<string, unknown>)[key] = value;
      }
      if (Object.keys(paragraphOnlyTextPatch).length > 0) {
        this._textFrame.textStyle = nextTextStyle as TextStyle;
      }
      if (hasTextFramePatch || revertTextFrameFields.length > 0) {
        const nextParagraphStyle: Partial<ParagraphStyle> = { ...model.paragraphStyle, ...resolvedTextFramePatch };
        for (const field of revertTextFrameFields) {
          delete (nextParagraphStyle as Record<string, unknown>)[field];
        }
        this._textFrame.paragraphStyle = nextParagraphStyle as ParagraphStyle;
      }
      if (revertTextFields.length > 0) {
        this._runMap = stripRunFields(this._runMap, revertTextFields);
      }
      if (Object.keys(inlinePatch).length > 0) {
        for (const entry of this._runMap) {
          if (entry.style) {
            entry.style = mergeCoupledTextColorLayer(entry.style, inlinePatch) as TextInlineStyle;
            for (const field of INLINE_FIELDS) {
              const runBase = this._resolveRunBaseStyle(model, plain, entry);
              if (entry.style[field] === runBase[field]) {
                delete entry.style[field];
              }
            }
          }
        }
      }
    } else {
      // 2b. 커서만 + 다중 블록 프레임: 커서가 위치한 단일 블록(blockIdx)에만 적용
      if (Object.prototype.hasOwnProperty.call(paragraphPatch, "verticalAlign")) {
        const nextPs: Partial<ParagraphStyle> = { ...model.paragraphStyle };
        if (resolvedTextFramePatch.verticalAlign !== undefined) {
          nextPs.verticalAlign = resolvedTextFramePatch.verticalAlign;
        } else if (revertTextFrameFields.includes("verticalAlign")) {
          delete nextPs.verticalAlign;
        }
        this._textFrame.paragraphStyle = nextPs as ParagraphStyle;
      }

      const blockIdx = getBlockIndexAtPlainOffset(plain, offset);
      const blockRanges = getBlockRangesFromPlain(plain);
      const blockRange = blockRanges[blockIdx] ?? { blockIndex: blockIdx, start: 0, end: plain.length };
      const arr: ParagraphBlockStyle[] = [];
      const existing = model.paragraphs ?? [];
      for (let i = 0; i < totalBlocks; i++) {
        arr.push(existing[i] ? { ...existing[i] } : {});
      }

      const curBlk = arr[blockIdx];
      applyParagraphStyleOverridePatch(
        curBlk,
        paragraphPatch,
        model.effectiveParagraphStyle,
        model.data.styles,
      );
      const nextBlockPs = curBlk.paragraphStyle ?? {};

      const baseTs = resolveBlockBaseTextStyle(model.effectiveTextStyle, curBlk.styleName, model.data.styles);
      const nextBlockTs: Partial<TextStyle> = { ...curBlk.textStyle };
      for (const field of Object.keys(textPatch) as (keyof TextStyle)[]) {
        if (!Object.prototype.hasOwnProperty.call(textPatch, field)) continue;
        const v = textPatch[field];
        if (v === undefined || v === baseTs[field]) {
          delete (nextBlockTs as Record<string, unknown>)[field];
        } else {
          (nextBlockTs as Record<string, unknown>)[field] = v;
        }
      }
      arr[blockIdx] = { ...curBlk, paragraphStyle: nextBlockPs, textStyle: nextBlockTs };
      const norm = normalizeParagraphBlocks(arr);
      model.paragraphs = norm;
      this._textFrame.paragraphs = norm;

      // 해당 블록 범위와 교차하는 런들에만 명시 필드를 캐스케이드/정리
      const explicitInlinePatch: Partial<TextInlineStyle> = {};
      for (const field of INLINE_FIELDS) {
        if (!Object.prototype.hasOwnProperty.call(textPatch, field)) continue;
        (explicitInlinePatch as Record<string, unknown>)[field] = textPatch[field];
      }
      if (Object.keys(explicitInlinePatch).length > 0) {
        const blockEffTs = mergeCoupledTextColorLayer(baseTs, nextBlockTs) as TextStyle;
        for (const entry of this._runMap) {
          if (entry.end <= blockRange.start || entry.start > blockRange.end) continue;
          if (!entry.style) continue;
          const runBase = resolveRunBaseTextStyle(blockEffTs, entry.characterStyleName, model.data.styles);
          entry.style = mergeCoupledTextColorLayer(entry.style, explicitInlinePatch) as TextInlineStyle;
          for (const field of INLINE_FIELDS) {
            if (entry.style[field] === undefined || entry.style[field] === runBase[field]) {
              delete entry.style[field];
            }
          }
        }
      }
    }

    this._runMap = normalizeRunMap(this._runMap, model.effectiveTextStyle, (entry) =>
      this._resolveRunBaseStyle(model, plain, entry),
    );

    model.textContent = plainToInline(this._getPlainText(), this._runMap);
    this._textFrame.flushRender();

    this._emitStyleChange();
    this._manager._notifyTextChange(this);

    this._cursorModel.offset = offset;
    this._cursorModel.selection = savedSelection;
    this._syncTextareaSelection();
    this._updateCursorPosition();
    this._updateSelection();
  }

  /**
   * 런 맵과 저장된 content를 문단 유효 텍스트 스타일 기준으로 정규화한다.
   *
   * 런 맵: 문단 기본과 동일한 런 해제 + 인접 동일 런 병합. content: 스타일 없는
   * 셸 객체(`{content}`) 문자열 환원 + 인접 문자열 병합. 과거 편집 경로가 남긴
   * 셸은 런 맵상 `undefined` 런과 동등하므로 맵 비교로는 감지되지 않는다 —
   * content 기준 별도 비교로 이를 정리한다. 텍스트 길이가 변하지 않으므로
   * 커서/selection 오프셋은 그대로 유효하다. 포커스 획득/blur 시 호출된다.
   */
  normalizeNow(): void {
    const model = this._textFrame.model;
    if (!model) return;

    const offset = this._cursorModel.offset;
    const savedSelection = this._cursorModel.selection;

    const plain = model.plainText;
    const beforeMap = this._runMap;
    this._runMap = normalizeRunMap(this._runMap, model.effectiveTextStyle, (entry) =>
      this._resolveRunBaseStyle(model, plain, entry),
    );
    const mapChanged = !areStructuredValuesEqual(this._runMap, beforeMap);

    const beforeContent = model.textContent;
    const normalizedContent = normalizeInlineContent(model.textContent);
    const contentChanged = !areStructuredValuesEqual(normalizedContent, beforeContent);

    if (!mapChanged && !contentChanged) return;

    model.textContent = mapChanged
      ? plainToInline(this._getPlainText(), this._runMap)
      : normalizedContent;
    this._textFrame.flushRender();

    this._cursorModel.offset = offset;
    this._cursorModel.selection = savedSelection;
    this._syncTextareaSelection();
    this._updateCursorPosition();
    this._updateSelection();
    this._emitStyleChange();
  }

  /**
   * 현재 선택 영역에 인라인 스타일을 적용한다.
   *
   * 선택 영역이 있으면 해당 범위의 런들을 분할하여 스타일을 오버라이드하고,
   * 엔진 content를 갱신하여 재렌더링을 트리거한다.
   * 선택 영역이 없으면 아무 동작도 하지 않는다.
   *
   * @param style - 적용할 인라인 스타일 (부분 객체 — 정의된 필드만 오버라이드)
   */
  _applyInlineStyle(style: Partial<TextInlineStyle>): void {
    const sel = this._cursorModel.selection;
    if (!sel) return;

    const { start, end } = sel.normalized();
    if (start.textOffset >= end.textOffset) return;

    const model = this._textFrame.model;
    if (!model) return;

    const plainText = this._getPlainText();
    this._runMap = normalizeRunMap(
      applyStyleToRange(this._runMap, start.textOffset, end.textOffset, style),
      model.effectiveTextStyle,
      (entry) => resolveRunBaseStyleForOffset(model.effectiveTextStyle, model.paragraphs, model.data.styles, plainText, entry),
    );
    model.textContent = plainToInline(plainText, this._runMap);
    this._textFrame.flushRender();
    this._emitStyleChange();
    this._manager._notifyTextChange(this);
  }

  /**
   * 텍스트 스타일 단축키를 처리한다. 단축키를 소비했으면 `true`를 반환한다.
   *
   * 모든 스타일 단축키는 **선택 영역이 있을 때만** 동작한다 — 커서만 있는
   * 상태에서의 스타일 변경(pending style)은 의도적으로 지원하지 않는다
   * (§EDITING_TEXT 4.1.6). `Ctrl/Cmd` 조합만 소비하며, 매핑에 없는 조합은
   * `false`로 반환해 이후 키 처리로 전파한다.
   *
   * 문자 키(b/i)는 기존 a/c/x 단축키와 동일하게 `event.key`로 판별한다.
   * 브래킷·콤마·피리오드는 `event.code`(물리 키)로 판별한다 — Shift/Alt
   * 조합에서 `event.key`가 레이아웃 의존 문자(`Shift+.` → `">"`, macOS
   * `⌥+[` → `"‘"`)로 변하기 때문이다. Chrome DevTools의 `Cmd+Option+[`
   * 탭 전환과 동일한 물리 키 기준 관례다.
   *
   * | 기능 | 키 (물리 키 기준) |
   * |------|----|
   * | 볼드 토글 (700 ↔ 문단 기본) | `Ctrl/⌘+B` |
   * | 이탤릭 토글 ('italic' ↔ 문단 기본) | `Ctrl/⌘+I` |
   * | 밑줄 토글 (`true` ↔ 문단 기본) | `Ctrl/⌘+U` |
   * | 취소선 토글 (`true` ↔ 문단 기본) | `Ctrl/⌘+Shift+X` |
   * | 외곽선 토글 (0.02em ↔ 문단 기본) | `Ctrl/⌘+Shift+O` |
   * | 글자 크기 ±0.1mm | `Ctrl/⌘+Shift+.` (확대) / `Ctrl/⌘+Shift+,` (축소) |
   * | 자간 ±0.01em | `Ctrl/⌘+Alt+Shift+[` (증가) / `Ctrl/⌘+Alt+Shift+]` (감소) |
   * | 장평 ±0.01 | `Ctrl/⌘+Alt+[` (증가) / `Ctrl/⌘+Alt+]` (감소) |
   * | 공백비율 ±0.01em | `Ctrl/⌘+Alt+Shift+,` (증가) / `Ctrl/⌘+Alt+Shift+.` (감소) |
   *
   * selection 없는 커서 상태에서의 토글 단축키(B/I/U/X/O)는 기존 런을 건드리지
   * 않고 **pending style**을 토글한다 (§ 4.1.7) — 판정 기준은
   * `pendingNextStyle ?? pendingBaseStyle`(커서 삽입점 유효 스타일)의 해당
   * 필드값이 토글 값과 동일하면 pending에서 필드를 제거하고, 아니면 주입한다.
   * 증감 계열(크기/자간/장평/공백비율)도 커서 상태에서 pending을 증감한다
   * (`_adjustPendingMetric`) — InDesign 타이핑 속성 증감과 동일 개념으로,
   * 이후 입력의 삽입점 값에 delta를 더한다.
   *
   * @param event - textarea의 keydown 이벤트
   * @returns 단축키를 소비했으면 `true`, 아니면 `false`
   */
  _tryHandleTextStyleShortcut(event: EditableKeyEvent): boolean {
    const cmd = parseStyleShortcut(event, this._manager.shortcutSteps);
    if (cmd === null) return false;
    const applied = applyStyleShortcutCommand(cmd, {
      toggle: (field, value) => this._toggleOrPendingStyle(field, value),
      adjust: (field, delta) => this._adjustOrPendingMetric(field, delta),
      indentList: (delta) => this._indentList(delta),
    });
    if (!applied) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  /**
   * 선택 영역의 수치형 인라인 스타일 필드를 **per-run 상대 증감**한다 (옵션 B).
   *
   * `adjustStyleInRange`로 선택 범위 안의 각 런의 현재값(런 오버라이드가
   * 없으면 문단 effective 값)에 개별 `delta`를 적용한다 — 혼합 선택에서도
   * 런 간 상대 차이가 보존된다. `delta`는 `EditManager.shortcutSteps`
   * (호스트가 업체 표시 단위에 맞게 주입)에서 온다. 부동소수점 오차 누적을
   * 막기 위해 결과값을 1e-9 정밀도로 반올림한다 — 기존 0.1/0.01 스텝뿐 아니라
   * 호스트가 주입하는 비십진 스텝(1U = 0.03125em, 0.5pt ≈ 0.17639mm)까지
   * 왕복 안정성을 보장한다 — 엔진 폭 계산이 음수가 되지 않도록
   * 필드별 하한(`SHORTCUT_MIN_FONT_SIZE`, `SHORTCUT_MIN_SPACE_RATIO`)으로
   * 클램프한다. `widthRatio`/`letterSpacing` 상한은 엔진이 이미 감당하는
   * 영역이므로 두지 않는다.
   *
   * 주입 후 문단 effective와 동일해진 필드는 제거하고(`normalizeRunMap`이
   * 런을 언랩/병합), `model.textContent`를 재구축해 렌더링을 트리거한다.
   * 선택 영역/커서 오프셋은 텍스트 길이가 불변이므로 그대로 보존한다.
   *
   * @example
   * ```ts
   * // 문단 fontSize 4, 선택 영역이 [0,6), 런 [2,4)에 fontSize 5 오버라이드
   * _adjustSelectionMetric("fontSize", 0.1);
   * // → 런 [0,2): 4.1, 런 [2,4): 5.1, 런 [4,6): 4.1 주입 후 정규화
   * //   (4.1 ≠ 문단 4 이므로 세 run 모두 유지, 상대 차이 보존)
   * ```
   *
   * @param field - 증감할 수치형 필드
   * @param delta - 증감량 (양수: 증가, 음수: 감소)
   */
  private _adjustSelectionMetric(field: NumericInlineMetricField, delta: number): void {
    const sel = this._cursorModel.selection;
    if (!sel) return;

    const { start, end } = sel.normalized();
    if (start.textOffset >= end.textOffset) return;

    const model = this._textFrame.model;
    if (!model) return;

    const plain = model.plainText;
    this._runMap = adjustMetricInRunMap({
      runMap: this._runMap,
      start: start.textOffset,
      end: end.textOffset,
      field,
      effectiveStyle: model.effectiveTextStyle,
      adjustValue: (current) => adjustMetricValue(field, current ?? 0, delta),
      resolveRunBaseStyle: (entry) => this._resolveRunBaseStyle(model, plain, entry),
    });

    const plainText = this._getPlainText();
    model.textContent = plainToInline(plainText, this._runMap);
    this._textFrame.flushRender();
    this._emitStyleChange();
    this._manager._notifyTextChange(this);
  }

  /**
   * 증감 단축키의 진입 라우터 — selection 상태에 따라 경로를 갈린다.
   *
   * - selection 있음 → `_adjustSelectionMetric` (선택 범위 per-run 상대 증감)
   * - selection 없음(커서 상태) → `_adjustPendingMetric` (pending style 증감,
   *   InDesign 타이핑 속성 증감과 동일 개념 — 이후 입력의 삽입점 값을 움직인다)
   *
   * @param field - 증감할 수치형 필드
   * @param delta - 증감량 (양수: 증가, 음수: 감소)
   */
  _adjustOrPendingMetric(field: NumericInlineMetricField, delta: number): void {
    if (this._cursorModel.selection) {
      this._adjustSelectionMetric(field, delta);
    } else {
      this._adjustPendingMetric(field, delta);
    }
  }

  /**
   * 커서 상태(selection 없음)에서 수치형 인라인 스타일 필드를 **pending style**로
   * 증감한다 — InDesign의 타이핑 속성(typing attributes) 증감과 동일 개념이다.
   *
   * 기존 런/문단은 변경하지 않고, `pendingNextStyle ?? pendingBaseStyle`(삽입점
   * 유효 스타일)의 해당 필드값에 `delta`를 더해 pending을 재설정한다. 커서 삽입점은
   * 값이 하나뿐이므로 상대 증감이 pending의 절대값 시드 모델과 정확히 호환된다 —
   * 툴바 pending이 설정된 상태에서도 현재 pending 값을 이어 증감한다.
   * 결과값은 selection 경로와 동일하게 1e-9 정밀도로 반올림하고, 필드별 하한
   * (`SHORTCUT_MIN_FONT_SIZE`, `SHORTCUT_MIN_SPACE_RATIO`)으로 클램프한다.
   *
   * 발화: `styleChange` 이벤트만 발화한다 (textChange 없음 — 기존 텍스트가
   * 변하지 않기 때문). 페이로드의 `pendingStyle`은 `_dispatch`가 채운다
   * (§ 4.1.6 커서 상태 토글과 동일 계약).
   *
   * @example
   * ```ts
   * // 삽입점 유효 fontSize 4, pending 없음
   * _adjustPendingMetric("fontSize", 0.1);
   * // → pending = { ...유효스타일, fontSize: 4.1 }, 이후 타이핑이 4.1mm 런으로 삽입
   * _adjustPendingMetric("fontSize", -0.1);
   * // → pending.fontSize = 4 (필드 제거 아님 — 유효값과 동일해져도 pending은 유지;
   * //   해제는 커서 이동/명시 해제만 수행한다 — 상대 증감의 왕복은 값 보존이 원칙)
   * ```
   *
   * @param field - 증감할 수치형 필드
   * @param delta - 증감량 (양수: 증가, 음수: 감소)
   */
  _adjustPendingMetric(field: NumericInlineMetricField, delta: number): void {
    this._pendingState.adjustMetric(field, delta, this.pendingBaseStyle, () => this._emitStyleChange());
  }

  /**
   * 커서 상태(selection 없음)에서 인라인 스타일 필드를 **pending style**로 토글한다.
   *
   * 기존 런/문단은 변경하지 않고 이후 입력에 적용될 대기 스타일만 변경한다.
   * 토글 판정 기준은 `pendingNextStyle ?? pendingBaseStyle`의 해당 필드값이다
   * — pending이 없으면 커서 삽입점 유효 스타일(`currentStyle.textStyle`)을
   * 기저로 시드하는데, 이 값에 필드가 이미 토글 값(ON)이면 pending 자체를
   * 설정하지 않는다(유효 OFF → 제거 대상 없음). pending이 있고 해당 필드가
   * 토글 값과 동일하면 pending에서 필드를 제거한다 — 남은 필드가 없으면
   * pending 전체를 해제한다.
   *
   * 발화: `_emitStyleChange()`만 호출한다 (textChange 없음 — 기존 텍스트가
   * 변하지 않기 때문). `_setPendingNextStyle`과 동일하게 pending 설정 시
   * `_lastStyleJson`을 리셋한다 — 이후 커서 이동 해제 시의 styleChange가
   * dedupe로 생략되지 않는다. 이벤트 페이로드의 `pendingStyle`은
   * `_dispatch`가 `pendingNextStyle`을 채워 넣는다 — 호스트 툴바가 pending
   * 상태를 그대로 표시한다 (use-editor-selection-style의 `event.pendingStyle`
   * 우선 채택 계약).
   *
   * @example
   * ```ts
   * // 커서 상태, pending 없음, 삽입점 유효 스타일 underline=false
   * _togglePendingInlineStyle("underline", true);
   * // → pending = { ...유효스타일, underline: true } 설정, 이후 타이핑에 밑줄 런 삽입
   * _togglePendingInlineStyle("underline", true);
   * // → pending에서 underline 제거 (이후 타이핑은 유효 스타일 그대로)
   * ```
   *
   * @param field - 토글할 TextInlineStyle 필드명
   * @param value - 토글 ON 값
   */
  _togglePendingInlineStyle<K extends keyof TextInlineStyle>(field: K, value: NonNullable<TextInlineStyle[K]>): void {
    this._pendingState.toggleMetric(field, value, this.pendingBaseStyle, () => this._emitStyleChange());
  }

  /**
   * 토글 단축키의 진입 라우터 — selection 상태에 따라 경로를 갈린다.
   *
   * - selection 있음 → `_toggleInlineStyle` (선택 범위 런 즉시 토글)
   * - selection 없음(커서 상태) → `_togglePendingInlineStyle` (pending style 토글,
   *   기존 런/문단은 변경하지 않는다 — § 4.1.7 pending 계약)
   *
   * @param field - 토글할 TextInlineStyle 필드명
   * @param value - 토글 ON 값
   */
  private _toggleOrPendingStyle<K extends keyof TextInlineStyle>(field: K, value: NonNullable<TextInlineStyle[K]>): void {
    if (this._cursorModel.selection) {
      this._toggleInlineStyle(field, value);
    } else {
      this._togglePendingInlineStyle(field, value);
    }
  }

  /**
   * 현재 선택 영역의 인라인 스타일 필드를 토글한다.
   *
   * 선택 영역 전체가 이미 해당 값이면 제거(기본 복귀), 아니면 적용한다.
   *
   * @param field - 토글할 TextInlineStyle 필드명
   * @param value - 적용할 값
   */
  _toggleInlineStyle<K extends keyof TextInlineStyle>(field: K, value: NonNullable<TextInlineStyle[K]>): void {
    const sel = this._cursorModel.selection;
    if (!sel) return;
    const model = this._textFrame.model;
    if (!model) return;

    const { start, end } = sel.normalized();
    if (start.textOffset >= end.textOffset) return;

    const plain = model.plainText;
    this._runMap = toggleStyleInRunMap({
      runMap: this._runMap,
      start: start.textOffset,
      end: end.textOffset,
      field,
      value,
      effectiveStyle: model.effectiveTextStyle,
      getEffectiveStyleAt: (offset) => model.getEffectiveStyleAt(offset),
      resolveRunBaseStyle: (entry) => this._resolveRunBaseStyle(model, plain, entry),
    });

    const plainText = this._getPlainText();
    model.textContent = plainToInline(plainText, this._runMap);
    this._textFrame.flushRender();
    this._emitStyleChange();
    this._manager._notifyTextChange(this);
  }
}
