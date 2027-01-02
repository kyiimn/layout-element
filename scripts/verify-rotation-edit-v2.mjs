/**
 * 프레임 회전 편집 v2 정합성 검증 (브라우저) — docs/EDITING_LAYOUT.md § 9.1.
 *
 * v2(A안)의 핵심 계약을 검증한다:
 * 1. 순수 함수 — `anchorDelta`(§4-2 시각 앵커 보정)·`inverseRotateDelta`/`isTranslationOnly`
 *    180° fast-path(A-1)·rotation=0 항등(RC-3)
 * 2. 가드 제거 — 리사이즈 핸들 표시(G-2)·insert/placegun 진입 허용(G-3/G-4)·마키(G-6)
 * 3. 통합 — 회전 absolute 리사이즈(정확한 로컬 델타 + 반대 nw 코너 화면 불변 ±0.5px,
 *    V2-2/M-1/M-2 검출력)·static 단수 리사이즈(비회전 회귀 + 회전 방향 V2-6)·
 *    rotation=0 리사이즈 회귀(V2-8)·θ=180 printPostData rotation 포함(V2-19/A-1)
 * 4. 마키 드래그 실측(V2-9)·회전 AABB 클램프 상한(V2-5/M-3)·최소 크기 하한(V2-7)·
 *    8핸들 고정점 불변 sweep(V2-4/V2-20/M-7)·혼합 회전 다중 선택 전파(V2-21/B-1)·
 *    회전 컨테이너 placegun 실배치(V2-10/B-3)
 *
 * 검출력 변이(M-1~M-7)는 소스 일시 되돌림 후 본 스크립트 재실행으로 수행한다(별도 단계).
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-rotation-edit-v2.mjs   # ALL PASS (서버 없으면 자동 기동)
 * ```
 *
 * @file scripts/verify-rotation-edit-v2.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { ensureDevServer } from './lib/dev-server.mjs';
import { createHarness, getPackageRoot } from './lib/harness.mjs';

const pkgRoot = getPackageRoot(import.meta.url);
const BASE_PORT = 5221;

const { baseUrl, stop } = await ensureDevServer({
  port: BASE_PORT,
  pkgRoot,
  probeOptions: { path: '/examples/rotation-edit-v2.html', expectedText: '<title>Rotation Edit v2 Verify</title>' },
});

const harness = createHarness();
const { check, failures } = harness;
const pageErrors = [];
let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1600, height: 1000 });
  page.on('pageerror', err => { pageErrors.push(err.message); console.error('[pageerror]', err.message); });

  const approx = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

  await page.goto(`${baseUrl}/examples/rotation-edit-v2.html`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.rotV2Ready === true, { timeout: 30_000 });

  // ═══ 1. 순수 함수 — anchorDelta (§4-2) ═══
  console.log('\n[1] anchorDelta 시각 앵커 보정 (순수 함수)');
  {
    // worked example (§4-2): θ=90°, right 핸들, W 100→120, H 50
    //   Δleft = (100−120)/2 = −10, Δtop = (120−100)/2 = +10
    const r = await page.evaluate(() => window.__rotV2.anchorDelta('right', 90, 100, 50, 40, 40, 120, 50));
    check('1a. θ=90 right W100→120 → Δleft=−10', approx(r.left - 40, -10), `left=${r.left}`);
    check('1b. θ=90 right W100→120 → Δtop=+10', approx(r.top - 40, +10), `top=${r.top}`);

    // rotation=0 항등 (RC-3 byte-identity)
    const id = await page.evaluate(() => window.__rotV2.anchorDelta('right', 0, 100, 50, 40, 40, 120, 50));
    check('1c. θ=0 → 원점 그대로 (RC-3 항등)', id.left === 40 && id.top === 40, `left=${id.left} top=${id.top}`);

    // 원점 고정 핸들(right/bottom/se)에서 Δleft/Δtop은 원점 이동 없음(크기만 변화)
    // left 핸들: q0=(W,0), q1=(W′,0) — W 100→80 이면 반대(우측) 모서리 고정
    const l = await page.evaluate(() => window.__rotV2.anchorDelta('left', 90, 100, 50, 40, 40, 80, 50));
    // θ=90 left: bx(q0=(100,0),100,50)=50+cos90(100-50)-sin90(0-25)=50+0+25=75
    //            bx(q1=(80,0),80,50)=40+0+25=65 → left = 40+75-65 = 50
    //            by(q0)=25+sin90(100-50)=75 ; by(q1)=25+sin90(80-40)=65 → top = 40+75-65 = 50
    check('1d. θ=90 left W100→80 → 원점 재산출 (right 모서리 고정)', approx(l.left, 50) && approx(l.top, 50), `left=${l.left} top=${l.top}`);

    // 8핸들 전부 정의(예외 throw 없음)
    const all = await page.evaluate(() => {
      const out = [];
      for (const h of ['top', 'bottom', 'left', 'right', 'nw', 'ne', 'sw', 'se']) {
        out.push(window.__rotV2.anchorDelta(h, 45, 100, 50, 40, 40, 110, 55));
      }
      return out.every(v => Number.isFinite(v.left) && Number.isFinite(v.top));
    });
    check('1e. 8핸들 전부 유한값 반환 (정의 완결)', all === true);
  }

  // ═══ 2. 순수 함수 — 180° fast-path (A-1) ═══
  console.log('\n[2] 180° fast-path (리뷰 A-1)');
  {
    const r = await page.evaluate(() => {
      const t180 = window.__rotV2.rotationAboutCenterTransform(180, 50, 25);
      return {
        a: t180.a, b: t180.b, c: t180.c, d: t180.d,
        rot: window.__rotV2.inverseRotateDelta(t180, 10, 5),
        isTrans: window.__rotV2.isTranslationOnly(t180),
        rot0: window.__rotV2.inverseRotateDelta(window.__rotV2.rotationAboutCenterTransform(0, 0, 0), 10, 5),
      };
    });
    check('2a. θ=180 선형부 −I (a=d=−1)', approx(r.a, -1) && approx(r.d, -1), `a=${r.a} d=${r.d}`);
    check('2b. inverseRotateDelta(180°, 10, 5) = (−10, −5) — 방향 반전 정합',
      approx(r.rot.dx, -10, 1e-9) && approx(r.rot.dy, -5, 1e-9), `dx=${r.rot.dx} dy=${r.rot.dy}`);
    check('2c. isTranslationOnly(180°) = false (print 회전 반영)', r.isTrans === false);
    check('2d. θ=0 항등 (RC-3 byte-identity)', r.rot0.dx === 10 && r.rot0.dy === 5, `dx=${r.rot0.dx} dy=${r.rot0.dy}`);
  }

  // ═══ 3. 가드 제거 — 리사이즈 핸들 표시 (G-2, V2-1) ═══
  console.log('\n[3] 회전 프레임 리사이즈 핸들 표시 (G-2)');
  {
    const r = await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      const frame = document.getElementById('rotframe');
      manager.layoutEditMode = true;
      manager.clearLayoutSelection(false);
      frame.rotation = 30;
      manager.selectLayout(frame);
      const handles = Array.from(frame.shadowRoot.querySelectorAll('.resize-handle'));
      const visible = handles.filter(h => getComputedStyle(h).display !== 'none');
      const cursors = handles.map(h => h.style.cursor).filter(c => c !== '');
      manager.clearLayoutSelection(false);
      manager.layoutEditMode = false;
      frame.rotation = 0;
      return { total: handles.length, visible: visible.length, rotatedCursors: cursors.length };
    });
    check('3a. 회전 프레임 핸들 8개 표시 (G-2 소거)', r.visible === 8, `visible=${r.visible}/${r.total}`);
    check('3b. 회전 핸들 커서 회전 매핑 적용 (B-8(ii))', r.rotatedCursors === 8, `cursors=${r.rotatedCursors}`);
  }

  // ═══ 4. 가드 제거 — insert/placegun (G-3/G-4, V2-10) ═══
  console.log('\n[4] insert/placegun 회전 선택 허용 (G-3/G-4)');
  {
    const r = await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      const frame = document.getElementById('rotframe');
      frame.rotation = 30;
      manager.selectLayout(frame);
      manager.insertMode = { position: 'absolute', contentType: 'frame' };
      const insertOk = manager.insertMode !== null;
      manager.insertMode = null;
      manager.loadPlaceGun([{ contentType: 'image', title: 'p1', sourceId: 's1', content: '/img/1.png' }]);
      const placeGunOk = manager.placeGunItems.length === 1;
      manager.unloadPlaceGun();
      manager.clearLayoutSelection(false);
      frame.rotation = 0;
      return { insertOk, placeGunOk };
    });
    check('4a. 회전 선택 상태 insert mode 진입 성공 (G-3)', r.insertOk === true);
    check('4b. 회전 선택 상태 placegun 장전 성공 (G-4)', r.placeGunOk === true);
  }

  // ═══ 5. 가드 제거 — 마키 드래그 교차 선택 (G-6, V2-9 실측) ═══
  console.log('\n[5] 마키 드래그 교차 선택 (G-6, V2-9)');
  {
    const pts = await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.layoutEditMode = true;
      manager.clearLayoutSelection(false);
      const f = document.getElementById('rotframe');
      f.rotation = 30;
      const pr = doc.getBoundingClientRect();
      const fr = f.getBoundingClientRect();
      return {
        sx: pr.right - 6, sy: pr.bottom - 6,
        ex: fr.left + fr.width / 2, ey: fr.top + fr.height / 2,
      };
    });
    await page.waitForTimeout(150);
    await page.mouse.move(pts.sx, pts.sy);
    await page.mouse.down();
    await page.mouse.move(pts.ex, pts.ey, { steps: 8 });
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(200);
    const sel = await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      const rot = document.getElementById('rotframe');
      const includes = manager.selectedLayouts.includes(rot);
      const count = manager.selectedLayouts.length;
      manager.clearLayoutSelection(false);
      manager.layoutEditMode = false;
      rot.rotation = 0;
      return { includes, count };
    });
    check('5a. 마키 드래그 → 회전 프레임 선택 포함 (G-6 소거 실측)',
      sel.includes === true && sel.count >= 2, `includes=${sel.includes} selected=${sel.count}`);
  }

  // ═══ 6. 통합 — 회전 absolute 프레임 리사이즈 (핵심 신규 — §4-1/§4-2) ═══
  console.log('\n[6] 회전 absolute 프레임 right 핸들 리사이즈 (§4-1/§4-2)');
  {
    await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.clearLayoutSelection(false);
      manager.layoutEditMode = true;
      manager.snapEnabled = false;
      const frame = document.getElementById('rotframe');
      frame.rotation = 45;
      manager.selectLayout(frame);
    });
    await page.waitForTimeout(120);
    const before = await page.evaluate(() => {
      const f = document.getElementById('rotframe');
      const nw = f.shadowRoot.querySelector('.resize-handle[data-handle="nw"]').getBoundingClientRect();
      return {
        width: f.width, left: f.left, top: f.top,
        nwX: nw.left + nw.width / 2, nwY: nw.top + nw.height / 2,
      };
    });
    // M-2 검출력: 45°에서 역회전 제거 시 width가 dx 그대로 변하므로, 단언은
    // 정확한 로컬 델타(dx·cos45)여야 한다 (설계 §6 변이 주석).
    const expectedDw = await page.evaluate(() => {
      const manager = document.getElementById('page').editManager;
      return manager.screenDeltaToMm(40) * Math.cos(45 * Math.PI / 180);
    });
    // 핸들의 정확한 화면 위치(회전 transform 반영)를 shadow DOM rect로 얻는다.
    const handle = await page.evaluate(() => {
      const f = document.getElementById('rotframe');
      const h = f.shadowRoot.querySelector('.resize-handle[data-handle="right"]');
      const r = h.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    // 화면 우측으로 40px 드래그 → 역회전(45°)으로 로컬 +x 성분이 생겨 width 증가.
    await page.mouse.move(handle.x, handle.y);
    await page.mouse.down();
    await page.mouse.move(handle.x + 40, handle.y, { steps: 8 });
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => {
      const f = document.getElementById('rotframe');
      const nw = f.shadowRoot.querySelector('.resize-handle[data-handle="nw"]').getBoundingClientRect();
      return {
        width: f.width, left: f.left, top: f.top,
        nwX: nw.left + nw.width / 2, nwY: nw.top + nw.height / 2,
      };
    });
    const dw = after.width - before.width;
    check('6a. 회전(45°) right 드래그 → Δwidth = 로컬 델타(dx·cos45) 정합',
      Math.abs(dw - expectedDw) <= 0.05, `Δw=${dw.toFixed(3)}mm expect=${expectedDw.toFixed(3)}mm`);
    check('6b. 시각 앵커 보정으로 left/top 이동 (중심 회전 보상)',
      after.left !== before.left || after.top !== before.top,
      `left ${before.left.toFixed(2)}→${after.left.toFixed(2)} top ${before.top.toFixed(2)}→${after.top.toFixed(2)}`);
    // V2-2 코어 단언: 반대(nw) 코너의 화면 좌표 불변 (§4-2 ±0.5px — M-1 검출력)
    const nwDrift = Math.hypot(after.nwX - before.nwX, after.nwY - before.nwY);
    check('6c. 반대(nw) 코너 화면 좌표 불변 (시각 앵커 — V2-2)',
      nwDrift <= 0.5, `drift=${nwDrift.toFixed(3)}px`);

    await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.clearLayoutSelection(false);
      manager.layoutEditMode = false;
      manager.snapEnabled = true;
      document.getElementById('rotframe').rotation = 0;
    });
  }

  // ═══ 7. 통합 — static 단수 리사이즈 (V2-6, 비회전 회귀 + 회전 진입) ═══
  // 시나리오 격리(thread-selection 관례): 선행 테스트의 편집 상태 잔여물을 차단하기
  // 위해 페이지를 리로드해 클린룸에서 시작한다.
  console.log('\n[7] static 단수 리사이즈 (V2-6)');
  {
    await page.reload();
    await page.waitForFunction(() => window.rotV2Ready === true, { timeout: 30_000 });
    await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.layoutEditMode = true;
      manager.clearLayoutSelection(false);
      manager.snapEnabled = true;
      manager.selectLayout(document.getElementById('staticframe'));
    });
    await page.waitForTimeout(120);
    const before = await page.evaluate(() => document.getElementById('staticframe').width);
    const handle = await page.evaluate(() => {
      const f = document.getElementById('staticframe');
      const h = f.shadowRoot.querySelector('.resize-handle[data-handle="right"]');
      const r = h.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.move(handle.x, handle.y);
    await page.mouse.down();
    await page.mouse.move(handle.x + 60, handle.y, { steps: 8 });
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => document.getElementById('staticframe').width);
    check('7a. static(비회전) right 드래그 → 단수 증가 (회귀)', after > before, `width ${before}→${after}`);

    // 회전 static 프레임도 진입 차단(G-1)이 없어 리사이즈 가능 — 핸들 표시로 확인
    await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.clearLayoutSelection(false);
      document.getElementById('staticframe').rotation = 30;
      manager.selectLayout(document.getElementById('staticframe'));
    });
    await page.waitForTimeout(120);
    const rotVisible = await page.evaluate(() => {
      const f = document.getElementById('staticframe');
      const handles = Array.from(f.shadowRoot.querySelectorAll('.resize-handle'));
      return handles.filter(h => getComputedStyle(h).display !== 'none').length;
    });
    check('7b. 회전 static 프레임 핸들 표시 (G-1/G-2 해제)', rotVisible === 8, `visible=${rotVisible}`);

    // V2-6: 회전 static 프레임의 right 드래그 — 화면 델타 역회전 후 단수 양자화.
    const beforeW = await page.evaluate(() => document.getElementById('staticframe').width);
    const rotHandle = await page.evaluate(() => {
      const f = document.getElementById('staticframe');
      const h = f.shadowRoot.querySelector('.resize-handle[data-handle="right"]');
      const r = h.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.move(rotHandle.x, rotHandle.y);
    await page.mouse.down();
    await page.mouse.move(rotHandle.x + 100, rotHandle.y, { steps: 8 });
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(200);
    const afterW = await page.evaluate(() => document.getElementById('staticframe').width);
    check('7c. 회전(30°) static right 드래그 → 단수 증가 (V2-6 — 역회전 후 양자화)',
      afterW > beforeW, `width ${beforeW}→${afterW}`);

    await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.clearLayoutSelection(false);
      manager.layoutEditMode = false;
      document.getElementById('staticframe').rotation = 0;
    });
  }

  // ═══ 8. 통합 — rotation=0 리사이즈 회귀 (V2-8) ═══
  console.log('\n[8] rotation=0 리사이즈 회귀 (V2-8)');
  {
    await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.layoutEditMode = true;
      manager.clearLayoutSelection(false);
      manager.snapEnabled = false;
      manager.selectLayout(document.getElementById('rotframe'));
    });
    await page.waitForTimeout(120);
    const before = await page.evaluate(() => document.getElementById('rotframe').width);
    const handle = await page.evaluate(() => {
      const r = document.getElementById('rotframe').getBoundingClientRect();
      return { x: r.right - 2, y: r.top + r.height / 2 };
    });
    await page.mouse.move(handle.x, handle.y);
    await page.mouse.down();
    await page.mouse.move(handle.x + 30, handle.y, { steps: 8 });
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => document.getElementById('rotframe').width);
    check('8a. rotation=0 리사이즈 정상 동작 (기존 경로 유지)', after > before, `width ${before}→${after}`);

    await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.clearLayoutSelection(false);
      manager.layoutEditMode = false;
      manager.snapEnabled = true;
    });
  }

  // ═══ 8b. 회전 AABB 클램프 작동 (V2-5 — §4-1b, M-3 검출력) ═══
  // 시나리오 격리: 7 그룹의 편집 잔여물과 무관하게 클린룸에서 시작한다.
  console.log('\n[8b] 회전 AABB 클램프 상한 (V2-5)');
  {
    await page.reload();
    await page.waitForFunction(() => window.rotV2Ready === true, { timeout: 30_000 });
    await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.layoutEditMode = true;
      manager.clearLayoutSelection(false);
      manager.snapEnabled = false;
      const f = document.getElementById('rotframe');
      f.left = 100; f.top = 40; f.width = 50; f.height = 100; f.rotation = 80;
      manager.selectLayout(f);
    });
    await page.waitForTimeout(150);
    const info = await page.evaluate(() => {
      const doc = document.getElementById('page');
      const f = document.getElementById('rotframe');
      const t = f.engine.absTransform;
      const hr = f.shadowRoot.querySelector('.resize-handle[data-handle="right"]').getBoundingClientRect();
      const aabb = f.engine.rotatedAabbOf();
      const parentW = f.inheritStyle?.parentWidth || 0;
      const manager = doc.editManager;
      return {
        hx: hr.left + hr.width / 2, hy: hr.top + hr.height / 2,
        ux: t.a, uy: t.b,
        rawW: f.width + manager.screenDeltaToMm(200),
        maxBound: parentW - f.left + Math.max(0, aabb.absWidth - f.absWidth) / 2,
        plainBound: parentW - f.left,
      };
    });
    await page.mouse.move(info.hx, info.hy);
    await page.mouse.down();
    await page.mouse.move(info.hx + info.ux * 200, info.hy + info.uy * 200, { steps: 8 });
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => {
      const doc = document.getElementById('page');
      const f = document.getElementById('rotframe');
      const w = f.width;
      doc.editManager.clearLayoutSelection(false);
      doc.editManager.snapEnabled = true;
      f.left = 40; f.top = 40; f.width = 100; f.height = 50; f.rotation = 0;
      return { w };
    });
    // 증분 드래그의 오버행은 직전 프리뷰 크기를 추적해 A-4 후보 크기 상한의 고정점에
    // 수렴한다: W* = plain + ov(W*)/2 (ov(W) = W·|cosθ| + H·|sinθ| − W). 자기일관성으로 단언.
    const COS80 = Math.cos(80 * Math.PI / 180), SIN80 = Math.sin(80 * Math.PI / 180);
    const ovAt = (w) => Math.max(0, w * COS80 + 100 * SIN80 - w);
    const selfBound = info.plainBound + ovAt(after.w) / 2;
    check('8b-a. 클램프 작동 — 후보 크기 오버행 고정점에 수렴 (A-4, V2-5)',
      after.w < info.rawW && Math.abs(after.w - selfBound) <= 0.15,
      `w=${after.w.toFixed(2)} selfBound=${selfBound.toFixed(2)} raw=${info.rawW.toFixed(2)}`);
    check('8b-b. 오버행 확장 허용 — 순수 상한(parentW−sLeft) 초과 배치 (M-3 검출력)',
      after.w > info.plainBound, `w=${after.w.toFixed(2)} plain=${info.plainBound.toFixed(2)}`);
  }

  // ═══ 8c. 최소 크기 하한 (V2-7 — static 1단/1라인, absolute 5mm) ═══
  console.log('\n[8c] 최소 크기 하한 (V2-7)');
  {
    await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.layoutEditMode = true;
      manager.clearLayoutSelection(false);
      manager.snapEnabled = false;
      const f = document.getElementById('rotframe');
      f.left = 60; f.rotation = 45;
      manager.selectLayout(f);
    });
    await page.waitForTimeout(150);
    const h = await page.evaluate(() => {
      const f = document.getElementById('rotframe');
      const r = f.shadowRoot.querySelector('.resize-handle[data-handle="right"]').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.move(h.x, h.y);
    await page.mouse.down();
    await page.mouse.move(h.x - 600, h.y, { steps: 8 });
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(200);
    const absMin = await page.evaluate(() => {
      const doc = document.getElementById('page');
      const f = document.getElementById('rotframe');
      const w = f.width;
      doc.editManager.clearLayoutSelection(false);
      f.left = 40; f.top = 40; f.width = 100; f.height = 50; f.rotation = 0;
      return w;
    });
    check('8c-a. absolute 회전 축소 → 5mm 하한 (V2-7)', Math.abs(absMin - 5) <= 0.05, `w=${absMin}`);

    await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.clearLayoutSelection(false);
      const f = document.getElementById('staticframe');
      f.rotation = 30;
      manager.selectLayout(f);
    });
    await page.waitForTimeout(150);
    // 좌측 핸들을 회전된 로컬 +x 축 방향으로 크게 끌어 1단 하한까지 축소한다.
    // (mmToColumns는 editableWidth/columnCount 피치로 반올림 — 600px면 어떤
    //  반올림에도 |deltaCols| ≥ 5가 되어 하한 클램프가 결정적으로 발동한다.)
    const hs = await page.evaluate(() => {
      const f = document.getElementById('staticframe');
      const r = f.shadowRoot.querySelector('.resize-handle[data-handle="left"]').getBoundingClientRect();
      const t = f.engine.absTransform;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, ux: t.a, uy: t.b };
    });
    await page.mouse.move(hs.x, hs.y);
    await page.mouse.down();
    await page.mouse.move(hs.x + hs.ux * 600, hs.y + hs.uy * 600, { steps: 8 });
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(200);
    const stMin = await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      const f = document.getElementById('staticframe');
      const w = f.width;
      manager.clearLayoutSelection(false);
      manager.layoutEditMode = false;
      manager.snapEnabled = true;
      f.rotation = 0;
      return w;
    });
    check('8c-b. static 회전 축소 → 1단 하한 (V2-7)', stMin === 1, `w=${stMin}`);
  }

  // ═══ 8d. 8핸들 반대편 고정점 화면 불변 sweep (V2-4/V2-20, M-7 검출력) ═══
  console.log('\n[8d] 8핸들 반대(nw/ne/se/sw/모서리) 고정점 불변 (V2-4/V2-20)');
  {
    await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.layoutEditMode = true;
      manager.snapEnabled = false;
      manager.clearLayoutSelection(false);
      const f = document.getElementById('rotframe');
      f.rotation = 30;
      manager.selectLayout(f);
    });
    await page.waitForTimeout(150);
    const opposite = { right: 'nw', bottom: 'nw', se: 'nw', left: 'ne', top: 'sw', nw: 'se', ne: 'sw', sw: 'ne' };
    for (const [handleName, oppName] of Object.entries(opposite)) {
      const prep = await page.evaluate(([hn, on]) => {
        const doc = document.getElementById('page');
        const manager = doc.editManager;
        const f = document.getElementById('rotframe');
        f.left = 40; f.top = 40; f.width = 100; f.height = 50;
        // 매 반복 재선택 — 이전 반복의 의도치 않은 선택 변경이 핸들(display:none)의
        // 0-rect 측정으로 전파되지 않게 한다.
        manager.clearLayoutSelection(false);
        manager.selectLayout(f);
        const t = f.engine.absTransform;
        const dir = { right: [1, 0], left: [-1, 0], bottom: [0, 1], top: [0, -1], se: [1, 1], nw: [-1, -1], ne: [1, -1], sw: [-1, 1] }[hn];
        const len = Math.hypot(dir[0], dir[1]);
        const hr = f.shadowRoot.querySelector(`.resize-handle[data-handle="${hn}"]`).getBoundingClientRect();
        const or = f.shadowRoot.querySelector(`.resize-handle[data-handle="${on}"]`).getBoundingClientRect();
        return {
          hx: hr.left + hr.width / 2, hy: hr.top + hr.height / 2,
          ux: (t.a * dir[0] + t.c * dir[1]) / len, uy: (t.b * dir[0] + t.d * dir[1]) / len,
          ox: or.left + or.width / 2, oy: or.top + or.height / 2,
        };
      }, [handleName, oppName]);
      if (prep.hx === 0 && prep.hy === 0) {
        check(`8d-${handleName}. 핸들 위치 측정 (선택 상태 가드)`, false, 'handle rect is 0 — 선택 해제 전파');
        continue;
      }
      await page.mouse.move(prep.hx, prep.hy);
      await page.mouse.down();
      await page.mouse.move(prep.hx + prep.ux * 30, prep.hy + prep.uy * 30, { steps: 6 });
      await page.waitForTimeout(120);
      await page.mouse.up();
      await page.waitForTimeout(150);
      const after = await page.evaluate((on) => {
        const f = document.getElementById('rotframe');
        const or = f.shadowRoot.querySelector(`.resize-handle[data-handle="${on}"]`).getBoundingClientRect();
        return { ox: or.left + or.width / 2, oy: or.top + or.height / 2, left: f.left, top: f.top, width: f.width, height: f.height };
      }, oppName);
      const drift = Math.hypot(after.ox - prep.ox, after.oy - prep.oy);
      const engaged = after.left !== 40 || after.top !== 40 || after.width !== 100 || after.height !== 50;
      check(`8d-${handleName}. ${handleName} 확대 → 반대(${oppName}) 고정점 불변 (±0.5px)`,
        engaged && drift <= 0.5, `drift=${drift.toFixed(3)}px engaged=${engaged}`);
    }
    await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.clearLayoutSelection(false);
      manager.snapEnabled = true;
      const f = document.getElementById('rotframe');
      f.left = 40; f.top = 40; f.width = 100; f.height = 50; f.rotation = 0;
    });
  }

  // ═══ 8e. 혼합 회전 다중 선택 리사이즈 전파 (V2-21, B-1) ═══
  console.log('\n[8e] 혼합 회전 다중 선택 전파 (V2-21)');
  {
    const prep = await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.layoutEditMode = true;
      manager.snapEnabled = false;
      manager.clearLayoutSelection(false);
      const main = document.getElementById('rotframe');
      const target = document.getElementById('plainframe');
      main.left = 40; main.top = 40; main.width = 100; main.height = 50; main.rotation = 30;
      target.left = 20; target.top = 180; target.width = 60; target.height = 40; target.rotation = 90;
      manager._setMultiSelect(true);
      manager.selectLayout(main);
      manager.selectLayout(target);
      manager._setMultiSelect(false);
      const hr = main.shadowRoot.querySelector('.resize-handle[data-handle="right"]').getBoundingClientRect();
      return {
        hx: hr.left + hr.width / 2, hy: hr.top + hr.height / 2,
        mainStart: { left: main.left, top: main.top },
        targetStart: { left: target.left, top: target.top },
      };
    });
    await page.waitForTimeout(150);
    await page.mouse.move(prep.hx, prep.hy);
    await page.mouse.down();
    await page.mouse.move(prep.hx + 40, prep.hy, { steps: 8 });
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(200);
    const r = await page.evaluate((p) => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      const main = document.getElementById('rotframe');
      const target = document.getElementById('plainframe');
      const dL = main.left - p.mainStart.left;
      const dT = main.top - p.mainStart.top;
      const mt = main.engine.absTransform;
      const tt = target.engine.absTransform;
      // R_target⁻¹·R_main: 메인 로컬 병진을 순방향으로 화면에 올린 뒤 대상 역으로 강등.
      const fx = mt.a * dL + mt.c * dT;
      const fy = mt.b * dL + mt.d * dT;
      const inv = window.__rotV2.inverseRotateDelta(tt, fx, fy);
      const actual = { left: target.left - p.targetStart.left, top: target.top - p.targetStart.top };
      manager.clearLayoutSelection(false);
      manager.layoutEditMode = false;
      manager.snapEnabled = true;
      main.rotation = 0; target.rotation = 0;
      main.left = 40; main.top = 40; main.width = 100; main.height = 50;
      target.left = 20; target.top = 180; target.width = 120; target.height = 40;
      return { expected: inv, actual };
    }, prep);
    check('8e-a. 병진 델타 R_target⁻¹·R_main 재강등 전파 (V2-21)',
      Math.abs(r.actual.left - r.expected.dx) <= 0.05 && Math.abs(r.actual.top - r.expected.dy) <= 0.05,
      `actual=(${r.actual.left.toFixed(2)},${r.actual.top.toFixed(2)}) expect=(${r.expected.dx.toFixed(2)},${r.expected.dy.toFixed(2)})`);
  }

  // ═══ 8f. 회전 컨테이너 placegun 실배치 (V2-10, B-3 end-to-end) ═══
  console.log('\n[8f] 회전 컨테이너 placegun 배치 (V2-10, B-3)');
  {
    // 패턴 컨테이너는 비프레임 자식을 갖지 않아야 한다(_findPatternContainer 계약) —
    // 전용 빈 프레임(emptyframe)을 회전시켜 배치 정밀도를 잰다.
    const prep = await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.clearLayoutSelection(false);
      manager.layoutEditMode = false;
      const f = document.getElementById('emptyframe');
      f.rotation = 30;
      manager.loadPlaceGun([{
        contentType: 'element', subType: 'element', title: 'pat', sourceId: 'pat-1',
        content: {
          uid: 'pat-1', position: 'absolute',
          // type:'frame' 필수 — _appendChildData는 child.type으로 요소를 생성한다.
          frameData: { type: 'frame', position: 'absolute', width: 20, height: 10 },
        },
      }]);
      const pageRect = doc.getBoundingClientRect();
      const t = f.engine.absTransform;
      // 프레임 로컬 (15, 15)의 화면 좌표 — absTransform 순방향 + 페이지 원점.
      // (15+20, 15+10)이 컨테이너 40×40 안에 들어야 clampAbsoluteToContainer가
      // 원 좌표를 보존한다 (클램프 도달권 좌표는 매핑 검증이 아니게 된다).
      const px = pageRect.left + (t.a * 15 + t.c * 15 + t.e) * doc.ppm;
      const py = pageRect.top + (t.b * 15 + t.d * 15 + t.f) * doc.ppm;
      return { x: px, y: py, before: f.items.length };
    });
    await page.waitForTimeout(150);
    await page.mouse.click(prep.x, prep.y);
    await page.waitForTimeout(300);
    const r = await page.evaluate((p) => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      const f = document.getElementById('emptyframe');
      const placed = f.items[f.items.length - 1];
      const res = placed
        ? { left: placed.left, top: placed.top, placedId: placed.id, count: f.items.length }
        : { count: f.items.length };
      manager.unloadPlaceGun();
      if (placed && placed.id) f.removeChildData(placed.id);
      f.rotation = 0;
      return { ...res, before: p.before };
    }, prep);
    check('8f-a. 회전 컨테이너 클릭 → 자식 프레임 배치 (V2-10)',
      r.count === r.before + 1, `items ${r.before}→${r.count}`);
    check('8f-b. 배치 좌표가 변환 매핑 로컬 mm와 정합 (B-3 — AABB 오매핑 방어)',
      r.left !== undefined && Math.abs(r.left - 15) <= 0.5 && Math.abs(r.top - 15) <= 0.5,
      `left=${r.left} top=${r.top} expect≈15/15`);
  }

  // ═══ 8g. 회전 자식 min-bound (V2-16 — 부모 로컬 좌표 강등) ═══
  // 결함 재현 계약: 감산 누락(구 코드) 시 페이지 절대 right(~174mm)가 최소 폭이 되어
  // 축소 드래그가 부모를 시작 폭(40)보다 크게 점프시킨다 — 수정 후 부모 로컬
  // 자식 AABB right(~34.14)에 클램프된다.
  console.log('\n[8g] 회전 자식 min-bound (V2-16)');
  {
    await page.reload();
    await page.waitForFunction(() => window.rotV2Ready === true, { timeout: 30_000 });
    const prep = await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.layoutEditMode = true;
      manager.snapEnabled = false;
      manager.clearLayoutSelection(false);
      const parent = document.getElementById('parentframe');
      const child = document.getElementById('childframe');
      manager.selectLayout(parent);
      const aabb = child.engine.rotatedAabbOf();
      const hr = parent.shadowRoot.querySelector('.resize-handle[data-handle="right"]').getBoundingClientRect();
      return {
        hx: hr.left + hr.width / 2, hy: hr.top + hr.height / 2,
        startW: parent.width,
        expectedMin: (aabb.absLeft + aabb.absWidth) - parent.absLeft,
        skeletonRight: child.left + child.width,
      };
    });
    await page.waitForTimeout(150);
    await page.mouse.move(prep.hx, prep.hy);
    await page.mouse.down();
    await page.mouse.move(prep.hx - 600, prep.hy, { steps: 8 });
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      const w = document.getElementById('parentframe').width;
      manager.clearLayoutSelection(false);
      manager.layoutEditMode = false;
      manager.snapEnabled = true;
      return w;
    });
    check('8g-a. 회전 자식 min-bound — 부모 로컬 AABB right에 클램프 (V2-16)',
      Math.abs(after - prep.expectedMin) <= 0.1,
      `w=${after.toFixed(2)} expect=${prep.expectedMin.toFixed(2)}`);
    check('8g-b. 축소 성립 (페이지 절대 right 점프 결함 방어 — w < 시작 폭)',
      after < prep.startW && after > prep.skeletonRight,
      `w=${after.toFixed(2)} start=${prep.startW} skeletonRight=${prep.skeletonRight} (과대 포함 방향)`);
  }

  // ═══ 8h. 회전 프레임 내부 이미지 드래그 (V2-17, §4-12) ═══
  console.log('\n[8h] 회전(90°) 프레임 내부 이미지 드래그 (V2-17)');
  {
    await page.reload();
    await page.waitForFunction(() => window.rotV2Ready === true, { timeout: 30_000 });
    const prep = await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.clearLayoutSelection(false);
      manager.layoutEditMode = false;
      const img = document.querySelector('#imgframe x-layout-image');
      const frame = document.getElementById('imgframe');
      const ok = manager.focusImage(img);
      const ir = img.getBoundingClientRect();
      return {
        focused: ok && manager.focusedImage === img,
        x: ir.left + ir.width / 2, y: ir.top + ir.height / 2,
        startX: img.x, startY: img.y,
        expect: window.__rotV2.inverseRotateDelta(frame.engine.absTransform, manager.screenDeltaToMm(40), 0),
      };
    });
    check('8h-전. 이미지 편집 모드 진입 (focusImage)', prep.focused === true);
    await page.waitForTimeout(200);
    await page.mouse.move(prep.x, prep.y);
    await page.mouse.down();
    await page.mouse.move(prep.x + 40, prep.y, { steps: 8 });
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      const img = document.querySelector('#imgframe x-layout-image');
      const r = { x: img.x, y: img.y };
      manager.blurImage();
      return r;
    });
    check('8h-a. 화면 우측 드래그 → 이미지 x 불변 (θ=90: 화면 우측 = 로컬 ±y)',
      Math.abs(after.x - prep.startX) <= 0.05,
      `x ${prep.startX}→${after.x} (expect ${prep.startX + prep.expect.dx.toFixed(2)})`);
    check('8h-b. 화면 우측 드래그 → 로컬 y 강등 정합 (소유 프레임 역회전)',
      Math.abs(after.y - (prep.startY + prep.expect.dy)) <= 0.05,
      `y ${prep.startY}→${after.y} expect ${prep.startY + prep.expect.dy.toFixed(2)}`);
  }

  // ═══ 8i. 회전 프레임 내부 테이블 리사이즈 (V2-18, §4-12) ═══
  console.log('\n[8i] 회전(90°) 프레임 내부 테이블 리사이즈 (V2-18)');
  {
    await page.reload();
    await page.waitForFunction(() => window.rotV2Ready === true, { timeout: 30_000 });
    const prep = await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      manager.layoutEditMode = true;
      manager.clearLayoutSelection(false);
      const frame = document.getElementById('tabframe');
      const table = document.querySelector('#tabframe x-layout-table');
      const tdA = table.items[0].items[0];
      const h = table.shadowRoot.querySelector('.table-resize-handle[data-handle="v-1"]');
      const hr = h.getBoundingClientRect();
      return {
        hx: hr.left + hr.width / 2, hy: hr.top + hr.height / 2,
        startColW: tdA.engine.absRect.absWidth,
        expectDx: window.__rotV2.inverseRotateDelta(frame.engine.absTransform, 0, manager.screenDeltaToMm(40)).dx,
      };
    });
    await page.waitForTimeout(150);
    await page.mouse.move(prep.hx, prep.hy);
    await page.mouse.down();
    await page.mouse.move(prep.hx, prep.hy + 40, { steps: 8 });
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => {
      const doc = document.getElementById('page');
      const manager = doc.editManager;
      const table = document.querySelector('#tabframe x-layout-table');
      const w = table.items[0].items[0].engine.absRect.absWidth;
      manager.clearLayoutSelection(false);
      manager.layoutEditMode = false;
      return w;
    });
    check('8i-a. 화면 세로 드래그 → 컬럼 폭(로컬 x) 강등 정합 (θ=90, V2-18)',
      Math.abs((after - prep.startColW) - prep.expectDx) <= 0.1,
      `colW ${prep.startColW}→${after} expectΔ=${prep.expectDx.toFixed(2)}`);
  }

  // ═══ 10. 통합 — θ=180 printPostData (V2-19 인쇄 측면, A-1/isTranslationOnly) ═══
  console.log('\n[10] θ=180 printPostData rotation 포함 (V2-19)');
  {
    const r = await page.evaluate(async () => {
      const f = document.getElementById('rotframe');
      f.rotation = 180;
      await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
      const eng = document.getElementById('page').engine;
      let pd = eng.printPostData;
      if (typeof pd === 'function') pd = pd.call(eng);
      const serialized = JSON.stringify(pd);
      const m = serialized.match(/"rotation"\s*:\s*(-?\d+(?:\.\d+)?)/g) ?? [];
      const allRotations = m.map(s => parseFloat(s.split(':')[1]));
      f.rotation = 0;
      await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
      let p2 = eng.printPostData;
      if (typeof p2 === 'function') p2 = p2.call(eng);
      const cleared = JSON.stringify(p2).match(/"rotation"\s*:\s*(-?\d+(?:\.\d+)?)/g) ?? [];
      const clearedRotations = cleared.map(s => parseFloat(s.split(':')[1]));
      return { rotations: allRotations, clearedRotations };
    });
    const has180 = r.rotations.some(v => Math.abs(Math.abs(v) - 180) < 0.001);
    // 프레임 항목(isTranslationOnly 게이트 — A-1)과 문단 항목(effectiveRotationDeg)이
    // 모두 rotation을 내야 정합이다. M-6 변이 시 프레임 항목만 소실되어 1건이 된다.
    const count180 = r.rotations.filter(v => Math.abs(Math.abs(v) - 180) < 0.001).length;
    check('10a. θ=180 printPostData에 rotation ±180 포함 (A-1 — print 미회전 결함 방어)',
      has180 === true && count180 >= 2, `rot180=[${r.rotations.filter(v => Math.abs(Math.abs(v) - 180) < 0.001).join(',')}] all=[${r.rotations.join(',')}]`);
    // 픽스처에 상시 회전 프레임(45°/90°)이 있으므로 "전체 부재"가 아니라
    // rotframe의 ±180 항목 소멸(omit-when-zero)을 단언한다.
    const clearedHas180 = r.clearedRotations.some(v => Math.abs(Math.abs(v) - 180) < 0.001);
    check('10b. rotation=0 복귀 후 ±180 항목 부재 (omit-when-zero)',
      clearedHas180 === false, `cleared=[${r.clearedRotations.join(',')}]`);
  }

  check('9z. 페이지 에러 없음', pageErrors.length === 0, pageErrors.join('; ').slice(0, 200));

  console.log(`\n=== Results: ${harness.passCount + harness.failCount} checks ===`);

} finally {
  if (browser) await browser.close().catch(() => {});
  await stop();
}
if (failures.length > 0) {
  console.error('FAILED items:');
  for (const f of failures) console.error(`  - ${f}`);
  harness.exit();
}
console.log('ALL PASS');
harness.exit();
