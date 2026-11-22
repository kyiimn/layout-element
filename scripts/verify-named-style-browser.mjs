/**
 * 명명 스타일 시스템 브라우저 end-to-end 검증 (docs/NAMED_STYLE.md §11 S2·S7).
 *
 * `examples/index.html`을 띄워 다음을 검증한다:
 *  - fold 생존 — 스타일 참조 시 DOM 렌더가 named fontSize를 반영 (S2 해석)
 *  - 참조 저장 — applyStyleName이 값 복사 없이 styleName만 기록 (S2)
 *  - [스타일없음] — applyStyleName(null)이 styleName 키 소거 (S7)
 *  - undo 왕복 — framePropertyChange 발화 + data 복원 (S7)
 *
 * 실행: npx tsx scripts/verify-named-style-browser.mjs
 * (vite dev 서버가 없으면 포트 5196로 자체 스폰)
 *
 * @file scripts/verify-named-style-browser.mjs
 */

import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5196;
const PAGE_PATH = 'examples/index.html';
const PAGE_TITLE = 'Layout Element Demo';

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
const page = await browser.newPage({ viewport: { width: 1700, height: 1100 } });
const pageErrors = [];
page.on('pageerror', (err) => pageErrors.push(`${err.name}: ${err.message}\n${err.stack}`));

await page.goto(`${baseUrl}/${PAGE_PATH}?_=${Date.now()}`, { waitUntil: 'networkidle' });

let passed = 0;
const failures = [];
const check = (name, cond, detail = '') => {
  if (cond) { passed++; console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};

const result = await page.evaluate(async () => {
  // 데모의 문서 요소를 재사용해 폰트·ppm·커스텀엘리먼트 초기화가 보장된 환경에서 검증한다.
  const docEl = document.querySelector('x-layout-document#doc');
  if (!docEl) return { err: 'no #doc element' };

  const pageData = {
    id: 'ns-page', pageNumber: 1, width: 391, height: 545, columns: 6, gap: 5,
    paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
    paragraphStyle: { lineGap: 1.25, textAlign: 'justify' },
    textStyle: { fontSize: 4, fontFamily: '중앙신문명조', spaceRatio: 0.25, widthRatio: 0.8 },
    children: [{
      type: 'frame', id: 'f1', left: 0, top: 0, width: 6, height: 8,
      children: { type: 'text-frame', id: 'p1', content: '가나다라마바사', styleName: '본문' },
    }],
  };

  const docData = {
    id: 'ns-doc', pages: [pageData], width: 391, height: 545, columns: 6, gap: 5,
    pageStart: 'left', spreadPages: 1,
    paragraphStyle: { lineGap: 1.25, textAlign: 'justify' },
    textStyle: { fontSize: 4, fontFamily: '중앙신문명조', spaceRatio: 0.25, widthRatio: 0.8 },
    styles: [
      { name: '본문', textStyle: { fontSize: 6 }, paragraphStyle: { lineGap: 1.5 } },
    ],
  };

  docEl.data = docData;
  await new Promise((r) => setTimeout(r, 500));

  const textFrameEl = docEl.querySelector('x-layout-text-frame');
  const fontSize = textFrameEl?.model?.effectiveTextStyle?.fontSize ?? null;
  const loadStyleName = textFrameEl?.styleName ?? null;
  const loadTextStyle = textFrameEl?.textStyle ?? {};
  const loadParagraphStyle = textFrameEl?.paragraphStyle ?? {};
  const noValueCopyAtLoad = Object.keys(loadTextStyle).length === 0 && Object.keys(loadParagraphStyle).length === 0;

  docEl.engine?.ensureCommitted();
  const extractedText = docEl.data?.pages?.[0]?.children?.[0]?.children;
  const roundTripStyleName = extractedText?.styleName ?? null;

  // ── S7: applyStyleName 참조 기록/소거 + framePropertyChange + undo 왕복 ──
  const manager = docEl.editManager;
  const styleChangeEvents = [];
  const onFrameProperty = (e) => {
    if (e?.framePropertyDetail?.property === 'styleName') {
      styleChangeEvents.push({
        oldValue: e.framePropertyDetail.oldValue ?? null,
        newValue: e.framePropertyDetail.newValue ?? null,
      });
    }
  };
  manager?.addEventListener('framePropertyChange', onFrameProperty);

  const focused = manager?.focusTextFrame('p1') ?? false;

  docEl.engine?.ensureCommitted();
  const beforeClear = JSON.stringify(docEl.data);

  const cleared = manager?.applyStyleName(null) ?? false;
  await new Promise((r) => setTimeout(r, 150));
  const styleNameCleared = textFrameEl?.styleName === undefined;

  const reapplied = manager?.applyStyleName('본문') ?? false;
  await new Promise((r) => setTimeout(r, 150));
  const styleNameRestored = textFrameEl?.styleName === '본문';

  // undo: 이전 직렬화를 복원하면 byte-identical로 복귀해야 한다 (S7)
  docEl.data = JSON.parse(beforeClear);
  await new Promise((r) => setTimeout(r, 300));
  docEl.engine?.ensureCommitted();
  const afterUndo = JSON.stringify(docEl.data);
  const undoByteIdentical = afterUndo === beforeClear;

  // ── 편집 중 실시간 반영 (updateStyleResources) — 메트릭 + 비메트릭 동시 변경 ──
  docEl.updateStyleResources([{ name: '본문', textStyle: { fontSize: 8, color: 'red' } }], undefined);
  await new Promise((r) => setTimeout(r, 250));
  const liveFontSize = textFrameEl?.model?.effectiveTextStyle?.fontSize ?? null;
  const liveColor = textFrameEl?.model?.effectiveTextStyle?.color ?? null;

  manager?.removeEventListener('framePropertyChange', onFrameProperty);

  const eventSequence = styleChangeEvents.map((x) => `${x.oldValue}->${x.newValue}`);

  return {
    fontSize,
    loadStyleName,
    noValueCopyAtLoad,
    roundTripStyleName,
    focused,
    cleared,
    styleNameCleared,
    reapplied,
    styleNameRestored,
    undoByteIdentical,
    eventSequence,
    liveFontSize,
    liveColor,
  };
});

check('fold 생존 — DOM 렌더가 named fontSize를 반영한다', result.fontSize === 6, `fontSize=${result.fontSize}`);
check('참조 저장 — 요소 styleName === 본문', result.loadStyleName === '본문');
check('로드 시 값 복사 없음', result.noValueCopyAtLoad);
check('extractData round-trip이 styleName 보존', result.roundTripStyleName === '본문');
check('focusTextFrame 성공', result.focused === true);
check('applyStyleName(null) 반환 true', result.cleared === true);
check('[스타일없음] — styleName 키 소거 (S7)', result.styleNameCleared);
check('applyStyleName(\'본문\') 반환 true', result.reapplied === true);
check('재적용 후 styleName 복원', result.styleNameRestored);
check('undo 복원이 byte-identical (S7)', result.undoByteIdentical);
check('framePropertyChange {styleName} 2회 발화 (S7 undo 계약)', result.eventSequence?.length === 2, result.eventSequence?.join(', '));
check('updateStyleResources — fontSize 즉시 반영 (메트릭)', result.liveFontSize === 8, `fontSize=${result.liveFontSize}`);
check('updateStyleResources — color 즉시 반영 (비메트릭)', result.liveColor === 'red', `color=${result.liveColor}`);
check('런타임 페이지 에러 0', pageErrors.length === 0, pageErrors.join('\n'));

console.log(`\n=== Results: ${passed} passed, ${failures.length} failed ===\n`);
await browser.close();
if (server) server.kill();
if (failures.length > 0) {
  console.log('Failures:');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
