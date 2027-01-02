/**
 * 스와치 페이로드 해석·시스템 스와치 기본값·CMYK 감산 합성 SSOT (L2 DOM-free).
 *
 * `color-resolver.ts`에서 추출되어 `[Black]`/`[Paper]`/`[None]`/`[Registration]`
 * 기본 정의, Base 페이로드 유효성, CMYK 스케일링/감산 합성을 단독 소유한다 (`RF-09`).
 *
 * @file src/engine/spot-color/swatch-payload.ts
 */

import {
  SYSTEM_SWATCH_BLACK,
  SYSTEM_SWATCH_NAMES,
  SYSTEM_SWATCH_NONE,
  SYSTEM_SWATCH_PAPER,
  SYSTEM_SWATCH_REGISTRATION,
  type BaseColorSwatch,
  type CMYKColor,
} from "@/types";
import { clampTintPercent } from "../tint";
import {
  clampCmykByte,
  hasValidCmyk,
  hasValidLab,
  isPlainObjectRecord,
  safeReadProp,
} from "./safe-record";

/** 기본 폴백 CMYK (K100) — 미등록 색상 이름에 사용된다. */
export const DEFAULT_COLOR_CMYK: CMYKColor = { c: 0, m: 0, y: 0, k: 255 };

/**
 * Base 별색 스와치가 `colorModel`에 부합하는 유효한 색상 페이로드
 * (`cmyk` 또는 `lab`)를 보유하는지 판정한다.
 *
 * @param swatch - 검사할 Base 스와치
 * @returns 유효한 페이로드가 있으면 `true`
 * @throws 없음
 */
export const hasValidBaseSwatchPayload = (swatch: BaseColorSwatch): boolean => {
  if (!isPlainObjectRecord(swatch)) return false;
  const colorModel = safeReadProp(swatch, "colorModel");
  if (colorModel === "cmyk") return hasValidCmyk(safeReadProp(swatch, "cmyk"));
  if (colorModel === "lab") return hasValidLab(safeReadProp(swatch, "lab"));
  return false;
};

/**
 * Base 스와치가 유효한 페이로드 또는 Lab→CMYK 폴백 페이로드를 갖는지 판정하는 SSOT.
 */
export const hasResolvableBaseSwatchPayload = (swatch: BaseColorSwatch): boolean =>
  hasValidBaseSwatchPayload(swatch) ||
  (safeReadProp(swatch, "colorModel") === "lab" && hasValidCmyk(safeReadProp(swatch, "cmyk")));

/**
 * 예약 시스템 스와치 4종의 기본 정의를 생성한다.
 *
 * @returns 시스템 스와치 이름 → Base 스와치 맵 (매 호출 새 객체)
 * @throws 없음
 */
export const createDefaultSystemSwatches = (): Record<string, BaseColorSwatch> => ({
  [SYSTEM_SWATCH_NONE]: {
    kind: "base",
    colorType: "process",
    colorModel: "cmyk",
    cmyk: { c: 0, m: 0, y: 0, k: 0 },
    systemRole: "none",
  },
  [SYSTEM_SWATCH_PAPER]: {
    kind: "base",
    colorType: "process",
    colorModel: "cmyk",
    cmyk: { c: 0, m: 0, y: 0, k: 0 },
    systemRole: "paper",
  },
  [SYSTEM_SWATCH_BLACK]: {
    kind: "base",
    colorType: "process",
    colorModel: "cmyk",
    cmyk: { c: 0, m: 0, y: 0, k: 255 },
    systemRole: "black",
  },
  [SYSTEM_SWATCH_REGISTRATION]: {
    kind: "base",
    colorType: "spot",
    colorModel: "cmyk",
    cmyk: { c: 0, m: 0, y: 0, k: 255 },
    spotName: "All",
    systemRole: "registration",
  },
});

/**
 * 시스템 예약 스와치 이름인지 판정한다.
 *
 * @param name - 스와치 이름
 * @returns `[None]`/`[Paper]`/`[Black]`/`[Registration]` 중 하나면 true
 * @throws 없음
 */
export const isSystemSwatchName = (name: string): boolean => SYSTEM_SWATCH_NAMES.has(name);

/**
 * CMYK 채널을 Tint 퍼센트로 스케일링한다 (0–255 범위, 소수 유지).
 */
export const scaleCmyk = (cmyk: CMYKColor, tintPct: number): CMYKColor => {
  const factor = clampTintPercent(tintPct) / 100;
  const scale = (channel: number): number =>
    clampCmykByte((Number.isFinite(channel) ? channel : 0) * factor);
  return {
    c: scale(cmyk.c),
    m: scale(cmyk.m),
    y: scale(cmyk.y),
    k: scale(cmyk.k),
  };
};

/**
 * CMYK 채널을 Tint 퍼센트로 스케일링하고 정수 바이트로 반올림한다.
 */
export const scaleCmykRounded = (cmyk: CMYKColor, tintPct: number): CMYKColor => {
  const scaled = scaleCmyk(cmyk, tintPct);
  return {
    c: Math.round(scaled.c),
    m: Math.round(scaled.m),
    y: Math.round(scaled.y),
    k: Math.round(scaled.k),
  };
};

/**
 * 두 잉크의 반사율을 감산 합성해 CMYK 채널을 병합한다.
 */
export const combineCmykSubtractive = (base: CMYKColor, addition: CMYKColor): CMYKColor => {
  const combine = (a: number, b: number): number => {
    const ra = 1 - clampCmykByte(a) / 255;
    const rb = 1 - clampCmykByte(b) / 255;
    return Math.round(clampCmykByte(255 * (1 - ra * rb)));
  };
  return {
    c: combine(base.c, addition.c),
    m: combine(base.m, addition.m),
    y: combine(base.y, addition.y),
    k: combine(base.k, addition.k),
  };
};
