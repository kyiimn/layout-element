/**
 * 색인 토픽 대문자화(첫 영문자만 대문자화) 순수 로직.
 *
 * @file src/engine/index-capitalize.ts
 */

import type { IndexTopicData } from "../types";

export type IndexCapitalizeScope =
  | "selectedTopic"
  | "selectedTopicAndSubtopics"
  | "allLevel1"
  | "all";

const capitalizeFirstEnglish = (s: string): string => {
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (ch >= "a" && ch <= "z") {
      return s.slice(0, i) + ch.toUpperCase() + s.slice(i + 1);
    }
    if (ch >= "A" && ch <= "Z") return s;
  }
  return s;
};

const isSubtopicOf = (child: IndexTopicData, parent: IndexTopicData): boolean => {
  const parentLevels = parent.levels.filter((lv): lv is string => typeof lv === "string" && lv.length > 0);
  const childLevels = child.levels.filter((lv): lv is string => typeof lv === "string" && lv.length > 0);
  if (childLevels.length <= parentLevels.length) return false;
  return parentLevels.every((lv, i) => childLevels[i] === lv);
};

const toFourTuple = (items: readonly (string | undefined)[]): [string, string?, string?, string?] => {
  const head = items[0] ?? "";
  const out: [string, string?, string?, string?] = [head];
  if (items[1] !== undefined) out[1] = items[1];
  if (items[2] !== undefined) out[2] = items[2];
  if (items[3] !== undefined) out[3] = items[3];
  return out;
};

const toOptionalFourTuple = (
  items: readonly (string | undefined)[],
): [string?, string?, string?, string?] => {
  const out: [string?, string?, string?, string?] = [];
  for (let i = 0; i < 4; i++) {
    if (items[i] !== undefined) out[i] = items[i];
  }
  return out;
};

const applyToTopic = (t: IndexTopicData, levelMask?: readonly boolean[]): IndexTopicData => {
  const levels = toFourTuple(
    t.levels.map((lv, i) => {
      if (lv === undefined) return lv;
      if (levelMask !== undefined && levelMask[i] !== true) return lv;
      return capitalizeFirstEnglish(lv);
    }),
  );
  const sortBy = t.sortBy
    ? toOptionalFourTuple(
        t.sortBy.map((s, i) => {
          if (s === undefined) return s;
          if (levelMask !== undefined && levelMask[i] !== true) return s;
          return capitalizeFirstEnglish(s);
        }),
      )
    : undefined;
  return {
    ...t,
    levels,
    ...(sortBy !== undefined && { sortBy }),
  };
};

/** 색인 토픽 배열에 지정 범위의 대문자화(첫 영문자)를 적용한 새 배열을 반환한다. */
export const capitalizeIndexTopicLevels = (
  topics: readonly IndexTopicData[],
  scope: IndexCapitalizeScope,
  topicId?: string,
): IndexTopicData[] => {
  switch (scope) {
    case "selectedTopic":
      return topics.map((t) => (topicId !== undefined && t.id === topicId ? applyToTopic(t) : t));
    case "selectedTopicAndSubtopics": {
      const parent = topics.find((t) => t.id === topicId);
      if (parent === undefined) return [...topics];
      return topics.map((t) =>
        t.id === topicId || isSubtopicOf(t, parent) ? applyToTopic(t) : t,
      );
    }
    case "allLevel1":
      return topics.map((t) => applyToTopic(t, [true, false, false, false]));
    case "all":
      return topics.map((t) => applyToTopic(t));
  }
};
