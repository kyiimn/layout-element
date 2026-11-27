import { describe, expect, it } from 'vitest';
import { GridCalculatorEngine } from '@/engine';
import {
  computeMoveGeometry,
  computeResizeGeometry,
  resolveAxisLock,
} from './frame-geometry-strategy';
import type { FrameGeometryRect, ResizeHandle } from './frame-geometry-strategy';
import type { ActiveSmartGuide } from './snap-engine';

/** width=200, padding=10, columns=2, gap=10 → column0=[10..95], column1=[105..190], lineHeight=5. */
const makeGrid = (): GridCalculatorEngine => GridCalculatorEngine.create({
  width: 200,
  height: 300,
  paddingTop: 10,
  paddingBottom: 10,
  paddingLeft: 10,
  paddingRight: 10,
  columns: 2,
  gap: 10,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontSize: 4 },
  isFrame: false,
});

const rect = (left: number, top: number, width: number, height: number): FrameGeometryRect =>
  ({ left, top, width, height });

const absResize = (handle: ResizeHandle, start: FrameGeometryRect, dx: number, dy: number) =>
  computeResizeGeometry({
    position: 'absolute',
    handle,
    startRect: start,
    deltaMmX: dx,
    deltaMmY: dy,
    rotationDeg: 0,
    shiftKey: false,
    snapEnabled: false,
    thresholdMm: 5,
    childMinRightMm: 0,
    childMinBottomMm: 0,
    parentWidthMm: 1000,
    parentHeightMm: 1000,
    overhangW: 0,
    overhangH: 0,
    parentModel: null,
  });

const staticResize = (handle: ResizeHandle, start: FrameGeometryRect, dx: number, dy: number) =>
  computeResizeGeometry({
    position: 'static',
    handle,
    startRect: start,
    deltaMmX: dx,
    deltaMmY: dy,
    rotationDeg: 0,
    shiftKey: false,
    snapEnabled: true,
    thresholdMm: 5,
    childMinRightMm: 0,
    childMinBottomMm: 0,
    parentWidthMm: 180,
    parentHeightMm: 280,
    overhangW: 0,
    overhangH: 0,
    parentModel: makeGrid(),
  });

describe('frame-geometry-strategy', () => {
  describe('resolveAxisLock', () => {
    it('locks to the dominant axis on first significant move', () => {
      expect(resolveAxisLock(10, 5, true, null)).toEqual({ dxMm: 10, dyMm: 0, nextLockAxis: 'x' });
      expect(resolveAxisLock(3, 8, true, null)).toEqual({ dxMm: 0, dyMm: 8, nextLockAxis: 'y' });
    });

    it('keeps axis undecided below the 1mm threshold', () => {
      expect(resolveAxisLock(0.5, 0.4, true, null)).toEqual({ dxMm: 0.5, dyMm: 0.4, nextLockAxis: null });
    });

    it('keeps a previously decided axis and releases when Shift is off', () => {
      expect(resolveAxisLock(10, 5, true, 'x')).toEqual({ dxMm: 10, dyMm: 0, nextLockAxis: 'x' });
      expect(resolveAxisLock(10, 5, false, 'x')).toEqual({ dxMm: 10, dyMm: 5, nextLockAxis: 'x' });
    });
  });

  describe('computeMoveGeometry', () => {
    it('snaps static moves to the nearest column and line', () => {
      const result = computeMoveGeometry({
        position: 'static',
        isPageChild: false,
        startLeft: 0,
        startTop: 0,
        width: 1,
        height: 1,
        deltaMmX: 95,
        deltaMmY: 0,
        shiftKey: false,
        lockAxis: null,
        snapEnabled: true,
        thresholdMm: 5,
        parentWidthMm: 180,
        parentHeightMm: 280,
        overhangW: 0,
        overhangH: 0,
        parentModel: makeGrid(),
      });
      expect(result.left).toBe(1);
      expect(result.top).toBe(0);
      expect(result.clearGuides).toBe(false);
    });

    it('free-places static moves when snap is disabled', () => {
      const result = computeMoveGeometry({
        position: 'static',
        isPageChild: false,
        startLeft: 0,
        startTop: 0,
        width: 1,
        height: 1,
        deltaMmX: 95,
        deltaMmY: 0,
        shiftKey: false,
        lockAxis: null,
        snapEnabled: false,
        thresholdMm: 5,
        parentWidthMm: 180,
        parentHeightMm: 280,
        overhangW: 0,
        overhangH: 0,
        parentModel: makeGrid(),
      });
      expect(result.left).toBe(1);
      expect(result.top).toBe(0);
      expect(result.clearGuides).toBe(false);
    });

    it('leaves absolute page children unclamped', () => {
      const result = computeMoveGeometry({
        position: 'absolute',
        isPageChild: true,
        startLeft: 10,
        startTop: 10,
        width: 50,
        height: 40,
        deltaMmX: 50,
        deltaMmY: -30,
        shiftKey: false,
        lockAxis: null,
        snapEnabled: false,
        thresholdMm: 5,
        parentWidthMm: 180,
        parentHeightMm: 280,
        overhangW: 0,
        overhangH: 0,
        parentModel: null,
      });
      expect(result.left).toBe(60);
      expect(result.top).toBe(-20);
      expect(result.clearGuides).toBe(true);
    });

    it('clamps absolute container moves to the parent content area', () => {
      const result = computeMoveGeometry({
        position: 'absolute',
        isPageChild: false,
        startLeft: 10,
        startTop: 10,
        width: 50,
        height: 40,
        deltaMmX: 1000,
        deltaMmY: 1000,
        shiftKey: false,
        lockAxis: null,
        snapEnabled: false,
        thresholdMm: 5,
        parentWidthMm: 180,
        parentHeightMm: 280,
        overhangW: 0,
        overhangH: 0,
        parentModel: null,
      });
      expect(result.left).toBe(130);
      expect(result.top).toBe(240);
      expect(result.clearGuides).toBe(true);
    });

    it('clamps absolute container moves against contentHeight from the parent model', () => {
      const result = computeMoveGeometry({
        position: 'absolute',
        isPageChild: false,
        startLeft: 10,
        startTop: 10,
        width: 50,
        height: 40,
        deltaMmX: 1000,
        deltaMmY: 1000,
        shiftKey: false,
        lockAxis: null,
        snapEnabled: false,
        thresholdMm: 5,
        parentWidthMm: 180,
        parentHeightMm: 280,
        overhangW: 0,
        overhangH: 0,
        parentModel: makeGrid(),
      });
      expect(result.top).toBe(240);
    });
  });

  describe('computeResizeGeometry', () => {
    it('resizes an absolute frame by its right handle', () => {
      const result = computeResizeGeometry({
        position: 'absolute',
        handle: 'right',
        startRect: rect(10, 10, 50, 40),
        deltaMmX: 100,
        deltaMmY: 0,
        rotationDeg: 0,
        shiftKey: false,
        snapEnabled: false,
        thresholdMm: 5,
        childMinRightMm: 0,
        childMinBottomMm: 0,
        parentWidthMm: 180,
        parentHeightMm: 280,
        overhangW: 0,
        overhangH: 0,
        parentModel: null,
      });
      expect(result.width).toBe(150);
      expect(result.height).toBe(40);
      expect(result.left).toBe(10);
      expect(result.clearGuides).toBe(true);
    });

    it('resizes a static frame in column/line integers', () => {
      const result = computeResizeGeometry({
        position: 'static',
        handle: 'right',
        startRect: rect(0, 0, 1, 1),
        deltaMmX: 85,
        deltaMmY: 0,
        rotationDeg: 0,
        shiftKey: false,
        snapEnabled: true,
        thresholdMm: 5,
        childMinRightMm: 0,
        childMinBottomMm: 0,
        parentWidthMm: 180,
        parentHeightMm: 280,
        overhangW: 0,
        overhangH: 0,
        parentModel: makeGrid(),
      });
      expect(result.width).toBe(2);
      expect(result.height).toBe(1);
      expect(result.left).toBe(0);
    });

    it('preserves aspect ratio on an absolute corner resize with Shift', () => {
      const result = computeResizeGeometry({
        position: 'absolute',
        handle: 'se',
        startRect: rect(10, 10, 50, 40),
        deltaMmX: 100,
        deltaMmY: 50,
        rotationDeg: 0,
        shiftKey: true,
        snapEnabled: false,
        thresholdMm: 5,
        childMinRightMm: 0,
        childMinBottomMm: 0,
        parentWidthMm: 180,
        parentHeightMm: 280,
        overhangW: 0,
        overhangH: 0,
        parentModel: null,
      });
      expect(result.width).toBe(150);
      expect(result.height).toBe(120);
      expect(result.width / result.height).toBeCloseTo(50 / 40, 4);
    });

    it('applies anchorDelta correction for a rotated right resize (90°)', () => {
      const result = computeResizeGeometry({
        position: 'absolute',
        handle: 'right',
        startRect: rect(50, 50, 100, 50),
        deltaMmX: 20,
        deltaMmY: 0,
        rotationDeg: 90,
        shiftKey: false,
        snapEnabled: false,
        thresholdMm: 5,
        childMinRightMm: 0,
        childMinBottomMm: 0,
        parentWidthMm: 1000,
        parentHeightMm: 1000,
        overhangW: 0,
        overhangH: 0,
        parentModel: null,
      });
      // anchorDelta('right', 90, 100, 50, 50, 50, 120, 50): Δleft = (100-120)/2 = -10, Δtop = (120-100)/2 = +10
      expect(result.width).toBe(120);
      expect(result.height).toBe(50);
      expect(result.left).toBeCloseTo(40, 4);
      expect(result.top).toBeCloseTo(60, 4);
    });

    it('resizes an absolute frame by its left handle (right edge fixed)', () => {
      const result = computeResizeGeometry({
        position: 'absolute',
        handle: 'left',
        startRect: rect(50, 50, 100, 50),
        deltaMmX: -20,
        deltaMmY: 0,
        rotationDeg: 0,
        shiftKey: false,
        snapEnabled: false,
        thresholdMm: 5,
        childMinRightMm: 0,
        childMinBottomMm: 0,
        parentWidthMm: 1000,
        parentHeightMm: 1000,
        overhangW: 0,
        overhangH: 0,
        parentModel: null,
      });
      expect(result.width).toBe(120);
      expect(result.height).toBe(50);
      expect(result.left).toBe(30);
      expect(result.top).toBe(50);
    });

    it('resizes a static frame by its top handle (bottom edge fixed)', () => {
      const result = computeResizeGeometry({
        position: 'static',
        handle: 'top',
        startRect: rect(1, 1, 1, 1),
        deltaMmX: 0,
        deltaMmY: -5,
        rotationDeg: 0,
        shiftKey: false,
        snapEnabled: true,
        thresholdMm: 5,
        childMinRightMm: 0,
        childMinBottomMm: 0,
        parentWidthMm: 180,
        parentHeightMm: 280,
        overhangW: 0,
        overhangH: 0,
        parentModel: makeGrid(),
      });
      expect(result.left).toBe(1);
      expect(result.top).toBe(0);
      expect(result.width).toBe(1);
      expect(result.height).toBe(2);
    });

    it('resizes a static frame by its nw corner (grid integers, no ratio lock)', () => {
      const result = computeResizeGeometry({
        position: 'static',
        handle: 'nw',
        startRect: rect(1, 1, 1, 1),
        deltaMmX: -85,
        deltaMmY: -5,
        rotationDeg: 0,
        shiftKey: false,
        snapEnabled: true,
        thresholdMm: 5,
        childMinRightMm: 0,
        childMinBottomMm: 0,
        parentWidthMm: 180,
        parentHeightMm: 280,
        overhangW: 0,
        overhangH: 0,
        parentModel: makeGrid(),
      });
      expect(result.left).toBe(0);
      expect(result.top).toBe(0);
      expect(result.width).toBe(2);
      expect(result.height).toBe(2);
    });

    it('clamps an absolute shrink to childMinRightMm', () => {
      const result = computeResizeGeometry({
        position: 'absolute',
        handle: 'right',
        startRect: rect(10, 10, 50, 40),
        deltaMmX: -100,
        deltaMmY: 0,
        rotationDeg: 0,
        shiftKey: false,
        snapEnabled: false,
        thresholdMm: 5,
        childMinRightMm: 80,
        childMinBottomMm: 0,
        parentWidthMm: 180,
        parentHeightMm: 280,
        overhangW: 0,
        overhangH: 0,
        parentModel: null,
      });
      expect(result.width).toBe(80);
    });

    it('clamps a static shrink to childMinBottomMm (rounded up to lines)', () => {
      const result = computeResizeGeometry({
        position: 'static',
        handle: 'bottom',
        startRect: rect(0, 0, 1, 1),
        deltaMmX: 0,
        deltaMmY: -10,
        rotationDeg: 0,
        shiftKey: false,
        snapEnabled: true,
        thresholdMm: 5,
        childMinRightMm: 0,
        childMinBottomMm: 15,
        parentWidthMm: 180,
        parentHeightMm: 280,
        overhangW: 0,
        overhangH: 0,
        parentModel: makeGrid(),
      });
      expect(result.height).toBe(3);
    });

    it('resizes an absolute frame by its top handle (bottom edge fixed)', () => {
      expect(absResize('top', rect(50, 50, 100, 50), 0, -30))
        .toMatchObject({ left: 50, top: 20, width: 100, height: 80 });
    });

    it('resizes an absolute frame by its bottom handle (top edge fixed)', () => {
      expect(absResize('bottom', rect(50, 50, 100, 50), 0, 30))
        .toMatchObject({ left: 50, top:50, width: 100, height: 80 });
    });

    it('resizes an absolute frame by its sw corner', () => {
      expect(absResize('sw', rect(50, 50, 100, 50), -20, 30))
        .toMatchObject({ left: 30, top: 50, width: 120, height: 80 });
    });

    it('resizes an absolute frame by its ne corner', () => {
      expect(absResize('ne', rect(50, 50, 100, 50), 20, -30))
        .toMatchObject({ left: 50, top: 20, width: 120, height: 80 });
    });

    it('resizes an absolute frame by its nw corner', () => {
      expect(absResize('nw', rect(50, 50, 100, 50), -20, -30))
        .toMatchObject({ left: 30, top: 20, width: 120, height: 80 });
    });

    it('resizes a static frame by its left handle (right edge fixed)', () => {
      expect(staticResize('left', rect(1, 1, 1, 1), -85, 0))
        .toMatchObject({ left: 0, top: 1, width: 2, height: 1 });
    });

    it('resizes a static frame by its sw corner', () => {
      expect(staticResize('sw', rect(1, 1, 1, 1), -85, 5))
        .toMatchObject({ left: 0, top: 1, width: 2, height: 2 });
    });

    it('resizes a static frame by its ne corner', () => {
      expect(staticResize('ne', rect(0, 0, 1, 1), 85, -5))
        .toMatchObject({ left: 0, top: 0, width: 2, height: 1 });
    });

    it('resizes a static frame by its se corner', () => {
      expect(staticResize('se', rect(0, 0, 1, 1), 85, 5))
        .toMatchObject({ left: 0, top: 0, width: 2, height: 2 });
    });
  });

  it('re-clamps the snapped position and returns guides from snapMove', () => {
    const guides: ActiveSmartGuide[] = [{ axis: 'x', posMm: 105, startMm: 0, endMm: 300, source: 'sibling' }];
    const result = computeMoveGeometry({
      position: 'absolute',
      isPageChild: false,
      startLeft: 10,
      startTop: 10,
      width: 50,
      height: 40,
      deltaMmX: 1000,
      deltaMmY: 1000,
      shiftKey: false,
      lockAxis: null,
      snapEnabled: true,
      thresholdMm: 5,
      parentWidthMm: 180,
      parentHeightMm: 280,
      overhangW: 0,
      overhangH: 0,
      parentModel: null,
      snapMove: () => ({ left: 500, top: 500, guides }),
    });
    expect(result.left).toBe(130);
    expect(result.top).toBe(240);
    expect(result.guides).toEqual(guides);
    expect(result.clearGuides).toBe(false);
  });
});
