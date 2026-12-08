import { describe, expect, it } from "vitest";
import { INLINE_MARKER_SENTINEL } from "@/constants";
import { DEFAULT_FOOTNOTE_OPTIONS, type DocumentData, type TextFrameData, type TextInlineData } from "@/types";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { DocumentEngine } from "./document-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { PageEngine } from "./page-engine";
import { buildTextFramePrintPostData } from "./paragraph-print";
import { TextFrameEngine } from "./text-frame-engine";
import type { FrameEngine } from "./frame-engine";
import {
  buildFootnoteGlyphAreas,
  enumerateFootnoteGlyphs,
  footnoteDisplayOffsetToNoteOffset,
  footnoteNoteOffsetToDisplayOffset,
  footnotePrefixLength,
  getFootnoteBlockHitFromPoint,
  getFootnoteBlockRect,
  getFootnoteCaretRect,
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

describe("footnote glyph sourceOffset & caret mapping", () => {
  const buildSingleFootnoteEngine = (): TextFrameEngine => {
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
        { id: "fn-1", content: ["각주 설명 텍스트"] },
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
    // 표시 컨텐츠: "1" + "\t"(구분자 슬롯) + "각주 설명 텍스트"(9자)
    expect(glyphs[0]).toMatchObject({ char: "1", sourceOffset: 0 });
    expect(glyphs).toHaveLength(10);
    for (let i = 1; i < glyphs.length; i++) {
      expect(glyphs[i]?.sourceOffset).toBeGreaterThan(glyphs[i - 1]!.sourceOffset);
    }
    // 본문 첫 글자 '각'은 번호(1) + 구분자(\t) 슬롯 뒤의 절대 오프셋 2
    const bodyStart = glyphs.find((g) => g.char === "각");
    expect(bodyStart?.sourceOffset).toBe(footnotePrefixLength("1", "\t"));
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
    expect(first?.sourceOffset).toBe(footnotePrefixLength("1", "\t"));
    expect(second!.sourceOffset - first!.sourceOffset).toBe(2);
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

  it("returns the spanning-aware surface rect consumed by the note textarea (WU-B 단일 소스)", () => {
    // 2컬럼 프레임(spanFootnotesAcrossColumns 기본 ON) — 블록 rect 폭은 전체 프레임 폭
    const spanning = buildEngine(["짧은 각주"], { columns: 2, frameHeightMm: 40 });
    const spanningAreas = buildFootnoteGlyphAreas(spanning);
    expect(spanningAreas[0]?.isSpanning).toBe(true);
    const spanningGlyphs = enumerateFootnoteGlyphs(spanning, "fn-1");
    const lastX =
      spanningGlyphs[spanningGlyphs.length - 1]!.xMm + spanningGlyphs[spanningGlyphs.length - 1]!.widthMm;
    const spanningFrameW =
      spanning.columnWidths.reduce((a, b) => a + b, 0) + spanning.gaps.reduce((a, b) => a + b, 0);
    const spanningRect = getFootnoteBlockRect(spanning, "fn-1");
    expect(spanningRect).toBeDefined();
    expect(spanningRect!.leftMm).toBe(spanningAreas[0]!.colLeftMm);
    expect(spanningRect!.widthMm).toBe(spanningFrameW);
    expect(lastX).toBeLessThanOrEqual(spanningRect!.leftMm + spanningRect!.widthMm);

    // 단일 컬럼 — rect가 glyph 산출과 동일 단일 소스에서 나온다
    const single = buildEngine(["짧은 각주"]);
    const singleAreas = buildFootnoteGlyphAreas(single);
    const singleRect = getFootnoteBlockRect(single, "fn-1");
    expect(singleRect).toBeDefined();
    expect(singleRect!.leftMm).toBe(singleAreas[0]!.colLeftMm);
    expect(singleRect!.widthMm).toBe(single.columnWidths[0] ?? 0);
    expect(singleRect!.heightMm).toBeGreaterThanOrEqual(1);
    expect(getFootnoteBlockRect(single, "fn-missing")).toBeUndefined();
  });
});
