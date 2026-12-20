/**
 * (b) 중첩 콘텐츠 걸침 오버랩 — 제스처(리사이즈) 중 내부 회피 검증 (브라우저).
 *
 * 걸침 프레임 X가 중첩 콘텐츠(frame A(텍스트) + frame B(절대 이미지, A와 겹침,
 * z 더 높음))를 담을 때, 리사이즈로 X를 걸침 전환하는 제스처 중(마우스업 전)에
 * A의 텍스트가 B를 내부 회피하는지(overlayEngines에 B 포함 + DOM 재렌더)를
 * 단언한다. 커밋 경로는 verify-cross-page-nested-overlap-node.mjs가 소유.
 *
 * 실행: npx tsx scripts/verify-cross-page-nested-overlap-browser.mjs
 * dev server 필요. 없으면 포트 5232 자체 스폰.
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5232;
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
await page.waitForFunction(() => document.querySelector('x-layout-document') != null, { timeout: 30_000 });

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

await page.evaluate(({ TEXT, IMG_DATA_URI }) => {
  document.querySelectorAll('x-layout-document').forEach((el) => el.remove());
  const docEl = document.createElement('x-layout-document');
  docEl.id = 'nzb-doc';
  document.body.appendChild(docEl);
  docEl.crossPageSpan = true;
  docEl.style.alignSelf = 'flex-start';
  docEl.style.transform = 'scale(0.45)';
  docEl.style.transformOrigin = 'top left';

  const mkPage = (n, children) => ({
    id: `nzb-p${n}`, pageNumber: n, width: 190, height: 260, columns: 6, gap: 3,
    paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
    textStyle: { fontSize: 4 }, children,
  });

  docEl.data = {
    id: 'nzb-doc',
    width: 190, height: 260, columns: 6, gap: 3,
    spreadPages: 3, slotMode: 'positional',
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
    textStyle: { fontSize: 4 },
    pages: [
      mkPage(1, [
        // 우측 리사이즈로 p2로 걸침 전환할 중첩 콘텐츠 프레임
        {
          type: 'frame', id: 'nzb-span', left: 3, top: 0, width: 3, height: 20, zIndex: 1,
          children: [
            { type: 'frame', id: 'nzb-A', left: 0, top: 0, width: 3, height: 20, children: { type: 'text-frame', id: 'nzb-A-text', content: TEXT } },
            { type: 'frame', id: 'nzb-B', position: 'absolute', left: 20, top: 0, width: 40, height: 40, zIndex: 5, children: { type: 'image', id: 'nzb-B-img', url: IMG_DATA_URI, objectFit: 'none', x: 0, y: 0, width: 40, height: 40, textWrapMode: 'frame' } },
          ],
        },
      ]),
      mkPage(2, []),
      mkPage(3, []),
    ],
  };
}, { TEXT, IMG_DATA_URI });

await page.waitForFunction(() => {
  const d = document.getElementById('nzb-doc');
  return d && d.ppm && d.editManager != null;
}, { timeout: 30_000 });
await page.evaluate(() => {
  const docEl = document.getElementById('nzb-doc');
  docEl.editManager.setScale(0.45);
  docEl.editManager.layoutEditMode = { type: 'move' };
});
await page.waitForTimeout(400);

// 사전: 비걸침 — 중첩 A 텍스트가 B를 이미 회피하는지 (기준)
const pre = await page.evaluate(() => {
  const tf = document.getElementById('nzb-doc').querySelector('x-layout-frame#nzb-A x-layout-text-frame');
  return { names: (tf.engine?.data?.overlayEngines ?? []).map((o) => o._source?.data?.id ?? o.data?.id ?? '?') };
});
check('사전(비걸침): A 텍스트가 B를 내부 회피', pre.names.includes('nzb-B'), `names=${JSON.stringify(pre.names)}`);

// render 스파이 설치 — 제스처 중 중첩 text-frame이 실제로 재렌더되는지 계측.
await page.evaluate(() => {
  const tf = document.getElementById('nzb-doc').querySelector('x-layout-frame#nzb-A x-layout-text-frame');
  const orig = tf.render.bind(tf);
  tf.__renderCount = 0;
  tf.render = function () { this.__renderCount++; return orig(); };
});

const handle = await page.evaluate(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const docEl = document.getElementById('nzb-doc');
  const em = docEl.editManager;
  const frame = docEl.querySelector('x-layout-frame#nzb-span');
  em.selectLayout(frame);
  await sleep(200);
  const h = frame.shadowRoot?.querySelector('.resize-handle[data-handle="right"]');
  if (!h) return null;
  const hr = h.getBoundingClientRect();
  return { hx: hr.left + hr.width / 2, hy: hr.top + hr.height / 2 };
});
check('우측 리사이즈 핸들 확보', handle !== null, handle ? 'ok' : 'no-handle');

if (handle) {
  const rects = await page.evaluate(() => {
    const docEl = document.getElementById('nzb-doc');
    const p1 = docEl.querySelector('x-layout-page#nzb-p1').getBoundingClientRect();
    const p2 = docEl.querySelector('x-layout-page#nzb-p2').getBoundingClientRect();
    return { p1Left: p1.left, ppm: (p2.left - p1.left) / 190 };
  });
  const targetX = rects.p1Left + (190 + 62.7) * rects.ppm;
  await page.mouse.move(handle.hx, handle.hy);
  await page.mouse.down();
  await page.mouse.move((handle.hx + targetX) / 2, handle.hy, { steps: 4 });
  await page.mouse.move(targetX, handle.hy, { steps: 8 });
  await page.waitForTimeout(200);

  const mid = await page.evaluate(() => {
    const docEl = document.getElementById('nzb-doc');
    const span = docEl.querySelector('x-layout-frame#nzb-span');
    const tf = docEl.querySelector('x-layout-frame#nzb-A x-layout-text-frame');
    const names = (tf.engine?.data?.overlayEngines ?? []).map((o) => o._source?.data?.id ?? o.data?.id ?? '?');
    return {
      spanAlive: !!span.engine?.crossPageSpan,
      names,
    };
  });
  check('드래그 중: 걸침 프리뷰 활성', mid.spanAlive === true, `alive=${mid.spanAlive}`);
  check('드래그 중: A 텍스트가 B를 내부 회피 (엔진 overlayEngines)', mid.names.includes('nzb-B'), `names=${JSON.stringify(mid.names)}`);

  const renderCount = await page.evaluate(() => {
    const tf = document.getElementById('nzb-doc').querySelector('x-layout-frame#nzb-A x-layout-text-frame');
    return tf.__renderCount ?? 0;
  });
  check('드래그 중: 중첩 A text-frame이 재렌더됨 (DOM 표시 갱신)', renderCount > 0, `renderCount=${renderCount}`);

  await page.mouse.up();
  await page.waitForTimeout(400);
}

const post = await page.evaluate(() => {
  const tf = document.getElementById('nzb-doc').querySelector('x-layout-frame#nzb-A x-layout-text-frame');
  return { names: (tf.engine?.data?.overlayEngines ?? []).map((o) => o._source?.data?.id ?? o.data?.id ?? '?') };
});
check('커밋 후: A 텍스트가 B를 내부 회피 (대조)', post.names.includes('nzb-B'), `names=${JSON.stringify(post.names)}`);

check('런타임 에러 없음', pageErrors.length === 0, pageErrors.length > 0 ? `errors=${JSON.stringify(pageErrors)}` : '');

await browser.close();
if (server) server.kill();

console.log(`\n=== Results: ${passCount} passed, ${failCount} failed ===`);
if (failCount > 0) {
  console.log('Failures:');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
