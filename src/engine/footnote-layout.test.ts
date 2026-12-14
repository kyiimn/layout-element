import { describe, expect, it } from "vitest";
import { INLINE_MARKER_SENTINEL, NORMAL_TAB_CHAR } from "@/constants";
import { DEFAULT_ENDNOTE_OPTIONS, DEFAULT_FOOTNOTE_OPTIONS, type DocumentData, type TextFrameData, type TextInlineData } from "@/types";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { DocumentEngine } from "./document-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { PageEngine } from "./page-engine";
import { buildTextFramePrintPostData } from "./paragraph-print";
import { buildTextFrameDrawList } from "./paragraph-canvas";
import { TextFrameEngine } from "./text-frame-engine";
import type { FrameEngine } from "./frame-engine";
import {
  buildFootnoteGlyphAreas,
  enumerateFootnoteGlyphs,
  enumerateFootnoteEmptyLines,
  enumerateFootnoteNoteLines,
  footnoteDisplayOffsetToNoteOffset,
  footnoteNoteOffsetToDisplayOffset,
  footnotePrefixLength,
  getFootnoteBlockHitFromPoint,
  getFootnoteCaretRect,
  measureFootnoteWithEngine,
  solveColumnWithFootnotes,
  solveSpanningFootnotes,
  solveStreamWithFootnotes,
  type BodyLineMetrics,
  type MeasuredFootnote,
} from "./footnote-layout";

const makeMeasured = (id: string, lineHeightsMm: number[]): MeasuredFootnote => ({
  footnoteId: id,
  lines: lineHeightsMm.map((h) => ({ parts: [{ content: [id], left: 0, width: 40 }], lineHeight: h })),
  lineHeightsMm,
  hangIndentMm: 0,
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

  it("excludes overflowing body text from canvas drawList and print when a footnote band is present", () => {
    const fl = FontLoaderEngineImpl.create();
    const cr = ColorRegistryEngineImpl.create();
    const ppm = 96 / 25.4;

    // 각주 밴드가 본문 하단을 점유한 상태에서 본문이 오버플로 — 첫 오버플로 라인이
    // 화면(canvas drawList)·인쇄(printPostData)에 누락되어야 한다(렌더가 각주 인식
    // 본문 높이 한계를 배치와 같은 단일 소스로 소비).
    const doc: DocumentData = {
      id: "doc-fn-overflow",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.4 },
      textStyle: { fontSize: 4 },
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, spanFootnotesAcrossColumns: false },
      footnotes: [{ id: "fn-1", content: ["각주 설명 텍스트"] }],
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
              height: 40,
              children: {
                type: "text-frame",
                id: "tf1",
                content: [
                  "본문",
                  { content: INLINE_MARKER_SENTINEL, footnoteId: "fn-1" },
                  "본문".repeat(200),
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

    // 재현 전제: 각주 밴드가 존재하고 본문이 오버플로한다.
    expect(tfEngine.footnoteAreaResults.length).toBeGreaterThan(0);
    expect(tfEngine.overflow).toBeGreaterThan(0);

    // 본문 글자("본"/"문")만 센다 — drawList는 각주 글리프도 포함하지만 그것은
    // "각주 설명 텍스트"라 "본"/"문" 필터로 제외되고, 공백·센티널은 그려지지 않는다.
    // visibleChars는 가시(오버플로 제외) 파트 content 길이 — 센티널 1자를 포함한다.
    const visibleBody = tfEngine.visibleChars - 1;
    const countBodyChars = (chars: ReadonlyArray<{ char: string }>): number =>
      chars.reduce((n, c) => n + (c.char === "본" || c.char === "문" ? 1 : 0), 0);

    const drawList = buildTextFrameDrawList(tfEngine);
    expect(countBodyChars(drawList.chars)).toBe(visibleBody);

    const tfData = frameEngine!.data.children as TextFrameData;
    const printItems = buildTextFramePrintPostData(
      tfEngine,
      { get: () => ({ c: 0, m: 0, y: 0, k: 100 }) },
      { getFontFamily: () => "sans-serif" },
      tfData,
      10,
      10,
      80,
      40,
    );
    const textItem = printItems.find((item) => "chars" in item);
    const printedChars = textItem && "chars" in textItem ? textItem.chars ?? [] : [];
    expect(countBodyChars(printedChars)).toBe(visibleBody);

    // selection rect도 가시 영역(각주 밴드 위)까지만 뻗어야 한다 — 오버플로 라인이
    // selection mask에 포함되면 각주 영역을 침범한다(사용자 보고 — selection mask
    // 침범). 오버플로 라인은 visibleChars·drawList·print와 동일 경계로 제외된다.
    const selRects = tfEngine.getSelectionRects(0, tfEngine.totalChars);
    const bandTopAbs = tfEngine.data.parentAbsRect.absTop
      + (tfEngine.footnoteAreaResults[0]?.bodyMaxBottomMm ?? 0);
    const maxSelBottom = selRects.length > 0 ? Math.max(...selRects.map((r) => r.bottom)) : 0;
    expect(maxSelBottom).toBeLessThanOrEqual(bandTopAbs + 1e-6);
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

  it("prioritizes earlier footnote in reading order when col 0 exceeds combined band but fits alone", () => {
    // columnHeight = 110. fn-1(6.75) + fn-2(2) + gapBetween(1) + rule(1.25) + gapBefore(2) = 13 -> effectiveBottom = 97
    // fn-1 alone: 6.75 + 1.25 + 2 = 10 -> effectiveBottom = 100
    // col 0 has fn-1 at bottom 98 (> 97, <= 100); col 1 has fn-2 at bottom 90 (<= 97)
    // Reading order must keep fn-1 (earlier) and push fn-2 (later), NOT drop fn-1 to keep fn-2.
    const bodyLines0: BodyLineMetrics[] = [
      { lineIndex: 0, bottomMm: 10, footnoteIds: [] },
      { lineIndex: 1, bottomMm: 98, footnoteIds: ["fn-1"] },
    ];
    const bodyLines1: BodyLineMetrics[] = [
      { lineIndex: 0, bottomMm: 10, footnoteIds: [] },
      { lineIndex: 1, bottomMm: 90, footnoteIds: ["fn-2"] },
    ];
    const res = solveSpanningFootnotes({
      columnHeightMm: 110,
      columnsBodyLines: [bodyLines0, bodyLines1],
      options: { ...DEFAULT_FOOTNOTE_OPTIONS, allowSplitFootnotes: false },
      measureFootnote: (id) => makeMeasured(id, id === "fn-1" ? [6.75] : [2]),
    });
    expect(res.footnoteResult.blocks.map((b) => b.footnoteId)).toEqual(["fn-1"]);
    expect(res.bodyLineCounts).toEqual([2, 1]);
    expect(res.footnoteResult.bodyMaxBottomMm).toBe(100);
    expect(res.pushedBodyLimitsMm).toEqual([100, 10]);
  });

  it("prioritizes earlier footnote when both columns exceed combined band but earlier fits alone", () => {
    // columnHeight = 30. fn-1(2) + fn-2(2) + gapBetween(1) + rule(1.25) + gapBefore(2) = 8.25 -> effectiveBottom = 21.75
    // fn-1 alone: 2 + 1.25 + 2 = 5.25 -> effectiveBottom = 24.75
    // Both col 0 (fn-1) and col 1 (fn-2) are at bottom 24 (> 21.75, <= 24.75).
    const bodyLines0: BodyLineMetrics[] = [
      { lineIndex: 0, bottomMm: 10, footnoteIds: [] },
      { lineIndex: 1, bottomMm: 24, footnoteIds: ["fn-1"] },
    ];
    const bodyLines1: BodyLineMetrics[] = [
      { lineIndex: 0, bottomMm: 10, footnoteIds: [] },
      { lineIndex: 1, bottomMm: 24, footnoteIds: ["fn-2"] },
    ];
    const res = solveSpanningFootnotes({
      columnHeightMm: 30,
      columnsBodyLines: [bodyLines0, bodyLines1],
      options: { ...DEFAULT_FOOTNOTE_OPTIONS, allowSplitFootnotes: false },
      measureFootnote: (id) => makeMeasured(id, [2]),
    });
    expect(res.footnoteResult.blocks.map((b) => b.footnoteId)).toEqual(["fn-1"]);
    expect(res.bodyLineCounts).toEqual([2, 1]);
    expect(res.footnoteResult.bodyMaxBottomMm).toBe(24.75);
    expect(res.pushedBodyLimitsMm).toEqual([24.75, 10]);
  });

  it("aligns footnote overlap y-axis with actual stacked block yMm in DocumentEngine", () => {
    const fl = FontLoaderEngineImpl.create();
    const cr = ColorRegistryEngineImpl.create();
    const ppm = 96 / 25.4;
    // Text frame at top=20, height=60 (abs y = 20..80).
    // Image obstacle at top=67, height=6 (abs y = 67..73, local y = 47..53), left=0, width=25.
    // Two stacked footnotes: fn-2 sits at the bottom (~75..80, below image), fn-1 sits above (~69..74, overlapping image).
    // Both must be measured at their actual placed yMm so fn-1 avoids x < 25 while fn-2 starts near x = 0.
    const docData: DocumentData = {
      id: "doc-fn-overlap-y",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: "sans-serif", fontSize: 3.5 },
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.25 },
          textStyle: { fontFamily: "sans-serif", fontSize: 3.5 },
          children: [
            {
              type: "frame",
              id: "tf-wrap",
              position: "absolute",
              zIndex: 1,
              left: 0,
              top: 20,
              width: 80,
              height: 60,
              children: {
                type: "text-frame",
                id: "tf-body",
                content: [
                  "First",
                  { content: INLINE_MARKER_SENTINEL, footnoteId: "fn-1" },
                  " and Second",
                  { content: INLINE_MARKER_SENTINEL, footnoteId: "fn-2" },
                ],
                column: 1,
                gap: 0,
              },
            },
            {
              type: "frame",
              id: "img-overlap",
              position: "absolute",
              zIndex: 10,
              left: 0,
              top: 67,
              width: 25,
              height: 6,
              children: {
                type: "image",
                id: "img-overlap-child",
                dpi: 72,
                url: "",
                textWrapMode: "bounding-box",
              },
            },
          ],
        },
      ],
      footnotes: [
        { id: "fn-1", content: "upper footnote text" },
        { id: "fn-2", content: "lower footnote text" },
      ],
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
    };
    const doc = DocumentEngine.create(docData, fl, cr, ppm);
    const pageEngines = (docData.pages ?? []).map((p) => {
      const pe = PageEngine.create(p, fl, cr);
      pe.layout(p.children);
      return pe;
    });
    doc.adoptPageEngines(pageEngines);
    doc.layout();
    const tf = pageEngines[0]?.collectVisibleTextFrameEngines()[0];
    expect(tf).toBeDefined();
    if (!tf) return;
    const areas = buildFootnoteGlyphAreas(tf);
    expect(areas).toHaveLength(1);
    const area0 = areas[0];
    if (!area0) return;
    const fn1Block = area0.blocks.find((b) => b.footnoteId === "fn-1");
    const fn2Block = area0.blocks.find((b) => b.footnoteId === "fn-2");
    expect(fn1Block).toBeDefined();
    expect(fn2Block).toBeDefined();
    if (!fn1Block || !fn2Block) return;
    // fn-1 is in the obstacle's Y band (local 47..53 -> abs 67..73), so its glyphs must be pushed right of width=25.
    const fn1MinX = Math.min(...fn1Block.glyphs.map((g) => g.xMm));
    expect(fn1MinX).toBeGreaterThanOrEqual(25);
    // fn-2 is below the obstacle (abs > 73), so its glyphs start at the left margin (x < 5).
    const fn2MinX = Math.min(...fn2Block.glyphs.map((g) => g.xMm));
    expect(fn2MinX).toBeLessThan(5);
  });

  it("caps footnote area height to maxAreaPercent and carries overflow to next frame/column", () => {
    // columnHeightMm = 100, body text only occupies 10mm, but maxAreaPercent = 20 -> max band = 20mm.
    // rule(1.25) + gapBefore(2) = 3.25 -> max notes height = 16.75mm.
    // A 6-line footnote (4mm each = 24mm) must split at 4 lines (16mm -> 19.25mm <= 20mm) and carry over lines 4..5.
    const bodyLines: BodyLineMetrics[] = [
      { lineIndex: 0, bottomMm: 10, footnoteIds: ["fn-big"] },
    ];
    const splitRes = solveColumnWithFootnotes({
      columnHeightMm: 100,
      bodyLines,
      options: { ...DEFAULT_FOOTNOTE_OPTIONS, allowSplitFootnotes: true, maxAreaPercent: 20 },
      measureFootnote: (id) => makeMeasured(id, [4, 4, 4, 4, 4, 4]),
    });
    expect(splitRes.occupiedHeightMm).toBeLessThanOrEqual(20 + 1e-6);
    expect(splitRes.blocks).toHaveLength(1);
    expect(splitRes.blocks[0]?.lines).toHaveLength(4);
    expect(splitRes.carryOverOut).toEqual({
      footnoteId: "fn-big",
      fromLineIdx: 4,
      rule: DEFAULT_FOOTNOTE_OPTIONS.continuationRuleAbove,
    });

    // With allowSplitFootnotes = false and two footnotes (10mm each), fn-1 fits (<= 20mm) while fn-2 is pushed out.
    const twoNotes: BodyLineMetrics[] = [
      { lineIndex: 0, bottomMm: 10, footnoteIds: ["fn-1"] },
      { lineIndex: 1, bottomMm: 18, footnoteIds: ["fn-2"] },
    ];
    const noSplitRes = solveColumnWithFootnotes({
      columnHeightMm: 100,
      bodyLines: twoNotes,
      options: { ...DEFAULT_FOOTNOTE_OPTIONS, allowSplitFootnotes: false, maxAreaPercent: 20 },
      measureFootnote: (id) => makeMeasured(id, [10]),
    });
    expect(noSplitRes.occupiedHeightMm).toBeLessThanOrEqual(20 + 1e-6);
    expect(noSplitRes.blocks.map((b) => b.footnoteId)).toEqual(["fn-1"]);
    expect(noSplitRes.bodyLineCount).toBe(1);

    // Spanning mode also enforces maxAreaPercent.
    const spanRes = solveSpanningFootnotes({
      columnHeightMm: 100,
      columnsBodyLines: [
        [{ lineIndex: 0, bottomMm: 10, footnoteIds: ["fn-big"] }],
        [{ lineIndex: 0, bottomMm: 10, footnoteIds: [] }],
      ],
      options: { ...DEFAULT_FOOTNOTE_OPTIONS, allowSplitFootnotes: true, maxAreaPercent: 20 },
      measureFootnote: (id) => makeMeasured(id, [4, 4, 4, 4, 4, 4]),
    });
    expect(spanRes.sharedBandHeightMm).toBeLessThanOrEqual(20 + 1e-6);
    expect(spanRes.footnoteResult.blocks[0]?.lines).toHaveLength(4);
    expect(spanRes.footnoteResult.carryOverOut?.fromLineIdx).toBe(4);
  });

  it("keeps all body text and both footnotes in a 3-column frame without oscillating", () => {
    const fl = FontLoaderEngineImpl.create();
    const cr = ColorRegistryEngineImpl.create();
    const ppm = 96 / 25.4;
    const docData: DocumentData = {
      id: "doc-3col-span-repro",
      width: 391,
      height: 545,
      columns: [57.67, 57.67, 57.67, 57.67, 57.67, 57.67],
      gap: 5,
      paragraphStyle: { lineGap: 1.25, lineGapMode: "ratio", textAlign: "justify" },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 391,
          height: 545,
          columns: [57.67, 57.67, 57.67, 57.67, 57.67, 57.67],
          gap: 5,
          paragraphStyle: { lineGap: 1.25, lineGapMode: "ratio", textAlign: "justify" },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "f-main",
              position: "absolute",
              zIndex: 1,
              left: 10,
              top: 60,
              width: 183,
              height: 115,
              children: {
                type: "text-frame",
                id: "tf-main",
                column: 3,
                gap: 5,
                content: [
                  "중국 내 한정선 모방 상표 출원은 한정선 첫 매장이 서울 성수동에 문을 연 2023년 10월부터 시작돼 올해 8월까지 이어졌다. 출원 분야는 떡·과자 등 식품, 광고·판매대행, 카페·음식점업 등인데, 모두 한정선의 핵심 사업과 직결된다. 차별성이 돋보여 성공 가능성이 엿보이거나 국내에서의 성공을 바탕으로 해외 진출이 예상되는 브랜드를 노린 전형적인 상표 무단선점으로 의심되는 이유다.",
                  { content: INLINE_MARKER_SENTINEL, footnoteId: "fn-1" },
                  "\n\n현재 중국 상하이에서는 한정선의 상호와 내부 인테리어, 진열 방식, 제품 포장까지 그대로 베낀 짝퉁 매장이 버젓이 영업하고 있다. 기와지붕 아래 설치한 원목 재질의 장식장에 여러 개의 도자기를 진열해 전통의 멋을 살린 인테리어나 고급 한지로 만든 복주머니와 보자기를 이용한 제품 포장, 딸기나 키위 등 생과일을 찹쌀떡에 넣은 메뉴지 그야말로 판박이다.",
                  { content: INLINE_MARKER_SENTINEL, footnoteId: "fn-2" },
                  "\n상하이에 처음 문을 연 매장은 매장을 열기 전 가림막 인증샷을 찍어서 올리면 찹쌀떡을 증정하는 이벤트를 진행했다. 당시 매장 앞에 놓인 가림막에는 한정선과 같은 로고가 찍혀 있었다.",
                ],
              },
            },
          ],
        },
      ],
      footnotes: [
        { id: "fn-1", content: "asdasd\nline2\nline3\n\nline5\nline6\nline7" },
        { id: "fn-2", content: "22line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\nline9\n" },
      ],
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS },
    };
    const doc = DocumentEngine.create(docData, fl, cr, ppm);
    const pageEngines = (docData.pages ?? []).map((p) => {
      const pe = PageEngine.create(p, fl, cr);
      pe.layout(p.children);
      return pe;
    });
    doc.adoptPageEngines(pageEngines);
    doc.layout();
    const tf = pageEngines[0]?.collectVisibleTextFrameEngines()[0];
    expect(tf).toBeDefined();
    if (!tf) return;
    const areas = buildFootnoteGlyphAreas(tf);
    expect(areas).toHaveLength(1);
    expect(areas[0]?.blocks.map((b) => b.footnoteId)).toEqual(["fn-1", "fn-2"]);
    // All 3 columns must have uniform effective body height (none chopped to ~10mm by oscillation).
    expect(tf.columnContents[0]?.length).toBeGreaterThanOrEqual(4);
    expect(tf.columnContents[1]?.length).toBeGreaterThanOrEqual(4);
    expect(tf.columnContents[2]?.length).toBeGreaterThanOrEqual(4);
  });
});

describe("footnote glyph sourceOffset & caret mapping", () => {
  const buildSingleFootnoteEngine = (
    content: string = "각주 설명 텍스트",
    frameId: string = "f1",
    frameWidthMm: number = 80,
    footnoteOptionOverrides: Partial<typeof DEFAULT_FOOTNOTE_OPTIONS> = {},
  ): TextFrameEngine => {
    const fl = FontLoaderEngineImpl.create();
    const cr = ColorRegistryEngineImpl.create();
    const ppm = 96 / 25.4;
    const doc: DocumentData = {
      id: "doc-fn-glyph",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.4 },
      textStyle: { fontSize: 4 },
      footnotes: [
        { id: "fn-1", content: [content] },
      ],
      ...(Object.keys(footnoteOptionOverrides).length > 0 && {
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, spanFootnotesAcrossColumns: false, ...footnoteOptionOverrides },
      }),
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
              id: frameId,
              position: "absolute",
              left: 10,
              top: 10,
              width: frameWidthMm,
              height: 60,
              children: {
                type: "text-frame",
                id: "tf1",
                content: [
                  "본문",
                  { content: INLINE_MARKER_SENTINEL, footnoteId: "fn-1" },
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
    if (!(tfEngine instanceof TextFrameEngine)) throw new Error("text frame engine missing");
    return tfEngine;
  };

  const buildTwoFootnoteEngine = (firstContent: string, secondContent: string): TextFrameEngine => {
    const fl = FontLoaderEngineImpl.create();
    const cr = ColorRegistryEngineImpl.create();
    const ppm = 96 / 25.4;
    const doc: DocumentData = {
      id: "doc-fn-glyph-pair",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.4 },
      textStyle: { fontSize: 4 },
      footnotes: [
        { id: "fn-1", content: [firstContent] },
        { id: "fn-2", content: [secondContent] },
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
                  "본문",
                  { content: INLINE_MARKER_SENTINEL, footnoteId: "fn-1" },
                  "텍스트",
                  { content: INLINE_MARKER_SENTINEL, footnoteId: "fn-2" },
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
    if (!(tfEngine instanceof TextFrameEngine)) throw new Error("text frame engine missing");
    return tfEngine;
  };

  it("assigns monotonically increasing display-content offsets to glyphs", () => {
    const engine = buildSingleFootnoteEngine();
    const glyphs = enumerateFootnoteGlyphs(engine, "fn-1");
    // 표시 컨텐츠: "1" + NORMAL_TAB_CHAR(구분자 슬롯) + "각주 설명 텍스트"(9자)
    expect(glyphs[0]).toMatchObject({ char: "1", sourceOffset: 0 });
    expect(glyphs).toHaveLength(10);
    for (let i = 1; i < glyphs.length; i++) {
      expect(glyphs[i]?.sourceOffset).toBeGreaterThan(glyphs[i - 1]!.sourceOffset);
    }
    // 본문 첫 글자 '각'은 번호(1) + 구분자(NORMAL_TAB_CHAR) 슬롯 뒤의 절대 오프셋 2
    const bodyStart = glyphs.find((g) => g.char === "각");
    expect(bodyStart?.sourceOffset).toBe(footnotePrefixLength("1", NORMAL_TAB_CHAR));
  });

  it("left-aligns the note body after the number+gap (NORMAL_TAB_CHAR, not right-indent tab)", () => {
    const engine = buildSingleFootnoteEngine();
    const glyphs = enumerateFootnoteGlyphs(engine, "fn-1");
    const number = glyphs.find((g) => g.char === "1");
    const bodyStart = glyphs.find((g) => g.char === "각");
    expect(number).toBeDefined();
    expect(bodyStart).toBeDefined();
    // 번호와 고정폭 구분 간격 뒤에 좌측 정렬되어야 한다. 우측밀기(\t)였다면
    // 본문이 파트 오른쪽 끝(80mm 근처)으로 밀려 큰 x를 가졌을 것이다.
    expect(bodyStart!.xMm).toBeGreaterThan(number!.xMm + number!.widthMm);
    expect(bodyStart!.xMm).toBeLessThan(40);
  });

  it("defaults the note separators to NORMAL_TAB_CHAR, never the right-indent tab", () => {
    expect(DEFAULT_FOOTNOTE_OPTIONS.separator).toBe(NORMAL_TAB_CHAR);
    expect(DEFAULT_ENDNOTE_OPTIONS.separator).toBe(NORMAL_TAB_CHAR);
    expect(NORMAL_TAB_CHAR).not.toBe("\t");
  });

  it("round-trips display and note offsets through the prefix helpers", () => {
    expect(footnotePrefixLength("1", "\t")).toBe(2);
    expect(footnoteDisplayOffsetToNoteOffset(2, "1", "\t")).toBe(0);
    expect(footnoteDisplayOffsetToNoteOffset(10, "1", "\t")).toBe(8);
    expect(footnoteNoteOffsetToDisplayOffset(8, "1", "\t")).toBe(10);
    // 하한 클램프 — 보조 없이 표시 오프셋이 prefix 안쪽이면 본문 0으로 스냅
    expect(footnoteDisplayOffsetToNoteOffset(1, "1", "\t")).toBe(0);
  });

  it("places caret rects at glyph edges with phantom-end semantics", () => {
    const engine = buildSingleFootnoteEngine();
    const glyphs = enumerateFootnoteGlyphs(engine, "fn-1");
    const firstBody = glyphs.find((g) => g.char === "각")!;
    const last = glyphs[glyphs.length - 1]!;

    // 본문 첫 글자 좌측 경계 — prefix(2 = "1\t")에서 정확히 닿는 glyph 스냅
    const atBodyStart = getFootnoteCaretRect(engine, "fn-1", 2);
    expect(atBodyStart).toEqual({
      xMm: firstBody.xMm,
      yMm: firstBody.yMm,
      heightMm: firstBody.lineMaxFontSizeMm,
    });

    // 본문 중간 경계 — '주'(sourceOffset 3) 좌측
    const atThird = getFootnoteCaretRect(engine, "fn-1", 3);
    const third = glyphs.find((g) => g.char === "주")!;
    expect(atThird?.xMm).toBe(third.xMm);

    // 본문 끝 — 마지막 glyph 우측 끝에 주차
    const atEnd = getFootnoteCaretRect(engine, "fn-1", 100);
    expect(atEnd).toEqual({
      xMm: last.xMm + last.widthMm,
      yMm: last.yMm,
      heightMm: last.lineMaxFontSizeMm,
    });
  });

  const lineKey = (g: { yMm: number; fontSizeMm: number; baselineShiftMm?: number }): number =>
    g.yMm + g.fontSizeMm + (g.baselineShiftMm ?? 0);

  const distinctLineKeys = (glyphs: readonly { yMm: number; fontSizeMm: number; baselineShiftMm?: number }[]): number[] => {
    const keys: number[] = [];
    for (const g of glyphs) {
      const k = lineKey(g);
      if (!keys.some((e) => Math.abs(e - k) < 1e-6)) keys.push(k);
    }
    return keys;
  };

  it("wraps footnote glyphs onto per-line tops (multi-line block lines no longer superimpose)", () => {
    // 44자 숫자 본문 — 좁은 프레임(40mm, fs 4)에서 2 라인으로 래핑된다.
    const engine = buildSingleFootnoteEngine("01234567890123456789012345678901234567890123", "f1", 40);
    const glyphs = enumerateFootnoteGlyphs(engine, "fn-1");
    expect(glyphs.length).toBeGreaterThan(40);

    const keys = distinctLineKeys(glyphs);
    expect(keys).toHaveLength(2);

    const line1 = glyphs.filter((g) => Math.abs(lineKey(g) - keys[0]!) < 1e-6);
    const line2 = glyphs.filter((g) => Math.abs(lineKey(g) - keys[1]!) < 1e-6);
    const minLine1Y = Math.min(...line1.map((g) => g.yMm));
    const minLine2Y = Math.min(...line2.map((g) => g.yMm));
    // 라인 2가 라인 1 아래 별도 top에 배치 — 라인블라인드(같은 y 중첩)가 아니다.
    expect(minLine2Y).toBeGreaterThan(minLine1Y + 1e-6);

    // 라인 2의 x 리셋 — 래핑이 실제로 일어났음(동일 줄 내 x 단조는 이미 단언되어 있음).
    const line2First = line2.reduce((a, b) => Math.min(a, b.sourceOffset), Number.POSITIVE_INFINITY);
    const line1First = line1.reduce((a, b) => Math.min(a, b.sourceOffset), Number.POSITIVE_INFINITY);
    expect(line2First).toBeGreaterThan(line1First);
  });

  it("places caret at the previous line end on line-end boundaries with preferLineEnd (phantom end)", () => {
    // 2 라인 노트 — 라인 경계 offset에서 bias('end') 주차와 라인 중간 offset 무변화 단언.
    const engine = buildSingleFootnoteEngine("01234567890123456789012345678901234567890123", "f1", 40);
    const glyphs = enumerateFootnoteGlyphs(engine, "fn-1");
    const keys = distinctLineKeys(glyphs);
    expect(keys.length).toBe(2);

    // 라인 2 첫 glyph의 앞 경계 — 라인 1 마지막 glyph의 우측
    const line2FirstIdx = glyphs.findIndex((g) => Math.abs(lineKey(g) - keys[1]!) < 1e-6);
    const boundaryOffset = glyphs[line2FirstIdx]!.sourceOffset;
    const prev = glyphs[line2FirstIdx - 1]!;
    const next = glyphs[line2FirstIdx]!;

    // bias 'end'(preferLineEnd) — 라인 1 마지막 glyph 우측 끝에 주차
    const atEndBias = getFootnoteCaretRect(engine, "fn-1", boundaryOffset, true);
    expect(atEndBias).toEqual({
      xMm: prev.xMm + prev.widthMm,
      yMm: prev.yMm,
      heightMm: prev.lineMaxFontSizeMm,
    });

    // bias 'start'(기본) — 다음 라인 첫 glyph 좌측
    const atStartBias = getFootnoteCaretRect(engine, "fn-1", boundaryOffset, false);
    expect(atStartBias).toEqual({
      xMm: next.xMm,
      yMm: next.yMm,
      heightMm: next.lineMaxFontSizeMm,
    });

    // 라인 중간 offset은 preferLineEnd가 배치를 바꾸지 않는다 (본문 getCursorPlacement 동일 규칙).
    const midOffset = glyphs[3]!.sourceOffset;
    expect(getFootnoteCaretRect(engine, "fn-1", midOffset, true))
      .toEqual(getFootnoteCaretRect(engine, "fn-1", midOffset, false));
  });

  it("maps click points to body boundaries and block identity", () => {
    const engine = buildSingleFootnoteEngine();
    const glyphs = enumerateFootnoteGlyphs(engine, "fn-1");
    const firstBody = glyphs.find((g) => g.char === "각")!;
    const last = glyphs[glyphs.length - 1]!;
    const bandY = firstBody.yMm + firstBody.lineMaxFontSizeMm / 2;

    // '각' 좌측 절반 → 문자 앞 경계(2), 우측 절반 → 문자 뒤 경계(3)
    const before = getFootnoteBlockHitFromPoint(engine, firstBody.xMm + firstBody.widthMm * 0.25, bandY);
    expect(before).toMatchObject({ footnoteId: "fn-1", displayOffset: 2, isContinuation: false });
    const after = getFootnoteBlockHitFromPoint(engine, firstBody.xMm + firstBody.widthMm * 0.75, bandY);
    expect(after?.displayOffset).toBe(3);

    // 본문 끝 오른쪽 클릭 → 마지막 문자 뒤 경계
    const farRight = getFootnoteBlockHitFromPoint(engine, last.xMm + last.widthMm + 5, bandY);
    expect(farRight?.displayOffset).toBe(last.sourceOffset + 1);
  });

  it("records empty lines and maps caret/click to their newline slot", () => {
    const engine = buildSingleFootnoteEngine("첫째줄\n\n셋째줄");
    const emptyLines = enumerateFootnoteEmptyLines(engine, "fn-1");
    // "첫째줄\n\n셋째줄" — 빈 라인(두 번째 \n)이 1개 기록된다.
    expect(emptyLines).toHaveLength(1);
    const empty = emptyLines[0]!;
    // prefix("1" + 구분자) = 2, "첫째줄" = 3, 첫 \n 슬롯 = 1 → 빈 라인 \n 슬롯 = 6
    expect(empty.sourceOffset).toBe(6);

    // 커서 — 빈 라인의 \n 슬롯(display 6)은 빈 라인 위치(y)로 배치된다(다음 라인으로 안 넘어감).
    const caret = getFootnoteCaretRect(engine, "fn-1", empty.sourceOffset);
    expect(caret).toBeDefined();
    expect(caret!.yMm).toBe(empty.yMm);
    expect(caret!.xMm).toBe(empty.xMm);

    // 클릭 — 빈 라인의 y 범위 안 클릭은 빈 라인의 \n 슬롯으로 매핑된다.
    const hit = getFootnoteBlockHitFromPoint(engine, empty.xMm + 1, empty.yMm + empty.heightMm / 2);
    expect(hit).toMatchObject({ footnoteId: "fn-1", displayOffset: empty.sourceOffset, isContinuation: false });
  });

  it("parks a newline-slot caret at its own line end regardless of bias (본문 개행 경계 예외)", () => {
    // "첫째줄\n\n셋째줄" — 라인 1의 개행 슬롯(display 5) 커서. glyph 탐색이 슬롯을
    // 모르면 이 커서가 개행을 건너 뛴 다음 glyph(셋@7 — 빈 라인 뒤) 좌측에 그려지고
    // bias 'start'일 때 특히 라인 2 이상 아래로 빠진다(라인 끝 클릭 주차 → 엉뚱한
    // 라인 렌더 결함). 본문 `getCursorPlacement` 개행 경계 예외와 동일하게 bias
    // 무관 이전 라인 마지막 glyph 우측 주차여야 한다.
    const engine = buildSingleFootnoteEngine("첫째줄\n\n셋째줄");
    const glyphs = enumerateFootnoteGlyphs(engine, "fn-1");
    const line1Last = glyphs.find((g) => g.char === "줄" && g.yMm < 52)!;
    const newlineSlot = line1Last.sourceOffset + 1;
    // 슬롯 뒤의 다음 glyph은 빈 라인을 건너뛴 셋째줄 첫 글자 — 결함의 재현 조건.
    const nextVisible = glyphs.find((g) => g.sourceOffset > newlineSlot)!;
    expect(nextVisible.sourceOffset).toBeGreaterThan(newlineSlot + 1);

    const parked = {
      xMm: line1Last.xMm + line1Last.widthMm,
      yMm: line1Last.yMm,
      heightMm: line1Last.lineMaxFontSizeMm,
    };
    expect(getFootnoteCaretRect(engine, "fn-1", newlineSlot, false)).toEqual(parked);
    expect(getFootnoteCaretRect(engine, "fn-1", newlineSlot, true)).toEqual(parked);
    expect(getFootnoteCaretRect(engine, "fn-1", newlineSlot, false)).not.toEqual({
      xMm: nextVisible.xMm,
      yMm: nextVisible.yMm,
      heightMm: nextVisible.lineMaxFontSizeMm,
    });
  });

  it("records the trailing endOfText empty line and parks the past-end caret at its front", () => {
    // "첫째줄\n둘째줄\n셋째줄\n" — 마지막 라인 끝 Enter가 만든 문장 끝 빈 줄.
    // 밴드는 이 줄을 실제 높이로 조판하지만 파트·\n 슬롯이 없다(endOfBlock=false).
    // 기록이 없으면 문단 길이 커서(display 14)가 past-end 폴백(마지막 glyph 우측)으로
    // 빠져 Enter 이전 위치에 머문다.
    const engine = buildSingleFootnoteEngine("첫째줄\n둘째줄\n셋째줄\n");
    const empties = enumerateFootnoteEmptyLines(engine, "fn-1");
    expect(empties).toHaveLength(1);
    // prefix("1"+구분자)=2 + plain("첫째줄\n둘째줄\n셋째줄\n")=12 → 빈 줄 시작 = 14
    expect(empties[0]!.sourceOffset).toBe(14);

    // 문단 길이 커서 → 빈 줄 위치(마지막 glyph 우측이 아니라 빈 줄 행 시작)
    const glyphs = enumerateFootnoteGlyphs(engine, "fn-1");
    const last = glyphs[glyphs.length - 1]!;
    const caret = getFootnoteCaretRect(engine, "fn-1", 14);
    expect(caret).toBeDefined();
    expect(caret!.yMm).toBe(empties[0]!.yMm);
    expect(caret!.yMm).not.toBe(last.yMm);
    expect(caret!.xMm).toBe(empties[0]!.xMm);

    // 빈 줄 행 클릭 → 빈 줄 시작 슬롯
    const hit = getFootnoteBlockHitFromPoint(engine, empties[0]!.xMm + 1, empties[0]!.yMm + empties[0]!.heightMm / 2);
    expect(hit).toMatchObject({ footnoteId: "fn-1", displayOffset: 14 });

    // 라인 목록 — 문장 끝 빈 줄이 0폭 밴드로 참여한다(수직 이동이 건너뛰지 않는다)
    const lines = enumerateFootnoteNoteLines(engine, "fn-1");
    const lineRows = lines[lines.length - 1]!;
    expect(lineRows).toMatchObject({ startDisplay: 14, pastLastDisplay: 14, empty: true });
  });

  it("keeps past-end parking at the last glyph when text has no trailing newline", () => {
    // 실제 텍스트 끝(개행 없음)의 past-end 주차는 변경되지 않는다 — 빈 파트 라인이
    // 아니므로 기록하지 않고 마지막 glyph 우측에 주차한다(기존 계약 유지).
    const engine = buildSingleFootnoteEngine("첫째줄\n둘째줄\n셋째줄");
    const empties = enumerateFootnoteEmptyLines(engine, "fn-1");
    expect(empties).toHaveLength(0);
    const glyphs = enumerateFootnoteGlyphs(engine, "fn-1");
    const last = glyphs[glyphs.length - 1]!;
    const caret = getFootnoteCaretRect(engine, "fn-1", 13);
    expect(caret).toEqual({ xMm: last.xMm + last.widthMm, yMm: last.yMm, heightMm: last.lineMaxFontSizeMm });
  });

  it("does not park a caret on another footnote's empty line at the same display offset", () => {
    // 각주 표시 오프셋은 각주마다 0에서 시작한다 — fn-2의 빈 줄(display 6)과 fn-1 본문 오프셋(display 6)이 같다.
    const engine = buildTwoFootnoteEngine("가나다라마바사아자차카타파하", "첫째줄\n\n셋째줄");
    const fn2Empty = enumerateFootnoteEmptyLines(engine, "fn-2")[0];
    const own = enumerateFootnoteGlyphs(engine, "fn-1").find((g) => g.sourceOffset === fn2Empty?.sourceOffset);
    expect(own).toBeDefined();
    expect(enumerateFootnoteEmptyLines(engine, "fn-1")).toHaveLength(0);

    expect(getFootnoteCaretRect(engine, "fn-1", fn2Empty!.sourceOffset))
      .toEqual({ xMm: own!.xMm, yMm: own!.yMm, heightMm: own!.lineMaxFontSizeMm });
  });

  it("does not park a caret on another footnote's trailing-Enter empty line (both biases)", () => {
    const engine = buildTwoFootnoteEngine("가나다라마바사\n", "가나다라마바사아자차카타파하");
    const fn1Empty = enumerateFootnoteEmptyLines(engine, "fn-1")[0];
    const own = enumerateFootnoteGlyphs(engine, "fn-2").find((g) => g.sourceOffset === fn1Empty?.sourceOffset);
    expect(own).toBeDefined();
    expect(enumerateFootnoteEmptyLines(engine, "fn-2")).toHaveLength(0);

    const ownRect = { xMm: own!.xMm, yMm: own!.yMm, heightMm: own!.lineMaxFontSizeMm };
    expect(getFootnoteCaretRect(engine, "fn-2", fn1Empty!.sourceOffset, false)).toEqual(ownRect);
    expect(getFootnoteCaretRect(engine, "fn-2", fn1Empty!.sourceOffset, true)).toEqual(ownRect);
  });

  it("still parks a caret on the queried footnote's own empty line beside another footnote", () => {
    const engine = buildTwoFootnoteEngine("가나다라마바사아자차카타파하", "첫째줄\n\n셋째줄");
    const empty = enumerateFootnoteEmptyLines(engine, "fn-2")[0];
    expect(empty).toBeDefined();

    expect(getFootnoteCaretRect(engine, "fn-2", empty!.sourceOffset))
      .toEqual({ xMm: empty!.xMm, yMm: empty!.yMm, heightMm: empty!.heightMm });
  });

  it("hangs wrapped and paragraph lines at the measured marker width (options.hangingIndent)", () => {
    // 40mm 프레임 + 긴 본문 → 첫 문단 래핑; 개행으로 둘째 문단 — 래핑 라인과
    // 문단 라인 모두 마커 너비(첫 본문 글자 좌측 x)에 정렬된다(InDesign 좌측
    // 플러시 기본과의 차이는 본 옵션이 소유한다).
    const engine = buildSingleFootnoteEngine("첫째줄이라길어서던져\n\n둘째줄이라길어서던져", "f1", 40, {
      hangingIndent: true,
    });
    const glyphs = enumerateFootnoteGlyphs(engine, "fn-1");
    const prefixLen = footnotePrefixLength("1", NORMAL_TAB_CHAR);
    const markerWidthMm = glyphs.find((g) => g.sourceOffset === prefixLen)!.xMm; // 첫 본문 글자 = 마커 너비
    expect(markerWidthMm).toBeGreaterThan(0);
    // 모든 시각 라인: 마커 라인(첫 라인)은 넘버 뒤에서 시작, 이후 라인 전부 마커 폭.
    const lines2 = enumerateFootnoteNoteLines(engine, "fn-1");
    expect(lines2.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < lines2.length; i++) {
      const ln = lines2[i]!;
      const lineGlyphs = glyphs.filter((g) => g.sourceOffset >= ln.startDisplay && g.sourceOffset < ln.endDisplay);
      if (lineGlyphs.length === 0) {
        // 빈 라인 — 빈 라인 위치도 마커 폭으로 정렬된다.
        const empty = enumerateFootnoteEmptyLines(engine, "fn-1").find((e) => e.sourceOffset === ln.startDisplay);
        expect(empty?.xMm).toBeCloseTo(markerWidthMm, 5);
        expect(getFootnoteCaretRect(engine, "fn-1", ln.startDisplay)!.xMm).toBeCloseTo(markerWidthMm, 5);
        continue;
      }
      const first = lineGlyphs.reduce((a, b) => (a.sourceOffset <= b.sourceOffset ? a : b));
      expect(first.xMm).toBeCloseTo(markerWidthMm, 5);
    }
  });

  it("scales the hanging indent per-note with the marker digits (두 자리 번호 — InDesign 수동 레시피 한계 극복)", () => {
    // startAt 10 — 두 자리 마커의 실측 너비만큼 hang이 넓어진다.
    const one = buildSingleFootnoteEngine("첫째줄이라길어서던져\n\n둘째줄이라길어서던져", "f1", 40, { hangingIndent: true });
    const ten = buildSingleFootnoteEngine("첫째줄이라길어서던져\n\n둘째줄이라길어서던져", "f2", 40, {
      hangingIndent: true,
      startAt: 10,
    });
    // startAt 10의 마커 "10"은 prefix 슬롯 3개 — 실측 폭이 넓어진다.
    const sep = NORMAL_TAB_CHAR;
    const wOne = enumerateFootnoteGlyphs(one, "fn-1").find((g) => g.sourceOffset === footnotePrefixLength("1", sep))!.xMm;
    const wTen = enumerateFootnoteGlyphs(ten, "fn-1").find((g) => g.sourceOffset === footnotePrefixLength("10", sep))!.xMm;
    expect(wTen).toBeGreaterThan(wOne);
  });

  it("keeps hanging indent off by default (좌측 플러시 — 기존 배치 무변경)", () => {
    const engine = buildSingleFootnoteEngine("첫째줄이라길어서던져\n\n둘째줄이라길어서던져", "f1", 40);
    const glyphs = enumerateFootnoteGlyphs(engine, "fn-1");
    const firstGlyph = glyphs[0];
    expect(firstGlyph).toBeDefined();
    // OFF — 모든 라인 좌측(넘버 칼럼) 플러시: 라인2 계속 줄이 마커 아래로 돌아온다.
    expect(glyphs.some((g) => firstGlyph !== undefined && g.yMm > firstGlyph.yMm + 0.1 && Math.abs(g.xMm) < 1e-6)).toBe(true);
  });
});

describe("footnote glyph strip/skip & split-block contracts (WU-A/B)", () => {
  const buildEngine = (
    noteContent: (string | TextInlineData)[],
    overrides: {
      columns?: number;
      frameHeightMm?: number;
      footnoteOptions?: Partial<typeof DEFAULT_FOOTNOTE_OPTIONS>;
    } = {},
  ): TextFrameEngine => {
    const fl = FontLoaderEngineImpl.create();
    const cr = ColorRegistryEngineImpl.create();
    const ppm = 96 / 25.4;
    const doc: DocumentData = {
      id: "doc-fn-strip",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.4 },
      textStyle: { fontSize: 4 },
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, ...(overrides.footnoteOptions ?? {}) },
      footnotes: [{ id: "fn-1", content: noteContent }],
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
              height: overrides.frameHeightMm ?? 60,
              children: {
                type: "text-frame",
                id: "tf1",
                ...(overrides.columns === 2 && { column: 2, gap: 4 }),
                content: ["본문", { content: INLINE_MARKER_SENTINEL, footnoteId: "fn-1" }],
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
    if (!(tfEngine instanceof TextFrameEngine)) throw new Error("text frame engine missing");
    return tfEngine;
  };

  it("skips stripped characters (tab/sentinel) from glyphs while consuming their display offsets", () => {
    const engine = buildEngine([
      "첫",
      { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m-1"] },
      "둘",
    ]);
    const glyphs = enumerateFootnoteGlyphs(engine, "fn-1");
    expect(glyphs.some((g) => g.char === INLINE_MARKER_SENTINEL)).toBe(false);
    expect(glyphs.some((g) => g.char === "\t")).toBe(false);
    const first = glyphs.find((g) => g.char === "첫");
    const second = glyphs.find((g) => g.char === "둘");
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (!first || !second) throw new Error("expected glyphs not found");
    expect(first.sourceOffset).toBe(footnotePrefixLength("1", "\t"));
    expect(second.sourceOffset - first.sourceOffset).toBe(2);
  });

  it("starts continuation block glyphs at block-local 0 and covers the carry-over monotonically", () => {
    const noteBody = "각주본문텍스트가컬럼경계를넘어분할되어이어집니다".repeat(4);
    const engine = buildEngine(
      [noteBody],
      { columns: 2, frameHeightMm: 26, footnoteOptions: { allowSplitFootnotes: true, spanFootnotesAcrossColumns: false } },
    );
    const blocks = buildFootnoteGlyphAreas(engine)
      .flatMap((area) => area.blocks)
      .filter((blk) => blk.footnoteId === "fn-1");
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    const head = blocks[0]!;
    const continuation = blocks[1]!;
    expect(head.isContinuation).toBe(false);
    expect(continuation.isContinuation).toBe(true);
    expect(continuation.glyphs[0]?.sourceOffset).toBe(0);

    const joined = [...head.glyphs, ...continuation.glyphs].map((g) => g.char).join("");
    expect(joined.startsWith("1")).toBe(true);
    expect(joined.slice(1)).toBe(noteBody);

    for (const blk of [head, continuation]) {
      for (let i = 1; i < blk.glyphs.length; i++) {
        expect(blk.glyphs[i]!.sourceOffset).toBeGreaterThan(blk.glyphs[i - 1]!.sourceOffset);
      }
    }
  });

  it("keeps print and column serialization deterministic and free of glyph bookkeeping fields", () => {
    const buildSerialized = (): { print: string; columns: string } => {
      const fl = FontLoaderEngineImpl.create();
      const cr = ColorRegistryEngineImpl.create();
      const ppm = 96 / 25.4;
      const doc: DocumentData = {
        id: "doc-fn-print",
        width: 100,
        height: 100,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.4 },
        textStyle: { fontSize: 4 },
        footnotes: [{ id: "fn-1", content: ["각주 설명 텍스트"] }],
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
                  content: ["본문", { content: INLINE_MARKER_SENTINEL, footnoteId: "fn-1" }],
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
      if (!frameEngine) throw new Error("frame engine missing");
      const tfEngine = frameEngine.contentElement as TextFrameEngine;
      const tfData = frameEngine.data.children as TextFrameData;
      const print = buildTextFramePrintPostData(
        tfEngine,
        { get: () => ({ c: 0, m: 0, y: 0, k: 100 }) },
        { getFontFamily: () => "sans-serif" },
        tfData,
        10,
        10,
        100,
        100,
      );
      return {
        print: JSON.stringify(print),
        columns: JSON.stringify(tfEngine.columnContents ?? []),
      };
    };
    const a = buildSerialized();
    const b = buildSerialized();
    expect(b.print).toBe(a.print);
    expect(b.columns).toBe(a.columns);
    expect(a.print.includes("sourceOffset")).toBe(false);
    expect(a.columns.includes("sourceOffset")).toBe(false);
  });

  it("solveStreamWithFootnotes: maxAreaPercent 상한을 초과하는 각주는 다음 조각으로 이월된다", () => {
    const bodyLines: BodyLineMetrics[] = [
      { lineIndex: 0, bottomMm: 10, footnoteIds: ["fn-1", "fn-2"] },
    ];
    const measured: Record<string, MeasuredFootnote> = {
      "fn-1": makeMeasured("fn-1", [15]),
      "fn-2": makeMeasured("fn-2", [15]),
    };
    const { result, carryOuts } = solveStreamWithFootnotes({
      columnHeightMm: 100,
      bodyLines,
      options: {
        ...DEFAULT_FOOTNOTE_OPTIONS,
        maxAreaPercent: 30,
        minGapBeforeFirstFootnoteMm: 2,
        spaceBetweenFootnotesMm: 2,
        ruleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.ruleAbove, enabled: false },
        allowSplitFootnotes: false,
      },
      measureFootnote: (id) => measured[id] ?? makeMeasured(id, [10]),
    });

    // maxAreaPercent=30% of 100mm = 30mm; headroom=2mm -> available=28mm.
    // fn-1(15mm) fits, fn-1 + gap(2) + fn-2(15) = 32mm > 28mm -> fn-2 carries out.
    expect(result.blocks.map((b) => b.footnoteId)).toEqual(["fn-1"]);
    expect(carryOuts.map((c) => c.footnoteId)).toEqual(["fn-2"]);
  });

  it("solveStreamWithFootnotes: 실제 배치 yMm 기준으로 yOffsetMm 재측정(refine)을 수행한다", () => {
    const bodyLines: BodyLineMetrics[] = [
      { lineIndex: 0, bottomMm: 10, footnoteIds: ["fn-1"] },
    ];
    const seenYOffsets: (number | undefined)[] = [];
    const { result } = solveStreamWithFootnotes({
      columnHeightMm: 100,
      bodyLines,
      options: {
        ...DEFAULT_FOOTNOTE_OPTIONS,
        minGapBeforeFirstFootnoteMm: 2,
        spaceBetweenFootnotesMm: 2,
        ruleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.ruleAbove, enabled: false },
      },
      measureFootnote: (id, _fromLineIdx, yOffsetMm) => {
        seenYOffsets.push(yOffsetMm);
        // Simulate an overlay obstacle below y=85mm that forces wrapping into 2 lines (10mm) instead of 1 (5mm)
        if (yOffsetMm !== undefined && yOffsetMm >= 85) {
          return makeMeasured(id, [5, 5]);
        }
        return makeMeasured(id, [5]);
      },
    });

    // Initial pass at undefined -> 5mm -> placed at y=95mm -> re-measured at y=95mm -> 10mm -> placed at y=90mm
    expect(seenYOffsets.some((y) => y !== undefined && y >= 85)).toBe(true);
    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0]?.heightMm).toBe(10);
    expect(result.blocks[0]?.yMm).toBe(90);
  });

  it("hangingIndent 2패스에서도 각주 블록별 styleName·paragraphStyle(textAlign 등)을 보존한다", () => {
    const measured = measureFootnoteWithEngine({
      note: {
        id: "fn-hang-style",
        content: ["첫 줄\n둘째 문단"],
        paragraphs: [
          { styleName: "FnBlockStyle" },
          { textStyle: { fontSize: 6 } },
        ],
      },
      noteNumberText: "1",
      widthMm: 80,
      maxHeightMm: 100,
      options: {
        ...DEFAULT_FOOTNOTE_OPTIONS,
        hangingIndent: true,
      },
      inheritTextStyle: { fontFamily: "sans-serif", fontSize: 3.5 },
      inheritParagraphStyle: { lineGap: 1.25 },
      resources: {
        fontLoader: FontLoaderEngineImpl.create(),
        colorRegistry: ColorRegistryEngineImpl.create(),
        ppm: 96 / 25.4,
      },
      styles: [
        {
          name: "FnBlockStyle",
          paragraphStyle: { lineGap: 3 },
        },
      ],
    });

    expect(measured.lines.length).toBe(2);
    // 블록 0의 styleName("FnBlockStyle", lineGap: 3)이 2패스에서도 유지되어야 한다 (3.5 * 3 = 10.5mm).
    const firstLineH = measured.lineHeightsMm[0] ?? 0;
    const secondLineH = measured.lineHeightsMm[1] ?? 0;
    expect(firstLineH).toBeCloseTo(10.5, 3);
    // 블록 1의 textStyle(fontSize: 6)이 2패스에서도 유지되어야 한다 (6 * 1.25 = 7.5mm).
    expect(secondLineH).toBeCloseTo(7.5, 3);
  });
});
