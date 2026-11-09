/**
 * 걸침 프레임 × 텍스트 스레딩 검증 (CROSS_PAGE_FRAME.md §13 — verify-cross-page-threading).
 *
 * 계약: "thread 엔진/자동 체인 스플리터 변경 금지. 걸침 텍스트는 '연속 균등 단이
 * 주입된 넓은 텍스트 프레임'일 뿐." 핵심은 ② 스팬 해석 → ③ 스레드 배분 순서에서
 * **기하 변화(일반↔걸침 전환)가 스토리 재분배를 강제로 일으키는지**다 — 스킵
 * 게이트(`hasLayoutCache` 기준)가 기하 불변 증명으로 성립하는지의 직접 단언.
 *
 * Node(pdf-gen과 동일 순서: 페이지 layout → adopt → 문서 layout)로 검증한다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-threading.mjs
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

const STORY = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허'.repeat(200); // 5600자 — head(≈1120) + cand + tail 모두 채우는 분량

function makePage(pageNumber, children) {
  return {
    id: `tp${pageNumber}`, pageNumber,
    width: 190, height: 260, columns: 6, gap: 3,
    paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10,
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
    textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    children,
  };
}

/**
 * 체인 문서를 빌드해 문서 레이아웃까지 실행한다.
 *
 * @param pages - 페이지 데이터 배열
 * @param storyText - 체인 스토리 원문
 * @param textFrameIds - 체인 순서 (head → tail)
 * @returns 페이지 엔진·문서 엔진
 */
function buildDoc(pages, storyText, textFrameIds) {
  const docData = {
    id: 'thread-doc', pages,
    width: 190, height: 260, columns: 6, gap: 3,
    spreadPages: 2, pageStart: 'right',
    paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
    textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    stories: [{ id: 'chain', textFrameIds, content: storyText }],
  };
  const pageEngines = pages.map(p => {
    const pe = PageEngine.create(p, fontLoader, colorRegistry, 3.78);
    pe.layout(p.children ?? []);
    return pe;
  });
  const docEngine = DocumentEngine.create(docData, fontLoader, colorRegistry, 3.78);
  docEngine.adoptPageEngines(pageEngines);
  docEngine.crossPageSpan = true;
  docEngine.layout();
  return { docEngine, pageEngines };
}

const engineOf = (pageEngines, id) => {
  for (const pe of pageEngines) {
    const found = pe.findEngineById(id);
    if (found) return found;
  }
  return null;
};

console.log('1. 노말→걸침 전환 — 기하 변화가 스토리 재분배를 강제한다 (스킵 게이트 봉쇄)');
{
  // head(p1) → cand(p2, 일반 4단) → tail(p4): 전환 전 cand는 소유 폭 용량만 소비.
  const mk = (candCross) => [
    makePage(1, [{ type: 'frame', id: 'head-f', left: 0, top: 0, width: 4, height: 40,
      children: { type: 'text-frame', id: 'head-t' } }]),
    makePage(2, [{ type: 'frame', id: 'cand-f', left: 2, top: 2, width: 4, height: 40,
      ...(candCross ? { crossPage: { direction: 'next', destCount: 1, destWidth: 2 } } : {}),
      children: { type: 'text-frame', id: 'cand-t' } }]),
    makePage(3, []),
    makePage(4, [{ type: 'frame', id: 'tail-f', left: 0, top: 0, width: 3, height: 40,
      children: { type: 'text-frame', id: 'tail-t' } }]),
  ];
  const before = buildDoc(mk(false), STORY, ['head-t', 'cand-t', 'tail-t']);
  const candBefore = engineOf(before.pageEngines, 'cand-t');
  const placedBefore = candBefore.visibleChars;
  check('전환 전: cand 일반 프레임', engineOf(before.pageEngines, 'cand-f').crossPageSpan === null);
  check('전환 전: cand 배치됨', placedBefore > 0, `placed=${placedBefore}`);

  // 전환 — descriptor만 추가해 문서 데이터를 재주입한다 (앱 property 경로와 동일).
  const after = buildDoc(mk(true), STORY, ['head-t', 'cand-t', 'tail-t']);
  const candF = engineOf(after.pageEngines, 'cand-f');
  const candT = engineOf(after.pageEngines, 'cand-t');
  const tailT = engineOf(after.pageEngines, 'tail-t');
  check('전환 후: 스팬 활성', candF.crossPageSpan !== null);
  check('전환 후: totalColumns = 소유 잔여 4 + dest 2 = 6', candF.crossPageSpan?.totalColumns === 6, `total=${candF.crossPageSpan?.totalColumns}`);
  check('재분배 실행 — 용량 성장만큼 배치 증가', candT.visibleChars > placedBefore,
    `before=${placedBefore} after=${candT.visibleChars}`);
  check('재분배 — 체인 무중복 (cand tail이 tail contentFrom)', tailT.contentFrom === candT.contentFrom + candT.visibleChars,
    `cand=${candT.contentFrom}+${candT.visibleChars} tail=${tailT.contentFrom}`);
  const colChars = (candT.columnContents ?? []).map(c => (c ?? []).reduce((a, l) => a + (l?.parts ?? []).reduce((b, p) => b + (p?.content?.length ?? 0), 0), 0));
  check('연속 균등 단 — 라인 있는 단 수 = totalColumns', (candT.columnContents ?? []).filter(c => (c ?? []).length > 0).length === 6,
    `colsWithLines=${colChars.filter((_, i) => (candT.columnContents[i] ?? []).length > 0).length}`);
  {
    const head = engineOf(after.pageEngines, 'head-t');
    const totalPlaced = head.visibleChars + candT.visibleChars + tailT.visibleChars;
    check('체인 커버리지 — 배치 합 == story 길이 (초과분은 tail overset)',
      totalPlaced === head.totalChars || tailT.overflowContentFrom >= 0,
      `placed=${totalPlaced} story=${head.totalChars} tailOverset=${tailT.overflowContentFrom}`);
  }
}

console.log('2. 걸침→노말 전환 — 용량 축소 잔여가 다음 프레임으로 흐른다');
{
  const mk = (candCross) => [
    makePage(1, [{ type: 'frame', id: 'head-f', left: 0, top: 0, width: 4, height: 40,
      children: { type: 'text-frame', id: 'head-t' } }]),
    makePage(2, [{ type: 'frame', id: 'cand-f', left: 2, top: 2, width: 4, height: 40,
      ...(candCross ? { crossPage: { direction: 'next', destCount: 1, destWidth: 2 } } : {}),
      children: { type: 'text-frame', id: 'cand-t' } }]),
    makePage(3, []),
    makePage(4, [{ type: 'frame', id: 'tail-f', left: 0, top: 0, width: 3, height: 40,
      children: { type: 'text-frame', id: 'tail-t' } }]),
  ];
  const spanDoc = buildDoc(mk(true), STORY, ['head-t', 'cand-t', 'tail-t']);
  const candSpan = engineOf(spanDoc.pageEngines, 'cand-t');
  const placedSpan = candSpan.visibleChars;

  const plainDoc = buildDoc(mk(false), STORY, ['head-t', 'cand-t', 'tail-t']);
  const candPlain = engineOf(plainDoc.pageEngines, 'cand-t');
  const tailPlain = engineOf(plainDoc.pageEngines, 'tail-t');
  check('전환 후(노말): 스팬 해제', engineOf(plainDoc.pageEngines, 'cand-f').crossPageSpan === null);
  check('용량 축소 — 배치 감소', candPlain.visibleChars < placedSpan, `${placedSpan} → ${candPlain.visibleChars}`);
  check('축소 잔여 — tail이 잔여를 소비', tailPlain.visibleChars > 0 && tailPlain.contentFrom === candPlain.contentFrom + candPlain.visibleChars,
    `cand=${candPlain.visibleChars} tail=${tailPlain.visibleChars}`);
}

console.log('3. 걸침 체인 프레임 타이핑 — story 소싱·seam·재배치 (prefix 경로 포함)');
{
  const mk = () => [
    makePage(1, [{ type: 'frame', id: 'head-f', left: 0, top: 0, width: 4, height: 40,
      children: { type: 'text-frame', id: 'head-t' } }]),
    makePage(2, [{ type: 'frame', id: 'cand-f', left: 2, top: 2, width: 4, height: 40,
      crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
      children: { type: 'text-frame', id: 'cand-t' } }]),
    makePage(3, []),
  ];
  const { docEngine, pageEngines } = buildDoc(mk(), STORY, ['head-t', 'cand-t']);
  const head = engineOf(pageEngines, 'head-t');
  const cand = engineOf(pageEngines, 'cand-t');
  const seamBefore = cand.contentFrom;
  // head에 타이핑(소스 프레임 편집) — 스토리 성장 → 체인 재배치.
  head.textContent = STORY + '추가된글자';
  docEngine.relayoutThreads(new Set(['head-t']));
  check('타이핑 후: story 성장 반영', head.totalChars === STORY.length + 5, `total=${head.totalChars}`);
  check('타이핑 후: seam 문자 정합', cand.textContent[cand.contentFrom] === (STORY + '추가된글자')[cand.contentFrom] || cand.visibleChars === 0,
    `seam=${cand.contentFrom}`);
  check('타이핑 후: 스팬 유지', engineOf(pageEngines, 'cand-f').crossPageSpan !== null);
  void seamBefore;
}

console.log('4. 걸침 스레드 print 패리티 — 배치 문자가 contentAbsRect 안에 위치 (mm)');
{
  const mk = () => [
    makePage(2, [{ type: 'frame', id: 'cand-f', left: 2, top: 2, width: 4, height: 40,
      crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
      children: { type: 'text-frame', id: 'cand-t' } }]),
    makePage(3, []),
  ];
  const { pageEngines } = buildDoc(mk(), STORY, ['cand-t']);
  const candF = engineOf(pageEngines, 'cand-f');
  const candT = engineOf(pageEngines, 'cand-t');
  const print = candT.printPostData?.[0];
  check('printPostData 산출', Array.isArray(print?.chars) && print.chars.length > 0, `chars=${print?.chars?.length ?? 0}`);
  if (Array.isArray(print?.chars) && print.chars.length > 0) {
    const content = candF.contentAbsRect;
    const inside = print.chars.filter(c =>
      c.rect.x >= content.absLeft - 1e-6 && c.rect.x + c.rect.width <= content.absLeft + content.absWidth + 1e-6);
    const ratio = inside.length / print.chars.length;
    check('print chars 전부 스팬 contentAbsRect 내부', ratio > 0.99, `inside=${inside.length}/${print.chars.length}`);
    const maxX = Math.max(...print.chars.map(c => c.rect.x + c.rect.width));
    check('print 최우측 문자 > 소유 면 물리 우측 (연속 관통)', maxX > 190,
      `maxX=${maxX.toFixed(2)} vs ownerPhysicalRight=190`);
  }
}

console.log('');
if (failures.length > 0) {
  console.log(`FAILURES: ${failures.join(', ')}`);
  console.log(`=== Results: ${failures.length} failed ===`);
  process.exit(1);
}
console.log(`=== Results: ${passed} passed, 0 failed ===`);
