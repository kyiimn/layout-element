/**
 * 프레임 z-order 사용자 명령 순수 변환 (엔진 계층).
 *
 * 겹침 순서 정책(lockup 단위 원자성, role 예약 밴드, lock/예약 z 제외, 0..90000
 * 클램프, 걸침 프레임의 관여 면 합집합 스코프)은 전부 이 파일이 소유한다.
 * DOM을 참조하지 않고 `DocumentData` 전체 트리를 입력/출력으로 사용한다.
 *
 * @file src/engine/z-order.ts
 */

import { Z_INDEX_MAX_LAYOUT } from "@/constants";
import type { DocumentData, FrameData, PageData } from "@/types";
import type { ZIndexOrder, ZOrderChangeGroup } from "@/types/edit";
import { isFrameData, readFrameId } from "@/types/layout/lockup-data";
import { resolvePageEffectiveNumbers } from "./page-order";
import { isPrototypePollutionKey } from "./color-resolver";

/** 테이블 데이터 최소 구조 (셀 내부 프레임 순회용). */
type TableRowLike = { children?: TableCellLike[] };
type TableCellLike = { id?: string; children?: FrameData[] };
type TableLike = { type: string; children?: TableRowLike[] };

/** 문서 트리에서 프레임 하나가 놓인 위치 — 부모·면·형제 배열. */
type FrameEntry = {
  frame: FrameData;
  parentId: string;
  parentChildren: FrameData[];
  isPageChild: boolean;
  pageIndex: number;
};

/** 방향 연산 결과 — 새 z와(스왑 시) 스왑 대상 z, 동률 해소 시 shift 시작 z. */
type ZOrderStep = {
  newZ: number;
  swapFrom?: number;
  /** `z >= shiftUpFrom`인 비교 대상 형제 전부를 1씩 shift해 공간을 확보한다. */
  shiftUpFrom?: number;
};

/** 변경 그룹 누적기. */
type GroupAccumulator = {
  parentId: string;
  idOrder: string[];
  idSet: Set<string>;
  involvedPageNumbers: Set<number>;
};

/**
 * 값이 테이블 데이터인지 판정한다.
 *
 * @param value - 판정 대상
 * @returns `type === 'table'`인 객체이면 true
 * @throws 없음
 */
const isTableData = (value: unknown): value is TableLike =>
  typeof value === 'object' && value !== null && (value as { type?: unknown }).type === 'table';

/**
 * 페이지 자식에서 프레임 배열만 추출한다.
 *
 * @param page - 페이지 데이터
 * @returns 직계 프레임 배열 (자식이 없으면 빈 배열)
 * @throws 없음
 */
const pageFrameChildren = (page: PageData): FrameData[] =>
  Array.isArray(page.children) ? page.children.filter(isFrameData) : [];

/**
 * 테이블 셀 내부 프레임 배열을 추출한다.
 *
 * @param table - 테이블 데이터
 * @returns 셀 직계 프레임 배열 (셀 id가 있으면 재사용)
 * @throws 없음
 */
const tableCellFrames = (table: TableLike): { cellId: string | undefined; frames: FrameData[] }[] => {
  const result: { cellId: string | undefined; frames: FrameData[] }[] = [];
  for (const row of table.children ?? []) {
    for (const cell of row.children ?? []) {
      result.push({
        cellId: typeof cell.id === 'string' && cell.id.length > 0 ? cell.id : undefined,
        frames: Array.isArray(cell.children) ? cell.children.filter(isFrameData) : [],
      });
    }
  }
  return result;
};

/**
 * 프레임 트리를 순회해 id → 위치 정보를 만든다.
 *
 * 중첩 프레임(`FrameData.children`)과 테이블 셀(`TableData → tr → td → FrameData`)
 * 내부 프레임까지 순회한다.
 *
 * @param pages - 페이지 배열
 * @returns 프레임 id → 위치 정보 (중복 id는 첫 항목 우선)
 * @throws 없음
 */
const indexFrames = (pages: readonly PageData[]): Map<string, FrameEntry> => {
  const entries = new Map<string, FrameEntry>();
  const visit = (frames: readonly FrameData[], parentId: string, isPageChild: boolean, pageIndex: number): void => {
    for (const frame of frames) {
      const id = readFrameId(frame);
      if (id !== undefined && !entries.has(id)) {
        entries.set(id, { frame, parentId, parentChildren: frames.slice(), isPageChild, pageIndex });
      }
      if (id === undefined) continue;
      if (Array.isArray(frame.children)) {
        visit(frame.children.filter(isFrameData), id, false, pageIndex);
      } else if (isTableData(frame.children)) {
        for (const cell of tableCellFrames(frame.children)) {
          visit(cell.frames, cell.cellId ?? id, false, pageIndex);
        }
      }
    }
  };
  const effectiveNumbers = resolvePageEffectiveNumbers(
    pages.map(p => ({ id: p.id ?? '', ...(p.pageNumber !== undefined && { pageNumber: p.pageNumber }) })),
  );
  pages.forEach((page, pageIndex) => {
    const parentId = typeof page.id === 'string' && page.id.length > 0
      ? page.id
      : `page-${effectiveNumbers[pageIndex]!}`;
    visit(pageFrameChildren(page), parentId, true, pageIndex);
  });
  return entries;
};

/**
 * 프레임을 변경 가능한 사본으로 복제한다 (중첩 프레임·테이블 셀 포함).
 *
 * children 배열 순서는 그대로 보존한다.
 *
 * @param frame - 복제할 프레임
 * @returns 새 프레임
 * @throws 없음
 */
const cloneFrame = (frame: FrameData): FrameData => {
  const cloned: FrameData = { ...frame };
  if (Array.isArray(frame.children)) {
    cloned.children = frame.children.map(child => (isFrameData(child) ? cloneFrame(child) : child));
  } else if (isTableData(frame.children)) {
    cloned.children = {
      ...frame.children,
      children: (frame.children.children ?? []).map(row => ({
        ...row,
        children: (row.children ?? []).map(cell => ({
          ...cell,
          children: Array.isArray(cell.children)
            ? cell.children.map(child => (isFrameData(child) ? cloneFrame(child) : child))
            : cell.children,
        })),
      })),
    };
  }
  return cloned;
};

/**
 * 페이지 배열을 변경 가능한 사본으로 복제한다.
 *
 * @param pages - 복제할 페이지 배열
 * @returns 새 페이지 배열
 * @throws 없음
 */
const clonePages = (pages: readonly PageData[]): PageData[] =>
  pages.map(page => ({
    ...page,
    ...(Array.isArray(page.children) ? { children: page.children.map(child => (isFrameData(child) ? cloneFrame(child) : child)) } : {}),
  }));

/**
 * 선언 z를 읽는다 (미지정은 0).
 *
 * @param frame - 프레임 데이터
 * @returns 선언 zIndex
 * @throws 없음
 */
const declaredZ = (frame: FrameData): number =>
  typeof frame.zIndex === 'number' && Number.isFinite(frame.zIndex) ? frame.zIndex : 0;

/**
 * role 예약 밴드(`ad`/`header`) 프레임인지 판정한다.
 *
 * @param frame - 프레임 데이터
 * @returns 예약 role이면 true
 * @throws 없음
 */
const hasReservedRole = (frame: FrameData): boolean =>
  frame.role === 'ad' || frame.role === 'header';

/**
 * 형제 비교 대상인지 판정한다 (RULES.md#z-index 제외 필터).
 *
 * lockup disband의 z 재배치도 이 필터를 공유한다 — `ad`/`header`(예약 밴드),
 * `lock`, 예약 z(`>= Z_INDEX_MAX_LAYOUT`) 프레임의 z를 변조하지 않는다.
 *
 * @param frame - 형제 후보
 * @returns role 예약 아님 · lock 아님 · z < Z_INDEX_MAX_LAYOUT이면 true
 * @throws 없음
 */
export const isComparableSibling = (frame: FrameData): boolean =>
  !hasReservedRole(frame) && frame.lock !== true && declaredZ(frame) < Z_INDEX_MAX_LAYOUT;

/**
 * 값을 레이아웃 z 범위로 클램프한다.
 *
 * @param value - 원시 z 값
 * @returns 0..Z_INDEX_MAX_LAYOUT 범위 값
 * @throws 없음
 */
const clampZ = (value: number): number => Math.max(0, Math.min(value, Z_INDEX_MAX_LAYOUT));

/**
 * 걸침 프레임의 관여 면 인덱스 목록을 만든다 (소유 면 + 우측 destCount 면).
 *
 * @param ownerIndex - 소유 면 인덱스
 * @param destCount - 걸친 면 수
 * @param pageCount - 문서 전체 면 수
 * @returns 관여 면 인덱스 (문서 범위로 클램프)
 * @throws 없음
 */
const spanPageIndices = (ownerIndex: number, destCount: number, pageCount: number): number[] => {
  const indices = [ownerIndex];
  const count = Math.max(0, Math.floor(destCount));
  for (let offset = 1; offset <= count; offset += 1) {
    const index = ownerIndex + offset;
    if (index >= pageCount) break;
    indices.push(index);
  }
  return indices;
};

/**
 * 걸침 프레임인지 판정한다 (면 직속 + descriptor 보유).
 *
 * @param entry - 프레임 위치 정보
 * @returns 걸침 스코프를 적용해야 하면 true
 * @throws 없음
 */
const isSpanFrame = (entry: FrameEntry): boolean =>
  entry.isPageChild
  && entry.frame.crossPage !== undefined
  && entry.frame.crossPage.destCount > 0;

/**
 * 대상 프레임의 관여 면 인덱스 집합을 계산한다.
 *
 * 대상 자신이 걸침 프레임이면 소유 면 + 우측 destCount 면을 시드로 두고,
 * 대상 면을 덮는 다른 걸침 프레임의 관여 면까지 고정점으로 확장한다. 이로써
 * 상대면(비소유 면) 프레임을 재정렬할 때도 걸침 프레임이 형제 집합에 포함된다.
 *
 * @param entry - 대상 프레임 위치 정보
 * @param pages - 작업 사본 페이지 배열
 * @param entries - 프레임 위치 맵
 * @returns 관여 면 인덱스 집합
 * @throws 없음
 */
const collectInvolvedPages = (
  entry: FrameEntry,
  pages: readonly PageData[],
  entries: ReadonlyMap<string, FrameEntry>,
): Set<number> => {
  const set = new Set<number>();
  const seed = isSpanFrame(entry)
    ? spanPageIndices(entry.pageIndex, entry.frame.crossPage!.destCount, pages.length)
    : [entry.pageIndex];
  for (const index of seed) set.add(index);

  let changed = true;
  while (changed) {
    changed = false;
    for (const candidate of entries.values()) {
      if (candidate === entry) continue;
      if (!candidate.isPageChild) continue;
      const cp = candidate.frame.crossPage;
      if (!cp || cp.destCount < 1) continue;
      const scope = spanPageIndices(candidate.pageIndex, cp.destCount, pages.length);
      if (!scope.some(index => set.has(index))) continue;
      for (const index of scope) {
        if (!set.has(index)) {
          set.add(index);
          changed = true;
        }
      }
    }
  }
  return set;
};

/**
 * 대상의 형제 z 분포를 계산한다.
 *
 * 면 직속 대상은 관여 면(대상 자신의 스코프 + 대상 면을 덮는 걸침의 관여 면)
 * 합집합 children을 쓰고, 중첩/셀 프레임은 부모 children을 쓴다.
 *
 * @param entry - 대상 프레임 위치 정보
 * @param excludedIds - 형제 집합에서 제외할 id (대상·lockup 유닛)
 * @param pages - 작업 사본 페이지 배열
 * @param entries - 프레임 위치 맵
 * @returns 비교 가능한 형제 프레임 배열
 * @throws 없음
 */
const collectSiblings = (
  entry: FrameEntry,
  excludedIds: ReadonlySet<string>,
  pages: readonly PageData[],
  entries: ReadonlyMap<string, FrameEntry>,
): FrameData[] => {
  const candidates: FrameData[] = [];
  if (entry.isPageChild) {
    for (const index of collectInvolvedPages(entry, pages, entries)) {
      const page = pages[index];
      if (page) candidates.push(...pageFrameChildren(page));
    }
  } else {
    candidates.push(...entry.parentChildren);
  }
  return candidates.filter(frame => {
    const id = readFrameId(frame);
    if (id !== undefined && excludedIds.has(id)) return false;
    return isComparableSibling(frame);
  });
};

/**
 * 방향별 새 z와 스왑 대상을 계산한다.
 *
 * `bring-to-front`는 동률 z(기본값 0 등)에서도 비교 대상 형제 최상단 위로
 * 올라가도록 tie-break한다 — 걸침 생성/확장의 관여 면 회피가 동률에서
 * 무연산으로 불발되는 회귀를 방지한다.
 *
 * @param currentZ - 대상(또는 lockup 유닛)의 현재 z
 * @param siblingZs - 형제 z 분포
 * @param order - 변경 방향
 * @returns 새 z와 스왑 대상 z (경계 no-op이면 `newZ === currentZ`)
 * @throws 없음
 * @example
 * ```ts
 * // 형제 z가 [1, 3, 8]이고 대상 z=5일 때
 * computeStep(5, [1, 3, 8], 'bring-forward'); // { newZ: 8, swapFrom: 8 }
 * computeStep(5, [1, 3, 8], 'send-backward'); // { newZ: 3, swapFrom: 3 }
 * ```
 */
const computeStep = (currentZ: number, siblingZs: readonly number[], order: ZIndexOrder): ZOrderStep => {
  const sorted = siblingZs.slice().sort((a, b) => a - b);
  const higher = siblingZs.filter(z => z > currentZ).sort((a, b) => a - b);
  const lower = siblingZs.filter(z => z < currentZ).sort((a, b) => b - a);
  const tied = siblingZs.some(z => z === currentZ);
  switch (order) {
    case 'bring-to-front': {
      const maxSibling = sorted.length > 0 ? sorted[sorted.length - 1]! : undefined;
      if (maxSibling === undefined) return { newZ: currentZ };
      return maxSibling < currentZ ? { newZ: currentZ } : { newZ: maxSibling + 1 };
    }
    case 'bring-forward': {
      if (tied) {
        // 동률이면 한 칸 위로 — currentZ+1이 점유(밀집)되면 그 위를 shift해 공간 확보.
        return { newZ: currentZ + 1, shiftUpFrom: currentZ + 1 };
      }
      const minHigher = higher[0];
      if (minHigher !== undefined) return { newZ: minHigher, swapFrom: minHigher };
      return { newZ: currentZ };
    }
    case 'send-backward': {
      if (tied) {
        // 동률이면 한 칸 아래로 — tied peer(및 상위)를 shift해 대상을 그 아래에 놓는다.
        return { newZ: currentZ, shiftUpFrom: currentZ };
      }
      const maxLower = lower[0];
      if (maxLower !== undefined) return { newZ: maxLower, swapFrom: maxLower };
      return { newZ: currentZ };
    }
    case 'send-to-back': {
      const minSibling = sorted.length > 0 ? sorted[0]! : undefined;
      if (minSibling === undefined) return { newZ: currentZ };
      if (minSibling > currentZ) return { newZ: currentZ };
      if (minSibling > 0) return { newZ: minSibling - 1 };
      // 최하단 형제가 z=0이면 음수 클램프 동률이 생긴다 — 비교 대상 형제 전부를 1씩 shift해
      // (단조 변환이라 형제 간 상대 순서 보존) 대상을 0에 놓는다.
      return { newZ: 0, shiftUpFrom: 0 };
    }
    default:
      // 'reposition'/'normalize'는 computeStep이 아닌 전용 빌더가 처리한다 — 도달 불가.
      return { newZ: currentZ };
  }
};

/**
 * lockup 레지스트리와 프레임 `lockupId`에서 유닛 멤버 집합을 만든다.
 *
 * 레지스트리(`DocumentData.lockups`)가 단일 소스이며, 누락된 `lockupId`는
 * 같은 값을 가진 프레임을 모아 폴백한다.
 *
 * @param doc - 문서 데이터
 * @param entries - 프레임 위치 정보
 * @returns lockup id → 멤버 id 배열
 * @throws 없음
 */
const collectLockupMembers = (
  doc: DocumentData,
  entries: ReadonlyMap<string, FrameEntry>,
): Map<string, string[]> => {
  const members = new Map<string, string[]>();
  for (const lockup of doc.lockups ?? []) {
    if (typeof lockup.uid !== 'string' || lockup.uid.length === 0) continue;
    if (!Array.isArray(lockup.memberIds) || lockup.memberIds.length === 0) continue;
    members.set(lockup.uid, [...lockup.memberIds]);
  }
  for (const entry of entries.values()) {
    const uid = entry.frame.lockupId;
    if (uid === undefined || members.has(uid)) continue;
    const group: string[] = [];
    for (const [candidateId, candidate] of entries) {
      if (candidate.frame.lockupId === uid) group.push(candidateId);
    }
    if (group.length > 0) members.set(uid, group);
  }
  return members;
};

/**
 * 문서 데이터에서 프레임 z-order를 계산해 새 DocumentData를 반환한다.
 *
 * - children 배열 순서는 절대 변경하지 않고 zIndex 값만 변경한다.
 * - lockup 단위 원자성, role 예약 밴드, lock/예약 제외, 0..90000 클램프,
 *   걸침 프레임의 관여 면 합집합 스코프(양방향)를 전부 내부에서 적용한다.
 *
 * @param doc - 커밋된 DocumentData (호출부가 `_readFullDocument`로 읽은 것)
 * @param memberIds - 재정렬 대상 프레임 id (선택 순서 보존)
 * @param order - 변경 방향
 * @returns 변경이 있으면 `{ document, changes }`, 검증 no-op이면 null
 * @throws 없음 — 잘못된 입력은 null 반환으로 처리한다
 * @example
 * ```ts
 * const built = buildZOrderDocument(doc, ['frame-a'], 'bring-to-front');
 * if (!built) return false;
 * host.data = built.document;
 * ```
 */
export const buildZOrderDocument = (
  doc: DocumentData,
  memberIds: readonly string[],
  order: ZIndexOrder,
): { document: DocumentData; changes: ZOrderChangeGroup[] } | null => {
  const sourcePages = doc.pages ?? [];
  if (sourcePages.length === 0) return null;

  const originalEntries = indexFrames(sourcePages);
  const originalZ = new Map<string, number>();
  for (const [frameId, entry] of originalEntries) originalZ.set(frameId, declaredZ(entry.frame));

  const requestedIds = [...new Set(memberIds)];
  const targetIds: string[] = [];
  for (const frameId of requestedIds) {
    const entry = originalEntries.get(frameId);
    if (!entry) return null;
    if (!hasReservedRole(entry.frame)) targetIds.push(frameId);
  }
  if (targetIds.length === 0) return null;

  const lockupMembers = collectLockupMembers(doc, originalEntries);
  const selectedLockupIds = new Set<string>();
  for (const frameId of targetIds) {
    const uid = originalEntries.get(frameId)!.frame.lockupId;
    if (uid !== undefined) selectedLockupIds.add(uid);
  }

  let unitIds: string[] | null = null;
  if (selectedLockupIds.size > 0) {
    if (selectedLockupIds.size !== 1) return null;
    const uid = [...selectedLockupIds][0]!;
    if (targetIds.some(frameId => originalEntries.get(frameId)!.frame.lockupId !== uid)) return null;
    const fullMemberIds = lockupMembers.get(uid);
    if (!fullMemberIds || fullMemberIds.length < 2) return null;
    const selectedIdSet = new Set(targetIds);
    if (fullMemberIds.length !== selectedIdSet.size) return null;
    if (fullMemberIds.some(memberId => !selectedIdSet.has(memberId))) return null;
    unitIds = fullMemberIds;
  }

  const pages = clonePages(sourcePages);
  const entries = indexFrames(pages);
  const effectiveNumbers = resolvePageEffectiveNumbers(
    pages.map(p => ({ id: p.id ?? '', ...(p.pageNumber !== undefined && { pageNumber: p.pageNumber }) })),
  );
  const groups: GroupAccumulator[] = [];
  const groupsByParent = new Map<string, GroupAccumulator>();

  const groupFor = (parentId: string): GroupAccumulator => {
    const existing = groupsByParent.get(parentId);
    if (existing) return existing;
    const created: GroupAccumulator = {
      parentId,
      idOrder: [],
      idSet: new Set(),
      involvedPageNumbers: new Set(),
    };
    groupsByParent.set(parentId, created);
    groups.push(created);
    return created;
  };

  const recordChanges = (parentId: string, changedFrames: readonly FrameData[], involvedPageNumbers: readonly number[]): void => {
    const group = groupFor(parentId);
    for (const pageNumber of involvedPageNumbers) group.involvedPageNumbers.add(pageNumber);
    for (const frame of changedFrames) {
      const id = readFrameId(frame);
      if (id === undefined || group.idSet.has(id)) continue;
      group.idSet.add(id);
      group.idOrder.push(id);
    }
  };

  const applyUnit = (
    unit: readonly FrameEntry[],
    currentZ: number,
    siblings: readonly FrameData[],
    step: ZOrderStep,
  ): void => {
    const newZ = clampZ(step.newZ);
    if (step.swapFrom !== undefined) {
      for (const sibling of siblings) {
        if (declaredZ(sibling) === step.swapFrom) sibling.zIndex = currentZ;
      }
    }
    if (step.shiftUpFrom !== undefined) {
      for (const sibling of siblings) {
        // 예약 밴드(90001~)로 새지 않도록 newZ와 동일한 클램프를 적용한다.
        if (declaredZ(sibling) >= step.shiftUpFrom) sibling.zIndex = clampZ(declaredZ(sibling) + 1);
      }
    }
    for (const entry of unit) entry.frame.zIndex = newZ;
  };

  const processTarget = (targetId: string): void => {
    const unit = (unitIds ?? [targetId])
      .map(memberId => entries.get(memberId))
      .filter((entry): entry is FrameEntry => entry !== undefined);
    if (unit.length === 0) return;
    const anchor = unit[0]!;
    const currentZ = declaredZ(anchor.frame);
    const excludedIds = new Set(unit.map(entry => readFrameId(entry.frame)).filter((id): id is string => id !== undefined));
    const siblings = collectSiblings(anchor, excludedIds, pages, entries);
    const siblingZs = siblings.map(declaredZ);
    const step = computeStep(currentZ, siblingZs, order);
    const affected = [...unit.map(entry => entry.frame), ...siblings];
    const beforeStep = new Map<FrameData, number>(affected.map(frame => [frame, declaredZ(frame)]));

    applyUnit(unit, currentZ, siblings, step);

    const changedInStep = affected.filter(frame => beforeStep.get(frame) !== declaredZ(frame));
    const involvedIndices = anchor.isPageChild
      ? collectInvolvedPages(anchor, pages, entries)
      : new Set<number>();
    const involvedPageNumbers = involvedIndices.size > 1
      ? [...involvedIndices]
        .map(index => effectiveNumbers[index]!)
        .sort((a, b) => a - b)
      : [];
    recordChanges(anchor.parentId, changedInStep, involvedPageNumbers);
  };

  if (unitIds !== null) {
    processTarget(unitIds[0]!);
  } else {
    for (const targetId of targetIds) processTarget(targetId);
  }

  const changes: ZOrderChangeGroup[] = [];
  for (const group of groups) {
    const memberIdsInGroup: string[] = [];
    const zBefore: Record<string, number> = Object.create(null);
    const zAfter: Record<string, number> = Object.create(null);
    for (const frameId of group.idOrder) {
      if (isPrototypePollutionKey(frameId)) continue;
      const before = originalZ.get(frameId);
      const entry = entries.get(frameId);
      if (before === undefined || !entry) continue;
      const after = declaredZ(entry.frame);
      if (before === after) continue;
      memberIdsInGroup.push(frameId);
      zBefore[frameId] = before;
      zAfter[frameId] = after;
    }
    if (memberIdsInGroup.length === 0) continue;
    changes.push({
      parentId: group.parentId,
      memberIds: memberIdsInGroup,
      involvedPageNumbers: [...group.involvedPageNumbers].sort((a, b) => a - b),
      zBefore,
      zAfter,
    });
  }
  if (changes.length === 0) return null;

  return { document: { ...doc, pages }, changes };
};

/* ============================================================================
 * reposition — 같은 부모 z 재정렬 (트리 DnD)
 *
 * `buildRepositionDocument`는 지정한 유닛(lockup 전체 또는 단일 프레임)을
 * 같은 부모의 지정 앵커 위치(before/after)로 이동한다. 정책 계산·제외 필터·
 * 걸침 스코프는 전부 이 파일의 기존 프리미티브를 재사용하며, `children` 배열
 * 순서는 절대 변경하지 않는다. DOM을 참조하지 않는다.
 *
 * @file src/engine/z-order.ts
 * ==========================================================================*/

/**
 * 같은 부모 내 재정렬의 삽입 앵커.
 *
 * `frameId`는 비교 가능한 형제 유닛의 대표 프레임 id이며, `position`은
 * 그 유닛의 z 앞(before)·뒤(after)를 가리킨다.
 */
export type RepositionAnchor = { frameId: string; position: 'before' | 'after' };

/**
 * 같은 부모 내 재정렬 실패 사유.
 *
 * - `'not-found'`: 부모/프레임/앵커 해석 실패.
 * - `'not-same-parent'`: frameIds가 parentId 직계 자식이 아님.
 * - `'partial-lockup'`: lockup 멤버 일부만 지정됨(원자성 위반).
 * - `'excluded-unit'`: 대상 또는 앵커가 lock/ad/header/예약 z 유닛.
 * - `'anchor-in-dragged'`: 앵커가 이동 대상 유닛 내부.
 * - `'z-overflow'`: 0..Z_INDEX_MAX_LAYOUT 범위를 벗어나는 z(비현실적 한계).
 */
export type RepositionError =
  | 'not-found'
  | 'not-same-parent'
  | 'partial-lockup'
  | 'excluded-unit'
  | 'anchor-in-dragged'
  | 'z-overflow';

/**
 * 재정렬 성공 결과.
 *
 * `next`는 z가 변경된 프레임만 patch한 얕은 사본 문서이고, `zBefore`/`zAfter`는
 * z가 바뀐 모든 프레임(dragged + shift된 형제)의 전·후 선언 z를 담는다.
 * no-op(현재 위치와 동일 삽입)이면 두 맵이 빈 객체로 반환된다.
 */
export type RepositionSuccess = {
  next: DocumentData;
  zBefore: Record<string, number>;
  zAfter: Record<string, number>;
  involvedPageNumbers: number[];
};

/**
 * `buildRepositionDocument` 반환 — 성공 또는 실패.
 */
export type RepositionResult = RepositionSuccess | { error: RepositionError };

/**
 * 재정렬 유닛 — lockup 전체 또는 단일 프레임을 z 정렬·배치의 한 단위로 묶는다.
 */
type RepositionUnit = {
  members: FrameData[];
  memberIds: string[];
  declaredZ: number;
  domIndex: number;
};

/**
 * 부모(페이지 또는 프레임)를 해석해 직계 자식 프레임 배열을 돌려준다.
 *
 * 페이지는 `id`(없으면 `resolvePageEffectiveNumbers` 유효 번호 기반 `page-{n}`
 * 폴백, `indexFrames`와 동일)로, 프레임은 `id` + `children` 배열로 해석한다.
 *
 * @param pages - 페이지 배열
 * @param entries - 프레임 위치 맵
 * @param parentId - 부모 id
 * @returns 부모 컨텍스트, 해석 실패 시 null
 * @throws 없음
 */
/**
 * 테이블 셀(`TableData → tr → td → FrameData`) 부모의 자식 프레임 배열을 찾는다.
 *
 * 셀은 `FrameEntry`가 아니고 부모 프레임의 `children`도 배열이 아니라
 * `TableData`이므로, 일반 부모 해석 경로로는 찾을 수 없다 — RULES §6.4가
 * 셀 내부 프레임도 z-order 대상이라고 규정한다.
 *
 * @param frames - 탐색을 시작할 프레임 배열
 * @param parentId - 찾을 셀 id (`indexFrames`의 cellId)
 * @returns 셀의 자식 프레임 배열, 없으면 null
 * @throws 없음
 */
const findTableCellFrames = (
  frames: readonly FrameData[],
  parentId: string,
): FrameData[] | null => {
  for (const frame of frames) {
    if (Array.isArray(frame.children)) {
      const nested = findTableCellFrames(frame.children.filter(isFrameData), parentId);
      if (nested) return nested;
    } else if (isTableData(frame.children)) {
      for (const cell of tableCellFrames(frame.children)) {
        if (cell.cellId === parentId) return cell.frames as FrameData[];
        const nested = findTableCellFrames(cell.frames as readonly FrameData[], parentId);
        if (nested) return nested;
      }
    }
  }
  return null;
};

const resolveRepositionParent = (
  pages: readonly PageData[],
  entries: ReadonlyMap<string, FrameEntry>,
  parentId: string,
): { children: FrameData[]; isPage: boolean; pageIndex: number } | null => {
  const effectiveNumbers = resolvePageEffectiveNumbers(
    pages.map(p => ({ id: p.id ?? '', ...(p.pageNumber !== undefined && { pageNumber: p.pageNumber }) })),
  );
  for (let index = 0; index < pages.length; index += 1) {
    const page = pages[index];
    const key = typeof page.id === 'string' && page.id.length > 0
      ? page.id
      : `page-${effectiveNumbers[index]!}`;
    if (key === parentId) {
      return { children: pageFrameChildren(page), isPage: true, pageIndex: index };
    }
  }
  const entry = entries.get(parentId);
  if (entry && Array.isArray(entry.frame.children)) {
    return {
      children: entry.frame.children.filter(isFrameData),
      isPage: false,
      pageIndex: -1,
    };
  }
  // 테이블 셀 부모 — 셀 id는 프레임 id가 아니므로 트리 전체에서 셀을 찾는다.
  for (const page of pages) {
    const cellFrames = findTableCellFrames(pageFrameChildren(page), parentId);
    if (cellFrames) return { children: cellFrames, isPage: false, pageIndex: -1 };
  }
  return null;
};

/**
 * 후보 프레임 배열을 lockup 유닛 또는 단일 프레임 유닛으로 묶는다.
 *
 * 레지스트리(`lockupMembers`)에 등록된 `lockupId`를 가진 프레임은 같은 유닛으로
 * 묶고, 나머지는 각각 단일 유닛이 된다. `declaredZ`는 대표(첫 멤버) z,
 * `domIndex`는 첫 멤버의 후보 배열 인덱스다.
 *
 * @param frames - 후보 프레임 배열 (부모 children 순서)
 * @param lockupMembers - lockup id → 멤버 id 맵
 * @returns 유닛 배열 (입력 순서 보존)
 * @throws 없음
 */
const buildRepositionUnits = (
  frames: readonly FrameData[],
  lockupMembers: ReadonlyMap<string, string[]>,
): RepositionUnit[] => {
  const units = new Map<string, RepositionUnit>();
  const order: string[] = [];
  frames.forEach((frame, index) => {
    const id = readFrameId(frame);
    const uid = frame.lockupId !== undefined && lockupMembers.has(frame.lockupId)
      ? frame.lockupId
      : undefined;
    const key = uid ?? id ?? `__frame_${index}`;
    let unit = units.get(key);
    if (!unit) {
      unit = { members: [], memberIds: [], declaredZ: 0, domIndex: index };
      units.set(key, unit);
      order.push(key);
    }
    unit.members.push(frame);
    if (id !== undefined) unit.memberIds.push(id);
  });
  const result: RepositionUnit[] = [];
  for (const key of order) {
    const unit = units.get(key);
    if (!unit || unit.members.length === 0) continue;
    unit.declaredZ = declaredZ(unit.members[0]);
    result.push(unit);
  }
  return result;
};

/**
 * 유닛을 (declaredZ, domIndex) 오름차순(뒤→앞)으로 정렬하는 비교자.
 *
 * @param a - 왼쪽 유닛
 * @param b - 오른쪽 유닛
 * @returns 음수/0/양수
 * @throws 없음
 */
const compareRepositionUnits = (a: RepositionUnit, b: RepositionUnit): number =>
  (a.declaredZ - b.declaredZ) || (a.domIndex - b.domIndex);

/**
 * 비교 대상 형제 유닛 중 `declaredZ >= threshold`인 전 멤버의 z를 1씩 올린다.
 *
 * 단조 변환이라 형제 간 상대 순서가 보존된다. `applyUnit`의 shift 프리미티브와
 * 동일한 의미론이다.
 *
 * @param threshold - shift 시작 z (이상이면 +1)
 * @param units - 비교 대상 유닛 배열
 * @returns void
 * @throws 없음
 */
const shiftRepositionUnitsUp = (threshold: number, units: readonly RepositionUnit[]): void => {
  for (const unit of units) {
    if (unit.declaredZ >= threshold) {
      for (const member of unit.members) member.zIndex = declaredZ(member) + 1;
    }
  }
};

/**
 * reposition이 부여하는 z 상한.
 *
 * `Z_INDEX_MAX_LAYOUT`(90000)은 z-order 비교(`isComparableSibling`)에서 예약
 * 경계로 제외되므로, 재정렬이 만드는 z는 한 칸 아래까지만 쓴다 — 재정렬
 * 가능 집합이 포화로 줄어드는 것을 막는다.
 */
const REPOSITION_Z_CEILING = Z_INDEX_MAX_LAYOUT - 1;

/**
 * 상향 shift가 상한을 넘어서는지 판정한다.
 *
 * @param threshold - shift 시작 z (이상이면 +1)
 * @param units - 비교 대상 유닛
 * @returns 하나라도 `REPOSITION_Z_CEILING`을 초과하게 되면 true
 * @throws 없음
 */
const shiftWouldExceedCeiling = (threshold: number, units: readonly RepositionUnit[]): boolean =>
  units.some(unit => unit.declaredZ >= threshold && unit.declaredZ + 1 > REPOSITION_Z_CEILING);

/**
 * 지정한 유닛(및 전 멤버)의 z를 delta만큼 평행 이동한다.
 *
 * @param units - 이동 대상 유닛
 * @param delta - z 변화량 (양수=상향, 음수=하향)
 * @returns void
 * @throws 없음
 */
const shiftRepositionUnitsBy = (units: readonly RepositionUnit[], delta: number): void => {
  for (const unit of units) {
    for (const member of unit.members) member.zIndex = declaredZ(member) + delta;
  }
};

/**
 * 지정한 유닛(및 전 멤버)의 z를 1씩 내린다 — 상향 shift의 대칭 프리미티브.
 *
 * 호출부는 대상 구간의 최소 z가 1 이상임을 보장해야 한다(음수 방지).
 *
 * @param units - 하향 shift 대상 유닛 (삽입 지점 아래 구간)
 * @returns void
 * @throws 없음
 */
const shiftRepositionUnitsDown = (units: readonly RepositionUnit[]): void => {
  shiftRepositionUnitsBy(units, -1);
};

/**
 * 유닛 목록의 최소 선언 z를 구한다.
 *
 * @param units - 대상 유닛
 * @returns 최소 z (빈 목록이면 Infinity)
 * @throws 없음
 */
const minRepositionZ = (units: readonly RepositionUnit[]): number =>
  units.reduce((min, unit) => Math.min(min, unit.declaredZ), Number.POSITIVE_INFINITY);

/**
 * 유닛 목록의 최대 선언 z를 구한다.
 *
 * @param units - 대상 유닛
 * @returns 최대 z (빈 목록이면 -Infinity)
 * @throws 없음
 */
const maxRepositionZ = (units: readonly RepositionUnit[]): number =>
  units.reduce((max, unit) => Math.max(max, unit.declaredZ), Number.NEGATIVE_INFINITY);

/**
 * 유닛을 같은 부모의 지정 앵커 위치로 이동한 새 문서를 만든다 (순수 함수).
 *
 * `buildZOrderDocument`의 프리미티브(`indexFrames`/`pageFrameChildren`/`clonePages`/
 * `cloneFrame`/`declaredZ`/`isComparableSibling`/`collectLockupMembers`/
 * `collectInvolvedPages` 등)를 재사용하며 `children` 배열 순서는 절대 바꾸지
 * 않고 zIndex만 변경한다. lockup 유닛은 전 멤버에 동일 z를 부여한다(원자성).
 *
 * @param data - 커밋된 DocumentData (호출부가 읽은 것)
 * @param frameIds - 이동 대상 프레임 id (lockup 멤버는 전체)
 * @param parentId - 대상 부모 id — 같은 계층 내 이동만 허용
 * @param anchor - 기준 유닛 프레임 id와 삽입 위치
 * @returns 성공 시 변경 문서 + z 전·후 맵, 실패 시 `{ error }`. 원본 불변.
 * @throws 없음 — 잘못된 입력은 `{ error }` 반환으로 처리한다
 * @example
 * ```ts
 * const built = buildRepositionDocument(doc, ['frame-b'], 'page-1', {
 *   frameId: 'frame-c',
 *   position: 'before',
 * });
 * if ('error' in built) return false;
 * host.data = built.next; // zBefore/zAfter로 zOrderChange payload 조립
 * ```
 */
export const buildRepositionDocument = (
  data: DocumentData,
  frameIds: string[],
  parentId: string,
  anchor: RepositionAnchor,
): RepositionResult => {
  const sourcePages = data.pages ?? [];
  if (sourcePages.length === 0) return { error: 'not-found' };
  if (frameIds.length === 0) return { error: 'not-found' };

  const originalEntries = indexFrames(sourcePages);
  const lockupMembers = collectLockupMembers(data, originalEntries);

  // 1. 부모 해석 (원본 기준 검증용).
  const sourceParent = resolveRepositionParent(sourcePages, originalEntries, parentId);
  if (!sourceParent) return { error: 'not-found' };
  const sourceChildIds = new Set<string>();
  for (const child of sourceParent.children) {
    const id = readFrameId(child);
    if (id !== undefined) sourceChildIds.add(id);
  }

  // 2. 모든 frameId가 직계 자식인지 검증.
  const draggedIds = [...new Set(frameIds)];
  for (const frameId of draggedIds) {
    if (!sourceChildIds.has(frameId)) {
      return originalEntries.has(frameId) ? { error: 'not-same-parent' } : { error: 'not-found' };
    }
  }

  // 3. lockup 원자성: lockup 멤버가 하나라도 포함되면 전체 memberIds와 일치해야 한다.
  const draggedLockupIds = new Set<string>();
  for (const frameId of draggedIds) {
    const uid = originalEntries.get(frameId)?.frame.lockupId;
    if (uid !== undefined) draggedLockupIds.add(uid);
  }
  if (draggedLockupIds.size > 1) return { error: 'partial-lockup' };
  let unitIds = draggedIds;
  if (draggedLockupIds.size === 1) {
    const uid = [...draggedLockupIds][0];
    const fullMemberIds = lockupMembers.get(uid);
    if (!fullMemberIds || fullMemberIds.length < 2) return { error: 'partial-lockup' };
    const draggedIdSet = new Set(draggedIds);
    if (fullMemberIds.length !== draggedIdSet.size || fullMemberIds.some(id => !draggedIdSet.has(id))) {
      return { error: 'partial-lockup' };
    }
    unitIds = [...fullMemberIds];
  }
  const draggedIdSet = new Set(unitIds);

  // 4. 앵커·대상 유닛 검증.
  const anchorFrame = sourceParent.children.find(child => readFrameId(child) === anchor.frameId);
  if (!anchorFrame) return { error: 'not-found' };
  if (draggedIdSet.has(anchor.frameId)) return { error: 'anchor-in-dragged' };
  if (!isComparableSibling(anchorFrame)) return { error: 'excluded-unit' };

  const draggedRepresentative = unitIds
    .map(id => originalEntries.get(id)?.frame)
    .find((frame): frame is FrameData => frame !== undefined);
  if (!draggedRepresentative || !isComparableSibling(draggedRepresentative)) {
    return { error: 'excluded-unit' };
  }

  // 작업 사본 생성 후 원본 프레임이 아닌 사본 프레임을 조작한다.
  const pages = clonePages(sourcePages);
  const entries = indexFrames(pages);
  const effectiveNumbers = resolvePageEffectiveNumbers(
    pages.map(p => ({ id: p.id ?? '', ...(p.pageNumber !== undefined && { pageNumber: p.pageNumber }) })),
  );

  const parent = resolveRepositionParent(pages, entries, parentId);
  if (!parent) return { error: 'not-found' };

  // 후보 프레임(걸침이면 관여 면 합집합, 아니면 부모 children)을 모은다.
  let candidateFrames: FrameData[] = [];
  let involvedIndices = new Set<number>();
  if (parent.isPage) {
    const draggedEntry = entries.get(unitIds[0]);
    if (!draggedEntry) return { error: 'not-found' };
    involvedIndices = collectInvolvedPages(draggedEntry, pages, entries);
    for (const index of involvedIndices) {
      const page = pages[index];
      if (page) candidateFrames.push(...pageFrameChildren(page));
    }
  } else {
    candidateFrames = parent.children;
  }

  const frameDomIndex = new Map<FrameData, number>();
  candidateFrames.forEach((frame, index) => frameDomIndex.set(frame, index));

  // 5. 이동 대상 유닛과 비교 가능 형제 유닛 목록 구성.
  const draggedFrames = unitIds
    .map(id => entries.get(id)?.frame)
    .filter((frame): frame is FrameData => frame !== undefined);
  const draggedDomIndices = draggedFrames
    .map(frame => frameDomIndex.get(frame))
    .filter((index): index is number => index !== undefined);
  const draggedUnit: RepositionUnit = {
    members: draggedFrames,
    memberIds: [...unitIds],
    declaredZ: draggedFrames.length > 0 ? declaredZ(draggedFrames[0]) : 0,
    domIndex: draggedDomIndices.length > 0 ? Math.min(...draggedDomIndices) : 0,
  };

  const siblingUnits = buildRepositionUnits(
    candidateFrames.filter(frame => {
      const id = readFrameId(frame);
      return id === undefined || !draggedIdSet.has(id);
    }),
    lockupMembers,
  ).filter(unit => unit.members.length > 0 && isComparableSibling(unit.members[0]));

  const anchorUnit = siblingUnits.find(unit => unit.memberIds.includes(anchor.frameId));
  if (!anchorUnit) return { error: 'not-found' };

  siblingUnits.sort(compareRepositionUnits);

  // 6. 삽입 인덱스 산출 + no-op 판정(현재 위치와 동일 삽입).
  const anchorIndex = siblingUnits.indexOf(anchorUnit);
  const insertIndex = anchor.position === 'before' ? anchorIndex : anchorIndex + 1;
  const newBelow = insertIndex > 0 ? siblingUnits[insertIndex - 1] : undefined;
  const newAbove = insertIndex < siblingUnits.length ? siblingUnits[insertIndex] : undefined;

  const allComparable = [...siblingUnits, draggedUnit].sort(compareRepositionUnits);
  const draggedIndex = allComparable.indexOf(draggedUnit);
  const prevUnit = draggedIndex > 0 ? allComparable[draggedIndex - 1] : undefined;
  const nextUnit = draggedIndex < allComparable.length - 1 ? allComparable[draggedIndex + 1] : undefined;
  const isNoOp = newBelow === prevUnit && newAbove === nextUnit;

  if (isNoOp) {
    // no-op: z가 전혀 변하지 않는다 — 빈 zBefore/zAfter로 알린다. 호출부(manager)가
    // 이를 감지해 커밋·이벤트 없이 false를 반환한다.
    return { next: { ...data, pages }, zBefore: {}, zAfter: {}, involvedPageNumbers: [] };
  }

  // 7. z 배치 (높은 z = 앞). 변경 전 z를 스냅샷한다.
  const affectedFrames = [...draggedFrames, ...siblingUnits.flatMap(unit => unit.members)];
  const zBefore: Record<string, number> = Object.create(null);
  const beforeMap = new Map<FrameData, number>();
  for (const frame of affectedFrames) beforeMap.set(frame, declaredZ(frame));

  let newZ: number;
  if (newBelow !== undefined && newAbove !== undefined) {
    // 양쪽 이웃 사이 삽입.
    const gap = newAbove.declaredZ - newBelow.declaredZ;
    if (gap >= 2) {
      newZ = newBelow.declaredZ + 1;
    } else {
      const lowerUnits = siblingUnits.slice(0, insertIndex);
      const upperUnits = siblingUnits.slice(insertIndex);
      const needUpperShift = gap === 0 ? 2 : 1;
      const maxUpper = maxRepositionZ(upperUnits);
      const minLower = minRepositionZ(lowerUnits);

      if (maxUpper + needUpperShift <= REPOSITION_Z_CEILING) {
        shiftRepositionUnitsBy(upperUnits, needUpperShift);
        newZ = newBelow.declaredZ + 1;
      } else if (gap === 0 && maxUpper + 1 <= REPOSITION_Z_CEILING && minLower >= 1) {
        shiftRepositionUnitsBy(upperUnits, 1);
        shiftRepositionUnitsBy(lowerUnits, -1);
        newZ = newBelow.declaredZ;
      } else if (minLower >= needUpperShift) {
        // 포화 가드: 상향 shift가 상한(90000 예약 경계)을 넘으면 하향 shift로
        // 같은 간격을 만든다. 아래쪽에 공간이 없으면 z-overflow로 거부한다.
        shiftRepositionUnitsBy(lowerUnits, -needUpperShift);
        newZ = newAbove.declaredZ - 1;
      } else {
        return { error: 'z-overflow' };
      }
    }
  } else if (newBelow !== undefined) {
    // 위(더 높은 z) 이웃이 없음 — 최상단 삽입.
    const candidate = newBelow.declaredZ + 1;
    if (candidate <= REPOSITION_Z_CEILING) {
      newZ = candidate;
    } else if (siblingUnits.length > 0 && minRepositionZ(siblingUnits) > 0) {
      const base = newBelow.declaredZ;
      shiftRepositionUnitsDown(siblingUnits);
      newZ = base;
    } else {
      return { error: 'z-overflow' };
    }
  } else if (newAbove !== undefined) {
    // 아래(더 낮은 z) 이웃이 없음 — 최하단 삽입.
    let candidate = newAbove.declaredZ - 1;
    if (candidate < 0) {
      if (shiftWouldExceedCeiling(0, siblingUnits)) return { error: 'z-overflow' };
      shiftRepositionUnitsUp(0, siblingUnits);
      candidate = 0;
    }
    newZ = candidate;
  } else {
    newZ = 0;
  }

  for (const member of draggedFrames) member.zIndex = newZ;

  const zAfter: Record<string, number> = Object.create(null);
  for (const frame of affectedFrames) {
    const id = readFrameId(frame);
    if (id === undefined || isPrototypePollutionKey(id)) continue;
    const before = beforeMap.get(frame);
    if (before === undefined) continue;
    const after = declaredZ(frame);
    if (before !== after) {
      zBefore[id] = before;
      zAfter[id] = after;
    }
  }

  // 8. 걸침 스코프: 관여 면이 2개 이상이면 정렬된 면 번호를 기록한다.
  const involvedPageNumbers = involvedIndices.size > 1
    ? [...involvedIndices]
      .map(index => effectiveNumbers[index]!)
      .sort((a, b) => a - b)
    : [];

  return { next: { ...data, pages }, zBefore, zAfter, involvedPageNumbers };
};

/* ============================================================================
 * normalize — 같은 부모 z 압축 정리 (명시 커맨드)
 *
 * `buildNormalizeZOrderDocument`는 각 컨테이너(페이지·중첩 프레임)의 직계
 * 자식 유닛을 뒤→앞 순서로 재번호해 z 단편화를 제거한다. 재정렬(reposition)
 * 경로와 분리된 유지보수 진입점이며, lock/role 예약/예약 z 프레임은 고정
 * 앵커로 두고 앵커 사이 구간에서만 압축한다. `children` 순서는 바꾸지 않는다.
 *
 * @file src/engine/z-order.ts
 * ==========================================================================*/

/** 정규화 결과 — z가 바뀐 문서 사본과 부모별 변경 그룹. */
export type NormalizeZOrderResult = {
  next: DocumentData;
  changes: ZOrderChangeGroup[];
};

/** 정규화에서 z가 바뀐 프레임 1건. */
type NormalizedFrameChange = { frameId: string; before: number; after: number };

/**
 * 페이지의 컨테이너 키를 만든다 (`resolveRepositionParent`와 동일 규칙).
 *
 * @param page - 페이지 데이터
 * @param effectiveNumber - `resolvePageEffectiveNumbers`가 부여한 유효 면 번호
 * @returns 명시 id 또는 `page-{유효 번호}` 폴백 키
 * @throws 없음
 */
const pageKeyOf = (page: PageData, effectiveNumber: number): string =>
  typeof page.id === 'string' && page.id.length > 0 ? page.id : `page-${effectiveNumber}`;

/**
 * 정규화 대상 컨테이너 id 목록을 수집한다.
 *
 * `parentId`가 주어지면 그 컨테이너만, 아니면 모든 페이지와 중첩 프레임
 * 컨테이너를 수집한다(테이블 셀 프레임은 reposition과 동일하게 범위外).
 *
 * @param pages - 페이지 배열
 * @param entries - 프레임 위치 맵
 * @param parentId - 단일 대상 부모 id (선택)
 * @returns 컨테이너 id 배열, 부모 해석 실패 시 null
 * @throws 없음
 */
const collectNormalizeContainerIds = (
  pages: readonly PageData[],
  entries: ReadonlyMap<string, FrameEntry>,
  parentId: string | undefined,
): string[] | null => {
  if (parentId !== undefined) {
    return resolveRepositionParent(pages, entries, parentId) ? [parentId] : null;
  }
  const ids: string[] = [];
  const visit = (frames: readonly FrameData[]): void => {
    for (const frame of frames) {
      if (frame.id === undefined || !Array.isArray(frame.children)) continue;
      ids.push(frame.id);
      visit(frame.children.filter(isFrameData));
    }
  };
  const effectiveNumbers = resolvePageEffectiveNumbers(
    pages.map(p => ({ id: p.id ?? '', ...(p.pageNumber !== undefined && { pageNumber: p.pageNumber }) })),
  );
  pages.forEach((page, pageIndex) => {
    ids.push(pageKeyOf(page, effectiveNumbers[pageIndex]!));
    visit(pageFrameChildren(page));
  });
  return ids;
};

/**
 * 한 컨테이너의 직계 유닛을 앵커 구간별로 연속 z로 압축한다.
 *
 * 고정 앵커(lock/role 예약/예약 z)의 z는 건드리지 않고, 인접 앵커 사이
 * 구간에서만 `lo+1`부터 연속 값을 부여한다. 앵커와 declared z가 같은 유닛은
 * 압축이 앵커를 넘어설 수 있어 건너뛰며, 구간 용량이 부족하면 그 구간도
 * 건너뛴다. lockup 유닛은 전 멤버 동일 z를 받는다.
 *
 * @param children - 컨테이너의 직계 프레임 배열 (복제본)
 * @param lockupMembers - lockup id → 멤버 id 맵
 * @returns z가 바뀐 프레임 목록 (뒤→앞 순서)
 * @throws 없음
 */
const normalizeParentChildren = (
  children: readonly FrameData[],
  lockupMembers: ReadonlyMap<string, string[]>,
): NormalizedFrameChange[] => {
  const units = buildRepositionUnits(children, lockupMembers);
  if (units.length === 0) return [];
  const sorted = [...units].sort(compareRepositionUnits);
  const changes: NormalizedFrameChange[] = [];

  let index = 0;
  while (index < sorted.length) {
    if (!isComparableSibling(sorted[index]!.members[0]!)) {
      index += 1;
      continue;
    }
    let end = index;
    while (end < sorted.length && isComparableSibling(sorted[end]!.members[0]!)) end += 1;
    const run = sorted.slice(index, end);
    const lowerAnchor = index > 0 ? sorted[index - 1]! : null;
    const upperAnchor = end < sorted.length ? sorted[end]! : null;
    const lo = lowerAnchor === null ? null : lowerAnchor.declaredZ;
    const hi = upperAnchor === null ? null : upperAnchor.declaredZ;
    const tiedWithAnchor = (lo !== null && run[0]!.declaredZ <= lo)
      || (hi !== null && run[run.length - 1]!.declaredZ >= hi);
    if (!tiedWithAnchor) {
      const start = lo === null ? 0 : lo + 1;
      const last = start + run.length - 1;
      const maxAllowed = hi === null ? REPOSITION_Z_CEILING : Math.min(hi - 1, REPOSITION_Z_CEILING);
      if (last <= maxAllowed) {
        run.forEach((unit, offset) => {
          const target = start + offset;
          for (const member of unit.members) {
            const frameId = readFrameId(member);
            const before = declaredZ(member);
            if (frameId === undefined || before === target) continue;
            member.zIndex = target;
            changes.push({ frameId, before, after: target });
          }
        });
      }
    }
    index = end;
  }
  return changes;
};

/**
 * 문서의 z 단편화를 정리한 새 문서를 만든다 (순수 함수, 명시 커맨드 전용).
 *
 * 각 컨테이너의 직계 유닛을 `(declaredZ, domIndex)` 뒤→앞 순서로 재번호한다.
 * - `children` 배열 순서는 바꾸지 않고 zIndex만 변경한다.
 * - lockup 유닛은 전 멤버 동일 z(원자성)이고 내부 `memberIds` 순서는 불변이다.
 * - lock/role 예약(ad·header)/예약 z(≥ `Z_INDEX_MAX_LAYOUT`) 프레임은 고정
 *   앵커이며, 그 사이 구간에서만 압축해 앵커 대비 순서를 보존한다.
 * - 앵커와 동률인 유닛, 구간 용량이 부족한 구간은 건너뛴다.
 * - 재정렬(reposition)이 만드는 z와 동일하게 `< Z_INDEX_MAX_LAYOUT` 상한을 쓴다.
 *
 * 호출부는 결과를 **문서 1회 커밋 + `zOrderChange` 1회**로 반영한다.
 *
 * @param data - 커밋된 DocumentData (호출부가 읽은 것)
 * @param parentId - 단일 컨테이너 id (선택). 생략 시 전체 페이지·중첩 컨테이너
 * @returns 변경이 있으면 `{ next, changes }`, 없거나 부모 미발견이면 null
 * @throws 없음 — 잘못된 입력은 null 반환으로 처리한다
 * @example
 * ```ts
 * const built = buildNormalizeZOrderDocument(doc);
 * if (!built) return false;              // 이미 조밀하거나 대상 없음
 * host.data = built.next;                // 문서 1회 커밋
 * dispatchZOrderChange({ order: 'normalize', changes: built.changes });
 * ```
 */
export const buildNormalizeZOrderDocument = (
  data: DocumentData,
  parentId?: string,
): NormalizeZOrderResult | null => {
  const sourcePages = data.pages ?? [];
  if (sourcePages.length === 0) return null;
  const sourceEntries = indexFrames(sourcePages);
  const lockupMembers = collectLockupMembers(data, sourceEntries);
  const containerIds = collectNormalizeContainerIds(sourcePages, sourceEntries, parentId);
  if (containerIds === null) return null;

  const pages = clonePages(sourcePages);
  const entries = indexFrames(pages);
  const changes: ZOrderChangeGroup[] = [];

  for (const containerId of containerIds) {
    const parent = resolveRepositionParent(pages, entries, containerId);
    if (!parent) continue;
    const frameChanges = normalizeParentChildren(parent.children, lockupMembers);
    if (frameChanges.length === 0) continue;
    const zBefore: Record<string, number> = Object.create(null);
    const zAfter: Record<string, number> = Object.create(null);
    const memberIds: string[] = [];
    for (const change of frameChanges) {
      if (isPrototypePollutionKey(change.frameId)) continue;
      memberIds.push(change.frameId);
      zBefore[change.frameId] = change.before;
      zAfter[change.frameId] = change.after;
    }
    changes.push({
      parentId: containerId,
      memberIds,
      involvedPageNumbers: [],
      zBefore,
      zAfter,
    });
  }

  if (changes.length === 0) return null;
  return { next: { ...data, pages }, changes };
};
