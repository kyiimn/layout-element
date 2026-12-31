import { describe, expect, it } from "vitest";
import type { DocumentData, FrameData, InkManagerConfig, PageData } from "@/types";
import { DEFAULT_FOOTNOTE_OPTIONS } from "@/types";
import { normalizeDocumentData } from "./document-normalize";

const makePage = (children: FrameData[] = []): PageData => ({
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  children,
});

const makeDoc = (overrides: Partial<DocumentData> = {}): DocumentData => ({
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  pages: [makePage()],
  ...overrides,
});

describe("normalizeDocumentData — Ink Manager & overprint hardening (WU-P8-07)", () => {
  it("normalizes self/cyclic/forbidden ink aliases and prunes empty overrides", () => {
    const normalized = normalizeDocumentData(
      makeDoc({
        inkManager: {
          inks: {
            Self: { aliasTo: "Self", solidity: 0.5 },
            CycleA: { aliasTo: "CycleB", printingOrder: 2 },
            CycleB: { aliasTo: "CycleA" },
            BadBlack: { aliasTo: "[Black]" },
            BadAll: { aliasTo: "All" },
            BadNone: { aliasTo: "None" },
            BadEmpty: { aliasTo: "" },
            BadWithSolidity: { aliasTo: "[Black]", solidity: 0.4 },
          },
        },
      }),
    );

    const inks = normalized.inkManager?.inks;
    expect(inks?.Self).toEqual({ solidity: 0.5 });
    expect(inks?.BadBlack).toBeUndefined();
    expect(inks?.BadAll).toBeUndefined();
    expect(inks?.BadNone).toBeUndefined();
    expect(inks?.BadEmpty).toBeUndefined();
    expect(inks?.BadWithSolidity).toEqual({ solidity: 0.4 });
    expect(inks?.CycleB).toBeUndefined();
    expect(inks?.CycleA).toEqual({ aliasTo: "CycleB", printingOrder: 2 });

    for (const start of Object.keys(inks ?? {})) {
      const visited = new Set<string>([start]);
      let current: string | undefined = start;
      while (current !== undefined) {
        const next: string | undefined = inks?.[current]?.aliasTo;
        if (typeof next !== "string" || next === "") break;
        expect(visited.has(next)).toBe(false);
        visited.add(next);
        current = next;
      }
    }
  });

  it("drops an inkManager whose aliases are all invalid", () => {
    const normalized = normalizeDocumentData(
      makeDoc({
        inkManager: {
          inks: {
            BadBlack: { aliasTo: "[Black]" },
            BadAll: { aliasTo: "All" },
            BadNone: { aliasTo: "None" },
          },
        },
      }),
    );
    expect(normalized.inkManager).toBeUndefined();
  });

  it("strips non-boolean overprint values from styles, column rules, borders, line styles, and note rules", () => {
    const textFrame = {
      type: "text-frame",
      id: "tf-1",
      columnRule: {
        width: 0.5,
        color: "SpotA",
        overprint: "bad" as unknown as boolean,
      },
    };
    const table = {
      type: "table",
      id: "table-1",
      colWidths: [10],
      borders: {
        h: [[{ width: 0.1, color: "SpotA", style: "solid", overprint: "bad" as unknown as boolean }]],
        v: [[{ width: 0.1, color: "SpotA", style: "solid", overprint: false }]],
      },
      children: [],
    };
    const frame = {
      type: "frame",
      id: "frame-1",
      left: 0,
      top: 0,
      width: 10,
      height: 10,
      backgroundOverprint: 1 as unknown as boolean,
      lineStyle: {
        strokeColor: "SpotA",
        strokeOverprint: "bad" as unknown as boolean,
      },
      children: [
        { type: "frame", id: "tf-host", left: 0, top: 0, width: 1, height: 1, children: textFrame },
        { type: "frame", id: "table-host", left: 0, top: 0, width: 1, height: 1, children: table },
      ],
    } as unknown as FrameData;

    const normalized = normalizeDocumentData(
      makeDoc({
        textStyle: {
          color: "SpotA",
          colorOverprint: "bad" as unknown as boolean,
          outlineColorOverprint: false,
        },
        pages: [
          {
            ...makePage([frame]),
            textStyle: {
              colorOverprint: 1 as unknown as boolean,
              colorTint: 50,
            },
          },
        ],
        footnoteOptions: {
          ...DEFAULT_FOOTNOTE_OPTIONS,
          ruleAbove: {
            ...DEFAULT_FOOTNOTE_OPTIONS.ruleAbove,
            color: "SpotA",
            overprint: "bad" as unknown as boolean,
          },
          continuationRuleAbove: {
            ...DEFAULT_FOOTNOTE_OPTIONS.continuationRuleAbove,
            color: "SpotA",
            overprint: false,
          },
        },
      }),
    );

    expect(normalized.textStyle?.colorOverprint).toBeUndefined();
    expect(normalized.textStyle?.outlineColorOverprint).toBe(false);
    expect(normalized.pages[0]?.textStyle?.colorOverprint).toBeUndefined();
    expect(normalized.pages[0]?.textStyle?.colorTint).toBe(50);

    const pageFrame = normalized.pages[0]?.children?.[0];
    expect(pageFrame?.backgroundOverprint).toBeUndefined();
    expect(pageFrame?.lineStyle?.strokeOverprint).toBeUndefined();
    expect(pageFrame?.lineStyle?.strokeColor).toBe("SpotA");

    const children = pageFrame?.children;
    if (!Array.isArray(children)) throw new Error("expected frame children array");
    const tf = children[0]?.children;
    if (!tf || Array.isArray(tf) || tf.type !== "text-frame") throw new Error("expected text-frame");
    expect(tf.columnRule?.overprint).toBeUndefined();
    expect(tf.columnRule?.color).toBe("SpotA");

    const tbl = children[1]?.children;
    if (!tbl || Array.isArray(tbl) || tbl.type !== "table") throw new Error("expected table");
    expect(tbl.borders?.h?.[0]?.[0]?.overprint).toBeUndefined();
    expect(tbl.borders?.v?.[0]?.[0]?.overprint).toBe(false);

    expect(normalized.footnoteOptions?.ruleAbove.overprint).toBeUndefined();
    expect(normalized.footnoteOptions?.continuationRuleAbove.overprint).toBe(false);
  });
});

describe("normalizeDocumentData — forbidden color-map keys (WU-13.1-08)", () => {
  it("drops __proto__/constructor/prototype swatch keys and preserves valid colors", () => {
    const colors = JSON.parse(
      '{"__proto__":{"c":0,"m":0,"y":0,"k":100},"constructor":{"c":0,"m":0,"y":0,"k":100},"prototype":{"c":0,"m":0,"y":0,"k":100},"SpotA":{"kind":"base","colorType":"spot","colorModel":"cmyk","cmyk":{"c":0,"m":255,"y":0,"k":0}}}',
    ) as NonNullable<DocumentData["colors"]>;
    const normalized = normalizeDocumentData(makeDoc({ colors }));
    const result = normalized.colors ?? {};
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(result, "__proto__")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(result, "constructor")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(result, "prototype")).toBe(false);
    expect(result.SpotA).toBeDefined();
  });
});

describe("normalizeDocumentData — non-finite tint SSOT (WU-11-05)", () => {
  const makeDocWith = (extra: Partial<DocumentData> = {}): DocumentData => ({
    width: 210,
    height: 297,
    columns: 1,
    gap: 0,
    paragraphStyle: {},
    textStyle: {},
    pages: [{
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: { colorTint: Number.NaN, outlineColorTint: Number.POSITIVE_INFINITY },
      children: [{
        type: "frame",
        id: "f-tint",
        left: 0,
        top: 0,
        width: 10,
        height: 10,
        backgroundTint: Number.NaN,
        borderTint: Number.POSITIVE_INFINITY,
        lineStyle: { strokeTint: Number.NaN },
        children: [],
      }],
    }],
    ...extra,
  });

  it("turns explicit non-finite tint fields into 0 instead of omitting them", () => {
    const normalized = normalizeDocumentData(makeDocWith());
    const page = normalized.pages[0]!;
    expect(page.textStyle?.colorTint).toBe(0);
    expect(page.textStyle?.outlineColorTint).toBe(0);
    const frame = page.children![0]!;
    expect(frame.backgroundTint).toBe(0);
    expect(frame.borderTint).toBe(0);
    expect(frame.lineStyle?.strokeTint).toBe(0);
  });

  it("turns non-finite image/columnRule/table/note tint values into 0", () => {
    const normalized = normalizeDocumentData({
      ...makeDocWith(),
      pages: [{
        width: 210, height: 297, columns: 1, gap: 0, paragraphStyle: {}, textStyle: {},
        children: [
          {
            type: "frame", id: "tf", left: 0, top: 0, width: 10, height: 10,
            children: {
              type: "text-frame", id: "tf1", column: [4, 4], gap: [1],
              columnRule: { width: 0.5, color: "SpotA", tint: Number.NaN },
            },
          },
          {
            type: "frame", id: "imgf", left: 0, top: 0, width: 10, height: 10,
            children: { type: "image", id: "img", dpi: 300, url: "a.png", colorizeTint: Number.NaN },
          },
        ],
      }],
      footnoteOptions: {
        ...DEFAULT_FOOTNOTE_OPTIONS,
        ruleAbove: { ...DEFAULT_FOOTNOTE_OPTIONS.ruleAbove, color: "SpotA", tint: Number.POSITIVE_INFINITY },
      },
    });
    const children = normalized.pages[0]!.children!;
    const tf = children[0]!.children;
    if (!tf || Array.isArray(tf) || tf.type !== "text-frame") throw new Error("expected text-frame");
    expect(tf.columnRule?.tint).toBe(0);
    const img = children[1]!.children;
    if (!img || Array.isArray(img) || img.type !== "image") throw new Error("expected image");
    expect(img.colorizeTint).toBe(0);
    expect(normalized.footnoteOptions?.ruleAbove.tint).toBe(0);
  });
});

describe("normalizeDocumentData — inherited >=100 tint override (WU-11.1-02)", () => {
  it("preserves explicit colorTint 150 as clamped 100 in page/paragraph/inline layers", () => {
    const normalized = normalizeDocumentData({
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      pages: [{
        width: 210,
        height: 297,
        columns: 1,
        gap: 0,
        paragraphStyle: {},
        textStyle: { color: "SpotA", colorTint: 150 },
        children: [{
          type: "frame",
          id: "f1",
          left: 0,
          top: 0,
          width: 20,
          height: 20,
          children: {
            type: "text-frame",
            id: "tf1",
            textStyle: { color: "SpotA", colorTint: 150 },
            paragraphs: [{ textStyle: { color: "SpotA", colorTint: 150 } }],
            content: [{ content: "A", textInlineStyle: { color: "SpotA", colorTint: 150 } }],
          },
        }],
      }],
    });
    expect(normalized.pages[0]!.textStyle?.colorTint).toBe(100);
    const tf = normalized.pages[0]!.children![0]!.children;
    if (!tf || Array.isArray(tf) || tf.type !== "text-frame") throw new Error("expected text-frame");
    expect(tf.textStyle?.colorTint).toBe(100);
    expect(tf.paragraphs?.[0]?.textStyle?.colorTint).toBe(100);
    const inline = tf.content;
    if (!Array.isArray(inline)) throw new Error("expected inline content");
    const first = inline[0];
    if (typeof first === "string" || first === undefined) throw new Error("expected inline object");
    expect(first.textInlineStyle?.colorTint).toBe(100);
  });
});

describe("normalizeDocumentData — blank ink keys (WU-14-23)", () => {
  it("drops empty and whitespace-only color and ink-manager keys", () => {
    const raw = {
      id: "doc-blank-ink",
      name: "doc",
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      colors: {
        "": { c: 0, m: 0, y: 0, k: 0 },
        "   ": { c: 0, m: 0, y: 0, k: 0 },
        Valid: { c: 0, m: 0, y: 0, k: 255 },
      },
      inkManager: {
        inks: {
          "": { solidity: 0.5 },
          " \t ": { solidity: 0.6 },
          Valid: { solidity: 0.7 },
        },
      },
      pages: [],
    } as unknown as import("@/types").DocumentData;
    const normalized = normalizeDocumentData(raw);
    expect(normalized.colors && Object.keys(normalized.colors)).toEqual(["Valid"]);
    expect(normalized.inkManager?.inks && Object.keys(normalized.inkManager.inks)).toEqual(["Valid"]);
  });
});

describe("normalizeDocumentData — strict Ink Manager field normalization (WU-12-15)", () => {
  it("drops invalid types/enums and clamps finite solidity", () => {
    const normalized = normalizeDocumentData(
      makeDoc({
        inkManager: {
          allSpotsToProcess: "yes" as unknown as boolean,
          useStandardLabValues: 1 as unknown as boolean,
          overprintBlack100: true,
          defaultOverprintMode: 2 as unknown as 0 | 1,
          inks: {
            BadOrder: { printingOrder: -3 },
            FractionalOrder: { printingOrder: 1.5 },
            InfiniteOrder: { printingOrder: Number.POSITIVE_INFINITY },
            Good: {
              convertToProcess: "true" as unknown as boolean,
              printingOrder: 3,
              inkType: "invalid" as unknown as "opaque",
              solidity: Number.NaN,
            },
            ClampHigh: { solidity: 5 },
            ClampLow: { solidity: -2 },
            ValidInk: { inkType: "opaque", solidity: 0.7, convertToProcess: false },
          },
        },
      }),
    );
    expect(normalized.inkManager).toEqual({
      overprintBlack100: true,
      inks: {
        Good: { printingOrder: 3 },
        ClampHigh: { solidity: 1 },
        ClampLow: { solidity: 0 },
        ValidInk: { inkType: "opaque", solidity: 0.7, convertToProcess: false },
      },
    });
  });

  it("drops invalid defaultOverprintMode and top-level boolean types", () => {
    const normalized = normalizeDocumentData(
      makeDoc({
        inkManager: {
          allSpotsToProcess: false,
          useStandardLabValues: "bad" as unknown as boolean,
          defaultOverprintMode: "invalid" as unknown as 0 | 1,
        },
      }),
    );
    expect(normalized.inkManager).toEqual({ allSpotsToProcess: false });
  });

  it("blocks prototype-polluting ink keys and alias targets (WU-12.1-06)", () => {
    const inks = JSON.parse(
      '{"__proto__":{"solidity":0.5},"constructor":{"solidity":0.5},"prototype":{"solidity":0.5},"Pantone 485C":{"solidity":0.8},"BadAlias":{"aliasTo":"__proto__","solidity":0.3},"BadCtorAlias":{"aliasTo":"constructor"}}',
    ) as NonNullable<InkManagerConfig["inks"]>;
    const normalized = normalizeDocumentData(makeDoc({ inkManager: { inks } }));
    const normalizedInks = normalized.inkManager?.inks;
    expect(Object.getPrototypeOf(normalizedInks)).toBe(Object.prototype);
    expect(normalizedInks).toEqual({
      "Pantone 485C": { solidity: 0.8 },
      BadAlias: { solidity: 0.3 },
    });
  });

  it("P63-M-D (T2-01/06): normalizeDocumentData strips self-alias before validity check so NFD override survives", () => {
    const nfc = "Caf\u00e9";
    const nfd = nfc.normalize("NFD");
    const baseColors = {
      [nfc]: {
        kind: "base" as const,
        colorType: "spot" as const,
        colorModel: "cmyk" as const,
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: nfc,
      },
      [nfd]: {
        kind: "base" as const,
        colorType: "spot" as const,
        colorModel: "cmyk" as const,
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: nfd,
      },
    };
    const resEmpty = normalizeDocumentData(
      makeDoc({
        colors: baseColors,
        inkManager: { inks: { [nfc]: {} as never, [nfd]: { convertToProcess: true } } },
      }),
    );
    expect(resEmpty.inkManager?.inks?.[nfc]).toEqual({ convertToProcess: true });

    const resSelfAlias = normalizeDocumentData(
      makeDoc({
        colors: baseColors,
        inkManager: { inks: { [nfc]: { aliasTo: nfd }, [nfd]: { convertToProcess: true } } },
      }),
    );
    expect(resSelfAlias.inkManager?.inks?.[nfc]).toEqual({ convertToProcess: true });
  });

  it("P67-M-E (C-13): normalizeDocumentData never throws on null master slots, malformed indexTopics, or uncloneable values with dedupedSpotRemap", () => {
    const nfc = "Caf\u00e9";
    const nfd = nfc.normalize("NFD");
    const raw: Record<string, unknown> = {
      id: "p67-m-e",
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      colors: {
        [nfc]: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: nfc },
        [nfd]: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 }, spotName: nfd },
      },
      masters: [{ id: "m1", prefix: "A", name: "Master A", pages: [null] }],
      indexTopics: [{ levels: null, sortBy: null }, null],
      pages: [],
      uncloneableFn: () => 42,
    };
    Object.defineProperty(raw, "throwingGetter", {
      enumerable: true,
      get() {
        throw new Error("getter boom");
      },
    });
    expect(() => normalizeDocumentData(raw as unknown as import("@/types").DocumentData)).not.toThrow();
    const norm = normalizeDocumentData(raw as unknown as import("@/types").DocumentData);
    expect(norm.masters).toBeUndefined();
    expect(norm.indexTopics).toEqual([{ levels: [""] }]);
  });

  it("normalizeDocumentData never throws when core document fields (colors/styles/textStyle/paragraphStyle/lists/mixedInkGroups/inkManager) are throwing getters", () => {
    const raw: Record<string, unknown> = { id: "p67-throwing-core", pages: [] };
    for (const field of [
      "paddingBottom",
      "paddingLeft",
      "paragraphStyle",
      "textStyle",
      "styles",
      "colors",
      "mixedInkGroups",
      "inkManager",
      "lists",
    ]) {
      Object.defineProperty(raw, field, {
        enumerable: true,
        get() {
          throw new Error(`boom:${field}`);
        },
      });
    }
    expect(() => normalizeDocumentData(raw as unknown as import("@/types").DocumentData)).not.toThrow();
  });

  it("P69-M-F (WU-P69-06/08): handles throwing getters on nested fields and resolves NFC/UTF-16 collisions order-independently", () => {
    const throwingDoc: Record<string, unknown> = { id: "p69-throw" };
    Object.defineProperty(throwingDoc, "pages", {
      enumerable: true,
      get() {
        throw new Error("boom:pages");
      },
    });
    expect(() => normalizeDocumentData(throwingDoc as unknown as import("@/types").DocumentData)).not.toThrow();

    const topic: Record<string, unknown> = {};
    Object.defineProperty(topic, "levels", { enumerable: true, get() { throw new Error("boom:levels"); } });
    Object.defineProperty(topic, "sortBy", { enumerable: true, get() { throw new Error("boom:sortBy"); } });
    const ts: Record<string, unknown> = { id: "ts1" };
    Object.defineProperty(ts, "frameIds", { enumerable: true, get() { throw new Error("boom:frameIds"); } });
    expect(() =>
      normalizeDocumentData({
        id: "p69-nested-throw",
        pages: [],
        indexTopics: [topic],
        tableStories: [ts],
      } as unknown as import("@/types").DocumentData),
    ).not.toThrow();

    const spotA = {
      kind: "base" as const,
      colorType: "spot" as const,
      colorModel: "cmyk" as const,
      cmyk: { c: 0, m: 255, y: 0, k: 0 },
    };
    const d1 = normalizeDocumentData({
      id: "p69-order-1",
      pages: [],
      colors: { spot: { ...spotA, spotName: "spot" }, SPOT: { ...spotA, spotName: "SPOT" } },
    } as unknown as import("@/types").DocumentData);
    const d2 = normalizeDocumentData({
      id: "p69-order-2",
      pages: [],
      colors: { SPOT: { ...spotA, spotName: "SPOT" }, spot: { ...spotA, spotName: "spot" } },
    } as unknown as import("@/types").DocumentData);
    expect(Object.keys(d1.colors ?? {})).toEqual(["SPOT"]);
    expect(Object.keys(d2.colors ?? {})).toEqual(["SPOT"]);
  });
});
