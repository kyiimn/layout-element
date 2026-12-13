/**
 * 가상화 재부착 × canvas 렌더 모드 정합성 (브라우저).
 *
 * 렌더 모드 = 편집 표면 계약(§28.1 통합): 편집 표면은 renderMode를 그대로
 * 따른다 — canvas면 포커스(편집) 문단도 canvas로 편집, dom이면 DOM span 트리로
 * 편집. 런타임 토글은 없고 `renderMode` 프로퍼티가 표면을 결정한다.
 *
 * 검증 항목 (canvas 모드: 1~5 + B0~B6):
 * 1. 초기 canvas 렌더 (canvas 요소 존재, 컬럼 없음)
 * 2. park → unpark 재부착 후 canvas 유지 (커서 저장·복원은 파괴되지 않음)
 * 3. 재부착 문단 포커스 → canvas 유지 (DOM 복귀 없음)
 * 4. 재부착 문단 타이핑 → 커밋 + 커서 이동 (canvas 표면)
 * 5. blur → canvas 유지
 * B0. 렌더 모드 프로브 (renderMode === 'canvas')
 * B1~B6. 포커스 canvas 유지/타이핑 커밋+커서/조합 밑줄 overlay/취소·커밋 해제/blur 유지
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-remount-canvas.mjs   # ALL PASS (서버 없으면 자동 기동)
 * ```
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const BASE_PORT = 5206;

const BASE_URL_CANDIDATES = [
  'http://localhost:5175',
  'http://localhost:5173',
];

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
    cwd: pkgRoot,
    stdio: 'pipe',
    shell: true,
  });
  const spawnedUrl = `http://localhost:${BASE_PORT}`;
  if (await waitForServer(spawnedUrl)) {
    baseUrl = spawnedUrl;
  } else {
    server.kill();
    throw new Error(`vite dev server not ready on ${spawnedUrl}`);
  }
}

const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
page.on('pageerror', err => console.error('[pageerror]', err.message));
await page.goto(`${baseUrl}/examples/bench.html`, { waitUntil: 'networkidle' });
await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30_000 });

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

const result = await page.evaluate(async () => {
  const out = {};
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  // 픽스처: 2페이지 문서, 각 페이지에 문단 1개 — 기본 canvas 모드 유지.
  // parkPage는 x-layout-page 대상이 아니라 최상위 프레임 대상이다.
  const page = document.createElement('x-layout-page');
  document.body.appendChild(page);
  const mkText = (tag) => `${tag} 재부착canvas검증문단입니다.`.repeat(8);
  const para = (id, content) => ({
    type: 'frame', id, position: 'absolute', left: 10, top, width: 170, height: 100,
  });
  const top = (id) => ({ type: 'frame', id, position: 'absolute', left: 10, top: 10, width: 170, height: 100 });
  const frameFor = (id, topMm, children) => ({
    type: 'frame', id, position: 'absolute', left: 10, top: topMm, width: 170, height: 100, children,
  });
  page.data = {
    width: 190, height: 400, columns: 1, gap: 0,
    paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 },
    children: [
      frameFor('rc-page-0', 10, { type: 'text-frame', id: 'rc-para-0', content: mkText('P0'), paragraphStyle: {}, textStyle: {} }),
      frameFor('rc-page-1', 120, { type: 'text-frame', id: 'rc-para-1', content: mkText('P1'), paragraphStyle: {}, textStyle: {} }),
    ],
  };
  await page.render();
  await sleep(300);

  // 단계 5 기본값화 상태 실측 — 기본 canvas 모드로 명시 고정한다 (bench 예제는
  // dom 고정이므로 이 검증기가 기본값화 경로를 소유한다).
  const em = page.editManager;
  em.textEditMode = true;

  const stateOf = (p) => ({
    hasCanvasEl: !!p.querySelector('x-layout-canvas'),
    hasColumnEl: !!p.querySelector('x-layout-column'),
    hasController: !!p._editController,
    focused: !!p._editController?.isFocused,
  });

  // ── 1. 초기 canvas 렌더 ──
  const p0 = page.querySelector('#rc-para-0');
  p0.editableText = true;
  await sleep(200);
  p0.flushRender();
  await sleep(200);
  out.initial = stateOf(p0);

  // ── 2. park → unpark 재부착 ──
  // 커서 복원 경로 검증: 포커스 + 커서 설정 → park (컨트롤러 파괴 + 커서 저장)
  em.focusTextFrame(p0);
  await sleep(200);
  em._focusedController.setCursor({ textOffset: 7 });
  const savedOffset = em._focusedController.cursorOffset;
  const parkedOk = !!page.parkPage('rc-page-0');
  const focusCleared = em.focusedTextFrame === null;
  await sleep(200);
  const restored = page.unparkPage('rc-page-0');
  await restored.render();
  await sleep(300);
  const rp = page.querySelector('#rc-para-0');
  out.park = { parkedOk, focusCleared, savedOffset };
  out.remounted = stateOf(rp);
  out.remountedCursorRestored = rp._editController
    ? rp._editController.cursorOffset === 7
    : false;

  // ── 3. 재부착 문단 포커스 ──
  // 렌더 모드 = 편집 표면 계약: 포커스 진입도 canvas 유지가 정답 계약이다.
  em.focusTextFrame(rp);
  await sleep(300);
  out.refocused = stateOf(rp);

  // ── 4. 재부착 문단 타이핑 → 커밋 ──
  const controller = em.focusedController;
  controller.setCursor({ textOffset: 5 });
  const ta = controller._textarea;
  const before = ta.value;
  ta.value = before.slice(0, 5) + 'Q' + before.slice(5);
  ta.setSelectionRange(5, 6);
  ta.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
  await sleep(400);
  out.typed = {
    surface: rp.querySelector('x-layout-column') ? 'dom' : (rp.querySelector('x-layout-canvas') ? 'canvas' : 'none'),
    committed: rp.engine.plainText.includes('Q'),
  };

  // ── 5. blur → canvas 유지 ──
  em.blurTextFrame();
  await rp.flushRender();
  await sleep(200);
  out.afterBlur = stateOf(rp);

  return out;
});

// ── 시나리오 B: canvas 편집 상세 (렌더 모드 = 편집 표면 계약 — 포커스 문단도 canvas로 편집) ──
const resultB = await page.evaluate(async () => {
  const out = {};
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  // bench.html 자체 데모 페이지(#page)가 존재하므로 querySelector('x-layout-page')는
  // 첫 페이지를 반환한다 — 픽스처 문단의 parent 체인으로 정확한 페이지를 얻는다.
  const p1 = document.querySelector('#rc-para-1');
  const em = p1.closest('x-layout-page').editManager;
  em.textEditMode = true;
  // 편집 표면은 renderMode를 따른다 — renderMode === 'canvas' 프로브.
  out.ceProbe = { renderMode: p1.renderMode };
  if (p1.renderMode !== 'canvas') return out;

  const stateOf = (p) => ({
    hasCanvasEl: !!p.querySelector('x-layout-canvas'),
    hasColumnEl: !!p.querySelector('x-layout-column'),
    focused: !!p._editController?.isFocused,
    renderMode: p.renderMode,
  });

  p1.editableText = true;
  await sleep(200);
  p1.flushRender();
  await sleep(200);
  out.initial = stateOf(p1);
  const emB = p1._editController['_manager'];
  out.registerDebug = {
    sameManager: emB === em,
    refNull: p1._editManagerRef === null,
    refIsEm: p1._editManagerRef === em,
    refIsOwn: p1._editManagerRef === emB,
    liveIsEm: p1.editManager === em,
    regdInOwn: emB._controllers ? [...emB._controllers].some(c => c['_textFrame'] === p1) : -1,
    regdInEm: [...em._controllers].some(c => c['_textFrame'] === p1),
    emControllers: em._controllers.size,
    ownControllers: emB._controllers.size,
  };

  // ── B1. 포커스 진입 → canvas 유지 (DOM 복귀 없음) ──
  const taSpy = [];
  const origCtrl = p1._editController;
  origCtrl._textarea.addEventListener('blur', () => {
    taSpy.push({
      t: 'blur',
      ae: document.activeElement?.tagName ?? 'none',
      aeIsCtrlTa: document.activeElement === origCtrl._textarea,
    });
  });
  origCtrl._textarea.addEventListener('focus', () => {
    taSpy.push({ t: 'focus' });
  });
  em.focusTextFrame(p1);
  out.focusSync = {
    ret: em.focusTextFrame === undefined ? '?' : undefined,
    emCtrl: em.focusedController !== null,
    taFocus: p1._editController?._textarea === document.activeElement,
    taSpy: [...taSpy],
    emControllers: em._controllers ? em._controllers.size : -1,
    regd: em._controllers ? [...em._controllers].some(c => c['_textFrame'] === p1) : 'n/a',
  };
  await sleep(300);
  out.focused = stateOf(p1);
  out.focusDebug = {
    sync: out.focusSync,
    emFocused: em.focusedTextFrame?.id ?? null,
    emCtrl: em.focusedController !== null,
    taFocus: p1._editController?._textarea === document.activeElement,
    taSpy: [...taSpy],
    editableText: p1.editableText,
    renderMode: p1.renderMode,
    hasController: !!p1._editController,
  };
  if (!em.focusedController) {
    out.aborted = 'no focusedController after focusTextFrame';
    return out;
  }

  // ── B2. 타이핑 → 엔진 커밋 + canvas 유지 + 커서 표시 ──
  const controller = em.focusedController;
  controller.setCursor({ textOffset: 5 });
  const ta = controller._textarea;
  const before = ta.value;
  ta.value = before.slice(0, 5) + 'X' + before.slice(5);
  ta.setSelectionRange(5, 6);
  ta.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
  await sleep(400);
  const cursorEl = p1.shadowRoot.querySelector('x-layout-cursor');
  out.typed = {
    hasCanvasEl: !!p1.querySelector('x-layout-canvas'),
    committed: p1.engine.plainText.includes('X'),
    cursorVisible: !!cursorEl && cursorEl.visible,
    cursorTop: cursorEl ? cursorEl.top : null,
    noOptimisticSpan: controller._optimisticSpan === null,
  };

  // ── B3. IME 조합 → 엔진 drawList 반영 + 조합 밑줄 overlay ──
  // 조합 밑줄은 **IME 피드백 마커**다 — 런 underline/breakline 미설정 조합에서도
  // 항상 그려진다 (§6.8 마커 계약). pending style 없이 조합해 overlay 존재를
  // 직접 검증한다.
  const compStart = ta.selectionStart;
  const compLen0 = 1;
  ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, composed: true }));
  ta.value = before.slice(0, 5) + 'X한' + before.slice(5);
  ta.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, composed: true, data: '한' }));
  ta.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, isComposing: true, data: '한' }));
  await sleep(300);
  const overlay = p1.shadowRoot.querySelector('div[data-composition-overlay]');
  // 조합 밑줄의 y 위치는 글자 상자 하단에 정렬된다 (엔진 getCharRect 기하 —
  // 글자 하단 고정 규칙, DOM deco와 동일 시각 위치). 단위 혼용 결함(실측:
  // decoTop 3.76px vs 하단 기대 14.88px)의 회귀 방어로 deco top과 조합 글자
  // rect.bottom의 관계를 직접 단언한다.
  const compLen = controller._textInput.compositionData.length;
  const lastCompOffset = controller._textInput.compositionStartOffset + compLen0 - 1;
  const charRectBottom = controller._mapper.getCharRect(lastCompOffset)?.bottom ?? null;
  const decoTop = overlay?.firstElementChild ? parseFloat(overlay.firstElementChild.style.top) : null;
  const ppm = p1.engine.ppm ?? 3.78;
  // deco x 정렬 — 조합 글자 rect.left와 deco left가 일치해야 한다 (x 원점 결함
  // 회귀 방어: 구 구현은 parentAbsLeft가 빠져 앞글자 위치에 밑줄이 그려졌다 —
  // 실측: 조합 '한' x=21.44mm인데 deco x=11.44mm(3글자 좌측 밀림)).
  const firstCompOffset = controller._textInput.compositionStartOffset;
  const charRectLeft = controller._mapper.getCharRect(firstCompOffset)?.left ?? null;
  const decoLeft = overlay?.firstElementChild ? parseFloat(overlay.firstElementChild.style.left) : null;
  const mapperPpm = controller._mapper.getFirstColumnRect() ? ppm : ppm;
  out.composing = {
    isComposing: controller._textInput.isComposing,
    composedInEngine: p1.engine.plainText.includes('한'),
    overlayExists: !!overlay,
    overlayDecoCount: overlay ? overlay.children.length : 0,
    overlayDecoHeightPx: overlay && overlay.firstElementChild
      ? parseFloat(overlay.firstElementChild.style.height) : null,
    decoTop,
    charRectBottom,
    decoNearCharBottom: decoTop !== null && charRectBottom !== null
      ? Math.abs(decoTop - (charRectBottom - 0.24 * ppm)) <= 1.5 : false,
    decoLeft,
    charRectLeft,
    decoNearCharLeft: decoLeft !== null && charRectLeft !== null
      ? Math.abs(decoLeft - charRectLeft) <= 1.5 : false,
  };

  // ── B4. 조합 취소 → overlay 제거 + 원상 복원 ──
  controller._onCompositionCancel();
  await sleep(200);
  out.cancelled = {
    isComposing: controller._textInput.isComposing,
    engineRestored: !p1.engine.plainText.includes('한'),
    overlayGone: !p1.shadowRoot.querySelector('div[data-composition-overlay]')?.children.length,
    textareaRestored: controller._textarea.value === before.slice(0, 5) + 'X' + before.slice(5),
  };

  // ── B5. 조합 커밋 → 커밋 + overlay 제거 ──
  ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, composed: true }));
  ta.value = before.slice(0, 5) + 'X한글' + before.slice(5);
  ta.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, composed: true, data: '한' }));
  ta.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, isComposing: true, data: '한' }));
  await sleep(200);
  ta.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, composed: true, data: '한글' }));
  ta.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, isComposing: true, data: '한글' }));
  await sleep(200);
  ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, composed: true }));
  await sleep(300);
  out.committed = {
    engineHasHangul: p1.engine.plainText.includes('한글'),
    overlayEmpty: !(p1.shadowRoot.querySelector('div[data-composition-overlay]')?.children.length > 0),
  };

  // ── B6. blur → canvas 유지 ──
  em.blurTextFrame();
  await p1.flushRender();
  await sleep(200);
  out.afterBlur = stateOf(p1);

  return out;
});

// 판정
check('1. 초기 canvas 렌더', result.initial.hasCanvasEl && !result.initial.hasColumnEl,
  JSON.stringify(result.initial));
check('2. park 성공', result.park.parkedOk, JSON.stringify(result.park));
check('2b. park 시 포커스 해제', result.park.focusCleared, `focusCleared=${result.park.focusCleared}`);
check('2c. 재부착 후 canvas 유지 (기본값화)',
  result.remounted.hasCanvasEl && !result.remounted.hasColumnEl,
  JSON.stringify(result.remounted));
check('2d. 재부착 후 컨트롤러 재생성', result.remounted.hasController,
  `hasController=${result.remounted.hasController}`);
check('2e. 커서 복원 (offset=7)', result.remountedCursorRestored,
  `savedOffset=${result.park.savedOffset}`);
// 3~5: 편집 표면은 renderMode를 따른다 — canvas 빌드면 전 과정(canvas 유지).
check('3. 재부착 문단 포커스 → canvas 유지 (canvas 편집 계약)',
  result.refocused.focused && result.refocused.hasCanvasEl && !result.refocused.hasColumnEl,
  JSON.stringify(result.refocused));
check('4. 재부착 문단 타이핑 커밋 (canvas 표면)',
  result.typed.surface === 'canvas' && result.typed.committed,
  JSON.stringify(result.typed));
check('5. blur → canvas 유지', result.afterBlur.hasCanvasEl && !result.afterBlur.hasColumnEl,
  JSON.stringify(result.afterBlur));

// 시나리오 B: canvas 편집 상세 (렌더 모드 = 편집 표면 계약 — 포커스 문단도 canvas로 편집).
// resultB는 renderMode 프로브로 조기 반환할 수 있다.
check('B0. 렌더 모드 프로브 (renderMode === canvas)',
  resultB.ceProbe?.renderMode === 'canvas',
  JSON.stringify(resultB.ceProbe));
if (resultB.ceProbe?.renderMode === 'canvas') {
  check('B0b. 초기 canvas 렌더',
    resultB.initial.hasCanvasEl && !resultB.initial.hasColumnEl && resultB.initial.renderMode === 'canvas',
    JSON.stringify(resultB.initial));
  check('B0d. 컨트롤러 등록 (manager 동일성)', resultB.registerDebug?.sameManager === true && resultB.registerDebug?.regdInEm === true,
    JSON.stringify(resultB.registerDebug));
  check('B1. 포커스 진입 → canvas 유지 (DOM 복귀 없음)',
    resultB.focused.focused && resultB.focused.hasCanvasEl && !resultB.focused.hasColumnEl && resultB.focused.renderMode === 'canvas',
    JSON.stringify(resultB.focused));
  check('B1d. 포커스 디버그 (관문 수렴)', resultB.focusDebug?.emCtrl === true, JSON.stringify(resultB.focusDebug));
  check('B2. 타이핑 → 엔진 커밋 + canvas 유지 + 커서 표시',
    resultB.typed.hasCanvasEl && resultB.typed.committed && resultB.typed.cursorVisible && resultB.typed.noOptimisticSpan
      && Number.isFinite(resultB.typed.cursorTop),
    JSON.stringify(resultB.typed));
  check('B3. 조합 중 → 엔진 반영 + 조합 밑줄 overlay 존재',
    resultB.composing.isComposing && resultB.composing.composedInEngine && resultB.composing.overlayExists
      && resultB.composing.overlayDecoCount > 0
      && Number.isFinite(resultB.composing.overlayDecoHeightPx) && resultB.composing.overlayDecoHeightPx > 0,
    JSON.stringify(resultB.composing));
  check('B3b. 조합 밑줄 하단 정렬 (deco top ≈ 글자 상자 하단)',
    resultB.composing.decoNearCharBottom === true,
    JSON.stringify(resultB.composing));
  check('B3c. 조합 밑줄 x 정렬 (deco left ≈ 조합 글자 rect.left)',
    resultB.composing.decoNearCharLeft === true,
    JSON.stringify({ decoLeft: resultB.composing.decoLeft, charRectLeft: resultB.composing.charRectLeft, ok: resultB.composing.decoNearCharLeft }));
  check('B4. 조합 취소 → overlay 제거 + 원상 복원',
    !resultB.cancelled.isComposing && resultB.cancelled.engineRestored && resultB.cancelled.overlayGone
      && resultB.cancelled.textareaRestored,
    JSON.stringify(resultB.cancelled));
  check('B5. 조합 커밋 → 엔진 반영 + overlay 해제',
    resultB.committed.engineHasHangul && resultB.committed.overlayEmpty,
    JSON.stringify(resultB.committed));
  check('B6. blur → canvas 유지', resultB.afterBlur.hasCanvasEl && !resultB.afterBlur.hasColumnEl,
    JSON.stringify(resultB.afterBlur));
}

console.log(failures.length === 0 ? '\nALL PASS' : `\nFAILED: ${failures.join(', ')}`);
await browser.close();
if (server) server.kill();
process.exit(failures.length === 0 ? 0 : 1);