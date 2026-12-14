// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TextInlineData } from "@/types";
import { SelectionRange } from "@/types/edit/selection.type";
import { cleanupEditor, dispatchComposition, setupEditor } from "./text-edit-composition.test-fixture";

describe("TextEditController — 조합 중 textarea 소유권 (공유 세션)", () => {
  afterEach(cleanupEditor);

  const sessionOf = (controller: unknown): { isComposing: boolean; compositionData: string } =>
    (controller as { _textInput: { isComposing: boolean; compositionData: string } })._textInput;

  it("defers postRender window sync and rejects external content during composition, syncing once after compositionend (AC-BODY-3)", () => {
    const { manager, tfEl, controller, textarea } = setupEditor("abc");
    manager.focusTextFrame(tfEl, { cursorOffset: 3 });

    dispatchComposition(textarea, "compositionstart", "");
    textarea.value = "abc가";
    dispatchComposition(textarea, "compositionupdate", "가");
    expect(sessionOf(controller).isComposing).toBe(true);
    expect(sessionOf(controller).compositionData).toBe("가");

    // 조합 중 — postRender의 window sync는 세션 보류로 textarea를 쓰지 않는다
    const setSel = vi.spyOn(textarea, "setSelectionRange");
    controller.postRender(false);
    expect(textarea.value).toBe("abc가"); // textarea 불변 — 네이티브 IME 소유
    expect(setSel).not.toHaveBeenCalled();

    // 조합 중 — 사용자 주입은 거부 계약(canApplyExternalContent = false)
    const applied = controller.applyExternalContent("외부주입");
    expect(applied).toBe(false);
    expect(textarea.value).toBe("abc가");
    expect(setSel).not.toHaveBeenCalled();

    // 조합 종료 — window diff 후 세션 flush, 이후 postRenderer sync는 즉시 복귀
    textarea.value = "abc가";
    textarea.setSelectionRange(4, 4);
    dispatchComposition(textarea, "compositionend", "가");
    expect(sessionOf(controller).isComposing).toBe(false);
    setSel.mockClear();
    controller.postRender(false);
    expect(textarea.value).toBe("abc가");
    expect(setSel).toHaveBeenCalled();
    setSel.mockRestore();
  });

  it("parks textarea selection at the composition start on cursor keys (AC-K-1)", () => {
    const { manager, tfEl, controller, textarea } = setupEditor("abc");
    manager.focusTextFrame(tfEl, { cursorOffset: 3 });

    dispatchComposition(textarea, "compositionstart", "");
    textarea.value = "abc가";
    dispatchComposition(textarea, "compositionupdate", "가");
    const offsetBefore = controller.cursorOffset;

    const arrow = new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true });
    textarea.dispatchEvent(arrow);
    expect(arrow.defaultPrevented).toBe(true);
    expect(textarea.selectionStart).toBe(3);
    expect(textarea.selectionEnd).toBe(3);
    expect(controller.cursorOffset).toBe(offsetBefore);
    expect(sessionOf(controller).isComposing).toBe(true);

    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    textarea.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(sessionOf(controller).isComposing).toBe(false);
  });

  it("선택 위 조합 취소가 선택 구간을 복원한다(S-MECH — 각주와 동일 결함)", () => {
    const { manager, tfEl, model, textarea } = setupEditor("가나다라마바사");
    manager.focusTextFrame(tfEl, { selection: SelectionRange.fromOffsets(1, 4) });

    dispatchComposition(textarea, "compositionstart", "");
    textarea.value = "가ㄴ마바사";
    dispatchComposition(textarea, "compositionupdate", "ㄴ");
    // 선택 구간 "나다라"가 조합으로 대체된다(임시)
    expect(model.plainText).toBe("가ㄴ마바사");

    textarea.dispatchEvent(new Event("compositioncancel", { bubbles: true }));
    // 취소가 선택 구간까지 복원해야 한다
    expect(model.plainText).toBe("가나다라마바사");
  });

  it("인라인 서식이 포함된 선택 위 조합 취소 시 원본 인라인 런을 복원한다", () => {
    const richContent: TextInlineData[] = [
      { content: "가" },
      { content: "나다라", textInlineStyle: { fontWeight: 700 } },
      { content: "마바사" },
    ];
    const { manager, tfEl, model, textarea } = setupEditor(richContent);
    manager.focusTextFrame(tfEl, { selection: SelectionRange.fromOffsets(1, 4) });

    dispatchComposition(textarea, "compositionstart", "");
    textarea.value = "가ㄴ마바사";
    dispatchComposition(textarea, "compositionupdate", "ㄴ");
    expect(model.plainText).toBe("가ㄴ마바사");

    textarea.dispatchEvent(new Event("compositioncancel", { bubbles: true }));
    expect(model.plainText).toBe("가나다라마바사");
    const restoredContent = model.textContent;
    expect(Array.isArray(restoredContent)).toBe(true);
    const boldRun = Array.isArray(restoredContent)
      ? restoredContent.find((item): item is TextInlineData => typeof item !== "string" && item.content === "나다라")
      : undefined;
    expect(boldRun).toBeDefined();
    expect(boldRun?.textInlineStyle?.fontWeight).toBe(700);
  });

  it("compositionend는 _finalizeInputOnBlur를 중간 호출하지 않고 textChange·cursorMove를 1회씩만 발행한다", () => {
    const { manager, controller, tfEl, model, textarea } = setupEditor("가나다");
    manager.focusTextFrame(tfEl, { cursorOffset: 3 });

    const activeManager = (controller as unknown as { _manager: typeof manager })._manager;
    const textChanges: number[] = [];
    const cursorMoves: number[] = [];
    activeManager.addEventListener("textChange", () => textChanges.push(1));
    activeManager.addEventListener("cursorMove", () => cursorMoves.push(1));

    dispatchComposition(textarea, "compositionstart", "");
    textarea.value = "가나다라";
    dispatchComposition(textarea, "compositionupdate", "라");
    textChanges.length = 0;
    cursorMoves.length = 0;

    dispatchComposition(textarea, "compositionend", "라");
    expect(model.plainText).toBe("가나다라");
    expect(textChanges).toHaveLength(1);
    expect(cursorMoves).toHaveLength(1);
  });
});
