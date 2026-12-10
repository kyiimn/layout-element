/**
 * 프레임 회전 편집 정합성 검증 (브라우저) — docs/ENGINE.md § 13.5~13.7.
 *
 * 회전 프레임의 화면 표시 + 편집 계약 (v1 기능 회귀 + v2 가드 소거 전환):
 * 1. host rotate 표시 — rotation 속성 → style.transform, transform-origin center
 * 2. 클릭→캐럿 역변환 — 회전 문단의 화면 클릭이 역변환된 스켈레톤 좌표로 매핑
 * 3. 회전 AABB 클램프 — 회전 프레임 드래그가 스켈레톤보다 넓은 AABB 범위 내 이동
 * 4. 핸들 표시·insert 진입 — v2 가드 소거(G-2/G-3, FRAME_HISTORY.md § 2.2)
 * 5. 회전 해제 — rotation 0 → style.transform 원복, 비회전 경로 수렴
 * 6. 단순 클릭(재선택) 후 회전 유지 — mouseup 정리 reset의 rotationDeg 생략은
 *    현재 회전을 유지한다 (§5 reset 계약 — 임시 병진 해제 시 회전 소거 결함 회귀)
 *
 * 입력 수단: CDP 신뢰 이벤트(page.mouse.*) — 합성 dispatchEvent는 계약 밖.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-rotation-edit.mjs   # ALL PASS (서버 없으면 자동 기동)
 * ```
 *
 * @file scripts/verify-rotation-edit.mjs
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
    await new Promise(r => setTimeout(r, 500));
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
const pageErrors = [];
page.on('pageerror', err => { pageErrors.push(err.message); console.error('[pageerror]', err.message); });

const failures = [];
let totalChecks = 0;
const check = (name, ok, detail = '') => {
  totalChecks += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

await page.goto(`${baseUrl}/examples/rotation-edit.html`, { waitUntil: 'networkidle' });
await page.waitForFunction(() => window.rotEditReady === true, { timeout: 30_000 });

// ═══ 1. 회전 표시 — rotation 속성 → style.transform ═══
console.log('\n[1] host rotate 표시');
{
  const base = await page.evaluate(() => {
    const frame = document.getElementById('rotframe');
    return {
      transform: frame.style.transform,
      origin: getComputedStyle(frame).transformOrigin,
      rect: frame.getBoundingClientRect().toJSON(),
    };
  });
  check('1a. 회전 0 → style.transform 빈 문자열 (byte-identical DOM)', base.transform === '',
    `got "${base.transform}"`);

  // 회전 설정 → rotate() 적용 + origin center
  await page.evaluate(() => { document.getElementById('rotframe').rotation = 30; });
  await page.waitForTimeout(120);
  const rotated = await page.evaluate(() => {
    const frame = document.getElementById('rotframe');
    return {
      transform: frame.style.transform,
      origin: getComputedStyle(frame).transformOrigin,
      attr: frame.hasAttribute('rotated'),
      rect: frame.getBoundingClientRect().toJSON(),
      engineRot: frame.engine?.rotation,
      domRot: frame.rotation,
    };
  });
  check('1b. rotation=30 → style.transform = rotate(30deg)', rotated.transform === 'rotate(30deg)',
    `got "${rotated.transform}"`);
  // transform-origin: center는 해석 후 픽셀 = 미변환 프레임 크기의 50%
  const expectOriginX = 120 * (page.ppm ?? 3.78) / 2;
  check('1c. transform-origin = 프레임 중심 (px 해석)', 
    Math.abs(parseFloat(rotated.origin) - expectOriginX) < 2, rotated.origin);
  check('1d. rotated 속성 설정 (핸들 가드 셀렉터)', rotated.attr === true);
  check('1e. 엔진 rotation 동기화', rotated.engineRot === 30 && rotated.domRot === 30,
    `engine=${rotated.engineRot} dom=${rotated.domRot}`);
  // 30° 회전된 120×100 프레임의 AABB 부풀림 (mm): w' = 120c+100s, h' = 120s+100c
  // 화면 rect는 ppm(px/mm) 환산 값.
  const ppm = await page.evaluate(() => document.getElementById('page').ppm);
  const rad = 30 * Math.PI / 180;
  const expectW = (120 * Math.cos(rad) + 100 * Math.sin(rad)) * ppm;
  const expectH = (120 * Math.sin(rad) + 100 * Math.cos(rad)) * ppm;
  check('1f. 화면 rect가 회전 AABB 크기 (transform 반영)',
    Math.abs(rotated.rect.width - expectW) < 1 && Math.abs(rotated.rect.height - expectH) < 1,
    `got ${rotated.rect.width.toFixed(1)}×${rotated.rect.height.toFixed(1)} expect ${expectW.toFixed(1)}×${expectH.toFixed(1)}`);
}

// ═══ 2. 클릭→캐럿 역변환 ═══
console.log('\n[2] 회전 문단 클릭 → 커서 매핑');
{
  // 문단 rect 중앙 클릭 → 커서가 설정되고, 오프셋이 문단 길이 내부인지
  await page.evaluate(() => {
    const doc = document.getElementById('page');
    doc.editManager.textEditMode = true;
  });
  await page.waitForTimeout(80);

  // 엔진 기반 클릭 좌표: 특정 오프셋의 스켈레톤 char rect를 S-abs→P 변환으로
  // 화면(뷰포트) 좌표로 승격한 뒤 그 점을 클릭 — 매핑 결과가 그 오프셋으로
  // 수렴하면 역변환이 정확하다 (§6.1 클릭 공식의 역방향 재현).
  const clickPlan = await page.evaluate(() => {
    const pageEl = document.getElementById('page');
    const para = document.getElementById('para-1');
    const engine = para.engine;
    const ppm = pageEl.ppm;
    // 12번째 글자(라인 중반)의 지면 절대 스켈레톤 rect
    const rect = engine.getCharRect(12);
    if (!rect) return null;
    // S-abs mm → P mm → 뷰포트 px: 페이지 원점을 anchor로 사용
    // (페이지는 회전하지 않으므로 pageRect가 유효 앵커 — §6.1)
    const pageRect = pageEl.getBoundingClientRect();
    // 엔진 absTransformS로 변환
    const t = engine.absTransform; // TextFrameEngine.absTransform = S-abs 프레임 (§2.2 승격 주입)
    const pX = t ? (t.a * rect.left + t.c * rect.top + t.e) : rect.left;
    const pY = t ? (t.b * rect.left + t.d * rect.top + t.f) : rect.top;
    void ppm;
    // P mm → 뷰포트 px: 페이지 S 원점(0,0) 기준. 페이지 rect 좌상단이 페이지 (0,0).
    const pageAbsOriginX = 0, pageAbsOriginY = 0;
    void pageAbsOriginX; void pageAbsOriginY;
    const clientX = pageRectLeft(pageEl) + pX * ppm;
    const clientY = pageRectTop(pageEl) + pY * ppm;
    function pageRectLeft(p) { return p.getBoundingClientRect().left; }
    function pageRectTop(p) { return p.getBoundingClientRect().top; }
    return { clientX, clientY, charLeft: rect.left, charTop: rect.top };
  });
  if (!clickPlan) { check('2a. 클릭 좌표 계산', false, 'getCharRect(12) null'); }
  else {
    await page.mouse.click(clickPlan.clientX, clickPlan.clientY);
    await page.waitForTimeout(200);
    const afterClick = await page.evaluate(() => {
      const doc = document.getElementById('page');
      return {
        focusedId: doc.editManager.focusedTextFrame?.id,
        offset: doc.editManager.cursorOffset,
        len: doc.editManager.focusedTextFrame?.model?.plainText?.length ?? 0,
      };
    });
    check('2a. 회전 문단 클릭 → 포커스', afterClick.focusedId === 'para-1',
      `got ${afterClick.focusedId}`);
    check('2b. 클릭 지점 글자(offset 12±1)에 커서 수렴 (역변환 작동)',
      afterClick.offset !== null && Math.abs(afterClick.offset - 12) <= 1,
      `offset=${afterClick.offset} (12 근처 기대)`);
    void afterClick.len;
  }

  // 비회전 문단 회귀 — 기존 경로 유지
  const plain = await page.evaluate(() => {
    const para = document.getElementById('para-2');
    const rect = para.getBoundingClientRect();
    return { cx: rect.left + rect.width * 0.25, cy: rect.top + rect.height * 0.5 };
  });
  await page.mouse.click(plain.cx, plain.cy);
  await page.waitForTimeout(150);
  const plainState = await page.evaluate(() => {
    const doc = document.getElementById('page');
    return {
      focusedId: doc.editManager.focusedTextFrame?.id,
      offset: doc.editManager.cursorOffset,
    };
  });
  check('2d. 비회전 문단 클릭 매핑 정상 (회귀)', plainState.focusedId === 'para-2' && plainState.offset > 0,
    `focused=${plainState.focusedId} offset=${plainState.offset}`);
}

// ═══ 3. 리사이즈 핸들 표시 (v2 전환 — FRAME_HISTORY.md § 2.2 G-2) ═══
console.log('\n[3] 회전 프레임 리사이즈 핸들 (v2 — 가드 소거)');
{
  const guard = await page.evaluate(() => {
    const doc = document.getElementById('page');
    const manager = doc.editManager;
    const rotFrame = document.getElementById('rotframe');
    const plainFrame = document.getElementById('plainframe');
    // 레이아웃 편집 모드 진입 후 선택 (핸들은 editable-layout + selected에서만 표시)
    manager.layoutEditMode = true;
    manager.clearLayoutSelection(false);
    rotFrame.rotation = 30;
    manager.selectLayout(rotFrame);
    const rotHandles = Array.from(rotFrame.shadowRoot.querySelectorAll('.resize-handle'));
    const rotVisible = rotHandles.filter(h => getComputedStyle(h).display !== 'none');
    manager.clearLayoutSelection(false);
    manager.selectLayout(plainFrame);
    const plainHandles = Array.from(plainFrame.shadowRoot.querySelectorAll('.resize-handle'));
    const plainVisible = plainHandles.filter(h => getComputedStyle(h).display !== 'none');
    manager.clearLayoutSelection(false);
    return { rotVisible: rotVisible.length, plainVisible: plainVisible.length, rotHandleCount: rotHandles.length };
  });
  check('3a. 회전 프레임 핸들 8개 표시 (v2 — G-2 소거)', guard.rotVisible === 8,
    `visible=${guard.rotVisible}/${guard.rotHandleCount}`);
  check('3b. 비회전 프레임 핸들 정상 (선택 시)', guard.plainVisible === 8,
    `visible=${guard.plainVisible}`);
}

// ═══ 4. 삽입/placegun 진입 (v2 전환 — FRAME_HISTORY.md § 2.2 G-3/G-4) ═══
console.log('\n[4] insert/placegun 회전 선택 허용 (v2 — 가드 소거)');
{
  const insertGuard = await page.evaluate(() => {
    const doc = document.getElementById('page');
    const manager = doc.editManager;
    // 회전 프레임를 선택 상태로 만든 뒤 insert mode 진입 → v2는 거부하지 않는다
    const frame = document.getElementById('rotframe');
    manager.selectLayout(frame);
    const before = manager.insertMode;
    manager.insertMode = { position: 'absolute', contentType: 'frame' };
    const after = manager.insertMode;
    manager.insertMode = null;
    manager.clearLayoutSelection(false);
    // 비회전 선택이면 진입 성공 (회귀)
    const plainFrame = document.getElementById('plainframe');
    manager.selectLayout(plainFrame);
    manager.insertMode = { position: 'absolute', contentType: 'frame' };
    const okMode = manager.insertMode;
    manager.insertMode = null;
    return { rejected: before === null && after !== null, plainAccepted: okMode !== null };
  });
  check('4a. 회전 프레임 선택 시 insert mode 진입 허용 (v2 — G-3 소거)', insertGuard.rejected === true);
  check('4b. 비회전 프레임 선택 시 insert mode 진입 성공', insertGuard.plainAccepted === true);
}

// ═══ 5. 회전 해제 — 원복 수렴 ═══
console.log('\n[5] 회전 해제');
{
  await page.evaluate(() => {
    const doc = document.getElementById('page');
    doc.editManager.insertMode = null;
    doc.editManager.clearLayoutSelection(false);
    document.getElementById('rotframe').rotation = 0;
  });
  await page.waitForTimeout(120);
  const cleared = await page.evaluate(() => {
    const frame = document.getElementById('rotframe');
    return {
      transform: frame.style.transform,
      attr: frame.hasAttribute('rotated'),
      engineRot: frame.engine?.rotation,
      engineDataHasRotation: frame.engine ? ('rotation' in frame.engine.data) : null,
      dataRot: frame.data.rotation,
      extractOmitted: !('rotation' in frame.data),
    };
  });
  check('5a. rotation=0 → style.transform 원복', cleared.transform === '', `got "${cleared.transform}"`);
  check('5b. rotated 속성 제거', cleared.attr === false);
  check('5c. 엔진 rotation 소거 (omit-when-zero)', cleared.engineRot === undefined);
  check('5d. data round-trip에서 rotation 필드 부재', cleared.extractOmitted === true,
    `engineDataHas=${cleared.engineDataHasRotation} dataRot=${cleared.dataRot}`);
}

// ═══ 6. 재회전 후 표시 복원 ═══
console.log('\n[6] 회전 재설정 복원');
{
  await page.evaluate(() => { document.getElementById('rotframe').rotation = -45; });
  await page.waitForTimeout(120);
  const restored = await page.evaluate(() => {
    const frame = document.getElementById('rotframe');
    return {
      transform: frame.style.transform,
      engineRot: frame.engine?.rotation,
    };
  });
  check('6a. rotation=-45 재설정 → transform 복원', restored.transform === 'rotate(-45deg)',
    `got "${restored.transform}"`);
  check('6b. 엔진 rotation 유지', restored.engineRot === -45, `got ${restored.engineRot}`);
  await page.evaluate(() => { document.getElementById('rotframe').rotation = 0; });
}

// ═══ 7. 단순 클릭(재선택) 후 회전 유지 — §5 reset 계약 회귀 ═══
// 재현 결함: 프레임 클릭 재선택의 mouseup 정리(applyHostTransform(frame, {}))가
// 생략된 rotationDeg를 0으로 취급해 회전 transform을 소거 — 각도 프로퍼티는
// 남아 "입력엔 각도, 화면엔 비회전" 상태가 된다 (2026-11 수정).
console.log('\n[7] 단순 클릭 재선택 후 회전 유지 (reset 계약)');
{
  await page.evaluate(() => {
    const manager = document.getElementById('page').editManager;
    manager.layoutEditMode = true;
    manager.clearLayoutSelection(false);
    document.getElementById('rotframe').rotation = 30;
  });
  await page.waitForTimeout(120);
  const before = await page.evaluate(() => document.getElementById('rotframe').style.transform);
  check('7a. 클릭 전 rotate(30deg) 적용', before === 'rotate(30deg)', `got "${before}"`);

  // CDP 신뢰 클릭: mousedown _startDrag(재선택) → mouseup 단순 클릭 분기 reset.
  // 회전 AABB 중심 === 프레임 자기 중심(transform-origin center).
  const pt = await page.evaluate(() => {
    const rect = document.getElementById('rotframe').getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(pt.x, pt.y);
  await page.waitForTimeout(150);
  const after = await page.evaluate(() => {
    const doc = document.getElementById('page');
    const frame = document.getElementById('rotframe');
    return {
      transform: frame.style.transform,
      domRot: frame.rotation,
      selected: doc.editManager.selectedLayouts.includes(frame),
    };
  });
  check('7b. 클릭 재선택 후 style.transform 유지 (병진 해제·회전 유지)',
    after.transform === 'rotate(30deg)', `got "${after.transform}"`);
  check('7c. 클릭 경로 실증 — 재선택 + rotation 프로퍼티 무결',
    after.selected === true && after.domRot === 30,
    `selected=${after.selected} domRot=${after.domRot}`);

  await page.evaluate(() => {
    const manager = document.getElementById('page').editManager;
    manager.clearLayoutSelection(false);
    manager.layoutEditMode = false;
    document.getElementById('rotframe').rotation = 0;
  });
}

// ═══ 8. 회전 프레임 수평 드래그 — 방향 드리프트 없음 ═══
// 재현 결함: 드래그 델타 역회전에 소유 프레임 absTransformS(자신 회전 포함)를 쓰면
// 자체 회전이 이중 역회전되어 순수 수평 드래그가 좌하단 드리프트를 만든다
// (마우스 왼쪽 → 프레임 왼쪽아래). left/top은 부모 로컬 좌표계이므로 부모 회전만
// 역회전해야 한다 (top-level absolute 프레임은 부모=페이지 → 역회전 없음).
console.log('\n[8] 회전 프레임 수평 드래그 방향 정합');
{
  await page.evaluate(() => {
    const manager = document.getElementById('page').editManager;
    manager.clearLayoutSelection(false);
    document.getElementById('rotframe').rotation = 30;
    manager.snapEnabled = false;
    manager.layoutEditMode = true;
    manager.selectLayout(document.getElementById('rotframe'));
  });
  await page.waitForTimeout(120);
  const before = await page.evaluate(() => {
    const f = document.getElementById('rotframe');
    return { left: f.left, top: f.top };
  });
  const ctr = await page.evaluate(() => {
    const r = document.getElementById('rotframe').getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  });
  // 순수 수평 왼쪽으로 40px 드래그 (y 불변)
  await page.mouse.move(ctr.cx, ctr.cy);
  await page.mouse.down();
  await page.mouse.move(ctr.cx - 40, ctr.cy, { steps: 8 });
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForTimeout(200);
  const after = await page.evaluate(() => {
    const f = document.getElementById('rotframe');
    return { left: f.left, top: f.top };
  });
  const dLeft = after.left - before.left;
  const dTop = after.top - before.top;
  check('8a. 수평 왼쪽 드래그 → left 감소 (방향 정합)', dLeft < -1, `dLeft=${dLeft.toFixed(2)}mm`);
  check('8b. 수평 드래그 → top 드리프트 없음', Math.abs(dTop) < 0.1, `dTop=${dTop.toFixed(3)}mm`);

  await page.evaluate(() => {
    const manager = document.getElementById('page').editManager;
    manager.clearLayoutSelection(false);
    manager.layoutEditMode = false;
    manager.snapEnabled = true;
    document.getElementById('rotframe').rotation = 0;
  });
}

check('6z. 페이지 에러 없음', pageErrors.length === 0, pageErrors.join('; ').slice(0, 200));

console.log(`\n=== Results: ${totalChecks} checks ===`);
if (failures.length > 0) {
  console.error('FAILED items:');
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log('ALL PASS');
await browser.close();
if (server) server.kill();
process.exit(0);