/**
 * 걸침 편집 브라우저 검증 (EDITING_LAYOUT.md § 13 — insert/resize/move 4경로 중 3경로).
 *
 * 실 마우스 이벤트로 (1) 다중 면 insert → descriptor 생성·스팬 렌더,
 * (2) 스팬 이동 → descriptor 유지(부작용 소거 없음), (3) 우측 리사이즈로
 * 소유 면 내 축소 → descriptor 소거를 단언한다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-edit-browser.mjs
 * ```
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5221;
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

async function boot(page) {
  const geometry = await page.evaluate(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    document.querySelectorAll('x-layout-document').forEach(el => el.remove());
    const docEl = document.createElement('x-layout-document');
    docEl.id = 'xc-doc';
    document.body.appendChild(docEl);
    docEl.crossPageSpan = true;
    docEl.data = {
      id: 'xc-doc',
      width: 190,
      height: 200,
      columns: 6,
      gap: 3,
      spreadPages: 2,
      slotMode: 'positional',
      paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
      textStyle: { fontSize: 4 },
      pages: [1, 2].map(n => ({
        id: `xc-p${n}`, pageNumber: n, width: 190, height: 200, columns: 6, gap: 3,
        paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
        paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 }, children: [],
      })),
    };
    await docEl.render();
    await sleep(350);
    const rects = [...docEl.querySelectorAll('x-layout-page')].map(el => {
      const r = el.getBoundingClientRect();
      return { id: el.id, left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    });
    const em = docEl.editManager;
    em.insertMode = { type: 'frame', position: 'absolute' };
    return { rects, ppm: docEl.ppm };
  });
  return geometry;
}

try {
  const browser = await launchBrowser();
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', err => { pageErrors.push(err.message); console.error('[pageerror]', err.message); });
  await page.setViewportSize({ width: 1700, height: 1000 });
  await page.goto(`${baseUrl}/examples/bench.html?_=${Date.now()}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30_000 });

  const { rects } = await boot(page);
  const p1 = rects.find(r => r.id === 'xc-p1');
  const p2 = rects.find(r => r.id === 'xc-p2');

  const startX = p1.left + (p1.right - p1.left) * 0.45;
  const startY = p1.top + 40;
  const endX = p2.left + (p2.right - p2.left) * 0.35;
  const endY = startY + 60;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move((startX + endX) / 2, (startY + endY) / 2, { steps: 6 });
  await page.mouse.move(endX, endY, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(400);

  const inserted = await page.evaluate(() => {
    const docEl = document.getElementById('xc-doc');
    const frames = [...docEl.querySelectorAll('x-layout-frame')];
    const span = frames.find(f => f.engine?.crossPageSpan);
    if (!span) return { found: false, frameCount: frames.length };
    const engine = span.engine;
    const r = span.getBoundingClientRect();
    return {
      found: true,
      id: span.id,
      descriptor: engine.data.crossPage ?? null,
      spanWidthMm: engine.crossPageSpan.spanWidthMm,
      domWidthMm: r.width / docEl.ppm,
      inbound: docEl.engine.pageEngines.map(p => p.crossPageInbound.length),
      frameCount: frames.length,
    };
  });
  check('다중 면 insert → 프레임 생성', inserted.found === true, `frames=${inserted.frameCount}`);
  check('descriptor 생성 (destCount=1)', inserted.descriptor?.destCount === 1, JSON.stringify(inserted.descriptor));
  check('스팬 렌더 폭 == spanWidth (≤1px)', inserted.found && Math.abs(inserted.domWidthMm - inserted.spanWidthMm) <= 1 / 3.78, `${inserted.domWidthMm?.toFixed(2)} vs ${inserted.spanWidthMm?.toFixed(2)}`);
  check('유입 레지스트리 양면 등록', JSON.stringify(inserted.inbound) === '[1,1]', JSON.stringify(inserted.inbound));

  // ── 이동: 스팬 유지 (부작용 소거 없음) ──
  const moved = await page.evaluate(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const docEl = document.getElementById('xc-doc');
    const em = docEl.editManager;
    em.insertMode = null;
    em.layoutEditMode = { type: 'move' };
    const span = [...docEl.querySelectorAll('x-layout-frame')].find(f => f.engine?.crossPageSpan);
    const r = span.getBoundingClientRect();
    await sleep(120);
    return { id: span.id, cx: r.left + Math.min(40, r.width / 2), cy: r.top + 12, descriptor: span.engine.data.crossPage ?? null };
  });
  check('이동 전 descriptor 존재', moved.descriptor?.destCount === 1);

  await page.mouse.move(moved.cx, moved.cy);
  await page.mouse.down();
  await page.mouse.move(moved.cx + 25, moved.cy + 30, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(450);

  const afterMove = await page.evaluate(() => {
    const docEl = document.getElementById('xc-doc');
    const frames = [...docEl.querySelectorAll('x-layout-frame')];
    const withDescriptor = frames.find(f => f.engine?.data?.crossPage);
    return {
      spanAlive: frames.some(f => f.engine?.crossPageSpan),
      descriptor: withDescriptor?.engine?.data?.crossPage ?? null,
      inbound: docEl.engine.pageEngines.map(p => p.crossPageInbound.length),
    };
  });
  check('이동 후 스팬 유지 (부작용 소거 없음)', afterMove.spanAlive === true && afterMove.descriptor?.destCount === 1, JSON.stringify(afterMove.descriptor));
  check('이동 후 레지스트리 유지', JSON.stringify(afterMove.inbound) === '[1,1]', JSON.stringify(afterMove.inbound));

  // ── 우측 리사이즈: 소유 면 내 축소 → descriptor 소거 ──
  const resizeInfo = await page.evaluate(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const docEl = document.getElementById('xc-doc');
    const em = docEl.editManager;
    em.layoutEditMode = { type: 'move' };
    const span = [...docEl.querySelectorAll('x-layout-frame')].find(f => f.engine?.crossPageSpan);
    if (!span) return null;
    em.selectLayout(span);
    await sleep(200);
    const handle = span.shadowRoot?.querySelector('.resize-handle[data-handle="right"]');
    if (!handle) return { hasHandle: false, attrs: { selected: span.hasAttribute('selected'), editable: span.hasAttribute('editable-layout'), handles: span.shadowRoot?.querySelectorAll('.resize-handle').length ?? -1 } };
    const hr = handle.getBoundingClientRect();
    const pr = docEl.querySelector('#xc-p1').getBoundingClientRect();
    return {
      hasHandle: true,
      hx: hr.left + hr.width / 2,
      hy: hr.top + hr.height / 2,
      ownerRight: pr.right,
      ownerInnerX: pr.right - 90,
      attrs: { selected: span.hasAttribute('selected'), editable: span.hasAttribute('editable-layout') },
    };
  });
  check('리사이즈 핸들 노출', resizeInfo?.hasHandle === true);
  if (resizeInfo?.hasHandle) {
    await page.mouse.move(resizeInfo.hx, resizeInfo.hy);
    await page.mouse.down();
    // G-6: 제스처(rAF) 구간의 문서 레이아웃 호출 계측 — mousedown 이후부터.
    await page.evaluate(() => {
      const docEl = document.getElementById('xc-doc');
      const engine = docEl.engine;
      window.__layoutCounts = { doc: 0, engine: 0 };
      const origDoc = docEl.layout.bind(docEl);
      docEl.layout = (...args) => { window.__layoutCounts.doc++; return origDoc(...args); };
      const origEngine = engine.layout.bind(engine);
      engine.layout = (...args) => { window.__layoutCounts.engine++; return origEngine(...args); };
    });
    await page.mouse.move(resizeInfo.ownerInnerX, resizeInfo.hy, { steps: 8 });
    const during = await page.evaluate(() => window.__layoutCounts);
    const midWidth = await page.evaluate(() => {
      const docEl = document.getElementById('xc-doc');
      const f = [...docEl.querySelectorAll('x-layout-frame')].find(x => x.engine?.crossPageSpan);
      return f ? f.getBoundingClientRect().width / docEl.ppm : null;
    });
    await page.mouse.up();
    const after = await page.evaluate(() => window.__layoutCounts);
    check('G-6: 제스처 중 DocumentEngine.layout 0회', during.engine === 0, JSON.stringify(during));
    check('C-5: 드래그 중 폭 라이브 갱신(축소)', midWidth !== null && midWidth < 150, `midWidth=${midWidth?.toFixed(1)}mm`);
    check('G-6: 커밋 시 DocumentEngine.layout >=1회', after.engine > during.engine, JSON.stringify(after));
    await page.waitForTimeout(450);
    const afterResize = await page.evaluate(() => {
      const docEl = document.getElementById('xc-doc');
      const frames = [...docEl.querySelectorAll('x-layout-frame')];
      const span = frames.find(f => f.engine?.crossPageSpan);
      const withDescriptor = frames.find(f => f.engine?.data?.crossPage);
      const frame = frames[0] ?? null;
      return {
        spanAlive: !!span,
        descriptor: withDescriptor?.engine?.data?.crossPage ?? null,
        inbound: docEl.engine.pageEngines.map(p => p.crossPageInbound.length),
        widthMm: frame?.engine?.absWidth ?? 0,
      };
    });
    check('소유 면 내 축소 → descriptor 소거', afterResize.descriptor === null, JSON.stringify(afterResize.descriptor));
    check('축소 후 스팬 해제', afterResize.spanAlive === false);
    check('축소 후 레지스트리 클린업', JSON.stringify(afterResize.inbound) === '[0,0]', JSON.stringify(afterResize.inbound));
    check('축소 폭이 단일 면 이하', afterResize.widthMm > 0 && afterResize.widthMm < 190, `w=${afterResize.widthMm.toFixed(2)}`);
  }

  check('런타임 페이지 에러 0', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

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
