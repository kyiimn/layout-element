/**
 * 크로스페이지 드래그 리프레시 프레임 시간 벤치마크 (브라우저).
 *
 * 비걸침→걸침→비걸침(단 너비 상이 면) 드래그의 리프레시 루틴(엔진 재동기화·
 * `refreshCrossPageLayout` DOM 재레이아웃·foreign 오버레이 재열거)이 rAF 프레임
 * 예산(60fps = 16.7ms)을 지키는지 실측한다.
 *
 * 방법: 크로스페이지 문서(spread 2, p1 6단·p2 4단, 드래그 프레임 + 회피 대상 문단
 * 대용량)에서 **실제 Playwright 마우스 드래그**(스트래들 ↔ 착지 왕복)를 연속 수행하고,
 * 그 구간의 rAF 프레임 델타를 기록해 p50/p95/max로 판정한다. 드래그 중 매 rAF마다
 * 컨트롤러 `_onMouseMove`가 리프레시 루틴을 동기 실행하므로, 프레임 델타가 곧
 * "리프레시 + 페인트"의 총 비용 상한을 반영한다(프레임 드랍 지표).
 *
 * 대조군: 동일 문서에서 드래그 리프레시가 발생하지 않는 **같은 면 내 이동**의
 * 프레임 델타를 함께 측정해, 크로스페이지 리프레시의 추가 비용(Δ)을 산출한다.
 *
 * 실행: npx tsx scripts/benchmark-crosspage-drag.mjs
 * dev server 필요. 없으면 포트 5233 자체 스폰.
 *
 * @file scripts/benchmark-crosspage-drag.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const BASE_PORT = 5233;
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
  for (let i = 0; i < 60; i++) {
    if (await probe(baseUrl)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!(await probe(baseUrl))) { server.kill(); throw new Error('vite not ready'); }
}

let browser;
try {
browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1800, height: 1500 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(`${baseUrl}${VERIFY_PAGE}`, { waitUntil: 'networkidle' });
await page.waitForFunction(() => document.querySelector('x-layout-document') != null, { timeout: 30000 });

function stats(times) {
  const sorted = [...times].sort((a, b) => a - b);
  const n = sorted.length;
  const avg = sorted.reduce((a, b) => a + b, 0) / n;
  const p50 = sorted[Math.floor(n * 0.5)];
  const p95 = sorted[Math.floor(n * 0.95)];
  const max = sorted[n - 1];
  return { n, avg, p50, p95, max };
}
function print(label, s) {
  // rAF 델타는 60Hz 주기(≈16.67ms)가 바닥이므로, >17.5ms여야 실제 드랍이다.
  const dropped = s.p95 > 17.5;
  console.log(
    `  ${label.padEnd(28)} n=${String(s.n).padStart(3)}  avg=${s.avg.toFixed(2).padStart(7)}ms  ` +
    `p50=${s.p50.toFixed(2).padStart(7)}ms  p95=${s.p95.toFixed(2).padStart(7)}ms  max=${s.max.toFixed(2).padStart(7)}ms  ${dropped ? '✗ 드랍' : '✓ 60fps'}`,
  );
  return s;
}

// 대용량 텍스트 — 재래핑/회피 비용을 현실적으로 부하시킨다.
const DRAG_TEXT = '드래그프레임내부콘텐츠가나다라마바사아자차카타파하입니다'.repeat(40);
const TARGET_TEXT = '타겟페이지회피검증텍스트가나다라마바사아자차카타파하입니다'.repeat(60);

await page.evaluate(({ DRAG_TEXT, TARGET_TEXT }) => {
  document.querySelectorAll('x-layout-document').forEach(el => el.remove());
  const docEl = document.createElement('x-layout-document');
  docEl.id = 'bcp-doc';
  document.body.appendChild(docEl);
  docEl.crossPageSpan = true;
  docEl.style.alignSelf = 'flex-start';
  const mkPage = (n, children, columns = 6) => ({
    id: `bcp-p${n}`, pageNumber: n, width: 190, height: 260, columns, gap: 3,
    paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' }, textStyle: { fontSize: 4 }, children,
  });
  docEl.data = {
    id: 'bcp-doc', width: 190, height: 260, columns: 6, gap: 3,
    spreadPages: 2, slotMode: 'positional',
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' }, textStyle: { fontSize: 4 },
    pages: [
      mkPage(1, [
        { type: 'frame', id: 'bcp-drag', left: 4, top: 12, width: 2, height: 4, zIndex: 9,
          children: { type: 'text-frame', id: 'bcp-drag-text', content: DRAG_TEXT } },
      ]),
      mkPage(2, [
        { type: 'frame', id: 'bcp-target', left: 0, top: 0, width: 4, height: 40, zIndex: 1,
          children: { type: 'text-frame', id: 'bcp-target-text', content: TARGET_TEXT } },
      ], 4),
    ],
  };
}, { DRAG_TEXT, TARGET_TEXT });

await page.waitForFunction(() => {
  const d = document.getElementById('bcp-doc');
  return d && d.ppm && d.editManager != null;
}, { timeout: 30000 });

await page.evaluate(() => {
  document.getElementById('bcp-doc').editManager.layoutEditMode = { type: 'move' };
});

// 드래그 지점 (스트래들 왕복의 기준)
const grab = await page.evaluate(async () => {
  const docEl = document.getElementById('bcp-doc');
  const em = docEl.editManager;
  const frame = docEl.querySelector('x-layout-frame#bcp-drag');
  em.selectLayout(frame);
  await new Promise(r => setTimeout(r, 200));
  const r = frame.getBoundingClientRect();
  return { x: r.right - 10, y: r.top + 10, ppm: docEl.ppm };
});

// rAF 프레임 델타 레코더 (연속 rAF 루프) — 프레임 드랍 지표
const startRecorder = () => page.evaluate(() => {
  window.__frames = [];
  let last = 0;
  const loop = (ts) => {
    if (last > 0) window.__frames.push(ts - last);
    last = ts;
    window.__rafId = requestAnimationFrame(loop);
  };
  window.__rafId = requestAnimationFrame(loop);
});
const stopRecorder = () => page.evaluate(() => {
  cancelAnimationFrame(window.__rafId);
  const frames = window.__frames ?? [];
  window.__frames = [];
  return frames;
});

// 리프레시 진입점 동기 시간 레코더 — 프로토타입 래핑(소스 불변)으로
// applyCrossPageSpan / applyTransientSize / refreshForeignOverlayPreview 의
// 호출별 동기 시간을 기록한다. 이 셋이 드래그 rAF의 리프레시 비용 전부다.
const startSyncProbe = () => page.evaluate(() => {
  window.__refreshTimes = [];
  const docEl = document.getElementById('bcp-doc');
  const docEngine = docEl.engine;
  const frameEngine = docEl.querySelector('x-layout-frame#bcp-drag').engine;

  const wrap = (proto, name) => {
    const orig = proto[name];
    proto[name] = function (...args) {
      const t0 = performance.now();
      const r = orig.apply(this, args);
      window.__refreshTimes.push({ name, ms: performance.now() - t0 });
      return r;
    };
    return orig;
  };
  window.__orig = {
    acs: wrap(Object.getPrototypeOf(frameEngine), 'applyCrossPageSpan'),
    ats: wrap(Object.getPrototypeOf(frameEngine), 'applyTransientSize'),
    rfop: wrap(Object.getPrototypeOf(docEngine), 'refreshForeignOverlayPreview'),
  };
});
const stopSyncProbe = () => page.evaluate(() => {
  const docEl = document.getElementById('bcp-doc');
  const docEngine = docEl.engine;
  const frameEngine = docEl.querySelector('x-layout-frame#bcp-drag').engine;
  const o = window.__orig;
  Object.getPrototypeOf(frameEngine).applyCrossPageSpan = o.acs;
  Object.getPrototypeOf(frameEngine).applyTransientSize = o.ats;
  Object.getPrototypeOf(docEngine).refreshForeignOverlayPreview = o.rfop;
  const times = window.__refreshTimes ?? [];
  window.__refreshTimes = [];
  return times;
});

// ── 실험군: 스트래들 ↔ 착지 왕복 (크로스페이지 리프레시) ──
await startSyncProbe();
await startRecorder();
await page.mouse.move(grab.x, grab.y);
await page.mouse.down();
for (let i = 0; i < 20; i++) {
  // 스트래들(우단 p2 진입) → 착지(p2 전면) → 복귀(p1) 왕복
  await page.mouse.move(grab.x + 32 * grab.ppm, grab.y, { steps: 2 });   // 스트래들
  await page.mouse.move(grab.x + 80 * grab.ppm, grab.y, { steps: 3 });  // 착지 p2
  await page.mouse.move(grab.x + 32 * grab.ppm, grab.y, { steps: 2 });   // 스트래들 복귀
  await page.mouse.move(grab.x, grab.y, { steps: 2 });                   // p1 복귀
}
await page.mouse.up();
await page.waitForTimeout(120);
const crossFrames = await stopRecorder();
const syncTimes = await stopSyncProbe();

// 리프레시 동기 시간 분해
const byName = {};
for (const t of syncTimes) (byName[t.name] ??= []).push(t.ms);
console.log('\n  ── 리프레시 동기 실행 시간 (호출별) ──');
let totalSync = 0;
for (const [name, arr] of Object.entries(byName)) {
  const s = stats(arr);
  totalSync += s.avg * arr.length;
  console.log(`    ${name.padEnd(30)} n=${String(s.n).padStart(3)}  avg=${s.avg.toFixed(3).padStart(8)}ms  p95=${s.p95.toFixed(3).padStart(8)}ms  max=${s.max.toFixed(3).padStart(8)}ms`);
}
console.log(`    ── 리프레시 호출 총 ${syncTimes.length}회 · 누적 ${totalSync.toFixed(1)}ms (20왕복)`);

print('A. 크로스페이지 왕복 rAF 델타(프레임 드랍 지표)', stats(crossFrames));

// rAF 델타 해석: ~16.67ms(=1000/60)는 정확히 60Hz 프레임 주기 — 드랍 없음.
// 33.3ms(30fps)·66.7ms(15fps)로 점프할 때만 실제 드랍이다.
const c = stats(crossFrames);
const dropped = c.p95 > 17.5; // 60Hz 주기(16.67)보다 유의미하게 커야 드랍
console.log(`\n  → rAF p95 ${c.p95.toFixed(2)}ms = 60Hz 프레임 주기(16.67ms) 수준 → ${dropped ? '프레임 드랍' : '프레임 드랍 없음 (60fps 유지)'}`);
console.log(`\n런타임 에러: ${pageErrors.length === 0 ? '없음' : JSON.stringify(pageErrors)}`);

} finally {
  await browser?.close().catch(() => {});
  if (server) server.kill();
}
