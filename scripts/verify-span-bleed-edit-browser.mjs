/**
 * pages 모드 bleed 뷰 거터 하의 걸침 편집 정합 브라우저 검증 (docs/ENGINE.md §14).
 *
 * `pages` 출력 모드 + bleed > 0 문서에서 실제 마우스 이벤트로 다음을 단언한다:
 *  ① 일반(static) 프레임 드래그 → 걸침 전환(크기·총단수 불변) / absolute 삽입 걸침
 *  ② 걸침 → 소유 면 수렴(몸체 드래그, descriptor 소거·레지스트리 클린업)
 *  ③ 걸침 이동(세로) 크기 불변(물리 폭 표류 없음)
 *  ④ 착지 Y 그리드 정합(Math.round — drop 지점과 커밋 top 라인 일치)
 *  ⑤ 걸침 우단·삽입 프리뷰 단 경계 정렬(p2 컬럼 x1 ±0.5mm)
 *  ⑥ 거터 위 커서 히트테스트(우측 면) + 타 면 foreign overlay 뷰 좌표 정합
 * 대조군: spreads 모드·bleed 0에서 기존 동작 동일.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-span-bleed-edit-browser.mjs
 * ```
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5222;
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
    cwd: pkgRoot, stdio: 'ignore', shell: true,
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

// pages+bleed 2면 스프레드를 만들고 crossPageSpan을 켠다. p1/p2 프레임은 fixtures로 주입.
async function boot(page, { bleed, outputMode, p1Frames = [], p2Frames = [] }) {
  return page.evaluate(async ({ bleed, outputMode, p1Frames, p2Frames }) => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    document.querySelectorAll('x-layout-document').forEach(el => el.remove());
    const docEl = document.createElement('x-layout-document');
    docEl.id = 'bleed-doc';
    document.body.appendChild(docEl);
    docEl.crossPageSpan = true;
    const mkPage = (n, frames) => ({
      id: `bp${n}`, pageNumber: n, width: 190, height: 200, columns: 6, gap: 3,
      paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 },
      ...(bleed > 0 ? (n === 1 ? { bleedRight: bleed } : { bleedLeft: bleed }) : {}),
      children: frames,
    });
    docEl.data = {
      id: 'bleed-doc', width: 190, height: 200, columns: 6, gap: 3,
      spreadPages: 2, slotMode: 'positional',
      paragraphStyle: { lineGap: 1.2, textAlign: 'justify' }, textStyle: { fontSize: 4 },
      ...(outputMode !== 'pages' ? { outputMode } : {}),
      pages: [mkPage(1, p1Frames), mkPage(2, p2Frames)],
    };
    await docEl.render();
    await sleep(350);
    const rects = [...docEl.querySelectorAll('x-layout-page')].map(el => {
      const r = el.getBoundingClientRect();
      return { id: el.id, left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    });
    return { rects, ppm: docEl.ppm, gutterMm: (rects[1].left - rects[0].right) / docEl.ppm };
  }, { bleed, outputMode, p1Frames, p2Frames });
}

// 프레임 상태 스냅샷 (id 기준).
function snap(page, id) {
  return page.evaluate((id) => {
    const docEl = document.getElementById('bleed-doc');
    const frame = docEl.querySelector(`x-layout-frame[id="${id}"]`);
    if (!frame) return { found: false };
    const r = frame.getBoundingClientRect();
    return {
      found: true,
      ownerId: frame.parentElement?.id ?? null,
      spanAlive: !!frame.engine?.crossPageSpan,
      descriptor: frame.engine?.data?.crossPage ?? null,
      declaredLeft: frame.left,
      declaredTop: frame.top,
      declaredWidth: frame.width,
      totalColumns: frame.engine?.crossPageSpan?.totalColumns ?? null,
      spanWidthMm: frame.engine?.crossPageSpan?.spanWidthMm ?? null,
      domWidthMm: r.width / docEl.ppm,
      rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
      inbound: docEl.engine.pageEngines.map(p => p.crossPageInbound.length),
    };
  }, id);
}

function frameRect(page, id) {
  return page.evaluate((id) => {
    const r = document.getElementById('bleed-doc').querySelector(`x-layout-frame[id="${id}"]`).getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, right: r.right, bottom: r.bottom };
  }, id);
}

// 지점의 페이지 로컬 mm가 단 경계(열 시작 x1 또는 끝 x2)에 정렬됐는지(±tolMm).
function columnAlignment(page, pageId, leftPx, tolMm) {
  return page.evaluate(({ pageId, leftPx, tolMm }) => {
    const docEl = document.getElementById('bleed-doc');
    const pageEl = docEl.querySelector(`x-layout-page#${pageId}`);
    const pr = pageEl.getBoundingClientRect();
    const pxPerMm = pr.width / (pageEl.engine?.data.width ?? 190);
    const localMm = (leftPx - pr.left) / pxPerMm;
    const boundaries = pageEl.model.columnCoords.flatMap(c => [c.x1, c.x2]);
    const nearest = Math.min(...boundaries.map(x => Math.abs(x - localMm)));
    return { localMm, nearest, aligned: nearest <= tolMm };
  }, { pageId, leftPx, tolMm });
}

async function drag(page, x, y, dx, dy, steps = 8) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: Math.ceil(steps / 2) });
  await page.mouse.move(x + dx, y + dy, { steps });
  await page.mouse.up();
  await page.waitForTimeout(450);
}

try {
  const browser = await launchBrowser();
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', err => { pageErrors.push(err.message); console.error('[pageerror]', err.message); });
  await page.setViewportSize({ width: 1700, height: 1000 });
  await page.goto(`${baseUrl}/examples/bench.html?_=${Date.now()}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30_000 });

  // ══ ① static 프레임 드래그 → 걸침 전환 + ⑤ 단 경계 정렬 ══
  {
    const { rects, ppm } = await boot(page, {
      bleed: 3,
      outputMode: 'pages',
      p1Frames: [{ type: 'frame', id: 'plain', left: 4, top: 4, width: 2, height: 4, position: 'static', zIndex: 1 }],
    });
    const p1 = rects.find(r => r.id === 'bp1');
    const p2 = rects.find(r => r.id === 'bp2');
    check('① static 픽스처 — 뷰 거터 6mm', Math.abs((p2.left - p1.right) / ppm - 6) < 0.4, `gap=${((p2.left - p1.right) / ppm).toFixed(2)}mm`);

    await page.evaluate(() => { document.getElementById('bleed-doc').editManager.layoutEditMode = { type: 'move' }; });
    const p0 = await snap(page, 'plain');
    const colCountBefore = p0.declaredWidth; // 2단
    // 우측 끝을 p2 안쪽으로 드래그해 경계 통과 → 스팬 전환(B-21 스트래들)
    await drag(page, p0.rect.right - 8, p0.rect.top + 8, (p2.left - p0.rect.right) + (p2.right - p2.left) * 0.2, 0, 8);
    const after = await snap(page, 'plain');
    check('① static 드래그 → 걸침 전환 (descriptor 생성)', after.spanAlive === true && after.descriptor?.destCount === 1, JSON.stringify(after.descriptor));
    check('① 전환 후 총단수 보존 (2단)', after.totalColumns === colCountBefore, `cols=${after.totalColumns}`);
    const align = await columnAlignment(page, 'bp2', after.rect.right, 0.5);
    check('⑤ static 걸침 우단이 p2 단 경계(x1)에 정렬 (±0.5mm)', align.aligned === true, `nearest=${align.nearest.toFixed(3)}mm local=${align.localMm.toFixed(2)}mm`);

    // ④ 착지 Y — static 스팬 세로 이동 시 top(라인) = Math.round(0.6 라인 아래로 → +1)
    const beforeTop = after.declaredTop;
    const lineHeight = await page.evaluate(() => document.getElementById('bleed-doc').querySelector('#bp1').model.lineHeight);
    await drag(page, after.rect.left + 20, after.rect.top + 10, 0, 0.6 * lineHeight * ppm, 6);
    const afterV = await snap(page, 'plain');
    check('④ 착지 Y — top 라인 Math.round(+0.6 라인 → +1)', afterV.spanAlive === true && afterV.declaredTop === beforeTop + 1, `top ${beforeTop} → ${afterV.declaredTop}`);
  }

  // ══ ① absolute 삽입 걸침 + ⑤ 삽입 프리뷰 연속 + ⑥ 거터 히트 + ③ 세로 이동 + ④ Y ══
  {
    const { rects, ppm } = await boot(page, { bleed: 3, outputMode: 'pages' });
    const p1 = rects.find(r => r.id === 'bp1');
    const p2 = rects.find(r => r.id === 'bp2');
    await page.evaluate(() => { document.getElementById('bleed-doc').editManager.insertMode = { type: 'frame', position: 'absolute' }; });
    const startX = p1.left + (p1.right - p1.left) * 0.40;
    const startY = p1.top + 40;
    const endX = p2.left + (p2.right - p2.left) * 0.35;
    await drag(page, startX, startY, endX - startX, 60, 8);

    const inserted = await page.evaluate(() => {
      const docEl = document.getElementById('bleed-doc');
      const span = [...docEl.querySelectorAll('x-layout-frame')].find(f => f.engine?.crossPageSpan);
      if (!span) return { found: false };
      const r = span.getBoundingClientRect();
      return {
        found: true,
        id: span.id,
        descriptor: span.engine.data.crossPage ?? null,
        spanWidthMm: span.engine.crossPageSpan.spanWidthMm,
        domWidthMm: r.width / docEl.ppm,
        inbound: docEl.engine.pageEngines.map(p => p.crossPageInbound.length),
      };
    });
    check('① absolute 삽입 → 걸침 프레임 생성', inserted.found === true);
    check('① absolute 삽입 descriptor destCount=1', inserted.descriptor?.destCount === 1, JSON.stringify(inserted.descriptor));
    check('① 유입 레지스트리 양면 등록', JSON.stringify(inserted.inbound) === '[1,1]', JSON.stringify(inserted.inbound));
    check('① 스팬 렌더 폭 == spanWidthMm (≤1px)', Math.abs(inserted.domWidthMm - inserted.spanWidthMm) <= 1 / ppm, `${inserted.domWidthMm.toFixed(2)} vs ${inserted.spanWidthMm.toFixed(2)}`);

    const spanRight = await frameRect(page, inserted.id);
    check('⑤ 걸침 프레임이 p2 trim 경계를 관통해 연속', (spanRight.right - p2.left) / ppm > 0, `overflowIntoP2=${((spanRight.right - p2.left) / ppm).toFixed(1)}mm`);

    const gutterHit = await page.evaluate(({ x, y }) => {
      const em = document.getElementById('bleed-doc').editManager;
      const res = em.resolvePageAtPoint(x, y);
      return res ? res.id : null;
    }, { x: (p1.right + p2.left) / 2, y: p1.top + 20 });
    check('⑥ 거터 위 커서 → 우측 면 반환', gutterHit === 'bp2', `hit=${gutterHit}`);

    // ③ 세로 이동 — 크기 불변(물리 폭 표류 없음)
    await page.evaluate(() => {
      const em = document.getElementById('bleed-doc').editManager;
      em.insertMode = null;
      em.layoutEditMode = { type: 'move' };
    });
    const span0 = await snap(page, inserted.id);
    const wBefore = span0.spanWidthMm;
    await drag(page, span0.rect.left + 30, span0.rect.top + 10, 10, 30, 6);
    const spanAfter = await snap(page, inserted.id);
    check('③ 세로 이동 후 스팬 유지', spanAfter.spanAlive === true && spanAfter.descriptor?.destCount === 1);
    check('③ 세로 이동 크기 불변 (물리 폭 표류 없음)', Math.abs(spanAfter.spanWidthMm - wBefore) < 0.5, `${wBefore.toFixed(2)} → ${spanAfter.spanWidthMm?.toFixed(2)}`);

    // ⑥ foreign overlay 뷰 좌표 — 고-z p2 프레임이 p1에 주입되고 위치가 뷰 거터 반영
    await page.evaluate(() => {
      const docEl = document.getElementById('bleed-doc');
      const p2 = docEl.querySelector('#bp2');
      p2.appendChildData({ type: 'frame', id: 'hi', position: 'absolute', left: -40, top: 20, width: 140, height: 30, zIndex: 5 });
      docEl.layout?.();
    });
    await page.waitForTimeout(200);
    const foreign = await page.evaluate(() => {
      const docEl = document.getElementById('bleed-doc');
      const hi = docEl.engine.pageEngines[0].foreignOverlays.find(o => o.data?.id === 'hi');
      return hi ? hi.absRect.absLeft : null;
    });
    // viewGutterEnabled=true → dx = (190 + 6) − 0 = 196, source absLeft −40 → 156. 무갭이면 150.
    check('⑥ foreign overlay가 p1에 주입됨', foreign !== null, `absLeft=${foreign}`);
    check('⑥ foreign overlay 위치에 뷰 거터(6) 반영', foreign !== null && Math.abs(foreign - 156) < 1, `absLeft=${foreign?.toFixed(2)} (기대 156)`);
  }

  // ══ ② 몸체 드래그 소유 면 수렴 ══
  {
    await boot(page, {
      bleed: 3,
      outputMode: 'pages',
      p1Frames: [{ type: 'frame', id: 'span', left: 3, top: 10, width: 3, height: 4, position: 'static', zIndex: 1, crossPage: { direction: 'next', destCount: 1, destWidth: 1 } }],
    });
    await page.evaluate(() => { document.getElementById('bleed-doc').editManager.layoutEditMode = { type: 'move' }; });
    const s0 = await snap(page, 'span');
    check('② 사전 걸침 존재', s0.spanAlive === true && s0.descriptor?.destCount === 1);
    // 스팬 몸체를 좌측(p1 내부)으로 완전히 밀어 단일 면 수렴시킨다.
    await drag(page, s0.rect.left + 20, s0.rect.top + 10, -250, 0, 10);
    const s1 = await snap(page, 'span');
    check('② 몸체 드래그 수렴 → descriptor 소거', s1.spanAlive === false && s1.descriptor === null, JSON.stringify(s1.descriptor));
    check('② 수렴 후 레지스트리 클린업', JSON.stringify(s1.inbound) === '[0,0]', JSON.stringify(s1.inbound));
  }

  // ══ 대조군 ══
  {
    const spreadRect = await boot(page, { bleed: 3, outputMode: 'spreads' });
    check('회귀: spreads 모드 → 거터 0', Math.abs(spreadRect.gutterMm) < 0.4, `gap=${spreadRect.gutterMm.toFixed(2)}mm`);
    const zeroBleed = await boot(page, { bleed: 0, outputMode: 'pages' });
    check('회귀: bleed 0 → 거터 0', Math.abs(zeroBleed.gutterMm) < 0.4, `gap=${zeroBleed.gutterMm.toFixed(2)}mm`);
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
