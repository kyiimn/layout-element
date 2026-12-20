/**
 * 걸침→비걸침(단일 면 수렴) 좌측 리사이즈 중 foreign overlay 프리뷰 검증 (브라우저).
 *
 * 재현 결함(사용자 보고): 2·3페이지에 걸친 텍스트 프레임(2페이지 소유)이 있고
 * 3페이지에 오버랩된 이미지가 있을 때, 걸침 프레임의 좌측면을 우향으로 리사이즈
 * 드래그해 2페이지 소유 스팬이 3페이지 비걸침(단일 면) 상태로 수렴하면, 드래그
 * 중(마우스업 전) 이미지에 대한 오버랩 회피가 누락된다. 커밋하면 정상.
 *
 * 근본 원인: `_spanResizePreview`의 단일 면(수렴) 분기가 `singleFaceOverride.renderRect`에
 * `offsetMm`을 섞어 소유 면 로컬이 아닌 offset 좌표를 주입했다 — `absLeft`/`rotatedAabbOf`
 * 가 타 면(3페이지) 이미지 좌표계와 발산해 `checkTextWrapMm` 교차 판정이 누락된다.
 * 걸침 유지 분기는 `override.renderRect`가 offset 없는 소유 면 로컬이라 정상이었다(불일치).
 *
 * 검증: 좌측 리사이즈 드래그 도중(마우스업 전) 문단 `overlayEngines`에 3페이지
 * 이미지가 주입되어야 한다. 커밋 후에도 동일(대조).
 *
 * 실행: npx tsx scripts/verify-cross-page-resize-collapse-overlap.mjs
 * dev server 필요. 없으면 포트 5235 자체 스폰.
 *
 * @file scripts/verify-cross-page-resize-collapse-overlap.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const BASE_PORT = 5235;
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

// ── 픽스처: p2(중) 스팬(z1, 우측 1단 + p3 2단) + p3(우) 이미지(z5) ──
// 스팬은 p2 5번 단(우단)에 좌측면을 두고 p3 2단으로 걸친다 — 좌측면을 우향으로
// ~1단 드래그하면 p3로 수렴(비걸침)된다.
await page.evaluate(({ TEXT, IMG_DATA_URI }) => {
  document.querySelectorAll('x-layout-document').forEach((el) => el.remove());
  const docEl = document.createElement('x-layout-document');
  docEl.id = 'rco-doc';
  document.body.appendChild(docEl);
  docEl.crossPageSpan = true;
  docEl.style.alignSelf = 'flex-start';
  docEl.style.transform = 'scale(0.45)';
  docEl.style.transformOrigin = 'top left';

  const mkPage = (n, children) => ({
    id: `rco-p${n}`, pageNumber: n, width: 190, height: 260, columns: 6, gap: 3,
    paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
    textStyle: { fontSize: 4 }, children,
  });

  docEl.data = {
    id: 'rco-doc',
    width: 190, height: 260, columns: 6, gap: 3,
    spreadPages: 3, slotMode: 'positional',
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
    textStyle: { fontSize: 4 },
    pages: [
      mkPage(1, []),
      mkPage(2, [
        // p2 우단 1단(5번 단)에 좌측면을 둔 스팬 — p3 2단으로 걸침.
        {
          type: 'frame', id: 'rco-text-frame', left: 5, top: 0, width: 1, height: 20, zIndex: 1,
          crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
          children: { type: 'text-frame', id: 'rco-text', content: TEXT },
        },
      ]),
      mkPage(3, [
        // p3 좌측 2단(스팬 dest 구간)을 덮는 고-z 이미지.
        {
          type: 'frame', id: 'rco-img-frame', left: 0, top: 0, width: 2, height: 20, zIndex: 5,
          children: {
            type: 'image', id: 'rco-img', url: IMG_DATA_URI,
            objectFit: 'none', x: 0, y: 0, width: 100, height: 200, textWrapMode: 'frame',
          },
        },
      ]),
    ],
  };
}, { TEXT, IMG_DATA_URI });

await page.waitForFunction(() => {
  const d = document.getElementById('rco-doc');
  return d && d.ppm && d.editManager != null;
}, { timeout: 30_000 });
await page.evaluate(() => {
  const docEl = document.getElementById('rco-doc');
  docEl.editManager.setScale(0.45);
  docEl.editManager.layoutEditMode = { type: 'move' };
});
await page.waitForTimeout(400);

// 사전: 스팬 상태 — 문단 overlayEngines에 이미지(foreign)가 주입되어 있어야 한다.
const pre = await page.evaluate(() => {
  const docEl = document.getElementById('rco-doc');
  const tf = docEl.querySelector('x-layout-frame#rco-text-frame x-layout-text-frame');
  const frame = docEl.querySelector('x-layout-frame#rco-text-frame');
  return {
    names: (tf.engine?.data?.overlayEngines ?? []).map((o) => o.constructor.name),
    spanAlive: !!frame.engine?.crossPageSpan,
  };
});
check('사전: 걸침 문단에 이미지 foreign overlay 주입',
  pre.names.length > 0 && pre.spanAlive === true,
  `names=${JSON.stringify(pre.names)} alive=${pre.spanAlive}`);

// 좌측 리사이즈 핸들 확보 + 드래그 목표 좌표 계산.
const handle = await page.evaluate(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const docEl = document.getElementById('rco-doc');
  const em = docEl.editManager;
  const frame = docEl.querySelector('x-layout-frame#rco-text-frame');
  em.selectLayout(frame);
  await sleep(200);
  const h = frame.shadowRoot?.querySelector('.resize-handle[data-handle="left"]');
  if (!h) return null;
  const hr = h.getBoundingClientRect();
  const span = frame.getBoundingClientRect();
  const p2 = docEl.querySelector('x-layout-page#rco-p2').getBoundingClientRect();
  const p3 = docEl.querySelector('x-layout-page#rco-p3').getBoundingClientRect();
  return {
    hx: hr.left + hr.width / 2,
    hy: hr.top + hr.height / 2,
    ppm: (p3.left - p2.left) / 190,
    spanLeft: span.left,
    p3Left: p3.left,
  };
});
check('좌측 리사이즈 핸들 확보', handle !== null, handle ? 'ok' : 'no-handle');

let midNames = null;
let midOwner = null;
if (handle) {
  // 좌측면을 p3 내부(좌측 ~1.5단)까지 우향으로 드래그 → p3 단일 면 수렴.
  const targetX = handle.p3Left + 45 * handle.ppm;
  await page.mouse.move(handle.hx, handle.hy);
  await page.mouse.down();
  await page.mouse.move((handle.hx + targetX) / 2, handle.hy, { steps: 4 });
  await page.mouse.move(targetX, handle.hy, { steps: 8 });
  await page.waitForTimeout(200);

  // 드래그 중(마우스업 전) 상태 스냅샷.
  const mid = await page.evaluate(() => {
    const docEl = document.getElementById('rco-doc');
    const frame = docEl.querySelector('x-layout-frame#rco-text-frame');
    const tf = frame.querySelector('x-layout-text-frame');
    const span = frame.engine?.crossPageSpan ?? null;
    const names = (tf.engine?.data?.overlayEngines ?? []).map((o) => o.constructor.name);
    return { spanAlive: !!span, ownerPageIndex: span?.ownerPageIndex ?? null, names };
  });
  midNames = mid.names;
  midOwner = mid.ownerPageIndex;

  check('드래그 중: 단일 면(비걸침) 수렴 (ownerPageIndex = p3 인덱스 2)',
    mid.spanAlive === true && mid.ownerPageIndex === 2,
    `alive=${mid.spanAlive} owner=${mid.ownerPageIndex}`);

  // 핵심 단언: 드래그 중 3페이지 이미지가 문단에 주입되어야 한다.
  check('드래그 중: 수렴 후에도 이미지 오버랩 회피 유지 (foreign overlay 주입)',
    mid.names.length > 0,
    `names=${JSON.stringify(mid.names)}`);

  await page.mouse.up();
  await page.waitForTimeout(400);
}

// 커밋 후 대조.
const post = await page.evaluate(() => {
  const tf = document.getElementById('rco-doc').querySelector('x-layout-frame#rco-text-frame x-layout-text-frame');
  return { names: (tf.engine?.data?.overlayEngines ?? []).map((o) => o.constructor.name) };
});
check('커밋 후: 이미지 오버랩 회피 유지 (기존 정상 동작 대조)',
  post.names.length > 0,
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
