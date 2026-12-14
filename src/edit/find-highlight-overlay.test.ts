// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { LayoutPageElement } from "@/components/layout/page.element";
import { FontLoader } from "@/resource/font-loader";
import {
  ColorRegistryEngineImpl,
  DocumentEngine,
  FontLoaderEngineImpl,
  PageEngine,
  TextFrameEngine,
} from "@/engine";
import { transformMmRectCorners } from "@/utils";
import type { AbsTransform, MmRect } from "@/engine";
import type { DocumentData, FrameData, PageData, StoryData, TextHighlightItem, TextInlineData } from "@/types";
import { DEFAULT_FOOTNOTE_OPTIONS } from "@/types";
import { buildTextHighlightItems, collectDocumentTextMatches } from "./find-replace";

const makePageData = (id: string, extra: Partial<PageData> = {}): PageData => ({
  id,
  width: 200,
  height: 300,
  paddingLeft: 10,
  paddingRight: 10,
  paddingTop: 10,
  paddingBottom: 10,
  columns: 2,
  gap: 10,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: "sans-serif", fontSize: 4 },
  children: [],
  ...extra,
});

const stubFontLoaderReady = (): void => {
  const fl = FontLoader.getInstance();
  vi.spyOn(fl, "ready", "get").mockReturnValue(true);
  vi.spyOn(fl, "getParsedFont").mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.style?.width === "100mm") {
      return new DOMRect(0, 0, 200, 10);
    }
    return new DOMRect(0, 0, 400, 600);
  });

  const sheetStore = new WeakMap<HTMLStyleElement, CSSStyleSheet>();
  Object.defineProperty(HTMLStyleElement.prototype, "sheet", {
    configurable: true,
    get(this: HTMLStyleElement) {
      let s = sheetStore.get(this);
      if (!s) {
        const rules: { cssText: string; style: Record<string, string> & { setProperty: (k: string, v: string) => void } }[] = [];
        s = {
          cssRules: rules as unknown as CSSRuleList,
          insertRule: (rule: string, index = rules.length) => {
            const styleObj = new Proxy(
              {
                setProperty(k: string, v: string) {
                  (this as Record<string, unknown>)[k] = v;
                },
              } as Record<string, unknown> & { setProperty: (k: string, v: string) => void },
              {
                set(target, prop, value) {
                  target[String(prop)] = value;
                  return true;
                },
              },
            );
            rules.splice(index, 0, { cssText: rule, style: styleObj as unknown as Record<string, string> & { setProperty: (k: string, v: string) => void } });
            return index;
          },
          deleteRule: (index: number) => {
            rules.splice(index, 1);
          },
        } as unknown as CSSStyleSheet;
        sheetStore.set(this, s);
      }
      return s;
    },
  });
};

const makeTextFrame = (
  frameId: string,
  tfId: string,
  content: string | (string | TextInlineData)[],
  opts: Partial<FrameData> = {},
): FrameData => ({
  type: "frame",
  id: frameId,
  position: "absolute",
  left: 0,
  top: 0,
  width: 100,
  height: 60,
  ...opts,
  children: {
    type: "text-frame",
    id: tfId,
    content,
    column: [100],
    gap: [],
    paragraphStyle: {},
    textStyle: {},
  },
});

const makePage = (id: string, children: FrameData[] = [], extra: Partial<PageData> = {}): PageData => ({
  id,
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: "sans-serif", fontSize: 4 },
  children,
  ...extra,
});

const baseDoc = (pages: PageData[], extra: Partial<DocumentData> = {}): DocumentData => ({
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: "sans-serif", fontSize: 4 },
  pages,
  ...extra,
});

const buildDocEngine = async (docData: DocumentData): Promise<DocumentEngine> => {
  const font = FontLoaderEngineImpl.create();
  const color = ColorRegistryEngineImpl.create();
  await font.init([{ family: "sans-serif", ttfFilename: "", base64Data: "" }]);
  color.init({ "#eeeeee": { c: 0, m: 0, y: 0, k: 10 } });
  const engine = DocumentEngine.create(docData, font, color, 96 / 25.4);
  const pageEngines = (docData.pages ?? []).map((p) => {
    const pe = PageEngine.create(p, font, color, 96 / 25.4);
    pe.layout(p.children ?? []);
    return pe;
  });
  engine.adoptPageEngines(pageEngines);
  engine.layout();
  return engine;
};

const makeStandalonePage = (): LayoutPageElement => {
  const pageEl = new LayoutPageElement();
  document.body.appendChild(pageEl);
  pageEl.data = makePageData("p-dom");
  pageEl.layout();
  return pageEl;
};

describe("find highlight overlay (W-5)", () => {
  it("1. 단일 프레임 매치: 레이어 생성 + mm 좌표 rect (px 아님)", async () => {
    stubFontLoaderReady();
    const engine = await buildDocEngine(
      baseDoc([makePage("p1", [makeTextFrame("f1", "tf1", "apple banana")])]),
    );
    const matches = collectDocumentTextMatches(engine, { query: "apple" });
    const items = buildTextHighlightItems(engine, matches, { activeIndex: 0 });

    expect(items).toHaveLength(1);

    const pageEl = makeStandalonePage();
    pageEl.textHighlights = items;

    const svg = pageEl.shadowRoot!.querySelector("svg[data-text-highlights]");
    expect(svg).not.toBeNull();
    const rect = svg!.querySelector("rect");
    expect(rect).not.toBeNull();

    const r = items[0]!.rects[0]!;
    expect(Number(rect!.getAttribute("x"))).toBeCloseTo(r.left, 6);
    expect(Number(rect!.getAttribute("y"))).toBeCloseTo(r.top, 6);
    expect(Number(rect!.getAttribute("width"))).toBeCloseTo(r.width, 6);
    expect(Number(rect!.getAttribute("height"))).toBeCloseTo(r.height, 6);
    expect(rect!.getAttribute("x")).not.toContain("px");

    pageEl.remove();
  });

  it("2. 회전 프레임(45°): polygon 좌표가 transformMmRectCorners와 일치", async () => {
    stubFontLoaderReady();
    const rect: MmRect = { left: 10, top: 20, right: 50, bottom: 40, width: 40, height: 20 };
    const transform: AbsTransform = {
      a: Math.SQRT1_2,
      b: Math.SQRT1_2,
      c: -Math.SQRT1_2,
      d: Math.SQRT1_2,
      e: 5,
      f: -3,
    };
    const item: TextHighlightItem = { frameId: "tf-rot", kind: "find", rects: [rect], absTransform: transform };

    const pageEl = makeStandalonePage();
    pageEl.textHighlights = [item];

    const svg = pageEl.shadowRoot!.querySelector("svg[data-text-highlights]");
    expect(svg).not.toBeNull();
    expect(svg!.querySelector("rect")).toBeNull();
    const polygon = svg!.querySelector("polygon");
    expect(polygon).not.toBeNull();

    const expected = transformMmRectCorners(rect, transform)
      .map(([x, y]) => `${x},${y}`)
      .join(" ");
    expect(polygon!.getAttribute("points")).toBe(expected);

    pageEl.remove();
  });

  it("3. 스레드 매치: contentFrom 상대 클리핑 — 프레임 B 조각 rect만", async () => {
    const storyText = "cat " + "word ".repeat(50) + "cat";
    const stories: StoryData[] = [{ id: "story-1", textFrameIds: ["tf-a", "tf-b"], content: storyText }];
    const engine = await buildDocEngine(
      baseDoc(
        [
          makePage("p1", [makeTextFrame("frame-a", "tf-a", "", { width: 80, height: 6 })]),
          makePage("p2", [makeTextFrame("frame-b", "tf-b", "", { width: 80, height: 100 })]),
        ],
        { stories },
      ),
    );

    const matches = collectDocumentTextMatches(engine, { query: "cat" });
    expect(matches).toHaveLength(2);

    const items = buildTextHighlightItems(engine, matches);
    expect(items.map((i) => i.frameId)).toEqual(["tf-a", "tf-b"]);

    const tfB = engine.findEngineById("tf-b") as TextFrameEngine;
    expect(tfB.contentFrom).toBeGreaterThan(0);

    const matchB = matches[1]!;
    const itemB = items[1]!;
    expect(itemB.rects.length).toBeGreaterThan(0);
    expect(itemB.rects).toEqual(
      tfB.getSelectionRects(matchB.start - tfB.contentFrom, matchB.end - tfB.contentFrom),
    );
  });

  it("4. kind: activeIndex 매치는 data-kind=find-active, 나머지는 find", async () => {
    stubFontLoaderReady();
    const engine = await buildDocEngine(
      baseDoc([makePage("p1", [makeTextFrame("f1", "tf1", "apple banana apple")])]),
    );
    const matches = collectDocumentTextMatches(engine, { query: "apple" });
    expect(matches).toHaveLength(2);

    const items = buildTextHighlightItems(engine, matches, { activeIndex: 1 });
    expect(items.map((i) => i.kind)).toEqual(["find", "find-active"]);

    const pageEl = makeStandalonePage();
    pageEl.textHighlights = items;

    const svg = pageEl.shadowRoot!.querySelector("svg[data-text-highlights]");
    const rects = svg!.querySelectorAll("rect, polygon");
    expect(rects).toHaveLength(2);
    expect(rects[0]!.getAttribute("data-kind")).toBe("find");
    expect(rects[1]!.getAttribute("data-kind")).toBe("find-active");

    pageEl.remove();
  });

  it("5. 휘발성: data deep-equal + null 제거 + 미설정 시 레이어 부재", async () => {
    stubFontLoaderReady();
    const engine = await buildDocEngine(
      baseDoc([makePage("p1", [makeTextFrame("f1", "tf1", "apple")])]),
    );
    const items = buildTextHighlightItems(engine, collectDocumentTextMatches(engine, { query: "apple" }));

    const pageEl = makeStandalonePage();
    expect(pageEl.shadowRoot!.querySelector("svg[data-text-highlights]")).toBeNull();

    const before = pageEl.data;
    pageEl.textHighlights = items;
    const after = pageEl.data;

    expect(after).toEqual(before);
    expect(pageEl.shadowRoot!.querySelector("svg[data-text-highlights]")).not.toBeNull();

    pageEl.textHighlights = null;
    expect(pageEl.shadowRoot!.querySelector("svg[data-text-highlights]")).toBeNull();
    expect(pageEl.data).toEqual(before);

    pageEl.remove();
  });

  it("6. 빈 rect(오버셋 등 미배치 범위): 아이템 생성 안 함", async () => {
    const engine = await buildDocEngine(
      baseDoc([makePage("p1", [makeTextFrame("f1", "tf1", "apple")])]),
    );
    const matches = collectDocumentTextMatches(engine, { query: "apple" });
    expect(matches).toHaveLength(1);

    // `getSelectionRects`가 빈 배열을 반환하는 매치(미배치 범위)는 하이라이트에서 스킵된다.
    const spy = vi.spyOn(TextFrameEngine.prototype, "getSelectionRects").mockReturnValue([]);
    try {
      expect(buildTextHighlightItems(engine, matches)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it("7. 스레드 경계 분할 매치: 두 프레임에 걸쳐 배치된 단일 매치도 양쪽 프레임 모두 하이라이트 생성", async () => {
    const storyText = "word ".repeat(30) + "BOUNDARY_TOKEN";
    const stories: StoryData[] = [{ id: "story-split", textFrameIds: ["tf-a", "tf-b"], content: storyText }];
    const engine = await buildDocEngine(
      baseDoc(
        [
          makePage("p1", [makeTextFrame("frame-a", "tf-a", "", { width: 80, height: 6 })]),
          makePage("p2", [makeTextFrame("frame-b", "tf-b", "", { width: 80, height: 100 })]),
        ],
        { stories },
      ),
    );

    const tfA = engine.findEngineById("tf-a") as TextFrameEngine;
    const tfB = engine.findEngineById("tf-b") as TextFrameEngine;
    const seam = tfB.contentFrom;
    expect(seam).toBeGreaterThan(0);

    // 프레임 A 끝(seam 직전)과 프레임 B 시작(seam 이후)에 걸치는 문자열로 매치를 구성한다.
    const splitQuery = storyText.slice(seam - 2, seam + 3);
    const matches = collectDocumentTextMatches(engine, { query: splitQuery });
    const splitMatch = matches.find((m) => m.start < seam && m.end > seam);
    expect(splitMatch).toBeDefined();
    expect(splitMatch!.frameId).toBe("tf-a");

    const items = buildTextHighlightItems(engine, [splitMatch!], { activeIndex: 0 });
    expect(items.map((item) => item.frameId)).toEqual(["tf-a", "tf-b"]);
    expect(items.every((item) => item.kind === "find-active" && item.rects.length > 0)).toBe(true);
    expect(items[0]!.rects).toEqual(
      tfA.getSelectionRects(splitMatch!.start - tfA.contentFrom, splitMatch!.end - tfA.contentFrom),
    );
    expect(items[1]!.rects).toEqual(
      tfB.getSelectionRects(splitMatch!.start - tfB.contentFrom, splitMatch!.end - tfB.contentFrom),
    );
  });

  it("8. 각주 매치: 커버리지 글리프 기하로 mm rect 산출", async () => {
    stubFontLoaderReady();
    const noteText = "apple pie";
    const stories: StoryData[] = [
      { id: "s1", textFrameIds: ["tf1"], content: ["본문 ", { content: "1", footnoteId: "fn-1" }] },
    ];
    const engine = await buildDocEngine(
      baseDoc(
        [makePage("p1", [makeTextFrame("f1", "tf1", "", { width: 80, height: 60 })])],
        {
          stories,
          footnotes: [{ id: "fn-1", content: noteText }],
          footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, spanFootnotesAcrossColumns: false },
        },
      ),
    );
    const matches = collectDocumentTextMatches(engine, { query: "apple" });
    const items = buildTextHighlightItems(engine, matches, { activeIndex: 0 });

    expect(matches).toHaveLength(1);
    expect(matches[0]!.noteId).toBe("fn-1");
    expect(items).toHaveLength(1);
    expect(items[0]!.frameId).toBe("tf1");
    expect(items[0]!.rects.length).toBeGreaterThan(0);
    const r = items[0]!.rects[0]!;
    expect(r.width).toBeGreaterThan(0);
    expect(r.height).toBeGreaterThan(0);
  });

  it("9. 각주 매치: 단일(비스레드) 문단의 각주 밴드도 하이라이트 rect를 산출한다", async () => {
    stubFontLoaderReady();
    const noteText = "apple pie";
    const engine = await buildDocEngine(
      baseDoc(
        [makePage("p1", [makeTextFrame("f1", "tf1", ["본문 ", { content: "1", footnoteId: "fn-1" }])])],
        {
          footnotes: [{ id: "fn-1", content: noteText }],
          footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, spanFootnotesAcrossColumns: false },
        },
      ),
    );
    const matches = collectDocumentTextMatches(engine, { query: "apple" });
    const items = buildTextHighlightItems(engine, matches, { activeIndex: 0 });

    expect(matches).toHaveLength(1);
    expect(matches[0]!.noteId).toBe("fn-1");
    expect(items).toHaveLength(1);
    expect(items[0]!.frameId).toBe("tf1");
    expect(items[0]!.rects.length).toBeGreaterThan(0);
    const r = items[0]!.rects[0]!;
    expect(r.width).toBeGreaterThan(0);
    expect(r.height).toBeGreaterThan(0);
  });

  it("10. replaceTextHighlights는 다른 kind(find vs cross-ref)의 하이라이트를 덮어쓰지 않고 보존한다", () => {
    stubFontLoaderReady();
    const pageEl = makeStandalonePage();

    const findItem: TextHighlightItem = {
      frameId: "tf1",
      kind: "find-active",
      rects: [{ left: 10, top: 10, width: 20, height: 5, right: 30, bottom: 15 }],
    };
    const xrefItem: TextHighlightItem = {
      frameId: "tf1",
      kind: "cross-ref",
      rects: [{ left: 40, top: 20, width: 15, height: 5, right: 55, bottom: 25 }],
    };

    pageEl.replaceTextHighlights(["find", "find-active"], [findItem]);
    pageEl.replaceTextHighlights(["cross-ref"], [xrefItem]);

    const layer = pageEl.shadowRoot!.querySelector("svg[data-text-highlights]");
    expect(layer).not.toBeNull();
    expect(layer!.querySelectorAll('rect[data-kind="find-active"]')).toHaveLength(1);
    expect(layer!.querySelectorAll('rect[data-kind="cross-ref"]')).toHaveLength(1);

    // cross-ref 해제 시 find-active는 유지된다
    pageEl.replaceTextHighlights(["cross-ref"], null);
    const layerAfterClear = pageEl.shadowRoot!.querySelector("svg[data-text-highlights]");
    expect(layerAfterClear).not.toBeNull();
    expect(layerAfterClear!.querySelectorAll('rect[data-kind="find-active"]')).toHaveLength(1);
    expect(layerAfterClear!.querySelectorAll('rect[data-kind="cross-ref"]')).toHaveLength(0);

    // find 해제 시 레이어가 깔끔히 제거된다
    pageEl.replaceTextHighlights(["find", "find-active"], null);
    expect(pageEl.shadowRoot!.querySelector("svg[data-text-highlights]")).toBeNull();
    pageEl.remove();
  });
});
