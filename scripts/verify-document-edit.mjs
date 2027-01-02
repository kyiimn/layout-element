/**
 * 문서-호스트 다중 페이지 편집 정합성 검증 (브라우저).
 *
 * DocumentData 마이그레이션 후 EditManager가 문서 요소를 호스트로 소유하는
 * 구조에서, 편집 컨트롤러(Insert/LayoutEdit/PlaceGun)의 다중 페이지 동작을
 * 실제 마우스 이벤트로 검증한다. 이 세션에서 구현한 다음 계약이 유지되는지
 * 확인한다:
 *
 *  1. 삽입 — 마우스가 처음 눌린(press) 페이지가 편집 페이지다. 드래그가 타
 *     페이지로 넘치더라도 삽입은 press 페이지 안에 한정된다.
 *  2. 삽입 — 문서 배경(페이지 없음) press는 드래그를 시작하지 않는다.
 *  3. 일반 move — 커서가 타 페이지 위로 넘어가면 reparent 시각화로 전환되고
 *     드롭 시 그 페이지로 이동(reparent)된다.
 *  4. 일반 move — 같은 페이지 드롭은 기존 클램프 이동을 유지한다 (회귀 방어).
 *  5. reparent 모드 — 페이지 간 컨테이너 이동이 자유롭다.
 *  6. 다중 선택 move — 선택된 모든 프레임이 함께 타 페이지로 이동한다
 *     (targetState.dragMoved 전파 수정의 검증).
 *  7. 데이터 정합성 — 모든 연산 후 document.data(엔진 추출)와 DOM 구조가
 *     일치한다. 페이지 런타임 에러가 없다.
 *
 * 실행: npx tsx scripts/verify-document-edit.mjs
 * dev server(5174 → 5175 → 5173 순 탐지) 필요. 없으면 포트 5197 자체 스폰.
 *
 * @file scripts/verify-document-edit.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { ensureDevServer } from './lib/dev-server.mjs';
import { createHarness, getPackageRoot } from './lib/harness.mjs';


const pkgRoot = getPackageRoot(import.meta.url);
const BASE_PORT = 5197;

const BASE_URL_CANDIDATES = [
  'http://localhost:5174',
  'http://localhost:5175',
  'http://localhost:5173',
];

const VERIFY_PAGE = '/examples/document-edit-verify.html';

/**
 * 후보 URL이 이 패키지의 Vite 서버인지 검증한다.
 *
 * @param {string} url - 후보 base URL
 * @returns {Promise<boolean>} 검증 페이지 서빙 여부
 */
const { baseUrl, stop } = await ensureDevServer({ port: BASE_PORT, pkgRoot, probeOptions: { path: VERIFY_PAGE, expectedText: '<title>Document Edit Verify</title>' } });

const harness = createHarness();
const { check, failures } = harness;
const pageErrors = [];
let browser;
try {
  browser = await launchBrowser();
  // 뷰포트 높이: 문서가 페이지를 세로로 적재하므로 2페이지(2×686px+)가 모두
  // 보이도록 1500px로 확대한다 — 드롭 지점이 뷰포트 밖이면 elementsFromPoint가
  // 빈 스택을 반환해 테스트가 무효화된다.
  const page = await browser.newPage({ viewport: { width: 1700, height: 1500 } });
  page.on('pageerror', err => pageErrors.push(err.message));

  await page.goto(`${baseUrl}${VERIFY_PAGE}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(
    () => document.getElementById('ready-flag')?.textContent === 'DOC_VERIFY_READY',
    { timeout: 30_000 },
  );
  await page.waitForTimeout(500);

  /**
   * 검증 항목을 기록한다.
   *
   * @param {string} name - 항목명
   * @param {boolean} ok - 통과 여부
   * @param {string} detail - 부가 정보
   */
  /** 두 값의 근사 동등 비교 (mm 부동소수 오차 허용). */
  const near = (a, b, eps = 0.6) => Math.abs(a - b) <= eps;

  /**
   * 페이지/프레임의 화면 rect를 조회한다.
   *
   * @param {string} id - 요소 id
   * @returns {Promise<{x: number, y: number, w: number, h: number}>} 화면 rect
   */
  const rectOf = (id) => page.evaluate((elId) => {
    const r = document.getElementById(elId).getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }, id);

  /**
   * 신뢰 마우스 드래그를 수행한다 (rAF 시각 적용 대기 포함).
   *
   * @param {number} x1 - 시작 x
   * @param {number} y1 - 시작 y
   * @param {number} x2 - 끝 x
   * @param {number} y2 - 끝 y
   */
  async function drag(x1, y1, x2, y2) {
    await page.mouse.move(x1, y1);
    await page.mouse.down();
    await page.mouse.move((x1 + x2) / 2, (y1 + y2) / 2, { steps: 4 });
    await page.mouse.move(x2, y2, { steps: 4 });
    await page.waitForTimeout(90);
    await page.mouse.up();
    await page.waitForTimeout(150);
  }

  /**
   * 문서 구조 스냅샷을 조회한다.
   *
   * @returns {Promise<object>} 페이지별 자식 id 목록과 프레임 소속 페이지
   */
  const readDoc = () => page.evaluate(() => {
    const doc = document.getElementById('doc');
    const em = doc.editManager;
    const pageOf = (id) => {
      const el = document.getElementById(id);
      if (!el) return null;
      const p = el.closest('x-layout-page');
      return p ? p.id : null;
    };
    const childIds = (pageId) => {
      const p = document.getElementById(pageId);
      if (!p) return [];
      return Array.from(p.children)
        .filter((c) => c.localName === 'x-layout-frame')
        .map((c) => c.id);
    };
    return {
      em: { insertMode: em.insertMode?.type ?? null, layoutEditMode: em.layoutEditMode, layoutEditType: em.layoutEditType },
      p1Children: childIds('doc-p1'),
      p2Children: childIds('doc-p2'),
      dataP1: (doc.data.pages[0]?.children ?? []).map((c) => c.id),
      dataP2: (doc.data.pages[1]?.children ?? []).map((c) => c.id),
      frameMovePage: pageOf('frame-move'),
      frameRepPage: pageOf('frame-rep'),
      frameMsAPage: pageOf('frame-ms-a'),
      frameMsBPage: pageOf('frame-ms-b'),
      frameXStaticPage: pageOf('frame-xstatic'),
      frameXNestPage: pageOf('frame-xnest'),
      frameXDirtyPage: pageOf('frame-xdirty'),
      frameXNestParent: pageOf('frame-xnest')
        ? document.getElementById('frame-xnest').parentElement?.id ?? null
        : null,
      frameMovePos: (() => {
        const f = document.getElementById('frame-move');
        return f ? { left: f.left, top: f.top, position: f.position } : null;
      })(),
      ppm: doc.ppm,
    };
  });

  const p1 = await rectOf('doc-p1');
  const p2 = await rectOf('doc-p2');

  // ── 0. 초기 구조 ───────────────────────────────────────────────

  {
    const s = await readDoc();
    check('초기: p1에 프레임 7개', s.p1Children.length === 7, `p1=${JSON.stringify(s.p1Children)}`);
    check('초기: p2에 프레임 0개', s.p2Children.length === 0, `p2=${JSON.stringify(s.p2Children)}`);
    check('초기: document.data round-trip 일치 (p1)',
      JSON.stringify(s.dataP1) === JSON.stringify(s.p1Children), `data=${JSON.stringify(s.dataP1)}`);
    check('초기: document.data round-trip 일치 (p2)',
      JSON.stringify(s.dataP2) === JSON.stringify(s.p2Children));
    check('초기: ppm 측정됨', s.ppm > 0, `ppm=${s.ppm}`);
  }

  // ── 1. 삽입 absolute → press 페이지(p2)에만 삽입 ────────────────

  {
    await page.evaluate(() => {
      const em = document.getElementById('doc').editManager;
      em.insertMode = { type: 'frame', position: 'absolute' };
    });
    const sx = p2.x + p2.w * 0.20;
    const sy = p2.y + p2.h * 0.30;
    const ex = sx + 30 * (await readDoc()).ppm;
    const ey = sy + 20 * (await readDoc()).ppm;
    await drag(sx, sy, ex, ey);
    await page.evaluate(() => {
      document.getElementById('doc').editManager.insertMode = null;
    });

    const s = await readDoc();
    const newFrames = s.p2Children.filter((id) => !['frame-move', 'frame-rep', 'frame-ms-a', 'frame-ms-b'].includes(id));
    check('삽입(absolute): press p2 → p2에 프레임 생성', newFrames.length === 1, `p2=${JSON.stringify(s.p2Children)}`);
    check('삽입(absolute): p1 무변경', s.p1Children.length === 7, `p1=${JSON.stringify(s.p1Children)}`);
    check('삽입(absolute): document.data에 반영', s.dataP2.length === 1 && s.dataP2[0] === newFrames[0],
      `dataP2=${JSON.stringify(s.dataP2)}`);

    const placed = await page.evaluate((elId) => {
      const f = document.getElementById(elId);
      return { left: f.left, top: f.top, width: f.width, height: f.height };
    }, newFrames[0]);
    const expectLeft = (sx - p2.x) / s.ppm;
    const expectTop = (sy - p2.y) / s.ppm;
    check('삽입(absolute): p2 로컬 mm 좌표 정확', near(placed.left, expectLeft) && near(placed.top, expectTop),
      `left=${placed.left} (expect≈${expectLeft.toFixed(2)}), top=${placed.top} (expect≈${expectTop.toFixed(2)})`);
  }

  // ── 2. 삽입 absolute → press 페이지(p1) 하단 빈 영역 ─────────────

  {
    await page.evaluate(() => {
      document.getElementById('doc').editManager.insertMode = { type: 'frame', position: 'absolute' };
    });
    const s0 = await readDoc();
    const sx = p1.x + p1.w * 0.30;
    const sy = p1.y + p1.h * 0.80;
    await drag(sx, sy, sx + 30 * s0.ppm, sy + 15 * s0.ppm);
    await page.evaluate(() => {
      document.getElementById('doc').editManager.insertMode = null;
    });

    const s = await readDoc();
    check('삽입(absolute): press p1 → p1에 프레임 생성', s.p1Children.length === 8, `p1=${JSON.stringify(s.p1Children)}`);
    check('삽입(absolute): p2 무변경', s.p2Children.length === 1);
  }

  // ── 3. 삽입: 문서 배경 press — 드래그 미시작 ─────────────────────

  {
    await page.evaluate(() => {
      document.getElementById('doc').editManager.insertMode = { type: 'frame', position: 'absolute' };
    });
    const before = await readDoc();
    // 두 페이지 사이의 간격(문서 배경) 지점 — rect 밖 보장: 두 페이지를 모두 벗어난
    // 오른쪽 여백을 사용한다.
    const bgX = Math.max(p1.x + p1.w, p2.x + p2.w) + 30;
    const bgY = Math.min(p1.y, p2.y) + 40;
    await drag(bgX, bgY, bgX + 80, bgY + 60);
    await page.evaluate(() => {
      document.getElementById('doc').editManager.insertMode = null;
    });

    const s = await readDoc();
    check('삽입: 문서 배경 press → 드래그 미시작 (p1 무변경)', s.p1Children.length === before.p1Children.length,
      `p1=${s.p1Children.length}`);
    check('삽입: 문서 배경 press → 드래그 미시작 (p2 무변경)', s.p2Children.length === before.p2Children.length,
      `p2=${s.p2Children.length}`);
  }

  // ── 4. 삽입 static → p2 그리드 스냅 ─────────────────────────────

  {
    await page.evaluate(() => {
      document.getElementById('doc').editManager.insertMode = { type: 'frame', position: 'static' };
    });
    const s0 = await readDoc();
    const sx = p2.x + p2.w * 0.60;
    const sy = p2.y + p2.h * 0.30;
    await drag(sx, sy, sx + 30 * s0.ppm, sy + 20 * s0.ppm);
    await page.evaluate(() => {
      document.getElementById('doc').editManager.insertMode = null;
    });

    const s = await readDoc();
    check('삽입(static): p2에 프레임 생성', s.p2Children.length === 2, `p2=${JSON.stringify(s.p2Children)}`);
    const staticFrame = await page.evaluate((ids) => {
      for (const id of ids) {
        const f = document.getElementById(id);
        if (f && f.position === 'static') return { left: f.left, top: f.top, width: f.width, height: f.height };
      }
      return null;
    }, s.p2Children);
    check('삽입(static): 그리드 정수 좌표 (컬럼/라인)',
      staticFrame !== null
      && Number.isInteger(staticFrame.left) && Number.isInteger(staticFrame.top)
      && Number.isInteger(staticFrame.width) && Number.isInteger(staticFrame.height)
      && staticFrame.left >= 0 && staticFrame.left < 4
      && staticFrame.width >= 1 && staticFrame.width <= 4,
      staticFrame ? `left=${staticFrame.left} top=${staticFrame.top} w=${staticFrame.width} h=${staticFrame.height}` : 'not found');
  }

  // ── 5. 일반 move: 같은 페이지 이동 (회귀 방어) ────────────────────

  {
    await page.evaluate(() => {
      const em = document.getElementById('doc').editManager;
      em.layoutEditMode = { type: 'move' };
    });
    const before = await readDoc();
    const fr = await rectOf('frame-move');
    const startX = fr.x + fr.w / 2;
    const startY = fr.y + fr.h / 2;
    // p1 내부의 다른 지점으로 이동 (같은 페이지)
    const targetX = p1.x + p1.w * 0.75;
    const targetY = p1.y + p1.h * 0.55;
    await drag(startX, startY, targetX, targetY);

    const s = await readDoc();
    const moved = s.frameMovePos;
    const posChanged = moved.left !== 0 || moved.top !== 0;
    check('move(같은 페이지): 소속 페이지 유지 p1', s.frameMovePage === 'doc-p1', `page=${s.frameMovePage}`);
    check('move(같은 페이지): 위치 변경됨 (static 그리드)', posChanged, `left=${moved?.left} top=${moved?.top}`);
    check('move(같은 페이지): p1/p2 프레임 수 무변경',
      s.p1Children.length === before.p1Children.length && s.p2Children.length === before.p2Children.length,
      `p1=${s.p1Children.length} p2=${s.p2Children.length}`);
    await page.evaluate(() => {
      document.getElementById('doc').editManager.layoutEditMode = false;
      document.getElementById('doc').editManager.clearLayoutSelection(false);
    });
  }

  // ── 6. 일반 move: 페이지 간 이동 (p1 → p2) ───────────────────────

  {
    await page.evaluate(() => {
      const em = document.getElementById('doc').editManager;
      em.layoutEditMode = { type: 'move' };
    });
    const before = await readDoc();
    const fr = await rectOf('frame-move');
    // p2의 프레임 없는 영역 (하단 좌측)
    const dropX = p2.x + p2.w * 0.15;
    const dropY = p2.y + p2.h * 0.70;
    await drag(fr.x + fr.w / 2, fr.y + fr.h / 2, dropX, dropY);

    const s = await readDoc();
    check('move(페이지 간): frame-move 소속 p1 → p2', s.frameMovePage === 'doc-p2', `page=${s.frameMovePage}`);
    check('move(페이지 간): p1에서 제거됨', !s.p1Children.includes('frame-move'), `p1=${JSON.stringify(s.p1Children)}`);
    check('move(페이지 간): p2에 존재', s.p2Children.includes('frame-move'), `p2=${JSON.stringify(s.p2Children)}`);
    check('move(페이지 간): document.data에 반영',
      s.dataP2.includes('frame-move') && !s.dataP1.includes('frame-move'),
      `dataP1=${JSON.stringify(s.dataP1)} dataP2=${JSON.stringify(s.dataP2)}`);
    await page.evaluate(() => {
      document.getElementById('doc').editManager.layoutEditMode = false;
      document.getElementById('doc').editManager.clearLayoutSelection(false);
    });
  }

  // ── 7. 다중 선택 move: 페이지 간 이동 (dragMoved 전파 검증) ──────

  {
    await page.evaluate(() => {
      const em = document.getElementById('doc').editManager;
      em.selectLayout(['frame-ms-a', 'frame-ms-b']);
      em.layoutEditMode = { type: 'move' };
    });
    const fr = await rectOf('frame-ms-a');
    // p2의 프레임 없는 영역 (상단 좌측) — ms-a는 0-1단, ms-b는 2-3단으로
    // 클램프 없이 나란히 착지해야 한다(B-31). 하단 우측(70%) 드롭은 우측
    // 가장자리 containment 클램프로 ms-b가 ms-a와 같은 셀에 겹치고, 8b의
    // elementsFromPoint가 최상위 ms-b를 컨테이너로 오선해 중첩 reparent
    // 대상이 모호해진다.
    const dropX = p2.x + p2.w * 0.25;
    const dropY = p2.y + p2.h * 0.15;
    await drag(fr.x + fr.w / 2, fr.y + fr.h / 2, dropX, dropY);

    const s = await readDoc();
    check('다중 선택 move: frame-ms-a 소속 p1 → p2', s.frameMsAPage === 'doc-p2', `page=${s.frameMsAPage}`);
    check('다중 선택 move: frame-ms-b 소속 p1 → p2', s.frameMsBPage === 'doc-p2', `page=${s.frameMsBPage}`);
    const msPos = await page.evaluate(() => {
      const a = document.getElementById('frame-ms-a');
      const b = document.getElementById('frame-ms-b');
      return { aLeft: a.left, aTop: a.top, bLeft: b.left, bTop: b.top };
    });
    // B-31 회귀 방어 — 보조 프레임의 상대 오프셋 보존: stale lastClient(0,0)
    // 파생이 보조 프레임을 타깃 면 좌상단 셀로 클램프시키던 B-23 계열 결함의
    // 방어망. 두 프레임은 p1 배치와 같은 +2단 오프셋으로, 클램프 없이 착지한다.
    check('다중 선택 move: 클램프 없는 나란히 착지 (ms-a 0-1단·ms-b 2-3단)',
      msPos.aLeft === 0 && msPos.bLeft === 2,
      `aLeft=${msPos.aLeft} bLeft=${msPos.bLeft}`);
    check('다중 선택 move: 보조 프레임 상대 오프셋 보존 (B-31)',
      msPos.bLeft - msPos.aLeft === 2 && msPos.bTop === msPos.aTop,
      `a=(${msPos.aLeft},${msPos.aTop}) b=(${msPos.bLeft},${msPos.bTop})`);
    check('다중 선택 move: document.data에 반영',
      s.dataP2.includes('frame-ms-a') && s.dataP2.includes('frame-ms-b')
      && !s.dataP1.includes('frame-ms-a') && !s.dataP1.includes('frame-ms-b'),
      `dataP1=${JSON.stringify(s.dataP1)} dataP2=${JSON.stringify(s.dataP2)}`);
    await page.evaluate(() => {
      const em = document.getElementById('doc').editManager;
      em.layoutEditMode = false;
      em.clearLayoutSelection(false);
    });
  }

  // ── 8. reparent 모드: 페이지 간 이동 (p1 → p2) ───────────────────

  {
    await page.evaluate(() => {
      const em = document.getElementById('doc').editManager;
      em.selectLayoutExclusive(document.getElementById('frame-rep'));
      em.layoutEditMode = { type: 'reparent' };
    });
    const fr = await rectOf('frame-rep');
    const dropX = p2.x + p2.w * 0.40;
    const dropY = p2.y + p2.h * 0.85;
    await drag(fr.x + fr.w / 2, fr.y + fr.h / 2, dropX, dropY);

    const s = await readDoc();
    check('reparent(페이지 간): frame-rep 소속 p1 → p2', s.frameRepPage === 'doc-p2', `page=${s.frameRepPage}`);
    check('reparent(페이지 간): document.data에 반영',
      s.dataP2.includes('frame-rep') && !s.dataP1.includes('frame-rep'),
      `dataP1=${JSON.stringify(s.dataP1)} dataP2=${JSON.stringify(s.dataP2)}`);
    await page.evaluate(() => {
      const em = document.getElementById('doc').editManager;
      em.layoutEditMode = false;
      em.clearLayoutSelection(false);
    });
  }

  // ── 8a. static cross-page (p1 → p2): 스냅 프리뷰 + 드롭 ─────────

  {
    await page.evaluate(() => {
      const em = document.getElementById('doc').editManager;
      em.selectLayoutExclusive(document.getElementById('frame-xstatic'));
      em.layoutEditMode = { type: 'move' };
    });
    const fr = await rectOf('frame-xstatic');
    const startX = fr.x + fr.w / 2;
    const startY = fr.y + fr.h / 2;
    // p2 중앙 부근 — 컬럼/라인 경계에서 떨어진 지점 (스냅 미적용 시 비정렬)
    const midX = p2.x + p2.w * 0.30;
    const midY = p2.y + p2.h * 0.37;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(midX, midY, { steps: 6 });
    await page.waitForTimeout(150);

    // mid-drag: p2 그리드 셀 정렬 확인 (스냅 프리뷰)
    const snap = await page.evaluate(() => {
      const doc = document.getElementById('doc');
      const pageEl = document.getElementById('doc-p2');
      const f = document.getElementById('frame-xstatic');
      const ppmVal = doc.ppm;
      const m = pageEl.model;
      const fr = f.getBoundingClientRect();
      const pr = pageEl.getBoundingClientRect();
      const leftMm = (fr.left - pr.left) / ppmVal;
      const topMm = (fr.top - pr.top) / ppmVal;
      const colDistPx = Math.min(...m.columnCoords.map((c) => Math.abs(leftMm - c.x1))) * ppmVal;
      const editAreaTop = m.columnCoords[0].y1;
      const lineDistPx = Math.min(
        ...Array.from({ length: 60 }, (_, k) => Math.abs(topMm - (editAreaTop + m.lineHeight * k))),
      ) * ppmVal;
      return { colDistPx, lineDistPx };
    });
    check('static cross-page: 프리뷰 p2 컬럼 경계 정렬',
      snap.colDistPx < 1.5, `colDist=${snap.colDistPx.toFixed(2)}px`);
    check('static cross-page: 프리뷰 p2 라인 경계 정렬',
      snap.lineDistPx < 1.5, `lineDist=${snap.lineDistPx.toFixed(2)}px`);

    await page.mouse.up();
    await page.waitForTimeout(150);
    await page.evaluate(() => {
      const em = document.getElementById('doc').editManager;
      em.layoutEditMode = false;
      em.clearLayoutSelection(false);
    });

    const s = await readDoc();
    check('static cross-page: frame-xstatic 소속 p1 → p2',
      s.frameXStaticPage === 'doc-p2', `page=${s.frameXStaticPage}`);
    const pos = await page.evaluate(() => {
      const f = document.getElementById('frame-xstatic');
      const tf = f.items[0];
      const content = tf ? tf.content : '';
      return {
        left: f.left, top: f.top, width: f.width, height: f.height,
        position: f.position,
        hasText: typeof content === 'string' ? content.length > 0 : content.length > 0,
        textLen: Array.isArray(content) ? content.length : content.length,
      };
    });
    check('static cross-page: position static 유지', pos.position === 'static', `position=${pos.position}`);
    check('static cross-page: 정수 그리드 좌표 (컬럼/라인)',
      Number.isInteger(pos.left) && Number.isInteger(pos.top)
      && Number.isInteger(pos.width) && Number.isInteger(pos.height)
      && pos.left >= 0 && pos.left < 4 && pos.top >= 0,
      `left=${pos.left} top=${pos.top} w=${pos.width} h=${pos.height}`);
    check('static cross-page: 텍스트 자식 보존 (유실 없음)', pos.hasText, `textLen=${pos.textLen}`);
  }

  // ── 8b. static → p2 기존 static 프레임 위에 드롭 (중첩) ─────────

  {
    // frame-ms-a는 시나리오 7에서 p2로 이동한 빈 static 프레임 (2x8).
    // frame-xnest (2x6, 빈 static)를 그 위에 드롭 → 중첩 reparent.
    const msARect = await rectOf('frame-ms-a');
    await page.evaluate(() => {
      const em = document.getElementById('doc').editManager;
      em.selectLayoutExclusive(document.getElementById('frame-xnest'));
      em.layoutEditMode = { type: 'move' };
    });
    const fr = await rectOf('frame-xnest');
    await drag(fr.x + fr.w / 2, fr.y + fr.h / 2, msARect.x + msARect.w / 2, msARect.y + msARect.h / 2);

    const s = await readDoc();
    check('static 중첩: frame-xnest frame-ms-a 안으로 이동',
      s.frameXNestPage === 'doc-p2' && s.frameXNestParent === 'frame-ms-a',
      `page=${s.frameXNestPage} parent=${s.frameXNestParent}`);
    const nested = await page.evaluate(() => {
      const f = document.getElementById('frame-xnest');
      return { left: f.left, top: f.top, position: f.position, width: f.width, height: f.height };
    });
    check('static 중첩: position static 유지', nested.position === 'static', `position=${nested.position}`);
    // 드롭 지점(ms-a 중심) 기준 중심 착지 — 6라인 프레임이 8라인 컨테이너 중심에
    // 놓이면 top=1이 정확하다. 과거 top=0은 outside 진입 시점 앵커의 사전 이동
    // 무시(경계 걸침 오프셋) 산물이었다(B-23: 시작 상자+전체 델타 의미로 교정).
    check('static 중첩: 호스트 그리드 정수 좌표',
      Number.isInteger(nested.left) && Number.isInteger(nested.top)
      && nested.left === 0 && nested.top === 1,
      `left=${nested.left} top=${nested.top}`);
    await page.evaluate(() => {
      const em = document.getElementById('doc').editManager;
      em.layoutEditMode = false;
      em.clearLayoutSelection(false);
    });
  }

  // ── 8c. reparent 실패 → 롤백 (프레임 유실 없음) ─────────────────
  //
  // DOM textFrame 엔진(`tf.engine`)과 FrameEngine 트리 내부의 TextFrameEngine은
  // 별개 인스턴스다 (엔진-우선 원칙 — DOM 엘리먼트는 자체 엔진 소유). dirty 내부
  // 엔진은 검증 스크립트에서 도달 불가하므로, `_tryReparent`의 롤백 기계를 직접
  // 검증한다: appendChildData가 실패하면(1회 실패 주입) 프레임은 원 컨테이너·원
  // 위치로 복원되어야 한다 (유실 없음 — 변경 C-2/C-3 계약).

  {
    // appendChildData를 실패하도록 monkey-patch — p2 페이지 + p2 내부 모든 frame.
    // (드랍 지점이 페이지 배경이든 기존 frame 위든 항상 실패를 트리거해 롤백 검증)
    await page.evaluate(() => {
      const fail = () => { throw new Error('INJECT_REPARENT_FAILURE'); };
      const p2 = document.getElementById('doc-p2');
      p2.appendChildData = fail;
      p2.querySelectorAll('x-layout-frame').forEach((f) => { f.appendChildData = fail; });
    });
    await page.evaluate(() => {
      const em = document.getElementById('doc').editManager;
      em.selectLayoutExclusive(document.getElementById('frame-xdirty'));
      em.layoutEditMode = { type: 'move' };
    });
    const fr = await rectOf('frame-xdirty');
    const dropX = p2.x + p2.w * 0.45;
    const dropY = p2.y + p2.h * 0.55;
    await drag(fr.x + fr.w / 2, fr.y + fr.h / 2, dropX, dropY);
    await page.evaluate(() => {
      const em = document.getElementById('doc').editManager;
      em.layoutEditMode = false;
      em.clearLayoutSelection(false);
      // monkey-patch 원복: own property 제거 → prototype 메서드 복원
      const p2 = document.getElementById('doc-p2');
      delete p2.appendChildData;
      p2.querySelectorAll('x-layout-frame').forEach((f) => { delete f.appendChildData; });
    });

    const s = await readDoc();
    check('reparent 롤백: frame-xdirty 유실 없음 (p1 복원)',
      s.frameXDirtyPage === 'doc-p1', `page=${s.frameXDirtyPage}`);
    const restored = await page.evaluate(() => {
      const f = document.getElementById('frame-xdirty');
      const tf = f.items[0];
      const content = tf ? tf.content : '';
      return {
        left: f.left, top: f.top, position: f.position,
        hasText: content.length > 0, textLen: content.length,
      };
    });
    check('reparent 롤백: 원위치 복원 (left=0, top=32)',
      restored.left === 0 && restored.top === 32,
      `left=${restored.left} top=${restored.top}`);
    check('reparent 롤백: position static 유지', restored.position === 'static', `position=${restored.position}`);
    check('reparent 롤백: 텍스트 자식 보존', restored.hasText, `textLen=${restored.textLen}`);
    check('reparent 롤백: 런타임 에러 없음', pageErrors.length === 0,
      pageErrors.length > 0 ? `errors=${JSON.stringify(pageErrors)}` : '');
  }

  // ── 8d. editableRootId = 문서 id → cross-page static 이동 ──────
  //
  // layout-ui는 layout role에서 setEditableRootId(문서 id)를 호출한다. 문서는
  // frame이 아니므로 `_findReparentContainer`가 문서를 LayoutFrameElement로
  // 위장하면 페이지가 전부 스킵되고 grid 없는 문서가 컨테이너로 반환되어 static
  // reparent가 중단됐다(실사용 버그). rootFrame을 instanceof로 검증하는 수정의
  // 회귀 방어다.

  {
    await page.evaluate(() => {
      const doc = document.getElementById('doc');
      const em = doc.editManager;
      em.setEditableRootId(doc.id);   // layout role: 문서 루트
      em.selectLayoutExclusive(document.getElementById('frame-xdirty'));
      em.layoutEditMode = { type: 'move' };
    });
    const fr = await rectOf('frame-xdirty');
    // p2의 빈 바닥(프레임 없는 영역) — 페이지 레벨 reparent 보장
    const dropX = p2.x + p2.w * 0.15;
    const dropY = p2.y + p2.h * 0.5;
    await drag(fr.x + fr.w / 2, fr.y + fr.h / 2, dropX, dropY);
    await page.evaluate(() => {
      const doc = document.getElementById('doc');
      const em = doc.editManager;
      em.layoutEditMode = false;
      em.clearLayoutSelection(false);
      em.setEditableRootId(null);
    });

    const s = await readDoc();
    check('editableRootId=문서: frame-xdirty 소속 p1 → p2',
      s.frameXDirtyPage === 'doc-p2', `page=${s.frameXDirtyPage}`);
    const pos = await page.evaluate(() => {
      const f = document.getElementById('frame-xdirty');
      return { left: f.left, top: f.top, position: f.position };
    });
    check('editableRootId=문서: position static 유지', pos.position === 'static', `position=${pos.position}`);
    check('editableRootId=문서: 정수 그리드 좌표',
      Number.isInteger(pos.left) && Number.isInteger(pos.top),
      `left=${pos.left} top=${pos.top}`);
    const zi = await page.evaluate(() => {
      const f = document.getElementById('frame-xdirty');
      const p2 = document.getElementById('doc-p2');
      const fz = f.zIndex;
      const frames = Array.from(p2.children).filter((c) => c.localName === 'x-layout-frame');
      const maxOther = frames.filter((x) => x !== f).reduce((m, x) => Math.max(m, x.zIndex), 0);
      return { fz, maxOther };
    });
    check('editableRootId=문서: z-index 최고값 (maxZ+1)', zi.fz > zi.maxOther,
      `zIndex=${zi.fz} maxOther=${zi.maxOther}`);
  }

  // ── 9. 최종 정합성 ─────────────────────────────────────────────

  {
    const s = await readDoc();
    const domP1 = JSON.stringify(s.p1Children);
    const domP2 = JSON.stringify(s.p2Children);
    const dataP1 = JSON.stringify(s.dataP1);
    const dataP2 = JSON.stringify(s.dataP2);
    check('최종: DOM === document.data (p1)', domP1 === dataP1, `dom=${domP1} data=${dataP1}`);
    check('최종: DOM === document.data (p2)', domP2 === dataP2, `dom=${domP2} data=${dataP2}`);
    check('최종: 모든 원본 프레임 p2로 이동 (p1에는 삽입 프레임만)',
      s.frameMovePage === 'doc-p2' && s.frameRepPage === 'doc-p2'
      && s.frameMsAPage === 'doc-p2' && s.frameMsBPage === 'doc-p2');
    check('최종: 페이지 런타임 에러 없음', pageErrors.length === 0,
      pageErrors.length > 0 ? `errors=${JSON.stringify(pageErrors)}` : '');
  }

  // ── 10. 레거시 문서 정규화 — geometry(padding 4면) 보존 ────────
  // 레거시(children 루트) 파일 래핑에서 padding이 pages[0]에 복사되지 않으면
  // 페이지 그리드가 좌측 0부터 시작해 컬럼 폭 합계보다 남은 폭이 전부 우측
  // 여백으로 보인다 (실제 사용자 보고: "여백이 우측에만 적용"). pdf-gen도 같은
  // 정규화를 거치므로 인쇄 패리티까지 무너진다.

  {
    const legacy = await page.evaluate(async () => {
      const { normalizeDocumentData } = await import('/src/index.ts');
      return normalizeDocumentData({
        width: 391, height: 545,
        paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
        columns: [57.666, 57.666, 57.666, 57.666, 57.666, 57.666], gap: 5,
        paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 },
        children: [{ type: 'frame', id: 'legacy-f1', left: 0, top: 0, width: 2, height: 10, position: 'static' }],
      });
    });
    const p = legacy.pages[0];
    check('레거시 정규화: pages[0]에 padding 4면 복사',
      p.paddingTop === 10 && p.paddingRight === 10 && p.paddingBottom === 10 && p.paddingLeft === 10,
      `pt=${p.paddingTop} pr=${p.paddingRight} pb=${p.paddingBottom} pl=${p.paddingLeft}`);
    check('레거시 정규화: children이 pages[0].children으로 래핑',
      Array.isArray(p.children) && p.children.length === 1 && p.children[0].id === 'legacy-f1');
    check('레거시 정규화: 문서 레벨 padding 유지 (새 페이지 기본값)',
      legacy.paddingTop === 10 && legacy.paddingLeft === 10);
    const colSum = p.columns.reduce((a, b) => a + b, 0) + p.gap * (p.columns.length - 1);
    check('레거시 정규화: 그리드 정합 (컬럼+간격 === 콘텐츠 폭)',
      Math.abs(colSum - (p.width - p.paddingLeft - p.paddingRight)) < 0.01,
      `colSum=${colSum.toFixed(2)} content=${p.width - p.paddingLeft - p.paddingRight}`);
  }


} finally {
  if (browser) await browser.close().catch(() => {});
  await stop();
}

console.log(`\n=== Results: ${harness.passCount} passed, ${harness.failCount} failed ===`);
if (harness.failCount > 0) {
  console.log('Failures:');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}