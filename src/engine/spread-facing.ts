import type { DocumentData, MasterPageData, PageData } from "../types";
import {
  collectDescendantMasterIds,
  pickMasterSlotPage,
  resolvePageSlotPosMap,
} from "./master-resolver";
import { resolvePageEffectiveNumbers } from "./page-order";
import { pageSpreadRowOf } from "./cross-page-geometry";
import { isPositiveFiniteNumber } from "./color-resolver";
import { safeDeleteOwnProp } from "./spot-color/safe-record";

/** 면의 제본선 기준 방향. 'single'은 단면(좌/우), 'left'는 왼면(Verso), 'right'는 오른면(Recto). */
export type FacingSide = "single" | "left" | "right";

/** UI 편집 모드: 단면은 물리 좌/우, 2면 이상 펼침은 논리 안쪽/바깥쪽. */
export type EdgeMode = "physical" | "facing";

/** 물리 좌/우 기하 입력/표현을 위한 최소 여백·도련 쌍. */
export type EdgeMarginsAndBleed = {
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
  bleedTop: number;
  bleedRight: number;
  bleedBottom: number;
  bleedLeft: number;
};

/** 용지 크기와 물리/논리 여백·도련을 포함하는 페이지 규격 사양. */
export type PageSpecGeometry = EdgeMarginsAndBleed & {
  width: number;
  height: number;
};

/**
 * 부분 기하 사양의 좌/우 여백·도련을 지정된 면 방향(`side`)에 맞게 대칭 변환한다.
 */
export const mirrorGeometryForFacingSide = <T extends Partial<EdgeMarginsAndBleed>>(
  geom: T,
  side: FacingSide,
): T => {
  if (side !== "left") return geom;
  const hasHorizontalMargin = geom.paddingLeft !== undefined || geom.paddingRight !== undefined;
  const hasHorizontalBleed = geom.bleedLeft !== undefined || geom.bleedRight !== undefined;
  if (!hasHorizontalMargin && !hasHorizontalBleed) return geom;

  const next: Record<string, unknown> = { ...geom };
  if (hasHorizontalMargin) {
    if (geom.paddingRight !== undefined) next.paddingLeft = geom.paddingRight;
    else delete next.paddingLeft;
    if (geom.paddingLeft !== undefined) next.paddingRight = geom.paddingLeft;
    else delete next.paddingRight;
  }
  if (hasHorizontalBleed) {
    if (geom.bleedRight !== undefined && isPositiveFiniteNumber(geom.bleedRight)) next.bleedLeft = geom.bleedRight;
    else delete next.bleedLeft;
    if (geom.bleedLeft !== undefined && isPositiveFiniteNumber(geom.bleedLeft)) next.bleedRight = geom.bleedLeft;
    else delete next.bleedRight;
  }
  return next as T;
};

/** 논리(안쪽/바깥쪽 또는 좌/우) 여백·도련 표현. */
export type LogicalMarginsAndBleed = {
  top: number;
  bottom: number;
  /** facing 모드: 안쪽 여백 / physical 모드: 좌측 여백 */
  insideOrLeft: number;
  /** facing 모드: 바깥쪽 여백 / physical 모드: 우측 여백 */
  outsideOrRight: number;
  bleedTop: number;
  bleedBottom: number;
  /** facing 모드: 안쪽 도련 / physical 모드: 좌측 도련 */
  bleedInsideOrLeft: number;
  /** facing 모드: 바깥쪽 도련 / physical 모드: 우측 도련 */
  bleedOutsideOrRight: number;
};

/**
 * 문서 펼침 면 수(`spreadPages`)에 따라 UI 편집 모드를 반환한다.
 * - `spreadPages >= 2`: `'facing'` (안쪽/바깥쪽)
 * - 그 외(1면 등): `'physical'` (좌측/우측)
 */
export const resolveEdgeMode = (spreadPages: number | undefined): EdgeMode =>
  (spreadPages ?? 1) >= 2 ? "facing" : "physical";

/**
 * 스프레드 내 슬롯 위치(`slotPos`, 0-based)의 제본선 기준 면 방향을 판정한다.
 * - `spread <= 1`: `'single'`
 * - `spread === 2`: `0 → 'left'`, `1 → 'right'`
 * - `spread >= 3`: `slotPos < Math.floor(spread / 2)`이면 `'left'`, 아니면 `'right'`
 */
export const resolveFacingSide = (
  spreadPages: number | undefined,
  slotPos: number,
): FacingSide => {
  const spread = Math.max(1, Math.floor(spreadPages ?? 1));
  if (spread <= 1) return "single";
  if (spread === 2) return slotPos === 0 ? "left" : "right";
  const spineIndex = Math.floor(spread / 2);
  return slotPos < spineIndex ? "left" : "right";
};

/**
 * 물리 여백·도련을 지정된 면 방향(`side`) 기준의 논리 여백·도련으로 변환한다.
 */
export const toLogicalMarginsAndBleed = (
  page: Partial<EdgeMarginsAndBleed>,
  side: FacingSide,
): LogicalMarginsAndBleed => {
  const pL = page.paddingLeft ?? 0;
  const pR = page.paddingRight ?? 0;
  const bL = page.bleedLeft ?? 0;
  const bR = page.bleedRight ?? 0;
  const isLeft = side === "left";

  return {
    top: page.paddingTop ?? 0,
    bottom: page.paddingBottom ?? 0,
    insideOrLeft: isLeft ? pR : pL,
    outsideOrRight: isLeft ? pL : pR,
    bleedTop: page.bleedTop ?? 0,
    bleedBottom: page.bleedBottom ?? 0,
    bleedInsideOrLeft: isLeft ? bR : bL,
    bleedOutsideOrRight: isLeft ? bL : bR,
  };
};

/**
 * 논리 여백·도련을 지정된 면 방향(`side`)의 물리 좌/우 여백·도련으로 변환한다.
 */
export const toPhysicalMarginsAndBleed = (
  logical: LogicalMarginsAndBleed,
  side: FacingSide,
): EdgeMarginsAndBleed => {
  const isLeft = side === "left";
  return {
    paddingTop: logical.top,
    paddingBottom: logical.bottom,
    paddingLeft: isLeft ? logical.outsideOrRight : logical.insideOrLeft,
    paddingRight: isLeft ? logical.insideOrLeft : logical.outsideOrRight,
    bleedTop: logical.bleedTop,
    bleedBottom: logical.bleedBottom,
    bleedLeft: isLeft ? logical.bleedOutsideOrRight : logical.bleedInsideOrLeft,
    bleedRight: isLeft ? logical.bleedInsideOrLeft : logical.bleedOutsideOrRight,
  };
};

/**
 * 단면/오른면 기준(canonical `left=inside, right=outside`)의 기본 여백·도련을
 * 지정된 면 방향(`side`)의 물리 좌/우 값으로 변환한다.
 */
export const resolveDefaultSlotMargins = (
  defaults: Partial<EdgeMarginsAndBleed>,
  side: FacingSide,
): EdgeMarginsAndBleed =>
  toPhysicalMarginsAndBleed(toLogicalMarginsAndBleed(defaults, "single"), side);

/**
 * 페이지의 좌/우 여백 및 도련을 `fromSide`에서 `toSide`로 대칭 변환한다.
 * - `'single' ↔ 'right'`는 물리 좌/우 슬롯이 동일하므로 참조를 그대로 반환한다.
 * - `bleedLeft`/`bleedRight`는 `omit-when-zero` 규칙을 준수한다.
 */
export const applyFacingSideConversion = (
  page: PageData,
  fromSide: FacingSide,
  toSide: FacingSide,
): PageData => {
  if (fromSide === toSide) return page;
  if ((fromSide === "left") === (toSide === "left")) return page;
  return mirrorGeometryForFacingSide(page, "left");
};

/**
 * 대상 슬롯 위치와 문서 펼침 수에 맞게 마스터 슬롯의 여백·도련을 해석해 반환한다.
 */
export const resolveMasterSlotMarginsForTarget = (
  master: MasterPageData,
  targetSlotPos: number,
  targetSpreadPages: number,
): PageData | undefined => {
  const slotPage = pickMasterSlotPage(master, targetSlotPos);
  if (!slotPage) return undefined;

  if (master.pages.length >= 2) {
    if (targetSpreadPages <= 1) {
      const clampedPos = Math.min(
        Math.max(0, Math.floor(targetSlotPos)),
        master.pages.length - 1,
      );
      const slotSide = resolveFacingSide(master.pages.length, clampedPos);
      return applyFacingSideConversion(slotPage, slotSide, "single");
    }
    return slotPage;
  }

  const toSide = resolveFacingSide(targetSpreadPages, targetSlotPos);
  return applyFacingSideConversion(slotPage, "single", toSide);
};

/**
 * 페이지 삽입 위치.
 *
 * `@publix/layout-editor` `insertPages`의 위치 리터럴(D-05)과 짝을 이루는
 * 단일 의미 집합이며, 삽입 착지 슬롯 예측의 위치 해석은 본 파일이 소유한다.
 * 리터럴 집합은 `@publix/dto` `PAGE_ADD_POSITIONS`와 구조적으로 동일하게 유지해야 한다.
 */
export type PageInsertPosition = "after-active" | "before-active" | "start" | "end";

/**
 * 새 페이지 삽입 시 착지할 예상 유효 면 번호, 슬롯 위치, 면 방향을 계산한다.
 *
 * `insertPages`(layout-editor)의 삽입 규칙과 동일한 정렬·번호 해석을 따른다.
 * `position`은 auto 삽입의 착지 인덱스를 결정하며, explicit(`requestedPageNumber`)
 * 지정 시 무시된다(번호 정렬 삽입이 위치를 결정).
 *
 * 앵커 폴백(D-05): `'after-active'`는 앵커가 null·무효면 끝, `'before-active'`는
 * null·무효면 처음. `'start'`는 0, `'end'`는 끝.
 *
 * @param params - 예측 입력
 * @param params.pages - 현재 페이지 배열
 * @param params.spreadPages - 문서 펼침 수
 * @param params.activePageId - 활성 면 id(null 허용)
 * @param params.requestedPageNumber - explicit 면번호(미지정 시 auto)
 * @param params.position - 삽입 위치(기본 `'after-active'`, explicit 지정 시 무시)
 * @returns 착지 예상 `{ effectivePageNumber, slotPos, facingSide }`
 * @throws 없음
 *
 * @example
 * // 활성 면(p2) 앞에 삽입하면 착지 인덱스가 p2의 자리(1)가 되어 2번 면(왼면)에 착지한다
 * resolveInsertedPageSlotPos({
 *   pages: [p1, p2], spreadPages: 2, activePageId: "p2", position: "before-active",
 * });
 * // → { effectivePageNumber: 2, slotPos: 0, facingSide: "left" }
 */
export const resolveInsertedPageSlotPos = (params: {
  pages: ReadonlyArray<PageData>;
  spreadPages: number;
  activePageId: string | null;
  requestedPageNumber?: number;
  position?: PageInsertPosition;
}): { effectivePageNumber: number; slotPos: number; facingSide: FacingSide } => {
  const { pages, spreadPages, activePageId, requestedPageNumber, position = "after-active" } = params;
  const spread = Number.isFinite(spreadPages) ? Math.max(1, Math.floor(spreadPages)) : 1;
  const items: Array<{ id: string; pageNumber?: number }> = pages.map((p, idx) => ({
    id: p.id ?? `__existing_${idx}`,
    ...(p.pageNumber !== undefined && { pageNumber: p.pageNumber }),
  }));

  const placeholder: { id: string; pageNumber?: number } = {
    id: "__inserted_preview__",
    ...(requestedPageNumber !== undefined && {
      pageNumber: Math.max(1, Math.floor(requestedPageNumber)),
    }),
  };

  let insertAt = items.length;
  if (placeholder.pageNumber === undefined) {
    const activeIdx =
      activePageId !== null ? items.findIndex((p) => p.id === activePageId) : -1;
    if (position === "start") {
      insertAt = 0;
    } else if (position === "end") {
      insertAt = items.length;
    } else if (position === "before-active") {
      // 앵커가 null·무효면 처음에 삽입(D-05 폴백).
      insertAt = activeIdx !== -1 ? activeIdx : 0;
    } else {
      // after-active(기본): 앵커 뒤, 앵커가 없으면 끝(기존 폴백 보존).
      insertAt = activeIdx !== -1 ? activeIdx + 1 : items.length;
    }
  } else {
    // explicit: 번호 비감소 위치에 착지(기존 계약) — `position`은 무시된다.
    const effective = resolvePageEffectiveNumbers(items);
    for (let i = 0; i < items.length; i++) {
      if ((effective[i] ?? 0) < placeholder.pageNumber) {
        insertAt = i + 1;
      } else {
        break;
      }
    }
  }

  const nextItems = [...items];
  nextItems.splice(insertAt, 0, placeholder);
  const nextEffective = resolvePageEffectiveNumbers(nextItems);
  const effectivePageNumber = nextEffective[insertAt] ?? 1;

  const slotPos = pageSpreadRowOf(effectivePageNumber, spread).pos;
  const facingSide = resolveFacingSide(spread, slotPos);

  return { effectivePageNumber, slotPos, facingSide };
};

export const applyMarginsAndBleedFromSlot = (page: PageData, slot: PageData): PageData => {
  let changed = false;
  const next: PageData = { ...page };

  const syncOptField = (
    key: "paddingTop" | "paddingRight" | "paddingBottom" | "paddingLeft",
    value: number | undefined,
  ): void => {
    if (value !== undefined) {
      if (next[key] !== value) {
        next[key] = value;
        changed = true;
      }
    } else if (key in next && next[key] !== undefined) {
      safeDeleteOwnProp(next, key);
      changed = true;
    }
  };

  const syncBleedField = (
    key: "bleedTop" | "bleedRight" | "bleedBottom" | "bleedLeft",
    value: number | undefined,
  ): void => {
    if (value !== undefined && value > 0) {
      if (next[key] !== value) {
        next[key] = value;
        changed = true;
      }
    } else if (next[key] !== undefined) {
      safeDeleteOwnProp(next, key);
      changed = true;
    }
  };

  syncOptField("paddingTop", slot.paddingTop);
  syncOptField("paddingRight", slot.paddingRight);
  syncOptField("paddingBottom", slot.paddingBottom);
  syncOptField("paddingLeft", slot.paddingLeft);
  syncBleedField("bleedTop", slot.bleedTop);
  syncBleedField("bleedRight", slot.bleedRight);
  syncBleedField("bleedBottom", slot.bleedBottom);
  syncBleedField("bleedLeft", slot.bleedLeft);

  return changed ? next : page;
};

/**
 * 문서 구조 변경(페이지 추가/삭제/재정렬/면번호) 또는 문서 설정 변경(`spreadPages`/`slotMode`) 후
 * 모든 페이지의 여백·도련을 인디자인 표준 대칭 규칙에 맞게 동기화한다.
 */
export const syncDocumentSpreadMargins = (
  prevDoc: DocumentData,
  nextDoc: DocumentData,
  options?: {
    syncDocumentToggleToPages?: boolean;
    forceMasterIds?: ReadonlySet<string>;
    skipPageIds?: ReadonlySet<string>;
  },
): DocumentData => {
  const nextPages = nextDoc.pages ?? [];
  if (nextPages.length === 0) return nextDoc;

  const prevSpread = Number.isFinite(prevDoc.spreadPages) ? Math.max(1, Math.floor(prevDoc.spreadPages as number)) : 1;
  const nextSpread = Number.isFinite(nextDoc.spreadPages) ? Math.max(1, Math.floor(nextDoc.spreadPages as number)) : 1;
  // 폐기된 pageStart 대신 슬롯 모드 전환을 레이아웃 변경으로 판정한다.
  const docLayoutChanged =
    prevSpread !== nextSpread || prevDoc.slotMode !== nextDoc.slotMode;
  const syncDocumentToggle = options?.syncDocumentToggleToPages !== false;

  const prevSlotMap = resolvePageSlotPosMap(prevDoc);
  const nextSlotMap = resolvePageSlotPosMap(nextDoc);
  const prevPageById = new Map<string, PageData>();
  for (const p of prevDoc.pages ?? []) {
    if (p.id) prevPageById.set(p.id, p);
  }

  const masters = nextDoc.masters ?? [];
  const masterById = new Map<string, MasterPageData>();
  for (const m of masters) {
    masterById.set(m.id, m);
  }

  let anyPageChanged = false;
  const syncedPages = nextPages.map((page) => {
    if (page.id && options?.skipPageIds?.has(page.id)) {
      return page;
    }
    const prevPage = page.id ? prevPageById.get(page.id) : undefined;
    const nextPos = page.id ? (nextSlotMap.get(page.id) ?? 0) : 0;
    const nextSide = resolveFacingSide(nextSpread, nextPos);
    const prevPos = page.id && prevPage ? (prevSlotMap.get(page.id) ?? nextPos) : nextPos;
    const prevSide = prevPage ? resolveFacingSide(prevSpread, prevPos) : nextSide;

    const master = page.masterId ? masterById.get(page.masterId) : undefined;
    if (master && page.marginOverridden !== true) {
      const forcedMaster = page.masterId ? options?.forceMasterIds?.has(page.masterId) === true : false;
      const shouldSyncMaster =
        !prevPage ||
        forcedMaster ||
        prevSide !== nextSide ||
        prevPos !== nextPos ||
        (docLayoutChanged && syncDocumentToggle);
      if (shouldSyncMaster) {
        const matchedSlot = resolveMasterSlotMarginsForTarget(master, nextPos, nextSpread);
        if (matchedSlot) {
          const updated = applyMarginsAndBleedFromSlot(page, matchedSlot);
          if (updated !== page) anyPageChanged = true;
          return updated;
        }
      }
      return page;
    }

    if (prevSide !== nextSide) {
      const converted = applyFacingSideConversion(page, prevSide, nextSide);
      if (converted !== page) anyPageChanged = true;
      return converted;
    }

    return page;
  });

  if (!anyPageChanged) return nextDoc;

  return {
    ...nextDoc,
    pages: syncedPages,
  };
};

const applyPageSpecGeometry = (
  page: PageData,
  spec: PageSpecGeometry,
  side: FacingSide,
  edgeMode: EdgeMode,
  markOverridden: boolean,
): PageData => {
  const phys =
    edgeMode === "facing"
      ? toPhysicalMarginsAndBleed(
          {
            top: spec.paddingTop,
            bottom: spec.paddingBottom,
            insideOrLeft: spec.paddingLeft,
            outsideOrRight: spec.paddingRight,
            bleedTop: spec.bleedTop,
            bleedBottom: spec.bleedBottom,
            bleedInsideOrLeft: spec.bleedLeft,
            bleedOutsideOrRight: spec.bleedRight,
          },
          side,
        )
      : spec;
  const base: PageData =
    page.width === spec.width && page.height === spec.height
      ? page
      : { ...page, width: spec.width, height: spec.height };
  const updated = applyMarginsAndBleedFromSlot(base, { ...base, ...phys });
  if (markOverridden && updated.masterId !== undefined && updated.marginOverridden !== true) {
    return { ...updated, marginOverridden: true };
  }
  return updated;
};

/**
 * 선택된 일반 페이지들에 페이지 규격(`spec`)을 각 면의 `facingSide`에 맞춰 대칭 적용한다.
 * 마스터에 연결된 페이지는 `marginOverridden: true`로 표시한다.
 */
export const applyPageSpecToPages = (
  doc: DocumentData,
  pageIds: ReadonlyArray<string>,
  spec: PageSpecGeometry,
  edgeMode: EdgeMode,
): PageData[] => {
  const spreadPages = doc.spreadPages ?? 1;
  const slotPosMap = resolvePageSlotPosMap(doc);
  const targetSet = new Set(pageIds);
  return (doc.pages ?? []).map((page) => {
    if (page.id === undefined || !targetSet.has(page.id)) return page;
    const side = resolveFacingSide(spreadPages, slotPosMap.get(page.id) ?? 0);
    return applyPageSpecGeometry(page, spec, side, edgeMode, true);
  });
};

/**
 * 마스터 슬롯에 페이지 규격(`spec`)을 적용하고, 미오버라이드 연결 페이지를 엔진으로 동기화한다.
 */
export const applyPageSpecToMaster = (
  doc: DocumentData,
  params: {
    masterId: string;
    slotIndex?: number;
    applyToAll?: boolean;
    spec: PageSpecGeometry;
    edgeMode: EdgeMode;
  },
): DocumentData => {
  const { masterId, slotIndex, applyToAll, spec, edgeMode } = params;
  const applyAllSlots = applyToAll === true || slotIndex === undefined;
  const nextMasters = (doc.masters ?? []).map((m) =>
    m.id === masterId
      ? {
          ...m,
          pages: m.pages.map((slot, idx) => {
            if (!applyAllSlots && idx !== slotIndex) return slot;
            const slotSide = m.pages.length >= 2 ? resolveFacingSide(m.pages.length, idx) : "single";
            return applyPageSpecGeometry(slot, spec, slotSide, edgeMode, false);
          }),
        }
      : m,
  );

  const nextDoc: DocumentData = {
    ...doc,
    masters: nextMasters,
  };
  const affectedMasterIds = collectDescendantMasterIds(nextMasters, masterId);
  return syncDocumentSpreadMargins(doc, nextDoc, { forceMasterIds: affectedMasterIds });
};

/** 규격 다이얼로그 열기용 초기 기하 및 대칭 컨텍스트. */
export type PageSpecTargetContext = {
  edgeMode: EdgeMode;
  previewFacingSide: FacingSide;
  initialGeometry: PageSpecGeometry;
  targetPage: PageData;
};

const toPageSpecInitialGeometry = (
  slot: PageData,
  logical: LogicalMarginsAndBleed | null,
): PageSpecGeometry =>
  logical
    ? {
        width: slot.width,
        height: slot.height,
        paddingTop: logical.top,
        paddingRight: logical.outsideOrRight,
        paddingBottom: logical.bottom,
        paddingLeft: logical.insideOrLeft,
        bleedTop: logical.bleedTop,
        bleedRight: logical.bleedOutsideOrRight,
        bleedBottom: logical.bleedBottom,
        bleedLeft: logical.bleedInsideOrLeft,
      }
    : {
        width: slot.width,
        height: slot.height,
        paddingTop: slot.paddingTop ?? 0,
        paddingRight: slot.paddingRight ?? 0,
        paddingBottom: slot.paddingBottom ?? 0,
        paddingLeft: slot.paddingLeft ?? 0,
        bleedTop: slot.bleedTop ?? 0,
        bleedRight: slot.bleedRight ?? 0,
        bleedBottom: slot.bleedBottom ?? 0,
        bleedLeft: slot.bleedLeft ?? 0,
      };

/**
 * 일반 페이지 선택 대상의 규격 다이얼로그 초기 컨텍스트(`edgeMode`, `previewFacingSide`, `initialGeometry`)를 해석한다.
 */
export const resolvePageSpecTargetContext = (
  doc: DocumentData,
  pageIds: ReadonlyArray<string>,
): PageSpecTargetContext | null => {
  const pages = doc.pages ?? [];
  const targetSet = new Set(pageIds);
  const targetPages = pages.filter((p) => p.id !== undefined && targetSet.has(p.id));
  const first = targetPages[0];
  if (!first) return null;

  const spreadPages = doc.spreadPages ?? 1;
  const edgeMode = resolveEdgeMode(spreadPages);
  const slotPosMap = resolvePageSlotPosMap(doc);
  const firstSide = resolveFacingSide(spreadPages, first.id ? (slotPosMap.get(first.id) ?? 0) : 0);
  const allSameSide = targetPages.every(
    (p) => resolveFacingSide(spreadPages, p.id ? (slotPosMap.get(p.id) ?? 0) : 0) === firstSide,
  );
  const previewFacingSide: FacingSide =
    edgeMode === "facing" ? (allSameSide ? firstSide : "single") : "single";
  const initialLogical = edgeMode === "facing" ? toLogicalMarginsAndBleed(first, firstSide) : null;

  return {
    edgeMode,
    previewFacingSide,
    initialGeometry: toPageSpecInitialGeometry(first, initialLogical),
    targetPage: first,
  };
};

/**
 * 마스터 슬롯 편집 대상의 규격 다이얼로그 초기 컨텍스트(`edgeMode`, `previewFacingSide`, `initialGeometry`)를 해석한다.
 */
export const resolveMasterSpecTargetContext = (
  doc: DocumentData,
  masterId: string,
  slotIndex?: number,
): (PageSpecTargetContext & { master: MasterPageData; resolvedSlotIndex: number }) | null => {
  const master = (doc.masters ?? []).find((m) => m.id === masterId);
  if (!master) return null;
  const resolvedIdx = slotIndex !== undefined && master.pages[slotIndex] !== undefined ? slotIndex : 0;
  const slot = master.pages[resolvedIdx] ?? master.pages[0];
  if (!slot) return null;

  const spreadPages = doc.spreadPages ?? 1;
  const edgeMode: EdgeMode = master.pages.length >= 2 || spreadPages >= 2 ? "facing" : "physical";
  const isMultiSlot = master.pages.length > 1;
  const slotSide: FacingSide = isMultiSlot
    ? resolveFacingSide(master.pages.length, resolvedIdx)
    : edgeMode === "facing"
      ? "right"
      : "single";
  const logical = edgeMode === "facing" ? toLogicalMarginsAndBleed(slot, isMultiSlot ? slotSide : "single") : null;
  const previewFacingSide: FacingSide =
    slotIndex === undefined && isMultiSlot ? "single" : slotSide;

  return {
    master,
    resolvedSlotIndex: resolvedIdx,
    edgeMode,
    previewFacingSide,
    initialGeometry: toPageSpecInitialGeometry(slot, logical),
    targetPage: slot,
  };
};
