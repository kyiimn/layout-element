/**
 * 스레딩 프레임 경계 × 엔터만 있는 라인(빈 라인) 정합성 검증 (Node, DOM-free).
 *
 * 회귀 대상: 앞 프레임 tail(`overflowContentFrom`)이 엔터만 있는 라인의 시작
 * 오프셋에 도달했을 때, 뒷 프레임이 그 빈 라인들을 배치하지 못하고 곧바로 텍스트
 * 블록부터 시작하던 결함. 원인은 `_plainOffsetToContentsPos`가 길이 0인 블록을
 * 건너뛰고 다음 텍스트 블록에 음수 charIdx를 반환한 것 — 현재 소스에서는 글자 폭
 * 조회 예외로, 번들/예외 흡수 경로에서는 "뒷 프레임의 선행 엔터 라인 소실"로
 * 나타났다.
 *
 * 검증 항목:
 * 1. tail 오프셋이 첫 엔터 라인 시작을 가리킨다
 * 2. 뒷 프레임이 엔터 라인들부터 시작하고 텍스트가 그 뒤에 나타난다
 * 3. 체인 무중복/무누락 (프레임별 라인 스트림 합성 === story)
 * 4. 연속 엔터 라인 다수가 경계를 걸칠 때 전부 보존된다
 * 5. story 선두가 엔터 라인일 때 경계에서도 보존된다
 * 6. 라인 구분자 위치에서 재개해도 다음 라인부터 정상 배치된다
 * 7. story 끝의 엔터 라인(trailing `\n`)이 뒷 프레임에서 보존된다
 * 8. 모든 plain 오프셋에서 재개해도 음수 charIdx/undefined 글자가 없다
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-thread-blank-lines.mjs
 * ```
 *
 * @file scripts/verify-thread-blank-lines.mjs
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
 * 프레임별 높이를 지정해 스레드 문서를 구축하고 배치한다.
 *
 * @param {object} options - 구축 옵션
 * @param {string[]} options.contents - 프레임별 content (head만 story 전체 소유)
 * @param {number[]} options.heights - 프레임별 높이(mm)
 * @param {number[]} options.columns - 프레임별 컬럼 수
 * @param {Array} options.stories - PageData.stories
 * @returns {{ pageEngine: PageEngine, docEngine: DocumentEngine, textFrames: object[] }}
 */
function buildThreadedDoc({ contents, heights, columns, stories }) {
  const pageEngine = PageEngine.create(
    {
      id: 'page', width: 257, height: 370, columns: 6, gap: 3,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  let top = 10;
  const children = contents.map((content, i) => {
    const height = heights[i];
    const frame = {
      type: 'frame',
      id: `frame-${i}`,
      position: 'absolute',
      left: 10,
      top,
      width: 237,
      height,
      zIndex: 1,
      children: {
        id: `para-${i}`,
        type: 'text-frame',
        content,
        column: columns[i] ?? 1,
        gap: 3,
        paragraphStyle: {},
        textStyle: {},
      },
    };
    top += height + 2;
    return frame;
  });
  pageEngine.layout(children);
  const docEngine = DocumentEngine.create(
    {
      id: 'doc', stories, width: 257, height: 370, columns: 6, gap: 3,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  docEngine.adoptPageEngines([pageEngine]);
  docEngine.layout();
  const textFrames = contents.map((_, i) => pageEngine.findEngineById(`para-${i}`));
  return { pageEngine, docEngine, textFrames };
}

/**
 * 엔진의 컬럼 라인들을 "라인별 파트 텍스트"로 직렬화한다.
 *
 * @param {object} engine - TextFrameEngine
 * @returns {string[]} 라인별 텍스트 (파트 결합)
 */
function lineTexts(engine) {
  return engine.columnContents.flatMap((column) =>
    column.map((line) => line.parts.map((part) => part.content.join('')).join('')),
  );
}

/**
 * 프레임 라인 스트림을 story 텍스트(개행 제외)로 환산한다.
 *
 * @param {object} engine - TextFrameEngine
 * @returns {string} 개행을 제외한 배치 글자 스트림
 */
function lineStream(engine) {
  return lineTexts(engine).join('');
}

/**
 * 단일 프레임을 만들고 contentFrom을 주입해 배치한다 (엔진 단위 경계 검증).
 *
 * @param {string} content - story 전체
 * @param {number} contentFrom - 배치 시작 plain 오프셋
 * @param {number} [height=40] - 프레임 높이(mm)
 * @returns {object} TextFrameEngine
 */
function layoutFrom(content, contentFrom, height = 40) {
  const pageEngine = PageEngine.create(
    {
      id: 'page', width: 257, height: 370, columns: 6, gap: 3,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  pageEngine.layout([{
    type: 'frame', id: 'frame-0', position: 'absolute', left: 10, top: 10, width: 237, height, zIndex: 1,
    children: { id: 'para-0', type: 'text-frame', content, column: 1, gap: 3, paragraphStyle: {}, textStyle: {} },
  }]);
  const engine = pageEngine.findEngineById('para-0');
  engine.updateThreadContext({ contentFrom, isThreadtextFrame: true, threadTail: true });
  engine.layoutText();
  return engine;
}

// ═══ 1. tail 오프셋이 첫 엔터 라인 시작을 가리킨다 ═══
console.log('\n[1] tail 오프셋 — 엔터 라인 시작');
{
  const story = '가\n\n\n\n나';
  const { textFrames } = buildThreadedDoc({
    contents: [story, ''],
    heights: [8, 40],
    columns: [1, 1],
    stories: [{ id: 't-blank', textFrameIds: ['para-0', 'para-1'] }],
  });
  const head = textFrames[0];
  check('head tail === 첫 엔터 라인 시작(2)', head.overflowContentFrom === 2,
    `tail=${head.overflowContentFrom}`);
  check('tail 위치의 plain 글자는 구분자 \\n', story[head.overflowContentFrom] === '\n',
    JSON.stringify(story[head.overflowContentFrom]));
  check('head에는 빈 라인이 1개 보인다', JSON.stringify(lineTexts(head)) === JSON.stringify(['가', '']),
    JSON.stringify(lineTexts(head)));
}

// ═══ 2. 뒷 프레임이 엔터 라인들부터 시작한다 ═══
console.log('\n[2] 뒷 프레임 — 선행 엔터 라인 보존');
{
  const story = '가\n\n\n\n나';
  const { textFrames } = buildThreadedDoc({
    contents: [story, ''],
    heights: [8, 40],
    columns: [1, 1],
    stories: [{ id: 't-blank', textFrameIds: ['para-0', 'para-1'] }],
  });
  const rear = textFrames[1];
  const lines = lineTexts(rear);
  check('뒷 프레임 contentFrom === 2 (tail 연쇄)', rear.contentFrom === 2, `contentFrom=${rear.contentFrom}`);
  check('뒷 프레임 라인 = [빈, 빈, 빈, 텍스트]', JSON.stringify(lines) === JSON.stringify(['', '', '', '나']),
    JSON.stringify(lines));
  check('텍스트는 선행 엔터 라인 3개 뒤에 나타난다', lines.findIndex((t) => t.length > 0) === 3,
    `firstTextLine=${lines.findIndex((t) => t.length > 0)}`);
  check('뒷 프레임 선행 빈 라인은 endOfBlock이다',
    rear.columnContents[0].slice(0, 3).every((line) => line.endOfBlock === true),
    JSON.stringify(rear.columnContents[0].slice(0, 3).map((line) => line.endOfBlock)));

  // ═══ 3. 체인 무중복/무누락 ═══
  const expected = story.replaceAll('\n', '');
  const actual = lineStream(textFrames[0]) + lineStream(rear);
  check('프레임 라인 스트림 합성 === story 글자(개행 제외)', actual === expected,
    `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
}

// ═══ 4. 연속 엔터 라인 다수 ═══
console.log('\n[4] 연속 엔터 라인 다수 — 경계 분할');
{
  const story = '가\n\n\n\n\n\n나';
  const { textFrames } = buildThreadedDoc({
    contents: [story, ''],
    heights: [8, 40],
    columns: [1, 1],
    stories: [{ id: 't-many', textFrameIds: ['para-0', 'para-1'] }],
  });
  const head = textFrames[0];
  const rear = textFrames[1];
  const lines = lineTexts(rear);
  check('head tail === 2', head.overflowContentFrom === 2, `tail=${head.overflowContentFrom}`);
  check('빈 라인 5개 + 텍스트 보존', JSON.stringify(lines) === JSON.stringify(['', '', '', '', '', '나']),
    JSON.stringify(lines));
  check('빈 라인 수 보존 (5개)', lines.filter((t) => t.length === 0).length === 5,
    `blankCount=${lines.filter((t) => t.length === 0).length}`);
}

// ═══ 5. story 선두가 엔터 라인 ═══
console.log('\n[5] story 선두 엔터 라인 — 프레임 경계');
{
  const story = '\n\n가\n나';
  const { textFrames } = buildThreadedDoc({
    contents: [story, ''],
    heights: [8, 40],
    columns: [1, 1],
    stories: [{ id: 't-lead', textFrameIds: ['para-0', 'para-1'] }],
  });
  const head = textFrames[0];
  const rear = textFrames[1];
  const lines = lineTexts(rear);
  check('head 첫 visible 라인은 story 선두 빈 라인', lineTexts(head)[0] === '',
    JSON.stringify(lineTexts(head)));
  check('head tail === 1 (두 번째 빈 라인 시작)', head.overflowContentFrom === 1,
    `tail=${head.overflowContentFrom}`);
  check('뒷 프레임 = [빈, 텍스트, 텍스트]', JSON.stringify(lines) === JSON.stringify(['', '가', '나']),
    JSON.stringify(lines));
}

// ═══ 6. 라인 구분자 위치에서 재개 ═══
console.log('\n[6] 구분자 위치 재개 — 다음 라인 시작 귀속');
{
  const story = '가\n\n나';
  const engine = layoutFrom(story, 1);
  check('contentFrom=1(구분자)에서 예외 없이 배치', true);
  check('구분자 위치 → 다음 라인(빈 라인)부터', JSON.stringify(lineTexts(engine)) === JSON.stringify(['', '나']),
    JSON.stringify(lineTexts(engine)));
}

// ═══ 7. story 끝의 엔터 라인 ═══
console.log('\n[7] story 끝 엔터 라인 — trailing \\n');
{
  const story = '가\n\n';
  const { textFrames } = buildThreadedDoc({
    contents: [story, ''],
    heights: [8, 40],
    columns: [1, 1],
    stories: [{ id: 't-trail', textFrameIds: ['para-0', 'para-1'] }],
  });
  const head = textFrames[0];
  const rear = textFrames[1];
  check('head tail === 2', head.overflowContentFrom === 2, `tail=${head.overflowContentFrom}`);
  check('뒷 프레임이 trailing 엔터 라인 2개를 보존', JSON.stringify(lineTexts(rear)) === JSON.stringify(['', '']),
    JSON.stringify(lineTexts(rear)));
  check('전부 수용 → tail 없음(-1)', rear.overflowContentFrom === -1, `tail=${rear.overflowContentFrom}`);
}

// ═══ 8. 모든 plain 오프셋 안전성 (음수 charIdx/undefined 글자 금지) ═══
console.log('\n[8] 전 오프셋 재개 — 음수 charIdx·undefined 글자 부재');
{
  const story = '가\n\n\n\n나';
  let threw = false;
  let undefinedChar = false;
  let nonZeroFirstLine = false;
  for (let offset = 0; offset <= story.length; offset++) {
    let engine;
    try {
      engine = layoutFrom(story, offset);
    } catch (err) {
      threw = true;
      console.log(`  offset=${offset} THREW: ${err.message}`);
      break;
    }
    for (const column of engine.columnContents) {
      for (const line of column) {
        for (const part of line.parts) {
          if (part.content.some((char) => typeof char !== 'string')) undefinedChar = true;
        }
      }
    }
    // offset이 소진 지점을 넘지 않으면 어떤 라인이든 배치돼야 한다 (빈 라인 포함).
    const lines = lineTexts(engine);
    if (offset < story.length && lines.length === 0) nonZeroFirstLine = true;
  }
  check('전 오프셋에서 예외 없음', !threw);
  check('전 오프셋에서 undefined 글자 없음', !undefinedChar);
  check('소진 이전 오프셋은 빈 라인이라도 배치 결과를 가진다', !nonZeroFirstLine);
}

// ═══ 9. prefix 캐시 재개점 — 빈 라인 경계 ═══
console.log('\n[9] prefix 캐시 재개점 — 빈 라인 경계');
{
  const pageEngine = PageEngine.create(
    {
      id: 'page', width: 257, height: 370, columns: 6, gap: 3,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  pageEngine.layout([{
    type: 'frame', id: 'frame-0', position: 'absolute', left: 10, top: 10, width: 237, height: 8, zIndex: 1,
    children: { id: 'para-0', type: 'text-frame', content: '가\n\n나', column: 2, gap: 3, paragraphStyle: {}, textStyle: {} },
  }]);
  const engine = pageEngine.findEngineById('para-0');
  engine.layoutText();
  const serialized = () => engine.columnContents.map((column) =>
    column.map((line) => line.parts.map((part) => part.content.join('')).join('')),
  );
  const expected = serialized();

  engine['_buildPrefixCache'](2);
  const cache = engine['_prefixCache'];
  check('prefix 재개점 = 빈 라인 시작 블록(charIdx 0)',
    cache?.startBlockIdx === 1 && cache?.startCharIdx === 0,
    JSON.stringify(cache));

  engine['_applyPrefixCache'](2);
  check('prefix 캐시 재개 배치 === 전체 재배치', JSON.stringify(serialized()) === JSON.stringify(expected),
    `${JSON.stringify(serialized())} vs ${JSON.stringify(expected)}`);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failures.length > 0) {
  console.log(`FAILURES: ${failures.join(' | ')}`);
  process.exitCode = 1;
}
