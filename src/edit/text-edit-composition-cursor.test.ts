// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanupEditor, dispatchComposition, setupEditor } from "./text-edit-composition.test-fixture";

describe("TextEditController: Hangul IME composition at non-last paragraph ends", () => {
  afterEach(cleanupEditor);

  it("does not jump cursor to 2nd paragraph when composing at end of 1st paragraph", () => {
    const { manager, tfEl, model, cursorEl, textarea, commitPending } = setupEditor("abc\ndef\nghi");

    // Measure baseline top of paragraph 1 and paragraph 2
    manager.focusTextFrame(tfEl, { cursorOffset: 3 });
    const p1Top = cursorEl.top;
    const p1EndLeft = cursorEl.left;

    manager.focusTextFrame(tfEl, { cursorOffset: 4 });
    const p2Top = cursorEl.top;
    expect(p2Top).toBeGreaterThan(p1Top);

    // Move back to end of 1st paragraph (offset 3) and compose Hangul
    manager.focusTextFrame(tfEl, { cursorOffset: 3 });
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);

    dispatchComposition(textarea, "compositionstart", "");
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);

    // 1st jamo ('ㅎ') — before rAF commit (hasPendingChanges === true)
    textarea.value = "abcㅎ\ndef\nghi";
    dispatchComposition(textarea, "compositionupdate", "ㅎ");
    expect(model.hasPendingChanges).toBe(true);
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);

    // rAF commit completes
    commitPending();
    expect(model.hasPendingChanges).toBe(false);
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);
    expect(cursorEl.left).toBeGreaterThan(p1EndLeft);

    // 2nd jamo ('하')
    textarea.value = "abc하\ndef\nghi";
    dispatchComposition(textarea, "compositionupdate", "하");
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);

    commitPending();
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);

    dispatchComposition(textarea, "compositionend", "하");
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);
    expect(model.plainText).toBe("abc하\ndef\nghi");

    // Next syllable ('ㄱ') starting at offset 4 (new end of paragraph 1)
    dispatchComposition(textarea, "compositionstart", "");
    textarea.value = "abc하ㄱ\ndef\nghi";
    dispatchComposition(textarea, "compositionupdate", "ㄱ");
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);

    commitPending();
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);
    dispatchComposition(textarea, "compositionend", "ㄱ");
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);
  });

  it("does not jump cursor to 3rd paragraph when composing at end of 2nd paragraph", () => {
    const { manager, tfEl, model, cursorEl, textarea, commitPending } = setupEditor("abc\ndef\nghi");

    manager.focusTextFrame(tfEl, { cursorOffset: 7 });
    const p2Top = cursorEl.top;
    const p2EndLeft = cursorEl.left;

    manager.focusTextFrame(tfEl, { cursorOffset: 8 });
    const p3Top = cursorEl.top;
    expect(p3Top).toBeGreaterThan(p2Top);

    manager.focusTextFrame(tfEl, { cursorOffset: 7 });
    expect(cursorEl.top).toBeCloseTo(p2Top, 2);

    dispatchComposition(textarea, "compositionstart", "");
    textarea.value = "abc\ndefㅎ\nghi";
    dispatchComposition(textarea, "compositionupdate", "ㅎ");
    expect(model.hasPendingChanges).toBe(true);
    expect(cursorEl.top).toBeCloseTo(p2Top, 2);

    commitPending();
    expect(cursorEl.top).toBeCloseTo(p2Top, 2);
    expect(cursorEl.left).toBeGreaterThan(p2EndLeft);

    dispatchComposition(textarea, "compositionend", "ㅎ");
    expect(cursorEl.top).toBeCloseTo(p2Top, 2);
  });

  it("keeps last paragraph composition and single-char English input working", () => {
    const { manager, tfEl, model, cursorEl, textarea, commitPending } = setupEditor("abc\ndef\nghi");

    manager.focusTextFrame(tfEl, { cursorOffset: 11 });
    const p3Top = cursorEl.top;
    const p3EndLeft = cursorEl.left;

    dispatchComposition(textarea, "compositionstart", "");
    textarea.value = "abc\ndef\nghiㅎ";
    dispatchComposition(textarea, "compositionupdate", "ㅎ");
    expect(cursorEl.top).toBeCloseTo(p3Top, 2);
    commitPending();
    dispatchComposition(textarea, "compositionend", "ㅎ");
    expect(cursorEl.top).toBeCloseTo(p3Top, 2);
    expect(cursorEl.left).toBeGreaterThan(p3EndLeft);
    expect(model.plainText).toBe("abc\ndef\nghiㅎ");

    // English single-char input at end of 1st paragraph
    manager.focusTextFrame(tfEl, { cursorOffset: 3 });
    const p1Top = cursorEl.top;
    textarea.value = "abcx\ndef\nghiㅎ";
    textarea.setSelectionRange(4, 4);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);
    commitPending();
    expect(cursorEl.top).toBeCloseTo(p1Top, 2);
    expect(model.plainText).toBe("abcx\ndef\nghiㅎ");
  });
});
