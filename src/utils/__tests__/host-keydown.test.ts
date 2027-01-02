// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { handleLayoutWindowKeydown, type LayoutWindowKeydownHost } from "../host-keydown";
import { isThreadFrameHidden } from "../thread-connector";

const makeEvent = (init: {
  key: string;
  altKey?: boolean;
  shiftKey?: boolean;
  target?: unknown;
}) => {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const event = {
    key: init.key,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    composedPath: () => (init.target ? [init.target] : []),
    preventDefault,
    stopPropagation,
  } as unknown as KeyboardEvent;
  return { event, preventDefault, stopPropagation };
};

const makeHost = (overrides?: Partial<LayoutWindowKeydownHost>): LayoutWindowKeydownHost => ({
  layoutEditMode: true,
  inTable: false,
  hasSelectedFrameInTd: false,
  hasFocusedTableSelection: () => false,
  navigateByTab: () => false,
  ...overrides,
});

describe("handleLayoutWindowKeydown (NG-05)", () => {
  it("prevents default on F5 when layoutEditMode is true inside a table or with frame in td", () => {
    const { event, preventDefault } = makeEvent({ key: "F5" });
    handleLayoutWindowKeydown(event, makeHost({ inTable: true }));
    expect(preventDefault).toHaveBeenCalledTimes(1);

    const { event: e2, preventDefault: pd2 } = makeEvent({ key: "F5" });
    handleLayoutWindowKeydown(e2, makeHost({ hasSelectedFrameInTd: true }));
    expect(pd2).toHaveBeenCalledTimes(1);

    const { event: e3, preventDefault: pd3 } = makeEvent({ key: "F5" });
    handleLayoutWindowKeydown(e3, makeHost({ layoutEditMode: false, inTable: true }));
    expect(pd3).not.toHaveBeenCalled();
  });

  it("prevents default on Alt+Arrow* when a frame inside td and a table selection are active", () => {
    for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
      const { event, preventDefault } = makeEvent({ key, altKey: true });
      const handled = handleLayoutWindowKeydown(
        event,
        makeHost({
          hasSelectedFrameInTd: true,
          hasFocusedTableSelection: () => true,
        }),
      );
      expect(handled).toBe(true);
      expect(preventDefault).toHaveBeenCalledTimes(1);
    }

    const { event: eNoSel, preventDefault: pdNoSel } = makeEvent({ key: "ArrowRight", altKey: true });
    expect(
      handleLayoutWindowKeydown(
        eNoSel,
        makeHost({ hasSelectedFrameInTd: true, hasFocusedTableSelection: () => false }),
      ),
    ).toBe(false);
    expect(pdNoSel).not.toHaveBeenCalled();
  });

  it("delegates Tab navigation and stops propagation when handled", () => {
    const navigateByTab = vi.fn(() => true);
    const { event, preventDefault, stopPropagation } = makeEvent({ key: "Tab", shiftKey: true });
    const handled = handleLayoutWindowKeydown(event, makeHost({ navigateByTab }));
    expect(handled).toBe(true);
    expect(navigateByTab).toHaveBeenCalledWith(true);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
  });

  it("skips Tab navigation when composedPath[0] is a textarea or input", () => {
    const textarea = document.createElement("textarea");
    const navigateByTab = vi.fn(() => true);
    const { event, preventDefault } = makeEvent({ key: "Tab", target: textarea });
    const handled = handleLayoutWindowKeydown(event, makeHost({ navigateByTab }));
    expect(handled).toBe(false);
    expect(navigateByTab).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it("skips Tab navigation when focus is on button, select, or contenteditable inside nested ShadowRoot (NW-09)", () => {
    const outer = document.createElement("div");
    const outerShadow = outer.attachShadow({ mode: "open" });
    const inner = document.createElement("div");
    const innerShadow = inner.attachShadow({ mode: "open" });
    outerShadow.appendChild(inner);
    document.body.appendChild(outer);

    const button = document.createElement("button");
    const select = document.createElement("select");
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    Object.defineProperty(editable, "isContentEditable", { value: true, configurable: true });
    innerShadow.append(button, select, editable);

    for (const control of [button, select, editable]) {
      // Simulate retargeted activeElement chain across shadow roots
      Object.defineProperty(document, "activeElement", { value: outer, configurable: true });
      Object.defineProperty(outerShadow, "activeElement", { value: inner, configurable: true });
      Object.defineProperty(innerShadow, "activeElement", { value: control, configurable: true });

      const navigateByTab = vi.fn(() => true);
      const { event, preventDefault } = makeEvent({ key: "Tab", target: outer });
      const handled = handleLayoutWindowKeydown(event, makeHost({ navigateByTab }));
      expect(handled).toBe(false);
      expect(navigateByTab).not.toHaveBeenCalled();
      expect(preventDefault).not.toHaveBeenCalled();
    }

    // Cleanup mocked activeElement descriptors
    delete (document as unknown as Record<string, unknown>).activeElement;
    document.body.removeChild(outer);
  });
});

describe("isThreadFrameHidden (NG-05)", () => {
  it("returns true when frame itself or ancestor x-layout-frame has visible === false", () => {
    const outer = document.createElement("x-layout-frame") as HTMLElement & { visible?: boolean };
    const inner = document.createElement("x-layout-frame") as HTMLElement & { visible?: boolean };
    outer.appendChild(inner);

    expect(isThreadFrameHidden(inner)).toBe(false);
    outer.visible = false;
    expect(isThreadFrameHidden(inner)).toBe(true);
    outer.visible = true;
    inner.visible = false;
    expect(isThreadFrameHidden(inner)).toBe(true);
  });
});
