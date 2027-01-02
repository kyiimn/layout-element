/**
 * 공통 별색 엔진 Layer 1 — NFC/NFD·별색 식별자 SSOT.
 *
 * 색판 키 정규화·별색명 검증·예약 스와치 조회명·스킵 판정을 단일 모듈로 통합한다.
 * 상위 색상 해석·잉크 별칭·DOM CSS 유틸·북 스타일 동기화가 모두 이 모듈을
 * 소비하며, DOM/레지스트리 의존은 0건이다.
 *
 * @file src/engine/spot-color/plate-identity.ts
 */

import {
  FORBIDDEN_ALIAS_TARGETS,
  FORBIDDEN_SWATCH_KEYS,
  MAX_PDF_NAME_BYTES,
  PDF_PROCESS_COLORANT_NAMES,
  PDF_RESERVED_SPOT_NAMES,
  SYSTEM_SWATCH_BLACK,
  SYSTEM_SWATCH_NAMES,
  SYSTEM_SWATCH_NONE,
  type InkType,
  type PrintColorSpec,
} from "@/types";
import { isPlainObjectRecord, safeIsArray, safeObjectEntries } from "./safe-record";

/** 문서 스와치 맵 원본 키 (미트림·원본 대소문자 보존). */
export type ExactSwatchKey = string;
/** NFC + trim + lowercase 정규화된 인쇄 판 동치성 키. */
export type SpotPlateKey = string;
/** PDF Name 제약을 통과한 유효 별색 Colorant 이름. */
export type PdfColorantName = string;
/** 예약 시스템 스와치 조회 이름 (`[None]`, `[Paper]`, `[Black]`, `[Registration]`, `default`). */
export type ReservedSwatchName = string;

const RESERVED_SPOT_NAMES_LOWER: ReadonlySet<string> = new Set(
  [...PDF_RESERVED_SPOT_NAMES].map((name) => name.toLowerCase()),
);
const PROCESS_COLORANT_NAMES_LOWER: ReadonlySet<string> = new Set(
  [...PDF_PROCESS_COLORANT_NAMES].map((name) => name.toLowerCase()),
);
const SYSTEM_SWATCH_CANONICAL_BY_LOWER: ReadonlyMap<string, string> = new Map(
  [...SYSTEM_SWATCH_NAMES].map((name) => [name.toLowerCase(), name]),
);

/** PDF ink type(`/MixingHints` `/InkType`) 허용 값 단일 SSOT. */
export const VALID_INK_TYPES: ReadonlySet<InkType> = new Set<InkType>([
  "normal",
  "opaque",
  "opaque-ignore",
  "transparent",
]);

/**
 * 값이 허용된 PDF ink type인지 판별한다.
 *
 * @param value - 검사할 값
 * @returns 유효한 `InkType`이면 `true`
 * @throws 없음
 */
export const isValidInkType = (value: unknown): value is InkType =>
  typeof value === "string" && VALID_INK_TYPES.has(value as InkType);

// Note (W2-L2): Remaining ISO 32000-1 Table 2 delimiters `( ) < > [ ] { } %` and
// internal spaces are intentionally allowed here and escaped as `#XX` by
// `encodePdfSpotName` when serialized to a PDF Name token.
export const INVALID_SPOT_NAME_CHAR_RE = /[\x00-\x1F\x7F/#]/;

const UTF8_ENCODER = new TextEncoder();

/**
 * 문자열이 이미 NFC 정규화 형태인지 판정한다.
 *
 * @param value - 검사할 문자열
 * @returns NFC 정규화 형태이면 `true`, 비문자열이거나 NFD이면 `false`
 * @throws 없음
 */
export const isNfcCanonical = (value: string): boolean =>
  typeof value === "string" && value === value.normalize("NFC");

/**
 * 문자열을 NFC 정규화 형태로 변환한다.
 *
 * @param value - 변환할 문자열
 * @returns NFC 정규화된 문자열, 비문자열이면 빈 문자열
 * @throws 없음
 */
export const toNfcCanonical = (value: string): string =>
  typeof value === "string" ? value.normalize("NFC") : "";

/**
 * 문자열에 lone UTF-16 surrogate가 포함되어 있는지 판정한다.
 *
 * @param value - 검사할 문자열
 * @returns lone surrogate가 있으면 `true`
 * @throws 없음
 */
export const hasLoneUtf16Surrogate = (value: string): boolean => {
  if (typeof value !== "string") return false;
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

/**
 * 문자열의 UTF-8 인코딩 바이트 길이를 반환한다.
 *
 * @param rawName - 바이트 길이를 측정할 문자열
 * @returns UTF-8 바이트 길이
 * @throws 없음
 */
export const getPdfNameInternalByteLength = (rawName: string): number => {
  if (typeof rawName !== "string") return 0;
  return UTF8_ENCODER.encode(rawName).byteLength;
};

/**
 * 문자열에 제어문자(`\x00`–`\x1F`, `\x7F`)가 포함되어 있는지 판정한다.
 *
 * @param value - 검사할 문자열
 * @returns 제어문자가 있으면 `true`
 * @throws 없음
 */
export const hasControlChar = (value: string): boolean => {
  if (typeof value !== "string") return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

/**
 * 예약 스와치·프로토타입 오염 키를 제외한 유효한 식별자 문자열인지 판정한다.
 *
 * @param value - 검사할 값
 * @returns 유효한 식별자 문자열이면 `true`
 * @throws 없음
 */
export const isValidIdentifierString = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value === value.trim() &&
  !isForbiddenSwatchKey(value) &&
  !hasControlChar(value) &&
  !hasLoneUtf16Surrogate(value);

/**
 * 스와치 엔트리의 유효 별색명(`spotName`) 또는 폴백 이름을 반환한다.
 *
 * @param spotName - 엔트리에 선언된 `spotName`
 * @param fallbackName - `spotName` 미지정 시 사용할 폴백 이름
 * @returns 유효한 이름 또는 `undefined`
 * @throws 없음
 */
export const resolveEffectiveSpotName = (spotName: unknown, fallbackName: string): string | undefined =>
  spotName !== undefined ? (typeof spotName === "string" ? spotName : undefined) : fallbackName;

/**
 * 별색 판 동치성 키를 산출한다 (NFC + trim + lowercase).
 *
 * @param name - 원본 별색명
 * @returns 정규화된 판 키
 * @throws 없음
 */
export const normalizeSpotPlateKey = (name: string): SpotPlateKey =>
  toNfcCanonical(name).trim().toLowerCase();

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
const SYSTEM_SWATCH_NAMES_LOWER: ReadonlySet<string> = new Set(
  Array.from(SYSTEM_SWATCH_NAMES, (s) => s.toLowerCase()),
);

/**
 * 예약어 `"default"`(대소문자 및 앞뒤 공백 무시) 여부를 판별하는 단일 SSOT.
 *
 * @param name - 검사할 문자열
 * @returns `"default"` 계열이면 `true`
 * @throws 없음
 */
export const isDefaultSwatchAlias = (name: unknown): boolean =>
  typeof name === "string" && name.trim().toLowerCase() === "default";

/**
 * 시스템 예약 스와치 4종(`[None]`, `[Paper]`, `[Black]`, `[Registration]`)과
 * 대소문자·공백 무시 기준으로 충돌하는지 판별하는 단일 SSOT.
 *
 * @param name - 검사할 문자열
 * @returns 시스템 스와치 4종(대소문자 무시)이면 `true`
 * @throws 없음
 */
export const isSystemSwatchNameInsensitive = (name: unknown): boolean =>
  typeof name === "string" && SYSTEM_SWATCH_NAMES_LOWER.has(name.trim().toLowerCase());

export const normalizeSpotColorantName = (raw: string | undefined): PdfColorantName | null => {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || raw !== trimmed) return null;
  if (isForbiddenSwatchKey(raw)) return null;
  if (isSystemSwatchNameInsensitive(raw)) return null;
  if (INVALID_SPOT_NAME_CHAR_RE.test(trimmed) || hasLoneUtf16Surrogate(raw)) return null;
  if (getPdfNameInternalByteLength(trimmed) > MAX_PDF_NAME_BYTES) return null;
  if (isReservedSpotColorantName(trimmed)) return null;
  return trimmed;
};

/**
 * PDF 예약 별색명(`All`, `None`) 또는 프로세스 원판명 여부를 판정한다.
 *
 * @param name - 검사할 별색명
 * @returns 예약/프로세스 원판명이면 `true`
 * @throws 없음
 */
export const isReservedSpotColorantName = (name: string): boolean => {
  if (typeof name !== "string") return false;
  const lower = name.trim().toLowerCase();
  return RESERVED_SPOT_NAMES_LOWER.has(lower) || PROCESS_COLORANT_NAMES_LOWER.has(lower);
};

/**
 * Validates an `inkManager.inks` map key.
 * Allows exact PDF process colorants (`Cyan`, `Magenta`, `Yellow`, `Black`)
 * for printingOrder/solidity overrides, and otherwise requires a valid
 * non-system, non-reserved, non-forbidden identifier within PDF Name byte limits.
 *
 * @param key - 검사할 잉크 관리 키
 * @returns 유효한 키이면 `true`
 * @throws 없음
 */
export const isValidInkManagerKey = (key: string): boolean => {
  if (isForbiddenSwatchKey(key)) return false;
  if (!isValidIdentifierString(key)) return false;
  if (INVALID_SPOT_NAME_CHAR_RE.test(key)) return false;
  if (getPdfNameInternalByteLength(key) > MAX_PDF_NAME_BYTES) return false;
  if (isSystemSwatchNameInsensitive(key)) return false;
  if (PDF_PROCESS_COLORANT_NAMES.has(key)) return true;
  return !isReservedSpotColorantName(key);
};

/**
 * `inkManager.inks[k].aliasTo` 대상 이름이 허용되는지 판정하는 단일 SSOT.
 * 정확한 PDF 프로세스 원판명 또는 유효한 PDF 별색 원판명만 허용한다.
 *
 * @param name - 검증할 별칭 대상 이름
 * @returns 유효한 별칭 대상이면 `true`
 * @throws 없음
 * @example
 * ```ts
 * isValidInkAliasTargetName("Cyan"); // true
 * isValidInkAliasTargetName("[None]"); // false
 * ```
 */
export const isValidInkAliasTargetName = (name: string): boolean => {
  if (isForbiddenSwatchKey(name)) return false;
  if (!isValidIdentifierString(name)) return false;
  if (FORBIDDEN_ALIAS_TARGETS.has(name)) return false;
  return PDF_PROCESS_COLORANT_NAMES.has(name) || normalizeSpotColorantName(name) !== null;
};

/**
 * 시스템 4종(`[None]`, `[Paper]`, `[Black]`, `[Registration]`)과 예약 리터럴 `"default"`에 한해
 * 앞뒤 공백을 제거해 정규 이름으로 통일한다(`WU-P58-04` exact-match 계약 보존).
 * 커스텀 스와치 키(예: `" SpotA "`)는 원본 문자열을 그대로 반환한다.
 *
 * @param name - 정규화할 조회 이름
 * @returns 정규화된 조회 이름
 * @throws 없음
 */
export function normalizeReservedLookupName(name: string): ReservedSwatchName {
  if (typeof name !== "string") return name;
  const trimmed = name.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "default") {
    return "default";
  }
  const canonicalSystem = SYSTEM_SWATCH_CANONICAL_BY_LOWER.get(lower);
  if (canonicalSystem !== undefined) {
    return canonicalSystem;
  }
  return name;
}

/**
 * 색상 이름 조회 전 공백/예약 스와치 정규화를 수행한다.
 * 빈/공백 문자열은 빈 문자열을 반환하고, 나머지는 `normalizeReservedLookupName`에 위임한다.
 *
 * @param raw - 원본 색상 이름
 * @returns 정규화된 조회 이름
 * @throws 없음
 */
export const normalizeLookupColorName = (raw: string): string => {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  return normalizeReservedLookupName(raw);
};

/**
 * 일반 객체 동적 키 대입(`out[k] = v`) 시 프로토타입 체인을 오염시킬 수 있는
 * 3대 금지 키(`__proto__`, `constructor`, `prototype`) 또는 비문자열인지 판별한다.
 * 스와치 전용 예약어(`"default"`)는 포함하지 않으므로 프레임 ID·스타일 키·토픽 키 등
 * 일반 객체 복사 방어의 단일 SSOT로 사용한다.
 *
 * @param key - 검사할 키
 * @returns 금지 키이거나 비문자열이면 `true`
 * @throws 없음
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
 *
 * @param key - 검사할 키
 * @returns 금지 키이면 `true`
 * @throws 없음
 */
export function isForbiddenSwatchKey(key: unknown): boolean {
  if (isPrototypePollutionKey(key)) return true;
  return isDefaultSwatchAlias(key);
}

/**
 * 비텍스트 페인트(배경·테두리·직선·대각선·이미지 착색)에서
 * 인쇄 색상/스펙 방출을 생략해야 하는 스와치명인지 판별한다.
 * DOM `resolveShapePaintCssColor`(`P56.1-M-H`)와 1:1 대칭 계약을 유지한다.
 *
 * @param colorName - 검사할 색상명
 * @returns 스킵 대상이면 `true`
 * @throws 없음
 */
export function isSkippableShapePaintColorName(colorName: unknown): boolean {
  if (typeof colorName !== "string") return true;
  if (isForbiddenSwatchKey(colorName) || isForbiddenSwatchKey(colorName.trim())) return true;
  const normalized = normalizeReservedLookupName(colorName);
  return normalized.trim() === "" || normalized === SYSTEM_SWATCH_NONE || isDefaultSwatchAlias(normalized);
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
 * 암시적 `[Black]` 폴백을 갖는 텍스트 계열 페인트(본문·외곽선·밑줄·취소선·각주/단구분선)에서
 * 명시적 스킵 대상(`[None]`, 금지 키 등)인지 판정한다.
 * 빈 문자열·공백·`"default"`·null/undefined는 암시적 `[Black]`(가시)이므로 `false`를 반환한다.
 *
 * @param name - 텍스트 계열 페인트 색상명
 * @returns 명시적 스킵 대상이면 `true`, 암시적 `[Black]` 폴백 대상이면 `false`
 * @throws 없음
 * @example
 * ```ts
 * isSkippableImplicitBlackPaintColorName(""); // false
 * isSkippableImplicitBlackPaintColorName("default"); // false
 * isSkippableImplicitBlackPaintColorName("[None]"); // true
 * ```
 */
export const isSkippableImplicitBlackPaintColorName = (
  name: string | undefined | null,
): boolean => {
  if (typeof name !== "string") return false;
  const trimmed = name.trim();
  if (trimmed === "" || isDefaultSwatchAlias(trimmed)) return false;
  return isSkippableShapePaintColorName(name);
};

/**
 * 빈 문자열·공백·예약어 `"default"`(대소문자/공백 무시)를 암묵 `[Black]`으로 정규화하고,
 * 그 외 커스텀 스와치는 exact-match 계약을 보존하기 위해 정규화된 조회명을 반환한다.
 *
 * @param raw - 원본 색상명 (미지정 가능)
 * @returns 유효 색상 조회명 (최소 `SYSTEM_SWATCH_BLACK`)
 * @throws 없음
 */
export const resolveImplicitBlackColorName = (raw: string | undefined | null): string => {
  if (typeof raw !== "string") return SYSTEM_SWATCH_BLACK;
  const lookup = normalizeLookupColorName(raw);
  if (lookup === "" || isDefaultSwatchAlias(lookup)) return SYSTEM_SWATCH_BLACK;
  return lookup;
};

/**
 * 텍스트·목록 마커·텍스트 장식선용 스와치 조회 이름을 단일 SSOT로 정규화한다.
 * - 빈/공백 문자열 또는 `"default"`(공백 패딩 포함)는 암묵 기본색 `[Black]`으로 치환한다.
 * - 시스템 4종(`[None]`, `[Paper]`, `[Black]`, `[Registration]`)은 `normalizeReservedLookupName`으로 트림하고,
 *   커스텀 스와치명은 `WU-P58-04` exact-match 계약을 보존하기 위해 미트림 원본을 유지한다.
 *
 * @param colorName - 원본 색상명
 * @returns 정규화된 텍스트 인쇄 색상명
 * @throws 없음
 */
export function normalizeTextPrintColorName(colorName: unknown): string {
  if (typeof colorName !== "string" || colorName.trim() === "") {
    return SYSTEM_SWATCH_BLACK;
  }
  const normalized = normalizeReservedLookupName(colorName);
  return isDefaultSwatchAlias(normalized) ? SYSTEM_SWATCH_BLACK : normalized;
}

/**
 * 동일 별색 판 충돌 해소 시 결정론적 정렬 비교기 (SSOT).
 * 1순위: NFC 정규화 문자열 우선(`isNfcCanonical`)
 * 2순위: UTF-16 코드포인트 오름차순(입력 객체 키 삽입 순서에 무관)
 *
 * @param a - 비교할 첫 번째 키
 * @param b - 비교할 두 번째 키
 * @returns 정렬 비교 결과 (`-1` | `0` | `1`)
 * @throws 없음
 */
export const compareSpotPlateKeys = (a: string, b: string): number => {
  const aNfc = isNfcCanonical(a) ? 0 : 1;
  const bNfc = isNfcCanonical(b) ? 0 : 1;
  if (aNfc !== bNfc) return aNfc - bNfc;
  return a < b ? -1 : a > b ? 1 : 0;
};

/**
 * `[key, entry]` 목록을 NFC 우선 + UTF-16 코드포인트 오름차순으로 정렬한다.
 *
 * @param entries - 정렬할 `[key, entry]` 튜플 목록
 * @returns 정렬된 `{ name, entry }` 목록
 * @throws 없음
 */
export const orderEntriesNfcFirst = <T>(
  entries: readonly [string, T][],
): Array<{ name: string; entry: T }> =>
  entries
    .map(([name, entry]) => ({ name, entry }))
    .sort((a, b) => compareSpotPlateKeys(a.name, b.name));

/** `indexColorsByEffectivePlate`가 반환하는 색판 인덱스 엔트리. */
export interface IndexedPlateColorEntry<TEntry = unknown> {
  readonly key: string;
  readonly entry: TEntry;
  readonly effectivePlateName: string;
  readonly isCustomSpot: boolean;
}

/**
 * `doc.colors`를 정규화된 판 키(`normalizeSpotPlateKey`)로 인덱싱한다.
 * - NFC 키 우선 정렬(`orderEntriesNfcFirst`)을 적용한다.
 * - 커스텀 별색(`isCustomSpot`)은 스와치 키와 유효 별색명(`effectiveSpotName`) 판 키 모두에 등록하되,
 *   동일 판 키에서 커스텀 별색이 비별색(프로세스 등)보다 우선한다.
 *
 * @param colors - 문서 색상 셋(`doc.colors`)
 * @param inspectEntry - 각 스와치의 커스텀 별색 여부와 유효 별색명을 판정하는 콜백
 * @returns 정규화 판 키 → 색판 인덱스 엔트리 맵
 * @throws 없음
 * @example
 * ```ts
 * const index = indexColorsByEffectivePlate(colors, (key, entry) => ({
 *   isCustomSpot: entry.kind === "base" && entry.colorType === "spot",
 *   effectiveSpotName: entry.spotName ?? key,
 * }));
 * ```
 */
export function indexColorsByEffectivePlate<TEntry>(
  colors: Readonly<Record<string, TEntry>> | undefined,
  inspectEntry: (key: string, entry: TEntry) => { isCustomSpot: boolean; effectiveSpotName?: string },
): Map<string, IndexedPlateColorEntry<TEntry>> {
  const index = new Map<string, IndexedPlateColorEntry<TEntry>>();
  if (!isPlainObjectRecord(colors)) return index;
  const entries = safeObjectEntries(colors) as Array<[string, TEntry]>;
  for (const { name: key, entry } of orderEntriesNfcFirst(entries)) {
    let info: { isCustomSpot: boolean; effectiveSpotName?: string };
    try {
      info = inspectEntry(key, entry);
    } catch {
      continue;
    }
    if (!info || typeof info !== "object") continue;
    if (info.isCustomSpot) {
      const effectivePlateName = info.effectiveSpotName ?? key;
      const spotPlateKey = normalizeSpotPlateKey(effectivePlateName);
      const existingSpot = index.get(spotPlateKey);
      if (existingSpot === undefined || !existingSpot.isCustomSpot) {
        index.set(spotPlateKey, { key, entry, effectivePlateName, isCustomSpot: true });
      }
      const keyPlateKey = normalizeSpotPlateKey(key);
      if (keyPlateKey !== spotPlateKey) {
        const existingKey = index.get(keyPlateKey);
        if (existingKey === undefined || !existingKey.isCustomSpot) {
          index.set(keyPlateKey, { key, entry, effectivePlateName, isCustomSpot: true });
        }
      }
    } else {
      const keyPlateKey = normalizeSpotPlateKey(key);
      if (!index.has(keyPlateKey)) {
        index.set(keyPlateKey, {
          key,
          entry,
          effectivePlateName: key,
          isCustomSpot: false,
        });
      }
    }
  }
  return index;
}

const isZeroOrNonFiniteInkAmount = (value: number): boolean =>
  !Number.isFinite(value) || value <= 0;

/**
 * 인쇄 색판에 실제 잉크가 전혀 올라가지 않는 0%-잉크 스펙인지 판별하는 단일 SSOT.
 * - `process`: C=M=Y=K=0
 * - `devicen`: 모든 colorant의 `tint <= 0` (또는 빈 배열)
 * - `WU-P58-05` / `WU-P59-02` vanishing overprint 차단 계약의 Print·DOM 공용 기준이다.
 *
 * @param spec - 검사할 인쇄 색상 스펙
 * @returns 0%-잉크이면 `true`
 * @throws 없음
 */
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
    if (!safeIsArray(spec.colorants)) return false;
    return (
      spec.colorants.length === 0 ||
      spec.colorants.every((c) => c !== null && typeof c === "object" && isZeroOrNonFiniteInkAmount(c.tint))
    );
  }
  return false;
}

/**
 * 두 잉크/스와치 이름이 NFC + trim + lowercase 정규화 기준으로
 * 같은 인쇄 판을 가리키는지 판정한다.
 *
 * @param a - 첫 번째 이름
 * @param b - 두 번째 이름
 * @returns 같은 판이면 `true`, 비문자열이거나 빈 문자열로 수렴하면 `false`
 * @throws 없음
 */
export const isSameInkPlate = (a: string, b: string): boolean => {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const plateA = normalizeSpotPlateKey(a);
  const plateB = normalizeSpotPlateKey(b);
  if (plateA === "" || plateB === "") return false;
  return plateA === plateB;
};
