import { describe, expect, it } from "vitest";
import { INLINE_MARKER_SENTINEL } from "@/constants";
import {
  collectReferencedInlineIds,
  pruneOrphanedLongDocEntries,
  type LongDocCleanupDocument,
} from "./document-cleanup";

const baseDoc = (
  overrides?: Pick<LongDocCleanupDocument, "stories" | "footnotes" | "endnotes" | "indexMarkers" | "textAnchors" | "crossReferences">,
): LongDocCleanupDocument => ({
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  pages: [
    {
      id: "p1",
      pageNumber: 1,
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      children: [
        {
          type: "frame",
          id: "f1",
          position: "absolute",
          left: 10,
          top: 10,
          width: 100,
          height: 100,
          children: {
            type: "text-frame",
            id: "tf1",
            content: [
              "Body",
              { content: "1", footnoteId: "fn-1" },
              { content: "i", endnoteId: "en-1" },
              { content: "See", crossReferenceId: "xr-1" },
              { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["im-1"] },
              { content: INLINE_MARKER_SENTINEL, textAnchorId: "ta-1" },
            ],
          },
        },
      ],
    },
  ],
  ...overrides,
});

describe("document-cleanup", () => {
  it("returns exact same reference when no long-doc registries exist", () => {
    const doc = baseDoc();
    expect(pruneOrphanedLongDocEntries(doc)).toBe(doc);
  });

  it("collects referenced IDs across pages, stories, tables, and note bodies", () => {
    const doc = baseDoc({
      stories: [
        {
          id: "s1",
          textFrameIds: ["tf-s1"],
          content: [{ content: "2", footnoteId: "fn-2" }],
        },
      ],
      footnotes: [
        { id: "fn-1", content: [{ content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["im-2"] }] },
        { id: "fn-2", content: "Second" },
      ],
    });
    const refs = collectReferencedInlineIds(doc);
    expect([...refs.footnoteIds].sort()).toEqual(["fn-1", "fn-2"]);
    expect([...refs.endnoteIds]).toEqual(["en-1"]);
    expect([...refs.crossReferenceIds]).toEqual(["xr-1"]);
    expect([...refs.indexMarkerIds].sort()).toEqual(["im-1", "im-2"]);
    expect([...refs.textAnchorIds]).toEqual(["ta-1"]);
  });

  it("prunes orphaned entries while preserving crossReferences whose target anchor disappeared", () => {
    const doc = baseDoc({
      footnotes: [
        { id: "fn-1", content: "Keep" },
        { id: "fn-orphan", content: "Drop" },
      ],
      endnotes: [{ id: "en-orphan", content: "Drop" }],
      indexMarkers: [
        { id: "im-1", topicId: "tp-1", pageRangeType: "currentPage" },
        { id: "im-orphan", topicId: "tp-1", pageRangeType: "currentPage" },
      ],
      textAnchors: [
        { id: "ta-1", name: "Anchor 1" },
        { id: "ta-deleted-from-body", name: "Deleted Anchor" },
      ],
      crossReferences: [
        { id: "xr-1", destinationType: "textAnchor", targetAnchorId: "ta-deleted-from-body", formatId: "preset-full-para", lastResolvedText: "Deleted" },
        { id: "xr-orphan", destinationType: "textAnchor", targetAnchorId: "ta-1", formatId: "preset-full-para", lastResolvedText: "Orphan" },
      ],
    });

    const pruned = pruneOrphanedLongDocEntries(doc);
    expect(pruned.footnotes).toEqual([{ id: "fn-1", content: "Keep" }]);
    // endnotes became empty -> omitted
    expect("endnotes" in pruned).toBe(false);
    expect(pruned.indexMarkers).toEqual([{ id: "im-1", topicId: "tp-1", pageRangeType: "currentPage" }]);
    expect(pruned.textAnchors).toEqual([{ id: "ta-1", name: "Anchor 1" }]);
    // xr-1 stays even though ta-deleted-from-body was pruned (becomes unresolved per InDesign)
    expect(pruned.crossReferences).toEqual([
      { id: "xr-1", destinationType: "textAnchor", targetAnchorId: "ta-deleted-from-body", formatId: "preset-full-para", lastResolvedText: "Deleted" },
    ]);
  });
});
