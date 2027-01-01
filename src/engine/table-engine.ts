/**
 * Node.js 호환 테이블 레이아웃 계산 엔진.
 *
 * 기존 `resolveTableGrid()` (이미 순수 함수)를 래핑하여
 * 엔진 트리 구조에 통합.
 *
 * @file src/engine/table-engine.ts
 */

import { resolveTableGrid, type CellPlacement, type GridResolution } from "./table-grid-resolver";
import { TableBorderStore } from "./border-store";
import { measureCellRequiredHeightMm, resolveAutoRowHeights, TABLE_LAYOUT_EPSILON } from "./table-row-measure";
import {
  buildTableFootnoteGlyphAreas,
  type TableFootnoteAreaData,
} from "./footnote-layout";
import { buildFootnotePrintParts, rotationFieldOf } from "./paragraph-print";
import {
  DEFAULT_COLOR_CMYK,
  isPositiveFiniteNumber,
  isSkippableShapePaintColorName,
  resolveOptionalPrintCmyk,
  resolveOptionalPrintColorSpec,
  safeDeepClonePlainValue,
} from "./color-resolver";
import { normalizeOptionalTint } from "./tint";
import { MIN_TABLE_ROW_HEIGHT } from "../constants";
import { SYSTEM_SWATCH_BLACK, type TableData, type TableRowData, type TableCellData, type TableRowHeightMode, type TableRowBreakBefore, type FrameData, type PrintPostData, type PrintPostBorderEdge, type PrintPostDiagonal, type TableBorders } from "@/types";
import { FrameEngine, type FrameBuildContext } from "./frame-engine";
import { GridCalculatorEngine } from "./grid-calculator-engine";
import { PageEngine } from "./page-engine";
import type { TextFrameEngine } from "./text-frame-engine";
import type { ImageEngine } from "./image-engine";
import type { AbsRect, ColorRegistryEngine } from "./types";
import { createDirtyError, createNoParentError } from "./types";
import type { AbsTransform } from "./affine-transform";
import { applyTransform, effectiveRotationDeg, composeTransform, translationTransform } from "./affine-transform";
import { checkTextWrapMm } from "./overlap-engine";

/** 부모 테이블 부재 시의 항등 변환 폴백 — 참조 안정성(자식 캐시 감시)을 위해 재사용한다. */
const IDENTITY_TRANSFORM_FALLBACK: AbsTransform = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/**
 * 테이블 셀 레이아웃 엔진.
 * 각 셀의 배치 좌표(x, y, width, height)를 보유.
 * `FrameEngineParent` 인터페이스를 구현하여 자식 프레임가 부모로 참조 가능.
 */
export class TableCellEngine {
  readonly isTableCellEngine = true;

  private _x: number = 0;
  private _y: number = 0;
  private _rowY: number = 0;
  private _width: number = 0;
  private _height: number = 0;
  private _cellLabel: string = '';
  private _labels: string[] = [];
  private _frameEngine: FrameEngine | null = null;
  private _parentAbsRect?: AbsRect;
  private _cellData?: TableCellData;
  _gridCalculator?: GridCalculatorEngine;
  /** @internal TableEngine에서 쓰기 접근. 패키지 외부에서는 사용 금지. */
  _tableEngine: TableEngine | null = null;

  /** Generation counter — incremented on setCellMetrics/parentAbsRect/frameEngine change. */
  private _generation: number = 0;

  private _dirty: boolean = false;

  /** absTransform 캐시 — 소유 프레임 absTransformS 참조 + 셀 absRect 원점 값 키. */
  private _absTransformCache: AbsTransform | null = null;
  private _absTransformCacheBaseRef: AbsTransform | null = null;
  private _absTransformCacheX: number = NaN;
  private _absTransformCacheY: number = NaN;

  /**
   * 셀 메트릭을 설정한다.
   * `TableEngine.layout()`에서 그리드 해석 후 각 셀에 주입.
   *
   * @param x - 셀 X 좌표 (mm, 테이블 내 상대)
   * @param y - 셀 Y 좌표 (mm, 테이블 내 상대)
   * @param width - 셀 너비 (mm)
   * @param height - 셀 높이 (mm)
   * @param cellLabel - 셀 라벨 (예: "A1")
   * @param labels - 셀이 커버하는 라벨 목록 (span 시 복수)
   * @param cellData - 원본 TableCellData (배경/대각선/보더 등 렌더 속성 접근용)
   */
  setCellMetrics(x: number, y: number, width: number, height: number, cellLabel: string, labels: string[], cellData?: TableCellData, rowY?: number): void {
    this._x = x;
    this._y = y;
    this._rowY = rowY ?? 0;
    this._width = width;
    this._height = height;
    this._cellLabel = cellLabel;
    this._labels = labels;
    this._cellData = cellData;
    this._generation++;
  }

  /** 셀 X (mm) */
  get x(): number { return this._x; }
  /** 셀 Y (mm) */
  get y(): number { return this._y; }
  /** 셀 너비 (mm) */
  get width(): number { return this._width; }
  /** 셀 높이 (mm) */
  get height(): number { return this._height; }
  /** 셀 라벨 */
  get cellLabel(): string { return this._cellLabel; }
  /** 셀 커버 라벨 목록 */
  get labels(): string[] { return this._labels; }
  /** 원본 셀 데이터 (배경/대각선/보더 등 렌더 속성). span된 셀은 undefined. */
  get cellData(): TableCellData | undefined { return this._cellData; }

  set cellData(value: TableCellData | undefined) {
    this._cellData = value;
    this._dirty = true;
  }

  get colspan(): number { return this._cellData?.colspan ?? 1; }
  set colspan(value: number) {
    if ((this._cellData?.colspan ?? 1) === value) return;
    this._cellData = { ...(this._cellData ?? { type: 'td' as const, children: [] as FrameData[] }), colspan: value };
    this._dirty = true;
  }

  get rowspan(): number { return this._cellData?.rowspan ?? 1; }
  set rowspan(value: number) {
    if ((this._cellData?.rowspan ?? 1) === value) return;
    this._cellData = { ...(this._cellData ?? { type: 'td' as const, children: [] as FrameData[] }), rowspan: value };
    this._dirty = true;
  }

  get cellPaddingTop(): number { return this._cellData?.paddingTop ?? 0; }
  set cellPaddingTop(value: number) {
    if ((this._cellData?.paddingTop ?? 0) === value) return;
    this._cellData = { ...(this._cellData ?? { type: 'td' as const, children: [] as FrameData[] }), paddingTop: value };
    this._dirty = true;
  }

  get cellPaddingRight(): number { return this._cellData?.paddingRight ?? 0; }
  set cellPaddingRight(value: number) {
    if ((this._cellData?.paddingRight ?? 0) === value) return;
    this._cellData = { ...(this._cellData ?? { type: 'td' as const, children: [] as FrameData[] }), paddingRight: value };
    this._dirty = true;
  }

  get cellPaddingBottom(): number { return this._cellData?.paddingBottom ?? 0; }
  set cellPaddingBottom(value: number) {
    if ((this._cellData?.paddingBottom ?? 0) === value) return;
    this._cellData = { ...(this._cellData ?? { type: 'td' as const, children: [] as FrameData[] }), paddingBottom: value };
    this._dirty = true;
  }

  get cellPaddingLeft(): number { return this._cellData?.paddingLeft ?? 0; }
  set cellPaddingLeft(value: number) {
    if ((this._cellData?.paddingLeft ?? 0) === value) return;
    this._cellData = { ...(this._cellData ?? { type: 'td' as const, children: [] as FrameData[] }), paddingLeft: value };
    this._dirty = true;
  }

  get cellBackgroundColor(): string | undefined { return this._cellData?.backgroundColor; }
  set cellBackgroundColor(value: string | undefined) {
    if (this._cellData?.backgroundColor === value) return;
    const next = { ...(this._cellData ?? { type: 'td' as const, children: [] as FrameData[] }) };
    if (value !== undefined) next.backgroundColor = value;
    else delete next.backgroundColor;
    this._cellData = next;
    this._dirty = true;
  }

  get cellBackgroundOpacity(): number | undefined { return this._cellData?.backgroundOpacity; }
  set cellBackgroundOpacity(value: number | undefined) {
    if (this._cellData?.backgroundOpacity === value) return;
    const next = { ...(this._cellData ?? { type: 'td' as const, children: [] as FrameData[] }) };
    if (value !== undefined) next.backgroundOpacity = value;
    else delete next.backgroundOpacity;
    this._cellData = next;
    this._dirty = true;
  }

  get cellBackgroundTint(): number | undefined { return this._cellData?.backgroundTint; }
  set cellBackgroundTint(value: number | undefined) {
    const nextVal = normalizeOptionalTint(value);
    if (this._cellData?.backgroundTint === nextVal) return;
    const next = { ...(this._cellData ?? { type: 'td' as const, children: [] as FrameData[] }) };
    if (nextVal !== undefined) next.backgroundTint = nextVal;
    else delete next.backgroundTint;
    this._cellData = next;
    this._dirty = true;
  }

  get cellBackgroundOverprint(): boolean | undefined { return this._cellData?.backgroundOverprint; }
  set cellBackgroundOverprint(value: boolean | undefined) {
    if (this._cellData?.backgroundOverprint === value) return;
    const next = { ...(this._cellData ?? { type: 'td' as const, children: [] as FrameData[] }) };
    if (value !== undefined) next.backgroundOverprint = value;
    else delete next.backgroundOverprint;
    this._cellData = next;
    this._dirty = true;
  }

  get cellDiagonals(): TableCellData['diagonals'] {
    const diagonals = this._cellData?.diagonals;
    if (!Array.isArray(diagonals)) return undefined;
    return diagonals.map((d) =>
      d && typeof d === "object" ? (safeDeepClonePlainValue(d, "skip") ?? d) : d,
    ) as TableCellData['diagonals'];
  }
  set cellDiagonals(value: TableCellData['diagonals']) {
    if (this._cellData?.diagonals === value) return;
    const next = { ...(this._cellData ?? { type: 'td' as const, children: [] as FrameData[] }) };
    if (value !== undefined) {
      next.diagonals = (Array.isArray(value) ? value : []).map((d) =>
        d && typeof d === "object" ? (safeDeepClonePlainValue(d, "skip") ?? d) : d,
      ) as TableCellData['diagonals'];
    } else {
      delete next.diagonals;
    }
    this._cellData = next;
    this._dirty = true;
  }

  get cellDiagonalColor(): string | undefined { return this._cellData?.diagonalColor; }
  set cellDiagonalColor(value: string | undefined) {
    if (this._cellData?.diagonalColor === value) return;
    const next = { ...(this._cellData ?? { type: 'td' as const, children: [] as FrameData[] }) };
    if (value !== undefined) next.diagonalColor = value;
    else delete next.diagonalColor;
    this._cellData = next;
    this._dirty = true;
  }

  get cellDiagonalTint(): number | undefined { return this._cellData?.diagonalTint; }
  set cellDiagonalTint(value: number | undefined) {
    const nextVal = normalizeOptionalTint(value);
    if (this._cellData?.diagonalTint === nextVal) return;
    const next = { ...(this._cellData ?? { type: 'td' as const, children: [] as FrameData[] }) };
    if (nextVal !== undefined) next.diagonalTint = nextVal;
    else delete next.diagonalTint;
    this._cellData = next;
    this._dirty = true;
  }

  get cellDiagonalOverprint(): boolean | undefined { return this._cellData?.diagonalOverprint; }
  set cellDiagonalOverprint(value: boolean | undefined) {
    if (this._cellData?.diagonalOverprint === value) return;
    const next = { ...(this._cellData ?? { type: 'td' as const, children: [] as FrameData[] }) };
    if (value !== undefined) next.diagonalOverprint = value;
    else delete next.diagonalOverprint;
    this._cellData = next;
    this._dirty = true;
  }

  get cellDiagonalWidth(): number | undefined { return this._cellData?.diagonalWidth; }
  set cellDiagonalWidth(value: number | undefined) {
    if (this._cellData?.diagonalWidth === value) return;
    const next = { ...(this._cellData ?? { type: 'td' as const, children: [] as FrameData[] }) };
    if (value !== undefined) next.diagonalWidth = value;
    else delete next.diagonalWidth;
    this._cellData = next;
    this._dirty = true;
  }

  get dirty(): boolean {
    return this._dirty;
  }

  /** TableEngine.layout() 완료 후 셀의 dirty를 해제하기 위한 internal API. */
  _markClean(): void {
    this._dirty = false;
  }

  /** 셀 내용 프레임 엔진 */
  get frameEngine(): FrameEngine | null { return this._frameEngine; }
  set frameEngine(engine: FrameEngine | null) {
    if (engine !== null && engine.parent !== this) {
      const oldParent = engine.parent;
      const frameData = engine.data;
      if (oldParent instanceof FrameEngine) {
        const children = oldParent.childEngines;
        const idx = children.indexOf(engine);
        if (idx >= 0) children.splice(idx, 1);
        if (frameData.id) oldParent._removeFrameDataFromChildren(frameData.id);
      } else if (oldParent instanceof PageEngine) {
        const idx = oldParent.childFrameEngines.indexOf(engine);
        if (idx >= 0) oldParent.childFrameEngines.splice(idx, 1);
        if (frameData.id) oldParent._removeFrameDataFromChildren(frameData.id);
      } else if (oldParent instanceof TableCellEngine) {
        if (oldParent._frameEngine === engine) oldParent._frameEngine = null;
      }
      engine.parent = this;
    }
    this._frameEngine = engine;
    this._generation++;
    this._dirty = true;
  }

  /**
   * 이 셀이 속한 테이블을 감싸는 프레임 엔진 (조상 프레임 체인 walk용).
   *
   * 셀 내부 프레임(`frameEngine`)의 `parent`는 이 `TableCellEngine`이므로,
   * `parent instanceof FrameEngine`만으로는 조상 프레임 체인을 계속 올라갈 수
   * 없다. 이 getter가 `TableEngine.parentFrame`(테이블을 포함하는 외부 프레임)을
   * 노출해 순수 데이터 수준의 조상 순회가 끊기지 않게 한다.
   *
   * @returns 테이블을 포함하는 외부 `FrameEngine`. 테이블이 아직 구축되지 않았으면 `undefined`.
   */
  get parentFrame(): FrameEngine | undefined {
    return this._tableEngine?.parentFrame;
  }

  /**
   * 프레임 엔진을 셀의 자식으로 추가한다. 기존 frameEngine이 있으면 교체한다.
   * 다른 부모에 속해 있던 프레임인 경우 reparent된다.
   */
  appendChildFrameEngine(frameEngine: FrameEngine): void {
    this.frameEngine = frameEngine;
  }

  /**
   * 상위 테이블(또는 상위 프레임)의 절대 사각형을 설정한다.
   * 셀 내부 프레임 엔진이 누적된 페이지 절대 좌표를 계산할 수 있도록 한다.
   */
  set parentAbsRect(rect: AbsRect | undefined) {
    this._parentAbsRect = rect;
    this._generation++;
  }

  /** Generation counter (캐시 무효화 감지용) */
  get generation(): number {
    return this._generation;
  }

  /**
   * `FrameEngineParent` 인터페이스 구현.
   * 셀 내부 프레임가 부모로 참조할 때 사용.
   */

  /** 절대 사각형 (mm) — parentAbsRect가 설정되면 페이지 절대 좌표, 아니면 테이블 상대 좌표 */
  get absRect(): { absLeft: number; absTop: number; absWidth: number; absHeight: number } {
    const dx = this._parentAbsRect?.absLeft ?? 0;
    const dy = this._parentAbsRect?.absTop ?? 0;
    return {
      absLeft: this._x + dx,
      absTop: this._rowY + this._y + dy,
      absWidth: this._width,
      absHeight: this._height,
    };
  }

  /**
   * 셀 프레임(셀 absRect 원점 기준)→P 아핀 변환 — `FrameEngineParent` 구현
   * (docs/ENGINE.md § 13.2).
   *
   * 셀 내부 프레임의 `relLeft/relTop`은 **셀 absRect 원점 기준**이므로, 위임
   * 변환도 같은 프레임을 받아야 한다: `T_cell = T_S(소유 프레임) ∘
   * Translate(cellAbsRect.origin)` — 셀 로컬 좌표를 지면 절대로 승격한 뒤
   * 소유 프레임의 S-abs→P 변환을 적용한다. 소유 프레임의 `absTransform`(프레임
   * 로컬 입력)을 그대로 위임하면 셀 좌표가 프레임 패딩/테이블 오프셋만큼 어긋난다.
   *
   * 캐시: 소유 프레임 absTransformS 참조 + 셀 absRect 원점 값 — 참조가 곧 자식
   * 캐시의 무효화 키이므로 값이 불변이면 동일 객체를 재사용한다.
   */
  get absTransform(): AbsTransform {
    const pb = this._tableEngine?.parentFrame;
    if (!pb) return IDENTITY_TRANSFORM_FALLBACK;
    const base = pb.absTransformS;
    const cellRect = this.absRect;
    const cached = this._absTransformCache;
    if (cached !== null
      && this._absTransformCacheBaseRef === base
      && this._absTransformCacheX === cellRect.absLeft
      && this._absTransformCacheY === cellRect.absTop) {
      return cached;
    }
    const result = composeTransform(base, translationTransform(cellRect.absLeft, cellRect.absTop));
    this._absTransformCache = result;
    this._absTransformCacheBaseRef = base;
    this._absTransformCacheX = cellRect.absLeft;
    this._absTransformCacheY = cellRect.absTop;
    return result;
  }

  /**
   * S(지면 절대)→P 아핀 변환 — 소유 프레임의 absTransformS 위임.
   * `FrameEngineParent` 인터페이스 구현 (§2.2 승격 계약) — 셀 absRect 등
   * 지면 절대 좌표의 변환에 소비된다. 셀 자체는 회전하지 않으므로
   * 소유 프레임 승격 변환과 동일하다.
   *
   * 불변 싱글턴(항등 폴백) 또는 소유 프레임 캐시 **참조 위임** — 자식 캐시의
   * 무효화 키가 되므로 새 객체를 만들지 않는다.
   */
  get absTransformS(): AbsTransform {
    return this._tableEngine?.parentFrame.absTransformS ?? IDENTITY_TRANSFORM_FALLBACK;
  }

  /** document 타입 여부 (항상 false) */
  get isDocument(): boolean {
    return false;
  }

  /** 셀 패딩은 항상 0 (셀 내부 프레임가 자체 padding 처리) */
  get paddingTop(): number {
    return 0;
  }

  /** 그리드 계산기 (셀은 단일 컬럼 그리드) */
  get gridCalculator(): GridCalculatorEngine | null {
    return this._gridCalculator ?? null;
  }

  /** 오버랩 요소 목록 — 테이블 프레임의 overlayElements 중 셀과 공간적으로 겹치는 것을 전파 */
  get overlayElements(): FrameEngine[] {
    if (!this._tableEngine) return [];
    const parentFrame = this._tableEngine.parentFrame;
    const cellRect = this.absRect;
    return parentFrame.overlayElements.filter(e => checkTextWrapMm(e.rotatedAabbOf(), cellRect));
  }

  /** 자식 프레임 엔진 목록 (셀 내부 프레임, 0개 또는 1개) */
  get childFrameEngines(): FrameEngine[] {
    return this._frameEngine ? [this._frameEngine] : [];
  }

  findFrameEngineById(id: string): FrameEngine | undefined {
    return this._frameEngine?.data.id === id ? this._frameEngine : undefined;
  }

  /**
   * 셀 내부 프레임에서 ID가 일치하는 엔진을 재귀적으로 검색한다.
   *
   * @param id - 검색할 엔진 ID
   * @returns 일치하는 엔진 또는 undefined
   */
  findEngineById(id: string): FrameEngine | TextFrameEngine | ImageEngine | TableEngine | undefined {
    return this._frameEngine?.findEngineById(id);
  }

  /**
   * DOM 셀(`td.element.ts`)의 페인트·대각선·여백 속성을 엔진 `_cellData`에 동기화한다.
   * 엔진 부착 후 개별 세터/재할당 시 `td.data`와 `printPostData`의 분기를 방지한다.
   */
  public updateCellPaintData(patch: Partial<TableCellData>): void {
    const next: TableCellData = {
      ...(this._cellData ?? { type: 'td' as const, children: [] }),
      type: 'td',
      children: this._cellData?.children ?? [],
    };
    for (const [key, value] of Object.entries(patch) as Array<
      [keyof TableCellData, TableCellData[keyof TableCellData]]
    >) {
      if (key === 'type' || key === 'children') continue;
      if (value === undefined) {
        delete (next as Record<string, unknown>)[key];
      } else {
        (next as Record<string, unknown>)[key] = value;
      }
    }
    this._cellData = next;
  }

  get extractData(): TableCellData {
    if (this._dirty) throw createDirtyError('TableCellEngine');
    const children: FrameData[] = this._frameEngine ? [this._frameEngine.extractData] : [];
    const base = this._cellData ?? { type: 'td' as const, children: [] as FrameData[] };
    return {
      ...base,
      colspan: base.colspan ?? 1,
      rowspan: base.rowspan ?? 1,
      paddingTop: base.paddingTop ?? 0,
      paddingRight: base.paddingRight ?? 0,
      paddingBottom: base.paddingBottom ?? 0,
      paddingLeft: base.paddingLeft ?? 0,
      children,
    };
  }
}

/**
 * 테이블 행 레이아웃 엔진.
 * 행의 Y 위치와 높이를 보유.
 */
export class TableRowEngine {
  private _y: number = 0;
  private _height: number = 0;
  private _configuredHeight: number = 0;
  private _heightMode: TableRowHeightMode = 'exact';
  private _maxHeight: number | undefined;
  private _keepWithNext: boolean = false;
  private _breakBefore: TableRowBreakBefore = 'auto';
  private _rowIndex: number = 0;
  private _rowLabel: string = '';
  private _id: string | undefined;
  private _cellEngines: TableCellEngine[] = [];

  /**
   * 행 메트릭을 설정한다.
   *
   * @param y - 행 Y 좌표 (mm, 테이블 내 상대)
   * @param height - 행 높이 (mm)
   * @param contentWidth - 콘텐츠 너비 (mm)
   * @param rowIndex - 행 인덱스
   * @param rowLabel - 행 라벨 (예: "A")
   * @param id - 행 ID
   * @param rowData - 원본 행 데이터 (설정 높이 및 행 옵션 보존용)
   */
  setRowMetrics(
    y: number,
    height: number,
    _contentWidth: number,
    rowIndex: number,
    rowLabel: string = '',
    id?: string,
    rowData?: TableRowData,
  ): void {
    this._y = y;
    this._height = height;
    this._configuredHeight = rowData?.height ?? height;
    this._heightMode = rowData?.heightMode ?? 'exact';
    this._maxHeight = rowData?.maxHeight;
    this._keepWithNext = rowData?.keepWithNext ?? false;
    this._breakBefore = rowData?.breakBefore ?? 'auto';
    this._rowIndex = rowIndex;
    this._rowLabel = rowLabel;
    this._id = id;
  }

  /** 행 라벨 */
  get rowLabel(): string { return this._rowLabel; }

  /** 행 ID */
  get id(): string | undefined { return this._id; }

  /** 행 Y (mm) */
  get y(): number { return this._y; }
  /** 계산/렌더 행 높이 (mm) */
  get height(): number { return this._height; }
  /** 사용자 설정 행 높이 또는 최소 높이 (mm) */
  get configuredHeight(): number { return this._configuredHeight; }
  /** 행 높이 모드 */
  get heightMode(): TableRowHeightMode { return this._heightMode; }
  /** 최대 행 높이 (mm) */
  get maxHeight(): number | undefined { return this._maxHeight; }
  /** 다음 행과 같은 프레임에 유지 여부 */
  get keepWithNext(): boolean { return this._keepWithNext; }
  /** 행 앞 강제 분할 옵션 */
  get breakBefore(): TableRowBreakBefore { return this._breakBefore; }
  /** 행 인덱스 */
  get rowIndex(): number { return this._rowIndex; }

  /** 셀 엔진 목록 */
  get cellEngines(): TableCellEngine[] { return this._cellEngines; }
  set cellEngines(engines: TableCellEngine[]) { this._cellEngines = engines; }
}

/**
 * 테이블 그리드 해석과 셀 배치를 수행하는 엔진.
 *
 * 기존 `resolveTableGrid()` 순수 함수를 래핑하여 엔진 트리에 통합.
 * DOM 의존성 없음.
 *
 * @example
 * const tableEngine = TableEngine.create(
 *   { type: 'table', colWidths: [40, 30, 30], children: rows },
 *   parentFrameEngine,
 *   resources,
 * );
 * tableEngine.layout();
 * tableEngine.gridResolution;  // GridResolution
 */
export class TableEngine {
  private _data: TableData;
  private _parentFrame: FrameEngine;
  private _gridResolution: GridResolution | null = null;
  private _rowEngines: TableRowEngine[] = [];
  private _borderStore: TableBorderStore | null = null;
  private _rowsData: TableRowData[] = [];

  private _dirty: boolean = false;

  /**
   * 정적 팩토리 메서드.
   *
   * @param data - 테이블 데이터
   * @param parentFrame - 부모 프레임 엔진
   * @returns TableEngine 인스턴스
   */
  static create(data: TableData, parentFrame: FrameEngine): TableEngine {
    return new this(data, parentFrame);
  }

  /**
   * 부모 없이 테이블 엔진을 생성한다 (고아 엔진).
   *
   * `appendChildContentEngine()`으로 부모 프레임에 연결하기 전에 `layout()`을 호출하면 예외가 발생한다.
   *
   * @param data - 테이블 데이터
   * @returns 부모가 없는 TableEngine 인스턴스
   */
  static createOrphan(data: TableData): TableEngine {
    return new this(data, null as unknown as FrameEngine);
  }

  private constructor(data: TableData, parentFrame: FrameEngine) {
    this._data = data;
    this._parentFrame = parentFrame;
  }

  /** 테이블 데이터 설정 */
  set data(d: TableData) {
    this._data = d;
  }

  /** 현재 테이블 데이터 */
  get data(): TableData {
    return this._data;
  }

  /** 행 데이터를 설정한다. `data` setter는 테이블 자체 속성(colWidths/borders)만 담당하고, 행 데이터는 이 setter가 담당한다. */
  set childrenData(data: TableRowData[]) {
    this._rowsData = data;
    this._dirty = true;
  }

  get childrenData(): TableRowData[] {
    return this._rowsData;
  }

  /**
   * 엔진이 현재 관리 중인 상태에서 TableData를 추출한다.
   *
   * `children`은 행 엔진의 `extractData`에서 동적으로 조립한다.
   * `borders`는 `borderStore`의 현재 상태를 반환한다.
   *
   * @returns 엔진 현재 상태 기반의 TableData
   */
  get extractData(): TableData {
    if (this._dirty) throw createDirtyError('TableEngine');
    const children: TableRowData[] = this._rowEngines.map((re) => {
      return {
        type: 'tr' as const,
        ...(re.id !== undefined ? { id: re.id } : {}),
        height: re.configuredHeight,
        ...(re.heightMode === 'at-least' ? { heightMode: 'at-least' as const } : {}),
        ...(re.maxHeight !== undefined && re.maxHeight > 0 ? { maxHeight: re.maxHeight } : {}),
        ...(re.keepWithNext ? { keepWithNext: true } : {}),
        ...(re.breakBefore === 'frame' ? { breakBefore: 'frame' as const } : {}),
        children: re.cellEngines.map(ce => ce.extractData),
      };
    });

    const { rowSizing, headerRowCount, footerRowCount, ...restData } = this._data;
    return {
      ...restData,
      ...(rowSizing === 'natural' ? { rowSizing: 'natural' as const } : {}),
      ...(headerRowCount !== undefined && headerRowCount > 0 ? { headerRowCount } : {}),
      ...(footerRowCount !== undefined && footerRowCount > 0 ? { footerRowCount } : {}),
      borders: this._borderStore?.toTableBorders() ?? this._data.borders,
      children,
    };
  }

  /** 자연 높이 모드 여부 (`rowSizing === 'natural'` 또는 `'at-least'` 행 존재). */
  get isNaturalSizing(): boolean {
    return this._data.rowSizing === 'natural' || this._rowsData.some((r) => r.heightMode === 'at-least');
  }

  /** 해석된 전체 행 높이 합계 (mm). */
  get totalHeightMm(): number {
    if (!this._gridResolution) return 0;
    return this._gridResolution.rowHeights.reduce((sum, h) => sum + h, 0);
  }

  /** 자연 높이 모드에서 표 총 높이가 부모 프레임 콘텐츠 높이를 초과했는지 여부. */
  get isOverset(): boolean {
    if (!this._parentFrame || !this._gridResolution || !this.isNaturalSizing) return false;
    const contentHeight = this._parentFrame.absRect.absHeight - this._parentFrame.paddingTop - this._parentFrame.paddingBottom;
    return this.totalHeightMm > contentHeight + TABLE_LAYOUT_EPSILON;
  }

  /** 그리드 해석 결과 */
  get gridResolution(): GridResolution | null {
    return this._gridResolution;
  }

  /** 행 엔진 목록 */
  get rowEngines(): TableRowEngine[] {
    return this._rowEngines;
  }

  /** 모든 셀 엔진을 평탄화하여 반환 */
  get cellEngines(): TableCellEngine[] {
    return this._rowEngines.flatMap(r => r.cellEngines);
  }

  /** 부모 프레임 엔진 */
  get parentFrame(): FrameEngine {
    return this._parentFrame;
  }

  /** 프레임 하단 각주 스트림 상태 — 표 스토리 조각에서 TableStoryEngine이 확정해 설치한다(WU-F2). */
  private _tableFootnoteArea?: TableFootnoteAreaData;

  get tableFootnoteArea(): TableFootnoteAreaData | undefined {
    return this._tableFootnoteArea;
  }

  set tableFootnoteArea(value: TableFootnoteAreaData | undefined) {
    this._tableFootnoteArea = value;
  }

  /** 보더 면 저장소 (단일 진실 소스) */
  get borderStore(): TableBorderStore | null {
    return this._borderStore;
  }

  get colWidths(): number | number[] | undefined {
    return this._data.colWidths;
  }

  set colWidths(value: number | number[] | undefined) {
    if (this._data.colWidths === value) return;
    const next = { ...this._data };
    if (value !== undefined) next.colWidths = value;
    else delete next.colWidths;
    this._data = next;
    this._dirty = true;
  }

  get borders(): TableBorders | undefined {
    return this._data.borders;
  }

  set borders(value: TableBorders | undefined) {
    if (this._data.borders === value) return;
    const next = { ...this._data };
    if (value !== undefined) next.borders = value;
    else delete next.borders;
    this._data = next;
    this._dirty = true;
  }

  get dirty(): boolean {
    return this._dirty;
  }

  /**
   * 문서 엔진에서 ColorRegistry를 조회한다.
   * 부모 프레임 엔진 체인을 따라 PageEngine까지 올라간다.
   *
   * @returns ColorRegistryEngine 또는 null (문서 엔진 미연결 시)
   */
  private _getColorRegistry(): ColorRegistryEngine | null {
    const page = this._findPageEngine();
    return page ? page._colorRegistry : null;
  }

  /**
   * 부모 프레임/셀 체인을 따라 소유 PageEngine을 찾는다.
   *
   * @returns PageEngine 또는 null
   * @throws 없음
   */
  private _findPageEngine(): PageEngine | null {
    let p: import("./types").FrameEngineParent = this._parentFrame;
    while (!(p instanceof PageEngine)) {
      if (p instanceof FrameEngine) {
        p = p.parent;
      } else if (p instanceof TableCellEngine) {
        const owner = p.parentFrame;
        if (!owner) return null;
        p = owner.parent;
      } else {
        return null;
      }
    }
    return p;
  }

  /**
   * 문서 엔진에서 Ink Manager 설정을 조회한다.
   *
   * @returns InkManagerConfig 또는 undefined
   * @throws 없음
   */
  private _getInkManager(): import("@/types").InkManagerConfig | undefined {
    return this._findPageEngine()?.inkManager;
  }

  /**
   * 셀 라벨로 셀 엔진을 찾는다.
   *
   * @param label - 셀 라벨 (예: "A1")
   * @returns 일치하는 TableCellEngine 또는 undefined
   */
  findCellEngineByLabel(label: string): TableCellEngine | undefined {
    return this.cellEngines.find(e => e.cellLabel === label);
  }

  /**
   * 현재 셀 프레임 엔진을 frame id로 수집한다.
   *
   * `buildCellFrameEngines()` 재구축 시 `ctx.prevCellFrameEnginesById`로 주입하여,
   * 라벨 시프트(행/열 삭제, merge/split)로 `cellLabel` 매칭이 실패한 셀도
   * 기존 FrameEngine을 재사용(단락 `_layoutCache`, 이미지 `rgbaData` 보존)할 수 있게 한다.
   *
   * @returns frameId → FrameEngine 맵 (id가 없는 프레임 엔진은 수집에서 제외)
   * @throws 없음
   * @example
   * ```ts
   * const ctx = {
   *   prevContentEnginesByFrameId: new Map(),
   *   prevCellFrameEnginesById: tableEngine.collectPrevCellFrameEngines(),
   *   newEnginesCreated: false,
   * };
   * tableEngine.buildCellFrameEngines(parentFrame, ctx);
   * ```
   */
  collectPrevCellFrameEngines(): Map<string, FrameEngine> {
    const map = new Map<string, FrameEngine>();
    for (const rowEngine of this._rowEngines) {
      for (const cell of rowEngine.cellEngines) {
        const cellFrame = cell.frameEngine;
        const cellFrameId = cellFrame?.data.id;
        if (cellFrame && cellFrameId) {
          map.set(cellFrameId, cellFrame);
        }
      }
    }
    return map;
  }

  /**
   * `layout()` 이후 셀 프레임 엔진을 재구축한다.
   *
   * `TableElement._layoutStructure()`에서 `engine.layout()` 호출 후
   * 호출되어야 한다. `TableStructureEditor`에 의한 셀 병합/해제, 행/열
   * 삽입/삭제 등 구조 변경 후 `TableCellEngine.frameEngine`이 최신 상태를
   * 반영하도록 보장한다.
   *
   * `_buildTableEngine`의 셀 프레임 엔진 구축 로직과 동일하게,
   * `gridResolution.placements`를 기반으로 각 셀의 `frameEngine`을 재구축한다.
   *
   * @param parentFrame - 테이블을 포함하는 부모 프레임 엔진 (셀 프레임 엔진 빌드에 필요)
   * @param ctx - 프레임 빌드 컨텍스트 (새 엔진 생성 추적용)
   */
  buildCellFrameEngines(parentFrame: FrameEngine, ctx: FrameBuildContext, skipAutoRowResolve = false): void {
    const placements = this._gridResolution?.placements ?? [];
    for (const placement of placements) {
      const rowEngine = this._rowEngines[placement.gridRow];
      if (!rowEngine) continue;

      const placementIdx = rowEngine.cellEngines.findIndex(
        ce => ce.x === placement.x && ce.y === (placement.y - rowEngine.y),
      );
      if (placementIdx < 0) continue;
      const cellEngine = rowEngine.cellEngines[placementIdx];

      const cellChildren = placement.cell.children;
      if (!cellChildren || cellChildren.length === 0) {
        cellEngine.frameEngine = null;
        continue;
      }

      const cellFrameData = cellChildren.length === 1
        ? cellChildren[0]
        : { type: 'frame' as const, left: 0, top: 0, width: 1, height: 1, children: cellChildren };
      const cellFrameEngine = parentFrame.buildCellFrameEngine(cellFrameData, cellEngine, ctx);
      cellEngine.frameEngine = cellFrameEngine;
    }

    let didRelayoutCells = false;
    // Pass 2: heightMode === 'at-least' 행이 있으면 셀 콘텐츠 높이를 측정해 행 높이를 재계산
    // 행 확장으로 인해 기존 Pass 1 높이 아래에 있던 오버랩 요소와 새로 겹칠 수 있으므로 최대 2회 수렴시킨다.
    if (!skipAutoRowResolve && this._rowsData.some((r) => r.heightMode === 'at-least') && this._gridResolution) {
      const MAX_PASS2_ITERATIONS = 2;
      for (let iter = 0; iter < MAX_PASS2_ITERATIONS; iter++) {
        const currentPlacements = this._gridResolution?.placements ?? [];
        const cellHeightsMap = this._collectCellHeightsMap();
        const prevRowHeights = this._gridResolution?.rowHeights ?? [];
        const nextRowHeights = resolveAutoRowHeights(
          this._rowsData,
          currentPlacements,
          cellHeightsMap,
          prevRowHeights,
        );
        const changed = nextRowHeights.some((h, i) => Math.abs(h - (prevRowHeights[i] ?? 0)) > TABLE_LAYOUT_EPSILON);
        if (!changed) break;
        didRelayoutCells = true;
        this.layout(undefined, nextRowHeights);
        for (const row of this._rowEngines) {
          for (const cell of row.cellEngines) {
            if (cell.frameEngine) {
              cell.frameEngine.layout(ctx);
              this.layoutCellTextFrames(cell.frameEngine);
            }
          }
        }
      }
    }

    // Pass 2 재레이아웃이 생략된 경우에도 buildCellFrameEngine에서 갱신된
    // 셀 내부 TextFrameEngine의 _dirty 상태를 커밋하여 extractData 시 DirtyPendingError를 방지한다.
    if (!didRelayoutCells) {
      for (const row of this._rowEngines) {
        for (const cell of row.cellEngines) {
          if (cell.frameEngine) {
            this.layoutCellTextFrames(cell.frameEngine);
          }
        }
      }
    }

    for (const row of this._rowEngines) {
      for (const cell of row.cellEngines) {
        cell._markClean();
      }
    }
  }

  private _collectCellHeightsMap(): Map<CellPlacement, number> {
    const cellHeightsMap = new Map<CellPlacement, number>();
    const placements = this._gridResolution?.placements ?? [];
    for (const placement of placements) {
      const rowEngine = this._rowEngines[placement.gridRow];
      if (!rowEngine) continue;
      const cellEngine = rowEngine.cellEngines.find(
        (ce) => ce.x === placement.x && ce.y === placement.y - rowEngine.y,
      );
      if (cellEngine) {
        cellHeightsMap.set(placement, measureCellRequiredHeightMm(cellEngine));
      }
    }
    return cellHeightsMap;
  }

  /**
   * 특정 행의 리사이즈 경계(`contentMinHeight`, `maxHeight`)를 반환한다.
   *
   * `heightMode === 'at-least'` 행의 경우 `height`를 `MIN_TABLE_ROW_HEIGHT`로
   * 가정한 상태로 `resolveAutoRowHeights()`를 계산하여 단일 행 및 `rowspan > 1`
   * 셀이 요구하는 실제 최소 콘텐츠 높이를 산출한다.
   */
  getRowResizeBounds(rowIndex: number): { contentMinHeight: number; maxHeight: number } {
    const row = this._rowsData[rowIndex];
    if (!row) {
      return { contentMinHeight: MIN_TABLE_ROW_HEIGHT, maxHeight: Infinity };
    }
    const maxHeight =
      row.maxHeight !== undefined && row.maxHeight > 0
        ? Math.max(row.maxHeight, MIN_TABLE_ROW_HEIGHT)
        : Infinity;
    if (row.heightMode !== 'at-least' || !this._gridResolution) {
      return { contentMinHeight: MIN_TABLE_ROW_HEIGHT, maxHeight };
    }

    const placements = this._gridResolution.placements;
    const cellHeightsMap = this._collectCellHeightsMap();

    const probeRows = this._rowsData.map((r, idx) =>
      idx === rowIndex ? { ...r, height: MIN_TABLE_ROW_HEIGHT } : r,
    );
    const probeBaseHeights = this._gridResolution.rowHeights.map((h, idx) =>
      idx === rowIndex ? MIN_TABLE_ROW_HEIGHT : h,
    );
    const resolved = resolveAutoRowHeights(probeRows, placements, cellHeightsMap, probeBaseHeights);
    return {
      contentMinHeight: resolved[rowIndex] ?? MIN_TABLE_ROW_HEIGHT,
      maxHeight,
    };
  }

  /**
   * 셀 내부 프레임 트리의 모든 `TextFrameEngine`에 대해 `layoutText()`를 실행한다.
   * (`PageEngine.layout()` 이후에 `TableStoryEngine` 또는 Pass 2가 셀 프레임을
   * 재구축/재배치할 때 `columnContents`가 비어 있거나 stale해지는 것을 방지한다.)
   */
  layoutCellTextFrames(frame: FrameEngine): void {
    for (const child of frame.childEngines) {
      if (typeof (child as { layoutText?: unknown }).layoutText === 'function') {
        (child as unknown as TextFrameEngine).layoutText();
      } else if (child instanceof FrameEngine) {
        this.layoutCellTextFrames(child);
      }
    }
  }

  /**
   * 테이블 그리드를 해석하고 셀 배치를 계산한다.
   * `resolveTableGrid()`를 호출하고 결과를 행/셀 엔진에 분배.
   * 보더 면 저장소를 그리드 크기에 맞춰 구축한다.
   */
  layout(rowsData?: TableRowData[], resolvedRowHeights?: readonly number[]): void {
    if (!this._parentFrame) {
      throw createNoParentError('TableEngine', 'appendChildContentEngine');
    }
    if (rowsData !== undefined) {
      this._rowsData = rowsData;
    }
    const parentAbsRect = this._parentFrame.absRect;
    const contentWidth = parentAbsRect.absWidth - this._parentFrame.paddingLeft - this._parentFrame.paddingRight;
    const contentHeight = parentAbsRect.absHeight - this._parentFrame.paddingTop - this._parentFrame.paddingBottom;

    const rows = this._rowsData;
    this._gridResolution = resolveTableGrid(
      rows,
      contentWidth,
      contentHeight,
      this._data.colWidths,
      {
        ...(this._data.rowSizing !== undefined ? { rowSizing: this._data.rowSizing } : {}),
        ...(resolvedRowHeights !== undefined ? { resolvedRowHeights } : {}),
      },
    );

    const rowCount = this._gridResolution.rowCount;
    const colCount = this._gridResolution.colCount;
    this._borderStore = TableBorderStore.create(rowCount, colCount, this._data.borders);

    // 기존 셀 엔진의 frameEngine 참조를 보존하기 위한 맵.
    // layout()이 재호출될 때마다 새 TableCellEngine이 생성되므로,
    // cellLabel을 키로 기존 frameEngine을 새 셀 엔진에 복원한다.
    const prevFrameEngines = new Map<string, FrameEngine | null>();
    for (const oldCell of this.cellEngines) {
      prevFrameEngines.set(oldCell.cellLabel, oldCell.frameEngine);
    }

    // 행 엔진 구축
    this._rowEngines = rows.map(() => new TableRowEngine());

    // 각 행에 메트릭 주입
    for (let r = 0; r < rows.length && r < this._gridResolution.rowHeights.length; r++) {
      const rowHeight = this._gridResolution.rowHeights[r];
      const y = this._gridResolution.rowHeights.slice(0, r).reduce((sum, h) => sum + h, 0);
      const rowLabel = TableEngine._indexToRowLabel(r);
      this._rowEngines[r].setRowMetrics(y, rowHeight, contentWidth, r, rowLabel, rows[r].id, rows[r]);

      // 셀 엔진 구축
      const rowPlacements = this._gridResolution.placements.filter(p => p.gridRow === r);
      const cellEngines = rowPlacements.map((p) => {
        const cellEngine = new TableCellEngine();
        const trY = y;
        const cellData = p.cell;
        const cellLabel = TableEngine._buildCellLabel(rowLabel, p.gridCol);
        const labels = TableEngine._buildCellLabels(p);
        cellEngine.setCellMetrics(
          p.x,
          p.y - trY,
          p.width,
          p.height,
          cellLabel,
          labels,
          cellData,
          trY,
        );
        cellEngine.parentAbsRect = parentAbsRect;
        cellEngine._tableEngine = this;
        cellEngine._gridCalculator = GridCalculatorEngine.create({
          width: p.width,
          height: p.height,
          columns: 1,
          gap: 0,
          paddingTop: cellData?.paddingTop ?? 0,
          paddingRight: cellData?.paddingRight ?? 0,
          paddingBottom: cellData?.paddingBottom ?? 0,
          paddingLeft: cellData?.paddingLeft ?? 0,
          paragraphStyle: {},
          textStyle: {},
          isFrame: true,
        });
        // 기존 frameEngine 참조 복원 (Pass 2 등에서 새 TableCellEngine이 생성되므로 parent 참조도 동기화)
        if (prevFrameEngines.has(cellLabel)) {
          const restored = prevFrameEngines.get(cellLabel) ?? null;
          cellEngine.frameEngine = restored;
          if (restored && restored.parent !== cellEngine) {
            restored.parent = cellEngine;
          }
        }
        return cellEngine;
      });
      this._rowEngines[r].cellEngines = cellEngines;
    }
    for (const row of this._rowEngines) {
      for (const cell of row.cellEngines) {
        cell._markClean();
      }
    }
    this._dirty = false;
  }

  /**
   * 테이블의 printPostData를 생성한다 (mm 단위).
   *
   * DOM `table.element.ts` / `td.element.ts`의 printPostData와 동일한 구조:
   * 1. `table` 타입 항목 (borderEdges 포함)
   * 2. 각 셀별 `td` 타입 항목 (backgroundColor/backgroundOpacity/diagonals 포함)
   *    + 셀 내부 frameEngine의 printPostData
   *
   * @returns PrintPostData 배열 (mm 단위)
   */
  get printPostData(): PrintPostData[] {
    if (this._dirty) throw createDirtyError('TableEngine');
    const data: PrintPostData[] = [];
    const colorRegistry = this._getColorRegistry();
    const inkManager = this._getInkManager();
    const parentAbsRect = this._parentFrame.absRect;
    // 계약 (docs/ENGINE.md § 13.3): 소유 프레임 회전 시 모든 지면 절대
    // 좌표(borderEdges/td rect/diagonals)에 T 적용. 소비 좌표는 지면 절대이므로
    // 승격된 absTransformS를 사용한다 (프레임-로컬 absTransform 적용 시 조상
    // 병진 이중 적용). 회전 없으면 기존 경로 (byte-identical).
    const tableTransform = this._parentFrame.absTransformS;
    const rotated = !!tableTransform &&
      (Math.abs(tableTransform.b) > 1e-9 || Math.abs(tableTransform.c) > 1e-9);
    const tPoint = (x: number, y: number): { x: number; y: number } =>
      rotated ? applyTransform(tableTransform, x, y) : { x, y };
    const tableRotation = rotated ? effectiveRotationDeg(tableTransform) : undefined;

    // 1. table 항목 + borderEdges
    const borderEdges: PrintPostBorderEdge[] = [];
    if (this._gridResolution && this._borderStore) {
      const segments = this._borderStore.toSegments(
        this._gridResolution.rowHeights,
        this._gridResolution.colWidths,
      );
      for (const seg of segments) {
        const rawSegColor =
          typeof seg.color === "string" && seg.color.trim() !== "" ? seg.color : SYSTEM_SWATCH_BLACK;
        if (isSkippableShapePaintColorName(rawSegColor)) continue;
        const segOrigin = tPoint(parentAbsRect.absLeft + seg.x, parentAbsRect.absTop + seg.y);
        const edgeColorSpec = resolveOptionalPrintColorSpec(colorRegistry, rawSegColor, {
          ...(seg.tint !== undefined ? { tint: seg.tint } : {}),
          ...(seg.overprint !== undefined ? { overprint: seg.overprint } : {}),
          isTextOrLine: true,
          ...(inkManager !== undefined ? { inkManager } : {}),
        });
        borderEdges.push({
          direction: seg.direction,
          x: segOrigin.x,
          y: segOrigin.y,
          length: seg.length,
          width: seg.width,
          color: resolveOptionalPrintCmyk(colorRegistry, rawSegColor) ?? { ...DEFAULT_COLOR_CMYK },
          ...(edgeColorSpec !== undefined ? { colorSpec: edgeColorSpec } : {}),
          style: seg.style,
          lineIndex: seg.lineIndex,
        });
      }
    }

    const tableRectOrigin = tPoint(parentAbsRect.absLeft, parentAbsRect.absTop);
    data.push({
      data: this._data,
      rect: {
        x: tableRectOrigin.x,
        y: tableRectOrigin.y,
        width: parentAbsRect.absWidth,
        height: this.isNaturalSizing ? this.totalHeightMm : parentAbsRect.absHeight,
      },
      ...(borderEdges.length > 0 && { borderEdges }),
      ...(this._gridResolution?.rowCount !== undefined && { tableRowCount: this._gridResolution.rowCount }),
      ...(this._gridResolution?.colCount !== undefined && { tableColCount: this._gridResolution.colCount }),
      ...(tableRotation !== undefined && Math.abs(tableRotation) >= 1e-9
        ? { rotation: tableRotation }
        : {}),
    });

    // 2. 각 셀별 td 항목 + 내부 frame printPostData
    for (const rowEngine of this._rowEngines) {
      for (const cellEngine of rowEngine.cellEngines) {
        const cellData = cellEngine.cellData;
        const cellAbsRect = cellEngine.absRect;

        const diagonals: PrintPostDiagonal[] = [];
        const diagWidth = cellData?.diagonalWidth ?? 0.1;
        const rawDiagonalColor =
          typeof cellData?.diagonalColor === "string" && cellData.diagonalColor.trim() !== ""
            ? cellData.diagonalColor
            : undefined;
        if (
          cellData?.diagonals &&
          cellData.diagonals.length > 0 &&
          isPositiveFiniteNumber(diagWidth) &&
          rawDiagonalColor !== undefined &&
          !isSkippableShapePaintColorName(rawDiagonalColor)
        ) {
          const diagColor = resolveOptionalPrintCmyk(colorRegistry, rawDiagonalColor) ?? { ...DEFAULT_COLOR_CMYK };
          const diagColorSpec = resolveOptionalPrintColorSpec(colorRegistry, rawDiagonalColor, {
            ...(cellData.diagonalTint !== undefined ? { tint: cellData.diagonalTint } : {}),
            ...(cellData.diagonalOverprint !== undefined ? { overprint: cellData.diagonalOverprint } : {}),
            isTextOrLine: true,
            ...(inkManager !== undefined ? { inkManager } : {}),
          });

          // 대각선 끝점을 보더 안쪽 가장자리로 보정한다 (EDITING_TABLE.md 9.4 정렬 규칙).
          // 셀 경계(absLeft/absTop/absRight/absBottom)에서 보더 두께만큼 안쪽으로 당긴다.
          // 외곽 면은 전체 두께, 내부 면은 절반만큼 당긴다.
          const grid = this._gridResolution;
          const store = this._borderStore;
          // cellEngine.y는 행-로컬(p.y - trY = 0)이므로 p.y와 비교하면 2행부터
          // 항상 미발견이다 — 셀 데이터 참조로 placement를 찾는다(스팬 포함).
          const placement = grid?.placements.find(p => p.cell === cellData);
          const gr = placement?.gridRow ?? 0;
          const gc = placement?.gridCol ?? 0;
          const spanR = placement?.spanRows ?? 1;
          const spanC = placement?.spanCols ?? 1;
          const rowCount = grid?.rowCount ?? 0;
          const colCount = grid?.colCount ?? 0;

          const maxHWidth = (line: number, fromCol: number, toCol: number): number => {
            if (!store) return 0;
            let max = 0;
            for (let c = fromCol; c <= toCol; c++) {
              const w = store.getHFace(line, c).width;
              if (w > max) max = w;
            }
            return max;
          };
          const maxVWidth = (fromRow: number, toRow: number, line: number): number => {
            if (!store) return 0;
            let max = 0;
            for (let r = fromRow; r <= toRow; r++) {
              const w = store.getVFace(r, line).width;
              if (w > max) max = w;
            }
            return max;
          };

          // 상단: line=gr. 외곽(gr===0)이면 전체 두께, 내부면 절반.
          const topW = maxHWidth(gr, gc, gc + spanC - 1);
          const topInset = gr === 0 ? topW : topW / 2;
          // 하단: line=gr+spanR. 외곽(gr+spanR===rowCount)이면 전체, 내부면 절반.
          const bottomW = maxHWidth(gr + spanR, gc, gc + spanC - 1);
          const bottomInset = gr + spanR === rowCount ? bottomW : bottomW / 2;
          // 좌측: line=gc. 외곽(gc===0)이면 전체, 내부면 절반.
          const leftW = maxVWidth(gr, gr + spanR - 1, gc);
          const leftInset = gc === 0 ? leftW : leftW / 2;
          // 우측: line=gc+spanC. 외곽(gc+spanC===colCount)이면 전체, 내부면 절반.
          const rightW = maxVWidth(gr, gr + spanR - 1, gc + spanC);
          const rightInset = gc + spanC === colCount ? rightW : rightW / 2;

          const sx1 = cellAbsRect.absLeft + leftInset;
          const sy1 = cellAbsRect.absTop + topInset;
          const sx2 = cellAbsRect.absLeft + cellAbsRect.absWidth - rightInset;
          const sy2 = cellAbsRect.absTop + cellAbsRect.absHeight - bottomInset;
          const topLeft = tPoint(sx1, sy1);
          const topRight = tPoint(sx2, sy1);
          const dxLocal = sx2 - sx1;
          const dyLocal = sy2 - sy1;
          for (const dir of cellData.diagonals) {
            if (dir === 'tl-br') {
              diagonals.push({
                direction: 'tl-br',
                x1: topLeft.x,
                y1: topLeft.y,
                x2: topLeft.x + dxLocal,
                y2: topLeft.y + dyLocal,
                width: diagWidth,
                color: diagColor,
                ...(diagColorSpec !== undefined ? { colorSpec: diagColorSpec } : {}),
              });
            } else {
              diagonals.push({
                direction: 'tr-bl',
                x1: topRight.x,
                y1: topRight.y,
                x2: topRight.x - dxLocal,
                y2: topRight.y + dyLocal,
                width: diagWidth,
                color: diagColor,
                ...(diagColorSpec !== undefined ? { colorSpec: diagColorSpec } : {}),
              });
            }
          }
        }

        const cellOrigin = tPoint(cellAbsRect.absLeft, cellAbsRect.absTop);
        const rawCellBg = cellData?.backgroundColor;
        const resolvedBg = resolveOptionalPrintCmyk(colorRegistry, rawCellBg);
        const resolvedBgSpec = resolveOptionalPrintColorSpec(colorRegistry, rawCellBg, {
          ...(cellData?.backgroundTint !== undefined ? { tint: cellData.backgroundTint } : {}),
          ...(cellData?.backgroundOverprint !== undefined ? { overprint: cellData.backgroundOverprint } : {}),
          isTextOrLine: false,
          ...(inkManager !== undefined ? { inkManager } : {}),
        });
        data.push({
          ...(resolvedBg !== undefined && { backgroundColor: resolvedBg }),
          ...(resolvedBgSpec !== undefined && { backgroundColorSpec: resolvedBgSpec }),
          ...(cellData?.backgroundOpacity !== undefined && { backgroundOpacity: cellData.backgroundOpacity }),
          data: cellData ?? { type: 'td', children: [] },
          rect: {
            x: cellOrigin.x,
            y: cellOrigin.y,
            width: cellAbsRect.absWidth,
            height: cellAbsRect.absHeight,
          },
          ...(diagonals.length > 0 && { diagonals }),
          ...(tableRotation !== undefined && Math.abs(tableRotation) >= 1e-9
            ? { rotation: tableRotation }
            : {}),
        });

        const frameEngine = cellEngine.frameEngine;
        if (frameEngine) {
          data.push(...frameEngine.printPostData);
        }
      }
    }

    if (this.isOverset) {
      const frameClipRect = {
        x: tableRectOrigin.x,
        y: tableRectOrigin.y,
        width: parentAbsRect.absWidth,
        height: parentAbsRect.absHeight,
      };
      const hasRotation = tableRotation !== undefined && Math.abs(tableRotation) >= 1e-9;
      const rad = hasRotation ? (tableRotation * Math.PI) / 180 : 0;
      const cosA = hasRotation ? Math.cos(rad) : 1;
      const sinA = hasRotation ? Math.sin(rad) : 0;
      for (const item of data) {
        if (item.clipRect) {
          if (!hasRotation) {
            const x1 = Math.max(item.clipRect.x, frameClipRect.x);
            const y1 = Math.max(item.clipRect.y, frameClipRect.y);
            const x2 = Math.min(item.clipRect.x + item.clipRect.width, frameClipRect.x + frameClipRect.width);
            const y2 = Math.min(item.clipRect.y + item.clipRect.height, frameClipRect.y + frameClipRect.height);
            item.clipRect = {
              x: x1,
              y: y1,
              width: Math.max(0, x2 - x1),
              height: Math.max(0, y2 - y1),
            };
          } else {
            // 회전 좌표계에서는 tableRectOrigin 기준 로컬 좌표로 역변환하여 교차 후 다시 페이지 좌표로 복원한다.
            const dx = item.clipRect.x - tableRectOrigin.x;
            const dy = item.clipRect.y - tableRectOrigin.y;
            const localX = dx * cosA + dy * sinA;
            const localY = -dx * sinA + dy * cosA;
            const ix1 = Math.max(localX, 0);
            const iy1 = Math.max(localY, 0);
            const ix2 = Math.min(localX + item.clipRect.width, parentAbsRect.absWidth);
            const iy2 = Math.min(localY + item.clipRect.height, parentAbsRect.absHeight);
            item.clipRect = {
              x: tableRectOrigin.x + ix1 * cosA - iy1 * sinA,
              y: tableRectOrigin.y + ix1 * sinA + iy1 * cosA,
              width: Math.max(0, ix2 - ix1),
              height: Math.max(0, iy2 - iy1),
            };
          }
        } else {
          item.clipRect = frameClipRect;
        }
      }
    }

    // 프레임 하단 각주 스트림(WU-F2/F4) — 표준 text-frame 엔트리 1건으로 방출한다.
    // 인쇄 좌표는 표 엔트리와 동일한 S→P 승품 변환(absTransformS)과 프레임 콘텐츠
    // 박스 기준이며, pdf-gen의 text-frame 경로가 chars/decorations/footnoteRules를
    // 소비한다. 각주가 없으면 엔트리를 방출하지 않는다(omit-when-empty, byte-identity).
    const footnoteArea = this._tableFootnoteArea;
    if (footnoteArea !== undefined && footnoteArea.result.blocks.length > 0) {
      const contentAbs = this._parentFrame.contentAbsRect;
      const liveInkManager = this._getInkManager() ?? footnoteArea.resources.inkManager;
      const parts = buildFootnotePrintParts({
        glyphAreas: buildTableFootnoteGlyphAreas(this),
        absLeftMm: contentAbs.absLeft,
        absTopMm: contentAbs.absTop,
        absTransform: tableTransform,
        colorRegistry: footnoteArea.resources.colorRegistry,
        fontLoader: footnoteArea.resources.fontLoader,
        ...(liveInkManager !== undefined ? { inkManager: liveInkManager } : {}),
        fnEffText: footnoteArea.metricsEngine.resolveFootnoteEffectiveStyles().textStyle,
        fallbackTextStyle: footnoteArea.metricsEngine.declaredTextStyle,
        fallbackInheritStyle: footnoteArea.metricsEngine.inheritStyle,
        frameEffectiveText: footnoteArea.metricsEngine.effectiveTextStyle,
        widthRatio: footnoteArea.metricsEngine.widthRatio,
        spaceRatio: footnoteArea.metricsEngine.spaceRatio,
      });
      const origin = tPoint(contentAbs.absLeft, contentAbs.absTop);
      data.push({
        data: {
          type: "text-frame",
          id: `fn-stream-${this._data.id ?? ''}`,
          content: "",
          column: 1,
          gap: 0,
        },
        rect: { x: origin.x, y: origin.y, width: contentAbs.absWidth, height: contentAbs.absHeight },
        ...(parts.chars.length > 0 ? { chars: parts.chars } : {}),
        ...(parts.decorations.length > 0 ? { decorations: parts.decorations } : {}),
        ...(parts.rules.length > 0 ? { footnoteRules: parts.rules } : {}),
        ...(rotationFieldOf(tableTransform) !== undefined ? { rotation: tableRotation } : {}),
      });
    }

    return data;
  }

  /**
   * 행 인덱스를 행 라벨로 변환한다 (0 → "A", 1 → "B", ...).
   *
   * @param index - 행 인덱스
   * @returns 행 라벨 문자열
   */
  private static _indexToRowLabel(index: number): string {
    let label = '';
    let n = index;
    do {
      label = String.fromCharCode(65 + (n % 26)) + label;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return label;
  }

  /**
   * 셀 라벨을 생성한다 (예: "A1").
   *
   * @param rowLabel - 행 라벨
   * @param gridCol - 그리드 열 인덱스
   * @returns 셀 라벨 문자열
   */
  private static _buildCellLabel(rowLabel: string, gridCol: number): string {
    return `${rowLabel}${gridCol + 1}`;
  }

  /**
   * 셀이 커버하는 모든 라벨 목록을 생성한다.
   *
   * @param placement - 셀 배치 정보
   * @returns 커버하는 라벨 문자열 배열
   */
  private static _buildCellLabels(placement: GridResolution['placements'][number]): string[] {
    const labels: string[] = [];
    for (let dr = 0; dr < placement.spanRows; dr++) {
      const subRowLabel = TableEngine._indexToRowLabel(placement.gridRow + dr);
      for (let dc = 0; dc < placement.spanCols; dc++) {
        labels.push(`${subRowLabel}${placement.gridCol + dc + 1}`);
      }
    }
    return labels;
  }
}
