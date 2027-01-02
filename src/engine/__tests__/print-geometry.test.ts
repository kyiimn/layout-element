import { describe, expect, it } from "vitest";
import {
  identityTransform,
  rotationAboutCenterTransform,
  type AbsTransform,
} from "../affine-transform";
import {
  intersectPrintClipRect,
  isPrintRotated,
  isPrintTranslationOnly,
  resolvePrintRotationField,
} from "../print-geometry";

describe("print-geometry", () => {
  it("treats 0° and 360° as translation-only and 90°/180°/-180° as rotated", () => {
    expect(isPrintTranslationOnly(identityTransform())).toBe(true);
    expect(isPrintTranslationOnly(rotationAboutCenterTransform(0, 50, 50))).toBe(true);
    expect(isPrintTranslationOnly(rotationAboutCenterTransform(360, 50, 50))).toBe(true);
    expect(resolvePrintRotationField(rotationAboutCenterTransform(0, 50, 50))).toBeUndefined();
    expect(resolvePrintRotationField(rotationAboutCenterTransform(360, 50, 50))).toBeUndefined();

    for (const deg of [90, 180, -180]) {
      const t = rotationAboutCenterTransform(deg, 50, 50);
      expect(isPrintTranslationOnly(t)).toBe(false);
      expect(isPrintRotated(t)).toBe(true);
      expect(resolvePrintRotationField(t)).toBeDefined();
    }
  });

  it("defends non-finite transforms and rotation angles safely", () => {
    const nanT: AbsTransform = { a: Number.NaN, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const infT: AbsTransform = { a: 1, b: 0, c: 0, d: Number.POSITIVE_INFINITY, e: 0, f: 0 };
    expect(isPrintTranslationOnly(nanT)).toBe(false);
    expect(isPrintRotated(nanT)).toBe(false);
    expect(resolvePrintRotationField(nanT)).toBeUndefined();
    expect(resolvePrintRotationField(infT)).toBeUndefined();

    const clip = intersectPrintClipRect(
      { x: 0, y: 0, width: 50, height: 50 },
      { x: 10, y: 10, width: 30, height: 30 },
      Number.NaN,
    );
    expect(clip).toEqual({ x: 10, y: 10, width: 30, height: 30 });
  });
});
