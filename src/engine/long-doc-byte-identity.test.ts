import { describe, expect, it } from "vitest";
import { normalizeDocumentData, type DocumentData } from "@/types";
import { pruneOrphanedLongDocEntries } from "./document-cleanup";
import { syncEndnoteStories } from "./endnote-sync";
import { updateAllCrossReferences } from "./cross-ref-engine";

describe("long-doc serialization byte-identity", () => {
  it("emits zero new keys for standard CTS documents without long-doc features", () => {
    const ctsDoc: DocumentData = {
      id: "cts-doc-1",
      width: 257,
      height: 370,
      columns: 6,
      gap: 3,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: "Noto Sans KR", fontSize: 3.5 },
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 257,
          height: 370,
          columns: 6,
          gap: 3,
          paragraphStyle: { lineGap: 1.25 },
          textStyle: { fontFamily: "Noto Sans KR", fontSize: 3.5 },
          children: [
            {
              type: "frame",
              id: "f1",
              position: "static",
              left: 0,
              top: 0,
              width: 100,
              height: 50,
              children: {
                type: "text-frame",
                id: "tf1",
                content: ["일반 기사 본문입니다."],
              },
            },
          ],
        },
      ],
    };

    const normalized = normalizeDocumentData(ctsDoc);
    const cleaned = pruneOrphanedLongDocEntries(normalized);
    const synced = syncEndnoteStories(cleaned);
    const xreffed = updateAllCrossReferences(synced);

    expect(JSON.stringify(xreffed)).toBe(JSON.stringify(normalized));
    for (const key of [
      "footnotes",
      "endnotes",
      "footnoteOptions",
      "endnoteOptions",
      "tocStyles",
      "tocInstances",
      "indexTopics",
      "indexMarkers",
      "indexOptions",
      "textAnchors",
      "crossReferenceFormats",
      "crossReferences",
    ]) {
      expect(key in xreffed).toBe(false);
    }
  });
});
