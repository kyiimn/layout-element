/**
 * Patch 72.1 DOM 런타임 계약 프로브 (`P72.1-M-H`).
 *
 * `src/engine/` 테스트 파일은 DOM-free AST 게이트가 스캔하므로 DOM 참조를 둘 수 없다.
 * 이 모듈은 컴포넌트 계층에 위치해 경량 HTMLElement 스텁과 mock host 로
 * `TextFrameElement`·`CanvasElement`·`FrameElement`·`TdElement`·`DocumentElement`의
 * 런타임 불변식을 검증한다.
 *
 * @file src/components/layout/p72-runtime-contract-probe.ts
 */

import assert from "node:assert/strict";
import { ColorRegistry } from "@/resource/color-registry";
import { ColorRegistryEngineImpl } from "@/engine/color-registry-engine";
import { FontLoaderEngineImpl } from "@/engine/font-loader-engine";
import type { CMYKColorSet, DocumentData } from "@/types";
import { MM_PER_INCH } from "@/constants";

/**
 * 경량 DOM 스텁을 설치하고 DOM 요소 런타임 계약을 검증한다.
 *
 * @returns 없음 — 실패 시 `AssertionError` 를 던진다
 * @throws {AssertionError} 계약 위반 시
 * @example
 * ```ts
 * await runP72DomRuntimeContracts();
 * ```
 */
export const runP72DomRuntimeContracts = async (): Promise<void> => {
  const registry = ColorRegistry.getInstance();
  await registry.init({
    SpotA: {
      kind: "base",
      colorType: "spot",
      colorModel: "cmyk",
      spotName: "SpotA",
      cmyk: { c: 0, m: 255, y: 0, k: 0 },
    },
  });

  const g = globalThis as Record<string, unknown>;
  class HTMLElementStub {
    isConnected = false;
    shadowRoot: unknown = null;
    addEventListener(): void {}
    removeEventListener(): void {}
    setAttribute(): void {}
    removeAttribute(): void {}
    getAttribute(): string | null {
      return null;
    }
    querySelector(): Element | null {
      return null;
    }
    querySelectorAll(): Element[] {
      return [];
    }
    appendChild(): void {}
    remove(): void {}
    dispatchEvent(): boolean {
      return true;
    }
  }
  const prevHTMLElement = g.HTMLElement;
  const prevElement = g.Element;
  const prevCustomElements = g.customElements;
  const prevCSS = g.CSS;
  const prevSVG = g.SVGElement;
  g.HTMLElement = HTMLElementStub;
  g.Element = HTMLElementStub;
  g.customElements = { define: () => undefined, get: () => undefined };
  g.CSS = { escape: (s: string) => s };
  g.SVGElement = HTMLElementStub;

  try {
    const { LayoutTextFrameElement } = await import("@/components/layout/text-frame.element");
    const invalidated: string[] = [];
    const lightCanvas = { invalidatePaintCache: () => invalidated.push("light") };
    const shadowCanvas = { invalidatePaintCache: () => invalidated.push("shadow") };
    const mockHost = {
      isConnected: true,
      parentModel: {},
      _inheritStyle: {},
      _layoutStructure: () => invalidated.push("layout"),
      _model: { refreshStyleResources: () => invalidated.push("model-refresh") },
      _applyStyle: () => invalidated.push("apply"),
      querySelectorAll: (selector: string) =>
        selector === "x-layout-canvas" ? [lightCanvas] : [],
      shadowRoot: {
        querySelectorAll: (selector: string) =>
          selector === "x-layout-canvas" ? [shadowCanvas] : [],
      },
      scheduleRender: () => invalidated.push("schedule"),
      _perfStructureChanged: false,
    };
    LayoutTextFrameElement.prototype.refreshStyleResources.call(mockHost);
    assert.ok(invalidated.includes("light"), "Light DOM canvas invalidatePaintCache must be called");
    assert.ok(invalidated.includes("shadow"), "shadowRoot canvas invalidatePaintCache must be called");
    assert.ok(invalidated.includes("layout"));
    assert.ok(invalidated.includes("apply"));

    const { LayoutCanvasElement } = await import("@/components/layout/canvas.element");
    const canvasProto = LayoutCanvasElement.prototype as unknown as {
      invalidatePaintCache(this: { _lastPaintKey: string | null }): void;
    };
    const canvasHost = { _lastPaintKey: "stale" as string | null };
    canvasProto.invalidatePaintCache.call(canvasHost);
    assert.equal(canvasHost._lastPaintKey, null);

    const { LayoutFrameElement } = await import("@/components/layout/frame.element");
    const frameProto = LayoutFrameElement.prototype as unknown as {
      _resolveLineOverprintInput(this: unknown, ppm: number): {
        hasLineGeometry: boolean;
        strokeWidthMm: number;
        cssColor: string;
        resolved: { strokeColor: string };
      };
      _resolveRoundedBorderOverprintInput(this: unknown, ppm: number): {
        strokeWidthMm: number | undefined;
        ppm: number;
        geometryVisible: boolean;
      };
      _resolveEllipseBgGeometryVisible(this: unknown, cx: number, cy: number): boolean;
      _rawData(this: unknown): Record<string, unknown>;
    };
    const ppm = 96 / MM_PER_INCH;
    const lineInfo = frameProto._resolveLineOverprintInput.call(
      {
        _lineStyle: { strokeColor: "SpotA", strokeWidth: 1 },
        absWidth: 40,
        absHeight: 10,
      },
      ppm,
    );
    assert.equal(lineInfo.hasLineGeometry, true);
    assert.equal(lineInfo.strokeWidthMm, 1);
    assert.equal(lineInfo.resolved.strokeColor, "SpotA");
    assert.notEqual(lineInfo.cssColor, "transparent");

    const borderHost = Object.create(LayoutFrameElement.prototype) as Record<string, unknown>;
    Object.assign(borderHost, {
      _borderTopWidth: 2,
      _borderRightWidth: 0,
      _borderBottomWidth: 0,
      _borderLeftWidth: 0,
      _borderStyle: "solid",
      _borderColor: "SpotA",
      _borderTint: undefined,
    });
    const rounded = frameProto._resolveRoundedBorderOverprintInput.call(borderHost, ppm);
    assert.equal(rounded.strokeWidthMm, 2);
    assert.equal(rounded.geometryVisible, true);
    assert.equal(rounded.ppm, ppm);

    assert.equal(frameProto._resolveEllipseBgGeometryVisible.call({}, 0, 5), false);
    assert.equal(frameProto._resolveEllipseBgGeometryVisible.call({}, 0.1, 2), true);

    const frameHost = Object.create(LayoutFrameElement.prototype) as Record<string, unknown>;
    Object.assign(frameHost, {
      _left: 1,
      _top: 2,
      _width: 30,
      _height: 20,
      _position: "absolute",
      _zIndex: 0,
      _backgroundColor: undefined,
      _backgroundOpacity: 1,
      _borderTopWidth: 0,
      _borderRightWidth: 0,
      _borderBottomWidth: 0,
      _borderLeftWidth: 0,
      _borderStyle: "solid",
      _borderColor: undefined,
      _paddingTop: 0,
      _paddingRight: 0,
      _paddingBottom: 0,
      _paddingLeft: 0,
      _role: "none",
      _opacity: 0.5,
    });
    const raw = frameProto._rawData.call(frameHost);
    assert.equal(raw.opacity, 0.5);
    frameHost._opacity = 1;
    const rawDefault = frameProto._rawData.call(frameHost);
    assert.equal(Object.prototype.hasOwnProperty.call(rawDefault, "opacity"), false);

    const { LayoutTableCellElement } = await import("@/components/layout/td.element");
    const { TableCellEngine } = await import("@/engine/table-engine");
    const tdProto = LayoutTableCellElement.prototype as unknown as {
      _rawData(this: unknown): Record<string, unknown>;
      _syncEngineCellData(this: unknown): void;
    };
    const tdFrameEngine = new TableCellEngine();
    tdFrameEngine.setCellMetrics(0, 0, 10, 10, "A1", ["A1"], { type: "td", children: [] });
    const tdHost = Object.create(LayoutTableCellElement.prototype) as Record<string, unknown>;
    Object.defineProperty(tdHost, "items", { value: [], configurable: true, writable: true });
    Object.assign(tdHost, {
      _colspan: 1,
      _rowspan: 1,
      _backgroundColor: undefined,
      _backgroundTint: undefined,
      _backgroundOverprint: undefined,
      _backgroundOpacity: undefined,
      _diagonals: undefined,
      _diagonalWidth: 0.1,
      _diagonalColor: undefined,
      _diagonalTint: undefined,
      _diagonalOverprint: undefined,
      _paddingTop: 0,
      _paddingRight: 0,
      _paddingBottom: 0,
      _paddingLeft: 0,
      _cellEngine: tdFrameEngine,
    });
    const tdRaw = tdProto._rawData.call(tdHost);
    assert.equal(Object.prototype.hasOwnProperty.call(tdRaw, "backgroundColor"), false);
    tdHost._backgroundColor = "SpotA";
    tdHost._backgroundOverprint = true;
    tdProto._syncEngineCellData.call(tdHost);
    assert.equal(tdFrameEngine.extractData.backgroundColor, "SpotA");
    tdHost._backgroundColor = undefined;
    tdHost._backgroundOverprint = undefined;
    tdProto._syncEngineCellData.call(tdHost);
    const syncedCell = tdFrameEngine.extractData;
    assert.equal(Object.prototype.hasOwnProperty.call(syncedCell, "backgroundColor"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(syncedCell, "backgroundOverprint"), false);

    const { LayoutDocumentElement } = await import("@/components/layout/document.element");
    const makeDocHost = () => {
      const host = Object.create(LayoutDocumentElement.prototype) as Record<string, unknown>;
      const fontLoader = FontLoaderEngineImpl.create();
      const colorRegistryEngine = ColorRegistryEngineImpl.create();
      colorRegistryEngine.init({});
      Object.defineProperty(host, "resources", {
        value: { fontLoader, colorRegistry: colorRegistryEngine },
        configurable: true,
        writable: true,
      });
      return Object.assign(host, {
        children: [],
        _parkedPages: new Map(),
        _progressiveOptions: { enabled: false },
        _crossPageSpan: false,
        _ppm: 1,
        _pageStart: "right",
        _spreadPages: 1,
        _slotMode: "page-number",
        _width: 100,
        _height: 100,
        _columns: 1,
        _gap: 0,
        _paddingTop: 0,
        _paddingRight: 0,
        _paddingBottom: 0,
        _paddingLeft: 0,
        _paragraphStyle: {},
        _textStyle: {},
        layout: () => undefined,
        render: () => undefined,
        _enqueueDisplayPass: () => undefined,
        firstElementChild: null,
        insertBefore: () => undefined,
        querySelector: () => null,
        querySelectorAll: () => [],
      });
    };
    const dataSetterDescriptor = Object.getOwnPropertyDescriptor(
      LayoutDocumentElement.prototype,
      "data",
    );
    const setData = dataSetterDescriptor?.set as
      | ((this: unknown, value: DocumentData) => void)
      | undefined;
    assert.equal(typeof setData, "function");

    const docBase: DocumentData = {
      id: "p72-doc",
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      pages: [],
    };
    const docHost = makeDocHost();
    const beforeInkRevision = registry.revision;
    setData!.call(docHost, {
      ...docBase,
      inkManager: { inks: { SpotA: { aliasTo: "Black" } } },
    });
    assert.ok(registry.revision > beforeInkRevision, "inkManager-only set data must bump revision");

    const beforeGroupsRevision = registry.revision;
    setData!.call(docHost, {
      ...docBase,
      mixedInkGroups: [{ id: "g1", name: "G1", inks: [] }],
    });
    assert.ok(registry.revision > beforeGroupsRevision, "mixedInkGroups-only set data must bump revision");

    const rejectHost = makeDocHost();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    const registryProto = ColorRegistry.prototype as unknown as {
      init: (colorSet?: CMYKColorSet) => Promise<unknown>;
    };
    const originalInit = registryProto.init;
    let initCalled = false;
    registryProto.init = () => {
      initCalled = true;
      return Promise.reject(new Error("boom"));
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      setData!.call(rejectHost, {
        ...docBase,
        colors: {
          SpotA: {
            kind: "base",
            colorType: "spot",
            colorModel: "cmyk",
            spotName: "SpotA",
            cmyk: { c: 0, m: 255, y: 0, k: 0 },
          },
        },
      });
      await new Promise<void>((resolveTick) => setTimeout(resolveTick, 0));
      assert.equal(initCalled, true);
      assert.deepEqual(unhandled, []);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      registryProto.init = originalInit;
    }
  } finally {
    if (prevHTMLElement === undefined) delete g.HTMLElement;
    else g.HTMLElement = prevHTMLElement;
    if (prevElement === undefined) delete g.Element;
    else g.Element = prevElement;
    if (prevCustomElements === undefined) delete g.customElements;
    else g.customElements = prevCustomElements;
    if (prevCSS === undefined) delete g.CSS;
    else g.CSS = prevCSS;
    if (prevSVG === undefined) delete g.SVGElement;
    else g.SVGElement = prevSVG;
  }
};

/**
 * Patch 73 DOM 런타임 계약 프로브 (`P73-M-E`).
 *
 * `maxPositiveFiniteMm` SSOT가 `FrameElement` 둥근 테두리와 `FrameEngine`
 * 타원 스트로크 두께에서 `Infinity`/`NaN` 을 무시하고 유효 변 폭을 유지하는지
 * 경량 스텁으로 검증한다.
 *
 * @returns 없음 — 실패 시 `AssertionError` 를 던진다
 * @throws {AssertionError} 계약 위반 시
 * @example
 * ```ts
 * await runP73DomRuntimeContracts();
 * ```
 */
export const runP73DomRuntimeContracts = async (): Promise<void> => {
  const g = globalThis as Record<string, unknown>;
  class HTMLElementStub {
    isConnected = false;
    shadowRoot: unknown = null;
    addEventListener(): void {}
    removeEventListener(): void {}
    setAttribute(): void {}
    removeAttribute(): void {}
    getAttribute(): string | null {
      return null;
    }
    querySelector(): Element | null {
      return null;
    }
    querySelectorAll(): Element[] {
      return [];
    }
    appendChild(): void {}
    remove(): void {}
    dispatchEvent(): boolean {
      return true;
    }
    closest(): Element | null {
      return null;
    }
  }
  const prevHTMLElement = g.HTMLElement;
  const prevElement = g.Element;
  const prevCustomElements = g.customElements;
  const prevCSS = g.CSS;
  const prevSVG = g.SVGElement;
  g.HTMLElement = HTMLElementStub;
  g.Element = HTMLElementStub;
  g.customElements = { define: () => undefined, get: () => undefined };
  g.CSS = { escape: (s: string) => s };
  g.SVGElement = HTMLElementStub;

  try {
    const { LayoutFrameElement } = await import("@/components/layout/frame.element");
    const frameProto = LayoutFrameElement.prototype as unknown as {
      _resolveRoundedBorderOverprintInput(this: unknown, ppm: number): {
        strokeWidthMm: number | undefined;
        ppm: number;
        geometryVisible: boolean;
      };
    };
    const ppm = 96 / MM_PER_INCH;
    const makeBorderHost = (top: number, right: number, bottom = 0, left = 0) => {
      const host = Object.create(LayoutFrameElement.prototype) as Record<string, unknown>;
      Object.assign(host, {
        _borderTopWidth: top,
        _borderRightWidth: right,
        _borderBottomWidth: bottom,
        _borderLeftWidth: left,
        _borderStyle: "solid",
        _borderColor: "SpotA",
        _borderTint: undefined,
        _hasVisibleBorderColor: () => true,
      });
      return host;
    };
    const infiniteTop = frameProto._resolveRoundedBorderOverprintInput.call(
      makeBorderHost(Number.POSITIVE_INFINITY, 2),
      ppm,
    );
    assert.equal(infiniteTop.strokeWidthMm, 2);
    assert.equal(infiniteTop.geometryVisible, true);
    assert.equal(infiniteTop.ppm, ppm);

    const nanTop = frameProto._resolveRoundedBorderOverprintInput.call(
      makeBorderHost(Number.NaN, 2),
      ppm,
    );
    assert.equal(nanTop.strokeWidthMm, 2);
    assert.equal(nanTop.geometryVisible, true);

    const allInvalid = frameProto._resolveRoundedBorderOverprintInput.call(
      makeBorderHost(Number.POSITIVE_INFINITY, Number.NaN),
      ppm,
    );
    assert.equal(allInvalid.strokeWidthMm, undefined);
    assert.equal(allInvalid.geometryVisible, false);

    const { FrameEngine } = await import("@/engine/frame-engine");
    const ellipseGetter = Object.getOwnPropertyDescriptor(
      FrameEngine.prototype,
      "effectiveEllipseStrokeWidthMm",
    )?.get;
    assert.equal(typeof ellipseGetter, "function");
    const makeEllipseHost = (top: number, right: number, bottom: number, left: number) => {
      const host = Object.create(FrameEngine.prototype) as Record<string, unknown>;
      Object.defineProperty(host, "_data", {
        configurable: true,
        value: {
          shape: "ellipse",
          borderTopWidth: top,
          borderRightWidth: right,
          borderBottomWidth: bottom,
          borderLeftWidth: left,
        },
      });
      return host;
    };
    assert.equal(
      ellipseGetter!.call(
        makeEllipseHost(Number.POSITIVE_INFINITY, 2, 0, 0),
      ),
      2,
    );
    assert.equal(
      ellipseGetter!.call(
        makeEllipseHost(Number.NaN, 2, Number.NaN, 0),
      ),
      2,
    );
    assert.equal(
      ellipseGetter!.call(
        makeEllipseHost(
          Number.POSITIVE_INFINITY,
          Number.NaN,
          Number.NaN,
          Number.NaN,
        ),
      ),
      0,
    );

    const registry = ColorRegistry.getInstance();
    const registryInternal = registry as unknown as {
      _resolver: {
        ready: boolean;
        keys(): string[];
        rawEntry(name: string): unknown;
      };
    };
    const previousColorSet: CMYKColorSet = {};
    if (registryInternal._resolver.ready) {
      for (const key of registryInternal._resolver.keys()) {
        const raw = registryInternal._resolver.rawEntry(key);
        if (raw !== undefined) {
          previousColorSet[key] = raw as CMYKColorSet[string];
        }
      }
    }
    await registry.init({
      ...previousColorSet,
      SpotEllipse: {
        kind: "base",
        colorType: "spot",
        colorModel: "cmyk",
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: "SpotEllipse",
      },
    });
    try {
      const host = Object.create(LayoutFrameElement.prototype) as Record<string, unknown>;
      let dataOverprint: string | null = null;
      Object.defineProperty(host, "absWidth", { configurable: true, value: 40 });
      Object.defineProperty(host, "absHeight", { configurable: true, value: 40 });
      Object.assign(host, {
        _engine: null,
        _shape: "ellipse",
        _backgroundColor: "",
        _backgroundTint: undefined,
        _backgroundOverprint: undefined,
        _backgroundOpacity: undefined,
        _borderColor: "SpotEllipse",
        _borderTint: undefined,
        _borderOverprint: true,
        _borderTopWidth: Number.POSITIVE_INFINITY,
        _borderRightWidth: 2,
        _borderBottomWidth: 0,
        _borderLeftWidth: 0,
        _borderStyle: "solid",
        _opacity: 1,
        _getPpm: () => ppm,
        _resolveEllipseBgGeometryVisible: () => false,
        _hasVisibleBorderColor: () => true,
        closest: () => null,
        setAttribute: (name: string, value: string) => {
          if (name === "data-overprint") dataOverprint = value;
        },
        removeAttribute: (name: string) => {
          if (name === "data-overprint") dataOverprint = null;
        },
        getAttribute: (name: string) => (name === "data-overprint" ? dataOverprint : null),
      });
      const syncHostOverprint = (
        LayoutFrameElement.prototype as unknown as {
          _syncHostOverprintAttribute(this: unknown): void;
        }
      )._syncHostOverprintAttribute;

      syncHostOverprint.call(host);
      assert.equal(dataOverprint, "true");

      host._borderTopWidth = Number.NaN;
      host._borderRightWidth = 2;
      syncHostOverprint.call(host);
      assert.equal(dataOverprint, "true");

      host._borderTopWidth = Number.POSITIVE_INFINITY;
      host._borderRightWidth = Number.NaN;
      host._borderBottomWidth = 0;
      host._borderLeftWidth = 0;
      syncHostOverprint.call(host);
      assert.equal(dataOverprint, null);
    } finally {
      await registry.init(previousColorSet);
    }
  } finally {
    if (prevHTMLElement === undefined) delete g.HTMLElement;
    else g.HTMLElement = prevHTMLElement;
    if (prevElement === undefined) delete g.Element;
    else g.Element = prevElement;
    if (prevCustomElements === undefined) delete g.customElements;
    else g.customElements = prevCustomElements;
    if (prevCSS === undefined) delete g.CSS;
    else g.CSS = prevCSS;
    if (prevSVG === undefined) delete g.SVGElement;
    else g.SVGElement = prevSVG;
  }
};

/**
 * Patch 74 DOM 런타임 계약 프로브 (`P74-M-I`).
 *
 * 0×0 `rect` 프레임 호스트의 `data-overprint` 미부여와 0길이 표 테두리
 * 세그먼트 미생성을 경량 스텁으로 검증한다.
 *
 * @returns 없음 — 실패 시 `AssertionError` 를 던진다
 * @throws {AssertionError} 계약 위반 시
 * @example
 * ```ts
 * await runP74DomRuntimeContracts();
 * ```
 */
export const runP74DomRuntimeContracts = async (): Promise<void> => {
  const g = globalThis as Record<string, unknown>;
  class HTMLElementStub {
    isConnected = false;
    shadowRoot: unknown = null;
    addEventListener(): void {}
    removeEventListener(): void {}
    setAttribute(): void {}
    removeAttribute(): void {}
    getAttribute(): string | null {
      return null;
    }
    querySelector(): Element | null {
      return null;
    }
    querySelectorAll(): Element[] {
      return [];
    }
    appendChild(): void {}
    remove(): void {}
    dispatchEvent(): boolean {
      return true;
    }
    closest(): Element | null {
      return null;
    }
  }
  const prevHTMLElement = g.HTMLElement;
  const prevElement = g.Element;
  const prevCustomElements = g.customElements;
  const prevCSS = g.CSS;
  const prevSVG = g.SVGElement;
  g.HTMLElement = HTMLElementStub;
  g.Element = HTMLElementStub;
  g.customElements = { define: () => undefined, get: () => undefined };
  g.CSS = { escape: (s: string) => s };
  g.SVGElement = HTMLElementStub;

  const registry = ColorRegistry.getInstance();
  const registryInternal = registry as unknown as {
    _resolver: {
      ready: boolean;
      keys(): string[];
      rawEntry(name: string): unknown;
    };
  };
  const previousColorSet: CMYKColorSet = {};
  if (registryInternal._resolver.ready) {
    for (const key of registryInternal._resolver.keys()) {
      const raw = registryInternal._resolver.rawEntry(key);
      if (raw !== undefined) previousColorSet[key] = raw as CMYKColorSet[string];
    }
  }
  await registry.init({
    ...previousColorSet,
    SpotP74: {
      kind: "base",
      colorType: "spot",
      colorModel: "cmyk",
      cmyk: { c: 0, m: 255, y: 0, k: 0 },
      spotName: "SpotP74",
    },
  });

  try {
    const { LayoutFrameElement } = await import("@/components/layout/frame.element");
    const ppm = 96 / MM_PER_INCH;
    const host = Object.create(LayoutFrameElement.prototype) as Record<string, unknown>;
    let dataOverprint: string | null = null;
    Object.defineProperty(host, "absWidth", { configurable: true, value: 0 });
    Object.defineProperty(host, "absHeight", { configurable: true, value: 0 });
    Object.assign(host, {
      _engine: null,
      _shape: undefined,
      _backgroundColor: "SpotP74",
      _backgroundTint: undefined,
      _backgroundOverprint: true,
      _backgroundOpacity: undefined,
      _borderColor: undefined,
      _borderTint: undefined,
      _borderOverprint: undefined,
      _borderTopWidth: 0,
      _borderRightWidth: 0,
      _borderBottomWidth: 0,
      _borderLeftWidth: 0,
      _borderStyle: "solid",
      _opacity: 1,
      _getPpm: () => ppm,
      _hasVisibleBorderColor: () => false,
      setAttribute: (name: string, value: string) => {
        if (name === "data-overprint") dataOverprint = value;
      },
      removeAttribute: (name: string) => {
        if (name === "data-overprint") dataOverprint = null;
      },
      getAttribute: (name: string) => (name === "data-overprint" ? dataOverprint : null),
    });
    const syncHostOverprint = (
      LayoutFrameElement.prototype as unknown as {
        _syncHostOverprintAttribute(this: unknown): void;
      }
    )._syncHostOverprintAttribute;
    syncHostOverprint.call(host);
    assert.equal(dataOverprint, null, "0x0 rect frame must not set data-overprint");

    const { LayoutTableElement } = await import("@/components/layout/table.element");
    const { TableBorderStore } = await import("@/engine/border-store");
    const store = TableBorderStore.create(1, 1);
    store.setHFace(0, 0, { width: 0.5, color: "SpotP74", style: "solid" });
    store.setVFace(0, 0, { width: 0.5, color: "SpotP74", style: "solid" });
    const tableHost = Object.create(LayoutTableElement.prototype) as Record<string, unknown>;
    Object.assign(tableHost, {
      _gridResolution: { rowHeights: [0], colWidths: [0] },
      _engine: { borderStore: store },
    });
    const resolveBorderSegments = (
      LayoutTableElement.prototype as unknown as {
        _resolveBorderSegments(this: unknown): unknown[] | undefined;
      }
    )._resolveBorderSegments;
    const zeroSegments = resolveBorderSegments.call(tableHost);
    assert.deepEqual(zeroSegments, []);
    Object.assign(tableHost, {
      _gridResolution: { rowHeights: [10], colWidths: [10] },
    });
    assert.equal(resolveBorderSegments.call(tableHost)?.length, 2);
  } finally {
    await registry.init(previousColorSet);
    if (prevHTMLElement === undefined) delete g.HTMLElement;
    else g.HTMLElement = prevHTMLElement;
    if (prevElement === undefined) delete g.Element;
    else g.Element = prevElement;
    if (prevCustomElements === undefined) delete g.customElements;
    else g.customElements = prevCustomElements;
    if (prevCSS === undefined) delete g.CSS;
    else g.CSS = prevCSS;
    if (prevSVG === undefined) delete g.SVGElement;
    else g.SVGElement = prevSVG;
  }
};

/**
 * Patch 74 DOM 런타임 계약 프로브 (`P74-M-J`).
 *
 * 투명 장식 노드 미생성·`[None]` 각주 캐럿 가시색·이미지 동시 동일 URL 로드 병합을
 * 경량 스텁으로 검증한다.
 *
 * @returns 없음 — 실패 시 `AssertionError` 를 던진다
 * @throws {AssertionError} 계약 위반 시
 * @example
 * ```ts
 * await runP74JDomRuntimeContracts();
 * ```
 */
export const runP74JDomRuntimeContracts = async (): Promise<void> => {
  const g = globalThis as Record<string, unknown>;
  class HTMLElementStub {
    isConnected = false;
    shadowRoot: unknown = null;
    addEventListener(): void {}
    removeEventListener(): void {}
    setAttribute(): void {}
    removeAttribute(): void {}
    getAttribute(): string | null {
      return null;
    }
    querySelector(): Element | null {
      return null;
    }
    querySelectorAll(): Element[] {
      return [];
    }
    appendChild(): void {}
    remove(): void {}
    dispatchEvent(): boolean {
      return true;
    }
    closest(): Element | null {
      return null;
    }
  }
  const prevHTMLElement = g.HTMLElement;
  const prevElement = g.Element;
  const prevCustomElements = g.customElements;
  const prevCSS = g.CSS;
  const prevSVG = g.SVGElement;
  const prevImage = g.Image;
  g.HTMLElement = HTMLElementStub;
  g.Element = HTMLElementStub;
  g.customElements = { define: () => undefined, get: () => undefined };
  g.CSS = { escape: (s: string) => s };
  g.SVGElement = HTMLElementStub;

  const createdImages: Array<{
    crossOrigin: string;
    onload: (() => void) | null;
    onerror: (() => void) | null;
    src: string;
  }> = [];
  class FakeImage {
    crossOrigin = "";
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    src = "";
    constructor() {
      createdImages.push(this);
    }
  }
  g.Image = FakeImage;

  try {
    const { LayoutColumnElement } = await import("@/components/layout/column.element");
    const column = Object.create(LayoutColumnElement.prototype) as Record<string, unknown>;
    const key = "underline|0|0|5|0.25|transparent|[None]|100|0";
    let removed = 0;
    const createdNodes: unknown[] = [];
    const stale = {
      remove: () => {
        removed += 1;
      },
    };
    const partEl = {
      querySelector: (selector: string) => (selector.includes(key) ? stale : null),
      querySelectorAll: () => [],
      appendChild: (node: unknown) => {
        createdNodes.push(node);
        return node;
      },
    };
    (
      LayoutColumnElement.prototype as unknown as {
        _renderDecorationRects(this: unknown, el: unknown, p: unknown): void;
      }
    )._renderDecorationRects.call(column, partEl, {
      content: "A",
      decorationRects: [
        {
          kind: "underline",
          x: 0,
          y: 0,
          width: 5,
          height: 0.25,
          color: "transparent",
          colorName: "[None]",
          colorTint: 100,
          colorOverprint: false,
        },
      ],
    });
    assert.equal(createdNodes.length, 0);
    assert.equal(removed, 1);

    const { NoteTextController } = await import("@/edit/note-text-controller");
    const caretEl = { style: {} as CSSStyleDeclaration };
    const hostFrame = {};
    const controller = Object.create(NoteTextController.prototype) as Record<string, unknown>;
    Object.assign(controller, {
      _ownedCoverage: () => ({ frameElement: hostFrame }),
      _hostFrame: hostFrame,
      _caretEl: caretEl,
      _footnoteId: "fn-p74",
      _manager: {
        focusedNote: {
          footnoteId: "fn-p74",
          noteOffset: 0,
          bias: "start",
          selection: null,
        },
        currentStyle: { textStyle: { color: "[None]" } },
      },
      _normalizeNoteSelection: () => null,
      _positionTextareaAtCaret: () => undefined,
      getCursorRect: () => null,
    });
    (
      NoteTextController.prototype as unknown as {
        _paintCaret(this: unknown): void;
      }
    )._paintCaret.call(controller);
    assert.equal(caretEl.style.color, "#000000");

    const { LayoutImageElement } = await import("@/components/layout/image.element");
    const imageHost = Object.assign(
      Object.create(LayoutImageElement.prototype) as Record<string, unknown>,
      {
        _imageLoadingPromise: undefined,
        _inFlightImageSrc: null,
        _cachedImage: undefined,
        _cachedImageSrc: undefined,
        _cachedResolvedUrl: undefined,
        _loadGeneration: 0,
      },
    );
    const loadImage = (
      LayoutImageElement.prototype as unknown as {
        _loadImage(this: unknown, src: string): Promise<unknown>;
      }
    )._loadImage;
    const first = loadImage.call(imageHost, "same-url");
    const second = loadImage.call(imageHost, "same-url");
    assert.equal(createdImages.length, 1);
    assert.equal(second, first);
    createdImages[0]!.onload?.();
    assert.equal(await first, createdImages[0]);
  } finally {
    if (prevImage === undefined) delete g.Image;
    else g.Image = prevImage;
    if (prevHTMLElement === undefined) delete g.HTMLElement;
    else g.HTMLElement = prevHTMLElement;
    if (prevElement === undefined) delete g.Element;
    else g.Element = prevElement;
    if (prevCustomElements === undefined) delete g.customElements;
    else g.customElements = prevCustomElements;
    if (prevCSS === undefined) delete g.CSS;
    else g.CSS = prevCSS;
    if (prevSVG === undefined) delete g.SVGElement;
    else g.SVGElement = prevSVG;
  }
};
