/**
 * DOM 호스트(`<x-layout-document>`) 및 리소스/PPM 조회 단일 어댑터 (L4).
 *
 * Light DOM과 중첩 ShadowRoot 경계를 안전하게 통과해 소유 문서 요소를 탐색하고,
 * 문서별 커스텀 `colorRegistry` / `fontLoader` / `ppm`을 우선 반환하며
 * standalone 마운트에서만 싱글턴 폴백을 제공한다.
 *
 * `ColorRegistry.getInstance()` 호출은 저장소 내 이 파일과
 * `src/resource/color-registry.ts`에만 격리된다 (SSOT 게이트 `S-5`).
 *
 * @file src/utils/host-context.ts
 */

import { DEFAULT_PPM } from "@/constants/defaults";
import { isPositiveFiniteNumber } from "@/engine/spot-color/safe-record";
import type { ColorRegistryEngine, FontLoaderEngine, ParsedFont } from "@/engine/types";
import { ColorRegistry } from "@/resource/color-registry";
import { FontLoader } from "@/resource/font-loader";
import type {
  BaseColorSwatch,
  CMYKColor,
  CMYKColorSet,
  Font,
  InkManagerConfig,
  MixedInkColorSwatch,
  PrintColorSpec,
  PrintColorSpecOptions,
  TintColorSwatch,
} from "@/types";

const MAX_HOST_WALK_DEPTH = 16;
const HOST_DOCUMENT_TAG = "x-layout-document";

export type HostDocumentLike = Element & {
  resources?: {
    colorRegistry?: ColorRegistryEngine;
    fontLoader?: FontLoaderEngine;
    ppm?: number;
  };
  colorRegistry?: ColorRegistry;
  fontLoader?: FontLoader;
  inkManager?: InkManagerConfig;
  ppm?: number;
};

let cachedSingletonColorEngine: ColorRegistryEngine | null = null;
let cachedSingletonFontEngine: FontLoaderEngine | null = null;

const isHostDocumentElement = (node: unknown): node is HostDocumentLike => {
  if (!node || typeof node !== "object") return false;
  const el = node as { tagName?: unknown; localName?: unknown };
  if (typeof el.localName === "string" && el.localName.toLowerCase() === HOST_DOCUMENT_TAG) {
    return true;
  }
  return typeof el.tagName === "string" && el.tagName.toLowerCase() === HOST_DOCUMENT_TAG;
};

/**
 * Light DOM 및 중첩 ShadowRoot 경계를 넘어 selector에 일치하는 가장 가까운 조상 요소를 탐색한다.
 *
 * @param node - 탐색 시작 노드 또는 ShadowRoot
 * @param selector - CSS 선택자
 * @param maxDepth - 무한 루프 방지를 위한 최대 경계 통과 깊이
 * @returns 찾은 요소, 없으면 `null`
 * @throws 없음
 */
export const closestComposed = <T extends Element = Element>(
  node: Node | ShadowRoot | null | undefined,
  selector: string,
  maxDepth = MAX_HOST_WALK_DEPTH,
): T | null => {
  let current: Node | ShadowRoot | null | undefined = node;
  for (let depth = 0; current && depth < maxDepth; depth += 1) {
    if (typeof (current as Element).closest === "function") {
      const matched = (current as Element).closest(selector);
      if (matched) return matched as T;
    }

    const root =
      typeof (current as Node).getRootNode === "function"
        ? (current as Node).getRootNode()
        : null;
    if (root && root !== current && typeof (root as ShadowRoot).host === "object" && (root as ShadowRoot).host) {
      current = (root as ShadowRoot).host;
      continue;
    }

    if ((current as ShadowRoot).host) {
      current = (current as ShadowRoot).host;
      continue;
    }

    current = (current as Node).parentNode;
  }
  return null;
};

/**
 * ShadowRoot 경계를 재귀적으로 추적해 실제로 포커스를 가진 가장 깊은 `activeElement`를 반환한다.
 *
 * @param root - 탐색 시작 Document 또는 ShadowRoot (기본값: 전역 `document`)
 * @returns 최심부 활성 요소, 없으면 `null`
 * @throws 없음
 */
export const getDeepActiveElement = (
  root: Document | ShadowRoot | null | undefined = typeof document !== "undefined" ? document : null,
): Element | null => {
  if (!root) return null;
  let active: Element | null = root.activeElement;
  for (let depth = 0; active?.shadowRoot?.activeElement && depth < MAX_HOST_WALK_DEPTH; depth += 1) {
    const next = active.shadowRoot.activeElement;
    if (next === active) break;
    active = next;
  }
  return active;
};

/**
 * Light DOM 및 중첩 ShadowRoot 경계를 넘어 가장 가까운 `<x-layout-document>`를 탐색한다.
 *
 * @param node - 탐색 시작 노드 또는 ShadowRoot
 * @returns 찾은 `<x-layout-document>` 요소, 없으면 `null`
 * @throws 없음
 */
export const findHostDocument = (
  node: Node | ShadowRoot | null | undefined,
): HostDocumentLike | null => {
  const matched = closestComposed<HostDocumentLike>(node, HOST_DOCUMENT_TAG);
  return isHostDocumentElement(matched) ? matched : null;
};

/**
 * 전역 `ColorRegistry` 싱글턴을 반환한다 (`S-5` 격리 진입점).
 *
 * @returns 전역 `ColorRegistry` 인스턴스
 * @throws 없음
 */
export const getDefaultColorRegistry = (): ColorRegistry => ColorRegistry.getInstance();

/**
 * 전역 `FontLoader` 싱글턴을 반환한다.
 *
 * @returns 전역 `FontLoader` 인스턴스
 * @throws 없음
 */
export const getDefaultFontLoader = (): FontLoader => FontLoader.getInstance();

const wrapSingletonColorRegistry = (cr: ColorRegistry): ColorRegistryEngine => ({
  get ready(): boolean {
    return cr.ready;
  },
  get revision(): number {
    return cr.revision;
  },
  init(colorSet: CMYKColorSet): void {
    void cr.init(colorSet);
  },
  get(name: string): CMYKColor {
    return cr.get(name);
  },
  getCSSColor(name: string, tint?: number): string {
    return cr.getCSSColor(name, tint);
  },
  getPrintColorSpec(name: string, options?: PrintColorSpecOptions): PrintColorSpec {
    return cr.getPrintColorSpec(name, options);
  },
  isSpot(name: string): boolean {
    return cr.isSpot(name);
  },
  getSwatch(name: string): BaseColorSwatch | TintColorSwatch | MixedInkColorSwatch | undefined {
    return cr.getSwatch(name);
  },
  getOpacityHex(opacity: number): string {
    return cr.getOpacityHex(opacity);
  },
});

const wrapSingletonFontLoader = (fl: FontLoader): FontLoaderEngine => ({
  get ready(): boolean {
    return fl.ready;
  },
  async init(fonts: Font[]): Promise<void> {
    await fl.init(fonts);
  },
  getParsedFont(fontName?: string): ParsedFont | null {
    return fl.getParsedFont(fontName) as unknown as ParsedFont | null;
  },
  getFontFamily(fontName?: string): string {
    return fl.getFontFamily(fontName);
  },
});

/**
 * 호스트 문서의 `colorRegistry` 엔진을 우선 반환하고, 없으면 싱글턴 어댑터를 반환한다.
 *
 * @param node - 탐색 시작 노드 또는 ShadowRoot
 * @returns `ColorRegistryEngine` 인스턴스
 * @throws 없음
 */
export const resolveHostColorRegistry = (
  node: Node | ShadowRoot | null | undefined,
): ColorRegistryEngine => {
  const host = findHostDocument(node);
  const hostCr = host?.resources?.colorRegistry;
  if (hostCr) return hostCr;
  if (host?.colorRegistry) return wrapSingletonColorRegistry(host.colorRegistry);
  if (!cachedSingletonColorEngine) {
    cachedSingletonColorEngine = wrapSingletonColorRegistry(getDefaultColorRegistry());
  }
  return cachedSingletonColorEngine;
};

/**
 * 호스트 문서의 DOM `ColorRegistry` 인스턴스를 우선 반환하고, 없으면 싱글턴을 반환한다.
 *
 * @param node - 탐색 시작 노드 또는 ShadowRoot
 * @returns `ColorRegistry` 또는 호환 리소스 인스턴스
 * @throws 없음
 */
export const resolveHostColorRegistryInstance = (
  node: Node | ShadowRoot | null | undefined,
): ColorRegistry => {
  const host = findHostDocument(node);
  if (host?.colorRegistry) return host.colorRegistry;
  const resCr = host?.resources?.colorRegistry;
  if (resCr && "resolveColorizeSpotRgb" in resCr) {
    return resCr as unknown as ColorRegistry;
  }
  return getDefaultColorRegistry();
};

/**
 * 호스트 문서의 `fontLoader` 엔진을 우선 반환하고, 없으면 싱글턴 어댑터를 반환한다.
 *
 * @param node - 탐색 시작 노드 또는 ShadowRoot
 * @returns `FontLoaderEngine` 인스턴스
 * @throws 없음
 */
export const resolveHostFontLoader = (
  node: Node | ShadowRoot | null | undefined,
): FontLoaderEngine => {
  const host = findHostDocument(node);
  const hostFl = host?.resources?.fontLoader;
  if (hostFl) return hostFl;
  if (host?.fontLoader) return wrapSingletonFontLoader(host.fontLoader);
  if (!cachedSingletonFontEngine) {
    cachedSingletonFontEngine = wrapSingletonFontLoader(getDefaultFontLoader());
  }
  return cachedSingletonFontEngine;
};

/**
 * 호스트 문서의 DOM `FontLoader` 인스턴스를 우선 반환하고, 없으면 싱글턴을 반환한다.
 *
 * @param node - 탐색 시작 노드 또는 ShadowRoot
 * @returns `FontLoader` 인스턴스
 * @throws 없음
 */
export const resolveHostFontLoaderInstance = (
  node: Node | ShadowRoot | null | undefined,
): FontLoader => {
  const host = findHostDocument(node);
  if (host?.fontLoader) return host.fontLoader;
  const resFl = host?.resources?.fontLoader;
  if (resFl && typeof resFl.getFontFamily === "function") {
    return resFl as unknown as FontLoader;
  }
  return getDefaultFontLoader();
};

/**
 * 호스트 문서의 `ppm`을 우선 반환하고, 유효 양수 유한수가 아니면 `fallback ?? DEFAULT_PPM`을 반환한다.
 *
 * @param node - 탐색 시작 노드 또는 ShadowRoot
 * @param fallback - 호스트 미발견/무효 시 사용할 기본 ppm
 * @returns 양수 유한 ppm
 * @throws 없음
 */
export const resolveHostPpm = (
  node: Node | ShadowRoot | null | undefined,
  fallback?: number,
): number => {
  const host = findHostDocument(node);
  const resPpm = host?.resources?.ppm;
  if (isPositiveFiniteNumber(resPpm)) return resPpm;
  const hostPpm = host?.ppm;
  if (isPositiveFiniteNumber(hostPpm)) return hostPpm;
  if (isPositiveFiniteNumber(fallback)) return fallback;
  return DEFAULT_PPM;
};

/**
 * 요소의 Light DOM과 ShadowRoot 내부 모두에서 selector에 일치하는 요소를 중복 없이 수집한다.
 *
 * @param root - 탐색 루트 요소 또는 ShadowRoot
 * @param selector - CSS 선택자
 * @returns Light + Shadow DOM 일치 요소 배열
 * @throws 없음
 */
export const queryAllAcrossLightAndShadow = <T extends Element = Element>(
  root: Element | ShadowRoot | null | undefined,
  selector: string,
): T[] => {
  if (!root) return [];
  const seen = new Set<T>();
  const out: T[] = [];
  const pushAll = (list: NodeListOf<T> | undefined): void => {
    if (!list) return;
    for (const el of list) {
      if (!seen.has(el)) {
        seen.add(el);
        out.push(el);
      }
    }
  };
  if (typeof root.querySelectorAll === "function") {
    pushAll(root.querySelectorAll<T>(selector));
  }
  const shadow = (root as Element).shadowRoot;
  if (shadow && typeof shadow.querySelectorAll === "function") {
    pushAll(shadow.querySelectorAll<T>(selector));
  }
  return out;
};

/**
 * Light DOM과 open Shadow DOM 양쪽을 가로질러 첫 번째 일치 요소를 반환한다.
 */
export const queryFirstAcrossLightAndShadow = <T extends Element = Element>(
  root: Element | ShadowRoot | null | undefined,
  selector: string,
): T | null => queryAllAcrossLightAndShadow<T>(root, selector)[0] ?? null;
