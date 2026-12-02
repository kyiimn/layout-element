/**
 * 순수 문단 목록(Bullets & Numbering) 번호 산출 모듈.
 *
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/list-numbering.ts
 */

import {
  DEFAULT_LIST_BULLET_CHAR,
  DEFAULT_LIST_FORMAT,
  MAX_LIST_LEVEL,
} from "../constants/defaults";
import type { ListMarkerType, ListStyleConfig } from "../types/style/paragraph-style.type";

/** 문단 블록에 대해 해석된 목록 마커 결과 */
export type ResolvedBlockListMarker = {
  text: string;
  config: ListStyleConfig;
  level: number;
};

const ROMAN_PAIRS: readonly [number, string][] = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

const toBijectiveAlpha = (n: number, upper: boolean): string => {
  if (n < 1 || !Number.isFinite(n)) return String(n);
  let v = Math.floor(n);
  let out = "";
  const baseCode = upper ? 65 : 97;
  while (v > 0) {
    v -= 1;
    out = String.fromCharCode(baseCode + (v % 26)) + out;
    v = Math.floor(v / 26);
  }
  return out;
};

const toRoman = (n: number, upper: boolean): string => {
  const v = Math.floor(n);
  if (v < 1 || v > 3999 || !Number.isFinite(n)) return String(n);
  let rem = v;
  let out = "";
  for (const [val, sym] of ROMAN_PAIRS) {
    while (rem >= val) {
      out += sym;
      rem -= val;
    }
  }
  return upper ? out.toUpperCase() : out;
};

/**
 * 1 이상의 정수를 지정된 목록 번호 유형 문자열로 변환한다.
 */
export const formatListNumber = (
  value: number,
  type: Exclude<ListMarkerType, "bullet" | "none">,
): string => {
  const n = Math.max(1, Math.floor(value));
  switch (type) {
    case "decimal":
      return String(n);
    case "lower-alpha":
      return toBijectiveAlpha(n, false);
    case "upper-alpha":
      return toBijectiveAlpha(n, true);
    case "lower-roman":
      return toRoman(n, false);
    case "upper-roman":
      return toRoman(n, true);
  }
};

/**
 * 목록 깊이 값을 `0..MAX_LIST_LEVEL` 정수로 정규화한다.
 */
export const normalizeListLevel = (level: number | undefined): number => {
  if (level === undefined || !Number.isFinite(level)) return 0;
  return Math.max(0, Math.min(MAX_LIST_LEVEL, Math.floor(level)));
};

/**
 * 전체 문단 블록(`0..blockCount-1`)을 선형 스캔하여 각 블록의 목록 마커를 산출한다.
 *
 * - 일반 문단(`listStyle === undefined`)을 만나면 번호 카운터를 리셋한다.
 * - `bullet` 문단은 번호 시퀀스를 중단한다.
 * - `hierarchical: true`이면 0레벨부터 현재 레벨까지 각 레벨 번호를 `.`으로 결합한다.
 */
export const computeBlockListMarkers = (
  blockCount: number,
  getBlockListStyle: (blockIndex: number) => ListStyleConfig | undefined,
): (ResolvedBlockListMarker | undefined)[] => {
  const result: (ResolvedBlockListMarker | undefined)[] = new Array(blockCount);
  const counters: number[] = [];
  const levelTypes: Exclude<ListMarkerType, "bullet" | "none">[] = [];
  let prevType: ListMarkerType | null = null;
  let prevLevel = -1;

  for (let i = 0; i < blockCount; i++) {
    const ls = getBlockListStyle(i);
    if (!ls || ls.type === "none") {
      counters.length = 0;
      levelTypes.length = 0;
      prevType = null;
      prevLevel = -1;
      result[i] = undefined;
      continue;
    }

    const lv = normalizeListLevel(ls.level);

    if (ls.type === "bullet") {
      counters.length = 0;
      levelTypes.length = 0;
      prevType = "bullet";
      prevLevel = lv;
      const text = ls.bulletChar && ls.bulletChar.length > 0
        ? ls.bulletChar
        : DEFAULT_LIST_BULLET_CHAR;
      result[i] = { text, config: ls, level: lv };
      continue;
    }

    if (ls.startAt !== undefined && Number.isFinite(ls.startAt) && ls.startAt >= 1) {
      counters[lv] = Math.floor(ls.startAt);
      counters.length = lv + 1;
      levelTypes[lv] = ls.type;
      levelTypes.length = lv + 1;
      for (let k = 0; k < lv; k++) {
        if (counters[k] === undefined) counters[k] = 1;
        if (levelTypes[k] === undefined) levelTypes[k] = ls.type;
      }
    } else if (prevType === null || prevType === "bullet") {
      counters.length = 0;
      levelTypes.length = 0;
      for (let k = 0; k <= lv; k++) {
        counters[k] = 1;
        levelTypes[k] = ls.type;
      }
    } else if (lv === prevLevel) {
      counters[lv] = (counters[lv] ?? 0) + 1;
      levelTypes[lv] = ls.type;
    } else if (lv > prevLevel) {
      for (let k = prevLevel + 1; k <= lv; k++) {
        counters[k] = 1;
        levelTypes[k] = ls.type;
      }
      counters.length = lv + 1;
      levelTypes.length = lv + 1;
    } else {
      counters[lv] = (counters[lv] ?? 0) + 1;
      levelTypes[lv] = ls.type;
      counters.length = lv + 1;
      levelTypes.length = lv + 1;
    }

    prevType = ls.type;
    prevLevel = lv;

    let coreNumberStr: string;
    if (ls.hierarchical === true) {
      const segs: string[] = [];
      for (let k = 0; k <= lv; k++) {
        const val = counters[k] ?? 1;
        const segType = k === lv ? ls.type : (levelTypes[k] ?? ls.type);
        segs.push(formatListNumber(val, segType));
      }
      coreNumberStr = segs.join(".");
    } else {
      coreNumberStr = formatListNumber(counters[lv] ?? 1, ls.type);
    }

    const template = ls.format !== undefined ? ls.format : DEFAULT_LIST_FORMAT;
    const text = template.includes("{n}")
      ? template.replace("{n}", coreNumberStr)
      : `${coreNumberStr}${template}`;

    result[i] = { text, config: ls, level: lv };
  }

  return result;
};
