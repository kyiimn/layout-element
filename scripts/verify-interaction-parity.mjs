/**
 * 인터랙션 레이어 패리티 검증 (EDITING_TEXT.md §5.0).
 *
 * 문단 텍스트 인터랙션 레이어(상시 활성)가 dom/canvas 양 렌더 모드에서 동일한
 * UX를 보장하는지 검증한다 — 레이어가 마우스 이벤트를 단일 소유하고 매핑이
 * 엔진 히트테스트로 단일화되는 계약(EDITING_TEXT.md §5.0)의 회귀 방어.
 *
 * 감사(2026-09-16)에서 발견된 결함 4건의 재현 시나리오를 포함한다:
 * - S7 미포커스 dblclick (결함 D — focus 소실 경쟁 + 결함 C — 워드 선택 사멸)
 * - S3~S5 빈공간 클릭 (결함 A — nearest 폴백 부재)
 * - S11 멀티블록 클릭 (결함 B — cc↔plain 오프셋 공간 불일치)
 * - S12 개행 누적 드래그 (결함 E — getSelectionRects plain→cc 변환 누락으로
 *   selection mask가 `\n` 수만큼 뒤 글자에 그려짐. selection 모델은 정상,
 *   canvas 모드 엔진 경로의 화면 mask만 방어 대상 — dom 모드는 span walk라
 *   원래 정상)
 *
 * 판정 원칙:
 * - 동일 시나리오를 dom/canvas 양 모드에서 실행해 상태(focused/cursor/selection)
 *   을 직접 비교한다 — 레이어의 목적은 모드 무관 UX 동일성이다.
 * - ±1 허용: DOM span의 getBoundingClientRect는 장평 scale(0.88)이 반영된
 *   시각 rect라 엔진 배치 rect와 미세 차이가 있다.
 *
 * 함정 (조사 교훈 승계 — 구 INTERACTION_LAYER.md 조사 패스에서 실측):
 * - 컨트롤러 클릭 카운터 300ms — 시나리오 간 400ms 이상 대기.
 * - bench 문단 가장자리 offset 0 글자는 뷰포트 밖일 수 있음 — 해당 좌표
 *   시나리오 회피.
 * - 합성 dispatchEvent는 렌더 서피스 히트를 재현하지 못하므로 CDP 신뢰
 *   이벤트(page.mouse.*)만 사용한다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-interaction-parity.mjs   # ALL PASS (서버 없으면 자동 기동)
 * ```
 *
 * @file scripts/verify-interaction-parity.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5211;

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
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
page.on('pageerror', err => console.error('[pageerror]', err.message.slice(0, 300)));
await page.goto(`${baseUrl}/examples/bench.html`, { waitUntil: 'networkidle' });
await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30_000 });

let passed = 0, failed = 0;
const failures = [];
function check(name, ok, detail = '') {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; failures.push(name); console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
}

const waitMs = (ms) => new Promise(r => setTimeout(r, ms));

// ── 문서 준비: 레이어 ON + 단일 블록 텍스트 (워드 선택·빈공간 시나리오) ──
await page.evaluate(async () => {
  const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const em = window.bench.getEditManager();
  const paraFrame = window.bench.getParaFrame();
  const p = paraFrame.querySelector('x-layout-text-frame');
  const d = p.data;
  d.content = '가나다라마바사아자차카타파하 거너더러머버서어저처커터퍼허혀호';
  p.data = d;
  p.column = 1;
  paraFrame.height = 30;
  em.textEditMode = true;
  // interactionLayer는 상시 활성(2026-09-16 상시화 소거) — 토글 대입 제거.
  await raf2();
  window.bench.getParaFrame().querySelector('x-layout-text-frame').scrollIntoView({ block: 'center' });
});
await waitMs(150);

/** 현재 렌더 모드 기준 클릭 좌표 산출 (엔진 mm → 뷰포트 px). */
async function getPoints() {
  return await page.evaluate(() => {
    const p = window.bench.getParaFrame().querySelector('x-layout-text-frame');
    const engine = p.engine;
    const em = window.bench.getEditManager();
    const ppm = p._findPageElement().engine.ppm;
    const scale = em.scale || 1;
    const abs = engine.data.parentAbsRect;
    const r = p.getBoundingClientRect();
    const toVp = (xMm, yMm) => ({
      x: r.left + (xMm - abs.absLeft) * ppm * scale,
      y: r.top + (yMm - abs.absTop) * ppm * scale,
    });
    const cols = engine.columnContents;
    const lineH = engine.baseLineHeight;
    const colW = engine.columnWidths[0];
    // 마지막 배치 라인 탐색 (파트 보유 라인만 — 빈 컬럼/빈 라인 제외)
    let targetLine = null;
    for (let c = cols.length - 1; c >= 0 && !targetLine; c--) {
      const lines = cols[c] ?? [];
      for (let li = lines.length - 1; li >= 0; li--) {
        const ln = lines[li];
        if (ln?.parts?.length > 0) { targetLine = { line: ln, lineIdx: li }; break; }
      }
    }
    const lastPart = targetLine?.line?.parts?.at(-1) ?? null;
    const partRight = lastPart ? lastPart.left + lastPart.width : 0;
    const rc6 = engine.getCharRect(6);
    return {
      char6: rc6 ? toVp(rc6.left + rc6.width * 0.3, rc6.top + rc6.height / 2) : null,
      emptyRight: toVp(abs.absLeft + Math.min(partRight + 20, colW - 1), abs.absTop + lineH / 2),
      textLen: engine.plainText.length,
      lineCount: cols[0].length,
    };
  });
}

/** 상태 캡처 — focused/cursor/selection. */
async function captureState() {
  return await page.evaluate(() => {
    const em = window.bench.getEditManager();
    const c = em._focusedController;
    if (!c) return { focused: null, cursor: null, sel: null };
    const sel = c._cursorModel.selection
      ? (() => { const n = c._cursorModel.selection.normalized(); return { s: n.start.textOffset, e: n.end.textOffset }; })()
      : null;
    return { focused: em.focusedTextFrame?.id ?? null, cursor: c._cursorModel.offset, sel };
  });
}

/** 렌더 모드 전환 + blur (시나리오 시작을 미포커스로 보장). */
async function setMode(mode) {
  await page.evaluate((m) => {
    const em = window.bench.getEditManager();
    if (em.focusedTextFrame) em.blurTextFrame();
    const p = window.bench.getParaFrame().querySelector('x-layout-text-frame');
    p.renderMode = m;
    p.flushRender();
  }, mode);
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
}

/** 양 모드에서 동일 액션 실행 후 상태 비교. */
async function runInBothModes(name, action, compare) {
  const results = {};
  for (const mode of ['dom', 'canvas']) {
    await setMode(mode);
    await waitMs(400);
    results[mode] = await action();
  }
  compare(name, results.dom, results.canvas);
}

// ═══ S1. 미포커스 단일 클릭 → 즉시 포커스 + 커서 (§2.2.1 계약) ═══
{
  const P0 = await getPoints();
  check('전제 — 레이어 ON 문단 히트 레이어 존재', await page.evaluate(() => {
    const p = window.bench.getParaFrame().querySelector('x-layout-text-frame');
    return !!p.interactionLayerElement && p.interactionLayer === true;
  }));
  await runInBothModes(
    'S1 미포커스 단일 클릭 → 포커스+커서',
    async () => {
      await page.mouse.click(P0.char6.x, P0.char6.y);
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      return await captureState();
    },
    (name, dom, canvas) => {
      check(`${name} — 양 모드 포커스 이동`, dom.focused !== null && canvas.focused !== null,
        `dom=${dom.focused} canvas=${canvas.focused}`);
      check(`${name} — 양 모드 커서 동일(±1)`,
        dom.cursor !== null && canvas.cursor !== null && Math.abs(dom.cursor - canvas.cursor) <= 1,
        `dom=${dom.cursor} canvas=${canvas.cursor}`);
    },
  );
}

// ═══ S3~S5. 빈공간 클릭 → nearest (결함 A 회귀 방어) ═══
{
  const P = await getPoints();
  await runInBothModes(
    'S3 마지막 라인 우측 빈공간 클릭 → nearest',
    async () => {
      await page.mouse.click(P.emptyRight.x, P.emptyRight.y);
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      return await captureState();
    },
    (name, dom, canvas) => {
      check(`${name} — 0 폭주 아님(결함 A 방어)`,
        canvas.cursor !== 0 && dom.cursor !== null,
        `dom=${dom.cursor} canvas=${canvas.cursor}`);
      check(`${name} — 양 모드 커서 동일(±1)`,
        Math.abs(dom.cursor - canvas.cursor) <= 1,
        `dom=${dom.cursor} canvas=${canvas.cursor}`);
    },
  );
}

// ═══ S7. 미포커스 빠른 dblclick → 포커스 유지 + 워드 선택 (결함 D+C 방어) ═══
{
  const P = await getPoints();
  await runInBothModes(
    'S7 미포커스 빠른 dblclick',
    async () => {
      await page.mouse.dblclick(P.char6.x, P.char6.y);
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      return await captureState();
    },
    (name, dom, canvas) => {
      check(`${name} — 포커스 유지(결함 D 방어)`,
        dom.focused !== null && canvas.focused !== null,
        `dom=${dom.focused} canvas=${canvas.focused}`);
      check(`${name} — 워드 선택 0..14(결함 C 방어)`,
        dom.sel?.s === 0 && dom.sel?.e === 14 && canvas.sel?.s === 0 && canvas.sel?.e === 14,
        `dom=${JSON.stringify(dom.sel)} canvas=${JSON.stringify(canvas.sel)}`);
    },
  );
}

// ═══ S8. 포커스 상태 dblclick → 워드 선택 ═══
{
  const P = await getPoints();
  await runInBothModes(
    'S8 포커스 상태 dblclick',
    async () => {
      await page.mouse.click(P.char6.x, P.char6.y); // 포커스 확보
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      await waitMs(400);
      await page.mouse.dblclick(P.char6.x, P.char6.y);
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      return await captureState();
    },
    (name, dom, canvas) => {
      check(`${name} — 워드 선택 0..14`,
        dom.sel?.s === 0 && dom.sel?.e === 14 && canvas.sel?.s === 0 && canvas.sel?.e === 14,
        `dom=${JSON.stringify(dom.sel)} canvas=${JSON.stringify(canvas.sel)}`);
    },
  );
}

// ═══ S10. 드래그 선택 ═══
{
  const P = await getPoints();
  await runInBothModes(
    'S10 드래그 선택',
    async () => {
      await page.mouse.move(P.char6.x, P.char6.y);
      await page.mouse.down();
      await page.mouse.move((P.char6.x + P.emptyRight.x) / 2, P.char6.y, { steps: 5 });
      await page.mouse.move(P.emptyRight.x, P.emptyRight.y, { steps: 5 });
      await page.mouse.up();
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      return await captureState();
    },
    (name, dom, canvas) => {
      check(`${name} — selection 형성`,
        dom.sel !== null && canvas.sel !== null,
        `dom=${JSON.stringify(dom.sel)} canvas=${JSON.stringify(canvas.sel)}`);
      check(`${name} — 양 모드 selection 시작 동일`,
        dom.sel && canvas.sel && Math.abs(dom.sel.s - canvas.sel.s) <= 1,
        `dom=${JSON.stringify(dom.sel)} canvas=${JSON.stringify(canvas.sel)}`);
      check(`${name} — 양 모드 selection 끝 동일(±1)`,
        dom.sel && canvas.sel && Math.abs(dom.sel.e - canvas.sel.e) <= 1,
        `dom=${JSON.stringify(dom.sel)} canvas=${JSON.stringify(canvas.sel)}`);
    },
  );
}

// ═══ S11. 멀티블록 `\n` 뒤 클릭 → plain offset 정합 (결함 B 방어) ═══
{
  // 멀티블록 문서로 교체
  await page.evaluate(async () => {
    const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const paraFrame = window.bench.getParaFrame();
    const p = paraFrame.querySelector('x-layout-text-frame');
    const d = p.data;
    d.content = '첫째줄입니다 여기는요.\n둘째줄이에요 여기도요.\n셋째줄마지막이죠.';
    p.data = d;
    p.column = 1;
    paraFrame.height = 25;
    await raf2();
    window.bench.getParaFrame().querySelector('x-layout-text-frame').scrollIntoView({ block: 'center' });
  });
  await waitMs(150);

  // 라인별 첫 글자 plain offset: 0(첫), 13(둘), 26(셋)
  await runInBothModes(
    'S11 멀티블록 라인 첫 글자 클릭',
    async () => {
      const out = {};
      for (const off of [13, 26]) {
        const pt = await page.evaluate((o) => {
          const p = window.bench.getParaFrame().querySelector('x-layout-text-frame');
          const engine = p.engine;
          const em = window.bench.getEditManager();
          const ppm = p._findPageElement().engine.ppm;
          const scale = em.scale || 1;
          const abs = engine.data.parentAbsRect;
          const r = p.getBoundingClientRect();
          const rc = engine.getCharRect(o);
          return rc ? { x: r.left + (rc.left + rc.width * 0.3 - abs.absLeft) * ppm * scale, y: r.top + (rc.top + rc.height / 2 - abs.absTop) * ppm * scale } : null;
        }, off);
        if (!pt) { out[off] = null; continue; }
        await waitMs(400);
        await page.mouse.click(pt.x, pt.y);
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        const st = await captureState();
        out[off] = st.cursor;
      }
      return out;
    },
    (name, dom, canvas) => {
      check(`${name} — plain 13 정합(결함 B 방어)`, dom[13] === 13 && canvas[13] === 13,
        `dom=${dom[13]} canvas=${canvas[13]}`);
      check(`${name} — plain 26 정합`, dom[26] === 26 && canvas[26] === 26,
        `dom=${dom[26]} canvas=${canvas[26]}`);
    },
  );
}

// ═══ S12. 개행 누적 드래그 → selection mask 정합 (결함 E 방어) ═══
{
  // 개행 3개 누적 문서로 교체 — getSelectionRects의 plain→cc 변환 누락으로
  // mask가 `\n` 수만큼 뒤 글자에 그려지던 결함(2026-09-16 실측: "ABC\n\n\n
  // DEFGHIJKLMN"의 D..H 드래그 → mask가 G..J에 그려짐)의 회귀 방어.
  await page.evaluate(async () => {
    const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const paraFrame = window.bench.getParaFrame();
    const p = paraFrame.querySelector('x-layout-text-frame');
    const d = p.data;
    d.content = 'ABC\n\n\nDEFGHIJKLMN';
    p.data = d;
    p.column = 1;
    paraFrame.height = 24;
    await raf2();
    window.bench.getParaFrame().querySelector('x-layout-text-frame').scrollIntoView({ block: 'center' });
  });
  await waitMs(150);

  // 기대 좌표는 엔진 getCharRect(plain) 기준 — span 부재(canvas 모드)와 무관하게
  // 동일 기준으로 양 모드 mask를 판정한다.
  const S12 = await page.evaluate(() => {
    const p = window.bench.getParaFrame().querySelector('x-layout-text-frame');
    const engine = p.engine;
    const em = window.bench.getEditManager();
    const ppm = p._findPageElement().engine.ppm;
    const scale = em.scale || 1;
    const abs = engine.data.parentAbsRect;
    const r = p.getBoundingClientRect();
    const local = (mm) => (mm - abs.absLeft) * ppm;
    const toVp = (xMm, yMm) => ({ x: r.left + (xMm - abs.absLeft) * ppm * scale, y: r.top + (yMm - abs.absTop) * ppm * scale });
    const rd = engine.getCharRect(6);  // D — 선택 시작 글자
    const rh = engine.getCharRect(10); // H — 제외 경계 글자
    const from = toVp(rd.left + rd.width * 0.3, rd.top + rd.height / 2);
    const to = toVp(rh.left + rh.width * 0.5, rh.top + rh.height / 2);
    return {
      dragFrom: from,
      dragTo: to,
      expectLeftLocal: local(rd.left),
      expectRightLocal: local(rh.left),
    };
  });

  await runInBothModes(
    'S12 개행 누적 드래그 선택',
    async () => {
      await page.mouse.move(S12.dragFrom.x, S12.dragFrom.y);
      await page.mouse.down();
      await page.mouse.move((S12.dragFrom.x + S12.dragTo.x) / 2, S12.dragFrom.y, { steps: 5 });
      await page.mouse.move(S12.dragTo.x, S12.dragTo.y, { steps: 5 });
      await page.mouse.up();
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      return await page.evaluate(() => {
        const em = window.bench.getEditManager();
        const c = em._focusedController;
        if (!c) return { sel: null, mask: [] };
        const sel = c._cursorModel.selection
          ? (() => { const n = c._cursorModel.selection.normalized(); return { s: n.start.textOffset, e: n.end.textOffset }; })()
          : null;
        const selEl = c._selectionEl;
        const mask = selEl && selEl.shadowRoot
          ? Array.from(selEl.shadowRoot.querySelectorAll('div'))
              .map((d) => ({ l: parseFloat(d.style.left), w: parseFloat(d.style.width) }))
              .filter((r) => Number.isFinite(r.l) && Number.isFinite(r.w))
          : [];
        return { sel, mask };
      });
    },
    (name, dom, canvas) => {
      check(`${name} — selection {6,10} 형성(양 모드 ±1)`,
        dom.sel && canvas.sel
          && Math.abs(dom.sel.s - 6) <= 1 && Math.abs(dom.sel.e - 10) <= 1
          && Math.abs(canvas.sel.s - 6) <= 1 && Math.abs(canvas.sel.e - 10) <= 1,
        `dom=${JSON.stringify(dom.sel)} canvas=${JSON.stringify(canvas.sel)}`);
      // mask 좌측이 D(선택 첫 글자)에서 시작해 H(제외 경계) 좌측에서 끝나는지 —
      // 구결함은 G(=D+`\n` 3개)에서 시작했다. ±2px: 장평 0.88 시각 스케일 여유.
      const maskOk = (r) => r.mask.length > 0
        && Math.abs(r.mask[0].l - S12.expectLeftLocal) <= 2
        && Math.abs(r.mask[0].l + r.mask[0].w - S12.expectRightLocal) <= 2;
      check(`${name} — mask D 시작(결함 E 방어 — 구결함은 G 시작)`,
        maskOk(dom) && maskOk(canvas),
        `dom=${JSON.stringify(dom.mask)} canvas=${JSON.stringify(canvas.mask)} expect L=${S12.expectLeftLocal.toFixed(1)} R=${S12.expectRightLocal.toFixed(1)}`);
    },
  );
}

// ═══ S9. 트리플 클릭 → 전체 선택 ═══
{
  // 단일 블록 문서로 복귀
  await page.evaluate(async () => {
    const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const paraFrame = window.bench.getParaFrame();
    const p = paraFrame.querySelector('x-layout-text-frame');
    const d = p.data;
    d.content = '가나다라마바사아자차카타파하 거너더러머버서어저처커터퍼허혀호';
    p.data = d;
    p.column = 1;
    paraFrame.height = 30;
    await raf2();
  });
  await waitMs(150);
  const P = await getPoints();
  await runInBothModes(
    'S9 트리플 클릭',
    async () => {
      await page.mouse.click(P.char6.x, P.char6.y, { clickCount: 3 });
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      return await captureState();
    },
    (name, dom, canvas) => {
      check(`${name} — 전체 선택`,
        dom.sel?.s === 0 && dom.sel?.e === P.textLen && canvas.sel?.s === 0 && canvas.sel?.e === P.textLen,
        `dom=${JSON.stringify(dom.sel)} canvas=${JSON.stringify(canvas.sel)}`);
    },
  );
}

// ═══ S6. Shift+클릭 확장 ═══
{
  const P = await getPoints();
  await runInBothModes(
    'S6 Shift+클릭',
    async () => {
      await page.mouse.click(P.char6.x, P.char6.y);
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      await waitMs(400);
      // Playwright mouse.click modifiers가 CDP mouse 이벤트에 전달되지 않음
      // (실측: shift=false 수신) — 키보드 modifier 시퀀스로 대체한다.
      await page.keyboard.down('Shift');
      await page.mouse.click(P.emptyRight.x, P.emptyRight.y);
      await page.keyboard.up('Shift');
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      return await captureState();
    },
    (name, dom, canvas) => {
      check(`${name} — selection 형성 + 양 모드 동일(±1)`,
        dom.sel !== null && canvas.sel !== null
          && Math.abs(dom.sel.s - canvas.sel.s) <= 1 && Math.abs(dom.sel.e - canvas.sel.e) <= 1,
        `dom=${JSON.stringify(dom.sel)} canvas=${JSON.stringify(canvas.sel)}`);
    },
  );
}

// ═══ S13. frame hover — 레이어가 frame hover 피드백을 흡수하지 않는다 ═══
// (2026-09-16 상시화 소거 리스크 실측의 정식 편입: frame의 mouseenter/leave는
// 요소 자신 리스너 — 레이어가 문단 rect를 덮어도 hover는 유지되어야 한다)
{
  const hover = await page.evaluate(async () => {
    const em = window.bench.getEditManager();
    if (em.focusedTextFrame) em.blurTextFrame();
    // 선행 시나리오(S10~S12 드래그)가 남긴 frame selected/text-focused를 정리 —
    // hover는 '선택되지 않은 요소만' 표시된다 (EDITING_LAYOUT.md 호버 규칙 2).
    const frame = window.bench.getParaFrame();
    frame.removeAttribute('selected');
    frame.removeAttribute('text-focused');
    const p = frame.querySelector('x-layout-text-frame');
    const rect = p.getBoundingClientRect();
    return { x: rect.left + rect.width * 0.3, y: rect.top + rect.height * 0.2 };
  });
  // 문단을 뷰포트 내부로 스크롤(벤치 문단은 좌측 밖일 수 있음 — 실측 left=-61) 후
  // 멀리 떨어진 지점에서 문단 위로 진입 — mouseenter 발화 → [hovered] 설정
  const pos = await page.evaluate(() => {
    window.bench.getParaFrame().querySelector('x-layout-text-frame').scrollIntoView({ block: 'center' });
    const p = window.bench.getParaFrame().querySelector('x-layout-text-frame');
    const rect = p.getBoundingClientRect();
    return { x: rect.left + rect.width * 0.3, y: rect.top + rect.height * 0.2 };
  });
  await page.mouse.move(5, 5);
  await page.mouse.move(pos.x, pos.y, { steps: 5 });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const hoveredOn = await page.evaluate(() => window.bench.getParaFrame().hasAttribute('hovered'));
  // 문단 밖으로 이탈 — mouseleave → hover 해제
  await page.mouse.move(5, 5);
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const hoveredOffAfter = await page.evaluate(() => window.bench.getParaFrame().hasAttribute('hovered'));
  check('S13 frame hover — 문단 위 진입 시 hover + 이탈 시 해제',
    hoveredOn === true && hoveredOffAfter === false,
    `on=${hoveredOn} off=${hoveredOffAfter}`);
}

// ═══ 레이어 구조 검증 (렌더 모드 무관 — 현재 모드의 서피스 기준) ═══
{
  const struct = await page.evaluate(() => {
    const p = window.bench.getParaFrame().querySelector('x-layout-text-frame');
    const layer = p.interactionLayerElement;
    const style = layer?.style;
    return {
      layerExists: !!layer,
      layerPE: style?.pointerEvents,
      layerAriaHidden: layer?.getAttribute('aria-hidden'),
      // 현재 모드의 서피스: dom=column, canvas=x-layout-canvas
      surfacePE: (() => {
        const canvas = p.querySelector('x-layout-canvas');
        if (canvas) return { kind: 'canvas', pe: getComputedStyle(canvas).pointerEvents };
        const col = p.querySelector('x-layout-column');
        if (col) return { kind: 'column', pe: getComputedStyle(col).pointerEvents };
        return { kind: 'none', pe: null };
      })(),
    };
  });
  check('레이어 존재 + pointer-events auto',
    struct.layerExists && struct.layerPE === 'auto', JSON.stringify(struct));
  check('레이어 aria-hidden (스크린리더 배제)', struct.layerAriaHidden === 'true');
  check('렌더 서피스 표시 전용(pointer-events none)',
    struct.surfacePE.kind === 'none' || struct.surfacePE.pe === 'none',
    JSON.stringify(struct.surfacePE));
}

console.log(`\n${failed === 0 ? 'ALL PASS' : `FAILED: ${failures.join(', ')}`} (${passed} passed, ${failed} failed)`);
await browser.close();
if (server) server.kill();
process.exit(failed === 0 ? 0 : 1);