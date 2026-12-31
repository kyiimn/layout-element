/**
 * lockup 데이터 순회·정규화 헬퍼 (순수 데이터 계층).
 *
 * DOM/엔진 인스턴스를 참조하지 않는다. `normalizeDocumentData`와
 * `engine/lockup-engine.ts`가 같은 프레임 인덱스·재작성 규칙을 공유한다.
 *
 * @file src/types/layout/lockup-data.ts
 */

import type { FrameData, LockupData } from "./document.type";
import type { PageData } from "./page.type";
import type { FramePosition } from "./frame.type";

export type FrameLocation = {
  frame: FrameData;
  parentId: string | undefined;
  ancestorIds: readonly string[];
};

/**
 * 런타임 값이 일반 객체인지 판정한다.
 *
 * @param value - 판정 대상
 * @returns 일반 객체이면 true
 * @throws 없음
 */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * 런타임 값이 프레임 데이터인지 판정한다.
 *
 * @param value - 판정 대상
 * @returns `type === 'frame'`인 객체이면 true
 * @throws 없음
 */
export const isFrameData = (value: unknown): value is FrameData =>
  isRecord(value) && value.type === 'frame';

/**
 * 프레임의 유효 id를 반환한다 (빈 문자열은 미발급으로 간주).
 *
 * @param frame - 프레임 데이터
 * @returns 비어 있지 않은 id 또는 undefined
 * @throws 없음
 */
export const readFrameId = (frame: FrameData): string | undefined =>
  typeof frame.id === 'string' && frame.id.length > 0 ? frame.id : undefined;

/**
 * 페이지 트리를 순회해 모든 프레임의 직계 부모 id와 조상 체인을 수집한다.
 *
 * @param pages - 문서 페이지 배열
 * @returns 프레임 id → 위치 정보 맵 (중복 id는 첫 항목 우선)
 * @throws 없음
 */
export const collectFrameLocations = (pages: readonly PageData[]): Map<string, FrameLocation> => {
  const locations = new Map<string, FrameLocation>();
  if (!Array.isArray(pages)) return locations;
  const visit = (children: unknown, parentId: string | undefined, ancestorIds: readonly string[]): void => {
    if (!Array.isArray(children)) return;
    for (const candidate of children as unknown[]) {
      if (!isFrameData(candidate)) continue;
      const frameId = readFrameId(candidate);
      if (frameId !== undefined && !locations.has(frameId)) {
        locations.set(frameId, { frame: candidate, parentId, ancestorIds });
      }
      if (frameId !== undefined) visit(candidate.children, frameId, [...ancestorIds, frameId]);
    }
  };
  for (const page of pages) {
    if (!page || typeof page !== 'object') continue;
    const pageId = typeof page.id === 'string' && page.id.length > 0 ? page.id : undefined;
    visit(page.children, pageId, []);
  }
  return locations;
};

/**
 * 자식 배열에서 프레임 id만 순서대로 추출한다.
 *
 * @param children - 자식 데이터 (프레임 배열 또는 단일 콘텐츠)
 * @returns 프레임 id 배열 (배열이 아니면 빈 배열)
 * @throws 없음
 */
const listChildFrameIds = (children: unknown): string[] => {
  if (!Array.isArray(children)) return [];
  const ids: string[] = [];
  for (const child of children as unknown[]) {
    if (!isFrameData(child)) continue;
    const id = readFrameId(child);
    if (id !== undefined) ids.push(id);
  }
  return ids;
};

/**
 * 부모(페이지 또는 프레임)의 자식 프레임 순서를 반환한다.
 *
 * @param pages - 문서 페이지 배열
 * @param locations - 프레임 위치 맵
 * @param parentId - 부모 id
 * @returns 부모 자식 순서의 프레임 id 배열 또는 부모를 찾지 못하면 undefined
 * @throws 없음
 */
export const readParentChildOrder = (
  pages: readonly PageData[],
  locations: ReadonlyMap<string, FrameLocation>,
  parentId: string,
): string[] | undefined => {
  if (!Array.isArray(pages)) return undefined;
  for (const page of pages) {
    if (!page || typeof page !== 'object') continue;
    if (page.id === parentId) return listChildFrameIds(page.children);
  }
  const parent = locations.get(parentId);
  return parent ? listChildFrameIds(parent.frame.children) : undefined;
};

/**
 * 런타임 lockup 엔트리를 검증 가능한 최소 형태로 정규화한다.
 *
 * @param value - 원시 lockup 엔트리
 * @returns 정규화된 엔트리 또는 형식이 잘못되면 null
 * @throws 없음
 */
const readLockupEntry = (value: unknown): LockupData | null => {
  if (!isRecord(value)) return null;
  const uid = value.uid;
  const parentId = value.parentId;
  const memberIds = value.memberIds;
  if (typeof uid !== 'string' || uid.length === 0) return null;
  if (typeof parentId !== 'string' || parentId.length === 0) return null;
  if (!Array.isArray(memberIds)) return null;
  const ids: string[] = [];
  for (const memberId of memberIds as unknown[]) {
    if (typeof memberId !== 'string' || memberId.length === 0) return null;
    ids.push(memberId);
  }
  const unique = [...new Set(ids)];
  if (unique.length !== ids.length || unique.length < 2) return null;
  return {
    uid,
    parentId,
    memberIds: unique,
    ...(typeof value.label === 'string' ? { label: value.label } : {}),
  };
};

/**
 * lockup 엔트리가 데이터 불변식(§6.2)을 만족하는지 판정한다.
 *
 * @param entry - 정규화된 lockup 엔트리
 * @param locations - 프레임 위치 맵
 * @param parentChildOrder - 부모의 자식 프레임 id 순서
 * @returns 모든 멤버가 직계 자식이며 동일 position·비-ad/header·비-crossPage이면 true
 * @throws 없음
 */
const isValidLockupEntry = (
  entry: LockupData,
  locations: ReadonlyMap<string, FrameLocation>,
  parentChildOrder: readonly string[],
): boolean => {
  const orderSet = new Set(parentChildOrder);
  let position: FramePosition | undefined;
  for (const memberId of entry.memberIds) {
    const location = locations.get(memberId);
    if (!location || location.parentId !== entry.parentId || !orderSet.has(memberId)) return false;
    const frame = location.frame;
    const role = frame.role ?? 'none';
    if (role === 'ad' || role === 'header') return false;
    if (frame.crossPage !== undefined) return false;
    const memberPosition = frame.position ?? 'static';
    if (position === undefined) position = memberPosition;
    else if (position !== memberPosition) return false;
  }
  return true;
};

/**
 * lockup 레지스트리를 검증·치유한다 (drop + `lockupId` 정합 + `memberIds` 정렬).
 *
 * 로드/외부 데이터 경로이므로 절대 throw하지 않는다. 유효하지 않은 엔트리는
 * 버리고, 남은 엔트리 기준으로 프레임 `lockupId`를 강제 정합한다. 중첩 lockup과
 * 한 프레임의 중복 소속은 먼저 등록된 엔트리를 우선해 제거한다.
 *
 * @param rawLockups - 원시 lockup 배열 (형식 미검증)
 * @param pages - 문서 페이지 배열
 * @returns 유효 lockup 배열, 프레임 재작성 맵, 폐기 건수
 * @throws 없음 — 잘못된 입력은 폐기로 치유한다
 */
export const normalizeLockupRegistry = (
  rawLockups: unknown,
  pages: readonly PageData[],
): { lockups: LockupData[]; rewrittenFrames: Map<string, FrameData>; discarded: number } => {
  const locations = collectFrameLocations(pages);
  const candidates: LockupData[] = [];
  const seenUids = new Set<string>();
  let discarded = 0;

  if (Array.isArray(rawLockups)) {
    for (const rawEntry of rawLockups as unknown[]) {
      const entry = readLockupEntry(rawEntry);
      if (!entry || seenUids.has(entry.uid)) {
        discarded++;
        continue;
      }
      const order = readParentChildOrder(pages, locations, entry.parentId);
      if (!order || !isValidLockupEntry(entry, locations, order)) {
        discarded++;
        continue;
      }
      seenUids.add(entry.uid);
      const orderIndex = new Map(order.map((id, index) => [id, index]));
      candidates.push({
        ...entry,
        memberIds: entry.memberIds
          .slice()
          .sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0)),
      });
    }
  } else if (rawLockups !== undefined) {
    discarded++;
  }

  // 중첩 금지 — 멤버의 조상이 어떤 lockup 멤버이면 해당 엔트리를 제거한다.
  let working = candidates;
  for (;;) {
    const memberSet = new Set(working.flatMap(entry => entry.memberIds));
    const next = working.filter(entry => entry.memberIds.every(memberId => {
      const location = locations.get(memberId);
      return !location || location.ancestorIds.every(ancestorId => !memberSet.has(ancestorId));
    }));
    if (next.length === working.length) break;
    discarded += working.length - next.length;
    working = next;
  }

  // 한 프레임은 한 lockup에만 속한다 — 먼저 등록된 엔트리가 이긴다.
  const owners = new Map<string, string>();
  const accepted: LockupData[] = [];
  for (const entry of working) {
    if (entry.memberIds.some(memberId => owners.has(memberId))) {
      discarded++;
      continue;
    }
    for (const memberId of entry.memberIds) owners.set(memberId, entry.uid);
    accepted.push(entry);
  }

  const rewrittenFrames = new Map<string, FrameData>();
  for (const [frameId, location] of locations) {
    const ownerUid = owners.get(frameId);
    if (location.frame.lockupId === ownerUid) continue;
    const rest = { ...location.frame };
    delete rest.lockupId;
    rewrittenFrames.set(frameId, ownerUid ? { ...rest, lockupId: ownerUid } : rest);
  }

  return { lockups: accepted, rewrittenFrames, discarded };
};

/**
 * 프레임 서브트리에 재작성 맵을 적용한다 (변경된 경로만 새 객체 생성).
 *
 * @param frame - 대상 프레임
 * @param rewrittenFrames - 프레임 id → 재작성된 프레임 데이터
 * @returns 재작성 적용 프레임 (변경 없으면 원본 참조)
 * @throws 없음
 */
const mapDense = <T, R>(arr: readonly T[], fn: (value: T, index: number) => R): R[] => {
  const out = new Array<R>(arr.length);
  for (let i = 0; i < arr.length; i += 1) {
    out[i] = fn(arr[i] as T, i);
  }
  return out;
};

const rewriteFrameTree = (
  frame: FrameData,
  rewrittenFrames: ReadonlyMap<string, FrameData>,
): FrameData => {
  const frameId = readFrameId(frame);
  const base = (frameId !== undefined ? rewrittenFrames.get(frameId) : undefined) ?? frame;
  const children = base.children;
  if (!Array.isArray(children)) return base;
  let changed = base !== frame;
  const nextChildren = mapDense(children, child => {
    if (!isFrameData(child)) return child;
    const next = rewriteFrameTree(child, rewrittenFrames);
    if (next !== child) changed = true;
    return next;
  });
  return changed ? { ...base, children: nextChildren as FrameData[] } : frame;
};

/**
 * 페이지 배열에 프레임 재작성 맵을 적용한다 (변경 없으면 원본 배열 참조).
 *
 * @param pages - 문서 페이지 배열
 * @param rewrittenFrames - 프레임 id → 재작성된 프레임 데이터
 * @returns 재작성 적용 페이지 배열
 * @throws 없음
 */
export const rewritePages = (
  pages: readonly PageData[],
  rewrittenFrames: ReadonlyMap<string, FrameData>,
): PageData[] => {
  if (!Array.isArray(pages)) return [];
  if (rewrittenFrames.size === 0) return pages as PageData[];
  return mapDense(pages, page => {
    if (!page || typeof page !== 'object' || !Array.isArray(page.children)) return page;
    let changed = false;
    const children = mapDense(page.children, child => {
      if (!isFrameData(child)) return child;
      const next = rewriteFrameTree(child, rewrittenFrames);
      if (next !== child) changed = true;
      return next;
    });
    return changed ? { ...page, children: children as FrameData[] } : page;
  });
};

/**
 * 부모 컨테이너(페이지 또는 프레임)의 직계 자식을 `orderedIds` 순서로 재배열한다.
 *
 * 멤버가 아닌 자식은 원래 위치를 유지하고, 멤버 자식만 서로의 슬롯에서
 * `orderedIds`(z 오름차순) 순서로 교체된다. lockup 동안 멤버가 공유 z를 가지므로
 * 내부 스택킹이 DOM children 순서로 결정되는데, 이 순서를 생성 시점의 z 순서와
 * 일치시켜 멤버 간 상대 스택킹을 보존한다(ENGINE.md §15).
 *
 * @param pages - 문서 페이지 배열
 * @param parentId - 재배열할 부모 id (페이지 또는 프레임)
 * @param orderedIds - 멤버 프레임 id의 목표 순서 (z 오름차순)
 * @returns 재배열 적용 페이지 배열 (변경 없으면 원본 참조)
 * @throws 없음
 * @example
 * ```ts
 * // children [A, X, B] + orderedIds [B, A] → [B, X, A] (X는 위치 유지)
 * const next = reorderChildrenByOrder(pages, 'container-1', ['b', 'a']);
 * ```
 */
export const reorderChildrenByOrder = (
  pages: readonly PageData[],
  parentId: string,
  orderedIds: readonly string[],
): PageData[] => {
  if (!Array.isArray(pages)) return [];
  if (!Array.isArray(orderedIds)) return pages as PageData[];
  const orderMap = new Map(mapDense(orderedIds, (id, index) => [id, index] as const));

  const reorderArray = (children: unknown[]): unknown[] => {
    const members: FrameData[] = [];
    for (const child of children) {
      if (!isFrameData(child)) continue;
      const id = readFrameId(child);
      if (id !== undefined && orderMap.has(id)) members.push(child);
    }
    if (members.length === 0) return children;
    const sorted = [...members].sort(
      (a, b) => (orderMap.get(readFrameId(a)!) ?? 0) - (orderMap.get(readFrameId(b)!) ?? 0),
    );
    let cursor = 0;
    return mapDense(children, child => {
      if (!isFrameData(child)) return child;
      const id = readFrameId(child);
      if (id !== undefined && orderMap.has(id)) return sorted[cursor++]!;
      return child;
    });
  };

  const visitFrame = (frame: FrameData): FrameData => {
    if (frame.id === parentId) {
      const children = Array.isArray(frame.children) ? reorderArray(frame.children) : frame.children;
      return children !== frame.children ? { ...frame, children: children as FrameData[] } : frame;
    }
    if (!Array.isArray(frame.children)) return frame;
    let changed = false;
    const children = mapDense(frame.children, child => {
      if (!isFrameData(child)) return child;
      const next = visitFrame(child);
      if (next !== child) changed = true;
      return next;
    });
    return changed ? { ...frame, children: children as FrameData[] } : frame;
  };

  return mapDense(pages, page => {
    if (!page || typeof page !== 'object') return page;
    if (page.id === parentId) {
      const children = Array.isArray(page.children) ? reorderArray(page.children) : page.children;
      return children !== page.children ? { ...page, children: children as FrameData[] } : page;
    }
    if (!Array.isArray(page.children)) return page;
    let changed = false;
    const children = mapDense(page.children, child => {
      if (!isFrameData(child)) return child;
      const next = visitFrame(child);
      if (next !== child) changed = true;
      return next;
    });
    return changed ? { ...page, children } : page;
  });
};

/**
 * 프레임 서브트리에 lockup 멤버(또는 레지스트리 등록 멤버)가 있는지 판정한다.
 *
 * @param frame - 검사 대상 프레임
 * @param registered - 레지스트리에 등록된 멤버 id 집합
 * @returns 자손 중 lockup 멤버가 있으면 true
 * @throws 없음
 */
export const hasLockupDescendant = (frame: FrameData, registered: ReadonlySet<string>): boolean => {
  const children = frame.children;
  if (!Array.isArray(children)) return false;
  for (const child of children) {
    if (!isFrameData(child)) continue;
    const id = readFrameId(child);
    if (child.lockupId !== undefined || (id !== undefined && registered.has(id))) return true;
    if (hasLockupDescendant(child, registered)) return true;
  }
  return false;
};
