/**
 * 스레드 포트 드래그 연결 컨트롤러 (P2).
 *
 * 포트(`data-thread-port`)에서 시작하는 드래그/클릭(STICKY)으로 두 프레임을
 * 연결하고, 포트 더블클릭으로 스토리를 분할한다. 프레임 요소에는 리스너를 두지
 * 않고 문서 capture 단계에서 `composedPath()`로 포트를 감지한다 — 리사이즈 핸들·
 * table-resize-handle과 동일한 단일 소유 패턴이다.
 *
 * ## 상태 머신
 * ```
 * idle ──포트 mousedown──▶ pending ──mousemove ≥3px──▶ dragging ──mouseup──▶ 완료
 *                            └──────mouseup(이동 없음)──▶ sticky ──다음 mouseup──▶ 완료
 * ESC / 완료 / 취소 ──▶ idle (프리뷰·하이라이트 제거, 소스 포트 상태 복원)
 * ```
 * - **dragging**: body-fixed 점선 프리뷰(포트 중심 → 커서) + 유효 타겟 하이라이트.
 * - **sticky**: InDesign loaded-cursor 대응 — 클릭 후 다음 클릭(또는 ESC)까지 유지.
 * - **더블클릭**: 첫 클릭이 sticky를 만들 수 있으므로 dblclick에서 sticky를 먼저
 *   취소한 뒤 분할한다 (InDesign "클릭=로드, 더블클릭=해제" 동일 해석).
 *
 * ## 유효 타겟 (v1)
 * - 자기 자신 제외, lock 제외, 직계 자식 단일 `x-layout-text-frame` 프레임.
 * - 대상이 2프레임 이상 스토리에 소속되면 하이라이트하지 않는다 (병합 v1 비지원
 *   — 실제 거절은 `linkTextFrames`의 `target-threaded` 이벤트가 담당).
 * - 대상 콘텐츠 보유는 `linkTextFrames`가 `target-has-content`로 거절한다
 *   (하이라이트 단계에서 plainText 조회 비용을 지불하지 않는다).
 *
 * ## 좌표/수명
 * - 프리뷰는 `position: fixed`(body) — 줌 transform 밖이라 화면 좌표 그대로 사용.
 * - 프레임 밖 드롭(새 프레임 생성)은 P4 — v1은 미배치 드롭을 취소로 처리한다.
 * - 완료 시 `EditManager._suppressLayoutClick()`으로 후속 click이 선택을
 *   해제/변경하지 않게 한다 (드래그/리사이즈/insert 관례).
 *
 * @file src/edit/thread-link-controller.ts
 */

import type { EditManager } from "./edit-manager";
import type { EditManagerHost } from "./edit-manager-host";
import type { LayoutFrameElement } from "@/components/layout/frame.element";
import type { LayoutTextFrameElement } from "@/components/layout/text-frame.element";
import { Z_INDEX_THREAD_DRAG_PREVIEW } from "@/constants";

/** 드래그 임계값 (px) — 프레임 이동/삽입과 동일 관례. */
const DRAG_THRESHOLD = 3;

/** 연결 상태. */
type LinkState = 'idle' | 'pending' | 'dragging' | 'sticky';

/** 포트 종류. */
type PortKind = 'in' | 'out';

/**
 * 포트 드래그 연결 컨트롤러.
 *
 * `EditManager` 생성자에서 상시 부착되며(선택 컨트롤러 직후), `reset()`에서
 * detach, `_updateControllers()`에서 재부착된다.
 */
export class ThreadLinkController {
  private readonly _host: EditManagerHost & HTMLElement;
  private readonly _manager: EditManager;
  private readonly _doc: Document;

  private _attached = false;
  private _state: LinkState = 'idle';
  private _sourceFrame: LayoutFrameElement | null = null;
  private _sourcePort: HTMLElement | null = null;
  private _portKind: PortKind = 'out';
  private _startX = 0;
  private _startY = 0;
  private _currentX = 0;
  private _currentY = 0;
  private _previewEl: HTMLDivElement | null = null;
  private _highlightFrame: LayoutFrameElement | null = null;

  /**
   * @param host - 이 매니저가 관리하는 호스트 요소 (page/document)
   * @param manager - 편집 관리자 (연산·클릭 억제 API 소유)
   */
  constructor(host: EditManagerHost & HTMLElement, manager: EditManager) {
    this._host = host;
    this._manager = manager;
    this._doc = host.ownerDocument;
  }

  /**
   * 포트 mousedown/dblclick 리스너를 호스트 capture 단계에 등록한다 (멱등).
   *
   * @returns 없음
   * @throws 없음
   */
  attach(): void {
    if (this._attached) return;
    this._attached = true;
    this._host.addEventListener('mousedown', this._onMouseDown, true);
    this._host.addEventListener('dblclick', this._onDblClick, true);
  }

  /**
   * 리스너를 제거하고 진행 중 연결을 취소한다 (멱등).
   *
   * @returns 없음
   * @throws 없음
   */
  detach(): void {
    if (!this._attached) return;
    this._attached = false;
    this._host.removeEventListener('mousedown', this._onMouseDown, true);
    this._host.removeEventListener('dblclick', this._onDblClick, true);
    this._cancel();
  }

  /**
   * 포트 mousedown — 연결을 준비하고 드래그/스티키 추적을 시작한다.
   *
   * @param event - mousedown 이벤트
   * @returns 없음
   * @throws 없음
   */
  private _onMouseDown = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    if (this._manager.placeGunActive) return;
    if (this._state !== 'idle') return;

    const port = this._findPort(event);
    if (port === null) return;
    if (port.getAttribute('data-port-kind') === 'in') return;
    const frame = this._frameOfPort(port);
    if (frame === null) return;
    if (this._firstTextFrame(frame) === null && this._firstTable(frame) === null) return;

    event.preventDefault();
    event.stopPropagation();
    this._begin(frame, port, 'out', event.clientX, event.clientY);
  };

  /**
   * 포트 더블클릭 — 스토리 분할 (out-port: 이후 분할).
   *
   * in-port는 "이전 프레임과 연결됨" 지표 전용이라 상호작용하지 않는다.
   *
   * @param event - dblclick 이벤트
   * @returns 없음
   * @throws 없음
   */
  private _onDblClick = (event: MouseEvent): void => {
    const port = this._findPort(event);
    if (port === null) return;
    if (port.getAttribute('data-port-kind') === 'in') return;
    const frame = this._frameOfPort(port);
    if (frame === null) return;
    const textFrame = this._firstTextFrame(frame);
    if (textFrame === null) return;

    event.preventDefault();
    event.stopPropagation();
    this._cancel();
    if (this._manager.splitThread(textFrame, 'after')) {
      this._manager._suppressLayoutClick();
    }
  };

  /**
   * 드래그/스티키 커서 추적 — 임계 도달 시 dragging 전환, 프리뷰·하이라이트 갱신.
   *
   * @param event - mousemove 이벤트
   * @returns 없음
   * @throws 없음
   */
  private _onMouseMove = (event: MouseEvent): void => {
    if (this._state === 'idle') return;
    this._currentX = event.clientX;
    this._currentY = event.clientY;
    if (this._state === 'pending') {
      const dx = this._currentX - this._startX;
      const dy = this._currentY - this._startY;
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      this._state = 'dragging';
    }
    this._updatePreview();
    this._updateHighlight();
  };

  /**
   * mouseup — pending이면 sticky 진입, dragging/sticky면 드롭 커밋.
   *
   * @param event - mouseup 이벤트
   * @returns 없음
   * @throws 없음
   */
  private _onMouseUp = (event: MouseEvent): void => {
    if (this._state === 'pending') {
      this._state = 'sticky';
      this._updatePreview();
      this._updateHighlight();
      return;
    }
    if (this._state === 'dragging') {
      this._commit(event.clientX, event.clientY, true);
      return;
    }
    if (this._state === 'sticky') {
      this._commit(event.clientX, event.clientY, false);
    }
  };

  /**
   * ESC — 진행 중 연결 취소 (텍스트/데이터 무변경).
   *
   * @param event - keydown 이벤트
   * @returns 없음
   * @throws 없음
   */
  private _onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || this._state === 'idle') return;
    event.preventDefault();
    event.stopPropagation();
    this._cancel();
  };

  /**
   * 연결을 시작하고 추적 리스너를 등록한다.
   *
   * @param frame - 소스 컨테이너 프레임
   * @param port - 소스 포트 요소
   * @param kind - 포트 종류 (out=after / in=before)
   * @param clientX - mousedown X
   * @param clientY - mousedown Y
   * @returns 없음
   * @throws 없음
   */
  private _begin(
    frame: LayoutFrameElement,
    port: HTMLElement,
    kind: PortKind,
    clientX: number,
    clientY: number,
  ): void {
    this._state = 'pending';
    this._sourceFrame = frame;
    this._sourcePort = port;
    this._portKind = kind;
    this._startX = clientX;
    this._startY = clientY;
    this._currentX = clientX;
    this._currentY = clientY;
    port.setAttribute('data-port-state', 'source');
    this._setLinkingMode(true);
    this._doc.addEventListener('mousemove', this._onMouseMove, true);
    this._doc.addEventListener('mouseup', this._onMouseUp, true);
    this._doc.addEventListener('keydown', this._onKeyDown, true);
  }

  /**
   * 드롭 지점을 해석해 링크를 커밋하고 상태를 정리한다.
   *
   * @param clientX - 드롭 X
   * @param clientY - 드롭 Y
   * @param allowCreate - 빈 캔버스 드롭에서 새 프레임 생성 허용 (drag만 true — sticky 제외)
   * @returns 없음
   * @throws 없음
   */
  private _commit(clientX: number, clientY: number, allowCreate: boolean): void {
    const target = this._resolveTargetFrame(clientX, clientY);
    const sourceFrame = this._sourceFrame;
    const position = this._portKind === 'out' ? 'after' : 'before';
    this._cancel();
    if (sourceFrame === null) return;

    if (target !== null) {
      if (this._firstTable(sourceFrame) !== null) {
        this._manager.linkTableFrames(sourceFrame, target);
        this._manager._suppressLayoutClick();
        return;
      }
      if (this._firstTextFrame(target) !== null) {
        // 유효·부적격 모두 linkTextFrames를 경유한다 — 부적격(self/locked/
        // target-threaded/target-has-content)은 reject 이벤트를 발화하고, 완료
        // 클릭이 선택을 바꾸지 않도록 무조건 억제한다 (설계 §4.2/§11 D5).
        this._manager.linkTextFrames(sourceFrame, target, { position });
        this._manager._suppressLayoutClick();
        return;
      }
      // 그룹 컨테이너(group-article 등)의 빈 공간이면 생성 경로로 폴스루하고,
      // 이미지/테이블 등 리프 프레임은 드롭 대상이 아니다 — 완료 클릭이 레이아웃
      // 선택을 바꾸지 않도록 억제한다.
      if (!this._isGroupContainer(target)) {
        this._manager._suppressLayoutClick();
        return;
      }
    }

    if (!allowCreate) return;
    // target이 그룹 컨테이너면 그 내부에, null이면 페이지 빈 공간에 생성한다.
    const created = this._manager.createThreadTextFrameAt(
      sourceFrame, clientX, clientY, target ?? undefined,
    );
    if (created === null) return;
    if (this._manager.linkTextFrames(sourceFrame, created, { position })) {
      this._manager._suppressLayoutClick();
    }
  }

  /**
   * 프레임이 스레드 드롭의 "빈 공간 생성" 대상인 그룹 컨테이너인지 판정한다.
   *
   * @param frame - 판정 대상 프레임
   * @returns 그룹 컨테이너면 true (리프·문단 컨테이너 제외)
   * @throws 없음
   */
  private _isGroupContainer(frame: LayoutFrameElement): boolean {
    const role = frame.role;
    if (role === 'group-article' || role === 'group-image') return true;
    const items = (frame as LayoutFrameElement & { items: { localName: string }[] }).items;
    return items.length > 1;
  }

  /**
   * 연결 진행 중 모든 문단 컨테이너 프레임에 `thread-linking` 속성을 토글한다.
   *
   * ON이면 각 프레임의 포트가 표시되어 드롭 대상을 시각적으로 안내하고(상태도
   * 갱신), OFF면 선택 프레임 외에는 포트가 다시 숨겨진다.
   *
   * @param on - 연결 모드 진입(true)/해제(false)
   * @returns 없음
   * @throws 없음
   */
  private _setLinkingMode(on: boolean): void {
    const frames = this._host.querySelectorAll<LayoutFrameElement>('x-layout-frame');
    for (const frame of frames) {
      if (on) {
        frame.setAttribute('thread-linking', '');
        (frame as LayoutFrameElement & { refreshThreadPorts?: () => void }).refreshThreadPorts?.();
      } else {
        frame.removeAttribute('thread-linking');
      }
    }
  }

  /**
   * 진행 중 연결을 취소하고 모든 시각 상태를 원복한다.
   *
   * @returns 없음
   * @throws 없음
   */
  private _cancel(): void {
    this._state = 'idle';
    this._setLinkingMode(false);
    this._doc.removeEventListener('mousemove', this._onMouseMove, true);
    this._doc.removeEventListener('mouseup', this._onMouseUp, true);
    this._doc.removeEventListener('keydown', this._onKeyDown, true);
    this._clearHighlight();
    this._removePreview();
    const sourceFrame = this._sourceFrame;
    const sourcePort = this._sourcePort;
    if (sourcePort !== null && sourcePort.getAttribute('data-port-state') === 'source') {
      sourcePort.setAttribute('data-port-state', 'empty');
    }
    if (sourceFrame !== null) {
      (sourceFrame as LayoutFrameElement & { refreshThreadPorts?: () => void }).refreshThreadPorts?.();
    }
    this._sourceFrame = null;
    this._sourcePort = null;
  }

  /**
   * 이벤트 경로에서 포트 요소를 찾는다 (shadow DOM 관통).
   *
   * @param event - 마우스 이벤트
   * @returns 포트 요소. 없으면 null
   * @throws 없음
   */
  private _findPort(event: MouseEvent): HTMLElement | null {
    for (const el of event.composedPath()) {
      if (el instanceof HTMLElement && el.classList.contains('thread-port')) return el;
    }
    return null;
  }

  /**
   * 포트의 호스트 프레임을 해석한다.
   *
   * @param port - 포트 요소
   * @returns 프레임 요소. shadow host가 프레임이 아니면 null
   * @throws 없음
   */
  private _frameOfPort(port: HTMLElement): LayoutFrameElement | null {
    const root = port.getRootNode();
    if (!(root instanceof ShadowRoot)) return null;
    const host = root.host as Element;
    return host.localName === 'x-layout-frame' ? host as LayoutFrameElement : null;
  }

  /**
   * 프레임의 직계 자식 단일 text-frame을 반환한다 (포트 대상 규칙과 동일).
   *
   * @param frame - 컨테이너 프레임
   * @returns 단락 요소. 직계 자식이 단일 text-frame이 아니면 null
   * @throws 없음
   */
  private _firstTextFrame(frame: LayoutFrameElement): LayoutTextFrameElement | null {
    const items = (frame as LayoutFrameElement & { items: { localName: string }[] }).items;
    if (items.length !== 1) return null;
    const only = items[0]!;
    if (only.localName !== 'x-layout-text-frame') return null;
    return only as LayoutTextFrameElement;
  }

  private _firstTable(frame: LayoutFrameElement): HTMLElement | null {
    const items = (frame as LayoutFrameElement & { items: { localName: string }[] }).items;
    if (items.length !== 1) return null;
    const only = items[0];
    if (!only || only.localName !== 'x-layout-table') return null;
    return only as HTMLElement;
  }

  private _isEmptyFrame(frame: LayoutFrameElement): boolean {
    const items = (frame as LayoutFrameElement & { items: { localName: string }[] }).items;
    return items.length === 0;
  }

  /**
   * 화면 좌표 아래의 가장 안쪽 프레임을 해석한다 (shadow DOM 조상 보정).
   *
   * @param clientX - 화면 X
   * @param clientY - 화면 Y
   * @returns 프레임 요소. 없으면 null
   * @throws 없음
   */
  private _resolveTargetFrame(clientX: number, clientY: number): LayoutFrameElement | null {
    const stack = this._doc.elementsFromPoint(clientX, clientY);
    for (const el of stack) {
      let node: Element | null = el;
      while (node) {
        if (node.localName === 'x-layout-frame') return node as LayoutFrameElement;
        node = node.parentElement;
      }
    }
    return null;
  }

  /**
   * 드롭 후보 유효성 판정 (하이라이트 기준).
   *
   * @param frame - 후보 프레임
   * @returns 유효하면 true
   * @throws 없음
   */
  private _isValidTarget(frame: LayoutFrameElement): boolean {
    if (frame === this._sourceFrame) return false;
    if (this._isLocked(frame)) return false;
    if (this._sourceFrame && this._firstTable(this._sourceFrame) !== null) {
      if (!this._isEmptyFrame(frame)) return false;
      const tState = this._manager.getTableThreadState(frame);
      if (tState !== null) return false;
      return true;
    }
    const textFrame = this._firstTextFrame(frame);
    if (textFrame === null) return false;
    const state = this._manager.getThreadState(textFrame);
    if (state !== null && state.totalFrames > 1) return false;
    if (!this._manager.isThreadFrameEmpty(textFrame)) return false;
    return true;
  }

  /**
   * 프레임 자신 또는 조상 프레임 중 하나라도 lock 또는 숨김이면 true.
   *
   * @param frame - 검사 시작 프레임
   * @returns 잠김/숨김 여부
   * @throws 없음
   */
  private _isLocked(frame: LayoutFrameElement): boolean {
    let node: Element | null = frame;
    while (node) {
      if (node.localName === 'x-layout-frame') {
        const frameNode = node as LayoutFrameElement;
        if (frameNode.lock === true || frameNode.visible === false) return true;
      }
      node = node.parentElement;
    }
    return false;
  }

  /**
   * 프리뷰 연결선을 갱신한다 (소스 포트 중심 → 커서).
   *
   * @returns 없음
   * @throws 없음
   */
  private _updatePreview(): void {
    const port = this._sourcePort;
    if (port === null) return;
    const rect = port.getBoundingClientRect();
    const x1 = rect.left + rect.width / 2;
    const y1 = rect.top + rect.height / 2;
    const x2 = this._currentX;
    const y2 = this._currentY;
    const length = Math.hypot(x2 - x1, y2 - y1);
    const el = this._ensurePreview();
    if (length <= 1) {
      el.style.display = 'none';
      return;
    }
    el.style.display = 'block';
    el.style.width = `${length}px`;
    el.style.transform = `translate(${x1}px, ${y1}px) rotate(${Math.atan2(y2 - y1, x2 - x1)}rad)`;
  }

  /**
   * 프리뷰 연결선 요소를 확보한다 (body-fixed, pointer-events none).
   *
   * @returns 프리뷰 요소
   * @throws 없음
   */
  private _ensurePreview(): HTMLDivElement {
    if (this._previewEl !== null) return this._previewEl;
    const el = this._doc.createElement('div');
    el.classList.add('thread-link-preview');
    el.style.cssText = [
      'position: fixed',
      'left: 0',
      'top: 0',
      'height: 2px',
      'background: #4a90d9',
      'border-radius: 1px',
      'pointer-events: none',
      `z-index: ${Z_INDEX_THREAD_DRAG_PREVIEW}`,
      'transform-origin: 0 0',
      'display: none',
    ].join(';');
    this._doc.body.appendChild(el);
    this._previewEl = el;
    return el;
  }

  /**
   * 프리뷰 연결선을 제거한다.
   *
   * @returns 없음
   * @throws 없음
   */
  private _removePreview(): void {
    this._previewEl?.remove();
    this._previewEl = null;
  }

  /**
   * 커서 아래 유효 타겟 프레임을 하이라이트한다 (`thread-link-target`).
   *
   * @returns 없음
   * @throws 없음
   */
  private _updateHighlight(): void {
    const candidate = this._resolveTargetFrame(this._currentX, this._currentY);
    const next = candidate !== null && this._isValidTarget(candidate) ? candidate : null;
    if (next === this._highlightFrame) return;
    this._clearHighlight();
    this._highlightFrame = next;
    next?.setAttribute('thread-link-target', '');
  }

  /**
   * 타겟 하이라이트를 제거한다.
   *
   * @returns 없음
   * @throws 없음
   */
  private _clearHighlight(): void {
    this._highlightFrame?.removeAttribute('thread-link-target');
    this._highlightFrame = null;
  }
}
