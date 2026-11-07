/**
 * 회전 프레임 자동 걸침 Node 검증 (CROSS_PAGE_FRAME.md §14 — R4 R-1/R-2/R-4/D3).
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-rotation.mjs
 * ```
 */
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const ttfBase64 = readFileSync(resolve(pkgRoot, 'examples/fonts/KMIBMyoungjo.ttf')).toString('base64');

const { FontLoaderEngineImpl } = await import('../src/engine/font-loader-engine.ts');
const { ColorRegistryEngineImpl } = await import('../src/engine/color-registry-engine.ts');
const { PageEngine } = await import('../src/engine/page-engine.ts');
const { DocumentEngine } = await import('../src/engine/document-engine.ts');

const fontLoader = FontLoaderEngineImpl.create();
await fontLoader.init([{ family: 'Myoungjo', base64Data: ttfBase64 }]);
const colorRegistry = ColorRegistryEngineImpl.create();
colorRegistry.init({});

let passed = 0;
const failures = [];
const check = (name, cond, detail = '') => {
  if (cond) { passed++; console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};
const near = (a, b, tol = 1e-4) => Math.abs(a - b) <= tol;
const TEXT = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허'.repeat(4);

function page(pageNumber, children) {
  return {
    id: `rot-p${pageNumber}`, pageNumber, width: 190, height: 260, columns: 6, gap: 3,
    paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
    paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    children,
  };
}

function build(pages) {
  const docData = {
    id: 'rot-doc', pages, width: 190, height: 260, columns: 6, gap: 3,
    pageStart: 'left', spreadPages: 2,
    paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
  };
  const pageEngines = pages.map(p => {
    const pe = PageEngine.create(p, fontLoader, colorRegistry, 3.78);
    pe.layout(p.children ?? []);
    return pe;
  });
  const docEngine = DocumentEngine.create(docData, fontLoader, colorRegistry, 3.78);
  docEngine.adoptPageEngines(pageEngines);
  docEngine.crossPageSpan = true;
  docEngine.layout();
  return { docEngine, pageEngines };
}

console.log('1. 회전 쿼드 2면 자동 걸침 (R-1/R-2)');
const forwardPages = [
  page(1, [{
    type: 'frame', id: 'rot-cross', position: 'absolute',
    left: 15, top: 40, width: 140, height: 200, rotation: 35, zIndex: 0,
    children: { type: 'text-frame', id: 'rot-cross-text', content: TEXT },
  }]),
  page(2, []),
];
const fwd = build(forwardPages);
const rotEngine = fwd.pageEngines[0].childFrameEngines[0];
{
  check('자동 걸침 적용', rotEngine.crossPageSpan !== null);
  check('렌더 rect = 선언 rect (폭 오버라이드 없음, R-4)', near(rotEngine.crossPageSpan.renderRect.left, 15) && near(rotEngine.crossPageSpan.spanWidthMm, 140), `left=${rotEngine.crossPageSpan?.renderRect.left} w=${rotEngine.crossPageSpan?.spanWidthMm}`);
  check('소유 면 = 선언 부모 면 (page1)', fwd.pageEngines[0].crossPageInbound.length === 1 && fwd.pageEngines[1].crossPageInbound.length === 1);
  check('레지스트리 zIndex >= 1', fwd.pageEngines[1].crossPageInbound[0]?.zIndex >= 1, `${fwd.pageEngines[1].crossPageInbound[0]?.zIndex}`);
  check('composite 없음 (프레임 로컬 단, R-3)', rotEngine.crossPageSpan.composite === undefined);
  check('absolute 선언 단 = [width]', rotEngine.gridCalculator.columnWidth.length === 1, `n=${rotEngine.gridCalculator.columnWidth.length}`);
}

console.log('2. D3 — descriptor + rotation → descriptor 소거 + 자동 걸침');
{
  const pages = JSON.parse(JSON.stringify(forwardPages));
  pages[0].children[0].crossPage = { direction: 'next', destCount: 1, destWidth: 2 };
  const d3 = build(pages);
  const frame = d3.pageEngines[0].childFrameEngines[0];
  check('descriptor 소거됨', frame.data.crossPage === undefined);
  check('자동 걸침은 유지', frame.crossPageSpan !== null);
  check('레지스트리 유지', d3.pageEngines[1].crossPageInbound.length === 1);
}

console.log('3. 1면 내 회전 → 걸침 없음');
{
  const pages = [
    page(1, [{
      type: 'frame', id: 'rot-inside', position: 'absolute',
      left: 20, top: 20, width: 40, height: 40, rotation: 10, zIndex: 0,
      children: { type: 'text-frame', id: 'rot-inside-text', content: TEXT },
    }]),
    page(2, []),
  ];
  const inside = build(pages);
  const frame = inside.pageEngines[0].childFrameEngines[0];
  check('스팬 없음', frame.crossPageSpan === null);
  check('레지스트리 없음', inside.pageEngines[0].crossPageInbound.length === 0 && inside.pageEngines[1].crossPageInbound.length === 0);
}

console.log('4. 역방향 회전 소스 오버랩 (AABB 병진)');
{
  const pages = [
    page(1, [
      { type: 'frame', id: 'p1-low', left: 4, top: 20, width: 2, height: 10, zIndex: 0, children: { type: 'text-frame', id: 'p1-low-text', content: TEXT } },
    ]),
    page(2, [{
      type: 'frame', id: 'rot-rev', position: 'absolute',
      left: -60, top: 40, width: 120, height: 100, rotation: 20, zIndex: 5,
      children: { type: 'text-frame', id: 'rot-rev-text', content: TEXT },
    }]),
  ];
  const rev = build(pages);
  const foreign = rev.pageEngines[0].foreignOverlays;
  check('p1에 회전 소스 주입', foreign.length === 1, `n=${foreign.length}`);
  const wrapper = foreign[0];
  const sourceAabb = rev.pageEngines[1].childFrameEngines[0].rotatedAabbOf();
  check('래퍼 AABB가 p1 로컬로 병진(Δ190)', wrapper && near(wrapper.rotatedAabbOf().absLeft, sourceAabb.absLeft + 190, 0.01), `${wrapper?.rotatedAabbOf().absLeft?.toFixed(2)} vs ${(sourceAabb.absLeft + 190).toFixed(2)}`);
  const lowText = rev.docEngine.findEngineById('p1-low-text');
  check('저-z 텍스트가 회전 소스 회피', (lowText?.data?.overlayEngines ?? []).some(w => w._source?.data?.id === 'rot-rev'));
}

console.log('5. sticky 클린업');
{
  const pages = [
    page(1, [{
      type: 'frame', id: 'rot-clean', position: 'absolute',
      left: 15, top: 40, width: 140, height: 200, rotation: 35, zIndex: 0,
      children: { type: 'text-frame', id: 'rot-clean-text', content: TEXT },
    }]),
    page(2, []),
  ];
  const { docEngine, pageEngines } = build(pages);
  check('적용 상태', pageEngines[0].childFrameEngines[0].crossPageSpan !== null);
  docEngine.crossPageSpan = false;
  docEngine.layout();
  check('스팬 해제', pageEngines[0].childFrameEngines[0].crossPageSpan === null);
  check('레지스트리 클린업', pageEngines[0].crossPageInbound.length === 0 && pageEngines[1].crossPageInbound.length === 0);
}

console.log('6. 우→좌 회전 자동 걸침 (M7)');
{
  const pages = [
    page(1, []),
    page(2, [{
      type: 'frame', id: 'rot-leftward', position: 'absolute',
      left: -60, top: 40, width: 120, height: 100, rotation: 20, zIndex: 1,
      children: { type: 'text-frame', id: 'rot-leftward-text', content: TEXT },
    }]),
  ];
  const lw = build(pages);
  const frame = lw.pageEngines[1].childFrameEngines[0];
  check('우→좌 회전 스팬 활성', frame.crossPageSpan !== null);
  check('소유 면(page2) 레지스트리 등록', lw.pageEngines[1].crossPageInbound.length >= 1);
  check('좌측 면(page1) 레지스트리 등록', lw.pageEngines[0].crossPageInbound.length >= 1, `n=${lw.pageEngines[0].crossPageInbound.length}`);
  const owners = new Set([...lw.pageEngines[0].crossPageInbound, ...lw.pageEngines[1].crossPageInbound].map(e => e.ownerPageNumber));
  check('ownerPageNumber = 2 (선언 부모 면)', owners.size === 1 && owners.has(2), JSON.stringify([...owners]));
}

console.log('');
if (failures.length > 0) {
  console.log(`FAILURES: ${failures.join(', ')}`);
  console.log(`=== Results: ${passed} passed, ${failures.length} failed ===`);
  process.exit(1);
}
console.log(`=== Results: ${passed} passed, 0 failed ===`);
