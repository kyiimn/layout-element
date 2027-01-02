/**
 * Ink Manager 설정 정화·별칭 체인 해석·고아 항목 정리·병합 단일 엔진 (L2 DOM-free).
 *
 * `document-normalize.ts`, `color-references.ts`, `book-sync.ts`, `color-resolver.ts`에
 * 흩어져 있던 Ink Manager 연산을 단일 모듈로 수렴시킨다 (`RF-11`).
 *
 * @file src/engine/spot-color/ink-manager-engine.ts
 */

import type {
  CMYKColorSet,
  ColorSwatchEntry,
  InkManagerConfig,
  SpotInkOverride,
} from "@/types";
import { resolveCustomSpotEntry, tryNormalizeSwatchEntry } from "../color-resolver";
import {
  breakInkAliasCycles,
  isValidCustomSpotAliasSwatch,
  remapInkOverridesMap,
  type RemapInkOverridesOptions,
} from "../ink-alias";
import { isAllowedInkAliasTarget } from "./mixed-ink-rules";
import {
  compareSpotPlateKeys,
  indexColorsByEffectivePlate,
  isForbiddenSwatchKey,
  isSameInkPlate,
  isValidInkAliasTargetName,
  isValidInkManagerKey,
  isValidInkType,
  normalizeSpotPlateKey,
} from "./plate-identity";
import {
  isPlainObjectRecord,
  normalizeOptionalSolidity,
  safeDeleteOwnProp,
  safeObjectEntries,
  safeReadAliasTo,
  safeReadProp,
} from "./safe-record";

/** 기본 별칭 체인 최대 hop 수 (A→B→C 2-hop 브릿지). */
export const DEFAULT_MAX_INK_ALIAS_HOPS = 2;

export type ResolvedInkAlias = {
  /** 최종 해석된 별칭 타깃 이름. 별칭이 없거나 순환/초과 시 `undefined`. */
  target: string | undefined;
  /** 실제로 따라간 hop 수. */
  hops: number;
  /** 순환을 감지했으면 `true`. */
  cyclic: boolean;
  /** 최대 hop 수를 초과해 중단했으면 `true`. */
  truncated: boolean;
};

const orderInkEntriesNfcFirst = (
  entries: ReadonlyArray<[string, unknown]>,
): Array<{ name: string; entry: unknown }> => {
  const ordered = entries.map(([name, entry]) => ({ name, entry }));
  ordered.sort((a, b) => compareSpotPlateKeys(a.name, b.name));
  return ordered;
};

/**
 * `inkManager.inks[key]` 단일 오버라이드 엔트리를 SSOT 규칙으로 정규화한다.
 *
 * @param rawValue - 비신뢰 오버라이드 값
 * @returns 정규화된 `SpotInkOverride`, 유효 필드가 없으면 `undefined`
 * @throws 없음
 */
export const sanitizeSpotInkOverride = (
  rawValue: unknown,
): SpotInkOverride | undefined => {
  if (!isPlainObjectRecord(rawValue)) return undefined;
  const rawConvert = safeReadProp(rawValue, "convertToProcess");
  const rawAliasTo = safeReadProp(rawValue, "aliasTo");
  const rawPrintingOrder = safeReadProp(rawValue, "printingOrder");
  const rawInkType = safeReadProp(rawValue, "inkType");
  const rawSolidity = safeReadProp(rawValue, "solidity");

  const aliasTo =
    typeof rawAliasTo === "string" && rawAliasTo.length > 0
      ? rawAliasTo
      : undefined;
  const printingOrder =
    typeof rawPrintingOrder === "number" &&
    Number.isFinite(rawPrintingOrder) &&
    Number.isInteger(rawPrintingOrder) &&
    rawPrintingOrder >= 1
      ? rawPrintingOrder
      : undefined;
  const inkType = isValidInkType(rawInkType) ? rawInkType : undefined;
  const solidity = normalizeOptionalSolidity(rawSolidity);

  const override: SpotInkOverride = {
    ...(typeof rawConvert === "boolean" && { convertToProcess: rawConvert }),
    ...(aliasTo !== undefined && { aliasTo }),
    ...(printingOrder !== undefined && { printingOrder }),
    ...(inkType !== undefined && { inkType }),
    ...(solidity !== undefined && { solidity }),
  };
  return Object.keys(override).length > 0 ? override : undefined;
};

/**
 * `InkManagerConfig`의 스칼라 필드만 SSOT 규칙으로 추출한다.
 *
 * @param raw - 원본 설정
 * @returns 정규화된 스칼라 필드 묶음
 * @throws 없음
 */
export const sanitizeInkManagerScalars = (
  raw: Partial<InkManagerConfig>,
): Omit<InkManagerConfig, "inks"> => {
  if (!isPlainObjectRecord(raw)) return {};
  const allSpotsToProcess = safeReadProp(raw, "allSpotsToProcess");
  const useStandardLabValues = safeReadProp(raw, "useStandardLabValues");
  const overprintBlack100 = safeReadProp(raw, "overprintBlack100");
  const defaultOverprintMode = safeReadProp(raw, "defaultOverprintMode");
  return {
    ...(typeof allSpotsToProcess === "boolean" && { allSpotsToProcess }),
    ...(typeof useStandardLabValues === "boolean" && { useStandardLabValues }),
    ...(typeof overprintBlack100 === "boolean" && { overprintBlack100 }),
    ...((defaultOverprintMode === 0 || defaultOverprintMode === 1) && {
      defaultOverprintMode,
    }),
  };
};

/**
 * 비신뢰 `InkManagerConfig`를 정화하고, 금지 키/중복 판 키/순환 별칭을 제거한다.
 *
 * 입력 객체가 동결(frozen)되어 있어도 변이하지 않고 새 객체를 반환한다.
 *
 * @param raw - 원본 설정
 * @param colors - 문서 스와치 맵 (별칭 타깃 검증용, 선택)
 * @param droppedColorKeys - 정규화에서 드롭된 스와치 키 집합 (선택)
 * @returns 정화된 `InkManagerConfig`, 유효 내용이 없으면 `undefined`
 * @throws 없음
 */
export const sanitizeInkManagerConfig = (
  raw: unknown,
  colors?: CMYKColorSet,
  droppedColorKeys?: ReadonlySet<string>,
): InkManagerConfig | undefined => {
  if (!isPlainObjectRecord(raw)) return undefined;
  const out: InkManagerConfig = sanitizeInkManagerScalars(raw as Partial<InkManagerConfig>);
  const rawInks = safeReadProp(raw, "inks");
  if (isPlainObjectRecord(rawInks)) {
    const droppedPlateKeys = droppedColorKeys
      ? new Set(Array.from(droppedColorKeys, (k) => normalizeSpotPlateKey(k)))
      : undefined;
    const colorEntriesByPlate = indexColorsByEffectivePlate(
      colors,
      (colorKey, colorEntry) =>
        resolveCustomSpotEntry(colorKey, tryNormalizeSwatchEntry(colorEntry as ColorSwatchEntry)),
    );
    const inksNullProto: Record<string, SpotInkOverride> = Object.create(null);
    const seenInkPlates = new Set<string>();
    for (const { name: key, entry: rawValue } of orderInkEntriesNfcFirst(safeObjectEntries(rawInks))) {
      if (isForbiddenSwatchKey(key) || !isValidInkManagerKey(key)) continue;
      const sanitized = sanitizeSpotInkOverride(rawValue);
      if (sanitized === undefined) continue;
      const rawAliasTo =
        typeof sanitized.aliasTo === "string" &&
        isValidInkAliasTargetName(sanitized.aliasTo) &&
        !isSameInkPlate(key, sanitized.aliasTo)
          ? sanitized.aliasTo
          : undefined;
      const rawAliasPlateKey = rawAliasTo !== undefined ? normalizeSpotPlateKey(rawAliasTo) : undefined;
      const matchedColor = rawAliasPlateKey !== undefined ? colorEntriesByPlate.get(rawAliasPlateKey) : undefined;
      const aliasTo =
        rawAliasTo !== undefined &&
        isAllowedInkAliasTarget(rawAliasTo, {
          colors,
          droppedPlateKeys,
          matchedColor,
          isValidCustomSpot: isValidCustomSpotAliasSwatch,
        })
          ? rawAliasTo
          : undefined;
      const { aliasTo: _ignoredAlias, ...rest } = sanitized;
      const override: SpotInkOverride = {
        ...rest,
        ...(aliasTo !== undefined && { aliasTo }),
      };
      if (Object.keys(override).length > 0) {
        const plateKey = normalizeSpotPlateKey(key);
        if (seenInkPlates.has(plateKey)) continue;
        seenInkPlates.add(plateKey);
        inksNullProto[key] = override;
      }
    }
    const inks: NonNullable<InkManagerConfig["inks"]> = { ...inksNullProto };
    breakInkAliasCycles(inks);
    for (const [inkKey, override] of Object.entries(inks)) {
      if (Object.keys(override).length === 0) {
        safeDeleteOwnProp(inks, inkKey);
      }
    }
    if (Object.keys(inks).length > 0) {
      out.inks = inks;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

/**
 * `inkManager.inks`에서 별칭 체인을 순환 방어·최대 hop 제한으로 해석한다.
 *
 * - NFC/NFD 및 대소문자 차이는 `normalizeSpotPlateKey`로 동일 판으로 취급한다.
 * - 기본 `maxHops = 2` (A→B→C 2-hop 브릿지).
 * - 순환(예: A→B→A)이 감지되면 `cyclic: true`, `target: undefined`를 반환한다.
 *
 * @param inks - `inkManager.inks` 맵 (비신뢰/frozen 허용)
 * @param inkName - 출발 잉크 이름
 * @param maxHops - 최대 추적 hop 수 (기본 2)
 * @returns 최종 타깃·hop 수·순환 여부·중단 여부
 * @throws 없음
 */
export const resolveInkAliasTarget = (
  inks: unknown,
  inkName: string,
  maxHops: number = DEFAULT_MAX_INK_ALIAS_HOPS,
): ResolvedInkAlias => {
  if (
    !isPlainObjectRecord(inks) ||
    typeof inkName !== "string" ||
    !isValidInkManagerKey(inkName)
  ) {
    return { target: undefined, hops: 0, cyclic: false, truncated: false };
  }
  const safeMaxHops =
    typeof maxHops === "number" && Number.isFinite(maxHops) && maxHops >= 0
      ? Math.floor(maxHops)
      : DEFAULT_MAX_INK_ALIAS_HOPS;

  const entryByPlate = new Map<string, { key: string; entry: unknown }>();
  for (const { name, entry } of orderInkEntriesNfcFirst(safeObjectEntries(inks))) {
    if (isForbiddenSwatchKey(name) || !isValidInkManagerKey(name)) continue;
    const plate = normalizeSpotPlateKey(name);
    if (!entryByPlate.has(plate)) {
      entryByPlate.set(plate, { key: name, entry });
    }
  }

  const startPlate = normalizeSpotPlateKey(inkName);
  const visited = new Set<string>([startPlate]);
  let currentPlate = startPlate;
  let lastTarget: string | undefined;
  let hops = 0;

  while (true) {
    const rec = entryByPlate.get(currentPlate);
    if (!rec) break;
    const rawAlias = safeReadAliasTo(rec.entry);
    if (typeof rawAlias !== "string" || !isValidInkAliasTargetName(rawAlias)) break;
    const nextPlate = normalizeSpotPlateKey(rawAlias);
    if (visited.has(nextPlate)) {
      return { target: undefined, hops, cyclic: true, truncated: false };
    }
    if (hops >= safeMaxHops) {
      return { target: lastTarget, hops, cyclic: false, truncated: true };
    }
    visited.add(nextPlate);
    hops += 1;
    const canonicalNext = entryByPlate.get(nextPlate);
    lastTarget = canonicalNext ? canonicalNext.key : rawAlias;
    currentPlate = nextPlate;
  }

  return { target: lastTarget, hops, cyclic: false, truncated: false };
};

/**
 * 삭제/리네임된 스와치에 매달린 고아 `inkManager.inks` 항목과 무효 `aliasTo`를 정리한다.
 *
 * 원본을 변이하지 않고 새 `InkManagerConfig`를 반환한다.
 *
 * @param inkManager - 원본 `InkManagerConfig`
 * @param validPlateKeys - 유지할 유효 판 키(`normalizeSpotPlateKey` 결과) 집합
 * @returns 정리된 설정, 남는 항목이 없으면 `undefined`
 * @throws 없음
 */
export const pruneOrphanInkManagerEntries = (
  inkManager: unknown,
  validPlateKeys: ReadonlySet<string>,
): InkManagerConfig | undefined => {
  if (!isPlainObjectRecord(inkManager)) return undefined;
  const out: InkManagerConfig = sanitizeInkManagerScalars(inkManager as Partial<InkManagerConfig>);
  const rawInks = safeReadProp(inkManager, "inks");
  if (isPlainObjectRecord(rawInks)) {
    const nextInks: Record<string, SpotInkOverride> = {};
    for (const { name, entry } of orderInkEntriesNfcFirst(safeObjectEntries(rawInks))) {
      if (isForbiddenSwatchKey(name) || !isValidInkManagerKey(name)) continue;
      const plate = normalizeSpotPlateKey(name);
      if (!validPlateKeys.has(plate)) continue;
      const sanitized = sanitizeSpotInkOverride(entry);
      if (!sanitized) continue;
      const { aliasTo, ...rest } = sanitized;
      const keepAlias =
        aliasTo !== undefined &&
        isValidInkAliasTargetName(aliasTo) &&
        !isSameInkPlate(name, aliasTo) &&
        validPlateKeys.has(normalizeSpotPlateKey(aliasTo));
      const nextEntry: SpotInkOverride = {
        ...rest,
        ...(keepAlias ? { aliasTo } : {}),
      };
      if (Object.keys(nextEntry).length > 0) {
        nextInks[name] = nextEntry;
      }
    }
    breakInkAliasCycles(nextInks);
    if (Object.keys(nextInks).length > 0) {
      out.inks = nextInks;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

/**
 * 두 `InkManagerConfig`를 결정적으로 병합한다(`source`가 `target`보다 우선).
 *
 * - NFC 키 우선 및 판 키 중복 제거.
 * - 병합 결과에 `breakInkAliasCycles` 적용.
 * - 원본 두 객체는 변이하지 않는다.
 *
 * @param target - 기준 설정
 * @param source - 덮어쓸 설정
 * @returns 병합된 `InkManagerConfig`, 비어 있으면 `undefined`
 * @throws 없음
 */
export const mergeInkManagerConfigs = (
  target: InkManagerConfig | undefined,
  source: InkManagerConfig | undefined,
): InkManagerConfig | undefined => {
  const targetScalars = target ? sanitizeInkManagerScalars(target) : {};
  const sourceScalars = source ? sanitizeInkManagerScalars(source) : {};
  const merged: InkManagerConfig = {
    ...targetScalars,
    ...sourceScalars,
  };

  const inksByPlate = new Map<string, { key: string; entry: SpotInkOverride }>();
  const ingest = (raw: unknown): void => {
    if (!isPlainObjectRecord(raw)) return;
    const rawInks = safeReadProp(raw, "inks");
    if (!isPlainObjectRecord(rawInks)) return;
    for (const { name, entry } of orderInkEntriesNfcFirst(safeObjectEntries(rawInks))) {
      if (isForbiddenSwatchKey(name) || !isValidInkManagerKey(name)) continue;
      const sanitized = sanitizeSpotInkOverride(entry);
      if (!sanitized) continue;
      const plate = normalizeSpotPlateKey(name);
      const prev = inksByPlate.get(plate);
      const nextKey =
        prev !== undefined && compareSpotPlateKeys(prev.key, name) < 0 ? prev.key : name;
      inksByPlate.set(plate, {
        key: nextKey,
        entry: prev ? { ...prev.entry, ...sanitized } : sanitized,
      });
    }
  };

  ingest(target);
  ingest(source);

  if (inksByPlate.size > 0) {
    const nextInks: Record<string, SpotInkOverride> = {};
    for (const { key, entry } of inksByPlate.values()) {
      nextInks[key] = entry;
    }
    breakInkAliasCycles(nextInks);
    const cleanedInks: Record<string, SpotInkOverride> = {};
    for (const [key, entry] of Object.entries(nextInks)) {
      if (Object.keys(entry).length > 0) {
        cleanedInks[key] = entry;
      }
    }
    if (Object.keys(cleanedInks).length > 0) {
      merged.inks = cleanedInks;
    }
  }

  return Object.keys(merged).length > 0 ? merged : undefined;
};

/**
 * `inkManager.inks`에서 서로 다른 판 키(`from` / `to`)가 모두 오버라이드를 가져 충돌하는지 판정한다.
 *
 * @param inks - `inkManager.inks` 맵 (비신뢰 허용)
 * @param from - 원본 스와치 이름
 * @param to - 대상 스와치 이름
 * @returns 충돌하면 `true`
 * @throws 없음
 */
export const hasConflictingInkOverrides = (
  inks: unknown,
  from: string,
  to: string,
): boolean => {
  if (!isPlainObjectRecord(inks)) return false;
  const fromPlateKey = normalizeSpotPlateKey(from);
  const toPlateKey = normalizeSpotPlateKey(to);
  if (fromPlateKey === toPlateKey) return false;
  let hasFrom = false;
  let hasTo = false;
  for (const [key] of safeObjectEntries(inks)) {
    const plate = normalizeSpotPlateKey(key);
    if (plate === fromPlateKey) hasFrom = true;
    if (plate === toPlateKey) hasTo = true;
    if (hasFrom && hasTo) return true;
  }
  return false;
};

/**
 * `inkManager.inks`를 리매핑하고 순환 별칭·빈 엔트리를 단일 규칙으로 정리한다.
 *
 * @param inks - 원본 `inkManager.inks` 맵
 * @param mapper - 키/aliasTo 이름 매퍼
 * @param options - `remapInkOverridesMap` 옵션
 * @returns 리매핑·정리된 새 `inks` 맵
 * @throws 없음
 */
export const remapInkManagerEntries = (
  inks: Record<string, unknown>,
  mapper: (name: string) => string,
  options: RemapInkOverridesOptions & { breakCycles?: boolean; pruneEmpty?: boolean },
): Record<string, SpotInkOverride> => {
  const mapped = remapInkOverridesMap(inks, mapper, options);
  if (options?.breakCycles !== false) {
    breakInkAliasCycles(mapped);
  }
  if (options?.pruneEmpty !== false) {
    for (const [inkKey, override] of Object.entries(mapped)) {
      if (Object.keys(override).length === 0) {
        safeDeleteOwnProp(mapped, inkKey);
      }
    }
  }
  return mapped;
};

/**
 * `mergedInks` 맵에서 유효하지 않거나 자기 자신을 가리키는 `aliasTo`를 고정점(fixpoint)으로 제거하고
 * 빈 엔트리를 정리한다.
 *
 * @param inks - 제자리 정리할 `inks` 맵
 * @param isAllowedAlias - `(inkName, aliasTo)` 허용 여부 판정 콜백
 * @returns 없음
 * @throws 없음
 */
export const pruneInvalidInkAliasEntries = (
  inks: Record<string, SpotInkOverride>,
  isAllowedAlias: (inkName: string, aliasTo: string) => boolean,
): void => {
  let changed = true;
  while (changed) {
    changed = false;
    for (const [inkName, entry] of Object.entries(inks)) {
      const aliasTo = safeReadAliasTo(entry);
      if (typeof aliasTo === "string" && aliasTo !== "") {
        if (
          !isValidInkAliasTargetName(aliasTo) ||
          isSameInkPlate(inkName, aliasTo) ||
          !isAllowedAlias(inkName, aliasTo)
        ) {
          safeDeleteOwnProp(entry, "aliasTo");
          changed = true;
        }
      } else if (aliasTo !== undefined) {
        safeDeleteOwnProp(entry, "aliasTo");
        changed = true;
      }
    }
    for (const [inkName, entry] of Object.entries(inks)) {
      if (Object.keys(entry).length === 0) {
        safeDeleteOwnProp(inks, inkName);
        changed = true;
      }
    }
  }
};

/**
 * `inkManager.inks` 원시 맵을 NFC 우선 + UTF-16 오름차순 판 키 맵으로 인덱싱한다.
 *
 * @param rawInks - 원본 `inkManager.inks`
 * @returns 정규화 판 키 → 대표 엔트리 맵
 * @throws 없음
 */
export const indexInkManagerOverridesByPlate = (
  rawInks: unknown,
): Map<string, { key: string; entry: unknown }> => {
  const map = new Map<string, { key: string; entry: unknown }>();
  if (!isPlainObjectRecord(rawInks)) return map;
  for (const { name, entry } of orderInkEntriesNfcFirst(safeObjectEntries(rawInks))) {
    if (isForbiddenSwatchKey(name) || !isValidInkManagerKey(name)) continue;
    if (!isPlainObjectRecord(entry)) continue;
    const plate = normalizeSpotPlateKey(name);
    if (!map.has(plate)) {
      map.set(plate, { key: name, entry });
    }
  }
  return map;
};
