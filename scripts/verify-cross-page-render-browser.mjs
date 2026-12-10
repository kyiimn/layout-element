/**
 * 걸침 프레임 브라우저 렌더 검증 (ENGINE.md § 14.6 — A1/A2/A3/A6/A7/A8 + 페인트).
 *
 * 실제 DOM에서 스팬 프레임이 소유 면 호스트 박스를 넘어 페인트되고,
 * 관여 면 containment가 완화되며, 텍스트가 복합 단으로 배치되는지 단언한다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-render-browser.mjs
 * ```
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5219;
const BASE_URL_CANDIDATES = ['http://localhost:5175', 'http://localhost:5173'];

async function probe(url) {
  try {
    const res = await fetch(`${url}/examples/bench.html`);
    if (!res.ok) return false;
    const html = await res.text();
    return html.includes('<title>Layout Element Benchmark</title>');
  } catch { return false; }
}

let baseUrl = null;
let server = null;
for (const cand of BASE_URL_CANDIDATES) {
  if (await probe(cand)) { baseUrl = cand; break; }
}
if (!baseUrl) {
  server = spawn('npx', ['vite', 'dev', '--port', String(BASE_PORT), '--strictPort'], {
    cwd: pkgRoot,
    stdio: 'ignore',
  });
  baseUrl = `http://localhost:${BASE_PORT}`;
  for (let i = 0; i < 60; i++) {
    if (await probe(baseUrl)) break;
    await new Promise(r => setTimeout(r, 500));
  }
  if (!(await probe(baseUrl))) {
    server.kill();
    throw new Error(`vite dev server not ready on ${baseUrl}`);
  }
}

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

function makePage(pageNumber, children) {
  return {
    id: `rp${pageNumber}`,
    pageNumber,
    width: 190,
    height: 200,
    columns: 6,
    gap: 3,
    paddingTop: 10,
    paddingRight: 10,
    paddingBottom: 10,
    paddingLeft: 10,
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
    textStyle: { fontSize: 4 },
    children,
  };
}

const TEXT = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허'.repeat(6);

try {
  const browser = await launchBrowser();
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', err => { pageErrors.push(err.message); console.error('[pageerror]', err.message); });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(`${baseUrl}/examples/bench.html?_=${Date.now()}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30_000 });

  const result = await page.evaluate(async ({ TEXT }) => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    const docEl = document.createElement('x-layout-document');
    document.body.appendChild(docEl);
    docEl.crossPageSpan = true;
    docEl.data = {
      id: 'render-doc',
      width: 190,
      height: 200,
      columns: 6,
      gap: 3,
      spreadPages: 2,
      pageStart: 'left',
      paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
      textStyle: { fontSize: 4 },
      pages: [
        {
          id: 'rp1', pageNumber: 1, width: 190, height: 200, columns: 6, gap: 3,
          paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
          paragraphStyle: { lineGap: 1.2, textAlign: 'justify' }, textStyle: { fontSize: 4 },
          children: [{
            type: 'frame', id: 'span-r', left: 2, top: 2, width: 4, height: 12,
            crossPage: { direction: 'next', destCount: 1, destWidth: 3 },
            children: { type: 'text-frame', id: 'span-r-text', content: TEXT },
          }],
        },
        {
          id: 'rp2', pageNumber: 2, width: 190, height: 200, columns: 6, gap: 3,
          paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
          paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 },
          children: [{
            type: 'frame', id: 'rp2-text-frame', left: 0, top: 0, width: 3, height: 10, zIndex: 0,
            children: { type: 'text-frame', id: 'rp2-text-inner', content: TEXT },
          }],
        },
      ],
    };
    const textElPre = docEl.querySelector('#span-r-text');
    if (textElPre) textElPre.renderMode = 'dom';
    await docEl.render();
    await sleep(400);

    const ppm = docEl.ppm;
    const spanEngine = docEl.engine.findEngineById('span-r');
    const frameEl = docEl.querySelector('#span-r');
    const textEl = docEl.querySelector('#span-r-text');
    const pageEls = [...docEl.querySelectorAll('x-layout-page')];
    const rootOf = (el) => el.shadowRoot?.querySelector('div');
    const rectOf = (el) => el.getBoundingClientRect();

    out.spanActive = spanEngine?.crossPageSpan !== null && spanEngine?.crossPageSpan !== undefined;
    out.spanWidthMm = spanEngine?.crossPageSpan?.spanWidthMm ?? 0;
    const frameRect = rectOf(frameEl);
    const page1Rect = rectOf(pageEls[0]);
    out.frameWidthMm = frameRect.width / ppm;
    out.frameLeftMm = (frameRect.left - page1Rect.left) / ppm;
    out.spanLeftMm = spanEngine?.crossPageSpan?.renderRect.left ?? 0;
    out.textWidthMm = rectOf(textEl).width / ppm;
    out.columnCount = textEl.querySelectorAll('x-layout-column').length;
    out.containOwner = rootOf(pageEls[0])?.style.contain ?? '';
    out.containTarget = rootOf(pageEls[1])?.style.contain ?? '';
    out.spanZ = spanEngine?.renderZIndex ?? 0;
    out.pageErrorCount = 0;
    out.dirtyPages = [...docEl.engine.crossPageDirtyPageIds];
    out.hasFixedInsidePage = [...pageEls[0].shadowRoot.querySelectorAll('*')]
      .some(el => getComputedStyle(el).position === 'fixed');
    out.p2OverlayNames = (docEl.engine.findEngineById('rp2-text-inner')?.data?.overlayEngines ?? [])
      .map(e => e?.constructor?.name ?? '?');
    const p2TextEl = docEl.querySelector('#rp2-text-inner');
    if (p2TextEl) {
      await p2TextEl.render();
      await sleep(200);
    }
    out.p2OverlayAfterRender = (docEl.engine.findEngineById('rp2-text-inner')?.data?.overlayEngines ?? [])
      .map(e => e?.constructor?.name ?? '?');
    out.debug = {
      flag: docEl.engine.crossPageSpan,
      frameCross: spanEngine?.data?.crossPage ?? null,
      inbound: docEl.engine.pageEngines.map(p => p.crossPageInbound.length),
      pageNumbers: docEl.engine.pageEngines.map(p => p.data.pageNumber),
      spanFlagOnFrame: spanEngine?.crossPageSpan ? true : false,
      domCross: docEl.querySelector('#span-r')?.crossPage ?? null,
      rawCross: docEl.querySelector('#span-r')?._rawData?.().crossPage ?? null,
      engineCross: spanEngine?.data?.crossPage ?? null,
      childCount: docEl.engine.pageEngines[0].childFrameEngines.length,
      pageChildRaw: docEl.engine.pageEngines[0].data.children?.[0]?.crossPage ?? null,
      frameDirty: spanEngine?.dirty ?? null,
    };

    docEl.crossPageSpan = false;
    await docEl.render();
    await sleep(400);
    const spanAfter = docEl.engine.findEngineById('span-r');
    out.afterSpan = spanAfter?.crossPageSpan ?? null;
    out.afterWidthMm = spanAfter?.absWidth ?? 0;
    out.afterContainOwner = rootOf(pageEls[0])?.style.contain ?? '';
    out.afterColumnCount = docEl.querySelector('#span-r-text')?.querySelectorAll('x-layout-column').length ?? 0;
    docEl.remove();
    return out;
  }, { TEXT });

  console.log('DEBUG', JSON.stringify(result.debug));
  check('스팬 해석 적용', result.spanActive === true, `span=${result.spanWidthMm.toFixed(2)}mm`);
  check('A2/A8: 프레임 렌더 폭 == spanWidth (≤1px)', Math.abs(result.frameWidthMm - result.spanWidthMm) <= 1 / 3.78, `${result.frameWidthMm.toFixed(2)} vs ${result.spanWidthMm.toFixed(2)}`);
  check('프레임 렌더 좌표 == renderRect.left (≤1px)', Math.abs(result.frameLeftMm - result.spanLeftMm) <= 1 / 3.78, `${result.frameLeftMm.toFixed(2)} vs ${result.spanLeftMm.toFixed(2)}`);
  check('텍스트 호스트 폭 == spanWidth (≤1px)', Math.abs(result.textWidthMm - result.spanWidthMm) <= 1 / 3.78, `${result.textWidthMm.toFixed(2)}`);
  check('복합 단 컬럼 수 (4+3=7)', result.columnCount === 7, `n=${result.columnCount}`);
  check('A1: 관여 면 containment 완화', result.containOwner === 'style' && result.containTarget === 'style', `owner=${result.containOwner} target=${result.containTarget}`);
  check('A3: 페이지 shadow 내 position:fixed 부재', result.hasFixedInsidePage === false);
  check('A8: 스팬 z >= 1', result.spanZ >= 1);
  check('C2: 관여 면이 DOM 재렌더 대상으로 표기', (result.dirtyPages ?? []).includes('rp2'), JSON.stringify(result.dirtyPages));
  check('G-5: 걸친 면 텍스트가 foreign overlay 회피', (result.p2OverlayNames ?? []).includes('TransientOverlay'), (result.p2OverlayNames ?? []).join(','));
  check('G-5: DOM render() 후 회피 유지 (F-4)', (result.p2OverlayAfterRender ?? []).includes('TransientOverlay'), (result.p2OverlayAfterRender ?? []).join(','));
  check('플래그 OFF: 스팬 해제', result.afterSpan === null);
  check('플래그 OFF: 선언 폭 복귀', result.afterWidthMm > 0 && result.afterWidthMm < result.spanWidthMm, `after=${result.afterWidthMm.toFixed(2)}`);
  const containTokens = (v) => v.split(/\s+/).filter(Boolean).sort().join(' ');
  check('플래그 OFF: containment 복원', containTokens(result.afterContainOwner) === containTokens('layout paint style'), `contain=${result.afterContainOwner}`);
  check('플래그 OFF: 컬럼 수 복귀 (4)', result.afterColumnCount === 4, `n=${result.afterColumnCount}`);
  check('런타임 페이지 에러 0', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

  // ═══ rev 7 연속 공간 — canvas 렌더 모드 잉크 관통 (앱 기본 모드) ═══
  // renderMode='dom' 검증은 컬럼 DOM만 보므로, 앱 기본 canvas의 실제 비트맵
  // 잉크가 스팬 전폭(소유 면 경계 밖)까지 페인트되는지 픽셀로 단언한다.
  // 주의: 픽스처의 소유 면 p2는 pageStart:'right' 스프레드의 row1(≈y 985px)에
  // 있고 canvas fill은 오프스크린 스킵이므로 뷰포트를 세로로 확대해 가시권을
  // 확보한다 (position:fixed 문서는 scrollIntoView로 이동하지 않는다).
  await page.setViewportSize({ width: 1600, height: 1800 });
  const canvasResult = await page.evaluate(async ({ TEXT }) => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    const docEl = document.createElement('x-layout-document');
    docEl.style.cssText = 'position:fixed;top:0;left:0;z-index:1;background:white;';
    document.body.appendChild(docEl);
    docEl.crossPageSpan = true;
    docEl.data = {
      id: 'render-doc-cv', width: 190, height: 260, columns: 6, gap: 3,
      spreadPages: 2, pageStart: 'right',
      paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
      textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
      stories: [{ id: 'cv-chain', textFrameIds: ['cv-span-text'], content: TEXT }],
      pages: [
        { id: 'cvp1', pageNumber: 1, width: 190, height: 260, columns: 6, gap: 3,
          paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
          paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' }, children: [] },
        { id: 'cvp2', pageNumber: 2, width: 190, height: 260, columns: 6, gap: 3,
          paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
          paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
          children: [{ type: 'frame', id: 'cv-span', left: 2, top: 2, width: 4, height: 40,
            crossPage: { direction: 'next', destCount: 1, destWidth: 3 },
            children: { type: 'text-frame', id: 'cv-span-text' } }] },
        { id: 'cvp3', pageNumber: 3, width: 190, height: 260, columns: 6, gap: 3,
          paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
          paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' }, children: [] },
      ],
    };
    // 스팬 프레임(row1 스프레드의 p2)이 뷰포트 안에 들어오도록 — canvas fill은
    // 오프스크린 스킵 게이트가 있어 잉크 측정 전 가시 상태여야 한다.
    docEl.querySelector('#cv-span-text')?.scrollIntoView({ block: 'center' });
    await docEl.render();
    await sleep(400);

    const spanEngine = docEl.engine.findEngineById('cv-span');
    const te = docEl.engine.findEngineById('cv-span-text');
    const textEl = docEl.querySelector('#cv-span-text');
    const ppm = docEl.ppm || 3.78;
    out.spanWidthMm = spanEngine?.crossPageSpan?.spanWidthMm ?? 0;
    out.renderLeft = spanEngine?.crossPageSpan?.renderRect?.left ?? 0;
    out.ownerBoundaryMm = 180 - out.renderLeft;
    const col = te?.data?.column;
    out.colN = Array.isArray(col) ? col.length : 0;
    out.colSum = Array.isArray(col) ? col.reduce((a, b) => a + b, 0) : 0;
    out.gapSum = Array.isArray(te?.data?.gap) ? te.data.gap.reduce((a, b) => a + b, 0) : 0;
    out.parentW = te?.data?.inheritStyle?.parentWidth ?? 0;
    const cvColChars = (te?.columnContents ?? []).map(c => (c ?? []).length);
    out.colsWithLines = cvColChars.filter(n => n > 0).length;
    const canvasHost = textEl?.querySelector('x-layout-canvas') ?? null;
    const canvas = canvasHost?.shadowRoot?.querySelector('canvas') ?? null;
    out.hasCanvas = !!canvas;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      const W = canvas.width, H = canvas.height;
      const d = ctx.getImageData(0, 0, W, H).data;
      let maxInkX = -1;
      for (let x = W - 1; x >= 0; x--) {
        let hit = false;
        for (let y = 0; y < H; y += 4) {
          if (d[(y * W + x) * 4 + 3] > 8) { hit = true; break; }
        }
        if (hit) { maxInkX = x; break; }
      }
      const cssWmm = canvas.getBoundingClientRect().width / ppm;
      const pxPerMm = W / cssWmm;
      const bleedMm = (cssWmm - out.parentW) / 2;
      out.inkMaxMm = maxInkX >= 0 ? maxInkX / pxPerMm - bleedMm : -1;
    } else {
      out.inkMaxMm = -1;
    }
    docEl.remove();
    return out;
  }, { TEXT: '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허'.repeat(80) });

  check('canvas: 스팬 해석 (연속 균등 단)', canvasResult.colN === 7 && Math.abs(canvasResult.colSum + canvasResult.gapSum - canvasResult.spanWidthMm) < 0.01,
    `colN=${canvasResult.colN} Σcol+Σgap=${(canvasResult.colSum + canvasResult.gapSum).toFixed(2)} vs span=${canvasResult.spanWidthMm.toFixed(2)}`);
  check('canvas: 체인 콘텐츠 전 단 유입 (라인 있는 단 ≥ 5)', canvasResult.colsWithLines >= 5, `colsWithLines=${canvasResult.colsWithLines}`);
  check('canvas: 캔버스 폭 == parentWidth + bleed', canvasResult.hasCanvas && Math.abs(canvasResult.parentW - canvasResult.spanWidthMm) < 0.01,
    `parentW=${canvasResult.parentW.toFixed(2)}`);
  check('canvas: 잉크 관통 — 소유 면 경계 통과 (rev 7)', canvasResult.inkMaxMm > canvasResult.ownerBoundaryMm,
    `잉크=${canvasResult.inkMaxMm.toFixed(2)}mm > 경계=${canvasResult.ownerBoundaryMm.toFixed(2)}mm (span=${canvasResult.spanWidthMm.toFixed(2)})`);
  check('canvas: 잉크 ≈ 스팬 전폭 (±2mm)', canvasResult.inkMaxMm > canvasResult.spanWidthMm - 2,
    `잉크=${canvasResult.inkMaxMm.toFixed(2)} vs span=${canvasResult.spanWidthMm.toFixed(2)}`);

  await browser.close();
} finally {
  if (server) server.kill();
}

console.log('');
if (failures.length > 0) {
  console.log(`FAILURES: ${failures.join(', ')}`);
  console.log(`=== Results: ${failures.length} failed ===`);
  process.exit(1);
}
console.log('=== ALL PASS ===');
