/**
 * 스레딩 × DOM 가상화 정합성 검증 (브라우저).
 *
 * 스레딩 연산(배치·오버플로우 계산)은 엔진 추상 모델(DOM-free) 위에서 수행되므로
 * 페이지/프레임이 park(언마운트)되어도 정상 동작해야 한다. 본 검증은
 * (1) park/unpark 라운드트립에서 스레드 엔진 상태 보존,
 * (2) head 타이핑 시 park된 tail 프레임의 contentFrom/overflow 재계산,
 * (3) unpark 재마운트 후 오버셋 표시(_hasOverflow) 복원을 단언한다.
 *
 * 기존 verify-virtualization.mjs K 시나리오가 story 보존·체인 전파를 다루지만,
 * "오버플로우(오버셋) 연산이 park 중에도 수행되고 재마운트 시 화면에 반영되는지"는
 * 미검증 갭이다 — 이 스크립트가 그 갭을 메운다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-threading-virtualization.mjs
 * ```
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const BASE_PORT = 5229;

const BASE_URL_CANDIDATES = ['http://localhost:5175', 'http://localhost:5173'];

/**
 * 후보 URL이 layout-element의 bench 페이지를 실제로 서빙하는지 검증한다.
 *
 * @param {string} url - 후보 base URL
 * @returns {Promise<boolean>} bench 페이지 서빙 여부
 */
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

try {
  const browser = await launchBrowser();
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', err => { pageErrors.push(err.message); console.error('[pageerror]', err.message); });
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(`${baseUrl}/examples/bench.html?_=${Date.now()}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30_000 });

  const result = await page.evaluate(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));

    // 픽스처: 2프레임 스레드(head + tail). 스토리를 tail까지 오버플로우시켜
    // tail이 오버셋 지점(isThreadTail=true, overflow>0)이 되게 한다.
    const story = '가나다라마바사아자차카타파하'.repeat(200); // 2800자 — 두 프레임 용량 초과
    const doc = document.createElement('x-layout-page');
    document.body.appendChild(doc);
    doc.data = {
      width: 190, height: 400, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 },
      stories: [{ id: 'tvs', textFrameIds: ['tvs-0', 'tvs-1'], content: story }],
      children: [
        { type: 'frame', id: 'tvp-0', position: 'absolute', left: 10, top: 0, width: 170, height: 100,
          children: { type: 'text-frame', id: 'tvs-0', content: story, paragraphStyle: {}, textStyle: {} } },
        { type: 'frame', id: 'tvp-1', position: 'absolute', left: 10, top: 115, width: 170, height: 100,
          children: { type: 'text-frame', id: 'tvs-1', content: '', paragraphStyle: {}, textStyle: {} } },
      ],
    };
    await doc.render();
    await sleep(400);
    for (const p of doc.querySelectorAll('x-layout-text-frame')) {
      p.renderMode = 'dom';
      p.flushRender();
    }
    await sleep(400);

    const tailEl = () => doc.querySelector('#tvs-1');
    const tailEngine = () => doc.engine.findEngineById('tvs-1');
    const headEl = () => doc.querySelector('#tvs-0');

    // ── Phase 1: 기준선 — tail이 오버셋 지점 ──
    const base = {
      isThreadTail: tailEngine().isThreadTail,
      overflow: tailEngine().overflow,
      contentFrom: tailEngine().contentFrom,
      overflowContentFrom: tailEngine().overflowContentFrom,
      hasOverflow: tailEl()._hasOverflow,
    };

    // ── Phase 2: park → 스레드 엔진 상태 보존 ──
    doc.parkPage('tvp-1');
    await sleep(300);
    const parked = {
      isThreadTail: tailEngine().isThreadTail,
      overflow: tailEngine().overflow,
      contentFrom: tailEngine().contentFrom,
      overflowContentFrom: tailEngine().overflowContentFrom,
      textContentLen: tailEngine().textContent.length,
      storyLen: story.length,
    };

    // ── Phase 3: head 타이핑 → park된 tail 프레임 재계산 ──
    // 전각 한글 '가'(기존 내용과 동일 폭)를 head offset 0에 삽입하면 head 소비
    // 문자 수는 불변이고 스토리 길이만 +1 → 이미 오버셋 상태인 tail의 overflow가
    // 정확히 +1 증가한다. (좁은 라틴 문자 삽입은 head가 한 자 더 소비해 overflow
    // 불변으로 상쇄되므로 — 스레딩 불변식 contentFrom 증가 + overflow 증가 = 삽입 수.)
    const cfBefore = tailEngine().contentFrom;
    const ovBefore = tailEngine().overflow;
    const em = doc.editManager;
    em.textEditMode = true;
    headEl().editableText = true;
    await sleep(200);
    em.focusTextFrame(headEl());
    await sleep(200);
    em._focusedController._textarea.focus();
    em._focusedController.setCursor({ textOffset: 0 });
    document.execCommand('insertText', false, '가');
    await sleep(800);
    const propagated = {
      contentFrom: tailEngine().contentFrom,
      overflow: tailEngine().overflow,
      cfDelta: tailEngine().contentFrom - cfBefore,
      ovDelta: tailEngine().overflow - ovBefore,
    };

    // ── Phase 4: unpark → 오버셋 표시 복원 + render-error 발화 ──
    let renderErrorCount = 0;
    const onRenderError = () => { renderErrorCount++; };
    doc.addEventListener('render-error', onRenderError);
    const restored = doc.unparkPage('tvp-1');
    await restored.render();
    await sleep(400);
    doc.removeEventListener('render-error', onRenderError);
    const afterUnpark = {
      restored: restored && restored.id === 'tvp-1',
      isThreadTail: tailEngine().isThreadTail,
      overflow: tailEngine().overflow,
      hasOverflow: tailEl()._hasOverflow,
      renderErrorCount,
    };

    doc.remove();
    return { base, parked, propagated, afterUnpark };
  });

  // Phase 1 — 기준선
  check('기준선: tail이 스레드 꼬리(isThreadTail)', result.base.isThreadTail === true, String(result.base.isThreadTail));
  check('기준선: tail 오버셋(overflow > 0)', result.base.overflow > 0, `overflow=${result.base.overflow}`);
  check('기준선: 오버플로 표시(_hasOverflow)', result.base.hasOverflow === true, String(result.base.hasOverflow));

  // Phase 2 — park 상태 보존
  check('park 후 isThreadTail 보존', result.parked.isThreadTail === result.base.isThreadTail, String(result.parked.isThreadTail));
  check('park 후 overflow 보존', result.parked.overflow === result.base.overflow, `overflow=${result.parked.overflow}`);
  check('park 후 contentFrom 보존', result.parked.contentFrom === result.base.contentFrom, `contentFrom=${result.parked.contentFrom}`);
  check('park 후 overflowContentFrom 보존', result.parked.overflowContentFrom === result.base.overflowContentFrom, `overflowContentFrom=${result.parked.overflowContentFrom}`);
  check('park 후 story 텍스트 보존(엔진)', result.parked.textContentLen === result.parked.storyLen, `${result.parked.textContentLen}/${result.parked.storyLen}`);

  // Phase 3 — park 중 재계산
  check('head 타이핑(전각) → park된 tail contentFrom 불변', result.propagated.cfDelta === 0, `delta=${result.propagated.cfDelta}`);
  check('head 타이핑(전각) → park된 tail overflow +1 (오버셋 재계산)', result.propagated.ovDelta === 1, `delta=${result.propagated.ovDelta}`);

  // Phase 4 — 재마운트 복원
  check('unpark 후 재마운트 성공', result.afterUnpark.restored === true, String(result.afterUnpark.restored));
  check('unpark 후 isThreadTail 유지', result.afterUnpark.isThreadTail === true, String(result.afterUnpark.isThreadTail));
  check('unpark 후 overflow = park 중 재계산 값', result.afterUnpark.overflow === result.propagated.overflow, `overflow=${result.afterUnpark.overflow}`);
  check('unpark 후 오버플로 표시 복원(_hasOverflow)', result.afterUnpark.hasOverflow === true, String(result.afterUnpark.hasOverflow));
  check('unpark render 시 render-error 발화(오버셋)', result.afterUnpark.renderErrorCount >= 1, `count=${result.afterUnpark.renderErrorCount}`);

  check('런타임 페이지 에러 0', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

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
console.log('ALL PASS');
