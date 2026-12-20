/**
 * 비걸침 → 걸침 → 비걸침 (단 너비 상이 면) 드래그 중 수렴 폭·오버랩 정합성 검증 (브라우저).
 *
 * 재현 결함: 비스팬 static 프레임을 단 크기가 다른 페이지로 드래그해 **걸침(스트래들)을
 * 거쳐** 타 면에 착지할 때, 수렴(collapse) 프리뷰가 누락되어 소스 면 단 피치로 착지했다
 * (오버랩 잔상 — 대상 문단이 이동한 프레임의 잘못된 폭을 회피).
 *
 * 근본 원인: `_spanDragPreviewRect`의 수렴(collapse) 분기가 `if (!data.crossPage)`로
 * 걸쳐졌는데, 드래그 중 스트래들로 전환된 프레임은 커밋 전이라 `data.crossPage`가
 * 아직 미기입(undefined)이고 `engine.crossPageSpan`만 세팅된다. 따라서 수렴 분기를
 * 타지 못하고 `state.spanStartOverride`(비스팬 시작 = null)로 폴백해 소스 면 폭으로
 * 착지했다. 수정: 게이트를 `!data.crossPage && !frame.engine?.crossPageSpan`으로
 * 넓혀 드래그 중 스트래들 프레임도 수렴 분기를 타도록 한다.
 *
 * 검증: p1(6단)·p2(4단)에서 p1 비스팬 프레임을 스트래들 → p2 전면 착지로 드래그해,
 * (1) 드래그 중 스트래들 프리뷰 활성, (2) 수렴 시 엔진 착지 폭이 p2 4단 2단폭(83.5mm)로
 * 재양자화, (3) 수렴 오버레이(대상 문단 회피) rect 폭이 83.5mm로 동기화,
 * (4) 커밋 ≡ 프리뷰, (5) 소유 면 전환(p1→p2)·비걸침 커밋을 단언한다.
 *
 * 실행: npx tsx scripts/verify-cross-page-straddle-converge-width.mjs
 * dev server 필요. 없으면 포트 5233 자체 스폰.
 *
 * @file scripts/verify-cross-page-straddle-converge-width.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const BASE_PORT = 5233;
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
  server = spawn('npx', ['vite', 'dev', '--port', String(BASE_PORT), '--strictPort'], { cwd: pkgRoot, stdio: 'ignore' });
  baseUrl = `http://localhost:${BASE_PORT}`;
  for (let i = 0; i < 60; i++) {
    if (await probe(baseUrl)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!(await probe(baseUrl))) { server.kill(); throw new Error('vite not ready'); }
}

const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1800, height: 1500 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(`${baseUrl}${VERIFY_PAGE}`, { waitUntil: 'networkidle' });
await page.waitForFunction(() => document.querySelector('x-layout-document') != null, { timeout: 30000 });

let passCount = 0;
let failCount = 0;
const failures = [];
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) passCount++;
  else { failCount++; failures.push(name); }
}

const TEXT = '드래그프레임내부콘텐츠입니다'.repeat(4);
const TARGET = '타겟페이지텍스트회피검증입니다'.repeat(12);

await page.evaluate(({ TEXT, TARGET }) => {
  document.querySelectorAll('x-layout-document').forEach(el => el.remove());
  const docEl = document.createElement('x-layout-document');
  docEl.id = 'scw-doc';
  document.body.appendChild(docEl);
  docEl.crossPageSpan = true;
  docEl.style.alignSelf = 'flex-start';
  const mkPage = (n, children, columns = 6) => ({
    id: `scw-p${n}`, pageNumber: n, width: 190, height: 260, columns, gap: 3,
    paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' }, textStyle: { fontSize: 4 }, children,
  });
  docEl.data = {
    id: 'scw-doc', width: 190, height: 260, columns: 6, gap: 3,
    spreadPages: 2, slotMode: 'positional',
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' }, textStyle: { fontSize: 4 },
    pages: [
      mkPage(1, [
        // 비스팬 드래그 대상 (우측 4-5단 → 우측 드래그로 스트래들 → p2 착지)
        { type: 'frame', id: 'scw-drag', left: 4, top: 12, width: 2, height: 4, zIndex: 9,
          children: { type: 'text-frame', id: 'scw-drag-text', content: TEXT } },
      ]),
      mkPage(2, [
        // 회피 대상 문단 (p2 전역)
        { type: 'frame', id: 'scw-target', left: 0, top: 0, width: 4, height: 40, zIndex: 1,
          children: { type: 'text-frame', id: 'scw-target-text', content: TARGET } },
      ], 4),
    ],
  };
}, { TEXT, TARGET });

await page.waitForFunction(() => {
  const d = document.getElementById('scw-doc');
  return d && d.ppm && d.editManager != null;
}, { timeout: 30000 });

async function snap(label) {
  return page.evaluate((label) => {
    const docEl = document.getElementById('scw-doc');
    const drag = docEl.querySelector('x-layout-frame#scw-drag');
    const target = docEl.querySelector('x-layout-frame#scw-target');
    const ttf = target.querySelector('x-layout-text-frame');
    const overlays = ttf?.engine?.data?.overlayEngines ?? [];
    const dr = drag.getBoundingClientRect();
    return {
      label,
      dragSpan: !!drag.engine?.crossPageSpan,
      dragSpanOwner: drag.engine?.crossPageSpan?.ownerPageIndex ?? null,
      dragAbsW: +((drag.engine?.absWidth ?? 0).toFixed(2)),
      dragDataCrossPage: drag.engine?.data?.crossPage ?? null,
      targetOverlayCount: overlays.length,
      targetOverlayWidths: overlays.map(o => +(o?.absRect?.absWidth ?? 0).toFixed(2)),
    };
  }, label);
}

await page.evaluate(() => {
  document.getElementById('scw-doc').editManager.layoutEditMode = { type: 'move' };
});

const grab = await page.evaluate(async () => {
  const docEl = document.getElementById('scw-doc');
  const em = docEl.editManager;
  const frame = docEl.querySelector('x-layout-frame#scw-drag');
  em.selectLayout(frame);
  await new Promise(r => setTimeout(r, 200));
  const r = frame.getBoundingClientRect();
  return { x: r.right - 10, y: r.top + 10, ppm: docEl.ppm };
});

const before = await snap('before');
check('사전: 비스팬·데이터 descriptor 미기입', before.dragSpan === false && before.dragDataCrossPage === null, `span=${before.dragSpan} crossPage=${JSON.stringify(before.dragDataCrossPage)}`);

// 스트래들: 우단만 p2로 넘김 (좌단 p1 잔류)
await page.mouse.move(grab.x, grab.y);
await page.mouse.down();
await page.mouse.move(grab.x + 32 * grab.ppm, grab.y, { steps: 6 });
await page.waitForTimeout(200);
const straddle = await snap('straddle');
check('스트래들: 걸침 프리뷰 활성 (소유 면 p1)', straddle.dragSpan === true && straddle.dragSpanOwner === 0, `span=${straddle.dragSpan} owner=${straddle.dragSpanOwner} w=${straddle.dragAbsW}mm`);

// 수렴(p2 전면 착지): 좌단이 p2로 넘어감
await page.mouse.move(grab.x + 80 * grab.ppm, grab.y, { steps: 8 });
await page.waitForTimeout(200);
const landed = await snap('landed');
check('수렴: 소유 면 p2 전환 (collapse 오버라이드)', landed.dragSpan === true && landed.dragSpanOwner === 1, `span=${landed.dragSpan} owner=${landed.dragSpanOwner} w=${landed.dragAbsW}mm`);
check('수렴: 엔진 착지 폭이 p2 4단 2단폭(83.5mm)로 재양자화', Math.abs(landed.dragAbsW - 83.5) < 1.5, `w=${landed.dragAbsW}mm (버그 시 소스 6단 2단폭 54.7mm)`);
check('수렴: 대상 문단 회피 오버레이 폭이 83.5mm로 동기화', landed.targetOverlayWidths.length >= 1 && landed.targetOverlayWidths.every(w => Math.abs(w - 83.5) < 1.5), `widths=${JSON.stringify(landed.targetOverlayWidths)}`);

await page.mouse.up();
await page.waitForTimeout(400);
const after = await snap('after');
check('커밋: 비걸침 + 콘텐츠·폭 보존 (83.5mm)', after.dragSpan === false && Math.abs(after.dragAbsW - 83.5) < 1.5, `span=${after.dragSpan} w=${after.dragAbsW}mm`);

check('런타임 에러 없음', pageErrors.length === 0, pageErrors.length > 0 ? `errors=${JSON.stringify(pageErrors)}` : '');

await browser.close();
if (server) server.kill();

console.log(`\n=== Results: ${passCount} passed, ${failCount} failed ===`);
if (failCount > 0) {
  console.log('Failures:');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
