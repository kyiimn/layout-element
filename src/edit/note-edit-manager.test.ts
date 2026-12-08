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
import { EditManager } from "./edit-manager";
import { ColorRegistry } from "@/resource/color-registry";
import type { DocumentData, ParagraphBlockStyle, TextInlineData } from "@/types";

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
    expect(manager.focusedNote).toEqual({ footnoteId: fn!.id, noteOffset: 0 });
    expect(focusEvents).toEqual([fn!.id]);

    // 커서 이동 — 상태 갱신, 이벤트 없음
    manager.moveNoteCaret(3);
    expect(manager.focusedNote).toEqual({ footnoteId: fn!.id, noteOffset: 3 });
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
    const mutationSpy = vi.fn();
    manager.addEventListener("documentMutation", mutationSpy);

    // 본문 뒤에 타이핑 — 변경된 런만 스플라이스, 진한 런은 필드·스타일 원본 유지
    expect(manager.setNoteBodyText("가볼드다라", 5)).toBe(true);
    expect(mutationSpy).toHaveBeenCalledTimes(1);
    const committed = docEl.data.footnotes?.find((f) => f.id === fn?.id);
    expect(committed?.content).toEqual([
      "가",
      { content: "볼드", textInlineStyle: { fontWeight: 700 } },
      "다라",
    ]);
    const committedBold = (committed?.content as TextInlineData[])[1];
    expect(committedBold?.textInlineStyle).toBe(boldRef);

    // 커밋 후 커서 반영
    expect(manager.focusedNote).toEqual({ footnoteId: fn!.id, noteOffset: 5 });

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
    expect(manager.focusedNote).toEqual({ footnoteId: fn!.id, noteOffset: 0 });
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
    expect(manager.focusedNote).not.toEqual({ footnoteId: fn!.id, noteOffset: 1 });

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
});
