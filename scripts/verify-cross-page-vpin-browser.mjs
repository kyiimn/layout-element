/**
 * C3 — 가상화 소유 면 pin(§8.4) resolver 배선 검증.
 *
 * 걸친 면이 마운트 대상일 때 소유 면을 함께 유지하는 resolver가
 * `setMountManager`로 주입되어 올바른 owner id를 반환하는지 확인한다.
 * (IO 기반 park-skip은 PageMountManager._apply의 pin 조건으로 위임 — 여기서는
 * resolver 매핑과 배선을 단언한다.)
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-vpin-browser.mjs
 * ```
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5228;
const CANDIDATES = ['http://localhost:5175', 'http://localhost:5173'];

async function probe(url) {
  try {
    const r = await fetch(`${url}/examples/bench.html`);
    if (!r.ok) return false;
    return (await r.text()).includes('<title>Layout Element Benchmark</title>');
  } catch { return false; }
}
let baseUrl = null; let server = null;
for (const c of CANDIDATES) if (await probe(c)) { baseUrl = c; break; }
if (!baseUrl) {
  server = spawn('npx', ['vite', 'dev', '--port', String(BASE_PORT), '--strictPort'], { cwd: pkgRoot, stdio: 'ignore' });
  baseUrl = `http://localhost:${BASE_PORT}`;
  for (let i = 0; i < 60; i++) { if (await probe(baseUrl)) break; await new Promise(r => setTimeout(r, 500)); }
}

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

function mkPage(pageNumber, children = []) {
  return { id: `vp${pageNumber}`, pageNumber, width: 190, height: 200, columns: 6, gap: 3,
    paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
    paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 }, children };
}

try {
  const browser = await launchBrowser();
  const page = await browser.newPage();
  page.on('pageerror', e => console.error('[pageerror]', e.message));
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(`${baseUrl}/examples/bench.html?_=${Date.now()}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30000 });

  const result = await page.evaluate(async ({ pages }) => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const { PageMountManager } = await import('/src/utils/page-mount-manager.ts');
    document.querySelectorAll('x-layout-document').forEach(e => e.remove());
    const docEl = document.createElement('x-layout-document');
    document.body.appendChild(docEl);
    docEl.crossPageSpan = true;
    docEl.data = {
      id: 'vp-doc', width: 190, height: 200, columns: 6, gap: 3, spreadPages: 2, slotMode: 'positional',
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 }, pages,
    };
    await docEl.render();
    await sleep(400);

    const mgr = new PageMountManager({ page: docEl, window: 0 });
    docEl.setMountManager(mgr);
    const resolver = mgr._crossPageOwnersResolver;
    const span = docEl.engine.pageEngines[1].crossPageInbound.length; // vp2 target
    return {
      wired: docEl.mountManager === mgr && typeof resolver === 'function',
      ownerForTarget: resolver ? resolver(['vp2']) : null,
      ownerForOwner: resolver ? resolver(['vp1']) : null,
      ownerForEmpty: resolver ? resolver([]) : null,
      spanResolved: [...docEl.querySelectorAll('x-layout-frame')].some(f => f.engine?.crossPageSpan),
    };
  }, { pages: [mkPage(1, [{
    type: 'frame', id: 'vp-span', left: 0, top: 0, width: 6, height: 20,
    crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
    children: { type: 'text-frame', id: 'vp-span-text', content: '가나다라마바사아자차카타파하'.repeat(4) },
  }]), mkPage(2, [])] });

  check('setMountManager 배선', result.wired === true);
  check('스팬 해석됨', result.spanResolved === true);
  check('타깃 면 마운트 → 소유 면 pin', JSON.stringify(result.ownerForTarget) === JSON.stringify(['vp1']), JSON.stringify(result.ownerForTarget));
  check('소유 면만 마운트 → pin 없음', JSON.stringify(result.ownerForOwner) === JSON.stringify([]), JSON.stringify(result.ownerForOwner));
  check('빈 입력 → pin 없음', JSON.stringify(result.ownerForEmpty) === JSON.stringify([]));

  await browser.close();
} finally {
  if (server) server.kill();
}

console.log('');
if (failures.length > 0) { console.log(`FAILURES: ${failures.join(', ')}`); console.log(`=== ${failures.length} failed ===`); process.exit(1); }
console.log('=== ALL PASS ===');
