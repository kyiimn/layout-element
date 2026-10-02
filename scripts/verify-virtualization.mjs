/**
 * DOM 가상화 검증: park/unpark, data 세터 부활 방지(G1), 재마운트 커서 복원(P1),
 * detach 서브트리 정리(P3), PageMountManager 마운트 윈도우.
 *
 * P1~P4 보강(parkPage/unparkPage/_collectChildrenData/_unregisterLayoutSubtree/
 * PageMountManager)의 정합성을 브라우저에서 검증한다. 회귀(기존 경로)는
 * verify-dom-diff/pending-style/visual-render/multicolumn/image-edit-mode/
 * caret-parking이 커버한다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-virtualization.mjs
 * ```
 */
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const BASE_PORT = 5203;

const BASE_URL_CANDIDATES = [
  'http://localhost:5175',
  'http://localhost:5173',
];

/**
 * 후보 URL이 layout-element의 bench 페이지를 실제로 서빙하는지 검증한다.
 *
 * @param {string} url - 후보 base URL
 * @returns {Promise<boolean>} bench 페이지 서빙 여부
 */
async function probe(url) {
  try {
    const res = await fetch(`${url}/examples/bench.html`);
    if (!res.ok) return false;
    const html = await res.text();
    return html.includes('<title>Layout Element Benchmark</title>');
  } catch { return false; }
}

/** 스폰한 vite 서버가 응답할 때까지 폴링한다. 최대 30초. */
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

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
page.on('pageerror', err => console.error('[pageerror]', err.message));
await page.goto(`${baseUrl}/examples/bench.html`, { waitUntil: 'networkidle' });
await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30_000 });

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

// ── 픽스처: 6페이지 문서 (page-5는 이미지 페이지) ──
const r = await page.evaluate(async () => {
  const out = {};
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  document.body.style.margin = '0';

  const text = (tag) => `${tag} 가상화검증문단입니다.`.repeat(12);
  const para = (content) => ({ type: 'paragraph', content, paragraphStyle: {}, textStyle: {} });
  const page = document.createElement('x-layout-page');
  document.body.appendChild(page);
  const item = (id, top, children) => ({
    type: 'box', id, position: 'absolute', left: 10, top, width: 170, height: 100, children,
  });
  page.data = {
    width: 190, height: 700,
    columns: 1, gap: 0,
    paragraphStyle: { lineGap: 1.2 },
    textStyle: { fontSize: 4 },
    children: [
      item('page-0', 0, para(text('P0'))),
      item('page-1', 115, para(text('P1'))),
      item('page-2', 230, para(text('P2'))),
      item('page-3', 345, para(text('P3'))),
      {
        type: 'box', id: 'page-4', position: 'absolute', left: 10, top: 460, width: 170, height: 100,
        children: [{
          type: 'box', id: 'page-4-inner', position: 'absolute', left: 5, top: 5, width: 160, height: 90,
          children: para(text('P4')),
        }],
      },
      {
        type: 'box', id: 'page-5', position: 'absolute', left: 10, top: 575, width: 170, height: 100,
        children: {
          type: 'image', x: 0, y: 0, width: 50, height: 50, objectFit: 'cover',
          originalWidth: 1, originalHeight: 1, dpi: 72,
          url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        },
      },
    ],
  };
  await page.render();
  await sleep(300);

  const em = page.editManager;
  em.textEditMode = true;
  // 단계 5 canvas 기본값화 — 이 검증기는 DOM 렌더를 전제하므로 'dom' 고정.
  for (const p of page.querySelectorAll('x-layout-paragraph')) p.renderMode = 'dom';
  await page.render();
  await sleep(300);
  const byId = (id) => page.querySelector('x-layout-box') && [...page.querySelectorAll('x-layout-box')].find(b => b.id === id);
  const domText = (pageBox) => {
    const p = pageBox.querySelector('x-layout-paragraph');
    if (!p) return null;
    return [...p.querySelectorAll('x-layout-column')]
      .map(col => [...col.shadowRoot.querySelectorAll('span[data-source-offset]')]
        .map(s => s.textContent).join('')).join('');
  };
  const engText = (pageBox) => {
    const p = pageBox.querySelector('x-layout-paragraph');
    return p ? p.engine.plainText : null;
  };
  const allMatch = () => byIds().every(id => {
    const box = byId(id);
    if (!box || !box.querySelector('x-layout-paragraph')) return true;
    return domText(box) === engText(box);
  });
  const byIds = () => ['page-0', 'page-1', 'page-2', 'page-3', 'page-4', 'page-5'];
  out.A = {
    items: page.items.length,
    engines: page.engine.childBoxEngines.length,
    textMatch: allMatch(),
  };

  // ── B. park ──
  const page2 = byId('page-2');
  const ph2 = page.parkPage('page-2');
  out.B = {
    placeholder: ph2 instanceof HTMLDivElement && ph2.getAttribute('data-parked-page') === 'page-2',
    items: page.items.length,
    parked: JSON.stringify(page.parkedPageIds),
    engines: page.engine.childBoxEngines.length,
    extractChildren: page.data.children.length,
    hasPage2: page.data.children.some(c => c.id === 'page-2'),
    placeholderIndex: Array.from(page.childNodes).indexOf(ph2),
    othersMatch: ['page-0', 'page-1', 'page-3', 'page-4'].every(id => domText(byId(id)) === engText(byId(id))),
  };

  // ── C. G1: 보관 중 data 세터 풀 라운드트립 ──
  page.data = page.data;
  await sleep(300);
  out.C = {
    items: page.items.length,
    parked: JSON.stringify(page.parkedPageIds),
    engines: page.engine.childBoxEngines.length,
    othersMatch: ['page-0', 'page-1', 'page-3', 'page-4'].every(id => domText(byId(id)) === engText(byId(id))),
  };

  // ── D. 보관 페이지 편집 후 unpark ──
  const edited = page.data;
  edited.children.find(c => c.id === 'page-2').children.content = text('P2-EDITED');
  page.data = edited;
  await sleep(300);
  const stillParked = JSON.stringify(page.parkedPageIds);
  const restored = page.unparkPage('page-2');
  await restored.render();
  await sleep(300);
  out.D = {
    stillParked,
    restored: restored && restored.id === 'page-2',
    items: page.items.length,
    order: page.items.map(b => b.id).join(','),
    parked: JSON.stringify(page.parkedPageIds),
    textMatch: domText(byId('page-2')) === engText(byId('page-2')),
    edited: engText(byId('page-2')).startsWith('P2-EDITED'),
  };

  // ── E. P1: 커서 복원 + 예약 렌더 ──
  const p1 = byId('page-1').querySelector('x-layout-paragraph');
  p1.editableText = true;
  await sleep(200);
  em.focusParagraph(p1);
  await sleep(200);
  em._focusedController.setCursor({ textOffset: 10 });
  const savedOffset = em._focusedController.cursorOffset;
  page.parkPage('page-1');
  const focusCleared = em.focusedParagraph === null;
  const p1el = page.unparkPage('page-1');
  let renderCalls = 0;
  const origRender = p1el.querySelector('x-layout-paragraph').render.bind(p1el.querySelector('x-layout-paragraph'));
  p1el.querySelector('x-layout-paragraph').render = (...a) => { renderCalls++; return origRender(...a); };
  await sleep(400);
  const p1restored = byId('page-1').querySelector('x-layout-paragraph');
  out.E = {
    savedOffset,
    focusCleared,
    controllerRecreated: !!p1restored._editController,
    cursorRestored: p1restored._editController && p1restored._editController.cursorOffset === 10,
    scheduledRender: renderCalls >= 1,
    textMatch: domText(byId('page-1')) === engText(byId('page-1')),
  };
  em.blurParagraph();

  // ── F. P3: detach 서브트리 정리 ──
  const inner = byId('page-4-inner');
  em.selectLayout(inner);
  const selBefore = em.selectedLayouts.length;
  let selDispatches = 0;
  const selListener = () => { selDispatches++; };
  em.addEventListener('layoutSelectionChange', selListener);
  page.parkPage('page-4');
  em.removeEventListener('layoutSelectionChange', selListener);
  const img = byId('page-5').querySelector('x-layout-image');
  em.focusImage(img);
  const imgModeBefore = em.imageEditMode;
  page.parkPage('page-5');
  out.F = {
    selBefore,
    selAfter: em.selectedLayouts.length,
    selDispatches,
    imgModeBefore,
    focusedImageCleared: em.focusedImage === null,
    imgModeOff: em.imageEditMode === false,
  };
  page.unparkPage('page-4');
  page.unparkPage('page-5');
  await sleep(300);

  // ── H. parked 오버레이 회피 (핵심) ──
  // 텍스트 박스(z1)와 교차하는 이미지 박스(z10, box 모드)를 최상위 형제로 둔다.
  // overlayElements는 엔진 트리 기준이므로 이미지 페이지 분리 후에도 회피해야 한다.
  const docH = document.createElement('x-layout-page');
  document.body.appendChild(docH);
  const hovText = '회피검증본문가나다라.'.repeat(40);
  docH.data = {
    width: 190, height: 300, columns: 1, gap: 0,
    paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 },
    children: [
      { type: 'box', id: 'hov-text', position: 'absolute', left: 10, top: 10, width: 170, height: 100, zIndex: 1,
        children: { type: 'paragraph', content: hovText, paragraphStyle: {}, textStyle: {} } },
      // objectFit none + 명시 rect: displayRect가 입력 그대로 확정되어
      // 경계 일치(line top == image top) 같은 기하학적 우연을 피한다.
      // cover 모드는 비율 맞춤으로 rect가 재계산되어 테스트가 비결정적이 된다.
      { type: 'box', id: 'hov-img', position: 'absolute', left: 60, top: 30, width: 80, height: 60, zIndex: 10,
        children: { type: 'image', x: 0, y: 2, width: 80, height: 56, objectFit: 'none',
          originalWidth: 1, originalHeight: 1, overlapMode: 'box',
          url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' } },
    ],
  };
  await docH.render();
  await sleep(400);
  // 단계 5 canvas 기본값화 — H 검증은 DOM 렌더를 전제하므로 'dom' 고정 +
  // flushRender(scheduleRender는 마이크로태스크 지연이 있어 sleep으로 대기).
  for (const p of docH.querySelectorAll('x-layout-paragraph')) {
    p.renderMode = 'dom';
    p.flushRender();
  }
  await sleep(400);
  const hovPara = () => docH.querySelector('x-layout-box#hov-text, #hov-text') && [...docH.querySelectorAll('x-layout-box')].find(b => b.id === 'hov-text').querySelector('x-layout-paragraph');
  const hovDomText = () => {
    const p = hovPara();
    return [...p.querySelectorAll('x-layout-column')]
      .map(col => [...col.shadowRoot.querySelectorAll('span[data-source-offset]')].map(s => s.textContent).join('')).join('');
  };
  const hovSplit = () => hovPara().engine.columnContents[0].some(l => l.parts.length > 1);
  const H1 = { split: hovSplit(), match: hovDomText() === hovPara().engine.plainText };
  // 이미지 페이지 분리 → 텍스트 재계산(콘텐츠 변경으로 캐시 무효화 강제) → 회피 유지?
  docH.parkPage('hov-img');
  const pd = hovPara().data;
  pd.content = pd.content + '가';
  hovPara().data = pd;
  await sleep(500);
  const H2 = {
    split: hovSplit(),
    match: hovDomText() === hovPara().engine.plainText,
    engines: docH.engine.childBoxEngines.length,
  };
  // print-equivalent: 가시 글자 중심이 이미지 rect 안에 없음 (0.05mm 엡실론)
  const imgRect = docH.engine.childBoxEngines.find(e => e.data.id === 'hov-img')
    .childEngines[0].displayRect;
  const ix0 = imgRect.absLeft + 0.05, ix1 = imgRect.absLeft + imgRect.absWidth - 0.05;
  const iy0 = imgRect.absTop + 0.05, iy1 = imgRect.absTop + imgRect.absHeight - 0.05;
  const spanned = new Set([...hovPara().querySelectorAll('x-layout-column')]
    .flatMap(col => [...col.shadowRoot.querySelectorAll('span[data-source-offset]')]
      .map(s => Number(s.dataset.sourceOffset))));
  let inside = 0, checked = 0;
  for (const off of spanned) {
    const rc = hovPara().engine.getCharRect(off);
    if (!rc) continue;
    checked++;
    const cx = rc.left + rc.width / 2, cy = rc.top + rc.height / 2;
    if (cx > ix0 && cx < ix1 && cy > iy0 && cy < iy1) inside++;
  }
  const H3 = { checked, inside };
  docH.unparkPage('hov-img');
  await sleep(400);
  const H4 = { split: hovSplit(), match: hovDomText() === hovPara().engine.plainText };
  docH.remove();
  out.H = { H1, H2, H3, H4 };

  // ── K. 스레드 + park (엔진 story 보존) ──
  // parked 스냅샷은 extractData 기반이라 비-head 프레임 content가 undefined다.
  // _buildParagraphEngine의 `?? pe.textContent` 가드가 story를 보존해야 하며,
  // 분리 상태에서도 체인 feed-forward가 parked 프레임 엔진을 갱신해야 한다.
  const docT = document.createElement('x-layout-page');
  document.body.appendChild(docT);
  const kStory = '스레드파크검증본문가나다라.'.repeat(110);
  docT.data = {
    width: 190, height: 400, columns: 1, gap: 0,
    paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 },
    threads: [{ id: 'kt', paragraphIds: ['tframe-0', 'tframe-1'], content: kStory }],
    children: [
      { type: 'box', id: 'tpage-0', position: 'absolute', left: 10, top: 0, width: 170, height: 100,
        children: { type: 'paragraph', id: 'tframe-0', content: kStory, paragraphStyle: {}, textStyle: {} } },
      { type: 'box', id: 'tpage-1', position: 'absolute', left: 10, top: 115, width: 170, height: 100,
        children: { type: 'paragraph', id: 'tframe-1', content: '', paragraphStyle: {}, textStyle: {} } },
      { type: 'box', id: 'tpage-2', position: 'absolute', left: 10, top: 230, width: 170, height: 100,
        children: { type: 'paragraph', id: 'tpara-2', content: '일반문단가나다라.', paragraphStyle: {}, textStyle: {} } },
    ],
  };
  await docT.render();
  await sleep(400);
  // 단계 5 canvas 기본값화 — K 검증은 DOM 렌더를 전제하므로 'dom' 고정 +
  // flushRender(scheduleRender는 마이크로태스크 지연이 있어 sleep으로 대기).
  for (const p of docT.querySelectorAll('x-layout-paragraph')) {
    p.renderMode = 'dom';
    p.flushRender();
  }
  await sleep(400);
  const tbox = (id) => [...docT.querySelectorAll('x-layout-box')].find(b => b.id === id);
  const tpara = (boxId) => tbox(boxId).querySelector('x-layout-paragraph');
  // 엔진 배치 텍스트 (visible만 — 오버플로우 라인은 DOM에 span이 없으므로 제외).
  // renderText와 동일 규칙: effective 높이 누적 초과분은 스킵한다.
  const engVisibleText = (pe) => {
    const cols = pe.columnContents;
    const inheritH = pe.inheritStyle?.parentHeight ?? 0;
    const effH = inheritH + (pe.baseLineHeight - pe.fontSize);
    let out = '';
    for (const col of cols) {
      let acc = 0, hid = false;
      for (const line of col) {
        const lh = line.lineHeight ?? pe.baseLineHeight;
        const ov = hid || (effH > 0 && acc + lh > effH + 1e-6);
        if (ov) { hid = true; continue; }
        acc += lh;
        for (const part of line.parts) out += part.content.join('');
      }
    }
    return out;
  };
  const domTextOf = (p) => [...p.querySelectorAll('x-layout-column')]
    .map(col => [...col.shadowRoot.querySelectorAll('span[data-source-offset]')].map(s => s.textContent).join('')).join('');
  const engFrame1 = () => docT.engine.findEngineById('tframe-1');
  const K0match = domTextOf(tpara('tpage-1')) === engVisibleText(engFrame1());
  const cfBefore = engFrame1().contentFrom;
  const domBefore = domTextOf(tpara('tpage-1'));
  docT.parkPage('tpage-1');
  docT.data = docT.data;
  await sleep(300);
  const K1 = {
    parked: JSON.stringify(docT.parkedPageIds),
    items: docT.items.length,
    storyKept: engFrame1().textContent.length === kStory.length,
    contentFromKept: engFrame1().contentFrom === cfBefore,
    engines: docT.engine.childBoxEngines.length,
  };
  const restoredT = docT.unparkPage('tpage-1');
  await restoredT.render();
  await sleep(300);
  const K2 = {
    restored: restoredT && restoredT.id === 'tpage-1',
    stable: domTextOf(tpara('tpage-1')) === domBefore,
    match: domTextOf(tpara('tpage-1')) === engVisibleText(engFrame1()),
  };
  // 분리 상태 체인 전파: head 타이핑 → parked 프레임 엔진 갱신 → 복원 시 화면 반영
  docT.parkPage('tpage-1');
  const cfParked = engFrame1().contentFrom;
  const emT = docT.editManager;
  emT.textEditMode = true;
  const headP = tpara('tpage-0');
  headP.editableText = true;
  await sleep(200);
  emT.focusParagraph(headP);
  await sleep(200);
  emT._focusedController._textarea.focus();
  emT._focusedController.setCursor({ textOffset: 0 });
  document.execCommand('insertText', false, 'Q');
  await sleep(800);
  const K3engine = {
    shifted: engFrame1().contentFrom === cfParked + 1,
    engines: docT.engine.childBoxEngines.length,
  };
  const restoredT2 = docT.unparkPage('tpage-1');
  await restoredT2.render();
  await sleep(300);
  const K3 = {
    ...K3engine,
    // head 삽입은 하류 slice의 주소만 +1 옮기고 내용물은 동일하다
    // (동일 용량 소비) — DOM 불변이 정답이다. 전파 증명은 shifted가 담당한다.
    stable: domTextOf(tpara('tpage-1')) === domBefore,
    match: domTextOf(tpara('tpage-1')) === engVisibleText(engFrame1()),
  };
  // ── K4. 범위-증명 스코프: tail 타이핑은 prefix를 건드리지 않는다 ──
  // frame-1(마지막, 마운트)에 타이핑 → frame-0은 엔진(layoutText 0회)도
  // DOM(render-complete 미발화, span 생존)도 손대지 않아야 한다.
  // 경계 글자가 한글 음절이므로 금칙 교정 발화 없음 (결정적).
  // 주의: 포커스 동기화 자체가 index 모드 flush를 유발하므로 (오늘과 동일,
  // 경계+하류만 배치) warmup 1타 후 델타만 측정한다.
  const tailP = tpara('tpage-1');
  emT.focusParagraph(tailP);
  await sleep(200);
  const markF0 = tpara('tpage-0').querySelector('x-layout-column').shadowRoot.querySelector('span[data-source-offset]');
  const engF0 = docT.engine.findEngineById('tframe-0');
  let f0Layouts = 0;
  const origLayoutF0 = engF0.layoutText.bind(engF0);
  engF0.layoutText = (...a) => { f0Layouts++; return origLayoutF0(...a); };
  let rcCount = 0;
  const rcListener = () => { rcCount++; };
  emT._focusedController._textarea.focus();
  emT._focusedController.setCursor({ textOffset: engFrame1().contentFrom + 5 });
  document.execCommand('insertText', false, 'A');
  await sleep(800);
  f0Layouts = 0;
  rcCount = 0;
  docT.addEventListener('render-complete', rcListener);
  document.execCommand('insertText', false, 'Q');
  await sleep(800);
  docT.removeEventListener('render-complete', rcListener);
  const K4 = {
    f0Layouts,
    rcCount,
    markAlive: markF0.isConnected,
    match: domTextOf(tpara('tpage-1')) === engVisibleText(engFrame1()),
  };
  out.K4 = K4;

  // ── K5. 라인 끝 조합 커서 주차 (결함 A — 커버리지 끝 넘김 성장 시 역주행 금지) ──
  // tframe-1 커서를 커버리지 끝(contentFrom + visibleChars)에 둔 채 한글 조합을
  // 시작하면 첫 키부터 offset이 엔진 미배치 영역을 가리킨다 — placement null.
  // 폴백이 조합 시작 위치(뒷 라인 글자 좌측)로 배치하면 커서가 역주행한다.
  // 계약: 마지막 visible 글자의 atEndOfChar 주차(라인 끝 우측) 유지 + 커밋 시
  // 프레임 이관으로 커서가 새 텍스트 위치에 정착.
  // 조합 시퀀스: 초성→완성 치환 진화('ㄱ','가','가ㄴ','가나'...) — 실제 IME와 동일.
  emT._focusedController._textarea.focus();
  // 조합 전 컨트롤러 상태 정리 — K4 흔적(selection/pending) 배제:
  // blur → 재포커스로 조합 세션을 클린 부팅한다.
  emT.blurParagraph();
  await sleep(150);
  emT.focusParagraph(tailP);
  await sleep(250);
  const covEnd = engFrame1().contentFrom + engFrame1().visibleChars;
  emT._focusedController.setCursor({ textOffset: covEnd });
  await sleep(150);
  const preComposeTc = (() => {
    const tc = engFrame1().textContent;
    return Array.isArray(tc) ? JSON.stringify(tc).slice(0, 60) + '/len' + tc.map(x => typeof x === 'string' ? x.length : (x.content?.length ?? 0)).reduce((a, b) => a + b, 0) : String(tc).slice(0, 60);
  })();
  const k5PreStory = (() => { const c = docT.engine.data.threads?.[0]?.content; return Array.isArray(c) ? c.map(x => typeof x === 'string' ? x : (x.content ?? '')).join('') : String(c); })();
  const k5PreLen = k5PreStory.length;
  const growSeqs = [];
  let k5acc = '';
  for (let s = 0; s < 10; s++) {
    if (s % 2 === 0) k5acc += 'ㄱ'; else k5acc = k5acc.slice(0, -1) + '가';
    growSeqs.push(k5acc);
  }
  const k5 = await (async () => {
    const ctrl = emT._focusedController;
    const taK = ctrl._textarea;
    const pK = tpara('tpage-1');
    const cursorElK = () => pK.shadowRoot.querySelector('x-layout-cursor');
    const track = [];
    taK.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    const k5Start = ctrl._cursorModel.offset;
    // 절대 → window 로컬 환산 (textarea value는 window 슬라이스 — ⑥ 계약).
    // 미환산 시 slice(절대)가 ta 전체를 넘어 조합 재합성과 커밋 diff를 오염.
    const winStartK5 = ctrl._taWindowStart();
    const k5StartLocal = k5Start - winStartK5;
    for (const data of growSeqs) {
      const curV = taK.value;
      const prevLen = ctrl._compositionData?.length ?? 0;
      taK.value = curV.slice(0, k5StartLocal) + data + curV.slice(k5StartLocal + prevLen);
      taK.setSelectionRange(k5StartLocal + data.length, k5StartLocal + data.length);
      taK.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data }));
      taK.dispatchEvent(new InputEvent('input', { bubbles: true, data, isComposing: true }));
      await sleep(60);
      const cEl = cursorElK();
      track.push({
        data,
        offset: ctrl._cursorModel.offset,
        x: cEl ? cEl.left : null,
        placementNull: ctrl._mapper.getCursorPlacement(ctrl._cursorModel.offset, true) === null,
        composing: ctrl._isComposing,
      });
    }
    // 커밋
    taK.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: k5acc }));
    taK.dispatchEvent(new InputEvent('input', { bubbles: true, data: k5acc }));
    await sleep(400);
    const focusedAfter = emT.focusedParagraph;
    const tcNow = engFrame1().textContent;
    return {
      track, k5Start,
      composing: ctrl._isComposing,
      storyLen: Array.isArray(tcNow) ? tcNow.map(x => typeof x === 'string' ? x.length : (x.content?.length ?? 0)).reduce((a, b) => a + b, 0) : tcNow.length,
      tcHead: (Array.isArray(tcNow) ? JSON.stringify(tcNow).slice(0, 3) + '...' + tcNow.length : String(tcNow).slice(0, 50)),
      focusedId: focusedAfter?.id ?? null,
      offsetAfter: ctrl._cursorModel.offset,
    };
  })();
  await sleep(400); // 체인 재배치 + 이관 정착 대기
  const k5CommittedStory = (() => {
    const c = docT.engine.data.threads?.[0]?.content;
    if (c === undefined) return null;
    if (Array.isArray(c)) return c.map(x => typeof x === 'string' ? x : (x.content ?? '')).join('');
    return c;
  })();
  const k5Final = {
    focusedId: emT.focusedParagraph?.id ?? null,
    offset: emT._focusedController?._cursorModel?.offset ?? -1,
  };
  const k5Verdict = {
    reproduced: k5.track.filter(t => t.placementNull).length > 0,
    // 역주행 판정: placement null 구간에서 커서 x가 조합 직전(성장 이전) x보다
    // 왼쪽으로 돌아가면 실패 — 조합 시작 직전 x를 마지막 non-null x로 근사.
    noBackJump: (() => {
      const firstNull = k5.track.findIndex(t => t.placementNull);
      if (firstNull <= 0) return true;
      const preX = k5.track[firstNull - 1].x;
      if (preX === null) return true;
      return k5.track.slice(firstNull).every(t => t.x === null || t.x >= preX - 0.5);
    })(),
    // 조합 커밋 순증: 초성/완성 치환 진화의 최종 길이 = ceil(키 수/2).
    // story 보존 판정: 커밋 후 story === 조합 전 story에 acc가 삽입된 형태.
    storyKept: k5CommittedStory === null ? false
      : typeof k5CommittedStory === 'string'
        ? // 기준선: 조합 직전 preComposeTc 길이(K3/K4 삽입 포함) + 조합 커밋 순증.
          // head/tail은 kStory가 아닌 조합 직전 상태와 비교해야 K3/K4 삽입 흔적이
          // 오탐이 되지 않는다 — covEnd 위치는 조합 직전 커버리지 끝 = pre 삽입점.
          k5CommittedStory.length === k5PreLen + k5acc.length
          && k5CommittedStory.slice(covEnd, covEnd + k5acc.length) === k5acc
          && k5CommittedStory.slice(0, covEnd) === k5PreStory.slice(0, covEnd)
          && k5CommittedStory.slice(covEnd + k5acc.length) === k5PreStory.slice(covEnd)
        : false,
    transferredAfterCommit: k5Final.focusedId === 'tframe-1' || k5Final.focusedId === null,
  };
  const k5StoryDebug = (() => {
    const s = k5CommittedStory;
    if (typeof s !== 'string') return { why: 'not string', got: typeof s };
    const headMis = (() => { const a = s.slice(0, covEnd), b = k5PreStory.slice(0, covEnd); for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) return i; return -1; })();
    const tailMis = (() => { const a = s.slice(covEnd + k5acc.length), b = k5PreStory.slice(covEnd); for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) return i; return -1; })();
    return { len: s.length, headDif: headMis, tailDif: tailMis, preLen: k5PreLen, insertAt: s.slice(covEnd, covEnd + k5acc.length), expected: k5acc, expLen: k5PreLen + k5acc.length };
  })();
  out.K5 = { ...k5Verdict, track: k5.track, k5Final, composingStoryLen: k5.storyLen, k5TcHead: k5.tcHead, preComposeTc, k5StoryDebug };

  // ── K6. 라인 중간 삽입 조합 무결성 (결함 C 반대 방향 — 내부 삽입점) ──
  // 커서를 커버리지 내부(cf+20)에 두고 초성→완성 치환 조합 → 커밋 —
  // 삽입 위치에 조합 결과가 정확히 1회 삽입되고 window/model 정합 유지.
  // 결함 C(커밋 중복)와 결함 A(역주행) 둘 다 이 시나리오에서는 발현되지 않아야.
  const docK6 = document.createElement('x-layout-page');
  document.body.appendChild(docK6);
  docK6.data = {
    width: 190, height: 400, columns: 1, gap: 0,
    paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 },
    threads: [{ id: 'kt6', paragraphIds: ['kf6-0', 'kf6-1'], content: kStory }],
    children: [
      { type: 'box', id: 'kb6-0', position: 'absolute', left: 10, top: 0, width: 170, height: 100,
        children: { type: 'paragraph', id: 'kf6-0', content: kStory, paragraphStyle: {}, textStyle: {} } },
      { type: 'box', id: 'kb6-1', position: 'absolute', left: 10, top: 115, width: 170, height: 100,
        children: { type: 'paragraph', id: 'kf6-1', content: '', paragraphStyle: {}, textStyle: {} } },
    ],
  };
  await docK6.render();
  await sleep(300);
  for (const p of docK6.querySelectorAll('x-layout-paragraph')) { p.renderMode = 'dom'; p.flushRender(); }
  await sleep(300);
  const emK6 = docK6.editManager;
  emK6.textEditMode = true;
  const k6TailFrame = () => docK6.engine.findEngineById('kf6-1');
  let k6TailP = null;
  for (const b of docK6.querySelectorAll('x-layout-box')) { if (b.id === 'kb6-1') { k6TailP = b.querySelector('x-layout-paragraph'); break; } }
  k6TailP.editableText = true;
  await sleep(150);
  emK6.focusParagraph(k6TailP);
  await sleep(250);
  const ctrl6 = emK6._focusedController;
  const ta6 = ctrl6._textarea;
  ta6.focus();
  await sleep(150);
  const pe6 = k6TailFrame();
  const ins6 = pe6.contentFrom + 20;
  ctrl6.setCursor({ textOffset: ins6 });
  await sleep(150);
  const k6Seqs = [];
  let k6acc = '';
  for (let s = 0; s < 10; s++) {
    if (s % 2 === 0) k6acc += 'ㅎ'; else k6acc = k6acc.slice(0, -1) + '하';
    k6Seqs.push(k6acc);
  }
  const k6 = await (async () => {
    ta6.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    const start6 = ctrl6._cursorModel.offset;
    const ws6 = ctrl6._taWindowStart();
    const sL6 = start6 - ws6;
    const track6 = [];
    for (const data of k6Seqs) {
      const prevLen = ctrl6._compositionData?.length ?? 0;
      ta6.value = ta6.value.slice(0, sL6) + data + ta6.value.slice(sL6 + prevLen);
      ta6.setSelectionRange(sL6 + data.length, sL6 + data.length);
      ta6.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data }));
      ta6.dispatchEvent(new InputEvent('input', { bubbles: true, data, isComposing: true }));
      await sleep(60);
      track6.push({ data, sLen: ctrl6._paragraph.model.plainText.length });
    }
    ta6.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: k6acc }));
    ta6.dispatchEvent(new InputEvent('input', { bubbles: true, data: k6acc }));
    await sleep(500);
    const committed6 = (() => { const c = docK6.engine.data.threads?.[0]?.content; return Array.isArray(c) ? c.map(x => typeof x === 'string' ? x : (x.content ?? '')).join('') : String(c); })();
    // 삽입 위치 무결성: 삽입점에 k6acc가 정확히 1회, 나머지 원본 보존
    const base6 = kStory.slice(0, ins6) + k6acc + kStory.slice(ins6);
    return {
      trackLen: track6[track6.length - 1]?.sLen,
      committedLen: committed6.length,
      insertedExact: committed6 === base6,
      cursor: ctrl6._cursorModel.offset,
      composingCleared: !ctrl6._isComposing,
    };
  })();
  const k6Verdict = {
    // 조합 중 매 초성 키 +1, 완성 치환 +0 — 최종 = kStory.length + 5
    composeMonotonic: k6.trackLen === kStory.length + 5,
    // 커밋 후: 삽입 위치 정확 1회 (결함 C — 중복 삽입 방지)
    commitExact: k6.insertedExact && k6.committedLen === kStory.length + 5,
    cursorSettled: k6.cursor === ins6 + k6acc.length,
    composingCleared: k6.composingCleared,
  };
  out.K6 = { ...k6Verdict, detail: k6 };
  emK6.blurParagraph();
  docK6.remove();
  emT.blurParagraph();
  docT.remove();
  // out.K의 K5/K6는 판정 객체 참조 — r.K5는 out.K5를 소비한다 (K5/K6는 out.K 값 자체가 아니므로 생략 — out.K5/out.K6 직접 소비)
  out.K = { K0match, K1, K2, K3 };

  // ── G. PageMountManager ──
  // 주의: bench 페이지(상단 bench 문서와 검증 문서를 공유)이므로 절대 스크롤
  // 좌표가 아니라 scrollIntoView로 대상 페이지를 뷰포트에 둔다.
  const { PageMountManager } = await import('/src/utils/page-mount-manager.ts');
  const mgr = new PageMountManager({ page: page, window: 1 });
  mgr.attach();
  await sleep(500);
  const scrollPageIntoView = (id, block) => {
    const box = byId(id);
    const node = box ?? page.querySelector(`div[data-parked-page="${id}"]`);
    if (node) node.scrollIntoView({ block: block ?? 'start' });
  };
  const page0H = byId('page-0').offsetHeight;
  scrollPageIntoView('page-5', 'end');
  await sleep(600);
  const mountedBottom = mgr.mountedIds;
  const ph0 = page.querySelector('div[data-parked-page="page-0"]');
  const gBottom = {
    mounted: mountedBottom.join(','),
    page0Parked: !mountedBottom.includes('page-0'),
    page5Mounted: mountedBottom.includes('page-5'),
    placeholderSized: !!ph0 && Math.abs(ph0.offsetHeight - page0H) <= 1,
  };
  scrollPageIntoView('page-0', 'start');
  await sleep(600);
  const gTop = {
    page0Remounted: mgr.mountedIds.includes('page-0'),
    textMatch: domText(byId('page-0')) === engText(byId('page-0')),
  };
  mgr.pin('page-1');
  scrollPageIntoView('page-5', 'end');
  await sleep(600);
  const pinnedKept = mgr.mountedIds.includes('page-1');
  mgr.unpin('page-1');
  scrollPageIntoView('page-4', 'center');
  await sleep(600);
  const unpinnedGone = !mgr.mountedIds.includes('page-1');
  // G1 + 매니저: 플레이스홀더 존재 상태에서 data 세터 — 부활 없음
  const mountedBefore = mgr.mountedIds.length;
  page.data = page.data;
  await sleep(300);
  const gRoundTrip = {
    mountedCountStable: mgr.mountedIds.length === mountedBefore,
    engines: page.engine.childBoxEngines.length,
    extractChildren: page.data.children.length,
  };
  mgr.detach();
  // 원복: 전부 마운트
  for (const id of [...page.parkedPageIds]) {
    const el = page.unparkPage(id);
    if (el) await el.render();
  }
  await sleep(300);
  out.G = {
    ...gBottom, ...gTop, pinnedKept, unpinnedGone, ...gRoundTrip,
    allRemounted: page.items.length === 6,
    finalMatch: byIds().every(id => {
      const box = byId(id);
      if (!box || !box.querySelector('x-layout-paragraph')) return true;
      return domText(box) === engText(box);
    }),
  };

  // ── J. 성능 이득 실측 (30페이지) ──
  const docJ = document.createElement('x-layout-page');
  document.body.appendChild(docJ);
  const jchildren = [];
  for (let i = 0; i < 30; i++) {
    jchildren.push({
      type: 'box', id: `jpage-${i}`, position: 'absolute', left: 10, top: i * 115, width: 170, height: 100,
      children: { type: 'paragraph', content: `페이지${i}번-가상화성능측정용본문가나다라.`.repeat(35), paragraphStyle: {}, textStyle: {} },
    });
  }
  const tFull0 = performance.now();
  docJ.data = {
    width: 190, height: 30 * 115, columns: 1, gap: 0,
    paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 }, children: jchildren,
  };
  await docJ.render();
  await sleep(500);
  // 단계 5 canvas 기본값화 — J 성능 실측은 DOM span 수를 전제하므로 'dom' 고정.
  for (const p of docJ.querySelectorAll('x-layout-paragraph')) p.renderMode = 'dom';
  await docJ.render();
  const tFull1 = performance.now();
  const countSpans = () => docJ.querySelectorAll('x-layout-box').length === 0 ? 0 :
    [...docJ.querySelectorAll('x-layout-paragraph')].reduce((n, p) =>
      n + [...p.querySelectorAll('x-layout-column')].reduce((m, col) =>
        m + col.shadowRoot.querySelectorAll('span[data-source-offset]').length, 0), 0);
  const fullSpans = countSpans();
  const tPark0 = performance.now();
  const parkedIds = [];
  for (let i = 0; i < 30; i++) {
    if (i < 14 || i > 16) {
      const ph = docJ.parkPage(`jpage-${i}`);
      if (ph) { ph.style.width = '644px'; ph.style.height = '378px'; parkedIds.push(`jpage-${i}`); }
    }
  }
  const tPark1 = performance.now();
  const windowedSpans = countSpans();
  const remountMs = [];
  for (const id of ['jpage-0', 'jpage-14', 'jpage-29']) {
    const t0 = performance.now();
    const el = docJ.unparkPage(id);
    if (el) await el.render();
    remountMs.push(Math.round((performance.now() - t0) * 10) / 10);
  }
  await sleep(300);
  const sampleMatch = ['jpage-0', 'jpage-14', 'jpage-29'].every(id => {
    const box = [...docJ.querySelectorAll('x-layout-box')].find(b => b.id === id);
    const p = box.querySelector('x-layout-paragraph');
    const dom = [...p.querySelectorAll('x-layout-column')]
      .map(col => [...col.shadowRoot.querySelectorAll('span[data-source-offset]')].map(s => s.textContent).join('')).join('');
    return dom === p.engine.plainText;
  });
  docJ.remove();
  out.J = {
    fullRenderMs: Math.round(tFull1 - tFull0),
    fullSpans,
    parkTotalMs: Math.round((tPark1 - tPark0) * 10) / 10,
    parkedCount: parkedIds.length,
    windowedSpans,
    remountMs,
    sampleMatch,
  };

  window.__vdoc = page;

  return out;
});

// ── I. 리사이즈 기반 attach/detach ──
// 리사이즈는 IO를 재발화한다. 엔진(mm)은 무영향이어야 하고 마운트 집합만 변한다.
// 뷰포트 변경은 Node 컨텍스트(page.setViewportSize)에서 수행하므로 단계별 evaluate로 나눈다.
const ri1 = await page.evaluate(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const { PageMountManager } = await import('/src/utils/page-mount-manager.ts');
  const page = window.__vdoc;
  const mgr2 = new PageMountManager({ page: page, window: 1 });
  mgr2.attach();
  window.__mgr2 = mgr2;
  const box = [...page.querySelectorAll('x-layout-box')].find(b => b.id === 'page-2');
  if (box) box.scrollIntoView({ block: 'center' });
  await sleep(600);
  const domText = (pageBox) => {
    const p = pageBox.querySelector('x-layout-paragraph');
    return [...p.querySelectorAll('x-layout-column')]
      .map(col => [...col.shadowRoot.querySelectorAll('span[data-source-offset]')].map(s => s.textContent).join('')).join('');
  };
  return { baseMounted: mgr2.mountedIds.join(','), baseMatch: domText(box) === box.querySelector('x-layout-paragraph').engine.plainText };
});
await page.setViewportSize({ width: 800, height: 300 });
const ri2 = await page.evaluate(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  await sleep(800);
  const m = window.__mgr2;
  const page = window.__vdoc;
  let smallMatch = true;
  if (m.mountedIds.includes('page-2')) {
    const box = [...page.querySelectorAll('x-layout-box')].find(b => b.id === 'page-2');
    const p = box.querySelector('x-layout-paragraph');
    const dom = [...p.querySelectorAll('x-layout-column')]
      .map(col => [...col.shadowRoot.querySelectorAll('span[data-source-offset]')].map(s => s.textContent).join('')).join('');
    smallMatch = dom === p.engine.plainText;
  }
  return { smallMounted: m.mountedIds.join(','), smallCount: m.mountedIds.length, smallMatch };
});
await page.setViewportSize({ width: 800, height: 1400 });
const ri3 = await page.evaluate(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  await sleep(800);
  const m = window.__mgr2;
  return { largeMounted: m.mountedIds.join(','), largeCount: m.mountedIds.length };
});
await page.setViewportSize({ width: 800, height: 600 });
await page.evaluate(async () => {
  await new Promise(r => setTimeout(r, 600));
  window.__mgr2.detach();
});

// ── 판정 ──
check('A. 기준선: 6페이지 마운트', r.A.items === 6, `items=${r.A.items}`);
check('A. 기준선: 엔진 6엔트리', r.A.engines === 6, `engines=${r.A.engines}`);
check('A. 기준선: DOM===엔진 (전 페이지)', r.A.textMatch === true);
check('B. park: 플레이스홀더 교체', r.B.placeholder === true);
check('B. park: items 5개 (6-1)', r.B.items === 5, `items=${r.B.items}`);
check('B. park: parkedPageIds', r.B.parked === '["page-2"]', r.B.parked);
check('B. park: 엔진 6유지', r.B.engines === 6, `engines=${r.B.engines}`);
check('B. park: extractData 6유지 + page-2 포함', r.B.extractChildren === 6 && r.B.hasPage2 === true);
check('B. park: 플레이스홀더가 원래 인덱스(2)', r.B.placeholderIndex === 2, `idx=${r.B.placeholderIndex}`);
check('B. park: 나머지 페이지 정합', r.B.othersMatch === true);
check('C. G1: data 세터 후 부활 없음 (items 5)', r.C.items === 5, `items=${r.C.items}`);
check('C. G1: 보관 유지', r.C.parked === '["page-2"]', r.C.parked);
check('C. G1: 엔진 6유지', r.C.engines === 6, `engines=${r.C.engines}`);
check('C. G1: 나머지 페이지 정합', r.C.othersMatch === true);
check('D. 보관 중 편집: 보관 유지', r.D.stillParked === '["page-2"]', r.D.stillParked);
check('D. unpark 복원 + 순서 보존', r.D.restored === true && r.D.items === 6 && r.D.order === 'page-0,page-1,page-2,page-3,page-4,page-5', `order=${r.D.order}`);
check('D. unpark 후 편집 텍스트 반영 + 정합', r.D.textMatch === true && r.D.edited === true);
check('E. P1: detach 시 포커스 해제 (설계 동작)', r.E.savedOffset === 10 && r.E.focusCleared === true, `saved=${r.E.savedOffset}`);
check('E. P1: 컨트롤러 재생성 + 커서 복원', r.E.controllerRecreated === true && r.E.cursorRestored === true);
check('E. P1: 재부착 예약 렌더 실행', r.E.scheduledRender === true);
check('E. P1: 복원 후 정합', r.E.textMatch === true);
check('F. P3: 자식 선택 1개', r.F.selBefore === 1, `sel=${r.F.selBefore}`);
check('F. P3: detach 시 선택 해제 + 1회 dispatch', r.F.selAfter === 0 && r.F.selDispatches === 1, `after=${r.F.selAfter},dispatch=${r.F.selDispatches}`);
check('F. P3: 이미지 모드 진입', r.F.imgModeBefore === true);
check('F. P3: detach 시 이미지 포커스 해제 + 모드 종료', r.F.focusedImageCleared === true && r.F.imgModeOff === true);
check('G. 매니저: 하단 스크롤 시 page-0 분리 + page-5 유지', r.G.page0Parked === true && r.G.page5Mounted === true, `mounted=${r.G.mounted}`);
check('G. 매니저: 플레이스홀더 footprint 유지', r.G.placeholderSized === true);
check('G. 매니저: 상단 복귀 시 재마운트 + 정합', r.G.page0Remounted === true && r.G.textMatch === true);
check('G. 매니저: pin 유지', r.G.pinnedKept === true);
check('G. 매니저: unpin 후 분리', r.G.unpinnedGone === true);
check('G. 매니저+G1: data 세터 후 마운트 수 안정 + 엔진 완결', r.G.mountedCountStable === true && r.G.engines === 6 && r.G.extractChildren === 6);
check('G. 매니저: 전 페이지 복원 + 최종 정합', r.G.allRemounted === true && r.G.finalMatch === true);
check('K. 스레드 기준선: 프레임 DOM≡엔진', r.K.K0match === true);
check('K. park+layout 후 story 보존', r.K.K1.storyKept === true, `len vs story`);
check('K. park+layout 후 체인 유지', r.K.K1.contentFromKept === true && r.K.K1.engines === 3, `engines=${r.K.K1.engines}`);
check('K. park+layout 후 보관 유지', r.K.K1.parked === '["tpage-1"]' && r.K.K1.items === 2, `items=${r.K.K1.items}`);
check('K. unpark 후 안정 + 정합', r.K.K2.restored === true && r.K.K2.stable === true && r.K.K2.match === true);
check('K. 핵심: 분리 상태 체인 전파', r.K.K3.shifted === true);
check('K. 핵심: 복원 시 slice 안정 + 정합', r.K.K3.stable === true && r.K.K3.match === true);
check('K4. 범위-증명: prefix 엔진 미실행', r.K4.f0Layouts === 0, `layouts=${r.K4.f0Layouts}`);
check('K4. 범위-증명: prefix 렌더 미발화', r.K4.rcCount === 1, `renderCompletes=${r.K4.rcCount}`);
check('K4. 범위-증명: prefix span 생존 + tail 정합', r.K4.markAlive === true && r.K4.match === true);
check('K5. 라인 끝 조합: 커버리지 끝 넘김 재현 (placement null)', r.K5.reproduced === true, `trackNull=${r.K5.track.filter(t => t.placementNull).length}/${r.K5.track.length}`);
check('K5. 라인 끝 조합: 커서 역주행 없음 (라인 끝 주차 유지)', r.K5.noBackJump === true, `track=${r.K5.track.map(t => `${t.x?.toFixed(1) ?? '-'}${t.placementNull ? 'N' : ''}`).join(' ')}`);
check('K5. 라인 끝 조합: 조합 반영 story 보존', r.K5.storyKept === true, `storyLen=${r.K5.composingStoryLen ?? '-'} dbg=${JSON.stringify(r.K5.k5StoryDebug)}`);
check('K5. 라인 끝 조합: 커밋 후 이관/정착 + 조합 해제', r.K5.transferredAfterCommit === true, `focused=${r.K5.k5Final?.focusedId ?? '-'}`);
const k6d = r.K6?.detail;
check('K6. 라인 중간 조합: 조합 중 단조 증가 (+5)', r.K6?.composeMonotonic === true, `trackLen=${k6d?.trackLen} exp=1545`);
check('K6. 라인 중간 조합: 커밋 정확 1회 삽입 (결함 C 방지)', r.K6?.commitExact === true, `committedLen=${k6d?.committedLen} insertedExact=${k6d?.insertedExact}`);
check('K6. 라인 중간 조합: 커서 정착 + 조합 해제', r.K6?.cursorSettled === true && r.K6?.composingCleared === true, `cursor=${k6d?.cursor}`);
check('H. 오버랩 기준선: 교차 라인 파트 분할 + 정합', r.H.H1.split === true && r.H.H1.match === true);
check('H. 핵심: 분리 상태 재계산도 회피 유지 + 정합', r.H.H2.split === true && r.H.H2.match === true && r.H.H2.engines === 2);
check('H. 핵심: 가시 글자 이미지 rect 침범 0', r.H.H3.checked > 0 && r.H.H3.inside === 0, `checked=${r.H.H3.checked}`);
check('H. 복원 후 회피 + 정합', r.H.H4.split === true && r.H.H4.match === true);
check('I. 기준선(600px): page-2 중심 윈도우', ri1.baseMounted.includes('page-2') && ri1.baseMatch === true, `mounted=${ri1.baseMounted}`);
check('I. 축소(300px): 마운트 축소 + 정합', ri2.smallCount < 6 && ri2.smallMatch === true, `mounted=${ri2.smallMounted}`);
check('I. 확대(1400px): 마운트 확대', ri3.largeCount > ri2.smallCount, `large=${ri3.largeMounted} small=${ri2.smallMounted}`);
check('J. 픽스처 규모', r.J.fullSpans > 10000, `spans=${r.J.fullSpans}, fullRender=${r.J.fullRenderMs}ms`);
check('J. 윈도우 노드 절감', r.J.windowedSpans < r.J.fullSpans * 0.25, `${r.J.windowedSpans}/${r.J.fullSpans} (park ${r.J.parkTotalMs}ms)`);
check('J. 재마운트 비용', r.J.remountMs.every(ms => ms < 1000) && r.J.sampleMatch === true, `remount=[${r.J.remountMs.join(',')}]ms`);

await browser.close();
if (server) server.kill();
console.log(failures.length === 0 ? '\nALL PASS' : `\n${failures.length} FAILURES`);
process.exit(failures.length === 0 ? 0 : 1);
