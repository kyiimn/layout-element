/**
 * Ink Manager `aliasTo` cycle guard (DOM-free pure engine helper).
 *
 * @file src/engine/ink-alias.ts
 */

import {
  PDF_RESERVED_SPOT_NAMES,
  SYSTEM_SWATCH_BLACK,
  SYSTEM_SWATCH_NONE,
  SYSTEM_SWATCH_PAPER,
  SYSTEM_SWATCH_REGISTRATION,
  type SpotInkOverride,
} from "../types";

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
 * Breaks cycles in `inkManager.inks` by removing the deterministic back-edge
 * that closes each traversal. Self-aliases are removed from the starting entry.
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
  for (const startName of Object.keys(inks)) {
    const visited = new Set<string>([startName]);
    let current = startName;
    while (true) {
      const entry = inks[current];
      const next = entry?.aliasTo;
      if (typeof next !== "string" || next === "") break;
      if (visited.has(next)) {
        delete entry.aliasTo;
        break;
      }
      if (!Object.prototype.hasOwnProperty.call(inks, next)) break;
      visited.add(next);
      current = next;
    }
  }
};
