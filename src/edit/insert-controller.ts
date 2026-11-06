import { Z_INDEX_INSERT_PREVIEW, Z_INDEX_MAX_LAYOUT, Z_INDEX_ROLE_AD, Z_INDEX_ROLE_HEADER } from "@/constants";
import { EditManager } from "./edit-manager";
import type { EditManagerHost } from "./edit-manager-host";
import { LayoutPageElement } from "@/components/layout/page.element";
import { LayoutFrameElement } from "@/components/layout/frame.element";
import { LayoutTableCellElement } from "@/components/layout/td.element";
import { FrameData, TableData, TableRowData, TableCellData } from "@/types";
import type { CrossPageDescriptor } from "@/types";
import { staticGridContains, clampStaticToContainer, clampAbsoluteToContainer, snapMmToGrid, mmToColumns } from "@/utils";
import type { InsertMode, InsertEventDetail } from "@/types/edit";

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
  private _lastPreviewRect: { left: number; top: number; width: number; height: number } | null = null;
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
  private _boundStartDrag: (event: MouseEvent) => void;
  private _boundOnMouseMove: (event: MouseEvent) => void;
  private _boundOnMouseUp: (event: MouseEvent) => void;
  private _boundOnKeyDown: (event: KeyboardEvent) => void;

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

    this._startClientX = event.clientX;
    this._startClientY = event.clientY;
    this._currentClientX = event.clientX;
    this._currentClientY = event.clientY;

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
    this._lastPreviewRect = this._updatePreview(this._startClientX, this._startClientY, this._currentClientX, this._currentClientY);
    this._updateInsertHighlight(this._lastPreviewRect);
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

    const previewRect = this._lastPreviewRect;
    if (!previewRect || previewRect.width <= 1 || previewRect.height <= 1) {
      this._cleanup();
      return;
    }

    const startX = previewRect.left;
    const startY = previewRect.top;
    const endX = previewRect.left + previewRect.width;
    const endY = previewRect.top + previewRect.height;

    const cross = this._resolveCrossPageInsert(this._startClientX, this._startClientY, this._currentClientX, this._currentClientY)
      ?? this._resolveCrossPageInsert(startX, startY, endX, endY);
    if (cross !== null) {
      this._finishCrossPageInsert(mode, cross);
      return;
    }

    const container = this._resolveInsertContainer(startX, startY, endX, endY);
    if (!container) {
      this._cleanup();
      return;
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

    const zIndex = this._getNextZIndex(container);

    let left: number;
    let top: number;
    let width: number;
    let height: number;

    if (mode.position === 'static') {
      if (container instanceof LayoutTableCellElement) {
        if (widthMm > containerContentW || heightMm > containerContentH) {
          this._cleanup();
          return;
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
      const clamped = clampAbsoluteToContainer(
        container,
        Math.round(leftMm * 100) / 100,
        Math.round(topMm * 100) / 100,
        Math.round(widthMm * 100) / 100,
        Math.round(heightMm * 100) / 100,
      );
      left = clamped.left;
      top = clamped.top;
      width = clamped.width;
      height = clamped.height;
    }

    if (mode.position === 'absolute') {
      if (width < 1 || height < 1) {
        this._cleanup();
        return;
      }
    } else {
      if (width < 1 || height < 1) {
        this._cleanup();
        return;
      }
    }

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
   * 드래그가 같은 행의 인접 페이지로 넘어가면 걸침 프레임 삽입 정보를 산출한다 (§10.1).
   *
   * 원본 = 좌표를 포함하는 최좌측 페이지(스팬 정규화), 끝 면 = 우측 좌표 포함 페이지.
   * 행(row) 경계를 넘으면 `null`(일반 클램프 경로 폴백). static은 `destWidth`(단),
   * absolute는 `destWidthMm`(mm)로 끝 면 폭을 인코딩한다.
   *
   * @param startX - 드래그 시작 화면 x (px, 클램프 전)
   * @param startY - 드래그 시작 화면 y (px)
   * @param endX - 드래그 끝 화면 x (px)
   * @param endY - 드래그 끝 화면 y (px)
   * @returns 걸침 삽입 정보 또는 null
   * @throws 없음
   *
   * @example
   * ```ts
   * const cross = this._resolveCrossPageInsert(100, 200, 600, 260);
   * if (cross) this._finishCrossPageInsert(mode, cross);
   * ```
   */
  private _resolveCrossPageInsert(
    startX: number,
    startY: number,
    endX: number,
    endY: number,
  ): { origin: LayoutPageElement; left: number; top: number; width: number; height: number; crossPage: CrossPageDescriptor } | null {
    const dragPage = this._dragPage;
    const mode = this._mode;
    if (!mode) return null;

    const pages = Array.from(this._document.querySelectorAll<LayoutPageElement>('x-layout-page'));
    if (pages.length < 2) return null;
    const leftX = Math.min(startX, endX);
    const rightX = Math.max(startX, endX);
    const minY = Math.min(startY, endY);
    const maxY = Math.max(startY, endY);
    const rowPages = pages
      .filter((p) => {
        if (p === dragPage) return true;
        const r = p.getBoundingClientRect();
        return r.bottom > minY - 1 && r.top < maxY + 1;
      })
      .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    if (rowPages.length < 2) return null;

    const pageContaining = (x: number): LayoutPageElement | null => {
      for (const p of rowPages) {
        const r = p.getBoundingClientRect();
        if (x >= r.left && x <= r.right) return p;
      }
      return null;
    };
    const origin = pageContaining(leftX) ?? rowPages[0]!;
    const terminal = pageContaining(rightX) ?? rowPages[rowPages.length - 1]!;
    if (origin === terminal) return null;
    const destCount = rowPages.indexOf(terminal) - rowPages.indexOf(origin);
    if (destCount < 1) return null;
    const originModel = origin.model;
    const terminalModel = terminal.model;
    if (!originModel || !terminalModel) return null;

    const manager = this._manager;
    const originRect = origin.getBoundingClientRect();
    const terminalRect = terminal.getBoundingClientRect();
    const originContentLeft = originModel.columnCoords[0]?.x1 ?? 0;
    const terminalContentLeft = terminalModel.columnCoords[0]?.x1 ?? 0;
    const heightMm = Math.max(1, manager.screenPxToMm(Math.abs(endY - startY)));

    if (mode.position === 'static') {
      const snap = snapMmToGrid(
        originModel,
        manager.screenPxToMm(leftX - originRect.left),
        manager.screenPxToMm(startY - originRect.top),
      );
      const left = Math.max(0, Math.min(originModel.columnCount - 1, snap.column));
      const top = Math.max(0, snap.line);
      const width = originModel.columnCount - left;
      const height = Math.max(1, Math.round(heightMm / originModel.lineHeight));
      const destWidth = Math.max(
        1,
        Math.min(
          terminalModel.columnCount,
          mmToColumns(terminalModel, Math.max(0, manager.screenPxToMm(rightX - terminalRect.left) - terminalContentLeft)),
        ),
      );
      return { origin, left, top, width, height, crossPage: { direction: 'next', destCount, destWidth } };
    }

    const left = Math.max(0, Math.min(originModel.editableWidth, manager.screenPxToMm(leftX - originRect.left) - originContentLeft));
    const top = Math.max(0, manager.screenPxToMm(startY - originRect.top));
    const width = Math.max(1, originModel.editableWidth - left);
    const destWidthMm = Math.max(
      1,
      Math.min(terminalModel.editableWidth, manager.screenPxToMm(rightX - terminalRect.left) - terminalContentLeft),
    );
    return {
      origin,
      left,
      top,
      width,
      height: heightMm,
      crossPage: { direction: 'next', destCount, destWidthMm },
    };
  }

  /**
   * 걸침 프레임을 원본(최좌측) 페이지에 생성하고 이벤트를 디스패치한다 (§10.2).
   *
   * z-index를 최소 1로 강제하고(D-12), 증분 `appendChildData`는 문서 레이아웃을
   * 돌리지 않으므로 **문서 레이아웃을 명시 호출**(T1)해 스팬을 해석시킨다.
   *
   * @param mode - 삽입 모드
   * @param cross - `_resolveCrossPageInsert` 산출 정보
   * @returns 없음
   * @throws 없음
   *
   * @example
   * ```ts
   * this._finishCrossPageInsert(mode, cross);
   * ```
   */
  private _finishCrossPageInsert(
    mode: InsertMode,
    cross: { origin: LayoutPageElement; left: number; top: number; width: number; height: number; crossPage: CrossPageDescriptor },
  ): void {
    const zIndex = Math.max(1, this._getNextZIndex(cross.origin));
    const element = this._createElement(
      mode,
      cross.origin,
      cross.left,
      cross.top,
      cross.width,
      cross.height,
      zIndex,
      cross.crossPage,
    );
    (this._document as unknown as { layout?: () => void }).layout?.();
    this._cleanup();
    const manager = this._manager;
    manager._dispatchInsert({
      type: mode.type,
      position: mode.position,
      element,
      container: cross.origin,
      left: cross.left,
      top: cross.top,
      width: cross.width,
      height: cross.height,
      zIndex,
      canceled: false,
    });
    manager._dispatchLayoutAdd({ element, container: cross.origin, source: 'insert' });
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

      if (rootFrame && !rootFrame.lock) return rootFrame;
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
      el => el instanceof LayoutFrameElement && !el.lock && !el.items.some(i => i.type !== 'frame') && el.contentType !== 'table',
    );
    if (!hasValidFrameCandidate) {
      const allFramees = scope.querySelectorAll<LayoutFrameElement>('x-layout-frame');
      for (const frame of allFramees) {
        if (candidates.has(frame)) continue; // 이미 hit test에서 처리됨
        if (frame.lock) continue;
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
      if (rootFrame && !rootFrame.lock) {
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
    const rect = container.getBoundingClientRect();
    const manager = this._manager;

    let containerPaddingLeft = 0;
    let containerPaddingTop = 0;

    if (container instanceof LayoutFrameElement) {
      containerPaddingLeft = container.paddingLeft ?? 0;
      containerPaddingTop = container.paddingTop ?? 0;
    }

    const leftMm = manager.screenPxToMm(clientX - rect.left) - containerPaddingLeft;
    const topMm = manager.screenPxToMm(clientY - rect.top) - containerPaddingTop;

    return { left: leftMm, top: topMm };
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

  /** 삽입할 DOM 요소를 생성한다. */
  private _createElement(mode: InsertMode, container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement, left: number, top: number, width: number, height: number, zIndex: number, crossPage?: CrossPageDescriptor): HTMLElement {
    const frameData: FrameData = {
      type: 'frame',
      left,
      top,
      width,
      height,
      position: mode.position,
      zIndex,
      ...(crossPage !== undefined ? { crossPage } : {}),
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
      frameData.children = this._createTableData(rows, cols, fillCells);
    }

    const frameEl = container.appendChildData(frameData);

    return frameEl;
  }

  private _createTableData(rows: number, cols: number, fillCells: boolean): TableData {
    const children: TableRowData[] = [];
    for (let r = 0; r < rows; r++) {
      const cells: TableCellData[] = [];
      for (let c = 0; c < cols; c++) {
        cells.push({
          type: 'td',
          children: fillCells
            ? [{
                type: 'frame',
                left: 0, top: 0,
                width: 1, height: 1,
                position: 'static',
                zIndex: 1,
                children: { type: 'text-frame', content: '' },
              }]
            : [],
        });
      }
      children.push({ type: 'tr', height: 5, children: cells });
    }
    return { type: 'table', children };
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
  private _getRowBounds(dragPage: LayoutPageElement): { left: number; top: number; right: number; bottom: number } {
    const pages = Array.from(this._document.querySelectorAll<LayoutPageElement>('x-layout-page'));
    const dragTop = dragPage.getBoundingClientRect().top;
    const rowPages = pages.filter((p) => Math.abs(p.getBoundingClientRect().top - dragTop) < 1);
    if (rowPages.length === 0) {
      const r = dragPage.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    }
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const p of rowPages) {
      const r = p.getBoundingClientRect();
      left = Math.min(left, r.left);
      top = Math.min(top, r.top);
      right = Math.max(right, r.right);
      bottom = Math.max(bottom, r.bottom);
    }
    return { left, top, right, bottom };
  }

  /**
   * 걸침 미리보기를 소유 면 좌측 단 경계 ~ 끝 면 우측 단 경계로 스냅한다 (§10.1).
   *
   * 상/하는 소유 면 라인 스냅이며, 가로 드래그(height≈0)도 최소 1라인으로
   * 스냅한다 — `_finishInsert`의 `height <= 1` 조기 종료 함정 방지.
   *
   * @param leftPx - 미리보기 좌측 (px)
   * @param topPx - 미리보기 상단 (px)
   * @param widthPx - 미리보기 폭 (px)
   * @param heightPx - 미리보기 높이 (px)
   * @returns 스냅된 미리보기 사각형 (px)
   * @throws 없음
   *
   * @example
   * ```ts
   * this._snapCrossPreview(100, 200, 500, 0);
   * ```
   */
  private _snapCrossPreview(leftPx: number, topPx: number, widthPx: number, heightPx: number): { left: number; top: number; width: number; height: number } {
    const manager = this._manager;
    const rightPx = leftPx + widthPx;
    const bottomPx = topPx + heightPx;
    const pages = Array.from(this._document.querySelectorAll<LayoutPageElement>('x-layout-page'));
    const rowPages = pages
      .filter((p) => {
        const r = p.getBoundingClientRect();
        return r.bottom >= topPx && r.top <= bottomPx;
      })
      .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    const fallback = { left: leftPx, top: topPx, width: widthPx, height: Math.max(1, heightPx) };
    if (rowPages.length === 0) return fallback;

    const pageAt = (x: number): LayoutPageElement | null => {
      for (const p of rowPages) {
        const r = p.getBoundingClientRect();
        if (x >= r.left && x <= r.right) return p;
      }
      return null;
    };
    const origin = pageAt(leftPx) ?? rowPages[0]!;
    const terminal = pageAt(rightPx) ?? rowPages[rowPages.length - 1]!;
    const originModel = origin.model;
    const terminalModel = terminal.model;
    if (!originModel || !terminalModel) return fallback;

    const ppm = manager.pageEl.ppm * manager.scale;
    const originRect = origin.getBoundingClientRect();
    const terminalRect = terminal.getBoundingClientRect();
    const originLeftMm = manager.screenPxToMm(leftPx - originRect.left);
    const originTopMm = manager.screenPxToMm(topPx - originRect.top);
    const originSnap = snapMmToGrid(originModel, originLeftMm, originTopMm);
    const leftCol = Math.max(0, Math.min(originModel.columnCount - 1, originSnap.column));
    const snapLeftPx = originRect.left + originModel.columnCoords[leftCol]!.x1 * ppm;
    const rightCol = Math.max(
      0,
      Math.min(
        terminalModel.columnCount - 1,
        snapMmToGrid(
          terminalModel,
          manager.screenPxToMm(rightPx - terminalRect.left),
          manager.screenPxToMm(topPx - terminalRect.top),
        ).column,
      ),
    );
    const snapRightPx = terminalRect.left + terminalModel.columnCoords[rightCol]!.x2 * ppm;
    const lineHeight = originModel.lineHeight;
    const topLine = Math.max(0, originSnap.line);
    const editAreaTopPx = originRect.top + (originModel.columnCoords[0]?.y1 ?? 0) * ppm;
    const lines = Math.max(1, Math.round(manager.screenPxToMm(heightPx) / lineHeight));
    return {
      left: snapLeftPx,
      top: editAreaTopPx + topLine * lineHeight * ppm,
      width: Math.max(1, snapRightPx - snapLeftPx),
      height: lines * lineHeight * ppm,
    };
  }

  private _updatePreview(startX: number, startY: number, currentX: number, currentY: number): { left: number; top: number; width: number; height: number } | null {
    if (!this._previewEl) return null;

    const dragPage = this._dragPage;
    const bounds = dragPage
      ? this._getRowBounds(dragPage)
      : (() => {
          const r = this._getRootContainer().getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        })();
    const cx = Math.max(bounds.left, Math.min(currentX, bounds.right));
    const cy = Math.max(bounds.top, Math.min(currentY, bounds.bottom));
    const sx = Math.max(bounds.left, Math.min(startX, bounds.right));
    const sy = Math.max(bounds.top, Math.min(startY, bounds.bottom));

    const left = Math.min(sx, cx);
    const top = Math.min(sy, cy);
    const width = Math.abs(cx - sx);
    const height = Math.abs(cy - sy);

    if (width <= 1 && height <= 1) {
      this._previewEl.style.display = 'none';
      return null;
    }

    let rect: { left: number; top: number; width: number; height: number };
    const dragPageRect = dragPage ? dragPage.getBoundingClientRect() : null;
    const isCross = dragPageRect !== null
      && (Math.min(sx, cx) < dragPageRect.left - 1 || Math.max(sx, cx) > dragPageRect.right + 1);
    if (this._mode?.position === 'static' && !isCross) {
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
    } else if (isCross) {
      rect = this._snapCrossPreview(left, top, width, height);
    } else {
      rect = { left, top, width, height };
    }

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
      return { left: leftPx, top: topPx, width: widthPx, height: widthPx };
    }

    const manager = this._manager;
    const { columnCoords, lineHeight, columnCount } = model;

    const rect = container.getBoundingClientRect();
    let containerPaddingLeft = 0;
    let containerPaddingTop = 0;
    if (container instanceof LayoutFrameElement) {
      containerPaddingLeft = container.paddingLeft ?? 0;
      containerPaddingTop = container.paddingTop ?? 0;
    }

    const screenPpm = manager.pageEl.ppm * manager.scale;
    const editAreaTopMm = columnCoords[0]?.y1 ?? 0;

    const leftMm = Math.max(0, manager.screenPxToMm(leftPx - rect.left) - containerPaddingLeft);
    const topMm = Math.max(0, manager.screenPxToMm(topPx - rect.top) - containerPaddingTop);
    const widthMm = manager.screenPxToMm(widthPx);
    const heightMm = manager.screenPxToMm(heightPx);

    const { column: nearestColumn, line: nearestLine } = snapMmToGrid(model, leftMm, topMm);
    const widthCols = Math.max(1, Math.min(mmToColumns(model, widthMm), columnCount));
    const heightLines = Math.max(1, Math.round(heightMm / lineHeight));

    const containerLineCount = lineHeight > 0
      ? Math.floor(Math.round((model.editableHeight / lineHeight) * 1e6) / 1e6) + 1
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

  /** 이벤트 리스너와 미리보기를 정리한다. */
  private _cleanup(): void {
    this._isDragging = false;
    this._dragPage = null;
    this._lastPreviewRect = null;
    this._clearInsertHighlight();
    this._removePreview();
    document.removeEventListener('mousemove', this._boundOnMouseMove);
    document.removeEventListener('mouseup', this._boundOnMouseUp);
    document.removeEventListener('keydown', this._boundOnKeyDown);
  }

  /** 컨트롤러를 완전히 파괴한다. 삽입 모드 해제 시 호출된다. */
  destroy(): void {
    this.setMode(null);
  }
}