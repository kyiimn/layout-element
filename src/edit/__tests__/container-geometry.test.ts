// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  Z_INDEX_MAX_LAYOUT,
  Z_INDEX_ROLE_AD,
  Z_INDEX_ROLE_HEADER,
} from "@/constants";
import {
  getNextLayoutZIndex,
  screenToContainerMmWithPadding,
} from "../container-geometry";

describe("container-geometry (NG-15)", () => {
  it("computes next z-index ignoring ad/header role sentinels and values >= Z_INDEX_MAX_LAYOUT", () => {
    expect(getNextLayoutZIndex([])).toBe(1);
    expect(getNextLayoutZIndex(null)).toBe(1);
    expect(
      getNextLayoutZIndex([
        { zIndex: 5 },
        { zIndex: Z_INDEX_ROLE_AD },
        { zIndex: Z_INDEX_ROLE_HEADER },
        { zIndex: Z_INDEX_MAX_LAYOUT },
      ]),
    ).toBe(6);
    expect(getNextLayoutZIndex([{ zIndex: Z_INDEX_MAX_LAYOUT - 1 }])).toBe(
      Z_INDEX_MAX_LAYOUT,
    );
  });

  it("supports exclude and excludeLocked options", () => {
    const self = { zIndex: 10 };
    const locked = { zIndex: 9, lock: true };
    const normal = { zIndex: 3 };
    expect(getNextLayoutZIndex([self, locked, normal], { exclude: self })).toBe(10);
    expect(
      getNextLayoutZIndex([self, locked, normal], { exclude: self, excludeLocked: true }),
    ).toBe(4);
  });

  it("preserves negative coords when clampNonNegative is false and clamps when true", () => {
    const container = document.createElement("div");
    container.getBoundingClientRect = () =>
      ({ left: 100, top: 100, width: 200, height: 200, right: 300, bottom: 300, x: 100, y: 100, toJSON: () => ({}) }) as DOMRect;

    const unclamped = screenToContainerMmWithPadding(
      container,
      80,
      90,
      (px) => px / 2,
      5,
      5,
      { clampNonNegative: false },
    );
    expect(unclamped.left).toBe(-15);
    expect(unclamped.top).toBe(-10);

    const clamped = screenToContainerMmWithPadding(
      container,
      80,
      90,
      (px) => px / 2,
      5,
      5,
      { clampNonNegative: true },
    );
    expect(clamped.left).toBe(0);
    expect(clamped.top).toBe(0);
  });
});
