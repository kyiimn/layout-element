import { describe, expect, it } from 'vitest';
import type { CrossPageDescriptor, DocumentData, FrameData, FrameRole, LockupData, PageData } from '@/types';
import { buildNormalizeZOrderDocument, buildRepositionDocument, buildZOrderDocument, type RepositionResult } from './z-order';

type FrameSpec = {
  id: string;
  z: number;
  lockupId?: string;
  role?: FrameRole;
  lock?: boolean;
  crossPage?: CrossPageDescriptor;
};

/**
 * 테스트 프레임 사양을 FrameData로 변환한다.
 *
 * @param spec - 프레임 사양
 * @returns FrameData
 * @throws 없음
 */
const frameOf = (spec: FrameSpec): FrameData => ({
  type: 'frame',
  id: spec.id,
  left: 0,
  top: 0,
  width: 1,
  height: 1,
  zIndex: spec.z,
  ...(spec.lockupId === undefined ? {} : { lockupId: spec.lockupId }),
  ...(spec.role === undefined ? {} : { role: spec.role }),
  ...(spec.lock === undefined ? {} : { lock: spec.lock }),
  ...(spec.crossPage === undefined ? {} : { crossPage: spec.crossPage }),
});

/**
 * 테스트 페이지 사양을 PageData로 변환한다.
 *
 * @param id - 페이지 id
 * @param specs - 프레임 사양 목록
 * @param pageNumber - 페이지 번호 (선택)
 * @returns PageData
 * @throws 없음
 */
const pageOf = (id: string, specs: readonly FrameSpec[], pageNumber?: number): PageData => ({
  id,
  pageNumber,
  width: 100,
  height: 200,
  columns: 4,
  gap: 2,
  paragraphStyle: {},
  textStyle: {},
  children: specs.map(frameOf),
});

/**
 * 페이지 배열로 테스트 문서를 만든다.
 *
 * @param pages - 페이지 배열
 * @param lockups - lockup 레지스트리 (선택)
 * @returns DocumentData
 * @throws 없음
 */
const docOf = (pages: readonly PageData[], lockups?: readonly LockupData[]): DocumentData => ({
  pages: [...pages],
  ...(lockups === undefined ? {} : { lockups: [...lockups] }),
  width: 100,
  height: 200,
  columns: 4,
  gap: 2,
  paragraphStyle: {},
  textStyle: {},
});

/**
 * 문서의 프레임 id → zIndex 맵을 만든다.
 *
 * @param doc - 문서 데이터
 * @returns id → zIndex
 * @throws 없음
 */
const zMap = (doc: DocumentData): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const page of doc.pages ?? []) {
    for (const child of page.children ?? []) {
      if (child.type !== 'frame' || child.id === undefined) continue;
      out[child.id] = child.zIndex ?? 0;
    }
  }
  return out;
};

/**
 * 테스트 lockup 레지스트리 엔트리를 만든다.
 *
 * @param uid - lockup id
 * @param parentId - 부모 id
 * @param memberIds - 멤버 id 목록
 * @returns LockupData
 * @throws 없음
 */
const lockupOf = (uid: string, parentId: string, memberIds: readonly string[]): LockupData => ({
  uid,
  parentId,
  memberIds: [...memberIds],
});

describe('buildZOrderDocument — lockup 유닛 원자성', () => {
  it('lockup 전체 선택 bring-to-front는 멤버 전원에 동일 z를 부여한다', () => {
    const doc = docOf(
      [pageOf('p1', [{ id: 'a', z: 1, lockupId: 'L' }, { id: 'b', z: 1, lockupId: 'L' }, { id: 'c', z: 3 }])],
      [lockupOf('L', 'p1', ['a', 'b'])],
    );

    const built = buildZOrderDocument(doc, ['a', 'b'], 'bring-to-front');

    expect(built).not.toBeNull();
    expect(zMap(built!.document)).toEqual({ a: 4, b: 4, c: 3 });
  });

  it('일반 프레임 bring-forward가 인접 lockup의 z를 찢지 않는다', () => {
    const doc = docOf(
      [pageOf('p1', [{ id: 'a', z: 5, lockupId: 'L' }, { id: 'b', z: 5, lockupId: 'L' }, { id: 'c', z: 3 }])],
      [lockupOf('L', 'p1', ['a', 'b'])],
    );

    const built = buildZOrderDocument(doc, ['c'], 'bring-forward');

    expect(zMap(built!.document)).toEqual({ a: 3, b: 3, c: 5 });
  });

  it('일반 프레임 send-backward가 인접 lockup의 z를 찢지 않는다', () => {
    const doc = docOf(
      [pageOf('p1', [{ id: 'a', z: 1, lockupId: 'L' }, { id: 'b', z: 1, lockupId: 'L' }, { id: 'c', z: 3 }])],
      [lockupOf('L', 'p1', ['a', 'b'])],
    );

    const built = buildZOrderDocument(doc, ['c'], 'send-backward');

    expect(zMap(built!.document)).toEqual({ a: 3, b: 3, c: 1 });
  });

  it('lockup + 일반 프레임 혼합 선택은 무연산이다', () => {
    const doc = docOf(
      [pageOf('p1', [{ id: 'a', z: 1, lockupId: 'L' }, { id: 'b', z: 1, lockupId: 'L' }, { id: 'c', z: 3 }])],
      [lockupOf('L', 'p1', ['a', 'b'])],
    );

    expect(buildZOrderDocument(doc, ['a', 'c'], 'bring-to-front')).toBeNull();
  });

  it('lockup 부분 선택은 무연산이다', () => {
    const doc = docOf(
      [pageOf('p1', [{ id: 'a', z: 1, lockupId: 'L' }, { id: 'b', z: 1, lockupId: 'L' }, { id: 'c', z: 3 }])],
      [lockupOf('L', 'p1', ['a', 'b'])],
    );

    expect(buildZOrderDocument(doc, ['a'], 'bring-to-front')).toBeNull();
  });

  it('두 lockup 동시 선택은 무연산이다', () => {
    const doc = docOf(
      [pageOf('p1', [
        { id: 'a', z: 1, lockupId: 'L1' },
        { id: 'b', z: 1, lockupId: 'L1' },
        { id: 'c', z: 2, lockupId: 'L2' },
        { id: 'd', z: 2, lockupId: 'L2' },
      ])],
      [lockupOf('L1', 'p1', ['a', 'b']), lockupOf('L2', 'p1', ['c', 'd'])],
    );

    expect(buildZOrderDocument(doc, ['a', 'b', 'c', 'd'], 'bring-to-front')).toBeNull();
  });
});

describe('buildZOrderDocument — 필터·경계', () => {
  it('role 예약 밴드(ad/header) 프레임은 대상에서 제외한다', () => {
    const doc = docOf([pageOf('p1', [{ id: 'ad', z: 1, role: 'ad' }, { id: 'b', z: 2 }])]);

    expect(buildZOrderDocument(doc, ['ad'], 'bring-to-front')).toBeNull();
  });

  it('lock 형제는 비교 집합에서 제외한다', () => {
    const doc = docOf([pageOf('p1', [
      { id: 'a', z: 100, lock: true },
      { id: 'b', z: 3 },
    ])]);

    expect(buildZOrderDocument(doc, ['b'], 'bring-to-front')).toBeNull();
  });

  it('예약 범위(z >= 90000) 형제는 비교 집합에서 제외한다', () => {
    const doc = docOf([pageOf('p1', [
      { id: 'a', z: 91000 },
      { id: 'b', z: 3 },
    ])]);

    expect(buildZOrderDocument(doc, ['b'], 'bring-to-front')).toBeNull();
  });

  it('이미 최상단/최하단이면 무연산이다', () => {
    const doc = docOf([pageOf('p1', [{ id: 'a', z: 1 }, { id: 'b', z: 2 }])]);

    expect(buildZOrderDocument(doc, ['b'], 'bring-to-front')).toBeNull();
    expect(buildZOrderDocument(doc, ['a'], 'send-to-back')).toBeNull();
  });

  it('children 배열 순서는 변경하지 않는다', () => {
    const doc = docOf([pageOf('p1', [{ id: 'a', z: 1 }, { id: 'b', z: 2 }, { id: 'c', z: 3 }])]);

    const built = buildZOrderDocument(doc, ['a'], 'bring-to-front');
    const resultDoc = built!.document;

    expect(resultDoc.pages?.[0]?.children?.map(child => child.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('buildZOrderDocument — 걸침 관여 면 스코프', () => {
  it('상대면의 최상단 프레임 위로 배치한다', () => {
    const doc = docOf([
      pageOf('p1', [{ id: 'span', z: 3, crossPage: { direction: 'next', destCount: 1, destWidth: 1 } }], 1),
      pageOf('p2', [{ id: 'd', z: 50 }], 2),
    ]);

    const built = buildZOrderDocument(doc, ['span'], 'bring-to-front');

    expect(zMap(built!.document)).toEqual({ span: 51, d: 50 });
    expect(built!.changes[0]?.involvedPageNumbers).toEqual([1, 2]);
  });

  it('상대면에만 있는 인접 z와 bring-forward 스왑한다', () => {
    const doc = docOf([
      pageOf('p1', [{ id: 'span', z: 3, crossPage: { direction: 'next', destCount: 1, destWidth: 1 } }], 1),
      pageOf('p2', [{ id: 'd', z: 5 }], 2),
    ]);

    const built = buildZOrderDocument(doc, ['span'], 'bring-forward');

    expect(zMap(built!.document)).toEqual({ span: 5, d: 3 });
  });

  it('상대면의 최하단 프레임 아래로 send-to-back 배치한다', () => {
    const doc = docOf([
      pageOf('p1', [{ id: 'span', z: 3, crossPage: { direction: 'next', destCount: 1, destWidth: 1 } }], 1),
      pageOf('p2', [{ id: 'd', z: 1 }], 2),
    ]);

    const built = buildZOrderDocument(doc, ['span'], 'send-to-back');

    expect(zMap(built!.document)).toEqual({ span: 0, d: 1 });
  });
});

describe('buildZOrderDocument — 동률·양방향·클램프·다중 선택·테이블', () => {
  it('동률 z=0에서 bring-to-front가 최상단 위로 올라간다', () => {
    const doc = docOf([pageOf('p1', [{ id: 'a', z: 0 }, { id: 'b', z: 0 }])]);

    const built = buildZOrderDocument(doc, ['a'], 'bring-to-front');

    expect(zMap(built!.document)).toEqual({ a: 1, b: 0 });
  });

  it('상대면 일반 프레임 재정렬 시 걸침 프레임을 형제 집합에 포함한다', () => {
    const doc = docOf([
      pageOf('p1', [{ id: 'span', z: 3, crossPage: { direction: 'next', destCount: 1, destWidth: 1 } }], 1),
      pageOf('p2', [{ id: 'd', z: 1 }], 2),
    ]);

    const built = buildZOrderDocument(doc, ['d'], 'bring-to-front');

    expect(zMap(built!.document)).toEqual({ span: 3, d: 4 });
    expect(built!.changes[0]?.involvedPageNumbers).toEqual([1, 2]);
  });

  it('상단 클램프: 동률 89999에서 bring-to-front가 90000으로 클램프된다', () => {
    const doc = docOf([pageOf('p1', [{ id: 'a', z: 89999 }, { id: 'b', z: 89999 }])]);

    const built = buildZOrderDocument(doc, ['a'], 'bring-to-front');

    expect(zMap(built!.document)).toEqual({ a: 90000, b: 89999 });
  });

  it('하단 클램프 동률: z=1 send-to-back이 z=0 형제를 1로 shift하고 대상을 0에 놓는다', () => {
    const doc = docOf([pageOf('p1', [{ id: 'a', z: 0 }, { id: 'b', z: 1 }])]);

    const built = buildZOrderDocument(doc, ['b'], 'send-to-back');

    expect(zMap(built!.document)).toEqual({ a: 1, b: 0 });
  });

  it('하단 동률: z=0 대상 send-to-back이 z=0 형제를 1로 shift한다', () => {
    const doc = docOf([pageOf('p1', [{ id: 'a', z: 0 }, { id: 'b', z: 0 }])]);

    const built = buildZOrderDocument(doc, ['b'], 'send-to-back');

    expect(zMap(built!.document)).toEqual({ a: 1, b: 0 });
  });

  it('하단 클램프 shift가 형제 상대 순서를 보존한다', () => {
    const doc = docOf([pageOf('p1', [{ id: 'a', z: 0 }, { id: 'b', z: 1 }, { id: 'c', z: 2 }])]);

    const built = buildZOrderDocument(doc, ['c'], 'send-to-back');

    expect(zMap(built!.document)).toEqual({ a: 1, b: 2, c: 0 });
  });

  it('걸침 대상 send-to-back 하단 클램프: 관여 면 전부에서 형제를 shift한다', () => {
    const doc = docOf([
      pageOf('p1', [{ id: 'span', z: 3, crossPage: { direction: 'next', destCount: 1, destWidth: 1 } }], 1),
      pageOf('p2', [{ id: 'd', z: 0 }], 2),
    ]);

    const built = buildZOrderDocument(doc, ['span'], 'send-to-back');

    // 상대면(p2)의 z=0 형제 d를 1로 shift하고, span을 0에 배치한다.
    expect(zMap(built!.document)).toEqual({ span: 0, d: 1 });
  });

  it('걸침이 덮는 면의 일반 대상 send-to-back: 소유 면 형제까지 shift한다', () => {
    const doc = docOf([
      pageOf('p1', [
        { id: 'span', z: 0, crossPage: { direction: 'next', destCount: 1, destWidth: 1 } },
        { id: 'a', z: 1 },
      ], 1),
      pageOf('p2', [{ id: 'b', z: 2 }], 2),
    ]);

    const built = buildZOrderDocument(doc, ['b'], 'send-to-back');

    // b가 있는 p2를 덮는 p1의 span·a까지 형제 집합에 포함되어 함께 shift된다.
    expect(zMap(built!.document)).toEqual({ span: 1, a: 2, b: 0 });
  });

  it('서로 다른 페이지의 다중 선택은 부모별로 그룹핑된다', () => {
    const doc = docOf([
      pageOf('p1', [{ id: 'a', z: 1 }, { id: 'x', z: 5 }], 1),
      pageOf('p2', [{ id: 'b', z: 2 }, { id: 'y', z: 7 }], 2),
    ]);

    const built = buildZOrderDocument(doc, ['a', 'b'], 'bring-to-front');

    expect(zMap(built!.document)).toEqual({ a: 6, x: 5, b: 8, y: 7 });
    expect(built!.changes.map(group => group.parentId).sort()).toEqual(['p1', 'p2']);
  });

  it('테이블 셀 내부 프레임을 재정렬한다', () => {
    const page: PageData = {
      id: 'p1',
      pageNumber: 1,
      width: 100,
      height: 200,
      columns: 4,
      gap: 2,
      paragraphStyle: {},
      textStyle: {},
      children: [{
        type: 'frame',
        id: 'container',
        left: 0,
        top: 0,
        width: 1,
        height: 1,
        zIndex: 9,
        children: {
          type: 'table',
          children: [{
            type: 'tr',
            height: 5,
            children: [{
              type: 'td',
              id: 'cell',
              children: [
                { type: 'frame', id: 'c1', left: 0, top: 0, width: 1, height: 1, zIndex: 1 },
                { type: 'frame', id: 'c2', left: 0, top: 0, width: 1, height: 1, zIndex: 2 },
              ],
            }],
          }],
        },
      }],
    };
    const doc = docOf([page]);

    const built = buildZOrderDocument(doc, ['c1'], 'bring-to-front');

    expect(built).not.toBeNull();
    expect(built!.changes[0]?.parentId).toBe('cell');
    expect(built!.changes[0]?.zAfter).toEqual({ c1: 3 });
  });
});

describe('buildZOrderDocument — 동률 경계(tie)에서 forward/backward', () => {
  it('bring-forward: 최상단 동률이면 한 칸 위로 올라간다', () => {
    const doc = docOf([pageOf('p1', [{ id: 'a', z: 3 }, { id: 'b', z: 3 }])]);

    const built = buildZOrderDocument(doc, ['b'], 'bring-forward');

    expect(zMap(built!.document)).toEqual({ a: 3, b: 4 });
  });

  it('send-backward: 최하단 동률이면 tied peer를 shift하고 대상을 그 아래에 놓는다', () => {
    const doc = docOf([pageOf('p1', [{ id: 'a', z: 3 }, { id: 'b', z: 3 }])]);

    const built = buildZOrderDocument(doc, ['b'], 'send-backward');

    expect(zMap(built!.document)).toEqual({ a: 4, b: 3 });
  });

  it('send-backward: z=0 동률이면 형제를 shift하고 대상을 0에 유지한다', () => {
    const doc = docOf([pageOf('p1', [{ id: 'a', z: 0 }, { id: 'b', z: 0 }])]);

    const built = buildZOrderDocument(doc, ['b'], 'send-backward');

    expect(zMap(built!.document)).toEqual({ a: 1, b: 0 });
  });

  it('bring-forward: 중간 밀집 동률이면 위쪽을 shift해 사이에 삽입한다', () => {
    const doc = docOf([pageOf('p1', [{ id: 'a', z: 3 }, { id: 'c', z: 3 }, { id: 'b', z: 4 }])]);

    const built = buildZOrderDocument(doc, ['a'], 'bring-forward');

    expect(zMap(built!.document)).toEqual({ a: 4, c: 3, b: 5 });
  });

  it('send-backward: 중간 밀집 동률이면 tied peer를 shift해 사이에 삽입한다', () => {
    const doc = docOf([pageOf('p1', [{ id: 'a', z: 3 }, { id: 'c', z: 3 }, { id: 'b', z: 2 }])]);

    const built = buildZOrderDocument(doc, ['a'], 'send-backward');

    expect(zMap(built!.document)).toEqual({ a: 3, c: 4, b: 2 });
  });
});

/**
 * buildRepositionDocument 성공 결과를 검증한다 (실패면 throw).
 *
 * @param result - 빌더 반환
 * @returns 성공 결과
 * @throws error가 있으면 Error
 */
const expectRepositionSuccess = (result: RepositionResult) => {
  if ('error' in result) throw new Error(`expected success, got error: ${result.error}`);
  return result;
};

/**
 * buildRepositionDocument 실패 사유를 추출한다 (성공이면 null).
 *
 * @param result - 빌더 반환
 * @returns error 또는 null
 * @throws 없음
 */
const repositionError = (result: RepositionResult): string | null =>
  'error' in result ? result.error : null;

describe('buildRepositionDocument — 트리 DnD 재정렬', () => {
  it('1. 기본 before/after 삽입(간격 존재)은 중간 z를 1회 부여한다', () => {
    const doc = docOf([pageOf('p1', [{ id: 'a', z: 0 }, { id: 'b', z: 5 }, { id: 'c', z: 10 }])]);

    // before: a를 c 앞(아래)으로 — b와 c 사이 z=6.
    const before = expectRepositionSuccess(buildRepositionDocument(doc, ['a'], 'p1', { frameId: 'c', position: 'before' }));
    expect(zMap(before.next)).toEqual({ a: 6, b: 5, c: 10 });
    expect(before.zBefore).toEqual({ a: 0 });
    expect(before.zAfter).toEqual({ a: 6 });

    // after: c를 a 뒤(위)로 — a와 b 사이 z=1.
    const after = expectRepositionSuccess(buildRepositionDocument(doc, ['c'], 'p1', { frameId: 'a', position: 'after' }));
    expect(zMap(after.next)).toEqual({ a: 0, b: 5, c: 1 });
    expect(after.zBefore).toEqual({ c: 10 });
    expect(after.zAfter).toEqual({ c: 1 });

    // 원본 불변.
    expect(zMap(doc)).toEqual({ a: 0, b: 5, c: 10 });
  });

  it('2. 인접 유닛 사이(간격 없음)는 shiftUpFrom 후 삽입하고 상대 순서를 보존한다', () => {
    const doc = docOf([pageOf('p1', [{ id: 'a', z: 0 }, { id: 'b', z: 1 }, { id: 'c', z: 2 }])]);

    const built = expectRepositionSuccess(buildRepositionDocument(doc, ['a'], 'p1', { frameId: 'c', position: 'before' }));

    expect(zMap(built.next)).toEqual({ a: 2, b: 1, c: 3 });
    expect(built.zBefore).toEqual({ a: 0, c: 2 });
    expect(built.zAfter).toEqual({ a: 2, c: 3 });
  });

  it('3. lockup 유닛 이동은 전 멤버 동일 z, memberIds 순서·children 배열 불변', () => {
    const doc = docOf(
      [pageOf('p1', [
        { id: 'a', z: 1, lockupId: 'L' },
        { id: 'b', z: 1, lockupId: 'L' },
        { id: 'x', z: 3 },
        { id: 'c', z: 5 },
      ])],
      [lockupOf('L', 'p1', ['a', 'b'])],
    );

    const built = expectRepositionSuccess(buildRepositionDocument(doc, ['a', 'b'], 'p1', { frameId: 'c', position: 'before' }));

    expect(zMap(built.next)).toEqual({ a: 4, b: 4, x: 3, c: 5 });
    expect(built.zBefore).toEqual({ a: 1, b: 1 });
    expect(built.zAfter).toEqual({ a: 4, b: 4 });
    // children 배열 순서 불변.
    expect(built.next.pages?.[0]?.children?.map(child => child.id)).toEqual(['a', 'b', 'x', 'c']);
  });

  it('4. lockup 멤버 부분 지정은 partial-lockup 거부, 원본 불변', () => {
    const doc = docOf(
      [pageOf('p1', [
        { id: 'a', z: 1, lockupId: 'L' },
        { id: 'b', z: 1, lockupId: 'L' },
        { id: 'c', z: 3 },
      ])],
      [lockupOf('L', 'p1', ['a', 'b'])],
    );

    expect(repositionError(buildRepositionDocument(doc, ['a'], 'p1', { frameId: 'c', position: 'before' }))).toBe('partial-lockup');
    expect(zMap(doc)).toEqual({ a: 1, b: 1, c: 3 });
  });

  it('5. 다른 부모 frameIds는 not-same-parent 거부', () => {
    const container: FrameData = {
      type: 'frame',
      id: 'container',
      left: 0,
      top: 0,
      width: 1,
      height: 1,
      zIndex: 0,
      children: [
        { type: 'frame', id: 'b', left: 0, top: 0, width: 1, height: 1, zIndex: 0 },
      ],
    };
    const page: PageData = {
      id: 'p1',
      pageNumber: 1,
      width: 100,
      height: 200,
      columns: 4,
      gap: 2,
      paragraphStyle: {},
      textStyle: {},
      children: [
        { type: 'frame', id: 'a', left: 0, top: 0, width: 1, height: 1, zIndex: 0 },
        container,
      ],
    };
    const doc = docOf([page]);

    expect(repositionError(buildRepositionDocument(doc, ['a'], 'container', { frameId: 'b', position: 'before' }))).toBe('not-same-parent');
  });

  it('6. 앵커/대상이 lock·ad/header·예약 z면 excluded-unit 거부', () => {
    const doc = docOf([pageOf('p1', [
      { id: 'a', z: 1 },
      { id: 'locked', z: 2, lock: true },
      { id: 'adf', z: 3, role: 'ad' },
      { id: 'hdr', z: 4, role: 'header' },
      { id: 'reserved', z: 90000 },
    ])]);

    expect(repositionError(buildRepositionDocument(doc, ['a'], 'p1', { frameId: 'locked', position: 'before' }))).toBe('excluded-unit');
    expect(repositionError(buildRepositionDocument(doc, ['a'], 'p1', { frameId: 'adf', position: 'before' }))).toBe('excluded-unit');
    expect(repositionError(buildRepositionDocument(doc, ['a'], 'p1', { frameId: 'hdr', position: 'before' }))).toBe('excluded-unit');
    expect(repositionError(buildRepositionDocument(doc, ['a'], 'p1', { frameId: 'reserved', position: 'before' }))).toBe('excluded-unit');
    expect(repositionError(buildRepositionDocument(doc, ['locked'], 'p1', { frameId: 'a', position: 'before' }))).toBe('excluded-unit');
  });

  it('7. 현재 위치 그대로 드롭은 no-op — 빈 zBefore/zAfter (manager가 false·무커밋·무이벤트로 처리)', () => {
    const doc = docOf([pageOf('p1', [{ id: 'a', z: 0 }, { id: 'b', z: 1 }, { id: 'c', z: 2 }])]);

    // b는 이미 c 아래(a 위)다 — c 앞(아래)으로 옮겨도 순서가 그대로다.
    const before = expectRepositionSuccess(buildRepositionDocument(doc, ['b'], 'p1', { frameId: 'c', position: 'before' }));
    expect(Object.keys(before.zBefore)).toHaveLength(0);
    expect(Object.keys(before.zAfter)).toHaveLength(0);

    // b는 이미 a 위다 — a 뒤(위)로 옮겨도 순서가 그대로다.
    const after = expectRepositionSuccess(buildRepositionDocument(doc, ['b'], 'p1', { frameId: 'a', position: 'after' }));
    expect(Object.keys(after.zBefore)).toHaveLength(0);

    // 원본 불변.
    expect(zMap(doc)).toEqual({ a: 0, b: 1, c: 2 });
  });

  it('8. 걸침 형제 존재 시 관여 면 합집합 스코프, z 소유 FrameData 1회 기록, involvedPageNumbers 채움', () => {
    const doc = docOf([
      pageOf('p1', [
        { id: 'span', z: 3, crossPage: { direction: 'next', destCount: 1, destWidth: 1 } },
        { id: 'a', z: 1 },
      ], 1),
      pageOf('p2', [{ id: 'd', z: 50 }], 2),
    ]);

    const built = expectRepositionSuccess(buildRepositionDocument(doc, ['a'], 'p1', { frameId: 'span', position: 'after' }));

    expect(zMap(built.next)).toEqual({ span: 3, a: 4, d: 50 });
    expect(built.involvedPageNumbers).toEqual([1, 2]);
    expect(built.zBefore).toEqual({ a: 1 });
    expect(built.zAfter).toEqual({ a: 4 });
  });

  it('9. 최하단 삽입 클램프는 음수 z를 방출하지 않는다', () => {
    const doc = docOf([pageOf('p1', [{ id: 'a', z: 0 }, { id: 'b', z: 1 }])]);

    // b를 a 앞(아래)으로 — a(z=0)가 최하단이므로 전체 shift 후 b를 0에 놓는다.
    const built = expectRepositionSuccess(buildRepositionDocument(doc, ['b'], 'p1', { frameId: 'a', position: 'before' }));

    expect(zMap(built.next)).toEqual({ a: 1, b: 0 });
    expect(Object.values(zMap(built.next)).every(z => z >= 0)).toBe(true);
    expect(built.zBefore).toEqual({ a: 0, b: 1 });
    expect(built.zAfter).toEqual({ a: 1, b: 0 });
  });

  it('10. zOrderChange payload 재료 — zBefore/zAfter/memberIds/involvedPageNumbers 정확, 1그룹', () => {
    const doc = docOf([pageOf('p1', [{ id: 'a', z: 0 }, { id: 'b', z: 1 }, { id: 'c', z: 2 }])]);

    const built = expectRepositionSuccess(buildRepositionDocument(doc, ['a'], 'p1', { frameId: 'c', position: 'before' }));

    // manager는 이 결과를 order:'reposition', trigger:'command', 1개의 ZOrderChangeGroup으로
    // 감싸 1회 발행한다: memberIds = Object.keys(zBefore) = 변경된 프레임 전체.
    expect(built.zBefore).toEqual({ a: 0, c: 2 });
    expect(built.zAfter).toEqual({ a: 2, c: 3 });
    expect(Object.keys(built.zBefore).sort()).toEqual(['a', 'c']);
    expect(built.involvedPageNumbers).toEqual([]);
  });
});

describe('buildRepositionDocument — 포화 가드 (재정렬 z 상한 89999)', () => {
  it('중간 삽입에서 상향 shift가 예약 경계에 닿으면 하향 shift로 대체한다', () => {
    const doc = docOf([pageOf('p1', [
      { id: 'x', z: 5 },
      { id: 'b', z: 89998 },
      { id: 'c', z: 89999 },
    ])]);

    const built = expectRepositionSuccess(buildRepositionDocument(doc, ['x'], 'p1', { frameId: 'c', position: 'before' }));

    expect(zMap(built.next)).toEqual({ x: 89998, b: 89997, c: 89999 });
    expect(Math.max(...Object.values(zMap(built.next)))).toBeLessThan(90000);
  });

  it('하향 공간이 없으면 z-overflow로 거부하고 원본을 유지한다', () => {
    const doc = docOf([pageOf('p1', [
      { id: 'x', z: 5 },
      { id: 'a', z: 0 },
      { id: 'b', z: 89998 },
      { id: 'c', z: 89999 },
    ])]);

    expect(repositionError(buildRepositionDocument(doc, ['x'], 'p1', { frameId: 'c', position: 'before' }))).toBe('z-overflow');
    expect(zMap(doc)).toEqual({ x: 5, a: 0, b: 89998, c: 89999 });
  });

  it('최상단 삽입이 90000에 닿으면 전체 하향 shift 후 89999에 놓는다', () => {
    const doc = docOf([pageOf('p1', [
      { id: 'x', z: 0 },
      { id: 'a', z: 100 },
      { id: 'b', z: 89999 },
    ])]);

    const built = expectRepositionSuccess(buildRepositionDocument(doc, ['x'], 'p1', { frameId: 'b', position: 'after' }));

    expect(zMap(built.next)).toEqual({ x: 89999, a: 99, b: 89998 });
  });

  it('최상단 삽입에서 하향 공간이 없으면 z-overflow', () => {
    const doc = docOf([pageOf('p1', [
      { id: 'x', z: 5 },
      { id: 'a', z: 0 },
      { id: 'b', z: 89999 },
    ])]);

    expect(repositionError(buildRepositionDocument(doc, ['x'], 'p1', { frameId: 'b', position: 'after' }))).toBe('z-overflow');
  });

  it('최하단 삽입의 상향 shift가 상한을 넘으면 z-overflow', () => {
    const doc = docOf([pageOf('p1', [
      { id: 'x', z: 5 },
      { id: 'a', z: 0 },
      { id: 'b', z: 89999 },
    ])]);

    expect(repositionError(buildRepositionDocument(doc, ['x'], 'p1', { frameId: 'a', position: 'before' }))).toBe('z-overflow');
  });

  it('동일 zIndex(0) 형제들 사이로 이동해도 앵커 뒤(위)·다음 형제 앞(아래) 순서를 보장한다', () => {
    const doc = docOf([pageOf('p1', [
      { id: 'a', z: 0 },
      { id: 'b', z: 0 },
      { id: 'c', z: 0 },
      { id: 'd', z: 0 },
    ])]);

    const built = expectRepositionSuccess(buildRepositionDocument(doc, ['a'], 'p1', { frameId: 'c', position: 'after' }));
    const zm = zMap(built.next);
    expect(zm.c).toBeLessThan(zm.a!);
    expect(zm.a).toBeLessThan(zm.d!);
    expect(zm).toEqual({ a: 1, b: 0, c: 0, d: 2 });
  });

  it('동률 z가 상한(89999)에 닿으면 상향+하향 분리로 순서를 보장한다', () => {
    const doc = docOf([pageOf('p1', [
      { id: 'x', z: 10 },
      { id: 'a', z: 89999 },
      { id: 'b', z: 89999 },
    ])]);

    const built = expectRepositionSuccess(buildRepositionDocument(doc, ['x'], 'p1', { frameId: 'a', position: 'after' }));
    const zm = zMap(built.next);
    expect(zm.a).toBeLessThan(zm.x!);
    expect(zm.x).toBeLessThan(zm.b!);
    expect(Math.max(...Object.values(zm))).toBeLessThan(90000);
  });
});

describe('buildNormalizeZOrderDocument — z 단편화 정리', () => {
  it('간격을 연속 z로 압축하고 뒤→앞 순서를 보존한다', () => {
    const doc = docOf([pageOf('p1', [
      { id: 'a', z: 0 },
      { id: 'b', z: 5 },
      { id: 'c', z: 10 },
    ])]);

    const built = buildNormalizeZOrderDocument(doc);
    expect(built).not.toBeNull();
    expect(zMap(built!.next)).toEqual({ a: 0, b: 1, c: 2 });
    expect(built!.changes).toEqual([{
      parentId: 'p1',
      memberIds: ['b', 'c'],
      involvedPageNumbers: [],
      zBefore: { b: 5, c: 10 },
      zAfter: { b: 1, c: 2 },
    }]);
    // 이미 조밀하면 무변경(null).
    expect(buildNormalizeZOrderDocument(built!.next)).toBeNull();
  });

  it('lock 프레임은 고정 앵커로 두고 앵커 위 구간만 압축한다', () => {
    const doc = docOf([pageOf('p1', [
      { id: 'a', z: 0 },
      { id: 'lock', z: 5, lock: true },
      { id: 'b', z: 10 },
      { id: 'c', z: 20 },
    ])]);

    const built = buildNormalizeZOrderDocument(doc);
    expect(built).not.toBeNull();
    expect(zMap(built!.next)).toEqual({ a: 0, lock: 5, b: 6, c: 7 });
    expect(built!.changes[0]?.zBefore).toEqual({ b: 10, c: 20 });
  });

  it('앵커와 동률인 구간은 순서 보존을 위해 건너뛴다', () => {
    const doc = docOf([pageOf('p1', [
      { id: 'lock', z: 5, lock: true },
      { id: 'd', z: 5 },
      { id: 'e', z: 10 },
    ])]);

    expect(buildNormalizeZOrderDocument(doc)).toBeNull();
  });

  it('lockup 유닛은 전 멤버 동일 z, children 순서 불변', () => {
    const doc = docOf(
      [pageOf('p1', [
        { id: 'a', z: 0, lockupId: 'L' },
        { id: 'b', z: 0, lockupId: 'L' },
        { id: 'c', z: 5 },
        { id: 'd', z: 10 },
      ])],
      [lockupOf('L', 'p1', ['a', 'b'])],
    );

    const built = buildNormalizeZOrderDocument(doc);
    expect(built).not.toBeNull();
    expect(zMap(built!.next)).toEqual({ a: 0, b: 0, c: 1, d: 2 });
    expect(built!.next.pages?.[0]?.children?.map((child) => child.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(built!.changes[0]?.memberIds).toEqual(['c', 'd']);
  });

  it('parentId를 주면 해당 컨테이너만 정리한다', () => {
    const doc = docOf([
      pageOf('p1', [{ id: 'a', z: 0 }, { id: 'b', z: 10 }], 1),
      pageOf('p2', [{ id: 'c', z: 0 }, { id: 'd', z: 10 }], 2),
    ]);

    const built = buildNormalizeZOrderDocument(doc, 'p1');
    expect(built).not.toBeNull();
    expect(zMap(built!.next)).toEqual({ a: 0, b: 1, c: 0, d: 10 });
    expect(built!.changes.map((group) => group.parentId)).toEqual(['p1']);

    expect(buildNormalizeZOrderDocument(doc, 'missing')).toBeNull();
  });

  it('예약 z 프레임은 앵커로 고정하고 그 아래 구간을 압축한다', () => {
    const doc = docOf([pageOf('p1', [
      { id: 'a', z: 0 },
      { id: 'b', z: 10 },
      { id: 'reserved', z: 90000 },
    ])]);

    const built = buildNormalizeZOrderDocument(doc);
    expect(built).not.toBeNull();
    expect(zMap(built!.next)).toEqual({ a: 0, b: 1, reserved: 90000 });
    expect(built!.changes[0]?.memberIds).toEqual(['b']);
  });

  it('중첩 컨테이너도 각자 압축한다', () => {
    const container: FrameData = {
      type: 'frame',
      id: 'box',
      left: 0,
      top: 0,
      width: 1,
      height: 1,
      zIndex: 0,
      children: [
        { type: 'frame', id: 'in-a', left: 0, top: 0, width: 1, height: 1, zIndex: 0 },
        { type: 'frame', id: 'in-b', left: 0, top: 0, width: 1, height: 1, zIndex: 10 },
      ],
    };
    const page: PageData = {
      id: 'p1',
      pageNumber: 1,
      width: 100,
      height: 200,
      columns: 4,
      gap: 2,
      paragraphStyle: {},
      textStyle: {},
      children: [container],
    };

    const built = buildNormalizeZOrderDocument(docOf([page]));
    expect(built).not.toBeNull();
    expect(built!.changes.map((group) => group.parentId)).toEqual(['box']);
    const nested = built!.next.pages?.[0]?.children?.[0];
    expect(Array.isArray(nested?.children) ? nested.children.map((child) => child.zIndex) : null)
      .toEqual([0, 1]);
  });
});

describe('z 상한 경계 — 예약 밴드(90001~) 미진입 불변식', () => {
  it('send-to-back 동률 shift: 형제 +1이 90000 경계를 넘지 않는다', () => {
    const doc = docOf([pageOf('p1', [
      { id: 'a', z: 0 },
      { id: 'peer', z: 0 },
      { id: 'top', z: 89999 },
    ])]);

    const built = buildZOrderDocument(doc, ['a'], 'send-to-back');

    expect(built).not.toBeNull();
    const z = zMap(built!.document);
    expect(z.a).toBe(0);
    expect(z.peer).toBe(1);
    expect(z.top).toBe(90000);
    expect(Math.max(...Object.values(z))).toBeLessThanOrEqual(90000);
  });

  it('포화 문서 bring-forward: 인접 상위와 스왑하고 90000을 넘지 않는다', () => {
    const doc = docOf([pageOf('p1', [
      { id: 'a', z: 89998 },
      { id: 'b', z: 89999 },
    ])]);

    const built = buildZOrderDocument(doc, ['a'], 'bring-forward');

    expect(built).not.toBeNull();
    const z = zMap(built!.document);
    expect(z.a).toBe(89999);
    expect(z.b).toBe(89998);
    expect(Math.max(...Object.values(z))).toBeLessThanOrEqual(90000);
  });
});
