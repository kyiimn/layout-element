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
import { toBijectiveAlpha, toRoman } from "./number-formatting";

/** 문단 블록에 대해 해석된 목록 마커 결과 */
export type ResolvedBlockListMarker = {
  text: string;
  config: ListStyleConfig;
  level: number;
};

/** 특정 목록 시퀀스(익명 또는 명명)의 누적 카운터 상태 */
export type ListCounterState = {
  counters: number[];
  levelTypes: Exclude<ListMarkerType, "bullet" | "none">[];
  prevLevel: number;
};

/** 블록 목록 마커 산출 및 최종 명명 목록 상태 결과 */
export type ComputeBlockListMarkersResult = {
  markers: (ResolvedBlockListMarker | undefined)[];
  finalNamedStates: Map<string, ListCounterState>;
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

const readSafeField = <T>(obj: unknown, key: string): T | undefined => {
  if (obj === null || typeof obj !== "object") return undefined;
  try {
    return (obj as Record<string, unknown>)[key] as T;
  } catch {
    return undefined;
  }
};

/** `ListCounterState`의 깊은 복사본을 생성한다. */
export const cloneListCounterState = (state: ListCounterState): ListCounterState => {
  const rawCounters = readSafeField<unknown>(state, "counters");
  const rawLevelTypes = readSafeField<unknown>(state, "levelTypes");
  const rawPrevLevel = readSafeField<unknown>(state, "prevLevel");
  const counters = Array.isArray(rawCounters)
    ? Array.from(rawCounters, (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0))
    : [];
  const levelTypes = Array.isArray(rawLevelTypes)
    ? Array.from(rawLevelTypes, (v) => (typeof v === "string" ? v : "decimal")) as ListCounterState["levelTypes"]
    : [];
  const prevLevel = typeof rawPrevLevel === "number" && Number.isFinite(rawPrevLevel) ? rawPrevLevel : -1;
  return { counters, levelTypes, prevLevel };
};

/** 두 `ListCounterState` 맵의 값 동등성을 비교한다. */
export const areListCounterSeedMapsEqual = (
  a: ReadonlyMap<string, ListCounterState> | null | undefined,
  b: ReadonlyMap<string, ListCounterState> | null | undefined,
): boolean => {
  const sizeA = a?.size ?? 0;
  const sizeB = b?.size ?? 0;
  if (sizeA !== sizeB) return false;
  if (sizeA === 0) return true;
  for (const [key, sa] of a!) {
    const sb = b!.get(key);
    if (!sb) return false;
    if (sa.prevLevel !== sb.prevLevel) return false;
    if (sa.counters.length !== sb.counters.length) return false;
    if (sa.levelTypes.length !== sb.levelTypes.length) return false;
    for (let i = 0; i < sa.counters.length; i++) {
      if (sa.counters[i] !== sb.counters[i]) return false;
    }
    for (let i = 0; i < sa.levelTypes.length; i++) {
      if (sa.levelTypes[i] !== sb.levelTypes[i]) return false;
    }
  }
  return true;
};

/**
 * 단일 번호 목록 블록에 대해 카운터 상태를 전이하고 최종 마커 문자열을 산출한다.
 */
export const advanceListCounterState = (
  state: ListCounterState | null,
  ls: ListStyleConfig,
  type: Exclude<ListMarkerType, "bullet" | "none">,
  lv: number,
): { nextState: ListCounterState; text: string } => {
  const s: ListCounterState = state ?? {
    counters: [],
    levelTypes: [],
    prevLevel: -1,
  };

  if (ls.startAt !== undefined && Number.isFinite(ls.startAt) && ls.startAt >= 1) {
    s.counters[lv] = Math.floor(ls.startAt);
    s.counters.length = lv + 1;
    s.levelTypes[lv] = type;
    s.levelTypes.length = lv + 1;
    for (let k = 0; k < lv; k++) {
      if (s.counters[k] === undefined) s.counters[k] = 1;
      if (s.levelTypes[k] === undefined) s.levelTypes[k] = type;
    }
  } else if (s.prevLevel < 0) {
    s.counters.length = 0;
    s.levelTypes.length = 0;
    for (let k = 0; k <= lv; k++) {
      s.counters[k] = 1;
      s.levelTypes[k] = type;
    }
  } else if (lv === s.prevLevel) {
    s.counters[lv] = (s.counters[lv] ?? 0) + 1;
    s.levelTypes[lv] = type;
  } else if (lv > s.prevLevel) {
    for (let k = s.prevLevel + 1; k <= lv; k++) {
      s.counters[k] = 1;
      s.levelTypes[k] = type;
    }
    s.counters.length = lv + 1;
    s.levelTypes.length = lv + 1;
  } else {
    s.counters[lv] = (s.counters[lv] ?? 0) + 1;
    s.levelTypes[lv] = type;
    s.counters.length = lv + 1;
    s.levelTypes.length = lv + 1;
  }

  s.prevLevel = lv;

  let coreNumberStr: string;
  if (ls.hierarchical === true) {
    const segs: string[] = [];
    for (let k = 0; k <= lv; k++) {
      const val = s.counters[k] ?? 1;
      const segType = k === lv ? type : (s.levelTypes[k] ?? type);
      segs.push(formatListNumber(val, segType));
    }
    coreNumberStr = segs.join(".");
  } else {
    coreNumberStr = formatListNumber(s.counters[lv] ?? 1, type);
  }

  const template = ls.format !== undefined ? ls.format : DEFAULT_LIST_FORMAT;
  const text = template.includes("{n}")
    ? template.replace("{n}", coreNumberStr)
    : `${coreNumberStr}${template}`;

  return { nextState: s, text };
};

/**
 * 전체 문단 블록(`0..blockCount-1`)을 선형 스캔하여 각 블록의 목록 마커와
 * 명명 목록(`listName`)별 최종 카운터 상태를 함께 산출한다.
 *
 * - 익명 목록(`listName` 미지정): 일반 문단·`bullet`·명명 목록 개입 시 리셋된다.
 * - 명명 목록(`listName` 지정): 동일 `listName`끼리 독립 카운터를 유지하며
 *   중간에 일반 문단이나 다른 목록이 끼어도 리셋되지 않는다.
 */
export const computeBlockListMarkersWithState = (
  blockCount: number,
  getBlockListStyle: (blockIndex: number) => ListStyleConfig | undefined,
  initialNamedStates?: ReadonlyMap<string, ListCounterState>,
): ComputeBlockListMarkersResult => {
  const markers: (ResolvedBlockListMarker | undefined)[] = new Array(blockCount);
  let anonState: ListCounterState | null = null;
  const namedStates = new Map<string, ListCounterState>();
  if (initialNamedStates) {
    for (const [k, v] of initialNamedStates) {
      namedStates.set(k, cloneListCounterState(v));
    }
  }

  for (let i = 0; i < blockCount; i++) {
    const ls = getBlockListStyle(i);
    if (!ls || ls.type === "none") {
      anonState = null;
      markers[i] = undefined;
      continue;
    }

    const lv = normalizeListLevel(ls.level);

    if (ls.type === "bullet") {
      anonState = null;
      const text = ls.bulletChar && ls.bulletChar.length > 0
        ? ls.bulletChar
        : DEFAULT_LIST_BULLET_CHAR;
      markers[i] = { text, config: ls, level: lv };
      continue;
    }

    const trimmedName = ls.listName?.trim();
    const listKey = trimmedName && trimmedName.length > 0 ? trimmedName : undefined;

    if (listKey !== undefined) {
      // 명명 목록이 등장하면 익명 목록 시퀀스는 중단된다.
      anonState = null;
      const existing = namedStates.get(listKey) ?? null;
      const { nextState, text } = advanceListCounterState(existing, ls, ls.type, lv);
      namedStates.set(listKey, nextState);
      markers[i] = { text, config: ls, level: lv };
    } else {
      const { nextState, text } = advanceListCounterState(anonState, ls, ls.type, lv);
      anonState = nextState;
      markers[i] = { text, config: ls, level: lv };
    }
  }

  return { markers, finalNamedStates: namedStates };
};

/**
 * 전체 문단 블록(`0..blockCount-1`)을 선형 스캔하여 각 블록의 목록 마커를 산출한다.
 */
export const computeBlockListMarkers = (
  blockCount: number,
  getBlockListStyle: (blockIndex: number) => ListStyleConfig | undefined,
  initialNamedStates?: ReadonlyMap<string, ListCounterState>,
): (ResolvedBlockListMarker | undefined)[] =>
  computeBlockListMarkersWithState(blockCount, getBlockListStyle, initialNamedStates).markers;
