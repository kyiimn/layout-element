import { describe, expect, it } from "vitest";
import { INLINE_MARKER_SENTINEL } from "@/constants";
import type { DocumentData } from "@/types";
import { resolveIndexMarkerLocation, resolveIndexMarkerStatus } from "./index-location";

const buildDoc = (hidden: boolean): DocumentData => ({
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  indexTopics: [{ id: "tp", levels: ["주제"] }],
  indexMarkers: [{ id: "m1", topicId: "tp", pageRangeType: "currentPage" }],
  pages: [
    {
      id: "p1",
      pageNumber: 1,
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      children: [
        {
          type: "frame",
          id: "f1",
          ...(hidden && { visible: false }),
          position: "absolute",
          left: 10,
          top: 10,
          width: 80,
          height: 80,
          children: {
            type: "text-frame",
            id: "tf1",
            content: ["앞", { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m1"] }, "뒤"],
          },
        },
      ],
    },
  ],
});

describe("index-location", () => {
  it("resolves a marker's frame and plain-text offset", () => {
    const loc = resolveIndexMarkerLocation(buildDoc(false), "m1");
    expect(loc).toEqual({ frameId: "tf1", storyOffset: 1 });
  });

  it("returns undefined for an unknown marker", () => {
    expect(resolveIndexMarkerLocation(buildDoc(false), "nope")).toBeUndefined();
  });

  it("classifies ok / hidden / missing / pasteboard / master / thread-hidden statuses", () => {
    expect(resolveIndexMarkerStatus(buildDoc(false), "m1")).toBe("ok");
    expect(resolveIndexMarkerStatus(buildDoc(true), "m1")).toBe("hidden");
    expect(resolveIndexMarkerStatus(buildDoc(false), "nope")).toBe("missing");

    const pasteboardDoc = buildDoc(false);
    const frame0 = pasteboardDoc.pages?.[0]?.children?.[0];
    if (frame0 && frame0.type === "frame") {
      frame0.left = 200;
    }
    expect(resolveIndexMarkerStatus(pasteboardDoc, "m1")).toBe("pasteboard");

    const masterDoc = buildDoc(false);
    const mFrame = masterDoc.pages?.[0]?.children?.[0];
    if (mFrame) {
      (mFrame as { masterOriginId?: string }).masterOriginId = "master-1";
    }
    expect(resolveIndexMarkerStatus(masterDoc, "m1")).toBe("master");

    const threadDoc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      indexTopics: [{ id: "tp", levels: ["주제"] }],
      indexMarkers: [{ id: "m-thread", topicId: "tp", pageRangeType: "currentPage" }],
      stories: [
        {
          id: "s1",
          textFrameIds: ["tf-head", "tf-tail"],
          content: ["앞", { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m-thread"] }],
        },
      ],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [
            {
              type: "frame",
              id: "f-head",
              position: "absolute",
              left: 0,
              top: 0,
              width: 50,
              height: 50,
              children: { type: "text-frame", id: "tf-head" },
            },
            {
              type: "frame",
              id: "f-tail",
              visible: false,
              position: "absolute",
              left: 50,
              top: 0,
              width: 50,
              height: 50,
              children: { type: "text-frame", id: "tf-tail" },
            },
          ],
        },
      ],
    };
    const fakeEngine = {
      pageEngines: [
        {
          findEngineById: (id: string) =>
            id === "tf-head"
              ? { contentFrom: 0, overflowContentFrom: 1 }
              : id === "tf-tail"
                ? { contentFrom: 1, overflowContentFrom: -1 }
                : undefined,
        },
      ],
    };
    expect(
      resolveIndexMarkerStatus(threadDoc, "m-thread", fakeEngine as never),
    ).toBe("hidden");

    const oversetEngine = {
      pageEngines: [
        {
          findEngineById: (id: string) =>
            id === "tf-head"
              ? { contentFrom: 0, overflowContentFrom: 1 }
              : id === "tf-tail"
                ? { contentFrom: 1, overflowContentFrom: 1 }
                : undefined,
        },
      ],
    };
    expect(
      resolveIndexMarkerStatus(threadDoc, "m-thread", oversetEngine as never),
    ).toBe("overset");
  });
});
