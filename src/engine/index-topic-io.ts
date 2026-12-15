/**
 * 색인 토픽 직렬화·병합 (순수, DOM-free) — Import/Export Topics.
 *
 * @file src/engine/index-topic-io.ts
 */

import type { DocumentData, IndexTopicCrossRef, IndexTopicData } from "../types";
import { genUUID } from "../utils/gen-uuid";

const LEVEL_SEP = "\0";

const levelsKey = (levels: readonly (string | undefined)[]): string =>
  levels.filter((l): l is string => typeof l === "string" && l.length > 0).join(LEVEL_SEP);

/** 토픽 목록을 JSON 직렬화 가능한 형태로 반환한다 (Export). */
export const serializeIndexTopics = (
  topics: readonly IndexTopicData[] | undefined,
): readonly IndexTopicData[] => topics ?? [];

const remapCrossRefs = (
  topic: IndexTopicData,
  idMap: ReadonlyMap<string, string>,
): IndexTopicData => {
  if (topic.crossRefs === undefined) return topic;
  const remapped: IndexTopicCrossRef[] = [];
  for (const cr of topic.crossRefs) {
    const target = idMap.get(cr.targetTopicId);
    if (target === undefined) continue;
    remapped.push({ ...cr, targetTopicId: target });
  }
  if (remapped.length === 0) {
    const { crossRefs: _omit, ...rest } = topic;
    return rest;
  }
  return { ...topic, crossRefs: remapped };
};

/** 가져온 토픽을 문서에 병합한다. `levels` 기준으로 동일 토픽은 재사용하고 상호참조 대상 id를 재해석한다. */
export const mergeIndexTopics = (
  doc: DocumentData,
  imported: readonly IndexTopicData[],
): { doc: DocumentData; added: number; reused: number } => {
  if (imported.length === 0) return { doc, added: 0, reused: 0 };

  const existing = doc.indexTopics ?? [];
  const byKey = new Map<string, IndexTopicData>();
  const idMap = new Map<string, string>();
  for (const t of existing) {
    byKey.set(levelsKey(t.levels), t);
    idMap.set(t.id, t.id);
  }

  let added = 0;
  let reused = 0;
  const importedResolved: IndexTopicData[] = [];

  for (const topic of imported) {
    const key = levelsKey(topic.levels);
    const found = byKey.get(key);
    if (found !== undefined) {
      idMap.set(topic.id, found.id);
      reused++;
      continue;
    }
    const newId = `it-${genUUID()}`;
    idMap.set(topic.id, newId);
    byKey.set(key, { ...topic, id: newId });
    importedResolved.push({ ...topic, id: newId });
    added++;
  }

  const merged = [...existing, ...importedResolved.map((t) => remapCrossRefs(t, idMap))];
  return { doc: { ...doc, indexTopics: merged }, added, reused };
};
