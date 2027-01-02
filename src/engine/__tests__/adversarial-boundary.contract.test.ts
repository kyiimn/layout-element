import { describe, expect, it } from "vitest";
import { normalizeBookData } from "../book-normalize";
import { normalizeDocumentData } from "../document-normalize";
import { ColorResolver } from "../color-resolver";
import {
  countSwatchReferences,
  mergeColorsInDocumentData,
  renameColorInDocumentData,
  replaceColorInDocumentData,
} from "../color-references";
import { detectBookSyncDrift, synchronizeBookDocument } from "../book-sync";
import { resolveSurfacePaint } from "../spot-color/surface-paint-engine";
import {
  resolveInkAliasTarget,
  sanitizeInkManagerConfig,
} from "../spot-color/ink-manager-engine";
import { cloneFrameTreeDeep, walkFrameTree } from "../frame-tree";
import { safeCloneArray } from "../spot-color/safe-record";
import type { BookData, DocumentData } from "@/types";

const makeThrowingGetterObject = (keys: ReadonlyArray<string>): Record<string, unknown> => {
  const obj: Record<string, unknown> = {};
  for (const key of keys) {
    Object.defineProperty(obj, key, {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error(`getter boom: ${key}`);
      },
    });
  }
  return obj;
};

const makeRevokedProxy = (): Record<string, unknown> => {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
};

const deepFreeze = <T>(obj: T): T => {
  if (obj === null || typeof obj !== "object") return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    const val = (obj as Record<string, unknown>)[key];
    if (val && typeof val === "object" && !Object.isFrozen(val)) {
      deepFreeze(val);
    }
  }
  return obj;
};

const makeSparseArray = (length: number, entries: ReadonlyArray<[number, unknown]>): unknown[] => {
  const arr = new Array<unknown>(length);
  for (const [idx, val] of entries) {
    arr[idx] = val;
  }
  return arr;
};

const makeProtoPollutedMap = (): Record<string, unknown> =>
  JSON.parse('{"__proto__":{"polluted":true},"constructor":{},"prototype":{},"SpotA":{"kind":"base","colorType":"spot","colorModel":"cmyk","cmyk":{"c":0,"m":255,"y":255,"k":0}}}');

const makeNonFiniteNumbers = (): number[] => [
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  -0,
  Number.MAX_VALUE,
];

const assertNoPrototypePollution = (): void => {
  expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  expect((Object.prototype as { polluted?: unknown }).polluted).toBeUndefined();
};

const makeToxicDocVariants = (): Array<[string, unknown]> => {
  const nestedThrowingFrame = makeThrowingGetterObject([
    "backgroundColor",
    "borderColor",
    "lineStyle",
    "children",
  ]);
  return [
    ["throwingGetter", makeThrowingGetterObject(["colors", "pages", "inkManager", "mixedInkGroups"])],
    ["nestedThrowingGetter", {
      id: "doc-nested",
      width: 210,
      height: 297,
      colors: {
        SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 } },
      },
      pages: [{ id: "p1", width: 210, height: 297, children: [nestedThrowingFrame] }],
    }],
    ["revokedProxy", makeRevokedProxy()],
    ["deepFreeze", deepFreeze({
      id: "doc-frozen",
      width: 210,
      height: 297,
      colors: {
        SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 } },
        SpotB: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 255, m: 0, y: 0, k: 0 } },
      },
      pages: [{ id: "p1", width: 210, height: 297, children: [] }],
    })],
    ["sparseArray", {
      id: "doc-sparse",
      width: 210,
      height: 297,
      pages: makeSparseArray(5, [[1, { id: "p1", width: 210, height: 297, children: makeSparseArray(3, [[2, undefined]]) }]]),
    }],
    ["protoPolluted", { id: "doc-proto", width: 210, height: 297, colors: makeProtoPollutedMap() }],
    ["nonFinite", {
      id: "doc-nf",
      width: Number.NaN,
      height: Number.POSITIVE_INFINITY,
      bleedTop: Number.NEGATIVE_INFINITY,
      pages: [],
    }],
  ];
};

describe("adversarial-boundary contract harness (WU-16 / PU-08)", () => {
  it.each(makeToxicDocVariants())("normalizeDocumentData survives %s", (_label, input) => {
    expect(() => normalizeDocumentData(input as DocumentData)).not.toThrow();
    assertNoPrototypePollution();
  });

  it.each(makeToxicDocVariants())("normalizeBookData survives %s", (_label, input) => {
    expect(() => normalizeBookData(input as BookData)).not.toThrow();
    assertNoPrototypePollution();
  });

  it.each(makeToxicDocVariants())("ColorResolver survives %s", (_label, input) => {
    const resolver = new ColorResolver();
    expect(() => resolver.init(input as never)).not.toThrow();
    for (const tint of makeNonFiniteNumbers()) {
      expect(() => resolver.getCSSColor("SpotA", tint)).not.toThrow();
      expect(() => resolver.getPrintColorSpec("SpotA", { tint })).not.toThrow();
    }
    assertNoPrototypePollution();
  });

  it.each(makeToxicDocVariants())("color-references entrypoints survive %s", (_label, input) => {
    const doc = input as DocumentData;
    expect(() => countSwatchReferences(doc, "SpotA")).not.toThrow();
    expect(() => renameColorInDocumentData(doc, "SpotA", "SpotRenamed")).not.toThrow();
    expect(() => replaceColorInDocumentData(doc, "SpotA", "SpotB")).not.toThrow();
    expect(() => mergeColorsInDocumentData(doc, ["SpotA", "SpotB"], "SpotMerged")).not.toThrow();
    assertNoPrototypePollution();
  });

  it.each(makeToxicDocVariants())("book-sync, ink-manager-engine, and frame-tree survive %s", (_label, input) => {
    const cleanDoc: DocumentData = {
      id: "clean",
      width: 210,
      height: 297,
      paragraphStyle: {},
      textStyle: {},
      columns: 1,
      gap: 0,
      colors: {
        SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 } },
      },
      pages: [],
    };
    expect(() => synchronizeBookDocument(input as DocumentData, cleanDoc)).not.toThrow();
    expect(() =>
      detectBookSyncDrift(
        {
          id: "b",
          name: "b",
          documents: [
            { id: "src", title: "s", sourceRef: "s" },
            { id: "tgt", title: "t", sourceRef: "t" },
          ],
        },
        new Map([
          ["src", input as DocumentData],
          ["tgt", cleanDoc],
        ]),
      ),
    ).not.toThrow();
    expect(() => sanitizeInkManagerConfig(input)).not.toThrow();
    expect(() => resolveInkAliasTarget(input, "SpotA")).not.toThrow();
    expect(() => walkFrameTree(input as object[], () => {})).not.toThrow();
    expect(() => cloneFrameTreeDeep(input as object[])).not.toThrow();
    assertNoPrototypePollution();
  });

  it("resolveSurfacePaint survives non-finite inputs", () => {
    for (const num of makeNonFiniteNumbers()) {
      expect(() =>
        resolveSurfacePaint(
          { kind: "shape-stroke", colorName: "SpotA", tint: num, opacity: num, strokeWidthMm: num, ppm: num, overprint: true },
          { getCssColor: () => "#FF0000", getPrintColorSpec: () => ({ kind: "spot" }) as never },
        ),
      ).not.toThrow();
    }
  });

  it("safeCloneArray handles throwing ownKeys Proxy, huge sparse arrays, and preserveSparseIndices (PU-02)", () => {
    const throwingKeysProxy = new Proxy([], {
      ownKeys() {
        throw new Error("ownKeys boom");
      },
    });
    expect(safeCloneArray(throwingKeysProxy, (el) => ({ ok: true, value: el }), undefined, "abort")).toBeUndefined();
    expect(safeCloneArray(throwingKeysProxy, (el) => ({ ok: true, value: el }), undefined, "skip")).toEqual([]);

    const hugeSparse = new Array<unknown>(1e8);
    hugeSparse[100_000] = "ok";
    const compacted = safeCloneArray(hugeSparse, (el) => ({ ok: true, value: el }), undefined, "skip", false);
    expect(compacted).toEqual(["ok"]);

    const normalSparse = new Array<unknown>(10);
    normalSparse[3] = "three";
    const preserved = safeCloneArray(normalSparse, (el) => ({ ok: true, value: el }), undefined, "skip", true);
    expect(preserved).toHaveLength(10);
    expect(0 in preserved!).toBe(false);
    expect(preserved![3]).toBe("three");
  });
});
