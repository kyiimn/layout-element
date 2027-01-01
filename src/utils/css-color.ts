import { ColorRegistry } from "@/resource";
import {
  isSkippableShapePaintColorName,
  isZeroInkPrintColorSpec,
  normalizeReservedLookupName,
} from "@/engine/color-resolver";
import { clampTintPercent } from "@/engine/tint";
import {
  SYSTEM_SWATCH_BLACK,
  SYSTEM_SWATCH_NONE,
  SYSTEM_SWATCH_PAPER,
  SYSTEM_SWATCH_REGISTRATION,
  type InkManagerConfig,
  type PrintColorSpecOptions,
} from "@/types";

export type DomOverprintOptions = {
  inkManager?: InkManagerConfig;
  applyInkManagerOverrides?: boolean;
};

/**
 * DOM 요소가 속한 상위 `<x-layout-document>`의 `inkManager` 설정을 조회해
 * DOM 오버프린트 판정용 `DomOverprintOptions`를 반환한다.
 * 문서에 `inkManager`가 없거나 미연결 요소이면 `undefined`를 반환한다.
 *
 * @param el - 조회를 시작할 DOM 요소 (없거나 메서드 미지원 시 안전 폴백)
 * @returns `inkManager`가 설정된 경우의 `DomOverprintOptions`, 아니면 `undefined`
 * @throws 없음
 */
export const resolveDomOverprintOptions = (
  el?: Element | null,
): DomOverprintOptions | undefined => {
  if (!el || typeof el.closest !== "function") return undefined;
  const doc = el.closest("x-layout-document") as { inkManager?: InkManagerConfig } | null;
  const inkManager = doc?.inkManager;
  if (!inkManager) return undefined;
  return { inkManager, applyInkManagerOverrides: true };
};

/**
 * 요소 또는 배경의 opacity가 시각적으로 가시적인지 판정한다.
 * `undefined`는 기본 불투명(`1`)으로 간주해 `true`를 반환하고,
 * `0` 이하 또는 비유한(`NaN`, `±Infinity`) 값은 `false`를 반환한다.
 *
 * @param opacity - 검사할 불투명도 값
 * @returns 시각적으로 가시적이면 `true`, 완전 투명/무효 값이면 `false`
 * @throws 없음
 */
export const isEffectiveOpacityVisible = (opacity: number | undefined): boolean => {
  if (opacity === undefined) return true;
  return Number.isFinite(opacity) && opacity > 0;
};

export const normalizeLookupColorName = (raw: string): string => {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  return normalizeReservedLookupName(raw);
};

/**
 * `[None]`/`[Paper]` 리터럴 및 `ColorRegistry`상 `none`/`paper`로 해석되는 스와치
 * (`Tint([Paper])`, 커스텀 `systemRole: 'paper' | 'none'`, `BrokenMixed` 등)는
 * 인쇄 스펙(`getPrintColorSpec`)에서 오버프린트가 제거되므로 DOM `data-overprint`도 차단한다.
 */
const isNonOverprintableSwatch = (
  lookupName: string,
  tint?: number,
  options?: DomOverprintOptions,
): boolean => {
  if (lookupName === SYSTEM_SWATCH_NONE || lookupName === SYSTEM_SWATCH_PAPER) {
    return true;
  }
  const effectiveLookup =
    lookupName === "" || lookupName === "default" ? SYSTEM_SWATCH_BLACK : lookupName;
  try {
    const specOptions: PrintColorSpecOptions | undefined =
      tint !== undefined ||
      options?.applyInkManagerOverrides !== undefined ||
      options?.inkManager !== undefined
        ? {
            ...(tint !== undefined ? { tint } : {}),
            ...(options?.inkManager !== undefined ? { inkManager: options.inkManager } : {}),
            ...(options?.applyInkManagerOverrides !== undefined
              ? { applyInkManagerOverrides: options.applyInkManagerOverrides }
              : {}),
          }
        : undefined;
    const spec = ColorRegistry.getInstance().getPrintColorSpec(effectiveLookup, specOptions);
    if (spec.kind === "none" || spec.kind === "paper") return true;
    // WU-P58-05 (A-05) + WU-P59-02 (T1-01/T3-01) + WU-P67-02 (C-04):
    // 0%-잉크 process/devicen 스펙은 isZeroInkPrintColorSpec SSOT로 Print·DOM 동일 차단한다.
    if (isZeroInkPrintColorSpec(spec)) {
      return true;
    }
    return false;
  } catch {
    // ColorRegistry 미초기화 환경: 암묵/명시 [Black]의 tint 0%는 프로세스 무잉크로 안전 차단
    if (effectiveLookup === SYSTEM_SWATCH_BLACK && tint !== undefined && clampTintPercent(tint) === 0) {
      return true;
    }
    return false;
  }
};

/**
 * 색상 이름이 명시적으로 존재하고 `[None]`/`[Paper]`(및 그 파생 스와치)가 아닐 때만 overprint 활성 여부를 반환한다.
 */
export const isVisibleColorOverprint = (
  colorName: string | undefined,
  overprint: boolean | undefined,
  resolvedCssColor?: string,
  tint?: number,
  options?: DomOverprintOptions,
): boolean => {
  if (overprint !== true || typeof colorName !== "string") return false;
  const lookup = normalizeLookupColorName(colorName);
  if (lookup === "" || resolvedCssColor === "transparent") return false;
  if (isNonOverprintableSwatch(lookup, tint, options)) return false;
  return true;
};

/**
 * 텍스트 채움(빈 이름 = 기본 `[Black]`)용 overprint 활성 여부를 반환한다.
 */
export const isTextFillOverprintActive = (
  colorName: string | undefined,
  overprint: boolean | undefined,
  resolvedCssColor?: string,
  tint?: number,
  options?: DomOverprintOptions,
): boolean => {
  if (overprint !== true || resolvedCssColor === "transparent") return false;
  const lookup = typeof colorName === "string" ? normalizeLookupColorName(colorName) : "";
  if (isNonOverprintableSwatch(lookup, tint, options)) return false;
  return true;
};

/**
 * 색상 이름을 CSS hex로 해석한다 — DOM 표면(각주 glyph 렌더·노트 커밋 DOM 커서 등)이
 * 공유하는 단일 해석 경로.
 *
 * ColorRegistry 시맨틱: 빈 문자열은 `[Black]` 기본색으로 `ColorRegistry` + `tint`를
 * 경유해 해석하고, 미초기화/해석 실패 시에는 빈 문자열에 한해 `#000000`, 그 외에는
 * 입력 문자열을 그대로 반환해 표면이 깨지지 않는다.
 *
 * @param name - 색상 이름. 데이터에 색상 지정이 없으면 빈 문자열.
 * @param tint - 로컬 Tint 농도 (0–100, 기본 100)
 * @returns CSS hex 문자열. 빈 입력은 초기화된 환경에서 `[Black]`+`tint`, 미초기화 시 `#000000`.
 */
const formatBlackFallbackTintHex = (tint?: number): string => {
  const clamped = tint !== undefined ? clampTintPercent(tint) : 100;
  const channel = Math.round(255 * (1 - clamped / 100));
  const hex = channel.toString(16).padStart(2, "0").toUpperCase();
  return `#${hex}${hex}${hex}`;
};

export const resolveCssColorName = (name: string, tint?: number): string => {
  const lookup = typeof name === "string" ? normalizeLookupColorName(name) : "";
  const effectiveName = lookup === "" || lookup === "default" ? SYSTEM_SWATCH_BLACK : lookup;
  try {
    return ColorRegistry.getInstance().getCSSColor(effectiveName, tint);
  } catch {
    if (
      lookup === "" ||
      lookup === "default" ||
      lookup === SYSTEM_SWATCH_BLACK ||
      lookup === SYSTEM_SWATCH_REGISTRATION
    ) {
      return formatBlackFallbackTintHex(tint);
    }
    if (lookup === SYSTEM_SWATCH_PAPER) return "#FFFFFF";
    if (lookup === SYSTEM_SWATCH_NONE) return "transparent";
    return lookup;
  }
};

/**
 * 비공백 색상 이름이 주어진 경우에만 ColorRegistry에서 CSS 색상을 안전하게 해석한다.
 * 빈/공백 문자열이거나 ColorRegistry가 미초기화 상태이면 `undefined`를 반환한다.
 */
export const resolveOptionalCssColor = (
  name: string | undefined,
  tint?: number,
): string | undefined => {
  if (typeof name !== "string") return undefined;
  const lookup = normalizeLookupColorName(name);
  if (lookup === "") return undefined;
  const effectiveName = lookup === "default" ? SYSTEM_SWATCH_BLACK : lookup;
  try {
    return ColorRegistry.getInstance().getCSSColor(effectiveName, tint);
  } catch {
    return undefined;
  }
};

/**
 * 프레임·도형·테이블 셀 등 비텍스트 페인트(배경/테두리/직선/대각선)의 CSS 색상을 해석한다.
 * - 빈 문자열, `[None]`, 금지 리터럴 `"default"`는 비렌더링(`undefined`)으로 단락한다(`P56.1-M-H`).
 * - 그 외 커스텀 스와치는 `WU-P58-04` exact-match 계약을 보존하기 위해 미트림 원본을
 *   `resolveOptionalCssColor`에 그대로 위임한다.
 */
export const resolveShapePaintCssColor = (
  name: string | undefined,
  tint?: number,
): string | undefined => {
  if (isSkippableShapePaintColorName(name)) {
    return undefined;
  }
  return resolveOptionalCssColor(name, tint);
};

/**
 * 텍스트 채움(빈 이름 = 암묵 `[Black]`)의 CSS 색상을 해석한다.
 * - 명시적 색상명이 있으면 `resolveOptionalCssColor(name, tint)` 사용.
 * - 색상명이 비어 있고 `tint`가 100이 아닌 경우 `clampTintPercent` SSOT로 클램핑해 `[Black]` + `tint`로 해석(Print/Canvas 3-Way 패리티).
 * - 색상명이 비어 있고 `tint`가 미지정 또는 클램핑 후 100이면 `undefined`를 반환해 부모 CSS `color` 상속 계약을 보존.
 */
export const resolveTextFillCssColor = (
  name: string | undefined,
  tint?: number,
): string | undefined => {
  const lookup = typeof name === "string" ? normalizeLookupColorName(name) : "";
  if (lookup === "default") {
    return resolveCssColorName(SYSTEM_SWATCH_BLACK, tint);
  }
  if (lookup !== "") {
    return resolveOptionalCssColor(lookup, tint);
  }
  // WU-P58-06 (A-04): Number.isFinite 선우회를 제거하고 tint.ts SSOT(clampTintPercent)에 직접 위임한다.
  // undefined → 부모 CSS color 상속(undefined), NaN/±Infinity → 0% fail-safe(#FFFFFF, Canvas/Print 3-Way 일치).
  if (typeof tint === "number") {
    const clamped = clampTintPercent(tint);
    if (clamped !== 100) {
      return resolveCssColorName(SYSTEM_SWATCH_BLACK, clamped);
    }
  }
  return undefined;
};
