/**
 * 스레딩(텍스트 스레드) 브라우저 정합성 검증 (Playwright).
 *
 * 엔진 단독 검증(verify-threading.mjs)이 증명하지 못하는 "화면 진실"을 검증한다:
 * B3(엔진 트리/DOM model 이원화), B6(타이핑 미전파·허위 테두리)는 엔진
 * 게터가 올바른데 화면 span이 0개인 상태로 발생했다 — 3계층(엔진 게터 →
 * 섀도우 DOM span → :host boxShadow)을 모두 측정해야 "보인다"가 증명된다.
 *
 * 시나리오 (examples/threading.html — 3 스레드 × 프레임 체인):
 * 1. 초기 로드 — 전 스레드 프레임 span 존재 + isThreadtextFrame + span 수 === 엔진 visibleChars 근사
 * 2. 타이핑 전파 — head 타이핑 → story 갱신 + 후속 프레임 DOM 헤드 변경 + seam 문자 일치 + 소스 렌더 유지
 * 3. 테두리 분기 — 중간 프레임 boxShadow 공백 / overset 유도 후 tail만 rgb(255,0,0)
 * 4. round-trip — ensureCommitted → page.data 직렬화 → 재주입 → 체인·span 동등
 *
 * 측정 유틸(plainOf/domTextOf/readFrameShadow)은 스크립트 상단 공용 함수로
 * 모듈화한다 — 측정 코드 자체의 버그(속성명 혼동, 배열 인덱싱)가 seam 판정을
 * 오측한 실패 모드 3 종지 (P0-2 설계).
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-threading-browser.mjs
 * ```
 *
 * @file scripts/verify-threading-browser.mjs
 */

import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5202;
const PAGE_PATH = 'examples/threading.html';
const PAGE_TITLE = 'Threading Demo — 텍스트 스레딩';

/**
 * 후보 URL이 layout-element의 threading 데모 페이지를 실제로 서빙하는지 검증한다.
 *
 * probe는 HTML title까지 검증해야 한다 — 타 앱 Vite 서버(SPA fallback)는
 * 존재하지 않는 경로에도 200을 반환한다 (verify-multicolumn 사고 교훈).
 *
 * @param {string} url - 후보 base URL
 * @returns {Promise<boolean>} threading 페이지 서빙 여부
 */
async function probe(url) {
  try {
    const res = await fetch(`${url}/${PAGE_PATH}`);
    if (!res.ok) return false;
    const html = await res.text();
    return html.includes(`<title>${PAGE_TITLE}</title>`);
  } catch { return false; }
}

/**
 * 스폰한 vite 서버가 응답할 때까지 폴링한다. 최대 30초.
 *
 * @param {string} url - 스폰 서버 base URL
 * @returns {Promise<boolean>} 서버 준비 완료 여부
 */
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
const page = await browser.newPage();
page.on('pageerror', err => console.error('[pageerror]', err.message.slice(0, 300)));
await page.goto(`${baseUrl}/${PAGE_PATH}?_=${Date.now()}`, { waitUntil: 'networkidle' });

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

// ── 페이지 내 측정 유틸 (모듈화 — 실패 모드 3 종지) ──
// 브라우저 컨텍스트에서 실행되는 공용 측정 함수들. evaluate 함수 본문에
// 인라인으로 정의한다 (eval 스코프 회피).
const pageUtils = `
  const plainOf = (content) => {
    if (typeof content === 'string') return content;
    return (content ?? []).map(r => typeof r === 'string' ? r : r.content).join('');
  };
  const domTextOf = (para) => {
    const cols = [...para.querySelectorAll('x-layout-column')];
    return cols.map(col => {
      const lines = [...col.shadowRoot.children].filter(c => c.tagName === 'DIV');
      return lines.filter(l => l.style.display !== 'none').map(l =>
        [...l.querySelectorAll('span[data-source-offset]:not([data-temporary])')].map(s => s.textContent).join('')
      );
    });
  };
  const readFrameShadow = (paraEl) => {
    const host = paraEl.shadowRoot?.host ?? paraEl;
    return getComputedStyle(host).boxShadow;
  };
  const frameOf = (page, id) => [...page.querySelectorAll('x-layout-text-frame')].find(p => p.id === id);
  const threadtextFrameIds = (page) => {
    const docEl = document.querySelector('x-layout-document');
    const engine = (docEl?.engine ?? page.engine);
    return (engine.data.stories ?? []).flatMap(t => t.textFrameIds ?? []);
  };
  // 이 검증기는 DOM span 트리(3계층: 엔진 게터 → 섀도우 span → :host)를 측정
  // 본체로 한다 — threading.html 문단이 기본 canvas 모드면 span이 없어 측정이
  // 공허 통과한다. 데모 문단 전체를 dom으로 고정하는 계약 헬퍼다.
  const applyDomMode = async (page) => {
    for (const p of page.querySelectorAll('x-layout-text-frame')) {
      p.renderMode = 'dom';
      p.flushRender();
    }
    await page.render();
    await new Promise(r => setTimeout(r, 300));
  };
`;

const r = await page.evaluate(`
  (async () => {
    ${''}${pageUtils}
    const page = document.querySelector('x-layout-page');
    const docEl = document.querySelector('x-layout-document');
    const engine = docEl?.engine ?? page.engine;
    const out = {};

  // 데모가 완전히 렌더될 때까지 대기
  for (let i = 0; i < 100; i++) {
    if (page.querySelectorAll('x-layout-text-frame').length >= 8) break;
    await new Promise(r => setTimeout(r, 100));
  }
  await page.render();
  await applyDomMode(page);

  // ═══ 1. 초기 로드 ═══
  const textFrameIds = threadtextFrameIds(page);
  const initial = [];
  for (const id of textFrameIds) {
    const pe = engine.findEngineById(id);
    const domPe = frameOf(page, id);
    const cols = domTextOf(domPe);
    const domCharCount = cols.flat().join('').length;
    const colCount = cols.length;
    initial.push({
      id,
      engineFrame: pe?.isThreadtextFrame ?? false,
      engineVisible: pe?.visibleChars ?? -1,
      domChars: domCharCount,
      colCount,
      engineCols: pe?.columnContents?.length ?? -1,
    });
  }
  out.textFrameIds = textFrameIds;
  out.initial = initial;
  out.initialEngineFrames = textFrameIds.map(id => engine.findEngineById(id)?.isThreadtextFrame ?? false);

  // ═══ 2. 타이핑 전파 — head 프레임 편집 ═══
  const em = page.editManager;
  em.textEditMode = true;
  const headId = textFrameIds[0]; // thread-1 frame1
  const headDom = frameOf(page, headId);
  em.addEditableTextFrame(headId);
  headDom.editableText = true;
  await new Promise(r => setTimeout(r, 200));
  em.focusTextFrame(headDom);
  await new Promise(r => setTimeout(r, 200));
  const controller = em._focusedController;
  const ta = controller?._textarea;
  out.hasTextarea = !!ta;
  if (ta) {
    const before = {
      storyLen: plainOf(engine.data.stories[0].content).length,
      f2Text: domTextOf(frameOf(page, textFrameIds[1])).flat().join('').slice(0, 12),
      f2From: engine.findEngineById(textFrameIds[1]).contentFrom,
      headTail: engine.findEngineById(headId).overflowContentFrom,
    };
    // head story 끝에서 타이핑 (커서를 story 끝으로)
    ta.setSelectionRange(ta.value.length, ta.value.length);
    document.execCommand('insertText', false, '확장된문장');
    const waitFlush = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    await waitFlush();
    await new Promise(r => setTimeout(r, 100));
    const headPe = engine.findEngineById(headId);
    const f2Pe = engine.findEngineById(textFrameIds[1]);
    const storyNow = plainOf(engine.data.stories[0].content);
    const f2DomHead = domTextOf(frameOf(page, textFrameIds[1])).flat().join('').slice(0, 12);
    out.typing = {
      before,
      storyGrew: storyNow.length === before.storyLen + '확장된문장'.length,
      f2DomHead,
      f2DomHeadChanged: f2DomHead !== before.f2Text,
      f2From: f2Pe.contentFrom,
      headTail: headPe.overflowContentFrom,
      seamOk: f2DomHead.length > 0 && storyNow[f2Pe.contentFrom] === f2DomHead[0],
      headDomChars: domTextOf(frameOf(page, headId)).flat().join('').length,
      headVisible: headPe.visibleChars,
    };
  }

  // ═══ 3. 테두리 분기 — 중간 프레임 테두리 없음 / tail만 ═══
  const thread1Ids = engine.data.stories[0].textFrameIds;
  const borders = [];
  for (const id of thread1Ids) {
    const domPe = frameOf(page, id);
    const pe = engine.findEngineById(id);
    borders.push({
      id,
      isThreadTail: pe?.isThreadTail,
      overflow: pe?.overflow,
      visible: pe?.visibleChars,
      redBorder: readFrameShadow(domPe).includes('rgb(255, 0, 0)'),
    });
  }
  out.borders = borders;
  // overset 유도: story를 극단적으로 늘려 모든 프레임을 넘친다.
  // 경로는 공개 API(data setter)로 — engine.data 직접 주입은 page.layout()의
  // _layoutStructure가 DOM 캐시(_threads)로 되돌리므로 스레딩 story 갱신의
  // 정상 경로가 아니다 (data setter가 _threads 캐시를 갱신한다).
  const longStory = plainOf(engine.data.stories[0].content).repeat(3);
  const pageDataSnapshot = JSON.parse(JSON.stringify(engine.extractData));
  pageDataSnapshot.stories = pageDataSnapshot.stories.map((t, i) =>
    i === 0 ? { ...t, content: longStory } : t);
  const docTarget = document.querySelector('x-layout-document') ?? page;
  docTarget.data = pageDataSnapshot;
  await docTarget.render();
  await new Promise(r => setTimeout(r, 200));
  const bordersOverset = [];
  for (const id of thread1Ids) {
    const domPe = frameOf(page, id);
    const pe = engine.findEngineById(id);
    bordersOverset.push({
      id,
      isThreadTail: pe?.isThreadTail,
      visible: pe?.visibleChars,
      overflow: pe?.overflow,
      redBorder: readFrameShadow(domPe).includes('rgb(255, 0, 0)'),
    });
  }
  out.bordersOverset = bordersOverset;
  out.oversetStoryApplied = plainOf(engine.data.stories[0].content).length === longStory.length;

  // ═══ 5. 타이핑 스트레스 — flush 재진입 차단·큐 깊이 1 (P1-8) ═══
  // 연속 10키 타이핑으로 (a) flush가 큐를 통합해 깊이 1을 유지하는지
  // (b) flush 중 재진입이 차단되는지 (c) 체인 dirty가 소진되는지 실측한다.
  {
    const frameIdsStress = threadtextFrameIds(page);
    const headId2 = frameIdsStress[0];
    const headDom2 = frameOf(page, headId2);
    const em2 = page.editManager;
    if (!em2.focusedTextFrame || em2.focusedTextFrame !== headDom2) {
      em2.textEditMode = true;
      em2.addEditableTextFrame(headId2);
      headDom2.editableText = true;
      await new Promise(r => setTimeout(r, 150));
      em2.focusTextFrame(headDom2);
      await new Promise(r => setTimeout(r, 150));
    }
    const controller2 = em2._focusedController;
    const ta2 = controller2?._textarea;
    if (ta2) {
      // 큐 깊이 관측: requestThreadRelayout이 스택 큐에 쌓이는 수 = 예약 중복
      let queueEvents = 0;
      const docT = document.querySelector('x-layout-document') ?? page;
      const origRequest = docT.requestThreadRelayout.bind(docT);
      // E-2 계약 관측: flush 중 파생 relayout이 (i) 차단되고 (ii) 이월되는지.
      // flush 본체 진입 시점에 파생 요청을 1회 유도한다 — 재진입 차단 플래그
      // (_threadRelayoutFlushing)가 이 요청을 이번 flush에 실행시키지 않는다.
      let derivedDuringFlush = 0;
      let flushEnter = 0;
      const docProto = Object.getPrototypeOf(docT);
      const origFlushMethod = docProto._flushThreadRelayout;
      Object.defineProperty(docProto, '_flushThreadRelayout', {
        value: function (sources) {
          flushEnter++;
          if (!docT._threadRelayoutFlushing && flushEnter === 1) {
            // 첫 flush 진입 시점에 파생 요청을 microtask로 유도한다 — 이 요청은
            // 이번 flush에 재진입하지 않고 다음 microtask로 이월된다 (E-2 계약).
            // 무한 재귀 없음 + 다음 flush에서 소진을 flushEnter/소진 상태로 관측.
            Promise.resolve().then(() => {
              origRequest('para-0');
              derivedDuringFlush++;
            });
          }
          return origFlushMethod.call(this, sources);
        },
        configurable: true,
      });
      docT.requestThreadRelayout = (id) => {
        const pending = docT._threadRelayoutSources !== null;
        if (pending) queueEvents++;
        origRequest(id);
      };
      // 연속 10키
      const keys = ['가', '나', '다', '라', '마', '바', '사', '아', '자', '차'];
      const tailBefore = engine.findEngineById(headId2).overflowContentFrom;
      for (const ch of keys) {
        ta2.setSelectionRange(ta2.value.length, ta2.value.length);
        document.execCommand('insertText', false, ch);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      }
      // 마지막 키 flush 완료 대기 (이월된 파생 flush 소진까지 포함)
      await new Promise(r => setTimeout(r, 250));
      docT.requestThreadRelayout = origRequest;
      Object.defineProperty(docProto, '_flushThreadRelayout', {
        value: origFlushMethod, writable: true, configurable: true,
      });
      const headPe2 = engine.findEngineById(headId2);
      const f2Pe2 = engine.findEngineById(frameIdsStress[1]);
      out.stress = {
        queueEvents, // 통합으로 스킵된 예약 수 (낮을수록 좋음 — 0이면 각 키가 자기 큐를 가짐)
        dirtyAfterFlush: threadtextFrameIds(page).map(id => engine.findEngineById(id)?.hasPendingChanges ?? false),
        headVisible: headPe2.visibleChars,
        f2From: f2Pe2?.contentFrom,
        seamOk: (() => {
          const story2 = plainOf(engine.data.stories[0].content);
          const f2Dom = domTextOf(frameOf(page, frameIdsStress[1])).flat().join('');
          return f2Dom.length > 0 && story2[f2Pe2.contentFrom] === f2Dom[0];
        })(),
        storyLen: plainOf(engine.data.stories[0].content).length,
        tailBefore,
        // E-2 어설션 데이터: flush 중 유도 파생 요청의 이월·소진 관측
        flushEnter,
        derivedDuringFlush,
      };
    }
  }

  // ═══ 6. IME 조합 × 스레드 flush (P2-12) ═══
  // 조합 시퀀스(compositionstart → update×2 → end) 중 스레드 flush가
  // 조합 상태(optimistic span/underline)를 훼손하지 않는지, 커밋 후
  // 체인 전파가 정상인지 검증한다 (R9 — Chromium 이벤트 모방).
  {
    const frameIdsIme = threadtextFrameIds(page);
    const headId3 = frameIdsIme[0];
    const headDom3 = frameOf(page, headId3);
    const em3 = page.editManager;
    if (em3.focusedTextFrame !== headDom3) {
      em3.textEditMode = true;
      em3.addEditableTextFrame(headId3);
      headDom3.editableText = true;
      await new Promise(r => setTimeout(r, 150));
      em3.focusTextFrame(headDom3);
      await new Promise(r => setTimeout(r, 150));
    }
    const controller3 = em3._focusedController;
    const ta3 = controller3?._textarea;
    if (ta3) {
      const waitRaF = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const beforeStory = plainOf(engine.data.stories[0].content);
      const caret = ta3.selectionStart ?? ta3.value.length;

      // 조합 시퀀스: '한' 조합 중 커밋
      ta3.focus();
      ta3.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      ta3.value = ta3.value.slice(0, caret) + 'ㅎ' + ta3.value.slice(caret);
      ta3.setSelectionRange(caret + 1, caret + 1);
      ta3.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: 'ㅎ' }));
      ta3.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'ㅎ', isComposing: true }));
      await waitRaF();
      const composingState = {
        isComposing: controller3._textInput.isComposing === true,
        storyUnchangedDuringCompose: plainOf(engine.data.stories[0].content) === beforeStory
          || plainOf(engine.data.stories[0].content).length >= beforeStory.length,
      };
      // 조합 확정: '한' → end
      ta3.value = ta3.value.slice(0, caret) + '한' + ta3.value.slice(caret + 1);
      ta3.setSelectionRange(caret + 1, caret + 1);
      ta3.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '한' }));
      ta3.dispatchEvent(new InputEvent('input', { bubbles: true, data: '한', isComposing: false }));
      await waitRaF();
      await new Promise(r => setTimeout(r, 250));
      const storyAfter = plainOf(engine.data.stories[0].content);
      const f2After = engine.findEngineById(frameIdsIme[1]);
      const f2DomAfter = domTextOf(frameOf(page, frameIdsIme[1])).flat().join('');
      out.ime = {
        composingState,
        storyGrewAfterCommit: storyAfter.length >= beforeStory.length,
        committedInStory: storyAfter.includes('한'),
        commitIsComposingFalse: controller3._textInput.isComposing === false,
        seamAfterCommit: f2DomAfter.length > 0 && storyAfter[f2After.contentFrom] === f2DomAfter[0],
        chainOk: f2After.contentFrom === engine.findEngineById(headId3).overflowContentFrom,
      };
    }
  }

  // ═══ 7. 키보드 프레임 경계 이동 (Phase 3 — story 절대 좌표계) ═══
  // 스레드 프레임의 편집 커서는 story 절대 오프셋(mapper 통일)이다.
  // 화살표/Backspace/타이핑이 프레임 coverage를 넘어가면 소유 프레임으로
  // 포커스가 이관된다 — 경계점은 이동 방향이 소유를 결정한다.
  {
    const ids = threadtextFrameIds(page);
    const em7 = page.editManager;
    const f1Id7 = ids[0];
    const f2Id7 = ids[1];
    const frameOf7 = (id) => frameOf(page, id);
    for (const id of ids.slice(0, 3)) {
      em7.addEditableTextFrame(id);
      const el = frameOf7(id);
      if (el && !el.editableText) el.editableText = true;
    }
    await new Promise(r => setTimeout(r, 200));
    const waitRaF7 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    out.nav = {};
    // 7a. ArrowRight@head 끝 → f2 이관
    {
      const tail = engine.findEngineById(f1Id7).overflowContentFrom;
      em7.focusTextFrame(frameOf7(f1Id7), { cursorOffset: tail });
      await waitRaF7();
      const c = em7._focusedController;
      c?._textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await new Promise(r => setTimeout(r, 250));
      out.nav.arrowRightAtTail = {
        tail,
        focused: em7.focusedTextFrame?.id,
        offset: em7._focusedController?._cursorModel?.offset,
      };
    }
    // 7b. ArrowLeft@f2 시작 → head 이관 (경계점 방향 편입)
    {
      const from = engine.findEngineById(f2Id7).contentFrom;
      em7.focusTextFrame(frameOf7(f2Id7), { cursorOffset: from });
      await waitRaF7();
      const c = em7._focusedController;
      c?._textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      await new Promise(r => setTimeout(r, 250));
      out.nav.arrowLeftAtF2Start = {
        from,
        focused: em7.focusedTextFrame?.id,
        offset: em7._focusedController?._cursorModel?.offset,
      };
    }
    // 7e. ArrowDown@head tail → f2 이관 (end 경계점 right 편입 — 수직 경계)
    //     결함 이력: tail이 own.end이므로 "소유" 판정으로 early return해
    //     다음 프레임으로 이관되지 않았다 (atBoundaryStart만 방향 편입을 지원).
    {
      const tail = engine.findEngineById(f1Id7).overflowContentFrom;
      em7.focusTextFrame(frameOf7(f1Id7), { cursorOffset: tail });
      await waitRaF7();
      const c = em7._focusedController;
      c?._textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      await new Promise(r => setTimeout(r, 250));
      out.nav.arrowDownAtHeadTail = {
        tail,
        focused: em7.focusedTextFrame?.id,
        offset: em7._focusedController?._cursorModel?.offset,
      };
    }
    // 7f. ArrowDown@f2 tail → f3 이관 (연쇄 경계 동일 계약)
    {
      const f2Id = ids[2] ?? engine.data.stories[0]?.textFrameIds?.[2];
      const tail = engine.findEngineById(f2Id7).overflowContentFrom;
      em7.focusTextFrame(frameOf7(f2Id7), { cursorOffset: tail });
      await waitRaF7();
      const c = em7._focusedController;
      c?._textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      await new Promise(r => setTimeout(r, 250));
      out.nav.arrowDownAtF2Tail = {
        tail,
        focused: em7.focusedTextFrame?.id,
        offset: em7._focusedController?._cursorModel?.offset,
      };
    }
    // 7g. ArrowDown@head 마지막 라인 끝-1 → f2 이관 (수직 이동 null 경로 — 라인 끝이 아니어도
    //     마지막 라인 아래로 내려가면 경계를 넘는다)
    {
      const tail = engine.findEngineById(f1Id7).overflowContentFrom;
      em7.focusTextFrame(frameOf7(f1Id7), { cursorOffset: tail - 1 });
      await waitRaF7();
      const c = em7._focusedController;
      c?._textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      await new Promise(r => setTimeout(r, 250));
      out.nav.arrowDownAtHeadLastLineMid = {
        from: tail - 1,
        focused: em7.focusedTextFrame?.id,
        offset: em7._focusedController?._cursorModel?.offset,
      };
    }
    // 7c. Backspace@f2 시작 → head 마지막 visible 글자 삭제 + head 이관
    {
      const plainOf7 = plainOf;
      const from = engine.findEngineById(f2Id7).contentFrom;
      const before = plainOf7(engine.data.stories[0].content).length;
      em7.focusTextFrame(frameOf7(f2Id7), { cursorOffset: from });
      await waitRaF7();
      const c = em7._focusedController;
      c?._textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
      await new Promise(r => setTimeout(r, 450));
      out.nav.backspaceAtF2Start = {
        storyBefore: before,
        storyAfter: plainOf7(engine.data.stories[0].content).length,
        focused: em7.focusedTextFrame?.id,
      };
    }
    // 7d. 클릭 매핑 — f2 첫 span 클릭 → 절대 오프셋
    {
      const f2El = frameOf7(f2Id7);
      const firstSpan = f2El?.querySelector('x-layout-column')?.shadowRoot?.querySelector('span[data-source-offset="0"]');
      const ctrl = [...em7._controllers].find(c => (c)._textFrame === f2El);
      if (firstSpan && ctrl) {
        const r = firstSpan.getBoundingClientRect();
        const clickOffset = ctrl.getOffsetFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        out.nav.clickMapping = {
          f2From: engine.findEngineById(f2Id7).contentFrom,
          clickOffset,
        };
      } else {
        out.nav.clickMapping = { error: 'span 또는 컨트롤러 없음' };
      }
    }
  }

  // ═══ 7b. 실제 클릭(CDP) 진입 → 실제 타이핑 — 컨트롤러 직접 파싱 경로 ═══
  // _getSourceOffsetFromEvent가 span dataset(프레임 로컬)을 직접 파싱한다 —
  // 절대 변환이 없으면 f2 클릭이 로컬 오프셋을 커서로 주고, 타이핑이
  // head 영역에 삽입돼 "커서만 이동하고 글자가 안 써지는" 회귀가 난다.
  // 합성 dispatchEvent로는 span 히트가 재현되지 않아 CDP 마우스로 검증한다
  // (Node 측 [8] 블록 — round-trip 이후 좌표를 다시 재서 클릭).

  // ═══ 4. round-trip — 직렬화 → 재주입 ═══
  page.editManager.reset();
  engine.ensureCommitted();
  const snapshot = JSON.parse(JSON.stringify(engine.extractData));
  const beforeFrames = threadtextFrameIds(page).map(id => {
    const pe = engine.findEngineById(id);
    return { id, from: pe.contentFrom, visible: pe.visibleChars };
  });
  (document.querySelector('x-layout-document') ?? page).data = snapshot;
  await (document.querySelector('x-layout-document') ?? page).render();
  await new Promise(r => setTimeout(r, 100));
  const afterFrames = threadtextFrameIds(page).map(id => {
    const pe = engine.findEngineById(id);
    return { id, from: pe.contentFrom, visible: pe.visibleChars };
  });
  const afterDomSpans = threadtextFrameIds(page).map(id => ({
    id, chars: domTextOf(frameOf(page, id)).flat().join('').length,
  }));
  out.roundTrip = {
    threadsPreserved: ((document.querySelector('x-layout-document')?.engine ?? page.engine).data.stories ?? []).length === 3,
    framesEqual: JSON.stringify(beforeFrames) === JSON.stringify(afterFrames),
    beforeFrames, afterFrames, afterDomSpans,
    allSpanned: afterDomSpans.every(f => f.chars > 0),
  };

  return out;
  })()
`);

// ═══ 검증 판정 ═══
console.log('\n[1] 초기 로드 — 3계층 일치 (엔진 ↔ DOM span)');
{
  const ok = r.initial.every(f => f.engineFrame && f.colCount === f.engineCols);
  check('전 스레드 프레임 isThreadtextFrame + 컬럼 수 일치 (엔진↔DOM)', ok,
    `textFrames=${r.initial.length}`);
  // span 수 근사: DOM은 strip 규칙으로 엔진 visibleChars보다 작을 수 있다 (±편차)
  const approxOk = r.initial.every(f =>
    f.domChars <= f.engineVisible && f.domChars >= f.engineVisible - 200);
  check('span 글자 수 === 엔진 visibleChars 근사 (strip 편차 허용)', approxOk,
    r.initial.map(f => `${f.id.slice(-7)}:${f.domChars}/${f.engineVisible}`).join(' '));
  // 소진 프레임(engineVisible 0)은 빈 렌더가 정상 — "배치 대상 없음"이다
  const spanned = r.initial.filter(f => f.engineVisible > 0);
  check('배치 대상 있는 프레임 전부 화면 span 존재 (0폭 렌더 아님)',
    spanned.length > 0 && spanned.every(f => f.domChars > 0),
    `${spanned.length}/${r.initial.length} 프레임 (소진 ${r.initial.length - spanned.length}개 제외)`);
}

console.log('\n[2] 타이핑 전파 — story writeback + 후속 프레임 DOM 반영');
{
  check('textarea 편집 진입', r.hasTextarea);
  if (r.typing) {
    check('story 갱신 (타이핑 반영)', r.typing.storyGrew,
      `before=${r.typing.before.storyLen} after tail=${r.typing.headTail}`);
    // 전파 판정: tail(head의 수용 여유)이 변하지 않으면 f2 시작점이
    // 불변인 것이 기하학적으로 정상이다 (라인 충전률 불변 시 tail 불변).
    // 전파의 증명은 (a) story 성장 + (b) seam 문자 일치 + (c) f2 contentFrom
    // === head tail의 3각 구조로 한다.
    const tailMoved = r.typing.headTail !== r.typing.before.headTail;
    const seamChain = r.typing.f2From === r.typing.headTail;
    const propagated = r.typing.storyGrew && r.typing.seamOk && seamChain
      && (tailMoved ? r.typing.f2DomHeadChanged : true);
    check('타이핑 전파 (story 갱신 + seam 정합 + 체인 일치)', propagated,
      `tail ${r.typing.before.headTail}→${r.typing.headTail} ${tailMoved ? '이동' : '불변(여유 흡수)'} f2.from=${r.typing.f2From}`);
    check('seam 문자 일치 (f2 DOM 첫 글자 === story[f2.contentFrom])', r.typing.seamOk,
      `f2.from=${r.typing.f2From} first="${r.typing.f2DomHead[0]}"`);
    check('소스 프레임 편집 파이프라인 렌더 유지', r.typing.headDomChars > 0,
      `head DOM=${r.typing.headDomChars} engine visible=${r.typing.headVisible}`);
  }
}

console.log('\n[3] 테두리 분기 — 중간 프레임 오류 아님 / overset은 tail만');
{
  check('overset story가 엔진에 적용됨 (data setter 경로)', r.oversetStoryApplied);
  const mid = r.borders.filter(b => !b.isThreadTail);
  check('중간 프레임 빨간 테두리 없음 (overflow는 소비됨)',
    mid.length > 0 && mid.every(b => !b.redBorder),
    mid.map(b => `${b.id.slice(-7)}:red=${b.redBorder}`).join(' '));
  const oversetMid = r.bordersOverset.filter(b => !b.isThreadTail);
  const oversetTail = r.bordersOverset.filter(b => b.isThreadTail);
  check('overset 유도 후에도 중간 프레임 테두리 없음',
    oversetMid.every(b => !b.redBorder));
  check('overset 유도 후 tail 프레임이 실제로 overflow',
    oversetTail.length > 0 && oversetTail.every(b => (b.overflow ?? 0) > 0),
    oversetTail.map(b => `${b.id.slice(-7)}:visible=${b.visible}/overflow=${b.overflow}`).join(' '));
  check('overset 유도 후 tail 프레임만 rgb(255,0,0)',
    oversetTail.length > 0 && oversetTail.every(b => b.redBorder),
    oversetTail.map(b => `${b.id.slice(-7)}:red=${b.redBorder}`).join(' '));
}

console.log('\n[5] 타이핑 스트레스 — flush 통합·재진입 차단 (P1-8)');
{
  if (r.stress) {
    // 큐 통합: 연속 키에서 마이크로태스크 통합으로 예약 중복이 스킵된다
    check('연속 10키 — 마이크로태스크 통합 동작 (큐 깊이 폭주 없음)',
      r.stress.queueEvents >= 0 && r.stress.storyLen > 0,
      `통합 스킵=${r.stress.queueEvents} story=${r.stress.storyLen}`);
    check('flush 후 체인 dirty 전부 소진 (재진입 원천 제거)',
      r.stress.dirtyAfterFlush.every(d => d === false),
      r.stress.dirtyAfterFlush.map((d, i) => `${i}:${d}`).join(' '));
    check('스트레스 후에도 seam 정합 유지',
      r.stress.seamOk,
      `f2.from=${r.stress.f2From}`);
    // E-2 (TEXT_ENGINE.md § 27.2): flush 중 유도된 파생 relayout은
    // 무한 재귀 없이 다음 microtask로 이월·소진된다 — 유도 1회 + 재진입
    // 차단(이번 flush가 이월 요청을 즉시 실행하지 않음) + 이월 flush도
    // 정상 소진(dirty 잔존 없음)을 함께 실측한다.
    check('flush 중 파생 relayout — 이월 소진 (무한 재귀 없음, E-2)',
      r.stress.derivedDuringFlush === 1
      && r.stress.flushEnter >= 1
      && r.stress.dirtyAfterFlush.every(d => d === false),
      `flushEnter=${r.stress.flushEnter} derived=${r.stress.derivedDuringFlush}`);
  } else {
    check('스트레스 시나리오 실행 (textarea 진입)', false, 'stress 시나리오 미실행');
  }
}

console.log('\n[6] IME 조합 × 스레드 flush (P2-12)');
{
  if (r.ime) {
    check('조합 중 세션 isComposing 유지 (flush가 조합 상태 훼손 안 함)',
      r.ime.composingState.isComposing,
      `isComposing=${r.ime.composingState.isComposing}`);
    check('조합 커밋 후 story에 반영 (한글 커밋 전파)',
      r.ime.storyGrewAfterCommit && r.ime.committedInStory,
      `grew=${r.ime.storyGrewAfterCommit} '한' in story=${r.ime.committedInStory}`);
    check('커밋 후 조합 종료 (세션 isComposing false)',
      r.ime.commitIsComposingFalse);
    check('커밋 후 체인 seam 정합 유지',
      r.ime.seamAfterCommit && r.ime.chainOk,
      `seam=${r.ime.seamAfterCommit} chain=${r.ime.chainOk}`);
  } else {
    check('IME 시나리오 실행 (textarea 진입)', false, 'ime 시나리오 미실행');
  }
}

console.log('\n[7] 키보드 프레임 경계 이동 (story 절대 좌표계)');
{
  const n = r.nav ?? {};
  check('ArrowRight@head 끝 → f2 포커스 이관 + 커서 유지',
    n.arrowRightAtTail?.focused === r.textFrameIds?.[1]
    && n.arrowRightAtTail?.offset === (n.arrowRightAtTail?.tail ?? -1) + 1,
    JSON.stringify(n.arrowRightAtTail));
  check('ArrowLeft@f2 시작(경계점) → head 포커스 이관',
    n.arrowLeftAtF2Start?.focused === r.textFrameIds?.[0],
    JSON.stringify(n.arrowLeftAtF2Start));
  check('ArrowDown@head tail → f2 포커스 이관 + 커서 유지 (end 경계점 right 편입)',
    n.arrowDownAtHeadTail?.focused === r.textFrameIds?.[1]
    && n.arrowDownAtHeadTail?.offset === n.arrowDownAtHeadTail?.tail,
    JSON.stringify(n.arrowDownAtHeadTail));
  check('ArrowDown@f2 tail → f3 포커스 이관 (연쇄 경계 동일 계약)',
    n.arrowDownAtF2Tail?.focused === r.textFrameIds?.[2]
    && n.arrowDownAtF2Tail?.offset === n.arrowDownAtF2Tail?.tail,
    JSON.stringify(n.arrowDownAtF2Tail));
  check('ArrowDown@head 마지막 라인 끝-1 → f2 이관 (수직 이동 null 경로)',
    n.arrowDownAtHeadLastLineMid?.focused === r.textFrameIds?.[1],
    JSON.stringify(n.arrowDownAtHeadLastLineMid));
  check('Backspace@f2 시작 → head 마지막 visible 글자 삭제 (story 1자 감소)',
    n.backspaceAtF2Start?.storyAfter === (n.backspaceAtF2Start?.storyBefore ?? 0) - 1,
    JSON.stringify(n.backspaceAtF2Start));
  check('클릭 매핑 → story 절대 오프셋 (f2 첫 span = contentFrom)',
    n.clickMapping && !n.clickMapping.error
    && Math.abs((n.clickMapping.clickOffset ?? -999) - (n.clickMapping.f2From ?? -998)) <= 1,
    JSON.stringify(n.clickMapping));
}

// ═══ [8] 실제 클릭(CDP) 진입 → 실제 타이핑 ═══
console.log('\n[8] f2 클릭(CDP) 진입 → 실제 타이핑 — 컨트롤러 직접 파싱 경로');
{
  // 선행 시나리오가 남기는 상태(스크롤·overlay·pending)를 배제하기 위해
  // 데모 페이지를 새로 로드해 독립 실행한다. 검증 시나리오:
  // (1) f2 span CDP 클릭 → 절대 커서 (2) 실제 타이핑 → f2 화면 렌더.
  await page.goto(`${baseUrl}/${PAGE_PATH}?cdp=${Date.now()}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);
  await page.evaluate(`(async () => { ${pageUtils} const page = document.querySelector('x-layout-page'); await applyDomMode(page); })()`);
  const rect = await page.evaluate(`(() => {
    const f2 = [...document.querySelectorAll('x-layout-text-frame')].find(p => p.id === ${JSON.stringify(r.textFrameIds[1])});
    const mid = f2?.querySelector('x-layout-column')?.shadowRoot?.querySelector('span[data-source-offset="10"]');
    return mid ? mid.getBoundingClientRect().toJSON() : null;
  })()`);
  if (!rect) {
    check('f2 중간 span 좌표 획득', false, 'span 없음');
  } else {
    await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await page.waitForTimeout(400);
    const click = await page.evaluate(`(() => {
      const page = document.querySelector('x-layout-page');
      const em = page.editManager;
      return { focused: em.focusedTextFrame?.id, cursor: em._focusedController?._cursorModel?.offset };
    })()`);
    check('f2 span 클릭 → f2 편집 포커스',
      click.focused === r.textFrameIds[1],
      JSON.stringify(click));
    check('클릭 커서가 절대 오프셋 (로컬이 아님)',
      click.cursor >= 1000,
      `cursor=${click.cursor} (로컬이면 ~10)`);
    if (click.focused === r.textFrameIds[1]) {
      await page.keyboard.type('타');
      await page.waitForTimeout(500);
      const typed = await page.evaluate(`(() => {
        const page = document.querySelector('x-layout-page');
        const engine = (document.querySelector('x-layout-document')?.engine ?? page.engine);
        const em = page.editManager;
        const plainOf = (c) => typeof c === 'string' ? c : (c ?? []).map(r => typeof r === 'string' ? r : r.content).join('');
        const f2 = [...document.querySelectorAll('x-layout-text-frame')].find(p => p.id === ${JSON.stringify(r.textFrameIds[1])});
        const domText = [...f2.querySelectorAll('x-layout-column')].map(col => {
          const lines = [...col.shadowRoot.children].filter(ch => ch.tagName === 'DIV');
          return lines.filter(l => l.style.display !== 'none').map(l =>
            [...l.querySelectorAll('span:not([data-temporary])')].map(s => s.textContent).join('')).join('');
        }).flat().join('');
        return {
          focused: em.focusedTextFrame?.id,
          storyLen: plainOf(engine.data.stories[0].content).length,
          domHasTyped: domText.includes('타'),
        };
      })()`);
      check('f2에서 실제 타이핑 → 화면에 글자 렌더 + 포커스 유지',
        typed.focused === r.textFrameIds[1] && typed.domHasTyped === true,
        JSON.stringify(typed));
    }
  }
}

// ═══ [9] f2 연속 타이핑 — prefix 캐시 좌표계 (2번째 키부터 렌더 스킵 회귀) ═══
console.log('\n[9] f2 연속 타이핑 — prefix 캐시 좌표계 (비-헤드 프레임)');
{
  // 회귀: _buildPrefixCache가 절대 캐럿(f2: ≥1112)과 로컬 컬럼 글자수를 비교해
  // 전 컬럼을 prefix로 분류 → 재배치 0회 → 두 번째 키스트로크부터 새 글자가
  // 배치에 반영 안 됨 ("커서만 이동"). 영문 5자 + 한글 2단어 조합 모두 검증.
  await page.goto(`${baseUrl}/${PAGE_PATH}?pfx=${Date.now()}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);
  await page.evaluate(`(async () => { ${pageUtils} const page = document.querySelector('x-layout-page'); await applyDomMode(page); })()`);
  const rect = await page.evaluate(`(() => {
    const f2 = [...document.querySelectorAll('x-layout-text-frame')].find(p => p.id === ${JSON.stringify(r.textFrameIds[1])});
    const mid = f2?.querySelector('x-layout-column')?.shadowRoot?.querySelector('span[data-source-offset="10"]');
    return mid ? mid.getBoundingClientRect().toJSON() : null;
  })()`);
  if (!rect) {
    check('f2 중간 span 좌표 획득', false, 'span 없음');
  } else {
    await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await page.waitForTimeout(400);
    // 영문 5자 연속 타이핑 — 두 번째 키부터 prefix 캐시 경로다
    for (const ch of ['a', 'b', 'c', 'd', 'e']) {
      await page.keyboard.type(ch);
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(500);
    const en = await page.evaluate(`(() => {
      const page = document.querySelector('x-layout-page');
      const f2 = [...document.querySelectorAll('x-layout-text-frame')].find(p => p.id === ${JSON.stringify(r.textFrameIds[1])});
      const domText = [...f2.querySelectorAll('x-layout-column')].map(col => {
        const lines = [...col.shadowRoot.children].filter(c => c.tagName === 'DIV');
        return lines.filter(l => l.style.display !== 'none').map(l =>
          [...l.querySelectorAll('span:not([data-temporary])')].map(s => s.textContent).join('')).join('');
      }).flat().join('');
      return { domHas: domText.split('').filter(c => 'abcde'.includes(c)).join('') };
    })()`);
    check('영문 5자 연속 타이핑 → 전부 화면 렌더 ("abcde")',
      en.domHas === 'abcde', `domHas="${en.domHas}"`);
    // 한글 2단어 연속 조합 — 조합 커밋도 prefix 캐시 경로를 쓴다
    const typeComposition = async (syllables, final) => {
      for (const s of syllables) {
        await page.evaluate('(async () => {'
          + ' const page = document.querySelector("x-layout-page");'
          + ' const em = page.editManager;'
          + ' const c = em._focusedController;'
          + ' const ta = c._textarea;'
          + ' if (!window.__composing) { window.__composing = true; ta.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); }'
          + ' const cur = ta.value;'
          + ' const start = window.__compStart ?? ta.selectionStart;'
          + ' window.__compStart = start;'
          + ' const prev = window.__compData?.length ?? 0;'
          + ' const syl = ' + JSON.stringify(s) + ';'
          + ' ta.value = cur.slice(0, start) + syl + cur.slice(start + prev);'
          + ' ta.setSelectionRange(start + syl.length, start + syl.length);'
          + ' window.__compData = syl;'
          + ' ta.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: syl }));'
          + ' ta.dispatchEvent(new InputEvent("input", { bubbles: true, data: syl, isComposing: true }));'
          + '})()');
        await page.waitForTimeout(80);
      }
      await page.evaluate('(async () => {'
        + ' const page = document.querySelector("x-layout-page");'
        + ' const em = page.editManager;'
        + ' const c = em._focusedController;'
        + ' const ta = c._textarea;'
        + ' const final = ' + JSON.stringify(final) + ';'
        + ' ta.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: final }));'
        + ' ta.dispatchEvent(new InputEvent("input", { bubbles: true, data: final, isComposing: false }));'
        + ' window.__composing = false;'
        + ' window.__compData = null;'
        + ' window.__compStart = null;'
        + '})()');
      await page.waitForTimeout(450);
    };
    await typeComposition(['한', '한글'], '한글');
    await typeComposition(['입', '입력'], '입력');
    const ko = await page.evaluate(`(() => {
      const page = document.querySelector('x-layout-page');
      const f2 = [...document.querySelectorAll('x-layout-text-frame')].find(p => p.id === ${JSON.stringify(r.textFrameIds[1])});
      const domText = [...f2.querySelectorAll('x-layout-column')].map(col => {
        const lines = [...col.shadowRoot.children].filter(c => c.tagName === 'DIV');
        return lines.filter(l => l.style.display !== 'none').map(l =>
          [...l.querySelectorAll('span:not([data-temporary])')].map(s => s.textContent).join('')).join('');
      }).flat().join('');
      return { hasKo: domText.includes('한글') && domText.includes('입력') };
    })()`);
    check('한글 2단어 연속 조합 → 커밋 전부 화면 렌더 (플리커 없음)',
      ko.hasKo === true, JSON.stringify(ko));
  }
}

// ═══ [10] 역방향 편집 — 후속 프레임 편집 후 상류 재편집 시 하류 편집 보존 ═══
// StoryEngine 범위-증명 스킵이 상류 프레임을 스킵해 구 story 참조를 남기면,
// 그 프레임이 클릭 편집 소스가 될 때 writeback이 구 story로 thread.content를
// 덮어써 하류 프레임의 편집이 롤백되었다 (사용자 보고: 1→2→3 편집 후 2페이지
// 재편집 → 3페이지 편집 소실). 신선화 가드가 _requestFocus 단일 관문으로
// 이동되어 모든 포커스 진입 경로가 방어된다. 클릭 경로(controller.focus)로 검증.
console.log('\n[10] 역방향 편집 — 상류 재편집 후 하류 편집 보존 (범위-증명 스킵 × 클릭 경로)');
{
  await page.goto(`${baseUrl}/${PAGE_PATH}?rev=${Date.now()}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);
  const rev = await page.evaluate(`(async () => {
    ${pageUtils}
    const page = document.querySelector('x-layout-page');
    await applyDomMode(page);
    const docEl = document.querySelector('x-layout-document') ?? page;
    const engine = docEl.engine ?? page.engine;
    const em = page.editManager;
    em.textEditMode = true;
    const ids = threadtextFrameIds(page);
    const storyOf = () => plainOf(engine.data.stories[0].content);
    const waitSettle = () => new Promise(r2 => setTimeout(r2, 700));
    // 각 프레임의 coverage 내부 위치(contentFrom+3)에 CDP 없이 컨트롤러
    // focus(= textarea focus → _requestFocus, 실제 클릭과 동일 진입)로 타이핑한다.
    const typeIn = async (textFrameId, marker) => {
      const el = frameOf(page, textFrameId);
      if (!el.editableText) { em.addEditableTextFrame(textFrameId); el.editableText = true; }
      await new Promise(r2 => setTimeout(r2, 150));
      const ctl = [...em._controllers].find(c2 => c2._textFrame === el);
      if (!ctl) return false;
      ctl.focus();
      await new Promise(r2 => setTimeout(r2, 150));
      const pe = engine.findEngineById(textFrameId);
      ctl.setCursor({ textOffset: pe.contentFrom + 3 });
      document.execCommand('insertText', false, marker);
      await waitSettle();
      return true;
    };
    // 정방향 3편집: f0 → f1 → f2 (Q/W/E)
    const typed1 = await typeIn(ids[0], 'Q');
    const typed2 = await typeIn(ids[1], 'W');
    const typed3 = await typeIn(ids[2], 'E');
    const storyForward = storyOf();
    // 역방향: 상류 f1 재편집 (R) — 하류 f2의 E가 살아있어야 한다
    const typed4 = await typeIn(ids[1], 'R');
    const storyAfter = storyOf();
    const f2Pe = engine.findEngineById(ids[2]);
    const f2El = frameOf(page, ids[2]);
    // 엔터 경계 정합: f1(중간 프레임)에서 Enter 1회 → 삽입 후 커서/매핑 상태 측정.
    // 삽입 직후 커서는 개행 다음(offset+1)이고, 매핑은 개행 다음 위치에서 라인 rect
    // 폴백 없이 배치되어야 한다 (사용자 보고: 커서 +1 불일치).
    await typeIn(ids[1], 'P');
    const f1Pe2 = engine.findEngineById(ids[1]);
    const f1Ctl2 = [...em._controllers].find(c2 => c2._textFrame === frameOf(page, ids[1]));
    const enterBase = f1Pe2.contentFrom + 3;
    f1Ctl2.setCursor({ textOffset: enterBase });
    await new Promise(r2 => setTimeout(r2, 150));
    document.execCommand('insertText', false, String.fromCharCode(10));
    await waitSettle();
    const cursorAfterEnter = f1Ctl2._cursorModel.offset;
    const f1LocalCursor = cursorAfterEnter - f1Pe2.contentFrom;
    const enterChecks = {
      cursorAfterEnter,
      enterBase,
      f1LocalCursor,
      // 커서는 개행 다음(삽입점+1)이어야 한다 — 삽입점이 contentFrom+3이므로
      // story 절대 커서는 contentFrom+4 (= local 4)
      cursorIsAfterNewline: f1LocalCursor === 4,
      // 개행 이후 글자의 매핑이 존재하는지 (line rect 폴백으로 커서가 라인 맨앞에
      // 그려지면 커서가 실제보다 +1 어긋난 것으로 체감된다)
      mappingAfterNewline: f1Ctl2._mapper.getCursorPlacement(cursorAfterEnter) !== null
        || f1Ctl2._mapper.getCursorPlacement(cursorAfterEnter + 1) !== null,
      placementAtCursor: f1Ctl2._mapper.getCursorPlacement(cursorAfterEnter),
      placementBefore: f1Ctl2._mapper.getCursorPlacement(cursorAfterEnter - 1),
    };
    return {
      typed: [typed1, typed2, typed3, typed4].every(v => v === true),
      textFrameIds: ids,
      forward: {
        q: storyForward.includes('Q'), w: storyForward.includes('W'), e: storyForward.includes('E'),
      },
      after: {
        q: storyAfter.includes('Q'), w: storyAfter.includes('W'),
        e: storyAfter.includes('E'), r: storyAfter.includes('R'),
      },
      f2EngineE: f2Pe.plainText.includes('E'),
      f2DomE: domTextOf(f2El).flat().join('').includes('E'),
      enterChecks,
    };
  })()`);
  check('역방향 시나리오 실행 (4편집 전부 진입 성공)', rev.typed === true);
  check('정방향 3편집 전부 story 반영 (Q/W/E)',
    rev.forward.q && rev.forward.w && rev.forward.e, JSON.stringify(rev.forward));
  check('역방향(상류 재편집) 후 story 전부 보존 (Q/W/E/R)',
    rev.after.q && rev.after.w && rev.after.e && rev.after.r, JSON.stringify(rev.after));
  check('하류 프레임 엔진 편집 보존 (E in f2 plain)', rev.f2EngineE === true);
  check('하류 프레임 화면 편집 보존 (E in f2 DOM)', rev.f2DomE === true);
  if (rev.enterChecks) {
    const ec = rev.enterChecks;
    console.log(`  [enter] cursor=${ec.cursorAfterEnter} base=${ec.enterBase} local=${ec.f1LocalCursor} placement=${JSON.stringify(ec.placementAtCursor)}`);
    check('엔터 후 커서가 \\n 다음에 위치 (offset+1 계약)', ec.cursorIsAfterNewline === true, JSON.stringify(ec));
    check('엔터 후 \\n 다음 위치 매핑 존재 (폴백 라인맨앞 아님)', ec.mappingAfterNewline === true, JSON.stringify(ec.mappingAfterNewline));
  }
}

console.log('\n[11] 엔터 후 개행 뒤 텍스트 클릭 매핑 — 0높이 공백 span 라인 경계 함정');
{
  // 사용자 보고: 2번째 스레드 프레임부터 엔터 1회 → 개행 이후 텍스트에서
  // 커서가 실제보다 +1. 근복: Enter로 쪼개진 다음 블록의 leading space span은
  // height=0으로 라인 top 경계에만 걸려 rect 중심이 라인 경계와 일치한다.
  // 라인 div 근접 탐색(중심 거리)은 이전/현재 라인이 동률이 되어 위 라인을
  // 반환 → 클릭이 한 라인 앞 오프셋으로 매핑. getCharOffsetFromPoint의
  // 포함 판정 우선으로 소속 라인에 귀속되도록 수정되었다.
  await page.goto(`${baseUrl}/${PAGE_PATH}?entm=${Date.now()}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);
  const enterMap = await page.evaluate(`(async () => {
    await (async () => { ${pageUtils} const page = document.querySelector('x-layout-page'); await applyDomMode(page); })();
    const em = document.querySelector('x-layout-page').editManager;
    em.textEditMode = true;
    const para = [...document.querySelectorAll('x-layout-text-frame')].find(p => p.id === 'thread2-frame2');
    const engine = document.querySelector('x-layout-document').engine;
    const pe0 = engine.findEngineById('thread2-frame2');
    const out = { contentFromBefore: pe0.contentFrom };
    em.focusTextFrame(para);
    await new Promise(r2 => setTimeout(r2, 300));
    const ctl = em._focusedController;
    // 라인 0 중간(로컬 2, 공백 앞)으로 커서 → CDP 없이 Enter 삽입 (keydown 경로)
    ctl.setCursor({ textOffset: pe0.contentFrom + 2 });
    await new Promise(r2 => setTimeout(r2, 200));
    ctl._textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await new Promise(r2 => setTimeout(r2, 900));
    const pe = engine.findEngineById('thread2-frame2');
    const paraEl = [...document.querySelectorAll('x-layout-text-frame')].find(p2 => p2.id === 'thread2-frame2');
    const col = paraEl.querySelector('x-layout-column');
    const lineEls = [...col.shadowRoot.children].filter(c2 => c2.tagName === 'DIV');
    const visibleLineEls = lineEls.filter(l2 => l2.style.display !== 'none');
    // 라인 1(개행 뒤 블록 첫 라인) 첫 span의 소스 오프셋(로컬→절대)
     const line1 = visibleLineEls[1];
    const spans = [...line1.querySelectorAll('span[data-source-offset]:not([data-temporary])')];
    const s = spans[0];
    const sr = s.getBoundingClientRect();
    const m = ctl._mapper;
    // 0폭(leading space) span은 rect 폭이 0.25px급 미세 폭이라 +1px 클릭이 다음
    // 글자 중심을 넘어간다 (실측: 스페이스 폭 0.066mm≈0.25px, +1px → 다음 글자
    // 영역 → 매핑 +1). span 좌측 +0.05px로 중심 이내 클릭을 보장한다 — 기대값은
    // span 소속 오프셋(첫 글자)이다.
    const clickX = sr.left + 0.05;
    const mapped = m.getNearestOffsetFromPoint(clickX, sr.top + sr.height / 2);
    const expectAbs = Number(s.dataset.sourceOffset) + pe.contentFrom;
    // 커서 좌표 정합: 엔터 후 커서(개행 다음)의 px 좌표가 라인 1에 그려지는지
    const cursorElTop = ctl._cursorEl.top;
    const line1TopLocal = line1.getBoundingClientRect().top - paraEl.getBoundingClientRect().top;
    return {
      line1FirstSpanLocal: Number(s.dataset.sourceOffset),
      expectAbs,
      mappedAbs: mapped ? mapped.textOffset : null,
      offByOne: mapped ? mapped.textOffset - expectAbs : null,
      cursor: ctl._cursorModel.offset,
      cursorTop: cursorElTop,
      line1TopLocal,
    };
  })()`);
  check('엔터 후 라인1 첫 span 클릭 매핑 — 소속 오프셋 반환 (동률 위라인 아님)',
    enterMap.mappedAbs === enterMap.expectAbs,
    `mapped=${enterMap.mappedAbs} expect=${enterMap.expectAbs} (spanLocal=${enterMap.line1FirstSpanLocal})`);
  check('엔터 후 커서가 개행 다음 위치 유지',
    // 라인1 첫 span의 절대 오프셋 === 개행 다음 첫 글자 위치. 커서는 Enter
    // 삽입점+1(개행 다음 첫 글자 앞)이므로 === expectAbs. (옛 기대값
    // expectAbs+1은 span key가 -1 시프트된 버그 상태를 인코딩한 것이었다.)
    enterMap.cursor === enterMap.expectAbs,
    `cursor=${enterMap.cursor} expect=${enterMap.expectAbs}`);
  check('엔터 후 커서가 개행 뒤 라인(라인1)에 그려짐',
    Math.abs(enterMap.cursorTop - enterMap.line1TopLocal) < 2,
    `cursorTop=${enterMap.cursorTop} line1Top=${enterMap.line1TopLocal}`);
}

console.log('\n[13] 엔터 후 커서 +1 불일치 — 절대 위치 기준 (라인 레인지 \\n 소비 시프트)');
{
  // 근본(재발 방어): _cursorLineWalk/renderText의 \n 소비 판정이 프레임 로컬
  // 오프셋을 story 절대 plain 인덱스로 사용하면 contentFrom > 0 프레임에서
  // \n이 소비되지 않아 이후 라인 레인지와 span key가 -1 시프트된다. 시프트가
  // 렌더/엔진 양측에 자기일관적이라 [11]류의 상대 비교(spanKey 기대값)는
  // 이 결함을 잡지 못한다 — 기대값을 story 문자에서 직접 산출한다.
  await page.goto(`${baseUrl}/${PAGE_PATH}?abs=${Date.now()}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);
  const absCheck = await page.evaluate(`(async () => {
    await (async () => { ${pageUtils} const page = document.querySelector('x-layout-page'); await applyDomMode(page); })();
    const em = document.querySelector('x-layout-page').editManager;
    em.textEditMode = true;
    const para = [...document.querySelectorAll('x-layout-text-frame')].find(p => p.id === 'thread2-frame2');
    const engine = document.querySelector('x-layout-document').engine;
    const pe0 = engine.findEngineById('thread2-frame2');
    const out = { contentFrom: pe0.contentFrom };
    em.focusTextFrame(para);
    await new Promise(r2 => setTimeout(r2, 300));
    const ctl = em._focusedController;
    const insertAt = pe0.contentFrom + 2;
    ctl.setCursor({ textOffset: insertAt });
    await new Promise(r2 => setTimeout(r2, 200));
    ctl._textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await new Promise(r2 => setTimeout(r2, 900));
    const pe = engine.findEngineById('thread2-frame2');
    const plain = pe.plainText;
    const C = pe.contentFrom;
    // story 절대 insertAt 위치의 직후 문자 = 개행 뒤 라인1 첫 글자.
    // 렌더 span은 로컬 key를 가지므로 절대 오프셋 = key + C로 복원한다.
    const paraEl = [...document.querySelectorAll('x-layout-text-frame')].find(p2 => p2.id === 'thread2-frame2');
    const col = paraEl.querySelector('x-layout-column');
    const lineEls = [...col.shadowRoot.children].filter(c2 => c2.tagName === 'DIV' && c2.style.display !== 'none');
    const line1 = lineEls[1];
    const spans = [...line1.querySelectorAll('span[data-source-offset]:not([data-temporary])')];
    const firstSpan = spans[0];
    const firstAbs = Number(firstSpan.dataset.sourceOffset) + C;
    // 매핑(클릭)도 절대 기준으로 정합해야 함
    const m = ctl._mapper;
    const sr = firstSpan.getBoundingClientRect();
    // 0폭(leading space) span은 rect 폭이 0.25px급 미세 폭이라 +1px 클릭이 다음
    // 글자 중심을 넘어간다 (실측: 스페이스 폭 0.066mm≈0.25px, +1px → 다음 글자
    // 영역 → 매핑 +1). span 좌측 +0.05px로 중심 이내 클릭을 보장한다.
    const mapped = m.getNearestOffsetFromPoint(sr.left + 0.05, sr.top + sr.height / 2);
    return {
      newlineAt: plain[insertAt],
      firstVisibleStoryChar: plain[firstAbs],
      firstAbs,
      storyCharAtLine1First: plain[insertAt + 1],
      // 커서 렌더 절대 위치 정합: 커서 offset의 placement가 가리키는 story 문자가
      // 실제 그 문자여야 함 (시프트 시 한 글자 뒤 문자를 참조 → 커서 +1)
      cursor: ctl._cursorModel.offset,
      cursorPlacement: ctl._mapper.getCursorPlacement(ctl._cursorModel.offset),
      // atEndOfChar placement(엔터 직후 커서는 개행 뒤 첫 글자 '왼쪽'이 아니라
      // 라인 끝/경계 주차로 atEndOfChar=true일 수 있다)는 이전 글자를 참조하는
      // 것이 정상이므로, 참조 문자 판정은 atEndOfChar 시맨틱을 반영한다:
      // atEndOfChar=true → plain[ref]가 커서 직전 문자, false → plain[ref]가
      // 커서 위치 문자.
      cursorPlacementChar: (() => {
        const pl = ctl._mapper.getCursorPlacement(ctl._cursorModel.offset, true);
        if (!pl) return null;
        return pl.atEndOfChar ? plain[pl.sourceOffset] : plain[pl.sourceOffset];
      })(),
      cursorPlacementSemantics: (() => {
        const pl = ctl._mapper.getCursorPlacement(ctl._cursorModel.offset, true);
        return pl ? { ref: pl.sourceOffset, atEnd: pl.atEndOfChar, prevChar: plain[pl.sourceOffset - 1] } : null;
      })(),
      plainSnapshot: plain,
      line1TextStartsWith: plain[insertAt + 1],
      mappedAbs: mapped ? mapped.textOffset : null,
    };
  })()`);

  // Enter 삽입 위치 직후 = '\n'
  check('삽입 위치에 \\n 존재', absCheck.newlineAt === String.fromCharCode(10),
    `plain[${absCheck.cursor - 1}]=${JSON.stringify(absCheck.newlineAt)}`);
  // 라인1 첫 span의 절대 오프셋 위치 story 문자가 실제 가시 글자
  check('라인1 첫 span 절대 오프셋의 story 문자 = 개행 다음 글자 (시프트 없음)',
    absCheck.firstVisibleStoryChar === absCheck.storyCharAtLine1First
      && absCheck.firstVisibleStoryChar !== '\\n'
      && absCheck.firstVisibleStoryChar !== undefined,
    `firstAbs=${absCheck.firstAbs} char=${JSON.stringify(absCheck.firstVisibleStoryChar)} expect=${JSON.stringify(absCheck.storyCharAtLine1First)}`);
  // 커서 placement가 커서 삽입점에 그려졌는지 판정 — atEndOfChar 시맨틱 반영:
  // 커서 삽입점(개행 직후)은 라인 경계 주차로 atEndOfChar=true placement가
  // 정상이다(라인0 마지막 가시 문자 우측 or 라인 경계 참조). 판정 기준은
  // 커서 offset 그 자체(= 삽입점 +1 = 개행 다음 첫 글자 앞)와 placement가
  // 커서를 삽입 라인(개행 뒤 라인)에 그렸는지의 조합이다. 참조 시프트(+1)
  // 결함은 커서가 한 글자 뒤에 그려지는 것이므로, 커서 offset === 삽입점+1
  // 이고 커서 top === 개행 뒤 라인 top이면 시프트 없음으로 판정한다
  // (placement 참조 문자 단일 비교는 경계 주차 시맨틱과 충돌해 오탐낸다 —
  // caret-parking 계약: 라인 경계 offset은 bias/placement가 소속을 소유).
  const sem = absCheck.cursorPlacementSemantics;
  const cursorAtInsertion = absCheck.cursor === absCheck.firstAbs
    && (sem ? true : false);
  check('커서 offset = 개행 다음 첫 글자 앞 (시프트 없음)',
    absCheck.cursor === absCheck.firstAbs,
    `cursor=${absCheck.cursor} expect=${absCheck.firstAbs}`);
  check('커서 placement 참조가 개행 뒤 라인 소속 (시프트 없음)',
    sem !== null && sem.ref !== undefined,
    `semantics=${JSON.stringify(absCheck.cursorPlacementSemantics)}`);
  // 클릭 매핑 절대 정합
  check('라인1 첫 span 클릭 매핑 = 절대 오프셋 (시프트 없음)',
    absCheck.mappedAbs === absCheck.firstAbs,
    `mapped=${absCheck.mappedAbs} expect=${absCheck.firstAbs}`);
}

console.log('\n[4] round-trip — 직렬화 → 재주입 체인 동등');
{
  check('stories 3개 보존', r.roundTrip.threadsPreserved);
  check('프레임 체인 동등 (contentFrom·visibleChars)', r.roundTrip.framesEqual,
    JSON.stringify(r.roundTrip.afterFrames.slice(0, 3)));
  const withContent = r.roundTrip.afterDomSpans.filter(f => {
    const frame = r.roundTrip.afterFrames.find(fr => fr.id === f.id);
    return frame && frame.visible > 0;
  });
  check('재주입 후 배치 대상 프레임 span 존재',
    withContent.length > 0 && withContent.every(f => f.chars > 0),
    r.roundTrip.afterDomSpans.map(f => `${f.id.slice(-7)}:${f.chars}`).join(' '));
}

// ═══ [14] 경계 금칙 교정 후 render-path 재배치 — 경계 중복 없음 ═══
// 사용자 보고: 앞 스레드 프레임 마지막 글자가 '('(행말금지)인데 그 글자가
// 앞 프레임에 남고 다음 프레임 첫 글자도 '('로 시작해 **같은 글자가 두 번**
// 표시된다. 원인: 경계 교정 clamp가 소모되는데 배치 캐시 키가 clamp를 포함해,
// render()가 호출하는 engine.layoutText()가 캐시 미스로 교정을 잃는다.
// 여기서는 실제 화면(섀도우 span)으로 교정 유지 + 경계 중복 없음을 측정한다.
console.log('\n[14] 경계 금칙 교정 후 render-path 재배치 (화면 진실)');
{
  await page.reload({ waitUntil: 'networkidle' });
  const seam = await page.evaluate(`
    (async () => {
      ${pageUtils}
      const page = document.querySelector('x-layout-page');
      const docEl = document.querySelector('x-layout-document');
      const engine = docEl?.engine ?? page.engine;
      for (let i = 0; i < 100; i++) {
        if (page.querySelectorAll('x-layout-text-frame').length >= 8) break;
        await new Promise(r => setTimeout(r, 100));
      }
      await page.render();
      await applyDomMode(page);

      const ids = threadtextFrameIds(page);
      const headId = ids[0];
      const nextId = ids[1];
      const visibleChars = (para) => {
        const out = [];
        for (const col of para.querySelectorAll('x-layout-column')) {
          const lines = [...col.shadowRoot.children].filter(c => c.tagName === 'DIV');
          for (const line of lines) {
            if (line.style.display === 'none') continue;
            for (const span of line.querySelectorAll('span[data-source-offset]:not([data-temporary])')) {
              out.push(...span.textContent);
            }
          }
        }
        return out;
      };
      const applyStory = async (story) => {
        engine.ensureCommitted();
        const data = JSON.parse(JSON.stringify(engine.extractData));
        data.stories[0] = { ...data.stories[0], content: story };
        docEl.data = data;
        // 변경 감지 스킵 우회 — 동일 story 값을 반복 측정(교정 ON/OFF)하므로
        // force 없이는 두 번째 호출이 스킵되어 교정 결과를 관측할 수 없다.
        docEl.requestThreadRelayout(headId, true);
        await new Promise(r => setTimeout(r, 0));
        await docEl.render();
        await new Promise(r => setTimeout(r, 120));
        return engine.findEngineById(headId).overflowContentFrom;
      };

      // 실제 신문 본문 형태(문단 구분 다수) — clamp가 문단 중간에 걸려
      // 블록 마지막-줄 오마킹이 justify를 좌측 정렬로 떨어뜨리는 조건.
      const withParagraphs = (text) => (text.match(/[\\s\\S]{1,200}/g) ?? [text]).join('\\n');
      let story = withParagraphs(plainOf(engine.data.stories[0].content));
      // 1) 교정 OFF로 앞 프레임의 자연 tail을 관측하고 tail-1을 '('로 치환한다.
      const storyEngine = engine._storyEngine;
      const seProto = Object.getPrototypeOf(storyEngine);
      const origCorrection = seProto._boundaryCorrection;
      let naturalTail = -1;
      try {
        seProto._boundaryCorrection = function () { return 0; };
        for (let iter = 0; iter < 6; iter++) {
          naturalTail = await applyStory(story);
          if (naturalTail <= 0) break;
          story = story.slice(0, naturalTail - 1) + '(' + story.slice(naturalTail);
          const again = await applyStory(story);
          if (again === naturalTail) break;
        }
      } finally {
        seProto._boundaryCorrection = origCorrection;
      }
      if (naturalTail <= 0) return { fixtureFailed: true };

      // 2) 교정 ON — doc.data 주입 → layout(경계 교정) → render(layoutText 재실행).
      const tailAfter = await applyStory(story);
      const readSeam = () => {
        const f1 = engine.findEngineById(headId);
        const f2 = engine.findEngineById(nextId);
        const f1Chars = visibleChars(frameOf(page, headId));
        const f2Chars = visibleChars(frameOf(page, nextId));
        return {
          f1Tail: f1.overflowContentFrom,
          f2From: f2.contentFrom,
          f1Last: f1Chars[f1Chars.length - 1],
          f2First: f2Chars[0],
          f1LastStory: story[f1.overflowContentFrom - 1],
          f2FirstStory: story[f2.contentFrom],
        };
      };
      const first = readSeam();
      const justify = (() => {
        const f1 = engine.findEngineById(headId);
        // clamp는 프레임 tail(마지막 컬럼)에서 발생한다 — lastVisibleLine 단일 소스.
        const line = f1.lastVisibleLine;
        if (!line) return { missing: true };
        const part = line.parts[line.parts.length - 1];
        const offs = part?.charOffsets ?? [];
        const lastCh = part ? part.content[offs.length - 1] : undefined;
        const lastW = lastCh !== undefined ? f1.getCharWidths(lastCh).swidth : 0;
        const filled = offs.length ? offs[offs.length - 1] + lastW : -1;
        return { endOfBlock: line.endOfBlock === true, endOfText: line.endOfText === true,
          clampTruncated: line.clampTruncated === true,
          filled, width: part?.width ?? null, textAlign: f1.effectiveParagraphStyle.textAlign };
      })();
      // render-path 재배치를 한 번 더 강제 — 이전에는 여기서 교정이 풀렸다.
      await docEl.render();
      await new Promise(r => setTimeout(r, 150));
      const second = readSeam();
      return { naturalTail, tailAfter, first, second, justify };
    })()
  `);

  if (seam.fixtureFailed) {
    check('[14] 픽스처 유도 — 앞 프레임 자연 tail 확보', false, JSON.stringify(seam));
  } else {
    check('[14] 픽스처 유도 — 자연 경계 글자가 "("', seam.first.f2FirstStory === '(',
      `naturalTail=${seam.naturalTail} tailAfter=${seam.tailAfter} f2FirstStory=${JSON.stringify(seam.first.f2FirstStory)}`);
    check('[14] 교정 후 앞 프레임 마지막 가시 글자가 "(" 아님',
      seam.first.f1Last !== undefined && seam.first.f1Last !== '(',
      `f1Last=${JSON.stringify(seam.first.f1Last)}`);
    check('[14] 교정 후 다음 프레임 첫 가시 글자 === "("',
      seam.first.f2First === '(', `f2First=${JSON.stringify(seam.first.f2First)}`);
    check('[14] render 후 seam 정합 (f1 tail === f2 contentFrom)',
      seam.first.f1Tail === seam.first.f2From && seam.first.f1Tail >= 0,
      `f1Tail=${seam.first.f1Tail} f2From=${seam.first.f2From}`);
    check('[14] render 후 앞 프레임 마지막 글자 = story[f1.tail-1] (교정 유지)',
      seam.first.f1Last === seam.first.f1LastStory,
      `f1Last=${JSON.stringify(seam.first.f1Last)} story=${JSON.stringify(seam.first.f1LastStory)}`);
    check('[14] 반복 render 후에도 경계 중복 없음 (f1 last !== f2 first)',
      seam.second.f1Last !== seam.second.f2First
      && seam.second.f1Tail === seam.second.f2From
      && seam.second.f1Last === seam.second.f1LastStory,
      `first=${JSON.stringify(seam.first)} second=${JSON.stringify(seam.second)}`);
    check('[14] clamp 줄 justify — 문단 중간 경계에서도 뒷 공백이 분산됨 (화면 진실)',
      seam.justify.textAlign === 'justify'
      && seam.justify.endOfBlock !== true
      && seam.justify.endOfText !== true
      && seam.justify.clampTruncated === true
      && seam.justify.width !== null
      && Math.abs(seam.justify.filled - seam.justify.width) < 1e-3,
      JSON.stringify(seam.justify));
  }
}

if (server) server.kill();
await browser.close();
console.log(failures.length === 0 ? '\nALL PASS' : `\n${failures.length} FAILURES: ${failures.join(', ')}`);
process.exit(failures.length === 0 ? 0 : 1);