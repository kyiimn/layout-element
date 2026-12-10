/**
 * 스레드 포트 드래그 연결 브라우저 검증 (P2).
 *
 * 검증 항목:
 * 1. 드래그 — 프리뷰 표시/소스 포트 상태/타겟 하이라이트/드롭 후 체인·정리
 * 2. 클릭 억제 — 드롭 후에도 소스 프레임 선택 유지
 * 3. STICKY — 포트 클릭(이동 없음) 후 다음 클릭으로 연결
 * 4. ESC 취소 — 데이터 불변 + 프리뷰/상태 원복
 * 5. 더블클릭 분할 — 포트 더블클릭으로 스토리 분할 (텍스트 편집 미진입)
 * 6. 빈 캔버스 드롭 — 새 프레임 생성+연결(P4), 페이지 밖/STICKY 빈 클릭은 미생성
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-thread-link-drag.mjs
 * ```
 *
 * @file scripts/verify-thread-link-drag.mjs
 */

import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './browser-launch.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5209;
const PAGE_PATH = 'examples/threading.html';
const PAGE_TITLE = 'Threading Demo — 텍스트 스레딩';

/**
 * 후보 URL이 threading 데모 페이지를 서빙하는지 확인한다.
 *
 * @param {string} url - 후보 base URL
 * @returns {Promise<boolean>} 서빙 여부
 */
async function probe(url) {
  try {
    const res = await fetch(`${url}/${PAGE_PATH}`);
    if (!res.ok) return false;
    const html = await res.text();
    return html.includes(`<title>${PAGE_TITLE}</title>`);
  } catch {
    return false;
  }
}

/**
 * 스폰 서버 준비를 폴링한다.
 *
 * @param {string} url - base URL
 * @returns {Promise<boolean>} 준비 여부
 */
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
  if (await probe(cand)) {
    baseUrl = cand;
    break;
  }
}
if (!baseUrl) {
  server = spawn('npx', ['vite', 'dev', '--port', String(BASE_PORT), '--strictPort'], {
    cwd: pkgRoot,
    stdio: 'pipe',
    shell: true,
  });
  const spawnedUrl = `http://localhost:${BASE_PORT}`;
  if (await waitForServer(spawnedUrl)) baseUrl = spawnedUrl;
  else {
    server.kill();
    throw new Error(`vite dev server not ready on ${spawnedUrl}`);
  }
}

const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1600, height: 2000 } });
page.on('pageerror', (err) => console.error('[pageerror]', err.message.slice(0, 300)));
await page.goto(`${baseUrl}/${PAGE_PATH}?_=${Date.now()}`, { waitUntil: 'networkidle' });

const failures = [];
/**
 * 검증 assertion.
 *
 * @param {string} name - 항목 이름
 * @param {boolean} ok - 통과 여부
 * @param {string} [detail=''] - 상세
 * @returns {void}
 */
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

// 공통 초기화: 이벤트 수집 + thread-1 id + 첫 프레임 선택 헬퍼 노출
const init = await page.evaluate(() => {
  const doc = document.querySelector('x-layout-document');
  const pg = document.querySelector('x-layout-page');
  const em = pg.editManager;
  em.textEditMode = false;
  const thread = (doc.engine?.data.stories ?? []).find((t) => t.id === 'thread-1');
  const ids = thread?.textFrameIds ?? [];
  window.__dragIds = ids;
  window.__dragDoc = doc;
  window.__dragEm = em;
  window.__dragEvents = [];
  em.addEventListener('threadChange', (e) => window.__dragEvents.push(e.threadChangeDetail));
  const frameOf = (id) => document.getElementById(id)?.parentElement ?? null;
  window.__frameOf = frameOf;
  const centerOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  const portOf = (id, kind) => {
    const f = frameOf(id);
    const p = f?.shadowRoot?.querySelector(`.thread-port[data-port-kind="${kind}"]`);
    return p ? { el: p, ...centerOf(p) } : null;
  };
  window.__centerOf = centerOf;
  window.__portOf = portOf;
  return { ids };
});
check('0. thread-1 프레임 id 확인', init.ids.length === 3, init.ids.join(','));

// [1~2] 드래그 — unlink로 빈 대상 확보 후 f1 out-port → f2
const dragSetup = await page.evaluate(async () => {
  const em = window.__dragEm;
  const [f1, f2] = window.__dragIds;
  em.unlinkTextFrame(f2);
  const frame1 = window.__frameOf(f1);
  const frame2 = window.__frameOf(f2);
  em.selectLayout(frame1);
  await new Promise((r) => setTimeout(r, 40));
  const port = window.__portOf(f1, 'out');
  const dst = window.__centerOf(frame2);
  window.__dragFrame2 = frame2;
  return {
    src: { x: port.x, y: port.y },
    dst: { x: dst.x, y: dst.y },
    chainBefore: em.getThreadState(f1)?.totalFrames ?? -1,
    f2Linked: em.getThreadState(f2) !== null,
  };
});
check('1-0 준비: f2 unlink로 무소속 빈 프레임', dragSetup.chainBefore === 2 && dragSetup.f2Linked === false, `chain=${dragSetup.chainBefore}`);

await page.mouse.move(dragSetup.src.x, dragSetup.src.y);
await page.mouse.down();
await page.mouse.move(dragSetup.src.x + 12, dragSetup.src.y + 12, { steps: 2 });
await page.waitForTimeout(50);
const during = await page.evaluate(() => {
  const preview = document.querySelector('.thread-link-preview');
  const port = window.__portOf(window.__dragIds[0], 'out')?.el;
  const targetFrame = window.__dragFrame2;
  const targetPort = targetFrame?.shadowRoot?.querySelector('.thread-port[data-port-kind="out"]');
  return {
    preview: preview !== null,
    display: preview ? getComputedStyle(preview).display : 'none',
    sourceState: port?.getAttribute('data-port-state') ?? null,
    targetLinking: targetFrame?.hasAttribute('thread-linking') ?? false,
    targetPortDisplay: targetPort ? getComputedStyle(targetPort).display : 'none',
  };
});
check('1-1 드래그 중 프리뷰 표시', during.preview === true && during.display === 'block', `display=${during.display}`);
check('1-2 소스 포트 상태 = source', during.sourceState === 'source', String(during.sourceState));
check('1-3 드래그 중 다른 프레임 포트 표시 (thread-linking)',
  during.targetLinking === true && during.targetPortDisplay === 'block',
  `linking=${during.targetLinking} display=${during.targetPortDisplay}`);

await page.mouse.move(dragSetup.dst.x, dragSetup.dst.y, { steps: 6 });
await page.waitForTimeout(60);
const hover = await page.evaluate(() => ({
  highlighted: window.__dragFrame2.hasAttribute('thread-link-target'),
}));
check('1-3 유효 타겟 하이라이트', hover.highlighted === true);

await page.mouse.up();
await page.waitForTimeout(80);
const afterDrag = await page.evaluate(() => {
  const em = window.__dragEm;
  const [f1, f2] = window.__dragIds;
  return {
    state: em.getThreadState(f2),
    preview: document.querySelector('.thread-link-preview') !== null,
    highlighted: window.__dragFrame2.hasAttribute('thread-link-target'),
    selected: window.__frameOf(f1).hasAttribute('selected'),
    lastEvent: window.__dragEvents[window.__dragEvents.length - 1],
  };
});
check('1-4 드롭 후 체인 연결 (f2.prev = f1)', afterDrag.state?.prevId === init.ids[0], JSON.stringify(afterDrag.state));
check('1-5 드롭 후 프리뷰/하이라이트 정리', afterDrag.preview === false && afterDrag.highlighted === false);
check('1-6 threadChange link 이벤트', afterDrag.lastEvent?.kind === 'link', JSON.stringify(afterDrag.lastEvent));
check('2-1 클릭 억제 — 소스 프레임 선택 유지', afterDrag.selected === true);

// [3] STICKY — 포트 클릭 후 대상 클릭으로 연결
const stickyPrep = await page.evaluate(async () => {
  const em = window.__dragEm;
  const [f1, f2] = window.__dragIds;
  em.unlinkTextFrame(f2);
  const frame1 = window.__frameOf(f1);
  const frame2 = window.__frameOf(f2);
  em.selectLayout(frame1);
  await new Promise((r) => setTimeout(r, 40));
  const port = window.__portOf(f1, 'out');
  const dst = window.__centerOf(frame2);
  window.__stickyFrame2 = frame2;
  return { src: { x: port.x, y: port.y }, dst: { x: dst.x, y: dst.y }, before: em.getThreadState(f2) === null };
});
check('3-0 준비: f2 무소속', stickyPrep.before === true);
await page.mouse.move(stickyPrep.src.x, stickyPrep.src.y);
await page.mouse.down();
await page.mouse.up();
await page.waitForTimeout(50);
const sticky = await page.evaluate(() => ({
  preview: document.querySelector('.thread-link-preview') !== null,
}));
check('3-1 포트 클릭 → STICKY (프리뷰 유지)', sticky.preview === true);
await page.mouse.move(stickyPrep.dst.x, stickyPrep.dst.y, { steps: 4 });
await page.mouse.down();
await page.mouse.up();
await page.waitForTimeout(100);
const stickyAfter = await page.evaluate(() => ({
  state: window.__dragEm.getThreadState(window.__dragIds[1]),
  preview: document.querySelector('.thread-link-preview') !== null,
  lastEvent: window.__dragEvents[window.__dragEvents.length - 1],
}));
check('3-2 STICKY 다음 클릭으로 연결', stickyAfter.state?.prevId === init.ids[0], JSON.stringify(stickyAfter.state));
check('3-3 STICKY 완료 후 정리', stickyAfter.preview === false);

// [4] ESC 취소
const escPrep = await page.evaluate(async () => {
  const em = window.__dragEm;
  const [f1, f2] = window.__dragIds;
  em.unlinkTextFrame(f2);
  const frame1 = window.__frameOf(f1);
  em.selectLayout(frame1);
  await new Promise((r) => setTimeout(r, 40));
  const port = window.__portOf(f1, 'out');
  return { src: { x: port.x, y: port.y }, stories: JSON.stringify(window.__dragDoc.engine?.data.stories ?? []) };
});
await page.mouse.move(escPrep.src.x, escPrep.src.y);
await page.mouse.down();
await page.mouse.move(escPrep.src.x + 40, escPrep.src.y + 40, { steps: 3 });
await page.keyboard.press('Escape');
await page.mouse.up();
await page.waitForTimeout(80);
const escAfter = await page.evaluate(() => ({
  stories: JSON.stringify(window.__dragDoc.engine?.data.stories ?? []),
  preview: document.querySelector('.thread-link-preview') !== null,
  sourceState: window.__portOf(window.__dragIds[0], 'out')?.el.getAttribute('data-port-state') ?? null,
}));
check('4-1 ESC 취소 — 데이터 불변', escPrep.stories === escAfter.stories);
check('4-2 ESC 취소 — 프리뷰 제거', escAfter.preview === false);
check('4-3 ESC 취소 — 소스 포트 상태 원복', escAfter.sourceState !== 'source', String(escAfter.sourceState));

// [5] 더블클릭 분할
const splitPrep = await page.evaluate(async () => {
  const em = window.__dragEm;
  const [f1, f2] = window.__dragIds;
  const frame1 = window.__frameOf(f1);
  em.selectLayout(frame1);
  const ok = em.linkTextFrames(f1, f2);
  await new Promise((r) => setTimeout(r, 60));
  const frame2 = window.__frameOf(f2);
  em.selectLayout(frame2);
  await new Promise((r) => setTimeout(r, 40));
  const port = window.__portOf(f2, 'out');
  return {
    ok,
    before: (window.__dragDoc.engine?.data.stories ?? []).length,
    stateF2: em.getThreadState(f2),
    port: { x: port.x, y: port.y },
    textMode: em.textEditMode,
  };
});
check('5-0 준비: f2에 하류 존재 (out-port 분할 유효)',
  splitPrep.stateF2 !== null && splitPrep.stateF2.index < splitPrep.stateF2.totalFrames - 1,
  JSON.stringify(splitPrep.stateF2));
await page.mouse.dblclick(splitPrep.port.x, splitPrep.port.y);
await page.waitForTimeout(120);
const splitAfter = await page.evaluate(() => ({
  after: (window.__dragDoc.engine?.data.stories ?? []).length,
  textMode: window.__dragEm.textEditMode,
  lastEvent: window.__dragEvents[window.__dragEvents.length - 1],
}));
check('5-1 포트 더블클릭 → 스토리 분할 (+1)', splitAfter.after === splitPrep.before + 1, `${splitPrep.before} → ${splitAfter.after}`);
check('5-2 더블클릭 후 텍스트 편집 미진입', splitAfter.textMode === false);
check('5-3 threadChange split 이벤트', splitAfter.lastEvent?.kind === 'split', JSON.stringify(splitAfter.lastEvent));

// [6] 빈 캔버스 드롭 → 새 프레임 생성 + 연결 (P4)
const createPrep = await page.evaluate(async () => {
  const em = window.__dragEm;
  const pg = document.querySelector('x-layout-page');
  const [f1] = window.__dragIds;
  const frame1 = window.__frameOf(f1);
  em.selectLayout(frame1);
  await new Promise((r) => setTimeout(r, 50));
  const port = window.__portOf(f1, 'out');
  const pageRect = pg.getBoundingClientRect();
  const frameRects = [...pg.querySelectorAll(':scope > x-layout-frame')].map((f) => f.getBoundingClientRect());
  let dst = null;
  for (const [rx, ry] of [[0.5, 0.92], [0.5, 0.08], [0.05, 0.5], [0.95, 0.5]]) {
    const x = pageRect.left + pageRect.width * rx;
    const y = pageRect.top + pageRect.height * ry;
    if (!frameRects.some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) {
      dst = { x, y };
      break;
    }
  }
  const sourcePara = document.getElementById(f1);
  return {
    src: { x: port.x, y: port.y },
    dst,
    items: pg.items.length,
    itemsIds: pg.items.map((f) => f.id),
    sourceColumn: sourcePara?.data?.column ?? null,
    events: window.__dragEvents.length,
  };
});
check('6-0 빈 드롭 지점 확보', createPrep.dst !== null, JSON.stringify(createPrep.dst));
await page.mouse.move(createPrep.src.x, createPrep.src.y);
await page.mouse.down();
await page.mouse.move(createPrep.dst.x, createPrep.dst.y, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(150);
const created = await page.evaluate((before) => {
  const em = window.__dragEm;
  const pg = document.querySelector('x-layout-page');
  const newFrame = pg.items.find((f) => f.id && !before.includes(f.id)) ?? null;
  const para = newFrame?.querySelector('x-layout-text-frame') ?? null;
  return {
    items: pg.items.length,
    added: newFrame !== null,
    paraId: para?.id ?? null,
    state: para ? em.getThreadState(para.id) : null,
    column: para?.data?.column ?? null,
    lastEvent: window.__dragEvents[window.__dragEvents.length - 1],
  };
}, createPrep.itemsIds);
check('6-1 빈 캔버스 드롭 → 새 프레임 생성', created.added === true, `items=${createPrep.items} → ${created.items}`);
check('6-2 새 프레임이 소스 뒤에 연결됨', created.state?.prevId === init.ids[0], JSON.stringify(created.state));
check('6-3 단락 구성(column) 상속', JSON.stringify(created.column) === JSON.stringify(createPrep.sourceColumn),
  `src=${JSON.stringify(createPrep.sourceColumn)} new=${JSON.stringify(created.column)}`);
check('6-4 threadChange link 이벤트', created.lastEvent?.kind === 'link', JSON.stringify(created.lastEvent));

// [6b] 페이지 밖 드롭 → 생성/연결 없음
const outsidePrep = await page.evaluate(async () => {
  const em = window.__dragEm;
  const pg = document.querySelector('x-layout-page');
  const [f1] = window.__dragIds;
  em.selectLayout(window.__frameOf(f1));
  await new Promise((r) => setTimeout(r, 40));
  const port = window.__portOf(f1, 'out');
  const r = pg.getBoundingClientRect();
  return {
    src: { x: port.x, y: port.y },
    dst: { x: r.left - 80, y: r.top + 40 },
    items: pg.items.length,
    stories: JSON.stringify(em.getStories()),
  };
});
await page.mouse.move(outsidePrep.src.x, outsidePrep.src.y);
await page.mouse.down();
await page.mouse.move(outsidePrep.dst.x, outsidePrep.dst.y, { steps: 5 });
await page.mouse.up();
await page.waitForTimeout(100);
const outsideAfter = await page.evaluate(() => ({
  items: document.querySelector('x-layout-page').items.length,
  stories: JSON.stringify(window.__dragEm.getStories()),
}));
check('6-5 페이지 밖 드롭 → 생성·연결 없음',
  outsideAfter.items === outsidePrep.items && outsideAfter.stories === outsidePrep.stories);

// [6c] STICKY 빈 클릭 → 생성 없음
const stickyEmpty = await page.evaluate(async () => {
  const em = window.__dragEm;
  const pg = document.querySelector('x-layout-page');
  const [f1] = window.__dragIds;
  em.selectLayout(window.__frameOf(f1));
  await new Promise((r) => setTimeout(r, 40));
  const port = window.__portOf(f1, 'out');
  const r = pg.getBoundingClientRect();
  const frames = [...pg.querySelectorAll(':scope > x-layout-frame')].map((f) => f.getBoundingClientRect());
  let dst = null;
  for (const [rx, ry] of [[0.5, 0.92], [0.5, 0.08], [0.05, 0.5], [0.95, 0.5]]) {
    const x = r.left + r.width * rx;
    const y = r.top + r.height * ry;
    if (!frames.some((fr) => x >= fr.left && x <= fr.right && y >= fr.top && y <= fr.bottom)) { dst = { x, y }; break; }
  }
  return { src: { x: port.x, y: port.y }, dst, items: pg.items.length };
});
await page.mouse.move(stickyEmpty.src.x, stickyEmpty.src.y);
await page.mouse.down();
await page.mouse.up();
await page.mouse.move(stickyEmpty.dst.x, stickyEmpty.dst.y, { steps: 3 });
await page.mouse.down();
await page.mouse.up();
await page.waitForTimeout(100);
const stickyEmptyAfter = await page.evaluate(() => ({ items: document.querySelector('x-layout-page').items.length }));
check('6-6 STICKY 빈 캔버스 클릭 → 생성 없음 (v1 취소)', stickyEmptyAfter.items === stickyEmpty.items,
  `${stickyEmpty.items} → ${stickyEmptyAfter.items}`);

// [7] group-article 내부 빈 공간 드롭 → 그룹 내부에 새 프레임 생성 (2-1)
console.log('\n[7] group-article 내부 빈 공간 드롭');
{
  const groupPrep = await page.evaluate(async () => {
    const pg = document.querySelector('x-layout-page');
    const em = window.__dragEm;
    const groupData = {
      type: 'frame', id: 'ga-drop', role: 'group-article', position: 'absolute',
      left: 8, top: 230, width: 240, height: 60, zIndex: 60,
      backgroundColor: '#f0f0f0', backgroundOpacity: 1,
      children: [
        { type: 'frame', id: 'ga-drop-body', role: 'body', position: 'absolute',
          left: 0, top: 0, width: 240, height: 25, zIndex: 1,
          children: { type: 'text-frame', id: 'ga-drop-p', content: '', column: 1, gap: 3, paragraphStyle: {}, textStyle: {} } },
      ],
    };
    pg.appendChildData(groupData);
    await new Promise((r) => setTimeout(r, 80));
    const [f1] = window.__dragIds;
    em.selectLayout(window.__frameOf(f1));
    await new Promise((r) => setTimeout(r, 40));
    const port = window.__portOf(f1, 'out');
    const ga = document.getElementById('ga-drop');
    const body = document.getElementById('ga-drop-body');
    const gaRect = ga.getBoundingClientRect();
    const bodyRect = body.getBoundingClientRect();
    const dst = { x: gaRect.left + gaRect.width / 2, y: bodyRect.bottom + 15 };
    return { src: { x: port.x, y: port.y }, dst, groupItemsBefore: ga.items.length };
  });
  await page.mouse.move(groupPrep.src.x, groupPrep.src.y);
  await page.mouse.down();
  await page.mouse.move(groupPrep.dst.x, groupPrep.dst.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  const groupAfter = await page.evaluate(() => {
    const ga = document.getElementById('ga-drop');
    return { items: ga.items.length, ids: ga.items.map((f) => f.id) };
  });
  check('7-1 group-article 내부 빈 공간 드롭 → 그룹 내부에 새 프레임 생성',
    groupAfter.items === groupPrep.groupItemsBefore + 1,
    `${groupPrep.groupItemsBefore} → ${groupAfter.items} [${groupAfter.ids.join(',')}]`);
}

await browser.close();
if (server) server.kill();

console.log(`\n${'═'.repeat(60)}`);
if (failures.length > 0) {
  console.log(`FAILED: ${failures.length}`);
  console.log(failures.join('\n'));
  process.exit(1);
}
console.log('ALL PASS');
