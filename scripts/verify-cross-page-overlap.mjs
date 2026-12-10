/**
 * 크로스페이지 드래그 중 오버랩 회피 (임시 오버레이) 검증 (브라우저).
 *
 * 드래그 중인 frame이 다른 페이지로 넘어갈 때, 아직 드롭 전(drag 중)에도 대상
 * 페이지 문단이 드래그 frame을 회피해야 한다. 이는 `PageEngine._transientOverlays`
 * + `TransientOverlay`(대상 페이지 로컬 rect)를 대상 페이지 문단의
 * `overlayEngines`에 주입하여 달성한다. 드롭 시 실제 reparent로 대체되고
 * 임시 오버레이는 해제된다.
 *
 * 검증: 드래그 중 대상 페이지 문단의 `overlayEngines`에 `TransientOverlay`가
 * 주입되는지, 드롭 후 실제 `FrameEngine`으로 대체되는지 확인한다.
 * (스팬 이동 후 정지 상태 회피는 move-content B-27 시나리오에서 검증 —
 * 이 픽스처는 pageStart:'right'·spread 2로 p1/p2가 행을 공유하지 않아
 * 스팬이 해석되지 않는다.)
 *
 * 실행: npx tsx scripts/verify-cross-page-overlap.mjs
 * dev server 필요. 없으면 포트 5199 자체 스폰.
 *
 * @file scripts/verify-cross-page-overlap.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const BASE_PORT = 5199;
const VERIFY_PAGE = '/examples/document-edit-verify.html';

const BASE_URL_CANDIDATES = [
  'http://localhost:5174',
  'http://localhost:5175',
  'http://localhost:5173',
];

/**
 * 후보 URL이 이 패키지의 Vite 서버인지 검증한다.
 *
 * @param {string} url - 후보 base URL
 * @returns {Promise<boolean>} 검증 페이지 서빙 여부
 */
async function probe(url) {
  try {
    const res = await fetch(`${url}${VERIFY_PAGE}`);
    if (!res.ok) return false;
    return (await res.text()).includes('<title>Document Edit Verify</title>');
  } catch { return false; }
}

let baseUrl = null;
let server = null;
for (const cand of BASE_URL_CANDIDATES) {
  if (await probe(cand)) { baseUrl = cand; break; }
}
if (!baseUrl) {
  server = spawn('npx', ['vite', 'dev', '--port', String(BASE_PORT), '--strictPort'], {
    cwd: pkgRoot, stdio: 'pipe', shell: true,
  });
  const spawnedUrl = `http://localhost:${BASE_PORT}`;
  let ready = false;
  for (let i = 0; i < 60; i++) {
    if (await probe(spawnedUrl)) { ready = true; baseUrl = spawnedUrl; break; }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!ready) { server.kill(); throw new Error(`vite dev server not ready on ${spawnedUrl}`); }
}

const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1700, height: 1500 } });
const pageErrors = [];
page.on('pageerror', (err) => pageErrors.push(err.message));
await page.goto(`${baseUrl}${VERIFY_PAGE}`, { waitUntil: 'networkidle' });
await page.waitForFunction(
  () => document.getElementById('ready-flag')?.textContent === 'DOC_VERIFY_READY',
  { timeout: 30_000 },
);
await page.waitForTimeout(500);

let passCount = 0;
let failCount = 0;
const failures = [];
/**
 * 검증 항목을 기록한다.
 *
 * @param {string} name - 항목명
 * @param {boolean} ok - 통과 여부
 * @param {string} detail - 부가 정보
 */
function check(name, ok, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) passCount++;
  else { failCount++; failures.push(name); }
}

/**
 * 요소의 화면 rect를 조회한다.
 *
 * @param {string} id - 요소 id
 * @returns {Promise<{x: number, y: number, w: number, h: number}>} 화면 rect
 */
const rectOf = (id) => page.evaluate((elId) => {
  const r = document.getElementById(elId).getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
}, id);

/**
 * 대상 프레임의 문단 overlayEngines를 조회한다.
 *
 * @param {string} id - frame id
 * @returns {Promise<{count: number, hasTransient: boolean, names: string[]}>}
 */
const readOverlay = (id) => page.evaluate((elId) => {
  const tf = document.getElementById(elId)?.querySelector('x-layout-text-frame');
  if (!tf || !tf.engine) return { count: -1, hasTransient: false, names: [] };
  const overlays = tf.engine.data.overlayEngines;
  return {
    count: overlays.length,
    hasTransient: overlays.some((o) => o.constructor.name === 'TransientOverlay'),
    names: overlays.map((o) => o.constructor.name),
  };
}, id);

// ── 픽스처: p2에 오버랩 대상 문단, p1에 드래그할 frame 주입 ──────
await page.evaluate(() => {
  const p2 = document.getElementById('doc-p2');
  p2.appendChildData({
    type: 'frame', id: 'frame-p2-text', left: 0, top: 0, width: 4, height: 30, position: 'static',
    children: [{ type: 'text-frame', content: '페이지 투 오버랩 회피 검증 텍스트입니다. '.repeat(10) }],
  });
  const p1 = document.getElementById('doc-p1');
  p1.appendChildData({
    type: 'frame', id: 'frame-drag-over', left: 0, top: 22, width: 2, height: 8, position: 'static', zIndex: 5,
    children: [{ type: 'text-frame', content: '드래그 프레임 본문 텍스트입니다. ' }],
  });
});

const before = await readOverlay('frame-p2-text');
check('드래그 전: p2 문단 overlayEngines 비어 있음', before.count === 0, `count=${before.count}`);

// ── 크로스페이지 드래그 (mouseup 없이 mid-drag에서 확인) ─────────
await page.evaluate(() => {
  const em = document.getElementById('doc').editManager;
  em.selectLayoutExclusive(document.getElementById('frame-drag-over'));
  em.layoutEditMode = { type: 'move' };
});
const fr = await rectOf('frame-drag-over');
const tfRect = await rectOf('frame-p2-text');
await page.mouse.move(fr.x + fr.w / 2, fr.y + fr.h / 2);
await page.mouse.down();
await page.mouse.move(tfRect.x + tfRect.w / 2, tfRect.y + tfRect.h / 2, { steps: 8 });
await page.waitForTimeout(200);

const mid = await readOverlay('frame-p2-text');
check('드래그 중: p2 문단에 임시 오버레이(TransientOverlay) 주입',
  mid.hasTransient && mid.count >= 1,
  `count=${mid.count} hasTransient=${mid.hasTransient} names=${JSON.stringify(mid.names)}`);

await page.mouse.up();
await page.waitForTimeout(200);

const after = await readOverlay('frame-p2-text');
check('드롭 후: 임시 오버레이 해제 + 실제 FrameEngine으로 대체',
  !after.hasTransient && after.names.includes('FrameEngine'),
  `names=${JSON.stringify(after.names)}`);

// ── 다중 선택 크로스페이지 드래그 (임시 오버레이 2개) ─────────
await page.evaluate(() => {
  const p1 = document.getElementById('doc-p1');
  p1.appendChildData({
    type: 'frame', id: 'frame-ms-ov-a', left: 0, top: 20, width: 2, height: 8, position: 'static', zIndex: 5,
    children: [{ type: 'text-frame', content: '다중 A.' }],
  });
  p1.appendChildData({
    type: 'frame', id: 'frame-ms-ov-b', left: 2, top: 20, width: 2, height: 8, position: 'static', zIndex: 5,
    children: [{ type: 'text-frame', content: '다중 B.' }],
  });
});
await page.evaluate(() => {
  const em = document.getElementById('doc').editManager;
  em.selectLayout(['frame-ms-ov-a', 'frame-ms-ov-b']);
  em.layoutEditMode = { type: 'move' };
});
const frA = await rectOf('frame-ms-ov-a');
const tfRect2 = await rectOf('frame-p2-text');
await page.mouse.move(frA.x + frA.w / 2, frA.y + frA.h / 2);
await page.mouse.down();
await page.mouse.move(tfRect2.x + tfRect2.w / 2, tfRect2.y + tfRect2.h / 2, { steps: 8 });
await page.waitForTimeout(200);

const midMulti = await readOverlay('frame-p2-text');
check('다중 선택 드래그 중: p2 문단에 임시 오버레이 2개 주입',
  midMulti.names.filter((n) => n === 'TransientOverlay').length >= 2,
  `count=${midMulti.count} names=${JSON.stringify(midMulti.names)}`);

await page.mouse.up();
await page.waitForTimeout(200);

const afterMulti = await readOverlay('frame-p2-text');
check('다중 선택 드롭 후: 임시 오버레이 전부 해제',
  !afterMulti.hasTransient,
  `hasTransient=${afterMulti.hasTransient} names=${JSON.stringify(afterMulti.names)}`);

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
