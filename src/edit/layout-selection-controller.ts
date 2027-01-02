import { LayoutFrameElement } from "@/components/layout/frame.element";
import { LayoutPageElement } from "@/components/layout/page.element";
import { LayoutImageElement } from "@/components/layout/image.element";
import { LayoutTextFrameElement } from "@/components/layout/text-frame.element";
import { LayoutTableCellElement } from "@/components/layout/td.element";
import { LayoutTableElement } from "@/components/layout/table.element";
import { Z_INDEX_MARQUEE_RECT } from "@/constants";
import { resolveNoteBandFromEvent } from "@/utils/note-band-routing";
import { closestComposed, queryAllAcrossLightAndShadow } from "@/utils/host-context";
import { EditManager } from "./edit-manager";
import { resolveProjectedHierarchyFromPath } from "./master-projected-hierarchy";
import type { TableCellSelection, CellCoord } from "@/types";

const CELL_DRAG_THRESHOLD_PX = 3;

/**
 * 마키(고무줄) 선택 중 상태.
 */
type MarqueeState = {
  /** 마키 시작 시점의 마우스 clientX. */
  startX: number;
  /** 마키 시작 시점의 마우스 clientY. */
  startY: number;
  /** 3px 임계값을 넘어 실제 마키 드래그가 시작되었는지 여부. */
  active: boolean;
  /** 마키 사각형 DOM 요소. null이면 아직 생성되지 않음. */
  rectEl: HTMLDivElement | null;
  /** 마우스가 눌려 있는 동안의 최신 clientX. */
  lastX: number;
  /** 마우스가 눌려 있는 동안의 최신 clientY. */
  lastY: number;
  /** rAF ID. 중복 스케줄링 방지. */
  rafId: number | null;
  /** 드래그 중 하이라이트된 프레임 목록 (DOM 속성만 조작, EditManager state 미반영). */
  highlightedFrames: Set<LayoutFrameElement>;
};

/**
 * 레이아웃 선택 컨트롤러.
 *
 * 인쇄 모드와 인서트 모드를 제외하면 항상 활성화되어
 * 클릭으로 frame를 선택할 수 있다.
 *
 * `LayoutEditController`가 드래그 이동/리사이즈를 담당한다면,
 * 이 컨트롤러는 모드와 무관하게 **선택만** 처리한다.
 * 이동/리사이즈는 여전히 편집 모드(`layoutEditMode`)에서만 동작한다.
 *
 * ## 아키텍처
 *
 * - **이벤트 위임**: `click`을 capture phase로 문서 요소(`LayoutPageElement`)에 등록한다.
 *   `composedPath()`를 통해 shadow DOM 내부의 frame까지 추적할 수 있다.
 * - **선택 전용**: 드래그/리사이즈 상태를 관리하지 않고 오직 선택만 처리한다.
 * - **필터링**: `EditManager.isFrameSelectable()`로 선택 가능 여부를 판별한다.
 *   lock, root, role, id 필터를 적용하되 `layoutEditMode` 여부는 확인하지 않는다.
 */
export class LayoutSelectionController {
  /** 이벤트 리스너가 등록되는 루트 요소 (문서 요소 `LayoutPageElement`) */
  private _document: HTMLElement;
  /** 이 컨트롤러가 속한 EditManager 인스턴스 */
  private _manager: EditManager;
  /** 컨트롤러 활성화 여부. `attach()`/`detach()`로 토글된다 */
  private _attached = false;

  /** 마키 선택 상태. null이면 마키 진행 중 아님. */
  private _marquee: MarqueeState | null = null;
  /** 마키 시작 시 mousedown이 빈 영역(frame가 아닌 곳)에서 발생했는지. */
  private _marqueePending = false;
  /** 마키 시작 시점의 Ctrl/Meta 키 상태 (기존 선택에 추가 여부 결정). */
  private _marqueeAdditive = false;
  private _cellDrag: { tableEl: LayoutTableElement; anchor: CellCoord; moved: boolean; startX: number; startY: number } | null = null;

  /**
   * @param doc - 이벤트 리스너가 등록될 루트 HTMLElement
   * @param manager - 이 컨트롤러가 속한 EditManager 인스턴스
   */
  constructor(doc: HTMLElement, manager: EditManager) {
    this._document = doc;
    this._manager = manager;
  }

  /**
   * 컨트롤러를 활성화하여 문서 레벨 click 이벤트 리스너를 등록한다.
   *
   * `click`과 `mousedown`을 capture phase(`true`)로 등록하여
   * frame의 shadow DOM 내부에서 발생한 이벤트도 먼저 가로챌 수 있도록 한다.
   * 이미 활성화된 경우(`_attached === true`) 중복 등록을 방지한다.
   */
  attach(): void {
    if (this._attached) return;
    this._attached = true;
    this._document.addEventListener('mousedown', this._onMouseDown, true);
    this._document.addEventListener('click', this._onClick, true);
    this._document.addEventListener('dblclick', this._onDblClick, true);
    this._document.addEventListener('contextmenu', this._onContextMenu, true);
    this._document.addEventListener('mouseleave', this._onDocumentMouseLeave);
  }

  /**
   * 컨트롤러를 비활성화하고 리스너를 제거한다.
   */
  detach(): void {
    if (!this._attached) return;
    this._attached = false;
    this._document.removeEventListener('mousedown', this._onMouseDown, true);
    this._document.removeEventListener('click', this._onClick, true);
    this._document.removeEventListener('dblclick', this._onDblClick, true);
    this._document.removeEventListener('contextmenu', this._onContextMenu, true);
    this._document.removeEventListener('mouseleave', this._onDocumentMouseLeave);
    this._cancelMarquee();
  }

  private _onDocumentMouseLeave = (): void => {
    this._manager._clearHoveredElement();
  };

  /**
   * 컨트롤러를 완전히 파괴한다. `detach()`와 동일하다.
   */
  destroy(): void {
    this.detach();
  }

  // ─── Marquee Selection ─────────────────────────────────────────

  /**
   * 마키 선택을 시작할지 결정하기 위해 pointerdown을 감지한다.
   *
   * 삽입 모드, 텍스트 편집 모드, 편집 가능 frame에서는 마키를 시작하지 않는다.
   * 문서 내부의 빈 영역(frame가 아닌 곳)에서 pointerdown이 발생하면 마키 후보로 기록한다.
   * window 레벨에 pointermove/up을 capture phase로 등록하여 빠른 드래그에도 이벤트를 보장한다.
   *
   * @param event - pointerdown 포인터 이벤트
   */
  private _onMouseDown = (event: MouseEvent): void => {
    const manager = this._manager;
    for (const el of event.composedPath()) {
      if (
        el instanceof HTMLElement &&
        (el.classList.contains('thread-port') || el.classList.contains('parent-btn'))
      ) {
        return;
      }
    }
    if (manager.insertMode) return;
    if (manager.placeGunActive) return;
    if (manager.spacePressed) return;
    if (manager.textEditMode && manager.focusedTextFrame) return;
    if (event.button !== 0) return;

    // A-4 — 텍스트 프레임 밴드 클릭은 표면 라우팅(밴드 포함 판정)이 소유한다 —
    // 마키·본문 진입으로 소비하지 않는다(표 각주 스트림 블록의
    // `data-table-footnote-area` 예외와 동일 선례).
    const bandFrame = this._findTextFrameFromEvent(event);
    if (bandFrame !== null && resolveNoteBandFromEvent(bandFrame, event, manager.scale || 1) !== undefined) {
      return;
    }

    // Ctrl+Shift+Click (또는 Cmd+Shift+Click): 마스터 투영 프레임 잠금 해제(Override) 요청
    if ((event.ctrlKey || event.metaKey) && event.shiftKey) {
      const hierarchy = resolveProjectedHierarchyFromPath(event.composedPath());
      if (hierarchy) {
        event.preventDefault();
        event.stopPropagation();
        if (!hierarchy.allowOverride) return;
        manager._dispatchMasterOverrideRequest({
          pageId: hierarchy.pageId,
          masterOriginId: hierarchy.rootMasterOriginId,
        });
        return;
      }
    }

    if (manager.textEditMode && !manager.focusedTextFrame) {
      const hierarchy = resolveProjectedHierarchyFromPath(event.composedPath());
      if (
        hierarchy
        && hierarchy.allowOverride
        && hierarchy.targetProjected.getAttribute('data-master-primary') === 'text'
      ) {
        event.preventDefault();
        event.stopPropagation();
        manager._dispatchMasterPrimaryActivateRequest({
          pageId: hierarchy.pageId,
          rootMasterOriginId: hierarchy.rootMasterOriginId,
          targetMasterOriginId: hierarchy.targetMasterOriginId,
          kind: 'text',
          clientX: event.clientX,
          clientY: event.clientY,
        });
        return;
      }
    }

    if (manager.imageEditMode) {
      const hierarchy = resolveProjectedHierarchyFromPath(event.composedPath());
      if (
        hierarchy
        && hierarchy.allowOverride
        && hierarchy.targetProjected.getAttribute('data-master-primary') === 'image'
      ) {
        event.preventDefault();
        event.stopPropagation();
        manager._dispatchMasterPrimaryActivateRequest({
          pageId: hierarchy.pageId,
          rootMasterOriginId: hierarchy.rootMasterOriginId,
          targetMasterOriginId: hierarchy.targetMasterOriginId,
          kind: 'image',
          clientX: event.clientX,
          clientY: event.clientY,
        });
        return;
      }
    }

    // 텍스트 편집 모드 진입은 mousedown에서 수행한다 — 인터랙션 레이어 계약
    // 하의 mousedown preventDefault(레이어·컨트롤러)가 Chromium에서 click
    // 이벤트 생성 자체를 억제하므로(실측: md+mu만 관찰, click 미생성),
    // click 의존 진입(§2.2.1)은 사멸한다. 컨트롤러가 있는 문단은 컨트롤러의
    // mousedown 핸들러가 focus를 수유하므로 여기서는 컨트롤러 부재 문단만
    // 진입 처리한다(editableText=false → focusTextFrame가 활성화).
    if (manager.textEditMode && !manager.focusedTextFrame) {
      const textFrame = this._findTextFrameFromEvent(event);
      if (textFrame && manager.isTextFrameEditable(textFrame)) {
        if (!textFrame.editController) {
          this._focusTextFrameAtPoint(textFrame, event.clientX, event.clientY);
        }
        // 컨트롤러가 있는 문단은 컨트롤러 mousedown 핸들러가 소유한다
        // (버블 단계) — 이후 click 의존 처리가 필요 없다.
        return;
      }
    }

    for (const el of event.composedPath()) {
      if (el instanceof HTMLElement && el.classList.contains('table-resize-handle')) {
        return;
      }
    }

    const path = event.composedPath();
    const tableEl = path.find((el) => el instanceof LayoutTableElement) as LayoutTableElement | undefined;
    if (tableEl) {
      // 텍스트 편집 모드에서는 셀 내부 문단 편집(텍스트 컨트롤러)이 우선이다 —
      // 셀 드래그로 이벤트를 소유하면 stopImmediatePropagation으로 컨트롤러
      // mousedown·focus 진입이 사멸한다 (실측: index.html 셀 내부 문단 클릭,
      // 레이어 ON/OFF 양쪽에서 재현). 셀 블록 선택·레이블 드래그는 텍스트
      // 편집 모드 해제 시에만 동작한다.
      // 주의: _findTextFrameFromEvent는 selectable frame 검사로 셀 내부 문단을
      // 놓칠 수 있어 composedPath에서 직접 탐색한다.
      if (manager.textEditMode) {
        const tdPara = path.find((el): el is LayoutTextFrameElement => {
          if (el instanceof LayoutTextFrameElement) return true;
          return el instanceof Element && el.localName === 'x-layout-text-frame';
        });
        if (tdPara && manager.isTextFrameEditable(tdPara)) return;
      }
      const kc = tableEl.keyboardController;

      const tdElForDrag = path.find((el) => el instanceof LayoutTableCellElement) as LayoutTableCellElement | undefined;
      if (tdElForDrag && tdElForDrag.cellLabel && kc) {
        if (tdElForDrag.locked) return;
        const kcInternal = kc as unknown as { _labelToCoord: (label: string) => CellCoord | null };
        const coord = kcInternal._labelToCoord ? kcInternal._labelToCoord(tdElForDrag.cellLabel) : null;
        if (coord) {
          // EditManager는 per-document 인스턴스이므로 pageEl 하위 트리만 순회한다.
          for (const t of queryAllAcrossLightAndShadow(this._document, 'x-layout-table')) {
            const otherKc = (t as LayoutTableElement).keyboardController;
            if (otherKc && otherKc.selection) {
              otherKc.selection = null;
              (t as unknown as { _renderSelectionOverlay: (sel: null) => void })._renderSelectionOverlay(null);
              this._manager._dispatchCellSelectionChange({
                selection: null,
                selectedCells: [],
                source: 'keyboard',
              });
            }
          }
          // reparent 모드에서는 cell drag를 시작하지 않는다.
          // LayoutEditController._onMouseDown이 TD 내부 frame의 reparent drag를
          // 처리하도록 이벤트 전파를 막지 않고 return한다.
          if (manager.layoutEditType === 'reparent') {
            const frame = tdElForDrag.items[0];
            if (frame) {
              manager._setMultiSelect(event.ctrlKey || event.metaKey);
              manager.selectLayout(frame);
              manager._setMultiSelect(false);
            } else {
              manager._setMultiSelect(event.ctrlKey || event.metaKey);
              manager.selectLayout(tdElForDrag);
              manager._setMultiSelect(false);
            }
            event.preventDefault();
            manager._suppressLayoutClick();
            return;
          }
          const frame = tdElForDrag.items[0];
          const isMultiSelect = event.ctrlKey || event.metaKey;
          if (frame) {
            if (isMultiSelect) {
              const tdsToRemove = manager.selectedLayouts.filter(
                (el) => el instanceof LayoutTableCellElement,
              );
              if (tdsToRemove.length > 0) {
                manager._setMultiSelect(true);
                manager.selectLayout(tdsToRemove);
                manager._setMultiSelect(false);
              }
            }
            manager._setMultiSelect(isMultiSelect);
            manager.selectLayout(frame);
            manager._setMultiSelect(false);
          } else {
            if (isMultiSelect) {
              event.preventDefault();
              event.stopImmediatePropagation();
              manager._suppressLayoutClick();
              return;
            }
            manager.selectLayout(tdElForDrag);
            kc.selection = {
              mode: 'single',
              anchor: { ...coord },
              focus: { ...coord },
              selectMode: 'cell',
            };
            (tableEl as unknown as { _renderSelectionOverlay: (sel: TableCellSelection | null) => void })
              ._renderSelectionOverlay(kc.selection);
            this._manager._dispatchCellSelectionChange({
              selection: kc.selection,
              selectedCells: [tdElForDrag],
              source: 'keyboard',
            });
          }
          this._cellDrag = { tableEl, anchor: { ...coord }, moved: false, startX: event.clientX, startY: event.clientY };
          window.addEventListener('pointermove', this._onCellDragMove, true);
          window.addEventListener('pointerup', this._onCellDragUp, true);
          window.addEventListener('pointercancel', this._onCellDragUp, true);
          event.preventDefault();
          event.stopImmediatePropagation();
          manager._suppressLayoutClick();
          return;
        }
      }
    }

    let clearedTable = false;
    // EditManager는 per-document 인스턴스이므로 pageEl 하위 트리만 순회한다.
    for (const t of queryAllAcrossLightAndShadow(this._document, 'x-layout-table')) {
      const kc = (t as LayoutTableElement).keyboardController;
      if (kc?.selection) {
        kc.selection = null;
        (t as unknown as { _renderSelectionOverlay: (sel: null) => void })._renderSelectionOverlay(null);
        clearedTable = true;
        this._manager._dispatchCellSelectionChange({
          selection: null,
          selectedCells: [],
          source: 'keyboard',
        });
      }
    }

    const frame = this._findSelectableFrameFromEvent(event);
    if (frame) return;

    if (tableEl && !clearedTable) return;

    const isInsideDocument = event.composedPath().some(
      (el) => el instanceof LayoutPageElement
    );
    if (!isInsideDocument) return;

    this._marqueePending = true;
    this._marqueeAdditive = event.ctrlKey || event.metaKey;
    event.preventDefault();
    this._marquee = {
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      rectEl: null,
      lastX: event.clientX,
      lastY: event.clientY,
      rafId: null,
      highlightedFrames: new Set(),
    };

    window.addEventListener('pointermove', this._onMarqueeMouseMove, true);
    window.addEventListener('pointerup', this._onMarqueeMouseUp, true);
    window.addEventListener('pointercancel', this._onMarqueeMouseUp, true);
  };

  private _onCellDragMove = (event: PointerEvent): void => {
    if (!this._cellDrag) return;
    const { tableEl, anchor, startX, startY } = this._cellDrag;
    const kc = tableEl.keyboardController;
    if (!kc) return;

    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    if (!this._cellDrag.moved) {
      if (Math.abs(dx) <= CELL_DRAG_THRESHOLD_PX && Math.abs(dy) <= CELL_DRAG_THRESHOLD_PX) return;
      this._cellDrag.moved = true;
    }

    const elements = document.elementsFromPoint(event.clientX, event.clientY);
    let targetTd: LayoutTableCellElement | null = null;
    for (const el of elements) {
      if (el instanceof LayoutTableCellElement && tableEl.contains(el)) {
        targetTd = el;
        break;
      }
    }
    if (!targetTd || !targetTd.cellLabel) return;

    const kcInternal = kc as unknown as { _labelToCoord: (label: string) => CellCoord | null };
    const coord = kcInternal._labelToCoord ? kcInternal._labelToCoord(targetTd.cellLabel) : null;
    if (!coord) return;

    // anchor 셀과 동일한 셀 위에서는 셀 블록을 표시하지 않는다.
    // 마우스가 다른 셀로 넘어간 순간부터 range 셀 블록을 설정한다.
    if (coord.row === anchor.row && coord.col === anchor.col) {
      if (kc.selection) {
        kc.selection = null;
        (tableEl as unknown as { _renderSelectionOverlay: (sel: TableCellSelection | null) => void })._renderSelectionOverlay(null);
        this._manager._dispatchCellSelectionChange({
          selection: null,
          selectedCells: [],
          source: 'keyboard',
        });
      }
      return;
    }

    if (kc.selection && kc.selection.focus.row === coord.row && kc.selection.focus.col === coord.col) return;

    kc.selection = {
      mode: 'range',
      anchor: { ...anchor },
      focus: { ...coord },
      selectMode: 'cell',
    };
    (tableEl as unknown as { _renderSelectionOverlay: (sel: TableCellSelection | null) => void })._renderSelectionOverlay(kc.selection);
    const selectedCells = kc.getSelectedCells();
    this._manager._dispatchCellSelectionChange({
      selection: kc.selection,
      selectedCells,
      source: 'keyboard',
    });
    const layouts = selectedCells.map(c => c.items[0] ?? c);
    if (layouts.length > 0) this._manager.selectLayout(layouts);
  };

  private _onCellDragUp = (_event: PointerEvent): void => {
    window.removeEventListener('pointermove', this._onCellDragMove, true);
    window.removeEventListener('pointerup', this._onCellDragUp, true);
    window.removeEventListener('pointercancel', this._onCellDragUp, true);
    // 드래그 없이 끝난 클릭은 mousedown이 설정한 단일 셀 선택을 유지한다 —
    // 여기서 지우면 빈 셀 단일 클릭 선택이 즉시 소거된다.
    this._cellDrag = null;
  };

  /**
   * 마키 진행 중 pointermove 이벤트 핸들러.
   *
   * 3px 임계값을 넘으면 마키 사각형을 생성하고 표시한다.
   * 이후 rAF로 스로틀링하여 마키 사각형 갱신과 교차 프레임 선택을 처리한다.
   *
   * @param event - pointermove 포인터 이벤트
   */
  private _onMarqueeMouseMove = (event: PointerEvent): void => {
    const marquee = this._marquee;
    if (!marquee) return;
    marquee.lastX = event.clientX;
    marquee.lastY = event.clientY;

    if (!marquee.active) {
      const dx = event.clientX - marquee.startX;
      const dy = event.clientY - marquee.startY;
      if (Math.abs(dx) <= CELL_DRAG_THRESHOLD_PX && Math.abs(dy) <= CELL_DRAG_THRESHOLD_PX) return;
      marquee.active = true;
      marquee.rectEl = this._createMarqueeRect();
      this._manager._suppressLayoutClick();
    }

    if (marquee.rafId !== null) return;
    marquee.rafId = requestAnimationFrame(() => {
      if (!marquee || !marquee.rectEl) return;
      marquee.rafId = null;
      this._updateMarqueeRect(marquee.rectEl, marquee.startX, marquee.startY, marquee.lastX, marquee.lastY);
      this._highlightIntersectingFramees(marquee, this._marqueeAdditive);
    });
  };

  /**
   * 마키 종료 pointerup 이벤트 핸들러.
   *
   * 마키가 활성화되지 않았으면(단순 클릭) 빈 영역 클릭으로 처리한다.
   * 활성화되었으면 최종 교차 프레임를 선택하고 마키를 정리한다.
   */
  private _onMarqueeMouseUp = (_event: PointerEvent): void => {
    this._removeMarqueeListeners();

    const marquee = this._marquee;
    this._marquee = null;

    if (!marquee) return;

    if (marquee.rafId !== null) {
      cancelAnimationFrame(marquee.rafId);
      marquee.rafId = null;
    }

    if (!marquee.active) {
      this._removeMarqueeRect(marquee);
      this._manager.clearLayoutSelection(false);
      this._manager.blurTextFrame();
      this._marqueePending = false;
      return;
    }

    this._selectIntersectingFramees(marquee, this._marqueeAdditive);
    this._removeMarqueeRect(marquee);
    // _marqueePending은 후속 click 이벤트를 _onClick에서 무시하기 위해 true로 유지.
    // _onClick이 호출되면 _marqueePending을 false로 소비한다.
    // click이 발생하지 않을 수 있으므로 타임아웃으로 안전망 제공.
    window.setTimeout(() => { this._marqueePending = false; }, 300);
  };

  /**
   * 마키 관련 window 리스너를 제거한다.
   */
  private _removeMarqueeListeners(): void {
    window.removeEventListener('pointermove', this._onMarqueeMouseMove, true);
    window.removeEventListener('pointerup', this._onMarqueeMouseUp, true);
    window.removeEventListener('pointercancel', this._onMarqueeMouseUp, true);
  }

  /**
   * 마키 사각형 DOM 요소를 생성하여 body에 추가한다.
   *
   * @returns 생성된 마키 사각형 div 요소
   */
  private _createMarqueeRect(): HTMLDivElement {
    const rect = document.createElement('div');
    rect.className = 'layout-marquee-rect';
    rect.style.position = 'fixed';
    rect.style.border = '1px dashed #4a90d9';
    rect.style.background = 'rgba(74, 144, 217, 0.1)';
    rect.style.pointerEvents = 'none';
    rect.style.zIndex = String(Z_INDEX_MARQUEE_RECT);
    rect.style.left = '0px';
    rect.style.top = '0px';
    rect.style.width = '0px';
    rect.style.height = '0px';
    document.body.appendChild(rect);
    return rect;
  }

  /**
   * 마키 사각형의 위치와 크기를 갱신한다.
   *
   * @param rectEl - 마키 사각형 DOM 요소
   * @param startX - 시작 X (clientX)
   * @param startY - 시작 Y (clientY)
   * @param currentX - 현재 X (clientX)
   * @param currentY - 현재 Y (clientY)
   */
  private _updateMarqueeRect(
    rectEl: HTMLDivElement,
    startX: number,
    startY: number,
    currentX: number,
    currentY: number,
  ): void {
    const left = Math.min(startX, currentX);
    const top = Math.min(startY, currentY);
    const width = Math.abs(currentX - startX);
    const height = Math.abs(currentY - startY);
    rectEl.style.left = `${left}px`;
    rectEl.style.top = `${top}px`;
    rectEl.style.width = `${width}px`;
    rectEl.style.height = `${height}px`;
  }

  /**
   * 마키 사각형 DOM 요소를 제거한다.
   *
   * @param marquee - 마키 상태
   */
  private _removeMarqueeRect(marquee: MarqueeState): void {
    if (marquee.rectEl && marquee.rectEl.parentElement) {
      marquee.rectEl.parentElement.removeChild(marquee.rectEl);
    }
    marquee.rectEl = null;
  }

  /**
   * 마키 영역과 교차하는 선택 가능한 frame를 찾는다.
   *
   * @param marqueeRect - 마키 사각형의 화면 좌표
   * @returns 교차하는 선택 가능 프레임 목록
   */
  private _findIntersectingFramees(marqueeRect: DOMRect): LayoutFrameElement[] {
    if (marqueeRect.width === 0 || marqueeRect.height === 0) return [];
    const manager = this._manager;
    const pageEl = manager.pageEl;
    const candidates: LayoutFrameElement[] = [];
    const allFramees = queryAllAcrossLightAndShadow(pageEl, 'x-layout-frame');
    for (const frame of allFramees) {
      if (!(frame instanceof LayoutFrameElement)) continue;
      if (!manager.isFrameSelectable(frame)) continue;
      const frameRect = frame.getBoundingClientRect();
      if (frameRect.width === 0 || frameRect.height === 0) continue;
      const intersects =
        marqueeRect.left < frameRect.right &&
        marqueeRect.right > frameRect.left &&
        marqueeRect.top < frameRect.bottom &&
        marqueeRect.bottom > frameRect.top;
      if (intersects) candidates.push(frame);
    }
    return candidates;
  }

  /**
   * 마키 영역과 교차하는 프레임에 `selected` 속성을 직접 부여하여 실시간 하이라이트한다.
   *
   * EditManager의 선택 state(`_selectedLayouts`)는 건드리지 않고 DOM 속성만 조작한다.
   * 이전 하이라이트에서 벗어난 프레임는 `selected`를 제거하고, 새로 진입한 프레임는 추가한다.
   * Ctrl/Cmd(additive) 모드에서는 마키 시작 시점의 기존 선택 프레임를 유지한다.
   *
   * @param marquee - 마키 상태
   * @param additive - true면 기존 선택 유지 위에 하이라이트, false면 마키 영역만 하이라이트
   */
  private _highlightIntersectingFramees(marquee: MarqueeState, additive: boolean): void {
    const rectEl = marquee.rectEl;
    if (!rectEl) return;
    const marqueeRect = rectEl.getBoundingClientRect();
    const candidates = this._findIntersectingFramees(marqueeRect);
    const candidateSet = new Set(candidates);

    const manager = this._manager;
    const existing = additive ? new Set(manager.selectedLayouts) : null;

    const desired = new Set<LayoutFrameElement>();
    for (const frame of candidateSet) {
      if (existing && existing.has(frame)) continue;
      desired.add(frame);
    }

    const prev = marquee.highlightedFrames;
    for (const frame of prev) {
      if (!desired.has(frame)) {
        frame.removeAttribute('selected');
      }
    }
    for (const frame of desired) {
      frame.setAttribute('selected', '');
    }
    marquee.highlightedFrames = desired;
  }

  /**
   * 마키 영역과 교차하는 선택 가능한 frame를 찾아 선택한다.
   *
   * @param marquee - 마키 상태
   * @param additive - true면 기존 선택에 추가, false면 기존 선택 해제 후 새로 선택
   */
  private _selectIntersectingFramees(marquee: MarqueeState, additive: boolean): void {
    const rectEl = marquee.rectEl;
    if (!rectEl) return;
    const marqueeRect = rectEl.getBoundingClientRect();
    const candidates = this._findIntersectingFramees(marqueeRect);

    const manager = this._manager;
    for (const frame of marquee.highlightedFrames) {
      frame.removeAttribute('selected');
    }
    marquee.highlightedFrames.clear();

    const expanded = this._expandLockupMembers(candidates);
    if (!additive) {
      manager.clearLayoutSelection(false);
      if (expanded.length === 0) return;
      manager._setMultiSelect(true);
      for (const frame of expanded) manager.selectLayout(frame);
      manager._setMultiSelect(false);
      return;
    }

    manager._setMultiSelect(true);
    for (const frame of expanded) {
      if (!manager.selectedLayouts.includes(frame)) {
        manager.selectLayout(frame);
      }
    }
    manager._setMultiSelect(false);
  }

  /**
   * 마키 후보에 lockup 멤버가 포함되면 해당 lockup 전체로 확장한다.
   *
   * 마키가 lockup 일부만 걸쳐도 불변식(z/position 공유)이 깨지지 않도록
   * 선택 단계에서 유닛 전체를 포함시킨다.
   *
   * @param frames - 마키와 교차한 프레임 후보
   * @returns lockup 멤버가 확장된 중복 없는 프레임 목록
   * @throws 없음
   */
  private _expandLockupMembers(frames: readonly LayoutFrameElement[]): LayoutFrameElement[] {
    const expanded = new Set<LayoutFrameElement>();
    for (const frame of frames) {
      const lockup = frame.id ? this._manager.getLockupOfFrame(frame.id) : undefined;
      // 잠긴 유닛은 일부만 선택할 수 없다 — 전원이 선택 불가이므로 통째로 제외한다.
      if (lockup !== undefined && this._manager.isLockupLocked(lockup.uid)) continue;
      expanded.add(frame);
      if (!lockup) continue;
      const members = this._manager.getLockupMembers(lockup.uid);
      if (members.length < 2) continue;
      for (const member of members) expanded.add(member);
    }
    return [...expanded];
  }

  /**
   * 진행 중인 마키를 취소하고 정리한다.
   */
  private _cancelMarquee(): void {
    if (this._marquee) {
      if (this._marquee.rafId !== null) {
        cancelAnimationFrame(this._marquee.rafId);
      }
      for (const frame of this._marquee.highlightedFrames) {
        frame.removeAttribute('selected');
      }
      this._removeMarqueeRect(this._marquee);
      this._marquee = null;
    }
    this._marqueePending = false;
    this._removeMarqueeListeners();
  }

  // ─── Event Detection Helpers ──────────────────────────────────

  /**
   * 이벤트 경로에서 선택 가능한 가장 안쪽 frame를 찾는다.
   *
   * `composedPath()`를 순회하며 `LayoutFrameElement` 인스턴스 중
   * `EditManager.isFrameSelectable()`을 통과하는 첫 번째 요소를 반환한다.
   * shadow DOM 내부의 frame도 `composedPath()`를 통해 추적할 수 있다.
   *
   * @param event - 마우스 이벤트
   * @returns 선택 가능한 frame 요소. 없으면 `null`
   */
  private _findSelectableFrameFromEvent(event: MouseEvent): LayoutFrameElement | LayoutTableCellElement | null {
    const path = event.composedPath();
    for (const el of path) {
      if (el instanceof LayoutTableCellElement) {
        const manager = this._manager;
        if (!manager.isFrameSelectable(el)) continue;
        const frame = el.items[0];
        if (frame && manager.isFrameSelectable(frame)) {
          return frame;
        }
        if (!frame) {
          return el;
        }
        continue;
      }
      if (el instanceof LayoutFrameElement) {
        const manager = this._manager;
        if (manager.isFrameSelectable(el)) {
          return el;
        }
      }
    }
    return null;
  }

  /**
   * 이벤트가 frame의 자손(후손) frame에서 발생했는지 판별한다.
   *
   * 중첩된 frame 구조에서 자식 frame를 클릭할 때 부모 frame까지 함께 선택되는 것을
   * 방지하기 위해 사용된다.
   *
   * @param event - 마우스 이벤트
   * @param frame - 기준이 되는 frame 요소
   * @returns 자손 frame에서 발생한 이벤트이면 `true`
   */
  private _isEventFromDescendantLayout(event: MouseEvent, frame: LayoutFrameElement | LayoutTableCellElement): boolean {
    const path = event.composedPath();
    const manager = this._manager;
    for (const el of path) {
      if (el === frame) return false;
      if (el instanceof LayoutFrameElement && manager.isFrameSelectable(el)) return true;
    }
    return false;
  }

  /**
   * 이벤트 경로에서 가장 안쪽의 `LayoutTextFrameElement`를 찾는다.
   *
   * `composedPath()`를 순회하며 `LayoutTextFrameElement` 인스턴스 중
   * 부모 frame가 `EditManager.isFrameSelectable()`을 통과하는 첫 번째 요소를 반환한다.
   * 부모 frame가 선택 가능하지 않으면(예: lock) 더 이상 탐색하지 않고 `null`을 반환한다.
   * shadow DOM 내부의 textFrame도 `composedPath()`를 통해 추적할 수 있다.
   *
   * @param event - 마우스 이벤트
   * @returns 선택 가능한 부모 frame를 가진 textFrame 요소. 없으면 `null`
   */
  private _findTextFrameFromEvent(event: MouseEvent): LayoutTextFrameElement | null {
    const path = event.composedPath();
    const manager = this._manager;
    for (const el of path) {
      if (el instanceof LayoutTextFrameElement) {
        const parentFrame = el.parentElement;
        if (parentFrame instanceof LayoutFrameElement && manager.isFrameSelectable(parentFrame)) {
          return el;
        }
        // 부모 frame가 선택 불가능하면 더 이상 위로 탐색하지 않는다.
        return null;
      }
    }
    return null;
  }

  /**
   * 이벤트 경로에서 `LayoutImageElement`를 찾는다.
   *
   * `composedPath()`를 순회하며 shadow DOM 내부의 이미지까지 추적한다.
   * lock/편집 루트 검사는 `EditManager.isImageEditable()`이 담당한다.
   *
   * @param event - 마우스 이벤트
   * @returns 경로상의 이미지 요소. 없으면 `null`
   */
  private _findImageFromEvent(event: MouseEvent): LayoutImageElement | null {
    for (const el of event.composedPath()) {
      if (el instanceof LayoutImageElement) {
        return el;
      }
    }
    return null;
  }

  // ─── Click Handling ───────────────────────────────────────────

  /**
   * 클릭 이벤트 핸들러.
   *
   * 선택 가능한 frame에서 발생한 클릭을 처리하여 선택한다.
   * 삽입 모드이면 무시하고, 자손 frame에서 발생한 이벤트도 무시한다.
   *
   * @param event - 클릭 마우스 이벤트
   */
  private _onClick = (event: MouseEvent): void => {
    const manager = this._manager;
    if (manager.insertMode) return;

    if (this._marqueePending) {
      this._marqueePending = false;
      return;
    }

    const path = event.composedPath();
    if (path.some((el) => el instanceof Element && Boolean(closestComposed(el, '.parent-btn')))) return;

    // 표 각주 스트림 블록 클릭 — 인컨텍스트 노트 편집 진입(WU-F9). 블록 자체
    // 리스너가 focusNote/dialog 폴백을 소유하므로 프레임 선택 라우팅으로 소비하지
    // 않는다(텍스트 프레임 밴드의 editController 조기 return과 동일 선례).
    if (path.some((el) => el instanceof HTMLElement && el.dataset.tableFootnoteArea !== undefined)) {
      return;
    }

    // A-4 — 텍스트 프레임 밴드도 동일 선례 — 밴드 포함 판정(엔진 기하)으로
    // 표면 라우팅이 소유하며, 프레임 선택·본문 진입으로 소비하지 않는다.
    const bandClickFrame = this._findTextFrameFromEvent(event);
    if (bandClickFrame !== null && resolveNoteBandFromEvent(bandClickFrame, event, manager.scale || 1) !== undefined) {
      return;
    }

    const tableEl = path.find((el) => el instanceof LayoutTableElement) as LayoutTableElement | undefined;
    if (tableEl) {
      const kc = tableEl.keyboardController;
      if (kc?.selection) {
        return;
      }
    }

    const frame = this._findSelectableFrameFromEvent(event);

    if (!frame) {
      const hierarchy = resolveProjectedHierarchyFromPath(event.composedPath());
      if (hierarchy && hierarchy.allowOverride) {
        const primaryKind = hierarchy.targetProjected.getAttribute('data-master-primary');
        const wantsText = manager.textEditMode && primaryKind === 'text';
        const wantsImage = manager.imageEditMode && primaryKind === 'image';
        if (wantsText || wantsImage) {
          event.preventDefault();
          event.stopPropagation();
          manager._dispatchMasterPrimaryActivateRequest({
            pageId: hierarchy.pageId,
            rootMasterOriginId: hierarchy.rootMasterOriginId,
            targetMasterOriginId: hierarchy.targetMasterOriginId,
            kind: primaryKind as 'text' | 'image',
            clientX: event.clientX,
            clientY: event.clientY,
          });
          return;
        }
      }

      const isInsideDocument = event.composedPath().some(
        (el) => el instanceof LayoutPageElement
      );
      if (isInsideDocument) {
        manager.clearLayoutSelection(false);
        manager.blurTextFrame();
      }
      return;
    }

    if (manager.layoutEditMode && manager.isFrameEditable(frame)) return;

    if (frame.hasAttribute('text-focused')) return;

    // 텍스트 편집 모드: 미포커스 textFrame frame를 단일 클릭하면 즉시 포커스가
    // 이동하고 클릭 위치에 커서가 설정된다 (더블클릭 진입 불필요).
    // 클릭 지점 아래 textFrame를 찾아 편집 가능하면 텍스트 편집으로 전환하고,
    // 없으면 기존 frame 선택 경로를 유지한다.
    if (manager.textEditMode) {
      const textFrame = this._findTextFrameFromEvent(event);
      if (textFrame && manager.isTextFrameEditable(textFrame)) {
        // 편집 컨트롤러가 존재하는 문단의 클릭은 컨트롤러가 소유한다
        // (_onMouseDown/_onClick — 커서 이동·드래그, 자체 핸들러가 focus를
        // 수유한다). 진입 경로의 focusTextFrame 재호출은 컨트롤러 인덱스
        // 불일치 시 destroy/재생성으로 편집 세션 focus를 파괴한다 (실측:
        // 미포커스 문단 빠른 dblclick에서 focused 소실).
        if (textFrame.editController) return;
        event.stopPropagation();
        this._focusTextFrameAtPoint(textFrame, event.clientX, event.clientY);
        return;
      }
      // 편집 불가 textFrame/textFrame 없는 frame 클릭은 기존 선택 경로로 진행한다.
    }

    // stopPropagation()이 textarea blur 전파를 차단하므로, _focusedController가
    // 갱신되지 않는다. 클릭한 frame가 포커스된 textFrame의 부모가 아니면 명시적으로 blur.
    const focusedTextFrame = manager.focusedTextFrame;
    if (focusedTextFrame) {
      const focusedParentFrame = focusedTextFrame.parentElement;
      if (focusedParentFrame instanceof LayoutFrameElement && focusedParentFrame !== frame) {
        manager.blurTextFrame();
      }
    }

    event.stopPropagation();
    if (this._isEventFromDescendantLayout(event, frame)) return;

    frame.removeAttribute('hovered');

    const additive = event.ctrlKey || event.metaKey;
    const lockup = frame instanceof LayoutFrameElement && !manager.textEditMode && frame.id
      ? manager.getLockupOfFrame(frame.id)
      : undefined;
    if (lockup) {
      manager.selectLockup(lockup.uid, additive);
    } else {
      manager._setMultiSelect(additive);
      manager.selectLayout(frame);
      manager._setMultiSelect(false);
    }
  }

  // ─── Double-Click Handling ─────────────────────────────────────

  /**
   * 더블클릭 이벤트 핸들러.
   *
   * 이미지 위에서 더블클릭 시 이미지 편집 모드로, textFrame 위에서 더블클릭 시
   * 텍스트 편집 모드로 전환한다. 일반(읽기) 모드와 레이아웃 편집 모드 모두에서
   * 진입 가능하다. 삽입 모드이거나 편집 가능하지 않은 요소(lock된 frame 내부 등)에서는
   * 무시한다.
   *
   * 레이아웃 편집 모드에서 이미지/textFrame 더블클릭 시 `layoutEditMode`는 자동으로
   * 해제된다 (모드 상호 배타). 이미지 편집 모드의 ESC 종료 시 레이아웃 편집 모드로
   * 복귀한다 (`fromLayoutEditMode` 옵션).
   *
   * 동작 순서:
   * 1. 삽입 모드(`insertMode`)이면 무시한다.
   * 2. `composedPath()`에서 `LayoutImageElement`를 찾으면 이미지 편집 모드로
   *    전환한다 (`EditManager.focusImage`).
   * 3. `composedPath()`에서 `LayoutTextFrameElement`를 찾으면 텍스트 편집 모드로
   *    전환한다. `EditManager.textEditMode = true`가 다른 모드를 모두 끄고
   *    문서 전체의 textFrame 편집 가능 여부를 갱신한다.
   * 4. `EditManager.focusTextFrame(textFrame)`로 해당 textFrame에 포커스를 준다.
   *    이 호출은 `editableText = true` 설정과 `TextEditController` 생성을
   *    내부적으로 수행한다.
   * 5. 더블클릭한 위치의 소스 오프셋을 구하여 커서를 해당 위치로 이동한다.
   *    `TextEditController.getOffsetFromPoint()`로 뷰포트 좌표를 오프셋으로 변환 후
   *    `setCursor()`로 커서 위치를 설정한다.
   *
   * @param event - 더블클릭 마우스 이벤트
   */
  private _onDblClick = (event: MouseEvent): void => {
    const manager = this._manager;
    for (const el of event.composedPath()) {
      if (
        el instanceof HTMLElement &&
        (el.classList.contains('thread-port') || el.classList.contains('parent-btn'))
      ) {
        return;
      }
    }
    if (manager.insertMode) return;

    const hierarchy = resolveProjectedHierarchyFromPath(event.composedPath());
    if (hierarchy && hierarchy.allowOverride) {
      const primaryKind = hierarchy.targetProjected.getAttribute('data-master-primary');
      if (primaryKind === 'text' || primaryKind === 'image') {
        event.stopPropagation();
        event.preventDefault();
        manager._dispatchMasterPrimaryActivateRequest({
          pageId: hierarchy.pageId,
          rootMasterOriginId: hierarchy.rootMasterOriginId,
          targetMasterOriginId: hierarchy.targetMasterOriginId,
          kind: primaryKind,
          clientX: event.clientX,
          clientY: event.clientY,
        });
        return;
      }
    }

    const image = this._findImageFromEvent(event);
    if (image) {
      event.stopPropagation();
      event.preventDefault();
      manager.focusImage(image, { fromLayoutEditMode: manager.layoutEditMode });
      return;
    }

    const textFrame = this._findTextFrameFromEvent(event);
    if (!textFrame) return;

    // A-4 — 밴드 dblclick도 표면 라우팅이 소유한다 — 본문 편집 진입으로 소비하지 않는다.
    if (resolveNoteBandFromEvent(textFrame, event, manager.scale || 1) !== undefined) return;

    // 편집 컨트롤러가 존재하는 문단의 dblclick은 컨트롤러가 소유한다
    // (`TextEditController._onDoubleClick` — 워드 선택, 미포커스라도 자체
    // 핸들러가 focus를 수유한다). capture에서 stopPropagation하면 워드 선택이
    // 사멸한다 (실측: 미포커스 문단 빠른 dblclick에서 워드 선택 미발화).
    // LSC 진입 경로는 컨트롤러가 없는 문단(editableText=false)만 수행한다.
    if (textFrame.editController) return;

    event.stopPropagation();
    event.preventDefault();

    manager.textEditMode = true;
    this._focusTextFrameAtPoint(textFrame, event.clientX, event.clientY);
  }

  /**
   * textFrame에 포커스를 진입하고, 다른 프레임으로 리다이렉트되지 않은 경우에만
   * 클릭 좌표에 해당하는 커서 오프셋을 설정한다.
   */
  private _focusTextFrameAtPoint(
    textFrame: LayoutTextFrameElement,
    clientX: number,
    clientY: number,
  ): void {
    const manager = this._manager;
    manager.focusTextFrame(textFrame);
    const controller = manager.focusedController;
    if (controller && manager.focusedTextFrame === textFrame) {
      const offset = controller.getOffsetFromPoint(clientX, clientY);
      if (offset !== null) {
        controller.setCursor({ textOffset: offset });
      }
    }
  }

  // ─── Context Menu Handling ─────────────────────────────────────

  /**
   * 컨텍스트 메뉴(우클릭) 이벤트 핸들러.
   *
   * 선택 룰에 따라 우클릭한 요소의 선택 상태를 갱신한 뒤
   * `contextMenu` 이벤트를 `EditManager`를 통해 디스패치한다.
   *
   * 선택 룰:
   * 1. 이미 선택된 frame에서 우클릭 → 기존 selection 유지 (멀티 선택 포함)
   * 2. 선택되지 않은 frame 우클릭 → 기존 selection 해제 후 해당 frame만 선택
   * 3. 빈 공간 우클릭 → selection 해제, element는 `null`
   * 4. document 영역에서 우클릭 (frame 외부) → element는 document, selection은 빈 상태
   *
   * @param event - 컨텍스트 메뉴 마우스 이벤트
   */
  private _onContextMenu = (event: MouseEvent): void => {
    const manager = this._manager;

    const frame = this._findSelectableFrameFromEvent(event);

    if (frame) {
      const isSelected = manager.selectedLayouts.includes(frame);
      const lockup = !manager.textEditMode && frame.id ? manager.getLockupOfFrame(frame.id) : undefined;
      if (lockup) {
        const members = manager.getLockupMembers(lockup.uid);
        const complete = members.length >= 2
          && members.every(member => manager.selectedLayouts.includes(member));
        if (!complete) manager.selectLockup(lockup.uid, false);
      } else if (!isSelected) {
        manager.selectLayoutExclusive(frame);
      }
    } else {
      const isInsideDocument = event.composedPath().some(
        (el) => el instanceof LayoutPageElement
      );
      if (isInsideDocument) {
        manager.clearLayoutSelection(false);
      } else {
        return;
      }
    }

    const docElement = event.composedPath().find(
      (el) => el instanceof LayoutPageElement
    ) as LayoutPageElement | undefined;

    const hierarchy = !frame ? resolveProjectedHierarchyFromPath(event.composedPath()) : null;

    const element = frame ?? docElement ?? null;

    const footnoteId = this._resolveNoteFootnoteId(event);
    const crossReferenceId = footnoteId === undefined ? this._resolveCrossReferenceId(event) : undefined;

    manager._dispatchContextMenu({
      element,
      mouseX: event.clientX,
      mouseY: event.clientY,
      selectedLayouts: [...manager.selectedLayouts],
      ...(footnoteId !== undefined && { footnoteId }),
      ...(crossReferenceId !== undefined && { crossReferenceId }),
      ...(hierarchy && {
        masterOriginId: hierarchy.targetMasterOriginId,
        rootMasterOriginId: hierarchy.rootMasterOriginId,
        allowMasterOverride: hierarchy.allowOverride,
        pageId: hierarchy.pageId,
      }),
    });
  }

  // 텍스트프레임 각주 밴드는 pointer-events: none(표시 전용)이라 DOM 타깃이 아니므로
  // 엔진 기하 포함 판정으로 footnoteId를 해석한다(밴드 라우팅 A-4와 동일). 미주 스토리는
  // 각주 밴드가 없으므로 클릭 지점 히트테스트로 미주 id를 해석한다. 표 밴드는
  // blockInteractive(pointer-events: auto)라 composed path의 data-table-footnote-area로 판정한다.
  private _resolveNoteFootnoteId(event: MouseEvent): string | undefined {
    const manager = this._manager;
    const textFrame = this._findTextFrameFromEvent(event);
    if (textFrame !== null) {
      const bandFootnote = resolveNoteBandFromEvent(textFrame, event, manager.scale || 1)?.footnoteId;
      if (bandFootnote !== undefined) return bandFootnote;
      return manager.resolveEndnoteIdAtPoint(textFrame, event.clientX, event.clientY);
    }
    for (const el of event.composedPath()) {
      if (!(el instanceof HTMLElement)) continue;
      const footnoteId = el.dataset.tableFootnoteArea;
      if (footnoteId !== undefined) return footnoteId;
    }
    return undefined;
  }

  /** 본문 텍스트 프레임(표 셀 내부 포함) 내 우클릭 지점이 속한 상호 참조 id를 해석한다 (참조블럭 대상 이동 감지). */
  private _resolveCrossReferenceId(event: MouseEvent): string | undefined {
    for (const el of event.composedPath()) {
      if (el instanceof LayoutTextFrameElement) {
        return this._manager.resolveCrossReferenceIdAtPoint(el, event.clientX, event.clientY);
      }
    }
    return undefined;
  }
}