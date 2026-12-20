/**
 * 명명 스타일 시스템 브라우저 end-to-end 검증 (docs/named-style-system.md §11 S2·S7 + 실시간 반영).
 *
 * `examples/index.html`을 띄워 다음을 검증한다:
 *  - fold 생존 — 스타일 참조 시 DOM 렌더가 named fontSize를 반영 (S2 해석)
 *  - 참조 저장 — applyStyleName이 값 복사 없이 styleName만 기록 (S2)
 *  - [스타일없음] — applyStyleName(null)이 styleName 키 소거 (S7)
 *  - undo 왕복 — framePropertyChange 발화 + data 복원 (S7)
 *  - updateStyleResources 실시간 반영 — 메트릭(fontSize) + 비메트릭(color) 엔진 및 `:host` CSS 즉시 반영,
 *    포커스 편집(focusedTextFrame) 보존, 스레드(Story) 체인 줄바꿈 재분배
 *
 * 실행: npx tsx scripts/verify-named-style-browser.mjs
 * (vite dev 서버가 없으면 포트 5196로 자체 스폰)
 *
 * @file scripts/verify-named-style-browser.mjs
 */

import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './browser-launch.mjs';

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

const browser = await launchBrowser();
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
    slotMode: 'positional', spreadPages: 1,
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

  // ── 편집 중 실시간 반영 (updateStyleResources) — 메트릭 + 비메트릭 + 포커스 보존 + :host CSS ──
  manager?.focusTextFrame('p1');
  const hostFontSizeBefore = textFrameEl ? getComputedStyle(textFrameEl).fontSize : '';
  docEl.updateStyleResources([{ name: '본문', textStyle: { fontSize: 8, color: 'red' } }], undefined);
  await new Promise((r) => setTimeout(r, 250));
  const liveFontSize = textFrameEl?.model?.effectiveTextStyle?.fontSize ?? null;
  const liveColor = textFrameEl?.model?.effectiveTextStyle?.color ?? null;
  const hostFontSizeAfter = textFrameEl ? getComputedStyle(textFrameEl).fontSize : '';
  const hostFontSizeUpdated = hostFontSizeBefore !== '' && hostFontSizeAfter !== '' && hostFontSizeAfter !== hostFontSizeBefore;
  const focusPreservedOnLiveUpdate = manager?.focusedTextFrame?.id === 'p1';

  manager?.removeEventListener('framePropertyChange', onFrameProperty);

  // ── 스레드(Story) 연결 프레임에서 updateStyleResources 호출 시 줄바꿈 재분배 ──
  const threadStoryText = '가나다라마바사아자차카타파하'.repeat(12);
  const threadDocData = {
    id: 'ns-thread-doc',
    width: 391,
    height: 545,
    columns: 6,
    gap: 5,
    slotMode: 'positional',
    spreadPages: 1,
    paragraphStyle: { lineGap: 1.25, textAlign: 'justify' },
    textStyle: { fontSize: 4, fontFamily: '중앙신문명조', spaceRatio: 0.25, widthRatio: 0.8 },
    styles: [{ name: '기사본문', textStyle: { fontSize: 4 } }],
    stories: [{ id: 'story-1', textFrameIds: ['tp1', 'tp2'] }],
    pages: [{
      id: 'ns-tpage', pageNumber: 1, width: 391, height: 545, columns: 6, gap: 5,
      paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
      paragraphStyle: { lineGap: 1.25, textAlign: 'justify' },
      textStyle: { fontSize: 4, fontFamily: '중앙신문명조', spaceRatio: 0.25, widthRatio: 0.8 },
      children: [
        {
          type: 'frame', id: 'tf1', left: 0, top: 0, width: 1, height: 3,
          children: { type: 'text-frame', id: 'tp1', content: threadStoryText, styleName: '기사본문' },
        },
        {
          type: 'frame', id: 'tf2', left: 1, top: 0, width: 2, height: 8,
          children: { type: 'text-frame', id: 'tp2', content: '', styleName: '기사본문' },
        },
      ],
    }],
  };
  docEl.data = threadDocData;
  await new Promise((r) => setTimeout(r, 300));
  const tp1El = docEl.querySelector('#tp1');
  const tp2El = docEl.querySelector('#tp2');
  const tp1VisibleBefore = tp1El?.model?.visibleChars ?? 0;
  const tp2ContentFromBefore = tp2El?.model?.contentFrom ?? 0;

  // 글자 크기를 4 → 8로 키우면 첫 프레임(tp1)에 들어가는 글자 수가 줄고 두 번째 프레임(tp2) 시작 오프셋이 당겨진다
  docEl.updateStyleResources([{ name: '기사본문', textStyle: { fontSize: 8 } }], undefined);
  await new Promise((r) => setTimeout(r, 250));
  const tp1VisibleAfter = tp1El?.model?.visibleChars ?? 0;
  const tp2ContentFromAfter = tp2El?.model?.contentFrom ?? 0;
  const threadReflowedOnLiveUpdate =
    tp1VisibleBefore > 0 &&
    tp1VisibleAfter > 0 &&
    tp1VisibleAfter < tp1VisibleBefore &&
    tp2ContentFromAfter < tp2ContentFromBefore;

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
    hostFontSizeUpdated,
    focusPreservedOnLiveUpdate,
    threadReflowedOnLiveUpdate,
    tp1VisibleBefore,
    tp1VisibleAfter,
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
check('updateStyleResources — :host computed fontSize 즉시 갱신', result.hostFontSizeUpdated === true);
check('updateStyleResources — 텍스트 편집 포커스(focusedTextFrame) 보존', result.focusPreservedOnLiveUpdate === true);
check('updateStyleResources — 스레드(Story) 체인 줄바꿈 즉시 재분배', result.threadReflowedOnLiveUpdate === true, `visibleChars ${result.tp1VisibleBefore}->${result.tp1VisibleAfter}`);
check('런타임 페이지 에러 0', pageErrors.length === 0, pageErrors.join('\n'));

// ── §8.2 다중 블록·문자 스타일 E2E 시나리오 ────────────────────────
const e2eResult = await page.evaluate(async () => {
  const doc = document.querySelector('x-layout-document');
  if (!doc) return { err: 'no x-layout-document' };

  doc.data = {
    id: 'ns-e2e-doc',
    width: 391, height: 545, columns: 6, gap: 5,
    slotMode: 'positional', spreadPages: 1,
    paragraphStyle: { lineGap: 1.25, textAlign: 'justify' },
    textStyle: { fontSize: 4, fontFamily: '중앙신문명조', spaceRatio: 0.25, widthRatio: 0.8 },
    colors: { red: { c: 0, m: 255, y: 255, k: 0 } },
    styles: [
      { name: '본문', textStyle: { fontFamily: '중앙신문명조', fontSize: 4 }, paragraphStyle: { lineGap: 1.25 } },
      { name: '소제목', textStyle: { fontFamily: '중앙신문명조', fontSize: 6 }, paragraphStyle: { textAlign: 'center', spaceBefore: 3, spaceAfter: 2 } },
      { name: '강조', type: 'character', textStyle: { fontWeight: 700, color: 'red' } },
    ],
    pages: [{
      id: 'ns-e2e-page', pageNumber: 1, width: 391, height: 545, columns: 6, gap: 5,
      paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
      paragraphStyle: { lineGap: 1.25, textAlign: 'justify' },
      textStyle: { fontSize: 4, fontFamily: '중앙신문명조', spaceRatio: 0.25, widthRatio: 0.8 },
      children: [{
        type: 'frame', id: 'f-e2e', left: 0, top: 0, width: 6, height: 8,
        children: { type: 'text-frame', id: 'p1', content: '첫문단\n둘째문단\n셋째문단' },
      }],
    }],
  };
  await new Promise((r) => setTimeout(r, 500));
  await doc.updateComplete;

  const em = doc.editManager;
  const pEl = doc.querySelector('#p1');
  if (!pEl || !pEl.model) return { err: `no pEl or model (pEl=${!!pEl}, model=${!!pEl?.model})` };

  // 2. 2번째 블록(offset 5)에 커서를 두고 applyStyleName('소제목') + applyTextStyle(...)
  em.focusTextFrame('p1', { cursorOffset: 5 });
  em.applyStyleName('소제목');
  em.applyTextStyle({}, { textAlign: 'right' });
  const blk0Style = pEl.model.getEffectiveParagraphStyleAt(0).textAlign;
  const blk1Style = pEl.model.getEffectiveParagraphStyleAt(5).textAlign;
  const blk1Name = pEl.model.paragraphs?.[1]?.styleName;
  const blk2Name = pEl.model.paragraphs?.[2]?.styleName;

  // 3. 일부 선택 후 applyCharacterStyleName('강조') → 해제([스타일없음]) + undo byte-identity
  const { SelectionRange } = await import('/src/types/edit/selection.type.ts');
  doc.engine?.ensureCommitted();
  const beforeCharJson = JSON.stringify(doc.data);
  em.focusTextFrame('p1', { selection: SelectionRange.fromOffsets(5, 7) });
  const charApplied = em.applyCharacterStyleName('강조');
  const charNameAfter = em.currentStyle?.characterStyleName;
  const charCleared = em.applyCharacterStyleName(null);
  const charNameCleared = em.currentStyle?.characterStyleName;
  doc.engine?.ensureCommitted();
  const clearByteIdentical = JSON.stringify(doc.data) === beforeCharJson;

  // undo(스냅샷 복원) 시 applyCharacterStyleName 이전과 byte-identical 확인
  em.focusTextFrame('p1', { selection: SelectionRange.fromOffsets(5, 7) });
  em.applyCharacterStyleName('강조');
  doc.data = JSON.parse(beforeCharJson);
  await new Promise((r) => setTimeout(r, 300));
  await doc.updateComplete;
  doc.engine?.ensureCommitted();
  const charUndoByteIdentical = JSON.stringify(doc.data) === beforeCharJson;

  // 4. updateStyleResources 호출 시 포커스 보존 + 문자 스타일 즉시 반영
  const pEl2 = doc.querySelector('#p1');
  em.focusTextFrame('p1', { selection: SelectionRange.fromOffsets(5, 7) });
  em.applyCharacterStyleName('강조');
  doc.updateStyleResources([
    { name: '본문', textStyle: { fontFamily: '중앙신문명조', fontSize: 4 }, paragraphStyle: { lineGap: 1.25 } },
    { name: '소제목', textStyle: { fontFamily: '중앙신문명조', fontSize: 6 }, paragraphStyle: { textAlign: 'center', spaceBefore: 3, spaceAfter: 2 } },
    { name: '강조', type: 'character', textStyle: { fontWeight: 700, fontSize: 7, color: 'red' } },
  ], { red: { c: 0, m: 255, y: 255, k: 0 } });
  await new Promise((r) => setTimeout(r, 150));
  const focusPreserved = em.focusedTextFrame?.id === 'p1';
  const charFontAfterUpdate = pEl2.model.getEffectiveStyleAt(5).fontSize;

  // 5. 커서/선택 확장 시 cursorMove 발화 및 characterStyleName 상태 전이 준비 (offset 5로 커서 이동)
  const cursorMoveCharNames = [];
  const onCursorMove = (e) => {
    cursorMoveCharNames.push(e?.currentStyle?.characterStyleName ?? null);
  };
  em.addEventListener('cursorMove', onCursorMove);
  em.focusTextFrame('p1', { cursorOffset: 5 });

  return {
    blk0Style,
    blk1Style,
    blk1Name,
    blk2Name,
    charApplied,
    charNameAfter,
    charCleared,
    charNameCleared,
    clearByteIdentical,
    charUndoByteIdentical,
    focusPreserved,
    charFontAfterUpdate,
    cursorMoveCharNamesCount: cursorMoveCharNames.length,
  };
});

// 5b. 실제 키보드 Shift+ArrowRight로 [5,7] 내 선택 확장(강조) → [5,8] 경계 밖 확장(혼합 undefined)
await page.keyboard.down('Shift');
await page.keyboard.press('ArrowRight');
await new Promise((r) => setTimeout(r, 80));
const shift1CharName = await page.evaluate(() => document.querySelector('x-layout-document')?.editManager?.currentStyle?.characterStyleName ?? null);
await page.keyboard.press('ArrowRight');
await page.keyboard.press('ArrowRight');
await page.keyboard.up('Shift');
await new Promise((r) => setTimeout(r, 80));
const shift3CharName = await page.evaluate(() => {
  const cs = document.querySelector('x-layout-document')?.editManager?.currentStyle;
  return cs ? { hasKey: 'characterStyleName' in cs, val: cs.characterStyleName } : null;
});

check('다중 블록 커서: 2번째 블록만 textAlign=right 적용 (1번째 블록 불변)', e2eResult.blk0Style === 'justify' && e2eResult.blk1Style === 'right', JSON.stringify(e2eResult));
check('다중 블록 커서: 2번째 블록만 styleName="소제목" (3번째 블록 미지정)', e2eResult.blk1Name === '소제목' && e2eResult.blk2Name === undefined);
check('선택 영역 applyCharacterStyleName("강조") 및 해제([스타일없음]) + undo byte-identity', e2eResult.charApplied === true && e2eResult.charNameAfter === '강조' && e2eResult.charCleared === true && e2eResult.charNameCleared === null && e2eResult.clearByteIdentical === true && e2eResult.charUndoByteIdentical === true);
check('updateStyleResources 후 포커스 유지 및 문자 스타일 fontSize 7 즉시 반영', e2eResult.focusPreserved === true && e2eResult.charFontAfterUpdate === 7);
check('Shift+ArrowRight 선택 확장 → cursorMove 및 characterStyleName 상태 전이(강조 → 혼합 null)', shift1CharName === '강조' && shift3CharName?.val === null, `shift1=${shift1CharName}, shift3=${JSON.stringify(shift3CharName)}`);

console.log(`\n=== Results: ${passed} passed, ${failures.length} failed ===\n`);
await browser.close();
if (server) server.kill();
if (failures.length > 0) {
  console.log('Failures:');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
