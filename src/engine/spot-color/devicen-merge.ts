/**
 * Mixed Ink / DeviceN 판 병합·메타데이터 우선순위 결정 단일 엔진 (L2 DOM-free).
 *
 * `color-resolver.ts`에서 추출되어 순서 독립적 판 병합, Zero-Ink, 감산 Tint 합성,
 * 정본/별칭 `inkType`/`solidity` 병합 규칙을 단독 소유한다 (`RF-10`).
 *
 * @file src/engine/spot-color/devicen-merge.ts
 */

import type { InkType, SpotAlternateSpec } from "@/types";
import { clampTintPercent } from "../tint";
import { combineSubtractiveTintPercent } from "./mixed-ink-rules";
import {
  compareSpotPlateKeys,
  normalizeSpotPlateKey,
} from "./plate-identity";

export type MutableDeviceNColorant = {
  name: string;
  type: "process" | "spot";
  tint: number;
  alternate?: SpotAlternateSpec;
  solidity?: number;
  inkType?: InkType;
};

/**
 * 혼합 잉크/DeviceN 판 병합 시 메타데이터 교체 여부를 판정하는 단일 SSOT.
 *
 * @param prevTint - 기존 컴포넌트 농도 (0–100)
 * @param incomingTint - 유입 컴포넌트 농도 (0–100)
 * @param existingIsCanonical - 기존 항목이 정본 판인지 여부
 * @param incomingIsCanonical - 유입 항목이 정본 판인지 여부
 * @returns 유입 항목 메타데이터로 교체해야 하면 `true`
 * @throws 없음
 */
export const shouldReplaceMixedPlateMetadata = (
  prevTint: number,
  incomingTint: number,
  existingIsCanonical: boolean,
  incomingIsCanonical: boolean,
): boolean =>
  (!existingIsCanonical && incomingIsCanonical) ||
  (prevTint === 0 && incomingTint > 0 && existingIsCanonical === incomingIsCanonical);

/** DeviceN 판 병합 시 canonical/alias 메타데이터를 순서 독립적으로 추적하는 내부 상태. */
export type DeviceNPlateMergeState = {
  canonical: MutableDeviceNColorant | undefined;
  canonicalSourceKey: string;
  canonicalTint: number;
  alias: MutableDeviceNColorant | undefined;
  aliasSourceKey: string;
  aliasSourceKeys: Set<string>;
  aliasTint: number;
};

export const createDeviceNPlateMergeState = (): DeviceNPlateMergeState => ({
  canonical: undefined,
  canonicalSourceKey: "",
  canonicalTint: 0,
  alias: undefined,
  aliasSourceKey: "",
  aliasSourceKeys: new Set<string>(),
  aliasTint: 0,
});

/**
 * 비정본(alias) 메타데이터 우선순위 판정 (순서 독립).
 * positive tint가 0-tint보다 우선하고, 동률은 sourceKey(NFC 우선 + UTF-16)로 결정한다.
 */
export const shouldReplaceNonCanonicalMetadata = (
  bestTint: number,
  incomingTint: number,
  bestSourceKey: string,
  incomingSourceKey: string,
): boolean => {
  const bestPositive = bestTint > 0;
  const incomingPositive = incomingTint > 0;
  if (incomingPositive && !bestPositive) return true;
  if (bestPositive && !incomingPositive) return false;
  return compareSpotPlateKeys(incomingSourceKey, bestSourceKey) < 0;
};

/**
 * canonical/alias 상태로부터 최종 메타데이터를 결정론적으로 적용한다.
 */
export const applyDeviceNMetadata = (
  entry: MutableDeviceNColorant,
  state: DeviceNPlateMergeState,
): void => {
  const canonical = state.canonical;
  const alias = state.alias;
  if (canonical !== undefined) {
    entry.name = canonical.name;
    if (canonical.alternate !== undefined) entry.alternate = canonical.alternate;
    else delete entry.alternate;
    const inkType = canonical.inkType ?? alias?.inkType;
    if (inkType !== undefined) entry.inkType = inkType;
    else delete entry.inkType;
    let solidity: number | undefined;
    if (state.canonicalTint > 0) {
      solidity = canonical.solidity;
    } else if (state.aliasTint > 0) {
      if (alias?.solidity === undefined) solidity = undefined;
      else if (canonical.solidity === undefined) solidity = alias.solidity;
      else solidity = canonical.solidity;
    } else {
      solidity = canonical.solidity;
    }
    if (solidity !== undefined) entry.solidity = solidity;
    else delete entry.solidity;
    return;
  }
  if (alias !== undefined) {
    entry.name = alias.name;
    if (alias.alternate !== undefined) entry.alternate = alias.alternate;
    else delete entry.alternate;
    if (alias.inkType !== undefined) entry.inkType = alias.inkType;
    else delete entry.inkType;
    if (alias.solidity !== undefined) entry.solidity = alias.solidity;
    else delete entry.solidity;
  }
};

/**
 * DeviceN colorant 엔트리를 감산 합성·정본 메타데이터 우선 규칙으로 병합한다.
 */
export function mergeDeviceNColorantEntry(
  list: MutableDeviceNColorant[],
  indexByKey: Map<string, number>,
  incoming: MutableDeviceNColorant,
  canonicalKeys?: Set<string>,
  incomingIsCanonical = false,
  incomingSourceKey?: string,
  stateByKey?: Map<string, DeviceNPlateMergeState>,
  sourceKeyRecorder?: Map<MutableDeviceNColorant, string[]>,
): void {
  const normalizedName = incoming.type === "spot" ? incoming.name.trim() : incoming.name;
  const key = incoming.type === "spot"
    ? `spot:${normalizeSpotPlateKey(normalizedName)}`
    : `process:${normalizedName}`;
  const incomingTint = clampTintPercent(incoming.tint);
  const sourceKey = incomingSourceKey ?? normalizedName;

  const existingIndex = indexByKey.get(key);
  if (existingIndex === undefined) {
    indexByKey.set(key, list.length);
    const entry: MutableDeviceNColorant = { ...incoming, name: normalizedName, tint: incomingTint };
    list.push(entry);
    if (sourceKeyRecorder) sourceKeyRecorder.set(entry, [sourceKey]);
    if (stateByKey) {
      const state = stateByKey.get(key) ?? createDeviceNPlateMergeState();
      if (incomingIsCanonical) {
        state.canonical = { ...incoming, name: normalizedName, tint: incomingTint };
        state.canonicalSourceKey = sourceKey;
        state.canonicalTint = incomingTint;
      } else {
        state.alias = { ...incoming, name: normalizedName, tint: incomingTint };
        state.aliasSourceKey = sourceKey;
        if (sourceKey !== "") state.aliasSourceKeys.add(sourceKey);
        state.aliasTint = incomingTint;
      }
      stateByKey.set(key, state);
    }
    if (incomingIsCanonical) canonicalKeys?.add(key);
    return;
  }

  const existing = list[existingIndex]!;
  const prevTint = clampTintPercent(existing.tint);
  existing.tint = combineSubtractiveTintPercent(prevTint, incomingTint);

  if (!stateByKey) {
    const existingIsCanonical = canonicalKeys?.has(key) === true;
    const shouldReplaceMetadata = shouldReplaceMixedPlateMetadata(
      prevTint,
      incomingTint,
      existingIsCanonical,
      incomingIsCanonical,
    );
    if (shouldReplaceMetadata) {
      existing.name = normalizedName;
      if (incoming.alternate !== undefined) existing.alternate = incoming.alternate;
      else delete existing.alternate;
      if (incoming.solidity !== undefined) existing.solidity = incoming.solidity;
      else delete existing.solidity;
      if (incoming.inkType !== undefined) existing.inkType = incoming.inkType;
      else if (existing.inkType === undefined) delete existing.inkType;
      if (incomingIsCanonical) canonicalKeys?.add(key);
    } else if (prevTint === 0 && incomingTint > 0 && existingIsCanonical && !incomingIsCanonical) {
      if (incoming.solidity === undefined) delete existing.solidity;
      else if (existing.solidity === undefined) existing.solidity = incoming.solidity;
      if (existing.inkType === undefined && incoming.inkType !== undefined) existing.inkType = incoming.inkType;
    }
    return;
  }

  const state = stateByKey.get(key) ?? createDeviceNPlateMergeState();
  if (incomingIsCanonical) {
    state.canonicalTint = combineSubtractiveTintPercent(state.canonicalTint, incomingTint);
    if (state.canonical === undefined) {
      state.canonical = { ...incoming, name: normalizedName, tint: incomingTint };
      state.canonicalSourceKey = sourceKey;
    }
    canonicalKeys?.add(key);
  } else {
    if (sourceKey !== "") state.aliasSourceKeys.add(sourceKey);
    state.aliasTint = combineSubtractiveTintPercent(state.aliasTint, incomingTint);
    if (state.alias === undefined) {
      state.alias = { ...incoming, name: normalizedName, tint: incomingTint };
      state.aliasSourceKey = sourceKey;
    } else {
      const bestTint = clampTintPercent(state.alias.tint);
      if (
        shouldReplaceNonCanonicalMetadata(
          bestTint,
          incomingTint,
          state.aliasSourceKey,
          sourceKey,
        )
      ) {
        state.alias = { ...incoming, name: normalizedName, tint: incomingTint };
        state.aliasSourceKey = sourceKey;
      }
    }
  }
  stateByKey.set(key, state);
  applyDeviceNMetadata(existing, state);
  if (sourceKeyRecorder) {
    const recorded: string[] = [];
    const pushKey = (k: string): void => {
      if (k !== "" && !recorded.includes(k)) recorded.push(k);
    };
    pushKey(state.canonicalSourceKey);
    pushKey(state.aliasSourceKey);
    for (const k of state.aliasSourceKeys) pushKey(k);
    if (recorded.length === 0) pushKey(sourceKey);
    sourceKeyRecorder.set(existing, recorded);
  }
}
