/**
 * 순수 문서 데이터 정규화 (DOM-free).
 *
 * 레거시 단일 캔버스 → 신형 페이지 모델 래핑, 명명 스타일/목록/색상셋/
 * bleed/outputMode/마스터 페이지/guide 정규화, lockup 레지스트리 검증·치유를
 * 단일 소스로 수행한다. Node.js 소비처(api/pdf-gen)는 엔진 서브패스
 * (`layout-element/engine`)에서 직접 소비한다.
 *
 * 원래 소유는 레거시 경유 `src/types/layout/document.type.ts`였으나, 같은
 * 디렉터리의 일반 파일이 타입 소스를 값으로 재수출하는 패스스루는
 * `RULES.md#barrels` 위반이므로 엔진 계층(DOM-free 순수 계산 소유 디렉터리)으로
 * 이전했다 (2026-12-08). 로직은 전부 무변경 이동이다 (byte-identity 유지).
 *
 * @file src/engine/document-normalize.ts
 */

import {
  MAX_DEVICEN_CHANNELS,
  SYSTEM_SWATCH_NAMES,
  type CMYKColorSet,
  type ColorSwatchEntry,
  type DocumentData,
  type FrameData,
  type ImageData,
  type InkManagerConfig,
  type ParagraphStyle,
  type ListDefinition,
  type MasterPageData,
  type MixedInkGroupDef,
  type NamedStyleDefinition,
  type NamedStyles,
  type NoteItemData,
  type PageData,
  type PageGuide,
  type ParagraphBlockStyle,
  type PlacedSpotInkInfo,
  type StoryData,
  type TableCellData,
  type TableData,
  type TextData,
  type TextFrameData,
  type TextInlineData,
  type TextInlineStyle,
  type TextStyle,
} from "@/types";
import { clampTintPercent, normalizeOptionalTint } from "./tint";
import {
  isAllowedInkAliasTarget,
  normalizeMixedInkGroupIdentity,
} from "./spot-color/mixed-ink-rules";
import { normalizeOptionalSolidity, safeIsArray } from "./spot-color/safe-record";
import { collectFrameLocations, normalizeLockupRegistry, rewritePages } from "@/types/layout/lockup-data";
import { createLogger } from "@/utils/logger";
import {
  indexColorsByEffectivePlate,
  isForbiddenSwatchKey,
  isPlainObjectRecord,
  isPrototypePollutionKey,
  isValidIdentifierString,
  isValidInkType,
  isValidMixedInkSpotComponent,
  MAX_RECURSION_DEPTH,
  normalizeSpotColorantName,
  normalizeSpotPlateKey,
  orderEntriesNfcFirst,
  resolveEffectiveSpotName,
  safeDeepClonePlainValue,
  safeObjectEntries,
  safeObjectKeys,
  safeReadProp,
  sanitizeSwatchForSerialization,
  tryNormalizeSwatchEntry,
} from "./color-resolver";
import { visitDocumentColorSlots } from "./color-references";
import { mapDense, mapDenseWithChange } from "./dense-array";
import {
  breakInkAliasCycles,
  FORBIDDEN_INK_KEYS,
  remapInkOverridesMap,
  isSameInkPlate,
  isValidCustomSpotAliasSwatch,
  isValidInkAliasTargetName,
  isValidInkManagerKey,
} from "./ink-alias";

export { FORBIDDEN_INK_KEYS };

const logger = createLogger("DocumentNormalize");

const MAX_AREA_PERCENT_UNLIMITED = 100;

/**
 * 명명 스타일 레지스트리 입력을 정규화한다 (omit-when-empty + name 중복 치유).
 *
 * `name`은 문서 내 유일해야 한다. 중복 입력은 첫 등장 항목만 유지하고
 * 나머지는 폐기한다 (결정론적 — 배열 순서 기준). `undefined`/빈 배열은
 * `undefined`를 반환해 직렬화 시 키를 방출하지 않게 한다.
 *
 * @param raw - 정규화 전 스타일 레지스트리 입력
 * @returns name이 유일하게 정규화된 스타일 배열, 입력이 비어 있으면 undefined
 * @throws 없음 — 잘못된 엔트리는 폐기로 치유한다
 */
const normalizeNamedStyles = (raw: unknown): NamedStyles | undefined => {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;

  const seen = new Set<string>();
  const result: NamedStyles = [];

  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const rawEntry = entry as { name?: unknown; type?: unknown };
    const name = rawEntry.name;
    if (typeof name !== "string" || name.length === 0) continue;

    let normalizedEntry = entry as NamedStyles[number];
    let effectiveType: "paragraph" | "character" = "paragraph";
    if (rawEntry.type === "character") {
      effectiveType = "character";
    } else if (rawEntry.type !== undefined && rawEntry.type !== "paragraph") {
      logger.warn(`[named-style] invalid style type "${String(rawEntry.type)}" for "${name}" — treating as "paragraph"`);
      const copy = { ...normalizedEntry };
      delete copy.type;
      normalizedEntry = copy;
    }

    const key = `${effectiveType}\0${name}`;
    if (seen.has(key)) {
      logger.warn(`[named-style] duplicate ${effectiveType} style name "${name}" — keeping first occurrence`);
      continue;
    }
    seen.add(key);

    if (normalizedEntry.nextStyle !== undefined) {
      const trimmedNext = typeof normalizedEntry.nextStyle === "string"
        ? normalizedEntry.nextStyle.trim()
        : "";
      if (effectiveType === "character" || trimmedNext.length === 0) {
        const { nextStyle: _omitNext, ...rest } = normalizedEntry;
        normalizedEntry = rest;
      } else if (trimmedNext !== normalizedEntry.nextStyle) {
        normalizedEntry = { ...normalizedEntry, nextStyle: trimmedNext };
      }
    }

    result.push(normalizedEntry);
  }

  return result.length > 0 ? result : undefined;
}

/**
 * 문서 레벨 명명 목록 정의(`DocumentData.lists`)를 정규화한다 (omit-when-empty + name 중복 치유).
 */
const normalizeListDefinitions = (raw: unknown): ListDefinition[] | undefined => {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;

  const seen = new Set<string>();
  const result: ListDefinition[] = [];

  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const rawEntry = entry as {
      name?: unknown;
      continueAcrossStories?: unknown;
      continueAcrossPages?: unknown;
      continueAcrossBook?: unknown;
    };
    if (typeof rawEntry.name !== "string") continue;
    const name = rawEntry.name.trim();
    if (name.length === 0 || seen.has(name)) continue;
    seen.add(name);
    result.push({
      name,
      ...(typeof rawEntry.continueAcrossStories === "boolean" && { continueAcrossStories: rawEntry.continueAcrossStories }),
      ...(typeof rawEntry.continueAcrossPages === "boolean" && { continueAcrossPages: rawEntry.continueAcrossPages }),
      ...(typeof rawEntry.continueAcrossBook === "boolean" && { continueAcrossBook: rawEntry.continueAcrossBook }),
    });
  }

  return result.length > 0 ? result : undefined;
}

/**
 * NFC 키를 NFD 중복 키보다 우선 생존시키기 위해 안정 정렬한다.
 */
const clonePlainFallback = (
  value: unknown,
  seen = new WeakMap<object, unknown>(),
  depth = 0,
): unknown => {
  if (value === null || typeof value !== "object") {
    return typeof value === "function" || typeof value === "symbol" ? undefined : value;
  }
  if (depth > MAX_RECURSION_DEPTH) {
    return safeIsArray(value) ? [] : {};
  }
  if (seen.has(value)) return seen.get(value);
  if (safeIsArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (let i = 0; i < value.length; i += 1) {
      out[i] = Object.prototype.hasOwnProperty.call(value, i)
        ? clonePlainFallback(value[i], seen, depth + 1)
        : undefined;
    }
    return out;
  }
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const key of safeObjectKeys(value)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    try {
      const v = (value as Record<string, unknown>)[key];
      if (typeof v === "function" || typeof v === "symbol") continue;
      out[key] = clonePlainFallback(v, seen, depth + 1);
    } catch {
      // throwing getter는 안전하게 생략
    }
  }
  return out;
};

const safeClonePlainData = <T>(value: T): T => {
  try {
    return structuredClone(value);
  } catch {
    return clonePlainFallback(value) as T;
  }
};

const safeReadOwnProp = (obj: unknown, key: string): unknown => {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
};

const normalizeColorSetWithRemap = (
  raw: unknown,
): { colors: CMYKColorSet | undefined; dedupedSpotRemap: Map<string, string> } => {
  const dedupedSpotRemap = new Map<string, string>();
  if (!isPlainObjectRecord(raw)) return { colors: undefined, dedupedSpotRemap };
  const entries = safeObjectEntries(raw);
  if (entries.length === 0) return { colors: undefined, dedupedSpotRemap };
  const orderedEntries = orderEntriesNfcFirst(entries);
  const result: CMYKColorSet = {};
  const seenSpotKeyPlates = new Map<string, string>();
  for (const { name, entry } of orderedEntries) {
    if (isForbiddenSwatchKey(name)) continue;
    if (!isValidIdentifierString(name)) continue;
    if (!isPlainObjectRecord(entry)) continue;
    try {
      const sanitized = sanitizeSwatchForSerialization(entry as CMYKColorSet[string]);
      if (
        sanitized !== null &&
        typeof sanitized === "object" &&
        "kind" in sanitized &&
        sanitized.kind === "base" &&
        sanitized.colorType === "spot" &&
        sanitized.systemRole === undefined
      ) {
        const effectiveSpotName = resolveEffectiveSpotName(sanitized.spotName, name);
        if (normalizeSpotColorantName(effectiveSpotName) === null) {
          continue;
        }
        const plateKey = normalizeSpotPlateKey(name);
        const existingCanonical = seenSpotKeyPlates.get(plateKey);
        if (existingCanonical !== undefined) {
          dedupedSpotRemap.set(name, existingCanonical);
          continue;
        }
        seenSpotKeyPlates.set(plateKey, name);
      }
      result[name] = sanitized;
    } catch {
      // 비유한 CMYK 등 손상된 스와치 엔트리는 정규화 단계에서 안전하게 소거한다.
      continue;
    }
  }
  return {
    colors: Object.keys(result).length > 0 ? result : undefined,
    dedupedSpotRemap,
  };
};

/**
 * bleed 4면 입력을 정규화한다 (omit-when-zero + 음수/비숫자 → 소거).
 *
 * 0·음수·비숫자는 모두 "bleed 없음"으로 취급해 키를 방출하지 않는다.
 * `width/height`(trim)·`padding`(안전 여백)과 독립이며 레이아웃 좌표에
 * 영향을 주지 않는다 — 순수 소거·클램프다.
 *
 * @param raw - 정규화 전 bleed 필드를 담은 객체 (문서 또는 페이지)
 * @returns bleed > 0인 필드만 남긴 부분 객체, 전부 무효면 빈 객체
 * @throws 없음 — 순수 소거/클램프
 */
const normalizeBleedQuad = (
  raw: { bleedTop?: number; bleedRight?: number; bleedBottom?: number; bleedLeft?: number },
): Pick<PageData, 'bleedTop' | 'bleedRight' | 'bleedBottom' | 'bleedLeft'> => {
  const positive = (v: number | undefined): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
  const bleedTop = positive(raw.bleedTop);
  const bleedRight = positive(raw.bleedRight);
  const bleedBottom = positive(raw.bleedBottom);
  const bleedLeft = positive(raw.bleedLeft);
  return {
    ...(bleedTop !== undefined && { bleedTop }),
    ...(bleedRight !== undefined && { bleedRight }),
    ...(bleedBottom !== undefined && { bleedBottom }),
    ...(bleedLeft !== undefined && { bleedLeft }),
  };
}

/**
 * outputMode 입력을 정규화한다. `'pages'`·`'spreads'` 외 값은 소거하고 경고한다.
 *
 * @param raw - 정규화 전 outputMode 값
 * @returns 유효한 모드, 무효/미지정이면 undefined (기본 `'pages'` 폴백)
 * @throws 없음 — 무효값은 소거로 치유
 */
const normalizeOutputMode = (raw: unknown): 'pages' | 'spreads' | undefined => {
  if (raw === 'pages' || raw === 'spreads') return raw;
  if (raw !== undefined) {
    logger.warn(`[output-mode] invalid outputMode ${JSON.stringify(raw)} — discarded (default 'pages')`);
  }
  return undefined;
}

const normalizeMasterFrameTree = (
  children: FrameData[] | undefined,
  seenPrimary?: Set<'text' | 'image'>,
  visited: WeakSet<object> = new WeakSet(),
  depth = 0,
): FrameData[] | undefined => {
  if (!Array.isArray(children) || children.length === 0) return children;
  if (depth > MAX_RECURSION_DEPTH) return [];
  let changed = false;
  const result: FrameData[] = [];
  for (const frame of children) {
    if (!frame || typeof frame !== "object") {
      changed = true;
      continue;
    }
    if (visited.has(frame)) {
      changed = true;
      continue;
    }
    visited.add(frame);
    if (frame._masterProjected === true) {
      changed = true;
      continue;
    }
    let nextFrame = frame;
    let frameCloned = false;
    const ensureCloned = (): FrameData => {
      if (!frameCloned) {
        nextFrame = { ...frame };
        frameCloned = true;
        changed = true;
      }
      return nextFrame;
    };

    if ('primaryFlow' in frame) {
      const pf = frame.primaryFlow;
      if (pf !== 'text' && pf !== 'image') {
        delete ensureCloned().primaryFlow;
      } else if (seenPrimary) {
        if (seenPrimary.has(pf)) {
          logger.warn(`[master-page] duplicate primaryFlow "${pf}" on frame "${frame.id ?? ''}" — cleared`);
          delete ensureCloned().primaryFlow;
        } else {
          seenPrimary.add(pf);
        }
      }
    }

    if ('allowMasterOverride' in nextFrame) {
      if (nextFrame.primaryFlow !== undefined || nextFrame.allowMasterOverride !== false) {
        delete ensureCloned().allowMasterOverride;
      }
    }

    if (Array.isArray(frame.children)) {
      const nextNested = normalizeMasterFrameTree(frame.children, seenPrimary, visited, depth + 1);
      if (nextNested !== frame.children) {
        ensureCloned().children = nextNested;
      }
    }
    result.push(nextFrame);
  }
  return changed ? result : children;
}

const normalizePageMasterFields = (
  page: PageData,
  validMasterIds: ReadonlySet<string>,
  dedupePrimaryFlow = false,
): PageData => {
  const hasMasterKey =
    'masterId' in page ||
    'marginOverridden' in page ||
    'overriddenMasterFrameIds' in page ||
    'detachedMasterFrameIds' in page ||
    'sectionName' in page;
  const seenPrimary = dedupePrimaryFlow ? new Set<'text' | 'image'>() : undefined;
  const strippedChildren = normalizeMasterFrameTree(page.children, seenPrimary);
  const childrenChanged = strippedChildren !== page.children;

  if (!hasMasterKey && !childrenChanged) {
    return page;
  }

  const next: PageData = { ...page };
  if (childrenChanged) {
    next.children = strippedChildren;
  }

  const hasValidMaster =
    typeof next.masterId === 'string' && next.masterId.length > 0 && validMasterIds.has(next.masterId);
  if (!hasValidMaster) {
    delete next.masterId;
  }
  if (!hasValidMaster || next.marginOverridden !== true) {
    delete next.marginOverridden;
  }

  if ((hasValidMaster || dedupePrimaryFlow) && Array.isArray(next.overriddenMasterFrameIds)) {
    const deduped = Array.from(
      new Set(next.overriddenMasterFrameIds.filter((id): id is string => typeof id === 'string' && id.length > 0)),
    );
    if (deduped.length > 0) {
      next.overriddenMasterFrameIds = deduped;
    } else {
      delete next.overriddenMasterFrameIds;
    }
  } else {
    delete next.overriddenMasterFrameIds;
  }

  if (hasValidMaster && Array.isArray(next.detachedMasterFrameIds)) {
    const deduped = Array.from(
      new Set(next.detachedMasterFrameIds.filter((id): id is string => typeof id === 'string' && id.length > 0)),
    );
    if (deduped.length > 0) {
      next.detachedMasterFrameIds = deduped;
    } else {
      delete next.detachedMasterFrameIds;
    }
  } else {
    delete next.detachedMasterFrameIds;
  }

  if (typeof next.sectionName === 'string' && next.sectionName.trim().length > 0) {
    next.sectionName = next.sectionName.trim();
  } else {
    delete next.sectionName;
  }

  return next;
}

/**
 * 페이지 사용자 가이드선 배열을 정규화한다.
 * 유효 엔트리가 없거나 배열이 아니면 `undefined`를 반환해 `omit-when-empty`를 보장한다.
 */
export const normalizePageGuides = (raw: unknown): PageGuide[] | undefined => {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;

  const result: PageGuide[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object') continue;
    const candidate = entry as Partial<PageGuide>;
    if (candidate.axis !== 'x' && candidate.axis !== 'y') continue;
    if (typeof candidate.offsetMm !== 'number' || !Number.isFinite(candidate.offsetMm)) continue;

    let id = typeof candidate.id === 'string' && candidate.id.length > 0 ? candidate.id : '';
    if (!id || seenIds.has(id)) {
      let suffix = 0;
      let fallback = `guide-${i}-${candidate.axis}`;
      while (seenIds.has(fallback)) {
        suffix += 1;
        fallback = `guide-${i}-${candidate.axis}-${suffix}`;
      }
      id = fallback;
    }
    seenIds.add(id);

    const offsetMm = Math.round(candidate.offsetMm * 100) / 100;
    result.push({
      id,
      axis: candidate.axis,
      offsetMm,
      ...(candidate.locked === true && { locked: true }),
    });
  }

  return result.length > 0 ? result : undefined;
};

const normalizeMasters = (raw: unknown): MasterPageData[] | undefined => {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;

  const seenIds = new Set<string>();
  const validMasters: MasterPageData[] = [];

  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const candidate = entry as Partial<MasterPageData>;
    if (
      typeof candidate.id !== 'string' || candidate.id.length === 0 ||
      typeof candidate.prefix !== 'string' || candidate.prefix.length === 0 ||
      typeof candidate.name !== 'string' || candidate.name.length === 0 ||
      !Array.isArray(candidate.pages) || candidate.pages.length === 0
    ) {
      continue;
    }
    if (seenIds.has(candidate.id)) continue;
    seenIds.add(candidate.id);

    const validSlots = candidate.pages.filter(
      (slot): slot is PageData => slot !== null && typeof slot === "object",
    );
    if (validSlots.length === 0) continue;
    const normalizedPages = validSlots.map((slot) => {
      const { bleedTop: _bt, bleedRight: _br, bleedBottom: _bb, bleedLeft: _bl, guides: rawGuides, ...restSlot } = slot;
      const normalizedGuides = normalizePageGuides(rawGuides);
      const withBleed: PageData = {
        ...restSlot,
        ...normalizeBleedQuad(slot),
        ...(normalizedGuides !== undefined && { guides: normalizedGuides }),
      };
      return normalizePageMasterFields(withBleed, new Set(), true);
    });

    const candidateParagraphStyle = (candidate as { paragraphStyle?: ParagraphStyle }).paragraphStyle;
    const masterCopy: MasterPageData = {
      id: candidate.id,
      prefix: candidate.prefix,
      name: candidate.name,
      ...(typeof candidate.basedOnMasterId === 'string' && candidate.basedOnMasterId.length > 0 && {
        basedOnMasterId: candidate.basedOnMasterId,
      }),
      pages: normalizedPages,
      ...(candidate.textStyle !== undefined && { textStyle: candidate.textStyle }),
      ...(candidateParagraphStyle !== undefined && { paragraphStyle: candidateParagraphStyle }),
    } as MasterPageData;

    if (candidate.lockups !== undefined) {
      const { lockups, rewrittenFrames } = normalizeLockupRegistry(candidate.lockups, masterCopy.pages);
      if (lockups.length > 0) {
        masterCopy.lockups = lockups;
        masterCopy.pages = rewritePages(masterCopy.pages, rewrittenFrames);
      }
    }

    validMasters.push(masterCopy);
  }

  if (validMasters.length === 0) return undefined;

  const byId = new Map(validMasters.map((m) => [m.id, m]));
  for (const master of validMasters) {
    if (master.basedOnMasterId === undefined) continue;
    if (master.basedOnMasterId === master.id || !byId.has(master.basedOnMasterId)) {
      logger.warn(`[master-page] circular or invalid basedOnMasterId "${master.basedOnMasterId}" on master "${master.id}" — cleared`);
      delete master.basedOnMasterId;
      continue;
    }
    // 사이클 검사: master → parent → ...
    const visited = new Set<string>([master.id]);
    let currId: string | undefined = master.basedOnMasterId;
    while (currId !== undefined) {
      if (visited.has(currId)) {
        logger.warn(`[master-page] circular or invalid basedOnMasterId "${master.basedOnMasterId}" on master "${master.id}" — cleared`);
        delete master.basedOnMasterId;
        break;
      }
      visited.add(currId);
      currId = byId.get(currId)?.basedOnMasterId;
    }
  }

  return validMasters;
}

/** 색상 Tint 기본값 (omit-when-default). */
const COLOR_TINT_DEFAULT = 100;
const STYLE_TINT_FIELDS = [
  "colorTint",
  "underlineColorTint",
  "breaklineColorTint",
  "outlineColorTint",
] as const;
const STYLE_OVERPRINT_FIELDS = [
  "colorOverprint",
  "underlineColorOverprint",
  "breaklineColorOverprint",
  "outlineColorOverprint",
] as const;

/**
 * 스타일 객체에서 undefined 키와 (옵션 시) 기본 Tint(100)를 제거한다.
 *
 * `overprint: false`는 `[Black]` 100% 자동 오버프린트 차단 및 상위 `true`
 * 상속 해제(녹아웃)를 표현하는 독립 값이므로 보존한다. `stripDefaultTint`는
 * 상속 레이어가 없는 최상위 루트 `DocumentData.textStyle`에만 적용한다.
 *
 * @param style - TextStyle/TextInlineStyle (부분 스타일 허용)
 * @param options - 정규화 옵션 (`stripDefaultTint: true`면 tint 100도 제거)
 * @returns 정규화된 스타일 (변경 없으면 원본 참조)
 * @throws 없음
 * @example
 * ```ts
 * cleanStyleColorDefaults({ colorTint: 100, colorOverprint: false });
 * // → { colorTint: 100, colorOverprint: false } (하위 레이어 오버라이드 보존)
 * cleanStyleColorDefaults({ colorTint: 100, colorOverprint: false }, { stripDefaultTint: true });
 * // → { colorOverprint: false } (루트 레이어 기본 Tint만 제거)
 * ```
 */
export const cleanStyleColorDefaults = <T extends object>(
  style: T | undefined,
  options?: { stripDefaultTint?: boolean },
): T | undefined => {
  if (!style || typeof style !== "object") return style;
  const record = style as Record<string, unknown>;
  let next: Record<string, unknown> | null = null;
  const ensure = (): Record<string, unknown> => {
    if (!next) next = { ...record };
    return next;
  };
  const stripDefaultTint = options?.stripDefaultTint === true;
  for (const field of STYLE_TINT_FIELDS) {
    if (!(field in record)) continue;
    const value = record[field];
    const normalized = normalizeOptionalTint(value);
    if (normalized === undefined) {
      // Preserve an explicit >= 100 finite override in inherited layers as 100.
      if (!stripDefaultTint && typeof value === "number" &&
          Number.isFinite(value) && value >= COLOR_TINT_DEFAULT) {
        if (value !== COLOR_TINT_DEFAULT) ensure()[field] = COLOR_TINT_DEFAULT;
        continue;
      }
      delete ensure()[field];
    } else if (!Object.is(normalized, value)) {
      ensure()[field] = normalized;
    }
  }
  for (const field of STYLE_OVERPRINT_FIELDS) {
    if (!(field in record)) continue;
    const value = record[field];
    // overprint: false는 [Black] 100% 자동 오버프린트 차단 및 상위 true 상속 해제(녹아웃)이므로 보존한다.
    if (typeof value !== "boolean") delete ensure()[field];
  }
  return next ? (next as T) : style;
};

/**
 * 문단 블록 배열의 textStyle 기본값을 정리한다.
 *
 * @param blocks - 문단 블록 배열
 * @returns 정리된 배열 (변경 없으면 원본 참조)
 * @throws 없음
 */
export const cleanParagraphStyleColorDefaults = (
  ps: ParagraphStyle | undefined,
  options?: { stripDefaultTint?: boolean },
): ParagraphStyle | undefined => {
  if (!ps || typeof ps !== "object") return ps;
  const listStyle = ps.listStyle;
  if (!listStyle || typeof listStyle !== "object" || !listStyle.markerStyle) return ps;
  const nextMarkerStyle = cleanStyleColorDefaults(listStyle.markerStyle, options) as Partial<TextStyle> | undefined;
  if (nextMarkerStyle === listStyle.markerStyle) return ps;
  return {
    ...ps,
    listStyle: {
      ...listStyle,
      ...(nextMarkerStyle !== undefined ? { markerStyle: nextMarkerStyle } : {}),
    },
  };
};

const cleanParagraphBlocksColorDefaults = (
  blocks: ParagraphBlockStyle[] | undefined,
): ParagraphBlockStyle[] | undefined => {
  if (!blocks?.length) return blocks;
  const { items: next, changed } = mapDenseWithChange(blocks, (block) => {
    if (!block || typeof block !== "object") return block;
    const cleanedText = block.textStyle ? cleanStyleColorDefaults(block.textStyle) : block.textStyle;
    const cleanedPara = block.paragraphStyle
      ? cleanParagraphStyleColorDefaults(block.paragraphStyle)
      : block.paragraphStyle;
    if (cleanedText === block.textStyle && cleanedPara === block.paragraphStyle) return block;
    const out: Record<string, unknown> = { ...block };
    if (cleanedText !== block.textStyle) {
      if (cleanedText === undefined || (typeof cleanedText === "object" && Object.keys(cleanedText).length === 0)) {
        delete out.textStyle;
      } else {
        out.textStyle = cleanedText;
      }
    }
    if (cleanedPara !== block.paragraphStyle) {
      if (cleanedPara === undefined) delete out.paragraphStyle;
      else out.paragraphStyle = cleanedPara;
    }
    return out as ParagraphBlockStyle;
  });
  return changed ? next : blocks;
};

/**
 * 인라인 콘텐츠의 textInlineStyle 기본값을 정리한다.
 *
 * @param content - 문자열 또는 인라인 런 배열
 * @returns 정리된 콘텐츠 (변경 없으면 원본 참조)
 * @throws 없음
 */
const cleanInlineContentColorDefaults = (
  content: string | (string | TextInlineData)[] | undefined,
): string | (string | TextInlineData)[] | undefined => {
  if (!Array.isArray(content)) return content;
  const { items: next, changed } = mapDenseWithChange(content, (item) => {
    if (!item || typeof item !== "object" || item.textInlineStyle === undefined) return item;
    const cleaned = cleanStyleColorDefaults(item.textInlineStyle) as TextInlineStyle | undefined;
    if (cleaned === item.textInlineStyle) return item;
    if (cleaned === undefined || Object.keys(cleaned).length === 0) {
      const { textInlineStyle: _omitted, ...rest } = item;
      return rest;
    }
    return { ...item, textInlineStyle: cleaned };
  });
  return changed ? next : content;
};

/**
 * TextFrameData의 기본값 색상 필드를 정리한다.
 *
 * @param tf - 텍스트 프레임 데이터
 * @returns 정리된 텍스트 프레임 데이터 (변경 없으면 원본 참조)
 * @throws 없음
 */
const cleanTextFrameColorDefaults = (tf: TextFrameData): TextFrameData => {
  const textStyle = cleanStyleColorDefaults(tf.textStyle);
  const paragraphStyle = cleanParagraphStyleColorDefaults(tf.paragraphStyle);
  const paragraphs = cleanParagraphBlocksColorDefaults(tf.paragraphs);
  const content = cleanInlineContentColorDefaults(tf.content);
  let columnRule = tf.columnRule;
  if (columnRule && typeof columnRule === "object") {
    const record = columnRule as unknown as Record<string, unknown>;
    const inheritsRuleColor = typeof record.color !== "string" || record.color.trim() === "";
    const nextTint = "tint" in record
      ? (inheritsRuleColor && typeof record.tint === "number" && Number.isFinite(record.tint)
          ? clampTintPercent(record.tint)
          : normalizeOptionalTint(record.tint))
      : undefined;
    const changedTint = "tint" in record && !Object.is(nextTint, record.tint);
    const changedOverprint = "overprint" in record && typeof record.overprint !== "boolean";
    if (changedTint || changedOverprint) {
      const nextRule = { ...columnRule } as unknown as Record<string, unknown>;
      if (changedTint) {
        if (nextTint === undefined) delete nextRule.tint;
        else nextRule.tint = nextTint;
      }
      if (changedOverprint) delete nextRule.overprint;
      columnRule = nextRule as unknown as typeof columnRule;
    }
  }
  if (
    textStyle === tf.textStyle &&
    paragraphStyle === tf.paragraphStyle &&
    paragraphs === tf.paragraphs &&
    content === tf.content &&
    columnRule === tf.columnRule
  ) {
    return tf;
  }
  return {
    ...tf,
    ...(textStyle !== undefined ? { textStyle } : {}),
    ...(paragraphStyle !== undefined ? { paragraphStyle } : {}),
    ...(paragraphs !== undefined ? { paragraphs } : {}),
    ...(content !== undefined ? { content } : {}),
    ...(columnRule !== undefined ? { columnRule } : {}),
  };
};

/**
 * ImageData의 colorize 기본값/빈 placedSpotInks를 정리한다.
 *
 * @param image - 이미지 데이터
 * @returns 정리된 이미지 데이터 (변경 없으면 원본 참조)
 * @throws 없음
 */
const VALID_PLACED_SPOT_FORMATS: ReadonlySet<string> = new Set([
  "pdf",
  "eps",
  "ai",
  "psd",
  "tiff",
]);

/**
 * `ImageData.placedSpotInks`를 비배열·희소 배열·null/무효 원소·무효 `spotName`에 대해
 * 예외 없이 정제하는 단일 SSOT (`@throws 없음`).
 *
 * 기존 경량 픽스처(`{ spotName }` 단독)와 하위 호환을 유지하기 위해 `alternate`/`sourceFormat`이
 * 생략된 엔트리는 유효 `spotName`이면 보존하되, 존재할 때는 형식을 검증한다.
 */
export const normalizePlacedSpotInks = (
  raw: unknown,
): PlacedSpotInkInfo[] | undefined => {
  if (!Array.isArray(raw)) return undefined;
  const out: PlacedSpotInkInfo[] = [];
  const len = raw.length;
  for (let i = 0; i < len; i += 1) {
    if (!(i in raw)) continue;
    let item: unknown;
    try {
      item = raw[i];
    } catch {
      continue;
    }
    if (!isPlainObjectRecord(item)) continue;
    const spotName = safeReadOwnProp(item, "spotName");
    if (typeof spotName !== "string" || normalizeSpotColorantName(spotName) === null) {
      continue;
    }
    const cleaned: Record<string, unknown> = { spotName };
    const alternate = safeReadOwnProp(item, "alternate");
    const safeAlt = safeDeepClonePlainValue(alternate, "abort");
    if (safeAlt !== undefined) {
      cleaned.alternate = safeAlt;
    }
    const solidity = safeReadOwnProp(item, "solidity");
    const normalizedSolidity = normalizeOptionalSolidity(solidity);
    if (normalizedSolidity !== undefined) {
      cleaned.solidity = normalizedSolidity;
    }
    const sourceFormat = safeReadOwnProp(item, "sourceFormat");
    if (typeof sourceFormat === "string" && VALID_PLACED_SPOT_FORMATS.has(sourceFormat)) {
      cleaned.sourceFormat = sourceFormat;
    }
    out.push(cleaned as PlacedSpotInkInfo);
  }
  return out.length > 0 ? out : undefined;
};

/**
 * `ImageData.placedSpotInks`에서 유효한 별색 판 키(`normalizeSpotPlateKey`)를
 * 예외 없이 수집하는 단일 SSOT (`@throws 없음`).
 */
export const collectPlacedSpotPlateKeys = (
  raw: unknown,
  out: Set<string>,
): void => {
  if (!Array.isArray(raw)) return;
  const len = raw.length;
  for (let i = 0; i < len; i += 1) {
    if (!(i in raw)) continue;
    let item: unknown;
    try {
      item = raw[i];
    } catch {
      continue;
    }
    if (!isPlainObjectRecord(item)) continue;
    const spotName = safeReadOwnProp(item, "spotName");
    if (typeof spotName === "string" && normalizeSpotColorantName(spotName) !== null) {
      out.add(normalizeSpotPlateKey(spotName));
    }
  }
};

const areSafeAltValuesEqual = (
  a: unknown,
  b: unknown,
  seen: WeakMap<object, WeakSet<object>> = new WeakMap(),
  depth = 0,
): boolean => {
  if (Object.is(a, b)) return true;
  if (depth > MAX_RECURSION_DEPTH) return false;
  if (!isPlainObjectRecord(a) || !isPlainObjectRecord(b)) return false;
  let seenForA = seen.get(a);
  if (seenForA?.has(b)) return true;
  if (!seenForA) {
    seenForA = new WeakSet<object>();
    seen.set(a, seenForA);
  }
  seenForA.add(b);
  let aKeys: string[];
  let bKeys: string[];
  try {
    aKeys = Object.keys(a);
    bKeys = Object.keys(b);
  } catch {
    return false;
  }
  if (aKeys.length !== bKeys.length) return false;
  for (const k of bKeys) {
    if (!Object.prototype.hasOwnProperty.call(a, k)) return false;
    let av: unknown;
    let bv: unknown;
    try {
      av = a[k];
      bv = b[k];
    } catch {
      return false;
    }
    if (!areSafeAltValuesEqual(av, bv, seen, depth + 1)) return false;
  }
  return true;
};

export const arePlacedSpotInksEqual = (
  raw: unknown,
  normalized: readonly PlacedSpotInkInfo[] | undefined,
): boolean => {
  if (normalized === undefined) return raw === undefined;
  if (!Array.isArray(raw) || raw.length !== normalized.length) return false;
  for (let i = 0; i < normalized.length; i += 1) {
    if (!(i in raw)) return false;
    let a: unknown;
    try {
      a = raw[i];
    } catch {
      return false;
    }
    const b = normalized[i]!;
    if (!isPlainObjectRecord(a)) return false;
    try {
      if (a.spotName !== b.spotName) return false;
      if (b.sourceFormat !== undefined) {
        if (a.sourceFormat !== b.sourceFormat) return false;
      } else if (a.sourceFormat !== undefined || Object.prototype.hasOwnProperty.call(a, "sourceFormat")) {
        return false;
      }
      if (b.solidity !== undefined) {
        if (!Object.is(a.solidity, b.solidity)) return false;
      } else if (a.solidity !== undefined || Object.prototype.hasOwnProperty.call(a, "solidity")) {
        return false;
      }
      const aAlt = a.alternate;
      if (b.alternate !== undefined) {
        if (!areSafeAltValuesEqual(aAlt, b.alternate)) return false;
      } else if (aAlt !== undefined || "alternate" in a) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
};

const cleanImageColorDefaults = (image: ImageData): ImageData => {
  const record = image as unknown as Record<string, unknown>;
  let changed = false;
  const out: Record<string, unknown> = { ...record };
  if ("colorizeTint" in out) {
    const normalized = normalizeOptionalTint(out.colorizeTint);
    if (normalized === undefined) {
      delete out.colorizeTint;
      changed = true;
    } else if (!Object.is(normalized, out.colorizeTint)) {
      out.colorizeTint = normalized;
      changed = true;
    }
  }
  if ("colorizeOverprint" in out && typeof out.colorizeOverprint !== "boolean") {
    delete out.colorizeOverprint;
    changed = true;
  }
  if ("placedSpotInks" in out) {
    const normalizedInks = normalizePlacedSpotInks(out.placedSpotInks);
    if (normalizedInks === undefined) {
      delete out.placedSpotInks;
      changed = true;
    } else if (!arePlacedSpotInksEqual(out.placedSpotInks, normalizedInks)) {
      out.placedSpotInks = normalizedInks;
      changed = true;
    }
  }
  return changed ? (out as unknown as ImageData) : image;
};

/**
 * TableCellData의 배경/대각선 기본값 색상 필드를 정리한다.
 *
 * @param cell - 셀 데이터
 * @returns 정리된 셀 데이터 (변경 없으면 원본 참조)
 * @throws 없음
 */
const cleanTableCellColorDefaults = (
  cell: TableCellData,
  visited: WeakSet<object>,
  depth: number,
): TableCellData => {
  if (!cell || typeof cell !== "object" || depth > MAX_RECURSION_DEPTH || visited.has(cell)) {
    return cell;
  }
  visited.add(cell);
  const out: Record<string, unknown> = { ...(cell as unknown as Record<string, unknown>) };
  let changed = false;
  for (const field of ["backgroundTint", "diagonalTint"] as const) {
    if (!(field in out)) continue;
    const value = out[field];
    const normalized = normalizeOptionalTint(value);
    if (normalized === undefined) {
      delete out[field];
      changed = true;
    } else if (!Object.is(normalized, value)) {
      out[field] = normalized;
      changed = true;
    }
  }
  if ("backgroundOverprint" in out && typeof out.backgroundOverprint !== "boolean") {
    delete out.backgroundOverprint;
    changed = true;
  }
  if ("diagonalOverprint" in out && typeof out.diagonalOverprint !== "boolean") {
    delete out.diagonalOverprint;
    changed = true;
  }
  if (Array.isArray(cell.children)) {
    const { items: children, changed: childrenChanged } = mapDenseWithChange(
      cell.children,
      (child) => cleanFrameColorDefaults(child, visited, depth + 1),
    );
    if (childrenChanged) {
      out.children = children;
      changed = true;
    }
  }
  return changed ? (out as unknown as TableCellData) : cell;
};

/**
 * TableData의 보더/셀 기본값 색상 필드를 정리한다.
 *
 * @param table - 테이블 데이터
 * @returns 정리된 테이블 데이터 (변경 없으면 원본 참조)
 * @throws 없음
 */
const cleanTableColorDefaults = (
  table: TableData,
  visited: WeakSet<object>,
  depth: number,
): TableData => {
  if (!table || typeof table !== "object" || depth > MAX_RECURSION_DEPTH || visited.has(table)) {
    return table;
  }
  visited.add(table);
  let changed = false;
  let borders = table.borders;
  if (table.borders) {
    const cleanFace = (face: import("@/types").BorderFace): import("@/types").BorderFace => {
      if (!face || typeof face !== "object") return face;
      const record = face as unknown as Record<string, unknown>;
      const nextTint = "tint" in record ? normalizeOptionalTint(record.tint) : undefined;
      const changedTint = "tint" in record && !Object.is(nextTint, record.tint);
      const changedOverprint = "overprint" in record && typeof record.overprint !== "boolean";
      if (!changedTint && !changedOverprint) return face;
      const out = { ...record };
      if (changedTint) {
        if (nextTint === undefined) delete out.tint;
        else out.tint = nextTint;
      }
      if (changedOverprint) delete out.overprint;
      return out as unknown as import("@/types").BorderFace;
    };
    let hChanged = false;
    const h = Array.isArray(table.borders.h)
      ? (() => {
          const { items: nextH, changed: outerHChanged } = mapDenseWithChange(table.borders.h, (row) => {
            if (!Array.isArray(row)) return row;
            const { items: nextRow, changed: rowChanged } = mapDenseWithChange(row, cleanFace);
            if (rowChanged) {
              hChanged = true;
              return nextRow;
            }
            return row;
          });
          if (outerHChanged) hChanged = true;
          return hChanged ? nextH : table.borders.h;
        })()
      : table.borders.h;
    let vChanged = false;
    const v = Array.isArray(table.borders.v)
      ? (() => {
          const { items: nextV, changed: outerVChanged } = mapDenseWithChange(table.borders.v, (row) => {
            if (!Array.isArray(row)) return row;
            const { items: nextRow, changed: rowChanged } = mapDenseWithChange(row, cleanFace);
            if (rowChanged) {
              vChanged = true;
              return nextRow;
            }
            return row;
          });
          if (outerVChanged) vChanged = true;
          return vChanged ? nextV : table.borders.v;
        })()
      : table.borders.v;
    if (hChanged || vChanged) {
      borders = { ...table.borders, h, v };
      changed = true;
    }
  }
  let children = table.children;
  if (Array.isArray(table.children)) {
    const { items: nextChildren, changed: rowsChanged } = mapDenseWithChange(table.children, (row) => {
      if (!row || !Array.isArray(row.children)) return row;
      const { items: cells, changed: cellsChanged } = mapDenseWithChange(row.children, (cell) => {
        if (!cell || typeof cell !== "object") return cell;
        return cleanTableCellColorDefaults(cell, visited, depth + 1);
      });
      if (!cellsChanged) return row;
      return { ...row, children: cells };
    });
    if (rowsChanged) {
      children = nextChildren;
      changed = true;
    }
  }
  if (!changed) return table;
  return {
    ...table,
    ...(borders !== undefined ? { borders } : {}),
    ...(children !== undefined ? { children } : {}),
  };
};

/**
 * FrameData의 배경/테두리/직선/자식 기본값 색상 필드를 정리한다.
 *
 * @param frame - 프레임 데이터
 * @returns 정리된 프레임 데이터 (변경 없으면 원본 참조)
 * @throws 없음
 */
const cleanFrameColorDefaults = (
  frame: FrameData,
  visited: WeakSet<object>,
  depth: number,
): FrameData => {
  if (!frame || typeof frame !== "object" || depth > MAX_RECURSION_DEPTH || visited.has(frame)) {
    return frame;
  }
  visited.add(frame);
  const out: Record<string, unknown> = { ...(frame as unknown as Record<string, unknown>) };
  let changed = false;
  for (const field of ["backgroundTint", "borderTint"] as const) {
    if (!(field in out)) continue;
    const value = out[field];
    const normalized = normalizeOptionalTint(value);
    if (normalized === undefined) {
      delete out[field];
      changed = true;
    } else if (!Object.is(normalized, value)) {
      out[field] = normalized;
      changed = true;
    }
  }
  for (const field of ["backgroundOverprint", "borderOverprint"] as const) {
    if (field in out && typeof out[field] !== "boolean") {
      delete out[field];
      changed = true;
    }
  }
  if (frame.lineStyle && typeof frame.lineStyle === "object") {
    const ls = frame.lineStyle as unknown as Record<string, unknown>;
    const nextTint = "strokeTint" in ls ? normalizeOptionalTint(ls.strokeTint) : undefined;
    const changedTint = "strokeTint" in ls && !Object.is(nextTint, ls.strokeTint);
    const changedOverprint = "strokeOverprint" in ls && typeof ls.strokeOverprint !== "boolean";
    if (changedTint || changedOverprint) {
      const nextLs = { ...ls };
      if (changedTint) {
        if (nextTint === undefined) delete nextLs.strokeTint;
        else nextLs.strokeTint = nextTint;
      }
      if (changedOverprint) delete nextLs.strokeOverprint;
      changed = true;
      if (Object.keys(nextLs).length === 0) delete out.lineStyle;
      else out.lineStyle = nextLs;
    }
  }
  const children = frame.children;
  if (children) {
    if (Array.isArray(children)) {
      const { items: nextChildren, changed: childrenChanged } = mapDenseWithChange(
        children,
        (child) => cleanFrameColorDefaults(child, visited, depth + 1),
      );
      if (childrenChanged) {
        out.children = nextChildren;
        changed = true;
      }
    } else if (children.type === "text-frame") {
      const cleaned = cleanTextFrameColorDefaults(children);
      if (cleaned !== children) {
        out.children = cleaned;
        changed = true;
      }
    } else if (children.type === "text") {
      const legacy = children as TextData;
      const cleaned = cleanStyleColorDefaults(legacy.textStyle);
      if (cleaned !== legacy.textStyle) {
        out.children = { ...legacy, ...(cleaned !== undefined ? { textStyle: cleaned } : {}) };
        changed = true;
      }
    } else if (children.type === "image") {
      const cleaned = cleanImageColorDefaults(children);
      if (cleaned !== children) {
        out.children = cleaned;
        changed = true;
      }
    } else if (children.type === "table") {
      const cleaned = cleanTableColorDefaults(children, visited, depth + 1);
      if (cleaned !== children) {
        out.children = cleaned;
        changed = true;
      }
    }
  }
  return changed ? (out as unknown as FrameData) : frame;
};

/**
 * StoryData의 문단/인라인 기본값 색상 필드를 정리한다.
 *
 * @param story - 스토리 데이터
 * @returns 정리된 스토리 데이터 (변경 없으면 원본 참조)
 * @throws 없음
 */
const cleanStoryColorDefaults = (story: StoryData): StoryData => {
  const paragraphs = cleanParagraphBlocksColorDefaults(story.paragraphs);
  const content = cleanInlineContentColorDefaults(story.content);
  if (paragraphs === story.paragraphs && content === story.content) return story;
  return {
    ...story,
    ...(paragraphs !== undefined ? { paragraphs } : {}),
    ...(content !== undefined ? { content } : {}),
  };
};

/**
 * NoteItemData의 문단/인라인 기본값 색상 필드를 정리한다.
 *
 * @param note - 노트 아이템
 * @returns 정리된 노트 아이템 (변경 없으면 원본 참조)
 * @throws 없음
 */
const cleanNoteItemColorDefaults = (note: NoteItemData): NoteItemData => {
  const paragraphs = cleanParagraphBlocksColorDefaults(note.paragraphs);
  const content = cleanInlineContentColorDefaults(note.content);
  if (paragraphs === note.paragraphs && content === note.content) return note;
  return {
    ...note,
    ...(paragraphs !== undefined ? { paragraphs } : {}),
    ...(content !== undefined ? { content } : {}),
  };
};

/**
 * 각주/미주 옵션 내 구분선의 tint/overprint 기본값을 정리한다.
 *
 * @param options - FootnoteOptions/EndnoteOptions
 * @returns 정리된 옵션 (변경 없으면 원본 참조)
 * @throws 없음
 */
export const cleanNoteOptionsColorDefaults = <T extends object | undefined>(options: T): T => {
  if (!options || typeof options !== "object") return options;
  const record = options as Record<string, unknown>;
  let changed = false;
  const out: Record<string, unknown> = { ...record };
  for (const key of ["rule", "ruleAbove", "continuationRuleAbove"] as const) {
    const rule = out[key];
    if (typeof rule !== "object" || rule === null) continue;
    const r = rule as Record<string, unknown>;
    const inheritsRuleColor = typeof r.color !== "string" || r.color.trim() === "";
    const nextTint = "tint" in r
      ? (inheritsRuleColor && typeof r.tint === "number" && Number.isFinite(r.tint)
          ? clampTintPercent(r.tint)
          : normalizeOptionalTint(r.tint))
      : undefined;
    const changedTint = "tint" in r && !Object.is(nextTint, r.tint);
    const changedOverprint = "overprint" in r && typeof r.overprint !== "boolean";
    if (!changedTint && !changedOverprint) continue;
    const nextRule = { ...r };
    if (changedTint) {
      if (nextTint === undefined) delete nextRule.tint;
      else nextRule.tint = nextTint;
    }
    if (changedOverprint) delete nextRule.overprint;
    out[key] = nextRule;
    changed = true;
  }
  return changed ? (out as T) : options;
};

/**
 * 마스터 페이지의 스타일/페이지 기본값 색상 필드를 정리한다.
 *
 * `stripDefaultTint`는 최상위 루트 `DocumentData.textStyle` 전용이므로
 * 마스터 자체 `textStyle`·`paragraphStyle`은 명시적 `tint: 100` 오버라이드를 보존한다.
 *
 * @param master - 마스터 페이지 데이터
 * @returns 정리된 마스터 페이지 데이터 (변경 없으면 원본 참조)
 * @throws 없음
 */
export const cleanMasterColorDefaults = (master: MasterPageData): MasterPageData => {
  if (!master || typeof master !== "object") return master;
  // WU-P58-02 (B-03): stripDefaultTint는 최상위 루트 DocumentData.textStyle 전용 (WU-SC02-P02).
  // master.textStyle은 문서 루트 아래 레이어이므로 명시적 tint: 100 오버라이드를 보존한다.
  const cleanedMasterTextStyle = cleanStyleColorDefaults(master.textStyle);
  const rawMasterParagraphStyle = (master as { paragraphStyle?: ParagraphStyle }).paragraphStyle;
  const cleanedMasterParagraphStyle = cleanParagraphStyleColorDefaults(rawMasterParagraphStyle);
  let pagesChanged = false;
  let nextPages = master.pages;
  if (Array.isArray(master.pages)) {
    const { items: mappedPages, changed: mappedPagesChanged } = mapDenseWithChange(
      master.pages,
      (p) => (p && typeof p === "object" ? cleanPageColorDefaults(p) : p),
    );
    pagesChanged = mappedPagesChanged;
    nextPages = mappedPages;
  }
  const textStyleChanged = cleanedMasterTextStyle !== master.textStyle;
  const paragraphStyleChanged = cleanedMasterParagraphStyle !== rawMasterParagraphStyle;
  if (!pagesChanged && !textStyleChanged && !paragraphStyleChanged) return master;
  return {
    ...master,
    ...(textStyleChanged && cleanedMasterTextStyle !== undefined
      ? { textStyle: cleanedMasterTextStyle }
      : {}),
    ...(paragraphStyleChanged && cleanedMasterParagraphStyle !== undefined
      ? { paragraphStyle: cleanedMasterParagraphStyle }
      : {}),
    ...(pagesChanged ? { pages: nextPages } : {}),
  } as MasterPageData;
};

/**
 * 페이지의 스타일/프레임/스토리 기본값 색상 필드를 정리한다.
 *
 * @param page - 페이지 데이터
 * @returns 정리된 페이지 데이터 (변경 없으면 원본 참조)
 * @throws 없음
 */
const cleanPageColorDefaults = (page: PageData): PageData => {
  const textStyle = cleanStyleColorDefaults(page.textStyle);
  const paragraphStyle = cleanParagraphStyleColorDefaults(page.paragraphStyle);
  let children = page.children;
  if (Array.isArray(page.children)) {
    const { items: nextChildren, changed: childrenChanged } = mapDenseWithChange(
      page.children,
      (c) => (c && typeof c === "object" ? cleanFrameColorDefaults(c, new WeakSet(), 0) : c),
    );
    if (childrenChanged) children = nextChildren;
  }
  let stories = page.stories;
  if (Array.isArray(page.stories)) {
    const { items: nextStories, changed: storiesChanged } = mapDenseWithChange(
      page.stories,
      (st) => (st && typeof st === "object" ? cleanStoryColorDefaults(st) : st),
    );
    if (storiesChanged) stories = nextStories;
  }
  if (
    textStyle === page.textStyle &&
    paragraphStyle === page.paragraphStyle &&
    children === page.children &&
    stories === page.stories
  ) {
    return page;
  }
  return {
    ...page,
    ...(textStyle !== undefined ? { textStyle } : {}),
    ...(paragraphStyle !== undefined ? { paragraphStyle } : {}),
    ...(children !== undefined ? { children } : {}),
    ...(stories !== undefined ? { stories } : {}),
  };
};

/**
 * 명명 스타일 정의의 textStyle 기본값을 정리한다.
 *
 * @param def - 명명 스타일 정의
 * @returns 정리된 정의 (변경 없으면 원본 참조)
 * @throws 없음
 */
const cleanNamedStyleColorDefaults = (def: NamedStyleDefinition): NamedStyleDefinition => {
  const textStyle = cleanStyleColorDefaults(def.textStyle) as Partial<TextStyle> | undefined;
  const paragraphStyle = cleanParagraphStyleColorDefaults(def.paragraphStyle);
  if (textStyle === def.textStyle && paragraphStyle === def.paragraphStyle) return def;
  return {
    ...def,
    ...(textStyle !== undefined ? { textStyle } : {}),
    ...(paragraphStyle !== undefined ? { paragraphStyle } : {}),
  };
};

/**
 * 문서 전역 스타일/프레임/스토리/노트 기본값 색상 필드를 정리한다.
 *
 * @param base - 정규화 중인 문서 데이터
 * @returns 없음 (제자리 반영)
 * @throws 없음
 */
const cleanDocumentColorDefaults = (base: DocumentData): void => {
  if (base.textStyle !== undefined) {
    const cleanedDocTextStyle = cleanStyleColorDefaults(base.textStyle, { stripDefaultTint: true }) as TextStyle;
    if (cleanedDocTextStyle !== base.textStyle) {
      base.textStyle = cleanedDocTextStyle;
    }
  }
  const cleanedDocParagraphStyle = cleanParagraphStyleColorDefaults(base.paragraphStyle);
  if (cleanedDocParagraphStyle !== base.paragraphStyle && cleanedDocParagraphStyle !== undefined) {
    base.paragraphStyle = cleanedDocParagraphStyle;
  }

  if (Array.isArray(base.styles)) {
    const { items: nextStyles, changed } = mapDenseWithChange(
      base.styles,
      (st) => (st && typeof st === "object" ? cleanNamedStyleColorDefaults(st) : st),
    );
    if (changed) base.styles = nextStyles;
  }
  if (Array.isArray(base.pages)) {
    const { items: nextPages, changed } = mapDenseWithChange(
      base.pages,
      (p) => (p && typeof p === "object" ? cleanPageColorDefaults(p) : p),
    );
    if (changed) base.pages = nextPages;
  }
  if (Array.isArray(base.masters)) {
    const { items: nextMasters, changed } = mapDenseWithChange(
      base.masters,
      (master) => cleanMasterColorDefaults(master),
    );
    if (changed) base.masters = nextMasters;
  }
  if (Array.isArray(base.stories)) {
    const { items: nextStories, changed } = mapDenseWithChange(
      base.stories,
      (st) => (st && typeof st === "object" ? cleanStoryColorDefaults(st) : st),
    );
    if (changed) base.stories = nextStories;
  }
  if (Array.isArray(base.footnotes)) {
    const { items: nextNotes, changed } = mapDenseWithChange(
      base.footnotes,
      (n) => (n && typeof n === "object" ? cleanNoteItemColorDefaults(n) : n),
    );
    if (changed) base.footnotes = nextNotes;
  }
  if (Array.isArray(base.endnotes)) {
    const { items: nextNotes, changed } = mapDenseWithChange(
      base.endnotes,
      (n) => (n && typeof n === "object" ? cleanNoteItemColorDefaults(n) : n),
    );
    if (changed) base.endnotes = nextNotes;
  }
  if (base.footnoteOptions !== undefined) {
    const cleanedFootnoteOptions = cleanNoteOptionsColorDefaults(base.footnoteOptions);
    if (cleanedFootnoteOptions !== base.footnoteOptions) {
      base.footnoteOptions = cleanedFootnoteOptions;
    }
  }
  if (base.endnoteOptions !== undefined) {
    const cleanedEndnoteOptions = cleanNoteOptionsColorDefaults(base.endnoteOptions);
    if (cleanedEndnoteOptions !== base.endnoteOptions) {
      base.endnoteOptions = cleanedEndnoteOptions;
    }
  }
  if (Array.isArray(base.tableStories)) {
    const { items: nextTableStories, changed } = mapDenseWithChange(base.tableStories, (story) => {
      if (!story || typeof story !== "object" || !story.table) return story;
      const cleaned = cleanTableColorDefaults(story.table, new WeakSet(), 0);
      if (cleaned === story.table) return story;
      return { ...story, table: cleaned };
    });
    if (changed) base.tableStories = nextTableStories;
  }
};

/**
 * mixedInkGroups를 omit-when-empty 규약으로 정규화한다.
 *
 * @param raw - 입력 배열
 * @returns 유효 배열 또는 undefined
 * @throws 없음
 */
const VALID_PROCESS_INK_NAMES: ReadonlySet<string> = new Set([
  "Cyan",
  "Magenta",
  "Yellow",
  "Black",
]);

const MIXED_INK_RAMP_EPSILON = 1e-9;
const MAX_MIXED_INK_GROUP_COMBINATIONS = 4096;

const normalizeMixedInkGroups = (
  raw: unknown,
  colors: CMYKColorSet = {},
): MixedInkGroupDef[] | undefined => {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const result: MixedInkGroupDef[] = [];
  const seenIds = new Set<string>();
  for (const entry of raw) {
    const identity = normalizeMixedInkGroupIdentity(entry);
    if (identity === undefined) continue;
    const candidate = entry as Partial<MixedInkGroupDef>;
    if (
      seenIds.has(identity.id) ||
      !Array.isArray(candidate.inks) ||
      candidate.inks.length > MAX_DEVICEN_CHANNELS
    ) {
      continue;
    }
    const inks = sanitizeMixedInkGroupInks(candidate.inks, colors);
    if (inks === undefined) continue;
    seenIds.add(identity.id);
    result.push({
      id: identity.id,
      name: identity.name,
      inks,
    });
  }
  return result.length > 0 ? result : undefined;
};

/**
 * Mixed Ink Group의 `inks` 배열을 SSOT 규칙(프로세스 4종·중복 색판·ramp·4096 상한)으로 검증한다.
 */
export const sanitizeMixedInkGroupInks = (
  rawInks: unknown,
  colors: CMYKColorSet | undefined,
): MixedInkGroupDef["inks"] | undefined => {
  if (!Array.isArray(rawInks) || rawInks.length > MAX_DEVICEN_CHANNELS) return undefined;
  const seenInkKeys = new Set<string>();
  const seenResolvedSpotNames = new Set<string>();
  const inks = rawInks.filter(
    (ink): ink is MixedInkGroupDef["inks"][number] => {
      if (
        !isPlainObjectRecord(ink) ||
        !isValidIdentifierString(ink.name) ||
        (ink.type !== "process" && ink.type !== "spot") ||
        (ink.type === "process" && !VALID_PROCESS_INK_NAMES.has(ink.name)) ||
        (ink.type === "spot" && SYSTEM_SWATCH_NAMES.has(ink.name)) ||
        typeof ink.initialPct !== "number" ||
        !Number.isFinite(ink.initialPct) || ink.initialPct < 0 || ink.initialPct > 100 ||
        typeof ink.repeat !== "number" ||
        !Number.isInteger(ink.repeat) || ink.repeat < 0 || ink.repeat > 100 ||
        typeof ink.incrementPct !== "number" ||
        !Number.isFinite(ink.incrementPct) || ink.incrementPct < 0 || ink.incrementPct > 100 ||
        ink.initialPct + ink.repeat * ink.incrementPct > 100 + MIXED_INK_RAMP_EPSILON
      ) {
        return false;
      }
      if (seenInkKeys.has(ink.name)) return false;
      if (ink.type === "spot") {
        if (!isValidMixedInkSpotComponent(colors, ink.name)) return false;
        const target = colors![ink.name];
        const rawSpotName =
          target && typeof target === "object" && "kind" in target && target.kind === "base" && typeof target.spotName === "string"
            ? target.spotName
            : ink.name;
        const resolvedName = normalizeSpotPlateKey(rawSpotName);
        if (seenResolvedSpotNames.has(resolvedName)) return false;
        seenResolvedSpotNames.add(resolvedName);
      }
      seenInkKeys.add(ink.name);
      return true;
    },
  );
  if (inks.length === 0) return undefined;
  if (!inks.some((ink) => ink.type === "spot")) return undefined;
  let totalCombinations = 1;
  for (const ink of inks) {
    const factor = ink.repeat + 1;
    if (totalCombinations > Math.floor(MAX_MIXED_INK_GROUP_COMBINATIONS / factor)) {
      return undefined;
    }
    totalCombinations *= factor;
  }
  return inks.map((ink) => ({ ...ink }));
};

/**
 * `inkManager.inks[key]` 단일 오버라이드 엔트리를 SSOT 규칙으로 정규화한다.
 */
export const sanitizeSpotInkOverride = (
  rawValue: unknown,
): import("@/types").SpotInkOverride | undefined => {
  if (!isPlainObjectRecord(rawValue)) return undefined;
  const value = rawValue as Partial<import("@/types").SpotInkOverride>;
  const aliasTo =
    typeof value.aliasTo === "string" && value.aliasTo.length > 0
      ? value.aliasTo
      : undefined;
  const printingOrder =
    typeof value.printingOrder === "number"
    && Number.isFinite(value.printingOrder)
    && Number.isInteger(value.printingOrder)
    && value.printingOrder >= 1
      ? value.printingOrder
      : undefined;
  const inkType = isValidInkType(value.inkType) ? value.inkType : undefined;
  const solidity = normalizeOptionalSolidity(value.solidity);
  const override: import("@/types").SpotInkOverride = {
    ...(typeof value.convertToProcess === "boolean" && { convertToProcess: value.convertToProcess }),
    ...(aliasTo !== undefined && { aliasTo }),
    ...(printingOrder !== undefined && { printingOrder }),
    ...(inkType !== undefined && { inkType }),
    ...(solidity !== undefined && { solidity }),
  };
  return Object.keys(override).length > 0 ? override : undefined;
};

/**
 * `InkManagerConfig`의 스칼라 필드만 SSOT 규칙으로 추출한다.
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
 * InkManagerConfig를 omit-when-undefined 규약으로 정규화한다.
 *
 * @param raw - 입력 설정
 * @returns 정규화된 설정 또는 undefined
 * @throws 없음
 */
const normalizeInkManager = (
  raw: unknown,
  colors?: CMYKColorSet,
  droppedColorKeys?: ReadonlySet<string>,
): InkManagerConfig | undefined => {
  if (!isPlainObjectRecord(raw)) return undefined;
  const candidate = raw as Partial<InkManagerConfig>;
  const out: InkManagerConfig = sanitizeInkManagerScalars(candidate);
  const rawInks = safeReadProp(candidate, "inks");
  if (isPlainObjectRecord(rawInks)) {
    const droppedPlateKeys = droppedColorKeys
      ? new Set(Array.from(droppedColorKeys, (k) => normalizeSpotPlateKey(k)))
      : undefined;
    const colorEntriesByPlate = indexColorsByEffectivePlate(
      colors,
      (colorKey, colorEntry) => {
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
      },
    );
    const inks: NonNullable<InkManagerConfig["inks"]> = {};
    const seenInkPlates = new Set<string>();
    for (const { name: key, entry: rawValue } of orderEntriesNfcFirst(safeObjectEntries(rawInks))) {
      if (!isValidInkManagerKey(key)) continue;
      const sanitized = sanitizeSpotInkOverride(rawValue);
      if (sanitized === undefined) continue;
      const rawAliasTo =
        typeof sanitized.aliasTo === "string"
        && isValidInkAliasTargetName(sanitized.aliasTo)
        && !isSameInkPlate(key, sanitized.aliasTo)
          ? sanitized.aliasTo
          : undefined;
      const rawAliasPlateKey = rawAliasTo !== undefined ? normalizeSpotPlateKey(rawAliasTo) : undefined;
      const matchedColor = rawAliasPlateKey !== undefined ? colorEntriesByPlate.get(rawAliasPlateKey) : undefined;
      const aliasTo =
        rawAliasTo !== undefined
        && isAllowedInkAliasTarget(rawAliasTo, {
          colors,
          droppedPlateKeys,
          matchedColor,
          isValidCustomSpot: isValidCustomSpotAliasSwatch,
        })
          ? rawAliasTo
          : undefined;
      const { aliasTo: _ignoredAlias, ...rest } = sanitized;
      const override: import("@/types").SpotInkOverride = {
        ...rest,
        ...(aliasTo !== undefined && { aliasTo }),
      };
      if (Object.keys(override).length > 0) {
        const plateKey = normalizeSpotPlateKey(key);
        if (seenInkPlates.has(plateKey)) continue;
        seenInkPlates.add(plateKey);
        inks[key] = override;
      }
    }
    breakInkAliasCycles(inks);
    for (const [inkKey, override] of Object.entries(inks)) {
      if (Object.keys(override).length === 0) delete inks[inkKey];
    }
    if (Object.keys(inks).length > 0) out.inks = inks;
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

/**
 * 문서 데이터를 신형(페이지 모델)으로 정규화한다.
 *
 * 단일 소스 규칙: DOM `data` setter와 `DocumentEngine` 양쪽이 이 함수를 공유한다.
 * - `pages`가 있으면 그대로 반환 (신형).
 * - `pages`가 없고 `children`(레거시 PageData 배열)이 있으면 1원소 pages로 래핑.
 *   레거시 루트의 `stories`·전역 스타일은 문서 속성으로 승격되어 그대로 유지되며,
 *   **geometry 전체(width/height/columns/gap/padding 4면)가 pages[0]에 복사된다**
 *   (레거시 루트의 padding은 면(페이지) 속성이다 — 누락되면 페이지 그리드가
 *   좌측 0부터 시작해 컬럼 폭 합계보다 남은 폭이 전부 우측 여백으로 보이는
 *   좌표 붕괴가 발생한다. 인쇄(pdf-gen)도 같은 정규화를 거치므로 인쇄
 *   패리티까지 무너뜨린다).
 * - 양쪽 모두 없으면 `pages: []`.
 *
 * lockup 레지스트리도 이 함수에서 검증·치유한다: 유효하지 않은 엔트리는
 * drop하고, 유효 엔트리 기준으로 프레임 `lockupId`를 정합하며, `memberIds`를
 * 부모 `children` 순서로 재정렬한다. lockup이 하나도 없으면 `lockups` 필드를
 * 방출하지 않는다 (byte-identity 계약).
 *
 * 원본 객체는 변경하지 않는다 (순수 함수).
 *
 * @param raw - 정규화 전 문서 데이터 (레거시 또는 신형)
 * @returns 정규화된 신형 문서 데이터 (pages 필드 보장)
 * @throws 없음 — 잘못된 lockup은 폐기로 치유한다
 *
 * @example
 * ```ts
 * // 레거시 입력 — children이 padding·geometry와 함께 pages로 래핑된다
 * normalizeDocumentData({ width: 257, height: 370, columns: 6, gap: 3,
 *   paddingLeft: 10, paddingRight: 10, paragraphStyle: {}, textStyle: {},
 *   children: [frame] });
 * // → { pages: [{ width: 257, paddingLeft: 10, ..., children: [frame] }] }
 *
 * // 신형 입력 — 무변경 반환
 * normalizeDocumentData({ pages: [{ width: 257, ... }] });
 * // → { pages: [{ width: 257, ... }] }
 * ```
 */
export const normalizeDocumentData = (raw: DocumentData): Required<Pick<DocumentData, "pages">> & DocumentData => {
  if (raw === null || raw === undefined || typeof raw !== "object" || safeIsArray(raw)) {
    return { pages: [], pageStart: "right", spreadPages: 1 } as unknown as Required<Pick<DocumentData, "pages">> & DocumentData;
  }
  // slotMode는 omit-when-default — 'positional'만 보존하고 'page-number'는 방출하지 않는다.
  let rawSlotMode: DocumentData["slotMode"];
  let rawWithoutSlotMode: Omit<DocumentData, "slotMode">;
  try {
    const { slotMode, ...rest } = raw;
    rawSlotMode = slotMode;
    rawWithoutSlotMode = rest;
  } catch {
    const cloned = clonePlainFallback(raw);
    const safeRaw: Record<string, unknown> =
      cloned !== null && typeof cloned === "object" && !Array.isArray(cloned)
        ? (cloned as Record<string, unknown>)
        : {};
    rawSlotMode = safeRaw.slotMode as DocumentData["slotMode"];
    delete safeRaw.slotMode;
    rawWithoutSlotMode = safeRaw as Omit<DocumentData, "slotMode">;
  }
  const slotModeField = rawSlotMode === 'positional' ? ({ slotMode: 'positional' } as const) : {};
  const safePages = safeReadOwnProp(rawWithoutSlotMode, "pages") as DocumentData["pages"] | undefined;
  const base: Required<Pick<DocumentData, "pages">> & DocumentData = safePages !== undefined
    ? { ...rawWithoutSlotMode, ...slotModeField, pages: safePages, pageStart: rawWithoutSlotMode.pageStart ?? 'right', spreadPages: rawWithoutSlotMode.spreadPages ?? 1 } as Required<Pick<DocumentData, "pages">> & DocumentData
    : (() => {
        const legacyChildren = rawWithoutSlotMode.children ?? [];
        const legacy = rawWithoutSlotMode as DocumentData & {
          width?: number; height?: number;
          columns?: number | number[]; gap?: number | number[];
        };
        return {
          ...rawWithoutSlotMode,
          ...slotModeField,
          pageStart: rawWithoutSlotMode.pageStart ?? 'right',
          spreadPages: rawWithoutSlotMode.spreadPages ?? 1,
          pages: [{
            width: legacy.width ?? 0,
            height: legacy.height ?? 0,
            ...(rawWithoutSlotMode.paddingTop !== undefined && { paddingTop: rawWithoutSlotMode.paddingTop }),
            ...(rawWithoutSlotMode.paddingRight !== undefined && { paddingRight: rawWithoutSlotMode.paddingRight }),
            ...(rawWithoutSlotMode.paddingBottom !== undefined && { paddingBottom: rawWithoutSlotMode.paddingBottom }),
            ...(rawWithoutSlotMode.paddingLeft !== undefined && { paddingLeft: rawWithoutSlotMode.paddingLeft }),
            columns: legacy.columns ?? 1,
            gap: legacy.gap ?? 0,
            paragraphStyle: rawWithoutSlotMode.paragraphStyle ?? {},
            textStyle: rawWithoutSlotMode.textStyle ?? {},
            children: legacyChildren,
          }],
        };
      })();

  const normalizedStyles = normalizeNamedStyles(rawWithoutSlotMode.styles);
  const rawColorsRecord = isPlainObjectRecord(rawWithoutSlotMode.colors) ? rawWithoutSlotMode.colors : undefined;
  const { colors: normalizedColors, dedupedSpotRemap } = normalizeColorSetWithRemap(rawWithoutSlotMode.colors);
  const droppedColorKeys = new Set<string>();
  if (rawColorsRecord !== undefined) {
    for (const key of safeObjectKeys(rawColorsRecord)) {
      if (
        !dedupedSpotRemap.has(key) &&
        (normalizedColors === undefined ||
          !Object.prototype.hasOwnProperty.call(normalizedColors, key))
      ) {
        droppedColorKeys.add(key);
      }
    }
  }
  const remapName = (name: string): string => dedupedSpotRemap.get(name) ?? name;
  let mixedInkGroupsInput: unknown = rawWithoutSlotMode.mixedInkGroups;
  let inkManagerInput: unknown = rawWithoutSlotMode.inkManager;
  if (dedupedSpotRemap.size > 0) {
    if (Array.isArray(rawWithoutSlotMode.mixedInkGroups)) {
      mixedInkGroupsInput = mapDense(rawWithoutSlotMode.mixedInkGroups, (group) => {
        if (!isPlainObjectRecord(group) || !Array.isArray(group.inks)) return group;
        return {
          ...group,
          inks: mapDense(group.inks, (ink) =>
            isPlainObjectRecord(ink) && ink.type === "spot" && typeof ink.name === "string"
              ? { ...ink, name: remapName(ink.name) }
              : ink,
          ),
        };
      });
    }
    if (isPlainObjectRecord(rawWithoutSlotMode.inkManager) && isPlainObjectRecord(rawWithoutSlotMode.inkManager.inks)) {
      const inkRemapMap = new Map<string, string>(dedupedSpotRemap);
      for (const [oldKey, newKey] of dedupedSpotRemap) {
        const oldRaw = rawColorsRecord !== undefined ? safeReadOwnProp(rawColorsRecord, oldKey) : undefined;
        const oldNorm = oldRaw !== undefined ? tryNormalizeSwatchEntry(oldRaw as ColorSwatchEntry) : undefined;
        if (!oldNorm || oldNorm.kind !== "base" || oldNorm.colorType !== "spot" || oldNorm.systemRole !== undefined) {
          continue;
        }
        const oldEffective = resolveEffectiveSpotName(oldNorm.spotName, oldKey);
        if (oldEffective === undefined || oldEffective === "") continue;
        const newRaw = rawColorsRecord !== undefined ? safeReadOwnProp(rawColorsRecord, newKey) : undefined;
        const newNorm = newRaw !== undefined ? tryNormalizeSwatchEntry(newRaw as ColorSwatchEntry) : undefined;
        const newEffective =
          newNorm && newNorm.kind === "base" && newNorm.colorType === "spot" && newNorm.systemRole === undefined
            ? resolveEffectiveSpotName(newNorm.spotName, newKey)
            : undefined;
        const mappedTarget =
          newEffective !== undefined && newEffective !== "" ? newEffective : newKey;
        if (oldEffective !== oldKey || mappedTarget !== newKey) {
          inkRemapMap.set(oldEffective, mappedTarget);
        }
      }
      const remappedInks = remapInkOverridesMap(
        rawWithoutSlotMode.inkManager.inks,
        (name) => inkRemapMap.get(name) ?? name,
        {
          isEntryValid: (_mappedKey, entry) => sanitizeSpotInkOverride(entry) !== undefined,
        },
      );
      inkManagerInput = { ...rawWithoutSlotMode.inkManager, inks: remappedInks };
    }
  }
  const normalizedMixedInkGroups = normalizeMixedInkGroups(mixedInkGroupsInput, normalizedColors ?? {});
  const normalizedInkManager = normalizeInkManager(inkManagerInput, normalizedColors, droppedColorKeys);
  const normalizedLists = normalizeListDefinitions(rawWithoutSlotMode.lists);
  if (typeof base.styleName === 'string' && base.styleName.trim().length > 0) {
    base.styleName = base.styleName.trim();
  } else {
    delete base.styleName;
  }
  if (normalizedStyles !== undefined) base.styles = normalizedStyles;
  else delete base.styles;
  if (normalizedColors !== undefined) base.colors = normalizedColors;
  else delete base.colors;
  if (normalizedMixedInkGroups !== undefined) base.mixedInkGroups = normalizedMixedInkGroups;
  else delete base.mixedInkGroups;
  if (normalizedInkManager !== undefined) base.inkManager = normalizedInkManager;
  else delete base.inkManager;
  if (normalizedLists !== undefined) base.lists = normalizedLists;
  else delete base.lists;
  if (dedupedSpotRemap.size > 0) {
    // WU-P58-01 (B-02): visitDocumentColorSlots(readOnly=false)는 중첩 슬롯을 제자리 변이하므로
    // 순수 함수 계약(Object.freeze 입력 포함)을 보존하기 위해 리맵이 필요한 경우에만 깊은 복사본에 적용한다.
    // dedupedSpotRemap.size === 0인 일반 문서(I1 byte-identity 경로)에는 추가 복사를 발생시키지 않는다.
    const clonedBase = safeClonePlainData(base);
    visitDocumentColorSlots(clonedBase, remapName);
    Object.assign(base, clonedBase);
    if (clonedBase.inkManager === undefined) delete base.inkManager;
  }

  for (const listKey of ["textAnchors", "crossReferenceFormats", "crossReferences", "tocStyles", "tocInstances", "indexTopics", "indexMarkers", "footnotes", "endnotes"] as const) {
    const list = base[listKey];
    if (Array.isArray(list) && list.length > 0) {
      if (listKey === "indexTopics") {
        (base as Record<string, unknown>)[listKey] = (list as NonNullable<DocumentData["indexTopics"]>)
          .filter((topic) => topic !== null && typeof topic === "object")
          .map((topic) => {
            const topicLevels = safeReadOwnProp(topic, "levels");
            const rawLevels = Array.isArray(topicLevels) ? topicLevels : [];
            const cleanLevels = rawLevels.filter((lv): lv is string => typeof lv === "string" && lv.length > 0);
            const firstFallback = typeof rawLevels[0] === "string" ? rawLevels[0] : "";
            const levels = (cleanLevels.length > 0 ? cleanLevels : [firstFallback]) as [string, string?, string?, string?];
            const next: Record<string, unknown> = {};
            for (const k of safeObjectKeys(topic)) {
              if (k === "levels" || k === "sortBy" || isPrototypePollutionKey(k)) continue;
              const v = safeReadOwnProp(topic, k);
              if (v !== undefined) next[k] = v;
            }
            next.levels = levels;
            const topicSortBy = safeReadOwnProp(topic, "sortBy");
            if (Array.isArray(topicSortBy)) {
              const cleanSort = mapDense(topicSortBy, (s) => (typeof s === "string" && s.length > 0 ? s : undefined));
              while (cleanSort.length > 0 && cleanSort[cleanSort.length - 1] === undefined) {
                cleanSort.pop();
              }
              if (cleanSort.length > 0) {
                next.sortBy = cleanSort as [string?, string?, string?, string?];
              }
            }
            return next;
          });
      } else {
        (base as Record<string, unknown>)[listKey] = list;
      }
    } else {
      delete base[listKey];
    }
  }
  if (base.indexSortMode === "consonant") {
    delete base.indexSortMode;
  }
  for (const optKey of ["indexOptions", "footnoteOptions", "endnoteOptions"] as const) {
    const opt = base[optKey];
    if (opt === undefined) {
      delete base[optKey];
      continue;
    }
    if (optKey === "indexOptions") {
      const cleaned = { ...opt } as Record<string, unknown>;
      if (cleaned.replaceExisting === true) delete cleaned.replaceExisting;
      if (cleaned.includeHiddenEntries === false) delete cleaned.includeHiddenEntries;
      if (Array.isArray(cleaned.levelStyleNames)) {
        const cleanLevelStyles = mapDense(cleaned.levelStyleNames, (v) =>
          typeof v === "string" && v.length > 0 ? v : undefined,
        );
        if (cleanLevelStyles.every((v) => v === undefined)) {
          delete cleaned.levelStyleNames;
        } else {
          cleaned.levelStyleNames = cleanLevelStyles;
        }
      }
      if (Object.keys(cleaned).length === 0) {
        delete base[optKey];
      } else {
        (base as Record<string, unknown>)[optKey] = cleaned;
      }
      continue;
    }
    if (optKey === "footnoteOptions" || optKey === "endnoteOptions") {
      const cleaned = { ...opt } as Record<string, unknown>;
      if (cleaned.prefix === "") delete cleaned.prefix;
      if (cleaned.suffix === "") delete cleaned.suffix;
      if (optKey === "footnoteOptions" && cleaned.hangingIndent !== true) delete cleaned.hangingIndent;
      if (
        optKey === "footnoteOptions" &&
        (typeof cleaned.maxAreaPercent !== "number" ||
          !Number.isFinite(cleaned.maxAreaPercent) ||
          cleaned.maxAreaPercent <= 0 ||
          cleaned.maxAreaPercent >= MAX_AREA_PERCENT_UNLIMITED)
      ) {
        delete cleaned.maxAreaPercent;
      }
      if (Object.keys(cleaned).length === 0) {
        delete base[optKey];
      } else {
        (base as Record<string, unknown>)[optKey] = cleaned;
      }
    }
  }

  const normalizedBleed = normalizeBleedQuad(base);
  if (normalizedBleed.bleedTop !== undefined) base.bleedTop = normalizedBleed.bleedTop;
  else delete base.bleedTop;
  if (normalizedBleed.bleedRight !== undefined) base.bleedRight = normalizedBleed.bleedRight;
  else delete base.bleedRight;
  if (normalizedBleed.bleedBottom !== undefined) base.bleedBottom = normalizedBleed.bleedBottom;
  else delete base.bleedBottom;
  if (normalizedBleed.bleedLeft !== undefined) base.bleedLeft = normalizedBleed.bleedLeft;
  else delete base.bleedLeft;

  const normalizedMode = normalizeOutputMode(base.outputMode);
  if (normalizedMode !== undefined) base.outputMode = normalizedMode;
  else delete base.outputMode;

  // WU-P58-01 (B-01): dedupedSpotRemap이 적용된 base.masters를 기준으로 정규화한다.
  const normalizedMasters = normalizeMasters(base.masters);
  if (normalizedMasters !== undefined) base.masters = normalizedMasters;
  else delete base.masters;

  const validMasterIds = new Set((normalizedMasters ?? []).map((m) => m.id));
  if (typeof base.defaultMasterId !== 'string' || !validMasterIds.has(base.defaultMasterId)) {
    delete base.defaultMasterId;
  }
  if ('_masterVariableContext' in base) {
    delete base._masterVariableContext;
  }

  // 페이지 단위 bleed 및 마스터 필드 정규화 (§3.1·§3.2) — 문서 최상위 bleed와 동일한
  // omit-when-zero·음수/비숫자 소거를 각 면에 적용한다. bleed/마스터 없는 페이지는
  // 키를 추가하지 않아 byte-identity를 유지한다.
  base.pages = (Array.isArray(base.pages) ? base.pages : [])
    .filter((page): page is PageData => page !== null && typeof page === 'object')
    .map((page) => {
    // bleed 키를 먼저 구조분해로 제거한 뒤 정규화 결과만 재조립한다.
    // `{...page, ...bleed}`는 normalizeBleedQuad가 생략한 0/음수 키를 page에
    // 잔존시키므로(M-3-1), omit-when-zero 계약을 보장할 수 없다.
    const { bleedTop: _bt, bleedRight: _br, bleedBottom: _bb, bleedLeft: _bl, guides: rawGuides, styleName: rawPageStyleName, ...restPage } = page;
    const normalizedGuides = normalizePageGuides(rawGuides);
    const normalizedPageStyleName = typeof rawPageStyleName === 'string' && rawPageStyleName.trim().length > 0
      ? rawPageStyleName.trim()
      : undefined;
    const withBleed: PageData = {
      ...restPage,
      ...(normalizedPageStyleName !== undefined && { styleName: normalizedPageStyleName }),
      ...normalizeBleedQuad(page),
      ...(normalizedGuides !== undefined && { guides: normalizedGuides }),
    };
    return normalizePageMasterFields(withBleed, validMasterIds);
  });

  if ('tableStories' in base) {
    if (!Array.isArray(base.tableStories)) {
      delete base.tableStories;
    } else {
      const validStories = base.tableStories
        .map((s): NonNullable<DocumentData["tableStories"]>[number] | undefined => {
          if (s === null || typeof s !== "object" || Array.isArray(s)) return undefined;
          const rawFrameIds = safeReadOwnProp(s, "frameIds");
          if (!Array.isArray(rawFrameIds)) return undefined;
          const out: Record<string, unknown> = {};
          for (const k of safeObjectKeys(s)) {
            if (k === "frameIds" || isPrototypePollutionKey(k)) continue;
            const v = safeReadOwnProp(s, k);
            if (v !== undefined) out[k] = v;
          }
          out.frameIds = rawFrameIds.filter((id): id is string => typeof id === "string" && id.length > 0);
          return out as NonNullable<DocumentData["tableStories"]>[number];
        })
        .filter((s): s is NonNullable<DocumentData["tableStories"]>[number] => s !== undefined)
        .filter((s) => s.frameIds.length > 0);
      if (validStories.length === 0) {
        delete base.tableStories;
      } else {
        base.tableStories = validStories;
      }
    }
  }

  cleanDocumentColorDefaults(base);

  const pages = base.pages;
  const locations = collectFrameLocations(pages);
  const rawLockups: unknown = rawWithoutSlotMode.lockups;
  const hasLockupMetadata = rawLockups !== undefined
    || [...locations.values()].some((entry) =>
      entry.frame.lockupId !== undefined || 'lockupId' in entry.frame);

  if (!hasLockupMetadata && !('lockups' in base)) return base;

  const { lockups, rewrittenFrames, discarded } = normalizeLockupRegistry(rawLockups, pages);
  if (discarded > 0) {
    logger.warn(`[lockup] dropped ${discarded} invalid lockup ${discarded === 1 ? 'entry' : 'entries'}`);
  }

  const nextPages = rewritePages(pages, rewrittenFrames);
  const withoutLockups = { ...base };
  delete withoutLockups.lockups;
  if (lockups.length > 0) withoutLockups.lockups = lockups;
  withoutLockups.pages = nextPages;
  return withoutLockups;
}

/**
 * 레거시 판정. 레거시 입력(페이지 개념 없는 단일 캔버스)이면 true.
 * 판정 근거: `pages` 필드 부재. `children`이 PageData 배열이었던 0.x 입력만
 * 레거시로 간주한다.
 *
 * @param raw - 판정 대상 문서 데이터
 * @returns 레거시 형태이면 true
 */
export const isLegacyDocumentData = (raw: DocumentData): boolean => {
  if (raw === null || raw === undefined || typeof raw !== "object" || safeIsArray(raw)) {
    return false;
  }
  try {
    return raw.pages === undefined && raw.children !== undefined;
  } catch {
    return false;
  }
}
