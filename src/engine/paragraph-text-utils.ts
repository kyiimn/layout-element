/**
 * TextFrameEngine 텍스트 유틸리티 — 모듈-로컬 순수 함수 모음.
 *
 * `text-frame-engine.ts` 하단에 있던 순수 헬퍼 함수들을 본문 그대로 이동한
 * 파일이다. 클래스 상태에 접근하지 않는 순수 로직만 수용하며, 모든 함수는
 * 파라미터 주입만으로 동작한다.
 *
 * 소비처:
 * - `text-frame-engine.ts` (재-export 유지 — `@/engine/text-frame-engine` import 경로 호환)
 * - `text-edit-controller.ts` (`firstNonEmpty` 색상 폴백 체인)
 *
 * @file src/engine/paragraph-text-utils.ts
 */

import type { TextInlineStyle, TextPartData, TextLineData } from "@/types";
import { clampTintPercent } from "./tint";
import {
  DEFAULT_COLOR_CMYK,
  isSkippableShapePaintColorName,
  isSkippableTextOutlineColorName,
  resolveImplicitBlackColorName,
  resolveTextPrintCmyk,
  resolveTextPrintColorSpec,
} from "./color-resolver";
import { resolveInheritedSlotPaint } from "./text-color-inheritance";
import type { CMYKColor, InkManagerConfig, PrintColorSpec } from "@/types";

/**
 * 두 인라인 스타일이 필드 단위로 동일한지 비교한다.
 * `undefined`와 빈 객체는 모두 "스타일 없음"으로 동일 취급한다.
 *
 * @param a - 비교 대상 인라인 스타일 A (undefined 허용)
 * @param b - 비교 대상 인라인 스타일 B (undefined 허용)
 * @returns 필드 단위로 동일하면 `true`
 * @throws 없음
 */
export function inlineStyleEqual(a: TextInlineStyle | undefined, b: TextInlineStyle | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) {
    return (a === undefined || Object.keys(a).length === 0) && (b === undefined || Object.keys(b).length === 0);
  }
  return (
    a.fontFamily === b.fontFamily &&
    a.fontSize === b.fontSize &&
    a.fontWeight === b.fontWeight &&
    a.fontStyle === b.fontStyle &&
    a.color === b.color &&
    a.colorTint === b.colorTint &&
    a.colorOverprint === b.colorOverprint &&
    a.letterSpacing === b.letterSpacing &&
    a.widthRatio === b.widthRatio &&
    a.spaceRatio === b.spaceRatio &&
    a.underline === b.underline &&
    a.breakline === b.breakline &&
    a.outline === b.outline &&
    a.underlineColor === b.underlineColor &&
    a.underlineColorTint === b.underlineColorTint &&
    a.underlineColorOverprint === b.underlineColorOverprint &&
    a.breaklineColor === b.breaklineColor &&
    a.breaklineColorTint === b.breaklineColorTint &&
    a.breaklineColorOverprint === b.breaklineColorOverprint &&
    a.outlineColor === b.outlineColor &&
    a.outlineColorTint === b.outlineColorTint &&
    a.outlineColorOverprint === b.outlineColorOverprint &&
    a.baselineShift === b.baselineShift
  );
}

/**
 * 배열 콘텐츠의 후행 공백 개수 — strip 규칙 계산용.
 *
 * @param content - 글자 배열 콘텐츠
 * @returns 후행 공백(' ') 개수
 * @throws 없음
 */
export function countTrailingSpaces(content: string[]): number {
  let n = 0;
  for (let k = content.length - 1; k >= 0 && content[k] === ' '; k--) n++;
  return n;
}

/**
 * 파트의 strip 범위(라인 경계 공백 제거 범위)를 계산한다.
 *
 * 라인의 첫 파트가 아니면 leading 공백을, 마지막 파트가 아니면
 * trailing 공백을 strip 대상으로 삼는다 (라인 경계 공백은 화면·인쇄
 * 어느 쪽에도 표시되지 않는다).
 *
 * @param part - 파트 데이터
 * @param line - 파트가 속한 라인
 * @param partIdx - 라인 내 파트 인덱스
 * @returns `{ stripStart, stripEnd }` — raw content 기준 strip 범위
 * @throws 없음
 */
export function computeStripRange(part: TextPartData, line: TextLineData, partIdx: number): { stripStart: number; stripEnd: number } {
  const content = part.content;
  const isFirst = partIdx === 0;
  const isLast = partIdx === line.parts.length - 1;
  const firstOfLine = line.firstOfBlock === true;
  const endOfLine = line.endOfBlock === true;
  let stripStart = 0;
  let stripEnd = content.length;
  if (isFirst && !firstOfLine) {
    while (stripStart < stripEnd && content[stripStart] === " ") stripStart++;
  }
  if (isLast && !endOfLine) {
    while (stripEnd > stripStart && content[stripEnd - 1] === " ") stripEnd--;
  }
  return { stripStart, stripEnd };
}

/**
 * 인자 중 첫 번째 비-빈 문자열을 반환한다.
 *
 * 스타일 색상 필드는 `undefined`(미지정)와 `''`(DEFAULT_TEXT_STYLE 기본값)가
 * 모두 "값 없음"이므로 `??` 체인으로는 폴백할 수 없다 — `''`가 nullish가
 * 아니기 때문이다. 엔진(`_computeDecorations`, `buildTextFramePrintPostData`)과
 * 편집 레이어(`_applyOptimisticDecorations`)가 동일 색상 폴백 체인을
 * 구성하는 단일 소스다.
 *
 * @param values - 우선순위 순 문자열들 (undefined 허용)
 * @returns 첫 번째 비-빈 문자열. 모두 비었으면 `''`
 * @throws 없음
 */
export function firstNonEmpty(...values: (string | undefined)[]): string {
  for (const v of values) {
    if (v !== undefined && v !== '') return v;
  }
  return '';
}

/**
 * 비어 있지 않은(공백만 있는 문자열 제외) 첫 색상명을 반환한다.
 *
 * @param candidates - 우선순위 순 색상명 목록
 * @returns 원본을 보존한 첫 비어 있지 않은 색상명 또는 undefined
 * @throws 없음
 */
export const firstNonEmptyColorName = (
  ...candidates: Array<string | undefined | null>
): string | undefined => {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate;
    }
  }
  return undefined;
};

export interface FootnoteRuleColorDecision {
  readonly explicitRuleColor: string | undefined;
  readonly resolvedRuleColor: string;
  readonly skipRule: boolean;
}

/**
 * Print/Canvas 공용 각주 구분선 색상·스킵 판정 SSOT.
 */
export const resolveFootnoteRuleColorDecision = (
  rawRuleColorName: string | undefined | null,
  fallbackColorName: string,
): FootnoteRuleColorDecision => {
  const explicitRuleColor = firstNonEmptyColorName(rawRuleColorName);
  const resolvedRuleColor = explicitRuleColor ?? fallbackColorName;
  const skipRule =
    (explicitRuleColor !== undefined && isSkippableShapePaintColorName(explicitRuleColor)) ||
    (resolvedRuleColor.trim() !== '' && isSkippableShapePaintColorName(resolvedRuleColor));
  return { explicitRuleColor, resolvedRuleColor, skipRule };
};

/**
 * 선택적 숫자 필드 체인의 첫 유효값을 반환한다.
 *
 * @param values - 우선순위 순 숫자/undefined 목록
 * @param fallback - 모두 미지정일 때 기본값
 * @returns 첫 유효 숫자 또는 기본값
 * @throws 없음
 */
/**
 * 첫 정의된 tint를 SSOT 계약으로 클램핑한다(명시적 비유한 값 → 0).
 *
 * @param values - 우선순위 순 tint/undefined 목록
 * @param fallback - 모두 미지정일 때 기본값
 * @returns 클램핑된 tint
 * @throws 없음
 */
export function firstTint(values: (number | undefined)[], fallback: number): number {
  for (const value of values) {
    if (value !== undefined) return clampTintPercent(value);
  }
  return fallback;
}

export function firstFinite(values: (number | undefined)[], fallback: number): number {
  for (const value of values) {
    if (value !== undefined && Number.isFinite(value)) return value;
  }
  return fallback;
}

/**
 * 선택적 불리언 필드 체인의 첫 유효값을 반환한다.
 *
 * @param values - 우선순위 순 boolean/undefined 목록
 * @returns 첫 유효 불리언 또는 undefined
 * @throws 없음
 */
export function firstDefinedBoolean(values: (boolean | undefined)[]): boolean | undefined {
  for (const value of values) {
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * 두 스타일 객체가 얕은 필드 단위로 동일한지 비교한다.
 *
 * `TextFrameEngine.set data`의 재주입 게이트가 `extractData` 왕복에서
 * 매번 새로 조립되는 스타일 객체(paragraphStyle/textStyle/inheritStyle)를
 * 값 동등으로 흡수하기 위한 헬퍼다. 필드 값은 원시값과 원시값 배열만 가정하며
 * 중첩 객체(hangingPunctuation 등)는 참조 비교로 처리한다 — 중첩 객체까지
 * 다르면 게이트가 실패하고 기존 소각 경로로 떨어지는 안전한 방향이다.
 *
 * @param a - 비교 대상 A (undefined 허용)
 * @param b - 비교 대상 B (undefined 허용)
 * @returns 필드 집합과 값이 모두 동일하면 true
 * @throws 없음
 *
 * @example
 * ```ts
 * styleShallowEqual({ fontSize: 4 }, { fontSize: 4 });  // true
 * styleShallowEqual({ fontSize: 4 }, { fontSize: 5 });  // false
 * styleShallowEqual(undefined, {});                      // true (없음 === 빈 객체)
 * styleShallowEqual({ lineGap: 1.25 }, undefined);       // false
 * ```
 */
export function styleShallowEqual(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) {
    return (a === undefined || Object.keys(a).length === 0)
      && (b === undefined || Object.keys(b).length === 0);
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    const av = a[key];
    const bv = b[key];
    if (Array.isArray(av) && Array.isArray(bv)) {
      if (av.length !== bv.length) return false;
      for (let i = 0; i < av.length; i++) {
        if (av[i] !== bv[i]) return false;
      }
      continue;
    }
    if (av !== bv) return false;
  }
  return true;
}

/** print 빌더가 소비하는 최소 색상 레지스트리 계약. */
export type PrintColorRegistry = {
  ready?: boolean;
  get: (name: string) => CMYKColor;
  getPrintColorSpec?: (name: string, options?: import("@/types").PrintColorSpecOptions) => PrintColorSpec;
};

/**
 * 텍스트 계열 페인트의 레거시 CMYK와 PrintColorSpec을 단일 호출로 해석한다.
 *
 * `paragraph-print.ts`의 `resolveTextPrintCmyk(...) ?? DEFAULT` +
 * `resolveTextPrintColorSpec(...)` 옵션 백(약 10회 반복)을 통합한 SSOT다.
 * `isTextOrLine: true`와 `inkManager` 조건부 키 방출을 고정 계약으로 유지한다.
 *
 * @param colorRegistry - 색상 레지스트리 (미준비 시 cmyk는 fallback, spec은 undefined)
 * @param colorName - 원본 색상명 (빈 문자열/`"default"`는 `[Black]`으로 치환)
 * @param options.tint - 로컬 Tint (0–100)
 * @param options.overprint - 명시적 오버프린트
 * @param options.inkManager - 문서 Ink Manager 설정
 * @param options.cmykFallback - 레거시 CMYK 폴백 (기본 `DEFAULT_COLOR_CMYK`)
 * @returns `{ cmyk, colorSpec }` — cmyk는 항상 정의, colorSpec은 스킵 시 undefined
 * @throws 없음
 *
 * @example
 * ```ts
 * resolveTextPrintPaintPair(registry, "SpotA", { tint: 50, overprint: true });
 * // → { cmyk: {...}, colorSpec: { kind: "spot", ... } }
 * ```
 */
export function resolveTextPrintPaintPair(
  colorRegistry: PrintColorRegistry | null | undefined,
  colorName: string | undefined,
  options?: {
    tint?: number;
    overprint?: boolean;
    inkManager?: InkManagerConfig;
    cmykFallback?: CMYKColor;
  },
): { cmyk: CMYKColor; colorSpec: PrintColorSpec | undefined } {
  const fallback = options?.cmykFallback ?? DEFAULT_COLOR_CMYK;
  const cmyk = resolveTextPrintCmyk(colorRegistry, colorName, fallback) ?? fallback;
  const colorSpec = resolveTextPrintColorSpec(colorRegistry, colorName, {
    tint: options?.tint,
    ...(options?.overprint !== undefined ? { overprint: options.overprint } : {}),
    isTextOrLine: true,
    ...(options?.inkManager !== undefined ? { inkManager: options.inkManager } : {}),
  });
  return { cmyk, colorSpec };
}

/**
 * 장식선/구분선 슬롯의 인쇄 페인트를 상속 기본 페인트와 결합한다.
 *
 * 색상명 승자 판정은 `resolveInheritedSlotPaint`에 위임하고, tint/overprint는
 * print 경로 계약(`firstTint([...], 100)` / `firstDefinedBoolean`)으로 재산출한다
 * (`resolveInheritedSlotPaint`의 omit-when-100 tint를 구체 tint로 승격).
 *
 * @param explicitColorName - 슬롯에 명시된 색상 이름 (빈 문자열/미지정이면 상속)
 * @param explicitTint - 슬롯에 명시된 tint (0–100)
 * @param explicitOverprint - 슬롯에 명시된 overprint
 * @param inheritedPaint - 상속된 기본 페인트
 * @returns 해석된 색상명, 구체 tint, 선택적 overprint
 * @throws 없음
 *
 * @example
 * ```ts
 * resolveInheritedSlotPrintPaint(undefined, undefined, undefined, { name: "Black", tint: 100 });
 * // → { name: "Black", tint: 100, overprint: undefined }
 * ```
 */
export function resolveInheritedSlotPrintPaint(
  explicitColorName: string | undefined,
  explicitTint: number | undefined,
  explicitOverprint: boolean | undefined,
  inheritedPaint: { name: string; tint: number; overprint?: boolean } | undefined,
): { name: string; tint: number; overprint: boolean | undefined } {
  const slot = resolveInheritedSlotPaint(
    explicitColorName,
    explicitTint,
    explicitOverprint,
    inheritedPaint,
  );
  const explicit = firstNonEmptyColorName(explicitColorName);
  const tint = explicit !== undefined
    ? firstTint([explicitTint], 100)
    : firstTint([explicitTint, inheritedPaint?.tint], 100);
  const overprint = explicit !== undefined
    ? explicitOverprint
    : firstDefinedBoolean([explicitOverprint, inheritedPaint?.overprint]);
  return { name: slot.name, tint, overprint };
}

/**
 * 각주 구분선의 인쇄 페인트를 해석한다 — `resolveFootnoteRuleColorDecision` +
 * tint/overprint 상속 의미론의 단일 SSOT.
 *
 * 명시 규칙 색상이면 tint는 `rule.tint`(기본 100)·overprint는 `rule.overprint`,
 * 상속이면 `firstTint([rule.tint, defaultFn.tint], 100)`·`rule.overprint ?? defaultFn.overprint`.
 * 스킵 판정은 `resolveFootnoteRuleColorDecision`과 동일하다.
 *
 * @param rule - 각주 규칙 (colorName/tint/overprint)
 * @param defaultFnPaint - 각주 기본 페인트 (name/tint/overprint)
 * @returns 해석된 색상명·tint·overprint와 스킵 여부
 * @throws 없음
 *
 * @example
 * ```ts
 * resolveFootnoteRulePaint({ colorName: "", tint: 60 }, { name: "Black", tint: 100 });
 * // → { colorName: "Black", tint: 60, overprint: undefined, skip: false }
 * ```
 */
export function resolveFootnoteRulePaint(
  rule: { colorName?: string | null; tint?: number; overprint?: boolean },
  defaultFnPaint: { name: string; tint: number; overprint?: boolean },
): { colorName: string; tint: number; overprint: boolean | undefined; skip: boolean } {
  const { explicitRuleColor, resolvedRuleColor, skipRule } = resolveFootnoteRuleColorDecision(
    rule.colorName,
    defaultFnPaint.name,
  );
  const tint = firstTint(
    [rule.tint, explicitRuleColor === undefined ? defaultFnPaint.tint : 100],
    100,
  );
  const overprint = firstDefinedBoolean([
    rule.overprint,
    explicitRuleColor === undefined ? defaultFnPaint.overprint : undefined,
  ]);
  return { colorName: resolvedRuleColor, tint, overprint, skip: skipRule };
}

/**
 * 텍스트 외곽선 CSS 색상을 안전하게 해석한다.
 *
 * `isSkippableTextOutlineColorName`으로 명시적 스킵(`[None]` 등)을 차단하고,
 * 빈 문자열은 `resolveImplicitBlackColorName`으로 암묵 `[Black]` 폴백한다.
 * `getCSSColor`는 try/catch로 감싸 빈/투명/예외에서 `undefined`를 반환한다.
 *
 * @param colorRegistry - 색상 레지스트리 (getCSSColor 선택)
 * @param outlinePaint - 해석된 외곽선 페인트 (name/tint)
 * @returns CSS 색상 문자열, 스킵/투명/오류면 undefined
 * @throws 없음
 *
 * @example
 * ```ts
 * resolveTextOutlineCssColor(registry, { name: "", tint: 100 }); // → "[Black]"의 CSS 색상
 * resolveTextOutlineCssColor(registry, { name: "[None]", tint: 100 }); // → undefined
 * ```
 */
export function resolveTextOutlineCssColor(
  colorRegistry: { getCSSColor?: (name: string, tint?: number) => string } | null | undefined,
  outlinePaint: { name: string; tint: number },
): string | undefined {
  if (isSkippableTextOutlineColorName(outlinePaint.name)) return undefined;
  const effectiveKey = resolveImplicitBlackColorName(outlinePaint.name);
  try {
    const css = colorRegistry?.getCSSColor?.(effectiveKey, outlinePaint.tint);
    if (!css || css === "transparent") return undefined;
    return css;
  } catch {
    return undefined;
  }
}