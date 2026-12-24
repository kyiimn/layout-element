import {
  DEFAULT_LINE_STROKE_WIDTH_MM,
  LINE_MIN_LENGTH_MM,
  Z_INDEX_INSERT_PREVIEW,
  Z_INDEX_MAX_LAYOUT,
  Z_INDEX_ROLE_AD,
  Z_INDEX_ROLE_HEADER,
} from "@/constants";
import { EditManager } from "./edit-manager";
import type { EditManagerHost } from "./edit-manager-host";
import { LayoutPageElement } from "@/components/layout/page.element";
import { LayoutFrameElement } from "@/components/layout/frame.element";
import type { LayoutTextFrameElement } from "@/components/layout/text-frame.element";
import { LayoutTableCellElement } from "@/components/layout/td.element";
import { FrameData } from "@/types";
import {
  encodeSpanInsert,
  resolveCrossPage,
  applyTransform,
  isTranslationOnly,
  endpointsToLineFrameRect,
  type LinePointMm,
} from "@/engine";
import { computeLineEndpointGeometry } from "./frame-geometry-strategy";
import { resolveSpanDocHost, buildSpanRowContext, spanRowDocMeta, spanRowPagesData } from "./span-edit-context";
import type { SpanRowCtx } from "./span-edit-context";
import { staticGridContains, clampStaticToContainer, clampAbsoluteToContainer, snapMmToGrid, mmToColumns, screenPointToContainerMm } from "@/utils";
import type { InsertMode, InsertEventDetail, InsertPreviewDetail } from "@/types/edit";
import {
  SNAP_THRESHOLD_PX,
  snapAbsoluteInsertStart,
  snapAbsoluteInsertDrag,
  type SnapRectMm,
} from "./snap-engine";
import { collectContainerSnapCandidates, getMountedPages, type ContainerSnapContext } from "./snap-context";
import { buildTableData } from "./insert-table-data";

/** 삽입될 요소의 컨테이너와 선언 기하 (static: 컬럼/라인, absolute: mm). */
type InsertGeometry = {
  container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement;
  left: number;
  top: number;
  width: number;
  height: number;
};

/** 드래그-삽입을 통한 새 요소 생성을 관리하는 컨트롤러. */
export class InsertController {
  private _document: EditManagerHost & HTMLElement;
  private _manager: EditManager;
  private _mode: InsertMode | null = null;
  private _isDragging = false;
  private _startClientX = 0;
  private _startClientY = 0;
  private _currentClientX = 0;
  private _currentClientY = 0;
  private _previewEl: HTMLDivElement | null = null;
  private _linePreviewSvg: SVGSVGElement | null = null;
  private _shiftKey = false;
  private _lineStartContainerMm: LinePointMm | null = null;
  private _lineEndContainerMm: LinePointMm | null = null;
  private _lineContainer: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement | null = null;
  private _lastPreviewRect: { left: number; top: number; width: number; height: number } | null = null;
  /** 커밋용 물리 행-로컬(mm) 드래그 사각형(뷰 변환 후) — 프리뷰와 동일 인코더 입력으로 WYSIWYP를 보장. */
  private _lastSpanRowRect: { left: number; top: number; width: number; height: number } | null = null;
  /** 걸침 삽입의 해석된 크기 — `_lastSpanRowRect`와 함께 갱신된다. */
  private _lastSpanSize: Pick<Extract<InsertPreviewDetail, { kind: 'rect' }>, 'widthMm' | 'heightMm' | 'grid'> | null = null;
  /** 구독자에게 크기 프리뷰를 알린 상태인지 (종료 `null` 1회 발송용). */
  private _insertPreviewActive = false;
  /**
   * 삽입 드래그 중 현재 하이라이트된 컨테이너.
   * `null`이면 하이라이트 없음. 드래그 영역이 다른 컨테이너를 가리키면 이전 하이라이트를
   * 제거하고 새 컨테이너에 `reparent-target` 속성을 설정한다.
   * 레이아웃 편집 모드의 reparent 하이라이트와 동일한 속성/CSS를 재사용한다.
   */
  private _insertHighlightTarget: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement | null = null;
  /**
   * 이 드래그의 편집 페이지 — mousedown(press) 지점이 속한 페이지.
   * 다중 페이지 문서에서 삽입 컨테이너/후보 탐색의 스코프가 된다.
   * 독립 페이지 호스트(레거시)에서는 호스트 자신과 동일하다.
   */
  private _dragPage: LayoutPageElement | null = null;
  private _insertSnapCache = new Map<HTMLElement, ContainerSnapContext>();
  private _lastSnappedAbsoluteRect: { container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement; rect: SnapRectMm } | null = null;
  private _lastInsertSpanPageIds: string[] = [];
  private _boundStartDrag: (event: MouseEvent) => void;
  private _boundOnMouseMove: (event: MouseEvent) => void;
  private _boundOnMouseUp: (event: MouseEvent) => void;
  private _boundOnKeyDown: (event: KeyboardEvent) => void;
  private _boundOnKeyUp: (event: KeyboardEvent) => void;

  private static readonly DRAG_THRESHOLD = 3;

  /**
   * @param document - 삽입 대상 문서 요소
   * @param manager - 이 컨트롤러가 속한 EditManager 인스턴스
   */
  constructor(document: EditManagerHost & HTMLElement, manager: EditManager) {
    this._document = document;
    this._manager = manager;
    this._boundStartDrag = this.startDrag.bind(this);
    this._boundOnMouseMove = this._onMouseMove.bind(this);
    this._boundOnMouseUp = this._onMouseUp.bind(this);
    this._boundOnKeyDown = this._onKeyDown.bind(this);
    this._boundOnKeyUp = this._onKeyUp.bind(this);
  }

  /** 현재 삽입 모드를 반환한다. */
  get mode(): InsertMode | null {
    return this._mode;
  }

  /** 현재 삽입 드래그를 진행 중인지 반환한다. */
  get isDragging(): boolean {
    return this._isDragging;
  }

  /**
   * 삽입 모드를 설정한다. `null`이면 삽입 모드를 해제한다.
   *
   * 드래그 중에 mode가 변경된 경우(예: position select로 static ↔ absolute 전환)
   * 드래그를 취소하지 않고 `_mode`만 갱신하여 자연스럽게 이어지도록 한다.
   * 미리보기는 다음 mousemove에서 새 mode의 position에 맞춰 갱신된다.
   */
  setMode(mode: InsertMode | null): void {
    if (this._mode && this._isDragging && !mode) {
      // 드래그 중에 삽입 모드 해제 시에만 취소
      this._cancel();
    }

    if (this._mode && !this._isDragging) {
      this._document.removeEventListener('mousedown', this._boundStartDrag);
    }

    this._mode = mode;

    if (mode && !this._isDragging) {
      this._document.addEventListener('mousedown', this._boundStartDrag);
    }
  }

  /** mousedown 시 호출: 드래그 삽입을 시작한다. */
  startDrag(event: MouseEvent): void {
    if (event.button !== 0) return;
    if (!this._mode) return;
    if (this._isDragging) return;

    // 편집 페이지 해석 — 마우스가 처음 눌린 지점의 페이지가 이 드래그의
    // 삽입 스코프다. 문서 배경(페이지 없음)이면 삽입을 시작하지 않는다.
    const dragPage = this._manager.resolvePageAtPoint(event.clientX, event.clientY);
    if (!dragPage) return;

    event.preventDefault();
    event.stopPropagation();

    this._dragPage = dragPage;
    this._insertSnapCache.clear();
    this._lastSnappedAbsoluteRect = null;
    this._lastInsertSpanPageIds = [];
    this._shiftKey = event.shiftKey;

    if (this._mode.type === 'line') {
      const startContainer = this._resolveInsertContainer(
        event.clientX, event.clientY, event.clientX, event.clientY,
      ) ?? dragPage;
      let startMm = this._screenToContainerMm(event.clientX, event.clientY, startContainer);
      if (this._manager.snapEnabled) {
        const ctx = this._getInsertSnapContext(startContainer);
        const snappedStart = snapAbsoluteInsertStart(
          { x: startMm.left, y: startMm.top },
          ctx.candidates,
          this._manager.screenPxToMm(SNAP_THRESHOLD_PX),
          ctx.parentOffsetInPage,
        );
        startMm = { left: snappedStart.x, top: snappedStart.y };
        ctx.pageEl?.setSmartGuides(snappedStart.activeGuides);
      }
      this._lineContainer = startContainer;
      this._lineStartContainerMm = { x: startMm.left, y: startMm.top };
      this._lineEndContainerMm = { x: startMm.left, y: startMm.top };
      const startPt = this._containerMmToScreenPoint(startContainer, startMm.left, startMm.top);
      this._startClientX = startPt.x;
      this._startClientY = startPt.y;
      this._currentClientX = startPt.x;
      this._currentClientY = startPt.y;
      this._linePreviewSvg = this._createLinePreview();
      this._updateLinePreview();
      this._isDragging = true;
      document.addEventListener('mousemove', this._boundOnMouseMove);
      document.addEventListener('mouseup', this._boundOnMouseUp);
      document.addEventListener('keydown', this._boundOnKeyDown);
      document.addEventListener('keyup', this._boundOnKeyUp);
      return;
    }

    let startClientX = event.clientX;
    let startClientY = event.clientY;
    if (this._mode.position === 'absolute' && this._manager.snapEnabled) {
      const startContainer = this._resolveInsertContainer(
        event.clientX, event.clientY, event.clientX, event.clientY,
      ) ?? dragPage;
      const ctx = this._getInsertSnapContext(startContainer);
      const startMm = this._screenToContainerMm(event.clientX, event.clientY, startContainer);
      const snappedStart = snapAbsoluteInsertStart(
        { x: startMm.left, y: startMm.top },
        ctx.candidates,
        this._manager.screenPxToMm(SNAP_THRESHOLD_PX),
        ctx.parentOffsetInPage,
      );
      const startPt = this._containerMmToScreenPoint(startContainer, snappedStart.x, snappedStart.y);
      startClientX = startPt.x;
      startClientY = startPt.y;
      ctx.pageEl?.setSmartGuides(snappedStart.activeGuides);
    }

    this._startClientX = startClientX;
    this._startClientY = startClientY;
    this._currentClientX = startClientX;
    this._currentClientY = startClientY;

    this._previewEl = this._createPreview();
    this._lastPreviewRect = this._updatePreview(this._startClientX, this._startClientY, this._startClientX, this._startClientY);

    this._isDragging = true;

    document.addEventListener('mousemove', this._boundOnMouseMove);
    document.addEventListener('mouseup', this._boundOnMouseUp);
    document.addEventListener('keydown', this._boundOnKeyDown);
  }

  private _onMouseMove(event: MouseEvent): void {
    this._currentClientX = event.clientX;
    this._currentClientY = event.clientY;
    this._shiftKey = event.shiftKey;
    if (this._mode?.type === 'line') {
      this._updateLinePreview();
      this._emitInsertPreview(() => this._computeInsertPreview());
      return;
    }
    this._lastPreviewRect = this._updatePreview(this._startClientX, this._startClientY, this._currentClientX, this._currentClientY);
    this._updateInsertHighlight(this._lastPreviewRect);
    this._emitInsertPreview(() => this._computeInsertPreview());
  }

  private _onMouseUp(event: MouseEvent): void {
    event.stopPropagation();
    const dx = event.clientX - this._startClientX;
    const dy = event.clientY - this._startClientY;
    const distance = Math.sqrt(dx * dx + dy * dy);

    if (distance < InsertController.DRAG_THRESHOLD) {
      this._cleanup();
      return;
    }

    this._finishInsert();
  }

  private _onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this._cancel();
      return;
    }
    if (event.key === 'Shift' && this._isDragging && this._mode?.type === 'line') {
      this._shiftKey = true;
      this._updateLinePreview();
      this._emitInsertPreview(() => this._computeInsertPreview());
    }
  }

  private _onKeyUp(event: KeyboardEvent): void {
    if (event.key === 'Shift' && this._isDragging && this._mode?.type === 'line') {
      this._shiftKey = false;
      this._updateLinePreview();
      this._emitInsertPreview(() => this._computeInsertPreview());
    }
  }

  /** ESC 취소 시 호출: 미리보기를 제거하고 취소 이벤트를 발생시킨다. */
  private _cancel(): void {
    this._cleanup();
    const manager = this._manager;
    manager._dispatchInsertCancel();
  }

  /** 삽입을 완료하고 요소를 생성한다. */
  private _finishInsert(): void {
    if (!this._mode) {
      this._cleanup();
      return;
    }

    const mode = this._mode;

    if (mode.type === 'line') {
      const container = this._lineContainer;
      const startMm = this._lineStartContainerMm;
      const endMm = this._lineEndContainerMm;
      if (!container || !startMm || !endMm || Math.hypot(endMm.x - startMm.x, endMm.y - startMm.y) < LINE_MIN_LENGTH_MM) {
        this._cleanup();
        return;
      }
      const lineRect = endpointsToLineFrameRect(startMm, endMm, DEFAULT_LINE_STROKE_WIDTH_MM);
      const zIndex = this._getNextZIndex(container);
      const frameData: FrameData = {
        type: 'frame',
        shape: 'line',
        position: 'absolute',
        left: lineRect.left,
        top: lineRect.top,
        width: lineRect.width,
        height: lineRect.height,
        ...(lineRect.rotation !== 0 && { rotation: lineRect.rotation }),
        zIndex,
      };
      const element = container.appendChildData(frameData) as HTMLElement;
      this._cleanup();
      const detail: InsertEventDetail = {
        type: 'line',
        position: 'absolute',
        element,
        container,
        left: lineRect.left,
        top: lineRect.top,
        width: lineRect.width,
        height: lineRect.height,
        zIndex,
        canceled: false,
      };
      this._manager._dispatchInsert(detail);
      this._manager._dispatchLayoutAdd({
        element,
        container,
        source: 'insert',
      });
      return;
    }

    const previewRect = this._lastPreviewRect;
    if (!previewRect || previewRect.width <= 1 || previewRect.height <= 1) {
      this._cleanup();
      return;
    }

    if (this._trySpanInsert(mode)) return;

    const geometry = this._resolveInsertGeometry(mode, previewRect);
    if (!geometry) {
      this._cleanup();
      return;
    }
    const { container, left, top, width, height } = geometry;
    const manager = this._manager;
    const zIndex = this._getNextZIndex(container);

    const element = this._createElement(mode, container, left, top, width, height, zIndex);

    this._cleanup();

    const detail: InsertEventDetail = {
      type: mode.type,
      position: mode.position,
      element,
      container,
      left,
      top,
      width,
      height,
      zIndex,
      canceled: false,
    };
    manager._dispatchInsert(detail);

    manager._dispatchLayoutAdd({
      element,
      container,
      source: 'insert',
    });
  }

  /**
   * 프리뷰 사각형을 삽입될 요소의 컨테이너와 선언 기하로 해석한다.
   *
   * 커밋(`_finishInsert`)과 크기 프리뷰(`_emitInsertPreview`)가 공유하므로
   * 드래그 중 알린 크기와 만들어진 크기가 어긋나지 않는다.
   *
   * @returns 컨테이너 좌표계 기하. 삽입할 수 없으면 `null`.
   */
  private _resolveInsertGeometry(
    mode: InsertMode,
    previewRect: { left: number; top: number; width: number; height: number },
  ): InsertGeometry | null {
    const startX = previewRect.left;
    const startY = previewRect.top;
    const endX = previewRect.left + previewRect.width;
    const endY = previewRect.top + previewRect.height;

    const container = this._resolveInsertContainer(startX, startY, endX, endY);
    if (!container) {
      return null;
    }

    const containerRect = container.getBoundingClientRect();
    const manager = this._manager;
    const containerModel = container.model;
    const containerContentW = containerModel ? containerModel.editableWidth : 0;
    const containerContentH = containerModel ? containerModel.contentHeight : 0;

    const clampedStartX = Math.max(containerRect.left, Math.min(startX, containerRect.right));
    const clampedEndX = Math.max(containerRect.left, Math.min(endX, containerRect.right));
    const clampedStartY = Math.max(containerRect.top, Math.min(startY, containerRect.bottom));
    const clampedEndY = Math.max(containerRect.top, Math.min(endY, containerRect.bottom));

    const widthPx = clampedEndX - clampedStartX;
    const heightPx = clampedEndY - clampedStartY;

    const widthMm = manager.screenPxToMm(widthPx);
    const heightMm = manager.screenPxToMm(heightPx);

    const { left: leftMm, top: topMm } = this._screenToContainerMm(clampedStartX, clampedStartY, container);

    let left: number;
    let top: number;
    let width: number;
    let height: number;

    if (mode.position === 'static') {
      if (container instanceof LayoutTableCellElement) {
        if (widthMm > containerContentW || heightMm > containerContentH) {
          return null;
        }
        left = 0;
        top = 0;
        width = 1;
        height = 1;
      } else {
        const staticCoords = this._mmToStatic(leftMm, topMm, widthMm, heightMm, container);
        const clamped = clampStaticToContainer(container, staticCoords.left, staticCoords.top, staticCoords.width, staticCoords.height);
        left = clamped.left;
        top = clamped.top;
        width = clamped.width;
        height = clamped.height;
      }
    } else {
      const snappedEntry = this._lastSnappedAbsoluteRect;
      const useExactSnappedMm = snappedEntry !== null && snappedEntry.container === container;
      const snappedMm = snappedEntry?.rect;
      const clamped = clampAbsoluteToContainer(
        container,
        useExactSnappedMm && snappedMm ? Math.round(snappedMm.left * 100) / 100 : Math.round(leftMm * 100) / 100,
        useExactSnappedMm && snappedMm ? Math.round(snappedMm.top * 100) / 100 : Math.round(topMm * 100) / 100,
        useExactSnappedMm && snappedMm ? Math.round(snappedMm.width * 100) / 100 : Math.round(widthMm * 100) / 100,
        useExactSnappedMm && snappedMm ? Math.round(snappedMm.height * 100) / 100 : Math.round(heightMm * 100) / 100,
      );
      left = clamped.left;
      top = clamped.top;
      width = clamped.width;
      height = clamped.height;
    }

    if (width < 1 || height < 1) {
      return null;
    }

    return { container, left, top, width, height };
  }

  /** 지금 놓으면 만들어질 요소의 크기를 계산한다. 만들어지지 않으면 `null`. */
  private _computeInsertPreview(): InsertPreviewDetail | null {
    const mode = this._mode;
    if (!mode) return null;
    const dragPx = Math.hypot(this._currentClientX - this._startClientX, this._currentClientY - this._startClientY);
    if (dragPx < InsertController.DRAG_THRESHOLD) return null;

    if (mode.type === 'line') {
      const start = this._lineStartContainerMm;
      const end = this._lineEndContainerMm;
      if (!start || !end || Math.hypot(end.x - start.x, end.y - start.y) < LINE_MIN_LENGTH_MM) return null;
      const line = endpointsToLineFrameRect(start, end, DEFAULT_LINE_STROKE_WIDTH_MM);
      return { kind: 'line', lengthMm: line.width, angleDeg: line.rotation };
    }

    const base = { kind: 'rect', type: mode.type, position: mode.position } as const;
    if (this._lastSpanSize) return { ...base, ...this._lastSpanSize };

    const previewRect = this._lastPreviewRect;
    if (!previewRect || previewRect.width <= 1 || previewRect.height <= 1) return null;
    const geometry = this._resolveInsertGeometry(mode, previewRect);
    if (!geometry) return null;
    const { container, left, top, width, height } = geometry;
    if (mode.position === 'absolute') return { ...base, widthMm: width, heightMm: height };

    const model = container.model;
    if (!model) return null;
    const relTopOffset = (model.columnCoords[left]?.y1 ?? 0) + model.lineHeight * top - container.paddingTop;
    return {
      ...base,
      widthMm: model.columnSpanWidthMm(left, width),
      heightMm: container instanceof LayoutTableCellElement
        ? Math.max(0, model.contentHeight)
        : model.clampedLineSpanHeightMm(height, relTopOffset),
      grid: { columns: width, lines: height },
    };
  }

  /**
   * 크기 프리뷰를 알린다. 알릴 크기가 없는 상태가 이어지면 다시 보내지 않는다.
   *
   * 크기는 `compute`로 지연 계산한다 — `insertPreview` 구독자가 없으면(정보 패널이
   * 닫혀 있는 등) 컨테이너 해석 비용을 아예 지불하지 않는다(§9 리스크 완화).
   */
  private _emitInsertPreview(compute: () => InsertPreviewDetail | null): void {
    const detail = this._manager._hasListeners('insertPreview') ? compute() : null;
    if (detail === null && !this._insertPreviewActive) return;
    this._insertPreviewActive = detail !== null;
    this._manager._dispatchInsertPreview(detail);
  }

  /**
   * 현재 드래그 영역에 대해 삽입될 컨테이너를 결정한다.
   *
   * `_finishInsert`(드랍)와 `_updateInsertHighlight`(드래그 중 하이라이트)가
   * 공유하는 단일 진실 공급원(single source of truth). 이 메서드를 통해
   * 하이라이트가 가리키는 컨테이너와 실제 삽입되는 컨테이너가 항상 일치한다.
   *
   * 내부적으로 `_findTargetContainer`를 호출하며, 후보가 없으면 `null`을
   * 반환하여 호출자가 early return 하도록 한다.
   *
   * @param startX - 드래그 영역 왼쪽 화면 x좌표 (px)
   * @param startY - 드래그 영역 위쪽 화면 y좌표 (px)
   * @param endX - 드래그 영역 오른쪽 화면 x좌표 (px)
   * @param endY - 드래그 영역 아래쪽 화면 y좌표 (px)
   * @returns 삽입 대상 컨테이너. 후보가 없으면 `null`.
   */
  private _resolveInsertContainer(
    startX: number,
    startY: number,
    endX: number,
    endY: number,
  ): LayoutPageElement | LayoutFrameElement | LayoutTableCellElement | null {
    return this._findTargetContainer(startX, startY, endX, endY);
  }

  /**
   * 드래그 영역을 완전히 포함하는 가장 안쪽 유효 컨테이너를 찾는다.
   *
   * 드래그 사각형의 네 꼭짓점이 모두 포함되는 가장 깊이 중첩된 컨테이너를 반환한다.
   * 어떤 컨테이너도 영역을 완전히 포함하지 못하면 EditManager의 루트 요소를 반환한다.
   *
   * @param startX - 드래그 영역 왼쪽 화면 x좌표 (px)
   * @param startY - 드래그 영역 위쪽 화면 y좌표 (px)
   * @param endX - 드래그 영역 오른쪽 화면 x좌표 (px)
   * @param endY - 드래그 영역 아래쪽 화면 y좌표 (px)
   * @returns 유효한 컨테이너 요소, 또는 루트 요소
   */
  private _findTargetContainer(startX: number, startY: number, endX: number, endY: number): LayoutPageElement | LayoutFrameElement | LayoutTableCellElement | null {
    const manager = this._manager;
    const rootId = manager.editableRootId;
    const rootFrame = rootId
      ? this._document.querySelector(`#${CSS.escape(rootId)}`) as LayoutFrameElement | null
      : null;
    // 후보 탐색 스코프 — 편집 페이지(press 지점)로 한정한다. 다중 페이지 문서에서
    // 타 페이지의 프레임/셀이 기하학적으로 후보가 되는 것을 구조적으로 차단한다.
    // 독립 페이지 호스트(레거시)에서는 _dragPage가 호스트 자신이라 기존과 동일하다.
    const scope: ParentNode = this._dragPage ?? this._document;

    if (this._mode?.position === 'static') {
      const leftPx = Math.min(startX, endX);
      const topPx = Math.min(startY, endY);
      const widthPx = Math.abs(endX - startX);
      const heightPx = Math.abs(endY - startY);
      const widthMm = manager.screenPxToMm(widthPx);
      const heightMm = manager.screenPxToMm(heightPx);

      const allTds = scope.querySelectorAll<LayoutTableCellElement>('x-layout-td');
      const tdCandidates: LayoutTableCellElement[] = [];
      for (const td of allTds) {
        if (td.items.length > 0) continue;
        if (rootFrame && !rootFrame.contains(td)) continue;

        const rect = td.getBoundingClientRect();
        if (
          startX >= rect.left && endX <= rect.right &&
          startY >= rect.top && endY <= rect.bottom
        ) {
          const { left: leftMm, top: topMm } = this._screenToContainerMm(leftPx, topPx, td);
          const staticCoords = this._mmToStatic(leftMm, topMm, widthMm, heightMm, td);
          if (staticGridContains(td, staticCoords.left, staticCoords.top, staticCoords.width, staticCoords.height)) {
            tdCandidates.push(td);
          }
        }
      }

      let deepestTd: LayoutTableCellElement | null = null;
      let deepestTdDepth = -1;
      for (const td of tdCandidates) {
        let depth = 0;
        let parent: Element | null = td.parentElement;
        while (parent) {
          if (parent instanceof LayoutFrameElement || parent instanceof LayoutTableCellElement) depth++;
          parent = parent.parentElement;
        }
        if (depth > deepestTdDepth) {
          deepestTdDepth = depth;
          deepestTd = td;
        }
      }
      if (deepestTd) return deepestTd;

      const allFramees = scope.querySelectorAll<LayoutFrameElement>('x-layout-frame');
      const validCandidates: LayoutFrameElement[] = [];
      for (const frame of allFramees) {
        if (frame.lock) continue;
        if (frame.visible === false) continue;
        if (frame.shape === 'line') continue;
      if (frame.items.some(item => item.type !== 'frame')) continue;
      if (frame.contentType === 'table') continue;
      if (rootFrame && !rootFrame.contains(frame)) continue;

      const { left: leftMm, top: topMm } = this._screenToContainerMm(leftPx, topPx, frame);
      const staticCoords = this._mmToStatic(leftMm, topMm, widthMm, heightMm, frame);
      if (staticGridContains(frame, staticCoords.left, staticCoords.top, staticCoords.width, staticCoords.height)) {
          validCandidates.push(frame);
        }
      }

      let deepest: LayoutFrameElement | null = null;
      let deepestDepth = -1;
      for (const frame of validCandidates) {
        let depth = 0;
        let parent: Element | null = frame.parentElement;
        while (parent) {
          if (parent instanceof LayoutFrameElement) depth++;
          parent = parent.parentElement;
        }
        if (depth > deepestDepth) {
          deepestDepth = depth;
          deepest = frame;
        }
      }
      if (deepest) return deepest;

      if (rootFrame && !rootFrame.lock && rootFrame.visible !== false) return rootFrame;
      // 루트 프레임 없음 — 편집 페이지(press 지점)가 삽입 컨테이너다.
      // 독립 페이지 호스트(레거시)는 startDrag에서 _dragPage가 호스트 자신으로
      // 해석되므로 기존 동작과 동일하다. 문서 배경 press는 startDrag에서 차단된다.
      return this._dragPage;
    }

    const corners = [
      { x: startX, y: startY },
      { x: endX, y: startY },
      { x: startX, y: endY },
      { x: endX, y: endY },
    ];

    // 네 꼭짓점에서 hit test하여 후보 컨테이너 수집
    const candidates = new Map<LayoutPageElement | LayoutFrameElement | LayoutTableCellElement, number>();
    for (const corner of corners) {
      const elements = document.elementsFromPoint(corner.x, corner.y);
      for (const el of elements) {
        if (el instanceof LayoutTableCellElement) {
          const existing = candidates.get(el) ?? 0;
          candidates.set(el, existing + 1);
          break;
        }
        if (el instanceof LayoutFrameElement || el instanceof LayoutPageElement) {
          const existing = candidates.get(el) ?? 0;
          candidates.set(el, existing + 1);
          break;
        }
      }
    }

    // 네 꼭짓점 모두에서 hit된 후보만 필터링
    const fullyHit: (LayoutPageElement | LayoutFrameElement | LayoutTableCellElement)[] = [];
    for (const [el, count] of candidates) {
      if (count === 4) {
        fullyHit.push(el);
      }
    }

    // elementsFromPoint hit test가 경계선 위 점에서 신뢰할 수 없는 경우
    // (드래그 영역이 프레임 경계에 딱 맞아떨어질 때 꼭짓점이 경계선 위에 놓임),
    // 기하학적 rect containment로 후보를 보충한다.
    // _document 내의 모든 x-layout-frame를 순회하며 드래그 영역을 완전히 포함하는
    // 가장 안쪽 프레임를 찾는다.
    //
    // fullyHit에 frame가 있더라도, 그 frame들이 모두 비-frame 자식(textFrame/image)을
    // 가져서 삽입 불가능하다면 폴백을 실행해야 한다. 그렇지 않으면 안쪽 frame가
    // 거절된 후 부모 frame-only 컨테이너를 찾지 못하고 document로 폴백한다.
    const hasValidFrameCandidate = fullyHit.some(
      el => el instanceof LayoutFrameElement && !el.lock && el.visible !== false && !el.items.some(i => i.type !== 'frame') && el.contentType !== 'table',
    );
    if (!hasValidFrameCandidate) {
      const allFramees = scope.querySelectorAll<LayoutFrameElement>('x-layout-frame');
      for (const frame of allFramees) {
        if (candidates.has(frame)) continue; // 이미 hit test에서 처리됨
        if (frame.lock) continue;
        if (frame.visible === false) continue;
        if (frame.shape === 'line') continue;
        // editableRootId가 설정된 경우 root frame 내부의 frame만 후보로 검토
        if (rootFrame && !rootFrame.contains(frame)) continue;
        const items = frame.items;
        const hasNonFrameChild = items.some(item => item.type !== 'frame');
        if (hasNonFrameChild) continue;
        if (frame.contentType === 'table') continue;

        const rect = frame.getBoundingClientRect();
        // 작은 허용 오차(1px)로 경계선 위 점의 서브픽셀 문제를 흡수한다.
        if (
          startX >= rect.left - 1 && endX <= rect.right + 1 &&
          startY >= rect.top - 1 && endY <= rect.bottom + 1
        ) {
          // 이 프레임를 포함하는 다른 후보 프레임가 있으면 더 안쪽이므로 우선순위가 낮다.
          // fullyHit에 이미 있는 프레임가 이 프레임를 포함하는지 확인.
          let isOuter = false;
          for (const hitEl of fullyHit) {
            if (hitEl instanceof LayoutFrameElement && hitEl !== frame && hitEl.contains(frame)) {
              isOuter = true;
              break;
            }
          }
          if (!isOuter) {
            fullyHit.push(frame);
          }
        }
      }
    }

    for (const el of fullyHit) {
      if (el instanceof LayoutPageElement) {
        continue;
      }
      if (el instanceof LayoutTableCellElement) {
        const rect = el.getBoundingClientRect();
        if (
          startX >= rect.left && endX <= rect.right &&
          startY >= rect.top && endY <= rect.bottom
        ) {
          return el;
        }
      }
      if (el instanceof LayoutFrameElement) {
        if (el.lock) continue;
        if (el.visible === false) continue;
        const items = el.items;
        const hasNonFrameChild = items.some(item => item.type !== 'frame');
        if (hasNonFrameChild) continue;
        if (el.contentType === 'table') continue;

        const rect = el.getBoundingClientRect();
        if (
          startX >= rect.left && endX <= rect.right &&
          startY >= rect.top && endY <= rect.bottom
        ) {
          return el;
        }
      }
    }

    // Document 요소도 포함 여부 확인
    const docRect = this._document.getBoundingClientRect();
    if (
      startX >= docRect.left && endX <= docRect.right &&
      startY >= docRect.top && endY <= docRect.bottom
    ) {
      // editableRootId가 설정된 경우 root frame 내부에 완전히 포함되는지 확인.
      // root 밖으로 나가는 것을 방지한다.
      if (rootFrame && !rootFrame.lock && rootFrame.visible !== false) {
        const rootRect = rootFrame.getBoundingClientRect();
        if (
          startX >= rootRect.left && endX <= rootRect.right &&
          startY >= rootRect.top && endY <= rootRect.bottom
        ) {
          return rootFrame;
        }
        // root frame 영역을 벗어나면 root frame 자체로 클램핑
        return rootFrame;
      }
      {
        // 루트 프레임 없음 — 편집 페이지(press 지점)가 삽입 컨테이너다.
        // _finishInsert가 컨테이너 rect로 클램핑하므로 드래그가 타 페이지로
        // 넘치더라도 삽입은 편집 페이지 안에 한정된다.
        const pageHost = this._dragPage;
        if (pageHost) return pageHost;
      }
    }

    // 드래그 영역이 어느 컨테이너보다 크면 EditManager 루트로 폴백
    return this._getRootContainer();
  }

  /** 드래그 시작 면이 속한 스프레드 행의 기하 문맥 (걸침 비활성 시 null — 공유 `buildSpanRowContext`). */
  private _spanRowContext(): SpanRowCtx | null {
    const doc = resolveSpanDocHost(this._manager.pageEl);
    if (!doc) return null;
    const startPage = this._manager.resolvePageAtPoint(this._startClientX, this._startClientY);
    if (!startPage) return null;
    return buildSpanRowContext(doc, startPage);
  }

  /** 걸침 드래그 허용 경계 — 시작 면이 속한 행의 페이지 합집합. */
  private _spanDragBounds(): { left: number; top: number; right: number; bottom: number } | null {
    const ctx = this._spanRowContext();
    if (!ctx) return null;
    const rowEls = ctx.rowPages
      .map(e => ctx.pageEls.find(el => el.id === e.pageData.id))
      .filter((el): el is LayoutPageElement => el !== undefined);
    if (rowEls.length === 0) return null;
    const rects = rowEls.map(el => el.getBoundingClientRect());
    return {
      left: Math.min(...rects.map(r => r.left)),
      top: Math.min(...rects.map(r => r.top)),
      right: Math.max(...rects.map(r => r.right)),
      bottom: Math.max(...rects.map(r => r.bottom)),
    };
  }

  /**
   * 걸침 insert 프리뷰 (C-5 WYSIWYP).
   *
   * 커밋과 동일한 인코더·해석기를 통과시킨 렌더 사각형(해석 폭·풀폭 스냅)을
   * 화면 px로 변환한다. 단일 면 드래그면 null — 호출자는 기존 스냅 경로를 쓴다.
   */
  /** 걸침 삽입 프리뷰·커밋 임시 상태를 초기화한다. */
  private _clearSpanPreviewState(): void {
    this._lastSpanRowRect = null;
    this._lastSpanSize = null;
  }

  private _spanPreviewPx(dragRect: { left: number; top: number; width: number; height: number }): { left: number; top: number; width: number; height: number } | null {
    const mode = this._mode;
    if (!mode) {
      this._clearSpanPreviewState();
      return null;
    }
    const ctx = this._spanRowContext();
    if (!ctx) {
      this._clearSpanPreviewState();
      return null;
    }
    const manager = this._manager;
    // 행-로컬 mm: 원점(originLeftMm)은 행의 최소 leftMm이며, 좌측 빈 슬롯이 있으면 0이 아니다.
    // 두 점을 각각 뷰→물리 변환한다 — 박스가 뷰 거터를 가로지르면 물리 폭 < 시각 폭이다.
    const x1 = ctx.viewToPhysicalX(ctx.originLeftMm + manager.screenPxToMm(dragRect.left - ctx.originLeft));
    const y1 = ctx.originTopMm + manager.screenPxToMm(dragRect.top - ctx.originTop);
    const x2 = ctx.viewToPhysicalX(ctx.originLeftMm + manager.screenPxToMm(dragRect.left + dragRect.width - ctx.originLeft));
    const y2 = ctx.originTopMm + manager.screenPxToMm(dragRect.top + dragRect.height - ctx.originTop);
    const rowRect = { left: x1, top: y1, width: x2 - x1, height: y2 - y1 };
    const template = this._buildFrameTemplate(mode, 0, 0, 1, 1, 1);
    const placement = encodeSpanInsert(ctx.rowPages, rowRect, mode.position, template);
    if (!placement) {
      this._clearSpanPreviewState();
      return null;
    }
    const resolution = resolveCrossPage(
      spanRowDocMeta(ctx.engine),
      spanRowPagesData(ctx.engine),
      placement.ownerPageIndex,
      placement.frameData,
      true,
      ctx.gutters,
    );
    if (!resolution) {
      this._clearSpanPreviewState();
      return null;
    }
    this._lastSpanRowRect = rowRect;
    this._lastSpanSize = {
      widthMm: resolution.spanWidthMm,
      heightMm: resolution.renderRect.height,
      ...(mode.position === 'static' && {
        grid: {
          columns: resolution.totalColumns ?? placement.frameData.width,
          lines: placement.frameData.height,
        },
      }),
    };
    const renderLeftMm = ctx.pageViewLeftMm(placement.ownerPageIndex) + resolution.renderRect.left;
    const renderTopMm = resolution.renderRect.top;
    const screenPpm = manager.pageEl.ppm * manager.scale;
    return {
      left: ctx.originLeft + (renderLeftMm - ctx.originLeftMm) * screenPpm,
      top: ctx.originTop + (renderTopMm - ctx.originTopMm) * screenPpm,
      width: resolution.renderRect.width * screenPpm,
      height: resolution.renderRect.height * screenPpm,
    };
  }

  /**
   * 다중 면 드래그 커밋 — 인코더 결과를 소유 면에 그대로 append 한다(T1).
   *
   * @returns true면 이 경로가 삽입을 완료했다(호출자는 반환).
   */
  private _trySpanInsert(mode: InsertMode): boolean {
    const rowRect = this._lastSpanRowRect;
    if (!rowRect) return false;
    const ctx = this._spanRowContext();
    if (!ctx) return false;
    const manager = this._manager;
    const zIndex = this._getNextZIndex(this._getRootContainer() as LayoutPageElement);
    const template = this._buildFrameTemplate(mode, 0, 0, 1, 1, zIndex);
    const placement = encodeSpanInsert(ctx.rowPages, rowRect, mode.position, template);
    if (!placement) return false;
    const ownerId = ctx.rowPages.find(e => e.pageNumber === placement.ownerPageNumber)?.pageData.id;
    const ownerEl = ownerId !== undefined ? ctx.pageEls.find(el => el.id === ownerId) : undefined;
    if (!ownerEl) return false;

    const frameEl = ownerEl.appendChildData(placement.frameData);
    ctx.doc.layout?.();
    this._cleanup();

    const frameData = placement.frameData;
    const detail: InsertEventDetail = {
      type: mode.type,
      position: mode.position,
      element: frameEl,
      container: ownerEl,
      left: frameData.left,
      top: frameData.top,
      width: frameData.width,
      height: frameData.height,
      zIndex: frameData.zIndex ?? 1,
      canceled: false,
    };
    manager._dispatchInsert(detail);
    manager._dispatchLayoutAdd({ element: frameEl, container: ownerEl, source: 'insert' });
    return true;
  }

  /**
   * EditManager에 설정된 루트 컨테이너를 반환한다.
   *
   * `editableRootId`가 설정되어 있으면 해당 ID의 frame를 찾고,
   * 없으면 편집 페이지를 반환한다 — 독립 페이지 호스트(레거시)는 호스트
   * 자신, 문서 호스트는 press 지점에서 해석한 편집 페이지(`_dragPage`).
   *
   * @returns 루트 컨테이너 요소
   * @throws 편집 페이지를 해석할 수 없으면 (드래그 시작 전 호출 계약 위반)
   */
  private _getRootContainer(): LayoutPageElement | LayoutFrameElement {
    const manager = this._manager;
    const rootId = manager.editableRootId;
    if (rootId) {
      const rootFrame = this._document.querySelector(`#${CSS.escape(rootId)}`) as LayoutFrameElement | null;
      if (rootFrame) return rootFrame;
    }
    if (this._document instanceof LayoutPageElement) return this._document;
    if (this._dragPage) return this._dragPage;
    throw new Error('InsertController: 편집 페이지를 해석할 수 없습니다 (press 지점에 페이지 없음).');
  }

  /** 화면 좌표를 컨테이너 내부 mm 좌표로 변환한다. */
  private _screenToContainerMm(clientX: number, clientY: number, container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement): { left: number; top: number } {
    const manager = this._manager;

    let containerPaddingLeft = 0;
    let containerPaddingTop = 0;

    if (container instanceof LayoutFrameElement) {
      containerPaddingLeft = container.paddingLeft ?? 0;
      containerPaddingTop = container.paddingTop ?? 0;
    }

    return screenPointToContainerMm(
      container, clientX, clientY,
      (px) => manager.screenPxToMm(px),
      containerPaddingLeft, containerPaddingTop,
    );
  }

  /** mm 좌표를 static 그리드 좌표로 변환한다. */
  private _mmToStatic(leftMm: number, topMm: number, widthMm: number, heightMm: number, container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement): { left: number; top: number; width: number; height: number } {
    const model = container.model;
    if (!model) {
      return { left: 0, top: 0, width: 1, height: 1 };
    }

    const { lineHeight } = model;

    const { column, line } = snapMmToGrid(model, leftMm, topMm);
    const widthCols = Math.max(1, mmToColumns(model, widthMm));
    const heightLines = Math.max(1, Math.round(heightMm / lineHeight));

    return {
      left: column,
      top: line,
      width: widthCols,
      height: heightLines,
    };
  }

  /**
   * 컨테이너 내에서 다음 zIndex를 계산한다.
   *
   * `role=ad`(91000)/`role=header`(91001)는 고정 z-index를 사용하므로
   * 일반 레이아웃 요소의 z-index 계산에서 제외한다. 이 값들이 포함되면
   * 새 요소가 항상 90000(`Z_INDEX_MAX_LAYOUT`)에 clamp되어 역할 기반
   * 고정 z-index와 경쟁하지 못하는 문제가 발생한다.
   *
   * 최댓값은 Z_INDEX_MAX_LAYOUT(90000)을 초과할 수 없다.
   *
   * @param container - 부모 컨테이너 요소
   * @returns 새 요소에 할당할 z-index 값
   *
   * @example
   * // siblings: [{ zIndex: 5 }, { role: 'ad', _zIndex: 3 }]
   * // ad의 zIndex 게터는 91000이지만 0으로 취급 → max(5, 0) + 1 = 6
   * _getNextZIndex(container); // → 6
   */
  private _getNextZIndex(container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement): number {
    const items = container.items;
    if (items.length === 0) return 1;
    const maxZ = Math.max(...items.map(i => {
      const z = i.zIndex ?? 0;
      if (z === Z_INDEX_ROLE_AD || z === Z_INDEX_ROLE_HEADER) return 0;
      return z;
    }));
    return Math.min(maxZ + 1, Z_INDEX_MAX_LAYOUT);
  }

  /** 삽입 모드의 선언 FrameData를 만든다 (일반·걸침 인코더 공통 템플릿). */
  private _buildFrameTemplate(mode: InsertMode, left: number, top: number, width: number, height: number, zIndex: number): FrameData {
    const frameData: FrameData = {
      type: 'frame',
      left,
      top,
      width,
      height,
      position: mode.position,
      zIndex,
    };

    if (mode.type === 'text') {
      frameData.children = { type: 'text', content: '' };
    } else if (mode.type === 'text-frame') {
      frameData.children = { type: 'text-frame', content: '' };
    } else if (mode.type === 'image') {
      frameData.children = { type: 'image', dpi: 72, url: '' };
    } else if (mode.type === 'table') {
      const rows = mode.tableRows ?? 3;
      const cols = mode.tableCols ?? 3;
      const fillCells = mode.tableFillCells ?? true;
      frameData.children = buildTableData(rows, cols, fillCells, mode.tableHeightMode);
    }
    return frameData;
  }

  /**
   * 포트 드래그 드롭 지점에 소스 프레임과 같은 구성의 text-frame 프레임을 생성한다 (P4).
   *
   * 새 프레임은 소스의 배치 모드(absolute/static)·크기를 따르고, 단락의
   * column/gap/스타일을 상속한다. 컨테이너는 `container`(그룹 등)가 주어지면 그
   * 내부, 아니면 드롭 지점의 페이지이며, 좌표는 `clampAbsoluteToContainer`/
   * `clampStaticToContainer`로 컨테이너 상대 클램프된다.
   * 생성 후 연결은 호출자(`ThreadLinkController` → `linkTextFrames`)가 수행한다.
   *
   * @param sourceFrame - 소스 컨테이너 프레임
   * @param clientX - 드롭 화면 X
   * @param clientY - 드롭 화면 Y
   * @param container - 생성 대상 컨테이너 프레임(group-article 등). 없으면 페이지.
   * @returns 생성된 프레임 요소. 컨테이너 밖/엔진 미발견이면 null
   * @throws 없음
   *
   * @example
   * ```ts
   * const created = insertCtrl.createTextFrameLike(frameA, dropX, dropY);
   * if (created) manager.linkTextFrames(frameA, created, { position: 'after' });
   * ```
   */
  public createTextFrameLike(
    sourceFrame: LayoutFrameElement,
    clientX: number,
    clientY: number,
    container?: LayoutFrameElement,
  ): LayoutFrameElement | null {
    const targetContainer: LayoutPageElement | LayoutFrameElement | null =
      container ?? this._manager.resolvePageAtPoint(clientX, clientY);
    if (!targetContainer) return null;
    const sourceEngine = sourceFrame.engine;
    if (!sourceEngine) return null;

    const position = sourceFrame.position === 'static' ? 'static' : 'absolute';
    const mode: InsertMode = { type: 'text-frame', position };
    const widthMm = sourceEngine.absWidth;
    const heightMm = sourceEngine.absHeight;
    const { left: leftMm, top: topMm } = this._screenToContainerMm(clientX, clientY, targetContainer);

    const coords = position === 'static'
      ? (() => {
        const raw = this._mmToStatic(leftMm, topMm, widthMm, heightMm, targetContainer);
        return clampStaticToContainer(targetContainer, raw.left, raw.top, raw.width, raw.height);
      })()
      : clampAbsoluteToContainer(
        targetContainer,
        Math.round(leftMm * 100) / 100,
        Math.round(topMm * 100) / 100,
        Math.round(widthMm * 100) / 100,
        Math.round(heightMm * 100) / 100,
      );

    const zIndex = this._getNextZIndex(targetContainer);
    const frameEl = this._createElement(
      mode, targetContainer, coords.left, coords.top, coords.width, coords.height, zIndex,
    ) as LayoutFrameElement;

    const sourcePara = sourceFrame.querySelector<LayoutTextFrameElement>('x-layout-text-frame');
    const newPara = frameEl.querySelector<LayoutTextFrameElement>('x-layout-text-frame');
    if (sourcePara !== null && newPara !== null) {
      const sourceData = sourcePara.data;
      newPara.data = {
        ...newPara.data,
        // 원본 단수(`column` getter)를 보존한다 — `sourceData.column`은 `extractData`가
        // 반환하는 계산된 단 너비 배열(`_columnWidths`)이므로 새 프레임(폭이 다를 수
        // 있음)에 그대로 주입하면 단 너비가 왜곡된다.
        column: sourcePara.column,
        gap: sourcePara.gap,
        paragraphStyle: sourceData.paragraphStyle,
        textStyle: sourceData.textStyle,
      };
      // data setter가 세운 미커밋 dirty를 동기 소진한다 — 호출 직후
      // `doc.data`를 읽을 때 DirtyPendingError가 나지 않도록 한다.
      newPara.flushRender();
    }
    return frameEl;
  }

  /** 삽입할 DOM 요소를 생성한다. */
  private _createElement(mode: InsertMode, container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement, left: number, top: number, width: number, height: number, zIndex: number): HTMLElement {
    const frameData = this._buildFrameTemplate(mode, left, top, width, height, zIndex);
    return container.appendChildData(frameData);
  }

  /** 직선 삽입용 풀-뷰포트 SVG 프리뷰를 생성한다. */
  private _createLinePreview(): SVGSVGElement {
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(SVG_NS, 'svg');
    Object.assign(svg.style, {
      position: 'fixed',
      inset: '0',
      width: '100vw',
      height: '100vh',
      pointerEvents: 'none',
      zIndex: String(Z_INDEX_INSERT_PREVIEW),
    });
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('stroke', '#1a73e8');
    line.setAttribute('stroke-width', '1.5');
    line.setAttribute('stroke-dasharray', '4 2');
    const c1 = document.createElementNS(SVG_NS, 'circle');
    c1.setAttribute('r', '3');
    c1.setAttribute('fill', '#1a73e8');
    const c2 = document.createElementNS(SVG_NS, 'circle');
    c2.setAttribute('r', '3');
    c2.setAttribute('fill', '#1a73e8');
    svg.appendChild(line);
    svg.appendChild(c1);
    svg.appendChild(c2);
    document.body.appendChild(svg);
    return svg;
  }

  /** 직선 프리뷰 좌표를 Shift 각도 제약 + 스마트 가이드 스냅과 함께 갱신한다. */
  private _updateLinePreview(): void {
    const svg = this._linePreviewSvg;
    const container = this._lineContainer;
    const startMm = this._lineStartContainerMm;
    if (!svg || !container || !startMm) return;

    const rawMm = this._screenToContainerMm(this._currentClientX, this._currentClientY, container);
    const snapCtx = this._manager.snapEnabled ? this._getInsertSnapContext(container) : null;
    const result = computeLineEndpointGeometry({
      handle: 'end',
      anchorPoint: startMm,
      pointerPoint: { x: rawMm.left, y: rawMm.top },
      strokeWidthMm: DEFAULT_LINE_STROKE_WIDTH_MM,
      shiftKey: this._shiftKey,
      snapEnabled: this._manager.snapEnabled,
      thresholdMm: this._manager.screenPxToMm(SNAP_THRESHOLD_PX),
      ...(snapCtx
        ? {
            snapPoint: (pt: LinePointMm, th: number) => {
              const snapped = snapAbsoluteInsertStart(pt, snapCtx.candidates, th, snapCtx.parentOffsetInPage);
              return { x: snapped.x, y: snapped.y, guides: snapped.activeGuides };
            },
          }
        : {}),
    });

    if (snapCtx) {
      snapCtx.pageEl?.setSmartGuides(result.guides);
    } else {
      this._manager.clearSmartGuides();
    }

    const endMm = result.movedPoint;
    this._lineEndContainerMm = endMm;
    const p1 = this._containerMmToScreenPoint(container, startMm.x, startMm.y);
    const p2 = this._containerMmToScreenPoint(container, endMm.x, endMm.y);

    const line = svg.children[0] as SVGLineElement | undefined;
    const c1 = svg.children[1] as SVGCircleElement | undefined;
    const c2 = svg.children[2] as SVGCircleElement | undefined;
    if (line) {
      line.setAttribute('x1', String(p1.x));
      line.setAttribute('y1', String(p1.y));
      line.setAttribute('x2', String(p2.x));
      line.setAttribute('y2', String(p2.y));
    }
    if (c1) {
      c1.setAttribute('cx', String(p1.x));
      c1.setAttribute('cy', String(p1.y));
    }
    if (c2) {
      c2.setAttribute('cx', String(p2.x));
      c2.setAttribute('cy', String(p2.y));
    }
  }

  /** 미리보기 사각형 DOM 요소를 생성한다. */
  private _createPreview(): HTMLDivElement {
    const el = document.createElement('div');
    el.style.position = 'fixed';
    el.style.border = '2px dashed #1a73e8';
    el.style.backgroundColor = 'rgba(26, 115, 232, 0.1)';
    el.style.pointerEvents = 'none';
    el.style.zIndex = String(Z_INDEX_INSERT_PREVIEW);
    el.style.display = 'none';
    document.body.appendChild(el);
    return el;
  }

  /** 미리보기 사각형의 위치와 크기를 업데이트하고 스냅된 픽셀 좌표를 반환한다. */
  private _updatePreview(startX: number, startY: number, currentX: number, currentY: number): { left: number; top: number; width: number; height: number } | null {
    if (!this._previewEl) return null;

    const bounds = this._spanDragBounds() ?? this._getRootContainer().getBoundingClientRect();
    const rootRect = bounds;
    const cx = Math.max(rootRect.left, Math.min(currentX, rootRect.right));
    const cy = Math.max(rootRect.top, Math.min(currentY, rootRect.bottom));
    const sx = Math.max(rootRect.left, Math.min(startX, rootRect.right));
    const sy = Math.max(rootRect.top, Math.min(startY, rootRect.bottom));

    const left = Math.min(sx, cx);
    const top = Math.min(sy, cy);
    const width = Math.abs(cx - sx);
    const height = Math.abs(cy - sy);

    if (width <= 1 && height <= 1) {
      this._clearSpanPreviewState();
      this._previewEl.style.display = 'none';
      return null;
    }

    let rect: { left: number; top: number; width: number; height: number };
    const spanRect = this._spanPreviewPx({ left, top, width, height });
    if (spanRect) {
      rect = spanRect;
    } else if (this._mode?.position === 'static') {
      const centerX = left + width / 2;
      const centerY = top + height / 2;
      const elements = document.elementsFromPoint(centerX, centerY);
      let td: LayoutTableCellElement | null = null;
      for (const el of elements) {
        if (el instanceof LayoutTableCellElement && el.items.length === 0) {
          td = el;
          break;
        }
      }
      if (td) {
        const tdRect = td.getBoundingClientRect();
        rect = {
          left: Math.max(tdRect.left, Math.min(left, tdRect.right - width)),
          top: Math.max(tdRect.top, Math.min(top, tdRect.bottom - height)),
          width: Math.min(width, tdRect.width),
          height: Math.min(height, tdRect.height),
        };
      } else {
        rect = this._snapPreviewToGrid(left, top, width, height, this._getRootContainer());
      }
    } else if (this._mode?.position === 'absolute' && this._manager.snapEnabled && this._dragPage) {
      const targetContainer = this._resolveInsertContainer(left, top, left + width, top + height) ?? this._dragPage;
      const ctx = this._getInsertSnapContext(targetContainer);
      const anchorLocal = this._screenToContainerMm(sx, sy, targetContainer);
      const endLocal = this._screenToContainerMm(cx, cy, targetContainer);
      const snapped = snapAbsoluteInsertDrag(
        { x: anchorLocal.left, y: anchorLocal.top },
        { x: endLocal.left, y: endLocal.top },
        ctx.candidates,
        this._manager.screenPxToMm(SNAP_THRESHOLD_PX),
        ctx.parentOffsetInPage,
      );
      this._lastSnappedAbsoluteRect = {
        container: targetContainer,
        rect: {
          left: snapped.left,
          top: snapped.top,
          width: snapped.width,
          height: snapped.height,
        },
      };
      ctx.pageEl?.setSmartGuides(snapped.activeGuides);
      const topLeftPt = this._containerMmToScreenPoint(targetContainer, snapped.left, snapped.top);
      rect = {
        left: topLeftPt.x,
        top: topLeftPt.y,
        width: this._manager.mmToScreenPx(snapped.width),
        height: this._manager.mmToScreenPx(snapped.height),
      };
    } else {
      this._lastSnappedAbsoluteRect = null;
      rect = { left, top, width, height };
    }

    this._emitInsertDragPageSpan(rect);

    this._previewEl.style.left = `${rect.left}px`;
    this._previewEl.style.top = `${rect.top}px`;
    this._previewEl.style.width = `${rect.width}px`;
    this._previewEl.style.height = `${rect.height}px`;
    this._previewEl.style.display = 'block';

    return rect;
  }

  /** static 모드에서 미리보기를 컬럼/라인 그리드에 스냅한다. */
  private _snapPreviewToGrid(leftPx: number, topPx: number, widthPx: number, heightPx: number, container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement): { left: number; top: number; width: number; height: number } {
    const model = container.model;
    if (!model) {
      return { left: leftPx, top: topPx, width: widthPx, height: heightPx };
    }

    const manager = this._manager;
    const { columnCoords, lineHeight, columnCount } = model;

    let containerPaddingLeft = 0;
    let containerPaddingTop = 0;
    if (container instanceof LayoutFrameElement) {
      containerPaddingLeft = container.paddingLeft ?? 0;
      containerPaddingTop = container.paddingTop ?? 0;
    }

    const editAreaTopMm = columnCoords[0]?.y1 ?? 0;

    // 프리뷰 박스 px 렌더링용 역방향 앵커 — 회전 컨테이너의 프리뷰 표시는 v2.1 유예
    // (EDITING_LAYOUT.md § 9.1.7 B-3). 배치 확정 좌표는 mapped(변환 매핑)이 소유한다.
    const rect = container.getBoundingClientRect();
    const screenPpm = manager.pageEl.ppm * manager.scale;

    const mapped = screenPointToContainerMm(
      container, leftPx, topPx,
      (px) => manager.screenPxToMm(px),
      containerPaddingLeft, containerPaddingTop,
    );
    const leftMm = Math.max(0, mapped.left);
    const topMm = Math.max(0, mapped.top);
    const widthMm = manager.screenPxToMm(widthPx);
    const heightMm = manager.screenPxToMm(heightPx);

    const { column: nearestColumn, line: nearestLine } = snapMmToGrid(model, leftMm, topMm);
    const widthCols = Math.max(1, Math.min(mmToColumns(model, widthMm), columnCount));
    const heightLines = Math.max(1, Math.round(heightMm / lineHeight));

    // RULES §1.8 — 마지막 라인 line gap 제외 공식 (fontSize 누락 금지).
    const containerLineCount = lineHeight > 0
      ? Math.floor((model.editableTextHeight - model.fontSize) / lineHeight) + 1
      : 0;

    const clampedColumn = Math.max(0, Math.min(columnCount - widthCols, nearestColumn));
    const clampedLine = Math.max(0, Math.min(Math.max(0, containerLineCount - heightLines), nearestLine));

    const startCol = Math.max(0, Math.min(clampedColumn, columnCount - 1));
    const endCol = Math.min(columnCount - 1, startCol + widthCols - 1);
    const snapLeftMm = columnCoords[startCol]?.x1 ?? 0;
    const snapRightMm = columnCoords[endCol]?.x2 ?? 0;
    const snapLeftPx = rect.left + (snapLeftMm + containerPaddingLeft) * screenPpm;
    const snapWidthPx = (snapRightMm - snapLeftMm) * screenPpm;
    const snapTopPx = rect.top + (editAreaTopMm + containerPaddingTop + clampedLine * lineHeight) * screenPpm;
    const snapHeightPx = heightLines * lineHeight * screenPpm;

    return {
      left: Math.round(snapLeftPx),
      top: Math.round(snapTopPx),
      width: Math.round(snapWidthPx),
      height: Math.round(snapHeightPx),
    };
  }

  /** 미리보기 사각형을 제거한다. */
  private _removePreview(): void {
    if (this._previewEl) {
      this._previewEl.remove();
      this._previewEl = null;
    }
  }

  /**
   * 삽입 드래그 중 커서 영역이 들어갈 수 있는 컨테이너에 하이라이트를 토글한다.
   *
   * 드래그 영역의 네 꼭짓점을 기반으로 `_findTargetContainer`와 동일한 알고리즘으로
   * 대상 컨테이너를 찾는다. 이전 하이라이트 대상과 새 대상이 다르면 이전
   * `reparent-target` 속성을 제거하고 새 대상에 설정한다. 레이아웃 편집 모드의
   * reparent 하이라이트와 동일한 속성/CSS를 재사용하여 일관된 시각적 피드백을 제공한다.
   *
   * @example
   * // 드래그 중 mousemove 마다 호출되어 후보 컨테이너를 주황색 테두리로 표시
   * controller._onMouseMove(event);  // → _updateInsertHighlight() 내부 호출
   */
  private _updateInsertHighlight(previewRect: { left: number; top: number; width: number; height: number } | null): void {
    if (!this._isDragging) return;

    if (!previewRect || previewRect.width <= 1 || previewRect.height <= 1) {
      this._clearInsertHighlight();
      return;
    }

    const startX = previewRect.left;
    const startY = previewRect.top;
    const endX = previewRect.left + previewRect.width;
    const endY = previewRect.top + previewRect.height;

    const target = this._resolveInsertContainer(startX, startY, endX, endY);

    if (this._insertHighlightTarget === target) return;

    if (this._insertHighlightTarget) {
      this._insertHighlightTarget.removeAttribute('reparent-target');
    }
    if (target) {
      target.setAttribute('reparent-target', '');
    }
    this._insertHighlightTarget = target;
  }

  /**
   * 삽입 하이라이트를 제거한다.
   * 드래그 종료(mouseup/ESC) 및 `_cleanup` 시 호출된다.
   */
  private _clearInsertHighlight(): void {
    if (this._insertHighlightTarget) {
      this._insertHighlightTarget.removeAttribute('reparent-target');
      this._insertHighlightTarget = null;
    }
  }

  private _containerMmToScreenPoint(
    container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement,
    xMm: number,
    yMm: number,
  ): { x: number; y: number } {
    const padL = container instanceof LayoutFrameElement ? (container.paddingLeft ?? 0) : 0;
    const padT = container instanceof LayoutFrameElement ? (container.paddingTop ?? 0) : 0;
    if (container instanceof LayoutFrameElement && container.engine && !isTranslationOnly(container.engine.absTransform)) {
      const pageEl = container.closest('x-layout-page') as LayoutPageElement | null;
      if (pageEl) {
        const pageRect = pageEl.getBoundingClientRect();
        const ptPage = applyTransform(container.engine.absTransform, padL + xMm, padT + yMm);
        return {
          x: pageRect.left + this._manager.mmToScreenPx(ptPage.x),
          y: pageRect.top + this._manager.mmToScreenPx(ptPage.y),
        };
      }
    }
    const containerRect = container.getBoundingClientRect();
    return {
      x: containerRect.left + this._manager.mmToScreenPx(padL + xMm),
      y: containerRect.top + this._manager.mmToScreenPx(padT + yMm),
    };
  }

  private _getInsertSnapContext(
    container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement,
  ): ContainerSnapContext {
    const cached = this._insertSnapCache.get(container);
    if (cached) return cached;
    const ctx = collectContainerSnapCandidates(container, this._manager);
    this._insertSnapCache.set(container, ctx);
    return ctx;
  }

  private _emitInsertDragPageSpan(rect: { left: number; top: number; width: number; height: number }): void {
    const doc = this._document;
    if (doc instanceof LayoutPageElement) return;
    const pages = getMountedPages(doc);
    const hitIds: string[] = [];
    const right = rect.left + rect.width;
    const bottom = rect.top + rect.height;
    for (const page of pages) {
      if (!page.id) continue;
      const pRect = page.getBoundingClientRect();
      const overlapX = Math.min(right, pRect.right) - Math.max(rect.left, pRect.left);
      const overlapY = Math.min(bottom, pRect.bottom) - Math.max(rect.top, pRect.top);
      if (overlapX > 0.5 && overlapY > 0.5) {
        hitIds.push(page.id);
      }
    }
    const next = hitIds.length > 1 ? hitIds : [];
    if (
      next.length !== this._lastInsertSpanPageIds.length
      || next.some((id, i) => id !== this._lastInsertSpanPageIds[i])
    ) {
      this._lastInsertSpanPageIds = next;
      this._manager._dispatchDragPageSpanChange(next);
    }
  }

  /** 이벤트 리스너와 미리보기를 정리한다. */
  private _cleanup(): void {
    this._isDragging = false;
    this._emitInsertPreview(() => null);
    this._dragPage = null;
    this._insertSnapCache.clear();
    this._lastSnappedAbsoluteRect = null;
    if (this._lastInsertSpanPageIds.length > 0) {
      this._lastInsertSpanPageIds = [];
      this._manager._dispatchDragPageSpanChange([]);
    }
    this._lastPreviewRect = null;
    this._clearSpanPreviewState();
    this._lineStartContainerMm = null;
    this._lineEndContainerMm = null;
    this._lineContainer = null;
    this._shiftKey = false;
    if (this._linePreviewSvg) {
      this._linePreviewSvg.remove();
      this._linePreviewSvg = null;
    }
    this._manager.clearSmartGuides();
    this._clearInsertHighlight();
    this._removePreview();
    document.removeEventListener('mousemove', this._boundOnMouseMove);
    document.removeEventListener('mouseup', this._boundOnMouseUp);
    document.removeEventListener('keydown', this._boundOnKeyDown);
    document.removeEventListener('keyup', this._boundOnKeyUp);
  }

  /** 컨트롤러를 완전히 파괴한다. 삽입 모드 해제 시 호출된다. */
  destroy(): void {
    this.setMode(null);
  }
}