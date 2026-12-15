import { describe, expect, it } from "vitest";
import { buildProperNameIndexKey } from "./index-proper-name";

describe("index-proper-name", () => {
  it("reverses a multi-token name to family, given", () => {
    expect(buildProperNameIndexKey("James Paul Carter")).toEqual({
      display: "Carter, James Paul",
      sortBy: "Carter, James Paul",
    });
  });

  it("handles a two-token name", () => {
    expect(buildProperNameIndexKey("John Smith")).toEqual({
      display: "Smith, John",
      sortBy: "Smith, John",
    });
  });

  it("returns null for a single token", () => {
    expect(buildProperNameIndexKey("Madonna")).toBeNull();
  });
});
