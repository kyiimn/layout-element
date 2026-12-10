/**
 * 크로스페이지 드래그 × 스프레드 거터 통과 정합성 검증 (브라우저).
 *
 * 다중 펼침면(spread) 문서에서 스프레드 행 사이의 거터(SPREAD_ROW_GAP_MM=30mm,
 * 페이지가 없는 문서 배경)를 드래그 도중 통과할 때, `resolvePageAtPoint`가
 * `null`을 반환해 드래그 모드가 크로스페이지 ⇄ 정상 move로 토글되며 프레임
 * 좌표·transform이 오염되는 결함의 회귀 방어.
 *
 * 수정: `_resolveCrossPageDrag`(layout-edit-controller.ts) — 커서가 거터
 * (`null` 페이지)에 있으면 직전 크로스페이지 상태를 유지(sticky)하고, frame
 * 소속 페이지로 복귀할 때만 정상 move로 복귀한다.
 *
 * 검증 방식 — 차등 비교(검출력 증명):
 *   A(직행):  p2 프레임 → p1 드롭 지점 직행.
 *   B(거터):  p2 프레임 → p1 → 거터(행 사이 30mm) → p1 드롭 지점.
 *   두 시나리오의 최종 드롭 위치·소속 페이지가 동일해야 한다. 거터를 지나며
 *   상태가 오염되면 B의 결과가 A와 달라진다.
 *   추가로 B의 mid-drag 시점(커서가 거터에 있을 때) 프레임의 화면 위치가
 *   커서를 따라가고(transform 유지) 원 페이지로 튕겨 돌아가지 않음을 검증한다.
 *
 * 실행: npx tsx scripts/verify-crosspage-gutter.mjs
 * dev server(5174 → 5175 → 5173 순 탐지) 필요. 없으면 포트 5212 자체 스폰.
 *
 * @file scripts/verify-crosspage-gutter.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const BASE_PORT = 5212;
const BASE_URL_CANDIDATES = [
  'http://localhost:5174',
  'http://localhost:5175',
  'http://localhost:5173',
];
const VERIFY_PAGE = '/examples/crosspage-gutter-verify.html';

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
    const html = await res.text();
    return html.includes('<title>Crosspage Gutter Verify</title>');
  } catch { return false; }
}

/** 스폰한 vite 서버가 응답할 때까지 폴링한다. 최대 30초. */
async function waitForServer(url) {
  for (let i = 0; i < 60; i++) {
    if (await probe(url)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

let baseUrl = null;
let server = null;
for (const cand of BASE_URL_CANDIDATES) {
  if (await probe(cand)) { baseUrl = cand; break; }
}
if (!baseUrl) {
  server = spawn('npx', ['vite', 'dev', '--port', String(BASE_PORT), '--strictPort'], {
    cwd: pkgRoot,
    stdio: 'pipe',
    shell: true,
  });
  const spawnedUrl = `http://localhost:${BASE_PORT}`;
  if (await waitForServer(spawnedUrl)) baseUrl = spawnedUrl;
  else { server.kill(); throw new Error(`vite dev server not ready on ${spawnedUrl}`); }
}

const browser = await launchBrowser();
// 2행(펼침면) + 거터가 모두 뷰포트에 보이도록 충분히 큰 뷰포트.
const page = await browser.newPage({ viewport: { width: 1200, height: 1600 } });
const pageErrors = [];
page.on('pageerror', (err) => pageErrors.push(err.message));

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
 * id로 요소의 화면 rect를 조회한다.
 *
 * @param {string} id - 요소 id
 * @returns {Promise<{x:number,y:number,w:number,h:number,right:number,bottom:number}>} 화면 rect
 */
const rectOf = (id) => page.evaluate((elId) => {
  const r = document.getElementById(elId).getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
}, id);

/**
 * 프레임의 현재 소속 페이지·좌표·화면 중심을 조회한다.
 *
 * @returns {Promise<object>} 소속 페이지 id, left/top/position, 화면 rect
 */
const readFrame = () => page.evaluate(() => {
  const f = document.getElementById('drag-frame');
  const p = f?.closest('x-layout-page');
  const r = f?.getBoundingClientRect();
  return {
    present: !!f,
    page: p ? p.id : null,
    left: f ? f.left : null,
    top: f ? f.top : null,
    position: f ? f.position : null,
    cx: r ? r.left + r.width / 2 : null,
    cy: r ? r.top + r.height / 2 : null,
  };
});

/**
 * move 모드로 전환하고 drag-frame을 단일 선택한다.
 */
async function armMove() {
  await page.evaluate(() => {
    const em = document.getElementById('doc').editManager;
    em.selectLayoutExclusive(document.getElementById('drag-frame'));
    em.layoutEditMode = { type: 'move' };
  });
}

/**
 * 여러 경유점을 순서대로 지나는 신뢰 마우스 드래그를 수행한다.
 *
 * @param {Array<[number, number]>} points - [x, y] 경유점 목록 (첫 점 = 시작)
 * @param {{drop?: boolean}} opts - drop: 마지막 점에서 mouseup
 */
async function dragPath(points, { drop = true } = {}) {
  const [sx, sy] = points[0];
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i];
    await page.mouse.move(x, y, { steps: 6 });
  }
  await page.waitForTimeout(120);
  if (drop) await page.mouse.up();
}

/** 시나리오 격리를 위해 페이지를 리로드한다. */
async function reloadReady() {
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(
    () => document.getElementById('ready-flag')?.textContent === 'GUTTER_VERIFY_READY',
    { timeout: 30_000 },
  );
  await page.waitForTimeout(300);
}

// ── 0. 초기 구조 ────────────────────────────────────────────────
await page.goto(`${baseUrl}${VERIFY_PAGE}`, { waitUntil: 'networkidle' });
await page.waitForFunction(
  () => document.getElementById('ready-flag')?.textContent === 'GUTTER_VERIFY_READY',
  { timeout: 30_000 },
);
await page.waitForTimeout(400);

const p1 = await rectOf('doc-p1');
const p2 = await rectOf('doc-p2');
const p3 = await rectOf('doc-p3');

{
  const init = await page.evaluate(() => {
    const doc = document.getElementById('doc');
    return { ppm: doc.ppm, pages: doc.items.length, spreadPages: doc.spreadPages };
  });
  check('초기: 3페이지 마운트', init.pages === 3, `pages=${init.pages}`);
  check('초기: spreadPages=2 (거터 존재)', init.spreadPages === 2, `spreadPages=${init.spreadPages}`);
  // p3가 p1 아래(2행)에 있어 행 사이 30mm 거터가 실존하는지 검증.
  check('초기: p3는 2행(p1 아래) — 거터 존재',
    p3.y > p1.bottom && p3.x === p1.x,
    `p1.bottom=${p1.bottom.toFixed(0)} p3.y=${p3.y.toFixed(0)}`);
}

// 거터(행 사이 30mm 밴드)의 중앙 y좌표. p1 아래 ~ p3 위.
const gutterY = (p1.bottom + p3.y) / 2;
// p1 위 중앙 드롭 지점.
const dropX = p1.x + p1.w * 0.5;
const dropY = p1.y + p1.h * 0.5;

// ── 1. 시나리오 A: 직행 드롭 ────────────────────────────────────
{
  await armMove();
  const fr = await readFrame();
  await dragPath([[fr.cx, fr.cy], [dropX, dropY]]);
  await page.waitForTimeout(150);
  const r = await readFrame();
  check('A(직행): p1로 reparent', r.page === 'doc-p1', `page=${r.page}`);
  check('A(직행): static 유지', r.position === 'static', `position=${r.position}`);
  const posA = { left: r.left, top: r.top };
  globalThis.__posA = posA;
  await page.evaluate(() => {
    const em = document.getElementById('doc').editManager;
    em.layoutEditMode = false;
    em.clearLayoutSelection(false);
  });
}

// ── 2. 시나리오 B: 거터 통과 후 드롭 ─────────────────────────────
await reloadReady();
{
  // 리로드 후 rect 재측정.
  const p1b = await rectOf('doc-p1');
  const p2b = await rectOf('doc-p2');
  const p3b = await rectOf('doc-p3');
  const gutterYb = (p1b.bottom + p3b.y) / 2;
  const dropXb = p1b.x + p1b.w * 0.5;
  const dropYb = p1b.y + p1b.h * 0.5;

  await armMove();
  const fr = await readFrame();
  // p2 → p1 → 거터(행 사이) → p1 → 드롭.
  await dragPath([
    [fr.cx, fr.cy],
    [dropXb, dropYb],
    [dropXb, gutterYb],
    [dropXb, dropYb],
  ]);

  // mid-drag 아님 — 드롭까지 진행했으므로 최종 상태 검증.
  await page.waitForTimeout(150);
  const r = await readFrame();
  check('B(거터): p1로 reparent', r.page === 'doc-p1', `page=${r.page}`);
  check('B(거터): static 유지', r.position === 'static', `position=${r.position}`);
  check('B(거터): 드롭 위치 === A(직행) 위치 (상태 오염 없음)',
    r.left === globalThis.__posA.left && r.top === globalThis.__posA.top,
    `A=(${globalThis.__posA.left},${globalThis.__posA.top}) B=(${r.left},${r.top})`);
  await page.evaluate(() => {
    const em = document.getElementById('doc').editManager;
    em.layoutEditMode = false;
    em.clearLayoutSelection(false);
  });
}

// ── 3. 시나리오 C: mid-drag 거터 시점 transform 유지 ──────────────
await reloadReady();
{
  const p1c = await rectOf('doc-p1');
  const p2c = await rectOf('doc-p2');
  const p3c = await rectOf('doc-p3');
  const gutterYc = (p1c.bottom + p3c.y) / 2;
  const dropXc = p1c.x + p1c.w * 0.5;

  await armMove();
  const fr = await readFrame();
  await page.mouse.move(fr.cx, fr.cy);
  await page.mouse.down();
  await page.mouse.move(dropXc, p1c.y + p1c.h * 0.5, { steps: 6 });
  await page.waitForTimeout(120);
  // 커서를 거터로 이동 — 이 시점 프레임이 커서를 따라가야 한다(transform 유지).
  await page.mouse.move(dropXc, gutterYc, { steps: 6 });
  await page.waitForTimeout(150);

  const mid = await readFrame();
  // 거터에 커서가 있어도 프레임 화면 중심이 p1 근처(커서 근처)에 있어야 하고,
  // 원 페이지 p2로 튕겨 돌아가지 않아야 한다. p1 중심(x) 부근 + p1 하단 근처(y)
  // 에 프레임이 남아있는지 확인 (p2로 복귀하면 cx가 p2 영역으로 이동).
  const onP1Column = mid.cx !== null && mid.cx > p1c.x && mid.cx < p1c.right;
  check('C(mid-drag): 거터에서 프레임이 커서 따라감 (p1 쪽 유지)', onP1Column,
    `cx=${mid.cx?.toFixed(0)} p1=[${p1c.x.toFixed(0)},${p1c.right.toFixed(0)}]`);
  check('C(mid-drag): 원 페이지 p2로 튕김 없음',
    mid.cx === null || !(mid.cx > p2c.x && mid.cx < p2c.right),
    `cx=${mid.cx?.toFixed(0)} p2=[${p2c.x.toFixed(0)},${p2c.right.toFixed(0)}]`);

  await page.mouse.up();
  await page.waitForTimeout(100);
}

// ── 4. 런타임 에러 없음 ──────────────────────────────────────────
check('런타임 에러 없음', pageErrors.length === 0, JSON.stringify(pageErrors.slice(-3)));

console.log(`\n=== Results: ${passCount} passed, ${failCount} failed ===`);

await browser.close();
if (server) server.kill();
process.exit(failCount > 0 ? 1 : 0);
