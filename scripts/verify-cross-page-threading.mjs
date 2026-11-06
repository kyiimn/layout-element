/**
 * 다중 면 걸침 **스레딩** 검증 (Node, DOM-free) — P8.
 *
 * `docs/CROSS_PAGE_FRAME.md` §11 계약을 검증한다:
 *  1. 노말 → 걸침 체인 (복합 단 주입 후 배분)
 *  2. 걸침 → 노말 체인 (tail이 마지막 건넌 면 단에서 넘침)
 *  3. 자동 체인(group-article)에 걸침 본문 포함
 *  4. 걸침 프레임 타이핑 (prefix 캐시 경로에서 복합 단 유지)
 *  5. 걸침 스레드 print 패리티 (페이지 emit 제외 + 스팬 postData)
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-cross-page-threading.mjs
 * ```
 *
 * @file scripts/verify-cross-page-threading.mjs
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
let failed = 0;
const failures = [];

/**
 * 검증 assertion.
 *
 * @param {string} name - 검증 항목 이름
 * @param {boolean} ok - 통과 여부
 * @param {string} [detail=''] - 실패 시 상세
 * @returns {void}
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
 * 컬럼 배치 글자 스트림을 직렬화한다.
 *
 * @param {object} engine - TextFrameEngine
 * @returns {string} 배치 글자 스트림
 */
function engineText(engine) {
  return engine.columnContents
    .map((col) => col.map((line) => line.parts.map((p) => p.content.join('')).join('')).join('\n'))
    .join('\n');
}

const STYLE = { paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' } };

/**
 * PageData를 만든다.
 *
 * @param {number} number - pageNumber
 * @param {object[]} children - 프레임 데이터
 * @returns {object} PageData
 */
function page(number, children) {
  return {
    id: `page-${number}`,
    pageNumber: number,
    width: 150,
    height: 180,
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    columns: 5,
    gap: 4,
    ...STYLE,
    children,
  };
}

/**
 * 정적 텍스트 프레임을 만든다.
 *
 * @param {object} o - 옵션
 * @returns {object} FrameData
 */
function textFrame(o) {
  const { id, textId, content = '', left = 0, top = 0, width = 2, height = 6, crossPage } = o;
  return {
    type: 'frame',
    id,
    position: 'static',
    left,
    top,
    width,
    height,
    zIndex: 0,
    ...(crossPage ? { crossPage } : {}),
    children: { type: 'text-frame', id: textId, content, paragraphStyle: {}, textStyle: {} },
  };
}

/**
 * 문서를 구축하고 스레드 배치까지 실행한다.
 *
 * @param {object} o - 옵션
 * @param {object[]} o.pages - PageData 배열
 * @param {Array} [o.stories] - 명시적 stories
 * @returns {{docEngine: object, pageEngines: object[]}}
 */
function build(o) {
  const pageEngines = o.pages.map((p) => {
    const pe = PageEngine.create(p, fontLoader, colorRegistry, 3.78);
    pe.layout(p.children ?? []);
    return pe;
  });
  const docEngine = DocumentEngine.create(
    {
      id: 'doc',
      width: 150,
      height: 180,
      columns: 5,
      gap: 4,
      pageStart: 'left',
      spreadPages: 2,
      ...STYLE,
      pages: o.pages,
      ...(o.stories ? { stories: o.stories } : {}),
    },
    fontLoader,
    colorRegistry,
    3.78,
  );
  docEngine.adoptPageEngines(pageEngines);
  docEngine.layout();
  return { docEngine, pageEngines };
}

const LONG = '가나다라마바사아자차카타파하'.repeat(60); // 840자
const VERY_LONG = '가나다라마바사아자차카타파하'.repeat(120); // 1680자

// ═══ 1. 노말 → 걸침 체인 ═══
console.log('\n[1] 노말 → 걸침 체인');
{
  const pages = [
    page(1, [
      textFrame({ id: 'f1', textId: 'tf1', left: 0, width: 2, top: 0, height: 6 }),
      textFrame({
        id: 'f2', textId: 'tf2', left: 3, width: 2, top: 0, height: 8,
        crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
      }),
    ]),
    page(2, []),
  ];
  const { pageEngines } = build({ pages, stories: [{ content: LONG, textFrameIds: ['tf1', 'tf2'] }] });
  const tf1 = pageEngines[0].findEngineById('tf1');
  const tf2 = pageEngines[0].findEngineById('tf2');
  check('f1 텍스트 배치', engineText(tf1).length > 0);
  check('f1 overflow → 다음 프레임', tf1.overflow > 0, String(tf1.overflow));
  check('f2(걸침) composite 4단', tf2.columnWidths.length === 4, String(tf2.columnWidths.length));
  check('f2 텍스트 수신 (contentFrom > 0)', tf2.contentFrom > 0, String(tf2.contentFrom));
  check('f2 배치 글자 존재', engineText(tf2).length > 0);
  check('f2가 tail (체인 마지막)', tf2.isThreadTail === true);
  check('f1은 tail 아님', tf1.isThreadTail === false);
}

// ═══ 2. 걸침 → 노말 체인 (tail이 마지막 건넌 면 단에서 넘침) ═══
console.log('\n[2] 걸침 → 노말 체인');
{
  const pages = [
    page(1, [
      textFrame({
        id: 'f1', textId: 'tf1', left: 3, width: 2, top: 0, height: 6,
        crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
      }),
    ]),
    page(2, [
      textFrame({ id: 'f2', textId: 'tf2', left: 0, width: 2, top: 0, height: 8 }),
    ]),
  ];
  const { pageEngines } = build({ pages, stories: [{ content: VERY_LONG, textFrameIds: ['tf1', 'tf2'] }] });
  const tf1 = pageEngines[0].findEngineById('tf1');
  const tf2 = pageEngines[1].findEngineById('tf2');
  check('f1(걸침) composite 4단', tf1.columnWidths.length === 4, String(tf1.columnWidths.length));
  check('f1 overflow → f2', tf1.overflow > 0, String(tf1.overflow));
  check('f2 텍스트 수신 (contentFrom > 0)', tf2.contentFrom > 0, String(tf2.contentFrom));
  check('f2 배치 글자 존재', engineText(tf2).length > 0);
  check('f1은 tail 아님 (중간 프레임)', tf1.isThreadTail === false);
  check('f2가 tail', tf2.isThreadTail === true);
}

// ═══ 3. 자동 체인(group-article)에 걸침 본문 포함 ═══
console.log('\n[3] 자동 체인에 걸침 본문 포함');
{
  const group = (pageNumber, id, textId, crossPage, content = '') => ({
    type: 'frame',
    id,
    role: 'group-article',
    position: 'static',
    left: 0,
    top: 0,
    width: 5,
    height: 8,
    zIndex: 1,
    ...(crossPage ? { crossPage } : {}),
    children: [{
      type: 'frame', id: `${id}-body`, role: 'body', position: 'absolute',
      left: 0, top: 0, width: 150, height: 8, contentUid: 'A',
      children: { type: 'text-frame', id: textId, content, column: 2, gap: 3, paragraphStyle: {}, textStyle: {} },
    }],
  });
  const pages = [
    page(1, [group(1, 'ga1', 'tf1', { direction: 'next', destCount: 1, destWidth: 2 }, LONG)]),
    page(2, [group(2, 'ga2', 'tf2', undefined, '')]),
  ];
  const { docEngine } = build({ pages });
  const stories = docEngine.data.stories ?? [];
  const chain = stories.find((s) => (s.textFrameIds ?? []).includes('tf1'));
  check('자동 체인 생성', chain !== undefined, JSON.stringify(stories.map((s) => s.textFrameIds)));
  check('자동 체인에 걸침 본문 포함', chain?.textFrameIds?.includes('tf1') === true, JSON.stringify(chain?.textFrameIds));
  check('자동 체인이 다음 프레임 포함', chain?.textFrameIds?.includes('tf2') === true, JSON.stringify(chain?.textFrameIds));
}

// ═══ 4. 걸침 프레임 타이핑 (prefix 캐시) ═══
console.log('\n[4] 걸침 프레임 타이핑 (prefix 캐시)');
{
  const pages = [
    page(1, [
      textFrame({
        id: 'f1', textId: 'tf1', left: 3, width: 2, top: 0, height: 6,
        crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
      }),
    ]),
    page(2, [textFrame({ id: 'f2', textId: 'tf2', left: 0, width: 2, top: 0, height: 8 })]),
  ];
  const { docEngine, pageEngines } = build({ pages, stories: [{ content: LONG, textFrameIds: ['tf1', 'tf2'] }] });
  const tf1 = pageEngines[0].findEngineById('tf1');
  const firstLen = engineText(tf1).length;
  tf1.textContent = LONG + '첫번째추가';
  docEngine.relayoutThreads(new Set(['tf1']));
  check('타이핑 후 composite 4단 유지', tf1.columnWidths.length === 4, String(tf1.columnWidths.length));
  check('타이핑 후 story 반영', (docEngine.data.stories?.[0]?.content ?? '').includes('첫번째추가'), '');
  tf1.textContent = LONG + '첫번째추가두번째추가';
  docEngine.relayoutThreads(new Set(['tf1']));
  check('2차 타이핑 후 composite 유지', tf1.columnWidths.length === 4, String(tf1.columnWidths.length));
  check('2차 타이핑 후 story 반영', (docEngine.data.stories?.[0]?.content ?? '').includes('두번째추가'));
  check('배치 글자 수 비감소', engineText(tf1).length >= firstLen);
}

// ═══ 5. 걸침 스레드 print 패리티 ═══
console.log('\n[5] 걸침 스레드 print 패리티');
{
  const pages = [
    page(1, [
      textFrame({
        id: 'f1', textId: 'tf1', left: 3, width: 2, top: 0, height: 6,
        crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
      }),
    ]),
    page(2, [textFrame({ id: 'f2', textId: 'tf2', left: 0, width: 2, top: 0, height: 8 })]),
  ];
  const { docEngine, pageEngines } = build({ pages, stories: [{ content: VERY_LONG, textFrameIds: ['tf1', 'tf2'] }] });
  docEngine.ensureCommitted();
  const page1Post = pageEngines[0].printPostData;
  const page2Post = pageEngines[1].printPostData;
  check(
    '스팬 프레임은 페이지 emit에서 제외',
    [...page1Post, ...page2Post].every((item) => item.data.id !== 'f1'),
  );
  const spans = docEngine.crossPagePrintSpans;
  check('crossPagePrintSpans 1건', spans.length === 1, String(spans.length));
  const spanChars = spans[0]?.frameEngine.printPostData
    .flatMap((item) => item.chars ?? [])
    .map((c) => c.char)
    .join('') ?? '';
  check('스팬 postData에 스토리 글자 포함', spanChars.length > 0, String(spanChars.length));
  check(
    '스팬 postData 글자가 스토리에 포함',
    spanChars.length > 0 && VERY_LONG.includes(spanChars.slice(0, 10)),
    spanChars.slice(0, 10),
  );
  const f2Chars = page2Post.flatMap((item) => item.chars ?? []).map((c) => c.char).join('');
  check('후속 프레임도 정상 print', f2Chars.length > 0, String(f2Chars.length));
}

console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILURES'}  — ${passed} passed, ${failed} failed`);
if (failed > 0) console.log(failures.map((f) => ` - ${f}`).join('\n'));
process.exit(failed === 0 ? 0 : 1);
