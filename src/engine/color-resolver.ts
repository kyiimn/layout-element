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
  LabColor,
  MixedInkColorSwatch,
  PrintColorSpec,
  PrintColorSpecOptions,
  SpotAlternateSpec,
  TintColorSwatch,
} from "@/types";
import {
  FORBIDDEN_SWATCH_KEYS,
  MAX_DEVICEN_CHANNELS,
  MAX_PDF_NAME_BYTES,
  PDF_PROCESS_COLORANT_NAMES,
  PDF_RESERVED_SPOT_NAMES,
  SYSTEM_SWATCH_BLACK,
  SYSTEM_SWATCH_NAMES,
  SYSTEM_SWATCH_NONE,
  SYSTEM_SWATCH_PAPER,
  SYSTEM_SWATCH_REGISTRATION,
} from "@/types";
import { clampTintPercent } from "./tint";
import {
  applyTintToRgb,
  blendSubtractiveInksToRgb,
  cmykToRgb,
  labD50ToSrgb,
  rgbToHex,
} from "./color-conversion";

/** 정규화된 스와치 엔트리 유니온. */
export type NormalizedColorSwatch = BaseColorSwatch | TintColorSwatch | MixedInkColorSwatch;

/**
 * 감산 잉크 커버리지 합성 (`100 * (1 - (1 - a) * (1 - b))`, 단위: %).
 *
 * `clampTintPercent` 계약을 공유하므로 비유한값(`NaN`/`Infinity`)은 `0`으로 처리되고
 * `[0, 100]` 범위로 클램프된다.
 *
 * @param existingTint - 기존 농도 (0–100)
 * @param addedTint - 추가 농도 (0–100)
 * @returns 합성된 농도 (0–100)
 * @throws 없음
 */
export const combineSubtractiveTintPercent = (
  existingTint: number,
  addedTint: number,
): number => {
  const a = clampTintPercent(existingTint) / 100;
  const b = clampTintPercent(addedTint) / 100;
  return 100 * (1 - (1 - a) * (1 - b));
};

/** 기본 폴백 CMYK (K100) — 미등록 색상 이름에 사용된다. */
export const DEFAULT_COLOR_CMYK: CMYKColor = { c: 0, m: 0, y: 0, k: 255 };

const RESERVED_SPOT_NAMES_LOWER: ReadonlySet<string> = new Set(
  [...PDF_RESERVED_SPOT_NAMES].map((name) => name.toLowerCase()),
);
const PROCESS_COLORANT_NAMES_LOWER: ReadonlySet<string> = new Set(
  [...PDF_PROCESS_COLORANT_NAMES].map((name) => name.toLowerCase()),
);

// Note (W2-L2): Remaining ISO 32000-1 Table 2 delimiters `( ) < > [ ] { } %` and
// internal spaces are intentionally allowed here and escaped as `#XX` by
// `encodePdfSpotName` when serialized to a PDF Name token.
export const INVALID_SPOT_NAME_CHAR_RE = /[\x00-\x1F\x7F/#]/;

const resolveValidOverprintMode = (mode: unknown): 0 | 1 =>
  mode === 0 || mode === 1 ? mode : 1;

export const isPlainObjectRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const readOwnEnumerableProp = (
  obj: Record<string, unknown>,
  key: string,
): unknown =>
  Object.prototype.propertyIsEnumerable.call(obj, key) ? obj[key] : undefined;

const isValidCmykByte = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 255;

const hasValidCmyk = (cmyk: unknown): cmyk is CMYKColor =>
  isPlainObjectRecord(cmyk) &&
  isValidCmykByte((cmyk as CMYKColor).c) &&
  isValidCmykByte((cmyk as CMYKColor).m) &&
  isValidCmykByte((cmyk as CMYKColor).y) &&
  isValidCmykByte((cmyk as CMYKColor).k);

const isFiniteInRange = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;

const hasValidLab = (lab: unknown): lab is LabColor =>
  isPlainObjectRecord(lab) &&
  isFiniteInRange((lab as LabColor).l, 0, 100) &&
  isFiniteInRange((lab as LabColor).a, -128, 127) &&
  isFiniteInRange((lab as LabColor).b, -128, 127);

const ALLOWED_LAB_KEYS: ReadonlySet<string> = new Set(["l", "a", "b"]);
const ALLOWED_BOOK_REF_KEYS: ReadonlySet<string> = new Set([
  "bookId",
  "bookName",
  "code",
  "acbVersion",
]);

const pickAllowedPlainObject = (
  raw: unknown,
  allowed: ReadonlySet<string>,
): Record<string, unknown> | undefined => {
  if (!isPlainObjectRecord(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(src)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (!allowed.has(key)) continue;
    const value = src[key];
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
};

/**
 * 별색 색판명을 정규화·검증한다. 빈 문자열·공백 전용·앞뒤 공백·제어문자(`\x00`–`\x1F`, `\x7F`)·
 * PDF Name 구분자(`/`, `#`)·예약어(`All`/`None`)·프로세스 원판명(`Cyan`/`Magenta`/`Yellow`/`Black`)은
 * `null`을 반환한다.
 *
 * 시스템 스와치 `[Registration]`의 `'All'`은 전용 분기에서 별도 허용한다.
 *
 * @param raw - 원본 별색 색판명
 * @returns 검증된 별색명 또는 `null`
 * @throws 없음
 */
const UTF8_ENCODER = new TextEncoder();

const hasLoneUtf16Surrogate = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      } else {
        return true;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
};

const getPdfNameInternalByteLength = (rawName: string): number =>
  UTF8_ENCODER.encode(rawName).byteLength;

const hasControlChar = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

export const isValidIdentifierString = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value === value.trim() &&
  !isForbiddenSwatchKey(value) &&
  !hasControlChar(value) &&
  !hasLoneUtf16Surrogate(value);

export const resolveEffectiveSpotName = (spotName: unknown, fallbackName: string): string | undefined =>
  spotName !== undefined ? (typeof spotName === "string" ? spotName : undefined) : fallbackName;

export const normalizeSpotPlateKey = (name: string): string =>
  (typeof name === "string" ? name : "").normalize("NFC").trim().toLowerCase();

export const normalizeSpotColorantName = (raw: string | undefined): string | null => {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || raw !== trimmed) return null;
  if (isForbiddenSwatchKey(raw)) return null;
  if (SYSTEM_SWATCH_NAMES.has(raw)) return null;
  if (INVALID_SPOT_NAME_CHAR_RE.test(trimmed) || hasLoneUtf16Surrogate(raw)) return null;
  if (getPdfNameInternalByteLength(trimmed) > MAX_PDF_NAME_BYTES) return null;
  if (isReservedSpotColorantName(trimmed)) return null;
  return trimmed;
};

export const isReservedSpotColorantName = (name: string): boolean => {
  const lower = name.trim().toLowerCase();
  return RESERVED_SPOT_NAMES_LOWER.has(lower) || PROCESS_COLORANT_NAMES_LOWER.has(lower);
};

/**
 * Validates an `inkManager.inks` map key.
 * Allows exact PDF process colorants (`Cyan`, `Magenta`, `Yellow`, `Black`)
 * for printingOrder/solidity overrides, and otherwise requires a valid
 * non-system, non-reserved, non-forbidden identifier within PDF Name byte limits.
 */
export const isValidInkManagerKey = (key: string): boolean => {
  if (isForbiddenSwatchKey(key)) return false;
  if (!isValidIdentifierString(key)) return false;
  if (INVALID_SPOT_NAME_CHAR_RE.test(key)) return false;
  if (getPdfNameInternalByteLength(key) > MAX_PDF_NAME_BYTES) return false;
  if (SYSTEM_SWATCH_NAMES.has(key)) return false;
  if (PDF_PROCESS_COLORANT_NAMES.has(key)) return true;
  return !isReservedSpotColorantName(key);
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
 */
/**
 * 객체에서 `aliasTo` 프로퍼티를 getter 예외 없이 안전하게 읽는 단일 SSOT (`@throws 없음`).
 */
export function safeReadAliasTo(entry: unknown): unknown {
  if (!entry || typeof entry !== "object") return undefined;
  try {
    return (entry as { aliasTo?: unknown }).aliasTo;
  } catch {
    return undefined;
  }
}

/**
 * plain object의 enumerable own 프로퍼티를 getter 예외 없이 얕게 복제한다 (`@throws 없음`).
 * - plain object가 아니면 `undefined`를 반환한다.
 * - 프로토타입 오염 키(`FORBIDDEN_SWATCH_KEYS`)는 건너뛴다.
 * - 특정 키 getter가 예외를 던지면 `onThrow === "abort"`일 때 `undefined`를 반환하고,
 *   `onThrow === "skip"`일 때는 해당 키만 건너뛴 사본을 반환한다.
 */
export const MAX_RECURSION_DEPTH = 128;

/**
 * 유한한 양수(> 0)인지 판별하는 SSOT 가드.
 * NaN, ±Infinity, 0, 음수, 비숫자를 모두 false로 차단한다.
 * @throws 없음
 */
export const isPositiveFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

/**
 * 객체의 own enumerable 키 목록을 throwing Proxy/getter로부터 안전하게 추출한다.
 * @throws 없음
 */
export const safeObjectKeys = (record: unknown): string[] => {
  if (!isPlainObjectRecord(record)) return [];
  try {
    return Object.keys(record);
  } catch {
    return [];
  }
};

/**
 * 객체의 own enumerable [key, value] 쌍을 개별 throwing getter를 건너뛰며 안전하게 추출한다.
 * @throws 없음
 */
export const safeObjectEntries = (record: unknown): Array<[string, unknown]> => {
  const keys = safeObjectKeys(record);
  if (keys.length === 0) return [];
  const src = record as Record<string, unknown>;
  const out: Array<[string, unknown]> = [];
  for (const key of keys) {
    try {
      out.push([key, src[key]]);
    } catch {
      // throwing getter 속성은 건너뜀
    }
  }
  return out;
};

/**
 * 비신뢰 객체(throwing Proxy 포함)에서 `Object.prototype.hasOwnProperty.call`을
 * 예외 없이 수행하는 단일 SSOT.
 *
 * @param record - 검사 대상 객체
 * @param key - 프로퍼티 키
 * @returns own property가 존재하면 `true`, 아니거나 판정 중 예외가 발생하면 `false`
 * @throws 없음
 */
export const safeHasOwn = (record: unknown, key: string): boolean => {
  if (record === null || record === undefined || typeof record !== "object") {
    return false;
  }
  try {
    return Object.prototype.hasOwnProperty.call(record, key);
  } catch {
    return false;
  }
};

/**
 * 단일 속성을 throwing getter로부터 안전하게 읽는다.
 * @throws 없음
 */
export const safeReadProp = (record: unknown, key: string): unknown => {
  if (record === null || record === undefined || typeof record !== "object") {
    return undefined;
  }
  try {
    return (record as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
};

/**
 * plain JSON-like 값(원시값·배열·plain object)을 getter 예외와 순환 참조를 방어하며
 * 깊게 복제하는 단일 SSOT.
 *
 * - `onThrow === "abort"` 모드에서는 plain JSON-like 값이 아닌 객체(`Date`, `Map`,
 *   `RegExp` 등 plain object/배열이 아닌 값)를 만나면 의도적으로 `undefined`를 반환해
 *   부모 레코드 전체를 거부한다(`placedSpotInks.alternate` 무결성 검증 계약과 일치).
 * - `onThrow === "skip"` 모드에서는 throwing getter 프로퍼티와 비-plain 객체 값을
 *   건너뛰거나 `undefined`로 두고 나머지 값을 복제한다.
 *
 * @param value - 복제 대상 값
 * @param onThrow - getter 예외/비-plain 객체 조우 시 처리 정책 (`"abort"` | `"skip"`, 기본 `"skip"`)
 * @param seen - 순환 참조 복제 캐시 (내부 재귀용)
 * @param depth - 현재 재귀 깊이 (내부 재귀용)
 * @returns 깊게 복제된 값, `onThrow === "abort"`에서 계약 위반 시 `undefined`
 * @throws 없음
 */
export const safeDeepClonePlainValue = (
  value: unknown,
  onThrow: "abort" | "skip" = "skip",
  seen: WeakMap<object, unknown> = new WeakMap(),
  depth = 0,
): unknown => {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (depth > MAX_RECURSION_DEPTH) {
    return onThrow === "abort" ? undefined : Array.isArray(value) ? [] : {};
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (let i = 0; i < value.length; i += 1) {
      if (!(i in value)) continue;
      let elem: unknown;
      try {
        elem = value[i];
      } catch {
        if (onThrow === "abort") return undefined;
        continue;
      }
      const cloned = safeDeepClonePlainValue(elem, onThrow, seen, depth + 1);
      if (cloned === undefined && elem !== undefined && onThrow === "abort") {
        return undefined;
      }
      out.push(cloned);
    }
    return out;
  }
  if (!isPlainObjectRecord(value)) return undefined;
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  let keys: string[];
  try {
    keys = Object.keys(value);
  } catch {
    return onThrow === "abort" ? undefined : out;
  }
  for (const key of keys) {
    if (isPrototypePollutionKey(key)) continue;
    let propVal: unknown;
    try {
      propVal = value[key];
    } catch {
      if (onThrow === "abort") return undefined;
      continue;
    }
    const cloned = safeDeepClonePlainValue(propVal, onThrow, seen, depth + 1);
    if (cloned === undefined && propVal !== undefined && onThrow === "abort") {
      return undefined;
    }
    out[key] = cloned;
  }
  return out;
};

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

export function safeShallowClonePlainRecord(
  raw: unknown,
  onThrow: "abort" | "skip" = "abort",
): Record<string, unknown> | undefined {
  if (!isPlainObjectRecord(raw)) return undefined;
  const out: Record<string, unknown> = {};
  let keys: string[];
  try {
    keys = Object.keys(raw);
  } catch {
    return undefined;
  }
  for (const k of keys) {
    if (FORBIDDEN_SWATCH_KEYS.has(k)) continue;
    try {
      out[k] = raw[k];
    } catch {
      if (onThrow === "abort") return undefined;
    }
  }
  return out;
}

export function breakPlateAliasCycles<T extends { aliasTo?: string }>(
  overrideByPlate: Map<string, T>,
  onDeleteAlias?: (plate: string, entry: T) => void,
): void {
  for (const startPlate of overrideByPlate.keys()) {
    const visitedPlates = new Set<string>([startPlate]);
    let currentPlate = startPlate;
    while (true) {
      const entry = overrideByPlate.get(currentPlate);
      if (!entry) break;
      const next = safeReadAliasTo(entry);
      if (typeof next !== "string" || next === "" || isForbiddenSwatchKey(next)) break;
      if (normalizeSpotColorantName(next) === null) break;
      const nextPlate = normalizeSpotPlateKey(next);
      if (visitedPlates.has(nextPlate)) {
        if (onDeleteAlias) {
          onDeleteAlias(currentPlate, entry);
        } else {
          const desc = Object.getOwnPropertyDescriptor(entry, "aliasTo");
          if (!Object.isFrozen(entry) && (!desc || desc.configurable)) {
            delete entry.aliasTo;
          }
        }
        break;
      }
      if (!overrideByPlate.has(nextPlate)) break;
      visitedPlates.add(nextPlate);
      currentPlate = nextPlate;
    }
  }
}

type MutableDeviceNColorant = {
  name: string;
  type: "process" | "spot";
  tint: number;
  alternate?: SpotAlternateSpec;
  solidity?: number;
};

function mergeDeviceNColorantEntry(
  list: MutableDeviceNColorant[],
  indexByKey: Map<string, number>,
  incoming: MutableDeviceNColorant,
  canonicalKeys?: Set<string>,
  incomingIsCanonical = false,
): void {
  const normalizedName = incoming.type === "spot" ? incoming.name.trim() : incoming.name;
  const key = incoming.type === "spot"
    ? `spot:${normalizeSpotPlateKey(normalizedName)}`
    : `process:${normalizedName}`;
  const existingIndex = indexByKey.get(key);
  if (existingIndex !== undefined) {
    const existing = list[existingIndex]!;
    const prevTint = clampTintPercent(existing.tint);
    const incomingTint = clampTintPercent(incoming.tint);
    existing.tint = combineSubtractiveTintPercent(prevTint, incomingTint);
    const existingIsCanonical = canonicalKeys?.has(key) === true;
    const shouldReplaceMetadata =
      (prevTint === 0 && incomingTint > 0) ||
      (!existingIsCanonical && incomingIsCanonical && incomingTint > 0);
    if (shouldReplaceMetadata) {
      existing.name = normalizedName;
      if (incoming.alternate !== undefined) existing.alternate = incoming.alternate;
      else delete existing.alternate;
      if (incoming.solidity !== undefined) existing.solidity = incoming.solidity;
      else delete existing.solidity;
      if (incomingIsCanonical && incomingTint > 0) {
        canonicalKeys?.add(key);
      }
    }
    return;
  }
  indexByKey.set(key, list.length);
  if (incomingIsCanonical && clampTintPercent(incoming.tint) > 0) {
    canonicalKeys?.add(key);
  }
  list.push({ ...incoming, name: normalizedName });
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
};

const VALID_COLOR_TYPES: ReadonlySet<string> = new Set(["process", "spot"]);
const VALID_COLOR_MODELS: ReadonlySet<string> = new Set(["cmyk", "lab"]);
const VALID_INK_TYPES: ReadonlySet<string> = new Set(["normal", "opaque", "opaque-ignore", "transparent"]);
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
    return cloneSwatchSnapshot(entry) as NormalizedColorSwatch;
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
 * 정규화된 스와치가 비시스템 사용자 정의 Base 별색이며 유효한 색판명을 갖는지 판정하는 SSOT.
 */
export const isNormalizedCustomSpotBase = (
  entry: NormalizedColorSwatch | undefined,
  keyName: string,
): entry is BaseColorSwatch => {
  if (!entry || entry.kind !== "base") return false;
  const effectiveSpotName = resolveEffectiveSpotName(entry.spotName, keyName);
  return (
    entry.colorType === "spot" &&
    entry.systemRole === undefined &&
    normalizeSpotColorantName(effectiveSpotName) !== null
  );
};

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
  const rawKind = rawRecord.kind;
  if (rawKind === undefined) {
    if (!hasOnlyAllowedLegacyKeys(rawRecord, rawKind, true)) {
      throw new RangeError("Legacy CMYK swatch contains unexpected extra properties");
    }
    const { c, m, y, k } = rawRecord;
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
    const { parentName, tint, description } = rawRecord;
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
    const { components, groupId, description } = rawRecord;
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
      const comp: unknown = components[i];
      if (!isPlainObjectRecord(comp)) {
        throw new RangeError("Mixed-ink component must be a plain object");
      }
      const { name, type, tint } = comp;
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
    const value = rawRecord[key];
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
  if (inkType !== undefined && (typeof inkType !== "string" || !VALID_INK_TYPES.has(inkType))) {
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
    const cleanedLab = pickAllowedPlainObject(rawLab, ALLOWED_LAB_KEYS);
    if (
      cleanedLab === undefined ||
      typeof cleanedLab.l !== "number" || !Number.isFinite(cleanedLab.l) || cleanedLab.l < 0 || cleanedLab.l > 100 ||
      typeof cleanedLab.a !== "number" || !Number.isFinite(cleanedLab.a) || cleanedLab.a < -128 || cleanedLab.a > 127 ||
      typeof cleanedLab.b !== "number" || !Number.isFinite(cleanedLab.b) || cleanedLab.b < -128 || cleanedLab.b > 127
    ) {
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
    const cleanedBookRef = pickAllowedPlainObject(rawBookRef, ALLOWED_BOOK_REF_KEYS);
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
): unknown => {
  if (value === null || typeof value !== "object" || depth > MAX_RECURSION_DEPTH) return value;
  if (seen.has(value)) return seen.get(value);
  if (Array.isArray(value)) {
    const arr = new Array<unknown>(value.length);
    seen.set(value, arr);
    for (let i = 0; i < value.length; i += 1) {
      if (i in value) {
        arr[i] = cloneSwatchSnapshot(value[i], seen, depth + 1);
      }
    }
    return arr;
  }
  if (isPlainObjectRecord(value)) {
    const out: Record<string, unknown> = Object.create(Object.getPrototypeOf(value));
    seen.set(value, out);
    for (const pk of Object.getOwnPropertyNames(value)) {
      if (FORBIDDEN_SWATCH_KEYS.has(pk)) continue;
      const desc = Object.getOwnPropertyDescriptor(value, pk);
      if (!desc) continue;
      if ("value" in desc) {
        Object.defineProperty(out, pk, {
          ...desc,
          value: cloneSwatchSnapshot(desc.value, seen, depth + 1),
        });
      } else {
        Object.defineProperty(out, pk, desc);
      }
    }
    return out;
  }
  try {
    return structuredClone(value);
  } catch {
    return value;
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
  }

  /** 초기화 여부. */
  get ready(): boolean {
    return this._ready;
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
        if (key === "cmyk" || key === "lab" || key === "bookRef") {
          snap[key] = isPlainObjectRecord(val) ? { ...val } : val;
        } else {
          snap[key] = val;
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
        snap[key] = val;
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
        const normalized = tryNormalizeSwatchEntry(raw);
        if (!normalized) return undefined;
        const snapshot = this._snapshotNormalizedSwatch(normalized);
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
    return this._resolveCmyk(key, 100, new Set());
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
        if (existing.type === "spot" && prevTint === 0 && incomingTint > 0) {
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

  private _resolveCmyk(name: string, scaleTint: number, visited: Set<string>): CMYKColor {
    if (name === SYSTEM_SWATCH_NONE || name === SYSTEM_SWATCH_PAPER) {
      return { c: 0, m: 0, y: 0, k: 0 };
    }
    if (visited.has(name) || visited.size >= MAX_RECURSION_DEPTH) {
      return scaleCmykRounded(this._defaultColor, normalizeTint(scaleTint));
    }
    visited.add(name);
    const entry = this._resolveEntry(name);
    if (!entry) {
      return scaleCmykRounded(this._defaultColor, normalizeTint(scaleTint));
    }
    if (entry.kind === "base") {
      if (entry.systemRole === "none" || entry.systemRole === "paper") {
        return { c: 0, m: 0, y: 0, k: 0 };
      }
      if (entry.systemRole === "registration") {
        return scaleCmykRounded(this._defaultColor, normalizeTint(scaleTint));
      }
      const source = hasValidCmyk(entry.cmyk) ? entry.cmyk : this._defaultColor;
      return scaleCmykRounded(source, normalizeTint(scaleTint));
    }
    // Note (W4-M2): Authoring/export validation (`validateTintSwatch`) allows only
    // 1-level Base parents; recursive traversal here is strictly a defensive runtime
    // fallback for legacy or corrupted documents.
    if (entry.kind === "tint") {
      const nextTint = (normalizeTint(entry.tint) * normalizeTint(scaleTint)) / 100;
      return this._resolveCmyk(entry.parentName, nextTint, visited);
    }

    const ordered = this._collectMergedMixedInkComponents(entry, scaleTint);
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

  private _resolvesToNone(name: string): boolean {
    const visited = new Set<string>();
    let current = name;
    while (!visited.has(current)) {
      if (current === SYSTEM_SWATCH_NONE) return true;
      visited.add(current);
      const entry = this._resolveEntry(current);
      if (!entry) return false;
      if (entry.kind === "base") return entry.systemRole === "none";
      if (entry.kind === "tint") {
        if (typeof entry.parentName !== "string") return false;
        current = entry.parentName;
        continue;
      }
      if (entry.kind === "mixed-ink") {
        return this._collectMergedMixedInkComponents(entry, 100).length === 0;
      }
      return false;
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

    return rgbToHex(this._resolveRgb(key, normalizeTint(tint), new Set()));
  }

  /**
   * 이름의 화면 RGB를 누적 Tint와 함께 재귀 해석한다.
   *
   * @param name - 스와치 이름
   * @param localTint - 누적된 로컬 Tint (0–100)
   * @param visited - 순환 방어용 방문 집합
   * @returns 대표 RGB
   * @throws 없음
   */
  private _resolveRgb(
    name: string,
    localTint: number,
    visited: Set<string>,
  ): { r: number; g: number; b: number } {
    if (visited.has(name) || visited.size >= MAX_RECURSION_DEPTH) {
      return applyTintToRgb(cmykToRgb(this._defaultColor), localTint);
    }
    visited.add(name);
    const entry = this._resolveEntry(name);
    if (!entry) {
      return applyTintToRgb(cmykToRgb(this._defaultColor), localTint);
    }
    if (entry.kind === "base") {
      return applyTintToRgb(this._resolveBaseRgb(name, entry), localTint);
    }
    if (entry.kind === "tint") {
      const effectiveTint = (normalizeTint(entry.tint) * localTint) / 100;
      return this._resolveRgb(entry.parentName, effectiveTint, visited);
    }

    const ordered = this._collectMergedMixedInkComponents(entry, localTint);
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
    const spec = this._resolvePrintSpec(name, options, new Set());
    if (options.applyInkManagerOverrides === true && options.inkManager) {
      return this._applyInkManagerOverridesToSpec(spec, options);
    }
    return spec;
  }

  private _applyInkManagerOverridesToSpec(
    spec: PrintColorSpec,
    options: PrintColorSpecOptions,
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
        if (typeof rawVal.aliasTo === "string" && rawVal.aliasTo.length > 0) entry.aliasTo = rawVal.aliasTo;
        if (typeof rawVal.solidity === "number" && Number.isFinite(rawVal.solidity)) {
          entry.solidity = Math.max(0, Math.min(1, rawVal.solidity));
        }
        if (typeof rawVal.inkType === "string" && VALID_INK_TYPES.has(rawVal.inkType)) {
          entry.inkType = rawVal.inkType as NonNullable<BaseColorSwatch["inkType"]>;
        }
        overrideByPlate.set(plateKey, entry);
      }
    }
    breakPlateAliasCycles(overrideByPlate);

    const forceAllSpotsToProcess = inkManager.allSpotsToProcess === true;
    const resolveSpotAction = (spotName: string): {
      canonicalSpotName: string;
      convertToProcess: boolean;
      targetProcessPlate?: "Cyan" | "Magenta" | "Yellow" | "Black";
      solidityOverride?: number;
      inkTypeOverride?: NonNullable<BaseColorSwatch["inkType"]>;
    } => {
      let current = spotName;
      let convertToProcess = forceAllSpotsToProcess;
      let solidityOverride: number | undefined;
      let inkTypeOverride: NonNullable<BaseColorSwatch["inkType"]> | undefined;
      // WU-P58-07 (A-07): 순환은 visited Set으로 O(N) 확정 차단하고,
      // 비순환 체인은 overrideByPlate.size + 1 상한으로 임의 길이(17+ hop 포함)까지 절단 없이 추적한다.
      const visited = new Set<string>([normalizeSpotPlateKey(current)]);
      const maxHops = overrideByPlate.size + 1;
      for (let hop = 0; hop < maxHops; hop += 1) {
        const ov = overrideByPlate.get(normalizeSpotPlateKey(current));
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
            targetProcessPlate: aliasTo as "Cyan" | "Magenta" | "Yellow" | "Black",
            ...(solidityOverride !== undefined ? { solidityOverride } : {}),
            ...(inkTypeOverride !== undefined ? { inkTypeOverride } : {}),
          };
        }
        if (normalizeSpotColorantName(aliasTo) === null) break;
        const nextPlate = normalizeSpotPlateKey(aliasTo);
        if (visited.has(nextPlate)) break;
        visited.add(nextPlate);
        current = aliasTo;
      }
      return {
        canonicalSpotName: current,
        convertToProcess,
        ...(solidityOverride !== undefined ? { solidityOverride } : {}),
        ...(inkTypeOverride !== undefined ? { inkTypeOverride } : {}),
      };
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

    if (spec.kind === "spot") {
      const action = resolveSpotAction(spec.spotName);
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
        const convertedCmyk = alternateToCmykBytes(spec.alternate, spec.tint);
        // WU-P59-01 (T1-02): 무잉크(CMYK 0,0,0,0 / tint 0 / alternate undefined) 프로세스 변환 시
        // vanishing white overprint를 차단하기 위해 _resolveProcessSpec SSOT에 위임한다.
        // convertedCmyk는 이미 spec.tint가 반영되었으므로 effectiveTint=100, suppressAutoOverprint=true로 호출한다.
        const effectiveOptions: PrintColorSpecOptions =
          options.overprint !== undefined || spec.overprint === undefined
            ? options
            : { ...options, overprint: spec.overprint };
        return this._resolveProcessSpec(convertedCmyk, 100, effectiveOptions, true);
      }
      const nextSolidity = action.solidityOverride ?? spec.solidity;
      const nextInkType = action.inkTypeOverride ?? spec.inkType;
      return {
        ...spec,
        spotName: action.canonicalSpotName,
        ...(nextSolidity !== undefined ? { solidity: nextSolidity } : {}),
        ...(nextInkType !== undefined ? { inkType: nextInkType } : {}),
      };
    }

    // spec.kind === "devicen"
    const merged: MutableDeviceNColorant[] = [];
    const indexByKey = new Map<string, number>();
    const canonicalKeys = new Set<string>();
    const pushColorant = (entry: MutableDeviceNColorant, isCanonical = false): void => {
      mergeDeviceNColorantEntry(merged, indexByKey, entry, canonicalKeys, isCanonical);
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
    for (const col of spec.colorants) {
      if (col.type === "process") {
        pushColorant(col);
        continue;
      }
      const action = resolveSpotAction(col.name);
      if (action.targetProcessPlate !== undefined) {
        pushColorant({ name: action.targetProcessPlate, type: "process", tint: col.tint });
      } else if (action.convertToProcess) {
        pushAlternateAsProcess(col.alternate, col.tint);
      } else {
        const nextSolidity = action.solidityOverride ?? col.solidity;
        const isCanonical =
          normalizeSpotPlateKey(col.name) === normalizeSpotPlateKey(action.canonicalSpotName);
        pushColorant(
          {
            ...col,
            name: action.canonicalSpotName,
            ...(nextSolidity !== undefined ? { solidity: nextSolidity } : {}),
          },
          isCanonical,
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
        !isExactBlack100,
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
   * @param visited - 순환 방어용 방문 집합
   * @returns PrintColorSpec
   * @throws 없음
   */
  private _resolvePrintSpec(
    name: string,
    options: PrintColorSpecOptions,
    visited: Set<string>,
  ): PrintColorSpec {
    const key = this._canonicalizeLookupName(name);
    if (key === SYSTEM_SWATCH_NONE) return { kind: "none" };
    if (key === SYSTEM_SWATCH_PAPER) return { kind: "paper" };

    const visitKey = `name:${key}`;
    if (visited.has(visitKey)) {
      return this._resolveProcessSpec(this._defaultColor, normalizeTint(options.tint), options, true);
    }
    visited.add(visitKey);

    const entry = this._resolveEntry(key);
    if (!entry) {
      const localTint = normalizeTint(options.tint);
      return this._resolveProcessSpec(this._defaultColor, localTint, options, true);
    }

    if (entry.kind === "base") {
      return this._resolveBasePrintSpec(key, entry, normalizeTint(options.tint), options);
    }

    // Note (W4-M2): Authoring/export validation (`validateTintSwatch`) allows only
    // 1-level Base parents; recursive traversal here is strictly a defensive runtime
    // fallback for legacy or corrupted documents.
    if (entry.kind === "tint") {
      const localTint = normalizeTint(options.tint);
      const effectiveTint = (normalizeTint(entry.tint) * localTint) / 100;
      const parent = this._resolveEntry(entry.parentName);
      if (!parent) {
        return this._resolveProcessSpec(this._defaultColor, effectiveTint, options, true);
      }
      if (parent.kind === "base") {
        return this._resolveBasePrintSpec(entry.parentName, parent, effectiveTint, options);
      }
      return this._resolvePrintSpec(entry.parentName, { ...options, tint: effectiveTint }, visited);
    }

    return this._resolveMixedInkPrintSpec(entry, options);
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
      // isSpot() 계약과 4-API 패리티: 앞뒤 공백이 있는 비정규화 키는 별색 판정을 차단한다.
      const normalizedSpotName = this._resolveValidSpotColorantName(name, swatch);
      if (normalizedSpotName === null) {
        return this._resolveProcessSpec(safeCmyk, effectiveTint, options, true);
      }
      return {
        kind: "spot",
        spotName: normalizedSpotName,
        tint: effectiveTint,
        alternate: buildAlternateSpec(swatch),
        ...(swatch.inkType !== undefined ? { inkType: swatch.inkType } : {}),
        ...(swatch.solidity !== undefined ? { solidity: swatch.solidity } : {}),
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
    const addColorant = (colorant: MutableDeviceNColorant): void => {
      mergeDeviceNColorantEntry(colorants, indexByKey, colorant);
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
        addColorant({
          name: normalizedSpotName,
          type: "spot",
          tint: tint * chainTintFactor,
          alternate: buildAlternateSpec(base),
          ...(base.solidity !== undefined ? { solidity: base.solidity } : {}),
        });
      } else if (
        comp.type === "process" &&
        Object.prototype.hasOwnProperty.call(PROCESS_COLORANT_CMYK, comp.name)
      ) {
        addColorant({ name: comp.name, type: "process", tint });
      }
    }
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
      return this._resolveValidSpotColorantName(name, entry) !== null;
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
      return this._resolveValidSpotColorantName(parentName, parent) !== null;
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
    if (!Array.isArray(components)) return false;
    const componentCount = components.length;
    if (componentCount < 1 || componentCount > MAX_DEVICEN_CHANNELS) return false;
    const seenProcessNames = new Set<string>();
    const seenSpotKeys = new Set<string>();
    for (let i = 0; i < componentCount; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(components, i)) return false;
      const comp: unknown = components[i];
      if (!isPlainObjectRecord(comp)) continue;
      const compType = readOwnEnumerableProp(comp, "type");
      const compName = readOwnEnumerableProp(comp, "name");
      if (compType === "process" && typeof compName === "string") {
        if (seenProcessNames.has(compName)) return false;
        seenProcessNames.add(compName);
      } else if (compType === "spot" && typeof compName === "string") {
        const keyPlate = normalizeSpotPlateKey(compName);
        if (seenSpotKeys.has(keyPlate)) return false;
        seenSpotKeys.add(keyPlate);
      }
    }
    return true;
  }

  private _validateMixedInkComponents(components: unknown): boolean {
    if (!Array.isArray(components)) return false;
    const componentCount = components.length;
    if (componentCount < 1 || componentCount > MAX_DEVICEN_CHANNELS) return false;
    const seenNames = new Set<string>();
    const seenSpotKeys = new Set<string>();
    let hasSpot = false;
    for (let i = 0; i < componentCount; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(components, i)) return false;
      const comp: unknown = components[i];
      if (!isPlainObjectRecord(comp)) return false;
      const compName = readOwnEnumerableProp(comp, "name");
      const compType = readOwnEnumerableProp(comp, "type");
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
    return hasSpot;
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
 * 시스템 4종(`[None]`, `[Paper]`, `[Black]`, `[Registration]`)과 예약 리터럴 `"default"`에 한해
 * 앞뒤 공백을 제거해 정규 이름으로 통일한다(`WU-P58-04` exact-match 계약 보존).
 * 커스텀 스와치 키(예: `" SpotA "`)는 원본 문자열을 그대로 반환한다.
 */
export function normalizeReservedLookupName(name: string): string {
  if (typeof name !== "string") return name;
  const trimmed = name.trim();
  if (trimmed !== name && (trimmed === "default" || SYSTEM_SWATCH_NAMES.has(trimmed))) {
    return trimmed;
  }
  return name;
}

/**
 * 일반 객체 동적 키 대입(`out[k] = v`) 시 프로토타입 체인을 오염시킬 수 있는
 * 3대 금지 키(`__proto__`, `constructor`, `prototype`) 또는 비문자열인지 판별한다.
 * 스와치 전용 예약어(`"default"`)는 포함하지 않으므로 프레임 ID·스타일 키·토픽 키 등
 * 일반 객체 복사 방어의 단일 SSOT로 사용한다.
 */
export function isPrototypePollutionKey(key: unknown): boolean {
  if (typeof key !== "string") return true;
  return FORBIDDEN_SWATCH_KEYS.has(key);
}

/**
 * 스와치 맵 키·참조 이름으로 절대 허용되지 않는 금지 키인지 판별하는 단일 SSOT.
 *
 * - 비문자열, 프로토타입 오염 키(`__proto__`, `constructor`, `prototype`),
 *   예약 리터럴 `"default"` 및 앞뒤 공백 변형(`" default "`, `"\tdefault\n"`)을 모두 차단한다.
 * - `ColorResolver.init()`, `keys()`, `has()`, `rawEntry()`, `_resolveEntry()`, `_assertReadyName()`
 *   및 `document-normalize.ts`·`color-references.ts`·`ink-alias.ts`의 모든 스와치 키 필터가
 *   이 단일 함수를 공유하여 적재·열거·조회 간 비대칭 회귀를 구조적으로 방지한다.
 */
export function isForbiddenSwatchKey(key: unknown): boolean {
  if (isPrototypePollutionKey(key)) return true;
  return normalizeReservedLookupName(key as string) === "default";
}

/**
 * 비텍스트 페인트(배경·테두리·직선·대각선·이미지 착색)에서
 * 인쇄 색상/스펙 방출을 생략해야 하는 스와치명인지 판별한다.
 * DOM `resolveShapePaintCssColor`(`P56.1-M-H`)와 1:1 대칭 계약을 유지한다.
 */
export function isSkippableShapePaintColorName(colorName: unknown): boolean {
  if (typeof colorName !== "string") return true;
  const normalized = normalizeReservedLookupName(colorName);
  return normalized.trim() === "" || normalized === SYSTEM_SWATCH_NONE || normalized === "default";
}

/**
 * 텍스트 외곽선 색상명이 명시적 스킵 대상(`[None]` 등)인지 판정한다.
 * 빈 문자열/공백 문자열은 텍스트 외곽선 암묵 `[Black]` 폴백을 보존하기 위해 `false`를 반환한다.
 *
 * @param name - 텍스트 외곽선 색상명 (비문자열 포함 가능)
 * @returns 명시적 스킵 대상이면 `true`, 빈 문자열/비문자열/일반 스와치명이면 `false`
 * @throws 없음
 */
export const isSkippableTextOutlineColorName = (name: string | undefined | null): boolean => {
  if (typeof name !== "string" || name.trim() === "") return false;
  return isSkippableShapePaintColorName(name);
};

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
 * 인쇄 색판에 실제 잉크가 전혀 올라가지 않는 0%-잉크 스펙인지 판별하는 단일 SSOT.
 * - `process`: C=M=Y=K=0
 * - `devicen`: 모든 colorant의 `tint <= 0` (또는 빈 배열)
 * - `WU-P58-05` / `WU-P59-02` vanishing overprint 차단 계약의 Print·DOM 공용 기준이다.
 */
/**
 * 동일 별색 판 충돌 해소 시 결정론적 정렬 비교기 (SSOT).
 * 1순위: NFC 정규화 문자열 우선(`a === a.normalize("NFC")`)
 * 2순위: UTF-16 코드포인트 오름차순(입력 객체 키 삽입 순서에 무관)
 */
export const compareSpotPlateKeys = (a: string, b: string): number => {
  const aNfc = a === a.normalize("NFC") ? 0 : 1;
  const bNfc = b === b.normalize("NFC") ? 0 : 1;
  if (aNfc !== bNfc) return aNfc - bNfc;
  return a < b ? -1 : a > b ? 1 : 0;
};

const isZeroOrNonFiniteInkAmount = (value: number): boolean =>
  !Number.isFinite(value) || value <= 0;

export function isZeroInkPrintColorSpec(spec: PrintColorSpec): boolean {
  if (!spec || typeof spec !== "object") return false;
  if (spec.kind === "process") {
    if (!spec.cmyk || typeof spec.cmyk !== "object") return false;
    return (
      isZeroOrNonFiniteInkAmount(spec.cmyk.c) &&
      isZeroOrNonFiniteInkAmount(spec.cmyk.m) &&
      isZeroOrNonFiniteInkAmount(spec.cmyk.y) &&
      isZeroOrNonFiniteInkAmount(spec.cmyk.k)
    );
  }
  if (spec.kind === "devicen") {
    if (!Array.isArray(spec.colorants)) return false;
    return (
      spec.colorants.length === 0 ||
      spec.colorants.every((c) => c !== null && typeof c === "object" && isZeroOrNonFiniteInkAmount(c.tint))
    );
  }
  return false;
}

/**
 * 텍스트·목록 마커·텍스트 장식선용 스와치 조회 이름을 단일 SSOT로 정규화한다.
 * - 빈/공백 문자열 또는 `"default"`(공백 패딩 포함)는 암묵 기본색 `[Black]`으로 치환한다.
 * - 시스템 4종(`[None]`, `[Paper]`, `[Black]`, `[Registration]`)은 `normalizeReservedLookupName`으로 트림하고,
 *   커스텀 스와치명은 `WU-P58-04` exact-match 계약을 보존하기 위해 미트림 원본을 유지한다.
 */
export function normalizeTextPrintColorName(colorName: unknown): string {
  if (typeof colorName !== "string" || colorName.trim() === "") {
    return SYSTEM_SWATCH_BLACK;
  }
  const normalized = normalizeReservedLookupName(colorName);
  return normalized === "default" ? SYSTEM_SWATCH_BLACK : normalized;
}

/**
 * 텍스트 계열 페인트의 PrintColorSpec을 단일 SSOT로 해석한다.
 * - `colorRegistry` 미준비 시 `undefined`를 반환하며 예외를 던지지 않는다.
 * - 빈 문자열·`"default"`(공백 패딩 포함)는 `[Black]`으로 안전 치환한다.
 */
export function resolveTextPrintColorSpec(
  colorRegistry: { ready?: boolean; getPrintColorSpec?: ColorResolver["getPrintColorSpec"] } | null | undefined,
  colorName: string | undefined,
  options: PrintColorSpecOptions = {},
): PrintColorSpec | undefined {
  if (
    !colorRegistry ||
    colorRegistry.ready === false ||
    typeof colorRegistry.getPrintColorSpec !== "function"
  ) {
    return undefined;
  }
  return colorRegistry.getPrintColorSpec(normalizeTextPrintColorName(colorName), options);
}

/**
 * 텍스트 계열 페인트의 레거시 CMYK 값을 단일 SSOT로 해석한다.
 * - `resolveTextPrintColorSpec`과 동일하게 `normalizeTextPrintColorName`을 공유하여
 *   빈/공백 문자열 및 `"default"`(공백 패딩 포함)를 `[Black]`으로 일관 조회한다.
 * - `colorRegistry`가 없거나 미준비 상태일 때만 `{ ...fallback }` 폴백을 반환한다.
 */
export function resolveTextPrintCmyk(
  colorRegistry: { ready?: boolean; get?: ColorResolver["get"] } | null | undefined,
  colorName: string | undefined,
  fallback: CMYKColor = DEFAULT_COLOR_CMYK,
): CMYKColor {
  if (
    !colorRegistry ||
    colorRegistry.ready === false ||
    typeof colorRegistry.get !== "function"
  ) {
    return { ...fallback };
  }
  return colorRegistry.get(normalizeTextPrintColorName(colorName));
}
