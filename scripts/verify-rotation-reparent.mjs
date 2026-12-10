/**
 * 회전 frame reparent (v1 가드 해제) 검증 (브라우저).
 *
 * 구 reparent v1 가드(FRAME_HISTORY.md § 2.3)(회전 frame 진입 차단)를 해제하여,
 * 회전 frame도 페이지 간/컨테이너 간 이동이 가능해졌다. 드롭 좌표는 회전 불변인
 * 중심(AABB 중심) 앵커 + 초과분 역회전으로 S-공간 원점을 복원한다.
 *
 * 검증: 회전 frame이 드롭 시 (1) 대상 페이지로 이동, (2) rotation 보존,
 * (3) 런타임 에러 없음. 위치 정밀도는 v1에서 근사(회전·클램프·초과분 상호작용)다.
 *
 * 실행: npx tsx scripts/verify-rotation-reparent.mjs
 * dev server 필요. 없으면 포트 5201 자체 스폰.
 *
 * @file scripts/verify-rotation-reparent.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const BASE_PORT = 5201;
const VERIFY_PAGE = '/examples/document-edit-verify.html';
const BASE_URL_CANDIDATES = ['http://localhost:5174', 'http://localhost:5175', 'http://localhost:5173'];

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
  server = spawn('npx', ['vite', 'dev', '--port', String(BASE_PORT), '--strictPort'], { cwd: pkgRoot, stdio: 'pipe', shell: true });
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
function check(name, ok, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) passCount++;
  else { failCount++; failures.push(name); }
}

const rectOf = (id) => page.evaluate((elId) => {
  const r = document.getElementById(elId).getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
}, id);

// ── 회전 frame → p2로 드래그 ──────────────────────────────
await page.evaluate(() => { document.getElementById('frame-move').rotation = 30; });
await page.evaluate(() => {
  const em = document.getElementById('doc').editManager;
  em.selectLayoutExclusive(document.getElementById('frame-move'));
  em.layoutEditMode = { type: 'move' };
});
const fr = await rectOf('frame-move');
const p2 = await rectOf('doc-p2');
await page.mouse.move(fr.x + fr.w / 2, fr.y + fr.h / 2);
await page.mouse.down();
await page.mouse.move(p2.x + p2.w * 0.3, p2.y + p2.h * 0.4, { steps: 8 });
await page.waitForTimeout(150);
await page.mouse.up();
await page.waitForTimeout(200);

const after = await page.evaluate(() => {
  const f = document.getElementById('frame-move');
  const p = f.closest('x-layout-page');
  return { page: p ? p.id : null, rotation: f.rotation, position: f.position, left: f.left, top: f.top };
});
check('회전 frame: p1 → p2 이동', after.page === 'doc-p2', `page=${after.page}`);
check('회전 frame: rotation 보존', after.rotation === 30, `rotation=${after.rotation}`);
check('회전 frame: position 유지', after.position === 'static', `position=${after.position}`);
check('회전 static frame: 단/라인 정수 스냅', Number.isInteger(after.left) && Number.isInteger(after.top),
  `left=${after.left} top=${after.top}`);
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
