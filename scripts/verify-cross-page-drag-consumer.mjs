/**
 * 크로스페이지 드래그 중 소비자 오버랩 문맥 재스코프 — 엔진 동작 검증.
 *
 * A/B 스프레드에서 A면에 이미지(고 z)와 텍스트 프레임이 있고, 텍스트를 B면으로
 * 드래그하는 도중 드래그 프레임 자신의 `overlayElements`가 물리 부모(A) 형제 대신
 * `setTransientConsumerOverlays`로 주입한 뷰(타깃 B 형제)를 소비하는지 단언한다.
 *
 * 검증 항목:
 * 1. 기준: A 텍스트가 A 이미지를 회피.
 * 2. 드래그(빈 B, 소비자 []): A 이미지 phantom 제거.
 * 3. clear: 원래 A 이미지 회피로 복원.
 * 4. 소비자 대체(union 아님): 주입한 후보만 회피, 나머지 A 형제는 제외.
 * 5. clear idempotent: 미설정/재호출 시 false.
 * 6. 전환 중(crossPageSpan) → 소비자 채널 무시 (flaky 방지).
 * 7. 커밋된 걸침(data.crossPage) → 소비자 채널 무시 (span 오버랩 소실 방지).
 *
 * 실행: npx tsx scripts/verify-cross-page-drag-consumer.mjs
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
const { TransientOverlay } = await import('../src/engine/transient-overlay.ts');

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

const TEXT = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허'.repeat(5);
const IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function page(pageNumber, children) {
  return {
    id: `dc-p${pageNumber}`, pageNumber, width: 190, height: 260, columns: 6, gap: 3,
    paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
    textStyle: { fontSize: 4, fontFamily: 'Myoungjo' }, children,
  };
}

function textFrameData(id, content) {
  return { type: 'frame', id, left: 0, top: 0, width: 6, height: 20, zIndex: 0, children: { type: 'text-frame', id: `${id}-text`, content } };
}

function imageFrameData(id, left, zIndex) {
  return { type: 'frame', id, position: 'absolute', left, top: 0, width: 50, height: 40, zIndex, children: { type: 'image', id: `${id}-img`, url: IMG, objectFit: 'none', x: 0, y: 0, width: 50, height: 40, textWrapMode: 'frame' } };
}

function build(pages) {
  const docData = {
    id: 'dc-doc', pages, width: 190, height: 260, columns: 6, gap: 3,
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
  docEngine.layout();
  return { docEngine, pageEngines };
}

const overlaySourceIds = (engine) => (engine?.data?.overlayEngines ?? []).map(w => w._source?.data?.id ?? w.data?.id ?? '?');

console.log('1. A(이미지 z높음 + 텍스트) + B(빈) — phantom 제거/복원');
{
  const { docEngine, pageEngines } = build([
    page(1, [textFrameData('drag-text', TEXT), imageFrameData('a-img', 30, 5)]),
    page(2, []),
  ]);
  const container = docEngine.findEngineById('drag-text');
  const text = docEngine.findEngineById('drag-text-text');
  check('컨테이너/텍스트 엔진 존재', container !== undefined && text !== undefined);
  check('기준: 텍스트가 A 이미지 회피', overlaySourceIds(text).includes('a-img'), overlaySourceIds(text).join(','));

  container.setTransientConsumerOverlays([]);
  pageEngines[0].refreshTextFrameOverlay(container);
  check('드래그(빈 B): A 이미지 phantom 제거', !overlaySourceIds(text).includes('a-img') && overlaySourceIds(text).length === 0, overlaySourceIds(text).join(','));

  const cleared = container.clearTransientConsumerOverlays();
  pageEngines[0].refreshTextFrameOverlay(container);
  check('clear 후 원복: A 이미지 재회피', cleared === true && overlaySourceIds(text).includes('a-img'), overlaySourceIds(text).join(','));
}

console.log('2. 소비자 목록이 물리 형제를 대체(union 아님)');
{
  const { docEngine, pageEngines } = build([
    page(1, [textFrameData('drag-text', TEXT), imageFrameData('a-img-1', 20, 5), imageFrameData('a-img-2', 70, 6)]),
    page(2, []),
  ]);
  const container = docEngine.findEngineById('drag-text');
  const text = docEngine.findEngineById('drag-text-text');
  const baseIds = overlaySourceIds(text);
  check('기준: A 이미지 2개 모두 회피', baseIds.includes('a-img-1') && baseIds.includes('a-img-2'), baseIds.join(','));

  const img1 = docEngine.findEngineById('a-img-1');
  const view = new TransientOverlay(img1, { absLeft: 30, absTop: 0, absWidth: 50, absHeight: 40 });
  container.setTransientConsumerOverlays([view]);
  pageEngines[0].refreshTextFrameOverlay(container);
  const consumerIds = overlaySourceIds(text);
  check('소비자 대체: a-img-1만 회피(a-img-2 제외)', consumerIds.includes('a-img-1') && !consumerIds.includes('a-img-2'), consumerIds.join(','));
}

console.log('3. clear idempotent');
{
  const { docEngine } = build([
    page(1, [textFrameData('drag-text', TEXT), imageFrameData('a-img', 30, 5)]),
    page(2, []),
  ]);
  const container = docEngine.findEngineById('drag-text');
  check('clear(미설정) → false', container.clearTransientConsumerOverlays() === false);
  container.setTransientConsumerOverlays([]);
  check('clear(설정 후) → true', container.clearTransientConsumerOverlays() === true);
  check('clear(재호출) → false', container.clearTransientConsumerOverlays() === false);
}

console.log('4. 전환 중(crossPageSpan) → 소비자 채널 무시');
{
  const { docEngine, pageEngines } = build([
    page(1, [textFrameData('drag-text', TEXT), imageFrameData('a-img', 30, 5)]),
    page(2, []),
  ]);
  const container = docEngine.findEngineById('drag-text');
  const text = docEngine.findEngineById('drag-text-text');
  // 스팬 프리뷰(전환 중) 상태 재현: applyCrossPageSpan으로 _crossPageSpan 설정.
  const override = {
    renderRect: { left: 0, top: 0, width: 190, height: 40 },
    spanWidthMm: 190,
    spanHeightMm: 40,
    totalColumns: 6,
    ownerPageIndex: 0,
  };
  container.applyCrossPageSpan(override);
  // 소비자 채널(빈 목록)을 주입해도 전환 중 프레임은 배제되어 A 이미지 회피가 유지되어야 한다.
  container.setTransientConsumerOverlays([]);
  pageEngines[0].refreshTextFrameOverlay(container);
  check('전환 중: 소비자 채널 무시 → A 이미지 회피 유지', overlaySourceIds(text).includes('a-img'), overlaySourceIds(text).join(','));
  container.applyCrossPageSpan(null);
  container.clearTransientConsumerOverlays();
}

console.log('5. 커밋된 걸침(data.crossPage) → 소비자 채널 무시');
{
  const pages = [
    page(1, [
      { type: 'frame', id: 'span-text', left: 0, top: 0, width: 6, height: 20, zIndex: 1, crossPage: { direction: 'next', destCount: 1, destWidth: 2 }, children: { type: 'text-frame', id: 'span-text-inner', content: TEXT } },
    ]),
    page(2, [
      { type: 'frame', id: 'p2-img', position: 'absolute', left: -60, top: 0, width: 120, height: 40, zIndex: 5, children: { type: 'image', id: 'p2-img-inner', url: IMG, objectFit: 'none', x: 0, y: 0, width: 120, height: 40, textWrapMode: 'frame' } },
    ]),
  ];
  const docData = {
    id: 'span-doc', pages, width: 190, height: 260, columns: 6, gap: 3,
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
  const spanContainer = docEngine.findEngineById('span-text');
  const spanText = docEngine.findEngineById('span-text-inner');
  check('걸침 텍스트가 타 면 이미지 회피(foreign)', overlaySourceIds(spanText).includes('p2-img'), overlaySourceIds(spanText).join(','));
  // 커밋된 걸침 프레임은 data.crossPage가 설정되어 있어 소비자 채널이 무시되어야 한다.
  spanContainer.setTransientConsumerOverlays([]);
  docEngine.refreshForeignOverlayPreview();
  pageEngines[0].refreshTextFrameOverlay(spanContainer);
  check('소비자 채널 주입 후에도 걸침 회피 유지(data.crossPage 게이트)', overlaySourceIds(spanText).includes('p2-img'), overlaySourceIds(spanText).join(','));
}

console.log('');
if (failures.length > 0) {
  console.log(`FAILURES: ${failures.join(', ')}`);
  console.log(`=== Results: ${passed} passed, ${failures.length} failed ===`);
  process.exit(1);
}
console.log(`=== Results: ${passed} passed, 0 failed ===`);
