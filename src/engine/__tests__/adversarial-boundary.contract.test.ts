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
import type { BookData, DocumentData } from "@/types";

// 6종 공용 독성 입력 생성기 (RF-02..RF-05)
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

describe("adversarial-boundary contract harness (WU-16)", () => {
  it("guards normalizeDocumentData against all 6 toxic input classes", () => {
    const throwing = makeThrowingGetterObject(["colors", "pages", "inkManager", "mixedInkGroups"]);
    expect(() => normalizeDocumentData(throwing as unknown as DocumentData)).not.toThrow();

    const revoked = makeRevokedProxy();
    expect(() => normalizeDocumentData(revoked as unknown as DocumentData)).not.toThrow();

    const frozen = deepFreeze({
      id: "doc-frozen",
      width: 210,
      height: 297,
      colors: {
        SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 } },
      },
      pages: [],
    });
    expect(() => normalizeDocumentData(frozen as unknown as DocumentData)).not.toThrow();

    const sparse = {
      id: "doc-sparse",
      width: 210,
      height: 297,
      pages: makeSparseArray(5, [[1, { id: "p1", width: 210, height: 297, children: makeSparseArray(3, [[2, undefined]]) }]]),
    };
    expect(() => normalizeDocumentData(sparse as unknown as DocumentData)).not.toThrow();

    const polluted = { id: "doc-proto", width: 210, height: 297, colors: makeProtoPollutedMap() };
    const normalizedPolluted = normalizeDocumentData(polluted as unknown as DocumentData);
    expect(normalizedPolluted.colors).not.toHaveProperty("constructor");
    expect(normalizedPolluted.colors).not.toHaveProperty("prototype");
    assertNoPrototypePollution();

    for (const num of makeNonFiniteNumbers()) {
      expect(() =>
        normalizeDocumentData({
          id: "doc-num",
          width: num,
          height: num,
          bleedTop: num,
          pages: [],
        } as unknown as DocumentData),
      ).not.toThrow();
    }
  });

  it("guards normalizeBookData against throwing getters, revoked proxy, frozen, sparse, proto, and non-finite inputs", () => {
    expect(() => normalizeBookData(makeThrowingGetterObject(["id", "documents"]) as unknown as BookData)).not.toThrow();
    expect(() => normalizeBookData(makeRevokedProxy() as unknown as BookData)).not.toThrow();
    const frozen = deepFreeze({
      id: "b1",
      name: "book",
      documents: [{ id: "d1", title: "ch1", sourceRef: "ch1.pubx" }],
    });
    expect(() => normalizeBookData(frozen as unknown as BookData)).not.toThrow();
    const sparse = { id: "b2", name: "book", documents: makeSparseArray(4, [[2, undefined]]) };
    expect(() => normalizeBookData(sparse as unknown as BookData)).not.toThrow();
    assertNoPrototypePollution();
  });

  it("guards ColorResolver against toxic swatch maps and non-finite tints", () => {
    const resolver = new ColorResolver();
    expect(() => resolver.init(makeThrowingGetterObject(["SpotA", "default"]) as never)).not.toThrow();
    expect(() => resolver.init(makeRevokedProxy() as never)).not.toThrow();
    resolver.init(makeProtoPollutedMap() as never);
    expect(resolver.has("SpotA")).toBe(true);
    for (const tint of makeNonFiniteNumbers()) {
      expect(() => resolver.getCSSColor("SpotA", tint)).not.toThrow();
      expect(() => resolver.getPrintColorSpec("SpotA", { tint })).not.toThrow();
    }
    assertNoPrototypePollution();
  });

  it("guards color-references entrypoints against toxic documents", () => {
    const doc = deepFreeze({
      id: "doc-ref",
      width: 210,
      height: 297,
      colors: {
        SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 } },
        SpotB: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 255, m: 0, y: 0, k: 0 } },
      },
      pages: [],
    }) as unknown as DocumentData;

    expect(() => countSwatchReferences(doc, "SpotA")).not.toThrow();
    expect(() => renameColorInDocumentData(doc, "SpotA", "SpotRenamed")).not.toThrow();
    expect(() => replaceColorInDocumentData(doc, "SpotA", "SpotB")).not.toThrow();
    expect(() => mergeColorsInDocumentData(doc, ["SpotA", "SpotB"], "SpotMerged")).not.toThrow();
    expect(() => countSwatchReferences(makeThrowingGetterObject(["colors", "pages"]) as unknown as DocumentData, "SpotA")).not.toThrow();
    assertNoPrototypePollution();
  });

  it("guards book-sync, surface-paint-engine, ink-manager-engine, and frame-tree against toxic inputs", () => {
    const source = deepFreeze({
      id: "src",
      width: 210,
      height: 297,
      colors: {
        SpotA: { kind: "base", colorType: "spot", colorModel: "cmyk", cmyk: { c: 0, m: 255, y: 0, k: 0 } },
      },
      pages: [],
    }) as unknown as DocumentData;
    const target = deepFreeze({ id: "tgt", width: 210, height: 297, pages: [] }) as unknown as DocumentData;
    expect(() => synchronizeBookDocument(source, target)).not.toThrow();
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
          ["src", source],
          ["tgt", target],
        ]),
      ),
    ).not.toThrow();

    for (const num of makeNonFiniteNumbers()) {
      expect(() =>
        resolveSurfacePaint(
          { kind: "shape-stroke", colorName: "SpotA", tint: num, opacity: num, strokeWidthMm: num, ppm: num, overprint: true },
          { getCssColor: () => "#FF0000", getPrintColorSpec: () => ({ kind: "spot" }) as never },
        ),
      ).not.toThrow();
    }

    expect(() => sanitizeInkManagerConfig(makeThrowingGetterObject(["inks", "overprintBlack100"]))).not.toThrow();
    expect(() => sanitizeInkManagerConfig(makeRevokedProxy())).not.toThrow();
    expect(() => sanitizeInkManagerConfig({ inks: makeProtoPollutedMap() })).not.toThrow();
    expect(() => resolveInkAliasTarget(makeThrowingGetterObject(["SpotA"]), "SpotA")).not.toThrow();
    expect(() => resolveInkAliasTarget(makeRevokedProxy(), "SpotA")).not.toThrow();

    expect(() => walkFrameTree(makeSparseArray(5, [[1, { id: "f1" }]]) as object[], () => {})).not.toThrow();
    expect(() => cloneFrameTreeDeep(makeRevokedProxy() as unknown as object[])).not.toThrow();
    assertNoPrototypePollution();
  });
});
