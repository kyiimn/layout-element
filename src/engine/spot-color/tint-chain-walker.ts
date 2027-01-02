/**
 * Tint/Alias 체인 추적 및 순환 제거 단일 엔진 (L2 DOM-free).
 *
 * `color-resolver.ts`와 `ink-alias.ts`가 공유하는 판 키 순환 제거 알고리즘과
 * 순환 방어 Tint 체인 워커를 단일 모듈로 제공한다 (`RF-01`, `RF-09`).
 *
 * @file src/engine/spot-color/tint-chain-walker.ts
 */

import {
  isForbiddenSwatchKey,
  normalizeSpotColorantName,
  normalizeSpotPlateKey,
} from "./plate-identity";
import { safeDeleteOwnProp, safeReadAliasTo } from "./safe-record";
import { clampTintPercent } from "../tint";

/** 기본 Tint 체인 최대 깊이. */
export const MAX_TINT_CHAIN_DEPTH = 32;

export type TintChainEntry = {
  kind: "tint";
  parentName: string;
  tint: number;
};

export type TintChainWalkResult<TSwatch> = {
  rootName: string;
  rootSwatch: TSwatch | undefined;
  effectiveTint: number;
  cyclic: boolean;
  missingParent: boolean;
};

/**
 * 판 키 기준 alias 맵에서 순환 간선을 결정론적으로 제거한다.
 *
 * @param overrideByPlate - 정규화 판 키 → override 엔트리 맵
 * @param onDeleteAlias - 순환 간선 제거 시 호출될 콜백 (생략 시 `entry.aliasTo` 안전 삭제)
 * @param resolveCanonicalPlate - 선택적 판 키 정본 매퍼
 * @returns 없음
 * @throws 없음
 */
export function breakPlateAliasCycles<T extends { aliasTo?: string }>(
  overrideByPlate: Map<string, T>,
  onDeleteAlias?: (plate: string, entry: T) => void,
  resolveCanonicalPlate?: (plateKey: string) => string,
): void {
  const resolveCanonical = (plate: string): string => {
    if (!resolveCanonicalPlate) return plate;
    try {
      const mapped = resolveCanonicalPlate(plate);
      return typeof mapped === "string" && mapped !== "" ? mapped : plate;
    } catch {
      return plate;
    }
  };
  for (const startPlate of overrideByPlate.keys()) {
    const visitedPlates = new Set<string>([startPlate, resolveCanonical(startPlate)]);
    let currentPlate = startPlate;
    while (true) {
      const entry = overrideByPlate.get(currentPlate);
      if (!entry) break;
      const next = safeReadAliasTo(entry);
      if (typeof next !== "string" || next === "" || isForbiddenSwatchKey(next)) break;
      if (normalizeSpotColorantName(next) === null) break;
      const nextPlate = normalizeSpotPlateKey(next);
      const nextCanonical = resolveCanonical(nextPlate);
      if (visitedPlates.has(nextPlate) || visitedPlates.has(nextCanonical)) {
        if (onDeleteAlias) {
          onDeleteAlias(currentPlate, entry);
        } else {
          safeDeleteOwnProp(entry, "aliasTo");
        }
        break;
      }
      const nextNode = overrideByPlate.has(nextPlate)
        ? nextPlate
        : overrideByPlate.has(nextCanonical)
          ? nextCanonical
          : undefined;
      if (nextNode === undefined) break;
      visitedPlates.add(nextPlate);
      visitedPlates.add(nextCanonical);
      currentPlate = nextNode;
    }
  }
}

/**
 * Tint 체인을 순환 감지·깊이 제한 하에 추적해 최종 기본 스와치와 누적 tint(%)를 계산한다.
 *
 * @param startName - 시작 스와치 이름
 * @param localTint - 호출 지점 로컬 tint(%)
 * @param resolveEntry - 스와치 조회 함수
 * @param maxDepth - 최대 추적 깊이 (기본 32)
 * @returns 최종 스와치·누적 tint·순환/누락 여부
 * @throws 없음
 */
export const walkTintChainGeneric = <TSwatch extends { kind: string }>(
  startName: string,
  localTint: number,
  resolveEntry: (name: string) => TSwatch | undefined,
  maxDepth: number = MAX_TINT_CHAIN_DEPTH,
): TintChainWalkResult<TSwatch> => {
  let effectiveTint = clampTintPercent(localTint);
  let currentName = startName;
  const visited = new Set<string>([startName]);

  for (let depth = 0; depth < maxDepth; depth += 1) {
    const entry = resolveEntry(currentName);
    if (!entry) {
      return {
        rootName: currentName,
        rootSwatch: undefined,
        effectiveTint,
        cyclic: false,
        missingParent: true,
      };
    }
    if (entry.kind !== "tint") {
      return {
        rootName: currentName,
        rootSwatch: entry,
        effectiveTint,
        cyclic: false,
        missingParent: false,
      };
    }
    const tintEntry = entry as unknown as TintChainEntry;
    const parentName = tintEntry.parentName;
    if (typeof parentName !== "string" || parentName === "") {
      return {
        rootName: currentName,
        rootSwatch: undefined,
        effectiveTint,
        cyclic: false,
        missingParent: true,
      };
    }
    if (visited.has(parentName)) {
      return {
        rootName: parentName,
        rootSwatch: undefined,
        effectiveTint,
        cyclic: true,
        missingParent: false,
      };
    }
    visited.add(parentName);
    effectiveTint = (effectiveTint * clampTintPercent(tintEntry.tint)) / 100;
    currentName = parentName;
  }

  return {
    rootName: currentName,
    rootSwatch: undefined,
    effectiveTint,
    cyclic: true,
    missingParent: false,
  };
};
