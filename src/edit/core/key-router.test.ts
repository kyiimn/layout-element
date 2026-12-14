import { describe, expect, it } from "vitest";
import { createTextInputSession } from "./text-input-session";
import type { EditableKeyEvent } from "./key-policy";
import {
  isCursorNavigationKey,
  routeEditableKeyDown,
  type EditableClipboardAction,
  type EditableDeleteKey,
  type EditableNavigationKey,
  type KeyRouting,
} from "./key-router";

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

type Logged = {
  routing: KeyRouting;
  log: string[];
};

/** 순서 검증용 라우팅 — 각 훅 호출을 로그로 남긴다. */
const makeRouting = (options: { styleConsumes?: boolean; navigateConsumes?: boolean } = {}): Logged => {
  const log: string[] = [];
  const routing: KeyRouting = {
    session: createTextInputSession(),
    onEscape: () => log.push("escape"),
    onCompositionCancel: () => log.push("composition-cancel"),
    parkCompositionSelection: (offset) => log.push(`park:${offset}`),
    clipboard: (action: EditableClipboardAction) => log.push(`clipboard:${action}`),
    styleShortcut: () => {
      log.push("style");
      return options.styleConsumes === true;
    },
    navigate: (key: EditableNavigationKey) => {
      log.push(`navigate:${key}`);
      return options.navigateConsumes ?? true;
    },
    deleteKey: (key: EditableDeleteKey) => {
      log.push(`delete:${key}`);
      return true;
    },
    enter: () => {
      log.push("enter");
      return true;
    },
    tab: () => {
      log.push("tab");
      return true;
    },
  };
  return { routing, log };
};

describe("routeEditableKeyDown (keydown 라우터 — 본문 스위치 승격)", () => {
  it("조합 중 Escape — 조합 취소만 수행하고 나머지 훅은 호출하지 않는다", () => {
    const { routing, log } = makeRouting();
    routing.session.beginComposition(4);
    expect(routeEditableKeyDown(routing, makeEvent({ key: "Escape" }))).toBe(true);
    expect(log).toEqual(["composition-cancel"]);
  });

  it("조합 중 커서 키 — 조합 시작 오프셋 주차만 수행한다", () => {
    const { routing, log } = makeRouting();
    routing.session.beginComposition(6);
    expect(routeEditableKeyDown(routing, makeEvent({ key: "ArrowUp" }))).toBe(true);
    expect(log).toEqual(["park:6"]);
  });

  it("조합 중 일반 키 — 아무 훅도 호출하지 않고 소비한다(네이티브 위임)", () => {
    const { routing, log } = makeRouting();
    routing.session.beginComposition(0);
    expect(routeEditableKeyDown(routing, makeEvent({ key: "Enter" }))).toBe(true);
    expect(log).toEqual([]);
  });

  it("클립보드가 서식 단축키보다 먼저다 — Ctrl+A/C/X", () => {
    for (const [key, action] of [["a", "selectAll"], ["c", "copy"], ["x", "cut"]] as const) {
      const { routing, log } = makeRouting();
      expect(routeEditableKeyDown(routing, makeEvent({ key, ctrlKey: true }))).toBe(true);
      expect(log, `key=${key}`).toEqual([`clipboard:${action}`]);
    }
  });

  it("Ctrl+Shift+X 는 잘라내기가 아니다 — 서식 단축키 경로로 간다", () => {
    const { routing, log } = makeRouting({ styleConsumes: true });
    expect(routeEditableKeyDown(routing, makeEvent({ key: "x", ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(log).toEqual(["style"]);
  });

  it("Meta 키도 클립보드 단축키로 판정한다", () => {
    const { routing, log } = makeRouting();
    routeEditableKeyDown(routing, makeEvent({ key: "c", metaKey: true }));
    expect(log).toEqual(["clipboard:copy"]);
  });

  it("서식 단축키가 Escape보다 먼저다(스타일 소비 시 Escape 미실행)", () => {
    const { routing, log } = makeRouting({ styleConsumes: true });
    routeEditableKeyDown(routing, makeEvent({ key: "Escape" }));
    expect(log).toEqual(["style"]);
  });

  it("Escape — 조합 아님 경로는 onEscape", () => {
    const { routing, log } = makeRouting();
    expect(routeEditableKeyDown(routing, makeEvent({ key: "Escape" }))).toBe(true);
    expect(log).toEqual(["style", "escape"]);
  });

  it("내비게이션 키 8종을 의미 키로 매핑한다", () => {
    const mapping: Array<[string, EditableNavigationKey]> = [
      ["ArrowLeft", "left"],
      ["ArrowRight", "right"],
      ["ArrowUp", "up"],
      ["ArrowDown", "down"],
      ["Home", "home"],
      ["End", "end"],
      ["PageUp", "pageUp"],
      ["PageDown", "pageDown"],
    ];
    for (const [key, semantic] of mapping) {
      const { routing, log } = makeRouting();
      expect(routeEditableKeyDown(routing, makeEvent({ key })), `key=${key}`).toBe(true);
      expect(log, `key=${key}`).toEqual(["style", `navigate:${semantic}`]);
    }
  });

  it("내비게이션 훅이 false를 반환하면(PageUp/Down 등) routeEditableKeyDown도 false를 반환한다", () => {
    const { routing, log } = makeRouting({ navigateConsumes: false });
    expect(routeEditableKeyDown(routing, makeEvent({ key: "PageDown" }))).toBe(false);
    expect(log).toEqual(["style", "navigate:pageDown"]);
  });

  it("Backspace/Delete — 의미 키로 매핑해 삭제 훅에 위임한다", () => {
    const backspace = makeRouting();
    routeEditableKeyDown(backspace.routing, makeEvent({ key: "Backspace" }));
    expect(backspace.log).toEqual(["style", "delete:backspace"]);

    const del = makeRouting();
    routeEditableKeyDown(del.routing, makeEvent({ key: "Delete" }));
    expect(del.log).toEqual(["style", "delete:delete"]);
  });

  it("Enter·Tab — 표면 훅으로 위임한다", () => {
    const enter = makeRouting();
    expect(routeEditableKeyDown(enter.routing, makeEvent({ key: "Enter" }))).toBe(true);
    expect(enter.log).toEqual(["style", "enter"]);

    const tab = makeRouting();
    expect(routeEditableKeyDown(tab.routing, makeEvent({ key: "Tab" }))).toBe(true);
    expect(tab.log).toEqual(["style", "tab"]);
  });

  it("Tab 훅이 없으면 미소비(네이티브 위임)", () => {
    const { routing } = makeRouting();
    const { tab: _omitted, ...noTab } = routing;
    expect(routeEditableKeyDown(noTab, makeEvent({ key: "Tab" }))).toBe(false);
  });

  it("일반 문자 키 — 아무 훅도 호출하지 않고 미소비", () => {
    const { routing, log } = makeRouting();
    expect(routeEditableKeyDown(routing, makeEvent({ key: "a" }))).toBe(false);
    expect(routeEditableKeyDown(routing, makeEvent({ key: "Process" }))).toBe(false);
    expect(log).toEqual(["style", "style"]);
  });

  it("keyup 커서 키 판정 — 이동 커서 6종만 true(PageUp/Down 제외)", () => {
    for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]) {
      expect(isCursorNavigationKey(key), `key=${key}`).toBe(true);
    }
    for (const key of ["PageUp", "PageDown", "Enter", "a"]) {
      expect(isCursorNavigationKey(key), `key=${key}`).toBe(false);
    }
  });
});
