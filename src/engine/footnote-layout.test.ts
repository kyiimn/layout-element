import { describe, expect, it } from "vitest";
import { INLINE_MARKER_SENTINEL } from "@/constants";
import { DEFAULT_FOOTNOTE_OPTIONS, type DocumentData, type TextFrameData } from "@/types";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { DocumentEngine } from "./document-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { PageEngine } from "./page-engine";
import { buildTextFramePrintPostData } from "./paragraph-print";
import { TextFrameEngine } from "./text-frame-engine";
import type { FrameEngine } from "./frame-engine";
import {
  measureFootnoteWithEngine,
  solveColumnWithFootnotes,
  solveSpanningFootnotes,
  type BodyLineMetrics,
  type MeasuredFootnote,
} from "./footnote-layout";

const makeMeasured = (id: string, lineHeightsMm: number[]): MeasuredFootnote => ({
  footnoteId: id,
  lines: lineHeightsMm.map((h) => ({ parts: [{ content: [id], left: 0, width: 40 }], lineHeight: h })),
  lineHeightsMm,
  totalHeightMm: lineHeightsMm.reduce((a, b) => a + b, 0),
});

describe("footnote-layout", () => {
  it("shrinks effectiveBodyBottom and pushes overflowing body lines", () => {
    const bodyLines: BodyLineMetrics[] = [
      { lineIndex: 0, bottomMm: 10, footnoteIds: ["fn-1"] },
      { lineIndex: 1, bottomMm: 20, footnoteIds: [] },
      { lineIndex: 2, bottomMm: 30, footnoteIds: [] },
      { lineIndex: 3, bottomMm: 40, footnoteIds: [] },
    ];
    // H = 40, rule(0.25 + 1 = 1.25) + gapBefore(2) + fn1(10) = 13.25 -> effectiveBottom = 26.75 -> 2 lines fit
    const res = solveColumnWithFootnotes({
      columnHeightMm: 40,
      bodyLines,
      options: { ...DEFAULT_FOOTNOTE_OPTIONS, allowSplitFootnotes: false, placeEndOfStoryAtBottom: true },
      measureFootnote: (id) => makeMeasured(id, [5, 5]),
    });
    expect(res.bodyLineCount).toBe(2);
    expect(res.occupiedHeightMm).toBeCloseTo(13.25, 5);
    expect(res.blocks).toHaveLength(1);
    expect(res.blocks[0]?.yMm).toBeCloseTo(30, 5);
  });

  it("prevents boundary oscillation by moving the last line and its footnote together", () => {
    // H = 30. Line 0 (bottom 10), Line 1 (bottom 20, has fn-1).
    // fn-1 height = 10 -> total Fn = 1.25 + 2 + 10 = 13.25 -> effectiveBottom = 16.75 < 20!
    // Line 1 doesn't fit with fn-1, and without Line 1 fn-1 disappears -> Line 1 would fit again (oscillation).
    const bodyLines: BodyLineMetrics[] = [
      { lineIndex: 0, bottomMm: 10, footnoteIds: [] },
      { lineIndex: 1, bottomMm: 20, footnoteIds: ["fn-1"] },
    ];
    const res = solveColumnWithFootnotes({
      columnHeightMm: 30,
      bodyLines,
      options: { ...DEFAULT_FOOTNOTE_OPTIONS, allowSplitFootnotes: false, placeEndOfStoryAtBottom: true },
      measureFootnote: (id) => makeMeasured(id, [10]),
    });
    expect(res.bodyLineCount).toBe(1);
    expect(res.blocks).toHaveLength(0);
    expect(res.occupiedHeightMm).toBe(0);
    expect(res.bodyMaxBottomMm).toBe(10);
  });

  it("splits footnotes across columns when allowSplitFootnotes is true and uses continuationRuleAbove", () => {
    // H = 30, Line 0 bottom = 10, has fn-1 (3 lines x 6mm = 18mm).
    // rule(1.25) + gapBefore(2) = 3.25. Available for fn-1 = 30 - 10 - 3.25 = 16.75mm -> 2 lines (12mm) fit!
    const bodyLines: BodyLineMetrics[] = [
      { lineIndex: 0, bottomMm: 10, footnoteIds: ["fn-1"] },
    ];
    const res = solveColumnWithFootnotes({
      columnHeightMm: 30,
      bodyLines,
      options: { ...DEFAULT_FOOTNOTE_OPTIONS, allowSplitFootnotes: true },
      measureFootnote: (id, fromIdx = 0) => {
        const full = [6, 6, 6];
        return makeMeasured(id, full.slice(fromIdx));
      },
    });
    expect(res.bodyLineCount).toBe(1);
    expect(res.blocks[0]?.lines).toHaveLength(2);
    expect(res.carryOverOut).toEqual({
      footnoteId: "fn-1",
      fromLineIdx: 2,
      rule: DEFAULT_FOOTNOTE_OPTIONS.continuationRuleAbove,
    });

    // Next column consumes carryOverOut with continuationRuleAbove
    const col2 = solveColumnWithFootnotes({
      columnHeightMm: 30,
      bodyLines: [{ lineIndex: 0, bottomMm: 10, footnoteIds: [] }],
      carryOverNote: res.carryOverOut,
      options: DEFAULT_FOOTNOTE_OPTIONS,
      measureFootnote: (id, fromIdx = 0) => makeMeasured(id, [6, 6, 6].slice(fromIdx)),
    });
    expect(col2.blocks).toHaveLength(1);
    expect(col2.blocks[0]?.isContinuation).toBe(true);
    expect(col2.blocks[0]?.lines).toHaveLength(1);
    expect(col2.rule).toEqual(DEFAULT_FOOTNOTE_OPTIONS.continuationRuleAbove);
  });

  it("avoids overlapping bounding-box image inside footnote area", () => {
    const fl = FontLoaderEngineImpl.create();
    const cr = ColorRegistryEngineImpl.create();
    const page = PageEngine.create(
      {
        id: "p-ov",
        pageNumber: 1,
        width: 60,
        height: 60,
        columns: 1,
        gap: 0,
        paragraphStyle: {},
        textStyle: {},
        children: [
          {
            type: "frame",
            id: "img-box",
            position: "absolute",
            left: 0,
            top: 0,
            width: 25,
            height: 20,
          },
        ],
      },
      fl,
      cr,
    );
    page.layout(page.data.children);
    const imgFrame = page.findEngineById("img-box") as FrameEngine;

    const noOverlap = measureFootnoteWithEngine({
      note: { id: "fn-ov", content: "각주 본문 텍스트가 이미지 영역을 회피하여 배치됩니다" },
      noteNumberText: "1",
      options: DEFAULT_FOOTNOTE_OPTIONS,
      widthMm: 50,
      maxHeightMm: 20,
      inheritTextStyle: { fontFamily: "sans-serif", fontSize: 3.5 },
      inheritParagraphStyle: { lineGap: 1.25 },
      resources: { fontLoader: fl, colorRegistry: cr, ppm: 96 / 25.4 },
      absLeftMm: 0,
      absTopMm: 0,
    });

    const withOverlap = measureFootnoteWithEngine({
      note: { id: "fn-ov", content: "각주 본문 텍스트가 이미지 영역을 회피하여 배치됩니다" },
      noteNumberText: "1",
      options: DEFAULT_FOOTNOTE_OPTIONS,
      widthMm: 50,
      maxHeightMm: 20,
      inheritTextStyle: { fontFamily: "sans-serif", fontSize: 3.5 },
      inheritParagraphStyle: { lineGap: 1.25 },
      resources: { fontLoader: fl, colorRegistry: cr, ppm: 96 / 25.4 },
      overlayEngines: [imgFrame],
      absLeftMm: 0,
      absTopMm: 0,
    });

    expect(withOverlap.lines[0]?.parts[0]?.left).toBeGreaterThanOrEqual(25);
    expect(withOverlap.lines.length).toBeGreaterThanOrEqual(noOverlap.lines.length);
  });

  it("converges shared bottom band across multiple columns when spanFootnotesAcrossColumns is true", () => {
    const col1: BodyLineMetrics[] = [
      { lineIndex: 0, bottomMm: 10, footnoteIds: ["fn-1"] },
      { lineIndex: 1, bottomMm: 35, footnoteIds: [] },
    ];
    const col2: BodyLineMetrics[] = [
      { lineIndex: 0, bottomMm: 10, footnoteIds: ["fn-2"] },
      { lineIndex: 1, bottomMm: 25, footnoteIds: [] },
    ];
    // H = 40. fn-1(5) + fn-2(5) + gapBetween(1) + rule(1.25) + gapBefore(2) = 14.25
    // effectiveBottom = 25.75 -> col1 loses line 1 (bottom 35), col2 keeps both (bottom 25 <= 25.75)!
    const spanned = solveSpanningFootnotes({
      columnHeightMm: 40,
      columnsBodyLines: [col1, col2],
      options: { ...DEFAULT_FOOTNOTE_OPTIONS, spanFootnotesAcrossColumns: true },
      measureFootnote: (id) => makeMeasured(id, [5]),
    });
    expect(spanned.bodyLineCounts).toEqual([1, 2]);
    expect(spanned.footnoteResult.blocks.map((b) => b.footnoteId)).toEqual(["fn-1", "fn-2"]);
  });

  it("renders footnotes end-to-end through DocumentEngine, TextFrameEngine, and buildTextFramePrintPostData", () => {
    const fl = FontLoaderEngineImpl.create();
    const cr = ColorRegistryEngineImpl.create();
    const ppm = 96 / 25.4;

    const doc: DocumentData = {
      id: "doc-fn-e2e",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.4 },
      textStyle: { fontSize: 4 },
      footnoteOptions: {
        ...DEFAULT_FOOTNOTE_OPTIONS,
        ruleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.ruleAbove, enabled: true, widthMm: 25 },
      },
      footnotes: [
        {
          id: "fn-1",
          content: ["각주 설명 텍스트"],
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
          paragraphStyle: { lineGap: 1.4 },
          textStyle: { fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "f1",
              position: "absolute",
              left: 10,
              top: 10,
              width: 80,
              height: 60,
              children: {
                type: "text-frame",
                id: "tf1",
                content: [
                  "본문 문장",
                  { content: INLINE_MARKER_SENTINEL, footnoteId: "fn-1" },
                  " 계속",
                ],
              },
            },
          ],
        },
      ],
    };

    const docEngine = DocumentEngine.create(doc, fl, cr, ppm);
    const pageEngines = (doc.pages ?? []).map((p) => {
      const pe = PageEngine.create(p, fl, cr);
      pe.layout(p.children);
      return pe;
    });
    docEngine.adoptPageEngines(pageEngines);
    docEngine.layout();
    const frameEngine = docEngine.pageEngines[0]?.childFrameEngines[0];
    const tfEngine = frameEngine?.contentElement;
    expect(tfEngine).toBeInstanceOf(TextFrameEngine);
    if (!(tfEngine instanceof TextFrameEngine)) return;

    expect(tfEngine.footnoteAreaResults.length).toBe(1);
    expect(tfEngine.footnoteAreaResults[0]?.blocks.map((b) => b.footnoteId)).toEqual(["fn-1"]);
    expect(tfEngine.footnoteAreaResults[0]?.rule).toBeDefined();

    const tfData = frameEngine!.data.children as TextFrameData;
    const printItems = buildTextFramePrintPostData(
      tfEngine,
      { get: () => ({ c: 0, m: 0, y: 0, k: 100 }) },
      { getFontFamily: () => "sans-serif" },
      tfData,
      10,
      10,
      100,
      100,
    );
    const textItem = printItems.find((item) => "chars" in item);
    expect(textItem).toBeDefined();
    if (textItem && "chars" in textItem) {
      expect(textItem.footnoteRules?.length).toBe(1);
      const renderedChars = (textItem.chars ?? []).map((c) => c.char).join("");
      expect(renderedChars).toContain("각주 설명 텍스트");
    }
  });

  it("emits per-column push limits when the spanning trim oscillates", () => {
    const bodyLines0: BodyLineMetrics[] = [
      { lineIndex: 0, bottomMm: 10, footnoteIds: [] },
      { lineIndex: 1, bottomMm: 25, footnoteIds: ["fn-1"] },
    ];
    const bodyLines1: BodyLineMetrics[] = [
      { lineIndex: 0, bottomMm: 10, footnoteIds: [] },
      { lineIndex: 1, bottomMm: 25, footnoteIds: ["fn-2"] },
    ];
    const res = solveSpanningFootnotes({
      columnHeightMm: 30,
      columnsBodyLines: [bodyLines0, bodyLines1],
      options: { ...DEFAULT_FOOTNOTE_OPTIONS, allowSplitFootnotes: false },
      measureFootnote: (id) => makeMeasured(id, [2]),
    });
    expect(res.pushedBodyLimitsMm).toEqual([10, 10]);
    expect(res.footnoteResult.blocks).toHaveLength(0);
    expect(res.footnoteResult.bodyMaxBottomMm).toBe(10);
  });
});
