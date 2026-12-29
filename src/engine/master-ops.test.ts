import { describe, expect, it } from "vitest";
import type { DocumentData, FrameData } from "@/types";
import {
  buildMasterEditViewData,
  mergeFrameLayoutFromMaster,
  mergeMasterCanvasData,
} from "./master-ops";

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

describe("master canvas merge preserves document ink model (WU-13-08)", () => {
  const makeDoc = (): DocumentData => ({
    id: "doc-master-ink",
    width: 210,
    height: 297,
    columns: 1,
    gap: 0,
    paragraphStyle: {},
    textStyle: {},
    pages: [{
      id: "p1",
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      children: [],
    }],
    stories: [{ id: "story-1", content: "body" }],
    masters: [{
      id: "m1",
      prefix: "A",
      name: "Master",
      pages: [{
        id: "slot-0",
        width: 210,
        height: 297,
        columns: 1,
        gap: 0,
        paragraphStyle: {},
        textStyle: {},
        children: [],
      }],
    }],
    inkManager: { inks: { SpotA: { solidity: 0.2 } } },
    mixedInkGroups: [{
      id: "g1",
      name: "Group 1",
      inks: [{ name: "SpotA", type: "spot", initialPct: 100, repeat: 1, incrementPct: 0 }],
    }],
  });

  it("persists edited inkManager and mixedInkGroups while preserving pages/stories", () => {
    const doc = makeDoc();
    const view = buildMasterEditViewData(doc, "m1");
    expect(view).not.toBeNull();
    expect(view!.inkManager).toEqual(doc.inkManager);
    expect(view!.mixedInkGroups).toEqual(doc.mixedInkGroups);
    const edited: DocumentData = {
      ...view!,
      inkManager: { inks: { SpotB: { solidity: 0.8 } } },
      mixedInkGroups: [{
        id: "g2",
        name: "Group 2",
        inks: [{ name: "SpotB", type: "spot", initialPct: 50, repeat: 2, incrementPct: 10 }],
      }],
    };
    const merged = mergeMasterCanvasData(doc, "m1", edited);
    expect(merged.inkManager).toEqual(edited.inkManager);
    expect(merged.mixedInkGroups).toEqual(edited.mixedInkGroups);
    expect(merged.pages).toEqual(doc.pages);
    expect(merged.stories).toEqual(doc.stories);
  });

  it("drops inkManager and mixedInkGroups when removed in the master canvas view", () => {
    const doc = makeDoc();
    const view = buildMasterEditViewData(doc, "m1")!;
    const edited: DocumentData = { ...view };
    delete edited.inkManager;
    delete edited.mixedInkGroups;
    const merged = mergeMasterCanvasData(doc, "m1", edited);
    expect("inkManager" in merged).toBe(false);
    expect("mixedInkGroups" in merged).toBe(false);
  });
});

describe("mergeMasterCanvasData legacy master textStyle (WU-14-23)", () => {
  it("preserves the master textStyle when merging canvas edits", () => {
    const fullDoc: DocumentData = {
      id: "doc-master-ts",
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      masters: [{
        id: "m1",
        prefix: "A",
        name: "Master",
        textStyle: { color: "SpotA", colorTint: 40, colorOverprint: true },
        pages: [{ id: "m1p1", width: 210, height: 297, columns: 1, gap: 0, paragraphStyle: {}, textStyle: {}, children: [] }],
      }],
      pages: [],
    };
    const canvasData = {
      ...fullDoc,
      masters: [],
      pages: [{ id: "m1p1", masterId: "m1", width: 210, height: 297, columns: 1, gap: 0, paragraphStyle: {}, textStyle: {}, children: [] }],
    };
    const merged = mergeMasterCanvasData(fullDoc, "m1", canvasData);
    expect(merged.masters?.[0]?.textStyle).toEqual({ color: "SpotA", colorTint: 40, colorOverprint: true });
  });
});
