/**
 * 걸침 기하 서비스 검증 (ENGINE.md § 14.3, G-1/G-2의 mm 부분, rev 7 연속 공간).
 *
 * 행 테이블·면 판정·4경로 인코더·해석기를 순수 mm로 단언한다. 스팬 콘텐츠
 * 그리드는 **연속 균등 단**(거터 무주입)이며, 이동 시 내부 그리드가 강체성을
 * 유지하는지(쏠림·거터 구멍 회귀 방지)까지 단언한다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-geometry.mjs
 * ```
 */
import {
  buildRowTable,
  buildRowGutters,
  rowPagesOf,
  pageAtRowX,
  normalizeRect,
  viewXToPhysicalX,
  physicalXToViewX,
  pageViewLeftMm,
  encodeSpanInsert,
  encodeSpanResizeRight,
  encodeSpanResizeLeft,
  encodeSpanDrop,
  encodeSpanCollapse,
  encodeSpanFromProperty,
  clampRectToRow,
  clampSpanMoveToRow,
} from '../src/engine/cross-page-geometry.ts';
import { pairGutterMm } from '../src/engine/bleed.ts';
import { resolveCrossPage } from '../src/engine/cross-page-span.ts';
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
  slotMode: 'positional',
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

console.log('1. 행 테이블 (slotMode positional, spread 2)');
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

console.log('2. slotMode page-number 홀짝 (0행 빈 슬롯)');
{
  const { slotMode: _slotMode, ...parityMeta } = docMeta;
  const t = buildRowTable(parityMeta, pages.slice(0, 3));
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

  // 걸침(move) 클램프 — 크기 보존(강체 이동). 콘텐츠 영역(패딩 제외) 경계 기준.
  const smR = clampSpanMoveToRow(row, { left: 250, top: 50, width: 200, height: 40 });
  check('걸침 move 좌단 클램프 (left → maxX − width, 콘텐츠 경계)', near(smR.left, 170) && near(smR.width, 200), `left=${smR.left} w=${smR.width}`);
  const smL = clampSpanMoveToRow(row, { left: -30, top: 50, width: 200, height: 40 });
  check('걸침 move 우단 클램프 (left → minX = paddingLeft)', near(smL.left, 10) && near(smL.width, 200), `left=${smL.left} w=${smL.width}`);
  const smB = clampSpanMoveToRow(row, { left: 100, top: 300, width: 200, height: 40 });
  check('걸침 move 하단 클램프 (top → maxY − height, 아래 여백 반영)', near(smB.top, 210) && near(smB.height, 40), `top=${smB.top} h=${smB.height}`);
  const smT = clampSpanMoveToRow(row, { left: 100, top: 0, width: 200, height: 40 });
  check('걸침 move 상단 클램프 (top → paddingTop)', near(smT.top, 10), `top=${smT.top}`);
  const smIn = clampSpanMoveToRow(row, { left: 100, top: 50, width: 200, height: 40 });
  check('행 내부는 위치·크기 보존', near(smIn.left, 100) && near(smIn.top, 50) && near(smIn.width, 200) && near(smIn.height, 40), `left=${smIn.left} top=${smIn.top} w=${smIn.width} h=${smIn.height}`);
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
    check('zIndex 보존 (강제 없음)', (fd.zIndex ?? 0) === 0, `zIndex=${fd.zIndex}`);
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

console.log('8b. 좌측 리사이즈 — 비걸침 → 걸침 전환 (우측 끝점 보존)');
{
  const row = rowPagesOf(table, 1); // [1면, 2면]
  // 비걸침 프레임(오른편 2면): left=2, width=3 → 단 2,3,4 점유, 우측 끝 = 단 4 x2
  const nonSpan = { type: 'frame', left: 2, top: 2, width: 3, height: 10, zIndex: 3 };
  // 좌측 핸들을 1면(행-로컬 x=100)으로 끎 → 소유 면 2 → 1 전환 + 걸침 생성
  const p = encodeSpanResizeLeft(row, 2, nonSpan, 100);
  check('소유 면 2 → 1 전환', p.ownerPageNumber === 1, `owner=${p.ownerPageNumber}`);
  check('걸침 descriptor 생성 (destCount=1)', p.frameData.crossPage?.destCount === 1, JSON.stringify(p.frameData.crossPage));
  check('우측 끝점 보존 — destWidth = 2+3 = 5', p.frameData.crossPage?.destWidth === 5, `destWidth=${p.frameData.crossPage?.destWidth}`);
  const ownerGc = row[1].gridCalculator; // 2면(구 소유) 그리드
  const originalRightRowMm = row[1].leftMm + ownerGc.columnCoords[4].x2;
  const res = resolveCrossPage(docMeta, pages, p.ownerPageIndex, p.frameData);
  const resolvedRightRowMm = res ? row[0].leftMm + res.renderRect.left + res.renderRect.width : NaN;
  check('렌더 우측 끝 == 원본 우측 끝 (mm)', res !== null && near(resolvedRightRowMm, originalRightRowMm, 0.01),
    `${resolvedRightRowMm.toFixed(2)} vs ${originalRightRowMm.toFixed(2)}`);
  // absolute 변형 — 우측 끝점(paddingLeft+left+width)을 끝 면 content 좌측 기준 mm로 보존
  const nonSpanAbs = { type: 'frame', position: 'absolute', left: 30, top: 20, width: 50, height: 40, paddingLeft: 4, zIndex: 3 };
  const pa = encodeSpanResizeLeft(row, 2, nonSpanAbs, 100);
  check('absolute 소유 면 2 → 1 전환', pa.ownerPageNumber === 1, `owner=${pa.ownerPageNumber}`);
  check('absolute destWidthMm = 4+30+50-10 = 74', near(pa.frameData.crossPage?.destWidthMm ?? 0, 74, 0.01),
    `destWidthMm=${pa.frameData.crossPage?.destWidthMm}`);
  const absOriginalRightRowMm = row[1].leftMm + 4 + 30 + 50;
  const resA = resolveCrossPage(docMeta, pages, pa.ownerPageIndex, pa.frameData);
  const absResolvedRightRowMm = resA ? row[0].leftMm + resA.renderRect.left + resA.renderRect.width : NaN;
  check('absolute 렌더 우측 끝 == 원본 우측 끝 (mm)', resA !== null && near(absResolvedRightRowMm, absOriginalRightRowMm, 0.01),
    `${absResolvedRightRowMm.toFixed(2)} vs ${absOriginalRightRowMm.toFixed(2)}`);
}

console.log('9. 드롭 인코더 — 단수 보존 (B-25)');
{
  const row = rowPagesOf(table, 1);
  const frame = { type: 'frame', left: 2, top: 2, width: 2, height: 6 };
  // 드롭 셀 col5 — 소유 잔여 1단 < 총단수 2 → 1+1 스팬
  const crossing = encodeSpanDrop(row, 1, frame, { left: 160, top: 20, width: 120, height: 40 });
  check('잔여 단수 부족 → 스팬 배치 (1+1)', crossing !== null && crossing.frameData.crossPage?.destCount === 1 && crossing.frameData.crossPage?.destWidth === 1 && crossing.frameData.left === 5,
    `left=${crossing?.frameData.left} dest=${JSON.stringify(crossing?.frameData.crossPage)}`);
  // 드롭 셀 col3 — 잔여 3단 ≥ 총단수 2 → 한 면 안 (상자가 면 경계를 넘어도 단수는 총단수)
  const inside = encodeSpanDrop(row, 1, frame, { left: 120, top: 20, width: 120, height: 40 });
  check('잔여 단수 충분 → null (일반 배치 — 상자 폭 무시)', inside === null);
  // 드롭 셀 col4 — 잔여 2단 = 총단수 2 → 경계(정확히 맞음) → 한 면 안
  const fits = encodeSpanDrop(row, 1, frame, { left: 130, top: 20, width: 120, height: 40 });
  check('잔여 = 총단수(정확히 맞음) → null', fits === null);
}

console.log('9b. 드롭 인코더 — 단수 불변 이동 (B-19/B-25)');
{
  const row = rowPagesOf(table, 1);
  // 총단수 = 소유 잔여 3 + dest 2 = 5 — 드롭 상자 폭(158.17mm)과 무관하게 5단이 이전된다
  const spanFrame = {
    type: 'frame', left: 3, top: 2, width: 3, height: 10, zIndex: 3,
    crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
  };
  // 아단(+20mm) 이동 — 드롭 셀은 여전히 col3 → 3+2 동일 분할
  const sub = encodeSpanDrop(row, 1, spanFrame, { left: 116.5, top: 30, width: 158.17, height: 40 });
  check('아단 이동 → 총단수 분할 불변 (렌더 폭 재유입 시 3으로 성장하던 결함)',
    sub !== null && sub.frameData.crossPage?.destWidth === 2 && sub.frameData.left === 3,
    `left=${sub?.frameData.left} destWidth=${sub?.frameData.crossPage?.destWidth}`);
  // 1단 pitch 평행이동 — left+1 → 소유 잔여 2, 잔여 3단이 다음 면으로 (left,destWidth) 동반 시프트
  const pitch = 125.33333333333333 - 96.5;
  const byCol = encodeSpanDrop(row, 1, spanFrame, { left: 96.5 + pitch, top: 30, width: 158.17, height: 40 });
  check('1단 평행이동 → (left,destWidth) 동반 시프트',
    byCol !== null && byCol.frameData.left === 4 && byCol.frameData.crossPage?.destWidth === 3,
    `left=${byCol?.frameData.left} destWidth=${byCol?.frameData?.crossPage?.destWidth}`);
  const baseRes = resolveCrossPage(docMeta, pages, 0, spanFrame);
  const movedRes = byCol ? resolveCrossPage(docMeta, pages, byCol.ownerPageIndex, byCol.frameData) : null;
  check('1단 평행이동 → 렌더 폭 동일 (강체)',
    baseRes !== null && movedRes !== null && near(baseRes.renderRect.width, movedRes.renderRect.width, 0.01),
    `${baseRes?.renderRect.width.toFixed(2)} vs ${movedRes?.renderRect.width.toFixed(2)}`);
  // 총단수 5가 소유 잔여에 들어맞는 드롭 셀(col0-col1) → 한 면 안 (명시적 전환 경계)
  const converge = encodeSpanDrop(row, 1, spanFrame, { left: 20, top: 30, width: 60, height: 40 });
  check('수렴 가능 셀 드롭 → null (호출자 collapse 경로)', converge === null);
  // 드롭 셀 col2 — 잔여 4단 < 총단수 5 → 여전히 스팬 (상자 폭 60mm여도)
  const mustSpan = encodeSpanDrop(row, 1, spanFrame, { left: 70, top: 30, width: 60, height: 40 });
  check('잔여 부족 셀 → 상자 폭과 무관하게 스팬', mustSpan !== null && mustSpan.frameData.crossPage?.destWidth === 1,
    `left=${mustSpan?.frameData.left} dest=${JSON.stringify(mustSpan?.frameData.crossPage)}`);
}

console.log('9c. 수렴 드롭 인코더 — 총단수 보존 (B-19/B-25)');
{
  const row = rowPagesOf(table, 1);
  const spanFrame = {
    type: 'frame', left: 3, top: 2, width: 3, height: 10, zIndex: 3,
    crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
  };
  // 총단수 5, 드롭 셀 col3 → 잔여 3단 클램프 (수용량 초과)
  const clamp = encodeSpanCollapse(row, 1, spanFrame, { left: 100, top: 20, width: 60, height: 40 });
  check('수렴 → 총단수(5)가 잔여(3) 초과 → 클램프 3단',
    clamp !== null && !('crossPage' in clamp.frameData) && clamp.frameData.left === 3 && clamp.frameData.width === 3,
    `left=${clamp?.frameData.left} width=${clamp?.frameData.width}`);
  // 드롭 셀 col0 → 잔여 6단 ≥ 총단수 5 → 총단수 그대로
  const full = encodeSpanCollapse(row, 1, spanFrame, { left: 15, top: 20, width: 260, height: 40 });
  check('수렴 → 잔여 충분 시 총단수 그대로 (5단)',
    full !== null && !('crossPage' in full.frameData) && full.frameData.left === 0 && full.frameData.width === 5,
    `left=${full?.frameData.left} width=${full?.frameData.width}`);
  const absCollapse = encodeSpanCollapse(row, 1, { ...spanFrame, position: 'absolute' }, { left: 100, top: 20, width: 60, height: 40 });
  check('absolute 수렴 → mm 크기 보존',
    absCollapse !== null && absCollapse.frameData.width === 60 && absCollapse.frameData.height === 40 && !('crossPage' in absCollapse.frameData),
    `w=${absCollapse?.frameData.width} h=${absCollapse?.frameData.height}`);
}

console.log('10. 속성 UI 인코더');
{
  const frame = { type: 'frame', left: 1, top: 2, width: 5, height: 6 };
  const on = encodeSpanFromProperty(frame, 2, 3);
  check('0→N descriptor 생성', on.crossPage?.destCount === 2 && on.crossPage?.destWidth === 3);
  check('zIndex 보존 (강제 없음)', (on.zIndex ?? 0) === 0, `zIndex=${on.zIndex}`);
  const off = encodeSpanFromProperty(on, 0);
  check('N→0 descriptor 소거', !('crossPage' in off));
  const abs = encodeSpanFromProperty({ ...frame, position: 'absolute' }, 1, undefined, 55);
  check('absolute는 destWidthMm 필드', abs.crossPage?.destWidthMm === 55 && abs.crossPage?.destWidth === undefined);
}

console.log('11. 해석기 — static 연속 균등 단 (rev 7)');
{
  const row = rowPagesOf(table, 1);
  const fd = {
    type: 'frame', left: 3, top: 2, width: 3, height: 10,
    crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
  };
  const res = resolveCrossPage(docMeta, pages, 0, fd);
  check('해석됨', res !== null);
  if (res) {
    check('totalColumns = 5 (소유 잔여 3 + dest 2 — 패널 단수 소스, B-26)', res.totalColumns === 5, `totalColumns=${res.totalColumns}`);
    check('pageNumbers = [1,2]', JSON.stringify(res.pageNumbers) === '[1,2]', JSON.stringify(res.pageNumbers));
    check('offsets = [0,190]', res.offsets.length === 2 && near(res.offsets[0], 0) && near(res.offsets[1], 190));
    check('spanWidth == renderRect.width', near(res.spanWidthMm, res.renderRect.width));
    const gc = row[0].gridCalculator;
    const expectedStart = gc.columnCoords[3].x1;
    check('renderRect.left = 컬럼 3 x1', near(res.renderRect.left, expectedStart), `left=${res.renderRect.left} expect=${expectedStart}`);
    check('composite 폐지 (rev 7 — 연속 공간)', res.composite === undefined);
    // rev 7: 스팬 GC = 총단수 균등 단 + 소유 면 그리드 gap 균일 적용
    // (FrameEngine._spanGridOptions 공식 그대로 재현).
    const gapValue = gc.gaps[0] ?? 0;
    const spanGc = GridCalculatorEngine.create({
      width: res.spanWidthMm,
      height: res.renderRect.height,
      columns: res.totalColumns,
      gap: gapValue,
      paragraphStyle: {},
      textStyle: {},
      isFrame: true,
    });
    check('연속 균등 단 수 = totalColumns', spanGc.columnWidth.length === 5, `n=${spanGc.columnWidth.length}`);
    check('균등 단 — 전 단 동일 폭', spanGc.columnWidth.every(w => near(w, spanGc.columnWidth[0])), `widths=${spanGc.columnWidth.map(w => w.toFixed(2))}`);
    check('균일 gap — 전부 소유 면 그리드 gap', spanGc.gaps.every(g => near(g, gapValue)), `gaps=${spanGc.gaps}`);
    check('거터 무주입 — fold gap(20mm) 부재', spanGc.gaps.every(g => g < 20), `maxGap=${Math.max(...spanGc.gaps)}`);
    const sumW = spanGc.columnWidth.reduce((a, b) => a + b, 0);
    const sumG = spanGc.gaps.reduce((a, b) => a + b, 0);
    check('I-2: Σwidths + Σgaps == spanWidth', near(sumW + sumG, res.spanWidthMm), `${(sumW + sumG).toFixed(4)} vs ${res.spanWidthMm.toFixed(4)}`);
  }
}

console.log('11b. 연속 공간 — 이동 강체성 (쏠림·거터 구멍 회귀 방지, rev 7)');
{
  // 이기종 그리드(6단/5단) 2면 — 면마다 단 폭이 달라 이동 시 spanWidth가 변해도
  // 내부 그리드는 균등 단·균일 gap을 유지해야 한다(방향성 쏠림 원천 봉쇄).
  const pagesHet = [page(1, 6, 3, 10), page(2, 5, 3, 10)];
  const tableHet = buildRowTable(docMeta, pagesHet);
  const row = rowPagesOf(tableHet, 1);
  const fd = {
    type: 'frame', left: 3, top: 2, width: 3, height: 10,
    crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
  };
  const resA = resolveCrossPage(docMeta, pagesHet, 0, fd);
  check('이동 전 해석', resA !== null);
  const ownerLeft = row[0].leftMm;
  const pitch = row[0].gridCalculator.columnCoords[1].x1 - row[0].gridCalculator.columnCoords[0].x1;
  const dropRect = resA ? {
    left: ownerLeft + resA.renderRect.left + pitch,
    top: resA.renderRect.top,
    width: resA.renderRect.width,
    height: resA.renderRect.height,
  } : null;
  const moved = dropRect ? encodeSpanDrop(row, 1, fd, dropRect) : null;
  check('1단 우측 이동 — 스팬 유지(총단수 보존)', moved !== null && moved.frameData.crossPage?.destCount === 1, `moved=${JSON.stringify(moved?.frameData.crossPage ?? null)}`);
  const resB = moved ? resolveCrossPage(docMeta, pagesHet, moved.ownerPageIndex, moved.frameData) : null;
  check('이동 후 해석', resB !== null);
  const gapValue = row[0].gridCalculator.gaps[0] ?? 0;
  const gridOf = (res) => GridCalculatorEngine.create({
    width: res.spanWidthMm,
    height: res.renderRect.height,
    columns: res.totalColumns,
    gap: gapValue,
    paragraphStyle: {},
    textStyle: {},
    isFrame: true,
  });
  const gcA = resA ? gridOf(resA) : null;
  const gcB = resB ? gridOf(resB) : null;
  if (gcA && gcB) {
    check('gap 균일·불변 (거터 구멍 이동 없음)',
      gcA.gaps.length === gcB.gaps.length
      && gcA.gaps.every((g, i) => near(g, gcB.gaps[i]))
      && gcA.gaps.every(g => near(g, gapValue)),
      `A=${gcA.gaps} B=${gcB.gaps}`);
    check('거터 무주입 (fold 20mm 부재)', Math.max(...gcA.gaps, ...gcB.gaps) < 20, `maxGap=${Math.max(...gcA.gaps, ...gcB.gaps)}`);
    const deltas = gcB.columnWidth.map((w, i) => w - gcA.columnWidth[i]);
    check('균등 재분배 — 단 폭 변화 전단 동일(쏠림 없음)', deltas.length > 0 && deltas.every(d => near(d, deltas[0], 1e-6)), `deltas=${deltas.map(d => d.toFixed(4))}`);
    check('총단수 불변', resA.totalColumns === resB.totalColumns, `A=${resA.totalColumns} B=${resB.totalColumns}`);
  }
}

console.log('12. 해석기 — 프레임 패딩 I-1/I-2 (연속 균등 단)');
{
  const fd = {
    type: 'frame', left: 2, top: 0, width: 4, height: 8,
    paddingLeft: 4, paddingRight: 6,
    crossPage: { direction: 'next', destCount: 1, destWidth: 3 },
  };
  const res = resolveCrossPage(docMeta, pages, 0, fd);
  check('해석됨', res !== null);
  if (res) {
    check('composite 폐지', res.composite === undefined);
    const row = rowPagesOf(table, 1);
    const gc = GridCalculatorEngine.create({
      width: res.spanWidthMm,
      height: res.renderRect.height,
      paddingLeft: 4,
      paddingRight: 6,
      columns: res.totalColumns,
      gap: row[0].gridCalculator.gaps[0] ?? 0,
      paragraphStyle: {},
      textStyle: {},
      isFrame: true,
    });
    const colSum = gc.columnWidth.reduce((a, b) => a + b, 0);
    const gapSum = gc.gaps.reduce((a, b) => a + b, 0);
    check('I-2: Σ columnWidths + Σ gaps == contentAbs.width', near(colSum + gapSum, res.spanWidthMm - 10), `${(colSum + gapSum).toFixed(4)} vs ${(res.spanWidthMm - 10).toFixed(4)}`);
    check('I-1: editableWidth == contentAbs.width', near(gc.editableWidth, res.spanWidthMm - 10), `${gc.editableWidth.toFixed(4)}`);
    check('첫 단 x1 == paddingLeft (패딩 안쪽 시작)', near(gc.columnCoords[0].x1, 4), `x1=${gc.columnCoords[0].x1}`);
    check('패딩 있어도 균등 단', gc.columnWidth.every(w => near(w, gc.columnWidth[0])), `widths=${gc.columnWidth.map(w => w.toFixed(2))}`);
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
  check('회전 + descriptor → 해석 (단일화)', d3 !== null && JSON.stringify(d3.pageNumbers) === JSON.stringify([1, 2]));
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
    check('composite 폐지 (absolute도 연속 공간)', res.composite === undefined);
    // rev 7: absolute 스팬 GC = 1단 전폭 (비걸침 absolute와 동일 구성).
    const gcAbs = GridCalculatorEngine.create({
      width: res.spanWidthMm,
      height: res.renderRect.height,
      columns: [res.spanWidthMm],
      gap: [],
      paragraphStyle: {},
      textStyle: {},
      isFrame: true,
    });
    check('absolute 스팬 = 1단 전폭', gcAbs.columnCount === 1 && near(gcAbs.editableWidth, res.spanWidthMm), `n=${gcAbs.columnCount} w=${gcAbs.editableWidth.toFixed(3)}`);
  }
}

console.log('15. 회전 descriptor 걸침 (단일화 — 회전은 표시, 기하는 비회전과 동일)');
{
  const pages2 = [page(1, 4, 4, 10), page(2, 4, 4, 10)];
  const base = { type: 'frame', position: 'absolute', left: 15, top: 40, width: 140, height: 200 };
  const desc = { direction: 'next', destCount: 1, destWidthMm: 60 };
  const plain = resolveCrossPage(docMeta, pages2, 0, { ...base, crossPage: desc });
  const rotated = resolveCrossPage(docMeta, pages2, 0, { ...base, rotation: 35, crossPage: desc });
  check('회전 프레임 descriptor 해석 (가드 제거)', rotated !== null);
  if (plain && rotated) {
    check('기하 동일 (회전 무관)', near(rotated.spanWidthMm, plain.spanWidthMm) && near(rotated.renderRect.width, plain.renderRect.width) && JSON.stringify(rotated.pageNumbers) === JSON.stringify(plain.pageNumbers),
      `w=${rotated.spanWidthMm.toFixed(3)} vs ${plain.spanWidthMm.toFixed(3)}`);
    check('pageNumbers = [1,2]', JSON.stringify(rotated.pageNumbers) === '[1,2]', JSON.stringify(rotated.pageNumbers));
  }
  // 회전 프레임 + descriptor 없음 → 스팬 없음 (SAT 제거)
  const noDescriptor = resolveCrossPage(docMeta, pages2, 0, { ...base, rotation: 35 });
  check('descriptor 없으면 회전 무관 null', noDescriptor === null);
  // 회전 static 프레임 + descriptor → 단수 기하 동일
  const staticBase = { type: 'frame', position: 'static', left: 2, top: 0, width: 2, height: 10 };
  const staticDesc = { direction: 'next', destCount: 1, destWidth: 2 };
  const plainStatic = resolveCrossPage(docMeta, pages2, 0, { ...staticBase, crossPage: staticDesc });
  const rotatedStatic = resolveCrossPage(docMeta, pages2, 0, { ...staticBase, rotation: 20, crossPage: staticDesc });
  check('회전 static 프레임 descriptor 해석', rotatedStatic !== null);
  if (plainStatic && rotatedStatic) {
    check('static 기하·총단수 동일', near(rotatedStatic.spanWidthMm, plainStatic.spanWidthMm) && rotatedStatic.totalColumns === plainStatic.totalColumns,
      `cols=${rotatedStatic.totalColumns}`);
  }
}

console.log('16. 무작위 속성 코퍼스 (G-1)');
{
  const mulberry32 = (seed) => () => {
    seed += 0x6d2b79f5;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rand = mulberry32(20261108);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

  let cases = 0;
  let spanCases = 0;
  let directionMismatch = 0;
  let coverageFailure = 0;
  let nullFailure = 0;
  let snapJumpFailure = 0;
  let resolveFailure = 0;
  let idempotenceFailure = 0;

  for (let iter = 0; iter < 2000; iter++) {
    const spread = pick([1, 2, 3, 4]);
    const slotMode = pick(['page-number', 'positional']);
    const pageCount = int(2, 4);
    const docWidth = pick([190, 200, 257]);
    const padding = int(0, 12);
    const columns = int(4, 8);
    const gap = int(2, 4);
    const meta = {
      width: docWidth,
      height: 260,
      spread,
      slotMode,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontSize: 4 },
    };
    const pgs = Array.from({ length: pageCount }, (_, i) => ({
      id: `fz-p${i + 1}`,
      pageNumber: i + 1,
      width: docWidth,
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
    }));
    const table = buildRowTable(meta, pgs);
    const all = [...table.values()];
    const first = all[0];
    const rowPages = rowPagesOf(table, first.pageNumber);
    if (rowPages.length < 2) continue;

    const maxX = rowPages[rowPages.length - 1].leftMm + rowPages[rowPages.length - 1].widthMm;
    const x1 = first.leftMm + rand() * (maxX - first.leftMm);
    const y1 = rand() * 200;
    const w = (rand() - 0.5) * maxX;
    const h = (rand() - 0.5) * 120;
    const rect = { left: x1, top: y1, width: w, height: h };
    const normalized = normalizeRect(rect);
    const template = {
      type: 'frame', left: 0, top: 0, width: 1, height: 1,
      paddingLeft: int(0, 6), paddingTop: int(0, 6),
    };
    const position = pick(['static', 'absolute']);
    const placement = encodeSpanInsert(rowPages, rect, position, template);
    cases++;

    const leftPage = pageAtRowX(rowPages, normalized.left);
    const rightPage = pageAtRowX(rowPages, normalized.left + normalized.width);
    const crossesPages = leftPage && rightPage && leftPage.pageNumber !== rightPage.pageNumber;
    if (crossesPages && placement === null) {
      nullFailure++;
      continue;
    }
    if (!placement) continue;
    spanCases++;

    const res = resolveCrossPage(meta, pgs, placement.ownerPageIndex, placement.frameData);
    if (!res) { resolveFailure++; continue; }

    // 방향 독립: 시작/끝을 뒤집은 동일 사각형은 같은 배치를 낸다.
    const swapped = encodeSpanInsert(
      rowPages,
      { left: normalized.left + normalized.width, top: normalized.top + normalized.height, width: -normalized.width, height: -normalized.height },
      position,
      template,
    );
    if (!swapped || swapped.frameData.left !== placement.frameData.left
      || swapped.frameData.width !== placement.frameData.width
      || swapped.ownerPageNumber !== placement.ownerPageNumber) {
      directionMismatch++;
    }

    // 커버리지/스냅: 해석 rect는 소유 면 로컬이므로 행-로컬로 변환해 비교한다.
    const dragRight = normalized.left + normalized.width;
    const ownerEntry = rowPages.find(e => e.pageIndex === placement.ownerPageIndex);
    if (!ownerEntry) { resolveFailure++; continue; }
    const renderLeftRow = ownerEntry.leftMm + res.renderRect.left;
    const renderRightRow = ownerEntry.leftMm + res.renderRect.left + res.renderRect.width;
    const ownerGc = ownerEntry.gridCalculator;
    const colPitch = ownerGc.columnWidth[0] + gap;
    const paddingLeft = ownerGc.columnCoords[0]?.x1 ?? 0;
    const paddingRight = ownerEntry.widthMm - (ownerGc.columnCoords[ownerGc.columnCount - 1]?.x2 ?? 0);
    if (position === 'absolute') {
      if (!near(renderLeftRow, normalized.left, 1e-6)) coverageFailure++;
      if (dragRight - renderRightRow > Math.max(paddingRight, 1) + 1e-6) snapJumpFailure++;
    } else {
      // 좌측은 컬럼 경계로 내림 — 좌패딩 안에서 시작하면 최대 1단 우측 이동.
      if (renderLeftRow - normalized.left > colPitch + paddingRight + 1e-6) coverageFailure++;
      if (normalized.left - renderLeftRow > colPitch + paddingLeft + 1e-6) coverageFailure++;
      if (dragRight - renderRightRow > colPitch + 1e-6) snapJumpFailure++;
    }

    // 멱등: 해석 rect를 행-로컬로 되돌려 재인코딩하면 같은 배치.
    const idemRect = {
      left: ownerEntry.leftMm + res.renderRect.left,
      top: res.renderRect.top,
      width: res.renderRect.width,
      height: res.renderRect.height,
    };
    // 경계 소유 규칙(경계 x는 좌측 면 소속) 때문에 해석 rect의 좌/우 끝이
    // 페이지 경계와 정확히 일치하면 재인코딩은 이전/소유 면으로 귀속된다 —
    // 이는 계약된 규칙이므로 멱등 비교에서 제외한다.
    const atLeftBoundary = Math.abs(renderLeftRow - ownerEntry.leftMm) <= 1e-6;
    const atRightBoundary = Math.abs(renderRightRow - (ownerEntry.leftMm + ownerEntry.widthMm)) <= 1e-6;
    const reencoded = encodeSpanInsert(rowPages, idemRect, position, template);
    if (!atLeftBoundary && !atRightBoundary && (!reencoded
      || reencoded.ownerPageNumber !== placement.ownerPageNumber
      || !near(reencoded.frameData.left, placement.frameData.left)
      || !near(reencoded.frameData.width, placement.frameData.width)
      || reencoded.frameData.crossPage?.destWidth !== placement.frameData.crossPage?.destWidth
      || !near(reencoded.frameData.crossPage?.destWidthMm ?? 0, placement.frameData.crossPage?.destWidthMm ?? 0))) {
      idempotenceFailure++;
    }
  }

  check('무작위 케이스 실행 (2000)', cases > 500, `cases=${cases} span=${spanCases}`);
  check('다중 면 드래그 → null 없음', nullFailure === 0, `fail=${nullFailure}`);
  check('해석 실패 0', resolveFailure === 0, `fail=${resolveFailure}`);
  check('방향 독립 (상하/좌우 뒤집기)', directionMismatch === 0, `fail=${directionMismatch}`);
  check('렌더 rect ⊇ 드래그 rect (스냅 전)', coverageFailure === 0, `fail=${coverageFailure}`);
  check('스냅 점프 ≤ 1단', snapJumpFailure === 0, `fail=${snapJumpFailure}`);
  check('인코더 멱등 (해석 rect 재인코딩)', idempotenceFailure === 0, `fail=${idempotenceFailure}`);
}

console.log('17. 리사이즈/드롭 인코더 정합 (H4/H5 회귀)');
{
  const mulberry32 = (seed) => () => {
    seed += 0x6d2b79f5; let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rand = mulberry32(9917);
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

  let checked = 0;
  let widthMismatch = 0;
  let collapseMismatch = 0;

  for (let iter = 0; iter < 400; iter++) {
    const spread = pick([2, 3, 4]);
    const slotMode = pick(['page-number', 'positional']);
    const pageCount = int(3, 4);
    const docWidth = pick([190, 200]);
    const padding = int(0, 12);
    const columns = int(4, 8);
    const gap = int(2, 4);
    const meta = { width: docWidth, height: 260, spread, slotMode, paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 } };
    const pgs = Array.from({ length: pageCount }, (_, i) => ({
      id: `r-p${i + 1}`, pageNumber: i + 1, width: docWidth, height: 260, columns, gap,
      paddingTop: padding, paddingRight: padding, paddingBottom: padding, paddingLeft: padding,
      paragraphStyle: {}, textStyle: {}, children: [],
    }));
    const table = buildRowTable(meta, pgs);
    const all = [...table.values()];
    const rows = new Map();
    for (const e of all) { const l = rows.get(e.row) ?? []; l.push(e); rows.set(e.row, l); }
    // 걸침이 가능한(2+ 면) 행을 고른다.
    let rowPages = null;
    for (const r of rows.values()) if (r.length >= 2) { rowPages = r.sort((a, b) => a.pos - b.pos); break; }
    if (!rowPages) continue;
    const owner = rowPages[int(0, rowPages.length - 2)]; // 마지막 면은 우측 걸침 불가
    const position = pick(['static', 'absolute']);
    const base = position === 'absolute'
      ? { type: 'frame', position: 'absolute', left: 40, top: 20, width: 100, height: 40, paddingLeft: 5, paddingTop: 3 }
      : { type: 'frame', left: int(0, columns - 2), top: 2, width: columns - 1, height: 6 };
    const terminalIndex = rowPages.findIndex(e => e.pageNumber === owner.pageNumber) + 1;
    const terminal = rowPages[terminalIndex];
    const terminalContentLeft = terminal.gridCalculator.columnCoords[0]?.x1 ?? 0;
    const destWidthMm = 30;
    const spanFrame = {
      ...base,
      crossPage: position === 'absolute'
        ? { direction: 'next', destCount: 1, destWidthMm }
        : { direction: 'next', destCount: 1, destWidth: 2 },
    };

    // 우측 리사이즈: 끝 면 content 끝을 넘겨 클램프가 걸리게 한다.
    const overshoot = terminal.leftMm + terminalContentLeft + terminal.gridCalculator.editableWidth + 40;
    const grow = encodeSpanResizeRight(rowPages, owner.pageNumber, spanFrame, overshoot);
    if (grow.frameData.crossPage) {
      const res = resolveCrossPage(meta, pgs, grow.ownerPageIndex, grow.frameData);
      if (!res) { widthMismatch++; continue; }
      if (position === 'absolute' && !near(res.spanWidthMm, grow.frameData.width)) widthMismatch++;
      checked++;
    }

    // 우측 리사이즈: 소유 면 내로 축소 → descriptor 소거.
    const shrinkRight = owner.leftMm + 30;
    const shrink = encodeSpanResizeRight(rowPages, owner.pageNumber, spanFrame, shrinkRight);
    if (('crossPage' in shrink.frameData)) collapseMismatch++;
    checked++;

    // 좌측 리사이즈: 이전 면으로 이동(걸침 유지 or 확장).
    const prevIndex = rowPages.findIndex(e => e.pageNumber === owner.pageNumber) - 1;
    if (prevIndex >= 0) {
      const prev = rowPages[prevIndex];
      const leftEdge = prev.leftMm + 20;
      const leftRes = encodeSpanResizeLeft(rowPages, owner.pageNumber, spanFrame, leftEdge);
      if (leftRes.frameData.crossPage) {
        const res = resolveCrossPage(meta, pgs, leftRes.ownerPageIndex, leftRes.frameData);
        if (!res) { widthMismatch++; continue; }
        if (position === 'absolute' && !near(res.spanWidthMm, leftRes.frameData.width)) widthMismatch++;
      }
      checked++;
    }

    // 좌측 리사이즈: 끝 면까지 밀어 단일 면으로 축소(destCount 0).
    const terminalForCollapse = rowPages[terminalIndex];
    const collapseLeft = terminalForCollapse.leftMm + 15;
    const collapse = encodeSpanResizeLeft(rowPages, owner.pageNumber, spanFrame, collapseLeft);
    if (('crossPage' in collapse.frameData)) collapseMismatch++;
    checked++;
  }

  check('리사이즈 케이스 실행', checked > 300, `checked=${checked}`);
  check('absolute 폭 == 해석 spanWidth (우/좌)', widthMismatch === 0, `mismatch=${widthMismatch}`);
  check('소유 면 내 축소 시 descriptor 소거', collapseMismatch === 0, `mismatch=${collapseMismatch}`);
}

console.log('18. docMeta 스타일 정규화 패리티 — undefined ≡ {} (B-34)');
{
  // 편집 계층(컨트롤러 — B-34까지 raw undefined 전달)과 엔진 계층
  // (DocumentEngine — `?? {}` 정규화)의 행 테이블 해석이 동일함을 단언한다.
  // 향후 buildRowTable/resolveCrossPage 내부에 비스프레드(직접 프로퍼티 접근)
  // 소비가 생기면 undefined 경로가 폭발/분기해 이 패리티가 깨진다.
  const metaUndef = { width: 190, height: 260, spread: 2, slotMode: 'positional', paragraphStyle: undefined, textStyle: undefined };
  const metaEmpty = { width: 190, height: 260, spread: 2, slotMode: 'positional', paragraphStyle: {}, textStyle: {} };
  const strip = (t) => JSON.stringify([...t.values()].map((e) => ({
    pageNumber: e.pageNumber,
    row: e.row,
    pos: e.pos,
    leftMm: e.leftMm,
    topMm: e.topMm,
    widthMm: e.widthMm,
    gc: {
      lineHeight: e.gridCalculator.lineHeight,
      fontSize: e.gridCalculator.fontSize,
      columnCount: e.gridCalculator.columnCount,
      coords: e.gridCalculator.columnCoords.map((c) => [c.x1, c.x2, c.y1, c.y2]),
    },
  })));
  const tUndef = strip(buildRowTable(metaUndef, pages));
  const tEmpty = strip(buildRowTable(metaEmpty, pages));
  check('buildRowTable undefined 스타일 ≡ {} 스타일 (그리드 기하 동일)', tUndef === tEmpty, `undef=${tUndef.length}B empty=${tEmpty.length}B`);

  const spanData = {
    type: 'frame', left: 4, top: 2, width: 2, height: 8, zIndex: 1,
    crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
  };
  const resUndef = resolveCrossPage(metaUndef, pages, 0, spanData, true);
  const resEmpty = resolveCrossPage(metaEmpty, pages, 0, spanData, true);
  const resStrip = (r) => JSON.stringify(r && {
    left: r.renderRect.left, top: r.renderRect.top, width: r.renderRect.width, height: r.renderRect.height,
    spanWidthMm: r.spanWidthMm, totalColumns: r.totalColumns, pageIndices: r.pageIndices,
  });
  check('resolveCrossPage undefined 스타일 ≡ {} 스타일 (해석 기하 동일)', resStrip(resUndef) === resStrip(resEmpty), `undef=${resStrip(resUndef)?.length ?? 0}B empty=${resStrip(resEmpty)?.length ?? 0}B`);
}

// 19. 뷰/물리 거터 정합 (ENGINE.md §14)
{
  console.log('19. 뷰 거터 좌표 변환·왕복 불변');
  const p1 = { ...page(1, 6, 3, 10), bleedRight: 3 };
  const p2 = { ...page(2, 6, 3, 10), bleedLeft: 2 };
  const table = buildRowTable(docMeta, [p1, p2]);
  const row = rowPagesOf(table, 1);
  const gutters = buildRowGutters(row, 'pages');

  check('pairGutterMm(비대칭 3+2) = 5', near(pairGutterMm(p1, p2, 'pages'), 5));
  check('buildRowGutters cum = [0,5]', JSON.stringify([...gutters.cum]) === '[0,5]');

  // 뷰 좌표: 면0=[0,190], 거터=(190,195), 면1=[195,385]
  const fold = row[1].leftMm + 0.02 + 1e-3; // 190.021
  check('viewXToPhysicalX 면0 내부(50) = 50', near(viewXToPhysicalX(row, gutters, 50), 50));
  check('viewXToPhysicalX 거터 내부(192) → 단조 폴딩', near(viewXToPhysicalX(row, gutters, 192), fold));
  check('viewXToPhysicalX 면1 좌단(195) → 폴딩 + pageAtRowX 면2', pageAtRowX(row, viewXToPhysicalX(row, gutters, 195))?.pageNumber === 2);
  check('viewXToPhysicalX 면1 내부(196) = 191', near(viewXToPhysicalX(row, gutters, 196), 191));

  // 단조성 스위프
  let prev = -Infinity;
  let monotone = true;
  for (let x = 0; x <= 390; x += 0.5) {
    const v = viewXToPhysicalX(row, gutters, x);
    if (v < prev) { monotone = false; break; }
    prev = v;
  }
  check('viewXToPhysicalX 단조성 스위프', monotone);

  // 왕복 항등(면 내부)
  let roundtrip = true;
  for (const x of [50, 150, 250, 350]) {
    if (!near(physicalXToViewX(row, gutters, viewXToPhysicalX(row, gutters, x)), x)) { roundtrip = false; break; }
  }
  check('왕복 항등(면 내부)', roundtrip);

  // pageViewLeftMm = leftMm + cum
  check('pageViewLeftMm(면1) = 195', near(pageViewLeftMm(row, gutters, 1), 195));

  // resolveCrossPage(gutters) — 스팬 폭에 거터 반영
  const spanData = {
    type: 'frame', left: 0, top: 0, width: 100, height: 20, zIndex: 1,
    position: 'absolute', paddingLeft: 0, paddingTop: 0,
    crossPage: { direction: 'next', destCount: 1, destWidthMm: 60 },
  };
  const resPhys = resolveCrossPage(docMeta, [p1, p2], 0, spanData, true);
  const resView = resolveCrossPage(docMeta, [p1, p2], 0, spanData, true, gutters);
  // spanWidthMm = (E1.leftMm − E0.leftMm) + endLocalMm − startLocalMm
  // = (190 − 0) + (contentLeft 10 + destWidthMm 60) − 0 = 260 (물리) / +5 = 265 (뷰)
  check('resolveCrossPage 무갭 spanWidthMm = 260', resPhys && near(resPhys.spanWidthMm, 260));
  check('resolveCrossPage(gutters) spanWidthMm = 265 (+거터)', resView && near(resView.spanWidthMm, 265));
  check('offsets[1] 뷰 = 195 (무갭 190)', resPhys && near(resPhys.offsets[1], 190) && resView && near(resView.offsets[1], 195));
}

console.log('');
if (failures.length > 0) {
  console.log(`FAILURES: ${failures.join(', ')}`);
  console.log(`=== Results: ${passed} passed, ${failures.length} failed ===`);
  process.exit(1);
}
console.log(`=== Results: ${passed} passed, 0 failed ===`);
