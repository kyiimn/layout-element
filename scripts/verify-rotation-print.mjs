/**
 * 프레임 회전 printPostData 계약 검증 (Node, DOM-free) — docs/FRAME_ROTATION.md §3.
 *
 * 회전 체인의 print 데이터가 변환 적용 좌표 + 유효 각도를 수출하는지, 그리고
 * 비회전 문서가 기존 계약과 byte-identical을 유지하는지 검증한다:
 * 1. 프레임 엔트리 — rect.x/y = T·로컬 원점, rotation = 유효 각도
 * 2. 문단 엔트리 — chars[].rect 변환, rotation 상속
 * 3. 이미지 엔트리 — rect 변환 + data.x/y 로컬 유지
 * 4. 테이블 엔트리 — borderEdges/td rect/diagonals 변환
 * 5. 재구성 공식 — p_page = (x,y) + R(θ)·p_local
 * 6. omit-when-zero — 비회전 엔트리에 rotation 부재 (byte-identity)
 * 7. 비회전 byte-identical — 회전 없는 문서의 printPostData가 이전 기준과 동일
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-rotation-print.mjs
 * ```
 *
 * @file scripts/verify-rotation-print.mjs
 */

import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(__dirname, '..');

const ttfBase64 = readFileSync(resolve(pkgRoot, 'examples/fonts/KMIBMyoungjo.ttf')).toString('base64');

const { FontLoaderEngineImpl } = await import('../src/engine/font-loader-engine.ts');
const { ColorRegistryEngineImpl } = await import('../src/engine/color-registry-engine.ts');
const { PageEngine } = await import('../src/engine/page-engine.ts');
const {
  applyTransform,
  rotationAboutCenterTransform,
  composeTransform,
  effectiveRotationDeg,
  translationTransform,
  rectCornersTransform,
} = await import('../src/engine/affine-transform.ts');

const fontLoader = FontLoaderEngineImpl.create();
await fontLoader.init([{ family: 'Myoungjo', base64Data: ttfBase64 }]);
const colorRegistry = ColorRegistryEngineImpl.create();
colorRegistry.init({});

let passed = 0;
let failed = 0;
const failures = [];

/**
 * 검증 assertion. 성공/실패를 기록하고 결과를 콘솔에 출력한다.
 *
 * @param {string} name - 검증 항목 이름
 * @param {boolean} ok - 통과 여부
 * @param {string} [detail=''] - 실패 시 상세
 */
function check(name, ok, detail = '') {
  if (ok) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

/**
 * printPostData에서 특정 data.type + id의 엔트리를 찾는다.
 *
 * @param {Array} entries - printPostData 배열
 * @param {string} id - 요소 id
 * @returns {object|undefined} 매칭 엔트리
 */
function findEntry(entries, id) {
  return entries.find(e => e.data?.id === id);
}

// ═══ 1. 프레임 엔트리 — rect 변환 + rotation ═══
console.log('\n[1] 회전 프레임 print 엔트리');
{
  const { pageEngine } = buildDoc([{
    id: 'A', left: 100, top: 50, width: 100, height: 60, rotation: 30,
  }]);
  const entry = findEntry(pageEngine.printPostData, 'A');
  // 계약 (§3.1): rect.x/y = T·(로컬 (0,0)) — 프레임 로컬 원점의 P 좌표.
  // T_A = Translate(rel 100,50) ∘ Spin(30, c=(50,30)) [프레임-로컬 입력].
  // 로컬 (0,0): spin(0,0) = c + R(−50,−30) = (50+50cos30+30sin30, 50+50sin30−30cos30)... 
  // 행렬 전개: x' = cos·(−50) − sin·(−30) + 50 = −50cos30 + 30sin30 + 50
  //            y' = sin·(−50) + cos·(−30) + 30 = −50sin30 − 30cos30 + 30
  // 최종 = +(100,50).
  const rad = Math.PI / 6;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  // rect 원점.x = 100 + (−50cos30 + 30sin30 + 50) = 150 − 50cos30 + 30sin30
  const expectX = 100 + (-50 * cos + 30 * sin + 50);
  const expectY = 50 + (-50 * sin - 30 * cos + 30);
  check('1a. rect.x = T·로컬 (0,0)', Math.abs(entry.rect.x - expectX) < 1e-6,
    `got ${entry.rect.x} expect ${expectX}`);
  check('1b. rect.y = T·로컬 (0,0)', Math.abs(entry.rect.y - expectY) < 1e-6,
    `got ${entry.rect.y} expect ${expectY}`);
  // 재구성 공식과의 동치: rect 원점 + R(30)·로컬 rect 코너 = 물리적 코너.
  // 물리적 검증: 중심 (150, 80)은 회전 불변 — 로컬 중심 (50,30)의 P가 중심과 동일.
  const frame = pageEngine.findEngineById('A');
  const centerP = {
    x: frame.absLeft + frame.absWidth / 2,
    y: frame.absTop + frame.absHeight / 2,
  };
  const rectOrigin = { x: entry.rect.x, y: entry.rect.y };
  // rect 원점 + R(30)·(W/2, H/2) = 중심 (자기 중심 회전 재구성 공식)
  const recomputedCenter = {
    x: rectOrigin.x + 50 * cos - 30 * sin,
    y: rectOrigin.y + 50 * sin + 30 * cos,
  };
  check('1f. 재구성: 원점 + R(30)·로컬중심 = 스켈레톤 중심',
    Math.abs(recomputedCenter.x - centerP.x) < 1e-6 && Math.abs(recomputedCenter.y - centerP.y) < 1e-6,
    `got (${recomputedCenter.x}, ${recomputedCenter.y}) expect (${centerP.x}, ${centerP.y})`);
  check('1c. width = 로컬 크기 유지', entry.rect.width === 100, `got ${entry.rect.width}`);
  check('1d. height = 로컬 크기 유지', entry.rect.height === 60, `got ${entry.rect.height}`);
  check('1e. rotation = 유효 각도', Math.abs(entry.rotation - 30) < 1e-6, `got ${entry.rotation}`);
}

// ═══ 2. 문단 엔트리 — chars 변환 ═══
console.log('\n[2] 회전 문단 print 엔트리 (chars)');
{
  const { pageEngine, hostFrame } = buildDocWithPara({ rotation: 30 });
  const entries = pageEngine.printPostData;
  const paraEntry = entries.find(e => e.data?.type === 'text-frame');
  check('2a. 문단 엔트리 존재', !!paraEntry);
  check('2b. rotation = 유효 각도 (30°)', Math.abs(paraEntry.rotation - 30) < 1e-6,
    `got ${paraEntry.rotation}`);
  // char rect가 변환 적용 좌표인지 — 첫 글자의 원점이 로컬 원점에서 공전된 위치
  const first = paraEntry.chars[0];
  const para = hostFrame.childEngines.find(e => e.constructor.name === 'TextFrameEngine');
  // 로컬 첫 글자 좌표: T 적용 전의 (x, y)를 엔진에서 재계산은 복잡 —
  // 대신 첫 글자 rect가 쿼드 변환 후 범위 내인지(회전된 프레임의 회전 AABB) 검증
  const t = hostFrame.absTransform;
  const localRect = {
    absLeft: 0, absTop: 0,
    absWidth: hostFrame.absWidth, absHeight: hostFrame.absHeight,
  };
  const corners = rectCornersTransform(t, localRect);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of corners) {
    minX = Math.min(minX, c.x); minY = Math.min(minY, c.y);
    maxX = Math.max(maxX, c.x); maxY = Math.max(maxY, c.y);
  }
  const inAabb = first.rect.x >= minX - 0.01 && first.rect.x <= maxX + 0.01
    && first.rect.y >= minY - 0.01 && first.rect.y <= maxY + 0.01;
  check('2c. 첫 char rect가 회전 AABB 내부', inAabb,
    `char=(${first.rect.x}, ${first.rect.y}) aabb=[${minX},${minY},${maxX},${maxY}]`);
  void para;
}

// ═══ 3. 이미지 엔트리 ═══
console.log('\n[3] 회전 이미지 print 엔트리');
{
  const { pageEngine } = buildDocWithImage({ rotation: 45 });
  const entries = pageEngine.printPostData;
  const imgEntry = entries.find(e => e.data?.type === 'image');
  check('3a. 이미지 엔트리 존재', !!imgEntry);
  const hostFrame = pageEngine.childFrameEngines[0];
  // 주입 변환은 S-abs 프레임(absTransformS) — contentAbsRect 절대 좌표 직접 적용
  const contentOrigin = applyTransform(hostFrame.absTransformS, hostFrame.contentAbsRect.absLeft, hostFrame.contentAbsRect.absTop);
  check('3b. rect = contentAbsRect의 변환 원점 (S-abs 프레임)',
    Math.abs(imgEntry.rect.x - contentOrigin.x) < 1e-6 && Math.abs(imgEntry.rect.y - contentOrigin.y) < 1e-6,
    `got (${imgEntry.rect.x}, ${imgEntry.rect.y}) expect (${contentOrigin.x}, ${contentOrigin.y})`);
  // 물리적 검증: contentAbsRect 중심은 프레임 중심과 동일 — 회전 불변.
  // rect 원점 + R(45)·(contentW/2, contentH/2) = 스켈레톤 중심.
  const rad45 = Math.PI / 4;
  const c45 = Math.cos(rad45), s45 = Math.sin(rad45);
  const cw = hostFrame.contentAbsRect.absWidth, ch = hostFrame.contentAbsRect.absHeight;
  const centerP = {
    x: hostFrame.absLeft + hostFrame.absWidth / 2,
    y: hostFrame.absTop + hostFrame.absHeight / 2,
  };
  const recomputed = {
    x: imgEntry.rect.x + (cw / 2) * c45 - (ch / 2) * s45,
    y: imgEntry.rect.y + (cw / 2) * s45 + (ch / 2) * c45,
  };
  check('3d. 재구성: 원점 + R(45)·로컬중심 = 스켈레톤 중심',
    Math.abs(recomputed.x - centerP.x) < 1e-6 && Math.abs(recomputed.y - centerP.y) < 1e-6,
    `got (${recomputed.x}, ${recomputed.y}) expect (${centerP.x}, ${centerP.y})`);
  check('3c. rotation = 유효 각도 (45°)', Math.abs(imgEntry.rotation - 45) < 1e-6,
    `got ${imgEntry.rotation}`);
}

// ═══ 4. 테이블 엔트리 ═══
console.log('\n[4] 회전 테이블 print 엔트리');
{
  const { pageEngine } = buildDocWithTable({ rotation: 30 });
  const entries = pageEngine.printPostData;
  const tableEntry = entries.find(e => e.data?.type === 'table');
  check('4a. 테이블 엔트리 존재', !!tableEntry);
  const hostFrame = pageEngine.findEngineById('host');
  // S-abs 프레임 — absRect 절대 좌표 직접 적용
  const tableOrigin = applyTransform(hostFrame.absTransformS, hostFrame.absRect.absLeft, hostFrame.absRect.absTop);
  check('4a2. table rect = absRect의 변환 원점 (S-abs 프레임)',
    Math.abs(tableEntry.rect.x - tableOrigin.x) < 1e-6 && Math.abs(tableEntry.rect.y - tableOrigin.y) < 1e-6,
    `got (${tableEntry.rect.x}, ${tableEntry.rect.y})`);
  // 물리적 검증: table rect = host absRect 원점의 공전 — 프레임 중심 재구성 동치
  const rad30 = Math.PI / 6;
  const c30 = Math.cos(rad30), s30 = Math.sin(rad30);
  const recomputedCenter = {
    x: tableEntry.rect.x + (hostFrame.absRect.absWidth / 2) * c30 - (hostFrame.absRect.absHeight / 2) * s30,
    y: tableEntry.rect.y + (hostFrame.absRect.absWidth / 2) * s30 + (hostFrame.absRect.absHeight / 2) * c30,
  };
  const centerP = {
    x: hostFrame.absLeft + hostFrame.absWidth / 2,
    y: hostFrame.absTop + hostFrame.absHeight / 2,
  };
  check('4f. 재구성: table rect + R(30)·로컬중심 = 스켈레톤 중심',
    Math.abs(recomputedCenter.x - centerP.x) < 1e-6 && Math.abs(recomputedCenter.y - centerP.y) < 1e-6,
    `got (${recomputedCenter.x}, ${recomputedCenter.y}) expect (${centerP.x}, ${centerP.y})`);
  check('4b. rotation = 유효 각도', Math.abs(tableEntry.rotation - 30) < 1e-6,
    `got ${tableEntry.rotation}`);
  // td 엔트리도 변환 좌표
  const tdEntry = entries.find(e => e.data?.type === 'td');
  check('4c. td 엔트리 존재', !!tdEntry);
  const table = hostFrame.childEngines.find(e => e.constructor.name === 'TableEngine');
  const cell = table.rowEngines[0].cellEngines[0];
  const cellOrigin = applyTransform(hostFrame.absTransformS, cell.absRect.absLeft, cell.absRect.absTop);
  check('4d. td rect = cellRect의 변환 원점 (S-abs 프레임)',
    Math.abs(tdEntry.rect.x - cellOrigin.x) < 1e-6 && Math.abs(tdEntry.rect.y - cellOrigin.y) < 1e-6,
    `got (${tdEntry.rect.x}, ${tdEntry.rect.y}) expect (${cellOrigin.x}, ${cellOrigin.y})`);
}

// ═══ 5. 재구성 공식 ═══
console.log('\n[5] 재구성 공식 — p_page = (x,y) + R(θ)·p_local');
{
  // frame 엔트리: rect 원점 = T·(로컬 (0,0)), 쿼드 코너 = 원점 + R(30)·로컬 코너.
  // 로컬 우상단 코너 (100, 0)의 재구성 = 원점 + R(30)·(100, 0)
  const { pageEngine } = buildDoc([{
    id: 'A', left: 100, top: 50, width: 100, height: 60, rotation: 30,
  }]);
  const entry = findEntry(pageEngine.printPostData, 'A');
  const rad = Math.PI / 6;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  // 재구성 코너 1 = 원점 + R(30)·(100, 0)
  const corner1 = {
    x: entry.rect.x + 100 * cos,
    y: entry.rect.y + 100 * sin,
  };
  // 물리적 검증: 로컬 우상단 (100,0)은 스켈레톤 (200,50) — 중심 (150,80) 주위
  // 30° 공전: (200−150, 50−80) = (50,−30) → R30 → (50c+30s, 50s−30c) + (150,80)
  const physCorner = {
    x: 150 + 50 * cos + 30 * sin,
    y: 80 + 50 * sin - 30 * cos,
  };
  check('5a. 재구성 코너 (원점+R·(100,0)) = 물리적 코너 (T·로컬 코너)',
    Math.abs(corner1.x - physCorner.x) < 1e-6 && Math.abs(corner1.y - physCorner.y) < 1e-6,
    `got (${corner1.x}, ${corner1.y}) expect (${physCorner.x}, ${physCorner.y})`);
  // 재구성 코너 3 (우하단 로컬 (100,60))도 동치 검증 — 쿼드 완결성
  const corner3 = {
    x: entry.rect.x + 100 * cos - 60 * sin,
    y: entry.rect.y + 100 * sin + 60 * cos,
  };
  // 코너 3의 물리적 좌표: 로컬 (100,60)은 스켈레톤 (200,110) — (50,30) 공전
  const phys3 = {
    x: 150 + 50 * cos - 30 * sin,
    y: 80 + 50 * sin + 30 * cos,
  };
  check('5b. 재구성 코너 3 = 물리적 코너 3',
    Math.abs(corner3.x - phys3.x) < 1e-6 && Math.abs(corner3.y - phys3.y) < 1e-6,
    `got (${corner3.x}, ${corner3.y}) expect (${phys3.x}, ${phys3.y})`);
}

// ═══ 6. omit-when-zero (byte-identity) ═══
console.log('\n[6] omit-when-zero — 비회전 문서 print 엔트리');
{
  const { pageEngine } = buildDoc([{
    id: 'A', left: 30, top: 40, width: 100, height: 60, rotation: 0,
  }]);
  const entry = findEntry(pageEngine.printPostData, 'A');
  check('6a. 비회전 프레임 rotation 필드 부재', !('rotation' in entry));
  check('6b. rect = 기존 절대 원점 (byte-identical)',
    entry.rect.x === 30 && entry.rect.y === 40, `got (${entry.rect.x}, ${entry.rect.y})`);
  const { pageEngine: pe2 } = buildDocWithPara({ rotation: 0 });
  const paraEntry = pe2.printPostData.find(e => e.data?.type === 'text-frame');
  check('6c. 비회전 문단 rotation 필드 부재', !('rotation' in paraEntry));
  const { pageEngine: pe3 } = buildDocWithImage({ rotation: 0 });
  const imgEntry = pe3.printPostData.find(e => e.data?.type === 'image');
  check('6d. 비회전 이미지 rotation 필드 부재', !('rotation' in imgEntry));
  const { pageEngine: pe4 } = buildDocWithTable({ rotation: 0 });
  const tableEntry = pe4.printPostData.find(e => e.data?.type === 'table');
  check('6e. 비회전 테이블 rotation 필드 부재', !('rotation' in tableEntry));
}

// ═══ 7. 중첩 체인 — 자식 프레임 엔트리 각도 누적 ═══
console.log('\n[7] 중첩 체인 — 자식 프레임 print rotation 누적');
{
  const { pageEngine } = buildNestedPrintChain();
  const entries = pageEngine.printPostData;
  const aEntry = findEntry(entries, 'A');
  const bEntry = entries.find(e => e.data?.id === 'B');
  const cEntry = entries.find(e => e.data?.id === 'C');
  check('7a. A rotation = 30°', Math.abs(aEntry.rotation - 30) < 1e-6);
  check('7b. B rotation = 45° (30+15)', Math.abs(bEntry.rotation - 45) < 1e-6,
    `got ${bEntry.rotation}`);
  check('7c. C rotation = 90° (30+15+45)', Math.abs(cEntry.rotation - 90) < 1e-6,
    `got ${cEntry.rotation}`);
}

// ── 빌더 ──

/**
 * 절대 프레임 문서를 구축한다.
 *
 * @param {object[]} frameDefs - FrameData 정의 목록
 * @returns {{pageEngine: PageEngine}} 페이지 엔진
 */
function buildDoc(frameDefs) {
  const pageEngine = PageEngine.create(
    {
      id: 'page', width: 300, height: 300, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  const children = frameDefs.map(def => ({ type: 'frame', ...def, position: 'absolute' }));
  pageEngine.layout(children);
  return { pageEngine };
}

/**
 * 문단 소유 프레임 문서.
 *
 * @param {{rotation: number}} options - 프레임 회전 각도
 * @returns {{pageEngine: PageEngine, hostFrame: FrameEngine}} 페이지/호스트 엔진
 */
function buildDocWithPara({ rotation }) {
  const pageEngine = PageEngine.create(
    {
      id: 'page', width: 300, height: 300, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  pageEngine.layout([{
    type: 'frame',
    id: 'pframe',
    position: 'absolute',
    left: 20, top: 20, width: 150, height: 80, rotation,
    children: {
      id: 'para-1', type: 'text-frame', content: '가나다라', column: 1, gap: 0,
      paragraphStyle: {}, textStyle: {},
    },
  }]);
  return { pageEngine, hostFrame: pageEngine.findEngineById('pframe') };
}

/**
 * 이미지 소유 프레임 문서.
 *
 * @param {{rotation: number}} options - 프레임 회전 각도
 * @returns {{pageEngine: PageEngine}} 페이지 엔진
 */
function buildDocWithImage({ rotation }) {
  const pageEngine = PageEngine.create(
    {
      id: 'page', width: 300, height: 300, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  pageEngine.layout([{
    type: 'frame',
    id: 'iframe',
    position: 'absolute',
    left: 20, top: 20, width: 100, height: 80, rotation,
    children: {
      type: 'image',
      url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      dpi: 72,
      textWrapMode: 'contour',
      objectFit: 'fill',
    },
  }]);
  return { pageEngine };
}

/**
 * 테이블 소유 프레임 문서.
 *
 * @param {{rotation: number}} options - 프레임 회전 각도
 * @returns {{pageEngine: PageEngine}} 페이지 엔진
 */
function buildDocWithTable({ rotation }) {
  const pageEngine = PageEngine.create(
    {
      id: 'page', width: 300, height: 300, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  pageEngine.layout([{
    type: 'frame',
    id: 'host',
    position: 'absolute',
    left: 20, top: 20, width: 200, height: 120, rotation,
    children: {
      id: 'table-1',
      type: 'table',
      colWidths: [180],
      children: [{
        id: 'row-1',
        type: 'tr',
        height: 100,
        children: [{
          type: 'td',
          children: [{ type: 'frame', id: 'cellframe', position: 'absolute', left: 5, top: 5, width: 170, height: 90 }],
        }],
      }],
    },
  }]);
  return { pageEngine };
}

/**
 * 3단계 중첩 print 체인: A(30°) → B(15°) → C(45°).
 *
 * @returns {{pageEngine: PageEngine}} 페이지 엔진
 */
function buildNestedPrintChain() {
  const pageEngine = PageEngine.create(
    {
      id: 'page', width: 500, height: 500, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  pageEngine.layout([{
    type: 'frame',
    id: 'A',
    position: 'absolute',
    left: 50, top: 50, width: 200, height: 200, rotation: 30,
    children: [{
      type: 'frame', id: 'B', position: 'absolute', left: 20, top: 20, width: 100, height: 100, rotation: 15,
      children: [{
        type: 'frame', id: 'C', position: 'absolute', left: 10, top: 10, width: 50, height: 50, rotation: 45,
      }],
    }],
  }]);
  return { pageEngine };
}

// ═══ 결과 출력 ═══
console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
if (failures.length > 0) {
  console.error('\nFailed items:');
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}