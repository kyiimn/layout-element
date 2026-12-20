/**
 * 회전 프레임 descriptor 걸침 Node 검증 (회전 걸침 단일화 — b안).
 *
 * 회전은 표시 파라미터(EDITING_LAYOUT.md § 9.1.0 RC-6)다. 걸침 descriptor(destCount/destWidth)는
 * S-공간 선언이며 회전과 무관하므로, 회전 프레임도 비회전과 동일한 descriptor 경로로
 * 걸침을 해석한다(SAT `resolveRotatedCrossPage`는 제거).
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
    slotMode: 'positional', spreadPages: 2,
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

// 절대 스팬 기하: left=15, destWidthMm=60 → spanWidth = 190(면 피치) + (10 + 60) - 15 = 245.
console.log('1. 회전 프레임 descriptor 걸침 (단일화 — 가드 제거)');
const forwardPages = [
  page(1, [{
    type: 'frame', id: 'rot-cross', position: 'absolute',
    left: 15, top: 40, width: 140, height: 200, rotation: 35, zIndex: 0,
    crossPage: { direction: 'next', destCount: 1, destWidthMm: 60 },
    children: { type: 'text-frame', id: 'rot-cross-text', content: TEXT },
  }]),
  page(2, []),
];
const fwd = build(forwardPages);
const rotEngine = fwd.pageEngines[0].childFrameEngines[0];
{
  check('걸침 적용 (rotation 무관)', rotEngine.crossPageSpan !== null);
  check('렌더 rect = 선언 스팬 기하 (좌단 15)', near(rotEngine.crossPageSpan.renderRect.left, 15), `left=${rotEngine.crossPageSpan?.renderRect.left}`);
  check('스팬 폭 = 면 피치 + 종점 (245)', near(rotEngine.crossPageSpan.spanWidthMm, 245), `w=${rotEngine.crossPageSpan?.spanWidthMm}`);
  check('descriptor 보존 (D3 소거 제거)', rotEngine.data.crossPage?.destCount === 1, JSON.stringify(rotEngine.data.crossPage));
  check('rotation 보존 (표시 파라미터)', rotEngine.data.rotation === 35, `rot=${rotEngine.data.rotation}`);
  check('소유 면 = 선언 부모 면 (page1)', fwd.pageEngines[0].crossPageInbound.length === 1 && fwd.pageEngines[1].crossPageInbound.length === 1);
  check('레지스트리 zIndex >= 1', fwd.pageEngines[1].crossPageInbound[0]?.zIndex >= 1, `${fwd.pageEngines[1].crossPageInbound[0]?.zIndex}`);
  check('레지스트리 rotationDeg 전달', fwd.pageEngines[1].crossPageInbound[0]?.rotationDeg === 35, `rot=${fwd.pageEngines[1].crossPageInbound[0]?.rotationDeg}`);
  check('absolute 선언 단 = [spanWidthMm]', rotEngine.gridCalculator.columnWidth.length === 1, `n=${rotEngine.gridCalculator.columnWidth.length}`);
}

console.log('2. 회전 프레임 descriptor 없음 → 걸침 없음 (SAT 제거)');
{
  const pages = [
    page(1, [{
      type: 'frame', id: 'rot-inside', position: 'absolute',
      left: 15, top: 40, width: 140, height: 200, rotation: 35, zIndex: 0,
      children: { type: 'text-frame', id: 'rot-inside-text', content: TEXT },
    }]),
    page(2, []),
  ];
  const inside = build(pages);
  const frame = inside.pageEngines[0].childFrameEngines[0];
  check('스팬 없음', frame.crossPageSpan === null);
  check('레지스트리 없음', inside.pageEngines[0].crossPageInbound.length === 0 && inside.pageEngines[1].crossPageInbound.length === 0);
}

console.log('3. 회전 스팬 print 스니펫 rotationDeg 전달');
{
  const snippets = fwd.docEngine.crossPagePrintSnippets;
  check('스니펫 1개', snippets.length === 1, `n=${snippets.length}`);
  check('스니펫 rotationDeg = 35', snippets[0]?.rotationDeg === 35, `rot=${snippets[0]?.rotationDeg}`);
  check('스니펫 면 배치 2개', snippets[0]?.placements.length === 2, `n=${snippets[0]?.placements.length}`);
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
      crossPage: { direction: 'next', destCount: 1, destWidthMm: 60 },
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

console.log('');
if (failures.length > 0) {
  console.log(`FAILURES: ${failures.join(', ')}`);
  console.log(`=== Results: ${passed} passed, ${failures.length} failed ===`);
  process.exit(1);
}
console.log(`=== Results: ${passed} passed, 0 failed ===`);
