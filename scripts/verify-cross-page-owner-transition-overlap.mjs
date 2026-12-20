/**
 * 걸침 전환(소유 면 전환) 제스처 중 foreign overlay 프리뷰 검증 (브라우저).
 *
 * 재현 결함(문제 B, 사용자 보고): 좌/우 스프레드에서 우페이지(R)에 텍스트 프레임
 * T와 이미지 프레임 I가 **이미 오버랩**되어 있고(I의 z > T의 z, T가 I를 피해 래핑
 * — 같은-페이지 sibling 오버랩). T를 좌측 리사이즈로 좌페이지(L)와 걸치게 전환하면
 * 소유 면이 R→L로 넘어간다. 이때 I(R 소속)와 T(L 소속)는 크로스 페이지 오버랩이
 * 되어야 하는데, 제스처 중(마우스업 전)에는 foreign overlay가 주입되지 않아
 * T의 텍스트가 I를 회피하지 못했다. 드랍(커밋)하면 정상 처리됐다.
 *
 * 근본 원인: `_enumerateForeignPairs`가 소속을 물리 멤버십(`childFrameEngines`)으로
 * 판정해, 제스처 중 T가 여전히 R에 남아 있는 동안 T↔I를 "같은 면"으로 skip했다.
 * 수정(B-43): `CrossPageSpanOverride.ownerPageIndex`(논리 소유 면) 추가 +
 * 논리 소유 면 기반 열거 + 스팬 프레임 텍스트의 논리 소유 면 foreign overlay 재동기화.
 *
 * 검증: p2(우) 텍스트를 좌측 리사이즈로 p1(좌)에 걸침 전환할 때, 드래그 중(마우스업
 * 전) 문단 `overlayEngines`에 p2 이미지(TransientOverlay)가 주입되어야 한다.
 * 커밋 후에도 동일(대조).
 *
 * 실행: npx tsx scripts/verify-cross-page-owner-transition-overlap.mjs
 * dev server 필요. 없으면 포트 5233 자체 스폰.
 *
 * @file scripts/verify-cross-page-owner-transition-overlap.mjs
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
const IMG_DATA_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

// ── 픽스처: p2(우) 텍스트(z1, 좌측 리사이즈로 p1 걸침 예정) + p2 이미지(z5, 사전 오버랩) ──
await page.evaluate(({ TEXT, IMG_DATA_URI }) => {
  document.querySelectorAll('x-layout-document').forEach((el) => el.remove());
  const docEl = document.createElement('x-layout-document');
  docEl.id = 'ot-doc';
  document.body.appendChild(docEl);
  docEl.crossPageSpan = true;
  docEl.style.alignSelf = 'flex-start';
  docEl.style.transform = 'scale(0.45)';
  docEl.style.transformOrigin = 'top left';

  const mkPage = (n, children) => ({
    id: `ot-p${n}`, pageNumber: n, width: 190, height: 260, columns: 6, gap: 3,
    paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
    textStyle: { fontSize: 4 }, children,
  });

  docEl.data = {
    id: 'ot-doc',
    width: 190, height: 260, columns: 6, gap: 3,
    spreadPages: 3, slotMode: 'positional',
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
    textStyle: { fontSize: 4 },
    pages: [
      mkPage(1, []),
      mkPage(2, [
        // 좌향 드래그로 p1에 걸침 전환할 텍스트 프레임 (p2 좌측 절반 점유).
        {
          type: 'frame', id: 'ot-text-frame', left: 0, top: 0, width: 3, height: 20, zIndex: 1,
          children: { type: 'text-frame', id: 'ot-text', content: TEXT },
        },
        // 같은 p2에서 T의 중간 단(1단)과 겹치는 고-z 이미지 (사전 sibling 오버랩) —
        // T의 좌측 0단은 이미지가 안 덮어 grab이 가능하다.
        {
          type: 'frame', id: 'ot-img-frame', left: 1, top: 0, width: 1, height: 20, zIndex: 5,
          children: {
            type: 'image', id: 'ot-img', url: IMG_DATA_URI,
            objectFit: 'none', x: 0, y: 0, width: 100, height: 200, textWrapMode: 'frame',
          },
        },
      ]),
      mkPage(3, []),
    ],
  };
}, { TEXT, IMG_DATA_URI });

await page.waitForFunction(() => {
  const d = document.getElementById('ot-doc');
  return d && d.ppm && d.editManager != null;
}, { timeout: 30_000 });
await page.evaluate(() => {
  const docEl = document.getElementById('ot-doc');
  docEl.editManager.setScale(0.45);
  docEl.editManager.layoutEditMode = { type: 'move' };
});
await page.waitForTimeout(400);

// 사전: 같은-페이지 sibling 오버랩 — T의 overlayEngines에 이미지 프레임이 존재.
const pre = await page.evaluate(() => {
  const tf = document.getElementById('ot-doc').querySelector('x-layout-frame#ot-text-frame x-layout-text-frame');
  return { names: (tf.engine?.data?.overlayEngines ?? []).map((o) => o.constructor.name) };
});
check('사전: 같은-페이지 오버랩 (이미지 프레임이 sibling overlay로 주입)',
  pre.names.length > 0,
  `names=${JSON.stringify(pre.names)}`);

// T의 grab 지점(중앙, 이미지가 안 덮는 영역) + 페이지 폭 확보.
const grab = await page.evaluate(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const docEl = document.getElementById('ot-doc');
  const em = docEl.editManager;
  const frame = docEl.querySelector('x-layout-frame#ot-text-frame');
  em.selectLayout(frame);
  await sleep(200);
  const r = frame.getBoundingClientRect();
  const p1 = docEl.querySelector('x-layout-page#ot-p1').getBoundingClientRect();
  const p2 = docEl.querySelector('x-layout-page#ot-p2').getBoundingClientRect();
  return {
    x: r.left + 12, // 좌측 0단 내부 (이미지는 1단만 덮음)
    y: (r.top + r.bottom) / 2,
    ppm: (p2.left - p1.left) / 190,
  };
});
check('grab 지점 확보', grab.x !== null && grab.ppm > 0, `x=${grab.x.toFixed(0)} ppm=${grab.ppm.toFixed(2)}`);

// 좌향 드래그: T를 왼쪽으로 15mm 이동 → 좌단이 p1 영역 진입(걸침 전환)하면서
// 우단이 p2:2(I의 위치)를 계속 덮어 사전 sibling 오버랩이 foreign 오버랩으로 전환된다.
const dxPx = 15 * grab.ppm;
await page.mouse.move(grab.x, grab.y);
await page.mouse.down();
await page.mouse.move(grab.x - Math.round(7 * grab.ppm), grab.y, { steps: 3 });
await page.mouse.move(grab.x - dxPx, grab.y, { steps: 4 });
await page.waitForTimeout(200);

// 드래그 중(마우스업 전) 상태 스냅샷.
  const mid = await page.evaluate(() => {
    const docEl = document.getElementById('ot-doc');
    const frame = docEl.querySelector('x-layout-frame#ot-text-frame');
    const tf = frame.querySelector('x-layout-text-frame');
    const imgFrame = docEl.querySelector('x-layout-frame#ot-img-frame');
    const span = frame.engine?.crossPageSpan ?? null;
    const names = (tf.engine?.data?.overlayEngines ?? []).map((o) => o.constructor.name);
    const tAbs = frame.engine?.absRect ?? null;
    const tAabb = frame.engine?.rotatedAabbOf?.() ?? null;
    const iAbs = imgFrame?.engine?.absRect ?? null;
    const docEngine = docEl.engine;
    const p1Foreign = docEngine?.pageEngines?.[0]?.foreignOverlays?.map((o) => o?.data?.id ?? o?.constructor?.name) ?? null;
    const p2Foreign = docEngine?.pageEngines?.[1]?.foreignOverlays?.map((o) => o?.data?.id ?? o?.constructor?.name) ?? null;
    return {
      spanAlive: !!span,
      ownerPageIndex: span?.ownerPageIndex ?? null,
      totalColumns: span?.totalColumns ?? null,
      names,
      tAbs,
      tAabb,
      iAbs,
      p1Foreign,
      p2Foreign,
    };
  });
check('드래그 중: 걸침 프리뷰 활성 (소유 면 p1 전환)',
  mid.spanAlive === true && mid.ownerPageIndex === 0,
  `alive=${mid.spanAlive} owner=${mid.ownerPageIndex} total=${mid.totalColumns} tAbs=${JSON.stringify(mid.tAbs)} iAbs=${JSON.stringify(mid.iAbs)} p1Foreign=${JSON.stringify(mid.p1Foreign)} p2Foreign=${JSON.stringify(mid.p2Foreign)}`);

// 핵심 단언: 드래그 중 p2 이미지(I)가 foreign overlay로 주입되어야 한다.
check('드래그 중: 타 면 이미지 foreign overlay 주입 (제스처 중 오버랩 회피)',
  mid.names.includes('TransientOverlay'),
  `names=${JSON.stringify(mid.names)}`);

await page.mouse.up();
await page.waitForTimeout(400);

// 커밋 후 대조.
const post = await page.evaluate(() => {
  const tf = document.getElementById('ot-doc').querySelector('x-layout-frame#ot-text-frame x-layout-text-frame');
  return { names: (tf.engine?.data?.overlayEngines ?? []).map((o) => o.constructor.name) };
});
check('커밋 후: 타 면 이미지 foreign overlay 주입 (기존 정상 동작 대조)',
  post.names.includes('TransientOverlay'),
  `names=${JSON.stringify(post.names)}`);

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
