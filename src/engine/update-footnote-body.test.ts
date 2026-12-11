import { describe, expect, it, vi } from "vitest";
import { DEFAULT_FOOTNOTE_OPTIONS, type DocumentData, type ParagraphBlockStyle } from "@/types";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { DocumentEngine } from "./document-engine";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { PageEngine } from "./page-engine";
import { TextFrameEngine } from "./text-frame-engine";

/**
 * A-1 엔진 수용 테스트 (NOTE_EDITING_SHARED_MECHANISM_IMPLEMENTATION_PLAN.md §9.3).
 *
 * 각주 본문 기록 API `updateFootnoteBody`가 다음을 증명한다:
 * 1. 기록 직후 `extractData.footnotes`가 새 본문(항상 최신) — 문서 재주입 없음
 * 2. 재배치가 소유 체인으로 한정(무관 스토리·무관 프레임의 배치 호출 0회)
 * 3. 이월 노트: 본문이 늘면 다음 프레임에 continuation 블록이 생긴다(체인 전체 갱신)
 * 4. 고아 노트: 기록만 하고 배치를 생략한다
 * 5. 국소 재배치 ≡ 전체 재조판(§9.7 불변식의 엔진 절반)
 * 6. `paragraphs` omit-when-unchanged(`updateFootnoteContent` 계약 동일)
 */

const createAndLayoutDocEngine = (doc: DocumentData): DocumentEngine => {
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
  return engine;
};

const findTextFrameEngine = (
  engine: DocumentEngine,
  frameId: string,
): TextFrameEngine => {
  const found = engine.findEngineById(frameId);
  if (found instanceof TextFrameEngine) return found;
  throw new Error(`text frame engine not found: ${frameId}`);
};

const footnoteOptions = (overrides: Partial<typeof DEFAULT_FOOTNOTE_OPTIONS> = {}) => ({
  ...DEFAULT_FOOTNOTE_OPTIONS,
  spanFootnotesAcrossColumns: false,
  ...overrides,
});

const baseDoc = (): DocumentData => ({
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
        {
          type: "frame",
          id: "fC",
          position: "absolute",
          left: 10,
          top: 60,
          width: 60,
          height: 12,
          children: { type: "text-frame", id: "tfC", content: "" },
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
      id: "s-note",
      textFrameIds: ["tfA", "tfB"],
      content: ["첫째 참조 ", { content: "1", footnoteId: "fn-1" }, "\n둘째 본문 라인\n셋째 본문 라인\n"],
    },
    {
      id: "s-other",
      textFrameIds: ["tfC"],
      content: ["무관 스토리 본문\n"],
    },
  ],
});

describe("DocumentEngine.updateFootnoteBody (A-1 엔진 기록)", () => {
  it("records the body into engine data immediately (extractData is fresh, no document re-inject)", () => {
    const engine = createAndLayoutDocEngine(baseDoc());
    const frameA = findTextFrameEngine(engine, "tfA");
    const frameB = findTextFrameEngine(engine, "tfB");

    expect(frameA.footnoteAreaResults[0]?.blocks.map((b) => b.footnoteId)).toEqual(["fn-1"]);
    expect(frameB.footnoteAreaResults[0]?.blocks ?? []).toHaveLength(0);

    const ok = engine.updateFootnoteBody("fn-1", ["새 각주 본문"]);
    expect(ok).toBe(true);

    const data = engine.extractData;
    expect(data.footnotes?.[0]?.content).toEqual(["새 각주 본문"]);
    const frameA2 = findTextFrameEngine(engine, "tfA");
    expect(frameA2.footnoteAreaResults[0]?.blocks.map((b) => b.footnoteId)).toEqual(["fn-1"]);
    const frameB2 = findTextFrameEngine(engine, "tfB");
    expect(frameB2.footnoteAreaResults[0]?.blocks ?? []).toHaveLength(0);
  });

  it("invalidates the drawList cache so the canvas repaints the edited footnote body", () => {
    const engine = createAndLayoutDocEngine(baseDoc());
    const frameA = findTextFrameEngine(engine, "tfA");

    // drawList는 각주 글리프를 chars에 포함한다(paragraph-canvas 단일 소스).
    const beforeText = frameA.drawList.chars.map((c) => c.char).join("");
    expect(beforeText).toContain("각주본문한줄");

    expect(engine.updateFootnoteBody("fn-1", ["새각주본문"])).toBe(true);

    // drawList 캐시가 컨텍스트 변경으로 무효화되지 않으면 이전 각주 본문이 남는다(회귀).
    const afterText = frameA.drawList.chars.map((c) => c.char).join("");
    expect(afterText).toContain("새각주본문");
    expect(afterText).not.toContain("각주본문한줄");
  });

  it("relays out only the owning chain (unrelated story frame layoutText is not called)", () => {
    const engine = createAndLayoutDocEngine(baseDoc());
    const frameA = findTextFrameEngine(engine, "tfA");
    const frameC = findTextFrameEngine(engine, "tfC");

    const spyA = vi.spyOn(frameA, "layoutText");
    const spyC = vi.spyOn(frameC, "layoutText");
    spyA.mockClear();
    spyC.mockClear();

    expect(engine.updateFootnoteBody("fn-1", ["변경된 각주 본문"])).toBe(true);

    expect(spyC).not.toHaveBeenCalled();
    expect(spyA).toHaveBeenCalled();

    // 동기 완결 — 반환 직후 읽기 계약(DirtyPendingError)이 유효하다.
    expect(() => engine.extractData).not.toThrow();
  });

  it("cost is independent of document scale — 4x unrelated pages still relayout nothing outside the chain (§9.6)", () => {
    const doc = baseDoc();
    for (let i = 0; i < 4; i++) {
      const pn = 3 + i;
      const frameId = `fU${i}`;
      const tfId = `tfU${i}`;
      const storyId = `s-u${i}`;
      doc.pages!.push({
        id: `p${pn}`,
        pageNumber: pn,
        width: 100,
        height: 100,
        columns: 1,
        gap: 0,
        paragraphStyle: { lineGap: 1 },
        textStyle: { fontFamily: "sans-serif", fontSize: 4 },
        children: [
          {
            type: "frame",
            id: frameId,
            position: "absolute",
            left: 10,
            top: 10,
            width: 60,
            height: 12,
            children: { type: "text-frame", id: tfId, content: "" },
          },
        ],
      });
      doc.stories!.push({ id: storyId, textFrameIds: [tfId], content: [`무관 ${i}\n`] });
    }

    const engine = createAndLayoutDocEngine(doc);
    const spies: ReturnType<typeof vi.spyOn>[] = [];
    for (let i = 0; i < 4; i++) {
      spies.push(vi.spyOn(findTextFrameEngine(engine, `tfU${i}`), "layoutText"));
    }
    for (const s of spies) s.mockClear();

    expect(engine.updateFootnoteBody("fn-1", ["늘어난 각주 본문"])).toBe(true);

    for (const s of spies) {
      expect(s).not.toHaveBeenCalled();
    }
  });

  it("grows the body so the carry-over continuation block moves to the next chain frame", () => {
    // 밴드가 컬럼보다 크면 엔진은 본문을 유지하고 각주를 미배치로 둔다(verify-note-edit
    // 체인 픽스처와 동일 기하 — tfA 30·tfB 40·lineGap 1.4 — 에서만 부분 적합·이월이 성립한다).
    const carryDoc = (): DocumentData => {
      const doc = baseDoc();
      doc.paragraphStyle = { lineGap: 1.4 };
      doc.footnoteOptions = footnoteOptions({ allowSplitFootnotes: true });
      const p = doc.pages?.[0];
      if (p === undefined) throw new Error("page missing");
      p.paragraphStyle = { lineGap: 1.4 };
      const frames = p.children ?? [];
      const fA = frames.find((f) => f.type === "frame" && f.id === "fA");
      const fC = frames.find((f) => f.type === "frame" && f.id === "fC");
      if (fA === undefined || fC === undefined) throw new Error("frames missing");
      fA.width = 80;
      fA.height = 30;
      fC.width = 80;
      fC.height = 40;
      fC.top = 45;
      return doc;
    };
    const engine = createAndLayoutDocEngine(carryDoc());
    const frameB = findTextFrameEngine(engine, "tfB");
    expect(frameB.footnoteAreaResults[0]?.blocks ?? []).toHaveLength(0);

    const longBody = Array.from({ length: 8 }, (_, i) => `각주 라인 ${i + 1}`).join("\n");
    expect(engine.updateFootnoteBody("fn-1", [longBody])).toBe(true);

    const frameB2 = findTextFrameEngine(engine, "tfB");
    const blocks = frameB2.footnoteAreaResults[0]?.blocks.filter((b) => b.footnoteId === "fn-1") ?? [];
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks[0]?.isContinuation).toBe(true);
    const frameA2 = findTextFrameEngine(engine, "tfA");
    expect(frameA2.footnoteAreaResults[0]?.blocks.filter((b) => b.footnoteId === "fn-1").length).toBeGreaterThan(0);
  });

  it("records an orphan note without any layout (no reference token anywhere)", () => {
    const doc = baseDoc();
    doc.footnotes = [...(doc.footnotes ?? []), { id: "fn-noRef", content: ["묶이지 않은 본문"] }];
    const engine = createAndLayoutDocEngine(doc);
    const frameA = findTextFrameEngine(engine, "tfA");

    const spyA = vi.spyOn(frameA, "layoutText");
    spyA.mockClear();

    expect(engine.updateFootnoteBody("fn-noRef", ["고아 본문"])).toBe(true);
    expect(spyA).not.toHaveBeenCalled();

    const data = engine.extractData;
    const orphan = data.footnotes?.find((f) => f.id === "fn-noRef");
    expect(orphan?.content).toEqual(["고아 본문"]);

    expect(engine.updateFootnoteBody("fn-missing", ["없음"])).toBe(false);
  });

  it("chain-limited relayout produces the same band geometry as a full re-layout (국소 ≡ 전체)", () => {
    const engine = createAndLayoutDocEngine(baseDoc());

    const longBody = Array.from({ length: 8 }, (_, i) => `국소 전체 비교 라인 ${i + 1}`).join("\n");
    expect(engine.updateFootnoteBody("fn-1", [longBody])).toBe(true);

    const frameA = findTextFrameEngine(engine, "tfA");
    const frameB = findTextFrameEngine(engine, "tfB");
    const local = JSON.stringify([frameA.footnoteAreaResults, frameB.footnoteAreaResults]);

    engine.layout();

    const frameA2 = findTextFrameEngine(engine, "tfA");
    const frameB2 = findTextFrameEngine(engine, "tfB");
    const full = JSON.stringify([frameA2.footnoteAreaResults, frameB2.footnoteAreaResults]);
    expect(full).toBe(local);
  });

  it("saved extractData rebuilt in a fresh engine reproduces the edited geometry (§9.7 ①≡③)", () => {
    const engine = createAndLayoutDocEngine(baseDoc());

    const longBody = Array.from({ length: 8 }, (_, i) => `저장 재조립 라인 ${i + 1}`).join("\n");
    expect(engine.updateFootnoteBody("fn-1", [longBody])).toBe(true);

    // ① 편집 엔진의 각주 글리프 기하(화면) — printPostData.footnoteRules의 단일 소스
    const editedA = findTextFrameEngine(engine, "tfA").footnoteAreaResults;
    const editedB = findTextFrameEngine(engine, "tfB").footnoteAreaResults;

    // ③ 저장 데이터(extractData)를 새 엔진에 전체 조판
    const saved = engine.extractData;
    const fresh = createAndLayoutDocEngine(saved);
    const freshA = findTextFrameEngine(fresh, "tfA").footnoteAreaResults;
    const freshB = findTextFrameEngine(fresh, "tfB").footnoteAreaResults;

    expect(JSON.stringify([freshA, freshB])).toBe(JSON.stringify([editedA, editedB]));
  });

  it("applies paragraphs omit-when-unchanged (same reference keeps value, omitted preserves)", () => {
    const engine = createAndLayoutDocEngine(baseDoc());
    expect(engine.extractData.footnotes?.[0]?.paragraphs).toBeUndefined();

    const blocks: ParagraphBlockStyle[] = [{ textStyle: { fontWeight: 700 } }];
    expect(engine.updateFootnoteBody("fn-1", ["문단 편집 본문"], blocks)).toBe(true);
    expect(engine.extractData.footnotes?.[0]?.paragraphs).toEqual(blocks);

    // 같은 참조 재전달 — 참조가 동일하므로 문단 블록은 유지된다.
    expect(engine.updateFootnoteBody("fn-1", ["문단 유지 본문"], blocks)).toBe(true);
    expect(engine.extractData.footnotes?.[0]?.paragraphs).toEqual(blocks);

    // 전달 없음 — 기존 문단 블록 참조 유지 (updateFootnoteContent 계약과 동일).
    expect(engine.updateFootnoteBody("fn-1", ["문단 유지 본문 2"])).toBe(true);
    expect(engine.extractData.footnotes?.[0]?.paragraphs).toEqual(blocks);
  });
});
