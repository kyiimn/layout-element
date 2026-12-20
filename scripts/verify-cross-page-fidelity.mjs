/**
 * 걸침 프레임 엔진 정합성 검증 (ENGINE.md § 14.7 — G-3 / G-8 / I-1 / I-2).
 *
 * Node 경로(pdf-gen과 동일 순서: 페이지 layout → adopt → 문서 layout)에서
 * 스팬 기하가 해석값으로 적용되고, 텍스트 단이 복합 단을 소비하며, 추출
 * 데이터에 composite가 유입되지 않고, 왕복·undo가 기하를 복원하는지 단언한다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-fidelity.mjs
 * ```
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

const fontLoader = FontLoaderEngineImpl.create();
await fontLoader.init([{ family: 'Myoungjo', base64Data: ttfBase64 }]);
const colorRegistry = ColorRegistryEngineImpl.create();
colorRegistry.init({});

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
function near(a, b, tol = 1e-4) {
  return Math.abs(a - b) <= tol;
}

const TEXT = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허';

function makePage(pageNumber, children) {
  return {
    id: `page-${pageNumber}`,
    pageNumber,
    width: 190,
    height: 260,
    columns: 6,
    gap: 3,
    paddingTop: 10,
    paddingRight: 10,
    paddingBottom: 10,
    paddingLeft: 10,
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
    textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    children,
  };
}

function spanFrame(overrides = {}) {
  return {
    type: 'frame',
    id: 'span-1',
    left: 2,
    top: 2,
    width: 4,
    height: 8,
    zIndex: 0,
    crossPage: { direction: 'next', destCount: 1, destWidth: 3 },
    children: {
      type: 'text-frame',
      id: 'span-text-1',
      content: TEXT,
    },
    ...overrides,
  };
}

function plainFrame() {
  return {
    type: 'frame',
    id: 'plain-2',
    left: 1,
    top: 14,
    width: 4,
    height: 8,
    zIndex: 0,
    children: {
      type: 'text-frame',
      id: 'plain-text-2',
      content: TEXT,
    },
  };
}

function buildDoc(pages, flag) {
  const docData = {
    id: 'doc',
    pages,
    width: 190,
    height: 260,
    columns: 6,
    gap: 3,
    slotMode: 'positional',
    spreadPages: 2,
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
    textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
  };
  const pageEngines = pages.map(p => {
    const pe = PageEngine.create(p, fontLoader, colorRegistry, 3.78);
    pe.layout(p.children ?? []);
    return pe;
  });
  const docEngine = DocumentEngine.create(docData, fontLoader, colorRegistry, 3.78);
  docEngine.adoptPageEngines(pageEngines);
  docEngine.crossPageSpan = flag;
  docEngine.layout();
  return { docEngine, pageEngines };
}

console.log('1. 스팬 활성 — 해석 기하 적용 (I-1)');
const pages = [makePage(1, [spanFrame()]), makePage(2, [plainFrame()])];
const { docEngine, pageEngines } = buildDoc(JSON.parse(JSON.stringify(pages)), true);
const spanEngine = pageEngines[0].childFrameEngines[0];
const spanText = spanEngine.childEngines.find(e => e.constructor.name === 'TextFrameEngine');
{
  check('crossPageSpan 주입됨', spanEngine.crossPageSpan !== null);
  const span = spanEngine.crossPageSpan;
  check('absWidth == spanWidthMm', near(spanEngine.absWidth, span.spanWidthMm), `${spanEngine.absWidth.toFixed(3)} vs ${span.spanWidthMm.toFixed(3)}`);
  check('absRect == renderRect', near(spanEngine.absRect.absLeft, span.renderRect.left) && near(spanEngine.absRect.absTop, span.renderRect.top));
  check('absHeight == spanHeightMm', near(spanEngine.absHeight, span.spanHeightMm));
  check('I-1: contentAbs.width == span - padding', near(spanEngine.contentAbsRect.absWidth, span.spanWidthMm - (spanEngine.data.paddingLeft ?? 0) - (spanEngine.data.paddingRight ?? 0)));
  check('spanWidth > 단일 면 폭', span.spanWidthMm > 4 * 25.833 + 3 * 3, `span=${span.spanWidthMm.toFixed(3)}`);
}

console.log('2. 텍스트 — 복합 단 소비 + I-2');
{
  check('텍스트 엔진 존재', spanText !== undefined);
  if (spanText) {
    const data = spanText.data;
    check('column = 복합 단 배열', Array.isArray(data.column), `type=${typeof data.column}`);
    check('column 개수 = 4 + 3', Array.isArray(data.column) && data.column.length === 7, `n=${data.column?.length}`);
    const colSum = data.column.reduce((a, b) => a + b, 0);
    const gapSum = (Array.isArray(data.gap) ? data.gap : []).reduce((a, b) => a + b, 0);
    check('I-2: Σcolumn + Σgap == contentAbs.width', near(colSum + gapSum, spanEngine.contentAbsRect.absWidth), `${(colSum + gapSum).toFixed(4)} vs ${spanEngine.contentAbsRect.absWidth.toFixed(4)}`);
    check('parentWidth == span absWidth', near(data.inheritStyle.parentWidth, spanEngine.absWidth), `${data.inheritStyle.parentWidth.toFixed(3)}`);
  }
}

console.log('3. 유입 레지스트리 (§4.3)');
{
  const in1 = pageEngines[0].crossPageInbound;
  const in2 = pageEngines[1].crossPageInbound;
  check('소유 면 레지스트리 1건', in1.length === 1, `n=${in1.length}`);
  check('걸친 면 레지스트리 1건', in2.length === 1, `n=${in2.length}`);
  if (in1.length && in2.length) {
    check('소유 면 renderRectLocal.left = renderRect.left', near(in1[0].renderRectLocal.left, spanEngine.crossPageSpan.renderRect.left));
    check('걸친 면 renderRectLocal.left = 소유 - 폭', near(in2[0].renderRectLocal.left, spanEngine.crossPageSpan.renderRect.left - 190), `${in2[0].renderRectLocal.left.toFixed(3)}`);
    check('zIndex >= 1 (renderZIndex)', in1[0].zIndex >= 1 && in2[0].zIndex >= 1);
    check('contentType = text-frame', in1[0].contentType === 'text-frame');
    check('ownerPageNumber = 1', in1[0].ownerPageNumber === 1 && in2[0].ownerPageNumber === 1);
  }
}

console.log('4. 패딩 있는 스팬 텍스트 (I-2 재확인)');
{
  const paddedPages = [
    makePage(1, [spanFrame({ paddingLeft: 4, paddingRight: 6, paddingTop: 2 })]),
    makePage(2, [plainFrame()]),
  ];
  const { pageEngines: pe2 } = buildDoc(paddedPages, true);
  const frame = pe2[0].childFrameEngines[0];
  const text = frame.childEngines.find(e => e.constructor.name === 'TextFrameEngine');
  const colSum = text.data.column.reduce((a, b) => a + b, 0);
  const gapSum = (Array.isArray(text.data.gap) ? text.data.gap : []).reduce((a, b) => a + b, 0);
  check('패딩 스팬 해석됨', frame.crossPageSpan !== null);
  check('I-2 (padding 4/6)', near(colSum + gapSum, frame.contentAbsRect.absWidth), `${(colSum + gapSum).toFixed(4)} vs ${frame.contentAbsRect.absWidth.toFixed(4)}`);
}

console.log('5. 1단 제목 프레임 보호 (§9.2)');
{
  const titlePages = [
    makePage(1, [spanFrame({
      id: 'title-1',
      children: { type: 'text-frame', id: 'title-text-1', content: '헤드라인', column: 1 },
    })]),
    makePage(2, [plainFrame()]),
  ];
  const { pageEngines: pe3 } = buildDoc(titlePages, true);
  const frame = pe3[0].childFrameEngines[0];
  const text = frame.childEngines.find(e => e.constructor.name === 'TextFrameEngine');
  check('1단 유지 (배열 길이 1)', Array.isArray(text.data.column) && text.data.column.length === 1, `n=${text.data.column.length}`);
  check('1단 폭 = 해석 폭', near(text.data.column[0], frame.contentAbsRect.absWidth), `${text.data.column[0].toFixed(3)} vs ${frame.contentAbsRect.absWidth.toFixed(3)}`);
}

console.log('6. 플래그 OFF — 스팬 미적용 (byte-identical 경로)');
{
  const offPages = [makePage(1, [spanFrame()]), makePage(2, [plainFrame()])];
  const { pageEngines: peOff, docEngine: docOff } = buildDoc(offPages, false);
  const frame = peOff[0].childFrameEngines[0];
  check('crossPageSpan 없음', frame.crossPageSpan === null);
  check('선언 폭 유지', near(frame.absWidth, (4 * 155) / 6 + 3 * 3), `absWidth=${frame.absWidth.toFixed(4)}`);
  check('레지스트리 비어 있음', peOff[0].crossPageInbound.length === 0 && peOff[1].crossPageInbound.length === 0);
  const extracted = docOff.extractData;
  check('extractData는 descriptor 선언 보존', extracted.pages[0].children[0].crossPage?.destCount === 1);
}

console.log('7. G-8 round-trip (추출 → 재구성 → 동일 기하)');
{
  const extracted = docEngine.extractData;
  const firstWidth = spanEngine.absWidth;
  const { pageEngines: pe2 } = buildDoc(JSON.parse(JSON.stringify(extracted.pages)), true);
  const span2 = pe2[0].childFrameEngines[0];
  check('descriptor 보존', span2.data.crossPage?.destCount === 1);
  check('재구성 기하 동일', near(span2.absWidth, firstWidth), `${span2.absWidth.toFixed(4)} vs ${firstWidth.toFixed(4)}`);
  const text2 = span2.childEngines.find(e => e.constructor.name === 'TextFrameEngine');
  check('추출 텍스트 column은 선언(undefined)', text2.data.column === undefined || Array.isArray(text2.data.column));
  const extractedText = extracted.pages[0].children[0].children;
  check('G-8: 추출 데이터에 composite 폭 무유입', extractedText.column === undefined && extractedText.gap === undefined, `column=${JSON.stringify(extractedText.column)}`);
}

console.log('8. G-8 undo — descriptor 소거 시 단일 면 복귀');
{
  const extracted = docEngine.extractData;
  const undoPages = JSON.parse(JSON.stringify(extracted.pages));
  delete undoPages[0].children[0].crossPage;
  const { pageEngines: peUndo } = buildDoc(undoPages, true);
  const frame = peUndo[0].childFrameEngines[0];
  check('crossPageSpan 해제', frame.crossPageSpan === null);
  check('단일 면 폭 복귀', near(frame.absWidth, (4 * 155) / 6 + 3 * 3), `absWidth=${frame.absWidth.toFixed(4)}`);
  check('레지스트리 클린업', peUndo[0].crossPageInbound.length === 0 && peUndo[1].crossPageInbound.length === 0);
}

console.log('8.5. B-30 이동 왕복 오염 — 수렴(일반) 상태 추출이 grid 정렬을 보존한다');
{
  // 스팬 → 수렴(일반) → 재스팬 왕복: rev 6 가드는 `_crossPageSpan !== null`일 때만
  // 작동해 수렴 상태 추출의 materialized column이 이동 커밋 재주입으로 유입되면
  // DOM 텍스트프레임의 grid 정렬이 영구 소실했다(사용자 증상: 이동 후 텍스트가
  // 소유 면 폭으로 압축, 재오픈하면 정상). rev 7 가드는 span 상태와 무관하게
  // 선언 의도로 복원한다(§9.5 일반화).
  const extracted0 = docEngine.extractData;
  const collapsedPages = JSON.parse(JSON.stringify(extracted0.pages));
  delete collapsedPages[0].children[0].crossPage;
  const { pageEngines: peC, docEngine: docC } = buildDoc(collapsedPages, true);
  const collapsedText = peC[0].childFrameEngines[0].childEngines.find(e => e.constructor.name === 'TextFrameEngine');
  check('수렴 후 텍스트 배치됨', (collapsedText.columnContents ?? []).some(c => (c ?? []).length > 0));
  const extractedCollapsed = docC.extractData;
  const collapsedChild = extractedCollapsed.pages[0].children[0].children;
  check('B-30: 수렴(span=null) 상태 추출도 선언 column 복원',
    collapsedChild.column === undefined && collapsedChild.gap === undefined,
    `column=${JSON.stringify(collapsedChild.column)}`);
  const respanPages = JSON.parse(JSON.stringify(extractedCollapsed.pages));
  respanPages[0].children[0].crossPage = { direction: 'next', destCount: 1, destWidth: 3 };
  const { pageEngines: peR } = buildDoc(respanPages, true);
  const spanR = peR[0].childFrameEngines[0];
  const textR = spanR.childEngines.find(e => e.constructor.name === 'TextFrameEngine');
  const cw = textR.columnWidths;
  const gw = Array.isArray(textR.data.gap) ? textR.data.gap : [];
  check('왕복 후 연속 균등 단 (7단 동일 폭)',
    spanR.crossPageSpan !== null && cw.length === 7 && cw.every(w => near(w, cw[0])),
    `n=${cw.length} widths=${cw.map(w => w.toFixed(2)).join(',')}`);
  check('왕복 후 I-2: Σcol + Σgap == contentAbs',
    near(cw.reduce((a, b) => a + b, 0) + gw.reduce((a, b) => a + b, 0), spanR.contentAbsRect.absWidth),
    `${(cw.reduce((a, b) => a + b, 0) + gw.reduce((a, b) => a + b, 0)).toFixed(2)} vs ${spanR.contentAbsRect.absWidth.toFixed(2)}`);
}

console.log('9. 소거 규칙 — D1 행 초과 descriptor 자동 소거');
{
  const badPages = [makePage(1, [spanFrame({ crossPage: { direction: 'next', destCount: 3, destWidth: 2 } })]), makePage(2, [])];
  const { pageEngines: peBad } = buildDoc(badPages, true);
  const frame = peBad[0].childFrameEngines[0];
  check('스팬 미적용', frame.crossPageSpan === null);
  check('descriptor 소거됨', frame.data.crossPage === undefined);
}

console.log('10. 스레딩 무수정 — 스팬 텍스트가 넓은 프레임으로 소비');
{
  const threadedPages = [
    makePage(1, [spanFrame()]),
    makePage(2, [plainFrame()]),
  ];
  const docData = {
    id: 'doc-t',
    pages: threadedPages,
    width: 190,
    height: 260,
    columns: 6,
    gap: 3,
    slotMode: 'positional',
    spreadPages: 2,
    paragraphStyle: { lineGap: 1.2 },
    textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    stories: [{ id: 't1', textFrameIds: ['span-text-1'], content: TEXT }],
  };
  const pageEngines = threadedPages.map(p => {
    const pe = PageEngine.create(p, fontLoader, colorRegistry, 3.78);
    pe.layout(p.children ?? []);
    return pe;
  });
  const docEngine = DocumentEngine.create(docData, fontLoader, colorRegistry, 3.78);
  docEngine.adoptPageEngines(pageEngines);
  docEngine.crossPageSpan = true;
  docEngine.layout();
  const frame = pageEngines[0].childFrameEngines[0];
  const text = frame.childEngines.find(e => e.constructor.name === 'TextFrameEngine');
  check('스레드 스팬 해석됨', frame.crossPageSpan !== null);
  check('스레드 텍스트 복합 단 소비', Array.isArray(text.data.column) && text.data.column.length === 7, `n=${text.data.column?.length}`);
  check('스레드 텍스트 배치 완료', text.columnContents.length > 0);
}

console.log('');
if (failures.length > 0) {
  console.log(`FAILURES: ${failures.join(', ')}`);
  console.log(`=== Results: ${passed} passed, ${failures.length} failed ===`);
  process.exit(1);
}
console.log(`=== Results: ${passed} passed, 0 failed ===`);
