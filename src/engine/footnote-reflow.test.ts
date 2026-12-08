import { describe, expect, it } from "vitest";
import { DEFAULT_FOOTNOTE_OPTIONS, type DocumentData } from "@/types";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { DocumentEngine } from "./document-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { PageEngine } from "./page-engine";
import { TextFrameEngine } from "./text-frame-engine";

const createAndLayoutDocEngine = (doc: DocumentData): { engine: DocumentEngine; pageEngines: PageEngine[] } => {
  const fl = FontLoaderEngineImpl.create();
  const cr = ColorRegistryEngineImpl.create();
  const engine = DocumentEngine.create(doc, fl, cr);
  const pageEngines = (doc.pages ?? []).map((p) => {
    const pe = PageEngine.create(p, fl, cr);
    pe.layout(p.children);
    return pe;
  });
  engine.adoptPageEngines(pageEngines);
  engine.layout();
  return { engine, pageEngines };
};

const findTextFrameEngine = (pageEngines: PageEngine[], frameId: string): TextFrameEngine => {
  for (const pe of pageEngines) {
    const found = pe.findEngineById(frameId);
    if (found instanceof TextFrameEngine) return found;
  }
  throw new Error(`text frame engine not found: ${frameId}`);
};
const lineText = (line: { parts: { content: string[] }[] }): string =>
  line.parts.map((p) => p.content.join("")).join("");

const footnoteOptions = (overrides: Partial<typeof DEFAULT_FOOTNOTE_OPTIONS> = {}) => ({
  ...DEFAULT_FOOTNOTE_OPTIONS,
  spanFootnotesAcrossColumns: false,
  ...overrides,
});

describe("footnote reflow (engine integration)", () => {
  it("pushes body lines displaced by the footnote band into the next threaded frame", () => {
    const doc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      footnoteOptions: footnoteOptions(),
      footnotes: [{ id: "fn-1", content: ["각주 본문 한 줄"] }],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "fA",
              position: "absolute",
              left: 10,
              top: 10,
              width: 60,
              height: 12,
              children: { type: "text-frame", id: "tfA", content: "" },
            },
          ],
        },
        {
          id: "p2",
          pageNumber: 2,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "fB",
              position: "absolute",
              left: 10,
              top: 10,
              width: 60,
              height: 12,
              children: { type: "text-frame", id: "tfB", content: "" },
            },
          ],
        },
      ],
      stories: [
        {
          id: "s1",
          textFrameIds: ["tfA", "tfB"],
          content: ["첫째 참조 ", { content: "1", footnoteId: "fn-1" }, "\n둘째 본문 라인\n셋째 본문 라인\n"],
        },
      ],
    };

    const { pageEngines } = createAndLayoutDocEngine(doc);
    const frameA = findTextFrameEngine(pageEngines, "tfA");
    const frameB = findTextFrameEngine(pageEngines, "tfB");

    expect(frameA.footnoteAreaResults[0]?.blocks.map((b) => b.footnoteId)).toEqual(["fn-1"]);
    const bodyA = frameA.columnContents[0]?.filter((l) => l.parts.some((pp) => pp.content.length > 0)) ?? [];
    expect(bodyA).toHaveLength(1);
    expect(lineText(bodyA[0]!)).toContain("첫째 참조");
    const bodyB = frameB.columnContents[0]?.filter((l) => l.parts.some((pp) => pp.content.length > 0)) ?? [];
    const textB = bodyB.map((l) => lineText(l)).join("|");
    expect(textB).toContain("둘째 본문 라인");
    expect(textB).toContain("셋째 본문 라인");
    expect(frameB.footnoteAreaResults[0]?.blocks ?? []).toHaveLength(0);

    const pushed = frameA.overflowContentFrom;
    expect(pushed).toBeGreaterThan(0);
    expect(frameB.contentFrom).toBe(pushed);
  });

  it("reflows within multi-column frames: pushed body line moves to the next column", () => {
    const doc: DocumentData = {
      width: 120,
      height: 120,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      footnoteOptions: footnoteOptions(),
      footnotes: [{ id: "fn-1", content: ["각주 본문 한 줄"] }],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 120,
          height: 120,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "fA",
              position: "absolute",
              left: 10,
              top: 10,
              width: 60,
              height: 12,
              children: {
                type: "text-frame",
                id: "tfA",
                column: 2,
                gap: 4,
                content: ["첫째 참조 ", { content: "1", footnoteId: "fn-1" }, "\n둘째 라인\n셋째 라인\n넷째 라인\n"],
              },
            },
          ],
        },
      ],
    };

    const { pageEngines } = createAndLayoutDocEngine(doc);
    const frameA = findTextFrameEngine(pageEngines, "tfA");

    const col0 = frameA.columnContents[0]?.filter((l) => l.parts.some((pp) => pp.content.length > 0)) ?? [];
    const col1 = frameA.columnContents[1]?.filter((l) => l.parts.some((pp) => pp.content.length > 0)) ?? [];
    const text0 = col0.map((l) => lineText(l)).join("|");
    const text1 = col1.map((l) => lineText(l)).join("|");
    expect(text0).toContain("첫째 참조");
    expect(text0).not.toContain("둘째 라인");
    expect(text1).toContain("둘째 라인");
    expect(frameA.footnoteAreaResults[0]?.blocks.map((b) => b.footnoteId)).toEqual(["fn-1"]);
  });

  it("keeps the shared footnote band and full body when footnotes span columns", () => {
    const doc: DocumentData = {
      width: 120,
      height: 120,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      footnoteOptions: footnoteOptions({
        spanFootnotesAcrossColumns: true,
        minGapBeforeFirstFootnoteMm: 0,
        ruleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.ruleAbove, enabled: false },
        continuationRuleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.ruleAbove, enabled: false },
      }),
      footnotes: [{ id: "fn-1", content: ["각주"] }],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 120,
          height: 120,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "fA",
              position: "absolute",
              left: 10,
              top: 10,
              width: 60,
              height: 8,
              children: {
                type: "text-frame",
                id: "tfA",
                column: 2,
                gap: 4,
                content: ["첫째 참조 ", { content: "1", footnoteId: "fn-1" }, "\n둘째 라인\n셋째 라인\n"],
              },
            },
          ],
        },
      ],
    };

    const { pageEngines } = createAndLayoutDocEngine(doc);
    const frameA = findTextFrameEngine(pageEngines, "tfA");

    expect(frameA.footnoteAreaResults).toHaveLength(1);
    expect(frameA.footnoteAreaResults[0]?.blocks.map((b) => b.footnoteId)).toEqual(["fn-1"]);
    const allVisible = frameA.columnContents.flat().map((l) => lineText(l)).join("|");
    expect(allVisible).toContain("첫째 참조");
    expect(allVisible).toContain("둘째 라인");
  });

  it("moves a reference line and its footnote together to the next threaded frame on boundary oscillation", () => {
    const doc: DocumentData = {
      width: 100,
      height: 120,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1 },
      textStyle: { fontFamily: "sans-serif", fontSize: 10 },
      footnoteOptions: footnoteOptions(),
      footnotes: [{ id: "fn-1", content: ["각주"] }],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 100,
          height: 120,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1 },
          textStyle: { fontFamily: "sans-serif", fontSize: 10 },
          children: [
            {
              type: "frame",
              id: "fA",
              position: "absolute",
              left: 10,
              top: 10,
              width: 50,
              height: 30,
              children: { type: "text-frame", id: "tfA", content: "" },
            },
          ],
        },
        {
          id: "p2",
          pageNumber: 2,
          width: 100,
          height: 120,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1 },
          textStyle: { fontFamily: "sans-serif", fontSize: 10 },
          children: [
            {
              type: "frame",
              id: "fB",
              position: "absolute",
              left: 10,
              top: 10,
              width: 50,
              height: 60,
              children: { type: "text-frame", id: "tfB", content: "" },
            },
          ],
        },
      ],
      stories: [
        {
          id: "s1",
          textFrameIds: ["tfA", "tfB"],
          content: ["AAA\n", { content: "1", footnoteId: "fn-1" }, "BBB"],
        },
      ],
    };

    const { pageEngines } = createAndLayoutDocEngine(doc);
    const frameA = findTextFrameEngine(pageEngines, "tfA");
    const frameB = findTextFrameEngine(pageEngines, "tfB");

    // 밴드(band 13.25)가 라인2(bottom 20, 각주 참조)를 밀어내면 참조 줄과 각주가 함께
    // 후속 프레임으로 이월한다 — 참조는 본문에 남고 각주가 낙실되지 않는다.
    const bodyA = frameA.columnContents[0]?.filter((l) => l.parts.some((pp) => pp.content.length > 0)) ?? [];
    expect(bodyA).toHaveLength(1);
    expect(lineText(bodyA[0]!)).toContain("AAA");
    expect(frameA.footnoteAreaResults[0]?.blocks ?? []).toHaveLength(0);

    const bodyB = frameB.columnContents[0]?.filter((l) => l.parts.some((pp) => pp.content.length > 0)) ?? [];
    const textB = bodyB.map((l) => lineText(l)).join("|");
    expect(textB).toContain("1");
    expect(textB).toContain("BBB");
    expect(frameB.footnoteAreaResults[0]?.blocks.map((b) => b.footnoteId)).toEqual(["fn-1"]);
  });

  it("oversets the reference line and its footnote together when no next frame exists", () => {
    const doc: DocumentData = {
      width: 100,
      height: 120,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1 },
      textStyle: { fontFamily: "sans-serif", fontSize: 10 },
      footnoteOptions: footnoteOptions(),
      footnotes: [{ id: "fn-1", content: ["각주"] }],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 100,
          height: 120,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1 },
          textStyle: { fontFamily: "sans-serif", fontSize: 10 },
          children: [
            {
              type: "frame",
              id: "fA",
              position: "absolute",
              left: 10,
              top: 10,
              width: 50,
              height: 30,
              children: { type: "text-frame", id: "tfA", content: "" },
            },
          ],
        },
      ],
      stories: [
        {
          id: "s1",
          textFrameIds: ["tfA"],
          content: ["AAA\n", { content: "1", footnoteId: "fn-1" }, "BBB"],
        },
      ],
    };

    const { pageEngines } = createAndLayoutDocEngine(doc);
    const frameA = findTextFrameEngine(pageEngines, "tfA");

    const bodyA = frameA.columnContents[0]?.filter((l) => l.parts.some((pp) => pp.content.length > 0)) ?? [];
    expect(bodyA).toHaveLength(1);
    expect(lineText(bodyA[0]!)).toContain("AAA");
    expect(bodyA.map(lineText).join("|")).not.toContain("BBB");
    expect(frameA.footnoteAreaResults[0]?.blocks ?? []).toHaveLength(0);
  });

  it("applies the spanning band bottom to every column and empties the band when its reference oversets", () => {
    const doc: DocumentData = {
      width: 120,
      height: 120,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1 },
      textStyle: { fontFamily: "sans-serif", fontSize: 10 },
      footnoteOptions: footnoteOptions({ spanFootnotesAcrossColumns: true }),
      footnotes: [{ id: "fn-1", content: ["NOTE"] }],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 120,
          height: 120,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1 },
          textStyle: { fontFamily: "sans-serif", fontSize: 10 },
          children: [
            {
              type: "frame",
              id: "fA",
              position: "absolute",
              left: 10,
              top: 10,
              width: 60,
              height: 40,
              children: {
                type: "text-frame",
                id: "tfA",
                column: 2,
                gap: 6,
                content: "",
              },
            },
          ],
        },
      ],
      stories: [
        {
          id: "s1",
          textFrameIds: ["tfA"],
          content: ["AAAAAAAAAA\nBBBBCCCCCC\nDDDD\n", { content: "1", footnoteId: "fn-1" }, "EEEE"],
          paragraphs: [{}, {}, {}, {}],
        },
      ],
    };

    const { pageEngines } = createAndLayoutDocEngine(doc);
    const frameA = findTextFrameEngine(pageEngines, "tfA");

    // 공유 밴드 하단(26.75)이 전 컬럼에 적용된다(단일 결과 복제) — 이전 길이 불일치 결함에서는
    // col1이 제한 없이 배치되어 밴드 영역(4..13)과 본문이 물리적으로 겹쳤다.
    const col0Text = (frameA.columnContents[0] ?? []).map((l) => lineText(l)).join("|");
    const col1Text = (frameA.columnContents[1] ?? []).map((l) => lineText(l)).join("|");
    expect(col0Text).toContain("AAAA");
    expect(col1Text).toContain("BBBB");
    // 참조 줄(1EEEE)이 후속 프레임 없이 오버셋되면 각주는 미배치 — 밴드는 비워진다.
    const visibleText = `${col0Text}|${col1Text}`;
    expect(visibleText).not.toContain("DDDD");
    expect(visibleText).not.toContain("EEEE");
    expect(frameA.footnoteAreaResults[0]?.blocks ?? []).toHaveLength(0);
  });

  it("releases the stale footnote context and reclaims the band when a frame loses its note tokens", () => {
    const doc: DocumentData = {
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      footnoteOptions: footnoteOptions(),
      footnotes: [{ id: "fn-1", content: ["각주 본문"] }],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1 },
          textStyle: { fontFamily: "sans-serif", fontSize: 4 },
          children: [
            {
              type: "frame",
              id: "fA",
              position: "absolute",
              left: 10,
              top: 10,
              width: 60,
              height: 40,
              children: {
                type: "text-frame",
                id: "tfA",
                content: ["본문 첫 줄 ", { content: "1", footnoteId: "fn-1" }, "\n본문 둘째 줄\n본문 셋째 줄\n본문 넷째 줄"],
              },
            },
          ],
        },
      ],
    };

    const fl = FontLoaderEngineImpl.create();
    const cr = ColorRegistryEngineImpl.create();
    const page = doc.pages![0]!;
    const pe = PageEngine.create(page, fl, cr);
    pe.layout(page.children);
    const engine = DocumentEngine.create(doc, fl, cr);
    engine.adoptPageEngines([pe]);
    engine.layout();

    const frameBefore = pe.findEngineById("tfA");
    expect(frameBefore instanceof TextFrameEngine).toBe(true);
    if (!(frameBefore instanceof TextFrameEngine)) return;
    // (1) 무장: 각주 본문이 밴드에 배치된다.
    expect(frameBefore.footnoteAreaResults[0]?.blocks.map((b) => b.footnoteId)).toEqual(["fn-1"]);

    // (2) 삭제: 각주 본문 정의와 참조 토큰을 문서에서 제거한다(footnoteOptions 유지 —
    // resolve는 조기 탈출하지 않고, 토큰이 없는 프레임은 재무장 대상에서 누락된다).
    doc.footnotes = undefined;
    page.children![0]!.children = {
      type: "text-frame",
      id: "tfA",
      content: ["본문 첫 줄\n본문 둘째 줄\n본문 셋째 줄\n본문 넷째 줄"],
    };
    pe.layout(page.children);
    engine.adoptPageEngines([pe]);
    engine.layout();
    const frameAfter = pe.findEngineById("tfA");
    expect(frameAfter instanceof TextFrameEngine).toBe(true);
    if (!(frameAfter instanceof TextFrameEngine)) return;
    // 엔진 재사용(reconcile) 계약 — stale 컨텍스트가 생기는 전제 조건.
    expect(frameAfter).toBe(frameBefore);
    frameAfter.layoutText();
    // stale 컨텍스트가 해제되지 않으면 삭제된 각주 본문이 유령으로 계속 렌더 된다.
    expect(frameAfter.footnoteAreaResults[0]?.blocks ?? []).toHaveLength(0);
  });
});
