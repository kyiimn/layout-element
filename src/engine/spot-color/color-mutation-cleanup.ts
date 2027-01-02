/**
 * 스와치 리네임/삭제/병합 시 색상 셋 키 정리 및 오염 키 제거 유틸리티 (L2 DOM-free).
 *
 * `color-references.ts`에서 추출된 제자리 정리·키 교체 순수 헬퍼 모음이다.
 *
 * @file src/engine/spot-color/color-mutation-cleanup.ts
 */

import type { CMYKColorSet, ColorSwatchEntry, DocumentData } from "@/types";
import { isForbiddenSwatchKey } from "./plate-identity";
import {
  isPlainObjectRecord,
  safeDeleteOwnProp,
  safeHasOwn,
  safeObjectEntries,
  safeObjectKeys,
} from "./safe-record";

/**
 * `colors` 맵의 키를 이름 변경한다 (원본 불변).
 *
 * @param colors - 원본 색상 셋
 * @param from - 기존 키
 * @param to - 새 키
 * @returns 키가 교체된 새 색상 셋
 * @throws {Error} 대상 키가 금지 키이거나 이미 존재할 때
 */
export const renameColorSetKey = (
  colors: CMYKColorSet | undefined,
  from: string,
  to: string,
): CMYKColorSet | undefined => {
  if (isForbiddenSwatchKey(to)) {
    throw new Error(`Invalid target swatch name "${to}"`);
  }
  if (!colors || from === to) return colors;
  if (!safeHasOwn(colors, from)) return colors;
  if (safeHasOwn(colors, to)) {
    throw new Error(`Cannot rename swatch "${from}" to existing swatch "${to}"`);
  }
  const next: CMYKColorSet = {};
  for (const [key, value] of safeObjectEntries(colors)) {
    if (isForbiddenSwatchKey(key)) continue;
    if (key === from) {
      next[to] = value as ColorSwatchEntry;
      continue;
    }
    next[key] = value as ColorSwatchEntry;
  }
  return next;
};

/**
 * `colors` 맵에서 지정 키들을 제거한다 (원본 불변).
 *
 * @param colors - 원본 색상 셋
 * @param removeNames - 제거할 키 집합
 * @returns 키 제거된 새 색상 셋
 * @throws 없음
 */
export const removeColorSetKeys = (
  colors: CMYKColorSet | undefined,
  removeNames: ReadonlySet<string>,
): CMYKColorSet | undefined => {
  if (!colors) return colors;
  const next: CMYKColorSet = {};
  for (const [key, value] of safeObjectEntries(colors)) {
    if (isForbiddenSwatchKey(key)) continue;
    if (!removeNames.has(key)) next[key] = value as ColorSwatchEntry;
  }
  return next;
};

/**
 * 문서 `colors` 맵에서 프로토타입 오염·금지 키를 안전하게 제거한다.
 *
 * @param doc - 대상 문서 데이터 (제자리 정리)
 * @returns 없음
 * @throws 없음
 */
export const stripForbiddenColorKeysInPlace = (doc: DocumentData): void => {
  const colors = doc.colors;
  if (!isPlainObjectRecord(colors)) return;
  for (const key of safeObjectKeys(colors)) {
    if (isForbiddenSwatchKey(key)) {
      safeDeleteOwnProp(colors, key);
    }
  }
};
