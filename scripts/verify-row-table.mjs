/**
 * 행 테이블 ↔ DOM `_layoutPageOrder` 배치 일치 검증 (CROSS_PAGE_FRAME.md §5.1, D-22).
 *
 * `buildRowTable`의 `leftMm`/`row` 예측을 실제 문서 DOM의 페이지 배치와 비교한다.
 * 드리프트가 발견되면 `_layoutPageOrder`가 이 표를 소비하도록 리팩터링해야 한다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-row-table.mjs
 * ```
 */
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRowTable } from '../src/engine/cross-page-geometry.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5218;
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

function pageData(pageNumber, width = 190) {
  return {
    id: `p${pageNumber}`,
    pageNumber,
    width,
    height: 100,
    columns: 2,
    gap: 2,
    paddingTop: 5,
    paddingRight: 5,
    paddingBottom: 5,
    paddingLeft: 5,
    paragraphStyle: { lineGap: 1.2 },
    textStyle: { fontSize: 4 },
    children: [],
  };
}

async function scenario(page, docWidth, spread, pageStart) {
  const pages = [pageData(1), pageData(2), pageData(3), pageData(4)];
  const table = buildRowTable(
    { width: docWidth, height: 100, spread, pageStart, paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 } },
    pages,
  );
  const expected = [...table.values()].map(e => ({
    id: e.pageData.id,
    pageNumber: e.pageNumber,
    row: e.row,
    pos: e.pos,
    leftMm: e.leftMm,
  }));
  const dom = await page.evaluate(async ({ pages, docWidth, spread, pageStart }) => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const docEl = document.createElement('x-layout-document');
    document.body.appendChild(docEl);
    docEl.data = {
      id: `rowdoc-${spread}-${pageStart}`,
      width: docWidth,
      height: 100,
      columns: 2,
      gap: 2,
      spreadPages: spread,
      pageStart,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontSize: 4 },
      pages,
    };
    await docEl.render();
    await sleep(250);
    const out = [];
    for (const el of docEl.querySelectorAll('x-layout-page')) {
      out.push({
        id: el.id,
        left: parseFloat(el.style.left),
        top: parseFloat(el.style.top),
      });
    }
    docEl.remove();
    return out;
  }, { pages, docWidth, spread, pageStart });
  return { expected, dom };
}

try {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('pageerror', err => console.error('[pageerror]', err.message));
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`${baseUrl}/examples/bench.html?_=${Date.now()}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30_000 });

  for (const [spread, pageStart] of [[2, 'left'], [2, 'right'], [1, 'left'], [4, 'left']]) {
    const { expected, dom } = await scenario(page, 190, spread, pageStart);
    const domById = new Map(dom.map(d => [d.id, d]));
    const label = `spread=${spread} pageStart=${pageStart}`;
    for (const exp of expected) {
      const actual = domById.get(exp.id);
      check(`${label} · ${exp.id} leftMm`, !!actual && Math.abs(actual.left - exp.leftMm) <= 1e-3, `dom=${actual?.left} table=${exp.leftMm}`);
    }
    const rows = new Map();
    for (const exp of expected) {
      const actual = domById.get(exp.id);
      if (!actual) continue;
      const list = rows.get(exp.row) ?? [];
      list.push(actual.top);
      rows.set(exp.row, list);
    }
    let aligned = true;
    for (const tops of rows.values()) {
      aligned = aligned && tops.every(t => Math.abs(t - tops[0]) <= 1e-3);
    }
    check(`${label} · A7 행 내 상단 정렬`, aligned, JSON.stringify([...rows.entries()]));
    const rowKeys = [...rows.keys()].sort((a, b) => a - b);
    let monotonic = true;
    for (let i = 1; i < rowKeys.length; i++) {
      const prev = Math.max(...rows.get(rowKeys[i - 1]));
      const cur = Math.min(...rows.get(rowKeys[i]));
      if (!(cur > prev)) monotonic = false;
    }
    check(`${label} · 행 순서 단조`, rowKeys.length < 2 || monotonic);
  }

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
