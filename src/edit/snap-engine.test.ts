import { describe, expect, it } from 'vitest';
import { GridCalculatorEngine } from '@/engine/grid-calculator-engine';
import { PageEngine, FontLoaderEngine, ColorRegistryEngine, applyTransform, rotatedAabb, rotationAboutCenterTransform, composeTransform, translationTransform } from '@/engine';
import { type DocumentData } from '@/types';
import { normalizeDocumentData, normalizePageGuides } from '@/engine';
import { snapMmToGrid } from '@/utils';
import {
  SNAP_PRIORITY_GRID,
  SNAP_PRIORITY_GUIDE,
  SNAP_PRIORITY_SMART,
  collectAbsoluteSnapCandidates,
  snapAbsoluteInsertDrag,
  snapAbsoluteInsertStart,
  snapAbsoluteMove,
  snapAbsoluteResize,
  snapRotatedAbsoluteResize,
} from './snap-engine';

const createGridModel = (overrides?: Partial<{
  width: number;
  height: number;
  paddingLeft: number;
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  columns: number;
  gap: number;
}>): GridCalculatorEngine =>
  GridCalculatorEngine.create({
    width: overrides?.width ?? 210,
    height: overrides?.height ?? 297,
    paddingLeft: overrides?.paddingLeft ?? 10,
    paddingTop: overrides?.paddingTop ?? 10,
    paddingRight: overrides?.paddingRight ?? 10,
    paddingBottom: overrides?.paddingBottom ?? 10,
    columns: overrides?.columns ?? 2,
    gap: overrides?.gap ?? 10,
    paragraphStyle: { lineGap: 1.25 },
    textStyle: { fontSize: 4 },
    isFrame: false,
  });

const stubFontLoader: FontLoaderEngine = {
  ready: true,
  init: async () => {},
  getParsedFont: () => null,
  getFontFamily: () => 'sans-serif',
};

const stubColorRegistry: ColorRegistryEngine = {
  ready: true,
  init: () => {},
  get: () => ({ c: 0, m: 0, y: 0, k: 100 }),
  getCSSColor: (name) => name,
  getPrintColorSpec: () => ({ kind: 'none' }),
  isSpot: () => false,
  getSwatch: () => undefined,
  getOpacityHex: () => '',
};

describe('PageGuide normalization & byte-identity', () => {
  it('omits guides key on normalizeDocumentData and PageEngine.extractData when unused', () => {
    const raw: DocumentData = {
      width: 210,
      height: 297,
      columns: 2,
      gap: 4,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontSize: 4 },
      pages: [
        {
          id: 'p1',
          width: 210,
          height: 297,
          columns: 2,
          gap: 4,
          paragraphStyle: { lineGap: 1.25 },
          textStyle: { fontSize: 4 },
          children: [],
        },
      ],
    };

    const normalized = normalizeDocumentData(raw);
    expect('guides' in normalized.pages[0]!).toBe(false);

    const engine = PageEngine.create(normalized.pages[0]!, stubFontLoader, stubColorRegistry, 3.78);
    engine.layout();
    const extracted = engine.extractData;
    expect('guides' in extracted).toBe(false);
  });

  it('normalizes valid guides, rounds offsetMm to 0.01mm, and omits locked when falsy', () => {
    const guides = normalizePageGuides([
      { id: 'g1', axis: 'x', offsetMm: 12.3456, locked: false },
      { id: '', axis: 'y', offsetMm: -5, locked: true },
      { id: 'g1', axis: 'x', offsetMm: 50 },
      { id: 'bad', axis: 'z' as 'x', offsetMm: 10 },
    ]);

    expect(guides).toEqual([
      { id: 'g1', axis: 'x', offsetMm: 12.35 },
      { id: 'guide-1-y', axis: 'y', offsetMm: -5, locked: true },
      { id: 'guide-2-x', axis: 'x', offsetMm: 50 },
    ]);
    expect('locked' in guides![0]!).toBe(false);
  });

  it('returns undefined when guides array is empty or invalid', () => {
    expect(normalizePageGuides([])).toBeUndefined();
    expect(normalizePageGuides(null)).toBeUndefined();
    expect(normalizePageGuides([{ id: 'x', axis: 'x', offsetMm: Number.NaN }])).toBeUndefined();
  });
});

describe('snap-engine', () => {
  it('collects grid, sibling, guide, page-center, and margin-center candidates and excludes hidden/excluded siblings', () => {
    const model = createGridModel({
      width: 200,
      height: 300,
      paddingLeft: 20,
      paddingRight: 10,
      paddingTop: 15,
      paddingBottom: 15,
    });

    const candidates = collectAbsoluteSnapCandidates({
      parentModel: model,
      pageInfo: {
        width: 200,
        height: 300,
        paddingLeft: 20,
        paddingRight: 10,
        paddingTop: 15,
        paddingBottom: 15,
        guides: [{ id: 'g1', axis: 'x', offsetMm: 50 }],
      },
      siblings: [
        { id: 's1', visible: true, left: 30, top: 40, width: 20, height: 10 },
        { id: 's-hidden', visible: false, left: 77, top: 77, width: 10, height: 10 },
        { id: 's-self', visible: true, left: 88, top: 88, width: 10, height: 10 },
      ],
      excludeIds: new Set(['s-self']),
      smartGuidesEnabled: true,
      guidesVisible: true,
    });

    // 가이드선
    expect(candidates.x.some((c) => c.source === 'guide' && c.valueMm === 50 && c.priority === SNAP_PRIORITY_GUIDE)).toBe(true);
    // 페이지 중앙 (100, 150) & 여백 중앙 (20 + 170/2 = 105)
    expect(candidates.x.some((c) => c.source === 'page-center' && c.valueMm === 100)).toBe(true);
    expect(candidates.x.some((c) => c.source === 'margin-center' && c.valueMm === 105)).toBe(true);
    // 비숨김 형제 s1 (30, 40, 50)
    expect(candidates.x.some((c) => c.source === 'sibling' && c.valueMm === 40 && c.priority === SNAP_PRIORITY_SMART)).toBe(true);
    // 숨김 & 제외 형제는 미포함
    expect(candidates.x.some((c) => c.valueMm === 77)).toBe(false);
    expect(candidates.x.some((c) => c.valueMm === 88)).toBe(false);
    // 그리드
    expect(candidates.x.some((c) => c.source === 'grid' && c.priority === SNAP_PRIORITY_GRID)).toBe(true);
  });

  it('restricts candidates to grid only when smartGuidesEnabled is false', () => {
    const model = createGridModel();
    const candidates = collectAbsoluteSnapCandidates({
      parentModel: model,
      pageInfo: {
        width: 210,
        height: 297,
        paddingLeft: 10,
        paddingTop: 10,
        paddingRight: 10,
        paddingBottom: 10,
        guides: [{ id: 'g1', axis: 'x', offsetMm: 50 }],
      },
      siblings: [{ id: 's1', visible: true, left: 30, top: 40, width: 20, height: 10 }],
      smartGuidesEnabled: false,
      guidesVisible: true,
    });

    expect(candidates.x.every((c) => c.source === 'grid')).toBe(true);
    expect(candidates.y.every((c) => c.source === 'grid')).toBe(true);
  });

  it('prefers higher priority candidate on equal distance tie-break (guide > smart > grid)', () => {
    const candidates = collectAbsoluteSnapCandidates({
      parentModel: createGridModel({ width: 200, height: 200, paddingLeft: 10, paddingRight: 10, columns: 2, gap: 0 }),
      pageInfo: {
        width: 200,
        height: 200,
        paddingLeft: 10,
        paddingRight: 10,
        paddingTop: 10,
        paddingBottom: 10,
        guides: [{ id: 'g1', axis: 'x', offsetMm: 100 }], // page-center(100) 및 grid col(100)과 동일 좌표
      },
      smartGuidesEnabled: true,
      guidesVisible: true,
    });

    const moved = snapAbsoluteMove({ left: 99.5, top: 20, width: 30, height: 20 }, candidates, 2);
    expect(moved.left).toBe(100);
    expect(moved.activeGuides.some((g) => g.axis === 'x' && g.source === 'guide' && g.posMm === 100)).toBe(true);
  });

  it('snaps all 8 resize handles and preserves aspect ratio when Shift is held', () => {
    const candidates = {
      x: [
        { valueMm: 10, source: 'guide' as const, priority: SNAP_PRIORITY_GUIDE },
        { valueMm: 90, source: 'sibling' as const, segmentStartMm: 20, segmentEndMm: 60, priority: SNAP_PRIORITY_SMART },
      ],
      y: [
        { valueMm: 20, source: 'guide' as const, priority: SNAP_PRIORITY_GUIDE },
        { valueMm: 70, source: 'sibling' as const, segmentStartMm: 10, segmentEndMm: 90, priority: SNAP_PRIORITY_SMART },
      ],
    };

    // se 자유 비율: X=90, Y=70 모두 독립 스냅
    const seFree = snapAbsoluteResize(
      'se',
      { left: 10, top: 20, width: 40, height: 40 },
      { left: 10, top: 20, width: 79, height: 49 },
      candidates,
      2,
    );
    expect(seFree.width).toBe(80);
    expect(seFree.height).toBe(50);

    // nw 자유 비율: left=10, top=20 스냅 (우하단 고정)
    const nwFree = snapAbsoluteResize(
      'nw',
      { left: 20, top: 30, width: 70, height: 40 },
      { left: 11, top: 21, width: 79, height: 49 },
      candidates,
      2,
    );
    expect(nwFree.left).toBe(10);
    expect(nwFree.top).toBe(20);
    expect(nwFree.width).toBe(80);
    expect(nwFree.height).toBe(50);

    // se Shift 비례 유지 (aspectRatio = 2): X가 더 가까우므로 X=90 (width=80) 스냅 → height=40
    const seRatio = snapAbsoluteResize(
      'se',
      { left: 10, top: 20, width: 40, height: 20 },
      { left: 10, top: 20, width: 79.5, height: 39.75 },
      candidates,
      2,
      { aspectRatio: 2 },
    );
    expect(seRatio.width).toBe(80);
    expect(seRatio.height).toBe(40);
  });

  it('snaps insert start and drag consistently (preview === commit)', () => {
    const candidates = {
      x: [{ valueMm: 25, source: 'guide' as const, priority: SNAP_PRIORITY_GUIDE }, { valueMm: 75, source: 'sibling' as const, segmentStartMm: 10, segmentEndMm: 50, priority: SNAP_PRIORITY_SMART }],
      y: [{ valueMm: 15, source: 'guide' as const, priority: SNAP_PRIORITY_GUIDE }, { valueMm: 65, source: 'sibling' as const, segmentStartMm: 25, segmentEndMm: 75, priority: SNAP_PRIORITY_SMART }],
    };

    const start = snapAbsoluteInsertStart({ x: 24.3, y: 15.6 }, candidates, 2);
    expect(start.x).toBe(25);
    expect(start.y).toBe(15);

    const drag = snapAbsoluteInsertDrag(start, { x: 74.2, y: 65.8 }, candidates, 2);
    expect(drag.left).toBe(25);
    expect(drag.top).toBe(15);
    expect(drag.width).toBe(50);
    expect(drag.height).toBe(50);
    expect(drag.activeGuides.length).toBeGreaterThanOrEqual(2);
  });

  it('computes exact skeleton delta for rotated frames using rotatedAabb', () => {
    const width = 40;
    const height = 20;
    const rawLeft = 30;
    const rawTop = 40;
    const rotation = 45;
    const spin = rotationAboutCenterTransform(rotation, width / 2, height / 2);
    const local = composeTransform(translationTransform(rawLeft, rawTop), spin);
    const aabb = rotatedAabb(local, { absLeft: 0, absTop: 0, absWidth: width, absHeight: height });

    const targetGuideX = Math.round(aabb.absLeft) + 0.5;
    const candidates = {
      x: [{ valueMm: targetGuideX, source: 'guide' as const, priority: SNAP_PRIORITY_GUIDE }],
      y: [],
    };

    const snapped = snapAbsoluteMove(
      { left: aabb.absLeft, top: aabb.absTop, width: aabb.absWidth, height: aabb.absHeight },
      candidates,
      2,
    );
    const deltaX = snapped.left - aabb.absLeft;
    const snappedSkeletonLeft = rawLeft + deltaX;
    // 스냅 후 회전 AABB 좌측 엣지가 정확히 targetGuideX에 정렬되어야 한다
    const snappedLocal = composeTransform(translationTransform(snappedSkeletonLeft, rawTop), spin);
    const snappedAabb = rotatedAabb(snappedLocal, { absLeft: 0, absTop: 0, absWidth: width, absHeight: height });
    expect(snappedAabb.absLeft).toBeCloseTo(targetGuideX, 4);
  });

  it('keeps static mode grid snapping unaffected by user or smart guides', () => {
    const model = createGridModel({
      width: 210,
      height: 297,
      paddingLeft: 10,
      paddingRight: 10,
      paddingTop: 10,
      paddingBottom: 10,
      columns: 2,
      gap: 10,
    });
    // col 0: x1=10..100, col 1: x1=110..200
    // 중간 위치(112mm)는 static snapMmToGrid로 column 1 (x1=110)에 스냅되어야 하며,
    // 별도의 사용자 가이드선(예: 112.5mm)과 무관하게 그리드 인덱스만 반환한다.
    const snapped = snapMmToGrid(model, 112, 10);
    expect(snapped.column).toBe(1);
    expect(snapped.line).toBe(0);
  });

  it('snaps rotated frame resize (edge, free corner, Shift ratio, and near-orthogonal guard) with exact AABB and anchor invariance', () => {
    const startRect = { left: 100, top: 100, width: 30, height: 20 };
    const deg = 45;
    const startSpin = rotationAboutCenterTransform(deg, startRect.width / 2, startRect.height / 2);
    const startLocal = composeTransform(translationTransform(startRect.left, startRect.top), startSpin);

    // 1. 1축 right 핸들: 고정점 q0=(0,0) P좌표가 불변이고, AABB maxX가 정확히 144에 맞물려야 한다
    const fixedSeCorner = applyTransform(startLocal, 0, 0);
    const rightRes = snapRotatedAbsoluteResize(
      'right',
      deg,
      startRect,
      { left: 100, top: 100, width: 45, height: 20 },
      { x: [{ valueMm: 144, source: 'guide', priority: SNAP_PRIORITY_GUIDE }], y: [] },
      5,
    );
    const rightLocal = composeTransform(
      translationTransform(rightRes.left, rightRes.top),
      rotationAboutCenterTransform(deg, rightRes.width / 2, rightRes.height / 2),
    );
    const rightAabb = rotatedAabb(rightLocal, { absLeft: 0, absTop: 0, absWidth: rightRes.width, absHeight: rightRes.height });
    const rightAnchorAfter = applyTransform(rightLocal, 0, 0);
    expect(rightAabb.absLeft + rightAabb.absWidth).toBeCloseTo(144, 4);
    expect(rightAnchorAfter.x).toBeCloseTo(fixedSeCorner.x, 4);
    expect(rightAnchorAfter.y).toBeCloseTo(fixedSeCorner.y, 4);
    expect(rightRes.activeGuides.some((g) => g.axis === 'x' && Math.abs(g.posMm - 144) < 1e-4)).toBe(true);

    // 2. 코너 nw 핸들 자유 비율(-30°): 고정점 q0=(30,20) 보존 + AABB minX/minY 동시 정합
    const degNeg = -30;
    const nwStartLocal = composeTransform(
      translationTransform(startRect.left, startRect.top),
      rotationAboutCenterTransform(degNeg, startRect.width / 2, startRect.height / 2),
    );
    const fixedNwCorner = applyTransform(nwStartLocal, startRect.width, startRect.height);
    const nwCur = { left: 90, top: 90, width: 40, height: 30 };
    const nwPre = snapRotatedAbsoluteResize('nw', degNeg, startRect, nwCur, { x: [], y: [] }, 0);
    const nwPreAabb = rotatedAabb(
      composeTransform(
        translationTransform(nwPre.left, nwPre.top),
        rotationAboutCenterTransform(degNeg, nwPre.width / 2, nwPre.height / 2),
      ),
      { absLeft: 0, absTop: 0, absWidth: nwPre.width, absHeight: nwPre.height },
    );
    const targetMinX = Math.round(nwPreAabb.absLeft) + 0.5;
    const targetMinY = Math.round(nwPreAabb.absTop) - 0.5;
    const nwRes = snapRotatedAbsoluteResize(
      'nw',
      degNeg,
      startRect,
      nwCur,
      {
        x: [{ valueMm: targetMinX, source: 'guide', priority: SNAP_PRIORITY_GUIDE }],
        y: [{ valueMm: targetMinY, source: 'guide', priority: SNAP_PRIORITY_GUIDE }],
      },
      3,
    );
    const nwLocal = composeTransform(
      translationTransform(nwRes.left, nwRes.top),
      rotationAboutCenterTransform(degNeg, nwRes.width / 2, nwRes.height / 2),
    );
    const nwAabb = rotatedAabb(nwLocal, { absLeft: 0, absTop: 0, absWidth: nwRes.width, absHeight: nwRes.height });
    const nwAnchorAfter = applyTransform(nwLocal, nwRes.width, nwRes.height);
    expect(nwAabb.absLeft).toBeCloseTo(targetMinX, 4);
    expect(nwAabb.absTop).toBeCloseTo(targetMinY, 4);
    expect(nwAnchorAfter.x).toBeCloseTo(fixedNwCorner.x, 4);
    expect(nwAnchorAfter.y).toBeCloseTo(fixedNwCorner.y, 4);

    // 3. 코너 nw 핸들 + Shift 비례 유지(ratio = 1.5, 45°): 비율 보존 + 고정점 보존 + AABB 정합
    const ratioRes = snapRotatedAbsoluteResize(
      'nw',
      deg,
      startRect,
      { left: 100, top: 100, width: 45, height: 30 },
      { x: [{ valueMm: 85, source: 'guide', priority: SNAP_PRIORITY_GUIDE }], y: [] },
      5,
      { aspectRatio: 1.5 },
    );
    const ratioLocal = composeTransform(
      translationTransform(ratioRes.left, ratioRes.top),
      rotationAboutCenterTransform(deg, ratioRes.width / 2, ratioRes.height / 2),
    );
    const ratioAabb = rotatedAabb(ratioLocal, { absLeft: 0, absTop: 0, absWidth: ratioRes.width, absHeight: ratioRes.height });
    const ratioAnchorAfter = applyTransform(ratioLocal, ratioRes.width, ratioRes.height);
    expect(ratioRes.width / ratioRes.height).toBeCloseTo(1.5, 4);
    expect(ratioAabb.absLeft).toBeCloseTo(85, 4);
    expect(ratioAnchorAfter.x).toBeCloseTo(applyTransform(startLocal, startRect.width, startRect.height).x, 4);
    expect(ratioAnchorAfter.y).toBeCloseTo(applyTransform(startLocal, startRect.width, startRect.height).y, 4);

    // 4. 미소 회전각(1°) right 핸들: 감도 낮은 Y AABB 엣지 후보 때문에 폭이 비정상 폭증하지 않는다
    const nearOrtho = snapRotatedAbsoluteResize(
      'right',
      1,
      { left: 50, top: 50, width: 40, height: 20 },
      { left: 50, top: 50, width: 60, height: 20 },
      { x: [], y: [{ valueMm: 71.5, source: 'guide', priority: SNAP_PRIORITY_GUIDE }] },
      5,
    );
    expect(nearOrtho.width).toBe(60);
  });
});
