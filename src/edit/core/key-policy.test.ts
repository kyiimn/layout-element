import { describe, expect, it } from "vitest";
import { createTextInputSession } from "./text-input-session";
import {
  consumeCompositionKey,
  finalizeOnBlur,
  finalizeOnVisibilityHidden,
  guardCompositionInput,
  type EditableKeyEvent,
} from "./key-policy";
import { COMPOSITION_CURSOR_KEYS } from "./text-input-session";

/** 구조적 keydown 목 — 코어는 DOM 타입 없이 이 계약만 소비한다. */
const makeEvent = (init: Partial<EditableKeyEvent> = {}): EditableKeyEvent => ({
  key: init.key ?? "a",
  code: init.code ?? "",
  ctrlKey: init.ctrlKey ?? false,
  metaKey: init.metaKey ?? false,
  altKey: init.altKey ?? false,
  shiftKey: init.shiftKey ?? false,
  repeat: init.repeat ?? false,
  isComposing: init.isComposing ?? false,
  preventDefault: () => {},
  stopPropagation: () => {},
});

describe("consumeCompositionKey (조합 중 키 정책 — 본문 구현 승격)", () => {
  it("조합 아님 — 모든 키를 소비하지 않는다", () => {
    const session = createTextInputSession();
    for (const key of ["Escape", "ArrowUp", "Enter", "a", "Backspace", "Tab"]) {
      const decision = consumeCompositionKey(session, makeEvent({ key }));
      expect(decision.consumed, `key=${key}`).toBe(false);
      expect(decision.cancel).toBe(false);
      expect(decision.parkOffset).toBeNull();
    }
  });

  it("이벤트만 조합 중(isComposing)이어도 세션 조합으로 판정한다", () => {
    const session = createTextInputSession();
    const decision = consumeCompositionKey(session, makeEvent({ key: "a", isComposing: true }));
    expect(decision).toEqual({ consumed: true, cancel: false, parkOffset: null });
  });

  it("Escape — 소비 + 취소", () => {
    const session = createTextInputSession();
    session.beginComposition(3);
    expect(consumeCompositionKey(session, makeEvent({ key: "Escape" })))
      .toEqual({ consumed: true, cancel: true, parkOffset: null });
  });

  it("커서 키 — 소비 + 조합 시작 오프셋 주차", () => {
    const session = createTextInputSession();
    session.beginComposition(7);
    for (const key of COMPOSITION_CURSOR_KEYS) {
      expect(consumeCompositionKey(session, makeEvent({ key })), `key=${key}`)
        .toEqual({ consumed: true, cancel: false, parkOffset: 7 });
    }
  });

  it("Enter·일반 문자·삭제 — 소비(삼킴)·취소·주차 없음(네이티브 조합 위임)", () => {
    const session = createTextInputSession();
    session.beginComposition(1);
    for (const key of ["Enter", "a", "Backspace", "Delete", "Tab"]) {
      expect(consumeCompositionKey(session, makeEvent({ key })), `key=${key}`)
        .toEqual({ consumed: true, cancel: false, parkOffset: null });
    }
  });
});

describe("guardCompositionInput (input 조합 가드)", () => {
  it("세션 조합 중이면 무시(true)", () => {
    const session = createTextInputSession();
    session.beginComposition(0);
    expect(guardCompositionInput(session, { isComposing: false })).toBe(true);
  });

  it("이벤트가 조합 중이면 무시(true)", () => {
    const session = createTextInputSession();
    expect(guardCompositionInput(session, { isComposing: true })).toBe(true);
  });

  it("둘 다 아니면 처리(false)", () => {
    const session = createTextInputSession();
    expect(guardCompositionInput(session, { isComposing: false })).toBe(false);
    expect(guardCompositionInput(session, {})).toBe(false);
  });
});

describe("finalizeOnBlur / finalizeOnVisibilityHidden (수명 접착 순서)", () => {
  it("조합 중 blur — 조합 종료 → 커밋 → 미확정 통지 → flush(host→sync) 순서", () => {
    const session = createTextInputSession();
    const log: string[] = [];
    session.beginComposition(2);
    session.updateComposition("하나");
    session.moveHost(() => log.push("host"));
    session.syncTextarea(() => log.push("sync"));

    const result = finalizeOnBlur(session, {
      onCompositionPending: (length) => { log.push(`pending:${length}`); session.cancelComposition(); },
      onCommit: () => { log.push("commit"); return false; },
      onNotifyTextChange: () => log.push("notify"),
    });

    expect(result).toEqual({ wasComposing: true, compositionLength: 2, committed: false });
    expect(log).toEqual(["pending:2", "commit", "notify", "host", "sync"]);
  });

  it("커밋이 확정을 수행하면 중복 통지를 발행하지 않는다", () => {
    const session = createTextInputSession();
    const log: string[] = [];
    session.beginComposition(0);

    const result = finalizeOnBlur(session, {
      onCompositionPending: () => log.push("pending"),
      onCommit: () => { log.push("commit"); return true; },
      onNotifyTextChange: () => log.push("notify"),
    });

    expect(result.committed).toBe(true);
    expect(log).toEqual(["pending", "commit"]);
  });

  it("조합 아님 — 조합 종료·통지 없이 커밋·flush만 수행한다", () => {
    const session = createTextInputSession();
    const log: string[] = [];
    const result = finalizeOnBlur(session, {
      onCompositionPending: () => log.push("pending"),
      onCommit: () => { log.push("commit"); return false; },
      onNotifyTextChange: () => log.push("notify"),
    });
    expect(result).toEqual({ wasComposing: false, compositionLength: 0, committed: false });
    expect(log).toEqual(["commit"]);
  });

  it("visibility(hidden) — 같은 접착 순서로 보류 큐를 정착한다", () => {
    const session = createTextInputSession();
    const log: string[] = [];
    session.beginComposition(1);
    session.updateComposition("하");
    session.syncTextarea(() => log.push("sync"));

    finalizeOnVisibilityHidden(session, {
      onCompositionPending: (length) => { log.push(`pending:${length}`); session.cancelComposition(); },
      onCommit: () => { log.push("commit"); return true; },
    });

    expect(log).toEqual(["pending:1", "commit", "sync"]);
    expect(session.isComposing).toBe(false);
  });
});
