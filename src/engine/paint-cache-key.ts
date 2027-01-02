/**
 * 페인트/레이아웃 캐시 키 및 리소스 스냅샷 동등성 비교 SSOT (L2 DOM-free).
 *
 * 동일한 `EngineResources` 객체 및 `ColorRegistry` 인스턴스 참조가 유지된 채
 * `colorRegistry.revision`만 증가한 경우(예: `init()`, `bumpStyleRevision()`)에도
 * 캐시 무효화를 놓치지 않도록 리비전을 함께 캡처·비교한다 (`BUG-#2`, `RF-07`).
 *
 * @file src/engine/paint-cache-key.ts
 */

import type { InkManagerConfig } from "@/types";
import type { ColorRegistryEngine, EngineResources } from "./types";
import { getInkManagerKey } from "./color-resolver";

export type PaintResourceSnapshot = {
  readonly ppm: number;
  readonly fontLoader: unknown;
  readonly fontLoaderRevision: number;
  readonly colorRegistry: ColorRegistryEngine | undefined;
  readonly colorRegistryRevision: number;
  readonly inkManagerKey: string;
};

/**
 * `ColorRegistryEngine`의 현재 리비전을 유한 정수로 정규화해 반환한다.
 *
 * @param cr - 색상 레지스트리 엔진 (undefined 허용)
 * @returns 유한 정수 리비전, 없거나 비유한이면 `0`
 * @throws 없음
 */
export const getColorRegistryRevision = (
  cr: ColorRegistryEngine | undefined,
): number => {
  const rev = cr?.revision;
  if (typeof rev === "number" && Number.isFinite(rev) && Number.isInteger(rev)) {
    return rev;
  }
  return 0;
};

/**
 * `FontLoaderEngine`의 현재 리비전을 유한 정수로 정규화해 반환한다.
 *
 * @param fl - 폰트 로더 엔진 (undefined 허용)
 * @returns 유한 정수 리비전, 없거나 비유한이면 `0`
 * @throws 없음
 */
export const getFontLoaderRevision = (
  fl: { readonly revision?: number } | undefined,
): number => {
  const rev = fl?.revision;
  return typeof rev === "number" && Number.isFinite(rev) && Number.isInteger(rev)
    ? rev
    : 0;
};

/**
 * 페인트 캐시 구분용 결정적 문자열 키를 생성한다.
 *
 * @param cr - 색상 레지스트리 엔진
 * @param inkManager - 잉크 매니저 설정
 * @param fl - 폰트 로더 엔진 (선택)
 * @returns `cr:<rev>\x00fl:<rev>\x00im:<inkKey>` 형식 캐시 키
 * @throws 없음
 */
export const buildPaintCacheKey = (
  cr: ColorRegistryEngine | undefined,
  inkManager?: InkManagerConfig,
  fl?: { readonly revision?: number },
): string =>
  `cr:${getColorRegistryRevision(cr)}\x00fl:${getFontLoaderRevision(fl)}\x00im:${getInkManagerKey(inkManager)}`;

/**
 * 현재 `EngineResources`의 비교용 불변 스냅샷을 캡처한다.
 *
 * @param res - 엔진 리소스 번들
 * @returns 캡처 시점의 `colorRegistryRevision`과 `fontLoaderRevision`을 포함한 스냅샷
 * @throws 없음
 */
export const capturePaintResourceSnapshot = (
  res: EngineResources,
): PaintResourceSnapshot => ({
  ppm: res.ppm,
  fontLoader: res.fontLoader,
  fontLoaderRevision: getFontLoaderRevision(res.fontLoader),
  colorRegistry: res.colorRegistry,
  colorRegistryRevision: getColorRegistryRevision(res.colorRegistry),
  inkManagerKey: getInkManagerKey(res.inkManager),
});

/**
 * 두 `EngineResources`가 레이아웃/페인트 입력으로 동등한지 판정한다.
 *
 * `next === prev`여도 `prevColorRevision` 또는 `prevFontRevision`이 주어졌고
 * 현재 리비전과 다르면 `false`를 반환해 리비전 기반 변경을 놓치지 않는다.
 *
 * @param next - 새 리소스 번들
 * @param prev - 기존 리소스 번들
 * @param prevColorRevision - 이전 리소스 수용 시점의 `colorRegistry.revision`
 * @param prevFontRevision - 이전 리소스 수용 시점의 `fontLoader.revision`
 * @returns 동등하면 `true`
 * @throws 없음
 */
export const arePaintResourcesEquivalent = (
  next: EngineResources,
  prev: EngineResources,
  prevColorRevision?: number,
  prevFontRevision?: number,
): boolean => {
  const nextColorRev = getColorRegistryRevision(next.colorRegistry);
  if (prevColorRevision !== undefined && nextColorRev !== prevColorRevision) {
    return false;
  }
  const nextFontRev = getFontLoaderRevision(next.fontLoader);
  if (prevFontRevision !== undefined && nextFontRev !== prevFontRevision) {
    return false;
  }
  if (next === prev) {
    return true;
  }
  return (
    next.ppm === prev.ppm &&
    next.fontLoader === prev.fontLoader &&
    next.colorRegistry === prev.colorRegistry &&
    getInkManagerKey(next.inkManager) === getInkManagerKey(prev.inkManager)
  );
};
