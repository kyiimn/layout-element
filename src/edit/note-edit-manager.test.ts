// @vitest-environment jsdom
/**
 * 각주 본문 인컨텍스트 편집(계획 WU-C) — EditManager 상태 머신 통합 테스트.
 *
 * noteFocusChange 이벤트 계약, 논리 커서 갱신(no-event), 커밋 단일 경로
 * (`setNoteBodyText` = spliceNoteContent + updateFootnoteContent — 1 Undo·런
 * 보존), 무변경 스킵, 모드 전환/리셋 정리를 검증한다.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { LayoutTextFrameElement } from "@/components/layout/text-frame.element";
import { LayoutFrameElement } from "@/components/layout/frame.element";
import { EditManager } from "./edit-manager";
import { ColorRegistry } from "@/resource/color-registry";
import type { DocumentData, FrameData, ParagraphBlockStyle, TextFrameData, TextInlineData } from "@/types";
import { DEFAULT_FOOTNOTE_OPTIONS, DEFAULT_ENDNOTE_OPTIONS } from "@/types";

const ensureJsdomShims = (): void => {
  if (!globalThis.CSS) {
    globalThis.CSS = { escape: (s: string) => s } as typeof CSS;
  }
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    clearRect: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    fillText: () => {},
    strokeText: () => {},
    measureText: () => ({ width: 10 }),
    save: () => {},
    restore: () => {},
    translate: () => {},
    scale: () => {},
    rotate: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    stroke: () => {},
    fill: () => {},
    clip: () => {},
    rect: () => {},
    setTransform: () => {},
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 400, 600),
  );
  const sheetStore = new WeakMap<HTMLStyleElement, CSSStyleSheet>();
  Object.defineProperty(HTMLStyleElement.prototype, "sheet", {
    configurable: true,
    get(this: HTMLStyleElement) {
      if (!sheetStore.has(this)) {
        const rules: unknown[] = [];
        sheetStore.set(this, {
          cssRules: rules as unknown as CSSRuleList,
          insertRule: (rule: string, index = rules.length): number => {
            const styleObj = new Proxy(
              { setProperty: () => {}, removeProperty: () => "" } as unknown as Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string) => string },
              {
                set: (target, prop, value) => {
                  target[String(prop)] = String(value);
                  return true;
                },
              },
            );
            rules.splice(index, 0, { cssText: rule, style: styleObj } as unknown as { cssText: string });
            return index;
          },
          deleteRule: (index: number): void => {
            rules.splice(index, 1);
          },
        } as unknown as CSSStyleSheet);
      }
      return sheetStore.get(this) as CSSStyleSheet;
    },
  });
};

const makeBaseDoc = (): DocumentData => ({
  id: "doc-note-edit",
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: "sans-serif", fontSize: 4 },
  colors: { K100: { c: 0, m: 0, y: 0, k: 255 } },
  pages: [
    {
      id: "page-1",
      pageNumber: 1,
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      children: [
        {
          id: "frame-1",
          type: "frame",
          position: "absolute",
          left: 15,
          top: 15,
          width: 120,
          height: 50,
          children: {
            id: "tf-1",
            type: "text-frame",
            content: ["본문 문단"],
          },
        },
      ],
    },
  ],
});

describe("in-context note editing — EditManager state machine (WU-C)", () => {
  beforeEach(async () => {
    ensureJsdomShims();
    await ColorRegistry.getInstance().init({
      K100: { c: 0, m: 0, y: 0, k: 255 },
    });
  });

  it("focusNote dispatches noteFocusChange; moveNoteCaret and no-op setNoteBodyText do not", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();
    const manager = new EditManager(docEl);
    const fn = manager.insertFootnote("각주 본문", { frameId: "tf-1", offset: 3 });
    expect(fn).not.toBeNull();

    const focusEvents: (string | null)[] = [];
    manager.addEventListener("noteFocusChange", (ev) => {
      focusEvents.push(ev.noteFocusDetail?.footnoteId ?? null);
    });
    const mutationSpy = vi.fn();
    manager.addEventListener("documentMutation", mutationSpy);

    manager.focusNote(fn!.id, 0);
    expect(manager.focusedNote).toEqual({ footnoteId: fn!.id, noteOffset: 0, bias: "start", selection: null });
    expect(focusEvents).toEqual([fn!.id]);

    // 커서 이동 — 선택 상태 갱신 포함, 이벤트 없음
    manager.moveNoteCaret(3, null);
    expect(manager.focusedNote).toEqual({ footnoteId: fn!.id, noteOffset: 3, bias: "start", selection: null });
    expect(focusEvents).toHaveLength(1);

    // 무변경 커밋 — 커밋 없이 커서만 반영
    const ok = manager.setNoteBodyText("각주 본문", 3);
    expect(ok).toBe(false);
    expect(mutationSpy).not.toHaveBeenCalled();

    // 블러 — null 이벤트
    manager.blurNote();
    expect(manager.focusedNote).toBeNull();
    expect(focusEvents).toEqual([fn!.id, null]);

    docEl.remove();
  });

  it("setNoteBodyText splices run-preserving content in one commit", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();
    const manager = new EditManager(docEl);
    const fn = manager.insertFootnote("본문", { frameId: "tf-1", offset: 2 });
    expect(fn).not.toBeNull();

    const boldStyle = { fontWeight: 700 };
    const rich: (string | TextInlineData)[] = [
      "가",
      { content: "볼드", textInlineStyle: boldStyle },
      "다",
    ];
    manager.updateFootnoteContent(fn!.id, rich);
    const stored = docEl.data.footnotes?.find((f) => f.id === fn?.id)?.content as (string | TextInlineData)[];
    expect(stored).toEqual(rich);
    const boldRef = (stored[1] as TextInlineData).textInlineStyle;

    manager.focusNote(fn!.id, 4);
    const textChangeSpy = vi.fn();
    manager.addEventListener("textChange", textChangeSpy);
    // A-2 기록 경로 단일 — 본문 타이핑은 구조 변이 커밋(`documentMutation`, host.data
    // 재주입)을 쓰지 않는다. 노트 추가·삭제·변환만 그 경로의 소유자다.
    const documentMutationSpy = vi.fn();
    manager.addEventListener("documentMutation", documentMutationSpy);

    // 본문 뒤에 타이핑 — 변경된 런만 스플라이스, 진한 런은 필드·스타일 원본 유지
    expect(manager.setNoteBodyText("가볼드다라", 5)).toBe(true);
    expect(textChangeSpy).toHaveBeenCalledTimes(1);
    expect(documentMutationSpy).not.toHaveBeenCalled();
    const committed = docEl.data.footnotes?.find((f) => f.id === fn?.id);
    expect(committed?.content).toEqual([
      "가",
      { content: "볼드", textInlineStyle: { fontWeight: 700 } },
      "다라",
    ]);
    const committedBold = (committed?.content as TextInlineData[])[1];
    expect(committedBold?.textInlineStyle).toBe(boldRef);

    // 커밋 후 커서 반영
    expect(manager.focusedNote).toEqual({ footnoteId: fn!.id, noteOffset: 5, bias: "start", selection: null });

    docEl.remove();
  });

  it("newline editing splices paragraph blocks through setNoteBodyText", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();
    const manager = new EditManager(docEl);
    const fn = manager.insertFootnote("두 번째 블록", { frameId: "tf-1", offset: 2 });
    expect(fn).not.toBeNull();

    const noteParagraphs = [
      { styleName: "첫", paragraphStyle: { leftIndent: 1 } },
      { styleName: "둘", paragraphStyle: { leftIndent: 2 } },
    ] as ParagraphBlockStyle[];
    manager.updateFootnoteContent(fn!.id, "첫 문단\n둘째 문단", noteParagraphs);

    manager.focusNote(fn!.id, 10);
    // 뒤에 \n 추가 → 3 블록, 마지막 블록이 앞 블록(둘째) 스타일을 계승
    expect(manager.setNoteBodyText("첫 문단\n둘째 문단\n셋째", 13)).toBe(true);
    const committed = docEl.data.footnotes?.find((f) => f.id === fn?.id);
    expect(committed?.content).toEqual(["첫 문단\n둘째 문단\n셋째"]);
    expect(committed?.paragraphs).toHaveLength(3);
    expect(committed?.paragraphs?.[0]?.styleName).toBe("첫");
    expect(committed?.paragraphs?.[1]?.styleName).toBe("둘");
    // 계승 — 신규 블록이 분할 전 블록의 문단 스타일을 복제 받는다
    expect(committed?.paragraphs?.[2]?.styleName).toBe("둘");
    expect(committed?.paragraphs?.[2]?.paragraphStyle).toEqual({ leftIndent: 2 });

    docEl.remove();
  });

  it("transitions exclusively between text-frame editing and note editing (WU-C 상호 배타)", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();
    // 문서 요소 소유 EditManager — DOM 컨트롤러(textarea focus)가 귀속하는
    // 인스턴스다. 별도 인스턴스에서는 텍스트 포커스 상태가 이 manager에 반영되지 않는다.
    const manager = docEl.editManager;
    const fn = manager.insertFootnote("각주 본문", { frameId: "tf-1", offset: 3 });
    expect(fn).not.toBeNull();
    const tfEl = docEl.querySelector("#tf-1");
    expect(tfEl).not.toBeNull();
    const tf = tfEl as LayoutTextFrameElement;

    const focusEvents: (string | null)[] = [];
    manager.addEventListener("noteFocusChange", (ev) => {
      focusEvents.push(ev.noteFocusDetail?.footnoteId ?? null);
    });

    // 텍스트 편집 포커스 확보 → focusNote: 텍스트 포커스가 해제되고 note 포커스만 남는다
    expect(manager.focusTextFrame(tf as LayoutTextFrameElement, { cursorOffset: 3 })).toBe(true);
    expect(manager.focusedTextFrame).not.toBeNull();
    manager.focusNote(fn!.id, 0);
    expect(manager.focusedNote).toEqual({ footnoteId: fn!.id, noteOffset: 0, bias: "start", selection: null });
    expect(manager.focusedTextFrame).toBeNull();

    // 역방향 — note 편집 중 focusTextFrame: note 포커스가 해제되고 텍스트 포커스만 남는다
    expect(manager.focusTextFrame(tf as LayoutTextFrameElement, { cursorOffset: 1 })).toBe(true);
    expect(manager.focusedNote).toBeNull();
    expect(manager.focusedTextFrame).not.toBeNull();
    // note 세션 소멸 이벤트(null) 발행 확인
    expect(focusEvents).toContain(null);

    docEl.remove();
  });

  it("clears note focus on textEditMode off and reset", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();
    const manager = new EditManager(docEl);
    const fn = manager.insertFootnote("각주 본문", { frameId: "tf-1", offset: 3 });
    manager.focusNote(fn!.id, 0);
    expect(manager.focusedNote).not.toBeNull();

    // 본문 편집 모드 진입 후 해제 — 해제 시 note 포커스도 정리
    manager.textEditMode = true;
    manager.textEditMode = false;
    expect(manager.focusedNote).toBeNull();

    manager.focusNote(fn!.id, 1);
    manager.reset();
    expect(manager.focusedNote).toBeNull();

    docEl.remove();
  });

  it("readFootnote returns the live note", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();
    const manager = new EditManager(docEl);
    const fn = manager.insertFootnote("각주 본문", { frameId: "tf-1", offset: 3 });
    expect(manager.readFootnote(fn!.id)?.content).toBe("각주 본문");
    expect(manager.readFootnote("fn-missing")).toBeUndefined();
    docEl.remove();
  });

  it("getNoteReferenceNumbers returns the engine numbering the body references commit (startAt·style·restart 반영)", () => {
    ensureJsdomShims();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = {
      id: "doc-note-numbers",
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      colors: { K100: { c: 0, m: 0, y: 0, k: 255 } },
      endnoteOptions: { ...DEFAULT_ENDNOTE_OPTIONS, numberingStyle: "koreanHangul", startAt: 3, restartEvery: "story" },
      endnotes: [{ id: "en-1", content: "첫 미주" }, { id: "en-2", content: "둘째 미주" }],
      stories: [
        { id: "s1", textFrameIds: ["tf1"], content: ["본문1", { content: "1", endnoteId: "en-1" }] },
        { id: "s2", textFrameIds: ["tf2"], content: ["본문2", { content: "1", endnoteId: "en-2" }] },
      ],
      pages: [
        {
          id: "page-1",
          pageNumber: 1,
          width: 210,
          height: 297,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [
            { id: "frame-1", type: "frame", position: "absolute", left: 15, top: 15, width: 120, height: 50, children: { type: "text-frame", id: "tf1" } },
            { id: "frame-2", type: "frame", position: "absolute", left: 15, top: 200, width: 120, height: 50, children: { type: "text-frame", id: "tf2" } },
          ],
        },
      ],
    };
    docEl.layout();
    const manager = docEl.editManager;
    const numbers = manager.getNoteReferenceNumbers();
    expect(numbers).toBeDefined();
    // 번호 스타일(koreanHangul)·시작 번호(startAt 3) — 행 순서 인덱스(1)가 아니라 엔진 산출이다
    expect(numbers?.endnotes.get("en-1")?.referenceText).toBe("다");
    expect(numbers?.footnotes.size).toBe(0);
    // restartEvery 'story' — 두 번째 스토리 미주도 스토리 시작값에서 재시작한다
    expect(numbers?.endnotes.get("en-2")?.referenceText).toBe("다");
    // orderedEndnoteIds = 번호 발생 순서(문서 읽기 순서) — 목록 정렬의 엔진 소스다
    expect(numbers?.orderedEndnoteIds).toEqual(["en-1", "en-2"]);
    docEl.remove();
  });

  it("collects block coverages across a frame chain (WU-E)", () => {
    ensureJsdomShims();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    const noteText = "가나다라마바사아자차카타파하 ABCDEFGHIJKLMNOPQRSTUVWXYZ 1234567890 ".repeat(12);
    docEl.data = {
      id: "doc-note-chain",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, allowSplitFootnotes: true, spanFootnotesAcrossColumns: false },
      footnotes: [{ id: "fn-1", content: noteText }],
      stories: [{ id: "s1", textFrameIds: ["tf1", "tf2"], content: ["본문", { content: "1", footnoteId: "fn-1" }] }],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [
            { id: "f1", type: "frame", position: "absolute", left: 0, top: 0, width: 80, height: 30, children: { type: "text-frame", id: "tf1" } },
            { id: "f2", type: "frame", position: "absolute", left: 0, top: 40, width: 80, height: 40, children: { type: "text-frame", id: "tf2" } },
          ],
        },
      ],
    };
    docEl.layout();
    docEl.layout();
    const manager = new EditManager(docEl);
    const coverages = manager.getNoteBlockCoverages("fn-1");
    expect(coverages.length).toBeGreaterThanOrEqual(2);
    // 블록 슬라이스 계약 — note-논리 구간 단조·연속, 첫 블록은 0에서 시작
    expect(coverages[0]?.start).toBe(0);
    for (let i = 1; i < coverages.length; i++) {
      expect(coverages[i]?.start).toBe(coverages[i - 1]?.end);
      expect(coverages[i]?.start).toBeGreaterThan(coverages[i - 1]!.start);
    }
    // 마지막 커버리지는 본문 끝으로 닫힌다 (overflow 미배치 꼬리 포함)
    const last = coverages[coverages.length - 1]!;
    expect(last.end).toBe(noteText.length);
    // 체인 베이스 — 후속 프레임의 엔진 로컬 시작은 0 (프레임 간 누적은 체인 베이스가 소유)
    const tf1El = docEl.querySelector("#tf1") as LayoutTextFrameElement;
    const tf2El = docEl.querySelector("#tf2") as LayoutTextFrameElement;
    expect(manager.getFootnoteChainDisplayBase("fn-1", tf1El)).toBe(0);
    expect(manager.getFootnoteChainDisplayBase("fn-1", tf2El)).toBe(coverages[0]!.displayChars);
    docEl.remove();
  });

  it("orders note block coverages by the story chain, not DOM order (WU-M)", () => {
    ensureJsdomShims();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    const noteText = "가나다라마바사아자차카타파하 ABCDEFGHIJKLMNOPQRSTUVWXYZ 1234567890 ".repeat(12);
    docEl.data = {
      id: "doc-note-chain-order",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, allowSplitFootnotes: true, spanFootnotesAcrossColumns: false },
      footnotes: [{ id: "fn-1", content: noteText }],
      // 체인 순서 = tf2 → tf1 (DOM 문서 순서 tf1 → tf2와 역순)
      stories: [{ id: "s1", textFrameIds: ["tf2", "tf1"], content: ["본문", { content: "1", footnoteId: "fn-1" }] }],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [
            { id: "f1", type: "frame", position: "absolute", left: 0, top: 0, width: 80, height: 30, children: { type: "text-frame", id: "tf1" } },
            { id: "f2", type: "frame", position: "absolute", left: 0, top: 40, width: 80, height: 40, children: { type: "text-frame", id: "tf2" } },
          ],
        },
      ],
    };
    docEl.layout();
    docEl.layout();
    const manager = new EditManager(docEl);
    const coverages = manager.getNoteBlockCoverages("fn-1");
    expect(coverages.length).toBeGreaterThanOrEqual(2);
    // 커버리지 순서 = 체인(스토리) 순서 — 첫 커버리지는 tf2(체인 선두), tf1은 이월 후속
    expect(coverages[0]!.frameId).toBe("tf2");
    expect(coverages[coverages.length - 1]!.frameId).toBe("tf1");
    // 체인 베이스 — tf1의 표시 시작 = tf2 블록 문자 수 합(parked 여부와 무관)
    const tf1El = docEl.querySelector("#tf1") as LayoutTextFrameElement;
    const tf2Chars = coverages.filter((c) => c.frameId === "tf2").reduce((a, c) => a + c.displayChars, 0);
    expect(manager.getFootnoteChainDisplayBase("fn-1", tf1El)).toBe(tf2Chars);
    docEl.remove();
  });

  it("applies inline style to the note selection in one commit (WU-F)", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();
    const manager = new EditManager(docEl);
    const fn = manager.insertFootnote("본문", { frameId: "tf-1", offset: 2 });
    expect(fn).not.toBeNull();

    const boldRef = { fontWeight: 700 };
    manager.updateFootnoteContent(fn!.id, ["가", "중", { content: "볼드", textInlineStyle: boldRef }, "다"]);
    manager.focusNote(fn!.id, 4);
    manager.moveNoteCaret(4, { start: 1, end: 4 });
    const textChangeSpy = vi.fn();
    manager.addEventListener("textChange", textChangeSpy);

    // 선택 [1, 4)에 굵게 — 단일 진입점(applyTextStyle)에서 note로 라우팅
    expect(manager.applyTextStyle({ fontWeight: 700 })).toBe(true);
    expect(textChangeSpy).toHaveBeenCalledTimes(1);
    const committed = docEl.data.footnotes?.find((f) => f.id === fn?.id);
    const items = (committed?.content ?? []) as (string | TextInlineData)[];
    // [1,4): "중" + "볼드"가 굵게, 앞 런("가")·뒤("다")는 불변
    expect(items).toEqual([
      "가",
      { content: "중볼드", textInlineStyle: { fontWeight: 700 } },
      "다",
    ]);
    // 런 보존 — 기존 진한 런의 내용이 선택 범위에 통합된다(applyStyleToRange 병합 계약)
    const boldRun = (items.find((c): c is TextInlineData => typeof c !== "string") ?? null);
    expect(boldRun?.content).toBe("중볼드");
    expect(boldRun?.textInlineStyle).toEqual({ fontWeight: 700 });

    // 커서 상태(선택 없음) — 커서 기반 적용은 pending으로 보류된다(이후 입력에 적용)
    manager.moveNoteCaret(4, null);
    expect(manager.applyTextStyle({ fontWeight: 700 })).toBe(true);
    expect(manager.pendingNextStyle?.fontWeight).toBe(700);
    // pending 타이핑 — 삽입 런이 pending 스타일로 커밋되고 pending은 유지된다
    expect(manager.setNoteBodyText("가중볼드굵다", 5)).toBe(true);
    const typed = (docEl.data.footnotes?.find((f) => f.id === fn?.id)?.content ?? []) as (string | TextInlineData)[];
    const typedBold = typed.find((c): c is TextInlineData => typeof c === "string" ? false :
      (c as TextInlineData).content === "굵" && (c as TextInlineData).textInlineStyle?.fontWeight === 700);
    expect(typedBold).toBeDefined();
    expect(manager.pendingNextStyle).toBeDefined();

    // 문단 patch — 각주 문단 블록에 적용 (B-4a)
    expect(manager.applyTextStyle({}, { lineGap: 1.5 })).toBe(true);
    expect(docEl.data.footnotes?.find((f) => f.id === fn?.id)?.paragraphs?.[0]?.paragraphStyle?.lineGap).toBe(1.5);

    docEl.remove();
  });

  it("applies and clears a character style name on the note selection (WU-F)", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();
    const manager = new EditManager(docEl);
    const fn = manager.insertFootnote("각주 본문", { frameId: "tf-1", offset: 3 });
    expect(fn).not.toBeNull();

    manager.focusNote(fn!.id, 4);
    manager.moveNoteCaret(4, { start: 0, end: 2 });
    expect(manager.applyCharacterStyleName("인용")).toBe(true);
    const committed = docEl.data.footnotes?.find((f) => f.id === fn?.id);
    const first = (committed?.content ?? [])[0] as TextInlineData;
    expect(first?.characterStyleName).toBe("인용");

    // 해제 — null 적용
    expect(manager.applyNoteCharacterStyleName(null)).toBe(true);
    const cleared = docEl.data.footnotes?.find((f) => f.id === fn?.id);
    expect(typeof cleared?.content?.[0]).toBe("string");
    expect(((cleared?.content ?? [])[0] as TextInlineData).characterStyleName).toBeUndefined();

    docEl.remove();
  });

  it("B-4a — note focus applies paragraph commands to the note, not the selected other frame", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    const doc = makeBaseDoc();
    (doc.pages![0]!.children as FrameData[]).push({
      id: "frame-2",
      type: "frame",
      position: "absolute",
      left: 15,
      top: 80,
      width: 120,
      height: 50,
      children: { id: "tf-2", type: "text-frame", content: ["다른 프레임 본문"] },
    });
    const frame1 = doc.pages?.[0]?.children?.[0] as FrameData | undefined;
    if (frame1 === undefined) throw new Error("frame1 missing");
    (frame1.children as TextFrameData).content = ["본문 ", { content: "1", footnoteId: "fn-1" }];
    doc.footnotes = [{ id: "fn-1", content: ["각주 본문"] }];

    docEl.data = doc;
    docEl.layout();
    docEl.layout();
    const manager = docEl.editManager;
    const frame2 = docEl.querySelector("#frame-2") as LayoutFrameElement;
    const tf2 = docEl.querySelector("#tf-2") as LayoutTextFrameElement;
    manager.selectLayout(frame2);
    manager.focusNote("fn-1", 0);
    expect(manager.focusedNote?.footnoteId).toBe("fn-1");

    // 명명 문단 스타일 — 각주 본문 블록에 기록, 다른 프레임은 불변
    expect(manager.applyStyleName("제목")).toBe(true);
    expect(tf2.styleName).toBeUndefined();
    expect(docEl.data.footnotes?.find((f) => f.id === "fn-1")?.paragraphs?.[0]?.styleName).toBe("제목");

    // "적용 후 다음" — 각주 문단 블록에도 적용되며 다른 프레임은 불변
    expect(manager.applyStyleNameThenNext("제목")).toBe(true);
    expect(tf2.styleName).toBeUndefined();
    expect(docEl.data.footnotes?.find((f) => f.id === "fn-1")?.paragraphs?.[0]?.styleName).toBe("제목");

    // 문단 속성 — 각주 본문 블록에 기록, 다른 프레임은 불변
    expect(manager.applyTextStyle({}, { textAlign: "right" })).toBe(true);
    expect(tf2.styleName).toBeUndefined();
    const paraNote = docEl.data.footnotes?.find((f) => f.id === "fn-1");
    expect(paraNote?.paragraphs?.[0]?.paragraphStyle?.textAlign).toBe("right");

    // 각주 본문 텍스트는 불변
    expect(((paraNote?.content ?? []) as (string | TextInlineData)[]).join("")).toBe("각주 본문");

    docEl.remove();
  });

  it("B-5 — captureEditingFocus/restoreEditingFocus round-trips the note surface", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();
    const manager = new EditManager(docEl);
    const fn = manager.insertFootnote("각주 본문", { frameId: "tf-1", offset: 3 });
    expect(fn).not.toBeNull();

    // 각주 표면 라운드트립 (본문 표면 복귀는 layout-editor 통합 테스트가 소유)
    manager.focusNote(fn!.id, 4);
    const noteRef = manager.captureEditingFocus();
    expect(noteRef).toMatchObject({ kind: "note", footnoteId: fn!.id, noteOffset: 4 });
    manager.blurNote();
    expect(manager.focusedNote).toBeNull();
    manager.restoreEditingFocus(noteRef!);
    expect(manager.focusedNote?.footnoteId).toBe(fn!.id);
    expect(manager.focusedNote?.noteOffset).toBe(4);

    docEl.remove();
  });

  it("C2/C3/M6 — note selection currentStyle, reset() session cleanup, extractStyleOverrideForRedefine isolation, and list/override routing", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    const doc = makeBaseDoc();
    doc.styles = [
      { name: "본문", type: "paragraph", paragraphStyle: { textAlign: "left" }, textStyle: { fontSize: 10 } },
      { name: "목록", type: "paragraph", paragraphStyle: { listStyle: { type: "bullet", level: 0 } }, textStyle: { fontSize: 10 } },
    ];
    const frame1 = doc.pages?.[0]?.children?.[0] as FrameData | undefined;
    if (frame1 === undefined) throw new Error("frame1 missing");
    (frame1.children as TextFrameData).styleName = "본문";
    (frame1.children as TextFrameData).paragraphStyle = { spaceAfter: 5 };
    (frame1.children as TextFrameData).content = ["본문 ", { content: "1", footnoteId: "fn-1" }];
    doc.footnotes = [
      {
        id: "fn-1",
        content: [{ content: "첫째", textInlineStyle: { fontWeight: 700 } }, { content: "둘째", textInlineStyle: { fontWeight: 400 } }],
        paragraphs: [{ styleName: "목록", paragraphStyle: { textAlign: "right" } }],
      },
    ];
    docEl.data = doc;
    docEl.layout();
    docEl.layout();

    const manager = new EditManager(docEl);
    const tf1 = docEl.querySelector("#tf-1") as LayoutTextFrameElement;
    manager.focusNote("fn-1", 0, tf1);

    // C2: 비접힘 선택 시 fontWeight 혼합으로 생략되고, 문단 스타일은 유효 스타일+오버라이드를 반영한다.
    manager.moveNoteCaret(4, { start: 0, end: 4 });
    const selStyle = manager.currentStyle;
    expect(selStyle?.textStyle.fontWeight).toBeUndefined();
    expect(selStyle?.paragraphStyleName).toBe("목록");
    expect(selStyle?.paragraphStyleNameOverride).toBe(true);
    expect(selStyle?.paragraphStyle.textAlign).toBe("right");

    // C3: extractStyleOverrideForRedefine은 호스트 프레임(본문/lineHeight=1.8)이 아니라 노트의 오버라이드를 추출한다.
    const redefine = manager.extractStyleOverrideForRedefine("paragraph");
    expect(redefine?.styleName).toBe("목록");
    expect(redefine?.paragraphStylePatch).toEqual({ textAlign: "right" });

    // M6: indentList / clearParagraphStyleOverrides / clearCharacterStyleOverrides 각주 라우팅
    expect(manager.indentList(1)).toBe(true);
    expect(docEl.data.footnotes?.[0]?.paragraphs?.[0]?.paragraphStyle?.listStyle?.level).toBe(1);
    expect(manager.clearCharacterStyleOverrides()).toBe(true);
    expect(manager.clearParagraphStyleOverrides()).toBe(true);
    expect(docEl.data.footnotes?.[0]?.paragraphs?.[0]?.paragraphStyle).toBeUndefined();

    // C3: reset()은 noteEditSession을 누수 없이 정리하고 noteFocusChange(null)을 발행한다.
    const noteFocusEvents: (string | null)[] = [];
    manager.addEventListener("noteFocusChange", (e) => noteFocusEvents.push(e.footnoteId ?? null));
    expect(manager.noteEditSession).not.toBeNull();
    manager.reset();
    expect(manager.focusedNote).toBeNull();
    expect(manager.noteEditSession).toBeNull();
    expect(noteFocusEvents).toContain(null);

    docEl.remove();
  });

  it("각주 포커스 상태에서 Tab 이동 시 첫 프레임(0번)이 아니라 호스트 프레임 다음 프레임으로 이동한다", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = {
      id: "doc-note-tab",
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: { fontFamily: "sans-serif", fontSize: 4 },
      footnotes: [{ id: "fn-1", content: "각주" }],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 210,
          height: 297,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [
            { id: "f1", type: "frame", position: "absolute", left: 10, top: 10, width: 80, height: 30, children: { type: "text-frame", id: "tf-1", content: "첫째" } },
            { id: "f2", type: "frame", position: "absolute", left: 10, top: 50, width: 80, height: 60, children: { type: "text-frame", id: "tf-2", content: ["둘째", { content: "1", footnoteId: "fn-1" }] } },
            { id: "f3", type: "frame", position: "absolute", left: 10, top: 120, width: 80, height: 30, children: { type: "text-frame", id: "tf-3", content: "셋째" } },
          ],
        },
      ],
    };
    docEl.layout();
    docEl.layout();

    const manager = docEl.editManager;
    manager.textEditMode = true;
    const tf2 = docEl.querySelector("#tf-2") as LayoutTextFrameElement;
    manager.focusNote("fn-1", 0, tf2);

    expect(manager.navigateByTab(false)).toBe(true);
    expect(manager.focusedNote).toBeNull();
    expect(manager.focusedTextFrame?.id).toBe("tf-3");

    docEl.remove();
  });

  it("hiding the host frame blurs active noteEditSession and clears focusedNote", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();
    const manager = docEl.editManager;
    manager.textEditMode = true;
    const fn = manager.insertFootnote("각주 본문", { frameId: "tf-1", offset: 3 });
    expect(fn).not.toBeNull();
    const tf1 = docEl.querySelector("#tf-1") as LayoutTextFrameElement;
    const hostFrame = tf1.parentElement as import("@/components").LayoutFrameElement;
    if (fn) {
      manager.focusNote(fn.id, 1, tf1);
    }
    expect(manager.focusedNote).not.toBeNull();
    expect(manager.noteEditSession).not.toBeNull();

    manager.setFrameVisibility([hostFrame.id], false);
    expect(manager.focusedNote).toBeNull();
    expect(manager.noteEditSession).toBeNull();

    docEl.remove();
  });

  it("accumulates pending inline styles at cursor and preserves selection/bias in captureEditingFocus", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();
    const manager = docEl.editManager;
    manager.textEditMode = true;
    const fn = manager.insertFootnote("각주 본문", { frameId: "tf-1", offset: 3 });
    expect(fn).not.toBeNull();
    const tf1 = docEl.querySelector("#tf-1") as LayoutTextFrameElement;
    if (fn) {
      manager.focusNote(fn.id, 1, tf1);
      manager.applyInlineStyle({ fontWeight: 700 });
      manager.applyInlineStyle({ fontStyle: "italic" });
      expect(manager.pendingNextStyle?.fontWeight).toBe(700);
      expect(manager.pendingNextStyle?.fontStyle).toBe("italic");

      manager.moveNoteCaret(3, { start: 1, end: 3 }, "end");
      const snap = manager.captureEditingFocus();
      expect(snap?.kind).toBe("note");
      manager.blurNote();
      if (snap) manager.restoreEditingFocus(snap);
      expect(manager.focusedNote?.selection).toEqual({ start: 1, end: 3 });
      expect(manager.focusedNote?.bias).toBe("end");
    }

    docEl.remove();
  });

  it("restoreEditingFocus emits styleChange once with restored selection and selects host frame", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();
    const manager = docEl.editManager;
    manager.textEditMode = true;
    const fn = manager.insertFootnote("각주 본문", { frameId: "tf-1", offset: 3 });
    expect(fn).not.toBeNull();
    const tf1 = docEl.querySelector("#tf-1") as LayoutTextFrameElement;
    const hostFrame = tf1.parentElement as import("@/components").LayoutFrameElement;
    if (fn) {
      manager.focusNote(fn.id, 1, tf1);
      manager.moveNoteCaret(3, { start: 1, end: 3 }, "end");
      const snap = manager.captureEditingFocus();
      expect(snap).not.toBeNull();
      manager.blurNote();
      (manager as unknown as { _selectedLayouts: unknown[] })._selectedLayouts = [];
      hostFrame.removeAttribute("selected");

      const styleChanges: unknown[] = [];
      manager.addEventListener("styleChange", (ev) => styleChanges.push(ev));
      if (snap) manager.restoreEditingFocus(snap);
      expect(styleChanges).toHaveLength(1);
      expect(manager.focusedNote?.selection).toEqual({ start: 1, end: 3 });
      expect(hostFrame.hasAttribute("selected")).toBe(true);
    }
    docEl.remove();
  });

  it("updateEndnoteContent omits empty paragraphs instead of persisting paragraphs: []", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();
    const manager = docEl.editManager;
    const en = manager.insertEndnote("미주 본문", { frameId: "tf-1", offset: 2 });
    expect(en).not.toBeNull();
    if (en) {
      expect(manager.updateEndnoteContent(en.id, "수정됨", [])).toBe(true);
      const updated = docEl.data.endnotes?.find((item) => item.id === en.id);
      expect(updated?.content).toBe("수정됨");
      expect(updated?.paragraphs).toBeUndefined();
      expect(Object.prototype.hasOwnProperty.call(updated ?? {}, "paragraphs")).toBe(false);
    }
    docEl.remove();
  });
});
