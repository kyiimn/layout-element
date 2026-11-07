/**
 * 걸침 인쇄 스니펫 Node 검증 (CROSS_PAGE_FRAME.md §12 — R3 엔진 절반).
 *
 * 스팬 프레임이 소유 면 일반 printPostData에서 제외되고, 문서 레벨 스니펫으로
 * 1회 추출되며(면별 Δx 배치 포함), 비걸침 문서 인쇄 데이터는 플래그 ON/OFF가
 * byte-identical임을 단언한다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-print-node.mjs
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
const TEXT = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허'.repeat(5);

function page(pageNumber, children) {
  return {
    id: `pr-p${pageNumber}`, pageNumber, width: 190, height: 260, columns: 6, gap: 3,
    paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
    paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    children,
  };
}

function build(pages, flag) {
  const docData = {
    id: 'pr-doc', pages, width: 190, height: 260, columns: 6, gap: 3,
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
  docEngine.crossPageSpan = flag;
  docEngine.layout();
  docEngine.ensureCommitted();
  return { docEngine, pageEngines };
}

const spanPages = [
  page(1, [{
    type: 'frame', id: 'span-1', position: 'absolute', left: 40, top: 20, width: 300, height: 60, zIndex: 0,
    crossPage: { direction: 'next', destCount: 1, destWidthMm: 60 },
    children: { type: 'text-frame', id: 'span-1-text', content: TEXT },
  }]),
  page(2, []),
];

console.log('1. 스팬 프레임은 소유 면 일반 printPostData에서 제외');
{
  const { pageEngines } = build(spanPages, true);
  const items = pageEngines[0].printPostData;
  const hasSpanFrame = items.some(i => i.data.type === 'frame' && i.data.id === 'span-1');
  const hasSpanText = items.some(i => i.data.id === 'span-1-text');
  check('스팬 frame 아이템 없음', !hasSpanFrame, `items=${items.length}`);
  check('스팬 텍스트 아이템 없음', !hasSpanText);
}

console.log('2. 문서 레벨 스니펫 1회 추출 + 면별 Δx 배치');
{
  const { docEngine, pageEngines } = build(spanPages, true);
  const snippets = docEngine.crossPagePrintSnippets;
  check('스니펫 1개', snippets.length === 1, `n=${snippets.length}`);
  const s = snippets[0];
  check('아이템 존재', s && s.items.length > 0, `items=${s?.items?.length}`);
  check('스팬 폭/높이 = 해석 기하', s && near(s.widthMm, pageEngines[0].childFrameEngines[0].crossPageSpan.spanWidthMm), `${s?.widthMm?.toFixed(2)}`);
  check('소유 면 번호', s?.ownerPageNumber === 1);
  check('zIndex >= 1', (s?.zIndex ?? 0) >= 1);
  const byPage = new Map(s.placements.map(p => [p.pageNumber, p.deltaXMm]));
  check('배치 2면', s.placements.length === 2, JSON.stringify([...byPage.keys()]));
  check('소유 면 Δx = 0', near(byPage.get(1), 0), `dx=${byPage.get(1)}`);
  check('걸친 면 Δx = -190', near(byPage.get(2), -190), `dx=${byPage.get(2)}`);
}

console.log('3. 비걸침 문서 — 플래그 ON/OFF printPostData byte-identical');
{
  const plainPages = [page(1, [
    { type: 'frame', id: 'plain-1', left: 0, top: 0, width: 3, height: 10, zIndex: 0, children: { type: 'text-frame', id: 'plain-1-text', content: TEXT } },
  ]), page(2, [
    { type: 'frame', id: 'plain-2', left: 1, top: 2, width: 2, height: 6, zIndex: 2, children: { type: 'text-frame', id: 'plain-2-text', content: TEXT } },
  ])];
  const on = build(plainPages, true);
  const off = build(plainPages, false);
  const onJson = JSON.stringify(on.pageEngines.map(p => p.printPostData));
  const offJson = JSON.stringify(off.pageEngines.map(p => p.printPostData));
  check('printPostData byte-identical', onJson === offJson, `${onJson.length} vs ${offJson.length}`);
  check('스니펫 없음', on.docEngine.crossPagePrintSnippets.length === 0);
}

console.log('4. 스팬 해제 시 일반 인쇄 아이템 복귀');
{
  const { docEngine, pageEngines } = build(spanPages, true);
  docEngine.crossPageSpan = false;
  docEngine.layout();
  docEngine.ensureCommitted();
  const items = pageEngines[0].printPostData;
  check('스팬 프레임이 일반 아이템으로 복귀', items.some(i => i.data.type === 'frame' && i.data.id === 'span-1'));
  check('스니펫 없음', docEngine.crossPagePrintSnippets.length === 0);
}

console.log('');
if (failures.length > 0) {
  console.log(`FAILURES: ${failures.join(', ')}`);
  console.log(`=== Results: ${passed} passed, ${failures.length} failed ===`);
  process.exit(1);
}
console.log(`=== Results: ${passed} passed, 0 failed ===`);
