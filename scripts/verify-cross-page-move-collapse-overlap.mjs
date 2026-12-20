/**
 * 걸침→비걸침(단일 면 수렴) move(드래그) 중 foreign overlay 좌표 발산 검증 (브라우저).
 *
 * 재현 결함(사용자 보고): 리사이즈는 정상인데, move(드래그)로 걸침→비걸침 전환 시
 * 오버랩 처리가 누락된다. 2페이지 소유 스팬을 우향 드래그해 3페이지 단일 면으로
 * 수렴하면 3페이지 이미지 회피가 드래그 중(마우스업 전) 사라진다.
 *
 * 근본 원인: `_spanDragPreviewRect`의 단일 면(수렴) 분기가 `singleFaceOverride.renderRect`에
 * `offsetMm`(newOwnerEntry.leftMm - ownerEntry.leftMm)을 섞어 소유 면 로컬이 아닌 좌표를
 * 주입 — 리사이즈(`_spanResizePreview` §22.29)와 동일한 좌표 발산. `absLeft`/`rotatedAabbOf`가
 * 타 면(3페이지) 이미지 좌표계와 어긋나 `_spanOverlaySet`의 `checkTextWrapMm` 교차 판정이
 * 누락됐다. 걸침 유지(resolution) 분기는 `renderRect`가 offset 없는 소유 면 로컬이라 정상이었다.
 *
 * 검증: 우향 move 드래그 도중(마우스업 전) 수렴 상태에서 문단 `overlayEngines`에 3페이지
 * 이미지가 주입되어야 한다. 커밋 후에도 동일(대조).
 *
 * 실행: npx tsx scripts/verify-cross-page-move-collapse-overlap.mjs
 * dev server 필요. 없으면 포트 5239 자체 스폰.
 *
 * @file scripts/verify-cross-page-move-collapse-overlap.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const BASE_PORT = 5239;
const VERIFY_PAGE = '/examples/bench.html';

async function probe(url) {
  try {
    const res = await fetch(`${url}${VERIFY_PAGE}`);
    if (!res.ok) return false;
    return (await res.text()).includes('<title>Layout Element Benchmark</title>');
  } catch { return false; }
}

let baseUrl = null;
let server = null;
for (const cand of ['http://localhost:5175', 'http://localhost:5173']) {
  if (await probe(cand)) { baseUrl = cand; break; }
}
if (!baseUrl) {
  server = spawn('npx', ['vite', 'dev', '--port', String(BASE_PORT), '--strictPort'], { cwd: pkgRoot, stdio: 'ignore' });
  baseUrl = `http://localhost:${BASE_PORT}`;
  for (let i = 0; i < 60; i++) { if (await probe(baseUrl)) break; await new Promise(r => setTimeout(r, 500)); }
  if (!(await probe(baseUrl))) { server.kill(); throw new Error('vite not ready'); }
}

const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1700, height: 1500 } });
const pageErrors = [];
page.on('pageerror', (err) => pageErrors.push(err.message));
await page.goto(`${baseUrl}${VERIFY_PAGE}`, { waitUntil: 'networkidle' });
await page.waitForFunction(() => document.querySelector('x-layout-document') != null, { timeout: 30_000 });

let passCount = 0;
let failCount = 0;
const failures = [];
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) passCount++; else { failCount++; failures.push(name); }
}

const TEXT = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허'.repeat(4);
const IMG_DATA_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

// ── 픽스처: p2(중) 스팬(z1, p2 4~5단 + p3 2단) + p3(우) 이미지(z5, 0~1단) ──
await page.evaluate(({ TEXT, IMG_DATA_URI }) => {
  document.querySelectorAll('x-layout-document').forEach((el) => el.remove());
  const docEl = document.createElement('x-layout-document');
  docEl.id = 'mc-doc';
  document.body.appendChild(docEl);
  docEl.crossPageSpan = true;
  docEl.style.alignSelf = 'flex-start';
  docEl.style.transform = 'scale(0.45)';
  docEl.style.transformOrigin = 'top left';

  const mkPage = (n, children) => ({
    id: `mc-p${n}`, pageNumber: n, width: 190, height: 260, columns: 6, gap: 3,
    paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' }, textStyle: { fontSize: 4 }, children,
  });

  docEl.data = {
    id: 'mc-doc', width: 190, height: 260, columns: 6, gap: 3, spreadPages: 3, slotMode: 'positional',
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' }, textStyle: { fontSize: 4 },
    pages: [
      mkPage(1, []),
      mkPage(2, [
        { type: 'frame', id: 'mc-text', left: 4, top: 0, width: 2, height: 20, zIndex: 1, crossPage: { direction: 'next', destCount: 1, destWidth: 2 }, children: { type: 'text-frame', id: 'mc-text-t', content: TEXT } },
      ]),
      mkPage(3, [
        { type: 'frame', id: 'mc-img', left: 0, top: 0, width: 2, height: 20, zIndex: 5, children: { type: 'image', id: 'mc-imgi', url: IMG_DATA_URI, objectFit: 'none', x: 0, y: 0, width: 100, height: 200, textWrapMode: 'frame' } },
      ]),
    ],
  };
}, { TEXT, IMG_DATA_URI });

await page.waitForFunction(() => { const d = document.getElementById('mc-doc'); return d && d.ppm && d.editManager != null; }, { timeout: 30_000 });
await page.evaluate(() => { const d = document.getElementById('mc-doc'); d.editManager.setScale(0.45); d.editManager.layoutEditMode = { type: 'move' }; });
await page.waitForTimeout(300);

const state = () => page.evaluate(() => {
  const d = document.getElementById('mc-doc');
  const f = d.querySelector('x-layout-frame#mc-text');
  const tf = f.querySelector('x-layout-text-frame');
  const span = f.engine?.crossPageSpan ?? null;
  return {
    spanAlive: !!span,
    owner: span?.ownerPageIndex ?? null,
    names: (tf.engine?.data?.overlayEngines ?? []).map((o) => o.constructor.name),
    sfos: (f.engine?._spanForeignOverlays ?? []).map(o => o.constructor.name),
    renderRect: span?.renderRect ?? null,
  };
});

// 사전: 스팬 상태 — 이미지 foreign overlay 주입.
const pre = await state();
check('사전: 걸침 문단에 이미지 foreign overlay 주입', pre.spanAlive === true && pre.names.length > 0, JSON.stringify(pre));

const grab = await page.evaluate(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const d = document.getElementById('mc-doc');
  const f = d.querySelector('x-layout-frame#mc-text');
  d.editManager.selectLayout(f);
  await sleep(200);
  const r = f.getBoundingClientRect();
  const p2 = d.querySelector('x-layout-page#mc-p2').getBoundingClientRect();
  const p3 = d.querySelector('x-layout-page#mc-p3').getBoundingClientRect();
  return { x: r.left + 8, y: (r.top + r.bottom) / 2, ppm: (p3.left - p2.left) / 190 };
});
check('grab 지점 확보', grab !== null, 'ok');

// 우향 드래그로 스팬의 좌단을 p3 경계로 넘겨 단일 면 수렴(수렴 위치가 이미지와 겹치도록).
// 스팬 좌단(row 315.33) → p3 좌단(row 380): 64.67mm 우향 = 0.34 * 페이지 폭.
const realDxPx = Math.round(0.34 * (grab.ppm * 190));
await page.mouse.move(grab.x, grab.y);
await page.mouse.down();
await page.mouse.move(grab.x + Math.round(realDxPx / 2), grab.y, { steps: 4 });
await page.mouse.move(grab.x + realDxPx, grab.y, { steps: 8 });
await page.waitForTimeout(200);

const mid = await state();
check('드래그 중: 단일 면(비걸침) 수렴 (owner = p3 인덱스 2)', mid.spanAlive === true && mid.owner === 2, JSON.stringify(mid));
check('드래그 중: 수렴 후에도 이미지 오버랩 회피 유지 (foreign overlay 주입)', mid.names.length > 0, `names=${JSON.stringify(mid.names)}`);

// ── 재걸침 왕복: 좌향 드래그로 스팬을 p2로 복귀 → reverse→forward 전환 ──
// B-44(§22.31): collapse 단계에서 채워진 `_spanForeignOverlays`가 forward 복귀 시
// 잔류하면(stale) 부모 foreignOverlays 대신 p3 로컬 좌표를 소비해 오버랩이 어긋난다.
await page.mouse.move(grab.x, grab.y, { steps: 8 });
await page.waitForTimeout(200);
const respan = await state();
check('드래그 중: 재걸침 복귀 (owner = p2 인덱스 1)', respan.spanAlive === true && respan.owner === 1, JSON.stringify(respan));
check('드래그 중: 재걸침 후 _spanForeignOverlays 소거 (stale 없음)', respan.sfos.length === 0, `sfos=${JSON.stringify(respan.sfos)}`);
check('드래그 중: 재걸침 후에도 이미지 오버랩 회피 유지', respan.names.length > 0, `names=${JSON.stringify(respan.names)}`);

await page.mouse.up();
await page.waitForTimeout(300);

const post = await state();
check('커밋 후: 이미지 오버랩 회피 유지 (기존 정상 동작 대조)', post.names.length > 0, `names=${JSON.stringify(post.names)}`);

check('런타임 에러 없음', pageErrors.length === 0, pageErrors.length > 0 ? `errors=${JSON.stringify(pageErrors)}` : '');

await browser.close();
if (server) server.kill();

console.log(`\n=== Results: ${passCount} passed, ${failCount} failed ===`);
if (failCount > 0) {
  console.log('Failures:');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
