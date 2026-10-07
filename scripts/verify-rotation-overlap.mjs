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