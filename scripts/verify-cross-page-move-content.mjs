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
 * - L2. 걸침 캐치 진입 연속성 — 캐치 구간(스팬 인코딩 remaining<1)에서 상자 전체가 타 면으로 순간이동하지 않고 자유 추종 후 스트래들 프리뷰로 결합(B-31)
 * - M. 단 수 상이 면(4단) 이동 — 프리뷰에 해당 면 단 너비 적용(B-21)
 * - N. 비걸침 프레임의 타 면 착지(한 면 안) — 프리뷰에 대상 면 단 크기 적용(B-22)
 * - O. 타 면 드래그 중 단 전진 — outside 진입 앵커 부패로 스킵/고정 없음(B-23)
 * - P. 왕복 드래그(수렴↔재걸침) — 콘텐츠 폭 불변, 단 수 성장 없음(B-24)
 * - Q. 절대 스팬 왕복 — 선언 mm 폭 그대로 유지(거터 가감 없음, B-24)
 * - R. 단 너비 상이 면(실지면 63c66c48 재현: 6단/5단) 왕복 — 총단수 불변(B-25)
 * - S. 좌향(p2→p1) 실제 제스처 — 커서 지연 무관 걸침 전환 프리뷰·드롭(B-28)
 * - T. 걸침 스팬 드래그→드롭 후 정지 상태 오버랩 회피 — foreign overlay(B-27)
 * - V. 우측 다중면 리사이즈 — spanPlacementOf 다중면 분기 커버리스 갭 표본(§22.14): 프리뷰 ownerPageIndex 정합 + 커밋 descriptor/선언
 * - W. 단일 면 폴백 프리뷰 클램프 — B-35: 선언 초과 높이를 absHeight와 동일 자(contentHeight)로 절단해 프리뷰 ≡ 커밋
 * - AA. 회전 프레임 비걸침→걸침 전환 (b안) — 회전도 descriptor 경로로 스팬 생성·rotation 보존
 * - AB. 회전 프레임 걸침→비걸침 해소 (b안) — 단수 보존(총단수)·rotation 보존
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-move-content.mjs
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
      spreadPages: 3, slotMode: 'positional',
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
          // 왕복 드래그(수렴↔재걸침) 크기 안정성 검증용 2+2 스팬(B-24) —
          // 콘텐츠 폭 109.33mm, 렌더 폭 129.33mm(면 경계 패딩 20mm 포함)
          {
            type: 'frame', id: 'xcm-span-rt', left: 4, top: 42, width: 2, height: 2, zIndex: 1,
            crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
            children: { type: 'text-frame', id: 'xcm-rt-text', content: CELL_TEXT },
          },
          // 절대 스팬 왕복 검증(B-24) — 선언 폭 129.33mm(연속 상자, 거터 20mm 포함),
          // 시작 125.33mm(p1) → 종점 64.67mm(p2), destWidthMm 54.67
          {
            type: 'frame', id: 'xcm-span-abs', position: 'absolute',
            left: 125.33, top: 100, width: 129.33, height: 30, zIndex: 1,
            crossPage: { direction: 'next', destCount: 1, destWidthMm: 54.67 },
            children: { type: 'text-frame', id: 'xcm-abs-text', content: CELL_TEXT },
          },
          // b안 회전 걸침 회귀 — 비걸침 회전 정적 프레임(면 경계 드래그 → 스팬 전환).
          // 회전은 표시 파라미터이므로 비회전(xcm-plain)과 동일하게 descriptor 경로를 탄다.
          {
            type: 'frame', id: 'xcm-rot-plain', left: 4, top: 44, width: 2, height: 4, rotation: 30, zIndex: 1,
            children: { type: 'text-frame', id: 'xcm-rot-plain-text', content: CELL_TEXT },
          },
          // b안 회전 걸침 회귀 — 걸침 회전 정적 프레임(걸침 해소 → 단수 보존).
          {
            type: 'frame', id: 'xcm-rot-span', left: 4, top: 45, width: 2, height: 4, rotation: 30, zIndex: 1,
            crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
            children: { type: 'text-frame', id: 'xcm-rot-span-text', content: CELL_TEXT },
          },
        ]),
      mkPage(2, [
        // 비걸침 정적 프레임(p2 소속) — 단 수 상이 면(p3 4단) 착지 프리뷰 검증(B-22)
        {
          type: 'frame', id: 'xcm-plain2', left: 0, top: 2, width: 2, height: 4, zIndex: 1,
          children: { type: 'text-frame', id: 'xcm-plain2-text', content: CELL_TEXT },
        },
        // 회전 비걸침 정적 프레임(p2 소속) — 회전 × 단 수 상이 면(p3 4단) 착지 프리뷰 검증
        // (회전 중심이 transient 착지 크기로 어긋나지 않는지 — §22.36 회전 보완).
        {
          type: 'frame', id: 'xcm-rot-plain2', left: 0, top: 34, width: 2, height: 4, rotation: 30, zIndex: 1,
          children: { type: 'text-frame', id: 'xcm-rot-plain2-text', content: CELL_TEXT },
        },
        // 비걸침 정적 프레임(p2 플러시 우측 4-5단) — 걸침 캐치 진입 연속성 검증(B-31).
        // 좌단이 col4(remaining=0, 프리뷰 null)에 머무는 캐치 구간에서 타 면 셀
        // 스냅이 우기면 상자 전체가 타 면 1단으로 순간이동한다. p1에는 라인
        // 여지가 없어(top 48-52가 마지막 슬롯) p2→p3 폴드로 동일 구조를 만든다.
        {
          type: 'frame', id: 'xcm-catch', left: 4, top: 10, width: 2, height: 4, zIndex: 1,
          children: { type: 'text-frame', id: 'xcm-catch-text', content: CELL_TEXT },
        },
        // 다중 선택 폴드 드래그 스팬 전환 검증(B-32) — ms-a(0-1단·line 20)·
        // ms-b(동일 좌단·line 26): 동일 dx로 두 상자가 함께 p2|p3 폴드를
        // 스트래들한다(좌단은 같은 열 범위). 타깃도 활성과 동일하게 스팬
        // 커밋을 통과하는지 + 상대 오프셋(6라인) 보존을 단언한다.
        {
          type: 'frame', id: 'xcm-ms-a', left: 0, top: 20, width: 2, height: 4, zIndex: 1,
          children: { type: 'text-frame', id: 'xcm-ms-a-text', content: CELL_TEXT },
        },
        {
          type: 'frame', id: 'xcm-ms-b', left: 0, top: 26, width: 2, height: 4, zIndex: 1,
          children: { type: 'text-frame', id: 'xcm-ms-b-text', content: CELL_TEXT },
        },
        // 우측 그랩 캐치 구간 검증(B-39) — B-31 좌측 그랩과 동일 기하(좌단 col4 →
        // remaining=0)로 그랩점만 우단으로 바꿔 커서가 폴드를 넘는 시그니처를 재현한다.
        {
          type: 'frame', id: 'xcm-catch-r', left: 4, top: 32, width: 2, height: 4, zIndex: 1,
          children: { type: 'text-frame', id: 'xcm-catch-r-text', content: CELL_TEXT },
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
        declaredLeft: frame.left,
        declaredTop: frame.top,
        declaredWidth: frame.width,
        declaredHeight: frame.height,
        rotation: frame.rotation ?? null,
        totalColumns: frame.engine?.crossPageSpan?.totalColumns ?? null,
        rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
      };
    };
    return { text: grab('xcm-span'), table: grab('xcm-span-tbl'), image: grab('xcm-span-img'), narrowL: grab('xcm-span-nl'), narrowR: grab('xcm-span-nr'), plain: grab('xcm-plain'), plain2: grab('xcm-plain2'), rotPlain2: grab('xcm-rot-plain2'), rt: grab('xcm-span-rt'), abs: grab('xcm-span-abs'), catch: grab('xcm-catch'), catchR: grab('xcm-catch-r'), msa: grab('xcm-ms-a'), msb: grab('xcm-ms-b'), rotPlain: grab('xcm-rot-plain'), rotSpan: grab('xcm-rot-span') };
  });
}

/** 드래그 중 상자(px) — transform/inline 프리뷰의 스냅 확인용. */
function frameRect(page, id) {
  return page.evaluate((id) => {
    const r = document.querySelector(`x-layout-frame#${id}`).getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, right: r.right };
  }, id);
}

/** 드래그 중 엔진 착지 폭(mm)과 텍스트 자식 재래핑 폭(mm)을 읽는다. */
function transientContentState(page, id) {
  return page.evaluate((id) => {
    const f = document.getElementById('xcm-doc').querySelector(`x-layout-frame#${id}`);
    const tf = f?.querySelector('x-layout-text-frame');
    const pageEl = f?.closest('x-layout-page');
    const pxPerMm = pageEl ? (pageEl.getBoundingClientRect().width / (pageEl.engine?.data.width ?? 190)) : 1;
    return {
      engineWidthMm: f?.engine?.absWidth ?? -1,
      textWidthMm: tf ? (tf.getBoundingClientRect().width / pxPerMm) : -1,
    };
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
function labelGrabPoint(page, id, docId = 'xcm-doc') {
  return page.evaluate(({ id, docId }) => {
    const docEl = document.getElementById(docId);
    const f = docEl.querySelector(`x-layout-frame#${id}`);
    docEl.editManager.selectLayout(f);
    const lr = f.shadowRoot.querySelector('.type-label').getBoundingClientRect();
    return { lx: lr.left + 10, ly: lr.top + lr.height / 2, visible: lr.width > 0 };
  }, { id, docId });
}

try {
  const browser = await launchBrowser();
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

  // ── L2. 걸침 캐치 진입 연속성 — 캐치 구간 순간이동 없음 (B-31) ──
  // 비걸침 프레임을 우측으로 끌어 걸침으로 전환하려는 제스처에서, 상자 우단만
  // 폴드를 넘은 캐치 구간(좌단 col4 → 스팬 인코딩 remaining=0 → 프리뷰 null)에
  // 타깃 면 셀 스냅이 우기면 상자 전체가 타 면 1단으로 순간이동했다가 좌단이
  // 걸침 가능 단(col5)에 도달해야 스트래들로 돌아온다 — 커밋(커서·상자좌단이
  // 소유 면 위 → 잔류 no-op)과 어긋나는 프리뷰 ≢ 커밋 위반. 게이트: 커서와
  // 상자 좌단이 모두 소유 면 위면 자유 추종 transform만 보인다. 라벨 그랩
  // (좌측)으로 커서가 캐치 구간 내내 소유 면에 남게 한다 — 우측 그랩이면
  // 커서가 폴드를 넘어 게이트가 정당히 열린다(그 제스처는 S/N이 소유).
  // 픽스처: xcm-catch(p2 플러시 우측 4-5단) → p2|p3 폴드.
  const p3 = pageRects.find(r => r.id === 'xcm-p3');
  const l2g = await labelGrabPoint(page, 'xcm-catch');
  const l2ppm = hMetrics.pxPerMm;
  const l2samples = [];
  await page.mouse.move(l2g.lx, l2g.ly);
  await page.mouse.down();
  for (let dxmm = 2; dxmm <= 26; dxmm += 2) {
    await page.mouse.move(l2g.lx + dxmm * l2ppm, l2g.ly);
    await page.evaluate(() => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res))));
    if (dxmm >= 12) l2samples.push({ dx: dxmm, rect: await frameRect(page, 'xcm-catch') });
  }
  const l2teleport = l2samples.filter(s => s.rect.left >= p3.left - 2);
  check('L2: 캐치 구간 순간이동 없음 — 상자 전체가 타 면으로 가지 않음 (B-31)',
    l2samples.length > 0 && l2teleport.length === 0,
    `samples=${l2samples.length} teleport=${l2teleport.length} first=${(l2samples[0]?.rect.left ?? 0).toFixed(0)}px last=${(l2samples[l2samples.length - 1]?.rect.left ?? 0).toFixed(0)}px fold=${p3.left.toFixed(0)}px`);
  const l2driftMm = (l2samples[l2samples.length - 1].rect.left - l2samples[0].rect.left) / l2ppm;
  check('L2: 캐치 구간 자유 추종 — 상자가 커서를 따라 연속 이동',
    l2driftMm > 6 && l2driftMm < 20,
    `drift=${l2driftMm.toFixed(1)}mm (커서 Δ14mm, 폴드 진입 앵커 이후 1:1)`);
  await page.mouse.move(l2g.lx + 31 * l2ppm, l2g.ly);
  await page.waitForTimeout(80);
  const midL2 = await frameRect(page, 'xcm-catch');
  const midL2Wmm = midL2.width / l2ppm;
  check('L2: 캐치 돌파 — 스트래들 프리뷰 결합(총단수 폭 관통)',
    midL2Wmm > 65 && midL2.right > p3.left + 10 * l2ppm && midL2.left < p3.left,
    `w=${midL2Wmm.toFixed(1)}mm left=${(midL2.left / l2ppm).toFixed(1)}mm right=${(midL2.right / l2ppm).toFixed(1)}mm fold=${(p3.left / l2ppm).toFixed(1)}mm`);
  await page.mouse.up();
  await page.waitForTimeout(450);
  const afterL2 = (await snap(page)).catch;
  check('L2: 드롭 커밋 — 걸침 전환·소유 면 유지·콘텐츠 보존 (프리뷰 ≡ 커밋)',
    afterL2.spanAlive === true && afterL2.descriptor?.destCount === 1 && afterL2.descriptor?.destWidth === 1
      && afterL2.ownerId === 'xcm-p2' && afterL2.textLens[0] === CELL_TEXT.length
      && Math.abs(afterL2.rect.left - midL2.left) < 0.6,
    `alive=${afterL2.spanAlive} owner=${afterL2.ownerId} desc=${JSON.stringify(afterL2.descriptor)} len=${afterL2.textLens[0]} left ${midL2.left.toFixed(1)} → ${afterL2.rect.left.toFixed(1)}`);

  // ── L3. 우측 그랩 캐치 구간 — 순간이동 없음 (B-39, B-31 후속) ──
  // B-31 게이트는 "커서 ∪ 상자 좌단이 타 면 위"로 열리는데, 우측 그랩(그랩점이
  // 상자 우단 근처)이면 상자 우단이 폴드를 넘는 순간 커서도 함께 타 면에 있어
  // 캐치 구간(좌단 col4 → remaining=0)에서 스냅이 우겨 상자 전체가 타 면 1단으로
  // 순간이동했다가 좌단이 걸침 가능 단(col5)에 도달해야 스트래들로 돌아온다 —
  // 커밋은 소유 면 잔류 no-op이라 프리뷰 ≢ 커밋. 게이트를 "상자 좌단이 타 면 위"
  // 로 좁혀 그랩 위치와 무관하게 캐치 구간은 자유 추종만 보인다.
  const l3g = (await snap(page)).catchR;
  await page.mouse.move(l3g.rect.right - 10, l3g.rect.top + 10);
  await page.mouse.down();
  const l3samples = [];
  for (let dxmm = 2; dxmm <= 26; dxmm += 2) {
    await page.mouse.move(l3g.rect.right - 10 + dxmm * l2ppm, l3g.rect.top + 10);
    await page.evaluate(() => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res))));
    if (dxmm >= 12) l3samples.push({ dx: dxmm, rect: await frameRect(page, 'xcm-catch-r') });
  }
  const l3teleport = l3samples.filter(s => s.rect.left >= p3.left - 2);
  check('L3: 우측 그랩 캐치 구간 순간이동 없음 — 상자 전체가 타 면으로 가지 않음 (B-39)',
    l3samples.length > 0 && l3teleport.length === 0,
    `samples=${l3samples.length} teleport=${l3teleport.length} first=${(l3samples[0]?.rect.left ?? 0).toFixed(0)}px last=${(l3samples[l3samples.length - 1]?.rect.left ?? 0).toFixed(0)}px fold=${p3.left.toFixed(0)}px`);
  const l3driftMm = (l3samples[l3samples.length - 1].rect.left - l3samples[0].rect.left) / l2ppm;
  check('L3: 우측 그랩 캐치 구간 자유 추종 — 상자가 커서를 따라 연속 이동',
    l3driftMm > 6 && l3driftMm < 20,
    `drift=${l3driftMm.toFixed(1)}mm (커서 Δ14mm)`);
  await page.mouse.move(l3g.rect.right - 10 + 31 * l2ppm, l3g.rect.top + 10);
  await page.waitForTimeout(80);
  const midL3 = await frameRect(page, 'xcm-catch-r');
  const midL3Wmm = midL3.width / l2ppm;
  check('L3: 캐치 돌파 — 스트래들 프리뷰 결합(총단수 폭 관통)',
    midL3Wmm > 65 && midL3.right > p3.left + 10 * l2ppm && midL3.left < p3.left,
    `w=${midL3Wmm.toFixed(1)}mm left=${(midL3.left / l2ppm).toFixed(1)}mm right=${(midL3.right / l2ppm).toFixed(1)}mm fold=${(p3.left / l2ppm).toFixed(1)}mm`);
  await page.mouse.up();
  await page.waitForTimeout(450);
  const afterL3 = (await snap(page)).catchR;
  check('L3: 드롭 커밋 — 걸침 전환·소유 면 유지·콘텐츠 보존 (프리뷰 ≡ 커밋)',
    afterL3.spanAlive === true && afterL3.descriptor?.destCount === 1 && afterL3.descriptor?.destWidth === 1
      && afterL3.ownerId === 'xcm-p2' && afterL3.textLens[0] === CELL_TEXT.length
      && Math.abs(afterL3.rect.left - midL3.left) < 0.6,
    `alive=${afterL3.spanAlive} owner=${afterL3.ownerId} desc=${JSON.stringify(afterL3.descriptor)} len=${afterL3.textLens[0]} left ${midL3.left.toFixed(1)} → ${afterL3.rect.left.toFixed(1)}`);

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
  const midNCtx = await transientContentState(page, 'xcm-plain2');
  await page.mouse.up();
  await page.waitForTimeout(450);
  const afterN = (await snap(page)).plain2;
  const midNWmm = midN.width / hMetrics.pxPerMm;
  check('N: 드래그 중 대상 면(4단) 단 크기 프리뷰', Math.abs(midNWmm - 83.5) < 1.5, `mid=${midNWmm.toFixed(1)}mm (출발 면 6단 2단폭=54.7mm, 4단 2단폭=83.5mm)`);
  check('N: 드래그 중 내부 콘텐츠 재래핑 (엔진 착지 폭)', Math.abs(midNCtx.engineWidthMm - 83.5) < 1.5, `engine=${midNCtx.engineWidthMm.toFixed(1)}mm (착지 4단 2단폭=83.5mm)`);
  check('N: 드래그 중 텍스트 자식 폭 갱신 (재래핑)', Math.abs(midNCtx.textWidthMm - 83.5) < 2.5, `text=${midNCtx.textWidthMm.toFixed(1)}mm (착지 4단 2단폭=83.5mm)`);
  check('N: 커밋 ≡ 프리뷰 (폭)', Math.abs(afterN.domWidthMm - midNWmm) < 1.5, `mid=${midNWmm.toFixed(1)} commit=${afterN.domWidthMm.toFixed(1)}mm`);
  check('N: 소유 면 전환 (p2 → p3)', afterN.ownerId === 'xcm-p3', `owner=${afterN.ownerId}`);
  check('N: 비걸침 유지 + 콘텐츠·라벨 보존', afterN.spanAlive === false && afterN.descriptor === null && afterN.textFrameCount === 1 && afterN.textLens[0] === CELL_TEXT.length && afterN.label === '텍스트', `alive=${afterN.spanAlive} tf=${afterN.textFrameCount} len=${afterN.textLens[0]}`);

  // ── N2. 회전 비걸침 프레임 타 면 착지(한 면 안) — 회전 × 대상 면 단 크기 프리뷰 ──
  // 회전 중심이 transient 착지 크기로 어긋나지 않는지 검증 — 회전은 표시 파라미터로
  // 보존되고, 드래그 중 엔진 착지 폭(목표 단 피치)이 실시간 반영돼야 한다.
  const nr0 = (await snap(page)).rotPlain2;
  check('N2: 회전 비걸침 프레임 확보', nr0.found === true && nr0.rotation === 30 && nr0.spanAlive === false, `rot=${nr0.rotation} span=${nr0.spanAlive}`);
  {
    const nrCx = (nr0.rect.left + nr0.rect.right) / 2;
    const nrCy = (nr0.rect.top + nr0.rect.bottom) / 2;
    await page.mouse.move(nrCx, nrCy);
    await page.mouse.down();
    await page.mouse.move(nrCx + 340, nrCy, { steps: 6 });
    await page.mouse.move(nrCx + 730, nrCy, { steps: 8 });
    await page.waitForTimeout(80);
    const midN2Ctx = await transientContentState(page, 'xcm-rot-plain2');
    await page.mouse.up();
    await page.waitForTimeout(450);
    const afterN2 = (await snap(page)).rotPlain2;
    check('N2: 회전 드래그 중 내부 콘텐츠 재래핑 (엔진 착지 폭)', Math.abs(midN2Ctx.engineWidthMm - 83.5) < 1.5, `engine=${midN2Ctx.engineWidthMm.toFixed(1)}mm (착지 4단 2단폭=83.5mm)`);
    check('N2: 회전 보존 (표시 파라미터)', afterN2.rotation === 30, `rot=${afterN2.rotation}`);
    check('N2: 소유 면 전환 (p2 → p3)', afterN2.ownerId === 'xcm-p3', `owner=${afterN2.ownerId}`);
    check('N2: 비걸침 유지 + 콘텐츠 보존', afterN2.spanAlive === false && afterN2.descriptor === null && afterN2.textFrameCount === 1 && afterN2.textLens[0] === CELL_TEXT.length, `alive=${afterN2.spanAlive} tf=${afterN2.textFrameCount} len=${afterN2.textLens[0]}`);
  }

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

  // ── P. 왕복 드래그 크기 안정성 — 수렴↔재걸침 반복 (B-24) ──
  const ppmP = hMetrics.pxPerMm;
  const p0 = (await snap(page)).rt;
  const rtGrossMm = p0.domWidthMm;
  const rtContentMm = rtGrossMm - 20;
  const rtCycle = async () => {
    let s = (await snap(page)).rt;
    await drag(page, s.rect.left + 10, s.rect.top + 8, Math.round(75 * ppmP), 0, 10);
    const collapsed = (await snap(page)).rt;
    await drag(page, collapsed.rect.left + 10, collapsed.rect.top + 8, -Math.round(61 * ppmP), 0, 10);
    return { collapsed, restored: (await snap(page)).rt };
  };
  const c1 = await rtCycle();
  check('P1: 수렴 — 콘텐츠 폭 최근접 양자화 4단 (B-24)', c1.collapsed.spanAlive === false && c1.collapsed.ownerId === 'xcm-p2' && c1.collapsed.declaredWidth === 4, `alive=${c1.collapsed.spanAlive} owner=${c1.collapsed.ownerId} width=${c1.collapsed.declaredWidth}`);
  check('P1: 수렴 크기 — 경계 패딩 재유입 없음', Math.abs(c1.collapsed.domWidthMm - 112.33) < 1.5, `콘텐츠 ${rtContentMm.toFixed(1)}mm → ${c1.collapsed.domWidthMm.toFixed(1)}mm (버그 시 141.2mm=5단)`);
  check('P2: 재걸침 — 원래 2+2 복원', c1.restored.spanAlive === true && c1.restored.ownerId === 'xcm-p1' && c1.restored.declaredLeft === 4 && c1.restored.descriptor?.destWidth === 2, `alive=${c1.restored.spanAlive} owner=${c1.restored.ownerId} left=${c1.restored.declaredLeft} dest=${JSON.stringify(c1.restored.descriptor)}`);
  check('P2: 재걸침 — 패널 단수 소스 총단수 4 (B-26)', c1.restored.totalColumns === 4, `totalColumns=${c1.restored.totalColumns}`);
  check('P2: 재걸침 콘텐츠 폭 불변', Math.abs(c1.restored.domWidthMm - rtGrossMm) < 1.5, `${rtGrossMm.toFixed(1)} → ${c1.restored.domWidthMm.toFixed(1)}mm`);
  const c2 = await rtCycle();
  check('P3: 2왕복째 수렴값 동일 — 단 수 성장 없음 (B-24)', c2.collapsed.declaredWidth === 4 && c2.collapsed.ownerId === 'xcm-p2' && c2.collapsed.spanAlive === false, `width=${c2.collapsed.declaredWidth} owner=${c2.collapsed.ownerId}`);
  check('P4: 2왕복째 재걸침 동일 — 누적 없음', c2.restored.spanAlive === true && c2.restored.declaredLeft === 4 && c2.restored.descriptor?.destWidth === 2 && Math.abs(c2.restored.domWidthMm - rtGrossMm) < 1.5, `left=${c2.restored.declaredLeft} dest=${c2.restored.descriptor?.destWidth} w=${c2.restored.domWidthMm.toFixed(1)}mm`);
  check('P: 왕복 후 콘텐츠·라벨 보존', c2.restored.textFrameCount === 1 && c2.restored.textLens[0] === CELL_TEXT.length && c2.restored.label === '텍스트', `tf=${c2.restored.textFrameCount} len=${c2.restored.textLens[0]} label=${c2.restored.label}`);

  // ── Q. 절대 스팬 왕복 — 선언 mm 폭 불변 (B-24) ──
  const q0 = (await snap(page)).abs;
  const ABS_W = 129.33;
  await drag(page, q0.rect.left + 10, q0.rect.top + 10, Math.round(40 * ppmP), 0, 8);
  const afterQ1 = (await snap(page)).abs;
  check('Q1: 걸침 이동(가터 위 유지) — 선언 폭 불변', afterQ1.spanAlive === true && Math.abs(afterQ1.declaredWidth - ABS_W) < 0.5, `alive=${afterQ1.spanAlive} w=${afterQ1.declaredWidth.toFixed(2)}mm`);
  // +50mm: 박스 전체가 p2 안으로(잔여 190mm 폭보다 좁게) — p3 경계 안 넘음
  await drag(page, afterQ1.rect.left + 10, afterQ1.rect.top + 10, Math.round(50 * ppmP), 0, 10);
  const afterQ2 = (await snap(page)).abs;
  check('Q2: 한 면 수렴(가터 밖) — 선언 폭 불변·descriptor 소거', afterQ2.spanAlive === false && afterQ2.descriptor === null && afterQ2.ownerId === 'xcm-p2' && Math.abs(afterQ2.declaredWidth - ABS_W) < 0.5, `alive=${afterQ2.spanAlive} owner=${afterQ2.ownerId} w=${afterQ2.declaredWidth.toFixed(2)}mm`);
  // -90mm: 폴드 위치로 복귀(시작 125.33mm) — 재걸침 destWidthMm 원복
  await drag(page, afterQ2.rect.left + 10, afterQ2.rect.top + 10, -Math.round(90 * ppmP), 0, 10);
  const afterQ3 = (await snap(page)).abs;
  check('Q3: 재걸침 복귀 — 폭·destWidthMm 원복', afterQ3.spanAlive === true && afterQ3.ownerId === 'xcm-p1' && Math.abs(afterQ3.declaredWidth - ABS_W) < 0.5 && Math.abs((afterQ3.descriptor?.destWidthMm ?? -1) - 54.67) < 0.5, `alive=${afterQ3.spanAlive} owner=${afterQ3.ownerId} w=${afterQ3.declaredWidth.toFixed(2)} dest=${JSON.stringify(afterQ3.descriptor)}`);
  check('Q4: 절대 왕복 후 콘텐츠·라벨 보존', afterQ3.textFrameCount === 1 && afterQ3.textLens[0] === CELL_TEXT.length && afterQ3.label === '텍스트', `tf=${afterQ3.textFrameCount} len=${afterQ3.textLens[0]} label=${afterQ3.label}`);
  // ── S. 좌향(p2→p1) 실제 제스처 — 상자 기준 게이트로 걸침 전환 가시 (B-28) ──
  // 커서 기준 게이트는 역방향에서 커서가 그랩 오프셋만큼 늦게 진입해 상자가
  // 소유 면에 얼어붙은 채 걸침 전환 구간을 통과해 버렸다 — 프리뷰가 뜨지
  // 않아 전환이 거의 일어나지 않는 것으로 체감됐다.
  const s0 = (await snap(page)).plain2;
  const grabS = { x: (s0.rect.left + s0.rect.right) / 2, y: (s0.rect.top + s0.rect.bottom) / 2 };
  await page.mouse.move(grabS.x, grabS.y);
  await page.mouse.down();
  await page.mouse.move(grabS.x - Math.round(15 * hMetrics.pxPerMm), grabS.y, { steps: 3 });
  await page.mouse.move(grabS.x - Math.round(30 * hMetrics.pxPerMm), grabS.y, { steps: 4 });
  await page.waitForTimeout(100);
  const midS = await frameRect(page, 'xcm-plain2');
  check('S: 좌향 드래그 중 걸침 전환 프리뷰 가시 (커서가 소유 면에 남아도)',
    midS.left < p1.right - 2 && midS.right > p1.right + 2,
    `box=[${midS.left.toFixed(0)}, ${midS.right.toFixed(0)}] fold=${p1.right.toFixed(0)}`);
  await page.mouse.up();
  await page.waitForTimeout(400);
  const afterS = (await snap(page)).plain2;
  check('S: 좌향 드롭 — 걸침 전환 (1+1)', afterS.spanAlive === true && afterS.ownerId === 'xcm-p1' && afterS.declaredLeft === 5 && afterS.descriptor?.destWidth === 1,
    `alive=${afterS.spanAlive} owner=${afterS.ownerId} left=${afterS.declaredLeft} dest=${JSON.stringify(afterS.descriptor)}`);
  // 전환 구간 통과 — 총단수가 소유 면 잔여에 맞으면 단일 면으로 착지한다
  const grabS2 = { x: afterS.rect.left + (afterS.rect.right - afterS.rect.left) / 4, y: (afterS.rect.top + afterS.rect.bottom) / 2 };
  await page.mouse.move(grabS2.x, grabS2.y);
  await page.mouse.down();
  await page.mouse.move(grabS2.x - Math.round(60 * hMetrics.pxPerMm), grabS2.y, { steps: 6 });
  await page.waitForTimeout(100);
  await page.mouse.up();
  await page.waitForTimeout(400);
  const afterS2 = (await snap(page)).plain2;
  check('S: 전환 구간 통과 드롭 — 단일 면 착지(총단수는 소유 면에 맞음)',
    afterS2.spanAlive === false && afterS2.ownerId === 'xcm-p1' && afterS2.declaredWidth === 2 && afterS2.descriptor === null,
    `alive=${afterS2.spanAlive} owner=${afterS2.ownerId} w=${afterS2.declaredWidth} dest=${JSON.stringify(afterS2.descriptor)}`);

  // ── U. 다중 선택 폴드 드래그 — 타깃도 활성과 동일하게 스팬 커밋 (B-32) ──
  // 다중 선택 드래그에서 비걸침 타깃의 프리뷰는 활성과 동일한 B-21 스트래들을
  // 보여주는데, 커밋이 활성 frame만 _applySpanDrop을 통과하면 타깃은 클램프
  // 단면 착지로 귀결돼 프리뷰 ≢ 커밋이었다. ms-a(활성)·ms-b(타깃)을 함께
  // p2|p3 폴드로 드래그해 두 frame 모두 스팬 descriptor로 커밋되는지, 커밋이
  // 프리뷰와 일치하는지, 상대 오프셋(6라인)이 보존되는지 검증한다.
  // 그랩은 ms-a 몸체(좌측) — 커서가 폴드를 넘지 않는 시그니처로, 타깃의
  // 커밋 게이트(cursorOverOther)가 아니라 스팬 인코딩만으로 전환을 증명한다.
  const uMetrics = await page.evaluate(() => {
    const docEl = document.getElementById('xcm-doc');
    const pageRect = docEl.querySelector('x-layout-page#xcm-p2').getBoundingClientRect();
    return { pxPerMm: pageRect.width / 190 };
  });
  const u0 = await snap(page);
  check('U: 픽스처 — ms-a·ms-b 비걸침·p2 소속·동일 좌단',
    u0.msa.found === true && u0.msa.spanAlive === false && u0.msb.spanAlive === false
      && u0.msa.ownerId === 'xcm-p2' && u0.msb.ownerId === 'xcm-p2' && u0.msa.declaredLeft === u0.msb.declaredLeft,
    `a=${u0.msa.ownerId}/${u0.msa.spanAlive} b=${u0.msb.ownerId}/${u0.msb.spanAlive}`);
  await page.evaluate(() => {
    document.getElementById('xcm-doc').editManager.selectLayout(['xcm-ms-a', 'xcm-ms-b']);
  });
  const p3u = pageRects.find(r => r.id === 'xcm-p3');
  // dx=150mm: 상자 좌단이 p2 마지막 단(col5)에 착지 — static 인코딩의
  // remaining = 총단수(2) − 잔여(1) = 1 ≥ 1로 스팬 전환이 성립하는 유일 창
  // (L2와 동일 계약). 커서(그랩 +15px ≈ 161mm)는 소유 면 p2에 잔류한다.
  const uDx = 150 * uMetrics.pxPerMm;
  await page.mouse.move(u0.msa.rect.left + 15, u0.msa.rect.top + 10);
  await page.mouse.down();
  await page.mouse.move(u0.msa.rect.left + 15 + uDx / 2, u0.msa.rect.top + 10, { steps: 6 });
  await page.mouse.move(u0.msa.rect.left + 15 + uDx, u0.msa.rect.top + 10, { steps: 6 });
  await page.waitForTimeout(80);
  const midUa = await frameRect(page, 'xcm-ms-a');
  const midUb = await frameRect(page, 'xcm-ms-b');
  await page.mouse.up();
  await page.waitForTimeout(450);
  const afterU = await snap(page);
  check('U: 드래그 중 타깃도 스트래들 프리뷰 (활성과 대칭)',
    midUb.left < p3u.left && midUb.right > p3u.left + 10 * uMetrics.pxPerMm && midUb.width > 65 * uMetrics.pxPerMm,
    `b left=${(midUb.left / uMetrics.pxPerMm).toFixed(1)}mm right=${(midUb.right / uMetrics.pxPerMm).toFixed(1)}mm w=${(midUb.width / uMetrics.pxPerMm).toFixed(1)}mm fold=${(p3u.left / uMetrics.pxPerMm).toFixed(1)}mm`);
  check('U: 활성(ms-a) 스팬 전환 커밋',
    afterU.msa.spanAlive === true && afterU.msa.descriptor?.destCount === 1 && afterU.msa.ownerId === 'xcm-p2',
    `alive=${afterU.msa.spanAlive} owner=${afterU.msa.ownerId} desc=${JSON.stringify(afterU.msa.descriptor)}`);
  check('U: 타깃(ms-b)도 동일하게 스팬 커밋 (B-32 — 프리뷰 ≡ 커밋)',
    afterU.msb.spanAlive === true && afterU.msb.descriptor?.destCount === 1 && afterU.msb.ownerId === 'xcm-p2',
    `alive=${afterU.msb.spanAlive} owner=${afterU.msb.ownerId} desc=${JSON.stringify(afterU.msb.descriptor)}`);
  check('U: 타깃 커밋 ≡ 프리뷰 (위치·폭)',
    Math.abs(afterU.msb.rect.left - midUb.left) < 0.6 && Math.abs(afterU.msb.rect.top - midUb.top) < 0.6 && Math.abs(afterU.msb.domWidthMm - midUb.width / uMetrics.pxPerMm) < 1.5,
    `left ${midUb.left.toFixed(1)} → ${afterU.msb.rect.left.toFixed(1)}, w ${(midUb.width / uMetrics.pxPerMm).toFixed(1)} → ${afterU.msb.domWidthMm.toFixed(1)}mm`);
  check('U: 상대 오프셋 보존 — 6라인 수직 간격·동일 좌단',
    afterU.msb.declaredLeft === afterU.msa.declaredLeft && afterU.msb.declaredTop - afterU.msa.declaredTop === 6,
    `a=(${afterU.msa.declaredLeft},${afterU.msa.declaredTop}) b=(${afterU.msb.declaredLeft},${afterU.msb.declaredTop})`);
  check('U: 타깃 콘텐츠·라벨 보존',
    afterU.msb.textFrameCount === 1 && afterU.msb.textLens[0] === CELL_TEXT.length && afterU.msb.label === '텍스트',
    `tf=${afterU.msb.textFrameCount} len=${afterU.msb.textLens[0]} label=${afterU.msb.label}`);

  // ── R. 단 너비 상이 면 왕복 — 실지면 63c66c48 재현, 총단수 불변 (B-25) ──
  // 실지면 지오메트리: p1 6단(57.67mm)·p2 5단(70.2mm)·391×545mm. 이미지 스팬 2+1(총 3단).
  const rMetrics = await page.evaluate(async ({ IMG_DATA_URI }) => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    // R는 마지막 시나리오 — 기존 문서를 치워 새 문서가 뷰포트 안에 오게 한다.
    document.querySelectorAll('x-layout-document').forEach(el => el.remove());
    const docEl = document.createElement('x-layout-document');
    docEl.id = 'xcr-doc';
    document.body.appendChild(docEl);
    docEl.crossPageSpan = true;
    const c6 = [57.666666666666664, 57.666666666666664, 57.666666666666664, 57.666666666666664, 57.666666666666664, 57.666666666666664];
    const c5 = [70.2, 70.2, 70.2, 70.2, 70.2];
    // 페이지 GC는 페이지 데이터의 paragraphStyle/textStyle를 읽는다 — 명시 주입.
    const ps = { lineGap: 1.25, lineGapMode: 'ratio', textAlign: 'justify' };
    const ts = { fontSize: 4 };
    const page6 = (n, children) => ({ id: `xcr-p${n}`, pageNumber: n, width: 391, height: 545, columns: c6, gap: 5, paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10, paragraphStyle: ps, textStyle: ts, children });
    docEl.data = {
      id: 'xcr-doc', width: 391, height: 545, columns: c6, gap: 5, spreadPages: 3, slotMode: 'positional',
      paragraphStyle: ps, textStyle: ts,
      pages: [
        page6(1, [
          { type: 'frame', id: 'xcr-img', left: 4, top: 71, width: 2, height: 28, zIndex: 1,
            crossPage: { direction: 'next', destCount: 1, destWidth: 1 },
            children: { type: 'image', id: 'xcr-image', url: IMG_DATA_URI, objectFit: 'none', x: 0, y: 0, width: 60, height: 30 } },
        ]),
        { id: 'xcr-p2', pageNumber: 2, width: 391, height: 545, columns: c5, gap: 5, paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10, paragraphStyle: ps, textStyle: ts, children: [] },
        page6(3, []),
      ],
    };
    await docEl.render();
    await sleep(600);
    // 전체 지면 축소(사용자 지시) — 앱과 동일하게 CSS transform + setScale.
    // 실지면 행(3×391mm≈4430px)이 기본 뷰포트(2200px)를 넘기 때문이며,
    // 드래그 파이프라인의 scale 보정 경로(manager.scale)도 함께 검증된다.
    // bench body는 flex 중앙 정렬이라 레이아웃 박스가 뷰포트보다 넓으면 좌단이
    // x<0으로 밀린다(transform은 레이아웃 위치 기준이라 음수가 유지된다) —
    // 좌측 고정 후 top-left 원점으로 축소한다.
    docEl.style.alignSelf = 'flex-start';
    docEl.style.transform = 'scale(0.45)';
    docEl.style.transformOrigin = 'top left';
    docEl.editManager.setScale(0.45);
    docEl.editManager.layoutEditMode = { type: 'move' };
    const pr = docEl.querySelector('x-layout-page#xcr-p1').getBoundingClientRect();
    return { pxPerMm: pr.width / 391 };
  }, { IMG_DATA_URI });
  const snapR = () => page.evaluate(() => {
    const docEl = document.getElementById('xcr-doc');
    const f = docEl.querySelector('x-layout-frame#xcr-img');
    const r = f.getBoundingClientRect();
    // 지면이 setScale으로 축소돼 있다 — rect를 ppm×scale으로 나눠 mm를 얻는다.
    const scale = docEl.editManager.scale;
    return {
      ownerId: f.parentElement?.id ?? null,
      spanAlive: !!f.engine?.crossPageSpan,
      descriptor: f.engine?.data?.crossPage ?? null,
      declaredLeft: f.left,
      declaredWidth: f.width,
      totalColumns: f.engine?.crossPageSpan?.totalColumns ?? null,
      domWidthMm: r.width / (docEl.ppm * scale),
      hasImage: !!f.querySelector('x-layout-image'),
      label: f.shadowRoot?.querySelector('.type-label span')?.textContent ?? null,
      rect: { left: r.left, top: r.top },
    };
  });
  const ppmR = rMetrics.pxPerMm;
  const r0 = await snapR();
  check('R0: 실지면 재현 — 초기 2+1 스팬 해석', r0.spanAlive === true && r0.ownerId === 'xcr-p1' && r0.declaredLeft === 4 && r0.descriptor?.destWidth === 1, `alive=${r0.spanAlive} owner=${r0.ownerId} left=${r0.declaredLeft} dest=${JSON.stringify(r0.descriptor)}`);
  // R1: 2페이지로 완전 이동 → 수렴 — 총단수 3이 5단 그리드에 그대로 (3×75.2-5=220.6mm)
  const rGrab1 = await labelGrabPoint(page, 'xcr-img', 'xcr-doc');
  await drag(page, rGrab1.lx, rGrab1.ly, Math.round(160 * ppmR), 0, 12);
  const r1 = await snapR();
  check('R1: 2p 수렴 — 총단수 3 보존 (값 3 = 실제 3)', r1.spanAlive === false && r1.ownerId === 'xcr-p2' && r1.declaredWidth === 3 && Math.abs(r1.domWidthMm - 220.6) < 2.5, `alive=${r1.spanAlive} owner=${r1.ownerId} w=${r1.declaredWidth} dom=${r1.domWidthMm.toFixed(1)}mm`);
  // R2: 폴드로 당겨 재걸침 — 원래 2+1 복원 (mm 강체 재유입 시 3+1=4단이 되던 결함)
  const rGrab2 = await labelGrabPoint(page, 'xcr-img', 'xcr-doc');
  await drag(page, rGrab2.lx, rGrab2.ly, -Math.round(140 * ppmR), 0, 12);
  const r2 = await snapR();
  const r2Total = r2.spanAlive ? (6 - r2.declaredLeft) + (r2.descriptor?.destWidth ?? 0) : r2.declaredWidth;
  check('R2: 재걸침 — 총단수 3 (2+1 원복, 4단 성장 없음)', r2.spanAlive === true && r2.ownerId === 'xcr-p1' && r2Total === 3 && r2.declaredLeft === 4 && r2.descriptor?.destWidth === 1, `alive=${r2.spanAlive} owner=${r2.ownerId} left=${r2.declaredLeft} w=${r2.declaredWidth} dest=${JSON.stringify(r2.descriptor)} total=${r2Total}`);
  check('R2: 패널 단수 소스 총단수 3 — 소유 쪽 width(2) 아님 (B-26)', r2.totalColumns === 3, `totalColumns=${r2.totalColumns} (declaredWidth=${r2.declaredWidth})`);
  // R3: 1페이지로 완전 이동 → 수렴 — 총단수 3이 6단 그리드에 (3×62.67-5=183mm)
  const rGrab3 = await labelGrabPoint(page, 'xcr-img', 'xcr-doc');
  await drag(page, rGrab3.lx, rGrab3.ly, -Math.round(125 * ppmR), 0, 12);
  const r3 = await snapR();
  check('R3: 1p 수렴 — 총단수 3 (4단 점유 없음)', r3.spanAlive === false && r3.ownerId === 'xcr-p1' && r3.declaredWidth === 3 && Math.abs(r3.domWidthMm - 183) < 2.5, `alive=${r3.spanAlive} owner=${r3.ownerId} w=${r3.declaredWidth} dom=${r3.domWidthMm.toFixed(1)}mm`);
  check('R4: 왕복 후 이미지·라벨 보존', r3.hasImage === true && r3.label === '이미지', `img=${r3.hasImage} label=${r3.label}`);

  // ── T. 걸침 스팬 드래그→드롭 후 정지 상태 오버랩 회피 (B-27) ──
  // 스팬 이미지(z5, 2+2)를 p1에, 문단(z1)을 p2에 주입 — 초기 비접촉이라
  // foreign 페어 열거가 비어 있고 그대로 캐시된다(결함의 전제). 위로 드래그해
  // dest 부분(p2 cols 0-1)이 문단(0-14 라인)과 겹치게 드롭하면 토폴로지 캐시
  // 무효화(기하 포함 키)→재열거→foreign overlay→문단 회피가 이어져야 한다.
  // z 비교는 유지된다(스팬 z5 > 문단 z1 — 상면 z-index 설계).
  await page.evaluate(({ IMG_DATA_URI, TEXT }) => {
    const docEl = document.getElementById('xcr-doc');
    docEl.querySelector('x-layout-page#xcr-p2').appendChildData({
      type: 'frame', id: 'xcr-p2-text', left: 0, top: 0, width: 3, height: 14, zIndex: 1,
      children: { type: 'text-frame', id: 'xcr-p2-text-t', content: TEXT.repeat(8) },
    });
    docEl.querySelector('x-layout-page#xcr-p1').appendChildData({
      type: 'frame', id: 'xcr-span-ov', left: 4, top: 20, width: 2, height: 8, zIndex: 5,
      crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
      children: { type: 'image', id: 'xcr-span-ov-i', url: IMG_DATA_URI, objectFit: 'none', x: 0, y: 0, width: 240, height: 40, textWrapMode: 'frame' },
    });
    docEl.layout?.();
  }, { IMG_DATA_URI, TEXT });
  await page.waitForTimeout(300);
  const preT = await page.evaluate(() => {
    const tf = document.getElementById('xcr-doc').querySelector('x-layout-frame#xcr-p2-text x-layout-text-frame');
    return { names: (tf.engine?.data?.overlayEngines ?? []).map(o => o.constructor.name) };
  });
  check('T: 사전 — 비접촉 스팬, foreign overlay 미유입(빈 페어 캐시 전제)',
    !preT.names.includes('TransientOverlay'), `names=${JSON.stringify(preT.names)}`);
  // top 20 → 2 라인: 18 라인 × 5.25mm 상향 드래그
  const tGrab = await labelGrabPoint(page, 'xcr-span-ov', 'xcr-doc');
  await page.mouse.move(tGrab.lx, tGrab.ly);
  await page.mouse.down();
  await page.mouse.move(tGrab.lx, tGrab.ly - 47 * ppmR, { steps: 4 });
  await page.mouse.move(tGrab.lx, tGrab.ly - 94.5 * ppmR, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(450);
  const postT = await page.evaluate(() => {
    const docEl = document.getElementById('xcr-doc');
    const span = docEl.querySelector('x-layout-frame#xcr-span-ov');
    const tf = docEl.querySelector('x-layout-frame#xcr-p2-text x-layout-text-frame');
    const names = (tf.engine?.data?.overlayEngines ?? []).map(o => o.constructor.name);
    const col0 = tf.engine.columnContents?.[0] ?? [];
    // 스팬 렌더 y 대역(top 라인 × 5.25, 렌더 높이 7×5.25+4)과 겹치는
    // 문단 라인만 대상 — 착지 스냅과 무관하게 동적으로 산출한다.
    const spanY1 = 10 + span.top * 5.25 + 0.5;
    const spanY2 = 10 + span.top * 5.25 + 7 * 5.25 + 4 - 0.5;
    let bandContent = 0, bandLines = 0;
    for (let i = 0; i < col0.length; i++) {
      const y = 10 + i * 5.25;  // 문단 top=0
      if (y > spanY1 && y < spanY2) {
        bandLines++;
        const w = col0[i]?.parts?.reduce((a, pp) => a + (pp.width ?? 0), 0) ?? 0;
        if (w > 0.5) bandContent++;
      }
    }
    return { alive: !!span.engine?.crossPageSpan, top: span.top, names, bandContent, bandLines };
  });
  check('T: 드롭 후 정지 상태 회피 — foreign overlay 유입(z 비교 유지: 스팬 z5 > 문단 z1)',
    postT.names.includes('TransientOverlay'),
    `alive=${postT.alive} top=${postT.top} names=${JSON.stringify(postT.names)}`);
  check('T: 드롭 후 문단이 스팬 dest 부분을 회피(대역 라인 콘텐츠 소멸)',
    postT.bandContent === 0 && postT.bandLines >= 5,
    `bandContent=${postT.bandContent}/${postT.bandLines} top=${postT.top}`);

  // ── V. 우측 다중면 리사이즈 — 커버리스 갭 표본 (§22.14: spanPlacementOf 다중면 분기) ──
  // 리부트로 초기 스팬(owner p1 col2-5 + p2 3단)을 확보하고 우측 에지를
  // p2 1단 우측(행-로컬 225.833mm)까지 축소한다 — 다중면이 유지되므로
  // encodeSpanResizeRight의 스팬 배치 조립이 프리뷰·커밋 양쪽에서 소비된다.
  // ownerPageIndex 오염 시 프리뷰의 owner 해석이 어긋나 폭이 p3(4단) 기준으로 샌다.
  await boot(page);
  const v0 = await snap(page);
  check('V: 픽스처(리부트) — xcm-span 다중면 복원 (owner p1·destWidth 3)',
    v0.text.spanAlive === true && v0.text.descriptor?.destWidth === 3 && v0.text.ownerId === 'xcm-p1',
    `alive=${v0.text.spanAlive} desc=${JSON.stringify(v0.text.descriptor)} owner=${v0.text.ownerId}`);
  const vHandle = await page.evaluate(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const docEl = document.getElementById('xcm-doc');
    const em = docEl.editManager;
    em.layoutEditMode = { type: 'move' };
    const span = docEl.querySelector('x-layout-frame#xcm-span');
    em.selectLayout(span);
    await sleep(200);
    const h = span.shadowRoot?.querySelector('.resize-handle[data-handle="right"]');
    if (!h) return null;
    const hr = h.getBoundingClientRect();
    return { hx: hr.left + hr.width / 2, hy: hr.top + hr.height / 2 };
  });
  check('V: 우측 리사이즈 핸들 확보', vHandle !== null, vHandle ? 'ok' : 'no-handle');
  if (vHandle) {
    const vRects = await page.evaluate(() => {
      const docEl = document.getElementById('xcm-doc');
      const p1 = docEl.querySelector('x-layout-page#xcm-p1').getBoundingClientRect();
      const p2 = docEl.querySelector('x-layout-page#xcm-p2').getBoundingClientRect();
      return { p1Left: p1.left, ppm: (p2.left - p1.left) / 190 };
    });
    const targetX = vRects.p1Left + 225.833 * vRects.ppm;
    await page.mouse.move(vHandle.hx, vHandle.hy);
    await page.mouse.down();
    await page.mouse.move((vHandle.hx + targetX) / 2, vHandle.hy, { steps: 4 });
    await page.mouse.move(targetX, vHandle.hy, { steps: 8 });
    await page.waitForTimeout(150);
    const vPreview = await page.evaluate(() => {
      const f = document.getElementById('xcm-doc').querySelector('x-layout-frame#xcm-span');
      return { left: parseFloat(f.style.left), top: parseFloat(f.style.top), width: parseFloat(f.style.width), height: parseFloat(f.style.height) };
    });
    // 기대(프리뷰 ≡ 커밋): owner p1 로컬 col2 x1=67.667mm, top 19.6mm(line 2),
    // 폭 158.167mm(col2 x1 → p2 col0 x2 = 행-로컬 225.833mm)
    check('V: 다중면 프리뷰 — owner 로컬 col2 x1 기점 (ownerPageIndex 정합)',
      Math.abs(vPreview.left - 67.667) < 1.5 && Math.abs(vPreview.top - 19.6) < 1.5 && Math.abs(vPreview.width - 158.167) < 2,
      `left=${Number.isFinite(vPreview.left) ? vPreview.left.toFixed(1) : vPreview.left} top=${Number.isFinite(vPreview.top) ? vPreview.top.toFixed(1) : vPreview.top} w=${Number.isFinite(vPreview.width) ? vPreview.width.toFixed(1) : vPreview.width}mm`);
    await page.mouse.up();
    await page.waitForTimeout(450);
    const afterV = await snap(page);
    check('V: 다중면 리사이즈 커밋 — destWidth 3→1 (다중면 유지)',
      afterV.text.spanAlive === true && afterV.text.descriptor?.destWidth === 1 && afterV.text.descriptor?.destCount === 1,
      JSON.stringify(afterV.text.descriptor));
    check('V: 커밋 선언 — owner p1·left 2·width 4 유지',
      afterV.text.ownerId === 'xcm-p1' && afterV.text.declaredLeft === 2 && afterV.text.declaredWidth === 4,
      `owner=${afterV.text.ownerId} L=${afterV.text.declaredLeft} W=${afterV.text.declaredWidth}`);
    check('V: 콘텐츠 보존 (라벨·텍스트)',
      afterV.text.label === '텍스트' && afterV.text.textFrameCount === 1 && afterV.text.textLens[0] === TEXT.length,
      `label=${afterV.text.label} len=${afterV.text.textLens[0]}`);
  }

  // ── W. 단일 면 폴백 프리뷰 클램프 (B-35 — 프리뷰 ≡ 커밋 렌더 absHeight) ──
  // 선언 top 44 + height 8은 p1 잔여 콘텐츠(28.8mm)를 초과한다 — 커밋 렌더
  // (absHeight)는 28.8mm로 클램프하므로 단일 면 폴백 프리뷰(declaredRenderRectOf)도
  // 같은 자로 잘라야 한다. 클램프 부재 시 프리뷰가 raw 37.6mm로 커밋보다 크다.
  await boot(page);
  await page.evaluate(() => {
    const docEl = document.getElementById('xcm-doc');
    docEl.editManager.layoutEditMode = { type: 'move' };
    docEl.querySelector('x-layout-frame#xcm-span').top = 44;
  });
  await page.waitForTimeout(150);
  const wHandle = await page.evaluate(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const docEl = document.getElementById('xcm-doc');
    const em = docEl.editManager;
    em.layoutEditMode = { type: 'move' };
    const span = docEl.querySelector('x-layout-frame#xcm-span');
    em.selectLayout(span);
    await sleep(200);
    const h = span.shadowRoot?.querySelector('.resize-handle[data-handle="right"]');
    if (!h) return null;
    const hr = h.getBoundingClientRect();
    return { hx: hr.left + hr.width / 2, hy: hr.top + hr.height / 2 };
  });
  check('W: 픽스처 — top 44 선언 (잔여 28.8mm 초과 배치) + 핸들 확보', wHandle !== null, wHandle ? 'ok' : 'no-handle');
  if (wHandle) {
    const wRects = await page.evaluate(() => {
      const docEl = document.getElementById('xcm-doc');
      const p1 = docEl.querySelector('x-layout-page#xcm-p1').getBoundingClientRect();
      const p2 = docEl.querySelector('x-layout-page#xcm-p2').getBoundingClientRect();
      return { p1Left: p1.left, ppm: (p2.left - p1.left) / 190 };
    });
    // 우측 에지를 p1 콘텐츠 우측 끝(행-로컬 180mm)으로 축소 — 단일 면 폴백.
    const targetX = wRects.p1Left + 180 * wRects.ppm;
    await page.mouse.move(wHandle.hx, wHandle.hy);
    await page.mouse.down();
    await page.mouse.move((wHandle.hx + targetX) / 2, wHandle.hy, { steps: 4 });
    await page.mouse.move(targetX, wHandle.hy, { steps: 8 });
    await page.waitForTimeout(150);
    const wPreview = await page.evaluate(() => {
      const f = document.getElementById('xcm-doc').querySelector('x-layout-frame#xcm-span');
      return { left: parseFloat(f.style.left), top: parseFloat(f.style.top), width: parseFloat(f.style.width), height: parseFloat(f.style.height) };
    });
    check('W: 단일 면 폴백 프리뷰 클램프 — 28.8mm (raw 37.6mm 절단, B-35)',
      Math.abs(wPreview.height - 28.8) < 0.6,
      `h=${Number.isFinite(wPreview.height) ? wPreview.height.toFixed(2) : wPreview.height}mm (raw=37.6 clamp=28.8)`);
    await page.mouse.up();
    await page.waitForTimeout(450);
    const afterW = await snap(page);
    const wPpm = await page.evaluate(() => document.getElementById('xcm-doc').ppm);
    const commitH = (afterW.text.rect.bottom - afterW.text.rect.top) / wPpm;
    check('W: 커밋 렌더 동일 클램프 (프리뷰 ≡ 커밋, C-5)',
      afterW.text.spanAlive === false && afterW.text.descriptor === null && Math.abs(commitH - 28.8) < 0.6,
      `alive=${afterW.text.spanAlive} commitH=${commitH.toFixed(2)}mm`);
    check('W: 커밋 선언 — 단일 면 축소 (left 2·width 4·top 44)',
      afterW.text.declaredLeft === 2 && afterW.text.declaredWidth === 4 && afterW.text.declaredTop === 44,
      `L=${afterW.text.declaredLeft} W=${afterW.text.declaredWidth} T=${afterW.text.declaredTop}`);
  }

  // ── X. 걸침 수직 리사이즈 프리뷰 (B-36 — 비걸침과 동등한 실시간 미리보기) ──
  // 걸침 프레임은 선언 setter가 해석 렌더 박스를 갱신하지 못해(B-16/C-3) 상/하
  // 핸들 드래그 중 화면이 동결되고 커밋 때 점프했다(실측: mid 142.1px → 커밋
  // 196.5px 점프). 프리뷰가 커밋과 동일한 재해석 렌더 사각형을 보이는지, 모서리(sw)의
  // 수직 성분도 배치와 함께 병합되는지 단언한다.
  await boot(page);
  {
    const xSpan = await page.evaluate(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const docEl = document.getElementById('xcm-doc');
      const em = docEl.editManager;
      em.layoutEditMode = { type: 'move' };
      const span = docEl.querySelector('x-layout-frame#xcm-span');
      em.selectLayout(span);
      await sleep(200);
      const h = span.shadowRoot?.querySelector('.resize-handle[data-handle="bottom"]');
      if (!h) return null;
      const hr = h.getBoundingClientRect();
      return { hx: hr.left + hr.width / 2, hy: hr.top + hr.height / 2 };
    });
    check('X: 하단 핸들 확보', xSpan !== null, xSpan ? 'ok' : 'no-handle');
    if (xSpan) {
      await page.mouse.move(xSpan.hx, xSpan.hy);
      await page.mouse.down();
      await page.mouse.move(xSpan.hx, xSpan.hy + 60, { steps: 8 });
      await page.waitForTimeout(150);
      const xMid = await page.evaluate(() => {
        const f = document.getElementById('xcm-doc').querySelector('x-layout-frame#xcm-span');
        const r = f.getBoundingClientRect();
        return { domH: r.height, styleH: parseFloat(f.style.height), alive: !!f.engine?.crossPageSpan };
      });
      await page.mouse.up();
      await page.waitForTimeout(450);
      const xAfter = await snap(page);
      // 기대: 하단 +60px(≈3.3라인) → 양자화 +3라인 = height 11 → 렌더 52.0mm.
      // 프리뷰는 커밋과 동일 자이므로 mid DOM ≈ after DOM (동결·점프 없음).
      check('X: 걸침 수직 프리뷰 실시간 (B-36 — 동결 해소, 비걸침과 동등)',
        Number.isFinite(xMid.styleH) && Math.abs(xMid.styleH - 52) < 0.5 && xMid.domH > 150,
        `midStyle=${xMid.styleH?.toFixed(1) ?? 'none'}mm midDom=${xMid.domH.toFixed(1)}px`);
      check('X: 수직 프리뷰 ≡ 커밋 (mid DOM ≈ after DOM)',
        Math.abs(xMid.domH - (xAfter.text.rect.bottom - xAfter.text.rect.top)) < 2,
        `mid=${xMid.domH.toFixed(1)}px after=${(xAfter.text.rect.bottom - xAfter.text.rect.top).toFixed(1)}px`);
      check('X: 수직 커밋 선언·descriptor (height 11·destWidth 3 유지)',
        xAfter.text.declaredHeight === 11 && xAfter.text.spanAlive === true && xAfter.text.descriptor?.destWidth === 3 && xAfter.text.ownerId === 'xcm-p1',
        `H=${xAfter.text.declaredHeight} desc=${JSON.stringify(xAfter.text.descriptor)}`);
      check('X: 수직 리사이즈 후 콘텐츠 보존',
        xAfter.text.label === '텍스트' && xAfter.text.textFrameCount === 1 && xAfter.text.textLens[0] === TEXT.length,
        `label=${xAfter.text.label} len=${xAfter.text.textLens[0]}`);
    }
  }

  // sw 모서리 — 좌측 배치(에지 후퇴)와 수직 성분이 프리뷰에 함께 반영되는지.
  await boot(page);
  {
    const xCorner = await page.evaluate(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const docEl = document.getElementById('xcm-doc');
      const em = docEl.editManager;
      em.layoutEditMode = { type: 'move' };
      const span = docEl.querySelector('x-layout-frame#xcm-span');
      em.selectLayout(span);
      await sleep(200);
      const h = span.shadowRoot?.querySelector('.resize-handle[data-handle="sw"]');
      if (!h) return null;
      const hr = h.getBoundingClientRect();
      return { hx: hr.left + hr.width / 2, hy: hr.top + hr.height / 2 };
    });
    check('X: sw 모서리 핸들 확보', xCorner !== null, xCorner ? 'ok' : 'no-handle');
    if (xCorner) {
      const cBeforeCols = await page.evaluate(() => {
        const tf = document.getElementById('xcm-doc').querySelector('x-layout-text-frame#xcm-text');
        return tf?.engine?.cursorLineRanges?.length ?? -1;
      });
      await page.mouse.move(xCorner.hx, xCorner.hy);
      await page.mouse.down();
      await page.mouse.move(xCorner.hx - 40, xCorner.hy + 60, { steps: 10 });
      await page.waitForTimeout(150);
      const cMid = await page.evaluate(() => {
        const f = document.getElementById('xcm-doc').querySelector('x-layout-frame#xcm-span');
        const tf = f.querySelector('x-layout-text-frame');
        return { left: parseFloat(f.style.left), height: parseFloat(f.style.height), textCols: tf?.engine?.cursorLineRanges?.length ?? -1 };
      });
      await page.mouse.up();
      await page.waitForTimeout(450);
      const cAfter = await snap(page);
      const cAfterCols = await page.evaluate(() => {
        const tf = document.getElementById('xcm-doc').querySelector('x-layout-text-frame#xcm-text');
        return tf?.engine?.cursorLineRanges?.length ?? -1;
      });
      // 기대: 좌측 에지 col2→col1 후퇴(67.667→38.833mm) + 수직 병합(height 52mm).
      check('X: 모서리(sw) 프리뷰 — 좌측 배치·수직 성분 동시 반영 (B-36)',
        Number.isFinite(cMid.left) && cMid.left < 60 && Math.abs(cMid.left - 38.833) < 1.5 && Math.abs(cMid.height - 52) < 0.5,
        `midLeft=${cMid.left?.toFixed(1) ?? 'none'}mm midH=${cMid.height?.toFixed(1) ?? 'none'}mm`);
      check('X: 모서리 텍스트 리플로우 (B-36 — 콘텐츠가 드래그 중 재래핑)',
        cBeforeCols === 7 && cMid.textCols === 8 && cAfterCols === 8,
        `before=${cBeforeCols} mid=${cMid.textCols} after=${cAfterCols}단`);
      check('X: 모서리 커밋 — 선언(left 1·width 5·height 11)·descriptor 유지',
        cAfter.text.declaredLeft === 1 && cAfter.text.declaredWidth === 5 && cAfter.text.declaredHeight === 11
          && cAfter.text.spanAlive === true && cAfter.text.descriptor?.destWidth === 3,
        `L=${cAfter.text.declaredLeft} W=${cAfter.text.declaredWidth} H=${cAfter.text.declaredHeight} desc=${JSON.stringify(cAfter.text.descriptor)}`);
      check('X: 모서리 리사이즈 후 콘텐츠 보존',
        cAfter.text.label === '텍스트' && cAfter.text.textFrameCount === 1 && cAfter.text.textLens[0] === TEXT.length,
        `label=${cAfter.text.label} len=${cAfter.text.textLens[0]}`);
    }
  }

  // ── Y. 걸침↔비걸침 전환 리사이즈 콘텐츠 리플로우 (B-36 전환) ──
  // 전환(걸침→비걸침 축소·비걸침→걸침 확대)에서도 드래그 중 텍스트가 계속
  // 재래핑되는지 단언한다 — 단일 면 축소는 de-span(소유 면 그리드 복귀),
  // 스팬 확대는 해석 오버라이드로 전환한다(이전엔 단일 면 축소에서 재래핑이
  // 끊겨 콘텐츠가 동결됐다).
  const yTextCols = (frameId) => page.evaluate((frameId) => {
    const f = document.getElementById('xcm-doc').querySelector(`x-layout-frame#${frameId}`);
    const tf = f?.querySelector('x-layout-text-frame');
    return { cols: tf?.engine?.cursorLineRanges?.length ?? -1, span: !!f?.engine?.crossPageSpan, desc: !!f?.engine?.data?.crossPage };
  }, frameId);

  // Y1: 걸침→비걸침 — xcm-span(7단) 우측 에지를 p1 안(행-로컬 180mm)으로 축소.
  await boot(page);
  {
    const ySpanHandle = await page.evaluate(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const docEl = document.getElementById('xcm-doc');
      const em = docEl.editManager;
      em.layoutEditMode = { type: 'move' };
      const span = docEl.querySelector('x-layout-frame#xcm-span');
      em.selectLayout(span);
      await sleep(200);
      const h = span.shadowRoot?.querySelector('.resize-handle[data-handle="right"]');
      if (!h) return null;
      const hr = h.getBoundingClientRect();
      return { hx: hr.left + hr.width / 2, hy: hr.top + hr.height / 2 };
    });
    check('Y: 걸침→비걸침 핸들 확보', ySpanHandle !== null, ySpanHandle ? 'ok' : 'no-handle');
    if (ySpanHandle) {
      const rr = await page.evaluate(() => {
        const d = document.getElementById('xcm-doc');
        const p1 = d.querySelector('x-layout-page#xcm-p1').getBoundingClientRect();
        const p2 = d.querySelector('x-layout-page#xcm-p2').getBoundingClientRect();
        return { p1Left: p1.left, ppm: (p2.left - p1.left) / 190 };
      });
      const before = await yTextCols('xcm-span');
      await page.mouse.move(ySpanHandle.hx, ySpanHandle.hy);
      await page.mouse.down();
      // 단일 면 진입 후에도 계속 축소하며 텍스트가 쪼그라드는지 다중 지점 샘플.
      const ySamples = [];
      for (const mm of [180, 150, 120]) {
        await page.mouse.move(rr.p1Left + mm * rr.ppm, ySpanHandle.hy, { steps: 8 });
        await page.waitForTimeout(130);
        ySamples.push({ mm, ...(await yTextCols('xcm-span')) });
      }
      await page.mouse.up();
      await page.waitForTimeout(450);
      const after = await yTextCols('xcm-span');
      // 기대: 7단(걸침) → 단일 면 4단 → 3단 → 2단 — 단일 면 진입 후에도 축소 폭을
      // 계속 추적한다(단일 면 오버라이드). 커밋 시 descriptor 소거(비걸침).
      check('Y: 걸침→비걸침 전환 콘텐츠 연속 재래핑 (B-36 — 단일 면 오버라이드)',
        before.cols === 7 && ySamples[0].cols === 4 && ySamples[1].cols === 3 && ySamples[2].cols === 2
          && ySamples.every(s => s.desc === true)
          && after.cols === 2 && after.span === false && after.desc === false,
        `before=${before.cols} samples=${ySamples.map(s => `${s.mm}mm:${s.cols}단`).join(',')} after=${after.cols}단/span=${after.span}/desc=${after.desc}`);
    }
  }

  // Y2: 비걸침→걸침 — xcm-plain(2단) 우측 에지를 p2 2단(행-로컬 250mm)으로 확대.
  await boot(page);
  {
    const yPlainHandle = await page.evaluate(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const docEl = document.getElementById('xcm-doc');
      const em = docEl.editManager;
      em.layoutEditMode = { type: 'move' };
      const plain = docEl.querySelector('x-layout-frame#xcm-plain');
      em.selectLayout(plain);
      await sleep(200);
      const h = plain.shadowRoot?.querySelector('.resize-handle[data-handle="right"]');
      if (!h) return null;
      const hr = h.getBoundingClientRect();
      return { hx: hr.left + hr.width / 2, hy: hr.top + hr.height / 2 };
    });
    check('Y: 비걸침→걸침 핸들 확보', yPlainHandle !== null, yPlainHandle ? 'ok' : 'no-handle');
    if (yPlainHandle) {
      const rr = await page.evaluate(() => {
        const d = document.getElementById('xcm-doc');
        const p1 = d.querySelector('x-layout-page#xcm-p1').getBoundingClientRect();
        const p2 = d.querySelector('x-layout-page#xcm-p2').getBoundingClientRect();
        return { p1Left: p1.left, ppm: (p2.left - p1.left) / 190 };
      });
      const before = await yTextCols('xcm-plain');
      await page.mouse.move(yPlainHandle.hx, yPlainHandle.hy);
      await page.mouse.down();
      await page.mouse.move(rr.p1Left + 250 * rr.ppm, yPlainHandle.hy, { steps: 10 });
      await page.waitForTimeout(150);
      const mid = await yTextCols('xcm-plain');
      await page.mouse.up();
      await page.waitForTimeout(450);
      const after = await yTextCols('xcm-plain');
      // 기대: 2단(비걸침) → 4단 걸침(2 소유 + 2 dest) — 드래그 중 재래핑 + 스팬 전환.
      check('Y: 비걸침→걸침 전환 콘텐츠 재래핑 (B-36 — 해석 오버라이드 전환)',
        before.cols === 2 && mid.cols === 4 && mid.span === true && mid.desc === false && after.cols === 4 && after.span === true && after.desc === true,
        `before=${before.cols} mid=${mid.cols}단/span=${mid.span}/desc=${mid.desc} after=${after.cols}단/span=${after.span}/desc=${after.desc}`);
    }
  }

  // ── Y3. 비걸침 좌측 리사이즈 왕복 — 걸침 진입 후 단일 면 복귀 시 오버라이드 원복 (B-41) ──
  // xcm-plain2(p2 비걸침, left 0·width 2)의 좌측 핸들을 p1으로 넘겨 걸침을 만들었다가
  // 다시 p2로 되돌리면, 걸침 프리뷰가 걸었던 콘텐츠 오버라이드(`crossPageSpan`)가 원복되어
  // 단일 면 콘텐츠로 재래핑돼야 한다(이전엔 오버라이드가 잔존해 복귀 후에도 텍스트가
  // 걸침 폭으로 동결됐다).
  await boot(page);
  {
    const y3Handle = await page.evaluate(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const docEl = document.getElementById('xcm-doc');
      const em = docEl.editManager;
      em.layoutEditMode = { type: 'move' };
      const plain = docEl.querySelector('x-layout-frame#xcm-plain2');
      em.selectLayout(plain);
      await sleep(200);
      const h = plain.shadowRoot?.querySelector('.resize-handle[data-handle="left"]');
      if (!h) return null;
      const hr = h.getBoundingClientRect();
      return { hx: hr.left + hr.width / 2, hy: hr.top + hr.height / 2 };
    });
    check('Y3: 좌측 핸들 확보', y3Handle !== null, y3Handle ? 'ok' : 'no-handle');
    if (y3Handle) {
      const rr = await page.evaluate(() => {
        const d = document.getElementById('xcm-doc');
        const p1 = d.querySelector('x-layout-page#xcm-p1').getBoundingClientRect();
        const p2 = d.querySelector('x-layout-page#xcm-p2').getBoundingClientRect();
        return { p1Left: p1.left, ppm: (p2.left - p1.left) / 190 };
      });
      const before = await yTextCols('xcm-plain2');
      await page.mouse.move(y3Handle.hx, y3Handle.hy);
      await page.mouse.down();
      // 좌측 에지를 p1(행-로컬 100mm)으로 넘김 → 걸침 생성.
      await page.mouse.move(rr.p1Left + 100 * rr.ppm, y3Handle.hy, { steps: 8 });
      await page.waitForTimeout(150);
      const spanMid = await yTextCols('xcm-plain2');
      // 다시 p2(행-로컬 200mm)로 복귀 — 오버라이드 원복 + 단일 면 재래핑.
      await page.mouse.move(rr.p1Left + 200 * rr.ppm, y3Handle.hy, { steps: 8 });
      await page.waitForTimeout(150);
      const returnMid = await yTextCols('xcm-plain2');
      await page.mouse.up();
      await page.waitForTimeout(450);
      const after = await yTextCols('xcm-plain2');
      check('Y3: 비걸침→걸침→비걸침 왕복 — 복귀 시 오버라이드 원복 (B-41)',
        before.span === false && spanMid.span === true && returnMid.span === false
          && after.span === false && after.desc === false && after.cols === before.cols,
        `before=${before.cols}단/span=${before.span} mid=${spanMid.cols}단/span=${spanMid.span} return=${returnMid.cols}단/span=${returnMid.span} after=${after.cols}단/span=${after.span}/desc=${after.desc}`);
    }
  }

  // ── Z. 걸침 좌측 핸들 경계 축소 (B-37 — 소유 면이 넘어가면 커지던 결함) ──  // 좌측 핸들을 오른쪽으로 끌어 소유 면(p1)이 종점 면(p2)으로 넘어가는 순간,
  // 단일 면 축소 인코더가 우측 종점을 버리고 "면 우단까지" 확장해 폭이 커지고
  // 커밋도 전체 폭(엉뚱한 위치)으로 갔다. 우측 종점 보존 + reparent 시 delta
  // 이중 적용 제거로 연속 축소 + 커밋 정합을 단언한다.
  await boot(page);
  {
    const zHandle = await page.evaluate(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const docEl = document.getElementById('xcm-doc');
      const em = docEl.editManager;
      em.layoutEditMode = { type: 'move' };
      const span = docEl.querySelector('x-layout-frame#xcm-span');
      em.selectLayout(span);
      await sleep(200);
      const h = span.shadowRoot?.querySelector('.resize-handle[data-handle="left"]');
      if (!h) return null;
      const hr = h.getBoundingClientRect();
      return { hx: hr.left + hr.width / 2, hy: hr.top + hr.height / 2 };
    });
    check('Z: 좌측 핸들 확보', zHandle !== null, zHandle ? 'ok' : 'no-handle');
    if (zHandle) {
      const rr = await page.evaluate(() => {
        const d = document.getElementById('xcm-doc');
        const p1 = d.querySelector('x-layout-page#xcm-p1').getBoundingClientRect();
        const p2 = d.querySelector('x-layout-page#xcm-p2').getBoundingClientRect();
        return { p1Left: p1.left, ppm: (p2.left - p1.left) / 190 };
      });
      const zWidthMm = () => page.evaluate(() => {
        const f = document.getElementById('xcm-doc').querySelector('x-layout-frame#xcm-span');
        return f.getBoundingClientRect().width / document.getElementById('xcm-doc').ppm;
      });
      const beforeW = await zWidthMm();
      await page.mouse.move(zHandle.hx, zHandle.hy);
      await page.mouse.down();
      // 좌단 67.7mm(소유 p1) → 150/200/230mm(p2 진입)로 연속 축소.
      const samples = [];
      for (const mm of [150, 200, 230]) {
        await page.mouse.move(rr.p1Left + mm * rr.ppm, zHandle.hy, { steps: 6 });
        await page.waitForTimeout(130);
        samples.push(await zWidthMm());
      }
      await page.mouse.up();
      await page.waitForTimeout(450);
      const after = await snap(page);
      // 기대: 215.8mm(7단) → 158.2mm(5단) → 83.5mm(3단) → 54.7mm(2단) 연속 축소
      // (경계에서 커지지 않음 — 인코더 우측 종점 보존). 커밋은 p2 소유, left 1(2열)·
      // width 2(2단)·descriptor 소거 (delta 이중 적용 없음).
      const [w150, w200, w230] = samples;
      check('Z: 좌측 핸들 경계 연속 축소 (B-37 — 넘어가도 커지지 않음)',
        beforeW > 210 && w150 > 150 && w150 < 165 && w200 < 90 && w230 < 62 && w200 > w230,
        `before=${beforeW.toFixed(1)} samples=${samples.map(s => s.toFixed(1)).join('/')}mm`);
      check('Z: 커밋 소유 면 전환·우측 종점 보존 (B-37 — 엉뚱한 위치 없음)',
        after.text.ownerId === 'xcm-p2' && after.text.declaredLeft === 1 && after.text.declaredWidth === 2 && after.text.descriptor === null,
        `owner=${after.text.ownerId} L=${after.text.declaredLeft} W=${after.text.declaredWidth} desc=${after.text.descriptor === null ? 'none' : 'set'}`);
    }
  }

  // ── AA. 회전 프레임 비걸침→걸침 전환 (b안 — descriptor 단일화) ──
  // b안으로 회전 프레임도 descriptor 경로를 타므로, 비회전(xcm-plain, L절)과
  // 동일하게 면 경계 드래그 시 스팬이 생성된다. 회전은 표시 파라미터로 보존된다.
  await boot(page);
  {
    await page.evaluate(() => {
      document.getElementById('xcm-doc').editManager.layoutEditMode = { type: 'move' };
    });
    const r0 = (await snap(page)).rotPlain;
    check('AA: 회전 비걸침 프레임 확보', r0.found === true && r0.rotation === 30 && r0.spanAlive === false, `rot=${r0.rotation} span=${r0.spanAlive}`);
    // 회전 불변인 AABB 중심(프레임 중심)을 그랩해 우측 폴드 너머로 드래그.
    const cx = (r0.rect.left + r0.rect.right) / 2;
    const cy = (r0.rect.top + r0.rect.bottom) / 2;
    await drag(page, cx, cy, 160, 0);
    const r1 = (await snap(page)).rotPlain;
    check('AA: 회전 비걸침→걸침 스팬 전환 (descriptor 생성)', r1.spanAlive === true && r1.descriptor?.destCount === 1, `span=${r1.spanAlive} desc=${JSON.stringify(r1.descriptor)}`);
    check('AA: 회전 보존 (표시 파라미터)', r1.rotation === 30, `rot=${r1.rotation}`);
    check('AA: 전환 후 콘텐츠·라벨 보존', r1.textFrameCount === 1 && r1.textLens[0] === CELL_TEXT.length && r1.label === '텍스트', `tf=${r1.textFrameCount} len=${r1.textLens[0]} label=${r1.label}`);
  }

  // ── AB. 회전 프레임 걸침→비걸침 해소 시 단수 보존 (b안) ──
  // 회전 걸침 프레임을 좌측으로 끌어 단일 면으로 수렴시켜도 선언 단수(width)가
  // 유지된다 — 회전이 descriptor 경로에 개입해 단수가 바뀌던 결함(사용자 보고)의 회귀 방어.
  await boot(page);
  {
    await page.evaluate(() => {
      document.getElementById('xcm-doc').editManager.layoutEditMode = { type: 'move' };
    });
    const s0 = (await snap(page)).rotSpan;
    check('AB: 회전 걸침 프레임 확보', s0.found === true && s0.rotation === 30 && s0.spanAlive === true, `rot=${s0.rotation} span=${s0.spanAlive}`);
    const cx = (s0.rect.left + s0.rect.right) / 2;
    const cy = (s0.rect.top + s0.rect.bottom) / 2;
    // 좌측으로 약 2.5단 이동 → 단일 면 수렴(걸침 해소).
    const ppm = await page.evaluate(() => document.getElementById('xcm-doc').ppm);
    await drag(page, cx, cy, -Math.round(2.5 * 28.33 * ppm), 0);
    const s1 = (await snap(page)).rotSpan;
    check('AB: 회전 걸침→비걸침 해소 (descriptor 소거)', s1.spanAlive === false && s1.descriptor === null, `span=${s1.spanAlive} desc=${JSON.stringify(s1.descriptor)}`);
    // 단수 보존(B-25) = 선언 총단수(소유 2 + dest 2 = 4)가 단일 면 폭으로 보존된다.
    // 회전이 descriptor 경로에 개입해 거터 mm→단 환산으로 단수가 뒤틀리던 결함(사용자 보고)의
    // 회귀 방어 — 비회전과 동일한 총단수 보존을 단언한다.
    check('AB: 단수 보존 (총단수 4 유지, 비회전 B-25와 동일)', s1.declaredWidth === 4, `W ${s0.declaredWidth}→${s1.declaredWidth}`);
    check('AB: 회전 보존 (표시 파라미터)', s1.rotation === 30, `rot=${s1.rotation}`);
    check('AB: 수렴 후 콘텐츠·라벨 보존', s1.textFrameCount === 1 && s1.textLens[0] === CELL_TEXT.length && s1.label === '텍스트', `tf=${s1.textFrameCount} len=${s1.textLens[0]} label=${s1.label}`);
  }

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
