import { GridCalculatorEngine, TableCellEngine, DEFAULT_BORDER_FACE } from "@/engine";
import { isPositiveFiniteNumber, isSkippableShapePaintColorName } from "@/engine/color-resolver";
import {
  TableCellData,
  FrameData,
  FrameBorderStyle,
  BorderFace,
  InheritStyle,
} from "@/types";
import { Z_INDEX_TABLE_BORDER, Z_INDEX_TABLE_DIAGONAL, Z_INDEX_TYPE_LABEL, DEFAULT_PPM } from "@/constants";
import { resolveHostPpm } from "@/utils/host-context";
import { genUUID, ensureOverlaySvg, configureOverlaySvgBox, createSvgLine, createSvgRect, normalizeTint, resolveShapePaintCssColor, computePositivePxFromMm, applyDomBackgroundPaint, resolveDomSurfacePaint, resolveHostOverprintActive, syncDomOverprintAttr } from "@/utils";
import { EditManager } from "@/edit/edit-manager";
import { LayoutFrameElement } from "./frame.element";
import { LayoutPageElement } from "./page.element";
import { LayoutImageElement } from "./image.element";
import { LayoutTextFrameElement } from "./text-frame.element";
import { LayoutTableElement } from "./table.element";
import { LayoutTableRowElement } from "./tr.element";

const HOST_STYLE_ID = '__layout_host_style__';

/**
 * 테이블 셀 요소. `<x-layout-td>` 커스텀 엘리먼트.
 *
 * table이 부여하는 메트릭(x, y, width, height)으로 위치하고,
 * 자체 GridCalculator(columns=1)를 보유하여 cell 내부를 frame 배치 컨텍스트로 동작시킨다.
 * 셀 자체는 테두리를 보유하지 않고, 부모 테이블의 보더 면 저장소에 대한
 * getter/setter 프록시 역할만 한다. 대각선은 TD shadow root에 렌더링한다.
 */
export class LayoutTableCellElement extends HTMLElement {
  private _shadowRoot: ShadowRoot;

  private _model?: GridCalculatorEngine;
  private _cellEngine?: TableCellEngine;

  private _x: number = 0;
  private _y: number = 0;
  private _width: number = 0;
  private _height: number = 0;
  private _cellLabel: string = '';
  private _cellLabels: string[] = [];

  private _colspan: number = 1;
  private _rowspan: number = 1;
  private _backgroundColor?: string;
  private _backgroundTint?: number;
  private _backgroundOverprint?: boolean;
  private _backgroundOpacity?: number;
  private _diagonals?: Array<'tl-br' | 'tr-bl'>;
  private _diagonalWidth: number = 0.1;
  private _diagonalColor?: string;
  private _diagonalTint?: number;
  private _diagonalOverprint?: boolean;
  private _paddingTop: number = 0;
  private _paddingRight: number = 0;
  private _paddingBottom: number = 0;
  private _paddingLeft: number = 0;

  private _diagonalEls: HTMLDivElement[] = [];
  private _guideSvgEl: SVGSVGElement | null = null;
  private _labelEl: HTMLDivElement | null = null;

  private _inheritStyle?: InheritStyle;

  constructor() {
    super();
    this._shadowRoot = this.attachShadow({ mode: "open" });
  }

  connectedCallback(): void {
    this.addEventListener('mouseenter', this._onLayoutMouseEnter);
    this.addEventListener('mouseleave', this._onLayoutMouseLeave);
    this.layout();
  }

  disconnectedCallback(): void {
    this.removeEventListener('mouseenter', this._onLayoutMouseEnter);
    this.removeEventListener('mouseleave', this._onLayoutMouseLeave);
  }

  static get observedAttributes(): readonly string[] {
    return ['colspan', 'rowspan', 'selected', 'hovered', 'reparent-target'];
  }

  get locked(): boolean {
    let el: Element | null = this.parentElement;
    while (el) {
      if (el instanceof LayoutFrameElement && (el.lock || el.visible === false)) return true;
      el = el.parentElement;
    }
    return false;
  }

  attributeChangedCallback(
    name: string,
    _oldVal: string | null,
    newVal: string | null,
  ): void {
    if (name === 'selected' || name === 'hovered' || name === 'reparent-target') {
      if (this.isConnected) this._renderPlaceholderBorder();
      return;
    }
    if (newVal === null) return;
    const parsed = parseInt(newVal, 10);
    if (Number.isNaN(parsed) || parsed < 1) return;
    if (name === 'colspan' && parsed !== this._colspan) {
      this._colspan = parsed;
      if (this.isConnected) this.layout();
    } else if (name === 'rowspan' && parsed !== this._rowspan) {
      this._rowspan = parsed;
      if (this.isConnected) this.layout();
    }
  }

  get data(): TableCellData {
    if (this._cellEngine?.extractData) return this._cellEngine.extractData;
    return this._rawData();
  }

  _rawData(): TableCellData {
    const result: TableCellData = {
      type: 'td',
      colspan: this._colspan,
      rowspan: this._rowspan,
      children: this.items.map(e => e._rawData()),
    };
    if (this.id) result.id = this.id;
    if (this._backgroundColor !== undefined) result.backgroundColor = this._backgroundColor;
    if (this._backgroundTint !== undefined && this._backgroundTint !== 100) result.backgroundTint = this._backgroundTint;
    if (typeof this._backgroundOverprint === 'boolean') result.backgroundOverprint = this._backgroundOverprint;
    if (this._backgroundOpacity !== undefined) result.backgroundOpacity = this._backgroundOpacity;
    if (this._diagonals) result.diagonals = this._diagonals;
    if (this._diagonalWidth !== 0.1) result.diagonalWidth = this._diagonalWidth;
    if (this._diagonalColor !== undefined) result.diagonalColor = this._diagonalColor;
    if (this._diagonalTint !== undefined && this._diagonalTint !== 100) result.diagonalTint = this._diagonalTint;
    if (typeof this._diagonalOverprint === 'boolean') result.diagonalOverprint = this._diagonalOverprint;
    if (this._paddingTop) result.paddingTop = this._paddingTop;
    if (this._paddingRight) result.paddingRight = this._paddingRight;
    if (this._paddingBottom) result.paddingBottom = this._paddingBottom;
    if (this._paddingLeft) result.paddingLeft = this._paddingLeft;
    return result;
  }

  set data(data: TableCellData) {
    if (!data.id) data = { ...data, id: genUUID() };
    if (data.id !== undefined) this.id = data.id;
      this._colspan = data.colspan ?? 1;
      this._rowspan = data.rowspan ?? 1;
      this.setAttribute('colspan', String(this._colspan));
      this.setAttribute('rowspan', String(this._rowspan));
      this._backgroundColor = data.backgroundColor;
      this._backgroundTint = normalizeTint(data.backgroundTint);
      this._backgroundOverprint = typeof data.backgroundOverprint === 'boolean' ? data.backgroundOverprint : undefined;
      this._backgroundOpacity = data.backgroundOpacity;
      this._diagonals = data.diagonals;
      this._diagonalWidth = data.diagonalWidth ?? 0.1;
      this._diagonalColor = data.diagonalColor;
      this._diagonalTint = normalizeTint(data.diagonalTint);
      this._diagonalOverprint = typeof data.diagonalOverprint === 'boolean' ? data.diagonalOverprint : undefined;
      this._paddingTop = data.paddingTop ?? 0;
      this._paddingRight = data.paddingRight ?? 0;
      this._paddingBottom = data.paddingBottom ?? 0;
      this._paddingLeft = data.paddingLeft ?? 0;

      const wasRebuilding = (this as unknown as { _rebuildingChildren?: boolean })._rebuildingChildren;
      (this as unknown as { _rebuildingChildren?: boolean })._rebuildingChildren = true;
      try {
      const existingChildren = this.items;
      const existingById = new Map<string, LayoutFrameElement>();
      for (const child of existingChildren) {
        if (child.id) existingById.set(child.id, child);
      }

      const childrenData = data.children ?? [];
      const usedIds = new Set<string>();
      for (let i = 0; i < childrenData.length; i++) {
        const childData = childrenData[i];
        const childId = childData.id;

        if (childId && existingById.has(childId)) {
          const existingEl = existingById.get(childId)!;
          usedIds.add(childId);
          // 셀 내 프레임의 layout+render 캐스케이드를 억제 — 테이블 전체 복원 시
          // O(셀 × 콘텐츠) 중복 렌더를 차단한다 (부모 table/tr이 이미 rebuilding 중).
          (existingEl as unknown as { _rebuildingChildren?: boolean })._rebuildingChildren = true;
          try {
            existingEl.data = childData;
          } finally {
            (existingEl as unknown as { _rebuildingChildren?: boolean })._rebuildingChildren = false;
          }
          if (existingEl !== this.children[i]) {
            this.appendChild(existingEl);
          }
        } else {
          this._appendChildData(childData);
          if (childId) usedIds.add(childId);
        }
      }

      for (const child of existingChildren) {
        if (child.id && !usedIds.has(child.id)) {
          Element.prototype.remove.call(child);
        }
      }
      } finally {
        (this as unknown as { _rebuildingChildren?: boolean })._rebuildingChildren = wasRebuilding;
      }

      this._syncEngineCellData();
      this._syncHostOverprintAttribute();
      if (!wasRebuilding) {
        this.layout();
        void this.render();
      }
  }

  private _syncEngineCellData(): void {
    if (!this._cellEngine) return;
    this._cellEngine.updateCellPaintData({
      colspan: this._colspan,
      rowspan: this._rowspan,
      backgroundColor: this._backgroundColor,
      backgroundTint: this._backgroundTint,
      backgroundOverprint: this._backgroundOverprint,
      backgroundOpacity: this._backgroundOpacity,
      diagonals: this._diagonals,
      diagonalWidth: this._diagonalWidth,
      diagonalColor: this._diagonalColor,
      diagonalTint: this._diagonalTint,
      diagonalOverprint: this._diagonalOverprint,
      paddingTop: this._paddingTop,
      paddingRight: this._paddingRight,
      paddingBottom: this._paddingBottom,
      paddingLeft: this._paddingLeft,
    });
  }

  /**
   * 셀 구조/패딩 변경 후 테이블 그리드를 재해석한다.
   *
   * 셀 자신의 `_layoutStructure()`는 기존 `TableCellEngine`을 찾으면 조기
   * 반환하므로 colspan/rowspan/padding을 엔진에 반영하지 않는다 — 부모 테이블
   * layout이 그리드·셀 엔진을 재구축해야 한다.
   *
   * @returns 없음
   * @throws 없음
   */
  private _relayoutTableForCellChange(): void {
    if (!this.isConnected) return;
    this.layout();
    this._getParentTableElement()?.relayoutFromEngine();
  }

  get colspan(): number { return this._colspan; }
  set colspan(value: number) {
    if (this._colspan === value) return;
    this._colspan = value;
    this.setAttribute('colspan', String(value));
    this._relayoutTableForCellChange();
  }

  get rowspan(): number { return this._rowspan; }
  set rowspan(value: number) {
    if (this._rowspan === value) return;
    this._rowspan = value;
    this.setAttribute('rowspan', String(value));
    this._relayoutTableForCellChange();
  }

  get backgroundColor(): string | undefined { return this._backgroundColor; }
  set backgroundColor(value: string | undefined) {
    if (this._backgroundColor === value) return;
    this._backgroundColor = value;
    this._syncEngineCellData();
    this._syncHostOverprintAttribute();
    if (this.isConnected) this.layout();
  }

  get backgroundTint(): number | undefined { return this._backgroundTint; }
  set backgroundTint(value: number | undefined) {
    const next = normalizeTint(value);
    if (this._backgroundTint === next) return;
    this._backgroundTint = next;
    this._syncEngineCellData();
    this._syncHostOverprintAttribute();
    if (this.isConnected) this.layout();
  }

  get backgroundOverprint(): boolean | undefined { return this._backgroundOverprint; }
  set backgroundOverprint(value: boolean | undefined) {
    const next = typeof value === 'boolean' ? value : undefined;
    if (this._backgroundOverprint === next) return;
    this._backgroundOverprint = next;
    this._syncEngineCellData();
    this._syncHostOverprintAttribute();
    if (this.isConnected) this.layout();
  }

  get backgroundOpacity(): number | undefined { return this._backgroundOpacity; }
  set backgroundOpacity(value: number | undefined) {
    if (this._backgroundOpacity === value) return;
    this._backgroundOpacity = value;
    this._syncEngineCellData();
    this._syncHostOverprintAttribute();
    if (this.isConnected) this.layout();
  }

  get diagonals(): Array<'tl-br' | 'tr-bl'> | undefined { return this._diagonals; }
  set diagonals(value: Array<'tl-br' | 'tr-bl'> | undefined) {
    if (this._diagonals === value) return;
    this._diagonals = value;
    this._syncEngineCellData();
    this._syncHostOverprintAttribute();
    if (this.isConnected) {
      this._renderDiagonals();
      this._renderPlaceholderBorder();
    }
  }

  get diagonalWidth(): number { return this._diagonalWidth; }
  set diagonalWidth(value: number) {
    if (this._diagonalWidth === value) return;
    this._diagonalWidth = value;
    this._syncEngineCellData();
    this._syncHostOverprintAttribute();
    if (this.isConnected) this._renderDiagonals();
  }

  get diagonalTint(): number | undefined { return this._diagonalTint; }
  set diagonalTint(value: number | undefined) {
    const next = normalizeTint(value);
    if (this._diagonalTint === next) return;
    this._diagonalTint = next;
    this._syncEngineCellData();
    this._syncHostOverprintAttribute();
    if (this.isConnected) this._renderDiagonals();
  }

  get diagonalOverprint(): boolean | undefined { return this._diagonalOverprint; }
  set diagonalOverprint(value: boolean | undefined) {
    const next = typeof value === 'boolean' ? value : undefined;
    if (this._diagonalOverprint === next) return;
    this._diagonalOverprint = next;
    this._syncEngineCellData();
    this._syncHostOverprintAttribute();
    if (this.isConnected) this._renderDiagonals();
  }

  get diagonalColor(): string | undefined { return this._diagonalColor; }
  set diagonalColor(value: string | undefined) {
    if (this._diagonalColor === value) return;
    this._diagonalColor = value;
    this._syncEngineCellData();
    this._syncHostOverprintAttribute();
    if (this.isConnected) this._renderDiagonals();
  }

  get paddingTop(): number { return this._paddingTop; }
  set paddingTop(value: number) {
    this._paddingTop = value;
    this._relayoutTableForCellChange();
  }

  get paddingRight(): number { return this._paddingRight; }
  set paddingRight(value: number) {
    this._paddingRight = value;
    this._relayoutTableForCellChange();
  }

  get paddingBottom(): number { return this._paddingBottom; }
  set paddingBottom(value: number) {
    this._paddingBottom = value;
    this._relayoutTableForCellChange();
  }

  get paddingLeft(): number { return this._paddingLeft; }
  set paddingLeft(value: number) {
    this._paddingLeft = value;
    this._relayoutTableForCellChange();
  }

  set inheritStyle(style: InheritStyle | undefined) {
    this._inheritStyle = style;
    if (this.isConnected) this._propagateInheritStyle();
  }

  get inheritStyle(): InheritStyle | undefined {
    return this._inheritStyle;
  }

  get cellLabel(): string { return this._cellLabel; }

  get cellLabels(): string[] { return this._cellLabels; }

  get borderTopWidth(): number | undefined {
    return this._queryFace('top')?.width;
  }
  set borderTopWidth(value: number | undefined) {
    this._writeFace('top', { ...this._readFace('top'), width: value ?? 0 });
  }

  get borderTopColor(): string | undefined {
    return this._queryFace('top')?.color;
  }
  set borderTopColor(value: string | undefined) {
    if (value === undefined) return;
    this._writeFace('top', { ...this._readFace('top'), color: value });
  }

  get borderTopStyle(): FrameBorderStyle | undefined {
    return this._queryFace('top')?.style;
  }
  set borderTopStyle(value: FrameBorderStyle | undefined) {
    this._writeFace('top', { ...this._readFace('top'), style: value ?? 'solid' });
  }

  get borderRightWidth(): number | undefined {
    return this._queryFace('right')?.width;
  }
  set borderRightWidth(value: number | undefined) {
    this._writeFace('right', { ...this._readFace('right'), width: value ?? 0 });
  }

  get borderRightColor(): string | undefined {
    return this._queryFace('right')?.color;
  }
  set borderRightColor(value: string | undefined) {
    if (value === undefined) return;
    this._writeFace('right', { ...this._readFace('right'), color: value });
  }

  get borderRightStyle(): FrameBorderStyle | undefined {
    return this._queryFace('right')?.style;
  }
  set borderRightStyle(value: FrameBorderStyle | undefined) {
    this._writeFace('right', { ...this._readFace('right'), style: value ?? 'solid' });
  }

  get borderBottomWidth(): number | undefined {
    return this._queryFace('bottom')?.width;
  }
  set borderBottomWidth(value: number | undefined) {
    this._writeFace('bottom', { ...this._readFace('bottom'), width: value ?? 0 });
  }

  get borderBottomColor(): string | undefined {
    return this._queryFace('bottom')?.color;
  }
  set borderBottomColor(value: string | undefined) {
    if (value === undefined) return;
    this._writeFace('bottom', { ...this._readFace('bottom'), color: value });
  }

  get borderBottomStyle(): FrameBorderStyle | undefined {
    return this._queryFace('bottom')?.style;
  }
  set borderBottomStyle(value: FrameBorderStyle | undefined) {
    this._writeFace('bottom', { ...this._readFace('bottom'), style: value ?? 'solid' });
  }

  get borderLeftWidth(): number | undefined {
    return this._queryFace('left')?.width;
  }
  set borderLeftWidth(value: number | undefined) {
    this._writeFace('left', { ...this._readFace('left'), width: value ?? 0 });
  }

  get borderLeftColor(): string | undefined {
    return this._queryFace('left')?.color;
  }
  set borderLeftColor(value: string | undefined) {
    if (value === undefined) return;
    this._writeFace('left', { ...this._readFace('left'), color: value });
  }

  get borderLeftStyle(): FrameBorderStyle | undefined {
    return this._queryFace('left')?.style;
  }
  set borderLeftStyle(value: FrameBorderStyle | undefined) {
    this._writeFace('left', { ...this._readFace('left'), style: value ?? 'solid' });
  }

  /**
   * 부모 테이블에서 현재 셀의 지정 방향 면을 조회한다.
   * 병합 셀 등 여러 면을 덮는 경우 값이 섞여 있으면 `undefined`를 반환한다.
   *
   * @param side - 보더 방향
   * @returns 면 값, 또는 `undefined` (섞였거나 부모 테이블 없음)
   */
  private _queryFace(side: 'top' | 'right' | 'bottom' | 'left'): BorderFace | undefined {
    const table = this._getParentTableElement();
    const cellEngine = this._cellEngine;
    if (!table || !cellEngine) return undefined;
    return table.getCellBorder(cellEngine, side);
  }

  /**
   * 부모 테이블에서 현재 셀의 지정 방향 면을 읽어온다.
   * `_queryFace`가 `undefined`를 반환하면 기본값을 사용한다.
   *
   * @param side - 보더 방향
   * @returns 면 값 (절대 `undefined` 아님)
   */
  private _readFace(side: 'top' | 'right' | 'bottom' | 'left'): BorderFace {
    return this._queryFace(side) ?? DEFAULT_BORDER_FACE;
  }

  /**
   * 부모 테이블의 현재 셀 지정 방향 면에 값을 기록한다.
   *
   * @param side - 보더 방향
   * @param face - 기록할 면 값
   */
  private _writeFace(side: 'top' | 'right' | 'bottom' | 'left', face: BorderFace): void {
    const table = this._getParentTableElement();
    const cellEngine = this._cellEngine;
    if (!table || !cellEngine) return;
    table.setCellBorder(cellEngine, side, face);
  }

  _setCellMetrics(x: number, y: number, width: number, height: number, cellLabel: string = '', cellLabels: string[] = [], cellEngine?: TableCellEngine): void {
    const engineChanged = !!cellEngine && this._cellEngine !== cellEngine;
    const metricsChanged = this._cellEngine
      ? (this._cellEngine.x !== x || this._cellEngine.y !== y
        || this._cellEngine.width !== width || this._cellEngine.height !== height
        || this._cellEngine.cellLabel !== cellLabel)
      : true;
    const changed = engineChanged || metricsChanged;
    if (cellEngine) {
      this._cellEngine = cellEngine;
    } else {
      this._cellEngine?.setCellMetrics(x, y, width, height, cellLabel, cellLabels);
    }
    this._cellLabel = cellLabel;
    this._cellLabels = cellLabels;
    if (changed && this.isConnected) {
      this.layout();
    }
  }

  layout(): void {
    if (!this.isConnected) return;
    this._layoutStructure();
    this._applyStyle();
    this._renderDiagonals();
    this._renderPlaceholderBorder();
    this._propagateInheritStyle();
    for (const frame of this.items) {
      frame.layout();
    }
    this._updateLabelText();
  }

  async render(): Promise<void> {
    if (!this.isConnected) return;
    const sortedItems = [...this.items].sort((a, b) => a.zIndex - b.zIndex);
    for (const item of sortedItems) {
      await item.render();
    }
  }

  private _layoutStructure(): void {
    if (!this.isConnected) return;

    const parentTable = this._getParentTableElement();
    if (!parentTable) return;

    const found = parentTable.engine?.findCellEngineByLabel(this.cellLabel);
    if (found instanceof TableCellEngine) {
      this._cellEngine = found;
      this._model = found.gridCalculator ?? undefined;
      return;
    }

    const ppm = this._getPpm();
    if (!isPositiveFiniteNumber(ppm)) return;

    const fallback = this._ensureFallbackCellEngine(ppm);
    this._model = fallback.gridCalculator ?? undefined;

    this._model ??= GridCalculatorEngine.create({
      width: 0, height: 0, columns: 1, gap: 0,
      paragraphStyle: {}, textStyle: {}, isFrame: true,
    }, ppm);

    this._model.data = {
      paddingTop: this._paddingTop,
      paddingRight: this._paddingRight,
      paddingBottom: this._paddingBottom,
      paddingLeft: this._paddingLeft,
      columns: 1,
      gap: 0,
      paragraphStyle: this._inheritStyle ?? {},
      textStyle: this._inheritStyle ?? {},
      width: this._width,
      height: this._height,
      isFrame: true,
    };
  }

  /**
   * 부모 테이블 요소를 반환한다.
   */
  private _getParentTableElement(): LayoutTableElement | null {
    let el: Element | null = this.parentElement;
    while (el) {
      if (el instanceof LayoutTableRowElement) {
        el = el.parentElement;
      } else if (el instanceof LayoutTableElement) {
        return el;
      } else {
        el = el.parentElement;
      }
    }
    return null;
  }

  /**
   * 과거 로직과의 호환을 위한 fallback cell engine.
   * 부모 TableEngine에서 셀 엔진을 찾지 못한 경우에만 사용.
   */
  private _ensureFallbackCellEngine(ppm: number): TableCellEngine {
    if (!this._cellEngine) {
      this._cellEngine = new TableCellEngine();
      this._cellEngine.setCellMetrics(this._x, this._y, this._width, this._height, this._cellLabel, this._cellLabels);
      this._cellEngine._gridCalculator = GridCalculatorEngine.create({
        width: 0, height: 0, columns: 1, gap: 0,
        paragraphStyle: {}, textStyle: {}, isFrame: true,
      }, ppm);
    }
    return this._cellEngine;
  }

  /**
   * 문서 요소에서 ppm을 가져온다.
   */
  private _getPpm(): number {
    let el: Element | null = this.parentElement;
    while (el) {
      if (el instanceof HTMLElement && 'ppm' in el) {
        return (el as unknown as { ppm: number }).ppm;
      }
      el = el.parentElement;
    }
    return resolveHostPpm(this, DEFAULT_PPM);
  }

  private _applyStyle(): void {
    if (!this.isConnected) return;

    const x = this._cellEngine?.x ?? this._x;
    const y = this._cellEngine?.y ?? this._y;
    const width = this._cellEngine?.width ?? this._width;
    const height = this._cellEngine?.height ?? this._height;

    let styleEl = this._shadowRoot.querySelector<HTMLStyleElement>(`style#${HOST_STYLE_ID}`);
    let needsInit = !styleEl
      || !styleEl.sheet
      || styleEl.sheet.cssRules.length === 0;

    if (needsInit) {
      if (styleEl) styleEl.remove();
      styleEl = document.createElement('style');
      styleEl.id = HOST_STYLE_ID;
      this._shadowRoot.appendChild(styleEl);
      if (!styleEl.sheet) throw new Error("stylesheet is not initialized");

      styleEl.sheet.insertRule(":host {}", 0);
      styleEl.sheet.insertRule(`@media screen { .type-label { position: absolute; top: 0; left: 0; padding: 0px 0px 0px 6px; color: #fff; font-family: "Wanted Sans Variable"; font-size: 12px; line-height: 1.3; pointer-events: auto; user-select: none; z-index: ${Z_INDEX_TYPE_LABEL}; display: none; white-space: nowrap; } }`, 1);
      styleEl.sheet.insertRule("@media screen { :host([selected]) .type-label { display: flex; align-items: center; gap: 4px; background: rgba(255, 0, 0, 0.85); } }", 2);
      styleEl.sheet.insertRule("@media screen { :host([hovered]) .type-label { display: flex; align-items: center; gap: 4px; background: rgba(74, 144, 217, 0.85); } }", 3);
      styleEl.sheet.insertRule("@media screen { .type-label .parent-btn { pointer-events: auto; cursor: pointer; padding: 1px 8px 3px 0px; user-select: none; opacity: 0.85; } }", 4);
      styleEl.sheet.insertRule("@media screen { .type-label .parent-btn:hover { opacity: 1; } }", 5);

      if (!this._shadowRoot.querySelector('slot')) {
        this._shadowRoot.appendChild(document.createElement('slot'));
      }

      if (!this._labelEl) {
        this._labelEl = document.createElement('div');
        this._labelEl.classList.add('type-label');
        const labelSpan = document.createElement('span');
        this._labelEl.appendChild(labelSpan);
        const parentBtn = document.createElement('span');
        parentBtn.classList.add('parent-btn');
        parentBtn.textContent = '▲';
        parentBtn.title = '상위 요소 선택';
        this._labelEl.appendChild(parentBtn);
        this._shadowRoot.appendChild(this._labelEl);
        this._updateLabelText();
        parentBtn.addEventListener('click', (e: MouseEvent) => {
          e.stopPropagation();
          this._selectParent();
        });
      }
    }

    const hostRule = styleEl!.sheet!.cssRules[0] as CSSStyleRule;
    const hostStyle: Partial<CSSStyleDeclaration> = {
      display: 'block',
      boxSizing: 'border-box',
      position: 'absolute',
      left: `${x}mm`,
      top: `${y}mm`,
      width: `${width}mm`,
      height: `${height}mm`,
    };
    Object.assign<CSSStyleDeclaration, Partial<CSSStyleDeclaration>>(hostRule.style, hostStyle);
    applyDomBackgroundPaint(hostRule.style, this, {
      colorName: this._backgroundColor,
      tint: this._backgroundTint,
      overprint: this._backgroundOverprint,
      channelOpacity: this._backgroundOpacity,
      geometryVisible: isPositiveFiniteNumber(width) && isPositiveFiniteNumber(height),
    });
    this._syncHostOverprintAttribute();
  }

  /**
   * 대각선 렌더링·호스트 오버프린트 동기화가 공유하는 픽셀 기하 SSOT를 계산한다.
   *
   * @param ppm - pixels-per-mm
   * @returns 유효한 대각선 픽셀 기하 또는 기하가 무효/오버플로우 시 `undefined`
   * @throws 없음
   */
  private _resolveDiagonalGeometry(
    ppm: number,
  ): { widthPxBorder: number; lengthPx: number; angleRad: number } | undefined {
    const widthPxBorder = computePositivePxFromMm(this._diagonalWidth, ppm);
    if (widthPxBorder === undefined) return undefined;
    const width = this._cellEngine?.width ?? this._width;
    const height = this._cellEngine?.height ?? this._height;
    const widthPx = width * ppm;
    const heightPx = height * ppm;
    if (!isPositiveFiniteNumber(widthPx) || !isPositiveFiniteNumber(heightPx)) return undefined;
    const lengthPx = Math.sqrt(widthPx * widthPx + heightPx * heightPx);
    if (!isPositiveFiniteNumber(lengthPx)) return undefined;
    return { widthPxBorder, lengthPx, angleRad: Math.atan2(heightPx, widthPx) };
  }

  private _syncHostOverprintAttribute(): void {
    const ppm = this._getPpm();
    const hasLayoutBox = this.isConnected || this._cellEngine !== undefined;
    const width = this._cellEngine?.width ?? this._width;
    const height = this._cellEngine?.height ?? this._height;
    const bgGeometryVisible =
      !hasLayoutBox ||
      (isPositiveFiniteNumber(width) && isPositiveFiniteNumber(height));
    const bgPaint = resolveDomSurfacePaint(this, {
      kind: 'shape-fill',
      colorName: this._backgroundColor,
      tint: this._backgroundTint,
      overprint: this._backgroundOverprint,
      channelOpacity: this._backgroundOpacity,
      geometryVisible: bgGeometryVisible,
    });
    const diagPaint = resolveDomSurfacePaint(this, {
      kind: 'shape-stroke',
      colorName: this._diagonalColor,
      tint: this._diagonalTint,
      overprint: this._diagonalOverprint,
      strokeWidthMm: this._diagonalWidth,
      ppm,
      geometryVisible:
        Boolean(this._diagonals?.length) &&
        (!hasLayoutBox || this._resolveDiagonalGeometry(ppm) !== undefined),
    });
    syncDomOverprintAttr(this, resolveHostOverprintActive([bgPaint, diagPaint]));
  }

  private _renderDiagonals(): void {
    for (const el of this._diagonalEls) el.remove();
    this._diagonalEls = [];

    if (!this._diagonals || this._diagonals.length === 0) return;

    if (!this._diagonalColor || isSkippableShapePaintColorName(this._diagonalColor)) return;

    const ppm = this._getPpm();
    const geom = this._resolveDiagonalGeometry(ppm);
    if (!geom) return;

    const cssColor = resolveShapePaintCssColor(this._diagonalColor, this._diagonalTint);
    if (!cssColor || cssColor === 'transparent') return;

    const { widthPxBorder, lengthPx, angleRad } = geom;
    const diagPaint = resolveDomSurfacePaint(this, {
      kind: 'shape-stroke',
      colorName: this._diagonalColor,
      tint: this._diagonalTint,
      overprint: this._diagonalOverprint,
      strokeWidthMm: this._diagonalWidth,
      ppm,
      geometryVisible: geom !== undefined,
      preResolvedCssColor: cssColor,
    });

    for (const dir of this._diagonals) {
      const div = document.createElement('div');
      div.classList.add('diagonal');
      syncDomOverprintAttr(div, diagPaint.overprintActive);
      div.style.position = 'absolute';
      div.style.pointerEvents = 'none';
      div.style.zIndex = String(Z_INDEX_TABLE_DIAGONAL);

      if (dir === 'tl-br') {
        div.style.width = `${lengthPx}px`;
        div.style.height = `${widthPxBorder}px`;
        div.style.left = '0';
        div.style.top = '0';
        div.style.transformOrigin = 'top left';
        div.style.transform = `rotate(${angleRad}rad)`;
        div.style.backgroundColor = cssColor;
      } else {
        div.style.width = `${lengthPx}px`;
        div.style.height = `${widthPxBorder}px`;
        div.style.right = '0';
        div.style.top = '0';
        div.style.transformOrigin = 'top right';
        div.style.transform = `rotate(-${angleRad}rad)`;
        div.style.backgroundColor = cssColor;
      }

      this._shadowRoot.appendChild(div);
      this._diagonalEls.push(div);
    }
  }

  /**
   * 셀 border가 선언되지 않은 면에 빨간 점선 placeholder border를 렌더링한다.
   *
   * - 위쪽, 왼쪽: 항상 표시 (해당 면 border 없을 때)
    * - 오른쪽: 셀이 논리적으로 마지막 열에 닿을 때만 (해당 면 border 없을 때)
    * - 아랫쪽: 셀이 논리적으로 마지막 행에 닿을 때만 (해당 면 border 없을 때)
    *
    * 레이아웃에 영향을 주지 않도록 shadow DOM 내부에 div 요소로 점선을 그린다.
    */
  private _renderPlaceholderBorder(): void {
    if (!this.isConnected) {
      this._guideSvgEl?.replaceChildren();
      return;
    }

    const ppm = this._getPpm();
    const width = this._cellEngine?.width ?? this._width;
    const height = this._cellEngine?.height ?? this._height;
    const widthPx = width * ppm;
    const heightPx = height * ppm;
    if (!isPositiveFiniteNumber(widthPx) || !isPositiveFiniteNumber(heightPx)) {
      this._guideSvgEl?.replaceChildren();
      return;
    }

    const isReparentTarget = this.hasAttribute('reparent-target');
    const isSelected = this.hasAttribute('selected');
    const isHovered = this.hasAttribute('hovered');

    if (isReparentTarget || isSelected || isHovered) {
      const svg = ensureOverlaySvg(this._shadowRoot, 'data-cell-guide', Z_INDEX_TABLE_BORDER);
      this._guideSvgEl = svg;
      configureOverlaySvgBox(svg, widthPx, heightPx, true);
      const stroke = isReparentTarget ? '#ff9800' : isSelected ? 'red' : '#4a90d9';
      const strokeWidth = isReparentTarget ? 2 : 1;
      const inset = strokeWidth / 2;
      svg.replaceChildren(createSvgRect({
        x: inset,
        y: inset,
        width: Math.max(0, widthPx - strokeWidth),
        height: Math.max(0, heightPx - strokeWidth),
        stroke,
        strokeWidth,
        nonScalingStroke: true,
      }));
      return;
    }

    if (!this.editManager?.showPlaceholderBorders || this._cellLabels.length === 0) {
      this._guideSvgEl?.replaceChildren();
      return;
    }

    const parentTable = this._getParentTableElement();
    const grid = parentTable?.gridResolution;
    if (!grid) {
      this._guideSvgEl?.replaceChildren();
      return;
    }

    const maxRow = this._getMaxLogicalRow();
    const maxCol = this._getMaxLogicalCol();
    const isLastRow = maxRow >= grid.rowCount - 1;
    const isLastCol = maxCol >= grid.colCount - 1;

    const guideColor = '#aaaaaa';
    const dasharray = '4 3';
    const shapes: SVGElement[] = [];

    const topFace = this._queryFace('top');
    if (!topFace || !isPositiveFiniteNumber(topFace.width)) {
      shapes.push(createSvgLine({
        x1: 0,
        y1: 0.5,
        x2: widthPx,
        y2: 0.5,
        stroke: guideColor,
        strokeWidth: 1,
        dasharray,
        nonScalingStroke: true,
      }));
    }
    const leftFace = this._queryFace('left');
    if (!leftFace || !isPositiveFiniteNumber(leftFace.width)) {
      shapes.push(createSvgLine({
        x1: 0.5,
        y1: 0,
        x2: 0.5,
        y2: heightPx,
        stroke: guideColor,
        strokeWidth: 1,
        dasharray,
        nonScalingStroke: true,
      }));
    }
    const rightFace = this._queryFace('right');
    if (isLastCol && (!rightFace || !isPositiveFiniteNumber(rightFace.width))) {
      const x = Math.max(0.5, widthPx - 0.5);
      shapes.push(createSvgLine({
        x1: x,
        y1: 0,
        x2: x,
        y2: heightPx,
        stroke: guideColor,
        strokeWidth: 1,
        dasharray,
        nonScalingStroke: true,
      }));
    }
    const bottomFace = this._queryFace('bottom');
    if (isLastRow && (!bottomFace || !isPositiveFiniteNumber(bottomFace.width))) {
      const y = Math.max(0.5, heightPx - 0.5);
      shapes.push(createSvgLine({
        x1: 0,
        y1: y,
        x2: widthPx,
        y2: y,
        stroke: guideColor,
        strokeWidth: 1,
        dasharray,
        nonScalingStroke: true,
      }));
    }

    if (shapes.length === 0) {
      this._guideSvgEl?.replaceChildren();
      return;
    }

    const svg = ensureOverlaySvg(this._shadowRoot, 'data-cell-guide', Z_INDEX_TABLE_BORDER);
    this._guideSvgEl = svg;
    configureOverlaySvgBox(svg, widthPx, heightPx, true);
    svg.replaceChildren(...shapes);
  }

  /**
   * 부모 테이블 요소를 반환한다.
   * 순환 의존성을 피하기 위해 `instanceof` 대신 `gridResolution` getter로 판별한다.
   */


  /**
   * `_cellLabels`에서 이 셀이 커버하는 최대 논리 행 인덱스를 추출한다.
   *
   * @returns 최대 논리 행 인덱스 (0-based). 라벨이 없으면 0
   */
  private _getMaxLogicalRow(): number {
    let maxRow = 0;
    for (const label of this._cellLabels) {
      const match = /^([A-Z]+)(\d+)$/.exec(label);
      if (!match) continue;
      const rowPart = match[1];
      let rowIdx = 0;
      for (let i = 0; i < rowPart.length; i++) {
        rowIdx = rowIdx * 26 + (rowPart.charCodeAt(i) - 64);
      }
      rowIdx -= 1;
      if (rowIdx > maxRow) maxRow = rowIdx;
    }
    return maxRow;
  }

  /**
   * `_cellLabels`에서 이 셀이 커버하는 최대 논리 열 인덱스를 추출한다.
   *
   * @returns 최대 논리 열 인덱스 (0-based). 라벨이 없으면 0
   */
  private _getMaxLogicalCol(): number {
    let maxCol = 0;
    for (const label of this._cellLabels) {
      const match = /^([A-Z]+)(\d+)$/.exec(label);
      if (!match) continue;
      const colIdx = parseInt(match[2], 10) - 1;
      if (colIdx > maxCol) maxCol = colIdx;
    }
    return maxCol;
  }

  private _propagateInheritStyle(): void {
    if (!this._inheritStyle) return;
    const width = this._cellEngine?.width ?? this._width;
    const height = this._cellEngine?.height ?? this._height;
    const childInherit: InheritStyle = {
      ...this._inheritStyle,
      parentWidth: width - this._paddingLeft - this._paddingRight,
      parentHeight: height - this._paddingTop - this._paddingBottom,
      paddingTop: this._paddingTop,
      paddingRight: this._paddingRight,
      paddingBottom: this._paddingBottom,
      paddingLeft: this._paddingLeft,
    };
    for (const child of this.items) {
      child.inheritStyle = childInherit;
    }
  }

  /**
   * 셀에 새로운 자식 프레임 데이터를 추가한다.
   *
   * 실제 DOM 생성은 `_appendChildData`가 담당하고, 이 메서드는
   * `layout()` + `render()`를 호출하여 엔진을 재구축한다.
   * `data` setter를 재진입하지 않으므로
   * `set data` → `_appendChildData` → `appendChildData` → `set data` 무한 재귀가
   * 발생하지 않는다 (`frame.element.ts`와 동일한 패턴).
   *
   * @param child - 추가할 프레임 데이터
   * @returns 생성된 `LayoutFrameElement`
   * @example
   *   const newFrame = td.appendChildData({ type: 'frame', /* ... *\/ });
   *   // newFrame는 셀의 마지막 자식으로 렌더링된다
   */
  appendChildData(child: FrameData): LayoutFrameElement {
    const wasEmpty = this.items.length === 0;
    this._appendChildData(child);
    this.layout();
    void this.render();
    const newFrame = this.items[this.items.length - 1] as LayoutFrameElement;
    if (wasEmpty) {
      const manager = this.editManager;
      if (manager && manager.selectedLayouts.includes(this)) {
        manager.clearLayoutSelection(false);
        manager.selectLayout(newFrame);
      }
    }
    return newFrame;
  }

  /**
   * 데이터 기반 자식 frame 삭제.
   *
   * @param id - 삭제할 frame의 id
   */
  removeChildData(id: string): void {
    const child = this.items.find(e => e.id === id);
    if (!child) return;
    Element.prototype.remove.call(child);
    this.layout();
    void this.render();
  }

  /**
   * DOM에서 제거될 때 부모 TR의 data를 재설정하여 엔진을 갱신한다.
   */
  remove(): void {
    const parent = this.parentElement;
    if (parent && 'removeChildData' in parent && this.id) {
      (parent as unknown as { removeChildData: (id: string) => void }).removeChildData(this.id);
    } else {
      super.remove();
    }
  }

  /**
   * 자식 프레임 DOM 요소를 생성하여 셀에 직접 추가한다.
   *
   * `data` setter를 거치지 않고 DOM만 조작하므로 재귀가 발생하지 않는다.
   * `data` setter의 자식 조정(reconcile) 루프와 `appendChildData` 양쪽에서 호출된다.
   *
   * @param child - 생성할 프레임 데이터
   */
  private _appendChildData(child: FrameData): void {
    const frameEl = document.createElement('x-layout-frame') as LayoutFrameElement;
    frameEl.data = child;
    this.appendChild(frameEl);
  }

  get editManager(): EditManager | null {
    let el: Element | null = this.parentElement;
    while (el) {
      if (el instanceof LayoutPageElement) return el.editManager;
      el = el.parentElement;
    }
    return null;
  }

  get type(): 'td' { return 'td'; }

  get absLeft(): number {
    const parent = this.parentElement as unknown as { absLeft?: number } | null;
    return (parent?.absLeft ?? 0) + (this._cellEngine?.x ?? this._x);
  }

  get absTop(): number {
    const parent = this.parentElement as unknown as { absTop?: number } | null;
    return (parent?.absTop ?? 0) + (this._cellEngine?.y ?? this._y);
  }

  get absWidth(): number {
    return this._cellEngine?.width ?? this._width;
  }

  get absHeight(): number {
    return this._cellEngine?.height ?? this._height;
  }

  get model(): GridCalculatorEngine | undefined {
    return this._cellEngine?.gridCalculator ?? this._model;
  }

  get engine(): TableCellEngine | undefined {
    return this._cellEngine;
  }

  get contentType(): 'frame' | 'text-frame' | 'image' | 'table' | undefined {
    const child = this.items[0];
    if (!child) return undefined;
    return child.contentType ?? undefined;
  }

  get contentElement(): LayoutFrameElement | LayoutTextFrameElement | LayoutImageElement | LayoutTableElement | null {
    const child = this.items[0];
    if (!child) return null;
    if (child instanceof LayoutFrameElement) return child.contentElement;
    return child as LayoutTextFrameElement | LayoutImageElement | LayoutTableElement;
  }

  get items(): LayoutFrameElement[] {
    return Array.from(this.children).filter(
      (c): c is LayoutFrameElement => c instanceof LayoutFrameElement,
    );
  }

  private _selectParent(): void {
    const manager = this.editManager;
    if (!manager) return;
    let parent: HTMLElement | null = this.parentElement;
    while (parent && !(parent instanceof LayoutFrameElement)) {
      parent = parent.parentElement;
    }
    if (!parent || !(parent instanceof LayoutFrameElement)) return;
    manager.clearLayoutSelection(false);
    manager.selectLayout(parent);
    this._onLayoutMouseEnter();
  }

  private _updateLabelText(): void {
    if (!this._labelEl) return;
    const isEmpty = this.items.length === 0;
    const text = isEmpty ? '빈 셀' : '';
    const span = this._labelEl.firstElementChild as HTMLSpanElement | null;
    if (span && span.textContent !== text) {
      span.textContent = text;
    }
    this._labelEl.style.display = isEmpty ? '' : 'none';
  }

  private _onLayoutMouseEnter = (): void => {
    if (this.locked) return;
    const manager = this.editManager;
    if (!manager) return;
    if (manager._isDraggingLayout() || manager._isResizingLayout()) return;
    if (manager._isInsertDragging()) return;
    if (this.hasAttribute('selected')) {
      manager._clearHoveredElement();
      return;
    }
    manager._setHoveredElement(this);
  };

  private _onLayoutMouseLeave = (): void => {
    const manager = this.editManager;
    if (manager) {
      manager._clearHoveredElement(this);
    } else {
      this.removeAttribute('hovered');
    }
  };
}

customElements.define('x-layout-td', LayoutTableCellElement);