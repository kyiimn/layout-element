import { describe, expect, it } from "vitest";
import { PageEngine } from "./page-engine";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { getOverlayWrapMode } from "./overlay-filter";
import type { FrameData, PageData } from "../types";

const createTestPage = (children: FrameData[]): PageEngine => {
  const colorRegistry = ColorRegistryEngineImpl.create();
  colorRegistry.init({
    black: { c: 0, m: 0, y: 0, k: 255 },
    red: { c: 0, m: 255, y: 255, k: 0 },
  });
  const fontLoader = FontLoaderEngineImpl.create();
  const pageData: PageData = {
    id: "p1",
    width: 210,
    height: 297,
    paddingTop: 10,
    paddingRight: 10,
    paddingBottom: 10,
    paddingLeft: 10,
    columns: 3,
    gap: 5,
    paragraphStyle: {},
    textStyle: {},
    children,
  };
  const page = PageEngine.create(pageData, fontLoader, colorRegistry);
  page.childrenData = children;
  page.layout();
  return page;
};

describe("line-frame engine integration", () => {
  it("normalizes lineStyle omit-when-default and strips lineStyle on non-line shapes", () => {
    const page = createTestPage([
      {
        id: "line-default",
        type: "frame",
        shape: "line",
        position: "absolute",
        left: 10,
        top: 20,
        width: 50,
        height: 0.3,
        lineStyle: {
          strokeWidth: 0.3,
          strokeColor: "black",
          strokeStyle: "solid",
          lineCap: "butt",
          startArrow: "none",
          endArrow: "none",
          arrowScale: 1,
        },
      },
      {
        id: "rect-with-stale-linestyle",
        type: "frame",
        position: "absolute",
        left: 10,
        top: 40,
        width: 50,
        height: 20,
        lineStyle: { strokeWidth: 2, strokeColor: "red" },
      },
    ]);

    const lineFrame = page.findFrameEngineById("line-default")!;
    expect(lineFrame.isLine).toBe(true);
    expect(lineFrame.extractData.shape).toBe("line");
    expect("lineStyle" in lineFrame.extractData).toBe(false);
    expect(lineFrame.resolvedLineStyle.strokeColor).toBe("black");

    const rectFrame = page.findFrameEngineById("rect-with-stale-linestyle")!;
    expect(rectFrame.isLine).toBe(false);
    expect("shape" in rectFrame.extractData).toBe(false);
    expect("lineStyle" in rectFrame.extractData).toBe(false);
  });

  it("sets printPostData color from resolvedLineStyle.strokeColor without backgroundColor", () => {
    const page = createTestPage([
      {
        id: "line-red",
        type: "frame",
        shape: "line",
        position: "absolute",
        left: 10,
        top: 20,
        width: 50,
        height: 1,
        backgroundColor: "red",
        lineStyle: { strokeWidth: 1, strokeColor: "red", endArrow: "triangle" },
      },
    ]);

    const post = page.printPostData;
    expect(post).toHaveLength(1);
    expect(post[0].data.type).toBe("frame");
    expect((post[0].data as FrameData).shape).toBe("line");
    expect(post[0].color).toEqual({ c: 0, m: 255, y: 255, k: 0 });
    expect(post[0].backgroundColor).toBeUndefined();
  });

  it("returns wrap mode 'none' for line frames so sibling text is not displaced", () => {
    const page = createTestPage([
      {
        id: "line-overlay",
        type: "frame",
        shape: "line",
        position: "absolute",
        left: 10,
        top: 10,
        width: 50,
        height: 0.5,
        zIndex: 10,
      },
    ]);
    const lineFrame = page.findFrameEngineById("line-overlay")!;
    expect(getOverlayWrapMode(lineFrame)).toBe("none");
  });

  it("maintains byte-identity for non-line frames", () => {
    const rectPage = createTestPage([
      {
        id: "rect-1",
        type: "frame",
        position: "absolute",
        left: 10,
        top: 20,
        width: 40,
        height: 30,
        backgroundColor: "black",
      },
    ]);
    const extracted = rectPage.extractData;
    const child = extracted.children?.[0];
    expect(child).toBeDefined();
    expect("shape" in child!).toBe(false);
    expect("lineStyle" in child!).toBe(false);
  });
});
