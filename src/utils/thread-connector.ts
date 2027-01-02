/**
 * 스레드 연결선 기하 유틸 (P3 — DOM-free 순수 함수).
 *
 * 연결선 오버레이는 페이지 로컬 px 공간에서 선을 그린다. 프레임이 다른 면에
 * 있을 때(크로스페이지)는 이 면의 가장자리까지 스텁을 그리므로, 앵커에서
 * 대상 방향으로 연장한 직선이 페이지 사각형과 만나는 점이 필요하다.
 *
 * @file src/utils/thread-connector.ts
 */

import { Z_INDEX_THREAD_CONNECTOR } from "@/constants";

/** 2D 점 (페이지 로컬 px). */
export type ConnectorPoint = {
  x: number;
  y: number;
};

/**
 * 광선(anchor + t·direction)과 페이지 사각형 `[0,width]×[0,height]`의 교점을
 * 구한다. 가장 가까운 양의 t 교점을 반환한다.
 *
 * @param anchor - 시작점 (페이지 로컬 px)
 * @param direction - 방향 벡터 (정규화 불필요 — 크기 무관)
 * @param width - 페이지 폭 (px)
 * @param height - 페이지 높이 (px)
 * @returns 가장자리 교점. 교점이 없거나(영벡터/역방향) 사각형 밖이면 null
 * @throws 없음
 *
 * @example
 * ```ts
 * edgeIntersection({ x: 50, y: 50 }, { x: 1, y: 0 }, 100, 200);
 * // → { x: 100, y: 50 }  (우측 가장자리)
 * ```
 */
export function edgeIntersection(
  anchor: ConnectorPoint,
  direction: ConnectorPoint,
  width: number,
  height: number,
): ConnectorPoint | null {
  const { x: dx, y: dy } = direction;
  if (dx === 0 && dy === 0) return null;

  let t = Number.POSITIVE_INFINITY;
  if (dx > 0) t = Math.min(t, (width - anchor.x) / dx);
  else if (dx < 0) t = Math.min(t, -anchor.x / dx);
  if (dy > 0) t = Math.min(t, (height - anchor.y) / dy);
  else if (dy < 0) t = Math.min(t, -anchor.y / dy);

  if (!Number.isFinite(t) || t <= 0) return null;
  return { x: anchor.x + dx * t, y: anchor.y + dy * t };
}

/**
 * 화살표 삼각형의 꼭짓점 3개를 만든다 (도착점 + 뒤쪽 두 점).
 *
 * @param from - 선 시작점 (방향 계산용)
 * @param to - 화살표 도착점
 * @param size - 화살표 길이 (px)
 * @returns `[도착점, 좌측 뒤점, 우측 뒤점]`
 * @throws 없음
 *
 * @example
 * ```ts
 * const [tip, a, b] = arrowPoints({ x: 0, y: 0 }, { x: 10, y: 0 }, 7);
 * // tip={10,0}, a≈{3.2,-3.2}, b≈{3.2,3.2}
 * ```
 */
export function arrowPoints(from: ConnectorPoint, to: ConnectorPoint, size = 7): [ConnectorPoint, ConnectorPoint, ConnectorPoint] {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const spread = Math.PI / 7;
  return [
    { x: to.x, y: to.y },
    { x: to.x - size * Math.cos(angle - spread), y: to.y - size * Math.sin(angle - spread) },
    { x: to.x - size * Math.cos(angle + spread), y: to.y - size * Math.sin(angle + spread) },
  ];
}

export type ThreadConnectorSource = {
  getSelectedThreadFrameId: () => string | null;
  getStories: () => ReadonlyArray<{ textFrameIds?: readonly string[] }>;
  getSelectedTableThreadFrameId: () => string | null;
  getTableStories: () => ReadonlyArray<{ frameIds: readonly string[] }>;
};

export type ResolvedThreadConnectorChain<TFrame extends Element> = {
  activeSelectedId: string;
  ids: readonly string[];
  resolveContainerFrame: (id: string) => TFrame | null;
};

/**
 * 현재 선택/포커스된 텍스트 스레드 또는 표 스레드 체인을 해석해
 * 연결선 대상 ID 목록과 컨테이너 프레임 조회 함수를 반환한다.
 */
export const resolveThreadConnectorChain = <TFrame extends Element>(
  manager: ThreadConnectorSource,
  ownerDocument: Document,
  resolveTextFrameContainer: (textFrameId: string) => TFrame | null,
): ResolvedThreadConnectorChain<TFrame> | null => {
  const selectedFrameId = manager.getSelectedThreadFrameId();
  const textStory = selectedFrameId !== null
    ? manager.getStories().find((s) => (s.textFrameIds ?? []).includes(selectedFrameId))
    : undefined;

  if (textStory && (textStory.textFrameIds?.length ?? 0) >= 2 && selectedFrameId !== null) {
    return {
      activeSelectedId: selectedFrameId,
      ids: textStory.textFrameIds ?? [],
      resolveContainerFrame: resolveTextFrameContainer,
    };
  }

  const selectedTableFrameId = manager.getSelectedTableThreadFrameId();
  const tableStory = selectedTableFrameId !== null
    ? manager.getTableStories().find((s) => s.frameIds.includes(selectedTableFrameId))
    : undefined;

  if (tableStory && tableStory.frameIds.length >= 2 && selectedTableFrameId !== null) {
    return {
      activeSelectedId: selectedTableFrameId,
      ids: tableStory.frameIds,
      resolveContainerFrame: (id: string): TFrame | null => {
        const el = ownerDocument.getElementById(id);
        return el !== null && el.localName === 'x-layout-frame' ? (el as unknown as TFrame) : null;
      },
    };
  }

  return null;
};

/** 스레드 연결선 SVG 네임스페이스. */
const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * 스레드 연결선 오버레이 SVG를 확보한다.
 *
 * 페이지 레이어(`pageLayer: true`)는 `width`/`height` 속성을 설정하고,
 * 문서 레이어(`false`)는 style `width/height: 100%`만 사용한다. 두 레이어는
 * class·aria·z-index·pointer-events가 동일하다.
 *
 * @param existing - 기존 오버레이 SVG (연결 상태면 재사용)
 * @param shadowRoot - 오버레이를 부착할 섀도 루트
 * @param pageLayer - 페이지 레이어 여부 (width/height 속성 설정)
 * @returns 오버레이 SVG
 * @throws 없음
 */
export const ensureThreadConnectorLayer = (
  existing: SVGSVGElement | null,
  shadowRoot: ShadowRoot,
  pageLayer: boolean,
): SVGSVGElement => {
  if (existing !== null && existing.isConnected) {
    return existing;
  }
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.classList.add('thread-connector-layer');
  svg.setAttribute('aria-hidden', 'true');
  if (pageLayer) {
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');
  }
  svg.style.cssText = [
    'position: absolute',
    'left: 0',
    'top: 0',
    'width: 100%',
    'height: 100%',
    'overflow: visible',
    'pointer-events: none',
    `z-index: ${Z_INDEX_THREAD_CONNECTOR}`,
    'display: block',
  ].join(';');
  shadowRoot.appendChild(svg);
  return svg;
};

/**
 * 문단 id의 소유 프레임 요소를 찾는다 (마운트된 경우만).
 *
 * @param ownerDocument - 조회 문서
 * @param textFrameId - 단락 id
 * @returns 컨테이너 프레임 요소. parked/미발견이면 null
 * @throws 없음
 */
export const findThreadFrameElement = (
  ownerDocument: Document,
  textFrameId: string,
): Element | null => {
  const para = ownerDocument.getElementById(textFrameId);
  const parent = para?.parentElement ?? null;
  return parent !== null && parent.localName === 'x-layout-frame' ? parent : null;
};

/**
 * 요소가 속한 페이지 요소를 찾는다 (조상 순회).
 *
 * @param el - 대상 요소
 * @returns 페이지 요소. 없으면 null
 * @throws 없음
 */
export const findThreadPageOf = (el: Element): Element | null => {
  let node: Element | null = el;
  while (node) {
    if (node.localName === 'x-layout-page') return node;
    node = node.parentElement;
  }
  return null;
};

/**
 * 연결선 세그먼트(선 + 도착 화살표)를 오버레이에 그린다.
 *
 * @param layer - 오버레이 SVG
 * @param from - 시작점 (로컬 px)
 * @param to - 도착점 (로컬 px)
 * @returns 없음
 * @throws 없음
 */
export const drawThreadConnectorSegment = (
  layer: SVGSVGElement,
  from: ConnectorPoint,
  to: ConnectorPoint,
): void => {
  const line = document.createElementNS(SVG_NS, 'line');
  line.setAttribute('x1', from.x.toFixed(2));
  line.setAttribute('y1', from.y.toFixed(2));
  line.setAttribute('x2', to.x.toFixed(2));
  line.setAttribute('y2', to.y.toFixed(2));
  line.setAttribute('stroke', '#4a90d9');
  line.setAttribute('stroke-width', '1.5');
  line.setAttribute('data-thread-connector', '');
  layer.appendChild(line);

  const polygon = document.createElementNS(SVG_NS, 'polygon');
  const points = arrowPoints(from, to).map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
  polygon.setAttribute('points', points);
  polygon.setAttribute('fill', '#4a90d9');
  polygon.setAttribute('data-thread-connector', '');
  layer.appendChild(polygon);
};

/**
 * 프레임 자신 또는 조상 프레임이 숨김(`visible === false`)인지 판정한다.
 * 숨김 프레임은 `getBoundingClientRect()`가 0이 되어 연결선이 원점으로 뻗으므로 필터링한다.
 *
 * @param frame - 판정 대상 프레임 요소
 * @returns 숨김이면 `true`
 * @throws 없음
 */
export function isThreadFrameHidden(frame: Element): boolean {
  let current: Element | null = frame;
  while (current) {
    if (
      current.localName === 'x-layout-frame' &&
      (current as Element & { visible?: boolean }).visible === false
    ) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}
