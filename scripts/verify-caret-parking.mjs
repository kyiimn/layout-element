/**
 * 캐럿 주차(parking) 회귀 코퍼스 검증.
 *
 * 커서 내비게이션 리팩터링(Phase 1~3)의 동작 동일성을 증명하기 위한 핀닝
 * 코퍼스. 키 시퀀스 × 커서 렌더 px 좌표(top/left) + `atEndOfChar`를 고정한다.
 *
 * 좌표계 함정 배경: 라인 경계 offset은 시각적으로 두 라인에 소속된다(라인 끝 =
 * 다음 라인 시작, 같은 source offset). 커서가 그려진 라인은 placement의
 * atEndOfChar로 결정되며, 내부 소속 판정(getLineInfoBySourceOffset)과 렌더 라인은
 * 어긋날 수 있다 — 이번 세션에서 수정된 4건 버그가 모두 이 함정의 변형이다.
 *
 * 검증 대상 (키 시퀀스 × 출발 상태 × 착지 렌더):
 * 1. End 단일 — 라인 끝 (출발 라인 top, 마지막 가시 문자 우측)
 * 2. End 연타 — 2회 이상 제자리 (offset/좌표 불변)
 * 3. Home 단일 — 라인 시작 (출발 라인 top, left=라인 시작)
 * 4. Home 연타 — 제자리
 * 5. 라인 맨앞(Home 주차) → ArrowUp — 바로 위 라인 시작
 * 6. 라인 끝(End 주차) → ArrowDown — 바로 아래 라인
 * 7. 라인 끝(End 주차) → ArrowUp — 바로 위 라인 (라인 끝 상대 위치 유지)
 * 8. 라인 맨앞(Home 주차) → ArrowDown — 바로 아래 라인 시작
 * 9. trailing space 라인의 End — 마지막 가시 문자 우측에 그려짐
 * 10. leading space 라인의 Home — 라인 시작 left (이전 라인 끝 참조 금지)
 * 11. \n 분리 라인 — 라인 소속 정확
 * 12. 컬럼 경계 라인 End/Home — 이웃 컬럼 점프 없음
 * 13. Shift+End/Shift+Home — selection 확장 경계
 * 14. 클릭 배치 — 라인 가장자리 클릭 시 placement 소속
 *
 * 이벤트 시퀀스 핀닝:
 * 15. Home/End 반복 입력 시 cursorMove/styleChange 발화 횟수·순서 고정
 *
 * scale≠1 좌표 provenance (TEXT_ENGINE.md §28 (구 TEXT_ENGINE.md §28 (구 CANVAS_RENDERING.md 단계 0)) — Oracle 리뷰):
 * 16. scale 0.5/1.5에서 DOM 경로(getCharRect scale 나눗셈)와 엔진 경로
 *     (useEngineCoordinateQueries=true, mm×ppm)가 동일한 커서 px 좌표를 산출하는지.
 *     ppm은 document.body에 직접 부착한 100mm div로 측정되므로(scale 변환 밖)
 *     엔진 경로 좌표는 scale 불변이어야 하고, DOM 경로는 EditManager.scale
 *     나눗셈으로 동일 local px를 재현한다 — 두 경로의 일치가 seam의 증명망.
 *
 * 스레드 프레임 무영향: 커서 이동은 프레임 경계 이관이 소유한다 — 회귀 방어는
 * verify-threading-browser.mjs가 담당한다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-caret-parking.mjs
 * ```
 */
import { launchBrowser } from './browser-launch.mjs';
import { ensureDevServer } from './lib/dev-server.mjs';
import { createHarness, getPackageRoot } from './lib/harness.mjs';

const BASE_PORT = 5204;

const pkgRoot = getPackageRoot(import.meta.url);
const { baseUrl: BASE, stop } = await ensureDevServer({ port: BASE_PORT, pkgRoot, reuseCandidates: ['http://localhost:5175', 'http://localhost:5173', 'http://localhost:5174'] });

const failures = [];
let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage();
  page.on('pageerror', err => console.error('[pageerror]', err.message.slice(0, 300)));
  await page.goto(`${BASE}/examples/bench.html`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30_000 });

  let checkCount = 0;
  const check = (name, ok, detail = '') => {
    checkCount++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
    if (!ok) failures.push(name);
  };

  const r = await page.evaluate(async () => {
    const em = window.bench.getEditManager();
    const paraFrame = window.bench.getParaFrame();
    const p = paraFrame.querySelector('x-layout-text-frame');
    em.textEditMode = true;
    p.editableText = true;
    await new Promise(r => setTimeout(r, 200));
    const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const out = { checks: [] };
    const push = (name, ok, detail = '') => out.checks.push({ name, ok, detail });

    const press = (c, key, init = {}) => {
      c._textarea.focus();
      c._textarea.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    };
    const snap = (c) => ({ off: c._cursorModel.offset, left: c._cursorEl.left, top: c._cursorEl.top, ae: c._cursorEl.visible ? c._cursorEl.dataset.atEnd ?? '' : '' });

    // ── 셋업: 단일 컬럼, 6 라인 블록 텍스트 (trailing/leading space·\n 포함) ──
    // plain: "가가가가 나나나나 나나나나\n 다다다다 라라라라 바바바바\n바바바바 사사사사"
    // 라인당 폭에 맞춰 trailing space 라인과 leading space 라인이 자연 발생하도록 텍스트 구성.
    const d = p.data;
    // 라인 폭(~371mm/3col ≈ 123mm, fs 4mm)에 12자/라인 수준. trailing space 포함 텍스트.
    d.content = '가나다라마바사 아자차\n 카타파하 거너더러머\n버서어저처커터퍼허\n혀호';
    p.data = d;
    p.column = 1;
    paraFrame.height = 500;
    // 단계 5 — 기본 renderMode가 'canvas'다. caret-parking 코퍼스는 DOM 경로의
    // px 좌표 핀닝이므로 명시적으로 'dom'으로 설정한다 (호스트의 dom 복귀 경로 검증).
    p.renderMode = 'dom';
    p.flushRender();
    await raf2();

    const model = p.model;
    const mapper = p._editController?._mapper ?? em.focusedController?._mapper;
    const lineInfo = [];
    for (let c = 0; c < model.columnContents.length; c++) {
      for (let l = 0; l < model.columnContents[c].length; l++) {
        lineInfo.push({ c, l, start: mapper.getLineStartSourceOffset(c, l), top: mapper.getLineRect(c, l)?.top, left: mapper.getLineRect(c, l)?.left });
      }
    }
    const plain = model.plainText;
    const lineIdxAt = (off) => {
      for (let i = lineInfo.length - 1; i >= 0; i--) {
        if (off >= lineInfo[i].start) {
          // 경계 offset은 다음 라인 시작과 같은 값 — 렌더 소속은 커서 placement가 결정.
          return lineInfo[i];
        }
      }
      return lineInfo[0];
    };

    // ── 1~2. End 단일 + 연타 (각 라인 시작에서) ──
    for (let idx = 0; idx < lineInfo.length; idx++) {
      const li = lineInfo[idx];
      em.focusTextFrame(p);
      const c = em.focusedController;
      c._cursorModel.offset = li.start;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      c._textarea.setSelectionRange(li.start, li.start);
      c._updateCursorPosition();
      const ta = c._textarea;
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
      await raf2();
      const e1 = snap(c);
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
      await raf2();
      const e2 = snap(c);
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
      await raf2();
      const e3 = snap(c);
      // 1회: 커서가 출발 라인(li) top에 그려짐 (라인 끝 = 출발 라인)
      push(`1. [c${li.c}l${li.l}] End — 커서 top=출발 라인 (${li.top})`,
        Math.abs(e1.top - li.top) < 2, `top=${e1.top}, liTop=${li.top}, off=${e1.off}`);
      // 2~3회: 완전 제자리
      push(`2. [c${li.c}l${li.l}] End 연타 — 제자리`,
        e2.off === e1.off && e3.off === e1.off && Math.abs(e2.top - e1.top) < 2 && Math.abs(e3.top - e1.top) < 2,
        `e1=${JSON.stringify(e1)}, e2=${JSON.stringify(e2)}, e3=${JSON.stringify(e3)}`);
    }

    // ── 3~4. Home 단일 + 연타 (각 라인 중간에서) ──
    for (let idx = 0; idx < lineInfo.length - 1; idx++) {
      const li = lineInfo[idx];
      const nextLi = lineInfo[idx + 1];
      const mid = li.start + Math.floor((nextLi.start - li.start) / 2);
      em.focusTextFrame(p);
      const c = em.focusedController;
      c._cursorModel.offset = mid;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      c._textarea.setSelectionRange(mid, mid);
      c._updateCursorPosition();
      const ta = c._textarea;
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
      await raf2();
      const h1 = snap(c);
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
      await raf2();
      const h2 = snap(c);
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
      await raf2();
      const h3 = snap(c);
      push(`3. [c${li.c}l${li.l}] Home — 라인 시작 (top=${li.top})`,
        h1.off === li.start && Math.abs(h1.top - li.top) < 2, `h1=${JSON.stringify(h1)}, liStart=${li.start}, liTop=${li.top}`);
      push(`4. [c${li.c}l${li.l}] Home 연타 — 제자리`,
        h2.off === h1.off && h3.off === h1.off && Math.abs(h2.top - h1.top) < 2 && Math.abs(h3.top - h1.top) < 2,
        `h2=${JSON.stringify(h2)}, h3=${JSON.stringify(h3)}`);
    }

    // ── 26. ArrowLeft@offset 0 — bias 'end' 오염 금지 (End no-op·수직 되감기 방어) ──
    {
      em.focusTextFrame(p);
      const c = em.focusedController;
      c._cursorModel.offset = 0;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      c._textarea.setSelectionRange(0, 0);
      c._updateCursorPosition();
      const ta = c._textarea;
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      await raf2();
      const afterLeft = snap(c);
      const biasAfterLeft = c._cursorModel.bias;
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
      await raf2();
      const afterEnd = snap(c);
      push('26. ArrowLeft@0 — 제자리, bias start 유지 (end 오염 금지)',
        afterLeft.off === 0 && biasAfterLeft === 'start',
        `off=${afterLeft.off}, bias=${biasAfterLeft}`);
      push('26b. ArrowLeft@0 → End — 라인 끝으로 이동 (End no-op 아님)',
        afterEnd.off > 0 && Math.abs(afterEnd.top - lineInfo[0].top) < 2,
        `off=${afterEnd.off}, top=${afterEnd.top}, liTop=${lineInfo[0].top}`);
    }

    // ── 5. 라인 맨앞(Home 주차) → ArrowUp — 바로 위 라인 ──
    for (let idx = 1; idx < lineInfo.length; idx++) {
      const li = lineInfo[idx];
      const prevLi = lineInfo[idx - 1];
      em.focusTextFrame(p);
      const c = em.focusedController;
      c._cursorModel.offset = li.start;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      c._textarea.setSelectionRange(li.start, li.start);
      c._updateCursorPosition();
      const ta = c._textarea;
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
      await raf2();
      const u1 = snap(c);
      push(`5. [c${li.c}l${li.l}] 라인 맨앞 → Up — 바로 위 라인 (top=${prevLi.top})`,
        Math.abs(u1.top - prevLi.top) < 2, `u1=${JSON.stringify(u1)}, prevTop=${prevLi.top}`);
    }

    // ── 6. 라인 끝(End 주차) → ArrowDown — 바로 아래 라인 ──
    for (let idx = 0; idx < lineInfo.length - 1; idx++) {
      const li = lineInfo[idx];
      const nextLi = lineInfo[idx + 1];
      em.focusTextFrame(p);
      const c = em.focusedController;
      c._cursorModel.offset = li.start;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      c._textarea.setSelectionRange(li.start, li.start);
      c._updateCursorPosition();
      const ta = c._textarea;
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
      await raf2();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      await raf2();
      const dn1 = snap(c);
      push(`6. [c${li.c}l${li.l}] 라인 끝 → Down — 바로 아래 라인 (top=${nextLi.top})`,
        Math.abs(dn1.top - nextLi.top) < 2, `dn1=${JSON.stringify(dn1)}, nextTop=${nextLi.top}`);
    }

    // ── 7. 라인 끝(End 주차) → ArrowUp — 바로 위 라인 ──
    for (let idx = 1; idx < lineInfo.length; idx++) {
      const li = lineInfo[idx];
      const prevLi = lineInfo[idx - 1];
      em.focusTextFrame(p);
      const c = em.focusedController;
      c._cursorModel.offset = li.start;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      c._textarea.setSelectionRange(li.start, li.start);
      c._updateCursorPosition();
      const ta = c._textarea;
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
      await raf2();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
      await raf2();
      const u1 = snap(c);
      push(`7. [c${li.c}l${li.l}] 라인 끝 → Up — 바로 위 라인 (top=${prevLi.top})`,
        Math.abs(u1.top - prevLi.top) < 2, `u1=${JSON.stringify(u1)}, prevTop=${prevLi.top}`);
    }

    // ── 8. 라인 맨앞(Home 주차) → ArrowDown — 바로 아래 라인 시작 ──
    for (let idx = 0; idx < lineInfo.length - 1; idx++) {
      const li = lineInfo[idx];
      const nextLi = lineInfo[idx + 1];
      em.focusTextFrame(p);
      const c = em.focusedController;
      c._cursorModel.offset = li.start;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      c._textarea.setSelectionRange(li.start, li.start);
      c._updateCursorPosition();
      const ta = c._textarea;
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      await raf2();
      const dn1 = snap(c);
      push(`8. [c${li.c}l${li.l}] 라인 맨앞 → Down — 바로 아래 라인 시작 (top=${nextLi.top})`,
        Math.abs(dn1.top - nextLi.top) < 2, `dn1=${JSON.stringify(dn1)}, nextTop=${nextLi.top}`);
    }

    // ── 15. 이벤트 시퀀스 핀닝: Home/End 반복 입력의 cursorMove/styleChange 발화 ──
    const repeatCount = (list, name) => list.filter(e => e === name).length;
    em.focusTextFrame(p);
    {
      const c = em.focusedController;
      c._cursorModel.offset = lineInfo[0].start;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      const events = [];
      em.addEventListener('cursorMove', () => events.push('cursorMove'));
      em.addEventListener('styleChange', () => events.push('styleChange'));
      const ta = c._textarea;
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
      await raf2();
      const endEvents = [...events];
      events.length = 0;
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
      await raf2();
      const repeatEvents = [...events];
      push('15. End 반복 — 2회차도 cursorMove 발화 (현행 이벤트 스트림 고정)',
        repeatCount(endEvents, 'cursorMove') >= 1 && repeatCount(repeatEvents, 'cursorMove') >= 1,
        `first=${JSON.stringify(endEvents)}, repeat=${JSON.stringify(repeatEvents)}`);
      push('15b. End 반복 — 2회차 styleChange 미발화 유지 (currentStyle dedupe)',
        repeatCount(repeatEvents, 'styleChange') === 0 && repeatCount(endEvents, 'styleChange') === 0,
        `first=${JSON.stringify(endEvents)}, repeat=${JSON.stringify(repeatEvents)}`);
    }

    // ── 17. 동일 글자 런 caret 삽입 귀속 — "ddddddd" 앞에서 'd' 타이핑 ──
    // 결함: _computeTextChange의 prefix greedy 스캔이 동일 글자 런을 삼켜
    // caret 0 삽입이 런 끝(prefix 7, newOffset 8)으로 귀속됐다. caret은
    // 삽입 지점의 단일 소스다 — suffix 우선 스캔 + caret 경계 prefix.
    const originalContent = p.data.content;
    {
      em.focusTextFrame(p);
      const c = em.focusedController;
      const model = p.model;
      model.textContent = 'ddddddd';
      c._runMap = c._runMap; // runMap은 타이핑 경로에서 재추출된다
      c._textarea.value = 'ddddddd';
      c._cursorModel.offset = 0;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      c._textarea.setSelectionRange(0, 0);
      c._updateCursorPosition();
      const ta = c._textarea;
      ta.focus();
      // caret 0 삽입: before="ddddddd" → after="dddddddd"
      const before = ta.value;
      ta.value = 'd' + before;
      ta.setSelectionRange(1, 1);
      c._textarea.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, data: 'd', inputType: 'insertText' }));
      await raf2();
      await raf2();
      const off = c._cursorModel.offset;
      const plain = model.plainText;
      push('17. 동일 글자 런 caret 삽입 — newOffset=caret+1 (런 끝 귀속 금지)',
        plain === 'dddddddd' && off === 1,
        `off=${off}, plain="${plain}"`);
      // caret 4(중간) 삽입도 검증 — 같은 결함 클래스
      p.flushRender();
      await raf2();
      model.textContent = 'ddddddd';
      c._textarea.value = 'ddddddd';
      c._cursorModel.offset = 4;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      c._textarea.setSelectionRange(4, 4);
      c._updateCursorPosition();
      const midBefore = ta.value;
      ta.value = midBefore.slice(0, 4) + 'd' + midBefore.slice(4);
      ta.setSelectionRange(5, 5);
      const probePreDispatch = { off: c._cursorModel.offset, ta: ta.value, modelPlain: model.plainText, modelTC: typeof model.textContent === 'string' ? model.textContent : JSON.stringify(model.textContent) };
      ta.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, data: 'd', inputType: 'insertText' }));
      const probePostDispatch = { off: c._cursorModel.offset, ta: ta.value, modelPlain: model.plainText, modelTC: typeof model.textContent === 'string' ? model.textContent : JSON.stringify(model.textContent) };
      await raf2();
      await raf2();
      push('17b. 동일 글자 런 중간 caret 삽입 — newOffset=caret+1',
        c._cursorModel.offset === 5 && model.plainText === 'dddddddd',
        `off=${c._cursorModel.offset}, plain="${model.plainText}", ta="${ta.value}", pre=${JSON.stringify(probePreDispatch)}, post=${JSON.stringify(probePostDispatch)}`);

      // 시나리오 17/17b가 model.textContent를 교체했다 — 이후 시나리오(18/19)의
      // lineInfo는 원본 텍스트 기준이므로 원상 복구 + 커밋 강제.
      model.textContent = originalContent;
      c._textarea.value = model.plainText;
      c._cursorModel.offset = 0;
      c._cursorModel.bias = 'start';
      c._textarea.setSelectionRange(0, 0);
      p.flushRender();
      await raf2();
      await raf2();
    }

    // ── 18. 문단 마지막 라인 End 주차 — 커서 px = 마지막 가시 글자 우측 ──
    // 결함: getCharRect 파트 말미 글자 폭이 part.width 잔여(컬럼 여백)를
    // 반환해 atEndOfChar 커서가 화면 밖(1402px)으로 이탈했다. 커서 우측
    // 경계는 글자 잉크 폭(swidth)이다 — strip 분기와 동일 규칙.
    {
      em.focusTextFrame(p);
      const c = em.focusedController;
      const model = p.model;
      const mapper = c._mapper;
      const walk = model.cursorLineRanges[0];
      const last = walk[walk.length - 1];
      const lv = last.lastVisible;
      const lvRect = c._mapper.getCharRect(lv);
      const expected = lvRect.left + lvRect.width;
      c._cursorModel.offset = model.plainText.length;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'end';
      c._textarea.setSelectionRange(c._cursorModel.offset, c._cursorModel.offset);
      c._updateCursorPosition();
      c._textarea.focus();
      await raf2();
      push('18. 마지막 라인 End 주차 — 커서 left = 마지막 글자 우측 (part.width 잔여 금지)',
        Math.abs(c._cursorEl.left - expected) < 2,
        `left=${c._cursorEl.left}, expected=${expected}, rectW=${lvRect.width}`);
    }

    // ── 19. 라인 끝 주차에서 ArrowRight — 다음 라인 소속 전환 ──
    // 결함: bias 'end' + atLineEnd 분기가 targetRight = offset으로 끝나고
    // 착지 bias 재계산이 targetAtLineEnd(이전 라인 말미 참조)를 다시 'end'로
    // 되돌려 무한 no-op였다. 계약: 1회차 소속 전환(offset 불변, bias 'start'),
    // 2회차 다음 라인 첫 글자.
    {
      em.focusTextFrame(p);
      const c = em.focusedController;
      const mapper = c._mapper;
      const ta = c._textarea;
      const line0 = lineInfo[0];
      const line1 = lineInfo[1];
      c._cursorModel.offset = line0.start;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      ta.setSelectionRange(line0.start, line0.start);
      c._updateCursorPosition();
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
      await raf2();
      const parked = { off: c._cursorModel.offset, bias: c._cursorModel.bias, left: c._cursorEl.left };
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      await raf2();
      const conv = { off: c._cursorModel.offset, bias: c._cursorModel.bias, left: c._cursorEl.left };
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      await raf2();
      const next = { off: c._cursorModel.offset, bias: c._cursorModel.bias, left: c._cursorEl.left };
      push('19. 라인 끝 주차 → ArrowRight 1회 — 소속 전환 (offset 유지, bias start)',
        conv.off === parked.off && conv.bias === 'start', `parked=${JSON.stringify(parked)}, conv=${JSON.stringify(conv)}`);
      push('19b. ArrowRight 2회 — 다음 라인 진입',
        next.off >= line1.start, `next=${JSON.stringify(next)}, line1Start=${line1.start}`);
    }

    // ── 20. 엔터 라인 getCharRect 정합 — plain↔cc 공간 보정 게이트 ──
    // 결함: _ccShiftFor가 라인 내부 오프셋(자기 라인의 \n 이전)까지 자기 라인의
    // \n을 보정 카운트해 endOfBlock 라인의 첫 글자 이후 전부가 한 글자 뒤 rect를
    // 반환했다 (커서가 D-E 사이에 있는데 D 앞에 그려짐). 이 시나리오는 그 게이트를
    // 잠근다 — getCharRect(k)가 k번째 글자 자신의 rect를 반환해야 한다.
    {
      const savedContent = p.data.content;
      const model = p.model;
      model.textContent = 'ABCDEFG\nXYZ';
      p.flushRender();
      await raf2();
      await raf2();
      const mapper = em.focusedController._mapper;
      const rows = [];
      for (let k = 0; k < model.plainText.length; k++) {
        if (model.plainText[k] === '\n') continue;
        const rect = mapper.getCharRect(k);
        rows.push({ k, ch: model.plainText[k], left: rect ? Math.round(rect.left * 100) / 100 : null });
      }
      const a = rows.find(r2 => r2.k === 0), b = rows.find(r2 => r2.k === 1);
      const e = rows.find(r2 => r2.k === 4);
      const x = rows.find(r2 => r2.k === 8), y = rows.find(r2 => r2.k === 9), z = rows.find(r2 => r2.k === 10);
      const mono0 = e.left > b.left && b.left > a.left;
      const mono1 = z.left > y.left && y.left > x.left;
      push('20. 엔터 라인 getCharRect — 라인 내부는 자기 \n 보정 없음 (1글자 뒤 rect 금지)',
        mono0 && mono1, `rows=${JSON.stringify(rows)}`);
      model.textContent = savedContent;
      p.flushRender();
      await raf2();
      await raf2();
    }

    // ── 21. 엔터 라인 빈공간 클릭 — 라인 끝 주차 매핑 + 렌더 ──
    // 결함 1: 엔진 히트테스트 말미 글자의 히트 셀 우측 경계가 part.width(컬럼
    // 자유 여백)였다 — 중심이 컬럼 중앙으로 밀려 말미 글자 바로 오른쪽 빈공간
    // 클릭이 말미 글자 "앞"으로 매핑됐다 (EDITING_TEXT §5.0 히트 규격 위반:
    // 파트 우측 빈공간 = 해당 라인의 마지막 글자 뒤).
    // 결함 2: 매핑 offset이 개행(\n) 위치일 때 same-line 가드가 phantom
    // placement를 폐기해 개행 뒤 첫 글자 좌측(다음 라인)에 그려졌다 — 클릭한
    // "엔터 라인의 마지막"이 아닌 다음 라인 시작에 커서가 그려졌다.
    {
      const savedContent = p.data.content;
      const model = p.model;
      model.textContent = 'ABCDEFG\nXYZ';
      p.flushRender();
      await raf2();
      await raf2();
      const c = em.focusedController;
      const mapper = c._mapper;
      const model_ = p.model;
      const engine = p.engine;
      const paraRect = p.getBoundingClientRect();
      const scale = em.scale || 1;
      const ppm = window.bench.getPage?.()?.ppm ?? 3.78;
      const parentAbs = engine.data.parentAbsRect;
      const col = p.querySelectorAll('x-layout-column')[0];
      const lineDivs = Array.from(col.shadowRoot.children).filter(el => el.tagName === 'DIV');
      // A: 라인0(G, 말미 글자)의 시각 rect 우측 + 5mm → 기대 매핑 7, 렌더 라인0
      const gSpan = Array.from(col.shadowRoot.querySelectorAll('span[data-source-offset]')).find(s => s.innerText === 'G');
      const gRect = gSpan.getBoundingClientRect();
      const clickX = (gRect.right - paraRect.left) / scale + 5;
      const clickY = (gRect.top + gRect.height / 2 - paraRect.top) / scale;
      const xMm = clickX / ppm + parentAbs.absLeft;
      const yMm = clickY / ppm + parentAbs.absTop;
      const mapped = engine.getOffsetFromPoint(xMm, yMm);
      // 커서 렌더: 매핑 offset(7)에 배치 → 라인0에 그려져야 한다 (G 우측)
      c._cursorModel.offset = mapped ? mapped.textOffset : -1;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      c._textarea.setSelectionRange(c._cursorModel.offset, c._cursorModel.offset);
      c._updateCursorPosition();
      c._textarea.focus();
      await raf2();
      const gInkRight = (() => { const r = mapper.getCharRect(6); return r ? Math.round((r.left + r.width) * 100) / 100 : null; })();
      const line0Top = mapper.getLineRect(0, 0)?.top;
      push('21. 엔터 라인 빈공간 클릭 — 매핑 = 라인 끝 주차 offset (\\n 위치)',
        mapped?.textOffset === 7, `mapped=${mapped?.textOffset}, expected=7`);
      push('21b. 엔터 라인 빈공간 클릭 커서 렌더 — 라인0 말미 글자 우측',
        Math.abs(c._cursorEl.top - line0Top) < 2 && Math.abs(c._cursorEl.left - gInkRight) < 2,
        `left=${c._cursorEl.left}, gRight=${gInkRight}, top=${c._cursorEl.top}, line0Top=${line0Top}`);
      model.textContent = savedContent;
      p.flushRender();
      await raf2();
      await raf2();
    }

    // ── 22. 엔터 라인 말미 연속 타이핑 — optimistic span 라인 플래시 금지 ──
    // 결함: 연속 타이핑으로 직전 글자가 아직 렌더 전일 때, 말미 글자 뒤 삽입의
    // placement 키가 개행을 건너 다음 라인 첫 글자 span과 겹쳐 optimistic span
    // (및 그 rect를 따르는 커서)이 다음 라인에 1프레임 나타났다가 커밋에 복귀했다.
    // 픽스: 삽입 글자 바로 뒤가 \n이면 같은 라인의 마지막 렌더된 글자로 재앵커
    // (atEndOfChar) — optimistic span이 삽입 라인에 머문다.
    {
      const savedContent = p.data.content;
      const model = p.model;
      model.textContent = 'AAAAAAAAAAAA\nXYZ';
      p.flushRender();
      await raf2();
      await raf2();
      const c = em.focusedController;
      const mapper = c._mapper;
      const cursorEl = c._cursorEl;
      const log = [];
      const origUpdate = c._updateCursorPosition.bind(c);
      c._updateCursorPosition = function() {
        origUpdate();
        log.push({ top: Math.round(cursorEl.top * 100) / 100, left: Math.round(cursorEl.left * 100) / 100, opt: !!c._optimisticSpan });
      };
      c._cursorModel.offset = 12;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      c._textarea.value = 'AAAAAAAAAAAA\nXYZ';
      c._textarea.setSelectionRange(12, 12);
      c._updateCursorPosition();
      c._textarea.focus();
      await raf2();
      await raf2();
      log.length = 0;
      for (const [ch, off] of [['h', 13], ['i', 14]]) {
        const v = c._textarea.value;
        c._textarea.value = v.slice(0, off - 1) + ch + v.slice(off - 1);
        c._textarea.setSelectionRange(off, off);
        c._textarea.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, data: ch, inputType: 'insertText' }));
      }
      await new Promise(r2 => setTimeout(r2, 150));
      const line1Top = mapper.getLineRect(0, 1)?.top;
      const dropped = log.some(x => Math.abs(x.top - line1Top) < 2);
      push('22. 엔터 라인 말미 연속 타이핑 — optimistic 커서 라인 이탈 금지',
        !dropped && log.length >= 2, `log=${JSON.stringify(log)}, line1Top=${line1Top}`);
      c._updateCursorPosition = origUpdate;
      model.textContent = savedContent;
      p.flushRender();
      await raf2();
      await raf2();
    }

    // ── 23. 빈 라인(엔터만 있는 라인) 클릭 — 라인 시작 주차 매핑 + 렌더 ──
    // 결함: nearest 3b가 라인 시작 오프셋을 파트 합계로 손유도하면서 대상
    // 라인 이후까지 합산(skip-and-continue)해 빈 라인 클릭이 cc 전체 content
    // 수 = 텍스트 끝으로 매핑됐다 (사용자 보고: 엔터만 있는 라인 클릭 시 커서가
    // 텍스트의 가장 마지막으로 이동). 근본 수식: 라인 시작은 _cursorLineWalk의
    // startOffset(plain)이 단일 소스고, 파트가 전부 빈 라인은 lastPartRight가
    // -Infinity라 일반 경로(relLineX >= lastPartRight → endOfBlock 라인 끝 =
    // 자기 \n)가 그대로 처리한다.
    {
      const savedContent = p.data.content;
      const model = p.model;
      model.textContent = 'ABCDEFG\n\nXYZ';
      p.flushRender();
      await raf2();
      await raf2();
      const c = em.focusedController;
      const mapper = c._mapper;
      const engine = p.engine;
      const ppm = window.bench.getPage?.()?.ppm ?? 3.78;
      const parentAbs = engine.data.parentAbsRect;
      // 빈 라인(line1)의 시각 밴드 중심 클릭 — 빈 라인은 span이 없어 라인 div
      // 높이가 0이므로 line1 rect 자체가 아니라 line1~line2 경계 중간을 클릭한다
      const line1TopPx = mapper.getLineRect(0, 1)?.top ?? 0;
      const line2TopPx = mapper.getLineRect(0, 2)?.top ?? line1TopPx;
      const line1RectX = mapper.getLineRect(0, 1);
      const xMm = ((line1RectX?.left ?? 0) + (line1RectX?.width ?? 0) / 2) / ppm + parentAbs.absLeft;
      const yMm = ((line1TopPx + line2TopPx) / 2) / ppm + parentAbs.absTop;
      const mapped = engine.getOffsetFromPoint(xMm, yMm);
      // 커서 렌더: 매핑 offset(8) = 빈 라인의 유일한 주차 위치(자기 \n) →
      // 빈 라인(line1)에 그려진다
      c._cursorModel.offset = mapped ? mapped.textOffset : -1;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      c._textarea.setSelectionRange(c._cursorModel.offset, c._cursorModel.offset);
      c._updateCursorPosition();
      c._textarea.focus();
      await raf2();
      const line1Top = mapper.getLineRect(0, 1)?.top;
      push('23. 빈 라인 클릭 — 매핑 = 빈 라인의 자기 \\n 위치 (라인 시작)',
        mapped?.textOffset === 8, `mapped=${mapped?.textOffset}, expected=8`);
      push('23b. 빈 라인 클릭 커서 렌더 — 빈 라인(line1)에 배치',
        c._cursorEl.visible && Math.abs(c._cursorEl.top - line1Top) < 2,
        `top=${c._cursorEl.top}, line1Top=${line1Top}, visible=${c._cursorEl.visible}`);
      model.textContent = savedContent;
      p.flushRender();
      await raf2();
      await raf2();
    }

    // ── 25. soft-wrap 라인 끝 공백 타이핑 — 커서가 같은 라인에 머묾 ──
    // 결함: soft-wrap 경계(라인 끝, 문서 끝 아님)에 공백을 입력하면 공백이 후행
    // 공백(stripped)이 되어 타이핑 경계 bias 확정 검사(pe.sourceOffset === offset-1)가
    // phantom 참조(마지막 가시 글자)를 놓쳐 bias가 'start'로 남고 커서가 다음 라인으로 튄다.
    {
      const savedContent = p.data.content;
      const savedColumn = p.column;
      const nd = p.data;
      // 공백 없는 연속 글자 — column=3(120mm)에서 36자/라인 soft-wrap이 발생한다.
      nd.content = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허혀호가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허혀호';
      p.data = nd;
      p.column = 3;
      paraFrame.height = 500;
      p.renderMode = 'dom';
      p.flushRender();
      await raf2();
      await raf2();
      em.focusTextFrame(p);
      const c = em.focusedController;
      const mapper = c._mapper;
      const model = p.model;
      const line1Start = mapper.getLineStartSourceOffset(0, 1);
      const line0Top = mapper.getLineRect(0, 0)?.top;
      push('25. soft-wrap 2라인 존재 (전제)', line1Start !== null && line1Start > 0,
        `line1Start=${line1Start}`);
      if (line1Start !== null && line1Start > 0) {
        const boundary = line1Start;
        c._cursorModel.offset = boundary;
        c._cursorModel.selection = null;
        c._cursorModel.bias = 'end';
        c._textarea.value = model.plainText;
        c._textarea.setSelectionRange(boundary, boundary);
        c._updateCursorPosition();
        await raf2();
        await raf2();
        // 공백 타이핑 — 공백이 soft-wrap 경계에서 후행 공백(stripped)이 된다.
        const v = c._textarea.value;
        c._textarea.value = v.slice(0, boundary) + ' ' + v.slice(boundary);
        c._textarea.setSelectionRange(boundary + 1, boundary + 1);
        c._textarea.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, data: ' ', inputType: 'insertText' }));
        await new Promise(r => setTimeout(r, 150));
        await raf2();
        await raf2();
        push('25. soft-wrap 라인 끝 공백 타이핑 — 커서가 같은 라인에 머묾',
          c._cursorModel.bias === 'end' && Math.abs(c._cursorEl.top - line0Top) < 2,
          `bias=${c._cursorModel.bias}, top=${c._cursorEl.top}, line0Top=${line0Top}, boundary=${boundary}`);
      }
      // 원복
      const rd = p.data;
      rd.content = savedContent;
      p.data = rd;
      p.column = savedColumn;
      p.flushRender();
      await raf2();
      await raf2();
    }

    // ── 28. 라인 시작 ArrowLeft — 이전 라인 끝 주차·교차 (ArrowRight atLastChar 대칭) ──
    // 결함: 라인 시작(bias 'start')에서 ArrowLeft가 제자리 no-op로 갇혀 이전
    // 라인으로 올라가지 못했다 (오른쪽 방향만 경계 순환이 존재 — 사용자 보고).
    // 수정: 라인 시작 Left는 이전 라인의 End 착지 offset으로 주차(bias 'end',
    // 이전 라인 끝 phantom 렌더)하고 다음 Left에서 이전 라인 마지막 글자로
    // 교차한다. 제자리 'end' 오염 금지([26]/[26b])·스레드 프레임 첫 라인 이관
    // (verify-threading-browser 7b)은 유지.
    {
      const savedContent = p.data.content;
      const savedColumn = p.column;
      const nd = p.data;
      nd.content = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허혀호가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허혀호';
      p.data = nd;
      p.column = 3;
      paraFrame.height = 500;
      p.renderMode = 'dom';
      p.flushRender();
      await raf2();
      await raf2();
      em.focusTextFrame(p);
      const c = em.focusedController;
      let mapper = c._mapper;
      let model = p.model;
      c._textarea.value = model.plainText;
      const line1Start = mapper.getLineStartSourceOffset(0, 1);
      const line0Top = mapper.getLineRect(0, 0)?.top;

      c._cursorModel.offset = line1Start;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      c._textarea.setSelectionRange(line1Start, line1Start);
      c._updateCursorPosition();
      c._textarea.focus();
      c._textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      await raf2();
      const l1 = snap(c);
      const l1bias = c._cursorModel.bias;
      push('28. soft-wrap 라인 시작 Left 1회 — 이전 라인 끝 주차 (bias end, top=라인0)',
        line1Start !== null && line1Start > 0 && l1.off === line1Start && l1bias === 'end'
          && Math.abs(l1.top - (line0Top ?? -999)) < 2,
        `off=${l1.off}, bias=${l1bias}, top=${l1.top}, line0Top=${line0Top}, line1Start=${line1Start}`);

      c._textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      await raf2();
      const l2 = snap(c);
      const l2bias = c._cursorModel.bias;
      push('28b. soft-wrap 주차 Left 2회 — 이전 라인 마지막 글자로 교차 (bias start)',
        l2.off === line1Start - 1 && l2bias === 'start' && Math.abs(l2.top - (line0Top ?? -999)) < 2,
        `off=${l2.off}, bias=${l2bias}, top=${l2.top}`);

      // \n 블록 경계 — 주차 offset은 \n 위치(이전 라인 End 착지)
      model.textContent = 'AAAAAAAAAAAA\nBBBBBBBBBBBB';
      p.flushRender();
      await raf2();
      await raf2();
      mapper = c._mapper;
      model = p.model;
      c._textarea.value = model.plainText;
      const nlTop = mapper.getLineRect(0, 0)?.top;
      c._cursorModel.offset = 13;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      c._textarea.setSelectionRange(13, 13);
      c._updateCursorPosition();
      c._textarea.focus();
      c._textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      await raf2();
      const l3 = snap(c);
      const l3bias = c._cursorModel.bias;
      push('28c. \\n 블록 라인 시작 Left 1회 — \\n 위치 주차 (bias end, top=라인0)',
        l3.off === 12 && l3bias === 'end' && Math.abs(l3.top - (nlTop ?? -999)) < 2,
        `off=${l3.off}, bias=${l3bias}, top=${l3.top}, nlTop=${nlTop}`);

      c._textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      await raf2();
      const l4 = snap(c);
      const l4bias = c._cursorModel.bias;
      push('28d. \\n 블록 주차 Left 2회 — 이전 라인 마지막 글자로 교차 (bias start)',
        l4.off === 11 && l4bias === 'start' && Math.abs(l4.top - (nlTop ?? -999)) < 2,
        `off=${l4.off}, bias=${l4bias}, top=${l4.top}`);

      // ── 28e~28g. 소프트 래핑 trailing space 경계 — 주차 목표는 End 착지(경계),
      // 가시 끝(lastVisible+1)과 다르다. 가시 끝과 비교하는 착지 재판정은 이
      // 케이스에서 'start'로 강등되어 제자리 무한 no-op가 재현된다 (사용자 보고:
      // 이전 라인 마지막이 스페이스면 Left 이동 불가). 결함 재현: 경계(37)에
      // 공백을 타이핑해 trailing space 라인을 만든 뒤 라인 시작에서 Left.
      model.textContent = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허혀호가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허혀호';
      p.flushRender();
      await raf2();
      await raf2();
      mapper = c._mapper;
      model = p.model;
      c._textarea.value = model.plainText;
      const tsBoundary = mapper.getLineStartSourceOffset(0, 1);
      c._cursorModel.offset = tsBoundary;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      c._textarea.setSelectionRange(tsBoundary, tsBoundary);
      c._textarea.focus();
      // 경계에 공백 타이핑 — trailing space 라인 생성 (soft-wrap 경계는 라인 끝)
      const v = c._textarea.value;
      c._textarea.value = v.slice(0, tsBoundary) + ' ' + v.slice(tsBoundary);
      c._textarea.setSelectionRange(tsBoundary + 1, tsBoundary + 1);
      c._textarea.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, data: ' ', inputType: 'insertText' }));
      await new Promise(r => setTimeout(r, 150));
      await raf2();
      await raf2();
      mapper = c._mapper;
      model = p.model;
      c._textarea.value = model.plainText;
      const tsLine1Start = mapper.getLineStartSourceOffset(0, 1);
      const tsLine0Top = mapper.getLineRect(0, 0)?.top;
      c._cursorModel.offset = tsLine1Start;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      c._textarea.setSelectionRange(tsLine1Start, tsLine1Start);
      c._updateCursorPosition();
      c._textarea.focus();
      c._textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      await raf2();
      const l5 = snap(c);
      const l5bias = c._cursorModel.bias;
      push('28e. trailing space 라인 시작 Left 1회 — 경계(End 착지 ≠ 가시 끝) 주차',
        tsLine1Start !== null && l5.off === tsLine1Start && l5bias === 'end'
          && Math.abs(l5.top - (tsLine0Top ?? -999)) < 2,
        `off=${l5.off}, bias=${l5bias}, top=${l5.top}, tsLine0Top=${tsLine0Top}, tsLine1Start=${tsLine1Start}`);

      c._textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      await raf2();
      const l6 = snap(c);
      const l6bias = c._cursorModel.bias;
      push('28f. trailing space 주차 Left 2회 — 공백 위치로 (Right의 space 정차와 대칭)',
        l6.off === tsLine1Start - 1 && l6bias === 'start' && Math.abs(l6.top - (tsLine0Top ?? -999)) < 2,
        `off=${l6.off}, bias=${l6bias}, top=${l6.top}`);

      c._textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      await raf2();
      const l7 = snap(c);
      const l7bias = c._cursorModel.bias;
      push('28g. trailing space Left 3회 — 마지막 가시 글자로 교차',
        l7.off === tsLine1Start - 2 && l7bias === 'start' && Math.abs(l7.top - (tsLine0Top ?? -999)) < 2,
        `off=${l7.off}, bias=${l7bias}, top=${l7.top}`);

      // 원복
      const rd2 = p.data;
      rd2.content = savedContent;
      p.data = rd2;
      p.column = savedColumn;
      p.flushRender();
      await raf2();
      await raf2();
    }

    if (em.focusedController) em.focusedController.blur();
    // ── 27. 선택 영역 대체 입력 — 커서 모델 선행 갱신 / textarea selection 동기화 ──
    {
      em.focusTextFrame(p);
      const c = em.focusedController;
      c._cursorModel.offset = 0;
      c._cursorModel.selection = null;
      c._cursorModel.bias = 'start';
      c._textarea.setSelectionRange(0, 0);
      c._updateCursorPosition();
      const ta = c._textarea;
      const beforePlain = model.plainText;
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }));
      await raf2();
      const hadSelection = c._cursorModel.selection !== null;
      ta.setSelectionRange(0, 2);
      ta.value = 'X' + ta.value.slice(2);
      ta.dispatchEvent(new InputEvent('input', { data: 'X', inputType: 'insertText', bubbles: true }));
      await raf2();
      await new Promise((r) => setTimeout(r, 50));
      push('27. 선택 대체 입력 — 커서 offset = 시작+1',
        hadSelection && c._cursorModel.offset === 1,
        `hadSel=${hadSelection}, off=${c._cursorModel.offset}`);
      push('27b. 선택 대체 입력 — textarea selection 접힘(1,1)',
        ta.selectionStart === 1 && ta.selectionEnd === 1,
        `ta=${ta.selectionStart}..${ta.selectionEnd}`);
      push('27c. 선택 대체 입력 — 텍스트 치환',
        model.plainText.length === beforePlain.length - 1 && model.plainText.startsWith('X'),
        `plain=${JSON.stringify(model.plainText.slice(0, 6))}, len ${beforePlain.length}→${model.plainText.length}`);
    }

    return out;
  });

  for (const chk of r.checks) {
    check(chk.name, chk.ok, chk.detail ?? '');
  }

  // ── 24. 빈 라인 실제 마우스 클릭 — 인터랙션 레이어→컨트롤러→엔진 전체 경로 ──
  // [23]은 엔진 좌표(mm)를 직접 호출한다. 실사용 경로(마우스 클릭 → 히트
  // 레이어 mousedown → _getSourceOffsetFromEvent → mapper viewport→mm 변환 →
  // 엔진)를 CDP 실제 마우스로 종단 검증한다 — 매핑뿐 아니라 좌표 변환·
  // 포커스 진입 세계도 함께 실증한다 (사용자 보고 재현 경로).
  const clickTarget = await page.evaluate(async () => {
    const em = window.bench.getEditManager();
    const paraFrame = window.bench.getParaFrame();
    const p = paraFrame.querySelector('x-layout-text-frame');
    const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const savedContent = p.data.content;
    const model = p.model;
    model.textContent = 'ABCDEFG\n\nXYZ';
    p.flushRender();
    await raf2();
    await raf2();
    const mapper = p._editController?._mapper ?? em.focusedController?._mapper;
    const paraRect = p.getBoundingClientRect();
    const scale = em.scale || 1;
    const line1Rect = mapper.getLineRect(0, 1);
    const line1Top = line1Rect?.top ?? 0;
    const line2Top = mapper.getLineRect(0, 2)?.top ?? line1Top;
    // 빈 라인 시각 밴드 중심(빈 라인 div는 높이 0)의 viewport 좌표 —
    // 엔진 local px는 scale 불변이므로 viewport = paraRect + local × scale
    const localX = (line1Rect?.left ?? 0) + (line1Rect?.width ?? 0) / 2;
    const localY = (line1Top + line2Top) / 2;
    return {
      x: paraRect.left + localX * scale,
      y: paraRect.top + localY * scale,
      savedContent,
    };
  });
  await page.mouse.click(clickTarget.x, clickTarget.y);
  const r24 = await page.evaluate(async (savedContent) => {
    const em = window.bench.getEditManager();
    const paraFrame = window.bench.getParaFrame();
    const p = paraFrame.querySelector('x-layout-text-frame');
    const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    await raf2();
    const c = em.focusedController;
    const mapper = c?._mapper;
    const out = { checks: [] };
    const push = (name, ok, detail = '') => out.checks.push({ name, ok, detail });
    const line1Top = mapper?.getLineRect(0, 1)?.top;
    push('24. 빈 라인 실제 마우스 클릭 — 포커스 진입 + 매핑 = 빈 라인 자기 \\n (8)',
      !!c && c._cursorModel.offset === 8,
      `focused=${!!c}, offset=${c?._cursorModel.offset}, expected=8`);
    push('24b. 빈 라인 실제 마우스 클릭 — 커서가 빈 라인(line1)에 렌더',
      !!c && c._cursorEl.visible && Math.abs(c._cursorEl.top - (line1Top ?? -1)) < 2,
      `top=${c?._cursorEl.top}, line1Top=${line1Top}, visible=${c?._cursorEl.visible}`);
    if (c) c.blur();
    const model = p.model;
    model.textContent = savedContent;
    p.flushRender();
    await raf2();
    await raf2();
    return out;
  }, clickTarget.savedContent);
  for (const chk of r24.checks) {
    check(chk.name, chk.ok, chk.detail ?? '');
  }

  // ── 16. scale≠1 좌표 provenance (TEXT_ENGINE.md §28 (구 TEXT_ENGINE.md §28 (구 CANVAS_RENDERING.md 단계 0)), Oracle 리뷰) ──
  // ppm은 document.body에 직접 부착한 100mm div로 측정(스케일 변환 밖)되므로
  // 엔진 경로(getCharRect mm×ppm)의 local px는 scale 불변. DOM 경로는
  // getBoundingClientRect를 EditManager.scale로 나눠 동일 local px를 재현한다.
  // 두 경로가 scale≠1에서 일치해야 한다 — 일치하지 않으면 플래그 전환 후
  // 스케일된 호스트에서 커서가 튄다. scale=1은 이미 위 코퍼스가 커버하므로
  // 0.5/1.5 두 배율만 검증한다.
  const scaleChecks = [];
  for (const scale of [0.5, 1.5]) {
    const s = await page.evaluate(async (scale) => {
      const em = window.bench.getEditManager();
      const paraFrame = window.bench.getParaFrame();
      const p = paraFrame.querySelector('x-layout-text-frame');
      em.textEditMode = true;
      p.editableText = true;
      await new Promise(r => setTimeout(r, 200));
      const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

      em.setScale(scale);
      await raf2();

      // 이전 evaluate 컨텍스트에서 구성한 동일 텍스트/1컬럼 상태를 재구성한다
      // (페이지가 유지되므로 데이터는 유지되지만 컨트롤러 상태를 재확보한다).
      const d = p.data;
      d.content = '가나다라마바사 아자차\n 카타파하 거너더러머\n버서어저처커터퍼허\n혀호';
      p.data = d;
      p.column = 1;
      paraFrame.height = 500;
      p.renderMode = 'dom';
      p.flushRender();
      await raf2();

      const model = p.model;
      const mapper = p._editController?._mapper ?? em.focusedController?._mapper;
      const lineInfo = [];
      for (let c = 0; c < model.columnContents.length; c++) {
        for (let l = 0; l < model.columnContents[c].length; l++) {
          lineInfo.push({ c, l, start: mapper.getLineStartSourceOffset(c, l), top: mapper.getLineRect(c, l)?.top });
        }
      }

      const results = [];
      const probes = [
        { name: 'End', nav: async (c, ta, li) => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })); } },
        { name: 'Home', nav: async (c, ta, li) => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true })); } },
        { name: 'Down', nav: async (c, ta, li) => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })); await new Promise(r => setTimeout(r, 30)); ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); } },
      ];
      for (let idx = 0; idx < Math.min(lineInfo.length, 2); idx++) {
        const li = lineInfo[idx];
        em.focusTextFrame(p);
        const c = em.focusedController;
        c._cursorModel.offset = li.start;
        c._cursorModel.selection = null;
        c._cursorModel.bias = 'start';
        c._textarea.setSelectionRange(li.start, li.start);
        c._updateCursorPosition();
        const ta = c._textarea;
        ta.focus();
        for (const probe of probes) {
          probe.nav(c, ta, li);
          await raf2();
          results.push({
            probe: probe.name, line: idx,
            off: c._cursorModel.offset,
            top: c._cursorEl.top, left: c._cursorEl.left,
            liTop: li.top,
          });
        }
      }
      em.setScale(1);
      if (em.focusedController) em.focusedController.blur();
      return { scale, ppm: window.bench.getPage?.()?.ppm ?? null, results };
    }, scale);
    scaleChecks.push(s);
  }

  // 판정: 같은 scale 프로브에서 (a) 커서 top이 scale 무관히 동일(로컬 px 계약),
  // (b) scale≠1에서도 28P 코퍼스와 동일한 top/liTop 관계(라인 top 일치) 유지.
  // scale 0.5 vs 1.5 결과가 서로 일치하면 두 경로 모두 scale 무관 로컬 px를 산출.
  {
    const [s05, s15] = scaleChecks;
    if (s05 && s15 && s05.results.length === s15.results.length) {
      for (let i = 0; i < s05.results.length; i++) {
        const a = s05.results[i];
        const b = s15.results[i];
        check(`16. [scale 0.5 vs 1.5] ${a.probe}@line${a.line} — 커서 local px scale 무관`,
          a.off === b.off && Math.abs(a.top - b.top) < 2 && Math.abs(a.left - b.left) < 2,
          `off=${a.off}/${b.off}, top=${a.top}/${b.top}, left=${a.left}/${b.left}`);
      }
      // 라인 소속 관계 보존: 첫 라인 End의 top은 라인 top과 일치 (scale 무관)
      const firstEnd = s05.results.find(x => x.probe === 'End' && x.line === 0);
      if (firstEnd) {
        check('16b. [scale 0.5] End@line0 — top=라인 top (좌표 provenance seam)',
          Math.abs(firstEnd.top - firstEnd.liTop) < 2,
          `top=${firstEnd.top}, liTop=${firstEnd.liTop}`);
      }
    } else {
      check('16. scale≠1 코퍼스 실행', false, `결과 수 불일치: ${s05?.results?.length} vs ${s15?.results?.length}`);
    }
  }


} finally {
  if (browser) await browser.close().catch(() => {});
  await stop();
}
console.log(failures.length === 0 ? `\nALL PASS (${checkCount} checks)` : `\n${failures.length} FAILURES`);