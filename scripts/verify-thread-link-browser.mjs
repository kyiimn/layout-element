/**
 * 스레드 편집 API — 브라우저(DOM 커밋 경로) 검증.
 *
 * P0의 `stories` setter(엔진 주입 → relayoutThreads → DOM 동기화 → 방출 프레임
 * 초기화 → 영향 프레임 렌더)와 `EditManager` 편집 파사드, `threadChange` 이벤트를
 * examples/threading.html(thread-1: 3프레임 체인)에서 실측한다. Node 검증
 * (`verify-thread-link.mjs`)이 엔진 변환을 덮고, 이 스크립트가 DOM 경로를 덮는다.
 *
 * 검증 항목:
 * 1. 초기 상태 — getThreadState(head/tail) 인덱스·prev/next
 * 2. split — 이벤트/스토리 수/하류 프레임 빈 상태(DOM 모델)/상류 오버셋
 * 3. unlink — 방출 프레임 비-스레드·빈 콘텐츠·렌더 반영, 1프레임 잔여 유지
 * 4. link — 재연결 후 하류 피드포워드, getThreadState 갱신
 * 5. reject — self 거절 이벤트 + 데이터 불변
 * 6. stories setter — 동일 배열 재커밋 멱등, doc.data.stories 보존(undo 스냅샷)
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-thread-link-browser.mjs
 * ```
 *
 * @file scripts/verify-thread-link-browser.mjs
 */

import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './browser-launch.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5207;
const PAGE_PATH = 'examples/threading.html';
const PAGE_TITLE = 'Threading Demo — 텍스트 스레딩';

/**
 * 후보 URL이 threading 데모 페이지를 실제로 서빙하는지 검증한다.
 *
 * @param {string} url - 후보 base URL
 * @returns {Promise<boolean>} 서빙 여부
 */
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

/**
 * 스폰한 vite 서버 준비를 폴링한다 (최대 30초).
 *
 * @param {string} url - 스폰 서버 base URL
 * @returns {Promise<boolean>} 준비 완료 여부
 */
async function waitForServer(url) {
  for (let i = 0; i < 60; i++) {
    if (await probe(url)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

let baseUrl = null;
let server = null;
for (const cand of ['http://localhost:5175', 'http://localhost:5173']) {
  if (await probe(cand)) {
    baseUrl = cand;
    break;
  }
}
if (!baseUrl) {
  server = spawn('npx', ['vite', 'dev', '--port', String(BASE_PORT), '--strictPort'], {
    cwd: pkgRoot,
    stdio: 'pipe',
    shell: true,
  });
  const spawnedUrl = `http://localhost:${BASE_PORT}`;
  if (await waitForServer(spawnedUrl)) baseUrl = spawnedUrl;
  else {
    server.kill();
    throw new Error(`vite dev server not ready on ${spawnedUrl}`);
  }
}

const browser = await launchBrowser();
const page = await browser.newPage();
page.on('pageerror', (err) => console.error('[pageerror]', err.message.slice(0, 300)));
await page.goto(`${baseUrl}/${PAGE_PATH}?_=${Date.now()}`, { waitUntil: 'networkidle' });

const failures = [];
/**
 * 검증 assertion.
 *
 * @param {string} name - 항목 이름
 * @param {boolean} ok - 통과 여부
 * @param {string} [detail=''] - 상세
 * @returns {void}
 */
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

// 초기 상태 수집 + 이벤트 리스너 등록
const init = await page.evaluate(() => {
  const doc = document.querySelector('x-layout-document');
  const pg = document.querySelector('x-layout-page');
  const em = pg.editManager;
  const stories = doc.engine?.data.stories ?? [];
  const thread = stories.find((t) => t.id === 'thread-1');
  const ids = thread?.textFrameIds ?? [];
  const events = [];
  em.addEventListener('threadChange', (e) => events.push(e.threadChangeDetail));
  window.__threadEvents = events;
  window.__threadIds = ids;
  const state = (id) => em.getThreadState(id);
  return {
    ids,
    storyCount: stories.length,
    head: state(ids[0]),
    tail: state(ids[ids.length - 1]),
    dataHasStories: Array.isArray(doc.data.stories),
  };
});

check('1-1 thread-1 3프레임 확인', init.ids.length === 3, `ids=${init.ids.join(',')}`);
check('1-2 head 상태 (isHead/index0/next)', init.head?.isHead === true && init.head?.index === 0 && init.head?.nextId === init.ids[1], JSON.stringify(init.head));
check('1-3 tail 상태 (isTail/prev/totalFrames)',
  init.tail?.isTail === true && init.tail?.prevId === init.ids[1] && init.tail?.totalFrames === 3,
  JSON.stringify(init.tail));
check('1-4 doc.data.stories 보존 (undo 스냅샷)', init.dataHasStories === true);

// [2] split before tail
const split = await page.evaluate(() => {
  const doc = document.querySelector('x-layout-document');
  const pg = document.querySelector('x-layout-page');
  const em = pg.editManager;
  const [f1, f2, f3] = window.__threadIds;
  const before = (doc.engine?.data.stories ?? []).length;
  const ok = em.splitThread(f2, 'after');
  const stories = doc.engine?.data.stories ?? [];
  const peF1 = document.getElementById(f1)?.engine;
  const peF3 = document.getElementById(f3)?.engine;
  return {
    ok,
    before,
    after: stories.length,
    downstream: stories.find((t) => (t.textFrameIds ?? []).includes(f3)),
    f1Overset: peF1?.overflowContentFrom ?? -1,
    f3Visible: peF3?.visibleChars ?? -1,
    f3Plain: peF3?.plainText ?? null,
    lastEvent: window.__threadEvents[window.__threadEvents.length - 1],
  };
});
check('2-1 split 성공 + 이벤트 kind=split', split.ok === true && split.lastEvent?.kind === 'split', JSON.stringify(split.lastEvent));
check('2-2 스토리 수 +1 (상류/하류 분리)', split.after === split.before + 1, `${split.before} → ${split.after}`);
check('2-3 하류 스토리 content 명시적 빈 문자열', split.downstream?.content === '');
check('2-4 하류 프레임 DOM 모델 빈 상태 (폴백 부활 차단)', split.f3Visible === 0 && split.f3Plain === '', `visible=${split.f3Visible}`);
check('2-5 상류 오버셋 유지 (텍스트 보존)', split.f1Overset >= 0, `tail=${split.f1Overset}`);

// [3] unlink middle (upstream [f1, f2] 에서 f2)
const unlink = await page.evaluate(() => {
  const doc = document.querySelector('x-layout-document');
  const pg = document.querySelector('x-layout-page');
  const em = pg.editManager;
  const [, f2] = window.__threadIds;
  const ok = em.unlinkTextFrame(f2);
  const stories = doc.engine?.data.stories ?? [];
  const peF2 = document.getElementById(f2)?.engine;
  const owner = stories.find((t) => (t.textFrameIds ?? []).includes(f2));
  return {
    ok,
    owner: owner ?? null,
    storyCount: stories.length,
    f2Thread: peF2?.isThreadtextFrame ?? null,
    f2Visible: peF2?.visibleChars ?? -1,
    f2Text: peF2?.textContent ?? null,
    lastEvent: window.__threadEvents[window.__threadEvents.length - 1],
  };
});
check('3-1 unlink 성공 + 이벤트 kind=unlink', unlink.ok === true && unlink.lastEvent?.kind === 'unlink', JSON.stringify(unlink.lastEvent));
check('3-2 방출 프레임 무소속 (스토리 미포함)', unlink.owner === null);
check('3-3 방출 프레임 비-스레드 · 빈 콘텐츠 (DOM 모델)', unlink.f2Thread === false && unlink.f2Visible === 0 && unlink.f2Text === '', `visible=${unlink.f2Visible} text=${JSON.stringify(unlink.f2Text)}`);

// [4] link 재연결 (f1 → f2)
const link = await page.evaluate(() => {
  const doc = document.querySelector('x-layout-document');
  const pg = document.querySelector('x-layout-page');
  const em = pg.editManager;
  const [f1, f2] = window.__threadIds;
  const ok = em.linkTextFrames(f1, f2);
  const stateF2 = em.getThreadState(f2);
  const peF2 = document.getElementById(f2)?.engine;
  return {
    ok,
    stateF2,
    f2Visible: peF2?.visibleChars ?? -1,
    f2Thread: peF2?.isThreadtextFrame ?? null,
    lastEvent: window.__threadEvents[window.__threadEvents.length - 1],
  };
});
check('4-1 link 성공 + 이벤트 kind=link', link.ok === true && link.lastEvent?.kind === 'link', JSON.stringify(link.lastEvent));
check('4-2 재연결 후 하류 피드포워드 (스레드·배치)', link.f2Thread === true && link.f2Visible > 0, `visible=${link.f2Visible}`);
check('4-3 getThreadState 갱신 (prev=f1)', link.stateF2?.prevId === init.ids[0], JSON.stringify(link.stateF2));

// [5] reject — self
const reject = await page.evaluate(() => {
  const doc = document.querySelector('x-layout-document');
  const pg = document.querySelector('x-layout-page');
  const em = pg.editManager;
  const [f1] = window.__threadIds;
  const before = JSON.stringify(doc.engine?.data.stories ?? []);
  const ok = em.linkTextFrames(f1, f1);
  const after = JSON.stringify(doc.engine?.data.stories ?? []);
  return {
    ok,
    unchanged: before === after,
    lastEvent: window.__threadEvents[window.__threadEvents.length - 1],
  };
});
check('5-1 self 링크 거절 + reason=self', reject.ok === false && reject.lastEvent?.kind === 'reject' && reject.lastEvent?.reason === 'self', JSON.stringify(reject.lastEvent));
check('5-2 거절 시 데이터 불변', reject.unchanged === true);

// [6] stories setter 멱등
const idempotent = await page.evaluate(async () => {
  const doc = document.querySelector('x-layout-document');
  const pg = document.querySelector('x-layout-page');
  const before = JSON.stringify(doc.engine?.data.stories ?? []);
  doc.stories = [...(doc.engine?.data.stories ?? [])];
  await new Promise((r) => setTimeout(r, 60));
  const after = JSON.stringify(doc.engine?.data.stories ?? []);
  const peF1 = document.getElementById(window.__threadIds[0])?.engine;
  return { same: before === after, f1Visible: peF1?.visibleChars ?? -1 };
});
check('6-1 stories setter 동일 배열 재커밋 멱등', idempotent.same === true);
check('6-2 setter 후 렌더 상태 유지 (head 배치)', idempotent.f1Visible > 0, `visible=${idempotent.f1Visible}`);

await browser.close();
if (server) server.kill();

console.log(`\n${'═'.repeat(60)}`);
if (failures.length > 0) {
  console.log(`FAILED: ${failures.length}`);
  console.log(failures.join('\n'));
  process.exit(1);
}
console.log('ALL PASS');
