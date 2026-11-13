/**
 * lockup 사용자 명령 순수 변환 (엔진 계층).
 *
 * 검증·생성·해제는 DOM을 참조하지 않고 `DocumentData` 전체 트리를 입력/출력으로
 * 사용한다. 로드/외부 데이터 치유는 `normalizeDocumentData`가 담당한다.
 *
 * @file src/engine/lockup-engine.ts
 */

import type { DocumentData, FrameData, FramePosition, LockupData, LockupValidationResult, PageData } from "@/types";
import { normalizeDocumentData } from "@/types";
import { collectFrameLocations, hasLockupDescendant, readFrameId, readParentChildOrder, reorderChildrenByOrder, rewritePages, type FrameLocation } from "@/types/layout/lockup-data";

/**
 * lockup 생성 명령의 데이터 불변식(§6.1)을 검증한다.
 *
 * 사용자 명령은 위반 시 전체를 거부한다 — 부분 적용은 없다. 로드 경로의
 * 자동 치유와 달리 이 함수는 아무것도 변경하지 않는다.
 *
 * @param doc - 현재 문서 데이터
 * @param memberIds - 선택된 프레임 id 목록
 * @returns 통과 시 `{ ok: true }`, 위반 시 거부 코드
 * @throws 없음
 * @example
 * ```ts
 * const result = validateLockupCreation(doc, ['frame-a', 'frame-b']);
 * if (!result.ok) console.warn(result.code);
 * ```
 */
export const validateLockupCreation = (
  doc: DocumentData,
  memberIds: readonly string[],
): LockupValidationResult => {
  const uniqueIds = [...new Set(memberIds)];
  if (uniqueIds.length < 2) return { ok: false, code: 'LOCKUP_TOO_FEW' };

  const pages = doc.pages ?? [];
  const locations = collectFrameLocations(pages);
  const frames: FrameLocation[] = [];
  for (const memberId of uniqueIds) {
    const frameLoc = locations.get(memberId);
    if (!frameLoc) return { ok: false, code: 'LOCKUP_NO_PARENT' };
    frames.push(frameLoc);
  }

  const parentId = frames[0]!.parentId;
  if (parentId === undefined) return { ok: false, code: 'LOCKUP_NO_PARENT' };
  const order = readParentChildOrder(pages, locations, parentId);
  if (!order) return { ok: false, code: 'LOCKUP_NO_PARENT' };
  const orderSet = new Set(order);
  const registered = new Set<string>(
    (doc.lockups ?? []).flatMap(lockup => Array.isArray(lockup.memberIds) ? lockup.memberIds : []),
  );

  let position: FramePosition | undefined;
  for (const { frame, parentId: frameParentId } of frames) {
    const frameId = readFrameId(frame);
    if (frameId === undefined || frameParentId !== parentId || !orderSet.has(frameId)) {
      return { ok: false, code: frameParentId !== parentId ? 'LOCKUP_PARENT_MISMATCH' : 'LOCKUP_NO_PARENT' };
    }
    const role = frame.role ?? 'none';
    if (role === 'ad' || role === 'header') return { ok: false, code: 'LOCKUP_ROLE_FORBIDDEN' };
    if (frame.lockupId !== undefined || registered.has(frameId)) {
      return { ok: false, code: 'LOCKUP_ALREADY_MEMBER' };
    }
    if (frame.crossPage !== undefined) return { ok: false, code: 'LOCKUP_CROSSPAGE_MEMBER' };
    const framePosition = frame.position ?? 'static';
    if (position === undefined) position = framePosition;
    else if (position !== framePosition) return { ok: false, code: 'LOCKUP_POSITION_MISMATCH' };
  }

  const memberSet = new Set(uniqueIds);
  for (const { frame, ancestorIds } of frames) {
    if (ancestorIds.some(ancestorId => memberSet.has(ancestorId))) {
      return { ok: false, code: 'LOCKUP_NESTED' };
    }
    if (ancestorIds.some(ancestorId => {
      const ancestor = locations.get(ancestorId);
      return ancestor !== undefined
        && (ancestor.frame.lockupId !== undefined || registered.has(ancestorId));
    })) {
      return { ok: false, code: 'LOCKUP_NESTED' };
    }
    if (hasLockupDescendant(frame, registered)) return { ok: false, code: 'LOCKUP_NESTED' };
  }

  return { ok: true };
};

/**
 * lockup 생성 결과 문서를 조립한다 (검증 통과 시에만).
 *
 * 전 멤버에 공유 z(`max(멤버 zIndex)`)와 새 `lockupId`를 부여하고, `memberIds`를
 * 기존 z-index **오름차순**(동률 시 부모 `children` 순서)으로 정렬해 저장한다.
 * 같은 부모의 children도 그 순서로 재배열해, lockup 동안 공유 z로 동률인 멤버의
 * 내부 스택킹이 생성 시점의 z 순서를 보존하도록 한다(ENGINE.md §15). 원본 문서는
 * 변경하지 않는다.
 *
 * @param doc - 현재 문서 데이터
 * @param memberIds - 선택된 프레임 id 목록
 * @param uid - 새 lockup id
 * @returns 생성된 문서와 lockup 엔트리, 검증 실패 시 null
 * @throws 없음 — 검증 실패는 null 반환으로 처리한다
 * @example
 * ```ts
 * const built = buildLockupDocument(doc, ['frame-a', 'frame-b'], 'lockup-1');
 * if (built) docEl.data = built.document;
 * ```
 */
export const buildLockupDocument = (
  doc: DocumentData,
  memberIds: readonly string[],
  uid: string,
): { document: DocumentData; lockup: LockupData } | null => {
  if (!validateLockupCreation(doc, memberIds).ok) return null;

  const uniqueIds = [...new Set(memberIds)];
  const pages = doc.pages ?? [];
  const locations = collectFrameLocations(pages);
  const parentId = locations.get(uniqueIds[0]!)!.parentId!;
  const order = readParentChildOrder(pages, locations, parentId) ?? [];
  // 기존 z-index 오름차순 (동률 시 현재 부모 children 순서) — 생성 시점 순서를 불변으로 저장
  const orderedIds = order
    .filter(id => uniqueIds.includes(id))
    .sort((a, b) => {
      const za = locations.get(a)!.frame.zIndex ?? 0;
      const zb = locations.get(b)!.frame.zIndex ?? 0;
      if (za !== zb) return za - zb;
      return order.indexOf(a) - order.indexOf(b);
    });
  const sharedZIndex = Math.max(...uniqueIds.map(id => locations.get(id)!.frame.zIndex ?? 0));

  const rewrittenFrames = new Map<string, FrameData>();
  for (const memberId of uniqueIds) {
    const frame = locations.get(memberId)!.frame;
    rewrittenFrames.set(memberId, { ...frame, lockupId: uid, zIndex: sharedZIndex });
  }

  const rewrittenPages = rewritePages(pages, rewrittenFrames);
  const reorderedPages = reorderChildrenByOrder(rewrittenPages, parentId, orderedIds);

  const next = normalizeDocumentData({
    ...doc,
    pages: reorderedPages,
    lockups: [...(doc.lockups ?? []), { uid, parentId, memberIds: orderedIds }],
  });
  const lockup = next.lockups?.find(candidate => candidate.uid === uid);
  return lockup ? { document: next, lockup } : null;
};

/**
 * lockup 해제 결과 문서를 조립한다.
 *
 * 멤버에 생성 시점 순서(`memberIds`, z 오름차순)대로 **연속 z**를 재할당한다 —
 * 최상단 멤버는 현재 공유 z(`shared`)를 유지하고 아래로 `shared-1, …, shared-N+1`
 * (N = 멤버 수). 유닛이 다른 프레임 사이에 끼어 있는 경우(같은 부모의 비멤버
 * 형제가 하단 멤버 z 이상을 점유) 그 하위 형제 전부를 아래로 shift해
 * lockup 동안의 스택킹 순서를 disband 후에도 보존한다(현상 유지).
 *
 * @param doc - 현재 문서 데이터
 * @param uid - 해제할 lockup id
 * @returns 해제된 문서와 원본 lockup 엔트리, 미발견 시 null
 * @throws 없음
 * @example
 * ```ts
 * const built = buildDisbandLockupDocument(doc, 'lockup-1');
 * if (built) docEl.data = built.document;
 * ```
 */
export const buildDisbandLockupDocument = (
  doc: DocumentData,
  uid: string,
): { document: DocumentData; lockup: LockupData } | null => {
  const source = (doc.lockups ?? []).find(lockup => lockup.uid === uid);
  if (!source) return null;

  const pages = doc.pages ?? [];
  const locations = collectFrameLocations(pages);
  const memberIds = source.memberIds;
  const memberSet = new Set(memberIds);
  const count = memberIds.length;
  // 현재 공유 z (전 멤버 동일) — 첫 멤버 기준
  const shared = locations.get(memberIds[0]!)?.frame.zIndex ?? 0;

  const rewrittenFrames = new Map<string, FrameData>();
  for (let index = 0; index < count; index++) {
    const memberId = memberIds[index]!;
    const frameLoc = locations.get(memberId);
    if (!frameLoc || frameLoc.frame.lockupId === undefined) continue;
    const rest = { ...frameLoc.frame, zIndex: shared - count + 1 + index };
    delete rest.lockupId;
    rewrittenFrames.set(memberId, rest);
  }

  // 하위 형제 충돌 해소 — 비멤버 형제(z < shared) 중 최대값이 하단 멤버
  // (shared - count + 1) 이상이면, 그 하위 형제 전부를 아래로 shift해 순서를 보존한다.
  const parentOrder = readParentChildOrder(pages, locations, source.parentId) ?? [];
  let maxBelow = -Infinity;
  for (const childId of parentOrder) {
    if (memberSet.has(childId)) continue;
    const childZ = locations.get(childId)?.frame.zIndex ?? 0;
    if (childZ < shared && childZ > maxBelow) maxBelow = childZ;
  }
  const shift = Number.isFinite(maxBelow)
    ? Math.max(0, maxBelow - (shared - count))
    : 0;
  if (shift > 0) {
    for (const childId of parentOrder) {
      if (memberSet.has(childId)) continue;
      const childLoc = locations.get(childId);
      if (!childLoc) continue;
      const childZ = childLoc.frame.zIndex ?? 0;
      if (childZ < shared) {
        rewrittenFrames.set(childId, { ...childLoc.frame, zIndex: Math.max(0, childZ - shift) });
      }
    }
  }

  const next = normalizeDocumentData({
    ...doc,
    pages: rewritePages(pages, rewrittenFrames),
    lockups: (doc.lockups ?? []).filter(lockup => lockup.uid !== uid),
  });
  return { document: next, lockup: source };
};

/**
 * 프레임 서브트리를 깊은 복제한다 (중첩 프레임 자식만 재귀).
 *
 * @param frame - 원본 프레임
 * @returns 중첩 프레임까지 복제된 프레임
 * @throws 없음
 */
const cloneFrameData = (frame: FrameData): FrameData =>
  Array.isArray(frame.children)
    ? { ...frame, children: frame.children.map(cloneFrameData) }
    : { ...frame };

/**
 * 페이지 데이터를 깊은 복제한다.
 *
 * @param page - 원본 페이지
 * @returns 프레임 자식까지 복제된 페이지
 * @throws 없음
 */
const clonePageData = (page: PageData): PageData =>
  Array.isArray(page.children)
    ? { ...page, children: page.children.map(cloneFrameData) }
    : { ...page };

/**
 * 프레임 컨테이너의 자식 배열을 찾는다 (없으면 빈 배열로 초기화).
 *
 * @param children - 자식 데이터
 * @param parentId - 대상 프레임 id
 * @returns 대상 프레임의 자식 배열 또는 null
 * @throws 없음
 */
const findFrameChildren = (children: unknown, parentId: string): FrameData[] | null => {
  if (!Array.isArray(children)) return null;
  for (const frame of children as FrameData[]) {
    if (frame.type !== 'frame') continue;
    if (frame.id === parentId) {
      if (!Array.isArray(frame.children)) frame.children = [];
      return frame.children;
    }
    const found = findFrameChildren(frame.children, parentId);
    if (found) return found;
  }
  return null;
};

/**
 * 페이지/프레임 트리에서 대상 부모의 자식 배열을 찾는다.
 *
 * @param pages - 페이지 배열
 * @param parentId - 부모 id (페이지 또는 프레임)
 * @returns 자식 배열 또는 null
 * @throws 없음
 */
const findContainerChildren = (pages: PageData[], parentId: string): FrameData[] | null => {
  for (const page of pages) {
    if (page.id === parentId) {
      if (!Array.isArray(page.children)) page.children = [];
      return page.children;
    }
    const found = findFrameChildren(page.children, parentId);
    if (found) return found;
  }
  return null;
};

/**
 * 자식 배열에서 lockup 멤버를 제거하고 수집한다.
 *
 * @param children - 자식 배열 (in-place 변이)
 * @param memberIds - 제거할 멤버 id 집합
 * @param found - 수집 버퍼
 * @throws 없음
 */
const removeMemberFrames = (
  children: FrameData[],
  memberIds: ReadonlySet<string>,
  found: Map<string, FrameData>,
): void => {
  for (let i = children.length - 1; i >= 0; i--) {
    const frame = children[i]!;
    if (frame.id && memberIds.has(frame.id)) {
      found.set(frame.id, frame);
      children.splice(i, 1);
      continue;
    }
    if (Array.isArray(frame.children)) removeMemberFrames(frame.children, memberIds, found);
  }
};

/**
 * lockup 단위 reparent 결과 문서를 조립한다 (문서 1회 변환).
 *
 * 멤버를 기존 부모에서 제거해 대상 부모 자식 배열 끝에 삽입하고, 각 멤버의
 * position/left/top/zIndex를 갱신한 뒤 레지스트리 `parentId`/`memberIds`를
 * 정합한다. DOM은 호출자가 `document.data = next` 1회로 반영한다.
 *
 * @param doc - 전체 문서 데이터 (프레임 자식 포함)
 * @param uid - lockup id
 * @param targetParentId - 대상 부모 id
 * @param placements - 멤버 id → 새 배치
 * @param zIndex - 멤버 전원에 부여할 공유 z
 * @returns 변환된 문서, 검증 실패 시 null
 * @throws 없음
 */
export const buildReparentedLockupDocument = (
  doc: DocumentData,
  uid: string,
  targetParentId: string,
  placements: ReadonlyMap<string, { left: number; top: number; position: FramePosition }>,
  zIndex: number,
): DocumentData | null => {
  const source = (doc.lockups ?? []).find(lockup => lockup.uid === uid);
  if (!source) return null;

  const pages = (doc.pages ?? []).map(clonePageData);
  const targetChildren = findContainerChildren(pages, targetParentId);
  if (!targetChildren) return null;

  const memberIds = new Set(source.memberIds);
  const found = new Map<string, FrameData>();
  for (const page of pages) {
    if (Array.isArray(page.children)) removeMemberFrames(page.children, memberIds, found);
  }
  if (found.size !== source.memberIds.length) return null;

  const ordered: FrameData[] = [];
  for (const memberId of source.memberIds) {
    const frame = found.get(memberId);
    const placement = placements.get(memberId);
    if (!frame || !placement) return null;
    frame.position = placement.position;
    frame.left = placement.left;
    frame.top = placement.top;
    frame.zIndex = zIndex;
    ordered.push(frame);
  }
  targetChildren.push(...ordered);

  const nextMemberIds = targetChildren
    .map(frame => frame.id)
    .filter((id): id is string => typeof id === 'string' && memberIds.has(id));
  const lockups = (doc.lockups ?? []).map(lockup =>
    lockup.uid === uid
      ? { ...lockup, parentId: targetParentId, memberIds: nextMemberIds }
      : lockup,
  );
  const next = normalizeDocumentData({ ...doc, pages, lockups });
  return next.lockups?.some(lockup => lockup.uid === uid) ? next : null;
};

/**
 * lockup 단위 position 변환 결과 문서를 조립한다 (문서 1회 변환).
 *
 * 각 멤버 프레임의 position/left/top/width/height만 갱신하고 레지스트리는
 * 유지한다. 유효하지 않은 멤버/배치가 있으면 null을 반환한다.
 *
 * @param doc - 전체 문서 데이터
 * @param uid - lockup id
 * @param placements - 멤버 id → 새 배치 (position 포함)
 * @returns 변환된 문서 또는 실패 시 null
 * @throws 없음
 */
export const buildLockupPositionDocument = (
  doc: DocumentData,
  uid: string,
  placements: ReadonlyMap<string, {
    position: FramePosition;
    left: number;
    top: number;
    width: number;
    height: number;
  }>,
): DocumentData | null => {
  const lockup = (doc.lockups ?? []).find(entry => entry.uid === uid);
  if (!lockup) return null;

  const pages = doc.pages ?? [];
  const locations = collectFrameLocations(pages);
  const rewritten = new Map<string, FrameData>();
  for (const memberId of lockup.memberIds) {
    const frameLoc = locations.get(memberId);
    const placement = placements.get(memberId);
    if (!frameLoc || !placement) return null;
    rewritten.set(memberId, { ...frameLoc.frame, ...placement });
  }

  const next = normalizeDocumentData({ ...doc, pages: rewritePages(pages, rewritten) });
  return next.lockups?.some(entry => entry.uid === uid) ? next : null;
};
