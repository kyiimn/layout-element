import { LayoutFrameElement } from "@/components/layout/frame.element";
import { LayoutPageElement } from "@/components/layout/page.element";
import type { LayoutTableCellElement } from "@/components/layout/td.element";
import { isTranslationOnly } from "@/engine/affine-transform";
import type { EditManager } from "./edit-manager";
import {
  SNAP_THRESHOLD_PX,
  collectAbsoluteSnapCandidates,
  snapAbsoluteInsertStart,
  type SnapCandidateSet,
  type SnapPageInfo,
  type SnapParentOffset,
  type SnapSiblingRect,
} from "./snap-engine";

export type ContainerSnapContext = {
  candidates: SnapCandidateSet;
  parentOffsetInPage: SnapParentOffset;
  pageEl: LayoutPageElement | null;
};

/**
 * 문서 호스트(`LayoutDocumentElement` 등) 또는 단일 페이지에서 마운트된 `LayoutPageElement` 목록을 반환한다.
 * Shadow DOM 기반 `items` 게터를 우선 사용하고, 없으면 Light DOM 폴백을 사용한다.
 */
export const getMountedPages = (host: Element | null): LayoutPageElement[] => {
  if (!host) return [];
  if (host instanceof LayoutPageElement) return [host];
  const items = (host as { items?: unknown }).items;
  if (Array.isArray(items)) {
    return items.filter((p): p is LayoutPageElement => p instanceof LayoutPageElement);
  }
  return Array.from(host.querySelectorAll<LayoutPageElement>('x-layout-page'));
};

/**
 * DOM 컨테이너(`LayoutPageElement` / `LayoutFrameElement` / `LayoutTableCellElement`)에서
 * `snap-engine`용 후보 집합과 페이지 오프셋을 수집한다.
 */
export const collectContainerSnapCandidates = (
  container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement,
  manager: EditManager,
  excludeIds?: ReadonlySet<string>,
): ContainerSnapContext => {
  const pageEl = container instanceof LayoutPageElement
    ? container
    : (container.closest('x-layout-page') as LayoutPageElement | null);

  let parentOffsetInPage: SnapParentOffset = { left: 0, top: 0, rotated: false };
  if (container instanceof LayoutFrameElement) {
    const engine = container.engine;
    const rotated = engine ? !isTranslationOnly(engine.absTransform) : false;
    parentOffsetInPage = {
      left: (engine?.absLeft ?? 0) + (container.paddingLeft ?? 0),
      top: (engine?.absTop ?? 0) + (container.paddingTop ?? 0),
      rotated,
    };
  } else if (!(container instanceof LayoutPageElement)) {
    // Table cell 등 비-페이지/비-프레임 컨테이너는 페이지 가이드선 스냅 제외
    parentOffsetInPage = { left: 0, top: 0, rotated: true };
  }

  const siblings: SnapSiblingRect[] = [];
  if (container instanceof LayoutPageElement || container instanceof LayoutFrameElement) {
    for (const sib of container.items) {
      if (!(sib instanceof LayoutFrameElement)) continue;
      if (sib.visible === false) continue;
      if (sib.id && excludeIds?.has(sib.id)) continue;

      if ((sib.rotation ?? 0) !== 0 && sib.engine) {
        const aabb = sib.engine.rotatedAabbOf();
        siblings.push({
          id: sib.id,
          visible: true,
          left: aabb.absLeft - parentOffsetInPage.left,
          top: aabb.absTop - parentOffsetInPage.top,
          width: aabb.absWidth,
          height: aabb.absHeight,
        });
      } else if (sib.position === 'static' && sib.engine) {
        siblings.push({
          id: sib.id,
          visible: true,
          left: sib.engine.absLeft - parentOffsetInPage.left,
          top: sib.engine.absTop - parentOffsetInPage.top,
          width: sib.absWidth,
          height: sib.absHeight,
        });
      } else {
        siblings.push({
          id: sib.id,
          visible: true,
          left: sib.left,
          top: sib.top,
          width: sib.width,
          height: sib.height,
        });
      }
    }
  }

  const pageInfo: SnapPageInfo | null = pageEl
    ? {
        width: pageEl.width,
        height: pageEl.height,
        paddingLeft: pageEl.paddingLeft,
        paddingTop: pageEl.paddingTop,
        paddingRight: pageEl.paddingRight,
        paddingBottom: pageEl.paddingBottom,
        guides: pageEl.guides,
      }
    : null;

  const candidates = collectAbsoluteSnapCandidates({
    parentModel: container.model ?? null,
    pageInfo,
    parentOffsetInPage,
    siblings,
    excludeIds,
    smartGuidesEnabled: manager.smartGuidesEnabled,
    guidesVisible: pageEl?.visibleGuide ?? true,
  });

  return { candidates, parentOffsetInPage, pageEl };
};

/**
 * 사용자 가이드선 드래그용 페이지 스냅 후보 집합을 수집한다 (드래그 중 1회 캐시용).
 */
export const collectPageGuideSnapCandidates = (
  pageEl: LayoutPageElement,
  manager: EditManager,
): SnapCandidateSet => {
  const { candidates } = collectContainerSnapCandidates(pageEl, manager);
  return {
    x: candidates.x.filter((c) => c.source !== 'guide'),
    y: candidates.y.filter((c) => c.source !== 'guide'),
  };
};

/**
 * 사용자 가이드선 드래그 시 단일 축 `offsetMm`을 `snap-engine` 후보(형제 회전 AABB·페이지/여백 중앙·그리드)에 스냅한다.
 */
export const snapPageGuideOffsetMm = (
  pageEl: LayoutPageElement,
  manager: EditManager,
  axis: 'x' | 'y',
  rawMm: number,
  shiftKey: boolean,
  cachedCandidates?: SnapCandidateSet,
): number => {
  if (shiftKey) return Math.round(rawMm);
  if (!manager.snapEnabled) return Math.round(rawMm * 100) / 100;

  const filtered = cachedCandidates ?? collectPageGuideSnapCandidates(pageEl, manager);
  const thresholdMm = manager.screenPxToMm(SNAP_THRESHOLD_PX);
  const snapped = snapAbsoluteInsertStart(
    axis === 'x' ? { x: rawMm, y: 0 } : { x: 0, y: rawMm },
    filtered,
    thresholdMm,
  );
  const value = axis === 'x' ? snapped.x : snapped.y;
  return Math.round(value * 100) / 100;
};
