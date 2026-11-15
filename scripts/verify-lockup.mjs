/**
 * lockup 엔진/직렬화 검증 스크립트.
 *
 * Phase 0 범위: 데이터 모델·정규화(검증·prune·lockupId 정합·memberIds 정렬)와
 * lockup 미사용 문서의 byte-identity를 검증한다. 생명주기 API(create/disband)는
 * Phase 1에서 이 파일에 추가된다.
 *
 * 실행: npx tsx scripts/verify-lockup.mjs
 *
 * @file scripts/verify-lockup.mjs
 */

import { normalizeDocumentData } from '../src/types/layout/document.type.ts';
import { buildLockupDocument, buildDisbandLockupDocument, validateLockupCreation } from '../src/engine/lockup-engine.ts';
import { clampLockupDelta } from '../src/utils/lockup-delta.ts';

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

/**
 * 두 값을 JSON 기준으로 비교한다.
 *
 * @param {unknown} actual - 실제 값
 * @param {unknown} expected - 기대 값
 * @returns {boolean} JSON 직렬화 결과가 같으면 true
 * @throws 없음
 */
function jsonEqual(actual, expected) {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

/**
 * 테스트용 프레임 데이터를 만든다.
 *
 * @param {string} id - 프레임 id
 * @param {Record<string, unknown>} [extra] - 추가 필드
 * @returns {Record<string, unknown>} 프레임 데이터
 * @throws 없음
 */
function frame(id, extra = {}) {
  return { type: 'frame', id, left: 0, top: 0, width: 1, height: 1, ...extra };
}

/**
 * 테스트용 페이지 데이터를 만든다.
 *
 * @param {Record<string, unknown>[]} children - 프레임 배열
 * @param {string} [id] - 페이지 id
 * @returns {Record<string, unknown>} 페이지 데이터
 * @throws 없음
 */
function page(children, id = 'page-1') {
  return { id, width: 257, height: 370, columns: 6, gap: 3, paragraphStyle: {}, textStyle: {}, children };
}

/**
 * 테스트용 문서 데이터를 만든다.
 *
 * @param {Record<string, unknown>[]} pages - 페이지 배열
 * @param {unknown} [lockups] - lockup 배열 (생략 시 필드 없음)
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
 * 첫 페이지의 프레임 자식 배열을 반환한다.
 *
 * @param {ReturnType<typeof normalizeDocumentData>} normalized - 정규화 문서
 * @returns {Record<string, unknown>[]} 프레임 배열
 * @throws 없음
 */
function firstPageFrames(normalized) {
  return normalized.pages[0]?.children ?? [];
}

console.log('\n=== lockup engine/serialization verification ===\n');

console.log('1. lockup 미사용 문서 byte-identity');
{
  const input = documentWith([page([frame('a'), frame('b')])]);
  const normalized = normalizeDocumentData(input);
  assert(!('lockups' in normalized), 'lockups 필드가 방출되지 않는다');
  assert(!('lockupId' in firstPageFrames(normalized)[0]), 'lockupId 필드가 방출되지 않는다');
  assert(
    jsonEqual(normalizeDocumentData(JSON.parse(JSON.stringify(normalized))), normalized),
    '정규화가 멱등이다 (JSON 왕복 후 동일)',
  );
}

console.log('\n2. 유효 lockup 보존·정합');
{
  const input = documentWith(
    [page([frame('a'), frame('b')])],
    [{ uid: 'L', parentId: 'page-1', memberIds: ['b', 'a'] }],
  );
  const normalized = normalizeDocumentData(input);
  assert(normalized.lockups?.length === 1, 'lockup 1건이 보존된다');
  assert(jsonEqual(normalized.lockups?.[0]?.memberIds, ['a', 'b']), 'memberIds가 부모 children 순서로 정렬된다');
  assert(firstPageFrames(normalized)[0]?.lockupId === 'L', '첫 멤버 lockupId가 정합된다');
  assert(firstPageFrames(normalized)[1]?.lockupId === 'L', '둘째 멤버 lockupId가 정합된다');
  assert(
    jsonEqual(normalizeDocumentData(JSON.parse(JSON.stringify(normalized))), normalized),
    'lockup 포함 문서가 JSON 왕복에서 보존된다',
  );
}

console.log('\n3. orphan lockupId 제거');
{
  const normalized = normalizeDocumentData(documentWith([page([frame('a', { lockupId: 'MISSING' })])]));
  assert(!('lockups' in normalized), '레지스트리가 없으면 lockups 필드가 없다');
  assert(!('lockupId' in firstPageFrames(normalized)[0]), '레지스트리에 없는 lockupId가 제거된다');
}

console.log('\n4. 빈 lockups 배열은 필드 생략');
{
  const normalized = normalizeDocumentData(documentWith([page([frame('a')])], []));
  assert(!('lockups' in normalized), '빈 배열은 방출되지 않는다');
}

console.log('\n5. 잘못된 lockup 엔트리 drop');
{
  const twoPages = () => [page([frame('a')], 'page-1'), page([frame('b')], 'page-2')];
  const cases = [
    ['멤버 2개 미만', [{ uid: 'L', parentId: 'page-1', memberIds: ['a'] }], [page([frame('a')])]],
    ['부모 불일치', [{ uid: 'L', parentId: 'page-1', memberIds: ['a', 'b'] }], twoPages()],
    [
      'position 불일치',
      [{ uid: 'L', parentId: 'page-1', memberIds: ['a', 'b'] }],
      [page([frame('a'), frame('b', { position: 'absolute' })])],
    ],
    [
      'role ad 포함',
      [{ uid: 'L', parentId: 'page-1', memberIds: ['a', 'b'] }],
      [page([frame('a'), frame('b', { role: 'ad' })])],
    ],
    [
      'crossPage 포함',
      [{ uid: 'L', parentId: 'page-1', memberIds: ['a', 'b'] }],
      [page([frame('a'), frame('b', { crossPage: { direction: 'next', destCount: 1, destWidth: 1 } })])],
    ],
    ['존재하지 않는 멤버', [{ uid: 'L', parentId: 'page-1', memberIds: ['a', 'zzz'] }], [page([frame('a')])]],
    ['중복 멤버 id', [{ uid: 'L', parentId: 'page-1', memberIds: ['a', 'a'] }], [page([frame('a')])]],
  ];
  for (const [name, lockups, pages] of cases) {
    const normalized = normalizeDocumentData(documentWith(pages, lockups));
    const dropped = !normalized.lockups || normalized.lockups.length === 0;
    assert(dropped, `${name}: 엔트리가 drop된다`);
    assert(firstPageFrames(normalized).every(f => !('lockupId' in f)), `${name}: 멤버 lockupId가 남지 않는다`);
  }
}

console.log('\n5b. 중복 uid는 첫 엔트리만 유지');
{
  const normalized = normalizeDocumentData(documentWith(
    [page([frame('a'), frame('b')])],
    [
      { uid: 'L', parentId: 'page-1', memberIds: ['a', 'b'] },
      { uid: 'L', parentId: 'page-1', memberIds: ['b', 'a'] },
    ],
  ));
  assert(normalized.lockups?.length === 1, '중복 uid 엔트리 1건만 남는다');
  assert(jsonEqual(normalized.lockups?.[0]?.memberIds, ['a', 'b']), '첫 엔트리의 memberIds가 유지된다');
}

console.log('\n6. 중첩 lockup 제거');
{
  const nested = documentWith(
    [page([frame('a', { children: [frame('n'), frame('m')] }), frame('b')])],
    [
      { uid: 'L1', parentId: 'page-1', memberIds: ['a', 'b'] },
      { uid: 'L2', parentId: 'a', memberIds: ['n', 'm'] },
    ],
  );
  const normalized = normalizeDocumentData(nested);
  assert(normalized.lockups?.length === 1 && normalized.lockups[0].uid === 'L1', '중첩 lockup(L2)이 제거된다');
  assert(firstPageFrames(normalized)[0]?.children?.[0]?.lockupId === undefined, '중첩 멤버 lockupId가 제거된다');
}

console.log('\n7. 한 프레임의 중복 소속 제거');
{
  const duplicated = documentWith(
    [page([frame('a'), frame('b')])],
    [
      { uid: 'L1', parentId: 'page-1', memberIds: ['a', 'b'] },
      { uid: 'L2', parentId: 'page-1', memberIds: ['a', 'b'] },
    ],
  );
  const normalized = normalizeDocumentData(duplicated);
  assert(normalized.lockups?.length === 1 && normalized.lockups[0].uid === 'L1', '먼저 등록된 lockup만 남는다');
  assert(firstPageFrames(normalized)[0]?.lockupId === 'L1', '중복 소속 프레임은 첫 lockup을 가리킨다');
}

console.log('\n8. createLockup 문서 조립');
{
  // 부모 children 순서 [a, b] ≠ z 오름차순 [b(2), a(7)]
  const input = documentWith([page([frame('a', { zIndex: 7 }), frame('b', { zIndex: 2 })])]);
  const built = buildLockupDocument(input, ['a', 'b'], 'L');
  assert(built !== null, '유효 입력이 생성된다');
  assert(jsonEqual(built?.lockup.memberIds, ['b', 'a']), 'memberIds가 z 오름차순으로 정렬된다');
  const frames = built.document.pages[0].children;
  assert(jsonEqual(frames.map(f => f.id), ['b', 'a']), 'children이 z 오름차순으로 재배열된다');
  assert(frames.every(f => f.zIndex === 7), '전 멤버 공유 z = max(멤버 z)');
  assert(frames.every(f => f.lockupId === 'L'), '전 멤버 lockupId가 부여된다');
  assert(input.pages[0].children.every(f => !('lockupId' in f)), '원본 문서가 변이되지 않는다');
}

console.log('\n9. disbandLockup 문서 조립 (연속 z 재할당)');
{
  const created = buildLockupDocument(
    documentWith([page([frame('a', { zIndex: 2 }), frame('b', { zIndex: 7 })])]),
    ['a', 'b'],
    'L',
  );
  const disbanded = buildDisbandLockupDocument(created.document, 'L');
  assert(disbanded !== null, '해제 결과가 생성된다');
  assert(jsonEqual(disbanded?.lockup.memberIds, ['a', 'b']), '해제 이벤트용 멤버 목록이 보존된다');
  assert(!('lockups' in disbanded.document), '마지막 lockup 해제 시 레지스트리 필드가 생략된다');
  const frames = disbanded.document.pages[0].children;
  assert(frames.every(f => !('lockupId' in f)), '멤버 lockupId가 제거된다');
  // memberIds ['a', 'b'](z 오름차순) → a = shared-1, b = shared (연속, 최상단 유지)
  const a = frames.find(f => f.id === 'a');
  const b = frames.find(f => f.id === 'b');
  assert(a.zIndex === 6, `a z 재할당 = 6 (actual ${a.zIndex})`);
  assert(b.zIndex === 7, `b z 재할당 = 7 (actual ${b.zIndex})`);
  assert(b.zIndex === a.zIndex + 1, '연속 z (b = a + 1)');
}

console.log('\n9b. disbandLockup 하위 형제 shift (끼어있는 경우)');
{
  // 멤버 a(5), b(2) + 비멤버 d(4)가 사이에 끼임
  const input = documentWith([page([
    frame('a', { zIndex: 5 }),
    frame('b', { zIndex: 2 }),
    frame('d', { zIndex: 4 }),
  ])]);
  const created = buildLockupDocument(input, ['a', 'b'], 'L');
  const disbanded = buildDisbandLockupDocument(created.document, 'L');
  const frames = disbanded.document.pages[0].children;
  const a = frames.find(f => f.id === 'a');
  const b = frames.find(f => f.id === 'b');
  const d = frames.find(f => f.id === 'd');
  assert(a.zIndex === 5 && b.zIndex === 4, `멤버 연속 z (a=5, b=4) — a=${a.zIndex}, b=${b.zIndex}`);
  assert(d.zIndex === 3, `하위 형제 shift (d=3) — d=${d.zIndex}`);
  assert(a.zIndex > b.zIndex && b.zIndex > d.zIndex, '스택킹 순서 보존 (a > b > d)');
}

console.log('\n9f. disbandLockup z 상한 경계 (Z_INDEX_MAX_LAYOUT)');
{
  // 오염/포화 입력: 공유 z가 상한을 넘는 lockup — 멤버 z는 90000으로 클램프.
  const over = documentWith(
    [page([
      frame('a', { zIndex: 90005, lockupId: 'L' }),
      frame('b', { zIndex: 90005, lockupId: 'L' }),
    ])],
    [{ uid: 'L', parentId: 'page-1', memberIds: ['a', 'b'] }],
  );
  const overDisbanded = buildDisbandLockupDocument(over, 'L');
  assert(overDisbanded !== null, '상한 초과 공유 z 해제 결과 생성');
  const overFrames = overDisbanded.document.pages[0].children;
  const overMembers = overFrames.filter((f) => f.id === 'a' || f.id === 'b');
  assert(
    overMembers.length === 2 && overMembers.every((f) => f.zIndex <= 90000),
    `멤버 z 상한 ≤ 90000 (actual ${overMembers.map((f) => f.zIndex).join(',')})`,
  );

  // 상한 직전 포화: 블록이 90000에 정확히 맞고 하위 형제는 1 shift된다.
  const near = documentWith(
    [page([
      frame('low', { zIndex: 89998 }),
      frame('a', { zIndex: 89999, lockupId: 'L' }),
      frame('b', { zIndex: 89999, lockupId: 'L' }),
    ])],
    [{ uid: 'L', parentId: 'page-1', memberIds: ['a', 'b'] }],
  );
  const nearDisbanded = buildDisbandLockupDocument(near, 'L');
  assert(nearDisbanded !== null, '상한 직전 해제 결과 생성');
  const nearFrames = nearDisbanded.document.pages[0].children;
  const nearA = nearFrames.find((f) => f.id === 'a');
  const nearB = nearFrames.find((f) => f.id === 'b');
  const nearLow = nearFrames.find((f) => f.id === 'low');
  assert(nearA.zIndex === 89998 && nearB.zIndex === 89999,
    `상한 직전 연속 z (a=89998, b=89999) — a=${nearA.zIndex}, b=${nearB.zIndex}`);
  assert(nearLow.zIndex === 89997, `하위 형제 1 shift (low=89997) — low=${nearLow.zIndex}`);
  assert(nearFrames.every((f) => f.zIndex <= 90000), '전 프레임 z 상한 ≤ 90000');
}

console.log('\n9c. disbandLockup 바닥(z=0) — 음수 z 방지·순서 보존');
{
  // 전 멤버 z=0 + 동률 비멤버 z=0 → 기본 블록 하단이 -1이 되므로 블록을 들어올린다.
  const input = documentWith([page([frame('a'), frame('b'), frame('n')])]);
  const created = buildLockupDocument(input, ['a', 'b'], 'L');
  const disbanded = buildDisbandLockupDocument(created.document, 'L');
  const frames = disbanded.document.pages[0].children;
  const zOf = id => frames.find(f => f.id === id).zIndex;
  assert(frames.every(f => f.zIndex >= 0), `음수 z 없음 (${frames.map(f => `${f.id}:${f.zIndex}`).join(',')})`);
  assert(zOf('a') < zOf('b'), '멤버 순서 보존 (a < b)');
  assert(zOf('b') === zOf('a') + 1, '멤버 연속 z');
}
{
  // 하단 멤버가 0(shared=1, count=2) + 하위 형제 z=0 → 기존 shift는 -1을 만든다.
  const input = documentWith([page([
    frame('low', { zIndex: 0 }),
    frame('a', { zIndex: 1 }),
    frame('b', { zIndex: 1 }),
  ])]);
  const created = buildLockupDocument(input, ['a', 'b'], 'L');
  const disbanded = buildDisbandLockupDocument(created.document, 'L');
  const frames = disbanded.document.pages[0].children;
  const zOf = id => frames.find(f => f.id === id).zIndex;
  assert(frames.every(f => f.zIndex >= 0), `음수 z 없음 (${frames.map(f => `${f.id}:${f.zIndex}`).join(',')})`);
  assert(zOf('low') === 0, `하위 형제 z=0 유지 (actual ${zOf('low')})`);
  assert(zOf('a') > zOf('low') && zOf('b') > zOf('low'), '하위 형제가 멤버 아래 유지');
}
{
  // 전 멤버 z=0 + 상위 형제 z=5 → 들어올린 델타만큼 상위도 올려 순서 보존.
  const input = documentWith([page([
    frame('a'),
    frame('b'),
    frame('top', { zIndex: 5 }),
  ])]);
  const created = buildLockupDocument(input, ['a', 'b'], 'L');
  const disbanded = buildDisbandLockupDocument(created.document, 'L');
  const frames = disbanded.document.pages[0].children;
  const zOf = id => frames.find(f => f.id === id).zIndex;
  assert(frames.every(f => f.zIndex >= 0), '음수 z 없음');
  assert(zOf('b') < zOf('top'), `상위 형제가 최상단 멤버 위 유지 (b=${zOf('b')}, top=${zOf('top')})`);
  assert(zOf('top') === 6, `상위 형제 델타 반영 (actual ${zOf('top')})`);
}

console.log('\n9d. disband z 제외 규칙·최하단 하위 형제 바닥');
{
  // ad(미지정/91000)·lock·예약 z(90000) 프레임은 disband z 재배치에서 변조되지 않는다.
  const input = documentWith([page([
    frame('a'),
    frame('b'),
    frame('ad-undefined', { role: 'ad' }),
    frame('ad-z', { role: 'ad', zIndex: 91000 }),
    frame('locked', { lock: true }),
    frame('reserved', { zIndex: 90000 }),
  ])]);
  const created = buildLockupDocument(input, ['a', 'b'], 'L');
  const disbanded = buildDisbandLockupDocument(created.document, 'L');
  const frames = disbanded.document.pages[0].children;
  const byId = id => frames.find(f => f.id === id);
  assert(!('zIndex' in byId('ad-undefined')), 'ad(미지정 z)에 zIndex를 주입하지 않는다');
  assert(byId('ad-z').zIndex === 91000, `ad(91000) z 보존 (actual ${byId('ad-z').zIndex})`);
  assert(byId('locked').zIndex === undefined, 'lock 프레임 z 미변경');
  assert(byId('reserved').zIndex === 90000, `예약 z(90000) 보존 (actual ${byId('reserved').zIndex})`);
  assert(frames.every(f => (f.zIndex ?? 0) >= 0), '음수 z 없음');
}
{
  // 최하단 하위 형제(s0=0)가 shift로 음수가 되는 배치 — 블록을 들어올려 순서 보존.
  const input = documentWith([page([
    frame('s1', { zIndex: 1 }),
    frame('s0', { zIndex: 0 }),
    frame('a', { zIndex: 2 }),
    frame('b', { zIndex: 2 }),
  ])]);
  const created = buildLockupDocument(input, ['a', 'b'], 'L');
  const disbanded = buildDisbandLockupDocument(created.document, 'L');
  const frames = disbanded.document.pages[0].children;
  const zOf = id => frames.find(f => f.id === id).zIndex;
  assert(zOf('s0') === 0 && zOf('s1') === 1, `하위 형제 z 보존 (s0=${zOf('s0')}, s1=${zOf('s1')})`);
  assert(
    zOf('s0') < zOf('s1') && zOf('s1') < zOf('a') && zOf('a') < zOf('b'),
    `스택킹 순서 보존 (${frames.map(f => `${f.id}:${f.zIndex}`).join(',')})`,
  );
}

console.log('\n10. §6.1 검증 코드');
{
  const twoPages = () => [page([frame('a')], 'page-1'), page([frame('b')], 'page-2')];
  const expectCode = (name, memberIds, doc, code) => {
    const result = validateLockupCreation(doc, memberIds);
    assert(!result.ok && result.code === code, `${name}: ${code}`);
  };
  expectCode('멤버 2개 미만', ['a'], documentWith([page([frame('a')])]), 'LOCKUP_TOO_FEW');
  expectCode('미존재 멤버', ['a', 'zzz'], documentWith([page([frame('a')])]), 'LOCKUP_NO_PARENT');
  expectCode('부모 불일치', ['a', 'b'], documentWith(twoPages()), 'LOCKUP_PARENT_MISMATCH');
  expectCode(
    'position 불일치',
    ['a', 'b'],
    documentWith([page([frame('a'), frame('b', { position: 'absolute' })])]),
    'LOCKUP_POSITION_MISMATCH',
  );
  expectCode(
    'role 금지',
    ['a', 'b'],
    documentWith([page([frame('a'), frame('b', { role: 'header' })])]),
    'LOCKUP_ROLE_FORBIDDEN',
  );
  expectCode(
    '이미 멤버',
    ['a', 'b'],
    documentWith([page([frame('a'), frame('b', { lockupId: 'X' })])]),
    'LOCKUP_ALREADY_MEMBER',
  );
  expectCode(
    'crossPage 멤버',
    ['a', 'b'],
    documentWith([page([frame('a'), frame('b', { crossPage: { direction: 'next', destCount: 1, destWidth: 1 } })])]),
    'LOCKUP_CROSSPAGE_MEMBER',
  );
  expectCode(
    '중첩 (자손이 lockup 멤버)',
    ['a', 'b'],
    documentWith(
      [page([frame('a', { children: [frame('n', { lockupId: 'X' }), frame('m', { lockupId: 'X' })] }), frame('b')])],
      [{ uid: 'X', parentId: 'a', memberIds: ['n', 'm'] }],
    ),
    'LOCKUP_NESTED',
  );
}

console.log('\n11. clampLockupDelta — union 균일 시프트');
{
  const staticShift = clampLockupDelta(
    [
      { left: -2, top: 1, width: 2, height: 3 },
      { left: 1, top: 4, width: 2, height: 2 },
    ],
    -2,
    1,
    { mode: 'static', columnCount: 6, maxLineBottom: 20 },
  );
  assert(staticShift.deltaLeft === 0, 'static: 좌측 경계 초과분을 균일 시프트한다');
  assert(staticShift.deltaTop === 1, 'static: 경계 내 세로 델타는 유지한다');

  const absoluteShift = clampLockupDelta(
    [
      { left: 100, top: 10, width: 20, height: 20 },
      { left: 110, top: 20, width: 20, height: 20 },
    ],
    10,
    0,
    { mode: 'absolute', parentWidth: 120, parentHeight: 100 },
  );
  assert(absoluteShift.deltaLeft === 0, 'absolute: 우측 경계 초과분을 균일 시프트한다');

  const unchanged = clampLockupDelta(
    [{ left: 1, top: 1, width: 2, height: 2 }],
    0,
    0,
    { mode: 'absolute', parentWidth: 120, parentHeight: 100 },
  );
  assert(unchanged.deltaLeft === 0 && unchanged.deltaTop === 0, '경계 내에서는 델타가 불변이다');
}

console.log('\n12. 멤버 삭제 후 cascade prune');
{
  const created = buildLockupDocument(
    documentWith([page([frame('a'), frame('b'), frame('c')])]),
    ['a', 'b'],
    'L',
  );
  const remaining = documentWith(
    [page(created.document.pages[0].children.filter(child => child.id !== 'b'))],
    created.document.lockups,
  );
  const normalized = normalizeDocumentData(remaining);
  assert(!('lockups' in normalized), '멤버가 2개 미만이 된 lockup은 제거된다');
  assert(!('lockupId' in normalized.pages[0].children.find(child => child.id === 'a')), '남은 멤버의 lockupId도 제거된다');
}

console.log('\n13. 부모 소실 후 orphan prune');
{
  const nested = documentWith(
    [page([frame('a', { children: [frame('n'), frame('m')] })])],
    [{ uid: 'L', parentId: 'a', memberIds: ['n', 'm'] }],
  );
  const orphaned = {
    ...nested,
    pages: [page([frame('x')])],
  };
  const normalized = normalizeDocumentData(orphaned);
  assert(!('lockups' in normalized), '부모가 사라진 lockup은 제거된다');
}

console.log('\n14. 페이지 삭제 시 orphan lockup prune');
{
  const original = documentWith(
    [page([frame('a'), frame('b')], 'page-1'), page([frame('c')], 'page-2')],
    [{ uid: 'L', parentId: 'page-1', memberIds: ['a', 'b'] }],
  );
  const afterPageDelete = { ...original, pages: [original.pages[1]] };
  const normalized = normalizeDocumentData(afterPageDelete);
  assert(!('lockups' in normalized), '페이지 삭제 후 lockup 엔트리가 제거된다');
  assert(
    normalized.pages[0].children.every(child => !('lockupId' in child)),
    '남은 프레임에 lockupId가 남지 않는다',
  );
}

console.log(`\n결과: ${passCount} passed, ${failCount} failed\n`);
if (failCount > 0) process.exit(1);
