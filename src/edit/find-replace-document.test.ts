import { describe, expect, it } from "vitest";
import {
  ColorRegistryEngineImpl,
  DocumentEngine,
  FontLoaderEngineImpl,
  PageEngine,
  TextFrameEngine,
} from "@/engine";
import type { DocumentData, FrameData, MasterPageData, PageData, StoryData, TextInlineData } from "@/types";
import { DEFAULT_FOOTNOTE_OPTIONS } from "@/types";
import {
  collectDocumentTextMatches,
  findTextMatchesInContent,
  type DocumentTextMatch,
} from "./find-replace";

/** 테스트 단언용 — story 절대 커버리지(공개 getter 기반, find-replace 내부와 동일 공식). */
const coverageOf = (tf: TextFrameEngine): { start: number; end: number } | null => {
  if (!tf.isThreadtextFrame) return null;
  const start = tf.contentFrom;
  const end = tf.overflowContentFrom >= 0 ? tf.overflowContentFrom : tf.totalChars;
  return end > start ? { start, end } : null;
};

// 전 테스트가 DOM 없이 엔진 픽스처만으로 수렴한다 — 이는 parked(가상화 unmount)
// 페이지 커버리지의 증명이기도 하다: 엔진 트리는 parked 페이지를 계속 소유하므로
// 수집이 마운트 상태와 무관하게 전체 문서를 커버함을 테스트 구성 자체가 보장한다.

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

/** 문단을 감싸는 절대 좌표 프레임 + 단일 textFrame을 만든다. */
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

describe("collectDocumentTextMatches (W-3)", () => {
  it("1. 두 페이지 단일 프레임: 페이지 순서 → 오프셋 순 정렬", async () => {
    const doc = baseDoc([
      makePage("p1", [makeTextFrame("f1", "tf1", "apple banana apple")]),
      makePage("p2", [makeTextFrame("f2", "tf2", "apple")]),
    ]);
    const engine = await buildDocEngine(doc);

    const matches = collectDocumentTextMatches(engine, { query: "apple" });

    expect(matches).toEqual([
      { pageId: "p1", frameId: "tf1", start: 0, end: 5, text: "apple" },
      { pageId: "p1", frameId: "tf1", start: 13, end: 18, text: "apple" },
      { pageId: "p2", frameId: "tf2", start: 0, end: 5, text: "apple" },
    ]);
    // 단일 프레임은 storyId가 없어야 한다.
    expect(matches.every((m) => m.storyId === undefined)).toBe(true);
  });

  it("2. 서로 다른 페이지의 스레드 2프레임: 스토리 1회 검색, 커버리지별 귀속, 중복 0", async () => {
    const storyText = "cat " + "word ".repeat(50) + "cat";
    const stories: StoryData[] = [{ id: "story-1", textFrameIds: ["tf-a", "tf-b"], content: storyText }];
    const doc = baseDoc(
      [
        // tf-a는 1줄(6mm)만 담아 오버플로로 tf-b에 흘러간다.
        makePage("p1", [makeTextFrame("frame-a", "tf-a", "", { width: 80, height: 6 })]),
        makePage("p2", [makeTextFrame("frame-b", "tf-b", "", { width: 80, height: 100 })]),
      ],
      { stories },
    );
    const engine = await buildDocEngine(doc);

    const matches = collectDocumentTextMatches(engine, { query: "cat" });
    const expected = findTextMatchesInContent(storyText, { query: "cat" });

    // 스토리 검색 1회 — 합계가 스토리 내 매치 수와 같고, 중복이 없다.
    expect(matches).toHaveLength(expected.length);
    const seen = new Set(matches.map((m) => `${m.start}:${m.end}`));
    expect(seen.size).toBe(matches.length);
    // storyId 채움 + 오프셋/원문이 스토리 plain 공간과 일치.
    expect(matches.every((m) => m.storyId === "story-1")).toBe(true);
    expect(matches.map((m) => [m.start, m.end, m.text])).toEqual(
      expected.map((m) => [m.start, m.end, storyText.slice(m.start, m.end)]),
    );

    // 커버리지 귀속: 첫 "cat"(오프셋 0)은 tf-a(page-1), 마지막 "cat"은 tf-b(page-2).
    const tfA = engine.findEngineById("tf-a") as TextFrameEngine;
    const tfB = engine.findEngineById("tf-b") as TextFrameEngine;
    const covA = coverageOf(tfA);
    const covB = coverageOf(tfB);
    expect(covA).not.toBeNull();
    expect(covB).not.toBeNull();
    expect(covA!.start).toBe(0);
    expect(covA!.end).toBeGreaterThan(0);

    expect(matches[0]).toMatchObject({ frameId: "tf-a", pageId: "p1", start: 0 });
    const last = matches[matches.length - 1];
    expect(last!.frameId).toBe("tf-b");
    expect(last!.pageId).toBe("p2");
  });

  it("3. 표 셀 텍스트 프레임: 행→셀→프레임 재귀로 매치 도달", async () => {
    const doc = baseDoc([
      makePage("p1", [
        {
          type: "frame",
          id: "table-container",
          position: "absolute",
          left: 0,
          top: 0,
          width: 120,
          height: 80,
          children: {
            type: "table",
            colWidths: [120],
            children: [
              {
                type: "tr",
                height: 80,
                children: [
                  {
                    type: "td",
                    id: "cell",
                    children: [makeTextFrame("cell-frame", "cell-tf", "cell apple cell")],
                  },
                ],
              },
            ],
          },
        },
      ]),
    ]);
    const engine = await buildDocEngine(doc);

    const matches = collectDocumentTextMatches(engine, { query: "apple" });

    expect(matches).toEqual([{ pageId: "p1", frameId: "cell-tf", start: 5, end: 10, text: "apple" }]);
  });

  it("4. 미오버라이드 투영 마스터 프레임 제외 / 오버라이드 프레임 포함", async () => {
    const master: MasterPageData = {
      id: "m1",
      prefix: "A",
      name: "마스터",
      pages: [
        makePage("m-slot", [
          makeTextFrame("m-text", "m-tf", "MASTER apple", { left: 10, top: 10, width: 80, height: 20 }),
        ]),
      ],
    };
    const doc = baseDoc(
      [
        // p1: 투영(미오버라이드) — 제외.
        makePage("p1", [], { masterId: "m1" }),
        // p2: 오버라이드 — 페이지 소유 프레임으로 실체화되어 포함.
        makePage(
          "p2",
          [
            makeTextFrame("overridden", "ov-tf", "OVERRIDE apple", {
              left: 10,
              top: 10,
              width: 80,
              height: 20,
              masterOriginId: "m-text",
            }),
          ],
          { masterId: "m1", overriddenMasterFrameIds: ["m-text"] },
        ),
      ],
      { masters: [master] },
    );
    const engine = await buildDocEngine(doc);

    const matches = collectDocumentTextMatches(engine, { query: "apple" });

    expect(matches).toEqual([{ pageId: "p2", frameId: "ov-tf", start: 9, end: 14, text: "apple" }]);
  });

  it("5. 잠금 제외: 자기 잠금 + 잠긴 조상(중첩/표 셀) 내부 텍스트 프레임", async () => {
    const doc = baseDoc([
      makePage("p1", [
        // 잠기지 않은 프레임 — 포함.
        makeTextFrame("f-open", "tf-open", "open apple"),
        // 자기 자신이 잠긴 프레임 — 제외.
        makeTextFrame("f-locked", "tf-locked", "locked apple", { left: 0, top: 70, lock: true }),
        // 잠긴 조상(outer) 안의 중첩 텍스트 프레임 — 제외.
        {
          type: "frame",
          id: "outer",
          position: "absolute",
          left: 0,
          top: 140,
          width: 120,
          height: 60,
          lock: true,
          children: [
            makeTextFrame("inner", "tf-nested", "nested apple", { width: 100, height: 40 }),
          ],
        },
        // 잠긴 조상(table-container) 안의 표 셀 텍스트 프레임 — 제외.
        {
          type: "frame",
          id: "table-container",
          position: "absolute",
          left: 0,
          top: 210,
          width: 120,
          height: 80,
          lock: true,
          children: {
            type: "table",
            colWidths: [120],
            children: [
              {
                type: "tr",
                height: 80,
                children: [
                  {
                    type: "td",
                    id: "cell",
                    children: [makeTextFrame("cell-frame", "cell-tf", "cell apple")],
                  },
                ],
              },
            ],
          },
        },
      ]),
    ]);
    const engine = await buildDocEngine(doc);

    const matches = collectDocumentTextMatches(engine, { query: "apple" });

    expect(matches.map((m) => m.frameId)).toEqual(["tf-open"]);
  });

  it("6. 오버셋(체인 용량 초과): 꼬리 매치가 마지막 프레임에 귀속", async () => {
    const storyText = "word ".repeat(100) + "apple";
    const stories: StoryData[] = [{ id: "story-overset", textFrameIds: ["tf-a", "tf-b"], content: storyText }];
    const doc = baseDoc(
      [
        makePage("p1", [makeTextFrame("frame-a", "tf-a", "", { width: 80, height: 6 })]),
        makePage("p2", [makeTextFrame("frame-b", "tf-b", "", { width: 80, height: 6 })]),
      ],
      { stories },
    );
    const engine = await buildDocEngine(doc);

    const matches = collectDocumentTextMatches(engine, { query: "apple" });
    const tfB = engine.findEngineById("tf-b") as TextFrameEngine;
    const covB = coverageOf(tfB);

    expect(matches).toHaveLength(1);
    const only = matches[0] as DocumentTextMatch;
    expect(only.storyId).toBe("story-overset");
    expect(only.frameId).toBe("tf-b");
    expect(only.pageId).toBe("p2");
    expect(covB).not.toBeNull();
    // 오버셋 매치는 마지막 프레임의 가시 커버리지 끝을 벗어난 오프셋에 있다.
    expect(only.start).toBeGreaterThanOrEqual(covB!.end);
  });

  it("7. 각주 본문: noteId + 커버리지 프레임 귀속", async () => {
    const noteText = "apple pie apple";
    const stories: StoryData[] = [
      { id: "s1", textFrameIds: ["tf1"], content: ["본문 ", { content: "1", footnoteId: "fn-1" }] },
    ];
    const doc = baseDoc(
      [makePage("p1", [makeTextFrame("f1", "tf1", "", { width: 80, height: 60 })])],
      {
        stories,
        footnotes: [{ id: "fn-1", content: noteText }],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, spanFootnotesAcrossColumns: false },
      },
    );
    const engine = await buildDocEngine(doc);

    const matches = collectDocumentTextMatches(engine, { query: "apple" });

    expect(matches).toHaveLength(2);
    expect(matches.every((m) => m.noteId === "fn-1")).toBe(true);
    expect(matches.every((m) => m.frameId === "tf1")).toBe(true);
    expect(matches.map((m) => [m.start, m.end, m.text])).toEqual([
      [0, 5, "apple"],
      [10, 15, "apple"],
    ]);
  });

  it("8. 각주 본문: 단일(비스레드) 문단의 각주 밴드도 검색된다", async () => {
    const noteText = "apple pie apple";
    // stories 없음 — 각주 참조를 담은 단일 문단의 밴드에 조판된다(레거시 단일
    // 페이지 등). collectNoteCoverageEntries의 단일 문단 폴백이 없으면 검색이
    // 통째로 누락된다.
    const doc = baseDoc(
      [makePage("p1", [makeTextFrame("f1", "tf1", ["본문 ", { content: "1", footnoteId: "fn-1" }])])],
      {
        footnotes: [{ id: "fn-1", content: noteText }],
        footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, spanFootnotesAcrossColumns: false },
      },
    );
    const engine = await buildDocEngine(doc);

    const matches = collectDocumentTextMatches(engine, { query: "apple" });

    expect(matches).toHaveLength(2);
    expect(matches.every((m) => m.noteId === "fn-1")).toBe(true);
    expect(matches.every((m) => m.frameId === "tf1")).toBe(true);
    expect(matches.every((m) => m.pageId === "p1")).toBe(true);
    expect(matches.every((m) => m.storyId === undefined)).toBe(true);
    expect(matches.map((m) => [m.start, m.end])).toEqual([
      [0, 5],
      [10, 15],
    ]);
  });
});
