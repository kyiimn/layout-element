/**
 * 걸침(면 걸침) descriptor 전환의 데이터 변환 (엔진 계층).
 *
 * 속성 UI의 걸침 필드(`crossPageCount`/`crossPageDestWidth`/`crossPageDestWidthMm`)
 * 변경을 `DocumentData` 수준에서 조립한다. 기존 호스트(`applyCrossPagePatch`)의
 * descriptor 조립 규칙을 엔진으로 소유화하며, DOM을 참조하지 않는다.
 *
 * @file src/engine/cross-page-transition.ts
 */

import type { DocumentData, FrameData, PageData } from "@/types";
import { isFrameData, readFrameId } from "@/types/layout/lockup-data";

/** 걸침 전환 입력 — 속성 UI에서 넘어온 걸침 필드만. */
export type SpanTransitionInput = {
  crossPageCount?: number;
  crossPageDestWidth?: number;
  crossPageDestWidthMm?: number;
};

/** 걸침 전환 결과. */
export type SpanTransitionOutput = {
  document: DocumentData;
  /** 걸침 생성/확장(destCount 증가)된 프레임 id — `normalizeSpanZ` 대상. */
  expandedIds: string[];
  /** 걸침 축소/해제(destCount 감소)된 프레임 id. */
  collapsedIds: string[];
  /** 실제 데이터 변경 여부. */
  changed: boolean;
};

/**
 * 페이지의 컬럼 수를 읽는다 (number 또는 명시 너비 배열).
 *
 * @param page - 페이지 데이터
 * @returns 컬럼 수
 * @throws 없음
 */
const columnCountOf = (page: PageData): number =>
  Array.isArray(page.columns) ? page.columns.length : page.columns;

/**
 * 두 걸침 descriptor가 동일한지 판정한다.
 *
 * @param a - 이전 descriptor
 * @param b - 이후 descriptor
 * @returns 동일하면 true
 * @throws 없음
 */
const descriptorEqual = (
  a: FrameData['crossPage'],
  b: FrameData['crossPage'],
): boolean => {
  if (a === undefined || b === undefined) return a === b;
  return a.destCount === b.destCount
    && a.destWidth === b.destWidth
    && a.destWidthMm === b.destWidthMm;
};

/**
 * 프레임 하나의 걸침 descriptor를 전환한다.
 *
 * @param data - 현재 프레임 데이터
 * @param columnCount - 소유 면 컬럼 수 (static 전환 시 전폭 계산용)
 * @param partial - 걸침 전환 입력
 * @param positionChanged - 같은 배치에서 position이 변경되었는지 (폭 필드 보존)
 * @returns 전환된 프레임 (변경 없으면 원본 참조)
 * @throws 없음
 */
const transitionFrame = (
  data: FrameData,
  columnCount: number,
  partial: SpanTransitionInput,
  positionChanged: boolean,
): FrameData => {
  const currentCount = data.crossPage?.destCount ?? 0;
  const count = partial.crossPageCount !== undefined
    ? (Number.isFinite(partial.crossPageCount) ? Math.max(0, Math.floor(partial.crossPageCount)) : 0)
    : currentCount;

  if (count <= 0) {
    if (data.crossPage === undefined) return data;
    const { crossPage: _removed, ...rest } = data;
    return rest;
  }

  const position = data.position ?? 'static';
  let next: FrameData;
  if (position === 'absolute') {
    const destWidthMm = Math.max(1, positionChanged
      ? (data.crossPage?.destWidthMm ?? 1)
      : (partial.crossPageDestWidthMm ?? data.crossPage?.destWidthMm ?? 1));
    next = { ...data, crossPage: { direction: 'next', destCount: count, destWidthMm } };
  } else {
    const width = Math.max(1, columnCount - data.left);
    const destWidth = Math.max(1, Math.floor(positionChanged
      ? (data.crossPage?.destWidth ?? 1)
      : (partial.crossPageDestWidth ?? data.crossPage?.destWidth ?? 1)));
    next = { ...data, width, crossPage: { direction: 'next', destCount: count, destWidth } };
  }

  if (descriptorEqual(data.crossPage, next.crossPage) && next.width === data.width) return data;
  return next;
};

/**
 * 문서에서 대상 프레임들의 걸침 descriptor를 전환한 새 문서를 조립한다.
 *
 * 대상은 면 직속(페이지 자식) 프레임만 처리한다 — 중첩/셀 프레임의 descriptor는
 * 엔진이 소거(D5)하므로 대상에서 제외된다.
 *
 * @param doc - 현재 문서 데이터
 * @param frameIds - 대상 프레임 id
 * @param partial - 걸침 전환 입력
 * @param positionChanged - 같은 배치에서 position이 변경되었는지
 * @returns 전환 결과, 걸침 필드가 없으면 null
 * @throws 없음
 * @example
 * ```ts
 * const built = buildCrossPageTransitionDocument(doc, ['frame-a'], { crossPageCount: 1 }, false);
 * if (built?.changed) host.data = built.document;
 * ```
 */
export const buildCrossPageTransitionDocument = (
  doc: DocumentData,
  frameIds: readonly string[],
  partial: SpanTransitionInput,
  positionChanged: boolean,
): SpanTransitionOutput | null => {
  const wants = partial.crossPageCount !== undefined
    || partial.crossPageDestWidth !== undefined
    || partial.crossPageDestWidthMm !== undefined;
  if (!wants) return null;

  const targetSet = new Set(frameIds);
  const expandedIds: string[] = [];
  const collapsedIds: string[] = [];
  let changed = false;

  const sourcePages = doc.pages ?? [];
  const pages = sourcePages.map(page => {
    if (!Array.isArray(page.children)) return page;
    const columnCount = columnCountOf(page);
    let pageChanged = false;
    const children = page.children.map(child => {
      if (!isFrameData(child)) return child;
      const id = readFrameId(child);
      if (id === undefined || !targetSet.has(id)) return child;
      const before = child.crossPage?.destCount ?? 0;
      const next = transitionFrame(child, columnCount, partial, positionChanged);
      if (next === child) return child;
      pageChanged = true;
      const after = next.crossPage?.destCount ?? 0;
      if (after > before) expandedIds.push(id);
      else if (after < before) collapsedIds.push(id);
      return next;
    });
    if (pageChanged) {
      changed = true;
      return { ...page, children };
    }
    return page;
  });

  return {
    document: changed ? { ...doc, pages } : doc,
    expandedIds,
    collapsedIds,
    changed,
  };
};
