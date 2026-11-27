import { Z_INDEX_MAX_LAYOUT, Z_INDEX_ROLE_AD, Z_INDEX_ROLE_HEADER } from "@/constants";
import { FramePosition } from "@/types";
import { LayoutFrameElement } from "@/components/layout/frame.element";
import { LayoutTextFrameElement } from "@/components/layout/text-frame.element";
import { LayoutImageElement } from "@/components/layout/image.element";
import { LayoutPageElement } from "@/components/layout/page.element";
import { LayoutTableCellElement } from "@/components/layout/td.element";
import { LayoutTableElement } from "@/components/layout/table.element";
import { cloneFrameDataWithNewIds, clampStaticToContainer, clampAbsoluteToContainer, applyHostTransform, snapMmToGrid, mmToColumns, mmToColumnsCeil, clampLockupDelta } from "@/utils";
import { EditManager } from "./edit-manager";
import { TransientOverlay, inverseRotateDelta, rotateDelta, anchorDelta, staticLandingSizeMm, pageAtRowX, encodeSpanResizeRight, encodeSpanResizeLeft, encodeSpanDrop, encodeSpanCollapse, resolveCrossPage, declaredRenderRectOf, clampSpanMoveToRow, buildReparentedLockupDocument } from "@/engine";
import { resolveSpanDocHost, buildSpanRowContext, spanRowDocMeta, spanRowPagesData } from "./span-edit-context";
import type { SpanRowCtx } from "./span-edit-context";
import type { FrameEngine, AbsRect, ImageEngine, CrossPageSpanOverride, DocumentEngine } from "@/engine";
import type { FrameData } from "@/types/layout/frame.type";
import type { DocumentData } from "@/types";
import type { TableCellSelection, CellCoord } from "@/types";
import {
  SNAP_THRESHOLD_PX,
  snapAbsoluteMove,
  snapAbsoluteResize,
  snapRotatedAbsoluteResize,
} from "./snap-engine";
import { collectContainerSnapCandidates, getMountedPages, type ContainerSnapContext } from "./snap-context";

/**
 * Alt+드래그 복제 데이터에서 lockup 소속 정보를 재귀적으로 제거한다.
 *
 * 컨테이너 프레임을 복제하면 자손 프레임이 원본 lockup의 `lockupId`를 그대로
 * 물려받아 원본 묶음과 뒤섞인다. 복제본 트리의 모든 레벨에서 제거한다.
 *
 * @param frame - 복제할 프레임 데이터
 * @returns `lockupId`가 제거된 새 프레임 데이터
 * @throws 없음
 */
const stripLockupIds = (frame: FrameData): FrameData => {
  const rest: FrameData = { ...frame };
  delete rest.lockupId;
  if (Array.isArray(frame.children)) {
    rest.children = frame.children.map(stripLockupIds);
  }
  return rest;
};

/**
 * 드래그 이동 중 frame별 상태를 보관하는 인터페이스.
 *
 * `LayoutEditController`는 각 frame의 드래그 상태를 `Map<LayoutFrameElement, FrameDragState>`로 관리한다.
 * frame 인스턴스 자체는 드래그 상태를 보관하지 않는다 (이관 전 frame.element.ts의 private 필드를 대체).
 */
interface FrameDragState {
  /** 현재 드래그 중인지 여부 */
  isDragging: boolean;
  /** 드래그 임계값(3px)을 넘어 실제로 이동이 발생했는지 여부. 클릭과 드래그를 구분한다 */
  dragMoved: boolean;
  /**
   * mousedown 시점에 frame가 이미 선택되어 있었는지 여부.
   * mouseup 단순 클릭 분기에서 selectLayout 중복 호출을 막기 위한 플래그.
   * - `true`: mousedown에서 selectLayout을 호출하지 않았으므로 mouseup에서
   *   토글/축소 동작을 처리해야 한다.
   * - `false`: mousedown에서 selectLayout을 호출하여 frame를 선택했으므로
   *   mouseup에서 다시 호출하면 안 된다 (이벤트 중복).
   */
  wasSelectedOnMouseDown: boolean;
  /** mousedown 시 인식된 lockup id (lockup 단위 선택·드래그). */
  lockupUid?: string;
  /** mousedown에서 lockup 전체 선택으로 확장했는지 — mouseup 토글 중복 방지. */
  lockupSelectionChanged: boolean;
  /** 드래그 시작 시점의 마우스 X 좌표 (clientX) */
  startMouseX: number;
  /** 드래그 시작 시점의 마우스 Y 좌표 (clientY) */
  startMouseY: number;
  /** 드래그 시작 시점의 frame left 값 (static: 컬럼 인덱스, absolute: mm) */
  startLeft: number;
  /** 드래그 시작 시점의 frame top 값 (static: 라인 인덱스, absolute: mm) */
  startTop: number;
  /** 드래그 시작 시점의 원래 left 값. ESC 취소 시 복원에 사용 */
  originalLeft: number;
  /** 드래그 시작 시점의 원래 top 값. ESC 취소 시 복원에 사용 */
  originalTop: number;
  /** 드래그 시작 시점의 원래 width 값. ESC 취소 시 복원에 사용 */
  originalWidth: number;
  /** 드래그 시작 시점의 원래 height 값. ESC 취소 시 복원에 사용 */
  originalHeight: number;
  /** 드래그 시작 시점의 원래 position 모드. ESC 취소 시 복원에 사용 */
  originalPosition: FramePosition;
  /** rAF 콜백에서 사용하는 최신 마우스 X 좌표. 빠른 마우스 이동 시 정확한 위치를 추적 */
  lastClientX: number;
  /** rAF 콜백에서 사용하는 최신 마우스 Y 좌표. 빠른 마우스 이동 시 정확한 위치를 추적 */
  lastClientY: number;
  /** requestAnimationFrame ID. 중복 rAF 스케줄링을 방지하기 위해 null 체크 */
  rafId: number | null;
  /** 드래그 시작 시 미리 수집된 영향받는 단락 집합. 드래그 종료 시 일괄 재렌더링에 사용 */
  affectedTextFrames: Set<LayoutTextFrameElement> | null;
  /**
   * reparent 모드에서 부모 밖으로 나간 시점의 상태.
   * 부모 안에서는 frame.left/top으로 이동하고, 부모 밖으로 나가면
   * frame.left/top을 클램핑 위치로 고정하고 transform으로 추가 이동.
   * null이면 아직 부모 안에 있음.
   */
  reparentOutside: {
    /** 부모 밖 진입 시점의 마우스 clientX */
    mouseStartX: number;
    /** 부모 밖 진입 시점의 마우스 clientY */
    mouseStartY: number;
    /** 부모 밖 진입 시점의 frame left (클램핑된 위치) */
    left: number;
    /** 부모 밖 진입 시점의 frame top (클램핑된 위치) */
    top: number;
  } | null;
  /**
   * 최신 mousemove 이벤트의 Shift 키 누름 상태.
   * `true`이면 이동 시 주축(수평/수직) 제한, 리사이즈 시 비례 제한(코너 핸들)으로 동작한다.
   * rAF 콜백에서 읽기 위해 state에 보관한다.
   */
  shiftKey: boolean;
  /**
   * Shift 누름 중 이동 제한을 위한 고정 축. `null`이면 미결정.
   * 드래그 시작 후 유의미한 이동이 처음 감지된 시점에 한 번 결정되며,
   * 드래그 종료 시까지 유지된다 (사용자가 의도치 않게 축이 전환되는 현상 방지).
   */
  lockAxis: 'x' | 'y' | null;
  /**
   * 크로스페이지 드래그의 "sticky" 활성 상태.
   *
   * 일반 move 모드에서 커서가 frame 소속 페이지를 벗어나 다른 페이지 위에
   * 올라간 순간 `true`가 되고, frame 소속 페이지로 복귀할 때만 `false`로
   * 되돌아간다. 스프레드 사이의 거터(페이지가 없는 문서 배경)를 지나는 동안에는
   * 이 상태를 유지해, 드래그 모드가 크로스페이지 ⇄ 정상 move로 토글되며
   * 프레임 좌표·transform이 오염되는 결함을 방지한다.
   */
  crossPageActive: boolean;
  /**
   * 걸침 프레임 드래그 시작 시점의 화면 상자(viewport px). 스냅 프리뷰(B-18)가
   * 마우스 델타에 상관없이 시작 상자 기준으로 스냅 변위를 산출하는 데 쓴다.
   */
  spanStartRect: { left: number; top: number; width: number; height: number } | null;
  /** 드래그 시작 시점의 커밋된 스팬 오버라이드 — ESC 취소 시 이 값(스팬이면 그 기하, 비스팬이면 null)으로 복원. */
  spanStartOverride: CrossPageSpanOverride | null;
}

/**
 * 리사이즈 중 frame별 상태를 보관하는 인터페이스.
 *
 * `LayoutEditController`는 각 frame의 리사이즈 상태를 `Map<LayoutFrameElement, FrameResizeState>`로 관리한다.
 */
interface FrameResizeState {
  /** 현재 리사이즈 중인지 여부 */
  isResizing: boolean;
  /** 리사이즈 핸들 방향. null이면 비활성. 코너 핸들(nw/ne/sw/se)은 absolute frame만 지원. */
  handle: 'top' | 'bottom' | 'left' | 'right' | 'nw' | 'ne' | 'sw' | 'se' | null;
  /** 리사이즈 임계값(3px)을 넘어 실제로 크기 변경이 발생했는지 여부 */
  moved: boolean;
  /** 리사이즈 시작 시점의 마우스 X 좌표 (clientX) */
  startMouseX: number;
  /** 리사이즈 시작 시점의 마우스 Y 좌표 (clientY) */
  startMouseY: number;
  /** 리사이즈 시작 시점의 frame left 값 */
  startLeft: number;
  /** 리사이즈 시작 시점의 frame top 값 */
  startTop: number;
  /** 리사이즈 시작 시점의 frame width 값. ESC 취소 시 복원에 사용 */
  startWidth: number;
  /** 리사이즈 시작 시점의 frame height 값. ESC 취소 시 복원에 사용 */
  startHeight: number;
  /** rAF 콜백에서 사용하는 최신 마우스 X 좌표 */
  lastClientX: number;
  /** rAF 콜백에서 사용하는 최신 마우스 Y 좌표 */
  lastClientY: number;
  /** requestAnimationFrame ID */
  rafId: number | null;
  /** 리사이즈 시작 시 미리 수집된 영향받는 단락 집합 */
  affectedTextFrames: Set<LayoutTextFrameElement> | null;
  /**
   * 최신 mousemove 이벤트의 Shift 키 누름 상태.
   * `true`이면 코너 핸들 리사이즈 시 가로세로 비율을 유지(비례 제한)한다.
   * rAF 콜백에서 읽기 위해 state에 보관한다.
   */
  shiftKey: boolean;
  /** 리사이즈 시작 시점의 걸침 렌더 오버라이드 — 취소·단일 면 복귀 시 원복 기준. */
  spanStartOverride: CrossPageSpanOverride | null;
}

/**
 * `FrameDragState`의 기본값으로 채워진 인스턴스를 생성한다.
 *
 * @returns 모든 필드가 초기화된 `FrameDragState`
 */
function createDragState(): FrameDragState {
  return {
    isDragging: false,
    dragMoved: false,
    wasSelectedOnMouseDown: false,
    lockupSelectionChanged: false,
    startMouseX: 0,
    startMouseY: 0,
    startLeft: 0,
    startTop: 0,
    originalLeft: 0,
    originalTop: 0,
    originalWidth: 0,
    originalHeight: 0,
    originalPosition: 'static',
    lastClientX: 0,
    lastClientY: 0,
    rafId: null,
    affectedTextFrames: null,
    reparentOutside: null,
    shiftKey: false,
    lockAxis: null,
    crossPageActive: false,
    spanStartRect: null,
    spanStartOverride: null,
  };
}

/**
 * `FrameResizeState`의 기본값으로 채워진 인스턴스를 생성한다.
 *
 * @returns 모든 필드가 초기화된 `FrameResizeState`
 */
function createResizeState(): FrameResizeState {
  return {
    isResizing: false,
    handle: null,
    moved: false,
    startMouseX: 0,
    startMouseY: 0,
    startLeft: 0,
    startTop: 0,
    startWidth: 0,
    startHeight: 0,
    lastClientX: 0,
    lastClientY: 0,
    rafId: null,
    affectedTextFrames: null,
    shiftKey: false,
    spanStartOverride: null,
  };
}

/**
 * lockup 드래그 컨텍스트 — 앵커와 멤버 시작 위치.
 *
 * 앵커 lockup(`_activeLockupDrag`)과 혼합 선택의 전 lockup 유닛
 * (`_lockupDragUnits`)이 같은 형태를 공유한다. 이동은 항상 유니온 앵커 1회
 * 스냅 + 전 멤버 동일 델타 + 유니온 클램프로 수행된다.
 */
interface LockupDragContext {
  /** lockup id */
  uid: string;
  /** 유니온 스냅 기준이 되는 드래그 앵커 프레임 */
  anchor: LayoutFrameElement;
  /** lockup 멤버 프레임 (`memberIds` 순서) */
  members: LayoutFrameElement[];
  /** 멤버별 드래그 시작 위치 */
  startPositions: Map<LayoutFrameElement, { left: number; top: number }>;
  /** 드래그 시작 시점의 lockup 유니온 화면 상자 (viewport px) */
  unionStartRect: { left: number; top: number; width: number; height: number } | null;
}

/**
 * 레이아웃 편집 컨트롤러.
 *
 * `EditManager.layoutEditMode`가 활성화되면 문서 레벨에서 마우스 이벤트를 위임받아
 * 편집 가능한 frame의 **드래그 이동**, **리사이즈**, **선택**을 처리한다.
 *
 * ## 아키텍처
 *
 * 기존에는 각 `LayoutFrameElement` 인스턴스가 자체적으로 이벤트 리스너를 등록하고
 * 드래그/리사이즈 상태를 private 필드로 보관했다. 이 컨트롤러는 그 책임을
 * 문서 레벨의 단일 리스너로 중앙화한다.
 *
 * - **이벤트 위임**: `mousedown`과 `click`을 capture phase로 문서 요소(`LayoutPageElement`)에 등록한다.
 *   `composedPath()`를 통해 shadow DOM 내부의 frame까지 추적할 수 있다.
 * - **상태 분리**: 각 frame의 드래그/리사이즈 상태는 `Map<LayoutFrameElement, FrameDragState>` /
 *   `Map<LayoutFrameElement, FrameResizeState>`로 관리된다. frame 인스턴스 자체는 상태를 보관하지 않는다.
 * - **hover 처리**: hover는 frame 자체의 `mouseenter`/`mouseleave` 리스너로 유지된다
 *   (이벤트가 버블링되지 않으므로 위임이 불가능하기 때문).
 *
 * @example
 * ```ts
 * const manager = this._manager;
 * manager.setEditableRoles(['body', 'title']);
 * manager.layoutEditMode = true;
 * // → LayoutEditController가 attach()되어 편집 가능한 frame의 드래그/리사이즈를 처리
 * ```
 */
export class LayoutEditController {
  /** 이벤트 리스너가 등록되는 루트 요소 (문서 요소 `LayoutPageElement`) */
  private _document: HTMLElement;
  /** 이 컨트롤러가 속한 EditManager 인스턴스 */
  private _manager: EditManager;
  /** 컨트롤러 활성화 여부. `attach()`/`detach()`로 토글된다 */
  private _attached = false;

  /** frame별 드래그 상태 맵. 키는 frame 요소, 값은 해당 frame의 드래그 세션 상태 */
  private _dragStates = new Map<LayoutFrameElement, FrameDragState>();
  /** frame별 리사이즈 상태 맵. 키는 frame 요소, 값은 해당 frame의 리사이즈 세션 상태 */
  private _resizeStates = new Map<LayoutFrameElement, FrameResizeState>();

  /** 현재 드래그가 진행 중인 frame. `null`이면 드래그 중이 아니다 */
  private _activeDragFrame: LayoutFrameElement | null = null;

  /** 드래그/리사이즈 중 컨테이너별 스냅 후보 캐시 */
  private _snapContextCache = new Map<HTMLElement, ContainerSnapContext>();

  /** 직전에 발행한 걸침 드래그 관여 페이지 ID 목록 */
  private _lastDragSpanPageIds: string[] = [];

  /** lockup 단위 드래그 컨텍스트 (멤버 전원 동일 델타 — 앵커 1회 스냅). */
  private _activeLockupDrag: LockupDragContext | null = null;

  /**
   * 혼합 선택(lockup + 비멤버)에서 함께 이동하는 lockup 유닛 컨텍스트.
   *
   * 드래그 대상(최상위)에 전 멤버가 포함된 lockup만 담는다 — 앵커 lockup도
   * 포함되므로 `_activeLockupDrag`와 uid로 구분해 중복 이동을 막는다.
   */
  private _lockupDragUnits: LockupDragContext[] = [];
  /** 현재 리사이즈가 진행 중인 frame. `null`이면 리사이즈 중이 아니다 */
  private _activeResizeFrame: LayoutFrameElement | null = null;

  /**
   * 드래그 중 히트 테스트에서 제외된 frame과 원래 pointer-events 값.
   *
   * reparent/move 드래그에서 frame이 부모 밖으로 나와(transform으로 커서를
   * 따라감) 드롭 지점을 가리면 `elementsFromPoint` 스택에 타 페이지와 그
   * 컨테이너가 나타나지 않는다(스택에는 드래그 frame의 조상만 남는다).
   * **부모 밖 진입 시점에만** frame에 `pointer-events: none`(light DOM 자손에
   * 상속)을 걸어 드롭 지점 아래의 컨테이너가 히트 스택에 드러나게 한다.
   *
   * 드래그 시작 시점부터 걸면 안 된다 — mouseup/click의 브라우저 히트 테스트
   * 대상이 프레임이 아닌 페이지로 리타깃되어 클릭/더블클릭 기반 진입
   * (이미지/텍스트 편집 모드)이 사멸한다(실측: verify-image-edit-mode 회귀).
   */
  private _dragHitTestSuppressed: Array<[LayoutFrameElement, string]> = [];

  /** 크로스페이지 드래그 중 임시 오버레이를 보여주는 대상 페이지 (해제 상태면 null). */
  private _transientOverlayPage: LayoutPageElement | null = null;

  /** 크로스페이지 드래그 중 소비자 오버랩 문맥이 설정된 드래그 프레임들 (해제용). */
  private _transientConsumerFrames: LayoutFrameElement[] = [];

  /** transform 드래그 stale 제외 등록 대상 문서 엔진 (드래그 종료 시 해제용). */
  private _draggedDocEngine: DocumentEngine | null = null;

  /**
   * reparent 모드 드래그 중 현재 하이라이트된 컨테이너.
   * `null`이면 하이라이트 없음. 커서가 새 컨테이너로 이동하면 이전 하이라이트를 제거하고
   * 새 컨테이너에 `reparent-target` 속성을 설정한다.
   */
  private _reparentHighlightTarget: LayoutFrameElement | LayoutPageElement | LayoutTableCellElement | null = null;

  /**
   * @param doc - 이벤트 리스너가 등록될 루트 HTMLElement
   * @param manager - 이 컨트롤러가 속한 EditManager 인스턴스
   */
  constructor(doc: HTMLElement, manager: EditManager) {
    this._document = doc;
    this._manager = manager;
  }

  /**
   * 컨트롤러를 활성화하여 문서 레벨 이벤트 리스너를 등록한다.
   *
   * `mousedown`과 `click`을 capture phase(`true`)로 등록하여
   * frame의 shadow DOM 내부에서 발생한 이벤트도 먼저 가로챌 수 있도록 한다.
   * 이미 활성화된 경우(`_attached === true`) 중복 등록을 방지한다.
   */
  attach(): void {
    if (this._attached) return;
    this._attached = true;
    this._document.addEventListener('mousedown', this._onMouseDown, true);
  }

  /**
   * 컨트롤러를 비활성화하고 리스너를 제거한다.
   *
   * 진행 중인 드래그/리사이즈 세션을 모두 취소하고,
   * 등록된 document 레벨 이벤트 리스너를 해제한다.
   */
  detach(): void {
    if (!this._attached) return;
    this._attached = false;
    this._document.removeEventListener('mousedown', this._onMouseDown, true);
    this._cancelAllDrags();
  }

  /**
   * 컨트롤러를 완전히 파괴한다. `detach()`와 동일하다.
   */
  destroy(): void {
    this.detach();
  }

  // ─── Event Detection Helpers ──────────────────────────────────

  /**
   * 특정 frame가 레이아웃 편집 가능한지 판별한다.
   *
   * `EditManager.isFrameEditable()` 결과와 frame의 `editableLayout` 속성을
   * OR 연산하여 기존 API(`frame.editableLayout = true`)와 새 API(`layoutEditMode`)를
   * 모두 지원한다.
   *
   * @param frame - 판별할 frame 요소
   * @returns 편집 가능 여부
   */
  private _isFrameEditable(frame: LayoutFrameElement): boolean {
    const manager = this._manager;
    if (this._isFrameOrAncestorLocked(frame)) return false;
    if (this._isFrameOrAncestorHidden(frame)) return false;
    if (!this._isWithinEditableRoot(frame)) return false;
    return manager.isFrameEditable(frame) || frame.editableLayout;
  }

  /**
   * frame 자체 또는 조상 frame 중 숨김(`visible === false`)이 있는지 확인한다.
   *
   * stale `editableLayout` 속성이 true로 남아 Manager predicate를 우회하는
   * 경로를 차단한다 (docs/EDITING_LAYOUT.md §15).
   *
   * @param frame - 판정 대상 프레임
   * @returns 숨김이 있으면 true
   * @throws 없음
   */
  private _isFrameOrAncestorHidden(frame: LayoutFrameElement): boolean {
    // 표 셀(`<td>`) 경유 프레임을 놓치지 않도록 DOM 조상 체인 전체를 오른다 —
    // `frame.parentElement`만 따라가면 td에서 끊긴다 (docs/EDITING_LAYOUT.md §15, R-V2).
    let current: Element | null = frame;
    while (current) {
      if (current instanceof LayoutFrameElement && current.visible === false) return true;
      current = current.parentElement;
    }
    return false;
  }

  /**
   * 숨김 대상 서브트리에 걸린 진행 중 드래그/리사이즈를 취소한다.
   *
   * ESC 취소와 동일한 복구 경로(`_cancelAllDrags`)로 종료한다 — 사이드바
   * 토글이 이벤트 루프 안에서 발생할 때의 원자적 정리 (docs/EDITING_LAYOUT.md §15).
   *
   * @param frames - 표시 상태가 변경된 프레임 목록
   * @returns 없음
   * @throws 없음
   */
  cancelActiveGesturesInSubtrees(frames: readonly LayoutFrameElement[]): void {
    const active = this._activeDragFrame ?? this._activeResizeFrame;
    if (!active) return;
    const inSubtree = frames.some((frame) => frame === active || frame.contains(active));
    if (inSubtree) this._cancelAllDrags();
  }

  /**
   * frame 자체 또는 조상 frame 중 lock이 설정된 것이 있는지 확인한다.
   */
  private _isFrameOrAncestorLocked(frame: LayoutFrameElement): boolean {
    let current: LayoutFrameElement | null = frame;
    while (current) {
      if (current.lock) return true;
      current = current.parentElement instanceof LayoutFrameElement ? current.parentElement : null;
    }
    return false;
  }

  /**
   * frame가 편집 루트 내부에 있는지 확인한다.
   * 루트가 지정되지 않았거나 frame가 루트의 자손이면 true, 루트 자체이거나 외부이면 false.
   */
  private _isWithinEditableRoot(frame: LayoutFrameElement): boolean {
    const rootId = this._manager.editableRootId;
    if (rootId === null) return true;
    if (frame.id === rootId) return false;
    let current: Element | null = frame.parentElement;
    while (current) {
      if (current.id === rootId) return true;
      current = current.parentElement;
    }
    return false;
  }

  /**
   * 이벤트가 frame의 자손(후손) frame에서 발생했는지 판별한다.
   *
   * 중첩된 frame 구조에서 자식 frame를 클릭할 때 부모 frame까지 함께 선택되거나
   * 드래그되는 것을 방지하기 위해 사용된다.
   *
   * `composedPath()`를 순회하며:
   * - `frame` 자신이 나오면 `false` (이벤트가 frame에서 직접 발생)
   * - frame 이전에 편집 가능한 자손 frame가 나오면 `true` (자손에서 발생)
   *
   * @param event - 마우스 이벤트
   * @param frame - 기준이 되는 frame 요소
   * @returns 자손 frame에서 발생한 이벤트이면 `true`
   */
  private _isEventFromDescendantLayout(event: MouseEvent, frame: LayoutFrameElement): boolean {
    const path = event.composedPath();
    for (const el of path) {
      if (el === frame) return false;
      if (el instanceof LayoutFrameElement && this._isFrameEditable(el)) return true;
    }
    return false;
  }

  /**
   * 이벤트가 리사이즈 핸들에서 발생했는지 판별한다.
   *
   * `composedPath()`를 순회하며 `resize-handle` 클래스를 가진 요소가
   * frame 자신보다 먼저 나오면 리사이즈 핸들에서 발생한 이벤트이다.
   *
   * @param event - 마우스 이벤트
   * @param frame - 기준이 되는 frame 요소
   * @returns 리사이즈 핸들에서 발생한 이벤트이면 `true`
   */
  private _isEventFromResizeHandle(event: MouseEvent, frame: LayoutFrameElement): boolean {
    for (const el of event.composedPath()) {
      if (el instanceof HTMLElement && el.classList.contains('resize-handle')) return true;
      if (el === frame) return false;
    }
    return false;
  }

  /**
   * 이벤트가 타입 라벨의 상위 선택 버튼(.parent-btn)에서 발생했는지 판별한다.
   *
   * `composedPath()`를 순회하며 `parent-btn` 클래스를 가진 요소가 나오면
   * 상위 선택 버튼 클릭이다. `parent-btn`은 `<x-layout-frame>` shadow DOM 내부에
   * 있으므로 frame 자신이 나오기 전에 매치된다.
   *
   * mousedown에서 `_startDrag`로 진입하면 frame의 click 핸들러(`_selectParent`)가
   * 실행되지 않으므로, mousedown 단계에서 미리 감지하여 처리를 건너뛴다.
   *
   * @param event - 마우스 이벤트
   * @returns 상위 선택 버튼에서 발생한 이벤트이면 `true`
   */
  private _isEventFromParentBtn(event: MouseEvent): boolean {
    for (const el of event.composedPath()) {
      if (el instanceof HTMLElement && el.classList.contains('parent-btn')) return true;
    }
    return false;
  }

  // ─── Click Handling ───────────────────────────────────────────

  // ─── Mouse Down (Drag Start + Resize Handle) ─────────────────

  /**
   * mousedown 이벤트 핸들러.
   *
   * 편집 가능한 frame에서 발생한 mousedown을 드래그 시작 또는 리사이즈 시작으로 분기한다.
   *
   * 처리 순서:
   * 1. 편집 가능한 frame를 찾지 못하면 무시
   * 2. 삽입 모드이면 `EditManager.handleInsertMouseDown()`로 위임
   * 3. 좌클릭(button 0)이 아니면 무시
   * 4. 리사이즈 핸들에서 발생했으면 `_startResize()` 호출
   * 5. 자손 frame에서 발생했으면 무시 (자손이 자체 처리)
   * 6. 타입 라벨의 상위 선택 버튼(.parent-btn)에서 발생했으면 무시
   *    (frame 자체의 click 핸들러가 부모 프레임 선택을 처리한다. mousedown을 막으면
   *    mouseup의 단순 클릭 분기가 selectLayout을 호출해 부모 선택을 덮어쓰게 된다)
   * 7. 그 외의 경우 `_startDrag()` 호출
   *
   * @param event - mousedown 마우스 이벤트
   */
  private _onMouseDown = (event: MouseEvent): void => {
    if (event.altKey) event.preventDefault();

    for (const el of event.composedPath()) {
      if (el instanceof HTMLElement
        && (el.classList.contains('table-resize-handle') || el.classList.contains('thread-port'))) {
        return;
      }
    }

    const path = event.composedPath();
    const tableEl = path.find((el) => el instanceof LayoutTableElement) as LayoutTableElement | undefined;
    if (tableEl) {
      const kc = tableEl.keyboardController;
      // reparent 모드에서는 셀 블록 처리를 건너뛰고 TD 내부 frame의 reparent drag로 진행한다.
      if (kc?.selection && this._manager.layoutEditType !== 'reparent') {
        const tdEl = path.find((el) => el instanceof LayoutTableCellElement) as LayoutTableCellElement | undefined;
        if (!tdEl) {
          kc.selection = null;
          (tableEl as unknown as { _renderSelectionOverlay: (sel: null) => void })._renderSelectionOverlay(null);
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (tdEl.locked) return;
        if (tdEl.cellLabel) {
          const kcInternal = kc as unknown as { _labelToCoord: (label: string) => CellCoord | null };
          const coord = kcInternal._labelToCoord ? kcInternal._labelToCoord(tdEl.cellLabel) : null;
          if (coord) {
            kc.selection = {
              mode: 'single',
              anchor: { ...coord },
              focus: { ...coord },
              selectMode: 'cell',
            };
            (tableEl as unknown as { _renderSelectionOverlay: (sel: TableCellSelection | null) => void })._renderSelectionOverlay(kc.selection);
            const frame = tdEl.items[0];
            if (frame) {
              this._manager.selectLayout(frame);
            } else {
              this._manager.selectLayout(tdEl);
            }
            event.preventDefault();
            event.stopPropagation();
            return;
          }
        }
      }
    }

    const frame = this._findEditableFrameFromEvent(event);
    if (!frame) return;
    const manager = this._manager;
    if (manager.placeGunActive) return;
    if (manager.insertMode) {
      manager.handleInsertMouseDown(event);
      return;
    }
    if (event.button !== 0) return;

    if (this._isEventFromResizeHandle(event, frame)) {
      this._startResize(event, frame);
      return;
    }
    if (this._isEventFromDescendantLayout(event, frame)) return;

    // 타입 라벨의 상위 선택 버튼(.parent-btn) 클릭은 mousedown 처리를 건너뛴다.
    // frame의 shadow DOM 내부에 등록된 click 핸들러가 부모 프레임 선택을 처리한다.
    // mousedown에서 _startDrag로 진입하면 preventDefault()가 click 이벤트를
    // 발생시키지 않게 만들 수 있고, mouseup의 단순 클릭 분기에서 selectLayout이
    // 호출되어 부모 선택을 덮어쓸 수 있다.
    if (this._isEventFromParentBtn(event)) {
      event.stopPropagation();
      return;
    }

    if (event.altKey) {
      const clonedFrame = this._cloneFrameForAltDrag(frame);
      if (clonedFrame) {
        this._startDrag(event, clonedFrame);
        return;
      }
    }

    this._startDrag(event, frame);
  }

  /**
   * Alt+드래그용으로 프레임(및 다중 선택된 형제 프레임들)를 복제한다.
   *
   * 클릭한 프레임가 미선택 상태면 먼저 단일 선택으로 전환한 뒤,
   * 선택된 모든 최상위 프레임를 동일한 부모 내에 복제한다.
   * 복제본은 **루트와 모든 자손**(중첩 frame/문단/이미지/테이블 행·셀 포함)이
   * 새 ID(`cloneFrameDataWithNewIds`)와 새 z-index(형제 최대 + 1)를 가지며,
   * 원본은 유지되고 복제본만 선택된다.
   *
   * @param frame - 복제를 시작할 기준 frame 요소
   * @returns 복제된 기준 frame. 실패 시 `null`
   */
  private _cloneFrameForAltDrag(frame: LayoutFrameElement): LayoutFrameElement | null {
    const manager = this._manager;
    const wasSelected = frame.hasAttribute('selected');
    const lockup = frame.id ? manager.getLockupOfFrame(frame.id) : undefined;
    if (lockup) {
      // 잠긴 lockup 유닛은 복제 대상이 아니다 — selectLayout이 잠긴 멤버를
      // 건너뛰어 부분 복제가 발생한다.
      if (manager.isLockupLocked(lockup.uid)) return null;
      const members = manager.getLockupMembers(lockup.uid);
      if (members.length >= 2) {
        manager._setMultiSelect(false);
        manager.selectLayout(members);
      }
    } else if (!wasSelected) {
      manager.selectLayout(frame);
    }

    const targets = manager.getTopLevelDragTargets();
    if (targets.length === 0) return null;

    const clonedTargets: LayoutFrameElement[] = [];
    for (const target of targets) {
      const parent = target.parentElement;
      if (!(parent instanceof LayoutFrameElement) && !(parent instanceof LayoutPageElement)) continue;
      const data = target.data;
      const siblings = Array.from(parent.children).filter(
        (c): c is LayoutFrameElement => c instanceof LayoutFrameElement && c !== target,
      );
      const maxZ = siblings
        .filter((c) => !c.lock && (c.zIndex ?? 0) < Z_INDEX_MAX_LAYOUT)
        .reduce((max, c) => Math.max(max, c.zIndex ?? 0), 0);
      // extractData의 children은 자식 엔진 id를 보유한다 — 루트만 교체하면
      // 전역 id 중복(DOM·엔진 조회·data reconcile 키)이 생기므로 전 자손 재발급.
      const cloned = stripLockupIds(cloneFrameDataWithNewIds(data));
      const newData: FrameData = {
        ...cloned,
        zIndex: Math.min(maxZ + 1, Z_INDEX_MAX_LAYOUT),
      };
      const created = parent.appendChildData(newData);
      if (created instanceof LayoutFrameElement) {
        clonedTargets.push(created);
        manager._dispatchLayoutAdd({
          element: created,
          container: parent,
          source: 'insert',
        });
      }
    }

    if (clonedTargets.length === 0) return null;

    manager.clearLayoutSelection(false);
    manager._setMultiSelect(true);
    for (const cloned of clonedTargets) {
      manager.selectLayout(cloned);
    }
    manager._setMultiSelect(false);

    if (lockup && clonedTargets.length >= 2) {
      manager.createLockup(
        clonedTargets
          .map(cloned => cloned.id)
          .filter((id): id is string => id.length > 0),
      );
    }

    const originalFrame = clonedTargets[targets.indexOf(frame)] ?? clonedTargets[0]!;
    return originalFrame;
  }

  // ─── Drag (Move) ──────────────────────────────────────────────

  /**
   * 드래그 이동을 시작한다.
   *
   * mousedown이 발생한 frame의 드래그 상태를 초기화하고,
   * 다중 선택된 모든 frame의 시작 위치를 기록한다.
   *
   * **선택 상태는 mousedown 시점에 frame의 선택 상태에 따라 다르게 처리된다:**
   * - **미선택 frame** (`!frame.hasAttribute('selected')`): 즉시 `EditManager.selectLayout(frame)`을
   *   호출하여 그 frame를 단일 선택(Ctrl/Meta가 눌려있으면 multi-select 모드로 추가)으로
   *   전환한다. 이후 `_startLayoutDrag()`가 `getTopLevelDragTargets()`로 필터링할 때 이
   *   frame만 drag 대상이 되어, 기존 선택된 frame들은 그대로 유지된다.
   *   ("선택 안 된 요소를 끌면 그것만 선택되고 기존 선택은 해제되고 그것만 이동")
   *   또는 ("Ctrl+드래그로 미선택 frame를 다중 선택에 추가하고 그것만 이동")
   * - **이미 선택된 frame**: selectLayout을 호출하지 않음. 다중 선택 그룹의 일부일 수
   *   있으므로 선택을 유지한다. drag 시 `getTopLevelDragTargets()`로 필터된 최상위
   *   frame만 이동. ("다중 선택 그룹의 자식 frame를 끌어도 조상만 이동")
   * - **lockup 선택 중 비멤버 frame**: 선택은 일반 규칙대로 갱신한다 —
   *   미선택이면 그 frame만 단일 선택(lockup 선택 해제) 후 단일 드래그를
   *   진행하고, 이미 선택된 혼합 선택이면 선택을 유지한 채 lockup 유닛과
   *   비멤버를 함께 이동한다. additive(Ctrl/Meta) 클릭은 혼합 선택 토글만 하고
   *   드래그는 시작하지 않는다(선택된 프레임을 눌러 그룹 이동을 시작한다).
   *
   * mouseup 시점의 동작:
   * - 단순 클릭 (`!state.dragMoved`): `state.wasSelectedOnMouseDown`에 따라 분기.
   *   - `false` (mousedown에서 selectLayout 호출됨): mouseup에서 추가 작업 없음 (중복 방지)
   *   - `true` (mousedown에서 selectLayout 미호출): 다중 선택 축소 또는 Ctrl+클릭 토글
   * - 드래그 (`state.dragMoved === true`): selectLayout 호출 없음. mousedown 시점에
   *   결정된 선택 상태 유지.
   *
   * 처리 순서:
   * 1. lockup 선택 중 비멤버 frame이면 선택을 먼저 갱신한다 (선택 없이는
   *    LSC click 경로도 layoutEditMode에서 조기 return하므로 선택 자체가 사멸한다)
   * 2. frame의 `FrameDragState`를 가져오거나 생성
   * 3. event.preventDefault() / event.stopPropagation() / hover 속성 제거
   * 4. 미선택 frame이면 `EditManager.selectLayout(frame)` 호출 (Ctrl/Meta이면 multi-select)
   * 5. `FrameDragState.wasSelectedOnMouseDown` 캡처, isDragging/dragMoved 초기화
   * 6. 마우스 시작 좌표, frame 시작 위치, 원래 위치 기록
   * 7. 커서를 `grabbing`으로 변경
   * 8. `EditManager._startLayoutDrag()` 호출로 다중 선택 드래그 대상 설정
   * 9. 영향받는 단락 수집 (드래그 종료 시 일괄 재렌더링용)
   * 10. 다중 선택된 모든 frame의 시작 위치를 각각의 `FrameDragState`에 기록
   * 11. document 레벨에 `mousemove`, `mouseup`, `keydown` 리스너 등록
   *
   * @param event - mousedown 이벤트
   * @param frame - 드래그를 시작할 frame 요소
   * @returns 없음
   * @throws 없음
   */
  private _startDrag(event: MouseEvent, frame: LayoutFrameElement): void {
    const manager = this._manager;
    const lockup = !manager.textEditMode && frame.id ? manager.getLockupOfFrame(frame.id) : undefined;
    // 잠긴 lockup은 유닛 전체가 잠긴 것으로 취급한다 — 부분 잠금 상태에서
    // 잠긴 멤버가 끌려가지 않도록 드래그 세션 자체를 열지 않는다(§14.3).
    if (lockup && manager.isLockupLocked(lockup.uid)) return;
    // reparent 모드에서 Ctrl/Cmd는 "추가 선택(additive)"이 아니라 모드 전환
    // 키다(apps/cts/layout는 Ctrl hold → layoutEditMode reparent). additive로
    // 소비하면 lockup이 섞인 선택에서 비멤버 Ctrl+드래그 reparent가 선택
    // 토글로 끝난다 — reparent 모드에서는 additive를 끈다.
    const additive = (event.ctrlKey || event.metaKey) && manager.layoutEditType !== 'reparent';
    const selectionHasLockupMember = manager.selectedLayouts.some(
      layout => layout instanceof LayoutFrameElement && layout.lockupId !== undefined,
    );
    if (selectionHasLockupMember && !lockup) {
      // layoutEditMode에서 선택은 LSC click이 아니라 이 mousedown 경로가
      // 소유한다. 미선택 프레임은 선택을 교체하고, 이미 선택된 프레임은
      // 혼합 선택 그대로 유지해 그룹 이동을 시작한다.
      if (additive) {
        // additive는 토글만 — 그룹 이동은 선택된 프레임을 눌러 시작한다.
        manager._setMultiSelect(true);
        manager.selectLayout(frame);
        manager._setMultiSelect(false);
        return;
      }
      if (!frame.hasAttribute('selected')) {
        manager.selectLayout(frame);
        if (!frame.hasAttribute('selected')) return;
      }
    }
    this._lockupDragUnits = [];
    let state = this._dragStates.get(frame);
    if (!state) {
      state = createDragState();
      this._dragStates.set(frame, state);
    }

    event.preventDefault();
    event.stopPropagation();
    frame.removeAttribute('hovered');

    // 미선택 frame를 mousedown한 경우, 즉시 그 frame만 단일 선택으로 전환한다.
    // 이후 _startLayoutDrag()가 getTopLevelDragTargets()로 필터링할 때
    // 이 frame만 drag 대상이 되어, 기존 선택된 frame들은 그대로 유지된다.
    // ("선택 안 된 요소를 끌면 그것만 선택되고 기존 선택은 해제되고 그것만 이동")
    // 이미 선택된 frame는 다중 선택 그룹의 일부일 수 있으므로 선택을 유지한다.
    // Ctrl/Meta가 눌려있으면 multi-select 모드로 호출하여 추가한다.
    // ("Ctrl+클릭으로 미선택 frame를 다중 선택에 추가")
    const wasSelected = frame.hasAttribute('selected');
    const lockupMembers = lockup ? manager.getLockupMembers(lockup.uid) : [];
    state.lockupUid = lockupMembers.length >= 2 ? lockup!.uid : undefined;
    const lockupSelectionChanged = lockupMembers.length >= 2
      && !lockupMembers.every(member => member.hasAttribute('selected'));
    if (lockupSelectionChanged) {
      // Ctrl/Meta(reparent 모드 포함)에서도 lockup은 단일 멤버가 아니라 전체
      // 유닛으로 선택해야 상대 간격이 유지된다. additive면 기존 선택에 추가한다.
      manager.selectLockup(lockup!.uid, additive);
    } else if (!wasSelected) {
      manager._setMultiSelect(additive);
      manager.selectLayout(frame);
      manager._setMultiSelect(false);
    }
    state.lockupSelectionChanged = lockupSelectionChanged;

    // 드래그 상태 초기화. mousedown 시점의 frame 선택 상태를 캡처하여
    // mouseup의 단순 클릭 분기에서 selectLayout 중복 호출을 막는다.
    state.isDragging = true;
    state.dragMoved = false;
    state.wasSelectedOnMouseDown = wasSelected;
    state.lockAxis = null;
    state.crossPageActive = false;
    // 드래그 시작 상자 — 프리뷰가 이 상자 기준 델타로 스냅 배치를 계산한다.
    // 지금이 transform/inline이 없는 확정 시점이므로 여기서 캡처한다.
    // 회전 프레임은 getBoundingClientRect()가 AABB(부풀림)를 주므로 스켈레톤으로 재구성한다.
    state.spanStartRect = this._captureSpanStartRect(frame);
    state.spanStartOverride = frame.engine?.crossPageSpan ?? null;
    state.startMouseX = event.clientX;
    state.startMouseY = event.clientY;
    state.startLeft = frame.left;
    state.startTop = frame.top;
    state.originalLeft = frame.left;
    state.originalTop = frame.top;
    state.originalWidth = frame.width;
    state.originalHeight = frame.height;
    state.originalPosition = frame.position;
    state.lastClientX = event.clientX;
    state.lastClientY = event.clientY;
    frame.style.cursor = 'grabbing';

    // EditManager에 드래그 시작을 알리고, 다중 선택된 frame들을 드래그 대상으로 설정
    manager._startLayoutDrag();
    this._lockupDragUnits = this._captureLockupDragUnits(frame);
    // 시작 시점의 frame 부모 좌표계 AABB를 캡처하여 _collectAffectedTextFrames의
    // AABB union 비교에 사용한다. move 모드에서 이동 전/후 위치와 교차하는
    // 형제 frame만 재렌더링 대상이 된다.
    const startRect = this._getRectInParent(frame);
    state.affectedTextFrames = this._collectAffectedTextFrames(frame, startRect);

    // 다중 선택된 모든 frame의 시작 위치를 각각의 FrameDragState에 기록.
    // 이 값들은 _onMouseMove에서 각 frame를 독립적으로 이동시킬 때 사용된다.
    const dragTargets = manager._getDragTargets();
    for (const target of dragTargets) {
      if (target === frame) continue;
      const targetState = this._getOrCreateDragState(target);
      // 다중 선택 대상의 시작 상자·마우스 시작점도 캡처한다 — 프리뷰 파생이 활성
      // frame뿐 아니라 대상에서도 시작 상자 기준으로 계산되어야 한다(B-23).
      // startMouseX/Y 미설정 시 파생이 `lastClient − 0`을 계산해 대상이 수백 px
      // 표류한다.
      targetState.spanStartRect = this._captureSpanStartRect(target);
      targetState.spanStartOverride = target.engine?.crossPageSpan ?? null;
      targetState.startMouseX = event.clientX;
      targetState.startMouseY = event.clientY;
      targetState.startLeft = target.left;
      targetState.startTop = target.top;
      targetState.originalLeft = target.left;
      targetState.originalTop = target.top;
      targetState.originalWidth = target.width;
      targetState.originalHeight = target.height;
      targetState.originalPosition = target.position;
      target.startDragTracking();
    }
    this._activeLockupDrag = state.lockupUid
      ? this._captureLockupDrag(frame, state.lockupUid)
      : null;
    frame.startDragTracking();
    // 히트 테스트 억제는 드래그 시작이 아니라 frame이 부모 밖으로 나간
    // 시점(_applyReparentDragMove outside 분기)에만 건다 — 시작 시점에 걸면
    // mouseup/click의 브라우저 히트 타깃이 페이지로 리타깃되어 더블클릭 기반
    // 편집 진입(이미지/텍스트 모드)이 사멸한다.

    this._activeDragFrame = frame;
    document.addEventListener('mousemove', this._onMouseMove);
    document.addEventListener('mouseup', this._onMouseUp);
    document.addEventListener('keydown', this._onKeyDown);
  }

  /**
   * 드래그 중 mousemove 이벤트 핸들러.
   *
   * `requestAnimationFrame`으로 스로틀링하여 60fps 이내로 frame 위치를 갱신한다.
   *
   * 처리 순서:
   * 1. 최신 마우스 좌표를 state에 저장 (rAF 콜백에서 사용)
   * 2. 3px 임계값을 넘으면 `dragMoved = true` (클릭과 드래그 구분)
   * 3. 임계값 미충족 또는 rAF가 이미 스케줄링 중이면 대기
   * 4. rAF 콜백에서:
   *    a. 활성 frame(최상위 선택)의 새 위치 계산 및 적용
   *    b. 다중 선택된 다른 frame들의 새 위치 계산 및 적용
   *
   * @param event - mousemove 마우스 이벤트
   */
  private _onMouseMove = (event: MouseEvent): void => {
    const frame = this._activeDragFrame;
    if (!frame) return;
    const state = this._dragStates.get(frame);
    if (!state || !state.isDragging) return;

    // 빠른 마우스 이동에도 정확한 위치를 추적하기 위해
    // rAF 콜백에서 읽을 수 있도록 최신 좌표를 state에 저장
    state.lastClientX = event.clientX;
    state.lastClientY = event.clientY;
    state.shiftKey = event.shiftKey;
    // 다중 선택 대상 state의 최신 커서 좌표도 같이 갱신한다(B-31) — 대상
    // 프리뷰의 freeCenter 파생과 스냅 게이트가 활성 frame과 같은 자(현재
    // 커서)로 계산되어야 한다. 미갱신 시 대상 lastClient가 0,0에 남아 스냅
    // 셀이 타깃 면 좌상단으로 클램프되고(B-23 계열 앵커 부패) B-31 게이트가
    // 대상 스냅을 거짓으로 기각한다.
    for (const target of this._manager._getDragTargets()) {
      if (target === frame) continue;
      const targetState = this._dragStates.get(target);
      if (!targetState) continue;
      targetState.lastClientX = event.clientX;
      targetState.lastClientY = event.clientY;
    }
    const deltaX = event.clientX - state.startMouseX;
    const deltaY = event.clientY - state.startMouseY;

    // 3px 임계값: 단순 클릭과 실제 드래그를 구분한다
    if (!state.dragMoved && (Math.abs(deltaX) > 3 || Math.abs(deltaY) > 3)) {
      state.dragMoved = true;
      // 다중 선택 대상도 같은 드래그로 확정한다 — mouseup의 대상별
      // reparent 조건(targetState.dragMoved)이 동작하도록 한다. 이전에는
      // 활성 frame에만 플래그가 설정되어 대상 reparent(모드·페이지 간 이동
      // 모두)이 무효였고, rAF의 시각적 팔로우와 드롭 결과가 어긋났다.
      const dragTargets = this._manager._getDragTargets();
      for (const target of dragTargets) {
        if (target === frame) continue;
        this._getOrCreateDragState(target).dragMoved = true;
      }
    }
    if (!state.dragMoved) return;
    // 중복 rAF 스케줄링 방지
    if (state.rafId !== null) return;

    state.rafId = requestAnimationFrame(() => {
      state.rafId = null;
      // rAF 콜백 실행 시점의 최신 마우스 좌표를 사용
      const dx = state.lastClientX - state.startMouseX;
      const dy = state.lastClientY - state.startMouseY;
      const manager = this._manager;
      const dragTargets = manager._getDragTargets();
      const isTopLevel = dragTargets.includes(frame);

      // 활성 frame(최상위 선택) 및 lockup 앵커 판별
      const lockupDrag = this._activeLockupDrag;
      const lockupUnitDrag = lockupDrag !== null && lockupDrag.anchor === frame;

      // reparent 모드: 커서 위치의 컨테이너 하이라이트.
      // 일반 move 모드에서는 드래그 상자(lockup이면 유니온 상자)가 소유 면 경계를
      // 넘는 순간 reparent 시각화(자유 이동 + 하이라이트 + 스냅 프리뷰)로 전환한다(B-28)
      // — 하이라이트·착지 판정은 상자가 뻗은 면 기준이다.
      const cursorPage = manager.resolvePageAtPoint(state.lastClientX, state.lastClientY);
      const cross = manager.layoutEditType !== 'reparent'
        ? (lockupUnitDrag
            ? this._resolveLockupCrossPageDrag(lockupDrag, cursorPage, state, dx, dy)
            : this._resolveCrossPageDrag(frame, cursorPage, state, dx, dy))
        : { active: false, target: null as LayoutPageElement | null, anchorX: state.lastClientX, anchorY: state.lastClientY };
      const crossPageDrag = cross.active;
      if (manager.layoutEditType === 'reparent') {
        this._updateReparentHighlight(frame, state.lastClientX, state.lastClientY);
      } else if (crossPageDrag) {
        this._updateReparentHighlight(frame, cross.anchorX, cross.anchorY);
      } else {
        this._clearReparentHighlight();
      }

      // 혼합 선택의 동반 유닛은 정규 move에서만 함께 이동한다 — reparent/
      // 크로스페이지는 앵커 유닛만 시각 추종한다(착지 대상이 유닛별로 갈린다).
      const moveCompanionUnits = manager.layoutEditType !== 'reparent' && !crossPageDrag;
      if (lockupUnitDrag) {
        // lockup은 언제나 단위 이동 — 멤버별 독립 경로로 빠지면 상대 배치가
        // 깨지고, 개별 멤버가 걸침(span) 프리뷰를 타거나 A/B 면으로 분리된다
        // (ENGINE.md §15 R2/R13, EDITING_LAYOUT.md §14.3 DO NOT #1).
        if (manager.layoutEditType === 'reparent' || crossPageDrag) {
          this._applyLockupReparentMove(frame, state, dx, dy, cross.target);
        } else {
          this._applyLockupMove(frame, dx, dy);
          for (const unit of this._lockupDragUnits) {
            if (unit.uid === lockupDrag.uid) continue;
            this._applyLockupUnitMove(unit, dx, dy);
          }
          for (const target of dragTargets) {
            if (this._isLockupUnitMember(target)) continue;
            const targetState = this._getOrCreateDragState(target);
            const targetCross = this._resolveCrossPageDrag(target, cursorPage, targetState, dx, dy);
            this._applyDragMoveForFrame(target, targetState, dx, dy, targetCross);
          }
        }
      } else {
        const unionDelta = !crossPageDrag && manager.layoutEditType !== 'reparent'
          ? this._computeMultiSelectUnionSnapDelta(frame, dragTargets, dx, dy, state)
          : null;
        if (unionDelta) {
          const handled = new Set<LayoutFrameElement>();
          for (const target of dragTargets) {
            if (this._isLockupUnitMember(target)) continue;
            if (target.position !== 'absolute' || target.parentElement !== frame.parentElement) continue;
            const targetState = this._getOrCreateDragState(target);
            this._clearSpanInline(target);
            if (targetState.reparentOutside !== null) {
              applyHostTransform(target, {});
              targetState.reparentOutside = null;
              this._unsuppressFrameHitTesting(target);
            }
            const nextLeft = targetState.startLeft + unionDelta.deltaLeft;
            const nextTop = targetState.startTop + unionDelta.deltaTop;
            if (target.left !== nextLeft) target.left = nextLeft;
            if (target.top !== nextTop) target.top = nextTop;
            handled.add(target);
          }
          // 혼합 선택 내 static 또는 타 부모 프레임도 누락 없이 이동한다
          for (const target of dragTargets) {
            if (handled.has(target) || this._isLockupUnitMember(target)) continue;
            if (target === frame && !isTopLevel) continue;
            const targetState = this._getOrCreateDragState(target);
            const targetCross = manager.layoutEditType !== 'reparent'
              ? this._resolveCrossPageDrag(target, cursorPage, targetState, dx, dy)
              : { active: false, target: null as LayoutPageElement | null, anchorX: state.lastClientX, anchorY: state.lastClientY };
            this._applyDragMoveForFrame(target, targetState, dx, dy, targetCross);
          }
        } else {
          if (isTopLevel) {
            this._applyDragMoveForFrame(frame, state, dx, dy, cross);
          }

          // 다중 선택된 다른 frame들도 동일한 delta만큼 이동
          for (const target of dragTargets) {
            if (target === frame) continue;
            if (this._isLockupUnitMember(target)) continue;
            const targetState = this._getOrCreateDragState(target);
            const targetCross = manager.layoutEditType !== 'reparent'
              ? this._resolveCrossPageDrag(target, cursorPage, targetState, dx, dy)
              : { active: false, target: null as LayoutPageElement | null, anchorX: state.lastClientX, anchorY: state.lastClientY };
            this._applyDragMoveForFrame(target, targetState, dx, dy, targetCross);
          }
        }

        // 앵커가 비멤버인 혼합 선택: lockup 유닛도 함께 이동한다.
        if (moveCompanionUnits) {
          for (const unit of this._lockupDragUnits) this._applyLockupUnitMove(unit, dx, dy);
        }
      }

      // 드래그 중인 모든 frame(단일·다중 선택)의 크로스페이지 임시 오버레이를 갱신/해제한다.
      if (crossPageDrag) {
        this._applyCrossPageOverlays(lockupUnitDrag ? lockupDrag.members : dragTargets, cross.target);
      } else {
        this._clearTransientOverlay();
      }

      // transform 드래그(reparent 등)로 커밋 기하가 stale한 프레임을 형제 오버랩
      // 열거에서 제외한다 — cross-page transient 파생만으로는 reparent가 누락됐다(잔상).
      this._syncControllerDraggedIds(frame, dragTargets);

      // 비걸침 드래그도 스팬 소유 면(건넌 면)의 foreign 오버랩을 실시간 갱신한다.
      this._refreshForeignOverlayDuringDrag(frame);

      // 드래그로 프레임 위치가 바뀌면 스레드 연결선이 실시간 추종하도록 갱신한다.
      this._manager.refreshThreadConnectors();

      // 걸침 드래그 중 관여 면 상태 추적 (눈금자 다중 면 표시 연동)
      this._updateDragPageSpanFromFrame(frame);
    });
  }

  /**
   * 드래그 중 단일 frame의 화면 추종을 갱신한다 (mousemove rAF — 활성/다중 선택 타깃 공통).
   *
   * reparent 모드·cross-page 드래그·기존 걸침 프레임은 `_applyReparentDragMove`
   * (자유 이동 + 컨테이너 하이라이트 + 스냅 프리뷰) 경로로, 그 외 일반 move는
   * 그리드 스냅(`_computeNewPosition` 선언 대입) 경로로 갱신한다.
   *
   * @param frame - 위치를 갱신할 drag 대상 frame
   * @param state - frame의 드래그 상태 (시작 상자·`reparentOutside`)
   * @param dx - 드래그 X 델타 (px)
   * @param dy - 드래그 Y 델타 (px)
   * @param cross - 이 frame의 cross-page 드래그 해석 (활성화·타깃 면·앵커)
   * @returns 없음
   * @throws 없음
   */
  private _applyDragMoveForFrame(
    frame: LayoutFrameElement,
    state: FrameDragState,
    dx: number,
    dy: number,
    cross: { active: boolean; target: LayoutPageElement | null; anchorX: number; anchorY: number },
  ): void {
    if (this._manager.layoutEditType === 'reparent' || cross.active || frame.engine?.crossPageSpan) {
      this._applyReparentDragMove(frame, dx, dy, state, cross.target);
    } else {
      // cross-page 시각화에서 복귀: 잔류 transform·인라인 프리뷰·reparentOutside를 정리한다.
      this._clearSpanInline(frame);
      if (state.reparentOutside !== null) {
        applyHostTransform(frame, {});
        state.reparentOutside = null;
        this._unsuppressFrameHitTesting(frame);
      }
      const result = this._computeNewPosition(frame, dx, dy, state.startLeft, state.startTop);
      if (frame.left !== result.left) frame.left = result.left;
      if (frame.top !== result.top) frame.top = result.top;
    }
  }

  /**
   * lockup 멤버 전체의 드래그 시작 화면 union bbox를 계산한다 (viewport px).
   *
   * @param members - lockup 멤버 프레임 목록
   * @returns 화면 union 사각형. 유효 멤버가 없으면 null
   * @throws 없음
   */
  private _captureLockupUnionRect(
    members: readonly LayoutFrameElement[],
  ): { left: number; top: number; width: number; height: number } | null {
    let minLeft = Infinity;
    let minTop = Infinity;
    let maxRight = -Infinity;
    let maxBottom = -Infinity;
    for (const member of members) {
      const rect = member.getBoundingClientRect();
      minLeft = Math.min(minLeft, rect.left);
      minTop = Math.min(minTop, rect.top);
      maxRight = Math.max(maxRight, rect.right);
      maxBottom = Math.max(maxBottom, rect.bottom);
    }
    if (!Number.isFinite(minLeft) || !Number.isFinite(minTop)) return null;
    return {
      left: minLeft,
      top: minTop,
      width: Math.max(0, maxRight - minLeft),
      height: Math.max(0, maxBottom - minTop),
    };
  }

  /**
   * lockup 드래그 컨텍스트를 캡처한다 (앵커 + 멤버 시작 위치 + 유니온 화면 상자).
   *
   * @param anchor - mousedown 된 멤버 프레임
   * @param uid - lockup id
   * @returns 드래그 컨텍스트 또는 멤버를 해석하지 못하면 null
   * @throws 없음
   */
  private _captureLockupDrag(
    anchor: LayoutFrameElement,
    uid: string,
  ): LockupDragContext | null {
    const members = this._manager.getLockupMembers(uid);
    if (members.length < 2 || !members.includes(anchor)) return null;
    if (this._manager.isLockupLocked(uid)) return null;
    return {
      uid,
      anchor,
      members,
      startPositions: new Map(members.map(member => [member, { left: member.left, top: member.top }])),
      unionStartRect: this._captureLockupUnionRect(members),
    };
  }

  /**
   * 혼합 선택에서 유닛으로 함께 이동할 lockup 컨텍스트를 수집한다.
   *
   * 드래그 대상(최상위 선택)에 전 멤버가 포함된 lockup만 유닛이다 — 일부
   * 멤버가 다른 선택 프레임의 자손이면 조상 이동이 이미 멤버를 옮기므로
   * 유닛에서 제외해 이중 이동을 막는다. 앵커가 비멤버여도 유닛은 함께 움직인다.
   *
   * @param anchorFrame - mousedown 된 프레임
   * @returns lockup 유닛 컨텍스트 배열 (없으면 빈 배열)
   * @throws 없음
   */
  private _captureLockupDragUnits(anchorFrame: LayoutFrameElement): LockupDragContext[] {
    const manager = this._manager;
    const dragTargets = manager._getDragTargets();
    const units: LockupDragContext[] = [];
    for (const lockup of manager.getSelectedLockupUnits()) {
      const members = manager.getLockupMembers(lockup.uid);
      if (members.length < 2) continue;
      if (manager.isLockupLocked(lockup.uid)) continue;
      if (!members.every(member => dragTargets.includes(member))) continue;
      units.push({
        uid: lockup.uid,
        anchor: members.includes(anchorFrame) ? anchorFrame : members[0]!,
        members,
        startPositions: new Map(members.map(member => [member, { left: member.left, top: member.top }])),
        unionStartRect: this._captureLockupUnionRect(members),
      });
    }
    return units;
  }

  /**
   * 프레임이 드래그 중 lockup 유닛 소속인지 판별한다.
   *
   * 개별 이동 루프에서 유닛 멤버를 건너뛰기 위한 필터다 — 유닛은
   * `_applyLockupUnitMove`만 이동해야 상대 배치가 보존된다.
   *
   * @param frame - 판정 대상 프레임
   * @returns 유닛 멤버이면 true
   * @throws 없음
   */
  private _isLockupUnitMember(frame: LayoutFrameElement): boolean {
    return this._lockupDragUnits.some(unit => unit.members.includes(frame));
  }

  /**
   * lockup 이동 델타를 부모 경계에 맞춰 균일 시프트한다 (상대 배치 보존).
   *
   * @param context - lockup 드래그 컨텍스트
   * @param deltaLeft - 요청 left 델타 (static: 컬럼, absolute: mm)
   * @param deltaTop - 요청 top 델타 (static: 라인, absolute: mm)
   * @returns 경계 클램프가 적용된 델타
   * @throws 없음
   */
  private _clampLockupDelta(
    context: {
      members: LayoutFrameElement[];
      startPositions: Map<LayoutFrameElement, { left: number; top: number }>;
    },
    deltaLeft: number,
    deltaTop: number,
  ): { deltaLeft: number; deltaTop: number } {
    const first = context.members[0];
    if (!first) return { deltaLeft, deltaTop };

    const rects: { left: number; top: number; width: number; height: number }[] = [];
    for (const member of context.members) {
      const start = context.startPositions.get(member);
      if (!start) continue;
      rects.push({
        left: start.left + deltaLeft,
        top: start.top + deltaTop,
        width: member.width,
        height: member.height,
      });
    }

    if (first.position === 'absolute') {
      return clampLockupDelta(rects, deltaLeft, deltaTop, {
        mode: 'absolute',
        parentWidth: first.inheritStyle?.parentWidth ?? 0,
        parentHeight: first.parentModel
          ? first.parentModel.contentHeight
          : (first.inheritStyle?.parentHeight ?? 0),
      });
    }

    const parentModel = first.parentModel;
    if (!parentModel) return { deltaLeft, deltaTop };
    return clampLockupDelta(rects, deltaLeft, deltaTop, {
      mode: 'static',
      columnCount: parentModel.columnCount,
      maxLineBottom: Math.floor(
        (parentModel.editableTextHeight - parentModel.fontSize) / parentModel.lineHeight,
      ) + 1,
    });
  }

  /**
   * lockup union bbox 좌상단에 해당하는 멤버를 반환한다.
   *
   * 멤버들은 동일 position/부모이므로 최소 left(동률 시 최소 top) 멤버를
   * `_computeNewPosition`의 parent/position 해석 기준으로 쓴다. 실제 유니온
   * 좌상단·크기는 `_lockupUnionStart`가 별도로 계산한다 — 엇갈린 배치에서도
   * 스냅 앵커와 우/하단 스냅이 유니온 bbox를 따르게 하기 위함이다.
   *
   * @param context - lockup 드래그 컨텍스트
   * @returns 좌상단 멤버 또는 멤버가 없으면 null
   * @throws 없음
   */
  private _lockupSnapMember(context: {
    members: LayoutFrameElement[];
    startPositions: Map<LayoutFrameElement, { left: number; top: number }>;
  }): LayoutFrameElement | null {
    let best: LayoutFrameElement | null = null;
    let bestStart: { left: number; top: number } | null = null;
    for (const member of context.members) {
      const start = context.startPositions.get(member);
      if (!start) continue;
      if (!best || !bestStart || start.left < bestStart.left
        || (start.left === bestStart.left && start.top < bestStart.top)) {
        best = member;
        bestStart = start;
      }
    }
    return best;
  }

  /**
   * lockup 멤버 전체의 시작 유니온 bbox(부모 좌표계)를 계산한다.
   *
   * 멤버별 `startPositions`의 최소 left/top과 최대 right/bottom을 사용한다.
   * 엇갈린 배치에서도 유니온 좌상단을 정확히 앵커링하기 위한 기준이다.
   *
   * @param context - lockup 드래그 컨텍스트
   * @returns 유니온 `{ left, top, width, height }` (유효 멤버 없으면 0 크기)
   * @throws 없음
   */
  private _lockupUnionStart(context: {
    members: LayoutFrameElement[];
    startPositions: Map<LayoutFrameElement, { left: number; top: number }>;
  }): { left: number; top: number; width: number; height: number } {
    let minLeft = Infinity;
    let minTop = Infinity;
    let maxRight = -Infinity;
    let maxBottom = -Infinity;
    for (const member of context.members) {
      const start = context.startPositions.get(member);
      if (!start) continue;
      minLeft = Math.min(minLeft, start.left);
      minTop = Math.min(minTop, start.top);
      maxRight = Math.max(maxRight, start.left + member.width);
      maxBottom = Math.max(maxBottom, start.top + member.height);
    }
    if (!Number.isFinite(minLeft) || !Number.isFinite(minTop)) {
      return { left: 0, top: 0, width: 0, height: 0 };
    }
    return {
      left: minLeft,
      top: minTop,
      width: Math.max(0, maxRight - minLeft),
      height: Math.max(0, maxBottom - minTop),
    };
  }

  /**
   * lockup 단위 드래그 이동을 적용한다 (앵커 1회 스냅 + 전 멤버 동일 델타).
   *
   * @param anchor - 활성 드래그 멤버
   * @param dx - 드래그 X 델타 (px)
   * @param dy - 드래그 Y 델타 (px)
   * @returns 없음
   * @throws 없음
   */
  private _applyLockupMove(anchor: LayoutFrameElement, dx: number, dy: number): void {
    const context = this._activeLockupDrag;
    if (!context || context.anchor !== anchor) return;
    this._applyLockupUnitMove(context, dx, dy);
  }

  /**
   * lockup 멤버의 크로스페이지/reparent 임시 프리뷰 상태를 정리한다.
   *
   * 인라인 스팬 박스(`style.left/top/width/height`)·임시 크기 프리뷰·임시
   * 병진(`transform`)·`reparentOutside` 예약·히트테스트 억제를 한 번에 해제해
   * 원 페이지 복귀·드롭·취소 시 잔류가 남지 않게 한다.
   *
   * @param member - 정리할 lockup 멤버 프레임
   * @param memberState - 멤버의 드래그 상태
   * @returns 없음
   * @throws 없음
   */
  private _clearLockupMemberPreview(member: LayoutFrameElement, memberState: FrameDragState): void {
    const hadInline = member.style.left !== '' || member.style.top !== ''
      || member.style.width !== '' || member.style.height !== '';
    if (hadInline) this._clearSpanInline(member);
    this._applyTransientSizePreview(member, null);
    if (memberState.reparentOutside !== null || hadInline) {
      applyHostTransform(member, {});
      memberState.reparentOutside = null;
    }
    this._unsuppressFrameHitTesting(member);
  }

  /**
   * lockup 유닛 하나를 유니온 앵커 1회 스냅 + 전 멤버 동일 델타로 이동한다.
   *
   * 앵커 lockup과 혼합 선택의 동반 유닛이 같은 구현을 공유한다 — 유닛별
   * 유니온·스냅 상태만 다르다. 크로스페이지에서 원 페이지로 복귀한 경우를
   * 포함해 이동 전 모든 멤버의 임시 크로스페이지 프리뷰를 정리한다.
   *
   * @param context - 이동할 lockup 드래그 컨텍스트
   * @param dx - 드래그 X 델타 (px)
   * @param dy - 드래그 Y 델타 (px)
   * @returns 없음
   * @throws 없음
   */
  private _applyLockupUnitMove(context: LockupDragContext, dx: number, dy: number): void {
    const snapMember = this._lockupSnapMember(context);
    if (!snapMember) return;
    const union = this._lockupUnionStart(context);
    if (union.width <= 0 || union.height <= 0) return;

    // 유니온 좌상단을 스냅 기준으로 사용하고, Shift 축 고정은 실제로 잡고 있는
    // anchor의 드래그 상태에서 읽는다(snapMember의 상태가 아님).
    const result = this._computeNewPosition(
      snapMember,
      dx,
      dy,
      union.left,
      union.top,
      { width: union.width, height: union.height },
      this._dragStates.get(context.anchor),
    );
    const clamped = this._clampLockupDelta(
      context,
      result.left - union.left,
      result.top - union.top,
    );
    for (const member of context.members) {
      this._clearLockupMemberPreview(member, this._getOrCreateDragState(member));
      const start = context.startPositions.get(member);
      if (!start) continue;
      const left = start.left + clamped.deltaLeft;
      const top = start.top + clamped.deltaTop;
      if (member.left !== left) member.left = left;
      if (member.top !== top) member.top = top;
    }
    this._manager.refreshLockupBox();
  }

  /**
   * lockup 유니온 전체가 비클램프 자유 이동 기준으로 부모 경계 안에 있는지 판정한다.
   *
   * @param context - lockup 드래그 컨텍스트
   * @param snapMember - 부모 모델·스타일 해석 기준 멤버
   * @param union - lockup 시작 유니온 (부모 좌표계)
   * @param state - 앵커 드래그 상태 (Shift 축 고정 포함)
   * @param dx - 드래그 X 델타 (px)
   * @param dy - 드래그 Y 델타 (px)
   * @returns 모든 멤버가 부모 경계 안에 있으면 true
   * @throws 없음
   */
  private _isLockupUnionInsideParent(
    context: LockupDragContext,
    snapMember: LayoutFrameElement,
    union: { left: number; top: number; width: number; height: number },
    state: FrameDragState,
    dx: number,
    dy: number,
  ): boolean {
    const manager = this._manager;
    let deltaMmX = manager.screenDeltaToMm(dx);
    let deltaMmY = manager.screenDeltaToMm(dy);
    const rotated = inverseRotateDelta(snapMember.engine?.parent.absTransform, deltaMmX, deltaMmY);
    deltaMmX = rotated.dx;
    deltaMmY = rotated.dy;

    let dxMm = deltaMmX;
    let dyMm = deltaMmY;
    if (state.shiftKey) {
      if (state.lockAxis === null && (Math.abs(deltaMmX) >= 1 || Math.abs(deltaMmY) >= 1)) {
        state.lockAxis = Math.abs(deltaMmX) >= Math.abs(deltaMmY) ? 'x' : 'y';
      }
      if (state.lockAxis === 'x') dyMm = 0;
      else if (state.lockAxis === 'y') dxMm = 0;
    }

    if (snapMember.position === 'static') {
      const parentModel = snapMember.parentModel;
      if (!parentModel) return true;
      const { columnCoords, lineHeight } = parentModel;
      const editAreaTop = columnCoords[0]?.y1 ?? 0;
      const startAbsLeft = columnCoords[union.left]?.x1 ?? 0;
      const startAbsTop = editAreaTop + lineHeight * union.top;
      const { column, line } = manager.snapEnabled
        ? snapMmToGrid(parentModel, startAbsLeft + dxMm, startAbsTop + dyMm)
        : {
            column: Math.round((startAbsLeft + dxMm - (columnCoords[0]?.x1 ?? 0)) / (parentModel.editableWidth / parentModel.columnCount)),
            line: Math.round((startAbsTop + dyMm - editAreaTop) / lineHeight),
          };
      const freeDeltaLeft = column - union.left;
      const freeDeltaTop = line - union.top;
      const maxLineBottom = Math.floor(
        (parentModel.editableTextHeight - parentModel.fontSize) / parentModel.lineHeight,
      ) + 1;
      for (const member of context.members) {
        const start = context.startPositions.get(member);
        if (!start) continue;
        const left = start.left + freeDeltaLeft;
        const top = start.top + freeDeltaTop;
        if (left < 0 || left + member.width > parentModel.columnCount) return false;
        if (top < 0 || top + member.height > maxLineBottom) return false;
      }
      return true;
    }

    const parentWidth = snapMember.inheritStyle?.parentWidth ?? 0;
    const parentHeight = snapMember.parentModel
      ? snapMember.parentModel.contentHeight
      : (snapMember.inheritStyle?.parentHeight ?? 0);
    for (const member of context.members) {
      const start = context.startPositions.get(member);
      if (!start) continue;
      const left = start.left + dxMm;
      const top = start.top + dyMm;
      if (parentWidth > 0 && (left < 0 || left + member.width > parentWidth)) return false;
      if (parentHeight > 0 && (top < 0 || top + member.height > parentHeight)) return false;
    }
    return true;
  }

  /**
   * static lockup의 크로스페이지 드래그 시 타깃 페이지 그리드 셀로 유니온 전체를 스냅 프리뷰한다.
   *
   * `_tryReparentLockup`과 동일한 유니온 중심 스냅 및 수용 판정(모든 멤버가
   * 타깃 페이지 열/라인 범위 안에 들어와야 함)을 사용해 프리뷰와 커밋이 일치하도록
   * 한다. 게이트 또는 수용 판정을 통과하지 못하면 false를 반환해 호출자가
   * 전 멤버 동일 `translate` 자유 이동으로 폴백한다.
   *
   * @param context - lockup 드래그 컨텍스트
   * @param state - 앵커 드래그 상태
   * @param targetPage - 타깃 페이지 요소
   * @returns 유니온 전체 스냅 프리뷰 적용 여부
   * @throws 없음
   */
  private _snapCrossPageStaticLockupPreview(
    context: LockupDragContext,
    state: FrameDragState,
    targetPage: LayoutPageElement,
  ): boolean {
    const manager = this._manager;
    const targetModel = targetPage.model;
    const startRect = context.unionStartRect;
    if (!startRect || !targetModel) return false;

    const dx = state.lastClientX - state.startMouseX;
    const dy = state.lastClientY - state.startMouseY;
    const freeLeftPx = startRect.left + dx;
    const freeYPx = startRect.top + dy + startRect.height / 2;
    const ownerPage = context.anchor.closest('x-layout-page');
    const boxLeftPage = manager.resolvePageAtPoint(freeLeftPx, freeYPx);
    const cursorOnTarget = manager.resolvePageAtPoint(state.lastClientX, state.lastClientY) === targetPage;
    if (boxLeftPage !== targetPage && !cursorOnTarget) {
      return false;
    }

    const unionStart = this._lockupUnionStart(context);
    if (unionStart.width <= 0 || unionStart.height <= 0) return false;
    const landing = staticLandingSizeMm(
      targetModel,
      Math.max(1, Math.ceil(unionStart.width)),
      Math.max(1, Math.ceil(unionStart.height)),
    );
    const targetRect = targetPage.getBoundingClientRect();
    const freeCenterPxX = startRect.left + startRect.width / 2 + dx;
    const freeCenterPxY = startRect.top + startRect.height / 2 + dy;
    const { leftMm, topMm } = this._aabbCenterToOriginMm(
      freeCenterPxX,
      freeCenterPxY,
      targetRect,
      landing.width,
      landing.height,
    );
    const { column, line } = snapMmToGrid(targetModel, leftMm, topMm);
    const deltaColumn = column - unionStart.left;
    const deltaLine = line - unionStart.top;

    const maxLineBottom = Math.floor(
      (targetModel.editableTextHeight - targetModel.fontSize) / targetModel.lineHeight,
    ) + 1;
    const planned = new Map<LayoutFrameElement, { left: number; top: number }>();
    for (const member of context.members) {
      const start = context.startPositions.get(member);
      if (!start) return false;
      const mLeft = start.left + deltaColumn;
      const mTop = start.top + deltaLine;
      if (
        mLeft < 0
        || mLeft + member.width > targetModel.columnCount
        || mTop < 0
        || mTop + member.height > maxLineBottom
      ) {
        return false;
      }
      planned.set(member, { left: mLeft, top: mTop });
    }

    const { columnCoords, lineHeight } = targetModel;
    const editAreaTop = columnCoords[0]?.y1 ?? 0;
    const parentEl = (context.anchor.parentElement as HTMLElement | null) ?? ownerPage;
    const parentRect = parentEl?.getBoundingClientRect() ?? null;
    const pageOffLeftMm = parentRect ? manager.screenPxToMm(targetRect.left - parentRect.left) : 0;
    const pageOffTopMm = parentRect ? manager.screenPxToMm(targetRect.top - parentRect.top) : 0;

    for (const member of context.members) {
      const placement = planned.get(member);
      if (!placement) continue;
      applyHostTransform(member, {});
      const memberLanding = staticLandingSizeMm(targetModel, member.width, member.height);
      const cellX1 = columnCoords[placement.left]?.x1 ?? 0;
      const cellX2 = columnCoords[Math.min(columnCoords.length - 1, placement.left + member.width - 1)]?.x2 ?? cellX1;
      const cellTop = editAreaTop + lineHeight * placement.top;
      const widthMm = cellX2 - cellX1;
      const heightMm = memberLanding.height;
      this._applySpanInline(member, {
        left: cellX1 + pageOffLeftMm,
        top: cellTop + pageOffTopMm,
        width: widthMm,
        height: heightMm,
      });
      this._applyTransientSizePreview(member, {
        renderRect: { left: 0, top: 0, width: widthMm, height: heightMm },
        spanWidthMm: widthMm,
        spanHeightMm: heightMm,
        totalColumns: Math.max(1, Math.floor(member.width ?? 1)),
      });
    }
    return true;
  }

  /**
   * reparent/크로스페이지 이동 중 lockup 전체를 하나의 비걸침 유닛으로 시각 추종시킨다.
   *
   * 경계 판정(`isInside`)·클램프·`reparentOutside` 예약·크로스페이지 그리드
   * 스냅·`transform` 병진을 모두 lockup 유니온 단위로 수행한다 — 멤버별 독립
   * 계산으로 일부 멤버만 원 페이지에 남거나 상대 간격이 깨지는 것을 막는다.
   *
   * @param anchor - 활성 드래그 멤버
   * @param state - 앵커의 드래그 상태
   * @param dx - 드래그 X 델타 (px)
   * @param dy - 드래그 Y 델타 (px)
   * @param crossTarget - 크로스페이지 대상 면
   * @returns 없음
   * @throws 없음
   */
  private _applyLockupReparentMove(
    anchor: LayoutFrameElement,
    state: FrameDragState,
    dx: number,
    dy: number,
    crossTarget: LayoutPageElement | null,
  ): void {
    const context = this._activeLockupDrag;
    if (!context || context.anchor !== anchor) return;
    const snapMember = this._lockupSnapMember(context);
    if (!snapMember) return;
    const union = this._lockupUnionStart(context);
    if (union.width <= 0 || union.height <= 0) return;

    const result = this._computeNewPosition(
      snapMember,
      dx,
      dy,
      union.left,
      union.top,
      { width: union.width, height: union.height },
      state,
    );
    const clamped = this._clampLockupDelta(
      context,
      result.left - union.left,
      result.top - union.top,
    );

    if (this._isLockupUnionInsideParent(context, snapMember, union, state, dx, dy)) {
      for (const member of context.members) {
        this._clearLockupMemberPreview(member, this._getOrCreateDragState(member));
        const start = context.startPositions.get(member);
        if (!start) continue;
        const left = start.left + clamped.deltaLeft;
        const top = start.top + clamped.deltaTop;
        if (member.left !== left) member.left = left;
        if (member.top !== top) member.top = top;
      }
      this._manager.refreshLockupBox();
      return;
    }

    const hadReservation = state.reparentOutside !== null;
    const reservation = state.reparentOutside
      ?? this._reserveReparentOutside(anchor, state, clamped.deltaLeft, clamped.deltaTop);
    for (const member of context.members) {
      const memberState = this._getOrCreateDragState(member);
      if (member !== anchor) {
        memberState.reparentOutside = reservation;
        this._suppressFrameHitTesting(member);
      }
      if (!hadReservation) {
        const start = context.startPositions.get(member);
        if (!start) continue;
        const left = start.left + clamped.deltaLeft;
        const top = start.top + clamped.deltaTop;
        if (member.left !== left) member.left = left;
        if (member.top !== top) member.top = top;
      }
    }

    if (
      anchor.position === 'static'
      && crossTarget !== null
      && this._snapCrossPageStaticLockupPreview(context, state, crossTarget)
    ) {
      this._manager.refreshLockupBox();
      return;
    }

    const scale = this._manager.scale;
    const translateX = (state.lastClientX - reservation.mouseStartX) / scale;
    const translateY = (state.lastClientY - reservation.mouseStartY) / scale;
    for (const member of context.members) {
      this._clearSpanInline(member);
      this._applyTransientSizePreview(member, null);
      applyHostTransform(member, { translateX, translateY });
    }
    this._manager.refreshLockupBox();
  }

  /**
   * lockup 드롭을 확정한다 (문서 1회 커밋 전 DOM 위치 확정 + 이동 이벤트).
   *
   * @param context - lockup 드래그 컨텍스트
   * @param deltaX - 드래그 X 델타 (px)
   * @param deltaY - 드래그 Y 델타 (px)
   * @returns 없음
   * @throws 없음
   */
  private _finalizeLockupDrop(
    context: {
      anchor: LayoutFrameElement;
      members: LayoutFrameElement[];
      startPositions: Map<LayoutFrameElement, { left: number; top: number }>;
    },
    deltaX: number,
    deltaY: number,
  ): void {
    const snapMember = this._lockupSnapMember(context);
    if (!snapMember) return;
    const union = this._lockupUnionStart(context);
    if (union.width <= 0 || union.height <= 0) return;
    // 드롭 확정도 프리뷰와 동일한 유니온 앵커/크기/Shift 상태를 사용해야
    // 마지막 순간에 축 고정이 풀리거나 유니온 좌상단이 어긋나지 않는다.
    const result = this._computeNewPosition(
      snapMember,
      deltaX,
      deltaY,
      union.left,
      union.top,
      { width: union.width, height: union.height },
      this._dragStates.get(context.anchor),
    );
    const clamped = this._clampLockupDelta(
      context,
      result.left - union.left,
      result.top - union.top,
    );

    for (const member of context.members) {
      const start = context.startPositions.get(member);
      if (!start) continue;
      const previousLeft = member.left;
      const previousTop = member.top;
      this._clearLockupMemberPreview(member, this._getOrCreateDragState(member));
      const left = start.left + clamped.deltaLeft;
      const top = start.top + clamped.deltaTop;
      if (member.left !== left) member.left = left;
      if (member.top !== top) member.top = top;
      if (member.left !== previousLeft || member.top !== previousTop) {
        this._manager._dispatchLayoutMove(member, previousLeft, previousTop, member.left, member.top, false);
      }
    }
  }

  /**
   * lockup 드롭을 거부하고 시작 위치로 복원한다 (개별 멤버 reparent 금지).
   *
   * Phase 3의 lockup 단위 reparent가 구현되기 전까지, 교차 컨테이너 드롭은
   * 멤버를 개별 reparent하지 않고 취소한다 — 레지스트리 `parentId`와 멤버
   * 부모가 어긋나 lockup이 소리 없이 해제되는 것을 막는다.
   *
   * @param context - lockup 드래그 컨텍스트
   * @returns 없음
   * @throws 없음
   */
  private _rejectLockupDrop(context: {
    members: LayoutFrameElement[];
    startPositions: Map<LayoutFrameElement, { left: number; top: number }>;
  }): void {
    for (const member of context.members) {
      const start = context.startPositions.get(member);
      if (!start) continue;
      this._clearLockupMemberPreview(member, this._getOrCreateDragState(member));
      member.left = start.left;
      member.top = start.top;
      this._manager._dispatchLayoutMove(member, start.left, start.top, start.left, start.top, true);
    }
  }

  /**
   * lockup 단위 reparent를 수행한다 (전 멤버 동일 컨테이너·공유 z·레지스트리 갱신).
   *
   * static은 앵커 1회 스냅 + 동일 열/행 델타, absolute는 드롭 화면 좌표를
   * 대상 컨테이너 로컬 mm로 재해석한다. union bbox가 대상에 들어가지 않으면
   * 전체를 거부하고 아무것도 변경하지 않는다.
   *
   * @param context - lockup 드래그 컨텍스트
   * @param frame - 활성 드래그 프레임(앵커)
   * @param clientX - 드롭 시점 화면 X 좌표
   * @param clientY - 드롭 시점 화면 Y 좌표
   * @returns `'moved'` 성공, `'no-target'` 동일/부적합 컨테이너, `'rejected'` 거부
   * @throws 없음 — 실패는 롤백 후 `'rejected'`로 처리한다
   */
  private _tryReparentLockup(
    context: {
      uid: string;
      anchor: LayoutFrameElement;
      members: LayoutFrameElement[];
      startPositions: Map<LayoutFrameElement, { left: number; top: number }>;
    },
    frame: LayoutFrameElement,
    clientX: number,
    clientY: number,
  ): 'moved' | 'no-target' | 'rejected' {
    const manager = this._manager;
    const newContainer = this._findReparentContainer(frame, clientX, clientY);
    if (!newContainer || newContainer === frame.parentElement) return 'no-target';
    if (newContainer instanceof LayoutTableCellElement) return 'no-target';
    if (!newContainer.id) return 'no-target';

    for (const member of context.members) {
      if (member.contains(newContainer)) return 'rejected';
    }
    const targetLockup = manager.getLockupOfFrame(newContainer.id);
    if (targetLockup && targetLockup.uid !== context.uid) return 'rejected';
    let ancestor: Element | null = newContainer.parentElement;
    while (ancestor) {
      if (ancestor instanceof LayoutFrameElement
        && ancestor.lockupId !== undefined
        && ancestor.lockupId !== context.uid) {
        return 'rejected';
      }
      ancestor = ancestor.parentElement;
    }

    const docHost = frame.closest('x-layout-document') as
      | (HTMLElement & { data: DocumentData; engine?: DocumentEngine })
      | null;
    if (!docHost) return 'rejected';

    const owningPage = frame.closest('x-layout-page') as LayoutPageElement | null;
    owningPage?.engine?.ensureCommitted();

    const targetModel = newContainer.model;
    const isStatic = context.anchor.position === 'static';
    if (!targetModel && isStatic) return 'no-target';

    const planned = new Map<LayoutFrameElement, { left: number; top: number }>();
    const containerRect = newContainer.getBoundingClientRect();
    let containerPaddingLeft = 0;
    let containerPaddingTop = 0;
    if (newContainer instanceof LayoutFrameElement) {
      containerPaddingLeft = newContainer.paddingLeft;
      containerPaddingTop = newContainer.paddingTop;
    }

    if (isStatic && targetModel) {
      const unionStart = this._lockupUnionStart(context);
      if (unionStart.width <= 0 || unionStart.height <= 0) return 'rejected';
      let minScreenX = Infinity;
      let minScreenY = Infinity;
      let maxScreenX = -Infinity;
      let maxScreenY = -Infinity;
      for (const member of context.members) {
        const rect = member.getBoundingClientRect();
        minScreenX = Math.min(minScreenX, rect.left);
        minScreenY = Math.min(minScreenY, rect.top);
        maxScreenX = Math.max(maxScreenX, rect.right);
        maxScreenY = Math.max(maxScreenY, rect.bottom);
      }
      const landing = staticLandingSizeMm(
        targetModel,
        Math.max(1, Math.ceil(unionStart.width)),
        Math.max(1, Math.ceil(unionStart.height)),
      );
      const { leftMm, topMm } = this._aabbCenterToOriginMm(
        (minScreenX + maxScreenX) / 2,
        (minScreenY + maxScreenY) / 2,
        containerRect,
        landing.width,
        landing.height,
      );
      const { column, line } = snapMmToGrid(
        targetModel,
        leftMm - containerPaddingLeft,
        topMm - containerPaddingTop,
      );
      const deltaColumn = column - unionStart.left;
      const deltaLine = line - unionStart.top;

      let minColumn = Infinity;
      let maxColumn = -Infinity;
      let minLine = Infinity;
      let maxLine = -Infinity;
      for (const member of context.members) {
        const start = context.startPositions.get(member);
        if (!start) return 'rejected';
        const left = start.left + deltaColumn;
        const top = start.top + deltaLine;
        planned.set(member, { left, top });
        minColumn = Math.min(minColumn, left);
        maxColumn = Math.max(maxColumn, left + member.width);
        minLine = Math.min(minLine, top);
        maxLine = Math.max(maxLine, top + member.height);
      }
      const maxLineBottom = Math.floor(
        (targetModel.editableTextHeight - targetModel.fontSize) / targetModel.lineHeight,
      ) + 1;
      if (minColumn < 0 || maxColumn > targetModel.columnCount || minLine < 0 || maxLine > maxLineBottom) {
        return 'rejected';
      }
    } else {
      const rawPlacements = new Map<LayoutFrameElement, { left: number; top: number }>();
      let minLeft = Infinity;
      let maxRight = -Infinity;
      let minTop = Infinity;
      let maxBottom = -Infinity;
      for (const member of context.members) {
        const rect = member.getBoundingClientRect();
        const widthMm = member.engine?.absWidth ?? manager.screenPxToMm(rect.width);
        const heightMm = member.engine?.absHeight ?? manager.screenPxToMm(rect.height);
        const { leftMm, topMm } = this._aabbCenterToOriginMm(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
          containerRect,
          widthMm,
          heightMm,
        );
        const left = leftMm - containerPaddingLeft;
        const top = topMm - containerPaddingTop;
        rawPlacements.set(member, { left, top });
        minLeft = Math.min(minLeft, left);
        maxRight = Math.max(maxRight, left + member.width);
        minTop = Math.min(minTop, top);
        maxBottom = Math.max(maxBottom, top + member.height);
      }
      let shiftLeft = 0;
      let shiftTop = 0;
      if (targetModel) {
        const unionWidth = maxRight - minLeft;
        const unionHeight = maxBottom - minTop;
        if (unionWidth > targetModel.editableWidth || unionHeight > targetModel.editableHeight) {
          return 'rejected';
        }
        if (minLeft < 0) shiftLeft = -minLeft;
        else if (maxRight > targetModel.editableWidth) shiftLeft = targetModel.editableWidth - maxRight;
        if (minTop < 0) shiftTop = -minTop;
        else if (maxBottom > targetModel.editableHeight) shiftTop = targetModel.editableHeight - maxBottom;
      }
      for (const [member, placement] of rawPlacements) {
        planned.set(member, { left: placement.left + shiftLeft, top: placement.top + shiftTop });
      }
    }

    const maxZ = newContainer.items.length === 0
      ? 0
      : Math.max(...newContainer.items.map(item => {
        const z = item.zIndex ?? 0;
        if (z === Z_INDEX_ROLE_AD || z === Z_INDEX_ROLE_HEADER) return 0;
        return z;
      }));
    const sharedZIndex = Math.min(maxZ + 1, Z_INDEX_MAX_LAYOUT);

    const previousParent = frame.parentElement as HTMLElement | null;
    const previousParentId = manager.getLockup(context.uid)?.parentId;
    const placements = new Map<string, { left: number; top: number; position: FramePosition }>();
    for (const member of context.members) {
      const placement = planned.get(member);
      if (!member.id || !placement) return 'rejected';
      placements.set(member.id, {
        left: placement.left,
        top: placement.top,
        position: isStatic ? 'static' : 'absolute',
      });
    }

    let docData: DocumentData | null = null;
    try {
      docHost.engine?.ensureCommitted();
      docData = docHost.engine?.extractData ?? null;
    } catch (error) {
      console.error('[layout-element] lockup reparent 문서 스냅샷 실패', error);
    }
    if (!docData) return 'rejected';

    const nextDoc = buildReparentedLockupDocument(
      docData,
      context.uid,
      newContainer.id,
      placements,
      sharedZIndex,
    );
    if (!nextDoc) return 'rejected';
    docHost.data = nextDoc;
    const memberIds = manager.getLockup(context.uid)?.memberIds ?? [];

    manager.selectLockup(context.uid, false);
    manager._dispatchLockupChange({
      operation: 'update',
      uid: context.uid,
      parentId: newContainer.id,
      memberIds,
      previousParentId,
    });

    const newAnchor = manager.getLockupMembers(context.uid).find(member => member.id === context.anchor.id);
    const anchorStart = context.startPositions.get(context.anchor);
    if (newAnchor && anchorStart) {
      manager._dispatchLayoutMove(
        newAnchor,
        anchorStart.left,
        anchorStart.top,
        newAnchor.left,
        newAnchor.top,
        false,
        newContainer as HTMLElement,
        previousParent as HTMLElement,
      );
    }
    return 'moved';
  }

  /**
   * 드래그 종료(mouseup) 이벤트 핸들러.
   *
   * 드래그를 완료하고 최종 위치를 확정한다.
   *
   * 처리 순서:
   * 1. document 레벨 리스너 제거
   * 2. 대기 중인 rAF 취소
   * 3. 영향받는 단락 일괄 재렌더링 (텍스트 회피 적용)
   * 4. 커서를 `grab`으로 복원
   * 5. **단순 클릭** (`!state.dragMoved`): `state.wasSelectedOnMouseDown`이 true이면
   *    다중 선택 축소 또는 Ctrl+클릭 토글을 위해 `EditManager.selectLayout(frame)`을
   *    호출할 수 있다. false이면 mousedown에서 이미 selectLayout이 호출되었으므로
   *    추가 작업이 없다. 이후 `_suppressLayoutClick()`으로 후속 click을 차단하고
   *    `_endLayoutDrag()`로 종료.
   * 6. **드래그** (`state.dragMoved === true`): `_suppressLayoutClick()`으로 후속
   *    click을 차단한 뒤, `_computeNewPosition()` 또는 `_tryReparent()`로 최종 위치를
   *    확정한다. 다중 선택 drag 대상이 있으면 각 frame에 대해 동일한 처리를 한다.
   * 7. `EditManager._dispatchLayoutMove()`로 이동 이벤트 발생 (각 drag 대상에 대해)
   * 8. `_endLayoutDrag()`로 드래그 세션 종료
   *
   * @param event - mouseup 마우스 이벤트
   */
  private _onMouseUp = (event: MouseEvent): void => {
    const frame = this._activeDragFrame;
    this._activeDragFrame = null;
    if (!frame) {
      this._activeLockupDrag = null;
      this._lockupDragUnits = [];
      this._restoreDragHitTesting();
      return;
    }
    const state = this._dragStates.get(frame);
    if (!state || !state.isDragging) {
      this._activeLockupDrag = null;
      this._lockupDragUnits = [];
      this._restoreDragHitTesting();
      return;
    }

    // 드롭(reparent)으로 frame이 detached되기 전에 문서 요소를 캡처한다 — 드롭 후
    // foreign overlay 재계산이 잔상(이동한 이미지의 이전 위치 회피)을 소거한다.
    const docEl = frame.closest('x-layout-document') as
      | (HTMLElement & { engine?: DocumentEngine; items?: LayoutPageElement[] })
      | null;

    event.stopPropagation();
    document.removeEventListener('mousemove', this._onMouseMove);
    document.removeEventListener('mouseup', this._onMouseUp);
    document.removeEventListener('keydown', this._onKeyDown);
    this._clearReparentHighlight();
    this._clearSnapCacheAndGuides();
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    state.isDragging = false;

    // 드래그 중 보류된 단락 재렌더링을 즉시 실행 (텍스트 회피 최종 적용)
    this._flushRerenderAffectedTextFrames(frame, state);
    frame.style.cursor = this._isFrameEditable(frame) ? 'grab' : '';

    const manager = this._manager;

    // 드래그 이동이 없었으면 (임계값 미충족 = 단순 클릭)
    if (!state.dragMoved) {
      applyHostTransform(frame, {});
      // 단순 클릭 시에는 선택 상태를 갱신한다. mousedown에서 _startDrag가
      // 미선택 frame에 대해 selectLayout을 이미 호출했을 수 있으므로, mouseup에서는
      // 그 결과를 덮어쓰지 않도록 wasSelectedOnMouseDown 플래그로 분기한다.
      //
      // - wasSelectedOnMouseDown === false (mousedown에서 selectLayout 호출됨):
      //     - 일반 클릭: mousedown에서 단일 선택으로 전환됨. mouseup에서는 추가 작업 없음
      //     - Ctrl/Meta 클릭: mousedown에서 multi-select 모드로 추가됨. mouseup에서는 추가 작업 없음
      // - wasSelectedOnMouseDown === true (mousedown에서 selectLayout 호출 안 함):
      //     - 일반 클릭 + 다중 선택 그룹의 일부: 그것만 단일로 축소
      //     - 일반 클릭 + 단일 선택: 변화 없음
      //     - Ctrl/Meta 클릭: 그것만 선택 해제 (토글)
      //
      // 비편집 가능 frame의 단순 클릭은 LayoutSelectionController가 click 이벤트로
      // 처리하지만, _startDrag가 attach된 상태(편집 모드)에서는 mousedown이 가로채져
      // mouseup에서 직접 처리해야 한다. 후속 click이 발생해도 _suppressLayoutClick으로
      // 차단된다.
      if (state.lockupUid) {
        // mousedown에서 부분 선택을 전체로 확장했다면 mouseup에서 다시 토글하지
        // 않는다(확장 직후 전체 해제되는 이중 처리 방지). 확장이 없었던 완전
        // 선택 상태에서만 Ctrl/Cmd 토글을 수행한다.
        if (!state.lockupSelectionChanged) {
          manager.selectLockup(state.lockupUid, event.ctrlKey || event.metaKey);
        }
        manager._suppressLayoutClick();
        manager._endLayoutDrag();
        this._restoreDragHitTesting();
        this._activeLockupDrag = null;
        this._lockupDragUnits = [];
        return;
      }
      if (state.wasSelectedOnMouseDown) {
        const isInMultiSelection = manager.selectedLayouts.length > 1;
        const isCtrlClick = event.ctrlKey || event.metaKey;
        if (isCtrlClick || isInMultiSelection) {
          manager._setMultiSelect(isCtrlClick);
          manager.selectLayout(frame);
          manager._setMultiSelect(false);
        }
      }
      manager._suppressLayoutClick();
      manager._endLayoutDrag();
      this._restoreDragHitTesting();
      return;
    }

    // 드래그 이동이 있었으면 후속 click 이벤트가 빈 영역 클릭으로
    // 처리되어 선택이 해제되는 것을 방지한다.
    manager._suppressLayoutClick();

    // 최종 위치 계산 및 적용
    const dragTargets = manager._getDragTargets();
    const isTopLevel = dragTargets.includes(frame);
    const deltaX = event.clientX - state.startMouseX;
    const deltaY = event.clientY - state.startMouseY;

    // 드롭 처리는 세션 정리(finally)와 분리한다 — 처리 중 오류가 발생해도
    // 잔류 transform·pointer-events·드래그 세션이 남지 않아야 프레임이 끊긴
    // 상태로 보이지 않는다 (유실 2차 방어).
    try {
      this._finalizeDrop(frame, event, dragTargets, deltaX, deltaY, isTopLevel);
    } catch (error) {
      console.error('[layout-element] 드롭 처리 중 오류:', error);
      this._clearSpanInline(frame);
      this._applySpanContentPreview(frame, state.spanStartOverride);
      this._applyTransientSizePreview(frame, null);
      applyHostTransform(frame, {});
      for (const target of dragTargets) {
        this._clearSpanInline(target);
        const targetState = this._dragStates.get(target);
        this._applySpanContentPreview(target, targetState?.spanStartOverride ?? null);
        this._applyTransientSizePreview(target, null);
        applyHostTransform(target, {});
        if (targetState) targetState.reparentOutside = null;
      }
    } finally {
      // 드롭(reparent) 후에 임시 오버레이를 해제한다 — 먼저 해제하면 대상 페이지
      // 문단이 "오버레이 없음"으로 1회 재래핑된 뒤 실제 프레임 추가로 다시 재래핑되어
      // 드롭 순간 깜빡인다. 임시 오버레이는 곧 드롭될 프레임이므로, 실제 프레임 배치
      // 후 해제하면 재래핑이 1회로 수렴해 부드럽게 전환된다.
      this._clearTransientOverlay();
      for (const target of dragTargets) {
        target.flushDragRerender();
        const targetState = this._dragStates.get(target);
        if (targetState) targetState.reparentOutside = null;
      }

      manager._endLayoutDrag();
      // 모든 드롭 처리(reparent 판정 포함) 이후에 히트 테스트 제외을 원복한다.
      this._restoreDragHitTesting();
      this._activeLockupDrag = null;
      this._lockupDragUnits = [];
    }

    // 드롭 커밋 후 foreign overlay를 재계산한다 — 리파렌트(옆 페이지 이동)는
    // 페이지 로컬 layout만 유발하고 `document.layout()`을 트리거하지 않으므로,
    // 커밋 기하로 재열거하지 않으면 이동한 이미지의 이전 위치 회피(잔상)가 남는다.
    this._refreshForeignOverlays(docEl);
  }

  /**
   * mouseup 드롭 처리 — reparent 판정(활성 frame + 다중 선택 대상)과 최종 위치 확정.
   *
    * `_onMouseUp`의 try/finally에서 세션 정리와 분리된 순수 드롭 로직이다.
    * 활성 frame과 각 다중 선택 타깃의 확정 절차는 공통 헬퍼 `_finalizeFrameDrop`가
    * 수행한다 (스팬 드롭 → reparent → 일반 move 우선순위).
    * `_tryReparent`의 롤백 결과(`reverted: true`)는 부모 변경 없음이므로
    * 취소(canceled) semantics의 `layoutMove`로 통지한다.
   *
   * @param frame - 활성 드래그 frame
   * @param event - mouseup 이벤트
   * @param dragTargets - 드래그 대상 최상위 frame 목록
   * @param deltaX - 드래그 X 델타 (px)
   * @param deltaY - 드래그 Y 델타 (px)
   * @param isTopLevel - 활성 frame이 dragTargets에 포함되는지 여부
   * @returns 없음
   */
  private _finalizeDrop(
    frame: LayoutFrameElement,
    event: MouseEvent,
    dragTargets: LayoutFrameElement[],
    deltaX: number,
    deltaY: number,
    isTopLevel: boolean,
  ): void {
    const state = this._dragStates.get(frame);
    if (!state) return;

    if (this._activeLockupDrag) {
      const context = this._activeLockupDrag;
      this._draggedDocEngine?.setControllerDraggedIds(new Set());
      const framePage = frame.closest('x-layout-page') as LayoutPageElement | null;
      const boxHit = context.unionStartRect
        ? this._boxLeftPageFromRect(context.unionStartRect, deltaX, deltaY)
        : this._boxLeftPageOf(frame, state, event.clientX, event.clientY);
      const cursorOverOther = this._isCursorOverOtherPage(frame, event.clientX, event.clientY);
      const boxDrop = boxHit !== null && boxHit.page !== null && boxHit.page !== framePage
        ? { x: boxHit.x, y: boxHit.y }
        : null;
      const wantsReparent = this._manager.layoutEditType === 'reparent'
        || cursorOverOther
        || boxDrop !== null;
      if (!wantsReparent) {
        this._finalizeLockupDrop(context, deltaX, deltaY);
        this._finalizeMixedSelectionTargets(context.uid, frame, dragTargets, event, deltaX, deltaY, !state.crossPageActive);
        return;
      }
      const dropClientX = cursorOverOther ? event.clientX : (boxDrop ? boxDrop.x : event.clientX);
      const dropClientY = cursorOverOther ? event.clientY : (boxDrop ? boxDrop.y : event.clientY);
      const outcome = this._tryReparentLockup(context, frame, dropClientX, dropClientY);
      if (outcome === 'no-target') {
        this._finalizeLockupDrop(context, deltaX, deltaY);
        this._finalizeMixedSelectionTargets(context.uid, frame, dragTargets, event, deltaX, deltaY, !state.crossPageActive);
        return;
      }
      if (outcome === 'rejected') this._rejectLockupDrop(context);
      // reparent 계열(성공/거부)은 앵커 유닛만 시각 추종한다(§14.3). 정규
      // move에서 박스만 면을 넘어 함께 움직였다면 delta로 확정하고, 크로스페이지/
      // 리페어런트 모드에서 움직이지 않았다면 시작 상태로 복원한다 — 어느 쪽도
      // 비멤버·동반 유닛에 프리뷰 잔류를 남기지 않는다.
      if (this._manager.layoutEditType !== 'reparent' && !state.crossPageActive) {
        this._finalizeMixedSelectionTargets(context.uid, frame, dragTargets, event, deltaX, deltaY, true);
      } else {
        this._restoreMixedSelectionTargets(context.members, dragTargets);
      }
      return;
    }

    // 드롭 커밋 레이아웃 전에 transform 드래그 stale 제외를 해제한다 — 커밋된
    // 프레임이 stale 제외로 인해 형제 오버랩에서 오판정되지 않도록.
    this._draggedDocEngine?.setControllerDraggedIds(new Set());

    const unionDelta = isTopLevel && this._manager.layoutEditType !== 'reparent' && !state.crossPageActive
      ? this._computeMultiSelectUnionSnapDelta(frame, dragTargets, deltaX, deltaY, state)
      : null;

    if (unionDelta) {
      const handled = new Set<LayoutFrameElement>();
      for (const target of dragTargets) {
        if (this._isLockupUnitMember(target)) continue;
        if (target.position !== 'absolute' || target.parentElement !== frame.parentElement) continue;
        const targetState = this._getOrCreateDragState(target);
        this._clearSpanInline(target);
        applyHostTransform(target, {});
        const nextLeft = targetState.startLeft + unionDelta.deltaLeft;
        const nextTop = targetState.startTop + unionDelta.deltaTop;
        if (target.left !== nextLeft) target.left = nextLeft;
        if (target.top !== nextTop) target.top = nextTop;
        this._manager._dispatchLayoutMove(target, targetState.startLeft, targetState.startTop, target.left, target.top, false);
        handled.add(target);
      }
      const remaining = dragTargets.filter((t) => !handled.has(t));
      this._finalizeMixedSelectionTargets(null, frame, remaining, event, deltaX, deltaY, true);
      return;
    }

    const anchorReparented = isTopLevel
      ? this._finalizeFrameDrop(frame, event, state, deltaX, deltaY)
      : false;
    if (!isTopLevel) applyHostTransform(frame, {});

    // 다중 선택된 다른 frame들의 최종 위치 확정 및 이동 이벤트 발생 —
    // B-32: 활성 frame의 커밋 결과(스팬/reparent/일반)와 무관하게 항상 실행한다.
    // lockup 유닛은 reparent되지 않은 일반 move에서만 delta로 확정한다.
    this._finalizeMixedSelectionTargets(null, frame, dragTargets, event, deltaX, deltaY, !anchorReparented);
  }

  /**
   * 혼합 선택의 남은 확정 대상을 처리한다 (활성 frame/앵커 유닛 제외).
   *
   * lockup 유닛은 유니온 규칙으로 한 번에 확정하고, 비멤버 frame은 기존
   * 단일 확정 경로(`_finalizeFrameDrop`)를 그대로 탄다. `anchorUnitUid`로
   * 이미 확정된 앵커 lockup을 건너뛴다.
   *
   * @param anchorUnitUid - 이미 확정된 앵커 lockup id (없으면 null)
   * @param anchorFrame - 활성 드래그 frame
   * @param dragTargets - 드래그 대상 최상위 frame 목록
   * @param event - mouseup 이벤트
   * @param deltaX - 드래그 X 델타 (px)
   * @param deltaY - 드래그 Y 델타 (px)
   * @param includeUnits - lockup 유닛을 delta로 확정할지 여부 (일반 move만 true)
   * @returns 없음
   * @throws 없음
   */
  private _finalizeMixedSelectionTargets(
    anchorUnitUid: string | null,
    anchorFrame: LayoutFrameElement,
    dragTargets: readonly LayoutFrameElement[],
    event: MouseEvent,
    deltaX: number,
    deltaY: number,
    includeUnits: boolean,
  ): void {
    if (includeUnits) {
      for (const unit of this._lockupDragUnits) {
        if (unit.uid === anchorUnitUid) continue;
        this._finalizeLockupDrop(unit, deltaX, deltaY);
      }
    }
    for (const target of dragTargets) {
      if (target === anchorFrame || this._isLockupUnitMember(target)) continue;
      this._finalizeFrameDrop(target, event, this._getOrCreateDragState(target), deltaX, deltaY);
    }
  }

  /**
   * 드래그 중이던 프레임 하나를 시작 상태로 되돌린다 (취소·프리뷰 정리 공통).
   *
   * 걸침 인라인 박스·임시 크기 프리뷰·host transform·선언 기하를 모두 시작
   * 값으로 복원하고 `reparentOutside` 예약을 해제한다. 취소 통지와 확정 후
   * 잔류 정리가 같은 복원 규칙을 공유하도록 단일 경로로 둔다.
   *
   * @param frame - 되돌릴 대상 프레임
   * @param state - 대상의 드래그 상태 (시작 값 소유)
   * @returns 없음
   * @throws 없음
   * @example
   * ```ts
   * controller._restoreFrameToDragStart(frame, state);
   * manager._dispatchLayoutMove(frame, state.originalLeft, state.originalTop,
   *   state.originalLeft, state.originalTop, true);
   * ```
   */
  private _restoreFrameToDragStart(frame: LayoutFrameElement, state: FrameDragState): void {
    this._clearSpanInline(frame);
    this._applySpanContentPreview(frame, state.spanStartOverride);
    this._applyTransientSizePreview(frame, null);
    applyHostTransform(frame, {});
    this._applyPositionConversion(
      frame,
      state.originalPosition,
      state.originalLeft,
      state.originalTop,
      state.originalWidth,
      state.originalHeight,
    );
    state.reparentOutside = null;
  }

  /**
   * reparent 계열 확정 후 이동하지 않은 혼합 선택 대상을 시작 상태로 복원한다.
   *
   * 앵커 lockup 멤버는 호출자가 이미 reparent/원복으로 확정했으므로 제외한다.
   * 나머지(동반 lockup 멤버·비멤버)는 크로스페이지/리페어런트에서 시각 추종하지
   * 않지만, 이전 프레임의 잔류 프리뷰가 남아 있을 수 있어 무조건 복원한다.
   *
   * @param exclude - 이미 확정된 프레임(앵커 lockup 멤버 전체)
   * @param dragTargets - 드래그 대상 최상위 프레임 목록
   * @returns 없음
   * @throws 없음
   * @example
   * ```ts
   * // lockup reparent 성공 후 비멤버·동반 유닛의 프리뷰만 정리한다.
   * this._restoreMixedSelectionTargets(context.members, dragTargets);
   * ```
   */
  private _restoreMixedSelectionTargets(
    exclude: readonly LayoutFrameElement[],
    dragTargets: readonly LayoutFrameElement[],
  ): void {
    const excluded = new Set(exclude);
    for (const target of dragTargets) {
      if (excluded.has(target)) continue;
      this._restoreFrameToDragStart(target, this._getOrCreateDragState(target));
    }
  }

  /**
   * 단일 frame의 드롭을 확정한다 (mouseup — 활성/다중 선택 타깃 공통).
   *
   * 우선순위: 스팬 드롭(`_applySpanDrop` — 걸침 전환/유지) → reparent(모드·
   * 커서 앵커·상자 앵커) → 일반 move. 스팬 커밋 성공의 early return은 이
   * frame의 나머지 확정 절차만 건너뛴다 — B-32: 다중 선택 타깃 루프는
   * 호출부(`_finalizeDrop`)가 활성 커밋 결과와 무관하게 항상 실행하므로
   * 활성 스팬 커밋이 타깃을 우회할 수 없다(우회 시 타깃이 인라인 프리뷰
   * 잔채·중간 클램프 값에 방치돼 미통지·미종결이 된다). 시작 상자·시작
   * 마우스는 mousedown에서 각 frame별로 캡처된다(B-23).
   *
   * @param frame - 확정할 drag 대상 frame
   * @param event - mouseup 이벤트 (커서 좌표 소스)
   * @param state - frame의 드래그 상태
   * @param deltaX - 드래그 X 델타 (px)
   * @param deltaY - 드래그 Y 델타 (px)
   * @returns reparent로 프레임이 교체되면 true, 그 외 false
   * @throws 없음
   */
  private _finalizeFrameDrop(
    frame: LayoutFrameElement,
    event: MouseEvent,
    state: FrameDragState,
    deltaX: number,
    deltaY: number,
  ): boolean {
    const manager = this._manager;
    const previousContainer = frame.parentElement as HTMLElement | null;

    // B-21/B-32: 스팬 커밋은 시작 상자+델타로 파생하므로 인라인 프리뷰는 이후
    // 재렌더 결과를 덮지 않게 해제한다. 프리뷰(_spanDragPreviewRect)가 활성과
    // 타깃 모두에게 동일한 전환 예정 배치(스트래들)를 보여주므로 커밋도 동일
    // 인코더를 통과해야 프리뷰 ≡ 커밋이다 — 타깃만 reparent(단면 착지)로
    // 귀결되면 스트래들 프리뷰와 어긋난다.
    if (state.dragMoved && this._applySpanDrop(frame, event, state, state.startLeft, state.startTop)) {
      this._clearSpanInline(frame);
      applyHostTransform(frame, {});
      return false;
    }

    // 스팬 커밋 미수렴 드롭: 잔여 프리뷰 오버라이드가 스팬 기하를 계속 렌더하지 않도록 시작 상태로
    // 복원해야 이후 _tryReparent/일반 move의 좌표 계산이 선언 기하를 정확히 읽는다.
    this._applySpanContentPreview(frame, state.spanStartOverride);
    this._applyTransientSizePreview(frame, null);

    // reparent 모드: transform이 유지된 상태에서 _tryReparent 호출.
    // frame의 left/top은 원래 값이고, transform으로 화면 이동한 상태이므로
    // getBoundingClientRect()가 transform 반영 위치를 반환 → 새 컨테이너 기준 좌표 계산.
    // 일반 move 모드에서도 드롭 지점이 frame의 페이지가 아닌 다른 페이지면
    // 그 페이지로 reparent한다 (페이지 간 이동). 드롭 판정도 상자 기준이다(B-28)
    // — 커서가 소유 면에 남아 있어도 상자가 다른 면에 있으면 상자 중심으로
    // 컨테이너를 찾는다(역방향 드래그에서 커서 지연이 드롭을 되돌리던 결함).
    // 커서가 다른 면 위에 있으면 커서 앵커(기존 의미)를 그대로 쓰고, 상자
    // 앵커는 커서가 소유 면에 남아 있는 역방향 드래그의 폴백이다(B-28) —
    // 우선순위를 바꾸면 커서가 빈 면을 가리켜도 상자 좌단 아래 프레임으로
    // 중첩 reparent된다.
    const cursorOverOther = this._isCursorOverOtherPage(frame, event.clientX, event.clientY);
    const boxHit = this._boxLeftPageOf(frame, state, event.clientX, event.clientY);
    const framePage = frame.closest('x-layout-page');
    const boxDrop = boxHit !== null && boxHit.page !== null && boxHit.page !== framePage
      ? { x: boxHit.x, y: boxHit.y }
      : null;
    const boxLeftOffOwner = boxHit !== null && boxHit.page !== framePage;
    // B-39: reparent는 상자가 소유 면을 벗어난 뒤(상자 좌단이 거터 또는 타 면)에만
    // 열린다. 커서(그랩점)가 타 면에 있어도 상자가 소유 면에 남아 있으면(캐치 구간)
    // 잔류 no-op이어야 한다 — B-31의 "커서 ∪ 상자 좌단" 트리거가 우측 그랩 순간이동을
    // 남긴 결함. 커서 판정은 상자 좌단이 소유 면 밖일 때의 트리거와 앵커 선택
    // (커서 우선 — B-28)에만 쓴다.
    const reparentResult = state.dragMoved
      && (manager.layoutEditType === 'reparent'
        || boxDrop !== null
        || (cursorOverOther && boxLeftOffOwner))
      ? this._tryReparent(
          frame,
          cursorOverOther ? event.clientX : (boxDrop ? boxDrop.x : event.clientX),
          cursorOverOther ? event.clientY : (boxDrop ? boxDrop.y : event.clientY),
          state,
        )
      : null;

    if (reparentResult) {
      // frame가 제거되고 newFrame로 교체됨 → 선택 갱신
      this._clearSpanInline(frame);
      applyHostTransform(frame, {});
      manager.selectLayout(reparentResult.newFrame);
      if (reparentResult.reverted) {
        // 롤백 복원: 부모 변경 없음 + 드래그 시작 위치 → 취소 semantics로 통지
        manager._dispatchLayoutMove(
          reparentResult.newFrame,
          state.originalLeft, state.originalTop,
          reparentResult.newFrame.left, reparentResult.newFrame.top,
          true,
        );
      } else {
        manager._dispatchLayoutMove(
          reparentResult.newFrame, state.startLeft, state.startTop, reparentResult.newFrame.left, reparentResult.newFrame.top, false,
          reparentResult.container,
          previousContainer ?? undefined,
        );
      }
    } else {
      // reparent 실패 (부모 변경 없음): transform 초기화 후 일반 move 처리
      this._clearSpanInline(frame);
      applyHostTransform(frame, {});
      const result = this._computeNewPosition(frame, deltaX, deltaY, state.startLeft, state.startTop);
      if (frame.left !== result.left) frame.left = result.left;
      if (frame.top !== result.top) frame.top = result.top;
      manager._dispatchLayoutMove(frame, state.startLeft, state.startTop, frame.left, frame.top, false);
    }
    return reparentResult !== null;
  }

  /**
   * 드래그 중 ESC 키 이벤트 핸들러.
   *
   * ESC 키 입력 시 드래그를 취소하고 frame 위치를 원래 위치로 복원한다.
   *
   * 처리 순서:
   * 1. document 레벨 리스너 제거
   * 2. 대기 중인 rAF 취소
   * 3. 영향받는 단락 일괄 재렌더링
   * 4. 모든 드래그 대상 frame의 위치를 `original*` 값으로 복원
   * 5. `_dispatchLayoutMove()`에 `canceled: true`로 취소 이벤트 발생
   * 6. `_endLayoutDrag()`로 드래그 세션 종료
   *
   * @param event - 키보드 이벤트
   */
  private _onKeyDown = (event: KeyboardEvent): void => {
    const frame = this._activeDragFrame;
    if (!frame) return;
    const state = this._dragStates.get(frame);
    if (!state || !state.isDragging) return;
    if (event.key !== 'Escape') return;

    const docEl = frame.closest('x-layout-document') as
      | (HTMLElement & { engine?: DocumentEngine; items?: LayoutPageElement[] })
      | null;

    // stopPropagation: 드래그 취소 ESC가 window keydown 리스너(호스트의 모드 전환)
    // 까지 전파되면 모드가 select로 빠지는 부작용이 발생한다. 동작 취소만 수행하고
    // 모드는 유지되어야 하므로 전파를 차단한다. InsertController._onKeyDown와 동일 정책.
    event.preventDefault();
    event.stopPropagation();
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    document.removeEventListener('mousemove', this._onMouseMove);
    document.removeEventListener('mouseup', this._onMouseUp);
    document.removeEventListener('keydown', this._onKeyDown);
    this._clearReparentHighlight();
    this._clearSnapCacheAndGuides();
    state.isDragging = false;
    state.dragMoved = false;
    frame.style.cursor = this._isFrameEditable(frame) ? 'grab' : '';
    this._clearSpanInline(frame);
    this._applySpanContentPreview(frame, state.spanStartOverride);
    this._applyTransientSizePreview(frame, null);
    applyHostTransform(frame, {});
    this._clearTransientOverlay();
    this._clearSnapCacheAndGuides();

    const manager = this._manager;
    const lockupDrag = this._activeLockupDrag;
    if (lockupDrag) {
      for (const member of lockupDrag.members) {
        const start = lockupDrag.startPositions.get(member);
        if (!start) continue;
        this._clearLockupMemberPreview(member, this._getOrCreateDragState(member));
        member.left = start.left;
        member.top = start.top;
        member.flushDragRerender();
        manager._dispatchLayoutMove(member, start.left, start.top, start.left, start.top, true);
      }
      // 혼합 선택: 앵커 lockup만 복원하면 동반 유닛·비멤버가 드래그 중 좌표에
      // 남는다. 모든 드래그 대상의 시작 상태를 복원하고 취소를 통지한다.
      for (const target of manager._getDragTargets()) {
        if (lockupDrag.members.includes(target)) continue;
        const targetState = this._getOrCreateDragState(target);
        this._restoreFrameToDragStart(target, targetState);
        target.flushDragRerender();
        manager._dispatchLayoutMove(
          target,
          targetState.originalLeft, targetState.originalTop,
          targetState.originalLeft, targetState.originalTop,
          true,
        );
      }
      this._flushRerenderAffectedTextFrames(frame, state);
      frame.flushDragRerender();
      this._refreshForeignOverlays(docEl);
      state.reparentOutside = null;
      manager._endLayoutDrag();
      this._activeDragFrame = null;
      this._activeLockupDrag = null;
      this._lockupDragUnits = [];
      this._restoreDragHitTesting();
      return;
    }
    const dragTargets = manager._getDragTargets();
    const isTopLevel = dragTargets.includes(frame);

    // 활성 frame를 원래 위치로 복원
    if (isTopLevel) {
      this._applyPositionConversion(frame, state.originalPosition, state.originalLeft, state.originalTop, state.originalWidth, state.originalHeight);
      manager._dispatchLayoutMove(frame, state.originalLeft, state.originalTop, state.originalLeft, state.originalTop, true);
    }

    // 다중 선택된 다른 frame들도 원래 위치로 복원
    for (const target of dragTargets) {
      if (target === frame) continue;
      const targetState = this._getOrCreateDragState(target);
      this._restoreFrameToDragStart(target, targetState);
      target.flushDragRerender();
      manager._dispatchLayoutMove(
        target,
        targetState.originalLeft, targetState.originalTop,
        targetState.originalLeft, targetState.originalTop,
        true,
      );
    }
    // 좌표·스팬·트랜지언트 오버레이 복원 후 영향받는 단락 및 foreign overlay를 일괄 재렌더
    this._flushRerenderAffectedTextFrames(frame, state);
    frame.flushDragRerender();
    this._refreshForeignOverlays(docEl);
    state.reparentOutside = null;

    manager._endLayoutDrag();
    this._activeDragFrame = null;
    this._activeLockupDrag = null;
    this._lockupDragUnits = [];
    this._restoreDragHitTesting();
  }

  // ─── Resize ───────────────────────────────────────────────────

  /**
   * 리사이즈를 시작한다.
   *
   * 리사이즈 핸들에서 mousedown이 발생했을 때 호출된다.
   * 선택된 frame만 리사이즈할 수 있다.
   *
   * 처리 순서:
   * 1. 삽입 모드이면 무시
   * 2. frame가 선택되어 있지 않으면 무시
   * 3. 리사이즈 핸들 방향(top/bottom/left/right) 확인
   * 4. frame의 `FrameResizeState`를 가져오거나 생성
   * 5. 마우스 시작 좌표, frame 시작 위치/크기 기록
   * 6. `EditManager._startLayoutResize()` 호출
   * 7. 영향받는 단락 수집
   * 8. document 레벨에 `mousemove`, `mouseup`, `keydown` 리스너 등록
   *
   * @param event - mousedown 이벤트
   * @param frame - 리사이즈를 시작할 frame 요소
   */
  private _startResize(event: MouseEvent, frame: LayoutFrameElement): void {
    const manager = this._manager;
    if (manager.insertMode) return;
    if (!frame.hasAttribute('selected')) return;
    if (frame.id && manager.getLockupOfFrame(frame.id)) return;

    event.preventDefault();
    event.stopPropagation();

    const handle = this._getResizeHandle(event, frame);
    if (!handle) return;

    let state = this._resizeStates.get(frame);
    if (!state) {
      state = createResizeState();
      this._resizeStates.set(frame, state);
    }

    // 리사이즈 상태 초기화
    state.isResizing = true;
    state.handle = handle;
    state.moved = false;
    state.startMouseX = event.clientX;
    state.startMouseY = event.clientY;
    state.startLeft = frame.left;
    state.startTop = frame.top;
    state.startWidth = frame.width;
    state.startHeight = frame.height;
    state.spanStartOverride = frame.engine?.crossPageSpan ?? null;
    state.lastClientX = event.clientX;
    state.lastClientY = event.clientY;

    manager._startLayoutResize();
    frame.startDragTracking();
    // 시작 시점의 frame 부모 좌표계 AABB를 캡처한다. 리사이즈도 move 모드와 동일하게
    // AABB union으로 형제 frame 필터링이 가능하다 (resize는 frame의 width/height 변경).
    const startRect = this._getRectInParent(frame);
    state.affectedTextFrames = this._collectAffectedTextFrames(frame, startRect);

    this._activeResizeFrame = frame;
    document.addEventListener('mousemove', this._onResizeMouseMove);
    document.addEventListener('mouseup', this._onResizeMouseUp);
    document.addEventListener('keydown', this._onResizeKeyDown);
  }

  /**
   * 리사이즈 중 mousemove 이벤트 핸들러.
   *
   * `requestAnimationFrame`으로 스로틀링하여 60fps 이내로 frame 크기를 갱신한다.
   *
   * 처리 순서:
   * 1. 최신 마우스 좌표를 state에 저장
   * 2. 3px 임계값을 넘으면 `moved = true`
   * 3. 임계값 미충족 또는 rAF가 이미 스케줄링 중이면 대기
   * 4. rAF 콜백에서 `_computeNewSize()`로 새 크기/위치 계산 및 frame에 적용
   *
   * @param event - mousemove 마우스 이벤트
   */
  private _onResizeMouseMove = (event: MouseEvent): void => {
    const frame = this._activeResizeFrame;
    if (!frame) return;
    const state = this._resizeStates.get(frame);
    if (!state || !state.isResizing) return;

    state.lastClientX = event.clientX;
    state.lastClientY = event.clientY;
    state.shiftKey = event.shiftKey;
    const deltaX = event.clientX - state.startMouseX;
    const deltaY = event.clientY - state.startMouseY;

    // 3px 임계값: 단순 클릭과 실제 리사이즈를 구분한다
    if (!state.moved && (Math.abs(deltaX) > 3 || Math.abs(deltaY) > 3)) {
      state.moved = true;
    }
    if (!state.moved) return;
    if (state.rafId !== null) return;

    state.rafId = requestAnimationFrame(() => {
      state.rafId = null;
      const dx = state.lastClientX - state.startMouseX;
      const dy = state.lastClientY - state.startMouseY;
      // 걸침 프리뷰(C-5/B-36): 전 방향 핸들에서 인코더+해석기가 산출한 렌더
      // 사각형을 호스트 inline 박스에만 반영한다(엔진/자식 무개입, C-3 준수).
      const spanPreview = this._spanResizePreview(frame, state, dx, dy);
      if (spanPreview) {
        this._applySpanInline(frame, spanPreview.rect);
        // B-36 텍스트 리플로우: 스팬 텍스트를 예정 기하로 재래핑해 비걸침과
        // 동등한 실시간 콘텐츠 프리뷰를 보인다(단일 스팬 타깃, doc.layout 0회).
        this._applySpanContentPreview(frame, spanPreview.override);
        return;
      }
      this._clearSpanInline(frame);
      this._applySpanContentPreview(frame, state.spanStartOverride);
      const { left, top, width, height } = this._computeNewSize(frame, state, dx, dy);
      const prevLeft = frame.left;
      const prevTop = frame.top;
      const prevWidth = frame.width;
      const prevHeight = frame.height;
      if (left !== frame.left) frame.left = left;
      if (top !== frame.top) frame.top = top;
      if (width !== frame.width) frame.width = width;
      if (height !== frame.height) frame.height = height;
      const deltaLeft = frame.left - prevLeft;
      const deltaTop = frame.top - prevTop;
      const deltaWidth = frame.width - prevWidth;
      const deltaHeight = frame.height - prevHeight;
      this._applyMultiResize(frame, deltaLeft, deltaTop, deltaWidth, deltaHeight);

      // 비걸침 리사이즈도 스팬 소유 면(건넌 면)의 foreign 오버랩을 실시간 갱신한다.
      this._refreshForeignOverlayDuringDrag(frame);

      // 리사이즈로 프레임 위치/크기가 바뀌면 스레드 연결선이 실시간 추종하도록 갱신한다.
      this._manager.refreshThreadConnectors();
      this._updateDragPageSpanFromFrame(frame);
    });
  }

  /**
   * 리사이즈 종료(mouseup) 이벤트 핸들러.
   *
   * 리사이즈를 완료하고 최종 크기를 확정한다.
   *
   * 처리 순서:
   * 1. document 레벨 리스너 제거
   * 2. 대기 중인 rAF 취소
   * 3. 영향받는 단락 일괄 재렌더링
   * 4. `EditManager._endLayoutResize()` 호출
   * 5. 리사이즈 이동이 없었으면(클릭만) 종료
   * 6. 최종 크기 계산 및 적용
   * 7. `_dispatchLayoutResize()`로 리사이즈 이벤트 발생
   *
   * @param event - mouseup 마우스 이벤트
   */
  private _onResizeMouseUp = (event: MouseEvent): void => {
    const frame = this._activeResizeFrame;
    this._activeResizeFrame = null;
    if (!frame) return;
    const state = this._resizeStates.get(frame);
    if (!state || !state.isResizing) return;

    event.stopPropagation();
    document.removeEventListener('mousemove', this._onResizeMouseMove);
    document.removeEventListener('mouseup', this._onResizeMouseUp);
    document.removeEventListener('keydown', this._onResizeKeyDown);
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    state.isResizing = false;
    this._clearSpanInline(frame);
    this._clearSnapCacheAndGuides();

    // 리사이즈 중 보류된 단락 재렌더링을 즉시 실행
    this._flushRerenderAffectedTextFrames(frame, state);
    frame.flushDragRerender();
    this._manager._endLayoutResize();

    // 리사이즈 이동이 없었으면 (임계값 미충족 = 단순 클릭)
    if (!state.moved) {
      state.handle = null;
      return;
    }

    // 리사이즈 이동이 있었으면 후속 click 이벤트가 빈 영역 클릭으로
    // 처리되어 선택이 해제되는 것을 방지한다.
    this._manager._suppressLayoutClick();

    // 최종 크기 계산 및 적용
    const deltaX = event.clientX - state.startMouseX;
    const deltaY = event.clientY - state.startMouseY;
    const computedSize = this._computeNewSize(frame, state, deltaX, deltaY);
    const spanSize = this._applySpanResize(frame, state, event, computedSize);
    if (!spanSize) this._applySpanContentPreview(frame, state.spanStartOverride);
    const { left, top, width, height } = spanSize ?? computedSize;
    // 재부모(reparent) 시 _applySpanPlacement가 새 frame을 생성해 배치하므로,
    // delta/dispatch는 구(舊·detached) frame이 아닌 실제 배치 frame을 대상으로
    // 해야 한다 — 구 frame으로 산출한 delta를 _applyMultiResize에 흘리면 새
    // frame에 이중 적용돼 기하가 붕괴한다(B-37).
    const applied = spanSize?.applied ?? frame;
    state.handle = null;
    const prevLeft = applied.left;
    const prevTop = applied.top;
    const prevWidth = applied.width;
    const prevHeight = applied.height;
    if (left !== applied.left) applied.left = left;
    if (top !== applied.top) applied.top = top;
    if (width !== applied.width) applied.width = width;
    if (height !== applied.height) applied.height = height;
    const deltaLeft = applied.left - prevLeft;
    const deltaTop = applied.top - prevTop;
    const deltaWidth = applied.width - prevWidth;
    const deltaHeight = applied.height - prevHeight;
    this._applyMultiResize(applied, deltaLeft, deltaTop, deltaWidth, deltaHeight);
    if (!spanSize) this._refreshForeignOverlayDuringDrag(applied);

    this._manager._dispatchLayoutResize(
      applied,
      state.startLeft, state.startTop, state.startWidth, state.startHeight,
      left, top, width, height,
      false,
    );
  }

  /**
   * 리사이즈 중 ESC 키 이벤트 핸들러.
   *
   * ESC 키 입력 시 리사이즈를 취소하고 frame 크기를 원래 크기로 복원한다.
   *
   * 처리 순서:
   * 1. document 레벨 리스너 제거
   * 2. 대기 중인 rAF 취소
   * 3. 영향받는 단락 일괄 재렌더링
   * 4. frame의 위치/크기를 `start*` 값으로 복원
   * 5. `_dispatchLayoutResize()`에 `canceled: true`로 취소 이벤트 발생
   *
   * @param event - 키보드 이벤트
   */
  private _onResizeKeyDown = (event: KeyboardEvent): void => {
    const frame = this._activeResizeFrame;
    if (!frame) return;
    const state = this._resizeStates.get(frame);
    if (!state || !state.isResizing) return;
    if (event.key !== 'Escape') return;

    const docEl = frame.closest('x-layout-document') as
      | (HTMLElement & { engine?: DocumentEngine; items?: LayoutPageElement[] })
      | null;

    // stopPropagation: 리사이즈 취소 ESC가 window keydown 리스너(호스트 모드 전환)까지
    // 전파되면 모드가 select로 빠진다. _onKeyDown(드래그 취소)과 동일 정책.
    event.preventDefault();
    event.stopPropagation();
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    document.removeEventListener('mousemove', this._onResizeMouseMove);
    document.removeEventListener('mouseup', this._onResizeMouseUp);
    document.removeEventListener('keydown', this._onResizeKeyDown);
    state.isResizing = false;
    state.handle = null;
    this._clearSpanInline(frame);
    this._applySpanContentPreview(frame, state.spanStartOverride);
    this._manager._endLayoutResize();
    this._clearSnapCacheAndGuides();

    // 원래 크기로 복원
    if (frame.left !== state.startLeft) frame.left = state.startLeft;
    if (frame.top !== state.startTop) frame.top = state.startTop;
    if (frame.width !== state.startWidth) frame.width = state.startWidth;
    if (frame.height !== state.startHeight) frame.height = state.startHeight;
    // 크기·스팬 복원 후 영향받는 단락 및 foreign overlay를 일괄 재렌더
    this._flushRerenderAffectedTextFrames(frame, state);
    frame.flushDragRerender();
    this._refreshForeignOverlays(docEl);

    this._manager._dispatchLayoutResize(
      frame,
      state.startLeft, state.startTop, state.startWidth, state.startHeight,
      state.startLeft, state.startTop, state.startWidth, state.startHeight,
      true,
    );
    this._activeResizeFrame = null;
  }

  // ─── Position Calculation (migrated from frame.element.ts) ──────

  /**
   * 픽셀 델타와 시작 위치를 받아 드래그 후의 새 위치를 계산한다.
   *
   * position 모드에 따라 다른 스냅/클램핑 규칙이 적용된다:
   *
   * - **absolute 모드 (문서 직계 자식)**: 클램핑 없이 자유 이동. 음수 좌표 허용.
   * - **absolute 모드 (다른 프레임 안)**: 부모 편집 영역 내로 클램핑.
   * - **static 모드**: 컬럼/라인 스냅. 가장 가까운 컬럼 인덱스로 스냅하고
   *   편집 영역을 벗어나지 않도록 클램핑한다.
   *
   * @param frame - 위치를 이동할 frame 요소
   * @param deltaPxX - 마우스 가로 이동량 (픽셀)
   * @param deltaPxY - 마우스 세로 이동량 (픽셀)
    * @param startLeft - 드래그 시작 left 값. 생략 시 frame의 `FrameDragState.startLeft` 사용
   * @param startTop - 드래그 시작 top 값. 생략 시 frame의 `FrameDragState.startTop` 사용
   * @param sizeOverride - lockup 유니온 bbox 크기. 생략 시 frame 자체 크기 사용
   * @param interactionState - Shift 축 고정을 읽을 실제 드래그 상태. 생략 시 frame 상태 사용
   * @returns 새 위치 `{ left, top }`
   */
  private _computeNewPosition(
    frame: LayoutFrameElement,
    deltaPxX: number,
    deltaPxY: number,
    startLeft?: number,
    startTop?: number,
    sizeOverride?: { width: number; height: number },
    interactionState?: FrameDragState,
  ): { left: number; top: number } {
    const state = interactionState ?? this._dragStates.get(frame);
    const width = sizeOverride?.width ?? frame.width;
    const height = sizeOverride?.height ?? frame.height;
    const sLeft = startLeft ?? (state ? state.startLeft : frame.left);
    const sTop = startTop ?? (state ? state.startTop : frame.top);
    const manager = this._manager;
    let deltaMmX = manager.screenDeltaToMm(deltaPxX);
    let deltaMmY = manager.screenDeltaToMm(deltaPxY);

    // 회전 프레임 드래그 역변환: left/top은 **부모 로컬 좌표계**이므로 클라이언트
    // 델타를 부모 로컬로 강등할 때는 **부모**의 회전만 역회전해야 한다. 프레임 자체
    // 회전은 중심 기준이라 left/top 병진에 무관하며, 소유 프레임 absTransformS(자신
    // 회전 포함)를 쓰면 자체 회전이 이중 역회전되어 드래그 방향이 어긋난다.
    const rotated = inverseRotateDelta(frame.engine?.parent.absTransform, deltaMmX, deltaMmY);
    deltaMmX = rotated.dx;
    deltaMmY = rotated.dy;

    const isPageChild = frame.parentElement?.type === 'page';

    if (frame.position === 'absolute') {
      // Shift 누름 시 주축(수평/수직) 제한. 축은 첫 유의미 이동 시 한 번 결정되어
      // 드래그 종료 시까지 유지된다 (사용자 의도치 않은 축 전환 방지).
      let dxMm = deltaMmX;
      let dyMm = deltaMmY;
      if (state?.shiftKey) {
        if (state.lockAxis === null) {
          if (Math.abs(deltaMmX) >= 1 || Math.abs(deltaMmY) >= 1) {
            state.lockAxis = Math.abs(deltaMmX) >= Math.abs(deltaMmY) ? 'x' : 'y';
          }
        }
        if (state.lockAxis === 'x') dyMm = 0;
        else if (state.lockAxis === 'y') dxMm = 0;
      }
      // 문서 직계 자식 absolute 요소는 편집 영역 밖으로 자유롭게 이동 가능
      if (isPageChild) {
        const raw = { left: sLeft + dxMm, top: sTop + dyMm };
        if (!manager.snapEnabled) {
          this._manager.clearSmartGuides();
          return raw;
        }
        return this._snapAbsoluteMoveForFrame(
          frame,
          raw.left,
          raw.top,
          width,
          height,
          manager.screenPxToMm(SNAP_THRESHOLD_PX),
          !!sizeOverride,
        );
      }

      // parentWidth/parentHeight는 editableWidth/editableHeight로부터 온 값으로
      // 이미 부모의 padding이 차감되어 있다. 따라서 padding을 다시 빼면 이중 차감이 된다.
      // absolute frame는 mm 단위로 자유롭게 이동하므로 부모의 실제 콘텐츠 영역 하단까지
      // 이동할 수 있어야 한다. editableHeight는 lineHeight 배수로 버림되어 있어
      // 부모 하단이 라인 중간에 걸친 경우 editableHeight보다 더 아래로 갈 수 없었다.
      // parentModel.contentHeight(= height - paddingTop - paddingBottom)를 사용하여
      // 부모의 실제 하단까지 이동할 수 있도록 한다.
      const parentModel = frame.parentModel ?? null;
      // 회전 프레임 클램프 (EDITING_LAYOUT.md § 9.1.4): static 클램프는 스켈레톤(로컬) 그대로 —
      // RULES §1.8 원칙 유지. absolute 드래그 클램프는 회전 AABB가 부모를 벗어나는
      // 것을 방지해야 한다(page-mount footprint/가상화 히스테리시스/인쇄 블리드) —
      // 스켈레톤 rect 대비 쿼드 AABB의 오버행(확장분)만큼 max를 넓히고 min을
      // 좁힌다. 스켈레톤 기준 오버행은 중심 기준 대칭(중심 회전)이므로 확장분/2.
      let overhangW = 0;
      let overhangH = 0;
      if (frame.rotation !== undefined && frame.engine) {
        const aabb = frame.engine.rotatedAabbOf();
        overhangW = Math.max(0, aabb.absWidth - frame.absWidth);
        overhangH = Math.max(0, aabb.absHeight - frame.absHeight);
      }
      const maxLeft = Math.max(0, (frame.inheritStyle?.parentWidth || 0) - width + overhangW / 2);
      const maxTop = parentModel
        ? Math.max(0, parentModel.contentHeight - height + overhangH / 2)
        : Math.max(0, (frame.inheritStyle?.parentHeight || 0) - height + overhangH / 2);
      const clamped = {
        left: Math.max(0, Math.min(maxLeft, sLeft + dxMm)),
        top: Math.max(0, Math.min(maxTop, sTop + dyMm)),
      };
      if (!manager.snapEnabled) {
        this._manager.clearSmartGuides();
        return clamped;
      }
      const snapped = this._snapAbsoluteMoveForFrame(
        frame,
        clamped.left,
        clamped.top,
        width,
        height,
        manager.screenPxToMm(SNAP_THRESHOLD_PX),
        !!sizeOverride,
      );
      // 스냅 후에도 부모 경계를 벗어나지 않도록 재클램핑
      return {
        left: Math.max(0, Math.min(maxLeft, snapped.left)),
        top: Math.max(0, Math.min(maxTop, snapped.top)),
      };
    }

    // static 모드: 컬럼/라인 스냅 적용
    const parentModel = frame.parentModel;
    if (!parentModel) {
      return { left: sLeft, top: sTop };
    }

    const { columnCoords, lineHeight, columnCount, fontSize } = parentModel;
    const editableTextHeight = parentModel.editableTextHeight;
    const startX = columnCoords[sLeft].x1;
    const startY = columnCoords[sLeft].y1 + lineHeight * sTop;

    // Shift 누름 시 주축(수평/수직) 제한. 축은 첫 유의미 이동 시 한 번 결정되어
    // 드래그 종료 시까지 유지된다.
    let dxMm = deltaMmX;
    let dyMm = deltaMmY;
    if (state?.shiftKey) {
      if (state.lockAxis === null) {
        if (Math.abs(deltaMmX) >= 1 || Math.abs(deltaMmY) >= 1) {
          state.lockAxis = Math.abs(deltaMmX) >= Math.abs(deltaMmY) ? 'x' : 'y';
        }
      }
      if (state.lockAxis === 'x') dyMm = 0;
      else if (state.lockAxis === 'y') dxMm = 0;
    }
    const newLeftMm = startX + dxMm;
    const newTopMm = startY + dyMm;

    // static frame 렌더링 원칙: 프레임 높이 N라인 = (N-1)*lineHeight + fontSize.
    // 즉, 마지막 라인의 line gap(= lineHeight - fontSize)은 렌더링에서 제외된다.
    // 드래그 클램핑도 이 원칙을 따라야 한다:
    //   (top + height - 1) * lineHeight + fontSize ≤ editableTextHeight
    //   top ≤ (editableTextHeight - fontSize) / lineHeight - height + 1
    const maxTop = Math.max(0, Math.floor((editableTextHeight - fontSize) / lineHeight) - height + 1);

    if (!manager.snapEnabled) {
      // 스냅 비활성화: 컬럼/라인을 정수로 반올림하되 자유 배치
      const avgColWidth = parentModel.editableWidth / parentModel.columnCount;
      const freeLeft = Math.max(0, Math.min(columnCount - width, Math.round((newLeftMm - columnCoords[0]!.x1) / avgColWidth)));
      const freeTop = Math.max(0, Math.min(maxTop, Math.round((newTopMm - columnCoords[freeLeft]!.y1) / lineHeight)));
      return { left: freeLeft, top: freeTop };
    }

    // 가장 가까운 컬럼 인덱스 찾기 (스냅)
    let newLeft = 0;
    let minDist = Infinity;
    for (let i = 0; i <= columnCount - width; i++) {
      const dist = Math.abs(newLeftMm - columnCoords[i]!.x1);
      if (dist < minDist) {
        minDist = dist;
        newLeft = i;
      }
    }
    newLeft = Math.max(0, Math.min(columnCount - width, newLeft));

    // 세로 라인 스냅 및 클램핑
    const newTop = Math.max(0, Math.min(maxTop, Math.round((newTopMm - columnCoords[newLeft]!.y1) / lineHeight)));

    return { left: newLeft, top: newTop };
  }

  private _clearSnapCacheAndGuides(): void {
    this._snapContextCache.clear();
    this._manager.clearSmartGuides();
    this._emitDragPageSpan([]);
  }

  private _emitDragPageSpan(pageIds: string[]): void {
    if (
      pageIds.length === this._lastDragSpanPageIds.length
      && pageIds.every((id, i) => id === this._lastDragSpanPageIds[i])
    ) {
      return;
    }
    this._lastDragSpanPageIds = pageIds;
    this._manager._dispatchDragPageSpanChange(pageIds);
  }

  private _updateDragPageSpanFromFrame(frame: LayoutFrameElement): void {
    const docEl = frame.closest('x-layout-document');
    if (!docEl) return;
    const ownerPage = frame.closest('x-layout-page') as LayoutPageElement | null;
    const frameRect = frame.getBoundingClientRect();
    if (frameRect.width <= 0 || frameRect.height <= 0) return;

    const pageIds: string[] = [];
    const seen = new Set<string>();
    const pages = getMountedPages(docEl);
    for (const page of pages) {
      if (!page.id) continue;
      if (page === ownerPage) {
        seen.add(page.id);
        pageIds.push(page.id);
        continue;
      }
      const pRect = page.getBoundingClientRect();
      const overlapX = Math.min(frameRect.right, pRect.right) - Math.max(frameRect.left, pRect.left);
      const overlapY = Math.min(frameRect.bottom, pRect.bottom) - Math.max(frameRect.top, pRect.top);
      if (overlapX > 0.5 && overlapY > 0.5 && !seen.has(page.id)) {
        seen.add(page.id);
        pageIds.push(page.id);
      }
    }
    if (pageIds.length > 1) {
      this._emitDragPageSpan(pageIds);
    } else {
      this._emitDragPageSpan([]);
    }
  }

  private _collectExcludeIds(frame: LayoutFrameElement): Set<string> {
    const excludeIds = new Set<string>();
    if (frame.id) excludeIds.add(frame.id);
    if (this._activeLockupDrag) {
      for (const m of this._activeLockupDrag.members) {
        if (m.id) excludeIds.add(m.id);
      }
    }
    for (const unit of this._lockupDragUnits) {
      for (const m of unit.members) {
        if (m.id) excludeIds.add(m.id);
      }
    }
    if (this._manager.selectedLayouts.length > 1) {
      for (const sel of this._manager.selectedLayouts) {
        if (sel.id) excludeIds.add(sel.id);
      }
    }
    return excludeIds;
  }

  private _getSnapContext(frame: LayoutFrameElement): ContainerSnapContext | null {
    const parent: Element | null = frame.parentElement;
    if (
      !(parent instanceof LayoutPageElement)
      && !(parent instanceof LayoutFrameElement)
      && !(parent instanceof LayoutTableCellElement)
    ) {
      return null;
    }
    return this._getSnapContextForContainer(parent, frame);
  }

  private _getSnapContextForContainer(
    container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement,
    frame: LayoutFrameElement,
  ): ContainerSnapContext {
    const cached = this._snapContextCache.get(container);
    if (cached) return cached;
    const ctx = collectContainerSnapCandidates(container, this._manager, this._collectExcludeIds(frame));
    this._snapContextCache.set(container, ctx);
    return ctx;
  }

  private _snapAbsoluteMoveForFrame(
    frame: LayoutFrameElement,
    left: number,
    top: number,
    width: number,
    height: number,
    thresholdMm: number,
    isUnionOverride: boolean,
  ): { left: number; top: number } {
    const ctx = this._getSnapContext(frame);
    if (!ctx) return { left, top };

    if (!isUnionOverride && (frame.rotation ?? 0) !== 0 && frame.engine) {
      const aabb = frame.engine.rotatedAabbOf();
      const overhangW = Math.max(0, aabb.absWidth - frame.absWidth);
      const overhangH = Math.max(0, aabb.absHeight - frame.absHeight);
      const aabbRect = {
        left: left - overhangW / 2,
        top: top - overhangH / 2,
        width: width + overhangW,
        height: height + overhangH,
      };
      const snapped = snapAbsoluteMove(aabbRect, ctx.candidates, thresholdMm, ctx.parentOffsetInPage);
      ctx.pageEl?.setSmartGuides(snapped.activeGuides);
      return {
        left: left + (snapped.left - aabbRect.left),
        top: top + (snapped.top - aabbRect.top),
      };
    }

    const snapped = snapAbsoluteMove(
      { left, top, width, height },
      ctx.candidates,
      thresholdMm,
      ctx.parentOffsetInPage,
    );
    ctx.pageEl?.setSmartGuides(snapped.activeGuides);
    return { left: snapped.left, top: snapped.top };
  }

  private _computeMultiSelectUnionSnapDelta(
    anchorFrame: LayoutFrameElement,
    dragTargets: readonly LayoutFrameElement[],
    dxPx: number,
    dyPx: number,
    interactionState: FrameDragState,
  ): { deltaLeft: number; deltaTop: number } | null {
    if (!this._manager.snapEnabled) return null;
    const absMembers = dragTargets.filter(
      (t) => !this._isLockupUnitMember(t) && t.position === 'absolute' && t.parentElement === anchorFrame.parentElement,
    );
    if (absMembers.length <= 1) return null;

    let minLeft = Infinity;
    let minTop = Infinity;
    let maxRight = -Infinity;
    let maxBottom = -Infinity;
    for (const member of absMembers) {
      const mState = this._getOrCreateDragState(member);
      let overhangW = 0;
      let overhangH = 0;
      if ((member.rotation ?? 0) !== 0 && member.engine) {
        const aabb = member.engine.rotatedAabbOf();
        overhangW = Math.max(0, aabb.absWidth - member.absWidth);
        overhangH = Math.max(0, aabb.absHeight - member.absHeight);
      }
      minLeft = Math.min(minLeft, mState.startLeft - overhangW / 2);
      minTop = Math.min(minTop, mState.startTop - overhangH / 2);
      maxRight = Math.max(maxRight, mState.startLeft + member.absWidth + overhangW / 2);
      maxBottom = Math.max(maxBottom, mState.startTop + member.absHeight + overhangH / 2);
    }
    if (!Number.isFinite(minLeft) || !Number.isFinite(minTop)) return null;

    const unionWidth = Math.max(0, maxRight - minLeft);
    const unionHeight = Math.max(0, maxBottom - minTop);
    const snappedUnion = this._computeNewPosition(
      anchorFrame,
      dxPx,
      dyPx,
      minLeft,
      minTop,
      { width: unionWidth, height: unionHeight },
      interactionState,
    );
    return {
      deltaLeft: snappedUnion.left - minLeft,
      deltaTop: snappedUnion.top - minTop,
    };
  }

  private _snapAbsoluteResizeForFrame(
    frame: LayoutFrameElement,
    handle: 'top' | 'bottom' | 'left' | 'right' | 'nw' | 'ne' | 'sw' | 'se',
    startRect: { left: number; top: number; width: number; height: number },
    currentRect: { left: number; top: number; width: number; height: number },
    thresholdMm: number,
    options: {
      aspectRatio?: number;
      minWidth: number;
      minHeight: number;
      maxLeft: number;
      maxTop: number;
      maxRight: number;
      maxBottom: number;
    },
  ): { left: number; top: number; width: number; height: number } {
    const ctx = this._getSnapContext(frame);
    if (!ctx) return currentRect;

    const rotation = frame.rotation ?? 0;
    if (rotation !== 0 && frame.engine) {
      const snappedRotated = snapRotatedAbsoluteResize(
        handle,
        rotation,
        startRect,
        currentRect,
        ctx.candidates,
        thresholdMm,
        {
          ...options,
          parentOffsetInPage: ctx.parentOffsetInPage,
        },
      );
      ctx.pageEl?.setSmartGuides(snappedRotated.activeGuides);
      return {
        left: snappedRotated.left,
        top: snappedRotated.top,
        width: snappedRotated.width,
        height: snappedRotated.height,
      };
    }

    const snapped = snapAbsoluteResize(
      handle,
      startRect,
      currentRect,
      ctx.candidates,
      thresholdMm,
      {
        ...options,
        parentOffsetInPage: ctx.parentOffsetInPage,
      },
    );
    ctx.pageEl?.setSmartGuides(snapped.activeGuides);
    return {
      left: snapped.left,
      top: snapped.top,
      width: snapped.width,
      height: snapped.height,
    };
  }

  /**
   * 픽셀 델타를 받아 리사이즈 방향에 따라 새 크기와 위치를 계산한다.
   *
   * position 모드와 핸들 방향에 따라 다른 스냅/클램핑 규칙이 적용된다:
   *
   * - **absolute 모드**: mm 단위로 직접 크기 변경. 부모 편집 영역 내로 클램핑.
   * - **static 모드**: 컬럼/라인 단위로 스냅. 컬럼 개수와 라인 수를 정수로 반올림.
   *
   * 각 핸들 방향의 동작:
   * - `right`: 우측 핸들. width만 변경. left/top/height 유지.
   * - `left`: 좌측 핸들. width와 left가 함께 변경 (우측 끝이 고정).
   * - `bottom`: 하단 핸들. height만 변경. left/top/width 유지.
   * - `top`: 상단 핸들. height와 top이 함께 변경 (하단 끝이 고정).
   *
   * @param frame - 크기를 변경할 frame 요소
   * @param state - frame의 리사이즈 상태
   * @param deltaPxX - 마우스 가로 이동량 (픽셀)
   * @param deltaPxY - 마우스 세로 이동량 (픽셀)
   * @returns 스냅/클램핑이 적용된 새 위치와 크기 `{ left, top, width, height }`
   */
  private _computeNewSize(
    frame: LayoutFrameElement,
    state: FrameResizeState,
    deltaPxX: number,
    deltaPxY: number,
  ): { left: number; top: number; width: number; height: number } {
    const handle = state.handle;
    const sLeft = state.startLeft;
    const sTop = state.startTop;
    const sWidth = state.startWidth;
    const sHeight = state.startHeight;

    if (!handle) return { left: sLeft, top: sTop, width: sWidth, height: sHeight };

    // 하위 요소들의 mm 기준 최대 right/bottom을 계산하여 줄이기 시 차단 기준으로 사용
    const childMinRightMm = this._computeChildMinRightMm(frame);
    const childMinBottomMm = this._computeChildMinBottomMm(frame);

    // 최소 크기: static 1단/1라인, absolute 5mm/5mm. 하위 요소 차단값과 비교해 더 큰 값을 사용.
    const isAbs = frame.position === 'absolute';
    const minSizeW = isAbs ? 5 : 1;
    const minSizeH = isAbs ? 5 : 1;
    const effectiveMinW = Math.max(minSizeW, childMinRightMm);
    const effectiveMinH = Math.max(minSizeH, childMinBottomMm);

    // RC-4 역회전 강등 (EDITING_LAYOUT.md § 9.1.2): 리사이즈 핸들은 프레임의 회전된
    // 로컬 축(Σθ = 조상+자기)을 따라 움직이므로 자기 absTransform(Σθ 포함)의 역으로
    // 화면 델타를 선언(S) 공간 델타로 강등한다. 회전 0이면 inverseRotateDelta가 항등이라
    // 기존 경로와 byte-identical (RC-3).
    const manager = this._manager;
    const rawDx = manager.screenDeltaToMm(deltaPxX);
    const rawDy = manager.screenDeltaToMm(deltaPxY);
    const localDelta = inverseRotateDelta(frame.engine?.absTransform, rawDx, rawDy);
    const deltaMmX = localDelta.dx;
    const deltaMmY = localDelta.dy;

    if (frame.position === 'absolute') {
      // parentWidth/parentHeight는 editableWidth/editableHeight로부터 온 값으로
      // 이미 부모의 padding이 차감되어 있다. 따라서 padding을 다시 빼면 이중 차감이 된다.
      const parentW = frame.inheritStyle?.parentWidth || 0;
      const parentModel = frame.parentModel ?? null;
      // absolute frame의 하단 클램핑은 contentHeight(= height - paddingTop - paddingBottom)를 기준으로 한다.
      // editableHeight는 lineHeight 배수로 버림되어 부모 하단이 라인 중간에 걸친 경우
      // 더 아래로 확장할 수 없었다. contentHeight를 사용하여 부모의 실제 하단까지 확장 가능하다.
      const parentH = parentModel
        ? parentModel.contentHeight
        : (frame.inheritStyle?.parentHeight || 0);
      const thresholdMm = manager.screenPxToMm(SNAP_THRESHOLD_PX);
      const snapEnabled = manager.snapEnabled;

      // 회전 AABB 클램프 (EDITING_LAYOUT.md § 9.1.4): 회전 프레임은 선언 rect가
      // 부모 안이어도 회전 AABB가 부모를 벗어날 수 있다. 이동 경로(L1566)와 동일하게
      // 쿼드 AABB 오버행/2만큼 상/하한을 확장한다. 회전 0이면 0 → 기존 경로와 byte-identical.
      // ⚠️ (리뷰 A-4/R-9) 오버행은 **호출 시점 프레임 크기**의 rotatedAabbOf()로 계산한다.
      // 드래그 중 rAF 프리뷰가 직전 후보 크기를 프레임에 커밋하므로 오버행은 후보 크기를
      // 추적해 A-4가 요구한 "후보 크기 기준" 상한의 고정점
      // W* = (2·(parentW−sLeft) + H·|sinΣθ|)/(3−|cosΣθ|)에 수렴한다 (V2-5 실측 정합).
      // mouseup은 항상 전체 델타로 재계산하므로 최종 커밋도 동일 고정점에 착지한다.
      let overhangW = 0;
      let overhangH = 0;
      if ((frame.rotation ?? 0) !== 0 && frame.engine) {
        const aabb = frame.engine.rotatedAabbOf();
        overhangW = Math.max(0, aabb.absWidth - frame.absWidth);
        overhangH = Math.max(0, aabb.absHeight - frame.absHeight);
      }
      const startRect = { left: sLeft, top: sTop, width: sWidth, height: sHeight };
      const resizeSnapOpts = {
        minWidth: effectiveMinW,
        minHeight: effectiveMinH,
        maxLeft: -overhangW / 2,
        maxTop: -overhangH / 2,
        maxRight: parentW + overhangW / 2,
        maxBottom: parentH + overhangH / 2,
      };
      const finalize = (result: { left: number; top: number; width: number; height: number }) =>
        this._finalizeAbsoluteResize(frame, handle, sLeft, sTop, sWidth, sHeight, result, parentW, parentH, overhangW, overhangH);

      switch (handle) {
        case 'right': {
          const maxWidth = parentW - sLeft + overhangW / 2;
          const rawWidth = sWidth + deltaMmX;
          const minWidth = effectiveMinW;
          const width = Math.max(minWidth, Math.min(maxWidth, rawWidth));
          const result = { left: sLeft, top: sTop, width, height: sHeight };
          if (!snapEnabled) {
            this._manager.clearSmartGuides();
            return finalize(result);
          }
          return finalize(this._snapAbsoluteResizeForFrame(frame, 'right', startRect, result, thresholdMm, resizeSnapOpts));
        }
        case 'left': {
          const maxWidth = sLeft + sWidth;
          const rawWidth = sWidth - deltaMmX;
          const minWidth = effectiveMinW;
          const width = Math.max(minWidth, Math.min(maxWidth, rawWidth));
          const left = Math.max(-overhangW / 2, Math.min(sLeft + sWidth - width, sLeft + deltaMmX));
          const result = { left, top: sTop, width, height: sHeight };
          if (!snapEnabled) {
            this._manager.clearSmartGuides();
            return finalize(result);
          }
          return finalize(this._snapAbsoluteResizeForFrame(frame, 'left', startRect, result, thresholdMm, resizeSnapOpts));
        }
        case 'bottom': {
          const maxHeight = parentH - sTop + overhangH / 2;
          const rawHeight = sHeight + deltaMmY;
          const minHeight = effectiveMinH;
          const height = Math.max(minHeight, Math.min(maxHeight, rawHeight));
          const result = { left: sLeft, top: sTop, width: sWidth, height };
          if (!snapEnabled) {
            this._manager.clearSmartGuides();
            return finalize(result);
          }
          return finalize(this._snapAbsoluteResizeForFrame(frame, 'bottom', startRect, result, thresholdMm, resizeSnapOpts));
        }
        case 'top': {
          const maxHeight = sTop + sHeight;
          const rawHeight = sHeight - deltaMmY;
          const minHeight = effectiveMinH;
          const height = Math.max(minHeight, Math.min(maxHeight, rawHeight));
          const top = Math.max(-overhangH / 2, Math.min(sTop + sHeight - height, sTop + deltaMmY));
          const result = { left: sLeft, top, width: sWidth, height };
          if (!snapEnabled) {
            this._manager.clearSmartGuides();
            return finalize(result);
          }
          return finalize(this._snapAbsoluteResizeForFrame(frame, 'top', startRect, result, thresholdMm, resizeSnapOpts));
        }
        case 'nw':
        case 'ne':
        case 'sw':
        case 'se': {
          // 코너 핸들: 두 축 동시 리사이즈. 고정점은 대각 코너.
          // Shift 키 시 가로세로 비율 유지 (시작 크기 기준).
          const isLeftHandle = handle === 'nw' || handle === 'sw';
          const isTopHandle = handle === 'nw' || handle === 'ne';
          // 고정 대각점
          const fixedRight = sLeft + sWidth;
          const fixedBottom = sTop + sHeight;
          // 가로축 새 값
          const minChildW = effectiveMinW;
          const minChildH = effectiveMinH;
          let newWidth: number;
          let newLeft = sLeft;
          if (isLeftHandle) {
            newWidth = Math.max(minChildW, Math.min(fixedRight, sWidth - deltaMmX));
            newLeft = Math.max(-overhangW / 2, Math.min(fixedRight - newWidth, sLeft + deltaMmX));
          } else {
            const maxWidth = parentW - sLeft + overhangW / 2;
            newWidth = Math.max(minChildW, Math.min(maxWidth, sWidth + deltaMmX));
          }
          let newHeight: number;
          let newTop = sTop;
          if (isTopHandle) {
            newHeight = Math.max(minChildH, Math.min(fixedBottom, sHeight - deltaMmY));
            newTop = Math.max(-overhangH / 2, Math.min(fixedBottom - newHeight, sTop + deltaMmY));
          } else {
            const maxHeight = parentH - sTop + overhangH / 2;
            newHeight = Math.max(minChildH, Math.min(maxHeight, sHeight + deltaMmY));
          }
          // Shift 비례 제한 (absolute 전용)
          if (state.shiftKey && sWidth > 0 && sHeight > 0) {
            const ratio = sWidth / sHeight;
            const widthDelta = Math.abs(newWidth - sWidth);
            const heightDelta = Math.abs(newHeight - sHeight);
            if (widthDelta >= heightDelta) {
              const derivedHeight = newWidth / ratio;
              if (isTopHandle) {
                newTop = fixedBottom - derivedHeight;
                newHeight = derivedHeight;
              } else {
                newHeight = derivedHeight;
              }
            } else {
              const derivedWidth = newHeight * ratio;
              if (isLeftHandle) {
                newLeft = fixedRight - derivedWidth;
                newWidth = derivedWidth;
              } else {
                newWidth = derivedWidth;
              }
            }
            // 클램핑 재적용
            if (isLeftHandle) {
              newLeft = Math.max(-overhangW / 2, Math.min(fixedRight - minChildW, newLeft));
              newWidth = Math.max(minChildW, Math.min(fixedRight - newLeft, newWidth));
            } else {
              newWidth = Math.max(minChildW, Math.min(parentW - sLeft + overhangW / 2, newWidth));
            }
            if (isTopHandle) {
              newTop = Math.max(-overhangH / 2, Math.min(fixedBottom - minChildH, newTop));
              newHeight = Math.max(minChildH, Math.min(fixedBottom - newTop, newHeight));
            } else {
              newHeight = Math.max(minChildH, Math.min(parentH - sTop + overhangH / 2, newHeight));
            }
          }
          const cornerResult = { left: newLeft, top: newTop, width: newWidth, height: newHeight };
          if (!snapEnabled) {
            this._manager.clearSmartGuides();
            return finalize(cornerResult);
          }
          return finalize(this._snapAbsoluteResizeForFrame(
            frame,
            handle,
            startRect,
            cornerResult,
            thresholdMm,
            {
              ...resizeSnapOpts,
              ...(state.shiftKey && sWidth > 0 && sHeight > 0 && { aspectRatio: sWidth / sHeight }),
            },
          ));
        }
      }
    }

    // static 모드: 컬럼/라인 단위 스냅
    const parentModel = frame.parentModel;
    if (!parentModel) return { left: sLeft, top: sTop, width: sWidth, height: sHeight };

    const { columnCount, lineHeight, fontSize } = parentModel;
    const editableTextHeight = parentModel.editableTextHeight;

    // 픽셀 단위 델타를 컬럼/라인 정수 단위로 변환 (스냅)
    const deltaCols = mmToColumns(parentModel, deltaMmX);
    const deltaLines = Math.round(deltaMmY / lineHeight);
    // static frame 렌더링 원칙: (N-1)*lineHeight + fontSize.
    // 프레임 렌더링 하단이 editableTextHeight를 넘지 않도록:
    //   (height - 1) * lineHeight + fontSize ≤ editableTextHeight
    //   height ≤ (editableTextHeight - fontSize) / lineHeight + 1
    const maxLines = Math.floor((editableTextHeight - fontSize) / lineHeight) + 1;

    // static: mm 기준 하위 요소 최대 right/bottom을 컬럼/라인 수로 역변환
    const effectiveMinCols = Math.max(1, mmToColumnsCeil(parentModel, childMinRightMm));
    const effectiveMinLines = Math.max(1, Math.ceil(childMinBottomMm / lineHeight));

    switch (handle) {
      case 'right': {
        const maxWidth = columnCount - sLeft;
        const width = Math.max(effectiveMinCols, Math.min(maxWidth, sWidth + deltaCols));
        return { left: sLeft, top: sTop, width, height: sHeight };
      }
      case 'left': {
        const maxWidth = sLeft + sWidth;
        const width = Math.max(effectiveMinCols, Math.min(maxWidth, sWidth - deltaCols));
        const left = Math.max(0, Math.min(sLeft + sWidth - width, sLeft + deltaCols));
        return { left, top: sTop, width, height: sHeight };
      }
      case 'bottom': {
        const maxHeightForFrame = maxLines - sTop;
        const height = Math.max(effectiveMinLines, Math.min(maxHeightForFrame, sHeight + deltaLines));
        return { left: sLeft, top: sTop, width: sWidth, height };
      }
      case 'top': {
        const maxHeight = sTop + sHeight;
        const height = Math.max(effectiveMinLines, Math.min(maxHeight, sHeight - deltaLines));
        const top = Math.max(0, Math.min(sTop + sHeight - height, sTop + deltaLines));
        return { left: sLeft, top, width: sWidth, height };
      }
      case 'nw':
      case 'ne':
      case 'sw':
      case 'se': {
        // static 코너 핸들: 가로(left/right) + 세로(top/bottom) 동작 조합.
        // 비례 제한 불가 (단/라인 정수 단위이므로).
        const isLeftHandle = handle === 'nw' || handle === 'sw';
        const isTopHandle = handle === 'nw' || handle === 'ne';
        let newLeft = sLeft;
        let newWidth = sWidth;
        let newTop = sTop;
        let newHeight = sHeight;
        if (isLeftHandle) {
          const maxWidth = sLeft + sWidth;
          newWidth = Math.max(effectiveMinCols, Math.min(maxWidth, sWidth - deltaCols));
          newLeft = Math.max(0, Math.min(sLeft + sWidth - newWidth, sLeft + deltaCols));
        } else {
          const maxWidth = columnCount - sLeft;
          newWidth = Math.max(effectiveMinCols, Math.min(maxWidth, sWidth + deltaCols));
        }
        if (isTopHandle) {
          const maxHeight = sTop + sHeight;
          newHeight = Math.max(effectiveMinLines, Math.min(maxHeight, sHeight - deltaLines));
          newTop = Math.max(0, Math.min(sTop + sHeight - newHeight, sTop + deltaLines));
        } else {
          const maxHeightForFrame = maxLines - sTop;
          newHeight = Math.max(effectiveMinLines, Math.min(maxHeightForFrame, sHeight + deltaLines));
        }
        return { left: newLeft, top: newTop, width: newWidth, height: newHeight };
      }
    }

    return { left: sLeft, top: sTop, width: sWidth, height: sHeight };
  }

  /**
   * absolute 리사이즈 결과에 시각 앵커 보정 + 회전 AABB 재클램프를 적용한다
   * (docs/EDITING_LAYOUT.md § 9.1.3).
   *
   * 중심 회전 모델(R2)에서 선언만 고정하면 반대편 핸들의 화면 위치가 흐르므로,
   * `anchorDelta`(자기 회전 θ만 사용)로 원점을 재산출한 뒤 부모 경계로 재클램프한다
   * (보정 후 원점이 부모 밖으로 밀리는 드문 경우에 클램프가 우선 — §4-2).
   *
   * @param frame - 리사이즈 대상 프레임
   * @param handle - 리사이즈 핸들
   * @param sLeft - 옛 left
   * @param sTop - 옛 top
   * @param sWidth - 옛 width
   * @param sHeight - 옛 height
   * @param result - 클램프·스냅이 끝난 후보 `{ left, top, width, height }`
   * @param parentW - 부모 편집 폭 (mm)
   * @param parentH - 부모 편집 높이 (mm)
   * @param overhangW - 회전 AABB 수평 오버행 (0 = 비회전)
   * @param overhangH - 회전 AABB 수직 오버행
   * @returns 보정·재클램프된 `{ left, top, width, height }`. 회전 0이면 `result` 그대로
   */
  private _finalizeAbsoluteResize(
    frame: LayoutFrameElement,
    handle: 'top' | 'bottom' | 'left' | 'right' | 'nw' | 'ne' | 'sw' | 'se',
    sLeft: number,
    sTop: number,
    sWidth: number,
    sHeight: number,
    result: { left: number; top: number; width: number; height: number },
    parentW: number,
    parentH: number,
    overhangW: number,
    overhangH: number,
  ): { left: number; top: number; width: number; height: number } {
    const rotation = frame.rotation ?? 0;
    if (rotation === 0) return result;
    const anchored = anchorDelta(handle, rotation, sWidth, sHeight, sLeft, sTop, result.width, result.height);
    return {
      left: Math.max(-overhangW / 2, Math.min(parentW - result.width + overhangW / 2, anchored.left)),
      top: Math.max(-overhangH / 2, Math.min(parentH - result.height + overhangH / 2, anchored.top)),
      width: result.width,
      height: result.height,
    };
  }

  /**
   * frame 내부 하위 요소들의 mm 기준 최대 (left+width)를 계산한다.
   * 줄이기 시 프레임 width가 이 값보다 작아지는 것을 차단하기 위해 사용.
   * @param frame - 리사이즈 대상 프레임
   * @returns 부모 기준 mm 단위 최대 right (하위 요소가 없으면 0)
   */
  private _computeChildMinRightMm(frame: LayoutFrameElement): number {
    // 엔진 단일 소스 — 회전 AABB·부모-로컬 강등을 `FrameEngine.childMinRightMm`가
    // 담당한다(V2-16). 편집 계층은 재계산하지 않는다.
    return frame.engine?.childMinRightMm ?? 0;
  }

  /**
   * frame 내부 하위 요소들의 mm 기준 최대 (top+height)를 계산한다.
   * 줄이기 시 프레임 height가 이 값보다 작아지는 것을 차단하기 위해 사용.
   * @param frame - 리사이즈 대상 프레임
   * @returns 부모 기준 mm 단위 최대 bottom (하위 요소가 없으면 0)
   */
  private _computeChildMinBottomMm(frame: LayoutFrameElement): number {
    return frame.engine?.childMinBottomMm ?? 0;
  }

  /**
   * 멀티 선택된 다른 frame들에게 메인 frame와 동일한 delta를 적용한다.
   * absolute는 absolute끼리, static은 static끼리 적용. 메인 frame는 제외.
   *
   * @param mainFrame - 리사이즈를 잡고 있는 기준 frame
   * @param deltaLeft - 메인 frame의 left 변화량
   * @param deltaTop - 메인 frame의 top 변화량
   * @param deltaWidth - 메인 frame의 width 변화량
   * @param deltaHeight - 메인 frame의 height 변화량
   */
  private _applyMultiResize(
    mainFrame: LayoutFrameElement,
    deltaLeft: number, deltaTop: number,
    deltaWidth: number, deltaHeight: number,
  ): void {
    if (deltaLeft === 0 && deltaTop === 0 && deltaWidth === 0 && deltaHeight === 0) return;

    const selected = this._manager.selectedLayouts;
    const isAbs = mainFrame.position === 'absolute';
    const minSize = isAbs ? 5 : 1;

    for (const el of selected) {
      if (!(el instanceof LayoutFrameElement)) continue;
      if (el === mainFrame) continue;
      if (el.position !== mainFrame.position) continue;
      if (!el.isConnected) continue;

      // 혼합 회전 다중 선택 (EDITING_LAYOUT.md § 9.1.2, 리뷰 B-1): 병진 델타는
      // 메인 로컬 공간 차분이므로, 대상 로컬로 옮기려면 R_target⁻¹ · R_main을 적용한다.
      // 크기 델타는 프레임 로컬 스칼라 치수라 회전 불변(단순 전파). 회전 0이면 항등.
      const mainTransform = mainFrame.engine?.absTransform;
      const screenDelta = rotateDelta(mainTransform, deltaLeft, deltaTop);
      const localDelta = inverseRotateDelta(el.engine?.absTransform, screenDelta.dx, screenDelta.dy);
      const newLeft = el.left + localDelta.dx;
      const newTop = el.top + localDelta.dy;
      const newWidth = Math.max(minSize, el.width + deltaWidth);
      const newHeight = Math.max(minSize, el.height + deltaHeight);

      if (newLeft !== el.left) el.left = newLeft;
      if (newTop !== el.top) el.top = newTop;
      if (newWidth !== el.width) el.width = newWidth;
      if (newHeight !== el.height) el.height = newHeight;
    }
  }

  /**
   * position 변환 시 frame의 모든 좌표 필드를 원자적으로 갱신한다.
   *
   * `frame.applyPositionConversion()` public 메서드로 위임한다.
   * 이 메서드는 position, left, top, width, height를 한 번에 설정하고
   * `layout()`을 한 번만 호출하여 개별 setter 호출 시 발생하는
   * 중간 상태 불일치를 방지한다.
   *
   * @param frame - position을 변환할 frame 요소
   * @param position - 새 position 모드 ('static' | 'absolute')
   * @param left - 새 left 값
   * @param top - 새 top 값
   * @param width - 새 width 값
   * @param height - 새 height 값
   */
  private _applyPositionConversion(
    frame: LayoutFrameElement,
    position: FramePosition,
    left: number,
    top: number,
    width: number,
    height: number,
  ): void {
    frame.applyPositionConversion(position, left, top, width, height);
  }

  // ─── Affected TextFrames ──────────────────────────────────────

  /**
   * 부모 좌표계 기준 사각형 (AABB) — `getBoundingClientRect()` 차이로 계산한다.
   *
   * 부모와 자식에 동일한 CSS `transform`이 적용되면(예: 미리보기 zoom) 차이
   * 계산 시 자동으로 상쇄되어 부모 좌표계 픽셀이 정확하게 얻어진다. reparent
   * 모드에서 frame가 `style.transform`으로 부모 밖으로 이동한 경우 부모의 rect는
   * 변하지 않으므로 frame의 rect만 변환되어 부정확해진다. 따라서 reparent 모드에
   * 서는 이 함수를 사용하지 않고 모든 형제를 수집한다.
   *
   * @param frame - 사각형을 계산할 frame 요소
   * @returns 부모 좌표계 기준 픽셀 사각형. 부모가 없으면 null
   */
  private _getRectInParent(frame: LayoutFrameElement): { left: number; top: number; right: number; bottom: number } | null {
    const parent = frame.parentElement;
    if (!parent) return null;
    const parentRect = parent.getBoundingClientRect();
    const frameRect = frame.getBoundingClientRect();
    return {
      left: frameRect.left - parentRect.left,
      top: frameRect.top - parentRect.top,
      right: frameRect.right - parentRect.left,
      bottom: frameRect.bottom - parentRect.top,
    };
  }

  /**
   * 두 AABB가 교차하는지 판별한다.
   *
   * 경계 접촉만 있는 경우(`b.right === a.left`)는 교차하지 않는 것으로 간주하여
   * 불필요한 재렌더링을 방지한다. 엄격한 비교(`>`)를 사용한다.
   *
   * @param a - 첫 번째 사각형
   * @param b - 두 번째 사각형
   * @returns 교차하면 `true`
   */
  private _aabbIntersects(
    a: { left: number; top: number; right: number; bottom: number },
    b: { left: number; top: number; right: number; bottom: number },
  ): boolean {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  /**
   * 두 AABB의 union을 반환한다.
   *
   * @param a - 첫 번째 사각형
   * @param b - 두 번째 사각형
   * @returns union 사각형
   */
  private _aabbUnion(
    a: { left: number; top: number; right: number; bottom: number },
    b: { left: number; top: number; right: number; bottom: number },
  ): { left: number; top: number; right: number; bottom: number } {
    return {
      left: Math.min(a.left, b.left),
      top: Math.min(a.top, b.top),
      right: Math.max(a.right, b.right),
      bottom: Math.max(a.bottom, b.bottom),
    };
  }

  /**
   * 드래그/리사이즈 중 영향받는 모든 단락 요소를 수집한다.
   *
   * **최적화**: 기본적으로는 frame의 모든 형제 frame의 자식 단락을 수집하지만,
   * 일반 move 모드(`layoutEditType === 'move'`)에서는 이동 전/후 frame의 AABB
   * union과 교차하는 형제 frame만 수집하여 재렌더링 비용을 줄인다. reparent
   * 모드에서는 frame가 부모 밖으로 나갈 수 있어 AABB 비교가 부정확하므로 모든
   * 형제를 수집한다.
   *
   * frame 자체의 자식 단락은 항상 수집한다 (frame 내부 텍스트가 frame의 새 위치에
   * 맞춰 재배치되어야 함).
   *
   * @param frame - 기준이 되는 frame 요소
   * @param startRect - 이동/리사이즈 시작 시점의 frame 부모 좌표계 AABB.
   *   `null`이면 현재 위치만 사용 (모든 형제 수집)
   * @returns 영향받는 단락 요소 집합
   */
  private _collectAffectedTextFrames(
    frame: LayoutFrameElement,
    startRect: { left: number; top: number; right: number; bottom: number } | null,
  ): Set<LayoutTextFrameElement> {
    const affected = new Set<LayoutTextFrameElement>();

    // frame 자체의 자식 단락 수집 (항상)
    for (const item of frame.items) {
      this._collectTextFrames(item, affected);
    }

    // 형제 frame의 자식 단락 수집
    if (frame.parentElement) {
      const manager = this._manager;
      // reparent 모드에서는 frame가 부모 밖으로 나갈 수 있어 AABB 비교가 부정확.
      // startRect가 없으면 (단순 클릭, 리사이즈 등) 안전하게 모든 형제 수집.
      if (manager.layoutEditType === 'reparent' || startRect === null) {
        for (const sibling of frame.parentElement.items) {
          if (sibling === frame) continue;
          this._collectTextFrames(sibling, affected);
        }
      } else {
        // 일반 move 모드: 이동 전/후 AABB union과 교차하는 형제만 수집
        const currentRect = this._getRectInParent(frame);
        if (!currentRect) {
          // 부모가 사라진 등 예외 상황. 안전하게 모든 형제 수집.
          for (const sibling of frame.parentElement.items) {
            if (sibling === frame) continue;
            this._collectTextFrames(sibling, affected);
          }
          return affected;
        }
        const unionRect = this._aabbUnion(startRect, currentRect);
        for (const sibling of frame.parentElement.items) {
          if (sibling === frame) continue;
          // textFrame/image는 frame가 아니므로 AABB 비교가 불가능하다.
          // 텍스트 회피의 실제 대상이므로 무조건 수집한다.
          if (!(sibling instanceof LayoutFrameElement)) {
            this._collectTextFrames(sibling, affected);
            continue;
          }
          const siblingRect = this._getRectInParent(sibling);
          if (siblingRect && this._aabbIntersects(unionRect, siblingRect)) {
            this._collectTextFrames(sibling, affected);
          }
        }
      }
    }

    return affected;
  }

  /**
   * 요소 트리를 재귀적으로 탐색하여 모든 단락 요소를 수집한다.
   *
   * - `textFrame` 타입이면 Set에 추가하고 반환
   * - `frame` 타입이면 자식을 재귀적으로 탐색
   * - `image` 타입이면 무시
   *
   * @param element - 탐색을 시작할 요소
   * @param set - 단락 요소를 추가할 Set
   */
  private _collectTextFrames(
    element: LayoutFrameElement | LayoutTextFrameElement | LayoutImageElement | LayoutTableElement,
    set: Set<LayoutTextFrameElement>,
  ): void {
    if (element.type === 'text-frame') {
      set.add(element as LayoutTextFrameElement);
      return;
    }
    if (element.type === 'frame') {
      for (const child of (element as LayoutFrameElement).items) {
        this._collectTextFrames(child, set);
      }
      return;
    }
    if (element.type === 'table') {
      for (const tr of (element as LayoutTableElement).items) {
        for (const td of tr.items) {
          for (const frame of td.items) {
            this._collectTextFrames(frame, set);
          }
        }
      }
    }
  }

  /**
   * 수집된 단락 요소들을 다시 렌더링한다.
   *
   * 각 단락의 `markStructureChangedAndRender()`를 호출하여
   * 구조 변경 플래그를 설정하고 `render()`를 실행한다.
   * 이를 통해 텍스트가 frame의 새 위치/크기에 맞춰 재배치된다.
   *
   * @param affected - 재렌더링할 단락 요소 집합
   */
  private _renderAffectedTextFrames(affected: Set<LayoutTextFrameElement>): void {
    for (const p of affected) {
      if (p.isConnected) {
        p.markStructureChangedAndRender();
      }
    }
  }

  /**
   * 대기 중인 rAF 재렌더링을 취소하고, 영향받는 단락을 즉시 재렌더링한다.
   *
   * 드래그/리사이즈 종료 시 호출되어, rAF로 지연되어 있던
   * 단락 재렌더링을 즉시 실행한다.
   *
   * @param _frame - frame 요소 (사용되지 않음, 향후 확장을 위해 유지)
   * @param state - 드래그 또는 리사이즈 상태 객체
   */
  private _flushRerenderAffectedTextFrames(_frame: LayoutFrameElement, state: FrameDragState | FrameResizeState): void {
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    const affected = state.affectedTextFrames;
    state.affectedTextFrames = null;
    if (affected) {
      this._renderAffectedTextFrames(affected);
    }
  }

  // ─── Helpers ──────────────────────────────────────────────────

  private _aabbCenterToOriginMm(
    centerPxX: number,
    centerPxY: number,
    containerRect: { left: number; top: number },
    wMm: number,
    hMm: number,
  ): { leftMm: number; topMm: number } {
    const centerMmX = this._manager.screenPxToMm(centerPxX - containerRect.left);
    const centerMmY = this._manager.screenPxToMm(centerPxY - containerRect.top);
    return { leftMm: centerMmX - wMm / 2, topMm: centerMmY - hMm / 2 };
  }

  /** 페이지가 속한 스프레드 행의 기하 문맥 (행 테이블 단일 소스 — 공유 `buildSpanRowContext`). */
  private _spanCtxForPage(pageEl: LayoutPageElement): SpanRowCtx | null {
    const doc = resolveSpanDocHost(this._manager.pageEl);
    return doc ? buildSpanRowContext(doc, pageEl) : null;
  }

  /** 인코더 결과를 DOM에 적용한다. 소유 면이 바뀌면 재부모화한다(D-9). */
  private _applySpanPlacement(frame: LayoutFrameElement, placement: { ownerPageNumber: number; frameData: FrameData }, ctx: SpanRowCtx): LayoutFrameElement {
    const ownerId = ctx.rowPages.find(e => e.pageNumber === placement.ownerPageNumber)?.pageData.id;
    const targetOwner = (ownerId !== undefined
      ? ctx.pageEls.find(el => el.id === ownerId)
      : undefined) ?? ctx.ownerPageEl;
    const currentParent = frame.parentElement;
    if (targetOwner !== currentParent) {
      (currentParent as unknown as { removeChildData?: (id: string) => void } | null)?.removeChildData?.(frame.id);
      const newFrame = targetOwner.appendChildData(placement.frameData);
      // 재부모된 새 frame에 편집 모드 속성 전파 — 모드 변경 시점의 전체 스윕은
      // 이후 생성된 요소를 놓쳐 핸들·라벨이 사라진다(B-15).
      newFrame.editableLayout = this._manager.isFrameEditable(newFrame);
      ctx.doc.layout?.();
      return newFrame;
    }
    frame.data = placement.frameData;
    ctx.doc.layout?.();
    return frame;
  }

  /**
   * 걸침 리사이즈 rAF 프리뷰(§10.1, C-5 WYSIWYP).
   *
   * 전 방향(좌/우/상/하/모서리) 핸들에서 커밋과 동일한 인코더·해석기를 통과시킨
   * 렌더 사각형(소유 면 로컬)을 반환한다. 호출자는 이를 호스트 inline 박스에만
   * 반영한다 — 선언 데이터·descriptor·엔진은 건드리지 않는다(C-3).
   *
   * - 좌/우·모서리: 스팬 배치 인코더(encodeSpanResizeLeft/Right)가 산출한
   *   배치를 재해석해 보인다. 모서리의 수직 성분은 커밋과 동일 규칙
   *   (top: 상단 성분만, height: 상/하 성분 모두)으로 프리뷰 데이터에 병합한다(B-36).
   * - 상/하(B-36): 걸침 프레임은 선언 setter가 해석 렌더 박스를 갱신하지
   *   못하므로(B-16/C-3) 수직 리사이즈 중 화면이 동결됐다 — descriptor 불변,
   *   양자화된 top/height만 현재 data에 덮어 재해석한 렌더 사각형을 보인다.
   *   비걸침 프레임은 선언 setter 경로가 이미 화면을 갱신하므로 null을 돌려
   *   기존 경로에 맡긴다.
   *
   * @param frame - 리사이즈 대상 frame
   * @param state - 리사이즈 상태 (핸들·시작 기하·최신 커서)
   * @param dx - rAF 시점 마우스 X 델타 (px)
   * @param dy - rAF 시점 마우스 Y 델타 (px)
   * @returns 프리뷰 렌더 사각형 (mm, 소유 면 로컬). 개입 대상이 아니면 null.
   * @throws 없음
   */
  private _spanResizePreview(
    frame: LayoutFrameElement,
    state: FrameResizeState,
    dx: number,
    dy: number,
  ): { rect: { left: number; top: number; width: number; height: number }; override: CrossPageSpanOverride | null } | null {
    const handle = state.handle;
    if (!handle) return null;
    const isLeft = handle === 'left' || handle === 'nw' || handle === 'sw';
    const isRight = handle === 'right' || handle === 'ne' || handle === 'se';
    const isTop = handle === 'top' || handle === 'nw' || handle === 'ne';
    const isBottom = handle === 'bottom' || handle === 'sw' || handle === 'se';
    if (!(frame.parentElement instanceof LayoutPageElement)) return null;
    const ctx = this._spanCtxForPage(frame.parentElement as LayoutPageElement);
    if (!ctx) return null;
    const rawData = frame.engine?.data ?? frame.data;
    const isSpan = !!rawData.crossPage;
    // 비걸침 프레임이 단일 면 리사이즈 구간을 거쳐 면 경계를 넘을 때, 단일 면 구간에서
    // 변이된 left/width(클램프·비율 고정·스냅 등)가 인코더 기준점(고정 반대편 끝점)을
    // 오염시키지 않도록 리사이즈 시작 기하(startLeft/Top/Width/Height)를 기준으로 인코딩한다.
    const data = isSpan
      ? rawData
      : {
          ...rawData,
          left: state.startLeft,
          top: state.startTop,
          width: state.startWidth,
          height: state.startHeight,
        };
    // 수직 성분(상/하·모서리) 프리뷰용 양자화 크기 — 커밋(_applySpanResize)이
    // mouseup에 다시 계산하는 것과 동일한 `_computeNewSize` 규칙으로 파생한다.
    const needsVertical = (!isLeft && !isRight) || isTop || isBottom;
    const computed = needsVertical ? this._computeNewSize(frame, state, dx, dy) : null;

    if (!isLeft && !isRight) {
      if (!isSpan || !computed) return null;
      const vertical = resolveCrossPage(
        spanRowDocMeta(ctx.engine),
        spanRowPagesData(ctx.engine),
        ctx.ownerEntry.pageIndex,
        { ...data, top: computed.top, height: computed.height },
        true,
        ctx.gutters,
      );
      if (!vertical) return null;
      return {
        rect: { left: vertical.renderRect.left, top: vertical.renderRect.top, width: vertical.renderRect.width, height: vertical.renderRect.height },
        override: { renderRect: vertical.renderRect, spanWidthMm: vertical.spanWidthMm, spanHeightMm: vertical.renderRect.height, totalColumns: vertical.totalColumns, ownerPageIndex: vertical.ownerPageIndex },
      };
    }

    const manager = this._manager;
    const edgeViewMm = ctx.originLeftMm + manager.screenPxToMm(state.lastClientX - ctx.originLeft);
    const edgeRowMm = ctx.viewToPhysicalX(edgeViewMm);
    if (!isSpan) {
      const terminal = pageAtRowX(ctx.rowPages, edgeRowMm);
      if (!terminal || terminal.pageNumber === ctx.ownerEntry.pageNumber) return null; // 아직 단일 면
    }
    const placement = isLeft
      ? encodeSpanResizeLeft(ctx.rowPages, ctx.ownerEntry.pageNumber, data, edgeRowMm)
      : encodeSpanResizeRight(ctx.rowPages, ctx.ownerEntry.pageNumber, data, edgeRowMm);
    // B-36: 모서리의 수직 성분을 커밋과 동일 규칙(top: isTop만, height: 상/하
    // 성분 모두)으로 프리뷰 배치에 병합한다 — 커밋은 placement 적용 후
    // computed.top/height를 덮어쓴다.
    const fd = placement.frameData;
    const previewFd = (isTop || isBottom) && computed
      ? { ...fd, top: isTop ? computed.top : fd.top, height: computed.height }
      : fd;
    // 폴백(단일 면 결과)이 gridCalculator를 소유한 엔트리 객체 자체를 필요로 하므로
    // find를 유지한다 — leftMm만 소비하는 사이트들은 공유 ownerLeftMm을 쓴다.
    const newOwnerEntry = ctx.rowPages.find(e => e.pageIndex === placement.ownerPageIndex);
    const offsetMm = ctx.pageViewLeftMm(placement.ownerPageIndex) - ctx.pageViewLeftMm(ctx.ownerEntry.pageIndex);
    const resolution = resolveCrossPage(
      spanRowDocMeta(ctx.engine),
      spanRowPagesData(ctx.engine),
      placement.ownerPageIndex,
      previewFd,
      true,
      ctx.gutters,
    );
    if (resolution) {
      return {
        rect: { left: resolution.renderRect.left + offsetMm, top: resolution.renderRect.top, width: resolution.renderRect.width, height: resolution.renderRect.height },
        override: { renderRect: resolution.renderRect, spanWidthMm: resolution.spanWidthMm, spanHeightMm: resolution.renderRect.height, totalColumns: resolution.totalColumns, ownerPageIndex: resolution.ownerPageIndex },
      };
    }
    // 단일 면(축소/소거) 결과 — descriptor가 없으므로 선언 기하 렌더 공식
    // (declaredRenderRectOf)으로 프리뷰 rect를 계산한다. 콘텐츠 재래핑은 단일 면
    // 오버라이드(totalColumns = 단일 면 width)로 균등 단 그리드를 만들어 단일 면
    // 기하를 추적한다 — 균등 페이지에서 소유 면 그리드와 동일 열 폭이라
    // 커밋(비걸침 소유 면 그리드)과 정합한다. de-span(null)은 _data.width(원본)로
    // 한 번만 재래핑하고 이후 no-op이라 축소 폭을 추적하지 못한다.
    const ownerEntry = newOwnerEntry ?? ctx.ownerEntry;
    const rect = declaredRenderRectOf(previewFd, ownerEntry, offsetMm);
    const ownerLocalRect = declaredRenderRectOf(previewFd, ownerEntry, 0);
    const singleFaceOverride: CrossPageSpanOverride = {
      renderRect: ownerLocalRect,
      spanWidthMm: ownerLocalRect.width,
      spanHeightMm: ownerLocalRect.height,
      totalColumns: (previewFd.position ?? 'static') === 'static' ? Math.max(1, previewFd.width) : undefined,
      ownerPageIndex: placement.ownerPageIndex,
    };
    return { rect, override: singleFaceOverride };
  }

  /**
   * 제스처(리사이즈·드래그) 중 스팬 콘텐츠를 예정 기하로 재래핑한다 (콘텐츠 프리뷰).
   *
   * 프리뷰 해석 오버라이드를 프레임 엔진에 일시 적용한다. `applyCrossPageSpan`
   * 은 descriptor(`_data.crossPage`)와 `_dirty`를 건드리지 않아(스냅숏 경계는
   * 커밋 소유) 제스처 중 일시 오버라이드로 안전하며, mouseup 커밋
   * (`_applySpanResize`/`_applySpanDrop` → doc.layout)이 실제 해석으로 재적용한다.
   * 단일 면 축소 폴백도 단일 면 오버라이드(totalColumns = 단일 면 width)로
   * 전달돼 텍스트가 축소 폭을 계속 추적한다(de-span(null)은 _data.width 원본으로
   * 한 번만 재래핑해 축소 폭을 추적하지 못한다).
   * C-3은 F-6의 **문서 전체 재해석**(descriptor 변이 → `_requestDocumentLayout`
   * → O(면수×프레임수²) + 관여 면 전 문단 재래핑)을 금지하며, 여기는 단일
   * 스팬 프레임만 재래핑한다(비걸침 리사이즈/이동과 동일 비용,
   * `DocumentEngine.layout()` 0회). 자식 텍스트의 오버랩 회피는
   * `applyCrossPageSpan` → `overlayElements`(z-index 우선순위) 경로로 함께
   * 재주입된다.
   *
   * @param frame - 리사이즈/드래그 대상 frame
   * @param override - 프리뷰 해석 오버라이드 (단일 면도 오버라이드로 전달)
   * @returns 없음
   * @throws 없음
   */
  private _applySpanContentPreview(frame: LayoutFrameElement, override: CrossPageSpanOverride | null): void {
    const engine = frame.engine;
    if (!engine) return;
    if (engine.applyCrossPageSpan(override)) {
      // foreign overlay 및 소유 면 형제 오버랩을 먼저 재계산하여, 뒤이어 실행되는
      // refreshCrossPageLayout(text-frame._layoutStructure → overlayElements)이
      // 정방향(foreignOverlays)·역방향(_spanForeignOverlays) 모두 최신 오버레이를
      // 소비하도록 하고, 영향 면(소유 면 + 타 면) 문단 DOM도 즉시 재렌더한다.
      this._refreshForeignOverlayPreview(frame);
      frame.refreshCrossPageLayout();
      for (const tf of frame.querySelectorAll<LayoutTextFrameElement>('x-layout-text-frame')) {
        tf.flushRender();
      }
    }
  }

  /**
   * 비걸침 크로스페이지 이동 드래그의 "착지 크기" 임시 오버라이드를 적용/해제한다.
   *
   * 스팬 오버라이드와 달리 크기만 재래핑한다(`applyTransientSize` — `_crossPageSpan`
   * 비접촉). 단 너비가 다른 페이지로 static 프레임을 이동할 때 착지 폭으로 내부
   * 콘텐츠를 재래핑하고, 이후 `_applyCrossPageOverlays`가 `engine.absWidth`를 읽어
   * transient 오버랩 폭도 목표 기하로 동기화된다. null이면 선언 기하로 복원한다.
   *
   * @param frame - 드래그 중인 frame
   * @param override - 착지 크기 오버라이드(단일 면). null이면 복원.
   * @returns 없음
   * @throws 없음
   */
  private _applyTransientSizePreview(frame: LayoutFrameElement, override: CrossPageSpanOverride | null): void {
    const engine = frame.engine;
    if (!engine) return;
    if (engine.applyTransientSize(override)) {
      frame.refreshCrossPageLayout();
    }
  }

  private _refreshForeignOverlayPreview(frame: LayoutFrameElement): void {
    const docEl = frame.closest('x-layout-document') as
      | (HTMLElement & { engine?: DocumentEngine; items?: LayoutPageElement[] })
      | null;
    const engine = docEl?.engine;
    if (!engine || !engine.crossPageSpan || !docEl) return;
    const changedPages = new Set(engine.refreshForeignOverlayPreview());
    // 스팬 프리뷰(applyCrossPageSpan)는 frame.left/top/width/height setter를 타지 않으므로
    // 물리 부모(소유 면)의 형제 문단도 오버랩 문맥을 강제 갱신하고 재렌더 대상에 합류시킨다.
    const hostPageEl = frame.closest('x-layout-page') as LayoutPageElement | null;
    const hostPageEngine = hostPageEl?.engine;
    if (hostPageEngine && !changedPages.has(hostPageEngine)) {
      hostPageEngine.refreshOverlaysAfterCrossPage();
      changedPages.add(hostPageEngine);
    }
    for (const pageEl of docEl.items ?? []) {
      const pageEngine = pageEl.engine;
      if (!pageEngine || !changedPages.has(pageEngine)) continue;
      for (const tf of pageEl.querySelectorAll<LayoutTextFrameElement>('x-layout-text-frame')) {
        if (frame.contains(tf)) continue;
        tf.renderForDrag();
      }
    }
  }

  /**
   * 드래그 중 foreign overlay를 실시간 재계산하고 영향 면 문단을 재렌더한다.
   *
   * 일반(비걸침) 프레임을 걸침 프레임의 건넌 면 위로 드래그할 때, 드래그 대상의
   * 엔진 위치는 setter 경로(`frame.left/top`)로 실시간 반영되지만 foreign overlay
   * 쌍(`DocumentEngine._buildForeignOverlays`)은 `document.layout()`에서만 재열거되므로
   * 스팬 소유 면 문단이 드래그 중 회피하지 못한다(C-3: 제스처 중 layout 0회).
   * `refreshForeignOverlayPreview()`는 layout 없이 foreign 쌍만 재열거·주입·재래핑하므로,
   * 드래그 rAF마다 이를 호출하고 실제로 foreign overlay가 바뀐 면의 문단 DOM을
   * `renderForDrag()`로 즉시 재렌더한다 — 모든 프레임 유형(이미지/문단/표/컨테이너)에
   * 동일하게 적용된다.
   *
   * @param frame - 드래그 중인 frame (문서 요소 조회 기준)
   * @returns 없음
   * @throws 없음
   */
  private _refreshForeignOverlayDuringDrag(frame: LayoutFrameElement): void {
    const docEl = frame.closest('x-layout-document') as
      | (HTMLElement & { engine?: DocumentEngine; items?: LayoutPageElement[] })
      | null;
    this._refreshForeignOverlays(docEl);
  }

  /**
   * transform 드래그로 커밋 기하가 stale한 프레임 id를 엔진에 등록한다.
   *
   * `DocumentEngine.setControllerDraggedIds`를 통해 `draggedFrameIds`(형제
   * 오버랩에서 stale 커밋 위치 제외)에 reparent 모드 드래그 프레임을 합류시킨다.
   * cross-page는 transient 파생으로 이미 커버되므로 reparent 모드만 등록한다.
   *
   * @param frame - 드래그 활성 frame (문서 요소 조회 기준)
   * @param dragTargets - 드래그 대상 frame 배열
   */
  private _syncControllerDraggedIds(frame: LayoutFrameElement, dragTargets: LayoutFrameElement[]): void {
    const docEl = frame.closest('x-layout-document') as
      | (HTMLElement & { engine?: DocumentEngine })
      | null;
    const engine = docEl?.engine;
    if (!engine) return;
    const ids = new Set<string>();
    if (this._manager.layoutEditType === 'reparent') {
      for (const t of dragTargets) {
        if (t.id) ids.add(t.id);
      }
    }
    engine.setControllerDraggedIds(ids);
    this._draggedDocEngine = engine;
  }

  /**
   * foreign overlay를 재계산하고 변경된 면의 문단 DOM을 즉시 재렌더한다.
   *
   * 드래그 rAF(위치 실시간 반영)와 드롭 커밋 후(리파렌트 등으로 커밋 기하가
   * 바뀌는 지점) 양쪽에서 호출되는 공통 헬퍼다. `refreshForeignOverlayPreview()`는
   * layout 없이 foreign 쌍만 재열거·주입·재래핑하므로(C-3 준수), 드래그 중에는
   * 실시간 회피를, 드롭 후에는 잔상(이동한 이미지의 이전 위치 회피)을 소거한다.
   *
   * @param docEl - 문서 요소 (드롭 후에는 드래그 frame이 detached일 수 있어 호출자가 미리 캡처)
   * @returns 없음
   * @throws 없음
   */
  private _refreshForeignOverlays(
    docEl: (HTMLElement & { engine?: DocumentEngine; items?: LayoutPageElement[] }) | null,
  ): void {
    const engine = docEl?.engine;
    if (!engine || !engine.crossPageSpan) return;
    const changedPages = engine.refreshForeignOverlayPreview();
    if (changedPages.size === 0 || !docEl) return;
    for (const pageEl of docEl.items ?? []) {
      const pageEngine = pageEl.engine;
      if (!pageEngine || !changedPages.has(pageEngine)) continue;
      for (const tf of pageEl.querySelectorAll<LayoutTextFrameElement>('x-layout-text-frame')) {
        tf.renderForDrag();
      }
    }
  }

  /** 프리뷰 렌더 사각형(mm, 부모 로컬)을 호스트 inline 박스에 반영한다. */
  private _applySpanInline(frame: LayoutFrameElement, rect: { left: number; top: number; width: number; height: number }): void {
    frame.style.left = `${rect.left}mm`;
    frame.style.top = `${rect.top}mm`;
    frame.style.width = `${rect.width}mm`;
    frame.style.height = `${rect.height}mm`;
  }

  /** 프리뷰 inline 박스를 해제해 `:host` 규칙(엔진 기하)으로 복귀시킨다. */
  private _clearSpanInline(frame: LayoutFrameElement): void {
    frame.style.left = '';
    frame.style.top = '';
    frame.style.width = '';
    frame.style.height = '';
  }

  /**
   * 걸침 리사이즈 커밋 (§10.3). 좌/우 핸들에서만 동작하며, 스팬이 아니고
   * 끝점이 소유 면 안이면 null을 반환해 기존 단일 면 경로를 그대로 둔다.
   */
  private _applySpanResize(
    frame: LayoutFrameElement,
    state: FrameResizeState,
    event: MouseEvent,
    computed: { left: number; top: number; width: number; height: number },
  ): { left: number; top: number; width: number; height: number; applied: LayoutFrameElement } | null {
    const handle = state.handle;
    if (!handle) return null;
    if (!(frame.parentElement instanceof LayoutPageElement)) return null;
    const ctx = this._spanCtxForPage(frame.parentElement as LayoutPageElement);
    if (!ctx) return null;
    // 자손(content) 포함 데이터 추출 — raw `engine.data`(자손 제외)로 인코딩하면
    // 재부모/재배치 시 텍스트·이미지·표 자식이 유실된다(B-14).
    (frame.parentElement as LayoutPageElement).engine?.ensureCommitted();
    const rawData = frame.data;
    const isSpan = !!rawData.crossPage;
    const data = isSpan
      ? rawData
      : {
          ...rawData,
          left: state.startLeft,
          top: state.startTop,
          width: state.startWidth,
          height: state.startHeight,
        };
    const isLeft = handle === 'left' || handle === 'nw' || handle === 'sw';
    const isRight = handle === 'right' || handle === 'ne' || handle === 'se';
    const isTop = handle === 'top' || handle === 'nw' || handle === 'ne';
    const isBottom = handle === 'bottom' || handle === 'sw' || handle === 'se';

    if (!isLeft && !isRight) {
      // 상/하 핸들: 걸침 프레임 높이 조절 — descriptor 유지, 수직 기하만 반영하고
      // foreign overlay 높이를 갱신한다.
      if (!isSpan) return null;
      frame.top = computed.top;
      frame.height = computed.height;
      ctx.doc.layout?.();
      return { left: frame.left, top: computed.top, width: frame.width, height: computed.height, applied: frame };
    }

    const manager = this._manager;
    const edgeViewMm = ctx.originLeftMm + manager.screenPxToMm(event.clientX - ctx.originLeft);
    const edgeRowMm = ctx.viewToPhysicalX(edgeViewMm);
    if (isRight && !isSpan) {
      const terminal = pageAtRowX(ctx.rowPages, edgeRowMm);
      if (!terminal || terminal.pageNumber === ctx.ownerEntry.pageNumber) return null; // 단일 면 → 기존 경로
    }
    if (isLeft && !isSpan) {
      // 좌측으로 끌어 이전 면으로 넘어가면 걸침 생성(D-9) — 소유 면 안이면 기존 경로.
      const newOwner = pageAtRowX(ctx.rowPages, edgeRowMm);
      if (!newOwner || newOwner.pageNumber === ctx.ownerEntry.pageNumber) return null;
    }
    const placement = isLeft
      ? encodeSpanResizeLeft(ctx.rowPages, ctx.ownerEntry.pageNumber, data, edgeRowMm)
      : encodeSpanResizeRight(ctx.rowPages, ctx.ownerEntry.pageNumber, data, edgeRowMm);
    const applied = this._applySpanPlacement(frame, placement, ctx);
    if (applied !== frame) this._manager.selectLayout(applied);
    const fd = placement.frameData;
    const top = isTop ? computed.top : fd.top;
    const height = (isTop || isBottom) ? computed.height : fd.height;
    if (top !== applied.top) applied.top = top;
    if (height !== applied.height) applied.height = height;
    if (isTop || isBottom) ctx.doc.layout?.();
    return { left: fd.left, top, width: fd.width, height, applied };
  }

  /**
   * 걸침 드롭 커밋 (§10.4). 드롭 사각형이 2+ 면과 실질 교차하면 스팬 배치,
   * 스팬 프레임이 1면 내로 떨어지면 descriptor를 소거한다(명시적 전환).
   *
   * 드롭 사각형은 프리뷰와 동일하게 시작 상자 + 전체 마우스 델타로 파생한다
   * (B-24) — 인라인 프리뷰 박스를 다시 읽으면 px 왕복 왜곡과 프리뷰 상태
   * 의존(수렴 셀은 콘텐츠 폭, 스팬 박스는 패딩 포함 폭)이 커밋에 재유입된다.
   *
   * @returns true면 스팬 배치가 적용되어 호출자가 일반 이동 경로를 건너뛴다.
   */
  private _applySpanDrop(
    frame: LayoutFrameElement,
    event: MouseEvent,
    state: FrameDragState,
    startLeft: number,
    startTop: number,
  ): boolean {
    if (!(frame.parentElement instanceof LayoutPageElement)) return false;
    const ownerPageEl = frame.parentElement as LayoutPageElement;
    const ctx = this._spanCtxForPage(ownerPageEl);
    if (!ctx) return false;
    const manager = this._manager;
    // 자손(content) 포함 데이터 추출 — raw `engine.data`(자손 제외)로 인코딩하면
    // 재부모/재배치 시 텍스트·이미지·표 자식이 유실된다(B-14).
    ownerPageEl.engine?.ensureCommitted();
    const data = frame.data;
    const dropRect = this._spanDropRect(
      state,
      ctx,
      event.clientX - state.startMouseX,
      event.clientY - state.startMouseY,
      frame,
    );
    if (!dropRect) return false;
    const placement = encodeSpanDrop(ctx.rowPages, ctx.ownerEntry.pageNumber, data, dropRect);
    if (placement) {
      const applied = this._applySpanPlacement(frame, placement, ctx);
      manager.selectLayout(applied);
      manager._dispatchLayoutMove(
        applied,
        startLeft,
        startTop,
        applied.left,
        applied.top,
        false,
        (applied.parentElement as HTMLElement | null) ?? undefined,
        ownerPageEl,
      );
      return true;
    }
    // 1면 내 완전 포함 → 명시적 전환. 스팬이면 상자 크기를 그대로 유지하는
    // 단일 면 배치로 전환한다(B-19) — 종래 경로는 선언 width만 남겨 상자가
    // 소유 면 폭으로 수축했다. 페이지 밖 드롭은 기존 소거+일반 move 폴백.
    if (data.crossPage) {
      const collapse = encodeSpanCollapse(ctx.rowPages, ctx.ownerEntry.pageNumber, data, dropRect);
      if (collapse) {
        const applied = this._applySpanPlacement(frame, collapse, ctx);
        manager.selectLayout(applied);
        manager._dispatchLayoutMove(
          applied,
          startLeft,
          startTop,
          applied.left,
          applied.top,
          false,
          (applied.parentElement as HTMLElement | null) ?? undefined,
          ownerPageEl,
        );
        return true;
      }
      frame.crossPage = undefined;
      ctx.doc.layout?.();
    }
    return false;
  }

  /**
   * reparent 모드에서 frame를 커서 위치의 컨테이너로 이동시킨다.
   *
   * `frame.data`로 현재 상태(자손 트리 포함)를 추출한 뒤, 새 컨테이너 내부 좌표계로
   * `left`/`top`/`width`/`height`/`position`을 변환하고 `zIndex`를 새 컨테이너의
   * 최댓값 + 1로 설정한다. 기존 frame를 제거하고 `newContainer.appendChildData()`로
   * 새 frame를 생성하여, `data` setter의 전체 초기화 파이프라인이 실행되도록 한다.
   *
   * 일반 move 모드의 cross-page 드롭도 동일 경로를 사용한다. 페이지 간 이동은
   * 단일 페이지 시절 설계의 예외 경로가 아니라 1급 시나리오로서 다음 계약을 지킨다:
   *
   * - **static 유지**: static frame는 grid(`model`) 호스트로만 이동한다. grid 없는
   *   컨테이너로의 암묵적 absolute 전환은 하지 않는다 — grid를 확보하지 못하면
   *   reparent를 중단(no-op)하고 원 페이지 이동으로 폴백한다.
   * - **유실 불가 (원자성)**: 하위 Frame/Image/Table 엔진의 pending 변경은 진입부에서
   *   `ensureCommitted()`로 커밋한다 (flush-then-read). 제거→추가 도중 실패하면
   *   드래그 시작 상태로 롤백하여 프레임이 유실되지 않는다.
   *
   * @param frame - reparenting할 frame
   * @param clientX - 마우스 업 시점의 화면 x 좌표
   * @param clientY - 마우스 업 시점의 화면 y 좌표
   * @param state - frame의 드래그 상태 (롤백에 `original*` 필드 사용)
   * @returns `{ container, newFrame, reverted }`. `reverted`가 `true`면 reparent 실패
   *   후 원 컨테이너·원 위치로 롤백된 것이다. 부모 변경이 없으면 `null`.
   * @throws 없음 — 실패는 `reverted: true` 롤백 또는 `null` 반환으로 처리한다.
   */
  private _tryReparent(
    frame: LayoutFrameElement,
    clientX: number,
    clientY: number,
    state: FrameDragState,
  ): { container: LayoutFrameElement | LayoutPageElement | LayoutTableCellElement; newFrame: LayoutFrameElement; reverted: boolean } | null {
    const newContainer = this._findReparentContainer(frame, clientX, clientY);

    if (!newContainer || newContainer === frame.parentElement) return null;

    // flush-then-read (DirtyPendingError 계약): 드래그 중 개별 setter로 발생한
    // 하위 Frame/Image/Table 엔진의 pending 변경을 커밋한다. 편집 세션이 소유한
    // 단락(TextFrame rAF 커밋)은 ensureCommitted가 건드리지 않는 기존 계약을 유지한다.
    const owningPage = frame.closest('x-layout-page') as LayoutPageElement | null;
    owningPage?.engine?.ensureCommitted();

    // frame.data 추출 (자손 트리 포함). dirty가 남아 extractData가 거부하면
    // 이 시점에는 아직 제거가 없으므로 안전하게 no-op 폴백한다 (유실 없음).
    let frameData: FrameData;
    try {
      frameData = frame.data;
    } catch (error) {
      console.error('[layout-element] reparent 중단: frame 데이터 추출 거부(pending 변경 미커밋) — 원 페이지 유지', error);
      return null;
    }
    // 롤백 스냅숏 — 이 시점의 프레임 상태에서 top-level 필드만 이후 변형된다.
    const rollbackData: FrameData = { ...frameData };

    // frame의 현재 화면 위치를 새 컨테이너 내부 mm 좌표로 변환.
    // 회전 frame은 getBoundingClientRect()가 P-공간 AABB(부풀림)를 주므로,
    // 회전 불변인 중심(AABB 중심)을 앵커로 잡고 (W/2, H/2)만 빼 S-공간 원점을 구한다.
    // 드래그 중 transform translate(초과분)는 이미 AABB 중심에 반영돼 있으므로,
    // 별도 보정 없이 AABB 중심이 곧 드롭 후 시각 중심과 일치한다.
    const frameRect = frame.getBoundingClientRect();
    const containerRect = newContainer.getBoundingClientRect();
    const manager = this._manager;

    const engine = frame.engine;
    let w = engine?.absWidth ?? manager.screenPxToMm(frameRect.width);
    let h = engine?.absHeight ?? manager.screenPxToMm(frameRect.height);
    // static 프레임의 착지 크기는 대상 그리드의 단/라인 피치로 재양자화된다(B-22) —
    // 드롭 앵커도 착지 크기를 써야 착지 크기 프리뷰(인라인 박스)와 동일 셀에
    // 확정된다. 출발 면 크기를 앵커로 쓰면 단 수가 다른 면에서 프리뷰 대비 ±1단
    // 어긋나고 프리뷰 폭이 커밋에 재유입되며 셀이 표류한다. 착지 크기는 자기
    // 자신이 고정점이다(같은 그리드 컨테이너에서는 기존값과 동일 — 무변화).
    // 착지 크기 앵커는 페이지 컨테이너에만 적용한다(B-22) — 프리뷰(old-snap)가
    // 페이지 그리드의 착지 모습만 보여주므로 앵커·프리뷰 일관성이 페이지에만
    // 성립한다. 중첩 frame 컨테이너는 프리뷰가 내부 그리드를 반영하지 않아
    // 앵커 전환이 기존 착지 좌표만 이동시킨다.
    const anchorModel = newContainer instanceof LayoutPageElement
      ? newContainer.model ?? null
      : null;
    if ((frameData.position ?? 'static') === 'static' && anchorModel) {
      const landing = staticLandingSizeMm(anchorModel, Math.floor(frameData.width ?? 1), Math.floor(frameData.height ?? 1));
      w = landing.width;
      h = landing.height;
    }
    const { leftMm: rawLeftMm, topMm: rawTopMm } = this._aabbCenterToOriginMm(
      frameRect.left + frameRect.width / 2,
      frameRect.top + frameRect.height / 2,
      containerRect,
      w,
      h,
    );

    let containerPaddingLeft = 0;
    let containerPaddingTop = 0;
    if (newContainer instanceof LayoutFrameElement) {
      containerPaddingLeft = newContainer.paddingLeft ?? 0;
      containerPaddingTop = newContainer.paddingTop ?? 0;
    }

    const leftMm = Math.max(0, rawLeftMm - containerPaddingLeft);
    const topMm = Math.max(0, rawTopMm - containerPaddingTop);

    // 새 컨테이너 내에서 가장 높은 z-index + 1 (최댓값 Z_INDEX_MAX_LAYOUT 제한)
    // role=ad/header 고정 z-index(91000/91001)는 계산에서 제외
    const siblings = newContainer.items;
    const maxZ = siblings.length === 0
      ? 0
      : Math.max(...siblings.map(i => {
        const z = i.zIndex ?? 0;
        if (z === Z_INDEX_ROLE_AD || z === Z_INDEX_ROLE_HEADER) return 0;
        return z;
      }));
    const newZIndex = Math.min(maxZ + 1, Z_INDEX_MAX_LAYOUT);

    // 원래 position 유지: static은 static으로 스냅, absolute는 absolute로 좌표 변환
    if (frameData.position === 'static' && newContainer.model) {
      if (newContainer instanceof LayoutTableCellElement) {
        frameData.left = 0;
        frameData.top = 0;
        frameData.width = 1;
        frameData.height = 1;
      } else {
        const { column, line } = snapMmToGrid(newContainer.model, leftMm, topMm);

        const clamped = clampStaticToContainer(
          newContainer as LayoutFrameElement | LayoutPageElement,
          column,
          line,
          frameData.width,
          frameData.height,
        );
        frameData.left = clamped.left;
        frameData.top = clamped.top;
        frameData.width = clamped.width;
        frameData.height = clamped.height;
      }
    } else {
      frameData.position = 'absolute';
      const clamped = clampAbsoluteToContainer(
        newContainer as LayoutFrameElement | LayoutPageElement | LayoutTableCellElement,
        Math.round(leftMm * 100) / 100,
        Math.round(topMm * 100) / 100,
        frameData.width,
        frameData.height,
      );
      frameData.left = clamped.left;
      frameData.top = clamped.top;
      frameData.width = clamped.width;
      frameData.height = clamped.height;
    }
    frameData.zIndex = newZIndex;

    // 이미지 윤곽(contour) rgbaData 보존 — reparent 시 새 ImageEngine이 생성되어
    // rgbaData가 유실되면 오버랩이 테두리상자(frame)로 폴백했다가 비동기 재로드 후
    // 윤곽(contour)으로 복귀해 드롭 순간 깜빡인다. 드롭 전후로 픽셀을 이관한다.
    const srcImgEngine = frame.engine?.contentType === 'image'
      ? (frame.engine.contentElement as ImageEngine | null)
      : null;
    const preservedRgba = srcImgEngine?.rgbaData ?? null;

    // 기존 frame 제거
    const previousContainer = frame.parentElement as
      (LayoutFrameElement | LayoutPageElement | LayoutTableCellElement) | null;

    // layoutRemove 이벤트: frame 제거 이전에 발생해야 리스너가 DOM 분리 전 컨텍스트에 접근 가능
    if (previousContainer) {
      manager._dispatchLayoutRemove({
        element: frame,
        previousContainer: previousContainer as HTMLElement,
        source: 'reparent',
      });
    }

    // 제거→추가는 원자적이어야 한다 — 추가가 실패한 채 제거만 남으면 프레임 유실이다.
    // 실패 시 드래그 시작 상태(original*)로 롤백 복원한다.
    let removed = false;
    let newFrame: LayoutFrameElement | null = null;
    try {
      if (previousContainer && 'removeChildData' in previousContainer && frame.id) {
        (previousContainer as unknown as { removeChildData: (id: string) => void }).removeChildData(frame.id);
      } else {
        frame.remove();
      }
      removed = true;

      // 새 컨테이너에 데이터 주입하여 새 frame 생성
      newFrame = newContainer.appendChildData(frameData) as LayoutFrameElement;
      // 재부모된 새 frame에 편집 모드 속성 전파(B-15) — 스윕은 신규 요소를 놓친다.
      newFrame.editableLayout = manager.isFrameEditable(newFrame);
      // 보존한 rgbaData를 새 ImageEngine에 이관 — 윤곽(contour) 오버랩이
      // 테두리상자(frame)로 폴백하지 않고 드롭 즉시 정확히 판정되게 한다.
      if (preservedRgba && newFrame) {
        const newImgEngine = newFrame.engine?.contentType === 'image'
          ? (newFrame.engine.contentElement as ImageEngine | null)
          : null;
        newImgEngine?.setRgbaIfAbsent(preservedRgba);
      }
    } catch (error) {
      console.error('[layout-element] reparent 실패 — 원 컨테이너·원 위치로 롤백:', error);
      if (removed && previousContainer) {
        rollbackData.position = state.originalPosition;
        rollbackData.left = state.originalLeft;
        rollbackData.top = state.originalTop;
        rollbackData.width = state.originalWidth;
        rollbackData.height = state.originalHeight;

        let restoredFrame: LayoutFrameElement | null = null;
        try {
          restoredFrame = previousContainer.appendChildData(rollbackData) as LayoutFrameElement;
        } catch (rollbackError) {
          console.error('[layout-element] reparent 롤백 실패 — 프레임 복원 불가:', rollbackError);
        }
        if (restoredFrame) {
          // 롤백 복원 frame에도 동일 전파(B-15).
          restoredFrame.editableLayout = manager.isFrameEditable(restoredFrame);
          // layoutAdd 이벤트: layoutRemove(위에서 발생)와 쌍을 이뤄 복원을 알린다.
          manager._dispatchLayoutAdd({
            element: restoredFrame,
            container: previousContainer as HTMLElement,
            source: 'reparent',
          });
          return { container: previousContainer, newFrame: restoredFrame, reverted: true };
        }
      }
      return null;
    }

    // layoutAdd 이벤트: 새 컨테이너에 추가됨. 추가 성공 이후의 리스너 오류는
    // 프레임 배치에 영향하지 않으므로 전파한다 (롤백하면 이중 생성).
    manager._dispatchLayoutAdd({
      element: newFrame,
      container: newContainer as HTMLElement,
      source: 'reparent',
    });

    return { container: newContainer, newFrame, reverted: false };
  }

  /**
   * 드래그 상자 좌단(자유 위치)이 놓인 면과 좌표를 반환한다.
   *
   * reparent 앵커로 쓰는 자는 상자 **좌단**(드롭 셀 위치)이다(B-28) — span 인코더가
   * 드롭 상자의 left로 소유 면과 배치 셀을 정하는 것과 동일하며, 상자 중심은 걸친
   * 상자에서 소유 면 쪽에 떨어져 착지를 되돌리므로 쓰지 않는다. 좌단 y는 상자 수직
   * 중심(`top + height/2`) — 세로 스택 문서에서 좌단의 세로 소속을 가린다.
   *
   * B-39: reparent 게이트가 "상자 좌단이 소유 면을 벗어났는지"를 알아야 하므로
   * 소유 면·거터(null)·타 면을 구분하지 않고 원면을 그대로 반환한다 — 호출자가
   * `page !== 소유 면`으로 "소유 면 밖"(거터 또는 타 면)을, `page !== null && page
   * !== 소유 면`으로 "타 면 착지"를 각각 판정한다.
   *
   * @param frame - 드래그 대상 frame
   * @param state - frame의 드래그 상태 (시작 상자·시작 마우스 캡처 필요)
   * @param clientX - 마우스 업 시점의 화면 x 좌표
   * @param clientY - 마우스 업 시점의 화면 y 좌표
   * @returns `{ page, x, y }`. 시작 상자/소속 면이 없으면 `null`
   */
  /**
   * 시작 상자 좌단(자유 위치)이 놓인 면과 좌표를 반환한다.
   *
   * @param startRect - 드래그 시작 상자 (viewport px)
   * @param dxPx - 드래그 x 델타 (px)
   * @param dyPx - 드래그 y 델타 (px)
   * @returns `{ page, x, y }`
   */
  private _boxLeftPageFromRect(
    startRect: { left: number; top: number; width: number; height: number },
    dxPx: number,
    dyPx: number,
  ): { page: LayoutPageElement | null; x: number; y: number } {
    const freeLeft = startRect.left + dxPx;
    const freeY = startRect.top + dyPx + startRect.height / 2;
    return { page: this._manager.resolvePageAtPoint(freeLeft, freeY), x: freeLeft, y: freeY };
  }

  private _boxLeftPageOf(
    frame: LayoutFrameElement,
    state: FrameDragState,
    clientX: number,
    clientY: number,
  ): { page: LayoutPageElement | null; x: number; y: number } | null {
    const framePage = frame.closest('x-layout-page');
    const start = state.spanStartRect;
    if (!framePage || !start) return null;
    return this._boxLeftPageFromRect(start, clientX - state.startMouseX, clientY - state.startMouseY);
  }

  /**
   * 드래그 상자의 자유 위치(시작 상자 + 델타)가 소유 면 밖의 면에 닿았는지 —
   * 닿았으면 그 면과 상자 중심(px)을 반환한다(B-28). 프리뷰 게이트가 쓴다.
   */
  private _boxCrossStateFromRect(
    ownerPage: LayoutPageElement,
    startRect: { left: number; top: number; width: number; height: number },
    dxPx: number,
    dyPx: number,
  ): { target: LayoutPageElement; anchorX: number; anchorY: number } | null {
    const manager = this._manager;
    const freeLeft = startRect.left + dxPx;
    const freeRight = startRect.left + startRect.width + dxPx;
    const anchorY = startRect.top + dyPx + startRect.height / 2;
    const leftPage = manager.resolvePageAtPoint(freeLeft, anchorY);
    const rightPage = manager.resolvePageAtPoint(freeRight, anchorY);
    const target = leftPage && leftPage !== ownerPage
      ? leftPage
      : rightPage && rightPage !== ownerPage
        ? rightPage
        : null;
    if (!target) return null;
    return { target, anchorX: (freeLeft + freeRight) / 2, anchorY };
  }

  /**
   * 시작 상자 + 델타를 기준으로 크로스페이지 드래그 여부를 "sticky"하게 판정한다.
   */
  private _resolveCrossPageDragFromRect(
    ownerPage: LayoutPageElement | null,
    startRect: { left: number; top: number; width: number; height: number } | null,
    cursorPage: LayoutPageElement | null,
    state: FrameDragState,
    dxPx: number,
    dyPx: number,
  ): { active: boolean; target: LayoutPageElement | null; anchorX: number; anchorY: number } {
    if (!ownerPage) return { active: false, target: null, anchorX: state.lastClientX, anchorY: state.lastClientY };
    const boxCross = startRect ? this._boxCrossStateFromRect(ownerPage, startRect, dxPx, dyPx) : null;
    if (boxCross) {
      state.crossPageActive = true;
      return { active: true, target: boxCross.target, anchorX: boxCross.anchorX, anchorY: boxCross.anchorY };
    }
    if (cursorPage === ownerPage) {
      // 상자도 커서도 소유 면 → 정상 move 복귀
      state.crossPageActive = false;
      return { active: false, target: null, anchorX: state.lastClientX, anchorY: state.lastClientY };
    }
    if (cursorPage !== null) {
      state.crossPageActive = true;
      return { active: true, target: cursorPage, anchorX: state.lastClientX, anchorY: state.lastClientY };
    }
    // cursorPage === null (거터/문서 배경): 직전 상태 유지 (sticky)
    return { active: state.crossPageActive, target: null, anchorX: state.lastClientX, anchorY: state.lastClientY };
  }

  /**
   * lockup 드래그의 크로스페이지 여부를 유니온 시작 상자 기준으로 판정한다.
   *
   * 앵커 단일 멤버만 검사하면 비앵커 멤버가 타깃 면에 먼저 닿거나 아직
   * 걸쳐 있는 동안 모드가 조기 전환돼 멤버 분리와 잔류 프리뷰가 발생한다.
   *
   * @param context - 활성 lockup 드래그 컨텍스트
   * @param cursorPage - 커서가 위치한 페이지 (거터면 null)
   * @param state - 앵커 드래그 상태
   * @param dxPx - 드래그 x 델타 (px)
   * @param dyPx - 드래그 y 델타 (px)
   * @returns 활성 여부·타깃 면·하이라이트/앵커 좌표
   * @throws 없음
   */
  private _resolveLockupCrossPageDrag(
    context: LockupDragContext,
    cursorPage: LayoutPageElement | null,
    state: FrameDragState,
    dxPx: number,
    dyPx: number,
  ): { active: boolean; target: LayoutPageElement | null; anchorX: number; anchorY: number } {
    const ownerPage = context.anchor.closest('x-layout-page') as LayoutPageElement | null;
    return this._resolveCrossPageDragFromRect(ownerPage, context.unionStartRect, cursorPage, state, dxPx, dyPx);
  }

  /**
   * 크로스페이지 드래그 여부를 "sticky"하게 판정한다 — **상자 기준**(B-28).
   *
   * 드래그 상자의 자유 위치가 소유 면 경계를 넘는 순간 커서 위치와 무관하게
   * 크로스페이지 드래그(reparent 시각화 + 스냅 프리뷰)로 전환한다. 커서 기준
   * 게이트에서는 역방향 드래그(2면 → 1면)에서 커서가 그랩 오프셋(상자 절반폭)
   * 만큼 늦게 진입해 상자가 소유 면에 얼어붙은 채 걸침 전환 구간을 통과해
   * 버려 전환이 거의 일어나지 않았다 — 순방향(1면 → 2면)은 같은 오프셋이
   * 우연히 구간 안쪽으로 데려가 전환이 잘 돼 방향 비대칭으로 체감됐다.
   * 상자 기준 전환이 양방향을 같은 자로 만든다. 커서 판정은 보조로 유지하고
   * 거터(페이지 없음)에서는 직전 상태를 유지(sticky)한다.
   *
   * @param frame - 드래그 중인 frame
   * @param cursorPage - 커서가 위치한 페이지. 거터(페이지 없음)면 `null`
   * @param state - frame의 드래그 상태 (시작 상자 사용)
   * @param dxPx - 드래그 x 델타(px)
   * @param dyPx - 드래그 y 델타(px)
   * @returns 활성 여부·타깃 면·하이라이트/앵커 좌표
   */
  private _resolveCrossPageDrag(
    frame: LayoutFrameElement,
    cursorPage: LayoutPageElement | null,
    state: FrameDragState,
    dxPx: number,
    dyPx: number,
  ): { active: boolean; target: LayoutPageElement | null; anchorX: number; anchorY: number } {
    const framePage = frame.closest('x-layout-page') as LayoutPageElement | null;
    return this._resolveCrossPageDragFromRect(framePage, state.spanStartRect, cursorPage, state, dxPx, dyPx);
  }

  /**
   * 커서 지점이 frame이 속한 페이지 외의 **다른 페이지** 위인지 확인한다.
   *
   * 일반 move 모드에서 커서가 다른 페이지로 넘어간 순간 reparent 드래그
   * 시각화(부모 밖 자유 이동 + 대상 하이라이트)로 전환하고, 드롭 시
   * `_tryReparent`로 그 페이지(또는 그 페이지의 컨테이너)로 이동하기
   * 위한 판정이다. 같은 페이지 위이거나 문서 배경(페이지 없음)이면 false.
   *
   * @param frame - 드래그 중인 frame
   * @param clientX - 커서 화면 X 좌표 (px)
   * @param clientY - 커서 화면 Y 좌표 (px)
   * @returns 커서가 frame 소속 페이지가 아닌 다른 페이지 위면 true
   *
   * @example
   * ```ts
   * // move 드래그 중 — 커서가 타 페이지 위면 드롭 시 그 페이지로 이동
   * if (this._isCursorOverOtherPage(frame, event.clientX, event.clientY)) {
   *   this._tryReparent(frame, event.clientX, event.clientY, state);
   * }
   * ```
   */
  private _isCursorOverOtherPage(frame: LayoutFrameElement, clientX: number, clientY: number): boolean {
    const framePage = frame.closest('x-layout-page');
    if (!framePage) return false;
    const cursorPage = this._manager.resolvePageAtPoint(clientX, clientY);
    return cursorPage !== null && cursorPage !== framePage;
  }

  /**
   * 커서 위치에서 reparent 대상 컨테이너를 찾는다.
   *
   * `_tryReparent`와 `_updateReparentHighlight`에서 공유하는 컨테이너 탐지 로직.
   * frame 자신/자손, lock된 frame, 비-frame 자식이 있는 frame는 제외한다.
   * 적합한 컨테이너가 없으면 EditManager 루트로 폴백한다.
   */
  /**
   * frame-only 컨테이너 자격 — reparent 타깃 frame의 공통 자격 검사.
   *
   * lock 해제·frame 전용 자식(비-frame 자식 부재)·비-table·편집 루트 스코프
   * (editableRootId가 frame일 때 그 하위만 후보)를 모두 만족해야 한다.
   * `elementsFromPoint` 탐지와 기하 보충 탐색 양쪽이 동일 자격을 써야
   * 탐지 경로에 따라 컨테이너 판정이 달라지지 않는다.
   *
   * @param el - 후보 frame
   * @param rootFrame - 편집 루트 frame (없으면 스코프 제한 없음)
   * @returns 자격 만족 여부
   * @throws 없음
   */
  private _isFrameHostCandidate(el: LayoutFrameElement, rootFrame: LayoutFrameElement | null): boolean {
    if (el.lock) return false;
    if (el.visible === false) return false;
    if (el.items.some(item => item.type !== 'frame')) return false;
    if (el.contentType === 'table') return false;
    if (rootFrame && !rootFrame.contains(el)) return false;
    return true;
  }

  private _findReparentContainer(frame: LayoutFrameElement, clientX: number, clientY: number): LayoutFrameElement | LayoutPageElement | LayoutTableCellElement | null {
    const manager = this._manager;
    const rootId = manager.editableRootId;
    // editableRootId는 "frame-scoped 편집 루트"일 때만 reparent를 그 frame로 한정한다.
    // layout role은 문서 id를 루트로 지정하는데, 이는 "제한 없음"을 의미한다(문서는
    // frame이 아니므로). 문서 id(또는 기타 비-frame id)가 지정된 경우 rootFrame을
    // null로 취급해야 페이지 간 reparent가 페이지 폴백 경로를 타고 정상 동작한다.
    // (문서를 LayoutFrameElement로 위장하면 페이지가 전부 스킵되고, 최종 폴백이
    //  grid 없는 문서를 컨테이너로 반환해 static reparent가 중단된다.)
    const rootElement = rootId ? document.getElementById(rootId) : null;
    const rootFrame = rootElement instanceof LayoutFrameElement ? rootElement : null;

    const elements = document.elementsFromPoint(clientX, clientY);

    // 같은 제스처로 드래그 중인 프레임(활성+다중 선택, 드롭으로 새로 생성된
    // 동일 id 요소 포함)은 컨테이너 후보에서 제외한다 — 다중 선택 드롭에서
    // 먼저 착지한 프레임이 커서 아래에 있으면 나머지가 그 안으로 중첩된다(B-23).
    const dragTargetIds = new Set(manager._getDragTargets().map(t => t.id));

    let newContainer: LayoutFrameElement | LayoutPageElement | LayoutTableCellElement | null = null;
    for (const el of elements) {
      if (el === frame) continue;
      if (frame.contains(el)) continue;
      if (dragTargetIds.has(el.id)) continue;
      if (el instanceof LayoutTableCellElement) {
        if (el.items.some(item => item.position === 'static')) continue;
        if (rootFrame && !rootFrame.contains(el)) continue;
        newContainer = el;
        break;
      }
      if (el instanceof LayoutFrameElement) {
        if (!this._isFrameHostCandidate(el, rootFrame)) continue;
        newContainer = el;
        break;
      }
      if (el instanceof LayoutPageElement) {
        if (rootFrame) continue;
        newContainer = el;
        break;
      }
    }

    // elementsFromPoint가 커서가 프레임 경계선 위에 있을 때 신뢰할 수 없는 경우
    // (드래그한 프레임가 대상 프레임 경계에 딱 맞아떨어질 때),
    // 기하학적 rect containment로 후보를 보충한다.
    // 드래그 중인 frame의 rect를 완전히 포함하는 가장 안쪽 프레임를 찾는다.
    if (!newContainer || newContainer === frame.parentElement) {
      const frameRect = frame.getBoundingClientRect();
      // 기하학적 보충은 커서 지점(드롭 페이지)의 페이지를 기준으로 탐색한다 —
      // 페이지 간 reparent에서 드롭 페이지의 컨테이너가 보충 후보가 된다.
      // 커서가 페이지 밖(문서 배경)이면 프레임 소속 페이지로 폴백한다.
      const pageEl: LayoutPageElement | null = manager.resolvePageAtPoint(clientX, clientY)
        ?? (frame.closest('x-layout-page') as LayoutPageElement | null);
      if (pageEl) {
        const allTds = pageEl.querySelectorAll<LayoutTableCellElement>('x-layout-td');
        let bestTd: LayoutTableCellElement | null = null;
        let bestTdArea = Infinity;
        for (const td of allTds) {
          if (td.items.some(item => item.position === 'static')) continue;
          if (rootFrame && !rootFrame.contains(td)) continue;
          if (frame.contains(td)) continue;

          const rect = td.getBoundingClientRect();
          if (
            frameRect.left >= rect.left - 1 && frameRect.right <= rect.right + 1 &&
            frameRect.top >= rect.top - 1 && frameRect.bottom <= rect.bottom + 1
          ) {
            const area = (rect.right - rect.left) * (rect.bottom - rect.top);
            if (area < bestTdArea) {
              bestTdArea = area;
              bestTd = td;
            }
          }
        }
        if (bestTd) {
          newContainer = bestTd;
        }

        if (!newContainer) {
          const allFramees = pageEl.querySelectorAll<LayoutFrameElement>('x-layout-frame');
          let bestCandidate: LayoutFrameElement | null = null;
          let bestArea = Infinity;
          for (const candidate of allFramees) {
            if (candidate === frame) continue;
            if (frame.contains(candidate)) continue;
            if (!this._isFrameHostCandidate(candidate, rootFrame)) continue;

            const rect = candidate.getBoundingClientRect();
            // 1px 허용 오차로 서브픽셀 경계 문제를 흡수한다.
            if (
              frameRect.left >= rect.left - 1 && frameRect.right <= rect.right + 1 &&
              frameRect.top >= rect.top - 1 && frameRect.bottom <= rect.bottom + 1
            ) {
              const area = (rect.right - rect.left) * (rect.bottom - rect.top);
              if (area < bestArea) {
                bestArea = area;
                bestCandidate = candidate;
              }
            }
          }
          if (bestCandidate) {
            newContainer = bestCandidate;
          }
        }
      }
    }

    if (!newContainer) {
      // 커서 위치에 적합한 컨테이너가 없으면 EditManager 루트로 폴백
      if (rootFrame && !rootFrame.contains(frame) && rootFrame !== frame) {
        newContainer = rootFrame;
      }
      if (!newContainer) {
        // editableRootId가 설정된 경우 document로 폴백하지 않고 root frame로 클램핑
        if (rootFrame) {
          newContainer = rootFrame;
        } else {
          // 커서 지점의 편집 페이지(드래그 frame 가림·빈 히트 스택도 rect 폴백으로
          // 해석)가 소속 페이지와 다르면 그 페이지로 reparent한다. 같은 페이지면
          // 소속 페이지(= 현재 부모)를 반환해 부모 변경 없음 → 일반 move로 귀결.
           const cursorPage = manager.resolvePageAtPoint(clientX, clientY);
          newContainer = cursorPage ?? (frame.closest('x-layout-page') as LayoutPageElement | null);
        }
      }
    }

    return newContainer;
  }

  /**
   * reparent 모드 드래그 중 커서 위치의 컨테이너에 하이라이트를 토글한다.
   *
   * 이전 하이라이트 대상과 새 대상이 다르면 이전 `reparent-target` 속성을 제거하고
   * 새 대상에 설정한다. 현재 부모와 동일한 컨테이너이거나 드래그 중인 frame 자신이면
   * 하이라이트를 제거한다.
   */
  private _updateReparentHighlight(frame: LayoutFrameElement, clientX: number, clientY: number): void {
    const target = this._findReparentContainer(frame, clientX, clientY);

    if (this._reparentHighlightTarget === target) return;

    if (this._reparentHighlightTarget) {
      this._reparentHighlightTarget.removeAttribute('reparent-target');
    }
    if (target) {
      target.setAttribute('reparent-target', '');
    }
    this._reparentHighlightTarget = target;
  }

  /**
   * reparent 하이라이트를 제거한다.
   * 드래그 종료(mouseup/ESC) 시 호출된다.
   */
  private _clearReparentHighlight(): void {
    if (this._reparentHighlightTarget) {
      this._reparentHighlightTarget.removeAttribute('reparent-target');
      this._reparentHighlightTarget = null;
    }
  }

  /**
   * reparent 모드 드래그 중 frame 위치 갱신.
   *
   * 부모 안에서는 `_computeNewPosition`(클램핑) 결과로 `frame.left`/`frame.top`을 설정하여
   * 일반 이동(텍스트 회피 등)과 동일하게 동작한다.
   * 클램핑이 걸려 부모 밖으로 나가면 `frame.left`/`frame.top`을 클램핑 위치로 고정하고
   * `frame.style.transform`으로 초과분만 추가 이동하여 부모 렌더링 크기를 유지한다.
   * 다시 부모 안으로 돌아오면 transform을 해제하고 일반 이동으로 복귀한다.
   *
   * 커서가 frame 소속이 아닌 다른 페이지 위(`crossTargetPage`)에 있고 frame이 static이면
   * `_snapCrossPageStaticPreview`로 그 페이지의 그리드 셀(단/라인)에 시각적으로 스냅한다.
   * 스냅 실패 시 기존 자유 이동(transform)으로 폴백한다.
   *
   * @param frame - 이동할 frame
   * @param dx - 마우스 X delta (px)
   * @param dy - 마우스 Y delta (px)
   * @param state - frame의 드래그 상태
   * @param crossTargetPage - 커서가 위치한 타깃 페이지. 같은 페이지면 `null`
   */
  private _applyReparentDragMove(
    frame: LayoutFrameElement,
    dx: number,
    dy: number,
    state: FrameDragState,
    crossTargetPage: LayoutPageElement | null = null,
  ): void {
    const manager = this._manager;

    // 걸침 프레임(B-16/B-18/B-20): DOM 상자는 해석 렌더 사각형이라 선언 left/top setter로는
    // 화면이 따라오지 않는다(해석은 문서 layout에서만 갱신 — C-3). 커밋(`_applySpanDrop`)과
    // 동일한 인코더+해석기가 산출한 스냅 렌더 사각형(해당 면 단 너비 반영)을 인라인
    // 박스로 추종시키고, mouseup이 인라인 포함 rect에서 실제 드롭 위치를 재인코딩한다 —
    // 프리뷰 ≡ 커밋. 해석 실패/스냅 비활성은 자유 transform 추종 폴백.
    if (frame.engine?.crossPageSpan) {
      const scale = manager.scale;
      const preview = this._spanDragPreviewRect(frame, state, dx, dy);
      if (preview) {
        // 인라인 프리뷰 적용 시 잔류 transform을 해제한다 — 구형 자유 추종/스냅
        // transform이 남으면 인라인 위치에 겹쳐 상자가 이중 이동된다.
        applyHostTransform(frame, {});
        this._applySpanInline(frame, preview);
        this._applySpanContentPreview(frame, preview.override);
        this._reserveReparentOutside(frame, state, frame.left, frame.top);
        return;
      }
      if (frame.engine?.data?.crossPage || state.spanStartOverride !== null) {
        applyHostTransform(frame, { translateX: dx / scale, translateY: dy / scale });
        this._applySpanContentPreview(frame, state.spanStartOverride);
        this._reserveReparentOutside(frame, state, frame.left, frame.top);
        return;
      }
    }

    // 비걸침 프레임도 드래그 상자로 면 경계를 넘으면 커밋에서 스팬으로 전환된다(D-9) —
    // 전환 예정 배치(해당 면 단 너비 반영)를 똑같이 프리뷰한다(B-21). 상자가 한 면 안에
    // 남으면 null을 반환해 기존 정상/reparent 시각화를 그대로 쓴다.
    // lockup 멤버는 걸침(span)이 금지(ENGINE.md §15 R13)이므로 스팬 프리뷰를 건너뛰고
    // 자유 이동/클램프 경로로 내려간다 — 개별 멤버가 걸침으로 시각화되는 것을 차단한다.
    if (frame.lockupId === undefined) {
      const nonSpanPreview = this._spanDragPreviewRect(frame, state, dx, dy);
      if (nonSpanPreview) {
        applyHostTransform(frame, {});
        this._applySpanInline(frame, nonSpanPreview);
        this._applySpanContentPreview(frame, nonSpanPreview.override);
        this._reserveReparentOutside(frame, state, frame.left, frame.top);
        return;
      }
    }

    // 인라인 프리뷰 잔류 정리 — 이하 일반 시각화(선언 setter/transform)가 우세하도록.
    this._clearSpanInline(frame);
    this._applySpanContentPreview(frame, state.spanStartOverride);
    this._applyTransientSizePreview(frame, null);

    // 클램핑된 위치 계산 (부모 안에서의 최대 이동 가능 위치)
    const clamped = this._computeNewPosition(frame, dx, dy, state.startLeft, state.startTop);

    // 클램핑 없는 자유 이동 위치 계산 (부모 밖으로 나가는 경우)
    let deltaMmX = manager.screenDeltaToMm(dx);
    let deltaMmY = manager.screenDeltaToMm(dy);
    // 회전 frame: _computeNewPosition과 동일하게 델타를 **부모 회전**만 역회전해
    // 스켈레톤 좌표계로 강등 — isInside 판정(클램프 vs 자유)이 일관된 좌표계에서
    // 이뤄져야 부모 밖 진입 시점이 정확해진다. 프레임 자체 회전은 중심 기준이라
    // left/top 병진에 무관하므로 소유 absTransformS가 아닌 부모 absTransform을 쓴다.
    const rotated = inverseRotateDelta(frame.engine?.parent.absTransform, deltaMmX, deltaMmY);
    deltaMmX = rotated.dx;
    deltaMmY = rotated.dy;
    let freeLeft: number;
    let freeTop: number;
    if (frame.position === 'static') {
      const parentModel = frame.parentModel;
      if (parentModel) {
        const { columnCoords, lineHeight } = parentModel;
        const editAreaTop = columnCoords[0]?.y1 ?? 0;
        const startAbsLeft = columnCoords[state.startLeft]?.x1 ?? 0;
        const startAbsTop = editAreaTop + lineHeight * state.startTop;
        const { column, line } = snapMmToGrid(parentModel, startAbsLeft + deltaMmX, startAbsTop + deltaMmY);
        freeLeft = column;
        freeTop = line;
      } else {
        freeLeft = state.startLeft;
        freeTop = state.startTop;
      }
    } else {
      freeLeft = state.startLeft + deltaMmX;
      freeTop = state.startTop + deltaMmY;
    }

    const isInside = Math.abs(clamped.left - freeLeft) < 0.01 && Math.abs(clamped.top - freeTop) < 0.01;

    if (isInside) {
      // 부모 안: frame.left/top으로 이동, transform 해제 (회전 유지)
      applyHostTransform(frame, {});
      if (frame.left !== clamped.left) frame.left = clamped.left;
      if (frame.top !== clamped.top) frame.top = clamped.top;
      state.reparentOutside = null;
      this._unsuppressFrameHitTesting(frame);
    } else {
      // 부모 밖: frame.left/top을 클램핑 위치로 고정, transform으로 초과분 이동
      // 부모 밖으로 나온 frame은 커서를 가린다 — 히트 테스트에서 제외해
      // 드롭 지점 아래의 컨테이너(elementsFromPoint 스택)이 드러나게 한다.
      // 위치 고정 대입은 신규 예약 시에만 수행한다(기존 예약 앵커 보존).
      const hadReservation = state.reparentOutside !== null;
      const reservation = state.reparentOutside
        ?? this._reserveReparentOutside(frame, state, clamped.left, clamped.top);
      if (!hadReservation) {
        if (frame.left !== clamped.left) frame.left = clamped.left;
        if (frame.top !== clamped.top) frame.top = clamped.top;
      }
      // 진입 시점부터의 마우스 delta를 transform으로 적용.
      // 부모에 CSS transform: scale(s)이 적용되어 있으면 자식의 transform도
      // scale의 영향을 받으므로, scale로 나누어 보정한다.
      const outsideDx = (state.lastClientX - reservation.mouseStartX) / manager.scale;
      const outsideDy = (state.lastClientY - reservation.mouseStartY) / manager.scale;

      // static + cross-page: 타깃 페이지 그리드 셀에 시각적으로 스냅한다.
      // mouseup의 `_tryReparent`는 `getBoundingClientRect()`(transform 포함)로
      // 드롭 좌표를 계산하므로, 프리뷰 스냅이 곧 드롭 위치가 된다.
      if (
        frame.position === 'static'
        && crossTargetPage !== null
        && this._snapCrossPageStaticPreview(frame, state, crossTargetPage)
      ) {
        return;
      }

      applyHostTransform(frame, { translateX: outsideDx, translateY: outsideDy });

      if (frame.position === 'absolute' && crossTargetPage !== null && manager.snapEnabled) {
        const targetCtx = this._getSnapContextForContainer(crossTargetPage, frame);
        const targetRect = crossTargetPage.getBoundingClientRect();
        const pxPerMm = crossTargetPage.ppm * manager.scale;
        if (pxPerMm > 0) {
          const rawRect = frame.getBoundingClientRect();
          const rawLeftMm = (rawRect.left - targetRect.left) / pxPerMm;
          const rawTopMm = (rawRect.top - targetRect.top) / pxPerMm;
          const widthMm = rawRect.width / pxPerMm;
          const heightMm = rawRect.height / pxPerMm;
          const snapped = snapAbsoluteMove(
            { left: rawLeftMm, top: rawTopMm, width: widthMm, height: heightMm },
            targetCtx.candidates,
            manager.screenPxToMm(SNAP_THRESHOLD_PX),
            targetCtx.parentOffsetInPage,
          );
          const snapDxPx = ((snapped.left - rawLeftMm) * pxPerMm) / manager.scale;
          const snapDyPx = ((snapped.top - rawTopMm) * pxPerMm) / manager.scale;
          if (Math.abs(snapDxPx) > 1e-4 || Math.abs(snapDyPx) > 1e-4) {
            applyHostTransform(frame, {
              translateX: outsideDx + snapDxPx,
              translateY: outsideDy + snapDyPx,
            });
          }
          manager.clearSmartGuides();
          crossTargetPage.setSmartGuides(snapped.activeGuides);
        }
      }
    }
  }

  /**
   * 드래그 시작 프레임의 스켈레톤(비회전) 시작 상자를 캡처한다 (viewport px).
   *
   * 걸침 드롭 인코더(`encodeSpanDrop`/`encodeSpanGeometry`/`encodeSpanCollapse`)는
   * S-공간 선언 기하를 소비한다(RC-6: 회전은 표시 파라미터). 그러나
   * `getBoundingClientRect()`는 회전 프레임의 **AABB**(회전분 부풀림)를 반환하므로,
   * 이 값을 그대로 드롭 상자로 쓰면 `lineCountFor(rect.height)`(static) 또는
   * `rect.height`(absolute)가 회전분만큼 부풀어 드래그/커밋마다 높이가 커진다.
   *
   * 회전은 중심 기준이므로 AABB 중심은 스켈레톤 중심과 일치한다(회전 불변).
   * 따라서 AABB 중심에서 스켈레톤 치수(`engine.absWidth`/`absHeight`, mm → px)의
   * 절반을 빼 스켈레톤 rect를 재구성한다. 회전 0이면 원래 AABB(= 스켈레톤)를
   * 그대로 반환해 기존 경로와 byte-identical하다.
   *
   * @param frame - 드래그 시작 프레임
   * @returns 스켈레톤(비회전) 시작 상자 (viewport px)
   * @example
   * ```ts
   * // 회전 90° 프레임: getBoundingClientRect()는 폭/높이가 뒤바뀐 AABB지만,
   * // 이 헬퍼는 엔진 absWidth/absHeight로 원래 스켈레톤 폭/높이를 복원한다.
   * const rect = this._captureSpanStartRect(frame);
   * ```
   */
  private _captureSpanStartRect(frame: LayoutFrameElement): { left: number; top: number; width: number; height: number } {
    const rect = frame.getBoundingClientRect();
    const rotation = frame.rotation ?? 0;
    if (rotation === 0 || !frame.engine) {
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    }
    // px → mm의 역(pxPerMm = ppm × scale). screenPxToMm(1) = 1 / (ppm × scale).
    const pxPerMm = 1 / this._manager.screenPxToMm(1);
    const wPx = frame.engine.absWidth * pxPerMm;
    const hPx = frame.engine.absHeight * pxPerMm;
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    return { left: centerX - wPx / 2, top: centerY - hPx / 2, width: wPx, height: hPx };
  }

  /**
   * 드래그 시작 상자 + 전체 마우스 델타의 드롭 사각형(행-로컬 mm) — 프리뷰와
   * 커밋이 동일 입력으로 인코딩한다(커밋 ≡ 프리뷰, 구성으로 보장).
   *
   * 단과 렌더 폭은 분리된다(B-25). static 인코딩은 이 상자에서 **위치**(좌상단
   * 열·상단 라인)만 소비하고 크기는 선언 총단수에서 온다 — 상자 폭(렌더 mm,
   * 걸침 시 면 경계 패딩 포함)을 단수 유도에 쓰면 왕복마다 단수가 자란다.
   * 상자 폭은 수렴의 중심 면 판정에만 쓰인다. absolute는 mm 연속 좌표라
   * 상자 폭이 곧 선언 폭이다 — 그대로 통과한다(거터 위에 있든 없든 불변).
   *
   * 걸침 프레임(`alreadySpanning`) 및 **전환 중인 프레임**(비걸침 → 걸침, 상자
   * 폭이 2+ 면에 걸친 순간)은 자유 위치를 `clampSpanMoveToRow`로 행(스프레드)
   * 좌우·상하 경계에 클램프한다 — 강체 이동(크기 보존)이므로 스팬이 스프레드
   * 밖으로 밀려나가거나 소거되는 것을 막는다(계약 D-4). `alreadySpanning`만
   * 보면 전환 순간(`crossPage`가 아직 미기입)에 클램프가 빠지므로, 상자의
   * 좌·우단이 서로 다른 면을 가리키는지(`wouldSpan`)를 함께 게이트한다.
   * 프리뷰·커밋이 같은 이 함수를 쓰므로 클램프도 동일하게 적용되어 WYSIWYP(C-5)가 유지된다.
   *
   * 폭/높이는 px(`start.width/height`)이 아니라 **엔진의 정확한 mm**(`absWidth`/
   * `absHeight` — 걸침 시 `spanWidthMm`/`spanHeightMm`)을 쓴다. px→mm 왕복
   * 반올림이 `maxX − width`를 한 칸 밀어내 컬럼 스냅(`columnIndexAt`)이 1단
   * 짧게 잘리는 것을 막는다(정확한 스팬 폭이면 `maxX − width`가 정확히 단 경계에
   * 떨어진다).
   *
   * @param state - 드래그 상태 (시작 상자 `spanStartRect` 소비)
   * @param ctx - 스프레드 행 기하 문맥 (rowPages·원점)
   * @param dxPx - 드래그 x 델타(px)
   * @param dyPx - 드래그 y 델타(px)
   * @param frame - 드래그 중인 프레임 (정확한 폭/높이·걸침 판정 소스)
   * @returns 행-로컬 mm 드롭 사각형. 시작 상자가 없으면 null.
   * @throws 없음
   */
  private _spanDropRect(
    state: FrameDragState,
    ctx: SpanRowCtx,
    dxPx: number,
    dyPx: number,
    frame: LayoutFrameElement,
  ): { left: number; top: number; width: number; height: number } | null {
    const manager = this._manager;
    const start = state.spanStartRect;
    if (!start) return null;
    const engine = frame.engine;
    const startSpanWidth = state.spanStartOverride?.spanWidthMm;
    const declaredWidth = (engine?.data?.position ?? 'static') === 'absolute' ? state.originalWidth : undefined;
    const viewWidth = startSpanWidth
      ?? (declaredWidth && declaredWidth > 0 ? declaredWidth : undefined)
      ?? (engine && engine.absWidth > 0 ? engine.absWidth : Math.max(1, manager.screenPxToMm(start.width)));
    const height = state.spanStartOverride?.spanHeightMm
      ?? (engine ? engine.absHeight : manager.screenPxToMm(start.height));
    const leftViewMm = ctx.originLeftMm + manager.screenPxToMm(start.left - ctx.originLeft) + manager.screenPxToMm(dxPx);
    let left = ctx.viewToPhysicalX(leftViewMm);
    const right = ctx.viewToPhysicalX(leftViewMm + viewWidth);
    const width = Math.max(1, right - left);
    let top = ctx.originTopMm + manager.screenPxToMm(start.top - ctx.originTop) + manager.screenPxToMm(dyPx);
    // 전환(비걸침→걸침)도 클램프: 상자 좌단·우단이 다른 면을 가리키면 스팬 후보다.
    const alreadySpanning = engine?.data?.crossPage !== undefined;
    const leftPage = pageAtRowX(ctx.rowPages, left);
    const rightPage = pageAtRowX(ctx.rowPages, left + width);
    const wouldSpan = leftPage !== null && rightPage !== null && rightPage.pageNumber !== leftPage.pageNumber;
    if (alreadySpanning || wouldSpan) {
      const clamped = clampSpanMoveToRow(ctx.rowPages, { left, top, width, height });
      left = clamped.left;
      top = clamped.top;
    }
    return { left, top, width, height };
  }

  /**
   * 걸침/면 경계 드래그의 스냅 프리뷰 사각형(B-18/B-20/B-21).
   *
   * 커밋(`_applySpanDrop`)과 동일한 파이프라인으로 스냅된 **완전한 렌더 사각형**
   * (위치+크기 — 해당 면들의 단 너비가 반영된다)을 현재 소유 면 로컬 mm로
   * 반환한다 — 프리뷰 ≡ 커밋. 호출자는 `_applySpanInline`으로 반영하고,
   * 스팬 전환 구간에서는 `override`로 내부 콘텐츠를 실시간 재래핑한다
   * (`_applySpanContentPreview`).
   * - 스팬이 유지되는 구간: `encodeSpanDrop`+해석기의 `renderRect` (+ `override`)
   * - 걸침이 해소되는 구간(스팬 한정): 커밋의 collapse 배치(격자 양자화, 단일 면 `override`)
   * - 면 경계를 넘는 비걸침 프레임: 전환될 스팬 배치(B-21, + `override`)
   * 절대 프레임·스냅 비활성·한 면 안의 비걸침(기존 시각화 소관)은 null.
   */
  private _spanDragPreviewRect(
    frame: LayoutFrameElement,
    state: FrameDragState,
    dxPx: number,
    dyPx: number,
  ): { left: number; top: number; width: number; height: number; override: CrossPageSpanOverride | null } | null {
    const manager = this._manager;
    const ownerPage = frame.parentElement;
    if (!(ownerPage instanceof LayoutPageElement)) return null;
    const data = frame.engine?.data ?? frame.data;
    const isStatic = (data.position ?? 'static') === 'static';
    if (isStatic && !manager.snapEnabled) return null;
    const ctx = this._spanCtxForPage(ownerPage);
    if (!ctx) return null;
    const start = state.spanStartRect;
    if (!start) return null;
    const dropRect = this._spanDropRect(state, ctx, dxPx, dyPx, frame);
    if (!dropRect) return null;
    const placement = encodeSpanDrop(ctx.rowPages, ctx.ownerEntry.pageNumber, data, dropRect);
    if (placement) {
      const resolution = resolveCrossPage(
        spanRowDocMeta(ctx.engine),
        spanRowPagesData(ctx.engine),
        placement.ownerPageIndex,
        placement.frameData,
        true,
        ctx.gutters,
      );
      if (!resolution) return null;
      const offsetMm = ctx.pageViewLeftMm(placement.ownerPageIndex) - ctx.pageViewLeftMm(ctx.ownerEntry.pageIndex);
      return {
        left: resolution.renderRect.left + offsetMm,
        top: resolution.renderRect.top,
        width: resolution.renderRect.width,
        height: resolution.renderRect.height,
        override: {
          renderRect: resolution.renderRect,
          spanWidthMm: resolution.spanWidthMm,
          spanHeightMm: resolution.renderRect.height,
          totalColumns: resolution.totalColumns,
          ownerPageIndex: resolution.ownerPageIndex,
        },
      };
    }
    // 걸침 해소 구간(스팬 한정) — 커밋의 collapse 배치를 그대로 프리뷰한다(B-20).
    // 비걸침 프레임의 한 면 안 착지는 기존 reparent 시각화 소관(B-21에서 제외).
    // 단, static 프레임이 드래그 중 스트래들로 전환된 경우는 `data.crossPage`가 아직 미기입
    // (커밋 전)이라 `engine.crossPageSpan`만으로 걸침 상태를 판정해 수렴 폭을 추적하고,
    // absolute 비걸침 프레임은 한 면 안으로 들어오면 null을 반환해 일반 단일 면/reparent
    // 스마트 스냅 경로로 복귀시킨다.
    if (!data.crossPage && (!isStatic || !frame.engine?.crossPageSpan)) return null;
    const collapse = encodeSpanCollapse(ctx.rowPages, ctx.ownerEntry.pageNumber, data, dropRect);
    if (!collapse) return null;
    const newOwnerEntry = ctx.rowPages.find(e => e.pageNumber === collapse.ownerPageNumber);
    if (!newOwnerEntry) return null;
    const collapseOffsetMm = ctx.pageViewLeftMm(newOwnerEntry.pageIndex) - ctx.pageViewLeftMm(ctx.ownerEntry.pageIndex);
    const collapseRect = declaredRenderRectOf(collapse.frameData, newOwnerEntry, collapseOffsetMm);
    const ownerLocalRect = declaredRenderRectOf(collapse.frameData, newOwnerEntry, 0);
    // 단일 면 오버라이드로 수렴 폭을 추적한다(B-36 동일) — de-span(null)은 _data.width 원본으로
    // 한 번만 재래핑해 수렴 폭을 추적하지 못한다.
    const singleFaceOverride: CrossPageSpanOverride = {
      renderRect: ownerLocalRect,
      spanWidthMm: ownerLocalRect.width,
      spanHeightMm: ownerLocalRect.height,
      totalColumns: (collapse.frameData.position ?? 'static') === 'static' ? Math.max(1, collapse.frameData.width) : undefined,
      ownerPageIndex: newOwnerEntry.pageIndex,
    };
    return { ...collapseRect, override: singleFaceOverride };
  }

  /**
   * cross-page 드래그 중 static frame을 타깃 페이지의 그리드 셀(컬럼/라인)에
   * 시각적으로 스냅한다(B-22: 착지 크기 인라인 박스).
   *
   * mouseup 시 `_tryReparent`가 `frame.getBoundingClientRect()`(인라인 박스
   * 포함)에서 착지 크기 앵커로 셀을 계산하므로, 여기서 보여준 셀이 곧 드롭 후
   * 확정될 그리드 좌표가 된다 — 프리뷰 ≡ 커밋.
   *
   * B-31/B-39: 셀 스냅은 **착지가 타깃 면 reparent일 때만** 보여준다 — 상자가
   * 소유 면을 벗어난 뒤(상자 좌단이 거터 또는 타 면) 커서 또는 상자 좌단이 타깃
   * 면을 가리킬 때(mouseup 커밋의 `boxDrop` ∪ `cursorOverOther && boxLeftOffOwner`
   * 와 동일한 자). 우측 끝만 폴드를 넘은 걸침 캐치 구간(상자 좌단이 소유 면에
   * 남음, 스팬 인코딩 remaining<1)에서 스냅이 우기면 상자 전체가 타깃 면 첫 단으로
   * 순간이동했다가, 좌단이 걸침 가능 단에 도달해 B-21 스트래들 프리뷰가 결합될 때
   * 돌아온다 — 커밋(소유 면 잔류 no-op)과 어긋나는 프리뷰 ≢ 커밋 위반이다.
   * B-39는 B-31의 "커서 ∪ 상자 좌단"이 우측 그랩(그랩점이 상자 우단 근처)에서
   * 커서가 폴드를 먼저 넘어 캐치 구간에서도 열리는 구멍을 닫는다. 이 구간은
   * 호출자의 기존 자유 추종 transform이 맡는다.
   *
   * @param frame - 드래그 중인 static frame
   * @param state - frame의 드래그 상태 (`spanStartRect` 캡처 필요)
   * @param targetPage - 커서가 위치한 타깃 페이지
   * @returns 스냅 적용 여부. `targetPage.model`이 없거나 착지가 reparent가 아니면 `false` (자유 이동 폴백)
   */
  private _snapCrossPageStaticPreview(
    frame: LayoutFrameElement,
    state: FrameDragState,
    targetPage: LayoutPageElement,
  ): boolean {
    const manager = this._manager;
    const targetModel = targetPage.model;
    const start = state.spanStartRect;
    if (!start || !targetModel) return false;

    const freeLeftPx = start.left + (state.lastClientX - state.startMouseX);
    const freeYPx = start.top + (state.lastClientY - state.startMouseY) + start.height / 2;
    const framePage = frame.closest('x-layout-page');
    const boxLeftPage = manager.resolvePageAtPoint(freeLeftPx, freeYPx);
    const cursorOnTarget = manager.resolvePageAtPoint(state.lastClientX, state.lastClientY) === targetPage;
    if (!(boxLeftPage === targetPage || (cursorOnTarget && boxLeftPage !== framePage))) {
      return false;
    }

    // 현재 transform을 해제한다 — 인라인 프리뷰가 이어서 위치를 지정한다.
    applyHostTransform(frame, {});
    const targetRect = targetPage.getBoundingClientRect();

    // 앵커 크기는 착지 크기(타깃 그리드 피치) — `_tryReparent`의 착지 크기
    // 앵커(B-22)와 동일해야 프리뷰 셀 = 커밋 셀이 된다.
    const landing = staticLandingSizeMm(targetModel, frame.width, frame.height);
    const isStaticPreview = (frame.engine?.data?.position ?? 'static') === 'static';
    const engine = frame.engine;
    const baseW = engine?.absWidth ?? manager.screenPxToMm(start.width);
    const baseH = engine?.absHeight ?? manager.screenPxToMm(start.height);
    const wMm = isStaticPreview && landing.width > 0 ? landing.width : baseW;
    const hMm = isStaticPreview && landing.width > 0 ? landing.height : baseH;

    // 자유 시각 위치: 드래그 시작 상자 + 전체 마우스 델타(중심 기준). 과거의
    // "클램프 위치 + 부모 밖 진입 시점 델타" 앵커는 진입 시점(B-21 훅이 상자를
    // 넘긴 뒤에야 진입)에 따라 자유 위치가 수백 px 무시돼 착지 셀이 폭만큼
    // 밀리거나 고정됐다(B-23). `_spanDragPreviewRect`와 동일 파생으로 전환한다.
    const freeCenterPxX = start.left + start.width / 2 + (state.lastClientX - state.startMouseX);
    const freeCenterPxY = start.top + start.height / 2 + (state.lastClientY - state.startMouseY);

    // 타깃 페이지 mm 좌표 → nearestColumn/nearestLine (드롭 공식과 동일)
    const { leftMm, topMm } = this._aabbCenterToOriginMm(freeCenterPxX, freeCenterPxY, targetRect, wMm, hMm);

    const { columnCoords, lineHeight } = targetModel;
    const editAreaTop = columnCoords[0]?.y1 ?? 0;

    const { column, line } = snapMmToGrid(targetModel, leftMm, topMm);
    const clamped = clampStaticToContainer(
      targetPage,
      column,
      line,
      frame.width,
      frame.height,
    );

    // 착지 모습 그대로 프리뷰한다(B-22): 타깃 그리드의 단/라인 피치로 렌더될
    // 상자(선언 단/라인 수 × 타깃 그리드)를 인라인 박스로 보여준다. translate만
    // 쓰면 출발 면의 mm 폭이 그대로 남아 단 수가 다른 면에서 커밋(재양자화된
    // 폭)과 어긋난다. mouseup의 `_tryReparent`가 이 인라인 rect를 읽으며,
    // 착지 크기 앵커(B-22) 때문에 같은 셀에 확정된다 — 프리뷰 ≡ 커밋.
    const cellX1 = columnCoords[clamped.left]?.x1 ?? 0;
    const cellX2 = columnCoords[Math.min(columnCoords.length - 1, clamped.left + frame.width - 1)]?.x2 ?? cellX1;
    const cellTop = editAreaTop + lineHeight * clamped.top;
    // 착지 높이는 엔진 `staticLandingSizeMm`의 `landing.height`(위 `hMm`)이 단일 소스다 —
    // 정적 프레임 높이 공식((N-1)·lineHeight + fontSize)을 인라인으로 재계산하지 않는다.
    // 페이지 오프셋(x·y) — 프레임은 아직 현재 소유 면 DOM에 있으므로 인라인
    // 좌표는 현재 면 기준이다. 세로 스택 문서에서는 y 오프셋도 필요하다(B-22).
    const currentOwnerPage = frame.closest('x-layout-page');
    let pageOffLeftMm = 0;
    let pageOffTopMm = 0;
    if (currentOwnerPage) {
      const curRect = currentOwnerPage.getBoundingClientRect();
      pageOffLeftMm = manager.screenPxToMm(targetRect.left - curRect.left);
      pageOffTopMm = manager.screenPxToMm(targetRect.top - curRect.top);
    }
    this._applySpanInline(frame, {
      left: cellX1 + pageOffLeftMm,
      top: cellTop + pageOffTopMm,
      width: cellX2 - cellX1,
      height: hMm,
    });
    // 착지 크기(목표 단 피치)로 내부 콘텐츠를 실시간 재래핑하고, 이후 rAF의
    // `_applyCrossPageOverlays`가 `engine.absWidth`를 읽어 transient 오버랩 폭도
    // 목표 기하로 동기화한다(비스팬 → `_crossPageSpan` 비접촉, 라우팅 불변).
    this._applyTransientSizePreview(frame, {
      renderRect: { left: 0, top: 0, width: cellX2 - cellX1, height: hMm },
      spanWidthMm: cellX2 - cellX1,
      spanHeightMm: hMm,
      totalColumns: Math.max(1, Math.floor(frame.width ?? 1)),
    });
    return true;
  }

  /**
   * 크로스페이지 드래그 중 드래그 frame들의 임시 오버레이를 적용/갱신/해제한다.
   *
   * 커서가 다른 페이지(`crossTargetPage`) 위에 있으면 드래그 중인 모든 frame
   * (단일·다중 선택)의 현재 화면 위치(transform 포함)를 대상 페이지 로컬 mm로
   * 변환해 `TransientOverlay`를 주입하고, 대상 페이지 문단이 드래그 중에도
   * 회피하도록 한다. 페이지를 벗어나거나 드래그가 종료되면 이전 페이지의
   * 임시 오버레이를 해제한다.
   *
   * @param frames - 드래그 중인 frame들 (단일·다중 선택)
   * @param crossTargetPage - 커서가 위치한 타깃 페이지. 없으면 `null`(해제)
   */
  private _applyCrossPageOverlays(
    frames: LayoutFrameElement[],
    crossTargetPage: LayoutPageElement | null,
  ): void {
    if (this._transientOverlayPage && this._transientOverlayPage !== crossTargetPage) {
      this._transientOverlayPage.setTransientDragOverlays([]);
      this._transientOverlayPage = null;
      this._clearTransientConsumerOverlays();
    }
    if (!crossTargetPage) {
      this._clearTransientConsumerOverlays();
      return;
    }

    const targetRect = crossTargetPage.getBoundingClientRect();
    // 매 이동마다 새 인스턴스 — 참조 변화가 overlayEngines 캐시를 무효화한다.
    const overlays: FrameEngine[] = [];
    for (const frame of frames) {
      if (!frame.engine) continue;
      const engine = frame.engine;
      // 회전 frame은 getBoundingClientRect()가 P-공간 AABB(부풀림)를 주므로,
      // 회전 불변인 중심(AABB 중심)을 앵커로 S-공간 스켈레톤 rect를 구한다.
      // absRect는 스켈레톤이어야 relQuadFromRect가 회전을 1회만 적용한다
      // (AABB를 넣으면 회전 이중 적용 → 과대 오버랩 상단/하단 여백 버그).
      const frameRect = frame.getBoundingClientRect();
      const wMm = engine.absWidth;
      const hMm = engine.absHeight;
      const centerPxX = frameRect.left + frameRect.width / 2;
      const centerPxY = frameRect.top + frameRect.height / 2;
      const { leftMm, topMm } = this._aabbCenterToOriginMm(centerPxX, centerPxY, targetRect, wMm, hMm);
      const rect: AbsRect = {
        absLeft: leftMm,
        absTop: topMm,
        absWidth: wMm,
        absHeight: hMm,
      };
      overlays.push(new TransientOverlay(engine, rect) as unknown as FrameEngine);
    }
    this._transientOverlayPage = crossTargetPage;
    crossTargetPage.setTransientDragOverlays(overlays);

    // 드래그 프레임 자신의 소비자 문맥 재스코프: 물리 부모(A) 형제 대신 타깃(B) 형제를
    // A 로컬로 병진한 뷰로 교체한다. A면 이미지(phantom)가 후보에서 빠지고, B면 실제
    // 콘텐츠가 후보로 들어온다.
    const targetEngine = crossTargetPage.engine;
    const draggedIds = new Set<string>();
    for (const frame of frames) {
      const id = frame.engine?.data?.id;
      if (id) draggedIds.add(id);
    }
    const consumerFrames: LayoutFrameElement[] = [];
    for (const frame of frames) {
      const engine = frame.engine;
      const sourcePage = frame.closest('x-layout-page') as LayoutPageElement | null;
      if (!engine || !sourcePage || !targetEngine) {
        this._clearConsumerForFrame(frame);
        continue;
      }
      // 커밋된 걸침(선언 `data.crossPage`)·전환 중(스팬 프리뷰 `crossPageSpan`) 프레임은
      // span 경로가 오버랩을 담당하므로 소비자 채널을 설정하지 않는다.
      if (engine.data.crossPage || engine.crossPageSpan) {
        this._clearConsumerForFrame(frame);
        continue;
      }
      // 커서만 타 면에 올라가고 프레임 자체는 이동하지 않은 경우(정적 프레임·미세 델타)는
      // 엔진 위치가 stale하지 않다. 이때 소비자 채널을 걸면 오버랩이 커서 위치에 따라
      // 뒤집히므로(flaky), 프레임이 실제로 소유 면을 벗어난(`reparentOutside` 예약) 경우만
      // 소비자 채널을 설정한다.
      const dragState = this._dragStates.get(frame);
      if (!dragState || dragState.reparentOutside === null) {
        this._clearConsumerForFrame(frame);
        continue;
      }
      const ownerRect = sourcePage.getBoundingClientRect();
      const dxMm = this._manager.screenPxToMm(targetRect.left - ownerRect.left);
      const dyMm = this._manager.screenPxToMm(targetRect.top - ownerRect.top);
      const consumer: FrameEngine[] = [];
      for (const s of targetEngine.childFrameEngines) {
        if (s.data?.id && draggedIds.has(s.data.id)) continue;
        const a = s.absRect;
        consumer.push(new TransientOverlay(s, {
          absLeft: a.absLeft + dxMm,
          absTop: a.absTop + dyMm,
          absWidth: a.absWidth,
          absHeight: a.absHeight,
        }) as unknown as FrameEngine);
      }
      engine.setTransientConsumerOverlays(consumer);
      consumerFrames.push(frame);
    }
    this._transientConsumerFrames = consumerFrames;

    // 드래그 프레임 자신의 문단을 재렌더해 교체된 오버랩 문맥을 반영한다.
    for (const frame of consumerFrames) {
      for (const tf of frame.querySelectorAll<LayoutTextFrameElement>('x-layout-text-frame')) {
        tf.renderForDrag();
      }
    }
  }

  /**
   * 단일 프레임의 소비자 오버랩 문맥을 해제한다(설정된 경우에만).
   *
   * 소비자 채널 설정 루프에서 프레임이 가드에 걸려 스킵될 때 호출한다 — 이전 rAF에서
   * 설정된 소비자 채널이 남으면 `_transientConsumerFrames`에서 빠져 드랍 시에도 해제되지
   * 않아 오버랩이 소실된다(stale 소비자 채널 방지).
   *
   * @param frame - 소비자 채널을 해제할 프레임
   * @returns 없음
   */
  private _clearConsumerForFrame(frame: LayoutFrameElement): void {
    const engine = frame.engine;
    if (engine && engine.clearTransientConsumerOverlays()) {
      for (const tf of frame.querySelectorAll<LayoutTextFrameElement>('x-layout-text-frame')) {
        tf.renderForDrag();
      }
    }
  }

  /** 크로스페이지 드래그 중 소비자 오버랩 문맥을 해제하고 문단을 원상 복귀한다. */
  private _clearTransientConsumerOverlays(): void {
    for (const frame of this._transientConsumerFrames) {
      const engine = frame.engine;
      if (engine && engine.clearTransientConsumerOverlays()) {
        for (const tf of frame.querySelectorAll<LayoutTextFrameElement>('x-layout-text-frame')) {
          tf.renderForDrag();
        }
      }
    }
    this._transientConsumerFrames = [];
  }

  /** 크로스페이지 드래그 중 임시 오버레이를 전부 해제한다. */
  private _clearTransientOverlay(): void {
    if (this._transientOverlayPage) {
      this._transientOverlayPage.setTransientDragOverlays([]);
    }
    this._transientOverlayPage = null;
    this._clearTransientConsumerOverlays();
    this._draggedDocEngine?.setControllerDraggedIds(new Set());
    this._draggedDocEngine = null;
  }

  /**
   * frame을 히트 테스트에서 제외한다 (부모 밖 진입 시 호출).
   *
   * 원래 pointer-events 값을 기록해 두었다가 `_unsuppressFrameHitTesting`/
   * `_restoreDragHitTesting`으로 원복한다. reparent 판정(`_tryReparent`의
   * `elementsFromPoint`)이 드롭 지점 아래의 컨테이너를 볼 수 있게 한다.
   *
   * @param frame - 제외할 frame
   */
  private _suppressFrameHitTesting(frame: LayoutFrameElement): void {
    if (this._dragHitTestSuppressed.some(([el]) => el === frame)) return;
    this._dragHitTestSuppressed.push([frame, frame.style.pointerEvents]);
    frame.style.pointerEvents = 'none';
  }

  /**
   * frame의 히트 테스트 제외를 해제한다 (부모 안 복귀 시 호출).
   *
   * @param frame - 해제할 frame
   */
  private _unsuppressFrameHitTesting(frame: LayoutFrameElement): void {
    const idx = this._dragHitTestSuppressed.findIndex(([el]) => el === frame);
    if (idx >= 0) {
      const entry = this._dragHitTestSuppressed[idx]!;
      frame.style.pointerEvents = entry[1];
      this._dragHitTestSuppressed.splice(idx, 1);
    }
  }

  /**
   * outside 진입 예약 — 히트테스트 서프레션 + B-23 앵커 캡처 (이미 예약됐으면 no-op).
   *
   * 스팬 프리뷰가 outside 분기를 가로채는 경로(스팬 훅·비걸침 전환 프리뷰)도
   * mouseup의 `elementsFromPoint` 컨테이너 탐지가 드래그 프레임에 가려지지
   * 않도록 동일하게 예약해야 한다. 앵커는 진입 시점 상자 — 리셋은 금지
   * (B-23: 앵커 부패로 착지 셀이 폭만큼 밀린다).
   *
   * @param frame - 드래그 frame (히트테스트에서 제외)
   * @param state - frame의 드래그 상태 (예약 앵커 기록)
   * @param anchorLeft - 예약 앵커 left (일반 경로: 클램프 위치)
   * @param anchorTop - 예약 앵커 top (일반 경로: 클램프 위치)
   * @returns 예약 객체 (신규 또는 기존 — 소비부의 null 좁힉 소스)
   * @throws 없음
   */
  private _reserveReparentOutside(frame: LayoutFrameElement, state: FrameDragState, anchorLeft: number, anchorTop: number): NonNullable<FrameDragState['reparentOutside']> {
    if (state.reparentOutside !== null) return state.reparentOutside;
    this._suppressFrameHitTesting(frame);
    state.reparentOutside = { mouseStartX: state.lastClientX, mouseStartY: state.lastClientY, left: anchorLeft, top: anchorTop };
    return state.reparentOutside;
  }

  /**
   * 히트 테스트 제외을 전부 원복한다. 드래그 종료(mouseup/ESC/detach) 시 호출한다.
   *
   * reparent 확정(`_tryReparent`)보다 **먼저** 원복하면 드래그 frame이 드롭
   * 지점을 다시 가려 판정이 실패하므로, 반드시 모든 드롭 처리 이후에 호출한다.
   */
  private _restoreDragHitTesting(): void {
    for (const [el, prev] of this._dragHitTestSuppressed) {
      el.style.pointerEvents = prev;
    }
    this._dragHitTestSuppressed = [];
  }

  /**
   * frame의 `FrameDragState`를 가져오거나, 없으면 새로 생성하여 반환한다.
   *
   * 다중 선택 드래그 시 각 frame의 시작 위치를 기록하기 위해 사용된다.
   *
   * @param frame - 상태를 조회/생성할 frame 요소
   * @returns frame의 `FrameDragState`
   * @throws 없음
   */
  private _getOrCreateDragState(frame: LayoutFrameElement): FrameDragState {
    let state = this._dragStates.get(frame);
    if (!state) {
      state = createDragState();
      this._dragStates.set(frame, state);
    }
    return state;
  }

  /**
   * 마우스 이벤트의 `composedPath()`를 순회하여 편집 가능한(드래그/이동 대상) frame를 찾는다.
   *
   * shadow DOM 내부의 frame도 `composedPath()`를 통해 추적할 수 있으며, 가장 먼저
   * 발견된 편집 가능한 frame를 반환한다 (이벤트 타깃에 가장 가까운 frame).
   * TD 내부의 static frame는 드래그(이동, reparent) 대상이 아니므로 건너뛰고
   * 셀을 감싼 부모 frame로 귀결하며, TD 내부의 absolute frame는 드래그 가능하다.
   *
   * @param event - 마우스 이벤트
   * @returns 편집 가능한 frame 요소. 없으면 `null`
   * @throws 없음
   */
  private _findEditableFrameFromEvent(event: MouseEvent): LayoutFrameElement | null {
    const path = event.composedPath();
    for (const el of path) {
      if (el instanceof LayoutTableCellElement) {
        const innerFrame = el.items[0];
        if (innerFrame && this._isFrameEditable(innerFrame)) {
          if (innerFrame.position !== 'absolute') {
            const parentFrame = el.closest('x-layout-frame') as LayoutFrameElement | null;
            if (parentFrame && this._isFrameEditable(parentFrame)) {
              return parentFrame;
            }
            return null;
          }
          return innerFrame;
        }
        const parentFrame = el.closest('x-layout-frame') as LayoutFrameElement | null;
        if (parentFrame && this._isFrameEditable(parentFrame)) {
          return parentFrame;
        }
      }
      if (el instanceof LayoutFrameElement && this._isFrameEditable(el)) {
        // td-static frame는 드래그 불가 → 경로의 다음 frame로 계속
        if (el.parentElement instanceof LayoutTableCellElement && el.position !== 'absolute') {
          continue;
        }
        return el;
      }
    }
    return null;
  }

  /**
   * 마우스 이벤트에서 리사이즈 핸들의 방향을 가져온다.
   *
   * `composedPath()`를 순회하여 `resize-handle` 클래스를 가진 요소를 찾고,
   * 해당 요소의 `data-handle` 속성에서 방향을 읽는다.
   *
   * @param event - 마우스 이벤트
   * @param _frame - frame 요소 (현재 사용되지 않음)
   * @returns 핸들 방향. 없으면 `null`
   */
  private _getResizeHandle(event: MouseEvent, _frame: LayoutFrameElement): 'top' | 'bottom' | 'left' | 'right' | 'nw' | 'ne' | 'sw' | 'se' | null {
    for (const el of event.composedPath()) {
      if (el instanceof HTMLElement && el.classList.contains('resize-handle')) {
        return (el.getAttribute('data-handle') as 'top' | 'bottom' | 'left' | 'right' | 'nw' | 'ne' | 'sw' | 'se') ?? null;
      }
    }
    return null;
  }

  /**
   * 진행 중인 모든 드래그/리사이즈 세션을 취소한다.
   *
   * `detach()` 시 호출되어 진행 중인 드래그/리사이즈가
   * 리스너 해제 후에도 계속 진행되지 않도록 한다.
   *
   * 처리 순서:
   * 1. 활성 드래그 frame의 rAF 취소 및 단락 재렌더링
   * 2. 활성 리사이즈 frame의 rAF 취소
   * 3. document 레벨의 모든 mousemove/mouseup/keydown 리스너 제거
   */
  private _cancelAllDrags(): void {
    if (this._activeDragFrame) {
      const state = this._dragStates.get(this._activeDragFrame);
      if (state) {
        state.isDragging = false;
        if (state.rafId !== null) {
          cancelAnimationFrame(state.rafId);
          state.rafId = null;
        }
        this._flushRerenderAffectedTextFrames(this._activeDragFrame, state);
      }
      this._activeDragFrame = null;
    }
    this._activeLockupDrag = null;
    this._lockupDragUnits = [];
    this._restoreDragHitTesting();
    this._clearTransientOverlay();
    if (this._activeResizeFrame) {
      const state = this._resizeStates.get(this._activeResizeFrame);
      if (state) {
        state.isResizing = false;
        if (state.rafId !== null) {
          cancelAnimationFrame(state.rafId);
          state.rafId = null;
        }
      }
      this._activeResizeFrame = null;
    }
    document.removeEventListener('mousemove', this._onMouseMove);
    document.removeEventListener('mouseup', this._onMouseUp);
    document.removeEventListener('keydown', this._onKeyDown);
    document.removeEventListener('mousemove', this._onResizeMouseMove);
    document.removeEventListener('mouseup', this._onResizeMouseUp);
    document.removeEventListener('keydown', this._onResizeKeyDown);
    this._clearReparentHighlight();
    this._clearSnapCacheAndGuides();
  }
}