import { describe, expect, it } from "vitest";
import { INLINE_MARKER_SENTINEL } from "@/constants";
import type { TextInlineData } from "@/types";
import {
  deleteRangeFromRunMap,
  expandRangeOutsideAtomicTokens,
  inlineToPlain,
  insertTextIntoInline,
  insertAtomicTokenIntoContent,
  isAtomicTokenRun,
  isOffsetInsideAtomicToken,
  mergeAdjacentSameStyle,
  normalizeInlineContent,
  plainToInline,
  runMapFromContent,
  snapOffsetOutsideAtomicToken,
  spliceRunMapWithRemovedTokens,
} from "./run-map";
import { findTextMatchesInContent } from "./find-replace";
import {
  ColorRegistryEngineImpl,
  FontLoaderEngineImpl,
  PageEngine,
  TextFrameEngine,
  buildTextFramePrintPostData,
} from "@/engine";

describe("run-map atomic tokens & 0-width sentinels", () => {
  it("inserts an empty-display atomic token as a 0-width sentinel that survives typing", () => {
    const inserted = insertAtomicTokenIntoContent("To: !", 4, 0, "", {
      variable: "dataField",
      dataFieldName: "Phone",
    });

    expect(inserted).toEqual(["To: ", { content: INLINE_MARKER_SENTINEL, variable: "dataField", dataFieldName: "Phone" }, "!"]);

    const typed = insertTextIntoInline(inserted, 0, "X");
    expect(typed).toEqual(["XTo: ", { content: INLINE_MARKER_SENTINEL, variable: "dataField", dataFieldName: "Phone" }, "!"]);
    expect(runMapFromContent(typed).filter(isAtomicTokenRun)).toHaveLength(1);
  });

  it("prevents merging adjacent runs when either side is an atomic token", () => {
    const merged = mergeAdjacentSameStyle([
      { start: 0, end: 3, style: undefined },
      { start: 3, end: 4, style: undefined, footnoteId: "fn-1" },
      { start: 4, end: 7, style: undefined },
      { start: 7, end: 8, style: undefined, indexMarkerIds: ["idx-1"] },
      { start: 8, end: 11, style: undefined },
    ]);
    expect(merged).toHaveLength(5);
    expect(isAtomicTokenRun(merged[0])).toBe(false);
    expect(isAtomicTokenRun(merged[1])).toBe(true);
    expect(isAtomicTokenRun(merged[3])).toBe(true);
  });

  it("round-trips all atomic token fields losslessly with omit-when-* semantics", () => {
    const content: (string | TextInlineData)[] = [
      "Hello",
      { content: "1", footnoteId: "fn-1" },
      { content: "2", endnoteId: "en-1" },
      { content: "3쪽", crossReferenceId: "xr-1" },
      { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["im-1", "im-2"] },
      { content: INLINE_MARKER_SENTINEL, textAnchorId: "ta-1" },
      "World",
    ];
    const { text, runMap } = inlineToPlain(content);
    expect(text).toBe(`Hello123쪽${INLINE_MARKER_SENTINEL}${INLINE_MARKER_SENTINEL}World`);
    expect(runMap).toHaveLength(7);

    const rebuilt = plainToInline(text, runMap);
    expect(rebuilt).toEqual(content);
    // Ensure plain string items have no shell object
    expect(typeof rebuilt[0]).toBe("string");
    expect(typeof rebuilt[6]).toBe("string");
    // Ensure atomic token objects omit undefined optional keys
    const fnObj = rebuilt[1] as TextInlineData;
    expect(Object.keys(fnObj).sort()).toEqual(["content", "footnoteId"]);

    // normalizeInlineContent preserves atomic tokens without collapsing them to string
    expect(normalizeInlineContent(content)).toEqual(content);
    expect(runMapFromContent(content)).toEqual(runMap);
  });

  it("atomically deletes entire overlapping token in spliceRunMapWithRemovedTokens", () => {
    const content: (string | TextInlineData)[] = [
      "See ",
      { content: "(12쪽)", crossReferenceId: "xr-1" },
      " end",
    ];
    const runMap = runMapFromContent(content);
    // Delete [5, 7) which overlaps "(12쪽)" at [4, 9)
    const res = deleteRangeFromRunMap(runMap, 5, 7);
    expect(res.adjustedDelStart).toBe(4);
    expect(res.adjustedDelEnd).toBe(9);
    expect(res.removedTokens).toHaveLength(1);
    expect(res.removedTokens[0]?.crossReferenceId).toBe("xr-1");
    expect(res.runMap).toEqual([{ start: 0, end: 8, style: undefined }]);

    const spliced = spliceRunMapWithRemovedTokens(runMap, 6, 7, 2);
    expect(spliced.adjustedDelStart).toBe(4);
    expect(spliced.adjustedDelEnd).toBe(9);
    expect(spliced.removedTokens).toHaveLength(1);
    expect(spliced.runMap).toEqual([{ start: 0, end: 10, style: undefined }]);
  });

  it("treats INLINE_MARKER_SENTINEL as 0-width in TextFrameEngine and omits it from PrintPostDataChar", () => {
    const fl = FontLoaderEngineImpl.create();
    const cr = ColorRegistryEngineImpl.create();
    const buildEngine = (content: (string | TextInlineData)[]): TextFrameEngine => {
      const page = PageEngine.create(
        {
          id: "p1",
          pageNumber: 1,
          width: 120,
          height: 120,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.25 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "f1",
              position: "absolute",
              left: 0,
              top: 0,
              width: 50,
              height: 50,
              children: {
                type: "text-frame",
                id: "tf1",
                content,
              },
            },
          ],
        },
        fl,
        cr,
      );
      page.layout(page.data.children);
      return page.findEngineById("tf1") as TextFrameEngine;
    };

    const baseEngine = buildEngine(["HelloWorld"]);
    const markerEngine = buildEngine([
      "Hello",
      { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["im-1"] },
      { content: INLINE_MARKER_SENTINEL, textAnchorId: "ta-1" },
      "World",
    ]);

    const baseLine = baseEngine.columnContents[0]?.[0];
    const markerLine = markerEngine.columnContents[0]?.[0];
    expect(baseLine).toBeDefined();
    expect(markerLine).toBeDefined();
    expect(markerEngine.columnContents[0]?.length).toBe(baseEngine.columnContents[0]?.length);

    const printFontLoader = { getFontFamily: () => "sans-serif" };
    const basePosts = buildTextFramePrintPostData(baseEngine, cr, printFontLoader, { type: "text-frame", ...baseEngine.data }, 0, 0, 50, 50);
    const markerPosts = buildTextFramePrintPostData(markerEngine, cr, printFontLoader, { type: "text-frame", ...markerEngine.data }, 0, 0, 50, 50);
    const baseChars = (basePosts[0] as { chars: { char: string }[] }).chars;
    const markerChars = (markerPosts[0] as { chars: { char: string }[] }).chars;
    expect(markerChars.length).toBe(baseChars.length);
    expect(markerChars.map((c) => c.char).join("")).toBe("HelloWorld");
  });

  it("matches text across 0-width INLINE_MARKER_SENTINEL in findTextMatchesInContent", () => {
    const content: (string | TextInlineData)[] = [
      "Hello",
      { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["im-1"] },
      "World",
    ];
    const matches = findTextMatchesInContent(content, { query: "HelloWorld" });
    expect(matches).toEqual([{ start: 0, end: 11 }]);
  });
});

describe("atomic token snap / expand / block", () => {
  // "See " [0,4) · "(12쪽)" [4,9) · " end" [9,13)
  const content: (string | TextInlineData)[] = [
    "See ",
    { content: "(12쪽)", crossReferenceId: "xr-1" },
    " end",
  ];
  const runMap = runMapFromContent(content);

  it("snapOffsetOutsideAtomicToken snaps interior offsets to the boundary", () => {
    expect(snapOffsetOutsideAtomicToken(runMap, 0)).toBe(0);
    expect(snapOffsetOutsideAtomicToken(runMap, 4)).toBe(4);
    expect(snapOffsetOutsideAtomicToken(runMap, 5)).toBe(4);
    expect(snapOffsetOutsideAtomicToken(runMap, 6)).toBe(4);
    expect(snapOffsetOutsideAtomicToken(runMap, 7)).toBe(9);
    expect(snapOffsetOutsideAtomicToken(runMap, 8)).toBe(9);
    expect(snapOffsetOutsideAtomicToken(runMap, 9)).toBe(9);
    expect(snapOffsetOutsideAtomicToken(runMap, 10)).toBe(10);
    expect(snapOffsetOutsideAtomicToken(runMap, 6, "left")).toBe(4);
    expect(snapOffsetOutsideAtomicToken(runMap, 6, "right")).toBe(9);
    expect(snapOffsetOutsideAtomicToken(runMap, 6, "nearest")).toBe(4);
  });

  it("isOffsetInsideAtomicToken detects only interior offsets", () => {
    expect(isOffsetInsideAtomicToken(runMap, 4)).toBe(false);
    expect(isOffsetInsideAtomicToken(runMap, 5)).toBe(true);
    expect(isOffsetInsideAtomicToken(runMap, 8)).toBe(true);
    expect(isOffsetInsideAtomicToken(runMap, 9)).toBe(false);
    expect(isOffsetInsideAtomicToken(runMap, 12)).toBe(false);
  });

  it("expandRangeOutsideAtomicTokens expands partial selections to the whole token", () => {
    expect(expandRangeOutsideAtomicTokens(runMap, 0, 4)).toEqual({ start: 0, end: 4 });
    expect(expandRangeOutsideAtomicTokens(runMap, 5, 9)).toEqual({ start: 4, end: 9 });
    expect(expandRangeOutsideAtomicTokens(runMap, 0, 6)).toEqual({ start: 0, end: 9 });
    expect(expandRangeOutsideAtomicTokens(runMap, 5, 7)).toEqual({ start: 4, end: 9 });
    expect(expandRangeOutsideAtomicTokens(runMap, 9, 12)).toEqual({ start: 9, end: 12 });
  });

  it("insertTextIntoInline no-ops on interior atomic token insertion and inserts at the boundary", () => {
    expect(insertTextIntoInline(content, 6, "X")).toEqual(content);
    expect(insertTextIntoInline(content, 4, "X")).toEqual([
      "See X",
      { content: "(12쪽)", crossReferenceId: "xr-1" },
      " end",
    ]);
  });
});
