import { describe, expect, it } from "vitest";
import type { DocumentData, IndexTopicData } from "@/types";
import { mergeIndexTopics } from "./index-topic-io";

const doc: DocumentData = {
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  indexTopics: [{ id: "tp-existing", levels: ["동물", "고양이"] }],
};

describe("index-topic-io", () => {
  it("reuses a topic with the same levels and remaps cross-ref target ids", () => {
    const imported: IndexTopicData[] = [
      { id: "src-1", levels: ["동물", "고양이"] },
      { id: "src-2", levels: ["동물", "개"], crossRefs: [{ type: "see", targetTopicId: "src-1" }] },
    ];

    const res = mergeIndexTopics(doc, imported);
    expect(res.added).toBe(1);
    expect(res.reused).toBe(1);

    const cat = (res.doc.indexTopics ?? []).find((t) => t.levels[0] === "동물" && t.levels[1] === "고양이");
    const dog = (res.doc.indexTopics ?? []).find((t) => t.levels[0] === "동물" && t.levels[1] === "개");
    expect(cat?.id).toBe("tp-existing");
    expect(dog?.crossRefs?.[0]?.targetTopicId).toBe("tp-existing");
  });

  it("returns the doc unchanged for an empty import", () => {
    const res = mergeIndexTopics(doc, []);
    expect(res.added).toBe(0);
    expect(res.reused).toBe(0);
    expect(res.doc).toBe(doc);
  });
});
