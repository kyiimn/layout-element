import { describe, expect, it } from "vitest";
import type { FrameData, PageData } from "@/types";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { DocumentEngine } from "./document-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { PageEngine } from "./page-engine";
import type { TextFrameEngine } from "./text-frame-engine";

const buildPageEngine = (
  children: readonly FrameData[],
  stories?: PageData["stories"],
): PageEngine => {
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
      children: [...children],
      ...(stories !== undefined && { stories }),
    },
    FontLoaderEngineImpl.create(),
    ColorRegistryEngineImpl.create(),
  );
  page.layout([...children]);
  return page;
};

const getTextEngine = (page: PageEngine, id: string): TextFrameEngine =>
  page.findEngineById(id) as TextFrameEngine;

describe("TextFrameEngine listStyle geometry", () => {
  it("applies hanging indent slot and markerAlign for left-aligned lists", () => {
    const page = buildPageEngine([
      {
        type: "frame",
        id: "f1",
        position: "absolute",
        left: 0,
        top: 0,
        width: 20,
        height: 80,
        children: {
          type: "text-frame",
          id: "tf1",
          content: "첫 번째 아주 긴 목록 항목 텍스트입니다\n두 번째",
          paragraphs: [
            { paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", indentMm: 6, gapMm: 2, markerAlign: "right" } } },
            { paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", indentMm: 6, gapMm: 2, markerAlign: "right" } } },
          ],
        },
      },
    ]);
    const engine = getTextEngine(page, "tf1");
    const lines = engine.columnContents[0]!;
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines[0]!.parts[0]!.left).toBeCloseTo(6, 3);
    expect(lines[1]!.parts[0]!.left).toBeCloseTo(6, 3);
    expect(lines[0]!.listMarker?.text).toBe("1.");
    expect(lines[0]!.listMarker!.x).toBeCloseTo(6 - 2 - lines[0]!.listMarker!.width, 3);

    const lastLine = lines[lines.length - 1]!;
    expect(lastLine.listMarker?.text).toBe("2.");
  });

  it("moves marker alongside text in center and right alignments", () => {
    const page = buildPageEngine([
      {
        type: "frame",
        id: "f-center",
        position: "absolute",
        left: 0,
        top: 0,
        width: 60,
        height: 40,
        children: {
          type: "text-frame",
          id: "tf-center",
          content: "가나다",
          paragraphStyle: {
            textAlign: "center",
            listStyle: { type: "bullet", gapMm: 2 },
          },
        },
      },
      {
        type: "frame",
        id: "f-right",
        position: "absolute",
        left: 0,
        top: 50,
        width: 60,
        height: 40,
        children: {
          type: "text-frame",
          id: "tf-right",
          content: "가나다",
          paragraphStyle: {
            textAlign: "right",
            listStyle: { type: "decimal", gapMm: 2 },
          },
        },
      },
    ]);
    const centerEngine = getTextEngine(page, "tf-center");
    expect(centerEngine.effectiveParagraphStyle.listStyle).toBeDefined();
    const centerLine = centerEngine.columnContents[0]![0]!;
    const cMarker = centerLine.listMarker!;
    const cPart = centerLine.parts[0]!;
    const firstCharX = cPart.left + cPart.charOffsets![0]!;
    expect(cMarker.x + cMarker.width + 2).toBeCloseTo(firstCharX, 3);
    const lastIdx = cPart.charOffsets!.length - 1;
    const lastCharW = centerEngine.getCharWidths(cPart.content[lastIdx]!, undefined).swidth;
    const contentEnd = cPart.left + cPart.charOffsets![lastIdx]! + lastCharW;
    expect(cMarker.x).toBeCloseTo(60 - contentEnd, 3);

    const rightEngine = getTextEngine(page, "tf-right");
    const rightLine = rightEngine.columnContents[0]![0]!;
    const rMarker = rightLine.listMarker!;
    const rPart = rightLine.parts[0]!;
    const rFirstCharX = rPart.left + rPart.charOffsets![0]!;
    expect(rMarker.x + rMarker.width + 2).toBeCloseTo(rFirstCharX, 3);
  });

  it("attaches listMarker on empty lines and updates hash when preceding numbering changes", () => {
    const page = buildPageEngine([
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
          content: "항목1\n",
          paragraphStyle: {
            textAlign: "left",
            listStyle: { type: "decimal", indentMm: 5, gapMm: 2 },
          },
        },
      },
    ]);
    const engine = getTextEngine(page, "tf1");
    const lines = engine.columnContents[0]!;
    expect(lines.length).toBe(2);
    expect(lines[1]!.parts[0]!.content.length).toBe(0);
    expect(lines[1]!.listMarker?.text).toBe("2.");

    engine.textContent = "새항목";
    engine.layoutText();
    expect(engine.columnContents[0]![0]!.listMarker?.text).toBe("1.");
  });

  it("preserves continuous hierarchical numbering across threaded frames", () => {
    const fontLoader = FontLoaderEngineImpl.create();
    const colorRegistry = ColorRegistryEngineImpl.create();
    const stories: PageData["stories"] = [
      {
        id: "story-1",
        content: "첫째\n둘째\n셋째",
        paragraphs: [
          { paragraphStyle: { textAlign: "left" as const, listStyle: { type: "decimal" as const, level: 0, hierarchical: true } } },
          { paragraphStyle: { textAlign: "left" as const, listStyle: { type: "decimal" as const, level: 1, hierarchical: true } } },
          { paragraphStyle: { textAlign: "left" as const, listStyle: { type: "decimal" as const, level: 1, hierarchical: true } } },
        ],
        textFrameIds: ["tf1", "tf2"],
      },
    ];
    const pageData: PageData = {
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
          width: 40,
          height: 6,
          children: { type: "text-frame", id: "tf1", content: "" },
        },
        {
          type: "frame",
          id: "f2",
          position: "absolute",
          left: 50,
          top: 0,
          width: 40,
          height: 40,
          children: { type: "text-frame", id: "tf2", content: "" },
        },
      ],
    };
    const doc = DocumentEngine.create(
      {
        id: "doc1",
        width: 120,
        height: 120,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.25 },
        textStyle: { fontFamily: "sans-serif", fontSize: 4 },
        pages: [pageData],
        stories,
      },
      fontLoader,
      colorRegistry,
    );
    const page = PageEngine.create(pageData, fontLoader, colorRegistry);
    page.layout(pageData.children);
    doc.adoptPageEngines([page]);
    doc.layout();
    const e1 = getTextEngine(page, "tf1");
    const e2 = getTextEngine(page, "tf2");
    // height: 6mm, lineHeight: 5mm → e1에는 첫 줄만 visible, 2번째 줄은 overflow로 e2에서 시작
    const visibleE1Markers = e1.columnContents[0]!
      .slice(0, 1)
      .map((l) => l.listMarker?.text)
      .filter(Boolean);
    const visibleE2Markers = e2.columnContents[0]!
      .map((l) => l.listMarker?.text)
      .filter(Boolean);
    expect([...visibleE1Markers, ...visibleE2Markers]).toEqual(["1.", "1.1.", "1.2."]);

    // 앞 프레임 paragraphs에 startAt: 10 적용 후 재레이아웃 시 뒤 프레임 번호도 갱신되어야 함
    stories[0]!.paragraphs![0] = {
      paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", level: 0, hierarchical: true, startAt: 10 } },
    };
    e1.paragraphs = stories[0]!.paragraphs;
    e2.paragraphs = stories[0]!.paragraphs;
    doc.layout();
    const updatedE1 = e1.columnContents[0]!.slice(0, 1).map((l) => l.listMarker?.text).filter(Boolean);
    const updatedE2 = e2.columnContents[0]!.map((l) => l.listMarker?.text).filter(Boolean);
    expect([...updatedE1, ...updatedE2]).toEqual(["10.", "10.1.", "10.2."]);
  });

  it("ignores inherited frame-level startAt on subsequent blocks", () => {
    const page = buildPageEngine([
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
          content: "첫째\n둘째\n셋째",
          paragraphStyle: {
            textAlign: "left",
            listStyle: { type: "decimal", startAt: 5 },
          },
        },
      },
    ]);
    const engine = getTextEngine(page, "tf1");
    const markers = engine.columnContents[0]!.map((l) => l.listMarker?.text);
    expect(markers).toEqual(["5.", "6.", "7."]);
  });

  it("shifts listMarker alongside text when an overlapping image pushes p0.left right", () => {
    const page = buildPageEngine([
      {
        type: "frame",
        id: "f-text",
        position: "absolute",
        left: 0,
        top: 0,
        width: 60,
        height: 40,
        children: {
          type: "text-frame",
          id: "tf1",
          content: "겹침 회피 테스트",
          paragraphStyle: {
            textAlign: "left",
            listStyle: { type: "decimal", indentMm: 6, gapMm: 2, markerAlign: "right" },
          },
        },
      },
      {
        type: "frame",
        id: "f-img",
        position: "absolute",
        left: 0,
        top: 0,
        width: 15,
        height: 15,
        zIndex: 10,
        children: {
          type: "image",
          id: "img1",
          url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
          dpi: 300,
          textWrapMode: "bounding-box",
        },
      },
    ]);
    const engine = getTextEngine(page, "tf1");
    const firstLine = engine.columnContents[0]![0]!;
    const p0Left = firstLine.parts[0]!.left;
    expect(p0Left).toBeGreaterThanOrEqual(15);
    expect(firstLine.listMarker!.x).toBeCloseTo(p0Left - 2 - firstLine.listMarker!.width, 3);
  });

  it("assigns blockIndex on frame-level listStyle so 2-digit markers in right alignment use their own markerReserve", () => {
    const content = Array.from({ length: 10 }, (_, i) => `항목${i + 1}`).join("\n");
    const page = buildPageEngine([
      {
        type: "frame",
        id: "f1",
        position: "absolute",
        left: 0,
        top: 0,
        width: 80,
        height: 100,
        children: {
          type: "text-frame",
          id: "tf1",
          content,
          paragraphStyle: {
            textAlign: "right",
            listStyle: { type: "decimal", gapMm: 2 },
          },
        },
      },
    ]);
    const engine = getTextEngine(page, "tf1");
    const tenthLine = engine.columnContents[0]![9]!;
    expect(tenthLine.blockIndex).toBe(9);
    expect(tenthLine.listMarker?.text).toBe("10.");
    const part = tenthLine.parts[0]!;
    const firstCharX = part.left + part.charOffsets![0]!;
    expect(tenthLine.listMarker!.x + tenthLine.listMarker!.width + 2).toBeCloseTo(firstCharX, 3);
  });

  it("propagates numbering updates across threaded frames when listStyle is inherited via styleName", () => {
    const fontLoader = FontLoaderEngineImpl.create();
    const colorRegistry = ColorRegistryEngineImpl.create();
    const styles = [
      {
        name: "ListHeading",
        type: "paragraph" as const,
        paragraphStyle: {
          textAlign: "left" as const,
          listStyle: { type: "decimal" as const, level: 0, hierarchical: true },
        },
      },
    ];
    const stories: PageData["stories"] = [
      {
        id: "story-named",
        content: "첫째\n둘째\n셋째",
        paragraphs: [
          { styleName: "ListHeading" },
          { styleName: "ListHeading" },
          { styleName: "ListHeading" },
        ],
        textFrameIds: ["tf1", "tf2"],
      },
    ];
    const pageData: PageData = {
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
          width: 40,
          height: 6,
          children: { type: "text-frame", id: "tf1", content: "" },
        },
        {
          type: "frame",
          id: "f2",
          position: "absolute",
          left: 50,
          top: 0,
          width: 40,
          height: 40,
          children: { type: "text-frame", id: "tf2", content: "" },
        },
      ],
    };
    const doc = DocumentEngine.create(
      {
        id: "doc-named-thread",
        width: 120,
        height: 120,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.25 },
        textStyle: { fontFamily: "sans-serif", fontSize: 4 },
        styles,
        pages: [pageData],
        stories,
      },
      fontLoader,
      colorRegistry,
    );
    const page = PageEngine.create(pageData, fontLoader, colorRegistry);
    page.layout(pageData.children);
    doc.adoptPageEngines([page]);
    doc.layout();

    const e1 = getTextEngine(page, "tf1");
    const e2 = getTextEngine(page, "tf2");
    expect(e2.columnContents[0]!.map((l) => l.listMarker?.text).filter(Boolean)).toEqual(["2.", "3."]);

    stories[0]!.paragraphs = [
      { styleName: "ListHeading", paragraphStyle: { listStyle: { type: "decimal", level: 0, hierarchical: true, startAt: 5 } } },
      { styleName: "ListHeading" },
      { styleName: "ListHeading" },
    ];
    e1.paragraphs = stories[0]!.paragraphs;
    doc.layout();
    expect(e2.columnContents[0]!.map((l) => l.listMarker?.text).filter(Boolean)).toEqual(["6.", "7."]);
  });

  it("computes exact getEmptyLineCaretXMm for all markerAlign values when parts is empty", () => {
    for (const markerAlign of ["left", "center", "right"] as const) {
      const page = buildPageEngine([
        {
          type: "frame",
          id: `f-${markerAlign}`,
          position: "absolute",
          left: 0,
          top: 0,
          width: 9,
          height: 20,
          children: {
            type: "text-frame",
            id: `tf-${markerAlign}`,
            content: "",
            paragraphStyle: {
              textAlign: "left",
              listStyle: { type: "decimal", indentMm: 8, gapMm: 2, markerAlign },
            },
          },
        },
      ]);
      const engine = getTextEngine(page, `tf-${markerAlign}`);
      const line = engine.columnContents[0]![0]!;
      expect(line.parts).toHaveLength(0);
      expect(line.listMarker).toBeDefined();
      expect(engine.getEmptyLineCaretXMm(0, 0)).toBeCloseTo(8, 3);
    }
  });

  it("propagates in-place story paragraph mutations via relayoutThread even when editPs equals story length", () => {
    const fontLoader = FontLoaderEngineImpl.create();
    const colorRegistry = ColorRegistryEngineImpl.create();
    const stories: PageData["stories"] = [
      {
        id: "story-inplace",
        content: "첫째\n둘째\n셋째",
        paragraphs: [
          { paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", level: 0 } } },
          { paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", level: 0 } } },
          { paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", level: 0 } } },
        ],
        textFrameIds: ["tf1", "tf2"],
      },
    ];
    const pageData: PageData = {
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
          width: 40,
          height: 6,
          children: { type: "text-frame", id: "tf1", content: "" },
        },
        {
          type: "frame",
          id: "f2",
          position: "absolute",
          left: 50,
          top: 0,
          width: 40,
          height: 40,
          children: { type: "text-frame", id: "tf2", content: "" },
        },
      ],
    };
    const doc = DocumentEngine.create(
      {
        id: "doc-inplace-thread",
        width: 120,
        height: 120,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.25 },
        textStyle: { fontFamily: "sans-serif", fontSize: 4 },
        pages: [pageData],
        stories,
      },
      fontLoader,
      colorRegistry,
    );
    const page = PageEngine.create(pageData, fontLoader, colorRegistry);
    page.layout(pageData.children);
    doc.adoptPageEngines([page]);
    doc.layout();

    const e2 = getTextEngine(page, "tf2");
    expect(e2.columnContents[0]!.map((l) => l.listMarker?.text).filter(Boolean)).toEqual(["2.", "3."]);

    stories[0]!.paragraphs![0] = {
      paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", level: 0, startAt: 20 } },
    };
    const e1 = getTextEngine(page, "tf1");
    e1.paragraphs = stories[0]!.paragraphs;
    doc.relayoutThreads(new Set(["tf1"]));
    expect(e2.columnContents[0]!.map((l) => l.listMarker?.text).filter(Boolean)).toEqual(["21.", "22."]);
  });

  it("places listMarker before left segment when RIGHT_INDENT_TAB_CHAR is used on center/right-aligned list lines", () => {
    const page = buildPageEngine([
      {
        type: "frame",
        id: "f-tab",
        position: "absolute",
        left: 0,
        top: 0,
        width: 80,
        height: 40,
        children: {
          type: "text-frame",
          id: "tf-tab",
          content: "좌측\t우측",
          paragraphStyle: {
            textAlign: "right",
            listStyle: { type: "decimal", gapMm: 2 },
          },
        },
      },
    ]);
    const engine = getTextEngine(page, "tf-tab");
    const line = engine.columnContents[0]![0]!;
    const marker = line.listMarker!;
    const part = line.parts[0]!;
    expect(marker.x).toBeCloseTo(part.left, 3);
    expect(part.charOffsets![0]!).toBeCloseTo(marker.width + 2, 3);
    const lastIdx = part.charOffsets!.length - 1;
    const lastCharW = engine.getCharWidths(part.content[lastIdx]!, undefined).swidth;
    expect(part.left + part.charOffsets![lastIdx]! + lastCharW).toBeCloseTo(part.left + part.width, 3);
  });

  it("does not emit duplicate listMarker on cover lines when usableRegions is empty on the first line", () => {
    const page = buildPageEngine([
      {
        type: "frame",
        id: "f-cover-list",
        position: "absolute",
        left: 0,
        top: 0,
        width: 40,
        height: 40,
        children: {
          type: "text-frame",
          id: "tf-cover-list",
          content: "가나다",
          paragraphStyle: {
            textAlign: "left",
            listStyle: { type: "decimal", indentMm: 5, gapMm: 2 },
          },
        },
      },
      {
        type: "frame",
        id: "f-obstacle",
        position: "absolute",
        left: 7,
        top: 0,
        width: 33,
        height: 5,
        children: {
          type: "image",
          id: "img-obstacle",
          url: "test.png",
          dpi: 300,
        },
      },
    ]);
    const engine = getTextEngine(page, "tf-cover-list");
    const lines = engine.columnContents[0]!;
    const markerLines = lines.filter((l) => l.listMarker !== undefined);
    expect(markerLines.length).toBe(1);
    expect(markerLines[0]!.parts.length).toBeGreaterThan(0);
    expect(markerLines[0]!.listMarker!.text).toBe("1.");
  });
});
