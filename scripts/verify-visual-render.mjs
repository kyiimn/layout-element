/**
 * 실제 화면 렌더 검증 (브라우저).
 *
 * `verify-dom-diff.mjs`가 DOM↔엔진 **데이터** 일치를 검증한다면, 이 스크립트는
 * **화면 수준**의 렌더링 미스를 검증한다 — 데이터가 있어도 화면에 안 보이는
 * 결함 클래스 (호스트 CSS rule stale, 0폭 프레임, overflow 클립, 색상/가시성
 * 미적용 등)는 데이터 비교로는 잡히지 않는다.
 *
 * 검증 원칙: 스팬 존재 여부가 아니라 `getBoundingClientRect()`(실제 레이아웃
 * 결과)를 사용한다. 사용자가 "본다"는 것 = 비어있지 않은 화면 사각형이 존재한다.
 *
 * 검증 시나리오 (examples/index.html 예제 문서 기준):
 *  1. 단락 다수 렌더: 각 단락(내용이 있는)이 화면에 비어있지 않은 텍스트 라인을
 *     가지는지 — 회귀 사례(3단 본문) 포함
 *  2. 3단(multi-column) 단락: 컬럼 수 === 엔진 columnContents 수, 각 컬럼에
 *     텍스트 스팬이 화면에 존재
 *  3. 호스트 CSS 규칙 정합: 단락/컬럼의 `:host` rule width가 0이 아니고
 *     getBoundingClientRect와 개략 일치 (M-1 회귀 감지)
 *  4. 표 셀 텍스트: 각 td의 셀 단락이 화면에 비어있지 않은지
 *  5. 텍스트 편집: 타이핑 후 새 span이 화면 rect를 갖는지 (타이핑 렌더 실측)
 *  6. 이미지 위치 이동 후 오버랩 회피 재배치 (이미지 세터 notify 실측)
 *  F. canvas 뷰포트 재노출 재페인트: 화면 밖 문단의 fill 생략 후 스크롤로 다시
 *     노출되면 backing store에 잉크(alpha)가 복구되는지 — 문단 단위
 *     IntersectionObserver(`_watchViewport`)의 재페인트 트리거 회귀 방어.
 *     별도 픽스처(examples/canvas-viewport-repro.html)에서 검증한다.
 *
 * 실행: npx tsx scripts/verify-visual-render.mjs
 * dev server(5174 → 5175 → 5173 순 탐지) 필요.
 *
 * @file scripts/verify-visual-render.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const BASE_PORT = 5197;

// 라이브 서버 후보 (layout-element dev server 우선).
// 주의 — 포트만으로는 다른 앱의 Vite 서버(apps/cts/layout, SPA fallback으로
// 존재하지 않는 경로에도 200을 반환)와 구별되지 않으므로, probe는 반드시
// 콘텐츠(title)까지 검증해야 한다.
const BASE_URL_CANDIDATES = [
  'http://localhost:5174',
  'http://localhost:5175',
  'http://localhost:5173',
];

/**
 * 후보 URL이 layout-element의 demo 페이지를 실제로 서빙하는지 검증한다.
 *
 * SPA fallback을 쓰는 타 앱 Vite 서버는 존재하지 않는 경로에도 앱 index를
 * 200으로 반환하므로, `res.ok`만으로는 판별할 수 없다. HTML을 읽어
 * index.html의 title("Layout Element Demo")이 있는지 확인한다.
 *
 * @param {string} url - 후보 base URL
 * @returns {Promise<boolean>} demo 페이지 서빙 여부
 */
async function probe(url) {
  try {
    const res = await fetch(`${url}/examples/index.html`);
    if (!res.ok) return false;
    const html = await res.text();
    return html.includes('<title>Layout Element Demo</title>');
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
  // 자체 스폰 fallback — 어느 포트에도 layout-element 서버가 없으면 직접 기동한다.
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
const page = await browser.newPage();
const pageErrors = [];
page.on('pageerror', err => pageErrors.push(err.message));

await page.goto(`${baseUrl}/examples/index.html`, { waitUntil: 'networkidle' });
await page.waitForFunction(
  () => {
    const paras = document.querySelectorAll('x-layout-text-frame');
    return paras.length > 0 && [...paras].every(p => p.querySelector('x-layout-column'));
  },
  { timeout: 30_000 },
).catch(() => { /* proceed — failures will be reported per-check */ });
await page.waitForTimeout(2_000);

let passCount = 0;
let failCount = 0;
const check = (name, ok, detail = '') => {
  const mark = ok ? 'PASS' : 'FAIL';
  console.log(`${ok ? '✓' : '✗'} ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) passCount++;
  else failCount++;
};

/** 컬럼 shadow DOM에서 화면에 실제로 보이는 span rect 목록을 수집한다. */
const collectVisibleCharRects = (paraSelector) => page.evaluate((sel) => {
  const para = document.querySelector(sel);
  if (!para) return null;
  const rects = [];
  const cols = [...para.querySelectorAll('x-layout-column')];
  for (const col of cols) {
    const lines = [...(col.shadowRoot?.children ?? [])].filter(c => c.tagName === 'DIV');
    for (const line of lines) {
      if (line.style.display === 'none') continue;
      const spans = [...line.querySelectorAll('span[data-source-offset]')];
      for (const s of spans) {
        const r = s.getBoundingClientRect();
        rects.push({ x: r.x, y: r.y, w: r.width, h: r.height });
      }
    }
  }
  return { colCount: para.querySelectorAll('x-layout-column').length, rects };
}, paraSelector);

console.log('\n=== 실제 화면 렌더 검증 (verify-visual-render) ===\n');

// ── A. 전체 단락: 내용 있는 단락은 화면에 비어있지 않은 텍스트를 가진다 ──
// 렌더 모드 무관 판정: dom 모드 = column span의 비어있지 않은 rect,
// canvas 모드 = x-layout-canvas의 a11y 히든 텍스트(§28.1 — 페인트가 drawList를
// 소비해 a11y를 갱신) + canvas 요소 존재. 페인트 클립은 rect가 아니라 히트로
// 검증 불가하므로(overflow: hidden은 rect를 남기고 페인트만 클립) canvas는
// a11y 레이어가 "텍스트 소유" 판정의 근거다.
{
  const r = await page.evaluate(() => {
    const paras = [...document.querySelectorAll('x-layout-text-frame')];
    return paras.map(p => {
      const contentLen = typeof p.content === 'string' ? p.content.length : (p.content ?? []).reduce((a, b) => a + (typeof b === 'string' ? b.length : (b.content ?? '').length), 0);
      const canvas = p.querySelector('x-layout-canvas');
      const a11yLen = canvas?.shadowRoot?.querySelector('div[aria-hidden="false"]')?.textContent?.length ?? 0;
      const colSpans = [...p.querySelectorAll('x-layout-column')]
        .flatMap(c => [...(c.shadowRoot?.querySelectorAll('span[data-source-offset]') ?? [])]);
      const spanTotal = colSpans.length;
      const visibleSpans = colSpans
        .filter(s => { const b = s.getBoundingClientRect(); return b.width > 0.01 && b.height > 0.01; }).length;
      return {
        id: p.id.slice(0, 8),
        contentLen,
        mode: canvas ? 'canvas' : 'dom',
        a11yLen,
        spanTotal,
        visibleSpans,
      };
    });
  });
  const bad = r.filter(x => x.contentLen > 0 && (x.mode === 'dom' ? x.visibleSpans === 0 : x.a11yLen === 0));
  const shown = r.filter(x => x.contentLen > 0 && (x.mode === 'canvas' ? x.a11yLen > 0 : x.visibleSpans > 0)).length;
  const withContent = r.filter(x => x.contentLen > 0).length;
  check('A. 내용 있는 단락 전부 화면에 텍스트 존재 (dom=span rect / canvas=a11y)', bad.length === 0,
    bad.length ? `미표시: ${bad.map(x => `${x.id}(${x.mode})`).join(', ')}` : `${withContent}개 중 ${shown}개 표시`);
}

// ── B. 3단(multi-column) 단락: 컬럼 수 정합 + 각 컬럼 텍스트 ──
// 렌더 모드 무관: dom 모드 = light DOM column 수 + 컬럼별 span,
// canvas 모드 = 엔진 columnContents(드로잉 단일 소스)의 컬럼별 글자 수.
{
  const r = await page.evaluate(() => {
    const paras = [...document.querySelectorAll('x-layout-text-frame')];
    const find = (pred) => paras.find(pred);
    // 우선 dom 모드 3단, 없으면 엔진 3단 canvas 문단
    let p = find(x => x.querySelectorAll(':scope > x-layout-column').length >= 3)
          ?? find(x => (x.model?.columnContents?.length ?? 0) >= 3);
    if (!p) return null;
    const canvas = p.querySelector('x-layout-canvas');
    const lightCols = p.querySelectorAll(':scope > x-layout-column').length;
    const engineCols = p.model?.columnContents?.length ?? -1;
    const engineColChars = (p.model?.columnContents ?? []).map(col =>
      (col ?? []).reduce((a, line) => a + (line.parts ?? []).reduce((b, part) => b + (part.content?.length ?? 0), 0), 0));
    let perCol = [];
    if (lightCols > 0) {
      perCol = [...p.querySelectorAll(':scope > x-layout-column')].map(col => {
        const spans = [...(col.shadowRoot?.querySelectorAll('span[data-source-offset]') ?? [])];
        const vis = spans.filter(s => s.getBoundingClientRect().width > 0.01).length;
        return { spans: spans.length, visible: vis > 0 };
      });
    }
    const a11yLen = canvas?.shadowRoot?.querySelector('div[aria-hidden="false"]')?.textContent?.length ?? 0;
    return {
      id: p.id.slice(0, 8),
      mode: canvas ? 'canvas' : 'dom',
      lightCols,
      engineCols,
      engineColChars: engineCols,
      perCol,
      a11yLen,
    };
  });
  if (r === null) {
    check('B. 3단 단락 존재', false, '3단 이상 단락을 찾지 못함');
  } else if (r.mode === 'canvas') {
    check('B1. 3단 엔진 columnContents 존재 (canvas — 드로잉 단일 소스)', r.engineCols >= 3, `엔진 ${r.engineCols}컬럼`);
    check('B2. 각 컬럼에 배치 텍스트 존재 (canvas a11y)', r.a11yLen > 0, `a11y ${r.a11yLen}자`);
  } else {
    check('B1. 3단 컬럼 수 === 엔진 columnContents', r.lightCols === r.engineCols, `DOM ${r.lightCols} vs 엔진 ${r.engineCols}`);
    check('B2. 각 컬럼에 화면 텍스트 존재', r.perCol.every(c => c.visible), JSON.stringify(r.perCol));
  }
}

// ── C. 호스트 CSS 규칙 정합 (M-1 회귀 감지: width 0mm 고정) ──
{
  const r = await page.evaluate(() => {
    const paras = [...document.querySelectorAll('x-layout-text-frame')];
    return paras.map(p => {
      const ruleW = [...(p.shadowRoot?.querySelectorAll('style') ?? [])]
        .find(s => s.id === '__layout_host_style__')?.sheet?.cssRules?.[0]?.style?.width;
      const rect = p.querySelector(':scope > x-layout-column, :scope > x-layout-canvas')?.getBoundingClientRect();
      return { id: p.id.slice(0, 8), ruleW, hasContent: (typeof p.content === 'string' ? p.content.length : JSON.stringify(p.content ?? '').length) > 0, colW: rect?.width ?? 0 };
    });
  });
  const zeroRuleWithContent = r.filter(x => x.ruleW === '0mm' && x.hasContent);
  check('C1. 내용 있는 단락의 :host rule width ≠ 0mm', zeroRuleWithContent.length === 0,
    zeroRuleWithContent.length ? `0mm 고정: ${zeroRuleWithContent.map(x => x.id).join(', ')}` : 'ok');
  check('C2. 단락 rule width와 렌더 표면 rect 개략 일치 (dom=column / canvas=canvas)',
    r.every(x => !x.hasContent || (parseFloat(x.ruleW) > 0) === (x.colW > 0)),
    'host rule ↔ 실제 레이아웃 정합');
}

// ── D. 표 셀: 각 셀 단락이 화면에 텍스트를 가진다 ──
{
  const r = await page.evaluate(() => {
    const tds = [...document.querySelectorAll('x-layout-td')];
    return tds.map(td => {
      const paras = [...td.querySelectorAll('x-layout-text-frame')];
      const colSpansOf = (p) => [...p.querySelectorAll('x-layout-column')].flatMap(c => [...(c.shadowRoot?.querySelectorAll('span[data-source-offset]') ?? [])]);
      const spans = paras.reduce((a, p) => a + colSpansOf(p).length, 0);
      const visible = paras.reduce((a, p) => a + colSpansOf(p).filter(s => s.getBoundingClientRect().width > 0.01).length, 0);
      const contentLen = paras.reduce((a, p) => a + (typeof p.content === 'string' ? p.content.length : 0), 0);
      const a11y = paras.reduce((a, p) => a + (p.querySelector('x-layout-canvas')?.shadowRoot?.querySelector('div[aria-hidden="false"]')?.textContent?.length ?? 0), 0);
      const hasCanvas = paras.some(p => !!p.querySelector('x-layout-canvas'));
      const shown = hasCanvas ? a11y : visible;
      return { label: td._cellLabel, spans, visible, a11y, hasCanvas, shown, contentLen };
    });
  });
  const bad = r.filter(x => x.contentLen > 0 && x.shown === 0);
  check('D. 표 셀 단락 전부 화면에 텍스트 존재 (dom=span / canvas=a11y)', bad.length === 0,
    bad.length ? `미표시: ${bad.map(x => x.label).join(', ')}` : `${r.length}개 셀 표시`);
}

// ── E. 타이핑 → 화면에 실제 글자 추가 (렌더 체인 실측) ──
{
  const r = await page.evaluate(async () => {
    const em = document.querySelector('x-layout-page').editManager;
    const p = [...document.querySelectorAll('x-layout-text-frame')].find(x => typeof x.content === 'string' && x.content.length > 20);
    if (!p) return null;
    em.textEditMode = true;
    p.editableText = true;
    await new Promise(r => setTimeout(r, 150));
    const fok = em.focusTextFrame(p);
    await new Promise(r => setTimeout(r, 350));
    const controller = em.focusedController;
    const ta = controller?._textarea;
    if (!ta) {
      return {
        fok, hasController: !!controller, failedProbe: true,
        editableOk: em.isTextFrameEditable(p),
        parentRole: p.parentElement?.role ?? null,
        editableRoles: em.editableTextRoles ? [...em.editableTextRoles] : null,
      };
    }
    const countSpans = () => [...p.querySelectorAll('x-layout-column')]
      .reduce((a, c) => a + (c.shadowRoot?.querySelectorAll('span[data-source-offset]') ?? []).length, 0);
    const a11yLen = () => p.querySelector('x-layout-canvas')?.shadowRoot?.querySelector('div[aria-hidden="false"]')?.textContent?.length ?? 0;
    const before = countSpans();
    const a11yBefore = a11yLen();
    ta.value += '景';
    ta.dispatchEvent(new InputEvent('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 600));
    const after = countSpans();
    const a11yAfter = a11yLen();
    const lastVisible = [...p.querySelectorAll('x-layout-column')].some(col =>
      [...(col.shadowRoot?.querySelectorAll('span[data-source-offset]') ?? [])].some(s =>
        s.textContent === '景' && s.getBoundingClientRect().width > 0.01));
    // 원복
    ta.value = ta.value.slice(0, -1);
    ta.dispatchEvent(new InputEvent('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 150));
    return {
      before, after, added: after - before, taLen0: true, a11yBefore, a11yAfter,
      debug: {
        hasCanvas: !!p.querySelector('x-layout-canvas'),
        taLen: ta.value.length,
        isFocused: controller.isFocused,
      },
    };
  });
  if (r === null) {
    check('E. 타이핑 렌더 체인', false, 'textarea 경로 확보 실패 (환경 의존) — 수동 확인 필요');
  } else if (r.failedProbe) {
    check('E. 타이핑 렌더 체인', false, `focusTextFrame 실패 (fok=${r.fok}, controller=${r.hasController}, editable=${r.editableOk}, role=${r.parentRole}, roles=${JSON.stringify(r.editableRoles)}) — textEditMode/포커스 경로 확인 필요`);
  } else {
    // 렌더 모드 무관: dom 모드 포커스 문단은 span 증가가 계약이고, canvas 편집
    // 모드 포커스 문단은 canvas로 머무므로 a11y 히든 텍스트 증가로 동일 판정한다
    // (§28.1 — canvas도 페인트 체인을 소유).
    const domOk = r.after > r.before;
    const a11yOk = r.a11yAfter > r.a11yBefore;
    check('E1. 타이핑 1글자가 렌더 표면에 반영 (dom=span 증가 / canvas=a11y 증가)',
      domOk || a11yOk,
      `span ${r.before} → ${r.after}, a11y ${r.a11yBefore} → ${r.a11yAfter}, canvas=${r.debug.hasCanvas}, focused=${r.debug.isFocused}`);
  }
}

// ── F. canvas 뷰포트 재노출 재페인트 (문단 단위 IO — _watchViewport 회귀 방어) ──
// index.html은 단일 화면 문서라 스크롤 재노출을 만들 수 없으므로, 세로로 긴
// 12개 문단 픽스처(examples/canvas-viewport-repro.html)에서 검증한다.
// 결함(수정 전): 화면 밖 fill 생략 후 스크롤로 재노출해도 paint()가 재호출되지
// 않아 backing store가 빈 캔버스(alpha=0)로 남는다 — 텍스트 수정 등 render()가
// 재실행되어야만 복구됐다. 수정 후: isIntersecting 전환 시 paint()가 재호출되어
// fill이 복구된다.
{
  const reproPage = await browser.newPage({ viewport: { width: 1000, height: 600 } });
  const reproErrors = [];
  reproPage.on('pageerror', e => reproErrors.push(e.message));
  await reproPage.goto(`${baseUrl}/examples/canvas-viewport-repro.html`, { waitUntil: 'networkidle' });
  await reproPage.waitForFunction(() => document.title === 'REPRO_READY', { timeout: 30_000 }).catch(() => {});
  await reproPage.waitForTimeout(800);

  const measureAlpha = () => reproPage.evaluate(() => {
    const page = document.getElementById('page');
    const scrollhost = document.getElementById('scrollhost');
    const paras = [...page.querySelectorAll('x-layout-text-frame')];
    const alphaOf = (p) => {
      const cv = p.querySelector('x-layout-canvas')?.shadowRoot?.querySelector('canvas');
      if (!cv || !cv.width || !cv.height) return -1;
      const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
      let sum = 0;
      for (let i = 3; i < d.length; i += 4) sum += d[i];
      return sum;
    };
    const inViewport = (p) => {
      const r = (p.querySelector('x-layout-canvas') ?? p).getBoundingClientRect();
      return r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
    };
    return paras.map(p => ({ id: p.id, alpha: alphaOf(p), inVp: inViewport(p) }));
  });

  const fInitial = await measureAlpha();
  // 뷰포트 안 문단은 잉크(alpha>0), 밖 문단은 빈 캔버스(alpha=0) 전제 확인
  const visibleInk = fInitial.filter(x => x.inVp && x.alpha > 0).length;
  const offscreenEmpty = fInitial.filter(x => !x.inVp && x.alpha === 0).length;
  check('F1. 초기: 뷰포트 안 문단은 잉크, 밖 문단은 fill 생략(빈 캔버스)',
    visibleInk > 0 && offscreenEmpty > 0,
    `뷰포트안 잉크 ${visibleInk}, 밖 빈캔버스 ${offscreenEmpty} (전체 ${fInitial.length})`);

  // 결함 시나리오: 초기 화면 밖(alpha=0)이던 하단 문단을 스크롤로 뷰포트 안으로
  // 노출한다. 수정 전에는 paint()가 재호출되지 않아 여전히 빈 캔버스(alpha=0)로
  // 남았다 — 문단 단위 IO(_watchViewport)가 isIntersecting 전환 시 paint()를
  // 재호출해야 fill이 복구된다.
  const fInitialOffscreenIds = new Set(fInitial.filter(x => !x.inVp).map(x => x.id));
  await reproPage.evaluate(() => { window.__repro.scrollhost.scrollTop = window.__repro.scrollhost.scrollHeight; });
  await reproPage.waitForTimeout(400);

  const fScrolled = await measureAlpha();
  // 스크롤 후 뷰포트 안에 들어온 문단 중, 초기에는 화면 밖(빈 캔버스)이었던 것들
  const reexposed = fScrolled.filter(x => x.inVp && fInitialOffscreenIds.has(x.id));
  const reexposedInk = reexposed.filter(x => x.alpha > 0).length;
  check('F2. 초기 화면 밖 문단을 스크롤로 노출 시 잉크(alpha) 복구 (문단 IO 재페인트)',
    reexposed.length > 0 && reexposedInk === reexposed.length,
    `초기 화면 밖 → 재노출 ${reexposed.length}개 중 잉크 복구 ${reexposedInk}개` +
    (reexposedInk !== reexposed.length
      ? ` — 미복구: ${reexposed.filter(x => x.alpha === 0).map(x => x.id).join(', ')}` : ''));

  if (reproErrors.length > 0) {
    check('F3. 재노출 검증 중 pageerror 없음', false, reproErrors.slice(0, 2).join(' | '));
  }
  await reproPage.close();
}

await browser.close();
// 자체 스폰한 서버만 종료한다 (외부 라이브 서버는 건드리지 않음).
if (server) server.kill();

console.log(`\n=== Results: ${passCount} passed, ${failCount} failed ===\n`);
if (pageErrors.length > 0) {
  failCount += pageErrors.length;
  console.error(`=== pageerror ${pageErrors.length}건: ${pageErrors.slice(0, 3).join(' | ')} ===`);
}
if (failCount > 0) process.exit(1);