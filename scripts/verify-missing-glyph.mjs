/**
 * 미등록 글리프(missing glyph) 처리 정합성 검증 (Node).
 *
 * 정책(폴백 폰트 없음): cmap 미등록 문자(`charToGlyphIndex === 0`)는 대표 글자
 * (구 `'가'` 폴백)로 치환하지 않고, 폰트 `.notdef` 글리프의 advance 폭을 그대로
 * 조판에 사용한다. DOM/fillText는 시스템 폴백 글리프를 표시하되 폭은 `.notdef`
 * 기준이며, canvas glyph 모드는 `.notdef` 경로 + 분홍 하이라이트를 그린다.
 * 누락은 `isMissingGlyph`/`missingGlyphs` 단일 소스로 노출되어 Preflight가 소비한다.
 *
 * 검증 항목:
 * 1. 폭 측정 — 미등록(한글/비한글)은 `.notdef` 폭, 등록 글리프·좁은 라틴·공백은 각각
 *    자체 폭 (실측 advance 보존, 0.5em 하한 없음)
 * 2. `isMissingGlyph` — 공백/탭/마커/폰트 누락 제외 판정
 * 3. `.notdef` advance 0 폰트 → `minWidthMm` 폴백 (미등록 전용 방어)
 * 4. `missingGlyphs` — 본문/목록 마커/각주 영역·인덱스·fontFamily
 * 5. `genCharStyle`/`genCharStyleFlat` — 미등록 배경색, 등록 무배경
 * 6. 인쇄 패리티 — printPostData 글자 폭 === `getCharWidths().swidth` (단일 소스)
 *
 * 실행: npx tsx scripts/verify-missing-glyph.mjs
 *
 * @file scripts/verify-missing-glyph.mjs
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
const { DocumentEngine } = await import('../src/engine/document-engine.ts');
const { buildTextFramePrintPostData } = await import('../src/engine/paragraph-print.ts');
const { MISSING_GLYPH_HIGHLIGHT_COLOR, INLINE_MARKER_SENTINEL, NORMAL_TAB_CHAR, RIGHT_INDENT_TAB_CHAR } = await import('../src/constants/defaults.ts');
const { DEFAULT_FOOTNOTE_OPTIONS } = await import('../src/types/layout/note.type.ts');

const fontLoader = FontLoaderEngineImpl.create();
await fontLoader.init([{ family: 'Myoungjo', base64Data: ttfBase64 }]);
const colorRegistry = ColorRegistryEngineImpl.create();
colorRegistry.init({});

let passCount = 0;
let failCount = 0;
function assert(condition, message) {
  if (condition) {
    passCount++;
    console.log(`  ✓ ${message}`);
  } else {
    failCount++;
    console.error(`  ✗ ${message}`);
  }
}

const approx = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

const upm = 1000;
const NOTDEF_ADV = 500;      // KMIBMyoungjo .notdef advanceWidth (0.50em)
const GA_ADV = 920;          // '가' advanceWidth (0.92em)
const I_ADV = 308;           // 'i' advanceWidth (0.308em)
const FONT_SIZE = 4;
const NOTDEF_MM = (NOTDEF_ADV / upm) * FONT_SIZE; // 2.0
const GA_MM = (GA_ADV / upm) * FONT_SIZE;         // 3.68
const I_MM = (I_ADV / upm) * FONT_SIZE;           // 1.232

/**
 * 단일 컬럼 본문 문단 엔진을 구성하고 layoutText까지 완료한다.
 */
function buildPara(content, opts = {}) {
  const {
    frameWidth = 200,
    frameHeight = 500,
    columns = 1,
    fontSize = FONT_SIZE,
    fontFamily = 'Myoungjo',
    paragraphStyle = {},
  } = opts;

  const pageEngine = PageEngine.create(
    { id: 'page', width: 257, height: 370, columns: 6, gap: 3, paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize, fontFamily } },
    fontLoader, colorRegistry, 3.78,
  );
  pageEngine.layout([{
    type: 'frame',
    id: 'frame', position: 'absolute', left: 10, top: 10, width: frameWidth, height: frameHeight, zIndex: 1,
    children: {
      id: 'para', type: 'text-frame', content, column: columns, gap: 3,
      paragraphStyle, textStyle: {},
    },
  }]);
  const paraEngine = pageEngine.childFrameEngines[0].childEngines[0];
  paraEngine.layoutText();
  return paraEngine;
}

console.log('\n=== 미등록 글리프 처리 정합성 검증 (KMIBMyoungjo) ===\n');

// ── Test 1: 폭 측정 — .notdef/등록/좁은 라틴/공백 ──
console.log('Test 1: 폭 측정 (getCharWidths.rawWidth)');
{
  const para = buildPara('가');
  assert(approx(para.getCharWidths('가').rawWidth, GA_MM, 1e-6), `'가' 폭 === ${GA_MM}mm (등록 글리프)`);
  const hhat = para.getCharWidths('핳').rawWidth;
  assert(approx(hhat, NOTDEF_MM, 1e-6), `미등록 한글 '핳' 폭 === .notdef ${NOTDEF_MM}mm (got ${hhat.toFixed(4)})`);
  assert(!approx(hhat, GA_MM, 1e-6), `'핳' 폭이 '가' 폭 ${GA_MM}mm가 아님 (대표 글자 폴백 제거 증명)`);

  const unassigned = String.fromCodePoint(0x0378);
  const unassignedW = para.getCharWidths(unassigned).rawWidth;
  assert(approx(unassignedW, NOTDEF_MM, 1e-6), `비한글 미등록 U+0378 폭 === .notdef ${NOTDEF_MM}mm (got ${unassignedW.toFixed(4)})`);

  const mappedW = para.getCharWidths('하').rawWidth;
  assert(approx(mappedW, GA_MM, 1e-6), `등록 한글 '하' 폭 === 자체 ${GA_MM}mm (미등록 폴백 미적용)`);

  const iW = para.getCharWidths('i').rawWidth;
  assert(approx(iW, I_MM, 1e-6), `좁은 라틴 'i' 폭 === 자체 advance ${I_MM}mm (0.5em 하한 미적용, got ${iW.toFixed(4)})`);

  const spaceW = para.getCharWidths(' ').rawWidth;
  assert(approx(spaceW, 0.5 * FONT_SIZE, 1e-6), `공백 폭 === spaceRatio(0.5) × fontSize = ${0.5 * FONT_SIZE}mm (got ${spaceW.toFixed(4)})`);
}

// ── Test 2: isMissingGlyph 판정 ──
console.log('\nTest 2: isMissingGlyph');
{
  const para = buildPara('가');
  assert(para.isMissingGlyph('핳') === true, "'핳' isMissingGlyph === true");
  assert(para.isMissingGlyph(String.fromCodePoint(0x0378)) === true, 'U+0378 isMissingGlyph === true');
  assert(para.isMissingGlyph('하') === false, "'하' isMissingGlyph === false");
  assert(para.isMissingGlyph('i') === false, "'i' isMissingGlyph === false");
  assert(para.isMissingGlyph(' ') === false, "' ' isMissingGlyph === false");
  assert(para.isMissingGlyph(NORMAL_TAB_CHAR) === false, "'\\t' isMissingGlyph === false");
  assert(para.isMissingGlyph(RIGHT_INDENT_TAB_CHAR) === false, '우측 밀기 탭 isMissingGlyph === false');
  assert(para.isMissingGlyph(INLINE_MARKER_SENTINEL) === false, '인라인 마커 sentinel isMissingGlyph === false');
}

// ── Test 3: .notdef advance 0 → minWidthMm 폴백 ──
console.log('\nTest 3: .notdef advance 0 폴백 (미등록 전용)');
{
  const zeroNotdefLoader = {
    ready: true,
    init: async () => {},
    getParsedFont: () => ({
      unitsPerEm: 1000,
      ascender: 800,
      charToGlyph: () => ({ advanceWidth: 0 }),
      charToGlyphIndex: () => 0,
    }),
    getFontFamily: () => 'Stub',
  };
  const pageEngine = PageEngine.create(
    { id: 'page', width: 257, height: 370, columns: 1, gap: 3, paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: FONT_SIZE, fontFamily: 'Stub' } },
    zeroNotdefLoader, colorRegistry, 3.78,
  );
  pageEngine.layout([{
    type: 'frame', id: 'frame', position: 'absolute', left: 10, top: 10, width: 200, height: 500, zIndex: 1,
    children: { id: 'para', type: 'text-frame', content: '핳', column: 1, gap: 3, paragraphStyle: {}, textStyle: {} },
  }]);
  const paraEngine = pageEngine.childFrameEngines[0].childEngines[0];
  paraEngine.layoutText();
  const w = paraEngine.getCharWidths('핳').rawWidth;
  assert(approx(w, 0.5 * FONT_SIZE, 1e-6), `.notdef advance 0 → minWidthMm ${0.5 * FONT_SIZE}mm 폴백 (got ${w.toFixed(4)})`);
}

// ── Test 4: missingGlyphs 본문 ──
console.log('\nTest 4: missingGlyphs 본문');
{
  const para = buildPara('가핳하핳');
  const list = para.missingGlyphs;
  const hhatEntries = list.filter((e) => e.char === '핳');
  assert(hhatEntries.length === 2, `'핳' 발생 2건 (got ${hhatEntries.length})`);
  for (const e of hhatEntries) {
    assert(e.region === 'body', `'핳' region === 'body'`);
    assert(e.fontFamily === 'Myoungjo', `'핳' fontFamily === 'Myoungjo' (got ${e.fontFamily})`);
  }
  assert(approx(hhatEntries[0]?.columnIndex ?? -1, 0, 1e-9) && hhatEntries[0]?.lineIndex === 0 && hhatEntries[0]?.partIndex === 0 && hhatEntries[0]?.charIndex === 1, `'핳' 본문 인덱스 (c0/l0/p0/idx1)`);
  assert(approx(hhatEntries[1]?.charIndex ?? -1, 3, 1e-9), `두 번째 '핳' charIndex === 3`);
  assert(!list.some((e) => e.char === '가' || e.char === '하' || e.char === 'i'), "등록 글자(가/하/i)는 목록 미포함");
}

// ── Test 5: missingGlyphs 목록 마커 ──
console.log('\nTest 5: missingGlyphs 목록 마커');
{
  const pageEngine = PageEngine.create(
    { id: 'page', width: 257, height: 370, columns: 1, gap: 3, paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: FONT_SIZE, fontFamily: 'Myoungjo' } },
    fontLoader, colorRegistry, 3.78,
  );
  pageEngine.layout([{
    type: 'frame', id: 'frame', position: 'absolute', left: 10, top: 10, width: 200, height: 500, zIndex: 1,
    children: {
      id: 'para', type: 'text-frame', content: '가나다', column: 1, gap: 3,
      paragraphStyle: { listStyle: { type: 'bullet' } }, textStyle: {},
    },
  }]);
  const paraEngine = pageEngine.childFrameEngines[0].childEngines[0];
  paraEngine.layoutText();
  const markers = paraEngine.missingGlyphs.filter((e) => e.region === 'list-marker');
  assert(markers.length > 0, `목록 마커 미등록 글자 발생 (bullet '•' — got ${markers.length})`);
  if (markers.length > 0) {
    const m = markers[0];
    assert(m.char === '•', `마커 문자 '•' (got ${JSON.stringify(m.char)})`);
    assert(m.partIndex === -1, `마커 partIndex === -1`);
    assert(m.charIndex === 0, `마커 charIndex === 0`);
    assert(m.fontFamily === 'Myoungjo', `마커 fontFamily === 'Myoungjo'`);
  }
}

// ── Test 6: missingGlyphs 각주 ──
console.log('\nTest 6: missingGlyphs 각주');
{
  const docData = {
    pages: [{
      id: 'p1', pageNumber: 1, width: 200, height: 200, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: FONT_SIZE, fontFamily: 'Myoungjo' },
      children: [{
        type: 'frame', id: 'f1', position: 'absolute', left: 10, top: 10, width: 150, height: 120,
        children: {
          type: 'text-frame', id: 'tf1',
          content: ['가나', { content: INLINE_MARKER_SENTINEL, footnoteId: 'fn-1' }],
        },
      }],
    }],
    footnotes: [{ id: 'fn-1', content: '각주 핳' }],
    footnoteOptions: DEFAULT_FOOTNOTE_OPTIONS,
  };
  const docEngine = DocumentEngine.create(docData, fontLoader, colorRegistry, 3.78);
  const pageEngines = (docData.pages ?? []).map((p) => {
    const pe = PageEngine.create(p, fontLoader, colorRegistry);
    pe.layout(p.children);
    return pe;
  });
  docEngine.adoptPageEngines(pageEngines);
  docEngine.layout();
  const tfEngine = docEngine.pageEngines[0]?.childFrameEngines[0]?.contentElement;
  if (!tfEngine) {
    assert(false, '각주 textFrame 엔진 조회 실패');
  } else {
    const fnEntries = tfEngine.missingGlyphs.filter((e) => e.region === 'footnote');
    assert(fnEntries.length >= 1, `각주 미등록 글자 발생 (got ${fnEntries.length})`);
    if (fnEntries.length > 0) {
      const e = fnEntries[0];
      assert(e.char === '핳', `각주 미등록 문자 '핳' (got ${JSON.stringify(e.char)})`);
      assert(e.footnoteId === 'fn-1', `각주 footnoteId === 'fn-1' (got ${e.footnoteId})`);
      assert(e.fontFamily === 'Myoungjo', `각주 fontFamily === 'Myoungjo'`);
    }
  }
}

// ── Test 7: genCharStyle/genCharStyleFlat 배경색 ──
console.log('\nTest 7: genCharStyle/genCharStyleFlat 하이라이트');
{
  const para = buildPara('가');
  assert(para.genCharStyle('핳').backgroundColor === MISSING_GLYPH_HIGHLIGHT_COLOR, 'genCharStyle 미등록 글자 배경색 === MISSING_GLYPH_HIGHLIGHT_COLOR');
  assert(para.genCharStyleFlat('핳').backgroundColor === MISSING_GLYPH_HIGHLIGHT_COLOR, 'genCharStyleFlat 미등록 글자 배경색 설정');
  assert(para.genCharStyle('가').backgroundColor === undefined, 'genCharStyle 등록 글자 배경색 없음');
  assert(para.genCharStyleFlat('가').backgroundColor === undefined, 'genCharStyleFlat 등록 글자 배경색 없음');
}

// ── Test 8: 인쇄 패리티 (printPostData === getCharWidths) ──
console.log('\nTest 8: 인쇄 패리티');
{
  const pageEngine = PageEngine.create(
    { id: 'page', width: 257, height: 370, columns: 1, gap: 3, paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: FONT_SIZE, fontFamily: 'Myoungjo' } },
    fontLoader, colorRegistry, 3.78,
  );
  pageEngine.layout([{
    type: 'frame', id: 'frame', position: 'absolute', left: 10, top: 10, width: 200, height: 500, zIndex: 1,
    children: { id: 'para', type: 'text-frame', content: '가핳', column: 1, gap: 3, paragraphStyle: {}, textStyle: {} },
  }]);
  const frameEngine = pageEngine.childFrameEngines[0];
  const paraEngine = frameEngine.childEngines[0];
  paraEngine.layoutText();
  const tfData = frameEngine.data.children;
  const printItems = buildTextFramePrintPostData(
    paraEngine,
    { get: () => ({ c: 0, m: 0, y: 0, k: 100 }) },
    { getFontFamily: () => 'Myoungjo' },
    tfData, 10, 10, 200, 500,
  );
  const textItem = printItems.find((item) => 'chars' in item);
  const printChar = textItem && 'chars' in textItem ? textItem.chars?.find((c) => c.char === '핳') : undefined;
  if (!printChar) {
    assert(false, "printPostData에서 '핳' 글자 미발견");
  } else {
    const swidth = paraEngine.getCharWidths('핳').swidth;
    assert(approx(printChar.rect.width, swidth, 1e-9), `print '핳' 폭 === getCharWidths().swidth (${printChar.rect.width} vs ${swidth})`);
  }
}

// ── 결과 ──
console.log(`\n=== Results: ${passCount} passed, ${failCount} failed ===`);
if (failCount > 0) process.exit(1);
