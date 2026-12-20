import { describe, expect, it } from 'vitest';
import {
  buildAlignDocument,
  buildDistributeDocument,
  computeAlignDeltas,
  computeDistributeDeltas,
  computeFrameLocalVisualAabb,
  snapStaticFrameDelta,
  type AlignUnitInput,
} from './align-distribute';
import { GridCalculatorEngine } from './grid-calculator-engine';
import type { DocumentData, FrameData, LockupData, PageData } from '@/types';

/**
 * 절대 배치(mm) 테스트 유닛을 만든다.
 *
 * @param id - 유닛 id
 * @param left - 좌상단 X
 * @param top - 좌상단 Y
 * @param width - 너비
 * @param height - 높이
 * @returns AlignUnitInput
 * @throws 없음
 */
const unit = (id: string, left: number, top: number, width: number, height: number): AlignUnitInput => ({
  unitId: id,
  kind: 'frame',
  aabb: { left, top, width, height },
  memberIds: [id],
  position: 'absolute',
});

/**
 * 절대 배치 프레임 데이터를 만든다.
 *
 * @param id - 프레임 id
 * @param left - 좌상단 X (mm)
 * @param top - 좌상단 Y (mm)
 * @param width - 너비 (mm)
 * @param height - 높이 (mm)
 * @returns FrameData
 * @throws 없음
 */
const absFrame = (id: string, left: number, top: number, width: number, height: number): FrameData => ({
  type: 'frame',
  id,
  left,
  top,
  width,
  height,
  position: 'absolute',
});

/**
 * 단일 페이지 문서를 만든다.
 *
 * @param children - 페이지 자식
 * @param overrides - 문서 오버라이드 (lockups 등)
 * @returns DocumentData
 * @throws 없음
 */
const docOf = (children: FrameData[], overrides: Partial<DocumentData> = {}): DocumentData => ({
  width: 200,
  height: 300,
  columns: 4,
  gap: 0,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
  pages: [{
    id: 'p1',
    width: 200,
    height: 300,
    paddingLeft: 10,
    paddingRight: 10,
    paddingTop: 10,
    paddingBottom: 10,
    columns: 4,
    gap: 0,
    paragraphStyle: { lineGap: 1.25 },
    textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
    children,
  }],
  ...overrides,
});

/**
 * 테스트 그리드 엔진을 만든다.
 *
 * @returns GridCalculatorEngine
 * @throws 없음
 */
const gridOf = (): GridCalculatorEngine => GridCalculatorEngine.create(
  { width: 200, height: 300, paddingLeft: 10, paddingTop: 10, columns: 4, gap: 0, paragraphStyle: { lineGap: 1.25 }, textStyle: { fontSize: 4 }, isFrame: false },
);

describe('computeFrameLocalVisualAabb', () => {
  it('rotation 0 returns origin/size unchanged', () => {
    expect(computeFrameLocalVisualAabb(10, 20, 100, 50, 0)).toEqual({ left: 10, top: 20, width: 100, height: 50 });
  });

  it('rotation 90 swaps width/height and re-centers', () => {
    const aabb = computeFrameLocalVisualAabb(10, 20, 100, 50, 90);
    expect(aabb.left).toBeCloseTo(35, 6);
    expect(aabb.top).toBeCloseTo(-5, 6);
    expect(aabb.width).toBeCloseTo(50, 6);
    expect(aabb.height).toBeCloseTo(100, 6);
  });

  it('rotation 180 AABB equals unrotated', () => {
    const aabb = computeFrameLocalVisualAabb(10, 20, 100, 50, 180);
    expect(aabb.left).toBeCloseTo(10, 6);
    expect(aabb.top).toBeCloseTo(20, 6);
    expect(aabb.width).toBeCloseTo(100, 6);
    expect(aabb.height).toBeCloseTo(50, 6);
  });

  it('rotation 45 expands AABB by (w+h)/sqrt(2)', () => {
    const aabb = computeFrameLocalVisualAabb(0, 0, 100, 50, 45);
    const diag = 150 * Math.SQRT1_2;
    expect(aabb.width).toBeCloseTo(diag, 6);
    expect(aabb.height).toBeCloseTo(diag, 6);
  });
});

describe('computeAlignDeltas', () => {
  const units = [
    unit('a', 10, 10, 20, 10),
    unit('b', 50, 30, 20, 10),
    unit('c', 90, 10, 20, 10),
  ];

  it('left align to selection', () => {
    const deltas = computeAlignDeltas({ units, kind: 'left', reference: 'selection' });
    // selection union left = 10
    expect(deltas[0]).toEqual({ unitId: 'a', dx: 0, dy: 0 });
    expect(deltas[1]!.dx).toBeCloseTo(-40, 6);
    expect(deltas[2]!.dx).toBeCloseTo(-80, 6);
  });

  it('center-x align to selection', () => {
    const deltas = computeAlignDeltas({ units, kind: 'center-x', reference: 'selection' });
    // selection union: left 10, width 100 → centerX = 60
    expect(deltas[0]!.dx).toBeCloseTo(60 - 20, 6); // a centerX = 20
    expect(deltas[1]!.dx).toBeCloseTo(60 - 60, 6); // b centerX = 60
    expect(deltas[2]!.dx).toBeCloseTo(60 - 100, 6); // c centerX = 100
  });

  it('right align to selection', () => {
    const deltas = computeAlignDeltas({ units, kind: 'right', reference: 'selection' });
    // selection union right = 110
    expect(deltas[0]!.dx).toBeCloseTo(110 - 30, 6);
    expect(deltas[1]!.dx).toBeCloseTo(110 - 70, 6);
    expect(deltas[2]!.dx).toBeCloseTo(110 - 110, 6);
  });

  it('top align to selection', () => {
    const deltas = computeAlignDeltas({ units, kind: 'top', reference: 'selection' });
    expect(deltas[0]).toEqual({ unitId: 'a', dx: 0, dy: 0 });
    expect(deltas[1]!.dy).toBeCloseTo(-20, 6);
    expect(deltas[2]!.dy).toBeCloseTo(0, 6);
  });

  it('bottom align to selection', () => {
    const deltas = computeAlignDeltas({ units, kind: 'bottom', reference: 'selection' });
    // selection union bottom = 40
    expect(deltas[0]!.dy).toBeCloseTo(40 - 20, 6);
    expect(deltas[1]!.dy).toBeCloseTo(40 - 40, 6);
    expect(deltas[2]!.dy).toBeCloseTo(40 - 20, 6);
  });

  it('center-y align to selection', () => {
    const deltas = computeAlignDeltas({ units, kind: 'center-y', reference: 'selection' });
    // selection union: top 10, height 30 → centerY = 25
    expect(deltas[0]!.dy).toBeCloseTo(25 - 15, 6);
    expect(deltas[1]!.dy).toBeCloseTo(25 - 35, 6);
    expect(deltas[2]!.dy).toBeCloseTo(25 - 15, 6);
  });

  it('key-object reference anchors the key unit (dx=0, dy=0)', () => {
    const deltas = computeAlignDeltas({ units, kind: 'left', reference: 'key-object', keyObjectUnitId: 'b' });
    expect(deltas.find(d => d.unitId === 'b')).toEqual({ unitId: 'b', dx: 0, dy: 0 });
    expect(deltas.find(d => d.unitId === 'a')!.dx).toBeCloseTo(40, 6);
    expect(deltas.find(d => d.unitId === 'c')!.dx).toBeCloseTo(-40, 6);
  });

  it('margin reference uses containerRefRect', () => {
    const deltas = computeAlignDeltas({
      units,
      kind: 'left',
      reference: 'margin',
      containerRefRect: { left: 5, top: 5, width: 190, height: 290 },
    });
    expect(deltas[0]!.dx).toBeCloseTo(-5, 6);
    expect(deltas[1]!.dx).toBeCloseTo(-45, 6);
  });

  it('page reference uses containerRefRect', () => {
    const deltas = computeAlignDeltas({
      units,
      kind: 'top',
      reference: 'page',
      containerRefRect: { left: 0, top: 0, width: 200, height: 300 },
    });
    expect(deltas[0]!.dy).toBeCloseTo(-10, 6);
  });

  it('spread reference uses containerRefRect', () => {
    const deltas = computeAlignDeltas({
      units,
      kind: 'left',
      reference: 'spread',
      containerRefRect: { left: 0, top: 0, width: 400, height: 300 },
    });
    expect(deltas[0]!.dx).toBeCloseTo(-10, 6);
  });

  it('auto reference with single unit resolves to margin', () => {
    const deltas = computeAlignDeltas({
      units: [unit('a', 30, 30, 20, 10)],
      kind: 'left',
      reference: 'auto',
      containerRefRect: { left: 10, top: 10, width: 180, height: 280 },
    });
    expect(deltas[0]).toEqual({ unitId: 'a', dx: -20, dy: 0 });
  });

  it('selection reference with single unit is no-op', () => {
    expect(computeAlignDeltas({ units: [unit('a', 10, 10, 20, 10)], kind: 'left', reference: 'selection' })).toEqual([]);
  });

  it('key-object reference with missing key is no-op', () => {
    expect(computeAlignDeltas({ units, kind: 'left', reference: 'key-object', keyObjectUnitId: 'missing' })).toEqual([]);
  });

  it('empty units is no-op', () => {
    expect(computeAlignDeltas({ units: [], kind: 'left', reference: 'auto' })).toEqual([]);
  });
});

describe('computeDistributeDeltas', () => {
  const three = [
    unit('a', 0, 0, 10, 10),
    unit('b', 30, 0, 10, 10),
    unit('c', 60, 0, 10, 10),
  ];

  it('space-x equalizes gaps to match span (endpoints fixed)', () => {
    const deltas = computeDistributeDeltas({ units: three, kind: 'space-x', reference: 'auto' });
    // span = 70 - 0 = 70, totalWidth = 30, gap = (70-30)/2 = 20
    const a = deltas.find(d => d.unitId === 'a')!;
    const b = deltas.find(d => d.unitId === 'b')!;
    const c = deltas.find(d => d.unitId === 'c')!;
    expect(a.dx).toBeCloseTo(0, 6);
    expect(b.dx).toBeCloseTo(0, 6); // b at 30, target 30 (0 + 10 + 20)
    expect(c.dx).toBeCloseTo(0, 6);
  });

  it('space-x equalizes uneven gaps', () => {
    const uneven = [unit('a', 0, 0, 10, 10), unit('b', 20, 0, 10, 10), unit('c', 60, 0, 10, 10)];
    const deltas = computeDistributeDeltas({ units: uneven, kind: 'space-x', reference: 'auto' });
    // span = 70, totalWidth 30, gap 20 → target positions 0, 30, 60
    const b = deltas.find(d => d.unitId === 'b')!;
    expect(b.dx).toBeCloseTo(10, 6); // 20 → 30
  });

  it('center-x distribution is evenly spaced', () => {
    const deltas = computeDistributeDeltas({ units: three, kind: 'center-x', reference: 'auto' });
    // centers 5, 35, 65 → step = 30 → targets 5, 35, 65 (already even)
    const b = deltas.find(d => d.unitId === 'b')!;
    expect(b.dx).toBeCloseTo(0, 6);
  });

  it('left distribution aligns left edges evenly', () => {
    const uneven = [unit('a', 0, 0, 10, 10), unit('b', 40, 0, 20, 10), unit('c', 80, 0, 10, 10)];
    const deltas = computeDistributeDeltas({ units: uneven, kind: 'left', reference: 'auto' });
    // lefts 0, 40, 80 → step 40 (already even)
    const b = deltas.find(d => d.unitId === 'b')!;
    expect(b.dx).toBeCloseTo(0, 6);
  });

  it('fixed spacing space-x anchors at index 0', () => {
    const deltas = computeDistributeDeltas({ units: three, kind: 'space-x', reference: 'auto', spacingMm: 15 });
    // anchor a: cursor = 10; b target = 25; c target = 25 + 10 + 15 = 50
    const a = deltas.find(d => d.unitId === 'a')!;
    const b = deltas.find(d => d.unitId === 'b')!;
    const c = deltas.find(d => d.unitId === 'c')!;
    expect(a.dx).toBeCloseTo(0, 6);
    expect(b.dx).toBeCloseTo(-5, 6); // 30 → 25
    expect(c.dx).toBeCloseTo(-10, 6); // 60 → 50
  });

  it('fixed spacing with key-object anchor extends both directions', () => {
    const deltas = computeDistributeDeltas({ units: three, kind: 'space-x', reference: 'key-object', keyObjectUnitId: 'b', spacingMm: 5 });
    const a = deltas.find(d => d.unitId === 'a')!;
    const b = deltas.find(d => d.unitId === 'b')!;
    const c = deltas.find(d => d.unitId === 'c')!;
    expect(b.dx).toBeCloseTo(0, 6);
    // left of b: a target right = 30 - 5 = 25 → a left = 15 (from 0) → dx +15
    expect(a.dx).toBeCloseTo(15, 6);
    // right of b: c target left = 40 + 5 = 45 (from 60) → dx -15
    expect(c.dx).toBeCloseTo(-15, 6);
  });

  it('space-y distribution is symmetric to space-x', () => {
    const vertical = [
      unit('a', 0, 0, 10, 10),
      unit('b', 0, 20, 10, 10),
      unit('c', 0, 60, 10, 10),
    ];
    const deltas = computeDistributeDeltas({ units: vertical, kind: 'space-y', reference: 'auto' });
    const b = deltas.find(d => d.unitId === 'b')!;
    expect(b.dy).toBeCloseTo(10, 6); // 20 → 30
  });

  it('fewer than 3 units (no spacing) is no-op', () => {
    expect(computeDistributeDeltas({ units: three.slice(0, 2), kind: 'space-x', reference: 'auto' })).toEqual([]);
  });

  it('fixed spacing works with 2 units', () => {
    const two = [unit('a', 0, 0, 10, 10), unit('b', 30, 0, 10, 10)];
    const deltas = computeDistributeDeltas({ units: two, kind: 'space-x', reference: 'auto', spacingMm: 5 });
    expect(deltas).toHaveLength(2);
    expect(deltas.find(d => d.unitId === 'b')!.dx).toBeCloseTo(-15, 6); // 30 → 15
  });

  it('distribute tie-break is deterministic (original order)', () => {
    const dup = [unit('a', 0, 0, 10, 10), unit('b', 0, 0, 10, 10), unit('c', 60, 0, 10, 10)];
    const deltas = computeDistributeDeltas({ units: dup, kind: 'center-x', reference: 'auto' });
    // all centers: a=5, b=5, c=65; step=(65-5)/2=30 → targets 5, 35, 65
    const a = deltas.find(d => d.unitId === 'a')!;
    const b = deltas.find(d => d.unitId === 'b')!;
    expect(a.dx).toBeCloseTo(0, 6);
    expect(b.dx).toBeCloseTo(30, 6);
  });
});

describe('snapStaticFrameDelta', () => {
  const grid = gridOf();

  it('zero dx/dy preserves left/top', () => {
    const out = snapStaticFrameDelta(
      { left: 1, top: 2, width: 2, height: 3, relLeft: 40, relTop: 30, absWidth: 80, absHeight: 60 },
      0, 0, grid,
    );
    expect(out).toEqual({ left: 1, top: 2 });
  });

  it('snaps dx to nearest column and clamps to [0, columnCount-width]', () => {
    const out = snapStaticFrameDelta(
      { left: 1, top: 0, width: 2, height: 1, relLeft: 40, relTop: 10, absWidth: 80, absHeight: 20 },
      100, 0, grid,
    );
    expect(out.left).toBe(2); // maxCol = 4 - 2 = 2
  });
});

describe('buildAlignDocument / buildDistributeDocument', () => {
  it('rejects locked frames', () => {
    const doc = docOf([{ ...absFrame('a', 10, 10, 20, 10), lock: true }, absFrame('b', 50, 10, 20, 10)]);
    expect(buildAlignDocument(doc, { frameIds: ['a', 'b'], kind: 'left', reference: 'auto' })).toBeNull();
  });

  it('rejects partial lockup selection', () => {
    const lockups: LockupData[] = [{ uid: 'lu-1', parentId: 'p1', memberIds: ['a', 'b'] }];
    const doc = docOf([
      { ...absFrame('a', 10, 10, 20, 10), lockupId: 'lu-1' },
      { ...absFrame('b', 50, 10, 20, 10), lockupId: 'lu-1' },
    ], { lockups });
    expect(buildAlignDocument(doc, { frameIds: ['a'], kind: 'left', reference: 'auto' })).toBeNull();
  });

  it('no-op (already aligned) returns null (byte-identity)', () => {
    const doc = docOf([absFrame('a', 10, 10, 20, 10), absFrame('b', 10, 40, 20, 10)]);
    expect(buildAlignDocument(doc, { frameIds: ['a', 'b'], kind: 'left', reference: 'auto' })).toBeNull();
  });

  it('applies left align delta to absolute frames', () => {
    const doc = docOf([absFrame('a', 30, 10, 20, 10), absFrame('b', 50, 40, 20, 10)]);
    const built = buildAlignDocument(doc, { frameIds: ['a', 'b'], kind: 'left', reference: 'auto' });
    expect(built).not.toBeNull();
    const { document: nextDoc } = built!;
    const frames = nextDoc.pages![0]!.children as FrameData[];
    expect(frames.find(f => f.id === 'a')!.left).toBeCloseTo(30, 6);
    expect(frames.find(f => f.id === 'b')!.left).toBeCloseTo(30, 6);
    expect(built!.changes).toHaveLength(1);
  });

  it('applies fixed spacing distribute', () => {
    const doc = docOf([absFrame('a', 10, 10, 10, 10), absFrame('b', 60, 10, 10, 10)]);
    const built = buildDistributeDocument(doc, { frameIds: ['a', 'b'], kind: 'space-x', reference: 'auto', spacingMm: 5 });
    expect(built).not.toBeNull();
    const { document: nextDoc } = built!;
    const frames = nextDoc.pages![0]!.children as FrameData[];
    expect(frames.find(f => f.id === 'b')!.left).toBeCloseTo(25, 6);
  });

  it('rejects frames on different spread rows for distribute', () => {
    const pages: PageData[] = [
      { id: 'p1', pageNumber: 1, width: 200, height: 300, columns: 4, gap: 0, paragraphStyle: {}, textStyle: {}, children: [absFrame('a', 10, 10, 20, 10), absFrame('b', 50, 10, 20, 10), absFrame('c', 90, 10, 20, 10)] },
      { id: 'p2', pageNumber: 3, width: 200, height: 300, columns: 4, gap: 0, paragraphStyle: {}, textStyle: {}, children: [absFrame('d', 10, 10, 20, 10)] },
    ];
    const doc: DocumentData = {
      width: 200, height: 300, columns: 4, gap: 0, paragraphStyle: {}, textStyle: {}, spreadPages: 2, pages,
    };
    // p1(pages 1,2) row 0, p2(page 3) row 1 → different rows
    expect(buildDistributeDocument(doc, { frameIds: ['a', 'b', 'd'], kind: 'space-x', reference: 'auto' })).toBeNull();
  });

  it('convert-absolute converts static to absolute mm and applies margin delta', () => {
    // page paddingLeft 10, 4 cols gap 0 → col width 45. static frame left=1 (relLeft 55).
    const doc = docOf([{ type: 'frame', id: 's', left: 1, top: 0, width: 2, height: 2 }]);
    const built = buildAlignDocument(doc, { frameIds: ['s'], kind: 'left', reference: 'auto', staticPolicy: 'convert-absolute' });
    expect(built).not.toBeNull();
    const { document: nextDoc } = built!;
    const frame = (nextDoc.pages![0]!.children as FrameData[]).find(f => f.id === 's')!;
    expect(frame.position).toBe('absolute');
    // margin box left = paddingLeft = 10
    expect(frame.left).toBeCloseTo(10, 4);
    expect(frame.width).toBeCloseTo(90, 4); // 2 columns × 45
  });

  it('static lockup moves members by uniform (dCol, dLine) — internal offset preserved', () => {
    const lockups: LockupData[] = [{ uid: 'lu', parentId: 'p1', memberIds: ['a', 'b'] }];
    const doc = docOf([
      { type: 'frame', id: 'a', left: 1, top: 0, width: 1, height: 1, lockupId: 'lu' },
      { type: 'frame', id: 'b', left: 2, top: 0, width: 1, height: 1, lockupId: 'lu' },
      absFrame('c', 10, 10, 20, 10),
    ], { lockups });
    const built = buildAlignDocument(doc, { frameIds: ['a', 'b', 'c'], kind: 'left', reference: 'auto' });
    expect(built).not.toBeNull();
    const { document: nextDoc } = built!;
    const frames = nextDoc.pages![0]!.children as FrameData[];
    const a = frames.find(f => f.id === 'a')!;
    const b = frames.find(f => f.id === 'b')!;
    // lockup은 균일 시프트 → 내부 상대 오프셋 보존
    expect(b.left - a.left).toBe(1);
  });

  it('multi-page margin align uses each unit own margin box (not units[0])', () => {
    const pages: PageData[] = [
      { id: 'p1', pageNumber: 1, width: 200, height: 300, paddingLeft: 10, paddingRight: 10, columns: 4, gap: 0, paragraphStyle: {}, textStyle: {}, children: [absFrame('a', 80, 10, 20, 10)] },
      { id: 'p2', pageNumber: 2, width: 200, height: 300, paddingLeft: 30, paddingRight: 10, columns: 4, gap: 0, paragraphStyle: {}, textStyle: {}, children: [absFrame('b', 80, 10, 20, 10)] },
    ];
    const doc: DocumentData = { width: 200, height: 300, columns: 4, gap: 0, paragraphStyle: {}, textStyle: {}, spreadPages: 1, pages };
    const built = buildAlignDocument(doc, { frameIds: ['a', 'b'], kind: 'left', reference: 'margin' });
    expect(built).not.toBeNull();
    const { document: nextDoc } = built!;
    const a = (nextDoc.pages![0]!.children as FrameData[]).find(f => f.id === 'a')!;
    const b = (nextDoc.pages![1]!.children as FrameData[]).find(f => f.id === 'b')!;
    // a는 p1 여백(paddingLeft 10)에, b는 p2 여백(paddingLeft 30)에 정렬
    expect(a.left).toBeCloseTo(10, 4);
    expect(b.left).toBeCloseTo(30, 4);
  });

  it('crossPage span vertical align preserves the descriptor (no loss)', () => {
    const spanFrame: FrameData = {
      type: 'frame',
      id: 'span',
      left: 1,
      top: 2,
      width: 3,
      height: 2,
      crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
    };
    const pages: PageData[] = [
      { id: 'p1', pageNumber: 1, width: 200, height: 300, paddingLeft: 10, paddingRight: 10, columns: 4, gap: 0, paragraphStyle: { lineGap: 1.25 }, textStyle: { fontSize: 4 }, children: [spanFrame] },
      { id: 'p2', pageNumber: 2, width: 200, height: 300, paddingLeft: 10, paddingRight: 10, columns: 4, gap: 0, paragraphStyle: { lineGap: 1.25 }, textStyle: { fontSize: 4 }, children: [] },
    ];
    const doc: DocumentData = { width: 200, height: 300, columns: 4, gap: 0, paragraphStyle: { lineGap: 1.25 }, textStyle: { fontSize: 4 }, spreadPages: 2, pages };
    const built = buildAlignDocument(doc, { frameIds: ['span'], kind: 'top', reference: 'auto' });
    expect(built).not.toBeNull();
    const { document: nextDoc } = built!;
    const frame = (nextDoc.pages![0]!.children as FrameData[]).find(f => f.id === 'span')!;
    // 수직(top) 이동은 descriptor를 보존해야 한다
    expect(frame.crossPage).toBeDefined();
    expect(frame.crossPage!.destCount).toBe(1);
  });

  it('crossPage span horizontal align re-encodes via encodeSpanDrop (descriptor not lost)', () => {
    const spanFrame: FrameData = {
      type: 'frame',
      id: 'span',
      left: 1,
      top: 0,
      width: 3,
      height: 2,
      crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
    };
    const pages: PageData[] = [
      { id: 'p1', pageNumber: 1, width: 200, height: 300, paddingLeft: 10, paddingRight: 10, columns: 4, gap: 0, paragraphStyle: { lineGap: 1.25 }, textStyle: { fontSize: 4 }, children: [spanFrame] },
      { id: 'p2', pageNumber: 2, width: 200, height: 300, paddingLeft: 10, paddingRight: 10, columns: 4, gap: 0, paragraphStyle: { lineGap: 1.25 }, textStyle: { fontSize: 4 }, children: [] },
    ];
    const doc: DocumentData = { width: 200, height: 300, columns: 4, gap: 0, paragraphStyle: { lineGap: 1.25 }, textStyle: { fontSize: 4 }, spreadPages: 2, slotMode: 'positional', pages };
    const built = buildAlignDocument(doc, { frameIds: ['span'], kind: 'left', reference: 'auto' });
    expect(built).not.toBeNull();
    const { document: nextDoc } = built!;
    const frame = (nextDoc.pages![0]!.children as FrameData[]).find(f => f.id === 'span');
    expect(frame).toBeDefined();
    // 수평 이동은 encodeSpanDrop으로 재인코딩 — descriptor가 유실되지 않는다
    expect(frame!.crossPage).toBeDefined();
  });

  it('absolute frame with paddingLeft > 0 moves left by delta (no double-add)', () => {
    const doc = docOf([
      { ...absFrame('a', 10, 10, 20, 10), paddingLeft: 5 },
      absFrame('b', 50, 40, 20, 10),
    ]);
    const built = buildAlignDocument(doc, { frameIds: ['a', 'b'], kind: 'left', reference: 'auto' });
    expect(built).not.toBeNull();
    const { document: nextDoc } = built!;
    const a = (nextDoc.pages![0]!.children as FrameData[]).find(f => f.id === 'a')!;
    const b = (nextDoc.pages![0]!.children as FrameData[]).find(f => f.id === 'b')!;
    // a의 AABB left = paddingLeft(5) + left(10) = 15 → selection union left = 15
    // a는 이미 AABB left 15 → left는 10 유지(패딩 이중 가감 없음), b는 15로 이동
    expect(a.left).toBeCloseTo(10, 4);
    expect(b.left).toBeCloseTo(15, 4);
  });

  it('spread align reparents frames crossing the page boundary', () => {
    const pages: PageData[] = [
      { id: 'p1', pageNumber: 1, width: 200, height: 300, columns: 4, gap: 0, paragraphStyle: {}, textStyle: {}, children: [absFrame('a', 180, 10, 20, 10), absFrame('b', 10, 10, 20, 10)] },
      { id: 'p2', pageNumber: 2, width: 200, height: 300, columns: 4, gap: 0, paragraphStyle: {}, textStyle: {}, children: [] },
    ];
    const doc: DocumentData = { width: 200, height: 300, columns: 4, gap: 0, paragraphStyle: {}, textStyle: {}, spreadPages: 2, slotMode: 'positional', pages };
    const built = buildAlignDocument(doc, { frameIds: ['a', 'b'], kind: 'right', reference: 'spread' });
    expect(built).not.toBeNull();
    const { document: nextDoc } = built!;
    // 오른쪽 맞춤(spread) → 우단 400으로 이동 → page 2(200..400)로 재부모
    const p1Children = nextDoc.pages![0]!.children as FrameData[];
    const p2Children = nextDoc.pages![1]!.children as FrameData[];
    expect(p1Children.find(f => f.id === 'a')).toBeUndefined();
    expect(p1Children.find(f => f.id === 'b')).toBeUndefined();
    expect(p2Children.find(f => f.id === 'a')).toBeDefined();
    expect(p2Children.find(f => f.id === 'b')).toBeDefined();
    // page-local left = 380(row-local) - 200(page2 leftMm) = 180
    expect(p2Children.find(f => f.id === 'a')!.left).toBeCloseTo(180, 4);
  });

  it('absolute crossPage span uses full span width (center-x align moves correctly)', () => {
    const spanFrame: FrameData = {
      type: 'frame', id: 'span', position: 'absolute',
      left: 50, top: 10, width: 150, height: 40,
      crossPage: { direction: 'next', destCount: 1, destWidthMm: 50 },
    };
    const pages: PageData[] = [
      { id: 'p1', pageNumber: 1, width: 200, height: 300, paddingLeft: 10, paddingRight: 10, columns: 4, gap: 0, paragraphStyle: {}, textStyle: {}, children: [spanFrame] },
      { id: 'p2', pageNumber: 2, width: 200, height: 300, paddingLeft: 10, paddingRight: 10, columns: 4, gap: 0, paragraphStyle: {}, textStyle: {}, children: [] },
    ];
    const doc: DocumentData = { width: 200, height: 300, columns: 4, gap: 0, paragraphStyle: {}, textStyle: {}, spreadPages: 2, slotMode: 'positional', pages };
    // 걸침 전체 폭(소유 190 + 도착 destWidthMm 50)을 반영해 center-x 수평 이동이 실행되어야 한다.
    const built = buildAlignDocument(doc, { frameIds: ['span'], kind: 'center-x', reference: 'auto' });
    expect(built).not.toBeNull();
    const { document: nextDoc } = built!;
    const frame = (nextDoc.pages![0]!.children as FrameData[]).find(f => f.id === 'span');
    expect(frame).toBeDefined();
    expect(frame!.crossPage).toBeDefined();
    // center-x 정렬로 왼쪽(50 → 여백 중심 방향)으로 이동해야 한다
    expect(frame!.left).toBeLessThan(50);
  });

  it('distribute with margin reference resolves the margin box (not null)', () => {
    const doc = docOf([
      absFrame('a', 10, 10, 10, 10),
      absFrame('b', 30, 10, 10, 10),
      absFrame('c', 50, 10, 10, 10),
    ]);
    const built = buildDistributeDocument(doc, { frameIds: ['a', 'b', 'c'], kind: 'space-x', reference: 'margin' });
    expect(built).not.toBeNull();
    const { document: nextDoc } = built!;
    const frames = nextDoc.pages![0]!.children as FrameData[];
    // 여백 박스(left 10, width 180) 내 균등 분배 → 간격 (180-30)/2 = 75
    expect(frames.find(f => f.id === 'a')!.left).toBeCloseTo(10, 4);
    expect(frames.find(f => f.id === 'b')!.left).toBeCloseTo(95, 4);
    expect(frames.find(f => f.id === 'c')!.left).toBeCloseTo(180, 4);
  });

  it('distribute with page reference resolves the trim box (not null)', () => {
    const doc = docOf([
      absFrame('a', 10, 10, 10, 10),
      absFrame('b', 30, 10, 10, 10),
      absFrame('c', 50, 10, 10, 10),
    ]);
    const built = buildDistributeDocument(doc, { frameIds: ['a', 'b', 'c'], kind: 'space-x', reference: 'page' });
    expect(built).not.toBeNull();
    const { document: nextDoc } = built!;
    const frames = nextDoc.pages![0]!.children as FrameData[];
    // 트림 박스(left 0, width 200) 내 균등 분배 → 간격 (200-30)/2 = 85
    expect(frames.find(f => f.id === 'a')!.left).toBeCloseTo(0, 4);
    expect(frames.find(f => f.id === 'b')!.left).toBeCloseTo(95, 4);
    expect(frames.find(f => f.id === 'c')!.left).toBeCloseTo(190, 4);
  });

  it('rejects _masterProjected frames', () => {
    const doc = docOf([
      { ...absFrame('a', 10, 10, 20, 10), _masterProjected: true },
      absFrame('b', 50, 10, 20, 10),
    ]);
    expect(buildAlignDocument(doc, { frameIds: ['a', 'b'], kind: 'left', reference: 'auto' })).toBeNull();
  });

  it('aligns nested child frames within parent container (margin/selection)', () => {
    const parent: FrameData = {
      ...absFrame('parent', 20, 20, 100, 80),
      paddingLeft: 5,
      paddingRight: 5,
      paddingTop: 5,
      paddingBottom: 5,
      children: [
        absFrame('c1', 10, 10, 20, 10),
        absFrame('c2', 40, 20, 20, 10),
      ],
    };
    const doc = docOf([parent]);
    const built = buildAlignDocument(doc, { frameIds: ['c1', 'c2'], kind: 'left', reference: 'selection' });
    expect(built).not.toBeNull();
    const { document: nextDoc1 } = built!;
    const updatedParent = (nextDoc1.pages![0]!.children as FrameData[])[0]!;
    const children = updatedParent.children as FrameData[];
    expect(children.find(c => c.id === 'c1')!.left).toBeCloseTo(10, 4);
    expect(children.find(c => c.id === 'c2')!.left).toBeCloseTo(10, 4);

    // single nested child align to margin (parent paddingLeft = 5 → left = 5)
    const builtMargin = buildAlignDocument(doc, { frameIds: ['c2'], kind: 'left', reference: 'margin' });
    expect(builtMargin).not.toBeNull();
    const { document: nextDoc2 } = builtMargin!;
    const updatedParent2 = (nextDoc2.pages![0]!.children as FrameData[])[0]!;
    const children2 = updatedParent2.children as FrameData[];
    expect(children2.find(c => c.id === 'c2')!.left).toBeCloseTo(5, 4);

    // single nested child align to page (parent outer edge → left = 0)
    const builtPage = buildAlignDocument(doc, { frameIds: ['c2'], kind: 'left', reference: 'page' });
    expect(builtPage).not.toBeNull();
    const { document: nextDoc3 } = builtPage!;
    const updatedParent3 = (nextDoc3.pages![0]!.children as FrameData[])[0]!;
    const children3 = updatedParent3.children as FrameData[];
    expect(children3.find(c => c.id === 'c2')!.left).toBeCloseTo(0, 4);
  });

  it('rejects distribute with margin reference across different pages', () => {
    const pages: PageData[] = [
      { id: 'p1', pageNumber: 1, width: 200, height: 300, paddingLeft: 10, paddingRight: 10, columns: 4, gap: 0, paragraphStyle: {}, textStyle: {}, children: [absFrame('a', 10, 10, 10, 10), absFrame('b', 30, 10, 10, 10)] },
      { id: 'p2', pageNumber: 2, width: 200, height: 300, paddingLeft: 10, paddingRight: 10, columns: 4, gap: 0, paragraphStyle: {}, textStyle: {}, children: [absFrame('c', 50, 10, 10, 10)] },
    ];
    const doc: DocumentData = { width: 200, height: 300, columns: 4, gap: 0, paragraphStyle: {}, textStyle: {}, spreadPages: 2, slotMode: 'positional', pages };
    expect(buildDistributeDocument(doc, { frameIds: ['a', 'b', 'c'], kind: 'space-x', reference: 'margin' })).toBeNull();
  });

  it('reparenting across spread boundary accounts for frame paddingLeft', () => {
    // p2(x=200..400)의 프레임 b는 paddingLeft=5, left=10 → 시각 원점 rowLeft = 215.
    // p2의 프레임 a는 left=2, paddingLeft=0 → 시각 원점 rowLeft = 202.
    // left 맞춤(selection) → b의 시각 원점이 202로 이동 → b.left = -3이지만
    // visualRowLeft = 200 + 5 + (-3) = 202 >= 200이므로 p2에 그대로 남아야 한다.
    const pages: PageData[] = [
      { id: 'p1', pageNumber: 1, width: 200, height: 300, columns: 4, gap: 0, paragraphStyle: {}, textStyle: {}, children: [] },
      {
        id: 'p2',
        pageNumber: 2,
        width: 200,
        height: 300,
        columns: 4,
        gap: 0,
        paragraphStyle: {},
        textStyle: {},
        children: [
          absFrame('a', 2, 10, 20, 10),
          { ...absFrame('b', 10, 30, 20, 10), paddingLeft: 5 },
        ],
      },
    ];
    const doc: DocumentData = { width: 200, height: 300, columns: 4, gap: 0, paragraphStyle: {}, textStyle: {}, spreadPages: 2, slotMode: 'positional', pages };
    const built = buildAlignDocument(doc, { frameIds: ['a', 'b'], kind: 'left', reference: 'selection' });
    expect(built).not.toBeNull();
    const { document: builtDoc } = built!;
    const p1Children = builtDoc.pages![0]!.children as FrameData[];
    const p2Children = builtDoc.pages![1]!.children as FrameData[];
    expect(p1Children.find(f => f.id === 'b')).toBeUndefined();
    const updatedB = p2Children.find(f => f.id === 'b')!;
    expect(updatedB).toBeDefined();
    expect(updatedB.left).toBeCloseTo(-3, 4);
  });

  it('keeps static crossPage span as static when staticPolicy is convert-absolute on vertical align', () => {
    const spanFrame: FrameData = {
      type: 'frame',
      id: 'span',
      position: 'static',
      left: 0,
      top: 0,
      width: 2,
      height: 2,
      crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
    };
    const pages: PageData[] = [
      { id: 'p1', pageNumber: 1, width: 200, height: 300, paddingTop: 10, paddingBottom: 10, columns: 4, gap: 0, paragraphStyle: { lineGap: 1.25 }, textStyle: { fontSize: 4 }, children: [spanFrame] },
      { id: 'p2', pageNumber: 2, width: 200, height: 300, paddingTop: 10, paddingBottom: 10, columns: 4, gap: 0, paragraphStyle: { lineGap: 1.25 }, textStyle: { fontSize: 4 }, children: [] },
    ];
    const doc: DocumentData = { width: 200, height: 300, columns: 4, gap: 0, paragraphStyle: { lineGap: 1.25 }, textStyle: { fontSize: 4 }, spreadPages: 2, slotMode: 'positional', pages };
    const built = buildAlignDocument(doc, { frameIds: ['span'], kind: 'bottom', reference: 'margin', staticPolicy: 'convert-absolute' });
    expect(built).not.toBeNull();
    const { document: builtDoc } = built!;
    const updated = (builtDoc.pages![0]!.children as FrameData[]).find(f => f.id === 'span')!;
    expect(updated.position).toBe('static');
    expect(updated.crossPage).toBeDefined();
    expect(updated.top).toBeGreaterThan(0);
  });

  it('preserves omitted optional fields (omit-when-* byte-identity) on updated frames', () => {
    const f1: FrameData = { type: 'frame', id: 'f1', left: 10, top: 10, width: 20, height: 10, position: 'absolute' };
    const f2: FrameData = { type: 'frame', id: 'f2', left: 50, top: 20, width: 20, height: 10, position: 'absolute' };
    const doc: DocumentData = {
      width: 200,
      height: 300,
      columns: 4,
      gap: 10,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontSize: 4 },
      pages: [{ id: 'p1', width: 200, height: 300, paddingLeft: 10, paddingRight: 10, paddingTop: 10, paddingBottom: 10, columns: 4, gap: 10, paragraphStyle: { lineGap: 1.25 }, textStyle: { fontSize: 4 }, children: [f1, f2] }],
    };
    const built = buildAlignDocument(doc, { frameIds: ['f1', 'f2'], kind: 'left', reference: 'selection' });
    expect(built).not.toBeNull();
    const { document: builtDoc } = built!;
    const updatedF2 = (builtDoc.pages![0]!.children as FrameData[]).find(f => f.id === 'f2')!;
    expect(Object.keys(updatedF2).sort()).toEqual(Object.keys(f2).sort());
    expect(JSON.stringify(updatedF2)).toBe(JSON.stringify({ ...f2, left: 10 }));
  });

  it('subtracts paddingLeft/paddingTop when converting static frame with padding to absolute', () => {
    const s: FrameData = {
      type: 'frame',
      id: 's',
      left: 2,
      top: 0,
      width: 1,
      height: 4,
      position: 'static',
      paddingLeft: 5,
      paddingTop: 3,
    };
    const doc = docOf([s]);
    const built = buildAlignDocument(doc, {
      frameIds: ['s'],
      kind: 'left',
      reference: 'margin',
      staticPolicy: 'convert-absolute',
    });
    expect(built).not.toBeNull();
    const { document: builtDoc } = built!;
    const updated = (builtDoc.pages![0]!.children as FrameData[]).find(f => f.id === 's')!;
    expect(updated.position).toBe('absolute');
    // margin.left = 10, paddingLeft = 5 → FrameEngine.relLeft = paddingLeft + left = 10 → left = 5
    expect(updated.left).toBeCloseTo(5, 6);
    // static top=0 → relTop=10, dy=0, paddingTop=3 → FrameEngine.relTop = 3 + 7 = 10 → top = 7
    expect(updated.top).toBeCloseTo(7, 6);
  });

  it('preserves unrotated width/height when horizontally aligning a rotated crossPage span', () => {
    const span: FrameData = {
      type: 'frame',
      id: 'span-rot',
      left: 170,
      top: 40,
      width: 30,
      height: 20,
      position: 'absolute',
      rotation: 90,
      crossPage: { direction: 'next', destCount: 1, destWidthMm: 50 },
    };
    const doc: DocumentData = {
      width: 200,
      height: 300,
      columns: 4,
      gap: 10,
      spreadPages: 2,
      slotMode: 'positional',
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [
        { id: 'p1', pageNumber: 1, width: 200, height: 300, columns: 4, gap: 10, paragraphStyle: { lineGap: 1.25 }, textStyle: { fontFamily: 'sans-serif', fontSize: 4 }, children: [span] },
        { id: 'p2', pageNumber: 2, width: 200, height: 300, columns: 4, gap: 10, paragraphStyle: { lineGap: 1.25 }, textStyle: { fontFamily: 'sans-serif', fontSize: 4 }, children: [] },
      ],
    };
    const built = buildAlignDocument(doc, {
      frameIds: ['span-rot'],
      kind: 'center-x',
      reference: 'spread',
    });
    expect(built).not.toBeNull();
    const { document: builtDoc } = built!;
    const moved = (builtDoc.pages!.flatMap(p => p.children ?? []) as FrameData[]).find(f => f.id === 'span-rot')!;
    // 80×20 스팬의 높이는 20으로 유지되어야 한다 (회전 AABB 80으로 왜곡되지 않음).
    expect(moved.left).toBeCloseTo(160, 6);
    expect(moved.height).toBeCloseTo(20, 6);
    expect(moved.crossPage?.destWidthMm).toBeCloseTo(40, 6);
  });
});
