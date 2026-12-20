/**
 * (b) 중첩 콘텐츠 걸침 오버랩 — 엔진 동작 진단 (임시).
 *
 * 걸침 프레임 X가 중첩 콘텐츠(frame A(텍스트) + frame B(절대 이미지, A와 겹침,
 * z 더 높음))를 담을 때, A의 텍스트가 B를 내부 회피하는지(overlayEngines에 B
 * 포함)를 커밋(doc.layout) 상태에서 진단한다.
 *
 * 실행: npx tsx scripts/verify-cross-page-nested-overlap-node.mjs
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
  if (cond) { passed++; console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
}

const TEXT = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허'.repeat(6);
const IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function page(pageNumber, children) {
  return {
    id: `nzo-p${pageNumber}`, pageNumber, width: 190, height: 260, columns: 6, gap: 3,
    paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
    textStyle: { fontSize: 4, fontFamily: 'Myoungjo' }, children,
  };
}

const pages = [
  page(1, [
    {
      type: 'frame', id: 'nzo-span', left: 0, top: 0, width: 6, height: 20, zIndex: 1,
      crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
      children: [
        { type: 'frame', id: 'nzo-A', left: 0, top: 0, width: 6, height: 20, children: { type: 'text-frame', id: 'nzo-A-text', content: TEXT } },
        { type: 'frame', id: 'nzo-B', position: 'absolute', left: 50, top: 0, width: 80, height: 40, zIndex: 5, children: { type: 'image', id: 'nzo-B-img', url: IMG, objectFit: 'none', x: 0, y: 0, width: 80, height: 40, textWrapMode: 'frame' } },
      ],
    },
  ]),
  page(2, []),
  page(3, []),
];

const docData = {
  id: 'nzo-doc', pages, width: 190, height: 260, columns: 6, gap: 3,
  slotMode: 'positional', spreadPages: 3,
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

const overlaySourceIds = (engine) => (engine?.data?.overlayEngines ?? []).map(w => w._source?.data?.id ?? w.data?.id ?? '?');

const aText = docEngine.findEngineById('nzo-A-text');
const aFrame = docEngine.findEngineById('nzo-A');
const bFrame = docEngine.findEngineById('nzo-B');

console.log('1. 중첩 콘텐츠 걸침 오버랩 (내부 회피)');
check('A 프레임 엔진 존재', aFrame !== undefined);
check('B 프레임 엔진 존재', bFrame !== undefined);
check('A 텍스트 엔진 존재', aText !== undefined);
const aOverlay = overlaySourceIds(aText);
check('A 텍스트가 B를 내부 회피 (overlayEngines에 B 포함)', aOverlay.includes('nzo-B'), JSON.stringify(aOverlay));

console.log('2. A 텍스트 폭 (스팬 그리드 기반 6단 — 엔진 정합 확인)');
const aColW = aText?.data?.column ?? [];
const colCount = Array.isArray(aColW) ? aColW.length : (typeof aColW === 'number' ? aColW : -1);
const colSum = Array.isArray(aColW) ? aColW.reduce((s, w) => s + (w ?? 0), 0) : -1;
check('A 텍스트가 6단으로 배치 (선언 width 6 보존)', colCount === 6, `colCount=${colCount}`);
check('A 텍스트 단 폭 합 > 0 (배치됨)', colSum > 0, `colSum=${colSum.toFixed(1)}mm`);

console.log('');
if (failures.length > 0) {
  console.log(`FAILURES: ${failures.join(', ')}`);
  console.log(`=== Results: ${passed} passed, ${failures.length} failed ===`);
  process.exit(1);
}
console.log(`=== Results: ${passed} passed, 0 failed ===`);
