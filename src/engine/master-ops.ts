import { genUUID } from "@/utils/gen-uuid";
import { isPositiveFiniteNumber } from "./color-resolver";
import { safeDeepClonePlainValue } from "./spot-color";
import type {
  DocumentData,
  FrameData,
  ImageData,
  MasterPageData,
  PageData,
  ParagraphStyle,
  PrimaryFlowKind,
  StoryData,
  TextFrameData,
  TextStyle,
} from "../types";
import {
  collectDescendantMasterIds,
  collectEffectiveMasterFramesForSlot,
  pickMasterSlotPage,
  resolvePageSlotPos,
  resolvePageSlotPosMap,
} from "./master-resolver";
import {
  applyFacingSideConversion,
  applyMarginsAndBleedFromSlot,
  mirrorGeometryForFacingSide,
  resolveFacingSide,
  resolveMasterSlotMarginsForTarget,
  syncDocumentSpreadMargins,
} from "./spread-facing";

export type MasterGeometrySpec = Pick<
  PageData,
  | "width"
  | "height"
  | "paddingTop"
  | "paddingRight"
  | "paddingBottom"
  | "paddingLeft"
  | "bleedTop"
  | "bleedRight"
  | "bleedBottom"
  | "bleedLeft"
  | "columns"
  | "gap"
>;

export type CreateMasterPageSpec = {
  prefix: string;
  name: string;
  basedOnMasterId?: string;
  pageCount: number;
  styleName?: string;
  textStyle?: TextStyle;
  paragraphStyle?: ParagraphStyle;
} & MasterGeometrySpec;

export type UpdateMasterPagePatch = {
  prefix?: string;
  name?: string;
  basedOnMasterId?: string | null;
  pageCount?: number;
  geometry?: Partial<MasterGeometrySpec>;
  styleName?: string | null;
  textStyle?: TextStyle;
  paragraphStyle?: ParagraphStyle;
  syncConnectedPages?: boolean;
};

/**
 * 프레임 및 하위 트리에서 모든 ID(`id`)를 제거한다.
 */
const stripIdsDeep = (frame: FrameData): FrameData => {
  const cloned = (safeDeepClonePlainValue(frame, "skip") ?? { ...frame }) as FrameData;
  const { id: _id, ...rest } = cloned;
  if (Array.isArray(rest.children)) {
    return {
      ...rest,
      children: rest.children.map(stripIdsDeep),
    };
  }
  if (rest.children && typeof rest.children === "object") {
    const { id: _cid, ...childRest } = rest.children as unknown as Record<string, unknown>;
    if (childRest.type === "table" && Array.isArray(childRest.children)) {
      return {
        ...rest,
        children: {
          ...childRest,
          children: (childRest.children as unknown[]).map((row) => {
            if (!row || typeof row !== "object") return row;
            const { id: _rid, ...rowRest } = row as Record<string, unknown>;
            const rowChildren = rowRest.children;
            if (!Array.isArray(rowChildren)) return rowRest;
            return {
              ...rowRest,
              children: rowChildren.map((cell) => {
                if (!cell || typeof cell !== "object") return cell;
                const { id: _cellId, ...cellRest } = cell as Record<string, unknown>;
                const cellChildren = cellRest.children;
                return {
                  ...cellRest,
                  ...(Array.isArray(cellChildren) && {
                    children: (cellChildren as FrameData[]).map(stripIdsDeep),
                  }),
                };
              }),
            };
          }),
        } as unknown as FrameData["children"],
      };
    }
    return {
      ...rest,
      children: childRest as unknown as FrameData["children"],
    };
  }
  return rest;
};

const createEmptySlotPage = (
  doc: DocumentData,
  spec: MasterGeometrySpec & { styleName?: string; textStyle?: TextStyle; paragraphStyle?: ParagraphStyle },
): PageData => ({
  id: genUUID(),
  width: spec.width,
  height: spec.height,
  ...(spec.paddingTop !== undefined && { paddingTop: spec.paddingTop }),
  ...(spec.paddingRight !== undefined && { paddingRight: spec.paddingRight }),
  ...(spec.paddingBottom !== undefined && { paddingBottom: spec.paddingBottom }),
  ...(spec.paddingLeft !== undefined && { paddingLeft: spec.paddingLeft }),
  ...(spec.bleedTop !== undefined && isPositiveFiniteNumber(spec.bleedTop) && { bleedTop: spec.bleedTop }),
  ...(spec.bleedRight !== undefined && isPositiveFiniteNumber(spec.bleedRight) && { bleedRight: spec.bleedRight }),
  ...(spec.bleedBottom !== undefined && isPositiveFiniteNumber(spec.bleedBottom) && { bleedBottom: spec.bleedBottom }),
  ...(spec.bleedLeft !== undefined && isPositiveFiniteNumber(spec.bleedLeft) && { bleedLeft: spec.bleedLeft }),
  columns: spec.columns,
  gap: spec.gap,
  ...((spec.styleName ?? doc.styleName) !== undefined && { styleName: spec.styleName ?? doc.styleName }),
  paragraphStyle: spec.paragraphStyle ?? doc.paragraphStyle ?? {},
  textStyle: spec.textStyle ?? doc.textStyle ?? {},
  children: [],
});

const reIdFrameDeep = (
  frame: FrameData,
  idMap?: Map<string, string>,
  lockupIdMap?: Map<string, string>,
): FrameData => {
  const newId = genUUID();
  if (idMap && frame.id) {
    idMap.set(frame.id, newId);
  }
  const nextLockupId =
    frame.lockupId && lockupIdMap
      ? (lockupIdMap.get(frame.lockupId) ?? frame.lockupId)
      : frame.lockupId;
  const cloned = (safeDeepClonePlainValue(frame, "skip") ?? { ...frame }) as FrameData;
  cloned.id = newId;
  if (nextLockupId !== undefined) {
    cloned.lockupId = nextLockupId;
  }
  if (Array.isArray(frame.children)) {
    cloned.children = frame.children.map((child) => reIdFrameDeep(child, idMap, lockupIdMap));
  } else if (frame.children && typeof frame.children === "object") {
    const childObj = cloned.children as unknown as Record<string, unknown>;
    if (typeof childObj.id === "string") {
      const nextChildId = genUUID();
      idMap?.set(childObj.id, nextChildId);
      childObj.id = nextChildId;
    }
    if (childObj.type === "table" && Array.isArray(childObj.children)) {
      childObj.children = (childObj.children as unknown[]).map((row) => {
        if (!row || typeof row !== "object") return row;
        const rowRecord = row as Record<string, unknown>;
        if (typeof rowRecord.id === "string") {
          const nextRowId = genUUID();
          idMap?.set(rowRecord.id, nextRowId);
          rowRecord.id = nextRowId;
        }
        if (Array.isArray(rowRecord.children)) {
          rowRecord.children = (rowRecord.children as unknown[]).map((cell) => {
            if (!cell || typeof cell !== "object") return cell;
            const cellRecord = cell as Record<string, unknown>;
            if (typeof cellRecord.id === "string") {
              const nextCellId = genUUID();
              idMap?.set(cellRecord.id, nextCellId);
              cellRecord.id = nextCellId;
            }
            if (Array.isArray(cellRecord.children)) {
              cellRecord.children = (cellRecord.children as FrameData[]).map((child) =>
                reIdFrameDeep(child, idMap, lockupIdMap),
              );
            }
            return cellRecord;
          });
        }
        return rowRecord;
      });
    }
  }
  return cloned;
};

const wouldCreateMasterCycle = (
  masters: ReadonlyArray<MasterPageData>,
  targetId: string,
  candidateParentId: string,
): boolean => {
  if (targetId === candidateParentId) return true;
  const byId = new Map(masters.map((m) => [m.id, m]));
  const visited = new Set<string>([targetId]);
  let curr: string | undefined = candidateParentId;
  while (curr !== undefined) {
    if (visited.has(curr)) return true;
    visited.add(curr);
    curr = byId.get(curr)?.basedOnMasterId;
  }
  return false;
};

const applyGeometryToPage = (
  page: PageData,
  geom: Partial<MasterGeometrySpec>,
): { page: PageData; changed: boolean } => {
  const next: PageData = { ...page };
  let changed = false;

  const setField = <K extends keyof PageData>(key: K, value: PageData[K] | undefined): void => {
    if (value === undefined) return;
    if (next[key] !== value) {
      next[key] = value;
      changed = true;
    }
  };

  const setBleedField = (
    key: "bleedTop" | "bleedRight" | "bleedBottom" | "bleedLeft",
    value: number | undefined,
  ): void => {
    if (value === undefined) return;
    if (value > 0) {
      if (next[key] !== value) {
        next[key] = value;
        changed = true;
      }
    } else if (next[key] !== undefined) {
      delete next[key];
      changed = true;
    }
  };

  setField("width", geom.width);
  setField("height", geom.height);
  setField("columns", geom.columns);
  setField("gap", geom.gap);
  setField("paddingTop", geom.paddingTop);
  setField("paddingRight", geom.paddingRight);
  setField("paddingBottom", geom.paddingBottom);
  setField("paddingLeft", geom.paddingLeft);
  setBleedField("bleedTop", geom.bleedTop);
  setBleedField("bleedRight", geom.bleedRight);
  setBleedField("bleedBottom", geom.bleedBottom);
  setBleedField("bleedLeft", geom.bleedLeft);

  return { page: changed ? next : page, changed };
};

const applyMasterSlotGeometryToPage = (
  page: PageData,
  slotPage: PageData,
  marginSlot: PageData,
  syncMargins = true,
): { page: PageData; changed: boolean } =>
  applyGeometryToPage(page, {
    width: slotPage.width,
    height: slotPage.height,
    columns: slotPage.columns,
    gap: slotPage.gap,
    ...(syncMargins && {
      ...(marginSlot.paddingTop !== undefined && { paddingTop: marginSlot.paddingTop }),
      ...(marginSlot.paddingRight !== undefined && { paddingRight: marginSlot.paddingRight }),
      ...(marginSlot.paddingBottom !== undefined && { paddingBottom: marginSlot.paddingBottom }),
      ...(marginSlot.paddingLeft !== undefined && { paddingLeft: marginSlot.paddingLeft }),
      bleedTop: marginSlot.bleedTop ?? 0,
      bleedRight: marginSlot.bleedRight ?? 0,
      bleedBottom: marginSlot.bleedBottom ?? 0,
      bleedLeft: marginSlot.bleedLeft ?? 0,
    }),
  });

/**
 * 사용 중인 `prefix` 집합을 확인해 다음 기본 접두사(`'A'`~`'Z'`, 이후 `'A1'`, `'A2'`...)를 제안한다.
 */
export const suggestNextMasterPrefix = (
  masters: ReadonlyArray<MasterPageData>,
): string => {
  const used = new Set(masters.map((m) => m.prefix.trim().toUpperCase()));
  for (let code = 65; code <= 90; code++) {
    const ch = String.fromCharCode(code);
    if (!used.has(ch)) return ch;
  }
  let idx = 1;
  while (used.has(`A${idx}`)) idx++;
  return `A${idx}`;
};

/**
 * 새 마스터 페이지를 생성해 `doc.masters` 끝에 추가한다.
 */
export const createMasterPage = (
  doc: DocumentData,
  spec: CreateMasterPageSpec,
): { doc: DocumentData; createdMasterId: string } => {
  const createdMasterId = genUUID();
  const existingMasters = doc.masters ?? [];
  const validBasedOn =
    spec.basedOnMasterId && existingMasters.some((m) => m.id === spec.basedOnMasterId)
      ? spec.basedOnMasterId
      : undefined;

  const count = Math.max(1, Math.floor(spec.pageCount));
  const pages: PageData[] = Array.from({ length: count }, (_, idx) => {
    const slotSide = count >= 2 ? resolveFacingSide(count, idx) : "single";
    return createEmptySlotPage(doc, mirrorGeometryForFacingSide(spec, slotSide));
  });

  const newMaster: MasterPageData = {
    id: createdMasterId,
    prefix: spec.prefix.trim(),
    name: spec.name.trim(),
    ...(validBasedOn !== undefined && { basedOnMasterId: validBasedOn }),
    pages,
  };

  return {
    doc: {
      ...doc,
      masters: [...existingMasters, newMaster],
    },
    createdMasterId,
  };
};

/**
 * 기존 마스터 페이지의 메타·슬롯 기하를 갱신하고, `syncConnectedPages !== false`이면
 * 연결된 일반 페이지들의 기하 설정도 함께 동기화한다.
 */
export const updateMasterPage = (
  doc: DocumentData,
  masterId: string,
  patch: UpdateMasterPagePatch,
): DocumentData => {
  const masters = doc.masters ?? [];
  const targetIdx = masters.findIndex((m) => m.id === masterId);
  if (targetIdx < 0) return doc;

  const target = masters[targetIdx]!;
  let nextBasedOn = target.basedOnMasterId;
  if (patch.basedOnMasterId === null) {
    nextBasedOn = undefined;
  } else if (
    patch.basedOnMasterId !== undefined
    && !wouldCreateMasterCycle(masters, masterId, patch.basedOnMasterId)
    && masters.some((m) => m.id === patch.basedOnMasterId)
  ) {
    nextBasedOn = patch.basedOnMasterId;
  }

  const effectiveCount =
    patch.pageCount !== undefined ? Math.max(1, Math.floor(patch.pageCount)) : target.pages.length;
  let nextPages = target.pages.map((slot, idx) => {
    const slotSide = effectiveCount >= 2 ? resolveFacingSide(effectiveCount, idx) : "single";
    const slotGeom = patch.geometry ? mirrorGeometryForFacingSide(patch.geometry, slotSide) : undefined;
    const withGeom = slotGeom ? applyGeometryToPage(slot, slotGeom).page : slot;
    if (patch.styleName === undefined && patch.textStyle === undefined && patch.paragraphStyle === undefined) {
      return withGeom;
    }
    const { styleName: _prevStyleName, ...restGeom } = withGeom;
    const nextStyleName = patch.styleName === undefined
      ? withGeom.styleName
      : (patch.styleName === null || patch.styleName === '' ? undefined : patch.styleName);
    return {
      ...restGeom,
      ...(nextStyleName !== undefined && { styleName: nextStyleName }),
      ...(patch.textStyle !== undefined && { textStyle: patch.textStyle }),
      ...(patch.paragraphStyle !== undefined && { paragraphStyle: patch.paragraphStyle }),
    };
  });
  if (patch.pageCount !== undefined) {
    const targetCount = effectiveCount;
    const origCount = target.pages.length;
    if (nextPages.length > targetCount) {
      if (targetCount === 1 && origCount >= 2 && nextPages[0]) {
        const prevSlotSide = resolveFacingSide(origCount, 0);
        nextPages = [applyFacingSideConversion(nextPages[0], prevSlotSide, "single")];
      } else {
        nextPages = nextPages.slice(0, targetCount);
      }
    } else if (nextPages.length < targetCount) {
      const baseIdx = nextPages.length - 1;
      const baseSlot = nextPages[baseIdx] ?? nextPages[0];
      const baseHasMirroredGeom =
        patch.geometry !== undefined &&
        (patch.geometry.paddingLeft !== undefined ||
          patch.geometry.paddingRight !== undefined ||
          patch.geometry.bleedLeft !== undefined ||
          patch.geometry.bleedRight !== undefined);
      if (
        origCount === 1 &&
        targetCount >= 2 &&
        !baseHasMirroredGeom &&
        nextPages[0] &&
        (nextPages[0].children ?? []).length === 0
      ) {
        nextPages[0] = applyFacingSideConversion(
          nextPages[0],
          "single",
          resolveFacingSide(targetCount, 0),
        );
      }
      const baseSide =
        origCount >= 2
          ? resolveFacingSide(origCount, baseIdx)
          : baseHasMirroredGeom && targetCount >= 2
            ? resolveFacingSide(targetCount, baseIdx)
            : "single";
      while (nextPages.length < targetCount && baseSlot) {
        const newIdx = nextPages.length;
        const newSide = targetCount >= 2 ? resolveFacingSide(targetCount, newIdx) : "single";
        const convertedBase = applyFacingSideConversion(baseSlot, baseSide, newSide);
        nextPages.push(
          createEmptySlotPage(doc, {
            width: convertedBase.width,
            height: convertedBase.height,
            columns: convertedBase.columns,
            gap: convertedBase.gap,
            ...(convertedBase.paddingTop !== undefined && { paddingTop: convertedBase.paddingTop }),
            ...(convertedBase.paddingRight !== undefined && { paddingRight: convertedBase.paddingRight }),
            ...(convertedBase.paddingBottom !== undefined && { paddingBottom: convertedBase.paddingBottom }),
            ...(convertedBase.paddingLeft !== undefined && { paddingLeft: convertedBase.paddingLeft }),
            ...(convertedBase.bleedTop !== undefined && { bleedTop: convertedBase.bleedTop }),
            ...(convertedBase.bleedRight !== undefined && { bleedRight: convertedBase.bleedRight }),
            ...(convertedBase.bleedBottom !== undefined && { bleedBottom: convertedBase.bleedBottom }),
            ...(convertedBase.bleedLeft !== undefined && { bleedLeft: convertedBase.bleedLeft }),
            ...(convertedBase.styleName !== undefined && { styleName: convertedBase.styleName }),
            ...(convertedBase.textStyle !== undefined && { textStyle: convertedBase.textStyle }),
            ...(convertedBase.paragraphStyle !== undefined && { paragraphStyle: convertedBase.paragraphStyle }),
          }),
        );
      }
    }
  }

  const targetParagraphStyle = (target as MasterPageData & { paragraphStyle?: unknown }).paragraphStyle;
  const targetStyleName = (target as MasterPageData & { styleName?: unknown }).styleName;
  const nextMasterTextStyle = patch.textStyle !== undefined ? patch.textStyle : target.textStyle;
  const nextMasterParagraphStyle =
    patch.paragraphStyle !== undefined ? patch.paragraphStyle : targetParagraphStyle;
  const nextMasterStyleName =
    patch.styleName !== undefined
      ? (patch.styleName === null || patch.styleName === '' ? undefined : patch.styleName)
      : targetStyleName;
  const updatedMaster: MasterPageData = {
    id: target.id,
    prefix: patch.prefix !== undefined ? patch.prefix.trim() : target.prefix,
    name: patch.name !== undefined ? patch.name.trim() : target.name,
    ...(nextBasedOn !== undefined && { basedOnMasterId: nextBasedOn }),
    pages: nextPages,
    ...(target.lockups && target.lockups.length > 0 && { lockups: target.lockups }),
    ...(nextMasterStyleName !== undefined && { styleName: nextMasterStyleName }),
    ...(nextMasterTextStyle !== undefined && { textStyle: nextMasterTextStyle }),
    ...(nextMasterParagraphStyle !== undefined && { paragraphStyle: nextMasterParagraphStyle }),
  };

  const nextMasters = masters.map((m, idx) => (idx === targetIdx ? updatedMaster : m));

  let nextDocPages = doc.pages;
  if (
    (patch.geometry !== undefined || patch.pageCount !== undefined) &&
    patch.syncConnectedPages !== false &&
    doc.pages
  ) {
    const affectedMasterIds = collectDescendantMasterIds(nextMasters, masterId);
    const slotMap = resolvePageSlotPosMap(doc);
    const spreadPages = doc.spreadPages ?? 1;
    nextDocPages = doc.pages.map((page) => {
      if (!page.masterId || !affectedMasterIds.has(page.masterId)) return page;
      const slotPos = page.id ? (slotMap.get(page.id) ?? 0) : 0;
      const pageSide = resolveFacingSide(spreadPages, slotPos);
      let nextPage = page;

      if (patch.pageCount !== undefined) {
        const pageMaster = nextMasters.find((m) => m.id === page.masterId) ?? updatedMaster;
        const slotPage = pickMasterSlotPage(pageMaster, slotPos);
        if (slotPage) {
          const marginSlot =
            resolveMasterSlotMarginsForTarget(pageMaster, slotPos, spreadPages) ?? slotPage;
          nextPage = applyMasterSlotGeometryToPage(
            nextPage,
            slotPage,
            marginSlot,
            nextPage.marginOverridden !== true,
          ).page;
        }
      }

      if (patch.geometry !== undefined) {
        const mirrored = mirrorGeometryForFacingSide(patch.geometry, pageSide);
        if (nextPage.marginOverridden === true) {
          const {
            paddingTop: _pt,
            paddingRight: _pr,
            paddingBottom: _pb,
            paddingLeft: _pl,
            bleedTop: _bt,
            bleedRight: _br,
            bleedBottom: _bb,
            bleedLeft: _bl,
            ...nonMarginGeom
          } = mirrored;
          nextPage = applyGeometryToPage(nextPage, nonMarginGeom).page;
        } else {
          nextPage = applyGeometryToPage(nextPage, mirrored).page;
        }
      }

      return nextPage;
    });
  }

  return {
    ...doc,
    masters: nextMasters,
    ...(nextDocPages !== undefined && { pages: nextDocPages }),
  };
};

/**
 * 마스터 페이지를 복제하여 새 ID와 다음 접두사로 `doc.masters`에 추가한다.
 */
export const duplicateMasterPage = (
  doc: DocumentData,
  sourceMasterId: string,
): { doc: DocumentData; duplicatedMasterId: string } | null => {
  const masters = doc.masters ?? [];
  const source = masters.find((m) => m.id === sourceMasterId);
  if (!source) return null;

  const duplicatedMasterId = genUUID();
  const nextPrefix = suggestNextMasterPrefix(masters);
  const idMap = new Map<string, string>();
  const lockupIdMap = new Map<string, string>();
  for (const l of source.lockups ?? []) {
    lockupIdMap.set(l.uid, genUUID());
  }
  const clonedPages: PageData[] = source.pages.map((slot) => {
    const newSlotId = genUUID();
    if (slot.id) idMap.set(slot.id, newSlotId);
    return {
      ...slot,
      id: newSlotId,
      children: (slot.children ?? []).map((f) => reIdFrameDeep(f, idMap, lockupIdMap)),
    };
  });

  const clonedLockups = source.lockups?.map((l) => {
    const nextParentId = idMap.get(l.parentId) ?? l.parentId;
    const nextMemberIds = l.memberIds.map((mId) => idMap.get(mId) ?? mId);
    return {
      ...l,
      uid: lockupIdMap.get(l.uid) ?? genUUID(),
      parentId: nextParentId,
      memberIds: nextMemberIds,
    };
  });

  const sourceParagraphStyle = (source as MasterPageData & { paragraphStyle?: unknown }).paragraphStyle;
  const duplicated: MasterPageData = {
    id: duplicatedMasterId,
    prefix: nextPrefix,
    name: `${source.name} 사본`,
    ...(source.basedOnMasterId !== undefined && { basedOnMasterId: source.basedOnMasterId }),
    pages: clonedPages,
    ...(clonedLockups && clonedLockups.length > 0 && { lockups: clonedLockups }),
    ...(source.textStyle !== undefined && { textStyle: structuredClone(source.textStyle) }),
    ...(sourceParagraphStyle !== undefined && { paragraphStyle: structuredClone(sourceParagraphStyle) }),
  };

  return {
    doc: {
      ...doc,
      masters: [...masters, duplicated],
    },
    duplicatedMasterId,
  };
};

/**
 * 마스터 페이지를 삭제하고, 자식 마스터의 `basedOnMasterId` 및 일반 페이지의 `masterId`를 정리한다.
 */
export const deleteMasterPage = (
  doc: DocumentData,
  masterId: string,
  fallbackMasterId?: string | null,
): DocumentData => {
  const masters = doc.masters ?? [];
  const target = masters.find((m) => m.id === masterId);
  if (!target) return doc;

  const remainingMasters = masters
    .filter((m) => m.id !== masterId)
    .map((m) => {
      if (m.basedOnMasterId !== masterId) return m;
      const next = { ...m };
      if (target.basedOnMasterId && target.basedOnMasterId !== m.id) {
        next.basedOnMasterId = target.basedOnMasterId;
      } else {
        delete next.basedOnMasterId;
      }
      return next;
    });

  const validFallback =
    fallbackMasterId && remainingMasters.some((m) => m.id === fallbackMasterId)
      ? fallbackMasterId
      : undefined;

  const nextPages = doc.pages?.map((page) => {
    if (page.masterId !== masterId) return page;
    const next: PageData = { ...page };
    if (validFallback !== undefined) {
      next.masterId = validFallback;
    } else {
      delete next.masterId;
      delete next.marginOverridden;
      delete next.overriddenMasterFrameIds;
      delete next.detachedMasterFrameIds;
    }
    return next;
  });

  const nextDoc: DocumentData = {
    ...doc,
    ...(nextPages !== undefined && { pages: nextPages }),
  };

  if (remainingMasters.length > 0) {
    nextDoc.masters = remainingMasters;
  } else {
    delete nextDoc.masters;
  }

  if (nextDoc.defaultMasterId === masterId) {
    if (validFallback !== undefined) nextDoc.defaultMasterId = validFallback;
    else delete nextDoc.defaultMasterId;
  }

  return nextDoc;
};

/**
 * 지정된 일반 페이지들에 마스터를 적용하거나 해제(`masterId: null`)한다.
 */
export const applyMasterToPages = (
  doc: DocumentData,
  pageIds: ReadonlyArray<string>,
  masterId: string | null,
  options?: { syncGeometry?: boolean; clearOverrides?: boolean },
): DocumentData => {
  const pages = doc.pages;
  if (!pages || pageIds.length === 0) return doc;
  const masters = doc.masters ?? [];
  const targetMaster = masterId ? masters.find((m) => m.id === masterId) : undefined;
  if (masterId !== null && !targetMaster) return doc;

  const targetIdSet = new Set(pageIds);
  const syncGeometry = options?.syncGeometry !== false;
  const clearOverrides = options?.clearOverrides !== false;
  const slotPosByPageId = syncGeometry && targetMaster ? resolvePageSlotPosMap(doc) : null;

  const nextPages = pages.map((page) => {
    if (!page.id || !targetIdSet.has(page.id)) return page;
    let next: PageData = { ...page };

    if (masterId === null) {
      delete next.masterId;
      delete next.marginOverridden;
    } else {
      next.masterId = masterId;
    }

    if (clearOverrides) {
      delete next.overriddenMasterFrameIds;
      delete next.detachedMasterFrameIds;
      delete next.marginOverridden;
      if (next.children) {
        next.children = next.children.filter((f) => f.masterOriginId === undefined);
      }
    }

    if (syncGeometry && targetMaster && slotPosByPageId) {
      const slotPos = slotPosByPageId.get(page.id) ?? 0;
      const slotPage = pickMasterSlotPage(targetMaster, slotPos);
      if (slotPage) {
        const marginSlot =
          resolveMasterSlotMarginsForTarget(targetMaster, slotPos, doc.spreadPages ?? 1) ?? slotPage;
        next = applyMasterSlotGeometryToPage(next, slotPage, marginSlot).page;
      }
    }

    return next;
  });

  return {
    ...doc,
    pages: nextPages,
  };
};

const stripLockupIdDeep = (frame: FrameData): FrameData => {
  const { lockupId: _lid, ...rest } = frame;
  if (Array.isArray(rest.children)) {
    return { ...rest, children: rest.children.map(stripLockupIdDeep) };
  }
  return rest;
};

const stripMasterAssociationDeep = (frame: FrameData): FrameData => {
  const { masterOriginId: _moi, primaryFlow: _pf, ...rest } = frame;
  if (Array.isArray(rest.children)) {
    return { ...rest, children: rest.children.map(stripMasterAssociationDeep) };
  }
  return rest;
};

const cloneOverrideFrameTree = (
  origin: FrameData,
  fallbackOriginId: string,
  originToCreatedIdMap: Map<string, string>,
): FrameData => {
  const createdId = genUUID();
  const effectiveOriginId = origin.id ?? fallbackOriginId;
  if (origin.id) {
    originToCreatedIdMap.set(origin.id, createdId);
  }
  const cloned = stripLockupIdDeep(stripIdsDeep(origin));
  cloned.id = createdId;
  cloned.masterOriginId = effectiveOriginId;
  delete cloned.lock;
  delete cloned._masterProjected;
  delete cloned.masterLayer;
  delete cloned.allowMasterOverride;
  if (Array.isArray(origin.children)) {
    cloned.children = origin.children.map((child) =>
      cloneOverrideFrameTree(child, effectiveOriginId, originToCreatedIdMap),
    );
  }
  return cloned;
};

/**
 * 특정 일반 페이지에 잠금 해제 가능한(`allowMasterOverride !== false`) 미해제 마스터 항목이 있는지 판정한다.
 */
export const hasOverridableMasterFramesOnPage = (
  doc: DocumentData,
  pageId: string,
  slotPos?: number,
): boolean => {
  const masters = doc.masters ?? [];
  const page = doc.pages?.find((p) => p.id === pageId);
  if (!page?.masterId || masters.length === 0) return false;
  const resolvedSlotPos = slotPos ?? resolvePageSlotPos(doc, pageId);
  const accumulated = collectEffectiveMasterFramesForSlot(masters, page.masterId, resolvedSlotPos);
  const suppressed = new Set<string>([
    ...(page.overriddenMasterFrameIds ?? []),
    ...(page.detachedMasterFrameIds ?? []),
  ]);
  return accumulated.some(
    (origin) => origin.id && !suppressed.has(origin.id) && origin.allowMasterOverride !== false,
  );
};

/**
 * 특정 일반 페이지에 Override된 마스터 프레임(`masterOriginId` 보유 또는 `overriddenMasterFrameIds`)이 있는지 판정한다.
 */
export const hasOverriddenMasterFramesOnPage = (
  page: PageData,
): boolean =>
  (page.overriddenMasterFrameIds?.length ?? 0) > 0
  || (page.children ?? []).some((f) => f.masterOriginId !== undefined);

/**
 * 특정 일반 페이지에서 마스터 투영 항목을 잠금 해제(Override)하여
 * 해당 페이지의 로컬 편집 가능 프레임으로 실체화한다.
 */
export const overrideMasterFrameOnPage = (
  doc: DocumentData,
  pageId: string,
  masterOriginId: string,
  slotPos: number,
  options?: { bypassAllowCheck?: boolean },
): { doc: DocumentData; createdFrameId: string; originToCreatedIdMap: Map<string, string> } | null => {
  const pages = doc.pages;
  const masters = doc.masters ?? [];
  if (!pages || masters.length === 0) return null;

  const pageIdx = pages.findIndex((p) => p.id === pageId);
  if (pageIdx < 0) return null;
  const page = pages[pageIdx]!;
  if (!page.masterId) return null;

  if (
    page.overriddenMasterFrameIds?.includes(masterOriginId)
    || page.detachedMasterFrameIds?.includes(masterOriginId)
  ) {
    return null;
  }

  const accumulated = collectEffectiveMasterFramesForSlot(masters, page.masterId, slotPos);
  const originFrame = accumulated.find((f) => f.id === masterOriginId);
  if (!originFrame) return null;
  if (!options?.bypassAllowCheck && originFrame.allowMasterOverride === false) {
    return null;
  }

  const originToCreatedIdMap = new Map<string, string>();
  const cloned = cloneOverrideFrameTree(originFrame, masterOriginId, originToCreatedIdMap);
  const createdFrameId = cloned.id!;
  const existingOverrides = page.overriddenMasterFrameIds ?? [];
  const nextOverrides = existingOverrides.includes(masterOriginId)
    ? existingOverrides
    : [...existingOverrides, masterOriginId];

  const nextPage: PageData = {
    ...page,
    overriddenMasterFrameIds: nextOverrides,
    children: [...(page.children ?? []), cloned],
  };

  const nextPages = pages.map((p, idx) => (idx === pageIdx ? nextPage : p));
  return {
    doc: { ...doc, pages: nextPages },
    createdFrameId,
    originToCreatedIdMap,
  };
};

/**
 * 대상 일반 페이지들의 미해제 마스터 항목 중 `allowMasterOverride !== false`인 모든 항목을
 * 일괄 잠금 해제(Override All)하여 로컬 프레임으로 실체화한다.
 */
export const overrideAllMasterFramesOnPage = (
  doc: DocumentData,
  pageIds: ReadonlyArray<string>,
): { doc: DocumentData; createdFrameIds: string[]; skippedLockedIds: string[] } => {
  const masters = doc.masters ?? [];
  if (!doc.pages || masters.length === 0 || pageIds.length === 0) {
    return { doc, createdFrameIds: [], skippedLockedIds: [] };
  }

  const slotPosByPageId = resolvePageSlotPosMap(doc);
  let workingDoc = doc;
  const createdFrameIds: string[] = [];
  const skippedLockedIds: string[] = [];

  for (const pageId of pageIds) {
    const page = (workingDoc.pages ?? []).find((p) => p.id === pageId);
    if (!page?.masterId) continue;

    const slotPos = slotPosByPageId.get(pageId) ?? 0;
    const accumulated = collectEffectiveMasterFramesForSlot(masters, page.masterId, slotPos);
    const suppressed = new Set<string>([
      ...(page.overriddenMasterFrameIds ?? []),
      ...(page.detachedMasterFrameIds ?? []),
    ]);

    for (const origin of accumulated) {
      const originId = origin.id;
      if (!originId || suppressed.has(originId)) continue;
      if (origin.allowMasterOverride === false) {
        skippedLockedIds.push(originId);
        continue;
      }
      const res = overrideMasterFrameOnPage(workingDoc, pageId, originId, slotPos);
      if (res) {
        workingDoc = res.doc;
        createdFrameIds.push(res.createdFrameId);
        suppressed.add(originId);
      }
    }
  }

  return { doc: workingDoc, createdFrameIds, skippedLockedIds };
};

const containsFrameIdOrOriginId = (frame: FrameData, targetIdOrOriginId: string): boolean => {
  if (frame.id === targetIdOrOriginId || frame.masterOriginId === targetIdOrOriginId) return true;
  if (Array.isArray(frame.children)) {
    return frame.children.some((child) => containsFrameIdOrOriginId(child, targetIdOrOriginId));
  }
  return false;
};

/**
 * 마스터 프레임을 부모 마스터와의 연결에서 영구 분리(Detach from Parent)한다.
 *
 * - 케이스 A: 이미 Override되어 `page.children`에 있는 프레임(루트 또는 중첩 자손의 `id`/`masterOriginId` 일치)
 * - 케이스 B: 아직 투영 상태인 프레임(`targetIdOrOriginId`가 원본 마스터 ID) → 즉시 Override 후 분리
 *   (`allowMasterOverride === false`이면 `null` 반환)
 */
export const detachMasterFrameOnPage = (
  doc: DocumentData,
  pageId: string,
  targetIdOrOriginId: string,
  slotPos?: number,
): { doc: DocumentData; detachedFrameId: string; masterOriginId: string } | null => {
  const pages = doc.pages;
  if (!pages) return null;
  const pageIdx = pages.findIndex((p) => p.id === pageId);
  if (pageIdx < 0) return null;
  const page = pages[pageIdx]!;
  const children = page.children ?? [];

  const targetIdx = children.findIndex((f) => containsFrameIdOrOriginId(f, targetIdOrOriginId));

  // 케이스 A: 이미 Override된 로컬 프레임 분리
  if (targetIdx >= 0) {
    const target = children[targetIdx]!;
    const originId = target.masterOriginId;
    if (!originId) return null;

    const nextChildren = children.map((f, idx) =>
      idx === targetIdx ? stripMasterAssociationDeep(f) : f,
    );
    const nextOverrides = (page.overriddenMasterFrameIds ?? []).filter((id) => id !== originId);
    const existingDetached = page.detachedMasterFrameIds ?? [];
    const nextDetached = existingDetached.includes(originId)
      ? existingDetached
      : [...existingDetached, originId];

    const nextPage: PageData = {
      ...page,
      children: nextChildren,
      detachedMasterFrameIds: nextDetached,
    };
    if (nextOverrides.length > 0) {
      nextPage.overriddenMasterFrameIds = nextOverrides;
    } else {
      delete nextPage.overriddenMasterFrameIds;
    }

    const nextPages = pages.map((p, idx) => (idx === pageIdx ? nextPage : p));
    return {
      doc: { ...doc, pages: nextPages },
      detachedFrameId: target.id ?? targetIdOrOriginId,
      masterOriginId: originId,
    };
  }

  // 케이스 B: 아직 투영 상태인 마스터 원본 ID 즉시 분리
  const resolvedSlotPos = slotPos ?? resolvePageSlotPos(doc, pageId);
  const overridden = overrideMasterFrameOnPage(doc, pageId, targetIdOrOriginId, resolvedSlotPos);
  if (!overridden) return null;
  return detachMasterFrameOnPage(overridden.doc, pageId, overridden.createdFrameId, resolvedSlotPos);
};

/**
 * 대상 페이지들 내 Override된 모든 마스터 프레임을 일괄 분리(Detach All)한다.
 */
export const detachAllMasterFramesOnPage = (
  doc: DocumentData,
  pageIds: ReadonlyArray<string>,
): { doc: DocumentData; detachedCount: number } => {
  const pages = doc.pages;
  if (!pages || pageIds.length === 0) return { doc, detachedCount: 0 };
  const targetPageSet = new Set(pageIds);

  let detachedCount = 0;
  const nextPages = pages.map((page) => {
    if (!page.id || !targetPageSet.has(page.id)) return page;
    const children = page.children ?? [];
    const detachedOriginIds: string[] = [];
    const nextChildren = children.map((f) => {
      if (!f.masterOriginId) return f;
      detachedOriginIds.push(f.masterOriginId);
      detachedCount += 1;
      return stripMasterAssociationDeep(f);
    });
    if (detachedOriginIds.length === 0) return page;

    const detachedSet = new Set(detachedOriginIds);
    const nextOverrides = (page.overriddenMasterFrameIds ?? []).filter((id) => !detachedSet.has(id));
    const nextDetached = Array.from(
      new Set([...(page.detachedMasterFrameIds ?? []), ...detachedOriginIds]),
    );

    const nextPage: PageData = {
      ...page,
      children: nextChildren,
      detachedMasterFrameIds: nextDetached,
    };
    if (nextOverrides.length > 0) {
      nextPage.overriddenMasterFrameIds = nextOverrides;
    } else {
      delete nextPage.overriddenMasterFrameIds;
    }
    return nextPage;
  });

  if (detachedCount === 0) return { doc, detachedCount: 0 };
  return { doc: { ...doc, pages: nextPages }, detachedCount };
};

const isTextFrameData = (value: FrameData["children"]): value is TextFrameData =>
  value !== undefined && !Array.isArray(value) && value.type === "text-frame";

const isImageData = (value: FrameData["children"]): value is ImageData =>
  value !== undefined && !Array.isArray(value) && value.type === "image";

const isTableData = (value: FrameData["children"]): boolean =>
  value !== undefined && !Array.isArray(value) && value.type === "table";

const syncOptionalFrameField = <K extends keyof FrameData>(
  target: FrameData,
  source: FrameData,
  key: K,
): void => {
  if (source[key] !== undefined) {
    target[key] = source[key];
  } else {
    delete target[key];
  }
};

export const mergeFrameLayoutFromMaster = (
  localFrame: FrameData,
  masterFrame: FrameData,
  originToCreatedIdMap: Map<string, string> = new Map(),
): FrameData => {
  const next: FrameData = {
    ...localFrame,
    type: masterFrame.type,
    left: masterFrame.left,
    top: masterFrame.top,
    width: masterFrame.width,
    height: masterFrame.height,
    position: masterFrame.position,
  };

  syncOptionalFrameField(next, masterFrame, "zIndex");
  syncOptionalFrameField(next, masterFrame, "rotation");
  syncOptionalFrameField(next, masterFrame, "role");
  syncOptionalFrameField(next, masterFrame, "priority");
  syncOptionalFrameField(next, masterFrame, "crossPage");
  syncOptionalFrameField(next, masterFrame, "primaryFlow");
  syncOptionalFrameField(next, masterFrame, "paddingTop");
  syncOptionalFrameField(next, masterFrame, "paddingRight");
  syncOptionalFrameField(next, masterFrame, "paddingBottom");
  syncOptionalFrameField(next, masterFrame, "paddingLeft");
  syncOptionalFrameField(next, masterFrame, "borderTopWidth");
  syncOptionalFrameField(next, masterFrame, "borderRightWidth");
  syncOptionalFrameField(next, masterFrame, "borderBottomWidth");
  syncOptionalFrameField(next, masterFrame, "borderLeftWidth");
  syncOptionalFrameField(next, masterFrame, "borderStyle");
  syncOptionalFrameField(next, masterFrame, "borderColor");
  syncOptionalFrameField(next, masterFrame, "borderTint");
  syncOptionalFrameField(next, masterFrame, "borderOverprint");
  syncOptionalFrameField(next, masterFrame, "backgroundColor");
  syncOptionalFrameField(next, masterFrame, "backgroundTint");
  syncOptionalFrameField(next, masterFrame, "backgroundOverprint");
  syncOptionalFrameField(next, masterFrame, "backgroundOpacity");
  syncOptionalFrameField(next, masterFrame, "opacity");
  if (masterFrame.lineStyle !== undefined) {
    next.lineStyle = { ...masterFrame.lineStyle };
  } else {
    delete next.lineStyle;
  }

  if (masterFrame.visible === false) {
    next.visible = false;
  } else {
    delete next.visible;
  }

  if (isTextFrameData(localFrame.children) && isTextFrameData(masterFrame.children)) {
    const localTf = localFrame.children;
    const { id: _masterTfId, ...masterTfRest } = masterFrame.children;
    const mergedText: TextFrameData = {
      ...masterTfRest,
      ...(localTf.content !== undefined && { content: localTf.content }),
      ...(localTf.id !== undefined && { id: localTf.id }),
      ...(localTf.paragraphs !== undefined && { paragraphs: localTf.paragraphs }),
    };
    next.children = mergedText;
  } else if (isImageData(localFrame.children) && isImageData(masterFrame.children)) {
    const localImg = localFrame.children;
    const masterImg = masterFrame.children;
    if (typeof localImg.url === "string" && localImg.url.length > 0) {
      const mergedImg: ImageData = {
        ...localImg,
      };
      if (masterImg.textWrapMode !== undefined) {
        mergedImg.textWrapMode = masterImg.textWrapMode;
      } else {
        delete mergedImg.textWrapMode;
      }
      if (masterImg.textWrapOffset !== undefined) {
        mergedImg.textWrapOffset = masterImg.textWrapOffset;
      } else {
        delete mergedImg.textWrapOffset;
      }
      next.children = mergedImg;
    } else {
      next.children = {
        ...masterImg,
        id: genUUID(),
      };
    }
  } else if (isTableData(localFrame.children) && isTableData(masterFrame.children)) {
    next.children = localFrame.children;
  } else if (Array.isArray(localFrame.children) && Array.isArray(masterFrame.children)) {
    const usedLocalIndices = new Set<number>();
    const mergedChildren: FrameData[] = [];

    for (let mIdx = 0; mIdx < masterFrame.children.length; mIdx++) {
      const mc = masterFrame.children[mIdx]!;
      let matchedIdx = mc.id
        ? localFrame.children.findIndex(
            (lc, idx) => !usedLocalIndices.has(idx) && lc.masterOriginId === mc.id,
          )
        : -1;
      if (matchedIdx < 0 && mc.role && mc.role !== "none") {
        matchedIdx = localFrame.children.findIndex(
          (lc, idx) => !usedLocalIndices.has(idx) && !lc.masterOriginId && lc.role === mc.role,
        );
      }
      if (matchedIdx < 0 && mIdx < localFrame.children.length && !usedLocalIndices.has(mIdx)) {
        const atIdx = localFrame.children[mIdx]!;
        if (!atIdx.masterOriginId) {
          matchedIdx = mIdx;
        }
      }

      if (matchedIdx >= 0) {
        usedLocalIndices.add(matchedIdx);
        const lc = localFrame.children[matchedIdx]!;
        const withOrigin =
          lc.masterOriginId === undefined && mc.id ? { ...lc, masterOriginId: mc.id } : lc;
        mergedChildren.push(mergeFrameLayoutFromMaster(withOrigin, mc, originToCreatedIdMap));
      } else if (mc.id) {
        mergedChildren.push(cloneOverrideFrameTree(mc, mc.id, originToCreatedIdMap));
      }
    }

    for (let idx = 0; idx < localFrame.children.length; idx++) {
      if (!usedLocalIndices.has(idx)) {
        mergedChildren.push(localFrame.children[idx]!);
      }
    }
    next.children = mergedChildren;
  }

  return next;
};

/**
 * 내용(텍스트·이미지·표·스토리 연결·`contentUid`·`groupMember`)을 유지한 채
 * Override된 프레임들의 기하·스타일·컬럼·선택적 페이지 기하를 마스터 최신 레이아웃으로 재동기화한다.
 */
export const reapplyMasterPreservingContent = (
  doc: DocumentData,
  pageIds: ReadonlyArray<string>,
  options?: { syncPageGeometry?: boolean },
): { doc: DocumentData; reappliedCount: number } => {
  const pages = doc.pages;
  const masters = doc.masters ?? [];
  if (!pages || masters.length === 0 || pageIds.length === 0) {
    return { doc, reappliedCount: 0 };
  }

  const slotPosByPageId = resolvePageSlotPosMap(doc);
  const targetPageSet = new Set(pageIds);
  const syncPageGeometry = options?.syncPageGeometry !== false;
  let reappliedCount = 0;
  let docChanged = false;
  const originToCreatedIdMap = new Map<string, string>();

  const nextPages = pages.map((page) => {
    if (!page.id || !targetPageSet.has(page.id) || !page.masterId) return page;

    const slotPos = slotPosByPageId.get(page.id) ?? 0;
    const accumulated = collectEffectiveMasterFramesForSlot(masters, page.masterId, slotPos);
    const masterRootById = new Map<string, FrameData>();
    for (const mf of accumulated) {
      if (mf.id) masterRootById.set(mf.id, mf);
    }

    let pageChanged = false;
    const nextChildren = (page.children ?? []).map((localFrame) => {
      if (!localFrame.masterOriginId) return localFrame;
      const masterFrame = masterRootById.get(localFrame.masterOriginId);
      if (!masterFrame) return localFrame;
      reappliedCount += 1;
      pageChanged = true;
      return mergeFrameLayoutFromMaster(localFrame, masterFrame, originToCreatedIdMap);
    });

    const aliveOriginIds = new Set<string>();
    for (const child of nextChildren) {
      if (child.masterOriginId) aliveOriginIds.add(child.masterOriginId);
    }
    const prevOverrides = page.overriddenMasterFrameIds ?? [];
    const cleanedOverrides = prevOverrides.filter((id) => aliveOriginIds.has(id));
    if (cleanedOverrides.length !== prevOverrides.length) {
      pageChanged = true;
    }

    let updatedPage: PageData = pageChanged
      ? {
          ...page,
          children: nextChildren,
        }
      : page;
    if (pageChanged) {
      if (cleanedOverrides.length > 0) {
        updatedPage.overriddenMasterFrameIds = cleanedOverrides;
      } else {
        delete updatedPage.overriddenMasterFrameIds;
      }
    }

    if (syncPageGeometry) {
      if (updatedPage.marginOverridden !== undefined) {
        updatedPage = { ...updatedPage };
        delete updatedPage.marginOverridden;
        pageChanged = true;
      }
      const targetMaster = masters.find((m) => m.id === page.masterId);
      const slotPage = targetMaster ? pickMasterSlotPage(targetMaster, slotPos) : undefined;
      if (targetMaster && slotPage) {
        const marginSlot =
          resolveMasterSlotMarginsForTarget(targetMaster, slotPos, doc.spreadPages ?? 1) ?? slotPage;
        const geomRes = applyMasterSlotGeometryToPage(updatedPage, slotPage, marginSlot);
        if (geomRes.changed) {
          updatedPage = geomRes.page;
          pageChanged = true;
        }
      }
    }

    if (pageChanged) docChanged = true;
    return updatedPage;
  });

  if (!docChanged) return { doc, reappliedCount: 0 };
  return {
    doc: { ...doc, pages: nextPages },
    reappliedCount,
  };
};

/**
 * 마스터 슬롯 내 특정 프레임의 Primary Flow (`'text' | 'image' | undefined`)를 설정한다.
 * 같은 슬롯 내에서 동일한 `primaryFlow`를 가진 기존 프레임은 자동으로 해제되어 슬롯 내 유일성을 보장하며,
 * `primaryFlow` 설정 시 해당 프레임의 `allowMasterOverride: false` 제한도 함께 해제한다.
 */
export const setMasterFramePrimaryFlow = (
  doc: DocumentData,
  masterId: string,
  slotIndexOrId: number | string,
  frameId: string,
  primaryFlow: PrimaryFlowKind | undefined,
): DocumentData | null => {
  const masters = doc.masters ?? [];
  const masterIdx = masters.findIndex((m) => m.id === masterId);
  if (masterIdx < 0) return null;
  const master = masters[masterIdx]!;
  const slotIndex =
    typeof slotIndexOrId === "number"
      ? slotIndexOrId
      : master.pages.findIndex((s) => s.id === slotIndexOrId);
  if (slotIndex < 0 || slotIndex >= master.pages.length) return null;

  let foundTarget = false;
  const updateFrames = (frames: ReadonlyArray<FrameData>): FrameData[] =>
    frames.map((frame) => {
      let nextFrame = frame;
      if (frame.id === frameId) {
        foundTarget = true;
        if (primaryFlow !== undefined) {
          const { allowMasterOverride: _amo, ...rest } = frame;
          nextFrame = { ...rest, primaryFlow };
        } else {
          const { primaryFlow: _pf, ...rest } = frame;
          nextFrame = rest;
        }
      } else if (primaryFlow !== undefined && frame.primaryFlow === primaryFlow) {
        const { primaryFlow: _pf, ...rest } = frame;
        nextFrame = rest;
      }

      if (Array.isArray(nextFrame.children)) {
        return { ...nextFrame, children: updateFrames(nextFrame.children) };
      }
      return nextFrame;
    });

  const targetSlot = master.pages[slotIndex]!;
  const nextSlotChildren = updateFrames(targetSlot.children ?? []);
  if (!foundTarget) return null;

  const nextMaster: MasterPageData = {
    ...master,
    pages: master.pages.map((slot, idx) =>
      idx === slotIndex ? { ...slot, children: nextSlotChildren } : slot,
    ),
  };
  return {
    ...doc,
    masters: masters.map((m, idx) => (idx === masterIdx ? nextMaster : m)),
  };
};

const findPrimaryTextOrigin = (
  frames: ReadonlyArray<FrameData>,
  rootId?: string,
): { rootOriginId: string; targetOriginId: string } | null => {
  for (const frame of frames) {
    const curRoot = rootId ?? frame.id;
    if (frame.primaryFlow === "text" && frame.id && curRoot) {
      return { rootOriginId: curRoot, targetOriginId: frame.id };
    }
    if (Array.isArray(frame.children)) {
      const nested = findPrimaryTextOrigin(frame.children, curRoot);
      if (nested) return nested;
    }
  }
  return null;
};

const findFrameByIdOrOriginDeep = (
  frames: ReadonlyArray<FrameData>,
  predicate: (f: FrameData) => boolean,
): FrameData | undefined => {
  for (const frame of frames) {
    if (predicate(frame)) return frame;
    if (Array.isArray(frame.children)) {
      const found = findFrameByIdOrOriginDeep(frame.children, predicate);
      if (found) return found;
    }
  }
  return undefined;
};

const replaceFrameByIdDeep = (
  frames: ReadonlyArray<FrameData>,
  targetId: string,
  replacement: FrameData,
): FrameData[] =>
  frames.map((frame) => {
    if (frame.id === targetId) return replacement;
    if (Array.isArray(frame.children)) {
      return {
        ...frame,
        children: replaceFrameByIdDeep(frame.children, targetId, replacement),
      };
    }
    return frame;
  });

/**
 * 동일한 마스터(또는 `primaryFlow === 'text'` 보유 마스터)를 사용하는 페이지들의
 * Primary Text Frame(최상위 및 그룹 내부 중첩 포함)을 필요 시 자동 Override한 뒤 하나의 `StoryData` 스레드로 연결한다.
 */
export const connectPrimaryTextFlow = (
  doc: DocumentData,
  pageIdsOrStartPageId: ReadonlyArray<string> | string,
  options?: { autoAddPages?: number; maxAutoPages?: number },
): { doc: DocumentData; storyId: string | null; textFrameIds: string[]; addedPageIds: string[] } => {
  if (!doc.pages) {
    return { doc, storyId: null, textFrameIds: [], addedPageIds: [] };
  }

  let workingDoc = doc;
  const addedPageIds: string[] = [];

  let targetPageIds: string[];
  if (Array.isArray(pageIdsOrStartPageId)) {
    targetPageIds = [...pageIdsOrStartPageId];
  } else {
    const startIdx = workingDoc.pages!.findIndex((p) => p.id === pageIdsOrStartPageId);
    if (startIdx < 0) {
      return { doc, storyId: null, textFrameIds: [], addedPageIds: [] };
    }
    const startPage = workingDoc.pages![startIdx]!;
    targetPageIds = [];
    for (let i = startIdx; i < workingDoc.pages!.length; i++) {
      const p = workingDoc.pages![i]!;
      if (p.id && p.masterId === startPage.masterId && p.masterId !== undefined) {
        targetPageIds.push(p.id);
      } else if (i > startIdx) {
        break;
      }
    }
  }

  if (options?.autoAddPages && options.autoAddPages > 0 && targetPageIds.length > 0) {
    const maxExtra = Math.min(options.autoAddPages, options.maxAutoPages ?? 50);
    const templatePage = workingDoc.pages!.find(
      (p) => p.id === targetPageIds[targetPageIds.length - 1],
    );
    if (templatePage?.masterId) {
      const {
        pageNumber: _pn,
        sectionName: _sn,
        marginOverridden: _mo,
        overriddenMasterFrameIds: _ov,
        detachedMasterFrameIds: _dt,
        ...cleanTemplate
      } = templatePage;
      const extraPages: PageData[] = [];
      for (let i = 0; i < maxExtra; i++) {
        const newPageId = genUUID();
        addedPageIds.push(newPageId);
        targetPageIds.push(newPageId);
        extraPages.push({
          ...cleanTemplate,
          id: newPageId,
          children: [],
        });
      }
      const prevWorking = workingDoc;
      workingDoc = syncDocumentSpreadMargins(prevWorking, {
        ...prevWorking,
        pages: [...(prevWorking.pages ?? []), ...extraPages],
      });
    }
  }

  if (targetPageIds.length < 2) {
    return { doc: workingDoc, storyId: null, textFrameIds: [], addedPageIds };
  }

  const slotPosByPageId = resolvePageSlotPosMap(workingDoc);
  const collectedTextFrameIds: string[] = [];

  for (const pageId of targetPageIds) {
    const pageIdx = (workingDoc.pages ?? []).findIndex((p) => p.id === pageId);
    if (pageIdx < 0) continue;
    const page = workingDoc.pages![pageIdx]!;
    if (!page.masterId) continue;

    const slotPos = slotPosByPageId.get(pageId) ?? 0;
    const effective = collectEffectiveMasterFramesForSlot(
      workingDoc.masters ?? [],
      page.masterId,
      slotPos,
    );
    const primaryOrigin = findPrimaryTextOrigin(effective);
    if (!primaryOrigin) continue;

    let localFrame = findFrameByIdOrOriginDeep(
      page.children ?? [],
      (f) => f.masterOriginId === primaryOrigin.targetOriginId,
    );
    if (!localFrame) {
      const overridden = overrideMasterFrameOnPage(
        workingDoc,
        pageId,
        primaryOrigin.rootOriginId,
        slotPos,
      );
      if (!overridden) continue;
      workingDoc = overridden.doc;
      const updatedPage = workingDoc.pages![pageIdx]!;
      const targetCreatedId =
        overridden.originToCreatedIdMap.get(primaryOrigin.targetOriginId)
        ?? overridden.createdFrameId;
      localFrame = findFrameByIdOrOriginDeep(
        updatedPage.children ?? [],
        (f) => f.id === targetCreatedId,
      );
    }

    if (localFrame && isTextFrameData(localFrame.children)) {
      let tfId = localFrame.children.id;
      if (!tfId && localFrame.id) {
        tfId = genUUID();
        const nextTextFrame: TextFrameData = { ...localFrame.children, id: tfId };
        const updatedFrame: FrameData = { ...localFrame, children: nextTextFrame };
        const targetLocalFrameId = localFrame.id;
        workingDoc = {
          ...workingDoc,
          pages: workingDoc.pages!.map((p, idx) =>
            idx === pageIdx
              ? {
                  ...p,
                  children: replaceFrameByIdDeep(
                    p.children ?? [],
                    targetLocalFrameId,
                    updatedFrame,
                  ),
                }
              : p,
          ),
        };
      }
      if (tfId) {
        collectedTextFrameIds.push(tfId);
      }
    }
  }

  if (collectedTextFrameIds.length < 2) {
    return { doc: workingDoc, storyId: null, textFrameIds: collectedTextFrameIds, addedPageIds };
  }

  const existingStory = (workingDoc.stories ?? []).find((s) =>
    (s.textFrameIds ?? []).includes(collectedTextFrameIds[0]!),
  );
  if (existingStory) {
    const mergedIds = Array.from(
      new Set([...(existingStory.textFrameIds ?? []), ...collectedTextFrameIds]),
    );
    return {
      doc: {
        ...workingDoc,
        stories: (workingDoc.stories ?? []).map((s) =>
          s.id === existingStory.id ? { ...s, textFrameIds: mergedIds } : s,
        ),
      },
      storyId: existingStory.id ?? null,
      textFrameIds: mergedIds,
      addedPageIds,
    };
  }

  const storyId = genUUID();
  const nextStory: StoryData = {
    id: storyId,
    textFrameIds: collectedTextFrameIds,
  };
  return {
    doc: {
      ...workingDoc,
      stories: [...(workingDoc.stories ?? []), nextStory],
    },
    storyId,
    textFrameIds: collectedTextFrameIds,
    addedPageIds,
  };
};

/**
 * 대상 페이지들의 마스터 로컬 수정(Override)을 모두 초기화해 마스터 원본 상태로 복원한다.
 * `detachedMasterFrameIds`와 이미 분리된 프레임(`masterOriginId === undefined`)은 보존한다.
 */
export const removeMasterLocalOverrides = (
  doc: DocumentData,
  pageIds: ReadonlyArray<string>,
): DocumentData => {
  const pages = doc.pages;
  if (!pages || pageIds.length === 0) return doc;
  const targetIdSet = new Set(pageIds);
  const masters = doc.masters ?? [];
  const slotMap = resolvePageSlotPosMap(doc);
  const spreadPages = doc.spreadPages ?? 1;

  const nextPages = pages.map((page) => {
    if (!page.id || !targetIdSet.has(page.id)) return page;
    let next: PageData = { ...page };
    delete next.overriddenMasterFrameIds;
    delete next.marginOverridden;
    if (next.children) {
      next.children = next.children.filter((f) => f.masterOriginId === undefined);
    }
    if (next.masterId) {
      const master = masters.find((m) => m.id === next.masterId);
      if (master) {
        const slotPos = slotMap.get(page.id) ?? 0;
        const marginSlot = resolveMasterSlotMarginsForTarget(master, slotPos, spreadPages);
        if (marginSlot) {
          next = applyMarginsAndBleedFromSlot(next, marginSlot);
        }
      }
    }
    return next;
  });

  return { ...doc, pages: nextPages };
};

/**
 * 특정 페이지의 섹션 이름(`sectionName`)을 설정하거나 제거한다.
 */
export const setPageSectionName = (
  pages: ReadonlyArray<PageData>,
  pageId: string,
  sectionName: string | undefined,
): PageData[] => {
  const trimmed = sectionName?.trim() ?? "";
  return pages.map((page) => {
    if (page.id !== pageId) return page;
    const next: PageData = { ...page };
    if (trimmed.length > 0) {
      next.sectionName = trimmed;
    } else {
      delete next.sectionName;
    }
    return next;
  });
};

/**
 * 마스터 편집 뷰(`editingContext.kind === 'master'`)에서 `<LayoutDocument>`에 주입할
 * 투영 문서 데이터를 생성한다. 일반 문서의 `pages`와 `lockups`를 마스터 슬롯 및 마스터
 * 전용 `lockups`로 교체하고, 변수 토큰 미리보기용 `_masterVariableContext`를 부여한다.
 * 마스터 슬롯은 위치 객체(슬롯0=좌)이므로 `slotMode: 'positional'`로 마킹한다.
 */
export const buildMasterEditViewData = (
  doc: DocumentData,
  masterId: string,
): DocumentData | null => {
  const master = doc.masters?.find((m) => m.id === masterId);
  if (!master) return null;
  const {
    lockups: _docLockups,
    _masterVariableContext: _mvc,
    pageStart: _ignoredPageStart,
    ...docRest
  } = doc;
  return {
    ...docRest,
    slotMode: 'positional',
    spreadPages: Math.max(1, master.pages.length),
    pages: master.pages.map((slot) => ({
      ...slot,
      ...(master.basedOnMasterId !== undefined && { masterId: master.basedOnMasterId }),
    })),
    ...(master.lockups !== undefined && master.lockups.length > 0 && { lockups: master.lockups }),
    _masterVariableContext: {
      pageNumber: "[쪽번호]",
      pageCount: "[전체쪽수]",
      sectionName: "[섹션이름]",
      chapterNumber: "[장번호]",
    },
  };
};

/**
 * 마스터 편집 뷰 캔버스에서 읽은 `canvasData`를 원본 `fullDoc`에 병합한다.
 * `fullDoc.pages`·`fullDoc.lockups`·`fullDoc.stories`·`fullDoc.defaultMasterId`를 보존하고,
 * 대상 마스터의 `pages`와 `lockups`만 갱신한다.
 */
export const mergeMasterCanvasData = (
  fullDoc: DocumentData,
  masterId: string,
  canvasData: DocumentData,
): DocumentData => {
  const cleanedSlots = (canvasData.pages ?? []).map((slot) => {
    const { masterId: _mid, ...rest } = slot;
    return rest;
  });
  const nextMasters = (fullDoc.masters ?? []).map((m) => {
    if (m.id !== masterId) return m;
    const masterParagraphStyle = (m as { paragraphStyle?: ParagraphStyle }).paragraphStyle;
    const masterStyleName = (m as { styleName?: string }).styleName;
    return {
      id: m.id,
      prefix: m.prefix,
      name: m.name,
      ...(m.basedOnMasterId !== undefined && { basedOnMasterId: m.basedOnMasterId }),
      ...(masterStyleName !== undefined ? { styleName: masterStyleName } : {}),
      ...(m.textStyle !== undefined ? { textStyle: m.textStyle } : {}),
      ...(masterParagraphStyle !== undefined ? { paragraphStyle: masterParagraphStyle } : {}),
      pages: cleanedSlots,
      ...(canvasData.lockups && canvasData.lockups.length > 0 && { lockups: canvasData.lockups }),
    } as MasterPageData;
  });
  const {
    styles: _prevStyles,
    colors: _prevColors,
    inkManager: _prevInkManager,
    mixedInkGroups: _prevMixedInkGroups,
    ...fullDocRest
  } = fullDoc;
  return {
    ...fullDocRest,
    ...(canvasData.styles !== undefined && canvasData.styles.length > 0 && { styles: canvasData.styles }),
    ...(canvasData.colors !== undefined && Object.keys(canvasData.colors).length > 0 && { colors: canvasData.colors }),
    ...(canvasData.inkManager !== undefined && { inkManager: canvasData.inkManager }),
    ...(canvasData.mixedInkGroups !== undefined && canvasData.mixedInkGroups.length > 0 && { mixedInkGroups: canvasData.mixedInkGroups }),
    ...(canvasData.outputMode !== undefined && { outputMode: canvasData.outputMode }),
    masters: nextMasters,
  };
};
