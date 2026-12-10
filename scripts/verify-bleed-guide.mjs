/**
 * bleed 가이드·containment·페이지 위치 불변 브라우저 검증 (docs/ENGINE.md §18).
 *
 * `examples/bleed-verify.html`을 띄워 다음을 검증한다:
 *  - T2 위치 불변 — bleed 도입 전후 페이지 루트 rect 동일
 *  - §4.2 containment 완화 — bleed 0이면 `layout paint style`, bleed > 0이면 `style`
 *  - §4.3 가이드 — bleed > 0 + 안내선 on일 때만 `[data-bleed-trim]` 존재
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
import { launchBrowser } from './browser-launch.mjs';
import { normalizeDocumentData } from '../src/engine/document-normalize.ts';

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

const browser = await launchBrowser();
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
    const guide = pageEl.shadowRoot.querySelector('[data-bleed-trim]');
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

  // bleed 0 재주입 → containment "layout paint style", 가이드 없음, 크기 불변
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
  // bleed는 페이지 위치를 밀지만(문서 안쪽 padding 효과) trim 크기는 불변이다(T2).
  check('bleed 0 → 페이지 크기 불변', s3.w === baselineRect.w && s3.h === baselineRect.h);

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

  // bleed 점선(재단)은 스프레드(종이) 단위, trim 실선·면별 bleed 박스는 면 단위(§18.4).
  const bindState = () => page.evaluate(() => {
    const docEl = document.getElementById('bind-doc');
    const pages = [...docEl.querySelectorAll('x-layout-page')];
    const readBorders = (el, selector) => {
      const target = el.shadowRoot.querySelector(selector);
      if (!target) return null;
      const cs = getComputedStyle(target);
      return { top: cs.borderTopStyle, right: cs.borderRightStyle, bottom: cs.borderBottomStyle, left: cs.borderLeftStyle };
    };
    const container = docEl.shadowRoot.querySelector('[data-spread-backdrops]');
    const backdrop = container?.firstElementChild;
    const bcs = backdrop ? getComputedStyle(backdrop) : null;
    return {
      p1: readBorders(pages[0], '[data-bleed-trim]'),
      p2: readBorders(pages[1], '[data-bleed-trim]'),
      p1Box: readBorders(pages[0], '[data-bleed-box]'),
      p2Box: readBorders(pages[1], '[data-bleed-box]'),
      backdrop: { top: bcs?.borderTopStyle, right: bcs?.borderRightStyle, bottom: bcs?.borderBottomStyle, left: bcs?.borderLeftStyle },
    };
  });
  const bind = await bindState();
  check('pages 모드 스프레드 bleed 점선 4면 — top', bind.backdrop.top === 'dashed');
  check('pages 모드 스프레드 bleed 점선 4면 — right', bind.backdrop.right === 'dashed');
  check('pages 모드 스프레드 bleed 점선 4면 — bottom', bind.backdrop.bottom === 'dashed');
  check('pages 모드 스프레드 bleed 점선 4면 — left', bind.backdrop.left === 'dashed');
  check('pages 모드 면 trim 실선 4면 — p1', bind.p1.top === 'solid' && bind.p1.right === 'solid' && bind.p1.bottom === 'solid' && bind.p1.left === 'solid');
  check('pages 모드 면 trim 실선 4면 — p2', bind.p2.top === 'solid' && bind.p2.right === 'solid' && bind.p2.bottom === 'solid' && bind.p2.left === 'solid');
  check('pages 모드 면 bleed 박스 실선 4면 — p1', bind.p1Box?.top === 'solid' && bind.p1Box?.right === 'solid' && bind.p1Box?.bottom === 'solid' && bind.p1Box?.left === 'solid');
  check('pages 모드 면 bleed 박스 실선 4면 — p2', bind.p2Box?.top === 'solid' && bind.p2Box?.right === 'solid' && bind.p2Box?.bottom === 'solid' && bind.p2Box?.left === 'solid');

  // pages(면 단위) 모드: 면 사이에 bleed 영역 간격(2×bleed)을 띄운다.
  const gapState = () => page.evaluate(() => {
    const pages = [...document.getElementById('bind-doc').querySelectorAll('x-layout-page')];
    const p1r = pages[0].getBoundingClientRect();
    const p2r = pages[1].getBoundingClientRect();
    const ppm = pages[0].ppm;
    return { gapMm: (p2r.left - p1r.right) / ppm, mode: document.getElementById('bind-doc').data.outputMode ?? 'pages' };
  });
  const gapPages = await gapState();
  check('pages 모드 간격 = 2×bleed (6mm)', Math.abs(gapPages.gapMm - 6) < 0.3);

  // spreads(통짜) 모드로 전환 → 간격 0 (접힘 인접).
  await page.evaluate(() => {
    const docEl = document.getElementById('bind-doc');
    docEl.data = { ...docEl.data, outputMode: 'spreads' };
  });
  await page.waitForTimeout(80);
  const gapSpreads = await gapState();
  check('spreads 모드 간격 = 0 (인접)', Math.abs(gapSpreads.gapMm) < 0.3);

  // spreads 모드는 접힘이므로 면 trim 실선을 접힘 변에서 제외한다(§18.2).
  // 스프레드 bleed 점선(바깥 4면)은 그대로 유지된다.
  const bindSpreads = await bindState();
  check('spreads 모드 면 trim — 접힘(우) 변 없음', bindSpreads.p1.right === 'none');
  check('spreads 모드 면 trim — 접힘(좌) 변 없음', bindSpreads.p2.left === 'none');
  check('spreads 모드 면 trim — 바깥 변 실선', bindSpreads.p1.left === 'solid' && bindSpreads.p2.right === 'solid');
  check('spreads 모드 면 bleed 박스 — 접힘(우) 변 없음', bindSpreads.p1Box?.right === 'none');
  check('spreads 모드 면 bleed 박스 — 접힘(좌) 변 없음', bindSpreads.p2Box?.left === 'none');
  check('spreads 모드 면 bleed 박스 — 바깥 변 실선', bindSpreads.p1Box?.left === 'solid' && bindSpreads.p2Box?.right === 'solid');
  check('spreads 모드 스프레드 bleed 점선 4면', bindSpreads.backdrop.top === 'dashed' && bindSpreads.backdrop.right === 'dashed' && bindSpreads.backdrop.bottom === 'dashed' && bindSpreads.backdrop.left === 'dashed');

  // pages로 원복 — 이후 체크 영향 방지.
  await page.evaluate(() => {
    const docEl = document.getElementById('bind-doc');
    docEl.data = { ...docEl.data, outputMode: 'pages' };
  });
  await page.waitForTimeout(80);

  // InDesign식 — :host 흰 배경 복원 + 종이 레이어 없음 + 내부 bleed 콘텐츠 은폐.
  await page.evaluate(() => document.getElementById('gutter-frame').scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(50);
  const innerState = () => page.evaluate(() => {
    const pages = [...document.getElementById('bind-doc').querySelectorAll('x-layout-page')];
    const p1 = pages[0];
    const paper = p1.shadowRoot.querySelector('[data-page-paper]');
    const p1Rect = p1.getBoundingClientRect();
    const ppm = p1.ppm;
    // 거터 지점: p1 로컬 201mm(내부 bleed 영역, p2 trim과 겹침), y 10mm.
    const gx = p1Rect.left + 201 * ppm;
    const gy = p1Rect.top + 10 * ppm;
    const hit = document.elementFromPoint(gx, gy);
    return {
      hostBg: getComputedStyle(p1).backgroundColor,
      paperPresent: paper !== null,
      gutterHitId: hit ? (hit.closest?.('x-layout-frame')?.id ?? null) : null,
    };
  });
  const inner = await innerState();
  check(':host 흰 배경 복원', inner.hostBg === 'rgb(255, 255, 255)');
  check('종이 레이어 없음', inner.paperPresent === false);
  // 내부 bleed 가이드는 그리지 않지만, 프레임 콘텐츠가 거터에 걸치면 인접 면 흰
  // 배경 위에 그대로 보인다(InDesign 동작 — "bleed between" 미표시는 가이드 기준).
  check('내부 bleed 콘텐츠는 인접 면 흰 배경 위에 보임 (InDesign)', inner.gutterHitId === 'gutter-frame');
} finally {
  await browser.close();
  if (server) server.kill();
}

console.log(`\n=== Results: ${checks - failures.length} passed, ${failures.length} failed ===`);
if (failures.length > 0) {
  console.log('Failed checks:', failures.join(' | '));
  process.exit(1);
}
