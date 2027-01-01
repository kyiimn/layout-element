/**
 * Node.js 호환 문서 레이아웃 계산 엔진 (루트).
 *
 * 기존 `LayoutPageElement`에서 수치 계산 로직을 추출한 순수 엔진.
 * - `ppm`을 외부 주입받아 하위 엔진으로 전파 (Locked Decision 1)
 * - `GridCalculatorEngine`으로 컬럼 그리드 계산
 * - 자식 `FrameEngine` 트리 자체 관리
 * - DOM 의존성 없음
 *
 * @file src/engine/page-engine.ts
 */

import type { PageData, FrameData, FrameRole, InheritStyle, NamedStyles, ParagraphStyle, TextStyle, PageVariableContext } from "@/types";
import type { AbsRect, FontLoaderEngine, ColorRegistryEngine, FrameEngineParent } from "./types";
import type { AbsTransform } from "./affine-transform";
import type { PrintPostData } from "@/types";
import { createDirtyError, removeFrameDataFromChildren } from "./types";
import type { FlipLayoutOptions, FrameMetricsById } from "./types";
import { GridCalculatorEngine } from "./grid-calculator-engine";
import { FrameEngine, type FrameBuildContext } from "./frame-engine";
import type { CrossPageInboundEntry } from "./cross-page-span";

/** 페이지의 불변 항등 변환 — absTransform 게터가 참조 안정성을 위해 재사용한다. */
const PAGE_IDENTITY_TRANSFORM: AbsTransform = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
import { ImageEngine } from "./image-engine";
import { TextFrameEngine } from "./text-frame-engine";
import { TableEngine, TableCellEngine } from "./table-engine";
import { prepareImageDecoder } from "./image-decoder";
import { computeLineHeightMm, resolveLineGap } from "./line-height";
import { filterOverlayCandidates } from "./overlay-filter";
import { foldNamedStyle, resolveNamedStyle, areStructuredValuesEqual } from "./style-resolver";
import { mergeCoupledTextColorLayer } from "./text-color-inheritance";
import { dataRecordsEqual } from "./data-merge";
import { DEFAULT_LINE_GAP_MODE, DEFAULT_FONT_SIZE } from "@/constants";

let _engineIdCounter = 0;

/**
 * `crypto.randomUUID()`를 사용할 수 있는 최소 인터페이스.
 * `lib.dom.d.ts`의 `Crypto` 타입에 대한 의존성을 제거하여
 * 엔진이 DOM lib 없이도 타입 체크가 가능하도록 한다.
 */
type CryptoUuid = {
  randomUUID(): string;
};

const generateEngineId = (): string => {
  _engineIdCounter++;
  const cryptoApi = (typeof globalThis !== 'undefined' && (globalThis as { crypto?: CryptoUuid }).crypto);
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  return 'eng-' + Date.now().toString(36) + '-' + _engineIdCounter.toString(36);
};

export { generateEngineId };

/**
 * 문서 전체의 레이아웃을 계산하는 루트 엔진.
 *
 * `ppm`을 외부에서 주입받아 (Locked Decision 1)
 * `GridCalculatorEngine`과 하위 `FrameEngine`으로 전파한다.
 * Node 환경에서 PDF 생성 시 ppm을 설정값으로 직접 전달.
 *
 * @example
 * const engine = PageEngine.create(
 *   { width: 257, height: 370, columns: 6, gap: 3, ... },
 *   3.78,  // ppm
 *   fontLoaderEngine,
 *   colorRegistryEngine,
 * );
 * engine.layout();
 * engine.childFrameEngines[0].absRect;  // 첫 번째 프레임의 절대 좌표
 */
export class PageEngine {
  private _data: PageData;
  private _ppm: number;
  private _fontLoader: FontLoaderEngine;
  /** @internal */ _colorRegistry: ColorRegistryEngine;
  private _gridCalculator: GridCalculatorEngine;
  private _childFrameEngines: FrameEngine[] = [];
  private _childrenData: FrameData[] = [];

  /**
   * 크로스페이지 드래그 중 임시 오버랩 회피 대상.
   *
   * 드래그 중인 frame은 아직 이 페이지의 엔진 트리에 없지만, 문단이 시각적으로
   * 회피해야 하므로 `_refreshTextFrameOverlays`와 DOM `render()` 경로가 이 목록을
   * `overlayElements`에 병합한다. 드래그 종료/드롭 시 비워져 실제 reparent로
   * 대체된다. (`TransientOverlay`를 `FrameEngine`으로 캐스팅해 보관한다.)
   */
  private _transientOverlays: FrameEngine[] = [];

  /**
   * 걸친 면으로 유입되는 스팬 프레임 레지스트리 (§4.3).
   *
   * **파생 상태** — 매 문서 레이아웃에서 소거 후 재생성되며 저장 데이터에
   * 유입되지 않는다. 엔진 기하 캐시와 무관하므로 `_generation`을 올리지 않는다.
   */
  private _crossPageInbound: CrossPageInboundEntry[] = [];

  /**
   * 다른 면 소속 프레임의 페이지-로컬 뷰 목록 (foreign overlay, §11.4).
   *
   * `FrameEngine.overlayElements`가 형제 목록과 병합하는 단일 게이트웨이의
   * 입력이다. 파생 상태 — 매 문서 레이아웃에서 재생성/클린업된다.
   */
  private _foreignOverlays: FrameEngine[] = [];

  /**
   * 크로스페이지 드래그 중인 프레임 id 집합 — `overlayElements`가 형제 목록에서
   * 이 id들을 제외하도록 한다. 드래그 프레임의 커밋 위치는 stale하므로 소스 면
   * 문단이 stale 형제를 회피(잔상)하지 않아야 한다. `DocumentEngine`이 드래그 중
   * transient overlay로부터 산출해 전파한다.
   */
  private _draggedFrameIds: ReadonlySet<string> = new Set();

  /**
   * 문서 기본 스타일 (문서→페이지 상속용).
   *
   * `DocumentEngine.adoptPageEngines()`가 주입한다. effective 스타일
   * (`effectiveParagraphStyle`/`effectiveTextStyle`)은
   * `{ ...docDefaults, ...ownData }` 순서로 병합한다 — 페이지 주입값이
   * 문서 기본값을 오버라이드한다. `extractData`는 주입값만 반환하므로
   * 왕복 보존이 유지된다.
   */
  docDefaults: {
    styleName?: string;
    paragraphStyle?: ParagraphStyle;
    textStyle?: TextStyle;
    styles?: NamedStyles;
    inkManager?: import("@/types").InkManagerConfig;
  } = {};

  /** Generation counter — incremented on data/ppm change. Used by child FrameEngine for cache invalidation. */
  private _generation: number = 0;

  /** layout() 호출 시 새 엔진이 생성/추가되었는지 여부. _syncEngineIdsToDom 스킵 판단용. */
  private _newEnginesCreated: boolean = false;

  private _dirty: boolean = false;

  /** 런타임 투영된 마스터 프레임 데이터 목록 (extractData에서는 제외됨) */
  private _masterProjectedData: FrameData[] = [];

  /** 페이지별 동적 텍스트 변수 문맥 */
  private _variableContext: PageVariableContext | undefined = undefined;

  /**
   * 정적 팩토리 메서드.
   *
   * @param data - 문서 데이터
   * @param fontLoader - Node 호환 폰트 로더
   * @param colorRegistry - Node 호환 색상 레지스트리
   * @param ppm - pixels-per-mm. 옵셔널 (엔진 연산에 사용되지 않음, 브라우저 호환용).
   * @returns PageEngine 인스턴스
   */
  static create(
    data: PageData,
    fontLoader: FontLoaderEngine,
    colorRegistry: ColorRegistryEngine,
    ppm?: number,
  ): PageEngine {
    return new this(data, fontLoader, colorRegistry, ppm);
  }

  private constructor(
    data: PageData,
    fontLoader: FontLoaderEngine,
    colorRegistry: ColorRegistryEngine,
    ppm?: number,
  ) {
    this._data = data;
    this._ppm = ppm ?? 0;
    this._fontLoader = fontLoader;
    this._colorRegistry = colorRegistry;
    this._gridCalculator = this._createGridCalculator();
  }

  /**
   * 문서 데이터를 설정한다.
   *
   * 기하 필드(`width`/`height`/`columns`/`gap`/`padding*`)가 변경된 경우에만
   * `_gridCalculator`를 재생성하고 `_generation`을 증가시켜
   * 하위 `FrameEngine`의 `absRect` 캐시를 무효화한다.
   * 비기하 필드(`paragraphStyle`/`textStyle` 등)만 변경된 경우
   * 그리드 계산기와 generation을 유지하여 캐시 히트율을 높인다.
   *
   * @param d - 새 문서 데이터
   */
  set data(d: PageData) {
    const old = this._data;
    const geomChanged =
      old.width !== d.width ||
      old.height !== d.height ||
      old.columns !== d.columns ||
      old.gap !== d.gap ||
      old.paddingTop !== d.paddingTop ||
      old.paddingRight !== d.paddingRight ||
      old.paddingBottom !== d.paddingBottom ||
      old.paddingLeft !== d.paddingLeft;
    this._data = d;
    if (geomChanged) {
      this._gridCalculator = this._createGridCalculator();
      this._generation++;
    }
  }

  /** 현재 문서 데이터 */
  get data(): PageData {
    return this._data;
  }

  /**
   * 엔진이 현재 관리 중인 상태에서 PageData를 추출한다.
   *
   * `children`은 자식 프레임 엔진의 `extractData`에서 동적으로 조립한다.
   *
   * @returns 엔진 현재 상태 기반의 PageData
   */
  get extractData(): PageData {
    if (this._dirty) throw createDirtyError('PageEngine');
    // bleed는 omit-when-zero — 0/음수/비숫자는 키를 방출하지 않는다 (T1·T8).
    const {
      bleedTop,
      bleedRight,
      bleedBottom,
      bleedLeft,
      detachedMasterFrameIds,
      marginOverridden,
      guides,
      ...rest
    } = this._data;
    return {
      ...rest,
      ...(bleedTop !== undefined && bleedTop > 0 && { bleedTop }),
      ...(bleedRight !== undefined && bleedRight > 0 && { bleedRight }),
      ...(bleedBottom !== undefined && bleedBottom > 0 && { bleedBottom }),
      ...(bleedLeft !== undefined && bleedLeft > 0 && { bleedLeft }),
      ...(detachedMasterFrameIds && detachedMasterFrameIds.length > 0 && { detachedMasterFrameIds }),
      ...(marginOverridden === true && rest.masterId !== undefined && { marginOverridden: true }),
      ...(guides && guides.length > 0 && { guides }),
      paddingTop: this.paddingTop,
      paddingRight: this.paddingRight,
      paddingBottom: this.paddingBottom,
      paddingLeft: this.paddingLeft,
      children: this._childFrameEngines.filter((e) => !e.isMasterProjected).map(e => e.extractData),
    };
  }

  /** 현재 페이지의 동적 텍스트 변수 문맥 */
  get variableContext(): PageVariableContext | undefined {
    return this._variableContext;
  }

  /** 런타임 투영된 마스터 프레임 엔진 목록 */
  get masterProjectedEngines(): FrameEngine[] {
    return this._childFrameEngines.filter((e) => e.isMasterProjected);
  }

  /**
   * 마스터 투영 프레임 및 동적 텍스트 변수 문맥을 설정한다.
   * 변경이 있을 때만 `_dirty` 및 하위 `TextFrameEngine` 캐시를 무효화한다.
   */
  setMasterContext(
    projectedFrames: FrameData[],
    variableContext: PageVariableContext,
  ): boolean {
    const projChanged = !areStructuredValuesEqual(this._masterProjectedData, projectedFrames);
    const prevCtx = this._variableContext;
    const ctxChanged =
      prevCtx?.pageNumber !== variableContext.pageNumber ||
      prevCtx?.pageCount !== variableContext.pageCount ||
      prevCtx?.sectionName !== variableContext.sectionName ||
      prevCtx?.chapterNumber !== variableContext.chapterNumber ||
      !dataRecordsEqual(prevCtx?.dataRecord, variableContext.dataRecord);

    if (!projChanged && !ctxChanged) return false;

    if (projChanged) {
      this._masterProjectedData = projectedFrames;
      this._dirty = true;
    }

    let varAffected = false;
    if (ctxChanged) {
      this._variableContext = variableContext;
      varAffected = this._applyVariableContextToTree(variableContext);
      if (varAffected) {
        this._dirty = true;
      }
    }

    return projChanged || varAffected;
  }

  private _applyVariableContextToTree(variableContext: PageVariableContext): boolean {
    let varAffected = false;
    const updateSubtreeVarCtx = (frames: FrameEngine[]): void => {
      for (const fe of frames) {
        for (const ce of fe.childEngines) {
          if (ce instanceof TextFrameEngine) {
            if (ce.updateVariableContext(variableContext)) {
              varAffected = true;
            }
          } else if (ce instanceof FrameEngine) {
            updateSubtreeVarCtx([ce]);
          }
        }
      }
    };
    updateSubtreeVarCtx(this._childFrameEngines);
    return varAffected;
  }

  /** 주입된 pixels-per-mm */
  get ppm(): number {
    return this._ppm;
  }

  set ppm(v: number) {
    this._ppm = v;
    this._generation++;
  }

  /** Generation counter (캐시 무효화 감지용) */
  get generation(): number {
    return this._generation;
  }

  /** 문서 너비 (mm) */
  get width(): number {
    return this._data.width;
  }

  /** 문서 높이 (mm) */
  get height(): number {
    return this._data.height;
  }

  /** 패딩 (mm) */
  get paddingTop(): number { return this._data.paddingTop ?? 0; }
  get paddingRight(): number { return this._data.paddingRight ?? 0; }
  get paddingBottom(): number { return this._data.paddingBottom ?? 0; }
  get paddingLeft(): number { return this._data.paddingLeft ?? 0; }

  get columns(): number | number[] { return this._data.columns; }
  get gap(): number | number[] { return this._data.gap; }
  get paragraphStyle(): ParagraphStyle { return this._data.paragraphStyle; }
  get textStyle(): TextStyle { return this._data.textStyle; }
  get styleName(): string | undefined { return this._data.styleName; }

  /** 문서 기본값(styleName 포함) + 페이지 주입값(styleName 포함) 병합 문단 스타일 (내부 소비용). */
  get effectiveParagraphStyle(): ParagraphStyle {
    const docNamed = this.docDefaults.styleName
      ? resolveNamedStyle(this.docDefaults.styleName, this.docDefaults.styles, "paragraph")?.paragraphStyle
      : undefined;
    const pageNamed = this._data.styleName
      ? resolveNamedStyle(this._data.styleName, this.docDefaults.styles, "paragraph")?.paragraphStyle
      : undefined;
    return {
      ...docNamed,
      ...this.docDefaults.paragraphStyle,
      ...pageNamed,
      ...this._data.paragraphStyle,
    };
  }

  /** 문서 기본값(styleName 포함) + 페이지 주입값(styleName 포함) 병합 텍스트 스타일 (내부 소비용). */
  get effectiveTextStyle(): TextStyle {
    const docNamed = this.docDefaults.styleName
      ? resolveNamedStyle(this.docDefaults.styleName, this.docDefaults.styles, "paragraph")?.textStyle
      : undefined;
    const pageNamed = this._data.styleName
      ? resolveNamedStyle(this._data.styleName, this.docDefaults.styles, "paragraph")?.textStyle
      : undefined;
    let merged: TextStyle = {};
    if (docNamed) merged = mergeCoupledTextColorLayer(merged, docNamed);
    if (this.docDefaults.textStyle) {
      merged = mergeCoupledTextColorLayer(merged, this.docDefaults.textStyle);
    }
    if (pageNamed) merged = mergeCoupledTextColorLayer(merged, pageNamed);
    if (this._data.textStyle) {
      merged = mergeCoupledTextColorLayer(merged, this._data.textStyle);
    }
    return merged;
  }

  // ── 개별 setter (dirty 표시만, layout() 호출 시 원자 반영) ──

  set width(value: number) {
    if (this._data.width === value) return;
    this._data = { ...this._data, width: value };
    this._gridCalculator = this._createGridCalculator();
    this._generation++;
    this._dirty = true;
  }

  set height(value: number) {
    if (this._data.height === value) return;
    this._data = { ...this._data, height: value };
    this._gridCalculator = this._createGridCalculator();
    this._generation++;
    this._dirty = true;
  }

  set paddingTop(value: number) {
    if ((this._data.paddingTop ?? 0) === value) return;
    this._data = { ...this._data, paddingTop: value };
    this._gridCalculator = this._createGridCalculator();
    this._generation++;
    this._dirty = true;
  }

  set paddingRight(value: number) {
    if ((this._data.paddingRight ?? 0) === value) return;
    this._data = { ...this._data, paddingRight: value };
    this._gridCalculator = this._createGridCalculator();
    this._generation++;
    this._dirty = true;
  }

  set paddingBottom(value: number) {
    if ((this._data.paddingBottom ?? 0) === value) return;
    this._data = { ...this._data, paddingBottom: value };
    this._gridCalculator = this._createGridCalculator();
    this._generation++;
    this._dirty = true;
  }

  set paddingLeft(value: number) {
    if ((this._data.paddingLeft ?? 0) === value) return;
    this._data = { ...this._data, paddingLeft: value };
    this._gridCalculator = this._createGridCalculator();
    this._generation++;
    this._dirty = true;
  }

  set columns(value: number | number[]) {
    if (this._data.columns === value) return;
    this._data = { ...this._data, columns: value };
    this._gridCalculator = this._createGridCalculator();
    this._generation++;
    this._dirty = true;
  }

  set gap(value: number | number[]) {
    if (this._data.gap === value) return;
    this._data = { ...this._data, gap: value };
    this._gridCalculator = this._createGridCalculator();
    this._generation++;
    this._dirty = true;
  }

  set paragraphStyle(value: ParagraphStyle) {
    if (this._data.paragraphStyle === value) return;
    this._data = { ...this._data, paragraphStyle: value };
    this._dirty = true;
  }

  set textStyle(value: TextStyle) {
    if (this._data.textStyle === value) return;
    this._data = { ...this._data, textStyle: value };
    this._dirty = true;
  }

  get dirty(): boolean {
    return this._dirty;
  }

  /** 그리드 계산기 */
  get gridCalculator(): GridCalculatorEngine {
    return this._gridCalculator;
  }

  /** 자식 프레임 엔진 목록 */
  get childFrameEngines(): FrameEngine[] {
    return this._childFrameEngines;
  }

  /**
   * 자식 프레임 엔진을 설정한다.
   * 엔진 트리를 구축할 때 호출.
   *
   * @param engines - 자식 프레임 엔진 배열
   */
  set childFrameEngines(engines: FrameEngine[]) {
    this._childFrameEngines = engines;
    this._generation++;
  }

  /**
   * 크로스페이지 드래그 중 임시 오버랩 회피 대상을 설정/해제하고 문단을 재래핑한다.
   *
   * 다중 선택 드래그에서 드래그 중인 frame이 여럿일 수 있으므로 배열을 받는다.
   *
   * @param overlays - 드래그 중인 frame들의 `TransientOverlay`(대상 페이지 로컬 rect).
   *   빈 배열이면 임시 오버레이를 해제한다.
   */
  setTransientOverlays(overlays: FrameEngine[]): void {
    this._transientOverlays = overlays;
    this._refreshTextFrameOverlays(this._childFrameEngines);
  }

  /** 현재 임시 오버랩 회피 대상 (드래그 중 0개 이상). */
  get transientOverlays(): readonly FrameEngine[] {
    return this._transientOverlays;
  }

  /** 이 면으로 유입되는 걸침 프레임 레지스트리 (파생, 읽기 전용). */
  get crossPageInbound(): readonly CrossPageInboundEntry[] {
    return this._crossPageInbound;
  }

  /**
   * 레지스트리를 교체한다 — `DocumentEngine._resolveCrossPage`만 호출한다.
   * 빈 배열 주입은 클린업(이전 스팬 소거)을 의미한다.
   */
  setCrossPageInbound(entries: CrossPageInboundEntry[]): void {
    this._crossPageInbound = entries;
  }

  /** 이 면으로 유입되는 foreign overlay 소스 (읽기 전용). */
  get foreignOverlays(): readonly FrameEngine[] {
    return this._foreignOverlays;
  }

  /**
   * foreign overlay 목록을 교체한다. 목록이 실제로 바뀐 경우에만
   * `_generation`을 올려 자식 프레임의 `overlayElements` 캐시를 무효화한다.
   */
  setForeignOverlays(overlays: FrameEngine[]): void {
    if (this._foreignOverlays.length === overlays.length
      && overlays.every((o, i) => o === this._foreignOverlays[i])) {
      return;
    }
    this._foreignOverlays = overlays;
    this._generation++;
  }

  /** 크로스페이지 드래그 중인 프레임 id 집합 (읽기 전용, `overlayElements` 소비). */
  get draggedFrameIds(): ReadonlySet<string> {
    return this._draggedFrameIds;
  }

  /**
   * 드래그 중인 프레임 id 집합을 교체한다. 집합이 실제로 바뀐 경우에만
   * `_generation`을 올려 자식 프레임의 `overlayElements` 캐시를 무효화한다.
   *
   * @param ids - 드래그 중인 프레임 id 집합
   * @returns 집합이 실제로 바뀌었는지 여부
   */
  setDraggedFrameIds(ids: ReadonlySet<string>): boolean {
    if (ids.size === this._draggedFrameIds.size
      && [...ids].every((id) => this._draggedFrameIds.has(id))) {
      return false;
    }
    this._draggedFrameIds = ids;
    this._generation++;
    return true;
  }

  /**
   * 걸침 해석 후 오버레이 문맥을 재동기화하고 비-스레드 텍스트 프레임을 재배치한다.
   * (§7.1-②-f — `_layoutThreads`가 stories만 처리하므로 명시 호출이 필요하다.)
   */
   refreshOverlaysAfterCrossPage(): void {
    this._refreshTextFrameOverlays(this._childFrameEngines, true);
  }

  /** 문서는 절대 좌표가 (0, 0)에서 시작 */
  get absRect(): AbsRect {
    return {
      absLeft: 0,
      absTop: 0,
      absWidth: this.width,
      absHeight: this.height,
    };
  }

  /**
   * S→P 아핀 변환 — 페이지는 회전하지 않으므로 항등 (docs/ENGINE.md § 13 §2).
   * `FrameEngineParent` 인터페이스 구현.
   *
   * 불변 싱글턴 반환 — 자식 FrameEngine.absTransform 캐시가 부모 변환을
   * **참조**로 감시하므로 매 조회 새 객체를 반환하면 캐시가 영구 미스로
   * 무효화 비용을 지불한다.
   *
   * `absTransform`(프레임-로컬 입력)과 `absTransformS`(S-abs 입력)가 동일
   * 싱글턴을 공유한다 — 페이지는 회전하지 않으므로 두 프레임의 원점이
   * 일치(페이지 absRect 원점은 문서 좌표계 기준)한다. 단, 페이지 absRect가
   * 비-제로 원점을 갖는 환경(embedding)에서는 FrameEngine.absTransformS만
   * 사용한다.
   */
  get absTransform(): AbsTransform {
    return PAGE_IDENTITY_TRANSFORM;
  }

  /**
   * S(지면 절대)→P 아핀 변환 — 페이지는 회전하지 않으므로 항등.
   * `FrameEngineParent` 인터페이스 구현 (§2.2 승격 계약).
   *
   * 불변 싱글턴 — 참조 안정성(자식 캐시 감시)을 위해 재사용한다.
   */
  get absTransformS(): AbsTransform {
    return PAGE_IDENTITY_TRANSFORM;
  }

  /** document 타입 여부 (항상 true) */
  get isDocument(): boolean {
    return true;
  }

  /** 문서 자체는 오버랩 요소가 없음 */
  get overlayElements(): FrameEngine[] {
    return [];
  }

  /**
   * 자신을 부모로 하는 직계 프레임 엔진 중 ID가 일치하는 것을 반환한다.
   * FrameEngineParent 인터페이스를 구현.
   */
  findFrameEngineById(id: string): FrameEngine | undefined {
    return this._childFrameEngines.find(e => e.data !== undefined && e.data !== null && e.data.id === id);
  }

  /**
   * 엔진 트리 전체에서 ID가 일치하는 엔진을 검색한다.
   *
   * FrameEngine, TextFrameEngine, ImageEngine, TableEngine 모두 검색 대상이다.
   * 테이블 셀 내부 프레임도 재귀적으로 순회한다.
   *
   * @param id - 검색할 엔진 ID
   * @returns 일치하는 엔진 또는 undefined
   */
  findEngineById(id: string): FrameEngine | TextFrameEngine | ImageEngine | TableEngine | undefined {
    return _findEngineByIdInFramees(this._childFrameEngines, id);
  }

  /**
   * 여러 ID의 엔진을 트리 1회 순회로 일괄 조회한다.
   *
   * 스레드 체인 배치(StoryEngine)와 DOM flush가 프레임마다 `findEngineById`를
   * 호출하면 조회 수 × 트리 크기로 증폭된다 — F개 프레임 조회를 단일 순회로
   * 수렴시킨다. 순회 순서와 첫 일치 우선 시맨틱은 `findEngineById`와 동일하다.
   * 캐시가 아니므로 엔진 트리 변이(reparent/제거의 직접 splice)에도 무효화
   * 문제가 없다.
   *
   * @param ids - 조회할 엔진 id 집합
   * @returns id → 엔진 맵 (미발견 id는 키 부재)
   */
  findEnginesByIds(ids: ReadonlySet<string>): Map<string, FrameEngine | TextFrameEngine | ImageEngine | TableEngine> {
    const out = new Map<string, FrameEngine | TextFrameEngine | ImageEngine | TableEngine>();
    if (ids.size === 0 || this._childFrameEngines.length === 0) return out;
    _collectEnginesByIdsInFramees(this._childFrameEngines, ids, out);
    return out;
  }

  /**
   * 역할(`role`)으로 프레임 엔진을 검색한다. 트리 전체를 재귀 순회하며 일치하는 모든 프레임를 반환한다.
   *
   * @param role - 검색할 프레임 역할 (예: `'body'`, `'title'`, `'image'`)
   * @returns 일치하는 프레임 엔진 배열 (빈 배열일 수 있음)
   */
  findFrameEnginesByRole(role: FrameRole): FrameEngine[] {
    return _findFrameEnginesByRoleInFramees(this._childFrameEngines, role);
  }

  /**
   * 페이지 내 표시 상태(`visible !== false`)인 모든 `TextFrameEngine`을 깊이 우선 트리 순서로 수집한다.
   */
  collectVisibleTextFrameEngines(): TextFrameEngine[] {
    const out: TextFrameEngine[] = [];
    _collectVisibleTextFrameEnginesInFrames(this._childFrameEngines, out);
    return out;
  }

  /**
   * 엔진 트리에서 특정 자식 엔진을 제거한다.
   *
   * 엔진 우선 원칙: DOM 요소 제거 시 엔진 트리 동기화는 엔진이 담당한다.
   * DOM `disconnectedCallback`에서 `parentElement`가 이미 null이므로,
   * `connectedCallback` 시점에 캐싱한 부모 엔진 참조를 통해 이 메서드를 호출한다.
   *
   * @param engine - 제거할 자식 엔진 (FrameEngine | TextFrameEngine | ImageEngine | TableEngine)
   * @param parentEngine - 해당 엔진의 부모 (FrameEngine | PageEngine | TableCellEngine)
   */
  removeChildEngine(
    engine: FrameEngine | TextFrameEngine | ImageEngine | TableEngine,
    parentEngine: FrameEngineParent,
  ): void {
    if (engine instanceof FrameEngine) {
      this._removeFrameFromParent(engine, parentEngine);
    } else {
      if (parentEngine instanceof FrameEngine) {
        const children = parentEngine.childEngines;
        const idx = children.indexOf(engine as TextFrameEngine | ImageEngine | TableEngine);
        if (idx >= 0) children.splice(idx, 1);
      }
    }
  }

  /** 외부 엔진(FrameEngine)에서 reparent 시 _childrenData에서 프레임 데이터를 제거하기 위한 internal API. */
  _removeFrameDataFromChildren(frameId: string): void {
    const [, updated] = removeFrameDataFromChildren(this._childrenData, frameId);
    this._childrenData = updated as FrameData[];
  }

  /**
   * 프레임 엔진을 자식으로 추가한다.
   *
   * 다른 부모 엔진에 속해 있던 프레임인 경우, 기존 부모에서 제거한 후 이 엔진의 자식으로 이동한다 (reparent).
   * 추가 후 `_dirty = true`를 표시하며, `layout()` 호출 시점에 트리에 반영된다.
   *
   * @param frameEngine - 추가할 프레임 엔진
   */
  appendChildFrameEngine(frameEngine: FrameEngine): void {
    const oldParent = frameEngine.parent;
    if (oldParent !== this) {
      this._removeFrameFromParent(frameEngine, oldParent);
      frameEngine.parent = this;
    }
    this._childFrameEngines = [...this._childFrameEngines, frameEngine];
    this._childrenData = [...this._childrenData, frameEngine.data];
    this._generation++;
    this._dirty = true;
  }

  /**
   * 프레임 엔진을 자식에서 제거한다.
   *
   * 제거 후 `_dirty = true`를 표시하며, `layout()` 호출 시점에 트리에 반영된다.
   *
   * @param frameEngine - 제거할 프레임 엔진
   */
  removeChildFrameEngine(frameEngine: FrameEngine): void {
    const idx = this._childFrameEngines.indexOf(frameEngine);
    if (idx < 0) return;
    this._childFrameEngines = this._childFrameEngines.filter((_, i) => i !== idx);
    if (frameEngine.data.id) {
      const [, updated] = removeFrameDataFromChildren(this._childrenData, frameEngine.data.id);
      this._childrenData = updated as FrameData[];
    }
    this._generation++;
    this._dirty = true;
  }

  /**
   * 프레임 엔진을 다른 부모 엔진으로 이동시킨다 (reparent).
   *
   * 현재 부모에서 제거하고, 새 부모의 자식으로 추가한다.
   * 프레임의 `parent` 참조를 새 부모로 갱신하고, 새 부모의 `_generation`을 증가시킨다.
   * 양쪽 부모 모두 `_dirty = true`를 표시한다.
   *
   * @param frameEngine - 이동할 프레임 엔진
   * @param newParent - 새 부모 엔진 (PageEngine | FrameEngine | TableCellEngine)
   */
  reparentFrameEngine(frameEngine: FrameEngine, newParent: FrameEngineParent): void {
    const oldParent = frameEngine.parent;
    if (oldParent === newParent) return;
    const frameData = frameEngine.data;

    // _childrenData에서 oldParent 쪽 제거
    if (oldParent instanceof PageEngine) {
      if (frameData.id) {
        const [, updated] = removeFrameDataFromChildren(oldParent._childrenData, frameData.id);
        oldParent._childrenData = updated as FrameData[];
      }
    } else if (oldParent instanceof FrameEngine) {
      oldParent._removeFrameDataFromChildren(frameData.id ?? '');
    }

    // 엔진 트리 수정
    this._removeFrameFromParent(frameEngine, oldParent);
    frameEngine.parent = newParent;

    // _childrenData에 newParent 쪽 추가 + 엔진 트리 추가
    if (newParent instanceof PageEngine) {
      newParent._childFrameEngines = [...newParent._childFrameEngines, frameEngine];
      newParent._childrenData = [...newParent._childrenData, frameData];
      newParent._generation++;
      newParent._dirty = true;
    } else if (newParent instanceof FrameEngine) {
      newParent._appendChildFrameData(frameData);
      newParent._markDirty();
    } else if (newParent instanceof TableCellEngine) {
      newParent.frameEngine = frameEngine;
    }
    this._generation++;
    this._dirty = true;
  }

  /**
   * 문서 또는 특정 프레임의 하위 요소들을 좌우/상하 반전한다.
   *
   * 엔진 트리에서 각 프레임의 `absWidth`/`absHeight`를 수집한 후,
   * `flipLayoutData` 순수 함수로 데이터를 변환한다.
   * `data` + `childrenData` 갱신은 호출자의 책임이다.
   *
   * `targetId` 모드에서 lock 프레임가 target과 일치해도 반전하지 않으며,
   * lock 프레임 하위 트리에서 targetId를 검색하지도 않는다
   * (원본 `flipFrameIfTarget` 동작 보존).
   *
   * @param options - 반전 옵션 (`axis`, `targetId`)
   * @returns 반전된 `PageData`
   * @throws {Error} `targetId`가 지정되었으나 트리에서 해당 id를 가진 프레임를 찾지 못한 경우 (lock 프레임 하위도 미발견 처리)
   */
  flipLayout(options: FlipLayoutOptions): PageData {
    if (this._dirty) throw createDirtyError('PageEngine');
    const { axis, targetId } = options;
    const metricsById = this._collectFrameMetrics();
    const container = this._documentContainerMetrics();

    if (targetId === undefined) {
      for (const be of this._childFrameEngines) {
        be.flipLayout(axis, container, metricsById);
      }
    } else {
      let found = false;
      for (const be of this._childFrameEngines) {
        // lock 프레임는 targetId와 일치해도 반전하지 않으며,
        // 하위 트리에서 targetId를 검색하지도 않는다 (원본 flipFrameIfTarget 동작).
        if (be.data.lock) continue;
        if (be.data.id === targetId) {
          const childContainer = this._frameContainerMetrics(be, metricsById);
          for (const ce of be.childEngines) {
            if (ce instanceof FrameEngine) {
              ce.flipLayout(axis, childContainer, metricsById);
            } else if (ce instanceof TextFrameEngine) {
              ce.flipLayout(axis);
            }
          }
          found = true;
          break;
        }
        // 중첩 프레임에서 targetId 찾기 (재귀)
        if (this._flipLayoutInNested(be, targetId, axis, metricsById)) {
          found = true;
          break;
        }
      }
      if (!found) {
        throw new Error(`flipLayout: targetId "${targetId}"를 가진 프레임를 찾을 수 없습니다.`);
      }
    }

    // extractData를 사용해 자식 프레임 트리 전체(중첩 포함)의 데이터를 조립한다.
    // `be.data`(raw _data)를 사용하면 엔진 우선 원칙에 따라 _data에 children이 없으므로
    // flip 결과에서 모든 하위 요소가 사라지는 버그가 발생한다.
    return this.extractData;
  }

  private _flipLayoutInNested(
    be: FrameEngine,
    targetId: string,
    axis: 'horizontal' | 'vertical' | 'both',
    metricsById: FrameMetricsById,
  ): boolean {
    for (const ce of be.childEngines) {
      if (ce instanceof FrameEngine) {
        // lock 프레임는 targetId와 일치해도 반전하지 않으며,
        // 하위 트리에서 targetId를 검색하지도 않는다 (원본 flipFrameIfTarget 동작).
        if (ce.data.lock) continue;
        if (ce.data.id === targetId) {
          const childContainer = this._frameContainerMetrics(ce, metricsById);
          for (const subCe of ce.childEngines) {
            if (subCe instanceof FrameEngine) {
              subCe.flipLayout(axis, childContainer, metricsById);
            } else if (subCe instanceof TextFrameEngine) {
              subCe.flipLayout(axis);
            }
          }
          return true;
        }
        if (this._flipLayoutInNested(ce, targetId, axis, metricsById)) {
          return true;
        }
      }
      if (ce instanceof TableEngine) {
        for (const row of ce.rowEngines) {
          for (const cell of row.cellEngines) {
            if (cell.frameEngine && this._flipLayoutInNested(cell.frameEngine, targetId, axis, metricsById)) {
              return true;
            }
          }
        }
      }
    }
    return false;
  }

  private _documentContainerMetrics() {
    const columns =
      typeof this._data.columns === 'number' ? this._data.columns : this._data.columns.length;
    const innerWidth = this._data.width - (this._data.paddingLeft ?? 0) - (this._data.paddingRight ?? 0);
    const innerHeight = this._data.height - (this._data.paddingTop ?? 0) - (this._data.paddingBottom ?? 0);
    const fontSize = this.effectiveTextStyle?.fontSize ?? DEFAULT_FONT_SIZE;
    const lineGap = resolveLineGap(this.effectiveParagraphStyle ?? {});
    const lineGapMode = this.effectiveParagraphStyle?.lineGapMode ?? DEFAULT_LINE_GAP_MODE;
    const lineHeight = computeLineHeightMm(lineGap, lineGapMode, fontSize);
    const heightLines = innerHeight / lineHeight;
    return {
      columns,
      heightLines,
      innerWidth,
      innerHeight,
      width: this._data.width,
      height: this._data.height,
      isDocument: true,
    };
  }

  private _frameContainerMetrics(be: FrameEngine, metricsById: FrameMetricsById) {
    const injected = be.data.id ? metricsById.get(be.data.id) : undefined;
    const absWidth = injected?.absWidth ?? be.absWidth;
    const absHeight = injected?.absHeight ?? be.absHeight;
    return {
      columns: be.data.width,
      heightLines: be.data.height,
      innerWidth: absWidth - (be.data.paddingLeft ?? 0) - (be.data.paddingRight ?? 0),
      innerHeight: absHeight - (be.data.paddingTop ?? 0) - (be.data.paddingBottom ?? 0),
      width: absWidth,
      height: absHeight,
      isDocument: false,
    };
  }

  /**
   * 엔진 트리에서 모든 프레임의 실제 mm 크기(`absWidth`/`absHeight`)를 수집한다.
   * static 프레임의 `width`/`height`는 컬럼 span/라인 수이지 mm가 아니므로,
   * `flipLayoutData`가 absolute 자식 반전 시 부모의 mm 영역을 알기 위해 필요하다.
   *
   * @returns 프레임 id → { absWidth, absHeight } map
   */
  private _collectFrameMetrics(): FrameMetricsById {
    const metrics: FrameMetricsById = new Map();
    const collect = (frames: FrameEngine[]) => {
      for (const be of frames) {
        if (be.data.id) {
          metrics.set(be.data.id, {
            absWidth: be.absWidth,
            absHeight: be.absHeight,
          });
        }
        for (const ce of be.childEngines) {
          if (ce instanceof FrameEngine) {
            collect([ce]);
          }
          if (ce instanceof TableEngine) {
            for (const row of ce.rowEngines) {
              for (const cell of row.cellEngines) {
                if (cell.frameEngine) collect([cell.frameEngine]);
              }
            }
          }
        }
      }
    };
    collect(this._childFrameEngines);
    return metrics;
  }

  /**
   * 엔진 리소스 번들을 반환한다.
   * 하위 엔진 생성 시 전달용.
   */
  get resources(): { ppm: number; fontLoader: FontLoaderEngine; colorRegistry: ColorRegistryEngine; inkManager?: import("@/types").InkManagerConfig } {
    const inkManager = this.inkManager;
    return {
      ppm: this._ppm,
      fontLoader: this._fontLoader,
      colorRegistry: this._colorRegistry,
      ...(inkManager !== undefined ? { inkManager } : {}),
    };
  }

  /** 문서 Ink Manager 설정 (DocumentEngine이 docDefaults로 주입). 방어적 얕은 복사본을 반환한다. */
  get inkManager(): import("@/types").InkManagerConfig | undefined {
    const raw = this.docDefaults.inkManager;
    if (!raw || typeof raw !== "object") return undefined;
    const inks = raw.inks
      ? Object.fromEntries(
          Object.entries(raw.inks).map(([k, v]) => [k, v && typeof v === "object" ? { ...v } : v]),
        )
      : undefined;
    return {
      ...raw,
      ...(inks !== undefined ? { inks } : {}),
    };
  }

  /**
   * 그리드 계산기를 생성한다.
   * 문서 데이터의 width/height/columns/gap/padding/style 기반.
   */
  private _createGridCalculator(): GridCalculatorEngine {
    return GridCalculatorEngine.create(
      {
        width: this._data.width,
        height: this._data.height,
        paddingTop: this._data.paddingTop,
        paddingBottom: this._data.paddingBottom,
        paddingLeft: this._data.paddingLeft,
        paddingRight: this._data.paddingRight,
        columns: this._data.columns,
        gap: this._data.gap,
        paragraphStyle: this.effectiveParagraphStyle,
        textStyle: this.effectiveTextStyle,
        isFrame: false,
      },
      this._ppm,
    );
  }

  /**
   * Node.js ESM 환경에서 pngjs 이미지 디코더를 사전 로드한다.
   *
   * `layout()`이 동기 함수이므로, ESM 환경에서 `import("pngjs")`를
   * 미리 실행해 두어야 `layout()` 호출 시 base64 data URI 이미지의
   * rgbaData가 자동 주입된다.
   *
   * CommonJS / tsx 환경에서는 `require('pngjs')`로 동기 로드가 가능하므로
   * 이 메서드를 호출하지 않아도 된다.
   *
   * 브라우저 환경에서는 no-op (아무 작업도 수행하지 않음).
   *
   * @returns 디코더 로드 성공 여부. true면 Node.js에서 base64 이미지 자동 디코딩 가능.
   *
   * @example
   * // ESM 환경 (Node.js)
   * const engine = PageEngine.create(docData, fontLoader, colorRegistry);
   * await engine.prepareImageDecoder();
   * engine.layout();  // base64 이미지 rgbaData 자동 주입 → path 모드 정상 동작
   */
  async prepareImageDecoder(): Promise<boolean> {
    return prepareImageDecoder();
  }

  /**
   * 자식 프레임 데이터를 설정한다.
   *
   * `data` setter는 문서 자체 속성(width/height/padding/columns/gap/style)만 담당하고,
   * 자식 프레임 데이터는 이 setter가 담당한다. `_data.children`을 읽지 않아
   * "no children in `_data`" 원칙을 유지한다.
   *
   * 설정 시 `_dirty = true`를 표시하며, `layout()` 호출 시점에 트리가 구축된다.
   *
   * @param data - 최상위 프레임 데이터 배열
   */
  set childrenData(data: FrameData[]) {
    this._childrenData = data;
    this._dirty = true;
  }

  /** 설정된 자식 프레임 데이터. */
  get childrenData(): FrameData[] {
    return this._childrenData;
  }

  /**
   * 문서 레이아웃을 계산한다.
   *
   * `childrenData` setter로 주입된 자식 프레임 데이터에서 엔진 트리 전체를 재구축한다.
   * `data` setter에서 그리드가 갱신되므로, 여기서는 트리 구축만 수행한다.
   *
   * Node.js 환경에서 base64 data URI 이미지가 포함된 경우,
   * `textWrapMode: 'contour'`가 정상 동작하도록 rgbaData를 자동 주입한다.
   * (브라우저는 `LayoutImageElement._feedRgbaToEngine()`이 canvas에서 RGBA 추출)
   *
   * @param childrenData - (deprecated) 자식 프레임 데이터. 전달 시 `childrenData` setter를 호출. 생략 시 기존 `childrenData` 사용.
   */
  layout(childrenData?: FrameData[]): void {
    if (childrenData !== undefined) {
      this._childrenData = childrenData;
    }
    this._newEnginesCreated = false;
    this._buildTree(this._childrenData);
    this._syncIdsToData();
    this._dirty = false;
  }

  /**
   * 라이브 프레임 엔진 상태를 유지한 채 재레이아웃한다.
   *
   * `adoptPageEngines`(stylesChanged)나 `_resolveMasterPages`(마스터/변수 갱신)
   * 처럼 문서 레벨 컨텍스트 변경으로 `pe.layout()`을 호출할 때, 인자 없는
   * `layout()`은 초기 `_childrenData`(stale 스냅샷)로 `_buildTree`를 돌려
   * 라이브 DOM/엔진 편집(left/top/width/height/position/crossPage)을 과거 값으로
   * 덮어쓴다. 이미 구축된 `_childFrameEngines`가 있으면 마스터 투영 프레임을
   * 제외한 라이브 데이터를 추출해 재구축한다.
   */
  relayoutWithLiveChildren(): void {
    if (this._childFrameEngines.length > 0) {
      // 주의: `this.ensureCommitted()`는 `this._dirty`가 true일 때(예:
      // `setMasterContext` 직후) 인자 없는 `this.layout()`을 먼저 호출해 stale
      // `_childrenData`로 라이브 프레임을 덮어쓴다. 하위 서브트리만 커밋한다.
      this._ensureSubtreeCommitted(this._childFrameEngines);
      this._commitNonEditingTextEngines(this._childFrameEngines);
      if (this._hasPendingTextChanges(this._childFrameEngines)) {
        return;
      }
      const liveChildren = this._childFrameEngines
        .filter((fe) => !fe.isMasterProjected)
        .map((fe) => fe.extractData);
      this.layout(liveChildren);
      if (this._variableContext !== undefined) {
        if (this._applyVariableContextToTree(this._variableContext)) {
          this._commitNonEditingTextEngines(this._childFrameEngines);
        }
      }
      return;
    }
    this.layout();
  }

  private _commitNonEditingTextEngines(frameEngines: FrameEngine[]): void {
    for (const fe of frameEngines) {
      for (const ce of fe.childEngines) {
        if (ce instanceof FrameEngine) {
          this._commitNonEditingTextEngines([ce]);
        } else if (ce instanceof TextFrameEngine) {
          if (ce.dirty) {
            ce.layoutText();
          }
        } else if (ce instanceof TableEngine) {
          for (const rowEngine of ce.rowEngines) {
            for (const cellEngine of rowEngine.cellEngines) {
              const cellFrame = cellEngine.frameEngine;
              if (cellFrame) this._commitNonEditingTextEngines([cellFrame]);
            }
          }
        }
      }
    }
  }

  private _hasPendingTextChanges(frameEngines: FrameEngine[]): boolean {
    for (const fe of frameEngines) {
      for (const ce of fe.childEngines) {
        if (ce instanceof FrameEngine) {
          if (this._hasPendingTextChanges([ce])) return true;
        } else if (ce instanceof TextFrameEngine) {
          if (ce.dirty || ce.hasPendingChanges) return true;
        } else if (ce instanceof TableEngine) {
          for (const rowEngine of ce.rowEngines) {
            for (const cellEngine of rowEngine.cellEngines) {
              const cellFrame = cellEngine.frameEngine;
              if (cellFrame && this._hasPendingTextChanges([cellFrame])) return true;
            }
          }
        }
      }
    }
    return false;
  }

  /**
   * 모든 엔진의 개별 setter pending 변경을 커밋한다 (명시적 스냅샷 경계).
   *
   * `extractData` / `printPostData`는 순수 읽기 유지를 위해 dirty를 자가 치유하지
   * 않고 throw한다 (계약: types.ts DirtyPendingError). 일관 스냅샷이 필요한
   * 소비자(저장/내보내기/print 후처리)는 데이터를 읽기 **전에** 이 메서드를
   * 호출해 트리 전체의 커밋되지 않은 변경을 한 번에 반영한다.
   *
   * 타입별 커밋 연산이 다르다: Frame/Table/Document는 `layout()`, TextFrame는
   * `layoutText()`, Image는 `layout()` (+ Table은 `layout()` 후
   * `buildCellFrameEngines()`로 셀 프레임 엔진을 재구축). 구현: `_ensureSubtreeCommitted`.
   *
   * **편집 세션 소유 단락 제외**: `hasPendingChanges`가 true인 단락(TextEditController
   * rAF 디바운스가 pending 입력을 보유)은 커밋하지 않고 건너뛴다 — 편집 파이프라인의
   * 커밋 순서(커밋 → 이벤트 발행)가 소유하므로 건드리지 않는다.
   *
   * dirty가 없으면 O(1)으로 즉시 반환한다.
   *
   * @throws 없음
   * @example
   * ```ts
   * // 저장/내보내기 직전 일관 스냅샷 확보
   * docEngine.ensureCommitted();
   * const post = docEngine.printPostData;
   * ```
   */
  public ensureCommitted(): void {
    if (this._dirty) {
      this.layout();
    }
    this._ensureSubtreeCommitted(this._childFrameEngines);
  }

  /**
   * 하위 엔진 트리의 pending 개별 setter 변경을 커밋한다.
   *
   * 타입별 커밋: Frame/Image는 `layout()`, TextFrame는 `layoutText()`, Table은
   * `layout()` + `buildCellFrameEngines()` (레이아웃 결과 그리드에 맞춰 셀 프레임
   * 엔진을 재구축). 단, `hasPendingChanges`가 true인 단락은 편집 파이프라인
   * (rAF 디바운스 커밋, 커밋 → 이벤트 순서 계약)이 소유하므로 커밋하지 않고
   * 건너뛴다.
   *
   * @param frameEngines - 커밋할 프레임 엔진 목록
   */
  private _ensureSubtreeCommitted(frameEngines: FrameEngine[]): void {
    for (const be of frameEngines) {
      if (be.dirty) {
        be.layout(
          {
            prevContentEnginesByFrameId: new Map(),
            prevCellFrameEnginesById: new Map(),
            newEnginesCreated: false,
          },
          undefined,
          this.resources,
          { paragraphStyle: this.effectiveParagraphStyle, textStyle: this.effectiveTextStyle },
        );
      }
      for (const ce of be.childEngines) {
        if (ce instanceof FrameEngine) {
          this._ensureSubtreeCommitted([ce]);
        } else if (ce instanceof TextFrameEngine) {
          // 편집 세션(rAF 디바운스)이 소유 중인 단락은 커밋하지 않고 건너뛴다 —
          // 조기 커밋은 caretHint 소비와 커밋 → 이벤트 발행 순서 계약을 깬다.
        } else if (ce instanceof ImageEngine) {
          if (ce.dirty) ce.layout();
        } else if (ce instanceof TableEngine) {
          if (ce.dirty) {
            ce.layout();
            // 계약 이유 #3: Table 커밋은 layout()만으로 불완전 — gridResolution에
            // 맞춰 셀 프레임 엔진을 재구축해야 TableCellEngine.frameEngine이 최신 상태.
            // 최상위 프레임(루트 호출)에서도 재구축한다 — 이전 `if (parentFrame)` 가드는
            // 루트 테이블에서만 조용히 건너뛰어 셀 콘텐츠가 소실됐다.
            ce.buildCellFrameEngines(
              be,
              { prevContentEnginesByFrameId: new Map(), prevCellFrameEnginesById: ce.collectPrevCellFrameEngines(), newEnginesCreated: false },
            );
          }
          // 셀 내부(프레임 → 단락/이미지)의 pending 변경은 TableEngine.layout()과
          // 무관하므로 셀 프레임로 재귀 하강해 커밋한다.
          for (const rowEngine of ce.rowEngines) {
            for (const cellEngine of rowEngine.cellEngines) {
              const cellFrame = cellEngine.frameEngine;
              if (cellFrame) {
                this._ensureSubtreeCommitted([cellFrame]);
              }
            }
          }
        }
      }
    }
  }

  /**
   * 이 면 엔진 트리의 모든 이미지 픽셀(rgbaData)을 해제한다.
   *
   * **계약 (소비 파이프라인 전용)**: 문서 전체의 **최종 배치가 확정된 뒤** —
   * 문서 레벨 스레드 분배(`DocumentEngine.layout()`)와 커밋
   * (`ensureCommitted()`)까지 끝난 뒤 — 에만 호출한다. 그 전에 해제하면
   * 스레드 재배치 중 contour 오버랩 회피가 픽셀을 다시 읽지 못해 회피
   * 정확도가 무너진다. 중첩 프레임·테이블 셀 내부 이미지까지 재귀 해제하며,
   * 기하 정보(displayRect·오버랩 결과·extractData·printPostData)는 유지된다.
   *
   * @returns 없음
   * @throws 없음
   *
   * @example
   * ```ts
   * docEngine.layout();
   * docEngine.ensureCommitted();
   * // 이후 어떤 배치도 없다 — 전 면의 픽셀 피크를 끊는다
   * for (const pageEngine of docEngine.pageEngines) {
   *   pageEngine.releaseImagePixels();
   * }
   * ```
   */
  releaseImagePixels(): void {
    this._releaseFrameImagePixels(this._childFrameEngines);
  }

  /**
   * 프레임 엔진 배열을 재귀 순회하며 이미지 픽셀을 해제한다.
   * 순회 형태는 `_ensureSubtreeCommitted`와 동일하다 (프레임 재귀·이미지 직접
   * 해제·테이블 셀 프레임 하강).
   *
   * @param frameEngines - 순회할 프레임 엔진 배열
   * @returns 없음
   */
  private _releaseFrameImagePixels(frameEngines: FrameEngine[]): void {
    for (const be of frameEngines) {
      for (const ce of be.childEngines) {
        if (ce instanceof FrameEngine) {
          this._releaseFrameImagePixels([ce]);
        } else if (ce instanceof ImageEngine) {
          ce.releasePixelData();
        } else if (ce instanceof TableEngine) {
          for (const rowEngine of ce.rowEngines) {
            for (const cellEngine of rowEngine.cellEngines) {
              const cellFrame = cellEngine.frameEngine;
              if (cellFrame) {
                this._releaseFrameImagePixels([cellFrame]);
              }
            }
          }
        }
      }
    }
  }

  /** layout() 호출 시 새 엔진이 생성/추가되었는지 여부 (외부에서 _syncEngineIdsToDom 스킵 판단용). */
  get newEnginesCreated(): boolean {
    return this._newEnginesCreated;
  }

  /**
   * 엔진 트리에서 발급한 id를 this._data에 write-back한다.
   * _buildFrameEngine이 FrameData.id가 없을 때 generateEngineId()로 id를 발급하지만,
   * 지역 변수에만 적용되므로 layout() 완료 후 this._data에 반영해야
   * engine.data에서 id가 포함된 PageData를 얻을 수 있다.
   */
  private _syncIdsToData(): void {
    const engineFramees = this._childFrameEngines.filter((e) => !e.isMasterProjected);
    const dataChildren = this._data.children;
    if (!dataChildren || !Array.isArray(dataChildren)) return;
    let changed = false;
    const newChildren = dataChildren.map((child, i) => {
      const engineId = engineFramees[i]?.data.id;
      if (engineId && child.id !== engineId) {
        changed = true;
        return { ...child, id: engineId };
      }
      return child;
    });
    if (changed) {
      this._data = { ...this._data, children: newChildren };
    }
  }

  /**
   * 전체 엔진 트리에서 printPostData를 생성한다.
   * z-index 오름차순으로 정렬하여 반환한다.
   *
   * @returns PrintPostData 배열 (z-index 오름차순)
   */
  get printPostData(): PrintPostData[] {
    if (this._dirty) throw createDirtyError('PageEngine');
    const data: PrintPostData[] = [];
    const underlayMasters: FrameEngine[] = [];
    const normalFrames: FrameEngine[] = [];
    const overlayMasters: FrameEngine[] = [];
    for (const fe of this._childFrameEngines) {
      if (fe.isMasterProjected) {
        if (fe.masterLayer === 'overlay') overlayMasters.push(fe);
        else underlayMasters.push(fe);
      } else {
        normalFrames.push(fe);
      }
    }
    underlayMasters.sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
    normalFrames.sort((a, b) => a.renderZIndex - b.renderZIndex);
    overlayMasters.sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));

    for (const frameEngine of [...underlayMasters, ...normalFrames, ...overlayMasters]) {
      // 걸침 프레임은 면 경계를 넘어 그려지므로 일반 아이템에서 제외하고
      // 문서 레벨 `crossPagePrintSnippets`로 1회 추출한다(§12).
      if (frameEngine.crossPageSpan) continue;
      // 방어 — 1차 게이트는 `FrameEngine.printPostData` (빈 배열 전파 차단).
      if (frameEngine.visible === false) continue;
      data.push(...frameEngine.printPostData);
    }
    return data;
  }

  /**
   * 기존 부모 엔진에서 프레임 엔진 참조를 제거한다.
   *
   * `_buildFrameEngine`에서 reparent(동일 id 프레임가 다른 컨테이너로 이동) 시
   * 기존 부모의 `childEngines`/`childFrameEngines`/`frameEngine`에서 제거하지 않으면
   * 두 부모가 동일 child를 소유하여 `printPostData` 순회 시 잘못된 absRect 계산이
   * 발생한다. 부모 타입에 따라 적절한 컬렉션에서 제거한다.
   *
   * @param frame - 제거할 프레임 엔진
   * @param oldParent - 기존 부모 엔진 (FrameEngineParent 인터페이스)
   */
  private _removeFrameFromParent(frame: FrameEngine, oldParent: FrameEngineParent): void {
    if (oldParent instanceof FrameEngine) {
      const children = oldParent.childEngines;
      const idx = children.indexOf(frame);
      if (idx >= 0) children.splice(idx, 1);
    } else if (oldParent instanceof PageEngine) {
      const idx = oldParent.childFrameEngines.indexOf(frame);
      if (idx >= 0) oldParent.childFrameEngines.splice(idx, 1);
    } else if (oldParent instanceof TableCellEngine) {
      if (oldParent.frameEngine === frame) oldParent.frameEngine = null;
    }
  }

  /**
   * 자식 프레임 데이터로부터 전체 엔진 트리를 구축한다.
   *
   * 최상위 FrameEngine을 생성/재사용하고 각각의 `layout()`을 호출하여
   * 자식 엔진 트리를 재귀적으로 구축한다. FrameEngine.layout()이 자식 구축을 담당한다.
   *
   * @param childrenData - 최상위 프레임 데이터 목록
   */
  private _buildTree(childrenData: FrameData[]): void {
    const ctx: FrameBuildContext = {
      prevContentEnginesByFrameId: new Map(),
      prevCellFrameEnginesById: new Map(),
      newEnginesCreated: false,
    };
    this._collectPrevContentEngines(this._childFrameEngines, ctx.prevContentEnginesByFrameId);
    this._collectPrevCellFrameEngines(this._childFrameEngines, ctx.prevCellFrameEnginesById);

    const docStyle = {
      paragraphStyle: this.effectiveParagraphStyle,
      textStyle: this.effectiveTextStyle,
      ...(this.docDefaults.styles !== undefined && { styles: this.docDefaults.styles }),
    };
    const resources = this.resources;

    const allChildrenData = this._masterProjectedData.length > 0
      ? [...this._masterProjectedData, ...childrenData]
      : childrenData;

    const frameEngines: FrameEngine[] = [];
    for (let childData of allChildrenData) {
      if (!childData.id) {
        childData = { ...childData, id: generateEngineId() };
      }
      const existingFrame = this.findFrameEngineById(childData.id ?? '');
      if (existingFrame) {
        const oldParent = existingFrame.parent;
        if (oldParent !== this) {
          this._removeFrameFromParent(existingFrame, oldParent);
        }
        existingFrame.data = childData;
        existingFrame.parent = this;
      } else {
        ctx.newEnginesCreated = true;
      }
      const frameEngine = existingFrame ?? FrameEngine.create(childData, this);
      frameEngine.childrenData = childData.children;
      frameEngine.layout(ctx, undefined, resources, docStyle);
      frameEngines.push(frameEngine);
    }
    this._childFrameEngines = frameEngines;
    this._newEnginesCreated = ctx.newEnginesCreated;
    this._refreshTextFrameOverlays(frameEngines);
  }


  /**
   * 이전 엔진 트리에서 모든 FrameEngine의 content 엔진(ImageEngine, TextFrameEngine, TableEngine)을
   * frameId → contentEngines 맵으로 수집한다. 트리 재구축 시 새 FrameEngine이 만들어질 때
   * 이전 content 엔진의 상태(rgbaData 등)를 보존하기 위해 사용한다.
   */
  private _collectPrevContentEngines(
    frameEngines: FrameEngine[],
    map: Map<string, (ImageEngine | TextFrameEngine | TableEngine)[]>,
  ): void {
    for (const be of frameEngines) {
      const contentEngines = be.childEngines.filter(e => !(e instanceof FrameEngine)) as (ImageEngine | TextFrameEngine | TableEngine)[];
      if (be.data.id) {
        map.set(be.data.id, contentEngines);
      }
      const childFramees = be.childFrameEngines;
      if (childFramees.length > 0) {
        this._collectPrevContentEngines(childFramees, map);
      }
      for (const ce of contentEngines) {
        if (ce instanceof TableEngine) {
          for (const rowEngine of ce.rowEngines) {
            for (const cellEngine of rowEngine.cellEngines) {
              const cellFrame = cellEngine.frameEngine;
              if (cellFrame) {
                this._collectPrevContentEngines([cellFrame], map);
              }
            }
          }
        }
      }
    }
  }

  /**
   * 이전 엔진 트리에서 모든 테이블 셀 프레임 엔진을 frameId → FrameEngine 맵으로 수집한다.
   * 셀 라벨 시프트(행/열 삭제, merge/split) 후에도 셀 프레임 엔진을 재사용하여
   * 단락 `_layoutCache` / 이미지 `rgbaData`를 보존한다.
   */
  private _collectPrevCellFrameEngines(frameEngines: FrameEngine[], map: Map<string, FrameEngine>): void {
    for (const be of frameEngines) {
      if (be.data.id) {
        map.set(be.data.id, be);
      }
      for (const ce of be.childEngines) {
        if (ce instanceof TableEngine) {
          for (const rowEngine of ce.rowEngines) {
            for (const cellEngine of rowEngine.cellEngines) {
              const cellFrame = cellEngine.frameEngine;
              if (cellFrame && cellFrame.data.id) {
                map.set(cellFrame.data.id, cellFrame);
                this._collectPrevCellFrameEngines([cellFrame], map);
              }
            }
          }
        } else if (ce instanceof FrameEngine) {
          this._collectPrevCellFrameEngines([ce], map);
        }
      }
    }
  }

  /**
   * 문단을 감싸는 프레임의 최종 오버랩 목록(커밋 기본 + 드래그 임시)을 계산한다.
   *
   * `FrameEngine.overlayElements`(커밋/배치)와 `_transientOverlays`(크로스페이지
   * 드래그 임시)를 `filterOverlayCandidates` 단일 게이트로 병합한다. 오버랩 병합
   * 규칙의 단일 소스로, 엔진 일괄 갱신과 DOM 문단 재렌더가 동일 결과를 공유한다.
   *
   * `frameEngine`은 문단을 직접 감싸는 부모 프레임 엔진이며, 그 내부의 모든
   * textFrame에 동일한 오버랩 목록이 적용된다(overlay 판정은 부모 프레임 기준).
   *
   * @param frameEngine - 문단을 감싸는 부모 프레임 엔진
   * @returns 병합된 오버랩 엔진 배열 (기본 + 임시, z·wrapMode·기하 게이트 통과분)
   *
   * @example
   * ```ts
   * const overlay = this.computeOverlayForTextFrame(parentFrameEngine);
   * textFrameEngine.updateOverlayContext(overlay, parentFrameEngine.absRect, inheritStyle);
   * ```
   */
  public computeOverlayForTextFrame(frameEngine: FrameEngine): FrameEngine[] {
    const baseOverlay = frameEngine.overlayElements;
    const relevantTransient = filterOverlayCandidates(frameEngine, this._transientOverlays);
    return relevantTransient.length === 0
      ? baseOverlay
      : [...baseOverlay, ...relevantTransient];
  }

  /**
   * 단일 프레임의 문단(textFrame) 오버랩 문맥을 갱신하고 재래핑한다.
   *
   * `computeOverlayForTextFrame`으로 오버랩을 병합하고, 변경 시 `updateOverlayContext`를
   * `frameEngine.absRect`·`_buildInheritStyle`·`absTransformS`(승격된 소유 프레임
   * 아핀)로 호출한 뒤 `layoutText()`로 재래핑한다. 오버랩 변경이 없고 레이아웃 캐시가
   * 있으면 갱신을 스킵한다. 엔진 일괄 갱신(`_refreshTextFrameOverlays`)과 DOM 문단
   * 재렌더(`render()`)가 동일한 이 메서드를 호출하여, `absTransform` 등 인자 누락으로
   * 인한 경로 간 불일치가 발생하지 않는다.
   *
   * @param frameEngine - 문단을 감싸는 부모 프레임 엔진
   * @param force - true면 오버랩 목록이 동일해도 `updateOverlayContext`+`layoutText()`를
   *   강제 실행한다. 걸침 해석이 끝난 뒤(스팬 프레임의 기하가 커진 뒤) 오버랩 목록은
   *   같지만 형제/foreign 오버레이의 `absRect`가 바뀐 경우 stale 래핑을 갱신한다.
   */
  public refreshTextFrameOverlay(
    frameEngine: FrameEngine,
    force = false,
    changed?: Set<string>,
  ): void {
    const newOverlay = this.computeOverlayForTextFrame(frameEngine);
    const inheritStyle = this._buildInheritStyle(frameEngine.data, frameEngine.parent);
    for (const ce of frameEngine.childEngines) {
      if (!(ce instanceof TextFrameEngine)) continue;
      const oldOverlay = ce.data.overlayEngines;
      const overlayChanged =
        newOverlay.length !== oldOverlay.length ||
        newOverlay.some((e, i) => e !== oldOverlay[i]);
      if (overlayChanged || force) {
        const inheritWithStyle = foldNamedStyle(inheritStyle, ce.data.styleName, this.docDefaults.styles);
        ce.updateOverlayContext(
          newOverlay,
          frameEngine.absRect,
          {
            ...inheritWithStyle,
            parentHeight: frameEngine.absHeight,
            parentWidth: frameEngine.absWidth,
          },
          frameEngine.absTransformS,
        );
        ce.layoutText();
        if (ce.id !== undefined) changed?.add(ce.id);
      } else if (!ce.hasLayoutCache) {
        ce.layoutText();
        if (ce.id !== undefined) changed?.add(ce.id);
      }
    }
  }

  /**
   * 페이지 전체 문단의 오버랩 문맥을 갱신한다.
   *
   * 표시/숨김 토글처럼 형제 후보 집합이 바뀌는 편집 경로에서 호출한다 —
   * 오버랩 목록이 실제로 달라진 문단만 재래핑된다(참조 비교 스킵 유지).
   *
   * @param force - true면 오버랩 목록이 동일해도 전 문단을 재래핑한다
   * @returns 재래핑된 textFrame 엔진 id 집합 (DOM 재렌더 범위)
   * @throws 없음
   *
   * @example
   * ```ts
   * frameEngine.visible = false;
   * const changed = pageEngine.refreshAllTextFrameOverlays();
   * ```
   */
  public refreshAllTextFrameOverlays(force = false): Set<string> {
    const changed = new Set<string>();
    this._refreshTextFrameOverlays(this._childFrameEngines, force, changed);
    return changed;
  }

  /**
   * 숨김 프레임(자신 또는 조상) 하위의 문단 엔진 id를 수집한다.
   *
   * 스레드 체인 배치(`StoryEngine.layoutThreads`)가 숨김 프레임이 텍스트를
   * 소비하지 않도록 스킵 집합으로 소비한다 (docs/ENGINE.md §16).
   *
   * @returns 숨김 서브트리에 속한 textFrame 엔진 id 집합
   * @throws 없음
   *
   * @example
   * ```ts
   * const hidden = pageEngine.collectHiddenTextFrameIds();
   * storyEngine.layoutThreads(stories, find, lookup, { skiptextFrameIds: hidden });
   * ```
   */
  public collectHiddenTextFrameIds(): Set<string> {
    const hidden = new Set<string>();
    _collectHiddenTextFrameIdsInFramees(this._childFrameEngines, false, hidden);
    return hidden;
  }

  /**
   * 모든 프레임의 textFrame overlayEngines를 갱신한다.
   *
   * 엔진 우선 원칙: 엔진 트리가 단일 소스 오브 트루스로 overlay 관계를 결정한다.
   * overlay가 0개인 textFrame도 갱신하여, 이전 렌더링에서 overlay가 있었지만
   * 현재 사라진 경우 stale overlayEngines가 남지 않도록 한다.
   *
   * overlayEngines이 이전과 동일(참조 기반)하면 `updateOverlayContext`를 스킵하여
   * 불필요한 `layoutText()` 호출을 줄인다.
   *
   * @param frameEngines - 갱신할 프레임 엔진 배열 (재귀 순회)
   */
  private _refreshTextFrameOverlays(
    frameEngines: FrameEngine[],
    force = false,
    changed?: Set<string>,
  ): void {
    for (const be of frameEngines) {
      this.refreshTextFrameOverlay(be, force, changed);
      for (const ce of be.childEngines) {
        if (ce instanceof TableEngine) {
          for (const rowEngine of ce.rowEngines) {
            for (const cellEngine of rowEngine.cellEngines) {
              const cellFrame = cellEngine.frameEngine;
              if (cellFrame) {
                this._refreshTextFrameOverlays([cellFrame], force, changed);
              }
            }
          }
        }
      }
      const childFramees = be.childFrameEngines;
      if (childFramees.length > 0) {
        this._refreshTextFrameOverlays(childFramees, force, changed);
      }
    }
  }

  /**
   * 프레임 자식(문단/이미지)에 상속할 스타일을 구성한다.
   *
   * padding은 **프레임 자기 데이터(frameData)**에서 읽어야 한다. 문단 `:host`의
   * `top`은 이 padding을 기준으로 부모 프레임 내부에 배치되므로, 프레임의 부모
   * (페이지) padding을 읽으면 페이지 padding이 문단 `top`에 이중 반영되어
   * 리레이아웃(드래그) 시 문단이 페이지 padding만큼 아래로 밀린다.
   *
   * `parentWidth`/`parentHeight`는 호출부(`refreshTextFrameOverlay`)에서
   * `frameEngine.absWidth`/`absHeight`로 재정의되므로 여기서는 참조용 값이다.
   *
   * @param frameData - 문단을 감싸는 프레임의 데이터 (padding 소스)
   * @param parent - 프레임의 부모 (gridCalculator 참조용)
   * @returns 자식 상속 스타일 (padding은 프레임 기준)
   * @throws 없음
   */
  private _buildInheritStyle(
    frameData: FrameData,
    parent: FrameEngineParent,
  ): InheritStyle {
    const gc = parent.gridCalculator;
    const padTop = frameData.paddingTop ?? 0;
    const padRight = frameData.paddingRight ?? 0;
    const padBottom = frameData.paddingBottom ?? 0;
    const padLeft = frameData.paddingLeft ?? 0;
    return {
      ...this.effectiveTextStyle,
      ...this.effectiveParagraphStyle,
      parentWidth: gc ? gc.editableWidth : 0,
      parentHeight: gc ? gc.editableHeight : 0,
      paddingTop: padTop,
      paddingRight: padRight,
      paddingBottom: padBottom,
      paddingLeft: padLeft,
    };
  }
}

/**
 * 프레임 엔진 배열을 순회하며 숨김 서브트리에 속한 문단 엔진 id를 수집한다.
 *
 * `ancestorHidden`은 조상 프레임 중 하나라도 숨김이면 true — 하위 전부가
 * 숨김 효과를 가진다 (docs/ENGINE.md §16, R-V2).
 *
 * @param frameEngines - 순회 대상 프레임 엔진 배열
 * @param ancestorHidden - 조상 프레임 숨김 여부
 * @param out - 수집 결과 집합 (in-place 갱신)
 * @returns 없음
 * @throws 없음
 */
const _collectHiddenTextFrameIdsInFramees = (
  frameEngines: FrameEngine[],
  ancestorHidden: boolean,
  out: Set<string>,
): void => {
  for (const be of frameEngines) {
    const hidden = ancestorHidden || be.visible === false;
    if (hidden) {
      for (const ce of be.childEngines) {
        if (ce instanceof TextFrameEngine && ce.id !== undefined) out.add(ce.id);
      }
    }
    for (const ce of be.childEngines) {
      if (!(ce instanceof TableEngine)) continue;
      for (const rowEngine of ce.rowEngines) {
        for (const cellEngine of rowEngine.cellEngines) {
          const cellFrame = cellEngine.frameEngine;
          if (cellFrame) _collectHiddenTextFrameIdsInFramees([cellFrame], hidden, out);
        }
      }
    }
    const childFramees = be.childFrameEngines;
    if (childFramees.length > 0) _collectHiddenTextFrameIdsInFramees(childFramees, hidden, out);
  }
};

/**
 * 프레임 엔진 배열에서 ID가 일치하는 엔진을 재귀적으로 검색한다.
 *
 * FrameEngine 자신, 자식 컨텐츠 엔진(TextFrameEngine, ImageEngine, TableEngine),
 * 그리고 중첩된 자식 프레임와 테이블 셀 내부 프레임까지 모두 순회한다.
 *
 * @param frameEngines - 검색 대상 프레임 엔진 배열
 * @param id - 검색할 엔진 ID
 * @returns 일치하는 엔진 또는 undefined
 */
const _findEngineByIdInFramees = (
  frameEngines: FrameEngine[],
  id: string,
): FrameEngine | TextFrameEngine | ImageEngine | TableEngine | undefined => {
  for (const be of frameEngines) {
    if (be.data.id === id) return be;

    for (const ce of be.childEngines) {
      if (ce instanceof TextFrameEngine && ce.id === id) return ce;
      if (ce instanceof ImageEngine && ce.id === id) return ce;
      if (ce instanceof TableEngine && ce.data.id === id) return ce;
    }

    const childFramees = be.childFrameEngines;
    if (childFramees.length > 0) {
      const found = _findEngineByIdInFramees(childFramees, id);
      if (found) return found;
    }

    for (const ce of be.childEngines) {
      if (ce instanceof TableEngine) {
        for (const rowEngine of ce.rowEngines) {
          for (const cellEngine of rowEngine.cellEngines) {
            const cellFrame = cellEngine.frameEngine;
            if (cellFrame) {
              const found = _findEngineByIdInFramees([cellFrame], id);
              if (found) return found;
            }
          }
        }
      }
    }
  }
  return undefined;
};

/**
 * 프레임 엔진 배열을 단일 순회하며 요청된 모든 id의 엔진을 수집한다.
 *
 * 순회 순서와 첫 일치 우선 시맨틱은 `_findEngineByIdInFramees`와 동일하다
 * (자기 → 직계 컨텐츠 → 중첩 자식 프레임 → 테이블 셀 내부 프레임). 중복 id는
 * 첫 일치가 이긴다 (`findEngineById`의 첫 반환과 일치).
 *
 * @param frameEngines - 순회 대상 프레임 엔진 배열
 * @param ids - 수집 대상 엔진 id 집합
 * @param out - 수집 결과 맵 (id → 엔진, in-place 갱신)
 */
const _collectEnginesByIdsInFramees = (
  frameEngines: FrameEngine[],
  ids: ReadonlySet<string>,
  out: Map<string, FrameEngine | TextFrameEngine | ImageEngine | TableEngine>,
): void => {
  for (const be of frameEngines) {
    if (out.size === ids.size) return;
    const frameId = be.data.id;
    if (frameId !== undefined && ids.has(frameId) && !out.has(frameId)) out.set(frameId, be);

    for (const ce of be.childEngines) {
      if (ce instanceof TextFrameEngine || ce instanceof ImageEngine) {
        const ceId = ce.id;
        if (ceId !== undefined && ids.has(ceId) && !out.has(ceId)) out.set(ceId, ce);
      } else if (ce instanceof TableEngine) {
        const ceId = ce.data.id;
        if (ceId !== undefined && ids.has(ceId) && !out.has(ceId)) out.set(ceId, ce);
      }
    }

    const childFramees = be.childFrameEngines;
    if (childFramees.length > 0) {
      _collectEnginesByIdsInFramees(childFramees, ids, out);
      if (out.size === ids.size) return;
    }

    for (const ce of be.childEngines) {
      if (ce instanceof TableEngine) {
        for (const rowEngine of ce.rowEngines) {
          for (const cellEngine of rowEngine.cellEngines) {
            const cellFrame = cellEngine.frameEngine;
            if (cellFrame) {
              _collectEnginesByIdsInFramees([cellFrame], ids, out);
            }
          }
        }
      }
    }
  }
};

const _collectVisibleTextFrameEnginesInFrames = (
  frameEngines: FrameEngine[],
  out: TextFrameEngine[],
): void => {
  for (const be of frameEngines) {
    if (be.data.visible === false) continue;
    for (const ce of be.childEngines) {
      if (ce instanceof TextFrameEngine) {
        out.push(ce);
      }
    }
    const childFramees = be.childFrameEngines;
    if (childFramees.length > 0) {
      _collectVisibleTextFrameEnginesInFrames(childFramees, out);
    }
    for (const ce of be.childEngines) {
      if (ce instanceof TableEngine) {
        for (const rowEngine of ce.rowEngines) {
          for (const cellEngine of rowEngine.cellEngines) {
            const cellFrame = cellEngine.frameEngine;
            if (cellFrame) {
              _collectVisibleTextFrameEnginesInFrames([cellFrame], out);
            }
          }
        }
      }
    }
  }
};

/**
 * 프레임 엔진 트리에서 특정 역할(`role`)을 가진 모든 프레임 엔진을 수집한다.
 *
 * @param frameEngines - 검색 대상 프레임 엔진 배열
 * @param role - 검색할 프레임 역할
 * @returns 일치하는 프레임 엔진 배열
 */
const _findFrameEnginesByRoleInFramees = (
  frameEngines: FrameEngine[],
  role: FrameRole,
): FrameEngine[] => {
  const results: FrameEngine[] = [];
  for (const be of frameEngines) {
    if (be.role === role) results.push(be);

    const childFramees = be.childFrameEngines;
    if (childFramees.length > 0) {
      results.push(..._findFrameEnginesByRoleInFramees(childFramees, role));
    }

    for (const ce of be.childEngines) {
      if (ce instanceof TableEngine) {
        for (const rowEngine of ce.rowEngines) {
          for (const cellEngine of rowEngine.cellEngines) {
            const cellFrame = cellEngine.frameEngine;
            if (cellFrame) {
              results.push(..._findFrameEnginesByRoleInFramees([cellFrame], role));
            }
          }
        }
      }
    }
  }
  return results;
};