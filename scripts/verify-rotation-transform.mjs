/**
 * 프레임 회전 변환 체인 검증 (Node, DOM-free) — docs/FRAME_ROTATION.md §2.
 *
 * FrameEngine.absTransform의 전 계약을 검증한다:
 * 1. 아핀 수학 단위 — identity/translate/rotate-about-center/compose/inverse
 * 2. θ=0 항등 — absTransform === Translate(absLeft, absTop) (기존 체인 수렴)
 * 3. Oracle 반례 — 부모 90° 회전 × 자식 rel(10,10): B 중심 (180,120) (오류식 (80,220)과 구별)
 * 4. 중첩 공전/자전 — 3단계 체인의 유효 각도 합과 위치 행렬 정합
 * 5. 캐시 무효화 — rotation setter → generation++ → 재계산
 * 6. omit-when-zero — data setter의 rotation:0 소거, extractData round-trip
 * 7. TableCellEngine 위임 — 셀 프레임가 소유 프레임 변환 상속
 * 8. TextFrameEngine/ImageEngine 전파 — 소유 프레임 변환 수신
 * 9. effectiveRotationDeg — atan2 기반 각도 산출과 정규화
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-rotation-transform.mjs
 * ```
 *
 * @file scripts/verify-rotation-transform.mjs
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
  identityTransform,
  translationTransform,
  rotationAboutCenterTransform,
  composeTransform,
  applyTransform,
  inverseTransform,
  isTranslationOnly,
  effectiveRotationDeg,
  rectCornersTransform,
  rotatedAabb,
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
 * 두 점이 근사 동일한지 (mm, 1e-6 허용 — 도→라디안→float 경로의 정밀도).
 *
 * @param {{x: number, y: number}} a - 점 A
 * @param {{x: number, y: number}} b - 점 B
 * @param {number} [eps=1e-6] - 허용 오차
 * @returns {boolean} 근사 동일 여부
 */
function pointClose(a, b, eps = 1e-6) {
  return Math.abs(a.x - b.x) < eps && Math.abs(a.y - b.y) < eps;
}

// ═══ 1. 아핀 수학 단위 ═══
console.log('\n[1] 아핀 수학 단위 (affine-transform.ts)');

check('1a. identity는 항등 사상', pointClose(applyTransform(identityTransform(), 12, 34), { x: 12, y: 34 }));

check('1b. translation은 병진 사상',
  pointClose(applyTransform(translationTransform(10, 20), 3, 2), { x: 13, y: 22 }));

check('1c. isTranslationOnly — identity/translation true',
  isTranslationOnly(identityTransform()) && isTranslationOnly(translationTransform(5, 5)));

check('1d. isTranslationOnly — 회전 false',
  !isTranslationOnly(rotationAboutCenterTransform(90, 50, 50)));

{
  const t = rotationAboutCenterTransform(90, 150, 150);
  // y-down 화면 좌표계(CSS 규약 — rotate(90deg)는 시계 방향):
  // 중심 우측 (200,150) → 아래로 (150,200) 공전
  check('1e. 중심 90° 회전(CSS 규약): 중심 우측 점이 아래로 공전',
    pointClose(applyTransform(t, 200, 150), { x: 150, y: 200 }));
}

{
  const t = rotationAboutCenterTransform(30, 100, 100);
  const inv = inverseTransform(t);
  const p = applyTransform(t, 5, 7);
  check('1f. 역변환 round-trip', pointClose(applyTransform(inv, p.x, p.y), { x: 5, y: 7 }, 1e-9));
}

{
  // compose(outer, inner) = outer ∘ inner — inner 먼저 적용
  const parent = translationTransform(100, 0);
  const child = translationTransform(10, 5);
  const t = composeTransform(parent, child);
  check('1g. compose 순서 — outer ∘ inner',
    pointClose(applyTransform(t, 0, 0), { x: 110, y: 5 }));
}

// ═══ 2. θ=0 항등 (byte-identity 수렴) ═══
console.log('\n[2] θ=0 항등 — 기존 병진 체인 수렴');
{
  const { pageEngine } = buildRotationDoc({ rotations: [0, 0] });
  const frameA = pageEngine.findEngineById('frame-0');
  const frameB = pageEngine.findEngineById('frame-1');
  const t = frameA.absTransform;
  // 입력 = 부모-로컬 (페이지는 원점 0이므로 로컬 === S 절대): T·(로컬 p) = absOrigin + p
  check('2a. 회전 없는 프레임 absTransform === Translate(absLeft, absTop) [로컬 입력]',
    t.a === 1 && t.b === 0 && t.c === 0 && t.d === 1
    && Math.abs(t.e - frameA.absLeft) < 1e-9 && Math.abs(t.f - frameA.absTop) < 1e-9,
    `got e=${t.e}, f=${t.f}`);
  const tChild = frameB.absTransform;
  check('2b. 회전 없는 프레임 absTransform === Translate(absLeft, absTop) [프레임 2]',
    tChild.a === 1 && tChild.b === 0 && tChild.c === 0 && tChild.d === 1
    && Math.abs(tChild.e - frameB.absLeft) < 1e-9 && Math.abs(tChild.f - frameB.absTop) < 1e-9,
    `got e=${tChild.e}, f=${tChild.f}`);
}

// ═══ 3. Oracle 반례 — 부모 회전 × 자식 공전 ═══
console.log('\n[3] Oracle 반례 — relLeft 앵커 검증');
{
  // A(100,100) 100×100 θ=90°, B(rel 10,10) 20×20 θ=0
  // T_frame 입력 = 부모-로컬 좌표. B 중심의 B-로컬 = (10,10).
  // 정답: T_B·(10,10) = (180,120) — Oracle 반례에서 산출 확인.
  const { pageEngine } = buildOracleCounterexample();
  const frameA = pageEngine.findEngineById('A');
  const frameB = pageEngine.findEngineById('B');
  const centerB = applyTransform(frameB.absTransform, frameB.absWidth / 2, frameB.absHeight / 2);
  check('3a. Oracle 반례 — B 중심 (180,120)', pointClose(centerB, { x: 180, y: 120 }),
    `got (${centerB.x}, ${centerB.y})`);
  // 오류식(80,220)과의 구별 — 반례가 정확히 잡혔음을 재증명
  check('3b. 오류식 (80,220)과 다름 (이중 병진 버그 아님)',
    !pointClose(centerB, { x: 80, y: 220 }));
  // A 중심의 A-로컬 (50,50)은 회전 불변 (자기 중심 기준 회전 — R2)
  const centerA = applyTransform(frameA.absTransform, 50, 50);
  check('3c. A 자기 중심 불변 (R2 — 중심 회전)', pointClose(centerA, { x: 150, y: 150 }));
  // A 코너 공전 (CSS 시계 규약, y-down): 좌상 A-로컬 (0,0) → 로컬 (100,0) → S (200,100)
  const tlA = applyTransform(frameA.absTransform, 0, 0);
  check('3d. A 좌상단 → S (200,100) 90° 공전 (CSS 시계)', pointClose(tlA, { x: 200, y: 100 }),
    `got (${tlA.x}, ${tlA.y})`);
}

// ═══ 4. 중첩 공전/자전 — 유효 각도 합 (R3) ═══
console.log('\n[4] 3단계 체인 — 공전 + 자전 + 각도 합');
{
  const { pageEngine } = buildNestedChain();
  const A = pageEngine.findEngineById('A');
  const B = pageEngine.findEngineById('B');
  const C = pageEngine.findEngineById('C');
  // 유효 각도: A 30° + B 15° + C 45° = 90°
  const tC = C.absTransform;
  check('4a. C 유효 각도 === Σθ (30+15+45=90)',
    Math.abs(effectiveRotationDeg(tC) - 90) < 1e-6,
    `got ${effectiveRotationDeg(tC)}`);
  // B의 absTransform 각도는 A+B = 45°
  check('4b. B 유효 각도 === A+B (45°)', Math.abs(effectiveRotationDeg(B.absTransform) - 45) < 1e-6,
    `got ${effectiveRotationDeg(B.absTransform)}`);
  // A 중심의 A-로컬 (100,100)은 자기 회전 불변
  const centerA = applyTransform(A.absTransform, 100, 100);
  check('4c. A 중심 불변 (자기 회전의 중심)',
    pointClose(applyTransform(A.absTransform, 100, 100),
      applyTransform(identityTransform(), A.absLeft + 100, A.absTop + 100)));
  // B 중심의 B-로컬 (50,50)의 P 좌표: T_B·(50,50) — 자전 0이므로 T_A·(B 로컬 + rel)과 동치
  // B 로컬 중심 (50,50) + rel (20,20) = A-로컬 (70,70)
  const bCenterLocal = { x: 50, y: 50 };
  const bCenterP = applyTransform(B.absTransform, bCenterLocal.x, bCenterLocal.y);
  const bCenterViaA = applyTransform(A.absTransform, 20 + bCenterLocal.x, 20 + bCenterLocal.y);
  check('4c2. B 중심 공전 = T_A·(A-로컬 중심) (자전 0)', pointClose(bCenterP, bCenterViaA));
  // C 중심의 C-로컬 (25,25) — 자전 45°는 중심 불변, 공전은 T_B·(C 로컬 + rel)이 결정
  const cCenterLocal = { x: 25, y: 25 };
  const cCenterP = applyTransform(C.absTransform, cCenterLocal.x, cCenterLocal.y);
  const cCenterViaB = applyTransform(B.absTransform, 10 + cCenterLocal.x, 10 + cCenterLocal.y);
  check('4d. C 중심 공전 = T_B·(C-로컬 + rel) — 자전은 중심 불변', pointClose(cCenterP, cCenterViaB));
}

// ═══ 5. 캐시 무효화 ═══
console.log('\n[5] rotation setter → generation++ → 캐시 무효화');
{
  const { pageEngine } = buildOracleCounterexample();
  const frameA = pageEngine.findEngineById('A');
  const frameB = pageEngine.findEngineById('B');
  frameA.rotation = 45;
  check('5a. rotation setter가 generation 증가', frameA.generation > 0);
  const after = frameA.absTransform;
  check('5b. 회전 45° 후 유효 각도 반영', Math.abs(effectiveRotationDeg(after) - 45) < 1e-6,
    `got ${effectiveRotationDeg(after)}`);
  // 자식 absTransform이 부모 회전 반영 — B의 유효 각도는 부모 45° (B 자전 0)
  const childT = frameB.absTransform;
  check('5c. 자식 absTransform이 부모 회전 반영 (공전)',
    Math.abs(effectiveRotationDeg(childT) - 45) < 1e-6,
    `got ${effectiveRotationDeg(childT)}`);
  // absRect(스켈레톤) 불변 — S 공간 보존 (회전은 변환 채널에만 존재)
  const rect = frameA.absRect;
  check('5d. 회전 후 absRect(스켈레톤) 불변 — S 공간 보존',
    rect.absLeft === 100 && rect.absTop === 100 && rect.absWidth === 100 && rect.absHeight === 100);
  check('5e. 캐시 히트 — 동일 generation 재조회 동일 참조', frameA.absTransform === after);
}

// ═══ 6. omit-when-zero ═══
console.log('\n[6] omit-when-zero — rotation:0 소거 + round-trip');
{
  const { pageEngine } = buildRotationDoc({ rotations: [0, 30] });
  const frameA = pageEngine.findEngineById('frame-0');
  const frameB = pageEngine.findEngineById('frame-1');
  check('6a. data 주입 rotation:0 → 필드 소거', frameA.data.rotation === undefined,
    `got ${JSON.stringify(frameA.data.rotation)}`);
  check('6b. rotation:30 유지', frameB.data.rotation === 30);
  const extracted = frameB.extractData;
  check('6c. extractData rotation === 30 (주입값 보존)', extracted.rotation === 30);
  const extractedA = frameA.extractData;
  check('6d. extractData 회전 0 → rotation 필드 부재', !('rotation' in extractedA));
  // round-trip: extractData를 다시 주입해도 동일
  frameA.data = extractedA;
  check('6e. round-trip 재주입 후에도 rotation 부재', frameA.data.rotation === undefined);
}

// ═══ 7. TableCellEngine 위임 ═══
console.log('\n[7] 테이블 셀 프레임 — TableCellEngine 변환 위임 (셀 프레임 정렬)');
{
  const { pageEngine, hostFrame } = buildTableDoc();
  const table = hostFrame.childEngines.find(e => e.constructor.name === 'TableEngine');
  const cell = table.rowEngines[0].cellEngines[0];
  const cellFrame = cell.frameEngine;
  // 셀 프레임 변환의 각도는 소유 프레임 회전을 상속 (위임 기저)
  check('7a. 셀 프레임 변환의 각도 === 소유 프레임 변환의 각도 (위임 기저)',
    effectiveRotationDeg(cellFrame.absTransform) === effectiveRotationDeg(hostFrame.absTransform));
  hostFrame.rotation = 30;
  check('7b. 소유 프레임 회전 → 셀 프레임 변환도 회전',
    Math.abs(effectiveRotationDeg(cellFrame.absTransform) - 30) < 1e-6,
    `got ${effectiveRotationDeg(cellFrame.absTransform)}`);
  check('7c. TableCellEngine.absTransform 위임',
    Math.abs(effectiveRotationDeg(cell.absTransform) - 30) < 1e-6);
  // 셀 프레임 정렬: 셀 프레임 원점(셀 로컬 (0,0))의 P = T_S(host)·(셀 프레임 absRect 원점) —
  // 셀 프레임 absRect = 셀 absRect + relLeft/relTop (FrameEngine.absLeft 공식).
  // 위임 변환이 셀 absRect 원점 기준 좌표를 받음을 검증한다 (패딩 오프셋 방지).
  const cellRect = cell.absRect;
  const cellFrameOriginS = {
    x: cellFrame.absRect.absLeft,
    y: cellFrame.absRect.absTop,
  };
  const viaCell = applyTransform(cellFrame.absTransform, 0, 0);
  const viaHost = applyTransform(hostFrame.absTransformS, cellFrameOriginS.x, cellFrameOriginS.y);
  check('7d. 셀 프레임 원점의 P = host.absTransformS·(셀 프레임 absRect 원점) — 셀 프레임 정렬',
    pointClose(viaCell, viaHost),
    `got (${viaCell.x}, ${viaCell.y}) expect (${viaHost.x}, ${viaHost.y})`);
  // 셀 프레임 중심 공전: 셀 로컬 중심 (W/2, H/2)의 P가 셀 프레임 S 중심의 변환과 동일
  const centerViaCell = applyTransform(cellFrame.absTransform, cellFrame.absWidth / 2, cellFrame.absHeight / 2);
  const centerViaHost = applyTransform(hostFrame.absTransformS,
    cellFrameOriginS.x + cellFrame.absWidth / 2, cellFrameOriginS.y + cellFrame.absHeight / 2);
  check('7e. 셀 프레임 중심 공전 = host.absTransformS·(셀 프레임 S 중심)',
    pointClose(centerViaCell, centerViaHost),
    `got (${centerViaCell.x}, ${centerViaCell.y}) expect (${centerViaHost.x}, ${centerViaHost.y})`);
}

// ═══ 8. TextFrame/Image 전파 ═══
console.log('\n[8] 문단/이미지 엔진 absTransform 수신 (승격 계약 — §2.2)');
{
  const { pageEngine } = buildParaDoc({ rotation: 30 });
  const frame = pageEngine.findEngineById('pframe');
  const para = frame.childEngines.find(e => e.constructor.name === 'TextFrameEngine');
  const t = para.data.absTransform;
  check('8a. 문단 엔진이 소유 프레임 absTransformS(S-abs 승격) 수신',
    Math.abs(effectiveRotationDeg(t) - 30) < 1e-6,
    `got ${effectiveRotationDeg(t)}`);
  // 승격 계약: T_para는 S 지면 절대 좌표를 입력으로 받는다 —
  // T_para·(지면 절대 p) === T_frame·(p − 프레임 absRect 원점) (프레임 로컬 강등 후 적용)
  const rect = frame.absRect;
  const probe = { x: rect.absLeft + 40, y: rect.absTop + 25 };
  check('8b. T_para·(지면 절대 p) === T_frame·(p − absRect.origin)',
    pointClose(
      applyTransform(t, probe.x, probe.y),
      applyTransform(frame.absTransform, probe.x - rect.absLeft, probe.y - rect.absTop),
    ));
  // 승격의 병진 부재 오류 검출 — 프레임 원점 자체가 공전됨 (이중 병진 방지)
  const originP = applyTransform(t, rect.absLeft, rect.absTop);
  const frameLocalOriginP = applyTransform(frame.absTransform, 0, 0);
  check('8b2. T_para·(absRect 원점) === T_frame·(0,0) (프레임 원점 공전 일치)',
    pointClose(originP, frameLocalOriginP));
  // 회전 해제 → 페이지 재레이아웃 → 문단 재주입 경로에서 항등 수렴
  // (childrenData의 rotation도 갱신해야 relayout이 0을 주입한다 — data 게이트)
  frame.rotation = 0;
  const childrenData = pageEngine.childrenData;
  childrenData[0] = { ...childrenData[0], rotation: undefined };
  pageEngine.layout(childrenData);
  const para2 = frame.childEngines.find(e => e.constructor.name === 'TextFrameEngine');
  check('8c. 회전 해제 → 문단 absTransform 항등 수렴',
    isTranslationOnly(para2.data.absTransform) === true,
    `got ${JSON.stringify(para2.data.absTransform)}`);
}

// ═══ 9. 유효 각도 정규화 ═══
console.log('\n[9] effectiveRotationDeg 정규화 [-180, 180)');

check('9a. 270° → -90°', Math.abs(effectiveRotationDeg(rotationAboutCenterTransform(270, 0, 0)) + 90) < 1e-6);
check('9b. identity → 0°', effectiveRotationDeg(identityTransform()) === 0);
check('9c. -90° 유지', Math.abs(effectiveRotationDeg(rotationAboutCenterTransform(-90, 0, 0)) + 90) < 1e-6);
check('9d. 180° → 180° (정규화 경계)', Math.abs(Math.abs(effectiveRotationDeg(rotationAboutCenterTransform(180, 0, 0))) - 180) < 1e-6);

// ═══ 10. rotatedAabb ═══
console.log('\n[10] 쿼드 AABB — 과대 포함 보장');
{
  const t = rotationAboutCenterTransform(45, 50, 50);
  const aabb = rotatedAabb(t, { absLeft: 0, absTop: 0, absWidth: 100, absHeight: 100 });
  // 100×100의 45° 회전 AABB ≈ 141.42×141.42
  check('10a. 45° 회전 AABB 대각 부풀림', Math.abs(aabb.absWidth - Math.SQRT2 * 100) < 1e-6,
    `got ${aabb.absWidth}`);
  check('10b. AABB가 원 rect를 포함', aabb.absLeft <= 0 && aabb.absTop <= 0);
  // 회전 0 → AABB === 원 rect
  const aabb0 = rotatedAabb(identityTransform(), { absLeft: 10, absTop: 20, absWidth: 50, absHeight: 30 });
  check('10c. 회전 0 → 기존 rect와 동일',
    aabb0.absLeft === 10 && aabb0.absTop === 20 && aabb0.absWidth === 50 && aabb0.absHeight === 30);
}

// ── 문서 빌더 ──

/**
 * 회전 문서를 구축한다. 프레임 2개 (frame-0, frame-1) — rotation 배열로 각 각도 지정.
 *
 * @param {{rotations: number[]}} options - 프레임별 회전 각도
 * @returns {{pageEngine: PageEngine}} 페이지 엔진
 */
function buildRotationDoc({ rotations }) {
  return buildDocWithFramees([
    { id: 'frame-0', left: 30, top: 40, width: 100, height: 60, rotation: rotations[0] },
    { id: 'frame-1', left: 140, top: 40, width: 80, height: 80, rotation: rotations[1] },
  ]);
}

/**
 * Oracle 반례 문서: A(100,100) 100×100 θ=90°, B(rel 10,10) 20×20 θ=0.
 *
 * @returns {{pageEngine: PageEngine}} 페이지 엔진
 */
function buildOracleCounterexample() {
  return buildDocWithFramees([
    {
      id: 'A', left: 100, top: 100, width: 100, height: 100, rotation: 90,
      children: [{ type: 'frame', id: 'B', position: 'absolute', left: 10, top: 10, width: 20, height: 20 }],
    },
  ]);
}

/**
 * 3단계 중첩 체인: A(30°) → B(15°) → C(45°).
 *
 * @returns {{pageEngine: PageEngine}} 페이지 엔진
 */
function buildNestedChain() {
  return buildDocWithFramees([
    {
      id: 'A', left: 50, top: 50, width: 200, height: 200, rotation: 30,
      children: [{
        type: 'frame', id: 'B', position: 'absolute', left: 20, top: 20, width: 100, height: 100, rotation: 15,
        children: [{
          type: 'frame', id: 'C', position: 'absolute', left: 10, top: 10, width: 50, height: 50, rotation: 45,
        }],
      }],
    },
  ]);
}

/**
 * 테이블 소유 프레임 문서: host 프레임 + 테이블 1개 (셀 1개).
 *
 * @returns {{pageEngine: PageEngine, hostFrame: FrameEngine}} 페이지/호스트 엔진
 */
function buildTableDoc() {
  const { pageEngine, frames } = buildDocWithFrameesReturnFramees([
    {
      id: 'host', left: 20, top: 20, width: 200, height: 120,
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
    },
  ]);
  return { pageEngine, hostFrame: frames[0] };
}

/**
 * 문단 소유 프레임 문서.
 *
 * @param {{rotation: number}} options - 프레임 회전 각도
 * @returns {{pageEngine: PageEngine}} 페이지 엔진
 */
function buildParaDoc({ rotation }) {
  return buildDocWithFramees([
    {
      id: 'pframe', left: 20, top: 20, width: 200, height: 100, rotation,
      children: {
        id: 'para-1', type: 'text-frame', content: '가나다', column: 1, gap: 0,
        paragraphStyle: {}, textStyle: {},
      },
    },
  ]);
}

/**
 * 프레임 배열로 페이지 문서를 구축한다.
 *
 * @param {object[]} frameDefs - FrameData 정의 목록
 * @returns {{pageEngine: PageEngine}} 페이지 엔진
 */
function buildDocWithFramees(frameDefs) {
  const { pageEngine, frames } = buildDocWithFrameesReturnFramees(frameDefs);
  return { pageEngine, frames };
}

/**
 * 프레임 배열로 페이지 문서를 구축하고 엔진 배열도 반환한다.
 *
 * @param {object[]} frameDefs - FrameData 정의 목록
 * @returns {{pageEngine: PageEngine, frames: FrameEngine[]}} 페이지 엔진과 프레임 엔진 목록
 */
function buildDocWithFrameesReturnFramees(frameDefs) {
  const pageEngine = PageEngine.create(
    {
      id: 'page', width: 500, height: 500, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  const children = frameDefs.map(def => ({
    type: 'frame',
    ...def,
    position: 'absolute',
  }));
  pageEngine.layout(children);
  const frames = frameDefs.map(def => pageEngine.findEngineById(def.id));
  return { pageEngine, frames };
}

// ═══ 결과 출력 ═══
console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
if (failures.length > 0) {
  console.error('\nFailed items:');
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}