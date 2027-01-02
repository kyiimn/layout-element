/**
 * 프레임 표시/숨김 브라우저 검증 (docs/EDITING_LAYOUT.md §15 — V-4~V-7·V-11·V-13).
 *
 * `examples/visibility-verify.html`을 띄워 다음을 검증한다:
 *  - V-4 화면 제외 — host computed display:none, 하위 전체 rect 0 (중첩 포함)
 *  - V-5 클릭 투과 — 숨김 프레임 자리 클릭 → 하단 프레임 선택
 *  - V-6 이벤트 차단 — predicate 4종·flatten 열거·호버·Tab 순회·마키 제외
 *  - V-7 토글 정리 — 선택 프룬·텍스트/이미지 포커스 blur·layoutSelectionChange 1회
 *  - V-11 lockup — 멤버 부분 숨김 시 lockup 선택에서 숨김 멤버 제외(데이터 유지)
 *  - V-13 undo 경로 — 문서 data 복원으로 표시 상태·display 복원, 이벤트 1회
 *
 * 실행: npx tsx scripts/verify-frame-visibility-browser.mjs
 * (vite dev 서버가 없으면 포트 5197로 자체 스폰)
 *
 * @file scripts/verify-frame-visibility-browser.mjs
 */

import { launchBrowser } from './browser-launch.mjs';
import { ensureDevServer } from './lib/dev-server.mjs';
import { createHarness, getPackageRoot } from './lib/harness.mjs';

const pkgRoot = getPackageRoot(import.meta.url);
const BASE_PORT = 5197;
const PAGE_PATH = 'examples/visibility-verify.html';
const PAGE_TITLE = 'Visibility Verify';

/**
 * 후보 URL이 이 검증 페이지를 서빙하는지 확인한다.
 *
 * @param {string} url - 후보 base URL
 * @returns {Promise<boolean>} 서빙 여부
 * @throws 없음
 */
const { baseUrl, stop } = await ensureDevServer({ port: BASE_PORT, pkgRoot, reuseCandidates: ['http://localhost:5174', 'http://localhost:5175', 'http://localhost:5173'], probeOptions: { path: `/${PAGE_PATH}`, expectedText: `<title>${PAGE_TITLE}</title>` } });

const harness = createHarness();
const { check, failures } = harness;
const pageErrors = [];
let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 1700, height: 1100 } });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto(`${baseUrl}/${PAGE_PATH}?_=${Date.now()}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(
    () => document.getElementById('ready-flag')?.textContent === 'VIS_VERIFY_READY',
    { timeout: 30_000 },
  );
  await page.waitForTimeout(600);

  /**
   * 검증 assertion.
   *
   * @param {string} name - 항목 이름
   * @param {boolean} ok - 통과 여부
   * @param {string} [detail=''] - 상세
   * @returns {void}
   * @throws 없음
   */

  const init = await page.evaluate(() => {
    const doc = document.getElementById('doc');
    const pageEl = document.querySelector('x-layout-page');
    const em = pageEl.editManager;
    window.__v = {
      doc,
      pageEl,
      em,
      frame: (id) => document.getElementById(id),
      pointInside: (id, fx = 0.5, fy = 0.5) => {
        const el = document.getElementById(id);
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width * fx, y: r.top + r.height * fy };
      },
      pageMmToClient: (mmX, mmY) => {
        const pr = pageEl.getBoundingClientRect();
        // 페이지 폭 400mm 기준 px/mm — 줌(scale)은 이미 rect에 반영되어 있다.
        const pxPerMm = pr.width / 400;
        return { x: pr.left + mmX * pxPerMm, y: pr.top + mmY * pxPerMm };
      },
      ids: (elements) => elements.map((el) => el.id),
    };
    window.__v.events = { selection: 0, focus: 0, property: [] };
    em.addEventListener('layoutSelectionChange', () => { window.__v.events.selection++; });
    em.addEventListener('focusChange', () => { window.__v.events.focus++; });
    em.addEventListener('framePropertyChange', (event) => {
      window.__v.events.property.push(event.framePropertyDetail);
    });
    return { display: getComputedStyle(document.getElementById('overlay')).display };
  });
  check('0. 문서 준비 — overlay 표시', init.display !== 'none', init.display);

  // ─── V-4: 화면 제외 + 표시 복원 ─────────────────────────────────────────
  const hideShow = await page.evaluate(async () => {
    const { em, frame } = window.__v;
    const before = document.getElementById('overlay').getBoundingClientRect();
    const innerBefore = document.getElementById('nested-inner').getBoundingClientRect();
    const returned = em.setFrameVisibility(['overlay', 'nested-container'], false);
    await new Promise((r) => setTimeout(r, 80));
    const overlay = document.getElementById('overlay');
    const inner = document.getElementById('nested-inner');
    const hiddenState = {
      returned,
      display: getComputedStyle(overlay).display,
      rectWidth: overlay.getBoundingClientRect().width,
      innerWidth: inner.getBoundingClientRect().width,
      innerDisplay: getComputedStyle(inner).display,
      beforeWidth: before.width,
      innerBeforeWidth: innerBefore.width,
    };
    em.setFrameVisibility(['overlay', 'nested-container'], true);
    await new Promise((r) => setTimeout(r, 80));
    const restored = {
      display: getComputedStyle(overlay).display,
      width: overlay.getBoundingClientRect().width,
    };
    return { hiddenState, restored };
  });
  check('V-4 숨김 host computed display:none', hideShow.hiddenState.display === 'none',
    hideShow.hiddenState.display);
  check('V-4 숨김 host rect 폭 0', hideShow.hiddenState.rectWidth === 0,
    `${hideShow.hiddenState.beforeWidth} → ${hideShow.hiddenState.rectWidth}`);
  check('V-4 중첩 자식도 미페인트(rect 0)', hideShow.hiddenState.innerWidth === 0,
    `${hideShow.hiddenState.innerBeforeWidth} → ${hideShow.hiddenState.innerWidth}`);
  check('V-4 자식 own display는 변경되지 않는다 (조상 display:none이 차단)',
    hideShow.hiddenState.innerDisplay !== 'none', hideShow.hiddenState.innerDisplay);
  check('V-4 표시 복원 시 display·rect 복원', hideShow.restored.display !== 'none' && hideShow.restored.width > 0,
    `${hideShow.restored.display} ${hideShow.restored.width.toFixed(1)}px`);

  // ─── V-5: 클릭 투과 ─────────────────────────────────────────────────────
  const clickPoint = await page.evaluate(() => window.__v.pointInside('overlay', 0.5, 0.5));
  await page.evaluate(async () => {
    const em = window.__v.em;
    em.setFrameVisibility(['overlay'], false);
    em.clearLayoutSelection(false);
    await new Promise((r) => setTimeout(r, 80));
  });
  await page.mouse.click(clickPoint.x, clickPoint.y);
  await page.waitForTimeout(150);
  const clickThrough = await page.evaluate(() => {
    const el = document.elementFromPoint(
      window.__v.pointInside('under', 0.5, 0.5).x,
      window.__v.pointInside('under', 0.5, 0.5).y,
    );
    return {
      hitFrameId: el?.id ?? null,
      selected: window.__v.ids(window.__v.em.selectedLayouts),
    };
  });
  check('V-5 숨김 자리 클릭 → 하단 프레임이 히트된다', clickThrough.hitFrameId !== 'overlay',
    `hit=${clickThrough.hitFrameId}`);
  check('V-5 숨김 프레임은 선택되지 않는다',
    clickThrough.selected.includes('under') && !clickThrough.selected.includes('overlay'),
    clickThrough.selected.join(','));

  // ─── V-6: predicate·열거·호버·Tab ───────────────────────────────────────
  const hoverPoint = await page.evaluate(() => window.__v.pointInside('under', 0.15, 0.25));
  await page.evaluate(async () => {
    window.__v.em.clearLayoutSelection(false);
    await new Promise((r) => setTimeout(r, 40));
  });
  await page.mouse.move(hoverPoint.x + 300, hoverPoint.y + 300);
  await page.mouse.move(hoverPoint.x, hoverPoint.y, { steps: 6 });
  await page.waitForTimeout(150);
  const gates = await page.evaluate(async () => {
    const { em, frame, pageEl } = window.__v;
    const overlay = frame('overlay');
    const overlayText = frame('overlay-text');
    const hovered = overlay.hasAttribute('hovered');
    const underHovered = frame('under').hasAttribute('hovered');
    em.setFrameVisibility(['nested-container'], false);
    await new Promise((r) => setTimeout(r, 60));
    em.layoutEditMode = true;
    em.textEditMode = true;
    overlay.editableLayout = true;
    await new Promise((r) => setTimeout(r, 60));
    const selectable = em.isFrameSelectable(overlay);
    const editable = em.isFrameEditable(overlay);
    const textEditable = em.isTextFrameEditable(overlayText);
    const lecEditable = em._layoutEditController?._isFrameEditable?.(overlay) ?? null;
    const frames = [];
    em._flattenFramees(pageEl, frames);
    const texts = [];
    em._flattenTextFrames(pageEl, texts);
    const flatFrames = window.__v.ids(frames);
    const flatTexts = texts.map((el) => el.id);
    // Tab 순회 — 숨김 프레임이 후보로 등장하지 않아야 한다.
    const tabSelected = [];
    for (let i = 0; i < 8; i++) {
      em.navigateByTab(false);
      await new Promise((r) => setTimeout(r, 20));
      tabSelected.push(...window.__v.ids(em.selectedLayouts));
    }
    em.setFrameVisibility(['nested-container'], true);
    await new Promise((r) => setTimeout(r, 60));
    return {
      selectable,
      editable,
      textEditable,
      lecEditable,
      flatHasOverlay: flatFrames.includes('overlay'),
      flatHasNested: flatFrames.includes('nested-inner'),
      flatTextHasOverlay: flatTexts.includes('overlay-text'),
      hovered,
      underHovered,
      tabSelected,
    };
  });
  check('V-6 isFrameSelectable = false', gates.selectable === false);
  check('V-6 isFrameEditable = false (layoutEditMode ON)', gates.editable === false);
  check('V-6 isTextFrameEditable = false (textEditMode ON)', gates.textEditable === false);
  check('V-6 LEC 사본 게이트도 false (stale editableLayout 우회 차단)',
    gates.lecEditable === false, String(gates.lecEditable));
  check('V-6 프레임 열거에서 제외 (자신/숨김 조상 하위)',
    gates.flatHasOverlay === false && gates.flatHasNested === false,
    `overlay=${gates.flatHasOverlay}, nested=${gates.flatHasNested}`);
  check('V-6 텍스트 열거에서 제외', gates.flatTextHasOverlay === false);
  check('V-6 숨김 프레임은 호버되지 않는다', gates.hovered === false);
  check('V-6 하단 프레임이 호버를 받는다', gates.underHovered === true);
  check('V-6 Tab 순회에서 제외', !gates.tabSelected.includes('overlay'),
    gates.tabSelected.join(','));

  const imageGate = await page.evaluate(async () => {
    const { em } = window.__v;
    em.setFrameVisibility(['img-focus-frame'], false);
    await new Promise((r) => setTimeout(r, 60));
    const enter = em.focusImage('img-focus');
    const img = document.getElementById('img-focus');
    const images = [];
    em._flattenImages(window.__v.pageEl, images);
    const flatImages = images.map((el) => el.id);
    return { enter, imgEditable: em.isImageEditable(img), flatHasImg: flatImages.includes('img-focus') };
  });
  check('V-6 숨김 이미지 프레임 — focusImage 거절', imageGate.enter === false);
  check('V-6 숨김 이미지 프레임 — isImageEditable false', imageGate.imgEditable === false);
  check('V-6 숨김 이미지 프레임 — 이미지 열거에서 제외', imageGate.flatHasImg === false);

  // 마키 선택 — 숨김 프레임이 교차해도 선택 집합에 포함되지 않는다.
  const marquee = await page.evaluate(async () => {
    const { em } = window.__v;
    em.textEditMode = false;
    em.layoutEditMode = false;
    em.clearLayoutSelection(false);
    await new Promise((r) => setTimeout(r, 160));
    const start = window.__v.pageMmToClient(350, 210);
    const end = window.__v.pageMmToClient(10, 5);
    const hit = document.elementFromPoint(start.x, start.y);
    return {
      start,
      end,
      state: {
        insert: em.insertMode,
        placeGun: em.placeGunActive,
        space: em.spacePressed,
        textMode: em.textEditMode,
        focusedText: em.focusedTextFrame?.id ?? null,
        hit: hit?.localName ?? null,
        hitId: hit?.id ?? null,
        hitClass: hit?.className ?? null,
        hitRect: hit ? { x: hit.getBoundingClientRect().left, y: hit.getBoundingClientRect().top, w: hit.getBoundingClientRect().width, h: hit.getBoundingClientRect().height } : null,
        pageRect: (() => { const r = window.__v.pageEl.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })(),
        scale: window.__v.em.scale,
      },
    };
  });
  await page.mouse.move(marquee.start.x, marquee.start.y);
  await page.waitForTimeout(120);
  await page.mouse.down();
  await page.waitForTimeout(120);
  await page.mouse.move(marquee.end.x, marquee.end.y, { steps: 12 });
  await page.waitForTimeout(120);
  const marqueeLive = await page.evaluate(() => {
    const rect = document.querySelector('.layout-marquee-rect');
    return { rect: rect !== null, rectW: rect?.getBoundingClientRect().width ?? 0 };
  });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const marqueeSelected = await page.evaluate(() => window.__v.ids(window.__v.em.selectedLayouts));
  check('V-6 마키 선택에 숨김 프레임 미포함', !marqueeSelected.includes('overlay'),
    marqueeSelected.join(','));
  check('V-6 마키가 하단 프레임은 선택한다', marqueeSelected.length > 0,
    marqueeSelected.join(','));

  // ─── V-7: 토글 시점 편집 상태 정리 ─────────────────────────────────────
  const textCleanup = await page.evaluate(async () => {
    const { em } = window.__v;
    em.setFrameVisibility(['overlay', 'img-focus-frame'], true);
    em.layoutEditMode = false;
    em.blurImage();
    em.blurTextFrame();
    em.clearLayoutSelection(false);
    await new Promise((r) => setTimeout(r, 60));

    em.selectLayout('overlay');
    em.textEditMode = true;
    const focused = em.focusTextFrame('overlay-text');
    await new Promise((r) => setTimeout(r, 80));
    const beforeFocus = em.focusedTextFrame?.id ?? null;

    window.__v.events.selection = 0;
    window.__v.events.focus = 0;
    window.__v.events.property.length = 0;
    const changed = em.setFrameVisibility(['overlay'], false);
    await new Promise((r) => setTimeout(r, 120));
    const result = {
      focused,
      beforeFocus,
      changed,
      selected: window.__v.ids(em.selectedLayouts),
      focusedText: em.focusedTextFrame?.id ?? null,
      selectionEvents: window.__v.events.selection,
      focusEvents: window.__v.events.focus,
      propertyEvents: window.__v.events.property.map((d) => `${d.property}:${d.oldValue}->${d.newValue}`),
    };
    em.setFrameVisibility(['overlay'], true);
    await new Promise((r) => setTimeout(r, 80));
    return result;
  });
  check('V-7 사전 조건 — 텍스트 포커스', textCleanup.beforeFocus === 'overlay-text',
    String(textCleanup.beforeFocus));
  check('V-7 숨김 시 선택 프룬', !textCleanup.selected.includes('overlay'),
    textCleanup.selected.join(','));
  check('V-7 숨김 시 텍스트 포커스 blur', textCleanup.focusedText === null,
    String(textCleanup.focusedText));
  check('V-7 layoutSelectionChange 1회', textCleanup.selectionEvents === 1,
    String(textCleanup.selectionEvents));
  check('V-7 framePropertyChange visible 1회 (true→false)',
    textCleanup.propertyEvents.length === 1
    && textCleanup.propertyEvents[0] === 'visible:true->false',
    textCleanup.propertyEvents.join(' | '));

  const imageCleanup = await page.evaluate(async () => {
    const { em } = window.__v;
    em.layoutEditMode = true;
    const imageFocused = em.focusImage('img-focus');
    await new Promise((r) => setTimeout(r, 80));
    const selectedBefore = window.__v.ids(em.selectedLayouts);
    window.__v.events.selection = 0;
    window.__v.events.property.length = 0;
    const changed = em.setFrameVisibility(['img-focus-frame'], false);
    await new Promise((r) => setTimeout(r, 120));
    const result = {
      imageFocused,
      selectedBefore,
      changed,
      focusedImage: em.focusedImage?.id ?? null,
      selected: window.__v.ids(em.selectedLayouts),
      selectionEvents: window.__v.events.selection,
      propertyEvents: window.__v.events.property.map((d) => `${d.property}:${d.oldValue}->${d.newValue}`),
    };
    em.setFrameVisibility(['img-focus-frame'], true);
    em.layoutEditMode = false;
    await new Promise((r) => setTimeout(r, 80));
    return result;
  });
  check('V-7 사전 조건 — 이미지 포커스/선택',
    imageCleanup.imageFocused === true && imageCleanup.selectedBefore.includes('img-focus-frame'),
    `${imageCleanup.imageFocused}/${imageCleanup.selectedBefore.join(',')}`);
  check('V-7 숨김 시 이미지 포커스 blur', imageCleanup.focusedImage === null,
    String(imageCleanup.focusedImage));
  check('V-7 이미지 대상 프레임도 선택 프룬', !imageCleanup.selected.includes('img-focus-frame'),
    imageCleanup.selected.join(','));
  check('V-7 이미지 토글도 layoutSelectionChange 1회', imageCleanup.selectionEvents === 1,
    String(imageCleanup.selectionEvents));

  // ─── V-8: 오버랩 재유동 (화면) ────────────────────────────────────────
  const warp = await page.evaluate(async () => {
    const { em, pageEl } = window.__v;
    const lineInfo = () => {
      const engine = pageEl.engine.findEngineById('warp-body');
      const column = engine.columnContents[0] ?? [];
      const first = column[0];
      return {
        lines: column.length,
        parts: first?.parts?.length ?? 0,
        chars: first?.parts?.reduce((sum, part) => sum + part.content.length, 0) ?? 0,
      };
    };
    const before = lineInfo();
    em.setFrameVisibility(['warp-image-frame'], false);
    await new Promise((r) => setTimeout(r, 220));
    const hidden = lineInfo();
    em.setFrameVisibility(['warp-image-frame'], true);
    await new Promise((r) => setTimeout(r, 220));
    const restored = lineInfo();
    return { before, hidden, restored };
  });
  check('V-8 숨김 시 첫 라인 글자 수 증가(워프 갭 소멸)', warp.hidden.chars > warp.before.chars,
    `chars ${warp.before.chars} → ${warp.hidden.chars}`);
  check('V-8 숨김 시 첫 라인이 단일 파트로 복원', warp.hidden.parts === 1,
    `parts ${warp.before.parts} → ${warp.hidden.parts}`);
  check('V-8 재표시 시 워프 복원', warp.restored.chars === warp.before.chars && warp.restored.parts === warp.before.parts,
    `chars ${warp.restored.chars}/${warp.before.chars}, parts ${warp.restored.parts}/${warp.before.parts}`);

  // ─── V-9: 스레드 동적 토글 (숨김 중 용량 변경 → 재표시 화면 복원) ─────
  const threadToggle = await page.evaluate(async () => {
    const threadDoc = document.getElementById('thread-doc');
    const em = threadDoc.editManager;
    const countChars = (node) => {
      let count = 0;
      const walk = (root) => {
        for (const el of root.children) {
          if (el.hasAttribute('data-source-offset')) count++;
          walk(el);
          if (el.shadowRoot) walk(el.shadowRoot);
        }
      };
      walk(node);
      return count;
    };
    const engineChars = (id) => {
      const engine = document.getElementById(id)?.engine;
      if (!engine) return -1;
      let count = 0;
      for (const column of engine.columnContents) {
        for (const line of column) {
          for (const part of line.parts) count += part.content.length;
        }
      }
      return count;
    };
    const textFrameChars = (id) => {
      const element = document.getElementById(id);
      return element ? countChars(element) : -1;
    };
    // 캔버스 모드에서는 DOM span이 없으므로 DOM 렌더 표면으로 고정한다.
    for (const id of ['tp1', 'tp2', 'tp3']) {
      document.getElementById(id).renderMode = 'dom';
    }
    await new Promise((r) => setTimeout(r, 400));
    const before = { p1: textFrameChars('tp1'), p2: textFrameChars('tp2'), p3: textFrameChars('tp3') };

    em.setFrameVisibility(['tf2'], false);
    await new Promise((r) => setTimeout(r, 300));
    // 숨김 중 상류 용량 변경 — 체인 재분배가 숨김 프레임을 0자로 재렌더한다.
    document.getElementById('tf1').height = 8;
    await new Promise((r) => setTimeout(r, 400));
    const hiddenChars = textFrameChars('tp2');
    const hiddenEngineChars = engineChars('tp2');

    em.setFrameVisibility(['tf2'], true);
    const pendingFlags = {
      renderSources: threadDoc._threadRelayoutRenderSources,
      sources: [...(threadDoc._threadRelayoutSources ?? [])],
      pending: threadDoc._threadRelayoutSources !== null,
    };
    await new Promise((r) => setTimeout(r, 600));
    const after = { p1: textFrameChars('tp1'), p2: textFrameChars('tp2'), p3: textFrameChars('tp3') };
    const afterEngine = { p1: engineChars('tp1'), p2: engineChars('tp2'), p3: engineChars('tp3') };

    document.getElementById('tf1').height = 6;
    await new Promise((r) => setTimeout(r, 300));
    return { before, hiddenChars, hiddenEngineChars, after, afterEngine, pendingFlags };
  });
  check('V-9 숨김 mid 프레임은 화면·엔진 모두 0자',
    threadToggle.hiddenChars === 0 && threadToggle.hiddenEngineChars === 0,
    `dom=${threadToggle.hiddenChars}, engine=${threadToggle.hiddenEngineChars}`);
  check('V-9 재표시 후 mid 프레임 텍스트가 화면에 복원된다',
    threadToggle.after.p2 > 0,
    `${threadToggle.before.p2} → ${threadToggle.after.p2}`);
  check('V-9 재표시 후 DOM ↔ 엔진 글자 수 일치',
    threadToggle.after.p2 === threadToggle.afterEngine.p2
    && threadToggle.after.p1 === threadToggle.afterEngine.p1
    && threadToggle.after.p3 === threadToggle.afterEngine.p3,
    `dom=${threadToggle.after.p1}/${threadToggle.after.p2}/${threadToggle.after.p3} engine=${threadToggle.afterEngine.p1}/${threadToggle.afterEngine.p2}/${threadToggle.afterEngine.p3}`);

  // ─── §8.3: 다중 스토리 컨테이너 — 숨김 시 전 스토리 재배치 예약 ────────
  const multiStory = await page.evaluate(async () => {
    const threadDoc = document.getElementById('thread-doc');
    const em = threadDoc.editManager;
    em.setFrameVisibility(['tc'], false);
    // 마이크로태스크 flush 전에 예약 소스 집합을 관측한다 (동기 setter).
    const sources = [...(threadDoc._threadRelayoutSources ?? [])];
    const renderSources = threadDoc._threadRelayoutRenderSources;
    await new Promise((r) => setTimeout(r, 250));
    em.setFrameVisibility(['tc'], true);
    await new Promise((r) => setTimeout(r, 250));
    return { sources, renderSources };
  });
  check('§8.3 다중 스토리 컨테이너 숨김 → 두 스토리 모두 재배치 예약',
    multiStory.sources.includes('tca') && multiStory.sources.includes('tcb'),
    multiStory.sources.join(','));
  check('§8.3 다중 스토리 예약도 소스 재렌더 플래그를 공유한다',
    multiStory.renderSources === true, String(multiStory.renderSources));

  // ─── V-12: Alt+드래그 복제 — 숨김 서브트리 보존 ──────────────────────
  await page.evaluate(async () => {
    const { em } = window.__v;
    em.setFrameVisibility(['overlay', 'nested-inner'], false);
    em.layoutEditMode = { type: 'move' };
    em.textEditMode = false;
    em.clearLayoutSelection(false);
    await new Promise((r) => setTimeout(r, 120));
  });
  const cloneDrag = await page.evaluate(() => {
    const beforeIds = window.__v.doc.data.pages[0].children.map((child) => child.id);
    const rect = document.getElementById('nested-container').getBoundingClientRect();
    return {
      beforeIds,
      start: { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.82 },
    };
  });
  await page.keyboard.down('Alt');
  await page.mouse.move(cloneDrag.start.x, cloneDrag.start.y);
  await page.mouse.down();
  await page.mouse.move(cloneDrag.start.x + 16, cloneDrag.start.y + 16, { steps: 5 });
  await page.waitForTimeout(90);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await page.waitForTimeout(350);
  const cloneResult = await page.evaluate((beforeIds) => {
    const frames = window.__v.doc.data.pages[0].children;
    const added = frames.filter((child) => !beforeIds.includes(child.id));
    const addedWithChild = added.find((child) => Array.isArray(child.children) && child.children.length > 0);
    return {
      addedCount: added.length,
      childVisible: addedWithChild?.children?.[0]?.visible,
      addedIds: added.map((child) => child.id),
    };
  }, cloneDrag.beforeIds);
  check('V-12 Alt+드래그 복제본 1개 생성', cloneResult.addedCount === 1,
    cloneResult.addedIds.join(','));
  check('V-12 복제본이 숨김 자손 상태를 보존한다', cloneResult.childVisible === false,
    String(cloneResult.childVisible));
  await page.evaluate(async () => {
    const { em } = window.__v;
    em.layoutEditMode = false;
    em.setFrameVisibility(['overlay', 'nested-inner'], true);
    await new Promise((r) => setTimeout(r, 120));
  });

  // ─── V-4·V-8: 면 걸침 숨김 — 상대 면 화면 재래핑 ──────────────────────
  const spanToggle = await page.evaluate(async () => {
    const spanDoc = document.getElementById('span-doc');
    const em = spanDoc.editManager;
    const textFrame = document.getElementById('tpb');
    const lineChars = () => {
      const line = textFrame.engine?.columnContents?.[0]?.[0];
      return line?.parts?.reduce((sum, part) => sum + part.content.length, 0) ?? 0;
    };
    const domHash = () => {
      let hash = 5381;
      for (const column of textFrame.querySelectorAll('x-layout-column')) {
        const html = column.shadowRoot?.innerHTML ?? '';
        for (let i = 0; i < html.length; i++) hash = ((hash << 5) + hash + html.charCodeAt(i)) | 0;
      }
      return hash;
    };
    textFrame.renderMode = 'dom';
    await new Promise((r) => setTimeout(r, 450));
    const engineTree = () => {
      const pe = spanDoc.engine?.pageEngines?.[1];
      return pe?.findEngineById('tpb');
    };
    const before = {
      chars: lineChars(),
      hash: domHash(),
      ov: textFrame.engine?.data?.overlayEngines?.length ?? -1,
      treeOv: engineTree()?.data?.overlayEngines?.length ?? -1,
      sameEngine: textFrame.engine === engineTree(),
    };
    const changedFlag = em.setFrameVisibility(['sf'], false);
    const afterFlags = {
      changedFlag,
      sfVisible: document.getElementById('sf')?.visible,
      sfEngineVisible: document.getElementById('sf')?.engine?.visible,
    };
    await new Promise((r) => setTimeout(r, 450));
    const hidden = {
      chars: lineChars(),
      hash: domHash(),
      ov: textFrame.engine?.data?.overlayEngines?.length ?? -1,
      treeOv: engineTree()?.data?.overlayEngines?.length ?? -1,
      treeChars: engineTree()?.columnContents?.[0]?.[0]?.parts?.reduce((n, part) => n + part.content.length, 0) ?? -1,
      ...afterFlags,
    };
    em.setFrameVisibility(['sf'], true);
    await new Promise((r) => setTimeout(r, 450));
    const restored = { chars: lineChars(), hash: domHash() };
    return { before, hidden, restored };
  });
  check('V-4 숨김 걸침 → 상대 면 첫 라인 글자 증가', spanToggle.hidden.chars > spanToggle.before.chars,
    `${spanToggle.before.chars} → ${spanToggle.hidden.chars}`);
  check('V-4 숨김 걸침 → 상대 면 DOM이 재래핑된다', spanToggle.hidden.hash !== spanToggle.before.hash);
  check('V-4 걸침 재표시 → 상대 면 원상 복원',
    spanToggle.restored.chars === spanToggle.before.chars && spanToggle.restored.hash === spanToggle.before.hash,
    `${spanToggle.restored.chars}/${spanToggle.before.chars}`);

  // ─── V-6·§8.3: 문서 레벨(크로스페이지) 스레드 연결선 숨김 가드 ─────────
  const documentConnector = await page.evaluate(async () => {
    const linkDoc = document.getElementById('link-doc');
    const em = linkDoc.editManager;
    const getLayer = () => linkDoc.shadowRoot?.querySelector('.thread-connector-layer');
    const lineCount = () => getLayer()?.querySelectorAll('line').length ?? 0;
    em.selectLayoutExclusive('lf1');
    em.refreshThreadConnectors();
    await new Promise((r) => setTimeout(r, 200));
    const before = lineCount();
    const coords = [...(getLayer()?.querySelectorAll('line') ?? [])].map((line) => ({
      x1: line.getAttribute('x1'), y1: line.getAttribute('y1'),
      x2: line.getAttribute('x2'), y2: line.getAttribute('y2'),
    }));
    em.setFrameVisibility(['lf2'], false);
    await new Promise((r) => setTimeout(r, 250));
    const hidden = lineCount();
    const hiddenCoords = [...(getLayer()?.querySelectorAll('line') ?? [])].map((line) => ({
      x1: line.getAttribute('x1'), y1: line.getAttribute('y1'),
    }));
    em.setFrameVisibility(['lf2'], true);
    em.refreshThreadConnectors();
    await new Promise((r) => setTimeout(r, 250));
    const restored = lineCount();
    em.clearLayoutSelection(false);
    return { before, hidden, restored, coords, hiddenCoords };
  });
  check('§8.3 크로스페이지 연결선 1세그먼트', documentConnector.before === 1,
    String(documentConnector.before));
  check('§8.3 숨김 프레임 연결선 세그먼트 생략', documentConnector.hidden === 0,
    String(documentConnector.hidden));
  check('§8.3 (0,0)으로 뻗는 잔여 세그먼트 없음',
    documentConnector.hiddenCoords.every((line) => line.x1 !== '0' && line.y1 !== '0'));
  check('§8.3 재표시 시 연결선 복원', documentConnector.restored === 1,
    String(documentConnector.restored));

  // ─── V-11: lockup — 부분 숨김 ──────────────────────────────────────────
  const lockup = await page.evaluate(async () => {
    const { em } = window.__v;
    const uid = em.createLockup(['lk-a', 'lk-b']);
    if (!uid) return { uid: null };
    em.setFrameVisibility(['lk-b'], false);
    await new Promise((r) => setTimeout(r, 80));
    em.clearLayoutSelection(false);
    em.selectLockup(uid, false);
    await new Promise((r) => setTimeout(r, 80));
    const selected = window.__v.ids(em.selectedLayouts);
    const members = em.getLockupMembers(uid).map((el) => el.id);
    em.setFrameVisibility(['lk-b'], true);
    em.clearLayoutSelection(false);
    return { uid, selected, members };
  });
  check('V-11 lockup 생성', typeof lockup.uid === 'string' && lockup.uid.length > 0);
  check('V-11 숨김 멤버는 lockup 선택에서 제외', lockup.uid !== null
    && lockup.selected.includes('lk-a') && !lockup.selected.includes('lk-b'),
    (lockup.selected ?? []).join(','));
  check('V-11 lockup 데이터 소유권 유지 (전 멤버)', (lockup.members ?? []).length === 2,
    (lockup.members ?? []).join(','));

  // ─── V-13: undo 경로 — 문서 data 복원 ─────────────────────────────────
  const undo = await page.evaluate(async () => {
    const { doc, em } = window.__v;
    const snapshot = JSON.parse(JSON.stringify(doc.data));
    em.setFrameVisibility(['overlay', 'warp-image-frame'], false);
    await new Promise((r) => setTimeout(r, 120));
    const hidden = {
      display: getComputedStyle(document.getElementById('overlay')).display,
      warpDisplay: getComputedStyle(document.getElementById('warp-image-frame')).display,
    };
    window.__v.events.property.length = 0;
    doc.data = snapshot;
    await new Promise((r) => setTimeout(r, 400));
    const overlay = document.getElementById('overlay');
    const data = doc.data;
    const overlayData = data.pages[0].children.find((child) => child.id === 'overlay');
    return {
      hidden,
      display: getComputedStyle(overlay).display,
      width: overlay.getBoundingClientRect().width,
      visibleProp: overlay.visible,
      dataVisibleKey: Object.prototype.hasOwnProperty.call(overlayData ?? {}, 'visible'),
      warpDisplay: getComputedStyle(document.getElementById('warp-image-frame')).display,
    };
  });
  check('V-13 숨김 상태 확인', undo.hidden.display === 'none' && undo.hidden.warpDisplay === 'none',
    `${undo.hidden.display}/${undo.hidden.warpDisplay}`);
  check('V-13 data 복원 시 display 복원', undo.display !== 'none' && undo.width > 0,
    `${undo.display} ${undo.width.toFixed(1)}px`);
  check('V-13 복원 후 visible 프로퍼티 true', undo.visibleProp === true);
  check('V-13 복원 데이터에 visible 키 미방출 (omit-when-true)', undo.dataVisibleKey === false);
  check('V-13 복원 후 걸침 이미지 display 복원', undo.warpDisplay !== 'none', undo.warpDisplay);

  check('페이지 런타임 에러 없음', pageErrors.length === 0, pageErrors.join(' | '));

  console.log(`\n=== ${harness.passCount} passed, ${failures.length} failed ===\n`);

} finally {
  if (browser) await browser.close().catch(() => {});
  await stop();
}
if (failures.length > 0) {
  console.error('FAILED:', failures.join(' | '));
  process.exit(1);
}
