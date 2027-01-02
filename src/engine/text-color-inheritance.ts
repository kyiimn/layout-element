import type { InheritStyle, TextInlineStyle, TextStyle } from "@/types";
import { clampTintPercent } from "./tint";
import { firstDefinedBoolean } from "./paragraph-text-utils";
import { isPositiveFiniteNumber, isPrototypePollutionKey, normalizeReservedLookupName } from "./color-resolver";
import { safeDeleteOwnProp } from "./spot-color/safe-record";

const normalizeInheritedColorName = (raw: string | undefined): string => {
  if (typeof raw !== "string" || raw.trim() === "") return "";
  return normalizeReservedLookupName(raw);
};

type InheritFallback = Partial<InheritStyle> | undefined;

/** 스타일 체인의 한 레이어가 보유할 수 있는 색상 필드. */
export type TextColorLayer = {
  color?: string;
  colorTint?: number;
  colorOverprint?: boolean;
  outlineColor?: string;
  outlineColorTint?: number;
  outlineColorOverprint?: boolean;
  underlineColor?: string;
  underlineColorTint?: number;
  underlineColorOverprint?: boolean;
  breaklineColor?: string;
  breaklineColorTint?: number;
  breaklineColorOverprint?: boolean;
};

export const COUPLED_TEXT_COLOR_CHANNELS = [
  ["color", "colorTint", "colorOverprint"],
  ["outlineColor", "outlineColorTint", "outlineColorOverprint"],
  ["underlineColor", "underlineColorTint", "underlineColorOverprint"],
  ["breaklineColor", "breaklineColorTint", "breaklineColorOverprint"],
] as const;

/**
 * 하위 텍스트 색상 레이어 위에 상위 오버라이드 레이어를 결합 병합한다.
 *
 * 상위 레이어가 4개 색 채널(`color`/`outlineColor`/`underlineColor`/`breaklineColor`) 중
 * 하나를 유효 비공백 문자열로 재지정하면, 상위 레이어가 명시하지 않은 해당 채널의
 * `*Tint`·`*Overprint`는 하위 레이어에서 상속(누수)하지 않고 `delete`로 제거한다.
 */
export const mergeCoupledTextColorLayer = <
  TBase extends Record<string, unknown>,
  TOverride extends Partial<TextColorLayer> & Record<string, unknown>,
>(
  base: TBase,
  override: TOverride | undefined,
): TBase & TOverride => {
  if (!override) return { ...base } as TBase & TOverride;
  const merged: Record<string, unknown> = { ...base };
  const isNonEmptyColor = (v: unknown): boolean => typeof v === "string" && v.trim() !== "";
  const isBlankColor = (v: unknown): boolean => typeof v === "string" && v.trim() === "";
  const colorKeySet = new Set<string>(COUPLED_TEXT_COLOR_CHANNELS.map(([ck]) => ck));
  for (const [k, v] of Object.entries(override)) {
    if (isPrototypePollutionKey(k) || v === undefined) continue;
    if (colorKeySet.has(k) && isBlankColor(v)) continue;
    merged[k] = v;
  }
  for (const [colorKey, tintKey, opKey] of COUPLED_TEXT_COLOR_CHANNELS) {
    if (isNonEmptyColor(override[colorKey])) {
      if (override[tintKey] === undefined) safeDeleteOwnProp(merged, tintKey);
      if (override[opKey] === undefined) safeDeleteOwnProp(merged, opKey);
    }
  }
  // 주 채널 `color`가 재지정되었을 때, base와 override 모두에 고유 `*Color`가 없어
  // 암묵적으로 `color`를 상속하던 보조 채널(outline/underline/breakline)의 하위 tint/overprint도 함께 초기화한다.
  if (isNonEmptyColor(override.color)) {
    for (let i = 1; i < COUPLED_TEXT_COLOR_CHANNELS.length; i += 1) {
      const [secColorKey, secTintKey, secOpKey] = COUPLED_TEXT_COLOR_CHANNELS[i]!;
      if (!isNonEmptyColor(base[secColorKey]) && !isNonEmptyColor(override[secColorKey])) {
        if (override[secTintKey] === undefined) safeDeleteOwnProp(merged, secTintKey);
        if (override[secOpKey] === undefined) safeDeleteOwnProp(merged, secOpKey);
      }
    }
  }
  return merged as TBase & TOverride;
};

/** 장식선 종류. */
export type TextDecorationKind = "underline" | "breakline";

/** 결합 해석된 텍스트 run의 페인트 계약. */
export type ResolvedTextPaint = {
  name: string;
  tint: number;
  overprint: boolean | undefined;
};

/**
 * 레이어 체인에서 색상 이름이 처음 결정되는 인덱스를 찾는다.
 *
 * @param layers - 우선순위 순 스타일 레이어 목록
 * @param key - 검사할 색상 키
 * @returns 승리한 레이어 인덱스, 없으면 -1
 * @throws 없음
 */
const findWinningColorIndex = (
  layers: ReadonlyArray<TextColorLayer | undefined>,
  key: "color" | "outlineColor" | "underlineColor" | "breaklineColor",
): number => {
  for (let i = 0; i < layers.length; i += 1) {
    const v = layers[i]?.[key];
    if (typeof v === "string" && v.trim() !== "") return i;
  }
  return -1;
};

/**
 * 첫 정의된 tint를 SSOT 계약으로 클램핑한다(명시적 비유한 값 → 0).
 *
 * @param values - 우선순위 순 tint/undefined 목록
 * @param fallback - 모두 미지정일 때 기본값
 * @returns 클램핑된 tint
 * @throws 없음
 */
const resolveChainedTint = (
  values: Array<number | undefined>,
  fallback: number,
): number => {
  const found = values.find((value) => value !== undefined);
  return found === undefined ? fallback : clampTintPercent(found);
};

/**
 * 장식선/구분선 슬롯의 페인트(색상·tint·overprint)를 상속 기본 페인트와 결합한다.
 * `explicitColorName`이 빈 문자열/미지정일 때도 명시적 `explicitTint`가 있으면
 * `paragraph-print.ts`의 `firstTint([explicit, inherited], 100)` 계약과 동일하게
 * 명시 값을 우선 보존한다.
 *
 * @param explicitColorName - 슬롯에 명시된 색상 이름 (빈 문자열/미지정이면 상속)
 * @param explicitTint - 슬롯에 명시된 tint (0–100)
 * @param explicitOverprint - 슬롯에 명시된 overprint
 * @param inheritedPaint - 상속된 기본 페인트
 * @returns 해석된 색상 이름, 선택적 tint, 선택적 overprint
 * @throws 없음
 */
export const resolveInheritedSlotPaint = (
  explicitColorName: string | undefined,
  explicitTint: number | undefined,
  explicitOverprint: boolean | undefined,
  inheritedPaint: { name: string; tint: number; overprint?: boolean } | undefined,
): { name: string; tint: number | undefined; overprint: boolean | undefined } => {
  const normalizedExplicit = normalizeInheritedColorName(explicitColorName);
  const useDefault = normalizedExplicit === "";
  if (!useDefault) {
    return {
      name: normalizedExplicit,
      tint: explicitTint !== undefined ? clampTintPercent(explicitTint) : undefined,
      overprint: explicitOverprint,
    };
  }
  const resolvedTint =
    explicitTint !== undefined
      ? clampTintPercent(explicitTint)
      : inheritedPaint?.tint;
  return {
    name: inheritedPaint?.name ?? "",
    tint: resolvedTint !== undefined && resolvedTint !== 100
      ? resolvedTint
      : resolvedTint === 100 && explicitTint !== undefined
        ? 100
        : undefined,
    overprint: explicitOverprint ?? inheritedPaint?.overprint,
  };
};

/**
 * 색상·tint·overprint를 레이어 결합 규칙으로 해석한다. 색상을 결정한
 * 레이어보다 하위 레이어의 tint/overprint는 상속하지 않는다.
 *
 * @param inline - 인라인 스타일 레이어
 * @param textStyle - 문단/프레임 텍스트 스타일 레이어
 * @param inherit - 상속 스타일 레이어
 * @param kind - `'color'`(채움) 또는 `'outline'`(외곽선)
 * @param fallbackInherit - 최하위 폴백 상속 레이어
 * @returns 결합 해석된 tint와 overprint를 포함한 페인트
 * @throws 없음
 */
export const resolveTextRunPaint = (
  inline: TextInlineStyle | undefined,
  textStyle: TextStyle | undefined,
  inherit: Partial<InheritStyle>,
  kind: "color" | "outline",
  fallbackInherit?: InheritFallback,
): ResolvedTextPaint => {
  const layers: ReadonlyArray<TextColorLayer | undefined> = [
    inline,
    textStyle,
    inherit,
    fallbackInherit,
  ];
  const colorIdx = findWinningColorIndex(layers, "color");
  const colorBound = colorIdx >= 0 ? colorIdx + 1 : layers.length;
  const colorName = colorIdx >= 0 ? normalizeInheritedColorName(layers[colorIdx]?.color) : "";
  const colorTint = resolveChainedTint(
    layers.slice(0, colorBound).map((l) => l?.colorTint),
    100,
  );
  const colorOverprint = firstDefinedBoolean(
    layers.slice(0, colorBound).map((l) => l?.colorOverprint),
  );
  if (kind === "color") {
    return { name: colorName, tint: colorTint, overprint: colorOverprint };
  }

  const olIdx = findWinningColorIndex(layers, "outlineColor");
  if (olIdx >= 0) {
    const olBound = olIdx + 1;
    return {
      name: normalizeInheritedColorName(layers[olIdx]?.outlineColor),
      tint: resolveChainedTint(
        layers.slice(0, olBound).map((l) => l?.outlineColorTint),
        100,
      ),
      overprint: firstDefinedBoolean(
        layers.slice(0, olBound).map((l) => l?.outlineColorOverprint),
      ),
    };
  }
  return {
    name: colorName,
    tint: resolveChainedTint(
      layers.slice(0, colorBound).map((l) => l?.outlineColorTint),
      colorTint,
    ),
    overprint:
      firstDefinedBoolean(
        layers.slice(0, colorBound).map((l) => l?.outlineColorOverprint),
      ) ?? colorOverprint,
  };
};

/**
 * 장식선(밑줄/취소선)의 색상·tint·overprint를 레이어 결합 규칙으로 해석한다.
 * 명시적 장식 색상이 없으면 본문 색상 결정 레이어 이하의 장식 tint/overprint만 적용한다.
 *
 * @param inline - 인라인 스타일 레이어
 * @param declaredTextStyle - 문단/프레임 선언 텍스트 스타일 레이어
 * @param inherit - 상속 스타일 레이어
 * @param kind - 장식선 종류
 * @param fallbackInherit - 최하위 폴백 상속 레이어
 * @returns 결합 해석된 장식선 페인트
 * @throws 없음
 */
export const resolveTextDecorationPaint = (
  inline: TextInlineStyle | undefined,
  declaredTextStyle: TextStyle | undefined,
  inherit: Partial<InheritStyle>,
  kind: TextDecorationKind,
  fallbackInherit?: InheritFallback,
): ResolvedTextPaint => {
  const colorKey = kind === "underline" ? "underlineColor" : "breaklineColor";
  const tintKey = kind === "underline" ? "underlineColorTint" : "breaklineColorTint";
  const opKey = kind === "underline" ? "underlineColorOverprint" : "breaklineColorOverprint";
  const layers: ReadonlyArray<TextColorLayer | undefined> = [
    inline,
    declaredTextStyle,
    inherit,
    fallbackInherit,
  ];
  const decoIdx = findWinningColorIndex(layers, colorKey);
  if (decoIdx >= 0) {
    const bound = decoIdx + 1;
    return {
      name: normalizeInheritedColorName(layers[decoIdx]?.[colorKey]),
      tint: resolveChainedTint(
        layers.slice(0, bound).map((layer) => layer?.[tintKey]),
        100,
      ),
      overprint: firstDefinedBoolean(
        layers.slice(0, bound).map((layer) => layer?.[opKey]),
      ),
    };
  }
  const basePaint = resolveTextRunPaint(
    inline,
    declaredTextStyle,
    inherit,
    "color",
    fallbackInherit,
  );
  const baseColorIdx = findWinningColorIndex(layers, "color");
  const baseBound = baseColorIdx >= 0 ? baseColorIdx + 1 : layers.length;
  return {
    name: basePaint.name,
    tint: resolveChainedTint(
      layers.slice(0, baseBound).map((layer) => layer?.[tintKey]),
      basePaint.tint,
    ),
    overprint:
      firstDefinedBoolean(
        layers.slice(0, baseBound).map((layer) => layer?.[opKey]),
      ) ?? basePaint.overprint,
  };
};

/**
 * 텍스트 run의 색상 이름과 tint를 해석한다(기존 하위 호환 API).
 *
 * @param inline - 인라인 스타일 레이어
 * @param textStyle - 문단/프레임 텍스트 스타일 레이어
 * @param inherit - 상속 스타일 레이어
 * @param kind - `'color'` 또는 `'outline'`
 * @param fallbackInherit - 최하위 폴백 상속 레이어
 * @returns 색상 이름과 tint
 * @throws 없음
 */
export const resolveTextRunPaintColor = (
  inline: TextInlineStyle | undefined,
  textStyle: TextStyle | undefined,
  inherit: Partial<InheritStyle>,
  kind: "color" | "outline",
  fallbackInherit?: InheritFallback,
): { name: string; tint: number } => {
  const paint = resolveTextRunPaint(
    inline,
    textStyle,
    inherit,
    kind,
    fallbackInherit,
  );
  return { name: paint.name, tint: paint.tint };
};

/**
 * 외곽선 overprint를 레이어 결합 규칙으로 해석한다.
 *
 * @param inline - 인라인 스타일 레이어
 * @param style - 문단/프레임 텍스트 스타일 레이어
 * @param inherit - 상속 스타일 레이어
 * @param fallbackInherit - 최하위 폴백 상속 레이어
 * @returns 해석된 overprint 또는 undefined
 * @throws 없음
 */
export const resolveTextOutlineOverprint = (
  inline: TextInlineStyle | undefined,
  style: TextStyle | undefined,
  inherit: Partial<InheritStyle>,
  fallbackInherit?: InheritFallback,
): boolean | undefined =>
  resolveTextRunPaint(inline, style, inherit, "outline", fallbackInherit).overprint;

/**
 * 외곽선 overprint가 활성인지 판정한다.
 *
 * @param declaredOrEffective - 선언 또는 유효 문단/프레임 텍스트 스타일
 * @param inlineStyle - 인라인 스타일
 * @param inherit - 상속 스타일 레이어
 * @returns 외곽선이 있고 overprint가 true이면 true
 * @throws 없음
 */
export const resolveTextOutlineOverprintActive = (
  declaredOrEffective: TextStyle | undefined,
  inlineStyle: TextInlineStyle | undefined,
  inherit: Partial<InheritStyle> = {},
): boolean =>
  isPositiveFiniteNumber(inlineStyle?.outline ?? declaredOrEffective?.outline ?? inherit.outline ?? 0) &&
  resolveTextOutlineOverprint(inlineStyle, declaredOrEffective, inherit) === true;
