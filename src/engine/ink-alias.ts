/**
 * Ink Manager `aliasTo` cycle guard (DOM-free pure engine helper).
 *
 * @file src/engine/ink-alias.ts
 */

import {
  FORBIDDEN_ALIAS_TARGETS,
  FORBIDDEN_SWATCH_KEYS,
  type SpotInkOverride,
} from "../types";
import {
  breakPlateAliasCycles,
  isCustomSpotBaseSwatch,
  tryNormalizeSwatchEntry,
} from "./color-resolver";
import {
  compareSpotPlateKeys,
  isForbiddenSwatchKey,
  isSameInkPlate,
  isValidInkAliasTargetName,
  isValidInkManagerKey,
  normalizeSpotPlateKey,
} from "./spot-color/plate-identity";
import {
  isPlainObjectRecord,
  safeDeepClonePlainValue,
  safeDeleteOwnProp,
  safeHasOwn,
  safeIsArray,
  safeObjectEntries,
  safeObjectKeys,
  safeReadAliasTo,
  safeReadProp,
  safeShallowClonePlainRecord,
} from "./spot-color/safe-record";

export {
  compareSpotPlateKeys,
  isSameInkPlate,
  isValidInkAliasTargetName,
  isValidInkManagerKey,
};

/** Prototype-pollution / reserved object keys forbidden in ink maps and swatch identifiers. */
export const FORBIDDEN_INK_KEYS: ReadonlySet<string> = FORBIDDEN_SWATCH_KEYS;

/**
 * Ink Manager `aliasTo` 대상으로 허용할 수 없는 시스템 스와치 및 PDF 예약 별색명.
 * `@publix/core`의 `FORBIDDEN_ALIAS_TARGETS`와 1:1 일치해야 한다.
 */
export const INVALID_ALIAS_TARGETS: ReadonlySet<string> = FORBIDDEN_ALIAS_TARGETS;

/**
 * Validates whether a custom swatch entry defined in `doc.colors` is eligible
 * as an `inkManager.inks[k].aliasTo` target.
 * Must be a non-system base spot swatch with a valid PDF spot colorant name.
 */
export const isValidCustomSpotAliasSwatch = (
  name: string,
  entry: unknown,
): boolean => {
  if (!isValidInkManagerKey(name)) return false;
  if (INVALID_ALIAS_TARGETS.has(name)) return false;
  if (!isPlainObjectRecord(entry)) return false;
  const normalized = tryNormalizeSwatchEntry(entry as Parameters<typeof tryNormalizeSwatchEntry>[0]);
  return isCustomSpotBaseSwatch(normalized, name);
};

/**
 * Breaks cycles in `inkManager.inks` by removing the deterministic back-edge
 * that closes each traversal. Self-aliases (including NFC/NFD and
 * case-insensitive plate matches) are removed from the starting entry.
 *
 * @param inks - Mutable per-ink override map keyed by ink name.
 * @returns Nothing; mutates `inks` in place.
 * @throws This function does not throw.
 * @example
 * ```ts
 * const inks = { SpotA: { aliasTo: "SpotB" }, SpotB: { aliasTo: "SpotA" } };
 * breakInkAliasCycles(inks);
 * // SpotA -> SpotB, SpotB.aliasTo === undefined
 * ```
 */
const clearAliasToSafe = (
  inks: Record<string, SpotInkOverride>,
  key: string,
  entry: SpotInkOverride,
): SpotInkOverride => {
  if (safeDeleteOwnProp(entry, "aliasTo")) {
    return entry;
  }
  try {
    if (!Object.isFrozen(inks)) {
      const keyDesc = Object.getOwnPropertyDescriptor(inks, key);
      if (!keyDesc || keyDesc.writable) {
        const copy = safeShallowClonePlainRecord(entry, "skip") as
          | (SpotInkOverride & Record<string, unknown>)
          | undefined;
        if (copy !== undefined) {
          const seen = new WeakMap<object, unknown>([[entry, copy]]);
          for (const [propKey, propVal] of safeObjectEntries(copy)) {
            if (isPlainObjectRecord(propVal) || safeIsArray(propVal)) {
              copy[propKey] = safeDeepClonePlainValue(propVal, "skip", seen, 1);
            }
          }
          safeDeleteOwnProp(copy, "aliasTo");
          inks[key] = copy;
          return copy;
        }
      }
    }
  } catch {
    // throwing Proxy(inks/key descriptor) — 원본 엔트리를 그대로 반환한다.
  }
  return entry;
};

export const breakInkAliasCycles = (inks: Record<string, SpotInkOverride>): void => {
  if (!isPlainObjectRecord(inks)) return;
  const plateToKey = new Map<string, string>();
  const validKeys: string[] = [];
  const validEntries = new Map<string, SpotInkOverride>();
  for (const key of safeObjectKeys(inks)) {
    if (isForbiddenSwatchKey(key) || !isValidInkManagerKey(key)) continue;
    const rawEntry = safeReadProp(inks, key);
    if (!isPlainObjectRecord(rawEntry)) continue;
    validKeys.push(key);
    validEntries.set(key, rawEntry as SpotInkOverride);
    const plate = normalizeSpotPlateKey(key);
    const prevKey = plateToKey.get(plate);
    if (prevKey !== undefined) {
      // color-resolver.ts와 동일한 NFC 우선 + UTF-16 오름차순 결정론적 규칙 (SSOT)
      if (compareSpotPlateKeys(key, prevKey) >= 0) continue;
    }
    plateToKey.set(plate, key);
  }
  // Pass 1: color-resolver.ts와 1:1 동일한 SSOT 그래프 알고리즘으로 정본 키 그래프의 순환 간선 제거
  const canonicalEntries = new Map<string, SpotInkOverride>();
  for (const [plate, key] of plateToKey.entries()) {
    const entry = validEntries.get(key);
    if (entry !== undefined) {
      canonicalEntries.set(plate, entry);
    }
  }
  breakPlateAliasCycles(canonicalEntries, (plate, entry) => {
    const key = plateToKey.get(plate);
    if (key === undefined) return;
    const nextEntry = clearAliasToSafe(inks, key, entry);
    canonicalEntries.set(plate, nextEntry);
  });
  // Pass 2: 섀도된 비정본 키(예: NFC 공존 시 NFD 키)는 정본 간선을 변이하지 않고
  // 자신의 직접 자기참조(self-plate)만 정리한다.
  for (const key of validKeys) {
    const plate = normalizeSpotPlateKey(key);
    if (plateToKey.get(plate) === key) continue;
    const entry = validEntries.get(key);
    if (entry === undefined) continue;
    const next = safeReadAliasTo(entry);
    if (typeof next === "string" && next !== "" && normalizeSpotPlateKey(next) === plate) {
      clearAliasToSafe(inks, key, entry);
    }
  }
};

export interface RemapInkOverridesOptions {
  /**
   * 키 자체의 유효성 추가 검사 (예: `color-references.ts`의 `isValidInkManagerKey(nextKey)`).
   * 생략 시 `isForbiddenSwatchKey` 차단만 수행한다.
   */
  isKeyAllowed?: (origKey: string, mappedKey: string) => boolean;
  /**
   * 비생존(리매핑된) 키의 타깃 허용 여부 (예: `color-references.ts`의 `!isNonSpotInkTarget(doc, nextKey)`).
   */
  isRemappedTargetAllowed?: (mappedKey: string) => boolean;
  /**
   * 리매핑된 `aliasTo`가 무효한지 판별 (예: `color-references.ts`의 `isInvalidAliasTarget(doc, aliasTo)`).
   * `true`를 반환하면 해당 `aliasTo`를 제거한다.
   */
  isAliasTargetInvalid?: (aliasTo: string) => boolean;
  /**
   * 자기-alias 및 무효 aliasTo 제거 후 엔트리가 유효한지 판별.
   */
  isEntryValid: (mappedKey: string, entry: Record<string, unknown>) => boolean;
  /**
   * Pass 1/Pass 2 이후에도 미점유된 슬롯에 한해 무효 생존 키를 원형 보존할지 여부.
   * `book-sync.ts`의 `targetHadInvalidEntries` 감지 계약 유지 시 `true`. 기본값 `false`.
   */
  preserveInvalidSurvivingFallback?: boolean;
  /**
   * 결과 맵을 `Object.create(null)`로 생성할지 여부. 기본값 `true`.
   */
  nullPrototype?: boolean;
}

/**
 * `inkManager.inks` 맵의 키와 `aliasTo`를 단일 SSOT 3-Pass 규칙으로 리매핑한다.
 */
export const remapInkOverridesMap = (
  inks: Record<string, unknown>,
  remapKey: (name: string) => string,
  options: RemapInkOverridesOptions,
): Record<string, SpotInkOverride> => {
  const result: Record<string, SpotInkOverride> =
    options.nullPrototype === false ? {} : Object.create(null);
  const nonSurviving: Array<[string, string, Record<string, unknown>]> = [];
  const invalidSurvivingFallback: Array<[string, Record<string, unknown>]> = [];

  const readPlainRecordOnce = (
    rawValue: unknown,
  ): { record: Record<string, unknown>; hadThrow: boolean } | undefined => {
    if (!isPlainObjectRecord(rawValue)) return undefined;
    let keys: string[];
    try {
      keys = Object.keys(rawValue);
    } catch {
      return undefined;
    }
    const record: Record<string, unknown> = {};
    let hadThrow = false;
    for (const key of keys) {
      if (isForbiddenSwatchKey(key)) continue;
      try {
        record[key] = rawValue[key];
      } catch {
        hadThrow = true;
      }
    }
    return { record, hadThrow };
  };

  const transformSnapshot = (
    mappedKey: string,
    snapshot: Record<string, unknown>,
  ): Record<string, unknown> => {
    const entry: Record<string, unknown> = { ...snapshot };
    if (typeof entry.aliasTo === "string") {
      if (entry.aliasTo.trim() === "") {
        delete entry.aliasTo;
      } else {
        const nextAlias = remapKey(entry.aliasTo);
        if (
          nextAlias.trim() === "" ||
          isForbiddenSwatchKey(nextAlias) ||
          options.isAliasTargetInvalid?.(nextAlias) ||
          isSameInkPlate(mappedKey, nextAlias)
        ) {
          delete entry.aliasTo;
        } else {
          entry.aliasTo = nextAlias;
        }
      }
    } else if ("aliasTo" in entry) {
      delete entry.aliasTo;
    }
    return entry;
  };

  if (!isPlainObjectRecord(inks)) return result;
  for (const [origKey, rawVal] of safeObjectEntries(inks)) {
    const mappedKey = origKey !== "" ? remapKey(origKey) : origKey;
    if (isForbiddenSwatchKey(origKey) || isForbiddenSwatchKey(mappedKey)) continue;
    if (options.isKeyAllowed && !options.isKeyAllowed(origKey, mappedKey)) continue;

    // 단일 읽기 패스: rawVal의 각 getter는 최대 1회만 호출된다.
    const snap = readPlainRecordOnce(rawVal);
    const transformed = snap && !snap.hadThrow ? transformSnapshot(mappedKey, snap.record) : undefined;
    if (origKey === mappedKey) {
      if (transformed !== undefined && options.isEntryValid(mappedKey, transformed)) {
        result[mappedKey] = transformed as SpotInkOverride;
      } else if (options.preserveInvalidSurvivingFallback) {
        if (transformed !== undefined) {
          invalidSurvivingFallback.push([mappedKey, transformed]);
        } else if (snap !== undefined) {
          invalidSurvivingFallback.push([mappedKey, snap.record]);
        } else if (!isPlainObjectRecord(rawVal)) {
          invalidSurvivingFallback.push([mappedKey, rawVal as Record<string, unknown>]);
        }
      }
    } else {
      if (options.isRemappedTargetAllowed && !options.isRemappedTargetAllowed(mappedKey)) continue;
      if (transformed !== undefined) {
        nonSurviving.push([origKey, mappedKey, transformed]);
      }
    }
  }

  nonSurviving.sort((a, b) => compareSpotPlateKeys(a[0], b[0]));
  for (const [, mappedKey, transformed] of nonSurviving) {
    if (
      !safeHasOwn(result, mappedKey) &&
      options.isEntryValid(mappedKey, transformed)
    ) {
      result[mappedKey] = transformed as SpotInkOverride;
    }
  }

  if (options.preserveInvalidSurvivingFallback) {
    for (const [mappedKey, fallbackVal] of invalidSurvivingFallback) {
      if (!safeHasOwn(result, mappedKey)) {
        result[mappedKey] = fallbackVal as SpotInkOverride;
      }
    }
  }

  return result;
};

export interface MergeInkOverridesByPlateOptions {
  /** 유효 키 판정 (기본 `isValidInkManagerKey`). */
  isValidKey?: (key: string) => boolean;
  /** 원본 잉크 엔트리를 `SpotInkOverride`로 정규화한다. */
  sanitizeEntry: (raw: unknown) => SpotInkOverride | undefined;
  /** 무효화(삭제/강등)된 판 키 판정 (선택). */
  isInvalidatedKey?: (key: string) => boolean;
}

/**
 * `inkManager.inks` 두 맵(target/source)을 정규화 판 키 기준으로 결정론적으로 병합한다.
 *
 * - target의 무효 키/엔트리는 `targetHadInvalidEntries = true`로 표시하고 건너뛴다.
 * - 동일 판 키 충돌은 `compareSpotPlateKeys`(NFC 우선 + UTF-16)로 결정론적으로 해소하고,
 *   동률 시 기존 엔트리 우선(`existing.entry` 보존) 규칙을 유지한다.
 * - source는 target 위에 병합되며, 동률 시 낮은 `compareSpotPlateKeys` 키가 승자가 된다.
 * - 말포맷(null/비-plain/throwing getter) 입력에도 예외를 던지지 않는다.
 *
 * @param targetInks - 기존 잉크 맵 (비신뢰 입력 가능)
 * @param sourceInks - 덮어쓸 잉크 맵 (비신뢰 입력 가능)
 * @param options - 키 판정·엔트리 정규화·무효 판 콜백
 * @returns 판 키 → `{ key, entry }` 병합 맵과 target 무효 엔트리 여부
 * @throws 없음
 */
export const mergeInkOverridesByPlate = (
  targetInks: unknown,
  sourceInks: unknown,
  options: MergeInkOverridesByPlateOptions,
): {
  mergedByPlate: Map<string, { key: string; entry: SpotInkOverride }>;
  targetHadInvalidEntries: boolean;
} => {
  const isValidKey = options.isValidKey ?? isValidInkManagerKey;
  const isInvalidatedKey = options.isInvalidatedKey;
  const sanitizeEntry = options.sanitizeEntry;

  const mergedByPlate = new Map<string, { key: string; entry: SpotInkOverride }>();
  let targetHadInvalidEntries = false;

  for (const [inkName, rawValue] of safeObjectEntries(
    isPlainObjectRecord(targetInks) ? targetInks : {},
  )) {
    if (!isValidKey(inkName) || (isInvalidatedKey !== undefined && isInvalidatedKey(inkName))) {
      targetHadInvalidEntries = true;
      continue;
    }
    const cleaned = sanitizeEntry(rawValue);
    if (cleaned === undefined) {
      targetHadInvalidEntries = true;
      continue;
    }
    const plateKey = normalizeSpotPlateKey(inkName);
    const existing = mergedByPlate.get(plateKey);
    if (existing !== undefined) {
      targetHadInvalidEntries = true;
      if (compareSpotPlateKeys(inkName, existing.key) < 0) {
        mergedByPlate.set(plateKey, { key: inkName, entry: { ...existing.entry, ...cleaned } });
      } else {
        mergedByPlate.set(plateKey, { key: existing.key, entry: { ...cleaned, ...existing.entry } });
      }
    } else {
      mergedByPlate.set(plateKey, { key: inkName, entry: cleaned });
    }
  }

  const sourceByPlate = new Map<string, { key: string; entry: SpotInkOverride }>();
  for (const [inkName, rawValue] of safeObjectEntries(
    isPlainObjectRecord(sourceInks) ? sourceInks : {},
  )) {
    if (!isValidKey(inkName) || (isInvalidatedKey !== undefined && isInvalidatedKey(inkName))) {
      continue;
    }
    const cleaned = sanitizeEntry(rawValue);
    if (cleaned === undefined) continue;
    const plateKey = normalizeSpotPlateKey(inkName);
    const existing = sourceByPlate.get(plateKey);
    if (existing !== undefined) {
      if (compareSpotPlateKeys(inkName, existing.key) < 0) {
        sourceByPlate.set(plateKey, { key: inkName, entry: { ...existing.entry, ...cleaned } });
      } else {
        sourceByPlate.set(plateKey, { key: existing.key, entry: { ...cleaned, ...existing.entry } });
      }
    } else {
      sourceByPlate.set(plateKey, { key: inkName, entry: cleaned });
    }
  }

  for (const [plateKey, { key: inkName, entry: cleaned }] of sourceByPlate.entries()) {
    const existing = mergedByPlate.get(plateKey);
    if (existing !== undefined) {
      const winnerKey = compareSpotPlateKeys(inkName, existing.key) < 0 ? inkName : existing.key;
      mergedByPlate.set(plateKey, { key: winnerKey, entry: { ...existing.entry, ...cleaned } });
    } else {
      mergedByPlate.set(plateKey, { key: inkName, entry: cleaned });
    }
  }

  return { mergedByPlate, targetHadInvalidEntries };
};
