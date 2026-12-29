import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  CMYKColorSet,
  DocumentData,
  FrameData,
  PageData,
  PrintColorSpec,
} from "@/types";
import { DEFAULT_FOOTNOTE_OPTIONS } from "@/types";
import { ColorRegistryEngineImpl } from "../color-registry-engine";
import { DocumentEngine } from "../document-engine";
import { PageEngine } from "../page-engine";
import { FontLoaderEngineImpl } from "../font-loader-engine";
import { normalizeDocumentData } from "../document-normalize";
import type { TextFrameEngine } from "../text-frame-engine";
import type { FrameEngine } from "../frame-engine";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FONT_BASE64 = readFileSync(
  resolve(__dirname, "../../../examples/fonts/KMIBMyoungjo.ttf"),
).toString("base64");

const ppm = 96 / 25.4;

const baseColors = (): CMYKColorSet => ({
  SpotA: {
    kind: "base",
    colorType: "spot",
    colorModel: "cmyk",
    cmyk: { c: 0, m: 255, y: 255, k: 0 },
    spotName: "PANTONE 185 C",
  },
  SpotB: {
    kind: "base",
    colorType: "spot",
    colorModel: "lab",
    lab: { l: 55, a: 70, b: 60 },
    cmyk: { c: 0, m: 160, y: 190, k: 0 },
    spotName: "SpotB Lab",
    inkType: "transparent",
    solidity: 0.65,
  },
  ProcessRed: { c: 255, m: 0, y: 0, k: 0 },
});

const makePage = (children: FrameData[], extra: Partial<PageData> = {}): PageData => ({
  id: "p1",
  pageNumber: 1,
  width: 210,
  height: 297,
  columns: 4,
  gap: 4,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: "sans-serif", fontSize: 4 },
  children,
  ...extra,
});

const makeDoc = (children: FrameData[], extra: Partial<DocumentData> = {}): DocumentData => ({
  id: "doc-1",
  width: 210,
  height: 297,
  columns: 4,
  gap: 4,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: "sans-serif", fontSize: 4 },
  colors: baseColors(),
  pages: [makePage(children)],
  ...extra,
});

const buildDocument = async (doc: DocumentData): Promise<DocumentEngine> => {
  const fonts = FontLoaderEngineImpl.create();
  await fonts.init([{ family: "sans-serif", base64Data: FONT_BASE64 }]);
  const colors = ColorRegistryEngineImpl.create();
  colors.init(doc.colors ?? {});
  const docEngine = DocumentEngine.create(doc, fonts, colors, ppm);
  const pageEngines = (doc.pages ?? []).map((page) => {
    const pe = PageEngine.create(page, fonts, colors, ppm);
    pe.layout(page.children ?? []);
    return pe;
  });
  docEngine.adoptPageEngines(pageEngines);
  docEngine.layout();
  return docEngine;
};

const framePrint = (
  docEngine: DocumentEngine,
  id: string,
) => docEngine.pageEngines[0]?.printPostData.find((item) => item.data.id === id);

describe("spot color engine wiring", () => {
  it("resolves 7-layer style tint/overprint inheritance into print colorSpec", async () => {
    const doc = makeDoc(
      [
        {
          type: "frame",
          id: "f-style",
          position: "absolute",
          left: 10,
          top: 10,
          width: 80,
          height: 40,
          children: {
            type: "text-frame",
            id: "tf-style",
            styleName: "SpotParagraph",
            content: [
              { content: "A", textInlineStyle: { colorOverprint: true } },
              { content: "B", textInlineStyle: { colorTint: 25, colorOverprint: false } },
            ],
            column: [80],
            gap: [],
          },
        },
      ],
      {
        styles: [
          {
            name: "SpotParagraph",
            textStyle: { color: "SpotA", colorTint: 60 },
          },
        ],
      },
    );
    const docEngine = await buildDocument(doc);
    const tfEngine = docEngine.pageEngines[0]?.collectVisibleTextFrameEngines()[0];
    if (!tfEngine) throw new Error("text frame engine missing");
    tfEngine.layoutText();

    const styleA = tfEngine.getEffectiveStyleAt(0);
    expect(styleA.colorTint).toBe(60);
    expect(styleA.colorOverprint).toBe(true);

    const post = framePrint(docEngine, "tf-style");
    const charA = post?.chars?.find((c) => c.char === "A");
    const charB = post?.chars?.find((c) => c.char === "B");
    expect(charA?.colorSpec).toEqual({
      kind: "spot",
      spotName: "PANTONE 185 C",
      tint: 60,
      alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
      overprint: true,
      overprintMode: 1,
    });
    expect(charB?.colorSpec).toEqual({
      kind: "spot",
      spotName: "PANTONE 185 C",
      tint: 25,
      alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
      overprint: false,
    });
  });

  it("invalidates incremental style/deco caches after same-name Lab change via refreshStyleResources", async () => {
    const doc = makeDoc([
      {
        type: "frame",
        id: "f-lab",
        position: "absolute",
        left: 10,
        top: 10,
        width: 100,
        height: 40,
        children: {
          type: "text-frame",
          id: "tf-lab",
          content: "AB",
          column: [100],
          gap: [],
          textStyle: {
            color: "SpotB",
            colorTint: 50,
            underline: true,
            underlineColor: "SpotB",
            underlineColorTint: 70,
            underlineColorOverprint: true,
          },
        },
      },
    ]);
    const fonts = FontLoaderEngineImpl.create();
    await fonts.init([{ family: "sans-serif", base64Data: FONT_BASE64 }]);
    const colors = ColorRegistryEngineImpl.create();
    colors.init(doc.colors ?? {});
    const docEngine = DocumentEngine.create(doc, fonts, colors, ppm);
    const pe = PageEngine.create(doc.pages![0]!, fonts, colors, ppm);
    pe.layout(doc.pages![0]!.children ?? []);
    docEngine.adoptPageEngines([pe]);
    docEngine.layout();

    const tfEngine = pe.collectVisibleTextFrameEngines()[0];
    if (!tfEngine) throw new Error("text frame engine missing");
    const oldSpec = tfEngine.printPostData[0]?.chars?.[0]?.colorSpec;
    const oldDecoColor = tfEngine.columnContents[0]?.[0]?.parts[0]?.decorationRects?.[0]?.color;
    expect(oldSpec).toMatchObject({
      kind: "spot",
      alternate: { model: "lab", lab: { l: 55, a: 70, b: 60 } },
    });
    expect(oldDecoColor).toBe(colors.getCSSColor("SpotB", 70));

    const nextColors: CMYKColorSet = {
      ...baseColors(),
      SpotB: {
        kind: "base",
        colorType: "spot",
        colorModel: "lab",
        lab: { l: 40, a: 20, b: -30 },
        cmyk: { c: 80, m: 40, y: 0, k: 0 },
        spotName: "SpotB Lab",
      },
    };
    colors.init(nextColors);
    tfEngine.refreshStyleResources();

    const newHex = colors.getCSSColor("SpotB", 70);
    expect(newHex).not.toBe(oldDecoColor);
    const newDeco = tfEngine.columnContents[0]?.[0]?.parts[0]?.decorationRects?.[0];
    expect(newDeco?.color).toBe(newHex);
    expect(newDeco?.colorTint).toBe(70);
    expect(newDeco?.colorOverprint).toBe(true);
    expect(tfEngine.drawList.decos[0]).toMatchObject({
      colorName: "SpotB",
      colorTint: 70,
      colorOverprint: true,
    });

    const newSpec = tfEngine.printPostData[0]?.chars?.[0]?.colorSpec;
    expect(newSpec).toMatchObject({
      kind: "spot",
      spotName: "SpotB Lab",
      tint: 50,
      alternate: { model: "lab", lab: { l: 40, a: 20, b: -30 } },
    });
  });

  it("emits accurate PrintColorSpec for frame/line/text/table/image and decoration targets", async () => {
    const doc = makeDoc(
      [
        {
          type: "frame",
          id: "f-bg",
          position: "absolute",
          left: 0,
          top: 0,
          width: 50,
          height: 20,
          backgroundColor: "SpotA",
          backgroundTint: 50,
          backgroundOverprint: true,
          borderColor: "SpotB",
          borderTint: 40,
          borderOverprint: true,
          borderTopWidth: 0.2,
          borderStyle: "solid",
        },
        {
          type: "frame",
          id: "f-none",
          position: "absolute",
          left: 60,
          top: 0,
          width: 30,
          height: 20,
          backgroundColor: "[None]",
        },
        {
          type: "frame",
          id: "f-line",
          position: "absolute",
          left: 0,
          top: 30,
          width: 40,
          height: 0.5,
          shape: "line",
          lineStyle: { strokeColor: "SpotA", strokeTint: 70, strokeOverprint: true, strokeWidth: 0.5 },
        },
        {
          type: "frame",
          id: "f-text",
          position: "absolute",
          left: 0,
          top: 40,
          width: 100,
          height: 40,
          children: {
            type: "text-frame",
            id: "tf-1",
            content: [
              "A",
              {
                content: "B",
                textInlineStyle: { color: "SpotB", colorTint: 30, colorOverprint: true },
              },
            ],
            column: [40, 40],
            gap: [4],
            textStyle: {
              color: "SpotA",
              colorTint: 80,
              underline: true,
              underlineColor: "SpotB",
              underlineColorTint: 90,
              underlineColorOverprint: true,
              outline: 0.1,
              outlineColor: "SpotA",
              outlineColorTint: 60,
              outlineColorOverprint: false,
            },
            columnRule: { width: 0.5, color: "SpotA", tint: 65, overprint: true },
          },
        },
        {
          type: "frame",
          id: "f-table",
          position: "absolute",
          left: 0,
          top: 90,
          width: 100,
          height: 30,
          children: {
            type: "table",
            id: "table-1",
            colWidths: [100],
            borders: {
              h: [[{ width: 0.1, color: "SpotA", tint: 35, overprint: true, style: "solid" }]],
              v: [[{ width: 0.1, color: "SpotB", tint: 45, overprint: true, style: "solid" }]],
            },
            children: [
              {
                type: "tr",
                id: "tr-1",
                height: 20,
                children: [
                  {
                    type: "td",
                    id: "td-1",
                    backgroundColor: "SpotA",
                    backgroundTint: 55,
                    backgroundOverprint: true,
                    diagonals: ["tl-br"],
                    diagonalColor: "SpotB",
                    diagonalTint: 25,
                    diagonalOverprint: true,
                    children: [],
                  },
                ],
              },
            ],
          },
        },
        {
          type: "frame",
          id: "f-image",
          position: "absolute",
          left: 120,
          top: 0,
          width: 50,
          height: 30,
          children: {
            type: "image",
            id: "img-1",
            dpi: 300,
            url: "img.png",
            colorizeColor: "SpotA",
            colorizeTint: 40,
            colorizeOverprint: true,
            placedSpotInks: [
              {
                spotName: "PANTONE 185 C",
                alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
                sourceFormat: "pdf",
              },
            ],
          },
        },
      ],
      {
        inkManager: { overprintBlack100: true, defaultOverprintMode: 1 },
      },
    );
    const docEngine = await buildDocument(doc);

    const bgPost = framePrint(docEngine, "f-bg");
    expect(bgPost?.backgroundColorSpec).toEqual<PrintColorSpec>({
      kind: "spot",
      spotName: "PANTONE 185 C",
      tint: 50,
      alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
      overprint: true,
      overprintMode: 1,
    });
    expect(bgPost?.colorSpec).toEqual<PrintColorSpec>({
      kind: "spot",
      spotName: "SpotB Lab",
      tint: 40,
      alternate: {
        model: "lab",
        lab: { l: 55, a: 70, b: 60 },
        fallbackCmyk: { c: 0, m: 160, y: 190, k: 0 },
      },
      inkType: "transparent",
      solidity: 0.65,
      overprint: true,
      overprintMode: 1,
    });

    expect(framePrint(docEngine, "f-none")?.backgroundColorSpec).toEqual<PrintColorSpec>({
      kind: "none",
    });

    expect(framePrint(docEngine, "f-line")?.colorSpec).toEqual<PrintColorSpec>({
      kind: "spot",
      spotName: "PANTONE 185 C",
      tint: 70,
      alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
      overprint: true,
      overprintMode: 1,
    });

    const textPost = framePrint(docEngine, "tf-1");
    const charA = textPost?.chars?.find((c) => c.char === "A");
    const charB = textPost?.chars?.find((c) => c.char === "B");
    expect(charA?.colorSpec).toEqual<PrintColorSpec>({
      kind: "spot",
      spotName: "PANTONE 185 C",
      tint: 80,
      alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
    });
    expect(charA?.outlineColorSpec).toEqual<PrintColorSpec>({
      kind: "spot",
      spotName: "PANTONE 185 C",
      tint: 60,
      alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
      overprint: false,
    });
    expect(charB?.colorSpec).toEqual<PrintColorSpec>({
      kind: "spot",
      spotName: "SpotB Lab",
      tint: 30,
      alternate: {
        model: "lab",
        lab: { l: 55, a: 70, b: 60 },
        fallbackCmyk: { c: 0, m: 160, y: 190, k: 0 },
      },
      inkType: "transparent",
      solidity: 0.65,
      overprint: true,
      overprintMode: 1,
    });
    expect(textPost?.decorations?.[0]?.colorSpec).toEqual<PrintColorSpec>({
      kind: "spot",
      spotName: "SpotB Lab",
      tint: 90,
      alternate: {
        model: "lab",
        lab: { l: 55, a: 70, b: 60 },
        fallbackCmyk: { c: 0, m: 160, y: 190, k: 0 },
      },
      inkType: "transparent",
      solidity: 0.65,
      overprint: true,
      overprintMode: 1,
    });
    expect(textPost?.columnRules?.[0]?.colorSpec).toEqual<PrintColorSpec>({
      kind: "spot",
      spotName: "PANTONE 185 C",
      tint: 65,
      alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
      overprint: true,
      overprintMode: 1,
    });

    const pagePost = docEngine.pageEngines[0]?.printPostData ?? [];
    const tablePost = pagePost.find((item) => item.data.type === "table");
    expect(tablePost?.borderEdges?.find((e) => e.direction === "horizontal")?.colorSpec).toEqual<PrintColorSpec>({
      kind: "spot",
      spotName: "PANTONE 185 C",
      tint: 35,
      alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
      overprint: true,
      overprintMode: 1,
    });
    expect(tablePost?.borderEdges?.find((e) => e.direction === "vertical")?.colorSpec).toEqual<PrintColorSpec>({
      kind: "spot",
      spotName: "SpotB Lab",
      tint: 45,
      alternate: {
        model: "lab",
        lab: { l: 55, a: 70, b: 60 },
        fallbackCmyk: { c: 0, m: 160, y: 190, k: 0 },
      },
      inkType: "transparent",
      solidity: 0.65,
      overprint: true,
      overprintMode: 1,
    });

    const tdPost = pagePost.find((item) => item.data.type === "td");
    expect(tdPost?.backgroundColorSpec).toEqual<PrintColorSpec>({
      kind: "spot",
      spotName: "PANTONE 185 C",
      tint: 55,
      alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
      overprint: true,
      overprintMode: 1,
    });
    expect(tdPost?.diagonals?.[0]?.colorSpec).toEqual<PrintColorSpec>({
      kind: "spot",
      spotName: "SpotB Lab",
      tint: 25,
      alternate: {
        model: "lab",
        lab: { l: 55, a: 70, b: 60 },
        fallbackCmyk: { c: 0, m: 160, y: 190, k: 0 },
      },
      inkType: "transparent",
      solidity: 0.65,
      overprint: true,
      overprintMode: 1,
    });

    const imagePost = pagePost.find((item) => item.data.type === "image");
    expect(imagePost?.colorizeColorSpec).toEqual<PrintColorSpec>({
      kind: "spot",
      spotName: "PANTONE 185 C",
      tint: 40,
      alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
      overprint: true,
      overprintMode: 1,
    });
    expect(imagePost?.placedSpotInks?.[0]?.spotName).toBe("PANTONE 185 C");
    expect(imagePost?.data.type === "image" && imagePost.data.colorizeColor).toBe("SpotA");
  });

  it("emits footnote rule colorSpec from document-level footnote options", async () => {
    const tfFrame: FrameData = {
      type: "frame",
      id: "f-fn",
      position: "absolute",
      left: 10,
      top: 10,
      width: 80,
      height: 60,
      children: {
        type: "text-frame",
        id: "tf-fn",
        content: ["body", { content: "\uE000", footnoteId: "fn-1" }],
        column: [80],
        gap: [],
      },
    };
    const doc = makeDoc([tfFrame], {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.4 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [tfFrame],
        },
      ],
      footnotes: [{ id: "fn-1", content: ["각주 설명"] }],
      footnoteOptions: {
        ...DEFAULT_FOOTNOTE_OPTIONS,
        spanFootnotesAcrossColumns: false,
        ruleAbove: {
          ...DEFAULT_FOOTNOTE_OPTIONS.ruleAbove,
          color: "SpotA",
          tint: 45,
          overprint: true,
        },
      },
    });
    doc.textStyle = { fontFamily: "sans-serif", fontSize: 4 };
    doc.paragraphStyle = { lineGap: 1.4 };
    const docEngine = await buildDocument(doc);
    const tfPost = docEngine.pageEngines[0]?.printPostData.find((item) => item.data.id === "tf-fn");
    expect(tfPost?.footnoteRules?.[0]).toMatchObject({
      colorSpec: {
        kind: "spot",
        spotName: "PANTONE 185 C",
        tint: 45,
        overprint: true,
      },
    });
    // WU-14-19: canvas runStyle carries declared textStyle for body and an
    // explicit declared fallback layer for footnote glyphs.
    const tfEngine = docEngine.pageEngines[0]
      ?.collectVisibleTextFrameEngines()
      .find((engine) => engine.data.id === "tf-fn");
    if (!tfEngine) throw new Error("tf-fn engine missing");
    const fnChar = tfEngine.drawList.chars.find(
      (cmd) => cmd.runStyle.textFrame.fallbackTextStyle !== undefined,
    );
    expect(fnChar?.runStyle.textFrame.fallbackTextStyle).toEqual(tfEngine.declaredTextStyle);
    const bodyChar = tfEngine.drawList.chars.find(
      (cmd) => cmd.runStyle.textFrame.fallbackTextStyle === undefined,
    );
    expect(bodyChar?.runStyle.textFrame.textStyle).toEqual(tfEngine.declaredTextStyle);
  });

  it("auto-overprints [Black] 100% text in printPostData", async () => {
    const doc = makeDoc(
      [
        {
          type: "frame",
          id: "f-k",
          position: "absolute",
          left: 10,
          top: 10,
          width: 80,
          height: 30,
          children: {
            type: "text-frame",
            id: "tf-k",
            content: "K",
            column: [80],
            gap: [],
            textStyle: { color: "[Black]", colorTint: 100 },
          },
        },
      ],
      { inkManager: { overprintBlack100: true, defaultOverprintMode: 1 } },
    );
    const docEngine = await buildDocument(doc);
    const char = framePrint(docEngine, "tf-k")?.chars?.[0];
    expect(char?.colorSpec).toEqual<PrintColorSpec>({
      kind: "process",
      cmyk: { c: 0, m: 0, y: 0, k: 255 },
      overprint: true,
      overprintMode: 1,
    });
  });

  it("normalizes fill/defaults while preserving explicit knockout and inherited tint overrides", async () => {
    const doc = makeDoc(
      [
        {
          type: "frame",
          id: "f-clean",
          position: "absolute",
          left: 0,
          top: 0,
          width: 100,
          height: 50,
          backgroundColor: "SpotA",
          backgroundTint: 100,
          backgroundOverprint: false,
          borderColor: "SpotA",
          borderTint: 50,
          borderOverprint: true,
          children: {
            type: "text-frame",
            id: "tf-clean",
            content: [
              {
                content: "A",
                textInlineStyle: { color: "SpotA", colorTint: 100, colorOverprint: false },
              },
            ],
            column: [100],
            gap: [],
            textStyle: { color: "SpotA", colorTint: 100, colorOverprint: false },
            columnRule: { width: 0.5, color: "SpotA", tint: 100, overprint: false },
          },
        },
        {
          type: "frame",
          id: "f-img",
          position: "absolute",
          left: 0,
          top: 60,
          width: 50,
          height: 30,
          children: {
            type: "image",
            id: "img-clean",
            dpi: 300,
            url: "a.png",
            colorizeColor: "SpotA",
            colorizeTint: 100,
            colorizeOverprint: false,
            placedSpotInks: [],
          },
        },
      ],
      {
        textStyle: { fontFamily: "sans-serif", fontSize: 4, color: "SpotA", colorTint: 100, colorOverprint: false },
        footnoteOptions: {
          ...DEFAULT_FOOTNOTE_OPTIONS,
          ruleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.ruleAbove, tint: 100, overprint: false },
        },
        mixedInkGroups: [],
        inkManager: { overprintBlack100: true },
      },
    );
    const normalized = normalizeDocumentData(doc);
    const json = JSON.stringify(normalized);
    expect(json).toContain('"colorTint"');
    expect(json).not.toContain('"backgroundTint"');
    expect(json).not.toContain('"colorizeTint"');
    expect(json).not.toContain('"placedSpotInks"');
    expect(json).not.toContain('"mixedInkGroups"');
    const frame = normalized.pages?.[0]?.children?.[0];
    expect(frame?.borderTint).toBe(50);
    expect(frame?.borderOverprint).toBe(true);
    expect(frame?.backgroundTint).toBeUndefined();
    expect(frame?.backgroundOverprint).toBe(false);
    const tf = frame?.children;
    if (!tf || Array.isArray(tf) || tf.type !== "text-frame") throw new Error("expected text-frame");
    expect(tf.textStyle?.colorTint).toBe(100);
    expect(tf.textStyle?.colorOverprint).toBe(false);
    const inline = Array.isArray(tf.content) ? tf.content[0] : undefined;
    if (typeof inline !== "object" || inline === null) throw new Error("expected inline run");
    expect(inline.textInlineStyle?.colorTint).toBe(100);
    expect(inline.textInlineStyle?.colorOverprint).toBe(false);
    expect(tf.columnRule?.tint).toBeUndefined();
    expect(tf.columnRule?.overprint).toBe(false);
    expect(normalized.textStyle.colorTint).toBeUndefined();
    expect(normalized.textStyle.colorOverprint).toBe(false);
    expect(normalized.footnoteOptions?.ruleAbove.tint).toBeUndefined();
    expect(normalized.footnoteOptions?.ruleAbove.overprint).toBe(false);
    const imageFrame = normalized.pages?.[0]?.children?.[1];
    const image = imageFrame?.children;
    if (!image || Array.isArray(image) || image.type !== "image") throw new Error("expected image");
    expect(image.colorizeTint).toBeUndefined();
    expect(image.colorizeOverprint).toBe(false);
    expect(image.placedSpotInks).toBeUndefined();
    expect(normalized.inkManager).toEqual({ overprintBlack100: true });

    // 기존 CMYK 문서(추가 키 없음)는 정규화 후 byte-identical
    const legacy: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: { color: "K100" },
      colors: { K100: { c: 0, m: 0, y: 0, k: 255 } },
      pages: [makePage([], { width: 100, height: 100, columns: 1, gap: 0 })],
    };
    const expectedLegacy = JSON.stringify({
      ...legacy,
      pageStart: "right",
      spreadPages: 1,
    });
    const normalizedLegacy = normalizeDocumentData(legacy);
    expect(JSON.stringify(normalizedLegacy)).toBe(expectedLegacy);
    expect(normalizedLegacy.colors?.K100).toEqual({ c: 0, m: 0, y: 0, k: 255 });
    expect(JSON.stringify(normalizedLegacy)).not.toContain('"kind"');
    expect(JSON.stringify(normalizedLegacy)).not.toContain('"tint"');
  });

  it("preserves explicit [Black] 100% knockout across normalizeDocumentData and printPostData", async () => {
    const frames: FrameData[] = [
      {
        type: "frame",
        id: "f-k-text",
        position: "absolute",
        left: 10,
        top: 10,
        width: 80,
        height: 30,
        children: {
          type: "text-frame",
          id: "tf-k-text",
          content: "K",
          column: [80],
          gap: [],
          textStyle: { color: "[Black]", colorTint: 100, colorOverprint: false },
        },
      },
      {
        type: "frame",
        id: "f-k-border",
        position: "absolute",
        left: 10,
        top: 45,
        width: 40,
        height: 20,
        borderColor: "[Black]",
        borderTopWidth: 0.2,
        borderStyle: "solid",
        borderOverprint: false,
      },
      {
        type: "frame",
        id: "f-k-line",
        position: "absolute",
        left: 60,
        top: 45,
        width: 40,
        height: 0.5,
        shape: "line",
        lineStyle: { strokeColor: "[Black]", strokeWidth: 0.5, strokeOverprint: false },
      },
      {
        type: "frame",
        id: "f-k-table",
        position: "absolute",
        left: 10,
        top: 70,
        width: 100,
        height: 30,
        children: {
          type: "table",
          id: "table-k",
          colWidths: [100],
          borders: {
            h: [
              [{ width: 0.1, color: "[Black]", overprint: false, style: "solid" }],
              [{ width: 0.1, color: "[Black]", overprint: false, style: "solid" }],
            ],
            v: [[
              { width: 0.1, color: "[Black]", overprint: false, style: "solid" },
              { width: 0.1, color: "[Black]", overprint: false, style: "solid" },
            ]],
          },
          children: [{
            type: "tr",
            id: "tr-k",
            height: 20,
            children: [{
              type: "td",
              id: "td-k",
              diagonals: ["tl-br"],
              diagonalColor: "[Black]",
              diagonalWidth: 0.1,
              diagonalOverprint: false,
              children: [],
            }],
          }],
        },
      },
      {
        type: "frame",
        id: "f-k-column",
        position: "absolute",
        left: 10,
        top: 105,
        width: 100,
        height: 25,
        children: {
          type: "text-frame",
          id: "tf-k-column",
          content: "AB",
          column: [40, 40],
          gap: [4],
          columnRule: { width: 0.5, color: "[Black]", overprint: false },
        },
      },
      {
        type: "frame",
        id: "f-k-footnote",
        position: "absolute",
        left: 10,
        top: 135,
        width: 80,
        height: 60,
        children: {
          type: "text-frame",
          id: "tf-k-footnote",
          content: ["body", { content: "\uE000", footnoteId: "fn-k" }],
          column: [80],
          gap: [],
        },
      },
    ];
    const doc = makeDoc(frames, {
      inkManager: { overprintBlack100: true, defaultOverprintMode: 1 },
      pages: [makePage(frames, { columns: 1, gap: 0 })],
      footnotes: [{ id: "fn-k", content: ["각주"] }],
      footnoteOptions: {
        ...DEFAULT_FOOTNOTE_OPTIONS,
        spanFootnotesAcrossColumns: false,
        ruleAbove: {
          ...DEFAULT_FOOTNOTE_OPTIONS.ruleAbove,
          color: "[Black]",
          overprint: false,
        },
      },
    });
    const normalized = normalizeDocumentData(doc);
    const normalizedFrame = (id: string) => normalized.pages?.[0]?.children?.find((f) => f.id === id);
    expect(normalizedFrame("f-k-border")?.borderOverprint).toBe(false);
    expect(normalizedFrame("f-k-line")?.lineStyle?.strokeOverprint).toBe(false);

    const table = normalizedFrame("f-k-table")?.children;
    if (!table || Array.isArray(table) || table.type !== "table") throw new Error("expected table");
    expect(table.borders?.h?.[0]?.[0]?.overprint).toBe(false);
    expect(table.borders?.v?.[0]?.[0]?.overprint).toBe(false);
    expect(table.children?.[0]?.children?.[0]?.diagonalOverprint).toBe(false);

    const columnFrame = normalizedFrame("f-k-column")?.children;
    if (!columnFrame || Array.isArray(columnFrame) || columnFrame.type !== "text-frame") {
      throw new Error("expected column text-frame");
    }
    expect(columnFrame.columnRule?.overprint).toBe(false);

    const textFrame = normalizedFrame("f-k-text")?.children;
    if (!textFrame || Array.isArray(textFrame) || textFrame.type !== "text-frame") {
      throw new Error("expected text-frame");
    }
    expect(textFrame.textStyle?.colorOverprint).toBe(false);
    expect(normalized.footnoteOptions?.ruleAbove.overprint).toBe(false);

    const docEngine = await buildDocument(normalized);
    const knockoutSpec = { kind: "process", cmyk: { c: 0, m: 0, y: 0, k: 255 }, overprint: false };
    expect(framePrint(docEngine, "tf-k-text")?.chars?.[0]?.colorSpec).toEqual(knockoutSpec);
    expect(framePrint(docEngine, "f-k-border")?.colorSpec).toEqual(knockoutSpec);
    expect(framePrint(docEngine, "f-k-line")?.colorSpec).toEqual(knockoutSpec);
    expect(framePrint(docEngine, "tf-k-column")?.columnRules?.[0]?.colorSpec).toEqual(knockoutSpec);
    expect(framePrint(docEngine, "tf-k-footnote")?.footnoteRules?.[0]?.colorSpec).toEqual(knockoutSpec);

    const pagePost = docEngine.pageEngines[0]?.printPostData ?? [];
    const tablePost = pagePost.find((item) => item.data.type === "table");
    expect(tablePost?.borderEdges?.length).toBeGreaterThan(0);
    for (const edge of tablePost?.borderEdges ?? []) {
      expect(edge.colorSpec).toEqual(knockoutSpec);
    }
    const tdPost = pagePost.find((item) => item.data.type === "td");
    expect(tdPost?.diagonals?.[0]?.colorSpec).toEqual(knockoutSpec);
  });

  it("preserves inline tint 100 / overprint false overrides beneath a paragraph style", async () => {
    const doc = makeDoc([
      {
        type: "frame",
        id: "f-override",
        position: "absolute",
        left: 10,
        top: 10,
        width: 80,
        height: 30,
        children: {
          type: "text-frame",
          id: "tf-override",
          paragraphs: [{ textStyle: { colorTint: 50, colorOverprint: true } }],
          content: [{
            content: "B",
            textInlineStyle: { color: "SpotA", colorTint: 100, colorOverprint: false },
          }],
          column: [80],
          gap: [],
        },
      },
    ]);
    const normalized = normalizeDocumentData(doc);
    const frame = normalized.pages?.[0]?.children?.[0];
    const tf = frame?.children;
    if (!tf || Array.isArray(tf) || tf.type !== "text-frame") throw new Error("expected text-frame");
    expect(tf.paragraphs?.[0]?.textStyle?.colorTint).toBe(50);
    expect(tf.paragraphs?.[0]?.textStyle?.colorOverprint).toBe(true);
    const inline = Array.isArray(tf.content) ? tf.content[0] : undefined;
    if (typeof inline !== "object" || inline === null) throw new Error("expected inline run");
    expect(inline.textInlineStyle?.colorTint).toBe(100);
    expect(inline.textInlineStyle?.colorOverprint).toBe(false);

    const docEngine = await buildDocument(normalized);
    const charB = framePrint(docEngine, "tf-override")?.chars?.find((c) => c.char === "B");
    expect(charB?.colorSpec).toEqual({
      kind: "spot",
      spotName: "PANTONE 185 C",
      tint: 100,
      alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
      overprint: false,
    });
  });

  it("extractData omits frame/image tint defaults but keeps non-defaults", async () => {
    const doc = makeDoc([
      {
        type: "frame",
        id: "f-defaults",
        position: "absolute",
        left: 0,
        top: 0,
        width: 40,
        height: 20,
        backgroundTint: 100,
        backgroundOverprint: false,
      },
      {
        type: "frame",
        id: "f-keep",
        position: "absolute",
        left: 50,
        top: 0,
        width: 40,
        height: 20,
        backgroundTint: 30,
        backgroundOverprint: true,
      },
    ]);
    const docEngine = await buildDocument(doc);
    const fDefaults = docEngine.pageEngines[0]?.findFrameEngineById("f-defaults") as FrameEngine | undefined;
    const fKeep = docEngine.pageEngines[0]?.findFrameEngineById("f-keep") as FrameEngine | undefined;
    expect("backgroundTint" in (fDefaults?.extractData ?? {})).toBe(false);
    expect(fDefaults?.extractData.backgroundOverprint).toBe(false);
    expect(fKeep?.extractData.backgroundTint).toBe(30);
    expect(fKeep?.extractData.backgroundOverprint).toBe(true);
  });

  it("preserves explicit boolean fill overprints and drops undefined or non-boolean values", () => {
    const doc = makeDoc([
      {
        type: "frame",
        id: "f-overprint-false",
        position: "absolute",
        left: 0,
        top: 0,
        width: 50,
        height: 20,
        backgroundColor: "SpotA",
        backgroundOverprint: false,
        borderOverprint: false,
        children: {
          type: "image",
          id: "img-overprint-false",
          dpi: 300,
          url: "a.png",
          colorizeColor: "SpotA",
          colorizeOverprint: false,
        },
      },
      {
        type: "frame",
        id: "f-overprint-nonboolean",
        position: "absolute",
        left: 0,
        top: 30,
        width: 50,
        height: 20,
        backgroundOverprint: "false" as unknown as boolean,
        borderOverprint: 0 as unknown as boolean,
        children: {
          type: "image",
          id: "img-overprint-nonboolean",
          dpi: 300,
          url: "b.png",
          colorizeColor: "SpotA",
          colorizeOverprint: 1 as unknown as boolean,
        },
      },
      {
        type: "frame",
        id: "f-table-overprint-false",
        position: "absolute",
        left: 0,
        top: 60,
        width: 50,
        height: 20,
        children: {
          type: "table",
          id: "t-overprint-false",
          colWidths: [50],
          children: [{
            type: "tr",
            id: "tr-overprint-false",
            height: 20,
            children: [{
              type: "td",
              id: "td-overprint-false",
              backgroundColor: "SpotA",
              backgroundOverprint: false,
              diagonalColor: "SpotA",
              diagonalOverprint: false,
              children: [],
            }],
          }],
        },
      },
    ]);
    const normalized = normalizeDocumentData(doc);
    const [falseFrame, nonBooleanFrame, tableFrame] = normalized.pages?.[0]?.children ?? [];
    expect(falseFrame?.backgroundOverprint).toBe(false);
    expect(falseFrame?.borderOverprint).toBe(false);
    const falseImage = falseFrame?.children;
    if (!falseImage || Array.isArray(falseImage) || falseImage.type !== "image") {
      throw new Error("expected image child");
    }
    expect(falseImage.colorizeOverprint).toBe(false);

    expect("backgroundOverprint" in (nonBooleanFrame ?? {})).toBe(false);
    expect("borderOverprint" in (nonBooleanFrame ?? {})).toBe(false);
    const nonBooleanImage = nonBooleanFrame?.children;
    if (!nonBooleanImage || Array.isArray(nonBooleanImage) || nonBooleanImage.type !== "image") {
      throw new Error("expected non-boolean image child");
    }
    expect("colorizeOverprint" in nonBooleanImage).toBe(false);

    const table = tableFrame?.children;
    if (!table || Array.isArray(table) || table.type !== "table") {
      throw new Error("expected table child");
    }
    const cell = table.children?.[0]?.children?.[0];
    expect(cell?.backgroundOverprint).toBe(false);
    expect(cell?.diagonalOverprint).toBe(false);
  });
});

describe("text decoration and outline color isolation (WU-P8-08)", () => {
  it("does not leak body tint/overprint to explicit outline/underline colors and restores effective outlineColor", async () => {
    const colors: CMYKColorSet = {
      ...baseColors(),
      SpotGold: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 30, y: 80, k: 0 },
        spotName: "PANTONE 871 C",
      },
    };
    const doc = makeDoc(
      [
        {
          type: "frame",
          id: "f-explicit",
          position: "absolute",
          left: 0,
          top: 0,
          width: 80,
          height: 40,
          children: {
            type: "text-frame",
            id: "tf-explicit",
            content: "A",
            column: [80],
            gap: [],
            textStyle: {
              color: "SpotA",
              colorTint: 30,
              colorOverprint: true,
              underline: true,
              underlineColor: "SpotGold",
              outline: 0.2,
              outlineColor: "SpotGold",
            },
          },
        },
        {
          type: "frame",
          id: "f-inherit",
          position: "absolute",
          left: 0,
          top: 50,
          width: 80,
          height: 40,
          children: {
            type: "text-frame",
            id: "tf-inherit",
            content: "B",
            column: [80],
            gap: [],
            textStyle: {
              color: "SpotA",
              colorTint: 30,
              colorOverprint: true,
              underline: true,
              outline: 0.2,
            },
          },
        },
      ],
      { colors },
    );
    const docEngine = await buildDocument(doc);

    const explicitPost = framePrint(docEngine, "tf-explicit");
    const explicitChar = explicitPost?.chars?.find((c) => c.char === "A");
    const goldSpec: PrintColorSpec = {
      kind: "spot",
      spotName: "PANTONE 871 C",
      tint: 100,
      alternate: { model: "cmyk", cmyk: { c: 0, m: 30, y: 80, k: 0 } },
    };
    expect(explicitChar?.outlineColorSpec).toEqual(goldSpec);
    expect(explicitChar?.outlineColorSpec && "overprint" in explicitChar.outlineColorSpec).toBe(false);
    expect(explicitPost?.decorations?.[0]?.colorSpec).toEqual(goldSpec);
    expect(
      explicitPost?.decorations?.[0]?.colorSpec &&
        "overprint" in explicitPost.decorations[0].colorSpec,
    ).toBe(false);

    const inheritPost = framePrint(docEngine, "tf-inherit");
    const inheritChar = inheritPost?.chars?.find((c) => c.char === "B");
    const inheritedSpec: PrintColorSpec = {
      kind: "spot",
      spotName: "PANTONE 185 C",
      tint: 30,
      alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
      overprint: true,
      overprintMode: 1,
    };
    expect(inheritChar?.outlineColorSpec).toEqual(inheritedSpec);
    expect(inheritPost?.decorations?.[0]?.colorSpec).toEqual(inheritedSpec);

    const tfEngine = docEngine.pageEngines[0]
      ?.collectVisibleTextFrameEngines()
      .find((engine) => engine.data.id === "tf-explicit");
    if (!tfEngine) throw new Error("tf-explicit engine missing");
    const cssRegistry = ColorRegistryEngineImpl.create();
    cssRegistry.init(colors);
    const expectedStroke = `0.8mm ${cssRegistry.getCSSColor("SpotGold", 100)}`;
    expect(tfEngine.genCharStyle("A").webkitTextStroke).toBe(expectedStroke);
    expect(tfEngine.genCharStyleFlat("A").webkitTextStroke).toBe(expectedStroke);
  });
});

describe("text outline thickness inheritance (WU-13.2-03)", () => {
  it("resolves outline thickness from inherit layer and isolates inline outline:0 cache entries", async () => {
    const fontLoader = FontLoaderEngineImpl.create();
    await fontLoader.init([{ family: "sans-serif", base64Data: FONT_BASE64 }]);
    const colorRegistry = ColorRegistryEngineImpl.create();
    colorRegistry.init(baseColors());
    const frame = {
      type: "frame" as const,
      id: "f-outline-inherit",
      position: "absolute" as const,
      left: 0,
      top: 0,
      width: 80,
      height: 40,
      children: {
        type: "text-frame" as const,
        id: "tf-outline-inherit",
        content: "A",
        textStyle: {},
      },
    };
    const page = PageEngine.create(
      {
        width: 120,
        height: 120,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1.25 },
        textStyle: {
          fontFamily: "sans-serif",
          fontSize: 4,
          outline: 0.05,
          outlineColor: "SpotA",
        },
        children: [frame],
      },
      fontLoader,
      colorRegistry,
    );
    page.layout([frame]);
    const engine = page.findEngineById("tf-outline-inherit") as TextFrameEngine;
    const expectedStroke = `0.2mm ${colorRegistry.getCSSColor("SpotA", 100)}`;

    expect(engine.genCharStyle("A", undefined, 4).webkitTextStroke).toBe(expectedStroke);
    expect(engine.genCharStyleFlat("A", undefined, 4).webkitTextStroke).toBe(expectedStroke);

    expect(engine.genCharStyle("A", { outline: 0 }, 4).webkitTextStroke).toBeUndefined();
    expect(engine.genCharStyleFlat("A", { outline: 0 }, 4).webkitTextStroke).toBeUndefined();

    expect(engine.genCharStyle("A", undefined, 4).webkitTextStroke).toBe(expectedStroke);
    expect(engine.genCharStyleFlat("A", undefined, 4).webkitTextStroke).toBe(expectedStroke);
  });
});

describe("image colorizeColor empty guard (WU-P8-09)", () => {
  it("does not resolve a colorizeColorSpec for an empty colorizeColor", async () => {
    const doc = makeDoc([
      {
        type: "frame",
        id: "f-empty-colorize",
        position: "absolute",
        left: 0,
        top: 0,
        width: 40,
        height: 30,
        children: {
          type: "image",
          id: "img-empty-colorize",
          dpi: 300,
          url: "empty.png",
          colorizeColor: "",
        },
      },
    ]);
    const docEngine = await buildDocument(doc);
    const imagePost = docEngine.pageEngines[0]?.printPostData.find(
      (item) => item.data.type === "image" && item.data.id === "img-empty-colorize",
    );
    expect(imagePost?.colorizeColorSpec).toBeUndefined();
    expect(imagePost?.data.type === "image" && imagePost.data.colorizeColor).toBe("");
  });
});

// keep type import used for helper clarity
export type { TextFrameEngine };
