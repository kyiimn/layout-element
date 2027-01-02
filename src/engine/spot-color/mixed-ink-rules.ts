/**
 * 공통 별색 엔진 — 혼합 잉크·그룹·잉크 별칭 대상 판정 순수 SSOT.
 *
 * `book-sync.ts`, `document-normalize.ts`, `color-references.ts`, `color-resolver.ts`가
 * 공유하는 3대 규칙(컴포넌트 판별 병합, 그룹 식별자/잉크 2-pass 중복 제거,
 * `inkManager.inks[*].aliasTo` 프로세스 판 우선 허용)을 단일 모듈로 통합한다.
 * 순환 참조를 방지하기 위해 하위 계층(`@/types`, `./plate-identity`, `./safe-record`, `../tint`)에만 의존한다.
 *
 * @file src/engine/spot-color/mixed-ink-rules.ts
 */

import {
  PDF_PROCESS_COLORANT_NAMES,
  type CMYKColorSet,
  type ColorSwatchEntry,
  type MixedInkComponent,
  type MixedInkGroupDef,
} from "@/types";
import { clampTintPercent } from "../tint";
import {
  compareSpotPlateKeys,
  isValidIdentifierString,
  normalizeSpotPlateKey,
} from "./plate-identity";
import {
  isPlainObjectRecord,
  safeIsArray,
  safeReadProp,
  safeShallowClonePlainRecord,
} from "./safe-record";

type MixedInkGroupInk = MixedInkGroupDef["inks"][number];

/**
 * 감산 잉크 커버리지 합성 (`100 * (1 - (1 - a) * (1 - b))`, 단위: %).
 *
 * `clampTintPercent` 계약을 공유하므로 비유한값(`NaN`/`Infinity`)은 `0`으로 처리되고
 * `[0, 100]` 범위로 클램프된다. 부동소수 정밀도를 보존한다 (`WU-P58-07` A-08).
 *
 * @param existingTint - 기존 농도 (0–100)
 * @param addedTint - 추가 농도 (0–100)
 * @returns 합성된 농도 (0–100)
 * @throws 없음
 * @example
 * ```ts
 * combineSubtractiveTintPercent(40, 30); // 58
 * ```
 */
export const combineSubtractiveTintPercent = (
  existingTint: number,
  addedTint: number,
): number => {
  const a = clampTintPercent(existingTint) / 100;
  const b = clampTintPercent(addedTint) / 100;
  return 100 * (1 - (1 - a) * (1 - b));
};

/**
 * 혼합 잉크 컴포넌트 목록을 물리 색판(`process:<name>` / `spot:<plateKey>`) 기준으로 병합한다.
 * - 중복 등장하는 동일 색판 컴포넌트는 감산 잉크 합성 공식(`100 * (1 - (1 - a/100) * (1 - b/100))`)으로 축약한다.
 * - 첫 등장 순서를 보존한다.
 *
 * @param components - 병합할 혼합 잉크 컴포넌트 배열
 * @param resolvePlateKey - 선택적 별색 판 키 해석기 (미지정 시 `normalizeSpotPlateKey(comp.name)`)
 * @returns 중복이 병합된 새 컴포넌트 배열
 * @throws 없음
 */
export const mergeMixedInkComponentsByPlate = (
  components: ReadonlyArray<MixedInkComponent>,
  resolvePlateKey?: (comp: MixedInkComponent) => string,
): MixedInkComponent[] => {
  const merged: MixedInkComponent[] = [];
  if (!safeIsArray(components)) return merged;
  let keys: string[];
  try {
    keys = Object.keys(components);
  } catch {
    return merged;
  }
  const validIndices: number[] = [];
  for (const key of keys) {
    const idx = Number(key);
    if (!Number.isInteger(idx) || idx < 0 || String(idx) !== key) continue;
    validIndices.push(idx);
  }
  validIndices.sort((a, b) => a - b);

  const indexByKey = new Map<string, number>();
  for (const idx of validIndices) {
    let comp: unknown;
    try {
      comp = (components as Readonly<Record<number, unknown>>)[idx];
    } catch {
      continue;
    }
    if (comp === undefined) {
      merged.push(undefined as unknown as MixedInkComponent);
      continue;
    }
    if (!isPlainObjectRecord(comp)) continue;
    const type = safeReadProp(comp, "type");
    const name = safeReadProp(comp, "name");
    const rawTint = safeReadProp(comp, "tint");
    if (type !== "process" && type !== "spot") continue;
    if (typeof name !== "string" || name.trim() === "") continue;
    const base = safeShallowClonePlainRecord(comp, "skip");
    if (base === undefined) continue;
    const normalizedTint = clampTintPercent(rawTint as number | undefined | null);
    const candidate = { ...base, type, name, tint: normalizedTint } as MixedInkComponent;
    let plateKey: string;
    try {
      plateKey = resolvePlateKey ? resolvePlateKey(candidate) : normalizeSpotPlateKey(name);
    } catch {
      plateKey = normalizeSpotPlateKey(name);
    }
    if (typeof plateKey !== "string") plateKey = normalizeSpotPlateKey(name);
    const key = type === "process" ? `process:${name}` : `spot:${plateKey}`;
    const existingIdx = indexByKey.get(key);
    if (existingIdx !== undefined) {
      const existing = merged[existingIdx]!;
      merged[existingIdx] = {
        ...existing,
        tint: combineSubtractiveTintPercent(existing.tint, normalizedTint),
      };
      continue;
    }
    indexByKey.set(key, merged.length);
    merged.push(candidate);
  }

  return merged;
};

/**
 * 혼합 잉크 그룹 정의의 `id`와 `name` 식별자를 단일 SSOT 규칙으로 검증한다.
 * 빈 문자열·공백 전용·`__proto__`·제어문자 등을 모두 거부한다.
 *
 * @param group - 검사할 그룹 후보 객체
 * @returns 유효한 `{ id, name }` 또는 유효하지 않으면 `undefined`
 * @throws 없음
 */
export const normalizeMixedInkGroupIdentity = (
  group: unknown,
): { id: string; name: string } | undefined => {
  if (!isPlainObjectRecord(group)) return undefined;
  const id = safeReadProp(group, "id");
  const name = safeReadProp(group, "name");
  if (!isValidIdentifierString(id) || !isValidIdentifierString(name)) {
    return undefined;
  }
  return { id, name };
};

export type DeduplicateMixedInkGroupInksOptions = {
  /**
   * 별색에서 프로세스 판으로 치환된 항목의 원본 배열 인덱스 집합.
   * 치환 결과가 기존 프로세스 잉크와 같은 이름(예: `"Black"`)이 되어도 인덱스로
   * 100% 구분해, 배열 순서와 무관하게 기존 프로세스 잉크의 램프
   * (`initialPct`/`repeat`/`incrementPct`)를 보존한다 (`R-4`).
   */
  replacedIndices?: ReadonlySet<number>;
  /** 선택적 별색 물리 판 키 해석기 (미지정 시 `normalizeSpotPlateKey(ink.name)`). */
  resolvePlateKey?: (ink: MixedInkGroupInk) => string;
};

/**
 * 혼합 잉크 그룹 `inks` 배열을 2-Pass 순서 독립 방식으로 중복 제거한다.
 *
 * - Pass 1: 치환되지 않은 기존 프로세스 잉크의 `name` 집합을 수집한다.
 * - Pass 2: 기존 프로세스 잉크를 항상 우선 보존하고, 치환된 프로세스 잉크는
 *   동명 기존 프로세스 잉크가 없을 때만 1회 채택한다. 별색 잉크는 물리 판 키
 *   (`resolvePlateKey` 또는 `normalizeSpotPlateKey`) 기준으로 중복 제거한다.
 *
 * `replacedIndices`는 이름이 아닌 인덱스 기반 계약이다 — 치환 결과 이름(`"Black"`)이
 * 기존 프로세스 잉크와 겹칠 때 이름 집합으로 판정하면 기존 램프를 덮어쓰는 회귀(`VA-01`)가
 * 발생하므로 반드시 원본 배열 인덱스로 구분한다.
 *
 * @param inks - 정규화할 잉크 항목 목록
 * @param options - 치환 인덱스 집합·물리 판 키 해석기 옵션
 * @returns 중복이 제거된 새 잉크 배열
 * @throws 없음
 * @example
 * ```ts
 * const deduped = deduplicateMixedInkGroupInks(
 *   [convertedBlack, existingBlack, spotA],
 *   { replacedIndices: new Set([0]) },
 * );
 * // existingBlack 의 램프가 보존된다.
 * ```
 */
export const deduplicateMixedInkGroupInks = (
  inks: ReadonlyArray<MixedInkGroupInk>,
  options?: DeduplicateMixedInkGroupInksOptions,
): MixedInkGroupInk[] => {
  const replacedIndices = options?.replacedIndices;
  const resolvePlateKey = options?.resolvePlateKey;

  if (!safeIsArray(inks)) return [];

  let keys: string[];
  try {
    keys = Object.keys(inks);
  } catch {
    return [];
  }
  const validIndices: number[] = [];
  for (const key of keys) {
    const idx = Number(key);
    if (!Number.isInteger(idx) || idx < 0 || String(idx) !== key) continue;
    validIndices.push(idx);
  }
  validIndices.sort((a, b) => a - b);

  const readInk = (idx: number): MixedInkGroupInk | undefined => {
    let ink: unknown;
    try {
      ink = (inks as Readonly<Record<number, unknown>>)[idx];
    } catch {
      return undefined;
    }
    if (!ink || typeof ink !== "object") return undefined;
    return ink as MixedInkGroupInk;
  };
  const readType = (ink: object): unknown => safeReadProp(ink, "type");
  const readName = (ink: object): unknown => safeReadProp(ink, "name");

  // Pass 1: 기존(비치환) 프로세스 잉크 이름 수집
  const existingProcessNames = new Set<string>();
  for (const i of validIndices) {
    const ink = readInk(i);
    if (ink === undefined) continue;
    if (readType(ink) === "process" && replacedIndices?.has(i) !== true) {
      const name = readName(ink);
      if (typeof name === "string") existingProcessNames.add(name);
    }
  }

  // Pass 2: 기존 프로세스 잉크 우선 보존, 치환 프로세스 잉크 및 별색 중복 제거 (NFC 우선)
  const deduped: MixedInkGroupInk[] = [];
  const seenProcess = new Set<string>();
  const spotIndexByPlate = new Map<string, number>();

  for (const i of validIndices) {
    const ink = readInk(i);
    if (ink === undefined) continue;
    const isReplaced = replacedIndices?.has(i) === true;
    const type = readType(ink);
    const name = readName(ink);
    if (type === "process") {
      if (typeof name !== "string") continue;
      if (isReplaced && existingProcessNames.has(name)) continue;
      if (seenProcess.has(name)) continue;
      seenProcess.add(name);
      deduped.push(ink);
      continue;
    }
    if (type !== "spot") continue;
    if (typeof name !== "string") continue;
    let plateKey: string;
    try {
      plateKey = resolvePlateKey ? resolvePlateKey(ink) : normalizeSpotPlateKey(name);
    } catch {
      plateKey = normalizeSpotPlateKey(name);
    }
    if (typeof plateKey !== "string") plateKey = normalizeSpotPlateKey(name);
    const existingIdx = spotIndexByPlate.get(plateKey);
    if (existingIdx !== undefined) {
      const existingInk = deduped[existingIdx]!;
      const existingName = readName(existingInk);
      if (typeof existingName === "string" && compareSpotPlateKeys(name, existingName) < 0) {
        deduped[existingIdx] = ink;
      }
      continue;
    }
    spotIndexByPlate.set(plateKey, deduped.length);
    deduped.push(ink);
  }

  return deduped;
};

export type InkAliasTargetContext = {
  /** 유효 별색 정의 존재 여부를 판별하기 위한 색상 맵(선택). */
  colors?: CMYKColorSet | undefined;
  /** 문서 정규화 시 드롭된 스와치의 판 키 집합. */
  droppedPlateKeys?: ReadonlySet<string> | undefined;
  /** 북 동기화 시 삭제된 mixed-ink 스와치의 판 키 집합. */
  deletedMixedPlateKeys?: ReadonlySet<string> | undefined;
  /** 북 동기화 시 강등된 별색 스와치의 판 키 집합. */
  demotedSpotPlateKeys?: ReadonlySet<string> | undefined;
  /** 판 키 기준으로 색상 맵에 정의되어 있는지 여부를 알리는 집합(선택). */
  definedPlateKeys?: ReadonlySet<string> | undefined;
  /** 판 키 기준으로 유효한 커스텀 별색인지 여부를 알리는 집합(선택). */
  validPlateKeys?: ReadonlySet<string> | undefined;
  /** `matchedColor`가 있을 때 유효 커스텀 별색 스와치인지 검증하는 콜백. */
  isValidCustomSpot: (key: string, entry: ColorSwatchEntry) => boolean;
  /** 판 키로 매칭된 색상 맵 엔트리(있을 때만 전달). */
  matchedColor?: { key: string; entry: ColorSwatchEntry } | undefined;
};

/**
 * `inkManager.inks[*].aliasTo` 대상이 유효한지 판정하는 단일 SSOT.
 *
 * - **프로세스 판 최우선 규칙 (`P2B-03`)**: `"Cyan"`, `"Magenta"`, `"Yellow"`, `"Black"`은
 *   문서 `colors`에 동명의 손상 커스텀 스와치가 있어 드롭/강등되었더라도 PDF 물리 프로세스 판으로 항상 허용한다.
 * - 프로세스 판이 아닌 경우에만 `droppedPlateKeys`/`deletedMixedPlateKeys`/`demotedSpotPlateKeys` 차단 및
 *   커스텀 별색 유효성(`isValidCustomSpot` / `validPlateKeys`)을 검증한다.
 *
 * @param rawAliasTo - 검증할 별칭 대상 이름
 * @param context - 문서 색상 맵 및 드롭/강등 판 키 컨텍스트
 * @returns 유효한 별칭 대상이면 `true`
 * @throws 없음
 */
export const isAllowedInkAliasTarget = (
  rawAliasTo: string,
  context: InkAliasTargetContext,
): boolean => {
  if (typeof rawAliasTo !== "string" || rawAliasTo === "") return false;
  if (PDF_PROCESS_COLORANT_NAMES.has(rawAliasTo)) {
    return true;
  }
  const aliasPlate = normalizeSpotPlateKey(rawAliasTo);
  if (context.deletedMixedPlateKeys?.has(aliasPlate)) return false;
  if (context.demotedSpotPlateKeys?.has(aliasPlate)) return false;

  if (context.droppedPlateKeys?.has(aliasPlate) && context.matchedColor === undefined) {
    return false;
  }

  if (context.validPlateKeys !== undefined) {
    const isExplicitlyDefined = Boolean(context.definedPlateKeys?.has(aliasPlate));
    return !isExplicitlyDefined || context.validPlateKeys.has(aliasPlate);
  }

  if (context.colors === undefined || context.matchedColor === undefined) {
    return true;
  }

  return context.isValidCustomSpot(context.matchedColor.key, context.matchedColor.entry);
};
