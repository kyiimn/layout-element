/**
 * A6 — 텍스트 오버플로 표시 검증 (ENGINE.md § 14.6).
 *
 * 걸침·비걸침 모두 호스트 하단 빨간 스트립(`inset 0 -8px 0 0 #ff0000`)으로
 * 동일 표시한다 — rev 7 "연속 공간"이 면 경계 거터(composite)를 폐지했으므로
 * 걸침 호스트 박스도 콘텐츠(균등 단) 전폭이라 거터 비침이 없다. DOM/canvas
 * 양 렌더 모드에서 동일 동작을 단언한다. 오버플로가 없으면 표시도 없어야 한다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-overflow-indicator-browser.mjs
 * ```
 */
import { launchBrowser } from './browser-launch.mjs';
import { ensureDevServer } from './lib/dev-server.mjs';
import { createHarness, getPackageRoot } from './lib/harness.mjs';

const pkgRoot = getPackageRoot(import.meta.url);
const BASE_PORT = 5223;
const { baseUrl, stop } = await ensureDevServer({ port: BASE_PORT, pkgRoot });

const harness = createHarness();
const { check, failures } = harness;

const LONG = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허'.repeat(80);

let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', err => { pageErrors.push(err.message); console.error('[pageerror]', err.message); });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(`${baseUrl}/examples/bench.html?_=${Date.now()}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30_000 });

  const result = await page.evaluate(async ({ LONG }) => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const mkPage = (pageNumber, children) => ({
      id: `ov-p${pageNumber}`, pageNumber, width: 190, height: 200, columns: 6, gap: 3,
      paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 },
      children,
    });
    const docEl = document.createElement('x-layout-document');
    docEl.id = 'ov-doc';
    document.body.appendChild(docEl);
    docEl.crossPageSpan = true;
    docEl.data = {
      id: 'ov-doc',
      width: 190,
      height: 200,
      columns: 6,
      gap: 3,
      spreadPages: 2,
      slotMode: 'positional',
      paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
      textStyle: { fontSize: 4 },
      pages: [
        mkPage(1, [
          {
            type: 'frame', id: 'ov-span', position: 'absolute', left: 40, top: 20, width: 300, height: 8,
            crossPage: { direction: 'next', destCount: 1, destWidthMm: 60 },
            children: { type: 'text-frame', id: 'ov-span-text', content: LONG },
          },
          {
            type: 'frame', id: 'ov-plain', left: 0, top: 120, width: 2, height: 2,
            children: { type: 'text-frame', id: 'ov-plain-text', content: LONG },
          },
          {
            type: 'frame', id: 'ov-fit', position: 'absolute', left: 20, top: 150, width: 150, height: 60,
            crossPage: { direction: 'next', destCount: 1, destWidthMm: 50 },
            children: { type: 'text-frame', id: 'ov-fit-text', content: '짧은 텍스트' },
          },
        ]),
        mkPage(2, []),
      ],
    };

    const spanTextEl = docEl.querySelector('#ov-span-text');
    const plainTextEl = docEl.querySelector('#ov-plain-text');
    const fitTextEl = docEl.querySelector('#ov-fit-text');
    for (const el of [spanTextEl, plainTextEl, fitTextEl]) if (el) el.renderMode = 'dom';
    await docEl.render();
    await sleep(700);

    const read = (el) => {
      if (!el) return null;
      const columns = [...el.querySelectorAll('x-layout-column')];
      const last = columns[columns.length - 1];
      const hostShadow = getComputedStyle(el).boxShadow;
      return {
        id: el.id,
        columns: columns.length,
        overflow: el.engine?.overflow ?? null,
        hasOverflow: el._hasOverflow === true,
        hostShadow,
        lastShadow: last ? last.style.boxShadow : null,
        otherShadows: columns.slice(0, -1).map(c => c.style.boxShadow).filter(Boolean),
      };
    };
    const out = { span: read(spanTextEl), plain: read(plainTextEl), fit: read(fitTextEl) };
    docEl.remove();
    return out;
  }, { LONG });

  const red = (s) => typeof s === 'string' && /(255,\s*0,\s*0|#ff0000|inset 0 -8px)/i.test(s);
  check('스팬 텍스트 오버플로 발생', result.span?.hasOverflow === true, `hasOverflow=${result.span?.hasOverflow} engineOverflow=${result.span?.overflow}`);
  check('스팬(dom) 호스트 빨간 스트립 — 비걸침과 동일 (rev 7 거터 폐지)', red(result.span?.hostShadow), `host=${result.span?.hostShadow}`);
  check('비걸침 텍스트는 기존 호스트 스트립 유지', red(result.plain?.hostShadow), `host=${result.plain?.hostShadow}`);
  check('오버플로 없는 스팬은 표시 없음', !red(result.fit?.hostShadow), `host=${result.fit?.hostShadow}`);

  // canvas 기본 렌더 모드 — 걸침도 호스트 boxShadow로 비걸침과 동일 표시.
  const canvasResult = await page.evaluate(async ({ LONG }) => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const mkPage = (pageNumber, children) => ({
      id: `ovc-p${pageNumber}`, pageNumber, width: 190, height: 200, columns: 6, gap: 3,
      paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 },
      children,
    });
    const docEl = document.createElement('x-layout-document');
    docEl.id = 'ovc-doc';
    document.body.appendChild(docEl);
    docEl.crossPageSpan = true;
    docEl.data = {
      id: 'ovc-doc', width: 190, height: 200, columns: 6, gap: 3, spreadPages: 2, slotMode: 'positional',
      paragraphStyle: { lineGap: 1.2, textAlign: 'justify' }, textStyle: { fontSize: 4 },
      pages: [
        mkPage(1, [
          { type: 'frame', id: 'ovc-span', position: 'absolute', left: 40, top: 20, width: 300, height: 8, crossPage: { direction: 'next', destCount: 1, destWidthMm: 60 }, children: { type: 'text-frame', id: 'ovc-span-text', content: LONG } },
          { type: 'frame', id: 'ovc-plain', left: 0, top: 120, width: 2, height: 2, children: { type: 'text-frame', id: 'ovc-plain-text', content: LONG } },
          { type: 'frame', id: 'ovc-fit', position: 'absolute', left: 20, top: 150, width: 150, height: 60, crossPage: { direction: 'next', destCount: 1, destWidthMm: 50 }, children: { type: 'text-frame', id: 'ovc-fit-text', content: '짧은 텍스트' } },
        ]),
        mkPage(2, []),
      ],
    };
    await docEl.render();
    await sleep(700);
    const read = (id) => {
      const tf = docEl.querySelector(`#${id}`);
      if (!tf) return null;
      return { id, overflow: tf.overflow, hostShadow: getComputedStyle(tf).boxShadow };
    };
    const out = { span: read('ovc-span-text'), plain: read('ovc-plain-text'), fit: read('ovc-fit-text') };
    docEl.remove();
    return out;
  }, { LONG });

  check('canvas 스팬 텍스트 오버플로 발생', canvasResult.span?.overflow > 0, `overflow=${canvasResult.span?.overflow}`);
  check('canvas 스팬 호스트 빨간 스트립 — 비걸침과 동일', red(canvasResult.span?.hostShadow), `host=${canvasResult.span?.hostShadow}`);
  check('canvas 비걸침 텍스트는 기존 호스트 스트립 유지', red(canvasResult.plain?.hostShadow), `host=${canvasResult.plain?.hostShadow}`);
  check('canvas 오버플로 없는 스팬은 표시 없음', !red(canvasResult.fit?.hostShadow), `host=${canvasResult.fit?.hostShadow}`);

  check('런타임 페이지 에러 0', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

} finally {
  await browser?.close().catch(() => {});
  await stop();
}

console.log('');
if (failures.length > 0) {
  console.log(`FAILURES: ${failures.join(', ')}`);
  console.log(`=== Results: ${failures.length} failed ===`);
  process.exit(1);
}
console.log('=== ALL PASS ===');
