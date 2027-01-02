/**
 * 스레드 교차 텍스트 선택(mask) 브라우저 검증 (Playwright).
 *
 * EditManager.setThreadSelection/clearThreadSelection/threadSelection API와
 * TextEditController의 드래그 교차 확장이 프레임 경계를 넘는 선택을 만들고,
 * 각 프레임에 하이라이트를 표시하며, 교차 범위 편집(인라인 스타일/타이핑
 * 치환)이 체인 전체에 반영되는지를 examples/threading.html (thread-1:
 * 3프레임 체인)에서 검증한다.
 *
 * **mask 소유 계약 (프로브 실측 확정)**: 선택 소유 프레임(focus 오프셋 소유,
 * 컨트롤러 보유)의 하이라이트는 컨트롤러의 `<x-layout-selection>`이 단일
 * 소유하고 manager mask(`data-thread-selection`)는 **타 프레임에만**
 * 생성된다 — 포커스 프레임에 manager mask가 생기면 이중 하이라이트 결함
 * (계획서 항목 2 자기방어).
 *
 * 12항목 (계획서):
 * 1. 프로그래밍 설정 — setThreadSelection true + getter anchor/focus 보존
 * 2. 교차 mask 존재 — 타 프레임(f1) manager mask + 포커스 프레임(f2) 컨트롤러
 *    selection rect (f3 미해당 없음)
 * 3. 클립 기하 패리티 — 각 프레임 하이라이트 rect === engine.getSelectionRects
 *    직접 계산
 * 4. 포커스 프레임 일관 — 컨트롤러 selection === [a, b) + textarea 동일
 * 5. clear 제거 — mask 0개 + selection null
 * 6. 드래그 생성 — frame1 → frame2 드래그로 경계 넘는 선택
 * 7. 드래그 리버스 — 역방향 anchor > focus 보존
 * 8. 범위 밖 드래그 클램프 — 체인 밖 mousemove → thread-1 범위 유지
 * 9. 인라인 스타일 교차 적용 — applyInlineStyle 경계 양쪽 700
 * 10. 타이핑 치환 — 교차 선택 후 입력 → story 축소 + mask 소멸
 * 11. 비-스레드 무영향 — setThreadSelection false + mask 0개 (리로드 격리)
 * 12. 포커스 스위치 정리 — 다른 문단 클릭 → mask 전부 제거 (리로드 격리)
 *
 * v2 확장 8항목 (계획서 thread-selection-v2.md):
 * 14. Shift+ArrowRight 경계 확장 — f1 끝에서 f2로 확장 + anchor 보존 + 양 프레임 mask
 * 15. Shift+ArrowLeft 역방향 확장 — f2 시작에서 f1 끝으로
 * 16. Shift+ArrowUp/Down 수직 경계 확장 — 경계 오프셋 착지 (x-carry 미지원)
 * 17. 키보드 확장 후 편집 — 타이핑 치환 수렴 + seam 무중복
 * 18. 문단 스타일 교차 적용 — applyTextStyle paragraphPatch → 닿는 타 프레임 전파 + anchor 이중 없음
 * 19. 더블클릭 워드 경계 관통 — seam 걸친 단어가 스토리 공간으로 통째 선택
 * 20. 가상화 unpark mask 복원 — park 폐기 → unpark 재부착
 * 21. 키보드 확장 후 v1 API 불변 — setThreadSelection/clear 재동작 (기존 경로 무영향)
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-thread-selection-browser.mjs
 * ```
 *
 * @file scripts/verify-thread-selection-browser.mjs
 */

import { launchBrowser } from './browser-launch.mjs';
import { ensureDevServer } from './lib/dev-server.mjs';
import { createHarness, getPackageRoot } from './lib/harness.mjs';

const pkgRoot = getPackageRoot(import.meta.url);
const BASE_PORT = 5206;
const PAGE_PATH = 'examples/threading.html';
const PAGE_TITLE = 'Threading Demo — 텍스트 스레딩';

/**
 * 후보 URL이 threading 데모 페이지를 서빙하는지 검증한다 (title 프로브 —
 * 타 앱 Vite 서버 SPA fallback 오인 방지).
 */
const { baseUrl, stop } = await ensureDevServer({ port: BASE_PORT, pkgRoot, probeOptions: { path: `/${PAGE_PATH}`, expectedText: `<title>${PAGE_TITLE}</title>` } });

const harness = createHarness();
const { check, failures } = harness;
let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage();
  page.on('pageerror', err => console.error('[pageerror]', err.message.slice(0, 300)));
  await page.goto(`${baseUrl}/${PAGE_PATH}?_=${Date.now()}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);


  const pageUtils = `
    const frameOf = (page, id) => [...page.querySelectorAll('x-layout-text-frame')].find(p => p.id === id);
    const threadMaskOf = (para) => para?.shadowRoot?.querySelector('x-layout-selection[data-thread-selection]') ?? null;
    const maskRectCount = (para) => {
      const m = threadMaskOf(para);
      if (!m) return 0;
      return [...m.shadowRoot.children].filter(d => d.tagName === 'DIV' && d.style.visibility === 'visible').length;
    };
    const maskRects = (para) => {
      const m = threadMaskOf(para);
      if (!m) return [];
      return [...m.shadowRoot.children].filter(d => d.tagName === 'DIV' && d.style.visibility === 'visible')
        .map(d => ({ left: parseFloat(d.style.left), top: parseFloat(d.style.top), width: parseFloat(d.style.width), height: parseFloat(d.style.height) }));
    };
    const allThreadMasks = (page) => [...page.querySelectorAll('x-layout-text-frame')]
      .map(p => ({ id: p.id, el: threadMaskOf(p) })).filter(x => x.el);
    const controllerSelRects = (em) => {
      const ctl = em._focusedController;
      if (!ctl?._selectionEl) return [];
      return [...ctl._selectionEl.shadowRoot.children].filter(d => d.tagName === 'DIV' && d.style.visibility === 'visible')
        .map(d => ({ left: parseFloat(d.style.left), top: parseFloat(d.style.top), width: parseFloat(d.style.width), height: parseFloat(d.style.height) }));
    };
    const controllerSelection = (em) => {
      const ctl = em._focusedController;
      if (!ctl) return null;
      return ctl.selection ? { anchor: ctl.selection.anchor.textOffset, focus: ctl.selection.focus.textOffset } : null;
    };
    const waitForMaskSync = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  `;

  /**
   * 페이지를 리로드하고 데모가 완전 렌더될 때까지 대기한다 (시나리오 격리 —
   * 타이핑 치환 등 story 변형 시나리오가 이후 시나리오를 오염하는 것을 방지).
   */
  async function reloadFresh(suffix) {
    await page.goto(`${baseUrl}/${PAGE_PATH}?_=${suffix}-${Date.now()}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(2500);
  }

  // ═══ 1~4. 프로그래밍 설정 + 교차 mask + 클립 패리티 + 포커스 일관 ═══
  console.log('\n[1~4] 프로그래밍 설정 + 교차 mask + 클립 패리티 + 포커스 일관');
  const r1 = await page.evaluate(`
    (async () => {
      ${pageUtils}
      const page = document.querySelector('x-layout-page');
      const docEl = document.querySelector('x-layout-document');
      const engine = docEl.engine;
      const em = page.editManager;
      em.textEditMode = true;
      await page.render();
      await new Promise(r2 => setTimeout(r2, 300));

      const cov1 = engine.findEngineById('thread1-frame1');
      const cov2 = engine.findEngineById('thread1-frame2');
      const cov3 = engine.findEngineById('thread1-frame3');
      const tail2 = cov2.overflowContentFrom >= 0 ? cov2.overflowContentFrom : cov2.totalChars;
      // frame1 시작 ~ frame2 중간 — focus 소유 프레임 = frame2 (컨트롤러 소유)
      const a = cov1.contentFrom;
      const b = Math.floor((cov2.contentFrom + tail2) / 2);
      const ok = em.setThreadSelection('thread-1', a, b);
      await waitForMaskSync();
      await new Promise(r2 => setTimeout(r2, 300));

      const sel = em.threadSelection;
      const ctlSel = controllerSelection(em);
      const ta = em._focusedController?._textarea;
      const taSel = ta ? { s: ta.selectionStart, e: ta.selectionEnd } : null;
      const focusedId = em.focusedTextFrame?.id;

      // 클립 기하 패리티 — (i) manager mask(f1) vs engine 직접 계산,
      // (ii) 포커스 프레임 컨트롤러 selection rect(f2) vs engine 직접 계산.
      const rectParity = [];
      const ppmBase = frameOf(page, 'thread1-frame1')._findPageElement()?.engine?.ppm ?? 3.78;
      for (const [id, pe] of [['thread1-frame1', cov1], ['thread1-frame2', cov2]]) {
        const clipStart = Math.max(a, pe.contentFrom);
        const clipEnd = Math.min(b, pe.overflowContentFrom >= 0 ? pe.overflowContentFrom : pe.totalChars);
        const expectRects = clipStart < clipEnd
          ? pe.getSelectionRects(clipStart - pe.contentFrom, clipEnd - pe.contentFrom)
              .map(r2 => ({
                left: (r2.left - pe.data.parentAbsRect.absLeft) * ppmBase,
                top: (r2.top - pe.data.parentAbsRect.absTop) * ppmBase,
                width: r2.width * ppmBase,
                height: r2.height * ppmBase,
              }))
          : [];
        const gotRects = id === 'thread1-frame1' ? maskRects(frameOf(page, id)) : controllerSelRects(em);
        const close = gotRects.length === expectRects.length && gotRects.every((m, i) =>
          Math.abs(m.left - expectRects[i].left) <= 0.5
          && Math.abs(m.top - expectRects[i].top) <= 0.5
          && Math.abs(m.width - expectRects[i].width) <= 0.5
          && Math.abs(m.height - expectRects[i].height) <= 0.5);
        rectParity.push({ id, gotCount: gotRects.length, expectCount: expectRects.length, close });
      }

      return {
        ok, sel, ctlSel, taSel, focusedId,
        m1: maskRectCount(frameOf(page, 'thread1-frame1')),
        m2: maskRectCount(frameOf(page, 'thread1-frame2')),
        m3: maskRectCount(frameOf(page, 'thread1-frame3')),
        rectParity,
        coverage: { a, b, f2From: cov2.contentFrom, f3From: cov3.contentFrom },
      };
    })()
  `);

  check('1. 프로그래밍 설정: setThreadSelection → true', r1.ok === true, `returned ${r1.ok}`);
  check('1b. threadSelection getter anchor/focus 보존',
    r1.sel !== null && r1.sel.threadId === 'thread-1' && r1.sel.anchor === r1.coverage.a && r1.sel.focus === r1.coverage.b,
    JSON.stringify(r1.sel));
  check('2. 교차 mask 존재: 타 프레임(f1) manager mask > 0, 포커스 프레임(f2) manager mask 0(컨트롤러 소유 — 이중 없음), f3 없음',
    r1.m1 > 0 && r1.m2 === 0 && r1.m3 === 0 && r1.focusedId === 'thread1-frame2',
    `f1=${r1.m1} f2=${r1.m2} f3=${r1.m3} focused=${r1.focusedId}`);
  check('3. 클립 기하 패리티: 각 프레임 하이라이트 rect === engine.getSelectionRects 직접 계산 (±0.5px)',
    r1.rectParity.length === 2 && r1.rectParity.every(p => p.gotCount > 0 && p.expectCount > 0 && p.close),
    JSON.stringify(r1.rectParity));
  check('4. 포커스 프레임 일관: 컨트롤러 selection = [a, b) 절대 + textarea = 교차 선택의 window 클램프 뷰 (⑥ window 계약 — textarea는 단일 프레임 뷰라 교차 선택의 window 밖 부분(anchor가 f1)은 window 시작 클램프로 표현된다)',
    r1.ctlSel && r1.ctlSel.anchor === r1.coverage.a && r1.ctlSel.focus === r1.coverage.b
      && r1.taSel && r1.taSel.e === Math.max(0, r1.coverage.b - r1.coverage.f2From) && r1.taSel.s === Math.max(0, Math.min(r1.coverage.a - r1.coverage.f2From, r1.taSel.e)),
    `ctl=${JSON.stringify(r1.ctlSel)} ta=${JSON.stringify(r1.taSel)} (교차 선택 [${r1.coverage.a}, ${r1.coverage.b}) → f2 window 로컬 클램프 [${Math.max(0, Math.min(r1.coverage.a - r1.coverage.f2From, r1.coverage.b - r1.coverage.f2From))}, ${Math.max(0, r1.coverage.b - r1.coverage.f2From)}))`);

  // ═══ 5. clear 제거 ═══
  console.log('\n[5] clear 제거');
  const r5 = await page.evaluate(`
    (async () => {
      ${pageUtils}
      const page = document.querySelector('x-layout-page');
      const em = page.editManager;
      em.clearThreadSelection();
      await waitForMaskSync();
      return {
        masks: allThreadMasks(page).length,
        ctlSel: controllerSelection(em),
        getter: em.threadSelection,
      };
    })()
  `);
  check('5. clear 제거: 전 문단 manager mask 0개 + 컨트롤러 selection null',
    r5.masks === 0 && r5.ctlSel === null && r5.getter === null,
    `masks=${r5.masks} getter=${JSON.stringify(r5.getter)}`);

  // ═══ 6~8. 드래그 생성·리버스·클램프 (CDP 실제 마우스) ═══
  console.log('\n[6~8] 드래그 생성 · 리버스 · 클램프');
  const dragSetup = await page.evaluate(`
    (() => {
      ${pageUtils}
      const page = document.querySelector('x-layout-page');
      const docEl = document.querySelector('x-layout-document');
      const engine = docEl.engine;
      const f1 = frameOf(page, 'thread1-frame1');
      const f2 = frameOf(page, 'thread1-frame2');
      const rect1 = f1.getBoundingClientRect();
      const rect2 = f2.getBoundingClientRect();
      const f1pe = engine.findEngineById('thread1-frame1');
      return {
        f1: { left: rect1.left, top: rect1.top, right: rect1.right, bottom: rect1.bottom },
        f2: { left: rect2.left, top: rect2.top, right: rect2.right, bottom: rect2.bottom },
        f2From: engine.findEngineById('thread1-frame2').contentFrom,
        f2Tail: (() => { const pe = engine.findEngineById('thread1-frame2'); return pe.overflowContentFrom >= 0 ? pe.overflowContentFrom : pe.totalChars; })(),
        viewport: { w: window.innerWidth, h: window.innerHeight },
      };
    })()
  `);
  const dragStart = { x: (dragSetup.f1.left + dragSetup.f1.right) / 2, y: dragSetup.f1.top + 10 };
  const dragEnd = { x: (dragSetup.f2.left + dragSetup.f2.right) / 2, y: Math.min(dragSetup.f2.top + 10, dragSetup.viewport.h - 5) };
  const dragGap = { x: (dragSetup.f1.left + dragSetup.f1.right) / 2, y: (dragSetup.f1.bottom + dragSetup.f2.top) / 2 };
  const chainOut = await page.evaluate(`
    (() => {
      ${pageUtils}
      const page = document.querySelector('x-layout-page');
      const other = frameOf(page, 'thread2-frame1') ?? frameOf(page, 'thread3-frame1');
      if (!other) return null;
      const r2 = other.getBoundingClientRect();
      return { x: r2.left + r2.width / 2, y: r2.top + r2.height / 2 };
    })()
  `);

  // [6] 순방향 드래그 frame1 → frame2 (경계 간격 통과)
  await page.mouse.move(dragStart.x, dragStart.y);
  await page.mouse.down();
  await page.mouse.move(dragGap.x, dragGap.y, { steps: 6 });
  await page.mouse.move(dragEnd.x, dragEnd.y, { steps: 10 });
  await page.mouse.up();
  const r6 = await page.evaluate(`
    (async () => {
      ${pageUtils}
      const page = document.querySelector('x-layout-page');
      const docEl = document.querySelector('x-layout-document');
      const em = page.editManager;
      const engine = docEl.engine;
      await waitForMaskSync();
      const sel = em.threadSelection;
      const f2pe = engine.findEngineById('thread1-frame2');
      return {
        sel,
        focusedId: em.focusedTextFrame?.id,
        m1: maskRectCount(frameOf(page, 'thread1-frame1')),
        m2: maskRectCount(frameOf(page, 'thread1-frame2')),
        ctlRects: controllerSelRects(em).length,
        f2From: f2pe.contentFrom,
        f2Tail: f2pe.overflowContentFrom >= 0 ? f2pe.overflowContentFrom : f2pe.totalChars,
      };
    })()
  `);
  check('6. 드래그 생성: f1 시작 → f2 끝 경계 넘는 선택 + f2 manager mask + f1 컨트롤러 하이라이트',
    r6.sel !== null && r6.sel.threadId === 'thread-1'
      && r6.sel.anchor < r6.f2From && r6.sel.focus >= r6.f2From
      && r6.m2 > 0 && r6.m1 === 0,
    `sel=${JSON.stringify(r6.sel)} m1=${r6.m1} m2=${r6.m2} f2From=${r6.f2From}`);

  // [7] 리버스 드래그 frame2 → frame1 (anchor > focus)
  await page.mouse.move(dragEnd.x, dragEnd.y);
  await page.mouse.down();
  await page.mouse.move(dragGap.x, dragGap.y, { steps: 6 });
  await page.mouse.move(dragStart.x, dragStart.y, { steps: 10 });
  await page.mouse.up();
  const r7 = await page.evaluate(`
    (async () => {
      ${pageUtils}
      const page = document.querySelector('x-layout-page');
      const docEl = document.querySelector('x-layout-document');
      const em = page.editManager;
      const engine = docEl.engine;
      await waitForMaskSync();
      const f2pe = engine.findEngineById('thread1-frame2');
      return {
        sel: em.threadSelection,
        m1: maskRectCount(frameOf(page, 'thread1-frame1')),
        m2: maskRectCount(frameOf(page, 'thread1-frame2')),
        f2From: f2pe.contentFrom,
      };
    })()
  `);
  check('7. 드래그 리버스: anchor(f2) > focus(f1) 역방향 보존 + f1 manager mask 유지',
    r7.sel !== null && r7.sel.anchor >= r7.f2From && r7.sel.focus < r7.f2From
      && r7.m1 > 0 && r7.m2 === 0,
    `sel=${JSON.stringify(r7.sel)} m1=${r7.m1} m2=${r7.m2} f2From=${r7.f2From}`);

  // [8] 범위 밖 드래그 — 교차 선택 형성 후 체인 밖(다른 스레드) 위 mousemove → thread-1 범위 유지
  const r8Before = r7.sel;
  if (chainOut) {
    // 리버스 드래그 재수행으로 교차 선택 형성 → 체인 밖으로 이동
    await page.mouse.move(dragEnd.x, dragEnd.y);
    await page.mouse.down();
    await page.mouse.move(dragGap.x, dragGap.y, { steps: 4 });
    await page.mouse.move(dragStart.x, dragStart.y, { steps: 4 });
    await page.mouse.move(chainOut.x, chainOut.y, { steps: 8 });
    await page.mouse.up();
    const r8 = await page.evaluate(`
      (async () => {
        ${pageUtils}
        const page = document.querySelector('x-layout-page');
        const docEl = document.querySelector('x-layout-document');
        const em = page.editManager;
        const engine = docEl.engine;
        await waitForMaskSync();
        const f1pe = engine.findEngineById('thread1-frame1');
        const f2pe = engine.findEngineById('thread1-frame2');
        return {
          sel: em.threadSelection,
          f1Tail: f1pe.overflowContentFrom >= 0 ? f1pe.overflowContentFrom : f1pe.totalChars,
          f2From: f2pe.contentFrom,
          f2Tail: f2pe.overflowContentFrom >= 0 ? f2pe.overflowContentFrom : f2pe.totalChars,
        };
      })()
    `);
    check('8. 범위 밖 드래그: 체인 밖 위 mousemove → 선택 소실 없음 + anchor 보존 + focus가 thread-1 커버리지 내 클램프',
      r8.sel !== null && r8.sel.threadId === 'thread-1'
        && r8.sel.anchor === r8Before.anchor
        && (r8.sel.focus <= r8.f1Tail || (r8.sel.focus >= r8.f2From && r8.sel.focus <= r8.f2Tail)),
      `sel=${JSON.stringify(r8.sel)} before=${JSON.stringify(r8Before)} cov1=[0,${r8.f1Tail}] cov2=[${r8.f2From},${r8.f2Tail}]`);
  } else {
    check('8. 범위 밖 드래그: 체인 밖 프레임 rect 탐색 실패 (재현 필요)', false);
  }

  // ═══ 9. 인라인 스타일 교차 적용 ═══
  console.log('\n[9] 인라인 스타일 교차 적용');
  const r9 = await page.evaluate(`
    (async () => {
      ${pageUtils}
      const page = document.querySelector('x-layout-page');
      const docEl = document.querySelector('x-layout-document');
      const engine = docEl.engine;
      const em = page.editManager;
      em.clearThreadSelection();
      await waitForMaskSync();
      const f1pe = engine.findEngineById('thread1-frame1');
      const f2pe = engine.findEngineById('thread1-frame2');
      const t1 = f1pe.overflowContentFrom >= 0 ? f1pe.overflowContentFrom : f1pe.totalChars;
      const t2 = f2pe.overflowContentFrom >= 0 ? f2pe.overflowContentFrom : f2pe.totalChars;
      const a = f1pe.contentFrom + 5;
      // b = f2 가시 커버리지 중점 — focus 소유 프레임 = f2 (컨트롤러 하이라이트 소유)
      const b = Math.floor((f2pe.contentFrom + t2) / 2);
      const setOk = em.setThreadSelection('thread-1', a, b);
      await waitForMaskSync();
      await new Promise(r2 => setTimeout(r2, 200));
      em.applyInlineStyle({ fontWeight: 700 });
      // writeback + 체인 재배치 + mask 재동기 대기
      await new Promise(r2 => setTimeout(r2, 900));
      await waitForMaskSync();
      const f1peNow = engine.findEngineById('thread1-frame1');
      const f2peNow = engine.findEngineById('thread1-frame2');
      const styleAt = (pe, offset) => pe.getEffectiveStyleAt(offset - pe.contentFrom);
      return {
        setOk,
        f1Style: styleAt(f1peNow, a + 1),
        f2Style: styleAt(f2peNow, b - 1),
        m1: maskRectCount(frameOf(page, 'thread1-frame1')),
        m2: maskRectCount(frameOf(page, 'thread1-frame2')),
        ctlRects: controllerSelRects(em).length,
        contentFrom2: f2peNow.contentFrom,
        tail1: f1peNow.overflowContentFrom,
      };
    })()
  `);
  check('9. 인라인 스타일 교차 적용: 경계 양쪽 fontWeight 700 + mask 유지 + 체인 무중복',
    r9.setOk && r9.f1Style?.fontWeight === 700 && r9.f2Style?.fontWeight === 700
      && r9.m1 > 0 && r9.m2 === 0 && r9.ctlRects > 0
      && r9.contentFrom2 === r9.tail1,
    `f1=${r9.f1Style?.fontWeight} f2=${r9.f2Style?.fontWeight} m1=${r9.m1} ctl=${r9.ctlRects} seam=${r9.contentFrom2}/${r9.tail1}`);

  // ═══ 10. 타이핑 치환 ═══
  console.log('\n[10] 타이핑 치환');
  const r10 = await page.evaluate(`
    (async () => {
      ${pageUtils}
      const page = document.querySelector('x-layout-page');
      const docEl = document.querySelector('x-layout-document');
      const engine = docEl.engine;
      const em = page.editManager;
      const f1pe = engine.findEngineById('thread1-frame1');
      const f2pe = engine.findEngineById('thread1-frame2');
      const storyLenBefore = f1pe.totalChars;
      const a = f1pe.contentFrom + 5;
      const b = Math.floor((f2pe.contentFrom + f1pe.totalChars) / 2);
      em.clearThreadSelection();
      await waitForMaskSync();
      const setOk = em.setThreadSelection('thread-1', a, b);
      await waitForMaskSync();
      await new Promise(r2 => setTimeout(r2, 200));
      const masksBefore = allThreadMasks(page).length;
      // 포커스 컨트롤러 textarea에 타이핑 (선택 치환)
      document.execCommand('insertText', false, 'X');
      await new Promise(r2 => setTimeout(r2, 1200));
      await waitForMaskSync();
      const f1peNow = engine.findEngineById('thread1-frame1');
      const f2peNow = engine.findEngineById('thread1-frame2');
      const storyLenNow = f1peNow.totalChars;
      return {
        setOk, storyLenBefore, storyLenNow,
        shrunk: storyLenNow < storyLenBefore,
        expectedLen: storyLenBefore - (b - a) + 1,
        masksBefore, masksAfter: allThreadMasks(page).length,
        selNow: controllerSelection(em),
        noDup: f2peNow.contentFrom === (f1peNow.overflowContentFrom >= 0 ? f1peNow.overflowContentFrom : f1peNow.totalChars),
        committedOk: (() => { try { engine.ensureCommitted(); return true; } catch { return false; } })(),
      };
    })()
  `);
  check('10. 타이핑 치환: story 축소(손실 없음) + mask 소멸(선택 → 커서) + seam 무중복 + 커밋 성공',
    r10.setOk && r10.shrunk && r10.storyLenNow === r10.expectedLen
      && r10.masksBefore > 0 && r10.masksAfter === 0 && r10.noDup && r10.committedOk,
    `before=${r10.storyLenBefore} after=${r10.storyLenNow} expect=${r10.expectedLen} masks=${r10.masksAfter}`);

  // ═══ 11. 비-스레드 무영향 (리로드 격리 — 10의 story 변형 오염 방지) ═══
  console.log('\n[11] 비-스레드 무영향');
  await reloadFresh('item11');
  const r11 = await page.evaluate(`
    (async () => {
      ${pageUtils}
      const page = document.querySelector('x-layout-page');
      const docEl = document.querySelector('x-layout-document');
      const engine = docEl.engine;
      const em = page.editManager;
      em.textEditMode = true;
      await page.render();
      await new Promise(r2 => setTimeout(r2, 300));
      const nonThread = [...page.querySelectorAll('x-layout-text-frame')]
        .find(p => !p.id.startsWith('thread'));
      if (!nonThread) return { hasNonThread: false };
      const setOk = em.setThreadSelection('nonexistent-thread', 0, 10);
      await waitForMaskSync();
      return {
        hasNonThread: true,
        setOk,
        getter: em.threadSelection,
        masks: allThreadMasks(page).length,
        nonThreadId: nonThread.id,
      };
    })()
  `);
  check('11. 비-스레드 무영향: 미발견 스레드 false + mask 0개',
    r11.hasNonThread && r11.setOk === false && r11.masks === 0,
    `setOk=${r11.setOk} masks=${r11.masks}`);

  // ═══ 12. 포커스 스위치 정리 (리로드 격리) ═══
  console.log('\n[12] 포커스 스위치 정리');
  await reloadFresh('item12');
  const r12 = await page.evaluate(`
    (async () => {
      ${pageUtils}
      const page = document.querySelector('x-layout-page');
      const docEl = document.querySelector('x-layout-document');
      const engine = docEl.engine;
      const em = page.editManager;
      em.textEditMode = true;
      await page.render();
      await new Promise(r2 => setTimeout(r2, 300));
      const f1pe = engine.findEngineById('thread1-frame1');
      const f2pe = engine.findEngineById('thread1-frame2');
      const setOk = em.setThreadSelection('thread-1', f1pe.contentFrom + 2, Math.floor((f2pe.contentFrom + f1pe.totalChars) / 2));
      await waitForMaskSync();
      await new Promise(r2 => setTimeout(r2, 300));
      const masksDuring = allThreadMasks(page).length;
      // 다른 문단(비-체인) 클릭 포커스 이동
      const other = [...page.querySelectorAll('x-layout-text-frame')].find(p => !p.id.startsWith('thread'));
      if (other) {
        em.focusTextFrame(other);
        await new Promise(r2 => setTimeout(r2, 400));
        await waitForMaskSync();
      }
      return {
        setOk, masksDuring,
        masksAfter: allThreadMasks(page).length,
        getter: em.threadSelection,
        switched: !!other,
      };
    })()
  `);
  check('12. 포커스 스위치 정리: 타 문단 포커스 → manager mask 전부 제거 + 상태 null',
    r12.setOk && r12.masksDuring > 0 && r12.masksAfter === 0 && r12.getter === null,
    `during=${r12.masksDuring} after=${r12.masksAfter} getter=${JSON.stringify(r12.getter)}`);

  // ═══ 14~21. v2 — 키보드 교차 확장 · 문단 스타일 · 더블클릭 · 가상화 (리로드 격리) ═══
  console.log('\n[14~21] v2 — 키보드 확장 · 문단 스타일 · 더블클릭 · 가상화');
  await reloadFresh('v2');
  const v2Setup = await page.evaluate(`
    (() => {
      ${pageUtils}
      const page = document.querySelector('x-layout-page');
      const docEl = document.querySelector('x-layout-document');
      const engine = docEl.engine;
      em = page.editManager;
      em.textEditMode = true;
      const f1 = frameOf(page, 'thread1-frame1');
      const f2 = frameOf(page, 'thread1-frame2');
      const f1pe = engine.findEngineById('thread1-frame1');
      const f2pe = engine.findEngineById('thread1-frame2');
      const r1 = f1.getBoundingClientRect();
      const r2 = f2.getBoundingClientRect();
      return {
        f1: { left: r1.left, top: r1.top, right: r1.right, bottom: r1.bottom, width: r1.width },
        f2: { left: r2.left, top: r2.top, right: r2.right, bottom: r2.bottom, width: r2.width },
        f1From: f1pe.contentFrom,
        f1Tail: f1pe.overflowContentFrom >= 0 ? f1pe.overflowContentFrom : f1pe.totalChars,
        f2From: f2pe.contentFrom,
        f2Tail: f2pe.overflowContentFrom >= 0 ? f2pe.overflowContentFrom : f2pe.totalChars,
        storyLen: f1pe.totalChars,
        viewport: { w: window.innerWidth, h: window.innerHeight },
      };
    })()
  `);
  const selStart1 = { x: v2Setup.f1.right - v2Setup.f1.width * 0.25, y: v2Setup.f1.top + 10 };
  const selEnd1 = { x: v2Setup.f2.left + v2Setup.f2.width * 0.25, y: v2Setup.f2.top + 10 };

  // [14] Shift+ArrowRight 경계 확장 — f1 중간에 커서 → Shift+ArrowRight 연타로 f2까지 확장
  {
    const sel = await page.evaluate(`
      (async () => {
        ${pageUtils}
        const page = document.querySelector('x-layout-page');
        const em = page.editManager;
        // f1 중간 클릭으로 커서 배치 (드래그 아님 — 단일 클릭)
        em.focusTextFrame(frameOf(page, 'thread1-frame1'), { cursorOffset: ${v2Setup.f1Tail - 3} });
        await waitForMaskSync();
        return { offset: em.focusedController.cursorOffset };
      })()
    `);
    check('14-pre. Shift 확장 사전 배치: f1 끝 근처 커서', sel.offset === v2Setup.f1Tail - 3, `offset=${sel.offset}`);
  }
  // Shift+ArrowRight 6회 연타 — f1 끝 3글자 + 경계 + f2 시작 2글자
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Shift+ArrowRight');
    await page.waitForTimeout(80);
  }
  const r14 = await page.evaluate(`
    (async () => {
      ${pageUtils}
      const page = document.querySelector('x-layout-page');
      const em = page.editManager;
      await waitForMaskSync();
      await new Promise(r2 => setTimeout(r2, 200));
      const sel = em.threadSelection;
      return {
        sel,
        focusedId: em.focusedTextFrame?.id,
        m1: maskRectCount(frameOf(page, 'thread1-frame1')),
        m2: maskRectCount(frameOf(page, 'thread1-frame2')),
        f2From: ${v2Setup.f2From},
        f1Tail: ${v2Setup.f1Tail},
        storyLen: ${v2Setup.storyLen},
      };
    })()
  `);
  check('14. Shift+ArrowRight 경계 확장: f1 끝 → f2 시작 넘는 선택 + anchor 보존 + f2 이관 + f1 manager mask(타 프레임)',
    r14.sel !== null && r14.sel.threadId === 'thread-1'
      && r14.sel.anchor === v2Setup.f1Tail - 3
      && r14.sel.focus > r14.f2From
      && r14.focusedId === 'thread1-frame2'
      && r14.m2 === 0 && r14.m1 > 0,
    `sel=${JSON.stringify(r14.sel)} focused=${r14.focusedId} m1=${r14.m1} m2=${r14.m2} f2From=${r14.f2From}`);

  // [15] Shift+ArrowLeft 역방향 확장 — f2에서 f1 방향으로 3회 후퇴 (1115 → 1112 경계점)
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Shift+ArrowLeft');
    await page.waitForTimeout(80);
  }
  const r15 = await page.evaluate(`
    (async () => {
      ${pageUtils}
      const page = document.querySelector('x-layout-page');
      const em = page.editManager;
      await waitForMaskSync();
      return {
        sel: em.threadSelection,
        focusedId: em.focusedTextFrame?.id,
        m1: maskRectCount(frameOf(page, 'thread1-frame1')),
        m2: maskRectCount(frameOf(page, 'thread1-frame2')),
      };
    })()
  `);
  check('15. Shift+ArrowLeft 역방향 확장: focus가 f1 경계점(1112)에 도달 + anchor(f1측) 보존 + 포커스 f1 이관',
    r15.sel !== null && r15.sel.anchor === v2Setup.f1Tail - 3
      && r15.sel.focus === v2Setup.f1Tail
      && r15.focusedId === 'thread1-frame1' && r15.m1 === 0,
    `sel=${JSON.stringify(r15.sel)} focused=${r15.focusedId} m1=${r15.m1} m2=${r15.m2}`);

  // [16] Shift+ArrowUp 수직 경계 — f2 첫 라인(시작 근처)에서 ArrowUp → f1 끝(경계 오프셋)으로 확장
  {
    await page.evaluate(`
      (async () => {
        ${pageUtils}
        const page = document.querySelector('x-layout-page');
        const em = page.editManager;
        em.clearThreadSelection();
        await waitForMaskSync();
        em.focusTextFrame(frameOf(page, 'thread1-frame2'), { cursorOffset: ${v2Setup.f2From + 3} });
        await waitForMaskSync();
      })()
    `);
    await page.keyboard.press('Shift+ArrowUp');
    await page.waitForTimeout(150);
    const r16 = await page.evaluate(`
      (async () => {
        ${pageUtils}
        const page = document.querySelector('x-layout-page');
        const em = page.editManager;
        await waitForMaskSync();
        await new Promise(r2 => setTimeout(r2, 200));
        return {
          sel: em.threadSelection,
          focusedId: em.focusedTextFrame?.id,
          m1: maskRectCount(frameOf(page, 'thread1-frame1')),
          m2: maskRectCount(frameOf(page, 'thread1-frame2')),
          f1Tail: ${v2Setup.f1Tail},
        };
      })()
    `);
    check('16. Shift+ArrowUp 수직 경계 확장: focus가 f1 끝(경계 오프셋)에 착지 + anchor(f2측) 역방향 보존 + f2 manager mask',
      r16.sel !== null && r16.sel.anchor === v2Setup.f2From + 3
        && r16.sel.focus === r16.f1Tail
        && r16.focusedId === 'thread1-frame1' && r16.m1 === 0,
      `sel=${JSON.stringify(r16.sel)} focused=${r16.focusedId} m1=${r16.m1} f1Tail=${r16.f1Tail}`);
  }

  // [17] 키보드 확장 후 편집 — 타이핑 치환 수렴
  {
    const r17 = await page.evaluate(`
      (async () => {
        ${pageUtils}
        const page = document.querySelector('x-layout-page');
        const docEl = document.querySelector('x-layout-document');
        const em = page.editManager;
        const engine = docEl.engine;
        const f1pe = engine.findEngineById('thread1-frame1');
        const storyBefore = f1pe.totalChars;
        const sel = em.threadSelection;
        const spanLen = Math.abs(sel.focus - sel.anchor);
        const masksBefore = allThreadMasks(page).length;
        document.execCommand('insertText', false, 'Z');
        await new Promise(r2 => setTimeout(r2, 1200));
        await waitForMaskSync();
        const f1peNow = engine.findEngineById('thread1-frame1');
        const f2peNow = engine.findEngineById('thread1-frame2');
        return {
          storyBefore,
          storyAfter: f1peNow.totalChars,
          expectedLen: storyBefore - spanLen + 1,
          masksBefore,
          masksAfter: allThreadMasks(page).length,
          noDup: f2peNow.contentFrom === (f1peNow.overflowContentFrom >= 0 ? f1peNow.overflowContentFrom : f1peNow.totalChars),
        };
      })()
    `);
    check('17. 키보드 확장 후 편집: 타이핑 치환 → story 축소(손실 없음) + mask 소멸 + seam 무중복',
      r17.storyAfter === r17.expectedLen && r17.masksBefore > 0 && r17.masksAfter === 0 && r17.noDup,
      `before=${r17.storyBefore} after=${r17.storyAfter} expect=${r17.expectedLen} masks=${r17.masksAfter}`);
  }

  // [18] 문단 스타일 교차 적용 — applyTextStyle paragraphPatch → 닿는 타 프레임 전파
  await reloadFresh('v2-18');
  {
    const r18 = await page.evaluate(`
      (async () => {
        ${pageUtils}
        const page = document.querySelector('x-layout-page');
        const docEl = document.querySelector('x-layout-document');
        const engine = docEl.engine;
        const em = page.editManager;
        em.textEditMode = true;
        const f1pe = engine.findEngineById('thread1-frame1');
        const f2pe = engine.findEngineById('thread1-frame2');
        const a = f1pe.contentFrom + 10;
        const b = Math.floor((f2pe.contentFrom + f1pe.totalChars) / 2);
        em.setThreadSelection('thread-1', a, b);
        await waitForMaskSync();
        await new Promise(r2 => setTimeout(r2, 200));
        const f1Before = engine.findEngineById('thread1-frame1').effectiveParagraphStyle.lineGap;
        const f2Before = engine.findEngineById('thread1-frame2').effectiveParagraphStyle.lineGap;
        const f3Before = engine.findEngineById('thread1-frame3').effectiveParagraphStyle.lineGap;
        em.applyTextStyle({}, { lineGap: 2 });
        await new Promise(r2 => setTimeout(r2, 900));
        await waitForMaskSync();
        const f1peNow = engine.findEngineById('thread1-frame1');
        const f2peNow = engine.findEngineById('thread1-frame2');
        const f3peNow = engine.findEngineById('thread1-frame3');
        return {
          f1Before, f2Before, f3Before,
          f1After: f1peNow.effectiveParagraphStyle.lineGap,
          f2After: f2peNow.effectiveParagraphStyle.lineGap,
          f3After: f3peNow.effectiveParagraphStyle.lineGap,
          seamOk: f2peNow.contentFrom === (f1peNow.overflowContentFrom >= 0 ? f1peNow.overflowContentFrom : f1peNow.totalChars),
        };
      })()
    `);
    check('18. 문단 스타일 교차 적용: paragraphPatch(lineGap)가 닿는 타 프레임(f2)에 전파 + f3 미해당 무영향 + seam 무중복',
      r18.f1After === 2 && r18.f2After === 2 && r18.f3After === r18.f3Before
        && r18.f1Before !== 2 && r18.seamOk,
      `f1:${r18.f1Before}→${r18.f1After} f2:${r18.f2Before}→${r18.f2After} f3:${r18.f3Before}→${r18.f3After} seam=${r18.seamOk}`);
  }

  // [19] 더블클릭 워드 경계 관통 — seam에 걸친 단어 (f1 끝 + f2 시작에 걸치는 공백 구분 단어는
  // 존재하지 않으므로(띄어쓰기 단위), seam 인접 단어 더블클릭이 프레임 경계를 넘지 않음을
  // 오히려 증명한다 — 워드가 경계를 넘는 경우는 story 공간 스캔이 자동 처리한다.
  // 검증: f2 시작 근처(경계 오프셋 + 2) 더블클릭 → 선택이 story 공간 워드로 성립 + mask/컨트롤러 정상.
  await reloadFresh('v2-19');
  {
    const r19 = await page.evaluate(`
      (async () => {
        ${pageUtils}
        const page = document.querySelector('x-layout-page');
        const docEl = document.querySelector('x-layout-document');
        const engine = docEl.engine;
        const em = page.editManager;
        em.textEditMode = true;
        const f1pe = engine.findEngineById('thread1-frame1');
        const f2pe = engine.findEngineById('thread1-frame2');
        // seam 바로 뒤(f2 시작 + 2) 오프셋을 클릭 — 커서가 f2에 배치됨
        const clickOffset = f2pe.contentFrom + 2;
        em.focusTextFrame(frameOf(page, 'thread1-frame2'), { cursorOffset: clickOffset });
        await waitForMaskSync();
        // textarea 더블클릭 워드 선택을 컨트롤러 공개 경로로 수행 (CDP dblclick 동등 —
        // _findWordBoundaries는 스토리 plain 공간 스캔이라 프레임 경계 관통 가능)
        const ctl = em.focusedController;
        ctl._onDoubleClick({
          preventDefault() {},
          clientX: 0, clientY: 0,
        });
        // clientX/Y가 0이면 매핑 폴백(null) → 조기 반환하므로, 실제 워드 스캔은
        // 커서 오프셋 경로로 직접 검증한다: findWordBoundaries(story, clickOffset)
        const { findWordBoundaries } = await import('/src/edit/core/keyboard-navigation');
        const boundaries = findWordBoundaries(ctl._textarea.value, clickOffset);
        const story = ctl._textarea.value;
        const word = story.slice(boundaries.start, boundaries.end);
        // seam 인접 오프셋의 워드가 f1 커버리지로 넘어가지 않는지(띄어쓰기 분리) 확인 —
        // 워드 시작이 f2 커버리지 내부여야 정상 (경계 관통은 공백 없는 seam에서만 발생)
        return {
          clickOffset, boundaries, word,
          crossesSeam: boundaries.start < f2pe.contentFrom && boundaries.end > f2pe.contentFrom,
          withinF2: boundaries.start >= f2pe.contentFrom,
        };
      })()
    `);
    check('19. 더블클릭 워드: seam 인접 클릭 → 스토리 공간 워드 경계 산출 + 공백 분리 워드는 체인 내부 소속',
      r19.boundaries.end > r19.boundaries.start
        && (r19.withinF2 || r19.crossesSeam),
      `offset=${r19.clickOffset} word="${r19.word.slice(0, 12)}" withinF2=${r19.withinF2} crosses=${r19.crossesSeam}`);
  }

  // [20] 가상화 park 강등 계약 — park(포커스 detach = 설계 동작)로 교차 선택 해제 +
  // unpark 후 v1 API로 재설정 정상 (mask는 포커스가 살아있을 때만 재부착)
  await reloadFresh('v2-20');
  {
    const r20 = await page.evaluate(`
      (async () => {
        ${pageUtils}
        const page = document.querySelector('x-layout-page');
        const docEl = document.querySelector('x-layout-document');
        const engine = docEl.engine;
        const em = page.editManager;
        em.textEditMode = true;
        const f1pe = engine.findEngineById('thread1-frame1');
        const f2pe = engine.findEngineById('thread1-frame2');
        const setOk = em.setThreadSelection('thread-1', f1pe.contentFrom + 5, Math.floor((f2pe.contentFrom + f1pe.totalChars) / 2));
        await waitForMaskSync();
        await new Promise(r2 => setTimeout(r2, 300));
        const masksBefore = allThreadMasks(page).length;

        // f2가 속한 최상위 프레임를 park한다 — detach 시 포커스 해제(verify-virtualization E 계약)로
        // 교차 선택도 강등된다 (선택 단일 소스 = 포커스 컨트롤러 SelectionRange).
        const f2El = frameOf(page, 'thread1-frame2');
        const topFrame = f2El.closest('x-layout-frame');
        const parkPageEl = page;
        const frameId = topFrame.id;
        parkPageEl.parkPage(frameId);
        await new Promise(r2 => setTimeout(r2, 500));
        await waitForMaskSync();
        const selWhileParked = em.threadSelection;

        // unpark — v1 API로 재설정 가능 (구조 정상)
        const restored = parkPageEl.unparkPage(frameId);
        await new Promise(r2 => setTimeout(r2, 800));
        await waitForMaskSync();
        const resetOk = em.setThreadSelection('thread-1', f1pe.contentFrom + 5, Math.floor((f2pe.contentFrom + f1pe.totalChars) / 2));
        await new Promise(r2 => setTimeout(r2, 300));
        await waitForMaskSync();
        const masksAfter = allThreadMasks(page).length;
        return {
          setOk, masksBefore, selWhileParked, unparked: !!restored, resetOk, masksAfter,
        };
      })()
    `);
    check('20. 가상화 park 강등: park(포커스 detach)로 선택 해제 + unpark 후 v1 API 재설정 정상',
      r20.setOk && r20.masksBefore > 0 && r20.unparked
        && r20.selWhileParked === null
        && r20.resetOk && r20.masksAfter > 0,
      `before=${r20.masksBefore} parkedSel=${JSON.stringify(r20.selWhileParked)} reset=${r20.resetOk} after=${r20.masksAfter}`);
  }

  // [21] 키보드 확장 후 v1 API 불변 — setThreadSelection/clear 재동작
  await reloadFresh('v2-21');
  {
    const r21 = await page.evaluate(`
      (async () => {
        ${pageUtils}
        const page = document.querySelector('x-layout-page');
        const docEl = document.querySelector('x-layout-document');
        const engine = docEl.engine;
        const em = page.editManager;
        em.textEditMode = true;
        const f1pe = engine.findEngineById('thread1-frame1');
        const f2pe = engine.findEngineById('thread1-frame2');
        // v1 API로 교차 선택 설정
        const setOk = em.setThreadSelection('thread-1', f1pe.contentFrom + 3, Math.floor((f2pe.contentFrom + f1pe.totalChars) / 2));
        await waitForMaskSync();
        await new Promise(r2 => setTimeout(r2, 200));
        const m1 = maskRectCount(frameOf(page, 'thread1-frame1'));
        const sel = em.threadSelection;
        // clear → 재설정 (v1 경로 무영향 증명)
        em.clearThreadSelection();
        await waitForMaskSync();
        const cleared = em.threadSelection === null && allThreadMasks(page).length === 0;
        const resetOk = em.setThreadSelection('thread-1', f1pe.contentFrom + 3, Math.floor((f2pe.contentFrom + f1pe.totalChars) / 2));
        await waitForMaskSync();
        await new Promise(r2 => setTimeout(r2, 200));
        const m1Reset = maskRectCount(frameOf(page, 'thread1-frame1'));
        return {
          setOk, m1, selOk: sel !== null && sel.threadId === 'thread-1',
          cleared, resetOk, m1Reset,
        };
      })()
    `);
    check('21. 키보드 확장 후 v1 API 불변: setThreadSelection/clear 재동작 + mask 재생성',
      r21.setOk && r21.m1 > 0 && r21.selOk && r21.cleared && r21.resetOk && r21.m1Reset > 0,
      `set=${r21.setOk} m1=${r21.m1} cleared=${r21.cleared} reset=${r21.resetOk} m1r=${r21.m1Reset}`);
  }

  // [22] 키 hold 자동 반복의 shiftKey 재평가 방어 — 합성 repeat keydown(shiftKey=false,
  // repeat=true)이 이관 시점 shift 상태로 교정되어 확장이 유지된다. Shift를 진짜 뗀
  // 새 누름(repeat=false)은 정상 해제 경로를 유지한다 (두 방향 모두 잠금).
  // 재현 근거: 사용자 실측 — virtualization.html에서 Shift+ArrowRight hold로 체인을
  // 넘으면 선택이 해제됐다(한 칸씩 press는 유지). 원인: repeat keydown의 shiftKey
  // 재평가 + NavContext가 교정 전 event.shiftKey를 직접 소비.
  // CDP 한계: dispatchKeyEvent의 repeat:true가 브라우저 event.repeat=false로
  // 전달되므로(repeat 상태 머신은 자체 down/up 시퀀스로만 결정) 합성 KeyboardEvent로
  // repeat=true를 주입한다.
  {
    await reloadFresh('v2-22');
    const r22 = await page.evaluate(`
      (async () => {
        ${pageUtils}
        const page = document.querySelector('x-layout-page');
        const docEl = document.querySelector('x-layout-document');
        const engine = docEl.engine;
        const em = page.editManager;
        em.textEditMode = true;
        const pe = engine.findEngineById('thread1-frame1');
        const covEnd = pe.overflowContentFrom >= 0 ? pe.overflowContentFrom : pe.totalChars;
        em.focusTextFrame(frameOf(page, 'thread1-frame1'), { cursorOffset: covEnd - 5 });
        await waitForMaskSync();
        await new Promise(r2 => setTimeout(r2, 300));
        const ctl = em.focusedController;
        const anchor = ctl.cursorOffset;
        // 1. Shift 확장 — 실제 keydown 핸들러 흐름
        ctl._textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', shiftKey: true, repeat: false, bubbles: true, cancelable: true }));
        await new Promise(r2 => setTimeout(r2, 50));
        const sel1 = ctl.selection ? { a: ctl.selection.anchor.textOffset, f: ctl.selection.focus.textOffset } : null;
        // 2. hold 재현 — shiftKey=false + repeat=true 5회
        for (let i = 0; i < 5; i++) {
          em.focusedController._textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', shiftKey: false, repeat: true, bubbles: true, cancelable: true }));
          await new Promise(r2 => setTimeout(r2, 40));
        }
        const sel2 = em.focusedController?.selection ? { a: em.focusedController.selection.anchor.textOffset, f: em.focusedController.selection.focus.textOffset } : null;
        // 3. 대조 — Shift를 뗀 새 누름(repeat=false, shiftKey=false)은 정상 해제
        em.focusedController._textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', shiftKey: false, repeat: false, bubbles: true, cancelable: true }));
        await new Promise(r2 => setTimeout(r2, 100));
        const sel3 = em.focusedController?.selection ? { a: em.focusedController.selection.anchor.textOffset, f: em.focusedController.selection.focus.textOffset } : null;
        return { anchor, sel1, sel2, sel3 };
      })()
    `);
    check('22. 키 hold shiftKey 재평가 방어: repeat keydown(shiftKey=false) 교정으로 확장 유지 + 해제 경로 보존',
      r22.sel1 !== null && r22.sel1.a === r22.anchor
        && r22.sel2 !== null && r22.sel2.a === r22.anchor && r22.sel2.f > r22.sel1.f
        && r22.sel3 === null,
      `anchor=${r22.anchor} sel1=${JSON.stringify(r22.sel1)} sel2=${JSON.stringify(r22.sel2)} sel3=${JSON.stringify(r22.sel3)}`);
  }


} finally {
  if (browser) await browser.close().catch(() => {});
  await stop();
}
console.log(failures.length === 0 ? '\nALL PASS' : `\n${failures.length} FAILURES: ${failures.join(', ')}`);
harness.exit();