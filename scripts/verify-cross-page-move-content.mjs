/**
 * 걸침 프레임 이동·리사이즈 시 콘텐츠(텍스트/표/이미지 자식) 보존 회귀 (B-14/B-15).
 *
 * 실측 결함(사용자 보고): 페이지간 걸친 텍스트/이미지/표 프레임을 드래그로
 * 이동하면 프레임 자식이 유실되고 라벨이 기본 `프레임`으로 되돌아갔다.
 * 원인은 `_applySpanDrop`/`_applySpanResize`가 `frame.engine.data`(자손 제외
 * raw `_data`)로 인코딩해 `_applySpanPlacement`가 자식 없는 FrameData로
 * 재배치했기 때문(B-14). 소유 면 변경 경로(removeChildData + appendChildData)는
 * 자식 없는 새 프레임을, 동일 소유 면 경로(frame.data =)는 reconcile로 기존
 * 자식을 소거했다. 재검증에서 재부모된 새 frame이 `editable-layout` 속성을
 * 받지 못해 핸들이 사라지는 결함(B-15)도 함께 적발·수정했다.
 *
 * 2차 실측 결함(사용자 보고 — 실지면 63c66c48):
 * - B-16: 걸침 프레임을 소유 면 영역에서 드래그하면 화면이 얼어붙고 이동이
 *   무시됐다(선언 setter는 해석 렌더 사각형인 DOM 상자를 움직이지 못한다).
 *   → 드래그 중 transform 추종 + mouseup 재인코딩으로 수정.
 * - B-17: 재레이아웃 시 `_propagateInheritStyle`이 선언 GC 폭을 전파해
 *   이미지 자식 상자가 소유 면 폭으로 수축했다(편집모드 진입 시 1면 클리핑).
 *   → 해석된 스팬 콘텐츠 폭 전파로 수정.
 * - B-18: 걸침 프레임 드래그 중 단/라인 스냅 프리뷰가 없었다(B-16 transform
 *   추종의 보완) → 커밋과 동일한 인코더+해석기의 스냅 위치를 transform으로 표시.
 * - B-19: 정적 걸침 프레임 이동 시 크기가 변형됐다 — 드롭 인코더가 양끝을
 *   독립적으로 열 경계에 양자화해 단 경계 통과 순간 최대 1단 성장/수축.
 *   → 강체 이동(스냅 시작 + 보존된 종점)으로 수정.
 *
 * 실 마우스 제스처로 검증한다:
 * - A. 동일 소유 면 이동 — 텍스트 자식·라벨·콘텐츠 보존 + 스팬 유지
 * - B. 소유 면 변경 이동(3면 행, +1면 폭) — 재부모 경로에서 자식 보존,
 *      소유 면 전환, 스팬 DOM 폭 > 단일 면(텍스트가 소유 면으로 몰리지 않음)
 * - B2. 재부모된 프레임의 리사이즈 핸들 표시(B-15)
 * - C. 우측 리사이즈 축소(재부모 프레임, 콘텐츠 보유) — descriptor 소거 후에도 자식 보존
 * - D. 표 걸침 프레임 이동(타입 라벨 그랩) — 표·셀 문단 보존
 * - E. 이미지 걸침 프레임 이동(타입 라벨 그랩) — 이미지 보존 + 자식 상자 스팬 폭 유지
 * - F. 이미지 소유 면 몸체 그랩 드래그(B-16) — 실제 이동 발생
 * - G. 재레이아웃 시 자식 상자 수축 없음(B-17)
 * - H. 드래그 중 단/라인 스냅 프리뷰 + 커밋≡프리뷰 + 크기 불변(B-18/B-19)
 * - I. 1단 평행이동 — (left,destWidth) 동반 시프트, 렌더 폭 동일(B-19)
 * - J/K. 우측·좌측 완전 이동 — 걸침 해소(수렴) 순간의 스냅 연속(B-20)
 * - L. 비걸침 프레임 면 경계 드래그 — 전환될 스팬 배치 프리뷰 + 커밋 전환(B-21)
 * - M. 단 수 상이 면(4단) 이동 — 프리뷰에 해당 면 단 너비 적용(B-21)
 * - N. 비걸침 프레임의 타 면 착지(한 면 안) — 프리뷰에 대상 면 단 크기 적용(B-22)
 * - O. 타 면 드래그 중 단 전진 — outside 진입 앵커 부패로 스킵/고정 없음(B-23)
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-move-content.mjs
 * ```
 */
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');
const BASE_PORT = 5229;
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

const TEXT = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허';
const CELL_TEXT = '표셀내용표셀내용';
const IMG_DATA_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

async function boot(page) {
  return page.evaluate(async ({ TEXT, CELL_TEXT, IMG_DATA_URI }) => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    document.querySelectorAll('x-layout-document').forEach(el => el.remove());
    const docEl = document.createElement('x-layout-document');
    docEl.id = 'xcm-doc';
    document.body.appendChild(docEl);
    docEl.crossPageSpan = true;
    const mkPage = (n, children, columns = 6) => ({
      id: `xcm-p${n}`, pageNumber: n, width: 190, height: 260, columns, gap: 3,
      paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 }, children,
    });
    const spanFrame = (id, top, children) => ({
      type: 'frame', id, left: 2, top, width: 4, height: 8, zIndex: 1,
      crossPage: { direction: 'next', destCount: 1, destWidth: 3 },
      children,
    });
    docEl.data = {
      id: 'xcm-doc',
      width: 190, height: 260, columns: 6, gap: 3,
      spreadPages: 3, pageStart: 'left',
      paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
      textStyle: { fontSize: 4 },
      pages: [
        mkPage(1, [
          spanFrame('xcm-span', 2, { type: 'text-frame', id: 'xcm-text', content: TEXT }),
          spanFrame('xcm-span-tbl', 12, {
            type: 'table', id: 'xcm-table',
            children: [{
              type: 'tr', height: 6,
              children: [{
                type: 'td',
                children: [{
                  type: 'frame', id: 'xcm-cell-frame', left: 0, top: 0, width: 1, height: 1,
                  children: { type: 'text-frame', id: 'xcm-cell-text', content: CELL_TEXT },
                }],
              }],
            }],
          }),
          spanFrame('xcm-span-img', 22, {
            type: 'image', id: 'xcm-img', url: IMG_DATA_URI,
            objectFit: 'none', x: 0, y: 0, width: 60, height: 30,
          }),
          // 수렴 가능한 좁은 스팬(1단+1단 ≈ 71.7mm < 면 폭) — 우측/좌측 완전 이동 검증
          {
            type: 'frame', id: 'xcm-span-nl', left: 5, top: 32, width: 1, height: 6, zIndex: 1,
            crossPage: { direction: 'next', destCount: 1, destWidth: 1 },
            children: { type: 'text-frame', id: 'xcm-nl-text', content: CELL_TEXT },
          },
          {
            type: 'frame', id: 'xcm-span-nr', left: 5, top: 40, width: 1, height: 6, zIndex: 1,
            crossPage: { direction: 'next', destCount: 1, destWidth: 1 },
            children: { type: 'text-frame', id: 'xcm-nr-text', content: CELL_TEXT },
          },
          // 비걸침 정적 프레임 — 면 경계 드래그 시 스팬 전환 검증(B-21). p3는 4단(단 너비 상이).
          {
            type: 'frame', id: 'xcm-plain', left: 4, top: 48, width: 2, height: 4, zIndex: 1,
            children: { type: 'text-frame', id: 'xcm-plain-text', content: CELL_TEXT },
          },
        ]),
      mkPage(2, [
        // 비걸침 정적 프레임(p2 소속) — 단 수 상이 면(p3 4단) 착지 프리뷰 검증(B-22)
        {
          type: 'frame', id: 'xcm-plain2', left: 0, top: 2, width: 2, height: 4, zIndex: 1,
          children: { type: 'text-frame', id: 'xcm-plain2-text', content: CELL_TEXT },
        },
      ]),
      mkPage(3, [], 4),
      ],
    };
    await docEl.render();
    await sleep(500);
    return { ppm: docEl.ppm };
  }, { TEXT, CELL_TEXT, IMG_DATA_URI });
}

function snap(page) {
  return page.evaluate(() => {
    const docEl = document.getElementById('xcm-doc');
    const grab = (id) => {
      const frame = docEl.querySelector(`x-layout-frame#${id}`);
      if (!frame) return { found: false };
      const label = frame.shadowRoot?.querySelector('.type-label span')?.textContent ?? null;
      const textFrames = [...frame.querySelectorAll('x-layout-text-frame')];
      const r = frame.getBoundingClientRect();
      return {
        found: true,
        ownerId: frame.parentElement?.id ?? null,
        spanAlive: !!frame.engine?.crossPageSpan,
        descriptor: frame.engine?.data?.crossPage ?? null,
        label,
        textFrameCount: textFrames.length,
        textLens: textFrames.map(t => t.engine?.textContent?.length ?? -1),
        hasTable: !!frame.querySelector('x-layout-table'),
        hasImage: !!frame.querySelector('x-layout-image'),
        childBoxMm: (() => {
          const el = frame.querySelector(':scope > x-layout-image, :scope > x-layout-table, :scope > x-layout-text-frame');
          return el ? el.getBoundingClientRect().width / docEl.ppm : null;
        })(),
        domWidthMm: r.width / docEl.ppm,
        rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
      };
    };
    return { text: grab('xcm-span'), table: grab('xcm-span-tbl'), image: grab('xcm-span-img'), narrowL: grab('xcm-span-nl'), narrowR: grab('xcm-span-nr'), plain: grab('xcm-plain'), plain2: grab('xcm-plain2') };
  });
}

/** 드래그 중 상자(px) — transform/inline 프리뷰의 스냅 확인용. */
function frameRect(page, id) {
  return page.evaluate((id) => {
    const r = document.querySelector(`x-layout-frame#${id}`).getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, right: r.right };
  }, id);
}

/** 지점의 페이지 로컬 mm 좌표가 열 시작(x1)에 정렬됐는지(±tolMm) 검사한다. */
function columnAlignment(page, pageId, leftPx, tolMm) {
  return page.evaluate(({ pageId, leftPx, tolMm }) => {
    const docEl = document.getElementById('xcm-doc');
    const pageEl = docEl.querySelector(`x-layout-page#${pageId}`);
    const pr = pageEl.getBoundingClientRect();
    const pxPerMm = pr.width / (pageEl.engine?.data.width ?? 190);
    const localMm = (leftPx - pr.left) / pxPerMm;
    const x1s = pageEl.model.columnCoords.map(c => c.x1);
    const nearest = Math.min(...x1s.map(x => Math.abs(x - localMm)));
    return { localMm, nearest, aligned: nearest <= tolMm };
  }, { pageId, leftPx, tolMm });
}

async function drag(page, x, y, dx, dy, steps = 8) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: Math.ceil(steps / 2) });
  await page.mouse.move(x + dx, y + dy, { steps });
  await page.mouse.up();
  await page.waitForTimeout(450);
}

/**
 * 선택 후 노출되는 타입 라벨(프레임 그랩 핸들)의 좌표를 구한다.
 * 표·이미지 몸체는 자식 요소가 mousedown을 삼키므로 라벨로 그랩한다.
 */
function labelGrabPoint(page, id) {
  return page.evaluate((id) => {
    const docEl = document.getElementById('xcm-doc');
    const f = docEl.querySelector(`x-layout-frame#${id}`);
    docEl.editManager.selectLayout(f);
    const lr = f.shadowRoot.querySelector('.type-label').getBoundingClientRect();
    return { lx: lr.left + 10, ly: lr.top + lr.height / 2, visible: lr.width > 0 };
  }, id);
}

try {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', err => { pageErrors.push(err.message); console.error('[pageerror]', err.message); });
  await page.setViewportSize({ width: 2200, height: 1200 });
  await page.goto(`${baseUrl}/examples/bench.html?_=${Date.now()}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.title === 'BENCH_READY', { timeout: 30_000 });

  await boot(page);
  // 이동 제스처 게이트 — move 모드 없이는 mousedown이 드래그를 시작하지 않아
  // 시나리오가 공허하게 통과한다(재발 방지: A/B/D/E에 위치 이동 단언 포함).
  await page.evaluate(() => {
    document.getElementById('xcm-doc').editManager.layoutEditMode = { type: 'move' };
  });

  const pageRects = await page.evaluate(() => {
    return [...document.getElementById('xcm-doc').querySelectorAll('x-layout-page')].map(el => {
      const r = el.getBoundingClientRect();
      return { id: el.id, left: r.left, right: r.right, width: r.width };
    });
  });
  const p1 = pageRects.find(r => r.id === 'xcm-p1');
  const p2 = pageRects.find(r => r.id === 'xcm-p2');
  const pageWidthPx = p2.left - p1.left;

  const base = await snap(page);
  check('초기: 텍스트 스팬 해석', base.text.found === true && base.text.spanAlive === true && base.text.ownerId === 'xcm-p1');
  check('초기: 텍스트 자식·라벨', base.text.textFrameCount === 1 && base.text.label === '텍스트' && base.text.textLens[0] === TEXT.length, `label=${base.text.label} len=${base.text.textLens[0]}`);
  check('초기: 표 스팬 해석·라벨', base.table.found === true && base.table.spanAlive === true && base.table.label === '표' && base.table.hasTable === true);
  check('초기: 이미지 스팬 해석·라벨', base.image.found === true && base.image.spanAlive === true && base.image.label === '이미지' && base.image.hasImage === true);

  // ── A. 동일 소유 면 이동 (frame.data = 재배치 경로) ──
  await drag(page, base.text.rect.left + 30, base.text.rect.top + 12, 15, 25);
  const afterA = await snap(page);
  check('A: 드래그 실제 발생 (위치 이동)', Math.abs(afterA.text.rect.top - base.text.rect.top) > 2 || Math.abs(afterA.text.rect.left - base.text.rect.left) > 2, `dTop=${(afterA.text.rect.top - base.text.rect.top).toFixed(1)}px dLeft=${(afterA.text.rect.left - base.text.rect.left).toFixed(1)}px`);
  check('A: 이동 후 스팬 유지 (부작용 소거 없음)', afterA.text.spanAlive === true && afterA.text.descriptor?.destCount === 1, JSON.stringify(afterA.text.descriptor));
  check('A: 이동 후 텍스트 자식 유실 없음', afterA.text.textFrameCount === 1 && afterA.text.textLens[0] === TEXT.length, `frames=${afterA.text.textFrameCount} len=${afterA.text.textLens[0]}`);
  check('A: 이동 후 라벨 = 텍스트 (기본 프레임 회귀 없음)', afterA.text.label === '텍스트', `label=${afterA.text.label}`);

  // ── B. 소유 면 변경 이동 (removeChildData + appendChildData 재부모 경로) ──
  const b0 = (await snap(page)).text;
  await drag(page, b0.rect.left + 30, b0.rect.top + 12, pageWidthPx, 20, 12);
  const afterB = await snap(page);
  check('B: 소유 면 전환 (p1 → p2)', afterB.text.ownerId === 'xcm-p2', `owner=${afterB.text.ownerId}`);
  check('B: 재부모 후에도 스팬 유지', afterB.text.spanAlive === true && afterB.text.descriptor?.destCount === 1, JSON.stringify(afterB.text.descriptor));
  check('B: 재부모 후 텍스트 자식 유실 없음', afterB.text.textFrameCount === 1 && afterB.text.textLens[0] === TEXT.length, `frames=${afterB.text.textFrameCount} len=${afterB.text.textLens[0]}`);
  check('B: 재부모 후 라벨 = 텍스트', afterB.text.label === '텍스트', `label=${afterB.text.label}`);
  check('B: 스팬 DOM 폭 > 단일 면 (텍스트가 소유 면으로 몰리지 않음)', afterB.text.domWidthMm > 190, `w=${afterB.text.domWidthMm.toFixed(1)}mm`);

  // ── B2. 재부모된 프레임의 리사이즈 핸들 표시 (B-15) ──
  const handleInfo = await page.evaluate(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const docEl = document.getElementById('xcm-doc');
    const em = docEl.editManager;
    em.layoutEditMode = { type: 'move' };
    const span = docEl.querySelector('x-layout-frame#xcm-span');
    em.selectLayout(span);
    await sleep(200);
    const handle = span.shadowRoot?.querySelector('.resize-handle[data-handle="right"]');
    if (!handle) return { ok: false, why: 'no-handle' };
    const hr = handle.getBoundingClientRect();
    const display = getComputedStyle(handle).display;
    return { ok: display !== 'none' && hr.width > 0, display, w: hr.width, hx: hr.left + hr.width / 2, hy: hr.top + hr.height / 2 };
  });
  check('B2: 재부모된 프레임 리사이즈 핸들 표시 (B-15)', handleInfo.ok === true, `display=${handleInfo.display} w=${handleInfo.w}`);

  // ── C. 우측 리사이즈 축소 (재부모 프레임, 콘텐츠 보유) → descriptor 소거 ──
  if (handleInfo.ok) {
    const frameNow = (await snap(page)).text;
    const shrinkX = Math.min(p2.right - 40, frameNow.rect.left + (p2.right - frameNow.rect.left) / 2);
    await page.mouse.move(handleInfo.hx, handleInfo.hy);
    await page.mouse.down();
    await page.mouse.move((handleInfo.hx + shrinkX) / 2, handleInfo.hy, { steps: 4 });
    await page.mouse.move(shrinkX, handleInfo.hy, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(450);
    const afterC = await snap(page);
    check('C: 축소 → descriptor 소거', afterC.text.descriptor === null && afterC.text.spanAlive === false, JSON.stringify(afterC.text.descriptor));
    check('C: 축소 후 텍스트 자식 유실 없음', afterC.text.textFrameCount === 1 && afterC.text.textLens[0] === TEXT.length, `frames=${afterC.text.textFrameCount} len=${afterC.text.textLens[0]}`);
    check('C: 축소 후 라벨 = 텍스트', afterC.text.label === '텍스트', `label=${afterC.text.label}`);
  }

  // ── D. 표 걸침 프레임 이동 (타입 라벨 그랩) ──
  const d0 = (await snap(page)).table;
  const dGrab = await labelGrabPoint(page, 'xcm-span-tbl');
  check('D: 표 라벨 노출', dGrab.visible === true, `visible=${dGrab.visible}`);
  await drag(page, dGrab.lx, dGrab.ly, 15, 25);
  const afterD = await snap(page);
  check('D: 드래그 실제 발생 (위치 이동)', Math.abs(afterD.table.rect.top - d0.rect.top) > 2 || Math.abs(afterD.table.rect.left - d0.rect.left) > 2, `dTop=${(afterD.table.rect.top - d0.rect.top).toFixed(1)}px dLeft=${(afterD.table.rect.left - d0.rect.left).toFixed(1)}px`);
  check('D: 표 스팬 이동 후 표 자식 유실 없음', afterD.table.hasTable === true && afterD.table.spanAlive === true, `table=${afterD.table.hasTable} alive=${afterD.table.spanAlive}`);
  check('D: 표 이동 후 셀 문단 보존·라벨 = 표', afterD.table.textFrameCount === 1 && afterD.table.textLens[0] === CELL_TEXT.length && afterD.table.label === '표', `tf=${afterD.table.textFrameCount} len=${afterD.table.textLens[0]} label=${afterD.table.label}`);

  // ── E. 이미지 걸침 프레임 이동 (타입 라벨 그랩) ──
  const e0 = (await snap(page)).image;
  const eGrab = await labelGrabPoint(page, 'xcm-span-img');
  await drag(page, eGrab.lx, eGrab.ly, 15, 25);
  const afterE = await snap(page);
  check('E: 드래그 실제 발생 (위치 이동)', Math.abs(afterE.image.rect.top - e0.rect.top) > 2 || Math.abs(afterE.image.rect.left - e0.rect.left) > 2, `dTop=${(afterE.image.rect.top - e0.rect.top).toFixed(1)}px dLeft=${(afterE.image.rect.left - e0.rect.left).toFixed(1)}px`);
  check('E: 이미지 스팬 이동 후 이미지 자식 유실 없음', afterE.image.hasImage === true && afterE.image.spanAlive === true, `img=${afterE.image.hasImage} alive=${afterE.image.spanAlive}`);
  check('E: 이미지 이동 후 라벨 = 이미지', afterE.image.label === '이미지', `label=${afterE.image.label}`);
  check('E: 이미지 이동 후 자식 상자 스팬 폭 유지 (B-17)', afterE.image.childBoxMm > 190, `childBox=${afterE.image.childBoxMm?.toFixed(1)}mm`)

  // ── F. 소유 면(1면) 몸체 그랩 드래그 — 사용자 보고: 소유 면 영역에서 이동 불가(B-16) ──
  const f0 = (await snap(page)).image;
  await drag(page, f0.rect.left + 15, f0.rect.top + 15, 15, 25);
  const afterF = await snap(page);
  check('F: 소유 면 몸체 그랩 이동 (B-16)', afterF.image.rect.top - f0.rect.top > 2, `dTop=${(afterF.image.rect.top - f0.rect.top).toFixed(1)}px (수직 이동 필수 — stale-rect 재인코딩의 환상 좌단 점프는 dTop=0)`);
  check('F: 이동 후 이미지·스팬 유지', afterF.image.hasImage === true && afterF.image.spanAlive === true && afterF.image.label === '이미지', `img=${afterF.image.hasImage} alive=${afterF.image.spanAlive} label=${afterF.image.label}`);

  // ── G. 재레이아웃 시 자식 상자 수축 없음 (B-17) ──
  const g0 = await snap(page);
  await page.evaluate(() => {
    for (const id of ['xcm-span', 'xcm-span-tbl', 'xcm-span-img']) {
      document.getElementById('xcm-doc').querySelector(`x-layout-frame#${id}`)?.layout();
    }
  });
  await page.waitForTimeout(150);
  const g1 = await snap(page);
  check('G: 재레이아웃 후 텍스트 자식 상자 불변', Math.abs((g1.text.childBoxMm ?? 0) - (g0.text.childBoxMm ?? 0)) < 0.5, `${g0.text.childBoxMm?.toFixed(1)} → ${g1.text.childBoxMm?.toFixed(1)}mm`);
  check('G: 재레이아웃 후 표 자식 상자 불변', Math.abs((g1.table.childBoxMm ?? 0) - (g0.table.childBoxMm ?? 0)) < 0.5, `${g0.table.childBoxMm?.toFixed(1)} → ${g1.table.childBoxMm?.toFixed(1)}mm`);
  check('G: 재레이아웃 후 이미지 자식 상자 불변 (스팬 폭 유지)', Math.abs((g1.image.childBoxMm ?? 0) - (g0.image.childBoxMm ?? 0)) < 0.5 && g1.image.childBoxMm > 190, `${g0.image.childBoxMm?.toFixed(1)} → ${g1.image.childBoxMm?.toFixed(1)}mm`);

  // ── H. 드래그 중 단/라인 스냅 프리뷰 (B-18) ──
  const h0 = (await snap(page)).image;
  const hMetrics = await page.evaluate(() => {
    const docEl = document.getElementById('xcm-doc');
    const span = docEl.querySelector('x-layout-frame#xcm-span-img');
    const model = span.parentModel;
    const pageRect = span.closest('x-layout-page').getBoundingClientRect();
    return {
      lineHeightMm: model.lineHeight,
      colPitchMm: model.columnCoords[1].x1 - model.columnCoords[0].x1,
      pxPerMm: pageRect.width / 190,
    };
  });
  const linePx = hMetrics.lineHeightMm * hMetrics.pxPerMm;
  const colPx = hMetrics.colPitchMm * hMetrics.pxPerMm;
  const grabH = { x: h0.rect.left + 15, y: h0.rect.top + 15 };
  await page.mouse.move(grabH.x, grabH.y);
  await page.mouse.down();
  await page.mouse.move(grabH.x + 40, grabH.y + 29, { steps: 6 });
  await page.waitForTimeout(80);
  const mid = await page.evaluate(() => {
    const r = document.querySelector('x-layout-frame#xcm-span-img').getBoundingClientRect();
    return { left: r.left, top: r.top };
  });
  await page.mouse.up();
  await page.waitForTimeout(450);
  const afterH = (await snap(page)).image;
  const kTop = (mid.top - h0.rect.top) / linePx;
  const kLeft = (mid.left - h0.rect.left) / colPx;
  check('H: 드래그 중 수직 라인 스냅 (B-18)', Math.abs(kTop - Math.round(kTop)) < 0.15, `kTop=${kTop.toFixed(2)} (라인 피치 정수배)`);
  check('H: 드래그 중 수평 단 스냅 (B-18)', Math.abs(kLeft - Math.round(kLeft)) < 0.15, `kLeft=${kLeft.toFixed(2)} (단 피치 정수배)`);
  check('H: 커밋 ≡ 프리뷰 (스냅 위치 그대로 확정)', Math.abs(afterH.rect.top - mid.top) < 0.6 && Math.abs(afterH.rect.left - mid.left) < 0.6, `top ${mid.top.toFixed(1)} → ${afterH.rect.top.toFixed(1)} / left ${mid.left.toFixed(1)} → ${afterH.rect.left.toFixed(1)}`);
  check('H: 이동 후 크기 불변 (B-19)', afterH.descriptor?.destWidth === h0.descriptor?.destWidth && Math.abs(afterH.domWidthMm - h0.domWidthMm) < 1.5, `destWidth ${h0.descriptor?.destWidth}→${afterH.descriptor?.destWidth} / w ${h0.domWidthMm.toFixed(1)}→${afterH.domWidthMm.toFixed(1)}mm`);

  // ── I. 1단 평행이동 — 크기 불변 시프트 (B-19) ──
  const i0 = (await snap(page)).image;
  await drag(page, i0.rect.left + 15, i0.rect.top + 15, Math.round(colPx), 0, 10);
  const afterI = (await snap(page)).image;
  check('I: 1단 평행이동 → (left,destWidth) 동반 시프트', afterI.descriptor?.destWidth === (i0.descriptor?.destWidth ?? 0) + 1 && afterI.spanAlive === true, `destWidth ${i0.descriptor?.destWidth}→${afterI.descriptor?.destWidth} alive=${afterI.spanAlive}`);
  check('I: 1단 평행이동 → 렌더 폭 동일 (강체)', Math.abs(afterI.domWidthMm - i0.domWidthMm) < 1.5, `${i0.domWidthMm.toFixed(1)}→${afterI.domWidthMm.toFixed(1)}mm`);
  check('I: 1단 평행이동 → 실제 이동', Math.abs(afterI.rect.left - i0.rect.left) > colPx - 6, `dLeft=${(afterI.rect.left - i0.rect.left).toFixed(1)}px (pitch=${colPx.toFixed(1)}px)`);
  check('I: 1단 평행이동 → 이미지 자식 유지', afterI.hasImage === true && afterI.label === '이미지', `img=${afterI.hasImage} label=${afterI.label}`);

  // ── J. 우측 완전 이동 — 걸침 해소 순간의 스냅 (B-20) ──
  const j0 = (await snap(page)).narrowL;
  await page.mouse.move(j0.rect.left + 10, j0.rect.top + 10);
  await page.mouse.down();
  await page.mouse.move(j0.rect.left + 200, j0.rect.top + 10, { steps: 6 });
  await page.mouse.move(j0.rect.left + 400, j0.rect.top + 10, { steps: 8 });
  await page.waitForTimeout(80);
  const midJ = await frameRect(page, 'xcm-span-nl');
  await page.mouse.up();
  await page.waitForTimeout(450);
  const afterJ = (await snap(page)).narrowL;
  const alignJ = await columnAlignment(page, 'xcm-p2', midJ.left, 1);
  check('J: 걸침 해소 구간 드래그 중 단 스냅 (B-20)', alignJ.aligned === true, `p2 로컬 ${alignJ.localMm.toFixed(1)}mm — 최근접 열 x1까지 ${alignJ.nearest.toFixed(2)}mm`);
  check('J: 커밋 ≡ 프리뷰', Math.abs(afterJ.rect.left - midJ.left) < 0.6 && Math.abs(afterJ.rect.top - midJ.top) < 0.6, `left ${midJ.left.toFixed(1)} → ${afterJ.rect.left.toFixed(1)}`);
  check('J: 걸침 해소 → descriptor 소거(명시적 전환)', afterJ.spanAlive === false && afterJ.descriptor === null, JSON.stringify(afterJ.descriptor));
  check('J: 소유 면 전환 (p1 → p2)', afterJ.ownerId === 'xcm-p2', `owner=${afterJ.ownerId}`);
  check('J: 수렴 후 콘텐츠·라벨 보존', afterJ.textFrameCount === 1 && afterJ.textLens[0] === CELL_TEXT.length && afterJ.label === '텍스트', `tf=${afterJ.textFrameCount} len=${afterJ.textLens[0]} label=${afterJ.label}`);
  check('J: 수렴 후 크기 — 단 피치 이내 보존', Math.abs(afterJ.domWidthMm - j0.domWidthMm) < 28.83, `${j0.domWidthMm.toFixed(1)}→${afterJ.domWidthMm.toFixed(1)}mm`);

  // ── K. 좌측 완전 이동 — 걸침 해소 순간의 스냅 (B-20) ──
  const k0 = (await snap(page)).narrowR;
  await page.mouse.move(k0.rect.left + 10, k0.rect.top + 10);
  await page.mouse.down();
  await page.mouse.move(k0.rect.left - 120, k0.rect.top + 10, { steps: 5 });
  await page.mouse.move(k0.rect.left - 240, k0.rect.top + 10, { steps: 6 });
  await page.waitForTimeout(80);
  const midK = await frameRect(page, 'xcm-span-nr');
  await page.mouse.up();
  await page.waitForTimeout(450);
  const afterK = (await snap(page)).narrowR;
  const alignK = await columnAlignment(page, 'xcm-p1', midK.left, 1);
  check('K: 걸침 해소 구간 드래그 중 단 스냅 — 좌측 (B-20)', alignK.aligned === true, `p1 로컬 ${alignK.localMm.toFixed(1)}mm — 최근접 열 x1까지 ${alignK.nearest.toFixed(2)}mm`);
  check('K: 커밋 ≡ 프리뷰', Math.abs(afterK.rect.left - midK.left) < 0.6 && Math.abs(afterK.rect.top - midK.top) < 0.6, `left ${midK.left.toFixed(1)} → ${afterK.rect.left.toFixed(1)}`);
  check('K: 걸침 해소 → descriptor 소거(명시적 전환)', afterK.spanAlive === false && afterK.descriptor === null, JSON.stringify(afterK.descriptor));
  check('K: 소유 면 유지 (p1)', afterK.ownerId === 'xcm-p1', `owner=${afterK.ownerId}`);
  check('K: 수렴 후 콘텐츠·라벨 보존', afterK.textFrameCount === 1 && afterK.textLens[0] === CELL_TEXT.length && afterK.label === '텍스트', `tf=${afterK.textFrameCount} len=${afterK.textLens[0]} label=${afterK.label}`);

  // ── L. 비걸침 프레임 면 경계 드래그 → 스팬 전환 프리뷰 (B-21) ──
  const l0 = (await snap(page)).plain;
  await page.mouse.move(l0.rect.right - 10, l0.rect.top + 10);
  await page.mouse.down();
  await page.mouse.move(l0.rect.right + 65, l0.rect.top + 10, { steps: 5 });
  await page.mouse.move(l0.rect.right + 140, l0.rect.top + 10, { steps: 6 });
  await page.waitForTimeout(80);
  const midL = await frameRect(page, 'xcm-plain');
  await page.mouse.up();
  await page.waitForTimeout(450);
  const afterL = (await snap(page)).plain;
  const midLWmm = midL.width / hMetrics.pxPerMm;
  check('L: 상자가 면 경계 통과 프리뷰', midL.right > p1.right - 2, `right=${midL.right.toFixed(0)} > p1.right=${p1.right.toFixed(0)}`);
  check('L: 드래그 중 전환될 스팬 폭 프리뷰 (해당 면 단 너비)', Math.abs(midLWmm - afterL.domWidthMm) < 1.5, `mid=${midLWmm.toFixed(1)}mm commit=${afterL.domWidthMm.toFixed(1)}mm`);
  check('L: 커밋 ≡ 프리뷰 (위치)', Math.abs(afterL.rect.left - midL.left) < 0.6 && Math.abs(afterL.rect.top - midL.top) < 0.6, `left ${midL.left.toFixed(1)} → ${afterL.rect.left.toFixed(1)}`);
  check('L: 스팬 전환 (descriptor 생성)', afterL.spanAlive === true && afterL.descriptor?.destCount === 1, JSON.stringify(afterL.descriptor));
  check('L: 전환 후 콘텐츠·라벨 보존', afterL.textFrameCount === 1 && afterL.textLens[0] === CELL_TEXT.length && afterL.label === '텍스트', `tf=${afterL.textFrameCount} len=${afterL.textLens[0]} label=${afterL.label}`);

  // ── M. 단 수 상이 면(4단 p3)으로의 이동 — 프리뷰에 해당 면 단 너비 적용 (B-21) ──
  const m0 = (await snap(page)).image;
  await page.mouse.move(m0.rect.left + 15, m0.rect.top + 10);
  await page.mouse.down();
  await page.mouse.move(m0.rect.left + 15 + pageWidthPx / 2, m0.rect.top + 10, { steps: 6 });
  await page.mouse.move(m0.rect.left + 15 + pageWidthPx, m0.rect.top + 10, { steps: 6 });
  await page.waitForTimeout(80);
  const midM = await frameRect(page, 'xcm-span-img');
  await page.mouse.up();
  await page.waitForTimeout(450);
  const afterM = (await snap(page)).image;
  const midMWmm = midM.width / hMetrics.pxPerMm;
  check('M: 프리뷰 폭 ≡ 커밋 폭 (해당 면 단 너비)', Math.abs(midMWmm - afterM.domWidthMm) < 1.5, `mid=${midMWmm.toFixed(1)}mm commit=${afterM.domWidthMm.toFixed(1)}mm`);
  check('M: 4단 p3 그리드 반영 — 폭이 원본과 상이 (그리드 적응)', Math.abs(afterM.domWidthMm - m0.domWidthMm) > 2, `${m0.domWidthMm.toFixed(1)} → ${afterM.domWidthMm.toFixed(1)}mm`);
  check('M: 소유 면 전환 (p1 → p2)', afterM.ownerId === 'xcm-p2', `owner=${afterM.ownerId}`);
  check('M: 스팬 유지·이미지 보존', afterM.spanAlive === true && afterM.hasImage === true && afterM.label === '이미지', `alive=${afterM.spanAlive} img=${afterM.hasImage} label=${afterM.label}`);

  // ── N. 비걸침 프레임 타 면 착지(한 면 안) — 대상 면 단 크기 프리뷰 (B-22) ──
  const n0 = (await snap(page)).plain2;
  await page.mouse.move(n0.rect.right - 10, n0.rect.top + 10);
  await page.mouse.down();
  await page.mouse.move(n0.rect.right + 340, n0.rect.top + 10, { steps: 6 });
  await page.mouse.move(n0.rect.right + 730, n0.rect.top + 10, { steps: 8 });
  await page.waitForTimeout(80);
  const midN = await frameRect(page, 'xcm-plain2');
  await page.mouse.up();
  await page.waitForTimeout(450);
  const afterN = (await snap(page)).plain2;
  const midNWmm = midN.width / hMetrics.pxPerMm;
  check('N: 드래그 중 대상 면(4단) 단 크기 프리뷰', Math.abs(midNWmm - 83.5) < 1.5, `mid=${midNWmm.toFixed(1)}mm (출발 면 6단 2단폭=54.7mm, 4단 2단폭=83.5mm)`);
  check('N: 커밋 ≡ 프리뷰 (폭)', Math.abs(afterN.domWidthMm - midNWmm) < 1.5, `mid=${midNWmm.toFixed(1)} commit=${afterN.domWidthMm.toFixed(1)}mm`);
  check('N: 소유 면 전환 (p2 → p3)', afterN.ownerId === 'xcm-p3', `owner=${afterN.ownerId}`);
  check('N: 비걸침 유지 + 콘텐츠·라벨 보존', afterN.spanAlive === false && afterN.descriptor === null && afterN.textFrameCount === 1 && afterN.textLens[0] === CELL_TEXT.length && afterN.label === '텍스트', `alive=${afterN.spanAlive} tf=${afterN.textFrameCount} len=${afterN.textLens[0]}`);

  // ── O. 타 면 드래그 중 단 전진 — 스킵/고정 없음 (B-23) ──
  const o0 = (await snap(page)).plain2;
  await page.mouse.move(o0.rect.right - 10, o0.rect.top + 10);
  await page.mouse.down();
  await page.mouse.move(o0.rect.right - 210, o0.rect.top + 10, { steps: 5 });
  await page.mouse.move(o0.rect.right - 400, o0.rect.top + 10, { steps: 6 });
  await page.waitForTimeout(80);
  const midO1 = await frameRect(page, 'xcm-plain2');
  await page.mouse.move(o0.rect.right - 600, o0.rect.top + 10, { steps: 5 });
  await page.mouse.move(o0.rect.right - 750, o0.rect.top + 10, { steps: 6 });
  await page.waitForTimeout(80);
  const midO2 = await frameRect(page, 'xcm-plain2');
  await page.mouse.up();
  await page.waitForTimeout(450);
  const afterO = (await snap(page)).plain2;
  const pitchPx = hMetrics.colPitchMm * hMetrics.pxPerMm;
  check('O: 드래그 중 단 전진 — 깊이에 따라 프리뷰 전진 (B-23)', Math.abs(midO2.left - midO1.left) > pitchPx * 0.8, `mid1=${midO1.left.toFixed(0)}px → mid2=${midO2.left.toFixed(0)}px (Δ=${(midO2.left - midO1.left).toFixed(0)}px, pitch=${pitchPx.toFixed(0)}px)`);
  check('O: 커밋 ≡ 최종 프리뷰', Math.abs(afterO.rect.left - midO2.left) < 0.6 && Math.abs(afterO.rect.top - midO2.top) < 0.6, `left ${midO2.left.toFixed(1)} → ${afterO.rect.left.toFixed(1)}`);
  check('O: 착지 — p3 → p2 전환·비걸침 유지·콘텐츠 보존', afterO.ownerId === 'xcm-p2' && afterO.spanAlive === false && afterO.descriptor === null && afterO.textFrameCount === 1 && afterO.textLens[0] === CELL_TEXT.length, `owner=${afterO.ownerId} alive=${afterO.spanAlive} tf=${afterO.textFrameCount} len=${afterO.textLens[0]}`);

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
console.log('=== ALL PASS ===');
