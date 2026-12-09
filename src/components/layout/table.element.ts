import {
  TableData,
  TableRowData,
  TableBorders,
  TableRowSizingMode,
  BorderFace,
  InheritStyle,
} from "@/types";
import {
  GridResolution,
  TableEngine,
  computeTargetMinRowHeight,
  inverseRotateDelta,
  buildTableFootnoteGlyphAreas,
  getTableFootnoteBlockHitFromPoint,
  footnoteDisplayOffsetToNoteOffset,
  type BorderSegment,
  type FrameBuildContext,
} from "@/engine";
import { ColorRegistry, FontLoader } from "@/resource";
import { Z_INDEX_TABLE_BORDER, Z_INDEX_TABLE_RESIZE, Z_INDEX_TABLE_SELECTION, MIN_TABLE_COL_WIDTH, MIN_TABLE_ROW_HEIGHT, DEFAULT_PPM, DEFAULT_FONT_SIZE } from "@/constants";
import {
  genUUID,
  ensureOverlaySvg,
  configureOverlaySvgBox,
  createSvgLine,
  strokeDasharrayForBorderStyle,
  resolveCssColorName,
  resolveTextFramePpm,
} from "@/utils";
import { EditManager } from "@/edit/edit-manager";
import { TableKeyboardController } from "@/edit/table-keyboard-controller";
import { TableStructureEditor } from "@/edit/table-structure-editor";
import { LayoutPageElement } from "./page.element";
import { LayoutFrameElement } from "./frame.element";
import { LayoutTableRowElement } from "./tr.element";
import { LayoutTableCellElement } from "./td.element";
import { TableCellEngine } from "@/engine";

interface TableResizeState {
  isResizing: boolean;
  handle: string | null;
  moved: boolean;
  startMouseX: number;
  startMouseY: number;
  startColWidths: number[];
  startRowHeights: number[];
  startConfiguredRowHeights: number[];
  lastClientX: number;
  lastClientY: number;
  rafId: number | null;
}

const HIT_WIDTH = 8;
const HOST_STYLE_ID = '__layout_host_style__';

/**
 * 테이블 요소. `<x-layout-table>` 커스텀 엘리먼트.
 *
 * frame의 콘텐츠 타입으로, 부모 frame의 콘텐츠 영역을 가득 채우며
 * 내부를 colWidths × 행 높이 그리드로 분할한다.
 * 보더 레이어를 shadow root에 렌더링하고, 자식 TR/TD에 메트릭을 부여한다.
 */
export class LayoutTableElement extends HTMLElement {
  private _shadowRoot: ShadowRoot;
  private _engine?: TableEngine;

  private _borderSvgEl: SVGSVGElement | null = null;

  private _colWidths?: number | number[];
  private _borders?: TableBorders;
  private _rowSizing?: TableRowSizingMode;
  private _headerRowCount?: number;
  private _footerRowCount?: number;

  _rebuildingChildren = false;

  get rows(): TableRowData[] { return this.items.map(e => e.data); }

  private _inheritStyle?: InheritStyle;

  private _gridResolution?: GridResolution;

  private _resolvedColWidths: number[] = [];

  private _resizeHandleLayerEl: HTMLDivElement | null = null;
  private _resizeHandleEls: HTMLDivElement[] = [];
  private _resizeState: TableResizeState | null = null;
  private _resizeListenerRegistered: boolean = false;
  private _syncingParentAutoHeight: boolean = false;
  private _keyboardController: TableKeyboardController | null = null;
  private _structureEditor: TableStructureEditor | null = null;
  private _selectionLayerEl: HTMLDivElement | null = null;
  private _selectionCircleMap: Map<string, HTMLDivElement> = new Map();

  constructor() {
    super();
    this._shadowRoot = this.attachShadow({ mode: "open" });
  }

  connectedCallback(): void {
    this.layout();
    const editManager = this.editManager;
    if (editManager) {
      editManager.addEventListener('modeChange', this._onModeChange);
      this._activateKeyboardEditing();
      if (editManager.layoutEditMode) {
        this._activateTableEditing();
      }
    }
  }

  disconnectedCallback(): void {
    const editManager = this.editManager;
    if (editManager) {
      editManager.removeEventListener('modeChange', this._onModeChange);
    }
    this._deactivateKeyboardEditing();
    this._deactivateTableEditing();
  }

  /**
   * 이 테이블에 연결된 TableEngine 인스턴스를 반환한다.
   *
   * @returns TableEngine 인스턴스. 연결 전이면 undefined.
   */
  get engine(): TableEngine | undefined { return this._engine; }

  private _onModeChange = (event: { mode?: { layoutEditMode?: boolean } }): void => {
    const mode = event?.mode;
    if (mode?.layoutEditMode) {
      this._activateTableEditing();
    } else {
      this._deactivateTableEditing();
    }
  };

  private _activateKeyboardEditing(): void {
    const editManager = this.editManager;
    if (!editManager) return;
    if (!this._structureEditor) {
      this._structureEditor = new TableStructureEditor(this, editManager);
    }
    if (!this._keyboardController) {
      this._keyboardController = new TableKeyboardController(this, editManager, this._structureEditor);
    }
    this._keyboardController.activate();
    this.setAttribute('tabindex', '-1');
    document.addEventListener('keydown', this._onTableKeyDown, true);
  }

  private _deactivateKeyboardEditing(): void {
    document.removeEventListener('keydown', this._onTableKeyDown, true);
    this._keyboardController?.deactivate();
    this.removeAttribute('tabindex');
  }

  static get observedAttributes(): readonly string[] {
    return [];
  }

  attributeChangedCallback(
    _name: string,
    _oldVal: string | null,
    _newVal: string | null,
  ): void {
  }

  get data(): TableData {
    if (this._engine) return this._engine.extractData;
    return this._rawData();
  }

  _rawData(): TableData {
    const result: TableData = {
      type: 'table',
      children: this.items.map(e => e._rawData()),
    };
    if (this.id) result.id = this.id;
    if (this._colWidths !== undefined) result.colWidths = this._colWidths;
    if (this._borders) result.borders = this._borders;
    if (this._rowSizing === 'natural') result.rowSizing = 'natural';
    if (this._headerRowCount && this._headerRowCount > 0) result.headerRowCount = this._headerRowCount;
    if (this._footerRowCount && this._footerRowCount > 0) result.footerRowCount = this._footerRowCount;
    return result;
  }

  set data(data: TableData) {
    if (!data.id) data = { ...data, id: genUUID() };
    if (data.id !== undefined) this.id = data.id;
      this._colWidths = data.colWidths;
      this._borders = data.borders;
      this._rowSizing = data.rowSizing;
      this._headerRowCount = data.headerRowCount;
      this._footerRowCount = data.footerRowCount;

      const wasRebuilding = this._rebuildingChildren;
      this._rebuildingChildren = true;
      try {
      this._layoutStructure();

      const existingChildren = this.items;
      const existingById = new Map<string, LayoutTableRowElement>();
      for (const child of existingChildren) {
        if (child.id) existingById.set(child.id, child);
      }

      const rowsData = data.children ?? [];
      const usedIds = new Set<string>();
      for (let i = 0; i < rowsData.length; i++) {
        const rowData = rowsData[i];
        const rowId = rowData.id;

        if (rowId && existingById.has(rowId)) {
          const existingEl = existingById.get(rowId)!;
          usedIds.add(rowId);
          existingEl.data = rowData;
          if (existingEl !== this.children[i]) {
            this.appendChild(existingEl);
          }
        } else {
          this._appendChildData(rowData);
          if (rowId) usedIds.add(rowId);
        }
      }

      for (const child of existingChildren) {
        if (child.id && !usedIds.has(child.id)) {
          Element.prototype.remove.call(child);
        }
      }
      } finally {
        this._rebuildingChildren = wasRebuilding;
      }

      if (!wasRebuilding) {
        this.layout();
        // 구조 편집기(table-structure-editor)와 동일한 동기 render 경로로 정합화 —
        // rAF 지연 시 1프레임 stale 시각 + 외부 읽기 경합이 발생한다.
        void this.render();
      }
  }

  get colWidths(): number | number[] | undefined { return this._colWidths; }
  set colWidths(value: number | number[] | undefined) {
    this._colWidths = value;
    if (this.isConnected) {
      if (this._engine) { this._engine.childrenData = this.items.map(e => e._rawData()); this._engine.layout(); }
      this.layout();
      void this.render();
    }
  }

  get borders(): TableBorders | undefined { return this._borders; }
  set borders(value: TableBorders | undefined) {
    this._borders = value;
    if (this.isConnected) {
      if (this._engine) { this._engine.childrenData = this.items.map(e => e._rawData()); this._engine.layout(); }
      this.layout();
      void this.render();
    }
  }

  get gridResolution(): GridResolution | undefined {
    return this._gridResolution;
  }

  get resolvedColWidths(): number[] {
    return this._resolvedColWidths;
  }

  get keyboardController(): TableKeyboardController | null {
    return this._keyboardController;
  }

  get structureEditor(): TableStructureEditor | null {
    return this._structureEditor;
  }

  get inheritStyle(): InheritStyle | undefined {
    return this._inheritStyle;
  }

  set inheritStyle(style: InheritStyle | undefined) {
    this._inheritStyle = style;
    if (this.isConnected) this._propagateInheritStyle();
  }

  layout(): void {
    if (!this.isConnected) return;
    this._layoutStructure();
    this._applyStyle();
    this._renderBorder();
    this._renderResizeHandles();
    this._propagateInheritStyle();
    for (const tr of this.items) {
      tr.layout();
    }
    if (this._engine) {
      for (const row of this._engine.rowEngines) {
        for (const cell of row.cellEngines) {
          if (cell.frameEngine) {
            this._engine.layoutCellTextFrames(cell.frameEngine);
          }
        }
      }
    }
    if (this._keyboardController?.selection) {
      this._renderSelectionOverlay(this._keyboardController.selection);
    }
  }

  async render(): Promise<void> {
    if (!this.isConnected) return;
    for (const tr of this.items) {
      await tr.render();
    }
    this._renderFootnoteAreas();
  }

  /**
   * 프레임 하단 각주 스트림(플랜 rev2 WU-F5)을 화면에 표시한다.
   *
   * 엔진 글자 기하 단일 소스(`buildTableFootnoteGlyphAreas`)를 소비해 rule +
   * glyph span을 프레임 콘텐츠 박스 기준으로 배치한다(텍스트 프레임 각주 렌더와
   * 동일 형태). 콘텐츠 박스 원점 오프셋은 엔진 데이터
   * (`tableFootnoteArea.frameContentOffsetMm`)로 단일 소스다. 스팬 클릭은 인컨텍스트
   * 노트 편집에 진입한다(WU-F9 — `focusNote`); 세션 구성 불가(엔진/매니저·히트 부재)면
   * `footnote-click`(composed) 폴백으로 다이얼로그 경로가 이어받는다.
   */
  private _renderFootnoteAreas(): void {
    const host = this.shadowRoot ?? this;
    for (const old of Array.from(host.querySelectorAll(':scope > div[data-table-footnote-area]'))) {
      old.remove();
    }
    const engine = this._engine;
    const areaData = engine?.tableFootnoteArea;
    if (engine === undefined || areaData === undefined) return;
    const areas = buildTableFootnoteGlyphAreas(engine);
    if (areas.length === 0) return;
    const padLeftMm = areaData.frameContentOffsetMm.left;
    const padTopMm = areaData.frameContentOffsetMm.top;

    const fnStyles = areaData.metricsEngine.resolveFootnoteEffectiveStyles();
    const fnEffText = fnStyles.textStyle;
    const defaultFs = fnEffText.fontSize ?? areaData.metricsEngine.effectiveTextStyle.fontSize ?? DEFAULT_FONT_SIZE;
    const defaultColor = fnEffText.color ?? '';
    const defaultWeight = fnEffText.fontWeight ?? 400;
    const defaultStyle = fnEffText.fontStyle ?? '';
    const defaultFamilyName = fnEffText.fontFamily ?? '';
    const defaultFamily = defaultFamilyName !== '' ? FontLoader.getInstance().getFontFamily(defaultFamilyName) : '';
    const defaultLetterSpacing = fnEffText.letterSpacing ?? 0;
    const defaultWidthRatio = fnEffText.widthRatio ?? 1;

    for (const gArea of areas) {
      if (gArea.rule !== null) {
        const ruleEl = document.createElement('div');
        ruleEl.dataset.tableFootnoteArea = 'rule';
        ruleEl.style.position = 'absolute';
        ruleEl.style.left = `${padLeftMm + gArea.rule.xMm}mm`;
        ruleEl.style.top = `${padTopMm + gArea.rule.yMm}mm`;
        ruleEl.style.width = `${gArea.rule.widthMm}mm`;
        ruleEl.style.borderTop = `${gArea.rule.weightMm}mm ${gArea.rule.style} ${resolveCssColorName(gArea.rule.colorName)}`;
        ruleEl.style.pointerEvents = 'none';
        host.appendChild(ruleEl);
      }
      for (const gBlock of gArea.blocks) {
        const blkEl = document.createElement('div');
        blkEl.dataset.tableFootnoteArea = gBlock.footnoteId;
        blkEl.style.position = 'absolute';
        blkEl.style.left = `${padLeftMm + gArea.colLeftMm}mm`;
        blkEl.style.width = `${gArea.colWidthMm}mm`;
        blkEl.style.height = `${Math.max(1, gBlock.glyphs.reduce((h, g) => Math.max(h, g.yMm + g.fontSizeMm), 0) - gBlock.yMm)}mm`;
        blkEl.style.top = `${padTopMm + gBlock.yMm}mm`;
        blkEl.style.pointerEvents = 'auto';
        blkEl.style.cursor = 'pointer';
        blkEl.addEventListener('click', (ev: MouseEvent) => {
          ev.stopPropagation();
          const engineNow = this._engine;
          const manager = this.editManager;
          const editMode = manager !== null && manager.textEditMode;
          const hit = engineNow !== undefined && manager !== null
            ? this._resolveNoteStreamHit(engineNow, manager, gBlock.footnoteId, ev)
            : undefined;
          if (!editMode || manager === null || hit === undefined) {
            // 비-편집 모드 폴백(텍스트 프레임 밴드 콘텐츠와 동일 위계) — 다이얼로그
            // 경로. hit이 확정되면 noteOffset을 함께 실어 호스트 재진입(히스토리 등)이
            // 자본 없이 이어받을 수 있다(하위호환 확장 detail).
            this.dispatchEvent(
              new CustomEvent('footnote-click', {
                bubbles: true,
                composed: true,
                detail: {
                  footnoteId: gBlock.footnoteId,
                  ...(hit !== undefined && {
                    displayOffset: hit.displayOffset,
                    noteOffset: hit.noteOffset,
                  }),
                },
              }),
            );
            return;
          }
          manager.focusNote(gBlock.footnoteId, hit.noteOffset, this);
        });
        for (const glyph of gBlock.glyphs) {
          const ist = glyph.inlineStyle;
          const span = document.createElement('span');
          span.style.position = 'absolute';
          span.style.left = `${glyph.xMm}mm`;
          span.style.top = `${glyph.yMm - gBlock.yMm}mm`;
          const fs = ist?.fontSize ?? defaultFs;
          span.style.fontSize = `${fs}mm`;
          span.style.lineHeight = '1';
          const colName = ist?.color ?? defaultColor;
          span.style.color = resolveCssColorName(colName);
          const familyName = ist?.fontFamily ?? defaultFamilyName;
          const family = familyName !== '' ? FontLoader.getInstance().getFontFamily(familyName) : defaultFamily;
          if (family !== '') span.style.fontFamily = family;
          const weight = ist?.fontWeight ?? defaultWeight;
          if (weight !== 400) span.style.fontWeight = String(weight);
          const fontStyle = ist?.fontStyle ?? defaultStyle;
          if (fontStyle !== '') span.style.fontStyle = fontStyle;
          const letterSpacing = (ist?.letterSpacing ?? defaultLetterSpacing) * fs;
          if (letterSpacing !== 0) {
            span.style.letterSpacing = `${letterSpacing}mm`;
            span.style.marginRight = `-${letterSpacing}mm`;
          }
          const widthRatio = ist?.widthRatio ?? defaultWidthRatio;
          const spanInner = widthRatio !== 1
            ? (() => {
                const inner = document.createElement('span');
                inner.style.display = 'inline-block';
                inner.style.transformOrigin = 'left center';
                inner.style.transform = `scaleX(${widthRatio * 0.88})`;
                span.appendChild(inner);
                return inner;
              })()
            : span;
          spanInner.textContent = glyph.char;
          blkEl.appendChild(span);
        }
        host.appendChild(blkEl);
      }
    }
  }

  /**
   * 표 각주 스트림 블록 클릭 지점을 note-논리 오프셋으로 매핑한다 — 텍스트 프레임
   * `_resolveNoteHit`와 동일 계약(히트 불일치·prefix 부재 폴백 undefined). 스트림
   * glyph 좌표는 프레임 콘텐츠 박스 기준이라 엔진의 원점 오프셋으로 환산한다.
   */
  private _resolveNoteStreamHit(
    engine: TableEngine,
    manager: EditManager,
    footnoteId: string,
    ev: MouseEvent,
  ): { displayOffset: number; noteOffset: number } | undefined {
    const prefix = engine.tableFootnoteArea?.notePrefixes.get(footnoteId);
    if (prefix === undefined) return undefined;
    const offset = engine.tableFootnoteArea?.frameContentOffsetMm ?? { left: 0, top: 0 };
    const rect = this.getBoundingClientRect();
    const ppm = resolveTextFramePpm(this);
    const scale = manager.scale || 1;
    const mmX = Math.max(0, (ev.clientX - rect.left) / (scale * ppm) - offset.left);
    const mmY = Math.max(0, (ev.clientY - rect.top) / (scale * ppm) - offset.top);
    const hit = getTableFootnoteBlockHitFromPoint(engine, mmX, mmY);
    if (hit === undefined || hit.footnoteId !== footnoteId) return undefined;
    // hit.displayOffset은 이 조각 체인 로컬(0 기원) — 체인 앞 조각 블록의 문자 수
    // (체인 베이스)를 더해 note 절대 표시 오프셋으로 맞춘다(연속 블록 클릭 공식).
    const displayOffset = manager.getFootnoteChainDisplayBase(footnoteId, this) + hit.displayOffset;
    return {
      displayOffset,
      noteOffset: footnoteDisplayOffsetToNoteOffset(displayOffset, prefix.noteNumberText, prefix.separator),
    };
  }

  private _layoutStructure(): void {
    if (!this.isConnected) return;

    const parentFrame = this.parentElement;
    if (!(parentFrame instanceof LayoutFrameElement)) {
      this._gridResolution = undefined;
      return;
    }

    const contentWidth = parentFrame.absWidth
      - (parentFrame.paddingLeft ?? 0) - (parentFrame.paddingRight ?? 0);

    const parentFrameEngine = parentFrame.engine;
    if (!parentFrameEngine) {
      this._gridResolution = undefined;
      return;
    }

    const existing = parentFrameEngine.childEngines.find(e => e instanceof TableEngine);
    if (existing) {
      this._engine = existing;
    }

    const tableData: TableData = {
      type: 'table',
      id: this.id || undefined,
      colWidths: this._colWidths,
      borders: this._borders,
      ...(this._rowSizing === 'natural' ? { rowSizing: 'natural' as const } : {}),
      ...(this._headerRowCount && this._headerRowCount > 0 ? { headerRowCount: this._headerRowCount } : {}),
      ...(this._footerRowCount && this._footerRowCount > 0 ? { footerRowCount: this._footerRowCount } : {}),
    };

    if (!this._engine) {
      this._engine = TableEngine.create(tableData, parentFrameEngine);
      parentFrameEngine.childEngines = [...parentFrameEngine.childEngines, this._engine];
    } else {
      this._engine.data = tableData;
    }
    this._engine.childrenData = this.items.map(e => e._rawData());
    this._engine.layout();

    // Engine-first: engine.layout()이 row/cell 엔진을 재구축한 후,
    // 셀 내부 프레임 엔진도 재구축하여 extractData가 항상 최신 상태를 반영하도록 한다.
    // TableStructureEditor (merge/unmerge/insert/delete) 등의 구조 변경 후에도
    // 이 호출을 통해 TableCellEngine.frameEngine이 올바른 FrameData와 연결된다.
    const ctx: FrameBuildContext = {
      prevContentEnginesByFrameId: new Map(),
      prevCellFrameEnginesById: this._engine.collectPrevCellFrameEngines(),
      newEnginesCreated: false,
    };
    this._engine.buildCellFrameEngines(parentFrameEngine, ctx);
    if (!this._syncingParentAutoHeight && parentFrameEngine.syncAutoHeightFromTable(this._engine)) {
      this._syncAutoHeightParentFrame(parentFrame);
    }

    this._gridResolution = this._engine.gridResolution ?? undefined;
    this._resolvedColWidths = this._gridResolution?.colWidths ?? [];
    if (this._engine.isOverset) {
      this.setAttribute('data-overset', 'true');
    } else {
      this.removeAttribute('data-overset');
    }
    (parentFrame as unknown as { refreshThreadPorts?: () => void }).refreshThreadPorts?.();

    // 계산된 rowHeights/colWidths를 원본 데이터에 write-back하여
    // 이후 layout(부모 frame 리사이즈 등)에서 리사이즈된 값이 입력으로 사용되도록 한다.
    // 리사이즈 핸들 드래그 중에는 핸들러가 직접 _colWidths/TR.height를
    // 관리하므로 write-back하지 않는다.
    if (this._gridResolution && !this._resizeState) {
      const resolvedRowHeights = this._gridResolution.rowHeights;
      const trEls = this.items;
      for (let r = 0; r < trEls.length && r < resolvedRowHeights.length; r++) {
        const trEl = trEls[r];
        if (trEl && trEl.height !== resolvedRowHeights[r]) {
          trEl._setResolvedHeight(resolvedRowHeights[r]);
        }
      }
      if (this._colWidths === undefined || typeof this._colWidths === 'number') {
        this._colWidths = [...this._gridResolution.colWidths];
      }
    }

    if (this._gridResolution && this._gridResolution.warnings.length > 0) {
      this.dispatchEvent(new CustomEvent('render-error', {
        detail: { type: 'table-grid', warnings: this._gridResolution.warnings },
      }));
    }

    const engineRows = this._engine.rowEngines;
    for (let r = 0; r < engineRows.length; r++) {
      const rowEngine = engineRows[r];
      if (!rowEngine) continue;
      const trEls = this.querySelectorAll<LayoutTableRowElement>(':scope > x-layout-tr');
      const trEl = trEls[r] as LayoutTableRowElement | undefined;
      if (trEl && trEl.localName === 'x-layout-tr') {
        trEl._setRowMetrics(rowEngine.y, rowEngine.height, contentWidth, r);
      }
    }

    for (let r = 0; r < engineRows.length; r++) {
      const rowEngine = engineRows[r];
      if (!rowEngine) continue;
      const trEls = this.querySelectorAll<LayoutTableRowElement>(':scope > x-layout-tr');
      const trEl = trEls[r] as LayoutTableRowElement | undefined;
      if (!trEl) continue;
      const tdEls = trEl.items;
      const rowLabel = trEl.rowLabel;
      const cellEngines = rowEngine.cellEngines;
      for (let i = 0; i < cellEngines.length && i < tdEls.length; i++) {
        const cellEngine = cellEngines[i];
        if (!cellEngine) continue;
        const tdEl = tdEls[i];
        const cellLabel = cellEngine.cellLabel || `${rowLabel}${i + 1}`;
        tdEl._setCellMetrics(cellEngine.x, cellEngine.y, cellEngine.width, cellEngine.height, cellLabel, cellEngine.labels, cellEngine);
      }
    }
  }

  private _findPageElement(): LayoutPageElement | null {
    let el: Element | null = this.parentElement;
    while (el) {
      if (el instanceof LayoutPageElement) return el;
      el = el.parentElement;
    }
    return null;
  }

  private _getPpm(): number {
    return this._findPageElement()?.ppm ?? DEFAULT_PPM;
  }

  private _applyStyle(): void {
    if (!this.isConnected) return;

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
      styleEl.sheet.insertRule(":host { display: block; position: absolute; top: 0; left: 0; width: 100%; height: 100%; }", 0);
      styleEl.sheet.insertRule(`:host([data-overset="true"])::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 8px; background: #ff0000; pointer-events: none; z-index: ${Z_INDEX_TABLE_BORDER}; }`, 1);

      if (!this._shadowRoot.querySelector('slot')) {
        this._shadowRoot.appendChild(document.createElement('slot'));
      }
    }
  }

  private _renderBorder(): void {
    if (!this.isConnected) return;

    const segments = this._resolveBorderSegments();
    if (!segments || !this._gridResolution) {
      this._borderSvgEl?.replaceChildren();
      return;
    }

    const svg = ensureOverlaySvg(this._shadowRoot, 'data-table-border', Z_INDEX_TABLE_BORDER);
    this._borderSvgEl = svg;
    this._renderBorderLayer(svg, segments);
  }

  private _renderBorderLayer(svg: SVGSVGElement, segments: BorderSegment[]): void {
    const ppm = this._getPpm();
    const colorRegistry = ColorRegistry.getInstance();
    const grid = this._gridResolution!;
    const rowCount = grid.rowCount;
    const colCount = grid.colCount;
    const totalWidthPx = grid.colWidths.reduce((a, b) => a + b, 0) * ppm;
    const totalHeightPx = grid.rowHeights.reduce((a, b) => a + b, 0) * ppm;

    configureOverlaySvgBox(svg, totalWidthPx, totalHeightPx, false);

    const lines: SVGLineElement[] = [];
    for (const seg of segments) {
      const cssColor = colorRegistry.getCSSColor(seg.color);
      const widthPx = Math.ceil(seg.width * ppm);
      const halfWidthPx = widthPx / 2;
      const lengthPx = seg.length * ppm;
      const dasharray = strokeDasharrayForBorderStyle(seg.style, widthPx);

      if (seg.direction === 'horizontal') {
        let cy: number;
        if (seg.lineIndex === 0) {
          cy = halfWidthPx;
        } else if (seg.lineIndex === rowCount) {
          cy = seg.y * ppm - halfWidthPx;
        } else {
          cy = seg.y * ppm;
        }
        const x1 = seg.x * ppm;
        lines.push(createSvgLine({
          x1,
          y1: cy,
          x2: x1 + lengthPx,
          y2: cy,
          stroke: cssColor,
          strokeWidth: widthPx,
          ...(dasharray !== undefined && { dasharray }),
          nonScalingStroke: false,
        }));
      } else {
        let cx: number;
        if (seg.lineIndex === 0) {
          cx = halfWidthPx;
        } else if (seg.lineIndex === colCount) {
          cx = seg.x * ppm - halfWidthPx;
        } else {
          cx = seg.x * ppm;
        }
        const y1 = seg.y * ppm;
        lines.push(createSvgLine({
          x1: cx,
          y1,
          x2: cx,
          y2: y1 + lengthPx,
          stroke: cssColor,
          strokeWidth: widthPx,
          ...(dasharray !== undefined && { dasharray }),
          nonScalingStroke: false,
        }));
      }
    }

    svg.replaceChildren(...lines);
  }

  private _resolveBorderSegments(): BorderSegment[] | undefined {
    if (!this._gridResolution || !this._engine?.borderStore) return undefined;
    return this._engine.borderStore.toSegments(
      this._gridResolution.rowHeights,
      this._gridResolution.colWidths,
    );
  }

  /**
   * 셀의 특정 방향 보더 면에 값을 기록한다.
   * 셀이 덮는 모든 면 세그먼트에 last-write-wins로 기록한다.
   *
   * @param cellEngine - 셀 엔진
   * @param side - 보더 방향
   * @param face - 기록할 면 값
   */
  setCellBorder(cellEngine: TableCellEngine, side: 'top' | 'right' | 'bottom' | 'left', face: BorderFace): void {
    const store = this._engine?.borderStore;
    if (!store) return;
    const gridRow = cellEngine.cellLabel ? this._findCellGridRow(cellEngine) : -1;
    const gridCol = cellEngine.cellLabel ? this._findCellGridCol(cellEngine) : -1;
    if (gridRow < 0 || gridCol < 0) return;
    const spanCols = this._findCellSpanCols(cellEngine);
    const spanRows = this._findCellSpanRows(cellEngine);

    if (side === 'top') {
      store.setHFaceSpan(gridRow, gridCol, gridCol + spanCols - 1, face);
    } else if (side === 'bottom') {
      store.setHFaceSpan(gridRow + spanRows, gridCol, gridCol + spanCols - 1, face);
    } else if (side === 'left') {
      store.setVFaceSpan(gridRow, gridRow + spanRows - 1, gridCol, face);
    } else {
      store.setVFaceSpan(gridRow, gridRow + spanRows - 1, gridCol + spanCols, face);
    }

    if (this.isConnected) {
      this._borders = store.toTableBorders();
      this._renderBorder();
      this._notifyTablePropertyChange();
    }
  }

  /**
   * 셀의 특정 방향 보더 면을 조회한다.
   * 병합 셀처럼 여러 면을 덮는 경우, 모두 같으면 그 값, 섞여 있으면 `undefined`.
   *
   * @param cellEngine - 셀 엔진
   * @param side - 보더 방향
   * @returns 면 값, 또는 `undefined` (섞인 경우)
   */
  getCellBorder(cellEngine: TableCellEngine, side: 'top' | 'right' | 'bottom' | 'left'): BorderFace | undefined {
    const store = this._engine?.borderStore;
    if (!store) return undefined;
    const gridRow = this._findCellGridRow(cellEngine);
    const gridCol = this._findCellGridCol(cellEngine);
    if (gridRow < 0 || gridCol < 0) return undefined;
    const spanCols = this._findCellSpanCols(cellEngine);
    const spanRows = this._findCellSpanRows(cellEngine);

    if (side === 'top') {
      return store.getHFaceSpan(gridRow, gridCol, gridCol + spanCols - 1);
    } else if (side === 'bottom') {
      return store.getHFaceSpan(gridRow + spanRows, gridCol, gridCol + spanCols - 1);
    } else if (side === 'left') {
      return store.getVFaceSpan(gridRow, gridRow + spanRows - 1, gridCol);
    } else {
      return store.getVFaceSpan(gridRow, gridRow + spanRows - 1, gridCol + spanCols);
    }
  }

  /**
   * 셀의 특정 방향 보더 면을 기본값(0)으로 리셋한다.
   *
   * @param cellEngine - 셀 엔진
   * @param side - 보더 방향
   */
  resetCellBorder(cellEngine: TableCellEngine, side: 'top' | 'right' | 'bottom' | 'left'): void {
    const defaultFace: BorderFace = { width: 0, color: 'black', style: 'solid' };
    this.setCellBorder(cellEngine, side, defaultFace);
  }

  private _findCellGridRow(cellEngine: TableCellEngine): number {
    const grid = this._gridResolution;
    if (!grid) return -1;
    for (const p of grid.placements) {
      if (p.cell === cellEngine.cellData) return p.gridRow;
    }
    return -1;
  }

  private _findCellGridCol(cellEngine: TableCellEngine): number {
    const grid = this._gridResolution;
    if (!grid) return -1;
    for (const p of grid.placements) {
      if (p.cell === cellEngine.cellData) return p.gridCol;
    }
    return -1;
  }

  private _findCellSpanCols(cellEngine: TableCellEngine): number {
    const grid = this._gridResolution;
    if (!grid) return 1;
    for (const p of grid.placements) {
      if (p.cell === cellEngine.cellData) return p.spanCols;
    }
    return 1;
  }

  private _findCellSpanRows(cellEngine: TableCellEngine): number {
    const grid = this._gridResolution;
    if (!grid) return 1;
    for (const p of grid.placements) {
      if (p.cell === cellEngine.cellData) return p.spanRows;
    }
    return 1;
  }

  notifyTablePropertyChange(): void {
    this._notifyTablePropertyChange();
  }

  /**
   * TR/TD 요소에서 border/padding/diagonals 데이터를 직렬화하여
   * border 레이어만 재렌더링한다. 자식 요소 재생성 없이 TD 속성 변경을
   * border store에 반영하기 위해 사용한다.
   */
  refreshBorder(): void {
    if (!this.isConnected) return;
    if (this._engine) { this._engine.childrenData = this.items.map(e => e._rawData()); this._engine.layout(); }
    this._layoutStructure();
    this._borders = this._engine?.borderStore?.toTableBorders();
    this._renderBorder();
    this._notifyTablePropertyChange();
  }

  private _notifyTablePropertyChange(): void {
    const parentFrame = this.parentElement;
    if (parentFrame instanceof LayoutFrameElement) {
      const editManager = parentFrame.editManager;
      editManager?.syncTableStoryFragment(this);
      editManager?._dispatchFramePropertyChange({
        element: parentFrame,
        property: 'table-grid',
      } as unknown as Parameters<typeof editManager._dispatchFramePropertyChange>[0]);
    }
  }

  private _renderResizeHandles(): void {
    if (!this._gridResolution) return;
    const editManager = this.editManager;
    if (!editManager?.layoutEditMode) return;
    const grid = this._gridResolution;
    const ppm = this._getPpm();

    if (!this._resizeHandleLayerEl) {
      const layer = document.createElement('div');
      layer.classList.add('table-resize-layer');
      layer.style.position = 'absolute';
      layer.style.top = '0';
      layer.style.left = '0';
      layer.style.width = '100%';
      layer.style.height = '100%';
      layer.style.pointerEvents = 'none';
      layer.style.zIndex = String(Z_INDEX_TABLE_RESIZE);
      layer.style.userSelect = 'none';
      this._shadowRoot.appendChild(layer);
      this._resizeHandleLayerEl = layer;
    }

    if (!this._resizeListenerRegistered) {
      this.addEventListener('pointerdown', this._startTableResize);
      this._resizeListenerRegistered = true;
    }

    for (const h of this._resizeHandleEls) h.remove();
    this._resizeHandleEls = [];

    for (let c = 1; c < grid.colCount; c++) {
      const xMm = grid.colWidths.slice(0, c).reduce((a, b) => a + b, 0);
      const xPx = xMm * ppm;
      const totalHeightPx = grid.rowHeights.reduce((a, b) => a + b, 0) * ppm;
      const handle = document.createElement('div');
      handle.classList.add('table-resize-handle');
      handle.style.position = 'absolute';
      handle.style.left = `${xPx - HIT_WIDTH / 2}px`;
      handle.style.top = '0';
      handle.style.width = `${HIT_WIDTH}px`;
      handle.style.height = `${totalHeightPx}px`;
      handle.style.cursor = 'ew-resize';
      handle.style.pointerEvents = 'auto';
      handle.style.userSelect = 'none';
      handle.setAttribute('data-handle', `v-${c}`);
      this._resizeHandleLayerEl.appendChild(handle);
      this._resizeHandleEls.push(handle);
    }

    const maxRowHandle = this.isNaturalRowSizing() ? grid.rowCount : grid.rowCount - 1;
    for (let r = 1; r <= maxRowHandle; r++) {
      const yMm = grid.rowHeights.slice(0, r).reduce((a, b) => a + b, 0);
      const yPx = yMm * ppm;
      const totalWidthPx = grid.colWidths.reduce((a, b) => a + b, 0) * ppm;
      const handle = document.createElement('div');
      handle.classList.add('table-resize-handle');
      handle.style.position = 'absolute';
      handle.style.left = '0';
      handle.style.top = `${yPx - HIT_WIDTH / 2}px`;
      handle.style.width = `${totalWidthPx}px`;
      handle.style.height = `${HIT_WIDTH}px`;
      handle.style.cursor = 'ns-resize';
      handle.style.pointerEvents = 'auto';
      handle.style.userSelect = 'none';
      handle.setAttribute('data-handle', `h-${r}`);
      this._resizeHandleLayerEl.appendChild(handle);
      this._resizeHandleEls.push(handle);
    }
  }

  private _startTableResize = (event: PointerEvent): void => {
    const editManager = this.editManager;
    if (!editManager?.layoutEditMode) return;

    let handleEl: HTMLElement | null = null;
    for (const el of event.composedPath()) {
      if (el instanceof HTMLElement && el.classList.contains('table-resize-handle')) {
        handleEl = el as HTMLElement;
        break;
      }
    }
    if (!handleEl) return;
    if (handleEl.hasAttribute('disabled')) return;
    // 중첩 표 환경에서 composedPath()는 부모 표의 pointerdown 리스너까지
    // 자식 표의 handle을 전달한다. 이 표가 소유한 handle인지 검증하지 않으면
    // 부모 표가 자식 표의 handle을 자신의 것으로 오인하여 잘못된 열/행을
    // 리사이즈하고, 두 표 모두 _resizeState에 진입해 경쟁 상태가 발생한다.
    if (!this._resizeHandleEls.includes(handleEl as HTMLDivElement)) return;

    const handle = handleEl.getAttribute('data-handle')!;

    const grid = this._gridResolution!;
    this._resizeState = {
      isResizing: true,
      handle,
      moved: false,
      startMouseX: event.clientX,
      startMouseY: event.clientY,
      startColWidths: [...this._resolvedColWidths],
      startRowHeights: [...grid.rowHeights],
      startConfiguredRowHeights: this.items.map((e) => e._rawData().height),
      lastClientX: event.clientX,
      lastClientY: event.clientY,
      rafId: null,
    };

    event.preventDefault();
    event.stopPropagation();

    document.addEventListener('pointermove', this._onTableResizeMouseMove);
    document.addEventListener('pointerup', this._onTableResizeMouseUp);
    document.addEventListener('keydown', this._onTableResizeKeyDown);
  };

  private _onTableResizeMouseMove = (event: PointerEvent): void => {
    if (!this._resizeState || !this._resizeState.isResizing) return;
    event.preventDefault();
    this._resizeState.lastClientX = event.clientX;
    this._resizeState.lastClientY = event.clientY;

    const dx = event.clientX - this._resizeState.startMouseX;
    const dy = event.clientY - this._resizeState.startMouseY;
    if (!this._resizeState.moved && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) {
      this._resizeState.moved = true;
    }
    if (!this._resizeState.moved) return;
    if (this._resizeState.rafId !== null) return;

    this._resizeState.rafId = requestAnimationFrame(() => {
      if (!this._resizeState) return;
      this._resizeState.rafId = null;
      const handle = this._resizeState.handle!;
      // B-7(리뷰): 화면 델타 변환은 manager의 ppm·scale 기반을 쓴다(줌 정합).
      // manager 부재 폴백의 페이지 ppm은 scale 미반영이나 scale=1에서 동일값이다.
      const em = this.editManager;
      const dxPx = this._resizeState.lastClientX - this._resizeState.startMouseX;
      const dyPx = this._resizeState.lastClientY - this._resizeState.startMouseY;
      const screenDxMm = em ? em.screenDeltaToMm(dxPx) : dxPx / this._getPpm();
      const screenDyMm = em ? em.screenDeltaToMm(dyPx) : dyPx / this._getPpm();
      // 회전 소유 프레임 내부 테이블 리사이즈(EDITING_LAYOUT.md § 9.1.7): 컬럼/행
      // 델타는 소유 프레임 S-로컬 공간이라 화면 델타를 소유 프레임 absTransform(Σθ)의
      // 역으로 강등한다. 회전 0이면 항등 → 기존 경로와 byte-identical.
      const ownerFrame = this.closest('x-layout-frame') as LayoutFrameElement | null;
      const local = inverseRotateDelta(ownerFrame?.engine?.absTransform, screenDxMm, screenDyMm);
      if (handle.startsWith('v-')) {
        const col = parseInt(handle.slice(2), 10);
        this._applyColumnResize(col, local.dx);
      } else if (handle.startsWith('h-')) {
        const row = parseInt(handle.slice(2), 10);
        this._applyRowResize(row, local.dy);
      }
    });
  };

  private _applyColumnResize(col: number, deltaMm: number): void {
    if (!this._resizeState) return;
    const state = this._resizeState;
    const leftIdx = col - 1;
    const rightIdx = col;
    const oldLeft = state.startColWidths[leftIdx];
    const oldRight = state.startColWidths[rightIdx];
    const total = oldLeft + oldRight;
    const newLeft = Math.max(MIN_TABLE_COL_WIDTH, Math.min(oldLeft + deltaMm, total - MIN_TABLE_COL_WIDTH));
    const newRight = total - newLeft;
    if (newLeft === oldLeft) return;
    const newColWidths = [...state.startColWidths];
    newColWidths[leftIdx] = newLeft;
    newColWidths[rightIdx] = newRight;
    this._colWidths = newColWidths;
    // 드래그 중에는 framePropertyChange를 발생시키지 않는다 — undo 스냅샷이
    // 프레임마다 홍수되는 것을 방지한다. 최종 스냅샷은 pointerup에서 1회 발행.
    this.relayoutFromEngine();
  }

  private _applyRowResize(row: number, deltaMm: number): void {
    if (!this._resizeState) return;
    const state = this._resizeState;
    const topIdx = row - 1;
    const bottomIdx = row;
    const oldTop = state.startRowHeights[topIdx];
    const oldBottom = state.startRowHeights[bottomIdx];
    const trEls = this.items;
    const topTr = trEls[topIdx];
    // natural 모드(표 rowSizing === 'natural' 또는 하나라도 at-least 행 존재)는
    // 아래 행 높이를 빼앗지 않고 해당 행의 height/minHeight만 독립 갱신한다.
    if (this.isNaturalRowSizing()) {
      const topRaw = topTr?._rawData();
      const isAtLeast = topRaw?.heightMode === 'at-least';
      const bounds = this._engine?.getRowResizeBounds(topIdx) ?? {
        contentMinHeight: MIN_TABLE_ROW_HEIGHT,
        maxHeight: Infinity,
      };
      const newTop = computeTargetMinRowHeight({
        currentHeight: oldTop,
        startConfiguredHeight: state.startConfiguredRowHeights[topIdx] ?? oldTop,
        deltaMm,
        contentMinHeight: bounds.contentMinHeight,
        maxHeight: bounds.maxHeight,
        isAtLeast,
      });
      if (topTr) topTr.height = newTop;
      this.relayoutFromEngine();
      return;
    }
    const total = oldTop + oldBottom;
    const newTop = Math.max(MIN_TABLE_ROW_HEIGHT, Math.min(oldTop + deltaMm, total - MIN_TABLE_ROW_HEIGHT));
    const newBottom = total - newTop;
    if (newTop === oldTop) return;
    if (topTr) topTr.height = newTop;
    if (trEls[bottomIdx]) trEls[bottomIdx].height = newBottom;
    this.relayoutFromEngine();
  }

  private _onTableResizeMouseUp = (_event: PointerEvent): void => {
    if (!this._resizeState) return;
    if (this._resizeState.rafId !== null) {
      cancelAnimationFrame(this._resizeState.rafId);
      this._resizeState.rafId = null;
    }
    const moved = this._resizeState.moved;
    this._resizeState = null;
    document.removeEventListener('pointermove', this._onTableResizeMouseMove);
    document.removeEventListener('pointerup', this._onTableResizeMouseUp);
    document.removeEventListener('keydown', this._onTableResizeKeyDown);
    if (moved) {
      // 드래그 중에는 _resizeState 때문에 _setResolvedHeight가 보류되므로 종료 후 1회 동기화한다.
      this.layout();
      void this.render();
    }
    if (this._keyboardController?.selection) {
      this._renderSelectionOverlay(this._keyboardController.selection);
    }
    // 드래그가 실제로 이동했을 때만 최종 스냅샷 1회 발행
    if (moved) this._notifyTablePropertyChange();
  };

  private _onTableResizeKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !this._resizeState) return;
    event.preventDefault();
    event.stopPropagation();
    if (this._resizeState.rafId !== null) {
      cancelAnimationFrame(this._resizeState.rafId);
      this._resizeState.rafId = null;
    }
    const state = this._resizeState;
    this._resizeState = null;
    if (state.handle!.startsWith('v-')) {
      this._colWidths = state.startColWidths;
    } else if (state.handle!.startsWith('h-')) {
      const trEls = this.items;
      for (let i = 0; i < state.startConfiguredRowHeights.length; i++) {
        if (trEls[i]) trEls[i].height = state.startConfiguredRowHeights[i];
      }
    }
    this.relayoutFromEngine();
    // ESC 취소는 데이터에 변화가 없으므로 스냅샷을 발행하지 않는다
    document.removeEventListener('pointermove', this._onTableResizeMouseMove);
    document.removeEventListener('pointerup', this._onTableResizeMouseUp);
    document.removeEventListener('keydown', this._onTableResizeKeyDown);
  };

  /**
   * DOM 행/셀 변경을 엔진에 동기화한 뒤 표 레이아웃·렌더링 및 `autoHeight` 부모 프레임을 갱신한다.
   */
  relayoutFromEngine(rerender = true): void {
    this.layout();
    if (rerender) {
      void this.render();
    }
  }

  isNaturalRowSizing(): boolean {
    return (
      this._rowSizing === 'natural' ||
      this.items.some((tr) => tr._rawData().heightMode === 'at-least')
    );
  }

  private _syncAutoHeightParentFrame(parentFrame: LayoutFrameElement): void {
    if (this._syncingParentAutoHeight) return;
    this._syncingParentAutoHeight = true;
    try {
      parentFrame.layout();
      void parentFrame.render();
      this.editManager?._relayoutOverlappingTextFrames(parentFrame);
    } finally {
      this._syncingParentAutoHeight = false;
    }
  }

  _activateTableEditing(): void {
    const editManager = this.editManager;
    if (!editManager?.layoutEditMode) return;
    this.layout();
  }

  _deactivateTableEditing(): void {
    if (this._resizeState) {
      this._resizeState = null;
      document.removeEventListener('pointermove', this._onTableResizeMouseMove);
      document.removeEventListener('pointerup', this._onTableResizeMouseUp);
      document.removeEventListener('keydown', this._onTableResizeKeyDown);
    }
    for (const h of this._resizeHandleEls) h.remove();
    this._resizeHandleEls = [];
    if (this._resizeHandleLayerEl) {
      this._resizeHandleLayerEl.remove();
      this._resizeHandleLayerEl = null;
    }
    this.removeEventListener('pointerdown', this._startTableResize);
    this._resizeListenerRegistered = false;
    this.layout();
  }

  private _onTableKeyDown = (event: KeyboardEvent): void => {
    const target = event.target as Node;
    // this.contains(target)는 중첩 표에서 부모 표가 자식 표의 이벤트까지
    // 수신하게 만든다. target이 속한 가장 안쪽 표가 this인지 검증하여
    // 각 표가 자신의 셀 이벤트만 처리하도록 제한한다.
    const inTable = (target instanceof Element && target.closest?.('x-layout-table') === this)
      || target === this;
    const em = this.editManager;
    // 빈 셀은 items[0] frame가 없어 LayoutSelectionController가 TD 자체를
    // selectedLayouts에 넣는다. frame-only 검사는 빈 셀에서 F5/F7/F8을 차단한다.
    const hasSelectedLayoutInTd = em?.selectedLayouts.some(layout => {
      if (!(layout instanceof LayoutFrameElement) && !(layout instanceof LayoutTableCellElement)) return false;
      const td = layout.closest('x-layout-td');
      if (!td) return false;
      const owningTable = td.closest('x-layout-table');
      return owningTable === this;
    });
    if (!inTable && !hasSelectedLayoutInTd) return;
    if (this._keyboardController) {
      const handled = this._keyboardController.handleKeyDown(event);
      if (handled) {
        event.stopPropagation();
      }
    }
  };

  private _propagateInheritStyle(): void {
    if (!this._inheritStyle) return;
    for (const tr of this.items) {
      tr.inheritStyle = this._inheritStyle;
    }
  }

  _renderSelectionOverlay(selection: { mode: string; anchor: { row: number; col: number }; focus: { row: number; col: number } } | null): void {
    this._clearSelectionOverlay();
    if (!selection || !this._gridResolution) return;

    if (!this._selectionLayerEl) {
      const layer = document.createElement('div');
      layer.style.position = 'absolute';
      layer.style.top = '0';
      layer.style.left = '0';
      layer.style.width = '100%';
      layer.style.height = '100%';
      layer.style.pointerEvents = 'none';
      layer.style.zIndex = String(Z_INDEX_TABLE_SELECTION);
      this._shadowRoot.appendChild(layer);
      this._selectionLayerEl = layer;
    }

    const ppm = this._getPpm();
    const coords = this._getSelectionCoords(selection as { anchor: { row: number; col: number }; focus: { row: number; col: number } });
    const focusCell = (selection as { focus: { row: number; col: number } }).focus;

    for (const coord of coords) {
      const placement = this._findPlacementAt(coord);
      if (!placement) continue;

      const overlay = document.createElement('div');
      overlay.style.position = 'absolute';
      overlay.style.left = `${placement.x * ppm}px`;
      overlay.style.top = `${placement.y * ppm}px`;
      overlay.style.width = `${placement.width * ppm}px`;
      overlay.style.height = `${placement.height * ppm}px`;
      overlay.style.backgroundColor = 'rgba(0, 100, 200, 0.3)';
      overlay.style.pointerEvents = 'none';
      overlay.setAttribute('data-cell', `${coord.row}-${coord.col}`);

      this._selectionLayerEl.appendChild(overlay);
      this._selectionCircleMap.set(`${coord.row}-${coord.col}`, overlay);

      if (selection.mode === 'range' && coord.row === focusCell.row && coord.col === focusCell.col) {
        const dot = document.createElement('div');
        dot.style.position = 'absolute';
        dot.style.left = `${(placement.x + placement.width / 2) * ppm - 5}px`;
        dot.style.top = `${(placement.y + placement.height / 2) * ppm - 5}px`;
        dot.style.width = '10px';
        dot.style.height = '10px';
        dot.style.borderRadius = '50%';
        dot.style.backgroundColor = 'red';
        dot.style.pointerEvents = 'none';
        dot.setAttribute('data-cell-cursor', `${coord.row}-${coord.col}`);
        this._selectionLayerEl.appendChild(dot);
        this._selectionCircleMap.set(`cursor-${coord.row}-${coord.col}`, dot);
      }
    }
  }

  _clearSelectionOverlay(): void {
    for (const [, circle] of this._selectionCircleMap) {
      circle.remove();
    }
    this._selectionCircleMap.clear();
  }

  private _findPlacementAt(coord: { row: number; col: number }): { x: number; y: number; width: number; height: number } | null {
    if (!this._gridResolution) return null;
    for (const p of this._gridResolution.placements) {
      if (coord.row >= p.gridRow && coord.row < p.gridRow + p.spanRows
        && coord.col >= p.gridCol && coord.col < p.gridCol + p.spanCols) {
        return { x: p.x, y: p.y, width: p.width, height: p.height };
      }
    }
    return null;
  }

  private _getSelectionCoords(selection: { anchor: { row: number; col: number }; focus: { row: number; col: number } }): { row: number; col: number }[] {
    const minRow = Math.min(selection.anchor.row, selection.focus.row);
    const maxRow = Math.max(selection.anchor.row, selection.focus.row);
    const minCol = Math.min(selection.anchor.col, selection.focus.col);
    const maxCol = Math.max(selection.anchor.col, selection.focus.col);
    const coords: { row: number; col: number }[] = [];
    for (let r = minRow; r <= maxRow; r++) {
      for (let c = minCol; c <= maxCol; c++) {
        coords.push({ row: r, col: c });
      }
    }
    return coords;
  }

  appendChildData(child: TableRowData): LayoutTableRowElement {
    const trEl = document.createElement('x-layout-tr') as LayoutTableRowElement;
    trEl.data = child;
    this.appendChild(trEl);
    this.layout();
    void this.render();
    return trEl;
  }

  /**
   * @param id - 삭제할 행의 id
   */
  removeChildData(id: string): void {
    const child = this.items.find(e => e.id === id);
    if (!child) return;
    Element.prototype.remove.call(child);
    this.layout();
    void this.render();
  }

  private _appendChildData(child: TableRowData): void {
    const trEl = document.createElement('x-layout-tr') as LayoutTableRowElement;
    trEl.data = child;
    this.appendChild(trEl);
  }

  get editManager(): EditManager | null {
    let el: Element | null = this.parentElement;
    while (el) {
      if (el instanceof LayoutPageElement) return el.editManager;
      el = el.parentElement;
    }
    return null;
  }

  get type(): 'table' { return 'table'; }

  get absLeft(): number {
    const parent = this.parentElement as unknown as { absLeft?: number } | null;
    return parent?.absLeft ?? 0;
  }

  get absTop(): number {
    const parent = this.parentElement as unknown as { absTop?: number } | null;
    return parent?.absTop ?? 0;
  }

  get absWidth(): number {
    const parent = this.parentElement as unknown as { absWidth?: number } | null;
    return parent?.absWidth ?? 0;
  }

  get absHeight(): number {
    const parent = this.parentElement as unknown as { absHeight?: number } | null;
    return parent?.absHeight ?? 0;
  }

  /** 테이블은 부모 frame의 zIndex를 따르므로 정렬 시 영향을 주지 않는 0을 반환 */
  get zIndex(): number { return 0; }

  get items(): LayoutTableRowElement[] {
    return Array.from(this.children).filter(
      (c): c is LayoutTableRowElement => c instanceof LayoutTableRowElement,
    );
  }
}

customElements.define('x-layout-table', LayoutTableElement);