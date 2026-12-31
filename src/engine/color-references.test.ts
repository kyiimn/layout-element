import { describe, expect, it } from "vitest";
import type {
  CMYKColorSet,
  ColorSwatchEntry,
  DocumentData,
  EndnoteOptions,
  FrameData,
  PageData,
  StoryData,
  TableData,
} from "@/types";
import { DEFAULT_ENDNOTE_OPTIONS, DEFAULT_FOOTNOTE_OPTIONS } from "@/types";
import {
  collectSwatchInternalReferences,
  countSwatchReferences,
  findUnusedSwatches,
  mergeColorsInDocumentData,
  normalizeColorSetEntries,
  remapDocumentColorNamesInPlace,
  renameColorInDocumentData,
  replaceColorInDocumentData,
  visitDocumentColorSlots,
} from "./color-references";

const COLOR_FIELDS = ["color", "underlineColor", "breaklineColor", "outlineColor"] as const;

const makePage = (id: string, children: FrameData[]): PageData => ({
  id,
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {
    color: "SpotA",
    underlineColor: "SpotA",
    breaklineColor: "SpotA",
    outlineColor: "SpotA",
  },
  children,
});

const makeColorSet = (): CMYKColorSet => ({
  SpotA: {
    kind: "base",
    colorType: "spot",
    colorModel: "cmyk",
    cmyk: { c: 0, m: 255, y: 255, k: 0 },
    spotName: "PANTONE SpotA",
  },
  ProcessRed: { c: 255, m: 0, y: 0, k: 0 },
  TintA: { kind: "tint", parentName: "SpotA", tint: 50 },
  MixA: {
    kind: "mixed-ink",
    components: [
      { name: "SpotA", type: "spot", tint: 40 },
      { name: "Cyan", type: "process", tint: 20 },
    ],
  },
  Unused: { c: 0, m: 0, y: 0, k: 100 },
  LinkedSpot: {
    kind: "base",
    colorType: "spot",
    colorModel: "cmyk",
    cmyk: { c: 0, m: 180, y: 90, k: 0 },
    spotName: "PANTONE Linked",
    linkedExternal: true,
  },
});

const makeTable = (): TableData => ({
  type: "table",
  id: "table-1",
  colWidths: [40],
  borders: {
    h: [[{ width: 0.1, color: "SpotA", style: "solid" }]],
    v: [[{ width: 0.1, color: "SpotA", style: "solid" }]],
  },
  children: [
    {
      type: "tr",
      id: "tr-1",
      height: 10,
      children: [
        {
          type: "td",
          id: "cell-1",
          backgroundColor: "SpotA",
          diagonalColor: "SpotA",
          diagonalWidth: 0.1,
          children: [
            {
              type: "frame",
              id: "cell-nested-frame",
              left: 0,
              top: 0,
              width: 1,
              height: 1,
              backgroundColor: "SpotA",
            },
          ],
        },
      ],
    },
  ],
});

const makeDoc = (): DocumentData => {
  const textFrameFrame: FrameData = {
    type: "frame",
    id: "tf-host",
    left: 0,
    top: 0,
    width: 1,
    height: 1,
    children: {
      type: "text-frame",
      id: "tf-1",
      textStyle: {
        color: "SpotA",
        underlineColor: "SpotA",
        breaklineColor: "SpotA",
        outlineColor: "SpotA",
      },
      paragraphs: [
        {
          textStyle: {
            color: "SpotA",
            underlineColor: "SpotA",
            breaklineColor: "SpotA",
            outlineColor: "SpotA",
          },
        },
      ],
      content: [
        {
          content: "text",
          textInlineStyle: {
            color: "SpotA",
            underlineColor: "SpotA",
            breaklineColor: "SpotA",
            outlineColor: "SpotA",
          },
        },
      ],
      column: [40, 40],
      gap: [4],
      columnRule: { width: 0.5, color: "SpotA" },
    },
  };
  const imageFrame: FrameData = {
    type: "frame",
    id: "img-host",
    left: 0,
    top: 0,
    width: 1,
    height: 1,
    children: {
      type: "image",
      id: "img-1",
      dpi: 300,
      url: "img.png",
      colorizeColor: "SpotA",
      placedSpotInks: [
        {
          spotName: "PANTONE Linked",
          alternate: { model: "cmyk", cmyk: { c: 0, m: 180, y: 90, k: 0 } },
          sourceFormat: "pdf",
        },
      ],
    },
  };
  const tableFrame: FrameData = {
    type: "frame",
    id: "table-host",
    left: 0,
    top: 0,
    width: 1,
    height: 1,
    children: makeTable(),
  };
  const mainFrame: FrameData = {
    type: "frame",
    id: "frame-1",
    left: 0,
    top: 0,
    width: 1,
    height: 1,
    backgroundColor: "SpotA",
    borderColor: "SpotA",
    shape: "line",
    lineStyle: { strokeColor: "SpotA" },
    children: [textFrameFrame, imageFrame, tableFrame],
  };
  const masterFrame: FrameData = {
    type: "frame",
    id: "master-frame-1",
    left: 0,
    top: 0,
    width: 1,
    height: 1,
    borderColor: "SpotA",
  };
  const story: StoryData = {
    id: "story-1",
    paragraphs: [
      {
        textStyle: {
          color: "SpotA",
          underlineColor: "SpotA",
          breaklineColor: "SpotA",
          outlineColor: "SpotA",
        },
      },
    ],
    content: [
      {
        content: "story text",
        textInlineStyle: {
          color: "SpotA",
          underlineColor: "SpotA",
          breaklineColor: "SpotA",
          outlineColor: "SpotA",
        },
      },
    ],
  };
  return {
    id: "doc-1",
    width: 210,
    height: 297,
    columns: 1,
    gap: 0,
    paragraphStyle: {},
    textStyle: {
      color: "SpotA",
      underlineColor: "SpotA",
      breaklineColor: "SpotA",
      outlineColor: "SpotA",
    },
    pages: [makePage("page-1", [mainFrame])],
    masters: [
      {
        id: "master-1",
        prefix: "M",
        name: "Master",
        pages: [makePage("master-page-1", [masterFrame])],
      },
    ],
    styles: [
      {
        name: "Style1",
        textStyle: {
          color: "SpotA",
          underlineColor: "SpotA",
          breaklineColor: "SpotA",
          outlineColor: "SpotA",
        },
      },
    ],
    stories: [story],
    colors: makeColorSet(),
    mixedInkGroups: [
      {
        id: "group-1",
        name: "Group1",
        inks: [
          { name: "SpotA", type: "spot", initialPct: 10, repeat: 2, incrementPct: 5 },
        ],
      },
    ],
    inkManager: {
      inks: {
        SpotA: { aliasTo: "SpotA", printingOrder: 1 },
      },
    },
    footnoteOptions: {
      ...DEFAULT_FOOTNOTE_OPTIONS,
      ruleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.ruleAbove, color: "SpotA" },
      continuationRuleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.continuationRuleAbove, color: "SpotA" },
    },
    endnoteOptions: {
      ...DEFAULT_ENDNOTE_OPTIONS,
      rule: { enabled: true, weightMm: 0.25, style: "solid", color: "SpotA", offsetMm: 1 },
    } as unknown as EndnoteOptions,
  };
};

const expectStyleName = (style: Record<string, unknown> | undefined, name: string): void => {
  for (const field of COLOR_FIELDS) {
    expect(style?.[field]).toBe(name);
  }
};

const expectAllReferences = (
  doc: DocumentData,
  name: string,
  expectSwatchDag = true,
  expectInkManager = true,
  expectMixedInkGroups = true,
): void => {
  expectStyleName(doc.textStyle as Record<string, unknown>, name);
  expectStyleName(doc.pages?.[0]?.textStyle as Record<string, unknown>, name);
  expectStyleName(doc.masters?.[0]?.pages?.[0]?.textStyle as Record<string, unknown>, name);
  expectStyleName(doc.styles?.[0]?.textStyle as Record<string, unknown>, name);
  expectStyleName(doc.stories?.[0]?.paragraphs?.[0]?.textStyle as Record<string, unknown>, name);
  const storyRun = doc.stories?.[0]?.content?.[0];
  if (typeof storyRun === "object") {
    expectStyleName(storyRun.textInlineStyle as Record<string, unknown>, name);
  } else {
    throw new Error("expected story inline run");
  }

  const mainFrame = doc.pages?.[0]?.children?.[0];
  expect(mainFrame?.backgroundColor).toBe(name);
  expect(mainFrame?.borderColor).toBe(name);
  expect(mainFrame?.lineStyle?.strokeColor).toBe(name);

  const childFrames = mainFrame?.children;
  if (!Array.isArray(childFrames)) throw new Error("expected frame children array");
  const tfFrame = childFrames[0];
  const tf = tfFrame?.children;
  if (!tf || Array.isArray(tf) || tf.type !== "text-frame") throw new Error("expected text-frame");
  expectStyleName(tf.textStyle as Record<string, unknown>, name);
  expectStyleName(tf.paragraphs?.[0]?.textStyle as Record<string, unknown>, name);
  const inline = tf.content?.[0];
  if (typeof inline !== "object") throw new Error("expected inline run");
  expectStyleName(inline.textInlineStyle as Record<string, unknown>, name);
  expect(tf.columnRule?.color).toBe(name);

  const imgFrame = childFrames[1];
  const img = imgFrame?.children;
  if (!img || Array.isArray(img) || img.type !== "image") throw new Error("expected image");
  expect(img.colorizeColor).toBe(name);

  const tableFrame = childFrames[2];
  const table = tableFrame?.children;
  if (!table || Array.isArray(table) || table.type !== "table") throw new Error("expected table");
  expect(table.borders?.h?.[0]?.[0]?.color).toBe(name);
  expect(table.borders?.v?.[0]?.[0]?.color).toBe(name);
  const cell = table.children?.[0]?.children?.[0];
  expect(cell?.backgroundColor).toBe(name);
  expect(cell?.diagonalColor).toBe(name);
  expect(cell?.children?.[0]?.backgroundColor).toBe(name);

  const masterFrame = doc.masters?.[0]?.pages?.[0]?.children?.[0];
  expect(masterFrame?.borderColor).toBe(name);

  expect(doc.footnoteOptions?.ruleAbove.color).toBe(name);
  expect(doc.footnoteOptions?.continuationRuleAbove.color).toBe(name);
  expect((doc.endnoteOptions as unknown as { rule?: { color?: string } })?.rule?.color).toBe(name);

  if (expectSwatchDag) {
    const tint = doc.colors?.["TintA"];
    expect(tint && "kind" in tint && tint.kind === "tint" ? tint.parentName : undefined).toBe(name);
    const mix = doc.colors?.["MixA"];
    expect(
      mix && "kind" in mix && mix.kind === "mixed-ink"
        ? mix.components.find((c) => c.type === "spot")?.name
        : undefined,
    ).toBe(name);
  }
  if (expectMixedInkGroups) {
    expect(doc.mixedInkGroups?.[0]?.inks[0]?.name).toBe(name);
  }
  if (expectInkManager) {
    expect(Object.keys(doc.inkManager?.inks ?? {})).toContain(name);
    expect(doc.inkManager?.inks?.[name]?.aliasTo).toBeUndefined();
  }
};

describe("color-references — 15-path atomic rewriting", () => {
  it("renames a swatch across every reference path and chains A → B → C", () => {
    const src = makeDoc();
    const snapshot = structuredClone(src);
    const baseCount = countSwatchReferences(src, "SpotA");
    expect(baseCount).toBeGreaterThan(20);

    const renamed = renameColorInDocumentData(src, "SpotA", "SpotB");
    expect(src).toEqual(snapshot);
    expect(renamed.colors?.["SpotA"]).toBeUndefined();
    expect(renamed.colors?.["SpotB"]).toBeDefined();
    expectAllReferences(renamed, "SpotB");
    expect(countSwatchReferences(renamed, "SpotA")).toBe(0);
    expect(countSwatchReferences(renamed, "SpotB")).toBe(baseCount - 1);

    const chained = renameColorInDocumentData(renamed, "SpotB", "SpotC");
    expect(chained.colors?.["SpotB"]).toBeUndefined();
    expect(chained.colors?.["SpotC"]).toBeDefined();
    expectAllReferences(chained, "SpotC");
    expect(countSwatchReferences(chained, "SpotC")).toBe(baseCount - 1);
  });

  it("replaces a deleted swatch reference with a process swatch and cleans mixed inks", () => {
    const src = makeDoc();
    const result = replaceColorInDocumentData(src, "SpotA", "ProcessRed");
    expect(result.colors?.["SpotA"]).toBeUndefined();
    expect(result.colors?.["ProcessRed"]).toBeDefined();
    expect(countSwatchReferences(result, "SpotA")).toBe(0);
    expect(result.colors?.["TintA"] && "parentName" in result.colors["TintA"] ? result.colors["TintA"].parentName : undefined).toBe("ProcessRed");
    expect(result.colors?.["MixA"]).toBeUndefined();
    expect(result.mixedInkGroups).toBeUndefined();
    expectAllReferences(result, "ProcessRed", false, false, false);
    expect(result.inkManager?.inks?.["ProcessRed"]).toBeUndefined();
  });

  it("merges duplicate process channels and keeps valid mixed inks after replacement", () => {
    const src = makeDoc();
    src.colors = {
      SpotA: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 255, k: 0 },
      },
      SpotB: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 255, k: 0 },
      },
      ProcessCyan: {
        kind: "base",
        colorType: "process",
        colorModel: "cmyk",
        cmyk: { c: 255, m: 0, y: 0, k: 0 },
      },
      MixKeep: {
        kind: "mixed-ink",
        components: [
          { name: "SpotA", type: "spot", tint: 50 },
          { name: "SpotB", type: "spot", tint: 10 },
          { name: "Cyan", type: "process", tint: 20 },
        ],
      },
    };
    const result = replaceColorInDocumentData(src, "SpotA", "ProcessCyan");
    const mix = result.colors?.["MixKeep"];
    expect(mix && "kind" in mix && mix.kind === "mixed-ink").toBe(true);
    if (mix && "kind" in mix && mix.kind === "mixed-ink") {
      expect(mix.components).toEqual([
        expect.objectContaining({ name: "Cyan", type: "process", tint: 60 }),
        expect.objectContaining({ name: "SpotB", type: "spot", tint: 10 }),
      ]);
      expect(mix.components.filter((c) => c.name === "Cyan")).toHaveLength(1);
    }
  });

  it("merges multiple swatches into a target and rewrites every reference", () => {
    const src = makeDoc();
    const merged = mergeColorsInDocumentData(src, ["SpotA", "TintA"], "ProcessRed");
    expect(merged.colors?.["SpotA"]).toBeUndefined();
    expect(merged.colors?.["TintA"]).toBeUndefined();
    expect(merged.colors?.["ProcessRed"]).toBeDefined();
    expect(countSwatchReferences(merged, "SpotA")).toBe(0);
    expect(countSwatchReferences(merged, "TintA")).toBe(0);
    expect(merged.textStyle.color).toBe("ProcessRed");
    expect(merged.pages?.[0]?.children?.[0]?.backgroundColor).toBe("ProcessRed");
    expect(merged.mixedInkGroups).toBeUndefined();
    expect(merged.inkManager?.inks?.["ProcessRed"]?.aliasTo).toBeUndefined();
  });

  it("keeps a target swatch when it is also included in sourceNames", () => {
    const src = makeDoc();
    const merged = mergeColorsInDocumentData(src, ["SpotA", "TintA"], "SpotA");
    expect(merged.colors?.["SpotA"]).toBeDefined();
    expect(merged.colors?.["TintA"]).toBeUndefined();
    expectAllReferences(merged, "SpotA", false);
  });

  it("finds unused swatches but keeps parents referenced by tint/mixed inks, linked external spots, and system swatches", () => {
    const doc = makeDoc();
    doc.colors = {
      ...makeColorSet(),
      ParentOnly: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 255, m: 0, y: 255, k: 0 },
      },
      TintChild: { kind: "tint", parentName: "ParentOnly", tint: 30 },
      MixParent: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
      },
      MixChild: {
        kind: "mixed-ink",
        components: [
          { name: "MixParent", type: "spot", tint: 30 },
          { name: "Cyan", type: "process", tint: 10 },
        ],
      },
      "[None]": {
        kind: "base",
        colorType: "process",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 0, k: 0 },
        systemRole: "none",
      },
    };
    const unused = findUnusedSwatches(doc);
    expect(unused).toEqual(["ProcessRed", "TintA", "MixA", "Unused", "TintChild", "MixChild"]);
    expect(unused).not.toContain("SpotA");
    expect(unused).not.toContain("ParentOnly");
    expect(unused).not.toContain("MixParent");
    expect(unused).not.toContain("LinkedSpot");
    expect(unused).not.toContain("[None]");
  });

  it("reads reference counts and placed inks from a deeply frozen document", () => {
    const freeze = (value: unknown): void => {
      if (typeof value !== "object" || value === null || Object.isFrozen(value)) return;
      Object.freeze(value);
      for (const child of Object.values(value)) freeze(child);
    };
    const doc = makeDoc();
    freeze(doc);
    expect(countSwatchReferences(doc, "SpotA")).toBe(55);
    expect(findUnusedSwatches(doc)).toEqual(["ProcessRed", "TintA", "MixA", "Unused"]);
  });

  it("counts references across all path classes", () => {
    const doc = makeDoc();
    // 9개 스타일 묶음(doc/page/master/style/story-paragraph/story-run/tf/tf-paragraph/tf-run) × 4필드
    // + 프레임 4 + 이미지 1 + columnRule 1 + 표 5 + 각주/미주 구분선 3
    // + 스와치 DAG 2 + mixedInkGroups 1 + inkManager key/aliasTo 2
    expect(countSwatchReferences(doc, "SpotA")).toBe(9 * 4 + 4 + 1 + 1 + 5 + 3 + 2 + 1 + 2);
    expect(countSwatchReferences(doc, "not-present")).toBe(0);
  });

  it("protects process colorant names in mixed inks and mixedInkGroups from swatch rewriting", () => {
    const doc = makeDoc();
    doc.colors = {
      ...doc.colors,
      UserYellow: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 255, k: 0 },
        spotName: "User Yellow",
      },
      MixYellowProcess: {
        kind: "mixed-ink",
        components: [
          { name: "Yellow", type: "process", tint: 40 },
          { name: "SpotA", type: "spot", tint: 80 },
        ],
      },
    };
    doc.mixedInkGroups = [{
      id: "group-yellow",
      name: "Yellow Group",
      inks: [
        { name: "Yellow", type: "process", initialPct: 10, repeat: 2, incrementPct: 5 },
        { name: "SpotA", type: "spot", initialPct: 20, repeat: 1, incrementPct: 0 },
      ],
    }];

    expect(countSwatchReferences(doc, "UserYellow")).toBe(0);
    expect(findUnusedSwatches(doc)).toContain("UserYellow");

    const renamed = renameColorInDocumentData(doc, "UserYellow", "BrandYellow");
    expect(renamed.colors?.["UserYellow"]).toBeUndefined();
    expect(renamed.colors?.["BrandYellow"]).toBeDefined();
    const renamedMix = renamed.colors?.["MixYellowProcess"];
    if (!renamedMix || !("kind" in renamedMix) || renamedMix.kind !== "mixed-ink") {
      throw new Error("expected renamed mixed ink");
    }
    expect(renamedMix.components).toEqual([
      { name: "Yellow", type: "process", tint: 40 },
      { name: "SpotA", type: "spot", tint: 80 },
    ]);
    expect(renamed.mixedInkGroups?.[0]?.inks).toEqual([
      { name: "Yellow", type: "process", initialPct: 10, repeat: 2, incrementPct: 5 },
      { name: "SpotA", type: "spot", initialPct: 20, repeat: 1, incrementPct: 0 },
    ]);
    expect(countSwatchReferences(renamed, "UserYellow")).toBe(0);
    expect(findUnusedSwatches(renamed)).toContain("BrandYellow");

    const replaced = replaceColorInDocumentData(doc, "UserYellow", "SpotA");
    expect(replaced.colors?.["UserYellow"]).toBeUndefined();
    expect(replaced.colors?.["SpotA"]).toBeDefined();
    const replacedMix = replaced.colors?.["MixYellowProcess"];
    if (!replacedMix || !("kind" in replacedMix) || replacedMix.kind !== "mixed-ink") {
      throw new Error("expected replaced mixed ink");
    }
    expect(replacedMix.components).toEqual([
      { name: "Yellow", type: "process", tint: 40 },
      { name: "SpotA", type: "spot", tint: 80 },
    ]);
    expect(replaced.mixedInkGroups?.[0]?.inks[0]).toEqual({
      name: "Yellow",
      type: "process",
      initialPct: 10,
      repeat: 2,
      incrementPct: 5,
    });
  });

  it("removes invalid zero-ink process components and cleans degenerate mixed inks", () => {
    const doc = makeDoc();
    doc.colors = {
      SpotA: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 255, k: 0 },
        spotName: "PANTONE SpotA",
      },
      SpotB: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 255, k: 0 },
        spotName: "PANTONE SpotB",
      },
      ProcessWhite: {
        kind: "base",
        colorType: "process",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 0, k: 0 },
      },
      TwoSpotMix: {
        kind: "mixed-ink",
        components: [
          { name: "SpotA", type: "spot", tint: 50 },
          { name: "SpotB", type: "spot", tint: 60 },
        ],
      },
      SingleSpotMix: {
        kind: "mixed-ink",
        components: [
          { name: "SpotA", type: "spot", tint: 50 },
          { name: "Cyan", type: "process", tint: 20 },
        ],
      },
    };
    doc.textStyle = { ...doc.textStyle, color: "SingleSpotMix" };

    const result = replaceColorInDocumentData(doc, "SpotA", "ProcessWhite");
    expect(result.colors?.["ProcessWhite"]).toBeDefined();
    const twoSpot = result.colors?.["TwoSpotMix"];
    if (!twoSpot || !("kind" in twoSpot) || twoSpot.kind !== "mixed-ink") {
      throw new Error("expected valid mixed ink");
    }
    expect(twoSpot.components).toEqual([{ name: "SpotB", type: "spot", tint: 60 }]);
    expect(twoSpot.components.some((c) => c.name === "ProcessWhite")).toBe(false);
    expect(result.colors?.["SingleSpotMix"]).toBeUndefined();
    expect(result.textStyle.color).toBe("ProcessWhite");
  });

  it("rejects renaming, replacing, or merging protected system/process swatches", () => {
    const doc = makeDoc();
    for (const name of ["[None]", "[Paper]", "[Black]", "[Registration]", "Cyan", "Magenta", "Yellow", "Black"]) {
      expect(() => renameColorInDocumentData(doc, name, "Renamed")).toThrow(/protected/);
      expect(() => renameColorInDocumentData(doc, "SpotA", name)).toThrow(/protected/);
      expect(() => replaceColorInDocumentData(doc, name, "SpotA")).toThrow(/protected/);
      expect(() => mergeColorsInDocumentData(doc, [name], "SpotA")).toThrow(/protected/);
    }
  });

  it("treats a protected targetName in sourceNames as a no-op instead of a protected source", () => {
    const doc = makeDoc();
    const merged = mergeColorsInDocumentData(doc, ["[Black]"], "[Black]");
    expect(merged).toEqual(doc);
    expect(merged).not.toBe(doc);
  });

  it("merges only non-target sources when sourceNames includes the protected targetName", () => {
    const doc = makeDoc();
    doc.colors = {
      ...doc.colors,
      "[Black]": { c: 0, m: 0, y: 0, k: 255 },
    };
    const merged = mergeColorsInDocumentData(doc, ["[Black]", "SpotA"], "[Black]");
    expect(merged.colors?.["[Black]"]).toEqual({ c: 0, m: 0, y: 0, k: 255 });
    expect(merged.colors?.["SpotA"]).toBeUndefined();
    expect(merged.textStyle.color).toBe("[Black]");
    expect(countSwatchReferences(merged, "SpotA")).toBe(0);
  });

  it("still rejects a protected swatch when it is a real merge source", () => {
    const doc = makeDoc();
    expect(() => mergeColorsInDocumentData(doc, ["[Black]"], "SpotA")).toThrow(
      /Cannot merge protected swatch "\[Black\]" as a source/,
    );
  });

  it("rejects renaming onto an existing swatch and allows replacing to a system swatch", () => {
    const doc = makeDoc();
    expect(() => renameColorInDocumentData(doc, "SpotA", "ProcessRed")).toThrow(/existing swatch/);
    const replaced = replaceColorInDocumentData(doc, "SpotA", "[Black]");
    expect(replaced.colors?.["SpotA"]).toBeUndefined();
    expect(replaced.textStyle.color).toBe("[Black]");
  });

  it("treats prototype-named mixed ink components as absent own properties", () => {
    const doc = makeDoc();
    doc.colors = {
      SpotA: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 255, k: 0 },
      },
      MixProto: {
        kind: "mixed-ink",
        components: [{ name: "SpotA", type: "spot", tint: 50 }],
      },
    };
    const result = replaceColorInDocumentData(doc, "SpotA", "toString");
    expect(result.colors?.["MixProto"]).toBeUndefined();
    expect(result.textStyle.color).toBe("toString");
  });

  it("preserves surviving inkManager overrides when a remapped source key collides with them", () => {
    const doc = makeDoc();
    doc.inkManager = {
      inks: {
        SpotA: { solidity: 0.2 },
        SpotB: { solidity: 0.9 },
      },
    };

    const replaced = replaceColorInDocumentData(doc, "SpotA", "SpotB");
    expect(replaced.inkManager?.inks?.["SpotB"]?.solidity).toBe(0.9);

    const merged = mergeColorsInDocumentData(doc, ["SpotA"], "SpotB");
    expect(merged.inkManager?.inks?.["SpotB"]?.solidity).toBe(0.9);
  });

  it("removes a self-alias created when an inkManager key and its alias target are remapped together", () => {
    const doc = makeDoc();
    doc.inkManager = {
      inks: {
        SpotA: { aliasTo: "SpotB", solidity: 0.2 },
      },
    };
    const replaced = replaceColorInDocumentData(doc, "SpotA", "SpotB");
    expect(replaced.inkManager?.inks?.["SpotB"]?.solidity).toBe(0.2);
    expect(replaced.inkManager?.inks?.["SpotB"]?.aliasTo).toBeUndefined();
  });

  it("preserves the original external plate name when renaming a linkedExternal swatch without spotName", () => {
    const doc = makeDoc();
    doc.colors = {
      "PANTONE 185 C": {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 255, k: 0 },
        linkedExternal: true,
      },
    };
    doc.pages = [
      makePage("linked-image-page", [{
        type: "frame",
        id: "linked-image-frame",
        left: 0,
        top: 0,
        width: 10,
        height: 10,
        children: {
          type: "image",
          id: "linked-image",
          dpi: 300,
          url: "linked.pdf",
          placedSpotInks: [{
            spotName: "PANTONE 185 C",
            alternate: { model: "cmyk", cmyk: { c: 0, m: 255, y: 255, k: 0 } },
            sourceFormat: "pdf",
          }],
        },
      }]),
    ];

    expect(findUnusedSwatches(doc)).not.toContain("PANTONE 185 C");
    const renamed = renameColorInDocumentData(doc, "PANTONE 185 C", "Brand Red");
    const renamedEntry = renamed.colors?.["Brand Red"];
    expect(
      renamedEntry && typeof renamedEntry === "object" && "spotName" in renamedEntry
        ? renamedEntry.spotName
        : undefined,
    ).toBe("PANTONE 185 C");
    expect(findUnusedSwatches(renamed)).not.toContain("Brand Red");
  });

  it("breaks multi-node inkManager alias cycles after remapping keys on replace and merge", () => {
    const doc = makeDoc();
    doc.inkManager = {
      inks: {
        SpotA: { aliasTo: "SpotB" },
        SpotB: { aliasTo: "SpotC" },
        SpotC: { aliasTo: "SpotA" },
      },
    };
    for (const result of [
      replaceColorInDocumentData(doc, "SpotA", "SpotB"),
      mergeColorsInDocumentData(doc, ["SpotA"], "SpotB"),
    ]) {
      expect(result.inkManager?.inks?.SpotB).toEqual({ aliasTo: "SpotC" });
      expect(result.inkManager?.inks?.SpotC?.aliasTo).toBeUndefined();
    }
  });

  it("does not migrate inkManager keys onto system or process non-spot swatch names", () => {
    for (const target of ["[None]", "[Paper]", "Cyan", "ProcessRed"]) {
      const doc = makeDoc();
      doc.inkManager = {
        inks: {
          SpotA: { printingOrder: 1, inkType: "opaque", solidity: 0.7 },
        },
      };
      const replaced = replaceColorInDocumentData(doc, "SpotA", target);
      expect(Object.prototype.hasOwnProperty.call(replaced.inkManager?.inks ?? {}, target)).toBe(false);
      expect(replaced.textStyle.color).toBe(target);
    }

    const doc = makeDoc();
    doc.inkManager = {
      inks: {
        SpotA: { printingOrder: 1, inkType: "opaque", solidity: 0.7 },
      },
    };
    const renamed = renameColorInDocumentData(doc, "SpotA", "SpotB");
    expect(renamed.inkManager?.inks?.["SpotB"]).toEqual({
      printingOrder: 1,
      inkType: "opaque",
      solidity: 0.7,
    });
  });

  it("removes inkManager aliasTo targeting non-ink system swatches on replace and merge", () => {
    for (const target of ["[None]", "[Paper]", "[Registration]", "[Black]", "All", "None"]) {
      for (const operation of ["replace", "merge"] as const) {
        const doc = makeDoc();
        doc.inkManager = {
          inks: {
            SpotB: { aliasTo: "SpotA" },
          },
        };
        const result = operation === "replace"
          ? replaceColorInDocumentData(doc, "SpotA", target)
          : mergeColorsInDocumentData(doc, ["SpotA"], target);
        expect(result.inkManager?.inks?.SpotB?.aliasTo).toBeUndefined();
      }
    }
  });

  it("prunes empty ink entries and deletes inks after aliasTo cleanup", () => {
    const doc = makeDoc();
    doc.inkManager = { inks: { SpotA: { aliasTo: "SpotB" } } };
    const replaced = replaceColorInDocumentData(doc, "SpotB", "[Black]");
    expect(replaced.inkManager?.inks).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(replaced.inkManager ?? {}, "inks")).toBe(false);

    const keepDoc = makeDoc();
    keepDoc.inkManager = { inks: { SpotA: { aliasTo: "SpotB", solidity: 0.8 } } };
    const kept = replaceColorInDocumentData(keepDoc, "SpotB", "[None]");
    expect(kept.inkManager?.inks).toEqual({ SpotA: { solidity: 0.8 } });

    const cycleDoc = makeDoc();
    cycleDoc.inkManager = {
      inks: { SpotA: { aliasTo: "SpotB" }, SpotB: { aliasTo: "SpotA" } },
    };
    const cycled = replaceColorInDocumentData(cycleDoc, "SpotA", "SpotC");
    expect(cycled.inkManager?.inks).toEqual({ SpotB: { aliasTo: "SpotC" } });
    expect(Object.prototype.hasOwnProperty.call(cycled.inkManager?.inks ?? {}, "SpotC")).toBe(false);
  });

  it("does not migrate inkManager keys onto tint or mixed-ink swatches", () => {
    const doc = makeDoc();
    doc.colors = {
      ...doc.colors,
      TintB: { kind: "tint", parentName: "SpotB", tint: 50 },
      MixB: {
        kind: "mixed-ink",
        components: [
          { name: "SpotB", type: "spot", tint: 50 },
          { name: "Cyan", type: "process", tint: 20 },
        ],
      },
    };
    doc.inkManager = {
      inks: {
        SpotA: { printingOrder: 1, inkType: "opaque", solidity: 0.7 },
      },
    };
    for (const target of ["TintB", "MixB"]) {
      const replaced = replaceColorInDocumentData(doc, "SpotA", target);
      expect(
        Object.prototype.hasOwnProperty.call(replaced.inkManager?.inks ?? {}, target),
      ).toBe(false);
    }
  });

  it("removes inkManager aliasTo targeting tint or mixed-ink swatches on replace and merge", () => {
    const setup = (): DocumentData => {
      const doc = makeDoc();
      doc.colors = {
        ...doc.colors,
        TintB: { kind: "tint", parentName: "SpotB", tint: 50 },
        MixB: {
          kind: "mixed-ink",
          components: [
            { name: "SpotB", type: "spot", tint: 50 },
            { name: "Cyan", type: "process", tint: 20 },
          ],
        },
      };
      doc.inkManager = { inks: { SpotX: { aliasTo: "SpotA" } } };
      return doc;
    };

    const replacedTint = replaceColorInDocumentData(setup(), "SpotA", "TintB");
    expect(replacedTint.inkManager?.inks?.SpotX?.aliasTo).toBeUndefined();
    const mergedMix = mergeColorsInDocumentData(setup(), ["SpotA"], "MixB");
    expect(mergedMix.inkManager?.inks?.SpotX?.aliasTo).toBeUndefined();

    const baseDoc = makeDoc();
    baseDoc.colors = {
      ...baseDoc.colors,
      ProcessBlue: {
        kind: "base",
        colorType: "process",
        colorModel: "cmyk",
        cmyk: { c: 255, m: 0, y: 0, k: 0 },
      },
    };
    baseDoc.inkManager = { inks: { SpotX: { aliasTo: "SpotA" } } };
    // WU-P59-08 (T2-04): isValidCustomSpotAliasSwatch SSOT 계약 — 커스텀 process 스와치(ProcessBlue)는
    // aliasTo 대상으로 부적격이므로 제거(undefined)되어야 하며, PDF 프로세스 원색판(Cyan)과 커스텀 spot(SpotB)만 허용된다.
    expect(
      replaceColorInDocumentData(baseDoc, "SpotA", "ProcessBlue").inkManager?.inks?.SpotX?.aliasTo,
    ).toBeUndefined();
    expect(
      replaceColorInDocumentData(baseDoc, "SpotA", "Cyan").inkManager?.inks?.SpotX?.aliasTo,
    ).toBe("Cyan");
    expect(
      replaceColorInDocumentData(baseDoc, "SpotA", "SpotB").inkManager?.inks?.SpotX?.aliasTo,
    ).toBe("SpotB");
  });

  it("skips undefined swatch entries instead of throwing across rewrites", () => {
    const doc = makeDoc();
    doc.colors = {
      ...makeColorSet(),
      Broken: undefined as unknown as ColorSwatchEntry,
    };

    expect(collectSwatchInternalReferences(doc.colors).has("SpotA")).toBe(true);
    expect(collectSwatchInternalReferences(doc.colors).has("Broken")).toBe(false);
    const normalized = normalizeColorSetEntries(doc.colors);
    expect("Broken" in normalized).toBe(false);
    expect(normalized.SpotA?.kind).toBe("base");

    const replaced = replaceColorInDocumentData(doc, "SpotA", "ProcessRed");
    expect(replaced.colors?.["MixA"]).toBeUndefined();
    expect(replaced.textStyle.color).toBe("ProcessRed");

    const merged = mergeColorsInDocumentData(doc, ["SpotA"], "ProcessRed");
    expect(merged.colors?.["MixA"]).toBeUndefined();
    expect(merged.textStyle.color).toBe("ProcessRed");
  });

  it("P64-M-D: collectSwatchInternalReferences ignores process mixed-ink components and forbidden keys", () => {
    const colors: CMYKColorSet = {
      SpotA: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "SpotA",
      },
      SpotB: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 255, m: 0, y: 0, k: 0 },
        spotName: "SpotB",
      },
      MixWithProcess: {
        kind: "mixed-ink",
        components: [
          { name: "Cyan", type: "process", tint: 30 },
          { name: "Black", type: "process", tint: 10 },
          { name: "SpotA", type: "spot", tint: 50 },
        ],
      },
      TintOfB: {
        kind: "tint",
        parentName: "SpotB",
        tint: 40,
      },
    };
    Object.defineProperty(colors, "__proto__", {
      enumerable: true,
      configurable: true,
      value: { kind: "tint", parentName: "SpotPoison", tint: 50 },
    });

    const refs = collectSwatchInternalReferences(colors);
    expect(refs.has("SpotA")).toBe(true);
    expect(refs.has("SpotB")).toBe(true);
    expect(refs.has("Cyan")).toBe(false);
    expect(refs.has("Black")).toBe(false);
    expect(refs.has("SpotPoison")).toBe(false);

    expect(collectSwatchInternalReferences(undefined).size).toBe(0);
    expect(collectSwatchInternalReferences(null as unknown as CMYKColorSet).size).toBe(0);
    expect(collectSwatchInternalReferences([] as unknown as CMYKColorSet).size).toBe(0);
  });

  it("P66-M-B (T2-02, T2-03): strips default and whitespace-padded default across all color-references public APIs", () => {
    const badKeys = ["default", " default ", "\tdefault\n"];
    const doc = makeDoc();
    doc.colors = {
      ...makeColorSet(),
      default: { c: 0, m: 255, y: 0, k: 0 },
      " default ": { c: 0, m: 0, y: 255, k: 0 },
      "\tdefault\n": { c: 255, m: 0, y: 0, k: 0 },
    };

    const renamed = renameColorInDocumentData(doc, "SpotA", "SpotRenamed");
    const replaced = replaceColorInDocumentData(doc, "SpotA", "ProcessRed");
    const merged = mergeColorsInDocumentData(doc, ["SpotA"], "ProcessRed");
    const normalized = normalizeColorSetEntries(doc.colors);
    const unused = findUnusedSwatches(doc);

    for (const bad of badKeys) {
      expect(Object.prototype.hasOwnProperty.call(renamed.colors ?? {}, bad)).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(replaced.colors ?? {}, bad)).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(merged.colors ?? {}, bad)).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(normalized, bad)).toBe(false);
      expect(countSwatchReferences(doc, bad)).toBe(0);
      expect(unused).not.toContain(bad);
    }
  });

  it("protects PDF reserved spot names and never migrates ink overrides onto them", () => {
    for (const reserved of ["All", "None"]) {
      const doc = makeDoc();
      doc.inkManager = { inks: { SpotA: { printingOrder: 1, solidity: 0.7 } } };

      const replaced = replaceColorInDocumentData(doc, "SpotA", reserved);
      expect(replaced.textStyle.color).toBe(reserved);
      expect(Object.prototype.hasOwnProperty.call(replaced.inkManager?.inks ?? {}, reserved)).toBe(false);
      expect(replaced.inkManager?.inks).toBeUndefined();

      const merged = mergeColorsInDocumentData(doc, ["SpotA"], reserved);
      expect(merged.textStyle.color).toBe(reserved);
      expect(Object.prototype.hasOwnProperty.call(merged.inkManager?.inks ?? {}, reserved)).toBe(false);
      expect(merged.inkManager?.inks).toBeUndefined();

      expect(() => renameColorInDocumentData(doc, reserved, "Renamed")).toThrow(/protected/);
      expect(() => renameColorInDocumentData(doc, "SpotA", reserved)).toThrow(/protected/);
      expect(() => replaceColorInDocumentData(doc, reserved, "SpotA")).toThrow(/protected/);
      expect(() => mergeColorsInDocumentData(doc, [reserved], "SpotA")).toThrow(/protected/);
    }
  });

  it("reclassifies or removes mixedInkGroups spot entries replaced by process inks", () => {
    const doc = makeDoc();
    doc.colors = {
      ...doc.colors,
      SpotB: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 0, y: 255, k: 0 },
        spotName: "PANTONE SpotB",
      },
      ProcessRed: { c: 255, m: 0, y: 0, k: 0 },
    };
    doc.mixedInkGroups = [
      {
        id: "group-ramp",
        name: "Ramp",
        inks: [
          { name: "Cyan", type: "process", initialPct: 10, repeat: 2, incrementPct: 5 },
          { name: "SpotA", type: "spot", initialPct: 20, repeat: 2, incrementPct: 5 },
          { name: "SpotB", type: "spot", initialPct: 30, repeat: 2, incrementPct: 5 },
        ],
      },
      {
        id: "group-single",
        name: "Single",
        inks: [
          { name: "SpotA", type: "spot", initialPct: 10, repeat: 2, incrementPct: 5 },
        ],
      },
    ];

    const cyan = replaceColorInDocumentData(doc, "SpotA", "Cyan");
    expect(cyan.mixedInkGroups).toHaveLength(1);
    expect(cyan.mixedInkGroups?.[0]?.inks).toEqual([
      { name: "Cyan", type: "process", initialPct: 10, repeat: 2, incrementPct: 5 },
      { name: "SpotB", type: "spot", initialPct: 30, repeat: 2, incrementPct: 5 },
    ]);

    const composite = mergeColorsInDocumentData(doc, ["SpotA"], "ProcessRed");
    expect(composite.mixedInkGroups).toHaveLength(1);
    expect(composite.mixedInkGroups?.[0]?.inks).toEqual([
      { name: "Cyan", type: "process", initialPct: 10, repeat: 2, incrementPct: 5 },
      { name: "SpotB", type: "spot", initialPct: 30, repeat: 2, incrementPct: 5 },
    ]);
    expect(composite.mixedInkGroups?.[0]?.inks.some((ink) => ink.name === "ProcessRed")).toBe(false);
  });
});

describe("color-references — mixedInkGroups cleanup without colors (WU-P8.1-12)", () => {
  it("reclassifies process colorants and removes the group even when doc.colors is undefined", () => {
    const doc = makeDoc();
    delete doc.colors;
    doc.mixedInkGroups = [{
      id: "group-no-colors",
      name: "NoColors",
      inks: [
        { name: "SpotA", type: "spot", initialPct: 10, repeat: 2, incrementPct: 5 },
        { name: "SpotB", type: "spot", initialPct: 20, repeat: 2, incrementPct: 5 },
      ],
    }];

    const first = replaceColorInDocumentData(doc, "SpotA", "Cyan");
    expect(first.mixedInkGroups?.[0]?.inks).toEqual([
      { name: "Cyan", type: "process", initialPct: 10, repeat: 2, incrementPct: 5 },
      { name: "SpotB", type: "spot", initialPct: 20, repeat: 2, incrementPct: 5 },
    ]);

    const second = replaceColorInDocumentData(first, "SpotB", "Black");
    expect(second.mixedInkGroups).toBeUndefined();
  });
});

describe("color-references nested mixed-ink cleanup (WU-11-06)", () => {
  it("removes mixed inks whose only spot component is a nested mixed ink after replacement", () => {
    const doc = makeDoc();
    doc.colors = {
      ...doc.colors,
      InnerMix: {
        kind: "mixed-ink",
        components: [{ name: "SpotA", type: "spot", tint: 100 }],
      },
      OuterNested: {
        kind: "mixed-ink",
        components: [{ name: "InnerMix", type: "spot", tint: 100 }],
      },
    };
    const replaced = replaceColorInDocumentData(doc, "SpotA", "ProcessRed");
    expect(replaced.colors?.InnerMix).toBeUndefined();
    expect(replaced.colors?.OuterNested).toBeUndefined();
  });
});

describe("inkManager deterministic collision merge (WU-12-16)", () => {
  it("selects the alphabetically first remapped source independent of key insertion order", () => {
    const makeCollisionDoc = (reverse: boolean) => {
      const doc = makeDoc();
      doc.colors = {
        ...doc.colors,
        SpotC: {
          kind: "base",
          colorType: "spot",
          colorModel: "cmyk",
          cmyk: { c: 0, m: 0, y: 0, k: 255 },
          spotName: "PANTONE C",
        },
      };
      doc.inkManager = {
        inks: reverse
          ? { SpotB: { solidity: 0.8 }, SpotA: { solidity: 0.2 } }
          : { SpotA: { solidity: 0.2 }, SpotB: { solidity: 0.8 } },
      };
      return doc;
    };
    const mergedForward = mergeColorsInDocumentData(makeCollisionDoc(false), ["SpotA", "SpotB"], "SpotC");
    const mergedReverse = mergeColorsInDocumentData(makeCollisionDoc(true), ["SpotA", "SpotB"], "SpotC");
    expect(mergedForward.inkManager?.inks?.["SpotC"]?.solidity).toBe(0.2);
    expect(mergedReverse.inkManager?.inks?.["SpotC"]?.solidity).toBe(0.2);
  });
});

describe("color-references prototype-key defense (WU-13-09)", () => {
  it("rejects forbidden target swatch names in rename and drops forbidden source map keys (WU-13.1-08)", () => {
    const doc = makeDoc();
    expect(() => renameColorInDocumentData(doc, "SpotA", "__proto__")).toThrow(
      /Invalid target swatch name/,
    );
    const polluted = makeDoc();
    polluted.colors = JSON.parse(
      '{"__proto__":{"c":0,"m":0,"y":0,"k":100},"SpotA":{"kind":"base","colorType":"spot","colorModel":"cmyk","cmyk":{"c":0,"m":255,"y":0,"k":0}}}',
    ) as CMYKColorSet;
    const renamed = renameColorInDocumentData(polluted, "SpotA", "SpotB");
    const colors = renamed.colors ?? {};
    expect(Object.getPrototypeOf(colors)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(colors, "__proto__")).toBe(false);
    expect(colors.SpotB).toBeDefined();
  });

  it("skips forbidden ink keys during remap and treats prototype color names as absent own properties", () => {
    const doc = makeDoc();
    doc.inkManager = {
      inks: JSON.parse(
        '{"__proto__":{"solidity":0.5},"constructor":{"solidity":0.4},"prototype":{"solidity":0.3},"SpotA":{"solidity":0.2}}',
      ) as Record<string, { solidity: number }>,
    };
    const replaced = replaceColorInDocumentData(doc, "SpotA", "SpotB");
    const inks = replaced.inkManager?.inks ?? {};
    expect(Object.getPrototypeOf(inks)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(inks, "__proto__")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(inks, "constructor")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(inks, "prototype")).toBe(false);
    expect(inks.SpotB?.solidity).toBe(0.2);

    const protoNameDoc = makeDoc();
    protoNameDoc.colors = {
      ...protoNameDoc.colors,
      SpotA: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
      },
    };
    const renamed = replaceColorInDocumentData(protoNameDoc, "SpotA", "toString");
    expect(renamed.textStyle.color).toBe("toString");
    expect(Object.prototype.hasOwnProperty.call(renamed.colors ?? {}, "toString")).toBe(false);
  });

  it("merges duplicate mixed-ink process components subtractively (WU-14.1-01)", () => {
    const doc = makeDoc();
    doc.colors = {
      ...doc.colors,
      ProcessCyanA: {
        kind: "base",
        colorType: "process",
        colorModel: "cmyk",
        cmyk: { c: 255, m: 0, y: 0, k: 0 },
      },
      SpotToReplace: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 255, m: 0, y: 0, k: 0 },
        spotName: "SpotToReplace",
      },
      SpotKeep: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "SpotKeep",
      },
      MixSub: {
        kind: "mixed-ink",
        components: [
          { name: "Cyan", type: "process", tint: 60 },
          { name: "SpotToReplace", type: "spot", tint: 60 },
          { name: "SpotKeep", type: "spot", tint: 100 },
        ],
      },
      MixEdge: {
        kind: "mixed-ink",
        components: [
          { name: "Cyan", type: "process", tint: 0 },
          { name: "SpotToReplace", type: "spot", tint: 50 },
          { name: "SpotKeep", type: "spot", tint: 100 },
        ],
      },
      MixFull: {
        kind: "mixed-ink",
        components: [
          { name: "Cyan", type: "process", tint: 100 },
          { name: "SpotToReplace", type: "spot", tint: 30 },
          { name: "SpotKeep", type: "spot", tint: 100 },
        ],
      },
    };
    const replaced = replaceColorInDocumentData(doc, "SpotToReplace", "ProcessCyanA");
    const mixSub = replaced.colors?.MixSub;
    expect(mixSub && "kind" in mixSub && mixSub.kind === "mixed-ink").toBe(true);
    if (mixSub && "kind" in mixSub && mixSub.kind === "mixed-ink") {
      const cyan = mixSub.components.find((comp) => comp.name === "Cyan");
      expect(cyan?.tint).toBeCloseTo(84, 5);
    }
    const mixEdge = replaced.colors?.MixEdge;
    if (mixEdge && "kind" in mixEdge && mixEdge.kind === "mixed-ink") {
      const cyan = mixEdge.components.find((comp) => comp.name === "Cyan");
      expect(cyan?.tint).toBeCloseTo(50, 5);
    }
    const mixFull = replaced.colors?.MixFull;
    if (mixFull && "kind" in mixFull && mixFull.kind === "mixed-ink") {
      const cyan = mixFull.components.find((comp) => comp.name === "Cyan");
      expect(cyan?.tint).toBeCloseTo(100, 5);
    }
  });

  it("strips forbidden keys even when merge sourceSet becomes empty (WU-14.1-02)", () => {
    const doc = makeDoc();
    const colors: CMYKColorSet = {
      SpotA: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
      },
    };
    Object.defineProperty(colors, "__proto__", {
      value: { c: 0, m: 0, y: 0, k: 100 },
      enumerable: true,
      configurable: true,
    });
    Object.defineProperty(colors, "constructor", {
      value: { c: 0, m: 0, y: 0, k: 100 },
      enumerable: true,
      configurable: true,
    });
    Object.defineProperty(colors, "prototype", {
      value: { c: 0, m: 0, y: 0, k: 100 },
      enumerable: true,
      configurable: true,
    });
    doc.colors = colors;
    const merged = mergeColorsInDocumentData(doc, ["__proto__"], "Target");
    const keys = Object.keys(merged.colors ?? {});
    expect(keys).not.toContain("__proto__");
    expect(keys).not.toContain("constructor");
    expect(keys).not.toContain("prototype");
  });

  it("drops forbidden keys in mergeColorsInDocumentData and normalizeColorSetEntries (WU-14-21)", () => {
    const doc = makeDoc();
    doc.colors = JSON.parse(
      '{"__proto__":{"c":0,"m":0,"y":0,"k":100},"constructor":{"c":0,"m":0,"y":0,"k":100},"prototype":{"c":0,"m":0,"y":0,"k":100},"SpotA":{"kind":"base","colorType":"spot","colorModel":"cmyk","cmyk":{"c":0,"m":255,"y":0,"k":0}}}',
    ) as CMYKColorSet;
    expect(() => mergeColorsInDocumentData(doc, ["SpotA"], "__proto__")).toThrow(/Invalid target swatch name/);
    const merged = mergeColorsInDocumentData(doc, ["SpotA", "__proto__", "constructor", "prototype"], "SpotB");
    const colors = merged.colors ?? {};
    expect(Object.getPrototypeOf(colors)).toBe(Object.prototype);
    for (const key of ["__proto__", "constructor", "prototype"]) {
      expect(Object.prototype.hasOwnProperty.call(colors, key)).toBe(false);
    }
    expect(colors.SpotB).toBeDefined();

    const normalized = normalizeColorSetEntries(doc.colors);
    expect(Object.getPrototypeOf(normalized)).toBe(Object.prototype);
    for (const key of ["__proto__", "constructor", "prototype"]) {
      expect(Object.prototype.hasOwnProperty.call(normalized, key)).toBe(false);
    }
  });

  it("P49 matrix B: enforces invalid target names, DAG self-cycle/dangling guards, tint flattening, deterministic merge, and NFC placedSpotInks", () => {
    const baseSpot = (spotName: string) => ({
      kind: "base" as const,
      colorType: "spot" as const,
      colorModel: "cmyk" as const,
      cmyk: { c: 0, m: 255, y: 0, k: 0 },
      spotName,
    });
    const doc = {
      pages: [],
      colors: {
        SpotA: baseSpot("SpotA"),
        SpotB: baseSpot("SpotB"),
        TintA: { kind: "tint", parentName: "SpotA", tint: 50 },
        TintB: { kind: "tint", parentName: "SpotB", tint: 50 },
        MixM: {
          kind: "mixed-ink",
          components: [
            { name: "SpotA", type: "spot", tint: 60 },
            { name: "Cyan", type: "process", tint: 20 },
          ],
        },
      },
    } as unknown as DocumentData;

    // B-01: invalid target names rejected consistently
    for (const bad of ["", "   ", " Bad ", "Bad\n", "\uD800", "default", "__proto__"]) {
      expect(() => renameColorInDocumentData(doc, "SpotA", bad)).toThrow();
      expect(() => replaceColorInDocumentData(doc, "SpotA", bad)).toThrow();
      expect(() => mergeColorsInDocumentData(doc, ["SpotA"], bad)).toThrow();
    }

    // B-02 & B-03: self-cycle and dependent mixed-ink target rejected
    expect(() => replaceColorInDocumentData(doc, "SpotA", "TintA")).toThrow();
    expect(() => replaceColorInDocumentData(doc, "SpotA", "MixM")).toThrow();

    // B-04: TintA(50% of SpotA) -> TintB(50% of SpotB) flattens to 25% of SpotB
    const flattened = replaceColorInDocumentData(doc, "SpotA", "TintB");
    expect(flattened.colors?.TintA).toEqual({ kind: "tint", parentName: "SpotB", tint: 25 });

    // B-05: replacing parent with [None] removes dependent TintA
    const toNone = replaceColorInDocumentData(doc, "SpotA", "[None]");
    expect(toNone.colors?.TintA).toBeUndefined();

    // B-06: merge order-independent base selection (SpotA chosen over TintA)
    const m1 = mergeColorsInDocumentData(doc, ["TintA", "SpotA"], "NewTarget");
    const m2 = mergeColorsInDocumentData(doc, ["SpotA", "TintA"], "NewTarget");
    expect((m1.colors?.NewTarget as { kind: string }).kind).toBe("base");
    expect(m1.colors?.NewTarget).toEqual(m2.colors?.NewTarget);

    // B-07 & B-08: NFC placedSpotInks protected from unused cleanup; inkManager-only counted as unused
    const nfcDoc = {
      pages: [
        {
          id: "p1",
          width: 210,
          height: 297,
          children: [
            {
              id: "f1",
              type: "frame",
              x: 0,
              y: 0,
              width: 50,
              height: 50,
              children: {
                type: "image",
                id: "img-nfc",
                dpi: 300,
                url: "x.pdf",
                placedSpotInks: [{ spotName: "가".normalize("NFD") }],
              },
            },
          ],
        },
      ],
      colors: {
        ExtKor: { ...baseSpot("가".normalize("NFC")), linkedExternal: true },
        InkOnly: baseSpot("InkOnly"),
      },
      inkManager: {
        inks: {
          InkOnly: { solidity: 0.5 },
        },
      },
    } as unknown as DocumentData;
    expect(countSwatchReferences(nfcDoc, "ExtKor")).toBeGreaterThanOrEqual(1);
    expect(findUnusedSwatches(nfcDoc)).toEqual(["InkOnly"]);
  });
});

describe("P50 matrix B: color-references input guards, transitive DAG cycles, clamping, and key-based merge", () => {
  const baseSpot = (spotName: string) => ({
    kind: "base" as const,
    colorType: "spot" as const,
    colorModel: "cmyk" as const,
    cmyk: { c: 0, m: 255, y: 0, k: 0 },
    spotName,
  });

  it("B-01: throws non-TypeError Error on non-string/non-array inputs and returns 0 in countSwatchReferences", () => {
    const doc = { pages: [], colors: { SpotA: baseSpot("SpotA") } } as unknown as DocumentData;
    const expectPlainError = (fn: () => unknown): void => {
      let caught: unknown;
      try {
        fn();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(TypeError);
    };
    for (const bad of [null, undefined, 123, ""]) {
      expectPlainError(() => renameColorInDocumentData(doc, bad as string, "SpotB"));
      expectPlainError(() => replaceColorInDocumentData(doc, bad as string, "SpotB"));
      expect(countSwatchReferences(doc, bad as string)).toBe(0);
    }
    expectPlainError(() => mergeColorsInDocumentData(doc, null as unknown as string[], "SpotB"));
    expectPlainError(() =>
      mergeColorsInDocumentData(doc, ["SpotA", 123 as unknown as string], "SpotB"),
    );
    expect(countSwatchReferences(doc, "__proto__")).toBe(0);
    expect(countSwatchReferences(doc, "constructor")).toBe(0);
  });

  it("B-09 (R-01) & multi-hop Case C fixpoint: rejects 2-hop transitive parent replacement/merge and cleans 2-hop Case C chains", () => {
    const doc = {
      pages: [],
      colors: {
        SpotA: baseSpot("SpotA"),
        TintA: { kind: "tint", parentName: "SpotA", tint: 60 },
        TintB: { kind: "tint", parentName: "TintA", tint: 50 },
      },
    } as unknown as DocumentData;
    expect(() => replaceColorInDocumentData(doc, "SpotA", "TintB")).toThrow(
      /dependent tint swatch/,
    );
    expect(() => mergeColorsInDocumentData(doc, ["SpotA"], "TintB")).toThrow(
      /dependent tint swatch/,
    );
    const merged2Hop = mergeColorsInDocumentData(doc, ["SpotA", "TintB"], "NewTarget");
    expect((merged2Hop.colors?.NewTarget as { kind: string }).kind).toBe("base");
    expect(merged2Hop.colors?.TintA).toEqual({ kind: "tint", parentName: "NewTarget", tint: 60 });
    expect(() =>
      mergeColorsInDocumentData(
        {
          pages: [],
          colors: {
            TintX: { kind: "tint", parentName: "TintY", tint: 50 },
            TintY: { kind: "tint", parentName: "TintX", tint: 50 },
          },
        } as unknown as DocumentData,
        ["TintX", "TintY"],
        "CyclicNew",
      ),
    ).toThrow(/no non-self-dependent entry/);

    const toPaper = replaceColorInDocumentData(doc, "SpotA", "[Paper]");
    expect(toPaper.colors?.TintA).toBeUndefined();
    expect(toPaper.colors?.TintB).toBeUndefined();
  });

  it("B-05 extended & B-10 (R-03/R-04): flattens clamped/NaN tint, cleans MixM target errors, and preserves 3-key merge slot", () => {
    const doc = {
      pages: [],
      colors: {
        SpotA: baseSpot("SpotA"),
        SpotB: baseSpot("SpotB"),
        TintOver: { kind: "tint", parentName: "SpotA", tint: 150 },
        TintNaN: { kind: "tint", parentName: "SpotA", tint: Number.NaN },
        TintB: { kind: "tint", parentName: "SpotB", tint: 50 },
        MixM: { kind: "mixed-ink", components: [{ name: "SpotA", type: "spot", tint: 50 }] },
      },
    } as unknown as DocumentData;
    expect(() => mergeColorsInDocumentData(doc, ["SpotA"], "MixM")).toThrow(
      /dependent mixed-ink swatch/,
    );
    const flattened = replaceColorInDocumentData(doc, "SpotA", "TintB");
    expect((flattened.colors?.TintOver as { tint: number }).tint).toBe(50);
    expect((flattened.colors?.TintNaN as { tint: number }).tint).toBe(0);

    const shared = baseSpot("Shared");
    const sharedDoc = {
      pages: [],
      colors: {
        First: shared,
        Middle: baseSpot("Mid"),
        Second: shared,
      },
    } as unknown as DocumentData;
    const merged = mergeColorsInDocumentData(sharedDoc, ["First", "Second"], "Merged");
    expect(Object.keys(merged.colors ?? {})).toEqual(["Merged", "Middle"]);
  });

  it("P63-M-E (T2-02, T2-05): remapDocumentColorNamesInPlace preserves valid NFD override over self-alias NFC and returns boolean", () => {
    const nfc = "Caf\u00e9";
    const nfd = nfc.normalize("NFD");
    const doc = {
      pages: [],
      colors: { [nfc]: baseSpot(nfc), [nfd]: baseSpot(nfd) },
      inkManager: {
        inks: {
          [nfc]: { aliasTo: nfd },
          [nfd]: { convertToProcess: true },
        },
      },
    } as unknown as DocumentData;
    const changed = remapDocumentColorNamesInPlace(doc, (name) => (name === nfd ? nfc : name));
    expect(changed).toBe(true);
    expect(doc.inkManager?.inks?.[nfc]).toEqual({ convertToProcess: true });
    expect(remapDocumentColorNamesInPlace(doc, (name) => name)).toBe(false);
  });

  it("P63.1-M-A: visitDocumentColorSlots scope='body' visits only 7 body slots while 'all' visits all 14", () => {
    const doc = {
      textStyle: { color: "B_TextStyle" },
      paragraphStyle: { listStyle: { type: "bullet", markerStyle: { color: "B_ParagraphStyle" } } },
      pages: [
        makePage("p1", [
          {
            id: "f1",
            type: "frame",
            position: "absolute",
            left: 0,
            top: 0,
            width: 50,
            height: 50,
            backgroundColor: "B_Pages",
            children: [],
          } as unknown as FrameData,
        ]),
      ],
      stories: [{ id: "st1", paragraphs: [{ textStyle: { color: "B_Stories" }, runs: [] }] }],
      footnotes: [{ id: "fn1", paragraphs: [{ textStyle: { color: "B_Footnotes" }, runs: [] }] }],
      endnotes: [{ id: "en1", paragraphs: [{ textStyle: { color: "B_Endnotes" }, runs: [] }] }],
      tableStories: [
        {
          id: "ts1",
          table: {
            id: "t1",
            type: "table",
            colWidths: [20],
            rowHeights: [10],
            children: [{ type: "tr", children: [{ type: "td", backgroundColor: "B_TableStories", children: [] }] }],
          },
        },
      ],
      masters: [{ id: "m1", prefix: "A", name: "M", textStyle: { color: "C_Masters" }, pages: [] }],
      styles: [{ id: "s1", name: "S", type: "paragraph", textStyle: { color: "C_Styles" } }],
      footnoteOptions: { rule: { color: "C_FootnoteOptions" } },
      endnoteOptions: { rule: { color: "C_EndnoteOptions" } },
      mixedInkGroups: [{ id: "g1", name: "G", inks: [{ name: "C_MixedInkGroups", type: "spot" }] }],
      inkManager: { inks: { C_InkManager: { convertToProcess: true } } },
      colors: { T1: { kind: "tint", parentName: "C_Colors", tint: 50 } },
    } as unknown as DocumentData;

    const bodySeen = new Set<string>();
    visitDocumentColorSlots(
      doc,
      (name) => {
        bodySeen.add(name);
        return name;
      },
      undefined,
      true,
      false,
      "body",
    );
    const bodyExpected = [
      "B_TextStyle",
      "B_ParagraphStyle",
      "B_Pages",
      "B_Stories",
      "B_Footnotes",
      "B_Endnotes",
      "B_TableStories",
    ];
    const catExpected = [
      "C_Masters",
      "C_Styles",
      "C_FootnoteOptions",
      "C_EndnoteOptions",
      "C_MixedInkGroups",
      "C_InkManager",
      "C_Colors",
    ];
    for (const k of bodyExpected) expect(bodySeen.has(k), `missing body key ${k}`).toBe(true);
    for (const k of catExpected) expect(bodySeen.has(k), `unexpected cat key ${k}`).toBe(false);

    const allSeen = new Set<string>();
    visitDocumentColorSlots(
      doc,
      (name) => {
        allSeen.add(name);
        return name;
      },
      undefined,
      true,
      true,
      "all",
    );
    for (const k of [...bodyExpected, ...catExpected]) {
      expect(allSeen.has(k), `missing all key ${k}`).toBe(true);
    }

    // Legacy doc.children branch (no doc.pages)
    const legacyDoc = {
      children: [
        {
          id: "f-legacy",
          type: "frame",
          position: "absolute",
          left: 0,
          top: 0,
          width: 50,
          height: 50,
          backgroundColor: "B_LegacyChildren",
          children: [],
        } as unknown as FrameData,
      ],
    } as unknown as DocumentData;
    const legacySeen = new Set<string>();
    visitDocumentColorSlots(
      legacyDoc,
      (name) => {
        legacySeen.add(name);
        return name;
      },
      undefined,
      true,
      false,
      "body",
    );
    expect(legacySeen.has("B_LegacyChildren")).toBe(true);
  });
});
