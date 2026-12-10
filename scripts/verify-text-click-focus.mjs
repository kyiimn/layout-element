/**
 * 텍스트편집모드 클릭-포커스 정합성 검증 (브라우저).
 *
 * 텍스트편집모드에서 미포커스 textFrame를 단일 클릭하면 즉시 포커스가 이동하고
 * 클릭 위치에 커서가 설정되는지 검증한다 (더블클릭 진입 불필요 계약).
 *
 * 검증 항목:
 * 1. 클릭 전 미포커스 전제
 * 2. 단일 클릭 → 즉시 포커스 이동 (EditManager.focusedTextFrame)
 * 3. 부모 frame `text-focused` 속성 설정 (선택/라벨 시각 상태)
 * 4. 커서가 유효 source offset에 설정 (0..plainText.length)
 * 5. 다른 textFrame 클릭 → 포커스 이동 + 이전 포커스 해제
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
 * npx tsx scripts/verify-text-click-focus.mjs   # ALL PASS (서버 없으면 자동 기동)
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
async function visibleTextFramePoint(pSelector) {
  return await page.evaluate((sel) => {
    const p = document.querySelector(sel) ?? window.bench.getParaFrame().querySelector('x-layout-text-frame');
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
    };
  }, pSelector);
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
const clickPoint = await page.evaluate(() => {
  const p = window.bench.getParaFrame().querySelector('x-layout-text-frame');
  const pr = p.getBoundingClientRect();
  const vx0 = Math.max(pr.left, 0);
  const vx1 = Math.min(pr.right, window.innerWidth);
  const vy0 = Math.max(pr.top, 0);
  const vy1 = Math.min(pr.bottom, window.innerHeight);
  if (vx1 - vx0 < 40 || vy1 - vy0 < 40) return null;
  return {
    x: vx0 + (vx1 - vx0) / 2,
    y: Math.min(vy0 + 20, vy1 - 20),
    textLen: p.engine.plainText.length,
    paraId: p.id,
  };
});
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

// 4) 다른 textFrame로 포커스 이동도 즉시 동작하는지 (2개 문단이 있으면)
const second = await page.evaluate(async () => {
  const em = window.bench.getEditManager();
  const textFrames = Array.from(document.querySelectorAll('x-layout-page x-layout-text-frame'));
  if (textFrames.length < 2) return { skipped: true };
  const p1 = textFrames[1];
  const pr = p1.getBoundingClientRect();
  const vx0 = Math.max(pr.left, 0);
  const vx1 = Math.min(pr.right, window.innerWidth);
  const vy0 = Math.max(pr.top, 0);
  const vy1 = Math.min(pr.bottom, window.innerHeight);
  if (vx1 - vx0 < 40 || vy1 - vy0 < 40) return { skipped: true };
  return {
    skipped: false,
    x: vx0 + (vx1 - vx0) / 2,
    y: Math.min(vy0 + 20, vy1 - 20),
    p1Id: p1.id,
  };
});

if (second.skipped) {
  console.log('SKIP  두번째 textFrame 클릭 테스트 (textFrame 1개뿐)');
} else {
  await page.mouse.click(second.x, second.y);
  await page.waitForTimeout(300);
  const secondState = await page.evaluate((p1Id) => {
    const em = window.bench.getEditManager();
    const p1 = document.getElementById(p1Id);
    const p0 = window.bench.getParaFrame().querySelector('x-layout-text-frame');
    return {
      focusedP1: em.focusedTextFrame === p1,
      p0Released: !p0.parentElement.hasAttribute('text-focused'),
      p1Focused: p1.parentElement.hasAttribute('text-focused'),
    };
  }, second.p1Id);
  check('다른 textFrame 클릭 → 포커스 이동', secondState.focusedP1, `focusedP1=${secondState.focusedP1}`);
  check('이전 textFrame text-focused 해제', secondState.p0Released, `p0Released=${secondState.p0Released}`);
  check('새 textFrame text-focused 설정', secondState.p1Focused, `p1Focused=${secondState.p1Focused}`);
}

console.log(failures.length === 0 ? '\nALL PASS' : `\nFAILED: ${failures.join(', ')}`);
await browser.close();
if (server) server.kill();
process.exit(failures.length === 0 ? 0 : 1);