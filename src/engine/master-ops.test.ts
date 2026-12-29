import { describe, expect, it } from "vitest";
import type { FrameData } from "@/types";
import { mergeFrameLayoutFromMaster } from "./master-ops";

const frame = (overrides: Partial<FrameData> = {}): FrameData => ({
  type: "frame",
  id: "f1",
  left: 0,
  top: 0,
  width: 10,
  height: 10,
  position: "absolute",
  children: [],
  ...overrides,
});

describe("mergeFrameLayoutFromMaster spot paint sync (WU-11-02)", () => {
  it("copies border/background tint, overprint, and cloned lineStyle from master", () => {
    const masterLineStyle = { strokeTint: 60, strokeOverprint: true };
    const local = frame({
      borderTint: 10,
      borderOverprint: false,
      backgroundTint: 10,
      backgroundOverprint: true,
      lineStyle: { strokeTint: 20 },
    });
    const master = frame({
      borderTint: 40,
      borderOverprint: true,
      backgroundTint: 25,
      backgroundOverprint: false,
      lineStyle: masterLineStyle,
    });
    const merged = mergeFrameLayoutFromMaster(local, master);
    expect(merged.borderTint).toBe(40);
    expect(merged.borderOverprint).toBe(true);
    expect(merged.backgroundTint).toBe(25);
    expect(merged.backgroundOverprint).toBe(false);
    expect(merged.lineStyle).toEqual(masterLineStyle);
    expect(merged.lineStyle).not.toBe(masterLineStyle);
  });

  it("deletes stale local values when master fields are undefined", () => {
    const local = frame({
      borderTint: 40,
      borderOverprint: true,
      backgroundTint: 25,
      backgroundOverprint: false,
      lineStyle: { strokeTint: 60, strokeOverprint: true },
    });
    const merged = mergeFrameLayoutFromMaster(local, frame());
    expect("borderTint" in merged).toBe(false);
    expect("borderOverprint" in merged).toBe(false);
    expect("backgroundTint" in merged).toBe(false);
    expect("backgroundOverprint" in merged).toBe(false);
    expect("lineStyle" in merged).toBe(false);
  });
});
