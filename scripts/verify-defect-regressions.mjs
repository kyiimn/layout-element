/**
 * 결함 회귀 검증 — 감사 수정분의 엔진 레벨 회귀 방어 (Node).
 *
 * 2026-11 감사에서 확인된 결함 중 Node에서 결정적으로 재현 가능한 항목을
 * 고정한다. DOM/브라우저 계층 결함은 기존 verify-*browser 스크립트가 소유한다.
 *
 * 검증 항목:
 * 1. `_applyLineBreakRules` — word-wrap 밀어내기 포기 경로에서 글자 유실 없음
 *    (수정 전: shift 후 continue로 nextFirstChar 소실)
 * 2. drawList 장식선 x — 둘째 파트부터 part.left+width 누적 (수정 전: part.left만)
 * 3. printPostData 장식선 — 파트 누적 x + 컬럼 오버플로 라인 제외
 * 4. `removeStyleFieldInRange` — 선택 범위 한정 필드 제거 (문단 전체 strip 금지)
 * 5. `applyTextReplacements` — content 필드 한정 치환 (id/색상 오염 금지)
 * 6. `ColorRegistryEngineImpl` — 'default' 예약 이름 거부 (RESOURCE.md)
 * 7. `FontLoaderEngineImpl` — 누락 폰트는 null (예외 아님 — 타입 계약)
 *
 * 실행: npx tsx scripts/verify-defect-regressions.mjs
 *
 * @file scripts/verify-defect-regressions.mjs
 */

import { TextFrameEngine } from '../src/engine/text-frame-engine.ts';
import { buildTextFrameDrawList } from '../src/engine/paragraph-canvas.ts';
import { buildTextFramePrintPostData } from '../src/engine/paragraph-print.ts';
import { ColorRegistryEngineImpl } from '../src/engine/color-registry-engine.ts';
import { FontLoaderEngineImpl } from '../src/engine/font-loader-engine.ts';
import { applyTextReplacements } from '../src/engine/layout-document.ts';
import { removeStyleFieldInRange } from '../src/edit/run-map.ts';

let failures = 0;
/**
 * 단일 검증 항목을 출력·집계한다.
 * @param {string} name - 항목명
 * @param {boolean} ok - 판정
 * @param {string} detail - 실패 상세
 * @returns {void}
 */
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

const colorRegistry = {
  get: () => ({ c: 0, m: 0, y: 0, k: 255 }),
  getCSSColor: () => '#000000',
  getOpacityHex: () => 'FF',
};
const fontLoader = {
  getParsedFont: () => null,
  getFontFamily: () => 'Test',
  fontFaces: [],
};
const resources = { fontLoader, colorRegistry };

/**
 * 레이아웃 후처리 단위 테스트용 엔진을 만든다.
 * @param {object} overrides - paragraphStyle 오버라이드
 * @returns {TextFrameEngine} 생성된 엔진
 */
const makeEngine = (overrides = {}) => TextFrameEngine.create({
  content: '',
  column: 10,
  gap: 0,
  paragraphStyle: { textAlign: 'left', lineGap: 0, ...overrides },
  textStyle: { fontSize: 4, fontFamily: 'Test', letterSpacing: 0, spaceRatio: 0.5 },
  inheritStyle: { parentWidth: 10, parentHeight: 10 },
  overlayEngines: [],
  parentAbsRect: { absLeft: 0, absTop: 0, absWidth: 10, absHeight: 10 },
  resources,
});

/**
 * 파트 픽스처를 만든다.
 * @param {string} chars - 글자
 * @param {object} extra - 추가 필드(width/left/decorationRects)
 * @returns {object} TextPartData 형태
 */
const makePart = (chars, extra = {}) => ({
  content: [...chars],
  inlineStyles: new Array(chars.length).fill(undefined),
  charOffsets: [...chars].map((_, i) => i * 2),
  width: chars.length * 2,
  left: 0,
  ...extra,
});

/**
 * 라인 픽스처를 만든다.
 * @param {object[]} parts - 파트 배열
 * @param {object} extra - 추가 필드
 * @returns {object} TextLineData 형태
 */
const makeLine = (parts, extra = {}) => ({
  parts,
  lineHeight: 4,
  maxFontSize: 4,
  firstOfBlock: false,
  endOfBlock: false,
  endOfText: false,
  ...extra,
});

// ── 1. _applyLineBreakRules 글자 유실 ──────────────────────────────
{
  const build = (wordWrap) => {
    const engine = makeEngine({ wordWrap });
    const line0 = makeLine([makePart('ab', { width: 1 })], { firstOfBlock: true });
    const line1 = makeLine([makePart('.c')], { endOfBlock: true, endOfText: true });
    engine._columnContents = [[line0, line1]];
    return { engine, line0, line1 };
  };

  const control = build(false);
  control.engine._applyLineBreakRules();
  const controlLine1 = control.line1.parts[0].content.join('');
  check(
    '픽스처 유효성 — wordWrap OFF에서는 금칙 교정이 발동한다',
    controlLine1.length === 3 && controlLine1[0] !== '.',
    `line1="${controlLine1}"`,
  );

  const fixed = build(true);
  const before = fixed.line0.parts[0].content.join('') + fixed.line1.parts[0].content.join('');
  fixed.engine._applyLineBreakRules();
  const after = fixed.line0.parts[0].content.join('') + fixed.line1.parts[0].content.join('');
  check(
    '_applyLineBreakRules — word-wrap 가드 경로에서 글자 유실 없음',
    after.length === before.length && after === before,
    `${before} → ${after}`,
  );
}

// ── 2. drawList 장식선 x 누적 ─────────────────────────────────────
{
  const engine = makeEngine();
  const deco = { kind: 'underline', x: 0, y: 3, width: 2, height: 0.3, color: '', colorName: '' };
  const line = makeLine(
    [makePart('ab'), makePart('c', { decorationRects: [deco] })],
    { firstOfBlock: true, endOfBlock: true, endOfText: true },
  );
  engine._columnContents = [[line]];
  const drawList = buildTextFrameDrawList(engine);
  const charC = drawList.chars.find(c => c.char === 'c');
  check(
    'drawList 장식선 x — 둘째 파트부터 left+width 누적',
    charC !== undefined && Math.abs(drawList.decos[0].xMm - charC.lineLeftMm) < 1e-9,
    `deco.x=${drawList.decos[0]?.xMm} char.x=${charC?.lineLeftMm}`,
  );
}

// ── 3. printPostData 장식선 — 누적 x + 오버플로 라인 제외 ─────────
{
  const engine = makeEngine();
  const decoOk = { kind: 'underline', x: 0, y: 3, width: 2, height: 0.3, color: '', colorName: '' };
  const decoOverflow = { kind: 'underline', x: 0, y: 3, width: 2, height: 0.3, color: '', colorName: '' };
  const lineOk = makeLine(
    [makePart('ab'), makePart('c', { decorationRects: [decoOk] })],
    { firstOfBlock: true },
  );
  const lineOverflow = makeLine(
    [makePart('de', { decorationRects: [decoOverflow] })],
    { endOfBlock: true, endOfText: true },
  );
  engine._columnContents = [[lineOk, lineOverflow]];
  // baseLineHeight는 layoutText 전 0이므로 컬럼 높이 게이트는 parentHeight - fontSize로
  // 계산된다 (10 - 4 = 6): line0(4) 포함 / line1(누적 8) 제외.
  const print = buildTextFramePrintPostData(engine, colorRegistry, fontLoader, { content: '' }, 0, 0, 10, 10);
  const decorations = print[0].decorations;
  check(
    'print 장식선 — 컬럼 오버플로 라인 제외',
    decorations.length === 1,
    `count=${decorations.length}`,
  );
  check(
    'print 장식선 x — 둘째 파트 left+width 누적',
    decorations.length === 1 && Math.abs(decorations[0].x - 4) < 1e-9,
    `x=${decorations[0]?.x}`,
  );
}

// ── 4. removeStyleFieldInRange — 범위 한정 ───────────────────────
{
  const runMap = [{ start: 0, end: 3, style: { fontWeight: 'bold' } }];
  const result = removeStyleFieldInRange(runMap, 1, 2, 'fontWeight');
  const shape = result.map(e => `${e.start}-${e.end}:${e.style?.fontWeight ?? 'none'}`).join('|');
  check(
    'removeStyleFieldInRange — 선택 범위만 필드 제거',
    shape === '0-1:bold|1-2:none|2-3:bold',
    shape,
  );
  const merged = removeStyleFieldInRange(
    [{ start: 0, end: 2, style: { fontWeight: 'bold' } }, { start: 2, end: 4, style: { fontWeight: 'bold' } }],
    1, 2, 'fontStyle',
  );
  check(
    'removeStyleFieldInRange — 무변경 범위 분할편 병합',
    merged.length === 1 && merged[0].end === 4,
    JSON.stringify(merged),
  );
}

// ── 5. applyTextReplacements — content 한정 ──────────────────────
{
  const frames = [{
    id: '$PG$',
    color: '$PG$',
    children: [{ id: 'c1', content: 'p.$PG$.x', children: [] }],
  }];
  const out = applyTextReplacements(frames, { '$PG$': '1' });
  check(
    'applyTextReplacements — id/색상은 치환하지 않는다',
    out[0].id === '$PG$' && out[0].color === '$PG$',
    `id=${out[0].id} color=${out[0].color}`,
  );
  check(
    'applyTextReplacements — content는 치환한다',
    out[0].children[0].content === 'p.1.x',
    out[0].children[0].content,
  );
}

// ── 6. ColorRegistryEngineImpl — 'default' 예약 이름 ──────────────
{
  const registry = ColorRegistryEngineImpl.create();
  registry.init({ red: { c: 0, m: 255, y: 255, k: 0 } });
  let getThrew = false;
  let cssThrew = false;
  try { registry.get('default'); } catch { getThrew = true; }
  try { registry.getCSSColor('default'); } catch { cssThrew = true; }
  check('ColorRegistryEngineImpl.get — default 거부', getThrew);
  check('ColorRegistryEngineImpl.getCSSColor — default 거부', cssThrew);
  check('ColorRegistryEngineImpl — 등록 색상은 정상', registry.getCSSColor('red') === '#FF0000');
}

// ── 7. FontLoaderEngineImpl — 누락 폰트는 null ───────────────────
{
  const loader = FontLoaderEngineImpl.create();
  check('FontLoaderEngineImpl — 미준비 시 null', loader.getParsedFont() === null);
  await loader.init([]);
  check('FontLoaderEngineImpl — 폰트 없음/미등록 null', loader.getParsedFont('missing') === null);
}

// ── 8. drawList 라인 재사용 — fontFamily/outlineColor 변경 감지 ─────
{
  const engine = makeEngine({ lineGap: 0 });
  const baseStyle = { fontSize: 4, outline: 0.1, outlineColor: 'red', color: 'black' };
  const lineA = makeLine([makePart('A', { inlineStyles: [baseStyle] })], { firstOfBlock: true, endOfBlock: true, endOfText: true });
  engine._columnContents = [[lineA]];
  const first = buildTextFrameDrawList(engine);
  const firstChar = first.chars.find(c => c.char === 'A');

  const lineB = makeLine(
    [makePart('A', { inlineStyles: [{ ...baseStyle, outlineColor: 'blue' }] })],
    { firstOfBlock: true, endOfBlock: true, endOfText: true },
  );
  engine._columnContents = [[lineB]];
  const second = buildTextFrameDrawList(engine, first);
  const secondChar = second.chars.find(c => c.char === 'A');
  check(
    'drawList 재사용 — outlineColor 변경 시 이전 명령을 공유하지 않는다',
    firstChar?.runStyle.inlineStyle?.outlineColor === 'red'
      && secondChar?.runStyle.inlineStyle?.outlineColor === 'blue',
    `first=${firstChar?.runStyle.inlineStyle?.outlineColor} second=${secondChar?.runStyle.inlineStyle?.outlineColor}`,
  );

  const lineC = makeLine(
    [makePart('A', { inlineStyles: [{ ...baseStyle, fontFamily: 'Other' }] })],
    { firstOfBlock: true, endOfBlock: true, endOfText: true },
  );
  engine._columnContents = [[lineC]];
  const third = buildTextFrameDrawList(engine, second);
  const thirdChar = third.chars.find(c => c.char === 'A');
  check(
    'drawList 재사용 — fontFamily 변경 시 이전 명령을 공유하지 않는다',
    thirdChar?.runStyle.inlineStyle?.fontFamily === 'Other',
    `third=${thirdChar?.runStyle.inlineStyle?.fontFamily}`,
  );
}

// ── 9. 문단 기본 fontFamily 폴백 (인라인 오버라이드 없음) ──────────
{
  const paraFont = {
    unitsPerEm: 1000,
    ascender: 800,
    charToGlyph: () => ({ advanceWidth: 1000 }),
  };
  const defaultFont = {
    unitsPerEm: 1000,
    ascender: 700,
    charToGlyph: () => ({ advanceWidth: 500 }),
  };
  const fontLoader = {
    getParsedFont: (name) => (name === 'Para' ? paraFont : defaultFont),
    getFontFamily: () => 'Para',
    fontFaces: [],
  };
  const engine = TextFrameEngine.create({
    content: '',
    column: 10,
    gap: 0,
    paragraphStyle: { textAlign: 'left', lineGap: 0 },
    textStyle: { fontSize: 4, fontFamily: 'Para', letterSpacing: 0, spaceRatio: 0.5 },
    inheritStyle: { parentWidth: 10, parentHeight: 10 },
    overlayEngines: [],
    parentAbsRect: { absLeft: 0, absTop: 0, absWidth: 10, absHeight: 10 },
    resources: { fontLoader, colorRegistry },
  });
  const width = engine._charWidthMm('A');
  check('문단 fontFamily 폴백 — 폭 측정', Math.abs(width - 4) < 1e-9, `w=${width} (기대 4, 첫 폰트면 2)`);
  const ascent = engine.getCharAscentMm(undefined, 4);
  check('문단 fontFamily 폴백 — ascent', Math.abs(ascent - 3.2) < 1e-9, `a=${ascent} (기대 3.2, 첫 폰트면 2.8)`);
}

console.log(`\n=== 결과: ${failures === 0 ? 'ALL PASS' : `${failures} FAIL`} ===`);
process.exit(failures === 0 ? 0 : 1);
