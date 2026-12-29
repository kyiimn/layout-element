import type { InheritStyle, TextInlineStyle, TextStyle } from "@/types";
import { clampTintPercent } from "./tint";
import { firstDefinedBoolean } from "./paragraph-text-utils";

type InheritFallback = Partial<InheritStyle> | undefined;

/** 스타일 체인의 한 레이어가 보유할 수 있는 색상 필드. */
export type TextColorLayer = {
  color?: string;
  colorTint?: number;
  colorOverprint?: boolean;
  outlineColor?: string;
  outlineColorTint?: number;
  outlineColorOverprint?: boolean;
};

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
  key: "color" | "outlineColor",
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
  const colorName = colorIdx >= 0 ? (layers[colorIdx]?.color?.trim() ?? "") : "";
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
      name: layers[olIdx]?.outlineColor?.trim() ?? "",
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
 * @param effective - 유효 문단/프레임 텍스트 스타일
 * @param inlineStyle - 인라인 스타일
 * @returns 외곽선이 있고 overprint가 true이면 true
 * @throws 없음
 */
export const resolveTextOutlineOverprintActive = (
  effective: TextStyle | undefined,
  inlineStyle: TextInlineStyle | undefined,
): boolean =>
  (inlineStyle?.outline ?? effective?.outline ?? 0) > 0 &&
  resolveTextOutlineOverprint(inlineStyle, effective, {}) === true;
