import { DEFAULT_BORDER_STYLE, Z_INDEX_RESIZE_HANDLE, Z_INDEX_FRAME_BORDER, Z_INDEX_TYPE_LABEL, Z_INDEX_THREAD_PORT, Z_INDEX_ROLE_AD, Z_INDEX_ROLE_HEADER, Z_INDEX_MAX_LAYOUT, Z_INDEX_LOCKUP_BOX, DEFAULT_PPM, LINE_DOM_HIT_STROKE_MIN_PX, LINE_MIN_FRAME_HEIGHT_MM } from "@/constants";
import { opacityToHex } from "@/engine/color-conversion";
import { InheritStyle, FrameData, TextFrameData, TextData, ImageData, TableData, ParagraphStyle, TextStyle, FramePosition, FrameBorderStyle, FrameBorderRadius, FrameShape, FrameLineStyle, FrameRole, CrossPageDescriptor, ResolvedCornerRadii } from "@/types";
import { isPositiveFiniteNumber, isSkippableShapePaintColorName, maxPositiveFiniteMm } from "@/engine/color-resolver";
import type { PrimaryFlowKind } from "@/types/layout/master-page.type";
import { genUUID, applyHostTransform, hostRotationDeg, snapMmToGrid, mmToColumns, ensureOverlaySvg, configureOverlaySvgBox, createSvgRect, normalizeTint, resolveShapePaintCssColor, computePositivePxFromMm, applyDomBackgroundPaint, resolveDomSurfacePaint, resolveHostOverprintActive, syncDomOverprintAttr } from "@/utils";
import { updateLockupBoxOverlay } from "@/utils/lockup-box";
import { findHostDocument, resolveHostPpm } from "@/utils/host-context";
import { checkTextWrapMm, normalizeBorderRadius, toCssBorderRadiusMm, hasNonZeroCornerRadius, resolveEffectiveCornerRadii, normalizeFrameShape, normalizeLineStyle, resolveLineStyle, computeLineDashArray, computeDoubleLineMetrics, computeArrowheadGeometry, computeTrimmedLineSegmentMm, areStructuredValuesEqual } from "@/engine";
import { EditManager } from "@/edit/edit-manager";
import { LayoutPageElement } from "./page.element";
import { LayoutImageElement } from "./image.element";
import { LayoutTextFrameElement } from "./text-frame.element";
import { LayoutTableElement } from "./table.element";
import { LayoutTableCellElement } from "./td.element";
import { FrameEngine, PageEngine, GridCalculatorEngine, TextFrameEngine, ImageEngine, TableEngine, TableCellEngine, buildRowTable, rowPagesOf, convertSpanDescriptor, resolveCrossPage } from "@/engine";
import type { FrameEngineParent, FrameBuildContext, DocumentEngine } from "@/engine";

const HOST_STYLE_ID = '__layout_host_style__';

/**
 * 드래그/리사이즈 중 한 번이라도 오버랩된 단락 집합.
 * 매 rAF 프레임마다 누적되어 드래그 종료 시까지 모든 단락이 갱신된다.
 * null이면 드래그/리사이즈 중이 아님.
 */
type DragAffectedSet = Set<LayoutTextFrameElement> | null;

/** `startDragTracking()` 옵션 — 재렌더 소유권을 컨트롤러에 위임할지 여부. */
export type DragTrackingOptions = {
  /**
   * true면 컨트롤러가 자체 rAF 루프에서 오버랩 재렌더를 동기 소유한다.
   * 이 경우 left/top/width/height setter는 내부 `_dragRafId`나
   * `scheduleRerenderAffectedTextFrames` 마이크로태스크를 예약하지 않는다.
   * 기본값: false (ImageEditController 등 기존 호출부 호환)
   */
  externalRerender?: boolean;
};

/**
 * 위치 지정 가능한 컨테이너 요소. `<x-layout-frame>` 커스텀 엘리먼트.
 *
 * `FrameData`를 받아 DOM 트리를 구축하고 자식 요소들을 렌더링한다.
 * `position` 값에 따라 `left`/`width`의 의미가 달라진다:
 * - `'static'`: 컬럼 그리드 기반 배치
 * - `'absolute'`: mm 좌표 기반 절대 배치
 *
 * 3단계 렌더링 파이프라인을 따르며, `InheritStyle`을 자식에게 전파한다.
 */
export class LayoutFrameElement extends HTMLElement {
  private _inheritStyle?: InheritStyle;
  private _model?: GridCalculatorEngine;
  private _engine?: FrameEngine;

  private _shadowRoot: ShadowRoot;

  private _left: number = 0;
  private _top: number = 0;
  private _width: number = 0;
  private _height: number = 0;
  private _position: FramePosition = "static";
  private _backgroundColor?: string;
  private _backgroundTint?: number;
  private _backgroundOverprint?: boolean;
  private _backgroundOpacity?: number;
  private _opacity?: number;
  private _borderColor?: string;
  private _borderTint?: number;
  private _borderOverprint?: boolean;
  private _borderStyle: FrameBorderStyle = "solid";
  /**
   * 프레임 모서리 둥글기 (mm). `undefined` = 직각 (omit-when-zero —
   * `normalizeBorderRadius`로 정규화된 값만 저장).
   */
  private _borderRadius: FrameBorderRadius | undefined = undefined;
  /**
   * 프레임 외곽 경계 형태. `undefined` = 사각형 (omit-when-undefined —
   * `normalizeFrameShape`로 정규화된 값만 저장).
   */
  private _shape: FrameShape | undefined = undefined;
  private _lineStyle: FrameLineStyle | undefined = undefined;
  /** 타원 오버레이 SVG (배경·테두리·placeholder 외곽선). shape === 'ellipse'일 때만 생성. */
  private _ellipseOverlayEl: SVGSVGElement | null = null;
  /** 직선 오버레이 SVG (선 본체·화살표·투명 히트 영역). shape === 'line'일 때만 생성. */
  private _lineOverlayEl: SVGSVGElement | null = null;
  private _borderTopWidth: number = 0;
  private _borderBottomWidth: number = 0;
  private _borderLeftWidth: number = 0;
  private _borderRightWidth: number = 0;
  private _paddingTop: number = 0;
  private _paddingBottom: number = 0;
  private _paddingLeft: number = 0;
  private _paddingRight: number = 0;
  private _zIndex: number = 0;
  private _role?: FrameRole;
  private _contentUid?: string;
  private _groupMember?: string;
  /** 소속 lockup id (파생 인덱스, omit-when-undefined). */
  private _lockupId?: string;
  /** lockup 묶음 박스 오버레이 (프레임 로컬 SVG — 중첩 lockup 유닛 시각화). */
  private _lockupBoxEl: SVGSVGElement | null = null;
  private _priority?: number;
  private _lock: boolean = false;
  /** 표시 여부 (기본 true). `false` = 숨김 — omit-when-true 직렬화 (docs/ENGINE.md §16). */
  private _visible: boolean = true;
  private _editableLayout: boolean = false;
  /** 프레임 회전 각도 (도, 반시계 +). `undefined` = 회전 없음 (omit-when-zero 규약). */
  private _rotation?: number;

  /** 다중 면 걸침 선언 (docs/ENGINE.md § 14 §4.1) — 선언만 보관한다. */
  private _crossPage?: CrossPageDescriptor;

  private _savedColumns: number | number[] = 1;
  private _savedGap: number | number[] = 0;

  private _resizeHandles: HTMLDivElement[] = [];

  /** 스레드 포트 (in/out) — `contentType === 'text-frame'` 직계 자식 프레임에만 생성. */
  private _threadPortIn: HTMLDivElement | null = null;
  private _threadPortOut: HTMLDivElement | null = null;

  /** 드래그/리사이즈 중 한 번이라도 오버랩된 단락 집합. null이면 비활성. */
  private _dragAffectedTextFrames: DragAffectedSet = null;

  /** 드래그/리사이즈 중 보류된 rAF ID. */
  private _dragRafId: number | null = null;

  /** 컨트롤러가 외부 rAF에서 오버랩 재렌더를 동기 소유하는지 여부. */
  private _externalDragRerender = false;

  /** 비드래그 시 영향받는 단락 재렌더링 배치 플래그. */
  private _rerenderScheduled: boolean = false;

  /** 테두리 바깥 요소(방향별). `top`/`bottom`/`left`/`right` 키로 관리한다. */
  private _borderEls: Record<string, HTMLDivElement | null> = {
    top: null, bottom: null, left: null, right: null,
  };

  /**
   * 둥근 모서리 테두리 오버레이 요소 (`border="rounded"`).
   * 모서리 반경이 하나라도 > 0일 때 4개 직선 테두리 div를 대체한다.
   * 직각으로 복귀하면 제거된다.
   */
  private _roundedBorderEl: HTMLDivElement | null = null;

  /** 선택된 프레임의 좌측상단에 표시되는 타입/role 라벨 요소. */
  private _labelEl: HTMLDivElement | null = null;

  /** 비어 있는 프레임에 표시되는 안내선 X 표시 요소(SVG). */
  private _emptyGuideEl: SVGSVGElement | null = null;

  /** 프레임 안내선·호버·선택 외곽선 오버레이 요소(SVG). */
  private _guideSvgEl: SVGSVGElement | null = null;

  /** `data` 세터에서 자식을 재구축할 때 observer 중복 트리거를 방지하는 플래그. */
  private _rebuildingChildren = false;

  /** `_rebuildingChildren`이 true인 동안 getter가 반환할 캐시된 데이터. */
  private _pendingData: FrameData | null = null;

  /**
   * `attributeChangedCallback`에서 property 세터를 호출할 때 true.
   * property 세터가 다시 `setAttribute`를 호출하여 발생하는 무한 루프를 방지한다.
   */
  private _isSyncingAttribute = false;

  /** `connectedCallback`에서 캐싱한 EditManager. `disconnectedCallback`에서 사용. */
  private _editManagerRef: EditManager | null = null;

  /** 런타임 마스터 투영 메타데이터 */
  private _masterProjected = false;
  private _masterOriginId: string | undefined = undefined;
  private _masterLayer: 'underlay' | 'overlay' | undefined = undefined;
  private _allowMasterOverride: boolean | undefined = undefined;
  private _primaryFlow: PrimaryFlowKind | undefined = undefined;
  private _autoHeight: boolean | undefined = undefined;

  constructor() {
    super();
    this._shadowRoot = this.attachShadow({ mode: "open" });
  }

  connectedCallback() {
    this._editManagerRef = this.editManager;
    this.addEventListener('mouseenter', this._onLayoutMouseEnter);
    this.addEventListener('mouseleave', this._onLayoutMouseLeave);
    this.addEventListener('mousedown', this._onPlaceGunMouseDown);
    if (this._editManagerRef?.showPlaceholderBorders) {
      this.setAttribute('show-placeholder-borders', '');
    }
    this.layout();
    this._updateTdStaticAttr();
  }

  /**
   * 이 frame가 속한 문서의 EditManager를 반환한다.
   *
   * parent 체인을 따라 올라가 `LayoutPageElement.editManager`를 발견한다.
   * 문서에 연결되지 않은 경우 `null`을 반환한다.
   *
   * @returns 소속 문서의 EditManager. 문서에 연결되지 않았으면 `null`.
   */
  get editManager(): EditManager | null {
    let el: Element | null = this.parentElement;
    while (el) {
      if (el instanceof LayoutPageElement) return el.editManager;
      el = el.parentElement;
    }
    return null;
  }

  /**
   * 이 frame에 연결된 FrameEngine 인스턴스를 반환한다.
   *
   * 엔진은 `_layoutStructure()`에서 생성/갱신되며,
   * 하위 textFrame/image 요소들이 엔진 좌표에 접근할 수 있도록 한다.
   *
   * @returns FrameEngine 인스턴스. 연결 전이면 undefined.
   */
  get engine(): FrameEngine | undefined { return this._engine; }

  disconnectedCallback() {
    this.removeEventListener('mouseenter', this._onLayoutMouseEnter);
    this.removeEventListener('mouseleave', this._onLayoutMouseLeave);
    this.removeEventListener('mousedown', this._onPlaceGunMouseDown);
    const editManager = this._editManagerRef;
    if (editManager) {
      // G3(가상화 장기 detach): 서브트리 내부의 잔류 선택·이미지 포커스를 정리한다.
      // `_unregisterLayoutSubtree`는 `inSubtree(el) = el === root || root.contains(el)`
      // 로 root 자신의 선택도 함께 정리하므로 `_unregisterLayout`은 별도 호출하지
      // 않는다 — 둘 다 호출하면 중첩 프레임 detach에서 layoutSelectionChange가
      // 2회 발화한다. 활성 상태가 없으면 fast path로 즉시 복귀하므로 reconcile
      // churn 비용은 없다.
      editManager._unregisterLayoutSubtree(this);
    }
    this._editManagerRef = null;
    // 엔진을 부모 엔진 트리에서 제거하지 않는다.
    //
    // 부모 frame/document의 data setter reconcile 중 appendChild가 같은
    // 부모 내에서 요소를 재배치할 때 disconnectedCallback이 트리거된다.
    // 여기서 엔진을 splice하면 _buildTree가 findFrameEngineById로 기존 엔진을
    // 찾지 못해 새 엔진을 생성하게 되어, 엔진 인스턴스가 불필요하게 교체된다.
    // PageEngine._buildTree()가 어차피 전체 트리를 재구축하므로,
    // splice하지 않아도 최종 상태는 동일하며 기존 엔진 재사용으로 더 효율적이다.
  }

  static get observedAttributes() {
    return [
      'role', 'content-uid', 'group-member', 'priority', 'lock',
      'selected', 'hovered', 'reparent-target', 'td-static',
      'content-type-null', 'data-master-projected', 'border', 'show-placeholder-borders',
    ] as const;
  }

  attributeChangedCallback(name: string, _oldVal: string | null, newVal: string | null) {
    if (this._isSyncingAttribute) return;
    this._isSyncingAttribute = true;
    try {
      if (name === 'role') {
        this._role = newVal as FrameRole | undefined;
        this._updateLabelText();
      } else if (name === 'content-uid') {
        this._contentUid = newVal ?? undefined;
      } else if (name === 'group-member') {
        this._groupMember = newVal ?? undefined;
      } else if (name === 'priority') {
        this._priority = newVal !== null ? Number(newVal) : undefined;
      } else if (name === 'lock') {
        this._lock = newVal !== null;
      } else if (name === 'selected') {
        this._refreshThreadPortsState();
        // 선택 상태가 바뀌면 타원 placeholder 외곽선(:not([selected]))도 즉시 갱신한다.
        if (this._shape === 'ellipse') this._renderEllipseOverlay();
        else if (this._shape === 'line') this._renderLineOverlay();
        this._renderGuideOverlay();
      } else if (name === 'show-placeholder-borders') {
        // placeholder 외곽선은 SVG 오버레이가 그리므로 속성 토글 시 재렌더한다.
        if (this._shape === 'ellipse') this._renderEllipseOverlay();
        this._renderGuideOverlay();
      } else if (
        name === 'hovered'
        || name === 'reparent-target'
        || name === 'td-static'
        || name === 'content-type-null'
        || name === 'data-master-projected'
        || name === 'border'
      ) {
        if (this._shape === 'ellipse' && (name === 'hovered' || name === 'reparent-target')) {
          this._renderEllipseOverlay();
        }
        this._renderGuideOverlay();
      }
    } finally {
      this._isSyncingAttribute = false;
    }
  }

  /**
   * 구조 계산: 부모 엔진 트리에서 FrameEngine을 찾아 연결하거나,
   * 없으면 새로 생성/등록. GridCalculatorEngine은 FrameEngine의 gridCalculator를 재사용.
   * 내부 전용. `layout()`에서만 호출된다.
   */
  private _layoutStructure() {
    if (!this.isConnected || !this.parentModel) return;

    const ppm = this._getPpm();
    if (!isPositiveFiniteNumber(ppm)) return;

    const parentEngine = this._findParentEngine();
    if (!parentEngine) return;

    const frameData: FrameData = {
      type: 'frame',
      id: this.id || undefined,
      left: this._left,
      top: this._top,
      width: this._width,
      height: this._height,
      position: this._position,
      zIndex: this._zIndex,
      role: this._role,
      backgroundColor: this._backgroundColor,
      ...(this._backgroundTint !== undefined && this._backgroundTint !== 100 ? { backgroundTint: this._backgroundTint } : {}),
      ...(typeof this._backgroundOverprint === 'boolean' ? { backgroundOverprint: this._backgroundOverprint } : {}),
      backgroundOpacity: this._backgroundOpacity,
      ...(this._opacity !== undefined && this._opacity < 1 ? { opacity: this._opacity } : {}),
      borderTopWidth: this._borderTopWidth,
      borderBottomWidth: this._borderBottomWidth,
      borderLeftWidth: this._borderLeftWidth,
      borderRightWidth: this._borderRightWidth,
      borderStyle: this._borderStyle,
      borderColor: this._borderColor,
      ...(this._borderTint !== undefined && this._borderTint !== 100 ? { borderTint: this._borderTint } : {}),
      ...(typeof this._borderOverprint === 'boolean' ? { borderOverprint: this._borderOverprint } : {}),
      ...(this._borderRadius !== undefined && { borderRadius: this._borderRadius }),
      ...(this._shape !== undefined && { shape: this._shape }),
      ...(this._shape === 'line' && this._lineStyle !== undefined && { lineStyle: this._lineStyle }),
      paddingTop: this._paddingTop,
      paddingRight: this._paddingRight,
      paddingBottom: this._paddingBottom,
      paddingLeft: this._paddingLeft,
      contentUid: this._contentUid,
      groupMember: this._groupMember,
      priority: this._priority,
      lock: this._lock || undefined,
      rotation: this._rotation,
      ...(this._visible === false ? { visible: false } : {}),
      ...(this._lockupId ? { lockupId: this._lockupId } : {}),
      ...(this._crossPage ? { crossPage: this._crossPage } : {}),
      ...(this._masterLayer === 'overlay' ? { masterLayer: 'overlay' as const } : {}),
      ...(this._masterProjected ? { _masterProjected: true } : {}),
      ...(this._masterOriginId !== undefined ? { masterOriginId: this._masterOriginId } : {}),
      ...(this._allowMasterOverride === false ? { allowMasterOverride: false } : {}),
      ...(this._primaryFlow !== undefined ? { primaryFlow: this._primaryFlow } : {}),
      ...(this._autoHeight === true ? { autoHeight: true } : {}),
    };

    const found = this.id ? parentEngine.findFrameEngineById(this.id) : undefined;
    if (found instanceof FrameEngine) {
      this._engine = found;
      this._model = found.gridCalculator ?? undefined;
      found.data = frameData;
      found.parent = parentEngine;
      if (this._model) {
        this._syncGridCalculatorData();
      }
      this._rebuildChildEngines();
      if (found.gridCalculator && this._model !== found.gridCalculator) {
        this._model = found.gridCalculator;
        this._syncGridCalculatorData();
      }
      return;
    }

    if (!this._engine) {
      this._engine = FrameEngine.create(frameData, parentEngine);
      if (!this._model) {
        this._model = GridCalculatorEngine.create({
          width: 0, height: 0, columns: 1, gap: 0, paragraphStyle: {}, textStyle: {}, isFrame: true,
        }, this._getPpm());
      }
      this._engine.gridCalculator = this._model;
      this._registerInParent(parentEngine);
      this._rebuildChildEngines();
      if (this._engine.gridCalculator && this._model !== this._engine.gridCalculator) {
        this._model = this._engine.gridCalculator;
        this._syncGridCalculatorData();
      }
    } else {
      this._engine.data = frameData;
      this._engine.parent = parentEngine;
      if (this._model && this._engine.gridCalculator !== this._model) {
        this._engine.gridCalculator = this._model;
      }
      if (this._model) {
        this._syncGridCalculatorData();
      }
      this._rebuildChildEngines();
      if (this._engine.gridCalculator && this._model !== this._engine.gridCalculator) {
        this._model = this._engine.gridCalculator;
        this._syncGridCalculatorData();
      }
    }
  }

  /**
   * FrameEngine.layout()을 호출하여 자식 엔진 트리를 재구축한다.
   * resources와 docStyle은 PageEngine에서 가져온다.
   */
  private _rebuildChildEngines(): void {
    if (!this._engine) return;
    const pageEl = this._findPageElement();
    if (!pageEl?.engine) return;
    const docEngine = pageEl.engine;
    const ctx: FrameBuildContext = {
      prevContentEnginesByFrameId: new Map(),
      prevCellFrameEnginesById: new Map(),
      newEnginesCreated: false,
    };
    const resources = docEngine.resources;
    const docStyle = {
      paragraphStyle: docEngine.data.paragraphStyle,
      textStyle: docEngine.data.textStyle,
      ...(docEngine.docDefaults.styles !== undefined && { styles: docEngine.docDefaults.styles }),
    };
    this._engine.childrenData = this._readChildren();
    this._engine.layout(ctx, undefined, resources, docStyle);
  }


  /**
   * 부모 엔진 트리에 this._engine을 등록한다.
   * 이미 등록되어 있으면 스킵하여 중복을 방지한다.
   */
  private _registerInParent(parentEngine: FrameEngineParent): void {
    if (!this._engine || parentEngine.childFrameEngines.includes(this._engine)) return;
    if (parentEngine instanceof FrameEngine) {
      parentEngine.childEngines = [...parentEngine.childEngines, this._engine];
    } else if (parentEngine instanceof PageEngine) {
      parentEngine.childFrameEngines = [...parentEngine.childFrameEngines, this._engine];
    } else if (parentEngine instanceof TableCellEngine) {
      parentEngine.frameEngine = this._engine;
    }
  }

  /**
   * 현재 frame의 데이터로 GridCalculatorEngine 데이터를 갱신한다.
   * 엔진 트리에서 재사용한 GridCalculatorEngine을 DOM 상태와 동기화한다.
   */
  private _syncGridCalculatorData(): void {
    const tdParent = this.parentElement instanceof LayoutTableCellElement
      ? this.parentElement as LayoutTableCellElement
      : null;

    if (tdParent && this.position !== 'absolute') {
      const tdModel = tdParent.model;
      if (tdModel && this._model) {
        const tdContentWidth = tdModel.editableWidth;
        const tdContentHeight = tdModel.contentHeight;
        this._model.data = {
          paddingTop: this.paddingTop,
          paddingRight: this.paddingRight,
          paddingBottom: this.paddingBottom,
          paddingLeft: this.paddingLeft,
          columns: [tdContentWidth],
          gap: [],
          paragraphStyle: this.paragraphStyle,
          textStyle: this.textStyle,
          height: tdContentHeight,
          width: tdContentWidth,
          isFrame: true,
        };
      }
      return;
    }

    // 걸침 활성 시 엔진의 연속 공간 그리드로 동기화한다(§9.3, rev 7 B-30).
    // 선언 슬라이스를 덮어쓰면 스팬 중 DOM `_model`이 소유 면 폭으로 되돌아가,
    // 자식 텍스트프레임의 저장 배열 재스케일이 잘못된 폭을 기준으로 실행돼
    // 텍스트가 소유 면 폭으로 압축된다.
    const spanGridOptions = this._engine?.activeSpanGridOptions;
    if (spanGridOptions && this._model) {
      this._model.data = spanGridOptions;
      return;
    }

    const parentModel = this.parentModel;
    if (!parentModel) return;
    const { columnWidth, gaps } = parentModel;
    if (this._model) {
      let gcColumns: number | number[];
      let gcGap: number | number[];

      if (this.position !== 'absolute') {
        gcColumns = columnWidth.slice(this.left, this.left + this.width);
        gcGap = gaps.slice(this.left, this.left + this.width - 1);
      } else {
        const currentAbsWidth = this.absWidth;
        if (typeof this._savedColumns === 'number') {
          gcColumns = this._savedColumns;
        } else {
          const savedColTotal = (this._savedColumns as number[]).reduce((sum, w) => sum + w, 0);
          const gapTotal = Array.isArray(this._savedGap)
            ? this._savedGap.reduce((sum, g) => sum + g, 0)
            : ((this._savedColumns as number[]).length - 1) * (this._savedGap as number);
          const availableForColumns = currentAbsWidth - gapTotal;
          if (savedColTotal > 0 && availableForColumns > 0) {
            const scale = availableForColumns / savedColTotal;
            gcColumns = (this._savedColumns as number[]).map(w => w * scale);
          } else {
            gcColumns = this._savedColumns;
          }
        }
        gcGap = this._savedGap;
      }

      this._model.data = {
        paddingTop: this.paddingTop,
        paddingRight: this.paddingRight,
        paddingBottom: this.paddingBottom,
        paddingLeft: this.paddingLeft,
        columns: gcColumns,
        gap: gcGap,
        paragraphStyle: this.paragraphStyle,
        textStyle: this.textStyle,
        height: this.absHeight,
        width: this.absWidth,
        isFrame: true,
      };
    }
  }

  /**
   * 문서 요소에서 ppm을 가져온다.
   */
  private _getPpm(): number {
    const pageEl = this._findPageElement();
    return pageEl?.ppm ?? resolveHostPpm(this, DEFAULT_PPM);
  }

  /**
   * 부모 요소로부터 FrameEngineParent를 가져온다.
   */
  private _findParentEngine(): FrameEngineParent | null {
    const parent = this.parentElement;
    if (parent instanceof LayoutPageElement) return parent.engine ?? null;
    if (parent instanceof LayoutFrameElement) return parent.engine ?? null;
    const tdParent = this.parentElement;
    if (tdParent instanceof LayoutTableCellElement) {
      return (tdParent as LayoutTableCellElement).engine ?? null;
    }
    return null;
  }

  private _findPageElement(): LayoutPageElement | null {
    let el: Element | null = this.parentElement;
    while (el) {
      if (el instanceof LayoutPageElement) return el;
      el = el.parentElement;
    }
    return null;
  }

  /**
   * CSS 스타일 적용: `:host` 규칙, 리사이즈 핸들 규칙, 프레임 위치/크기 스타일.
   * 첫 호출 시 스타일시트와 리사이즈 핸들을 생성하고, 이후 호출 시 스타일만 갱신한다.
   * 내부 전용. `layout()`에서만 호출된다.
   */
  private _applyStyle() {
    if (!this.isConnected || !this.parentModel) return;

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
      styleEl.sheet.insertRule('@media screen { .resize-handle { position: absolute; width: 8px; height: 8px; background: white; border: 1px solid #4a90d9; border-radius: 50%; z-index: ' + Z_INDEX_RESIZE_HANDLE + '; pointer-events: auto; display: none; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { :host([editable-layout][selected]) .resize-handle { display: block; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { :host([td-static]) .resize-handle { display: none !important; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { .resize-handle[data-handle="top"] { top: -4px; left: 50%; transform: translateX(-50%); cursor: ns-resize; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { .resize-handle[data-handle="bottom"] { bottom: -4px; left: 50%; transform: translateX(-50%); cursor: ns-resize; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { .resize-handle[data-handle="left"] { left: -4px; top: 50%; transform: translateY(-50%); cursor: ew-resize; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { .resize-handle[data-handle="right"] { right: -4px; top: 50%; transform: translateY(-50%); cursor: ew-resize; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { .resize-handle[data-handle="nw"] { top: -4px; left: -4px; cursor: nwse-resize; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { .resize-handle[data-handle="ne"] { top: -4px; right: -4px; cursor: nesw-resize; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { .resize-handle[data-handle="sw"] { bottom: -4px; left: -4px; cursor: nesw-resize; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { .resize-handle[data-handle="se"] { bottom: -4px; right: -4px; cursor: nwse-resize; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { .resize-handle[data-handle="start"] { left: -5px; top: 50%; transform: translateY(-50%); cursor: crosshair; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { .resize-handle[data-handle="end"] { right: -5px; top: 50%; transform: translateY(-50%); cursor: crosshair; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { :host([data-line-shape]) { border: none !important; outline: none !important; box-shadow: none !important; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { :host([data-line-shape]) .empty-guide { display: none !important; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { .type-label { position: absolute; top: 0; left: 0; padding: 0px 0px 0px 6px; color: #fff; font-family: "Wanted Sans Variable"; font-size: 12px; line-height: 1.3; pointer-events: auto; user-select: none; cursor: grab; z-index: ' + Z_INDEX_TYPE_LABEL + '; display: none; white-space: nowrap; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { :host([hovered]) .type-label { display: flex; align-items: center; gap: 4px; background: rgba(74, 144, 217, 0.85); cursor: grab; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { :host([selected]) .type-label { display: flex; align-items: center; gap: 4px; background: rgba(255, 0, 0, 0.85); cursor: grab; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { :host([reparent-target]) .type-label { display: flex; align-items: center; gap: 4px; background: rgba(255, 152, 0, 0.85); cursor: grab; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { :host([editable-layout][selected]) .type-label:active, :host([editable-layout][hovered]) .type-label:active { cursor: grabbing; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { :host([td-static]) .type-label { cursor: default; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { :host([td-static][selected]) .type-label { background: rgba(255, 0, 0, 0.85); cursor: default; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { :host([text-focused]) .type-label { display: none; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { .type-label .parent-btn { pointer-events: auto; cursor: pointer; padding: 1px 8px 3px 0px; user-select: none; opacity: 0.85; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { .type-label .parent-btn:hover { opacity: 1; } }', styleEl.sheet.cssRules.length);
      // 완전히 비어 있는 프레임(자식 없음)의 안내선 X — SVG 두 대각선을 회색으로 그려
      // "내용이 비어 있음"을 표시한다. pointer-events는 none이라 편집 이벤트를 가로채지 않는다.
      styleEl.sheet.insertRule('@media screen { .empty-guide { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; display: none; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { :host([show-placeholder-borders][empty]) .empty-guide { display: block; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { :host([lockup-selected]) { box-shadow: none !important; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { :host([lockup-selected]) .resize-handle { display: none !important; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { :host([data-align-key-object]) { outline: 2.5px solid #1d4ed8 !important; outline-offset: 1px !important; box-shadow: none !important; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule('@media screen { :host([data-low-opacity][selected]), :host([data-low-opacity][hovered]) { opacity: 0.25 !important; } }', styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule(`@media screen { :host([data-master-primary="text"][show-placeholder-borders])::before { content: "P·T"; position: absolute; top: 0; left: 0; z-index: ${Z_INDEX_TYPE_LABEL}; padding: 1px 3px; font-size: 8px; line-height: 1; font-family: sans-serif; font-weight: 700; color: #ffffff; background: #4f46e5; pointer-events: none; } }`, styleEl.sheet.cssRules.length);
      styleEl.sheet.insertRule(`@media screen { :host([data-master-primary="image"][show-placeholder-borders])::before { content: "P·I"; position: absolute; top: 0; left: 0; z-index: ${Z_INDEX_TYPE_LABEL}; padding: 1px 3px; font-size: 8px; line-height: 1; font-family: sans-serif; font-weight: 700; color: #ffffff; background: #0891b2; pointer-events: none; } }`, styleEl.sheet.cssRules.length);

      const threadPortRules = [
        `@media screen { .thread-port { position: absolute; width: 10px; height: 10px; box-sizing: border-box; border: 1px solid #4a90d9; background: #ffffff; border-radius: 2px; z-index: ${Z_INDEX_THREAD_PORT}; pointer-events: auto; display: none; cursor: crosshair; } }`,
        '@media screen { .thread-port::after { content: ""; position: absolute; inset: -4px; } }',
        '@media screen { :host([selected]) .thread-port { display: block; } }',
        // 선택 없이도(기본 선택 모드) 포트를 호버로 노출해 드래그 체결을 바로 시작할
        // 수 있게 한다 — in-port는 아래 empty 규칙(!important)이 여전히 우선한다.
        '@media screen { :host(:hover) .thread-port { display: block; } }',
        '@media screen { :host([thread-linking]) .thread-port { display: block; } }',
        '@media screen { :host([td-static]) .thread-port { display: none !important; } }',
        // in-port는 "이전 프레임과 연결됨" 지표 전용이다 — 미연결(empty) 시 숨긴다.
        '@media screen { .thread-port[data-port-kind="in"][data-port-state="empty"] { display: none !important; } }',
        // 리사이저(모서리 핸들)를 가리지 않도록 in-port는 상단에서 20%, out-port는
        // 하단에서 20%(= 상단 80%) 위치에 둔다 (포트 10px의 중심을 기준).
        '@media screen { .thread-port[data-port-kind="in"] { left: -5px; top: calc(20% - 5px); } }',
        '@media screen { .thread-port[data-port-kind="out"] { right: -5px; bottom: calc(20% - 5px); } }',
        '@media screen { .thread-port[data-port-state="linked"] { background: #4a90d9; } }',
        '@media screen { .thread-port[data-port-state="overset"] { background: #ff3b30; border-color: #ff3b30; } }',
        '@media screen { .thread-port[data-port-state="overset"]::before { content: "+"; position: absolute; inset: 0; color: #ffffff; font-size: 10px; line-height: 8px; text-align: center; } }',
        '@media screen { .thread-port[data-port-state="source"] { background: #ffb300; border-color: #ffb300; } }',
        '@media screen { :host([thread-link-target]) { outline: #4a90d9 dashed 2px !important; outline-offset: -2px !important; box-shadow: none !important; } }',
      ];
      for (const rule of threadPortRules) {
        styleEl.sheet.insertRule(rule, styleEl.sheet.cssRules.length);
      }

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

      if (!this._emptyGuideEl) {
        const svgNS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNS, 'svg');
        svg.classList.add('empty-guide');
        svg.setAttribute('viewBox', '0 0 100 100');
        svg.setAttribute('preserveAspectRatio', 'none');

        // 대각선 두 개: 좌상→우하, 우상→좌하
        const diagonals: Array<[number, number, number, number]> = [
          [0, 0, 100, 100],
          [100, 0, 0, 100],
        ];
        for (const [x1, y1, x2, y2] of diagonals) {
          const line = document.createElementNS(svgNS, 'line');
          line.setAttribute('x1', String(x1));
          line.setAttribute('y1', String(y1));
          line.setAttribute('x2', String(x2));
          line.setAttribute('y2', String(y2));
          line.setAttribute('stroke', '#aaaaaa');
          line.setAttribute('stroke-width', '1');
          line.setAttribute('vector-effect', 'non-scaling-stroke');
          svg.appendChild(line);
        }

        this._emptyGuideEl = svg;
        this._shadowRoot.appendChild(this._emptyGuideEl);
      }
    }

    this._ensureResizeHandles();
    this._updateResizeHandleCursors();
    this._ensureThreadPorts();
    this._refreshThreadPortsState();

    const tdParent = this.parentElement instanceof LayoutTableCellElement
      ? this.parentElement as LayoutTableCellElement
      : null;
    const isStaticInTd = !!tdParent && this.position !== 'absolute';

    const styleHeight = isStaticInTd && this._model
      ? `${this._model.contentHeight}mm`
      : `${this.absHeight}mm`;
    const styleWidth = isStaticInTd && this._model
      ? `${this._model.editableWidth}mm`
      : `${this.absWidth}mm`;
    // 걸침 프레임은 해석 사각형(소유 면 로컬)이 선언 좌표를 대체한다 (§9.3).
    const span = this._engine?.crossPageSpan;
    const styleLeft = isStaticInTd
      ? `${tdParent!.paddingLeft}mm`
      : `${span ? this.absLeft : this.relLeft}mm`;
    const styleTop = isStaticInTd
      ? `${tdParent!.paddingTop}mm`
      : `${span ? this.absTop : this.relTop}mm`;

    const hostRule = styleEl!.sheet!.cssRules[0] as CSSStyleRule;
    const hostStyle: Partial<CSSStyleDeclaration> = {
      display: this._visible === false ? 'none' : 'inline-block',
      boxSizing: 'border-box',
      height: styleHeight,
      left: styleLeft,
      position: 'absolute',
      top: styleTop,
      width: styleWidth,
      zIndex: `${this.renderZIndex}`,
      transformOrigin: 'center center',
      opacity: this._opacity !== undefined && this._opacity < 1 ? String(this._opacity) : '',
    };
    Object.assign<CSSStyleDeclaration, Partial<CSSStyleDeclaration>>(hostRule.style, hostStyle);
    applyDomBackgroundPaint(hostRule.style, this, {
      colorName: this._backgroundColor,
      tint: this._backgroundTint,
      opacity: this._opacity,
      channelOpacity: this._backgroundOpacity,
      overprint: this._backgroundOverprint,
      geometryVisible: this._shape !== 'ellipse' && this._shape !== 'line' && isPositiveFiniteNumber(this.absWidth) && isPositiveFiniteNumber(this.absHeight),
      forceTransparent: this._shape === 'ellipse' || this._shape === 'line',
    });
    this._syncHostOverprintAttribute();
    if (this._opacity !== undefined && this._opacity < 0.25) {
      this.setAttribute('data-low-opacity', '');
    } else {
      this.removeAttribute('data-low-opacity');
    }

    // 회전 표시 (ENGINE.md § 13.5) — host에 자기 중심 회전. transform-origin은
    // 프레임 중심(border-box). 자식(문단/컬럼/라인/스팬/커서)은 전부 로컬 좌표라
    // 표시는 공짜 회전. applyHostTransform 단일 소유 — reparent 임시 병진 보존.
    applyHostTransform(this, { rotationDeg: this._rotation ?? 0 });
    // 회전 상태 속성 — 리사이즈 핸들 비활성 가드(§6.2)의 CSS 셀렉터 소비.
    if (this._rotation !== undefined) {
      this.setAttribute('rotated', '');
    } else {
      this.removeAttribute('rotated');
    }

    // 모서리 둥글기 — :host의 배경색·외곽선이 둥근 모서리를 따르도록 한다.
    // overflow는 건드리지 않는다: 리사이즈 핸들(-4px)·스레드 포트(-5px)가
    // :host 바깥으로 돌출되므로 hidden이면 잘린다. 반경이 0이면 빈 문자열로
    // 인라인 스타일이 해제된다 (기존 직각 프레임 스타일 불변).
    // 타원(shape === 'ellipse')에서는 코너 라운딩을 소비하지 않는다 (shape 우선).
    this.style.borderRadius = this._shape === 'ellipse' || this._shape === 'line'
      ? ''
      : toCssBorderRadiusMm(this._effectiveCornerRadii());

    // 프레임 크기/패딩/모서리/타원 변경 시 contentCornerRadii/clipShape가
    // 달라질 수 있으므로 자식 이미지의 클리핑을 항상 갱신한다 (해제 시에도
    // 이전 border-radius/clip-path를 지운다).
    for (const item of this.items) {
      if (item instanceof LayoutImageElement) {
        item.refreshParentCornerClip();
        item.refreshParentShapeClip();
      }
    }
  }

  /**
   * 프레임의 현재 폭·높이에 맞게 클램핑된 유효 모서리 반경 (mm).
   *
   * 엔진이 있으면 `FrameEngine.effectiveCornerRadii`(CSS Level 3 비례 축소
   * 포함)를 단일 소스로 소비하고, 엔진 부재(초기 라이프사이클) 시에만
   * 동일 공식으로 로컬 계산한다.
   *
   * @returns 유효 외곽 4모서리 반경 (직각이면 모두 0)
   * @throws 없음
   */
  private _effectiveCornerRadii(): ResolvedCornerRadii {
    if (this._engine) return this._engine.effectiveCornerRadii;
    return resolveEffectiveCornerRadii(this._borderRadius, this.absWidth, this.absHeight);
  }

  private _ensureResizeHandles(): void {
    const isLine = this._shape === 'line';
    const expectedCount = isLine ? 2 : 8;
    const expectedFirst = isLine ? 'start' : 'top';
    if (
      this._resizeHandles.length === expectedCount &&
      this._resizeHandles[0]?.getAttribute('data-handle') === expectedFirst
    ) {
      return;
    }

    this._resizeHandles = [];
    this._shadowRoot.querySelectorAll('.resize-handle').forEach((h) => h.remove());

    const dirs = isLine
      ? (['start', 'end'] as const)
      : (['top', 'bottom', 'left', 'right', 'nw', 'ne', 'sw', 'se'] as const);

    for (const dir of dirs) {
      const handle = document.createElement('div');
      handle.classList.add('resize-handle');
      handle.setAttribute('data-handle', dir);
      this._shadowRoot.appendChild(handle);
      this._resizeHandles.push(handle);
    }
  }

  /**
   * 스레드 포트 노드의 존재를 프레임 content 형태에 맞춘다.
   *
   * 포트는 직계 자식이 정확히 하나이고 그것이 `x-layout-text-frame`인 프레임에만
   * 생성된다 (설계 §3.1 — 중첩 frame·다중 자식 프레임은 v1 미표시, API는 동작).
   * 형태가 바뀌면 기존 포트를 제거한다.
   *
   * @returns 없음
   * @throws 없음
   */
  private _ensureThreadPorts(): void {
    if (this._threadPortTextFrame() === null && this._threadPortTable() === null) {
      this._threadPortIn?.remove();
      this._threadPortOut?.remove();
      this._threadPortIn = null;
      this._threadPortOut = null;
      return;
    }
    if (this._threadPortIn !== null && this._threadPortOut !== null) return;
    this._threadPortIn = this._createThreadPort('in');
    this._threadPortOut = this._createThreadPort('out');
    this._shadowRoot.appendChild(this._threadPortIn);
    this._shadowRoot.appendChild(this._threadPortOut);
  }

  /**
   * 포트 요소 하나를 생성한다 (리스너 없음 — 컨트롤러가 composedPath로 소유).
   *
   * @param kind - `'in'`(좌상단) / `'out'`(우하단)
   * @returns 생성된 포트 요소
   * @throws 없음
   */
  private _createThreadPort(kind: 'in' | 'out'): HTMLDivElement {
    const port = document.createElement('div');
    port.classList.add('thread-port');
    port.setAttribute('data-thread-port', '');
    port.setAttribute('data-port-kind', kind);
    port.setAttribute('data-port-state', 'empty');
    return port;
  }

  /**
   * 포트가 대표할 단락 id를 반환한다 — 직계 자식이 단일 `x-layout-text-frame`일 때만.
   *
   * @returns 단락 id. 포트 대상이 아니면 null
   * @throws 없음
   */
  private _threadPortTextFrame(): LayoutTextFrameElement | null {
    const items = this.items;
    if (items.length !== 1) return null;
    const only = items[0]!;
    if (only.localName !== 'x-layout-text-frame') return null;
    return only as LayoutTextFrameElement;
  }

  /**
   * 직계 자식이 단일 `x-layout-table`일 때 해당 표 요소를 반환한다.
   */
  private _threadPortTable(): HTMLElement | null {
    const items = this.items;
    if (items.length !== 1) return null;
    const only = items[0];
    if (!only || only.localName !== 'x-layout-table') return null;
    return only as HTMLElement;
  }

  /**
   * 포트를 생성·갱신한다 (호스트/컨트롤러 커밋 경로용 공개 진입점).
   *
   * 스레드 변경(link/unlink/split) 후 문서/페이지 `stories` setter가 호출한다.
   * 선택 중이 아니면 상태 계산은 생략되고(포트 숨김), 선택 시
   * `selected` attribute 변경이 상태를 갱신한다.
   *
   * @returns 없음
   * @throws 없음
   */
  refreshThreadPorts(): void {
    this._ensureThreadPorts();
    this._refreshThreadPortsState();
  }

  /**
   * 포트 상태(`data-port-state`)를 엔진 스레드 상태로 갱신한다.
   *
   * 상태 단일 소스는 `EditManager.getThreadState`(엔진 getter 소비). 선택 중일
   * 때만 계산한다 (포트는 `[selected]`에서만 표시). 1프레임 스토리는 연결
   * 표시상 무소속(empty)이되 tail 오버셋은 표시한다 — 포트의 연결 어포던스와
   * 오버셋 정보는 별개다.
   *
   * @returns 없음
   * @throws 없음
   */
  private _refreshThreadPortsState(): void {
    const inPort = this._threadPortIn;
    const outPort = this._threadPortOut;
    if (inPort === null || outPort === null) return;
    if (!this.hasAttribute('selected') && !this.hasAttribute('thread-linking')) return;

    const textFrame = this._threadPortTextFrame();
    const tableEl = textFrame === null ? this._threadPortTable() : null;
    const manager = (textFrame !== null || tableEl !== null) ? this.editManager : null;
    const state = manager !== null && textFrame !== null
      ? manager.getThreadState(textFrame)
      : (manager !== null && tableEl !== null ? manager.getTableThreadState(this) : null);
    if (state === null) {
      inPort.setAttribute('data-port-state', 'empty');
      outPort.setAttribute('data-port-state', 'empty');
      inPort.title = '이전 프레임과 연결됨';
      outPort.title = '다음 프레임에 연결 (드래그)';
      return;
    }
    const linked = state.totalFrames > 1;
    if (inPort.getAttribute('data-port-state') !== 'source') {
      inPort.setAttribute('data-port-state', linked && state.index > 0 ? 'linked' : 'empty');
    }
    if (outPort.getAttribute('data-port-state') !== 'source') {
      outPort.setAttribute('data-port-state',
        state.isOverset ? 'overset' : (linked && state.index < state.totalFrames - 1 ? 'linked' : 'empty'));
    }
    inPort.title = '이전 프레임과 연결됨';
    outPort.title = state.isOverset
      ? (tableEl !== null ? '넘친 표 행 있음' : '넘친 텍스트 있음')
      : '다음 프레임에 연결 (드래그)';
  }

  /**
   * 회전 프레임 리사이즈 핸들의 CSS 커서를 회전각에 맞게 재매핑한다
   * (docs/EDITING_LAYOUT.md § 9.1 §4-1, 리뷰 B-8(ii)).
   *
   * 핸들은 호스트 `rotate(θ)`를 상속해 시각적으로 회전하지만 CSS 커서는 축정렬이라,
   * 유효 회전각(θ mod 90°, 45° 단위로 스냅)에 따라 ew↔ns·nwse↔nesw 스왑 및
   * 축↔대각 전환을 인라인 스타일로 적용한다. 회전 0이면 인라인 커서를 지워
   * 기존 CSS 규칙을 그대로 따른다 (RC-3 byte-identity).
   *
   * @returns 없음
   * @throws 없음
   */
  private _updateResizeHandleCursors(): void {
    // 유효 회전각(Σθ = 조상+자기, B-8(ii)): 중첩 회전 프레임에서 핸들의 화면 방향은
    // 체인 합이므로 absTransform에서 산출한다. 회전 0이면 인라인 커서를 지운다.
    const rot = hostRotationDeg(this._engine?.absTransform);
    for (const handle of this._resizeHandles) {
      const dir = handle.getAttribute('data-handle') ?? '';
      if (rot === 0 || dir === 'start' || dir === 'end') {
        handle.style.cursor = '';
        continue;
      }
      handle.style.cursor = this._rotatedCursor(dir, rot);
    }
  }

  /** 핸들 방향의 base 각도(도, mod 180)를 회전각만큼 돌린 뒤 nearest 45° 커서로 매핑한다. */
  private _rotatedCursor(handle: string, degrees: number): string {
    const baseAngle: Record<string, number> = {
      top: 90, bottom: 90, left: 0, right: 0,
      nw: 135, se: 135, ne: 45, sw: 45,
    };
    const angle = ((((baseAngle[handle] ?? 0) + degrees) % 180) + 180) % 180;
    if (angle < 22.5 || angle >= 157.5) return 'ew-resize';
    if (angle < 67.5) return 'nesw-resize';
    if (angle < 112.5) return 'ns-resize';
    return 'nwse-resize';
  }

  /**
   * 타원 프레임의 배경·테두리·placeholder 외곽선을 단일 SVG 오버레이로 렌더링한다.
   *
   * CSS `clip-path`를 `:host`에 직접 걸지 않는다 — 리사이즈 핸들(-4px)·스레드
   * 포트(-5px)가 `:host` 바깥으로 돌출되므로 클리핑되면 안 된다. 대신 slot 앞에
   * SVG를 배치해 slotted 콘텐츠 아래에 페인트한다.
   *
   * 테두리는 **균일 두께 단일 스트로크**(§2.3 스펙): 4면 두께 최댓값을 쓰고,
   * 외곽에서 t/2 내측 축소 타원을 중심선으로 스트로크한다. dash 계수는 PDF
   * `getDash`와 동일(`dashed [3t, 1.5t]` / `dotted [t, t]`) — 시각 패리티 계약.
   *
   * @throws 없음
   */
  private _hasVisibleBorderColor(): boolean {
    const trimmed = this.borderColor?.trim() ?? '';
    if (
      !trimmed ||
      isSkippableShapePaintColorName(this.borderColor) ||
      (this._borderStyle as string) === 'none'
    ) {
      return false;
    }
    const css = resolveShapePaintCssColor(this._borderColor, this._borderTint);
    return css !== undefined && css !== 'transparent';
  }

  /**
   * 4분할 테두리 div(`_borderEls`)를 정리한다 — `activeDirs`가 주어지면
   * 그 외 방향만, 생략하면 전체를 제거한다.
   *
   * @param activeDirs - 유지할 방향 집합 (생략 시 전체 제거)
   * @returns 없음
   */
  private _clearBorderDivs(activeDirs?: ReadonlySet<string>): void {
    for (const dir of ['top', 'bottom', 'left', 'right'] as const) {
      if (activeDirs !== undefined && activeDirs.has(dir)) continue;
      if (this._borderEls[dir]) {
        this._borderEls[dir]!.remove();
        this._borderEls[dir] = null;
      }
    }
  }

  /**
   * 타원 배경/테두리 페인트 상태를 단일 규칙으로 해석한다.
   * `_renderEllipseOverlay`와 `_syncHostOverprintAttribute`가 공유한다.
   *
   * @param ppm - pixels-per-mm
   * @returns 타원 스트로크 두께·배경/테두리 CSS·가시성·기하 가시성
   */
  private _resolveEllipsePaintState(ppm: number): {
    strokeMm: number;
    bgCss: string;
    borderCss: string;
    hasBorder: boolean;
    hasBackground: boolean;
    cx: number;
    cy: number;
    bgGeometryVisible: boolean;
    borderGeometryVisible: boolean;
  } {
    const strokeMm = this._engine
      ? this._engine.effectiveEllipseStrokeWidthMm
      : maxPositiveFiniteMm([this.borderTopWidth, this.borderRightWidth, this.borderBottomWidth, this.borderLeftWidth]);
    const bgCss = resolveShapePaintCssColor(this._backgroundColor, this._backgroundTint) ?? 'transparent';
    const borderCss = resolveShapePaintCssColor(this.borderColor, this._borderTint) ?? 'transparent';
    const hasBorder = this._isBorderStyleVisible() && this._hasVisibleBorderColor() && isPositiveFiniteNumber(strokeMm);
    const trimmedBg = this._backgroundColor?.trim() ?? '';
    const hasBackground = trimmedBg !== ''
      && !isSkippableShapePaintColorName(this._backgroundColor)
      && bgCss !== 'transparent';
    const cx = (this.absWidth * ppm) / 2;
    const cy = (this.absHeight * ppm) / 2;
    const bgGeometryVisible = this._resolveEllipseBgGeometryVisible(cx, cy);
    const tpx = computePositivePxFromMm(strokeMm, ppm);
    const borderGeometryVisible = hasBorder
      && tpx !== undefined
      && isPositiveFiniteNumber(cx - tpx / 2)
      && isPositiveFiniteNumber(cy - tpx / 2);
    return { strokeMm, bgCss, borderCss, hasBorder, hasBackground, cx, cy, bgGeometryVisible, borderGeometryVisible };
  }

  /**
   * 사각형/둥근 테두리 페인트 상태를 단일 규칙으로 해석한다.
   * 4분할·둥근·호스트 overprint가 공유하는 테두리 CSS와 둥근 기하를 산출한다.
   *
   * @param ppm - pixels-per-mm
   * @returns 테두리 CSS·스트로크 두께(mm)·px 환산 ppm·기하 가시성
   */
  private _resolveBorderPaintState(ppm: number): {
    borderCss: string;
    strokeWidthMm: number | undefined;
    ppm: number;
    geometryVisible: boolean;
  } {
    const borderCss = resolveShapePaintCssColor(this.borderColor, this._borderTint) ?? 'transparent';
    const rounded = this._resolveRoundedBorderOverprintInput(ppm);
    return {
      borderCss,
      strokeWidthMm: rounded.strokeWidthMm,
      ppm: rounded.ppm,
      geometryVisible: rounded.geometryVisible,
    };
  }

  private _renderEllipseOverlay(): void {
    const ppm = this._getPpm();

    // 사각형/둥근 경로에서 전환 시 기존 테두리 DOM 잔여물을 제거한다(이중 렌더 방지).
    this._clearBorderDivs();
    if (this._roundedBorderEl) {
      this._roundedBorderEl.remove();
      this._roundedBorderEl = null;
    }

    if (this._ellipseOverlayEl) {
      this._ellipseOverlayEl.remove();
      this._ellipseOverlayEl = null;
    }

    const ellipsePaint = this._resolveEllipsePaintState(ppm);
    const { strokeMm, bgCss, borderCss, hasBorder, hasBackground } = ellipsePaint;

    // `border` 속성은 placeholder 외곽선 CSS(`:not([border])`)의 입력 계약이다 —
    // rect/rounded 경로와 동일하게 타원에서도 유지해, 타원 프레임에 직사각형
    // placeholder 외곽선이 이중으로 그려지지 않게 한다.
    if (hasBorder) {
      this.setAttribute('border', '');
    } else {
      this.removeAttribute('border');
    }

    // placeholder 외곽선 — CSS 직사각 placeholder(:not([border])·:not([td-static])
    // ·:not([hovered])·:not([reparent-target])·:not([selected]))와 동일한 가드 조건.
    const hasPlaceholder = this.hasAttribute('show-placeholder-borders')
      && !this.hasAttribute('border')
      && !this.hasAttribute('td-static')
      && !this.hasAttribute('hovered')
      && !this.hasAttribute('reparent-target')
      && !this.hasAttribute('selected');

    if (!hasBorder && !hasBackground && !hasPlaceholder) return;

    const cx = ellipsePaint.cx;
    const cy = ellipsePaint.cy;
    const ns = 'http://www.w3.org/2000/svg';

    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('data-ellipse-overlay', '');
    svg.style.position = 'absolute';
    svg.style.inset = '0';
    svg.style.width = '100%';
    svg.style.height = '100%';
    svg.style.pointerEvents = 'none';
    svg.style.overflow = 'visible';
    svg.style.zIndex = String(Z_INDEX_FRAME_BORDER);

    const makeEllipse = (rx: number, ry: number): SVGEllipseElement => {
      const el = document.createElementNS(ns, 'ellipse');
      el.setAttribute('cx', String(cx));
      el.setAttribute('cy', String(cy));
      el.setAttribute('rx', String(rx));
      el.setAttribute('ry', String(ry));
      return el;
    };

    // 배경 — 외곽 타원 전체 (색상 + 투명도 hex8)
    if (hasBackground) {
      const bg = makeEllipse(cx, cy);
      bg.setAttribute(
        'fill',
        bgCss +
        opacityToHex(this._backgroundOpacity ?? 1),
      );
      const bgPaint = resolveDomSurfacePaint(this, {
        kind: 'shape-fill',
        colorName: this._backgroundColor,
        tint: this._backgroundTint,
        overprint: this._backgroundOverprint,
        opacity: this._opacity,
        channelOpacity: this._backgroundOpacity,
        geometryVisible: ellipsePaint.bgGeometryVisible,
        preResolvedCssColor: bgCss,
      });
      syncDomOverprintAttr(bg, bgPaint.overprintActive);
      svg.appendChild(bg);
    }

    // 테두리 — 중심선 타원 (외곽에서 t/2 내측 축소)
    if (hasBorder) {
      const tpx = computePositivePxFromMm(strokeMm, ppm);
      if (tpx !== undefined) {
        const rx = cx - tpx / 2;
        const ry = cy - tpx / 2;
        if (isPositiveFiniteNumber(rx) && isPositiveFiniteNumber(ry)) {
          const stroke = makeEllipse(rx, ry);
          stroke.setAttribute('fill', 'none');
          stroke.setAttribute('stroke', borderCss);
          stroke.setAttribute('stroke-width', String(tpx));
          stroke.setAttribute('stroke-linecap', 'butt');
          const style = this.borderStyle || DEFAULT_BORDER_STYLE;
          if (style === 'dashed') {
            stroke.setAttribute('stroke-dasharray', `${3 * tpx} ${1.5 * tpx}`);
          } else if (style === 'dotted') {
            stroke.setAttribute('stroke-dasharray', `${tpx} ${tpx}`);
          }
          const borderPaint = resolveDomSurfacePaint(this, {
            kind: 'shape-stroke',
            colorName: this.borderColor,
            tint: this._borderTint,
            overprint: this._borderOverprint,
            opacity: this._opacity,
            strokeWidthMm: strokeMm,
            ppm,
            geometryVisible: ellipsePaint.borderGeometryVisible,
            preResolvedCssColor: borderCss,
          });
          syncDomOverprintAttr(stroke, borderPaint.overprintActive);
          svg.appendChild(stroke);
        }
      }
    }

    // placeholder 외곽선 — CSS 직사각 placeholder의 타원 상응물
    if (hasPlaceholder) {
      const ph = makeEllipse(cx, cy);
      ph.setAttribute('fill', 'none');
      ph.setAttribute('stroke', '#aaaaaa');
      ph.setAttribute('stroke-width', '1');
      ph.setAttribute('stroke-dasharray', '4 3');
      svg.appendChild(ph);
    }

    // slot 앞(가장 앞)에 배치해 slotted 콘텐츠 아래에 페인트한다.
    this._shadowRoot.insertBefore(svg, this._shadowRoot.firstChild);
    this._ellipseOverlayEl = svg;
  }

  /**
   * 직선(`shape === 'line'`) 단일 SVG 오버레이를 생성·갱신한다.
   * 엔진 순수 함수(`line-geometry.ts`)가 산출한 mm 좌표를 viewBox에 직접 삽입해
   * DOM과 PDF 출력을 100% 일치시킨다.
   */
  private _renderLineOverlay(): void {
    if (!this.isConnected || !this.parentModel) return;
    if (this._shape !== 'line') return;

    const ppm = this._getPpm();
    if (!isPositiveFiniteNumber(ppm)) return;

    this.removeAttribute('border');
    this._clearBorderDivs();

    const wMm = this.absWidth;
    const hMm = this.absHeight;
    if (!isPositiveFiniteNumber(wMm) || !isPositiveFiniteNumber(hMm)) {
      if (this._lineOverlayEl) {
        this._lineOverlayEl.remove();
        this._lineOverlayEl = null;
      }
      return;
    }

    const cy = hMm / 2;
    const lineInfo = this._resolveLineOverprintInput(ppm);
    const {
      resolved,
      startPrim,
      endPrim,
      seg,
      strokeWidthMm,
      hasLineGeometry,
      cssColor,
    } = lineInfo;

    if (this._lineOverlayEl) {
      this._lineOverlayEl.remove();
      this._lineOverlayEl = null;
    }

    const SVG_NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('data-line-overlay', '');
    svg.setAttribute('viewBox', `0 0 ${wMm} ${hMm}`);
    Object.assign(svg.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      width: '100%',
      height: '100%',
      overflow: 'visible',
      pointerEvents: 'none',
      zIndex: String(Z_INDEX_FRAME_BORDER),
    });

    // 1. 넓은 투명 히트 영역 (<line> stroke만 클릭 가능)
    const hitStrokeMm = Math.max(resolved.strokeWidth, LINE_DOM_HIT_STROKE_MIN_PX / ppm);
    const hitLine = document.createElementNS(SVG_NS, 'line');
    hitLine.setAttribute('x1', '0');
    hitLine.setAttribute('y1', String(cy));
    hitLine.setAttribute('x2', String(wMm));
    hitLine.setAttribute('y2', String(cy));
    hitLine.setAttribute('stroke', 'transparent');
    hitLine.setAttribute('stroke-width', String(hitStrokeMm));
    hitLine.style.pointerEvents = 'stroke';
    hitLine.style.cursor = 'move';
    svg.appendChild(hitLine);

    // 2. 양 끝 화살표 기하 & 선 본체 트리밍 (호스트/자식 공용 헬퍼 — 규칙 R-2)
    const lineVisible = hasLineGeometry;
    const linePaint = resolveDomSurfacePaint(this, {
      kind: 'shape-stroke',
      colorName: resolved.strokeColor,
      tint: resolved.strokeTint,
      overprint: resolved.strokeOverprint,
      opacity: this._opacity,
      strokeWidthMm,
      ppm: lineInfo.ppm,
      geometryVisible: hasLineGeometry,
      preResolvedCssColor: cssColor,
    });
    const lineOverprint = linePaint.overprintActive;

    // 3. 선 본체 스트로크
    if (seg !== null && lineVisible) {
      if (resolved.strokeStyle === 'double') {
        const { bandWidth, offset } = computeDoubleLineMetrics(resolved.strokeWidth);
        for (const dy of [-offset, offset]) {
          const lineEl = document.createElementNS(SVG_NS, 'line');
          lineEl.setAttribute('x1', String(seg.x1));
          lineEl.setAttribute('y1', String(cy + dy));
          lineEl.setAttribute('x2', String(seg.x2));
          lineEl.setAttribute('y2', String(cy + dy));
          lineEl.setAttribute('stroke', cssColor);
          lineEl.setAttribute('stroke-width', String(bandWidth));
          lineEl.setAttribute('stroke-linecap', resolved.lineCap);
          syncDomOverprintAttr(lineEl, lineOverprint);
          svg.appendChild(lineEl);
        }
      } else {
        const lineEl = document.createElementNS(SVG_NS, 'line');
        lineEl.setAttribute('x1', String(seg.x1));
        lineEl.setAttribute('y1', String(cy));
        lineEl.setAttribute('x2', String(seg.x2));
        lineEl.setAttribute('y2', String(cy));
        lineEl.setAttribute('stroke', cssColor);
        lineEl.setAttribute('stroke-width', String(resolved.strokeWidth));
        lineEl.setAttribute('stroke-linecap', resolved.lineCap);
        const dash = computeLineDashArray(resolved.strokeStyle, resolved.strokeWidth, resolved.lineCap);
        if (dash.length > 0) {
          lineEl.setAttribute('stroke-dasharray', dash.join(' '));
        }
        syncDomOverprintAttr(lineEl, lineOverprint);
        svg.appendChild(lineEl);
      }
    }

    // 4. 화살표 프리미티브
    if (lineVisible) {
      for (const prim of [startPrim, endPrim]) {
        if (!prim) continue;
        if (prim.kind === 'polygon') {
          const poly = document.createElementNS(SVG_NS, 'polygon');
          poly.setAttribute('points', prim.points.map((p) => `${p.x},${p.y}`).join(' '));
          poly.setAttribute('fill', cssColor);
          poly.setAttribute('stroke', 'none');
          syncDomOverprintAttr(poly, lineOverprint);
          svg.appendChild(poly);
        } else if (prim.kind === 'polyline') {
          const pl = document.createElementNS(SVG_NS, 'polyline');
          pl.setAttribute('points', prim.points.map((p) => `${p.x},${p.y}`).join(' '));
          pl.setAttribute('fill', 'none');
          pl.setAttribute('stroke', cssColor);
          pl.setAttribute('stroke-width', String(prim.strokeWidthMm));
          pl.setAttribute('stroke-linecap', prim.lineCap);
          pl.setAttribute('stroke-linejoin', 'round');
          syncDomOverprintAttr(pl, lineOverprint);
          svg.appendChild(pl);
        } else if (prim.kind === 'circle') {
          const c = document.createElementNS(SVG_NS, 'circle');
          c.setAttribute('cx', String(prim.cx));
          c.setAttribute('cy', String(prim.cy));
          c.setAttribute('r', String(prim.r));
          c.setAttribute('fill', prim.filled ? cssColor : 'none');
          c.setAttribute('stroke', prim.filled ? 'none' : cssColor);
          c.setAttribute('stroke-width', prim.filled ? '0' : String(prim.strokeWidthMm));
          syncDomOverprintAttr(c, lineOverprint);
          svg.appendChild(c);
        }
      }
    }

    // 5. 선택 시 중심 가이드선
    if (this.hasAttribute('selected')) {
      const guide = document.createElementNS(SVG_NS, 'line');
      guide.setAttribute('data-line-selection-guide', '');
      guide.setAttribute('x1', '0');
      guide.setAttribute('y1', String(cy));
      guide.setAttribute('x2', String(wMm));
      guide.setAttribute('y2', String(cy));
      guide.setAttribute('stroke', '#1a73e8');
      guide.setAttribute('stroke-width', String(1 / ppm));
      guide.setAttribute('opacity', '0.6');
      svg.appendChild(guide);
    }

    this._shadowRoot.insertBefore(svg, this._shadowRoot.firstChild);
    this._lineOverlayEl = svg;
  }

  /**
   * 테두리 DOM 생성·갱신: `borderColor`가 설정된 경우 상/하/좌/우 테두리 요소를
   * 생성하거나 기존 요소를 갱신한다. `borderColor`가 없으면 모든 테두리 요소를 제거한다.
   *
   * 모서리 둥글기가 하나라도 > 0이면 4개 직선 테두리 div 대신 단일 둥근 오버레이
   * (`border="rounded"`)로 렌더링한다 — CSS `border-radius` + 면별 두께가 브라우저
   * 네이티브 벡터 곡선으로 균일/비균일 두께·`solid`/`dashed`/`dotted`를 모두
   * 정확히 표현한다. 직각(모두 0)이면 기존 4-div 경로를 그대로 쓴다 (byte-identity).
   * 내부 전용. `layout()`에서만 호출된다.
   */
  private _renderBorder() {
    if (!this.isConnected || !this.parentModel) return;

    const ppm = this._getPpm();

    // 타원 경계 — 단일 SVG 오버레이(배경·테두리·placeholder)로 렌더링한다.
    if (this._shape === 'ellipse') {
      this.removeAttribute('data-line-shape');
      if (this._lineOverlayEl) {
        this._lineOverlayEl.remove();
        this._lineOverlayEl = null;
      }
      this._renderEllipseOverlay();
      this._renderGuideOverlay();
      return;
    }

    // 직선 경계 — 단일 SVG 오버레이(선 본체·화살표·히트 영역)로 렌더링한다.
    if (this._shape === 'line') {
      this.setAttribute('data-line-shape', '');
      if (this._ellipseOverlayEl) {
        this._ellipseOverlayEl.remove();
        this._ellipseOverlayEl = null;
      }
      if (this._roundedBorderEl) {
        this._roundedBorderEl.remove();
        this._roundedBorderEl = null;
      }
      this._renderLineOverlay();
      this._guideSvgEl?.replaceChildren();
      return;
    }

    this.removeAttribute('data-line-shape');
    if (this._lineOverlayEl) {
      this._lineOverlayEl.remove();
      this._lineOverlayEl = null;
    }

    // 사각형 복귀 시 타원 오버레이 잔여물을 제거한다.
    if (this._ellipseOverlayEl) {
      this._ellipseOverlayEl.remove();
      this._ellipseOverlayEl = null;
    }

    const effectiveRadii = this._effectiveCornerRadii();
    if (hasNonZeroCornerRadius(effectiveRadii)) {
      this._renderRoundedBorder(effectiveRadii, ppm);
      this._renderGuideOverlay();
      return;
    }

    // 직각 복귀 시 둥근 오버레이 잔여물을 제거한다.
    if (this._roundedBorderEl) {
      this._roundedBorderEl.remove();
      this._roundedBorderEl = null;
    }

    if (this._isBorderStyleVisible() && this._hasVisibleBorderColor() && this.borderColor) {
      this.setAttribute('border', '');
      const borderPaintState = this._resolveBorderPaintState(ppm);
      const borderStyle: Partial<CSSStyleDeclaration> = {
        overflow: 'hidden',
        position: 'absolute',
        zIndex: String(Z_INDEX_FRAME_BORDER),
      };
      const borderInsideStyle: Partial<CSSStyleDeclaration> = {
        borderColor: borderPaintState.borderCss,
        borderStyle: this.borderStyle || DEFAULT_BORDER_STYLE,
        borderWidth: '0',
      };

      const directions: Array<{ dir: string; width: number; outerStyle: Partial<CSSStyleDeclaration>; innerStyle: Partial<CSSStyleDeclaration> }> = [];

      const topPx = computePositivePxFromMm(this.borderTopWidth, ppm);
      if (topPx !== undefined) {
        directions.push({
          dir: 'top',
          width: this.borderTopWidth,
          outerStyle: { ...borderStyle, height: `${topPx}px`, top: '0', width: '100%' },
          innerStyle: { ...borderInsideStyle, borderTopWidth: '100px', height: '0', width: '100%' },
        });
      }
      const bottomPx = computePositivePxFromMm(this.borderBottomWidth, ppm);
      if (bottomPx !== undefined) {
        directions.push({
          dir: 'bottom',
          width: this.borderBottomWidth,
          outerStyle: { ...borderStyle, height: `${bottomPx}px`, bottom: '0', width: '100%' },
          innerStyle: { ...borderInsideStyle, borderBottomWidth: '100px', height: '0', width: '100%' },
        });
      }
      const leftPx = computePositivePxFromMm(this.borderLeftWidth, ppm);
      if (leftPx !== undefined) {
        directions.push({
          dir: 'left',
          width: this.borderLeftWidth,
          outerStyle: { ...borderStyle, width: `${leftPx}px`, height: '100%', left: '0' },
          innerStyle: { ...borderInsideStyle, borderLeftWidth: '100px', height: '100%', width: '0' },
        });
      }
      const rightPx = computePositivePxFromMm(this.borderRightWidth, ppm);
      if (rightPx !== undefined) {
        directions.push({
          dir: 'right',
          width: this.borderRightWidth,
          outerStyle: { ...borderStyle, width: `${rightPx}px`, height: '100%', right: '0' },
          innerStyle: { ...borderInsideStyle, borderRightWidth: '100px', height: '100%', width: '0' },
        });
      }

      const activeDirs = new Set(directions.map(d => d.dir));

      if (activeDirs.size === 0) {
        this.removeAttribute('border');
        this._clearBorderDivs();
        this._renderGuideOverlay();
        return;
      }

      const resolvedDirBorderCss = borderPaintState.borderCss;
      for (const { dir, width, outerStyle, innerStyle } of directions) {
        const dirPaint = resolveDomSurfacePaint(this, {
          kind: 'shape-stroke',
          colorName: this.borderColor,
          tint: this._borderTint,
          overprint: this._borderOverprint,
          opacity: this._opacity,
          strokeWidthMm: width,
          ppm,
          geometryVisible: isPositiveFiniteNumber(width),
          preResolvedCssColor: resolvedDirBorderCss,
        });
        const dirOverprint = dirPaint.overprintActive;
        if (this._borderEls[dir] && this._borderEls[dir]!.isConnected) {
          const border = this._borderEls[dir]!;
          Object.assign<CSSStyleDeclaration, Partial<CSSStyleDeclaration>>(border.style, outerStyle);
          syncDomOverprintAttr(border, dirOverprint);
          const borderInside = border.firstElementChild as HTMLDivElement | null;
          if (borderInside) {
            Object.assign<CSSStyleDeclaration, Partial<CSSStyleDeclaration>>(borderInside.style, innerStyle);
          }
        } else {
          const border = document.createElement('div');
          border.setAttribute('border', dir);
          syncDomOverprintAttr(border, dirOverprint);
          Object.assign<CSSStyleDeclaration, Partial<CSSStyleDeclaration>>(border.style, outerStyle);
          const borderInside = document.createElement('div');
          Object.assign<CSSStyleDeclaration, Partial<CSSStyleDeclaration>>(borderInside.style, innerStyle);
          border.appendChild(borderInside);
          this._shadowRoot.appendChild(border);
          this._borderEls[dir] = border;
        }
      }

      this._clearBorderDivs(activeDirs);
    } else {
      this.removeAttribute('border');
      this._clearBorderDivs();
    }
    this._renderGuideOverlay();
  }

  private _renderGuideOverlay(): void {
    if (!this.isConnected || this._shape === 'line') {
      this._guideSvgEl?.replaceChildren();
      return;
    }

    const ppm = this._getPpm();
    const widthPx = this.absWidth * ppm;
    const heightPx = this.absHeight * ppm;
    if (!isPositiveFiniteNumber(widthPx) || !isPositiveFiniteNumber(heightPx)) {
      this._guideSvgEl?.replaceChildren();
      return;
    }

    const isReparentTarget = this.hasAttribute('reparent-target');
    const isSelected = this.hasAttribute('selected');
    const isHovered = this.hasAttribute('hovered');
    const isContentTypeNull = this.hasAttribute('content-type-null');
    const showPlaceholder = this.hasAttribute('show-placeholder-borders');
    const isMasterProjected = this.getAttribute('data-master-projected') === 'true';
    const hasBorder = this.hasAttribute('border');
    const isTdStatic = this.hasAttribute('td-static');

    let stroke: string | null = null;
    let strokeWidth = 1;
    let dasharray: string | undefined;

    if (isReparentTarget) {
      stroke = '#ff9800';
      strokeWidth = 2;
    } else if (isSelected) {
      stroke = 'red';
      strokeWidth = isContentTypeNull ? 3 : 1;
    } else if (isHovered) {
      stroke = '#4a90d9';
      strokeWidth = 1;
    } else if (this._shape !== 'ellipse' && showPlaceholder && isMasterProjected) {
      stroke = '#6366f1';
      strokeWidth = 1;
      dasharray = '4 3';
    } else if (this._shape !== 'ellipse' && showPlaceholder && !hasBorder && !isTdStatic) {
      stroke = '#aaaaaa';
      strokeWidth = 1;
      dasharray = '4 3';
    }

    if (!stroke) {
      this._guideSvgEl?.replaceChildren();
      return;
    }

    const svg = ensureOverlaySvg(this._shadowRoot, 'data-frame-guide', Z_INDEX_FRAME_BORDER);
    this._guideSvgEl = svg;
    configureOverlaySvgBox(svg, widthPx, heightPx, true);

    const inset = strokeWidth / 2;
    const radiiMm = this._shape === 'ellipse' ? { tl: 0, tr: 0, br: 0, bl: 0 } : this._effectiveCornerRadii();
    const radiiPx: ResolvedCornerRadii = {
      tl: Math.max(0, radiiMm.tl * ppm - inset),
      tr: Math.max(0, radiiMm.tr * ppm - inset),
      br: Math.max(0, radiiMm.br * ppm - inset),
      bl: Math.max(0, radiiMm.bl * ppm - inset),
    };

    svg.replaceChildren(createSvgRect({
      x: inset,
      y: inset,
      width: Math.max(0, widthPx - strokeWidth),
      height: Math.max(0, heightPx - strokeWidth),
      stroke,
      strokeWidth,
      ...(dasharray !== undefined && { dasharray }),
      nonScalingStroke: true,
      radiiPx,
    }));
  }

  /**
   * 둥근 모서리 테두리 오버레이를 생성·갱신한다.
   *
   * 4개 직선 테두리 div를 모두 제거하고(이중 렌더 방지), `borderColor`가 있으면
   * `inset: 0` + `border-radius` + 면별 `border-*-width`의 단일 오버레이로
   * 테두리를 그린다. `borderColor`가 없으면 오버레이와 `border` 속성을
   * 제거한다(배경 클리핑은 `:host`의 border-radius가 담당).
   *
   * @param effectiveRadii - 클램핑된 유효 외곽 반경 (mm)
   * @param ppm - pixels-per-mm (두께 px 환산)
   * @returns 없음
   * @throws 없음
   */
  private _renderRoundedBorder(
    effectiveRadii: ResolvedCornerRadii,
    ppm: number,
  ): void {
    // 둥근 경로에서는 직선 4분할 테두리 div를 제거한다.
    this._clearBorderDivs();

    // 직선 경로와 동일하게 면 두께가 전부 0이면 테두리 없음 취급한다 —
    // `border` 속성 유무가 placeholder 외곽선 CSS(:not([border]))의 입력이다.
    const hasAnyBorderWidth =
      isPositiveFiniteNumber(this.borderTopWidth) ||
      isPositiveFiniteNumber(this.borderRightWidth) ||
      isPositiveFiniteNumber(this.borderBottomWidth) ||
      isPositiveFiniteNumber(this.borderLeftWidth);
    if (!this._hasVisibleBorderColor() || !this.borderColor || !hasAnyBorderWidth) {
      this.removeAttribute('border');
      if (this._roundedBorderEl) {
        this._roundedBorderEl.remove();
        this._roundedBorderEl = null;
      }
      return;
    }

    const borderPaintState = this._resolveBorderPaintState(ppm);
    this.setAttribute('border', '');
    const pxWidth = (w: number): string => {
      const px = computePositivePxFromMm(w, ppm);
      return px !== undefined ? `${px}px` : '0px';
    };
    const overlayStyle: Partial<CSSStyleDeclaration> = {
      position: 'absolute',
      inset: '0',
      pointerEvents: 'none',
      boxSizing: 'border-box',
      zIndex: String(Z_INDEX_FRAME_BORDER),
      borderRadius: toCssBorderRadiusMm(effectiveRadii),
      borderStyle: this.borderStyle || DEFAULT_BORDER_STYLE,
      borderColor: borderPaintState.borderCss,
      borderTopWidth: pxWidth(this.borderTopWidth),
      borderRightWidth: pxWidth(this.borderRightWidth),
      borderBottomWidth: pxWidth(this.borderBottomWidth),
      borderLeftWidth: pxWidth(this.borderLeftWidth),
    };
    const roundedPaint = resolveDomSurfacePaint(this, {
      kind: 'shape-stroke',
      colorName: this.borderColor,
      tint: this._borderTint,
      overprint: this._borderOverprint,
      opacity: this._opacity,
      strokeWidthMm: borderPaintState.strokeWidthMm,
      ppm: borderPaintState.ppm,
      geometryVisible: borderPaintState.geometryVisible,
      preResolvedCssColor: borderPaintState.borderCss,
    });
    const roundedBorderOverprint = roundedPaint.overprintActive;

    if (this._roundedBorderEl && this._roundedBorderEl.isConnected) {
      Object.assign<CSSStyleDeclaration, Partial<CSSStyleDeclaration>>(
        this._roundedBorderEl.style,
        overlayStyle,
      );
      syncDomOverprintAttr(this._roundedBorderEl, roundedBorderOverprint);
      return;
    }
    this._roundedBorderEl?.remove();
    const overlay = document.createElement('div');
    overlay.setAttribute('border', 'rounded');
    syncDomOverprintAttr(overlay, roundedBorderOverprint);
    Object.assign<CSSStyleDeclaration, Partial<CSSStyleDeclaration>>(
      overlay.style,
      overlayStyle,
    );
    this._shadowRoot.appendChild(overlay);
    this._roundedBorderEl = overlay;
  }

  /**
   * 걸침 해석 후 DOM 기하를 재적용한다 (§9.3).
   *
   * 엔진 GC가 해석 폭/연속 균등 단(rev 7 — composite 폐지, 스팬 그리드는
   * 일반 프레임과 동일 구성)으로 갱신되어 있으므로 DOM `_model`을 같은
   * 값으로 in-place 동기화하고, 호스트 박스 스타일·상속 폭·자식 레이아웃을
   * 다시 적용한다. 커밋(doc.layout 후)에서 호출하며, 제스처 중에는 단일 스팬
   * 콘텐츠 프리뷰(B-36 리사이즈·B-40 move — `applyCrossPageSpan` 직후)에 한해
   * 호출한다. 문서 전체 재해석 경로에서의 호출은 여전히 금지(C-3).
   */
  refreshCrossPageLayout(): void {
    if (!this.isConnected || !this._engine) return;
    if (this._dragRafId !== null) {
      cancelAnimationFrame(this._dragRafId);
      this._dragRafId = null;
    }
    if (this._engine.gridCalculator && this._model !== this._engine.gridCalculator) {
      this._model = this._engine.gridCalculator;
    }
    const gridOptions = this._engine.activeSpanGridOptions;
    if (gridOptions && this._model) {
      // 엔진의 연속 공간 공식과 동일 값을 `_model`에 적용한다 — 그리드 구성의
      // 단일 소스는 FrameEngine이다(엔진 GC와 DOM `_model` 인스턴스가 갈라진
      // 재구축 흐름에서 양쪽이 같은 값을 갖는다). 스팬·착지 크기(transient) 오버라이드
      // 모두 이 경로를 탄다(activeSpanGridOptions가 둘을 단일 소스로 반환).
      this._model.data = gridOptions;
    } else if (this._model) {
      this._syncGridCalculatorData();
    }
    this._applyStyle();
    this._renderBorder();
    this._propagateInheritStyle();
    for (const child of this.items) {
      (child as unknown as { layout?: () => void }).layout?.();
      if (child.localName === 'x-layout-text-frame') {
        (child as unknown as { scheduleRender?: () => void }).scheduleRender?.();
      }
    }
  }

  // 자식에 전파할 부모 콘텐츠 폭. 걸침 프레임은 해석된 스팬 콘텐츠 폭을 쓴다(B-17) —
  // 선언 GC 폭을 전파하면 재레이아웃마다 이미지 자식 상자가 소유 면 폭으로 수축한다.
  private _inheritParentWidth(): number {
    const engine = this.engine;
    if (engine?.crossPageSpan && engine.contentAbsRect) return engine.contentAbsRect.absWidth;
    return this._model!.editableWidth;
  }

  /**
   * 자식 요소에 InheritStyle 전파.
   * 프레임/표/단락/이미지 자식마다 다른 `parentHeight`를 적용한다.
   * 내부 전용. `layout()`과 `refreshCrossPageLayout()`에서 호출된다.
   */
  private _propagateInheritStyle() {
    if (!this.isConnected || !this.parentModel || !this._model) return;

    this.items.forEach(childEl => {
      const childInheritStyle: InheritStyle = {
        ...(this.inheritStyle || {}),
        paddingTop: this.paddingTop || 0,
        paddingRight: this.paddingRight || 0,
        paddingBottom: this.paddingBottom || 0,
        paddingLeft: this.paddingLeft || 0,
        parentWidth: this._inheritParentWidth(),
        parentHeight: this._model!.editableHeight,
      };
      if (childEl.type === 'frame' || childEl.type === 'table') {
        childEl.inheritStyle = childInheritStyle;
      } else if (childEl.type === 'text-frame') {
        childEl.inheritStyle = {
          ...childInheritStyle,
          parentHeight: this.model!.editableTextHeight,
        };
      } else if (childEl.type === 'image') {
        childEl.inheritStyle = {
          ...childInheritStyle,
          parentHeight: this.model!.contentHeight,
        };
      }
    });
  }

  /**
   * 레이아웃 오케스트레이터. `_layoutStructure()`, `_applyStyle()`,
   * `_renderBorder()`, `_propagateInheritStyle()`를 순서대로 호출한다.
   */
  layout() {
    if (!this.isConnected || !this.parentModel) return;

    this._layoutStructure();
    this._applyStyle();
    this._renderBorder();
    this._propagateInheritStyle();
    this._updateLabelText();
    this._updateEmptyAttr();

    for (const child of this.children) {
      if (child instanceof LayoutTableElement) child.layout();
    }
  }

  /**
   * 자식 요소를 z-index 역순으로 렌더링한다.
   * 이미지 로딩 등 비동기 처리를 위해 각 자식의 `render()`를 await한다.
   */
  async render() {
    if (!this.isConnected) return;
    const sortedItems = [...this.items].sort((a, b) => a.zIndex - b.zIndex).reverse();
    for (let i = 0; i < sortedItems.length; i++) {
      await sortedItems[i].render();
    }
  }

  appendChild<T extends Node>(node: T) {
    if (this.model) {
      const childInheritStyle: InheritStyle = {
        ...(this.inheritStyle || {}),
        paddingTop: this.paddingTop || 0,
        paddingRight: this.paddingRight || 0,
        paddingBottom: this.paddingBottom || 0,
        paddingLeft: this.paddingLeft || 0,
        parentWidth: this._inheritParentWidth(),
        parentHeight: this.model.editableHeight,
      };
      if (node.nodeName === 'X-LAYOUT-FRAME') {
        const layoutEl = node as unknown as LayoutFrameElement;
        layoutEl.inheritStyle = childInheritStyle;
      } else if (node.nodeName === 'X-LAYOUT-TEXT-FRAME') {
        const layoutEl = node as unknown as LayoutTextFrameElement;
        layoutEl.inheritStyle = {
          ...childInheritStyle,
          parentHeight: this.model.editableTextHeight,
        }
      } else if (node.nodeName === 'X-LAYOUT-IMAGE') {
        const layoutEl = node as unknown as LayoutImageElement;
        layoutEl.inheritStyle = {
          ...childInheritStyle,
          parentHeight: this.model.contentHeight,
        };
      }
    }
    return super.appendChild(node);
  }

  /**
   * DOM에서 제거될 때 부모의 removeChildData를 호출하여 엔진 데이터를 동기화한다.
   *
   * 편집 컨트롤러가 `frame.remove()`를 직접 호출할 때, 데이터 기반 삭제 경로로 전환된다.
   * `data` setter의 reconcile 과정에서 `_rebuildingChildren`이 true일 때는
   * super.remove()를 직접 호출하여 무한 재귀를 방지한다.
   */
  remove(): void {
    const parent = this.parentElement;
    if (parent && 'removeChildData' in parent && this.id) {
      const rebuilding = (parent as unknown as { _rebuildingChildren?: boolean })._rebuildingChildren;
      if (!rebuilding) {
        (parent as unknown as { removeChildData: (id: string) => void }).removeChildData(this.id);
        return;
      }
    }
    super.remove();
  }

  set data(data: FrameData) {
    if (!data.id) data = { ...data, id: genUUID() };
    const nextVisible = data.visible !== false;
    const visibilityChanged = this._visible !== nextVisible;
    const wasRebuilding = this._rebuildingChildren;
    this._rebuildingChildren = true;
    this._pendingData = data;
    try {
      if (data.id !== undefined) this.id = data.id;
      if (data.position !== undefined) this._position = data.position;
      if (data.zIndex !== undefined && this._role !== 'ad' && this._role !== 'header') this._zIndex = data.zIndex;
      this._backgroundColor = data.backgroundColor;
      this._backgroundTint = normalizeTint(data.backgroundTint);
      this._backgroundOverprint = typeof data.backgroundOverprint === 'boolean' ? data.backgroundOverprint : undefined;
      this._backgroundOpacity = data.backgroundOpacity;
      this._opacity = FrameEngine.normalizeOpacity(data.opacity);
      this._borderTopWidth = data.borderTopWidth ?? 0;
      this._borderBottomWidth = data.borderBottomWidth ?? 0;
      this._borderLeftWidth = data.borderLeftWidth ?? 0;
      this._borderRightWidth = data.borderRightWidth ?? 0;
      this._borderStyle = data.borderStyle ?? DEFAULT_BORDER_STYLE;
      this._borderColor = data.borderColor;
      this._borderTint = normalizeTint(data.borderTint);
      this._borderOverprint = typeof data.borderOverprint === 'boolean' ? data.borderOverprint : undefined;
      // 모서리 둥글기는 full-replacement — 키 부재/0/전 모서리 0 모두 직각으로
      // 정규화한다 (rotation과 동일 계약: data setter는 전체 교체다).
      this._borderRadius = normalizeBorderRadius(data.borderRadius);
      // shape도 full-replacement — 키 부재/'rect' 모두 사각형으로 정규화한다.
      this._shape = normalizeFrameShape(data.shape);
      this._lineStyle = this._shape === 'line' ? normalizeLineStyle(data.lineStyle) : undefined;
      this._ensureResizeHandles();
      if (data.paddingTop !== undefined) this._paddingTop = data.paddingTop;
      if (data.paddingBottom !== undefined) this._paddingBottom = data.paddingBottom;
      if (data.paddingLeft !== undefined) this._paddingLeft = data.paddingLeft;
      if (data.paddingRight !== undefined) this._paddingRight = data.paddingRight;
      // public setter는 engine 동기화·layout·framePropertyChange를 발행한다 —
      // data setter 중간에 호출하면 _left/_top/_width/_height 반영 전에 layout이
      // 돌아 부분 갱신 상태가 렌더된다. _lock 계약과 동일하게 필드/속성만 직접 쓴다.
      if (data.role !== undefined) {
        const nextRole = data.role === 'none' ? undefined : data.role;
        this._role = nextRole;
        if (nextRole) this.setAttribute('role', nextRole);
        else this.removeAttribute('role');
      }
      if (data.contentUid !== undefined) {
        this._contentUid = data.contentUid ?? undefined;
        if (this._contentUid) this.setAttribute('content-uid', this._contentUid);
        else this.removeAttribute('content-uid');
      }
      if (data.groupMember !== undefined) {
        const joined = data.groupMember.split(',').filter(s => s.length > 0).join(',');
        this._groupMember = joined.length > 0 ? joined : undefined;
        if (this._groupMember) this.setAttribute('group-member', this._groupMember);
        else this.removeAttribute('group-member');
      }
      this._lockupId = data.lockupId || undefined;
      if (data.priority !== undefined) {
        this._priority = data.priority;
        this.setAttribute('priority', String(data.priority));
      }
      // `lock`은 명시적으로 `true`일 때만 잠금. `undefined`/`false`는 모두 잠금 해제.
      // role 전환(viewer→layout 등) 시 setFrameLockDeep(false)가 `delete next.lock`으로
      // `data.lock`을 `undefined`로 만들기 때문에, 조건부 할당을 사용하면 이전 잠금
      // 상태가 남아 선택/편집 이벤트가 비활성화되는 버그가 발생한다.
      // setter를 거치지 않고 직접 반영한다 — 대량 주입 중 이벤트/부수효과 금지.
      const nextLock = data.lock === true;
      this._lock = nextLock;
      if (nextLock) this.setAttribute('lock', '');
      else this.removeAttribute('lock');
      // 표시/숨김은 full-replacement 정규화 — 키 부재(레거시 문서)·`true` 모두 표시.
      this._visible = nextVisible;
      // omit-when-zero 규약 (ENGINE.md § 13.6): 0 주입은 필드 소거.
      // `data.rotation === undefined`도 기존 회전을 해제한다 (data setter는 전체 교체).
      this._rotation = data.rotation === 0 || data.rotation === undefined ? undefined : data.rotation;
      this._crossPage = data.crossPage;

      this._masterProjected = data._masterProjected === true;
      this._masterOriginId = data.masterOriginId;
      this._masterLayer = data.masterLayer;
      this._allowMasterOverride = data.allowMasterOverride === false ? false : undefined;
      this._primaryFlow = data.primaryFlow === 'text' || data.primaryFlow === 'image' ? data.primaryFlow : undefined;
      this._autoHeight = data.autoHeight === true ? true : undefined;
      this._syncMasterDomAttributes();

      this._left = data.left;
      this._top = data.top;
      this._width = data.width;
      this._height = data.height;

      // 엔진 데이터 반영은 연결 여부와 무관하게 수행한다 — `_layoutStructure()`는
      // 분리(park) 프레임에서 조기 반환하므로, 여기서 동기화하지 않으면 같은 ID의
      // 기하/내용 변경이 parked 페이지의 extractData에 반영되지 않는다.
      this._syncEngineFrameData();

      // 자식 reconcile 전에 부모 모델(columnCoords)을 새 데이터로 갱신해야
      // appendChild 중 자식 connectedCallback → layout → relLeft getter가
      // stale columnCoords[this.left]를 읽어 `undefined.x1` 크래시가 발생하지 않는다.
      this._layoutStructure();

      const existingChildren = this.items;
      const existingById = new Map<string, LayoutFrameElement | LayoutTextFrameElement | LayoutImageElement | HTMLElement>();
      for (const child of existingChildren) {
        if (child.id) existingById.set(child.id, child);
      }

      const children = data.children;
      const childArray = children
        ? (Array.isArray(children) ? children : [children])
        : [];
      const usedIds = new Set<string>();

      // ── (1) 재질화 + 데이터 갱신 ──────────────────────────────────────
      // id+타입이 일치하면 요소를 재사용해 데이터만 갱신하고, 그 외(신규·타입
      // 변경)는 _appendChildData로 재생성한다. 각 자식의 DOM 노드를 nodeById에
      // 기록해 아래 (2) 재배치에서 사용한다.
      const nodeById = new Map<string, HTMLElement>();
      for (const child of childArray) {
        const childId = child.id;
        let node: HTMLElement | null = null;

        if (childId && existingById.has(childId)) {
          const existingEl = existingById.get(childId)!;
          usedIds.add(childId);
          const targetType = child.type === 'text' ? 'text-frame' : child.type;
          if (existingEl.localName === 'x-layout-' + targetType) {
            // 자식 data setter 호출 전 _rebuildingChildren을 전파하여
            // table/tr/td 계층의 layout+render 중복을 차단한다.
            (existingEl as unknown as { _rebuildingChildren?: boolean })._rebuildingChildren = true;
            try {
              (existingEl as unknown as { data: typeof child }).data = child.type === 'text'
                ? { ...child, type: 'text-frame' as const, column: 1, gap: 0 }
                : child;
            } finally {
              (existingEl as unknown as { _rebuildingChildren?: boolean })._rebuildingChildren = false;
            }
            node = existingEl;
          }
        }
        if (node === null) {
          this._appendChildData(child);
          node = this.lastElementChild as HTMLElement;
          if (childId) usedIds.add(childId);
        }
        if (childId) nodeById.set(childId, node);
      }

      // ── (2) 순서 재배치 — 앵커 기반 insertBefore ──────────────────────
      // appendChild(끝 이동) + 고정 스냅숏(`existingChildren[i]`) skip은 순서를
      // 오탐해 깨뜨렸다. "직전 배치 노드 바로 뒤" insertBefore는 임의 순열에서
      // 올바른 순서를 만들고, 순서대로면 이동 0회를 보존한다 (문서 reconcile과
      // 동일 계약).
      let anchor: HTMLElement | null = null;
      for (const child of childArray) {
        const node = child.id !== undefined ? nodeById.get(child.id) : undefined;
        if (node === undefined) continue;
        if (anchor === null) {
          if (this.firstElementChild !== node) this.insertBefore(node, this.firstElementChild);
        } else if (anchor.nextElementSibling !== node) {
          this.insertBefore(node, anchor.nextElementSibling);
        }
        anchor = node;
      }

      for (const child of existingChildren) {
        if (child.id && !usedIds.has(child.id)) {
          Element.prototype.remove.call(child);
        }
      }

      this._syncHostOverprintAttribute();
      if (!wasRebuilding) {
        this.layout();
        if (visibilityChanged) {
          const pageElement = this._findPageElement();
          const changedTextFrames = this._refreshAllTextFrameOverlays(pageElement);
          this._rerenderTextFrames(changedTextFrames);
          this._refreshThreadConnectors();
          this._requestThreadRelayoutForVisibility(pageElement);
        }
        this.render();
        this.requestRerenderAffectedTextFrames();
      }
    } finally {
      this._rebuildingChildren = wasRebuilding;
      this._pendingData = null;
    }
  }

  /**
   * 자식 데이터를 받아 적절한 커스텀 엘리먼트를 생성하여 추가하고, 생성된 요소를 반환한다.
   *
   * `_appendChildData`의 public 래퍼로, 외부(예: `LayoutEditController`의 reparent)에서
   * 새 자식을 추가할 때 사용한다. `data` setter의 전체 초기화 파이프라인
   * (`_layoutStructure` → `_applyStyle` → `_renderBorder` → `_propagateInheritStyle` → `render`)
   * 가 실행되므로, 부모 컨텍스트에 맞춰 모델/상속 스타일이 올바르게 설정된다.
   *
   * @example
   * ```ts
   * const newFrame = parentFrame.appendChildData(childData) as LayoutFrameElement;
   * // newFrame는 parentFrame의 자식으로 완전히 초기화됨
   * ```
   *
   * @param child - 추가할 자식 데이터 (FrameData | TextFrameData | TextData | ImageData)
   * @returns 생성된 커스텀 엘리먼트. 타입별로 LayoutFrameElement | LayoutTextFrameElement | LayoutImageElement
   *
   * 자식 추가 후 형제 프레임/단락의 오버랩 회피 재계산을 위해
   * `requestRerenderAffectedTextFrames()`를 호출한다. 새 자식이 높은 zIndex를 가지면
   * 기존 단락들이 새 자식과 겹치는 영역을 회피하도록 재렌더링된다.
   */
  appendChildData(child: FrameData | TextFrameData | TextData | ImageData | TableData): LayoutFrameElement | LayoutTextFrameElement | LayoutImageElement | HTMLElement {
    this._appendChildData(child);
    this.layout();
    this.requestRerenderAffectedTextFrames();
    return this.items[this.items.length - 1] as LayoutFrameElement | LayoutTextFrameElement | LayoutImageElement | HTMLElement;
  }

  /**
   * 데이터 기반 자식 삭제.
   *
   * id로 자식 DOM 요소를 찾아 제거한 뒤 엔진을 재구축한다.
   * DOM 직접 `remove()` 대신 이 메서드를 사용해야 엔진 우선 원칙을 준수한다.
   *
   * @param id - 삭제할 자식 요소의 id
   */
  removeChildData(id: string): void {
    const child = this.items.find(e => e.id === id);
    if (!child) return;
    Element.prototype.remove.call(child);
    this.layout();
    this.render();
    this.requestRerenderAffectedTextFrames();
  }

  private _appendChildData(child: FrameData | TextFrameData | TextData | ImageData | TableData): void {
    if (child.type === 'frame') {
      const frameEl = document.createElement('x-layout-frame');
      (frameEl as LayoutFrameElement).data = child;
      this.appendChild(frameEl);
    } else if (child.type === 'text-frame') {
      const textFrameEl = document.createElement('x-layout-text-frame');
      (textFrameEl as LayoutTextFrameElement).data = child;
      this.appendChild(textFrameEl);
    } else if (child.type === 'text') {
      const textFrameEl = document.createElement('x-layout-text-frame');
      (textFrameEl as LayoutTextFrameElement).data = {
        ...child,
        type: 'text-frame',
        column: 1,
        gap: 0,
      };
      this.appendChild(textFrameEl);
    } else if (child.type === 'table') {
      const tableEl = document.createElement('x-layout-table');
      (tableEl as LayoutTableElement).data = child;
      this.appendChild(tableEl);
    } else if (child.type === 'image') {
      const imageEl = document.createElement('x-layout-image');
      (imageEl as LayoutImageElement).data = child;
      this.appendChild(imageEl);
    }
  }

  set left(value: number) {
    if (this._left === value) return;
    this._left = value;
    this._syncEngineFrameData();
    this.layout();
    this._scheduleRerenderAfterGeometryChange();
  }

  set top(value: number) {
    if (this._top === value) return;
    this._top = value;
    this._syncEngineFrameData();
    this.layout();
    this._scheduleRerenderAfterGeometryChange();
  }

  set width(value: number) {
    if (this._width === value) return;
    this._width = value;
    this._syncEngineFrameData();
    this.layout();
    this._scheduleRerenderAfterGeometryChange();
    this._requestThreadRelayoutOnCapacityChange();
  }

  set height(value: number) {
    if (this._height === value && this._autoHeight !== true) return;
    this._height = value;
    if (this._autoHeight === true) {
      this._autoHeight = undefined;
    }
    this._syncEngineFrameData();
    this._engine?.syncAutoHeightFromTable();
    this.layout();
    this._scheduleRerenderAfterGeometryChange();
    this._requestThreadRelayoutOnCapacityChange();
  }

  get autoHeight(): boolean {
    return this._autoHeight === true;
  }

  set autoHeight(value: boolean) {
    const next = value ? true : undefined;
    if (this._autoHeight === next) return;
    this._autoHeight = next;
    this._syncEngineFrameData();
    this._engine?.syncAutoHeightFromTable();
    this.layout();
    this._scheduleRerenderAfterGeometryChange();
    this.requestRerenderAffectedTextFrames();
  }

  set position(value: FramePosition) {
    if (this._position === value) return;
    this._position = value;
    this._syncEngineFrameData();
    this._updateTdStaticAttr();
    this.layout();
  }

  set zIndex(value: number) {
    if (this._role === 'ad' || this._role === 'header') return;
    const oldValue = this._zIndex;
    if (this._zIndex === value) return;
    this._zIndex = value;
    this._syncEngineFrameData();
    this.layout();
    this.requestRerenderAffectedTextFrames();
    this.editManager?._dispatchFramePropertyChange({
      frame: this,
      property: 'zIndex',
      oldValue,
      newValue: value,
    });
  }

  private _syncHostOverprintAttribute(): void {
    const ppm = this._getPpm();
    if (this._shape === 'line') {
      const lineInput = this._resolveLineOverprintInput(ppm);
      const linePaint = resolveDomSurfacePaint(this, {
        kind: 'shape-stroke',
        colorName: lineInput.resolved.strokeColor,
        tint: lineInput.resolved.strokeTint,
        overprint: lineInput.resolved.strokeOverprint,
        opacity: this._opacity,
        strokeWidthMm: lineInput.strokeWidthMm,
        ppm: lineInput.ppm,
        geometryVisible: lineInput.hasLineGeometry,
        preResolvedCssColor: lineInput.cssColor,
      });
      syncDomOverprintAttr(this, resolveHostOverprintActive([linePaint]));
      return;
    }
    if (this._shape === 'ellipse') {
      const ellipsePaint = this._resolveEllipsePaintState(ppm);
      const bgPaint = resolveDomSurfacePaint(this, {
        kind: 'shape-fill',
        colorName: this._backgroundColor,
        tint: this._backgroundTint,
        overprint: this._backgroundOverprint,
        opacity: this._opacity,
        channelOpacity: this._backgroundOpacity,
        geometryVisible: ellipsePaint.bgGeometryVisible,
        preResolvedCssColor: ellipsePaint.bgCss,
      });
      const borderPaint = resolveDomSurfacePaint(this, {
        kind: 'shape-stroke',
        colorName: this._borderColor,
        tint: this._borderTint,
        overprint: this._borderOverprint,
        opacity: this._opacity,
        strokeWidthMm: ellipsePaint.strokeMm,
        ppm,
        geometryVisible: ellipsePaint.borderGeometryVisible,
        preResolvedCssColor: ellipsePaint.borderCss,
      });
      syncDomOverprintAttr(this, resolveHostOverprintActive([bgPaint, borderPaint]));
      return;
    }
    const resolvedBgCss = resolveShapePaintCssColor(this._backgroundColor, this._backgroundTint) ?? 'transparent';
    const borderPaintState = this._resolveBorderPaintState(ppm);
    const rectWidth = this._engine ? this.absWidth : this._width;
    const rectHeight = this._engine ? this.absHeight : this._height;
    const bgPaint = resolveDomSurfacePaint(this, {
      kind: 'shape-fill',
      colorName: this._backgroundColor,
      tint: this._backgroundTint,
      overprint: this._backgroundOverprint,
      opacity: this._opacity,
      channelOpacity: this._backgroundOpacity,
      geometryVisible: isPositiveFiniteNumber(rectWidth) && isPositiveFiniteNumber(rectHeight),
      preResolvedCssColor: resolvedBgCss,
    });
    const borderPaint = resolveDomSurfacePaint(this, {
      kind: 'shape-stroke',
      colorName: this._borderColor,
      tint: this._borderTint,
      overprint: this._borderOverprint,
      opacity: this._opacity,
      strokeWidthMm: borderPaintState.strokeWidthMm,
      ppm: borderPaintState.ppm,
      geometryVisible: borderPaintState.geometryVisible,
      preResolvedCssColor: borderPaintState.borderCss,
    });
    syncDomOverprintAttr(this, resolveHostOverprintActive([bgPaint, borderPaint]));
  }

  private _resolveEllipseBgGeometryVisible(cx: number, cy: number): boolean {
    return isPositiveFiniteNumber(cx) && isPositiveFiniteNumber(cy);
  }

  private _resolveLineOverprintInput(ppm: number): {
    resolved: ReturnType<typeof resolveLineStyle>;
    cssColor: string;
    startPrim: ReturnType<typeof computeArrowheadGeometry>;
    endPrim: ReturnType<typeof computeArrowheadGeometry>;
    seg: ReturnType<typeof computeTrimmedLineSegmentMm>;
    strokeWidthMm: number;
    ppm: number;
    hasLineGeometry: boolean;
  } {
    const resolved = resolveLineStyle(this._lineStyle);
    const cssColor = resolveShapePaintCssColor(resolved.strokeColor, resolved.strokeTint) ?? 'transparent';
    const wMm = this.absWidth;
    const hMm = this.absHeight;
    const hasBox = isPositiveFiniteNumber(ppm) && isPositiveFiniteNumber(wMm) && isPositiveFiniteNumber(hMm);
    const cy = hMm / 2;
    const startPrim = hasBox
      ? computeArrowheadGeometry(resolved.startArrow, resolved.strokeWidth, resolved.arrowScale, 0, cy, -1)
      : null;
    const endPrim = hasBox
      ? computeArrowheadGeometry(resolved.endArrow, resolved.strokeWidth, resolved.arrowScale, wMm, cy, 1)
      : null;
    const seg = hasBox
      ? computeTrimmedLineSegmentMm(wMm, startPrim?.trimMm ?? 0, endPrim?.trimMm ?? 0)
      : null;
    const hasLineGeometry =
      hasBox &&
      (seg !== null || startPrim !== null || endPrim !== null) &&
      isPositiveFiniteNumber(resolved.strokeWidth) &&
      !isSkippableShapePaintColorName(resolved.strokeColor) &&
      cssColor !== 'transparent';
    return {
      resolved,
      cssColor,
      startPrim,
      endPrim,
      seg,
      strokeWidthMm: resolved.strokeWidth,
      ppm,
      hasLineGeometry,
    };
  }

  private _isBorderStyleVisible(): boolean {
    return (this._borderStyle as string) !== 'none';
  }

  private _resolveRoundedBorderOverprintInput(ppm: number): {
    strokeWidthMm: number | undefined;
    ppm: number;
    geometryVisible: boolean;
  } {
    const topPx = computePositivePxFromMm(this._borderTopWidth, ppm);
    const rightPx = computePositivePxFromMm(this._borderRightWidth, ppm);
    const bottomPx = computePositivePxFromMm(this._borderBottomWidth, ppm);
    const leftPx = computePositivePxFromMm(this._borderLeftWidth, ppm);
    const hasVisibleBorder =
      this._isBorderStyleVisible() &&
      (topPx !== undefined || rightPx !== undefined || bottomPx !== undefined || leftPx !== undefined);
    const maxWidth = maxPositiveFiniteMm([
      this._borderTopWidth,
      this._borderRightWidth,
      this._borderBottomWidth,
      this._borderLeftWidth,
    ]);
    return {
      strokeWidthMm: maxWidth > 0 ? maxWidth : undefined,
      ppm,
      geometryVisible: hasVisibleBorder && this._hasVisibleBorderColor(),
    };
  }

  set backgroundColor(value: string | undefined) {
    if (this._backgroundColor === value) return;
    this._backgroundColor = value;
    this._syncHostOverprintAttribute();
    this.layout();
  }

  set backgroundOpacity(value: number | undefined) {
    if (this._backgroundOpacity === value) return;
    this._backgroundOpacity = value;
    this._syncHostOverprintAttribute();
    this.layout();
  }

  get backgroundTint(): number | undefined { return this._backgroundTint; }
  set backgroundTint(value: number | undefined) {
    const next = normalizeTint(value);
    if (this._backgroundTint === next) return;
    this._backgroundTint = next;
    this._syncHostOverprintAttribute();
    if (this.isConnected) this.layout();
  }

  get backgroundOverprint(): boolean | undefined { return this._backgroundOverprint; }
  set backgroundOverprint(value: boolean | undefined) {
    const next = typeof value === 'boolean' ? value : undefined;
    if (this._backgroundOverprint === next) return;
    this._backgroundOverprint = next;
    this._syncHostOverprintAttribute();
    if (this.isConnected) this.layout();
  }

  get borderTint(): number | undefined { return this._borderTint; }
  set borderTint(value: number | undefined) {
    const next = normalizeTint(value);
    if (this._borderTint === next) return;
    this._borderTint = next;
    this._syncHostOverprintAttribute();
    if (this.isConnected) this.layout();
  }

  get borderOverprint(): boolean | undefined { return this._borderOverprint; }
  set borderOverprint(value: boolean | undefined) {
    const next = typeof value === 'boolean' ? value : undefined;
    if (this._borderOverprint === next) return;
    this._borderOverprint = next;
    this._syncHostOverprintAttribute();
    if (this.isConnected) this.layout();
  }

  get opacity(): number | undefined {
    return this._opacity;
  }

  set opacity(value: number | undefined) {
    const normalized = FrameEngine.normalizeOpacity(value);
    if (this._opacity === normalized) return;
    this._opacity = normalized;
    this._syncHostOverprintAttribute();
    this.layout();
  }

  set borderTopWidth(value: number) {
    if (this._borderTopWidth === value) return;
    this._borderTopWidth = value;
    this._syncHostOverprintAttribute();
    this.layout();
  }

  set borderBottomWidth(value: number) {
    if (this._borderBottomWidth === value) return;
    this._borderBottomWidth = value;
    this._syncHostOverprintAttribute();
    this.layout();
  }

  set borderLeftWidth(value: number) {
    if (this._borderLeftWidth === value) return;
    this._borderLeftWidth = value;
    this._syncHostOverprintAttribute();
    this.layout();
  }

  set borderRightWidth(value: number) {
    if (this._borderRightWidth === value) return;
    this._borderRightWidth = value;
    this._syncHostOverprintAttribute();
    this.layout();
  }

  set borderStyle(value: FrameBorderStyle) {
    if (this._borderStyle === value) return;
    this._borderStyle = value;
    this._syncHostOverprintAttribute();
    this.layout();
  }

  set borderColor(value: string | undefined) {
    if (this._borderColor === value) return;
    this._borderColor = value;
    this._syncHostOverprintAttribute();
    this.layout();
  }

  /**
   * 프레임 모서리 둥글기 (mm). `undefined` = 직각.
   *
   * @returns 정규화된 모서리 둥글기 (omit-when-zero — 직각이면 `undefined`)
   * @throws 없음
   */
  get borderRadius(): FrameBorderRadius | undefined {
    return this._borderRadius;
  }

  /**
   * 프레임 모서리 둥글기를 설정한다.
   *
   * 주입값은 `normalizeBorderRadius`로 정규화한다(직각 → `undefined`, 균일
   * 양수 → 스칼라 축약, 그 외 → 양수 키만 포함 객체) — data round-trip
   * byte-identity 계약을 유지한다. 변경 시:
   * 1. 엔진 데이터 동기화(`_syncEngineFrameData`) + `layout()` —
   *    `:host` border-radius·둥근 테두리 오버레이·자식 엔진
   *    (`contentCornerRadii`)이 모두 갱신된다.
   * 2. 자식 갱신 — 이미지는 `refreshParentCornerClip()`(클리핑 반경),
   *    텍스트 프레임은 `layout()`(코너 인셋 재조판 유도).
   * 3. 이 프레임과 겹치는 하위 텍스트 프레임(오버랩 대상) 재조판 예약
   *    (`scheduleRerenderAffectedTextFrames`) + 스레드 용량 재배치 예약.
   * 4. `framePropertyChange { property: 'borderRadius' }` 1회 발화.
   *
   * @param v - 새 모서리 둥글기 (0/전 모서리 0이면 직각으로 정규화)
   * @throws 없음
   *
   * @example
   * ```ts
   * frame.borderRadius = 5;          // 네 모서리 5mm
   * frame.borderRadius = { tl: 3 };  // 좌상단만 3mm
   * frame.borderRadius = 0;          // 직각 — borderRadius 키 소거
   * ```
   */
  set borderRadius(v: FrameBorderRadius | undefined) {
    const normalized = normalizeBorderRadius(v);
    if (areStructuredValuesEqual(this._borderRadius, normalized)) return;
    const oldValue = this._borderRadius;
    this._borderRadius = normalized;
    this._syncEngineFrameData();
    this.layout();
    // 자식 이미지 클리핑 반경 갱신 + 내부 텍스트 프레임 재조판
    for (const item of this.items) {
      if (item instanceof LayoutImageElement) {
        item.refreshParentCornerClip();
        item.refreshParentShapeClip();
      } else if (item instanceof LayoutTextFrameElement) {
        item.layout();
      }
    }
    // 이 프레임과 겹치는 하위 텍스트 프레임(오버랩 대상)들도 재조판 예약
    this.scheduleRerenderAffectedTextFrames();
    this._requestThreadRelayoutOnCapacityChange();
    this.editManager?._dispatchFramePropertyChange({
      frame: this,
      property: 'borderRadius',
      oldValue,
      newValue: normalized,
    });
  }

  /** 프레임 외곽 경계 형태 (mm). `undefined` = 사각형. */
  get shape(): FrameShape | undefined {
    return this._shape;
  }

  /**
   * 프레임 외곽 경계 형태를 설정한다.
   *
   * `normalizeFrameShape`로 정규화(`'rect'`/undefined → 사각형)해 data
   * round-trip byte-identity를 유지한다. 변경 시 엔진 동기화 + `layout()`으로
   * 타원 SVG 오버레이·자식 클리핑을 갱신하고 `framePropertyChange`를 발화한다.
   */
  set shape(v: FrameShape | undefined) {
    const normalized = normalizeFrameShape(v);
    if (this._shape === normalized) return;
    const oldValue = this._shape;
    this._shape = normalized;
    if (normalized !== 'line') {
      this._lineStyle = undefined;
    }
    this._ensureResizeHandles();
    this._syncEngineFrameData();
    this._syncHostOverprintAttribute();
    this.layout();
    for (const item of this.items) {
      if (item instanceof LayoutImageElement) {
        item.refreshParentShapeClip();
      } else if (item instanceof LayoutTextFrameElement) {
        item.layout();
      }
    }
    this.scheduleRerenderAffectedTextFrames();
    this._requestThreadRelayoutOnCapacityChange();
    this.editManager?._dispatchFramePropertyChange({
      frame: this,
      property: 'shape',
      oldValue,
      newValue: normalized,
    });
  }

  /** 직선(`shape === 'line'`) 전용 스타일. */
  get lineStyle(): FrameLineStyle | undefined {
    return this._lineStyle;
  }

  set lineStyle(v: FrameLineStyle | undefined) {
    const normalized = this._shape === 'line' ? normalizeLineStyle(v) : undefined;
    if (areStructuredValuesEqual(this._lineStyle, normalized)) return;
    const oldValue = this._lineStyle;
    this._lineStyle = normalized;
    if (this._shape === 'line') {
      const resolved = resolveLineStyle(normalized);
      const newHeight = Math.max(LINE_MIN_FRAME_HEIGHT_MM, Math.round(resolved.strokeWidth * 1000) / 1000);
      const oldHeight = this._height;
      if (this._position === 'absolute' && Math.abs(newHeight - oldHeight) > 1e-4) {
        this._top = Math.round((this._top + (oldHeight - newHeight) / 2) * 100) / 100;
        this._height = newHeight;
      }
    }
    this._syncEngineFrameData();
    this._syncHostOverprintAttribute();
    this.layout();
    this.editManager?._dispatchFramePropertyChange({
      frame: this,
      property: 'lineStyle',
      oldValue,
      newValue: normalized,
    });
  }

  set paddingTop(value: number) {
    if (this._paddingTop === value) return;
    this._paddingTop = value;
    this._syncEngineFrameData();
    this.layout();
    this._scheduleRerenderAfterGeometryChange();
    this._requestThreadRelayoutOnCapacityChange();
  }

  set paddingRight(value: number) {
    if (this._paddingRight === value) return;
    this._paddingRight = value;
    this._syncEngineFrameData();
    this.layout();
    this._scheduleRerenderAfterGeometryChange();
    this._requestThreadRelayoutOnCapacityChange();
  }

  set paddingBottom(value: number) {
    if (this._paddingBottom === value) return;
    this._paddingBottom = value;
    this._syncEngineFrameData();
    this.layout();
    this._scheduleRerenderAfterGeometryChange();
    this._requestThreadRelayoutOnCapacityChange();
  }

  set paddingLeft(value: number) {
    if (this._paddingLeft === value) return;
    this._paddingLeft = value;
    this._syncEngineFrameData();
    this.layout();
    this._scheduleRerenderAfterGeometryChange();
    this._requestThreadRelayoutOnCapacityChange();
  }

  set inheritStyle(style: InheritStyle | undefined) {
    this._inheritStyle = style;
    // 자식 propagate(cascade) 시 각 자식이 자체 layout()으로 구조 갱신 + 호스트 CSS
    // 규칙(width/height 등)을 재적용해야 한다. 이 경로를 억제하면 마지막 doc.layout()
    // 수정 패스가 끊겨 호스트 rule이 이전 width(0mm 등)에 고정되고 텍스트가
    // 보이지 않는 회귀가 발생한다 (절대 억제 금지).
    if (!this._rebuildingChildren) {
      this.layout();
    }
  }

  /**
   * @returns 자식 데이터 (단일 객체, 배열, 또는 undefined)
   */
  private _readChildren(): FrameData[] | TextFrameData | TextData | ImageData | TableData | undefined {
    const items = this.items;
    if (items.length === 0) return [];
    if (items.length === 1 && items[0].type !== 'frame') {
      return items[0]._rawData();
    }
    return items.map(e => e._rawData()) as FrameData[];
  }

  private _syncEngineFrameData(): void {
    if (!this._engine) return;
    const frameData: FrameData = {
      type: 'frame',
      id: this.id || undefined,
      left: this._left,
      top: this._top,
      width: this._width,
      height: this._height,
      position: this._position,
      zIndex: this._zIndex,
      role: this._role,
      backgroundColor: this._backgroundColor,
      ...(this._backgroundTint !== undefined && this._backgroundTint !== 100 ? { backgroundTint: this._backgroundTint } : {}),
      ...(typeof this._backgroundOverprint === 'boolean' ? { backgroundOverprint: this._backgroundOverprint } : {}),
      backgroundOpacity: this._backgroundOpacity,
      ...(this._opacity !== undefined && this._opacity < 1 ? { opacity: this._opacity } : {}),
      borderTopWidth: this._borderTopWidth,
      borderBottomWidth: this._borderBottomWidth,
      borderLeftWidth: this._borderLeftWidth,
      borderRightWidth: this._borderRightWidth,
      borderStyle: this._borderStyle,
      borderColor: this._borderColor,
      ...(this._borderTint !== undefined && this._borderTint !== 100 ? { borderTint: this._borderTint } : {}),
      ...(typeof this._borderOverprint === 'boolean' ? { borderOverprint: this._borderOverprint } : {}),
      ...(this._borderRadius !== undefined && { borderRadius: this._borderRadius }),
      ...(this._shape !== undefined && { shape: this._shape }),
      ...(this._shape === 'line' && this._lineStyle !== undefined && { lineStyle: this._lineStyle }),
      paddingTop: this._paddingTop,
      paddingRight: this._paddingRight,
      paddingBottom: this._paddingBottom,
      paddingLeft: this._paddingLeft,
      contentUid: this._contentUid,
      groupMember: this._groupMember,
      priority: this._priority,
      lock: this._lock || undefined,
      rotation: this._rotation,
      ...(this._visible === false ? { visible: false } : {}),
      ...(this._lockupId ? { lockupId: this._lockupId } : {}),
      ...(this._crossPage ? { crossPage: this._crossPage } : {}),
      ...(this._masterLayer === 'overlay' ? { masterLayer: 'overlay' as const } : {}),
      ...(this._masterProjected ? { _masterProjected: true } : {}),
      ...(this._masterOriginId !== undefined ? { masterOriginId: this._masterOriginId } : {}),
      ...(this._allowMasterOverride === false ? { allowMasterOverride: false } : {}),
      ...(this._primaryFlow !== undefined ? { primaryFlow: this._primaryFlow } : {}),
      ...(this._autoHeight === true ? { autoHeight: true } : {}),
    };
    this._engine.data = frameData;
  }

  get data(): FrameData {
    if (this._rebuildingChildren && this._pendingData) {
      return this._pendingData;
    }
    if (this._engine) return this._engine.extractData;
    return this._rawData();
  }

  _rawData(): FrameData {
    return {
      id: this.id || undefined,
      type: this.type,
      left: this.left,
      top: this.top,
      width: this.width,
      height: this.height,
      position: this.position,
      zIndex: this.zIndex,
      backgroundColor: this.backgroundColor,
      ...(this._backgroundTint !== undefined && this._backgroundTint !== 100 ? { backgroundTint: this._backgroundTint } : {}),
      ...(typeof this._backgroundOverprint === 'boolean' ? { backgroundOverprint: this._backgroundOverprint } : {}),
      backgroundOpacity: this.backgroundOpacity,
      ...(this._opacity !== undefined && this._opacity < 1 ? { opacity: this._opacity } : {}),
      borderTopWidth: this.borderTopWidth,
      borderBottomWidth: this.borderBottomWidth,
      borderLeftWidth: this.borderLeftWidth,
      borderRightWidth: this.borderRightWidth,
      borderStyle: this.borderStyle,
      borderColor: this.borderColor,
      ...(this._borderTint !== undefined && this._borderTint !== 100 ? { borderTint: this._borderTint } : {}),
      ...(typeof this._borderOverprint === 'boolean' ? { borderOverprint: this._borderOverprint } : {}),
      ...(this._borderRadius !== undefined && { borderRadius: this._borderRadius }),
      ...(this._shape !== undefined && { shape: this._shape }),
      ...(this._shape === 'line' && this._lineStyle !== undefined && { lineStyle: this._lineStyle }),
      paddingTop: this.paddingTop,
      paddingRight: this.paddingRight,
      paddingBottom: this.paddingBottom,
      paddingLeft: this.paddingLeft,
      role: this._role,
      contentUid: this._contentUid,
      groupMember: this._groupMember,
      priority: this.priority,
      lock: this._lock || undefined,
      rotation: this._rotation,
      ...(this._visible === false ? { visible: false } : {}),
      ...(this._lockupId ? { lockupId: this._lockupId } : {}),
      ...(this._crossPage ? { crossPage: this._crossPage } : {}),
      ...(this._masterLayer === 'overlay' ? { masterLayer: 'overlay' as const } : {}),
      ...(this._masterProjected ? { _masterProjected: true } : {}),
      ...(this._masterOriginId !== undefined && !this._masterProjected ? { masterOriginId: this._masterOriginId } : {}),
      ...(this._allowMasterOverride === false && !this._masterProjected ? { allowMasterOverride: false } : {}),
      ...(this._primaryFlow !== undefined && !this._masterProjected ? { primaryFlow: this._primaryFlow } : {}),
      ...(this._autoHeight === true ? { autoHeight: true } : {}),
    };
  }

  /**
   * 소속 lockup id (파생 인덱스).
   *
   * lockup 변경은 기하·z를 바꾸지 않으므로 `layout()`을 호출하지 않는다 —
   * 엔진 데이터만 동기화한다.
   *
   * @returns lockup id 또는 undefined
   * @throws 없음
   */
  get lockupId(): string | undefined {
    return this._lockupId;
  }

  set lockupId(value: string | undefined) {
    if (this._lockupId === value) return;
    this._lockupId = value;
    this._syncEngineFrameData();
  }

  /**
   * lockup 묶음 박스 오버레이를 갱신한다 (중첩 lockup 유닛의 union bbox).
   *
   * 멤버가 이 프레임의 직계 자식인 경우에만 호출된다. `members`가 null 또는
   * 2개 미만이면 오버레이를 제거한다. EditManager가 선택 변경·lockup 드래그
   * 시 호출한다. 좌표는 멤버 엔진의 부모 로컬 mm(`relLeft/relTop/absWidth/
   * absHeight`)를 ppm으로 px 환산하고 임시 병진(`readHostTranslate`)을 더해
   * 실제 표시 위치를 따른다.
   *
   * @param members - lockup 멤버 프레임 요소 (null이면 해제)
   * @returns 없음
   * @throws 없음
   */
  refreshLockupBox(members: LayoutFrameElement[] | null): void {
    this._lockupBoxEl = updateLockupBoxOverlay(
      this._shadowRoot, this._lockupBoxEl, members, this._getPpm(), Z_INDEX_LOCKUP_BOX,
    );
  }

  get crossPage(): CrossPageDescriptor | undefined { return this._crossPage; }
  set crossPage(value: CrossPageDescriptor | undefined) {
    this._crossPage = value;
    this._syncEngineFrameData();
  }

  /** 마스터 프레임 스태킹 레이어 (`'underlay'` 기본값 / `'overlay'` 전면). */
  get masterLayer(): 'underlay' | 'overlay' {
    return this._masterLayer === 'overlay' ? 'overlay' : 'underlay';
  }
  set masterLayer(value: 'underlay' | 'overlay') {
    const normalized = value === 'overlay' ? 'overlay' : undefined;
    if (this._masterLayer === normalized) return;
    const oldValue = this.masterLayer;
    this._masterLayer = normalized;
    this._syncEngineFrameData();
    this.editManager?._dispatchFramePropertyChange({
      frame: this,
      property: 'masterLayer',
      oldValue,
      newValue: this.masterLayer,
    });
  }

  /** 마스터 항목 잠금 해제(Override) 허용 여부 (기본 `true`). */
  get allowMasterOverride(): boolean {
    return this._allowMasterOverride !== false;
  }
  set allowMasterOverride(value: boolean) {
    const normalized = this._primaryFlow !== undefined ? undefined : (value === false ? false : undefined);
    if (this._allowMasterOverride === normalized) return;
    const oldValue = this.allowMasterOverride;
    this._allowMasterOverride = normalized;
    this._syncMasterDomAttributes();
    this._syncEngineFrameData();
    this.editManager?._dispatchFramePropertyChange({
      frame: this,
      property: 'allowMasterOverride',
      oldValue,
      newValue: this.allowMasterOverride,
    });
  }

  /** 기본 텍스트/이미지 프레임 지정 (`'text' | 'image' | undefined`). */
  get primaryFlow(): PrimaryFlowKind | undefined {
    return this._primaryFlow;
  }
  set primaryFlow(value: PrimaryFlowKind | undefined) {
    const normalized = value === 'text' || value === 'image' ? value : undefined;
    if (this._primaryFlow === normalized) return;
    const oldValue = this._primaryFlow;
    if (normalized !== undefined) {
      // 슬롯 내 동일 종류 Primary 프레임 유일성 보장 (형제 프레임은 이벤트 연쇄 없이 정리)
      const pageEl = this.closest('x-layout-page');
      if (pageEl) {
        const siblings = pageEl.querySelectorAll<LayoutFrameElement>('x-layout-frame');
        for (const other of siblings) {
          if (other !== this && other.primaryFlow === normalized) {
            other._clearPrimaryFlowQuietly();
          }
        }
      }
      // Primary 지정 프레임은 항상 Override 허용(omit-when-true) 강제
      if (this._allowMasterOverride === false) {
        this._allowMasterOverride = undefined;
      }
    }
    this._primaryFlow = normalized;
    this._syncMasterDomAttributes();
    this._syncEngineFrameData();
    this.editManager?._dispatchFramePropertyChange({
      frame: this,
      property: 'primaryFlow',
      oldValue,
      newValue: this._primaryFlow,
    });
  }

  private _clearPrimaryFlowQuietly(): void {
    if (this._primaryFlow === undefined) return;
    this._primaryFlow = undefined;
    this._syncMasterDomAttributes();
    this._syncEngineFrameData();
  }

  private _syncMasterDomAttributes(): void {
    if (this._masterProjected) {
      this.setAttribute('data-master-projected', 'true');
      if (this._masterOriginId) this.setAttribute('data-master-origin-id', this._masterOriginId);
      else this.removeAttribute('data-master-origin-id');
    } else {
      this.removeAttribute('data-master-projected');
      this.removeAttribute('data-master-origin-id');
    }
    if (this._allowMasterOverride === false) {
      this.setAttribute('data-master-allow-override', 'false');
    } else {
      this.removeAttribute('data-master-allow-override');
    }
    if (this._primaryFlow === 'text' || this._primaryFlow === 'image') {
      this.setAttribute('data-master-primary', this._primaryFlow);
    } else {
      this.removeAttribute('data-master-primary');
    }
  }

  get left() { return this._left; }
  get top() { return this._top; }
  get width() { return this._width; }
  get height() { return this._height; }
  get position() { return this._position; }
  get zIndex() {
    if (this._role === 'ad') return Z_INDEX_ROLE_AD;
    if (this._role === 'header') return Z_INDEX_ROLE_HEADER;
    return this._zIndex;
  }
  /** 렌더 z-순서 — 걸침(스팬) 프레임은 최소 1(D-12). 엔진 `renderZIndex` 단일 규칙 위임. */
  get renderZIndex(): number {
    return this._engine?.renderZIndex ?? this.zIndex;
  }
  get backgroundColor() { return this._backgroundColor; }
  get backgroundOpacity() { return this._backgroundOpacity; }
  get borderColor() { return this._borderColor; }
  get borderStyle() { return this._borderStyle; }
  get borderTopWidth() { return this._borderTopWidth; }
  get borderBottomWidth() { return this._borderBottomWidth; }
  get borderLeftWidth() { return this._borderLeftWidth; }
  get borderRightWidth() { return this._borderRightWidth; }
  get paddingTop() { return this._paddingTop; }
  get paddingRight() { return this._paddingRight; }
  get paddingBottom() { return this._paddingBottom; }
  get paddingLeft() { return this._paddingLeft; }

  get role(): FrameRole { return this._role ?? 'none'; }
  set role(value: FrameRole | null | undefined) {
    const normalized = (value === null || value === undefined || value === 'none') ? 'none' : value;
    const oldValue = this._role ?? 'none';
    if (normalized === oldValue) return;

    // 역할 고정 z-index에서 해제되는 경우, 형제 요소 중 최대 z-index + 1로 복원
    const wasOverrideRole = (oldValue === 'ad' || oldValue === 'header');
    const isOverrideRole = (normalized === 'ad' || normalized === 'header');
    if (wasOverrideRole && !isOverrideRole) {
      const parent = this.parentElement as LayoutFrameElement | LayoutPageElement | null;
      const siblings = parent?.items ?? [];
      const maxZ = siblings.length === 0
        ? 0
        : Math.max(...siblings
          .filter(s => s !== this)
          .map(s => {
            const z = s.zIndex;
            if (z === Z_INDEX_ROLE_AD || z === Z_INDEX_ROLE_HEADER) return 0;
            return z ?? 0;
          })
        );
      this._zIndex = Math.min(maxZ + 1, Z_INDEX_MAX_LAYOUT);
    }

    if (value === null || value === undefined || value === 'none') {
      this._role = undefined;
      this.removeAttribute('role');
    } else {
      this._role = value;
      this.setAttribute('role', value);
    }
    this._syncEngineFrameData();
    this.layout();
    this.requestRerenderAffectedTextFrames();
    this.editManager?._dispatchFramePropertyChange({
      frame: this,
      property: 'role',
      oldValue,
      newValue: normalized,
    });
  }

  get contentUid(): string | undefined { return this._contentUid; }
  set contentUid(value: string | null | undefined) {
    const normalized = value ?? undefined;
    const oldValue = this._contentUid;
    if (normalized === oldValue) return;
    if (normalized === undefined) {
      this._contentUid = undefined;
      this.removeAttribute('content-uid');
    } else {
      this._contentUid = normalized;
      this.setAttribute('content-uid', normalized);
    }
    this._syncEngineFrameData();
    this.editManager?._dispatchFramePropertyChange({
      frame: this,
      property: 'contentUid',
      oldValue,
      newValue: normalized,
    });
  }

  get groupMember(): string[] {
    if (!this._groupMember) return [];
    return this._groupMember.split(',').filter(s => s.length > 0);
  }
  set groupMember(value: string[]) {
    const oldValue = this._groupMember ? this._groupMember.split(',').filter(s => s.length > 0) : [];
    if (value.length > 0) {
      const joined = value.join(',');
      this._groupMember = joined;
      this.setAttribute('group-member', joined);
    } else {
      this._groupMember = undefined;
      this.removeAttribute('group-member');
    }
    const newValue = this._groupMember ? this._groupMember.split(',').filter(s => s.length > 0) : [];
    if (oldValue.length !== newValue.length || oldValue.some((v, i) => v !== newValue[i])) {
      this._syncEngineFrameData();
      this.editManager?._dispatchFramePropertyChange({
        frame: this,
        property: 'groupMember',
        oldValue,
        newValue,
      });
    }
  }

  get priority() { return this._priority ?? 0; }
  set priority(value: number) {
    const oldValue = this._priority ?? 0;
    if (value === oldValue) return;
    this._priority = value;
    this.setAttribute('priority', String(value));
    this._syncEngineFrameData();
    this.editManager?._dispatchFramePropertyChange({
      frame: this,
      property: 'priority',
      oldValue,
      newValue: value,
    });
  }

  get lock(): boolean { return this._lock; }

  /**
   * 편집 잠금을 설정한다 (`docs/EDITING_LAYOUT.md` §2.4.2).
   *
   * 잠금 시 엔진 데이터 동기화 → 편집 상태 정리(진행 중 드래그/리사이즈 취소,
   * 하위 텍스트/이미지 포커스 blur, 선택 프룬, `editable-layout` 재적용) →
   * `framePropertyChange { property:'lock' }` 1회 발화. 해제 시에도 편집성
   * 재적용과 이벤트가 발생해 잠금 해제 즉시 편집·선택이 가능해진다.
   * 값이 동일하면 아무 일도 일어나지 않는다 (이벤트 미발생).
   *
   * 데이터 주입(`data` setter) 경로는 이 setter를 거치지 않는다 — 대량 주입
   * 중 이벤트/부수효과가 프레임 수만큼 발생하는 것을 막는다.
   *
   * @param value 잠금 여부 (`true` = 편집 잠금)
   * @throws 없음 — 잠금은 데이터 파괴가 없는 가역 연산이다
   *
   * @example
   * ```ts
   * frame.lock = true;  // 잠금 — 프레임과 하위 전체가 편집·선택 불가
   * frame.lock = false; // 해제 — 즉시 편집 가능
   * ```
   */
  set lock(value: boolean) {
    const next = value === true;
    if (this._lock === next) return;
    const previous = this._lock;
    this._lock = next;
    if (next) {
      this.setAttribute('lock', '');
    } else {
      this.removeAttribute('lock');
    }
    this._syncEngineFrameData();
    this.editManager?._applyLockSideEffects([this]);
    this.editManager?._dispatchFramePropertyChange({
      frame: this,
      property: 'lock',
      oldValue: previous,
      newValue: next,
    });
  }

  /**
   * 표시 여부. `false`(숨김)면 프레임 자신과 하위 전체가 화면·인쇄·편집
   * 이벤트에서 제외된다 (docs/ENGINE.md §16).
   *
   * @returns 표시 여부 (기본 `true`)
   * @throws 없음
   */
  get visible(): boolean { return this._visible; }

  /**
   * 표시/숨김을 설정한다.
   *
   * 변경 시 (V-5 원자성): 엔진 데이터 동기화 → 편집 상태 정리(선택 프룬·blur·
   * 드래그 취소) → 오버레이 컨텍스트 갱신 + 영향 단락 재렌더 → display 토글 →
   * `framePropertyChange { property:'visible' }` 1회 발화. 값이 동일하면 아무
   * 일도 일어나지 않는다 (이벤트 미발생 — role/priority 규약과 동일).
   *
   * @param v 표시 여부 (`false` = 숨김)
   * @throws 없음 — 숨김은 레이아웃·데이터 파괴가 없는 가역 연산이다
   *
   * @example
   * ```ts
   * frame.visible = false; // 숨김 — 화면/print/이벤트에서 제외
   * frame.visible = true;  // 표시 — 원 상태로 복원 (엔진이 유지되어 즉시)
   * ```
   */
  set visible(v: boolean) {
    const next = v !== false;
    if (this._visible === next) return;
    const previous = this._visible;
    this._visible = next;
    this._syncEngineFrameData();
    this.editManager?._applyVisibilitySideEffects([this]);
    const pageElement = this._findPageElement();
    const changedTextFrames = this._refreshAllTextFrameOverlays(pageElement);
    this.layout();
    this._rerenderTextFrames(changedTextFrames);
    this._refreshThreadConnectors();
    this._requestThreadRelayoutForVisibility(pageElement);
    this.editManager?._dispatchFramePropertyChange({
      frame: this,
      property: 'visible',
      oldValue: previous,
      newValue: next,
    });
  }

  /**
   * 서브트리에 스레드 프레임이 있으면 문서 스레드 재배치를 요청한다.
   *
   * 숨김 프레임은 체인에서 텍스트를 소비하지 않으므로(§8.3) 토글 시 잔여
   * 가시 프레임으로 텍스트가 재분배되어야 한다. 스레드가 없는 문서는 no-op.
   * 컨테이너 안에 여러 스토리의 문단이 있으면 **전부** 예약한다 — 요청은 하나의
   * 마이크로태스크로 합산되고 coordinator가 소스가 속한 모든 스토리를 재배치한다.
   *
   * @param pageElement - 소속 페이지 요소 (없으면 no-op)
   * @returns 없음
   * @throws 없음
   */
  private _requestThreadRelayoutForVisibility(pageElement: LayoutPageElement | null): void {
    if (!pageElement) return;
    for (const textFrame of this.querySelectorAll<LayoutTextFrameElement>('x-layout-text-frame')) {
      if (textFrame.engine?.isThreadtextFrame !== true) continue;
      if (textFrame.id.length === 0) continue;
      pageElement.requestThreadRelayout(textFrame.id, true, true);
    }
  }

  /**
   * 문서(또는 독립 페이지) 전체의 문단 오버랩 문맥을 갱신한다.
   *
   * 숨김 토글은 같은 면 형제뿐 아니라 면 걸침(foreign overlay)을 통해 상대
   * 면 문단의 회피 대상도 바꾸므로, 문서 엔진이 있으면 문서 범위로 갱신한다
   * (docs/ENGINE.md §16, V-4). 반환값은 재래핑된 문단 id 집합 — DOM 재렌더 범위다.
   *
   * @param pageElement - 소속 페이지 요소 (문서 엔진 부재 시 폴백)
   * @returns 재래핑된 textFrame id 집합
   * @throws 없음
   */
  private _refreshAllTextFrameOverlays(pageElement: LayoutPageElement | null): Set<string> {
    const docEngine = this._findDocumentEngine();
    if (docEngine) return docEngine.refreshAllTextFrameOverlays();
    return pageElement?.engine?.refreshAllTextFrameOverlays() ?? new Set<string>();
  }

  /**
   * 오버레이 재래핑이 실제로 바뀐 문단만 재렌더링한다.
   *
   * 페이지 전체 순회 렌더는 `_perfStructureChanged`를 전 문단에 세워 캐시를
   * 무효화하므로, 엔진이 알려준 변경 집합으로 범위를 좁힌다.
   *
   * @param textFrameIds - 재렌더 대상 textFrame id 집합
   * @returns 없음
   * @throws 없음
   */
  private _rerenderTextFrames(textFrameIds: ReadonlySet<string>): void {
    if (textFrameIds.size === 0) return;
    const root: ParentNode = findHostDocument(this) ?? this._findPageElement() ?? document;
    for (const el of root.querySelectorAll<LayoutTextFrameElement>('x-layout-text-frame')) {
      if (!textFrameIds.has(el.id)) continue;
      el.markStructureChangedAndFlushRender();
    }
  }

  /**
   * 소속 문서 엔진을 반환한다 (문서 루트가 아니면 undefined).
   *
   * @returns DocumentEngine 또는 undefined
   * @throws 없음
   */
  private _findDocumentEngine(): DocumentEngine | undefined {
    const docEl = findHostDocument(this) as (Element & { engine?: DocumentEngine }) | null;
    return docEl?.engine;
  }

  /**
   * 스레드 연결선 오버레이를 즉시 갱신한다.
   *
   * 숨김 토글은 연결선 세그먼트의 유효성(프레임/조상 표시 여부)을 바꾸므로,
   * 선택 변경 이벤트를 기다리지 않고 페이지·문서 오버레이를 다시 그린다.
   *
   * @returns 없음
   * @throws 없음
   */
  private _refreshThreadConnectors(): void {
    const pageEl = this._findPageElement();
    pageEl?.refreshThreadConnectors();
    const docEl = findHostDocument(this) as (Element & { refreshThreadConnectors?: () => void }) | null;
    docEl?.refreshThreadConnectors?.();
  }

  /**
   * 프레임 회전 각도 (도, 반시계 방향 +). `undefined` = 회전 없음 (기본).
   *
   * setter 계약 (docs/ENGINE.md § 13.5):
   * - omit-when-zero — `0` 주입은 필드 소거로 정규화한다 (`rotation: 0`이
   *   data round-trip에 고착되는 것을 방지).
   * - `_syncEngineFrameData()`로 엔진 `rotation` 세터를 경유한다 — 엔진이
   *   `_generation++`로 absTransform/absTransformS/오버랩 캐시를 무효화한다.
   * - `_applyStyle()`로 host `style.transform`을 갱신한다 (`applyHostTransform`
   *   단일 소유 경로 — reparent 임시 병진과 합성 규약).
   * - 이 프레임를 overlayElements에 포함하는 문단만 재렌더링한다 — 자기 자손은
   *   CSS transform이 시각 전용이라 로컬 기하 불변 (§4.4).
   *
   * @param value - 회전 각도 (도). `0`/`undefined` = 회전 없음
   *
   * @example
   * ```ts
   * frame.rotation = 10;   // 반시계 +10° (중심 기준)
   * frame.rotation = 0;    // 회전 해제 (필드 소거)
   * ```
   */
  get rotation(): number | undefined { return this._rotation; }
  set rotation(value: number | undefined) {
    const normalized = value === 0 || value === undefined ? undefined : value;
    if (this._rotation === normalized) return;
    this._rotation = normalized;
    this._syncEngineFrameData();
    this.layout();
    this.scheduleRerenderAffectedTextFrames();
  }

  get inheritStyle() { return this._inheritStyle; }
  get model() { return this._model; }

  get parentElement() {
    return super.parentElement as LayoutPageElement | LayoutFrameElement;
  }

  get parentModel() {
    return this.parentElement?.model;
  }

  get items() {
    return Array.from(this.querySelectorAll<LayoutFrameElement | LayoutTextFrameElement | LayoutImageElement | LayoutTableElement>(":scope > x-layout-frame, :scope > x-layout-text-frame, :scope > x-layout-image, :scope > x-layout-table"));
  }

  get textStyle(): TextStyle {
    return this.parentModel?.textStyle || {};
  }

  get paragraphStyle(): ParagraphStyle {
    return this.parentModel?.paragraphStyle || {};
  }

  get relLeft() { return this._engine?.relLeft ?? 0; }

  get relTop() { return this._engine?.relTop ?? 0; }

  get absLeft(): number { return this._engine?.absLeft ?? 0; }

  get absTop(): number { return this._engine?.absTop ?? 0; }

  get absWidth() { return this._engine?.absWidth ?? 0; }

  get absHeight(): number { return this._engine?.absHeight ?? 0; }

  get type() { return 'frame' as const; }

  get contentType(): 'image' | 'text-frame' | 'table' | null {
    return this._engine?.contentType ?? null;
  }

  /**
   * `contentType`과 동일한 재귀 경로를 따라 가장 깊은 비-frame 자식 요소를 반환한다.
   *
   * `contentType === 'image'`인 경우, 실제 `LayoutImageElement`는 중첩 frame 안에
   * 있을 수 있다. `getTextWrapSizeMm` 등에서 `items[0]`을 직접 image로
   * 캐스트하면 중첩 frame인 경우 잘못된 요소를 참조하게 되므로 이 getter로
   * 실제 image/textFrame/table 요소를 안전하게 얻는다.
   *
   * @returns 자식이 하나이고 그 자식이 frame이면 재귀적으로 파고들어
   *          최종 non-frame 자식을 반환. 자식이 없거나 여럿이면 null.
   *
   * @example
   * // frame(A) → frame(B) → image(C)
   * // A.contentElement → C (LayoutImageElement)
   * // A.contentType → 'image'
   */
  get contentElement(): LayoutImageElement | LayoutTextFrameElement | LayoutTableElement | null {
    const engine = this._engine?.contentElement;
    // 중첩 frame(A→B→image)에서는 엔진이 최심 자식이지만 DOM items에는 직계 frame만
    // 있으므로, 엔진 identity로 하위 트리를 검색한다 (RULES §1.6).
    if (engine instanceof TextFrameEngine) {
      return this._findDescendantByEngine<LayoutTextFrameElement>('x-layout-text-frame', engine);
    }
    if (engine instanceof ImageEngine) {
      return this._findDescendantByEngine<LayoutImageElement>('x-layout-image', engine);
    }
    if (engine instanceof TableEngine) {
      return this._findDescendantByEngine<LayoutTableElement>('x-layout-table', engine);
    }
    const child = this.items[0];
    if (!child) return null;
    if (child.type === 'frame') return (child as LayoutFrameElement).contentElement;
    return child as LayoutImageElement | LayoutTextFrameElement | LayoutTableElement;
  }

  /**
   * 하위 트리에서 주어진 엔진을 소유한 요소를 찾는다.
   *
   * @param tag - 찾을 요소의 localName (instanceof 회피 — 순환 import 방지)
   * @param engine - 요소가 소유해야 하는 엔진 인스턴스
   * @returns 일치 요소, 없으면 null
   * @throws 없음
   * @example
   * // frame(A) → frame(B) → image(C) 에서 A.contentElement가 C를 찾는다
   * frameA._findDescendantByEngine('x-layout-image', imageEngine); // → image(C)
   */
  private _findDescendantByEngine<T extends HTMLElement>(tag: string, engine: unknown): T | null {
    for (const item of this.items) {
      if (item.localName === tag && (item as unknown as { engine?: unknown }).engine === engine) {
        return item as unknown as T;
      }
      if (item instanceof LayoutFrameElement) {
        const found = item._findDescendantByEngine<T>(tag, engine);
        if (found) return found;
      }
    }
    return null;
  }

  /**
   * 선택 시 좌측상단에 표시할 라벨 텍스트를 갱신한다.
   * - "직접" 자식이 하나인 textFrame/image/table: `텍스트` / `이미지` / `표`
   * - 그 외(자식 없음·여럿·중첩 frame): `프레임` — `frame > frame > text` 도 `프레임`
   * - role이 'none'이 아닐 경우 `[role=XXX]` 접미사를 붙인다.
   * @returns 없음
   * @example 단일 textFrame + role=body → `텍스트[role=body]`
   * @example 자식이 여러 frame → `프레임[role=group-article]`
   * @example 중첩 frame(A→B→text) → A 라벨은 `프레임` (직접 자식은 frame)
   */
  private _updateLabelText(): void {
    if (!this._labelEl) return;

    // 라벨은 "직접 자식"만 기준으로 판정한다. `contentType` getter는 오버랩 감지
    // 등을 위해 중첩 frame을 재귀하므로, 라벨에 쓰면 `frame > frame > text`가
    // `텍스트`로 잘못 표기된다. 여기서는 재귀하지 않는다.
    const items = this.items;
    const directType = items.length === 1 && items[0].type !== 'frame' ? items[0].type : null;
    const base = directType === 'image'
      ? '이미지'
      : directType === 'text-frame'
        ? '텍스트'
        : directType === 'table'
          ? '표'
          : '프레임';
    const role = this._role && this._role !== 'none' ? this._role : undefined;
    const text = role ? `${base}[role=${role}]` : base;
    const span = this._labelEl.firstElementChild as HTMLSpanElement | null;
    if (span && span.textContent !== text) {
      span.textContent = text;
    }

    // content-type-null(빈 프레임 시각 표시)은 재귀 contentType 기준을 유지한다.
    if (this.contentType === null) {
      this.setAttribute('content-type-null', '');
    } else {
      this.removeAttribute('content-type-null');
    }
  }

  /**
   * 완전히 비어 있는지(자식이 전혀 없는지)를 `[empty]` 속성으로 반영한다.
   *
   * `content-type-null`과 달리, 중첩된 자식 frame이 하나라도 있으면 비어 있는
   * 것으로 간주하지 않는다 — X 안내선은 텍스트/이미지/표/중첩 frame 중
   * **어떤 것도 없는** 프레임에만 표시되어야 한다.
   */
  private _updateEmptyAttr(): void {
    if (this.items.length === 0) {
      this.setAttribute('empty', '');
    } else {
      this.removeAttribute('empty');
    }
  }

  /**
   * 라벨의 `▲` 버튼 클릭 핸들러.
   * 현재 선택을 모두 해제한 뒤, 이 프레임의 부모 프레임가 존재하면 그 부모를 선택한다.
   * 부모가 document(루트)이거나 선택 제한에 걸리면 아무 일도 일어나지 않는다.
   * 선택 이동 후 마우스가 여전히 이 프레임 위에 있으므로 hover 상태를 복원한다.
   * @returns 없음
   * @example 단일 textFrame + role=body → `텍스트[role=body]`
   * @example 자식이 여러 frame → `프레임[role=group-article]`
   */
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

  private _updateTdStaticAttr(): void {
    if (!this._editableLayout) {
      this.removeAttribute('td-static');
      return;
    }
    if (this.parentElement instanceof LayoutTableCellElement && this._position === 'static') {
      this.setAttribute('td-static', '');
      this.style.cursor = 'default';
    } else {
      this.removeAttribute('td-static');
      this.style.cursor = 'grab';
    }
  }

  get editableLayout() { return this._editableLayout; }

  set editableLayout(value: boolean) {
    if (this._editableLayout === value) return;
    this._editableLayout = value;

    if (value) {
      this.style.cursor = 'grab';
      this.setAttribute('editable-layout', '');
      this._updateTdStaticAttr();
    } else {
      this.removeAttribute('hovered');
      this.removeAttribute('editable-layout');
      this.style.cursor = '';
    }
  }

  private _onLayoutMouseEnter = (): void => {
    if (this._lock) return;
    if (this._visible === false) return;
    const manager = this.editManager;
    if (!manager) return;
    if (manager._isDraggingLayout() || manager._isResizingLayout()) return;
    if (manager._isInsertDragging()) return;
    if (this.hasAttribute('selected')) {
      manager._clearHoveredElement();
      return;
    }
    manager._setHoveredElement(this);
  }

  private _onLayoutMouseLeave = (event: MouseEvent): void => {
    const manager = this.editManager;
    if (manager) {
      manager._clearHoveredElement(this);
    } else {
      this.removeAttribute('hovered');
    }
    if (!manager) return;
    if (manager._isDraggingLayout() || manager._isResizingLayout()) return;
    if (manager._isInsertDragging()) return;
    const related = event.relatedTarget as Element | null;
    if (!related || related === this || this.contains(related)) return;
    const parentLayout = related instanceof LayoutFrameElement
      ? related
      : related.closest('x-layout-frame');
    if (
      parentLayout instanceof LayoutFrameElement
      && parentLayout !== this
      && parentLayout.contains(this)
      && !parentLayout._lock
      && parentLayout._visible !== false
      && !parentLayout.hasAttribute('selected')
    ) {
      manager._setHoveredElement(parentLayout);
    }
  }

  /**
   * Place Gun 활성 상태일 때 frame의 mousedown 이벤트를 EditManager에 위임한다.
   *
   * Place Gun이 비활성이면 아무 동작도 하지 않고 다른 핸들러가 정상 동작하도록 한다.
   * 활성이면 `EditManager.handlePlaceGunMouseDown`이 매칭 검사 후 주입을 수행하고,
   * 매칭 성공 시 `preventDefault` + `stopPropagation`으로 후속 핸들러를 차단한다.
   */
  private _onPlaceGunMouseDown = (event: MouseEvent): void => {
    const manager = this.editManager;
    if (!manager) return;
    if (!manager.placeGunActive) return;
    manager.handlePlaceGunMouseDown(this, event);
  }

  /**
   * position 변환 시 모든 좌표 필드를 원자적으로 갱신하고 layout()을 한 번만 호출한다.
   *
   * setter를 개별 호출하면 position이 먼저 바뀐 상태에서 left/width가 아직 이전 좌표계 값인
   * 상태로 layout()이 실행되어 columnWidth.slice(-122, ...) 같은 잘못된 인덱스가 발생한다.
   * 이 메서드는 private 필드를 직접 설정한 후 layout()과 scheduleRerenderAffectedTextFrames()를
   * 한 번씩만 호출하여 문제를 방지한다.
   *
   * @param position - 새 position 모드 ('static' | 'absolute')
   * @param left - 새 left 값 (static: 컬럼 인덱스, absolute: mm)
   * @param top - 새 top 값 (static: 라인 인덱스, absolute: mm)
   * @param width - 새 width 값 (static: 컬럼 스팬 수, absolute: mm)
   * @param height - 새 height 값 (static: 라인 수, absolute: mm)
   */
  applyPositionConversion(
    position: FramePosition,
    left: number,
    top: number,
    width: number,
    height: number,
  ): void {
    this._applyPositionConversion(position, left, top, width, height);
  }

  /**
   * position 변환 시 모든 좌표 필드를 원자적으로 갱신하고 layout()을 한 번만 호출한다.
   *
   * setter를 개별 호출하면 position이 먼저 바뀐 상태에서 left/width가 아직 이전 좌표계 값인
   * 상태로 layout()이 실행되어 columnWidth.slice(-122, ...) 같은 잘못된 인덱스가 발생한다.
   * 이 메서드는 private 필드를 직접 설정한 후 layout()과 scheduleRerenderAffectedTextFrames()를
   * 한 번씩만 호출하여 문제를 방지한다.
   *
   * @param position - 새 position 모드 ('static' | 'absolute')
   * @param left - 새 left 값 (static: 컬럼 인덱스, absolute: mm)
   * @param top - 새 top 값 (static: 라인 인덱스, absolute: mm)
   * @param width - 새 width 값 (static: 컬럼 스팬 수, absolute: mm)
   * @param height - 새 height 값 (static: 라인 수, absolute: mm)
   */
  private _applyPositionConversion(
    position: FramePosition,
    left: number,
    top: number,
    width: number,
    height: number,
  ): void {
    if (position === 'absolute' && this._position === 'static') {
      const parentModel = this.parentModel;
      if (parentModel) {
        const { columnWidth, gaps } = parentModel;
        this._savedColumns = columnWidth.slice(this._left, this._left + this._width);
        this._savedGap = gaps.slice(this._left, this._left + this._width - 1);
      }
    } else if (position === 'static') {
      this._savedColumns = 1;
      this._savedGap = 0;
    }

    this._position = position;
    this._left = left;
    this._top = top;
    this._width = width;
    this._height = height;
    this.layout();
    this.scheduleRerenderAffectedTextFrames();
  }

  // ─── Position Conversion Helpers ───────────────────────────────

  /**
   * static 좌표(컬럼 인덱스, 라인 인덱스)를 absolute 좌표(mm)로 변환한다.
   * width/height는 absWidth/absHeight getter를 통해 mm로 변환한다.
   * engine이 이미 계산한 relLeft/relTop을 재사용하여 parentModel 직접 접근을 제거한다.
   */
  private _staticToAbsoluteCoords(_left: number, _top: number): { left: number; top: number; width: number; height: number } {
    return {
      left: this.relLeft,
      top: this.relTop,
      width: this.absWidth,
      height: this.absHeight,
    };
  }

  /**
   * absolute 좌표(mm)를 static 좌표(컬럼 인덱스, 라인 인덱스)로 변환한다.
   * 컬럼/라인 스냅과 범위 클램핑을 적용한다.
   * parentModel이 필요하다.
   */
  private _absoluteToStaticCoords(left: number, top: number, width: number, height: number): { left: number; top: number; width: number; height: number } {
    const { lineHeight, editableHeight, columnCount } = this.parentModel!;

    const { column: nearestColumn, line: nearestLine } = snapMmToGrid(this.parentModel!, left, top);
    const clampedColumn = Math.max(0, Math.min(columnCount - mmToColumns(this.parentModel!, width), nearestColumn));
    const staticHeight = Math.max(1, Math.round(height / lineHeight));
    // 프레임 top의 최대 위치: 프레임 bottom(top + staticHeight × lineHeight)이
    // 부모 하단(floor(editableHeight / lineHeight) × lineHeight)에 닿도록 계산.
    // absHeight 공식의 (lineHeight − fontSize) 보정은 무시하고 라인 기반으로 계산하여
    // 부모 하단에 정확히 맞춘다. clampStaticToContainer는 (editableTextHeight − fontSize)
    // 기반의 더 타이트한 컨테이너 라인 수를 쓰지만, 이 변환은 position 전환의 시각적
    // 원점 보존이 목적이므로 변환 전 위치를 최대한 보존하는 라인 기반 계산을 쓴다.
    const maxTop = Math.max(0, Math.floor(editableHeight / lineHeight) - staticHeight);
    const clampedLine = Math.max(0, Math.min(maxTop, nearestLine));
    const staticWidth = Math.max(1, mmToColumns(this.parentModel!, width));

    return {
      left: clampedColumn,
      top: clampedLine,
      width: staticWidth,
      height: staticHeight,
    };
  }

  // ─── Public API ─────────────────────────────────────────────

  /**
   * 프레임의 position 모드를 변환한다.
   * static → absolute: 컬럼/라인 단위의 좌표를 mm 단위로 변환하고, column/gap 설정을 보존한다.
   * absolute → static: mm 단위의 좌표를 컬럼/라인 단위로 변환하고, column/gap을 재계산한다.
   *
   * 이 메서드는 드래그 중 문서 영역 밖 이동 시 자동 호출되며, 프로그래밍 방식으로도 사용할 수 있다.
   *
   * @param targetPosition - 변환할 position 모드 ('static' | 'absolute')
   * @throws {Error} parentModel이 없는 경우 (DOM에 연결되지 않았거나 렌더링되지 않은 경우)
   */
  convertPosition(targetPosition: FramePosition): void {
    if (this._position === targetPosition) return;

    const parentModel = this.parentModel;
    if (!parentModel) {
      throw new Error('Cannot convert position: parentModel is not available. Ensure the element is connected and rendered.');
    }

    if (this._position === 'static' && targetPosition === 'absolute') {
      const { left: absLeft, top: absTop, width: absWidth, height: absHeight } = this._staticToAbsoluteCoords(this._left, this._top);
      if (this._crossPage) {
        // 스팬: absWidth는 `_crossPageSpan` 오버라이드가 없을 때 소유 면 폭으로 떨어져
        // 전체 스팬 폭을 잃는다. descriptor 재해석으로 전체 스팬 폭/높이를 직접 얻는다.
        const span = this._convertSpanDescriptor('absolute');
        if (span) {
          this._crossPage = span.crossPage;
          this._applyPositionConversion('absolute', absLeft, absTop, span.spanWidthMm, span.spanHeightMm);
          this._requestDocLayout();
          return;
        }
      }
      this._applyPositionConversion('absolute', absLeft, absTop, absWidth, absHeight);
    } else if (this._position === 'absolute' && targetPosition === 'static') {
      if (this._crossPage) {
        // 스팬: 전체 스팬 폭을 mmToColumns로 환산하면 소유 면 단수보다 커져
        // left가 0으로 클램프되고 width가 과대해진다. 소유 면 잔여 단수를
        // 직접 산출한다(렌더 위치 relLeft/relTop에서 컬럼/라인 스냅).
        // descriptor 변환은 position 변경 전(절대 상태)에 수행한다.
        const span = this._convertSpanDescriptor('static');
        if (span) this._crossPage = span.crossPage;
        const { column: nearestColumn, line: nearestLine } = snapMmToGrid(parentModel, this.relLeft, this.relTop);
        const left = Math.max(0, Math.min(parentModel.columnCount - 1, nearestColumn));
        const width = Math.max(1, parentModel.columnCount - left);
        const height = Math.max(1, Math.round(this._height / parentModel.lineHeight));
        this._applyPositionConversion('static', left, nearestLine, width, height);
        this._requestDocLayout();
      } else {
        const { left: clampedColumn, top: clampedLine, width: staticWidth, height: staticHeight } = this._absoluteToStaticCoords(this._left, this._top, this._width, this._height);
        this._applyPositionConversion('static', clampedColumn, clampedLine, staticWidth, staticHeight);
      }
    }
  }

  /**
   * position 전환 시 스팬 descriptor의 위치 전용 폭 필드(`destWidth` ↔ `destWidthMm`)를 변환하고,
   * descriptor에서 재해석한 **전체 스팬 기하**(폭/높이)를 반환한다.
   *
   * `absWidth`/`absHeight`는 `_crossPageSpan` 오버라이드가 세팅된 상태에서만 전체 스팬 폭을 반환하고,
   * 오버라이드가 없으면(회전 설정 직후 등) 소유 면 폭으로 떨어져 절대 전환 시 스팬이 소유 면 폭으로
   * 줄어든다. 이 메서드는 descriptor를 단일 소스로 `resolveCrossPage`를 재해석해 오버라이드 상태와
   * 무관하게 전체 스팬 폭/높이를 산출한다. 비걸침·걸침 비활성 문서·끝 면 미발견·해석 실패는 null이다.
   *
   * @param targetPosition - 변환 목표 position (`'static'` | `'absolute'`)
   * @returns 변환된 descriptor와 전체 스팬 폭/높이(mm). 대상이 아니면 `null`.
   */
  private _convertSpanDescriptor(targetPosition: FramePosition): { crossPage: CrossPageDescriptor; spanWidthMm: number; spanHeightMm: number } | null {
    if (!this._crossPage) return null;
    const doc = findHostDocument(this) as (HTMLElement & { engine?: DocumentEngine; crossPageSpan?: boolean }) | null;
    const engine = doc?.engine;
    if (!engine || doc?.crossPageSpan !== true) return null;
    const ownerPageEl = this.closest('x-layout-page') as LayoutPageElement | null;
    if (!ownerPageEl) return null;
    const docMeta = {
      width: engine.data.width,
      height: engine.data.height,
      spread: engine.data.spreadPages,
      ...(engine.data.slotMode !== undefined && { slotMode: engine.data.slotMode }),
      paragraphStyle: engine.data.paragraphStyle ?? {},
      textStyle: engine.data.textStyle ?? {},
    };
    const pagesData = engine.pageEngines.map(pe => pe.data);
    const table = buildRowTable(docMeta, pagesData);
    // 소유 면 엔트리는 id 단일 소스로 찾는다 — 요소 id는 ensureIdsDeep 이후 안정적이며,
    // raw pageNumber는 auto 페이지에서 undefined여서 숫자 폴백이 소유 면을 놓친다.
    const entries = [...table.values()];
    const ownerEntry = entries.find(e => e.pageData.id !== undefined && e.pageData.id === ownerPageEl.id);
    if (!ownerEntry) return null;
    const rowPages = rowPagesOf(table, ownerEntry.pageNumber);
    const crossPage = convertSpanDescriptor(rowPages, ownerEntry.pageNumber, this._crossPage, targetPosition === 'absolute' ? 'absolute' : 'static');
    if (!crossPage) return null;
    const frameData: FrameData = {
      type: 'frame',
      id: this.id || undefined,
      position: this._position,
      left: this._left,
      top: this._top,
      width: this._width,
      height: this._height,
      paddingLeft: this.paddingLeft,
      paddingTop: this.paddingTop,
      crossPage: this._crossPage,
    };
    const resolution = resolveCrossPage(docMeta, pagesData, ownerEntry.pageIndex, frameData);
    if (!resolution) return null;
    return { crossPage, spanWidthMm: resolution.spanWidthMm, spanHeightMm: resolution.renderRect.height };
  }

  /** 걸침 재해석이 필요한 문서를 재레이아웃한다 (스팬 descriptor 변경 반영). */
  private _requestDocLayout(): void {
    const doc = findHostDocument(this) as (HTMLElement & { layout?: () => void }) | null;
    doc?.layout?.();
  }

  /**
   * 영향받는 단락 요소를 즉시 다시 렌더링한다. (외부 API용)
   */
  /**
   * 스레드 프레임의 용량(폭/높이/패딩) 변경 시 뒤쪽 스레드 체인 재배치를 예약한다.
   *
   * 리사이즈(진행 중·완료)로 프레임 용량이 바뀌면 이 프레임의 `overflowContentFrom`
   * (tail)이 변하고, 뒤쪽 프레임의 `contentFrom` 연쇄가 추종해야 한다. 단순
   * `scheduleRerenderAffectedTextFrames()`는 이 프레임·오버랩 형제의 재렌더만
   * 수행하고 스레드 재배치(`relayoutThreads`)를 트리거하지 않으므로, 별도로
   * 예약한다. writeback은 리사이즈 시 story 내용이 불변이라 무해(참조 동일 —
   * no-op)하고, `requestThreadRelayout`이 마이크로태스크로 통합되어 연속 리사이즈의
   * 재배치를 한 번으로 묶는다.
   *
   * @returns 없음
   */
  private _requestThreadRelayoutOnCapacityChange(): void {
    const content = this.contentElement;
    if (content instanceof LayoutTextFrameElement) {
      if (!content.engine?.isThreadtextFrame) return;
      const pageEl = this._findPageElement();
      pageEl?.requestThreadRelayout(content.id, true);
      return;
    }
    if (content instanceof LayoutTableElement) {
      const manager = this.editManager;
      const state = manager?.getTableThreadState(this);
      if (manager && state && state.totalFrames > 1) {
        manager.syncTableStoryFragment(content);
      }
    }
  }

  private scheduleRerenderAffectedTextFrames(): void {
    if (this._rerenderScheduled) return;
    this._rerenderScheduled = true;
    queueMicrotask(() => {
      this._rerenderScheduled = false;
      const affected = this.collectAffectedTextFrames();
      this._renderAffectedTextFrames(affected);
    });
  }

  /**
   * 드래그/리사이즈 시작. 추적 Set를 초기화하고 시작 시점 영향 문단을 선제 누적한다.
   * `LayoutEditController`가 드래그/리사이즈 시작 시 호출한다.
   */
  startDragTracking(options?: DragTrackingOptions): void {
    this._dragAffectedTextFrames = this.collectAffectedTextFrames();
    this._externalDragRerender = options?.externalRerender === true;
  }

  /**
   * 드래그/리사이즈 종료. 보류된 rAF 취소 후 현재 위치의 영향 문단까지 합쳐 모든 누적 단락을 즉시 갱신한다.
   * `LayoutEditController`가 드래그/리사이즈 종료 시 호출한다.
   */
  flushDragRerender(): void {
    if (this._dragRafId !== null) {
      cancelAnimationFrame(this._dragRafId);
      this._dragRafId = null;
    }
    this._externalDragRerender = false;
    this.layout();
    if (this._dragAffectedTextFrames) {
      for (const p of this.collectAffectedTextFrames()) {
        this._dragAffectedTextFrames.add(p);
      }
      this._renderAffectedTextFrames(this._dragAffectedTextFrames);
    }
    this._dragAffectedTextFrames = null;
  }

  /** 드래그/리사이즈 중 영향 문단을 누적한다 — `flushDragRerender()`에서 최종 재렌더한다. */
  accumulateAffectedTextFrames(frames: ReadonlySet<LayoutTextFrameElement>): void {
    if (this._dragAffectedTextFrames === null) return;
    for (const p of frames) this._dragAffectedTextFrames.add(p);
  }

  /** 드래그/리사이즈 중 누적된 영향 문단 전체 (null이면 추적 중이 아님). */
  get accumulatedAffectedTextFrames(): ReadonlySet<LayoutTextFrameElement> | null {
    return this._dragAffectedTextFrames;
  }

  /** 기하 setter 공통 재렌더 예약 — `_externalDragRerender`이면 예약을 생략한다. */
  private _scheduleRerenderAfterGeometryChange(): void {
    if (this._externalDragRerender) {
      // 컨트롤러 단일 rAF가 동기 재렌더를 수행하므로 중복 rAF/마이크로태스크 예약 생략
    } else if (this._dragAffectedTextFrames !== null) {
      this._scheduleDragRerender();
    } else {
      this.scheduleRerenderAffectedTextFrames();
    }
  }

  /**
   * 드래그/리사이즈 중 영향받는 단락을 rAF로 배치하여 갱신한다.
   * 동일 rAF 프레임 내 여러 setter 호출을 1회 갱신으로 배치한다.
   */
  private _scheduleDragRerender(): void {
    if (this._dragRafId === null) {
      this._dragRafId = requestAnimationFrame(() => {
        this._dragRafId = null;
        this.layout();
        const current = this.collectAffectedTextFrames();
        if (this._dragAffectedTextFrames) {
          for (const p of current) this._dragAffectedTextFrames.add(p);
          // 드래그 중: diff 렌더링 경로로 전체 재생성 회피
          this._renderAffectedTextFrames(this._dragAffectedTextFrames, true);
        }
      });
    }
  }

  /**
   * 영향받는 단락 요소 집합을 수집한다.
   * 자식 프레임를 재귀적으로 탐색하여 모든 단락 요소를 찾는다.
   *
   * **최적화**: 형제 frame의 자식 단락은 모두 수집하는 대신, 현재 frame의 사각형과
   * 실제로 교차하는 형제 frame의 자식 단락만 수집한다. 이를 통해 매 setter 호출마다
   * (drag/resize 중 rAF 콜백마다) 발생하던 형제 전체 순회 비용을 줄인다.
   * frame 자체의 자식 단락은 항상 수집한다 (frame 내부 텍스트가 frame의 새 위치에
   * 맞춰 재배치되어야 함).
   */
  collectAffectedTextFrames(): Set<LayoutTextFrameElement> {
    const affected = new Set<LayoutTextFrameElement>();

    for (const item of this.items) {
      this._collectTextFrames(item, affected);
    }

    const tableChild = Array.from(this.children).find(
      (c): c is LayoutTableElement => c instanceof LayoutTableElement,
    );
    if (tableChild) {
      this._collectTextFrames(tableChild, affected);
    }

    if (this.parentElement) {
      for (const sibling of this.parentElement.items) {
        if (sibling === this) continue;
        if (!(sibling instanceof LayoutFrameElement)) {
          this._collectTextFrames(sibling, affected);
          continue;
        }
        if (checkTextWrapMm(sibling, this)) {
          this._collectTextFrames(sibling, affected);
        }
      }
    }

    return affected;
  }

  /**
   * 수집된 단락 요소들을 다시 렌더링한다.
   *
   * @param affected - 영향받는 단락 집합
   * @param isDrag - `true`이면 드래그/리사이즈 중임. `_perfStructureChanged`를
   *   설정하지 않고 `renderForDrag()`로 diff 렌더링 경로를 타서 전체 재생성을 피한다.
   *   `false`(기본)이면 `markStructureChangedAndFlushRender()`로 전체 재생성 경로를 탄다.
   */
  private _renderAffectedTextFrames(affected: Set<LayoutTextFrameElement>, isDrag: boolean = false): void {
    for (const p of affected) {
      if (p.isConnected) {
        if (isDrag) {
          p.renderForDrag();
        } else {
          p.markStructureChangedAndFlushRender();
        }
      }
    }
  }

  /**
   * 오버랩 관계 단락 재렌더링 예약. 이미지 textWrapOffset/zIndex 변경 시 호출.
   * @see scheduleRerenderAffectedTextFrames
   */
  requestRerenderAffectedTextFrames(): void {
    this.scheduleRerenderAffectedTextFrames();
  }

  /** 요소 트리를 재귀적으로 탐색하여 모든 단락 요소를 수집한다. */
  private _collectTextFrames(
    element: LayoutFrameElement | LayoutTextFrameElement | LayoutImageElement | LayoutTableElement,
    set: Set<LayoutTextFrameElement>
  ): void {
    if (element.type === 'text-frame') {
      set.add(element as LayoutTextFrameElement);
      return;
    }
    if (element.type === 'frame') {
      for (const child of (element as LayoutFrameElement).items) {
        this._collectTextFrames(child, set);
      }
      return;
    }
    if (element.type === 'table') {
      for (const tr of (element as LayoutTableElement).items) {
        for (const td of tr.items) {
          for (const frame of td.items) {
            this._collectTextFrames(frame, set);
          }
        }
      }
    }
  }

}
customElements.define('x-layout-frame', LayoutFrameElement);