/**
 * 걸침 오버랩 Node 검증 (CROSS_PAGE_FRAME.md §11 — G-5).
 *
 * 양방향 대칭 쌍(정방향·역방향·스팬×스팬), z 타이 무회피, 표 셀 내부 텍스트
 * 회피, 토폴로지 캐시(재레이아웃 시 목록 참조 유지), sticky 클린업을 단언한다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-overlap-node.mjs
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
function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures.push(name);
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const TEXT = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허'.repeat(4);

function textFrame(id, text = TEXT) {
  return { type: 'text-frame', id, content: text };
}

function page(pageNumber, children) {
  return {
    id: `op-p${pageNumber}`,
    pageNumber,
    width: 190,
    height: 260,
    columns: 6,
    gap: 3,
    paddingTop: 10,
    paddingRight: 10,
    paddingBottom: 10,
    paddingLeft: 10,
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
    textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    children,
  };
}

function cellTable() {
  return {
    type: 'frame',
    id: 'p1-table',
    left: 3,
    top: 5,
    width: 2,
    height: 6,
    zIndex: 0,
    children: {
      type: 'table',
      id: 'p1-table-engine',
      children: [{
        type: 'tr',
        height: 6,
        children: [{
          type: 'td',
          children: [{
            type: 'frame',
            id: 'p1-cell-frame',
            left: 0, top: 0, width: 1, height: 1,
            children: textFrame('p1-cell-text'),
          }],
        }],
      }],
    },
  };
}

const pages = [
  page(1, [
    {
      type: 'frame', id: 'span-A', left: 0, top: 0, width: 6, height: 20, zIndex: 1,
      crossPage: { direction: 'next', destCount: 2, destWidth: 2 },
      children: textFrame('span-A-text'),
    },
    { type: 'frame', id: 'p1-text', left: 4, top: 30, width: 2, height: 8, zIndex: 0, children: textFrame('p1-text-inner') },
    cellTable(),
  ]),
  page(2, [
    { type: 'frame', id: 'p2-text', left: 0, top: 0, width: 3, height: 10, zIndex: 0, children: textFrame('p2-text-inner') },
    {
      type: 'frame', id: 'rev-u', position: 'absolute', left: -60, top: 40, width: 120, height: 40, zIndex: 5,
      children: textFrame('rev-u-text'),
    },
    {
      type: 'frame', id: 'span-B', left: 0, top: 0, width: 6, height: 10, zIndex: 3,
      crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
      children: textFrame('span-B-text'),
    },
  ]),
  page(3, [
    { type: 'frame', id: 'p3-text', left: 0, top: 0, width: 3, height: 10, zIndex: 1, children: textFrame('p3-text-inner') },
  ]),
];

const docData = {
  id: 'overlap-doc',
  pages,
  width: 190,
  height: 260,
  columns: 6,
  gap: 3,
  pageStart: 'left',
  spreadPages: 3,
  paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
  textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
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

const sourceIds = (list) => list.map(w => w._source?.data?.id ?? '?');
const overlaySourceIds = (engine) => (engine?.data?.overlayEngines ?? []).map(w => w._source?.data?.id ?? '?');

console.log('1. 양방향 대칭 쌍 (§11.1)');
{
  check('p1 foreign = [rev-u, span-B]', sourceIds(pageEngines[0].foreignOverlays).sort().join(',') === 'rev-u,span-B', sourceIds(pageEngines[0].foreignOverlays).join(','));
  check('p2 foreign = [span-A]', sourceIds(pageEngines[1].foreignOverlays).join(',') === 'span-A', sourceIds(pageEngines[1].foreignOverlays).join(','));
}

console.log('2. z 타이 무회피 — p3은 span-A(z1)를 피하지 않고 span-B(z3)만 주입');
{
  check('p3 foreign = [span-B]', sourceIds(pageEngines[2].foreignOverlays).join(',') === 'span-B', sourceIds(pageEngines[2].foreignOverlays).join(','));
}

console.log('3. 텍스트 엔진 overlayEngines 소비');
{
  const spanAText = docEngine.findEngineById('span-A-text');
  const p2Text = docEngine.findEngineById('p2-text-inner');
  const p3Text = docEngine.findEngineById('p3-text-inner');
  check('스팬 A 텍스트가 rev-u 회피(역방향)', overlaySourceIds(spanAText).includes('rev-u'), overlaySourceIds(spanAText).join(','));
  check('스팬 A 텍스트가 span-B 회피(스팬×스팬)', overlaySourceIds(spanAText).includes('span-B'), overlaySourceIds(spanAText).join(','));
  check('p2 텍스트가 span-A 회피', overlaySourceIds(p2Text).includes('span-A'), overlaySourceIds(p2Text).join(','));
  check('p3 텍스트는 span-A 미회피(타이)', !overlaySourceIds(p3Text).includes('span-A'), overlaySourceIds(p3Text).join(','));
  check('p3 텍스트가 span-B 회피', overlaySourceIds(p3Text).includes('span-B'), overlaySourceIds(p3Text).join(','));
}

console.log('4. 표 셀 내부 텍스트 회피');
{
  const cellText = docEngine.findEngineById('p1-cell-text');
  check('셀 텍스트 엔진 존재', cellText !== undefined);
  check('셀 텍스트가 rev-u 회피', overlaySourceIds(cellText).includes('rev-u'), overlaySourceIds(cellText).join(','));
}

console.log('5. 토폴로지 캐시 — 재레이아웃 시 목록 참조 유지');
{
  const before = pageEngines[0].foreignOverlays;
  const beforeGen = pageEngines[0].generation;
  docEngine.layout();
  check('foreign 목록 참조 유지', pageEngines[0].foreignOverlays === before);
  check('page generation 무변화 (문단 재래핑 없음)', pageEngines[0].generation === beforeGen, `${pageEngines[0].generation} vs ${beforeGen}`);
}

console.log('6. 커밋 레이아웃 _spanForeignOverlays 재동기화 (§22.34)');
{
  // span-A는 forward(owner == 물리 부모) — applySpanForeignOverlays로 reverse
  // 상태를 인위 주입한 뒤 재레이아웃하면, 커밋 경로(_resolveCrossPage)가 stale를
  // 소거해야 한다. 소거되면 clearSpanForeignOverlays가 no-op(false)을 반환한다.
  const spanA = docEngine.findEngineById('span-A');
  const revU = docEngine.findEngineById('rev-u');
  spanA.applySpanForeignOverlays([revU]); // reverse 상태 인위 주입
  docEngine.layout(); // 커밋 레이아웃 — _resolveCrossPage가 _spanForeignOverlays 재동기화
  check('커밋 후 _spanForeignOverlays 소거 (clear no-op)', spanA.clearSpanForeignOverlays() === false);
}

console.log('7. sticky 클린업 — 플래그 OFF');
{
  docEngine.crossPageSpan = false;
  docEngine.layout();
  check('p1 foreign 클린업', pageEngines[0].foreignOverlays.length === 0);
  check('p2 foreign 클린업', pageEngines[1].foreignOverlays.length === 0);
  check('p3 foreign 클린업', pageEngines[2].foreignOverlays.length === 0);
  const spanAText = docEngine.findEngineById('span-A-text');
  check('텍스트 overlayEngines 클린업', overlaySourceIds(spanAText).length === 0, overlaySourceIds(spanAText).join(','));
}

console.log('');
if (failures.length > 0) {
  console.log(`FAILURES: ${failures.join(', ')}`);
  console.log(`=== Results: ${passed} passed, ${failures.length} failed ===`);
  process.exit(1);
}
console.log(`=== Results: ${passed} passed, 0 failed ===`);
