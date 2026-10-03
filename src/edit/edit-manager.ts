import { LayoutParagraphElement } from "@/components/layout/paragraph.element";
import { DocumentEngine } from "@/engine";
import { LayoutPageElement } from "@/components/layout/page.element";
import { LayoutBoxElement } from "@/components/layout/box.element";
import { LayoutTableCellElement } from "@/components/layout/td.element";
import { LayoutTableElement } from "@/components/layout/table.element";
import type { EditManagerHost } from "./edit-manager-host";
import type { TextEditController, CurrentStyle } from "./text-edit-controller";
import type { TextInlineStyle, TextStyle, ParagraphStyle } from "@/types/style";
import { inlineToPlain, plainToInline, normalizeRunMap, resolvePatchAgainstInherit, stripRunFields, type NumericInlineMetricField, type RunMap } from "./run-map";
import { InsertController } from "./insert-controller";
import { LayoutEditController } from "./layout-edit-controller";
import { LayoutSelectionController } from "./layout-selection-controller";
import { PlaceGunController } from "./place-gun-controller";
import { threadFrameCoverage, filterTopLevelLayouts } from "./edit-manager-introspect";
import { clipRangeToFrame, computeThreadSelectionMaskRects, clampOffsetToThreadChain, findThreadByParagraphId, mapPointToThreadFrames, type ThreadFrameHit } from "./thread-selection";
import type { LayoutSelectionElement } from "@/components/edit/selection.element";
import { SelectionRange } from "@/types/edit";
import type { ThreadSelectionState } from "@/types/edit";
import type { InsertMode, InsertEventDetail, InsertPosition, LayoutEditType, LayoutEditModeInput, LayoutAddEventDetail, LayoutRemoveEventDetail, EditModeState, BoxPropertyChangeEventDetail, ContextMenuEventDetail, PlaceGunItem, PlaceGunChangeEventDetail, PlaceGunBeforeEventDetail, PlaceGunAfterEventDetail, TableCellSelectionChangeDetail, TableCellSelection, ImagePropertyChangeEventDetail } from "@/types/edit";
import type { BoxRole } from "@/types/layout";
import { LayoutImageElement } from "@/components/layout/image.element";
import { ImageEditController } from "./image-edit-controller";
import { DEFAULT_SHORTCUT_METRIC_STEPS, TEXT_INLINE_STYLE_FIELDS, type ShortcutMetricSteps } from "@/constants";

/** 레이아웃 편집 대상 요소 (box 및 TD) */
export type LayoutElement = LayoutBoxElement | LayoutTableCellElement;

/**
 * flatten 순회 컨테이너 최소 계약 (items + localName).
 *
 * box/td/page/document 요소를 모두 수용한다. `LayoutElement` 공용체를
 * 건드리지 않고 이 파일의 순회 함수 시그니처만 넓힌다.
 */
interface FlattenContainer {
  readonly items: { readonly zIndex: number; readonly localName: string }[];
}

/**
 * 글로벌 편집 관리 이벤트 타입.
 */
export type EditManagerEventType =
  | 'focusChange'
  | 'textChange'
  | 'styleChange'
  | 'selectionStart'
  | 'selectionEnd'
  | 'cursorMove'
  | 'layoutSelectionChange'
  | 'layoutMove'
  | 'layoutResize'
  | 'layoutAdd'
  | 'layoutRemove'
  | 'insert'
  | 'insertCancel'
  | 'modeChange'
  | 'boxPropertyChange'
  | 'contextMenu'
  | 'placeGunChange'
  | 'placeGunBefore'
  | 'placeGunAfter'
  | 'cellSelectionChange'
  | 'imageMove'
  | 'imageResize'
  | 'imagePropertyChange';

/**
 * 글로벌 편집 관리 이벤트.
 */
export interface EditManagerEvent {
  /** 이벤트 타입 */
  type: EditManagerEventType;
  /** 이벤트가 발생한 단락 요소 (포커스된 단락) */
  paragraph: LayoutParagraphElement;
  /** 이벤트가 발생한 편집 컨트롤러 (레이아웃/삽입/PlaceGun 이벤트에서는 null) */
  controller: TextEditController | null;
  /** 이전 포커스 단락 (focusChange 이벤트에서만) */
  previousParagraph?: LayoutParagraphElement | null;
  /** 이전 편집 컨트롤러 (focusChange 이벤트에서만) */
  previousController?: TextEditController | null;
  /**
   * 커서/선택 위치의 유효 스타일 (styleChange 이벤트에서만).
   *
   * selection이 없으면 커서 위치의 최종 스타일(상속 + 문단 + 런 병합),
   * selection이 있으면 영역 내 모든 위치에서 공통인 필드만 담긴다 —
   * 영역 내에 상이한 값이 있는 필드는 생략된다. textStyle/paragraphStyle 각각 반환.
   */
  style?: CurrentStyle;
  /**
   * 현재 pending style (styleChange 이벤트에서만).
   *
   * 커서 상태의 pending 토글(`togglePendingInlineStyle`)이 발화한
   * styleChange에만 담긴다 — 호스트 툴바는 `style`(커서 유효 스타일) 대신
   * 이 값을 표시한다 (pending은 이후 입력의 전체 인라인 스타일이므로).
   * `undefined`면 pending이 없는 일반 styleChange다 — 기존 수신자의
   * `pendingNextStyle !== undefined` 무시 로직과 충돌하지 않는다.
   */
  pendingStyle?: Partial<TextInlineStyle>;
  /** 레이아웃 선택 변경 시 선택된 요소들 (layoutSelectionChange 이벤트에서만) */
  selectedLayouts?: LayoutElement[];
  /** 레이아웃 선택 변경 시 이전 선택 요소들 (layoutSelectionChange 이벤트에서만) */
  previousLayouts?: LayoutElement[];
  /** 레이아웃 이동 이벤트에서 이동된 요소 (layoutMove 이벤트에서만) */
  layoutElement?: LayoutElement;
  /** 삽입 완료 시 삽입된 요소 (insert 이벤트에서만) */
  element?: HTMLElement;
  /** 삽입 완료 시 부모 컨테이너 (insert 이벤트에서만) */
  container?: HTMLElement;
  /** reparent 모드에서 이동 후 부모 컨테이너 (layoutMove 이벤트에서만, reparent 시에만) */
  newContainer?: HTMLElement;
  /** reparent 모드에서 이동 전 부모 컨테이너 (layoutMove 이벤트에서만, reparent 시에만) */
  previousContainer?: HTMLElement;
  /** 이동 전 left 값 (layoutMove 이벤트에서만) */
  previousLeft?: number;
  /** 이동 전 top 값 (layoutMove 이벤트에서만) */
  previousTop?: number;
  /** 이동 후 left 값 (layoutMove, insert 이벤트에서만) */
  left?: number;
  /** 이동 후 top 값 (layoutMove, insert 이벤트에서만) */
  top?: number;
  /** 이동이 취소되었는지 여부 (ESC 취소 시 true) (layoutMove, insert 이벤트에서만) */
  canceled?: boolean;
  /** 리사이즈 전 width 값 (layoutResize 이벤트에서만) */
  previousWidth?: number;
  /** 리사이즈 전 height 값 (layoutResize 이벤트에서만) */
  previousHeight?: number;
  /** 리사이즈 후 width 값 (layoutResize, insert 이벤트에서만) */
  width?: number;
  /** 리사이즈 후 height 값 (layoutResize, insert 이벤트에서만) */
  height?: number;
  /** 삽입 요소의 배치 모드 (insert 이벤트에서만) */
  position?: InsertPosition;
  /** 삽입 요소의 zIndex (insert 이벤트에서만) */
  zIndex?: number;
  /** 레이아웃 요소 추가 상세 정보 (layoutAdd 이벤트에서만) */
  layoutAddDetail?: LayoutAddEventDetail;
  /** 레이아웃 요소 제거 상세 정보 (layoutRemove 이벤트에서만) */
  layoutRemoveDetail?: LayoutRemoveEventDetail;
  /** 모드 전환 전 상태 (modeChange 이벤트에서만) */
  previousMode?: EditModeState;
  /** 모드 전환 후 상태 (modeChange 이벤트에서만) */
  mode?: EditModeState;
  /** Box 속성 변경 상세 정보 (boxPropertyChange 이벤트에서만) */
  boxPropertyDetail?: BoxPropertyChangeEventDetail;
  /** 컨텍스트 메뉴 상세 정보 (contextMenu 이벤트에서만) */
  contextMenuDetail?: ContextMenuEventDetail;
  /** Place Gun 상태 변경 상세 정보 (placeGunChange 이벤트에서만) */
  placeGunDetail?: PlaceGunChangeEventDetail;
  /** Place Gun 발사 전 상세 정보 (placeGunBefore 이벤트에서만) */
  placeGunBeforeDetail?: PlaceGunBeforeEventDetail;
  /** Place Gun 발사 후 상세 정보 (placeGunAfter 이벤트에서만) */
  placeGunAfterDetail?: PlaceGunAfterEventDetail;
  /** 셀 블록 선택 변경 상세 정보 (cellSelectionChange 이벤트에서만) */
  cellSelectionDetail?: TableCellSelectionChangeDetail;
  /** 이미지 이동 이벤트 상세 정보 (imageMove 이벤트에서만) */
  imageDetail?: ImageMoveResizeEventDetail;
  /** 이미지 속성 변경 상세 정보 (imagePropertyChange 이벤트에서만) */
  imagePropertyDetail?: ImagePropertyChangeEventDetail;
}

/**
 * 이미지 이동/크기 조절 이벤트 상세 정보.
 */
export interface ImageMoveResizeEventDetail {
  /** 이동/크기 조절된 이미지 요소 */
  image: LayoutImageElement;
  /** 변경 전 x (mm) */
  previousX?: number;
  /** 변경 전 y (mm) */
  previousY?: number;
  /** 변경 전 width (mm) */
  previousWidth?: number;
  /** 변경 전 height (mm) */
  previousHeight?: number;
  /** 변경 후 x (mm) */
  x?: number;
  /** 변경 후 y (mm) */
  y?: number;
  /** 변경 후 width (mm) */
  width?: number;
  /** 변경 후 height (mm) */
  height?: number;
  /** ESC 취소 여부 */
  canceled?: boolean;
}

/**
 * 이벤트 리스너 함수 타입.
 */
export type EditManagerEventListener = (event: EditManagerEvent) => void;

/**
 * 글로벌 편집 관리자 (싱글톤).
 *
 * 문서 내 모든 `TextEditController` 인스턴스를 중앙에서 관리한다.
 * 한 번에 하나의 단락만 포커스를 가질 수 있으며, 포커스가 이동하면
 * 이전 단락의 선택 영역이 자동으로 해제된다.
 *
 * 외부 편집 UI에서 편집 상태를 제어하고 이벤트를 수신할 수 있도록
 * 이벤트 시스템과 상태 조회 API를 제공한다.
 *
 * @example
 * ```ts
 * const manager = layoutDocEl.editManager;
 *
 * // 이벤트 리스너 등록
 * manager.addEventListener('focusChange', (e) => {
 *   console.log('Focus moved to', e.paragraph);
 * });
 * manager.addEventListener('textChange', (e) => {
 *   console.log('Text changed in', e.paragraph);
 * });
 * manager.addEventListener('styleChange', (e) => {
 *   console.log('Style changed in', e.paragraph);
 * });
 *
 * // 상태 조회
 * const focusedParagraph = manager.focusedParagraph;
 * const cursorOffset = manager.cursorOffset;
 * const selection = manager.selection;
 * const style = manager.currentStyle;
 * ```
 */

/**
 * 회전된 박스인지 판정한다 (docs/BOX_ROTATION.md §6.2 v1 가드 공용 술어).
 *
 * 회전 박스는 v1에서 삽입/placegun/reparent/마키 등 축정렬 좌표계를 전제하는
 * 편집 조작을 거부한다. `rotation !== undefined` 판정은 omit-when-zero 규약과
 * 정확히 대응한다.
 *
 * @param el - 판정할 요소
 * @returns 회전된 박스면 true
 *
 * @example
 * ```ts
 * if (manager.selectedLayouts.some(isRotatedBox)) return; // v1 진입 차단
 * ```
 */
export function isRotatedBox(el: LayoutElement): boolean {
  return el instanceof LayoutBoxElement && el.rotation !== undefined;
}

export class EditManager {
  /**
   * 이 EditManager가 관리하는 호스트 요소 (page/document 공통 계약 — E-1).
   *
   * 실제 소비 표면(`querySelector*`/`ppm`/`visibleGuide` + Element 기능)만
   * 요구한다 — document 요소가 페이지로 위장하는 타입 거짓말을 제거한다.
   */
  private _pageEl: EditManagerHost & HTMLElement;
  private _controllers: Set<TextEditController> = new Set();
  private _focusedController: TextEditController | null = null;
  private _lastFocusedBox: LayoutBoxElement | null = null;
  private _listeners: Map<EditManagerEventType, Set<EditManagerEventListener>> = new Map();
  private _dispatching = false;
  private _selectedLayouts: LayoutElement[] = [];
  private _isLayoutDragging = false;
  private _isLayoutResizing = false;
  private _insertController: InsertController | null = null;
  private _insertMode: InsertMode | null = null;
  private _clickConsumeHandler: ((e: MouseEvent) => void) | null = null;
  private _clickConsumeTimer: ReturnType<typeof setTimeout> | null = null;
  private _layoutEditMode: boolean = false;
  private _layoutEditType: LayoutEditType = 'move';
  private _imageEditMode: boolean = false;
  private _focusedImage: LayoutImageElement | null = null;
  private _imageEditController: ImageEditController | null = null;
  /** 이미지 편집 모드 진입 이전 모드. ESC/blur 시 복귀용. */
  private _imageEditModeRestoreTarget: 'layout' | null = null;
  private _selectionController: LayoutSelectionController | null = null;
  private _layoutEditController: LayoutEditController | null = null;
  private _editableRoles: Set<BoxRole> | null = null;
  private _editableBoxIds: Set<string> | null = null;
  private _selectableRoles: Set<BoxRole> | null = null;
  private _selectableBoxIds: Set<string> | null = null;
  private _selectableRootId: string | null = null;

  private _placeGunItems: PlaceGunItem[] = [];
  private _placeGunPaused: boolean = false;
  private _placeGunController: PlaceGunController | null = null;

  /** 스레드 교차 선택 파생 상태 (단일 소스는 포커스 컨트롤러 SelectionRange — RULES §1.10) */
  private _threadSelection: ThreadSelectionState | null = null;

  /**
   * 마지막 프레임 경계 이관(커서/선택)의 키 컨텍스트 — 키 hold 자동 반복 중의
   * shiftKey 재평가 결함 방어용. `recordTransferKeyContext`가 기록하고,
   * `_heldKeyIsShiftExtending`이 소비한다.
   */
  private _lastTransferKeyContext: { key: string; shift: boolean; time: number } | null = null;

  /**
   * 프레임 경계 이관 시점의 키 컨텍스트를 기록한다 (컨트롤러 _onKeydown 소비).
   *
   * 현행 유일 호출부(컨트롤러 `_extendSelectionAcrossThreadBoundary`)가 확장
   * 이관에서만 호출하므로 `shift`는 항상 true다 — 감사 REF-5에서 상수
   * 파라미터 제거가 검토되었으나, 이관 컨텍스트(key+shift)의 의미적 명시성
   * (소비처 `_heldKeyIsShiftExtending`이 `ctx.shift`를 명시 판정)과 비-확장
   * 이관 방어 확장 가능성을 위해 파라미터를 유지한다.
   *
   * @param key - 이관을 유발한 커서 키 (event.key)
   * @param shift - 이관 시점의 shiftKey
   * @returns 없음
   * @throws 없음
   */
  recordTransferKeyContext(key: string, shift: boolean): void {
    this._lastTransferKeyContext = { key, shift, time: Date.now() };
  }

  /**
   * 직전 이관이 Shift 확장이었고 현재 repeat keydown이 같은 커서 키의 연속인지
   * 판정한다 — 키 hold 중 브라우저가 shiftKey=false로 재평가한 keydown을 이관
   * 시점의 shift 상태로 교정하는 데 소비된다 (시간 창 200ms — repeat 간격
   * 30~50ms의 여유 상한. Shift를 진짜 뗀 새 누름은 repeat=false라 이 경로가
   * 발화하지 않는다).
   *
   * @param key - 현재 repeat keydown의 커서 키
   * @returns 교정이 필요하면 true (이관 시점 shift가 true였던 경우)
   * @throws 없음
   */
  _heldKeyIsShiftExtending(key: string): boolean {
    const ctx = this._lastTransferKeyContext;
    if (!ctx) return false;
    if (Date.now() - ctx.time > 200) return false;
    return ctx.key === key && ctx.shift;
  }
  /** mask 재동기 rAF 병합 핸들 */
  private _threadMaskRafId: number | null = null;
  /** 타 프레임 mask 요소 레지스트리 (paragraphId → 요소). 포커스 프레임은 컨트롤러 소유로 제외 */
  private _threadMasks = new Map<string, { el: LayoutSelectionElement; paragraphId: string }>();

  /**
   * CSS `transform: scale(s)`이 적용된 환경을 위한 화면 scale 보정 계수.
   * `screenPxToMm()`/`screenDeltaToMm()`이 `originalPpm * scale`을 사용해
   * 변환된 픽셀 좌표를 mm으로 정확히 환산한다. 기본값 1.0.
   */
  private _scale: number = 1;

  /**
   * 편집 중 보더가 없는 box/td에 빨간 점선 placeholder border를 표시할지 여부.
   * 휘발성 — 데이터에 저장되지 않으며 편집 세션 중에만 적용된다.
   */
  private _showPlaceholderBorders: boolean = true;

  /**
   * 모드 전환 이벤트 억제 플래그.
   *
   * 모드 setter가 내부에서 다른 모드 setter를 호출할 때 중간 상태의
   * `modeChange` 이벤트가 발생하는 것을 방지한다.
   * 최종적으로 모드가 확정된 후 한 번만 이벤트가 발생한다.
   */
  private _modeChangeSuppressed: boolean = false;

  /** 편집 루트 box id. null이면 제한 없음. 지정 시 해당 box 내부 요소만 편집 가능, Root 자체는 편집 불가. */
  private _editableRootId: string | null = null;

  /** 드래그/리사이즈 시 그리드 스냅 활성 여부. true면 스냅, false면 자유 이동/크기. */
  private _snapEnabled = true;

  /** 스페이스 키 누름 여부. 팬 모드에서 마키/드래그를 억제한다. 외부에서 설정. */
  private _spacePressed = false;

  /**
   * 텍스트 스타일 단축키의 증감량 (엔진 저장 단위).
   *
   * 호스트가 업체 표시 단위(Q·pt·U 등)에 맞춰 교체한다 — 단축키 1회가
   * 표시값 1만큼 움직이게 한다. 기본값은 `DEFAULT_SHORTCUT_METRIC_STEPS`
   * (기존 상수와 동일)이므로 주입하지 않으면 기존 동작을 유지한다.
   */
  shortcutSteps: ShortcutMetricSteps = { ...DEFAULT_SHORTCUT_METRIC_STEPS };

  /**
   * 이 EditManager가 관리하는 호스트 요소.
   *
   * 문서별로 독립적인 인스턴스이므로, 전역 DOM 순회(`document.querySelectorAll`)
   * 대신 이 요소의 하위 트리만 순회한다. page/document 공통 계약(`EditManagerHost`)
   * 으로 반환한다 — 호출부 6곳이 Element 기능(getBoundingClientRect 등)을 함께
   * 쓰므로 인터섹션 타입을 유지한다 (E-1, 호환 유지).
   */
  get pageEl(): EditManagerHost & HTMLElement { return this._pageEl; }

  /**
   * 스레드 조정 엔진을 해석한다 (문서 엔진 우선, 독립 페이지 폴백).
   *
   * 루트가 문서 요소(`LayoutDocumentElement`)면 `DocumentEngine`을 반환하고,
   * 독립 페이지(레거시 단일 페이지 구성)면 `PageEngine`을 반환한다. 두 엔진은
   * 스레드 API(`relayoutThreads`/`ensureThreadFramesFresh`/`findEngineById`/
   * `findEnginesByIds`/`data.threads`)가 구조적으로 동일하므로 호출부는
   * 구조적 타입으로 소비한다.
   *
   * @returns 문서 또는 페이지 엔진. 연결 전이면 undefined.
   */
  private get _threadEngine(): DocumentEngine | undefined {
    // 루트 자체가 문서 요소일 수 있다 (문서가 EditManager를 소유하는 경우).
    // 문서 식별은 duck-typing `type === 'document'`가 아닌 isDocumentHost 계약으로
    // 정식화한다 (E-1) — host 인터페이스에 문서 식별 메서드가 없으면 이 우회
    // 판정이 계약 밖 구조 지식으로 남는다.
    let el: Element | null = this._pageEl;
    while (el) {
      if ((el as unknown as { isDocumentHost?: () => boolean }).isDocumentHost?.() === true) {
        return (el as unknown as { engine?: DocumentEngine }).engine;
      }
      el = el.parentElement;
    }
    // 독립 페이지 폴백 — document 아래의 page는 위 루프에서 document 호스트를
    // 발견한다. 이 폴백은 레거시 단일 페이지(문서 없는 루트) 전용이다.
    return (this._pageEl as unknown as { threadEngine?: DocumentEngine }).threadEngine;
  }

  /**
   * 문서 요소의 시분할 표시 패스 대기열을 동기 소진한다 (③′).
   *
   * 포커스는 렌더된 컬럼/span 좌표계를 요구하므로 편집 진입 전에 대기열을
   * 소진한다. 문서 요소가 없거나(독립 페이지) 시분할이 비활성이면 no-op.
   */
  private _flushProgressiveDisplay(): void {
    let el: Element | null = this._pageEl;
    while (el) {
      const docEl = el as unknown as { flushProgressiveLayout?: () => void };
      if (typeof docEl.flushProgressiveLayout === 'function') {
        docEl.flushProgressiveLayout();
        return;
      }
      el = el.parentElement;
    }
  }

  /**
   * 주어진 문서 요소를 관리하는 편집 관리자를 생성한다.
   *
   * 문서별로 하나의 인스턴스를 생성하며, `LayoutPageElement.connectedCallback`
   * 또는 외부(LayoutEditor React 컴포넌트)가 인스턴스를 생성해 `editManager`
   * 프로퍼티로 할당한다. 생성 시 `LayoutSelectionController`를 즉시 생성하고
   * attach하여 클릭/더블클릭/컨텍스트메뉴 이벤트를 문서 연결과 동시에 처리한다.
   *
   * @param pageEl - 이 EditManager가 관리할 호스트 요소 (page/document 공통)
   */
  constructor(pageEl: EditManagerHost & HTMLElement) {
    this._pageEl = pageEl;
    this._selectionController = new LayoutSelectionController(this._pageEl, this);
    this._selectionController.attach();
  }

  /**
   * `reset()` 후 컨트롤러 이벤트 리스너를 재등록한다.
   *
   * `reset()`이 `_selectionController.detach()`를 호출하여 리스너가 해제된 후,
   * `layoutEditMode = false`는 no-op이므로 `_updateControllers()`가 호출되지 않아
   * 리스너가 재등록되지 않는다. 이 메서드를 명시적으로 호출해야 한다.
   */
  reattachControllers(): void {
    this._selectionController?.attach();
    if (this._layoutEditController) {
      this._layoutEditController.attach();
    }
    if (this._placeGunController) {
      this._placeGunController.attach();
    }
  }

  /**
   * 현재 편집 모드 상태 스냅샷을 반환한다.
   *
   * `modeChange` 이벤트의 payload 생성에 사용된다.
   *
   * @returns 현재 모드 상태
   */
  private _getModeState(): EditModeState {
    return {
      textEditMode: this._textEditMode,
      layoutEditMode: this._layoutEditMode,
      layoutEditType: this._layoutEditType,
      imageEditMode: this._imageEditMode,
      insertMode: this._insertMode,
    };
  }

  /**
   * 모드 전환 이벤트를 발생시킨다.
   *
   * `textEditMode`/`layoutEditMode`/`insertMode` setter에서 모드가 실제로 변경된 후 호출된다.
   * 이전 모드 상태와 새 모드 상태를 payload로 전달한다.
   *
   * @param previousMode - 전환 전 모드 상태
   * @internal
   */
  _dispatchModeChange(previousMode: EditModeState): void {
    if (this._dispatching) return;
    if (this._modeChangeSuppressed) return;
    const listeners = this._listeners.get('modeChange');
    if (!listeners || listeners.size === 0) return;

    const mode = this._getModeState();
    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'modeChange',
            paragraph: null as unknown as LayoutParagraphElement,
            controller: null,
            previousMode,
            mode,
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * CSS `transform: scale(s)`이 적용된 환경을 위한 화면 scale 보정 계수를 설정한다.
   * 이후 `screenPxToMm()`/`screenDeltaToMm()`이 `originalPpm * scale`을 사용해
   * 변환된 픽셀 좌표를 mm으로 정확히 환산한다.
   *
   * @example
   * ```ts
   * const manager = layoutDocEl.editManager;
   * manager.setScale(0.5);  // zoom 50% 환경
   * manager.setScale(1);    // 원본
   * ```
   */
  setScale(scale: number): void {
    if (scale <= 0) {
      throw new Error(`EditManager.setScale: scale은 0보다 커야 합니다 (입력값: ${scale}).`);
    }
    this._scale = scale;
    this._pageEl.querySelectorAll<LayoutParagraphElement>('x-layout-paragraph').forEach((p) => {
      p.markStructureChangedAndRender();
    });
  }

  /** scale 보정 계수를 1로 원복한다. 컴포넌트 unmount 시 호출한다. */
  resetScale(): void {
    this._scale = 1;
  }

  /**
   * 모든 편집 상태를 초기화한다. LayoutEditor 컴포넌트가 unmount될 때 호출한다.
   *
   * 싱글톤 EditManager는 컴포넌트 전환 시에도 인스턴스가 유지되므로,
   * 이전 문서의 편집 상태(선택, 포커스, 모드, 컨트롤러, 필터 등)가
   * 새 문서에서 그대로 남아 요소 그리기 등의 동작을 방해하는 것을 방지한다.
   *
   * - 선택된 레이아웃 요소의 DOM 속성(`selected`, `text-focused`)을 제거한다.
   * - 포커스된 컨트롤러를 해제하고 blur 처리한다.
   * - 드래그/리사이즈 상태를 초기화한다.
   * - 모드(레이아웃 편집, 텍스트 편집, 삽입)를 모두 비활성화한다.
   * - 필터 역할/ID/루트를 초기화한다.
   * - 하위 컨트롤러(SelectionController 제외)를 detach/destroy한다.
   * - 클릭 소비 핸들러와 타이머를 정리한다.
   * - scale을 1로 원복한다.
   * - 이벤트 리스너는 제거하지 않는다 (React useEffect cleanup이 담당).
   *
    * @example
    * ```ts
    * // LayoutEditor unmount 시
    * React.useEffect(() => {
    *   return () => { layoutDocEl.editManager?.reset(); };
    * }, [layoutDocEl]);
    * ```
   */
  reset(): void {
    this.clearThreadSelection();

    for (const el of this._selectedLayouts) {
      el.removeAttribute('selected');
      el.removeAttribute('text-focused');
    }
    this._selectedLayouts = [];

    this._blurFocusedParagraph();
    this._focusedController = null;
    this._lastFocusedBox = null;

    this._isLayoutDragging = false;
    this._isLayoutResizing = false;
    this._dragTargets = [];
    this._dragStartPositions.clear();

    this._modeChangeSuppressed = true;
    this.textEditMode = false;
    this.layoutEditMode = false;
    this._imageEditMode = false;
    this._releaseImageFocus();
    this._imageEditModeRestoreTarget = null;
    this.insertMode = null;
    this._modeChangeSuppressed = false;

    if (this._selectionController) {
      this._selectionController.detach();
    }

    this._editableRoles = null;
    this._editableBoxIds = null;
    this._editableTextRoles = null;
    this._editableTextBoxIds = null;
    this._editableParagraphIds = null;
    this._selectableRoles = null;
    this._selectableBoxIds = null;
    this._selectableRootId = null;
    this._editableRootId = null;
    this._snapEnabled = true;
    this._spacePressed = false;

    if (this._layoutEditController) {
      this._layoutEditController.destroy();
      this._layoutEditController = null;
    }
    if (this._imageEditController) {
      this._imageEditController.destroy();
      this._imageEditController = null;
    }
    this._insertController = null;
    this._placeGunController = null;

    this._removeClickConsumeHandler();

    this._placeGunItems = [];
    this._placeGunPaused = false;
    this._multiSelect = false;
    this._scale = 1;

    this._dispatchModeChange({
      textEditMode: false,
      layoutEditMode: false,
      layoutEditType: 'move',
      imageEditMode: false,
      insertMode: null,
    });
  }

  /** 현재 scale 보정 계수를 반환한다. */
  get scale(): number {
    return this._scale;
  }

  /** 보더 없는 box/td의 placeholder border 표시 여부를 반환한다. */
  get showPlaceholderBorders(): boolean {
    return this._showPlaceholderBorders;
  }

  /**
   * 보더 없는 box/td의 placeholder border 표시 여부를 설정한다.
   * 변경 시 모든 box/td에 `[show-placeholder-borders]` 속성을 토글하여
   * CSS 규칙이 즉시 반응하도록 하고, document의 가이드 컬럼 표시도
   * 함께 토글한다.
   */
  set showPlaceholderBorders(value: boolean) {
    if (this._showPlaceholderBorders === value) return;
    this._showPlaceholderBorders = value;
    const boxes = this._pageEl.querySelectorAll('x-layout-box');
    for (const el of boxes) {
      if (value) {
        el.setAttribute('show-placeholder-borders', '');
      } else {
        el.removeAttribute('show-placeholder-borders');
      }
    }
    const tds = this._pageEl.querySelectorAll('x-layout-td');
    for (const el of tds) {
      (el as unknown as { layout: () => void }).layout();
    }
    this._pageEl.visibleGuide = value;
  }

  /**
   * 화면 clientX/clientY 픽셀 좌표를 mm으로 환산한다.
   * `transform: scale(s)` 환경에서 `getBoundingClientRect()`가 반환하는 픽셀과
   * 같은 좌표계이므로 `originalPpm * s`로 나누어 정확하게 환산한다.
   *
   * @example
   * ```ts
   * const leftMm = manager.screenPxToMm(event.clientX - rect.left);
   * ```
   */
  screenPxToMm(px: number): number {
    return px / (this._pageEl.ppm * this._scale);
  }

  /**
   * 화면 픽셀 델타(deltaX/deltaY)를 mm 델타로 환산한다.
   * `screenPxToMm`의 델타 전용 wrapper.
   */
  screenDeltaToMm(deltaPx: number): number {
    return deltaPx / (this._pageEl.ppm * this._scale);
  }

  /**
   * 편집 컨트롤러를 등록한다.
   * `TextEditController` 생성자에서 호출된다.
   * @internal
   */
  _register(controller: TextEditController): void {
    this._controllers.add(controller);
  }

  /**
   * 편집 컨트롤러를 해제한다.
   * `TextEditController.destroy()`에서 호출된다.
   * 포커스된 컨트롤러가 해제되면 포커스를 null로 설정한다.
   * @internal
   */
  _unregister(controller: TextEditController): void {
    this._controllers.delete(controller);
    if (this._focusedController === controller) {
      const previousParagraph = controller['_paragraph'] as LayoutParagraphElement;
      this._clearBoxSelectionForParagraph(previousParagraph);

      const parentBox = previousParagraph?.parentElement;
      if (parentBox instanceof LayoutBoxElement && this._selectedLayouts.includes(parentBox)) {
        const previousLayouts = [...this._selectedLayouts];
        parentBox.removeAttribute('selected');
        this._selectedLayouts = this._selectedLayouts.filter(el => el !== parentBox);
        this._dispatchLayoutSelection(previousLayouts);
      }

      this._lastFocusedBox = null;
      this._focusedController = null;
      // 스레드 교차 선택 강등: 선택의 단일 소스(포커스 컨트롤러 SelectionRange)가
      // 사라졌으므로 파생 스냅샷도 소멸시킨다 — getter가 컨트롤러 없이
      // `_threadSelection` 필드를 폴백 반환해 park된(포커스 소실) 상태에서
      // 선택이 살아있는 것처럼 보이는 누수를 방지한다.
      this._threadSelection = null;
      this._dispatch('focusChange', null, previousParagraph, controller);
    }
  }

  /**
   * 포커스를 요청한다.
   * `TextEditController._onFocus()`에서 호출된다.
   * 다른 컨트롤러가 포커스를 가지고 있으면 해당 컨트롤러의 선택 영역을 해제하고
   * blur 처리한 후, 새 컨트롤러에게 포커스를 부여한다.
   * @internal
   */
  _requestFocus(controller: TextEditController): void {
    if (this._focusedController === controller) return;

    const previousController = this._focusedController;
    const previousParagraph = previousController?.['_paragraph'] as LayoutParagraphElement | undefined;

    this._flushProgressiveDisplay();

    // 범위-증명 편집 안전장치 (단일 관문): 스킵되어 구 story 참조를 보유한
    // 스레드 프레임을 편집 소스로 삼기 전에 신선화한다. 생략하면 커밋이 구
    // 내용 기반으로 이뤄져 다른 프레임의 편집이 덮어써진다 (실측: IME 커밋·
    // 경계 backspace·역방향 페이지 편집 시나리오에서 story 소실 재현).
    // 포커스 진입의 모든 경로(focusParagraph/텍스트 클릭/더블클릭/테이블
    // 키보드)가 textarea focus → 이 관문으로 수렴하므로 여기서 1회만 검사한다.
    // 신선화 시 textarea/runMap은 postRender 동기화가 필요하므로 flushRender한다.
    const newParagraph = controller['_paragraph'] as LayoutParagraphElement;
    if (newParagraph.id) {
      const engine = this._threadEngine;
      const refreshed = engine?.ensureThreadFramesFresh(new Set([newParagraph.id]));
      if (refreshed) {
        newParagraph.flushRender();
      }
    }

    // _blurInternal이 _releaseFocus를 호출하여 focusChange를 dispatch할 수 있으므로,
    // 먼저 _focusedController를 null로 설정하여 _releaseFocus가 no-op이 되도록 한다.
    this._focusedController = null;

    if (previousController) {
      (previousController as unknown as { _clearSelection(): void })._clearSelection();
      (previousController as unknown as { _blurInternal(): void })._blurInternal();
    }
    this._scheduleThreadMaskSync();

    if (previousParagraph) {
      this._clearBoxSelectionForParagraph(previousParagraph);
    }
    this._selectBoxForParagraph(newParagraph);
    this._lastFocusedBox = newParagraph.parentElement instanceof LayoutBoxElement
      ? newParagraph.parentElement
      : null;
    this._focusedController = controller;
    this._dispatch('focusChange', controller, previousParagraph ?? null, previousController);
  }

  /**
   * 포커스를 해제한다.
   * `TextEditController._onBlur()`에서 호출된다.
   * @internal
   */
  _releaseFocus(controller: TextEditController): void {
    if (this._focusedController !== controller) return;
    const previousParagraph = controller['_paragraph'] as LayoutParagraphElement;
    this._clearBoxSelectionForParagraph(previousParagraph);
    this._focusedController = null;
    this._dispatch('focusChange', null, previousParagraph, controller);
    this._scheduleThreadMaskSync();

    if (controller._consumePendingTextChange()) {
      this._dispatch('textChange', controller);
    }
  }

  /**
   * 텍스트 변경 이벤트를 발생시킨다.
   * `TextEditController`에서 텍스트가 변경될 때 호출된다.
   * @internal
   */
  _notifyTextChange(controller: TextEditController): void {
    this._dispatch('textChange', controller);
    this._scheduleThreadMaskSync();
  }

  /**
   * 텍스트 변경 이벤트를 외부에서 발생시킨다.
   *
   * `TextEditController`를 거치지 않고 텍스트가 변경되는 경로
   * (PlaceGun 주입, AI fit 등)에서 호출하여 `textChange` 이벤트를
   * 디스패치한다. 구독자(`LayoutEditor`의 동기화 핸들러 등)는
   * 이벤트 페이로드에 의존하지 않고 자체적으로 최신 `element.data`를
   * 읽어 React state와 동기화한다.
   *
   * @param paragraph - 텍스트가 변경된 paragraph 요소. 이벤트 페이로드의
   *   `paragraph` 필드에 설정된다.
   * @example
   * ```ts
   * const manager = layoutDocEl.editManager;
   * // PlaceGun/AI fit 등 컨트롤러 외부 경로에서 텍스트 주입 후
   * manager.notifyTextChange(paragraph);
   * ```
   */
  notifyTextChange(paragraph: LayoutParagraphElement): void {
    if (this._dispatching) return;
    // 구독자가 element.data → engine.extractData를 동기 읽으므로, 미커밋 dirty가
    // 남아 있으면 dirty 가드가 throw된다. 디스패치 전에 커밋을 보장한다.
    const model = paragraph.model;
    if (model?.hasPendingChanges) {
      paragraph.flushRender();
    }
    const listeners = this._listeners.get('textChange');
    if (!listeners || listeners.size === 0) return;

    const event: EditManagerEvent = {
      type: 'textChange',
      paragraph,
      controller: null,
    };

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 스타일 변경 이벤트를 발생시킨다.
   * `TextEditController`에서 스타일이 변경될 때 호출된다.
   * @internal
   */
  _notifyStyleChange(controller: TextEditController): void {
    this._dispatch('styleChange', controller);
  }

  /**
   * 선택 시작 이벤트를 발생시킨다.
   * `TextEditController`에서 선택이 시작될 때 호출된다.
   * @internal
   */
  _notifySelectionStart(controller: TextEditController): void {
    this._dispatch('selectionStart', controller);
  }

  /**
   * 선택 종료 이벤트를 발생시킨다.
   * `TextEditController`에서 선택이 종료될 때 호출된다.
   * @internal
   */
  _notifySelectionEnd(controller: TextEditController): void {
    this._dispatch('selectionEnd', controller);
  }

  /**
   * 커서 이동 이벤트를 발생시킨다.
   * 키보드 입력, 마우스 클릭, 외부 API 등 커서 위치가 변경될 때 호출된다.
   * 키보드 연속 입력 시 최초 KeyDown과 마지막 KeyUp에만 발생한다.
   * @internal
   */
  _notifyCursorMove(controller: TextEditController): void {
    this._dispatch('cursorMove', controller);
  }

  /**
   * 이벤트 리스너를 등록한다.
   */
  addEventListener(type: EditManagerEventType, listener: EditManagerEventListener): void {
    if (!this._listeners.has(type)) {
      this._listeners.set(type, new Set());
    }
    this._listeners.get(type)!.add(listener);
  }

  /**
   * 이벤트 리스너를 제거한다.
   */
  removeEventListener(type: EditManagerEventType, listener: EditManagerEventListener): void {
    this._listeners.get(type)?.delete(listener);
  }

  /**
   * 현재 포커스된 단락 요소를 반환한다.
   * 포커스된 단락이 없으면 `null`이다.
   */
  get focusedParagraph(): LayoutParagraphElement | null {
    return this._focusedController?.['_paragraph'] as LayoutParagraphElement | null ?? null;
  }

  /**
   * 현재 포커스된 편집 컨트롤러를 반환한다.
   * 포커스된 컨트롤러가 없으면 `null`이다.
   */
  get focusedController(): TextEditController | null {
    return this._focusedController;
  }

  /**
   * 현재 커서 위치를 반환한다.
   * 포커스된 단락이 없으면 `null`이다.
   */
  get cursorOffset(): number | null {
    return this._focusedController?.cursorOffset ?? null;
  }

  /**
   * 현재 선택 영역을 반환한다.
   * 선택이 없거나 포커스된 단락이 없으면 `null`이다.
   * DOM의 `Selection` API와 유사하게 현재 selection 객체를 직접 조회할 수 있다.
   */
  get selection(): SelectionRange | null {
    return this._focusedController?.selection ?? null;
  }

  /**
   * 현재 커서 위치에서 유효한 스타일을 반환한다.
   * 포커스된 단락이 없으면 `null`이다.
   */
  get currentStyle(): CurrentStyle | null {
    return this._focusedController?.currentStyle ?? null;
  }

  /**
   * 현재 선택 영역에 인라인 스타일을 적용한다.
   *
   * 선택 영역이 없으면 아무 동작도 하지 않는다.
   *
   * @param style - 적용할 인라인 스타일 (부분 객체)
   */
  applyInlineStyle(style: Partial<TextInlineStyle>): void {
    this._focusedController?._applyInlineStyle(style);
  }

  /**
   * 현재 선택 영역의 인라인 스타일 필드를 토글한다.
   *
   * @param field - 토글할 필드명
   * @param value - 적용할 값
   */
  toggleInlineStyle<K extends keyof TextInlineStyle>(field: K, value: NonNullable<TextInlineStyle[K]>): void {
    this._focusedController?._toggleInlineStyle(field, value);
  }

  /**
   * 커서 상태(selection 없음)에서 인라인 스타일 필드를 **pending style**로 토글한다.
   *
   * 기존 런/문단은 변경하지 않고 이후 타이핑/붙여넣기/IME 확정 텍스트에
   * 적용될 대기 스타일만 변경한다. 판정 기준과 발화 계약은
   * `TextEditController._togglePendingInlineStyle` 참조 — `styleChange`
   * 이벤트의 `pendingStyle` 페이로드로 호스트 툴바가 pending 상태를
   * 표시한다. 포커스된 컨트롤러가 없으면 무음 무시한다.
   *
   * @param field - 토글할 필드명
   * @param value - 토글 ON 값
   */
  togglePendingInlineStyle<K extends keyof TextInlineStyle>(field: K, value: NonNullable<TextInlineStyle[K]>): void {
    this._focusedController?._togglePendingInlineStyle(field, value);
  }

  /**
   * 커서 상태(selection 없음)에서 수치형 인라인 스타일 필드를 **pending style**로
   * 증감한다 — InDesign 타이핑 속성 증감과 동일 개념 (§ 4.1.6).
   *
   * `pendingNextStyle ?? pendingBaseStyle`의 해당 필드값에 `delta`를 더해
   * pending을 재설정한다. selection 있으면 per-run 상대 증감 경로로 위임한다.
   * 포커스된 컨트롤러가 없으면 무음 무시한다.
   *
   * @param field - 증감할 수치형 필드 (`fontSize` | `letterSpacing` | `widthRatio` | `spaceRatio`)
   * @param delta - 증감량 (양수: 증가, 음수: 감소)
   */
  adjustPendingMetric(field: NumericInlineMetricField, delta: number): void {
    this._focusedController?._adjustOrPendingMetric(field, delta);
  }

  /**
   * 텍스트/문단 스타일 주입의 단일 진입점.
   *
   * 편집 상태에 따라 주입 대상을 판별한다:
   * 1. 텍스트 편집 모드에서 포커스 + selection 있음 → 선택 범위에 인라인 주입
   *    (컨트롤러에 위임)
   * 2. 텍스트 편집 모드에서 포커스 + selection 없음 → 커서가 인라인 런 안이면
   *    해당 런만 업데이트, 런 밖이면 paragraph 자체 스타일 수정 + 전체 캐스케이드
   *    (컨트롤러에 위임 — 인라인 불가 필드는 항상 paragraph로 라우팅)
   * 3. 포커스 없이 selected 상태 → **선택된 모든** paragraph / paragraph-box의
   *    단일 paragraph에 순회 주입. lock된 대상은 스킵하고, 하나라도 성공하면 `true`.
   *
   * 어느 경로든 처리 후 런 맵을 정규화하고 커서/selection을 보존한다.
   *
   * @param textPatch - 적용할 TextStyle 부분 객체 (제공된 필드만 부분 업데이트)
   * @param paragraphPatch - 적용할 ParagraphStyle 부분 객체 (제공된 필드만)
   * @returns 최소 1개 대상에 주입이 수행되었으면 `true`
   */
  applyTextStyle(textPatch: Partial<TextStyle> = {}, paragraphPatch: Partial<ParagraphStyle> = {}): boolean {
    if (this._focusedController) {
      this._focusedController._applyTextStyle(textPatch, paragraphPatch);
      // 스레드 교차 선택의 문단 스타일 의미론: paragraphPatch(문단 전용 필드)가
      // 있고 selection이 스레드 체인을 가로지르면, anchor 프레임(포커스 — 위
      // _applyTextStyle이 이미 처리)을 제외한 "선택이 닿는 타 프레임"에도
      // 적용한다. 인라인 patch는 story-절대 런 적용(applyStyleToRange)이라
      // 교차가 이미 성립하므로 타 프레임 라우팅이 불필요하다 (v1 검증 [9]).
      this._applyThreadParagraphStyleToSiblings(textPatch, paragraphPatch);
      return true;
    }

    // 포커스 없이 selected 상태인 paragraph / paragraph-box 경로 — 다중 선택 지원
    const targets = this._resolveSelectedParagraphTargets();
    let succeeded = false;
    for (const target of targets) {
      if (this._applyParagraphLevelStyle(target, textPatch, paragraphPatch)) {
        succeeded = true;
      }
    }
    return succeeded;
  }

  /**
   * 스레드 교차 selection에 paragraphPatch(문단 전용 필드)를 타 프레임에
   * 전파한다.
   *
   * anchor 프레임(포커스 컨트롤러)은 `_applyTextStyle`이 이미 paragraphPatch를
   * 적용했으므로 이중 적용 금지다 — 이 메서드는 selection이 교차할 때
   * **anchor 프레임을 제외한 나머지 프레임**에만 `_applyParagraphLevelStyle`을
   * 수행한다. 문단 전용 필드(indent 포함)는 모두 ParagraphStyle 소속으로
   * paragraphPatch에 담겨 오므로 patch 합병이 없다. 인라인 가능 필드는
   * selection 경로의 의미("그 영역에만 적용")를 유지하기 위해 전파하지 않는다.
   *
   * @param _textPatch - 미사용 (indent가 ParagraphStyle 이동 후 시그니처 호환 유지)
   * @param paragraphPatch - 전파할 ParagraphStyle 부분 객체. 비어 있으면 no-op.
   * @returns 없음
   * @throws 없음
   */
  private _applyThreadParagraphStyleToSiblings(
    _textPatch: Partial<TextStyle>,
    paragraphPatch: Partial<ParagraphStyle>,
  ): void {
    const controller = this._focusedController;
    if (!controller) return;
    const selection = controller.selection;
    if (!selection) return;
    const { start, end } = selection.normalized();
    if (start.textOffset >= end.textOffset) return;

    const paragraph = (controller as unknown as { _paragraph: LayoutParagraphElement })._paragraph;
    const threadId = findThreadByParagraphId(this._threadEngine, paragraph.id ?? '');
    if (!threadId) return;
    const engine = this._threadEngine;
    const thread = (engine?.data.threads ?? []).find(t => t.id === threadId);
    const frameIds = thread?.paragraphIds ?? [];

    for (const frameId of frameIds) {
      if (frameId === paragraph.id) continue;
      const coverage = this._threadFrameCoverage(frameId);
      const clipped = clipRangeToFrame(coverage, start.textOffset, end.textOffset);
      if (!clipped) continue;
      const el = this._pageEl.querySelector('#' + CSS.escape(frameId));
      if (!(el instanceof LayoutParagraphElement)) continue;
      // 문단 전용 필드(textPatch의 비인라인 필드)는 없다 — indent를 포함한 문단
      // 전용 필드는 ParagraphStyle 소속으로 paragraphPatch에 직접 전달되므로
      // 타입 캐스팅 합병 없이 paragraphPatch만 전파한다 (구 indent
      // paragraphStyle 오주입 결함의 근원인 textPatch→ParagraphStyle 캐스팅 제거).
      if (Object.keys(paragraphPatch).length === 0) continue;
      this._applyParagraphLevelStyle(el, {}, paragraphPatch);
      el.markStructureChangedAndRender();
    }
    this._scheduleThreadMaskSync();
  }

  /**
   * 이후 입력에 적용될 대기 스타일(pending style)을 설정한다.
   *
   * 포커스된 컨트롤러에 위임한다. 기존 런/문단에는 즉시 적용하지 않고 보관하며,
   * 이후 타이핑/붙여넣기/IME 확정 텍스트가 이 스타일의 런으로 삽입된다.
   * 커서 이동·selection 형성 시 해제된다.
   *
   * @param style - 이후 입력에 적용할 인라인 스타일 (부분 객체). `undefined`면 해제
   * @returns 설정 성공 여부 (포커스된 컨트롤러가 없으면 false)
   */
  setPendingNextStyle(style: Partial<TextInlineStyle> | undefined): boolean {
    if (!this._focusedController) return false;
    this._focusedController._setPendingNextStyle(style);
    return true;
  }

  /**
   * 현재 대기 스타일을 반환한다.
   *
   * @returns 포커스된 컨트롤러의 대기 스타일. 없으면 `undefined`
   */
  get pendingNextStyle(): Partial<TextInlineStyle> | undefined {
    return this._focusedController?.pendingNextStyle;
  }

  /**
   * pending 병합의 기저 스타일을 반환한다.
   *
   * 현재 커서 위치의 삽입점 유효 스타일(인라인 포함)로, 호스트가 pending을
   * **최초로 설정할 때** 이 값으로 시드해야 한다 — pending은 "이후 입력에
   * 적용될 전체 스타일"이므로 새로 설정하는 필드만 덮어쓰고 나머지는 현재
   * 위치의 유효 스타일을 유지해야 타이핑 연속성이 보존된다. 복사본을
   * 반환하므로 currentStyle 내부 객체의 참조 유출이 없다.
   *
   * @returns pending 병합의 기저가 될 유효 스타일
   */
  get pendingBaseStyle(): Partial<TextInlineStyle> {
    return this._focusedController?.pendingBaseStyle ?? {};
  }

  /**
   * 레이아웃 선택 상태에서 스타일 주입 대상 paragraph 목록을 수집한다.
   *
   * selected 요소가 paragraph이면 그대로, content-type='paragraph' box면
   * 그 box의 contentElement(단일 paragraph)를 대상에 추가한다. 복수 선택이면
   * 모든 selected 요소가 대상이 된다. lock 등 접근 불가 대상은 이 단계에서 제외한다.
   */
  private _resolveSelectedParagraphTargets(): LayoutParagraphElement[] {
    const targets: LayoutParagraphElement[] = [];
    for (const el of this._selectedLayouts) {
      if (el instanceof LayoutParagraphElement) {
        if (this._paragraphEditableForStyleInjection(el)) targets.push(el);
        continue;
      }
      if (el instanceof LayoutBoxElement && el.contentType === 'paragraph') {
        const content = el.contentElement;
        if (content instanceof LayoutParagraphElement && this._paragraphEditableForStyleInjection(content)) {
          targets.push(content);
        }
      }
    }
    return targets;
  }

  /**
   * 스타일 주입 대상 paragraph가 편집 가능한지 판정한다.
   * lock 등 편집 제한을 `isParagraphEditable`로 재사용한다.
   */
  private _paragraphEditableForStyleInjection(paragraph: LayoutParagraphElement): boolean {
    if (this.textEditMode) {
      return this.isParagraphEditable(paragraph);
    }
    const parentBox = paragraph.parentElement instanceof LayoutBoxElement ? paragraph.parentElement : null;
    return !parentBox || !this._isBoxOrAncestorLocked(parentBox);
  }

  /**
   * paragraph 자체 스타일에 부분 업데이트를 적용하고, 명시 주입 필드를
   * 내부 모든 인라인 런에 캐스케이드한 뒤 런 맵을 정규화한다.
   *
   * 컨트롤러가 없는(포커스 없는) selected 상태에서 동작하므로 런 맵은
   * `inlineToPlain(model.textContent)`에서 직접 추출한다.
   */
  private _applyParagraphLevelStyle(
    paragraph: LayoutParagraphElement,
    textPatch: Partial<TextStyle>,
    paragraphPatch: Partial<ParagraphStyle>,
  ): boolean {
    const model = paragraph.model;
    if (!model) return false;

    // 상속 회귀(inherit revert): patch 값이 inheritStyle과 동일하면 오버라이드를
    // 만들지 않고 기존 오버라이드를 제거한다. undefined 값도 오버라이드 제거 의미.
    const inheritStyle = model.inheritStyle as Record<string, unknown> | undefined;
    const resolvedTextPatch = resolvePatchAgainstInherit(
      textPatch as Record<string, unknown>,
      inheritStyle,
    ) as Partial<TextStyle>;
    const resolvedParagraphPatch = resolvePatchAgainstInherit(
      paragraphPatch as Record<string, unknown>,
      inheritStyle,
    ) as Partial<ParagraphStyle>;

    const INLINE_FIELDS = TEXT_INLINE_STYLE_FIELDS;
    const PARAGRAPH_FIELDS = ["lineGap", "lineGapMode", "indent", "textAlign", "verticalAlign", "hangingPunctuation", "wordWrap"] as const;
    const revertTextFields: string[] = [];
    const revertParagraphFields: string[] = [];
    for (const field of INLINE_FIELDS) {
      // '명시적으로 undefined를 전달한' 필드만 오버라이드 제거 대상이다.
      // Partial 객체의 미정의 필드도 undefined이므로 hasOwnProperty로 구분하지 않으면
      // patch에 없는 모든 인라인 필드가 전체 런에서 삭제되는 재앙이 발생한다.
      const isExplicitlyPassed = Object.prototype.hasOwnProperty.call(textPatch, field);
      if (!isExplicitlyPassed) continue;
      if (textPatch[field] === undefined || textPatch[field] === inheritStyle?.[field]) {
        revertTextFields.push(field);
      }
    }
    for (const field of PARAGRAPH_FIELDS) {
      // ParagraphStyle 필드도 동일한 상속 회귀 감지를 적용한다.
      // patch 값이 inheritStyle과 동일하거나 명시적으로 undefined이면
      // paragraph.paragraphStyle의 해당 필드 override를 제거해야 한다.
      const isExplicitlyPassed = Object.prototype.hasOwnProperty.call(paragraphPatch, field);
      if (!isExplicitlyPassed) continue;
      if (paragraphPatch[field] === undefined || paragraphPatch[field] === inheritStyle?.[field]) {
        revertParagraphFields.push(field);
      }
    }

    // DOM element의 textStyle/paragraphStyle setter를 사용한다 — 엔진 우선 단일 소스.
    // model.textStyle(엔진)을 직접 고치면 직후의 paragraph.layout()이
    // DOM element의 _textStyle(갱신 전 값)로 엔진을 되돌려 덮어쓴다.
    // element setter는 DOM 필드 갱신 + layout() + scheduleRender()를 수행한다.
    //
    // 상속 회귀 필드가 있으면 resolvePatchAgainstInherit이 해당 필드를 제거하므로
    // resolvedTextPatch/resolvedParagraphPatch가 빈 객체가 될 수 있다.
    // 그 경우에도 paragraph.textStyle/paragraphStyle에서 기존 override를
    // 제거해야 하므로, revert 필드가 있으면 항상 setter를 호출한다.
    const needsTextStyleUpdate = Object.keys(resolvedTextPatch).length > 0 || revertTextFields.length > 0;
    const needsParagraphStyleUpdate = Object.keys(resolvedParagraphPatch).length > 0 || revertParagraphFields.length > 0;
    if (needsTextStyleUpdate) {
      const nextTextStyle: Partial<TextStyle> = { ...paragraph.textStyle, ...resolvedTextPatch };
      for (const field of revertTextFields) {
        delete (nextTextStyle as Record<string, unknown>)[field];
      }
      paragraph.textStyle = nextTextStyle as TextStyle;
    }
    if (needsParagraphStyleUpdate) {
      const nextParagraphStyle: Partial<ParagraphStyle> = { ...paragraph.paragraphStyle, ...resolvedParagraphPatch };
      for (const field of revertParagraphFields) {
        delete (nextParagraphStyle as Record<string, unknown>)[field];
      }
      paragraph.paragraphStyle = nextParagraphStyle as ParagraphStyle;
    }

    // 상속 회귀로 제거할 인라인 필드가 있으면 전체 런 맵에서 제거한다
    let runMap: RunMap;
    if (revertTextFields.length > 0) {
      runMap = stripRunFields(inlineToPlain(model.textContent).runMap, revertTextFields);
    } else {
      runMap = inlineToPlain(model.textContent).runMap;
    }

    // 문단 기본을 '주입 후' 값으로 비교해야 캐스케이드로 기본과 같아진 필드가 정리된다
    const paragraphTextStyle = model.effectiveTextStyle;

    // 스탬프 대상 필드: 런에 필드 오버라이드가 남아 있으면 문단 폴백을 가리므로,
    // 캐스케이드 값과 함께 주입한 뒤 문단 기본과 동일해진 필드는 제거한다.
    // 데코 필드(underline/breakline/outline/색상)도 동일 — 런에 박힌 stale
    // underline:false 등이 문단 폴백을 가리면 "문단 전체 적용"이 부분 적용으로 깨진다.
    const STAMP_FIELDS = [...INLINE_FIELDS] as (keyof TextInlineStyle)[];
    const hasResolvedTextPatch = (resolvedTextPatch as Record<string, unknown>);
    if (STAMP_FIELDS.some((field) => hasResolvedTextPatch[field] !== undefined)) {
      for (const entry of runMap) {
        if (!entry.style) continue;
        entry.style = { ...entry.style, ...resolvedTextPatch };
        for (const field of INLINE_FIELDS) {
          if (entry.style[field] === paragraphTextStyle[field]) {
            delete entry.style[field];
          }
        }
      }
    }

    const normalized = normalizeRunMap(runMap, model.effectiveTextStyle);
    model.textContent = plainToInline(inlineToPlain(model.textContent).text, normalized);
    // textContent setter가 _dirty만 설정하므로, 이벤트를 받는 쪽이
    // extractData/printPostData를 읽기 전에 커밋(layoutText)이 반드시 선행해야 한다.
    paragraph.flushRender();
    return true;
  }

  /**
   * 등록된 모든 편집 컨트롤러를 반환한다.
   */
  get controllers(): Set<TextEditController> {
    return new Set(this._controllers);
  }

  /**
   * 단락 요소 또는 ID로 포커스를 설정한다.
   *
   * 지정된 단락이 편집 모드가 아니면 `editable = true`로 설정하여
   * `TextEditController`를 생성한 뒤 포커스를 부여한다.
   * 단락을 찾을 수 없거나 등록되지 않은 경우 `false`를 반환한다.
   *
   * @param target - 포커스를 설정할 단락 요소 또는 단락 요소의 ID
   * @param options - 커서 위치 및 선택 영역 설정 옵션 (선택 사항)
   * @param options.cursorOffset - 포커스 후 커서를 배치할 소스 텍스트 오프셋.
   *   생략하면 커서 위치를 변경하지 않는다.
   * @param options.selection - 포커스 후 설정할 선택 영역.
   *   `cursorOffset`과 함께 지정하면 `selection`의 적용이 우선이며,
   *   커서 위치는 `selection.focus.textOffset`으로 설정된다.
   * @returns 포커스 설정 성공 여부
   */
  focusParagraph(
    target: LayoutParagraphElement | string,
    options?: { cursorOffset?: number; selection?: SelectionRange },
  ): boolean {
    if (!this._textEditMode) return false;
    let paragraph: LayoutParagraphElement | null;

    if (typeof target === 'string') {
      const element = this._pageEl.querySelector('#' + CSS.escape(target));
      paragraph = element instanceof LayoutParagraphElement
        ? element
        : null;
    } else {
      paragraph = target;
    }

    if (!paragraph) return false;

    if (!paragraph.editableText) {
      paragraph.editableText = true;
    }

    let controller = this._findControllerByParagraph(paragraph);
    if (!controller) {
      // 컨트롤러 인덱스(Set)에 없어도 문단에 실제 연결된 컨트롤러가 있으면
      // 그것을 소유한다 — destroy/재생성은 편집 세션(IME 조합·pending 스타일·
      // 커서)을 파괴하고 네이티브 blur를 유발한다 (실측: 미포커스 문단 빠른
      // dblclick에서 focused 소실 — 인덱스 누락 판정이 이 경로를 탔다).
      controller = paragraph.editController;
    }
    if (!controller) {
      paragraph.editableText = false;
      paragraph.editableText = true;
      controller = this._findControllerByParagraph(paragraph);
    }
    if (!controller) return false;

    controller.focus();

    if (options?.selection) {
      controller.setSelection(options.selection);
    } else if (options?.cursorOffset !== undefined) {
      controller.setCursor({ textOffset: options.cursorOffset });
    }

    return true;
  }

  /**
   * 단락 요소에 해당하는 편집 컨트롤러를 찾는다.
   */
  private _findControllerByParagraph(paragraph: LayoutParagraphElement): TextEditController | null {
    for (const controller of this._controllers) {
      if ((controller as unknown as { _paragraph: LayoutParagraphElement })._paragraph === paragraph) {
        return controller;
      }
    }
    return null;
  }

  /**
   * 단락 요소 또는 ID로 포커스를 해제한다.
   *
   * 지정된 단락이 현재 포커스된 단락이면 커서와 선택 영역을 숨기고
   * `focusChange` 이벤트를 발생시킨다. 포커스된 단락이 아니면 아무 동작도 하지 않는다.
   *
   * `target`을 생략하면 현재 포커스된 단락의 포커스를 해제한다.
   *
   * @param target - 포커스를 해제할 단락 요소, 단락 요소의 ID, 또는 생략
   * @returns 포커스 해제 성공 여부. 포커스된 단락이 없으면 `false`.
   */
  blurParagraph(target?: LayoutParagraphElement | string): boolean {
    if (!this._focusedController) return false;

    if (target === undefined) {
      (this._focusedController as unknown as { _blurInternal(): void })._blurInternal();
      return true;
    }

    let paragraph: LayoutParagraphElement | null;

    if (typeof target === 'string') {
      const element = this._pageEl.querySelector('#' + CSS.escape(target));
      paragraph = element instanceof LayoutParagraphElement
        ? element
        : null;
    } else {
      paragraph = target;
    }

    if (!paragraph) return false;

    const currentParagraph = this._focusedController['_paragraph'] as LayoutParagraphElement;
    if (currentParagraph !== paragraph) return false;

    (this._focusedController as unknown as { _blurInternal(): void })._blurInternal();
    return true;
  }

  /**
   * 스레드 프레임의 story 절대 오프셋 커버리지.
   * `edit-manager-introspect.ts`의 `threadFrameCoverage` 모듈 함수에 위임한다.
   */
  private _threadFrameCoverage(
    frameId: string,
  ): { start: number; end: number } | null {
    return threadFrameCoverage(this._threadEngine, frameId);
  }

  /**
   * story 절대 오프셋이 현재 포커스된 스레드 프레임의 visible 영역 밖이면
   * 소유 프레임으로 포커스를 이관한다.
   * 스레드 프레임의 편집 커서는 story 절대 좌표계를 쓴다 (mapper 통일).
   * 화살표/타이핑으로 커서가 프레임의 visible 영역을 벗어나면 사용자에게
   * 커서가 보이지 않는다 — 이관 대상 프레임을 찾아 같은 story 오프셋으로
   * 포커스를 옮긴다. 커서가 story 끝을 넘으면 마지막 프레임 tail에 머문다.
   *
   * **경계점 소유 편입**: 커서가 두 프레임의 경계(= 이전 tail === 다음
   * contentFrom)에 있으면 양쪽 coverage 모두 소유권을 주장한다. 이때는
   * 이동 방향으로 소유를 정한다 — 왼쪽 이동(ArrowLeft/ArrowUp)이면 이전
   * 프레임 끝, 오른쪽/아래 이동이면 다음 프레임 시작. 방향 미지정(null,
   * 타이핑 흐름 넘김)이면 현재 프레임을 유지한다 (갑작스러운 포커스 점프 방지).
   *
   * @param storyOffset - story 절대 오프셋
   * @param approachDirection - 이동 방향 ('left' | 'right' | null).
   *   경계점에서의 소유 프레임 판정에만 사용된다.
   * @returns 포커스를 이관했으면 true (이관 없이 현재 프레임 유지면 false)
   */
  transferCursorToOwningThreadFrame(
    storyOffset: number,
    approachDirection: 'left' | 'right' | null = null,
  ): boolean {
    const current = this.focusedParagraph;
    const engine = this._threadEngine;
    if (!engine || !current) return false;

    const threads = engine.data.threads ?? [];
    const owner = threads.find(t =>
      (t.paragraphIds ?? []).some(id => id === current.id));
    if (!owner) return false;
    const frameIds = owner.paragraphIds ?? [];
    const currentIdx = frameIds.indexOf(current.id);
    if (currentIdx < 0) return false;

    // 현재 프레임이 소유하면 이관 없음 — 경계점에서는 방향이 소유를 결정한다.
    // 경계점은 start(= 이전 프레임 tail과 공유)와 end(= 다음 프레임 start와 공유)
    // 양쪽이 있다 — tail 오프셋은 이전 프레임의 visible 끝이자 다음 프레임의
    // 배치 시작이므로 양쪽 coverage가 동시에 주장한다. 왼쪽 이동은 start 경계점에서
    // 이전 프레임으로 편입, 오른쪽/아래 이동은 end 경계점에서 다음 프레임으로
    // 편입한다 (실측 결함: end 경계점 분기 부재로 ArrowDown@tail이 "소유" 판정으로
    // early return해 다음 프레임으로 이관되지 않았다).
    const own = this._threadFrameCoverage(current.id);
    const atBoundaryStart = own !== null && storyOffset === own.start;
    const atBoundaryEnd = own !== null && storyOffset === own.end;
    if (own && storyOffset >= own.start && storyOffset <= own.end) {
      const hasLeftClaim = atBoundaryStart && approachDirection === 'left' && currentIdx > 0;
      const hasRightClaim = atBoundaryEnd && approachDirection === 'right' && currentIdx < frameIds.length - 1;
      if (!hasLeftClaim && !hasRightClaim) {
        return false;
      }
    }

    // 이관 대상: 오프셋을 커버하는 프레임 (없으면 경계 클램프)
    let targetId: string | null = null;
    let targetOffset = storyOffset;
    if (atBoundaryStart && approachDirection === 'left' && currentIdx > 0) {
      // 경계점 왼쪽 편입: 이전 프레임의 끝(= 현재 start)으로
      targetId = frameIds[currentIdx - 1];
      targetOffset = storyOffset;
    } else if (atBoundaryEnd && approachDirection === 'right' && currentIdx < frameIds.length - 1) {
      // 경계점 오른쪽 편입: 다음 프레임의 시작(= 현재 end)으로.
      // 커서는 다음 프레임의 첫 글자 앞에 놓인다 — ArrowDown@tail의 자연스러운
      // 착지점이며, ArrowRight@tail과 동일한 오프셋 시맨틱(경계 공유 지점)이다.
      targetId = frameIds[currentIdx + 1];
      targetOffset = storyOffset;
    } else {
      for (const id of frameIds) {
        const cov = this._threadFrameCoverage(id);
        if (!cov) continue;
        if (storyOffset >= cov.start && storyOffset <= cov.end) {
          if (id === current.id) return false;
          targetId = id;
          targetOffset = storyOffset;
          break;
        }
      }
    }
    if (targetId === null) {
      // 커버 프레임 없음 — story 앞/뒤 클램프
      const first = this._threadFrameCoverage(frameIds[0]);
      const last = this._threadFrameCoverage(frameIds[frameIds.length - 1]);
      if (storyOffset <= (first?.start ?? 0)) {
        targetId = frameIds[0];
        targetOffset = first?.start ?? 0;
      } else if (last) {
        targetId = frameIds[frameIds.length - 1];
        targetOffset = last.end;
      }
    }
    if (targetId === null || targetId === current.id) return false;

    const targetEl = this._pageEl.querySelector('#' + CSS.escape(targetId));
    if (!(targetEl instanceof LayoutParagraphElement)) return false;
    if (!targetEl.editableText) {
      targetEl.editableText = true;
    }
    this.focusParagraph(targetEl, { cursorOffset: targetOffset });
    return true;
  }

  /**
   * Shift+Arrow 선택 확장의 프레임 경계 이관 — anchor를 story 절대로
   * 보존한 채 focus 오프셋의 소유 프레임으로 포커스를 옮긴다.
   *
   * `transferCursorToOwningThreadFrame`과 소유 판정(경계점 방향 소유)을
   * 공유하지만, 커서 이관과 달리 **selection을 유지·확장**한다 — 이관 전
   * 컨트롤러의 selection anchor(없으면 현재 offset)를 취득해 대상 프레임
   * 컨트롤러에 `SelectionRange.fromOffsets(anchor, storyOffset)`로
   * 재구성한다. story 절대 좌표계 덕분에 anchor는 프레임이 바뀌어도
   * 그대로 유효하다.
   *
   * **overset 클램프**: storyOffset이 체인 어느 프레임 커버리지에도 닿지
   * 않으면(overset 진입 시도) `clampOffsetToThreadChain`으로 체인
   * 가장자리로 끌여당겨진다 — 표시되지 않는 구간으로의 확장은 금지다.
   *
   * **수직 이동의 x-carry 미지원**: 프레임 경계에서 수직 확장은 이전/다음
   * 프레임의 경계 오프셋(이전 tail 또는 다음 contentFrom)으로 착지한다 —
   * 엔진 라인 데이터가 프레임별로 분리되어 x 좌표 이월의 정확성을
   * 보장할 수 없다 (v2 계약).
   *
   * @param storyOffset - 확장할 story 절대 평문 오프셋
   * @param approachDirection - 이동 방향. 경계점에서의 소유 프레임 판정과
   *   이관 착지점(좌측=이전 프레임 끝, 우측/하측=다음 프레임 시작)에 사용된다.
   * @returns 이관+확장이 일어났으면 true. 소유 프레임 유지/이관 불가면 false.
   * @throws 없음
   * @example
   * ```ts
   * // frame1 끝(coverage end)에서 Shift+ArrowRight — 다음 프레임 시작으로 확장
   * manager.transferSelectionToOwningThreadFrame(cov1.end + 1, 'right');
   * ```
   */
  transferSelectionToOwningThreadFrame(
    storyOffset: number,
    approachDirection: 'left' | 'right' | 'up' | 'down',
  ): boolean {
    const current = this.focusedParagraph;
    const engine = this._threadEngine;
    if (!engine || !current) return false;

    const threads = engine.data.threads ?? [];
    const owner = threads.find(t =>
      (t.paragraphIds ?? []).some(id => id === current.id));
    if (!owner) return false;
    const frameIds = owner.paragraphIds ?? [];
    const currentIdx = frameIds.indexOf(current.id);
    if (currentIdx < 0) return false;

    const direction: 'left' | 'right' = approachDirection === 'left' || approachDirection === 'up'
      ? 'left'
      : 'right';

    // 확장 focus가 현재 프레임 커버리지 내부면 이관 없음 — 일반 Shift 확장은
    // 컨트롤러 내부 경로(`_extendSelection`)가 소유한다. 이 함수는 coverage
    // 밖 목표만 이관한다. 경계 공유 오프셋은 방향 소유 판정과 동일하게
    // 밖 목표로 취급한다 (left → 이전 프레임, right → 다음 프레임).
    const own = this._threadFrameCoverage(current.id);
    if (own && storyOffset > own.start && storyOffset < own.end) return false;
    if (own && storyOffset === own.start && direction === 'right' && currentIdx > 0) return false;
    if (own && storyOffset === own.end && direction === 'left' && currentIdx < frameIds.length - 1) return false;

    // anchor 취득 — 이관 대상 판정에 실패해도 컨트롤러를 건드리지 않는다.
    const focusedController = this._focusedController;
    if (!focusedController) return false;
    const selection = focusedController.selection;

    // 이관 대상 프레임 판정 — 커서 이관과 동일 규칙(경계점 방향 소유)이되,
    // 확장은 "목표 오프셋의 소유 프레임"으로 포커스만 옮기고 selection은
    // anchor + storyOffset으로 재구성된다.
    let targetId: string | null = null;
    if (direction === 'left' && currentIdx > 0 && own !== null && storyOffset < own.start) {
      targetId = frameIds[currentIdx - 1];
    } else if (direction === 'right' && currentIdx < frameIds.length - 1 && own !== null && storyOffset > own.end) {
      targetId = frameIds[currentIdx + 1];
    } else {
      for (const id of frameIds) {
        if (id === current.id) continue;
        const cov = this._threadFrameCoverage(id);
        if (cov && storyOffset >= cov.start && storyOffset <= cov.end) {
          targetId = id;
          break;
        }
      }
    }
    if (targetId === null || targetId === current.id) return false;

    // overset 클램프 — 목표가 체인 합집합 밖이면 가장자리로 끌어당긴다.
    const chainCovs = frameIds.map(id => this._threadFrameCoverage(id));
    const clampedOffset = clampOffsetToThreadChain(chainCovs, storyOffset);

    // anchor 3단 복원 — 키 반복(hold) 환경에서 이전 프레임의 keydown이
    // 클리어된 상태로 처리되면 컨트롤러 selection이 null일 수 있다. 이때
    // (1) 현재 selection (2) 마지막 mask 동기 스냅샷(_threadSelection —
    // 이관 직전 anchor의 유일한 생존본) (3) 커서 offset 순으로 복원해
    // 교차 선택이 절반 소실되는 것을 방지한다.
    const finalAnchor = selection?.anchor.textOffset
      ?? this._threadSelection?.anchor
      ?? (focusedController as unknown as { cursorOffset: number }).cursorOffset;

    const targetEl = this._pageEl.querySelector('#' + CSS.escape(targetId));
    if (!(targetEl instanceof LayoutParagraphElement)) return false;
    if (!targetEl.editableText) {
      targetEl.editableText = true;
    }
    if (!this.focusParagraph(targetEl, {
      cursorOffset: clampedOffset,
    })) {
      return false;
    }
    // setSelection을 cursorOffset(=setCursor) 이후에 수행한다 — focusParagraph의
    // selection 옵션은 setSelection(anchor, focus)만 하고 `CursorModel.offset`을
    // 갱신하지 않는다. offset이 이전 프레임의 옛값으로 남으면 다음 Shift 키가
    // coverage 밖 목표(옛값 ± 1)를 계산해 되돌아가는 이관 루프가 생긴다.
    // [이중 갱신 의존성 — 감사 REF-3] setSelection도 offset을 focus로 갱신하므로
    // 이 호출은 방어적 중복이며, 어느 쪽 계약으로 회귀해도 offset이 최신으로
    // 수렴한다. **정리 시 의존성**: cursorOffset 경로 또는 setSelection의
    // offset 갱신 중 하나를 제거하려면 나머지 하나가 offset을 갱신함을 먼저
    // 확인해야 한다 — 양쪽 모두 갱신하지 않게 줄이면 이관 루프가 재발한다
    // (EDITING_TEXT.md §14.1.1 구현 계약. verify-thread-selection 항목 14-19).
    const targetController = this._focusedController;
    targetController?.setSelection(SelectionRange.fromOffsets(finalAnchor, clampedOffset));
    this._scheduleThreadMaskSync();
    return true;
  }

  // ─── Thread Selection ─────────────────────────────────────────

  /**
   * 스레드 교차 텍스트 선택을 설정한다.
   *
   * 스레드 미발견이면 `false`. focus 오프셋의 소유 프레임을 판정해(경계는
   * 다음 프레임 우선, coverage 밖은 최근접 프레임 가장자리 클램프) 선택을
   * 적용한다 — 포커스 컨트롤러가 체인 소속이면 그대로 `setSelection`하고,
   * 아니면 `focusParagraph(프레임요소, { selection })`로 포커스를 옮긴다.
   * 적용 후 타 프레임 mask를 rAF 재동기한다.
   *
   * @param threadId - 대상 스레드 id
   * @param anchor - 선택 시작 (story 절대 평문 오프셋, 방향 보존)
   * @param focus - 선택 끝 (story 절대 평문 오프셋, 방향 보존)
   * @returns 설정 성공 여부. 스레드 미발견이면 false.
   * @throws 없음
   * @example
   * ```ts
   * manager.setThreadSelection('thread-1', 50, 150); // frame1 시작 ~ frame2 중간
   * ```
   */
  setThreadSelection(threadId: string, anchor: number, focus: number): boolean {
    const engine = this._threadEngine;
    if (!engine) return false;
    const thread = (engine.data.threads ?? []).find(t => t.id === threadId);
    if (!thread) return false;
    const frameIds = thread.paragraphIds ?? [];

    // 회전 박스 v1 가드 (BOX_ROTATION.md §6.2): 체인 프레임 중 하나라도 회전된
    // 소유 박스를 두면 교차 프레임 mask/selection의 좌표 공간(getSelectionRects
    // 스켈레톤 rect ↔ 회전 화면)이 어긋난다 — 교차 프레임 구성을 거부하고
    // focus 소유 프레임 범위로 강등한다 (DEF-1/2/3 좌표 공간 회귀 방지).
    const rotatedFrames = frameIds.filter((id) => {
      const el = this._pageEl.querySelector('#' + CSS.escape(id));
      if (!(el instanceof LayoutParagraphElement)) return false;
      return (el.closest('x-layout-box') as LayoutBoxElement | null)?.rotation !== undefined;
    });
    if (rotatedFrames.length > 0) {
      // focus 소유 프레임을 판정한 뒤 구간을 해당 프레임 coverage로 클립한다.
      let degradedOwner: string | null = null;
      for (const id of frameIds) {
        const cov = this._threadFrameCoverage(id);
        if (cov && focus >= cov.start && focus < cov.end) { degradedOwner = id; break; }
      }
      if (!degradedOwner && frameIds.length > 0) {
        degradedOwner = focus <= (this._threadFrameCoverage(frameIds[0])?.start ?? 0)
          ? frameIds[0]
          : frameIds[frameIds.length - 1];
      }
      const cov = degradedOwner ? this._threadFrameCoverage(degradedOwner) : null;
      if (!cov) return false;
      const clampedAnchor = Math.max(cov.start, Math.min(anchor, cov.end));
      const clampedFocus = Math.max(cov.start, Math.min(focus, cov.end));
      if (clampedAnchor === clampedFocus) return false;
      anchor = clampedAnchor;
      focus = clampedFocus;
    }

    // focus 오프셋 소유 프레임 판정: 경계 오프셋은 다음 프레임 우선(이전
    // 프레임 cov.end == 다음 cov.start). coverage 밖은 최근접 프레임으로
    // 소유 프레임만 결정한다 — selection은 요청 anchor/focus 그대로 적용되고
    // mask 클립(`clipRangeToFrame`)이 구간을 절단한다.
    let ownerFrameId: string | null = null;
    for (const id of frameIds) {
      const cov = this._threadFrameCoverage(id);
      if (cov && focus >= cov.start && focus < cov.end) {
        ownerFrameId = id;
        break;
      }
    }
    if (ownerFrameId === null) {
      if (focus <= (this._threadFrameCoverage(frameIds[0])?.start ?? 0)) {
        ownerFrameId = frameIds[0];
      } else {
        ownerFrameId = frameIds[frameIds.length - 1];
      }
    }

    const ownerEl = this._pageEl.querySelector('#' + CSS.escape(ownerFrameId));
    if (!(ownerEl instanceof LayoutParagraphElement)) return false;

    const focusedController = this._focusedController;
    const focusedParagraphId = focusedController
      ? (focusedController as unknown as { _paragraph: LayoutParagraphElement })._paragraph.id
      : undefined;
    const focusedInChain = focusedParagraphId !== undefined && focusedParagraphId !== null
      && frameIds.some(id => id === focusedParagraphId);

    if (focusedInChain && focusedController) {
      // anchor 방향 보존 — normalized가 아니다 (역방향 드래그 보존 계약).
      focusedController.setSelection(SelectionRange.fromOffsets(anchor, focus));
    } else {
      if (!this.focusParagraph(ownerEl, { selection: SelectionRange.fromOffsets(anchor, focus) })) {
        return false;
      }
    }

    this._scheduleThreadMaskSync();
    return true;
  }

  /**
   * 스레드 교차 선택을 해제한다 — 전 프레임 mask 제거 + 컨트롤러 selection 해제.
   *
   * @returns 없음
   * @throws 없음
   */
  clearThreadSelection(): void {
    this._clearThreadMasks();
    this._threadSelection = null;
    const controller = this._focusedController;
    if (controller) {
      const paragraph = (controller as unknown as { _paragraph: LayoutParagraphElement })._paragraph;
      const engine = this._threadEngine;
      if (paragraph.id && findThreadByParagraphId(engine, paragraph.id)) {
        (controller as unknown as { _clearSelection(): void })._clearSelection();
      }
    }
  }

  /**
   * 현재 스레드 교차 선택을 반환한다 (파생 뷰).
   *
   * 단일 소스는 포커스 컨트롤러의 `SelectionRange`다 — 컨트롤러 selection이
   * 스레드 프레임 소속이면 `{ threadId, anchor, focus }`를 조립하고 아니면
   * null. 이중 상태 없음: `_threadSelection` 필드는 mask 동기 중간 스냅샷일
   * 뿐 진실이 아니다. **컨트롤러 부재 폴백 계약 (감사 REF-8)**: `!controller`
   * 시 반환하는 필드값은 unpark 전 잔존 스냅샷일 수 있다 — 소멸은 park 강등
   * 계약(`_unregister`의 null화)이 보장하며, park 경로 밖 파생 경로에서
   * 스냅샷이 남아 있으면 park 전 상태가 노출될 수 있다 (현행 계약 — 동작
   * 변경 없음).
   *
   * @returns 스레드 교차 선택 상태. 비스레드/선택 없음이면 null.
   * @throws 없음
   */
  get threadSelection(): ThreadSelectionState | null {
    const controller = this._focusedController;
    if (!controller) return this._threadSelection;
    const selection = controller.selection;
    if (!selection) return null;
    const paragraph = (controller as unknown as { _paragraph: LayoutParagraphElement })._paragraph;
    const threadId = findThreadByParagraphId(this._threadEngine, paragraph.id ?? '');
    if (!threadId) return null;
    return { threadId, anchor: selection.anchor.textOffset, focus: selection.focus.textOffset };
  }

  /**
   * 스레드 체인 프레임 히트테스트 위임 — 클라이언트 좌표를 story 절대
   * 평문 오프셋으로 매핑한다 (`thread-selection.ts` 순수 유틸 소비).
   *
   * @param threadId - 대상 스레드 id
   * @param clientX - 뷰포트 x 좌표
   * @param clientY - 뷰포트 y 좌표
   * @returns 히트 결과. 스레드 미발견/어떤 프레임도 히트하지 않으면 null.
   * @throws 없음
   */
  mapPointToThreadOffset(threadId: string, clientX: number, clientY: number): ThreadFrameHit | null {
    return mapPointToThreadFrames(this._threadEngine, threadId, this._pageEl, clientX, clientY, this._scale);
  }

  /**
   * 문단 id의 소속 스레드 id를 조회한다 (컨트롤러 드래그 폴백용 공개 위임).
   *
   * @param paragraphId - 프레임 문단 id
   * @returns 소속 스레드 id. 비스레드/미발견이면 null.
   * @throws 없음
   */
  findThreadIdByParagraph(paragraphId: string): string | null {
    return findThreadByParagraphId(this._threadEngine, paragraphId);
  }

  /**
   * mask 재동기를 rAF 1회로 병합 예약한다.
   *
   * 실행 시점(rAF 콜백)에 컨트롤러 selection을 다시 읽으므로, 편집 → 체인
   * 재배치 flush가 완료된 이후의 신선한 엔진 상태로 재클립된다. 편집 경로의
   * 체인 재배치는 마이크로태스크(`requestThreadRelayout` — E-2 계약)에서
   * 실행되므로, rAF 콜백 진입 직후 예약된 microtask가 남아 있으면 이를
   * 먼저 소진한다 (rAF 콜백은 microtask drain 이후에 실행되므로 재배치가
   * 완료된 상태가 보장된다 — E-2 microtask 계약 이후 시점 보장).
   *
   * @returns 없음
   * @throws 없음
   */
  _scheduleThreadMaskSync(): void {
    if (this._threadMaskRafId !== null) return;
    this._threadMaskRafId = requestAnimationFrame(() => {
      this._threadMaskRafId = null;
      this._flushProgressiveDisplay();
      this._syncThreadSelectionMasks();
    });
  }

  /**
   * 타 프레임 mask를 현재 포커스 컨트롤러 selection에서 재동기한다.
   *
   * (a) selection 없음/비스레드 → 전 mask 제거.
   * (b) 스레드 → 체인 각 프레임에 대해 `clipRangeToFrame(threadFrameCoverage)`
   *     교차가 비면 해당 프레임 mask 제거, 있으면 mask 요소 확보(문단 shadow에
   *     `<x-layout-selection data-thread-selection>` append — 포커스 프레임은
   *     컨트롤러가 소유하므로 manager mask 생략) + `computeThreadSelectionMaskRects`
   *     로 `setRanges`. 연결 해제된 문단은 레지스트리에서 폐기.
   *
   * @returns 없음
   * @throws 없음
   */
  private _syncThreadSelectionMasks(): void {
    const controller = this._focusedController;
    const selection = controller?.selection ?? null;
    if (!selection) {
      this._clearThreadMasks();
      this._threadSelection = null;
      return;
    }
    const paragraph = (controller as unknown as { _paragraph: LayoutParagraphElement })._paragraph;
    const threadId = findThreadByParagraphId(this._threadEngine, paragraph.id ?? '');
    if (!threadId) {
      this._clearThreadMasks();
      this._threadSelection = null;
      return;
    }
    this._threadSelection = {
      threadId,
      anchor: selection.anchor.textOffset,
      focus: selection.focus.textOffset,
    };
    const engine = this._threadEngine;
    const thread = (engine?.data.threads ?? []).find(t => t.id === threadId);
    const frameIds = thread?.paragraphIds ?? [];
    const { start, end } = selection.normalized();
    const startAbs = start.textOffset;
    const endAbs = end.textOffset;

    for (const id of frameIds) {
      if (id === paragraph.id) {
        // 포커스 프레임은 컨트롤러 mask 단일 소유 — 이전 상태에서 생성된
        // manager mask(포커스 이관 전 '타 프레임'이었을 때 만들어진 것)를
        // 제거해 이중 하이라이트를 방지한다.
        this._disposeThreadMask(id);
        continue;
      }
      const coverage = this._threadFrameCoverage(id);
      const clipped = clipRangeToFrame(coverage, startAbs, endAbs);
      if (!clipped) {
        this._disposeThreadMask(id);
        continue;
      }
      const el = this._pageEl.querySelector('#' + CSS.escape(id));
      if (!(el instanceof LayoutParagraphElement) || !el.isConnected) {
        this._disposeThreadMask(id);
        continue;
      }
      const rects = computeThreadSelectionMaskRects(el, clipped.start, clipped.end);
      if (rects.length === 0) {
        this._disposeThreadMask(id);
        continue;
      }
      const mask = this._acquireThreadMask(el, id);
      mask.el.setRanges(rects);
    }
  }

  /**
   * 프레임 문단의 manager mask 요소를 확보한다 (풀 패턴).
   *
   * 문단 shadow에 `<x-layout-selection data-thread-selection>`을 append하고
   * 레지스트리에 등록한다. 기존 요소가 있으면 재사용한다.
   *
   * @param paragraph - mask를 부착할 문단 요소
   * @param paragraphId - 레지스트리 키
   * @returns 확보된 mask 요소
   * @throws 없음
   */
  private _acquireThreadMask(paragraph: LayoutParagraphElement, paragraphId: string): { el: LayoutSelectionElement; paragraphId: string } {
    const existing = this._threadMasks.get(paragraphId);
    if (existing && existing.el.isConnected) return existing;
    if (existing) existing.el.remove();
    const el = document.createElement('x-layout-selection') as LayoutSelectionElement;
    el.setAttribute('data-thread-selection', '');
    paragraph.shadowRoot?.appendChild(el);
    const entry = { el, paragraphId };
    this._threadMasks.set(paragraphId, entry);
    return entry;
  }

  /**
   * 프레임 문단의 manager mask 요소를 제거하고 레지스트리에서 폐기한다.
   *
   * @param paragraphId - 레지스트리 키
   * @returns 없음
   * @throws 없음
   */
  private _disposeThreadMask(paragraphId: string): void {
    const entry = this._threadMasks.get(paragraphId);
    if (!entry) return;
    entry.el.remove();
    this._threadMasks.delete(paragraphId);
  }

  /**
   * 전 manager mask 요소를 제거한다 (clear·비스레드 전환 공용).
   *
   * @returns 없음
   * @throws 없음
   */
  private _clearThreadMasks(): void {
    if (this._threadMaskRafId !== null) {
      cancelAnimationFrame(this._threadMaskRafId);
      this._threadMaskRafId = null;
    }
    for (const id of [...this._threadMasks.keys()]) {
      this._disposeThreadMask(id);
    }
  }

  /**
   * 모든 단락의 편집 모드를 비활성화한다.
   */
  deactivateAll(): void {
    this.textEditMode = false;
  }

  // ─── Text Edit Mode ───────────────────────────────────────────

  private _textEditMode: boolean = false;
  private _editableTextRoles: Set<BoxRole> | null = null;
  private _editableTextBoxIds: Set<string> | null = null;
  private _editableParagraphIds: Set<string> | null = null;

  /**
   * 텍스트 편집 모드 활성 여부.
   *
   * `true`이면 `isParagraphEditable()` 통과 시 paragraph 편집(커서, 선택, IME 입력)이 가능하다.
   * `false`이면 모든 paragraph가 편집 불가이며 포커스가 해제된다.
   *
   * 활성화 시 `editableTextRoles`/`editableTextBoxIds`/`editableParagraphIds`를
   * 명시적으로 지정하지 않으면 lock과 `editableRootId` 제한을 제외한 모든
   * paragraph가 편집 가능하다 (모두 허용 규칙).
   *
   * @example
   * ```ts
   * const manager = layoutDocEl.editManager;
   * manager.setEditableTextRoles(['body', 'title']);
   * manager.textEditMode = true;
   * // → 부모 box role이 'body' 또는 'title'인 paragraph만 편집 가능
   * ```
   */
  get textEditMode(): boolean { return this._textEditMode; }
  set textEditMode(value: boolean) {
    if (this._textEditMode === value) return;
    const prevMode = this._getModeState();
    if (value) {
      this._modeChangeSuppressed = true;
      this.layoutEditMode = false;
      this._deactivateImageEditMode();
      this.insertMode = null;
      this._modeChangeSuppressed = false;
      this._reduceSelectionToSingleForTextMode();
    }
    this._textEditMode = value;
    if (!value) {
      this._blurFocusedParagraph();
      this._applyEditableTextToAllParagraphs();
    } else {
      this._applyEditableTextToAllParagraphs();
    }
    this._dispatchModeChange(prevMode);
  }



  /**
   * 편집 허용 box role 집합 (텍스트 편집용). `null`이면 role 기반 제한 없음.
   *
   * paragraph의 부모 box role이 이 집합에 포함되어야 편집 가능하다.
   *
   * @param roles - 허용할 BoxRole 배열. `null`이면 role 제한 해제.
   *
   * @example
   * ```ts
   * manager.setEditableTextRoles(['body', 'title', 'none']);
   * manager.setEditableTextRoles(null);  // role 제한 없음
   * ```
   */
  setEditableTextRoles(roles: BoxRole[] | null): void {
    this._editableTextRoles = roles === null ? null : new Set(roles);
    if (this._textEditMode) this._applyEditableTextToAllParagraphs();
  }

  get editableTextRoles(): ReadonlySet<BoxRole> | null {
    return this._editableTextRoles;
  }

  /**
   * 편집 허용 box id 집합 (텍스트 편집용). `null`이면 box id 기반 제한 없음.
   *
   * paragraph의 부모 box id가 이 집합에 포함되어야 편집 가능하다.
   *
   * @param ids - 허용할 box id 배열. `null`이면 box id 제한 해제.
   */
  setEditableTextBoxIds(ids: string[] | null): void {
    this._editableTextBoxIds = ids === null ? null : new Set(ids);
    if (this._textEditMode) this._applyEditableTextToAllParagraphs();
  }

  get editableTextBoxIds(): ReadonlySet<string> | null {
    return this._editableTextBoxIds;
  }

  /**
   * 편집 허용 paragraph id 집합. `null`이면 paragraph id 기반 제한 없음.
   *
   * paragraph 자체의 id가 이 집합에 포함되어야 편집 가능하다.
   *
   * @param ids - 허용할 paragraph id 배열. `null`이면 paragraph id 제한 해제.
   */
  setEditableParagraphIds(ids: string[] | null): void {
    this._editableParagraphIds = ids === null ? null : new Set(ids);
    if (this._textEditMode) this._applyEditableTextToAllParagraphs();
  }

  get editableParagraphIds(): ReadonlySet<string> | null {
    return this._editableParagraphIds;
  }

  /**
   * 개별 paragraph id를 텍스트 편집 허용 목록에 추가한다.
   *
   * @param id - 추가할 paragraph id
   */
  addEditableParagraph(id: string): void {
    if (this._editableParagraphIds === null) {
      this._editableParagraphIds = new Set();
    }
    this._editableParagraphIds.add(id);
    if (this._textEditMode) this._applyEditableTextToAllParagraphs();
  }

  /**
   * 개별 paragraph id를 텍스트 편집 허용 목록에서 제거한다.
   *
   * @param id - 제거할 paragraph id
   */
  removeEditableParagraph(id: string): void {
    if (this._editableParagraphIds === null) return;
    this._editableParagraphIds.delete(id);
    if (this._textEditMode) this._applyEditableTextToAllParagraphs();
  }

  /**
   * 특정 paragraph가 텍스트 편집 가능한지 판별한다.
   *
   * 판별 규칙:
   * 1. `_textEditMode`가 `true`여야 함
   * 2. 조상 box 중 lock이 없어야 함
   * 3. `_editableRootId`가 지정된 경우, paragraph가 Root 내부에 있어야 함
   * 4. `_editableTextRoles`가 `null`이 아니면 부모 box의 role이 Set에 포함되어야 함
   * 5. `_editableTextBoxIds`가 `null`이 아니면 부모 box의 id가 Set에 포함되어야 함
   * 6. `_editableParagraphIds`가 `null`이 아니면 paragraph 자체 id가 Set에 포함되어야 함
   * 7. 모든 필터가 `null`이면 Root 내부의 모든 paragraph 편집 가능
   *
   * @param paragraph - 판별할 paragraph 요소
   * @returns 편집 가능 여부
   */
  isParagraphEditable(paragraph: LayoutParagraphElement): boolean {
    if (!this._textEditMode) return false;
    if (this._isAncestorBoxLocked(paragraph)) return false;
    if (!this._isWithinEditableRoot(paragraph)) return false;

    const parentBox = paragraph.parentElement;
    if (this._editableTextRoles !== null) {
      if (!parentBox || !this._editableTextRoles.has(parentBox.role)) return false;
    }
    if (this._editableTextBoxIds !== null) {
      if (!parentBox || !this._editableTextBoxIds.has(parentBox.id)) return false;
    }
    if (this._editableParagraphIds !== null) {
      if (!this._editableParagraphIds.has(paragraph.id)) return false;
    }
    return true;
  }

  /**
   * box 자체 또는 조상 box 중 lock이 설정된 것이 있는지 확인한다.
   *
   * @param box - 확인할 box 요소
   * @returns lock된 box가 하나라도 있으면 `true`
   */
  private _isBoxOrAncestorLocked(box: LayoutElement): boolean {
    let current: Element | null = box;
    while (current) {
      if (current instanceof LayoutBoxElement && current.lock) return true;
      current = current.parentElement;
    }
    return false;
  }

  /**
   * 요소의 조상 box 중 lock이 설정된 것이 있는지 확인한다.
   * paragraph 등 box가 아닌 요소의 편집 가능 여부 판별에 사용된다.
   *
   * @param element - 확인할 요소 (paragraph 등)
   * @returns 조상 box 중 lock된 것이 있으면 `true`
   */
  private _isAncestorBoxLocked(element: Element): boolean {
    let current: Element | null = element.parentElement;
    while (current) {
      if (current instanceof LayoutBoxElement && current.lock) return true;
      current = current.parentElement;
    }
    return false;
  }

  /**
   * 현재 포커스된 단락의 포커스를 해제한다.
   */
  private _blurFocusedParagraph(): void {
    if (this._focusedController) {
      (this._focusedController as unknown as { _blurInternal(): void })._blurInternal();
    }
  }

  /**
   * 현재 포커스된 단락의 부모 box를 반환한다.
   * 포커스된 단락이 없으면 `_lastFocusedBox`를 폴백으로 사용한다.
   * 둘 다 없으면 `null`을 반환한다.
   *
   * @returns 포커스된 단락의 부모 box, 폴백 box, 또는 `null`
   */
  private _getFocusedParentBox(): LayoutBoxElement | null {
    const focusedParagraph = this._focusedController?.['_paragraph'] as LayoutParagraphElement | undefined;
    const focusedParentBox = focusedParagraph?.parentElement;
    return (focusedParentBox instanceof LayoutBoxElement ? focusedParentBox : null)
      ?? this._lastFocusedBox;
  }

  /**
   * 텍스트 편집 포커스가 들어온 paragraph의 부모 box를 레이아웃 선택한다.
   * 기존 선택은 모두 해제하고 부모 box만 단일 선택으로 설정한다.
   * 텍스트 편집 모드는 단일 paragraph 포커스만 허용하므로 멀티선택을 허용하지 않는다.
   *
   * @param paragraph - 포커스를 얻은 단락. null이면 아무 일도 하지 않는다.
   */
  private _selectBoxForParagraph(paragraph: LayoutParagraphElement | null): void {
    if (!paragraph) return;
    const parentBox = paragraph.parentElement;
    if (!(parentBox instanceof LayoutBoxElement)) return;

    const previousLayouts = [...this._selectedLayouts];
    const isAlreadySelected = this._selectedLayouts.length === 1 && this._selectedLayouts[0] === parentBox;

    if (!isAlreadySelected) {
      for (const prev of this._selectedLayouts) {
        prev.removeAttribute('selected');
        prev.removeAttribute('text-focused');
      }
      this._selectedLayouts = [parentBox];
      parentBox.setAttribute('selected', '');
    }
    parentBox.setAttribute('text-focused', '');
    this._dispatchLayoutSelection(previousLayouts);
  }

  /**
   * 텍스트 편집 포커스가 해제되어도 레이아웃 선택은 유지된다.
   * 단, `text-focused` 속성은 제거하여 라벨이 다시 표시되도록 한다.
   *
   * @param paragraph - 포커스를 잃은 단락. null이면 아무 일도 하지 않는다.
   */
  private _clearBoxSelectionForParagraph(paragraph: LayoutParagraphElement | null): void {
    if (!paragraph) return;
    const parentBox = paragraph.parentElement;
    if (parentBox instanceof LayoutBoxElement) {
      parentBox.removeAttribute('text-focused');
    }
  }

  /**
   * 텍스트 편집 모드 진입 시 멀티 선택을 단일 선택으로 줄인다.
   *
   * 선택된 항목 중 `contentType === 'paragraph'`인 box가 있으면
   * 그중 DOM 순서상 가장 위에 있는 항목만 남기고 모두 선택 해제한다.
   * 그렇지 않으면 가장 위에 있는 항목만 남기고 모두 선택 해제한다.
   */
  private _reduceSelectionToSingleForTextMode(): void {
    if (this._selectedLayouts.length === 0) return;

    const paragraphBoxes = this._selectedLayouts.filter(
      (el): el is LayoutBoxElement => el instanceof LayoutBoxElement && el.contentType === 'paragraph'
    );

    const target = paragraphBoxes.length > 0 ? paragraphBoxes[0] : this._selectedLayouts[0];
    if (!target) return;

    if (this._selectedLayouts.length > 1) {
      const previousLayouts = [...this._selectedLayouts];
      for (const el of this._selectedLayouts) {
        if (el !== target) {
          el.removeAttribute('selected');
          el.removeAttribute('text-focused');
        }
      }
      this._selectedLayouts = [target];
      this._dispatchLayoutSelection(previousLayouts);
    }

    if (target instanceof LayoutBoxElement) {
      const paragraph = target.querySelector('x-layout-paragraph');
      if (paragraph instanceof LayoutParagraphElement) {
        this.focusParagraph(paragraph);
      }
    }
  }

  /**
   * 현재 편집 가능 상태에 따라 문서 내 모든 paragraph의 `editableText` 속성을 갱신한다.
   * `isParagraphEditable()` 결과를 paragraph별로 적용한다.
   */
  private _applyEditableTextToAllParagraphs(): void {
    const paragraphs = this._pageEl.querySelectorAll<LayoutParagraphElement>('x-layout-paragraph');
    paragraphs.forEach((paragraph) => {
      const editable = this.isParagraphEditable(paragraph);
      if (paragraph.editableText !== editable) {
        paragraph.editableText = editable;
      }
    });
  }

  /**
   * 레이아웃 편집 모드 활성 여부.
   *
   * `true`이면 레이아웃 편집이 활성화되어 `isBoxEditable()` 통과 시 box 편집(드래그/리사이즈)이 가능하다.
   * `false`이면 모든 box가 편집 불가이며 선택도 해제된다.
   *
   * 활성화 시 `editableRoles`/`editableBoxIds`를 명시적으로 지정하지 않으면
   * lock과 `editableRootId` 제한을 제외한 모든 box가 편집 가능하다 (모두 허용 규칙).
   *
   * @example
   * ```ts
   * const manager = layoutDocEl.editManager;
   * manager.setEditableRoles(['body', 'title']);
   * manager.layoutEditMode = true;
   * // → role이 'body' 또는 'title'인 box만 편집 가능
   *
   * // 부모 변경(reparent) 모드: box를 다른 컨테이너로 옮기거나 빼낼 수 있다
   * manager.layoutEditMode = { type: 'reparent' };
   * ```
   *
   * @param value - `true`/`false` 또는 `{ type: 'move' | 'reparent' }`.
   *                `true`는 `{ type: 'move' }`와 동일.
   */
  get layoutEditMode(): boolean { return this._layoutEditMode; }
  set layoutEditMode(value: LayoutEditModeInput) {
    // 입력 정규화: boolean → { type: 'move' | (비활성) }
    let nextActive: boolean;
    let nextType: LayoutEditType;
    if (value === false) {
      nextActive = false;
      nextType = this._layoutEditType; // 유지 (다시 켤 때 복원)
    } else if (value === true) {
      nextActive = true;
      nextType = 'move';
    } else {
      nextActive = true;
      nextType = value.type;
    }

    // 동일 상태면 no-op
    if (this._layoutEditMode === nextActive && this._layoutEditType === nextType) return;

    const prevMode = this._getModeState();
    if (nextActive) {
      this._modeChangeSuppressed = true;
      this.textEditMode = false;
      this._deactivateImageEditMode();
      this.insertMode = null;
      this._modeChangeSuppressed = false;
    }
    this._layoutEditMode = nextActive;
    this._layoutEditType = nextType;
    this._applyEditableLayoutToAllBoxes();
    this._updateControllers();
    this._dispatchModeChange(prevMode);
  }

  /**
   * 현재 레이아웃 편집 모드의 동작 타입.
   *
   * - `'move'`: 기본 이동 모드. 부모 내부에서만 이동 (경계 클램핑 적용).
   * - `'reparent'`: 부모 변경 모드. 드래그로 box를 자유롭게 이동하고
   *   mouseup 시 커서 위치의 컨테이너로 reparenting.
   *
   * `layoutEditMode`가 `false`일 때도 이전 타입을 유지하여 반환한다.
   */
  get layoutEditType(): LayoutEditType { return this._layoutEditType; }

  // ─── Image Edit Mode ──────────────────────────────────────────

  /**
   * 이미지 편집 모드 활성 여부.
   *
   * `true`이면 문서 내 모든 편집 가능한 이미지를 드래그(위치 이동)/휴(크기 조절)로
   * 직접 조작할 수 있다. `focusImage()`로 포커스된 이미지가 조작 대상이 되며,
   * 포커스 없이 이미지를 클릭하면 자동으로 포커스가 부여된다.
   *
   * 모드 진입/해제는 `focusImage()`/`blurImage()` 또는 이미지 더블클릭/ESC를
   * 사용한다. 이 setter로 직접 `false`를 지정하면 포커스와 컨트롤러가 해제된다.
   */
  get imageEditMode(): boolean { return this._imageEditMode; }
  set imageEditMode(value: boolean) {
    if (this._imageEditMode === value) return;
    const prevMode = this._getModeState();
    if (value) {
      this._modeChangeSuppressed = true;
      this.textEditMode = false;
      this.layoutEditMode = false;
      this.insertMode = null;
      this._modeChangeSuppressed = false;
    } else {
      this._releaseImageFocus();
      this._imageEditModeRestoreTarget = null;
    }
    this._imageEditMode = value;
    this._updateImageEditController();
    this._dispatchModeChange(prevMode);
  }

  /**
   * 현재 이미지 편집 포커스가 있는 이미지 요소.
   * 포커스가 없으면 `null`이다.
   */
  get focusedImage(): LayoutImageElement | null {
    return this._focusedImage;
  }

  /**
   * 이미지 편집 모드를 활성화하고 이미지에 포커스를 부여한다.
   *
   * 다른 편집 모드(text/layout/insert)가 활성 상태면 해제하고 진입한다.
   * 이미지 편집 모드 진입 시 **레이아웃 편집 모드였다면** ESC로 이미지 편집을
   * 종료할 때 레이아웃 편집 모드로 복귀하기 위해 이전 모드를 기록한다.
   *
   * `isImageEditable()`과 달리 모드 활성 여부는 검사하지 않는다 — 이 메서드가
   * 모드 진입 자체를 수행하기 때문이다. lock/편집 루트만 검사한다.
   *
   * @param target - 포커스할 이미지 요소 또는 이미지 요소의 ID
   * @param options.fromLayoutEditMode - 레이아웃 편집 모드에서 진입했음을 명시.
   *   `true`면 ESC 종료 시 레이아웃 편집 모드로 복귀한다.
   * @returns 포커스 설정 성공 여부
   */
  focusImage(
    target: LayoutImageElement | string,
    options?: { fromLayoutEditMode?: boolean },
  ): boolean {
    let image: LayoutImageElement | null;
    if (typeof target === 'string') {
      const element = this._pageEl.querySelector('#' + CSS.escape(target));
      image = element instanceof LayoutImageElement ? element : null;
    } else {
      image = target;
    }
    if (!image || !image.isConnected) return false;
    this._flushProgressiveDisplay();
    if (this._isAncestorBoxLocked(image)) return false;
    if (!this._isWithinEditableRoot(image)) return false;

    const wasLayoutEditMode = options?.fromLayoutEditMode ?? this._layoutEditMode;

    if (this._imageEditMode && this._focusedImage === image) return true;

    const prevFocused = this._focusedImage;
    if (prevFocused && prevFocused !== image) {
      this._clearBoxSelectionForImage(prevFocused);
    }

    const prevMode = this._getModeState();
    if (!this._imageEditMode) {
      this._modeChangeSuppressed = true;
      this.textEditMode = false;
      this.layoutEditMode = false;
      this.insertMode = null;
      this._modeChangeSuppressed = false;
      this._imageEditMode = true;
    }

    this._focusedImage = image;
    this._imageEditModeRestoreTarget = wasLayoutEditMode ? 'layout' : null;
    image.setAttribute('image-edit-focus', '');
    this._selectBoxForImage(image);
    this._updateImageEditController();
    this._dispatchModeChange(prevMode);
    return true;
  }

  /**
   * 이미지 편집 포커스가 들어온 이미지의 부모 box를 레이아웃 선택한다.
   *
   * 텍스트 포커스(`_selectBoxForParagraph`)와 동일한 패턴으로
   * 부모 box에 `selected`(빨간 테두리) + `text-focused`(타입 라벨 숨김)를
   * 설정한다. 시각적으로 "기본 빨간 테두리 + 라벨 숨김" 상태가 된다.
   *
   * @param image - 포커스를 얻은 이미지
   */
  private _selectBoxForImage(image: LayoutImageElement): void {
    const parentBox = image.parentElement;
    if (!(parentBox instanceof LayoutBoxElement)) return;

    const previousLayouts = [...this._selectedLayouts];
    const isAlreadySelected = this._selectedLayouts.length === 1 && this._selectedLayouts[0] === parentBox;

    if (!isAlreadySelected) {
      for (const prev of this._selectedLayouts) {
        prev.removeAttribute('selected');
        prev.removeAttribute('text-focused');
      }
      this._selectedLayouts = [parentBox];
      parentBox.setAttribute('selected', '');
    }
    parentBox.setAttribute('text-focused', '');
    this._dispatchLayoutSelection(previousLayouts);
  }

  /**
   * 이미지 편집 포커스가 해제된 이미지의 부모 box에서 `text-focused` 속성을 제거한다.
   *
   * 텍스트 포커스 해제(`_clearBoxSelectionForParagraph`)와 동일하게
   * 레이아웃 선택(selected)은 유지하고 text-focused만 제거하여
   * 타입 라벨이 다시 표시되게 한다.
   *
   * @param image - 포커스를 잃은 이미지
   */
  private _clearBoxSelectionForImage(image: LayoutImageElement): void {
    const parentBox = image.parentElement;
    if (parentBox instanceof LayoutBoxElement) {
      parentBox.removeAttribute('text-focused');
    }
  }

  /**
   * 이미지 편집 포커스를 해제한다.
   *
   * 이미지 편집 모드 자체는 유지된다 (다른 이미지를 클릭해 계속 편집 가능).
   * 모드까지 완전히 종료하려면 `imageEditMode = false` 또는 ESC를 사용한다.
   *
   * @param target - 해제할 이미지. 생략 시 현재 포커스된 이미지
   * @returns 포커스 해제 성공 여부
   */
  blurImage(target?: LayoutImageElement | string): boolean {
    if (!this._focusedImage) return false;
    if (target === undefined) {
      this._focusedImage.removeAttribute('image-edit-focus');
      this._clearBoxSelectionForImage(this._focusedImage);
      this._focusedImage = null;
      return true;
    }
    let image: LayoutImageElement | null;
    if (typeof target === 'string') {
      const element = this._pageEl.querySelector('#' + CSS.escape(target));
      image = element instanceof LayoutImageElement ? element : null;
    } else {
      image = target;
    }
    if (!image || this._focusedImage !== image) return false;
    this._focusedImage.removeAttribute('image-edit-focus');
    this._clearBoxSelectionForImage(image);
    this._focusedImage = null;
    return true;
  }

  /**
   * 특정 이미지가 이미지 편집 가능한지 판별한다.
   *
   * 판별 규칙:
   * 1. 이미지 편집 모드가 활성 상태여야 함
   * 2. 조상 box 중 lock이 없어야 함
   * 3. 편집 루트(`_editableRootId`) 내부에 있어야 함
   *
   * @param image - 판별할 이미지 요소
   * @returns 편집 가능 여부
   */
  isImageEditable(image: LayoutImageElement): boolean {
    if (!this._imageEditMode) return false;
    if (this._isAncestorBoxLocked(image)) return false;
    if (!this._isWithinEditableRoot(image)) return false;
    return true;
  }

  /**
   * 이미지 편집 모드 컨트롤러의 attach/detach를 모드 상태에 동기화한다.
   */
  private _updateImageEditController(): void {
    if (this._imageEditMode) {
      if (!this._imageEditController) {
        this._imageEditController = new ImageEditController(this._pageEl, this);
      }
      this._imageEditController.attach();
    } else if (this._imageEditController) {
      this._imageEditController.detach();
    }
  }

  /**
   * 이미지 편집 포커스가 있을 때, 레이아웃 선택이 포커스된 이미지의 부모 box를
   * 포함하지 않으면 이미지 편집 포커스를 해제한다.
   *
   * "다른 요소를 클릭하여 selection이 이동하면 포커스를 잃어야 한다"는
   * 요구사항의 구현이다. 텍스트 편집 포커스와 달리 이미지 편집 포커스는
   * selection이 다른 box로 이동하면 유지될 이유가 없다 (드래그/휠 조작이
   * selection이 아닌 포커스에 결합되어 있기 때문).
   *
   * @param newSelections - 갱신된 선택 요소 배열
   */
  private _releaseImageFocusIfBoxDeselected(newSelections: LayoutElement[]): void {
    if (!this._focusedImage) return;
    const focusBox = this._focusedImage.parentElement;
    if (focusBox instanceof LayoutBoxElement && newSelections.includes(focusBox)) return;
    this.blurImage();
  }

  /**
   * 모드 상태만 비활성화한다 (modeChange 이벤트/포커스 해제 없음).
   * 다른 모드 setter의 상호 배타 처리 내부에서 호출된다.
   */
  private _deactivateImageEditMode(): void {
    if (!this._imageEditMode) return;
    this._imageEditMode = false;
    this._releaseImageFocus();
    this._imageEditModeRestoreTarget = null;
    this._updateImageEditController();
  }

  /**
   * 이미지 편집 포커스를 해제한다 (image-edit-focus 속성 + 부모 box text-focused 제거).
   * 레이아웃 선택(selected)은 유지한다.
   */
  private _releaseImageFocus(): void {
    if (!this._focusedImage) return;
    this._focusedImage.removeAttribute('image-edit-focus');
    this._clearBoxSelectionForImage(this._focusedImage);
    this._focusedImage = null;
  }

  /**
   * 이미지 편집 모드를 종료하고 이전 모드(레이아웃 편집)로 복귀한다.
   *
   * ImageEditController의 ESC 처리에서 호출된다. 진입 시 레이아웃 편집 모드였다면
   * 레이아웃 편집 모드로 복귀하고, 아니면 모든 모드를 끈다.
   *
   * @internal
   */
  _exitImageEditModeWithRestore(): void {
    if (!this._imageEditMode) return;
    const restoreLayout = this._imageEditModeRestoreTarget === 'layout';
    this.imageEditMode = false;
    if (restoreLayout) {
      this.layoutEditMode = true;
    }
  }

  private _updateControllers(): void {
    if (this._selectionController) {
      this._selectionController.attach();
    }

    if (this._layoutEditMode) {
      if (!this._layoutEditController) {
        this._layoutEditController = new LayoutEditController(this._pageEl, this);
      }
      this._layoutEditController.attach();
    } else {
      if (this._layoutEditController) {
        this._layoutEditController.detach();
      }
    }
  }

  /**
   * 선택 허용 role 집합. `null`이면 role 기반 제한 없음.
   * 선택 전용 필터가 설정되면 편집 필터 대신 사용된다.
   *
   * @param roles - 선택 허용할 BoxRole 배열. `null`이면 role 제한 해제.
   *
   * @example
   * ```ts
   * manager.setSelectableRoles(['body', 'title']);
   * // body, title box만 선택 가능
   * ```
   */
  setSelectableRoles(roles: BoxRole[] | null): void {
    this._selectableRoles = roles === null ? null : new Set(roles);
  }

  get selectableRoles(): ReadonlySet<BoxRole> | null {
    return this._selectableRoles;
  }

  /**
   * 선택 허용 box id 집합. `null`이면 id 기반 제한 없음.
   * 선택 전용 필터가 설정되면 편집 필터 대신 사용된다.
   *
   * @param ids - 선택 허용할 box id 배열. `null`이면 id 제한 해제.
   */
  setSelectableBoxIds(ids: string[] | null): void {
    this._selectableBoxIds = ids === null ? null : new Set(ids);
  }

  get selectableBoxIds(): ReadonlySet<string> | null {
    return this._selectableBoxIds;
  }

  /**
   * 선택 루트 box id. `null`이면 제한 없음.
   * 지정 시 해당 box 내부 요소만 선택 가능, Root 자체는 선택 불가.
   * 선택 전용 루트가 설정되면 편집 루트 대신 사용된다.
   *
   * @param id - 선택 루트 box id. `null`이면 제한 해제.
   */
  setSelectableRootId(id: string | null): void {
    this._selectableRootId = id;
  }

  get selectableRootId(): string | null {
    return this._selectableRootId;
  }

  /**
   * 편집 허용 role 집합. `null`이면 role 기반 제한 없음.
   *
   * @param roles - 허용할 BoxRole 배열. `null`이면 role 제한 해제.
   *
   * @example
   * ```ts
   * manager.setEditableRoles(['body', 'title', 'none']);  // 본문, 제목, 역할 없는 box 허용
   * manager.setEditableRoles(null);                         // role 제한 없음
   * ```
   */
  setEditableRoles(roles: BoxRole[] | null): void {
    this._editableRoles = roles === null ? null : new Set(roles);
    if (this._layoutEditMode) this._applyEditableLayoutToAllBoxes();
  }

  get editableRoles(): ReadonlySet<BoxRole> | null {
    return this._editableRoles;
  }

  /**
   * 편집 허용 box id 집합. `null`이면 id 기반 제한 없음.
   *
   * @param ids - 허용할 box id 배열. `null`이면 id 제한 해제.
   *
   * @example
   * ```ts
   * manager.setEditableBoxIds(['box-1', 'box-2']);
   * manager.addEditableBox('box-3');       // 개별 추가
   * manager.removeEditableBox('box-1');    // 개별 제거
   * ```
   */
  setEditableBoxIds(ids: string[] | null): void {
    this._editableBoxIds = ids === null ? null : new Set(ids);
    if (this._layoutEditMode) this._applyEditableLayoutToAllBoxes();
  }

  get editableBoxIds(): ReadonlySet<string> | null {
    return this._editableBoxIds;
  }

  /**
   * 개별 box id를 편집 허용 목록에 추가한다.
   * `_editableBoxIds`가 `null`이면 새 Set을 생성한다.
   *
   * @param id - 추가할 box id
   */
  addEditableBox(id: string): void {
    if (this._editableBoxIds === null) {
      this._editableBoxIds = new Set();
    }
    this._editableBoxIds.add(id);
    if (this._layoutEditMode) this._applyEditableLayoutToAllBoxes();
  }

  /**
   * 개별 box id를 편집 허용 목록에서 제거한다.
   *
   * @param id - 제거할 box id
   */
  removeEditableBox(id: string): void {
    if (this._editableBoxIds === null) return;
    this._editableBoxIds.delete(id);
    if (this._layoutEditMode) this._applyEditableLayoutToAllBoxes();
  }

  /**
   * 편집 루트 box id를 설정한다.
   *
   * `null`이 아닌 값을 설정하면, 해당 box 내부의 요소만 편집 가능하다.
   * 루트 box 자체는 이동/크기 조정이 불가하다 (편집 컨테이너 역할).
   * `null`을 설정하면 루트 제한이 해제되어 문서 전체가 편집 대상이 된다.
   *
   * layout 편집 모드와 text 편집 모드 모두에 공유되어 적용된다.
   *
   * @example
   * ```ts
   * manager.setEditableRootId('box-1');
   * manager.setEditableRoles(['body']);
   * manager.layoutEditMode = true;
   * // → box-1 내부의 role='body' box만 편집 가능
   * // → box-1 자체는 편집 불가 (컨테이너)
   * // → box-1 외부의 box는 편집 불가
   * ```
   */
  setEditableRootId(id: string | null): void {
    this._editableRootId = id;
    if (this._layoutEditMode) this._applyEditableLayoutToAllBoxes();
    if (this._textEditMode) this._applyEditableTextToAllParagraphs();
  }

  get editableRootId(): string | null {
    return this._editableRootId;
  }

  /** 드래그/리사이즈 시 그리드 스냅 활성 여부. */
  get snapEnabled(): boolean {
    return this._snapEnabled;
  }

  set snapEnabled(value: boolean) {
    this._snapEnabled = value;
  }

  /** 스페이스 키 누름 여부. 팬 모드에서 마키/드래그 억제용. */
  get spacePressed(): boolean {
    return this._spacePressed;
  }

  set spacePressed(value: boolean) {
    this._spacePressed = value;
  }

  /**
   * 요소가 지정된 선택 루트 box의 내부(자손)에 있는지 확인한다.
   *
   * 선택 전용 루트(`_selectableRootId`)가 설정되면 그것을 사용하고,
   * 아니면 편집 루트(`_editableRootId`)를 사용한다.
   * 둘 다 null이면 제한 없이 `true`를 반환한다.
   *
   * @param element - 확인할 요소
   * @returns 루트가 지정되지 않았거나, 요소가 루트의 자손이면 `true`.
   *           요소가 루트 자체이거나 루트 외부이면 `false`.
   */
  private _isWithinSelectableRoot(element: Element): boolean {
    const rootId = this._selectableRootId ?? this._editableRootId;
    if (rootId === null) return true;
    if (element.id === rootId) return false;
    let current: Element | null = element.parentElement;
    while (current) {
      if (current.id === rootId) return true;
      current = current.parentElement;
    }
    return false;
  }

  /**
   * 요소가 지정된 루트 box의 내부(자손)에 있는지 확인한다.
   *
   * @param element - 확인할 요소
   * @returns 루트가 지정되지 않았거나, 요소가 루트의 자손이면 `true`.
   *           요소가 루트 자체이거나 루트 외부이면 `false`.
   */
  private _isWithinEditableRoot(element: Element): boolean {
    if (this._editableRootId === null) return true;
    if (element.id === this._editableRootId) return false;
    let current: Element | null = element.parentElement;
    while (current) {
      if (current.id === this._editableRootId) return true;
      current = current.parentElement;
    }
    return false;
  }

  /**
   * 특정 box가 레이아웃 편집 가능한지 판별한다.
   *
   * 판별 규칙:
   * 1. `_layoutEditMode`가 `true`여야 함
   * 2. box 자체 또는 조상 box 중 lock이 없어야 함
   * 3. `_editableRootId`가 지정된 경우, box가 Root 내부에 있어야 함 (Root 자체는 불가)
   * 4. `_editableRoles`가 `null`이 아니면 box.role이 Set에 포함되어야 함
   * 5. `_editableBoxIds`가 `null`이 아니면 box.id가 Set에 포함되어야 함
   * 6. 모든 필터가 `null`이면 Root 내부의 모든 box 편집 가능
   *
   * @param box - 판별할 box 요소
   * @returns 편집 가능 여부
   */
  isBoxEditable(box: LayoutElement): boolean {
    if (!this._layoutEditMode) return false;
    if (this._isBoxOrAncestorLocked(box)) return false;
    if (!this._isWithinEditableRoot(box)) return false;
    if (box instanceof LayoutBoxElement) {
      if (this._editableRoles !== null && !this._editableRoles.has(box.role)) return false;
      if (this._editableBoxIds !== null && !this._editableBoxIds.has(box.id)) return false;
    }
    return true;
  }

  /**
   * 특정 box가 선택 가능한지 판별한다.
   *
   * `isBoxEditable()`과 달리 `_layoutEditMode` 여부와 무관하게 동작한다.
   * 선택 전용 필터(`_selectableRoles`, `_selectableBoxIds`)가 설정되면 그에 따르고,
   * 설정이 없으면 편집 필터(`_editableRoles`, `_editableBoxIds`)를 대신 사용한다.
   * 루트 제한은 선택 전용 `_selectableRootId`를 우선하되, 없으면 `_editableRootId`를 사용한다.
   * lock 상태의 box는 선택할 수 없다.
   *
   * @param box - 판별할 box 요소
   * @returns 선택 가능 여부
   */
  isBoxSelectable(box: LayoutElement): boolean {
    if (this._isBoxOrAncestorLocked(box)) return false;
    const rootId = this._selectableRootId ?? this._editableRootId;
    if (rootId !== null) {
      if (box.id === rootId) return false;
      let parent: Element | null = box.parentElement;
      let found = false;
      while (parent) {
        if (parent.id === rootId) { found = true; break; }
        parent = parent.parentElement;
      }
      if (!found) return false;
    }
    if (box instanceof LayoutBoxElement) {
      const roles = this._selectableRoles ?? this._editableRoles;
      if (roles !== null && !roles.has(box.role)) return false;
      const ids = this._selectableBoxIds ?? this._editableBoxIds;
      if (ids !== null && !ids.has(box.id)) return false;
    }
    return true;
  }

  /**
   * 현재 편집 가능 상태에 따라 문서 내 모든 box의 `editableLayout` 속성을 갱신한다.
   * `isBoxEditable()` 결과를 box별로 적용한다.
   *
   * 동시에, 필터 변경으로 인해 더 이상 `isBoxSelectable()`을 통과하지 못하게 된
   * 선택된 box의 선택을 해제한다. 일반 모드에서 `editableRoles=null`로 모든 box가
   * 선택 가능했던 상태에서 레이아웃 편집 모드 진입 시 `editableRoles`가 좁혀지면,
   * 새 필터 기준에서 선택 불가능해진 box들은 자동으로 선택 해제된다.
   * 포커스된 paragraph의 부모 box는 텍스트 편집 포커스 유지를 위해 보존된다.
   */
  private _applyEditableLayoutToAllBoxes(): void {
    const boxes = this._pageEl.querySelectorAll<LayoutBoxElement>('x-layout-box');
    boxes.forEach((box) => {
      const editable = this.isBoxEditable(box);
      if (box.editableLayout !== editable) {
        box.editableLayout = editable;
      }
    });

    this._pruneUnselectableSelections();
  }

  /**
   * 현재 선택된 레이아웃 요소 중 `isBoxSelectable()`을 통과하지 못하는 요소를
   * 선택에서 제거한다. 포커스된 paragraph의 부모 box는 보존한다.
   *
   * `setEditableRoles` / `setEditableBoxIds` / `setEditableRootId` / `layoutEditMode`
   * 변경 시 `_applyEditableLayoutToAllBoxes`를 통해 호출되어, 필터 좁힘으로 인해
   * 선택 불가능해진 box의 선택이 남지 않도록 한다.
   */
  private _pruneUnselectableSelections(): void {
    if (this._selectedLayouts.length === 0) return;
    const previousLayouts = [...this._selectedLayouts];
    const focusedParentBox = this._getFocusedParentBox();

    const removed: LayoutElement[] = [];
    const kept: LayoutElement[] = [];
    for (const el of this._selectedLayouts) {
      if (!this.isBoxSelectable(el) && el !== focusedParentBox) {
        el.removeAttribute('selected');
        el.removeAttribute('text-focused');
        removed.push(el);
      } else {
        kept.push(el);
      }
    }

    if (removed.length === 0) return;
    this._selectedLayouts = kept;
    this._dispatchLayoutSelection(previousLayouts);
  }

  /**
   * 레이아웃 요소를 선택한다.
   *
   * `isBoxSelectable()`을 통과한 box 요소만 선택할 수 있다.
   * 편집 모드가 꺼져 있어도 선택은 가능하다 (lock/root/role/id 필터만 적용).
   * `multi`가 `false`(기본값)이면 기존 선택을 모두 해제하고 지정된 요소만 선택한다.
   * `multi`가 `true`이면 기존 선택에 지정된 요소를 추가/토글한다.
   *
   * @param target - 선택할 레이아웃 요소, 요소의 ID, 또는 그 배열
   * @returns 선택 성공 여부. 하나도 선택하지 못하면 `false`
   */
  selectLayout(target: LayoutElement | string | (LayoutElement | string)[]): boolean {
    const targets = Array.isArray(target) ? target : [target];
    const newSelections: LayoutElement[] = [];

    for (const t of targets) {
      const element = this._resolveLayoutElement(t);
      if (!element) continue;
      if (this._isBoxOrAncestorLocked(element)) continue;
      if (!this._isWithinSelectableRoot(element)) continue;
      if (!this.isBoxSelectable(element)) continue;
      newSelections.push(element);
    }

    if (newSelections.length === 0) return false;

    const previousLayouts = [...this._selectedLayouts];

    // text-focused 속성은 텍스트 포커스 시스템이 소유하므로,
    // 포커스된 paragraph의 부모 box에서는 selectLayout이 제거하지 않는다.
    const focusedParentBox = this._getFocusedParentBox();

    if (this._multiSelect) {
      for (const el of newSelections) {
        const idx = this._selectedLayouts.indexOf(el);
        if (idx >= 0) {
          this._selectedLayouts.splice(idx, 1);
          el.removeAttribute('selected');
          if (el !== focusedParentBox) {
            el.removeAttribute('text-focused');
          }
        } else {
          this._selectedLayouts.push(el);
          el.setAttribute('selected', '');
          el.removeAttribute('hovered');
        }
      }
    } else {
      for (const prev of this._selectedLayouts) {
        prev.removeAttribute('selected');
        if (prev !== focusedParentBox) {
          prev.removeAttribute('text-focused');
        }
      }
      this._selectedLayouts = newSelections;
      for (const el of newSelections) {
        el.setAttribute('selected', '');
        el.removeAttribute('hovered');
      }
    }

    // 이미지 편집 포커스가 있고 새 선택이 포커스 box가 아니면 포커스를 해제한다.
    this._releaseImageFocusIfBoxDeselected(newSelections);

    this._dispatchLayoutSelection(previousLayouts);
    return true;
  }

  /**
   * 단일 요소를 명시적으로 선택한다. `multiSelect` 상태와 무관하게
   * 기존 선택을 모두 제거하고 대상 요소만 선택하여 `layoutSelectionChange`를 1회 발생시킨다.
   *
   * 컨텍스트 메뉴 우클릭 등 clear+select를 원자적으로 수행해야 하는 경우 사용한다.
   *
   * @param target - 선택할 단일 레이아웃 요소.
   * @returns 선택 성공 여부. 대상이 검증을 통과하지 못하면 `false`를 반환하고
   *   기존 선택은 유지된다.
   */
  selectLayoutExclusive(target: LayoutElement | string): boolean {
    const element = this._resolveLayoutElement(target);
    if (!element) return false;
    if (this._isBoxOrAncestorLocked(element)) return false;
    if (!this._isWithinSelectableRoot(element)) return false;
    if (!this.isBoxSelectable(element)) return false;

    if (this._selectedLayouts.length === 1 && this._selectedLayouts[0] === element) return true;

    const previousLayouts = [...this._selectedLayouts];
    const focusedParentBox = this._getFocusedParentBox();

    for (const prev of this._selectedLayouts) {
      prev.removeAttribute('selected');
      if (prev !== focusedParentBox) {
        prev.removeAttribute('text-focused');
      }
    }

    this._selectedLayouts = [element];
    element.setAttribute('selected', '');

    this._releaseImageFocusIfBoxDeselected([element]);

    this._dispatchLayoutSelection(previousLayouts);
    return true;
  }

  /**
   * 레이아웃 선택을 모두 해제한다.
   *
   * `preserveFocusedBox`가 `true`(기본값)이면 텍스트 편집 포커스가 있는
   * paragraph의 부모 box는 모드 전환 시에도 선택 상태를 유지한다.
   * `false`이면 포커스 box 보� 없이 모든 선택을 해제한다
   * (빈 공간 클릭 등 명시적 선택 해제 시 사용).
   *
   * @param preserveFocusedBox - 포커스된 paragraph의 부모 box 선택을 유지할지 여부.
   *   기본값 `true`. 빈 공간 클릭 등 명시적 해제 시 `false`로 호출한다.
   */
  clearLayoutSelection(preserveFocusedBox: boolean = true): void {
    if (this._selectedLayouts.length === 0) return;
    const previousLayouts = [...this._selectedLayouts];

    if (preserveFocusedBox) {
      const preserveBox = this._getFocusedParentBox();

      for (const el of this._selectedLayouts) {
        if (el === preserveBox) continue;
        el.removeAttribute('selected');
        el.removeAttribute('text-focused');
      }

      if (preserveBox) {
        this._selectedLayouts = [preserveBox];
      } else {
        this._selectedLayouts = [];
      }
    } else {
      this._lastFocusedBox = null;
      for (const el of this._selectedLayouts) {
        el.removeAttribute('selected');
        el.removeAttribute('text-focused');
      }
      this._selectedLayouts = [];
    }
    this._releaseImageFocusIfBoxDeselected(this._selectedLayouts);
    this._dispatchLayoutSelection(previousLayouts);
  }

  /**
   * 현재 선택된 레이아웃 요소들을 반환한다.
   */
  get selectedLayouts(): LayoutElement[] {
    return [...this._selectedLayouts];
  }

  /**
   * 현재 선택된 레이아웃 요소들의 ID 배열을 반환한다.
   */
  get selectedLayoutIds(): string[] {
    return this._selectedLayouts.map(el => el.id).filter(Boolean);
  }

  private _multiSelect = false;

  /** 드래그 중인 이동 대상 요소들 (중첩 하위 요소 제외) */
  private _dragTargets: LayoutBoxElement[] = [];
  /** 각 드래그 대상 요소의 시작 위치 */
  private _dragStartPositions: Map<LayoutBoxElement, { left: number; top: number }> = new Map();

  /**
   * 현재 삽입 모드를 반환한다. 활성화되지 않은 경우 `null`이다.
   */
  get insertMode(): InsertMode | null {
    return this._insertMode;
  }

  /**
   * 삽입 모드를 설정한다.
   *
   * `null`이 아닌 값을 설정하면 드래그-삽입 모드가 활성화되어
   * 문서 표면에서 드래그로 새 요소를 그릴 수 있다.
   * `null`을 설정하면 삽입 모드가 비활성화된다.
   */
  set insertMode(mode: InsertMode | null) {
    if (this._insertMode === mode) return;

    // 회전 박스 v1 가드 (BOX_ROTATION.md §6.2): 삽입 모드 진입 시 회전된
    // 박스가 선택되어 있으면 거부한다 (삽입 드래그의 축정렬 프리뷰/클램프가
    // 회전 좌표계를 전제하지 않는다 — v1 진입 차단).
    if (mode && this._selectedLayouts.some(isRotatedBox)) return;

    const isDragging = this._insertController?.isDragging ?? false;
    const prevMode = this._getModeState();

    if (mode) {
      // 다른 편집 모드는 드래그 중에도 반드시 비활성화한다.
      // isDragging 우회는 커서 변경/선택 해제 등 드래그를 방해하는 부작용에만 적용한다.
      this._modeChangeSuppressed = true;
      this.layoutEditMode = false;
      this.textEditMode = false;
      this._deactivateImageEditMode();
      this._modeChangeSuppressed = false;

      if (!isDragging) {
        this.clearLayoutSelection(false);
      }

      const pageEl = this._pageEl;
      if (!pageEl.isConnected) {
        throw new Error('EditManager.insertMode: 문서 요소(x-layout-page)가 연결되어 있지 않습니다.');
      }

      if (!isDragging) {
        this._pageEl.querySelectorAll<LayoutBoxElement>('x-layout-box').forEach((box) => {
          box.style.cursor = 'crosshair';
        });
      }

      if (!this._insertController) {
        this._insertController = new InsertController(pageEl, this);
      }
      this._insertController.setMode(mode);
      this._insertMode = mode;
    } else {
      if (this._insertController) {
        this._insertController.setMode(null);
      }
      this._insertMode = null;

      this._pageEl.querySelectorAll<LayoutBoxElement>('x-layout-box').forEach((box) => {
        box.style.cursor = '';
      });
    }
    this._dispatchModeChange(prevMode);
  }

  /**
   * 삽입 모드를 활성화한다. `insertMode = mode`와 동일하다.
   */
  activateInsert(mode: InsertMode): void {
    this.insertMode = mode;
  }

  /**
   * 삽입 모드 중 mousedown 이벤트를 InsertController에 위임한다.
   * 레이아웃 편집 핸들러(_onLayoutMouseDown 등)에서 삽입 모드일 때 호출한다.
   */
  handleInsertMouseDown(event: MouseEvent): void {
    if (!this._insertController || !this._insertMode) return;
    this._insertController.startDrag(event);
  }

  /**
   * Place Gun 활성 상태에서 box mousedown 이벤트를 PlaceGunController에 위임한다.
   * `LayoutBoxElement`의 mousedown 핸들러에서 호출한다.
   *
   * @param box - mousedown이 발생한 box 요소
   * @param event - mousedown 이벤트
   * @returns 주입 성공 여부
   */
  handlePlaceGunMouseDown(box: LayoutBoxElement, event: MouseEvent): boolean {
    if (!this._placeGunController || !this.placeGunActive) return false;
    return this._placeGunController.handleBoxMouseDown(box, event);
  }

  handlePlaceGunDocumentMouseDown(doc: LayoutPageElement, event: MouseEvent): boolean {
    if (!this._placeGunController || !this.placeGunActive) return false;
    return this._placeGunController.handleDocumentMouseDown(doc, event);
  }

  /**
   * 삽입 모드를 비활성화한다. `insertMode = null`과 동일하다.
   */
  deactivateInsert(): void {
    this.insertMode = null;
  }

  /**
   * 삽입 완료 이벤트를 발생시킨다.
   * @internal
   */
  _dispatchInsert(detail: InsertEventDetail): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('insert');
    if (!listeners || listeners.size === 0) return;

    this._suppressLayoutClick();
    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            ...detail,
            type: 'insert',
            paragraph: null as unknown as LayoutParagraphElement,
            controller: null,
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 삽입 취소 이벤트를 발생시킨다.
   * @internal
   */
  _dispatchInsertCancel(): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('insertCancel');
    if (!listeners || listeners.size === 0) return;

    this._suppressLayoutClick();
    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'insertCancel',
            paragraph: null as unknown as LayoutParagraphElement,
            controller: null,
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 다중 선택 모드를 설정한다. `true`면 다음 `selectLayout` 호출이 토글 모드로 동작한다.
   * @internal
   */
  _setMultiSelect(value: boolean): void {
    this._multiSelect = value;
  }

  /**
   * 드래그/리사이즈 완료 직후 발생하는 클릭 이벤트를 억제한다.
   *
   * 마우스가 box 밖에서 mouseup되면 후속 click 이벤트가 빈 영역 클릭으로
   * 처리되어 선택이 해제되는 것을 방지한다. window capture phase에
   * 일회성 click 리스너를 등록하여 `LayoutSelectionController._onClick`보다
   * 먼저 실행되어 click을 소비한다. click이 발생하지 않으면 타임아웃(350ms) 후
   * 자동 제거된다. 타이머는 브라우저 기본 dblclick 임계값(~300ms)보다 길게
   * 설정하여 두 번째 click도 확실히 억제한다.
   * @internal
   */
  _suppressLayoutClick(): void {
    if (this._clickConsumeHandler !== null) {
      window.removeEventListener('click', this._clickConsumeHandler, true);
      if (this._clickConsumeTimer !== null) {
        clearTimeout(this._clickConsumeTimer);
      }
    }

    this._clickConsumeHandler = (e: MouseEvent): void => {
      e.stopPropagation();
      e.preventDefault();
      this._removeClickConsumeHandler();
    };

    window.addEventListener('click', this._clickConsumeHandler, true);

    this._clickConsumeTimer = setTimeout(() => {
      this._removeClickConsumeHandler();
    }, 350);
  }

  /**
   * 등록된 click 소비 리스너와 타이머를 정리한다.
   * @internal
   */
  private _removeClickConsumeHandler(): void {
    if (this._clickConsumeHandler !== null) {
      window.removeEventListener('click', this._clickConsumeHandler, true);
      this._clickConsumeHandler = null;
    }
    if (this._clickConsumeTimer !== null) {
      clearTimeout(this._clickConsumeTimer);
      this._clickConsumeTimer = null;
    }
  }

  /**
   * 선택된 레이아웃 요소들 중에서 중첩(ancestor-descendant) 관계에 있는
   * 하위 요소를 제외하고, 최상위 요소만 반환한다.
   *
   * 두 요소가 서로 ancestor-descendant 관계에 있으면 ancestor만 유지하고
   * descendant는 제외한다. 서로 독립적인(형제 또는 다른 트리의) 요소들은 모두 유지한다.
   *
   * @example
   * ```ts
   * // boxA 안에 boxB가 중첩되어 있고, boxC는 독립적인 경우:
   * // selectedLayouts = [boxA, boxB, boxC]
   * // → getTopLevelDragTargets() = [boxA, boxC]
   * // (boxB는 boxA의 하위 요소이므로 제외됨)
   * ```
   *
   * @returns 중첩 하위 요소가 제거된 최상위 레이아웃 요소 배열
   */
  getTopLevelDragTargets(): LayoutBoxElement[] {
    return this._filterTopLevelLayouts(this._selectedLayouts);
  }

  /**
   * 선택된 박스들을 방향키로 누지(nudge) 이동한다.
   *
   * - `position: 'static'` 박스: 단/라인 단위로 1씩 이동 (Shift 여부 무관).
   * - `position: 'absolute'` 박스: `deltaMm`만큼 이동 (Shift 시 `shiftDeltaMm`).
   *
   * 부모 편집 영역 경계를 벗어나지 않도록 클램핑한다.
   * 각 박스에 대해 `_dispatchLayoutMove` 이벤트를 발생시켜 undo/redo 스택에 push한다.
   *
   * @param directionX - 가로 방향 (-1, 0, 1)
   * @param directionY - 세로 방향 (-1, 0, 1)
   * @param deltaMm - 기본 이동량 (mm). absolute 박스에 적용.
   * @param shiftDeltaMm - Shift 누름 시 이동량 (mm). absolute 박스에만 적용.
   * @example
   * ```ts
   * // ArrowUp: 위로 1mm (absolute), 위로 1라인 (static)
   * manager.nudgeSelectedLayouts(0, -1, 1, 10);
   * // Shift+ArrowUp: 위로 10mm (absolute), 위로 1라인 (static)
   * manager.nudgeSelectedLayouts(0, -1, 1, 10);
   * ```
   */
  nudgeSelectedLayouts(
    directionX: number,
    directionY: number,
    deltaMm: number,
    shiftDeltaMm: number,
    shiftKey: boolean,
  ): void {
    const targets = this.getTopLevelDragTargets();
    if (targets.length === 0) return;

    const mm = shiftKey ? shiftDeltaMm : deltaMm;

    for (const box of targets) {
      const prevLeft = box.left;
      const prevTop = box.top;

      if (box.position === 'absolute') {
        const parentModel = box.parentModel;
        const parentW = box.inheritStyle?.parentWidth ?? 0;
        const parentH = parentModel ? parentModel.contentHeight : (box.inheritStyle?.parentHeight ?? 0);
        const maxLeft = Math.max(0, parentW - box.width);
        const maxTop = Math.max(0, parentH - box.height);
        box.left = Math.max(0, Math.min(maxLeft, prevLeft + directionX * mm));
        box.top = Math.max(0, Math.min(maxTop, prevTop + directionY * mm));
      } else {
        const parentModel = box.parentModel;
        if (!parentModel) continue;
        const { columnCount } = parentModel;
        const editableTextHeight = parentModel.editableTextHeight;
        const lineHeight = parentModel.lineHeight;
        const maxTop = Math.max(0, Math.floor(editableTextHeight / lineHeight) - box.height);
        const newLeft = Math.max(0, Math.min(columnCount - box.width, prevLeft + directionX));
        const newTop = Math.max(0, Math.min(maxTop, prevTop + directionY));
        box.left = newLeft;
        box.top = newTop;
      }

      if (box.left !== prevLeft || box.top !== prevTop) {
        this._dispatchLayoutMove(box, prevLeft, prevTop, box.left, box.top, false);
      }
    }
  }

  /**
   * 주어진 레이아웃 요소 목록에서 중첩 관계의 하위 요소를 제거하고
   * 최상위 요소만 필터링한다.
   * `edit-manager-introspect.ts`의 `filterTopLevelLayouts` 모듈 함수에 위임한다.
   *
   * @param elements - 필터링할 레이아웃 요소 목록
   * @returns 중첩 하위 요소가 제거된 LayoutBoxElement 배열.
   */
  private _filterTopLevelLayouts(elements: LayoutElement[]): LayoutBoxElement[] {
    return filterTopLevelLayouts(elements);
  }

  /**
   * 드래그 이동을 시작한다.
   *
   * 선택된 요소들 중에서 중첩 관계를 필터링하여 최상위 요소만 이동 대상으로 설정한다.
   * 각 이동 대상의 시작 위치(left, top)를 기록하여 드래그 중 상대적 이동에 사용한다.
   *
   * @internal
   */
  _startLayoutDrag(): void {
    this._isLayoutDragging = true;
    this._dragTargets = this.getTopLevelDragTargets();
    this._dragStartPositions.clear();
    for (const target of this._dragTargets) {
      this._dragStartPositions.set(target, { left: target.left, top: target.top });
    }
  }

  /**
   * 드래그 이동을 종료하고 내부 상태를 초기화한다.
   * @internal
   */
  _endLayoutDrag(): void {
    this._isLayoutDragging = false;
    this._dragTargets = [];
    this._dragStartPositions.clear();
  }

  /**
   * 레이아웃 크기 조정을 시작한다.
   * @internal
   */
  _startLayoutResize(): void {
    this._isLayoutResizing = true;
  }

  /**
   * 레이아웃 크기 조정을 종료하고 내부 상태를 초기화한다.
   * @internal
   */
  _endLayoutResize(): void {
    this._isLayoutResizing = false;
  }

  /**
   * 현재 레이아웃 드래그 이동 중인지 반환한다.
   * @internal
   */
  _isDraggingLayout(): boolean {
    return this._isLayoutDragging;
  }

  /**
   * 현재 레이아웃 크기 조정 중인지 반환한다.
   * @internal
   */
  _isResizingLayout(): boolean {
    return this._isLayoutResizing;
  }

  /**
   * 현재 삽입 드래그를 진행 중인지 반환한다.
   * @internal
   */
  _isInsertDragging(): boolean {
    return this._insertController?.isDragging ?? false;
  }

  /**
   * 현재 드래그 중인 이동 대상 요소들을 반환한다.
   * @internal
   */
  _getDragTargets(): LayoutBoxElement[] {
    return this._dragTargets;
  }

  /**
   * 지정된 이동 대상 요소의 드래그 시작 위치를 반환한다.
   *
   * @param element - 시작 위치를 조회할 요소
   * @returns 시작 위치 객체 `{ left, top }`. 요소가 드래그 대상이 아니면 `undefined`.
   * @internal
   */
  _getDragStartPosition(element: LayoutBoxElement): { left: number; top: number } | undefined {
    return this._dragStartPositions.get(element);
  }

  /**
   * 레이아웃 요소가 DOM에서 제거될 때 선택에서 해제한다.
   * @internal
   */
  _unregisterLayout(element: LayoutElement): void {
    const idx = this._selectedLayouts.indexOf(element);
    if (idx >= 0) {
      const previousLayouts = [...this._selectedLayouts];
      this._selectedLayouts.splice(idx, 1);
      element.removeAttribute('selected');
      element.removeAttribute('text-focused');
      this._dispatchLayoutSelection(previousLayouts);
    }
  }

  /**
   * 서브트리 detach 시 서브트리 내부의 잔류 선택·이미지 포커스를 정리한다.
   *
   * `_unregisterLayout()`이 detach된 요소 자체만 선택 해제하는 반면, 이 메서드는
   * 서브트리 전체를 스위프한다. 가상화의 페이지 단위 장기 detach에서, 선택된 자식
   * 박스를 포함한 페이지가 통째로 분리될 때 자식 선택이 `_selectedLayouts`에
   * stale로 남는 것(G3)을 방지한다. 텍스트 포커스는 자식 문단의 컨트롤러
   * destroy → `_unregister()` 경로에서 이미 정리되므로 여기서 다루지 않는다.
   *
   * data setter reconcile churn(reorder)에서는 fast path 가드로 무비용 복귀한다.
   *
   * @param root - detach된 서브트리의 루트 요소 (페이지 박스 등)
   * @internal
   */
  _unregisterLayoutSubtree(root: Element): void {
    if (this._selectedLayouts.length === 0 && !this._focusedImage && !this._imageEditMode) return;

    const inSubtree = (el: Element | null): boolean =>
      !!el && (el === root || root.contains(el));

    const previousLayouts = [...this._selectedLayouts];
    const kept = previousLayouts.filter(el => !inSubtree(el));
    if (kept.length !== previousLayouts.length) {
      for (const el of previousLayouts) {
        if (!kept.includes(el)) {
          el.removeAttribute('selected');
          el.removeAttribute('text-focused');
        }
      }
      this._selectedLayouts = kept;
      this._dispatchLayoutSelection(previousLayouts);
    }

    const focusedImage = this._focusedImage;
    if (focusedImage && inSubtree(focusedImage)) {
      // blurImage()는 포커스만 해제하고 모드 플래그는 유지하므로, detach된
      // 이미지를 가리키는 모드가 잔류하지 않도록 모드도 함께 종료한다.
      // imageEditMode setter가 modeChange를 디스패치한다.
      this.blurImage();
      this.imageEditMode = false;
    }
  }

  /**
   * 레이아웃 요소의 이동 완료/취소 이벤트를 발생시킨다.
   *
   * reparent 모드에서 부모가 변경된 경우 `newContainer`와 `previousContainer`를 전달한다.
   * 일반 move 모드에서는 두 필드 모두 `undefined`이다.
   * @internal
   */
  _dispatchLayoutMove(
    element: LayoutElement,
    previousLeft: number,
    previousTop: number,
    left: number,
    top: number,
    canceled: boolean,
    newContainer?: HTMLElement,
    previousContainer?: HTMLElement,
  ): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('layoutMove');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'layoutMove',
            paragraph: null as unknown as LayoutParagraphElement,
            controller: null,
            layoutElement: element,
            previousLeft,
            previousTop,
            left,
            top,
            canceled,
            newContainer,
            previousContainer,
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 레이아웃 요소의 크기 조정 완료/취소 이벤트를 발생시킨다.
   * @internal
   */
  _dispatchLayoutResize(
    element: LayoutElement,
    previousLeft: number,
    previousTop: number,
    previousWidth: number,
    previousHeight: number,
    left: number,
    top: number,
    width: number,
    height: number,
    canceled: boolean,
  ): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('layoutResize');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'layoutResize',
            paragraph: null as unknown as LayoutParagraphElement,
            controller: null,
            layoutElement: element,
            previousLeft,
            previousTop,
            previousWidth,
            previousHeight,
            left,
            top,
            width,
            height,
            canceled,
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 이미지 위치 이동 완료/취소 이벤트를 발생시킨다.
   *
   * @param image - 이동된 이미지 요소
   * @param previous - 이동 전 x/y (mm)
   * @param current - 이동 후 x/y (mm)
   * @param canceled - ESC 취소 여부
   * @internal
   */
  _dispatchImageMove(
    image: LayoutImageElement,
    previous: { x: number; y: number },
    current: { x: number; y: number },
    canceled: boolean,
  ): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('imageMove');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'imageMove',
            paragraph: null as unknown as LayoutParagraphElement,
            controller: null,
            imageDetail: {
              image,
              previousX: previous.x,
              previousY: previous.y,
              x: current.x,
              y: current.y,
              canceled,
            },
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 이미지 크기 조절 완료 이벤트를 발생시킨다.
   *
   * @param image - 크기가 조절된 이미지 요소
   * @param previous - 조절 전 width/height (mm)
   * @param current - 조절 후 width/height (mm)
   * @internal
   */
  _dispatchImageResize(
    image: LayoutImageElement,
    previous: { width: number; height: number },
    current: { width: number; height: number },
  ): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('imageResize');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'imageResize',
            paragraph: null as unknown as LayoutParagraphElement,
            controller: null,
            imageDetail: {
              image,
              previousWidth: previous.width,
              previousHeight: previous.height,
              width: current.width,
              height: current.height,
            },
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 이미지 속성 변경 이벤트를 발생시킨다.
   *
   * @param detail - 변경 상세 정보
   * @internal
   */
  _dispatchImagePropertyChange(detail: ImagePropertyChangeEventDetail): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('imagePropertyChange');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'imagePropertyChange',
            paragraph: null as unknown as LayoutParagraphElement,
            controller: null,
            imagePropertyDetail: detail,
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  private _resolveLayoutElement(target: LayoutElement | string): LayoutElement | null {
    if (typeof target === 'string') {
      const element = this._pageEl.querySelector('#' + CSS.escape(target));
      if (element instanceof LayoutBoxElement) {
        return element;
      }
      return null;
    }
    return target;
  }

  /**
   * 레이아웃 요소 추가 이벤트를 발생시킨다.
   * 삽입 모드, reparent, 프로그래밍 방식 모두 포함한다.
   * @internal
   */
  _dispatchLayoutAdd(detail: LayoutAddEventDetail): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('layoutAdd');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'layoutAdd',
            paragraph: null as unknown as LayoutParagraphElement,
            controller: null,
            layoutAddDetail: detail,
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 레이아웃 요소 제거 이벤트를 발생시킨다.
   * reparent 시 이전 컨테이너에서 제거, 프로그래밍 방식 제거 모두 포함한다.
   * @internal
   */
  _dispatchLayoutRemove(detail: LayoutRemoveEventDetail): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('layoutRemove');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'layoutRemove',
            paragraph: null as unknown as LayoutParagraphElement,
            controller: null,
            layoutRemoveDetail: detail,
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * Box 속성(role, groupMember, priority) 변경 이벤트를 발생시킨다.
   * 프로그래밍 방식으로 속성이 변경될 때 호출된다.
   * @internal
   */
  _dispatchBoxPropertyChange(detail: BoxPropertyChangeEventDetail): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('boxPropertyChange');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'boxPropertyChange',
            paragraph: null as unknown as LayoutParagraphElement,
            controller: null,
            boxPropertyDetail: detail,
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  private _dispatchLayoutSelection(previousLayouts: LayoutElement[]): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('layoutSelectionChange');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'layoutSelectionChange',
            paragraph: null as unknown as LayoutParagraphElement,
            controller: null,
            selectedLayouts: [...this._selectedLayouts],
            previousLayouts,
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 컨텍스트 메뉴 이벤트를 디스패치한다.
   *
   * @param detail - 컨텍스트 메뉴 이벤트 상세 정보
   * @internal
   */
  _dispatchContextMenu(detail: ContextMenuEventDetail): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('contextMenu');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'contextMenu',
            paragraph: null as unknown as LayoutParagraphElement,
            controller: null,
            contextMenuDetail: detail,
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 셀 블록 선택 변경 이벤트를 디스패치한다.
   *
   * `TableKeyboardController._updateSelection`이 셀 블록(mode/anchor/focus)을
   * 변경한 직후 호출한다. 기존 `layoutSelectionChange`와는 독립적으로 동작하며,
   * 셀 블록 메타데이터와 실제 선택된 TD 요소 배열을 전달한다.
   *
   * @param detail - 셀 블록 선택 변경 상세 정보
   * @internal
   */
  _dispatchCellSelectionChange(detail: TableCellSelectionChangeDetail): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('cellSelectionChange');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'cellSelectionChange',
            paragraph: null as unknown as LayoutParagraphElement,
            controller: null,
            cellSelectionDetail: detail,
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 이벤트를 발생시킨다.
   */
  private _dispatch(
    type: EditManagerEventType,
    controller: TextEditController | null,
    previousParagraph?: LayoutParagraphElement | null,
    previousController?: TextEditController | null,
  ): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get(type);
    if (!listeners || listeners.size === 0) return;

    const event: EditManagerEvent = {
      type,
      paragraph: controller ? controller['_paragraph'] as LayoutParagraphElement : null as unknown as LayoutParagraphElement,
      controller,
      previousParagraph: previousParagraph ?? undefined,
      previousController: previousController ?? undefined,
    };
    if (type === 'styleChange' && controller) {
      event.style = controller.currentStyle;
      event.pendingStyle = controller.pendingNextStyle;
    }

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  // ─── Place Gun ───────────────────────────────────────────────

  /**
   * 현재 Place Gun에 장전된 항목 리스트를 반환한다.
   *
   * 리스트의 맨 앞(index 0)이 "다음으로 쏠 항목"이다.
   * 반환되는 배열은 내부 배열의 얕은 복사이므로 안전하게 수정할 수 있다.
   *
   * @returns 장전된 항목 배열 (얕은 복사)
   *
   * @example
   * ```ts
   * const items = manager.placeGunItems;
   * if (items.length > 0) {
   *   console.log('다음 항목:', items[0]?.title);
   * }
   * ```
   */
  get placeGunItems(): PlaceGunItem[] {
    return [...this._placeGunItems];
  }

  /**
   * Place Gun이 일시정지 상태인지 반환한다.
   *
   * `true`이면 장전된 항목이 있어도 클릭 배치가 동작하지 않고
   * 커서도 기본 상태로 유지된다.
   *
   * @returns 일시정지 여부
   */
  get placeGunPaused(): boolean {
    return this._placeGunPaused;
  }

  /**
   * Place Gun이 활성 상태인지 반환한다.
   *
   * 활성 = 항목이 1개 이상 장전되어 있고 일시정지되지 않음.
   * 활성 상태에서만 문서 클릭 시 항목이 배치된다.
   *
   * @returns 활성 여부
   */
  get placeGunActive(): boolean {
    return this._placeGunItems.length > 0 && !this._placeGunPaused;
  }

  /**
   * Place Gun에 항목들을 장전한다.
   *
   * 기존에 장전된 항목은 모두 교체된다. 항목이 1개 이상이면 자동으로
   * PlaceGunController가 생성되어 문서 클릭 리스너가 활성화된다.
   *
   * @param items - 장전할 항목 배열. 빈 배열이면 `unloadPlaceGun()`과 동일.
   *
   * @example
   * ```ts
   * manager.loadPlaceGun([
   *   { contentType: 'text', title: '기사1', sourceId: 'a1', content: '내용...' },
   *   { contentType: 'image', title: '사진1', sourceId: 'i1', content: '/img/1.png' },
   * ]);
   * ```
   */
  loadPlaceGun(items: readonly PlaceGunItem[]): void {
    // 회전 박스 v1 가드 (BOX_ROTATION.md §6.2): placegun 발사의 컨테이너
    // 선택/클램프는 축정렬 좌표계를 전제하므로 회전된 박스가 선택되어 있으면
    // 장전을 거부한다 (v1 진입 차단).
    if (this._selectedLayouts.some(isRotatedBox)) return;
    this._placeGunItems = [...items];
    this._placeGunPaused = false;
    this._syncPlaceGunController();
    this._dispatchPlaceGunChange();
  }

  /**
   * Place Gun에 장전된 모든 항목을 비운다.
   *
   * 일시정지 상태도 해제되고 PlaceGunController가 제거된다.
   */
  unloadPlaceGun(): void {
    if (this._placeGunItems.length === 0 && !this._placeGunPaused && !this._placeGunController) return;
    this._placeGunItems = [];
    this._placeGunPaused = false;
    this._syncPlaceGunController();
    this._dispatchPlaceGunChange();
  }

  /**
   * 특정 인덱스의 항목을 제거한다.
   *
   * @param index - 제거할 항목의 0-based 인덱스
   * @throws {RangeError} index가 범위를 벗어나면
   */
  removePlaceGunItem(index: number): void {
    if (index < 0 || index >= this._placeGunItems.length) {
      throw new RangeError(`EditManager.removePlaceGunItem: index ${index}가 범위를 벗어났습니다 (길이: ${this._placeGunItems.length}).`);
    }
    this._placeGunItems.splice(index, 1);
    this._syncPlaceGunController();
    this._dispatchPlaceGunChange();
  }

  /**
   * 항목의 순서를 변경한다.
   *
   * `from` 인덱스의 항목을 `to` 인덱스로 이동한다.
   * 맨 위(0)로 옮기면 다음으로 쏠 항목이 된다.
   *
   * @param from - 이동할 항목의 현재 인덱스
   * @param to - 항목의 새 인덱스
   * @throws {RangeError} from 또는 to가 범위를 벗어나면
   *
   * @example
   * ```ts
   * // 3번째 항목을 맨 위로
   * manager.reorderPlaceGunItems(2, 0);
   * ```
   */
  reorderPlaceGunItems(from: number, to: number): void {
    const len = this._placeGunItems.length;
    if (from < 0 || from >= len) {
      throw new RangeError(`EditManager.reorderPlaceGunItems: from ${from}가 범위를 벗어났습니다 (길이: ${len}).`);
    }
    if (to < 0 || to >= len) {
      throw new RangeError(`EditManager.reorderPlaceGunItems: to ${to}가 범위를 벗어났습니다 (길이: ${len}).`);
    }
    if (from === to) return;
    const [item] = this._placeGunItems.splice(from, 1);
    this._placeGunItems.splice(to, 0, item);
    this._dispatchPlaceGunChange();
  }

  /**
   * Place Gun 일시정지 상태를 설정한다.
   *
   * `true`로 설정하면 장전된 항목이 있어도 클릭 배치가 동작하지 않고
   * 커서가 기본 상태로 복원된다. `false`면 다시 배치 가능 상태가 된다.
   *
   * @param paused - 일시정지 여부
   */
  setPlaceGunPaused(paused: boolean): void {
    if (this._placeGunPaused === paused) return;
    this._placeGunPaused = paused;
    this._syncPlaceGunController();
    this._dispatchPlaceGunChange();
  }

  /**
   * 맨 위 항목을 소비하고 반환한다.
   *
   * PlaceGunController가 클릭 배치를 완료한 후 호출된다.
   * 항목이 제거되고 리스트가 갱신되며, 리스트가 비면 컨트롤러가 자동
   * 비활성화된다.
   *
   * @returns 소비된 항목. 장전된 항목이 없거나 일시정지 상태면 `null`.
   * @internal
   */
  _consumePlaceGunItem(): PlaceGunItem | null {
    if (!this.placeGunActive) return null;
    const [item, ...rest] = this._placeGunItems;
    this._placeGunItems = rest;
    this._syncPlaceGunController();
    this._dispatchPlaceGunChange();
    return item ?? null;
  }

  /**
   * 현재 장전/일시정지 상태에 따라 PlaceGunController를 동기화한다.
   *
   * `placeGunActive`가 true면 컨트롤러를 생성/활성화하고,
   * false면 컨트롤러를 비활성화한다.
   */
  private _syncPlaceGunController(): void {
    if (this.placeGunActive) {
      if (!this._placeGunController) {
        this._placeGunController = new PlaceGunController(this);
      }
      this._placeGunController.attach();
    } else {
      if (this._placeGunController) {
        this._placeGunController.detach();
      }
    }
  }

  /**
   * `placeGunChange` 이벤트를 발생시킨다.
   */
  private _dispatchPlaceGunChange(): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('placeGunChange');
    if (!listeners || listeners.size === 0) return;

    const detail: PlaceGunChangeEventDetail = {
      items: [...this._placeGunItems],
      paused: this._placeGunPaused,
    };

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'placeGunChange',
            paragraph: null as unknown as LayoutParagraphElement,
            controller: null,
            placeGunDetail: detail,
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * `placeGunBefore` 이벤트를 발생시킨다.
   * PlaceGunController가 항목을 주입하기 직전에 호출한다.
   *
   * @param item - 주입할 Place Gun 항목
   * @param box - 주입 대상 box 요소
   * @internal
   */
  _dispatchPlaceGunBefore(item: PlaceGunItem, box: HTMLElement): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('placeGunBefore');
    if (!listeners || listeners.size === 0) return;

    const detail: PlaceGunBeforeEventDetail = { item, box };

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'placeGunBefore',
            paragraph: null as unknown as LayoutParagraphElement,
            controller: null,
            placeGunBeforeDetail: detail,
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * `placeGunAfter` 이벤트를 발생시킨다.
   * PlaceGunController가 항목 주입을 완료한 직후에 호출한다.
   *
   * @param item - 주입된 Place Gun 항목
   * @param box - 주입 대상 box 요소
   * @param success - 주입 성공 여부
   * @internal
   */
  _dispatchPlaceGunAfter(item: PlaceGunItem, box: HTMLElement, success: boolean): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('placeGunAfter');
    if (!listeners || listeners.size === 0) return;

    const detail: PlaceGunAfterEventDetail = { item, box, success };

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'placeGunAfter',
            paragraph: null as unknown as LayoutParagraphElement,
            controller: null,
            placeGunAfterDetail: detail,
          });
        } catch (e) {
          console.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * Tab/Shift+Tab 키로 편집 가능한 요소 사이를 순환 이동한다.
   *
   * 현재 편집 모드에 따라 동작 대상이 결정된다:
   * - **텍스트 편집 모드** (`textEditMode === true`): 문서 내 편집 가능한
   *   모든 `LayoutParagraphElement`를 zIndex 오름차순으로 평탄화한 뒤,
   *   현재 포커스된 단락의 다음/이전 단락으로 포커스를 이동한다.
   *   `focusParagraph()`를 호출해 `editableText` 활성화, 부모 box 자동 선택,
   *   `focusChange` 이벤트 발생을 한 번에 수행한다.
   * - **레이아웃 편집 모드** (그 외): 문서 내 선택 가능한 모든 `LayoutBoxElement`를
   *   zIndex 오름차순으로 평탄화한 뒤, 현재 선택된 마지막 box의 다음/이전 box로
   *   단일 선택을 이동한다. `selectLayout()`을 호출해 기존 선택을 모두 해제하고
   *   대상만 선택하며 `layoutSelectionChange` 이벤트를 발생시킨다.
   *   Tab은 항상 단일 선택이므로 `_setMultiSelect(true)`를 호출하지 않는다.
   *
   * 인쇄 모드 또는 삽입 모드에서는 동작하지 않고 `false`를 반환한다.
   * 후보가 하나도 없으면 `false`를 반환한다.
   *
   * @param shiftKey - `true`면 Shift+Tab (역방향), `false`면 Tab (순방향)
   * @returns 이동 성공 여부. 가드 조건 미충족 또는 후보 없음 시 `false`
   */
  navigateByTab(shiftKey: boolean): boolean {
    // 삽입 모드에서는 Tab 동작을 수행하지 않는다.
    if (this._insertMode !== null) return false;

    const isTextMode = this._textEditMode;
    const isImageMode = this._imageEditMode;

    let clearedCellSelection = false;
    for (const t of (this._pageEl as HTMLElement).querySelectorAll('x-layout-table')) {
      const kc = (t as unknown as { keyboardController?: { selection: TableCellSelection | null } }).keyboardController;
      if (kc?.selection) {
        kc.selection = null;
        (t as unknown as { _renderSelectionOverlay: (sel: null) => void })._renderSelectionOverlay(null);
        clearedCellSelection = true;
      }
    }
    if (clearedCellSelection) {
      this._dispatchCellSelectionChange({
        selection: null,
        selectedCells: [],
        source: 'keyboard',
      });
    }

    if (isImageMode) {
      // 이미지 편집 모드: 편집 가능한 이미지를 순회하며 포커스를 이동한다.
      const candidates: LayoutImageElement[] = [];
      this._flattenImages(this._pageEl as unknown as LayoutElement, candidates);
      if (candidates.length === 0) return false;

      const current = this._focusedImage;
      const currentIdx = current ? candidates.indexOf(current) : -1;

      const nextIdx = shiftKey
        ? (currentIdx <= 0 ? candidates.length - 1 : currentIdx - 1)
        : (currentIdx < 0 ? 0 : (currentIdx + 1) % candidates.length);

      this.focusImage(candidates[nextIdx]);
      return true;
    }

    if (isTextMode) {
      const current = this.focusedParagraph;
      if (current) {
        const td = current.closest('x-layout-td') as LayoutTableCellElement | null;
        if (td) {
          const table = td.closest('x-layout-table') as LayoutTableElement | null;
          const kc = table?.keyboardController;
          if (table && kc && kc.handleTab(shiftKey)) {
            return true;
          }
        }
      }

      const candidates: LayoutParagraphElement[] = [];
      this._flattenParagraphs(this._pageEl as unknown as LayoutElement, candidates);
      if (candidates.length === 0) return false;

      const currentIdx = current ? candidates.indexOf(current) : -1;

      const nextIdx = shiftKey
        ? (currentIdx <= 0 ? candidates.length - 1 : currentIdx - 1)
        : (currentIdx < 0 ? 0 : (currentIdx + 1) % candidates.length);

      const nextPara = candidates[nextIdx];
      // 스레드 프레임의 Tab 이관 커서 (결함 E): 컨트롤러가 처음 만들어지는
      // 프레임의 기본 커서는 0이지만, 스레드 프레임의 0은 자기 coverage
      // [contentFrom, ...) 밖 체인 시작점이다 — 그대로 타이핑하면 (a) 삽입이
      // 체인 0 시작 위치에 씌워지고 (b) 커서가 자기 범위 밖 상태로 커밋 흐름의
      // 이관을 유발 — 사용자 보고 "Tab으로 다음 문단에 가서 타이핑을 쭉 하면
      // 커서가 첫 스레드로 넘어감" (실측: vpage-0 커서 500 → Tab → vpage-1
      // 커서 0). Tab 이관은 스레드 프레임의 커서를 자기 coverage 시작
      // (contentFrom)으로 지정한다 — 비-스레드는 기존 동작(커서 지정 없음).
      const nextModel = nextPara.model;
      const nextOffset = nextModel?.isThreadFrame ? (nextModel.contentFrom ?? 0) : undefined;
      if (nextOffset !== undefined) {
        this.focusParagraph(nextPara, { cursorOffset: nextOffset });
      } else {
        this.focusParagraph(nextPara);
      }
      return true;
    } else {
      // 레이아웃 편집 모드: 선택 가능한 box 평탄화 (위와 동일한 캐스트 사유).
      // 빈 셀(TD 자체)도 후보에 포함된다 — _flattenTableBoxes가 TD를 넣는다.
      const candidates: LayoutElement[] = [];
      this._flattenBoxes(this._pageEl as unknown as LayoutElement, candidates);
      if (candidates.length === 0) return false;

      const current = this._selectedLayouts.length > 0
        ? this._selectedLayouts[this._selectedLayouts.length - 1]
        : null;
      const currentIdx = current ? candidates.indexOf(current) : -1;

      const nextIdx = shiftKey
        ? (currentIdx <= 0 ? candidates.length - 1 : currentIdx - 1)
        : (currentIdx < 0 ? 0 : (currentIdx + 1) % candidates.length);

      // Tab은 항상 단일 선택 — _setMultiSelect(true) 호출 없이 selectLayout만 호출.
      this.selectLayout(candidates[nextIdx]);
      return true;
    }
  }

  /**
   * 형제 요소들을 zIndex 오름차순으로 안정 정렬한다.
   *
   * `box.zIndex` getter를 사용하여 role override(ad=91000, header=91001)가
   * 정렬 순서에 반영되도록 한다. 동일한 zIndex를 가진 요소는 원래 순서를 유지한다.
   * (ECMAScript 2019 이후 `Array.prototype.sort`는 안정 정렬을 보장한다.)
   *
   * @param items - 정렬할 형제 요소 배열 (box/paragraph/image/table 혼합 가능)
   * @returns zIndex 오름차순으로 정렬된 새 배열 (원본 불변)
   */
  private _sortSiblings<T extends { zIndex: number }>(items: readonly T[]): T[] {
    return [...items].sort((a, b) => a.zIndex - b.zIndex);
  }

  /**
   * 컨테이너 하위의 모든 선택 가능한 box와 빈 셀 TD를 평탄화하여 수집한다.
   *
   * Pre-order DFS로 순회하며, 각 컨테이너의 자식을 `_sortSiblings`로 zIndex 정렬한다.
   * - `LayoutBoxElement`이고 `isBoxSelectable` 통과 시 result에 추가.
   *   단, 부모 box가 lock 상태가 아니면 자식으로 재귀 (lock은 조상 lock을 통해
   *   `isBoxSelectable`/`isBoxEditable`이 자동으로 차단하므로, lock된 box의
   *   자식도 `isBoxSelectable`에서 걸러짐).
   * - `LayoutTableElement` → `_flattenTableBoxes`로 위임.
   * - `LayoutParagraphElement`, `LayoutImageElement` → 건너뜀.
   *
   * @param container - 순회할 컨테이너 (document 또는 box)
   * @param result - 수집 결과를 누적할 배열
   */
  private _flattenBoxes(container: LayoutElement | FlattenContainer, result: LayoutElement[]): void {
    const sorted = this._sortSiblings(container.items);
    for (const child of sorted) {
      if (child instanceof LayoutBoxElement) {
        if (this.isBoxSelectable(child)) {
          result.push(child);
        }
        // lock 여부와 무관하게 자식으로 재귀 — 자식이 선택 가능하면 수집해야 함.
        // 단, lock된 box의 자식은 isBoxSelectable이 조상 lock을 검사하므로 자동 제외됨.
        this._flattenBoxes(child, result);
      } else if (child instanceof LayoutTableElement) {
        this._flattenTableBoxes(child, result);
      } else if (child.localName === 'x-layout-page' || child.localName === 'x-layout-document') {
        this._flattenBoxes(child as unknown as FlattenContainer, result);
      }
    }
  }

  /**
   * 컨테이너 하위의 모든 편집 가능한 paragraph를 평탄화하여 수집한다.
   *
   * Pre-order DFS로 순회하며, 각 컨테이너의 자식을 `_sortSiblings`로 zIndex 정렬한다.
   * - `LayoutParagraphElement`이고 `isParagraphEditable` 통과 시 result에 추가.
   * - `LayoutBoxElement` → 자식으로 재귀 (하위에 paragraph가 있을 수 있음).
   * - `LayoutTableElement` → `_flattenTableParagraphs`로 위임.
   * - `LayoutImageElement` → 건너뜀.
   *
   * @param container - 순회할 컨테이너 (document 또는 box)
   * @param result - 수집 결과를 누적할 배열
   */
  private _flattenParagraphs(container: LayoutElement | FlattenContainer, result: LayoutParagraphElement[]): void {
    const sorted = this._sortSiblings(container.items);
    for (const child of sorted) {
      if (child instanceof LayoutParagraphElement) {
        if (this.isParagraphEditable(child)) {
          result.push(child);
        }
      } else if (child instanceof LayoutBoxElement) {
        this._flattenParagraphs(child, result);
      } else if (child instanceof LayoutTableElement) {
        this._flattenTableParagraphs(child, result);
      } else if (child.localName === 'x-layout-page' || child.localName === 'x-layout-document') {
        this._flattenParagraphs(child as unknown as FlattenContainer, result);
      }
    }
  }

  /**
   * 컨테이너 하위의 모든 편집 가능한 이미지를 평탄화하여 수집한다.
   *
   * `_flattenParagraphs`와 동일한 Pre-order DFS + zIndex 정렬 순회를 따른다.
   * Tab/Shift+Tab으로 이미지 편집 포커스를 순회할 때 사용된다.
   *
   * @param container - 순회할 컨테이너 (document 또는 box)
   * @param result - 수집 결과를 누적할 배열
   */
  private _flattenImages(container: LayoutElement | FlattenContainer, result: LayoutImageElement[]): void {
    const sorted = this._sortSiblings(container.items);
    for (const child of sorted) {
      if (child instanceof LayoutImageElement) {
        if (this.isImageEditable(child)) {
          result.push(child);
        }
      } else if (child instanceof LayoutBoxElement) {
        this._flattenImages(child, result);
      } else if (child instanceof LayoutTableElement) {
        this._flattenTableImages(child, result);
      } else if (child.localName === 'x-layout-page' || child.localName === 'x-layout-document') {
        this._flattenImages(child as unknown as FlattenContainer, result);
      }
    }
  }

  /**
   * 표 내부의 모든 편집 가능한 이미지를 평탄화하여 수집한다.
   *
   * `_flattenTableParagraphs`와 동일하게 `table.gridResolution`의 placements를
   * (gridRow, gridCol) 오름차순으로 정렬하여 각 셀 box 하위의 이미지를 수집한다.
   *
   * @param table - 순회할 표 요소
   * @param result - 수집 결과를 누적할 배열
   */
  private _flattenTableImages(table: LayoutTableElement, result: LayoutImageElement[]): void {
    const grid = table.gridResolution;
    if (!grid || grid.placements.length === 0) return;

    const sortedPlacements = [...grid.placements].sort(
      (a, b) => a.gridRow - b.gridRow || a.gridCol - b.gridCol,
    );

    for (const placement of sortedPlacements) {
      const td = this._findTdAt(table, placement.gridRow, placement.gridCol);
      if (!td) continue;
      const box = td.items[0];
      if (!box) continue;
      this._flattenImages(box, result);
    }
  }

  /**
   * 표 내부의 모든 선택 가능한 box와 빈 셀 TD를 평탄화하여 수집한다.
   *
   * `table.gridResolution`의 placements를 (gridRow, gridCol) 오름차순으로 정렬한 뒤,
   * 각 placement에 해당하는 TD를 찾아 첫 번째 box를 후보로 검사한다.
   * - box가 존재하고 `isBoxSelectable` 통과 시 result에 추가.
   * - box가 없는 빈 셀이면 TD 자체를 result에 추가한다. 빈 셀은 TD 자체가
   *   선택 대상이므로(클릭 시 `selectLayout(td)`), Tab 순환에서도 동일하게
   *   TD를 후보로 포함해야 빈 셀로 이동할 수 있다.
   * - `_flattenBoxes(box, result)` 호출로 box 하위의 모든 box를 수집한다.
   *   (중첩 box 및 중첩 table은 `_flattenBoxes`가 내부적으로 처리한다.)
   *
   * @example
   * // 2×2 표에서 (0,0)에만 box가 있는 경우 수집 순서:
   * // [(0,0)의 box, (0,1)의 TD, (1,0)의 TD, (1,1)의 TD]
   *
   * @param table - 순회할 표 요소
   * @param result - 수집 결과를 누적할 배열
   */
  private _flattenTableBoxes(table: LayoutTableElement, result: LayoutElement[]): void {
    const grid = table.gridResolution;
    if (!grid || grid.placements.length === 0) return;

    const sortedPlacements = [...grid.placements].sort(
      (a, b) => a.gridRow - b.gridRow || a.gridCol - b.gridCol,
    );

    for (const placement of sortedPlacements) {
      const td = this._findTdAt(table, placement.gridRow, placement.gridCol);
      if (!td) continue;
      const box = td.items[0];
      if (!box) {
        if (this.isBoxSelectable(td)) result.push(td);
        continue;
      }

      if (this.isBoxSelectable(box)) {
        result.push(box);
      }
      // _flattenBoxes already handles nested boxes AND nested tables (LayoutTableElement
      // children are dispatched to _flattenTableBoxes). No explicit nested-table loop needed.
      this._flattenBoxes(box, result);
    }
  }

  /**
   * 표 내부의 모든 편집 가능한 paragraph를 평탄화하여 수집한다.
   *
   * `table.gridResolution`의 placements를 (gridRow, gridCol) 오름차순으로 정렬한 뒤,
   * 각 placement에 해당하는 TD를 찾아 첫 번째 box의 하위 paragraph를 검사한다.
   * - `_flattenParagraphs(box, result)` 호출로 box 하위의 모든 paragraph를 수집한다.
   *   (중첩 box 및 중첩 table은 `_flattenParagraphs`가 내부적으로 처리한다.)
   *
   * @param table - 순회할 표 요소
   * @param result - 수집 결과를 누적할 배열
   */
  private _flattenTableParagraphs(table: LayoutTableElement, result: LayoutParagraphElement[]): void {
    const grid = table.gridResolution;
    if (!grid || grid.placements.length === 0) return;

    const sortedPlacements = [...grid.placements].sort(
      (a, b) => a.gridRow - b.gridRow || a.gridCol - b.gridCol,
    );

    for (const placement of sortedPlacements) {
      const td = this._findTdAt(table, placement.gridRow, placement.gridCol);
      if (!td) continue;
      const box = td.items[0];
      if (!box) continue;

      // _flattenParagraphs already collects paragraphs from box.items AND handles
      // nested boxes/tables. No explicit paragraph or nested-table loop needed.
      this._flattenParagraphs(box, result);
    }
  }

  /**
   * 표에서 지정된 (gridRow, gridCol) 좌표에 해당하는 TD를 찾는다.
   *
   * `table.items`는 TR 배열이며, 각 TR의 `items`는 TD 배열이다.
   * placement의 gridRow로 TR을 찾고, 해당 TR의 TD 중 cellLabels가
   * placement 좌표를 포함하는 TD를 반환한다.
   *
   * @param table - 검색할 표 요소
   * @param gridRow - placement의 시작 행 인덱스
   * @param gridCol - placement의 시작 열 인덱스
   * @returns 해당 좌표의 TD 요소, 찾지 못하면 null
   */
  private _findTdAt(table: LayoutTableElement, gridRow: number, gridCol: number): LayoutTableCellElement | null {
    const tr = table.items[gridRow];
    if (!tr) return null;
    const targetLabel = this._coordToLabel(gridRow, gridCol);
    for (const td of tr.items) {
      if (td.cellLabels.includes(targetLabel)) return td;
    }
    for (const td of tr.items) {
      if (td.cellLabel === targetLabel) return td;
    }
    // fallback: 첫 번째 TD (gridResolution과 DOM이 불일치하는 극단적 케이스)
    return tr.items[0] ?? null;
  }

  /**
   * (row, col) 좌표를 셀 라벨(A1, B2, ...)로 변환한다.
   *
   * @param row - 행 인덱스 (0부터)
   * @param col - 열 인덱스 (0부터)
   * @returns 셀 라벨 문자열
   */
  private _coordToLabel(row: number, col: number): string {
    let label = '';
    let n = row;
    do {
      label = String.fromCharCode(65 + (n % 26)) + label;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return `${label}${col + 1}`;
  }
}
