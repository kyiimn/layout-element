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
});
