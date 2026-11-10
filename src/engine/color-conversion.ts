/**
 * CMYK → RGB 색상 변환 순수 함수 (Node.js 호환, DOM 무의존).
 *
 * `ColorRegistry`(브라우저)와 `ColorRegistryEngineImpl`(Node 엔진)이 공유하는
 * 단일 소스이다. 과거 두 레지스트리가 승산식/가산식을 각자 구현해 검은 잉크(k)가
 * 포함된 중간 톤 색상이 어긋나던 문제를 이 모듈로 통합했다
 * (표준은 docs/RESOURCE.md §3.6의 승산식).
 *
 * @file src/engine/color-conversion.ts
 */

import type { CMYKColor, RGBColor } from "@/types";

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
  const { c, m, y, k } = cmyk;

  const c_ = Math.min(1, Math.max(0, c / 255));
  const m_ = Math.min(1, Math.max(0, m / 255));
  const y_ = Math.min(1, Math.max(0, y / 255));
  const k_ = Math.min(1, Math.max(0, k / 255));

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
  const { r, g, b } = rgb;
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`.toUpperCase();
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
  const clamped = Math.min(1, Math.max(0, opacity));
  return Math.round(clamped * 255).toString(16).padStart(2, '0').toUpperCase();
}
