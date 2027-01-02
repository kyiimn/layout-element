/**
 * 브라우저 전체 파이프라인 성능 벤치마크 (Playwright).
 *
 * 측정: 사용자 상호작용 → layoutText → renderText(DOM diff) 전체 프레임 시간.
 * 시나리오:
 *   1. 텍스트 편집 (연속 타이핑)
 *   2. 오버랩 항목(이미지 프레임) 이동 — 재래핑 유발
 *   3. 인라인 스타일 주입 (bold/italic/color + 해제)
 *   4. 인라인 글자크기 주입/수정/제거
 *   5. 문단 정렬 변경
 *   8. 대규모 문서 가상화 (300p 빌드·풀렌더·park·재마운트·타이핑·메모리)
 *      — bench 문서를 교체하므로 마지막에 실행
 *   9. 스레딩 50k 스토리 편집 (사용자 시나리오 — PERFORMANCE.md §12)
 *      — canvas 렌더 + 12프레임 체인 + story 1/4 지점 타이핑, 문서 교체
 *
 * 실행: npx tsx scripts/benchmark-browser.mjs
 * (vite dev server 자동 시작/종료)
 *
 * @file scripts/benchmark-browser.mjs
 */

import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const BASE_PORT = 5199;
const BASE_URL_CANDIDATES = [
  'http://localhost:5175', // layout-element dev server
  'http://localhost:5173',
  `http://localhost:${BASE_PORT}`,
];

async function probe(url) {
  try {
    const res = await fetch(url + '/examples/bench.html');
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
    stdio: 'pipe',
    shell: true,
  });
  // 서버 ready 대기 — 실제 HTTP 응답으로 확인
  for (let i = 0; i < 60; i++) {
    if (await probe(`http://localhost:${BASE_PORT}`)) { baseUrl = `http://localhost:${BASE_PORT}`; break; }
    await new Promise(r => setTimeout(r, 500));
  }
  if (!baseUrl) throw new Error('vite server not ready');
}

const results = [];

function stats(times) {
  const sorted = [...times].sort((a, b) => a - b);
  const n = sorted.length;
  const avg = sorted.reduce((a, b) => a + b, 0) / n;
  const p50 = sorted[Math.floor(n * 0.5)];
  const p95 = sorted[Math.floor(n * 0.95)];
  const max = sorted[n - 1];
  return { n, avg, p50, p95, max };
}

function printResult(label, s) {
  console.log(
    `  ${label.padEnd(24)} n=${String(s.n).padStart(4)}  ` +
    `avg=${s.avg.toFixed(2).padStart(8)}ms  ` +
    `p50=${s.p50.toFixed(2).padStart(8)}ms  ` +
    `p95=${s.p95.toFixed(2).padStart(8)}ms  ` +
    `max=${s.max.toFixed(2).padStart(8)}ms`,
  );
  results.push({ label, ...s });
}

let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage();

  page.on('pageerror', (err) => console.error('PAGE ERROR:', err.message));

  console.log('페이지 로드...');
  await page.goto(baseUrl + '/examples/bench.html', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30_000 });
  console.log('준비 완료.\n');

  console.log('=== 브라우저 전체 파이프라인 벤치마크 (2000자 문단, 3컬럼) ===\n');

  // 0. warmup — 폰트/캐시 초기화
  const warmup = await page.evaluate(() => window.bench.typeText(10));
  console.log(`(warmup ${warmup.length}키 완료)\n`);

  // 1. 텍스트 편집 — 입력 동기 시간 + rAF 프레임 델타
  const typeTimes = await page.evaluate(() => window.bench.typeText(150));
  printResult('1. 텍스트 편집(타이핑) — 입력 동기', stats(typeTimes));
  const typingFrames = await page.evaluate(() => window.bench._lastTypingFrames ?? []);
  printResult('1b. 타이핑 rAF 프레임 델타', stats(typingFrames));

  // 2. 오버랩 이미지 이동
  const moveTimes = await page.evaluate(() => window.bench.moveImage(100));
  printResult('2. 오버랩 이미지 이동', stats(moveTimes));

  // 3. 인라인 스타일 주입/해제
  const styleTimes = await page.evaluate(() => window.bench.inlineStyle(24));
  printResult('3. 인라인 스타일 주입', stats(styleTimes));

  // 4. 인라인 글자크기
  const fsTimes = await page.evaluate(() => window.bench.inlineFontSize(18));
  printResult('4. 인라인 글자크기', stats(fsTimes));

  // 5. 정렬 변경
  const alignTimes = await page.evaluate(() => window.bench.alignChange(30));
  printResult('5. 정렬 변경', stats(alignTimes));

  // 6. 분해 계측: 인라인 스타일 시나리오 단계별
  const bd = await page.evaluate(() => window.bench.breakdownInlineStyle(10));
  printResult('6a. focusTextFrame+selection (동기)', stats(bd.focusTimes));
  printResult('6b. applyInlineStyle (동기)', stats(bd.applyTimes));

  // 7. 분해 계측: applyInlineStyle 파이프라인 단계별 (동기)
  const bd2 = await page.evaluate(() => window.bench.breakdownApplyStyle(8));
  printResult('7a. applyStyleToRange+plainToInline', stats(bd2.runMap));
  printResult('7b. textContent setter (엔진)', stats(bd2.textContentSetter));
  printResult('7c. layoutText (캐시 히트)', stats(bd2.layoutText));
  printResult('7d. renderText (DOM diff)', stats(bd2.renderText));
  printResult('7e. 전체 합계 (동기)', stats(bd2.full));
  console.log(`    (캐시 히트: ${bd2.cacheHit.filter(Boolean).length}/${bd2.cacheHit.length})`);

  // 8. 대규모 문서 가상화 (300p + 마운트/언마운트) — 노드 수·메모리·재마운트 p95
  console.log('\n=== 8. 대규모 문서 가상화 (300p, bench 문서 교체) ===\n');
  const build = await page.evaluate(() => window.bench.large.buildLargeDoc(300, 600));
  console.log(`  8a. 300p 빌드 (data assign): ${build.assignMs.toFixed(1)}ms`);
  const memBase = await page.evaluate(() => window.bench.large.memoryMB());
  console.log(`  메모리(빌드 직후): ${memBase === null ? 'N/A' : memBase.toFixed(1) + 'MB'}`);

  // 8b. 풀렌더 시도 (풀마운트 기준선 — 시간 초과 시 infeasible 기록이 자체로 근거)
  page.setDefaultTimeout(280000);
  let full = null;
  try {
    full = await page.evaluate(() => window.bench.large.renderAll());
    console.log(`  8b. 300p 풀렌더: ${full.renderMs.toFixed(1)}ms  spans=${full.spans}  nodes=${full.nodes}`);
  } catch (e) {
    console.log(`  8b. 300p 풀렌더: 시간 초과/실패 — 풀마운트 불가 근거 (${String(e).slice(0, 120)})`);
  } finally {
    page.setDefaultTimeout(30000);
  }
  const memFull = await page.evaluate(() => window.bench.large.memoryMB());
  console.log(`  메모리(풀렌더 후): ${memFull === null ? 'N/A' : memFull.toFixed(1) + 'MB'}`);

  // 8c. 윈도우 3p만 남기고 park
  const parked = await page.evaluate(() => window.bench.large.parkAllBut(['bigpage-0', 'bigpage-1', 'bigpage-2']));
  console.log(`  8c. park ${parked.parked}페이지: ${parked.parkMs.toFixed(1)}ms  spans=${parked.spans}  nodes=${parked.nodes}`);
  const memParked = await page.evaluate(() => window.bench.large.memoryMB());
  console.log(`  메모리(윈도우 3p): ${memParked === null ? 'N/A' : memParked.toFixed(1) + 'MB'}`);

  // 8d. 재마운트 사이클 20페이지 (unpark + render, 페이지별)
  const sampleIds = await page.evaluate(() => {
    const L = window.bench.large;
    return L.pageIds.filter((_, i) => i >= 5 && i % 15 === 5).slice(0, 20);
  });
  const remountTimes = await page.evaluate((ids) => window.bench.large.remountCycle(ids), sampleIds);
  printResult('8d. 재마운트 (unpark+render)', stats(remountTimes));

  // 8e. 마운트 페이지 타이핑 (300p 엔진 트리 하에서)
  const typed = await page.evaluate(() => window.bench.large.typeInPage(150, 20));
  printResult('8e. 300p 문서 타이핑 — 입력 동기', stats(typed.inputTimes));
  printResult('8e. 300p 타이핑 rAF 델타', stats(typed.frameDeltas));

  // 8f. canvas 모드 실측 (TEXT_ENGINE.md §28.5 (구 CANVAS_RENDERING.md 단계 4)) — DOM 경로 대비
  // 8f-1. 윈도우 3p의 비-포커스 문단을 canvas로 전환 후 타이핑
  console.log('\n=== 8f. canvas 모드 실측 (문단 한정, 하이브리드) ===\n');
  const canvasBuild = await page.evaluate(() => window.bench.large.canvasSwitch());
  console.log(`  8f-1. 윈도우 3p canvas 전환: ${canvasBuild.switchMs.toFixed(1)}ms  canvases=${canvasBuild.canvases}  남은 spans=${canvasBuild.spans}`);
  const canvasTyped = await page.evaluate(() => window.bench.large.typeInPage(150, 20));
  printResult('8f-2. canvas 모드 타이핑 — 입력 동기', stats(canvasTyped.inputTimes));
  printResult('8f-3. canvas 모드 타이핑 rAF 델타', stats(canvasTyped.frameDeltas));
  const canvasMem = await page.evaluate(() => window.bench.large.memoryMB());
  console.log(`  메모리(canvas 모드): ${canvasMem === null ? 'N/A' : canvasMem.toFixed(1) + 'MB'}`);

  // ── 9. 스레딩 대용량 스토리 편집 (사용자 시나리오 재현 — docs/PERFORMANCE.md §12) ──
  // 50k 스토리 12프레임 체인 × story 1/4 지점 타이핑, canvas 렌더(기본값),
  // 실경로 textarea 파이프라인. 엔진 벤치마크(① 적용 후 15.4ms/키) 대비
  // canvas repaint(12프레임 drawList 빌드 포함)의 추가 비용을 측정한다.
  console.log('\n=== 9. 스레딩 50k 스토리 편집 (사용자 시나리오, canvas, 1/4 지점) ===\n');
  const built = await page.evaluate(() => window.bench.thread.buildThreadedDoc(50000));
  console.log(`  프레임 ${built.frameCount}개 / 편집 프레임 #${built.editFrameIdx} (story 1/4 = ${built.editOffset.toLocaleString()}자)`);
  const warmupT = await page.evaluate(() => window.bench.thread.typeInThread(3));
  console.log(`  (warmup ${warmupT.inputTimes.length}키 완료)`);
  // 커밋 flush 정착 헬퍼 — rAF 커밋 → microtask flush → 렌더 체인이 마무리된
  // 뒤 계측을 시작해야 이전 키 flush가 계측 창에 유입되지 않는다 (rAF 3회).
  const settleFlush = () => page.evaluate(
    () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))),
  );
  await settleFlush();
  // 9a-pre: 정상 타이핑 중 preserved 카운트 계측 (브라우저 fast path 작동 여부)
  const preservedStats = await page.evaluate(() => {
    const docEl = document.querySelector('x-layout-document');
    const engine = docEl.engine;
    const proto = Object.getPrototypeOf(engine);
    const orig = proto.relayoutThreads;
    let preserved = 0, laid = 0, calls = 0;
    proto.relayoutThreads = function (...args) {
      const r = orig.apply(this, args);
      calls++;
      preserved += r.reduce((a, x) => a + (x.preservedtextFrameIds ?? []).length, 0);
      laid += r.reduce((a, x) => a + (x.laidOuttextFrameIds ?? []).length, 0);
      return r;
    };
    // coordinator render 스킵 실측 — DOM render 호출 수를 함께 잰다
    const paras = [...document.querySelectorAll('x-layout-text-frame')];
    const renderCalls = paras.map(() => 0);
    const origRenders = paras.map((p, i) => {
      const orig = p.render.bind(p);
      p.render = function (...a) {
        renderCalls[i]++;
        return orig(...a);
      };
      return orig;
    });
    return window.bench.thread.typeInThread(10).then(() => new Promise(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        proto.relayoutThreads = orig;
        paras.forEach((p, i) => { p.render = origRenders[i]; });
        const renderedFrames = renderCalls.filter(c => c > 0).length;
        const totalRenders = renderCalls.reduce((a, b) => a + b, 0);
        resolve({ preserved, laid, calls, renderedFrames, totalRenders });
      }));
    }));
  });
  console.log(`  (fast path 계측 10키: preserved=${preservedStats.preserved} laid=${preservedStats.laid} relayout호출=${preservedStats.calls} | DOM render=${preservedStats.totalRenders}회/${preservedStats.renderedFrames}프레임)`);
  await settleFlush();
  const threadTyped = await page.evaluate((n) => window.bench.thread.typeInThread(n), 20);
  printResult('9a. 스레딩 50k 타이핑 — 입력 동기', stats(threadTyped.inputTimes));
  printResult('9b. 스레딩 50k 타이핑 rAF 델타', stats(threadTyped.frameDeltas));
  await settleFlush();

  // 9c. 분해 계측 — flush 1회(엔진 relayout + 전 프레임 render)의 단계별 시간.
  // 별도 page.evaluate 컨텍스트에서는 _focusedController textarea 접근이
  // 끊기므로, typeInThread가 컨트롤러를 재획득하는 동일 경로로 1키를 쳐서
  // flush 내부 엔진 패스를 계측한다 (프로토타입 래핑 — 소스 불변).
  const threadBd = await page.evaluate(() => {
    const t = window.bench.thread;
    const docEl = document.querySelector('x-layout-document');
    const engine = docEl?.engine;
    if (!engine) return { error: 'engine not found' };

    // 직전 시나리오(9b) 마지막 키의 커밋 flush를 래핑 설치 전에 정착시킨다 —
    // 래핑 후 첫 rAF에 이전 flush가 유입되면 relayoutThreads가 이중 카운트된다.
    // TextFrameEngine 프로토타입 — page 엔진의 프레임 → 문단 체인에서 취득
    let PE = null;
    try {
      const pageEngine = engine.pageEngines?.[0] ?? null;
      const anyPara = pageEngine?.childFrameEngines?.[0]?.childEngines?.[0];
      PE = anyPara?.constructor ?? null;
    } catch { PE = null; }
    if (!PE) return { error: 'TextFrameEngine class not found' };

    const passes = ['relayoutThreads', 'layoutText', '_layoutColumnsPass', '_computeDecorations', '_parseContents', '_computeCharOffsets'];
    const statsMap = new Map(passes.map(n => [n, { calls: 0, ms: 0 }]));
    const wrap = (proto, name) => {
      const orig = proto[name];
      if (typeof orig !== 'function') return null;
      proto[name] = function (...args) {
        const t0 = performance.now();
        try { return orig.apply(this, args); }
        finally {
          const s = statsMap.get(name);
          s.calls++; s.ms += performance.now() - t0;
        }
      };
      return () => { proto[name] = orig; };
    };
    const restores = [];
    let preservedCount = -1;
    let preserveDebug = [];
    // 1키 — typeInThread와 동일한 획득 경로 (focus → textarea).
    // 외부 settleFlush()가 직전 키의 flush를 정착시켰으므로 바로 래핑 설치.
    return Promise.resolve().then(() => {
      const relayoutOrig = engine.constructor.prototype.relayoutThreads;
      engine.constructor.prototype.relayoutThreads = function (...args) {
        const r = relayoutOrig.apply(this, args);
        preservedCount = r.reduce((a, x) => a + (x.preservedtextFrameIds ?? []).length, 0);
        preserveDebug = r.flatMap(x => x.preservedtextFrameIds ?? []);
        return r;
      };
      restores.push(() => { engine.constructor.prototype.relayoutThreads = relayoutOrig; });
      // preserveThreadWindowShift 호출 디버그 (게이트/증명 실패 원인)
      const preserveOrig = PE.prototype.preserveThreadWindowShift;
      const preserveLog = [];
      PE.prototype.preserveThreadWindowShift = function (newFrom, shift) {
        const cache = this.hasLayoutCache;
        const tail = this.overflowContentFrom;
        const dirty = this.hasPendingChanges;
        const result = preserveOrig.call(this, newFrom, shift);
        preserveLog.push({ id: this.id, newFrom, shift, cache, tail, dirty, ok: result });
        return result;
      };
      restores.push(() => { PE.prototype.preserveThreadWindowShift = preserveOrig; });
      window.bench.__preserveLog = () => preserveLog;
      for (const n of passes) {
        const proto = n === 'relayoutThreads' ? engine.constructor.prototype : PE.prototype;
        const r = wrap(proto, n);
        if (r) restores.push(r);
      }
      return t.typeInThread(1);
    }).then(res => {
      return new Promise(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const passes = [...statsMap.entries()].map(([name, s]) => ({ name, calls: s.calls, ms: s.ms }));
          const preserveLog = window.bench.__preserveLog();
          for (const r of restores) r();
          resolve({ error: null, inputTimes: res.inputTimes, frameDeltas: res.frameDeltas, passes, preservedCount, preserveLog });
        }));
      });
    }).catch(e => {
      for (const r of restores) r();
      return { error: String(e) };
    });
  });
  if (threadBd.error) {
    console.log(`  9c. flush 분해: 오류 — ${threadBd.error}`);
  } else {
    console.log(`  9c. flush 분해 (1키): 입력 동기 ${(threadBd.inputTimes[0] ?? 0).toFixed(2)}ms / flush 프레임 ${(threadBd.frameDeltas[0] ?? 0).toFixed(1)}ms / preserved=${threadBd.preservedCount}프레임`);
    for (const p of (threadBd.preserveLog ?? [])) {
      console.log(`      preserve 시도 ${p.id}: newFrom=${p.newFrom} shift=${p.shift} cache=${p.cache} tail=${p.tail} dirty=${p.dirty} → ${p.ok ? 'PRESERVED' : 'fallback'}`);
    }
    console.log(`      패스                 호출    ms`);
    for (const p of threadBd.passes.filter(p => p.calls > 0)) {
      console.log(`      ${p.name.padEnd(24)} ${String(p.calls).padStart(4)}  ${p.ms.toFixed(2).padStart(8)}`);
    }
    // 9d. flush 전체 워크로드 분해 — 프레임 render + canvas paint (진짜 병목)
    // (_waitFlush 훅이 키→커밋→flush 직렬화를 담당)
    const flushBd = await page.evaluate(() => {
      const t = window.bench.thread;
      const paras = [...document.querySelectorAll('x-layout-text-frame')];
      const canvases = [...document.querySelectorAll('x-layout-canvas')];
      const renderStats = paras.map(() => ({ calls: 0, ms: 0 }));
      const paintStats = canvases.map(() => ({ calls: 0, ms: 0 }));
      const origRenders = paras.map((p, i) => {
        const orig = p.render.bind(p);
        p.render = function (...a) {
          const t0 = performance.now();
          try { return orig(...a); }
          finally { renderStats[i].calls++; renderStats[i].ms += performance.now() - t0; }
        };
        return orig;
      });
      const origPaints = canvases.map((c, i) => {
        const orig = c.paint.bind(c);
        c.paint = function (...a) {
          const t0 = performance.now();
          try { return orig(...a); }
          finally { paintStats[i].calls++; paintStats[i].ms += performance.now() - t0; }
        };
        return orig;
      });
      return t.typeInThread(1).then(() => new Promise(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          paras.forEach((p, i) => { p.render = origRenders[i]; });
          canvases.forEach((c, i) => { c.paint = origPaints[i]; });
          resolve({
            renderCalls: renderStats.map(s => s.calls),
            renderMs: +renderStats.reduce((a, s) => a + s.ms, 0).toFixed(2),
            paintCalls: paintStats.map(s => s.calls),
            paintMs: +paintStats.reduce((a, s) => a + s.ms, 0).toFixed(2),
          });
        }));
      }));
    });
    console.log(`      프레임 render 합: ${flushBd.renderMs.toFixed(1)}ms (${flushBd.renderCalls.filter(c => c > 0).length}프레임 × ${flushBd.renderCalls.filter(c => c > 0)[0] ?? 0}회)`);
    console.log(`      canvas paint 합: ${flushBd.paintMs.toFixed(1)}ms`);
    console.log(`      → flush 총 워크로드 ≈ 엔진 relayout + render + paint`);
  }

  // ── 요약 ──
  console.log('\n── 요약 (60fps 프레임 예산 16.7ms 기준) ──');
  for (const r of results) {
    const verdict = r.p95 <= 16.7 ? '✓ 60fps 이내' : (r.p95 <= 33.4 ? '△ 30fps 수준' : '✗ 프레임 드랍');
    console.log(`  ${r.label.padEnd(24)} p95=${r.p95.toFixed(2)}ms  ${verdict}`);
  }

} finally {
  await browser?.close().catch(() => {});
  if (server) {
    server.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 500));
    try { server.kill('SIGKILL'); } catch {}
  }
}

console.log('\n완료.');