/**
 * 스레드 연결선 기하 유틸 (P3 — DOM-free 순수 함수).
 *
 * 연결선 오버레이는 페이지 로컬 px 공간에서 선을 그린다. 프레임이 다른 면에
 * 있을 때(크로스페이지)는 이 면의 가장자리까지 스텁을 그리므로, 앵커에서
 * 대상 방향으로 연장한 직선이 페이지 사각형과 만나는 점이 필요하다.
 *
 * @file src/utils/thread-connector.ts
 */

/** 2D 점 (페이지 로컬 px). */
export interface ConnectorPoint {
  x: number;
  y: number;
}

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
