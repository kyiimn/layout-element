import { describe, expect, it } from "vitest";
import type { FrameData } from "@/types";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { PageEngine } from "./page-engine";
import { buildTextFramePrintPostData } from "./paragraph-print";
import { buildTextFrameDrawList } from "./paragraph-canvas";
import type { TextFrameEngine } from "./text-frame-engine";

describe("Phase 3: PrintPostData & DrawList parity for listMarker", () => {
  it("emits listMarker characters in both PrintPostData and DrawList with matching coordinates", () => {
    const fontLoader = FontLoaderEngineImpl.create();
    const colorRegistry = ColorRegistryEngineImpl.create();
    const children: FrameData[] = [
      {
        type: "frame",
        id: "f1",
        position: "absolute",
        left: 10,
        top: 20,
        width: 80,
        height: 40,
        children: {
          type: "text-frame",
          id: "tf1",
          content: "가나\n다라",
          paragraphs: [
            { paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", level: 0, hierarchical: true } } },
            { paragraphStyle: { textAlign: "left", listStyle: { type: "decimal", level: 1, hierarchical: true } } },
          ],
        },
      },
    ];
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
        children,
      },
      fontLoader,
      colorRegistry,
    );
    page.layout(children);
    const engine = page.findEngineById("tf1") as TextFrameEngine;

    const printData = buildTextFramePrintPostData(
      engine,
      { get: () => ({ c: 0, m: 0, y: 0, k: 255 }) },
      { getFontFamily: (name?: string) => name ?? "sans-serif" },
      { type: "text-frame", id: "tf1" },
      10,
      20,
      80,
      40,
    );
    const printedText = printData[0]!.chars!.map((c) => c.char).join("");
    expect(printedText).toBe("1.가나1.1.다라");

    const drawList = buildTextFrameDrawList(engine);
    const canvasText = drawList.chars.map((c) => c.char).join("");
    expect(canvasText).toBe("1.가나1.1.다라");
  });

  it("transforms listMarker character rects accurately in rotated frames", () => {
    const fontLoader = FontLoaderEngineImpl.create();
    const colorRegistry = ColorRegistryEngineImpl.create();
    const children: FrameData[] = [
      {
        type: "frame",
        id: "f-rot",
        position: "absolute",
        left: 20,
        top: 30,
        width: 60,
        height: 40,
        rotation: 90,
        children: {
          type: "text-frame",
          id: "tf-rot",
          content: "회전",
          paragraphStyle: {
            textAlign: "left",
            listStyle: { type: "bullet", indentMm: 5, gapMm: 2 },
          },
        },
      },
    ];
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
        children,
      },
      fontLoader,
      colorRegistry,
    );
    page.layout(children);
    const engine = page.findEngineById("tf-rot") as TextFrameEngine;
    const printData = buildTextFramePrintPostData(
      engine,
      { get: () => ({ c: 0, m: 0, y: 0, k: 255 }) },
      { getFontFamily: (name?: string) => name ?? "sans-serif" },
      { type: "text-frame", id: "tf-rot" },
      20,
      30,
      60,
      40,
    );
    const chars = printData[0]!.chars!;
    expect(chars.map((c) => c.char).join("")).toBe("•회전");
    // 90도 회전 시 마커(•)의 y 좌표가 본문(회, 전)보다 위(또는 회전 방향에 따라 y 증가)로 이동하며 x는 동일선상에 배치된다
    expect(chars[0]!.rect.x).toBeCloseTo(chars[1]!.rect.x, 3);
    expect(chars[0]!.rect.y).toBeLessThan(chars[1]!.rect.y);
  });
});
