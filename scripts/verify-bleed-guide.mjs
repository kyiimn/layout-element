/**
 * bleed 가이드·containment·페이지 위치 불변 브라우저 검증 (docs/bleed-and-spread-output.md §8).
 *
 * `examples/bleed-verify.html`을 띄워 다음을 검증한다:
 *  - T2 위치 불변 — bleed 도입 전후 페이지 루트 rect 동일
 *  - §4.2 containment 완화 — bleed 0이면 `layout paint style`, bleed > 0이면 `style`
 *  - §4.3 가이드 — bleed > 0 + 안내선 on일 때만 `[data-bleed-guide]` 존재
 *  - §4.3/§4.4 토글 — off면 가이드만 숨고 containment(`style`)는 유지 (T3)
 *
 * 실행: npx tsx scripts/verify-bleed-guide.mjs
 * (vite dev 서버가 없으면 포트 5198로 자체 스폰)
 *
 * @file scripts/verify-bleed-guide.mjs
 */

import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { normalizeDocumentData } from '../src/types/layout/document.type.ts';

// ── M-3-1 단위 검증 (Node, 브라우저 불필요) ────────────────────────────────
// normalizeDocumentData의 페이지 bleed 정규화가 omit-when-zero를 보장하는지
// (0·음수 키 실제 소거, 양수 보존) 검증한다.
{
  const norm = normalizeDocumentData({
    width: 190, height: 260, columns: 6, gap: 3,
    paragraphStyle: {}, textStyle: {},
    pages: [
      { width: 190, height: 260, columns: 6, gap: 3, paragraphStyle: {}, textStyle: {}, bleedTop: 0, bleedLeft: -1, children: [] },
      { width: 190, height: 260, columns: 6, gap: 3, paragraphStyle: {}, textStyle: {}, bleedTop: 3, children: [] },
    ],
  });
  const unitChecks = [
    ['bleedTop 0 → 키 방출 없음', !('bleedTop' in norm.pages[0])],
    ['bleedLeft -1 → 키 방출 없음', !('bleedLeft' in norm.pages[0])],
    ['bleedBottom/Right 미지정 → 키 미생성', !('bleedBottom' in norm.pages[0]) && !('bleedRight' in norm.pages[0])],
    ['bleedTop 3 → 보존', norm.pages[1].bleedTop === 3],
  ];
  let failed = false;
  for (const [name, ok] of unitChecks) {
    console.log(`  ${ok ? '✓' : '✗'} M-3-1 ${name}`);
    if (!ok) failed = true;
  }
  if (failed) {
    console.error('M-3-1 normalizeDocumentData bleed 정규화 실패');
    process.exit(1);
  }
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5198;
const PAGE_PATH = 'examples/bleed-verify.html';
const PAGE_TITLE = 'Bleed Guide Verify';

async function probe(url) {
  try {
    const res = await fetch(`${url}/${PAGE_PATH}`);
    if (!res.ok) return false;
    const html = await res.text();
    return html.includes(`<title>${PAGE_TITLE}</title>`);
  } catch {
    return false;
  }
}

async function waitForServer(url) {
  for (let i = 0; i < 60; i++) {
    if (await probe(url)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

let baseUrl = null;
for (const cand of ['http://localhost:5174', 'http://localhost:5175', 'http://localhost:5173']) {
  if (await probe(cand)) { baseUrl = cand; break; }
}
let server = null;
if (!baseUrl) {
  server = spawn('npx', ['vite', 'dev', '--port', String(BASE_PORT), '--strictPort'], {
    cwd: pkgRoot, stdio: 'pipe', shell: true,
  });
  const spawnedUrl = `http://localhost:${BASE_PORT}`;
  if (await waitForServer(spawnedUrl)) baseUrl = spawnedUrl;
  else { server.kill(); throw new Error(`vite dev server not ready on ${spawnedUrl}`); }
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
const failures = [];
let checks = 0;

const check = (name, cond) => {
  checks++;
  if (cond) console.log(`  ✓ ${name}`);
  else { console.log(`  ✗ ${name}`); failures.push(name); }
};

try {
  await page.goto(`${baseUrl}/${PAGE_PATH}`);
  await page.waitForSelector('#ready-flag', { timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('ready-flag').textContent === 'BLEED_VERIFY_READY', null, { timeout: 30000 });

  const state = () => page.evaluate(() => {
    const pageEl = document.getElementById('doc').querySelector('x-layout-page');
    const root = pageEl.shadowRoot.querySelector('div');
    const guide = pageEl.shadowRoot.querySelector('[data-bleed-guide]');
    const rect = pageEl.getBoundingClientRect();
    return {
      contain: getComputedStyle(root).contain,
      guidePresent: guide !== null,
      guideVisible: guide !== null && getComputedStyle(guide).display !== 'none',
      x: rect.x, y: rect.y, w: rect.width, h: rect.height,
      bleedGuideVisible: pageEl.bleedGuideVisible,
    };
  });

  // 초기: bleed 3mm, 안내선 off(기본) → containment style, 가이드 없음
  const s0 = await state();
  const baselineRect = { x: s0.x, y: s0.y, w: s0.w, h: s0.h };
  check('bleed>0 → containment "style"', s0.contain === 'style');
  check('안내선 off 기본 → 가이드 없음', s0.guidePresent === false);
  check('bleedGuideVisible 기본 false', s0.bleedGuideVisible === false);

  // 안내선 on → 가이드 표시, containment 유지
  await page.evaluate(() => {
    const docEl = document.getElementById('doc');
    docEl.bleedGuideVisible = true;
  });
  const s1 = await state();
  check('안내선 on → 가이드 표시', s1.guidePresent === true && s1.guideVisible === true);
  check('안내선 on → containment 유지 "style"', s1.contain === 'style');
  check('가이드 on → 페이지 위치 불변', s1.x === baselineRect.x && s1.y === baselineRect.y && s1.w === baselineRect.w && s1.h === baselineRect.h);

  // 안내선 off → 가이드 숨김, containment 유지 (T3 콘텐츠 표시 유지)
  await page.evaluate(() => {
    const docEl = document.getElementById('doc');
    docEl.bleedGuideVisible = false;
  });
  const s2 = await state();
  check('안내선 off → 가이드 숨김', s2.guidePresent === false);
  check('안내선 off → containment 유지 "style" (콘텐츠 표시)', s2.contain === 'style');

  // bleed 0 재주입 → containment "layout paint style", 가이드 없음, 위치 불변
  await page.evaluate(() => {
    const docEl = document.getElementById('doc');
    const d = docEl.data;
    const pageData = { ...d.pages[0], bleedTop: 0, bleedRight: 0, bleedBottom: 0, bleedLeft: 0 };
    docEl.data = { ...d, pages: [pageData] };
  });
  await page.waitForTimeout(50);
  const s3 = await state();
  // 브라우저는 `contain: 'layout paint style'`을 계산값 'content'로 정규화한다.
  check('bleed 0 → paint containment 복원', s3.contain !== 'style');
  check('bleed 0 → 가이드 없음', s3.guidePresent === false);
  check('bleed 0 → 페이지 위치 불변', s3.x === baselineRect.x && s3.y === baselineRect.y && s3.w === baselineRect.w && s3.h === baselineRect.h);

  // S11 — 문서 round-trip: outputMode·문서 bleed 보존 (C-1 회귀 방지).
  const roundtrip = await page.evaluate(() => {
    const docEl = document.getElementById('doc');
    const d0 = docEl.data;
    const hasMode0 = 'outputMode' in d0;
    const hasDocBleed0 = 'bleedTop' in d0;
    // pages → spreads 전환 + 문서 bleed 주입 + 페이지 bleed 3mm 재주입
    docEl.data = {
      ...d0,
      outputMode: 'spreads',
      bleedTop: 4,
      bleedLeft: 4,
      pages: [{ ...d0.pages[0], bleedTop: 3, bleedRight: 3, bleedBottom: 3, bleedLeft: 3 }],
    };
    const d1 = docEl.data;
    // 명시 'pages'도 보존 (기본값과 달라도 사용자 설정값)
    docEl.data = { ...d0, outputMode: 'pages' };
    const d2 = docEl.data;
    return {
      hasMode0,
      hasDocBleed0,
      modeAfterSpreads: d1.outputMode,
      docBleedAfter: d1.bleedTop,
      pageBleedAfter: d1.pages[0].bleedTop,
      modeAfterPages: d2.outputMode,
    };
  });
  check('S11 — outputMode 미지정 시 키 방출 없음', roundtrip.hasMode0 === false);
  check('S11 — 문서 bleed 미지정 시 키 방출 없음', roundtrip.hasDocBleed0 === false);
  check('S11 — pages→spreads 후 outputMode 보존', roundtrip.modeAfterSpreads === 'spreads');
  check('S11 — 문서 bleed round-trip 보존', roundtrip.docBleedAfter === 4);
  check('S11 — 페이지 bleed round-trip 보존', roundtrip.pageBleedAfter === 3);
  check('S11 — 명시 pages 보존', roundtrip.modeAfterPages === 'pages');

  // 제본(무선) 2면 스프레드 — 인접 변은 이중선(제본), 바깥 변은 점선(재단).
  const bindState = () => page.evaluate(() => {
    const docEl = document.getElementById('bind-doc');
    const pages = [...docEl.querySelectorAll('x-layout-page')];
    const read = (el) => {
      const guide = el.shadowRoot.querySelector('[data-bleed-guide]');
      const cs = getComputedStyle(guide);
      return { left: cs.borderLeftStyle, right: cs.borderRightStyle };
    };
    return { p1: read(pages[0]), p2: read(pages[1]) };
  });
  const bind = await bindState();
  check('제본 인접(우) 변 이중선 — p1 우측 double', bind.p1.right === 'double');
  check('재단 바깥(좌) 변 점선 — p1 좌측 dashed', bind.p1.left === 'dashed');
  check('제본 인접(좌) 변 이중선 — p2 좌측 double', bind.p2.left === 'double');
  check('재단 바깥(우) 변 점선 — p2 우측 dashed', bind.p2.right === 'dashed');
} finally {
  await browser.close();
  if (server) server.kill();
}

console.log(`\n=== Results: ${checks - failures.length} passed, ${failures.length} failed ===`);
if (failures.length > 0) {
  console.log('Failed checks:', failures.join(' | '));
  process.exit(1);
}
