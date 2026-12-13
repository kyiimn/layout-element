/**
 * 각주 커서 행 소유권(타이핑 경계 bias)·드래그 선택 동기 검증 (브라우저 — CDP 신뢰 이벤트).
 *
 * 본문 편집 표면의 커서 주차 계약(EDITING_TEXT.md §18.5)의 각주판을 실제 키·마우스
 * 입력으로 검증한다. jsdom 합성 dispatchEvent는 네이티브 삽입·선택 이동·IME 시퀀스를
 * 재현하지 못하므로 본 스크립트가 단독 증명한다.
 *
 * 검증 항목:
 * 1. 하드 개행 라인 끝 타이핑 — 커서가 이전 행에 주차를 유지한다(개행 슬롯 무영향 회귀 방어)
 * 2. 하드 개행 라인 끝 Enter — 커서가 엔터가 만든 빈 줄 앞에 주차를 따라간다
 * 3. 소프트랩 라인 끝 클릭 — 커서가 클릭한 행 끝에 주차된다(타이핑 경계 bias 'end')
 * 4. 소프트랩 라인 끝 타이핑 — 커밋 직후 커서가 방금 입력한 글자의 행을 따라간다
 *    (결함 상태에서는 재래핑으로 다음 행 앞 점프 — 잉크와 캐럿이 어긋나는 결함)
 * 5. 드래그 재위치 후 타이핑 — textarea 네이티브 선택이 논리 커서를 따르고
 *    삽입이 드래그 착지 위치에 들어간다(구 위치 삽입 결함)
 * 6. 라인 끝 조합(IME 시퀀스 흉내) — 커밋 커서가 조합 글자 뒤에 정착한다
 *
 * @file scripts/verify-note-caret-boundary-browser.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const PORT = 5244;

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
page.on('pageerror', (e) => console.error('[pageerror]', String(e?.message ?? e).slice(0, 200)));
await page.goto(`${baseUrl}/examples/bench.html`, { waitUntil: 'networkidle' });
await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30_000 });

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

const makeDoc = (noteContent, frameWidthMm) => page.evaluate(async ({ noteContent, frameWidthMm }) => {
  window.__probeDoc?.remove();
  document.querySelectorAll('x-layout-document[data-probe-doc]').forEach((d) => d.remove());
  const docEl = document.createElement('x-layout-document');
  docEl.setAttribute('data-probe-doc', '');
  document.body.appendChild(docEl);
  window.__probeDoc = docEl;
  docEl.data = {
    id: 'doc-note-boundary',
    width: 200, height: 320, columns: 1, gap: 0,
    paragraphStyle: { lineGap: 1.4 },
    textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
    footnotes: [{ id: 'fn-1', content: [noteContent] }],
    pages: [{
      id: 'p1', pageNumber: 1, width: 200, height: 320, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.4 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      children: [{
        id: 'f1', type: 'frame', position: 'absolute', left: 20, top: 20, width: frameWidthMm, height: 200,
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

/** 캐럿 px 지도 — 세션 공개 API 스캔(표시 공간 단일 소스 소비). 세션이 없으면 임시 포커스(오프셋 0)로 산출 후 해제한다. */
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
  const ppm = tf._findPageElement?.()?.engine?.ppm ?? 3.78;
  const caret = session.getCursorRect(focused.noteOffset, focused.bias ?? 'start');
  const out = {
    off: focused.noteOffset,
    bias: focused.bias,
    sel: ta === null ? null : { start: ta.selectionStart, end: ta.selectionEnd },
    value: ta === null ? null : ta.value,
    caret: caret === null ? null : { t: caret.top, l: caret.left },
    points,
    scalePx: { left: frame.left, top: frame.top, ppm },
  };
  if (mustBlur) manager.blurNote();
  return out;
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clickFramePx = async (xPx, yPx) => {
  const s = await caretMap();
  const x = s.scalePx.left + xPx;
  const y = s.scalePx.top + yPx;
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    console.error('clickFramePx invalid input', { xPx, yPx });
    throw new Error(`clickFramePx invalid: ${JSON.stringify({ xPx, yPx })}`);
  }
  await page.mouse.click(x, y);
  await sleep(250);
};
const typeKeys = async (chars) => {
  for (const ch of chars) {
    await page.keyboard.type(ch);
    await sleep(140);
  }
};
const caretMm = async (offset) => (await caretMap()).points[offset];

// ── 1·2·3: 하드 개행 3라인(라인1 끝 타이핑 / 라인1 끝 Enter / 소프트랩 경계) ──
await makeDoc('첫째줄\n둘째줄\n셋째줄', 140);
let m = await caretMap();
check("픽스처 세션·라인 지도가 열렸다(3행)", m.dead !== true && m.points.length - 1 >= 11,
  `points0-3=${JSON.stringify(m.dead ? null : m.points.slice(0, 4))}`);

const row1End = m.points[3]; // \n 슬롯 주차 — 라인1 끝
await clickFramePx(row1End.l, row1End.t + 1);
m = await caretMap();
// 1. 라인 끝 타이핑 — 커서가 라인1에 유지
await page.keyboard.type('X');
await sleep(120);
m = await caretMap();
const row1Top = m.points[0]?.t;
check('1. 라인 끝 타이핑 후 커서가 이전 행(라인1)에 있다', m.dead !== true && Math.abs(m.caret.t - row1Top) < 0.5,
  `caret t=${m.caret?.t} row1=${row1Top}`);
// 2. 라인 끝 Enter — 커서가 라인2의 빈 줄 앞을 따라간다
await page.keyboard.press('Enter');
await sleep(250);
m = await caretMap();
const emptyTop = m.points[m.off]?.t;
check('2. 라인 끝 Enter 후 커서가 엔터가 만든 빈 행 앞에 있다', m.dead !== true
  && m.points.slice(m.off + 1).every((p) => p.t > emptyTop + 0.5)
  && ['첫째줄X\n\n둘째줄\n셋째줄'].some((v) => v === m.value) === true,
  `off=${m.off} emptyT=${emptyTop} value=${JSON.stringify(m.value)}`);

// 3·4. 소프트랩 — 라인1 끝(마지막 글자 우측) 클릭 + 타이핑
await makeDoc('가나다라마바사아자차카타파하', 25);
await caretMap();
m = await caretMap();
const rowTops = [...new Set(m.points.map((p) => p.t))];
const row1Offsets = [];
let row1LastCaretOff = -1;
for (let i = 0; i < m.points.length; i++) {
  if (Math.abs(m.points[i].t - rowTops[0]) < 0.5) row1Offsets.push(i);
}
row1LastCaretOff = row1Offsets[row1Offsets.length - 1];
// 라인1 마지막 글자 폭 추정(동일 글꼴 — 중간 캐럿 간격, px)
const charWidthPx = row1Offsets.length >= 2
  ? (m.points[row1Offsets[row1Offsets.length - 1]].l - m.points[row1Offsets[0]].l) / (row1Offsets.length - 1)
  : 4;
const clickX = m.points[row1LastCaretOff].l + charWidthPx * 0.75; // 글자 중심 우측(단 가득찬 행 — 단 가드 이내)
const clickY = m.points[row1LastCaretOff].t + 1;
await clickFramePx(clickX, clickY);
m = await caretMap();
check('3. 소프트랩 라인 끝 클릭 → 커서가 클릭한 행 끝에 주차된다(bias end)', m.dead !== true
  && m.bias === 'end' && Math.abs(m.points[row1LastCaretOff].t - m.caret.t) < 0.5,
  `off=${m.off} bias=${m.bias} caretT=${m.caret?.t} row1T=${rowTops[0]}`);
await sleep(400); // 클릭 카운터 윈도우(300ms) 초과 — 독립 클릭
await clickFramePx(m.points[row1LastCaretOff].l + charWidthPx * 0.25, m.points[row1LastCaretOff].t + 1);
m = await caretMap();
check('4a. 라인 끝 글자 좌반 클릭 → 커서가 그 글자 앞 경계에 놓인다', m.dead !== true
  && m.bias === 'start' && m.off === row1LastCaretOff,
  `off=${m.off} bias=${m.bias}`);
await page.keyboard.type('W');
await sleep(140);
m = await caretMap();
check('4b. 경계 타이핑 후 커서가 방금 입력한 글자의 행을 따른다(재래핑 이중 시각)', m.dead !== true
  && m.bias === 'end' && Math.abs(m.caret.t - rowTops[0]) < 0.5 && m.value?.includes('타W') === true,
  `off=${m.off} bias=${m.bias} caretT=${m.caret?.t} row1T=${rowTops[0]} value=${JSON.stringify(m.value)}`);
await page.keyboard.type('X');
await sleep(140);
m = await caretMap();
check('4c. 라인 끝 연속 타이핑 — 캐럿이 방금 입력 글자(X)의 행과 동행한다(잉크-캐럿 동행 계약)', m.dead !== true
  && m.points[m.off - 1] !== null && Math.abs(m.caret.t - m.points[m.off - 1].t) < 0.5 && m.value?.includes('타WX') === true,
  `off=${m.off} bias=${m.bias} caretT=${m.caret?.t} lastTypedCharT=${m.points[m.off - 1]?.t} value=${JSON.stringify(m.value)}`);

// 5. 드래그 재위치 후 타이핑 — 네이티브 선택이 논리 커서를 따른다
await makeDoc('첫째줄\n둘째줄\n셋째줄', 140);
m = await caretMap();
const row2Offset = m.points.findIndex((p, i) => i > 0 && p.t > m.points[0].t + 0.5);
const pressPx = { x: m.points[row2Offset].l + 0.5, y: m.points[row2Offset].t + 1 };
await clickFramePx(pressPx.x, pressPx.y); // 라인2 앞 진입
m = await caretMap();
const sPx = m.scalePx;
await page.mouse.move(sPx.left + pressPx.x, sPx.top + pressPx.y);
await page.mouse.down();
await sleep(60);
const lastOffset = m.points.length - 1;
const dragEndPx = { x: m.points[lastOffset].l, y: m.points[lastOffset].t + 1 };
await page.mouse.move(sPx.left + dragEndPx.x, sPx.top + dragEndPx.y, { steps: 4 });
await page.mouse.up();
await sleep(250);
m = await caretMap();
check('5a. 드래그 종료 — textarea 네이티브 선택이 논리 커서를 따른다', m.dead !== true
  && m.sel?.end === m.off && m.off === lastOffset && m.sel?.start === row2Offset,
  `off=${m.off} sel=${JSON.stringify(m.sel)} row2=${row2Offset} last=${lastOffset}`);
await page.keyboard.type('Q');
await sleep(140);
m = await caretMap();
check('5b. 드래그 선택 대체 타이핑 — 삽입이 드래그 선택 위치에 들어간다', m.dead !== true
  && m.value === '첫째줄\nQ',
  `value=${JSON.stringify(m.value)} off=${m.off}`);

// 6. 라인 끝 조합(Chromium 이벤트 흉내) — 커밋 커서가 조합 글자 뒤에 정착
await makeDoc('첫째줄\n둘째줄\n셋째줄', 140);
m = await caretMap();
const slot = m.points[3];
await clickFramePx(slot.l, slot.t + 1);
await sleep(120);
m = await caretMap();
const taOffset = m.off;
const imeSeq = [
  { ev: 'compositionstart', value: '첫째줄\n둘째줄\n셋째줄', sel: taOffset },
  { ev: 'compositionupdate', value: '첫째줄ㄱ\n둘째줄\n셋째줄', sel: taOffset + 1 },
  { ev: 'compositionupdate', value: '첫째줄가\n둘째줄\n셋째줄', sel: taOffset + 1 },
  { ev: 'compositionend', value: '첫째줄가\n둘째줄\n셋째줄', sel: taOffset + 1 },
  { ev: 'input', value: '첫째줄가\n둘째줄\n셋째줄', sel: taOffset + 1 },
];
for (const step of imeSeq) {
  await page.evaluate((step) => {
    const docEl = window.__probeDoc;
    const tf = docEl.querySelector('x-layout-text-frame');
    const ta = (tf.shadowRoot ?? tf).querySelector('textarea[data-footnote-edit]');
    ta.value = step.value;
    ta.setSelectionRange(step.sel, step.sel);
    if (step.ev === 'input') {
      ta.dispatchEvent(new InputEvent('input', { bubbles: true, data: '가', inputType: 'insertCompositionText' }));
    } else {
      ta.dispatchEvent(new CompositionEvent(step.ev, { data: '가' }));
    }
  }, step);
  await sleep(70);
}
m = await caretMap();
check('6. 라인 끝 조합 커밋 — 커서가 조합 글자 뒤에 정착', m.dead !== true
  && m.off === taOffset + 1 && m.value?.includes('첫째줄가') === true,
  `off=${m.off} value=${JSON.stringify(m.value)}`);

// 7. focusNote → 호스트 프레임 선택(프레임선택 계약 — bug#3)
await makeDoc('alpha beta gamma', 160);
await page.evaluate(() => {
  const docEl = window.__probeDoc;
  const tf = docEl.querySelector('x-layout-text-frame');
  docEl.editManager.focusNote('fn-1', 0, tf);
});
await sleep(150);
{
  const sel = await page.evaluate(() => {
    const docEl = window.__probeDoc;
    const tf = docEl.querySelector('x-layout-text-frame');
    const parent = tf.parentElement;
    return {
      selected: docEl.editManager.selectedLayouts.map((e) => e.id),
      frameSelected: parent.hasAttribute('selected'),
      textFocused: parent.hasAttribute('text-focused'),
    };
  });
  check('7. focusNote → 호스트 프레임 선택(selected + text-focused)',
    sel.selected.length === 1 && sel.frameSelected && sel.textFocused, JSON.stringify(sel));
}

// 8. 각주 더블클릭 → 각주 단어 선택(본문 미선택 — bug#2)
m = await caretMap();
{
  const alphaMidX = (m.points[2].l + m.points[3].l) / 2;
  const alphaY = m.points[2].t + 1;
  await page.mouse.dblclick(m.scalePx.left + alphaMidX, m.scalePx.top + alphaY);
  await sleep(300);
  const after = await page.evaluate(() => {
    const docEl = window.__probeDoc;
    const manager = docEl.editManager;
    const bodySel = manager.selection ? manager.selection.normalized() : null;
    return {
      noteSel: manager.focusedNote?.selection ?? null,
      bodySel: bodySel ? { start: bodySel.start.textOffset, end: bodySel.end.textOffset } : null,
    };
  });
  check('8. 각주 더블클릭 → 각주 단어("alpha") 선택·본문 미선택',
    after.noteSel !== null && after.noteSel.start === 0 && after.noteSel.end === 5 && after.bodySel === null,
    JSON.stringify(after));
}

// 9. 라인 텍스트 뒤 빈공간 클릭 → 그 라인 끝(\n 슬롯)에 커서 (bug#1)
await makeDoc('짧은\n아주아주아주긴줄입니다', 160);
m = await caretMap();
{
  const line1Top = m.points[0].t;
  const line1LastCaret = m.points[2];
  const emptyX = line1LastCaret.l + 80;
  await clickFramePx(emptyX, line1Top + 1);
  m = await caretMap();
  check('9. 라인 텍스트 뒤 빈공간 클릭 → 그 라인 끝(\n 슬롯) 커서', m.off === 2, `off=${m.off}`);
}

// 10. 긴 래핑 라인 아래 짧은 라인 뒤 빈공간 클릭 → 그 라인 끝 (bug#1 — 인접 라인 빨려들기)
// 거리 공식이 수직(라인 판정)을 수평(글자 판정)보다 충분히 우선시키지 않으면, 짧은
// 라인 뒤 빈공간 클릭이 x가 가까운 인접 긴 라인의 glyph로 빨려 들어가 offset 0에 착지한다.
await makeDoc('가나다라마바사아자차카타파하'.repeat(5) + '\nㅁㄴㅇ\nㅁㄴㅇ', 40);
m = await caretMap();
{
  const firstLineLen = 70; // 14자 × 5
  const secondLineStart = firstLineLen + 1;
  const secondLineEnd = secondLineStart + 3; // \n 슬롯
  const secondLineTop = m.points[secondLineStart].t;
  const secondLineLastCaret = m.points[secondLineEnd];
  const emptyX = secondLineLastCaret.l + 40;
  await clickFramePx(emptyX, secondLineTop + 1);
  m = await caretMap();
  check('10. 긴 래핑 라인 아래 짧은 라인 뒤 빈공간 클릭 → 그 라인 끝 커서',
    m.off === secondLineEnd, `off=${m.off} expected=${secondLineEnd}`);
}

console.log(failures.length === 0 ? `\nALL PASS` : `\nFAILED: ${failures.join(', ')}`);
await browser.close();
if (server) server.kill();
process.exitCode = failures.length === 0 ? 0 : 1;
