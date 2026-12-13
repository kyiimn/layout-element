import { describe, expect, it } from "vitest";
import { type DocumentData } from "@/types";
import { normalizeDocumentData } from "./document-normalize";
import { pruneOrphanedLongDocEntries } from "./document-cleanup";
import { syncEndnoteStories } from "./endnote-sync";
import { updateAllCrossReferences } from "./cross-ref-engine";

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

describe("long-doc serialization byte-identity", () => {
  it("emits zero new keys for standard CTS documents without long-doc features", () => {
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

  it("stabilises the normalized CTS shape: idempotent normalize and fixed key order", () => {
    const normalized = normalizeDocumentData(ctsDoc);
    const reNormalized = normalizeDocumentData(normalized);
    expect(JSON.stringify(reNormalized)).toBe(JSON.stringify(normalized));
    const keys = Object.keys(normalized);
    expect(keys).toEqual([
      "id",
      "width",
      "height",
      "columns",
      "gap",
      "paragraphStyle",
      "textStyle",
      "pages",
      "pageStart",
      "spreadPages",
    ]);
    expect(JSON.stringify(normalized)).toBe(JSON.stringify({
      id: ctsDoc.id,
      width: 257,
      height: 370,
      columns: 6,
      gap: 3,
      paragraphStyle: ctsDoc.paragraphStyle,
      textStyle: ctsDoc.textStyle,
      pages: normalized.pages,
      pageStart: normalized.pageStart,
      spreadPages: normalized.spreadPages,
    }));
    const firstPage = normalized.pages?.[0];
    expect(firstPage).toBeDefined();
    const pageKeys = firstPage ? Object.keys(firstPage) : [];
    expect(pageKeys.some((k) =>
      [
        "footnotes", "endnotes", "footnoteOptions", "endnoteOptions",
        "tocStyles", "tocInstances", "indexTopics", "indexMarkers",
        "indexOptions", "textAnchors", "crossReferenceFormats", "crossReferences",
      ].includes(k),
    )).toBe(false);
  });

  it("round-trips empty long-doc registries back to omission", () => {
    const withEmpty: DocumentData = {
      ...ctsDoc,
      footnotes: [],
      endnotes: [],
      tocStyles: [],
      indexMarkers: [],
      textAnchors: [],
      crossReferences: [],
    };
    const normalized = normalizeDocumentData(withEmpty);
    for (const key of ["footnotes", "endnotes", "tocStyles", "indexMarkers", "textAnchors", "crossReferences"]) {
      expect(key in normalized).toBe(false);
    }
  });
});
