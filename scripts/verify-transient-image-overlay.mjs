/**
 * 크로스페이지 드래그 중 이미지(contour) 임시 오버레이 병진 정합성 검증 (Node).
 *
 * `TransientImageOverlay`는 드래그 중인 이미지 frame의 `displayRect`(원 페이지
 * 좌표)를 대상 페이지 좌표로 병진(translate)하고, `computeTextWrap`은 문단
 * 라인 rect(대상 페이지 좌표)를 원 페이지 좌표로 역병진해 소스 `ImageEngine`에
 * 위임한다. 오버랩 판정 결과(라인 기준 부분 x 오프셋)는 공통 병진에 불변이므로,
 * 두 경로가 byte-identical한 부분을 산출해야 한다.
 *
 * 실행: npx tsx scripts/verify-transient-image-overlay.mjs
 *
 * @file scripts/verify-transient-image-overlay.mjs
 */
import { ImageEngine, TransientImageOverlay } from '../src/engine/index.ts';

let passCount = 0;
let failCount = 0;
const failures = [];
/**
 * 검증 항목을 기록한다.
 *
 * @param {string} name - 항목명
 * @param {boolean} ok - 통과 여부
 * @param {string} detail - 부가 정보
 */
function check(name, ok, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) passCount++;
  else { failCount++; failures.push(name); }
}

// ── 픽스처: 불투명 단색 직사각형 이미지 (contour 픽셀 판정) ──────
const W = 10, H = 10;
const rgba = new Uint8Array(W * H * 4);
for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;

const img = ImageEngine.create({
  url: 'data:test', dpi: 72, textWrapMode: 'contour', objectFit: 'none',
  x: 5, y: 5, width: 40, height: 20, originalWidth: 40, originalHeight: 20,
});
img.contentAbsRect = { absLeft: 100, absTop: 200, absWidth: 50, absHeight: 30 };
img.rgbaData = { data: rgba, width: W, height: H };

const DX = 400, DY = 300;
const view = new TransientImageOverlay(img, DX, DY);

// 1. displayRect 병진
const src = img.displayRect;
const vd = view.displayRect;
check('displayRect 병진 (원 → 대상 페이지 좌표)',
  vd.absLeft === src.absLeft + DX && vd.absTop === src.absTop + DY
    && vd.absWidth === src.absWidth && vd.absHeight === src.absHeight,
  `src=${JSON.stringify(src)} view=${JSON.stringify(vd)}`);

// 2. computeTextWrap 병진 불변 — 대상 좌표 라인 vs 원 좌표 라인 결과 byte-identical
const lineTarget = { left: 500, right: 560, top: 500, bottom: 530, width: 60, height: 30 };
const rView = view.computeTextWrap(lineTarget);
const lineSource = {
  ...lineTarget,
  left: lineTarget.left - DX, right: lineTarget.right - DX,
  top: lineTarget.top - DY, bottom: lineTarget.bottom - DY,
};
const rSource = img.computeTextWrap(lineSource);
check('computeTextWrap 병진 불변 (부분 x 오프셋 동일)',
  rView.direction === rSource.direction && JSON.stringify(rView.parts) === JSON.stringify(rSource.parts),
  `view=${JSON.stringify(rView)} source=${JSON.stringify(rSource)}`);
check('비-공허 판정 (PART/COVERS — 실제 겹침)', rView.direction !== 'NONE', `direction=${rView.direction}`);

// 3. 겹치지 않는 라인은 NONE (병진해도 회피 없음)
const lineFar = { left: 700, right: 760, top: 700, bottom: 730, width: 60, height: 30 };
check('비교차 라인은 NONE', view.computeTextWrap(lineFar).direction === 'NONE',
  `direction=${view.computeTextWrap(lineFar).direction}`);

console.log(`\n=== Results: ${passCount} passed, ${failCount} failed ===`);
if (failCount > 0) {
  console.log('Failures:');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
