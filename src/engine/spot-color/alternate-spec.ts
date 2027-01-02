/**
 * 별색 AlternateSpace(`SpotAlternateSpec`) 유효성 검증·정규화·생성 SSOT (L1 DOM-free).
 *
 * `document-normalize.ts`(`placedSpotInks.alternate`)와 `color-resolver.ts`(Base 스와치)가
 * 동일한 CMYK/Lab 검증 및 `fallbackCmyk` 규칙을 공유한다 (`RF-10`).
 *
 * @file src/engine/spot-color/alternate-spec.ts
 */

import type { BaseColorSwatch, CMYKColor, LabColor, SpotAlternateSpec } from "@/types";
import {
  isFiniteInRange,
  isPlainObjectRecord,
  isValidCmykByte,
  safeReadProp,
} from "./safe-record";

/**
 * 비신뢰 값이 유효한 CMYK 바이트 레코드(`{ c, m, y, k }`, 각 0–255)인지 throwing getter 안전하게 판별한다.
 *
 * @param raw - 검사 대상 값
 * @returns 유효한 CMYK 레코드면 `true`
 * @throws 없음
 */
export const isValidCmykRecord = (raw: unknown): raw is CMYKColor => {
  if (!isPlainObjectRecord(raw)) return false;
  return (
    isValidCmykByte(safeReadProp(raw, "c")) &&
    isValidCmykByte(safeReadProp(raw, "m")) &&
    isValidCmykByte(safeReadProp(raw, "y")) &&
    isValidCmykByte(safeReadProp(raw, "k"))
  );
};

/**
 * 비신뢰 값이 유효한 CIE Lab 레코드(`l` 0–100, `a`/`b` -128–127)인지 throwing getter 안전하게 판별한다.
 *
 * @param raw - 검사 대상 값
 * @returns 유효한 Lab 레코드면 `true`
 * @throws 없음
 */
export const isValidLabRecord = (raw: unknown): raw is LabColor => {
  if (!isPlainObjectRecord(raw)) return false;
  return (
    isFiniteInRange(safeReadProp(raw, "l"), 0, 100) &&
    isFiniteInRange(safeReadProp(raw, "a"), -128, 127) &&
    isFiniteInRange(safeReadProp(raw, "b"), -128, 127)
  );
};

/**
 * 비신뢰 입력으로부터 `SpotAlternateSpec`을 검증·정규화한다.
 *
 * @param raw - 원본 alternate 객체
 * @returns 정규화된 `SpotAlternateSpec`, 무효하면 `undefined`
 * @throws 없음
 */
export const normalizeSpotAlternateSpec = (
  raw: unknown,
): SpotAlternateSpec | undefined => {
  if (!isPlainObjectRecord(raw)) return undefined;
  const model = safeReadProp(raw, "model");
  if (model === "cmyk") {
    const cmyk = safeReadProp(raw, "cmyk");
    if (!isValidCmykRecord(cmyk)) return undefined;
    return {
      model: "cmyk",
      cmyk: { c: cmyk.c, m: cmyk.m, y: cmyk.y, k: cmyk.k },
    };
  }
  if (model === "lab") {
    const lab = safeReadProp(raw, "lab");
    if (!isValidLabRecord(lab)) return undefined;
    const fallbackCmyk = safeReadProp(raw, "fallbackCmyk");
    return {
      model: "lab",
      lab: { l: lab.l, a: lab.a, b: lab.b },
      ...(isValidCmykRecord(fallbackCmyk)
        ? {
            fallbackCmyk: {
              c: fallbackCmyk.c,
              m: fallbackCmyk.m,
              y: fallbackCmyk.y,
              k: fallbackCmyk.k,
            },
          }
        : {}),
    };
  }
  return undefined;
};

/**
 * 별색 `BaseColorSwatch`로부터 `SpotAlternateSpec`을 생성한다.
 *
 * @param swatch - Base 스와치
 * @returns 결정적 `SpotAlternateSpec`
 * @throws 없음
 */
export const buildSpotAlternateSpec = (
  swatch: BaseColorSwatch,
): SpotAlternateSpec => {
  if (swatch.colorModel === "lab" && isValidLabRecord(swatch.lab)) {
    return {
      model: "lab",
      lab: { l: swatch.lab.l, a: swatch.lab.a, b: swatch.lab.b },
      ...(isValidCmykRecord(swatch.cmyk)
        ? {
            fallbackCmyk: {
              c: swatch.cmyk.c,
              m: swatch.cmyk.m,
              y: swatch.cmyk.y,
              k: swatch.cmyk.k,
            },
          }
        : {}),
    };
  }
  const safeCmyk = isValidCmykRecord(swatch.cmyk)
    ? { c: swatch.cmyk.c, m: swatch.cmyk.m, y: swatch.cmyk.y, k: swatch.cmyk.k }
    : { c: 0, m: 0, y: 0, k: 255 };
  return { model: "cmyk", cmyk: safeCmyk };
};
