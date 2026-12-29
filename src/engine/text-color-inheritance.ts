import type { InheritStyle, TextInlineStyle, TextStyle } from "@/types";
import { clampTintPercent } from "./tint";
import { firstDefinedBoolean, firstNonEmpty } from "./paragraph-text-utils";

type InheritFallback = Partial<InheritStyle> | undefined;

const explicitOutlineColor = (
  inline: TextInlineStyle | undefined,
  style: TextStyle | undefined,
  inherit: Partial<InheritStyle>,
  fallbackInherit?: InheritFallback,
): string => firstNonEmpty(
  inline?.outlineColor,
  style?.outlineColor,
  inherit.outlineColor,
  fallbackInherit?.outlineColor,
);


/** 4단계 스타일 체인에서 tint를 해석한다(명시적 비유한 값 → 0). */
const resolveChainedTint = (
  values: Array<number | undefined>,
  fallback: number,
): number => {
  const found = values.find((value) => value !== undefined);
  return found === undefined ? fallback : clampTintPercent(found);
};

export const resolveTextRunPaintColor = (
  inline: TextInlineStyle | undefined,
  textStyle: TextStyle | undefined,
  inherit: Partial<InheritStyle>,
  kind: "color" | "outline",
  fallbackInherit?: InheritFallback,
): { name: string; tint: number } => {
  const color = firstNonEmpty(
    inline?.color,
    textStyle?.color,
    inherit.color,
    fallbackInherit?.color,
  );
  const colorTint = resolveChainedTint(
    [
      inline?.colorTint,
      textStyle?.colorTint,
      inherit.colorTint,
      fallbackInherit?.colorTint,
    ],
    100,
  );
  if (kind === "color") return { name: color, tint: colorTint };

  const outline = explicitOutlineColor(inline, textStyle, inherit, fallbackInherit);
  const tint = resolveChainedTint(
    [
      inline?.outlineColorTint,
      textStyle?.outlineColorTint,
      inherit.outlineColorTint,
      fallbackInherit?.outlineColorTint,
    ],
    outline !== "" ? 100 : colorTint,
  );
  return { name: outline || color, tint };
};

export const resolveTextOutlineOverprint = (
  inline: TextInlineStyle | undefined,
  style: TextStyle | undefined,
  inherit: Partial<InheritStyle>,
  fallbackInherit?: InheritFallback,
): boolean | undefined => {
  const overprint = firstDefinedBoolean(
    [
      inline?.outlineColorOverprint,
      style?.outlineColorOverprint,
      inherit.outlineColorOverprint,
      fallbackInherit?.outlineColorOverprint,
    ],
  );
  if (overprint !== undefined || explicitOutlineColor(inline, style, inherit, fallbackInherit) !== "") {
    return overprint;
  }
  return firstDefinedBoolean(
    [
      inline?.colorOverprint,
      style?.colorOverprint,
      inherit.colorOverprint,
      fallbackInherit?.colorOverprint,
    ],
  );
};

export const resolveTextOutlineOverprintActive = (
  effective: TextStyle | undefined,
  inlineStyle: TextInlineStyle | undefined,
): boolean =>
  (inlineStyle?.outline ?? effective?.outline ?? 0) > 0 &&
  resolveTextOutlineOverprint(inlineStyle, effective, {}) === true;
