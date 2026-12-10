/**
 * 스레드 크로스페이지 연결선/링크 브라우저 검증 (재현용).
 *
 * 2페이지 문서에서 페이지 1 프레임 → 페이지 2 프레임 크로스페이지 스레드를
 * 구성하고, 연결선(엣지 스텁)과 포트 드래그 링크가 정상 동작하는지 검증한다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-thread-cross-page.mjs
 * ```
 *
 * @file scripts/verify-thread-cross-page.mjs
 */

import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './browser-launch.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5211;
const PAGE_PATH = 'examples/threading.html';
const PAGE_TITLE = 'Threading Demo — 텍스트 스레딩';

async function probe(url) {
  try {
    const res = await fetch(`${url}/${PAGE_PATH}`);
    if (!res.ok) return false;
    return (await res.text()).includes(`<title>${PAGE_TITLE}</title>`);
  } catch { return false; }
}

async function waitForServer(url) {
  for (let i = 0; i < 60; i++) {
    if (await probe(url)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

let baseUrl = null;
let server = null;
for (const cand of ['http://localhost:5175', 'http://localhost:5173']) {
  if (await probe(cand)) { baseUrl = cand; break; }
}
if (!baseUrl) {
  server = spawn('npx', ['vite', 'dev', '--port', String(BASE_PORT), '--strictPort'], { cwd: pkgRoot, stdio: 'pipe', shell: true });
  if (await waitForServer(`http://localhost:${BASE_PORT}`)) baseUrl = `http://localhost:${BASE_PORT}`;
  else { server.kill(); throw new Error('vite dev server not ready'); }
}

const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1800, height: 3200 } });
page.on('pageerror', (err) => console.error('[pageerror]', err.message.slice(0, 300)));
await page.goto(`${baseUrl}/${PAGE_PATH}?_=${Date.now()}`, { waitUntil: 'networkidle' });

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

// 2페이지 문서 주입 (page-1 프레임 → page-2 프레임 크로스페이지 스토리)
const setup = await page.evaluate(async () => {
  const doc = document.querySelector('x-layout-document');
  const pageFields = { width: 257, height: 370, columns: 6, gap: 3, paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' } };
  const frame = (id, top, paraId, content) => ({
    type: 'frame', id, position: 'absolute', left: 10, top, width: 237, height: 30, zIndex: 1,
    backgroundColor: '#ffffff', backgroundOpacity: 1,
    children: { id: paraId, type: 'text-frame', content, column: 1, gap: 3, paragraphStyle: {}, textStyle: {} },
  });
  doc.data = {
    id: 'xdoc', ...pageFields,
    pages: [
      { id: 'page-1', ...pageFields, children: [frame('f1', 10, 'p1', '가나다라마바사아자차카타파하'.repeat(30))] },
      { id: 'page-2', ...pageFields, children: [frame('f2', 10, 'p2', '')] },
    ],
    stories: [{ id: 'story-x', textFrameIds: ['p1', 'p2'], content: undefined }],
  };
  await new Promise((r) => setTimeout(r, 120));
  const em = doc.editManager;
  window.__xEm = em;
  window.__xDoc = doc;
  const pages = [...doc.querySelectorAll(':scope > x-layout-page')];
  window.__xPages = pages;
  const frame1 = document.getElementById('p1')?.parentElement;
  em.selectLayout(frame1);
  await new Promise((r) => setTimeout(r, 60));
  const layer1 = pages[0]?.shadowRoot?.querySelector('.thread-connector-layer') ?? null;
  const layer2 = pages[1]?.shadowRoot?.querySelector('.thread-connector-layer') ?? null;
  const docLayer = doc.shadowRoot?.querySelector('.thread-connector-layer') ?? null;
  return {
    pageCount: pages.length,
    pages: pages.map((p) => p.id),
    lineCount1: layer1 ? layer1.querySelectorAll('line').length : -1,
    lineCount2: layer2 ? layer2.querySelectorAll('line').length : -1,
    docLineCount: docLayer ? docLayer.querySelectorAll('line').length : -1,
    stories: JSON.stringify(em.getStories()),
  };
});
check('0. 2페이지 문서 구성', setup.pageCount === 2, `pages=${setup.pages.join(',')}`);
check('0b. 크로스페이지 스토리 (p1→p2)', setup.stories.includes('"textFrameIds":["p1","p2"]'), setup.stories);
check('0c. 문서 레벨 크로스페이지 연속선 1개', setup.docLineCount === 1, `docLines=${setup.docLineCount}`);
console.log('  [연결선] page-1 lines=%d, page-2 lines=%d, 문서(크로스페이지 연속선) lines=%d', setup.lineCount1, setup.lineCount2, setup.docLineCount);

// 디버그: p2 프레임 중심의 elementsFromPoint 결과
const hit = await page.evaluate(() => {
  const frame2 = document.getElementById('p2')?.parentElement;
  const fr = frame2.getBoundingClientRect();
  const cx = fr.left + fr.width / 2;
  const cy = fr.top + fr.height / 2;
  const stack = document.elementsFromPoint(cx, cy);
  const hasFrame = stack.some((el) => {
    let n = el;
    while (n) { if (n.localName === 'x-layout-frame') return true; n = n.parentElement; }
    return false;
  });
  return { cx, cy, rect: { left: fr.left, top: fr.top, w: fr.width, h: fr.height }, stack: stack.map((el) => el.localName).slice(0, 6).join(','), hasFrame };
});
console.log('  [디버그 p2 hit]', JSON.stringify(hit));

// p2를 unlink해 빈 무소속 프레임으로 만들고 p1 단독 유지 후, 크로스페이지 드래그 링크.
const drag = await page.evaluate(async () => {
  const em = window.__xEm;
  em.unlinkTextFrame('p2');
  const frame1 = document.getElementById('p1')?.parentElement;
  const frame2 = document.getElementById('p2')?.parentElement;
  em.selectLayout(frame1);
  await new Promise((r) => setTimeout(r, 50));
  const port = frame1.shadowRoot.querySelector('.thread-port[data-port-kind="out"]');
  const pr = port.getBoundingClientRect();
  const fr = frame2.getBoundingClientRect();
  return {
    src: { x: pr.left + pr.width / 2, y: pr.top + pr.height / 2 },
    dst: { x: fr.left + fr.width / 2, y: fr.top + fr.height / 2 },
    chainBefore: em.getThreadState('p1')?.totalFrames ?? -1,
    p2Unowned: (em.getThreadState('p2') ?? null) === null,
  };
});
check('1-0 준비: p1 단독 + p2 빈 무소속', drag.chainBefore === 1 && drag.p2Unowned === true, JSON.stringify(drag));

await page.evaluate(() => {
  window.__xLastEvent = null;
  window.__xEm.addEventListener('threadChange', (e) => { window.__xLastEvent = e.threadChangeDetail; });
});
await page.mouse.move(drag.src.x, drag.src.y);
await page.mouse.down();
await page.mouse.move(drag.dst.x, drag.dst.y, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(120);
const afterDrag = await page.evaluate(() => ({
  total: window.__xEm.getThreadState('p1')?.totalFrames ?? -1,
  p2Linked: window.__xEm.getThreadState('p2') !== null,
  lastEvent: window.__xLastEvent,
}));
check('1-1 크로스페이지 드래그 링크 성공 (total=2)', afterDrag.total === 2 && afterDrag.p2Linked === true, JSON.stringify(afterDrag));
check('1-2 크로스페이지 링크 대상 = p2 (새 프레임 생성 아님)', afterDrag.lastEvent?.targetId === 'p2', JSON.stringify(afterDrag.lastEvent));

// ── 핀 검증: 3페이지 스토리에서 선택 프레임의 이전/다음 페이지 pin ──
const pinResult = await page.evaluate(async () => {
  const { PageMountManager } = await import('/src/utils/page-mount-manager.ts');
  const doc = window.__xDoc;
  const pageFields = { width: 257, height: 370, columns: 6, gap: 3, paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' } };
  const frame = (id, top, paraId, content) => ({ type: 'frame', id, position: 'absolute', left: 10, top, width: 237, height: 30, zIndex: 1, backgroundColor: '#ffffff', backgroundOpacity: 1, children: { id: paraId, type: 'text-frame', content, column: 1, gap: 3, paragraphStyle: {}, textStyle: {} } });
  doc.data = {
    id: 'xdoc', ...pageFields,
    pages: [
      { id: 'page-1', ...pageFields, children: [frame('f1', 10, 'p1', '가나다라마바사아자차카타파하'.repeat(20))] },
      { id: 'page-2', ...pageFields, children: [frame('f2', 10, 'p2', '')] },
      { id: 'page-3', ...pageFields, children: [frame('f3', 10, 'p3', '')] },
    ],
    stories: [{ id: 'story-x', textFrameIds: ['p1', 'p2', 'p3'], content: undefined }],
  };
  await new Promise((r) => setTimeout(r, 120));
  const em = doc.editManager;
  window.__xEm = em;
  const mgr = new PageMountManager({ page: doc, window: 0 });
  mgr.attach();
  doc.setMountManager(mgr);

  const frame2 = document.getElementById('p2')?.parentElement;
  em.selectLayout(frame2);
  await new Promise((r) => setTimeout(r, 60));
  const afterP2 = [...mgr.pinnedIds].sort();

  const frame1 = document.getElementById('p1')?.parentElement;
  em.selectLayout(frame1);
  await new Promise((r) => setTimeout(r, 60));
  const afterP1 = [...mgr.pinnedIds].sort();

  return { afterP2, afterP1 };
});
check('2-1 핀: p2(중간) 선택 시 이전·다음 페이지 pin', pinResult.afterP2.includes('page-1') && pinResult.afterP2.includes('page-3') && !pinResult.afterP2.includes('page-2'), JSON.stringify(pinResult.afterP2));
check('2-2 핀: p1(첫 프레임) 선택 시 다음 페이지만 pin', pinResult.afterP1.includes('page-2') && !pinResult.afterP1.includes('page-1') && !pinResult.afterP1.includes('page-3'), JSON.stringify(pinResult.afterP1));

// ── 참조 카운트 검증: 두 소유자(포커스 pin·연결선 pin)가 같은 페이지를 pin ──
const refResult = await page.evaluate(async () => {
  const { PageMountManager } = await import('/src/utils/page-mount-manager.ts');
  const doc = window.__xDoc;
  const mgr = new PageMountManager({ page: doc, window: 0 });
  mgr.attach();
  doc.setMountManager(mgr);
  mgr.pin('page-2');  // 소유자 A (포커스 pin)
  mgr.pin('page-2');  // 소유자 B (연결선 pin)
  const both = mgr.pinnedIds.includes('page-2');
  mgr.unpin('page-2');  // B 해제 → A 참조 잔존, 유지
  const afterOne = mgr.pinnedIds.includes('page-2');
  mgr.unpin('page-2');  // A 해제 → 제거
  const afterZero = !mgr.pinnedIds.includes('page-2');
  return { both, afterOne, afterZero };
});
check('3-1 참조 카운트: 이중 pin → 한쪽 unpin 후 유지 → 전부 해제 후 제거', refResult.both && refResult.afterOne && refResult.afterZero, JSON.stringify(refResult));

await browser.close();
if (server) server.kill();
console.log(`\n${'═'.repeat(60)}`);
if (failures.length > 0) {
  console.log(`FAILED: ${failures.length}`);
  console.log(failures.join('\n'));
  process.exit(1);
}
console.log('ALL PASS');
