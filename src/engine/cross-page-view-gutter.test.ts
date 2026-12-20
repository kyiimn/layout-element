import { describe, expect, it } from 'vitest';
import type { DocumentData, FrameData, PageData } from '@/types';
import {
  buildRowTable,
  buildRowGutters,
  rowPagesOf,
  viewXToPhysicalX,
  physicalXToViewX,
  pageViewLeftMm,
  pageAtRowX,
  encodeSpanCollapse,
} from './cross-page-geometry';
import { pairGutterMm } from './bleed';
import { resolveCrossPage } from './cross-page-span';
import { DocumentEngine } from './document-engine';
import { PageEngine } from './page-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { ColorRegistryEngineImpl } from './color-registry-engine';

/**
 * bleed를 가진 테스트 페이지를 만든다.
 *
 * @param id - 페이지 id
 * @param pageNumber - 페이지 번호
 * @param bleed - 재단 여백 (mm)
 * @returns PageData
 * @throws 없음
 */
const pageOf = (
  id: string,
  pageNumber: number,
  bleed: { bleedTop?: number; bleedRight?: number; bleedBottom?: number; bleedLeft?: number } = {},
): PageData => ({
  id,
  pageNumber,
  width: 100,
  height: 200,
  columns: 4,
  gap: 0,
  paddingLeft: 0,
  paddingRight: 0,
  paddingTop: 0,
  paddingBottom: 0,
  paragraphStyle: {},
  textStyle: {},
  ...bleed,
});

/**
 * 두 면(인접) 행의 pos 오름차순 엔트리를 구축한다.
 *
 * @param pages - 페이지 배열 (pageNumber 1,2 순서)
 * @returns RowPageEntry[]
 * @throws 없음
 */
const rowOf = (pages: readonly PageData[]) => {
  const table = buildRowTable(
    { width: 100, height: 200, spread: 2, slotMode: 'positional', paragraphStyle: {}, textStyle: {} },
    [...pages],
  );
  const owner = table.get(1)!;
  return rowPagesOf(table, owner.pageNumber);
};

describe('pairGutterMm', () => {
  it('pages 모드 — 좌 bleedRight + 우 bleedLeft 합', () => {
    expect(pairGutterMm({ bleedRight: 3 }, { bleedLeft: 2 }, 'pages')).toBe(5);
  });

  it('비대칭 bleed (3 + 2 = 5)', () => {
    expect(pairGutterMm({ bleedRight: 3 }, { bleedLeft: 2 }, 'pages')).toBe(5);
  });

  it('spreads 모드 — 0', () => {
    expect(pairGutterMm({ bleedRight: 3 }, { bleedLeft: 2 }, 'spreads')).toBe(0);
  });

  it('bleed 0 — 0', () => {
    expect(pairGutterMm({ bleedRight: 0 }, { bleedLeft: 0 }, 'pages')).toBe(0);
  });

  it('음수/NaN bleed — 0 클램프', () => {
    expect(pairGutterMm({ bleedRight: -3 }, { bleedLeft: NaN }, 'pages')).toBe(0);
  });

  it('outputMode undefined — pages 기본값', () => {
    expect(pairGutterMm({ bleedRight: 3 }, { bleedLeft: 2 }, undefined)).toBe(5);
  });
});

describe('buildRowGutters', () => {
  it('인접 쌍 거터 합산 + cum 단조 + cum[0]=0', () => {
    const row = rowOf([
      pageOf('p1', 1, { bleedRight: 3 }),
      pageOf('p2', 2, { bleedLeft: 2 }),
    ]);
    const gutters = buildRowGutters(row, 'pages');
    expect(gutters.pair).toEqual([5]);
    expect(gutters.cum).toEqual([0, 5]);
  });

  it('비인접 슬롯(pos 차이 > 1) → 거터 0', () => {
    // page-number 모드(spread 3): 2번·4번은 같은 row 1의 pos 0·pos 2 — 비인접.
    const table = buildRowTable(
      { width: 100, height: 200, spread: 3, paragraphStyle: {}, textStyle: {} },
      [
        pageOf('p2', 2, { bleedRight: 3 }),
        pageOf('p4', 4, { bleedLeft: 2 }),
      ],
    );
    const row = rowPagesOf(table, 2);
    expect(row.length).toBe(2);
    const gutters = buildRowGutters(row, 'pages');
    expect(gutters.pair).toEqual([0]);
    expect(gutters.cum).toEqual([0, 0]);
  });

  it('단일 면 → 항등', () => {
    const row = rowOf([pageOf('p1', 1, { bleedRight: 3 })]);
    const gutters = buildRowGutters(row, 'pages');
    expect(gutters.pair).toEqual([]);
    expect(gutters.cum).toEqual([0]);
  });
});

describe('viewXToPhysicalX / physicalXToViewX / pageViewLeftMm', () => {
  const pages = () => rowOf([
    pageOf('p1', 1, { bleedRight: 3 }),
    pageOf('p2', 2, { bleedLeft: 2 }),
  ]);
  const gutters = () => buildRowGutters(pages(), 'pages');

  it('면 위 점 — 면0/면1 각각', () => {
    expect(viewXToPhysicalX(pages(), gutters(), 50)).toBeCloseTo(50, 5);
    expect(viewXToPhysicalX(pages(), gutters(), 150)).toBeCloseTo(145, 5);
  });

  it('면0 우단(view 100) → 물리 100 (pageAtRowX 면0)', () => {
    const row = pages();
    const phys = viewXToPhysicalX(row, gutters(), 100);
    expect(phys).toBeCloseTo(100, 5);
    expect(pageAtRowX(row, phys)?.pageNumber).toBe(1);
  });

  it('거터 내부(view 102) → leftMm[1] + EPS + 1e-3 단조 폴딩 + pageAtRowX 면1', () => {
    const row = pages();
    const phys = viewXToPhysicalX(row, gutters(), 102);
    expect(phys).toBeCloseTo(100 + 0.02 + 1e-3, 5);
    expect(pageAtRowX(row, phys)?.pageNumber).toBe(2);
  });

  it('면1 뷰 좌단(view 105) → 동일 폴딩 + pageAtRowX 면1 (경계 역전 없음)', () => {
    const row = pages();
    const phys = viewXToPhysicalX(row, gutters(), 105);
    expect(phys).toBeCloseTo(100 + 0.02 + 1e-3, 5);
    expect(pageAtRowX(row, phys)?.pageNumber).toBe(2);
  });

  it('면1 내부(view 106) → 물리 101', () => {
    expect(viewXToPhysicalX(pages(), gutters(), 106)).toBeCloseTo(101, 5);
  });

  it('단조성 스위프 — x1 < x2 ⇒ viewToPhys(x1) <= viewToPhys(x2)', () => {
    const row = pages();
    const g = gutters();
    let prev = -Infinity;
    for (let x = 0; x <= 210; x += 0.5) {
      const phys = viewXToPhysicalX(row, g, x);
      expect(phys).toBeGreaterThanOrEqual(prev);
      prev = phys;
    }
  });

  it('bleed 0 / spreads — 항등', () => {
    const row = rowOf([pageOf('p1', 1), pageOf('p2', 2)]);
    const g = buildRowGutters(row, 'pages');
    expect(viewXToPhysicalX(row, g, 130)).toBeCloseTo(130, 5);
    expect(physicalXToViewX(row, g, 130)).toBeCloseTo(130, 5);
  });

  it('3면 누적 거터 — cum 합산', () => {
    const table = buildRowTable(
      { width: 100, height: 200, spread: 3, slotMode: 'positional', paragraphStyle: {}, textStyle: {} },
      [
        pageOf('p1', 1, { bleedRight: 2 }),
        pageOf('p2', 2, { bleedRight: 2, bleedLeft: 2 }),
        pageOf('p3', 3, { bleedLeft: 2 }),
      ],
    );
    const row = rowPagesOf(table, 1);
    const g = buildRowGutters(row, 'pages');
    // 거터: p1-p2 = 2+2=4, p2-p3 = 2+2=4 → cum = [0,4,8]
    expect(g.cum).toEqual([0, 4, 8]);
  });

  it('왕복 항등 — physicalToView(viewToPhysical(x)) === x (면 내부 점)', () => {
    const row = pages();
    const g = gutters();
    for (const x of [50, 150, 190]) {
      expect(physicalXToViewX(row, g, viewXToPhysicalX(row, g, x))).toBeCloseTo(x, 5);
    }
  });

  it('pageViewLeftMm === leftMm + cum[k]', () => {
    const row = pages();
    const g = gutters();
    expect(pageViewLeftMm(row, g, 1)).toBeCloseTo(105, 5);
    expect(pageViewLeftMm(row, g, 0)).toBeCloseTo(0, 5);
  });
});

describe('resolveCrossPage gutters', () => {
  const pages = () => [
    pageOf('p1', 1, { bleedRight: 3 }),
    pageOf('p2', 2, { bleedLeft: 2 }),
  ];
  const docMeta = { width: 100, height: 200, spread: 2, slotMode: 'positional' as const, paragraphStyle: {}, textStyle: {} };
  const frame = (): FrameData => ({
    type: 'frame',
    left: 0,
    top: 0,
    width: 50,
    height: 10,
    position: 'absolute',
    paddingLeft: 0,
    paddingTop: 0,
    zIndex: 0,
    crossPage: { direction: 'next', destCount: 1, destWidthMm: 50 },
  });

  it('gutters 생략(물리) — 무갭 spanWidthMm', () => {
    const resolution = resolveCrossPage(docMeta, pages(), 0, frame());
    expect(resolution).not.toBeNull();
    expect(resolution!.spanWidthMm).toBeCloseTo(150, 5);
    expect(resolution!.offsets).toEqual([0, 100]);
  });

  it('gutters 전달(뷰) — spanWidthMm + offsets에 거터 반영', () => {
    const row = rowOf(pages());
    const gutters = buildRowGutters(row, 'pages');
    const resolution = resolveCrossPage(docMeta, pages(), 0, frame(), true, gutters);
    expect(resolution).not.toBeNull();
    expect(resolution!.spanWidthMm).toBeCloseTo(155, 5);
    expect(resolution!.offsets[0]).toBeCloseTo(0, 5);
    expect(resolution!.offsets[1]).toBeCloseTo(105, 5);
  });
});

describe('DocumentEngine.viewGutterEnabled', () => {
  const spanFrame = (): FrameData => ({
    type: 'frame',
    id: 'span',
    left: 0,
    top: 0,
    width: 50,
    height: 10,
    position: 'absolute',
    paddingLeft: 0,
    paddingTop: 0,
    zIndex: 0,
    crossPage: { direction: 'next', destCount: 1, destWidthMm: 50 },
  });

  const doc = (): DocumentData => ({
    pages: [
      pageOf('p1', 1, { bleedRight: 3 }),
      pageOf('p2', 2, { bleedLeft: 2 }),
    ],
    width: 100,
    height: 200,
    columns: 4,
    gap: 0,
    paragraphStyle: {},
    textStyle: {},
    spreadPages: 2,
    slotMode: 'positional',
  });

  const commit = (engine: DocumentEngine, data: DocumentData): void => {
    const font = FontLoaderEngineImpl.create();
    const color = ColorRegistryEngineImpl.create();
    const pageEngines = (data.pages ?? []).map((page, i) => {
      const pageEngine = PageEngine.create(
        { ...page, children: i === 0 ? [spanFrame()] : [] },
        font,
        color,
      );
      pageEngine.layout(i === 0 ? [spanFrame()] : []);
      return pageEngine;
    });
    engine.data = data;
    engine.adoptPageEngines(pageEngines);
    engine.layout();
  };

  it('기본 false — 스팬 렌더 폭이 무갭이다', () => {
    const engine = DocumentEngine.create(doc(), FontLoaderEngineImpl.create(), ColorRegistryEngineImpl.create());
    engine.crossPageSpan = true;
    commit(engine, doc());
    const span = engine.pageEngines[0].childFrameEngines[0].crossPageSpan;
    expect(span).not.toBeNull();
    expect(span!.spanWidthMm).toBeCloseTo(150, 5);
  });

  it('true + pages bleed — 스팬 렌더 폭에 뷰 거터 반영', () => {
    const engine = DocumentEngine.create(doc(), FontLoaderEngineImpl.create(), ColorRegistryEngineImpl.create());
    engine.crossPageSpan = true;
    engine.viewGutterEnabled = true;
    commit(engine, doc());
    const span = engine.pageEngines[0].childFrameEngines[0].crossPageSpan;
    expect(span).not.toBeNull();
    expect(span!.spanWidthMm).toBeCloseTo(155, 5);
  });

  it('true + spreads 모드 — 거터 0으로 복원', () => {
    const data = { ...doc(), outputMode: 'spreads' as const };
    const engine = DocumentEngine.create(data, FontLoaderEngineImpl.create(), ColorRegistryEngineImpl.create());
    engine.crossPageSpan = true;
    engine.viewGutterEnabled = true;
    commit(engine, data);
    const span = engine.pageEngines[0].childFrameEngines[0].crossPageSpan;
    expect(span).not.toBeNull();
    expect(span!.spanWidthMm).toBeCloseTo(150, 5);
  });

  it('기본 false — crossPagePrintSnippets 무갭 유지', () => {
    const engine = DocumentEngine.create(doc(), FontLoaderEngineImpl.create(), ColorRegistryEngineImpl.create());
    engine.crossPageSpan = true;
    commit(engine, doc());
    const snippets = engine.crossPagePrintSnippets;
    expect(snippets.length).toBe(1);
    expect(snippets[0].widthMm).toBeCloseTo(150, 5);
    expect(snippets[0].placements.length).toBe(2);
    expect(snippets[0].placements[1].deltaXMm).toBeCloseTo(-100, 5);
  });
});

describe('lineIndexAt Math.round 정규화 (I-4)', () => {
  it('0.51 × lineHeight Y → static 수렴 top = 1 (Math.floor이면 0)', () => {
    const row = rowOf([
      pageOf('p1', 1, { bleedRight: 3 }),
      pageOf('p2', 2, { bleedLeft: 2 }),
    ]);
    const lineHeight = row[0].gridCalculator.lineHeight;
    expect(lineHeight).toBeGreaterThan(0);
    const spanFrame: FrameData = {
      type: 'frame',
      left: 0,
      top: 0,
      width: 1,
      height: 2,
      position: 'static',
      zIndex: 0,
      crossPage: { direction: 'next', destCount: 1, destWidth: 1 },
    };
    const collapse = encodeSpanCollapse(row, 1, spanFrame, {
      left: 10,
      top: 0.51 * lineHeight,
      width: 40,
      height: 10,
    });
    expect(collapse).not.toBeNull();
    expect(collapse!.frameData.top).toBe(1);
  });

  it('0.49 × lineHeight Y → static 수렴 top = 0', () => {
    const row = rowOf([
      pageOf('p1', 1, { bleedRight: 3 }),
      pageOf('p2', 2, { bleedLeft: 2 }),
    ]);
    const lineHeight = row[0].gridCalculator.lineHeight;
    const spanFrame: FrameData = {
      type: 'frame',
      left: 0,
      top: 0,
      width: 1,
      height: 2,
      position: 'static',
      zIndex: 0,
      crossPage: { direction: 'next', destCount: 1, destWidth: 1 },
    };
    const collapse = encodeSpanCollapse(row, 1, spanFrame, {
      left: 10,
      top: 0.49 * lineHeight,
      width: 40,
      height: 10,
    });
    expect(collapse).not.toBeNull();
    expect(collapse!.frameData.top).toBe(0);
  });
});

describe('DocumentEngine foreignOverlays 뷰 거터 dx', () => {
  // p1: 대상 프레임(z0, 정적 전폭) · p2: 고-z 소스(절대, 좌향 확장으로 p1과 교차)
  const overlapDoc = (): DocumentData => ({
    pages: [
      {
        ...pageOf('p1', 1, { bleedRight: 3 }),
        children: [{ type: 'frame', id: 't1', left: 0, top: 0, width: 4, height: 8, position: 'static', zIndex: 0 }],
      },
      {
        ...pageOf('p2', 2, { bleedLeft: 2 }),
        children: [{ type: 'frame', id: 's2', position: 'absolute', left: -40, top: 0, width: 120, height: 20, zIndex: 5 }],
      },
    ],
    width: 100,
    height: 200,
    columns: 4,
    gap: 0,
    paragraphStyle: {},
    textStyle: {},
    spreadPages: 2,
    slotMode: 'positional',
  });

  const commit = (engine: DocumentEngine, data: DocumentData): void => {
    const font = FontLoaderEngineImpl.create();
    const color = ColorRegistryEngineImpl.create();
    const pageEngines = (data.pages ?? []).map((page) => {
      const pe = PageEngine.create(page, font, color);
      pe.layout(page.children ?? []);
      return pe;
    });
    engine.data = data;
    engine.adoptPageEngines(pageEngines);
    engine.layout();
  };

  const overlayAbsLeft = (engine: DocumentEngine): number | null => {
    const s2 = engine.pageEngines[0].foreignOverlays.find(o => o.data?.id === 's2');
    return s2 ? s2.absRect.absLeft : null;
  };

  it('viewGutterEnabled=false → foreign overlay dx 무갭', () => {
    const engine = DocumentEngine.create(overlapDoc(), FontLoaderEngineImpl.create(), ColorRegistryEngineImpl.create());
    engine.crossPageSpan = true;
    commit(engine, overlapDoc());
    // dx = (100 + 0) − (0 + 0) = 100, source absLeft −40 → 60
    expect(overlayAbsLeft(engine)).toBeCloseTo(60, 5);
  });

  it('viewGutterEnabled=true → foreign overlay dx에 거터(5) 반영', () => {
    const engine = DocumentEngine.create(overlapDoc(), FontLoaderEngineImpl.create(), ColorRegistryEngineImpl.create());
    engine.crossPageSpan = true;
    engine.viewGutterEnabled = true;
    commit(engine, overlapDoc());
    // dx = (100 + 5) − 0 = 105, source absLeft −40 → 65
    expect(overlayAbsLeft(engine)).toBeCloseTo(65, 5);
  });

  it('viewGutterEnabled=true + spreads → 거터 0 복원 (토폴로지 재열거)', () => {
    const data = { ...overlapDoc(), outputMode: 'spreads' as const };
    const engine = DocumentEngine.create(data, FontLoaderEngineImpl.create(), ColorRegistryEngineImpl.create());
    engine.crossPageSpan = true;
    engine.viewGutterEnabled = true;
    commit(engine, data);
    expect(overlayAbsLeft(engine)).toBeCloseTo(60, 5);
  });
});
