/**
 * 각주 IME 조합 × textarea 소유권 회귀 검증 (브라우저 — CDP 신뢰 IME).
 *
 * 본문 표면의 조합 중 textarea value/selection 불변 계약(EDITING_TEXT.md §18)의
 * 각주판을 **실제 Chromium IME 이벤트**로 검증한다. jsdom 합성 composition 이벤트는
 * 네이티브 조합 선택([start, start+len))을 재현하지 못하므로 본 스크립트가 단독 증명한다.
 *
 * 결함 재현(각주가 여러 줄일 때 마지막 줄이 아닌 줄에서 한국어 IME 빠른 타이핑):
 * 조합 글자가 중복되고, 중복만큼 줄이 재래핑되거나 커서가 다음 줄로 넘어가
 * 개행처럼 보이는 현상. 근본 원인은 각주 표면이 조합 중 textarea value/selection을
 * 덮어쓰는 것이다(본문 표면은 공유 세션 가드로 이를 막는다).
 *
 * 검증 항목 (시나리오 A·B·C·D × 소유권 계약):
 * A. 2번째 줄 중간(offset 6)에서 `하나다` 조합 — 중복 없음
 * B. 2번째 줄 끝(\n 슬롯, offset 7)에서 `하나다` 조합 — 중복 없음
 * C. 1번째 줄 끝(\n 슬롯, offset 3)에서 `하나다` 조합 — 중복 없음
 * D. 좁은 폭(30mm) 재래핑 조건에서 조합 — `\n` 개수 불변 + 캐럿 행 동행
 * 공통: 최종 평문 정확 일치 / `\n` 개수 불변 / noteOffset 삽입 끝 /
 *       textarea selection 동일 오프셋 / 조합 중 `_syncTextareaFromNote` 0회 /
 *       조합 종료 후 최종 값이 노트 본문·selection에 정착(보류 sync 반영).
 *
 * CDP 시퀀스 (한 글자씩 확정 — `page.keyboard.type()`은 composition 이벤트를 만들지 않는다):
 * ```text
 * for syl in [하, 나, 다]:
 *   Input.imeSetComposition { text: syl, selectionStart: 1, selectionEnd: 1 }
 *   Input.insertText { text: syl }
 * ```
 *
 * @file scripts/verify-note-ime-browser.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const PORT = 5245;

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
// 헤드리스 기본 뷰포트(1280×720) 밖 클릭 방지 — note band가 화면 안에 보이도록 여유를 둔다.
await page.setViewportSize({ width: 1400, height: 1000 });
page.on('pageerror', (e) => console.error('[pageerror]', String(e?.message ?? e).slice(0, 200)));
await page.goto(`${baseUrl}/examples/bench.html`, { waitUntil: 'networkidle' });
await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30_000 });

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

const SYLLABLES = ['하', '나', '다'];
const nlCount = (s) => (String(s).match(/\n/g) ?? []).length;

const makeDoc = (noteContent, frameWidthMm) => page.evaluate(async ({ noteContent, frameWidthMm }) => {
  window.__probeDoc?.remove();
  document.querySelectorAll('x-layout-document[data-probe-doc]').forEach((d) => d.remove());
  const docEl = document.createElement('x-layout-document');
  docEl.setAttribute('data-probe-doc', '');
  document.body.appendChild(docEl);
  window.__probeDoc = docEl;
  docEl.data = {
    id: 'doc-note-ime',
    width: 200, height: 320, columns: 1, gap: 0,
    paragraphStyle: { lineGap: 1.4 },
    textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
    footnotes: [{ id: 'fn-1', content: [noteContent] }],
    pages: [{
      id: 'p1', pageNumber: 1, width: 200, height: 320, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.4 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      children: [{
        id: 'f1', type: 'frame', position: 'absolute', left: 20, top: 20, width: frameWidthMm, height: 110,
        children: { id: 'tf-1', type: 'text-frame', content: ['본문 ', { content: '1', footnoteId: 'fn-1' }] },
      }],
    }],
  };
  docEl.layout();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  docEl.querySelector('x-layout-text-frame').scrollIntoView({ block: 'center' });
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const manager = docEl.editManager;
  manager.textEditMode = true;
  return true;
}, { noteContent, frameWidthMm });

/** 캐럿 px 지_map — 세션 공개 API 스캔(표시 공간 단일 소스 소비). */
const caretMap = () => page.evaluate(() => {
  const docEl = window.__probeDoc;
  const manager = docEl.editManager;
  let session = manager.noteEditSession;
  let focused = manager.focusedNote;
  let mustBlur = false;
  if (session === null || focused === null) {
    const tf = docEl.querySelector('x-layout-text-frame');
    manager.textEditMode = true;
    manager.focusNote('fn-1', 0, tf);
    session = manager.noteEditSession;
    focused = manager.focusedNote;
    mustBlur = true;
  }
  const tf = docEl.querySelector('x-layout-text-frame');
  const ta = (tf.shadowRoot ?? tf).querySelector('textarea[data-footnote-edit]');
  if (session === null || focused === null) return { dead: true };
  const len = session.length;
  const points = [];
  for (let o = 0; o <= len; o++) {
    const r = session.getCursorRect(o, 'start');
    points.push(r === null ? null : { t: r.top, l: r.left });
  }
  const frame = tf.getBoundingClientRect();
  const caret = session.getCursorRect(focused.noteOffset, focused.bias ?? 'start');
  return {
    off: focused.noteOffset,
    bias: focused.bias,
    sel: ta === null ? null : { start: ta.selectionStart, end: ta.selectionEnd },
    value: ta === null ? null : ta.value,
    caret: caret === null ? null : { t: caret.top, l: caret.left },
    points,
    scalePx: { left: frame.left, top: frame.top },
  };
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clickFramePx = async (xPx, yPx) => {
  const s = await caretMap();
  const x = s.scalePx.left + xPx;
  const y = s.scalePx.top + yPx;
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error(`clickFramePx invalid: ${JSON.stringify({ xPx, yPx })}`);
  }
  await page.mouse.click(x, y);
  await sleep(250);
};

/**
 * sync 로거 설치 — `_syncTextareaFromNote` 프로토타입을 래핑해 호출 시점의
 * 조합 상태·textarea value/selection을 기록한다. 조합 판정은 이전·이후 버전 모두
 * 호환(`_ime.isComposing` / 세션 `_textInput.isComposing`)하게 읽는다.
 */
const ensureSyncLogger = () => page.evaluate(() => {
  window.__taSyncLog ??= [];
  window.__imePhase ??= 'na';
  const session = window.__probeDoc?.editManager?.noteEditSession;
  if (session === null || session === undefined) return false;
  if (window.__syncLoggerInstalled) return true;
  const proto = Object.getPrototypeOf(session);
  const orig = proto._syncTextareaFromNote;
  if (typeof orig !== 'function') return false;
  proto._syncTextareaFromNote = function (...args) {
    const composing = (this._ime?.isComposing === true) || (this._textInput?.isComposing === true);
    window.__taSyncLog.push({ composing, phase: window.__imePhase ?? 'na' });
    const result = orig.apply(this, args);
    const last = window.__taSyncLog[window.__taSyncLog.length - 1];
    last.afterValue = this._textarea?.value ?? null;
    last.afterSel = this._textarea ? [this._textarea.selectionStart, this._textarea.selectionEnd] : null;
    return result;
  };
  window.__syncLoggerInstalled = true;
  return true;
});

const cdp = await page.context().newCDPSession(page);

/**
 * IME 조합 시나리오 실행 — caretMap 슬롯 클릭 → CDP 조합 3음절 → 정착 상태 반환.
 *
 * @param {string} content - 노트 본문 픽스처
 * @param {number} frameWidthMm - 프레임 폭(mm)
 * @param {number} startOffset - 조합 시작 note 오프셋
 * @returns 로그·정착 상태
 */
const runImeScenario = async (content, frameWidthMm, startOffset) => {
  await makeDoc(content, frameWidthMm);
  await page.evaluate(() => {
    window.__taSyncLog = [];
    window.__imePhase = 'during';
  });
  let m = await caretMap();
  if (m.dead === true) throw new Error('note session dead — fixture/진입 경로 점검 필요');
  const slot = m.points[startOffset];
  if (slot === null || slot === undefined) throw new Error(`caret rect null at ${startOffset}`);
  await clickFramePx(slot.l, slot.t + 1);
  m = await caretMap();
  if (m.off !== startOffset) {
    throw new Error(`클릭 오프셋 확정 실패: expected ${startOffset} got ${m.off} — 픽스처 먼저 점검`);
  }
  // 세션 개설 후 로거 설치 — 조합 판정은 _ime/_textInput.isComposing 소비.
  const installed = await ensureSyncLogger();
  if (installed !== true) throw new Error('sync logger 설치 실패 — 세션 proto 점검');
  for (const syl of SYLLABLES) {
    await cdp.send('Input.imeSetComposition', {
      text: syl, selectionStart: syl.length, selectionEnd: syl.length,
    });
    await sleep(100);
    await cdp.send('Input.insertText', { text: syl });
    await sleep(100);
  }
  await page.evaluate(() => { window.__imePhase = 'after'; });
  await sleep(350); // 렌더 훅 resync·보류 sync 정착 대기
  m = await caretMap();
  const log = await page.evaluate(() => window.__taSyncLog.slice());
  const composingSyncs = log.filter((e) => e.composing === true);
  // 조합 종료 후 실행된 sync — 입력 설치 후 로거 기준 composing=false 엔트리는
  // 조합 종료 처리(commitInput → resync → flush)에서만 발생한다.
  const afterSyncs = log.filter((e) => e.composing === false);
  return { m, log, composingSyncs, afterSyncs, startOffset };
};

/** 시나리오 공통 소유권 계약 검증 — 기대 평문·케럿 오프셋·개행 수를 받아 6항목을 단언한다. */
const checkOwnership = (tag, result, expectedText, expectedCaret) => {
  const { m, composingSyncs, afterSyncs } = result;
  check(`${tag}a. 조합 중 _syncTextareaFromNote 호출 0회(소유권 가드)`,
    composingSyncs.length === 0,
    `composingSyncs=${composingSyncs.length} log=${JSON.stringify(composingSyncs.slice(0, 4))}`);
  check(`${tag}b. 최종 평문 정확 일치(중복 없음)`, m.value === expectedText,
    `value=${JSON.stringify(m.value)}`);
  check(`${tag}c. 개행(\\n) 개수 불변`, nlCount(m.value ?? '') === nlCount(expectedText),
    `nl=${nlCount(m.value ?? '')} expected=${nlCount(expectedText)}`);
  check(`${tag}d. noteOffset이 삽입 끝(캐럿 정착)`, m.off === expectedCaret,
    `off=${m.off} expected=${expectedCaret}`);
  check(`${tag}e. textarea selection이 같은 오프셋`,
    m.sel !== null && m.sel.start === m.off && m.sel.end === m.off,
    `sel=${JSON.stringify(m.sel)} off=${m.off}`);
  const lastAfter = afterSyncs[afterSyncs.length - 1];
  check(`${tag}f. 조합 종료 후 보류 sync가 최종 값·선택에 정착`,
    afterSyncs.length >= 1 && lastAfter?.afterValue === expectedText
      && lastAfter?.afterSel?.[0] === expectedCaret && lastAfter?.afterSel?.[1] === expectedCaret,
    `afterSyncs=${afterSyncs.length} last=${JSON.stringify(lastAfter)}`);
};

const BASE = '첫째줄\n둘째줄\n셋째줄';

// ── A. 2번째 줄 중간(offset 6) — 계획 §1.2 재현 조건 ──
try {
  const r = await runImeScenario(BASE, 200, 6);
  checkOwnership('A', r, '첫째줄\n둘째하나다줄\n셋째줄', 9);
} catch (e) { console.error('[A setup]', String(e?.message ?? e)); failures.push('A setup'); }

// ── B. 2번째 줄 끝 \n 슬롯(offset 7) ──
try {
  const r = await runImeScenario(BASE, 200, 7);
  checkOwnership('B', r, '첫째줄\n둘째줄하나다\n셋째줄', 10);
} catch (e) { console.error('[B setup]', String(e?.message ?? e)); failures.push('B setup'); }

// ── C. 1번째 줄 끝 \n 슬롯(offset 3) ──
try {
  const r = await runImeScenario(BASE, 200, 3);
  checkOwnership('C', r, '첫째줄하나다\n둘째줄\n셋째줄', 6);
} catch (e) { console.error('[C setup]', String(e?.message ?? e)); failures.push('C setup'); }

// ── D. 좁은 폭(30mm) 재래핑 — 개행 불변 + 캐럿 행 동행 ──
// 첫 하드 라인 10자(32.8mm) > 폭 30mm → 조합 3자 삽입 시 실제 재래핑이 일어난다.
const NARROW_BASE = '가나다라마바사아자차\n카타파하';
try {
  const r = await runImeScenario(NARROW_BASE, 30, 5);
  checkOwnership('D', r, '가나다라마하나다바사아자차\n카타파하', 8);
  const { m } = r;
  const caretRowTop = m.points[m.off]?.t;
  check('Dg. 캐럿이 조합 끝 오프셋의 잉크 행과 동행한다(재래핑 이중 시각 방어)',
    caretRowTop !== null && caretRowTop !== undefined && m.caret !== null
      && Math.abs(m.caret.t - caretRowTop) < 0.5,
    `caretT=${m.caret?.t} points[${m.off}].t=${caretRowTop}`);
} catch (e) { console.error('[D setup]', String(e?.message ?? e)); failures.push('D setup'); }

console.log(failures.length === 0 ? `\nALL PASS` : `\nFAILED: ${failures.join(', ')}`);
await browser.close();
if (server) server.kill();
process.exitCode = failures.length === 0 ? 0 : 1;
