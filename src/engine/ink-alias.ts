/**
 * Ink Manager `aliasTo` cycle guard (DOM-free pure engine helper).
 *
 * @file src/engine/ink-alias.ts
 */

import {
  PDF_PROCESS_COLORANT_NAMES,
  PDF_RESERVED_SPOT_NAMES,
  SYSTEM_SWATCH_BLACK,
  SYSTEM_SWATCH_NAMES,
  SYSTEM_SWATCH_NONE,
  SYSTEM_SWATCH_PAPER,
  SYSTEM_SWATCH_REGISTRATION,
  type SpotInkOverride,
} from "../types";
import {
  isPlainObjectRecord,
  isReservedSpotColorantName,
  isValidIdentifierString,
  normalizeSpotColorantName,
  normalizeSpotPlateKey,
  tryNormalizeSwatchEntry,
} from "./color-resolver";

const INK_KEY_FORBIDDEN_CHAR_RE = /[\x00-\x1f\x7f#]/;
const MAX_INK_KEY_UTF8_BYTES = 127;
const utf8Encoder = new TextEncoder();

/** Prototype-pollution / reserved object keys forbidden in ink maps and swatch identifiers. */
export const FORBIDDEN_INK_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * Ink Manager `aliasTo` 대상으로 허용할 수 없는 시스템 스와치 및 PDF 예약 별색명.
 * `@publix/core`의 `FORBIDDEN_ALIAS_TARGETS`와 1:1 일치해야 한다.
 */
export const INVALID_ALIAS_TARGETS: ReadonlySet<string> = new Set<string>([
  SYSTEM_SWATCH_NONE,
  SYSTEM_SWATCH_PAPER,
  SYSTEM_SWATCH_REGISTRATION,
  SYSTEM_SWATCH_BLACK,
  ...Array.from(PDF_RESERVED_SPOT_NAMES),
]);

/**
 * Returns true when two ink/swatch names refer to the same canonical plate
 * under NFC + trim + lowercase normalization.
 */
export const isSameInkPlate = (a: string, b: string): boolean =>
  normalizeSpotPlateKey(a) === normalizeSpotPlateKey(b);

/**
 * Validates an `inkManager.inks` map key.
 * Allows exact PDF process colorants (`Cyan`, `Magenta`, `Yellow`, `Black`)
 * for printingOrder/solidity overrides, and otherwise requires a valid
 * non-system, non-reserved, non-forbidden identifier within PDF Name byte limits.
 */
export const isValidInkManagerKey = (key: string): boolean => {
  if (FORBIDDEN_INK_KEYS.has(key) || key === "default") return false;
  if (!isValidIdentifierString(key)) return false;
  if (INK_KEY_FORBIDDEN_CHAR_RE.test(key)) return false;
  if (utf8Encoder.encode(key).byteLength > MAX_INK_KEY_UTF8_BYTES) return false;
  if (SYSTEM_SWATCH_NAMES.has(key)) return false;
  if (PDF_PROCESS_COLORANT_NAMES.has(key)) return true;
  return !isReservedSpotColorantName(key);
};

/**
 * Validates whether a custom swatch entry defined in `doc.colors` is eligible
 * as an `inkManager.inks[k].aliasTo` target.
 * Must be a non-system base spot swatch with a valid PDF spot colorant name.
 */
export const isValidCustomSpotAliasSwatch = (
  name: string,
  entry: unknown,
): boolean => {
  if (FORBIDDEN_INK_KEYS.has(name) || name === "default") return false;
  if (INVALID_ALIAS_TARGETS.has(name)) return false;
  if (!isPlainObjectRecord(entry)) return false;
  const normalized = tryNormalizeSwatchEntry(entry as Parameters<typeof tryNormalizeSwatchEntry>[0]);
  if (normalized === undefined) return false;
  if (normalized.kind !== "base" || normalized.colorType !== "spot") return false;
  if (normalized.systemRole !== undefined) return false;
  return normalizeSpotColorantName(normalized.spotName ?? name) !== null;
};

/**
 * Validates an `inkManager.inks[k].aliasTo` target name.
 * Allows exact PDF process colorants or valid PDF spot colorant names only.
 */
export const isValidInkAliasTargetName = (name: string): boolean => {
  if (FORBIDDEN_INK_KEYS.has(name) || name === "default") return false;
  if (!isValidIdentifierString(name)) return false;
  if (INVALID_ALIAS_TARGETS.has(name)) return false;
  return PDF_PROCESS_COLORANT_NAMES.has(name) || normalizeSpotColorantName(name) !== null;
};

/**
 * Breaks cycles in `inkManager.inks` by removing the deterministic back-edge
 * that closes each traversal. Self-aliases (including NFC/NFD and
 * case-insensitive plate matches) are removed from the starting entry.
 *
 * @param inks - Mutable per-ink override map keyed by ink name.
 * @returns Nothing; mutates `inks` in place.
 * @throws This function does not throw.
 * @example
 * ```ts
 * const inks = { SpotA: { aliasTo: "SpotB" }, SpotB: { aliasTo: "SpotA" } };
 * breakInkAliasCycles(inks);
 * // SpotA -> SpotB, SpotB.aliasTo === undefined
 * ```
 */
export const breakInkAliasCycles = (inks: Record<string, SpotInkOverride>): void => {
  const plateToKey = new Map<string, string>();
  for (const key of Object.keys(inks)) {
    const plate = normalizeSpotPlateKey(key);
    if (!plateToKey.has(plate)) plateToKey.set(plate, key);
  }
  for (const startName of Object.keys(inks)) {
    const visitedPlates = new Set<string>([normalizeSpotPlateKey(startName)]);
    let current = startName;
    while (true) {
      const entry = inks[current];
      if (entry === null || typeof entry !== "object") break;
      const next = entry.aliasTo;
      if (typeof next !== "string" || next === "") break;
      const nextPlate = normalizeSpotPlateKey(next);
      if (visitedPlates.has(nextPlate)) {
        delete entry.aliasTo;
        break;
      }
      const resolvedNext = Object.prototype.hasOwnProperty.call(inks, next)
        ? next
        : plateToKey.get(nextPlate);
      if (resolvedNext === undefined) break;
      visitedPlates.add(nextPlate);
      current = resolvedNext;
    }
  }
};
