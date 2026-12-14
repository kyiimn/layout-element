import { anchorDelta, constrainLineEndpointByAngle, endpointsToLineFrameRect } from "@/engine";
import type { GridCalculatorEngine, LineFrameRect, LinePointMm } from "@/engine";
import { LINE_SHIFT_ANGLE_STEP_DEG } from "@/constants";
import { mmToColumns, mmToColumnsCeil } from "@/utils";
import type { ActiveSmartGuide } from "./snap-engine";

/**
 * `LayoutEditController`의 `static`/`absolute` 좌표·스냅 계산을 분리한 순수 전략 모듈.
 *
 * DOM·매니저에 접근하지 않고 단위 변환·클램프·스냅 수학만 수행한다. 컨트롤러는
 * DOM/매니저에서 입력값을 모아 이 함수들에 위임하고, 반환된 `nextLockAxis`/`guides`/
 * `clearGuides`만 상태와 가이드 DOM에 반영한다. 회전 0·스냅 OFF 경로는 기존 계산과
 * byte-identical이다.
 */

export type FramePositionMode = "static" | "absolute";

export type LineEndpointHandle = "start" | "end";

export type ResizeHandle = "top" | "bottom" | "left" | "right" | "nw" | "ne" | "sw" | "se";

export type AnyResizeHandle = ResizeHandle | LineEndpointHandle;

export const isLineEndpointHandle = (handle: AnyResizeHandle): handle is LineEndpointHandle =>
  handle === "start" || handle === "end";

export type LineEndpointComputeInput = {
  handle: LineEndpointHandle;
  /** 드래그 시작 시 고정되는 반대쪽 끝점 (부모 로컬 mm) */
  anchorPoint: LinePointMm;
  /** 현재 포인터 위치 (부모 로컬 mm) */
  pointerPoint: LinePointMm;
  strokeWidthMm: number;
  shiftKey: boolean;
  snapEnabled: boolean;
  thresholdMm: number;
  snapPoint?: (
    point: LinePointMm,
    thresholdMm: number,
  ) => { x: number; y: number; guides: ActiveSmartGuide[] };
};

export type LineEndpointComputeResult = LineFrameRect & {
  /** 제약 및 스냅이 적용된 최종 이동 끝점 (부모 로컬 mm) */
  movedPoint: LinePointMm;
  guides: ActiveSmartGuide[];
};

/**
 * 직선(`shape === 'line'`)의 `start`/`end` 끝점 드래그 기하를 계산한다.
 * - Shift 시 45° 증분 제약 적용
 * - 스냅 활성 시 자유 각도 2D 스냅 / 수평·수직 시 1D 축 스냅 / 대각선 미스냅
 */
export const computeLineEndpointGeometry = (
  input: LineEndpointComputeInput,
): LineEndpointComputeResult => {
  const { handle, anchorPoint, pointerPoint, strokeWidthMm, shiftKey, snapEnabled, thresholdMm, snapPoint } = input;

  let movedPoint: LinePointMm = { x: pointerPoint.x, y: pointerPoint.y };
  let axisKind: "horizontal" | "vertical" | "diagonal" | null = null;

  if (shiftKey) {
    const constrained = constrainLineEndpointByAngle(
      anchorPoint,
      pointerPoint,
      LINE_SHIFT_ANGLE_STEP_DEG,
    );
    movedPoint = constrained.point;
    axisKind = constrained.axisKind;
  }

  let guides: ActiveSmartGuide[] = [];
  if (snapEnabled && snapPoint && axisKind !== "diagonal") {
    const snapped = snapPoint(movedPoint, thresholdMm);
    if (axisKind === null) {
      movedPoint = { x: snapped.x, y: snapped.y };
      guides = snapped.guides;
    } else if (axisKind === "horizontal") {
      movedPoint = { x: snapped.x, y: anchorPoint.y };
      guides = snapped.guides.filter((g) => g.axis === "x");
    } else if (axisKind === "vertical") {
      movedPoint = { x: anchorPoint.x, y: snapped.y };
      guides = snapped.guides.filter((g) => g.axis === "y");
    }
  }

  const start = handle === "start" ? movedPoint : anchorPoint;
  const end = handle === "end" ? movedPoint : anchorPoint;
  const rect = endpointsToLineFrameRect(start, end, strokeWidthMm);
  return { ...rect, movedPoint, guides };
};

export type FrameGeometryRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

/** absolute 이동 스냅 콜백 — 컨트롤러의 `_snapAbsoluteMoveForFrame`을 주입한다. `guides`는 null이면 가이드 미갱신. */
export type SnapMoveFn = (
  left: number,
  top: number,
  width: number,
  height: number,
  thresholdMm: number,
) => { left: number; top: number; guides: ActiveSmartGuide[] | null };

export type MoveComputeInput = {
  position: FramePositionMode;
  isPageChild: boolean;
  startLeft: number;
  startTop: number;
  width: number;
  height: number;
  /** 부모 로컬로 역회전 완료된 마우스 델타 (mm) */
  deltaMmX: number;
  deltaMmY: number;
  shiftKey: boolean;
  lockAxis: "x" | "y" | null;
  snapEnabled: boolean;
  thresholdMm: number;
  parentWidthMm: number;
  parentHeightMm: number;
  overhangW: number;
  overhangH: number;
  parentModel: GridCalculatorEngine | null;
  snapMove?: SnapMoveFn;
};

export type MoveComputeResult = {
  left: number;
  top: number;
  nextLockAxis: "x" | "y" | null;
  guides: ActiveSmartGuide[] | null;
  clearGuides: boolean;
};

/** absolute 리사이즈 스냅 콜백 — 컨트롤러의 `_snapAbsoluteResizeForFrame`을 주입한다. `guides`는 null이면 가이드 미갱신. */
export type SnapResizeFn = (
  handle: ResizeHandle,
  startRect: FrameGeometryRect,
  currentRect: FrameGeometryRect,
  opts: {
    aspectRatio?: number;
    minWidth: number;
    minHeight: number;
    maxLeft: number;
    maxTop: number;
    maxRight: number;
    maxBottom: number;
  },
  thresholdMm: number,
) => FrameGeometryRect & { guides: ActiveSmartGuide[] | null };

export type ResizeComputeInput = {
  position: FramePositionMode;
  handle: ResizeHandle;
  startRect: FrameGeometryRect;
  /** 자기 + 조상 회전 역변환이 적용된 로컬 델타 (mm) */
  deltaMmX: number;
  deltaMmY: number;
  rotationDeg: number;
  shiftKey: boolean;
  snapEnabled: boolean;
  thresholdMm: number;
  childMinRightMm: number;
  childMinBottomMm: number;
  parentWidthMm: number;
  parentHeightMm: number;
  overhangW: number;
  overhangH: number;
  parentModel: GridCalculatorEngine | null;
  snapResize?: SnapResizeFn;
};

export type ResizeComputeResult = FrameGeometryRect & {
  guides: ActiveSmartGuide[] | null;
  clearGuides: boolean;
};

/**
 * Shift 주축(수평/수직) 제한을 해석한다.
 *
 * 축은 첫 유의미 이동(임계 1mm) 시 한 번 결정되어 드래그 종료 시까지 유지된다.
 * `static`/`absolute` 이동 양쪽 분기에 동일하게 적용되던 로직을 단일 함수로 추출했다.
 */
export const resolveAxisLock = (
  deltaMmX: number,
  deltaMmY: number,
  shiftKey: boolean,
  lockAxis: "x" | "y" | null,
): { dxMm: number; dyMm: number; nextLockAxis: "x" | "y" | null } => {
  let dxMm = deltaMmX;
  let dyMm = deltaMmY;
  let nextLockAxis = lockAxis;
  if (shiftKey) {
    if (nextLockAxis === null) {
      if (Math.abs(deltaMmX) >= 1 || Math.abs(deltaMmY) >= 1) {
        nextLockAxis = Math.abs(deltaMmX) >= Math.abs(deltaMmY) ? "x" : "y";
      }
    }
    if (nextLockAxis === "x") dyMm = 0;
    else if (nextLockAxis === "y") dxMm = 0;
  }
  return { dxMm, dyMm, nextLockAxis };
};

/**
 * 이동(드래그) 새 위치를 계산한다. `static`/`absolute` 분기와 클램프·스냅 수학을 담는다.
 */
export const computeMoveGeometry = (input: MoveComputeInput): MoveComputeResult => {
  const {
    position,
    isPageChild,
    startLeft,
    startTop,
    width,
    height,
    deltaMmX,
    deltaMmY,
    shiftKey,
    lockAxis,
    snapEnabled,
    thresholdMm,
    parentWidthMm,
    parentHeightMm,
    overhangW,
    overhangH,
    parentModel,
    snapMove,
  } = input;

  const { dxMm, dyMm, nextLockAxis } = resolveAxisLock(deltaMmX, deltaMmY, shiftKey, lockAxis);

  if (position === "absolute") {
    // 문서 직계 자식 absolute 요소는 편집 영역 밖으로 자유롭게 이동 가능
    if (isPageChild) {
      const raw = { left: startLeft + dxMm, top: startTop + dyMm };
      if (!snapEnabled) return { ...raw, nextLockAxis, clearGuides: true, guides: null };
      const snapped = snapMove ? snapMove(raw.left, raw.top, width, height, thresholdMm) : { ...raw, guides: null };
      return { left: snapped.left, top: snapped.top, nextLockAxis, clearGuides: false, guides: snapped.guides };
    }

    const maxLeft = Math.max(0, parentWidthMm - width + overhangW / 2);
    const maxTop = parentModel
      ? Math.max(0, parentModel.contentHeight - height + overhangH / 2)
      : Math.max(0, parentHeightMm - height + overhangH / 2);
    const clamped = {
      left: Math.max(0, Math.min(maxLeft, startLeft + dxMm)),
      top: Math.max(0, Math.min(maxTop, startTop + dyMm)),
    };
    if (!snapEnabled) return { ...clamped, nextLockAxis, clearGuides: true, guides: null };
    const snapped = snapMove ? snapMove(clamped.left, clamped.top, width, height, thresholdMm) : { ...clamped, guides: null };
    // 스냅 후에도 부모 경계를 벗어나지 않도록 재클램핑
    return {
      left: Math.max(0, Math.min(maxLeft, snapped.left)),
      top: Math.max(0, Math.min(maxTop, snapped.top)),
      nextLockAxis,
      clearGuides: false,
      guides: snapped.guides,
    };
  }

  // static 모드: 컬럼/라인 스냅 적용
  if (!parentModel) {
    return { left: startLeft, top: startTop, nextLockAxis, clearGuides: false, guides: null };
  }

  const { columnCoords, lineHeight, columnCount, fontSize } = parentModel;
  const editableTextHeight = parentModel.editableTextHeight;
  const startX = columnCoords[startLeft].x1;
  const startY = columnCoords[startLeft].y1 + lineHeight * startTop;
  const newLeftMm = startX + dxMm;
  const newTopMm = startY + dyMm;

  // static frame 렌더링 원칙: 프레임 높이 N라인 = (N-1)*lineHeight + fontSize.
  const maxTop = Math.max(0, Math.floor((editableTextHeight - fontSize) / lineHeight) - height + 1);

  const firstCol = columnCoords[0];
  if (firstCol === undefined) {
    return { left: 0, top: 0, nextLockAxis, clearGuides: false, guides: null };
  }

  if (!snapEnabled) {
    // 스냅 비활성화: 컬럼/라인을 정수로 반올림하되 자유 배치
    const avgColWidth = parentModel.editableWidth / parentModel.columnCount;
    const freeLeft = Math.max(0, Math.min(columnCount - width, Math.round((newLeftMm - firstCol.x1) / avgColWidth)));
    const freeColY1 = columnCoords[freeLeft]?.y1 ?? firstCol.y1;
    const freeTop = Math.max(0, Math.min(maxTop, Math.round((newTopMm - freeColY1) / lineHeight)));
    return { left: freeLeft, top: freeTop, nextLockAxis, clearGuides: false, guides: null };
  }

  // 가장 가까운 컬럼 인덱스 찾기 (스냅)
  let newLeft = 0;
  let minDist = Infinity;
  for (let i = 0; i <= columnCount - width; i++) {
    const col = columnCoords[i];
    if (col === undefined) continue;
    const dist = Math.abs(newLeftMm - col.x1);
    if (dist < minDist) {
      minDist = dist;
      newLeft = i;
    }
  }
  newLeft = Math.max(0, Math.min(columnCount - width, newLeft));

  // 세로 라인 스냅 및 클램핑
  const targetColY1 = columnCoords[newLeft]?.y1 ?? firstCol.y1;
  const newTop = Math.max(0, Math.min(maxTop, Math.round((newTopMm - targetColY1) / lineHeight)));

  return { left: newLeft, top: newTop, nextLockAxis, clearGuides: false, guides: null };
};

/**
 * absolute 리사이즈 결과에 시각 앵커 보정 + 회전 AABB 재클램프를 적용한다.
 * 회전 0이면 `result` 그대로 반환한다.
 */
const finalizeAbsoluteResize = (
  handle: ResizeHandle,
  rotationDeg: number,
  sLeft: number,
  sTop: number,
  sWidth: number,
  sHeight: number,
  result: FrameGeometryRect,
  parentW: number,
  parentH: number,
  overhangW: number,
  overhangH: number,
): FrameGeometryRect => {
  if (rotationDeg === 0) return result;
  const anchored = anchorDelta(handle, rotationDeg, sWidth, sHeight, sLeft, sTop, result.width, result.height);
  return {
    left: Math.max(-overhangW / 2, Math.min(parentW - result.width + overhangW / 2, anchored.left)),
    top: Math.max(-overhangH / 2, Math.min(parentH - result.height + overhangH / 2, anchored.top)),
    width: result.width,
    height: result.height,
  };
};

/**
 * 리사이즈 새 위치·크기를 계산한다. `static`/`absolute` × 8방향 핸들 × Shift 비례 유지·
 * 회전 `anchorDelta` 보정을 담는다.
 */
export const computeResizeGeometry = (input: ResizeComputeInput): ResizeComputeResult => {
  const {
    position,
    handle,
    startRect,
    deltaMmX,
    deltaMmY,
    rotationDeg,
    shiftKey,
    snapEnabled,
    thresholdMm,
    childMinRightMm,
    childMinBottomMm,
    parentWidthMm,
    parentHeightMm,
    overhangW,
    overhangH,
    parentModel,
    snapResize,
  } = input;

  const sLeft = startRect.left;
  const sTop = startRect.top;
  const sWidth = startRect.width;
  const sHeight = startRect.height;

  // 최소 크기: static 1단/1라인, absolute 5mm/5mm. 하위 요소 차단값과 비교해 더 큰 값을 사용.
  const isAbs = position === "absolute";
  const minSizeW = isAbs ? 5 : 1;
  const minSizeH = isAbs ? 5 : 1;
  const effectiveMinW = Math.max(minSizeW, childMinRightMm);
  const effectiveMinH = Math.max(minSizeH, childMinBottomMm);

  if (position === "absolute") {
    const parentW = parentWidthMm;
    const parentH = parentModel ? parentModel.contentHeight : parentHeightMm;
    const startR: FrameGeometryRect = { left: sLeft, top: sTop, width: sWidth, height: sHeight };
    const resizeSnapOpts = {
      minWidth: effectiveMinW,
      minHeight: effectiveMinH,
      maxLeft: -overhangW / 2,
      maxTop: -overhangH / 2,
      maxRight: parentW + overhangW / 2,
      maxBottom: parentH + overhangH / 2,
    };
    const finalize = (result: FrameGeometryRect): FrameGeometryRect =>
      finalizeAbsoluteResize(handle, rotationDeg, sLeft, sTop, sWidth, sHeight, result, parentW, parentH, overhangW, overhangH);

    const applySnap = (
      h: ResizeHandle,
      result: FrameGeometryRect,
      opts: {
        aspectRatio?: number;
        minWidth: number;
        minHeight: number;
        maxLeft: number;
        maxTop: number;
        maxRight: number;
        maxBottom: number;
      },
    ): ResizeComputeResult => {
      if (!snapEnabled) return { ...finalize(result), clearGuides: true, guides: null };
      const snapped = snapResize ? snapResize(h, startR, result, opts, thresholdMm) : { ...result, guides: null };
      return { ...finalize(snapped), clearGuides: false, guides: snapped.guides };
    };

    switch (handle) {
      case 'right': {
        const maxWidth = parentW - sLeft + overhangW / 2;
        const rawWidth = sWidth + deltaMmX;
        const width = Math.max(effectiveMinW, Math.min(maxWidth, rawWidth));
        return applySnap(handle, { left: sLeft, top: sTop, width, height: sHeight }, resizeSnapOpts);
      }
      case 'left': {
        const maxWidth = sLeft + sWidth;
        const rawWidth = sWidth - deltaMmX;
        const width = Math.max(effectiveMinW, Math.min(maxWidth, rawWidth));
        const left = Math.max(-overhangW / 2, Math.min(sLeft + sWidth - width, sLeft + deltaMmX));
        return applySnap(handle, { left, top: sTop, width, height: sHeight }, resizeSnapOpts);
      }
      case 'bottom': {
        const maxHeight = parentH - sTop + overhangH / 2;
        const rawHeight = sHeight + deltaMmY;
        const height = Math.max(effectiveMinH, Math.min(maxHeight, rawHeight));
        return applySnap(handle, { left: sLeft, top: sTop, width: sWidth, height }, resizeSnapOpts);
      }
      case 'top': {
        const maxHeight = sTop + sHeight;
        const rawHeight = sHeight - deltaMmY;
        const height = Math.max(effectiveMinH, Math.min(maxHeight, rawHeight));
        const top = Math.max(-overhangH / 2, Math.min(sTop + sHeight - height, sTop + deltaMmY));
        return applySnap(handle, { left: sLeft, top, width: sWidth, height }, resizeSnapOpts);
      }
      case 'nw':
      case 'ne':
      case 'sw':
      case 'se': {
        // 코너 핸들: 두 축 동시 리사이즈. 고정점은 대각 코너.
        const isLeftHandle = handle === 'nw' || handle === 'sw';
        const isTopHandle = handle === 'nw' || handle === 'ne';
        const fixedRight = sLeft + sWidth;
        const fixedBottom = sTop + sHeight;
        let newWidth: number;
        let newLeft = sLeft;
        if (isLeftHandle) {
          newWidth = Math.max(effectiveMinW, Math.min(fixedRight, sWidth - deltaMmX));
          newLeft = Math.max(-overhangW / 2, Math.min(fixedRight - newWidth, sLeft + deltaMmX));
        } else {
          const maxWidth = parentW - sLeft + overhangW / 2;
          newWidth = Math.max(effectiveMinW, Math.min(maxWidth, sWidth + deltaMmX));
        }
        let newHeight: number;
        let newTop = sTop;
        if (isTopHandle) {
          newHeight = Math.max(effectiveMinH, Math.min(fixedBottom, sHeight - deltaMmY));
          newTop = Math.max(-overhangH / 2, Math.min(fixedBottom - newHeight, sTop + deltaMmY));
        } else {
          const maxHeight = parentH - sTop + overhangH / 2;
          newHeight = Math.max(effectiveMinH, Math.min(maxHeight, sHeight + deltaMmY));
        }
        // Shift 비례 제한 (absolute 전용)
        if (shiftKey && sWidth > 0 && sHeight > 0) {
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
            newLeft = Math.max(-overhangW / 2, Math.min(fixedRight - effectiveMinW, newLeft));
            newWidth = Math.max(effectiveMinW, Math.min(fixedRight - newLeft, newWidth));
          } else {
            newWidth = Math.max(effectiveMinW, Math.min(parentW - sLeft + overhangW / 2, newWidth));
          }
          if (isTopHandle) {
            newTop = Math.max(-overhangH / 2, Math.min(fixedBottom - effectiveMinH, newTop));
            newHeight = Math.max(effectiveMinH, Math.min(fixedBottom - newTop, newHeight));
          } else {
            newHeight = Math.max(effectiveMinH, Math.min(parentH - sTop + overhangH / 2, newHeight));
          }
        }
        const cornerResult = { left: newLeft, top: newTop, width: newWidth, height: newHeight };
        return applySnap(handle, cornerResult, {
          ...resizeSnapOpts,
          ...(shiftKey && sWidth > 0 && sHeight > 0 && { aspectRatio: sWidth / sHeight }),
        });
      }
    }
  }

  // static 모드: 컬럼/라인 단위 스냅
  if (!parentModel) return { left: sLeft, top: sTop, width: sWidth, height: sHeight, clearGuides: false, guides: null };

  const { columnCount, lineHeight, fontSize } = parentModel;
  const editableTextHeight = parentModel.editableTextHeight;

  // 픽셀 단위 델타를 컬럼/라인 정수 단위로 변환 (스냅)
  const deltaCols = mmToColumns(parentModel, deltaMmX);
  const deltaLines = Math.round(deltaMmY / lineHeight);
  // static frame 렌더링 원칙: (N-1)*lineHeight + fontSize.
  const maxLines = Math.floor((editableTextHeight - fontSize) / lineHeight) + 1;

  // static: mm 기준 하위 요소 최대 right/bottom을 컬럼/라인 수로 역변환
  const effectiveMinCols = Math.max(1, mmToColumnsCeil(parentModel, childMinRightMm));
  const effectiveMinLines = Math.max(1, Math.ceil(childMinBottomMm / lineHeight));

  switch (handle) {
    case 'right': {
      const maxWidth = columnCount - sLeft;
      const width = Math.max(effectiveMinCols, Math.min(maxWidth, sWidth + deltaCols));
      return { left: sLeft, top: sTop, width, height: sHeight, clearGuides: false, guides: null };
    }
    case 'left': {
      const maxWidth = sLeft + sWidth;
      const width = Math.max(effectiveMinCols, Math.min(maxWidth, sWidth - deltaCols));
      const left = Math.max(0, Math.min(sLeft + sWidth - width, sLeft + deltaCols));
      return { left, top: sTop, width, height: sHeight, clearGuides: false, guides: null };
    }
    case 'bottom': {
      const maxHeightForFrame = maxLines - sTop;
      const height = Math.max(effectiveMinLines, Math.min(maxHeightForFrame, sHeight + deltaLines));
      return { left: sLeft, top: sTop, width: sWidth, height, clearGuides: false, guides: null };
    }
    case 'top': {
      const maxHeight = sTop + sHeight;
      const height = Math.max(effectiveMinLines, Math.min(maxHeight, sHeight - deltaLines));
      const top = Math.max(0, Math.min(sTop + sHeight - height, sTop + deltaLines));
      return { left: sLeft, top, width: sWidth, height, clearGuides: false, guides: null };
    }
    case 'nw':
    case 'ne':
    case 'sw':
    case 'se': {
      // static 코너 핸들: 가로(left/right) + 세로(top/bottom) 동작 조합. 비례 제한 불가.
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
      return { left: newLeft, top: newTop, width: newWidth, height: newHeight, clearGuides: false, guides: null };
    }
  }

  return { left: sLeft, top: sTop, width: sWidth, height: sHeight, clearGuides: false, guides: null };
};
