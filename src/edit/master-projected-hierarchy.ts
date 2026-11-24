import type { LayoutFrameElement } from '@/components/layout/frame.element';
import type { LayoutPageElement } from '@/components/layout/page.element';

/**
 * 마스터 투영 프레임 및 조상 계층 조회 결과.
 */
export type ProjectedFrameHierarchy = {
  pageEl: LayoutPageElement;
  pageId: string;
  targetProjected: LayoutFrameElement;
  rootProjected: LayoutFrameElement;
  targetMasterOriginId: string;
  rootMasterOriginId: string;
  allowOverride: boolean;
};

const isLayoutFrame = (el: unknown): el is LayoutFrameElement =>
  el instanceof HTMLElement && el.localName === 'x-layout-frame';

const isLayoutPage = (el: unknown): el is LayoutPageElement =>
  el instanceof HTMLElement && el.localName === 'x-layout-page';

/**
 * 특정 `LayoutFrameElement`로부터 최상위 투영 루트·소속 페이지·Override 허용 여부를 계산한다.
 */
export const resolveProjectedHierarchyFromElement = (
  frame: LayoutFrameElement,
): ProjectedFrameHierarchy | null => {
  if (!frame.hasAttribute('data-master-projected')) return null;

  let cur: HTMLElement | null = frame;
  let rootProjected: LayoutFrameElement = frame;
  let pageEl: LayoutPageElement | null = null;
  let allowOverride = true;

  while (cur) {
    if (isLayoutPage(cur)) {
      pageEl = cur;
      break;
    }
    if (isLayoutFrame(cur) && cur.hasAttribute('data-master-projected')) {
      rootProjected = cur;
      if (
        cur.getAttribute('data-master-allow-override') === 'false'
        || cur.allowMasterOverride === false
      ) {
        allowOverride = false;
      }
    }
    cur = cur.parentElement;
  }

  if (!pageEl?.id) return null;
  const targetMasterOriginId = frame.getAttribute('data-master-origin-id');
  const rootMasterOriginId = rootProjected.getAttribute('data-master-origin-id') ?? targetMasterOriginId;
  if (!targetMasterOriginId || !rootMasterOriginId) return null;

  return {
    pageEl,
    pageId: pageEl.id,
    targetProjected: frame,
    rootProjected,
    targetMasterOriginId,
    rootMasterOriginId,
    allowOverride,
  };
};

/**
 * DOM 이벤트의 `composedPath()`에서 가장 안쪽 투영 프레임을 찾아 계층 정보를 반환한다.
 */
export const resolveProjectedHierarchyFromPath = (
  path: ReadonlyArray<EventTarget>,
): ProjectedFrameHierarchy | null => {
  const projectedFrame = path.find(
    (el): el is LayoutFrameElement =>
      isLayoutFrame(el) && el.hasAttribute('data-master-projected'),
  );
  if (!projectedFrame) return null;
  return resolveProjectedHierarchyFromElement(projectedFrame);
};

/**
 * 투영 프레임 자신 또는 조상 체인 중 `allowMasterOverride === false`가 있는지 판정한다.
 */
export const isProjectedOverrideAllowed = (frame: LayoutFrameElement): boolean => {
  let cur: HTMLElement | null = frame;
  while (cur) {
    if (isLayoutPage(cur)) break;
    if (isLayoutFrame(cur) && cur.hasAttribute('data-master-projected')) {
      if (
        cur.getAttribute('data-master-allow-override') === 'false'
        || cur.allowMasterOverride === false
      ) {
        return false;
      }
    }
    cur = cur.parentElement;
  }
  return true;
};
