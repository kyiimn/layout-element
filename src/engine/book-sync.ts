/**
 * 북 스타일 소스 동기화 엔진 (InDesign Synchronize Options 대응).
 *
 * 스타일 소스 문서의 스타일·색상·마스터·목차 스타일·상호참조 형식·목록·각주/미주
 * 옵션을 대상 문서로 비파괴 동기화한다. 추가 + 이름/키 일치 시 덮어쓰기만 수행하며
 * 대상 문서에만 존재하는 항목은 삭제하지 않는다.
 *
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/book-sync.ts
 */

import type {
  BookData,
  BookSyncOptions,
  CMYKColorSet,
  ColorSwatchEntry,
  CrossReferenceFormatData,
  DocumentData,
  EndnoteOptions,
  FootnoteOptions,
  InkManagerConfig,
  ListDefinition,
  MasterPageData,
  MixedInkGroupDef,
  NamedStyleDefinition,
  NamedStyles,
  SpotInkOverride,
  TocStyleDefinition,
} from "../types";
import {
  MAX_DEVICEN_CHANNELS,
  PDF_PROCESS_COLORANT_NAMES,
  SYSTEM_SWATCH_BLACK,
  SYSTEM_SWATCH_NAMES,
} from "../types";
import {
  decomposeProcessSwatch,
  resolveMixedSpotPlateKey,
  visitDocumentColorSlots,
} from "./color-references";
import {
  isAllowedInkAliasTarget,
  mergeMixedInkComponentsByPlate,
  normalizeMixedInkGroupIdentity,
} from "./spot-color/mixed-ink-rules";
import { compareSpotPlateKeys, remapInkOverridesMap } from "./ink-alias";
import { mapDense, mapDenseWithChange } from "./dense-array";
import {
  indexColorsByEffectivePlate,
  isValidMixedInkSpotComponent,
  normalizeSpotPlateKey,
  resolveEffectiveSpotName,
  safeDeepClonePlainValue,
  safeObjectEntries,
  safeObjectKeys,
  safeReadProp,
  sanitizeSwatchForSerialization,
} from "./color-resolver";
import {
  cleanMasterColorDefaults,
  cleanNoteOptionsColorDefaults,
  cleanParagraphStyleColorDefaults,
  cleanStyleColorDefaults,
  sanitizeInkManagerScalars,
  sanitizeMixedInkGroupInks,
  sanitizeSpotInkOverride,
} from "./document-normalize";

export type BookSyncDocumentReport = {
  documentId: string;
  added: string[];
  updated: string[];
  unchanged: string[];
  counts: { added: number; updated: number; unchanged: number };
};

export type BookSyncDocumentResult = {
  document: DocumentData;
  report: BookSyncDocumentReport;
};

export type BookSyncResult = {
  book: BookData;
  documents: ReadonlyMap<string, DocumentData>;
  changedDocumentIds: string[];
  reports: BookSyncDocumentReport[];
};

export type BookSyncCategory =
  | "paragraphStyles"
  | "characterStyles"
  | "colors"
  | "masters"
  | "tocStyles"
  | "crossReferenceFormats"
  | "lists"
  | "footnoteOptions"
  | "endnoteOptions";

export type BookSyncDriftItem = {
  category: BookSyncCategory;
  kind: "added" | "updated";
  key: string;
};

export type BookSyncDriftDocument = {
  documentId: string;
  items: readonly BookSyncDriftItem[];
  counts: { added: number; updated: number };
};

export type BookSyncDriftResult = {
  sourceDocumentId: string | null;
  documents: readonly BookSyncDriftDocument[];
  driftedDocumentIds: readonly string[];
};

import { areStructuredValuesEqual } from "./style-resolver";
import {
  isForbiddenSwatchKey,
  isPlainObjectRecord,
  tryNormalizeSwatchEntry,
} from "./color-resolver";
import {
  breakInkAliasCycles,
  INVALID_ALIAS_TARGETS,
  isSameInkPlate,
  isValidCustomSpotAliasSwatch,
  isValidInkAliasTargetName,
  isValidInkManagerKey,
} from "./ink-alias";
import { isNfcCanonical, toNfcCanonical } from "./spot-color/plate-identity";

const clone = <T>(value: T): T => {
  try {
    return structuredClone(value);
  } catch {
    // 범용 폴백: plain/array 값은 복제본을, non-plain 원시/객체는 원본 `value`를 그대로 반환한다.
    const fallback = safeDeepClonePlainValue(value, "skip");
    return (fallback !== undefined ? fallback : value) as T;
  }
};

const normalizeEmptyInks = (cfg: InkManagerConfig): InkManagerConfig => {
  if (cfg.inks !== undefined && safeObjectKeys(cfg.inks).length === 0) {
    const rest: InkManagerConfig = { ...cfg };
    delete rest.inks;
    return rest;
  }
  return cfg;
};

const pruneEmptyInkEntries = (inks: Record<string, SpotInkOverride>): boolean => {
  let removed = false;
  for (const [inkName, entry] of safeObjectEntries(inks)) {
    if (safeObjectKeys(entry).length === 0) {
      delete inks[inkName];
      removed = true;
    }
  }
  return removed;
};

const allocateUniqueId = (preferredId: string, usedIds: Set<string>, prefix: string): string => {
  if (!usedIds.has(preferredId)) {
    usedIds.add(preferredId);
    return preferredId;
  }
  let suffix = 1;
  let candidate = `${prefix}-${preferredId}-${suffix}`;
  while (usedIds.has(candidate)) {
    suffix++;
    candidate = `${prefix}-${preferredId}-${suffix}`;
  }
  usedIds.add(candidate);
  return candidate;
};

type SyncTracker = {
  added: string[];
  updated: string[];
  unchanged: string[];
  record: (kind: "added" | "updated" | "unchanged", key: string) => void;
};

const createTracker = (): SyncTracker => {
  const added: string[] = [];
  const updated: string[] = [];
  const unchanged: string[] = [];
  return {
    added,
    updated,
    unchanged,
    record: (kind, key) => {
      if (kind === "added") added.push(key);
      else if (kind === "updated") updated.push(key);
      else unchanged.push(key);
    },
  };
};

type BookSyncPlanEvent = {
  category: BookSyncCategory;
  kind: "added" | "updated" | "unchanged";
  key: string;
};

type BookSyncPlanOutcome<T> = {
  events: BookSyncPlanEvent[];
  next: T | undefined;
};

const formatBookSyncReportKey = (category: BookSyncCategory, key: string): string => {
  switch (category) {
    case "paragraphStyles":
      return `paragraphStyle:${key}`;
    case "characterStyles":
      return `characterStyle:${key}`;
    case "colors":
      return `color:${key}`;
    case "masters":
      return `master:${key}`;
    case "tocStyles":
      return `tocStyle:${key}`;
    case "crossReferenceFormats":
      return `crossReferenceFormat:${key}`;
    case "lists":
      return `list:${key}`;
    case "footnoteOptions":
      return "footnoteOptions";
    case "endnoteOptions":
      return "endnoteOptions";
  }
};

const isCharacterStyle = (style: NamedStyleDefinition): boolean => style.type === "character";

/**
 * 스타일 소스 문서 ID를 해석하는 단일 규칙.
 *
 * `styleSourceDocumentId`가 북 문서 목록의 멤버면 그 값을 쓰고, 아니면 첫 문서
 * ID를 폴백으로 쓴다(문서가 없으면 `null`). `synchronizeBook`·`detectBookSyncDrift`와
 * 호스트 UI(`@publix/layout-editor`)가 이 함수를 공유해 규칙이 어긋나지 않게 한다.
 *
 * @param book - 북 매니페스트
 * @returns 유효 스타일 소스 문서 ID (북 문서가 없으면 null)
 * @throws 없음
 * @example
 * ```ts
 * resolveBookStyleSourceId({ documents: [{ id: 'd1', ... }] });        // 'd1' (폴백)
 * resolveBookStyleSourceId({ styleSourceDocumentId: 'gone', documents: [{ id: 'd1', ... }] }); // 'd1'
 * resolveBookStyleSourceId({ documents: [] });                         // null
 * ```
 */
export const resolveBookStyleSourceId = (book: BookData): string | null => {
  if (book === null || book === undefined || typeof book !== "object" || Array.isArray(book)) {
    return null;
  }
  try {
    const docs = Array.isArray(book.documents) ? book.documents : [];
    const validDocs = docs.filter(
      (d) => d !== null && typeof d === "object" && typeof d.id === "string",
    );
    const requested = book.styleSourceDocumentId;
    if (typeof requested === "string" && validDocs.some((d) => d.id === requested)) {
      return requested;
    }
    return validDocs[0]?.id ?? null;
  } catch {
    return null;
  }
};

const canonicalizeSyncSwatch = (raw: unknown): CMYKColorSet[string] => {
  const cloned = clone(raw) as CMYKColorSet[string];
  if (raw === null || typeof raw !== "object") return cloned;
  try {
    return sanitizeSwatchForSerialization(cloned);
  } catch {
    return cloned;
  }
};

const canonicalizeSyncStyle = <T extends NamedStyleDefinition>(style: T): T => {
  const cloned = clone(style);
  const nextTextStyle = cleanStyleColorDefaults(cloned.textStyle, { stripDefaultTint: false });
  const nextParagraphStyle = cleanParagraphStyleColorDefaults(cloned.paragraphStyle, {
    stripDefaultTint: false,
  });
  if (nextTextStyle !== cloned.textStyle) {
    if (nextTextStyle === undefined) delete (cloned as Partial<NamedStyleDefinition>).textStyle;
    else cloned.textStyle = nextTextStyle;
  }
  if (nextParagraphStyle !== cloned.paragraphStyle) {
    if (nextParagraphStyle === undefined) {
      delete (cloned as Partial<NamedStyleDefinition>).paragraphStyle;
    } else {
      cloned.paragraphStyle = nextParagraphStyle;
    }
  }
  return cloned;
};

const planNamedStyles = (
  source: NamedStyles | undefined,
  target: NamedStyles | undefined,
  options: BookSyncOptions,
): BookSyncPlanOutcome<NamedStyles> => {
  if (!source || source.length === 0) return { events: [], next: target };
  const events: BookSyncPlanEvent[] = [];
  const next: NamedStyles = target ? mapDense(target, (s) => clone(s)) : [];
  for (const sourceStyle of source) {
    const character = isCharacterStyle(sourceStyle);
    const enabled = character
      ? options.characterStyles !== false
      : options.paragraphStyles !== false;
    if (!enabled) continue;
    const category: BookSyncCategory = character ? "characterStyles" : "paragraphStyles";
    const key = sourceStyle.name;
    const idx = next.findIndex(
      (t) => t.name === sourceStyle.name && isCharacterStyle(t) === character,
    );
    const incoming = canonicalizeSyncStyle(sourceStyle);
    if (idx < 0) {
      next.push(incoming);
      events.push({ category, kind: "added", key });
      continue;
    }
    const existing = next[idx];
    if (existing !== undefined && areStructuredValuesEqual(canonicalizeSyncStyle(existing), incoming)) {
      events.push({ category, kind: "unchanged", key });
    } else {
      next[idx] = incoming;
      events.push({ category, kind: "updated", key });
    }
  }
  return { events, next: next.length > 0 ? next : undefined };
};

/**
 * Tint/Mixed Ink 스와치 DAG에 순환 참조가 있으면 즉시 실패한다.
 *
 * @param colors - 동기화 후 스와치 셋
 * @returns 없음
 * @throws {Error} Tint 부모 체인 또는 Mixed Ink 성분 참조에 사이클이 있을 때
 * @example
 * ```ts
 * assertNoColorSwatchCycle({ TintA: { kind: 'tint', parentName: 'TintB', tint: 50 }, TintB: { kind: 'tint', parentName: 'TintA', tint: 50 } });
 * // Error: Book sync color cycle detected involving swatch "TintA"
 * ```
 */
const toDenseNonNullArray = <T>(raw: unknown): T[] => {
  if (!Array.isArray(raw)) return [];
  const out: T[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (!(i in raw)) continue;
    let item: unknown;
    try {
      item = raw[i];
    } catch {
      continue;
    }
    if (item !== null && item !== undefined) {
      out.push(item as T);
    }
  }
  return out;
};

const assertNoColorSwatchCycle = (colors: CMYKColorSet): void => {
  const colorKeys = safeObjectKeys(colors);
  const ownColorKeys = new Set<string>(colorKeys);
  const state = new Map<string, 1 | 2>();
  const getParents = (name: string): string[] => {
    const entry = safeReadProp(colors, name) as ColorSwatchEntry | undefined;
    if (entry === undefined) return [];
    const normalized = tryNormalizeSwatchEntry(entry);
    if (normalized === undefined) return [];
    if (normalized.kind === "tint") {
      return typeof normalized.parentName === "string" ? [normalized.parentName] : [];
    }
    if (normalized.kind === "mixed-ink" && Array.isArray(normalized.components)) {
      const out: string[] = [];
      for (let i = 0; i < normalized.components.length; i += 1) {
        if (!(i in normalized.components)) continue;
        const comp = normalized.components[i];
        if (isPlainObjectRecord(comp) && comp.type === "spot" && typeof comp.name === "string") {
          out.push(comp.name);
        }
      }
      return out;
    }
    return [];
  };

  // 반복적 명시적 스택 DFS: 15,000+ 비순환 체인에서도 RangeError 스택 오버플로 없음
  for (const startName of colorKeys) {
    if (state.get(startName) === 2) continue;
    const stack: Array<{ name: string; parents: string[]; idx: number }> = [];
    const pushNode = (name: string): void => {
      const mark = state.get(name);
      if (mark === 2) return;
      if (mark === 1) {
        throw new Error(`Book sync color cycle detected involving swatch "${name}"`);
      }
      state.set(name, 1);
      stack.push({ name, parents: getParents(name), idx: 0 });
    };
    pushNode(startName);
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      if (top.idx >= top.parents.length) {
        state.set(top.name, 2);
        stack.pop();
        continue;
      }
      const parent = top.parents[top.idx++]!;
      if (parent === "" || !ownColorKeys.has(parent)) continue;
      pushNode(parent);
    }
  }
};

/**
 * 타깃의 NFC 별색 키를 보존하면서 NFD 소스 스와치를 반영할 때,
 * 소스 `spotName`이 동일 별색판의 NFD 문자열이면 NFC로 정규화해
 * 키(NFC)와 내부 `spotName`(NFC)의 일관성 및 `sync ↔ drift` 멱등성을 보장한다.
 */
const normalizeIncomingForPreservedNfcKey = (
  incoming: ColorSwatchEntry,
  preservedNfcKey: string,
): ColorSwatchEntry => {
  if (
    incoming !== null &&
    typeof incoming === "object" &&
    "kind" in incoming &&
    incoming.kind === "base" &&
    incoming.colorType === "spot" &&
    incoming.systemRole === undefined &&
    typeof incoming.spotName === "string" &&
    !isNfcCanonical(incoming.spotName) &&
    normalizeSpotPlateKey(incoming.spotName) === normalizeSpotPlateKey(preservedNfcKey)
  ) {
    return { ...incoming, spotName: toNfcCanonical(incoming.spotName) };
  }
  return incoming;
};

const planColors = (
  source: CMYKColorSet | undefined,
  target: CMYKColorSet | undefined,
  options: BookSyncOptions,
): BookSyncPlanOutcome<CMYKColorSet> & {
  deletedMixedKeys?: ReadonlySet<string>;
  demotedSpotKeys?: ReadonlySet<string>;
  nfcRemapMap?: ReadonlyMap<string, string>;
} => {
  if (options.colors === false || !source) return { events: [], next: target };
  const names = safeObjectKeys(source);
  if (names.length === 0) return { events: [], next: target };
  const events: BookSyncPlanEvent[] = [];
  const next: CMYKColorSet = {};
  if (target) {
    for (const [key, value] of safeObjectEntries(target)) {
      if (isForbiddenSwatchKey(key)) continue;
      next[key] = clone(value as ColorSwatchEntry);
    }
  }
  const remapSwatchColorRefs = (
    entry: ColorSwatchEntry,
    nfcMap: ReadonlyMap<string, string>,
  ): ColorSwatchEntry => {
    if (nfcMap.size === 0 || !entry || typeof entry !== "object") return entry;
    const rec = entry as unknown as Record<string, unknown>;
    if (rec.kind === "tint" && typeof rec.parentName === "string") {
      const mapped = nfcMap.get(rec.parentName);
      if (mapped !== undefined && mapped !== rec.parentName) {
        return { ...rec, parentName: mapped } as unknown as ColorSwatchEntry;
      }
      return entry;
    }
    if (rec.kind === "mixed-ink" && Array.isArray(rec.components)) {
      const { items: nextComponents, changed: compChanged } = mapDenseWithChange(rec.components, (comp) => {
        if (comp && typeof comp === "object" && comp.type === "spot" && typeof comp.name === "string") {
          const mapped = nfcMap.get(comp.name);
          if (mapped !== undefined && mapped !== comp.name) {
            return { ...comp, name: mapped };
          }
        }
        return comp;
      });
      if (compChanged) {
        return { ...rec, components: nextComponents } as unknown as ColorSwatchEntry;
      }
    }
    return entry;
  };
  const demotedSpotKeys = new Set<string>();
  const demotedBaseKeys = new Set<string>();
  const nfcRemapMap = new Map<string, string>();
  const processColorEntry = (name: string, applyNfcRemap: boolean): void => {
    if (isForbiddenSwatchKey(name)) return;
    const sourceColor = source[name];
    if (sourceColor === undefined) return;
    const rawIncoming = canonicalizeSyncSwatch(sourceColor);
    const incoming = applyNfcRemap && nfcRemapMap.size > 0
      ? remapSwatchColorRefs(rawIncoming, nfcRemapMap)
      : rawIncoming;
    const incomingNorm = tryNormalizeSwatchEntry(incoming);
    let replacedExistingPlateKey = false;
    if (
      incomingNorm?.kind === "base" &&
      incomingNorm.colorType === "spot" &&
      incomingNorm.systemRole === undefined &&
      !Object.prototype.hasOwnProperty.call(next, name)
    ) {
      const incomingPlateKey = normalizeSpotPlateKey(name);
      const sortedExistingKeys = Object.keys(next).sort(compareSpotPlateKeys);
      for (const existingKey of sortedExistingKeys) {
        if (existingKey === name || isForbiddenSwatchKey(existingKey)) continue;
        const existingNorm = tryNormalizeSwatchEntry(next[existingKey]);
        if (
          existingNorm?.kind === "base" &&
          existingNorm.colorType === "spot" &&
          existingNorm.systemRole === undefined &&
          normalizeSpotPlateKey(existingKey) === incomingPlateKey
        ) {
          const incomingIsNfc = isNfcCanonical(name);
          const existingIsNfc = isNfcCanonical(existingKey);
          if (incomingIsNfc || !existingIsNfc) {
            // 소스가 NFC(타깃 NFD 또는 대소문자만 다른 NFC)이거나 둘 다 NFD인 경우:
            // 소스 키를 정식 키로 승격하고 타깃 기존 키를 리매핑 맵에 등록한다.
            delete next[existingKey];
            nfcRemapMap.set(existingKey, name);
            replacedExistingPlateKey = true;
          } else {
            // 타깃 NFC 키 보존 + NFD spotName 정규화 후 값 변경 반영 (sync ↔ drift 멱등성 보장)
            nfcRemapMap.set(name, existingKey);
            const normalizedIncoming = normalizeIncomingForPreservedNfcKey(incoming, existingKey);
            if (areStructuredValuesEqual(canonicalizeSyncSwatch(next[existingKey]), normalizedIncoming)) {
              events.push({ category: "colors", kind: "unchanged", key: existingKey });
            } else {
              next[existingKey] = normalizedIncoming;
              events.push({ category: "colors", kind: "updated", key: existingKey });
            }
            break;
          }
        }
      }
      if (!Object.prototype.hasOwnProperty.call(next, name)) {
        const matchedKey = sortedExistingKeys.find((existingKey) => {
          if (existingKey === name || isForbiddenSwatchKey(existingKey)) return false;
          const existingNorm = tryNormalizeSwatchEntry(next[existingKey]);
          return (
            existingNorm?.kind === "base" &&
            existingNorm.colorType === "spot" &&
            existingNorm.systemRole === undefined &&
            normalizeSpotPlateKey(existingKey) === incomingPlateKey
          );
        });
        if (matchedKey !== undefined) {
          if (!nfcRemapMap.has(name)) nfcRemapMap.set(name, matchedKey);
          return;
        }
      }
    }
    const existing = Object.prototype.hasOwnProperty.call(next, name) ? next[name] : undefined;
    if (existing === undefined) {
      next[name] = incoming;
      events.push({
        category: "colors",
        kind: replacedExistingPlateKey ? "updated" : "added",
        key: name,
      });
    } else if (areStructuredValuesEqual(canonicalizeSyncSwatch(existing), incoming)) {
      events.push({ category: "colors", kind: "unchanged", key: name });
    } else {
      const prevNorm = tryNormalizeSwatchEntry(existing);
      const nextNorm = tryNormalizeSwatchEntry(incoming);
      const wasCustomSpotBase =
        prevNorm?.kind === "base" &&
        prevNorm.colorType === "spot" &&
        prevNorm.systemRole === undefined;
      const isStillCustomSpotBase =
        nextNorm?.kind === "base" &&
        nextNorm.colorType === "spot" &&
        nextNorm.systemRole === undefined;
      if (wasCustomSpotBase && !isStillCustomSpotBase) {
        demotedSpotKeys.add(name);
      }
      const wasAnyBase =
        prevNorm?.kind === "base" &&
        prevNorm.systemRole !== "none" &&
        prevNorm.systemRole !== "paper";
      const isStillTintParentBase =
        nextNorm?.kind === "base" &&
        nextNorm.systemRole !== "none" &&
        nextNorm.systemRole !== "paper";
      if (wasAnyBase && !isStillTintParentBase) {
        demotedBaseKeys.add(name);
      }
      next[name] = incoming;
      events.push({ category: "colors", kind: "updated", key: name });
    }
  };
  // Pass 1: Base 스와치를 NFC 우선 정렬로 확정해 비정규 source.colors 내 NFC/NFD 충돌을 결정론적으로 해소한다.
  const baseNames: string[] = [];
  const nonBaseNames: string[] = [];
  for (const name of names) {
    if (isForbiddenSwatchKey(name)) continue;
    const sourceColor = source[name];
    if (sourceColor === undefined) continue;
    const incomingNorm = tryNormalizeSwatchEntry(canonicalizeSyncSwatch(sourceColor));
    if (incomingNorm?.kind === "base") {
      baseNames.push(name);
    } else {
      nonBaseNames.push(name);
    }
  }
  baseNames.sort(compareSpotPlateKeys);
  const handledSourceSpotPlates = new Map<string, string>();
  for (const name of baseNames) {
    const sourceColor = source[name];
    const incomingNorm = sourceColor !== undefined
      ? tryNormalizeSwatchEntry(canonicalizeSyncSwatch(sourceColor))
      : undefined;
    if (
      incomingNorm?.kind === "base" &&
      incomingNorm.colorType === "spot" &&
      incomingNorm.systemRole === undefined
    ) {
      const plateKey = normalizeSpotPlateKey(name);
      const winnerKey = handledSourceSpotPlates.get(plateKey);
      if (winnerKey !== undefined) {
        const finalTargetKey = nfcRemapMap.get(winnerKey) ?? winnerKey;
        if (name !== finalTargetKey && !nfcRemapMap.has(name)) {
          nfcRemapMap.set(name, finalTargetKey);
        }
        continue;
      }
      handledSourceSpotPlates.set(plateKey, name);
    }
    processColorEntry(name, false);
  }
  // Pass 2: 의존 tint/mixed-ink는 nfcRemapMap으로 선리매핑한 뒤 비교·반영한다(sync ↔ drift 멱등성 보장).
  for (const name of nonBaseNames) processColorEntry(name, true);
  if (nfcRemapMap.size > 0) {
    for (const [entryKey, entry] of Object.entries(next)) {
      if (isForbiddenSwatchKey(entryKey) || !entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      if (rec.kind === "tint" && typeof rec.parentName === "string") {
        const mapped = nfcRemapMap.get(rec.parentName);
        if (mapped !== undefined) rec.parentName = mapped;
      } else if (rec.kind === "mixed-ink" && Array.isArray(rec.components)) {
        for (const comp of rec.components) {
          if (comp && typeof comp === "object" && comp.type === "spot" && typeof comp.name === "string") {
            const mapped = nfcRemapMap.get(comp.name);
            if (mapped !== undefined) comp.name = mapped;
          }
        }
        rec.components = mergeMixedInkComponentsByPlate(
          rec.components as import("../types").MixedInkComponent[],
          (comp) => resolveMixedSpotPlateKey(next, comp.name),
        );
      }
    }
  }
  const invalidatedKeys = new Set<string>([...demotedSpotKeys, ...demotedBaseKeys]);
  const deletedMixedKeys = new Set<string>();
  const recordedUpdatedMixed = new Set<string>();
  let changed = invalidatedKeys.size > 0;
  while (changed) {
    changed = false;
    for (const [entryKey, entry] of Object.entries(next)) {
      if (isForbiddenSwatchKey(entryKey)) continue;
      const norm = tryNormalizeSwatchEntry(entry);
      if (!norm) continue;
      if (norm.kind === "tint") {
        const parentEntry = Object.prototype.hasOwnProperty.call(next, norm.parentName)
          ? next[norm.parentName]
          : undefined;
        const parentNorm = parentEntry !== undefined ? tryNormalizeSwatchEntry(parentEntry) : undefined;
        const parentInvalidForTint =
          deletedMixedKeys.has(norm.parentName) ||
          (invalidatedKeys.has(norm.parentName) &&
            (parentNorm === undefined ||
              parentNorm.kind !== "base" ||
              parentNorm.systemRole === "none" ||
              parentNorm.systemRole === "paper"));
        if (parentInvalidForTint) {
          delete next[entryKey];
          deletedMixedKeys.add(entryKey);
          invalidatedKeys.add(entryKey);
          changed = true;
          if (!recordedUpdatedMixed.has(entryKey)) {
            recordedUpdatedMixed.add(entryKey);
            events.push({ category: "colors", kind: "updated", key: entryKey });
          }
          continue;
        }
      }
      if (norm.kind !== "mixed-ink") continue;
      const touchesInvalidated = norm.components.some(
        (comp) => comp.type === "spot" && invalidatedKeys.has(comp.name),
      );
      if (!touchesInvalidated) continue;
      const rewritten: import("../types").MixedInkComponent[] = [];
      for (const comp of norm.components) {
        if (comp.type !== "spot" || !invalidatedKeys.has(comp.name)) {
          rewritten.push({ ...comp });
          continue;
        }
        const replacement = Object.prototype.hasOwnProperty.call(next, comp.name)
          ? tryNormalizeSwatchEntry(next[comp.name])
          : undefined;
        if (replacement?.kind === "base" && replacement.colorType === "process") {
          rewritten.push(...decomposeProcessSwatch(replacement, comp.tint));
        }
      }
      const validComponents = mergeMixedInkComponentsByPlate(
        rewritten.filter(
          (comp) => comp.type === "process" || isValidMixedInkSpotComponent(next, comp.name),
        ),
        (comp) => resolveMixedSpotPlateKey(next, comp.name),
      );
      const hasSpot = validComponents.some((comp) => comp.type === "spot");
      if (validComponents.length === 0 || !hasSpot || validComponents.length > MAX_DEVICEN_CHANNELS) {
        delete next[entryKey];
        deletedMixedKeys.add(entryKey);
        invalidatedKeys.add(entryKey);
        changed = true;
        if (!recordedUpdatedMixed.has(entryKey)) {
          recordedUpdatedMixed.add(entryKey);
          events.push({ category: "colors", kind: "updated", key: entryKey });
        }
      } else {
        next[entryKey] = { ...norm, components: validComponents };
        if (!recordedUpdatedMixed.has(entryKey)) {
          recordedUpdatedMixed.add(entryKey);
          events.push({ category: "colors", kind: "updated", key: entryKey });
        }
      }
    }
  }
  const nextColors = Object.keys(next).length > 0 ? next : undefined;
  if (nextColors !== undefined) assertNoColorSwatchCycle(nextColors);
  return {
    events,
    next: nextColors,
    ...(deletedMixedKeys.size > 0 ? { deletedMixedKeys } : {}),
    ...(demotedSpotKeys.size > 0 ? { demotedSpotKeys } : {}),
    ...(nfcRemapMap.size > 0 ? { nfcRemapMap } : {}),
  };
};

const planMixedInkGroups = (
  source: MixedInkGroupDef[] | undefined,
  target: MixedInkGroupDef[] | undefined,
  options: BookSyncOptions,
  colors?: CMYKColorSet,
): BookSyncPlanOutcome<MixedInkGroupDef[]> => {
  if (options.colors === false) {
    return { events: [], next: target };
  }
  const sourceGroups = Array.isArray(source) ? source : [];
  const targetGroups = Array.isArray(target) ? target : [];
  if (sourceGroups.length === 0 && targetGroups.length === 0) {
    return { events: [], next: target };
  }

  const eventByKey = new Map<string, BookSyncPlanEvent>();
  const recordEvent = (kind: BookSyncPlanEvent["kind"], key: string): void => {
    const existing = eventByKey.get(key);
    if (!existing) {
      eventByKey.set(key, { category: "colors", kind, key });
      return;
    }
    if (existing.kind === "unchanged" && kind === "updated") {
      eventByKey.set(key, { category: "colors", kind: "updated", key });
    }
  };
  let mutated = false;
  const next: MixedInkGroupDef[] = [];
  for (const g of targetGroups) {
    const identity = normalizeMixedInkGroupIdentity(g);
    if (identity !== undefined) {
      next.push(clone(g as MixedInkGroupDef));
    } else {
      mutated = true;
    }
  }
  const targetGroupIds = new Set(next.map((g) => g.id));

  for (const sourceGroup of sourceGroups) {
    const identity = normalizeMixedInkGroupIdentity(sourceGroup);
    if (identity === undefined) continue;
    const key = `mixedInkGroup:${identity.id}`;
    const idx = next.findIndex((g) => g.id === identity.id);
    const incoming = clone(sourceGroup as MixedInkGroupDef);
    if (idx < 0) {
      next.push(incoming);
      recordEvent("added", key);
      mutated = true;
      continue;
    }
    const existing = next[idx];
    if (existing !== undefined && areStructuredValuesEqual(existing, incoming)) {
      recordEvent("unchanged", key);
    } else {
      next[idx] = incoming;
      recordEvent("updated", key);
      mutated = true;
    }
  }

  {
    const effectiveColors = colors ?? {};
    const recordDroppedGroup = (groupId: string, key: string): void => {
      if (!targetGroupIds.has(groupId)) {
        eventByKey.delete(key);
      } else {
        recordEvent("updated", key);
        mutated = true;
      }
    };
    const filtered: MixedInkGroupDef[] = [];
    for (const group of next) {
      const key = `mixedInkGroup:${group.id}`;
      const validInks = sanitizeMixedInkGroupInks(group.inks, effectiveColors);
      if (validInks === undefined) {
        recordDroppedGroup(group.id, key);
        continue;
      }
      if (!areStructuredValuesEqual(group.inks, validInks)) {
        filtered.push({ ...group, inks: validInks });
        recordEvent("updated", key);
        mutated = true;
      } else {
        filtered.push(group);
      }
    }
    const nextGroups = filtered.length > 0 ? filtered : undefined;
    if (!mutated && sourceGroups.length === 0) {
      return { events: [], next: target };
    }
    if (
      (nextGroups !== undefined &&
        areStructuredValuesEqual(targetGroups, nextGroups) &&
        Array.from(eventByKey.values()).every((e) => e.kind === "unchanged")) ||
      (areStructuredValuesEqual(targetGroups, filtered) && eventByKey.size === 0)
    ) {
      return { events: Array.from(eventByKey.values()), next: target };
    }
    return {
      events: Array.from(eventByKey.values()),
      next: nextGroups,
    };
  }
};

const buildValidColorNames = (colors: CMYKColorSet | undefined): Set<string> => {
  const names = new Set<string>([
    ...Array.from(SYSTEM_SWATCH_NAMES).filter((name) => !INVALID_ALIAS_TARGETS.has(name)),
    ...PDF_PROCESS_COLORANT_NAMES,
  ]);
  for (const [name, value] of safeObjectEntries(colors ?? {})) {
    if (!isValidCustomSpotAliasSwatch(name, value)) continue;
    names.add(name);
    const normalized = tryNormalizeSwatchEntry(value as ColorSwatchEntry);
    if (
      normalized?.kind === "base" &&
      normalized.colorType === "spot" &&
      normalized.systemRole === undefined
    ) {
      const effectiveSpotName = resolveEffectiveSpotName(normalized.spotName, name);
      if (effectiveSpotName !== undefined && effectiveSpotName !== "") {
        names.add(effectiveSpotName);
      }
    }
  }
  return names;
};

const planInkManager = (
  source: InkManagerConfig | undefined,
  target: InkManagerConfig | undefined,
  options: BookSyncOptions,
  validColorNames?: ReadonlySet<string>,
  definedColors?: CMYKColorSet,
  deletedMixedKeys?: ReadonlySet<string>,
  demotedSpotKeys?: ReadonlySet<string>,
): BookSyncPlanOutcome<InkManagerConfig> => {
  if (options.colors === false) {
    return { events: [], next: target };
  }
  if (source === undefined && target === undefined) {
    return { events: [], next: undefined };
  }
  const key = "inkManager";
  const isAdded = target === undefined;
  let targetHadInvalidEntries = false;
  const deletedMixedPlateKeys = deletedMixedKeys
    ? new Set(Array.from(deletedMixedKeys, (k) => normalizeSpotPlateKey(k)))
    : undefined;
  const demotedSpotPlateKeys = demotedSpotKeys
    ? new Set(Array.from(demotedSpotKeys, (k) => normalizeSpotPlateKey(k)))
    : undefined;
  const validPlateKeys = validColorNames
    ? new Set(Array.from(validColorNames, (k) => normalizeSpotPlateKey(k)))
    : undefined;
  const definedPlateKeys = definedColors
    ? new Set(
        indexColorsByEffectivePlate(definedColors, (colorKey, colorEntry) => {
          const normalized = tryNormalizeSwatchEntry(colorEntry as ColorSwatchEntry);
          if (
            normalized === undefined ||
            normalized.kind !== "base" ||
            normalized.colorType !== "spot" ||
            normalized.systemRole !== undefined
          ) {
            return { isCustomSpot: false };
          }
          const effectiveSpotName = resolveEffectiveSpotName(normalized.spotName, colorKey);
          return { isCustomSpot: true, effectiveSpotName };
        }).keys(),
      )
    : undefined;
  const isInvalidatedInkKey = (inkName: string): boolean => {
    const pKey = normalizeSpotPlateKey(inkName);
    return Boolean(deletedMixedPlateKeys?.has(pKey) || demotedSpotPlateKeys?.has(pKey));
  };

  const mergedByPlate = new Map<string, { key: string; entry: SpotInkOverride }>();
  for (const [inkName, rawValue] of safeObjectEntries(
    isPlainObjectRecord(target?.inks) ? target.inks : {},
  )) {
    if (!isValidInkManagerKey(inkName) || isInvalidatedInkKey(inkName)) {
      targetHadInvalidEntries = true;
      continue;
    }
    const cleaned = sanitizeSpotInkOverride(rawValue);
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
    isPlainObjectRecord(source?.inks) ? source.inks : {},
  )) {
    if (!isValidInkManagerKey(inkName) || isInvalidatedInkKey(inkName)) continue;
    const cleaned = sanitizeSpotInkOverride(rawValue);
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
  const mergedInks: Record<string, SpotInkOverride> = {};
  const sortedEntries = Array.from(mergedByPlate.values()).sort((a, b) =>
    compareSpotPlateKeys(a.key, b.key),
  );
  for (const { key: inkKey, entry } of sortedEntries) {
    mergedInks[inkKey] = entry;
  }
  if (validPlateKeys !== undefined) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const [inkName, entry] of Object.entries(mergedInks)) {
        const aliasTo = entry.aliasTo;
        if (typeof aliasTo === "string" && aliasTo !== "") {
          if (!isValidInkAliasTargetName(aliasTo) || isSameInkPlate(inkName, aliasTo)) {
            delete entry.aliasTo;
            changed = true;
            continue;
          }
          const isAllowedAlias = isAllowedInkAliasTarget(aliasTo, {
            deletedMixedPlateKeys,
            demotedSpotPlateKeys,
            definedPlateKeys,
            validPlateKeys,
            isValidCustomSpot: () => false,
          });
          if (!isAllowedAlias) {
            delete entry.aliasTo;
            changed = true;
          }
        } else if (aliasTo !== undefined) {
          delete entry.aliasTo;
          changed = true;
        }
      }
      if (pruneEmptyInkEntries(mergedInks)) {
        changed = true;
      }
    }
  }
  breakInkAliasCycles(mergedInks);
  pruneEmptyInkEntries(mergedInks);
  const hasInks = Object.keys(mergedInks).length > 0;
  const targetScalars = target ? sanitizeInkManagerScalars(target) : {};
  const sourceScalars = source !== undefined ? sanitizeInkManagerScalars(source) : {};
  const merged: InkManagerConfig = {
    ...targetScalars,
    ...sourceScalars,
    ...(hasInks ? { inks: mergedInks } : {}),
  };
  const hasMergedFields = Object.keys(merged).length > 0;
  if (isAdded) {
    if (!hasMergedFields) {
      return { events: [], next: undefined };
    }
    return { events: [{ category: "colors", kind: "added", key }], next: merged };
  }
  const normalizedTarget = normalizeEmptyInks(target);
  const nextValue = hasMergedFields ? merged : undefined;
  if (source === undefined) {
    if (!targetHadInvalidEntries && areStructuredValuesEqual(normalizedTarget, merged)) {
      return { events: [], next: target };
    }
    return { events: [{ category: "colors", kind: "updated", key }], next: nextValue };
  }
  if (!hasMergedFields && Object.keys(normalizedTarget).length === 0) {
    if (targetHadInvalidEntries) {
      return { events: [{ category: "colors", kind: "updated", key }], next: undefined };
    }
    return { events: [{ category: "colors", kind: "unchanged", key }], next: target };
  }
  if (areStructuredValuesEqual(normalizedTarget, merged)) {
    return { events: [{ category: "colors", kind: "unchanged", key }], next: target };
  }
  return { events: [{ category: "colors", kind: "updated", key }], next: nextValue };
};

const masterMatchKey = (master: MasterPageData): string =>
  master.prefix && master.prefix.length > 0 ? master.prefix : master.name;

const planMasters = (
  source: MasterPageData[] | undefined,
  target: MasterPageData[] | undefined,
  options: BookSyncOptions,
): BookSyncPlanOutcome<MasterPageData[]> => {
  if (options.masters === false || !source || source.length === 0) {
    return { events: [], next: target };
  }
  const events: BookSyncPlanEvent[] = [];
  const next: MasterPageData[] = target ? mapDense(target, (m) => clone(m)) : [];

  const usedMasterIds = new Set(next.map((m) => m.id));
  const claimedTargetIndices = new Set<number>();
  const sourceIdToTargetId = new Map<string, string>();
  const matchedTargetIndexBySourceId = new Map<string, number>();
  const isUnclaimed = (i: number): boolean => !claimedTargetIndices.has(i);
  for (const sm of source) {
    let idx = -1;
    if (sm.prefix.length > 0) {
      // prefix가 있는 마스터는 같은 prefix 안에서만 매칭한다 — 이름 일치를 우선하고,
      // prefix가 다른 타깃을 이름만으로 매칭해 덮어쓰지 않는다(불일치 시 신규 추가).
      idx = next.findIndex(
        (tm, i) => isUnclaimed(i) && tm.prefix === sm.prefix && tm.name === sm.name,
      );
      if (idx < 0) {
        idx = next.findIndex((tm, i) => isUnclaimed(i) && tm.prefix === sm.prefix);
      }
    } else {
      // 빈 prefix 마스터는 빈 prefix 타깃과만 이름으로 매칭한다 — prefix가 있는 타깃을
      // 이름만으로 덮어쓰지 않는다(불일치 시 신규 추가).
      idx = next.findIndex(
        (tm, i) => isUnclaimed(i) && tm.prefix.length === 0 && tm.name === sm.name,
      );
    }
    const matched = idx >= 0 ? next[idx] : undefined;
    const targetId = matched !== undefined ? matched.id : allocateUniqueId(sm.id, usedMasterIds, "master");
    sourceIdToTargetId.set(sm.id, targetId);
    if (idx >= 0) {
      claimedTargetIndices.add(idx);
      matchedTargetIndexBySourceId.set(sm.id, idx);
    }
  }

  for (const sm of source) {
    const key = masterMatchKey(sm);
    const targetId = sourceIdToTargetId.get(sm.id) ?? sm.id;
    // 리매핑 불가능한 참조(소스 마스터 집합에 없는 basedOnMasterId)는 제거한다 —
    // InDesign은 기반 마스터가 없으면 [없음]으로 취급한다.
    const remappedBasedOn =
      sm.basedOnMasterId !== undefined
        ? sourceIdToTargetId.get(sm.basedOnMasterId)
        : undefined;
    const rawIncoming: MasterPageData = {
      ...clone(sm),
      id: targetId,
      ...(remappedBasedOn !== undefined && { basedOnMasterId: remappedBasedOn }),
    };
    if (remappedBasedOn === undefined) delete (rawIncoming as Partial<MasterPageData>).basedOnMasterId;
    const incoming = cleanMasterColorDefaults(rawIncoming);

    const idx = matchedTargetIndexBySourceId.get(sm.id);
    if (idx === undefined) {
      next.push(incoming);
      events.push({ category: "masters", kind: "added", key });
    } else if (areStructuredValuesEqual(cleanMasterColorDefaults(clone(next[idx]!)), incoming)) {
      events.push({ category: "masters", kind: "unchanged", key });
    } else {
      next[idx] = incoming;
      events.push({ category: "masters", kind: "updated", key });
    }
  }
  return { events, next: next.length > 0 ? next : undefined };
};

const planNamedRegistry = <T extends { id: string; name: string }>(
  source: T[] | undefined,
  target: T[] | undefined,
  enabled: boolean,
  category: "tocStyles" | "crossReferenceFormats",
): BookSyncPlanOutcome<T[]> => {
  if (!enabled || !source || source.length === 0) return { events: [], next: target };
  const events: BookSyncPlanEvent[] = [];
  const next: T[] = target ? mapDense(target, (item) => clone(item)) : [];
  const usedIds = new Set(next.map((item) => item.id));
  for (const sourceItem of source) {
    const key = sourceItem.name;
    const idx = next.findIndex((t) => t.name === sourceItem.name);
    if (idx < 0) {
      const assignedId = allocateUniqueId(sourceItem.id, usedIds, category === "tocStyles" ? "tocStyle" : "crossReferenceFormat");
      next.push({ ...clone(sourceItem), id: assignedId });
      events.push({ category, kind: "added", key });
      continue;
    }
    const existingItem = next[idx];
    if (existingItem === undefined) continue;
    const incoming = { ...clone(sourceItem), id: existingItem.id };
    if (areStructuredValuesEqual(existingItem, incoming)) {
      events.push({ category, kind: "unchanged", key });
    } else {
      next[idx] = incoming;
      events.push({ category, kind: "updated", key });
    }
  }
  return { events, next: next.length > 0 ? next : undefined };
};

const planLists = (
  source: ListDefinition[] | undefined,
  target: ListDefinition[] | undefined,
  options: BookSyncOptions,
): BookSyncPlanOutcome<ListDefinition[]> => {
  if (options.lists === false || !source || source.length === 0) {
    return { events: [], next: target };
  }
  const events: BookSyncPlanEvent[] = [];
  const next: ListDefinition[] = target ? mapDense(target, (l) => clone(l)) : [];
  for (const sourceList of source) {
    const key = sourceList.name;
    const idx = next.findIndex((l) => l.name === sourceList.name);
    const incoming = clone(sourceList);
    if (idx < 0) {
      next.push(incoming);
      events.push({ category: "lists", kind: "added", key });
    } else if (areStructuredValuesEqual(next[idx], incoming)) {
      events.push({ category: "lists", kind: "unchanged", key });
    } else {
      next[idx] = incoming;
      events.push({ category: "lists", kind: "updated", key });
    }
  }
  return { events, next: next.length > 0 ? next : undefined };
};

const planOptionsObject = <T extends object>(
  source: T | undefined,
  target: T | undefined,
  enabled: boolean,
  category: "footnoteOptions" | "endnoteOptions",
): BookSyncPlanOutcome<T> => {
  if (!enabled || source === undefined) return { events: [], next: target };
  const key = category;
  const incoming = cleanNoteOptionsColorDefaults(clone(source));
  if (target === undefined) {
    return { events: [{ category, kind: "added", key }], next: incoming };
  }
  if (areStructuredValuesEqual(cleanNoteOptionsColorDefaults(clone(target)), incoming)) {
    return { events: [{ category, kind: "unchanged", key }], next: target };
  }
  return { events: [{ category, kind: "updated", key }], next: incoming };
};

const remapInkManagerByNfcMap = (
  inkManager: InkManagerConfig | undefined,
  nfcMap: ReadonlyMap<string, string> | undefined,
): InkManagerConfig | undefined => {
  if (!inkManager || !nfcMap || nfcMap.size === 0 || !isPlainObjectRecord(inkManager.inks)) {
    return inkManager;
  }
  const cloned = clone(inkManager);
  cloned.inks = remapInkOverridesMap(
    cloned.inks as Record<string, unknown>,
    (name) => nfcMap.get(name) ?? name,
    {
      isEntryValid: (_mappedKey, entry) => sanitizeSpotInkOverride(entry) !== undefined,
      preserveInvalidSurvivingFallback: true,
    },
  );
  return cloned;
};

const collectRemappedBodyColorKeys = (
  doc: DocumentData,
  nfcRemapMap: ReadonlyMap<string, string> | undefined,
): string[] => {
  if (nfcRemapMap === undefined || nfcRemapMap.size === 0) return [];
  const touchedTargets = new Set<string>();
  const checkMapper = (name: string): string => {
    const mapped = nfcRemapMap.get(name);
    if (mapped !== undefined && mapped !== name) {
      touchedTargets.add(mapped);
    }
    return name;
  };
  visitDocumentColorSlots(doc, checkMapper, undefined, true, false, "body");
  return Array.from(touchedTargets).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
};

const isStylesSliceRemapEnabled = (options: BookSyncOptions): boolean => {
  const legacyStyles = (options as { styles?: boolean }).styles;
  if (legacyStyles === false) return false;
  return options.paragraphStyles !== false || options.characterStyles !== false;
};

const remapEnabledColorSlicesInPlace = (
  doc: DocumentData,
  mapper: (name: string) => string,
  options: BookSyncOptions,
  skipInkManagerAndGroups = false,
): void => {
  if (options.colors === false) return;
  visitDocumentColorSlots(doc, mapper, undefined, false, true, "body");
  const legacyStyles = (options as { styles?: boolean }).styles;
  const includeParagraphStyles = legacyStyles !== false && options.paragraphStyles !== false;
  const includeCharacterStyles = legacyStyles !== false && options.characterStyles !== false;
  const enabledStyles =
    doc.styles !== undefined && isStylesSliceRemapEnabled(options)
      ? includeParagraphStyles && includeCharacterStyles
        ? doc.styles
        : doc.styles.filter((style) => {
            if (!style || typeof style !== "object") return false;
            return isCharacterStyle(style) ? includeCharacterStyles : includeParagraphStyles;
          })
      : undefined;
  const enabledSlices = {
    colors: doc.colors,
    ...(skipInkManagerAndGroups
      ? {}
      : { mixedInkGroups: doc.mixedInkGroups, inkManager: doc.inkManager }),
    ...(enabledStyles !== undefined ? { styles: enabledStyles } : {}),
    ...(options.masters !== false && doc.masters !== undefined ? { masters: doc.masters } : {}),
    ...(options.footnoteOptions === true && doc.footnoteOptions !== undefined
      ? { footnoteOptions: doc.footnoteOptions }
      : {}),
    ...(options.endnoteOptions === true && doc.endnoteOptions !== undefined
      ? { endnoteOptions: doc.endnoteOptions }
      : {}),
  } as DocumentData;
  visitDocumentColorSlots(
    enabledSlices,
    mapper,
    undefined,
    false,
    !skipInkManagerAndGroups,
    "all",
  );
};

const promoteUnchangedColorEventsForBodyRemap = (
  events: BookSyncPlanEvent[],
  touchedTargetKeys: readonly string[],
): BookSyncPlanEvent[] => {
  if (touchedTargetKeys.length === 0) return events;
  const next = mapDense(events, (e) => ({ ...e }));
  for (const key of touchedTargetKeys) {
    const hasMut = next.some(
      (e) => e.category === "colors" && e.key === key && (e.kind === "added" || e.kind === "updated"),
    );
    if (hasMut) continue;
    const unchanged = next.find((e) => e.category === "colors" && e.key === key && e.kind === "unchanged");
    if (unchanged) {
      unchanged.kind = "updated";
    } else {
      next.push({ category: "colors", kind: "updated", key });
    }
  }
  return next;
};

const remapMixedInkGroupsByNfcMap = (
  groups: readonly MixedInkGroupDef[] | undefined,
  nfcMap: ReadonlyMap<string, string> | undefined,
): MixedInkGroupDef[] | undefined => {
  if (!Array.isArray(groups) || !nfcMap || nfcMap.size === 0) {
    return groups as MixedInkGroupDef[] | undefined;
  }
  const cloned = clone(groups) as MixedInkGroupDef[];
  for (const group of cloned) {
    if (!group || typeof group !== "object" || !Array.isArray(group.inks)) continue;
    for (const ink of group.inks) {
      if (ink && typeof ink === "object" && ink.type === "spot" && typeof ink.name === "string") {
        const mapped = nfcMap.get(ink.name);
        if (mapped !== undefined) ink.name = mapped;
      }
    }
  }
  return cloned;
};

/**
 * 스타일 소스 문서의 스타일·색상·마스터·목차 스타일·상호참조 형식·목록·각주/미주
 * 옵션을 대상 문서로 비파괴 동기화한다.
 *
 * - 이름/키가 일치하는 항목은 덮어쓰고, 없는 항목은 추가하며, 대상 전용 항목은 보존한다.
 * - 마스터(`masters`)는 prefix 대칭으로만 매칭한다 — prefix가 있으면 같은 `prefix`
 *   안에서만 매칭하고(`name` 일치 우선, 불일치 시 신규 추가), prefix가 없으면 빈
 *   prefix 타깃과만 `name`으로 매칭한다. 다른 prefix의 타깃을 이름으로 덮어쓰지
 *   않는다. 대상 문서의 기존 `id`를 보존하며 `basedOnMasterId`를 대상 문서 ID 맵으로
 *   리매핑한다(리매핑 불가 참조는 제거 — InDesign [없음] 처리).
 * - `tocStyles`·`crossReferenceFormats`는 `name`으로 매칭하되 대상의 기존 `id`를 보존해
 *   기존 `tocStyleId`·`formatId` 참조를 끊지 않는다.
 * - 입력 `source`/`target` 객체는 변이하지 않는다(깊은 복제 후 새 객체 반환).
 *
 * @param source - 스타일 소스 문서
 * @param target - 동기화 대상 문서
 * @param options - 동기화 항목 옵션
 * @returns 동기화된 새 문서와 변경 리포트
 * @throws {Error} 색상 스와치에 순환 참조(cycle)가 감지된 경우
 * @example
 * ```ts
 * const { document, report } = synchronizeBookDocument(sourceDoc, targetDoc, {
 *   paragraphStyles: true,
 *   colors: true,
 * });
 * report.counts.updated; // 갱신된 항목 수
 * ```
 */
export const synchronizeBookDocument = (
  source: DocumentData,
  target: DocumentData,
  options: BookSyncOptions = {},
): BookSyncDocumentResult => {
  const working: DocumentData = clone(target);
  const tracker = createTracker();
  const recordOutcome = <T>(outcome: BookSyncPlanOutcome<T>): T | undefined => {
    for (const event of outcome.events) {
      tracker.record(event.kind, formatBookSyncReportKey(event.category, event.key));
    }
    return outcome.next;
  };

  const colorsOutcome = planColors(source.colors, working.colors, options);
  const bodyRemapKeys = collectRemappedBodyColorKeys(target, colorsOutcome.nfcRemapMap);
  const colors = recordOutcome({
    ...colorsOutcome,
    events: promoteUnchangedColorEventsForBodyRemap(colorsOutcome.events, bodyRemapKeys),
  });
  if (colors !== undefined) working.colors = colors;
  else delete working.colors;
  if (colorsOutcome.nfcRemapMap && colorsOutcome.nfcRemapMap.size > 0) {
    const nfcMap = colorsOutcome.nfcRemapMap;
    remapEnabledColorSlicesInPlace(working, (name) => nfcMap.get(name) ?? name, options, true);
  }
  const targetInkManagerSnapshot = remapInkManagerByNfcMap(
    target.inkManager !== undefined ? clone(target.inkManager) : undefined,
    colorsOutcome.nfcRemapMap,
  );
  const targetMixedInkGroupsSnapshot = remapMixedInkGroupsByNfcMap(
    target.mixedInkGroups !== undefined ? clone(target.mixedInkGroups) : undefined,
    colorsOutcome.nfcRemapMap,
  );
  if (colorsOutcome.deletedMixedKeys && colorsOutcome.deletedMixedKeys.size > 0) {
    const deletedKeys = colorsOutcome.deletedMixedKeys;
    remapEnabledColorSlicesInPlace(
      working,
      (name) => (deletedKeys.has(name) ? SYSTEM_SWATCH_BLACK : name),
      options,
      true,
    );
  }
  const remappedSource = remapColorDependentSlices(
    source,
    colorsOutcome.nfcRemapMap,
    colorsOutcome.deletedMixedKeys,
    options,
  );

  const styles = recordOutcome(
    planNamedStyles(remappedSource.styles, working.styles, options),
  );
  if (styles !== undefined) working.styles = styles;
  else delete working.styles;

  const mixedInkGroups = recordOutcome(
    planMixedInkGroups(
      remappedSource.mixedInkGroups,
      targetMixedInkGroupsSnapshot,
      options,
      working.colors,
    ),
  );
  if (mixedInkGroups !== undefined) working.mixedInkGroups = mixedInkGroups;
  else delete working.mixedInkGroups;

  const inkManager = recordOutcome(
    planInkManager(
      remappedSource.inkManager,
      targetInkManagerSnapshot,
      options,
      buildValidColorNames(colors),
      colors,
      colorsOutcome.deletedMixedKeys,
      colorsOutcome.demotedSpotKeys,
    ),
  );
  if (inkManager !== undefined) working.inkManager = inkManager;
  else delete working.inkManager;

  const masters = recordOutcome(
    planMasters(remappedSource.masters, working.masters, options),
  );
  if (masters !== undefined) working.masters = masters;
  else delete working.masters;

  const tocStyles = recordOutcome(
    planNamedRegistry<TocStyleDefinition>(
      source.tocStyles,
      working.tocStyles,
      options.tocStyles !== false,
      "tocStyles",
    ),
  );
  if (tocStyles !== undefined) working.tocStyles = tocStyles;
  else delete working.tocStyles;

  const xrefFormats = recordOutcome(
    planNamedRegistry<CrossReferenceFormatData>(
      source.crossReferenceFormats,
      working.crossReferenceFormats,
      options.crossReferenceFormats !== false,
      "crossReferenceFormats",
    ),
  );
  if (xrefFormats !== undefined) working.crossReferenceFormats = xrefFormats;
  else delete working.crossReferenceFormats;

  const lists = recordOutcome(
    planLists(source.lists, working.lists, options),
  );
  if (lists !== undefined) working.lists = lists;
  else delete working.lists;

  const footnoteOptions = recordOutcome(
    planOptionsObject<FootnoteOptions>(
      remappedSource.footnoteOptions,
      working.footnoteOptions,
      options.footnoteOptions === true,
      "footnoteOptions",
    ),
  );
  if (footnoteOptions !== undefined) working.footnoteOptions = footnoteOptions;

  const endnoteOptions = recordOutcome(
    planOptionsObject<EndnoteOptions>(
      remappedSource.endnoteOptions,
      working.endnoteOptions,
      options.endnoteOptions === true,
      "endnoteOptions",
    ),
  );
  if (endnoteOptions !== undefined) working.endnoteOptions = endnoteOptions;

  return {
    document: working,
    report: {
      documentId: target.id ?? "",
      added: tracker.added,
      updated: tracker.updated,
      unchanged: tracker.unchanged,
      counts: {
        added: tracker.added.length,
        updated: tracker.updated.length,
        unchanged: tracker.unchanged.length,
      },
    },
  };
};

/**
 * 북의 스타일 소스 문서를 대상 문서들에 동기화한다.
 *
 * `styleSourceDocumentId`는 정규화된 북에서 먼저 찾고, 없으면 `documents[0]`을 소스로 쓴다
 * (단일 소스 규칙 `resolveBookStyleSourceId` 참조).
 * `targetDocIds`를 생략하면 소스 자신을 제외한 북의 모든 문서가 대상이다.
 *
 * @param book - 북 매니페스트
 * @param docsById - 문서 ID → 문서 데이터 맵
 * @param options - 동기화 옵션
 * @param targetDocIds - 동기화 대상 문서 ID 목록 (생략 시 소스 제외 전체)
 * @returns 동기화된 문서 맵·변경 문서 ID 목록·문서별 리포트
 * @throws {Error} 색상 스와치에 순환 참조(cycle)가 감지된 경우 (`synchronizeBookDocument` 위임)
 */
export const synchronizeBook = (
  book: BookData,
  docsById: ReadonlyMap<string, DocumentData>,
  options: BookSyncOptions = {},
  targetDocIds?: readonly string[],
): BookSyncResult => {
  const sourceId = resolveBookStyleSourceId(book);
  const source = sourceId !== null ? docsById.get(sourceId) : undefined;
  if (source === undefined) {
    return { book, documents: new Map(), changedDocumentIds: [], reports: [] };
  }

  const safeDocs = toDenseNonNullArray<BookData["documents"][number]>(book?.documents);
  const candidateIds =
    targetDocIds !== undefined
      ? (Array.isArray(targetDocIds) ? [...targetDocIds] : [])
      : safeDocs.map((d) => d.id).filter((id) => id !== sourceId);

  const documents = new Map<string, DocumentData>();
  const changedDocumentIds: string[] = [];
  const reports: BookSyncDocumentReport[] = [];
  const seen = new Set<string>();
  for (const id of candidateIds) {
    if (id === sourceId || seen.has(id)) continue;
    seen.add(id);
    const target = docsById.get(id);
    if (target === undefined) continue;
    const { document: nextDoc, report } = synchronizeBookDocument(source, target, options);
    const withId: BookSyncDocumentReport = { ...report, documentId: id };
    documents.set(id, nextDoc);
    reports.push(withId);
    if (report.counts.added > 0 || report.counts.updated > 0) {
      changedDocumentIds.push(id);
    }
  }
  return { book, documents, changedDocumentIds, reports };
};

const remapColorDependentSlices = (
  doc: DocumentData,
  nfcRemapMap: ReadonlyMap<string, string> | undefined,
  deletedMixedKeys: ReadonlySet<string> | undefined,
  options: BookSyncOptions = {},
): {
  styles: DocumentData["styles"];
  masters: DocumentData["masters"];
  footnoteOptions: DocumentData["footnoteOptions"];
  endnoteOptions: DocumentData["endnoteOptions"];
  mixedInkGroups: DocumentData["mixedInkGroups"];
  inkManager: DocumentData["inkManager"];
} => {
  const hasNfc = nfcRemapMap !== undefined && nfcRemapMap.size > 0;
  const hasDeleted = deletedMixedKeys !== undefined && deletedMixedKeys.size > 0;
  if (!hasNfc && !hasDeleted) {
    return {
      styles: doc.styles,
      masters: doc.masters,
      footnoteOptions: doc.footnoteOptions,
      endnoteOptions: doc.endnoteOptions,
      mixedInkGroups: doc.mixedInkGroups,
      inkManager: doc.inkManager,
    };
  }
  if (options.colors === false) {
    return {
      styles: doc.styles,
      masters: doc.masters,
      footnoteOptions: doc.footnoteOptions,
      endnoteOptions: doc.endnoteOptions,
      mixedInkGroups: doc.mixedInkGroups,
      inkManager: doc.inkManager,
    };
  }
  const slice = {} as DocumentData;
  if (isStylesSliceRemapEnabled(options) && doc.styles !== undefined) {
    slice.styles = clone(doc.styles);
  }
  if (options.masters !== false && doc.masters !== undefined) {
    slice.masters = clone(doc.masters);
  }
  if (options.footnoteOptions === true && doc.footnoteOptions !== undefined) {
    slice.footnoteOptions = clone(doc.footnoteOptions);
  }
  if (options.endnoteOptions === true && doc.endnoteOptions !== undefined) {
    slice.endnoteOptions = clone(doc.endnoteOptions);
  }
  remapEnabledColorSlicesInPlace(
    slice,
    (name) => {
      let next = name;
      if (hasNfc && nfcRemapMap !== undefined) {
        next = nfcRemapMap.get(next) ?? next;
      }
      if (hasDeleted && deletedMixedKeys !== undefined && deletedMixedKeys.has(next)) {
        next = SYSTEM_SWATCH_BLACK;
      }
      return next;
    },
    options,
  );
  return {
    styles: slice.styles ?? doc.styles,
    masters: slice.masters ?? doc.masters,
    footnoteOptions: slice.footnoteOptions ?? doc.footnoteOptions,
    endnoteOptions: slice.endnoteOptions ?? doc.endnoteOptions,
    mixedInkGroups: remapMixedInkGroupsByNfcMap(doc.mixedInkGroups, nfcRemapMap),
    inkManager: remapInkManagerByNfcMap(doc.inkManager, nfcRemapMap),
  };
};

const planDocumentSyncEvents = (
  source: DocumentData,
  target: DocumentData,
  options: BookSyncOptions,
): BookSyncPlanEvent[] => {
  const colorsOutcome = planColors(source.colors, target.colors, options);
  const bodyRemapKeys = collectRemappedBodyColorKeys(target, colorsOutcome.nfcRemapMap);
  const colorEvents = promoteUnchangedColorEventsForBodyRemap(colorsOutcome.events, bodyRemapKeys);
  const validColorNames = buildValidColorNames(colorsOutcome.next);
  const remappedSource = remapColorDependentSlices(
    source,
    colorsOutcome.nfcRemapMap,
    colorsOutcome.deletedMixedKeys,
    options,
  );
  const remappedTarget = remapColorDependentSlices(
    target,
    colorsOutcome.nfcRemapMap,
    colorsOutcome.deletedMixedKeys,
    options,
  );
  return [
    ...colorEvents,
    ...planNamedStyles(remappedSource.styles, remappedTarget.styles, options).events,
    ...planMixedInkGroups(
      remappedSource.mixedInkGroups,
      remappedTarget.mixedInkGroups,
      options,
      colorsOutcome.next,
    ).events,
    ...planInkManager(
      remappedSource.inkManager,
      remappedTarget.inkManager,
      options,
      validColorNames,
      colorsOutcome.next,
      colorsOutcome.deletedMixedKeys,
      colorsOutcome.demotedSpotKeys,
    ).events,
    ...planMasters(remappedSource.masters, remappedTarget.masters, options).events,
    ...planNamedRegistry<TocStyleDefinition>(
      source.tocStyles,
      target.tocStyles,
      options.tocStyles !== false,
      "tocStyles",
    ).events,
    ...planNamedRegistry<CrossReferenceFormatData>(
      source.crossReferenceFormats,
      target.crossReferenceFormats,
      options.crossReferenceFormats !== false,
      "crossReferenceFormats",
    ).events,
    ...planLists(source.lists, target.lists, options).events,
    ...planOptionsObject<FootnoteOptions>(
      remappedSource.footnoteOptions,
      remappedTarget.footnoteOptions,
      options.footnoteOptions === true,
      "footnoteOptions",
    ).events,
    ...planOptionsObject<EndnoteOptions>(
      remappedSource.endnoteOptions,
      remappedTarget.endnoteOptions,
      options.endnoteOptions === true,
      "endnoteOptions",
    ).events,
  ];
};

/**
 * 북 스타일 소스 대비 대상 문서들의 동기화 드리프트를 판정한다.
 *
 * 각 카테고리의 비교·예상값 계산은 동기화 플랜 함수를 그대로 재사용하므로
 * `synchronizeBookDocument`가 실제로 만들 결과와 동일한 의미론을 가진다.
 * 대상 문서 전체를 복제하지 않고 카테고리 데이터만 비교하며 입력을 변이하지 않는다.
 *
 * @param book - 북 매니페스트
 * @param docsById - 문서 ID → 문서 데이터 맵
 * @param options - 동기화 옵션
 * @returns 소스 문서 ID·문서별 드리프트 항목·드리프트 문서 ID 목록
 * @throws {Error} 색상 스와치에 순환 참조(cycle)가 감지된 경우
 */
export const detectBookSyncDrift = (
  book: BookData,
  docsById: ReadonlyMap<string, DocumentData>,
  options: BookSyncOptions = {},
): BookSyncDriftResult => {
  const sourceDocumentId = resolveBookStyleSourceId(book);
  const source = sourceDocumentId !== null ? docsById.get(sourceDocumentId) : undefined;
  if (source === undefined) {
    return { sourceDocumentId, documents: [], driftedDocumentIds: [] };
  }

  const documents: BookSyncDriftDocument[] = [];
  const driftedDocumentIds: string[] = [];
  const seen = new Set<string>();
  for (const entry of book.documents) {
    if (entry.id === sourceDocumentId || seen.has(entry.id)) continue;
    seen.add(entry.id);
    const target = docsById.get(entry.id);
    if (target === undefined) continue;
    const items: BookSyncDriftItem[] = [];
    let added = 0;
    let updated = 0;
    for (const event of planDocumentSyncEvents(source, target, options)) {
      if (event.kind === "unchanged") continue;
      items.push({ category: event.category, kind: event.kind, key: event.key });
      if (event.kind === "added") added++;
      else updated++;
    }
    documents.push({
      documentId: entry.id,
      items,
      counts: { added, updated },
    });
    if (items.length > 0) driftedDocumentIds.push(entry.id);
  }
  return { sourceDocumentId, documents, driftedDocumentIds };
};
