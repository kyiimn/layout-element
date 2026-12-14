/**
 * 텍스트편집모드 클릭-포커스 정합성 검증 (브라우저).
 *
 * 텍스트편집모드에서 미포커스 textFrame를 단일 클릭하면 즉시 포커스가 이동하고
 * 클릭 위치에 커서가 설정되는지 검증한다 (더블클릭 진입 불필요 계약).
 *
 * 검증 항목:
 * 1–5. 첫 문단 히트, 클릭 전 미포커스, 단일 클릭 후 포커스 이동,
 *      부모 frame `text-focused` 설정, 유효 커서 offset (0..plainText.length)
 * 6–8. 추가한 두 번째 문단 클릭 → 정확한 포커스 이동, 이전 `text-focused` 해제,
 *      새 `text-focused` 설정
 *
 * 입력 수단: CDP 신뢰 이벤트(page.mouse.*) — 인터랙션 레이어(EDITING_TEXT.md §5.0)
 * 계약 하의 실제 사용자 경로다. 합성 dispatchEvent(span 직접 타깃)는 레이어 계약
 * 밖의 입력이므로 사용하지 않는다.
 *
 * 좌표 방식: bench는 다중 페이지 적층 + 스케일 레이아웃이라 엔진 절대 mm →
 * 뷰포트 환산이 transform과 결합해 취약하다(실측: 이중 보정). 본 스크립트의
 * 계약은 "문단 내부 클릭 → 포커스 이동"이므로, 문단 rect의 **뷰포트에 보이는
 * 영역**을 찾아 그 지점을 클릭한다 — 레이어 계약상 문단 내부 클릭이면 nearest
 * 매핑이 커서를 배치한다. 클릭 위치의 정밀 offset(±1 mid-point 규칙)은
 * `verify-interaction-parity.mjs`(엔진 getCharRect 기반 좌표, 통제된 단일 문단
 * 환경)이 담당한다.
 *
 * @example
 * ```bash
 * node scripts/verify-text-click-focus.mjs   # ALL PASS (8항목, 서버 없으면 자동 기동)
 * ```
 *
 * @file scripts/verify-text-click-focus.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5210;

const BASE_URL_CANDIDATES = ['http://localhost:5175', 'http://localhost:5173'];

async function probe(url) {
  try {
    const res = await fetch(`${url}/examples/bench.html`);
    if (!res.ok) return false;
    const html = await res.text();
    return html.includes('<title>Layout Element Benchmark</title>');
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
for (const cand of BASE_URL_CANDIDATES) {
  if (await probe(cand)) { baseUrl = cand; break; }
}
if (!baseUrl) {
  server = spawn('npx', ['vite', 'dev', '--port', String(BASE_PORT), '--strictPort'], {
    cwd: pkgRoot, stdio: 'pipe', shell: true,
  });
  const spawnedUrl = `http://localhost:${BASE_PORT}`;
  if (await waitForServer(spawnedUrl)) baseUrl = spawnedUrl;
  else { server.kill(); throw new Error(`vite dev server not ready on ${spawnedUrl}`); }
}

const browser = await launchBrowser();
const page = await browser.newPage();
page.on('pageerror', err => console.error('[pageerror]', err.message));

// 자체 스폰 서버의 고정 포트 대신 probe로 판별했으므로 baseUrl 사용
await page.goto(`${baseUrl}/examples/bench.html`, { waitUntil: 'networkidle' });
await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30_000 });

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

/**
 * 문단 rect의 뷰포트 교차 영역 중심을 계산한다 — bench는 스케일/겹침 레이아웃이라
 * 엔진 절대 mm 환산이 취약하므로, 문단 rect 자체의 보이는 영역을 사용한다.
 * 교차 영역이 없으면 null(문단이 뷰포트 밖).
 */
async function visibleTextFramePoint(textFrameId = null) {
  return await page.evaluate((id) => {
    const p = id === null
      ? window.bench.getParaFrame().querySelector('x-layout-text-frame')
      : document.getElementById(id);
    if (!p) return null;
    const pr = p.getBoundingClientRect();
    const vx0 = Math.max(pr.left, 0);
    const vx1 = Math.min(pr.right, window.innerWidth);
    const vy0 = Math.max(pr.top, 0);
    const vy1 = Math.min(pr.bottom, window.innerHeight);
    if (vx1 - vx0 < 40 || vy1 - vy0 < 40) return null;
    // 문단 상단 영역(첫 라인 부근)으로 클릭 지점을 고정 — 텍스트 존재 확률이
    // 가장 높은 지점이다.
    return {
      x: vx0 + (vx1 - vx0) / 2,
      y: Math.min(vy0 + 20, vy1 - 20),
      paraId: p.id,
    };
  }, textFrameId);
}

// 1) 텍스트편집모드 진입 (포커스 없음 상태) + 대상 문단을 뷰포트 안으로
await page.evaluate(async () => {
  const em = window.bench.getEditManager();
  em.textEditMode = true;
  await new Promise(r => setTimeout(r, 300));
  em.blurTextFrame();
  await new Promise(r => setTimeout(r, 200));
  // bench는 500mm 대형 문단 — 문단 상단을 뷰포트에 고정해야 보이는 영역에
  // 텍스트(첫 라인)가 들어온다.
  const target = window.bench.getParaFrame().querySelector('x-layout-text-frame');
  target.scrollIntoView({ block: 'start' });
  await new Promise(r => setTimeout(r, 100));
  const pr0 = target.getBoundingClientRect();
  if (pr0.top < 0 || pr0.top > 50) window.scrollBy(0, pr0.top - 20);
  if (pr0.left < 0) window.scrollBy(pr0.left - 30, 0);
  await new Promise(r => setTimeout(r, 100));
});

// 클릭 지점 산출 — 문단 rect의 뷰포트 교차 영역 상단 중앙
const clickPoint = await visibleTextFramePoint();
if (!clickPoint) throw new Error('target textFrame is not visible in viewport');

// 히트 사전 검증 — 클릭 지점이 문단 계층(호스트 포함)에 속하는지
const hitCheck = await page.evaluate(([x, y, paraId]) => {
  const el = document.elementFromPoint(x, y);
  const para = document.getElementById(paraId) ?? window.bench.getParaFrame().querySelector('x-layout-text-frame');
  // 조상 체인(호스트 retarget 포함)에 대상 문단이 있는지
  let cur = el;
  let inPara = false;
  while (cur) {
    if (cur === para) { inPara = true; break; }
    cur = cur.parentElement ?? cur.getRootNode()?.host ?? null;
  }
  return { hitTag: el?.localName ?? null, inPara };
}, [clickPoint.x, clickPoint.y, clickPoint.paraId]);

check('클릭 지점이 문단 계층에 히트', hitCheck.inPara, `hit=${hitCheck.hitTag}`);

// 2) 미포커스 상태 확인
const before = await page.evaluate(() => {
  const em = window.bench.getEditManager();
  const p = window.bench.getParaFrame().querySelector('x-layout-text-frame');
  return {
    focused: em.focusedTextFrame === p,
    textFocused: p.parentElement.hasAttribute('text-focused'),
  };
});
check('클릭 전 미포커스', !before.focused && !before.textFocused,
  `focused=${before.focused}, textFocused=${before.textFocused}`);

// 3) CDP 신뢰 클릭 — 레이어 히트 (실제 사용자 경로)
await page.mouse.click(clickPoint.x, clickPoint.y);
await page.waitForTimeout(300);

const afterState = await page.evaluate((paraId) => {
  const em = window.bench.getEditManager();
  const p = document.getElementById(paraId) ?? window.bench.getParaFrame().querySelector('x-layout-text-frame');
  const controller = em._focusedController;
  return {
    focused: em.focusedTextFrame === p,
    textFocused: p.parentElement.hasAttribute('text-focused'),
    hasController: controller !== null,
    cursorOffset: controller ? controller._cursorModel.offset : null,
    plainLen: p.engine.plainText.length,
  };
}, clickPoint.paraId);

check('클릭 후 즉시 포커스 이동', afterState.focused,
  `focused=${afterState.focused}, hasController=${afterState.hasController}`);
check('부모 frame text-focused 설정', afterState.textFocused, `textFocused=${afterState.textFocused}`);
check('커서 offset 설정됨 (문단 내 유효 위치)', afterState.cursorOffset !== null
  && afterState.cursorOffset >= 0 && afterState.cursorOffset <= afterState.plainLen,
  `cursorOffset=${afterState.cursorOffset}, plainLen=${afterState.plainLen}`);

// 4) 단일 문단 bench에서도 실제 두 번째 문단을 추가해 포커스 이관 검증
const secondId = 'verify-click-focus-second-text';
await page.evaluate(async (id) => {
  const { bench } = window;
  const firstFrame = bench.getParaFrame();
  const first = firstFrame.querySelector('x-layout-text-frame');
  const frameData = firstFrame.data;
  await bench.page.appendChildData({
    ...frameData,
    id: 'verify-click-focus-second-frame',
    // 큰 첫 문단 위에 놓아 두 번째 문단의 히트 영역을 확보한다.
    position: 'absolute', left: 20, top: 40, width: 100, height: 40,
    zIndex: frameData.zIndex + 1,
    children: { ...first.data, id, column: 1, gap: 0, content: ['두 번째 문단'] },
  });
  const second = document.getElementById(id);
  if (!second) throw new Error('second textFrame fixture was not mounted');
  second.editableText = true;
  second.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  if (bench.getEditManager().focusedTextFrame !== first
      || !firstFrame.hasAttribute('text-focused') || second.parentElement.hasAttribute('text-focused')) {
    throw new Error('expected only the first textFrame to be focused before the handoff click');
  }
}, secondId);

const secondPoint = await visibleTextFramePoint(secondId);
if (!secondPoint) throw new Error('second textFrame is not visible in viewport');
await page.mouse.click(secondPoint.x, secondPoint.y);
const handoff = await page.waitForFunction(({ firstId, secondId }) => {
  const first = document.getElementById(firstId);
  const second = document.getElementById(secondId);
  if (!first?.parentElement || !second?.parentElement) return false;
  const focused = window.bench.getEditManager().focusedTextFrame;
  const focusedSecond = focused === second;
  const firstReleased = focused !== first && !first.parentElement.hasAttribute('text-focused');
  const secondTextFocused = second.parentElement.hasAttribute('text-focused');
  return focusedSecond && firstReleased && secondTextFocused
    && { focusedSecond, firstReleased, secondTextFocused };
}, { firstId: clickPoint.paraId, secondId }, { timeout: 5_000 });
const secondState = await handoff.jsonValue();
await handoff.dispose();
check('다른 textFrame 클릭 → 포커스 이동', secondState.focusedSecond);
check('이전 textFrame text-focused 해제', secondState.firstReleased);
check('새 textFrame text-focused 설정', secondState.secondTextFocused);

console.log(failures.length === 0 ? '\nALL PASS' : `\nFAILED: ${failures.join(', ')}`);
await browser.close();
if (server) server.kill();
process.exit(failures.length === 0 ? 0 : 1);
