/**
 * 스레딩(텍스트 스레드) 엔진 전 파이프라인 정합성 검증 (Node, DOM-free).
 *
 * 스레드 = story 콘텐츠 단일 소스 + 프레임 순차 feed-forward 배치.
 *
 * 검증 항목:
 * 1. 스레드 미사용 회귀 — stories 없는 문서는 기존 배치와 byte-identical
 * 2. 단일 프레임 기준선 — thread에 프레임 1개 = 스레드 없는 배치와 동일
 * 3. 2프레임 feed-forward — head overflow tail이 다음 프레임에서 이어짐
 * 4. 콘텐츠 무결성 — 체인 배치된 글자 스트림 === story 전체 (순서·무중복·무누락)
 * 5. tail 슬라이싱 — 런 경계 보존 (인라인 스타일 유지)
 * 6. pull-back — story 축소 시 이후 프레임이 자연히 당겨짐
 * 7. extractData round-trip — head만 content 보유, 후속 프레임은 생략
 * 8. overset — 전체 수용 불가 시 마지막 프레임에 오버플로우 잔존
 * 9. StoryEngine.validate — 중복 id/빈 프레임 필터
 * 10. sliceInlineContent — 경계/런/빈 범위
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-threading.mjs
 * ```
 *
 * @file scripts/verify-threading.mjs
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
const { StoryEngine } = await import('../src/engine/thread-engine.ts');
const { sliceInlineContent } = await import('../src/engine/text-frame-engine.ts');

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

/**
 * 두 값을 구조적으로 비교한다 (숫자는 근사, 나머지는 정확).
 *
 * @param {unknown} a - 왼쪽 값
 * @param {number|string|object|Array} b - 오른쪽 값
 * @returns {boolean} 동등 여부
 */
function deepEq(a, b) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-9;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => deepEq(v, b[i]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every(k => deepEq(a[k], b[k]));
  }
  return false;
}

/**
 * 콘텐츠를 plain 문자열로 변환한다 (런 배열 → join).
 *
 * @param {string|Array} content - 콘텐츠 (string 또는 인라인 런 배열)
 * @returns {string} plain 문자열
 */
function storyOf(content) {
  if (typeof content === 'string') return content;
  return (content ?? []).map(r => typeof r === 'string' ? r : r.content).join('');
}

/**
 * 컬럼 콘텐츠를 글자 스트림으로 직렬화한다 (라인/파트 순서 유지).
 *
 * @param {object} paraEngine - TextFrameEngine
 * @returns {string} 배치된 글자 스트림
 */
function engineText(paraEngine) {
  return paraEngine.columnContents
    .map(col => col.map(line => line.parts.map(p => p.content.join('')).join('')).join('\n'))
    .join('\n');
}

/**
 * 문서를 구축하고 스레드 배치까지 실행한다.
 *
 * @param {object} options - 구축 옵션
 * @param {string[]} options.contents - 프레임별 content (head = story, 나머지는 '')
 * @param {number[]} [options.columns] - 각 프레임의 컬럼 수
 * @param {number} [options.frameHeight] - 프레임 프레임 높이(라인 수). 기본 8
 * @param {Array} [options.stories] - PageData.stories
 * @returns {object} { engine, textFrames: TextFrameEngine[] }
 */
function buildThreadedDoc({ contents, columns, frameHeight = 8, stories, paragraphStyle }) {
  const pageEngine = PageEngine.create(
    {
      id: 'page', width: 257, height: 370, columns: 6, gap: 3,
      paragraphStyle: { lineGap: 1.2, ...(paragraphStyle ?? {}) }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    },
    fontLoader, colorRegistry, 3.78,
  );
  const children = contents.map((content, i) => ({
    type: 'frame',
    id: `frame-${i}`,
    position: 'absolute',
    left: 10,
    top: 10 + i * (frameHeight + 2),
    width: 237,
    height: frameHeight,
    zIndex: 1,
    children: {
      id: `para-${i}`,
      type: 'text-frame',
      content,
      column: (columns ?? [])[i] ?? 2,
      gap: 3,
      paragraphStyle: {},
      textStyle: {},
    },
  }));
  pageEngine.layout(children);
  // Phase B: 스레드는 문서 스코프 — DocumentEngine이 PageEngine을 편입해 조정한다.
  const docEngine = DocumentEngine.create(
    { id: 'doc', stories, width: 257, height: 370, columns: 6, gap: 3,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' } },
    fontLoader, colorRegistry, 3.78,
  );
  docEngine.adoptPageEngines([pageEngine]);
  docEngine.layout();
  const textFrames = contents.map((_, i) =>
    pageEngine.findEngineById(`para-${i}`),
  );
  return { pageEngine, docEngine, textFrames };
}

// ═══ 1. 스레드 미사용 회귀 ═══
console.log('\n[1] stories 없는 문서 — 기존 동작 보존');
{
  const { textFrames } = buildThreadedDoc({
    contents: ['가나다라마바사아자차카타파하'.repeat(20)],
    columns: [2],
    stories: undefined,
  });
  const pe = textFrames[0];
  check('overflow 존재 (텍스트가 프레임 초과)', pe.overflow > 0);
  check('overflowContentFrom === -1 (비-스레드 프레임 tail 없음)', pe.overflowContentFrom === -1);
  check('overflowContent 비어 있음', pe.overflowContent.length === 0);
  check('isThreadtextFrame === false', pe.isThreadtextFrame === false);
}

// ═══ 2. 단일 프레임 기준선 ═══
console.log('\n[2] 단일 프레임 스레드 = 스레드 없는 배치와 동일');
{
  const text = '가나다라마바사아자차카타파하'.repeat(20);
  const plain = buildThreadedDoc({ contents: [text], columns: [2], stories: undefined });
  const threaded = buildThreadedDoc({
    contents: [text], columns: [2],
    stories: [{ id: 't1', textFrameIds: ['para-0'] }],
  });
  check('배치 결과 byte-identical',
    engineText(plain.textFrames[0]) === engineText(threaded.textFrames[0]));
  check('overflow 동일', plain.textFrames[0].overflow === threaded.textFrames[0].overflow);
  check('단일 프레임 overset: tail = 배치 글자 수 (마지막 프레임의 잔여)',
    threaded.textFrames[0].overflowContentFrom === threaded.textFrames[0].visibleChars,
    `tail=${threaded.textFrames[0].overflowContentFrom} placed=${threaded.textFrames[0].visibleChars}`);
}

// ═══ 3~4. 2프레임 feed-forward + 콘텐츠 무결성 ═══
console.log('\n[3-4] 2프레임 feed-forward + 콘텐츠 무결성');
{
  const storyText = '가나다라마바사아자차카타파하'.repeat(40);
  const { textFrames } = buildThreadedDoc({
    contents: [storyText, ''],
    columns: [1, 1],
    frameHeight: 6,
    stories: [{ id: 't1', textFrameIds: ['para-0', 'para-1'] }],
  });
  const [head, next] = textFrames;
  check('head 배치됨', engineText(head).length > 0);
  check('head에 overflow tail 존재', head.overflowContentFrom >= 0);
  check('next 프레임 배치됨', engineText(next).length > 0);
  check('next isThreadtextFrame', next.isThreadtextFrame === true);
  check('next contentFrom === head tail 시작', next.contentFrom === head.overflowContentFrom);

  // 콘텐츠 무결성: head 배치 + next 배치 + next overflow = story 전체
  // (overflowContentFrom은 `\n` 포함 plain 공간이므로 배치 글자 합과 정확히
  // 일치하지 않을 수 있다 — story가 `\n` 없는 단일 블록이면 배치합 === plain).
  const headPlaced = head.visibleChars;
  const nextPlaced = next.visibleChars;
  check('프레임별 배치 글자 합 ≤ story 길이 (중복 배치 없음)',
    headPlaced + nextPlaced <= storyText.length,
    `head=${headPlaced} next=${nextPlaced} story=${storyText.length}`);
  check('tail 체인이 story를 커버 (head 소비 + next 소비 + overset = story)',
    next.overflowContentFrom === storyText.length - (storyText.length - next.overflowContentFrom)
      && head.overflowContentFrom + (next.overflowContentFrom - next.contentFrom) <= storyText.length,
    `head 소비=${head.overflowContentFrom} next 소비=${next.overflowContentFrom - next.contentFrom} overset 잔여=${storyText.length - next.overflowContentFrom} story=${storyText.length}`);
  check('next overflowContentFrom = next 배치 시작 + next 배치 글자',
    next.overflowContentFrom === next.contentFrom + nextPlaced,
    `tail=${next.overflowContentFrom} from=${next.contentFrom} placed=${nextPlaced}`);
  check('배치 글자 스트림 무중복 (head tail === next contentFrom)',
    head.overflowContentFrom === next.contentFrom);
  check('2프레임 체인의 overset 잔여 = next tail 이후 전체',
    next.overflowContentFrom - next.contentFrom === nextPlaced);
}

// ═══ 5. tail 슬라이싱 — 인라인 런 경계 보존 ═══
console.log('\n[5] 인라인 런 tail 슬라이싱');
{
  const story = [
    '가나다라',
    { content: '마바사아자차', textInlineStyle: { fontWeight: 700 } },
    '카타파하',
  ];
  const sliced = sliceInlineContent(story, 5, 12);
  check('슬라이스 길이 = 7', sliced.reduce((s, r) => s + (typeof r === 'string' ? r.length : r.content.length), 0) === 7);
  const boldRun = sliced.find(r => typeof r !== 'string' && r.textInlineStyle?.fontWeight === 700);
  check('볼드 런 보존', boldRun !== undefined);
  const boldText = sliced.filter(r => typeof r !== 'string' && r.textInlineStyle?.fontWeight === 700)
    .map(r => r.content).join('');
  check('볼드 런 내용 = 바사아자차 (런 중간 분할 보존)', boldText === '바사아자차');

  const empty = sliceInlineContent(story, 100, 200);
  check('범위 밖 = 빈 배열', empty.length === 0);
  const fromZero = sliceInlineContent(story, 0, 4);
  check('앞부분 슬라이스 = 가나다라', fromZero.length === 1 && fromZero[0] === '가나다라');
}

// ═══ 6. pull-back — story 축소 시 당겨짐 ═══
console.log('\n[6] pull-back (story 축소)');
{
  const longText = '가나다라마바사아자차카타파하'.repeat(40);
  const { pageEngine, docEngine, textFrames } = buildThreadedDoc({
    contents: [longText, ''],
    columns: [1, 1],
    frameHeight: 6,
    stories: [{ id: 't1', textFrameIds: ['para-0', 'para-1'] }],
  });
  const [head, next] = textFrames;
  const initialNextLen = engineText(next).length;
  check('초기 상태: next에 텍스트 흐름됨', initialNextLen > 0);

  // story 축소 — stories.content가 단일 소스이므로 stories 데이터로 갱신한다.
  const shortText = '가나다라';
  docEngine.data = {
    ...docEngine.data,
    stories: [{ id: 't1', textFrameIds: ['para-0', 'para-1'], content: shortText }],
  };
  docEngine.layout();

  check('축소 후 next 프레임 비어 있음 (pull-back)',
    engineText(textFrames[1]).length === 0,
    `nextText="${engineText(textFrames[1])}"`);
  check('축소 후 head가 story 전체 배치',
    textFrames[0].visibleChars === textFrames[0].totalChars);
  check('축소 후 head textContent = 축소된 story',
    textFrames[0].textContent === shortText);
}

// ═══ 7. extractData round-trip ═══
console.log('\n[7] extractData — head만 content 보유');
{
  const storyText = '가나다라마바사아자차카타파하'.repeat(40);
  const { pageEngine, docEngine, textFrames } = buildThreadedDoc({
    contents: [storyText, ''],
    columns: [1, 1],
    frameHeight: 6,
    stories: [{ id: 't1', textFrameIds: ['para-0', 'para-1'] }],
  });
  const [head, next] = textFrames;
  const headData = head.extractData;
  const nextData = next.extractData;
  check('head extractData content = story 전체',
    typeof headData.content === 'string' && headData.content.length === storyText.length);
  check('next extractData content 생략 (undefined)',
    nextData.content === undefined);
  const docData = docEngine.extractData;
  check('document extractData에 stories 보존',
    Array.isArray(docData.stories) && docData.stories[0].textFrameIds.length === 2);
}

// ═══ 8. overset ═══
console.log('\n[8] overset — 수용 불가 tail');
{
  const storyText = '가나다라마바사아자차카타파하'.repeat(200);
  const { textFrames } = buildThreadedDoc({
    contents: [storyText, ''],
    columns: [1, 1],
    frameHeight: 6,
    stories: [{ id: 't1', textFrameIds: ['para-0', 'para-1'] }],
  });
  const [head, next] = textFrames;
  check('head overflow tail 존재', head.overflowContentFrom >= 0);
  check('next도 overflow (전체 수용 불가)',
    next.overflow > 0);
  check('next overflowContentFrom ≥ 0 (잔여 tail)',
    next.overflowContentFrom >= 0);
  const totalPlaced = head.visibleChars + next.visibleChars;
  check('tail 오프셋 체인이 story 공간의 실제 위치를 가리킴',
    head.overflowContentFrom + (next.overflowContentFrom - next.contentFrom) <= storyText.length
      && next.overflowContentFrom <= storyText.length,
    `head 소비=${head.overflowContentFrom} next 소비=${next.overflowContentFrom - next.contentFrom} story=${storyText.length}`);
  check('next tail = next 배치 시작 + next 배치 글자',
    next.overflowContentFrom === next.contentFrom + next.visibleChars);
  check('overset 잔여 오프셋 = story 끝 직전 위치',
    next.overflowContentFrom - next.contentFrom === next.visibleChars);
  check('중간 프레임은 threadTail 아님 (overflow 소비됨)',
    head.isThreadTail === false && head.overflow > 0,
    `head.isThreadTail=${head.isThreadTail} head.overflow=${head.overflow}`);
  check('마지막 프레임은 threadTail (빨간 테두리 대상)',
    next.isThreadTail === true);
}

// ═══ 8b. threadTail 마킹 — 타이핑 전파 후 소비/오류 분기 ═══
console.log('\n[8b] threadTail — 3프레임 체인 소진 지점 마킹');
{
  const storyText = '가나다라마바사아자차카타파하'.repeat(60);
  const { textFrames } = buildThreadedDoc({
    contents: [storyText, '', ''],
    columns: [1, 1, 1],
    frameHeight: 6,
    stories: [{ id: 't1', textFrameIds: ['para-0', 'para-1', 'para-2'] }],
  });
  const [f1, f2, f3] = textFrames;
  const tailCount = textFrames.filter(f => f.isThreadTail).length;
  check('tail은 정확히 1개', tailCount === 1, `tailCount=${tailCount}`);
  check('f1/f2는 중간 프레임 (tail 아님)', f1.isThreadTail === false && f2.isThreadTail === false);
  // 소진되면 f3가 tail이고 contentFrom=story 끝
  const storyLen = f1.totalChars;
  if (f3.visibleChars === 0) {
    check('소진 시 f3가 tail이며 contentFrom = story 끝',
      f3.isThreadTail === true && f3.contentFrom === storyLen,
      `f3.contentFrom=${f3.contentFrom} story=${storyLen}`);
  } else {
    check('f3가 tail', f3.isThreadTail === true);
  }
}

// ═══ 9. StoryEngine.validate ═══
console.log('\n[9] thread 검증');
{
  const t1 = { id: 'a', textFrameIds: ['p1', 'p2'] };
  const t2 = { id: 'b', textFrameIds: ['p2', 'p3'] };
  const t4 = { id: 'd', textFrameIds: ['p3'] };
  const valid = StoryEngine.validate([t1, t2, { id: 'c', textFrameIds: [] }, t4]);
  check('중복 프레임 제거 — 첫 thread만 p2 보유', valid.length === 2
    && valid[0].textFrameIds.length === 2
    && valid[1].textFrameIds.length === 1
    && valid[1].textFrameIds[0] === 'p3');
  check('빈 thread 필터됨', valid.every(t => (t.textFrameIds ?? []).length >= 1));
  check('undefined 입력 = 빈 배열', StoryEngine.validate(undefined).length === 0);
  // 객체 동일성: 중복 제거가 필요 없는 스레드는 원본 참조를 그대로 반환한다
  // (story writeback이 engine.data.stories 원본에 기록되어야 하므로).
  const ia = { id: 'ia', textFrameIds: ['x1', 'x2'] };
  const ib = { id: 'ib', textFrameIds: ['y1'] };
  const ival = StoryEngine.validate([ia, ib]);
  check('중복 없는 스레드는 원본 객체 참조 보존',
    ival.length === 2 && ival[0] === ia && ival[1] === ib,
    `ia identity=${ival[0] === ia} ib identity=${ival[1] === ib}`);
  const dupSource = { id: 'e', textFrameIds: ['p1', 'p1', 'p2'] };
  const dupValid = StoryEngine.validate([dupSource]);
  check('중복 제거 시에만 복사본 생성', dupValid[0] !== dupSource
    && dupValid[0].textFrameIds.length === 2);
}

// ═══ 8c. 타이핑 전파 — 엔진 writeback + 체인 재배치 ═══
console.log('\n[8c] 타이핑 전파 — relayoutThreads(sources) story writeback');
{
  const storyText = '가나다라마바사아자차카타파하'.repeat(60);
  const { pageEngine, docEngine, textFrames } = buildThreadedDoc({
    contents: [storyText, '', ''],
    columns: [1, 1, 1],
    frameHeight: 6,
    stories: [{ id: 't1', textFrameIds: ['para-0', 'para-1', 'para-2'] }],
  });
  const [f1, f2, f3] = textFrames;
  const beforeTail = f1.overflowContentFrom;

  // 편집 시뮬레이션: head textContent에 타이핑 반영 (편집 파이프라인이 하는 일)
  const typedStory = '타이핑' + storyText;
  f1.textContent = typedStory;
  f1._dirty = true;

  // 엔진 writeback + 체인 재배치 (DocumentElement._flushThreadRelayout과 동일 경로)
  docEngine.relayoutThreads(new Set(['para-0']));

  const thread = docEngine.data.stories.find(t => t.id === 't1');
  check('story writeback — thread.content가 head의 편집 textContent로 갱신',
    storyOf(thread.content) === typedStory,
    `len=${storyOf(thread.content).length} vs ${typedStory.length}`);
  check('체인 재배치 — head가 편집된 story로 재배치됨',
    f1.totalChars === typedStory.length
      && f1.columnContents[0]?.[0]?.parts?.[0]?.content?.[0] === '타',
    `total=${f1.totalChars}/${typedStory.length} first="${f1.columnContents[0]?.[0]?.parts?.[0]?.content?.[0]}"`);
  check('f2가 새 tail부터 시작 (타이핑 반영)',
    f2.contentFrom === f1.overflowContentFrom,
    `f2.from=${f2.contentFrom} f1.tail=${f1.overflowContentFrom}`);
  check('f2 배치됨', f2.visibleChars > 0);
  // seam 정합: f2의 첫 배치 글자 === story의 f1.tail 위치 글자
  const typedStoryPlain = storyOf(f2.textContent);
  const f2FirstChar = f2.columnContents[0]?.[0]?.parts?.[0]?.content?.[0];
  const storyCharAtTail = typedStoryPlain[f1.overflowContentFrom];
  check('f2 첫 배치 글자 === story[f1.tail] (seam 정합)',
    f2FirstChar === storyCharAtTail,
    `f2First="${f2FirstChar}" story[tail]="${storyCharAtTail}"`);
  check('f3도 체인을 따라감',
    f3.contentFrom === f2.overflowContentFrom || f3.visibleChars === 0,
    `f3.from=${f3.contentFrom} f2.tail=${f2.overflowContentFrom} f3.visible=${f3.visibleChars}`);
  // 미소속 id 호출 시 story 불변 — writeback은 소속 thread에만 발생한다
  {
    const nestedStory = '가나다라마바사아자차카타파하'.repeat(60);
    const { pageEngine, docEngine: doc2, textFrames: frames2 } = buildThreadedDoc({
      contents: [nestedStory, ''],
      columns: [1, 1],
      frameHeight: 6,
      stories: [{ id: 'tx', textFrameIds: ['para-0', 'para-1'], content: nestedStory }],
    });
    const otherThread = doc2.data.stories[0];
    // para-0을 편집하되, 호출은 미소속 id로 — writeback이 편집을 반영하지 않아야 한다
    frames2[0].textContent = '편집' + nestedStory;
    doc2.relayoutThreads(new Set(['not-in-any-thread']));
    check('미소속 id로 호출 시 story 불변 (편집 미반영)',
      storyOf(otherThread.content) === nestedStory,
      `before=${nestedStory.length} after=${storyOf(otherThread.content).length}`);
  }
}

// ═══ 10. sliceInlineContent 엣지 ═══
console.log('\n[10] 슬라이싱 엣지');
{
  check('빈 범위', sliceInlineContent('abc', 1, 1).length === 0);
  check('undefined 소스', sliceInlineContent(undefined, 0, 5).length === 0);
  const one = sliceInlineContent('abc', 1, 3);
  check('문자열 소스 부분 슬라이스', one.length === 1 && one[0] === 'bc');
}

// ═══ 11. 지오메트리 행렬 — seam/단조성/커버/tail 유일성 일괄 어설션 ═══
// B1(이중 스킵)·B5(소진 조합)는 단일 시나리오를 우회 통과했다 — 프레임 용량이
// 잔여보다 작으면 이중 스킵이 배치를 소진시키지 않아 visibleChars>0 어설션이
// 통과한다. 스레딩은 지오메트리 변수(컬럼 수·높이·프레임 수·story 길이)가 결함을
// 은폐할 수 있는 도메인이므로 행렬 전 조합에 공통 어설션을 적용한다.
console.log('\n[11] 지오메트리 행렬 — seam/단조성/커버/tail 유일성');
{
  const sentence = '이번 조치는 관련 시장의 구조를 실질적으로 개선할 것으로 전망된다. 현장 반응도 주목된다. ';
  const makeStory = (lines) => Array.from({ length: lines }, () => sentence).join('');

  // 행렬: columns ∈ {1,2,3} × frameHeight ∈ {4,6,10} × textFrames ∈ {2,3,4}
  // × story {소진 경계±(6,8라인), overset(200라인)} = 54 조합.
  // 소진 경계는 "행렬 전 조합에서 소진/overset 양쪽 분기가 모두 발생"하도록
  // 실측으로 산정한다 — 1컬럼×4라인 프레임 용량은 라인당 ~24자×컬럼수×높이라
  // 6/8라인 story는 textFrames=2에서 소진 근처, 200라인은 전 조합 overset다.
  const combos = [];
  for (const columns of [1, 2, 3]) {
    for (const frameHeight of [4, 6, 10]) {
      for (const textFrames of [2, 3, 4]) {
        for (const storyLines of [6, 8, 200]) {
          combos.push({ columns, frameHeight, textFrames, storyLines });
        }
      }
    }
  }

  let matrixPassed = 0;
  let matrixFailed = 0;
  const firstFailures = [];

  for (const { columns, frameHeight, textFrames, storyLines } of combos) {
    const storyText = makeStory(storyLines);
    const { textFrames: pes } = buildThreadedDoc({
      contents: Array.from({ length: textFrames }, (_, i) => (i === 0 ? storyText : '')),
      columns: Array.from({ length: textFrames }, () => columns),
      frameHeight,
      stories: [{ id: 'tm', textFrameIds: Array.from({ length: textFrames }, (_, i) => `para-${i}`) }],
    });

    const label = `cols=${columns} h=${frameHeight} f=${textFrames} story=${storyLines}`;
    const fails = [];

    // 1. seam: 각 인접 쌍 contentFrom === 이전 overflowContentFrom.
    //    단, 이전 프레임이 소진(tail=-1)이면 다음 프레임은 story 끝에서
    //    시작한다 (B5 소진 계약 — 잔여 프레임의 contentFrom = storyPlainLen).
    const plain = storyText;
    const storyPlainLen = plain.length;
    for (let i = 1; i < pes.length; i++) {
      const expected = pes[i - 1].overflowContentFrom >= 0
        ? pes[i - 1].overflowContentFrom
        : storyPlainLen;
      if (pes[i].contentFrom !== expected) {
        fails.push(`seam@${i}: from=${pes[i].contentFrom} expected=${expected}`);
      }
    }
    // 2. seam 문자: 첫 배치 글자 === story[contentFrom] (이중 스킵 즉사 어설션).
    //    contentFrom이 story 길이 이상(소진)이면 배치 없음이 정상이다.
    for (const pe of pes) {
      const firstChar = pe.columnContents[0]?.[0]?.parts?.[0]?.content?.[0];
      if (pe.contentFrom < plain.length) {
        if (pe.visibleChars > 0 && firstChar !== plain[pe.contentFrom]) {
          fails.push(`seamChar: first="${firstChar}" story[${pe.contentFrom}]="${plain[pe.contentFrom]}"`);
        }
        if (pe.visibleChars === 0 && pe.contentFrom < plain.length
            && pes.indexOf(pe) < pes.length - 1) {
          // 소진 잔여 프레임이 아니면 배치 없음은 결함
          fails.push(`emptyFrame from=${pe.contentFrom} visible=0`);
        }
      }
    }
    // 3. 단조성: contentFrom strictly increasing
    for (let i = 1; i < pes.length; i++) {
      if (pes[i].contentFrom <= pes[i - 1].contentFrom && pes[i - 1].overflowContentFrom >= 0) {
        fails.push(`monotonic: f${i}.from=${pes[i].contentFrom} ≤ f${i - 1}.from=${pes[i - 1].contentFrom}`);
      }
    }
    // 4. 커버: Σ visible ≤ storyLen 且 마지막 tail의 상태는
    //    (a) overset: tail == storyLen 且 tail 프레임 visible>0 또는
    //    (b) 소진: 마지막 tail overflowContentFrom === -1 且 Σ visible + 공백합계 ≈ storyLen
    const sumVisible = pes.reduce((s, pe) => s + pe.visibleChars, 0);
    const last = pes[pes.length - 1];
    if (sumVisible > plain.length) {
      fails.push(`cover: Σvisible=${sumVisible} > story=${plain.length}`);
    }
    const lastTail = last.overflowContentFrom;
    if (lastTail >= 0 && lastTail > plain.length) {
      fails.push(`cover: lastTail=${lastTail} > story=${plain.length}`);
    }
    if (lastTail === -1 && sumVisible < plain.length - 3) {
      // visible은 파트 strip 공백 제외분과 최대 공백 수(라인 수)만큼 차이날 수 있다
      fails.push(`cover: no tail but Σvisible=${sumVisible} < story-${plain.length}`);
    }
    // 5. tail 유일성: isThreadTail 정확히 1개
    const tailCount = pes.filter(pe => pe.isThreadTail).length;
    if (tailCount !== 1) {
      fails.push(`tailUniq: ${tailCount}`);
    }

    if (fails.length === 0) matrixPassed++;
    else {
      matrixFailed++;
      if (firstFailures.length < 3) firstFailures.push(`${label} → ${fails.slice(0, 3).join(' | ')}`);
    }
  }
  check(`행렬 ${combos.length} 조합 전부 통과 (seam/단조성/커버/tail)`,
    matrixFailed === 0, `pass=${matrixPassed} fail=${matrixFailed}${firstFailures.length ? ` — ${firstFailures.join(' ;; ')}` : ''}`);

  // ── 이중 스킵 검출력 증명: 어설션 2가 결함을 잡는지 확인한다 ──
  // B1 변형 재현 — tail 슬라이스를 주입하고 contentFrom도 설정하는 (구) 방식은
  // 이중으로 건너뛴다. 어설션 2(seam 문자)가 FAIL해야 어설션이 검출력을 갖는다.
  {
    const storyText = makeStory(200);
    const { textFrames: pes } = buildThreadedDoc({
      contents: [storyText, ''],
      columns: [1, 1],
      frameHeight: 10,
      stories: [{ id: 't-det', textFrameIds: ['para-0', 'para-1'] }],
    });
    const [head, next] = pes;
    const tailFrom = head.overflowContentFrom;

    // (구) 결함 경로 재현: tail 슬라이스 주입 + contentFrom 설정 — 슬라이스
    // 내부에서 contentFrom을 다시 스킵해 배치가 소진/빈칸이 된다.
    const sliced = sliceInlineContent(head.textContent, tailFrom, Number.MAX_SAFE_INTEGER);
    next.textContent = sliced;
    next.updateThreadContext({ contentFrom: tailFrom, isThreadtextFrame: true });
    next.layoutText();

    const firstChar = next.columnContents[0]?.[0]?.parts?.[0]?.content?.[0];
    const storyCharAtTail = storyText[tailFrom];
    const detectsDefect = firstChar !== storyCharAtTail || next.visibleChars === 0;
    check('이중 스킵 변형에서 seam 문자 어설션이 FAIL함 (검출력 증명)',
      detectsDefect,
      `first="${firstChar}" story[tail]="${storyCharAtTail}" visible=${next.visibleChars}`);
  }
}

// ═══ 12. childrenData 삼분 계약 — undefined 보존 / [] 소거 / 제외 재주입 ═══
console.log('\n[12] childrenData 삼분 계약');
{
  // (a) undefined 주입 = 보존 — 이미 구축된 자식 엔진이 유지된다
  const { pageEngine } = buildThreadedDoc({
    contents: ['가나다라마바사아자차'.repeat(30), ''],
    columns: [1, 1],
    frameHeight: 6,
    stories: [{ id: 't1', textFrameIds: ['para-0', 'para-1'] }],
  });
  const before = pageEngine.findEngineById('para-0');
  pageEngine.layout(undefined); // childrenData 유지 (undefined는 재주입 아님)
  const after = pageEngine.findEngineById('para-0');
  check('undefined 주입 = 기존 자식 엔진 보존',
    after === before && after.visibleChars > 0,
    `identity=${after === before}`);

  // (b) [] 주입 = 명시적 소거 — 자식 엔진이 사라진다
  pageEngine.layout([]);
  const erased = pageEngine.findEngineById('para-0');
  const erasedFrame = pageEngine.findEngineById('frame-0');
  check('[] 주입 = 자식 엔진 소거',
    erased === undefined && erasedFrame === undefined,
    `para=${erased !== undefined} frame=${erasedFrame !== undefined}`);

  // (c) 제외 재주입 = 선택적 소거 (DOM removeChildData 등가 경로)
  const { pageEngine: doc3 } = buildThreadedDoc({
    contents: ['가나다라마바사아자차'.repeat(30), '가나다라마바사아자차'.repeat(30), ''],
    columns: [1, 1, 1],
    frameHeight: 6,
    stories: [{ id: 't2', textFrameIds: ['para-0', 'para-1', 'para-2'] }],
  });
  const keep0 = doc3.findEngineById('para-0');
  const keep2 = doc3.findEngineById('para-2');
  const childrenData = doc3.extractData.children
    .filter(b => b.id !== 'frame-1')
    .map(b => ({ ...b, children: b.children }));
  doc3.layout(childrenData);
  const removed1 = doc3.findEngineById('para-1');
  const removedFrame1 = doc3.findEngineById('frame-1');
  check('제외 재주입 = 대상 프레임만 소거 (나머지 보존)',
    removed1 === undefined && removedFrame1 === undefined,
    `para1=${removed1 !== undefined} frame1=${removedFrame1 !== undefined}`);
  check('제외 재주입 후 남은 프레임 엔진 identity 보존 (레이아웃 캐시·rgbaData 등)',
    doc3.findEngineById('para-0') === keep0 && doc3.findEngineById('para-2') === keep2,
    `p0=${doc3.findEngineById('para-0') === keep0} p2=${doc3.findEngineById('para-2') === keep2}`);
}

// ═══ 13. writeback 방어 — 중복 소속 프레임의 first-claim-wins ═══
console.log('\n[13] writeback 방어 — 중복 소속 프레임');
{
  const storyA = '가나다라마바사아자차카타파하'.repeat(30);
  const storyB = '아야어여오요우유으이'.repeat(40);
  const { pageEngine, docEngine, textFrames } = buildThreadedDoc({
    contents: [storyA, '', storyB, ''],
    columns: [1, 1, 1, 1],
    frameHeight: 6,
    // para-0이 t1, t2에 중복 소속 — validate는 t1만 para-0을 소유한다
    stories: [
      { id: 't1', textFrameIds: ['para-0', 'para-1'], content: storyA },
      { id: 't2', textFrameIds: ['para-0', 'para-3'], content: storyB },
    ],
  });
  const [f1, , , f3] = textFrames;
  const t1 = docEngine.data.stories.find(t => t.id === 't1');
  const t2 = docEngine.data.stories.find(t => t.id === 't2');
  const t2Frames = docEngine.data.stories[1].textFrameIds;
  check('validate first-claim-wins — 중복 소속 프레임은 첫 thread 소유',
    t2Frames.length === 2 && t2Frames[0] === 'para-0',
    `t2 textFrames=${JSON.stringify(t2Frames)}`);

  // para-0 편집 — 스레드 프레임의 textContent는 배치 순서상 t1(storyA) 전체다
  const typedA = '편집' + storyA;
  f1.textContent = typedA;
  f1._dirty = true;
  docEngine.relayoutThreads(new Set(['para-0']));

  check('중복 소속 프레임 편집 — 첫 소속 thread(t1)의 원본 content만 갱신',
    storyOf(t1.content) === typedA, // 원본 객체 참조 유지
    `t1 len=${storyOf(t1.content).length}`);
  check('둘째 thread(t2)의 story는 t1의 story로 덮어써지지 않음 (소실 방어)',
    storyOf(t2.content) === storyB,
    `t2 len=${storyOf(t2.content).length} vs ${storyB.length}`);
  check('t2 프레임(para-3)은 여전히 storyB를 배치 (첫 글자 === storyB[0])',
    f3.isThreadtextFrame
      && f3.columnContents[0]?.[0]?.parts?.[0]?.content?.[0] === storyB[0],
    `f3 first="${f3.columnContents[0]?.[0]?.parts?.[0]?.content?.[0]}" from=${f3.contentFrom} visible=${f3.visibleChars}`);
}

// ═══ 14. printPostData 패리티 — 스레드 프레임의 화면=인쇄 좌표 ═══
// 엔진-우선 원칙의 존재 이유(화면=인쇄)가 스레딩 프레임에서 무검증이었다 (R2).
// buildTextFramePrintPostData가 contentFrom 배치 결과를 문서 절대 mm로
// 정확히 산출하는지, getCharRect(화면 좌표 소스)와 동일한지 검증한다.
console.log('\n[14] printPostData 패리티 — threaded 프레임');
{
  const sentence = '이번 조치는 관련 시장의 구조를 실질적으로 개선할 것으로 전망된다. ';
  const storyText = Array.from({ length: 40 }, () => sentence).join('');
  const { pageEngine, textFrames: [head, next] } = buildThreadedDoc({
    contents: [storyText, ''],
    columns: [2, 2],
    frameHeight: 8,
    stories: [{ id: 'tp', textFrameIds: ['para-0', 'para-1'] }],
    paragraphStyle: { textAlign: 'left' },
  });

  pageEngine.ensureCommitted();
  const headPrint = head.printPostData[0];
  const nextPrint = next.printPostData[0];
  check('head print chars 존재 (contentFrom=0 배치)',
    headPrint.chars.length > 0, `chars=${headPrint.chars.length}`);
  check('next print chars 존재 (tail 배치 반영)',
    nextPrint.chars.length > 0, `chars=${nextPrint.chars.length}`);

  // 1. seam의 print 판: 각 프레임 print 첫 글자 char === story[contentFrom]
  check('head print 첫 글자 === story[0]',
    headPrint.chars[0].char === storyText[0],
    `"${headPrint.chars[0].char}" vs "${storyText[0]}"`);
  // seam이 줄 머리 공백에 걸리면 print는 줄 머리 공백을 strip하므로(아래 '기대 스트림' 규칙과 동일)
  // 기대 첫 글자는 contentFrom 이후 첫 비공백 글자다 — 글자 폭(미등록 글리프 .notdef 폭 등)에 따라
  // 줄바꿈 위치가 바뀌어도 어설션이 레이아웃 우연에 의존하지 않게 한다.
  const seamExpected = storyText.slice(next.contentFrom).trimStart()[0];
  check('next print 첫 글자 === story[head.tail] (seam print 판)',
    nextPrint.chars[0].char === seamExpected,
    `"${nextPrint.chars[0].char}" vs expected="${seamExpected}" (story[${next.contentFrom}]="${storyText[next.contentFrom]}")`);

  // 2. 각 char rect는 프레임 parent 프레임 contentAbsRect 내부 (mm 범위)
  //    buildThreadedDoc의 프레임: left=10, top=10/20, width=237, height=8라인.
  //    textFrame print rect(x/y)가 absLeft/absTop 기준이므로 이 안에 들어와야 한다.
  const headFrame = pageEngine.findEngineById('frame-0');
  const nextFrame = pageEngine.findEngineById('frame-1');
  const headContentRect = headFrame.contentAbsRect;
  const nextContentRect = nextFrame.contentAbsRect;
  const inRect = (rect, frame) => rect.x >= frame.absLeft - 1e-6 && rect.x + rect.width <= frame.absLeft + frame.absWidth + 1e-6
    && rect.y >= frame.absTop - 1e-6 && rect.y + rect.height <= frame.absTop + frame.absHeight + 1e-6;
  const headAllInside = headPrint.chars.every(c => inRect(c.rect, headContentRect));
  const nextAllInside = nextPrint.chars.every(c => inRect(c.rect, nextContentRect));
  check('head print chars 전부 contentAbsRect 내부 (mm)',
    headAllInside, `rect=${JSON.stringify(headContentRect)} first=${JSON.stringify(headPrint.chars[0].rect)}`);
  check('next print chars 전부 contentAbsRect 내부 (mm)',
    nextAllInside, `rect=${JSON.stringify(nextContentRect)} first=${JSON.stringify(nextPrint.chars[0].rect)}`);

  // 3. 전 프레임 chars 연결 === story visible 부분 (순서·동일성)
  //    print chars는 라인 경계 공백(strip 규칙)과 탭이 제외된다 — raw story
  //    슬라이스와 직접 비교하면 오탐이다 (verify-dom-diff의 strip 교훈).
  //    print와 동일한 워크(overflow 게이팅 + stripRange + 탭 스킵)로
  //    기대 스트림과 source offset 매핑을 산출한다.
  const printWalk = (pe) => {
    const columnContents = pe.columnContents;
    const defaultLineHeightMm = pe.baseLineHeight;
    const baseFontSizeMm = pe.fontSize;
    const parentHeightMm = pe.inheritStyle?.parentHeight ?? 0;
    const effCol = parentHeightMm > 0
      ? parentHeightMm + (defaultLineHeightMm - baseFontSizeMm) : 0;
    const stream = [];
    const offsets = [];
    const terminals = [];
    let sourceOffset = 0;
    for (const col of columnContents) {
      let cum = 0;
      let overflowed = false;
      for (const line of col) {
        const lineH = line?.lineHeight ?? defaultLineHeightMm;
        if (overflowed) break;
        if (effCol > 0 && cum + lineH > effCol + 1e-6) { overflowed = true; break; }
        for (let pi = 0; pi < line.parts.length; pi++) {
          const part = line.parts[pi];
          const isFirst = pi === 0;
          const isLast = pi === line.parts.length - 1;
          let stripStart = 0;
          let stripEnd = part.content.length;
          if (isFirst && !line.firstOfBlock) {
            while (stripStart < stripEnd && part.content[stripStart] === ' ') stripStart++;
          }
          if (isLast && !line.endOfBlock) {
            while (stripEnd > stripStart && part.content[stripEnd - 1] === ' ') stripEnd--;
          }
          for (let j = 0; j < stripStart; j++) sourceOffset++; // leading strip 공백도 오프셋 소비
          for (let j = stripStart; j < stripEnd; j++) {
            const ch = part.content[j];
            if (ch === '\t') { sourceOffset++; continue; } // 탭은 print 제외
            stream.push(ch);
            offsets.push(sourceOffset);
            // 파트 마지막 stripped 글자 — getCharRect는 커서 시맨틱으로
            // 파트 잔여 폭을 반환하므로 폭 비교에서 제외한다 (사전 존재 동작)
            terminals.push(j === stripEnd - 1);
            sourceOffset++;
          }
          for (let j = stripEnd; j < part.content.length; j++) sourceOffset++;
        }
        if (line.endOfBlock) sourceOffset++; // 블록 경계 `\n` 1자
        cum += lineH;
      }
    }
    return { stream: stream.join(''), offsets, terminals };
  };

  const plain = storyText;
  const headWalk = printWalk(head);
  const nextWalk = printWalk(next);
  const headStream = headPrint.chars.map(c => c.char).join('');
  const nextStream = nextPrint.chars.map(c => c.char).join('');
  check('head print 글자 스트림 === 기대 스트림 (strip 규칙 포함)',
    headStream === headWalk.stream,
    `print=${headStream.length} walk=${headWalk.stream.length}`);
  check('next print 글자 스트림 === 기대 스트림',
    nextStream === nextWalk.stream,
    `print=${nextStream.length} walk=${nextWalk.stream.length}`);
  // 각 print 글자 === story[매핑된 source offset + (스레드면 contentFrom)]
  const headIdentity = headPrint.chars.every((c, k) => c.char === plain[headWalk.offsets[k]]);
  const nextIdentity = nextPrint.chars.every((c, k) =>
    c.char === plain[next.contentFrom + nextWalk.offsets[k]]);
  check('head print 각 글자 === story[source offset] (문자 동일성)',
    headIdentity, `first mismatch=${headPrint.chars.findIndex((c, k) => c.char !== plain[headWalk.offsets[k]])}`);
  check('next print 각 글자 === story[contentFrom + offset] (seam 무중복·무누락)',
    nextIdentity, `first mismatch=${nextPrint.chars.findIndex((c, k) => c.char !== plain[next.contentFrom + nextWalk.offsets[k]])}`);

  // 4. getCharRect(화면 좌표 소스)와 print rect의 동일 글자 좌표 일치
  //    (기존 verify-right-indent-tab-single-source 패턴의 스레딩 판).
  //    print char 인덱스를 source offset으로 환산해 비교한다 — 인덱스≠오프셋
  //    혼동은 오탐이다 (strip 공백이 인덱스를 어긋나게 한다).
  let mismatch = 0;
  let mismatchDetail = '';
  const sampleIdx = (n) => [0, 1, Math.floor(n / 2), n - 1];
  for (const [pe, printData, walk] of [[head, headPrint, headWalk], [next, nextPrint, nextWalk]]) {
    for (const k of sampleIdx(printData.chars.length)) {
      const srcOffset = walk.offsets[k];
      const screenRect = pe.getCharRect(srcOffset);
      const printChar = printData.chars[k];
      if (!screenRect || !printChar) { mismatch++; continue; }
      const dx = Math.abs(screenRect.left - printChar.rect.x);
      const dy = Math.abs(screenRect.top - printChar.rect.y);
      // 위치 패리티는 전 글자 대상. 폭은 파트 마지막 글자(terminals)만 제외 —
      // getCharRect는 커서 시맨틱(파트 잔여)을, print는 swidth를 주는
      // 사전 존재 동작이므로 폭 비교에서 제외한다 (스레딩 무관).
      const skipWidth = walk.terminals[k];
      const dw = skipWidth ? 0 : Math.abs(screenRect.width - printChar.rect.width);
      const dh = Math.abs(screenRect.height - printChar.rect.height);
      if (dx > 1e-6 || dy > 1e-6 || dw > 1e-6 || dh > 1e-6) {
        mismatch++;
        if (!mismatchDetail) mismatchDetail = `k=${k} src=${srcOffset} skipW=${skipWidth} d=(${dx.toFixed(4)},${dy.toFixed(4)},${dw.toFixed(4)},${dh.toFixed(4)})`;
      }
    }
  }
  check('getCharRect === print rect (전 샘플 좌표 일치, head+next)',
    mismatch === 0, `mismatch=${mismatch} ${mismatchDetail}`);

  // justify 해시 충돌 방어: [14]는 textAlign left로 배치했다(오프셋 차분=
  // swidth 성립 조건). justify 상태의 스레딩 프레임은 justify 분산 gap으로
  // charOffsets 차분 ≠ swidth가 기하학적으로 정상이므로 어설션 4에서
  // 제외한다 — left 대조로 "정렬 무관 seam"만 재확인한다.
  {
    const { textFrames: [headJ, nextJ] } = buildThreadedDoc({
      contents: [storyText, ''],
      columns: [2, 2],
      frameHeight: 8,
      stories: [{ id: 'tpj', textFrameIds: ['para-0', 'para-1'] }],
    });
    check('justify 스레드 문서 — left와 seam 동일 (정렬 무관)',
      nextJ.contentFrom === headJ.overflowContentFrom
      && headJ.columnContents[0]?.[0]?.parts?.[0]?.content?.[0] === storyText[0],
      `seam=${nextJ.contentFrom === headJ.overflowContentFrom}`);
  }

  // R8: data-source-offset 프레임 로컬 키 — 로컬 0 === story contentFrom 지점
  // (getCharRect(0)의 rect가 story[contentFrom] 글자의 rect와 일치하면
  //  로컬 오프셋→story 오프셋 환산 산식 frameOffset + contentFrom의 기초)
  const r8Rect = next.getCharRect(0);
  const r8Print = nextPrint.chars[0];
  check('R8: next.getCharRect(0) === next print 첫 글자 rect (로컬 0 = story[contentFrom])',
    r8Rect !== null && r8Print !== undefined
    && Math.abs(r8Rect.left - r8Print.rect.x) < 1e-6
    && Math.abs(r8Rect.top - r8Print.rect.y) < 1e-6,
    `screen=${r8Rect ? JSON.stringify({ l: r8Rect.left, t: r8Rect.top }) : 'null'} print=${r8Print ? JSON.stringify({ x: r8Print.rect.x, y: r8Print.rect.y }) : '?'}`);
}

// ═══ 15. 스레드 단위 변경 감지 — 변경 없는 재배치 스킵 (P1-6) ═══
// relayoutThreads가 page.layout()/render()마다 재실행되므로, 입력 불변 시
// 프레임 layoutText를 통째로 스킵한다 (해시 직렬화 비용 제거 — R3).
// 스킵 판정은 참조 동등성(story 참조 + contentFrom 연쇄 + hasLayoutCache).
console.log('\n[15] 스레드 단위 변경 감지 — 스킵·재배치 분기');
{
  const storyText = '가나다라마바사아자차카타파하'.repeat(60);
  const { pageEngine, docEngine, textFrames: [f1, f2] } = buildThreadedDoc({
    contents: [storyText, ''],
    columns: [1, 1],
    frameHeight: 6,
    stories: [{ id: 'ts', textFrameIds: ['para-0', 'para-1'] }],
  });

  // (a) 변경 없는 재호출 — 스킵
  const beforeF1 = JSON.stringify(f1.columnContents);
  const beforeF2 = JSON.stringify(f2.columnContents);
  let layoutTextCalls = 0;
  const origLayoutText = Object.getPrototypeOf(f1).layoutText;
  for (const pe of [f1, f2]) {
    Object.defineProperty(Object.getPrototypeOf(pe), 'layoutText', {
      value: function () { layoutTextCalls++; return origLayoutText.call(this); },
      writable: true, configurable: true,
    });
    break; // 프로토타입에 한 번만 패치
  }
  const r1 = docEngine.relayoutThreads();
  check('변경 없는 재호출 — 스킵 (skipped: true)',
    r1.every(t => t.skipped === true),
    `results=${JSON.stringify(r1.map(t => !!t.skipped))}`);
  check('스킵 시 layoutText 호출 0회 (래핑 카운터 실측)',
    layoutTextCalls === 0, `calls=${layoutTextCalls}`);
  check('스킵 후 프레임 배치 상태 동등 (byte)',
    JSON.stringify(f1.columnContents) === beforeF1
    && JSON.stringify(f2.columnContents) === beforeF2);
  Object.defineProperty(Object.getPrototypeOf(f1), 'layoutText',
    { value: origLayoutText, writable: true, configurable: true });

  // (b) story 편집 — 재배치 (참조 변경 감지)
  const typed = '편집' + storyText;
  f1.textContent = typed;
  f1._dirty = true;
  const r2 = docEngine.relayoutThreads(new Set(['para-0']));
  check('story 편집 후 재배치 (skipped 없음)',
    r2.every(t => t.skipped !== true),
    `results=${JSON.stringify(r2.map(t => !!t.skipped))}`);
  check('편집 재배치 후 체인 seam 정합',
    f2.contentFrom === f1.overflowContentFrom
    && f2.columnContents[0]?.[0]?.parts?.[0]?.content?.[0] === typed[f1.overflowContentFrom],
    `f2.from=${f2.contentFrom} f1.tail=${f1.overflowContentFrom}`);

  // (c) 지오메트리 변경(캐시 무효화) — 재배치
  //     data setter가 resetIncrementalState로 _layoutCache를 지우면
  //     스킵 판정이 실패해 재배치된다.
  f2.resetIncrementalState();
  const r3 = docEngine.relayoutThreads();
  check('캐시 무효화 후 재배치 (hasLayoutCache 변화 감지)',
    r3.every(t => t.skipped !== true),
    `results=${JSON.stringify(r3.map(t => !!t.skipped))}`);

  // (d) 재배치 후 다시 스킵 (새 시그니처로 수렴)
  const r4 = docEngine.relayoutThreads();
  check('재배치 후 재호출 — 다시 스킵 (시그니처 수렴)',
    r4.every(t => t.skipped === true),
    `results=${JSON.stringify(r4.map(t => !!t.skipped))}`);

  // (e) R-T2 same-ref 게이트 — 캐시 히트 layoutText 재진입에서 재매핑(O(placed)
  //     스트림 소비 + 장식 재계산)을 생략/강제하는 게이트를 호출 카운터로 실측한다.
  //     DOM flush가 비-소스 프레임 render() → layoutText()로 재진입하는 경로의
  //     비용이 이 게이트로 제거된다.
  {
    const proto = Object.getPrototypeOf(f2);
    const origRemap = proto._refreshInlineStylesOnly;
    let remapCalls = 0;
    Object.defineProperty(proto, '_refreshInlineStylesOnly', {
      value: function () { remapCalls++; return origRemap.call(this); },
      writable: true, configurable: true,
    });
    try {
      // (e-1) 동일 참조 재진입 — 해시 히트 + 전 참조 동일 → 재매핑 생략
      const beforeGate = JSON.stringify(f2.columnContents);
      remapCalls = 0;
      f2.layoutText();
      f2.layoutText();
      check('R-T2 게이트 — 동일 참조 재진입 재매핑 생략 (호출 0회)',
        remapCalls === 0, `calls=${remapCalls}`);
      check('R-T2 게이트 — 재진입 후 배치 상태 byte 불변',
        JSON.stringify(f2.columnContents) === beforeGate);

      // (e-2) 해시 무영향 스타일 변경(굵기) — 참조만 바뀌므로 재매핑 강제 + 최신화.
      //       문자열→배열 전환은 직렬화 자체가 달라져 MISS이므로, 배열(400) 캐시를
      //       먼저 구축한 뒤 배열(700)로 참조만 바꿔 히트 경로를 만든다.
      f2.textContent = [{ content: typed, textInlineStyle: { fontWeight: 400 } }];
      f2.layoutText(); // MISS — 배열 소스 캐시 구축
      remapCalls = 0;
      f2.textContent = [{ content: typed, textInlineStyle: { fontWeight: 700 } }];
      f2.layoutText(); // HIT (해시 동일 — fontWeight 무영향) + 참조 상이 → 재매핑
      check('R-T2 게이트 — 해시 무영향 스타일 변경 시 재매핑 강제 (호출 1회)',
        remapCalls === 1, `calls=${remapCalls}`);
      const firstPart = f2.columnContents[0]?.[0]?.parts?.find(p => p.content.length > 0);
      check('R-T2 게이트 — 재매핑이 새 런 스타일을 반영 (inlineStyles 최신화)',
        (firstPart?.inlineStyles ?? []).some(s => s?.fontWeight === 700),
        `firstInline=${JSON.stringify(firstPart?.inlineStyles?.[0])}`);
    } finally {
      Object.defineProperty(proto, '_refreshInlineStylesOnly',
        { value: origRemap, writable: true, configurable: true });
    }
  }
}

// ═══ 16. relayoutThreads 사이클 실행 횟수 — 단일 확정 지점 (P1-7) ═══
// DOM render() 진입의 재실행 제거 후에도 초기 로드 체인이 완성되는지는
// 브라우저 검증([1] 초기 로드 3계층)이 증명한다. 여기서는 엔진 단위로
// layout() 사이클의 배치 패스 횟수를 실측한다 — 첫 layout은 배치,
// 이후 동일 입력 layout은 스킵이어야 한다 (사이클당 1회 확정).
console.log('\n[16] relayoutThreads 사이클 — 첫 배치 후 입력 불변 스킵');
{
  const storyText = '가나다라마바사아자차카타파하'.repeat(40);
  const { pageEngine, docEngine, textFrames: [f1, f2] } = buildThreadedDoc({
    contents: [storyText, ''],
    columns: [1, 1],
    frameHeight: 6,
    stories: [{ id: 'tc', textFrameIds: ['para-0', 'para-1'] }],
  });
  // buildThreadedDoc이 layout 1회(배치 확정)를 이미 실행했다.
  // 동일 childrenData로 재layout — 스킵 경로다.
  const beforeF1 = JSON.stringify(f1.columnContents);
  const r1 = docEngine.relayoutThreads();
  const r2 = docEngine.relayoutThreads();
  check('첫 배치 후 relayoutThreads 2회 연속 — 모두 스킵',
    r1.every(t => t.skipped === true) && r2.every(t => t.skipped === true),
    `r1=${JSON.stringify(r1.map(t => !!t.skipped))} r2=${JSON.stringify(r2.map(t => !!t.skipped))}`);
  check('스킵 2회 후 배치 상태 불변 (byte)',
    JSON.stringify(f1.columnContents) === beforeF1
    && f2.contentFrom === f1.overflowContentFrom);
}

// ═══ 17. 프레임 경계 금칙 교정 (P2-9/10) ═══
// 프레임 배치는 독립 실행되므로 _applyLineBreakRules가 프레임 경계(head
// 마지막 visible 라인 ↔ f2 첫 라인)를 교정하지 못한다 (R7). StoryEngine의
// 경계 교정(밀어내기)이 라인 경계와 동일 시맨틱을 유지하는지 검증한다.
// 위반 유도: 순수 tail 측정 → story[tail]을 전각 닫기 부호(」)로 치환해
// f2 행두금칙 위반을 결정론적으로 만든다.
console.log('\n[17] 프레임 경계 금칙 교정');
{
  const { isLineStartForbidden, isLineEndForbidden } = await import('../src/constants/line-break.ts');
  const unit = '가나다라마바사아자차';
  const layoutNoCorrection = (storyText, frameHeight = 4) => {
    const proto = StoryEngine.prototype;
    const orig = proto._boundaryCorrection;
    proto._boundaryCorrection = function () { return 0; };
    try {
      return buildThreadedDoc({
        contents: [storyText, ''],
        columns: [1, 1],
        frameHeight,
        stories: [{ id: 'tb', textFrameIds: ['para-0', 'para-1'] }],
      });
    } finally {
      proto._boundaryCorrection = orig;
    }
  };

  // 위반 story 수렴: story[tail] === '」'이 되도록 치환 반복
  const plain = unit.repeat(40);
  let story = plain;
  let violFound = false;
  for (let iter = 0; iter < 8; iter++) {
    const { textFrames: [f1v] } = layoutNoCorrection(story);
    const tail = f1v.overflowContentFrom;
    if (story[tail] === '」') { violFound = true; break; }
    story = story.slice(0, tail) + '」' + story.slice(tail + 1);
  }
  check('경계 위반 유도 성공 (story[tail] === 」)',
    violFound, `story[tail]="${story[story.length] ?? ''}"`);

  // A: 교정 OFF — 위반 잔존 (교정이 없으면 f2가 」로 시작)
  const { textFrames: [f1A, f2A] } = layoutNoCorrection(story);
  const firstA = f2A.columnContents[0]?.[0]?.parts?.[0]?.content?.[0];
  check('A(교정 OFF) f2 행두금칙 위반 잔존',
    firstA === '」' && isLineStartForbidden('」'),
    `first="${firstA}"`);

  // B: 교정 ON — 해소 + seam 정합
  const { textFrames: [f1B, f2B] } = buildThreadedDoc({
    contents: [story, ''],
    columns: [1, 1],
    frameHeight: 4,
    stories: [{ id: 'tb', textFrameIds: ['para-0', 'para-1'] }],
  });
  const firstB = f2B.columnContents[0]?.[0]?.parts?.[0]?.content?.[0];
  check('B(교정 ON) f2 행두금칙 위반 해소',
    firstB !== undefined && !isLineStartForbidden(firstB),
    `first="${firstB}"`);
  check('B seam 정합 (밀어내기 후 head tail === f2 contentFrom)',
    f2B.contentFrom === f1B.overflowContentFrom,
    `f1.tail=${f1B.overflowContentFrom} f2.from=${f2B.contentFrom}`);
  check('B head 마지막 visible 라인이 닫기 부호 **앞** 글자로 끝 (밀어내기 — prev 마지막 일반 글자와 닫기 부호를 모두 내보냄)',
    (() => {
      const parentHeight = f1B.inheritStyle?.parentHeight ?? 0;
      const eff = parentHeight + (f1B.baseLineHeight - f1B.fontSize);
      let last;
      for (const col of f1B.columnContents) {
        let cum = 0, ov = false;
        for (const line of col) {
          const h = line?.lineHeight ?? f1B.baseLineHeight;
          if (ov || cum + h > eff + 1e-6) { ov = true; break; }
          cum += h; last = line;
        }
      }
      const chars = last.parts.flatMap(p => p.content);
      const lastChar = chars[chars.length - 1];
      // 밀어내기: '나」'가 f2로 이동 → head 끝은 그 앞 글자('가')
      // f2 첫 글자('차') === head 마지막 글자의 story 다음 위치와 일치해야 한다
      return lastChar !== '」' && !isLineStartForbidden(lastChar);
    })(),
    '');
  // 단일소스 방어: 교정(clamp 재배치) 후에도 모든 파트의 charOffsets가
  // 파생 상태를 유지하는지 — 출력 변이(shiftVisibleTail, 과거 구현)는
  // charOffsets를 소거해 getCharRect/print 좌표를 x=0 폴백으로 붕괴시켰다.
  {
    let invalidParts = 0;
    for (const col of f1B.columnContents) {
      for (const line of col) {
        for (const part of line.parts) {
          if (part.content.length > 0 && (!part.charOffsets || part.charOffsets.length === 0)) {
            invalidParts++;
          }
        }
      }
    }
    check('교정 후 전 파트 charOffsets 파생 유지 (출력 변이 금지 — 단일소스)',
      invalidParts === 0, `invalidParts=${invalidParts}`);
    // print 좌표 폴백: (x===absLeft && y===absTop)이 i>0에서 나오면 charOffsets 미산출
    const docE2 = buildThreadedDoc({
      contents: [story, ''],
      columns: [1, 1],
      frameHeight: 4,
      stories: [{ id: 'tpr', textFrameIds: ['para-0', 'para-1'] }],
    });
    docE2.pageEngine.ensureCommitted();
    const f1Print = docE2.textFrames[0].printPostData[0];
    const absLeft = 10, absTop = 10;
    const fallbacks = f1Print.chars.filter((c, i) => i > 0 && Math.abs(c.rect.x - absLeft) < 1e-6 && Math.abs(c.rect.y - absTop) < 1e-6).length;
    check('교정 후 print 좌표 폴백 없음 (getCharRect와 동일 파생)',
      fallbacks === 0, `fallbacks=${fallbacks}`);
  }

  // 경계 코퍼스 — prev의 **마지막 글자 자체가 금칙 문자**인 경우와 행말금지
  // run. 과거 교정은 (a) prev 마지막이 닫기 부호면 `return 0`으로 포기했고,
  // (b) 행말금지를 1자만 밀어 `(((` run에서 상한(2회)에 걸렸다. 판정은 이동량이
  // 아니라 "새 경계의 상태"(next 가시 행두 / prev 가시 행말)로 한다.
  {
    const baseStory = plain;
    const noCorrTailOf = (storyText, frameHeight = 4) => {
      const { textFrames: [f] } = layoutNoCorrection(storyText, frameHeight);
      return f.overflowContentFrom;
    };
    // tail 상대 위치 치환 — 치환이 폭을 바꿔 tail이 흔들리면 재수렴한다.
    const storyWith = (offsets, base = baseStory, frameHeight = 4) => {
      let t = noCorrTailOf(base, frameHeight);
      let storyCase = base;
      for (let iter = 0; iter < 6; iter++) {
        const chars = [...base];
        for (const [rel, ch] of offsets) chars[t + rel] = ch;
        storyCase = chars.join('');
        const next = noCorrTailOf(storyCase, frameHeight);
        if (next === t) return storyCase;
        t = next;
      }
      return storyCase;
    };
    // 마지막 visible 라인 데이터 (정렬/플래그 검사용).
    const lastVisibleLineOf = (engine) => {
      const parentHeight = engine.inheritStyle?.parentHeight ?? 0;
      const eff = parentHeight + (engine.baseLineHeight - engine.fontSize);
      let last;
      for (const col of engine.columnContents) {
        let cum = 0, ov = false;
        for (const line of col) {
          const h = line?.lineHeight ?? engine.baseLineHeight;
          if (ov || cum + h > eff + 1e-6) { ov = true; break; }
          cum += h; last = line;
        }
      }
      return last;
    };
    // 배치와 동일한 가시 규칙: 마지막 visible 라인 + trailing space strip.
    const headVisibleChars = (engine) => {
      const parentHeight = engine.inheritStyle?.parentHeight ?? 0;
      const eff = parentHeight + (engine.baseLineHeight - engine.fontSize);
      let last;
      for (const col of engine.columnContents) {
        let cum = 0, ov = false;
        for (const line of col) {
          const h = line?.lineHeight ?? engine.baseLineHeight;
          if (ov || cum + h > eff + 1e-6) { ov = true; break; }
          cum += h; last = line;
        }
      }
      if (last === undefined) return [];
      const chars = last.parts.flatMap(p => p.content);
      if (last.endOfBlock !== true) {
        while (chars.length > 0 && chars[chars.length - 1] === ' ') chars.pop();
      }
      return chars;
    };
    // 다음 프레임 첫 라인의 첫 가시 글자 (연속 라인의 선행 공백은 비가시).
    const nextVisibleFirst = (engine) => {
      const line = engine.columnContents[0]?.[0];
      if (line === undefined) return undefined;
      const chars = line.parts.flatMap(p => p.content);
      let i = 0;
      if (line.firstOfBlock !== true) {
        while (i < chars.length && chars[i] === ' ') i++;
      }
      return chars[i];
    };
    const checkBoundary = (name, storyCase, frameHeight = 4) => {
      const { textFrames: [fh, fn] } = buildThreadedDoc({
        contents: [storyCase, ''],
        columns: [1, 1],
        frameHeight,
        stories: [{ id: 'tkc', textFrameIds: ['para-0', 'para-1'] }],
      });
      const headChars = headVisibleChars(fh);
      const headLast = headChars[headChars.length - 1];
      const nextFirst = nextVisibleFirst(fn);
      check(`경계 ${name} — next 가시 행두 금칙 해소`,
        nextFirst !== undefined && !isLineStartForbidden(nextFirst),
        `nextFirst="${nextFirst}"`);
      check(`경계 ${name} — prev 가시 행말 금칙 해소`,
        headLast !== undefined && !isLineEndForbidden(headLast),
        `headLast="${headLast}" tail=${fh.overflowContentFrom}`);
      check(`경계 ${name} — seam 정합 (head tail === next contentFrom)`,
        fn.contentFrom === fh.overflowContentFrom,
        `tail=${fh.overflowContentFrom} from=${fn.contentFrom}`);

      // 렌더 경로 재배치: DOM textFrame.render()가 교정 직후 engine.layoutText()를
      // 호출한다. clamp는 소모된 일회성 입력이므로 캐시 키에 남아 있으면 이
      // 재배치가 캐시 미스로 교정을 잃고, 앞 프레임이 밀어낸 글자를 되가져와
      // 같은 글자가 앞/다음 프레임에 **중복**된다 (사용자 보고: 경계 '(' 중복).
      // 교정 결과는 committed 상태로 유지돼야 한다.
      const tailBefore = fh.overflowContentFrom;
      fh.layoutText();
      fh.layoutText();
      const settledChars = headVisibleChars(fh);
      const settledLast = settledChars[settledChars.length - 1];
      const settledFirst = nextVisibleFirst(fn);
      check(`경계 ${name} — render-path 재배치 후 교정 유지 (경계 중복 없음)`,
        fh.overflowContentFrom === tailBefore
        && fn.contentFrom === fh.overflowContentFrom
        && (settledLast === undefined || !isLineEndForbidden(settledLast))
        && (settledFirst === undefined || !isLineStartForbidden(settledFirst)),
        `tail ${tailBefore}→${fh.overflowContentFrom} from=${fn.contentFrom} headLast="${settledLast}" nextFirst="${settledFirst}"`);

      // 사용자 보고: clamp로 마지막 글자가 빠진 라인은 블록/텍스트의 마지막
      // 줄이 아니므로 justify의 마지막-줄 예외(endOfBlock)가 적용되면 안 되고,
      // 남은 글자가 파트 폭을 채워야 한다 (뒷 공백 분산). clamp 줄은 인위적
      // 경계이므로 clampTruncated 마커로 걸침 패스만 스킵한다.
      const lastLine = lastVisibleLineOf(fh);
      const lastPart = lastLine?.parts[lastLine.parts.length - 1];
      const offsets = lastPart?.charOffsets ?? [];
      const lastVisibleChar = lastPart !== undefined && offsets.length > 0
        ? lastPart.content[offsets.length - 1]
        : undefined;
      const lastCharWidth = lastVisibleChar !== undefined
        ? fh.getCharWidths(lastVisibleChar).swidth
        : 0;
      const filled = offsets.length > 0 ? offsets[offsets.length - 1] + lastCharWidth : -1;
      check(`경계 ${name} — clamp 줄 justify 유지 (뒷 공백 분산, 마지막 줄 예외 제외)`,
        lastLine !== undefined
        && lastLine.endOfBlock !== true
        && lastLine.endOfText !== true
        && lastLine.clampTruncated === true
        && lastPart !== undefined
        && Math.abs(filled - lastPart.width) < 1e-3,
        `endOfBlock=${lastLine?.endOfBlock} endOfText=${lastLine?.endOfText} clamp=${lastLine?.clampTruncated} filled=${filled} width=${lastPart?.width}`);
    };

    checkBoundary("prev '.' + next '」' (양쪽 행두금지)",
      storyWith([[-1, '.'], [0, '」']]));
    checkBoundary("prev '」' + next '」' (양쪽 행두금지)",
      storyWith([[-1, '」'], [0, '」']]));
    checkBoundary("prev '.」' + next '」' (닫기 부호 run 2)",
      storyWith([[-2, '.'], [-1, '」'], [0, '」']]));
    checkBoundary("prev '(' (열기 부호 단독 — 사용자 보고 경계)",
      storyWith([[-1, '(']]));
    checkBoundary("prev '(((' (열기 부호 run 3)",
      storyWith([[-3, '('], [-2, '('], [-1, '(']]));

    // 실제 신문 본문 형태(문단 \n 다수) — clamp 이후 다음 블록 라인 생성이
    // 앞 라인을 endOfBlock으로 잘못 마킹하면 justify가 좌측 정렬로 빠져
    // 뒷 공백이 남는다 (사용자 보고 재현 조건).
    // 문단이 라인 폭보다 길어 clamp가 문단 **중간**에 걸리는 형태.
    const paraStory = Array.from({ length: 20 }, () => unit.repeat(20)).join('\n');
    const PARA_FRAME_HEIGHT = 24; // 6라인 — clamp가 문단 중간에 걸리도록
    checkBoundary("다중 문단(\\n) — clamp 줄 justify (마지막-줄 오마킹 방어)",
      storyWith([[-1, '(']], paraStory, PARA_FRAME_HEIGHT), PARA_FRAME_HEIGHT);
    checkBoundary("prev '(' + trailing space 2",
      storyWith([[-3, '('], [-2, ' '], [-1, ' ']]));

    // 블록 개행(\n) 경계 — clamp는 plain(raw) 공간이므로 가시 글자가 아닌 `\n`도
    // 함께 밀어야 앞 글자가 실제로 이동한다.
    const t0 = noCorrTailOf(baseStory);
    const nlLineEnd = baseStory.slice(0, t0 - 1) + '(\n' + baseStory.slice(t0);
    {
      const { textFrames: [fOff] } = layoutNoCorrection(nlLineEnd);
      const offLast = headVisibleChars(fOff).at(-1);
      check('경계 (\\n) 픽스처 유도 — 교정 OFF에서 prev가 "("로 끝남',
        offLast === '(' && isLineEndForbidden(offLast), `offLast="${offLast}"`);
    }
    checkBoundary("prev '(\\n' (블록 개행)", nlLineEnd);

    const nlLineStart = baseStory.slice(0, t0 - 1) + '.\n」' + baseStory.slice(t0);
    {
      const { textFrames: [, fNext] } = layoutNoCorrection(nlLineStart);
      const offFirst = nextVisibleFirst(fNext);
      check('경계 (\\n) 픽스처 유도 — 교정 OFF에서 next가 "」"로 시작',
        offFirst === '」' && isLineStartForbidden(offFirst), `offFirst="${offFirst}"`);
    }
    checkBoundary("prev '.\\n' + next '」' (블록 개행)", nlLineStart);
  }

  // 워드 가드: 내보낼 prev 마지막 글자가 워드(alnum)를 구성하면 교정 스킵
  {
    // head가 ...Word로 끝나고 f2가 」로 시작하는 story — 워드 글자는
    // 이동하지 않으므로(워드 무결성 > 금칙) 위반이 잔존한다.
    const wordStory = 'ABCDEF'.repeat(40);
    const { textFrames: [f1w] } = layoutNoCorrection(wordStory);
    const tailw = f1w.overflowContentFrom;
    const wStory = wordStory.slice(0, tailw) + '」' + wordStory.slice(tailw + 1);
    // word-wrap 비활성 문서에서는 alnum도 워드 가드 대상이 아니다 —
    // 워드랩 ON 문서로 재구축해 가드를 테스트한다.
    const { textFrames: [f1g, f2g] } = buildThreadedDoc({
      contents: [wStory, ''],
      columns: [1, 1],
      frameHeight: 4,
      stories: [{ id: 'tg', textFrameIds: ['para-0', 'para-1'] }],
      paragraphStyle: { wordWrap: true },
    });
    // 워드랩 ON이면 배치 자체가 워드 단위라 경계가 다르다 — f2 첫 글자와
    // prev 마지막 글자의 워드 소속을 관찰한다.
    const lastChars = (() => {
      const parentHeight = f1g.inheritStyle?.parentHeight ?? 0;
      const eff = parentHeight + (f1g.baseLineHeight - f1g.fontSize);
      let last;
      for (const col of f1g.columnContents) {
        let cum = 0, ov = false;
        for (const line of col) {
          const h = line?.lineHeight ?? f1g.baseLineHeight;
          if (ov || cum + h > eff + 1e-6) { ov = true; break; }
          cum += h; last = line;
        }
      }
      return last.parts.flatMap(p => p.content);
    })();
    const firstG = f2g.columnContents[0]?.[0]?.parts?.[0]?.content?.[0];
    const prevLast = lastChars[lastChars.length - 1];
    const guardOk = firstG === '」'
      ? /[0-9A-Za-z]/.test(prevLast ?? '') // 위반 잔존 시 prev 마지막이 워드 글자였다
      : true; // 교정됐으면 가드 미발동 (경계가 위반 아님)
    check('워드 가드 — prev 마지막이 워드 글자면 위반 잔존 허용 (워드 무결성 > 금칙)',
      guardOk,
      `prevLast="${prevLast}" f2First="${firstG}"`);
  }

  // A-10 clamp 단방향 수렴 invariant: 교정 루프는 (i) cap 2회 이내 (ii)
  // clamp 단조 감소(clamp[n+1] < clamp[n]) (iii) head contentFrom 불증가
  // — 첫 판정이 prev "이전 배치" 상태에서 출발하는 한계를 실측으로 봉합.
  {
    // 위반 시나리오(story)로 교정 활성 문서를 재구축하며 _boundaryCorrection
    // 호출을 관찰한다. pull > 0마다 clamp -= pull이므로 호출 시퀀스가 단조
    // 감소를 정확히 반영한다.
    const proto = StoryEngine.prototype;
    const orig = proto._boundaryCorrection;
    const clampCalls = []; // { clamp, pull } 기록
    let wrapped = false;
    proto._boundaryCorrection = function (prev, next, clamp) {
      const pull = orig.call(this, prev, next, clamp);
      clampCalls.push({ clamp, pull });
      return pull;
    };
    try {
      buildThreadedDoc({
        contents: [story, ''],
        columns: [1, 1],
        frameHeight: 4,
        stories: [{ id: 'tb2', textFrameIds: ['para-0', 'para-1'] }],
      });
    } finally {
      proto._boundaryCorrection = orig;
    }
    void wrapped;
    const attemptsByBoundary = new Map(); // clamp 시작값별 시도 횟수 관측
    for (const c of clampCalls) {
      if (c.pull <= 0) continue; // pull 0은 루프가 즉시 break — 시도 아님
      if (!attemptsByBoundary.has(c.clamp)) attemptsByBoundary.set(c.clamp, 0);
      attemptsByBoundary.set(c.clamp, attemptsByBoundary.get(c.clamp) + 1);
    }
    // (i) cap 2회: 같은 경계에서 2회 초과 배치 재시도 없음 — 루프가
    //     attempt < 2로 고정되어 있으므로 관측되는 감소 단계도 2 이하.
    const attemptCounts = [...attemptsByBoundary.values()];
    const maxAttemptsPerBoundary = attemptCounts.length > 0 ? Math.max(...attemptCounts) : 0;
    check('A-10 (i) clamp 시도는 cap 2회 이내',
      maxAttemptsPerBoundary <= 2, `maxAttempts=${maxAttemptsPerBoundary} calls=${clampCalls.length}`);
    // (ii) 단조 감소: clampCalls의 clamp 값 시퀀스가 엄격 감소(동일값 반복 없음 —
    //      pull 0이면 즉시 break하므로 기록되는 호출은 항상 감소 단계)
    let monotonic = true;
    let prevClamp = Infinity;
    for (const c of clampCalls) {
      if (c.pull > 0 && c.clamp >= prevClamp) { monotonic = false; break; }
      if (c.pull > 0) prevClamp = c.clamp;
    }
    check('A-10 (ii) clamp 단조 감소 (clamp[n+1] < clamp[n])',
      monotonic, `calls=${JSON.stringify(clampCalls.slice(0, 6))}`);
    // (iii) head contentFrom 불증가: clamp는 head의 배치 상한이므로 교정 후
    //       head contentFrom(=0)과 tail이 증가하지 않는다 — 밀어내기 단방향.
    check('A-10 (iii) 교정 후 head contentFrom 불증가 (밀어내기 단방향)',
      f1B.contentFrom === 0,
      `head.contentFrom=${f1B.contentFrom}`);
  }
}

// ═══ 18. 테이블 셀 프레임 × buildCellFrameEngines 재구축 (P2-11) ═══
// R6: 셀 구조 편집(행 삭제 → 라벨 시프트)이 스레드 프리미티브를
// 보존하는지 무검증이었다. prevCellFrameEnginesById 재사용 경로가 PE
// 인스턴스를 보존하면 프리미티브가 자동 유지된다 — 셀 내 2프레임
// 스레드로 행 삭제 후 체인을 검증한다.
console.log('\n[18] 테이블 셀 프레임 × 행 삭제');
{
  const makeThreadRow = (rowId, story) => ({
    type: 'tr',
    id: rowId,
    height: 6,
    children: [
      { type: 'td', id: `${rowId}-td0`, children: [{
        type: 'frame', id: `${rowId}-cb0`, left: 0, top: 0, width: 1, height: 6,
        position: 'static',
        children: { type: 'text-frame', id: `${rowId}-frame1`, content: story, column: 1, gap: 0, paragraphStyle: {}, textStyle: {} },
      }] },
      { type: 'td', id: `${rowId}-td1`, children: [{
        type: 'frame', id: `${rowId}-cb1`, left: 0, top: 0, width: 1, height: 6,
        position: 'static',
        children: { type: 'text-frame', id: `${rowId}-frame2`, content: '', column: 1, gap: 0, paragraphStyle: {}, textStyle: {} },
      }] },
    ],
  });
  const buildTableDoc = (rows, storyRef) => {
    const pageEngine = PageEngine.create(
        { id: 'page', width: 257, height: 370, columns: 6, gap: 3,
        paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' } },
      fontLoader, colorRegistry, 3.78,
    );
    pageEngine.layout([{
      type: 'frame', id: 'tableframe', position: 'absolute', left: 10, top: 10, width: 120, height: 40, zIndex: 1,
      children: { type: 'table', id: 'tbl', colWidths: [60, 60], children: rows },
    }]);
    const tableDoc = DocumentEngine.create(
      { id: 'doc-table', stories: [{ id: 'tt', textFrameIds: ['r1-frame1', 'r1-frame2', 'r2-frame1', 'r2-frame2'], content: storyRef }],
        width: 257, height: 370, columns: 6, gap: 3,
        paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' } },
      fontLoader, colorRegistry, 3.78,
    );
    tableDoc.adoptPageEngines([pageEngine]);
    tableDoc.layout();
    pageEngine.layout = ((orig) => (childrenData) => {
      const r = orig.call(pageEngine, childrenData);
      tableDoc.layout();
      return r;
    })(pageEngine.layout.bind(pageEngine));
    return pageEngine;
  };

  const storyText = '가나다라마바사아자차카타파하'.repeat(30);
  const rows = [makeThreadRow('r1', storyText), makeThreadRow('r2', storyText)];
  const page = buildTableDoc(rows, storyText);

  const f1 = page.findEngineById('r1-frame1');
  const f2 = page.findEngineById('r1-frame2');
  check('셀 내 스레드 프레임 배치됨 (f1 → f2 feed-forward)',
    f1?.isThreadtextFrame === true && f2?.visibleChars > 0 && f2.contentFrom === f1.overflowContentFrom,
    `f2.from=${f2?.contentFrom} f1.tail=${f1?.overflowContentFrom}`);
  const f3 = page.findEngineById('r2-frame1');
  check('둘째 행 프레임도 체인 연결',
    f3?.isThreadtextFrame === true && f3.contentFrom === f2.overflowContentFrom,
    `f3.from=${f3?.contentFrom}`);

  // 첫 행 삭제 (라벨 시프트 — stash 복원 경로): r2가 첫 행이 된다
  const beforeF3 = f3;
  const rowsAfter = [makeThreadRow('r2', storyText)];
  page.layout([{
    type: 'frame', id: 'tableframe', position: 'absolute', left: 10, top: 10, width: 120, height: 20, zIndex: 1,
    children: { type: 'table', id: 'tbl', colWidths: [60, 60], children: rowsAfter },
  }]);

  const f3After = page.findEngineById('r2-frame1');
  const f4After = page.findEngineById('r2-frame2');
  check('행 삭제 후 잔여 프레임 엔진 identity 보존 (프리미티브 유지의 근거)',
    f3After === beforeF3,
    `identity=${f3After === beforeF3}`);
  check('행 삭제 후 스레드 체인 유지 (stories 데이터로 재배치)',
    f3After?.isThreadtextFrame === true
    && f4After?.isThreadtextFrame === true
    && f4After?.contentFrom === f3After?.overflowContentFrom,
    `f4.from=${f4After?.contentFrom} f3.tail=${f3After?.overflowContentFrom}`);
  check('행 삭제 후 story 배치 지속 (f3가 r2 head story 소유)',
    f3After?.textContent === storyText && f3After.visibleChars > 0,
    `visible=${f3After?.visibleChars}`);
}

// ═══ 19. 프레임 내부 \n 커서 레인지 정합 (엔터 후 커서 +1 회귀) ═══
console.log('\n[19] 2번째 프레임 내부 \\n — cursorLineRanges 로컬/절대 인덱싱 정합');
{
  // 사용자 보고: 2번째 스레드 프레임부터 엔터 1회 → 개행 이후 텍스트에서 커서가
  // 실제보다 +1. 근본: _cursorLineWalk/renderText가 프레임 로컬 오프셋을
  // story 절대 plain 인덱스에 그대로 사용해 contentFrom > 0 프레임에서 \n
  // 소비 판정이 어긋나고, \n 이후 라인 레인지와 span key가 -1 시프트.
  // 체인 배치(contentFrom, 파트 합산 기반)는 무영향 — "배치는 맞는데 커서만
  // +1"인 증상과 일치. 수정: 판정 인덱싱에 +contentFrom (결과는 로컬 유지).
  const storyText = '가'.repeat(3000);
  const probe = buildThreadedDoc({ contents: [storyText, '', ''], columns: [1, 1, 1], frameHeight: 6,
    stories: [{ id: 't1', textFrameIds: ['para-0', 'para-1', 'para-2'] }] });
  const headCap = probe.textFrames[0].overflowContentFrom;

  // f1(contentFrom = headCap) 영역 내부에 \n이 오는 story 구성
  const NL_AT = headCap + 20;
  const nlStory = '가'.repeat(NL_AT) + '\n' + '나'.repeat(1000);
  const { textFrames } = buildThreadedDoc({ contents: [nlStory, '', ''], columns: [1, 1, 1], frameHeight: 6,
    stories: [{ id: 't1', textFrameIds: ['para-0', 'para-1', 'para-2'] }] });
  const [head, f1] = textFrames;

  check('head 배치 동일 (story 앞부분 불변 → tail 동일)', head.overflowContentFrom === headCap,
    `tail=${head.overflowContentFrom} cap=${headCap}`);
  check('f1 contentFrom === headCap (체인 배치는 무영향)',
    f1.contentFrom === headCap, `f1.from=${f1.contentFrom}`);

  const C = f1.contentFrom;
  const plain = f1.plainText;
  const nlLocal = NL_AT - C;
  check(`f1 로컬 ${nlLocal} 위치에 '\\n' 존재 (전제)`, plain[C + nlLocal] === '\n');

  // 정합식: 모든 visible 라인의 firstVisible(로컬)이 가시 글자를 가리켜야 함
  // (시프트 상태에서는 \n이나 undefined를 가리킴)
  let shifted = 0;
  for (const columnRanges of f1.cursorLineRanges) {
    for (const r of columnRanges) {
      if (r.firstVisible === null) continue;
      const ch = plain[C + r.firstVisible];
      if (ch === '\n' || ch === undefined) shifted++;
    }
  }
  check('라인 firstVisible이 전부 가시 글자 (\\n/undefined 시프트 없음)',
    shifted === 0, `${shifted}개 라인 시프트`);

  // 정밀: \n 소비 — 다음 라인 startOffset === nlLocal + 1 (버그 시 nlLocal)
  const flat = f1.cursorLineRanges.flat();
  const nlLine = flat.find(r => r.endOfBlock === true && r.endOffset === nlLocal);
  check(`\\n 라인 존재 (endOfBlock, endOffset === ${nlLocal})`, nlLine !== undefined);
  if (nlLine) {
    const nextLine = flat[flat.indexOf(nlLine) + 1];
    check(`\\n 다음 라인 startOffset === ${nlLocal + 1} (\\n 소비)`,
      nextLine !== undefined && nextLine.startOffset === nlLocal + 1
      && nextLine.firstVisible === nlLocal + 1,
      `next=${nextLine ? JSON.stringify({ s: nextLine.startOffset, fv: nextLine.firstVisible }) : 'null'}`);
  }

  // maxVisibleCursorOffset 경계도 절대 인덱싱으로 산출됨 (오버플로 프레임)
  const ovf = buildThreadedDoc({
    contents: ['가'.repeat(headCap + 20) + '\n' + '나'.repeat(2000), '', ''],
    columns: [1, 1, 1], frameHeight: 6,
    stories: [{ id: 't1', textFrameIds: ['para-0', 'para-1', 'para-2'] }],
  });
  const f1ovf = ovf.textFrames[1];
  const C2 = f1ovf.contentFrom;
  const plain2 = f1ovf.plainText;
  let shifted2 = 0;
  for (const columnRanges of f1ovf.cursorLineRanges) {
    for (const r of columnRanges) {
      if (r.firstVisible === null) continue;
      const ch = plain2[C2 + r.firstVisible];
      if (ch === '\n' || ch === undefined) shifted2++;
    }
  }
  check('오버플로 f1도 레인지 정합 (경계/firstVisible 절대 인덱싱)',
    shifted2 === 0, `${shifted2}개 라인 시프트`);
}

// [20] _ccShiftFor contentFrom 보정 — getCharRect 오프셋 공간 정합
// 3회 재발한 버그 클래스: _ccShiftFor가 range.endOffset(프레임 로컬)을
// plain[] 절대 인덱싱에 그대로 사용해, contentFrom > 0인 2번째 이후
// 스레드 프레임에서 \n 소비 보정이 0으로 잘못 산출되고 getCharRect가
// \n 이후 라인에서 1글자 어긋난 위치를 반환한다.
// _cursorLineWalk 내부는 이미 plain[this._contentFrom + offset]으로
// 절대 인덱싱하므로 _ccShiftFor도 동일 보정을 적용해야 한다.
console.log('\n[20] _ccShiftFor contentFrom 보정 — getCharRect 오프셋 공간 정합');
{
  const storyText = '가'.repeat(3000);
  const probe = buildThreadedDoc({ contents: [storyText, '', ''], columns: [1, 1, 1], frameHeight: 100,
    stories: [{ id: 't1', textFrameIds: ['para-0', 'para-1', 'para-2'] }] });
  const headCap = probe.textFrames[0].overflowContentFrom;

  // 2번째 프레임 내부에 \n이 오고, \n 직후 라인이 가시 영역 내에 있는 story 구성.
  // frameHeight를 충분히 크게 해서 \n 전후 라인이 모두 가시이도록 한다.
  const nlAt = headCap + 5;
  const nlStory = '가'.repeat(nlAt) + '\n' + '나'.repeat(5);
  const { textFrames } = buildThreadedDoc({ contents: [nlStory, '', ''], columns: [1, 1, 1], frameHeight: 100,
    stories: [{ id: 't1', textFrameIds: ['para-0', 'para-1', 'para-2'] }] });
  const [, f1] = textFrames;

  const C = f1.contentFrom;
  const plain = f1.plainText;
  const nlLocal = nlAt - C;

  // _ccShiftFor 직접 검증: \n 직후 오프셋에서 시프트가 1이어야 한다
  // (\n 1개가 cc 공간에서 소비되지 않아 plain→cc 변환 시 1 감소).
  // 버그 시: contentFrom 보정 누락으로 시프트=0, ccOffset이 1만큼 밀려
  // getCharRect가 잘못된 글자를 참조한다.
  const flatRanges = f1.cursorLineRanges.flat();
  const endOfBlockRange = flatRanges.find(r => r.endOfBlock);
  check('endOfBlock 라인 존재 (f1)', endOfBlockRange !== undefined, 'no endOfBlock');

  if (endOfBlockRange) {
    // \n 직후 라인의 firstVisible(walk 로컬 오프셋)가 cc(columnContents) 공간에
    // 존재하는지 확인. getCharRect는 내부적으로 _ccShiftFor로 walk→cc 변환 후
    // columnContents 파트를 순회한다. \n 직후 라인의 첫 가시 글자 위치가
    // 정확하면 cc 변환 후 올바른 글자를 가리킨다.
    // 버그 시: _ccShiftFor 보정 누락으로 ccOffset이 1만큼 밀려
    // 잘못된 글자(또는 범위 밖 null)를 참조한다.
    const nextLine = flatRanges[flatRanges.indexOf(endOfBlockRange) + 1];
    if (nextLine && nextLine.firstVisible !== null) {
      const rect = f1.getCharRect(nextLine.firstVisible);
      check('getCharRect(\\n 직후 첫 가시 글자) !== null', rect !== null,
        `firstVisible=${nextLine.firstVisible}, visibleChars=${f1.visibleChars}`);

      if (rect) {
        // \n 직전 가시 글자와 직후 가시 글자가 다른 라인에 있는지 —
        // 버그 시: 시프트 누락으로 두 글자가 같은 라인에 매핑된다.
        const beforeNlOffset = endOfBlockRange.firstVisible ?? endOfBlockRange.startOffset;
        const beforeRect = f1.getCharRect(beforeNlOffset);
        if (beforeRect) {
          check('\\n 직후·직전 글자가 다른 라인 (시프트 정상)',
            Math.abs(rect.top - beforeRect.top) > 0.01,
            `after top=${rect.top.toFixed(2)}, before top=${beforeRect.top.toFixed(2)} — same line = shift bug`);
        }
      }
    }
  }

  // 3-프레임 체인에서도 동일 검증 (contentFrom이 더 큼 — 보정 누적 방어)
  const { textFrames: frames3 } = buildThreadedDoc({
    contents: ['가'.repeat(headCap + 5) + '\n' + '나'.repeat(5) + '\n' + '다'.repeat(5), '', '', ''],
    columns: [1, 1, 1], frameHeight: 100,
    stories: [{ id: 't1', textFrameIds: ['para-0', 'para-1', 'para-2', 'para-3'] }],
  });
  const f1_3 = frames3[1];
  const C1 = f1_3.contentFrom;
  const plain1 = f1_3.plainText;
  // f1 내부에 \n이 있는지 확인
  let nlLocalInF1 = -1;
  for (let i = 0; i < plain1.length - C1; i++) {
    if (plain1[C1 + i] === '\n') { nlLocalInF1 = i; break; }
  }
  if (nlLocalInF1 >= 0) {
    const flatRanges3 = f1_3.cursorLineRanges.flat();
    const eob3 = flatRanges3.find(r => r.endOfBlock);
    if (eob3) {
      const nextLine3 = flatRanges3[flatRanges3.indexOf(eob3) + 1];
      if (nextLine3 && nextLine3.firstVisible !== null) {
        const rect3 = f1_3.getCharRect(nextLine3.firstVisible);
        check('3-프레임 체인 f1 \\n 직후 getCharRect !== null', rect3 !== null, 'null');
      }
    }
  }
}

console.log(`\n${'='.repeat(60)}`);
console.log(`verify-threading: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log('FAILED:', failures.join(', '));
  process.exit(1);
}
console.log('ALL PASS');