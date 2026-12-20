/**
 * 걸침 전환 제스처 중 foreign overlay 프리뷰 — source 타입 일반화 검증 (브라우저).
 *
 * 문제 A: foreign overlay source가 이미지뿐 아니라 **텍스트 프레임**·**빈 프레임**
 * (콘텐츠 없는 frame)도 일반 프레임 수준에서 올바르게 주입되는지 검증한다.
 * 기존 `verify-cross-page-resize-overlap-preview.mjs`는 source가 이미지(z5,
 * textWrapMode 'frame')인 케이스만 단언하므로, 일반 프레임(source 타입 무관)
 * 보장이 회귀 방어로 고정되지 않았다. 본 스크립트가 그 공백을 메운다.
 *
 * 검증: p1 텍스트(z1)를 우측 리사이즈로 p2로 걸침 전환할 때, p2의 고-z
 * **텍스트 프레임/빈 프레임**이 foreign overlay(TransientOverlay)로 p1 문단에
 * 주입되어야 한다. `_enumerateForeignPairs`는 source를 `childFrameEngines`에서
 * 타입 구분 없이 열거하고 `_wrapModeOf(source) !== 'none'`만 요구하므로,
 * 텍스트(textWrapMode 기본 'frame')·빈 프레임(contentElement null → 'frame')은
 * 모두 source가 되어야 한다.
 *
 * 실행: npx tsx scripts/verify-cross-page-resize-overlap-preview-sources.mjs
 * dev server 필요. 없으면 포트 5232 자체 스폰.
 *
 * @file scripts/verify-cross-page-resize-overlap-preview-sources.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const BASE_PORT = 5232;
const VERIFY_PAGE = '/examples/bench.html';

async function probe(url) {
  try {
    const res = await fetch(`${url}${VERIFY_PAGE}`);
    if (!res.ok) return false;
    return (await res.text()).includes('<title>Layout Element Benchmark</title>');
  } catch { return false; }
}

let baseUrl = null;
let server = null;
for (const cand of ['http://localhost:5175', 'http://localhost:5173']) {
  if (await probe(cand)) { baseUrl = cand; break; }
}
if (!baseUrl) {
  server = spawn('npx', ['vite', 'dev', '--port', String(BASE_PORT), '--strictPort'], {
    cwd: pkgRoot, stdio: 'ignore',
  });
  baseUrl = `http://localhost:${BASE_PORT}`;
  for (let i = 0; i < 60; i++) {
    if (await probe(baseUrl)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!(await probe(baseUrl))) {
    server.kill();
    throw new Error(`vite dev server not ready on ${baseUrl}`);
  }
}

const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1700, height: 1500 } });
const pageErrors = [];
page.on('pageerror', (err) => pageErrors.push(err.message));
await page.goto(`${baseUrl}${VERIFY_PAGE}`, { waitUntil: 'networkidle' });
await page.waitForFunction(
  () => document.querySelector('x-layout-document') != null,
  { timeout: 30_000 },
);

let passCount = 0;
let failCount = 0;
const failures = [];
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) passCount++;
  else { failCount++; failures.push(name); }
}

const TEXT = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허'.repeat(4);

// ── 픽스처 빌더 ──────────────────────────────────────────────────────────────
// sourceKind: 'text-frame' | 'empty-frame' — p2의 고-z foreign overlay source.
async function buildFixture(sourceKind, sourceId) {
  const srcId = `${sourceId}`;
  return page.evaluate(({ TEXT, sourceKind, srcId }) => {
    document.querySelectorAll('x-layout-document').forEach((el) => el.remove());
    const docEl = document.createElement('x-layout-document');
    docEl.id = 'rzo-src-doc';
    document.body.appendChild(docEl);
    docEl.crossPageSpan = true;
    docEl.style.alignSelf = 'flex-start';
    docEl.style.transform = 'scale(0.45)';
    docEl.style.transformOrigin = 'top left';

    const mkPage = (n, children) => ({
      id: `rzo-src-p${n}`, pageNumber: n, width: 190, height: 260, columns: 6, gap: 3,
      paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
      paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
      textStyle: { fontSize: 4 }, children,
    });

    // p2의 고-z foreign overlay source (텍스트 프레임 또는 빈 프레임).
    const sourceChild = sourceKind === 'text-frame'
      ? { type: 'frame', id: `${srcId}-frame`, left: 0, top: 0, width: 3, height: 20, zIndex: 5,
          children: { type: 'text-frame', id: `${srcId}-text`, content: TEXT } }
      : { type: 'frame', id: `${srcId}-frame`, left: 0, top: 0, width: 3, height: 20, zIndex: 5 };

    docEl.data = {
      id: 'rzo-src-doc',
      width: 190, height: 260, columns: 6, gap: 3,
      spreadPages: 3, slotMode: 'positional',
      paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
      textStyle: { fontSize: 4 },
      pages: [
        mkPage(1, [
          // 우측 리사이즈로 p2로 걸침 전환할 텍스트 프레임 (우측 절반 점유).
          {
            type: 'frame', id: 'rzo-src-target-frame', left: 3, top: 0, width: 3, height: 20, zIndex: 1,
            children: { type: 'text-frame', id: 'rzo-src-target', content: TEXT },
          },
        ]),
        mkPage(2, [sourceChild]),
        mkPage(3, []),
      ],
    };
  }, { TEXT, sourceKind, srcId });
}

// ── 단일 source 시나리오 실행 ────────────────────────────────────────────────
async function runSourceScenario(sourceKind, sourceId, label) {
  await buildFixture(sourceKind, sourceId);

  await page.waitForFunction(() => {
    const d = document.getElementById('rzo-src-doc');
    return d && d.ppm && d.editManager != null;
  }, { timeout: 30_000 });
  await page.evaluate(() => {
    const docEl = document.getElementById('rzo-src-doc');
    docEl.editManager.setScale(0.45);
    docEl.editManager.layoutEditMode = { type: 'move' };
  });
  await page.waitForTimeout(400);

  // 사전: 비접촉(비걸침) — 문단 overlayEngines 비어 있음.
  const pre = await page.evaluate(() => {
    const tf = document.getElementById('rzo-src-doc').querySelector('x-layout-frame#rzo-src-target-frame x-layout-text-frame');
    return { names: (tf.engine?.data?.overlayEngines ?? []).map((o) => o.constructor.name) };
  });
  check(`${label}: 사전 비걸침 문단 overlayEngines 비어 있음`,
    pre.names.length === 0, `names=${JSON.stringify(pre.names)}`);

  // 우측 리사이즈 핸들 확보.
  const handle = await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const docEl = document.getElementById('rzo-src-doc');
    const em = docEl.editManager;
    const frame = docEl.querySelector('x-layout-frame#rzo-src-target-frame');
    em.selectLayout(frame);
    await sleep(200);
    const h = frame.shadowRoot?.querySelector('.resize-handle[data-handle="right"]');
    if (!h) return null;
    const hr = h.getBoundingClientRect();
    return { hx: hr.left + hr.width / 2, hy: hr.top + hr.height / 2 };
  });
  check(`${label}: 우측 리사이즈 핸들 확보`, handle !== null, handle ? 'ok' : 'no-handle');

  let midNames = null;
  if (handle) {
    const rects = await page.evaluate(() => {
      const docEl = document.getElementById('rzo-src-doc');
      const p1 = docEl.querySelector('x-layout-page#rzo-src-p1').getBoundingClientRect();
      const p2 = docEl.querySelector('x-layout-page#rzo-src-p2').getBoundingClientRect();
      return { p1Left: p1.left, ppm: (p2.left - p1.left) / 190 };
    });
    const targetX = rects.p1Left + (190 + 62.7) * rects.ppm;
    await page.mouse.move(handle.hx, handle.hy);
    await page.mouse.down();
    await page.mouse.move((handle.hx + targetX) / 2, handle.hy, { steps: 4 });
    await page.mouse.move(targetX, handle.hy, { steps: 8 });
    await page.waitForTimeout(200);

    const mid = await page.evaluate(() => {
      const docEl = document.getElementById('rzo-src-doc');
      const frame = docEl.querySelector('x-layout-frame#rzo-src-target-frame');
      const tf = frame.querySelector('x-layout-text-frame');
      const span = frame.engine?.crossPageSpan ?? null;
      const names = (tf.engine?.data?.overlayEngines ?? []).map((o) => o.constructor.name);
      return { spanAlive: !!span, totalColumns: span?.totalColumns ?? null, names };
    });
    midNames = mid.names;
    check(`${label}: 드래그 중 걸침 프리뷰 활성 (스팬 폭 재래핑)`,
      mid.spanAlive === true && (mid.totalColumns ?? 0) === 5,
      `alive=${mid.spanAlive} total=${mid.totalColumns}`);

    // 핵심 단언: 드래그 중 타 면 프레임(텍스트/빈 프레임)이 foreign overlay로 주입.
    check(`${label}: 드래그 중 타 면 프레임 foreign overlay 주입 (제스처 중 오버랩 회피)`,
      mid.names.includes('TransientOverlay'),
      `names=${JSON.stringify(mid.names)}`);

    await page.mouse.up();
    await page.waitForTimeout(400);
  }

  // 커밋 후 대조.
  const post = await page.evaluate(() => {
    const tf = document.getElementById('rzo-src-doc').querySelector('x-layout-frame#rzo-src-target-frame x-layout-text-frame');
    return { names: (tf.engine?.data?.overlayEngines ?? []).map((o) => o.constructor.name) };
  });
  check(`${label}: 커밋 후 타 면 프레임 foreign overlay 주입 (기존 정상 동작 대조)`,
    post.names.includes('TransientOverlay'),
    `names=${JSON.stringify(post.names)}`);

  return midNames;
}

await runSourceScenario('text-frame', 'rzo-src-text', '텍스트 프레임 source');
await runSourceScenario('empty-frame', 'rzo-src-empty', '빈 프레임 source');

check('런타임 에러 없음', pageErrors.length === 0,
  pageErrors.length > 0 ? `errors=${JSON.stringify(pageErrors)}` : '');

await browser.close();
if (server) server.kill();

console.log(`\n=== Results: ${passCount} passed, ${failCount} failed ===`);
if (failCount > 0) {
  console.log('Failures:');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
