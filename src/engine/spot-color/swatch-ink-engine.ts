/**
 * 공통 별색 엔진 — 스와치 정규화·인쇄 스펙·잉크 별칭 도메인 파사드.
 *
 * 구현은 기존 `color-resolver.ts`·`ink-alias.ts`가 소유하며, 이 모듈은
 * 공통 별색 엔진 공개 진입점으로 재노출만 담당한다(순환 참조 없음).
 *
 * @file src/engine/spot-color/swatch-ink-engine.ts
 */

export {
  deduplicateMixedInkGroupInks,
  isAllowedInkAliasTarget,
  mergeMixedInkComponentsByPlate,
  normalizeMixedInkGroupIdentity,
  type DeduplicateMixedInkGroupInksOptions,
  type InkAliasTargetContext,
} from "./mixed-ink-rules";
export {
  ColorResolver,
  breakPlateAliasCycles,
  buildEngineResources,
  clampCmykByte,
  cloneInkManagerConfig,
  computePositiveOutlineStrokeMm,
  createDefaultSystemSwatches,
  getInkManagerKey,
  hasValidCmyk,
  hasValidLab,
  isCustomSpotBaseSwatch,
  isFiniteInRange,
  isLegacyCmykColor,
  isNormalizedCustomSpotBase,
  isSystemSwatchName,
  isValidCmykByte,
  isValidMixedInkSpotComponent,
  isZeroInkPrintColorSpec,
  normalizeSwatchEntry,
  resolveCustomSpotEntry,
  resolveOptionalPrintCmyk,
  resolveOptionalPrintColorSpec,
  resolveOptionalPrintPaint,
  resolveTextPrintCmyk,
  resolveTextPrintColorSpec,
  safePickPlainObject,
  safeStructuredClone,
  sanitizeSwatchForSerialization,
  tryNormalizeSwatchEntry,
} from "../color-resolver";
export {
  breakInkAliasCycles,
  isValidCustomSpotAliasSwatch,
  isValidInkAliasTargetName,
  mergeInkOverridesByPlate,
  remapInkOverridesMap,
  type MergeInkOverridesByPlateOptions,
} from "../ink-alias";
export {
  VALID_INK_TYPES,
  indexColorsByEffectivePlate,
  isSkippableImplicitBlackPaintColorName,
  isValidInkType,
  type IndexedPlateColorEntry,
} from "./plate-identity";
