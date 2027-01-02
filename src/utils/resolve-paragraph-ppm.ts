/**
 * 문단 요소의 pixels-per-mm을 조회하는 공용 헬퍼.
 *
 * `_findPageElement`는 `LayoutTextFrameElement`의 private 메서드라 엔진
 * 미노출 계약 하에 구조적 캐스팅이 필요하다 — 그 캐스팅과 `DEFAULT_PPM`
 * 폴백을 이 모듈 한 곳에 격리한다 (감사 REF-2: ppm 폴백 3.78 + 프라이빗
 * 캐스팅의 N중 복제 제거).
 *
 * @file src/utils/resolve-paragraph-ppm.ts
 */

import { DEFAULT_PPM } from "@/constants/defaults";
import { resolveHostPpm } from "./host-context";

/** `_findPageElement` 최소 계약 — engine.ppm만 소비한다. */
type PpmPageElement = {
  engine?: { ppm: number } | null;
};

/**
 * 문단 요소가 속한 페이지의 ppm을 조회한다.
 *
 * @param textFrame - ppm을 조회할 문단 요소 (`_findPageElement` 소유)
 * @returns pixels-per-mm. 페이지 엔진 부재 시 `DEFAULT_PPM` (3.78).
 * @throws 없음
 * @example
 * ```ts
 * const ppm = resolveTextFramePpm(textFrame);
 * const px = mmValue * ppm;
 * ```
 */
export function resolveTextFramePpm(textFrame: HTMLElement): number {
  const pageEl = (textFrame as unknown as {
    _findPageElement: () => PpmPageElement | null;
  })._findPageElement();
  return pageEl?.engine?.ppm ?? resolveHostPpm(textFrame, DEFAULT_PPM);
}