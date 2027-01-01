/**
 * DOM 표면용 얇은 페인트 어댑터.
 *
 * `ColorRegistry` 싱글턴과 DOM 호스트(`x-layout-document.inkManager`)를 읽어
 * 순수 엔진(`resolveSurfacePaint`)에 백엔드/옵션을 주입하고, `data-overprint`
 * 속성 쓰기를 단일 경로(`syncDomOverprintAttr`)로 통제한다.
 *
 * @file src/utils/dom-paint-applier.ts
 */

import { ColorRegistry } from "@/resource";
import {
  resolveHostOverprintActive,
  resolveSurfacePaint,
  type ResolvedSurfacePaint,
  type SurfacePaintColorBackend,
  type SurfacePaintInput,
} from "@/engine/spot-color/surface-paint-engine";
import { resolveDomOverprintOptions } from "@/utils/css-color";

export { resolveHostOverprintActive };
export type { ResolvedSurfacePaint, SurfacePaintInput };

const DOM_COLOR_BACKEND: SurfacePaintColorBackend = {
  getCssColor(colorName, tint) {
    return ColorRegistry.getInstance().getCSSColor(colorName, tint);
  },
  getPrintColorSpec(colorName, options) {
    return ColorRegistry.getInstance().getPrintColorSpec(colorName, options);
  },
};

/**
 * DOM 호스트/섀도 루트에서 `data-overprint` 판정 기준이 되는 Element를 해석한다.
 *
 * @param host - 요소 또는 ShadowRoot (null/undefined 허용)
 * @returns 기준 Element 또는 판정 불가 시 `null`
 * @throws 없음
 */
export const resolveOverprintHostElement = (
  host: Element | ShadowRoot | null | undefined,
): Element | null => {
  if (!host) return null;
  if (host instanceof Element) return host;
  const shadowHost = (host as ShadowRoot).host;
  return shadowHost instanceof Element ? shadowHost : null;
};

/**
 * DOM 표면의 페인트를 공통 별색 엔진으로 결정한다.
 *
 * 호스트 문서의 `inkManager` 설정을 자동 주입하며, `ColorRegistry`를
 * 색 해석 백엔드로 연결한다.
 *
 * @param host - 요소 또는 ShadowRoot (문서 inkManager 조회 기준)
 * @param input - `inkManager`/`applyInkManagerOverrides`를 제외한 페인트 입력
 * @returns 가시성·CSS 색상·오버프린트·픽셀 폭 결정 결과
 * @throws 없음
 */
export const resolveDomSurfacePaint = (
  host: Element | ShadowRoot | null | undefined,
  input: Omit<SurfacePaintInput, "inkManager" | "applyInkManagerOverrides">,
): ResolvedSurfacePaint => {
  const hostEl = resolveOverprintHostElement(host);
  const overprintOpts = resolveDomOverprintOptions(hostEl);
  return resolveSurfacePaint(
    {
      ...input,
      ...(overprintOpts?.inkManager !== undefined
        ? {
            inkManager: overprintOpts.inkManager,
            applyInkManagerOverrides: overprintOpts.applyInkManagerOverrides ?? true,
          }
        : {}),
    },
    DOM_COLOR_BACKEND,
  );
};

/**
 * 요소의 `data-overprint` 속성을 활성 상태에 맞춰 동기화한다.
 *
 * @param el - 속성을 갱신할 DOM 요소
 * @param active - 오버프린트 활성 여부
 * @returns 없음
 * @throws 없음
 */
export const syncDomOverprintAttr = (el: Element, active: boolean): void => {
  if (active) {
    el.setAttribute("data-overprint", "true");
  } else {
    el.removeAttribute("data-overprint");
  }
};
