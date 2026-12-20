/**
 * lockup 내부 오버랩 회피 검증 (Node).
 *
 * lockup 멤버는 공유 z(ENGINE.md §15 R5)로 `renderZIndex`가 동률이므로 z-게이트만으로는
 * 위/아래가 결정되지 않는다. 본 스크립트는 `memberIds`(I4 == 형제 배열 순서) 기반
 * tie-break(F1~F3), I7′ 캐시 무효화(T-8), z-index 재정렬 무영향(T-15/T-16)을 검증한다.
 *
 * 실행: npx tsx scripts/verify-lockup-overlap.mjs
 *
 * @file scripts/verify-lockup-overlap.mjs
 */
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ttfBase64 = readFileSync(resolve(pkgRoot, 'examples/fonts/KMIBMyoungjo.ttf')).toString('base64');

const { FontLoaderEngineImpl } = await import(`${pkgRoot}/src/engine/font-loader-engine.ts`);
const { ColorRegistryEngineImpl } = await import(`${pkgRoot}/src/engine/color-registry-engine.ts`);
const { PageEngine } = await import(`${pkgRoot}/src/engine/page-engine.ts`);
const { DocumentEngine } = await import(`${pkgRoot}/src/engine/document-engine.ts`);
const { buildLockupDocument, buildDisbandLockupDocument } = await import(`${pkgRoot}/src/engine/lockup-engine.ts`);
const { buildZOrderDocument } = await import(`${pkgRoot}/src/engine/z-order.ts`);
const { normalizeDocumentData } = await import(`${pkgRoot}/src/engine/document-normalize.ts`);
const { filterOverlayCandidates, getOverlayWrapMode } = await import(`${pkgRoot}/src/engine/overlay-filter.ts`);
const { checkTextWrapMm } = await import(`${pkgRoot}/src/engine/overlap-engine.ts`);

const fontLoader = FontLoaderEngineImpl.create();
await fontLoader.init([{ family: 'Myoungjo', base64Data: ttfBase64 }]);
const colorRegistry = ColorRegistryEngineImpl.create();
colorRegistry.init({});

let passCount = 0;
let failCount = 0;

/**
 * 단언 결과를 집계한다.
 *
 * @param {boolean} condition - 단언 조건
 * @param {string} message - 표시할 메시지
 * @returns {void}
 * @throws 없음
 */
function assert(condition, message) {
  if (condition) {
    passCount++;
    console.log(`  ✓ ${message}`);
  } else {
    failCount++;
    console.error(`  ✗ ${message}`);
  }
}

const SYLLABLES = '가나다라마바사아자차카타파하';
const CONTENT = SYLLABLES.repeat(40);

/**
 * 테스트용 프레임 데이터를 만든다.
 *
 * @param {string} id - 프레임 id
 * @param {Record<string, unknown>} [extra] - 추가/override 필드
 * @returns {Record<string, unknown>} 프레임 데이터
 * @throws 없음
 */
function frame(id, extra = {}) {
  return { type: 'frame', id, position: 'absolute', left: 0, top: 0, width: 10, height: 10, ...extra };
}

/**
 * 텍스트 프레임(단일 text-frame 자식) 데이터를 만든다.
 *
 * @param {string} id - 프레임 id
 * @param {Record<string, unknown>} [extra] - 추가/override 필드
 * @returns {Record<string, unknown>} 프레임 데이터
 * @throws 없음
 */
function textFrame(id, extra = {}) {
  return frame(id, {
    left: 10,
    top: 10,
    width: 70,
    height: 60,
    children: {
      id: `${id}-para`,
      type: 'text-frame',
      content: CONTENT,
      column: 1,
      gap: 3,
      textWrapMode: 'frame',
      paragraphStyle: {},
      textStyle: {},
    },
    ...extra,
  });
}

/**
 * 이미지 프레임 데이터를 만든다.
 *
 * @param {string} id - 프레임 id
 * @param {Record<string, unknown>} [extra] - 추가/override 필드
 * @returns {Record<string, unknown>} 프레임 데이터
 * @throws 없음
 */
function imageFrame(id, extra = {}) {
  return frame(id, {
    left: 30,
    top: 20,
    width: 40,
    height: 30,
    contentType: 'image',
    children: {
      id: `${id}-img`,
      type: 'image',
      url: '',
      dpi: 72,
      textWrapMode: 'frame',
      objectFit: 'none',
      x: 0,
      y: 0,
      width: 40,
      height: 30,
    },
    ...extra,
  });
}

/**
 * 테스트용 페이지 데이터를 만든다.
 *
 * @param {Record<string, unknown>[]} children - 프레임 배열
 * @param {string} [id] - 페이지 id
 * @returns {Record<string, unknown>} 페이지 데이터
 * @throws 없음
 */
function pageData(children, id = 'page-1') {
  return {
    id,
    width: 257,
    height: 370,
    columns: 6,
    gap: 3,
    paragraphStyle: { lineGap: 1.2 },
    textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
    children,
  };
}

/**
 * 페이지 데이터로 PageEngine을 생성·배치한다.
 *
 * @param {Record<string, unknown>[]} children - 최상위 프레임 배열
 * @returns {InstanceType<typeof PageEngine>} 배치 완료된 페이지 엔진
 * @throws 없음
 */
function buildPage(children) {
  const engine = PageEngine.create(
    pageData(children),
    fontLoader,
    colorRegistry,
    3.78,
  );
  engine.layout(children);
  return engine;
}

/**
 * 문서 데이터를 만든다.
 *
 * @param {Record<string, unknown>[]} pages - 페이지 배열
 * @param {Record<string, unknown>[]} [lockups] - lockup 레지스트리
 * @returns {Record<string, unknown>} 문서 데이터
 * @throws 없음
 */
function documentWith(pages, lockups) {
  return {
    width: 257,
    height: 370,
    columns: 6,
    gap: 3,
    paragraphStyle: {},
    textStyle: {},
    pages,
    ...(lockups !== undefined ? { lockups } : {}),
  };
}

/**
 * 프레임 엔진의 오버랩 목록에서 프레임 id만 추출한다.
 *
 * @param {Record<string, unknown>} frameEngine - 프레임 엔진
 * @returns {string[]} 오버랩 프레임 id 배열
 * @throws 없음
 */
function overlayIds(frameEngine) {
  return frameEngine.overlayElements.map(entry => entry.data.id);
}

/**
 * 문단의 다중 파트 라인 수를 센다 (회피 발생 신호).
 *
 * @param {Record<string, unknown>} paraEngine - TextFrameEngine
 * @returns {number} `parts.length > 1`인 라인 수
 * @throws 없음
 */
function splitLineCount(paraEngine) {
  return paraEngine.columnContents.flat().filter(line => (line.parts?.length ?? 0) > 1).length;
}

/**
 * 프레임 id로 엔진 트리에서 프레임 엔진을 찾는다.
 *
 * @param {Record<string, unknown>} pageEngine - 페이지 엔진
 * @param {string} id - 프레임 id
 * @returns {Record<string, unknown>} 프레임 엔진
 * @throws 없음
 */
function findFrame(pageEngine, id) {
  return pageEngine.findEngineById(id);
}

/**
 * lockup 멤버들을 페이지 엔진에 배치하고 텍스트/이미지 프레임 엔진을 반환한다.
 *
 * @param {Record<string, unknown>[]} children - 최상위 프레임 배열
 * @param {string} textFrameId - 텍스트 프레임 id
 * @param {string} imageFrameId - 이미지 프레임 id
 * @returns {{ page: unknown, text: unknown, image: unknown, para: unknown }} 배치 결과
 * @throws 없음
 */
function buildPair(children, textFrameId, imageFrameId) {
  const page = buildPage(children);
  const text = findFrame(page, textFrameId);
  const image = findFrame(page, imageFrameId);
  const para = findFrame(page, `${textFrameId}-para`);
  return { page, text, image, para };
}

console.log('\n=== lockup internal overlap verification ===\n');

console.log('T-1. lockup {T(아래), I(위)} — T가 I를 회피한다');
{
  const { text, para } = buildPair(
    [textFrame('tf', { lockupId: 'L' }), imageFrame('img', { lockupId: 'L' })],
    'tf',
    'img',
  );
  assert(overlayIds(text).includes('img'), 'T.overlayElements에 I 포함');
  assert(splitLineCount(para) > 0, `T 라인이 I 구간에서 파트 분할 (분할 라인 ${splitLineCount(para)})`);
}

console.log('\nT-2. 역방향 — I는 T를 회피하지 않는다');
{
  const { image } = buildPair(
    [textFrame('tf', { lockupId: 'L' }), imageFrame('img', { lockupId: 'L' })],
    'tf',
    'img',
  );
  assert(!overlayIds(image).includes('tf'), 'I.overlayElements에 T 미포함');
}

console.log('\nT-3. 비멤버 N(동일 z) — 상호 무회피 (F3 스코프)');
{
  const { text, image } = buildPair(
    [
      textFrame('tf', { lockupId: 'L' }),
      imageFrame('img', { lockupId: 'L' }),
      imageFrame('other', { left: 12, top: 12, width: 30, height: 20 }),
    ],
    'tf',
    'img',
  );
  assert(overlayIds(text).includes('img'), 'T는 같은 lockup 멤버 I를 회피');
  assert(!overlayIds(text).includes('other'), 'T는 비멤버 N을 회피하지 않는다');
  assert(!overlayIds(image).includes('other'), 'I는 비멤버 N을 회피하지 않는다');
}

console.log('\nT-4. 두 lockup 동일 shared z — lockup 간 상호 무회피');
{
  const { text } = buildPair(
    [
      textFrame('t1', { lockupId: 'L1' }),
      imageFrame('i1', { lockupId: 'L1' }),
      textFrame('t2', { lockupId: 'L2', left: 14, top: 14 }),
      imageFrame('i2', { lockupId: 'L2', left: 20, top: 18 }),
    ],
    't1',
    'i1',
  );
  const ids = overlayIds(text);
  assert(ids.includes('i1'), 'T1은 같은 lockup I1을 회피');
  assert(!ids.includes('t2') && !ids.includes('i2'), 'T1은 다른 lockup 멤버를 회피하지 않는다');
}

console.log('\nT-5. 위 멤버 textWrapMode none — 회피 목록에서 제외');
{
  const noneImage = imageFrame('img', { lockupId: 'L' });
  noneImage.children.textWrapMode = 'none';
  const { text, para } = buildPair([textFrame('tf', { lockupId: 'L' }), noneImage], 'tf', 'img');
  assert(!overlayIds(text).includes('img'), 'T.overlayElements에서 I 제외');
  assert(splitLineCount(para) === 0, '회피 없음 (분할 라인 0)');
}

console.log('\nT-6. lockup 미사용 문서 — 키 없음 + 기존 strict z 결과와 동일');
{
  const children = [
    textFrame('tf'),
    imageFrame('a', { zIndex: 1 }),
    imageFrame('b', { left: 12, top: 12, width: 30, height: 20 }),
    imageFrame('c', { zIndex: 5, left: 20, top: 25, width: 25, height: 20 }),
  ];
  const page = buildPage(children);
  const text = findFrame(page, 'tf');
  assert(text.lockupOrderKey === null, 'lockupOrderKey === null (비lockup)');
  assert(
    page.childFrameEngines.every(entry => entry.lockupOrderKey === null),
    '전 프레임 lockupOrderKey === null',
  );
  const candidates = page.childFrameEngines.filter(entry => entry !== text);
  const actual = filterOverlayCandidates(text, candidates).map(entry => entry.data.id);
  const legacy = candidates
    .filter(entry => entry.renderZIndex > text.renderZIndex)
    .filter(entry => getOverlayWrapMode(entry) !== 'none')
    .filter(entry => checkTextWrapMm(entry.rotatedAabbOf(), text.rotatedAabbOf()))
    .map(entry => entry.data.id);
  assert(JSON.stringify(actual) === JSON.stringify(legacy), `기존 strict z 결과와 동일 (${actual.join(',')})`);
}

console.log('\nT-7. I4 전제 — memberIds 순서 === 형제 배열 인덱스 순서');
{
  const doc = documentWith([
    pageData([textFrame('tf', { zIndex: 2 }), imageFrame('img', { zIndex: 0 })]),
  ]);
  const built = buildLockupDocument(doc, ['tf', 'img'], 'L');
  const page = buildPage(built.document.pages[0].children);
  const orders = built.lockup.memberIds.map((id, index) => {
    const engine = findFrame(page, id);
    return engine.lockupOrderKey?.order === index;
  });
  assert(orders.every(Boolean), `memberIds 순 인덱스 === 형제 배열 인덱스 (${built.lockup.memberIds.join(',')})`);
}

console.log('\nT-8a. I7′ — lockupId 부여만으로 overlayElements 캐시가 무효화된다');
{
  const { text, image } = buildPair([textFrame('tf'), imageFrame('img')], 'tf', 'img');
  assert(!overlayIds(text).includes('img'), '초기(비lockup 동률 z) — 회피 없음 (캐시 충전)');
  text.data = { ...text.data, lockupId: 'L' };
  image.data = { ...image.data, lockupId: 'L' };
  assert(overlayIds(text).includes('img'), '추가 mutation 없이 재평가 — I 회피 (I7′ 없으면 FAIL)');
}

console.log('\nT-8b. 캐시 스테일 회귀 — create 경로(엔진 재사용)에서 즉시 회피');
{
  const initial = [textFrame('tf'), imageFrame('img')];
  const page = buildPage(initial);
  const text = findFrame(page, 'tf');
  const para = findFrame(page, 'tf-para');
  assert(!overlayIds(text).includes('img'), 'create 전 — 회피 없음');
  const next = initial.map(child => ({ ...child, lockupId: 'L' }));
  page.layout(next);
  assert(overlayIds(text).includes('img'), 'create 후 재평가 — I 회피');
  assert(splitLineCount(para) > 0, `create 후 재래핑 — 파트 분할 (${splitLineCount(para)})`);
}

console.log('\nT-9. INV-A (F6-①) — create가 기존 명확 z 회피를 보존한다');
{
  const doc = documentWith([pageData([textFrame('tf', { zIndex: 1 }), imageFrame('img', { zIndex: 2 })])]);
  const before = buildPage(doc.pages[0].children);
  const beforeText = findFrame(before, 'tf');
  assert(overlayIds(beforeText).includes('img'), 'create 전 — T가 I를 회피 (z 1 < 2)');
  const built = buildLockupDocument(doc, ['tf', 'img'], 'L');
  const after = buildPage(built.document.pages[0].children);
  const afterText = findFrame(after, 'tf');
  const afterPara = findFrame(after, 'tf-para');
  assert(overlayIds(afterText).includes('img'), 'create 후 — 동일 회피 (tie-break)');
  assert(splitLineCount(afterPara) > 0, 'create 후 — 파트 분할 유지');
}

console.log('\nT-10. INV-B (F6-②) — T-1(z=0 동률) 상태에서 disband');
{
  const doc = documentWith([pageData([textFrame('tf'), imageFrame('img')])]);
  const built = buildLockupDocument(doc, ['tf', 'img'], 'L');
  const lockupPage = buildPage(built.document.pages[0].children);
  const lockupText = findFrame(lockupPage, 'tf');
  const lockupSplit = splitLineCount(findFrame(lockupPage, 'tf-para'));
  const disbanded = buildDisbandLockupDocument(built.document, 'L');
  const frames = disbanded.document.pages[0].children;
  const zOf = id => frames.find(child => child.id === id).zIndex;
  const page = buildPage(frames);
  const text = findFrame(page, 'tf');
  assert(overlayIds(lockupText).includes('img'), 'disband 전 — T가 I를 회피');
  assert(zOf('tf') === 0 && zOf('img') === 1, `disband z 바닥 보정 (tf=${zOf('tf')}, img=${zOf('img')})`);
  assert(overlayIds(text).includes('img'), 'disband 후 — 동일 회피 (연속 z)');
  assert(splitLineCount(findFrame(page, 'tf-para')) === lockupSplit, 'disband 전후 분할 라인 수 동일');
}

console.log('\nT-11. 위 멤버가 컨테이너 프레임(text-frame 자식)');
{
  const container = frame('container', {
    left: 30,
    top: 20,
    width: 40,
    height: 30,
    lockupId: 'L',
    children: [
      frame('inner', {
        left: 0,
        top: 0,
        width: 40,
        height: 30,
        children: {
          id: 'inner-para',
          type: 'text-frame',
          content: '가나다',
          column: 1,
          gap: 3,
          paragraphStyle: {},
          textStyle: {},
        },
      }),
    ],
  });
  const { text, para } = buildPair([textFrame('tf', { lockupId: 'L' }), container], 'tf', 'container');
  assert(overlayIds(text).includes('container'), 'T가 컨테이너 프레임을 회피 (bounding-box)');
  assert(splitLineCount(para) > 0, '컨테이너 AABB 기준 파트 분할');
}

console.log('\nT-12. 회전된 위 멤버 — rotatedAabbOf 기준');
{
  const barChildren = () => ({
    id: 'rot-img',
    type: 'image',
    url: '',
    dpi: 72,
    textWrapMode: 'frame',
    objectFit: 'none',
    x: 0,
    y: 0,
    width: 10,
    height: 100,
  });
  const bar = (rotation) => frame('rot', {
    left: 100,
    top: 10,
    width: 10,
    height: 100,
    lockupId: 'L',
    contentType: 'image',
    ...(rotation === 0 ? {} : { rotation }),
    children: barChildren(),
  });
  const flat = buildPair(
    [textFrame('tf', { lockupId: 'L', left: 10, top: 50, width: 70, height: 20 }), bar(0)],
    'tf',
    'rot',
  );
  const rotated = buildPair(
    [textFrame('tf', { lockupId: 'L', left: 10, top: 50, width: 70, height: 20 }), bar(90)],
    'tf',
    'rot',
  );
  assert(!overlayIds(flat.text).includes('rot'), '비회전 — absRect 비겹침으로 회피 없음');
  assert(overlayIds(rotated.text).includes('rot'), '회전 90° — rotatedAabbOf 겹침으로 회피');
  const flatSig = JSON.stringify(flat.para.columnContents);
  const rotatedSig = JSON.stringify(rotated.para.columnContents);
  assert(flatSig !== rotatedSig, '회전 위 멤버가 라인 배치를 실제로 변경');
}

console.log('\nT-13a. 컨테이너 프레임 내부 lockup — 부모 무관 tie-break·캐시 히트');
{
  const container = frame('container', {
    left: 10,
    top: 10,
    width: 120,
    height: 100,
    children: [
      textFrame('tf', { left: 5, top: 5, width: 70, height: 60, lockupId: 'L' }),
      imageFrame('img', { left: 25, top: 15, width: 40, height: 30, lockupId: 'L' }),
    ],
  });
  const page = buildPage([container]);
  const text = findFrame(page, 'tf');
  const para = findFrame(page, 'tf-para');
  assert(text.lockupOrderKey?.lockupId === 'L', '내부 멤버 lockupOrderKey 노출');
  assert(text.lockupOrderKey === text.lockupOrderKey, '컨테이너 부모 캐시 히트 (동일 참조)');
  assert(overlayIds(text).includes('img'), '내부 멤버 간 tie-break 정상');
  assert(splitLineCount(para) > 0, '내부 회피 파트 분할');
}

console.log('\nT-13b. 걸침(crossPage) 프레임 내부 lockup — 스팬 로직 무간섭');
{
  const spanChildren = [
    frame('span-tf', {
      position: 'static',
      left: 0,
      top: 0,
      width: 4,
      height: 12,
      lockupId: 'SL',
      children: {
        id: 'span-tf-para',
        type: 'text-frame',
        content: CONTENT,
        column: 1,
        gap: 3,
        paragraphStyle: {},
        textStyle: {},
      },
    }),
    frame('span-img', {
      position: 'static',
      left: 2,
      top: 2,
      width: 2,
      height: 6,
      lockupId: 'SL',
      children: {
        id: 'span-img-img',
        type: 'image',
        url: '',
        dpi: 72,
        textWrapMode: 'frame',
        objectFit: 'none',
        x: 0,
        y: 0,
        width: 2,
        height: 6,
      },
    }),
  ];
  const pages = [
    pageData([
      frame('span-frame', {
        position: 'static',
        left: 0,
        top: 0,
        width: 6,
        height: 20,
        zIndex: 1,
        crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
        children: spanChildren,
      }),
    ], 'cp-1'),
    pageData([], 'cp-2'),
    pageData([], 'cp-3'),
  ];
  const docData = {
    ...documentWith(pages, [{ uid: 'SL', parentId: 'span-frame', memberIds: ['span-tf', 'span-img'] }]),
    slotMode: 'positional',
    spreadPages: 3,
  };
  const pageEngines = pages.map(page => {
    const engine = PageEngine.create(page, fontLoader, colorRegistry, 3.78);
    engine.layout(page.children ?? []);
    return engine;
  });
  const docEngine = DocumentEngine.create(docData, fontLoader, colorRegistry, 3.78);
  docEngine.adoptPageEngines(pageEngines);
  docEngine.crossPageSpan = true;
  docEngine.layout();

  const span = docEngine.findEngineById('span-frame');
  const text = docEngine.findEngineById('span-tf');
  const image = docEngine.findEngineById('span-img');
  const para = docEngine.findEngineById('span-tf-para');
  assert(Boolean(span?.crossPageSpan), '걸침 해석 적용 (crossPageSpan 존재)');
  assert(text?.lockupOrderKey?.lockupId === 'SL' && image?.lockupOrderKey?.lockupId === 'SL', '걸침 내부 멤버 tie-break 키 노출');
  assert(text.lockupOrderKey.order < image.lockupOrderKey.order, 'memberIds 순서 정합');
  assert(overlayIds(text).includes('span-img'), '내부 위 멤버 회피 (스팬 로직 무간섭)');
  assert(splitLineCount(para) > 0, '걸침 프레임 내부 텍스트 파트 분할');
}

console.log('\nT-14. T-1 ↔ T-10 왕복 — disband 후 재create 회피 보존');
{
  const doc = documentWith([pageData([textFrame('tf'), imageFrame('img')])]);
  const first = buildLockupDocument(doc, ['tf', 'img'], 'L1');
  const disbanded = buildDisbandLockupDocument(first.document, 'L1');
  const second = buildLockupDocument(disbanded.document, ['tf', 'img'], 'L2');
  const page = buildPage(second.document.pages[0].children);
  const text = findFrame(page, 'tf');
  assert(overlayIds(text).includes('img'), '재create 후 — T가 I를 회피');
  assert(splitLineCount(findFrame(page, 'tf-para')) > 0, '재create 후 — 파트 분할');
}

console.log('\nT-15. z-index 재정렬 — lockup 유닛 bring-to-front이 내부 순서를 보존한다');
{
  const children = [
    textFrame('tf', { zIndex: 1, lockupId: 'L' }),
    imageFrame('img', { zIndex: 1, lockupId: 'L' }),
    imageFrame('other', { zIndex: 5, left: 20, top: 12, width: 30, height: 20 }),
  ];
  const doc = documentWith([pageData(children)], [
    { uid: 'L', parentId: 'page-1', memberIds: ['tf', 'img'] },
  ]);
  const before = buildPage(children);
  const beforeText = findFrame(before, 'tf');
  assert(overlayIds(beforeText).includes('other'), '재정렬 전 — 비멤버 N이 위 (회피)');
  assert(overlayIds(beforeText).includes('img'), '재정렬 전 — 같은 lockup I 회피');

  const reordered = buildZOrderDocument(doc, ['tf', 'img'], 'bring-to-front');
  const after = buildPage(reordered.document.pages[0].children);
  const afterText = findFrame(after, 'tf');
  assert(overlayIds(afterText).includes('img'), '재정렬 후 — 내부 순서 보존 (I 회피 유지)');
  assert(!overlayIds(afterText).includes('other'), '재정렬 후 — 유닛이 N 위로 (N 회피 해제)');
  assert(
    JSON.stringify(reordered.document.pages[0].children.map(child => child.id))
      === JSON.stringify(children.map(child => child.id)),
    'children 배열 순서 불변 (tie-break 순서 소스 무영향)',
  );
  assert(
    JSON.stringify(reordered.document.lockups[0].memberIds) === JSON.stringify(['tf', 'img']),
    'memberIds 순서 불변',
  );
}

console.log('\nT-16. 두 lockup 재정렬 — 내부 일관성 + lockup 간 무회피 유지');
{
  const children = [
    textFrame('t1', { zIndex: 2, lockupId: 'L1' }),
    imageFrame('i1', { zIndex: 2, lockupId: 'L1' }),
    textFrame('t2', { zIndex: 2, lockupId: 'L2', left: 14, top: 14 }),
    imageFrame('i2', { zIndex: 2, lockupId: 'L2', left: 22, top: 18 }),
  ];
  const doc = documentWith([pageData(children)], [
    { uid: 'L1', parentId: 'page-1', memberIds: ['t1', 'i1'] },
    { uid: 'L2', parentId: 'page-1', memberIds: ['t2', 'i2'] },
  ]);
  const before = buildPage(children);
  const beforeT1 = findFrame(before, 't1');
  assert(!overlayIds(beforeT1).includes('i2'), '재정렬 전 — 다른 lockup 무회피');

  const reordered = buildZOrderDocument(doc, ['t1', 'i1'], 'bring-to-front');
  const after = buildPage(reordered.document.pages[0].children);
  const afterT1 = findFrame(after, 't1');
  const afterT2 = findFrame(after, 't2');
  assert(overlayIds(afterT1).includes('i1'), '재정렬 후 — L1 내부 회피 유지');
  assert(overlayIds(afterT2).includes('i2'), '재정렬 후 — L2 내부 회피 유지');
  assert(!overlayIds(afterT1).includes('i2'), '재정렬 후 — lockup 간 무회피 유지');
  assert(
    JSON.stringify(reordered.document.pages[0].children.map(child => child.id))
      === JSON.stringify(children.map(child => child.id)),
    'children 배열 순서 불변',
  );
}

console.log(`\n=== Results: ${passCount} passed, ${failCount} failed ===`);
process.exit(failCount > 0 ? 1 : 0);
