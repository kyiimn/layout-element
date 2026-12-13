/**
 * canvas 편집 모드 × 스레드 프레임 교차 검증 (Playwright 브라우저).
 *
 * 근본 결함 클래스: "canvas 편집 모드(renderMode='canvas' 기본) × 스레드 2번째
 * 프레임" 조합을 점검하는 코퍼스가 없어 배포 전에 걸러지지 않은 결함의 회귀 방어
 * (감사 thread-selection-canvas-editing-audit DEF-1/DEF-2/DEF-3).
 *
 * - DEF-1: mapper `_getLineRectFromEngine`이 `genLineStyle().top`(문단 로컬 mm)에서
 *   지면 절대 `parentAbsRect.absTop`을 감산해 폴백 커서가 음수 top에 배치됐다.
 *   CT-2/CT-3가 이를 고정한다.
 * - DEF-2: `_renderCompositionOverlay`가 story 절대 조합 오프셋을 contentFrom
 *   변환 없이 엔진에 전달해 스레드 2번째 프레임부터 조합 밑줄이 overset 라인의
 *   잘못된 위치에 그려졌다. CT-1이 이를 고정한다.
 * - DEF-3: 교차 선택의 문단 스타일 전파에서 문단 필드가 TextStyle 소속 시절
 *   textPatch→ParagraphStyle 캐스팅 합병으로 sibling paragraphStyle에 오주입됐다
 *   (ParagraphStyle 분리로 근원 소거). CT-4/CT-4b가 이를 고정한다.
 *
 * 검증 항목:
 * CT-0. 렌더 모드 프로브 (renderMode=canvas + frame2 스레드 프레임)
 * CT-1. 스레드 2-프레임 문서 + canvas 편집 모드에서 frame2 포커스 → IME 조합 →
 *       deco rect left/top === mapper.getCharRect(조합 시작 story offset) 변환값
 * CT-2. frame2 공백 문자 위 커서 → cursor top이 문단 rect top 위로 벗어나지 않음
 *       (>= 0, 문단 로컬 px) — DEF-1 회귀 방지
 * CT-3. 빈 문단(offset 0) 포커스 → 커서 top >= 0 && 엔진 폴백(getFirstColumnRect)과
 *       일치 — DEF-1 세 번째 발화 경로
 * CT-4. 교차 선택 + applyTextStyle({}, { firstLineIndent: 4 }) → 양 프레임
 *       effectiveParagraphStyle.firstLineIndent === 4 && textStyle 무오염 — DEF-3 회귀 방지
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-canvas-thread-editing.mjs   # ALL PASS (서버 없으면 자동 기동)
 * ```
 *
 * @file scripts/verify-canvas-thread-editing.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5206;
const PAGE_PATH = 'examples/threading.html';
const PAGE_TITLE = 'Threading Demo — 텍스트 스레딩';

async function probe(url) {
  try {
    const res = await fetch(`${url}/${PAGE_PATH}`);
    if (!res.ok) return false;
    const html = await res.text();
    return html.includes(`<title>${PAGE_TITLE}</title>`);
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
for (const cand of ['http://localhost:5175', 'http://localhost:5173']) {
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
const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
page.on('pageerror', err => console.error('[pageerror]', err.message.slice(0, 300)));
await page.goto(`${baseUrl}/${PAGE_PATH}?_=${Date.now()}`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

const result = await page.evaluate(async () => {
  const out = {};
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const frameOf = (page, id) => [...page.querySelectorAll('x-layout-text-frame')].find(p => p.id === id);

  const page1 = document.querySelector('#page');
  const em = page1.editManager;
  em.textEditMode = true;
  const f1 = frameOf(page1, 'thread1-frame1');
  const f2 = frameOf(page1, 'thread1-frame2');
  out.probe = {
    renderMode: f2.renderMode,
    f2ContentFrom: f2.model?.contentFrom,
    f2IsThreadFrame: f2.model?.isThreadtextFrame,
  };
  if (f2.renderMode !== 'canvas') return out;

  const ppm = f2._findPageElement()?.engine?.ppm ?? 3.78;

  // ── CT-2. frame2 공백 문자 위 커서 (DEF-1 발화 경로 1·2) ──
  // frame2를 포커스하고 공백 위로 커서를 옮긴다 — canvas 편집 모드라 컬럼 span
  // 트리가 없어 getLineRect는 엔진 폴백(_getLineRectFromEngine)을 경유한다.
  // absTop 감산 결함이 있으면 폴백 top이 음수(문단 rect 위)로 배치됐다.
  em.focusTextFrame(f2);
  await sleep(300);
  const ctl2 = em.focusedController;
  // 조합 위치는 라인 중간(프레임 로컬)이어야 deco rect가 산출된다 — story
  // 절대로 contentFrom + 30 (frame2 첫 라인 중간). 커서 시작 위치(초기 0~4)에서
  // 공백을 찾으면 프레임 로컬 음수가 되어 frame2의 미배치 구간을 가리킨다.
  const target = f2.model.contentFrom + 30;
  ctl2.setCursor({ textOffset: target });
  await sleep(300);
  const cursorEl2 = f2.shadowRoot.querySelector('x-layout-cursor');
  const paraRect2 = f2.getBoundingClientRect();
  const scale2 = em.scale || 1;
  out.ct2 = {
    target,
    cursorTop: cursorEl2 ? cursorEl2.top : null,
    cursorVisible: cursorEl2 ? cursorEl2.visible : null,
  };
  // 커서 요소는 문단 shadow root 소유 절대 배치 — 문단 rect top 이상이 정답.
  // viewport 기준 비교: 문단 rect 내부(문단 rect.top 이상)에 있어야 한다.
  const cursorRect2 = cursorEl2 ? cursorEl2.getBoundingClientRect() : null;
  out.ct2.cursorTopViewport = cursorRect2 ? cursorRect2.top : null;
  out.ct2.paraTopViewport = paraRect2.top;
  out.ct2.notAbovePara = cursorRect2 !== null
    ? cursorRect2.top >= paraRect2.top - 0.5
    : false;

  // ── CT-1. frame2 IME 조합 → 조합 밑줄 overlay 좌표 (DEF-2) ──
  // 조합 시작 story offset = 커서 위치. compositionupdate 합성 시퀀스는
  // verify-remount-canvas B3 패턴.
  const ta = ctl2._textarea;
  const compInsertAt = target;
  const before = ta.value;
  ta.setSelectionRange(compInsertAt, compInsertAt);
  ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, composed: true }));
  ta.value = before.slice(0, compInsertAt) + '가' + before.slice(compInsertAt);
  ta.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, composed: true, data: '가' }));
  ta.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, isComposing: true, data: '가' }));
  await sleep(400);
  const overlay = f2.shadowRoot.querySelector('div[data-composition-overlay]');
  const compLen = ctl2._textInput.compositionData.length;
  const compStartStory = ctl2._textInput.compositionStartOffset;
  // 기대값: 조합 첫 글자의 story 절대 오프셋 rect → 문단 로컬 px 변환.
  // mapper.getCharRect는 story 절대를 소비하고 문단 로컬 px를 반환한다 (def-1
  // 수정 후 동일 공식). deco는 overlay(문단 shadow root 절대)에 배치되므로
  // deco left/top과 직접 비교한다.
  const expectCharRect = ctl2._mapper.getCharRect(compStartStory);
  // deco y는 마커 규칙(라인 하단 − 두께) — 글자 rect.bottom과 두께(0.24mm×ppm)
  // 만큼 차이난다 (verify-remount-canvas B3b 동일 기하 패리티).
  const ppmExpect = f2._findPageElement()?.engine?.ppm ?? 3.78;
  const deco = overlay?.firstElementChild ?? null;
  out.ct1 = {
    compStartStory,
    compLen,
    overlayExists: !!overlay,
    decoCount: overlay ? overlay.children.length : 0,
    decoLeft: deco ? parseFloat(deco.style.left) : null,
    decoTop: deco ? parseFloat(deco.style.top) : null,
    expectLeft: expectCharRect ? expectCharRect.left : null,
    expectBottom: expectCharRect ? expectCharRect.bottom : null,
    // overset(숨김) 라인 오답 판정 근거 — story 절대 원 전달 시 deco가 contentFrom
    // 만큼 오른쪽으로 밀린다. 디버그 정보로 남긴다.
    f2ContentFrom: f2.model.contentFrom,
  };
  out.ct1.leftParity = out.ct1.decoLeft !== null && out.ct1.expectLeft !== null
    ? Math.abs(out.ct1.decoLeft - out.ct1.expectLeft) <= 1.5 : false;
  out.ct1.topParity = out.ct1.decoTop !== null && out.ct1.expectBottom !== null
    ? Math.abs(out.ct1.decoTop - (out.ct1.expectBottom - 0.24 * ppmExpect)) <= 1.5 : false;

  // 조합 취소 — CT-3 픽스처 오염 방지 + overlay 해제 검증
  ctl2._onCompositionCancel();
  await sleep(200);
  out.ct1.overlayCleared = !(f2.shadowRoot.querySelector('div[data-composition-overlay]')?.children.length > 0);

  // ── CT-3. 빈 문단(offset 0) 커서 (DEF-1 발화 경로 3) ──
  // thread1-frame3을 빈 문단으로 만들 수 없어(스레드 tail — story 잔여 소유)
  // 별도 비스레드 빈 문단을 페이지 밖 테스트 페이지에 구축한다. absTop>0 프레임로
  // DEF-1의 (0 − absTop) 음수 발화를 재현한다.
  const tp = document.createElement('x-layout-page');
  document.body.appendChild(tp);
  tp.data = {
    width: 190, height: 100, columns: 1, gap: 0,
    paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 },
    children: [
      { type: 'frame', id: 'ct3-frame', position: 'absolute', left: 10, top: 20, width: 170, height: 60,
        children: { type: 'text-frame', id: 'ct3-para', content: '', paragraphStyle: {}, textStyle: {} } },
    ],
  };
  await tp.render();
  await sleep(300);
  const emptyPara = tp.querySelector('#ct3-para');
  emptyPara.editableText = true;
  await sleep(200);
  emptyPara.flushRender();
  await sleep(200);
  const emT = tp.editManager;
  emT.textEditMode = true;
  emT.focusTextFrame(emptyPara);
  await sleep(300);
  const ctlT = emT.focusedController;
  await sleep(100);
  const cursorElT = emptyPara.shadowRoot.querySelector('x-layout-cursor');
  const firstCol = ctlT._mapper.getFirstColumnRect();
  out.ct3 = {
    cursorTop: cursorElT ? cursorElT.top : null,
    cursorVisible: cursorElT ? cursorElT.visible : null,
    firstColTop: firstColTopOf(ctlT),
  };
  function firstColTopOf(c) { const r = c._mapper.getFirstColumnRect(); return r ? r.top : null; }
  out.ct3.topParity = out.ct3.cursorTop !== null && out.ct3.firstColTop !== null
    ? Math.abs(out.ct3.cursorTop - out.ct3.firstColTop) <= 1.5 : false;
  out.ct3.notNegative = out.ct3.cursorTop !== null ? out.ct3.cursorTop >= 0 : false;

  // blur 복귀 — 픽스처 정리 (다음 리로드 무관, 스크립트 종료 전 상태 소거)
  em.blurTextFrame();

  // ── CT-4. 교차 선택 + 문단 스타일(firstLineIndent) 교차 전파 (DEF-3 회귀 방지) ──
  // thread-1 교차 선택에서 applyTextStyle({}, { firstLineIndent })를 주입하면
  // anchor(포커스 프레임)와 선택이 닿는 타 프레임 모두 effectiveParagraphStyle.firstLineIndent에
  // 반영되고, textStyle에 firstLineIndent 키(쓰레기 키)가 남지 않는다. 구 결함(감사 DEF-3):
  // 문단 필드가 TextStyle 소속 시절 textPatch→ParagraphStyle 캐스팅 합병이 sibling의
  // paragraphStyle에 오주입하고 textStyle은 미갱신했다 — ParagraphStyle 분리로
  // 근원 코드가 소거되었다.
  const engine = document.querySelector('#doc').engine;
  const cov1 = engine.findEngineById('thread1-frame1');
  const cov2e = engine.findEngineById('thread1-frame2');
  const tail2 = cov2e.overflowContentFrom >= 0 ? cov2e.overflowContentFrom : cov2e.totalChars;
  const selOk = em.setThreadSelection('thread-1', cov1.contentFrom, Math.floor((cov2e.contentFrom + tail2) / 2));
  await sleep(300);
  em.applyTextStyle({}, { firstLineIndent: 4 });
  await sleep(400);
  const pe1 = engine.findEngineById('thread1-frame1');
  const pe2 = engine.findEngineById('thread1-frame2');
  out.ct4 = {
    selOk,
    f1FirstLineIndent: pe1.effectiveParagraphStyle.firstLineIndent,
    f2FirstLineIndent: pe2.effectiveParagraphStyle.firstLineIndent,
    f1TextStyleKeys: Object.keys(pe1._textStyle),
    f2TextStyleKeys: Object.keys(pe2._textStyle),
  };
  out.ct4.bothFrames = out.ct4.selOk
    && out.ct4.f1FirstLineIndent === 4 && out.ct4.f2FirstLineIndent === 4;
  out.ct4.textStyleClean = !out.ct4.f1TextStyleKeys.includes('firstLineIndent')
    && !out.ct4.f2TextStyleKeys.includes('firstLineIndent');
  em.clearThreadSelection();
  await sleep(200);

  return out;
});

check('CT-0. 렌더 모드 프로브 (renderMode=canvas + frame2 스레드 프레임)',
  result.probe?.renderMode === 'canvas' && result.probe?.f2IsThreadFrame === true
    && (result.probe?.f2ContentFrom ?? 0) > 0,
  JSON.stringify(result.probe));

if (result.probe?.renderMode === 'canvas') {
  check('CT-1. 조합 밑줄 overlay 존재 (frame2 조합 중)',
    result.ct1?.overlayExists === true && result.ct1?.decoCount > 0,
    JSON.stringify(result.ct1));
  check('CT-1b. deco left === getCharRect(조합 시작 story offset).left (DEF-2 회귀 방지)',
    result.ct1?.leftParity === true,
    `decoLeft=${result.ct1?.decoLeft} expectLeft=${result.ct1?.expectLeft} contentFrom=${result.ct1?.f2ContentFrom}`);
  check('CT-1c. deco top === 글자 rect 하단 − 두께 (마커 기하)',
    result.ct1?.topParity === true,
    `decoTop=${result.ct1?.decoTop} expectBottom=${result.ct1?.expectBottom}`);
  check('CT-1d. 조합 취소 → overlay 해제',
    result.ct1?.overlayCleared === true,
    `overlayCleared=${result.ct1?.overlayCleared}`);
  check('CT-2. frame2 공백 커서 — 커서가 문단 rect 위로 벗어나지 않음 (DEF-1 회귀 방지)',
    result.ct2?.notAbovePara === true,
    `cursorTopViewport=${result.ct2?.cursorTopViewport} paraTopViewport=${result.ct2?.paraTopViewport} target=${result.ct2?.target}`);
  check('CT-3. 빈 문단 커서 — top >= 0 && getFirstColumnRect 일치 (DEF-1 발화 경로 3)',
    result.ct3?.notNegative === true && result.ct3?.topParity === true,
    `cursorTop=${result.ct3?.cursorTop} firstColTop=${result.ct3?.firstColTop}`);
  check('CT-4. 교차 선택 firstLineIndent 전파 — 양 프레임 effectiveParagraphStyle.firstLineIndent === 4 (DEF-3 회귀 방지)',
    result.ct4?.bothFrames === true,
    `selOk=${result.ct4?.selOk} f1=${result.ct4?.f1FirstLineIndent} f2=${result.ct4?.f2FirstLineIndent}`);
  check('CT-4b. textStyle 무오염 — firstLineIndent 쓰레기 키 부재 (DEF-3 오주입 방지)',
    result.ct4?.textStyleClean === true,
    `f1Keys=${JSON.stringify(result.ct4?.f1TextStyleKeys)} f2Keys=${JSON.stringify(result.ct4?.f2TextStyleKeys)}`);
} else {
  console.log('SKIP: dom 빌드 — CT 검증은 canvas 편집 모드 빌드에서만 의미가 있다.');
}

console.log(failures.length === 0 ? '\nALL PASS' : `\nFAILED: ${failures.join(', ')}`);
await browser.close();
if (server) server.kill();
process.exit(failures.length === 0 ? 0 : 1);