import { describe, expect, it } from "vitest";
import type { DocumentData, FrameData, PageData } from "@/types";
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
