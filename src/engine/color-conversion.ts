/**
 * CMYK/Lab → RGB 색상 변환 순수 함수 (Node.js 호환, DOM 무의존).
 *
 * `ColorRegistry`(브라우저)와 `ColorRegistryEngineImpl`(Node 엔진)이 공유하는
 * 단일 소스이다. 과거 두 레지스트리가 승산식/가산식을 각자 구현해 검은 잉크(k)가
 * 포함된 중간 톤 색상이 어긋나던 문제를 이 모듈로 통합했다
 * (표준은 docs/RESOURCE.md §3.6의 승산식).
 *
 * CIE Lab(D50) → Bradford D50→D65 → sRGB 변환, Tint 백지 보간,
 * 감산 잉크 화면 합성은 Phase 1(`@publix/imaging` lab-conversion.ts)의
 * 수학 스펙과 완전 동일한 상수·수식을 사용한다.
 *
 * @file src/engine/color-conversion.ts
 */

import type { CMYKColor, LabColor, RGBColor } from "@/types";

type Vec3 = readonly [number, number, number];
type Mat3 = readonly [Vec3, Vec3, Vec3];

/** CIE D50 reference white (ICC PCS white point). */
const D50_WHITE: Vec3 = [0.96422, 1, 0.82521];

/** Bradford D50 → D65 chromatic adaptation matrix (ICC.1:2010 Annex E). */
const BRADFORD_D50_TO_D65: Mat3 = [
  [0.9555766, -0.0230393, 0.0631636],
  [-0.0282895, 1.0099416, 0.0210077],
  [0.0122982, -0.020483, 1.3299098],
];

/** XYZ (D65) → linear sRGB matrix (IEC 61966-2-1). */
const XYZ_D65_TO_LINEAR_SRGB: Mat3 = [
  [3.2404542, -1.5371385, -0.4985314],
  [-0.969266, 1.8760108, 0.041556],
  [0.0556434, -0.2040259, 1.0572252],
];

/** CIE Lab piecewise transfer constants: (6/29)^3 and 24389/27. */
const LAB_EPSILON = 216 / 24389;
const LAB_KAPPA = 24389 / 27;

/** sRGB transfer function threshold and constants (IEC 61966-2-1). */
const SRGB_LINEAR_THRESHOLD = 0.0031308;
const SRGB_SLOPE = 12.92;
const SRGB_SCALE = 1.055;
const SRGB_OFFSET = 0.055;
const SRGB_GAMMA = 2.4;

/** Tolerance used when deciding whether linear sRGB values are inside [0, 1]. */
const GAMUT_EPSILON = 1e-4;

/**
 * Clamps a number to the inclusive [0, 1] interval.
 *
 * @param value - Input value.
 * @returns Clamped value in [0, 1].
 * @throws This function does not throw.
 */
const clamp01 = (value: number): number =>
  Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));

/**
 * Clamps a numeric value to the inclusive [0, 255] byte interval.
 *
 * @param value - Input value.
 * @returns Clamped value; non-finite input maps to 0.
 * @throws This function does not throw.
 */
const clampByte = (value: number): number =>
  Math.max(0, Math.min(255, Number.isFinite(value) ? value : 0));

/**
 * Clamps a percentage to the inclusive [0, 100] interval.
 *
 * @param value - Input percentage.
 * @returns Clamped percentage; non-finite input maps to 0.
 * @throws This function does not throw.
 */
const clampPercent = (value: number): number =>
  Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));

/**
 * Normalizes negative zero to positive zero for stable numeric output.
 *
 * @param value - Numeric value.
 * @returns `0` when `value` is `-0` or `0`, otherwise `value`.
 * @throws This function does not throw.
 */
const normalizeZero = (value: number): number => (value === 0 ? 0 : value);

/**
 * Multiplies a 3×3 matrix by a 3-element column vector.
 *
 * @param matrix - Row-major 3×3 matrix.
 * @param vector - Column vector.
 * @returns Resulting column vector.
 * @throws This function does not throw.
 */
const applyMatrix3 = (matrix: Mat3, vector: Vec3): Vec3 => {
  const [row0, row1, row2] = matrix;
  const [x, y, z] = vector;
  return [
    row0[0] * x + row0[1] * y + row0[2] * z,
    row1[0] * x + row1[1] * y + row1[2] * z,
    row2[0] * x + row2[1] * y + row2[2] * z,
  ];
};

/**
 * Applies the inverse CIE Lab transfer function `f⁻¹(t)`.
 *
 * @param t - Transformed component (`fx`, `fy` or `fz`).
 * @returns Linear tristimulus ratio relative to the reference white.
 * @throws This function does not throw.
 */
const labInverse = (t: number): number => {
  const cubed = t * t * t;
  return cubed > LAB_EPSILON ? cubed : (116 * t - 16) / LAB_KAPPA;
};

/**
 * Converts CIE Lab (D50) to XYZ (D50).
 *
 * @param lab - CIE Lab color with D50 white point.
 * @returns XYZ tristimulus values relative to D50.
 * @throws This function does not throw.
 */
const labD50ToXyzD50 = (lab: LabColor): Vec3 => {
  const fy = (lab.l + 16) / 116;
  const fx = fy + lab.a / 500;
  const fz = fy - lab.b / 200;
  return [
    labInverse(fx) * D50_WHITE[0],
    labInverse(fy) * D50_WHITE[1],
    labInverse(fz) * D50_WHITE[2],
  ];
};

/**
 * Converts a linear-light sRGB channel (0–1) to encoded sRGB (0–1).
 *
 * @param linear - Linear-light sRGB value in 0–1.
 * @returns Gamma-encoded sRGB value in 0–1.
 * @throws This function does not throw.
 */
const linearToSrgbChannel = (linear: number): number =>
  linear <= SRGB_LINEAR_THRESHOLD
    ? SRGB_SLOPE * linear
    : SRGB_SCALE * Math.pow(linear, 1 / SRGB_GAMMA) - SRGB_OFFSET;

/**
 * CMYK(0~255 범위)를 RGB(0~255)로 변환한다.
 *
 * 표준 인쇄 변환 공식(승산식)을 사용한다:
 *   r = round(255 * (1 - c/255) * (1 - k/255))
 *   g = round(255 * (1 - m/255) * (1 - k/255))
 *   b = round(255 * (1 - y/255) * (1 - k/255))
 *
 * 검은 잉크(k)가 포함된 중간 톤이 검은색으로 붕괴하는 이전 가산식
 * (`1 - min(1, c_ + k_)`) 버그를 수정한 공식이다.
 *
 * @param cmyk - CMYK 색상값 (0~255)
 * @returns RGB 색상값 (0~255)
 *
 * @example
 * ```ts
 * cmykToRgb({ c: 0, m: 0, y: 0, k: 255 }); // { r: 0, g: 0, b: 0 } (K100 검정)
 * cmykToRgb({ c: 128, m: 0, y: 0, k: 128 }); // { r: 64, g: 128, b: 128 } (중간 톤)
 * ```
 */
export function cmykToRgb(cmyk: CMYKColor): RGBColor {
  if (typeof cmyk !== 'object' || cmyk === null) {
    return { r: 0, g: 0, b: 0 };
  }
  const { c, m, y, k } = cmyk;

  const safe = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v / 255)) : 0);
  const c_ = safe(c);
  const m_ = safe(m);
  const y_ = safe(y);
  const k_ = safe(k);

  const r = Math.round(255 * (1 - c_) * (1 - k_));
  const g = Math.round(255 * (1 - m_) * (1 - k_));
  const b = Math.round(255 * (1 - y_) * (1 - k_));

  return { r, g, b };
}

/**
 * RGB를 `#RRGGBB` hex 문자열(대문자)로 변환한다.
 *
 * @param rgb - RGB 색상 값 (0~255)
 * @returns #RRGGBB hex 문자열 (대문자)
 */
export function rgbToHex(rgb: RGBColor): string {
  if (typeof rgb !== 'object' || rgb === null) return '#000000';
  const toHexByte = (channel: number): string =>
    normalizeZero(Math.round(clampByte(channel)))
      .toString(16)
      .padStart(2, '0');
  return `#${toHexByte(rgb.r)}${toHexByte(rgb.g)}${toHexByte(rgb.b)}`.toUpperCase();
}

/**
 * 0~1 투명도 값을 2자리 hex alpha 문자열로 변환한다.
 *
 * CSS `opacity`와 동일한 0~1 범위를 받아 `00`(완전 투명) ~ `FF`(완전 불투명)
 * hex 2자리로 변환한다. `getCSSColor()`가 반환한 `#RRGGBB` hex 뒤에 결합하여
 * `#RRGGBBAA` 형태의 8자리 hex 색상을 만드는 데 사용한다.
 *
 * @param opacity - 0~1 범위의 투명도. 범위를 벗어나면 clamp 처리된다.
 * @returns 2자리 hex alpha 문자열 (`00`~`FF`)
 */
export function opacityToHex(opacity: number): string {
  if (!Number.isFinite(opacity)) return '00';
  const clamped = Math.min(1, Math.max(0, opacity));
  return Math.round(clamped * 255).toString(16).padStart(2, '0').toUpperCase();
}

/**
 * CIE Lab(D50)을 Bradley D50→D65 색순응 + IEC 61966-2-1 감마 인코딩으로
 * 화면 표시용 sRGB(0~255)로 변환한다.
 *
 * @param lab - CIE Lab 색상 (D50 백색점)
 * @returns sRGB 채널 (0~255) 및 색역 이탈 여부
 * @throws {RangeError} lab이 null/비객체이거나 l/a/b 중 비유한 값이 포함된 경우
 *
 * @example
 * ```ts
 * labD50ToSrgb({ l: 100, a: 0, b: 0 }); // { r: 255, g: 255, b: 255, outOfGamut: false }
 * labD50ToSrgb({ l: 50, a: 120, b: 100 }).outOfGamut; // true
 * ```
 */
export function labD50ToSrgb(lab: LabColor): RGBColor & { outOfGamut: boolean } {
  if (typeof lab !== 'object' || lab === null) {
    throw new RangeError('labD50ToSrgb requires a non-null Lab color object');
  }
  const labL = lab.l;
  const labA = lab.a;
  const labB = lab.b;
  if (!Number.isFinite(labL) || !Number.isFinite(labA) || !Number.isFinite(labB)) {
    throw new RangeError(
      `labD50ToSrgb requires finite Lab coordinates, got (${String(labL)}, ${String(labA)}, ${String(labB)})`,
    );
  }
  const xyzD50 = labD50ToXyzD50({ l: labL, a: labA, b: labB });
  const xyzD65 = applyMatrix3(BRADFORD_D50_TO_D65, xyzD50);
  const linear = applyMatrix3(XYZ_D65_TO_LINEAR_SRGB, xyzD65);
  const hasNonFinite =
    !Number.isFinite(xyzD50[0]) ||
    !Number.isFinite(xyzD50[1]) ||
    !Number.isFinite(xyzD50[2]) ||
    !Number.isFinite(xyzD65[0]) ||
    !Number.isFinite(xyzD65[1]) ||
    !Number.isFinite(xyzD65[2]) ||
    !Number.isFinite(linear[0]) ||
    !Number.isFinite(linear[1]) ||
    !Number.isFinite(linear[2]);
  if (hasNonFinite) {
    if (labL > 100) return { r: 255, g: 255, b: 255, outOfGamut: true };
    if (labL < 0) return { r: 0, g: 0, b: 0, outOfGamut: true };
    const sat = labD50ToSrgb({
      l: Math.max(0, Math.min(100, labL)),
      a: Math.max(-128, Math.min(127, labA)),
      b: Math.max(-128, Math.min(127, labB)),
    });
    return { r: sat.r, g: sat.g, b: sat.b, outOfGamut: true };
  }
  const outOfGamut =
    linear[0] < -GAMUT_EPSILON ||
    linear[0] > 1 + GAMUT_EPSILON ||
    linear[1] < -GAMUT_EPSILON ||
    linear[1] > 1 + GAMUT_EPSILON ||
    linear[2] < -GAMUT_EPSILON ||
    linear[2] > 1 + GAMUT_EPSILON;
  const r = normalizeZero(Math.round(linearToSrgbChannel(clamp01(linear[0])) * 255));
  const g = normalizeZero(Math.round(linearToSrgbChannel(clamp01(linear[1])) * 255));
  const b = normalizeZero(Math.round(linearToSrgbChannel(clamp01(linear[2])) * 255));
  return { r, g, b, outOfGamut };
}

/**
 * RGB 색상에 Tint 퍼센트를 백지(255,255,255) 기준 선형 보간으로 적용한다.
 *
 * Tint는 불투명 망점 농도(SC-D3)이며 알파 채널을 사용하지 않는다.
 *
 * @param rgb - 기본 RGB 색상 (0~255)
 * @param tintPct - Tint 농도 (0~100, 범위 외 값은 클램프)
 * @returns Tint 적용 RGB 색상
 * @throws {RangeError} rgb가 null이거나 객체가 아닌 경우
 *
 * @example
 * ```ts
 * applyTintToRgb({ r: 0, g: 0, b: 0 }, 50); // { r: 128, g: 128, b: 128 }
 * ```
 */
export function applyTintToRgb(rgb: RGBColor, tintPct: number): RGBColor {
  if (typeof rgb !== 'object' || rgb === null) {
    throw new RangeError('applyTintToRgb requires a non-null RGB color object');
  }
  const factor = clampPercent(tintPct) / 100;
  const tintChannel = (channel: number): number =>
    normalizeZero(Math.round(255 - (255 - clampByte(channel)) * factor));
  return {
    r: tintChannel(rgb.r),
    g: tintChannel(rgb.g),
    b: tintChannel(rgb.b),
  };
}

/**
 * 여러 잉크를 감산 반사율 모델로 화면 합성한다:
 * `R_total(c) = ∏ R_i(c)`, `R_i(c) = 1 - (1 - c_i/255) · (t_i/100)`.
 *
 * @param inks - 대표 RGB와 Tint 퍼센트 목록
 * @returns 합성 RGB 색상 (0~255)
 * @throws {RangeError} inks가 배열이 아니거나 원소의 rgb가 유효한 객체가 아닌 경우
 *
 * @example
 * ```ts
 * blendSubtractiveInksToRgb([
 *   { rgb: { r: 0, g: 255, b: 255 }, tintPct: 100 },
 *   { rgb: { r: 255, g: 255, b: 0 }, tintPct: 100 },
 * ]); // { r: 0, g: 255, b: 0 }
 * ```
 */
export function blendSubtractiveInksToRgb(
  inks: ReadonlyArray<{ rgb: RGBColor; tintPct: number }>,
): RGBColor {
  if (!Array.isArray(inks)) {
    throw new RangeError('blendSubtractiveInksToRgb requires an array of tinted inks');
  }
  let redReflectance = 1;
  let greenReflectance = 1;
  let blueReflectance = 1;

  for (const ink of inks) {
    if (typeof ink !== 'object' || ink === null) {
      throw new RangeError('blendSubtractiveInksToRgb requires each ink to have a non-null rgb object');
    }
    const rgb = ink.rgb;
    if (typeof rgb !== 'object' || rgb === null) {
      throw new RangeError('blendSubtractiveInksToRgb requires each ink to have a non-null rgb object');
    }
    const r = rgb.r;
    const g = rgb.g;
    const b = rgb.b;
    const tint = clampPercent(ink.tintPct) / 100;
    redReflectance *= 1 - (1 - clampByte(r) / 255) * tint;
    greenReflectance *= 1 - (1 - clampByte(g) / 255) * tint;
    blueReflectance *= 1 - (1 - clampByte(b) / 255) * tint;
  }

  return {
    r: normalizeZero(Math.round(clampByte(redReflectance * 255))),
    g: normalizeZero(Math.round(clampByte(greenReflectance * 255))),
    b: normalizeZero(Math.round(clampByte(blueReflectance * 255))),
  };
}

/**
 * `#RRGGBB` hex 문자열을 RGB(0~255)로 변환한다.
 *
 * @param hex - `#RRGGBB` 형식의 hex 문자열
 * @returns RGB 색상 또는 파싱 불가 시 null
 * @throws 없음
 *
 * @example
 * ```ts
 * hexToRgb('#FF0000'); // { r: 255, g: 0, b: 0 }
 * ```
 */
export function hexToRgb(hex: string): RGBColor | null {
  if (typeof hex !== 'string') return null;
  const normalized = hex.trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(normalized)) return null;
  const value = parseInt(normalized.slice(1), 16);
  return {
    r: (value >> 16) & 0xff,
    g: (value >> 8) & 0xff,
    b: value & 0xff,
  };
}
