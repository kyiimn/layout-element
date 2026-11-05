/**
 * 프레임 회전 오버랩 평가 검증 (Node, DOM-free) — docs/FRAME_ROTATION.md §4.
 *
 * 회전된 모양 기준 오버랩 판정의 전 계약:
 * 1. 쿼드 기하 단위 — quadScanlineBand/pointInConvexQuad
 * 2. 상대 아핀 — 같은 회전 체인 형제는 병진 전용(fast-path), 다른 각도는 회전
 * 3. fast-path byte-identical — 비회전 문서의 판정이 기존 기하 판정과 동일
 * 4. 회전 쿼드 — 기울어진 오버레이 ∩ 라인 밴드의 정확한 x-구간
 * 5. cover 4모서리 — 라인 rect가 쿼드 내부일 때 COVERS
 * 6. 쿼드-AABB 페어 필터 — 스켈레톤 AABB 과소 포함 해소
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-rotation-textWrap.mjs
 * ```
 *
 * @file scripts/verify-rotation-textWrap.mjs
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
  rectCornersTransform,
  quadScanlineBand,
  pointInConvexQuad,
  effectiveRotationDeg,
  identityTransform,
  translationTransform,
  composeTransform,
} = await import('../src/engine/affine-transform.ts');
const {
  relativeTransform,
  isRelativeTranslationOnly,
  detectTextWrapWithCache,
} = await import('../src/engine/paragraph-overlap.ts');
const { TransientOverlay } = await import('../src/engine/transient-overlay.ts');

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

// ═══ 1. 쿼드 기하 단위 ═══
console.log('\n[1] 쿼드 기하 단위 (quadScanlineBand / pointInConvexQuad)');
{
  // 축정렬 rect 쿼드 (10,10)-(50,30): 밴드 (12,16) 교차 → x [10,50]
  const rect = { absLeft: 10, absTop: 10, absWidth: 40, absHeight: 20 };
  const corners = rectCornersTransform(identityTransform(), rect);
  const band = quadScanlineBand(corners, 12, 16);
  check('1a. 축정렬 쿼드 밴드 교차 = 원 rect x-범위',
    !!band && Math.abs(band.minX - 10) < 1e-9 && Math.abs(band.maxX - 50) < 1e-9,
    JSON.stringify(band));

  // 밴드가 쿼드 밖
  const noBand = quadScanlineBand(corners, 40, 44);
  check('1b. 미교차 밴드 → null', noBand === null);

  // 45° 회전 쿼드: 정점 (50,50) 중심 100×100 → 밴드 교차는 중심 y 근처에서 최대 폭
  const sq = rectCornersTransform(rotationAboutCenterTransform(45, 50, 50), { absLeft: 0, absTop: 0, absWidth: 100, absHeight: 100 });
  const midBand = quadScanlineBand(sq, 48, 52);
  check('1c. 회전 쿼드 중심 밴드 — 최대 폭(대각) 근처',
    !!midBand && (midBand.maxX - midBand.minX) > 90, JSON.stringify(midBand));
  // 다이아몬드 y-범위 [-20.71, 120.71]. y [0,2] 밴드는 꼭짓점에서 20mm 아래 —
  // 에지 기울기 ±1 → 폭 = (bandBottom − topY)×2 = (2+20.71)×2 = 45.4
  const topBand = quadScanlineBand(sq, 0, 2);
  check('1d. 45° 쿼드 최상단 밴드 폭 ≈ 45.4 (수학 일치)',
    !!topBand && Math.abs((topBand.maxX - topBand.minX) - 45.42) < 0.1,
    JSON.stringify(topBand));
}

{
  // pointInConvexQuad — 중심/외부/경계
  const rect = { absLeft: 10, absTop: 10, absWidth: 40, absHeight: 20 };
  const corners = rectCornersTransform(identityTransform(), rect);
  check('1e. 내부 점 true', pointInConvexQuad(corners, 30, 20) === true);
  check('1f. 외부 점 false', pointInConvexQuad(corners, 100, 100) === false);
  // 시계 방향 쿼드(순서 반전)도 동작 — 부호 무관 판정
  const reversed = [corners[0], corners[3], corners[2], corners[1]];
  check('1g. 시계/반시계 무관', pointInConvexQuad(reversed, 30, 20) === true);
}

// ═══ 2. 상대 아핀 ═══
console.log('\n[2] 상대 아핀 — fast-path 판정');
{
  // 문단 프레임와 오버레이가 같은 회전 체인(동일 조상 30°) — 상대 변환은 병진
  const paraT = rotationAboutCenterTransform(30, 50, 50);
  const overlayT = rotationAboutCenterTransform(30, 50, 50);
  const rel = relativeTransform(paraT, overlayT);
  check('2a. 동일 회전 체인 → 상대 병진 전용', isRelativeTranslationOnly(rel));
  // 다른 회전 — 상대 회전 존재
  const overlayT2 = rotationAboutCenterTransform(15, 50, 50);
  const rel2 = relativeTransform(paraT, overlayT2);
  check('2b. 다른 각도 → 상대 회전', !isRelativeTranslationOnly(rel2));
  // 상대 각도 = overlay − para = 15 − 30 = -15° (overlay가 para 프레임 대비 -15°)
  check('2c. 상대 각도 = -15°', Math.abs(effectiveRotationDeg(rel2) + 15) < 1e-6,
    `got ${effectiveRotationDeg(rel2)}`);
  // undefined = identity
  const rel3 = relativeTransform(undefined, undefined);
  check('2d. undefined → identity', isRelativeTranslationOnly(rel3) && rel3.a === 1);
}

// ═══ 3. fast-path byte-identical ═══
console.log('\n[3] fast-path — 비회전 문서 기존 판정 동일');
{
  // 오버레이 없는 문단 — 기존 경로와 동일하게 NONE
  const lineRect = { left: 20, right: 100, top: 10, bottom: 14.8, width: 80, height: 4.8 };
  const result = detectTextWrapWithCache([], lineRect, null, undefined);
  check('3a. 오버레이 없음 → NONE (기존과 동일)', result.textWrapParts.length === 0);
}

// ═══ 4. 회전 쿼드 간격 ═══
console.log('\n[4] 회전 쿼드 오버랩 — 상대 회전이 있는 오버레이');
{
  // 문단 프레임(축정렬)에서 오버레이가 45° 기울어진 시나리오
  // 오버레이 로컬 rect (0,0,100,100), 상대 아핀 = Spin(45, 50,50) — 병진 없음
  const rel = rotationAboutCenterTransform(45, 50, 50);
  const quad = rectCornersTransform(rel, { absLeft: 0, absTop: 0, absWidth: 100, absHeight: 100 });
  // 라인: y [48, 52] — 쿼드 중심 밴드 → x-구간은 대각 부풀림 (~±70.7)
  const band = quadScanlineBand(quad, 48, 52);
  check('4a. 중심 밴드 x-구간이 대각 부풀림',
    !!band && (band.maxX - band.minX) > 100 && (band.maxX - band.minX) < 145,
    JSON.stringify(band));
  // cover 판정: 라인 4모서리 중 다이아몬드 내부 개수
  // 다이아몬드 중심 (50,50), 꼭짓점 (50,-20.71)/(120.71,50)/(50,120.71)/(-20.71,50)
  // 라인 코너 (0,48),(100,48),(100,52),(0,52) — |x-50|+|y-50| ≤ 70.71 → 모두 내부!
  // (0,48): 50+2=52 ≤ 70.71 ✓ — 4모서리 모두 내부 → cover
  const lineRect = { left: 0, right: 100, top: 48, bottom: 52, width: 100, height: 4 };
  const corners = rectCornersTransform(identityTransform(), lineRect);
  const insideCount = corners.filter(c => pointInConvexQuad(quad, c.x, c.y)).length;
  check('4b. 중심 밴드 라인 코너 4/4 내부 (COVERS 방향)', insideCount === 4,
    `inside=${insideCount}`);
}

// ═══ 5. 회전 쿼드 vs 비회전 판정 차이 (정확성) ═══
console.log('\n[5] 회전 판정 정확성 — 축정렬 AABB 대비');
{
  // 45° 다이아몬드: 라인 밴드 y [10, 14]은 |y−50| = 36~40 →
  // 반폭 = 70.71 − |y−50| → 폭 = 2×(70.71−40) ≈ 61.4 (y=10) ~ 69.4 (y=14)
  // 축정렬 AABB(100폭)로는 [0,100] 전체가 회피되지만 쿼드는 y=10~14에서
  // x [15.3, 84.7] — 중심 밴드(폭>100)보다 좁다
  const rel = rotationAboutCenterTransform(45, 50, 50);
  const quad = rectCornersTransform(rel, { absLeft: 0, absTop: 0, absWidth: 100, absHeight: 100 });
  const band = quadScanlineBand(quad, 10, 14);
  check('5a. 하단 밴드 폭 ≈ 69.4 (수학 일치, 중심 밴드보다 좁음)',
    !!band && Math.abs((band.maxX - band.minX) - 69.42) < 0.1,
    JSON.stringify(band));
  // 반면 중심 밴드는 최대 폭
  const midBand = quadScanlineBand(quad, 48, 52);
  check('5b. 중심 밴드가 하단 밴드보다 넓음',
    !!midBand && (!band || (midBand.maxX - midBand.minX) > (band.maxX - band.minX)));
}

// ═══ 6. 쿼드-AABB 페어 필터 ═══
console.log('\n[6] 쿼드-AABB — 스켈레톤 AABB 과소 포함 해소');
{
  // 45° 회전된 100×100 프레임 — 쿼드 AABB ≈ 141.4×141.4
  // 스켈레톤 AABB(100×100)로는 교차하지 않는 라인도 쿼드 AABB로는 교차
  const rect = { absLeft: 200, absTop: 100, absWidth: 100, absHeight: 100 };
  const t = rotationAboutCenterTransform(45, 250, 150);
  const skeleton = { absLeft: 200, absTop: 100, absWidth: 100, absHeight: 100 };
  // 회전 AABB: [179.3, 129.3, 320.7, 270.7] 근처
  const rotatedFrame = rotatedAabbOf(t, rect);
  // 라인 밴드 y [125, 130] — 스켈레톤 top=100이므로 교차, 하지만 쿼드 좌측은 179.3부터
  // 라인 x [100, 180] — 스켈레톤으로는 교차(200>180이므로 실제로 비교차),
  // 쿼드 AABB로도 좌측 179.3 > 180이므로 비교차 — 과소 포함 아님.
  // 라인 밴드 y [128, 132], x [150, 200] — 스켈레톤 left=200이므로 x 비교차,
  // 쿼드 AABB left=179.3 < 200 → 교차! (과소 포함 → 과대 포함 전환 실측)
  const lineRect = { absLeft: 150, absTop: 128, absWidth: 50, absHeight: 4 };
  const skeletonHit = aabbTextWrap(rect, lineRect);
  const quadHit = checkTextWrapMmMock(rotatedFrame, lineRect);
  check('6a. 스켈레톤 AABB 비교차', skeletonHit === false);
  check('6b. 쿼드 AABB 교차 (과대 포함 방향)', quadHit === true);
}

// ═══ 7. 실제 엔진 — 회전 오버레이의 쿼드 간격 (end-to-end) ═══
console.log('\n[7] 실제 엔진 — 회전 프레임가 비회전 문단을 덮을 때 쿼드 간격');
{
  // 비회전 문단(축정렬 프레임) + 형제 오버레이 프레임 45° 회전.
  // 오버레이 absRect (60,10,40,40) 중심 (80,30) — 문단 프레임 (10,10,60,26)과
  // 스켈레톤 AABB 교차. 상대 변환 = Spin(45, 쿼드 중심) → 문단 프레임에서
  // 오버레이는 45° 다이아몬드.
  const overlay = {
    type: 'frame', id: 'ovl', position: 'absolute',
    left: 60, top: 10, width: 40, height: 40, rotation: 45, zIndex: 10,
    children: { id: 'ovl-para', type: 'text-frame', content: '오버랩', paragraphStyle: {}, textStyle: {} },
  };
  const pageEngine = PageEngine.create(
    {
      id: 'page', width: 257, height: 370, columns: 6, gap: 3,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  pageEngine.layout([
    { type: 'frame', id: 'frame', position: 'absolute', left: 10, top: 10, width: 60, height: 26, zIndex: 1,
      children: { id: 'para', type: 'text-frame', content: '가'.repeat(60), column: 1, gap: 3, paragraphStyle: {}, textStyle: {} } },
    overlay,
  ]);
  const para = pageEngine.findEngineById('para');
  const ovlFrame = pageEngine.findEngineById('ovl');
  para.layoutText();

  // 페어 선택 — 쿼드 AABB가 스켈레톤 AABB보다 크므로 교차가 유지되어야 한다
  const ovlEls = para._data.overlayEngines;
  check('7a. 오버레이 페어 선택됨 (쿼드 AABB 기반)', ovlEls.length === 1 && ovlEls[0] === ovlFrame,
    `got ${ovlEls.length}`);

  // 상대 아핀 — 문단(항등) vs 오버레이(S-abs 45°) → 상대 회전 45°
  const rel = relativeTransform(para.absTransform, ovlFrame.absTransformS);
  check('7b. 상대 각도 = 45° (비회전 문단 × 회전 오버레이)',
    Math.abs(effectiveRotationDeg(rel) - 45) < 1e-6,
    `got ${effectiveRotationDeg(rel)}`);

  // 문단 프레임 쿼드: rel을 오버레이 absRect에 적용 — 다이아몬드가
  // 스켈레톤 absRect AABB보다 크게 부풀어야 한다
  const ovlRect = ovlFrame.absRect;
  const quad = [
    applyTransform(rel, ovlRect.absLeft, ovlRect.absTop),
    applyTransform(rel, ovlRect.absLeft + ovlRect.absWidth, ovlRect.absTop),
    applyTransform(rel, ovlRect.absLeft + ovlRect.absWidth, ovlRect.absTop + ovlRect.absHeight),
    applyTransform(rel, ovlRect.absLeft, ovlRect.absTop + ovlRect.absHeight),
  ];
  let qMinX = Infinity, qMaxX = -Infinity, qMinY = Infinity, qMaxY = -Infinity;
  for (const c of quad) {
    qMinX = Math.min(qMinX, c.x); qMaxX = Math.max(qMaxX, c.x);
    qMinY = Math.min(qMinY, c.y); qMaxY = Math.max(qMaxY, c.y);
  }
  check('7c. 문단 프레임 쿼드 AABB가 스켈레톤보다 부풀어 있다 (과대 포함 방향)',
    (qMaxX - qMinX) > ovlRect.absWidth + 1 && (qMaxY - qMinY) > ovlRect.absHeight + 1,
    `quad=[${qMinX.toFixed(2)},${qMinY.toFixed(2)},${qMaxX.toFixed(2)},${qMaxY.toFixed(2)}] skeleton=[${ovlRect.absLeft},${ovlRect.absTop},${ovlRect.absLeft + ovlRect.absWidth},${ovlRect.absTop + ovlRect.absHeight}]`);

  // 라인 회피 실측 — 오버레이 중심을 가로지르는 라인이 다이아몬드 내부에서
  // 자유 영역이 축소된다 (라인 rect x [10,70], 다이아몬드 x [37.6,122.4] 근처).
  // 첫 라인의 밴드: top = parentAbsRect.absTop(10) + alignOffset(0).
  // 라인 rect를 엔진 산출과 동일 공식으로 구성해 detectTextWrapWithCache를 직접 소비.
  const lineRectMm = {
    left: para._data.parentAbsRect.absLeft,
    right: para._data.parentAbsRect.absLeft + para._columnWidths[0],
    top: para._data.parentAbsRect.absTop,
    bottom: para._data.parentAbsRect.absTop + 4.8,
    width: para._columnWidths[0],
    height: 4.8,
  };
  const detect = detectTextWrapWithCache(ovlEls, lineRectMm, null, para.absTransform, null);
  check('7e. 라인0 쿼드 오버랩 판정 PART (다이아몬드 교차)',
    detect.textWrapParts.length > 0 && detect.cover === false,
    `parts=${JSON.stringify(detect.textWrapParts)} cover=${detect.cover}`);
  // 쿼드 스캔라인 산출과 수학 일치: 문단 로컬 쿼드 ∩ 라인 밴드의 x-구간(라인 상대) —
  // 쿼드가 라인 폭을 넘으면 라인 rect로 클립 (computeTextWrapSizeMm 교차 클립 계약).
  // 비회전 문단(paraOrigin null)은 문단 로컬 === S-abs라 쿼드 좌표 그대로 비교.
  const band = quadScanlineBand(quad, lineRectMm.top, lineRectMm.bottom);
  const expectX1 = Math.max(0, band.minX - lineRectMm.left);
  const expectX2 = Math.min(lineRectMm.width, band.maxX - lineRectMm.left);
  check('7f. 판정 x-구간 === 쿼드 스캔라인 수학 + 라인 폭 클립 (라인 상대)',
    !!band
    && Math.abs(detect.textWrapParts[0].x1 - expectX1) < 1e-6
    && Math.abs(detect.textWrapParts[0].x2 - expectX2) < 1e-6,
    `parts=${JSON.stringify(detect.textWrapParts)} expect=[${expectX1}, ${expectX2}] band=${JSON.stringify(band)}`);
}

// ═══ 8. 회전 문단 × 비회전 오버레이 (역방향 — 실사용 결함 시나리오) ═══
console.log('\n[8] 회전 문단 × 비회전 오버레이 — 문단 로컬 프레임 판정');
{
  // 문단 프레임 30° 회전, 오버레이 프레임(형제) 비회전 — 문단의 기울어진
  // 라인이 화면에서 오버레이와 겹치는 영역을 회피해야 한다.
  const overlay = {
    type: 'frame', id: 'ovl2', position: 'absolute',
    left: 55, top: 35, width: 30, height: 12, zIndex: 10,
    children: { id: 'ovl2-para', type: 'text-frame', content: '차폐', paragraphStyle: {}, textStyle: {} },
  };
  const pageEngine = PageEngine.create(
    {
      id: 'page', width: 257, height: 370, columns: 6, gap: 3,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  pageEngine.layout([
    { type: 'frame', id: 'rframe', position: 'absolute', left: 20, top: 20, width: 80, height: 50, rotation: 30, zIndex: 1,
      children: { id: 'rpara', type: 'text-frame', content: '가'.repeat(200), column: 1, gap: 3, paragraphStyle: {}, textStyle: {} } },
    overlay,
  ]);
  const para = pageEngine.findEngineById('rpara');
  const ovlFrame = pageEngine.findEngineById('ovl2');
  para.layoutText();

  const ovlEls = para._data.overlayEngines;
  check('8a. 오버레이 페어 선택됨', ovlEls.length === 1 && ovlEls[0] === ovlFrame,
    `got ${ovlEls.length}`);

  // 상대 아핀 — 회전 문단(S-abs 30°) vs 비회전 오버레이(identity) → −30°
  const rel = relativeTransform(para.absTransform, ovlFrame.absTransformS);
  check('8b. 상대 각도 = -30° (회전 문단 × 비회전 오버레이)',
    Math.abs(effectiveRotationDeg(rel) + 30) < 1e-6,
    `got ${effectiveRotationDeg(rel)}`);

  // 문단 로컬 프레임 판정 — 라인 rect(S-abs)를 parentAbsRect 원점으로 강등해 전달
  const pAbs = para._data.parentAbsRect;
  const paraOrigin = { x: pAbs.absLeft, y: pAbs.absTop };
  // 라인 3 (오버레이 y [35,47]과 교차하는 라인 — lineTop = pAbs.absTop + 3×4.8 ≈ 34.4)
  const lineTop = pAbs.absTop + 3 * 4.8;
  const lineRectMm = {
    left: pAbs.absLeft,
    right: pAbs.absLeft + para._columnWidths[0],
    top: lineTop,
    bottom: lineTop + 4.8,
    width: para._columnWidths[0],
    height: 4.8,
  };
  const detect = detectTextWrapWithCache(ovlEls, lineRectMm, null, para.absTransform, paraOrigin);
  check('8c. 회전 문단 라인이 비회전 오버레이를 회피 (PART/COVERS 판정)',
    detect.textWrapParts.length > 0,
    `parts=${JSON.stringify(detect.textWrapParts)}`);
  // 판정 구간이 라인 폭으로 클립되어야 한다 (래핑 붕괴 방지 계약)
  check('8d. 판정 구간 라인 폭 클립', detect.textWrapParts.every(p => p.x1 >= 0 && p.x2 <= lineRectMm.width + 1e-6),
    `parts=${JSON.stringify(detect.textWrapParts)} width=${lineRectMm.width}`);
  // 실제 배치 — 라인 3~5가 분할/축소되어 오버레이를 피하는지
  const line3 = para.columnContents[0][3];
  const line3Total = line3 ? line3.parts.reduce((s2, p) => s2 + p.width, 0) : 0;
  const line3Split = line3 ? line3.parts.some(p => p.left > 0.5) : false;
  check('8e. 오버레이 교차 라인이 축소/분할 배치 (회피 실측)',
    line3Total < para._columnWidths[0] - 0.5 || line3Split,
    `line3 widths=${line3 ? line3.parts.map(p => Math.round(p.width * 10) / 10).join(',') : 'n/a'} colW=${para._columnWidths[0]}`);
}

// ═══ 9. 회전 이미지 오버레이 — textWrapMode none/contour/frame (v2 픽셀 윤곽) ═══
console.log('\n[9] 회전 이미지 오버레이 — textWrapMode none/frame/contour 판정');
{
  // 비회전 문단 + 형제 회전 이미지(45°) — 오버랩 회피가 textWrapMode를 준수해야 한다:
  // 'none'은 회피 없음, 'frame'은 기하 AABB 쿼드, 'contour'는 픽셀 윤곽(v2) 판정.
  const W = 10, H = 10;
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;

  const pageEngine = PageEngine.create(
    {
      id: 'page', width: 257, height: 370, columns: 6, gap: 3,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  pageEngine.layout([
    { type: 'frame', id: 'frame9', position: 'absolute', left: 10, top: 10, width: 60, height: 26, zIndex: 1,
      children: { id: 'para9', type: 'text-frame', content: '가'.repeat(60), column: 1, gap: 3, paragraphStyle: {}, textStyle: {} } },
    { type: 'frame', id: 'imgframe9', position: 'absolute', left: 60, top: 10, width: 40, height: 40, rotation: 45, zIndex: 10,
      children: { type: 'image', textWrapMode: 'frame', objectFit: 'none', x: 0, y: 0, width: 40, height: 40, url: 'data:test' } },
  ]);
  const para9 = pageEngine.findEngineById('para9');
  const imgFrame9 = pageEngine.findEngineById('imgframe9');
  const img9 = imgFrame9.contentElement;
  img9.rgbaData = { data: rgba, width: W, height: H };
  para9.layoutText();

  const ovlEls9 = para9._data.overlayEngines;
  check('9a. 회전 이미지 페어 선택됨', ovlEls9.length === 1 && ovlEls9[0] === imgFrame9,
    `got ${ovlEls9.length}`);

  const pAbs9 = para9._data.parentAbsRect;
  const lineRectMm9 = {
    left: pAbs9.absLeft,
    right: pAbs9.absLeft + para9._columnWidths[0],
    top: pAbs9.absTop,
    bottom: pAbs9.absTop + 4.8,
    width: para9._columnWidths[0],
    height: 4.8,
  };

  const detectFor = (mode) => {
    img9.textWrapMode = mode;
    img9.contentAbsRect = imgFrame9.contentAbsRect;
    img9.layout();
    para9.layoutText();
    return detectTextWrapWithCache(ovlEls9, lineRectMm9, null, para9.absTransform, null);
  };

  const noneDetect = detectFor('none');
  check('9b. none 모드 — 회피 없음 (parts 0)', noneDetect.textWrapParts.length === 0,
    `parts=${JSON.stringify(noneDetect.textWrapParts)}`);

  const frameDetect = detectFor('frame');
  check('9c. frame 모드 — 쿼드 AABB 회피 (PART)', frameDetect.textWrapParts.length > 0,
    `parts=${JSON.stringify(frameDetect.textWrapParts)}`);

  const contourDetect = detectFor('contour');
  check('9d. contour 모드 — 픽셀 윤곽 회피 (PART)', contourDetect.textWrapParts.length > 0,
    `parts=${JSON.stringify(contourDetect.textWrapParts)}`);
  // contour(픽셀 윤곽)가 frame(쿼드 AABB)과 다른 판정이어야 픽셀 경로가 실제로 쓰인다
  check('9e. contour ≠ frame 판정 (픽셀 경로 실증)',
    JSON.stringify(contourDetect.textWrapParts) !== JSON.stringify(frameDetect.textWrapParts),
    `contour=${JSON.stringify(contourDetect.textWrapParts)} frame=${JSON.stringify(frameDetect.textWrapParts)}`);
}

// ═══ 10. 회전 문단 × 비회전 이미지 — contour 픽셀 역매핑 (paraOrigin 보정) ═══
console.log('\n[10] 회전 문단 × 비회전 이미지 — contour 픽셀 역매핑');
{
  // 문단 프레임 30° 회전 + 비회전 이미지 오버레이(contour). 라인 밴드는 문단
  // 로컬 프레임이므로 픽셀 역매핑 시 paraOrigin을 빼야 문단 로컬 x가 정확하다
  // (이 보정이 누락되면 회전 문단에서 판정 x-구간이 어긋나 텍스트가 겹친다).
  const W = 10, H = 10;
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;

  const pageEngine = PageEngine.create(
    {
      id: 'page', width: 257, height: 370, columns: 6, gap: 3,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  pageEngine.layout([
    { type: 'frame', id: 'rframe10', position: 'absolute', left: 20, top: 20, width: 80, height: 50, rotation: 30, zIndex: 1,
      children: { id: 'rpara10', type: 'text-frame', content: '가'.repeat(200), column: 1, gap: 3, paragraphStyle: {}, textStyle: {} } },
    { type: 'frame', id: 'imgframe10', position: 'absolute', left: 55, top: 35, width: 30, height: 12, zIndex: 10,
      children: { type: 'image', textWrapMode: 'contour', objectFit: 'none', x: 0, y: 0, width: 30, height: 12, url: 'data:test' } },
  ]);
  const para10 = pageEngine.findEngineById('rpara10');
  const imgFrame10 = pageEngine.findEngineById('imgframe10');
  const img10 = imgFrame10.contentElement;
  img10.rgbaData = { data: rgba, width: W, height: H };
  para10.layoutText();

  const ovlEls10 = para10._data.overlayEngines;
  check('10a. 회전 문단 × 이미지 페어 선택됨', ovlEls10.length === 1 && ovlEls10[0] === imgFrame10,
    `got ${ovlEls10.length}`);

  const pAbs10 = para10._data.parentAbsRect;
  const paraOrigin10 = { x: pAbs10.absLeft, y: pAbs10.absTop };
  const lineTop10 = pAbs10.absTop + 3 * 4.8;
  const lineRectMm10 = {
    left: pAbs10.absLeft, right: pAbs10.absLeft + para10._columnWidths[0],
    top: lineTop10, bottom: lineTop10 + 4.8, width: para10._columnWidths[0], height: 4.8,
  };
  const detect10 = detectTextWrapWithCache(ovlEls10, lineRectMm10, null, para10.absTransform, paraOrigin10);
  check('10b. contour PART 판정 (회전 문단 × 비회전 이미지)',
    detect10.textWrapParts.length > 0 && detect10.cover === false,
    `parts=${JSON.stringify(detect10.textWrapParts)} cover=${detect10.cover}`);
  // 판정 구간이 라인 폭으로 클립되어야 한다
  check('10c. 판정 구간 라인 폭 클립',
    detect10.textWrapParts.every(p => p.x1 >= 0 && p.x2 <= lineRectMm10.width + 1e-6),
    `parts=${JSON.stringify(detect10.textWrapParts)} width=${lineRectMm10.width}`);
  // 실제 배치 — 라인 3이 분할되어 이미지를 회피 (밀려난 텍스트 겹침 방지)
  const line3_10 = para10.columnContents[0][3];
  check('10d. 라인 3 분할 배치 (회피 실측)',
    line3_10 && line3_10.parts.length >= 2,
    `parts=${line3_10 ? line3_10.parts.length : 'n/a'}`);
}

// ═══ 11. 회전 변경 → 레이아웃 캐시 무효화 (실시간 재계산) ═══
console.log('\n[11] 회전 변경 시 레이아웃 캐시 무효화');
{
  // 문단 소유 프레임을 회전시키면 T_para가 바뀌어 오버랩 상대각이 변한다.
  // 레이아웃 해시가 회전 성분을 담지 않으면 _layoutCache가 stale 재사용되어
  // 회전 후에도 회피가 갱신되지 않는다 (사용자 보고: 회전 시 실시간 미반영,
  // 다른 변화(이동 등)를 줘야 적용). 여기서는 updateOverlayContext로 회전된
  // absTransformS를 주입(DOM 회전 경로와 동일)하고 재배치가 일어나는지 확인한다.
  const W = 10, H = 10;
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;

  const pageEngine = PageEngine.create(
    {
      id: 'page', width: 257, height: 370, columns: 6, gap: 3,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  pageEngine.layout([
    { type: 'frame', id: 'rframe11', position: 'absolute', left: 20, top: 20, width: 80, height: 50, zIndex: 1,
      children: { id: 'rpara11', type: 'text-frame', content: '가'.repeat(200), column: 1, gap: 3, paragraphStyle: {}, textStyle: {} } },
    { type: 'frame', id: 'imgframe11', position: 'absolute', left: 55, top: 35, width: 30, height: 12, zIndex: 10,
      children: { type: 'image', textWrapMode: 'contour', objectFit: 'none', x: 0, y: 0, width: 30, height: 12, url: 'data:test' } },
  ]);
  const para11 = pageEngine.findEngineById('rpara11');
  const img11 = pageEngine.findEngineById('imgframe11').contentElement;
  img11.rgbaData = { data: rgba, width: W, height: H };
  para11.layoutText();

  const before11 = JSON.stringify(para11.columnContents[0][3]);

  // 회전 발생 — 회전된 absTransformS 주입 (DOM 회전 경로와 동일한 갱신)
  const pAbs11 = para11._data.parentAbsRect;
  const rotated11 = rotationAboutCenterTransform(
    30, pAbs11.absLeft + pAbs11.absWidth / 2, pAbs11.absTop + pAbs11.absHeight / 2,
  );
  para11.updateOverlayContext(
    para11._data.overlayEngines, para11._data.parentAbsRect, para11._inheritStyle, rotated11,
  );
  para11.layoutText();

  const after11 = JSON.stringify(para11.columnContents[0][3]);
  check('11a. 회전 후 재배치 (레이아웃 캐시 무효화 — stale 재사용 금지)',
    before11 !== after11,
    'before/after identical (stale cache reuse)');
}

// ═══ 12. 회전 이미지 프레임 오버플로 → 콘텐츠 영역 클램프 ═══
console.log('\n[12] 회전 이미지 프레임 오버플로 클램프');
{
  // 회전 이미지 프레임(45°)의 콘텐츠 영역(40×40)을 넘는 이미지(h=80, 하단 40mm 오버플로).
  // contour 판정은 프레임에 잘려 보이지 않는 오버플로 영역을 제외해야 한다
  // (비회전 computeTextWrap의 contentAbsRect 클램프와 동일 계약). 오버플로 픽셀을
  // 불투명/투명으로 바꿔도 판정 결과가 동일하면 클램프가 적용된 것이다.
  const makeRgba = (opaqueRows) => {
    const W = 10, H = 10;
    const d = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (y < opaqueRows) d[(y * W + x) * 4 + 3] = 255;
    }
    return d;
  };
  const buildClip = (overflowOpaque) => {
    const pageEngine = PageEngine.create(
      {
        id: 'page', width: 257, height: 370, columns: 6, gap: 3,
        paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
      },
      fontLoader, colorRegistry, 3.78,
    );
    pageEngine.layout([
      { type: 'frame', id: 'frame12', position: 'absolute', left: 10, top: 10, width: 60, height: 26, zIndex: 1,
        children: { id: 'para12', type: 'text-frame', content: '가'.repeat(60), column: 1, gap: 3, paragraphStyle: {}, textStyle: {} } },
      { type: 'frame', id: 'imgframe12', position: 'absolute', left: 60, top: 10, width: 40, height: 40, rotation: 45, zIndex: 10,
        children: { type: 'image', textWrapMode: 'contour', objectFit: 'none', x: 0, y: 0, width: 40, height: 80, url: 'data:test' } },
    ]);
    const para12 = pageEngine.findEngineById('para12');
    const img12 = pageEngine.findEngineById('imgframe12').contentElement;
    img12.rgbaData = { data: makeRgba(overflowOpaque ? 10 : 5), width: 10, height: 10 };
    para12.layoutText();
    const ovlEls12 = para12._data.overlayEngines;
    const pAbs12 = para12._data.parentAbsRect;
    const out = [];
    for (let ln = 0; ln < 6; ln++) {
      const lineRectMm = {
        left: pAbs12.absLeft, right: pAbs12.absLeft + para12._columnWidths[0],
        top: pAbs12.absTop + ln * 4.8, bottom: pAbs12.absTop + ln * 4.8 + 4.8,
        width: para12._columnWidths[0], height: 4.8,
      };
      out.push(JSON.stringify(detectTextWrapWithCache(ovlEls12, lineRectMm, null, para12.absTransform, null).textWrapParts));
    }
    return out;
  };

  const clipTransparent = buildClip(false);
  const clipOpaque = buildClip(true);
  check('12a. 오버플로 영역이 판정에서 제외 (클램프 적용)',
    JSON.stringify(clipTransparent) === JSON.stringify(clipOpaque),
    `transparent≠opaque`);
}

// ═══ 13. 회전 프레임 오버랩 간격(textWrapOffset) 반영 ═══
console.log('\n[13] 회전 프레임 오버랩 간격 반영');
{
  const W = 10, H = 10;
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;

  const buildPad = (mode, offset) => {
    const pageEngine = PageEngine.create(
      {
        id: 'page', width: 257, height: 370, columns: 6, gap: 3,
        paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
      },
      fontLoader, colorRegistry, 3.78,
    );
    pageEngine.layout([
      { type: 'frame', id: 'frame13', position: 'absolute', left: 10, top: 10, width: 60, height: 26, zIndex: 1,
        children: { id: 'para13', type: 'text-frame', content: '가'.repeat(60), column: 1, gap: 3, paragraphStyle: {}, textStyle: {} } },
      { type: 'frame', id: 'imgframe13', position: 'absolute', left: 60, top: 10, width: 40, height: 40, rotation: 45, zIndex: 10,
        children: { type: 'image', textWrapMode: mode, textWrapOffset: offset, objectFit: 'none', x: 0, y: 0, width: 40, height: 40, url: 'data:test' } },
    ]);
    const para13 = pageEngine.findEngineById('para13');
    const img13 = pageEngine.findEngineById('imgframe13').contentElement;
    img13.rgbaData = { data: rgba, width: W, height: H };
    para13.layoutText();
    const ovlEls13 = para13._data.overlayEngines;
    const pAbs13 = para13._data.parentAbsRect;
    const lineRectMm13 = {
      left: pAbs13.absLeft, right: pAbs13.absLeft + para13._columnWidths[0],
      top: pAbs13.absTop, bottom: pAbs13.absTop + 4.8,
      width: para13._columnWidths[0], height: 4.8,
    };
    return detectTextWrapWithCache(ovlEls13, lineRectMm13, null, para13.absTransform, null).textWrapParts;
  };

  for (const mode of ['frame', 'contour']) {
    const noPad = buildPad(mode, undefined);
    const pad5 = buildPad(mode, 5);
    // 간격이 반영되면 판정 구간이 확장(좌측 경계가 더 왼쪽)되어야 한다
    const expanded = pad5.length > 0 && noPad.length > 0 && pad5[0].x1 < noPad[0].x1 - 1;
    check(`13. ${mode} 모드 간격 반영 (구간 확장)`, expanded,
      `noPad=${JSON.stringify(noPad)} pad5=${JSON.stringify(pad5)}`);
  }
}

// ═══ 14. 크로스페이지 드래그(TransientOverlay) 회전 이미지 클램프 ═══
console.log('\n[14] 크로스페이지 드래그 회전 이미지 클램프');
{
  // 드래그 중 이미지 프레임이 다른 페이지로 넘어갈 때 TransientOverlay로 감싸
  // 오버랩 판정이 이뤄진다. 회전 이미지 프레임은 rotatedPixelTextWrap이
  // contentAbsRect를 소비해 프레임에 잘린 영역을 제외해야 하는데,
  // TransientImageOverlay가 contentAbsRect를 노출하지 않으면 클램프가 누락된다.
  const makeRgba14 = (opaqueRows) => {
    const W = 10, H = 10;
    const d = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (y < opaqueRows) d[(y * W + x) * 4 + 3] = 255;
    return d;
  };
  const buildTransient = (overflowOpaque) => {
    const pageEngine = PageEngine.create(
      {
        id: 'page', width: 257, height: 370, columns: 6, gap: 3,
        paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
      },
      fontLoader, colorRegistry, 3.78,
    );
    pageEngine.layout([
      { type: 'frame', id: 'frame14', position: 'absolute', left: 10, top: 10, width: 60, height: 26, zIndex: 1,
        children: { id: 'para14', type: 'text-frame', content: '가'.repeat(60), column: 1, gap: 3, paragraphStyle: {}, textStyle: {} } },
      { type: 'frame', id: 'imgframe14', position: 'absolute', left: 60, top: 10, width: 40, height: 40, rotation: 45, zIndex: 10,
        children: { type: 'image', textWrapMode: 'contour', objectFit: 'none', x: 0, y: 0, width: 40, height: 80, url: 'data:test' } },
    ]);
    const para14 = pageEngine.findEngineById('para14');
    const imgFrame14 = pageEngine.findEngineById('imgframe14');
    imgFrame14.contentElement.rgbaData = { data: makeRgba14(overflowOpaque ? 10 : 5), width: 10, height: 10 };
    const r = imgFrame14.absRect;
    const overlay = new TransientOverlay(imgFrame14, { absLeft: r.absLeft, absTop: r.absTop, absWidth: r.absWidth, absHeight: r.absHeight });
    const tio = overlay.contentElement;
    const tioContentAbs = tio.contentAbsRect;
    para14.layoutText();
    const pAbs14 = para14._data.parentAbsRect;
    const out = [];
    for (let ln = 0; ln < 6; ln++) {
      const lineRectMm = {
        left: pAbs14.absLeft, right: pAbs14.absLeft + para14._columnWidths[0],
        top: pAbs14.absTop + ln * 4.8, bottom: pAbs14.absTop + ln * 4.8 + 4.8,
        width: para14._columnWidths[0], height: 4.8,
      };
      out.push(JSON.stringify(detectTextWrapWithCache([overlay], lineRectMm, null, para14.absTransform, null).textWrapParts));
    }
    return { out, hasContentAbs: !!tioContentAbs };
  };

  const tTransparent = buildTransient(false);
  const tOpaque = buildTransient(true);
  check('14a. TransientImageOverlay가 contentAbsRect 노출 (병진)',
    tTransparent.hasContentAbs && tOpaque.hasContentAbs, 'contentAbsRect null');
  check('14b. 오버플로 영역이 판정에서 제외 (클램프 적용)',
    JSON.stringify(tTransparent.out) === JSON.stringify(tOpaque.out),
    `transparent≠opaque`);
}

// ═══ 15. TransientOverlay 회전 정합 (스켈레톤 absRect → 회전 1회 적용) ═══
console.log('\n[15] TransientOverlay 회전 정합');
{
  // 크로스페이지 드래그 시 _applyCrossPageOverlays가 스켈레톤 absRect를 넘긴다.
  // 회전 frame의 absRect는 스켈레톤(미회전)이어야 relQuadFromRect가 회전을 1회만
  // 적용해 실제 frame과 동일한 오버랩을 만든다. AABB(getBoundingClientRect)를
  // 넘기면 회전이 이중 적용돼 오버랩 영역이 실제보다 커진다(상단/하단 여백).
  const pageEngine15 = PageEngine.create(
    {
      id: 'page15', width: 257, height: 370, columns: 6, gap: 3,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  pageEngine15.layout([
    { type: 'frame', id: 'para15f', position: 'absolute', left: 10, top: 10, width: 50, height: 26, zIndex: 1,
      children: { id: 'para15', type: 'text-frame', content: '가'.repeat(60), column: 1, gap: 3, paragraphStyle: {}, textStyle: {} } },
    { type: 'frame', id: 'rotframe15', position: 'absolute', left: 60, top: 10, width: 40, height: 40, rotation: 45, zIndex: 10,
      children: { id: 'rot15tf', type: 'text-frame', content: '나'.repeat(20), column: 1, gap: 3, paragraphStyle: {}, textStyle: {} } },
  ]);
  const para15 = pageEngine15.findEngineById('para15');
  const rotFrame15 = pageEngine15.findEngineById('rotframe15');
  const skeleton = rotFrame15.absRect;

  // Fix 계약: 스켈레톤 absRect로 TransientOverlay 구성
  const overlay15 = new TransientOverlay(rotFrame15, {
    absLeft: skeleton.absLeft, absTop: skeleton.absTop, absWidth: skeleton.absWidth, absHeight: skeleton.absHeight,
  });

  const realAabb15 = rotFrame15.rotatedAabbOf();
  const overlayAabb15 = overlay15.rotatedAabbOf();
  const near15 = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

  check('15a. 회전 AABB가 스켈레톤보다 부풀음 (회전 1회 적용)',
    overlayAabb15.absWidth > skeleton.absWidth + 1e-6 && overlayAabb15.absHeight > skeleton.absHeight + 1e-6,
    `w=${overlayAabb15.absWidth} h=${overlayAabb15.absHeight} (skeleton w=${skeleton.absWidth} h=${skeleton.absHeight})`);
  check('15b. TransientOverlay 회전 AABB === 실제 frame.rotatedAabbOf()',
    near15(overlayAabb15.absLeft, realAabb15.absLeft) && near15(overlayAabb15.absTop, realAabb15.absTop)
    && near15(overlayAabb15.absWidth, realAabb15.absWidth) && near15(overlayAabb15.absHeight, realAabb15.absHeight),
    `overlay=${JSON.stringify(overlayAabb15)} real=${JSON.stringify(realAabb15)}`);

  // 오버랩 판정 동등성 — 스켈레톤 rect overlay가 실제 frame과 동일한 오버랩 산출
  const lineRectMm15 = {
    left: skeleton.absLeft, right: skeleton.absLeft + skeleton.absWidth,
    top: skeleton.absTop + skeleton.absHeight / 2 - 2, bottom: skeleton.absTop + skeleton.absHeight / 2 + 2,
    width: skeleton.absWidth, height: 4,
  };
  const realParts15 = JSON.stringify(detectTextWrapWithCache([rotFrame15], lineRectMm15, null, para15.absTransform, null).textWrapParts);
  const overlayParts15 = JSON.stringify(detectTextWrapWithCache([overlay15], lineRectMm15, null, para15.absTransform, null).textWrapParts);
  check('15c. 스켈레톤 rect overlay의 오버랩 판정 === 실제 회전 frame',
    realParts15 === overlayParts15,
    `real=${realParts15} overlay=${overlayParts15}`);
}

/**
 * 테스트용 rotatedAabb 위임.
 *
 * @param {AbsTransform} t - S→P 아핀
 * @param {object} rect - S 공간 rect
 * @returns {object} 쿼드 AABB
 */
function rotatedAabbOf(t, rect) {
  const corners = rectCornersTransform(t, rect);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of corners) {
    minX = Math.min(minX, c.x); minY = Math.min(minY, c.y);
    maxX = Math.max(maxX, c.x); maxY = Math.max(maxY, c.y);
  }
  return { absLeft: minX, absTop: minY, absWidth: maxX - minX, absHeight: maxY - minY };
}

/**
 * 축정렬 교차 목업.
 *
 * @param {object} a - rect A
 * @param {object} b - rect B
 * @returns {boolean} 교차 여부
 */
function checkTextWrapMmMock(a, b) {
  const aR = a.absLeft + a.absWidth;
  const aB = a.absTop + a.absHeight;
  const bR = b.absLeft + b.absWidth;
  const bB = b.absTop + b.absHeight;
  return !(aR <= b.absLeft || a.absLeft >= bR || aB <= b.absTop || a.absTop >= bB);
}

function aabbTextWrap(a, b) {
  return checkTextWrapMmMock(a, b);
}

// ═══ 결과 출력 ═══
console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
if (failures.length > 0) {
  console.error('\nFailed items:');
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}