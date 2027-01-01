import { ColorRegistry } from "@/resource";
import {
  isSkippableShapePaintColorName,
  normalizeLookupColorName,
} from "@/engine/spot-color/plate-identity";
import { clampTintPercent } from "@/engine/tint";
import { isEffectiveOpacityVisible } from "@/engine/spot-color/safe-record";
import {
  evaluateSwatchOverprintAllowed,
  formatBlackFallbackTintHex,
  resolveCssColorWithBackend,
  type SurfacePaintColorBackend,
} from "@/engine/spot-color/surface-paint-engine";
import { SYSTEM_SWATCH_BLACK, type InkManagerConfig } from "@/types";

export { isEffectiveOpacityVisible, normalizeLookupColorName };

export type DomOverprintOptions = {
  inkManager?: InkManagerConfig;
  applyInkManagerOverrides?: boolean;
};

/**
 * DOM 표면용 `ColorRegistry` 색 해석 백엔드 — 저장소 전체의 단일 정의.
 * `surface-paint-engine.ts`의 `SurfacePaintColorBackend` 계약을 구현한다.
 */
export const DOM_COLOR_BACKEND: SurfacePaintColorBackend = {
  getCssColor(colorName, tint) {
    return ColorRegistry.getInstance().getCSSColor(colorName, tint);
  },
  getPrintColorSpec(colorName, options) {
    return ColorRegistry.getInstance().getPrintColorSpec(colorName, options);
  },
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
 * 색상 이름이 명시적으로 존재하고 `[None]`/`[Paper]`(및 그 파생 스와치)가 아닐 때만 overprint 활성 여부를 반환한다.
 *
 * @param colorName - 색상 이름
 * @param overprint - 명시적 오버프린트 지정
 * @param resolvedCssColor - 사전 해석된 CSS 색상 (투명이면 차단)
 * @param tint - 로컬 Tint 농도 (0–100)
 * @param options - Ink Manager 오버라이드 옵션
 * @returns 오버프린트가 활성이면 `true`
 * @throws 없음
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
  return evaluateSwatchOverprintAllowed(
    lookup,
    {
      tint,
      inkManager: options?.inkManager,
      applyInkManagerOverrides: options?.applyInkManagerOverrides,
    },
    DOM_COLOR_BACKEND,
  );
};

/**
 * 텍스트 채움(빈 이름 = 기본 `[Black]`)용 overprint 활성 여부를 반환한다.
 *
 * @param colorName - 색상 이름 (빈 문자열이면 암묵 `[Black]`)
 * @param overprint - 명시적 오버프린트 지정
 * @param resolvedCssColor - 사전 해석된 CSS 색상 (투명이면 차단)
 * @param tint - 로컬 Tint 농도 (0–100)
 * @param options - Ink Manager 오버라이드 옵션
 * @returns 오버프린트가 활성이면 `true`
 * @throws 없음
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
  return evaluateSwatchOverprintAllowed(
    lookup,
    {
      tint,
      inkManager: options?.inkManager,
      applyInkManagerOverrides: options?.applyInkManagerOverrides,
    },
    DOM_COLOR_BACKEND,
  );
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
 * @throws 없음
 */
export const resolveCssColorName = (name: string, tint?: number): string => {
  const lookup = typeof name === "string" ? normalizeLookupColorName(name) : "";
  return (
    resolveCssColorWithBackend(lookup, DOM_COLOR_BACKEND, {
      tint,
      allowSystemFallback: true,
      returnUnknownAsIs: true,
    }) ?? formatBlackFallbackTintHex(tint)
  );
};

/**
 * 비공백 색상 이름이 주어진 경우에만 ColorRegistry에서 CSS 색상을 안전하게 해석한다.
 * 빈/공백 문자열이거나 ColorRegistry가 미초기화 상태이면 `undefined`를 반환한다.
 *
 * @param name - 색상 이름
 * @param tint - 로컬 Tint 농도 (0–100)
 * @returns 해석된 CSS 색상 또는 `undefined`
 * @throws 없음
 */
export const resolveOptionalCssColor = (
  name: string | undefined,
  tint?: number,
): string | undefined => {
  if (typeof name !== "string") return undefined;
  const lookup = normalizeLookupColorName(name);
  if (lookup === "") return undefined;
  return resolveCssColorWithBackend(lookup, DOM_COLOR_BACKEND, {
    tint,
    allowSystemFallback: false,
  });
};

/**
 * 프레임·도형·테이블 셀 등 비텍스트 페인트(배경/테두리/직선/대각선)의 CSS 색상을 해석한다.
 * - 빈 문자열, `[None]`, 금지 리터럴 `"default"`는 비렌더링(`undefined`)으로 단락한다(`P56.1-M-H`).
 * - 그 외 커스텀 스와치는 `WU-P58-04` exact-match 계약을 보존하기 위해 미트림 원본을
 *   `resolveOptionalCssColor`에 그대로 위임한다.
 *
 * @param name - 색상 이름
 * @param tint - 로컬 Tint 농도 (0–100)
 * @returns 해석된 CSS 색상 또는 `undefined`
 * @throws 없음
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
 *
 * @param name - 색상 이름
 * @param tint - 로컬 Tint 농도 (0–100)
 * @returns 해석된 CSS 색상 또는 `undefined`
 * @throws 없음
 */
export const resolveTextFillCssColor = (
  name: string | undefined,
  tint?: number,
): string | undefined => {
  const lookup = typeof name === "string" ? normalizeLookupColorName(name) : "";
  if (lookup.trim().toLowerCase() === "default") {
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

/**
 * 활성 색상 리비전을 단일 규칙으로 반환한다.
 *
 * 주입된 레지스트리에 `revision`이 없으면 `0`을 반환하고, 레지스트리가
 * 주입되지 않으면 전역 `ColorRegistry` 싱글턴의 `revision`을 반환한다
 * (`P1B-02` — 전역 싱글턴으로의 잘못된 폴백 차단).
 *
 * @param registry - 선택적 `revision` 보유 레지스트리 (미지정 시 전역 싱글턴)
 * @returns 활성 색상 리비전 (0 이상 정수)
 * @throws 없음
 */
export const getActiveColorRevision = (
  registry?: { revision?: number },
): number => registry ? (registry.revision ?? 0) : ColorRegistry.getInstance().revision;

/**
 * 노트/본문 캐럿 CSS 색상을 안전하게 해석한다.
 *
 * `resolveCssColorName` 결과가 `'transparent'` 또는 `#FFFFFF`(대소문자 무관 —
 * `[Paper]`·`colorTint: 0` 등 대비 불가)일 때 `#000000`으로 폴백해 흰 배경
 * 위에서 캐럿이 사라지는 결함을 차단한다 (`P1C-07`).
 *
 * @param textStyle - 캐럿 색상을 결정할 텍스트 스타일 (color/colorTint)
 * @param tint - `textStyle.colorTint` 부재 시 사용할 로컬 Tint (0–100)
 * @returns 캐럿 CSS hex 색상. 투명/흰색은 `#000000`으로 안전 폴백
 * @throws 없음
 */
export const resolveCaretCssColor = (
  textStyle: { color?: string; colorTint?: number } | null | undefined,
  tint?: number,
): string => {
  const result = resolveCssColorName(textStyle?.color ?? "", textStyle?.colorTint ?? tint);
  if (result === "transparent" || result.toUpperCase() === "#FFFFFF") return "#000000";
  return result;
};
