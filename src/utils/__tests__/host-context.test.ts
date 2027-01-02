// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PPM } from "@/constants/defaults";
import { ColorRegistry } from "@/resource/color-registry";
import { applyDomBackgroundPaint } from "@/utils/dom-paint-applier";
import {
  closestComposed,
  findHostDocument,
  queryAllAcrossLightAndShadow,
  queryFirstAcrossLightAndShadow,
  resolveHostColorRegistry,
  resolveHostPpm,
} from "@/utils/host-context";
import type { ColorRegistryEngine } from "@/engine/types";

const createMockColorRegistry = (label: string): ColorRegistryEngine => ({
  ready: true,
  revision: 1,
  init: () => {},
  get: () => ({ c: 0, m: 0, y: 0, k: 255 }),
  getCSSColor: () => label,
  getPrintColorSpec: () => ({
    kind: "process",
    cmyk: { c: 0, m: 0, y: 0, k: 255 },
    overprint: false,
    colorants: [],
  }) as unknown as ReturnType<ColorRegistryEngine["getPrintColorSpec"]>,
  isSpot: () => false,
  getSwatch: () => undefined,
  getOpacityHex: () => "FF",
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("host-context", () => {
  it("finds x-layout-document across light DOM and nested shadow roots", () => {
    const doc = document.createElement("x-layout-document");
    const outer = document.createElement("div");
    const outerShadow = outer.attachShadow({ mode: "open" });
    const inner = document.createElement("div");
    const innerShadow = inner.attachShadow({ mode: "open" });
    const leaf = document.createElement("span");

    innerShadow.appendChild(leaf);
    outerShadow.appendChild(inner);
    doc.appendChild(outer);
    document.body.appendChild(doc);

    expect(findHostDocument(outer)).toBe(doc);
    expect(findHostDocument(inner)).toBe(doc);
    expect(findHostDocument(leaf)).toBe(doc);
    expect(findHostDocument(innerShadow)).toBe(doc);
  });

  it("isolates custom resources.colorRegistry per x-layout-document without calling singleton", () => {
    const spy = vi.spyOn(ColorRegistry, "getInstance");

    const docA = document.createElement("x-layout-document") as unknown as HTMLElement & {
      resources: { colorRegistry: ColorRegistryEngine; ppm: number };
    };
    const crA = createMockColorRegistry("#111111");
    docA.resources = { colorRegistry: crA, ppm: 4 };
    const childA = document.createElement("x-layout-page");
    docA.appendChild(childA);

    const docB = document.createElement("x-layout-document") as unknown as HTMLElement & {
      resources: { colorRegistry: ColorRegistryEngine; ppm: number };
    };
    const crB = createMockColorRegistry("#222222");
    docB.resources = { colorRegistry: crB, ppm: 5 };
    const childB = document.createElement("x-layout-page");
    docB.appendChild(childB);

    document.body.append(docA, docB);

    expect(resolveHostColorRegistry(childA)).toBe(crA);
    expect(resolveHostColorRegistry(childB)).toBe(crB);
    expect(resolveHostPpm(childA)).toBe(4);
    expect(resolveHostPpm(childB)).toBe(5);
    expect(spy).not.toHaveBeenCalled();
  });

  it("falls back to singleton and default ppm for standalone nodes", () => {
    const orphan = document.createElement("div");
    document.body.appendChild(orphan);

    expect(findHostDocument(orphan)).toBeNull();
    expect(resolveHostPpm(orphan)).toBe(DEFAULT_PPM);
    expect(resolveHostPpm(orphan, 6)).toBe(6);
    expect(resolveHostColorRegistry(orphan)).toBeDefined();
  });

  it("applyDomBackgroundPaint uses stateless opacityToHex without calling ColorRegistry.getInstance", () => {
    const spy = vi.spyOn(ColorRegistry, "getInstance");
    const getOpacityHexSpy = vi.spyOn(ColorRegistry.prototype, "getOpacityHex");
    const div = document.createElement("div");
    const res = applyDomBackgroundPaint(div.style, div, {
      colorName: "SpotA",
      channelOpacity: 0.5,
      preResolvedCssColor: "#336699",
      geometryVisible: true,
    });
    expect(res.cssColor).toBe("#33669980");
    expect(getOpacityHexSpy).not.toHaveBeenCalled();
    expect(spy).not.toHaveBeenCalled();
  });

  it("applyDomBackgroundPaint sets overprintActive=false when geometryVisible is false (PU-06)", () => {
    const div = document.createElement("div");
    const res = applyDomBackgroundPaint(div.style, div, {
      colorName: "SpotA",
      overprint: true,
      channelOpacity: 1,
      preResolvedCssColor: "#336699",
      geometryVisible: false,
    });
    expect(res.overprintActive).toBe(false);
  });

  it("findHostDocument traverses shadow roots for table/text-frame/controller nodes (PU-05)", () => {
    const doc = document.createElement("x-layout-document");
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    const tableEl = document.createElement("x-layout-table");
    const tfEl = document.createElement("x-layout-text-frame");
    shadow.append(tableEl, tfEl);
    doc.appendChild(host);
    document.body.appendChild(doc);

    expect(findHostDocument(tableEl)).toBe(doc);
    expect(findHostDocument(tfEl)).toBe(doc);
  });

  it("queryFirstAcrossLightAndShadow returns first match from light or shadow DOM (NG-14)", () => {
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    const shadowMatch = document.createElement("x-layout-canvas");
    shadow.appendChild(shadowMatch);

    expect(queryFirstAcrossLightAndShadow(host, "x-layout-canvas")).toBe(shadowMatch);
    expect(queryAllAcrossLightAndShadow(host, "x-layout-canvas")).toEqual([shadowMatch]);

    const lightMatch = document.createElement("x-layout-canvas");
    host.appendChild(lightMatch);
    expect(queryFirstAcrossLightAndShadow(host, "x-layout-canvas")).toBe(lightMatch);
    expect(queryFirstAcrossLightAndShadow(host, "x-layout-missing")).toBeNull();
  });

  it("closestComposed traverses nested shadow roots and respects maxDepth (NW-10)", () => {
    const frame = document.createElement("x-layout-frame");
    const outer = document.createElement("div");
    const outerShadow = outer.attachShadow({ mode: "open" });
    const inner = document.createElement("div");
    const innerShadow = inner.attachShadow({ mode: "open" });
    const leaf = document.createElement("span");
    innerShadow.appendChild(leaf);
    outerShadow.appendChild(inner);
    frame.appendChild(outer);
    document.body.appendChild(frame);

    expect(closestComposed(leaf, "x-layout-frame")).toBe(frame);
    expect(closestComposed(leaf, "x-layout-frame", 2)).toBeNull();
    expect(closestComposed(leaf, "x-layout-missing")).toBeNull();
  });
});
