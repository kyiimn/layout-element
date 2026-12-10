/**
 * 스레드 연결선 시각화 브라우저 검증 (P3).
 *
 * 검증 항목:
 * 1. 선택 시 체인 연결선 — 페이지 로컬 오버레이에 선+화살표(프레임 수-1)
 * 2. 좌표 정합 — 선 끝점이 실제 포트 중심(선택 프레임의 out-port)과 일치
 * 3. 선택 해제 / 1프레임 스토리 — 선 없음
 * 4. 텍스트 포커스 — 부모 프레임 선택 경로로도 표시 (focusChange)
 * 5. 오버레이 계약 — z-index 99993, pointer-events none, 페이지 items 불변
 * 7. showThreadConnectors 토글 — 숨김/복원 (P5 프리퍼런스)
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-thread-connector.mjs
 * ```
 *
 * @file scripts/verify-thread-connector.mjs
 */

import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './browser-launch.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5212;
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

const init = await page.evaluate(() => {
  const doc = document.querySelector('x-layout-document');
  const pg = document.querySelector('x-layout-page');
  const em = pg.editManager;
  em.textEditMode = false;
  const ids = (doc.engine.data.stories.find((t) => t.id === 'thread-1')).textFrameIds;
  window.__cIds = ids;
  window.__cDoc = doc;
  window.__cPage = pg;
  window.__cEm = em;
  window.__cFrame = (id) => document.getElementById(id)?.parentElement ?? null;
  window.__cLayer = () => pg.shadowRoot?.querySelector('.thread-connector-layer') ?? null;
  return { ids, itemsBefore: pg.items.length };
});
check('0. thread-1 3프레임 확인', init.ids.length === 3, init.ids.join(','));

// [1~2] 선택 → 연결선 + 좌표 정합
const selected = await page.evaluate(async () => {
  const em = window.__cEm;
  const pg = window.__cPage;
  const [f1] = window.__cIds;
  const frame1 = window.__cFrame(f1);
  em.selectLayout(frame1);
  await new Promise((r) => setTimeout(r, 60));
  const layer = window.__cLayer();
  const lines = layer ? [...layer.querySelectorAll('line')] : [];
  const polygons = layer ? [...layer.querySelectorAll('polygon')] : [];
  const pageRect = pg.getBoundingClientRect();
  const scale = em.scale ?? 1;
  const port = frame1.shadowRoot.querySelector('.thread-port[data-port-kind="out"]');
  const portRect = port.getBoundingClientRect();
  const expectedStart = {
    x: (portRect.left + portRect.width / 2 - pageRect.left) / scale,
    y: (portRect.top + portRect.height / 2 - pageRect.top) / scale,
  };
  const first = lines[0];
  return {
    layer: layer !== null,
    lineCount: lines.length,
    polygonCount: polygons.length,
    zIndex: layer ? getComputedStyle(layer).zIndex : '',
    pointerEvents: layer ? getComputedStyle(layer).pointerEvents : '',
    position: layer ? getComputedStyle(layer).position : '',
    start: first ? { x: Number(first.getAttribute('x1')), y: Number(first.getAttribute('y1')) } : null,
    expectedStart,
    items: window.__cPage.items.length,
  };
});
check('1-1 선택 시 연결선 오버레이 생성', selected.layer === true);
check('1-2 체인 세그먼트 수 = 프레임 수 - 1 (선+화살표)', selected.lineCount === 2 && selected.polygonCount === 2,
  `lines=${selected.lineCount} arrows=${selected.polygonCount}`);
check('5-1 오버레이 z-index 99993 / pointer-events none', selected.zIndex === '99993' && selected.pointerEvents === 'none',
  `z=${selected.zIndex} pe=${selected.pointerEvents}`);
check('5-2 페이지 items 불변 (오버레이 미포함)', selected.items === init.itemsBefore, `${selected.items}`);
const dx = selected.start ? Math.abs(selected.start.x - selected.expectedStart.x) : 999;
const dy = selected.start ? Math.abs(selected.start.y - selected.expectedStart.y) : 999;
check('2-1 선 시작점 = out-port 중심 (페이지 로컬, ±2px)', dx <= 2 && dy <= 2,
  `got=(${selected.start?.x.toFixed(1)},${selected.start?.y.toFixed(1)}) expect=(${selected.expectedStart.x.toFixed(1)},${selected.expectedStart.y.toFixed(1)})`);

// [3] 선택 해제 → 선 없음
const cleared = await page.evaluate(async () => {
  window.__cEm.clearLayoutSelection();
  await new Promise((r) => setTimeout(r, 60));
  const layer = window.__cLayer();
  return { lines: layer ? layer.querySelectorAll('line').length : -1 };
});
check('3-1 선택 해제 시 연결선 없음', cleared.lines === 0, `lines=${cleared.lines}`);

// [4] 텍스트 포커스 → 부모 프레임 선택 경로 표시
const focused = await page.evaluate(async () => {
  const em = window.__cEm;
  const [f1] = window.__cIds;
  em.textEditMode = true;
  em.addEditableTextFrame(f1);
  em.focusTextFrame(document.getElementById(f1));
  await new Promise((r) => setTimeout(r, 80));
  const layer = window.__cLayer();
  const lines = layer ? layer.querySelectorAll('line').length : -1;
  em.blurTextFrame();
  em.textEditMode = false;
  await new Promise((r) => setTimeout(r, 60));
  const afterBlur = window.__cLayer()?.querySelectorAll('line').length ?? -1;
  em.clearLayoutSelection(false);
  await new Promise((r) => setTimeout(r, 60));
  const afterClear = window.__cLayer()?.querySelectorAll('line').length ?? -1;
  return { lines, afterBlur, afterClear };
});
check('4-1 텍스트 포커스 시 연결선 표시', focused.lines === 2, `lines=${focused.lines}`);
check('4-2 블러 후 선택 유지 시 연결선 유지', focused.afterBlur === 2, `afterBlur=${focused.afterBlur}`);
check('4-3 선택 해제 시 연결선 제거', focused.afterClear === 0, `afterClear=${focused.afterClear}`);

// [3b] 1프레임 스토리 → 선 없음 (split 후 head만)
const single = await page.evaluate(async () => {
  const em = window.__cEm;
  const [f1] = window.__cIds;
  em.splitThread(f1, 'after');
  const frame1 = window.__cFrame(f1);
  em.selectLayout(frame1);
  await new Promise((r) => setTimeout(r, 80));
  const layer = window.__cLayer();
  return {
    lines: layer ? layer.querySelectorAll('line').length : -1,
    total: em.getThreadState(f1)?.totalFrames ?? -1,
  };
});
check('3-2 1프레임 스토리 선택 시 연결선 없음', single.total === 1 && single.lines === 0,
  `total=${single.total} lines=${single.lines}`);

// [7] showThreadConnectors 토글 (P5 — 휘발성 표시 프리퍼런스)
const toggled = await page.evaluate(async () => {
  const em = window.__cEm;
  const doc = window.__cDoc;
  const ids2 = doc.engine.data.stories.find((t) => t.id === 'thread-2')?.textFrameIds ?? [];
  const expected = Math.max(0, ids2.length - 1);
  em.selectLayout(window.__cFrame(ids2[0]));
  await new Promise((r) => setTimeout(r, 60));
  const visible = window.__cLayer()?.querySelectorAll('line').length ?? -1;
  em.showThreadConnectors = false;
  await new Promise((r) => setTimeout(r, 60));
  const hidden = window.__cLayer()?.querySelectorAll('line').length ?? -1;
  em.showThreadConnectors = true;
  await new Promise((r) => setTimeout(r, 60));
  const restored = window.__cLayer()?.querySelectorAll('line').length ?? -1;
  return { expected, visible, hidden, restored, flag: em.showThreadConnectors };
});
check('7-1 showThreadConnectors=false → 연결선 숨김',
  toggled.expected > 0 && toggled.visible === toggled.expected && toggled.hidden === 0,
  `expect=${toggled.expected} visible=${toggled.visible} hidden=${toggled.hidden}`);
check('7-2 복원 시 재표시', toggled.flag === true && toggled.restored === toggled.expected,
  `restored=${toggled.restored}`);

// [8] 프레임 이동/리사이즈 시 연결선 추종
console.log('\n[8] 프레임 이동/리사이즈 시 연결선 추종');
const follow = await page.evaluate(async () => {
  const em = window.__cEm;
  const doc = window.__cDoc;
  const ids2 = doc.engine.data.stories.find((t) => t.id === 'thread-2')?.textFrameIds ?? [];
  const frame2 = window.__cFrame(ids2[0]);
  em.selectLayout(frame2);
  await new Promise((r) => setTimeout(r, 60));
  const layer = window.__cLayer();
  const line = layer?.querySelector('line');
  const before = line ? `${line.getAttribute('x1')},${line.getAttribute('y1')}` : null;

  // 프레임을 아래로 이동(static=1칸, absolute=30mm) — out-port 코너가 이동한다.
  frame2.top = frame2.position === 'static' ? frame2.top + 1 : frame2.top + 30;
  em.refreshThreadConnectors();
  await new Promise((r) => setTimeout(r, 40));
  const lineAfter = layer?.querySelector('line');
  const after = lineAfter ? `${lineAfter.getAttribute('x1')},${lineAfter.getAttribute('y1')}` : null;

  // 폭을 늘려 out-port(우하단) 코너의 x가 이동하는지 확인 (static=1칸, absolute=20mm).
  frame2.width = frame2.position === 'static' ? frame2.width + 1 : frame2.width + 20;
  em.refreshThreadConnectors();
  await new Promise((r) => setTimeout(r, 40));
  const lineResized = layer?.querySelector('line');
  const afterResize = lineResized ? `${lineResized.getAttribute('x1')},${lineResized.getAttribute('y1')}` : null;

  return { before, after, afterResize };
});
check('8-1 프레임 이동 후 연결선 시작점 추종',
  follow.before !== null && follow.after !== null && follow.before !== follow.after,
  `${follow.before} → ${follow.after}`);
check('8-2 프레임 리사이즈 후 연결선 시작점 추종',
  follow.after !== null && follow.afterResize !== null && follow.after !== follow.afterResize,
  `${follow.after} → ${follow.afterResize}`);

await browser.close();
if (server) server.kill();

console.log(`\n${'═'.repeat(60)}`);
if (failures.length > 0) {
  console.log(`FAILED: ${failures.length}`);
  console.log(failures.join('\n'));
  process.exit(1);
}
console.log('ALL PASS');
