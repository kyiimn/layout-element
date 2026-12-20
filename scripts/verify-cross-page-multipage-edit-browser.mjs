/**
 * 다중 면·우측 시작 스팬 insert 회귀 (H4) — 소유 면이 행 최좌측이 아닌 경우
 * 프리뷰/커밋 좌표가 1면으로 튀지 않는지 실 마우스로 검증한다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-multipage-edit-browser.mjs
 * ```
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5226;
const CANDIDATES = ['http://localhost:5175', 'http://localhost:5173'];

async function probe(url) {
  try {
    const r = await fetch(`${url}/examples/bench.html`);
    if (!r.ok) return false;
    return (await r.text()).includes('<title>Layout Element Benchmark</title>');
  } catch { return false; }
}
let baseUrl = null; let server = null;
for (const c of CANDIDATES) if (await probe(c)) { baseUrl = c; break; }
if (!baseUrl) {
  server = spawn('npx', ['vite', 'dev', '--port', String(BASE_PORT), '--strictPort'], { cwd: pkgRoot, stdio: 'ignore' });
  baseUrl = `http://localhost:${BASE_PORT}`;
  for (let i = 0; i < 60; i++) { if (await probe(baseUrl)) break; await new Promise(r => setTimeout(r, 500)); }
}

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

function mkPage(id, pageNumber, children = []) {
  return { id, pageNumber, width: 190, height: 200, columns: 6, gap: 3,
    paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
    paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 }, children };
}

async function run(page, { spread, slotMode, pages, startPageIdx, endPageIdx }) {
  const result = await page.evaluate(async ({ spread, slotMode, pages }) => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    document.querySelectorAll('x-layout-document').forEach(e => e.remove());
    const docEl = document.createElement('x-layout-document');
    document.body.appendChild(docEl);
    docEl.crossPageSpan = true;
    docEl.data = {
      id: 'mp-doc', width: 190, height: 200, columns: 6, gap: 3, spreadPages: spread,
      ...(slotMode === 'positional' && { slotMode }),
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 }, pages,
    };
    await docEl.render();
    await sleep(400);
    const rects = [...docEl.querySelectorAll('x-layout-page')].map(el => { const r = el.getBoundingClientRect(); return { id: el.id, l: r.left, t: r.top, r: r.right, b: r.bottom }; });
    docEl.editManager.insertMode = { type: 'frame', position: 'absolute' };
    return { rects };
  }, { spread, slotMode, pages });

  const start = result.rects[startPageIdx];
  const end = result.rects[endPageIdx];
  const sx = start.l + (start.r - start.l) * 0.6;
  const sy = start.t + (start.b - start.t) * 0.3;
  const ex = end.l + (end.r - end.l) * 0.35;
  const ey = sy + 120;
  await page.mouse.move(sx, sy); await page.mouse.down();
  await page.mouse.move((sx + ex) / 2, (sy + ey) / 2, { steps: 6 });
  await page.mouse.move(ex, ey, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(900);

  const out = await page.evaluate((startPageId) => {
    const docEl = document.querySelector('x-layout-document');
    const span = [...docEl.querySelectorAll('x-layout-frame')].find(f => f.engine?.crossPageSpan);
    if (!span) {
      const frames = [...docEl.querySelectorAll('x-layout-frame')].map(f => ({ id: f.id, page: f.parentElement?.id, pos: f.position, l: f.left, w: f.width }));
      return { span: false, flag: docEl.crossPageSpan, frames, inbound: docEl.engine.pageEngines.map(p => p.crossPageInbound.length) };
    }
    const pageEl = span.parentElement;
    const sr = span.getBoundingClientRect();
    const pr = pageEl.getBoundingClientRect();
    return {
      span: true,
      ownerId: pageEl.id,
      ownerIsStart: pageEl.id === startPageId,
      frameLeftInOwnerMm: (sr.left - pr.left) / docEl.ppm,
      cross: span.engine.data.crossPage ?? null,
      spanW: span.engine.crossPageSpan.spanWidthMm,
    };
  }, pages[startPageIdx].id);
  return out;
}

try {
  const browser = await launchBrowser();
  const page = await browser.newPage();
  page.on('pageerror', e => console.error('[pageerror]', e.message));
  await page.setViewportSize({ width: 1700, height: 1800 });
  await page.goto(`${baseUrl}/examples/bench.html?_=${Date.now()}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30000 });

  // ① 3면 spread3 slotMode positional — 2면→3면 insert (소유 면 = 2면)
  const a = await run(page, {
    spread: 3, slotMode: 'positional',
    pages: [mkPage('mp-a1', 1), mkPage('mp-a2', 2), mkPage('mp-a3', 3)],
    startPageIdx: 1, endPageIdx: 2,
  });
  check('① 스팬 생성', a.span === true);
  check('① 소유 면 = 2면 (1면 튐 없음)', a.ownerIsStart === true, `owner=${a.ownerId}`);
  check('① descriptor destCount 1', a.cross?.destCount === 1, JSON.stringify(a.cross));

  // ② spread2 홀짝(page-number 기본) — 2면→3면 insert (1면은 표지 단독 행)
  const b = await run(page, {
    spread: 2,
    pages: [mkPage('mp-b1', 1), mkPage('mp-b2', 2), mkPage('mp-b3', 3)],
    startPageIdx: 1, endPageIdx: 2,
  });
  check('② 스팬 생성', b.span === true);
  check('② 소유 면 = 2면 (우측 시작 좌표 오차 없음)', b.ownerIsStart === true, `owner=${b.ownerId}`);
  check('② 소유 면 로컬 좌표 유효', b.frameLeftInOwnerMm > 0 && b.frameLeftInOwnerMm < 190, `left=${b.frameLeftInOwnerMm?.toFixed(1)}mm`);

  await browser.close();
} finally {
  if (server) server.kill();
}

console.log('');
if (failures.length > 0) { console.log(`FAILURES: ${failures.join(', ')}`); console.log(`=== ${failures.length} failed ===`); process.exit(1); }
console.log('=== ALL PASS ===');
