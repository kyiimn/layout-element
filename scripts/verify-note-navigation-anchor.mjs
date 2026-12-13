/**
 * 수직·Home/End 내비게이션 × textarea 동기(IME 조합 앵커) 회귀 — 각주·본문 두 표면 (브라우저 — CDP 신뢰 이벤트).
 *
 * 배경 결함(계획 §13.3, 사용자 레시피 100% 재현): 자모 7라인 타이핑 → 화살표키로 라인 이동
 * → ㅎ 키 홀드 → 텍스트가 이동 **전** 캐럿 위치에 쓰인다. 근원은 `navigateVertical`만
 * `ctx.syncTextareaSelection()`이 누락된 것 — 논리 캐럿만 이동하고 textarea 네이티브 선택이
 * 이전 위치에 고정되어, 그 상태로 시작된 IME 조합이 이전 캐럿에 앵커되고 compositionend
 * 커밋(textarea 값 기반)이 엉뚱한 곳에 기록된다.
 *
 * Home/End도 같은 결함군이었다 — 키보드 코어 통합(§14) 당시 textarea 동기가 본문 표면에만
 * 남아 코어 `navigateHome`/`navigateEnd`가 동기를 잃어, 각주 표면의 Home/End 이동 후 타이핑이
 * 이전 위치에 기록됐다(수직 이동과 동일한 앵커 결함). 코어 단일 소스로 해소했다.
 *
 * 이 스크립트는 그 결함의 **정식 영구 방어막**이다(계획 §14 WU-K0). `navigateVertical`·
 * `navigateHome`·`navigateEnd`의 textarea 동기를 제거하면 두 표면 모두 FAIL해야 한다
 * (검출력 — scripts/README.md 등재).
 *
 * 검증 항목(표면별):
 * - ArrowUp/Down·Home/End 매 입력마다 `textarea.selectionStart(+windowStart) === 논리 캐럿 offset`
 * - 이동 후 시작한 IME 조합(`Input.imeSetComposition`+`Input.insertText`)이 캐럿 위치에 기록
 * - 각주 편집이 본문 plain text 를 바꾸지 않는다(간섭 없음)
 *
 * `page.keyboard.type()`은 composition 이벤트를 만들지 않으므로 실사 IME는
 * `Input.imeSetComposition` + `Input.insertText`로 구동한다.
 *
 * @file scripts/verify-note-navigation-anchor.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const PORT = 5246;

const probe = async (url) => {
  try {
    const res = await fetch(`${url}/examples/bench.html`);
    return res.ok && (await res.text()).includes('<title>Layout Element Benchmark</title>');
  } catch { return false; }
};
let server = null;
let baseUrl = 'http://localhost:5175';
if (!(await probe(baseUrl))) {
  baseUrl = 'http://localhost:5173';
  if (!(await probe(baseUrl))) {
    server = spawn('npx', ['vite', 'dev', '--port', String(PORT), '--strictPort'], {
      cwd: pkgRoot, stdio: 'pipe', shell: true,
    });
    baseUrl = `http://localhost:${PORT}`;
    for (let i = 0; i < 60; i++) {
      if (await probe(baseUrl)) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!(await probe(baseUrl))) { server.kill(); throw new Error('vite dev not ready'); }
  }
}

const browser = await launchBrowser();
const page = await browser.newPage();
await page.setViewportSize({ width: 1400, height: 1000 });
page.on('pageerror', (e) => console.error('[pageerror]', String(e?.message ?? e).slice(0, 200)));
await page.goto(`${baseUrl}/examples/bench.html`, { waitUntil: 'networkidle' });
await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30_000 });

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = async () => {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await sleep(120);
};

/** 7라인 픽스처 — 사용자 레시피의 "자모 7라인"과 동일한 라인 수. */
const LINES = ['첫째줄', '둘째줄', '셋째줄', '넷째줄', '다섯째줄', '여섯째줄', '일곱째줄'];
const CONTENT = LINES.join('\n');

/** 각주 표면 픽스처 — 노트 밴드가 화면 안에 오도록 프레임 높이를 넉넉히 둔다. */
const makeNoteDoc = () => page.evaluate(async ({ content }) => {
  window.__probeDoc?.remove();
  document.querySelectorAll('x-layout-document[data-probe-doc]').forEach((d) => d.remove());
  const docEl = document.createElement('x-layout-document');
  docEl.setAttribute('data-probe-doc', '');
  document.body.appendChild(docEl);
  window.__probeDoc = docEl;
  docEl.data = {
    id: 'doc-note-nav-anchor',
    width: 200, height: 320, columns: 1, gap: 0,
    paragraphStyle: { lineGap: 1.4 },
    textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
    footnotes: [{ id: 'fn-1', content: [content] }],
    pages: [{
      id: 'p1', pageNumber: 1, width: 200, height: 320, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.4 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      children: [{
        id: 'f1', type: 'frame', position: 'absolute', left: 20, top: 20, width: 200, height: 220,
        children: { id: 'tf-1', type: 'text-frame', content: ['본문 ', { content: '1', footnoteId: 'fn-1' }] },
      }],
    }],
  };
  docEl.layout();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const tf = docEl.querySelector('x-layout-text-frame');
  tf.scrollIntoView({ block: 'center' });
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const manager = docEl.editManager;
  manager.textEditMode = true;
  manager.focusNote('fn-1', content.length, tf);
  return true;
}, { content: CONTENT });

/** 본문 표면 픽스처 — 같은 7라인 텍스트를 일반 텍스트 프레임에 둔다. */
const makeBodyDoc = () => page.evaluate(async ({ content }) => {
  window.__probeDoc?.remove();
  document.querySelectorAll('x-layout-document[data-probe-doc]').forEach((d) => d.remove());
  const docEl = document.createElement('x-layout-document');
  docEl.setAttribute('data-probe-doc', '');
  document.body.appendChild(docEl);
  window.__probeDoc = docEl;
  docEl.data = {
    id: 'doc-body-nav-anchor',
    width: 200, height: 320, columns: 1, gap: 0,
    paragraphStyle: { lineGap: 1.4 },
    textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
    pages: [{
      id: 'p1', pageNumber: 1, width: 200, height: 320, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.4 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      children: [{
        id: 'f1', type: 'frame', position: 'absolute', left: 20, top: 20, width: 200, height: 220,
        children: { id: 'tf-1', type: 'text-frame', content: [content] },
      }],
    }],
  };
  docEl.layout();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const tf = docEl.querySelector('x-layout-text-frame');
  tf.scrollIntoView({ block: 'center' });
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const manager = docEl.editManager;
  manager.textEditMode = true;
  manager.focusTextFrame(tf, { cursorOffset: content.length });
  return true;
}, { content: CONTENT });

/** 각주 상태 — 논리 캐럿과 textarea 네이티브 선택(절대 오프셋)을 함께 읽는다. */
const noteState = () => page.evaluate(() => {
  const docEl = window.__probeDoc;
  const manager = docEl.editManager;
  const focused = manager.focusedNote;
  const session = manager.noteEditSession;
  const tf = docEl.querySelector('x-layout-text-frame');
  const ta = (tf.shadowRoot ?? tf).querySelector('textarea[data-footnote-edit]');
  return {
    off: focused?.noteOffset ?? null,
    bias: focused?.bias ?? null,
    sel: ta === null ? null : [ta.selectionStart, ta.selectionEnd],
    len: session?.length ?? null,
    plain: session === null ? null : session.getPlainText(0, session.length),
    bodyPlain: tf.model?.plainText ?? null,
  };
});

/** 본문 상태 — windowed textarea의 로컬 선택을 절대 오프셋으로 환산한다. */
const bodyState = () => page.evaluate(() => {
  const docEl = window.__probeDoc;
  const manager = docEl.editManager;
  const tf = docEl.querySelector('x-layout-text-frame');
  const controller = tf._editController ?? manager._focusedController;
  const ta = controller?._textarea ?? null;
  const winStart = controller?._taWindowStart?.() ?? 0;
  return {
    off: controller?.cursorOffset ?? null,
    sel: ta === null ? null : [ta.selectionStart + winStart, ta.selectionEnd + winStart],
    plain: tf.model?.plainText ?? null,
  };
});

/** CDP 실사 IME — 한 음절 조합 확정(설정 → 삽입). */
const composeSyllable = async (cdp, syl) => {
  await cdp.send('Input.imeSetComposition', {
    text: syl, selectionStart: syl.length, selectionEnd: syl.length,
  });
  await sleep(120);
  await cdp.send('Input.insertText', { text: syl });
  await sleep(240);
};

/** 홀드(빠른 연속 조합) — 30ms 간격으로 조합·확정을 반복한다. */
const composeFast = async (cdp, syl) => {
  await cdp.send('Input.imeSetComposition', {
    text: syl, selectionStart: syl.length, selectionEnd: syl.length,
  });
  await sleep(30);
  await cdp.send('Input.insertText', { text: syl });
  await sleep(30);
};

/** 홀드 시퀀스 — 매 음절이 논리 캐럿 위치에 기록되고 캐럿이 1 전진하는지 단언한다. */
const HOLD_SYLLABLES = ['가', '나', '다', '라'];

/**
 * 홀드 조합 루프 — 사용자 레시피의 "ㅎ 홀드(커밋-재조합)" 재현.
 *
 * @param tag - 로그 접두
 * @param read - 상태 읽기 함수
 * @param start - 첫 음절 삽입 전 논리 오프셋
 * @param syllables - 조합할 음절 목록
 * @returns 마지막 상태
 */
const runHoldLoop = async (tag, read, start, syllables) => {
  let expected = start;
  let state = await read();
  for (const syl of syllables) {
    await composeFast(cdp, syl);
    await sleep(140);
    expected += 1;
    state = await read();
    check(
      `${tag}.hold 조합이 캐럿 위치에 기록(off=${expected})`,
      state.off === expected && state.plain?.[expected - 1] === syl,
      `off=${state.off} expected=${expected} plain=${JSON.stringify(state.plain?.slice(Math.max(0, expected - 3), expected + 1))}`,
    );
  }
  return state;
};

/**
 * 화살표 이동 공통 검증 — 매 입력 후 textarea 선택이 논리 캐럿과 같은지 단언한다.
 *
 * @param tag - 로그 접두
 * @param key - "ArrowUp" | "ArrowDown"
 * @param count - 반복 횟수
 * @param read - 상태 읽기 함수
 * @returns 마지막 상태
 */
const checkArrows = async (tag, key, count, read) => {
  let last = null;
  for (let i = 1; i <= count; i++) {
    await page.keyboard.press(key);
    await settle();
    const state = await read();
    last = state;
    const sel = state.sel;
    check(
      `${tag}.${key}#${i} textarea selection === 논리 캐럿(off=${state.off})`,
      state.off !== null && sel !== null && sel[0] === state.off && sel[1] === state.off,
      `sel=${JSON.stringify(sel)} off=${state.off}`,
    );
  }
  return last;
};

/**
 * Home/End textarea 동기 검증 — 수직 이동(§13.3)과 동일 결함군의 Home/End 판.
 * Home/End가 논리 캐럿만 옮기고 textarea 선택을 남기면 이후 IME 조합이 이전
 * 캐럿에 앵커된다. Home → 조합 → End → 조합 순서로 실사 IME로 재현한다.
 *
 * @param tag - 로그 접두
 * @param read - 상태 읽기 함수(noteState/bodyState)
 */
const checkHomeEnd = async (tag, read) => {
  await page.keyboard.press('Home');
  await settle();
  const afterHome = await read();
  check(
    `${tag}.Home textarea selection === 논리 캐럿`,
    afterHome.off !== null && afterHome.sel?.[0] === afterHome.off && afterHome.sel?.[1] === afterHome.off,
    `sel=${JSON.stringify(afterHome.sel)} off=${afterHome.off}`,
  );
  await composeSyllable(cdp, '하');
  await settle();
  const afterHomeIme = await read();
  check(
    `${tag}.Home 조합 텍스트가 캐럿 위치에 기록`,
    afterHome.off !== null && afterHomeIme.plain?.[afterHome.off] === '하',
    `plain=${JSON.stringify(afterHomeIme.plain?.slice(Math.max(0, afterHome.off - 2), afterHome.off + 3))} off=${afterHome.off}`,
  );
  await page.keyboard.press('End');
  await settle();
  const afterEnd = await read();
  check(
    `${tag}.End textarea selection === 논리 캐럿`,
    afterEnd.off !== null && afterEnd.sel?.[0] === afterEnd.off && afterEnd.sel?.[1] === afterEnd.off,
    `sel=${JSON.stringify(afterEnd.sel)} off=${afterEnd.off}`,
  );
  await composeSyllable(cdp, '나');
  await settle();
  const afterEndIme = await read();
  check(
    `${tag}.End 조합 텍스트가 캐럿 위치에 기록`,
    afterEnd.off !== null && afterEndIme.plain?.[afterEnd.off] === '나',
    `plain=${JSON.stringify(afterEndIme.plain?.slice(Math.max(0, afterEnd.off - 2), afterEnd.off + 3))} off=${afterEnd.off}`,
  );
};

const cdp = await page.context().newCDPSession(page);

// ── 각주 표면 ──
try {
  await makeNoteDoc();
  await settle();
  const start = await noteState();
  check('N0. 각주 포커스·세션 진입', start.len === CONTENT.length && start.off === CONTENT.length,
    `len=${start.len} off=${start.off}`);
  check('N0b. 초기 textarea selection === 논리 캐럿', start.sel?.[0] === start.off && start.sel?.[1] === start.off,
    `sel=${JSON.stringify(start.sel)} off=${start.off}`);
  check('N0c. 초기 textarea 값 === 각주 평문', start.plain === CONTENT,
    `value=${JSON.stringify(start.plain)}`);

  const afterUp = await checkArrows('N', 'ArrowUp', 6, noteState);
  const anchor = afterUp.off;
  await composeSyllable(cdp, '하');
  await settle();
  const afterIme = await noteState();
  check('N.조합 전 앵커 = 이동 후 논리 캐럿', anchor !== null && afterIme.off === anchor + 1,
    `anchor=${anchor} off=${afterIme.off}`);
  check('N.조합 텍스트가 이동 후 캐럿 위치에 기록', anchor !== null && afterIme.plain?.[anchor] === '하',
    `plain=${JSON.stringify(afterIme.plain?.slice(Math.max(0, (anchor ?? 0) - 2), (anchor ?? 0) + 2))}`);
  check('N.각주 편집이 본문 plain 을 바꾸지 않는다', afterIme.bodyPlain === start.bodyPlain,
    `body=${JSON.stringify(afterIme.bodyPlain)}`);

  await runHoldLoop('N.up', noteState, afterIme.off, HOLD_SYLLABLES);
  const afterDown = await checkArrows('N', 'ArrowDown', 3, noteState);
  await runHoldLoop('N.down', noteState, afterDown.off, HOLD_SYLLABLES);

  // Home/End textarea 동기 — 수직 이동(§13.3)과 동일 결함군의 Home/End 판.
  await makeNoteDoc();
  await settle();
  await checkHomeEnd('N', noteState);
} catch (e) {
  console.error('[note setup]', String(e?.message ?? e));
  failures.push('note setup');
}

// ── 본문 표면 ──
try {
  await makeBodyDoc();
  await settle();
  const start = await bodyState();
  check('B0. 본문 포커스·커서 진입', start.off === CONTENT.length, `off=${start.off}`);
  check('B0b. 초기 textarea selection === 논리 커서', start.sel?.[0] === start.off && start.sel?.[1] === start.off,
    `sel=${JSON.stringify(start.sel)} off=${start.off}`);

  const afterUp = await checkArrows('B', 'ArrowUp', 6, bodyState);
  const anchor = afterUp.off;
  await composeSyllable(cdp, '하');
  await settle();
  const afterIme = await bodyState();
  check('B.조합 전 앵커 = 이동 후 논리 커서', anchor !== null && afterIme.off === anchor + 1,
    `anchor=${anchor} off=${afterIme.off}`);
  check('B.조합 텍스트가 이동 후 커서 위치에 기록', anchor !== null && afterIme.plain?.[anchor] === '하',
    `plain=${JSON.stringify(afterIme.plain?.slice(Math.max(0, (anchor ?? 0) - 2), (anchor ?? 0) + 2))}`);

  await runHoldLoop('B.up', bodyState, afterIme.off, HOLD_SYLLABLES);
  const afterDown = await checkArrows('B', 'ArrowDown', 3, bodyState);
  await runHoldLoop('B.down', bodyState, afterDown.off, HOLD_SYLLABLES);

  // Home/End textarea 동기 — 수직 이동(§13.3)과 동일 결함군의 Home/End 판.
  await makeBodyDoc();
  await settle();
  await checkHomeEnd('B', bodyState);
} catch (e) {
  console.error('[body setup]', String(e?.message ?? e));
  failures.push('body setup');
}

console.log(failures.length === 0 ? '\nALL PASS' : `\nFAILED: ${failures.join(', ')}`);
await browser.close();
if (server) server.kill();
process.exitCode = failures.length === 0 ? 0 : 1;
