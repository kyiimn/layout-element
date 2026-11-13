import { describe, expect, it } from 'vitest';
import type { CrossPageDescriptor, DocumentData, FrameData, FrameRole, LockupData, PageData } from '@/types';
import { buildZOrderDocument } from './z-order';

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
