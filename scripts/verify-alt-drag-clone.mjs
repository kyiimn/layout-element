/**
 * Alt+드래그 프레임 복제 — 복제본 정체성(id) 정합성 검증.
 *
 * 결함 클래스: `_cloneFrameForAltDrag`가 루트 id만 교체하고 `target.data`의
 * `children`(자식 엔진 extractData 조립)을 그대로 재주입해, 중첩 frame·
 * text-frame·image·table(tr/td/셀 내부) id가 원본과 중복된다. DOM id 속성,
 * 엔진 트리 조회, data setter의 ID 키 reconcile이 모두 id를 키로 쓰므로
 * 중복은 복제본 병합·소실로 이어진다.
 *
 * 검증 항목:
 *  1. 데이터 계층 — `cloneFrameDataWithNewIds`가 중첩 frame/문단/테이블
 *     (tr/td/셀 프레임 포함)의 모든 노드 id를 새로 발급하고, 구조·내용·기하를
 *     보존하며 원본을 변이하지 않는다 (복제본 내 id 유일 포함).
 *  2. 실사용 경로 — 실제 Alt+드래그 후 `document.data` 전체 id가 유일하다.
 *  3. 복제본 서브트리 id가 원본 서브트리와 하나도 겹치지 않는다.
 *  4. data 라운드트립(`doc.data = doc.data` → render) 후에도 두 프레임이
 *     모두 남고 id가 유일하다 (ID 키 reconcile 병합 방어).
 *  5. 테이블 프레임 복제 — table/tr/td/셀 프레임/문단 id까지 전부 새로 발급.
 *  6. 다중 선택 Alt+드래그 — 선택된 모든 프레임의 서브트리가 각각 새 id.
 *
 * 실행: npx tsx scripts/verify-alt-drag-clone.mjs
 * dev server(5174 → 5175 → 5173 탐지) 필요. 없으면 포트 5207 자체 스폰.
 *
 * @file scripts/verify-alt-drag-clone.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const BASE_PORT = 5207;
const BASE_URL_CANDIDATES = [
  'http://localhost:5174',
  'http://localhost:5175',
  'http://localhost:5173',
];
const VERIFY_PAGE = '/examples/alt-drag-clone-verify.html';

let passCount = 0;
let failCount = 0;
const failures = [];

/**
 * 검증 항목을 기록한다.
 *
 * @param {string} name - 항목명
 * @param {boolean} ok - 통과 여부
 * @param {string} [detail] - 부가 정보
 */
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) passCount++;
  else { failCount++; failures.push(name); }
}

/**
 * 데이터 트리의 모든 id를 수집한다 (children 유니온/배열 관통).
 *
 * @param {unknown} node - FrameData 또는 자식 데이터
 * @param {string[]} [out] - 누적 버퍼
 * @returns {string[]} 수집된 id (문서 순서)
 */
function collectIds(node, out = []) {
  if (Array.isArray(node)) {
    for (const child of node) collectIds(child, out);
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  if (typeof node.id === 'string') out.push(node.id);
  if (node.children !== undefined) collectIds(node.children, out);
  return out;
}

/**
 * id를 제외한 데이터 구조를 비교 가능한 형태로 만든다.
 *
 * @param {unknown} node - 데이터 노드
 * @returns {unknown} id가 제거된 복제본
 */
function stripIds(node) {
  if (Array.isArray(node)) return node.map(stripIds);
  if (!node || typeof node !== 'object') return node;
  const rest = { ...node };
  delete rest.id;
  if (rest.children !== undefined) rest.children = stripIds(rest.children);
  return rest;
}

/**
 * 데이터 트리의 텍스트 내용을 수집한다 (문단/텍스트 content).
 *
 * @param {unknown} node - 데이터 노드
 * @param {string[]} [out] - 누적 버퍼
 * @returns {string[]} content 문자열 목록
 */
function collectContents(node, out = []) {
  if (Array.isArray(node)) {
    for (const child of node) collectContents(child, out);
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  if (typeof node.content === 'string') out.push(node.content);
  if (node.children !== undefined) collectContents(node.children, out);
  return out;
}

// ═══ 1. 데이터 계층 — cloneFrameDataWithNewIds ═══
console.log('\n[1] 데이터 계층 — 전 자손 id 재발급');
{
  const { cloneFrameDataWithNewIds } = await import('../src/utils/clone-layout-data.ts');

  const original = {
    type: 'frame', id: 'root', left: 1, top: 2, width: 2, height: 10, position: 'static',
    contentUid: 'article-1',
    children: [
      {
        type: 'frame', id: 'nested', left: 0, top: 0, width: 1, height: 5, position: 'static',
        children: { type: 'text-frame', id: 'nested-para', content: '가나다' },
      },
      {
        type: 'frame', id: 'table-frame', left: 1, top: 0, width: 1, height: 5, position: 'static',
        children: {
          type: 'table', id: 'tbl', colWidths: [40, 40],
          children: [{
            type: 'tr', id: 'tr-1', height: 5,
            children: [{
              type: 'td', id: 'td-1',
              children: [{
                type: 'frame', id: 'cell-frame-1', left: 0, top: 0, width: 1, height: 1, position: 'static',
                children: { type: 'text-frame', id: 'cell-para-1', content: '라마' },
              }],
            }],
          }],
        },
      },
    ],
  };
  const originalSnapshot = JSON.stringify(original);
  const originalIds = collectIds(original);
  const clone = cloneFrameDataWithNewIds(original);
  const cloneIds = collectIds(clone);

  check('전 자손 id 재발급 — 노드 수 보존', cloneIds.length === originalIds.length,
    `original=${originalIds.length} clone=${cloneIds.length}`);
  check('전 자손 id 재발급 — 원본 id와 교집합 없음',
    cloneIds.every((id) => !originalIds.includes(id)),
    `overlap=${cloneIds.filter((id) => originalIds.includes(id)).join(',')}`);
  check('전 자손 id 재발급 — 복제본 내 id 유일', new Set(cloneIds).size === cloneIds.length,
    `unique=${new Set(cloneIds).size} total=${cloneIds.length}`);
  check('테이블 행/셀/셀 프레임/문단 id까지 재발급',
    ['tbl', 'tr-1', 'td-1', 'cell-frame-1', 'cell-para-1'].every((id) => !cloneIds.includes(id)));
  check('구조·내용·기하 보존 (id 제외 deep-equal)',
    JSON.stringify(stripIds(clone)) === JSON.stringify(stripIds(original)));
  check('contentUid 등 콘텐츠 메타데이터 보존', clone.contentUid === 'article-1');
  check('원본 데이터 불변 (변이 없음)', JSON.stringify(original) === originalSnapshot);
  check('깊은 복제 — 자식 배열/노드 참조 공유 없음',
    clone.children !== original.children
    && Array.isArray(clone.children)
    && Array.isArray(original.children)
    && clone.children[0] !== original.children[0]);
  check('문단 내용 보존', collectContents(clone).join('|') === collectContents(original).join('|'),
    `clone=${collectContents(clone).join('|')}`);

  const leaf = cloneFrameDataWithNewIds({ type: 'frame', id: 'leaf-root', left: 0, top: 0, width: 1, height: 1, children: { type: 'text-frame', id: 'leaf-para', content: '단문' } });
  check('단일 자식(text-frame) 경로 — 루트/자식 모두 새 id',
    leaf.id !== 'leaf-root' && leaf.children.id !== 'leaf-para' && leaf.children.id !== leaf.id);
}

// ═══ 브라우저 — 실제 Alt+드래그 ═══

/**
 * 후보 URL이 이 패키지의 Vite 서버인지 검증한다.
 *
 * @param {string} url - 후보 base URL
 * @returns {Promise<boolean>} 검증 페이지 서빙 여부
 */
async function probe(url) {
  try {
    const res = await fetch(`${url}${VERIFY_PAGE}`);
    if (!res.ok) return false;
    const html = await res.text();
    return html.includes('<title>Alt Drag Clone Verify</title>');
  } catch { return false; }
}

/** 스폰한 vite 서버가 응답할 때까지 폴링한다. 최대 30초. */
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
    cwd: pkgRoot,
    stdio: 'pipe',
    shell: true,
  });
  const spawnedUrl = `http://localhost:${BASE_PORT}`;
  if (await waitForServer(spawnedUrl)) {
    baseUrl = spawnedUrl;
  } else {
    server.kill();
    throw new Error(`vite dev server not ready on ${spawnedUrl}`);
  }
}

const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1200, height: 1400 } });
const pageErrors = [];
page.on('pageerror', (err) => pageErrors.push(err.message));
await page.goto(`${baseUrl}${VERIFY_PAGE}`, { waitUntil: 'networkidle' });
await page.waitForFunction(
  () => document.getElementById('ready-flag')?.textContent === 'ALT_CLONE_READY',
  { timeout: 30_000 },
);
await page.waitForTimeout(300);

/** 프레임의 화면 rect를 조회한다. */
const rectOf = (id) => page.evaluate((elId) => {
  const el = document.getElementById(elId);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
}, id);

/**
 * 편집 파이프라인 flush-then-read — 앱의 `readPageDataFlushed`와 동일 계약.
 * `ensureCommitted()`가 건너뛴 편집 중 문단은 `flushRender()`로 동기 커밋한다.
 */
const flushDoc = () => page.evaluate(() => {
  const doc = document.getElementById('doc');
  doc.engine?.ensureCommitted();
  for (const el of doc.querySelectorAll('x-layout-text-frame')) {
    if (typeof el.flushRender === 'function') el.flushRender();
  }
});

/** 문서 상태(전체 id/페이지 자식 id)를 flush 후 조회한다. */
const readState = async () => {
  await flushDoc();
  return page.evaluate(() => {
    const doc = document.getElementById('doc');
    const ids = [];
    const walk = (node) => {
      if (Array.isArray(node)) { for (const child of node) walk(child); return; }
      if (!node || typeof node !== 'object') return;
      if (typeof node.id === 'string') ids.push(node.id);
      if (node.children !== undefined) walk(node.children);
    };
    walk((doc.data.pages ?? []).map((p) => p.children));
    const pageEl = document.getElementById('clone-p1');
    return {
      ids,
      unique: new Set(ids).size === ids.length,
      pageChildren: Array.from(pageEl.children)
        .filter((c) => c.localName === 'x-layout-frame')
        .map((c) => c.id),
      dataChildren: (doc.data.pages?.[0]?.children ?? []).map((c) => c.id),
    };
  });
};

/** 특정 프레임 요소의 데이터 서브트리에서 id 목록을 flush 후 수집한다. */
const subtreeIds = async (id) => {
  await flushDoc();
  return page.evaluate((elId) => {
    const el = document.getElementById(elId);
    if (!el) return null;
    const ids = [];
    const contents = [];
    const walk = (node) => {
      if (Array.isArray(node)) { for (const child of node) walk(child); return; }
      if (!node || typeof node !== 'object') return;
      if (typeof node.id === 'string') ids.push(node.id);
      if (typeof node.content === 'string') contents.push(node.content);
      if (node.children !== undefined) walk(node.children);
    };
    walk(el.data);
    return { ids, contents };
  }, id);
};

/**
 * Alt를 누른 채 신뢰 마우스 드래그를 수행한다.
 *
 * @param {number} x1 - 시작 x
 * @param {number} y1 - 시작 y
 * @param {number} x2 - 끝 x
 * @param {number} y2 - 끝 y
 */
async function altDrag(x1, y1, x2, y2) {
  await page.keyboard.down('Alt');
  await page.mouse.move(x1, y1);
  await page.mouse.down();
  await page.mouse.move((x1 + x2) / 2, (y1 + y2) / 2, { steps: 4 });
  await page.mouse.move(x2, y2, { steps: 4 });
  await page.waitForTimeout(90);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await page.waitForTimeout(250);
}

/**
 * Alt+드래그 복제 1회를 수행하고 상태 전이를 반환한다.
 *
 * @param {string} frameId - 복제할 프레임 id
 * @param {number} relX - 클릭 지점 x 비율 (자식이 없는 외곽 영역)
 * @param {number} relY - 클릭 지점 y 비율
 * @returns {Promise<object>} before/after 상태와 새 프레임 id 목록
 */
async function altDragClone(frameId, relX, relY) {
  const before = await readState();
  const rect = await rectOf(frameId);
  if (!rect) return { before, after: before, cloneIds: [], rectMissing: true };
  const sx = rect.x + rect.w * relX;
  const sy = rect.y + rect.h * relY;
  await altDrag(sx, sy, sx + 16, sy + 16);
  const after = await readState();
  const cloneIds = after.pageChildren.filter((id) => !before.pageChildren.includes(id));
  return { before, after, cloneIds };
}

await page.evaluate(() => {
  document.getElementById('doc').editManager.layoutEditMode = { type: 'move' };
});

// ═══ 2. 기준선 ═══
console.log('\n[2] 기준선 — 초기 data id 유일');
{
  const s = await readState();
  check('초기 document.data id 유일', s.unique, `total=${s.ids.length}`);
  check('초기 페이지 자식 4개', s.pageChildren.length === 4, JSON.stringify(s.pageChildren));
  check('초기 data ↔ DOM 자식 일치', JSON.stringify(s.dataChildren) === JSON.stringify(s.pageChildren));
}

// ═══ 3. 중첩 frame 복제 — 실제 Alt+드래그 ═══
console.log('\n[3] 중첩 frame Alt+드래그 복제');
let nestedCloneId = null;
{
  const result = await altDragClone('dup-nested', 0.78, 0.78);
  nestedCloneId = result.cloneIds[0] ?? null;
  check('복제본 1개 생성', result.cloneIds.length === 1,
    `clones=${JSON.stringify(result.cloneIds)}`);
  check('document.data id 유일 (전 문서)', result.after.unique,
    `total=${result.after.ids.length} unique=${new Set(result.after.ids).size}`);
  check('data 자식 수 +1', result.after.dataChildren.length === result.before.dataChildren.length + 1);
  check('복제본이 document.data에 반영', nestedCloneId !== null && result.after.dataChildren.includes(nestedCloneId));

  if (nestedCloneId) {
    const originalSubtree = await subtreeIds('dup-nested');
    const cloneSubtree = await subtreeIds(nestedCloneId);
    check('복제본 서브트리 id가 원본과 겹치지 않음',
      cloneSubtree !== null && originalSubtree !== null
      && cloneSubtree.ids.every((id) => !originalSubtree.ids.includes(id)),
      `overlap=${(cloneSubtree?.ids ?? []).filter((id) => (originalSubtree?.ids ?? []).includes(id)).join(',')}`);
    check('복제본 서브트리 id 유일', cloneSubtree !== null
      && new Set(cloneSubtree.ids).size === cloneSubtree.ids.length);
    check('중첩 문단 내용 보존',
      cloneSubtree !== null && originalSubtree !== null
      && cloneSubtree.contents.join('|') === originalSubtree.contents.join('|'),
      `clone="${cloneSubtree?.contents.join('|')}"`);
    check('복제본 DOM id로 조회 가능 (원본과 다른 요소)',
      await page.evaluate((id) => {
        const el = document.getElementById(id);
        return el?.localName === 'x-layout-frame' && el.id === id;
      }, nestedCloneId));
  }
}

// ═══ 4. data 라운드트립 — ID 키 reconcile 병합 방어 ═══
console.log('\n[4] data 라운드트립 후 복제본 보존');
{
  const before = await readState();
  await flushDoc();
  await page.evaluate(async () => {
    const doc = document.getElementById('doc');
    const data = doc.data;
    doc.data = data;
    await doc.render();
  });
  await page.waitForTimeout(300);
  const after = await readState();
  check('라운드트립 후 프레임 수 보존', after.pageChildren.length === before.pageChildren.length,
    `before=${before.pageChildren.length} after=${after.pageChildren.length}`);
  check('라운드트립 후 id 유일', after.unique, `total=${after.ids.length}`);
  check('라운드트립 후 복제본 생존',
    nestedCloneId !== null && after.pageChildren.includes(nestedCloneId)
    && await page.evaluate((id) => document.getElementById(id) !== null, nestedCloneId));
  check('라운드트립 후 data ↔ DOM 일치',
    JSON.stringify(after.dataChildren) === JSON.stringify(after.pageChildren));
}

// ═══ 5. 테이블 포함 프레임 복제 ═══
console.log('\n[5] 테이블(tr/td/셀 프레임) 포함 Alt+드래그 복제');
{
  const result = await altDragClone('dup-table', 0.78, 0.78);
  const cloneId = result.cloneIds[0] ?? null;
  check('테이블 프레임 복제본 1개 생성', result.cloneIds.length === 1,
    `clones=${JSON.stringify(result.cloneIds)}`);
  check('테이블 복제 후 document.data id 유일', result.after.unique,
    `total=${result.after.ids.length}`);
  if (cloneId) {
    const originalSubtree = await subtreeIds('dup-table');
    const cloneSubtree = await subtreeIds(cloneId);
    check('table/tr/td/셀 frame/문단 id 전부 재발급 (원본과 교집합 없음)',
      cloneSubtree !== null && originalSubtree !== null
      && cloneSubtree.ids.every((id) => !originalSubtree.ids.includes(id)),
      `overlap=${(cloneSubtree?.ids ?? []).filter((id) => (originalSubtree?.ids ?? []).includes(id)).join(',')}`);
    check('테이블 구조·셀 내용 보존',
      cloneSubtree !== null && originalSubtree !== null
      && cloneSubtree.contents.join('|') === originalSubtree.contents.join('|'),
      `clone="${cloneSubtree?.contents.join('|')}"`);
    check('복제 테이블의 tr/td id가 새 id (원본 tr/td와 다름)',
      cloneSubtree !== null
      && !cloneSubtree.ids.includes('dup-tbl-tr') && !cloneSubtree.ids.includes('dup-tbl-td-a'));
  }
}

// ═══ 6. 다중 선택 Alt+드래그 복제 ═══
console.log('\n[6] 다중 선택 Alt+드래그 복제');
{
  const selected = await page.evaluate(() => {
    const em = document.getElementById('doc').editManager;
    em.selectLayout(['dup-simple', 'dup-multi']);
    return ['dup-simple', 'dup-multi'].map((id) => document.getElementById(id).hasAttribute('selected'));
  });
  check('다중 선택 2개', selected.every(Boolean), JSON.stringify(selected));

  const result = await altDragClone('dup-simple', 0.5, 0.8);
  check('선택 프레임 2개 모두 복제', result.cloneIds.length === 2,
    `clones=${JSON.stringify(result.cloneIds)}`);
  check('다중 복제 후 document.data id 유일', result.after.unique,
    `total=${result.after.ids.length}`);
  const cloneSubtrees = await Promise.all(result.cloneIds.map((id) => subtreeIds(id)));
  const originSubtrees = await Promise.all(['dup-simple', 'dup-multi'].map((id) => subtreeIds(id)));
  check('다중 복제 — 복제본 서브트리 id가 원본과 겹치지 않음',
    cloneSubtrees.every((sub) => sub !== null && sub.ids.every((id) =>
      !originSubtrees.some((orig) => (orig?.ids ?? []).includes(id)))));
}

check('페이지 런타임 에러 없음', pageErrors.length === 0, pageErrors.join(' | '));

await browser.close();
if (server) server.kill();

console.log(`\n${'='.repeat(60)}`);
console.log(`verify-alt-drag-clone: ${passCount} passed, ${failCount} failed`);
if (failCount > 0) {
  console.log(`FAILED: ${failures.join(', ')}`);
  process.exit(1);
}
console.log('ALL PASS');
