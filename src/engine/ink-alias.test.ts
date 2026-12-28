import { describe, expect, it } from "vitest";
import { INVALID_ALIAS_TARGETS } from "./ink-alias";

describe("INVALID_ALIAS_TARGETS", () => {
  it("contains all system swatches and PDF reserved spot names", () => {
    expect([...INVALID_ALIAS_TARGETS].sort()).toEqual(
      ["[Black]", "[None]", "[Paper]", "[Registration]", "All", "None"].sort(),
    );
  });
});
