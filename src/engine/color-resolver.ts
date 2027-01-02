/**
 * 단일 색상 해석 엔진 (DOM 무의존 순수 모듈).
 *
 * `ColorRegistry`(브라우저 싱글턴)와 `ColorRegistryEngineImpl`(Node 엔진)이
 * 공유하는 단일 소스다. Process/Spot, CMYK/Lab, Tint Swatch, Mixed Ink Swatch,
 * 시스템 예약 스와치 4종(`[None]`, `[Paper]`, `[Black]`, `[Registration]`)을
 * 해석하며, 화면용 CSS 색상과 출력용 `PrintColorSpec`을 동일 규칙으로 산출한다.
 *
 * @file src/engine/color-resolver.ts
 */

import type {
  BaseColorSwatch,
  CMYKColor,
  CMYKColorSet,
  ColorSwatchEntry,
  InkManagerConfig,
  InkType,
  MixedInkColorSwatch,
  PrintColorSpec,
  PrintColorSpecOptions,
  SpotAlternateSpec,
  TintColorSwatch,
} from "@/types";
import type {
  ColorRegistryEngine,
  EngineResources,
  FontLoaderEngine,
} from "./types";
import {
  FORBIDDEN_SWATCH_KEYS,
  MAX_DEVICEN_CHANNELS,
  PDF_PROCESS_COLORANT_NAMES,
  SYSTEM_SWATCH_BLACK,
  SYSTEM_SWATCH_NAMES,
  SYSTEM_SWATCH_NONE,
  SYSTEM_SWATCH_PAPER,
  SYSTEM_SWATCH_REGISTRATION,
} from "@/types";
import { clampTintPercent } from "./tint";
import { MAX_DENSE_ARRAY_SCAN_LENGTH } from "./dense-array";
import {
  applyTintToRgb,
  blendSubtractiveInksToRgb,
  cmykToRgb,
  labD50ToSrgb,
  rgbToHex,
} from "./color-conversion";
import {
  MAX_RECURSION_DEPTH,
  clampCmykByte,
  hasValidCmyk,
  hasValidLab,
  isFiniteInRange,
  isPlainObjectRecord,
  isPositiveFiniteNumber,
  isValidCmykByte,
  normalizeOptionalSolidity,
  safeCloneArray,
  safeDeepClonePlainValue,
  safeDeleteOwnProp,
  safeHasOwn,
  safeObjectEntries,
  safeObjectKeys,
  maxPositiveFiniteMm,
  safeIsArray,
  safePickPlainObject,
  safeReadAliasTo,
  safeReadProp,
  safeShallowClonePlainRecord,
  safeStructuredClone,
} from "./spot-color/safe-record";
import { combineSubtractiveTintPercent } from "./spot-color/mixed-ink-rules";

export {
  MAX_RECURSION_DEPTH,
  clampCmykByte,
  combineSubtractiveTintPercent,
  hasValidCmyk,
  hasValidLab,
  isFiniteInRange,
  isPlainObjectRecord,
  isPositiveFiniteNumber,
  isValidCmykByte,
  maxPositiveFiniteMm,
  normalizeOptionalSolidity,
  safeCloneArray,
  safeDeepClonePlainValue,
  safeDeleteOwnProp,
  safeHasOwn,
  safeIsArray,
  safeObjectEntries,
  safeObjectKeys,
  safePickPlainObject,
  safeReadAliasTo,
  safeReadProp,
  safeShallowClonePlainRecord,
  safeStructuredClone,
};
import {
  INVALID_SPOT_NAME_CHAR_RE,
  VALID_INK_TYPES,
  compareSpotPlateKeys,
  hasControlChar,
  hasLoneUtf16Surrogate,
  indexColorsByEffectivePlate,
  isForbiddenSwatchKey,
  isPrototypePollutionKey,
  isReservedSpotColorantName,
  isSkippableImplicitBlackPaintColorName,
  isSkippableShapePaintColorName,
  isSkippableTextOutlineColorName,
  isValidInkAliasTargetName,
  isValidInkType,
  isZeroInkPrintColorSpec,
  isValidIdentifierString,
  isValidInkManagerKey,
  normalizeReservedLookupName,
  normalizeSpotColorantName,
  normalizeSpotPlateKey,
  normalizeTextPrintColorName,
  orderEntriesNfcFirst,
  resolveEffectiveSpotName,
  resolveImplicitBlackColorName,
} from "./spot-color/plate-identity";

export {
  INVALID_SPOT_NAME_CHAR_RE,
  VALID_INK_TYPES,
  compareSpotPlateKeys,
  indexColorsByEffectivePlate,
  isForbiddenSwatchKey,
  isPrototypePollutionKey,
  isReservedSpotColorantName,
  isSkippableImplicitBlackPaintColorName,
  isSkippableShapePaintColorName,
  isSkippableTextOutlineColorName,
  isValidInkAliasTargetName,
  isValidInkType,
  isZeroInkPrintColorSpec,
  isValidIdentifierString,
  isValidInkManagerKey,
  normalizeReservedLookupName,
  normalizeSpotColorantName,
  normalizeSpotPlateKey,
  normalizeTextPrintColorName,
  orderEntriesNfcFirst,
  resolveEffectiveSpotName,
  resolveImplicitBlackColorName,
};

/** 정규화된 스와치 엔트리 유니온. */
export type NormalizedColorSwatch = BaseColorSwatch | TintColorSwatch | MixedInkColorSwatch;

/** 기본 폴백 CMYK (K100) — 미등록 색상 이름에 사용된다. */
export const DEFAULT_COLOR_CMYK: CMYKColor = { c: 0, m: 0, y: 0, k: 255 };

const resolveValidOverprintMode = (mode: unknown): 0 | 1 =>
  mode === 0 || mode === 1 ? mode : 1;

const readOwnEnumerableProp = (
  obj: Record<string, unknown>,
  key: string,
): unknown =>
  Object.prototype.propertyIsEnumerable.call(obj, key) ? obj[key] : undefined;

/**
 * Base 별색 스와치가 `colorModel`에 부합하는 유효한 색상 페이로드
 * (`cmyk` 또는 `lab`)를 보유하는지 판정한다.
 *
 * @param swatch - 검사할 Base 스와치
 * @returns 유효한 페이로드가 있으면 `true`
 * @throws 없음
 * @example
 * ```ts
 * hasValidBaseSwatchPayload({ kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: NaN, m: 0, y: 0, k: 0 } }); // false
 * ```
 */
export const hasValidBaseSwatchPayload = (swatch: BaseColorSwatch): boolean => {
  if (!isPlainObjectRecord(swatch)) return false;
  const colorModel = safeReadProp(swatch, "colorModel");
  if (colorModel === "cmyk") return hasValidCmyk(safeReadProp(swatch, "cmyk"));
  if (colorModel === "lab") return hasValidLab(safeReadProp(swatch, "lab"));
  return false;
};

/**
 * Base 스와치가 유효한 페이로드 또는 Lab→CMYK 폴백 페이로드를 갖는지 판정하는 SSOT.
 * (`P36-T05`/`P33-T11` 교차 패리티 및 `isSpot`/`isValidMixedInkSpotComponent`/`resolveSpotAction`/`getPrintColorSpec` 4-API 단일화)
 */
export const hasResolvableBaseSwatchPayload = (swatch: BaseColorSwatch): boolean =>
  hasValidBaseSwatchPayload(swatch) ||
  (safeReadProp(swatch, "colorModel") === "lab" && hasValidCmyk(safeReadProp(swatch, "cmyk")));

const ALLOWED_LAB_KEYS: ReadonlySet<string> = new Set(["l", "a", "b"]);
const ALLOWED_BOOK_REF_KEYS: ReadonlySet<string> = new Set([
  "bookId",
  "bookName",
  "code",
  "acbVersion",
]);

/**
 * `InkManagerConfig`를 `safeObjectEntries`/`safeDeepClonePlainValue`로
 * 깊은 방어 복제하는 단일 SSOT.
 *
 * - `raw`와 `raw.inks`, 각 잉크 항목을 각각 정확히 1회만 읽는 단일 패스로 복제한다
 *   (stateful getter를 2회 호출하지 않는다).
 * - `raw`와 `raw.inks` 컨테이너를 `seen`에 선등록해 `raw.self = raw` 같은 순환 참조에서도
 *   `cloned.self === cloned`가 성립한다.
 * - plain object가 아닌 `raw`는 `undefined`, plain object가 아닌 `inks`는 생략으로 처리한다.
 * - 루트와 `inks` 항목 모두 non-plain 값(`Date`/`Map` 등)은 `undefined`로 뭉개지 않고 생략하며,
 *   명시적 `undefined`는 보존한다(대칭 계약).
 *
 * @param raw - 복제할 InkManagerConfig (비신뢰 입력 가능)
 * @returns 깊은 복제본 또는 `undefined`
 * @throws 없음
 * @example
 * ```ts
 * const raw: Record<string, unknown> = { inks: { SpotA: { solidity: 0.5 } } };
 * raw.self = raw;
 * const cloned = cloneInkManagerConfig(raw as never);
 * // cloned.self === cloned
 * ```
 */
export const cloneInkManagerConfig = (
  raw: import("@/types").InkManagerConfig | undefined,
): import("@/types").InkManagerConfig | undefined => {
  if (!isPlainObjectRecord(raw)) return undefined;
  const out: Record<string, unknown> = {};
  const seen = new WeakMap<object, unknown>();
  seen.set(raw, out);
  for (const [key, val] of safeObjectEntries(raw)) {
    if (isPrototypePollutionKey(key)) continue;
    if (key === "inks") {
      if (!isPlainObjectRecord(val)) continue;
      const clonedInks: Record<string, unknown> = {};
      seen.set(val, clonedInks);
      for (const [ik, iv] of safeObjectEntries(val)) {
        if (isPrototypePollutionKey(ik)) continue;
        const clonedEntry = safeDeepClonePlainValue(iv, "skip", seen, 1);
        if (clonedEntry !== undefined || iv === undefined) clonedInks[ik] = clonedEntry;
      }
      out[key] = clonedInks;
      continue;
    }
    const cloned = safeDeepClonePlainValue(val, "skip", seen, 1);
    if (cloned !== undefined || val === undefined) out[key] = cloned;
  }
  return out as unknown as import("@/types").InkManagerConfig;
};

/**
 * `InkManagerConfig`의 결정론적 직렬화 표현 (순환 안전).
 * 객체 키는 정렬하고, 배열은 순서대로, 원시값은 안정적으로 유지한다.
 */
const serializeInkManagerForKey = (value: unknown, seen: Set<object>): unknown => {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === "string" || t === "number" || t === "boolean") return value;
  if (t !== "object") return undefined;
  if (seen.has(value as object)) return "[Circular]";
  seen.add(value as object);
  try {
    if (safeIsArray(value)) {
      let len = 0;
      try {
        len = value.length;
      } catch {
        return [];
      }
      if (len > MAX_DENSE_ARRAY_SCAN_LENGTH) {
        const entries: Array<[number, unknown]> = [];
        const indices: number[] = [];
        let rawKeys: string[];
        try {
          rawKeys = Object.keys(value);
        } catch {
          return { __sparseLen: len, entries: [] };
        }
        for (const key of rawKeys) {
          if (!/^(?:0|[1-9]\d*)$/.test(key)) continue;
          const idx = Number(key);
          if (Number.isInteger(idx) && idx >= 0 && idx < len) indices.push(idx);
        }
        indices.sort((a, b) => a - b);
        for (let i = 0; i < indices.length; i += 1) {
          const idx = indices[i]!;
          const elem = safeReadProp(value, String(idx));
          entries.push([idx, serializeInkManagerForKey(elem, seen)]);
        }
        return { __sparseLen: len, entries };
      }
      const out: unknown[] = [];
      for (let i = 0; i < len; i += 1) {
        if (!safeHasOwn(value, String(i))) {
          out.push(null);
          continue;
        }
        const elem = safeReadProp(value, String(i));
        out.push(serializeInkManagerForKey(elem, seen));
      }
      return out;
    }
    if (isPlainObjectRecord(value)) {
      const out: Record<string, unknown> = {};
      for (const key of safeObjectKeys(value).sort()) {
        if (isPrototypePollutionKey(key)) continue;
        const propVal = safeReadProp(value, key);
        if (propVal === undefined && !safeHasOwn(value, key)) continue;
        out[key] = serializeInkManagerForKey(propVal, seen);
      }
      return out;
    }
    return undefined;
  } finally {
    seen.delete(value as object);
  }
};

/**
 * `InkManagerConfig`의 결정론적·키 순서 독립 캐시 키를 생성한다.
 * `undefined`와 빈 config는 구분되며, `undefined`는 `"undefined"` 문자열로 정규화한다.
 * 엔진 레이아웃/드로우/리소스 캐시(`text-frame-engine.ts`, `document-engine.ts`) 공용 SSOT.
 *
 * @param config - Ink Manager 설정
 * @returns 결정론적 직렬화 키
 * @throws 없음
 */
export const getInkManagerKey = (config: InkManagerConfig | undefined): string => {
  if (config === undefined) return "undefined";
  try {
    const serialized = JSON.stringify(serializeInkManagerForKey(config, new Set()));
    return typeof serialized === "string" ? serialized : "invalid";
  } catch {
    return "invalid";
  }
};

/**
 * `EngineResources` 번들을 방어적으로 생성한다.
 * `inkManager`는 `cloneInkManagerConfig`로 깊은 복제하고, `undefined`면 키를 생략한다.
 *
 * @param ppm - pixels-per-mm
 * @param fontLoader - Node 호환 폰트 로더
 * @param colorRegistry - Node 호환 색상 레지스트리
 * @param inkManager - 문서 레벨 Ink Manager 설정 (선택)
 * @returns 엔진 리소스 번들
 * @throws 없음
 */
export const buildEngineResources = (
  ppm: number,
  fontLoader: FontLoaderEngine,
  colorRegistry: ColorRegistryEngine,
  inkManager: InkManagerConfig | undefined,
): EngineResources => {
  const clonedInkManager = cloneInkManagerConfig(inkManager);
  return {
    ppm,
    fontLoader,
    colorRegistry,
    ...(clonedInkManager !== undefined ? { inkManager: clonedInkManager } : {}),
  };
};

/**
 * 정규화된 별색 판 키(`normalizeSpotPlateKey`) 기준 맵에서 `aliasTo` 순환 간선(back-edge)을
 * 결정론적으로 제거하는 단일 SSOT 헬퍼.
 *
 * - `ink-alias.ts`의 `breakInkAliasCycles`(문서 정규화 Phase 1)와
 *   `ColorResolver._applyInkManagerOverridesToSpec`(인쇄 해석 Phase 2)가
 *   동일한 그래프 알고리즘을 공유하여 순환 입력에서도 색판 수렴 결과를 1:1 일치시킨다.
 * - 맵의 값 객체 `entry.aliasTo`만 in-place 삭제하므로, 불변 입력이 필요한 호출자는
 *   미리 얕은 사본 맵을 구성해 전달해야 한다.
 *
 * @param overrideByPlate - 정규화 판 키 → override 엔트리 맵
 * @param onDeleteAlias - 순환 간선 제거 시 호출될 콜백 (생략 시 `entry.aliasTo` 직접 삭제)
 * @returns 없음
 * @throws 없음
 */
export function breakPlateAliasCycles<T extends { aliasTo?: string }>(
  overrideByPlate: Map<string, T>,
  onDeleteAlias?: (plate: string, entry: T) => void,
  resolveCanonicalPlate?: (plateKey: string) => string,
): void {
  const resolveCanonical = (plate: string): string => {
    if (!resolveCanonicalPlate) return plate;
    try {
      const mapped = resolveCanonicalPlate(plate);
      return typeof mapped === "string" && mapped !== "" ? mapped : plate;
    } catch {
      return plate;
    }
  };
  for (const startPlate of overrideByPlate.keys()) {
    const visitedPlates = new Set<string>([startPlate, resolveCanonical(startPlate)]);
    let currentPlate = startPlate;
    while (true) {
      const entry = overrideByPlate.get(currentPlate);
      if (!entry) break;
      const next = safeReadAliasTo(entry);
      if (typeof next !== "string" || next === "" || isForbiddenSwatchKey(next)) break;
      if (normalizeSpotColorantName(next) === null) break;
      const nextPlate = normalizeSpotPlateKey(next);
      const nextCanonical = resolveCanonical(nextPlate);
      if (visitedPlates.has(nextPlate) || visitedPlates.has(nextCanonical)) {
        if (onDeleteAlias) {
          onDeleteAlias(currentPlate, entry);
        } else {
          safeDeleteOwnProp(entry, "aliasTo");
        }
        break;
      }
      const nextNode = overrideByPlate.has(nextPlate)
        ? nextPlate
        : overrideByPlate.has(nextCanonical)
          ? nextCanonical
          : undefined;
      if (nextNode === undefined) break;
      visitedPlates.add(nextPlate);
      visitedPlates.add(nextCanonical);
      currentPlate = nextNode;
    }
  }
}

type MutableDeviceNColorant = {
  name: string;
  type: "process" | "spot";
  tint: number;
  alternate?: SpotAlternateSpec;
  solidity?: number;
  inkType?: InkType;
};

/**
 * 혼합 잉크/DeviceN 판 병합 시 메타데이터 교체 여부를 판정하는 단일 SSOT.
 *
 * @param prevTint - 기존 컴포넌트 농도 (0–100)
 * @param incomingTint - 유입 컴포넌트 농도 (0–100)
 * @param existingIsCanonical - 기존 항목이 정본 판인지 여부
 * @param incomingIsCanonical - 유입 항목이 정본 판인지 여부
 * @returns 유입 항목 메타데이터로 교체해야 하면 `true`
 * @throws 없음
 */
const shouldReplaceMixedPlateMetadata = (
  prevTint: number,
  incomingTint: number,
  existingIsCanonical: boolean,
  incomingIsCanonical: boolean,
): boolean =>
  (!existingIsCanonical && incomingIsCanonical) ||
  (prevTint === 0 && incomingTint > 0 && existingIsCanonical === incomingIsCanonical);

/** DeviceN 판 병합 시 canonical/alias 메타데이터를 순서 독립적으로 추적하는 내부 상태. */
type DeviceNPlateMergeState = {
  canonical: MutableDeviceNColorant | undefined;
  canonicalSourceKey: string;
  canonicalTint: number;
  alias: MutableDeviceNColorant | undefined;
  aliasSourceKey: string;
  aliasSourceKeys: Set<string>;
  aliasTint: number;
};

const createDeviceNPlateMergeState = (): DeviceNPlateMergeState => ({
  canonical: undefined,
  canonicalSourceKey: "",
  canonicalTint: 0,
  alias: undefined,
  aliasSourceKey: "",
  aliasSourceKeys: new Set<string>(),
  aliasTint: 0,
});

/**
 * 비정본(alias) 메타데이터 우선순위 판정 (순서 독립).
 * positive tint가 0-tint보다 우선하고, 동률은 sourceKey(NFC 우선 + UTF-16)로 결정한다.
 */
const shouldReplaceNonCanonicalMetadata = (
  bestTint: number,
  incomingTint: number,
  bestSourceKey: string,
  incomingSourceKey: string,
): boolean => {
  const bestPositive = bestTint > 0;
  const incomingPositive = incomingTint > 0;
  if (incomingPositive && !bestPositive) return true;
  if (bestPositive && !incomingPositive) return false;
  return compareSpotPlateKeys(incomingSourceKey, bestSourceKey) < 0;
};

/**
 * canonical/alias 상태로부터 최종 메타데이터를 결정론적으로 적용한다.
 * - name/alternate: canonical 우선 (없으면 최선의 alias).
 * - inkType: canonical 우선, canonical 부재 시 alias inkType 보충 (alias 생략해도 canonical 보존).
 * - solidity: 실제 잉크 기여자 우선 — canonical tint > 0 또는 둘 다 0이면 canonical;
 *   canonical 0 + alias > 0이면 R55-05(alias 생략 시 삭제, alias만 있으면 보충, 둘 다 있으면 canonical).
 */
const applyDeviceNMetadata = (
  entry: MutableDeviceNColorant,
  state: DeviceNPlateMergeState,
): void => {
  const canonical = state.canonical;
  const alias = state.alias;
  if (canonical !== undefined) {
    entry.name = canonical.name;
    if (canonical.alternate !== undefined) entry.alternate = canonical.alternate;
    else delete entry.alternate;
    const inkType = canonical.inkType ?? alias?.inkType;
    if (inkType !== undefined) entry.inkType = inkType;
    else delete entry.inkType;
    let solidity: number | undefined;
    if (state.canonicalTint > 0) {
      solidity = canonical.solidity;
    } else if (state.aliasTint > 0) {
      if (alias?.solidity === undefined) solidity = undefined;
      else if (canonical.solidity === undefined) solidity = alias.solidity;
      else solidity = canonical.solidity;
    } else {
      solidity = canonical.solidity;
    }
    if (solidity !== undefined) entry.solidity = solidity;
    else delete entry.solidity;
    return;
  }
  if (alias !== undefined) {
    entry.name = alias.name;
    if (alias.alternate !== undefined) entry.alternate = alias.alternate;
    else delete entry.alternate;
    if (alias.inkType !== undefined) entry.inkType = alias.inkType;
    else delete entry.inkType;
    if (alias.solidity !== undefined) entry.solidity = alias.solidity;
    else delete entry.solidity;
  }
};

function mergeDeviceNColorantEntry(
  list: MutableDeviceNColorant[],
  indexByKey: Map<string, number>,
  incoming: MutableDeviceNColorant,
  canonicalKeys?: Set<string>,
  incomingIsCanonical = false,
  incomingSourceKey?: string,
  stateByKey?: Map<string, DeviceNPlateMergeState>,
  sourceKeyRecorder?: Map<MutableDeviceNColorant, string[]>,
): void {
  const normalizedName = incoming.type === "spot" ? incoming.name.trim() : incoming.name;
  const key = incoming.type === "spot"
    ? `spot:${normalizeSpotPlateKey(normalizedName)}`
    : `process:${normalizedName}`;
  const incomingTint = clampTintPercent(incoming.tint);
  const sourceKey = incomingSourceKey ?? normalizedName;

  const existingIndex = indexByKey.get(key);
  if (existingIndex === undefined) {
    indexByKey.set(key, list.length);
    const entry: MutableDeviceNColorant = { ...incoming, name: normalizedName, tint: incomingTint };
    list.push(entry);
    if (sourceKeyRecorder) sourceKeyRecorder.set(entry, [sourceKey]);
    if (stateByKey) {
      const state = stateByKey.get(key) ?? createDeviceNPlateMergeState();
      if (incomingIsCanonical) {
        state.canonical = { ...incoming, name: normalizedName, tint: incomingTint };
        state.canonicalSourceKey = sourceKey;
        state.canonicalTint = incomingTint;
      } else {
        state.alias = { ...incoming, name: normalizedName, tint: incomingTint };
        state.aliasSourceKey = sourceKey;
        if (sourceKey !== "") state.aliasSourceKeys.add(sourceKey);
        state.aliasTint = incomingTint;
      }
      stateByKey.set(key, state);
    }
    if (incomingIsCanonical) canonicalKeys?.add(key);
    return;
  }

  const existing = list[existingIndex]!;
  const prevTint = clampTintPercent(existing.tint);
  existing.tint = combineSubtractiveTintPercent(prevTint, incomingTint);

  if (!stateByKey) {
    // 상태 맵 미제공 시 기존 동작을 보존한다 (방어 경로).
    const existingIsCanonical = canonicalKeys?.has(key) === true;
    const shouldReplaceMetadata = shouldReplaceMixedPlateMetadata(
      prevTint,
      incomingTint,
      existingIsCanonical,
      incomingIsCanonical,
    );
    if (shouldReplaceMetadata) {
      existing.name = normalizedName;
      if (incoming.alternate !== undefined) existing.alternate = incoming.alternate;
      else delete existing.alternate;
      if (incoming.solidity !== undefined) existing.solidity = incoming.solidity;
      else delete existing.solidity;
      if (incoming.inkType !== undefined) existing.inkType = incoming.inkType;
      else if (existing.inkType === undefined) delete existing.inkType;
      if (incomingIsCanonical) canonicalKeys?.add(key);
    } else if (prevTint === 0 && incomingTint > 0 && existingIsCanonical && !incomingIsCanonical) {
      if (incoming.solidity === undefined) delete existing.solidity;
      else if (existing.solidity === undefined) existing.solidity = incoming.solidity;
      if (existing.inkType === undefined && incoming.inkType !== undefined) existing.inkType = incoming.inkType;
    }
    return;
  }

  const state = stateByKey.get(key) ?? createDeviceNPlateMergeState();
  if (incomingIsCanonical) {
    state.canonicalTint = combineSubtractiveTintPercent(state.canonicalTint, incomingTint);
    if (state.canonical === undefined) {
      state.canonical = { ...incoming, name: normalizedName, tint: incomingTint };
      state.canonicalSourceKey = sourceKey;
    }
    canonicalKeys?.add(key);
  } else {
    if (sourceKey !== "") state.aliasSourceKeys.add(sourceKey);
    state.aliasTint = combineSubtractiveTintPercent(state.aliasTint, incomingTint);
    if (state.alias === undefined) {
      state.alias = { ...incoming, name: normalizedName, tint: incomingTint };
      state.aliasSourceKey = sourceKey;
    } else {
      const bestTint = clampTintPercent(state.alias.tint);
      if (
        shouldReplaceNonCanonicalMetadata(
          bestTint,
          incomingTint,
          state.aliasSourceKey,
          sourceKey,
        )
      ) {
        state.alias = { ...incoming, name: normalizedName, tint: incomingTint };
        state.aliasSourceKey = sourceKey;
      }
    }
  }
  stateByKey.set(key, state);
  applyDeviceNMetadata(existing, state);
  if (sourceKeyRecorder) {
    const recorded: string[] = [];
    const pushKey = (k: string): void => {
      if (k !== "" && !recorded.includes(k)) recorded.push(k);
    };
    pushKey(state.canonicalSourceKey);
    pushKey(state.aliasSourceKey);
    for (const k of state.aliasSourceKeys) pushKey(k);
    if (recorded.length === 0) pushKey(sourceKey);
    sourceKeyRecorder.set(existing, recorded);
  }
}

const ALLOWED_BASE_SWATCH_KEYS: ReadonlySet<string> = new Set([
  "kind",
  "colorType",
  "colorModel",
  "cmyk",
  "lab",
  "spotName",
  "systemRole",
  "inkType",
  "solidity",
  "bookRef",
  "description",
  "linkedExternal",
]);

/** CMYK K100 (0,0,0,255) 판정. */
const isPureK100 = (cmyk: CMYKColor): boolean =>
  Math.abs(cmyk.c) < 1e-6 &&
  Math.abs(cmyk.m) < 1e-6 &&
  Math.abs(cmyk.y) < 1e-6 &&
  Math.abs(cmyk.k - 255) < 1e-6;

/** 프로세스 성분 대표 RGB (Mixed Ink 화면 합성용). */
const PROCESS_COLORANT_RGB: Readonly<Record<string, { r: number; g: number; b: number }>> = {
  Cyan: { r: 0, g: 255, b: 255 },
  Magenta: { r: 255, g: 0, b: 255 },
  Yellow: { r: 255, g: 255, b: 0 },
  Black: { r: 0, g: 0, b: 0 },
};

/** 프로세스 성분 대표 CMYK (Mixed Ink의 레거시 CMYK 폴백 계산용). */
const PROCESS_COLORANT_CMYK: Readonly<Record<string, CMYKColor>> = {
  Cyan: { c: 255, m: 0, y: 0, k: 0 },
  Magenta: { c: 0, m: 255, y: 0, k: 0 },
  Yellow: { c: 0, m: 0, y: 255, k: 0 },
  Black: { c: 0, m: 0, y: 0, k: 255 },
};

const isValidBookRefText = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value === value.trim() &&
  !hasControlChar(value) &&
  !hasLoneUtf16Surrogate(value);

const ALLOWED_LEGACY_CMYK_KEYS: ReadonlySet<string> = new Set(["c", "m", "y", "k"]);

const hasOnlyAllowedLegacyKeys = (
  record: Record<string, unknown>,
  kindValue?: unknown,
  hasKindSnapshot = false,
): boolean => {
  try {
    const resolvedKind = hasKindSnapshot
      ? kindValue
      : "kind" in record
        ? record.kind
        : undefined;
    if (resolvedKind !== undefined) {
      return false;
    }
    for (const key of Object.getOwnPropertyNames(record)) {
      if (key === "kind") continue;
      if (!ALLOWED_LEGACY_CMYK_KEYS.has(key)) return false;
      if (!Object.prototype.propertyIsEnumerable.call(record, key)) return false;
    }
    return true;
  } catch {
    return false;
  }
};

const VALID_COLOR_TYPES: ReadonlySet<string> = new Set(["process", "spot"]);
const VALID_COLOR_MODELS: ReadonlySet<string> = new Set(["cmyk", "lab"]);
const VALID_SYSTEM_ROLES: ReadonlySet<string> = new Set(["none", "paper", "black", "registration"]);
const VALID_MIXED_COMPONENT_TYPES: ReadonlySet<string> = new Set(["process", "spot"]);

const normalizeZero = (value: number): number => (value === 0 ? 0 : value);

/**
 * 레거시 CMYK 엔트리(`{ c, m, y, k }`)인지 판정한다.
 *
 * @param entry - 스와치 엔트리
 * @returns 레거시 CMYK 엔트리면 true
 * @throws 없음
 */
export const isLegacyCmykColor = (entry: ColorSwatchEntry): entry is CMYKColor => {
  if (!isPlainObjectRecord(entry)) return false;
  try {
    const kindVal: unknown = "kind" in entry ? entry.kind : undefined;
    if (kindVal !== undefined) return false;
    if (!hasOnlyAllowedLegacyKeys(entry, kindVal, true)) return false;
    const candidate = entry as Partial<CMYKColor>;
    return (
      isValidCmykByte(candidate.c) &&
      isValidCmykByte(candidate.m) &&
      isValidCmykByte(candidate.y) &&
      isValidCmykByte(candidate.k)
    );
  } catch {
    return false;
  }
};

/**
 * 스와치 엔트리를 판별 유니온 스와치 객체로 정규화한다.
 *
 * @param entry - 레거시 또는 판별 스와치 엔트리
 * @returns 정규화된 스와치
 * @throws {RangeError} 유효한 레거시 CMYK(0–255) 또는 판별 스와치가 아닌 경우
 */
export const normalizeSwatchEntry = (entry: ColorSwatchEntry): NormalizedColorSwatch => {
  if (!isPlainObjectRecord(entry)) {
    throw new RangeError(
      "Swatch entry must be a valid legacy CMYK color or discriminated swatch with kind",
    );
  }
  const record = entry as Record<string, unknown>;
  const kindVal: unknown = "kind" in record ? record.kind : undefined;
  if (kindVal === undefined) {
    if (hasOnlyAllowedLegacyKeys(record, kindVal, true)) {
      const c = record.c;
      const m = record.m;
      const y = record.y;
      const k = record.k;
      if (
        typeof c === "number" && Number.isFinite(c) &&
        typeof m === "number" && Number.isFinite(m) &&
        typeof y === "number" && Number.isFinite(y) &&
        typeof k === "number" && Number.isFinite(k)
      ) {
        if (c < 0 || c > 255 || m < 0 || m > 255 || y < 0 || y > 255 || k < 0 || k > 255) {
          throw new RangeError(
            `normalizeSwatchEntry requires finite CMYK channels in 0–255, got (${String(c)}, ${String(m)}, ${String(y)}, ${String(k)})`,
          );
        }
        return {
          kind: "base",
          colorType: "process",
          colorModel: "cmyk",
          cmyk: {
            c: normalizeZero(c),
            m: normalizeZero(m),
            y: normalizeZero(y),
            k: normalizeZero(k),
          },
        };
      }
    }
    throw new RangeError(
      "Swatch entry must be a valid legacy CMYK color or discriminated swatch with kind",
    );
  }
  if (kindVal === "base" || kindVal === "tint" || kindVal === "mixed-ink") {
    return cloneSwatchSnapshot(entry, new WeakMap(), 0, kindVal) as NormalizedColorSwatch;
  }
  throw new RangeError(
    "Swatch entry must be a valid legacy CMYK color or discriminated swatch with kind",
  );
};

/**
 * 스와치 엔트리를 예외 없이 정규화한다.
 * throwing getter·비신뢰 Proxy 예외 포함 모든 오류를 `undefined`로 정규화한다.
 *
 * @throws 없음
 */
export const tryNormalizeSwatchEntry = (entry: ColorSwatchEntry): NormalizedColorSwatch | undefined => {
  try {
    return normalizeSwatchEntry(entry);
  } catch {
    return undefined;
  }
};


/**
 * Mixed Ink의 spot 성분 이름이 유효한지 판정한다.
 *
 * 인디자인/PDF DeviceN 표준에 따라 혼합잉크의 각 spot 컴포넌트는 잉크 원판
 * (`BaseColorSwatch`의 `colorType === 'spot'`)만 직접 허용하며, Tint·Mixed Ink·
 * Process·시스템 스와치·예약 색상명(`All`/`None`/프로세스 원판명)·빈/공백 이름은
 * 모두 거부한다.
 */
/**
 * 커스텀 스팟 Base 스와치 판별 단일 SSOT.
 *
 * - `kind === "base"`, `colorType === "spot"`, `systemRole === undefined`를 요구한다.
 * - 유효 별색명(`normalizeSpotColorantName(resolveEffectiveSpotName(...))`)을 요구한다.
 * - `requireValidPayload`(기본 `true`)이면 `hasValidBaseSwatchPayload(entry)`를 강제하고,
 *   `allowLabCmykFallback`(기본 `false`)이면 `colorModel === "lab" && hasValidCmyk(entry.cmyk)`
 *   도 허용한다(`SC-D4` 기본 계약은 비활성).
 * - `requireTrimmedKey`(기본 `false`)이면 `keyName` 앞뒤 공백을 허용하지 않는다.
 *
 * @param entry - 검사할 정규화 스와치
 * @param keyName - 스와치 키 이름
 * @param options - 페이로드/키 트림 검증 옵션
 * @returns 유효한 커스텀 스팟 Base 스와치이면 `true`
 * @throws 없음
 * @example
 * ```ts
 * isCustomSpotBaseSwatch({ kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: "PANTONE 185 C" }, "SpotRed"); // true
 * isCustomSpotBaseSwatch({ kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: -50, m: 999, y: 0, k: 0 } }, "Bad"); // false
 * ```
 */
export const isCustomSpotBaseSwatch = (
  entry: NormalizedColorSwatch | undefined,
  keyName: string,
  options?: {
    requireValidPayload?: boolean;
    allowLabCmykFallback?: boolean;
    requireTrimmedKey?: boolean;
  },
): entry is BaseColorSwatch => {
  if (!entry || entry.kind !== "base") return false;
  if (entry.colorType !== "spot") return false;
  if (entry.systemRole !== undefined) return false;
  if (typeof keyName !== "string" || (options?.requireTrimmedKey === true && keyName !== keyName.trim())) {
    return false;
  }
  const effectiveSpotName = resolveEffectiveSpotName(entry.spotName, keyName);
  if (normalizeSpotColorantName(effectiveSpotName) === null) return false;
  if (options?.requireValidPayload !== false) {
    const hasPayload =
      options?.allowLabCmykFallback === false
        ? hasValidBaseSwatchPayload(entry)
        : hasResolvableBaseSwatchPayload(entry);
    if (!hasPayload) return false;
  }
  return true;
};

/**
 * 커스텀 스팟 Base 스와치를 키와 함께 해석해 유효 별색명을 반환한다.
 * `isCustomSpotBaseSwatch`(기본 `requireValidPayload: true`)를 공유해
 * `indexColorsByEffectivePlate` 콜백을 단일 SSOT로 대체한다.
 *
 * @param key - 스와치 키
 * @param entry - 정규화 스와치
 * @returns 커스텀 스팟이면 유효 별색명, 아니면 `{ isCustomSpot: false }`
 * @throws 없음
 */
export const resolveCustomSpotEntry = (
  key: string,
  entry: NormalizedColorSwatch | undefined,
): { isCustomSpot: true; effectiveSpotName: string } | { isCustomSpot: false } => {
  if (!isCustomSpotBaseSwatch(entry, key)) return { isCustomSpot: false };
  const effectiveSpotName = resolveEffectiveSpotName(entry.spotName, key);
  if (effectiveSpotName === undefined) return { isCustomSpot: false };
  return { isCustomSpot: true, effectiveSpotName };
};

/**
 * 정규화된 스와치가 비시스템 사용자 정의 Base 별색이며 유효한 색판명을 갖는지 판정하는 SSOT.
 */
export const isNormalizedCustomSpotBase = (
  entry: NormalizedColorSwatch | undefined,
  keyName: string,
): entry is BaseColorSwatch =>
  isCustomSpotBaseSwatch(entry, keyName, {
    requireValidPayload: true,
    allowLabCmykFallback: true,
    requireTrimmedKey: false,
  });

export const isValidMixedInkSpotComponent = (
  colors: CMYKColorSet | undefined,
  componentName: string,
): boolean => {
  if (!colors || !isPlainObjectRecord(colors)) return false;
  if (
    typeof componentName !== "string" ||
    componentName.trim().length === 0 ||
    componentName !== componentName.trim() ||
    isForbiddenSwatchKey(componentName) ||
    SYSTEM_SWATCH_NAMES.has(componentName)
  ) {
    return false;
  }
  if (!safeHasOwn(colors, componentName)) return false;
  const raw = safeReadProp(colors, componentName);
  if (raw === undefined || raw === null || typeof raw !== "object") return false;
  const entry = tryNormalizeSwatchEntry(raw as ColorSwatchEntry);
  return isNormalizedCustomSpotBase(entry, componentName);
};

/**
 * 문서 직렬화 시 기본값·불필요 키를 정리한다 (SC-D1 / I1).
 *
 * 메타데이터가 없는 process/cmyk Base 스와치는 레거시 `{ c, m, y, k }`로
 * 축약해 기존 CMYK 문서의 byte-identity를 보장한다. 모든 분기에서 입력과
 * 참조가 분리된 새 객체를 반환해 외부 변이 누수를 차단한다.
 *
 * @param entry - 스와치 엔트리
 * @returns 직렬화용 스와치 엔트리
 * @throws {RangeError} CMYK 채널에 비유한 수(`NaN`/`Infinity`)가 포함된 경우
 */
export const sanitizeSwatchForSerialization = (entry: ColorSwatchEntry): ColorSwatchEntry => {
  if (!isPlainObjectRecord(entry)) {
    throw new RangeError("Swatch entry must be a non-null plain object");
  }
  const rawRecord = entry as Record<string, unknown>;
  const rawKind = safeReadProp(rawRecord, "kind");
  if (rawKind === undefined) {
    if (!hasOnlyAllowedLegacyKeys(rawRecord, rawKind, true)) {
      throw new RangeError("Legacy CMYK swatch contains unexpected extra properties");
    }
    const c = safeReadProp(rawRecord, "c");
    const m = safeReadProp(rawRecord, "m");
    const y = safeReadProp(rawRecord, "y");
    const k = safeReadProp(rawRecord, "k");
    if (!isValidCmykByte(c) || !isValidCmykByte(m) || !isValidCmykByte(y) || !isValidCmykByte(k)) {
      throw new RangeError(
        `sanitizeSwatchForSerialization requires finite CMYK channels in 0–255, got (${String(c)}, ${String(m)}, ${String(y)}, ${String(k)})`,
      );
    }
    return {
      c: normalizeZero(c),
      m: normalizeZero(m),
      y: normalizeZero(y),
      k: normalizeZero(k),
    };
  }
  if (rawKind === "tint") {
    const parentName = safeReadProp(rawRecord, "parentName");
    const tint = safeReadProp(rawRecord, "tint");
    const description = safeReadProp(rawRecord, "description");
    if (!isValidIdentifierString(parentName)) {
      throw new RangeError(
        "Tint swatch parentName must be a non-empty, unpadded, non-forbidden string",
      );
    }
    if (description !== undefined && typeof description !== "string") {
      throw new RangeError("Tint swatch description must be a string");
    }
    if (typeof tint !== "number" || !Number.isFinite(tint) || tint < 0 || tint > 100) {
      throw new RangeError("Tint swatch tint must be a finite number in 0–100");
    }
    return {
      kind: "tint",
      parentName,
      tint: normalizeZero(tint),
      ...(description !== undefined ? { description } : {}),
    };
  }
  if (rawKind === "mixed-ink") {
    const components = safeReadProp(rawRecord, "components");
    const groupId = safeReadProp(rawRecord, "groupId");
    const description = safeReadProp(rawRecord, "description");
    if (!Array.isArray(components)) {
      throw new RangeError("Mixed-ink swatch components must be an array");
    }
    const componentCount = components.length;
    if (componentCount === 0 || componentCount > MAX_DEVICEN_CHANNELS) {
      throw new RangeError(
        `Mixed-ink swatch components must contain 1–${MAX_DEVICEN_CHANNELS} entries (got ${componentCount})`,
      );
    }
    if (groupId !== undefined && !isValidIdentifierString(groupId)) {
      throw new RangeError(
        "Mixed-ink swatch groupId must be a non-empty, unpadded, non-forbidden string",
      );
    }
    if (description !== undefined && typeof description !== "string") {
      throw new RangeError("Mixed-ink swatch description must be a string");
    }
    const seenNames = new Set<string>();
    const seenSpotPlateKeys = new Set<string>();
    let hasSpotComponent = false;
    const sanitizedComponents = Array.from({ length: componentCount }, (_, i) => {
      if (!Object.prototype.hasOwnProperty.call(components, i)) {
        throw new RangeError(`Mixed-ink component at index ${i} is missing (sparse array)`);
      }
      const comp: unknown = safeReadProp(components, String(i));
      if (!isPlainObjectRecord(comp)) {
        throw new RangeError("Mixed-ink component must be a plain object");
      }
      const name = safeReadProp(comp, "name");
      const type = safeReadProp(comp, "type");
      const tint = safeReadProp(comp, "tint");
      if (!isValidIdentifierString(name)) {
        throw new RangeError(
          "Mixed-ink component name must be a non-empty, unpadded, non-forbidden string",
        );
      }
      if (typeof type !== "string" || !VALID_MIXED_COMPONENT_TYPES.has(type)) {
        throw new RangeError('Mixed-ink component type must be "process" or "spot"');
      }
      if (typeof tint !== "number" || !Number.isFinite(tint) || tint < 0 || tint > 100) {
        throw new RangeError("Mixed-ink component tint must be a finite number in 0–100");
      }
      if (seenNames.has(name)) {
        throw new RangeError(`Mixed-ink swatch contains duplicate component "${name}"`);
      }
      seenNames.add(name);
      if (type === "process") {
        if (!PDF_PROCESS_COLORANT_NAMES.has(name)) {
          throw new RangeError(
            `Mixed-ink process component "${name}" must be one of Cyan, Magenta, Yellow, Black`,
          );
        }
      } else {
        if (SYSTEM_SWATCH_NAMES.has(name)) {
          throw new RangeError(
            `Mixed-ink spot component must not be a system swatch, got "${name}"`,
          );
        }
        const plateKey = normalizeSpotPlateKey(name);
        if (seenSpotPlateKeys.has(plateKey)) {
          throw new RangeError(`Mixed-ink swatch contains duplicate spot plate "${name}"`);
        }
        seenSpotPlateKeys.add(plateKey);
        hasSpotComponent = true;
      }
      return {
        name,
        type: type as "process" | "spot",
        tint: normalizeZero(tint),
      };
    });
    if (!hasSpotComponent) {
      throw new RangeError("Mixed-ink swatch must contain at least one spot component");
    }
    return {
      kind: "mixed-ink",
      components: sanitizedComponents,
      ...(groupId !== undefined ? { groupId } : {}),
      ...(description !== undefined ? { description } : {}),
    } as ColorSwatchEntry;
  }
  if (rawKind !== "base") {
    throw new RangeError(`Unknown swatch kind "${String(rawKind)}"`);
  }

  // Single-pass snapshot of allowed base-swatch fields to prevent getter TOCTOU.
  const snapshot: Record<string, unknown> = { kind: rawKind };
  for (const key of Object.keys(rawRecord)) {
    if (key === "kind" || !ALLOWED_BASE_SWATCH_KEYS.has(key)) continue;
    const value = safeReadProp(rawRecord, key);
    if (value !== undefined) {
      snapshot[key] = value;
    }
  }

  const colorType = snapshot.colorType;
  const colorModel = snapshot.colorModel;
  const inkType = snapshot.inkType;
  const systemRole = snapshot.systemRole;
  const spotName = snapshot.spotName;
  const description = snapshot.description;
  const linkedExternal = snapshot.linkedExternal;
  const rawCmyk = snapshot.cmyk;
  const rawLab = snapshot.lab;
  const rawSolidity = snapshot.solidity;
  const rawBookRef = snapshot.bookRef;

  if (typeof colorType !== "string" || !VALID_COLOR_TYPES.has(colorType)) {
    throw new RangeError(`Base swatch colorType must be "process" or "spot", got "${String(colorType)}"`);
  }
  if (typeof colorModel !== "string" || !VALID_COLOR_MODELS.has(colorModel)) {
    throw new RangeError(`Base swatch colorModel must be "cmyk" or "lab", got "${String(colorModel)}"`);
  }
  if (inkType !== undefined && !isValidInkType(inkType)) {
    throw new RangeError(`Base swatch inkType is invalid: "${String(inkType)}"`);
  }
  if (systemRole !== undefined && (typeof systemRole !== "string" || !VALID_SYSTEM_ROLES.has(systemRole))) {
    throw new RangeError(`Base swatch systemRole is invalid: "${String(systemRole)}"`);
  }
  if (systemRole === "registration" && (colorType !== "spot" || spotName !== "All")) {
    throw new RangeError(
      'Base swatch with systemRole "registration" must have colorType "spot" and spotName "All"',
    );
  }
  if (
    (systemRole === "none" || systemRole === "paper" || systemRole === "black") &&
    colorType !== "process"
  ) {
    throw new RangeError(
      `Base swatch with systemRole "${systemRole}" must have colorType "process"`,
    );
  }
  if (spotName !== undefined) {
    if (colorType === "process") {
      throw new RangeError("Process swatch must not define spotName");
    }
    const isRegistrationAll = systemRole === "registration" && spotName === "All";
    if (!isRegistrationAll && (typeof spotName !== "string" || normalizeSpotColorantName(spotName) === null)) {
      throw new RangeError(
        `Base swatch spotName "${String(spotName)}" must be a valid PDF spot plate name (ISO 32000-1 §7.3.5 / Annex C.2)`,
      );
    }
  }
  if (description !== undefined && typeof description !== "string") {
    throw new RangeError("Base swatch description must be a string");
  }
  if (linkedExternal !== undefined && typeof linkedExternal !== "boolean") {
    throw new RangeError("Base swatch linkedExternal must be a boolean");
  }

  let normalizedCmyk: CMYKColor | undefined;
  if (rawCmyk !== undefined) {
    if (!isPlainObjectRecord(rawCmyk)) {
      throw new RangeError("Base swatch cmyk must contain finite c, m, y, k values in 0–255");
    }
    const { c, m, y, k } = rawCmyk;
    if (!isValidCmykByte(c) || !isValidCmykByte(m) || !isValidCmykByte(y) || !isValidCmykByte(k)) {
      throw new RangeError("Base swatch cmyk must contain finite c, m, y, k values in 0–255");
    }
    normalizedCmyk = {
      c: normalizeZero(c),
      m: normalizeZero(m),
      y: normalizeZero(y),
      k: normalizeZero(k),
    };
  }
  if (colorModel !== "lab" && normalizedCmyk === undefined) {
    throw new RangeError("Base swatch cmyk must contain finite c, m, y, k values in 0–255");
  }
  if (colorModel === "lab" && rawLab === undefined) {
    throw new RangeError("Lab base swatch requires a finite lab value");
  }

  let normalizedLab: { l: number; a: number; b: number } | undefined;
  if (rawLab !== undefined) {
    const cleanedLab = safePickPlainObject(rawLab, ALLOWED_LAB_KEYS);
    if (!hasValidLab(cleanedLab)) {
      throw new RangeError("Base swatch lab must contain finite l (0–100) and a, b (-128–127) values");
    }
    normalizedLab = {
      l: normalizeZero(cleanedLab.l),
      a: normalizeZero(cleanedLab.a),
      b: normalizeZero(cleanedLab.b),
    };
  }

  let normalizedSolidity: number | undefined;
  if (rawSolidity !== undefined) {
    if (typeof rawSolidity !== "number" || !Number.isFinite(rawSolidity) || rawSolidity < 0 || rawSolidity > 1) {
      throw new RangeError("Base swatch solidity must be a finite number in 0–1");
    }
    normalizedSolidity = normalizeZero(rawSolidity);
  }

  let normalizedBookRef: Record<string, unknown> | undefined;
  if (rawBookRef !== undefined) {
    const cleanedBookRef = safePickPlainObject(rawBookRef, ALLOWED_BOOK_REF_KEYS);
    if (
      cleanedBookRef === undefined ||
      !isValidBookRefText(cleanedBookRef.bookId) ||
      !isValidBookRefText(cleanedBookRef.bookName) ||
      !isValidBookRefText(cleanedBookRef.code) ||
      (cleanedBookRef.acbVersion !== undefined &&
        (typeof cleanedBookRef.acbVersion !== "number" ||
          !Number.isInteger(cleanedBookRef.acbVersion) ||
          cleanedBookRef.acbVersion < 1))
    ) {
      throw new RangeError("Base swatch bookRef is malformed");
    }
    normalizedBookRef = cleanedBookRef;
  }

  const normalizedBase: Record<string, unknown> = {};
  for (const key of Object.keys(snapshot)) {
    if (key === "inkType") {
      if (inkType !== undefined && inkType !== "normal") {
        normalizedBase.inkType = inkType;
      }
      continue;
    }
    if (key === "cmyk") {
      if (normalizedCmyk !== undefined) {
        normalizedBase.cmyk = normalizedCmyk;
      }
      continue;
    }
    if (key === "lab") {
      if (normalizedLab !== undefined) {
        normalizedBase.lab = normalizedLab;
      }
      continue;
    }
    if (key === "solidity") {
      if (normalizedSolidity !== undefined) {
        normalizedBase.solidity = normalizedSolidity;
      }
      continue;
    }
    if (key === "bookRef") {
      if (normalizedBookRef !== undefined) {
        normalizedBase.bookRef = normalizedBookRef;
      }
      continue;
    }
    normalizedBase[key] = snapshot[key];
  }

  const base = normalizedBase as unknown as BaseColorSwatch;
  if (
    normalizedCmyk !== undefined &&
    base.colorType === "process" &&
    base.colorModel === "cmyk" &&
    base.lab === undefined &&
    base.spotName === undefined &&
    base.systemRole === undefined &&
    base.inkType === undefined &&
    base.solidity === undefined &&
    base.bookRef === undefined &&
    base.description === undefined &&
    base.linkedExternal === undefined
  ) {
    return {
      c: base.cmyk.c,
      m: base.cmyk.m,
      y: base.cmyk.y,
      k: base.cmyk.k,
    };
  }
  return base;
};

/**
 * 예약 시스템 스와치 4종의 기본 정의를 생성한다.
 *
 * @returns 시스템 스와치 이름 → Base 스와치 맵 (매 호출 새 객체)
 * @throws 없음
 */
export const createDefaultSystemSwatches = (): Record<string, BaseColorSwatch> => ({
  [SYSTEM_SWATCH_NONE]: {
    kind: "base",
    colorType: "process",
    colorModel: "cmyk",
    cmyk: { c: 0, m: 0, y: 0, k: 0 },
    systemRole: "none",
  },
  [SYSTEM_SWATCH_PAPER]: {
    kind: "base",
    colorType: "process",
    colorModel: "cmyk",
    cmyk: { c: 0, m: 0, y: 0, k: 0 },
    systemRole: "paper",
  },
  [SYSTEM_SWATCH_BLACK]: {
    kind: "base",
    colorType: "process",
    colorModel: "cmyk",
    cmyk: { c: 0, m: 0, y: 0, k: 255 },
    systemRole: "black",
  },
  [SYSTEM_SWATCH_REGISTRATION]: {
    kind: "base",
    colorType: "spot",
    colorModel: "cmyk",
    cmyk: { c: 0, m: 0, y: 0, k: 255 },
    spotName: "All",
    systemRole: "registration",
  },
});

/**
 * 시스템 예약 스와치 이름인지 판정한다.
 *
 * @param name - 스와치 이름
 * @returns `[None]`/`[Paper]`/`[Black]`/`[Registration]` 중 하나면 true
 * @throws 없음
 */
export const isSystemSwatchName = (name: string): boolean => SYSTEM_SWATCH_NAMES.has(name);

/**
 * 숫자 Tint를 0–100으로 정규화한다 (미지정 → 100, 명시적 비유한수 → 0).
 *
 * @param tint - 입력 Tint 퍼센트
 * @returns 0–100 범위의 Tint
 * @throws 없음
 */
const normalizeTint = (tint: number | undefined | null): number => clampTintPercent(tint);

/**
 * CMYK 채널을 Tint 퍼센트로 스케일링한다 (0–255 범위, 소수 유지).
 *
 * @param cmyk - 원본 CMYK
 * @param tintPct - 0–100 Tint
 * @returns 스케일링된 CMYK
 * @throws 없음
 */
const scaleCmyk = (cmyk: CMYKColor, tintPct: number): CMYKColor => {
  const factor = normalizeTint(tintPct) / 100;
  const scale = (channel: number): number =>
    Math.max(0, Math.min(255, (Number.isFinite(channel) ? channel : 0) * factor));
  return {
    c: scale(cmyk.c),
    m: scale(cmyk.m),
    y: scale(cmyk.y),
    k: scale(cmyk.k),
  };
};

/**
 * CMYK 채널을 Tint 퍼센트로 스케일링하고 정수 바이트로 반올림한다.
 *
 * @param cmyk - 원본 CMYK
 * @param tintPct - 0–100 Tint
 * @returns 0–255 정수 CMYK
 * @throws 없음
 */
const scaleCmykRounded = (cmyk: CMYKColor, tintPct: number): CMYKColor => {
  const scaled = scaleCmyk(cmyk, tintPct);
  return {
    c: Math.round(scaled.c),
    m: Math.round(scaled.m),
    y: Math.round(scaled.y),
    k: Math.round(scaled.k),
  };
};

/**
 * 두 잉크의 반사율을 감산 합성해 CMYK 채널을 병합한다.
 *
 * @param base - 누적 CMYK
 * @param addition - 추가 CMYK
 * @returns 합성된 CMYK (0–255 정수)
 * @throws 없음
 */
const combineCmykSubtractive = (base: CMYKColor, addition: CMYKColor): CMYKColor => {
  const combine = (a: number, b: number): number => {
    const ra = 1 - Math.max(0, Math.min(255, a)) / 255;
    const rb = 1 - Math.max(0, Math.min(255, b)) / 255;
    return Math.round(Math.max(0, Math.min(255, 255 * (1 - ra * rb))));
  };
  return {
    c: combine(base.c, addition.c),
    m: combine(base.m, addition.m),
    y: combine(base.y, addition.y),
    k: combine(base.k, addition.k),
  };
};

/**
 * 별색 Base 스와치의 AlternateSpace 스펙을 만든다.
 *
 * @param swatch - BaseColorSwatch
 * @returns SpotAlternateSpec
 * @throws 없음
 */
const buildAlternateSpec = (swatch: BaseColorSwatch): SpotAlternateSpec => {
  if (swatch.colorModel === "lab" && hasValidLab(swatch.lab)) {
    return {
      model: "lab",
      lab: { l: swatch.lab.l, a: swatch.lab.a, b: swatch.lab.b },
      ...(hasValidCmyk(swatch.cmyk)
        ? {
            fallbackCmyk: {
              c: swatch.cmyk.c,
              m: swatch.cmyk.m,
              y: swatch.cmyk.y,
              k: swatch.cmyk.k,
            },
          }
        : {}),
    };
  }
  const safeCmyk = hasValidCmyk(swatch.cmyk)
    ? { c: swatch.cmyk.c, m: swatch.cmyk.m, y: swatch.cmyk.y, k: swatch.cmyk.k }
    : { c: 0, m: 0, y: 0, k: 255 };
  return { model: "cmyk", cmyk: safeCmyk };
};

const cloneSwatchSnapshot = (
  value: unknown,
  seen: WeakMap<object, unknown> = new WeakMap(),
  depth = 0,
  materializedKind?: unknown,
): unknown => {
  if (value === null || typeof value !== "object") return value;
  if (depth > MAX_RECURSION_DEPTH) {
    return safeIsArray(value) ? [] : undefined;
  }
  if (seen.has(value)) return seen.get(value);
  if (safeIsArray(value)) {
    return safeCloneArray(
      value,
      (elem) => ({
        ok: true,
        value: cloneSwatchSnapshot(elem, seen, depth + 1),
      }),
      seen,
      "skip",
      true,
    );
  }
  if (isPlainObjectRecord(value)) {
    let proto: object | null = null;
    try {
      const rawProto: unknown = Object.getPrototypeOf(value);
      proto = rawProto === null ? null : Object.prototype;
    } catch {
      return undefined;
    }
    const out: Record<string, unknown> = Object.create(proto);
    seen.set(value, out);
    let propNames: string[];
    try {
      propNames = Object.getOwnPropertyNames(value);
    } catch {
      return out;
    }
    for (const pk of propNames) {
      if (FORBIDDEN_SWATCH_KEYS.has(pk)) continue;
      let desc: PropertyDescriptor | undefined;
      try {
        desc = Object.getOwnPropertyDescriptor(value, pk);
      } catch {
        continue;
      }
      if (!desc) continue;
      if (depth === 0 && pk === "kind" && materializedKind !== undefined && !("value" in desc)) {
        Object.defineProperty(out, pk, {
          enumerable: desc.enumerable ?? true,
          configurable: true,
          writable: true,
          value: materializedKind,
        });
      } else if ("value" in desc) {
        Object.defineProperty(out, pk, {
          ...desc,
          value: cloneSwatchSnapshot(desc.value, seen, depth + 1),
        });
      } else {
        const val = safeReadProp(value, pk);
        if (val !== undefined) {
          Object.defineProperty(out, pk, {
            enumerable: desc.enumerable,
            configurable: true,
            writable: true,
            value: cloneSwatchSnapshot(val, seen, depth + 1),
          });
        }
      }
    }
    return out;
  }
  try {
    return structuredClone(value);
  } catch {
    return undefined;
  }
};

/**
 * `ColorRegistryEngineImpl`과 `ColorRegistry`가 공유하는 색상 해석기.
 *
 * @example
 * ```ts
 * const resolver = new ColorResolver();
 * resolver.init({ spot: { kind: 'base', colorType: 'spot', colorModel: 'cmyk', cmyk: { c: 0, m: 255, y: 255, k: 0 } } });
 * resolver.getCSSColor('spot', 50); // Tint 50% 화면색
 * ```
 */
export class ColorResolver {
  private _colorSet: CMYKColorSet = {};
  private _normalizedCache: Map<string, NormalizedColorSwatch> = new Map();
  private _defaultColor: CMYKColor = { ...DEFAULT_COLOR_CMYK };
  private _ready = false;
  private _revision = 0;
  private _deviceNSourceKeyByColorant: Map<MutableDeviceNColorant, string[]> | undefined = undefined;

  /**
   * 색상 셋으로 초기화한다.
   *
   * @param colorSet - 스와치 색상 셋
   * @returns 없음
   * @throws 없음
   */
  init(colorSet: CMYKColorSet): void {
    if (isPlainObjectRecord(colorSet)) {
      const snapshot: CMYKColorSet = Object.create(null);
      for (const [k, v] of safeObjectEntries(colorSet)) {
        if (isForbiddenSwatchKey(k)) continue;
        snapshot[k] = cloneSwatchSnapshot(v) as ColorSwatchEntry;
      }
      this._colorSet = snapshot;
    } else {
      this._colorSet = Object.create(null);
    }
    this._normalizedCache = new Map();
    this._defaultColor = { ...DEFAULT_COLOR_CMYK };
    this._ready = true;
    this._revision += 1;
  }

  /** 초기화 여부. */
  get ready(): boolean {
    return this._ready;
  }

  /** `init()` 호출마다 단조 증가하는 색상 셋 리비전. */
  get revision(): number {
    return this._revision;
  }

  /**
   * 레지스트리 공통 가드를 실행한다 (`default` 예약명/초기화 여부).
   *
   * @param name - 조회 이름
   * @param method - 오류 메시지용 메서드명
   * @returns 없음
   * @throws {Error} 초기화 전이거나 `name === 'default'`일 때
   */
  private _assertReadyName(name: string, method: string): void {
    if (!this._ready) throw new Error("color map is not ready");
    if (normalizeReservedLookupName(name) === "default") {
      throw new Error(`ColorRegistryEngine.${method}: 'default' is a reserved name and cannot be used as a color name`);
    }
  }

  /**
   * 이름에 해당하는 스와치 엔트리를 조회한다 (내부용 — 시스템/미등록 처리 포함).
   *
   * @param name - 스와치 이름
   * @returns 정규화 스와치 또는 undefined
   * @throws 없음
   */
  private _snapshotNormalizedSwatch(
    entry: NormalizedColorSwatch,
    densifySparseArrays = false,
  ): NormalizedColorSwatch {
    if (entry.kind === "base") {
      const snap: Record<string, unknown> = {};
      for (const key of Object.keys(entry)) {
        if (FORBIDDEN_SWATCH_KEYS.has(key)) continue;
        const val = (entry as unknown as Record<string, unknown>)[key];
        if (key === "cmyk" || key === "lab") {
          snap[key] = isPlainObjectRecord(val) ? { ...val } : val;
        } else if (key === "bookRef") {
          snap[key] = isPlainObjectRecord(val)
            ? safeDeepClonePlainValue(val, "skip")
            : val;
        } else {
          snap[key] =
            typeof val === "object" && val !== null
              ? safeDeepClonePlainValue(val, "skip")
              : val;
        }
      }
      return snap as unknown as NormalizedColorSwatch;
    }
    if (entry.kind === "tint") {
      return {
        kind: "tint",
        parentName: entry.parentName,
        tint: entry.tint,
        ...(typeof entry.description === "string" ? { description: entry.description } : {}),
      };
    }
    const snap: Record<string, unknown> = {};
    for (const key of Object.keys(entry)) {
      if (FORBIDDEN_SWATCH_KEYS.has(key)) continue;
      const val = (entry as unknown as Record<string, unknown>)[key];
      if (key === "components") {
        if (Array.isArray(val)) {
          if (densifySparseArrays) {
            const dense = new Array<unknown>(val.length);
            for (let i = 0; i < val.length; i += 1) {
              const comp = i in val ? val[i] : undefined;
              dense[i] = isPlainObjectRecord(comp) ? { ...comp } : comp;
            }
            snap[key] = dense;
          } else {
            snap[key] = val.map((comp) => (isPlainObjectRecord(comp) ? { ...comp } : comp));
          }
        } else {
          snap[key] = val;
        }
      } else {
        snap[key] =
          typeof val === "object" && val !== null
            ? safeDeepClonePlainValue(val, "skip")
            : val;
      }
    }
    return snap as unknown as NormalizedColorSwatch;
  }

  /**
   * WU-P58-04 (A-01): 시스템 4종(`[None]`, `[Paper]`, `[Black]`, `[Registration]`)에 한해
   * 앞뒤 공백이 포함된 비정규 참조(`" [None] "`, `" [Paper] "`)를 정규 시스템 이름으로 통일한다.
   * 커스텀 스와치 키는 정확 일치 계약을 유지한다.
   */
  private _canonicalizeLookupName(name: string): string {
    return normalizeReservedLookupName(name);
  }

  /**
   * Tint 부모 체인을 따라 내려가 최종 `kind === "base"` 스와치의 키를 반환한다.
   *
   * @param name - 조회 이름 (Tint/Mixed Ink/Base 가능)
   * @returns 최종 Base 스와치 키, Base에 도달하지 못하면 `undefined`
   * @throws 없음
   * @example
   * ```ts
   * // TintOfBeta -> Beta(base) 일 때 "Beta" 반환
   * resolver.getPrintColorSpec("TintOfBeta", { inkManager, applyInkManagerOverrides: true });
   * ```
   */
  private _resolveUltimateBaseSwatchKey(name: string): string | undefined {
    const walked = this._walkTintChain(name);
    return walked.status === "base" ? walked.key : undefined;
  }

  /**
   * Tint 체인 단일 순회기 (SSOT).
   *
   * 모든 hop에서 `visited` 검사 → `visited.size >= MAX_RECURSION_DEPTH`(정확히 128스텝)
   * → 추가 순서로 순환·깊이 제한을 통일하고, `_canonicalizeLookupName`을 부모명을 포함한
   * 매 hop에 적용하며, `effectiveTint = (effectiveTint * clampTintPercent(entry.tint)) / 100`으로
   * 누적한다. `get()`/`getCSSColor()`/`getPrintColorSpec()`이 동일한 깊이 제한으로 일관 응답한다.
   *
   * @param startName - 순회 시작 이름
   * @param initialTint - 초기 누적 Tint (기본 100)
   * @returns 최종 상태(`base`/`mixed-ink`/`none`/`paper`/`missing`/`cycle`/`depth-limit`), 키, 엔트리, 유효 Tint
   * @throws 없음
   */
  private _walkTintChain(
    startName: string,
    initialTint = 100,
  ): {
    status: "base" | "mixed-ink" | "none" | "paper" | "missing" | "cycle" | "depth-limit";
    key: string;
    entry?: NormalizedColorSwatch;
    effectiveTint: number;
  } {
    let currentName = this._canonicalizeLookupName(startName);
    let effectiveTint = initialTint;
    const visited = new Set<string>();
    while (true) {
      const key = this._canonicalizeLookupName(currentName);
      if (visited.has(key)) {
        return { status: "cycle", key, effectiveTint };
      }
      if (visited.size >= MAX_RECURSION_DEPTH) {
        return { status: "depth-limit", key, effectiveTint };
      }
      visited.add(key);
      if (key === SYSTEM_SWATCH_NONE) {
        return { status: "none", key, effectiveTint };
      }
      if (key === SYSTEM_SWATCH_PAPER) {
        return { status: "paper", key, effectiveTint };
      }
      const entry = this._resolveEntry(key);
      if (!entry) {
        return { status: "missing", key, effectiveTint };
      }
      if (entry.kind === "base") {
        if (entry.systemRole === "none") {
          return { status: "none", key, entry, effectiveTint };
        }
        if (entry.systemRole === "paper") {
          return { status: "paper", key, entry, effectiveTint };
        }
        return { status: "base", key, entry, effectiveTint };
      }
      if (entry.kind === "tint") {
        effectiveTint = (effectiveTint * clampTintPercent(entry.tint)) / 100;
        if (typeof entry.parentName !== "string") {
          return { status: "missing", key, entry, effectiveTint };
        }
        currentName = entry.parentName;
        continue;
      }
      return { status: "mixed-ink", key, entry, effectiveTint };
    }
  }

  private _resolveEntry(name: string): NormalizedColorSwatch | undefined {
    const key = this._canonicalizeLookupName(name);
    if (isForbiddenSwatchKey(key)) {
      return undefined;
    }
    if (SYSTEM_SWATCH_NAMES.has(key)) {
      const cached = this._normalizedCache.get(key);
      if (cached !== undefined) return cached;
      const defaults = createDefaultSystemSwatches();
      const fallback = defaults[key];
      if (fallback !== undefined) {
        this._normalizedCache.set(key, fallback);
        return fallback;
      }
    }
    if (Object.prototype.hasOwnProperty.call(this._colorSet, key)) {
      const raw = this._colorSet[key];
      if (raw !== undefined) {
        const cached = this._normalizedCache.get(key);
        if (cached !== undefined) return cached;
        let snapshot: BaseColorSwatch | TintColorSwatch | MixedInkColorSwatch;
        try {
          const normalized = tryNormalizeSwatchEntry(raw);
          if (!normalized) return undefined;
          snapshot = this._snapshotNormalizedSwatch(normalized);
        } catch {
          return undefined;
        }
        this._normalizedCache.set(key, snapshot);
        return snapshot;
      }
    }
    return undefined;
  }

  private _resolveValidSpotColorantName(name: string, swatch: BaseColorSwatch): string | null {
    if (swatch.colorType !== "spot" || swatch.systemRole !== undefined) return null;
    if (name !== name.trim()) return null;
    return normalizeSpotColorantName(resolveEffectiveSpotName(swatch.spotName, name));
  }

  /**
   * Base 스와치의 Tint 미적용 대표 RGB를 반환한다.
   *
   * @param name - 스와치 이름
   * @param swatch - Base 스와치
   * @returns 대표 RGB
   * @throws 없음
   */
  private _resolveBaseRgb(name: string, swatch: BaseColorSwatch): { r: number; g: number; b: number } {
    if (swatch.systemRole === "registration" || name === SYSTEM_SWATCH_REGISTRATION) {
      return { r: 0, g: 0, b: 0 };
    }
    if (swatch.systemRole === "paper" || swatch.systemRole === "none" || name === SYSTEM_SWATCH_PAPER) {
      return { r: 255, g: 255, b: 255 };
    }
    if (swatch.colorModel === "lab" && hasValidLab(swatch.lab)) {
      const isValidSpot = this._resolveValidSpotColorantName(name, swatch) !== null;
      const isProcessLabWithoutCmyk =
        swatch.colorType === "process" && !hasValidCmyk(swatch.cmyk);
      if (!isValidSpot && !isProcessLabWithoutCmyk) {
        return hasValidCmyk(swatch.cmyk)
          ? cmykToRgb(swatch.cmyk)
          : cmykToRgb(this._defaultColor);
      }
      const rgb = labD50ToSrgb({ l: swatch.lab.l, a: swatch.lab.a, b: swatch.lab.b });
      return { r: rgb.r, g: rgb.g, b: rgb.b };
    }
    return hasValidCmyk(swatch.cmyk) ? cmykToRgb(swatch.cmyk) : cmykToRgb(this._defaultColor);
  }

  /**
   * 색상 이름으로 CMYKColor를 반환한다 (레거시·Base·Tint·MixedInk 모두 유효 CMYK).
   *
   * Lab 전용 별색(`colorModel === 'lab'`이고 `cmyk` 캐시 미지정)은 SC-D4(ICC 없는
   * 간이 Lab→CMYK 폴백 금지) 원칙에 따라 `defaultColor`(K100)를 반환한다. 화면 렌더링은
   * `getCSSColor()`, 인쇄 출력은 `getPrintColorSpec()`을 사용해야 한다.
   *
   * @param name - 스와치 이름
   * @returns CMYKColor (0–255)
   * @throws {Error} 초기화 전이거나 `name === 'default'`일 때
   */
  get(name: string): CMYKColor {
    this._assertReadyName(name, "get");
    const key = this._canonicalizeLookupName(name);
    if (key === SYSTEM_SWATCH_NONE || key === SYSTEM_SWATCH_PAPER) {
      return { c: 0, m: 0, y: 0, k: 0 };
    }
    return this._resolveCmyk(key, 100);
  }

  /**
   * 이름의 CMYK를 누적 Tint와 함께 재귀 해석한다.
   *
   * @param name - 스와치 이름
   * @param scaleTint - 상위 Tint에서 누적된 0–100 스케일
   * @param visited - 순환 방어용 방문 집합
   * @returns 스케일링된 CMYK (0–255 정수)
   * @throws 없음
   */
  private _collectMergedMixedInkComponents(
    entry: MixedInkColorSwatch,
    scaleTint: number,
  ): Array<
    | { type: "process"; name: string; tint: number }
    | { type: "spot"; base: BaseColorSwatch; baseName: string; tint: number }
  > {
    const factor = normalizeTint(scaleTint) / 100;
    const ordered: Array<
      | { type: "process"; name: string; tint: number }
      | { type: "spot"; base: BaseColorSwatch; baseName: string; tint: number }
    > = [];
    const indexByKey = new Map<string, number>();

    if (!this._hasValidMixedInkStructure(entry.components)) {
      return ordered;
    }
    for (const comp of entry.components) {
      if (!isPlainObjectRecord(comp)) continue;
      const compTint = normalizeTint(comp.tint) * factor;
      if (comp.type === "process") {
        if (!Object.prototype.hasOwnProperty.call(PROCESS_COLORANT_CMYK, comp.name)) continue;
        const key = `process:${comp.name}`;
        const idx = indexByKey.get(key);
        if (idx !== undefined) {
          ordered[idx]!.tint = combineSubtractiveTintPercent(ordered[idx]!.tint, compTint);
        } else {
          indexByKey.set(key, ordered.length);
          ordered.push({ type: "process", name: comp.name, tint: compTint });
        }
        continue;
      }
      if (comp.type !== "spot" || typeof comp.name !== "string") {
        continue;
      }
      if (comp.name === SYSTEM_SWATCH_NONE || comp.name === SYSTEM_SWATCH_PAPER) {
        continue;
      }
      const resolved = this._resolveSpotBaseAndTint(comp.name);
      if (!resolved) continue;
      const normalizedSpotName = normalizeSpotColorantName(
        resolveEffectiveSpotName(resolved.base.spotName, resolved.baseName),
      );
      if (normalizedSpotName === null) continue;
      const key = `spot:${normalizeSpotPlateKey(normalizedSpotName)}`;
      const addedTint = compTint * resolved.tintFactor;
      const idx = indexByKey.get(key);
      if (idx !== undefined) {
        const existing = ordered[idx]!;
        const prevTint = clampTintPercent(existing.tint);
        const incomingTint = clampTintPercent(addedTint);
        existing.tint = combineSubtractiveTintPercent(prevTint, incomingTint);
        if (
          existing.type === "spot" &&
          shouldReplaceMixedPlateMetadata(
            prevTint,
            incomingTint,
            normalizeSpotPlateKey(existing.baseName) === normalizeSpotPlateKey(normalizedSpotName),
            normalizeSpotPlateKey(resolved.baseName) === normalizeSpotPlateKey(normalizedSpotName),
          )
        ) {
          existing.base = resolved.base;
          existing.baseName = resolved.baseName;
        }
      } else {
        indexByKey.set(key, ordered.length);
        ordered.push({
          type: "spot",
          base: resolved.base,
          baseName: resolved.baseName,
          tint: addedTint,
        });
      }
    }
    if (ordered.length > MAX_DEVICEN_CHANNELS) {
      return [];
    }
    return ordered;
  }

  private _resolveCmyk(name: string, scaleTint: number): CMYKColor {
    const walked = this._walkTintChain(name, scaleTint);
    switch (walked.status) {
      case "none":
      case "paper":
        return { c: 0, m: 0, y: 0, k: 0 };
      case "missing":
      case "cycle":
      case "depth-limit":
        return scaleCmykRounded(this._defaultColor, normalizeTint(walked.effectiveTint));
      case "base": {
        const entry = walked.entry as BaseColorSwatch;
        if (entry.systemRole === "registration") {
          return scaleCmykRounded(this._defaultColor, normalizeTint(walked.effectiveTint));
        }
        const source = hasValidCmyk(entry.cmyk) ? entry.cmyk : this._defaultColor;
        return scaleCmykRounded(source, normalizeTint(walked.effectiveTint));
      }
      case "mixed-ink": {
        const entry = walked.entry as MixedInkColorSwatch;
        const ordered = this._collectMergedMixedInkComponents(entry, walked.effectiveTint);
        let result: CMYKColor = { c: 0, m: 0, y: 0, k: 0 };
        for (const item of ordered) {
          if (item.type === "process") {
            const primary = PROCESS_COLORANT_CMYK[item.name];
            if (primary) {
              result = combineCmykSubtractive(result, scaleCmykRounded(primary, item.tint));
            }
          } else {
            const source = hasValidCmyk(item.base.cmyk) ? item.base.cmyk : this._defaultColor;
            result = combineCmykSubtractive(result, scaleCmykRounded(source, item.tint));
          }
        }
        return result;
      }
    }
  }

  private _resolvesToNone(name: string): boolean {
    const walked = this._walkTintChain(name, 100);
    if (walked.status === "none") return true;
    if (walked.status === "mixed-ink") {
      return (
        this._collectMergedMixedInkComponents(walked.entry as MixedInkColorSwatch, 100).length === 0
      );
    }
    return false;
  }

  /**
   * 색상 이름으로 CSS 색상 문자열을 반환한다 (Tint는 불투명 망점 보간).
   *
   * @param name - 스와치 이름
   * @param tint - 로컬 Tint 농도 (0–100, 기본 100)
   * @returns `#RRGGBB` hex 또는 `[None]`의 `'transparent'`
   * @throws {Error} 초기화 전이거나 `name === 'default'`일 때
   */
  getCSSColor(name: string, tint?: number): string {
    this._assertReadyName(name, "getCSSColor");
    const key = this._canonicalizeLookupName(name);
    if (key === SYSTEM_SWATCH_PAPER) return "#FFFFFF";
    if (this._resolvesToNone(key)) return "transparent";

    return rgbToHex(this._resolveRgb(key, normalizeTint(tint)));
  }

  /**
   * 그레이스케일 컬러라이즈용 별색 화면 RGB를 단일 단계로 해석한다.
   *
   * - none/paper/missing/cycle/depth-limit은 `undefined`를 반환한다.
   * - base는 미적용 대표 RGB + 합성 틴트 `(chainTint * localTint) / 100`을 반환해
   *   8비트 2회 양자화 오차를 제거한다.
   * - mixed-ink는 `_resolveRgb(mixedKey, chainTint)` 결과 + `clampTintPercent(localTint)`을 반환한다.
   *
   * @param name - 스와치 이름
   * @param tint - 로컬 컬러라이즈 Tint (0–100, 기본 100)
   * @returns `{ rgb, effectiveTint }` 또는 해석 불가 시 `undefined`
   * @throws 없음
   * @example
   * ```ts
   * resolver.resolveColorizeSpotRgb("BrandRed", 40);
   * // { rgb: { r, g, b }, effectiveTint: 40 }
   * ```
   */
  resolveColorizeSpotRgb(
    name: string,
    tint?: number,
  ): { rgb: { r: number; g: number; b: number }; effectiveTint: number } | undefined {
    if (!this._ready) return undefined;
    const localTint = clampTintPercent(tint);
    const walked = this._walkTintChain(name, 100);
    switch (walked.status) {
      case "none":
      case "paper":
      case "missing":
      case "cycle":
      case "depth-limit":
        return undefined;
      case "base": {
        const chainTint = walked.effectiveTint;
        const rgb = this._resolveBaseRgb(walked.key, walked.entry as BaseColorSwatch);
        return { rgb, effectiveTint: (chainTint * localTint) / 100 };
      }
      case "mixed-ink": {
        const comps = (walked.entry as { components?: unknown }).components;
        if (!Array.isArray(comps) || comps.length === 0) {
          return undefined;
        }
        const chainTint = walked.effectiveTint;
        const spec = this.getPrintColorSpec(walked.key, { tint: chainTint });
        if (spec === undefined || spec.kind === "none" || spec.kind === "paper") return undefined;
        if (spec.kind === "devicen" && (!Array.isArray(spec.colorants) || spec.colorants.length === 0)) {
          return undefined;
        }
        const rgb = this._resolveRgb(walked.key, chainTint);
        return { rgb, effectiveTint: localTint };
      }
    }
  }

  /**
   * 이름의 화면 RGB를 누적 Tint와 함께 해석한다.
   *
   * @param name - 스와치 이름
   * @param localTint - 누적된 로컬 Tint (0–100)
   * @returns 대표 RGB
   * @throws 없음
   */
  private _resolveRgb(
    name: string,
    localTint: number,
  ): { r: number; g: number; b: number } {
    const walked = this._walkTintChain(name, localTint);
    switch (walked.status) {
      case "none":
      case "paper":
        return { r: 255, g: 255, b: 255 };
      case "missing":
      case "cycle":
      case "depth-limit":
        return applyTintToRgb(cmykToRgb(this._defaultColor), walked.effectiveTint);
      case "base": {
        const entry = walked.entry as BaseColorSwatch;
        return applyTintToRgb(this._resolveBaseRgb(walked.key, entry), walked.effectiveTint);
      }
      case "mixed-ink": {
        const entry = walked.entry as MixedInkColorSwatch;
        const ordered = this._collectMergedMixedInkComponents(entry, walked.effectiveTint);
        const inks: Array<{ rgb: { r: number; g: number; b: number }; tintPct: number }> = [];
        for (const item of ordered) {
          if (item.type === "process") {
            const primary = PROCESS_COLORANT_RGB[item.name];
            if (primary !== undefined) {
              inks.push({ rgb: primary, tintPct: item.tint });
            }
          } else {
            inks.push({
              rgb: this._resolveBaseRgb(item.baseName, item.base),
              tintPct: item.tint,
            });
          }
        }
        return blendSubtractiveInksToRgb(inks);
      }
    }
  }

  /**
   * 색상 이름을 출력용 `PrintColorSpec`으로 해석한다.
   *
   * @param name - 스와치 이름
   * @param options - Tint/Overprint/텍스트·선 여부/Ink Manager 옵션
   * @returns PrintColorSpec
   * @throws {Error} 초기화 전이거나 `name === 'default'`일 때
   */
  getPrintColorSpec(name: string, options: PrintColorSpecOptions = {}): PrintColorSpec {
    this._assertReadyName(name, "getPrintColorSpec");
    try {
      const spec = this._resolvePrintSpec(name, options);
      if (options.applyInkManagerOverrides === true && options.inkManager) {
        return this._applyInkManagerOverridesToSpec(
          spec,
          options,
          this._resolveUltimateBaseSwatchKey(name) ?? this._canonicalizeLookupName(name),
        );
      }
      return spec;
    } finally {
      this._deviceNSourceKeyByColorant = undefined;
    }
  }

  private _applyInkManagerOverridesToSpec(
    spec: PrintColorSpec,
    options: PrintColorSpecOptions,
    sourceSwatchKey?: string,
  ): PrintColorSpec {
    const inkManager = options.inkManager;
    if (!inkManager || (spec.kind !== "spot" && spec.kind !== "devicen")) return spec;
    const rawInks = isPlainObjectRecord(inkManager.inks) ? inkManager.inks : undefined;
    const overrideByPlate = new Map<string, {
      convertToProcess?: boolean;
      aliasTo?: string;
      solidity?: number;
      inkType?: NonNullable<BaseColorSwatch["inkType"]>;
      key: string;
    }>();
    if (rawInks) {
      for (const [key, rawVal] of safeObjectEntries(rawInks)) {
        if (!isValidInkManagerKey(key) || !isPlainObjectRecord(rawVal)) {
          continue;
        }
        const plateKey = normalizeSpotPlateKey(key);
        const prev = overrideByPlate.get(plateKey);
        if (prev !== undefined) {
          // NFC 우선, 동률 시 UTF-16 코드포인트 오름차순으로 결정론적 유지 (SSOT)
          if (compareSpotPlateKeys(key, prev.key) >= 0) continue;
        }
        const entry: {
          convertToProcess?: boolean;
          aliasTo?: string;
          solidity?: number;
          inkType?: NonNullable<BaseColorSwatch["inkType"]>;
          key: string;
        } = { key };
        if (typeof rawVal.convertToProcess === "boolean") entry.convertToProcess = rawVal.convertToProcess;
        if (
          typeof rawVal.aliasTo === "string" &&
          rawVal.aliasTo.length > 0 &&
          isValidInkAliasTargetName(rawVal.aliasTo)
        ) {
          entry.aliasTo = rawVal.aliasTo;
        }
        const normalizedSolidity = normalizeOptionalSolidity(rawVal.solidity);
        if (normalizedSolidity !== undefined) {
          entry.solidity = normalizedSolidity;
        }
        if (isValidInkType(rawVal.inkType)) {
          entry.inkType = rawVal.inkType;
        }
        overrideByPlate.set(plateKey, entry);
      }
    }
    const swatchPlateToSpotPlate = new Map<string, { spotName: string; spotPlateKey: string }>();
    {
      const swatchKeys = safeObjectKeys(this._colorSet)
        .filter((key) => !isForbiddenSwatchKey(key) && !SYSTEM_SWATCH_NAMES.has(key))
        .sort(compareSpotPlateKeys);
      for (const key of swatchKeys) {
        const entry = this._resolveEntry(key);
        if (!entry || !isNormalizedCustomSpotBase(entry, key)) continue;
        const effectiveSpotName = resolveEffectiveSpotName(entry.spotName, key);
        if (effectiveSpotName === undefined) continue;
        const normalizedSpotName = normalizeSpotColorantName(effectiveSpotName);
        if (normalizedSpotName === null) continue;
        const keyPlateKey = normalizeSpotPlateKey(key);
        const spotPlateKey = normalizeSpotPlateKey(normalizedSpotName);
        if (keyPlateKey === spotPlateKey) continue;
        if (!swatchPlateToSpotPlate.has(keyPlateKey)) {
          swatchPlateToSpotPlate.set(keyPlateKey, {
            spotName: normalizedSpotName,
            spotPlateKey,
          });
        }
      }
    }
    breakPlateAliasCycles(
      overrideByPlate,
      undefined,
      (plateKey) => swatchPlateToSpotPlate.get(plateKey)?.spotPlateKey ?? plateKey,
    );

    const forceAllSpotsToProcess = inkManager.allSpotsToProcess === true;
    const resolveSpotAction = (spotName: string, swatchKey?: string): {
      canonicalSpotName: string;
      convertToProcess: boolean;
      aliased: boolean;
      targetProcessPlate?: "Cyan" | "Magenta" | "Yellow" | "Black";
      solidityOverride?: number;
      inkTypeOverride?: NonNullable<BaseColorSwatch["inkType"]>;
    } => {
      let current = spotName;
      let convertToProcess = forceAllSpotsToProcess;
      let aliased = false;
      let solidityOverride: number | undefined;
      let inkTypeOverride: NonNullable<BaseColorSwatch["inkType"]> | undefined;
      // WU-P58-07 (A-07): 순환은 visited Set으로 O(N) 확정 차단하고,
      // 비순환 체인은 overrideByPlate.size + 1 상한으로 임의 길이(17+ hop 포함)까지 절단 없이 추적한다.
      const visited = new Set<string>([normalizeSpotPlateKey(current)]);
      if (swatchKey !== undefined) {
        visited.add(normalizeSpotPlateKey(swatchKey));
      }
      const maxHops = overrideByPlate.size + 1;
      for (let hop = 0; hop < maxHops; hop += 1) {
        const currentPlateKey = normalizeSpotPlateKey(current);
        visited.add(currentPlateKey);
        let ov = overrideByPlate.get(currentPlateKey);
        if (hop === 0 && swatchKey !== undefined) {
          const swatchPlateKey = normalizeSpotPlateKey(swatchKey);
          visited.add(swatchPlateKey);
          if (swatchPlateKey !== currentPlateKey) {
            const swatchOv = overrideByPlate.get(swatchPlateKey);
            if (swatchOv !== undefined) {
              if (ov === undefined) {
                ov = swatchOv;
              } else {
                // P1A-07: plate override를 필드별 우선으로 비충돌 swatch override를 병합한다.
                ov = {
                  key: ov.key,
                  ...(ov.convertToProcess !== undefined
                    ? { convertToProcess: ov.convertToProcess }
                    : swatchOv.convertToProcess !== undefined
                      ? { convertToProcess: swatchOv.convertToProcess }
                      : {}),
                  ...(ov.aliasTo !== undefined
                    ? { aliasTo: ov.aliasTo }
                    : swatchOv.aliasTo !== undefined
                      ? { aliasTo: swatchOv.aliasTo }
                      : {}),
                  ...(ov.solidity !== undefined
                    ? { solidity: ov.solidity }
                    : swatchOv.solidity !== undefined
                      ? { solidity: swatchOv.solidity }
                      : {}),
                  ...(ov.inkType !== undefined
                    ? { inkType: ov.inkType }
                    : swatchOv.inkType !== undefined
                      ? { inkType: swatchOv.inkType }
                      : {}),
                };
              }
            }
          }
        }
        if (ov === undefined) {
          const mapped = swatchPlateToSpotPlate.get(currentPlateKey);
          if (mapped !== undefined) {
            visited.add(mapped.spotPlateKey);
            ov = overrideByPlate.get(mapped.spotPlateKey);
            current = mapped.spotName;
          }
        }
        if (!ov) break;
        if (!forceAllSpotsToProcess && typeof ov.convertToProcess === "boolean") {
          convertToProcess = ov.convertToProcess;
        }
        // 별칭 체인에서는 물리 정본 색판(마지막 도달 잉크)의 solidity/inkType을 우선 적용한다.
        // 정본 색판에 override가 없으면 직전 조상 잉크의 override가 유지된다.
        if (ov.solidity !== undefined) {
          solidityOverride = ov.solidity;
        }
        if (ov.inkType !== undefined) {
          inkTypeOverride = ov.inkType;
        }
        const aliasTo = ov.aliasTo;
        if (typeof aliasTo !== "string" || aliasTo === "") break;
        if (PDF_PROCESS_COLORANT_NAMES.has(aliasTo)) {
          return {
            canonicalSpotName: aliasTo,
            convertToProcess: true,
            aliased: true,
            targetProcessPlate: aliasTo as "Cyan" | "Magenta" | "Yellow" | "Black",
            ...(solidityOverride !== undefined ? { solidityOverride } : {}),
            ...(inkTypeOverride !== undefined ? { inkTypeOverride } : {}),
          };
        }
        if (normalizeSpotColorantName(aliasTo) === null) break;
        // P2A-01: aliasTo가 문서 내 정의된 비-스팟(process/tint/mixed-ink/시스템) 스와치로
        // 해석되면 alias를 차단해 유령 별색 판 방출을 막는다.
        {
          const exactEntry = this._resolveEntry(aliasTo);
          if (exactEntry !== undefined) {
            if (!isCustomSpotBaseSwatch(exactEntry, aliasTo)) break;
          } else {
            const targetPlate = normalizeSpotPlateKey(aliasTo);
            let blocked = false;
            for (const key of safeObjectKeys(this._colorSet)) {
              if (isForbiddenSwatchKey(key) || normalizeSpotPlateKey(key) !== targetPlate) continue;
              const entry = this._resolveEntry(key);
              if (entry !== undefined && !isCustomSpotBaseSwatch(entry, key)) {
                blocked = true;
                break;
              }
            }
            if (blocked) break;
          }
        }
        const nextPlate = normalizeSpotPlateKey(aliasTo);
        const nextMapped = swatchPlateToSpotPlate.get(nextPlate);
        if (
          visited.has(nextPlate) ||
          (nextMapped !== undefined && visited.has(nextMapped.spotPlateKey))
        ) {
          break;
        }
        visited.add(nextPlate);
        if (nextMapped !== undefined) {
          visited.add(nextMapped.spotPlateKey);
        }
        aliased = true;
        const nextOv =
          overrideByPlate.get(nextPlate) ??
          (nextMapped !== undefined ? overrideByPlate.get(nextMapped.spotPlateKey) : undefined);
        current = nextOv !== undefined
          ? nextOv.key
          : nextMapped !== undefined
            ? nextMapped.spotName
            : aliasTo;
      }
      const finalMapped = swatchPlateToSpotPlate.get(normalizeSpotPlateKey(current));
      if (finalMapped !== undefined) {
        current = finalMapped.spotName;
      }
      return {
        canonicalSpotName: current,
        convertToProcess,
        aliased,
        ...(solidityOverride !== undefined ? { solidityOverride } : {}),
        ...(inkTypeOverride !== undefined ? { inkTypeOverride } : {}),
      };
    };

    // P1A-01: 컴포넌트가 병합되기 전 원본 스와치 키(sourceSwatchKey) 목록을 기준으로
    // 오버라이드를 찾는다. 같은 물리 spotName을 공유하는 canonical/alias 키가 함께
    // 병합된 경우 canonical 키에 오버라이드가 없고 alias 키에만 있어도 정확히 매핑한다.
    const resolveActionForSourceKeys = (
      spotName: string,
      sourceKeys: readonly string[],
    ): ReturnType<typeof resolveSpotAction> => {
      for (const sourceKey of sourceKeys) {
        const plateKey = normalizeSpotPlateKey(sourceKey);
        const mapped = swatchPlateToSpotPlate.get(plateKey);
        const hasOverride =
          overrideByPlate.has(plateKey) ||
          (mapped !== undefined && overrideByPlate.has(mapped.spotPlateKey));
        if (hasOverride) {
          return resolveSpotAction(spotName, sourceKey);
        }
      }
      return resolveSpotAction(spotName, sourceKeys[0]);
    };

    const alternateToProcessPercents = (
      alt: SpotAlternateSpec | undefined,
      tintPct: number,
    ): [number, number, number, number] => {
      const factor = clampTintPercent(tintPct) / 100;
      const cmykSource =
        alt?.model === "cmyk"
          ? alt.cmyk
          : alt?.model === "lab" && hasValidCmyk(alt.fallbackCmyk)
            ? alt.fallbackCmyk
            : undefined;
      if (cmykSource !== undefined) {
        return [
          (Math.max(0, Math.min(255, cmykSource.c)) / 255) * factor * 100,
          (Math.max(0, Math.min(255, cmykSource.m)) / 255) * factor * 100,
          (Math.max(0, Math.min(255, cmykSource.y)) / 255) * factor * 100,
          (Math.max(0, Math.min(255, cmykSource.k)) / 255) * factor * 100,
        ];
      }
      // WU-P58-07 (A-06): alternate 자체가 없는 손상/미정의 별색은 K100으로 임의 폴백하지 않고 0(무잉크) 반환.
      // alt.model === "lab"이면서 fallbackCmyk가 없는 경우는 applyInkManagerOverrides: true opt-in 전용 근사 경로이며,
      // 정본 ICC 변환은 packages/pdf-renderer의 resolve-ink-plan이 담당한다(SC-D4).
      if (alt?.model !== "lab") {
        return [0, 0, 0, 0];
      }
      const srgb = labD50ToSrgb(alt.lab);
      const rgb = { r: srgb.r, g: srgb.g, b: srgb.b };
      const r = rgb.r / 255;
      const g = rgb.g / 255;
      const b = rgb.b / 255;
      const k = 1 - Math.max(r, g, b);
      if (k >= 1) return [0, 0, 0, factor * 100];
      const inv = 1 - k;
      return [
        ((1 - r - k) / inv) * factor * 100,
        ((1 - g - k) / inv) * factor * 100,
        ((1 - b - k) / inv) * factor * 100,
        k * factor * 100,
      ];
    };

    const alternateToCmykBytes = (alt: SpotAlternateSpec | undefined, tintPct: number): CMYKColor => {
      const [c, m, y, k] = alternateToProcessPercents(alt, tintPct);
      return {
        c: Math.max(0, Math.min(255, (c / 100) * 255)),
        m: Math.max(0, Math.min(255, (m / 100) * 255)),
        y: Math.max(0, Math.min(255, (y / 100) * 255)),
        k: Math.max(0, Math.min(255, (k / 100) * 255)),
      };
    };

    const fullPlateCmyk = (plate: "Cyan" | "Magenta" | "Yellow" | "Black"): CMYKColor => ({
      c: plate === "Cyan" ? 255 : 0,
      m: plate === "Magenta" ? 255 : 0,
      y: plate === "Yellow" ? 255 : 0,
      k: plate === "Black" ? 255 : 0,
    });

    const findCanonicalSpotSwatchEntry = (
      canonicalSpotName: string,
    ): { key: string; entry: BaseColorSwatch } | undefined => {
      const targetPlate = normalizeSpotPlateKey(canonicalSpotName);
      const candidates = safeObjectKeys(this._colorSet).sort(compareSpotPlateKeys);
      for (const key of candidates) {
        if (isForbiddenSwatchKey(key)) continue;
        const entry = this._resolveEntry(key);
        if (!isCustomSpotBaseSwatch(entry, key)) continue;
        const effectiveName = resolveEffectiveSpotName(entry.spotName, key);
        if (effectiveName !== undefined && normalizeSpotPlateKey(effectiveName) === targetPlate) {
          return { key, entry };
        }
      }
      return undefined;
    };

    const findCanonicalSpotSwatch = (canonicalSpotName: string): BaseColorSwatch | undefined =>
      findCanonicalSpotSwatchEntry(canonicalSpotName)?.entry;

    const resolveSpotSwatchKey = (
      spotName: string,
      sourceSwatchKey?: string,
    ): string | undefined => {
      if (sourceSwatchKey !== undefined) {
        const sourceEntry = this._resolveEntry(sourceSwatchKey);
        if (isCustomSpotBaseSwatch(sourceEntry, sourceSwatchKey)) {
          return sourceSwatchKey;
        }
      }
      return findCanonicalSpotSwatchEntry(spotName)?.key;
    };

    const resolveCanonicalSpotAlternate = (
      canonicalSpotName: string,
      sourceSpotName: string,
      fallbackAlternate: SpotAlternateSpec | undefined,
    ): SpotAlternateSpec | undefined => {
      const targetPlate = normalizeSpotPlateKey(canonicalSpotName);
      if (targetPlate === normalizeSpotPlateKey(sourceSpotName)) {
        return fallbackAlternate;
      }
      const canonicalSwatch = findCanonicalSpotSwatch(canonicalSpotName);
      return canonicalSwatch !== undefined ? buildAlternateSpec(canonicalSwatch) : fallbackAlternate;
    };

    const hasCanonicalColorantInMix = (plateKey: string): boolean =>
      spec.kind === "devicen" &&
      spec.colorants.some(
        (candidate) =>
          candidate.type === "spot" &&
          normalizeSpotPlateKey(candidate.name) === plateKey,
      );

    const applyInkOverrideToSpotMetadata = (
      action: ReturnType<typeof resolveSpotAction>,
      sourceName: string,
      sourceAlternate: SpotAlternateSpec | undefined,
      sourceSolidity: number | undefined,
      sourceInkType: NonNullable<BaseColorSwatch["inkType"]> | undefined,
      canonicalSolidityGuarded: boolean,
    ): {
      canonicalSwatch: BaseColorSwatch | undefined;
      nextAlternate: SpotAlternateSpec | undefined;
      nextSolidity: number | undefined;
      nextInkType: NonNullable<BaseColorSwatch["inkType"]> | undefined;
    } => {
      let canonicalSwatch: BaseColorSwatch | undefined;
      let nextAlternate: SpotAlternateSpec | undefined = sourceAlternate;
      let nextSolidity = action.solidityOverride ?? normalizeOptionalSolidity(sourceSolidity);
      if (action.aliased) {
        canonicalSwatch = findCanonicalSpotSwatch(action.canonicalSpotName);
        if (canonicalSwatch !== undefined) {
          nextAlternate = buildAlternateSpec(canonicalSwatch);
          const applyCanonicalSolidity =
            !canonicalSolidityGuarded ||
            !hasCanonicalColorantInMix(normalizeSpotPlateKey(action.canonicalSpotName));
          if (applyCanonicalSolidity) {
            nextSolidity =
              action.solidityOverride ?? normalizeOptionalSolidity(canonicalSwatch.solidity);
          }
        } else {
          nextAlternate = resolveCanonicalSpotAlternate(
            action.canonicalSpotName,
            sourceName,
            sourceAlternate,
          );
        }
      }
      const canonicalInkType =
        action.aliased && canonicalSwatch !== undefined && isValidInkType(canonicalSwatch.inkType)
          ? canonicalSwatch.inkType
          : undefined;
      const nextInkType =
        action.inkTypeOverride ??
        (action.aliased && canonicalSwatch !== undefined ? canonicalInkType : sourceInkType);
      return { canonicalSwatch, nextAlternate, nextSolidity, nextInkType };
    };

    if (spec.kind === "spot") {
      const action = resolveSpotAction(
        spec.spotName,
        resolveSpotSwatchKey(spec.spotName, sourceSwatchKey),
      );
      if (action.targetProcessPlate !== undefined) {
        const effectiveTint = clampTintPercent(spec.tint);
        const plateCmyk = fullPlateCmyk(action.targetProcessPlate);
        // 명시적 overprint가 없으면 _resolveProcessSpec SSOT에 위임하여
        // exact 100% Black만 자동 오버프린트하고 소수 정밀도(scaleCmyk)를 보존한다.
        const effectiveOptions: PrintColorSpecOptions =
          options.overprint !== undefined || spec.overprint === undefined
            ? options
            : { ...options, overprint: spec.overprint };
        return this._resolveProcessSpec(
          plateCmyk,
          effectiveTint,
          effectiveOptions,
          action.targetProcessPlate !== "Black",
        );
      }
      if (action.convertToProcess) {
        const resolvedAlt = resolveCanonicalSpotAlternate(
          action.canonicalSpotName,
          spec.spotName,
          spec.alternate,
        );
        const convertedCmyk = alternateToCmykBytes(resolvedAlt, spec.tint);
        // WU-P59-01 (T1-02): 무잉크(CMYK 0,0,0,0 / tint 0 / alternate undefined) 프로세스 변환 시
        // vanishing white overprint를 차단하기 위해 _resolveProcessSpec SSOT에 위임한다.
        // convertedCmyk는 이미 spec.tint가 반영되었으므로 effectiveTint=100, suppressAutoOverprint=true로 호출한다.
        const effectiveOptions: PrintColorSpecOptions =
          options.overprint !== undefined || spec.overprint === undefined
            ? options
            : { ...options, overprint: spec.overprint };
        return this._resolveProcessSpec(convertedCmyk, 100, effectiveOptions, true);
      }
      const { nextAlternate, nextSolidity, nextInkType } = applyInkOverrideToSpotMetadata(
        action,
        spec.spotName,
        spec.alternate,
        spec.solidity,
        spec.inkType,
        false,
      );
      const {
        solidity: _previousSolidity,
        inkType: _previousInkType,
        ...specWithoutSolidity
      } = spec;
      return {
        ...specWithoutSolidity,
        ...(action.aliased && nextAlternate !== undefined ? { alternate: nextAlternate } : {}),
        spotName: action.canonicalSpotName,
        ...(nextSolidity !== undefined ? { solidity: nextSolidity } : {}),
        ...(nextInkType !== undefined ? { inkType: nextInkType } : {}),
      };
    }

    // spec.kind === "devicen"
    const merged: MutableDeviceNColorant[] = [];
    const indexByKey = new Map<string, number>();
    const canonicalKeys = new Set<string>();
    const stateByKey = new Map<string, DeviceNPlateMergeState>();
    const pushColorant = (
      entry: MutableDeviceNColorant,
      isCanonical = false,
      sourceKey?: string,
    ): void => {
      mergeDeviceNColorantEntry(merged, indexByKey, entry, canonicalKeys, isCanonical, sourceKey, stateByKey);
    };
    const pushAlternateAsProcess = (alt: SpotAlternateSpec | undefined, tintPct: number): void => {
      const [c, m, y, k] = alternateToProcessPercents(alt, tintPct);
      const pairs: Array<["Cyan" | "Magenta" | "Yellow" | "Black", number]> = [
        ["Cyan", c],
        ["Magenta", m],
        ["Yellow", y],
        ["Black", k],
      ];
      for (const [name, pct] of pairs) {
        if (pct > 0) pushColorant({ name, type: "process", tint: pct });
      }
    };
    let convertedAnySpot = false;
    for (const col of spec.colorants) {
      if (col.type === "process") {
        pushColorant(col);
        continue;
      }
      const recordedSourceKeys = this._deviceNSourceKeyByColorant?.get(col);
      const sourceKeys = recordedSourceKeys && recordedSourceKeys.length > 0
        ? recordedSourceKeys
        : [findCanonicalSpotSwatchEntry(col.name)?.key ?? col.name];
      const action = resolveActionForSourceKeys(col.name, sourceKeys);
      if (action.targetProcessPlate !== undefined) {
        pushColorant({ name: action.targetProcessPlate, type: "process", tint: col.tint });
      } else if (action.convertToProcess) {
        const resolvedAlt = resolveCanonicalSpotAlternate(
          action.canonicalSpotName,
          col.name,
          col.alternate,
        );
        // P2A-04: 실제로 0이 아닌 잉크를 기여하는 convertToProcess 스팟만 convertedAnySpot을 세팅한다.
        const percents = alternateToProcessPercents(resolvedAlt, col.tint);
        if (percents[0] > 0 || percents[1] > 0 || percents[2] > 0 || percents[3] > 0) {
          convertedAnySpot = true;
        }
        pushAlternateAsProcess(resolvedAlt, col.tint);
      } else {
        const canonicalPlateKey = normalizeSpotPlateKey(action.canonicalSpotName);
        const isCanonical = normalizeSpotPlateKey(col.name) === canonicalPlateKey;
        const { nextAlternate, nextSolidity, nextInkType } = applyInkOverrideToSpotMetadata(
          action,
          col.name,
          col.alternate,
          col.solidity,
          col.inkType,
          true,
        );
        const { solidity: _staleSolidity, inkType: _staleInkType, ...colWithoutMetadata } = col;
        pushColorant(
          {
            ...colWithoutMetadata,
            ...(action.aliased && nextAlternate !== undefined ? { alternate: nextAlternate } : {}),
            name: action.canonicalSpotName,
            ...(nextInkType !== undefined ? { inkType: nextInkType } : {}),
            ...(nextSolidity !== undefined ? { solidity: nextSolidity } : {}),
          },
          isCanonical,
          col.name,
        );
      }
    }
    const foldAllToProcess = (): PrintColorSpec => {
      const proc: [number, number, number, number] = [0, 0, 0, 0];
      const addProc = (idx: 0 | 1 | 2 | 3, pct: number): void => {
        proc[idx] = combineSubtractiveTintPercent(proc[idx], pct);
      };
      for (const col of merged) {
        if (col.type === "process") {
          if (col.name === "Cyan") addProc(0, col.tint);
          else if (col.name === "Magenta") addProc(1, col.tint);
          else if (col.name === "Yellow") addProc(2, col.tint);
          else if (col.name === "Black") addProc(3, col.tint);
        } else {
          const [c, m, y, k] = alternateToProcessPercents(col.alternate, col.tint);
          if (c > 0) addProc(0, c);
          if (m > 0) addProc(1, m);
          if (y > 0) addProc(2, y);
          if (k > 0) addProc(3, k);
        }
      }
      const isExactBlack100 =
        Math.abs(proc[0]) < 1e-6 &&
        Math.abs(proc[1]) < 1e-6 &&
        Math.abs(proc[2]) < 1e-6 &&
        Math.abs(proc[3] - 100) < 1e-6;
      const foldedCmyk: CMYKColor = {
        c: Math.max(0, Math.min(255, (proc[0] / 100) * 255)),
        m: Math.max(0, Math.min(255, (proc[1] / 100) * 255)),
        y: Math.max(0, Math.min(255, (proc[2] / 100) * 255)),
        k: Math.max(0, Math.min(255, (proc[3] / 100) * 255)),
      };
      const effectiveOptions: PrintColorSpecOptions =
        options.overprint !== undefined || spec.overprint === undefined
          ? options
          : { ...options, overprint: spec.overprint };
      return this._resolveProcessSpec(
        foldedCmyk,
        100,
        effectiveOptions,
        convertedAnySpot ? true : !isExactBlack100,
      );
    };

    if (!merged.some((c) => c.type === "spot") || merged.length > MAX_DEVICEN_CHANNELS) {
      return foldAllToProcess();
    }
    const nextSpec: PrintColorSpec = {
      ...spec,
      colorants: merged,
    };
    if (isZeroInkPrintColorSpec(nextSpec) && nextSpec.overprint === true) {
      const { overprint: _op, overprintMode: _opm, ...rest } = nextSpec;
      return rest;
    }
    return nextSpec;
  }

  /**
   * 재귀적으로 PrintColorSpec을 해석한다 (Tint 부모 추적 포함).
   *
   * @param name - 스와치 이름
   * @param options - 해석 옵션
   * @returns PrintColorSpec
   * @throws 없음
   */
  private _resolvePrintSpec(
    name: string,
    options: PrintColorSpecOptions,
  ): PrintColorSpec {
    const walked = this._walkTintChain(name, normalizeTint(options.tint));
    switch (walked.status) {
      case "none":
        return { kind: "none" };
      case "paper":
        return { kind: "paper" };
      case "missing":
      case "cycle":
      case "depth-limit":
        return this._resolveProcessSpec(
          this._defaultColor,
          normalizeTint(walked.effectiveTint),
          options,
          true,
        );
      case "base":
        return this._resolveBasePrintSpec(
          walked.key,
          walked.entry as BaseColorSwatch,
          normalizeTint(walked.effectiveTint),
          options,
        );
      case "mixed-ink":
        return this._resolveMixedInkPrintSpec(
          walked.entry as MixedInkColorSwatch,
          { ...options, tint: walked.effectiveTint },
        );
    }
  }

  /**
   * Base 스와치의 PrintColorSpec을 만든다.
   *
   * @param name - 스와치 이름
   * @param swatch - Base 스와치
   * @param effectiveTint - 0–100 유효 Tint
   * @param options - 해석 옵션
   * @returns PrintColorSpec
   * @throws 없음
   */
  private _resolveBasePrintSpec(
    name: string,
    swatch: BaseColorSwatch,
    effectiveTint: number,
    options: PrintColorSpecOptions,
  ): PrintColorSpec {
    if (swatch.systemRole === "registration" || name === SYSTEM_SWATCH_REGISTRATION) {
      const resolvedOverprintMode =
        options.overprint === true
          ? resolveValidOverprintMode(options.inkManager?.defaultOverprintMode)
          : undefined;
      return {
        kind: "registration",
        tint: effectiveTint,
        ...(options.overprint !== undefined ? { overprint: options.overprint } : {}),
        ...(resolvedOverprintMode !== undefined ? { overprintMode: resolvedOverprintMode } : {}),
      };
    }
    if (swatch.systemRole === "paper" || name === SYSTEM_SWATCH_PAPER) return { kind: "paper" };
    if (swatch.systemRole === "none" || name === SYSTEM_SWATCH_NONE) return { kind: "none" };
    const safeCmyk = hasValidCmyk(swatch.cmyk) ? swatch.cmyk : this._defaultColor;
    if (swatch.systemRole === "black" || name === SYSTEM_SWATCH_BLACK) {
      return this._resolveProcessSpec(safeCmyk, effectiveTint, options);
    }

    if (swatch.colorType === "spot") {
      // P33-T11/P34-T04 교차 패키지 패리티: core `color-swatch-graph`와 동일하게
      // 손상된 lab라도 유효한 cmyk 폴백 페이로드가 있으면 spot 스펙으로 해석한다
      // (G-P75-06 `cross-package-ssot-parity` 152/152 계약).
      if (!hasResolvableBaseSwatchPayload(swatch)) {
        return this._resolveProcessSpec(this._defaultColor, effectiveTint, options, true);
      }
      // isSpot() 계약과 4-API 패리티: 앞뒤 공백이 있는 비정규화 키는 별색 판정을 차단한다.
      const normalizedSpotName = this._resolveValidSpotColorantName(name, swatch);
      if (normalizedSpotName === null) {
        return this._resolveProcessSpec(safeCmyk, effectiveTint, options, true);
      }
      const normalizedSolidity = normalizeOptionalSolidity(swatch.solidity);
      return {
        kind: "spot",
        spotName: normalizedSpotName,
        tint: effectiveTint,
        alternate: buildAlternateSpec(swatch),
        ...(isValidInkType(swatch.inkType) ? { inkType: swatch.inkType } : {}),
        ...(normalizedSolidity !== undefined ? { solidity: normalizedSolidity } : {}),
        ...(options.overprint !== undefined ? { overprint: options.overprint } : {}),
        ...(options.overprint === true
          ? { overprintMode: resolveValidOverprintMode(options.inkManager?.defaultOverprintMode) }
          : {}),
      };
    }

    return this._resolveProcessSpec(safeCmyk, effectiveTint, options);
  }

  /**
   * Process 스와치의 PrintColorSpec을 만든다 (`[Black]` 자동 오버프린트 포함).
   *
   * @param cmyk - 원본 CMYK
   * @param effectiveTint - 0–100 유효 Tint
   * @param options - 해석 옵션
   * @param suppressAutoOverprint - 오류 폴백 K100 등 자동 오버프린트를 억제해야 할 때 `true`
   * @returns PrintColorSpec
   * @throws 없음
   */
  private _resolveProcessSpec(
    cmyk: CMYKColor,
    effectiveTint: number,
    options: PrintColorSpecOptions,
    suppressAutoOverprint = false,
  ): PrintColorSpec {
    const scaled = scaleCmyk(cmyk, effectiveTint);
    const isZeroInkProcess = isZeroInkPrintColorSpec({ kind: "process", cmyk: scaled });

    let overprint = options.overprint;
    let overprintMode: 0 | 1 | undefined;

    if (isZeroInkProcess && overprint === true) {
      // WU-P58-05 (A-05, ISO 32000-1 §8.6.7): CMYK (0,0,0,0) 또는 tint 0% 프로세스 흰색은
      // OP=true + OPM=1 조합 시 하부 잉크를 모두 남겨 인쇄물이 소실되므로(vanishing white overprint)
      // [Paper]와 동일하게 overprint/overprintMode를 제거한다. (명시적 overprint: false knockout은 보존)
      overprint = undefined;
      overprintMode = undefined;
    } else if (overprint === undefined) {
      const autoOverprint =
        !suppressAutoOverprint &&
        options.inkManager?.overprintBlack100 !== false &&
        options.isTextOrLine === true &&
        isPureK100(cmyk) &&
        effectiveTint === 100;
      if (autoOverprint) {
        overprint = true;
        overprintMode = resolveValidOverprintMode(options.inkManager?.defaultOverprintMode);
      }
    } else if (overprint === true) {
      overprintMode = resolveValidOverprintMode(options.inkManager?.defaultOverprintMode);
    }

    return {
      kind: "process",
      cmyk: scaled,
      ...(overprint !== undefined ? { overprint } : {}),
      ...(overprintMode !== undefined ? { overprintMode } : {}),
    };
  }

  /**
   * 단일 Base 별색 성분의 스와치 정보와 기본 Tint 계수(`1`)를 반환한다 (비재귀).
   *
   * @param name - 별색 Base 스와치 이름
   * @returns Base 스와치, Base 이름, Tint 계수(`1`) 또는 유효하지 않으면 `undefined`
   * @throws 없음
   */
  private _resolveSpotBaseAndTint(
    name: string,
  ): { base: BaseColorSwatch; baseName: string; tintFactor: number } | undefined {
    if (
      !this._colorSet ||
      typeof name !== "string" ||
      name.trim().length === 0 ||
      name !== name.trim() ||
      isForbiddenSwatchKey(name) ||
      SYSTEM_SWATCH_NAMES.has(name) ||
      !Object.prototype.hasOwnProperty.call(this._colorSet, name)
    ) {
      return undefined;
    }
    // TOCTOU 방지: _resolveEntry(내부 tryNormalizeSwatchEntry)를 단 1회만 호출한다.
    const entry = this._resolveEntry(name);
    if (!isNormalizedCustomSpotBase(entry, name)) return undefined;
    return { base: entry, baseName: name, tintFactor: 1 };
  }

  /**
   * Mixed Ink 스와치의 PrintColorSpec을 만든다. 서로 다른 컴포넌트가 동일한
   * 최종 색판명(`spotName`)으로 해석되면 가산 합산이 아닌 감산(투명도 합성)
   * 공식 `100 * (1 - (1 - t1/100)(1 - t2/100))`으로 병합해 DeviceN 색판명
   * 중복과 CMYK 환산 오차를 함께 차단한다.
   *
   * @param swatch - MixedInkColorSwatch
   * @param options - 해석 옵션
   * @returns `{ kind: 'devicen', colorants, ... }` 또는 모든 colorant가 제외된 경우 `{ kind: 'none' }`
   * @throws 없음
   */
  private _resolveMixedInkPrintSpec(
    swatch: MixedInkColorSwatch,
    options: PrintColorSpecOptions,
  ): PrintColorSpec {
    const localTint = normalizeTint(options.tint);
    const tintFactor = localTint / 100;
    const colorants: MutableDeviceNColorant[] = [];
    const indexByKey = new Map<string, number>();
    const canonicalKeys = new Set<string>();
    const stateByKey = new Map<string, DeviceNPlateMergeState>();
    const sourceKeyRecorder = new Map<MutableDeviceNColorant, string[]>();
    const addColorant = (
      colorant: MutableDeviceNColorant,
      isCanonical = false,
      sourceKey?: string,
    ): void => {
      mergeDeviceNColorantEntry(
        colorants,
        indexByKey,
        colorant,
        canonicalKeys,
        isCanonical,
        sourceKey,
        stateByKey,
        sourceKeyRecorder,
      );
    };
    if (!this._hasValidMixedInkStructure(swatch.components)) {
      return { kind: "none" };
    }
    for (const comp of swatch.components) {
      if (!isPlainObjectRecord(comp)) continue;
      const tint = normalizeTint(comp.tint) * tintFactor;
      if (comp.type === "spot") {
        const resolved = this._resolveSpotBaseAndTint(comp.name);
        if (resolved === undefined) continue;
        const { base, baseName, tintFactor: chainTintFactor } = resolved;
        const normalizedSpotName = normalizeSpotColorantName(
          resolveEffectiveSpotName(base.spotName, baseName),
        );
        if (normalizedSpotName === null) continue;
        // P1A-03: 화면 경로(_collectMergedMixedInkComponents)와 동일한 canonical 판정을 공유한다.
        const isCanonical = normalizeSpotPlateKey(baseName) === normalizeSpotPlateKey(normalizedSpotName);
        addColorant(
          {
            name: normalizedSpotName,
            type: "spot",
            tint: tint * chainTintFactor,
            alternate: buildAlternateSpec(base),
            ...(normalizeOptionalSolidity(base.solidity) !== undefined
              ? { solidity: normalizeOptionalSolidity(base.solidity) }
              : {}),
            ...(isValidInkType(base.inkType) ? { inkType: base.inkType } : {}),
          },
          isCanonical,
          baseName,
        );
      } else if (
        comp.type === "process" &&
        Object.prototype.hasOwnProperty.call(PROCESS_COLORANT_CMYK, comp.name)
      ) {
        addColorant({ name: comp.name, type: "process", tint });
      }
    }
    // P1A-01: 각 DeviceN colorant의 원본 스와치 키를 side-table로 보존한다.
    this._deviceNSourceKeyByColorant = sourceKeyRecorder;
    if (colorants.length === 0 || colorants.length > MAX_DEVICEN_CHANNELS) {
      return { kind: "none" };
    }
    if (!colorants.some((c) => c.type === "spot")) {
      const cmyk: CMYKColor = { c: 0, m: 0, y: 0, k: 0 };
      for (const col of colorants) {
        const v = Math.max(0, Math.min(255, (col.tint / 100) * 255));
        if (col.name === "Cyan") cmyk.c = v;
        else if (col.name === "Magenta") cmyk.m = v;
        else if (col.name === "Yellow") cmyk.y = v;
        else if (col.name === "Black") cmyk.k = v;
      }
      return this._resolveProcessSpec(cmyk, 100, options, true);
    }

    const allZeroTint = isZeroInkPrintColorSpec({ kind: "devicen", colorants });
    const effectiveOverprint = options.overprint === true && allZeroTint ? undefined : options.overprint;
    let overprintMode: 0 | 1 | undefined;
    if (effectiveOverprint === true) {
      overprintMode = resolveValidOverprintMode(options.inkManager?.defaultOverprintMode);
    }
    return {
      kind: "devicen",
      colorants,
      ...(effectiveOverprint !== undefined ? { overprint: effectiveOverprint } : {}),
      ...(overprintMode !== undefined ? { overprintMode } : {}),
    };
  }

  /**
   * 색상 이름이 별색(Spot) 계열인지 판정한다.
   *
   * Tint는 직접 부모가 별색 Base일 때만(비재귀), Mixed Ink는 유효한 spot 성분을
   * 포함할 때 별색으로 판정한다. 시스템 예약 스와치(`[Registration]` 포함)는
   * 별색으로 보지 않는다.
   *
   * @param name - 스와치 이름
   * @returns 별색이면 true
   * @throws {Error} 초기화 전이거나 `name === 'default'`일 때
   */
  isSpot(name: string): boolean {
    this._assertReadyName(name, "isSpot");
    if (typeof name !== "string") return false;
    if (
      name.trim().length === 0 ||
      name !== name.trim() ||
      isForbiddenSwatchKey(name) ||
      SYSTEM_SWATCH_NAMES.has(name)
    ) {
      return false;
    }
    const entry = this._resolveEntry(name);
    if (!entry) return false;
    if (entry.kind === "base") {
      return isCustomSpotBaseSwatch(entry, name);
    }
    if (entry.kind === "tint") {
      const parentName = entry.parentName;
      if (
        typeof parentName !== "string" ||
        parentName.trim().length === 0 ||
        parentName !== parentName.trim() ||
        isForbiddenSwatchKey(parentName) ||
        SYSTEM_SWATCH_NAMES.has(parentName)
      ) {
        return false;
      }
      const parent = this._resolveEntry(parentName);
      if (!parent || parent.kind !== "base") return false;
      return isCustomSpotBaseSwatch(parent, parentName);
    }
    return this._validateMixedInkComponents(entry.components);
  }

  /**
   * 화면/인쇄 4-Way 관용 구조 가드.
   *
   * 엄격 스키마 검증(`_validateMixedInkComponents` / `isSpot`)과 달리,
   * WU-P18-01 호환 계약에 따라 개별 비-plain(예: `null`) 원소는 skip 하되
   * 배열·채널 상한(1~16)·희소 구멍·중복 정규화 스와치 키만 구조적으로 차단한다.
   */
  private _hasValidMixedInkStructure(components: unknown): components is MixedInkColorSwatch["components"] {
    return this.validateMixedInkComponents(components, "permissive-structure");
  }

  private _validateMixedInkComponents(components: unknown): boolean {
    return this.validateMixedInkComponents(components, "strict");
  }

  /**
   * 혼합 잉크 컴포넌트 검증 단일 골격 (SSOT).
   *
   * `strict`는 plain 원소 + 유효 식별자/tint + 프로세스명/별색 베이스 + 1..16 채널 +
   * 희소 구멍 없음 + 이름/판 중복 없음 + 최소 1개 spot을 요구한다.
   * `permissive-structure`는 비-plain 원소를 skip하고 구조(배열·1..16·희소·중복)만 차단한다.
   *
   * @param components - 검증할 컴포넌트 배열
   * @param mode - 검증 모드 (`strict` | `permissive-structure`)
   * @returns 유효하면 `true`
   * @throws 없음
   */
  private validateMixedInkComponents(
    components: unknown,
    mode: "strict" | "permissive-structure",
  ): boolean {
    if (!Array.isArray(components)) return false;
    const componentCount = components.length;
    if (componentCount < 1 || componentCount > MAX_DEVICEN_CHANNELS) return false;
    const seenNames = new Set<string>();
    const seenProcessNames = new Set<string>();
    const seenSpotKeys = new Set<string>();
    let hasSpot = false;
    for (let i = 0; i < componentCount; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(components, i)) return false;
      const comp: unknown = components[i];
      if (!isPlainObjectRecord(comp)) {
        if (mode === "strict") return false;
        continue;
      }
      const compType = readOwnEnumerableProp(comp, "type");
      const compName = readOwnEnumerableProp(comp, "name");
      if (mode === "strict") {
        const compTint = readOwnEnumerableProp(comp, "tint");
        if (typeof compName !== "string" || !isValidIdentifierString(compName)) return false;
        if (
          typeof compTint !== "number" ||
          !Number.isFinite(compTint) ||
          compTint < 0 ||
          compTint > 100
        ) {
          return false;
        }
        if (seenNames.has(compName)) return false;
        seenNames.add(compName);
        if (compType === "process") {
          if (!PDF_PROCESS_COLORANT_NAMES.has(compName)) return false;
          continue;
        }
        if (compType === "spot") {
          // P52-T05 (C-01) ratified contract: dedup by swatch key; distinct keys sharing spotName subtractively merge.
          const keyPlate = normalizeSpotPlateKey(compName);
          if (seenSpotKeys.has(keyPlate)) return false;
          seenSpotKeys.add(keyPlate);
          const resolved = this._resolveSpotBaseAndTint(compName);
          if (!resolved) return false;
          const normalizedSpotName = normalizeSpotColorantName(
            resolveEffectiveSpotName(resolved.base.spotName, resolved.baseName),
          );
          if (normalizedSpotName === null) return false;
          hasSpot = true;
          continue;
        }
        return false;
      }
      if (compType === "process" && typeof compName === "string") {
        if (seenProcessNames.has(compName)) return false;
        seenProcessNames.add(compName);
      } else if (compType === "spot" && typeof compName === "string") {
        const keyPlate = normalizeSpotPlateKey(compName);
        if (seenSpotKeys.has(keyPlate)) return false;
        seenSpotKeys.add(keyPlate);
      }
    }
    if (mode === "strict" && !hasSpot) return false;
    return true;
  }

  /**
   * 색상 이름의 정규화 스와치 엔트리를 반환한다.
   *
   * @param name - 스와치 이름
   * @returns 정규화 스와치 또는 미등록 시 undefined
   * @throws {Error} 초기화 전이거나 `name === 'default'`일 때
   */
  getSwatch(name: string): NormalizedColorSwatch | undefined {
    this._assertReadyName(name, "getSwatch");
    const key = this._canonicalizeLookupName(name);
    const entry = this._resolveEntry(key);
    if (entry === undefined) return undefined;
    return this._snapshotNormalizedSwatch(entry, true);
  }

  /**
   * 색상 이름이 정의되어 있는지(또는 시스템 스와치인지) 확인한다.
   *
   * @param name - 스와치 이름
   * @returns 존재하면 true
   * @throws 없음
   */
  has(name: string): boolean {
    const key = this._canonicalizeLookupName(name);
    if (isForbiddenSwatchKey(key)) {
      return false;
    }
    return Object.prototype.hasOwnProperty.call(this._colorSet, key) || SYSTEM_SWATCH_NAMES.has(key);
  }

  /**
   * 문서 색상 셋의 모든 키를 반환한다.
   *
   * @returns 스와치 키 배열
   * @throws 없음
   */
  keys(): string[] {
    return Object.keys(this._colorSet).filter((key) => !isForbiddenSwatchKey(key));
  }

  /**
   * 문서 색상 셋의 원본 엔트리를 반환한다.
   *
   * @param name - 스와치 이름
   * @returns 원본 엔트리 또는 undefined
   * @throws 없음
   */
  rawEntry(name: string): ColorSwatchEntry | undefined {
    const key = this._canonicalizeLookupName(name);
    if (isForbiddenSwatchKey(key)) {
      return undefined;
    }
    if (SYSTEM_SWATCH_NAMES.has(key)) {
      const resolved = this._resolveEntry(key);
      return resolved !== undefined ? this._snapshotNormalizedSwatch(resolved, true) : undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(this._colorSet, key)) {
      return undefined;
    }
    return cloneSwatchSnapshot(this._colorSet[key]) as ColorSwatchEntry | undefined;
  }

  /**
   * 기본 폴백 CMYK(K100)를 반환한다.
   *
   * @returns K100 CMYK 사본
   * @throws 없음
   */
  get defaultColor(): CMYKColor {
    return { ...this._defaultColor };
  }

}

/**
 * 텍스트 외곽선 두께(`outlineEm * fontSizeMm`, 단위 mm)를 계산하는 단일 SSOT.
 *
 * 피연산자 또는 곱셈 결과가 유한 양수가 아니면(예: `NaN`, `Infinity`, `1e308 * 10`)
 * `undefined`를 반환해 CSS `"Infinitymm"` 오염과 외곽선 overprint 불일치를 원천 차단한다.
 *
 * @param outlineEm - 외곽선 두께 (Em 단위, 비신뢰 입력 가능)
 * @param fontSizeMm - 글자 크기 (mm 단위, 비신뢰 입력 가능)
 * @returns 유효한 외곽선 두께(mm), 또는 유효하지 않으면 `undefined`
 * @throws 없음
 * @example
 * ```ts
 * computePositiveOutlineStrokeMm(0.1, 10); // 1
 * computePositiveOutlineStrokeMm(1e308, 10); // undefined
 * computePositiveOutlineStrokeMm(NaN, 10); // undefined
 * ```
 */
export const computePositiveOutlineStrokeMm = (
  outlineEm: unknown,
  fontSizeMm: unknown,
): number | undefined => {
  if (!isPositiveFiniteNumber(outlineEm) || !isPositiveFiniteNumber(fontSizeMm)) {
    return undefined;
  }
  const strokeMm = outlineEm * fontSizeMm;
  return isPositiveFiniteNumber(strokeMm) ? strokeMm : undefined;
};

/**
 * 선택적 인쇄 색상 스펙을 단일 SSOT로 해석한다.
 * - `colorRegistry` 미준비, 빈 문자열, `[None]`, `"default"` 스와치에서는 `undefined`(키 생략)로 단락한다.
 * - `WU-P58-04` exact-match 계약: 시스템 4종 trim은 `ColorResolver._canonicalizeLookupName`에 위임하고
 *   커스텀 스와치명은 미트림 원본을 그대로 전달한다.
 */
export function resolveOptionalPrintColorSpec(
  colorRegistry: { ready?: boolean; getPrintColorSpec?: ColorResolver["getPrintColorSpec"] } | null | undefined,
  colorName: string | undefined,
  options: PrintColorSpecOptions = {},
): PrintColorSpec | undefined {
  if (
    !colorRegistry ||
    colorRegistry.ready === false ||
    typeof colorRegistry.getPrintColorSpec !== "function" ||
    isSkippableShapePaintColorName(colorName)
  ) {
    return undefined;
  }
  return colorRegistry.getPrintColorSpec(colorName as string, options);
}

/**
 * 비텍스트 페인트의 레거시 CMYK 값을 단일 SSOT로 해석한다.
 * - `resolveOptionalPrintColorSpec`과 동일한 단락 조건(`""` / `[None]` / `"default"`)을 공유한다.
 * - 커스텀 스와치는 미트림 원본을 `colorRegistry.get`에 전달해 `WU-P58-04` exact-match 계약을 보존한다.
 */
export function resolveOptionalPrintCmyk(
  colorRegistry: { ready?: boolean; get?: ColorResolver["get"] } | null | undefined,
  colorName: string | undefined,
): CMYKColor | undefined {
  if (
    !colorRegistry ||
    colorRegistry.ready === false ||
    typeof colorRegistry.get !== "function" ||
    isSkippableShapePaintColorName(colorName)
  ) {
    return undefined;
  }
  return colorRegistry.get(colorName as string);
}

/**
 * 비텍스트 페인트의 레거시 CMYK와 PrintColorSpec을 단일 호출로 해석한다.
 * `resolveOptionalPrintColorSpec` + `resolveOptionalPrintCmyk`를 공유해 동일한
 * 스킵 조건(`""`/`[None]`/`"default"`)과 `WU-P58-04` exact-match 계약을 보존한다.
 *
 * @param colorRegistry - 색상 레지스트리 (미준비 시 `undefined` 반환)
 * @param colorName - 원본 색상명
 * @param options - Tint/Overprint/텍스트·선 여부/Ink Manager 옵션
 * @returns 레거시 CMYK와 PrintColorSpec 쌍
 * @throws 없음
 * @example
 * ```ts
 * resolveOptionalPrintPaint(registry, "SpotA", { tint: 50, overprint: true });
 * // { cmyk: {...}, colorSpec: { kind: "spot", ... } }
 * ```
 */
export function resolveOptionalPrintPaint(
  colorRegistry: {
    ready?: boolean;
    get?: ColorResolver["get"];
    getPrintColorSpec?: ColorResolver["getPrintColorSpec"];
  } | null | undefined,
  colorName: string | undefined,
  options: PrintColorSpecOptions = {},
): { cmyk: CMYKColor | undefined; colorSpec: PrintColorSpec | undefined } {
  const colorSpec = resolveOptionalPrintColorSpec(colorRegistry, colorName, options);
  const cmyk = resolveOptionalPrintCmyk(colorRegistry, colorName);
  return { cmyk, colorSpec };
}

/**
 * 텍스트 계열 페인트 조회 이름을 단일 규칙으로 해석한다 (`VA-02`).
 *
 * - 빈/공백 문자열·`"default"`(공백 패딩 포함)는 `normalizeTextPrintColorName`으로 `[Black]` 치환 후 검사한다.
 * - 금지 키(`__proto__`/`constructor`/`prototype`, 공백 패딩 포함)는 `undefined`를 반환해
 *   PrintColorSpec/CMYK 두 해석기가 동일하게 차단한다.
 *
 * @param colorName - 원본 색상명
 * @returns 정규화된 조회 이름, 금지 키이면 `undefined`
 * @throws 없음
 */
const resolveTextPrintLookupName = (colorName: string | undefined): string | undefined => {
  const normalized = normalizeTextPrintColorName(colorName);
  if (isForbiddenSwatchKey(normalized) || isForbiddenSwatchKey(normalized.trim())) {
    return undefined;
  }
  return normalized;
};

/**
 * 텍스트 계열 페인트의 PrintColorSpec을 단일 SSOT로 해석한다.
 * - `colorRegistry` 미준비 시 `undefined`를 반환하며 예외를 던지지 않는다.
 * - 빈 문자열·`"default"`(공백 패딩 포함)는 `[Black]`으로 안전 치환한다.
 * - 금지 키는 `resolveTextPrintCmyk`와 동일하게 `undefined`를 반환한다.
 */
export function resolveTextPrintColorSpec(
  colorRegistry: { ready?: boolean; getPrintColorSpec?: ColorResolver["getPrintColorSpec"] } | null | undefined,
  colorName: string | undefined,
  options: PrintColorSpecOptions = {},
): PrintColorSpec | undefined {
  const lookupName = resolveTextPrintLookupName(colorName);
  if (
    lookupName === undefined ||
    !colorRegistry ||
    colorRegistry.ready === false ||
    typeof colorRegistry.getPrintColorSpec !== "function"
  ) {
    return undefined;
  }
  return colorRegistry.getPrintColorSpec(lookupName, options);
}

/**
 * 텍스트 계열 페인트의 레거시 CMYK 값을 단일 SSOT로 해석한다.
 * - `resolveTextPrintColorSpec`과 동일하게 `resolveTextPrintLookupName`을 공유하여
 *   빈/공백 문자열 및 `"default"`(공백 패딩 포함)를 `[Black]`으로 일관 조회한다.
 * - 금지 키는 `resolveTextPrintColorSpec`과 동일하게 `undefined`를 반환한다 (`VA-02`).
 * - `colorRegistry`가 없거나 미준비 상태일 때만 `{ ...fallback }` 폴백을 반환한다.
 */
export function resolveTextPrintCmyk(
  colorRegistry: { ready?: boolean; get?: ColorResolver["get"] } | null | undefined,
  colorName: string | undefined,
  fallback: CMYKColor = DEFAULT_COLOR_CMYK,
): CMYKColor | undefined {
  const lookupName = resolveTextPrintLookupName(colorName);
  if (lookupName === undefined) {
    return undefined;
  }
  if (
    !colorRegistry ||
    colorRegistry.ready === false ||
    typeof colorRegistry.get !== "function"
  ) {
    return { ...fallback };
  }
  return colorRegistry.get(lookupName);
}
