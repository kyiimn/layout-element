import type { GridCalculatorEngine } from "@/engine/grid-calculator-engine";
import {
  anchorDelta,
  composeTransform,
  degToRad,
  rotatedAabb,
  rotationAboutCenterTransform,
  translationTransform,
} from "@/engine/affine-transform";
import type { PageGuide } from "@/types";

/** 절대 좌표 스냅 기본 화면 임계값 (px). `screenPxToMm()`로 mm 변환해 사용한다. */
export const SNAP_THRESHOLD_PX = 10;

/** 다중 매칭 시각화 판정 허용 오차 (mm). */
const SNAP_MATCH_EPSILON_MM = 1e-4;

/** 동일 좌표 중복/유사 라인 판정 허용 오차 (mm). */
const COORD_EPSILON_MM = 1e-3;

/** 스냅 후보 우선순위 (동거리 tie-break: guide > smart > grid). */
export const SNAP_PRIORITY_GUIDE = 3;
export const SNAP_PRIORITY_SMART = 2;
export const SNAP_PRIORITY_GRID = 1;

/** 스냅 후보 출처 구분. */
export type SnapSource =
  | 'grid'
  | 'guide'
  | 'sibling'
  | 'page-center'
  | 'margin-center';

/** 단일 축 스냅 후보 라인. */
export type SnapLineCandidate = {
  /** 스냅 기준 좌표 (컨테이너 로컬 mm) */
  valueMm: number;
  source: SnapSource;
  /** 스마트 가이드 선분 시각화용 교차축 시작 (페이지 로컬 mm) */
  segmentStartMm?: number;
  /** 스마트 가이드 선분 시각화용 교차축 끝 (페이지 로컬 mm) */
  segmentEndMm?: number;
  /** 동일 거리 tie-break 우선순위: guide(3) > sibling/center(2) > grid(1) */
  priority: number;
};

/** X/Y 양축 스냅 후보 집합. */
export type SnapCandidateSet = {
  x: SnapLineCandidate[];
  y: SnapLineCandidate[];
};

/** 페이지 오버레이에 렌더링할 활성 스마트 가이드 선분. */
export type ActiveSmartGuide = {
  axis: 'x' | 'y';
  /** 페이지 로컬 mm (LayoutPageElement SVG 오버레이 렌더링 좌표) */
  posMm: number;
  /** 선분 시작 (페이지 로컬 mm) */
  startMm: number;
  /** 선분 끝 (페이지 로컬 mm) */
  endMm: number;
  source: Exclude<SnapSource, 'grid'>;
};

/** mm 단위 사각형. */
export type SnapRectMm = {
  left: number;
  top: number;
  width: number;
  height: number;
};

/** 리사이즈 핸들 8방향. */
export type SnapResizeHandle =
  | 'top'
  | 'bottom'
  | 'left'
  | 'right'
  | 'nw'
  | 'ne'
  | 'sw'
  | 'se';

/** 스냅 후보 수집용 형제 프레임 사각형 (부모 로컬 mm). */
export type SnapSiblingRect = {
  id?: string;
  visible?: boolean;
  left: number;
  top: number;
  width: number;
  height: number;
};

/** 스냅 후보 수집용 페이지 기하/가이드 정보 (페이지 trim (0,0) 기준 mm). */
export type SnapPageInfo = {
  width: number;
  height: number;
  paddingLeft: number;
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  guides?: ReadonlyArray<PageGuide>;
};

/** 부모 컨테이너의 페이지 내 오프셋 (컨테이너 내부 자식이 페이지 가이드/중앙을 소비할 때 사용). */
export type SnapParentOffset = {
  left: number;
  top: number;
  rotated?: boolean;
};

/** 후보 수집 파라미터. */
export type CollectSnapCandidatesParams = {
  parentModel: GridCalculatorEngine | null;
  pageInfo?: SnapPageInfo | null;
  parentOffsetInPage?: SnapParentOffset;
  siblings?: ReadonlyArray<SnapSiblingRect>;
  excludeIds?: ReadonlySet<string>;
  smartGuidesEnabled?: boolean;
  guidesVisible?: boolean;
};

/** 이동 스냅 결과. */
export type SnapMoveResult = {
  left: number;
  top: number;
  activeGuides: ActiveSmartGuide[];
};

/** 리사이즈 스냅 옵션. */
export type SnapResizeOptions = {
  aspectRatio?: number;
  minWidth?: number;
  minHeight?: number;
  maxLeft?: number;
  maxTop?: number;
  maxRight?: number;
  maxBottom?: number;
  parentOffsetInPage?: SnapParentOffset;
};

/** 리사이즈 스냅 결과. */
export type SnapResizeResult = {
  left: number;
  top: number;
  width: number;
  height: number;
  activeGuides: ActiveSmartGuide[];
};

/** 절대 그리기 스냅 결과 (시작점). */
export type SnapInsertPointResult = {
  x: number;
  y: number;
  activeGuides: ActiveSmartGuide[];
};

/** 절대 그리기 스냅 결과 (드래그 사각형). */
export type SnapInsertRectResult = {
  left: number;
  top: number;
  width: number;
  height: number;
  activeGuides: ActiveSmartGuide[];
};

type BestMatch = {
  dist: number;
  priority: number;
  targetDelta: number;
};

const pickBestCandidate = (
  targets: ReadonlyArray<number>,
  candidates: ReadonlyArray<SnapLineCandidate>,
  thresholdMm: number,
): BestMatch | null => {
  let best: BestMatch | null = null;
  for (const target of targets) {
    for (const candidate of candidates) {
      const dist = Math.abs(target - candidate.valueMm);
      if (dist > thresholdMm) continue;
      if (
        best === null
        || dist < best.dist - SNAP_MATCH_EPSILON_MM
        || (Math.abs(dist - best.dist) <= SNAP_MATCH_EPSILON_MM && candidate.priority > best.priority)
      ) {
        best = {
          dist,
          priority: candidate.priority,
          targetDelta: candidate.valueMm - target,
        };
      }
    }
  }
  return best;
};

const collectActiveGuidesForRect = (
  rectPageMm: SnapRectMm,
  candidates: SnapCandidateSet,
  offsetLeft: number,
  offsetTop: number,
): ActiveSmartGuide[] => {
  const active: ActiveSmartGuide[] = [];
  const seen = new Set<string>();

  const xTargets = [
    rectPageMm.left - offsetLeft,
    rectPageMm.left - offsetLeft + rectPageMm.width / 2,
    rectPageMm.left - offsetLeft + rectPageMm.width,
  ];
  const yTargets = [
    rectPageMm.top - offsetTop,
    rectPageMm.top - offsetTop + rectPageMm.height / 2,
    rectPageMm.top - offsetTop + rectPageMm.height,
  ];

  const appendMatches = (
    axis: 'x' | 'y',
    targets: ReadonlyArray<number>,
    axisCandidates: ReadonlyArray<SnapLineCandidate>,
    axisOffset: number,
    crossMin: number,
    crossMax: number,
  ): void => {
    for (const candidate of axisCandidates) {
      if (candidate.source === 'grid') continue;
      const matched = targets.some(
        (t) => Math.abs(t - candidate.valueMm) < SNAP_MATCH_EPSILON_MM,
      );
      if (!matched) continue;

      const posMm = candidate.valueMm + axisOffset;
      const startMm = candidate.segmentStartMm !== undefined
        ? Math.min(candidate.segmentStartMm, crossMin)
        : crossMin;
      const endMm = candidate.segmentEndMm !== undefined
        ? Math.max(candidate.segmentEndMm, crossMax)
        : crossMax;

      const key = `${axis}:${candidate.source}:${posMm.toFixed(4)}:${startMm.toFixed(4)}:${endMm.toFixed(4)}`;
      if (seen.has(key)) continue;
      seen.add(key);

      active.push({
        axis,
        posMm,
        startMm,
        endMm,
        source: candidate.source,
      });
    }
  };

  appendMatches(
    'x',
    xTargets,
    candidates.x,
    offsetLeft,
    rectPageMm.top,
    rectPageMm.top + rectPageMm.height,
  );
  appendMatches(
    'y',
    yTargets,
    candidates.y,
    offsetTop,
    rectPageMm.left,
    rectPageMm.left + rectPageMm.width,
  );

  return active;
};

/**
 * 절대 모드 이동/리사이즈/그리기용 스냅 후보 집합을 수집한다.
 *
 * - `parentModel`이 존재하면 부모 컬럼/라인/콘텐츠 하단(`source: 'grid'`)을 편입한다.
 * - `smartGuidesEnabled !== false`이면 형제 프레임·페이지 중앙·여백 중앙을 편입한다.
 * - `guidesVisible !== false`이고 `smartGuidesEnabled !== false`이면 `pageInfo.guides`를 편입한다.
 */
export const collectAbsoluteSnapCandidates = (
  params: CollectSnapCandidatesParams,
): SnapCandidateSet => {
  const {
    parentModel,
    pageInfo = null,
    parentOffsetInPage = { left: 0, top: 0, rotated: false },
    siblings = [],
    excludeIds,
    smartGuidesEnabled = true,
    guidesVisible = true,
  } = params;

  const x: SnapLineCandidate[] = [];
  const y: SnapLineCandidate[] = [];

  if (parentModel) {
    const { columnCoords, lineHeight } = parentModel;
    const baseY = columnCoords.length > 0 ? columnCoords[0].y1 : 0;

    for (const col of columnCoords) {
      x.push({ valueMm: col.x1, source: 'grid', priority: SNAP_PRIORITY_GRID });
      x.push({ valueMm: col.x2, source: 'grid', priority: SNAP_PRIORITY_GRID });
    }

    const maxLineY = parentModel.contentHeight;
    if (lineHeight > 0 && maxLineY >= baseY) {
      for (let i = 0; ; i++) {
        const lineY = baseY + lineHeight * i;
        if (lineY > maxLineY + COORD_EPSILON_MM) break;
        y.push({ valueMm: lineY, source: 'grid', priority: SNAP_PRIORITY_GRID });
      }
      const lastLineY = baseY + lineHeight * Math.floor((maxLineY - baseY) / lineHeight);
      if (Math.abs(maxLineY - lastLineY) > COORD_EPSILON_MM) {
        y.push({ valueMm: maxLineY, source: 'grid', priority: SNAP_PRIORITY_GRID });
      }
    }
  }

  if (!smartGuidesEnabled) {
    return { x, y };
  }

  const offsetLeft = parentOffsetInPage.left;
  const offsetTop = parentOffsetInPage.top;
  const parentRotated = parentOffsetInPage.rotated === true;

  // 1. 형제 프레임 후보 (비숨김 & 제외 ID 미포함)
  for (const sib of siblings) {
    if (sib.visible === false) continue;
    if (sib.id && excludeIds?.has(sib.id)) continue;

    const sibPageTop = sib.top + offsetTop;
    const sibPageBottom = sibPageTop + sib.height;
    const sibPageLeft = sib.left + offsetLeft;
    const sibPageRight = sibPageLeft + sib.width;

    x.push(
      { valueMm: sib.left, source: 'sibling', segmentStartMm: sibPageTop, segmentEndMm: sibPageBottom, priority: SNAP_PRIORITY_SMART },
      { valueMm: sib.left + sib.width / 2, source: 'sibling', segmentStartMm: sibPageTop, segmentEndMm: sibPageBottom, priority: SNAP_PRIORITY_SMART },
      { valueMm: sib.left + sib.width, source: 'sibling', segmentStartMm: sibPageTop, segmentEndMm: sibPageBottom, priority: SNAP_PRIORITY_SMART },
    );
    y.push(
      { valueMm: sib.top, source: 'sibling', segmentStartMm: sibPageLeft, segmentEndMm: sibPageRight, priority: SNAP_PRIORITY_SMART },
      { valueMm: sib.top + sib.height / 2, source: 'sibling', segmentStartMm: sibPageLeft, segmentEndMm: sibPageRight, priority: SNAP_PRIORITY_SMART },
      { valueMm: sib.top + sib.height, source: 'sibling', segmentStartMm: sibPageLeft, segmentEndMm: sibPageRight, priority: SNAP_PRIORITY_SMART },
    );
  }

  // 2. 페이지 기준 후보 (사용자 가이드선, 페이지 중앙, 여백 중앙) — 부모 회전 시 페이지 축 정렬 제외
  if (pageInfo && !parentRotated) {
    if (guidesVisible && pageInfo.guides && pageInfo.guides.length > 0) {
      for (const guide of pageInfo.guides) {
        if (guide.axis === 'x') {
          x.push({
            valueMm: guide.offsetMm - offsetLeft,
            source: 'guide',
            segmentStartMm: 0,
            segmentEndMm: pageInfo.height,
            priority: SNAP_PRIORITY_GUIDE,
          });
        } else {
          y.push({
            valueMm: guide.offsetMm - offsetTop,
            source: 'guide',
            segmentStartMm: 0,
            segmentEndMm: pageInfo.width,
            priority: SNAP_PRIORITY_GUIDE,
          });
        }
      }
    }

    const pageCenterX = pageInfo.width / 2;
    const pageCenterY = pageInfo.height / 2;
    x.push({
      valueMm: pageCenterX - offsetLeft,
      source: 'page-center',
      segmentStartMm: 0,
      segmentEndMm: pageInfo.height,
      priority: SNAP_PRIORITY_SMART,
    });
    y.push({
      valueMm: pageCenterY - offsetTop,
      source: 'page-center',
      segmentStartMm: 0,
      segmentEndMm: pageInfo.width,
      priority: SNAP_PRIORITY_SMART,
    });

    const editableWidth = Math.max(0, pageInfo.width - pageInfo.paddingLeft - pageInfo.paddingRight);
    const editableHeight = Math.max(0, pageInfo.height - pageInfo.paddingTop - pageInfo.paddingBottom);
    const marginCenterX = pageInfo.paddingLeft + editableWidth / 2;
    const marginCenterY = pageInfo.paddingTop + editableHeight / 2;

    if (Math.abs(marginCenterX - pageCenterX) > COORD_EPSILON_MM) {
      x.push({
        valueMm: marginCenterX - offsetLeft,
        source: 'margin-center',
        segmentStartMm: pageInfo.paddingTop,
        segmentEndMm: pageInfo.paddingTop + editableHeight,
        priority: SNAP_PRIORITY_SMART,
      });
    }
    if (Math.abs(marginCenterY - pageCenterY) > COORD_EPSILON_MM) {
      y.push({
        valueMm: marginCenterY - offsetTop,
        source: 'margin-center',
        segmentStartMm: pageInfo.paddingLeft,
        segmentEndMm: pageInfo.paddingLeft + editableWidth,
        priority: SNAP_PRIORITY_SMART,
      });
    }
  }

  return { x, y };
};

/**
 * 절대 모드 프레임 이동 스냅.
 *
 * X/Y 각각 좌·중·우 / 상·중·하 3선을 후보와 비교하여 크기는 유지한 채 `left`/`top`만 보정하고,
 * 보정된 위치에서 정확히 맞물리는 모든 스마트/사용자 가이드를 반환한다.
 */
export const snapAbsoluteMove = (
  rectMm: SnapRectMm,
  candidates: SnapCandidateSet,
  thresholdMm: number,
  parentOffsetInPage: SnapParentOffset = { left: 0, top: 0 },
): SnapMoveResult => {
  const xTargets = [rectMm.left, rectMm.left + rectMm.width / 2, rectMm.left + rectMm.width];
  const yTargets = [rectMm.top, rectMm.top + rectMm.height / 2, rectMm.top + rectMm.height];

  const bestX = pickBestCandidate(xTargets, candidates.x, thresholdMm);
  const bestY = pickBestCandidate(yTargets, candidates.y, thresholdMm);

  const snappedLeft = bestX ? rectMm.left + bestX.targetDelta : rectMm.left;
  const snappedTop = bestY ? rectMm.top + bestY.targetDelta : rectMm.top;

  const snappedPageRect: SnapRectMm = {
    left: snappedLeft + parentOffsetInPage.left,
    top: snappedTop + parentOffsetInPage.top,
    width: rectMm.width,
    height: rectMm.height,
  };

  return {
    left: snappedLeft,
    top: snappedTop,
    activeGuides: collectActiveGuidesForRect(
      snappedPageRect,
      candidates,
      parentOffsetInPage.left,
      parentOffsetInPage.top,
    ),
  };
};

/**
 * 절대 모드 8방향 리사이즈 스냅.
 *
 * - `left` / `right` / `top` / `bottom`: 해당 단일 축의 조작 엣지만 스냅.
 * - `nw` / `ne` / `sw` / `se`:
 *   - 자유 비율: X/Y 조작 엣지를 각각 독립 스냅.
 *   - `aspectRatio > 0` (`Shift` 비례 유지): X/Y 중 더 가까운 1개 축만 스냅하고 다른 축은 비율로 재산출.
 */
export const snapAbsoluteResize = (
  handle: SnapResizeHandle,
  _startRectMm: SnapRectMm,
  currentRectMm: SnapRectMm,
  candidates: SnapCandidateSet,
  thresholdMm: number,
  options: SnapResizeOptions = {},
): SnapResizeResult => {
  const {
    aspectRatio,
    minWidth = 1,
    minHeight = 1,
    maxLeft = -Infinity,
    maxTop = -Infinity,
    maxRight = Infinity,
    maxBottom = Infinity,
    parentOffsetInPage = { left: 0, top: 0 },
  } = options;

  let { left, top, width, height } = currentRectMm;
  const rightEdge = left + width;
  const bottomEdge = top + height;

  const hasX = handle === 'left' || handle === 'right' || handle === 'nw' || handle === 'ne' || handle === 'sw' || handle === 'se';
  const hasY = handle === 'top' || handle === 'bottom' || handle === 'nw' || handle === 'ne' || handle === 'sw' || handle === 'se';
  const isLeftHandle = handle === 'left' || handle === 'nw' || handle === 'sw';
  const isTopHandle = handle === 'top' || handle === 'nw' || handle === 'ne';

  const xEdgeVal = isLeftHandle ? left : rightEdge;
  const yEdgeVal = isTopHandle ? top : bottomEdge;

  const bestX = hasX ? pickBestCandidate([xEdgeVal], candidates.x, thresholdMm) : null;
  const bestY = hasY ? pickBestCandidate([yEdgeVal], candidates.y, thresholdMm) : null;

  const applyXSnap = (delta: number): void => {
    if (isLeftHandle) {
      const snappedLeft = Math.max(maxLeft, Math.min(rightEdge - minWidth, left + delta));
      width = Math.max(minWidth, rightEdge - snappedLeft);
      left = snappedLeft;
    } else {
      const snappedRight = Math.min(maxRight, Math.max(left + minWidth, rightEdge + delta));
      width = Math.max(minWidth, snappedRight - left);
    }
  };

  const applyYSnap = (delta: number): void => {
    if (isTopHandle) {
      const snappedTop = Math.max(maxTop, Math.min(bottomEdge - minHeight, top + delta));
      height = Math.max(minHeight, bottomEdge - snappedTop);
      top = snappedTop;
    } else {
      const snappedBottom = Math.min(maxBottom, Math.max(top + minHeight, bottomEdge + delta));
      height = Math.max(minHeight, snappedBottom - top);
    }
  };

  if (aspectRatio && aspectRatio > 0 && hasX && hasY) {
    const chooseX =
      bestX !== null
      && (bestY === null
        || bestX.dist < bestY.dist - SNAP_MATCH_EPSILON_MM
        || (Math.abs(bestX.dist - bestY.dist) <= SNAP_MATCH_EPSILON_MM && bestX.priority >= bestY.priority));

    if (chooseX && bestX) {
      applyXSnap(bestX.targetDelta);
      const derivedHeight = Math.max(minHeight, width / aspectRatio);
      if (isTopHandle) {
        const clampedTop = Math.max(maxTop, bottomEdge - derivedHeight);
        height = Math.max(minHeight, bottomEdge - clampedTop);
        width = height * aspectRatio;
        top = bottomEdge - height;
        if (isLeftHandle) left = rightEdge - width;
      } else {
        const clampedBottom = Math.min(maxBottom, top + derivedHeight);
        height = Math.max(minHeight, clampedBottom - top);
        width = height * aspectRatio;
        if (isLeftHandle) left = rightEdge - width;
      }
    } else if (bestY) {
      applyYSnap(bestY.targetDelta);
      const derivedWidth = Math.max(minWidth, height * aspectRatio);
      if (isLeftHandle) {
        const clampedLeft = Math.max(maxLeft, rightEdge - derivedWidth);
        width = Math.max(minWidth, rightEdge - clampedLeft);
        height = width / aspectRatio;
        left = rightEdge - width;
        if (isTopHandle) top = bottomEdge - height;
      } else {
        const clampedRight = Math.min(maxRight, left + derivedWidth);
        width = Math.max(minWidth, clampedRight - left);
        height = width / aspectRatio;
        if (isTopHandle) top = bottomEdge - height;
      }
    }
  } else {
    if (bestX) applyXSnap(bestX.targetDelta);
    if (bestY) applyYSnap(bestY.targetDelta);
  }

  const snappedPageRect: SnapRectMm = {
    left: left + parentOffsetInPage.left,
    top: top + parentOffsetInPage.top,
    width,
    height,
  };

  const activeGuides = collectActiveGuidesForRect(
    snappedPageRect,
    candidates,
    parentOffsetInPage.left,
    parentOffsetInPage.top,
  ).filter((g) => {
    // 리사이즈 시에는 조작 중인 축/엣지에 실제로 맞물린 가이드만 표시한다
    if (g.axis === 'x') {
      if (!hasX) return false;
      const edgePage = (isLeftHandle ? left : left + width) + parentOffsetInPage.left;
      return Math.abs(g.posMm - edgePage) < SNAP_MATCH_EPSILON_MM;
    }
    if (!hasY) return false;
    const edgePage = (isTopHandle ? top : top + height) + parentOffsetInPage.top;
    return Math.abs(g.posMm - edgePage) < SNAP_MATCH_EPSILON_MM;
  });

  return { left, top, width, height, activeGuides };
};

/** 회전 리사이즈 AABB 엣지 스냅에 참여하기 위한 최소 감도(|dEdge/dSize|). */
const MIN_ROTATED_SNAP_SENSITIVITY = 0.25;

/** 동시 2축 회전 리사이즈 해의 최소 행렬식 크기. */
const MIN_ROTATED_SOLVE_DET = 0.05;

/**
 * 회전(`rotationDeg !== 0`) 프레임의 절대 모드 8방향 리사이즈 스냅.
 *
 * `anchorDelta` 기반 고정점 불변식 `P(p) = Q_fix + R(θ)·(p − q1)`을 이용해
 * 회전 AABB 4변(`minX, maxX, minY, maxY`)의 정확한 선형 감도 `(∂edge/∂W, ∂edge/∂H)`를 계산하고,
 * 스냅 대상 AABB 엣지가 후보 좌표에 정확히 일치하도록 스켈레톤 `(width, height)` 및
 * 앵커링된 `(left, top)`을 역산한다.
 */
export const snapRotatedAbsoluteResize = (
  handle: SnapResizeHandle,
  rotationDeg: number,
  startRectMm: SnapRectMm,
  currentRectMm: SnapRectMm,
  candidates: SnapCandidateSet,
  thresholdMm: number,
  options: SnapResizeOptions = {},
): SnapResizeResult => {
  if (rotationDeg === 0) {
    return snapAbsoluteResize(handle, startRectMm, currentRectMm, candidates, thresholdMm, options);
  }

  const {
    aspectRatio,
    minWidth = 1,
    minHeight = 1,
    maxLeft = -Infinity,
    maxTop = -Infinity,
    maxRight = Infinity,
    maxBottom = Infinity,
    parentOffsetInPage = { left: 0, top: 0 },
  } = options;

  const hasX = handle === 'left' || handle === 'right' || handle === 'nw' || handle === 'ne' || handle === 'sw' || handle === 'se';
  const hasY = handle === 'top' || handle === 'bottom' || handle === 'nw' || handle === 'ne' || handle === 'sw' || handle === 'se';
  const isLeftHandle = handle === 'left' || handle === 'nw' || handle === 'sw';
  const isTopHandle = handle === 'top' || handle === 'nw' || handle === 'ne';

  const W0 = hasX ? currentRectMm.width : startRectMm.width;
  const H0 = hasY ? currentRectMm.height : startRectMm.height;

  const rad = degToRad(rotationDeg);
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const sx = isLeftHandle ? -1 : 1;
  const sy = isTopHandle ? -1 : 1;
  const vx = { x: sx * cos, y: sx * sin };
  const vy = { x: -sy * sin, y: sy * cos };

  const anchored0 = anchorDelta(
    handle,
    rotationDeg,
    startRectMm.width,
    startRectMm.height,
    startRectMm.left,
    startRectMm.top,
    W0,
    H0,
  );
  const curAabb = rotatedAabb(
    composeTransform(
      translationTransform(anchored0.left, anchored0.top),
      rotationAboutCenterTransform(rotationDeg, W0 / 2, H0 / 2),
    ),
    { absLeft: 0, absTop: 0, absWidth: W0, absHeight: H0 },
  );

  type AabbEdgeSpec = {
    axis: 'x' | 'y';
    pos: number;
    kW: number;
    kH: number;
  };

  const allEdges: AabbEdgeSpec[] = [
    {
      axis: 'x',
      pos: curAabb.absLeft,
      kW: hasX && vx.x < 0 ? vx.x : 0,
      kH: hasY && vy.x < 0 ? vy.x : 0,
    },
    {
      axis: 'x',
      pos: curAabb.absLeft + curAabb.absWidth,
      kW: hasX && vx.x > 0 ? vx.x : 0,
      kH: hasY && vy.x > 0 ? vy.x : 0,
    },
    {
      axis: 'y',
      pos: curAabb.absTop,
      kW: hasX && vx.y < 0 ? vx.y : 0,
      kH: hasY && vy.y < 0 ? vy.y : 0,
    },
    {
      axis: 'y',
      pos: curAabb.absTop + curAabb.absHeight,
      kW: hasX && vx.y > 0 ? vx.y : 0,
      kH: hasY && vy.y > 0 ? vy.y : 0,
    },
  ];

  const maxW = Number.isFinite(maxRight - maxLeft) ? Math.max(minWidth, maxRight - maxLeft) : Infinity;
  const maxH = Number.isFinite(maxBottom - maxTop) ? Math.max(minHeight, maxBottom - maxTop) : Infinity;
  const clampW = (w: number): number => Math.max(minWidth, Math.min(maxW, w));
  const clampH = (h: number): number => Math.max(minHeight, Math.min(maxH, h));

  const isBetterMatch = (
    next: BestMatch,
    prev: BestMatch | null,
  ): boolean => (
    prev === null
    || next.dist < prev.dist - SNAP_MATCH_EPSILON_MM
    || (Math.abs(next.dist - prev.dist) <= SNAP_MATCH_EPSILON_MM && next.priority > prev.priority)
  );

  let width = W0;
  let height = H0;

  if (!hasX || !hasY) {
    // 1축 핸들 (left/right 또는 top/bottom)
    let bestEdge: AabbEdgeSpec | null = null;
    let bestMatch: BestMatch | null = null;
    for (const edge of allEdges) {
      const k = hasX ? edge.kW : edge.kH;
      if (Math.abs(k) < MIN_ROTATED_SNAP_SENSITIVITY) continue;
      const candList = edge.axis === 'x' ? candidates.x : candidates.y;
      const match = pickBestCandidate([edge.pos], candList, thresholdMm);
      if (match && isBetterMatch(match, bestMatch)) {
        bestMatch = match;
        bestEdge = edge;
      }
    }
    if (bestEdge && bestMatch) {
      const k = hasX ? bestEdge.kW : bestEdge.kH;
      const delta = bestMatch.targetDelta / k;
      if (hasX) {
        width = clampW(W0 + delta);
      } else {
        height = clampH(H0 + delta);
      }
    }
  } else if (aspectRatio && aspectRatio > 0) {
    // 코너 핸들 + Shift 비례 유지 (W = aspectRatio * H)
    const ratio = aspectRatio;
    const ratioNorm = Math.hypot(ratio, 1);
    let bestEdge: AabbEdgeSpec | null = null;
    let bestMatch: BestMatch | null = null;
    let bestKR = 0;

    for (const edge of allEdges) {
      const kR = ratio * edge.kW + edge.kH;
      if (Math.abs(kR) / ratioNorm < MIN_ROTATED_SNAP_SENSITIVITY) continue;
      const candList = edge.axis === 'x' ? candidates.x : candidates.y;
      const match = pickBestCandidate([edge.pos], candList, thresholdMm);
      if (match && isBetterMatch(match, bestMatch)) {
        bestMatch = match;
        bestEdge = edge;
        bestKR = kR;
      }
    }

    if (bestEdge && bestMatch) {
      let nextH = (bestMatch.targetDelta + bestEdge.kW * W0 + bestEdge.kH * H0) / bestKR;
      let nextW = ratio * nextH;
      if (nextH < minHeight) {
        nextH = minHeight;
        nextW = ratio * nextH;
      }
      if (nextW < minWidth) {
        nextW = minWidth;
        nextH = nextW / ratio;
      }
      if (nextH > maxH) {
        nextH = maxH;
        nextW = ratio * nextH;
      }
      if (nextW > maxW) {
        nextW = maxW;
        nextH = nextW / ratio;
      }
      width = clampW(nextW);
      height = clampH(nextH);
    }
  } else {
    // 코너 핸들 자유 비율: X/Y 각각 최적 AABB 엣지 후보 선택 후 2×2 선형 연립 또는 1축 최소 노름 투영
    type EdgeMatch = { edge: AabbEdgeSpec; match: BestMatch };
    let bestX: EdgeMatch | null = null;
    let bestY: EdgeMatch | null = null;

    for (const edge of allEdges) {
      if (Math.hypot(edge.kW, edge.kH) < MIN_ROTATED_SNAP_SENSITIVITY) continue;
      const candList = edge.axis === 'x' ? candidates.x : candidates.y;
      const match = pickBestCandidate([edge.pos], candList, thresholdMm);
      if (!match) continue;
      if (edge.axis === 'x') {
        if (isBetterMatch(match, bestX?.match ?? null)) {
          bestX = { edge, match };
        }
      } else if (isBetterMatch(match, bestY?.match ?? null)) {
        bestY = { edge, match };
      }
    }

    let solved = false;
    if (bestX && bestY) {
      const det = bestX.edge.kW * bestY.edge.kH - bestY.edge.kW * bestX.edge.kH;
      if (Math.abs(det) >= MIN_ROTATED_SOLVE_DET) {
        const dW = (bestX.match.targetDelta * bestY.edge.kH - bestY.match.targetDelta * bestX.edge.kH) / det;
        const dH = (bestX.edge.kW * bestY.match.targetDelta - bestY.edge.kW * bestX.match.targetDelta) / det;
        const maxDelta = thresholdMm * 4;
        if (Math.abs(dW) <= maxDelta && Math.abs(dH) <= maxDelta) {
          width = clampW(W0 + dW);
          height = clampH(H0 + dH);
          solved = true;
        }
      }
    }

    if (!solved && (bestX || bestY)) {
      const chosen = bestX && bestY
        ? (isBetterMatch(bestX.match, bestY.match) ? bestX : bestY)
        : (bestX ?? bestY)!;
      const normSq = chosen.edge.kW * chosen.edge.kW + chosen.edge.kH * chosen.edge.kH;
      const dW = (chosen.match.targetDelta * chosen.edge.kW) / normSq;
      const dH = (chosen.match.targetDelta * chosen.edge.kH) / normSq;
      width = clampW(W0 + dW);
      height = clampH(H0 + dH);
    }
  }

  const finalAnchored = anchorDelta(
    handle,
    rotationDeg,
    startRectMm.width,
    startRectMm.height,
    startRectMm.left,
    startRectMm.top,
    width,
    height,
  );
  const finalAabb = rotatedAabb(
    composeTransform(
      translationTransform(finalAnchored.left, finalAnchored.top),
      rotationAboutCenterTransform(rotationDeg, width / 2, height / 2),
    ),
    { absLeft: 0, absTop: 0, absWidth: width, absHeight: height },
  );

  const snappedPageAabb: SnapRectMm = {
    left: finalAabb.absLeft + parentOffsetInPage.left,
    top: finalAabb.absTop + parentOffsetInPage.top,
    width: finalAabb.absWidth,
    height: finalAabb.absHeight,
  };

  const movingXEdgesPage: number[] = [];
  if ((hasX && vx.x < 0) || (hasY && vy.x < 0)) movingXEdgesPage.push(snappedPageAabb.left);
  if ((hasX && vx.x > 0) || (hasY && vy.x > 0)) movingXEdgesPage.push(snappedPageAabb.left + snappedPageAabb.width);

  const movingYEdgesPage: number[] = [];
  if ((hasX && vx.y < 0) || (hasY && vy.y < 0)) movingYEdgesPage.push(snappedPageAabb.top);
  if ((hasX && vx.y > 0) || (hasY && vy.y > 0)) movingYEdgesPage.push(snappedPageAabb.top + snappedPageAabb.height);

  const activeGuides = collectActiveGuidesForRect(
    snappedPageAabb,
    candidates,
    parentOffsetInPage.left,
    parentOffsetInPage.top,
  ).filter((g) => {
    const edges = g.axis === 'x' ? movingXEdgesPage : movingYEdgesPage;
    return edges.some((edgePos) => Math.abs(g.posMm - edgePos) < SNAP_MATCH_EPSILON_MM);
  });

  return {
    left: finalAnchored.left,
    top: finalAnchored.top,
    width,
    height,
    activeGuides,
  };
};

/**
 * 절대 모드 그리기 시작점 스냅 (`mousedown`).
 */
export const snapAbsoluteInsertStart = (
  pointMm: { x: number; y: number },
  candidates: SnapCandidateSet,
  thresholdMm: number,
  parentOffsetInPage: SnapParentOffset = { left: 0, top: 0 },
): SnapInsertPointResult => {
  const bestX = pickBestCandidate([pointMm.x], candidates.x, thresholdMm);
  const bestY = pickBestCandidate([pointMm.y], candidates.y, thresholdMm);

  const x = bestX ? pointMm.x + bestX.targetDelta : pointMm.x;
  const y = bestY ? pointMm.y + bestY.targetDelta : pointMm.y;

  const activeGuides = collectActiveGuidesForRect(
    {
      left: x + parentOffsetInPage.left,
      top: y + parentOffsetInPage.top,
      width: 0,
      height: 0,
    },
    candidates,
    parentOffsetInPage.left,
    parentOffsetInPage.top,
  );

  return { x, y, activeGuides };
};

/**
 * 절대 모드 그리기 드래그 프리뷰/커밋 스냅 (`mousemove` / `mouseup`).
 *
 * 시작점(`anchorMm`)은 고정하고 끝점(`endMm`)을 후보에 스냅해 정규화된 사각형과 활성 가이드를 반환한다.
 */
export const snapAbsoluteInsertDrag = (
  anchorMm: { x: number; y: number },
  endMm: { x: number; y: number },
  candidates: SnapCandidateSet,
  thresholdMm: number,
  parentOffsetInPage: SnapParentOffset = { left: 0, top: 0 },
): SnapInsertRectResult => {
  const bestX = pickBestCandidate([endMm.x], candidates.x, thresholdMm);
  const bestY = pickBestCandidate([endMm.y], candidates.y, thresholdMm);

  const snappedEndX = bestX ? endMm.x + bestX.targetDelta : endMm.x;
  const snappedEndY = bestY ? endMm.y + bestY.targetDelta : endMm.y;

  const left = Math.min(anchorMm.x, snappedEndX);
  const top = Math.min(anchorMm.y, snappedEndY);
  const width = Math.abs(snappedEndX - anchorMm.x);
  const height = Math.abs(snappedEndY - anchorMm.y);

  const activeGuides = collectActiveGuidesForRect(
    {
      left: left + parentOffsetInPage.left,
      top: top + parentOffsetInPage.top,
      width,
      height,
    },
    candidates,
    parentOffsetInPage.left,
    parentOffsetInPage.top,
  );

  return { left, top, width, height, activeGuides };
};

