/**
 * 스레드 편집 연산 정합성 검증 (Node, DOM-free).
 *
 * P0 범위 — `thread-edit.ts` 순수 변환 + `_ensureAutoThreads` 증분 공존 정책 +
 * 해제 프레임 초기화(`releaseThreadFrames`) + 엔진 재배치 결과.
 *
 * 검증 항목:
 * 1. link 의���론 — 신규/확장/prepend/1프레임 대상 용해/id 규칙/거절 사유
 * 2. unlink 의미론 — 중간/head/tail excise, 1프레임 유지, 0프레임 소멸, stale 정리
 * 3. split 의미론 — 상류 content 보존, 하류 명시적 빈 content, 무효 경계
 * 4. 불변성 — 원본 배열·객체 불변, 무변경 스토리 참조 보존
 * 5. 엔진 재배치 — link 피드포워드, split 하류 빈 프레임, unlink 재류+release
 * 6. 자동 분할 공존 — 증분 게이트(명시+자동 공존/멱등/클레임 제외/byte-identical)
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-thread-link.mjs
 * ```
 *
 * @file scripts/verify-thread-link.mjs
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
const {
  linkStoryFrames,
  unlinkStoryFrame,
  splitStory,
  findStoryFrameSlot,
  collectStoryFrameIds,
  isAutoThreadId,
  MANUAL_THREAD_ID_PREFIX,
} = await import('../src/engine/thread-edit.ts');
const { releaseThreadFrames } = await import('../src/utils/release-thread-frames.ts');
const { edgeIntersection, arrowPoints } = await import('../src/utils/thread-connector.ts');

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
 * 해석 가능 프레임 id 집합을 만든다.
 *
 * @param {...string} ids - 해석 가능한 프레임 id
 * @returns {Set<string>} id 집합
 */
function resolvable(...ids) {
  return new Set(ids);
}

/**
 * 스토리 배열의 얕은 스냅샷(구조 비교용)을 만든다.
 *
 * @param {Array} stories - 스토리 배열
 * @returns {string} JSON 스냅샷
 */
function snapshot(stories) {
  return JSON.stringify(stories);
}

/**
 * 페이지/문서 엔진을 구축하고 스레드 배치까지 실행한다.
 *
 * @param {object} options - 구축 옵션
 * @param {Array} options.children - 페이지 자식 FrameData 배열
 * @param {Array} [options.stories] - 문서 stories
 * @returns {object} { pageEngine, docEngine }
 */
function buildDoc({ children, stories }) {
  const pageData = {
    id: 'page', width: 257, height: 370, columns: 6, gap: 3,
    paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
  };
  const pageEngine = PageEngine.create(pageData, fontLoader, colorRegistry, 3.78);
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
  return { pageEngine, docEngine };
}

/**
 * 프레임 하나를 만든다 (절대 배치).
 *
 * @param {string} id - 프레임 id
 * @param {number} top - top (mm)
 * @param {number} height - height (라인 수 → mm 근사)
 * @param {object|Array} children - 자식 데이터
 * @param {object} [extra] - 추가 FrameData 필드 (role/contentUid 등)
 * @returns {object} FrameData
 */
function frame(id, top, height, children, extra = {}) {
  return {
    type: 'frame', id, position: 'absolute', left: 10, top, width: 237, height,
    zIndex: 1, ...extra, children,
  };
}

/**
 * 텍스트프레임 데이터를 만든다.
 *
 * @param {string} id - 문단 id
 * @param {string} content - 초기 내용
 * @param {number} [columns=2] - 컬럼 수
 * @returns {object} TextFrameData
 */
function para(id, content, columns = 2) {
  return { id, type: 'text-frame', content, column: columns, gap: 3, paragraphStyle: {}, textStyle: {} };
}

/**
 * 스토리 변경을 엔진 데이터에 적용하고 재배치한다 (document setter 경로 축약).
 *
 * @param {object} docEngine - DocumentEngine
 * @param {Array} nextStories - 새 stories
 * @param {boolean} [release=true] - 해제 프레임 초기화 수행 여부
 * @returns {string[]} 해제된 프레임 id
 */
function applyStories(docEngine, nextStories, release = true) {
  const previous = docEngine.data.stories ?? [];
  const previousIds = collectStoryFrameIds(previous);
  const nextIds = collectStoryFrameIds(nextStories ?? []);
  const releasedIds = [];
  for (const id of previousIds) if (!nextIds.has(id)) releasedIds.push(id);
  docEngine.data = { ...docEngine.data, stories: nextStories };
  docEngine.relayoutThreads();
  if (release) releaseThreadFrames(docEngine, releasedIds);
  return releasedIds;
}

const LONG = '가나다라마바사아자차카타파하'.repeat(40);

// ═══ 1. link 의미론 ═══
console.log('\n[1] link — 신규/확장/prepend/1프레임 용해/id 규칙/거절');
{
  const empty = [];
  const r1 = linkStoryFrames(empty, 'p1', 'p2', 'after', resolvable('p1', 'p2'), { targetIsEmpty: true });
  check('1-1 무소속+무소속 → 신규 2프레임 스토리',
    r1.ok && r1.textFrameIds.join(',') === 'p1,p2');
  check('1-2 신규 스토리 id = story- 접두사',
    r1.ok && r1.storyId.startsWith(MANUAL_THREAD_ID_PREFIX) && !isAutoThreadId(r1.storyId));

  const auto = [{ id: 'auto-thread-art1', textFrameIds: ['p1', 'p2'] }];
  const r2 = linkStoryFrames(auto, 'p2', 'p3', 'after', resolvable('p1', 'p2', 'p3'), { targetIsEmpty: true });
  check('1-3 auto 체인 확장 → after 삽입', r2.ok && r2.textFrameIds.join(',') === 'p1,p2,p3');
  check('1-4 auto id → story- id 교체 (재클레임 차단)', r2.ok && r2.storyId.startsWith(MANUAL_THREAD_ID_PREFIX));
  const r3 = linkStoryFrames(auto, 'p1', 'p0', 'before', resolvable('p0', 'p1', 'p2'), { targetIsEmpty: true });
  check('1-5 prepend(before) 삽입', r3.ok && r3.textFrameIds.join(',') === 'p0,p1,p2');

  const r3b = linkStoryFrames(auto, 'p1', 'p0', 'before', resolvable('p0', 'p1', 'p2'),
    { targetIsEmpty: true, sourceContent: 'HEAD-TEXT' });
  check('1-5b prepend(before) 승격 시 content materialize (텍스트 소실 방어)',
    r3b.ok && r3b.stories[0].content === 'HEAD-TEXT');

  const r3c = linkStoryFrames([], 'p1', 'p0', 'before', resolvable('p0', 'p1'),
    { targetIsEmpty: true, sourceContent: 'SOLO' });
  check('1-5c 단독 소스 before → [target, source] 순서', r3c.ok && r3c.textFrameIds.join(',') === 'p0,p1');
  check('1-5d 단독 before content materialize', r3c.ok && r3c.stories[0].content === 'SOLO');

  const r3d = linkStoryFrames([], 'p1', 'p0', 'after', resolvable('p0', 'p1'),
    { targetIsEmpty: true, sourceContent: 'SOLO2' });
  check('1-5e 단독 after → [source, target] 순서 유지', r3d.ok && r3d.textFrameIds.join(',') === 'p1,p0');
  check('1-5f 단독 after content materialize', r3d.ok && r3d.stories[0].content === 'SOLO2');

  const r4 = linkStoryFrames(
    [{ id: 's1', textFrameIds: ['p1', 'p2'] }, { id: 's2', textFrameIds: ['q1', 'q2'] }],
    'p1', 'q1', 'after', resolvable('p1', 'p2', 'q1', 'q2'), { targetIsEmpty: true },
  );
  check('1-6 타 스토리 소속 target → target-threaded 거절',
    !r4.ok && r4.reason === 'target-threaded');

  const r5 = linkStoryFrames([{ id: 's1', textFrameIds: ['p1', 'p2'] }], 'p1', 'p2', 'after', resolvable('p1', 'p2'), { targetIsEmpty: true });
  check('1-7 같은 스토리 target → same-story 거절', !r5.ok && r5.reason === 'same-story');

  const r6 = linkStoryFrames(empty, 'p1', 'p1', 'after', resolvable('p1'), { targetIsEmpty: true });
  check('1-8 self 거절', !r6.ok && r6.reason === 'self');

  const r7 = linkStoryFrames(empty, 'p1', 'p2', 'after', resolvable('p1', 'p2'), { targetIsEmpty: false });
  check('1-9 콘텐츠 보유 target → target-has-content 거절', !r7.ok && r7.reason === 'target-has-content');

  const r8 = linkStoryFrames(
    [{ id: 's1', textFrameIds: ['p1', 'p2'] }, { id: 's2', textFrameIds: ['q1'] }],
    'p2', 'q1', 'after', resolvable('p1', 'p2', 'q1'), { targetIsEmpty: true },
  );
  check('1-10 1프레임 target 스토리 용해 후 편입', r8.ok && r8.textFrameIds.join(',') === 'p1,p2,q1');
  check('1-11 용해된 1프레임 스토리 제거', r8.ok && r8.stories.length === 1);

  const r9 = linkStoryFrames(empty, 'p1', 'p2', 'after', resolvable('p2'), { targetIsEmpty: true });
  check('1-12 미해석 source → not-found', !r9.ok && r9.reason === 'not-found');

  const r10 = linkStoryFrames([{ textFrameIds: ['p1', 'p2'] }], 'p2', 'p3', 'after', resolvable('p1', 'p2', 'p3'), { targetIsEmpty: true });
  check('1-13 id 없는 스토리 편집 → story- id 부여', r10.ok && r10.storyId.startsWith(MANUAL_THREAD_ID_PREFIX));
}

// ═══ 2. unlink 의미론 ═══
console.log('\n[2] unlink — 중간/head/tail, 1프레임 유지, 0프레임 소멸, stale 정리');
{
  const s = [{ id: 's1', content: 'abc', textFrameIds: ['p1', 'p2', 'p3'] }];
  const r1 = unlinkStoryFrame(s, 'p2', resolvable('p1', 'p2', 'p3'));
  check('2-1 중간 excise → [p1,p3]', r1.ok && r1.textFrameIds.join(',') === 'p1,p3');
  check('2-2 content 불변', r1.ok && r1.stories[0].content === 'abc');

  const r2 = unlinkStoryFrame(s, 'p1', resolvable('p1', 'p2', 'p3'));
  check('2-3 head excise → [p2,p3]', r2.ok && r2.textFrameIds.join(',') === 'p2,p3');

  const two = [{ id: 's1', textFrameIds: ['p1', 'p2'] }];
  const r3 = unlinkStoryFrame(two, 'p2', resolvable('p1', 'p2'));
  check('2-4 tail excise → 1프레임 스토리 유지 (클레임 보호)',
    r3.ok && r3.stories.length === 1 && r3.textFrameIds.join(',') === 'p1');

  const one = [{ id: 's1', textFrameIds: ['p1'] }];
  const r4 = unlinkStoryFrame(one, 'p1', resolvable('p1'));
  check('2-5 1프레임 스토리의 유일 프레임 excise → 스토리 소멸, 0프레임',
    r4.ok && r4.stories.length === 0 && r4.textFrameIds.length === 0);

  const r5 = unlinkStoryFrame(s, 'px', resolvable('p1', 'p2', 'p3'));
  check('2-6 미소속 프레임 → not-found 거절', !r5.ok && r5.reason === 'not-found');

  const stale = [{ id: 's1', textFrameIds: ['p1', 'ghost', 'p2'] }];
  const r6 = unlinkStoryFrame(stale, 'p2', resolvable('p1', 'p2'));
  check('2-7 stale id 정리 (ghost 제거)', r6.ok && r6.stories[0].textFrameIds.join(',') === 'p1');
}

// ═══ 3. split 의미론 ═══
console.log('\n[3] split — 상류 content 보존, 하류 명시적 빈 content');
{
  const s = [{ id: 's1', content: 'story-text', textFrameIds: ['p1', 'p2', 'p3'] }];
  const r1 = splitStory(s, 'p2', 'after', resolvable('p1', 'p2', 'p3'));
  check('3-1 after 분할 → 상류 [p1,p2] / 하류 [p3]', r1.ok && r1.textFrameIds.join(',') === 'p3');
  const upstream = r1.ok ? r1.stories.find(t => t.textFrameIds?.join(',') === 'p1,p2') : null;
  const downstream = r1.ok ? r1.stories.find(t => t.id === r1.storyId) : null;
  check('3-2 상류 content 불변', upstream?.content === 'story-text');
  check('3-3 하류 content = 명시적 빈 문자열', downstream?.content === '');
  check('3-4 하류 id = story- 접두사', r1.ok && r1.storyId.startsWith(MANUAL_THREAD_ID_PREFIX));

  const r2 = splitStory(s, 'p2', 'before', resolvable('p1', 'p2', 'p3'));
  check('3-5 before 분할 → 상류 [p1] / 하류 [p2,p3]', r2.ok && r2.textFrameIds.join(',') === 'p2,p3');

  const r3 = splitStory(s, 'p3', 'after', resolvable('p1', 'p2', 'p3'));
  check('3-6 tail 뒤 분할 → invalid', !r3.ok && r3.reason === 'invalid');
  const r4 = splitStory(s, 'p1', 'before', resolvable('p1', 'p2', 'p3'));
  check('3-7 head 앞 분할 → invalid', !r4.ok && r4.reason === 'invalid');

  const auto = [{ id: 'auto-thread-art1', textFrameIds: ['p1', 'p2'] }];
  const r5 = splitStory(auto, 'p1', 'after', resolvable('p1', 'p2'));
  const upAuto = r5.ok ? r5.stories.find(t => t.textFrameIds?.join(',') === 'p1') : null;
  check('3-8 auto 상류 id → story- 교체', !!upAuto && upAuto.id.startsWith(MANUAL_THREAD_ID_PREFIX));
}

// ═══ 4. 불변성 ═══
console.log('\n[4] 불변성 — 원본 배열/객체 불변, 무변경 참조 보존');
{
  const unrelated = { id: 'other', content: 'x', textFrameIds: ['q1', 'q2'] };
  const s = [{ id: 's1', textFrameIds: ['p1', 'p2'] }, unrelated];
  const before = snapshot(s);
  const r = linkStoryFrames(s, 'p2', 'p3', 'after', resolvable('p1', 'p2', 'p3'), { targetIsEmpty: true });
  check('4-1 원본 stories 배열/객체 불변', snapshot(s) === before);
  check('4-2 무변경 스토리 참조 보존 (writeback identity)', r.ok && r.stories[1] === unrelated);
  check('4-3 배열 길이 보존', r.ok && r.stories.length === 2);
}

// ═══ 5. 엔진 재배치 ═══
console.log('\n[5] 엔진 재배치 — link 피드포워드 / split 하류 빈 프레임 / unlink 재류+release');
{
  const { docEngine, pageEngine } = buildDoc({
    children: [
      frame('f1', 10, 8, para('p1', LONG, 1)),
      frame('f2', 24, 8, para('p2', '', 1)),
    ],
    stories: undefined,
  });
  const p1 = pageEngine.findEngineById('p1');
  const p2 = pageEngine.findEngineById('p2');

  const r = linkStoryFrames([], 'p1', 'p2', 'after', resolvable('p1', 'p2'), { targetIsEmpty: true });
  applyStories(docEngine, r.ok ? r.stories : []);
  check('5-1 link 후 head 오버셋 존재', p1.overflowContentFrom >= 0);
  check('5-2 link 후 하류 프레임 피드포워드 수신',
    p2.isThreadtextFrame && p2.contentFrom === p1.overflowContentFrom && p2.visibleChars > 0);

  const split = splitStory(docEngine.data.stories, 'p1', 'after', resolvable('p1', 'p2'));
  applyStories(docEngine, split.ok ? split.stories : []);
  check('5-3 split 후 하류 프레임 빈 상태 (폴백 부활 차단)',
    p2.plainText === '' && p2.visibleChars === 0);
  check('5-4 split 후 상류 오버셋 유지 (텍스트 보존)', p1.overflowContentFrom >= 0);

  const relinked = linkStoryFrames(docEngine.data.stories, 'p1', 'p2', 'after', resolvable('p1', 'p2'), { targetIsEmpty: true });
  applyStories(docEngine, relinked.ok ? relinked.stories : []);
  check('5-5 재링크 후 하류 재배치', p2.visibleChars > 0);

  const unlink = unlinkStoryFrame(docEngine.data.stories, 'p2', resolvable('p1', 'p2'));
  const released = applyStories(docEngine, unlink.ok ? unlink.stories : []);
  check('5-6 unlink release 대상 = p2', released.join(',') === 'p2');
  check('5-7 release 후 p2 비-스레드 · 빈 콘텐츠',
    p2.isThreadtextFrame === false && p2.plainText === '' && p2.visibleChars === 0);
  check('5-8 unlink 후 상류 재류 (오버셋)', p1.overflowContentFrom >= 0);
}

// ═══ 5b. in-port(before) prepend 텍스트 소실 방어 (1-1 회귀) ═══
console.log('\n[5b] in-port(before) prepend — 텍스트 보존');
{
  const { docEngine, pageEngine } = buildDoc({
    children: [
      frame('f0', 0, 8, para('p0', '', 1)),
      frame('f1', 10, 8, para('p1', LONG, 1)),
      frame('f2', 24, 8, para('p2', '', 1)),
    ],
    stories: [{ id: 'auto-thread-x', textFrameIds: ['p1', 'p2'] }],
  });
  const p0 = pageEngine.findEngineById('p0');
  const p1 = pageEngine.findEngineById('p1');
  const sourceContent = p1.textContent;
  const r = linkStoryFrames(
    docEngine.data.stories, 'p1', 'p0', 'before', resolvable('p0', 'p1', 'p2'),
    { targetIsEmpty: true, sourceContent },
  );
  applyStories(docEngine, r.ok ? r.stories : []);
  check('5b-1 prepend 후 헤드가 빈 프레임으로 교체',
    (docEngine.data.stories ?? [])[0].textFrameIds.join(',') === 'p0,p1,p2');
  check('5b-2 텍스트 소실 없음 (p1 여전히 전체 스토리 콘텐츠 보유)',
    p1.plainText === LONG && p1.visibleChars > 0);
  check('5b-3 신규 헤드 p0가 story 텍스트 소유 (materialize 확인)', p0.plainText === LONG);
}

// ═══ 6. 자동 분할 공존 (증분 게이트) ═══
console.log('\n[6] 자동 분할 공존 — 증분 게이트');
{
  const articleChildren = (bodies) => [
    frame('ga', 10, 60, bodies.map((b, i) => frame(
      b.id, i * 20, 10, para(b.para, b.content, 1),
      { role: 'body', contentUid: 'art1', zIndex: i + 1 },
    )), { role: 'group-article' }),
  ];

  const noStories = buildDoc({
    children: articleChildren([
      { id: 'b1', para: 'p1', content: '가나다라마바사'.repeat(5) },
      { id: 'b2', para: 'p2', content: '' },
    ]),
    stories: undefined,
  });
  const autoOnly = noStories.docEngine.data.stories ?? [];
  check('6-1 stories 없음 → 자동 체인 materialize (기존 동작)',
    autoOnly.length === 1 && autoOnly[0].id.startsWith('auto-thread-')
      && (autoOnly[0].textFrameIds ?? []).join(',') === 'p1,p2');
  check('6-2 자동 체인 content 미발명 (undefined)', autoOnly[0].content === undefined);

  const withExplicit = buildDoc({
    children: [
      ...articleChildren([
        { id: 'b1', para: 'p1', content: '가나다라마바사'.repeat(5) },
        { id: 'b2', para: 'p2', content: '' },
      ]),
      frame('fx', 90, 6, para('px', '', 1)),
    ],
    stories: [{ id: 'manual-1', textFrameIds: ['px'] }],
  });
  const mixed = withExplicit.docEngine.data.stories ?? [];
  check('6-3 명시 stories + 미클레임 기사 → 자동 체인 append (공존)',
    mixed.length === 2
      && mixed.some(t => t.id === 'manual-1')
      && mixed.some(t => t.id.startsWith('auto-thread-')));
  check('6-4 명시 stories 보존 (참조 유지)', mixed[0].id === 'manual-1');

  withExplicit.docEngine.layout();
  const idempotent = withExplicit.docEngine.data.stories ?? [];
  check('6-5 재 layout 멱등 (체인 중복 없음)', idempotent.length === 2);

  const claimed = buildDoc({
    children: articleChildren([
      { id: 'b1', para: 'p1', content: '가나다라마바사'.repeat(5) },
      { id: 'b2', para: 'p2', content: '' },
      { id: 'b3', para: 'p3', content: '' },
    ]),
    stories: [{ id: 'manual-2', textFrameIds: ['p2', 'p3'] }],
  });
  const claimedStories = claimed.docEngine.data.stories ?? [];
  check('6-6 클레임 프레임은 자동 수집 제외 (p1 단독 → 체인 미생성)',
    claimedStories.length === 1 && claimedStories[0].id === 'manual-2');

  const plain = buildDoc({
    children: [frame('f1', 10, 8, para('p1', '가나다', 1))],
    stories: undefined,
  });
  check('6-7 group-article 없음 → stories undefined 보존 (byte-identical)',
    plain.docEngine.data.stories === undefined);
}

// ═══ 7. 연결선 기하 유틸 (P3) ═══
console.log('\n[7] 연결선 기하 — edgeIntersection / arrowPoints');
{
  const right = edgeIntersection({ x: 50, y: 50 }, { x: 1, y: 0 }, 100, 200);
  check('7-1 우측 가장자리 교점', right?.x === 100 && right?.y === 50, JSON.stringify(right));
  const bottom = edgeIntersection({ x: 10, y: 10 }, { x: 0, y: 1 }, 100, 200);
  check('7-2 하단 가장자리 교점', bottom?.x === 10 && bottom?.y === 200, JSON.stringify(bottom));
  const diag = edgeIntersection({ x: 50, y: 100 }, { x: 1, y: 1 }, 100, 200);
  check('7-3 대각 교점 (먼저 만나는 경계)', diag?.x === 100 && diag?.y === 150, JSON.stringify(diag));
  check('7-4 영벡터 → null', edgeIntersection({ x: 1, y: 1 }, { x: 0, y: 0 }, 100, 100) === null);
  const [tip, a, b] = arrowPoints({ x: 0, y: 0 }, { x: 10, y: 0 }, 7);
  check('7-5 화살표 꼭짓점 (tip=도착점)', tip.x === 10 && tip.y === 0);
  check('7-6 화살표 뒤 두 점이 tip 뒤/좌우 대칭', a.x < tip.x && b.x < tip.x && Math.abs(a.y + b.y) < 1e-9,
    JSON.stringify([a, b]));
}

// ═══ 결과 요약 ═══
console.log(`\n${'═'.repeat(60)}`);
console.log(`결과: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log(`실패: ${failures.join(', ')}`);
  process.exit(1);
}
