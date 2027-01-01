/**
 * 공통 별색 엔진 — DOM-free 순수 페인트 결정 엔진.
 *
 * 색상 가시성·opacity·stroke 폭/픽셀 오버플로우·오버프린트 활성 여부를 단일 규칙으로
 * 판정한다. 레지스트리/DOM 의존은 0건이며, 색 해석은 주입된 백엔드 콜백에만 위임한다.
 *
 * @file src/engine/spot-color/surface-paint-engine.ts
 */

import {
  SYSTEM_SWATCH_BLACK,
  SYSTEM_SWATCH_NONE,
  SYSTEM_SWATCH_PAPER,
  SYSTEM_SWATCH_REGISTRATION,
  type InkManagerConfig,
  type PrintColorSpec,
  type PrintColorSpecOptions,
} from "@/types";
import {
  computePositivePxFromMm,
  isEffectiveOpacityVisible,
  isPositiveFiniteNumber,
} from "./safe-record";
import {
  isSkippableShapePaintColorName,
  isSkippableTextOutlineColorName,
  isZeroInkPrintColorSpec,
  normalizeLookupColorName,
} from "./plate-identity";
import { clampTintPercent } from "../tint";

/** 표면 페인트 종류. */
export type SurfacePaintKind =
  | "shape-fill"
  | "shape-stroke"
  | "text-fill"
  | "text-outline"
  | "text-decoration";

/** 표면 페인트 결정 입력. */
export interface SurfacePaintInput {
  kind: SurfacePaintKind;
  colorName: string | undefined;
  tint?: number;
  overprint?: boolean;
  /** 요소 전체 opacity (undefined = 1) */
  opacity?: number;
  /** 배경/채널 개별 opacity (undefined = 1) */
  channelOpacity?: number;
  /** stroke/border/diagonal/outline 폭(mm) */
  strokeWidthMm?: number;
  /** 픽셀 변환용 ppm (지정 시 strokeWidthPx 오버플로우까지 일괄 판정) */
  ppm?: number;
  /** 사전 계산된 기하 가시성 (예: td 0크기 셀 대각선 -> false, 기본 true) */
  geometryVisible?: boolean;
  /** 이미 계산된 CSS 색상이 있는 경우(예: column/note-band/edit에서 사전 해석) */
  preResolvedCssColor?: string;
  /** 문서 레벨 Ink Manager 설정 */
  inkManager?: InkManagerConfig;
  /** inkManager 존재 시 오버라이드 적용 여부 (기본: inkManager !== undefined) */
  applyInkManagerOverrides?: boolean;
}

/** 표면 페인트 결정 결과. */
export interface ResolvedSurfacePaint {
  readonly visible: boolean;
  readonly cssColor: string | undefined;
  readonly overprintActive: boolean;
  readonly strokeWidthPx: number | undefined;
}

/** 색 해석 백엔드 (DOM/레지스트리 비의존 주입 계약). */
export interface SurfacePaintColorBackend {
  getCssColor(colorName: string, tint?: number): string;
  getPrintColorSpec(colorName: string, options?: PrintColorSpecOptions): PrintColorSpec;
}

const formatBlackFallbackTintHex = (tint?: number): string => {
  const clamped = tint !== undefined ? clampTintPercent(tint) : 100;
  const channel = Math.round(255 * (1 - clamped / 100));
  const hex = channel.toString(16).padStart(2, "0").toUpperCase();
  return `#${hex}${hex}${hex}`;
};

const safeGetCssColor = (
  backend: SurfacePaintColorBackend | undefined,
  lookup: string,
  tint: number | undefined,
  allowBlackFallback: boolean,
): string | undefined => {
  if (backend) {
    try {
      return backend.getCssColor(lookup, tint);
    } catch {
      // fall through to uninitialized-registry fallback
    }
  }
  if (!allowBlackFallback) return undefined;
  if (lookup === SYSTEM_SWATCH_BLACK || lookup === SYSTEM_SWATCH_REGISTRATION) {
    return formatBlackFallbackTintHex(tint);
  }
  if (lookup === SYSTEM_SWATCH_PAPER) return "#FFFFFF";
  if (lookup === SYSTEM_SWATCH_NONE) return "transparent";
  return undefined;
};

const buildPrintSpecOptions = (input: SurfacePaintInput): PrintColorSpecOptions | undefined => {
  if (
    input.tint === undefined &&
    input.inkManager === undefined &&
    input.applyInkManagerOverrides === undefined
  ) {
    return undefined;
  }
  return {
    ...(input.tint !== undefined ? { tint: input.tint } : {}),
    ...(input.inkManager !== undefined ? { inkManager: input.inkManager } : {}),
    ...(input.applyInkManagerOverrides !== undefined
      ? { applyInkManagerOverrides: input.applyInkManagerOverrides }
      : input.inkManager !== undefined
        ? { applyInkManagerOverrides: true }
        : {}),
  };
};

const resolveOverprintAllowed = (
  backend: SurfacePaintColorBackend | undefined,
  effectiveLookup: string,
  tint: number | undefined,
  specOptions: PrintColorSpecOptions | undefined,
): boolean => {
  const uninitializedFallback = (): boolean =>
    !(
      effectiveLookup === SYSTEM_SWATCH_BLACK &&
      tint !== undefined &&
      clampTintPercent(tint) === 0
    );
  if (!backend) return uninitializedFallback();
  try {
    const spec = backend.getPrintColorSpec(effectiveLookup, specOptions);
    if (spec.kind === "none" || spec.kind === "paper") return false;
    if (isZeroInkPrintColorSpec(spec)) return false;
    return true;
  } catch {
    return uninitializedFallback();
  }
};

/**
 * 표면 페인트의 가시성·CSS 색상·오버프린트 활성 여부를 단일 규칙으로 결정한다.
 *
 * @param input - 표면 페인트 결정 입력
 * @param backend - 색 해석 백엔드 (미지정 시 미초기화 폴백 규칙 적용)
 * @returns 가시성·CSS 색상·오버프린트·픽셀 폭이 담긴 결정 결과
 * @throws 없음
 * @example
 * ```ts
 * const paint = resolveSurfacePaint({
 *   kind: "shape-fill",
 *   colorName: "SpotA",
 *   overprint: true,
 *   opacity: 0.5,
 * });
 * // paint.overprintActive === true (백엔드 미지정 폴백)
 * ```
 */
export const resolveSurfacePaint = (
  input: SurfacePaintInput,
  backend?: SurfacePaintColorBackend,
): ResolvedSurfacePaint => {
  const invisible = (strokeWidthPx: number | undefined = undefined): ResolvedSurfacePaint => ({
    visible: false,
    cssColor: undefined,
    overprintActive: false,
    strokeWidthPx,
  });

  const opacityVisible =
    isEffectiveOpacityVisible(input.opacity) && isEffectiveOpacityVisible(input.channelOpacity);

  let strokeWidthPx: number | undefined;
  if (input.kind === "shape-stroke" || input.kind === "text-outline") {
    if (input.strokeWidthMm !== undefined) {
      if (!isPositiveFiniteNumber(input.strokeWidthMm)) {
        return invisible();
      }
      if (input.ppm !== undefined) {
        const px = computePositivePxFromMm(input.strokeWidthMm, input.ppm);
        if (px === undefined) {
          return invisible();
        }
        strokeWidthPx = px;
      }
    }
  }

  if (input.geometryVisible === false) {
    return invisible(strokeWidthPx);
  }

  let lookup = "";
  let effectiveLookup = "";
  let cssColor: string | undefined;

  if (input.kind === "shape-fill" || input.kind === "shape-stroke") {
    if (
      typeof input.colorName !== "string" ||
      isSkippableShapePaintColorName(input.colorName)
    ) {
      return invisible(strokeWidthPx);
    }
    lookup = normalizeLookupColorName(input.colorName);
    if (lookup === "") {
      return invisible(strokeWidthPx);
    }
    effectiveLookup = lookup === "default" ? SYSTEM_SWATCH_BLACK : lookup;
    cssColor =
      input.preResolvedCssColor ??
      safeGetCssColor(backend, lookup, input.tint, false);
    if (cssColor === "transparent") {
      return invisible(strokeWidthPx);
    }
  } else if (input.kind === "text-outline") {
    if (isSkippableTextOutlineColorName(input.colorName)) {
      return invisible(strokeWidthPx);
    }
    lookup = typeof input.colorName === "string" ? normalizeLookupColorName(input.colorName) : "";
    effectiveLookup = lookup === "" || lookup === "default" ? SYSTEM_SWATCH_BLACK : lookup;
    cssColor =
      input.preResolvedCssColor ??
      safeGetCssColor(backend, effectiveLookup, input.tint, false);
    if (cssColor === "transparent") {
      return invisible(strokeWidthPx);
    }
  } else {
    lookup = typeof input.colorName === "string" ? normalizeLookupColorName(input.colorName) : "";
    if (lookup === SYSTEM_SWATCH_NONE) {
      return invisible(strokeWidthPx);
    }
    effectiveLookup = lookup === "" || lookup === "default" ? SYSTEM_SWATCH_BLACK : lookup;
    cssColor =
      input.preResolvedCssColor ??
      safeGetCssColor(backend, effectiveLookup, input.tint, true);
    if (cssColor === "transparent") {
      return invisible(strokeWidthPx);
    }
  }

  let overprintActive = false;
  if (
    opacityVisible &&
    input.overprint === true &&
    cssColor !== undefined &&
    cssColor !== "transparent" &&
    lookup !== SYSTEM_SWATCH_NONE &&
    lookup !== SYSTEM_SWATCH_PAPER
  ) {
    overprintActive = resolveOverprintAllowed(
      backend,
      effectiveLookup,
      input.tint,
      buildPrintSpecOptions(input),
    );
  }

  return {
    visible: opacityVisible && cssColor !== undefined && cssColor !== "transparent",
    cssColor: opacityVisible ? cssColor : undefined,
    overprintActive,
    strokeWidthPx,
  };
};

/**
 * 여러 채널(호스트/자식) 중 하나라도 오버프린트가 활성인지 판정한다.
 *
 * @param channels - `resolveSurfacePaint` 결과 목록
 * @returns 하나라도 활성이면 `true`
 * @throws 없음
 */
export const resolveHostOverprintActive = (
  channels: readonly ResolvedSurfacePaint[],
): boolean => Array.isArray(channels) && channels.some((channel) => channel.overprintActive);
