/**
 * 리사이즈(비걸침→걸침 전환) 중 foreign overlay 프리뷰 검증 (브라우저).
 *
 * 재현 결함(사용자 보고): 비걸침 텍스트 프레임을 우측 리사이즈로 걸침 프레임으로
 * 전환할 때, 제스처 중(마우스업 전)에는 프레임 폭(스팬 폭)은 실시간 재래핑되지만
 * 타 면 이미지에 대한 텍스트 오버랩 회피(foreign overlay)는 적용되지 않는다.
 * foreign overlay는 커밋(doc.layout) 소관이라 제스처 중 `applyCrossPageSpan`이
 * 구(舊) foreign overlay(빈 목록)를 재주입하기 때문.
 *
 * 검증: 우측 리사이즈 드래그 도중(마우스업 전) 문단 `overlayEngines`에
 * 타 면 이미지(TransientOverlay)가 주입되어야 한다. 커밋 후에는 이미 주입되므로
 * 이 스크립트는 **드래그 중** 상태만 단언한다 (커밋 경로는
 * verify-cross-page-move-content.mjs T 시나리오가 소유).
 *
 * 실행: npx tsx scripts/verify-cross-page-resize-overlap-preview.mjs
 * dev server 필요. 없으면 포트 5231 자체 스폰.
 *
 * @file scripts/verify-cross-page-resize-overlap-preview.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const BASE_PORT = 5231;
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
  server = spawn('npx', ['vite', 'dev', '--port', String(BASE_PORT), '--strictPort'], {
    cwd: pkgRoot, stdio: 'ignore',
  });
  baseUrl = `http://localhost:${BASE_PORT}`;
  for (let i = 0; i < 60; i++) {
    if (await probe(baseUrl)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!(await probe(baseUrl))) {
    server.kill();
    throw new Error(`vite dev server not ready on ${baseUrl}`);
  }
}

const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1700, height: 1500 } });
const pageErrors = [];
page.on('pageerror', (err) => pageErrors.push(err.message));
await page.goto(`${baseUrl}${VERIFY_PAGE}`, { waitUntil: 'networkidle' });
await page.waitForFunction(
  () => document.querySelector('x-layout-document') != null,
  { timeout: 30_000 },
);

let passCount = 0;
let failCount = 0;
const failures = [];
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) passCount++;
  else { failCount++; failures.push(name); }
}

const TEXT = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허'.repeat(4);
const IMG_DATA_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

// ── 픽스처: p1 텍스트(z1, 우측 리사이즈로 p2로 걸침 예정) + p2 이미지(z5) ──
await page.evaluate(({ TEXT, IMG_DATA_URI }) => {
  document.querySelectorAll('x-layout-document').forEach((el) => el.remove());
  const docEl = document.createElement('x-layout-document');
  docEl.id = 'rzo-doc';
  document.body.appendChild(docEl);
  docEl.crossPageSpan = true;
  docEl.style.alignSelf = 'flex-start';
  docEl.style.transform = 'scale(0.45)';
  docEl.style.transformOrigin = 'top left';

  const mkPage = (n, children) => ({
    id: `rzo-p${n}`, pageNumber: n, width: 190, height: 260, columns: 6, gap: 3,
    paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
    textStyle: { fontSize: 4 }, children,
  });

  docEl.data = {
    id: 'rzo-doc',
    width: 190, height: 260, columns: 6, gap: 3,
    spreadPages: 3, slotMode: 'positional',
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
    textStyle: { fontSize: 4 },
    pages: [
      mkPage(1, [
        // 우측 리사이즈로 p2로 걸침 전환할 텍스트 프레임 (우측 절반 점유)
        {
          type: 'frame', id: 'rzo-text-frame', left: 3, top: 0, width: 3, height: 20, zIndex: 1,
          children: { type: 'text-frame', id: 'rzo-text', content: TEXT },
        },
      ]),
      mkPage(2, [
        // p2 좌측(걸침 dest 구간)을 덮는 고-z 이미지
        {
          type: 'frame', id: 'rzo-img-frame', left: 0, top: 0, width: 3, height: 20, zIndex: 5,
          children: {
            type: 'image', id: 'rzo-img', url: IMG_DATA_URI,
            objectFit: 'none', x: 0, y: 0, width: 100, height: 200, textWrapMode: 'frame',
          },
        },
      ]),
      mkPage(3, []),
    ],
  };
}, { TEXT, IMG_DATA_URI });

await page.waitForFunction(() => {
  const d = document.getElementById('rzo-doc');
  return d && d.ppm && d.editManager != null;
}, { timeout: 30_000 });
await page.evaluate(() => {
  const docEl = document.getElementById('rzo-doc');
  docEl.editManager.setScale(0.45);
  docEl.editManager.layoutEditMode = { type: 'move' };
});
await page.waitForTimeout(400);

// 사전: 비접촉(비걸침) — 문단 overlayEngines 비어 있음
const pre = await page.evaluate(() => {
  const tf = document.getElementById('rzo-doc').querySelector('x-layout-frame#rzo-text-frame x-layout-text-frame');
  return { names: (tf.engine?.data?.overlayEngines ?? []).map((o) => o.constructor.name) };
});
check('사전: 비걸침 문단 overlayEngines 비어 있음',
  pre.names.length === 0, `names=${JSON.stringify(pre.names)}`);

// 우측 리사이즈 핸들 확보 + 화면 좌표 계산
const handle = await page.evaluate(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const docEl = document.getElementById('rzo-doc');
  const em = docEl.editManager;
  const frame = docEl.querySelector('x-layout-frame#rzo-text-frame');
  em.selectLayout(frame);
  await sleep(200);
  const h = frame.shadowRoot?.querySelector('.resize-handle[data-handle="right"]');
  if (!h) return null;
  const hr = h.getBoundingClientRect();
  return { hx: hr.left + hr.width / 2, hy: hr.top + hr.height / 2 };
});
check('우측 리사이즈 핸들 확보', handle !== null, handle ? 'ok' : 'no-handle');

let midNames = null;
if (handle) {
  const rects = await page.evaluate(() => {
    const docEl = document.getElementById('rzo-doc');
    const p1 = docEl.querySelector('x-layout-page#rzo-p1').getBoundingClientRect();
    const p2 = docEl.querySelector('x-layout-page#rzo-p2').getBoundingClientRect();
    return { p1Left: p1.left, ppm: (p2.left - p1.left) / 190 };
  });
  // 우측 에지를 p2 좌측(행-로컬 p1 폭 + 2단 ≈ 190 + 62.7)까지 확장 → 걸침 전환.
  const targetX = rects.p1Left + (190 + 62.7) * rects.ppm;
  await page.mouse.move(handle.hx, handle.hy);
  await page.mouse.down();
  await page.mouse.move((handle.hx + targetX) / 2, handle.hy, { steps: 4 });
  await page.mouse.move(targetX, handle.hy, { steps: 8 });
  await page.waitForTimeout(200);

  // 드래그 중(마우스업 전) 상태 스냅샷
  const mid = await page.evaluate(() => {
    const docEl = document.getElementById('rzo-doc');
    const frame = docEl.querySelector('x-layout-frame#rzo-text-frame');
    const tf = frame.querySelector('x-layout-text-frame');
    const span = frame.engine?.crossPageSpan ?? null;
    const names = (tf.engine?.data?.overlayEngines ?? []).map((o) => o.constructor.name);
    // 텍스트가 스팬 폭으로 재래핑됐는지 (크기 적용 여부) — 호스트 폭이 단일 면보다 큼.
    const hostW = frame.getBoundingClientRect().width;
    return { spanAlive: !!span, totalColumns: span?.totalColumns ?? null, names, hostW };
  });
  midNames = mid.names;
  // 프레임은 left 3·width 3(소유 면 3단) — 우측 리사이즈로 p2 2단이 더해져 총 5단.
  check('드래그 중: 걸침 프리뷰 활성 (스팬 폭 재래핑)',
    mid.spanAlive === true && (mid.totalColumns ?? 0) === 5,
    `alive=${mid.spanAlive} total=${mid.totalColumns} hostW=${mid.hostW.toFixed(0)}px`);

  // 핵심 단언: 드래그 중 타 면 이미지(TransientOverlay)가 문단에 주입되어야 한다.
  check('드래그 중: 타 면 이미지 foreign overlay 주입 (제스처 중 오버랩 회피)',
    mid.names.includes('TransientOverlay'),
    `names=${JSON.stringify(mid.names)}`);

  await page.mouse.up();
  await page.waitForTimeout(400);
}

// 커밋 후에는 foreign overlay가 주입되는지 (대조 — 기존 정상 동작 확인용)
const post = await page.evaluate(() => {
  const tf = document.getElementById('rzo-doc').querySelector('x-layout-frame#rzo-text-frame x-layout-text-frame');
  return { names: (tf.engine?.data?.overlayEngines ?? []).map((o) => o.constructor.name) };
});
check('커밋 후: 타 면 이미지 foreign overlay 주입 (기존 정상 동작 대조)',
  post.names.includes('TransientOverlay'),
  `names=${JSON.stringify(post.names)}`);

check('런타임 에러 없음', pageErrors.length === 0,
  pageErrors.length > 0 ? `errors=${JSON.stringify(pageErrors)}` : '');

await browser.close();
if (server) server.kill();

console.log(`\n=== Results: ${passCount} passed, ${failCount} failed ===`);
if (failCount > 0) {
  console.log('Failures:');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
