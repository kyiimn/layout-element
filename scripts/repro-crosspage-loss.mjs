/**
 * [재현] 실 저장본 문서(beaefe7c v3)로 크로스페이지 드랍 이벤트 추적.
 *
 * 실앱 page-layout의 실제 pageData(4페이지, spreadPages:3, 페이지 padding 10mm,
 * 명시적 컬럼 폭 배열)를 하니스에 적재하고, 편집 이벤트(layoutRemove/Add/Move)와
 * 드랍 후 DOM/데이터 상태를 추적해 프레임 유실 지점을 특정한다.
 *
 * 실행: npx tsx scripts/repro-crosspage-loss.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const BASE_PORT = 5211;
const VERIFY_PAGE = '/examples/crosspage-repro.html';

async function probe(url) {
  try {
    const res = await fetch(`${url}${VERIFY_PAGE}`);
    if (!res.ok) return false;
    const html = await res.text();
    return html.includes('<title>Crosspage Repro</title>');
  } catch { return false; }
}

async function waitForServer(url) {
  for (let i = 0; i < 60; i++) {
    if (await probe(url)) return true;
    await new Promise(r => setTimeout(r, 500));
  }
  return false;
}

let baseUrl = null;
let server = null;
for (const cand of ['http://localhost:5174', 'http://localhost:5175', 'http://localhost:5173']) {
  if (await probe(cand)) { baseUrl = cand; break; }
}
if (!baseUrl) {
  server = spawn('npx', ['vite', 'dev', '--port', String(BASE_PORT), '--strictPort'], {
    cwd: pkgRoot, stdio: 'pipe', shell: true,
  });
  const spawnedUrl = `http://localhost:${BASE_PORT}`;
  if (await waitForServer(spawnedUrl)) baseUrl = spawnedUrl;
  else { server.kill(); throw new Error('vite dev server not ready'); }
}

let browser;
let hasLoss = false;
try {
browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1700, height: 1500 } });
const pageErrors = [];
page.on('pageerror', err => pageErrors.push(err.message));

await page.goto(`${baseUrl}${VERIFY_PAGE}`, { waitUntil: 'networkidle' });
await page.waitForFunction(
  () => document.getElementById('ready-flag')?.textContent === 'REPRO_READY',
  { timeout: 30_000 },
);
await page.waitForTimeout(500);

/** 실 문서 로드 + 조건 적용. frameIdx: 드래그할 page[0] 자식 프레임 인덱스. */
const setupReal = (conds) => page.evaluate(async (c) => {
  window.__events = [];
  const doc = document.getElementById('doc');
  await window.__repro.loadReal();
  window.__repro.setHostMimic(c.hostMimic);
  window.__repro.setZoom(c.zoomScale ?? 1);
  const em = doc.editManager;
  em.layoutEditMode = { type: 'move' };
  em.clearLayoutSelection(false);

  // 이벤트 트레이서 설치
  const log = (type) => (ev) => {
    window.__events.push({
      type,
      source: ev.source ?? null,
      canceled: ev.canceled ?? null,
      el: ev.element?.id ?? ev.layoutElement?.id ?? null,
      container: ev.container?.id ?? ev.newContainer?.id ?? null,
      prevContainer: ev.previousContainer?.id ?? null,
      elTag: ev.element?.localName ?? ev.layoutElement?.localName ?? null,
      containerTag: (ev.container ?? ev.newContainer)?.localName ?? null,
    });
  };
  for (const t of ['layoutRemove', 'layoutAdd', 'layoutMove', 'layoutSelectionChange', 'insert', 'insertCancel']) {
    em.addEventListener(t, log(t));
  }

  // 소스 프레임 확보 — page[0]의 frameIdx번째 프레임
  const srcPage = doc.items[0];
  const frames = Array.from(srcPage.children).filter((c) => c.localName === 'x-layout-frame');
  const srcFrame = frames[c.frameIdx];
  em.selectLayoutExclusive?.(srcFrame);
  window.__dragTargetId = srcFrame.id;
}, conds);

/** 드래그 대상/대상 페이지 rect 조회 (화면 좌표). */
const getRects = () => page.evaluate(() => {
  const doc = document.getElementById('doc');
  const f = document.getElementById(window.__dragTargetId);
  const fr = f.getBoundingClientRect();
  const dst = doc.items[1].getBoundingClientRect();
  return {
    frame: { x: fr.x + fr.width / 2, y: fr.y + Math.min(fr.height * 0.15, 30), w: fr.width, h: fr.height },
    dst: { x: dst.x, y: dst.y, w: dst.width, h: dst.height },
    dstPageId: doc.items[1].id,
    srcPageId: doc.items[0].id,
    pagesCount: doc.items.length,
  };
});

/** 드랍 후 진단. */
const diagnoseReal = () => page.evaluate(() => {
  const doc = document.getElementById('doc');
  const fid = window.__dragTargetId;
  const el = document.getElementById(fid);
  const data = doc.data;
  const deepFind = (nodes, target) => {
    for (const n of nodes ?? []) {
      if (n.id === target) return true;
      if (n.type === 'frame' && n.children) {
        const kids = Array.isArray(n.children) ? n.children : [n.children];
        if (deepFind(kids, target)) return true;
      }
    }
    return false;
  };
  const dataPage = (data.pages ?? []).findIndex(p => deepFind(p.children, fid));
  let domInfo = 'absent';
  if (el) {
    const chain = [];
    let cur = el;
    while (cur && cur !== document.body) {
      chain.push(cur.id ? `${cur.localName}#${cur.id.slice(0, 8)}` : cur.localName);
      if (cur.localName === 'x-layout-page') { chain.push('(page-end)'); break; }
      cur = cur.parentElement;
    }
    domInfo = chain.slice(0, 4).join(' < ');
  }
  return {
    domPresent: !!el,
    domPath: domInfo,
    dataPage: dataPage === -1 ? 'absent' : `p${dataPage}`,
    dataPageCount: (data.pages ?? []).length,
    events: window.__events,
    mimicErrors: window.__repro.mode().mimicErrors,
  };
});

const results = [];

async function realScenario({ name, conds, dropFrac }) {
  // 시나리오 격리: 페이지 리로드로 모든 런타임 상태 초기화
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(
    () => document.getElementById('ready-flag')?.textContent === 'REPRO_READY',
    { timeout: 30_000 },
  );
  await setupReal(conds);
  await page.waitForTimeout(300);
  const r = await getRects();
  const dropX = r.dst.x + r.dst.w * dropFrac.x;
  const dropY = r.dst.y + r.dst.h * dropFrac.y;

  await page.mouse.move(r.frame.x, r.frame.y);
  await page.mouse.down();
  await page.mouse.move((r.frame.x + dropX) / 2, (r.frame.y + dropY) / 2, { steps: 5 });
  await page.mouse.move(dropX, dropY, { steps: 5 });
  if (!conds.fast) await page.waitForTimeout(90);
  await page.mouse.up();
  await page.waitForTimeout(400);

  const d = await diagnoseReal();
  const lost = !d.domPresent || d.dataPage === 'absent';
  console.log(`${lost ? '🚨 LOST' : '✓ ok  '} [${name}]`);
  console.log(`          dom=${d.domPresent ? d.domPath : 'ABSENT'} | data=${d.dataPage}/${d.dataPageCount}페이지`);
  const ev = d.events.filter(e => e.type !== 'layoutSelectionChange');
  console.log(`          events: ${ev.map(e => `${e.type}(${e.elTag ?? ''}->${e.containerTag ?? e.container ?? ''}${e.prevContainer ? ' from ' + e.prevContainer : ''})`).join(' → ') || 'none'}`);
  if (d.mimicErrors.length) console.log(`          mimicErrors: ${JSON.stringify(d.mimicErrors)}`);
  if (pageErrors.length) console.log(`          pageErrors: ${JSON.stringify(pageErrors.slice(-3))}`);
  pageErrors.length = 0;
  results.push({ name, lost, dom: d.domPresent ? d.domPath : 'ABSENT', data: d.dataPage });
}

await realScenario({ name: 'R1 실데이터 텍스트 프레임 p0→p1 (hostMimic+zoom0.3)', conds: { hostMimic: true, zoomScale: 0.3, frameIdx: 0 }, dropFrac: { x: 0.5, y: 0.75 } });
await realScenario({ name: 'R2 실데이터 이미지(광고) 프레임 p0→p1 (hostMimic+zoom0.3)', conds: { hostMimic: true, zoomScale: 0.3, frameIdx: 1 }, dropFrac: { x: 0.5, y: 0.75 } });
await realScenario({ name: 'R3 실데이터 텍스트 프레임, 조건 없음', conds: { hostMimic: false, zoomScale: 1, frameIdx: 0 }, dropFrac: { x: 0.5, y: 0.75 } });
await realScenario({ name: 'R4 실데이터, 빠른 드랍', conds: { hostMimic: true, zoomScale: 0.3, frameIdx: 0, fast: true }, dropFrac: { x: 0.5, y: 0.75 } });

console.log('\n=== 요약 ===');
for (const r of results) console.log(`${r.lost ? '🚨' : '✓'} ${r.name} → dom:${r.dom} data:${r.data}`);

hasLoss = results.some(r => r.lost);
} finally {
  await browser?.close().catch(() => {});
  if (server) server.kill();
}
process.exit(hasLoss ? 1 : 0);