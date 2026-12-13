import { describe, expect, it, vi } from "vitest";
import { createTextInputSession } from "./text-input-session";

/**
 * TextInputSession 단위 계약 — 조합 상태 + textarea 소유권/보류 정책의
 * 단일 소스가 틀리면 실패하는 검증(§6 AC-CORE-1).
 */

describe("TextInputSession — 조합 상태", () => {
  it("초기 canWriteTextarea·canApplyExternalContent는 true다", () => {
    const session = createTextInputSession();
    expect(session.isComposing).toBe(false);
    expect(session.canWriteTextarea).toBe(true);
    expect(session.canApplyExternalContent).toBe(true);
    expect(session.compositionData).toBe("");
  });

  it("beginComposition 뒤 조합 상태 플래그가 false로 바뀌고 sync/moveHost는 실행하지 않는다", () => {
    const session = createTextInputSession();
    session.beginComposition(4);
    expect(session.isComposing).toBe(true);
    expect(session.canWriteTextarea).toBe(false);
    expect(session.canApplyExternalContent).toBe(false);
    expect(session.compositionStartOffset).toBe(4);
    const ranSync = vi.fn();
    const ranHost = vi.fn();
    expect(session.syncTextarea(ranSync)).toBe("deferred");
    expect(session.moveHost(ranHost)).toBe("deferred");
    expect(ranSync).not.toHaveBeenCalled();
    expect(ranHost).not.toHaveBeenCalled();
  });

  it("updateComposition은 compositionData를 갱신한다", () => {
    const session = createTextInputSession();
    session.beginComposition(6);
    session.updateComposition("하");
    expect(session.compositionData).toBe("하");
    session.updateComposition("하나");
    expect(session.compositionData).toBe("하나");
  });

  it("endComposition은 상태만 해제하고 즉시 실행은 복원한다", () => {
    const session = createTextInputSession();
    session.beginComposition(2);
    const deferred = vi.fn();
    expect(session.syncTextarea(deferred)).toBe("deferred");
    expect(deferred).not.toHaveBeenCalled();
    session.endComposition();
    expect(session.isComposing).toBe(false);
    const immediate = vi.fn();
    expect(session.syncTextarea(immediate)).toBe("ran");
    expect(immediate).toHaveBeenCalledTimes(1);
  });

  it("cancelComposition은 상태만 해제하고 데이터를 비운다", () => {
    const session = createTextInputSession();
    session.beginComposition(5);
    session.updateComposition("하나");
    session.cancelComposition();
    expect(session.isComposing).toBe(false);
    expect(session.compositionData).toBe("");
    expect(session.canApplyExternalContent).toBe(true);
  });
});

describe("TextInputSession — flush 순서·최신성", () => {
  it("endComposition 뒤 flush가 host → sync 순서로 1회씩 실행한다", () => {
    const session = createTextInputSession();
    session.beginComposition(3);
    const order: string[] = [];
    session.moveHost(() => order.push("host"));
    session.syncTextarea(() => order.push("sync"));
    session.syncTextarea(() => order.push("sync2")); // 최신으로 교체
    session.endComposition();
    session.flush("composition-end");
    expect(order).toEqual(["host", "sync2"]);
  });

  it("cancelComposition 뒤 flush도 host → sync 순서를 고정한다", () => {
    const session = createTextInputSession();
    session.beginComposition(5);
    const order: string[] = [];
    session.syncTextarea(() => order.push("sync"));
    session.moveHost(() => order.push("host"));
    session.cancelComposition();
    session.flush("composition-cancel");
    expect(order).toEqual(["host", "sync"]);
  });

  it("보류 큐에는 최신 task만 남고 이전 task는 실행되지 않는다", () => {
    const session = createTextInputSession();
    session.beginComposition(0);
    const stale = vi.fn();
    const fresh = vi.fn();
    session.syncTextarea(stale);
    session.syncTextarea(fresh);
    session.endComposition();
    session.flush("composition-end");
    expect(stale).not.toHaveBeenCalled();
    expect(fresh).toHaveBeenCalledTimes(1);
  });

  it("빈 큐 flush는 no-op다", () => {
    const session = createTextInputSession();
    expect(() => session.flush("blur")).not.toThrow();
    const nothing = vi.fn();
    session.flush("visibility");
    expect(nothing).not.toHaveBeenCalled();
  });

  it("flush는 실행 전 큐를 비워 재진입 flush가 이중 실행하지 않는다", () => {
    const session = createTextInputSession();
    session.beginComposition(1);
    const host = vi.fn(() => session.flush("manual"));
    session.moveHost(host);
    const sync = vi.fn();
    session.syncTextarea(sync);
    session.endComposition();
    session.flush("composition-end");
    expect(host).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it("beginComposition은 남은 보류 큐를 먼저 flush한다(이전 조합 flush 누락 방지)", () => {
    const session = createTextInputSession();
    session.beginComposition(4);
    const order: string[] = [];
    session.moveHost(() => order.push("host"));
    session.syncTextarea(() => order.push("sync"));
    // 이전 조합이 end/cancel 없이 종료 누락 상태에서 새 조합 시작
    session.beginComposition(8);
    expect(order).toEqual(["host", "sync"]);
    // 시작 후에는 조합 상태가 새 오프셋으로 갱신되어 보류가 다시 유지된다
    const deferred = vi.fn();
    expect(session.syncTextarea(deferred)).toBe("deferred");
    expect(deferred).not.toHaveBeenCalled();
    expect(session.compositionStartOffset).toBe(8);
  });

  it("조합 중이 아닐 때 syncTextarea·moveHost는 즉시 실행한다", () => {
    const session = createTextInputSession();
    const sync = vi.fn();
    const host = vi.fn();
    expect(session.syncTextarea(sync)).toBe("ran");
    expect(session.moveHost(host)).toBe("ran");
    expect(sync).toHaveBeenCalledTimes(1);
    expect(host).toHaveBeenCalledTimes(1);
  });
});
