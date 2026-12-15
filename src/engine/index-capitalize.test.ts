import { describe, expect, it } from "vitest";
import type { IndexTopicData } from "@/types";
import { capitalizeIndexTopicLevels } from "./index-capitalize";

const topics: IndexTopicData[] = [
  { id: "a", levels: ["cats and dogs", "kittens"] },
  { id: "sub", levels: ["cats and dogs", "kittens", "calicos"] },
  { id: "c", levels: ["dogs"] },
  { id: "k", levels: ["한글주제"] },
];

describe("index-capitalize", () => {
  it("capitalizes only the first English letter, leaving Korean unchanged", () => {
    const result = capitalizeIndexTopicLevels(topics, "all");
    expect(result.find((t) => t.id === "a")?.levels[0]).toBe("Cats and dogs");
    expect(result.find((t) => t.id === "k")?.levels[0]).toBe("한글주제");
  });

  it("applies selectedTopic only to the given topic", () => {
    const result = capitalizeIndexTopicLevels(topics, "selectedTopic", "c");
    expect(result.find((t) => t.id === "c")?.levels[0]).toBe("Dogs");
    expect(result.find((t) => t.id === "a")?.levels[0]).toBe("cats and dogs");
  });

  it("applies selectedTopicAndSubtopics to the topic and its subtopics", () => {
    const result = capitalizeIndexTopicLevels(topics, "selectedTopicAndSubtopics", "a");
    expect(result.find((t) => t.id === "a")?.levels[0]).toBe("Cats and dogs");
    expect(result.find((t) => t.id === "sub")?.levels[0]).toBe("Cats and dogs");
    expect(result.find((t) => t.id === "sub")?.levels[2]).toBe("Calicos");
    expect(result.find((t) => t.id === "c")?.levels[0]).toBe("dogs");
  });

  it("applies allLevel1 to level 1 only", () => {
    const result = capitalizeIndexTopicLevels(topics, "allLevel1");
    expect(result.find((t) => t.id === "a")?.levels[0]).toBe("Cats and dogs");
    expect(result.find((t) => t.id === "a")?.levels[1]).toBe("kittens");
  });
});
