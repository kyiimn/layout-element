/**
 * 걸침 기하 서비스 검증 (CROSS_PAGE_FRAME.md §5, G-1/G-2의 mm 부분).
 *
 * 행 테이블·면 판정·4경로 인코더·해석기 복합 단을 순수 mm로 단언한다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-geometry.mjs
 * ```
 */
import {
  buildRowTable,
  rowPagesOf,
  pageAtRowX,
  normalizeRect,
  encodeSpanInsert,
  encodeSpanResizeRight,
  encodeSpanResizeLeft,
  encodeSpanDrop,
  encodeSpanFromProperty,
  clampRectToRow,
} from '../src/engine/cross-page-geometry.ts';
import { resolveCrossPage, resolveRotatedCrossPage } from '../src/engine/cross-page-span.ts';
import { GridCalculatorEngine } from '../src/engine/grid-calculator-engine.ts';

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures.push(name);
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
function near(a, b, tol = 1e-6) {
  return Math.abs(a - b) <= tol;
}

const docMeta = {
  width: 190,
  height: 260,
  spread: 2,
  pageStart: 'left',
  paragraphStyle: { lineGap: 1.2 },
  textStyle: { fontSize: 4 },
};

function page(pageNumber, columns = 6, gap = 3, padding = 10) {
  return {
    pageNumber,
    width: 190,
    height: 260,
    columns,
    gap,
    paddingTop: padding,
    paddingRight: padding,
    paddingBottom: padding,
    paddingLeft: padding,
    paragraphStyle: {},
    textStyle: {},
    children: [],
  };
}

const pages = [page(1), page(2), page(3), page(4)];
const table = buildRowTable(docMeta, pages);

console.log('1. 행 테이블 (pageStart left, spread 2)');
{
  const e1 = table.get(1);
  const e2 = table.get(2);
  const e3 = table.get(3);
  const e4 = table.get(4);
  check('p1 row/pos', e1.row === 0 && e1.pos === 0);
  check('p2 row/pos', e2.row === 0 && e2.pos === 1);
  check('p3 row/pos', e3.row === 1 && e3.pos === 0);
  check('p4 row/pos', e4.row === 1 && e4.pos === 1);
  check('p2 left = p1 pitch', near(e2.leftMm, 190), `left=${e2.leftMm}`);
  check('p4 left = p3 pitch', near(e4.leftMm, 190), `left=${e4.leftMm}`);
  check('rowPagesOf(p1).length', rowPagesOf(table, 1).length === 2);
  check('pageAtRowX boundary → left page (1면 소속)', pageAtRowX(rowPagesOf(table, 1), 190)?.pageNumber === 1, 'closed interval prefers leftmost match');
}

console.log('2. pageStart right (0행 빈 슬롯)');
{
  const t = buildRowTable({ ...docMeta, pageStart: 'right' }, pages.slice(0, 3));
  const e1 = t.get(1);
  const e3 = t.get(3);
  check('p1 pos = 1 (우측 슬롯)', e1.pos === 1 && e1.row === 0, `pos=${e1.pos} left=${e1.leftMm}`);
  check('p1 left = 190 (빈 슬롯 오프셋)', near(e1.leftMm, 190), `left=${e1.leftMm}`);
  check('p3 row = 1', e3.row === 1, `row=${e3.row}`);
}

console.log('3. 가상 페이지 번호 부여');
{
  const t = buildRowTable(docMeta, [
    { ...page(undefined), pageNumber: undefined },
    { ...page(undefined), pageNumber: undefined },
  ]);
  const numbers = [...t.keys()].sort((a, b) => a - b);
  check('미지정 번호 → 1,2', numbers.length === 2 && numbers[0] === 1 && numbers[1] === 2, `numbers=${numbers}`);
}

console.log('4. 정규화 · 행 클램프');
{
  const r = normalizeRect({ left: 100, top: 50, width: -40, height: -20 });
  check('음수 폭 정규화', r.left === 60 && r.width === 40 && r.top === 30 && r.height === 20);
  const row = rowPagesOf(table, 1);
  const clamped = clampRectToRow(row, { left: -50, top: -10, width: 500, height: 999 });
  check('행 좌우 클램프', near(clamped.left, 0) && near(clamped.width, 380), `left=${clamped.left} w=${clamped.width}`);
}

console.log('5. insert 인코더 (static)');
{
  const row = rowPagesOf(table, 1);
  const template = { type: 'frame', left: 0, top: 0, width: 1, height: 1 };
  const placement = encodeSpanInsert(row, { left: 100, top: 20, width: 140, height: 30 }, 'static', template);
  check('스팬 판정됨', placement !== null);
  if (placement) {
    const fd = placement.frameData;
    check('소유 면 = 1면', placement.ownerPageNumber === 1);
    check('descriptor = next/1', fd.crossPage?.direction === 'next' && fd.crossPage?.destCount === 1, JSON.stringify(fd.crossPage));
    check('descriptor.destWidth 산출', fd.crossPage?.destWidth === 2, `destWidth=${fd.crossPage?.destWidth}`);
    check('static left = 컬럼 3', fd.left === 3, `left=${fd.left}`);
    check('static width = 풀폭 (6-3)', fd.width === 3, `width=${fd.width}`);
    check('zIndex >= 1', (fd.zIndex ?? 0) >= 1);
    check('height = 라인 수', fd.height >= 1, `height=${fd.height}`);
  }
  const single = encodeSpanInsert(row, { left: 20, top: 20, width: 80, height: 30 }, 'static', template);
  check('1면 내 드래그 → null', single === null);
}

console.log('6. insert 인코더 (absolute)');
{
  const row = rowPagesOf(table, 1);
  const template = { type: 'frame', left: 0, top: 0, width: 1, height: 1, paddingLeft: 4, paddingTop: 2 };
  const placement = encodeSpanInsert(row, { left: 100, top: 20, width: 150, height: 40 }, 'absolute', template);
  check('절대 스팬 판정', placement !== null);
  if (placement) {
    const fd = placement.frameData;
    check('left = localLeft - framePaddingLeft', near(fd.left, 96), `left=${fd.left}`);
    check('width = 스팬 폭 (right - left)', near(fd.width, 150), `width=${fd.width}`);
    check('destWidthMm 산출', (fd.crossPage?.destWidthMm ?? 0) > 1, `destWidthMm=${fd.crossPage?.destWidthMm}`);
  }
}

console.log('7. 우측 리사이즈 인코더');
{
  const row = rowPagesOf(table, 1);
  const spanFrame = {
    type: 'frame', left: 3, top: 2, width: 3, height: 10, zIndex: 3,
    crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
  };
  const grow = encodeSpanResizeRight(row, 1, spanFrame, 250);
  check('타 면으로 확장 → descriptor 유지', grow.frameData.crossPage?.destCount === 1);
  check('static 폭 풀폭 유지', grow.frameData.width === 3, `width=${grow.frameData.width}`);
  const shrink = encodeSpanResizeRight(row, 1, spanFrame, 120);
  check('소유 면 내 축소 → descriptor 소거', !('crossPage' in shrink.frameData));
  check('축소 폭 재인코딩', shrink.frameData.width >= 1, `width=${shrink.frameData.width}`);
}

console.log('8. 좌측 리사이즈 인코더 (소유 면 변경)');
{
  const row = rowPagesOf(table, 1);
  const spanFrame = {
    type: 'frame', left: 3, top: 2, width: 3, height: 10, zIndex: 3,
    crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
  };
  const leftDrag = encodeSpanResizeLeft(row, 1, spanFrame, 100);
  check('좌단이 같은 면 → 소유 불변', leftDrag.ownerPageNumber === 1);
  check('left 재스냅 (컬럼 3)', leftDrag.frameData.left === 3, `left=${leftDrag.frameData.left}`);
  const other = encodeSpanResizeLeft(row, 1, spanFrame, -30);
  check('좌단이 이전 면 → 클램프(1면 유지)', other.ownerPageNumber === 1);
}

console.log('9. 드롭 인코더');
{
  const row = rowPagesOf(table, 1);
  const frame = { type: 'frame', left: 2, top: 2, width: 2, height: 6 };
  const crossing = encodeSpanDrop(row, frame, { left: 120, top: 20, width: 120, height: 40 });
  check('2면 교차 → 스팬 배치', crossing !== null && crossing.frameData.crossPage?.destCount === 1);
  const inside = encodeSpanDrop(row, frame, { left: 20, top: 20, width: 120, height: 40 });
  check('1면 포함 → null (일반 배치)', inside === null);
  const barely = encodeSpanDrop(row, frame, { left: 185, top: 20, width: 4, height: 40 });
  check('경계 1mm 이하 교차 → null', barely === null);
}

console.log('10. 속성 UI 인코더');
{
  const frame = { type: 'frame', left: 1, top: 2, width: 5, height: 6 };
  const on = encodeSpanFromProperty(frame, 2, 3);
  check('0→N descriptor 생성', on.crossPage?.destCount === 2 && on.crossPage?.destWidth === 3);
  check('zIndex>=1 강제', (on.zIndex ?? 0) >= 1);
  const off = encodeSpanFromProperty(on, 0);
  check('N→0 descriptor 소거', !('crossPage' in off));
  const abs = encodeSpanFromProperty({ ...frame, position: 'absolute' }, 1, undefined, 55);
  check('absolute는 destWidthMm 필드', abs.crossPage?.destWidthMm === 55 && abs.crossPage?.destWidth === undefined);
}

console.log('11. 해석기 — static 복합 단 · I-2');
{
  const row = rowPagesOf(table, 1);
  const fd = {
    type: 'frame', left: 3, top: 2, width: 3, height: 10,
    crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
  };
  const res = resolveCrossPage(docMeta, pages, 0, fd);
  check('해석됨', res !== null);
  if (res) {
    check('pageNumbers = [1,2]', JSON.stringify(res.pageNumbers) === '[1,2]', JSON.stringify(res.pageNumbers));
    check('offsets = [0,190]', res.offsets.length === 2 && near(res.offsets[0], 0) && near(res.offsets[1], 190));
    check('spanWidth == renderRect.width', near(res.spanWidthMm, res.renderRect.width));
    const gc = row[0].gridCalculator;
    const expectedStart = gc.columnCoords[3].x1;
    check('renderRect.left = 컬럼 3 x1', near(res.renderRect.left, expectedStart), `left=${res.renderRect.left} expect=${expectedStart}`);
    const widths = res.composite.widths;
    const gaps = res.composite.gaps;
    check('복합 단 길이 (3+2=5)', widths.length === 5, `n=${widths.length}`);
    check('gap 길이 = widths-1', gaps.length === widths.length - 1);
    const sumW = widths.reduce((a, b) => a + b, 0);
    const sumG = gaps.reduce((a, b) => a + b, 0);
    check('Σwidths + Σgaps == spanWidth', near(sumW + sumG, res.spanWidthMm), `${(sumW + sumG).toFixed(4)} vs ${res.spanWidthMm.toFixed(4)}`);
    check('폴드 거터 = padR+gap+padL = 20', near(gaps[gaps.length - 2], 20) || gaps.some(g => near(g, 20)), `gaps=${gaps.map(g => g.toFixed(2))}`);
  }
}

console.log('12. 해석기 — 프레임 패딩 I-1/I-2 (GC in-place 차감)');
{
  const fd = {
    type: 'frame', left: 2, top: 0, width: 4, height: 8,
    paddingLeft: 4, paddingRight: 6,
    crossPage: { direction: 'next', destCount: 1, destWidth: 3 },
  };
  const res = resolveCrossPage(docMeta, pages, 0, fd);
  check('해석됨', res !== null);
  if (res) {
    const sumW = res.composite.widths.reduce((a, b) => a + b, 0);
    const sumG = res.composite.gaps.reduce((a, b) => a + b, 0);
    check('원시 단 합(패딩 차감 전) == spanWidth', near(sumW + sumG, res.spanWidthMm), `${(sumW + sumG).toFixed(4)} vs ${res.spanWidthMm.toFixed(4)}`);
    const gc = GridCalculatorEngine.create({
      width: res.spanWidthMm,
      height: res.renderRect.height,
      paddingLeft: 4,
      paddingRight: 6,
      columns: res.composite.widths,
      gap: res.composite.gaps,
      paragraphStyle: {},
      textStyle: {},
      isFrame: true,
    });
    const colSum = gc.columnWidth.reduce((a, b) => a + b, 0);
    const gapSum = gc.gaps.reduce((a, b) => a + b, 0);
    check('I-2: Σ columnWidths + Σ gaps == contentAbs.width', near(colSum + gapSum, res.spanWidthMm - 10), `${(colSum + gapSum).toFixed(4)} vs ${(res.spanWidthMm - 10).toFixed(4)}`);
    check('I-1: editableWidth == contentAbs.width', near(gc.editableWidth, res.spanWidthMm - 10), `${gc.editableWidth.toFixed(4)}`);
  }
}

console.log('13. 해석기 — 소거 규칙');
{
  const base = { type: 'frame', left: 0, top: 0, width: 6, height: 5 };
  const noDescriptor = resolveCrossPage(docMeta, pages, 0, base);
  check('descriptor 없음 → null', noDescriptor === null);
  const d4 = resolveCrossPage(docMeta, pages, 0, { ...base, left: 9, width: 2, crossPage: { direction: 'next', destCount: 1, destWidth: 1 } });
  check('D4 left 범위 초과 → null', d4 === null);
  const d1 = resolveCrossPage(docMeta, pages, 0, { ...base, left: 0, width: 6, crossPage: { direction: 'next', destCount: 5, destWidth: 1 } });
  check('D1 행 초과 → null', d1 === null);
  const d5 = resolveCrossPage(docMeta, pages, 0, { ...base, left: 0, width: 6, crossPage: { direction: 'next', destCount: 1, destWidth: 1 } }, false);
  check('D5 중첩 프레임 → null', d5 === null);
  const d3 = resolveCrossPage(docMeta, pages, 0, { ...base, left: 0, width: 6, rotation: 10, crossPage: { direction: 'next', destCount: 1, destWidth: 1 } });
  check('D3 회전 + descriptor → null', d3 === null);
}

console.log('14. 해석기 — absolute');
{
  const fd = {
    type: 'frame', position: 'absolute', left: 100, top: 20, width: 300, height: 40,
    crossPage: { direction: 'next', destCount: 1, destWidthMm: 60 },
  };
  const res = resolveCrossPage(docMeta, pages, 0, fd);
  check('해석됨', res !== null);
  if (res) {
    check('left = paddingLeft + left', near(res.renderRect.left, 100));
    check('top = paddingTop + top', near(res.renderRect.top, 20));
    check('height = 선언값', near(res.renderRect.height, 40));
    check('spanWidth 산출', res.spanWidthMm > 0, `width=${res.spanWidthMm.toFixed(3)}`);
    const sumW = res.composite.widths.reduce((a, b) => a + b, 0);
    const sumG = res.composite.gaps.reduce((a, b) => a + b, 0);
    check('복합 단 합 == spanWidth', near(sumW + sumG, res.spanWidthMm), `${(sumW + sumG).toFixed(3)} vs ${res.spanWidthMm.toFixed(3)}`);
  }
}

console.log('15. 회전 쿼드 자동 걸침 (SAT)');
{
  const pages2 = [page(1, 4, 4, 10), page(2, 4, 4, 10)];
  const fd = { type: 'frame', position: 'absolute', left: 15, top: 40, width: 140, height: 200, rotation: 35 };
  const res = resolveRotatedCrossPage(docMeta, pages2, 0, fd);
  check('2면 교차 감지', res !== null);
  if (res) {
    check('pageNumbers = [1,2]', JSON.stringify(res.pageNumbers) === '[1,2]', JSON.stringify(res.pageNumbers));
    check('rotated 플래그', res.rotated === true);
    check('폭 오버라이드 없음', near(res.spanWidthMm, 140), `w=${res.spanWidthMm}`);
    check('composite 없음 (프레임 로컬 단)', res.composite === undefined);
  }
  const noHit = resolveRotatedCrossPage(docMeta, pages2, 0, { type: 'frame', position: 'absolute', left: 10, top: 10, width: 40, height: 40, rotation: 5 });
  check('1면 내 회전 → null', noHit === null);
}

console.log('');
if (failures.length > 0) {
  console.log(`FAILURES: ${failures.join(', ')}`);
  console.log(`=== Results: ${passed} passed, ${failures.length} failed ===`);
  process.exit(1);
}
console.log(`=== Results: ${passed} passed, 0 failed ===`);
