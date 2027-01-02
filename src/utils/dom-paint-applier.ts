/**
 * DOM 표면용 얇은 페인트 어댑터.
 *
 * `ColorRegistry` 싱글턴과 DOM 호스트(`x-layout-document.inkManager`)를 읽어
 * 순수 엔진(`resolveSurfacePaint`)에 백엔드/옵션을 주입하고, `data-overprint`
 * 속성 쓰기를 단일 경로(`syncDomOverprintAttr`)로 통제한다.
 *
 * @file src/utils/dom-paint-applier.ts
 */

import {
  resolveHostOverprintActive,
  resolveSurfacePaint,
  type ResolvedSurfacePaint,
  type SurfacePaintInput,
} from "@/engine/spot-color/surface-paint-engine";
import {
  isSkippableShapePaintColorName,
  resolveImplicitBlackColorName,
} from "@/engine/spot-color/plate-identity";
import { isPositiveFiniteNumber } from "@/engine/spot-color/safe-record";
import { opacityToHex } from "@/engine/color-conversion";
import {
  DOM_COLOR_BACKEND,
  resolveDomOverprintOptions,
  resolveShapePaintCssColor,
} from "@/utils/css-color";

export { resolveHostOverprintActive };
export type { ResolvedSurfacePaint, SurfacePaintInput };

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

/** DOM 표면 페인트 입력 — `geometryVisible` 명시 필수 (RF-08 재발 방지). */
export type DomSurfacePaintInput = Omit<
  SurfacePaintInput,
  "inkManager" | "applyInkManagerOverrides" | "geometryVisible"
> & {
  geometryVisible: boolean;
};

/**
 * DOM 표면의 페인트를 공통 별색 엔진으로 결정한다.
 *
 * 호스트 문서의 `inkManager` 설정을 자동 주입하며, `ColorRegistry`를
 * 색 해석 백엔드로 연결한다.
 *
 * @param host - 요소 또는 ShadowRoot (문서 inkManager 조회 기준)
 * @param input - `inkManager`/`applyInkManagerOverrides`를 제외하고 `geometryVisible`을 필수로 갖는 페인트 입력
 * @returns 가시성·CSS 색상·오버프린트·픽셀 폭 결정 결과
 * @throws 없음
 */
export const resolveDomSurfacePaint = (
  host: Element | ShadowRoot | null | undefined,
  input: DomSurfacePaintInput,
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

/** `applyDomBackgroundPaint` 입력. */
export interface DomBackgroundPaintInput {
  /** 배경 색상명 (빈/미지정이면 비렌더링) */
  colorName: string | undefined;
  /** 배경 Tint (0–100) */
  tint?: number;
  /** 요소 전체 opacity (undefined = 1) */
  opacity?: number;
  /** 배경 채널 opacity (undefined = 1) */
  channelOpacity?: number;
  /** 배경 overprint */
  overprint?: boolean;
  /** 기하 가시성 (명시 필수 — RF-08 재발 방지) */
  geometryVisible: boolean;
  /** 사전 해석된 CSS 색상 */
  preResolvedCssColor?: string;
  /** true면 배경을 명시적 `'transparent'`로 덮는다(타원/직선 shape) */
  forceTransparent?: boolean;
}

/** `applyDomBackgroundPaint` 결과. */
export interface DomBackgroundPaintResult {
  /** 실제 적용된 배경 CSS 색상 (opacity hex 포함) */
  cssColor: string;
  /** 배경 overprint 활성 여부 (호스트/td 동기화 재사용) */
  overprintActive: boolean;
}

/**
 * 도형 배경(프레임/td) CSS 색상과 overprint 활성을 단일 규칙으로 적용한다.
 *
 * `resolveShapePaintCssColor` + `opacityToHex`로 배경색을 해석하고,
 * `backgroundColor` set / kebab-case `removeProperty('background-color')`로
 * 스타일을 동기화하며, `resolveDomSurfacePaint(shape-fill)`로 overprint 활성을
 * 결정한다. `forceTransparent`(타원/직선)는 명시적 `'transparent'`를 유지한다.
 *
 * @param styleDecl - 배경색을 기록할 스타일 선언
 * @param host - 문서 inkManager 조회 기준 요소/섀도 루트
 * @param input - 배경 페인트 입력
 * @returns 적용된 배경 CSS 색상과 overprint 활성 여부
 * @throws 없음
 */
export const applyDomBackgroundPaint = (
  styleDecl: CSSStyleDeclaration,
  host: Element | ShadowRoot | null | undefined,
  input: DomBackgroundPaintInput,
): DomBackgroundPaintResult => {
  const resolvedBgCss = input.preResolvedCssColor !== undefined
    ? input.preResolvedCssColor
    : (resolveShapePaintCssColor(input.colorName, input.tint) ?? "transparent");
  const backgroundNone = resolvedBgCss === "transparent";
  const backgroundCss = backgroundNone || input.forceTransparent === true
    ? "transparent"
    : resolvedBgCss + opacityToHex(input.channelOpacity ?? 1);
  if (!backgroundNone) {
    styleDecl.setProperty("background-color", backgroundCss);
  } else if (typeof styleDecl.removeProperty === "function") {
    styleDecl.removeProperty("background-color");
  }
  const paint = resolveDomSurfacePaint(host, {
    kind: "shape-fill",
    colorName: input.colorName,
    tint: input.tint,
    overprint: input.overprint,
    opacity: input.opacity,
    channelOpacity: input.channelOpacity,
    geometryVisible: input.geometryVisible,
    preResolvedCssColor: resolvedBgCss,
  });
  return { cssColor: backgroundCss, overprintActive: paint.overprintActive };
};

/** `resolveDomRuleStrokePaint` 입력. */
export interface DomRuleStrokePaintInput {
  /** 폴백 해석된(상속/암묵 [Black]) 색상명. 빈 문자열이면 암묵 [Black] */
  colorName: string | undefined;
  /** 규칙 Tint (0–100) */
  tint?: number;
  /** 규칙 overprint */
  overprint?: boolean;
  /** 규칙 스타일 (`'none'`이면 스킵 — P2C-04) */
  style?: string;
  /** 규칙 두께(mm) */
  widthMm?: number;
  /** pixels-per-mm (지정 시 px 오버플로우까지 일괄 판정) */
  ppm?: number;
  /** 규칙 길이(mm) — 기하 가시성 입력 */
  length?: number;
  /** 사전 계산된 기하 가시성 (기본 true) */
  geometryVisible?: boolean;
  /** 사전 해석된 CSS 색상 */
  preResolvedCssColor?: string;
}

/** `resolveDomRuleStrokePaint` 결과. */
export interface DomRuleStrokePaintResult {
  /** 스킵(투명/스킵 색상/style none/무효 두께)이면 `true` */
  skip: boolean;
  /** 해석된 CSS 색상 (스킵 시 빈 문자열) */
  cssColor: string;
  /** 암묵 [Black] 반영된 색상명 */
  colorName: string;
  /** 규칙 Tint */
  tint: number | undefined;
  /** 규칙 overprint */
  overprint: boolean | undefined;
  /** overprint 활성 여부 */
  overprintActive: boolean;
}

/**
 * 각주선·단 구분선·표 테두리 등 선분 스트로크 페인트를 단일 규칙으로 해석한다.
 *
 * `style !== 'none'` 가드(`P2C-04`), `isSkippableShapePaintColorName`,
 * `resolveImplicitBlackColorName` 암묵 `[Black]` 폴백, `resolveShapePaintCssColor`,
 * `isPositiveFiniteNumber(widthMm)` 기하 가드, `resolveDomSurfacePaint(shape-stroke)`
 * 를 한 곳에서 처리한다. 각 호출부는 자체 폴백 색상명(표 `[Black]`/상속)을
 * 해석해 `colorName`으로 전달한다.
 *
 * @param host - 문서 inkManager 조회 기준 요소/섀도 루트
 * @param input - 선분 스트로크 페인트 입력
 * @returns 스킵 여부·CSS 색상·암묵 색상명·tint·overprint·overprint 활성
 * @throws 없음
 */
export const resolveDomRuleStrokePaint = (
  host: Element | ShadowRoot | null | undefined,
  input: DomRuleStrokePaintInput,
): DomRuleStrokePaintResult => {
  const skip = (): DomRuleStrokePaintResult => ({
    skip: true,
    cssColor: "",
    colorName: "",
    tint: input.tint,
    overprint: input.overprint,
    overprintActive: false,
  });

  if (input.style === "none") return skip();
  const trimmed = typeof input.colorName === "string" ? input.colorName.trim() : "";
  if (trimmed !== "" && isSkippableShapePaintColorName(input.colorName)) return skip();
  const colorName = resolveImplicitBlackColorName(input.colorName);
  if (isSkippableShapePaintColorName(colorName)) return skip();
  const cssColor = input.preResolvedCssColor !== undefined
    ? input.preResolvedCssColor
    : resolveShapePaintCssColor(colorName, input.tint);
  if (!cssColor || cssColor === "transparent") return skip();
  if (!isPositiveFiniteNumber(input.widthMm)) return skip();
  const paint = resolveDomSurfacePaint(host, {
    kind: "shape-stroke",
    colorName,
    tint: input.tint,
    overprint: input.overprint,
    strokeWidthMm: input.widthMm,
    ...(input.ppm !== undefined ? { ppm: input.ppm } : {}),
    geometryVisible: input.geometryVisible ?? true,
    preResolvedCssColor: cssColor,
  });
  return {
    skip: false,
    cssColor,
    colorName,
    tint: input.tint,
    overprint: input.overprint,
    overprintActive: paint.overprintActive,
  };
};
