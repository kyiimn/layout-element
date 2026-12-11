/**
 * 각주 밴드 진입 라우팅 정합성 검증 (브라우저 — CDP 신뢰 이벤트).
 *
 * A-4(진입 라우팅)의 핵심 동작을 실제 마우스 이벤트로 검증한다 — jsdom 합성
 * `dispatchEvent`는 shadow 경로 전파·인터랙션 레이어 히트를 재현하지 못하므로
 * (계획 §9.3), 본 스크립트가 히트 경로를 단독 증명한다.
 *
 * 검증 항목:
 * 1. canvas 모드(기본)에서 각주 밴드 클릭 → note 포커스 진입(`focusNote`)
 * 2. 본문(밴드 밖) 클릭 → note로 오분류되지 않음(본문 편집 경로 유지)
 * 3. 밴드 클릭 진입 후 타이핑 → 엔진 `extractData.footnotes`가 즉시 최신(문서 재주입 없음)
 *
 * 픽스처는 bench 페이지에 각주 문서(`x-layout-document`)를 주입해 만든다.
 * 밴드 좌표는 엔진 단일 소스(`footnoteAreaResults`)에서 산출한다.
 *
 * @file scripts/verify-note-entry-browser.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5212;
const BASE_URL_CANDIDATES = ['http://localhost:5175', 'http://localhost:5173'];

async function probe(url) {
  try {
    const res = await fetch(`${url}/examples/bench.html`);
    if (!res.ok) return false;
    const html = await res.text();
    return html.includes('<title>Layout Element Benchmark</title>');
  } catch { return false; }
}

async function waitForServer(url) {
  for (let i = 0; i < 60; i++) {
    if (await probe(url)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

let baseUrl = null;
let server = null;
for (const cand of BASE_URL_CANDIDATES) {
  if (await probe(cand)) { baseUrl = cand; break; }
}
if (!baseUrl) {
  server = spawn('npx', ['vite', 'dev', '--port', String(BASE_PORT), '--strictPort'], {
    cwd: pkgRoot, stdio: 'pipe', shell: true,
  });
  const spawnedUrl = `http://localhost:${BASE_PORT}`;
  if (await waitForServer(spawnedUrl)) baseUrl = spawnedUrl;
  else { server.kill(); throw new Error(`vite dev server not ready on ${spawnedUrl}`); }
}

const browser = await launchBrowser();
const page = await browser.newPage();
page.on('pageerror', (err) => console.error('[pageerror]', err.message.slice(0, 300)));

await page.goto(`${baseUrl}/examples/bench.html`, { waitUntil: 'networkidle' });
await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30_000 });

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

// 각주 문서 픽스처 주입 — 벤치 페이지의 커스텀 엘리먼트·폰트 로더를 재사용한다.
const setup = await page.evaluate(async () => {
  const doc = document.createElement('x-layout-document');
  document.body.appendChild(doc);
  doc.data = {
    id: 'doc-note-entry',
    width: 200,
    height: 200,
    columns: 1,
    gap: 0,
    paragraphStyle: { lineGap: 1.4 },
    textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
    footnotes: [{ id: 'fn-1', content: ['각주 본문 한 줄'] }],
    pages: [
      {
        id: 'p1',
        pageNumber: 1,
        width: 200,
        height: 200,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.4 },
        textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
        children: [
          {
            id: 'f1',
            type: 'frame',
            position: 'absolute',
            left: 20,
            top: 20,
            width: 140,
            height: 80,
            children: {
              id: 'tf-1',
              type: 'text-frame',
              content: ['본문 ', { content: '1', footnoteId: 'fn-1' }, '\n둘째 줄\n셋째 줄'],
            },
          },
          {
            id: 'f2',
            type: 'frame',
            position: 'absolute',
            left: 20,
            top: 120,
            width: 140,
            height: 40,
            children: {
              id: 'tf-2',
              type: 'text-frame',
              content: '다른 프레임 본문입니다',
            },
          },
        ],
      },
    ],
  };
  doc.layout();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const tf = doc.querySelector('x-layout-text-frame');
  const manager = doc.editManager;
  manager.textEditMode = true;
  return { tfId: tf.id, renderMode: tf.renderMode };
});
check('픽스처는 canvas 렌더 모드(기본)다', setup.renderMode === 'canvas', `renderMode=${setup.renderMode}`);

// 주입한 문서를 뷰포트 중앙으로 스크롤 — 밴드 클릭 좌표가 화면 안에 있어야 히트한다.
await page.evaluate(async () => {
  const doc = document.querySelector('#doc-note-entry');
  doc.scrollIntoView({ block: 'center' });
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
});

// 밴드 클릭 지점 — 엔진 footnoteAreaResults(단일 소스) → 뷰포트 px
const bandPoint = await page.evaluate(() => {
  const doc = document.querySelector('#doc-note-entry');
  const tf = doc.querySelector('x-layout-text-frame');
  const engine = tf.engine;
  const area = engine.footnoteAreaResults[0];
  if (!area || area.blocks.length === 0) return null;
  const block = area.blocks[0];
  const rect = tf.getBoundingClientRect();
  const frameWidthMm = engine.inheritStyle.parentWidth;
  const ppm = tf._findPageElement?.()?.engine?.ppm ?? 3.78;
  const mmX = frameWidthMm / 2;
  const mmY = block.yMm + block.heightMm / 2;
  return { x: rect.left + mmX * ppm, y: rect.top + mmY * ppm, hasBand: true };
});

// 본문(밴드 밖) 클릭 지점 — 밴드 아래 한계보다 위쪽(body) 좌표.
const bodyPoint = await page.evaluate(() => {
  const doc = document.querySelector('#doc-note-entry');
  const tf = doc.querySelector('x-layout-text-frame');
  const engine = tf.engine;
  const area = engine.footnoteAreaResults[0];
  const rect = tf.getBoundingClientRect();
  const frameWidthMm = engine.inheritStyle.parentWidth;
  const ppm = tf._findPageElement?.()?.engine?.ppm ?? 3.78;
  const bodyMmY = Math.max(4, (area?.bodyMaxBottomMm ?? 20) - 8);
  return { x: rect.left + (frameWidthMm / 2) * ppm, y: rect.top + bodyMmY * ppm };
});

if (bandPoint === null) {
  check('각주 밴드가 조판되어 있다', false, 'footnoteAreaResults.blocks empty');
} else {
  check('각주 밴드가 조판되어 있다', bandPoint.hasBand);

  // 1) 본문(밴드 밖) 클릭 → note로 오분류되지 않음 (B6 — 포함 판정이 밴드 밖을 거른다)
  await page.mouse.click(bodyPoint.x, bodyPoint.y);
  await page.waitForTimeout(300);
  const body = await page.evaluate(() => {
    const manager = document.querySelector('#doc-note-entry').editManager;
    return { focusedNote: manager.focusedNote?.footnoteId ?? null };
  });
  check('본문 클릭은 note로 오분류되지 않음', body.focusedNote === null,
    `focusedNote=${body.focusedNote}`);

  // 2) canvas 모드 밴드 클릭 → note 진입
  await page.mouse.click(bandPoint.x, bandPoint.y);
  await page.waitForTimeout(300);
  const entry = await page.evaluate(() => {
    const manager = document.querySelector('#doc-note-entry').editManager;
    return {
      focusedNote: manager.focusedNote?.footnoteId ?? null,
      session: manager.noteEditSession !== null,
    };
  });
  check('canvas 모드 밴드 클릭 → note 포커스 진입', entry.focusedNote === 'fn-1',
    `focusedNote=${entry.focusedNote}`);
  check('note 편집 세션 열림', entry.session);

  // 3) 타이핑 → 엔진 extractData 즉시 최신 (문서 재주입 없음)
  await page.keyboard.type('수');
  await page.waitForTimeout(300);
  const typed = await page.evaluate(() => {
    const doc = document.querySelector('#doc-note-entry');
    const note = doc.data.footnotes?.find((f) => f.id === 'fn-1');
    return { note: note?.content };
  });
  check('타이핑 직후 extractData.footnotes가 최신', JSON.stringify(typed.note ?? '').includes('수'),
    `content=${JSON.stringify(typed.note)}`);

  // 4) 각주 편집 중 다른 텍스트 프레임 클릭 → 포커스 전이 (note blur + 본문 포커스)
  const body2Point = await page.evaluate(() => {
    const tf2 = document.querySelector('#doc-note-entry x-layout-text-frame#tf-2');
    if (!tf2) return null;
    const rect = tf2.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  if (body2Point !== null) {
    await page.mouse.click(body2Point.x, body2Point.y);
    await page.waitForTimeout(300);
    const transferred = await page.evaluate(() => {
      const manager = document.querySelector('#doc-note-entry').editManager;
      return {
        focusedNote: manager.focusedNote?.footnoteId ?? null,
        focusedTextFrame: manager.focusedTextFrame?.id ?? null,
      };
    });
    check('각주 편집 중 다른 프레임 클릭 → note blur + 본문 포커스 전이',
      transferred.focusedNote === null && transferred.focusedTextFrame === 'tf-2',
      `focusedNote=${transferred.focusedNote} focusedTextFrame=${transferred.focusedTextFrame}`);
  }
}

console.log(failures.length === 0 ? '\nALL PASS' : `\nFAILED: ${failures.join(', ')}`);
await browser.close();
if (server) server.kill();
process.exit(failures.length === 0 ? 0 : 1);
