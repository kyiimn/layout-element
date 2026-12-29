import type { InheritStyle, TextInlineStyle, TextStyle } from "@/types";
import { normalizeTint } from "@/utils/normalize-tint";
import { firstDefinedBoolean, firstFinite, firstNonEmpty } from "./paragraph-text-utils";

const explicitOutlineColor = (
  inline: TextInlineStyle | undefined,
  style: TextStyle | undefined,
  inherit: Partial<InheritStyle>,
): string => firstNonEmpty(inline?.outlineColor, style?.outlineColor, inherit.outlineColor);

export const resolveTextRunPaintColor = (
  inline: TextInlineStyle | undefined,
  textStyle: TextStyle | undefined,
  inherit: Partial<InheritStyle>,
  kind: "color" | "outline",
): { name: string; tint: number } => {
  const color = firstNonEmpty(inline?.color, textStyle?.color, inherit.color);
  const colorTint = firstFinite([inline?.colorTint, textStyle?.colorTint, inherit.colorTint], 100);
  if (kind === "color") return { name: color, tint: normalizeTint(colorTint) ?? 100 };

  const outline = explicitOutlineColor(inline, textStyle, inherit);
  const tint = firstFinite(
    [inline?.outlineColorTint, textStyle?.outlineColorTint, inherit.outlineColorTint],
    outline !== "" ? 100 : colorTint,
  );
  return { name: outline || color, tint: normalizeTint(tint) ?? 100 };
};

export const resolveTextOutlineOverprint = (
  inline: TextInlineStyle | undefined,
  style: TextStyle | undefined,
  inherit: Partial<InheritStyle>,
): boolean | undefined => {
  const overprint = firstDefinedBoolean(
    [inline?.outlineColorOverprint, style?.outlineColorOverprint, inherit.outlineColorOverprint],
  );
  if (overprint !== undefined || explicitOutlineColor(inline, style, inherit) !== "") {
    return overprint;
  }
  return firstDefinedBoolean([inline?.colorOverprint, style?.colorOverprint, inherit.colorOverprint]);
};

export const resolveTextOutlineOverprintActive = (
  effective: TextStyle | undefined,
  inlineStyle: TextInlineStyle | undefined,
): boolean =>
  (inlineStyle?.outline ?? effective?.outline ?? 0) > 0 &&
  resolveTextOutlineOverprint(inlineStyle, effective, {}) === true;
