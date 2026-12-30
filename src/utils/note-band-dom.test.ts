// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderFootnoteAreasToDom } from "./note-band-dom";
import type { FootnoteGlyphArea } from "@/engine/footnote-layout";

describe("renderFootnoteAreasToDom", () => {
  it("renders gBlock.decos and adjusts glyph/deco xMm by colLeftMm when glyphTopRelativeToBlock is true", () => {
    const host = document.createElement("div");
    const areas: FootnoteGlyphArea[] = [
      {
        isSpanning: false,
        colLeftMm: 20,
        colWidthMm: 80,
        rule: null,
        blocks: [
          {
            footnoteId: "fn-1",
            isContinuation: false,
            yMm: 100,
            heightMm: 10,
            chars: 1,
            sourceOffsetBase: 0,
            newlineSlots: [],
            emptyLines: [],
            glyphs: [
              {
                char: "a",
                xMm: 25,
                yMm: 101,
                widthMm: 3,
                fontSizeMm: 4,
                lineMaxFontSizeMm: 4,
                baselineShiftMm: 0,
                inlineStyle: {},
                sourceOffset: 0,
              },
            ],
            decos: [
              {
                kind: "underline",
                xMm: 25,
                yMm: 104.5,
                widthMm: 3,
                heightMm: 0.3,
                colorName: "Black",
              },
            ],
          },
        ],
      },
    ];

    renderFootnoteAreasToDom({
      host,
      areas,
      fnEffText: {},
      fallbackTextStyle: {},
      datasetAttr: "tableFootnoteArea",
      originMm: { left: 10, top: 20 },
      glyphTopRelativeToBlock: true,
      blockInteractive: true,
    });

    const blk = host.querySelector("[data-table-footnote-area='fn-1']") as HTMLElement | null;
    expect(blk).not.toBeNull();
    expect(blk?.style.left).toBe("30mm");
    expect(blk?.style.top).toBe("120mm");

    const deco = blk?.querySelector("div") as HTMLElement | null;
    expect(deco).not.toBeNull();
    expect(deco?.style.left).toBe("5mm");
    expect(deco?.style.top).toBe("4.5mm");
    expect(deco?.style.width).toBe("3mm");
    expect(deco?.style.height).toBe("0.3mm");

    const span = blk?.querySelector("span") as HTMLElement | null;
    expect(span).not.toBeNull();
    expect(span?.style.left).toBe("5mm");
    expect(span?.style.top).toBe("1mm");
  });

  it("P50 matrix E-02: inherits fallbackInheritStyle spot color, tint, overprint, and outline for footnote glyphs/rule/deco", () => {
    const host = document.createElement("div");
    renderFootnoteAreasToDom({
      host,
      areas: [
        {
          colLeftMm: 0,
          colWidthMm: 50,
          rule: {
            xMm: 0,
            yMm: 0,
            widthMm: 30,
            weightMm: 0.2,
            style: "solid",
            colorName: "",
            tint: 100,
          },
          blocks: [
            {
              footnoteId: "fn-p50",
              yMm: 5,
              heightMm: 10,
              decos: [
                {
                  kind: "underline",
                  xMm: 0,
                  yMm: 6,
                  widthMm: 5,
                  heightMm: 0.2,
                  colorName: "",
                  colorTint: 100,
                },
              ],
              glyphs: [
                {
                  char: "가",
                  xMm: 0,
                  yMm: 5,
                  widthMm: 3,
                  fontSizeMm: 3,
                  lineMaxFontSizeMm: 3,
                },
              ],
            },
          ],
        },
      ] as never,
      fnEffText: {},
      fallbackTextStyle: {},
      fallbackInheritStyle: {
        color: "SpotFn",
        colorTint: 50,
        colorOverprint: true,
        outline: 0.1,
      },
      datasetAttr: "footnoteArea",
    });

    const rule = host.querySelector("[data-footnote-area='rule-0']") as HTMLElement | null;
    expect(rule?.getAttribute("data-overprint")).toBe("true");
    const blk = host.querySelector("[data-footnote-id='fn-p50']") as HTMLElement | null;
    const deco = blk?.querySelector("div") as HTMLElement | null;
    expect(deco?.getAttribute("data-overprint")).toBe("true");
    const span = blk?.querySelector("span") as HTMLElement | null;
    expect(span?.getAttribute("data-overprint")).toBe("true");

    // [None] must never emit data-overprint="true"
    const noneHost = document.createElement("div");
    renderFootnoteAreasToDom({
      host: noneHost,
      areas: [
        {
          colLeftMm: 0,
          colWidthMm: 50,
          rule: {
            xMm: 0,
            yMm: 0,
            widthMm: 30,
            weightMm: 0.2,
            style: "solid",
            colorName: "[None]",
            overprint: true,
          },
          blocks: [
            {
              footnoteId: "fn-none",
              yMm: 5,
              heightMm: 10,
              decos: [
                {
                  kind: "underline",
                  xMm: 0,
                  yMm: 6,
                  widthMm: 5,
                  heightMm: 0.2,
                  colorName: "[None]",
                  colorOverprint: true,
                },
              ],
              glyphs: [
                {
                  char: "나",
                  xMm: 0,
                  yMm: 5,
                  widthMm: 3,
                  fontSizeMm: 3,
                  lineMaxFontSizeMm: 3,
                },
              ],
            },
          ],
        },
      ] as never,
      fnEffText: { color: "[None]", colorOverprint: true },
      datasetAttr: "footnoteArea",
    });
    expect(noneHost.querySelector("[data-footnote-area='rule-0']")?.hasAttribute("data-overprint")).toBe(false);
    const noneBlk = noneHost.querySelector("[data-footnote-id='fn-none']");
    expect(noneBlk?.querySelector("div")?.hasAttribute("data-overprint")).toBe(false);
    expect(noneBlk?.querySelector("span")?.hasAttribute("data-overprint")).toBe(false);
  });
});
