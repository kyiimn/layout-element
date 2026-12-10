/**
 * 스레드 포트 어포던스 브라우저 검증 (P1).
 *
 * 검증 항목:
 * 1. 포트 생성 — 직계 자식 단일 text-frame 프레임에 in/out 2개
 * 2. 표시 조건 — 선택 시 display:block, 비선택 시 display:none
 * 3. 상태 — 체인 위치별 in/out linked·empty, tail 오버셋 overset
 * 4. z-index/히트 — 포트가 프레임 shadow에 존재하고 z-index 예약값
 * 5. 가드 — 포트 mousedown이 마키/드래그를 시작하지 않고, dblclick이
 *    텍스트 편집 진입을 유발하지 않는다 (P2 드래그 컨트롤러 이전 단계)
 * 6. 갱신 — 스레드 변경(split) 후 선택 프레임 포트 상태가 갱신된다
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-thread-port.mjs
 * ```
 *
 * @file scripts/verify-thread-port.mjs
 */

import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './browser-launch.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5208;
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
const page = await browser.newPage();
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
  const stories = doc.engine?.data.stories ?? [];
  const thread = stories.find((t) => t.id === 'thread-1');
  window.__portIds = thread?.textFrameIds ?? [];
  window.__portDoc = doc;
  window.__portEm = em;
  const frames = window.__portIds.map((id) => document.getElementById(id)?.parentElement);
  return {
    ids: window.__portIds,
    framesPresent: frames.every(Boolean),
  };
});
check('0. thread-1 프레임 요소 확인', init.framesPresent && init.ids.length === 3, `ids=${init.ids.join(',')}`);

// [1~2] 포트 생성 + 선택 표시
const sel1 = await page.evaluate(async () => {
  const em = window.__portEm;
  const frame = document.getElementById(window.__portIds[0]).parentElement;
  em.selectLayout(frame);
  await new Promise((r) => setTimeout(r, 50));
  const ports = [...frame.shadowRoot.querySelectorAll('.thread-port')];
  return {
    count: ports.length,
    kinds: ports.map((p) => p.getAttribute('data-port-kind')),
    states: ports.map((p) => p.getAttribute('data-port-state')),
    displays: ports.map((p) => getComputedStyle(p).display),
    zIndexes: ports.map((p) => getComputedStyle(p).zIndex),
    selected: frame.hasAttribute('selected'),
  };
});
check('1-1 text-frame 프레임에 포트 2개 (in/out)', sel1.count === 2 && sel1.kinds.join(',') === 'in,out', JSON.stringify(sel1.kinds));
check('2-1 선택 시 out-port 표시, 빈 in-port 숨김 (head)',
  sel1.selected === true && sel1.displays[0] === 'none' && sel1.displays[1] === 'block',
  JSON.stringify(sel1.displays));
check('3-1 head 포트 상태 (in=empty, out=linked)', sel1.states.join(',') === 'empty,linked', JSON.stringify(sel1.states));
check('4-1 포트 z-index 예약값(99999)', sel1.zIndexes.every((z) => z === '99999'), JSON.stringify(sel1.zIndexes));

// [2] 비선택 시 숨김 + [3] 중간/tail 상태
const selStates = await page.evaluate(async () => {
  const em = window.__portEm;
  const out = {};
  for (const idx of [1, 2]) {
    const frame = document.getElementById(window.__portIds[idx]).parentElement;
    em.selectLayout(frame);
    await new Promise((r) => setTimeout(r, 30));
    const ports = [...frame.shadowRoot.querySelectorAll('.thread-port')];
    out[idx] = ports.map((p) => p.getAttribute('data-port-state')).join(',');
    out[`d${idx}`] = ports.map((p) => getComputedStyle(p).display).join(',');
  }
  // 비선택
  em.clearLayoutSelection();
  await new Promise((r) => setTimeout(r, 30));
  const frame0 = document.getElementById(window.__portIds[0]).parentElement;
  const ports0 = [...frame0.shadowRoot.querySelectorAll('.thread-port')];
  out.hidden = ports0.map((p) => getComputedStyle(p).display).join(',');
  out.selected = frame0.hasAttribute('selected');
  return out;
});
check('3-2 중간 프레임 (in=linked, out=linked)', selStates[1] === 'linked,linked', selStates[1]);
check('3-3 tail 프레임 (in=linked, out=empty)', selStates[2] === 'linked,empty', selStates[2]);
check('3-4 연결 프레임 in-port 표시 (linked → block)', selStates.d1 === 'block,block', selStates.d1);
check('2-2 비선택 시 포트 숨김 (display:none)', selStates.selected === false && selStates.hidden === 'none,none', `${selStates.hidden} selected=${selStates.selected}`);

// [5] 가드 — 포트 더블클릭이 텍스트 편집 진입을 유발하지 않는다 (대조군 포함)
const coords = await page.evaluate(async () => {
  const em = window.__portEm;
  em.textEditMode = false;
  const frame = document.getElementById(window.__portIds[1]).parentElement;
  em.selectLayout(frame);
  await new Promise((r) => setTimeout(r, 40));
  const port = frame.shadowRoot.querySelector('.thread-port[data-port-kind="out"]');
  const pb = port.getBoundingClientRect();
  const fb = frame.getBoundingClientRect();
  window.__guardFrame = frame;
  return {
    px: pb.left + pb.width / 2,
    py: pb.top + pb.height / 2,
    fx: fb.left + fb.width / 2,
    fy: fb.top + Math.min(40, fb.height / 2),
  };
});
// 대조군: 프레임 중앙 dblclick → 텍스트 편집 진입 (진입 경로 생존 증명)
await page.mouse.dblclick(coords.fx, coords.fy);
await page.waitForTimeout(80);
const control = await page.evaluate((focusedId) => ({
  mode: window.__portEm.textEditMode,
  focused: window.__portEm.focusedTextFrame?.id ?? null,
}), null);
check('5-0 대조군: 프레임 중앙 dblclick → 텍스트 편집 진입', control.mode === true, JSON.stringify(control));

// 실험군: 포트 dblclick → 진입 차단
const before = await page.evaluate(async () => {
  const em = window.__portEm;
  em.textEditMode = false;
  await new Promise((r) => setTimeout(r, 30));
  return {
    mode: em.textEditMode,
    stories: JSON.stringify(window.__portDoc.engine?.data.stories ?? []),
  };
});
await page.mouse.dblclick(coords.px, coords.py);
await page.waitForTimeout(80);
const guarded = await page.evaluate(() => ({
  mode: window.__portEm.textEditMode,
  focused: window.__portEm.focusedTextFrame?.id ?? null,
  stories: JSON.stringify(window.__portDoc.engine?.data.stories ?? []),
  selected: window.__guardFrame.hasAttribute('selected'),
}));
check('5-1 포트 dblclick → 텍스트 편집 미진입 (가드)', before.mode === false && guarded.mode === false, `before=${before.mode} after=${guarded.mode} focused=${guarded.focused}`);
check('5-2 포트 상호작용 후 스토리 불변 (P1 단계)', before.stories === guarded.stories);
check('5-3 포트 상호작용 후 선택 유지 (마키/해제 없음)', guarded.selected === true);

// [6] 스레드 변경 후 포트 상태 갱신
const afterSplit = await page.evaluate(async () => {
  const em = window.__portEm;
  const [f1] = window.__portIds;
  em.splitThread(f1, 'after');
  const frame = document.getElementById(f1).parentElement;
  em.selectLayout(frame);
  await new Promise((r) => setTimeout(r, 40));
  const ports = [...frame.shadowRoot.querySelectorAll('.thread-port')];
  return {
    states: ports.map((p) => p.getAttribute('data-port-state')).join(','),
    total: em.getThreadState(f1)?.totalFrames ?? -1,
  };
});
check('6-1 split 후 포트 상태 갱신 (1프레임 체인 in=empty, out=overset)',
  afterSplit.total === 1 && afterSplit.states === 'empty,overset', `total=${afterSplit.total} states=${afterSplit.states}`);

// [7] stale id — 프레임 삭제로 남은 id를 제외하고 실질 tail을 판정 (2-4)
const staleState = await page.evaluate(() => {
  const doc = window.__portDoc;
  const em = window.__portEm;
  const [fa, fb] = window.__portIds;
  // [fa, fb, ghost] 스토리를 주입 — ghost는 엔진에 없는 stale id다.
  doc.data = { ...doc.data, stories: [{ id: 'stale-test', textFrameIds: [fa, fb, 'ghost-stale-id'] }] };
  const tailState = em.getThreadState(fb);
  const ghostState = em.getThreadState('ghost-stale-id');
  return {
    tailIsTail: tailState?.isTail,
    tailTotal: tailState?.totalFrames,
    tailNext: tailState?.nextId,
    ghostIsNull: ghostState === null,
  };
});
check('7-1 stale id 제외 후 실질 tail 판정 (isTail=true, total=2)',
  staleState?.tailIsTail === true && staleState?.tailTotal === 2 && staleState?.tailNext === null,
  JSON.stringify(staleState));
check('7-2 stale id 자체는 미해석(null) 처리', staleState?.ghostIsNull === true, JSON.stringify(staleState));

await browser.close();
if (server) server.kill();

console.log(`\n${'═'.repeat(60)}`);
if (failures.length > 0) {
  console.log(`FAILED: ${failures.length}`);
  console.log(failures.join('\n'));
  process.exit(1);
}
console.log('ALL PASS');
