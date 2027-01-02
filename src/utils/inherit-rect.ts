/**
 * 상속 스타일(`InheritStyle`) 기반 콘텐츠 요소 사각형 헬퍼 SSOT.
 *
 * `image.element.ts`와 `text-frame.element.ts`의 중복 getter를 통합하고,
 * 기존 `relLeft`에서 누락되었던 `!parentModel` 가드를 함께 보완한다.
 *
 * @file src/utils/inherit-rect.ts
 */

import type { InheritStyle } from "@/types";

export function getInheritedRelLeft(
  inheritStyle: InheritStyle | undefined,
  parentModel: unknown,
): number {
  if (!inheritStyle || !parentModel) return 0;
  return inheritStyle.paddingLeft || 0;
}

export function getInheritedRelTop(
  inheritStyle: InheritStyle | undefined,
  parentModel: unknown,
): number {
  if (!inheritStyle || !parentModel) return 0;
  return inheritStyle.paddingTop || 0;
}

export function getInheritedAbsWidth(inheritStyle: InheritStyle | undefined): number {
  if (!inheritStyle) return 0;
  return inheritStyle.parentWidth;
}

export function getInheritedAbsHeight(inheritStyle: InheritStyle | undefined): number {
  if (!inheritStyle) return 0;
  return inheritStyle.parentHeight;
}
