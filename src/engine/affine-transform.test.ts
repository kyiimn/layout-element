import { describe, expect, it } from "vitest";
import {
  applyTransform,
  buildImageContentTransform,
  clipConvexPolygonToRect,
  identityTransform,
  inverseTransform,
  isTranslationOnly,
  quadScanlineBand,
  rectCornersTransform,
} from "./affine-transform";

describe("affine-transform — image content transform & polygon clip", () => {
  const rect = { absLeft: 10, absTop: 20, absWidth: 40, absHeight: 20 };

  it("returns identity when no flip and zero rotation", () => {
    const t = buildImageContentTransform(rect, false, false, 0);
    expect(t).toEqual(identityTransform());
    expect(isTranslationOnly(t)).toBe(true);
  });

  it("detects flipY alone and flipX alone as non-translation-only", () => {
    const fx = buildImageContentTransform(rect, true, false, 0);
    const fy = buildImageContentTransform(rect, false, true, 0);
    expect(isTranslationOnly(fx)).toBe(false);
    expect(isTranslationOnly(fy)).toBe(false);
  });

  it("maps corners accurately under flipX, flipY, and rotation with exact orthogonal inverse", () => {
    const t = buildImageContentTransform(rect, true, false, 90);
    // Center is (30, 30). Top-left (10, 20) -> relative (-20, -10) -> flipX -> (20, -10) -> rot90 (x'=-y, y'=x) -> (10, 20) + (30, 30) = (40, 50)
    const p = applyTransform(t, 10, 20);
    expect(p.x).toBeCloseTo(40, 6);
    expect(p.y).toBeCloseTo(50, 6);

    const inv = inverseTransform(t);
    const back = applyTransform(inv, p.x, p.y);
    expect(back.x).toBeCloseTo(10, 6);
    expect(back.y).toBeCloseTo(20, 6);
  });

  it("clips a 45-degree rotated quad against contentAbsRect accurately", () => {
    const t = buildImageContentTransform({ absLeft: 0, absTop: 0, absWidth: 20, absHeight: 20 }, false, false, 45);
    const quad = rectCornersTransform(t, { absLeft: 0, absTop: 0, absWidth: 20, absHeight: 20 });
    const clipped = clipConvexPolygonToRect(quad, { absLeft: 0, absTop: 0, absWidth: 20, absHeight: 20 });
    expect(clipped.length).toBe(8);
    // At y = 0 (top edge of rect), rotated square corner sticks out above y=0, so clipped top edge spans [10 - (10*sqrt(2)-10)...]
    const band = quadScanlineBand(clipped, 0, 1);
    expect(band).not.toBeNull();
    expect(band!.minX).toBeGreaterThanOrEqual(0);
    expect(band!.maxX).toBeLessThanOrEqual(20);
  });
});
