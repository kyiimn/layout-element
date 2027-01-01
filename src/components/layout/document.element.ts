import { PARKED_PAGE_ATTR, SPREAD_BACKDROP_ATTR, SPREAD_BACKDROP_BOX_SHADOW, SPREAD_ROW_GAP_MM, BLEED_GUIDE_CUT_BORDER, Z_INDEX_THREAD_CONNECTOR } from "@/constants";
import { arrowPoints, resolveThreadConnectorChain } from "@/utils/thread-connector";
import { DocumentData, PageData, ParagraphStyle, TextStyle, StoryData, TableStoryData, TableData, NamedStyles, CMYKColorSet, ListDefinition, MixedInkGroupDef, InkManagerConfig } from "@/types";
import { normalizeDocumentData } from "@/engine";
import { isPositiveFiniteNumber } from "@/engine/color-resolver";

import type { BookDocumentRuntimeContext, MasterPageData, PageVariableContext } from "@/types";
import type { DataRecord } from "@/types/layout/data-merge.type";
import { LayoutPageElement, FontLoaderSingletonAdapter, ColorRegistrySingletonAdapter } from "./page.element";
import { LayoutTextFrameElement } from "./text-frame.element";
import type { LayoutFrameElement } from "./frame.element";
import { EditManager } from "@/edit/edit-manager";
import type { EditManagerHost } from "@/edit/edit-manager-host";
import { DocumentEngine, PageEngine, FrameEngine, TableEngine, pairGutterMm, resolvePageEffectiveNumbers, dataRecordsEqual, pageSpreadRowOf, positionalRowOf } from "@/engine";
import type { FontLoaderEngine, ColorRegistryEngine } from "@/engine";
import { collectStoryFrameIds } from "@/engine";
import { FontLoader } from "@/resource/font-loader";
import { ColorRegistry } from "@/resource/color-registry";
import { flushThreadRelayout, syncThreadtextFramesToDom, hasUnsyncedThreadtextFrames, type StoryRelayoutContext } from "@/utils/thread-relayout-coordinator";
import { releaseThreadFrames } from "@/utils/release-thread-frames";
import { resolveProgressiveOptions, progressiveIdleYield, type ProgressiveLayoutResolvedOptions } from "@/utils/progressive-layout";
import type { PageMountManager } from "@/utils/page-mount-manager";
import { measurePpm } from "@/utils/measure-ppm";

const HOST_STYLE_ID = '__layout_host_style__';

/** 문서 배열 순서 페이지 엔트리 — `_collectPageEntries` 반환형 (마운트 + parked). */
type CollectedPageEntry = {
  id: string;
  pageNumber: number | undefined;
  element: LayoutPageElement;
  parked: boolean;
};

/** 스프레드(행) 종이 블럭 경계 — trim에 bleed padding을 더한 값 (문서 좌표 mm). */
type SpreadBackdropBounds = {
  left: number;
  top: number;
  width: number;
  height: number;
  bleedTop: number;
  bleedRight: number;
  bleedBottom: number;
  bleedLeft: number;
};

/**
 * 문서 루트 요소. `<x-layout-document>` 커스텀 엘리먼트.
 *
 * Phase B(페이지 모델)의 최상위 계층이다. 문서는 페이지 배열과 스레드 정의,
 * 전역 기본 스타일을 소유한다:
 * ```
 * <x-layout-document>          ← 문서 (EditManager·스레드·park 소유)
 *   <x-layout-page id="p1">    ← 페이지 (그리드·프레임·가이드·엔진 스코프)
 *     <x-layout-frame> ...
 *   <x-layout-page id="p2">
 * ```
 *
 * - **EditManager는 문서당 1개** — 선택·포커스·모드가 페이지를 가로지른다.
 *   페이지·프레임·문단의 `editManager` getter는 부모 체인을 타고 이 요소에
 *   도달한다 (table/tr/td 패턴과 동일).
 * - **스레드는 문서 소유** — 체인이 페이지를 가로지르므로 `DocumentEngine`이
 *   `StoryEngine` 조정·story writeback·범위-증명 스킵을 소유한다. 페이지
 *   요소의 thread 요청은 이 요소로 위임된다.
 * - **보관(park) 단위는 페이지** — `parkPage()`가 `<x-layout-page>`를
 *   플레이스홀더로 교체하고 보관한다 (가상화 단위 승격).
 * - 페이지 엔진은 각 페이지 요소가 소유하며, 문서 엔진은 `adoptPageEngines()`
   으로 편입한다 (엔진 복제 방지 — 단일 소스 유지).
 */
export class LayoutDocumentElement extends HTMLElement implements EditManagerHost {
  private _shadowRoot: ShadowRoot;
  private _engine?: DocumentEngine;
  private _ppm: number = 0;

  /** 이전 레이아웃의 걸침 프레임 id — 스팬 해제 프레임의 DOM 복원에 사용한다. */
  private _spanFrameIds = new Set<string>();

  /** 가상화 마운트 매니저 (§8.4) — 걸침 소유 면 pin resolver를 주입한다. */
  private _mountManager: PageMountManager | null = null;

  private _rebuildingChildren = false;
  private _pendingData: DocumentData | null = null;

  /**
   * 가상화로 DOM에서 분리된 페이지 보관소 (G1 방어).
   *
   * `parkPage()`가 페이지 요소를 `PARKED_PAGE_ATTR` 플레이스홀더로 교체하고
   * 요소+스냅샷 데이터를 여기에 보관한다. 보관된 페이지는 `data` setter의
   * DOM 재생성 대상에서 제외되지만, `_collectPagesData()`가 엔진에 보관
   * 스냅샷을 합류시켜 스레딩·printPostData는 완결을 유지한다.
   */
  private _parkedPages = new Map<string, { element: LayoutPageElement }>();

  private _visibleGuide: boolean;
  private _bleedGuideVisible: boolean;

  /**
   * 문서 기준 기하 (용지 너비·높이·컬럼·간격, mm).
   *
   * 개별 페이지의 실제 크기가 아니라 문서 전체의 기준점이다. 페이지는 각자
   * 다른 사이즈를 가질 수 있으나, 새 페이지 추가 시 이 값이 기본값이 된다
   * (`appendChildData`의 생략 필드 보충).
   */
  private _width: number = 0;
  private _height: number = 0;
  private _columns: number | number[] = 1;
  private _gap: number | number[] = 0;
  private _paddingTop: number = 0;
  private _paddingRight: number = 0;
  private _paddingBottom: number = 0;
  private _paddingLeft: number = 0;
  /** 문서 기준 재단 여백 4면 (mm) — 새 페이지 추가 시 기본값. */
  private _bleedTop: number = 0;
  private _bleedRight: number = 0;
  private _bleedBottom: number = 0;
  private _bleedLeft: number = 0;
  /** 출력 모드 단일 소스 (`'pages'` 기본). `undefined`면 키를 방출하지 않는다 (T10). */
  private _outputMode: 'pages' | 'spreads' | undefined = undefined;
  private _pageStart: 'left' | 'right' = 'right';
  /** 슬롯 단일 소스 선택 — 기본 'page-number'(번호 홀짝), 'positional'(마스터 투영). */
  private _slotMode: 'page-number' | 'positional' = 'page-number';
  private _spreadPages: number = 1;

  /** 스프레드(행) 종이 블럭 경계 스냅샷 — `bleedGuideVisible` 토글 시 재동기화용. */
  private _spreadBackdrops: ReadonlyMap<number, SpreadBackdropBounds> = new Map();

  private _paragraphStyle: ParagraphStyle = {};
  private _textStyle: TextStyle = {};
  private _styleName: string | undefined = undefined;

  /** 명명 스타일 레지스트리 (문서 임베드). `data` 세터에서 설정되어 엔진에 전달된다. */
  private _styles?: NamedStyles;

  /** CMYK/별색 색상 스냅샷 (문서 임베드). `data` 세터에서 설정되어 엔진에 전달된다. */
  private _colors?: CMYKColorSet;

  /** Mixed Ink Group 정의 목록 (omit-when-empty). */
  private _mixedInkGroups?: MixedInkGroupDef[];

  /** 문서 레벨 Ink Manager 설정 (omit-when-undefined). */
  private _inkManager?: InkManagerConfig;

  /**
   * 문서 레벨 Ink Manager 설정을 읽기 전용으로 노출한다.
   *
   * @returns 현재 문서의 Ink Manager 설정 또는 `undefined`
   * @throws 없음
   */
  get inkManager(): InkManagerConfig | undefined {
    return this._inkManager;
  }

  /** 명명된 목록 정의 레지스트리 (InDesign Define Lists 대응). `data` 세터에서 설정되어 엔진에 전달된다. */
  private _lists?: ListDefinition[];

  /** 스레딩 정의 (옵셔널). `data` 세터에서 설정되어 엔진에 전달된다. */
  private _threads?: StoryData[];

  /** 다중 페이지 표 스레딩 정의 (옵셔널). `data` 세터 / `tableStories` 세터에서 설정된다. */
  private _tableStories?: TableStoryData[];

  /** 마스터 페이지 레지스트리 및 기본 마스터 ID (omit-when-*) */
  private _masters?: MasterPageData[];
  private _defaultMasterId?: string;
  /** 마스터 편집 뷰 전용 동적 변수 문맥 오버라이드 (직렬화 제외) */
  private _masterVariableContext?: PageVariableContext;
  private _dataRecordContext?: DataRecord;
  /** 북 런타임 컨텍스트 (런타임 전용 — 문서 데이터에 저장되지 않는다). */
  private _bookContext?: BookDocumentRuntimeContext;
  /** 장문 기능 문서 필드 (_engine 미생성 시 _rawData 폴백용) */
  private _longDocData: Pick<
    DocumentData,
    | 'textAnchors'
    | 'crossReferences'
    | 'crossReferenceFormats'
    | 'tocStyles'
    | 'tocInstances'
    | 'indexTopics'
    | 'indexMarkers'
    | 'indexOptions'
    | 'indexSortMode'
    | 'footnotes'
    | 'footnoteOptions'
    | 'endnotes'
    | 'endnoteOptions'
  > = {};

  /** 스레드 체인 재배치 예약 소스(편집 프레임 id) 집합. 마이크로태스크에서 소비. */
  private _threadRelayoutSources: Set<string> | null = null;
  private _threadRelayoutFlushing = false;
  /** 예약된 flush 중 force(지오메트리 변경) 요청 여부 — 소스와 함께 이월된다. */
  private _threadRelayoutForce = false;
  /** 표시/숨김 토글처럼 소스 프레임도 재렌더해야 하는 요청인지. */
  private _threadRelayoutRenderSources = false;

  /** 자기 layout() 진행 중 페이지의 조기 thread 확정 요청을 흡수한다. */
  private _suppressThreadConfirm = false;

  /** ③′ 시분할 표시 패스 옵션 — `progressive` 프로퍼티 값 (undefined/false → 동기 경로). */
  private _progressive?: boolean;
  private _progressiveOptions: ProgressiveLayoutResolvedOptions = resolveProgressiveOptions(undefined);

  /** 다중 면 걸침 피처 플래그 (기본 OFF) — `DocumentEngine` 게이트로 전달된다. */
  private _crossPageSpan = false;

  /**
   * 문서 `data` 세터 reconcile 중 페이지의 조기 표시 패스를 억제하는 플래그.
   * 세터 진입에서 인상되어 세터 반환 시점(동기 범위)에 해제된다 — 비동기 청크 펌프와 겹치지 않는다.
   */
  private _deferDisplayPass = false;

  /** 시분할 표시 대상 페이지 id 대기열 (삽입 순서 보존). */
  private _displayPassQueue = new Set<string>();

  /** 시분할 펌프 단일 비행 가드 — 동시 펌프 2개로 이중 렌더를 막는다. */
  private _displayPassActive = false;

  /**
   * 문서 소유 리소스 어댑터 (fontLoader/colorRegistry — 문서에서 관리).
   *
   * 싱글톤 래퍼이므로 기능적으로 동일하나, 소유권은 문서에 있다.
   * 문서 아래 페이지는 생성 시 이 인스턴스를 재사용한다.
   */
  private _fontLoaderAdapter?: FontLoaderSingletonAdapter;
  private _colorRegistryAdapter?: ColorRegistrySingletonAdapter;

  /** 문서 관리 리소스 어댑터. 페이지 요소가 부모 문서를 통해 소비한다. */
  get resources(): { fontLoader: FontLoaderEngine; colorRegistry: ColorRegistryEngine } {
    if (!this._fontLoaderAdapter) {
      this._fontLoaderAdapter = new FontLoaderSingletonAdapter(FontLoader.getInstance());
    }
    if (!this._colorRegistryAdapter) {
      this._colorRegistryAdapter = new ColorRegistrySingletonAdapter(ColorRegistry.getInstance());
    }
    return { fontLoader: this._fontLoaderAdapter, colorRegistry: this._colorRegistryAdapter };
  }

  /**
   * 이 문서 요소 전용 EditManager 인스턴스.
   *
   * constructor에서 생성되어 요소 생명주기 내내 존재한다.
   * 하위 page/frame/textFrame 요소들은 parent 체인을 통해 이 인스턴스에 접근한다.
   */
  private _editManager: EditManager;

  /** 문서 레벨 스레드 연결선 오버레이(SVG) — 크로스페이지 연속선용. */
  private _documentThreadConnectorEl: SVGSVGElement | null = null;

  /** 연결선 표시를 위해 pin된 페이지 id 집합 (선택 프레임의 이전/다음 프레임 페이지). */
  private _threadConnectorPinnedIds: Set<string> = new Set();
  /** 포커스 이동 중 선행 리스너(_syncThreadConnectorPins 등)의 동기 언마운트를 방지하기 위한 포커스 면 pin. */
  private _focusedPagePinId: string | null = null;
  /** 선택된 레이아웃 요소(`editManager.selectedLayouts`)가 속한 페이지 pin 집합. */
  private _selectedLayoutPinnedIds: Set<string> = new Set();

  /** 문서 요소 전용 EditManager 인스턴스 */
  get editManager(): EditManager { return this._editManager; }

  /**
   * 이 문서 요소에 연결된 DocumentEngine 인스턴스를 반환한다.
   *
   * @returns DocumentEngine 인스턴스. 연결 전이면 undefined.
   */
  get engine(): DocumentEngine | undefined { return this._engine; }

  /**
   * 데이터 병합 미리보기용 활성 레코드 (트랜지언트 — 문서 데이터에 저장되지 않는다).
   *
   * 설정되면 엔진에 전달한 뒤 재조판·재렌더해 모든 데이터 필드가 이 레코드의 값으로
   * 표시되고, `undefined`면 자리표시자(`«필드명»`)로 복원된다. 이전 값과 같으면 재조판하지 않는다.
   *
   * @param record - 활성 레코드. `undefined`면 미리보기 해제
   * @returns 현재 설정된 활성 레코드 (없으면 `undefined`)
   */
  get dataRecordContext(): DataRecord | undefined { return this._dataRecordContext; }
  set dataRecordContext(record: DataRecord | undefined) {
    if (dataRecordsEqual(this._dataRecordContext, record)) return;
    this._dataRecordContext = record;
    if (this._engine) {
      this._engine.dataRecordContext = record;
      this.layout();
      void this.render();
    }
  }

  /**
   * 북 런타임 컨텍스트 (페이지 번호·전체 쪽수·챕터 번호·명명 목록 시드).
   * 화면 렌더링과 PDF 추출이 동일한 문맥을 소비한다.
   */
  get bookContext(): BookDocumentRuntimeContext | undefined { return this._bookContext; }
  set bookContext(ctx: BookDocumentRuntimeContext | undefined) {
    this._bookContext = ctx;
    if (this._engine) {
      this._engine.setBookContext(ctx);
      this.layout();
      void this.render();
    }
  }

  /** 측정된 pixels-per-mm (표시 전용) */
  get ppm(): number { return this._ppm; }

  constructor() {
    super();
    this._shadowRoot = this.attachShadow({ mode: "open" });
    this._visibleGuide = true;
    this._bleedGuideVisible = false;
    // EditManagerHost 계약 구현 선언 — 페이지 위장 캐스팅 제거 (E-1).
    this._editManager = new EditManager(this);
  }

  connectedCallback() {
    this._measurePpm();
    this.addEventListener('mousedown', this._onPlaceGunMouseDown);
    window.addEventListener('keydown', this._onWindowKeyDown, true);
    this.layout();
    this.render();
  }

  disconnectedCallback() {
    this.removeEventListener('mousedown', this._onPlaceGunMouseDown);
    window.removeEventListener('keydown', this._onWindowKeyDown, true);
    this._editManager.reset();
  }

  private _onWindowKeyDown = (event: KeyboardEvent): void => {
    const path = event.composedPath();
    const inTable = path.some((el) => el instanceof HTMLElement && el.closest('x-layout-table'));
    const hasSelectedFrameInTd = this._editManager.selectedLayouts.some(frame =>
      frame instanceof HTMLElement && frame.closest('x-layout-td')
    );

    if (event.key === 'F5') {
      if (this._editManager.layoutEditMode && (inTable || hasSelectedFrameInTd)) {
        event.preventDefault();
      }
    }
    if (event.key === 'Tab') {
      const active = document.activeElement;
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLButtonElement || active instanceof HTMLSelectElement) {
        return;
      }
      const target = event.composedPath()[0];
      if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
        return;
      }
      const handled = this._editManager.navigateByTab(event.shiftKey);
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
  };

  /**
   * Place Gun 활성 상태일 때 문서 빈 공간 mousedown을 EditManager에 위임한다.
   */
  private _onPlaceGunMouseDown = (event: MouseEvent): void => {
    const manager = this._editManager;
    if (!manager.placeGunActive) return;
    const nextItem = manager.placeGunItems[0];
    if (!nextItem) return;

    const pathPage = event.composedPath().find(
      (el): el is LayoutPageElement => el instanceof HTMLElement && el.localName === 'x-layout-page',
    );
    const targetPage = pathPage ?? manager.resolvePageAtPoint(event.clientX, event.clientY);

    if (nextItem.contentType === 'element') {
      manager.handlePlaceGunDocumentMouseDown(
        targetPage ?? (this as unknown as LayoutPageElement),
        event,
      );
      return;
    }

    if ((nextItem.contentType === 'text' || nextItem.contentType === 'image') && targetPage) {
      manager.handlePlaceGunDocumentMouseDown(targetPage, event);
    }
  };

  private _measurePpm(): void {
    if (this._ppm > 0) return;
    this._ppm = measurePpm('LayoutDocumentElement');
  }

  /**
   * 구조 계산: DocumentEngine 데이터 할당 및 엔진 생성/갱신.
   * 내부 전용. `layout()`에서만 호출된다.
   *
   * 문서 레벨 geometry는 "새 페이지 추가 시 기본값" 계약을 가진다. 특히
   * padding 4면은 이 화이트리스트에서 빠지면 `engine.extractData`(= `data`
   * getter)에서 사라져 저장 시 유실되고, 이후 페이지 추가 기본값이 0이 된다.
   * `_rawData()`와 동일하게 반드시 포함한다.
   */
  private _layoutStructure() {
    if (!this.isConnected) return null;

    this._measurePpm();

    const activeTableStories = this._engine ? this._engine.data.tableStories : this._tableStories;
    // 장문 레지스트리(각주·미주·목차·색인·상호참조 등) — 엔진이 있으면 **엔진을
    // 단일 소스로** 읽는다(`tableStories`와 동일 계약). 요소 스냅샷(`_longDocData`)
    //은 엔진 미생성 폴백일 뿐이고, 노트 본문 커밋(`updateFootnoteContent` →
    // `engine.updateFootnoteBody`)은 **엔진만** 갱신하므로 문서 재조판이 스냅샷을
    // 그대로 퍼 올리면 커밋 본문이 revert된다 — 엔터 직후의 빈 라인·라인 앞
    // 타이핑이 본문과 함께 유실되고 커서 슬롯도 소실된다(실측: docEl.layout 후
    // content "첫째줄\n\n둘째줄" → "첫째줄\n둘째줄"). 커밋이 살아있는 문서
    // 데이터는 엔진에서 와야 한다(AGENTS Engine-First).
    const liveLongDoc: DocumentData = (this._engine !== undefined
      ? this._engine.data
      : this._longDocData) as DocumentData;
    const longDocData = {
      ...(liveLongDoc.textAnchors !== undefined && { textAnchors: liveLongDoc.textAnchors }),
      ...(liveLongDoc.crossReferences !== undefined && { crossReferences: liveLongDoc.crossReferences }),
      ...(liveLongDoc.crossReferenceFormats !== undefined && { crossReferenceFormats: liveLongDoc.crossReferenceFormats }),
      ...(liveLongDoc.tocStyles !== undefined && { tocStyles: liveLongDoc.tocStyles }),
      ...(liveLongDoc.tocInstances !== undefined && { tocInstances: liveLongDoc.tocInstances }),
      ...(liveLongDoc.indexTopics !== undefined && { indexTopics: liveLongDoc.indexTopics }),
      ...(liveLongDoc.indexMarkers !== undefined && { indexMarkers: liveLongDoc.indexMarkers }),
      ...(liveLongDoc.indexOptions !== undefined && { indexOptions: liveLongDoc.indexOptions }),
      ...(liveLongDoc.indexSortMode !== undefined && { indexSortMode: liveLongDoc.indexSortMode }),
      ...(liveLongDoc.footnotes !== undefined && { footnotes: liveLongDoc.footnotes }),
      ...(liveLongDoc.footnoteOptions !== undefined && { footnoteOptions: liveLongDoc.footnoteOptions }),
      ...(liveLongDoc.endnotes !== undefined && { endnotes: liveLongDoc.endnotes }),
      ...(liveLongDoc.endnoteOptions !== undefined && { endnoteOptions: liveLongDoc.endnoteOptions }),
    };
    const docData = normalizeDocumentData({
      ...(this.id && { id: this.id }),
      pages: this._collectPagesData(),
      ...(this._threads !== undefined && { stories: this._threads }),
      ...(activeTableStories && activeTableStories.length > 0 && { tableStories: activeTableStories }),
      ...longDocData,
      paragraphStyle: this._paragraphStyle,
      textStyle: this._textStyle,
      ...(this._styles !== undefined && this._styles.length > 0 && { styles: this._styles }),
      ...(this._colors !== undefined && Object.keys(this._colors).length > 0 && { colors: this._colors }),
      ...(this._mixedInkGroups !== undefined && this._mixedInkGroups.length > 0 && { mixedInkGroups: this._mixedInkGroups }),
      ...(this._inkManager !== undefined && { inkManager: this._inkManager }),
      ...(this._lists !== undefined && this._lists.length > 0 && { lists: this._lists }),
      width: this._width,
      height: this._height,
      columns: this._columns,
      gap: this._gap,
      paddingTop: this._paddingTop,
      paddingRight: this._paddingRight,
      paddingBottom: this._paddingBottom,
      paddingLeft: this._paddingLeft,
      pageStart: this._pageStart,
      spreadPages: this._spreadPages,
      ...(this._slotMode === 'positional' && { slotMode: 'positional' as const }),
      ...(this._outputMode !== undefined && { outputMode: this._outputMode }),
      ...(isPositiveFiniteNumber(this._bleedTop) && { bleedTop: this._bleedTop }),
      ...(isPositiveFiniteNumber(this._bleedRight) && { bleedRight: this._bleedRight }),
      ...(isPositiveFiniteNumber(this._bleedBottom) && { bleedBottom: this._bleedBottom }),
      ...(isPositiveFiniteNumber(this._bleedLeft) && { bleedLeft: this._bleedLeft }),
      ...(this._masters && this._masters.length > 0 && { masters: this._masters }),
      ...(this._defaultMasterId !== undefined && { defaultMasterId: this._defaultMasterId }),
    });

    if (!this._engine) {
      const res = this.resources;
      this._engine = DocumentEngine.create(
        docData,
        res.fontLoader,
        res.colorRegistry,
        this._ppm,
      );
      this._engine.masterVariableContext = this._masterVariableContext;
      this._engine.dataRecordContext = this._dataRecordContext;
      this._engine.setBookContext(this._bookContext);
      this._engine.crossPageSpan = this._crossPageSpan;
      this._engine.viewGutterEnabled = true;
    } else {
      const existingLockups = this._engine.lockups;
      this._engine.data = docData;
      this._engine.masterVariableContext = this._masterVariableContext;
      this._engine.dataRecordContext = this._dataRecordContext;
      this._engine.setBookContext(this._bookContext);
      this._engine.ppm = this._ppm;
      // 페이지 엔진은 아직 이번 사이클에 편입되기 전이므로 검증하지 않고 보존만 한다.
      // 검증은 `layout()`에서 `adoptPageEngines` 이후에 수행한다 — stale
      // `_pageEngines` 기준으로 prune하면 새 페이지의 lockup이 증발하고 삭제된
      // 페이지의 고아 lockup이 잔류한다.
      if (existingLockups.length > 0) this._engine.setLockups(existingLockups, false);
    }

    return this;
  }

  /**
   * 레이아웃 오케스트레이터. 페이지 자가 배치 → 엔진 편입 → 스레드 체인 순서.
   *
   * 페이지 루프는 변경이 없는 페이지의 재구축을 생략한다 — 페이지가 소유하는
   * `_structureDirty`(데이터 주입·프로퍼티 변경·자식 증감) 또는 엔진 dirty
   * (개별 setter pending)가 있을 때만 `page.layout()`을 실행한다 (감사 결함 3).
   * `_layoutPageOrder`·`adoptPageEngines`·스레드 패스는 전 페이지 대상이라
   * 무조건 실행한다.
   */
  layout() {
    if (!this.isConnected) return null;

    this._suppressThreadConfirm = true;
    try {
      this._layoutStructure();
      this._applyStyle();
      for (const page of this.items) {
        if (page._structureDirty || page.engine?.dirty || !page.engine) {
          page.layout();
        }
      }
      this._layoutPageOrder();
      // 전 페이지(마운트 + park)의 엔진을 편입한다 — `this.items`는 마운트된
      // 페이지만 반환하므로(park된 페이지는 placeholder로 대체됨) items-only로
      // 편입하면 `_pageEngines`(= extractData.pages)가 마운트 페이지로 축소되어,
      // 이후 `data` 재주입(스프레드 변경·undo·저장) 시 park된 페이지가 데이터에서
      // 소실된다. "Never revert to items-only assembly" 계약(AGENTS.md DOM
      // Virtualization) — 문서 순서(`_collectPageEntries()` 수집기)에 `resolvePageEffectiveNumbers`를
      // 적용한 유효 번호 오름차순(수집 인덱스 tie-break)으로 합류시킨다.
      const entries = this._collectPageEntries();
      const effective = resolvePageEffectiveNumbers(
        entries.map(e => ({ id: e.id, ...(e.pageNumber !== undefined && { pageNumber: e.pageNumber }) })),
      );
      const sortedEntries = entries
        .map((e, i) => ({ e, i }))
        .sort((a, b) => ((effective[a.i] ?? 0) - (effective[b.i] ?? 0)) || (a.i - b.i))
        .map(x => x.e);
      this._engine?.adoptPageEngines(
        sortedEntries.map(e => e.element.engine).filter((e): e is PageEngine => e !== undefined),
      );
      // 편입된 페이지 엔진 트리 기준으로 lockup 레지스트리를 재검증한다 —
      // 새 페이지 lockup 유지 + 삭제 페이지 고아 lockup prune.
      if (this._engine && this._engine.lockups.length > 0) {
        this._engine.setLockups(this._engine.lockups);
      }
      this._engine?.layout();
      for (const entry of sortedEntries) {
        entry.element.syncMasterProjectedDom();
      }
      this._syncThreadtextFramesToDom();
      this._syncListCounterFramesToDom();
      this._syncCrossPageDomState();
      this._syncTableStoriesToDom();
    } finally {
      this._suppressThreadConfirm = false;
    }
    return this;
  }

  /**
   * 편집 중 스타일셋(명명 스타일·색) 변경을 비파괴로 즉시 반영한다.
   *
   * `data` 전체 재주입과 달리 페이지/프레임/텍스트 요소 구조·포커스·커서·undo
   * 히스토리를 보존한 채 `styles`/`colors`만 교체한다. 절차:
   * 1. 문서 요소 필드와 `DocumentEngine.data` 갱신.
   * 2. `layout()` — `adoptPageEngines`의 stylesChanged 게이트가 새 `docDefaults.styles`를
   *    모든 페이지 엔진에 주입하고 엔진 트리를 재레이아웃.
   * 3. 마운트된 모든 `<x-layout-text-frame>`의 `refreshStyleResources()`로
   *    re-fold + `:host` 재적용 + 재렌더(포커스 편집 프레임 포함).
   *
   * @param styles - 새 명명 스타일 정의 목록 (`undefined`면 기존 유지)
   * @param colors - 새 CMYK/별색 색상셋 (`undefined`면 기존 유지)
   * @param options - Mixed Ink Group/Ink Manager 선택 갱신 옵션
   * @returns 없음
   * @throws 없음 — 문서가 연결되지 않았으면 무동작
   */
  updateStyleResources(
    styles: NamedStyles | undefined,
    colors: CMYKColorSet | undefined,
    options?: { mixedInkGroups?: MixedInkGroupDef[]; inkManager?: InkManagerConfig },
  ): void {
    if (!this.isConnected) return;
    if (styles !== undefined) {
      this._styles = styles.length > 0 ? styles : undefined;
    }
    if (colors !== undefined) {
      this._colors = Object.keys(colors).length > 0 ? colors : undefined;
      void ColorRegistry.getInstance().init(colors).catch(() => {});
    }
    if (options !== undefined && 'mixedInkGroups' in options) {
      this._mixedInkGroups = options.mixedInkGroups !== undefined && options.mixedInkGroups.length > 0
        ? options.mixedInkGroups
        : undefined;
    }
    if (options !== undefined && 'inkManager' in options) {
      this._inkManager = options.inkManager;
      ColorRegistry.getInstance().bumpStyleRevision();
    } else if (options !== undefined && 'mixedInkGroups' in options) {
      ColorRegistry.getInstance().bumpStyleRevision();
    }

    if (this._engine) {
      const nextEngineData: DocumentData = { ...this._engine.data };
      if (styles !== undefined) {
        if (styles.length > 0) nextEngineData.styles = styles;
        else delete nextEngineData.styles;
      }
      if (colors !== undefined) {
        if (Object.keys(colors).length > 0) nextEngineData.colors = colors;
        else delete nextEngineData.colors;
      }
      if (options !== undefined && 'mixedInkGroups' in options) {
        if (this._mixedInkGroups !== undefined) nextEngineData.mixedInkGroups = this._mixedInkGroups;
        else delete nextEngineData.mixedInkGroups;
      }
      if (options !== undefined && 'inkManager' in options) {
        if (this._inkManager !== undefined) nextEngineData.inkManager = this._inkManager;
        else delete nextEngineData.inkManager;
      }
      this._engine.data = nextEngineData;
    }

    // 전 페이지 구조 재구축을 강제한다 — 스타일 정의(fontSize 등)가 바뀌면
    // 마운트된 페이지뿐 아니라 parked 페이지·스레드(Story) 체인까지 한 번에
    // 재배치되도록 page.layout() 스킵을 막는다 (편집 중 실시간 반영·가상화 교차).
    this._markAllPagesStructureDirty();
    this.layout();

    for (const el of this.querySelectorAll('x-layout-text-frame')) {
      (el as LayoutTextFrameElement).refreshStyleResources();
    }
    for (const el of this.querySelectorAll('x-layout-frame, x-layout-td')) {
      (el as unknown as { layout?: () => void }).layout?.();
    }
    for (const el of this.querySelectorAll('x-layout-table')) {
      const tbl = el as unknown as { refreshStyleResources?: () => void; layout?: () => void };
      if (typeof tbl.refreshStyleResources === 'function') tbl.refreshStyleResources();
      else tbl.layout?.();
    }
    for (const el of this.querySelectorAll('x-layout-image')) {
      const img = el as unknown as { refreshStyleResources?: () => void; render?: () => Promise<void> };
      if (typeof img.refreshStyleResources === 'function') img.refreshStyleResources();
      else void img.render?.();
    }
    if (this._engine?.data.stories?.length) {
      this._engine.relayoutThreads(undefined, undefined, true);
      this._syncThreadtextFramesToDom();
    }
    this._syncListCounterFramesToDom();
  }

  /**
   * 명명된 목록 정의(`DocumentData.lists`)만 비파괴로 갱신하고 문서 전역 목록 카운터를 재전파한다.
   *
   * @param lists - 새 목록 정의 배열 (`undefined` 또는 빈 배열이면 제거)
   * @returns 없음
   * @throws 없음 — 문서가 연결되지 않았으면 무동작
   */
  updateListDefinitions(lists: ListDefinition[] | undefined): void {
    if (!this.isConnected) return;
    this._lists = lists && lists.length > 0 ? lists : undefined;
    if (this._engine) {
      const nextEngineData: DocumentData = { ...this._engine.data };
      if (this._lists !== undefined) nextEngineData.lists = this._lists;
      else delete nextEngineData.lists;
      this._engine.data = nextEngineData;
    }
    this.syncDocumentListCounters();
  }

  /** 연결된 가상화 마운트 매니저 (없으면 null). */
  get mountManager(): PageMountManager | null {
    return this._mountManager;
  }

  /**
   * 가상화 마운트 매니저를 연결하고 걸침 소유 면 resolver를 주입한다(§8.4).
   *
   * 매니저의 언마운트(보관) 결정에서, 마운트 대상 면 중 하나라도 스팬이 걸친
   * 면이면 그 스팬의 소유 면을 함께 마운트 상태로 유지한다.
   *
   * @param manager - 연결할 가상화 마운트 매니저 (해제 시 null)
   * @returns void
   * @throws 없음
   */
  setMountManager(manager: PageMountManager | null): void {
    this._mountManager = manager;
    this._focusedPagePinId = null;
    this._threadConnectorPinnedIds = new Set();
    this._selectedLayoutPinnedIds = new Set();
    if (manager) {
      manager.setCrossPageOwnersResolver((mountedIds) => this._resolveCrossPageOwners(mountedIds));
      this.syncMountPins();
    }
  }

  /**
   * 문단이 속한 면을 마운트한다 (가상화 분리 해소 — `EditManagerHost` 계약).
   *
   * 마운트 매니저가 연결되어 있으면 그룹(스프레드) 폐포와 매니저 부기 정합을
   * 매니저가 소유하는 원자 API `ensureMounted(pageId)`로 경유하고, 매니저가
   * 없으면 `unparkPage()`로 직접 복원한다(직접 park을 수행하는 호스트 전용
   * 폴백 — 매니저 연결 시 직접 `unparkPage`는 부기 역동기 안티패턴이다).
   * 면 id 해석은 엔진 트리 기준이라 분리(parked)된 면도 조회된다.
   *
   * @param textFrameId - 문단 id
   * @returns void
   * @throws 없음 — 불명 id·미보관 면은 no-op이다
   */
  ensureTextFrameMounted(textFrameId: string): void {
    const pageId = this._pageIdOfFrame(textFrameId);
    if (pageId === null || !this._parkedPages.has(pageId)) return;
    if (this._mountManager !== null) {
      this._mountManager.ensureMounted(pageId);
      return;
    }
    const el = this.unparkPage(pageId);
    if (el) void el.render();
  }

  /**
   * 보관(parked) 중인 페이지 내부에서 id로 요소를 조회한다 (`EditManagerHost` 계약).
   *
   * @param id - 찾을 요소의 id
   * @returns 찾은 요소. 없으면 null
   * @throws 없음
   */
  findParkedElementById(id: string): Element | null {
    if (!id || this._parkedPages.size === 0) return null;
    const selector = '#' + CSS.escape(id);
    for (const { element } of this._parkedPages.values()) {
      if (element.id === id) return element;
      const found = element.querySelector(selector);
      if (found) return found;
    }
    return null;
  }

  /** 마운트 대상 면 id로부터 함께 유지할 스팬 소유 면 id를 도출한다. */
  private _resolveCrossPageOwners(mountedIds: readonly string[]): string[] {
    const engine = this._engine;
    if (!engine) return [];
    const mounted = new Set(mountedIds);
    const pageEngines = engine.pageEngines;
    const effective = resolvePageEffectiveNumbers(
      pageEngines.map(pe => ({ id: pe.data.id ?? '', ...(pe.data.pageNumber !== undefined && { pageNumber: pe.data.pageNumber }) })),
    );
    const numberById = new Map<string, number>();
    const idByNumber = new Map<number, string>();
    for (let i = 0; i < pageEngines.length; i++) {
      const pe = pageEngines[i];
      const n = effective[i];
      if (pe === undefined || n === undefined) continue;
      const id = pe.data.id;
      if (!id) continue;
      numberById.set(id, n);
      idByNumber.set(n, id);
    }
    // ownerPageNumber -> 이 스팬이 걸친 면 번호 집합
    const involvedByOwner = new Map<number, Set<number>>();
    for (let i = 0; i < pageEngines.length; i++) {
      const pe = pageEngines[i];
      const n = effective[i];
      if (pe === undefined || n === undefined) continue;
      for (const entry of pe.crossPageInbound) {
        const set = involvedByOwner.get(entry.ownerPageNumber) ?? new Set<number>();
        set.add(n);
        involvedByOwner.set(entry.ownerPageNumber, set);
      }
    }
    const owners = new Set<string>();
    for (const [ownerNumber, involved] of involvedByOwner) {
      const ownerId = idByNumber.get(ownerNumber);
      if (!ownerId) continue;
      // 걸친 면(소유 면이 아닌 관여 면)이 마운트 대상일 때만 소유 면을 pin한다.
      const targetIds = [...involved]
        .filter(n => n !== ownerNumber)
        .map(n => idByNumber.get(n))
        .filter((x): x is string => x !== undefined);
      if (targetIds.some(id => mounted.has(id))) owners.add(ownerId);
    }
    return [...owners];
  }

  /**
   * 걸침 프레임 DOM 상태 동기화 (§7.1-④).
   *
   * - 관여 면 containment 토글(§8.1)
   * - 스팬 프레임 호스트 기하·자식 레이아웃 재적용(§9.3)
   * - 이전 레이아웃에서 스팬이던 프레임의 선언 기하 복원
   * - 스팬/foreign overlay가 변경된 면의 `<x-layout-text-frame>` scheduleRender(§7.1-④-d)
   */
  private _syncCrossPageDomState(): void {
    const engine = this._engine;
    if (!engine) return;
    const pageElById = new Map<string, LayoutPageElement>();
    for (const pageEl of this.items) {
      if (pageEl.id) pageElById.set(pageEl.id, pageEl);
    }
    const nextSpanIds = new Set<string>();
    for (const pe of engine.pageEngines) {
      const pageEl = pe.data.id ? pageElById.get(pe.data.id) : undefined;
      pageEl?.setSpanActive(pe.crossPageInbound.length > 0);
      if (!pageEl) continue;
      for (const frameEl of pageEl.items) {
        if (!frameEl.engine?.crossPageSpan) continue;
        nextSpanIds.add(frameEl.id);
        frameEl.refreshCrossPageLayout();
      }
    }
    for (const id of this._spanFrameIds) {
      if (nextSpanIds.has(id)) continue;
      const frameEl = this.querySelector(`#${CSS.escape(id)}`) as unknown as
        { refreshCrossPageLayout?: () => void } | null;
      frameEl?.refreshCrossPageLayout?.();
    }
    this._spanFrameIds = nextSpanIds;

    // §7.1-④-d: foreign overlay가 바뀐 면(clean 면 포함)의 문단 DOM을 재렌더한다.
    // 엔진은 이미 재래핑했지만, 편집 경로는 `layout()`만 호출하므로 DOM 캔버스는
    // 별도로 갱신해야 회피/복귀가 화면에 반영된다.
    for (const pageId of engine.crossPageDirtyPageIds) {
      const pageEl = pageElById.get(pageId);
      if (!pageEl) continue;
      for (const textEl of pageEl.querySelectorAll<LayoutTextFrameElement>('x-layout-text-frame')) {
        textEl.scheduleRender();
      }
    }
  }

  /**
   * 자식 페이지를 문서 순서로 렌더링한다.
   *
   * progressive 활성 시 표시 패스를 페이지 단위 청크로 분할해 펌프한다.
   * 대기열은 Set(삽입 순서)이므로 펌프 도중 재주입된 id도 소진 범위에 합류한다.
   *
   * 페이지 렌더 시리즈 동안 페이지별 `confirmThreadChain` 위임을 흡수 플래그로
   * 조기 반환시키고, 종료 시점 1회만 확정한다 (감사 결함 1 — 페이지당 전체
   * 트리 순회 + 문서 전체 querySelectorAll의 O(P²) 중복 제거).
   */
  async render() {
    if (!this.isConnected) return null;
    const opts = this._progressiveOptions;
    this._suppressThreadConfirm = true;
    try {
      if (opts.enabled) {
        // 외부 render() 호출은 대기열이 비어 있어도 전 페이지를 표시해야 한다 —
        // pump는 빈 큐에서 즉시 반환해 동기 경로와 동작이 달라진다.
        if (this._displayPassQueue.size === 0) this._enqueueDisplayPass();
        await this._pumpDisplayPass(opts);
      } else {
        for (const page of this.items) {
          await page.render();
        }
      }
    } finally {
      this._suppressThreadConfirm = false;
    }
    if (this._hasUnsyncedThreadtextFrames()) {
      this.confirmThreadChain();
    }
    return this;
  }

  /**
   * 시분할 표시 대상 페이지 id를 문서 순서로 대기열에 합류시킨다.
   * 이미 마운트되어 있지 않은(parked) 페이지는 대상에서 제외한다 —
   * 재마운트 시 connectedCallback이 자체 표시 패스를 수행한다.
   */
  private _enqueueDisplayPass(): void {
    for (const page of this.items) {
      if (page.id) this._displayPassQueue.add(page.id);
    }
  }

  /**
   * 대기열을 페이지 단위 청크로 비운다. 한 청크는 시간 예산 내에서
   * 가능한 만큼의 페이지를 동기 렌더(`void el.render()`)하고, 예산 초과 시
   * 다음 태스크로 양보한다. 펌프 중 park(언마운트)된 페이지는 건너뛴다.
   *
   * 공간 우선순위 (감사 T2-2 — LO SwLayAction IsShortCut의 동기=가시 대응):
   * 각 청크 시작 시 뷰포트와 교차하는 페이지를 대기열 앞으로 우선 소진한다.
   * 뷰포트 밖 페이지는 문서 순서를 유지한 채 뒤로 밀린다 — 최종 수렴 상태는
   * 순서 무관(전 대기열 소진)이므로 표시 결과는 동일하고, 사용자가 보는
   * 페이지의 표시 시점만 앞당겨진다. 인터럽트는 입력 기반 — flush 관문
   * (`EditManager.focusTextFrame` 상단)이 포커스 페이지를 즉시 소진하므로
   * 펌프 자체의 타이머 기반 중단은 두지 않는다 (tdf#141556 교훈).
   *
   * @param opts - 스케줄링 옵션 (예산/지연)
   */
  private async _pumpDisplayPass(opts: ProgressiveLayoutResolvedOptions): Promise<void> {
    if (this._displayPassActive) return;
    if (this._displayPassQueue.size === 0) return;
    this._displayPassActive = true;
    try {
      for (;;) {
        const t0 = performance.now();
        const viewport = this._viewportRect();
        const batch = [...this._displayPassQueue];
        // 뷰포트 교차 페이지를 청크 앞순위로 — 예산이 끊기더라도 가시 페이지가
        // 먼저 렌더된다. 교차 판정 실패(측정 불가) 시 원래 순서를 유지한다.
        batch.sort((a, b) => {
          const pa = this._displayPriority(a, viewport);
          const pb = this._displayPriority(b, viewport);
          return pa - pb;
        });
        for (const id of batch) {
          if (performance.now() - t0 >= opts.chunkBudgetMs) break;
          this._displayPassQueue.delete(id);
          const page = this.items.find(p => p.id === id);
          if (!page || !page.isConnected) continue;
          void page.render();
        }
        if (this._displayPassQueue.size === 0) break;
        await progressiveIdleYield(opts.chunkDelayMs);
        if (!this.isConnected) break;
      }
    } finally {
      this._displayPassActive = false;
    }
  }

  /**
   * 청크 소진 우선순위 — 뷰포트 교차 페이지가 0, 밖은 1.
   * 교차 판정은 `_layoutPageOrder`가 부여한 절대 mm 좌표의 스타일 값과
   * 페이지 footprint를 `getBoundingClientRect`로 읽어 수행한다 (마운트
   * 윈도우 경계에서 플레이스홀더/실제 요소 모두 footprint를 유지하므로
   * park/unpark 상태와 무관하게 판정 가능).
   *
   * @param id - 페이지 id
   * @param viewport - 뷰포트 사각형 (px). 측정 불가 시 null
   * @returns 우선순위 (작을수록 먼저 소진)
   */
  private _displayPriority(id: string, viewport: DOMRect | null): number {
    if (!viewport) return 1;
    const page = this.items.find(p => p.id === id)
      ?? this._parkedPages.get(id)?.element;
    if (!page) return 1;
    const rect = page.getBoundingClientRect();
    if (!isPositiveFiniteNumber(rect.width) && !isPositiveFiniteNumber(rect.height)) return 1;
    const intersects = rect.left < viewport.right && rect.right > viewport.left
      && rect.top < viewport.bottom && rect.bottom > viewport.top;
    return intersects ? 0 : 1;
  }

  /**
   * 현재 뷰포트 사각형을 반환한다. 스크롤 컨테이너(문서 자체가 스크롤되는
   * 구성)과 윈도우 뷰포트 모두를 커버하기 위해 `visualViewport`가 있으면
   * 그 rect를, 없으면 뷰포트 크기로 만든다.
   */
  private _viewportRect(): DOMRect | null {
    const vv = (globalThis as { visualViewport?: VisualViewport | null }).visualViewport;
    if (vv) {
      return {
        left: vv.pageLeft, top: vv.pageTop,
        right: vv.pageLeft + vv.width, bottom: vv.pageTop + vv.height,
        width: vv.width, height: vv.height, x: vv.pageLeft, y: vv.pageTop,
      } as DOMRect;
    }
    const w = (globalThis as { innerWidth?: number }).innerWidth ?? 0;
    const h = (globalThis as { innerHeight?: number }).innerHeight ?? 0;
    return { left: 0, top: 0, right: w, bottom: h, width: w, height: h, x: 0, y: 0 } as DOMRect;
  }

  /**
   * 남은 시분할 표시 대기열을 동기로 소진한다 (편집 진입·세션 해제 경로).
   *
   * 포커스/클릭이 대기열에 남은 페이지를 겨냥할 때 커서 좌표계(렌더된
   * 컬럼/span)를 보장하기 위한 관문이다. 타이핑·IME는 포커스를 요하므로
   * `EditManager.focusTextFrame`/`focusImage` 상단에서 이 메서드를 호출하면
   * 전 경로가 방어된다.
   */
  flushProgressiveLayout(): void {
    this._deferDisplayPass = false;
    if (this._displayPassQueue.size === 0) return;
    const ids = [...this._displayPassQueue];
    this._displayPassQueue.clear();
    for (const id of ids) {
      const page = this.items.find(p => p.id === id);
      if (!page || !page.isConnected) continue;
      void page.render();
    }
  }

  private _applyStyle() {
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
      styleEl.sheet.insertRule(":host { display: block; position: relative; width: fit-content; height: fit-content; }", 0);
      if (!this._shadowRoot.querySelector('slot')) {
        this._shadowRoot.appendChild(document.createElement('slot'));
      }
    }
  }

  get items(): LayoutPageElement[] {
    // localName 매칭 (instanceof 금지 — page.element와 순환 참조 회피).
    return Array.from(this.children).filter(
      (c): c is LayoutPageElement => c.localName === 'x-layout-page',
    );
  }

  /**
   * 문서 배열 순서로 (마운트 + parked) 페이지 엔트리를 수집한다.
   *
   * 문서 순서의 단일 소스는 `childNodes`다 — 데이터 setter reconcile이
   * `pages` 배열 순서로 `appendChild`했고, parked placeholder가 그 인덱스를
   * 보존한다. `this.items`와 `_parkedPages.values()`의 결합은 쓰지 않는다
   * (`_parkedPages` Map 순서는 삽입 순서일 뿐 문서 순서가 아니다).
   *
   * @returns 문서 배열 순서의 페이지 엔트리 (마운트 + parked)
   * @throws 없음
   */
  private _collectPageEntries(): CollectedPageEntry[] {
    const entries: CollectedPageEntry[] = [];
    for (const node of Array.from(this.childNodes)) {
      if (!(node instanceof Element)) continue;
      if (node.nodeName === 'X-LAYOUT-PAGE') {
        const el = node as unknown as LayoutPageElement;
        entries.push({ id: el.id, pageNumber: el.pageNumber, element: el, parked: false });
      } else if (node instanceof HTMLDivElement) {
        const parkedId = node.getAttribute(PARKED_PAGE_ATTR);
        if (parkedId) {
          const element = this._parkedPages.get(parkedId)?.element;
          if (element === undefined) continue;
          entries.push({ id: parkedId, pageNumber: element.pageNumber, element, parked: true });
        }
      }
    }
    return entries;
  }

  /**
   * 페이지를 pageNumber 슬롯 순서로 펼침면(spread) 그리드에 절대 배치한다.
   *
   * 배치 순서는 문서 순서가 아니라 pageNumber가 소유한다. 슬롯은 단일 소스
   * (`slotMode`)로 결정한다: `'page-number'`(기본)는 페이지 유효 번호의 홀짝
   * (인디자인 — 1페이지=첫 행 우측 끝/recto, 홀수=우, 짝수=좌)을
   * `pageSpreadRowOf`로, `'positional'`은 배열 인덱스를 `positionalRowOf`로
   * 환산한다. 배치는 항상 왼쪽→오른쪽이다.
   *
   * 좌표는 문서 기준 너비(`this._width`)가 소유한다: 슬롯 pitch는
   * `max(문서 너비, 페이지 폭)`이며, 문서 너비보다 넓은 페이지는 이웃 슬롯을
   * 밀어낸다 (겹침 없음). 행 높이는 `max(문서 기준 높이, 행 내 페이지 높이)`다.
   * 번호 구간이 행 전체를 건너뛰면 빈 행 개수만큼 문서 기준 높이의 실제
   * 공간을 소비한다 (행 사이만 — 선행 빈 행은 소비하지 않는다).
   *
   * 스프레드 행 사이에는 `SPREAD_ROW_GAP_MM`의 세로 간격을 두고, 행별로
   * shadow root의 backdrop div에 스프레드 단위 종이 그림자를 깐다
   * (`_syncSpreadBackdrops`) — 간격·그림자 모두 문서 뷰 전용 값이다.
   *
   * 문서 너비가 미정(`_width === 0`)이면 그리드 계산이 불가능하므로 배치를
   * 건너뛴다 — 마크업에 페이지를 직접 주입하는 레거시 사용은 기존 정적
   * 흐름을 유지한다. DOM 기록은 좌표가 실제로 달라질 때만 일어난다.
   */
  private _layoutPageOrder(): void {
    const docWidth = this._width;
    const docHeight = this._height;
    const spread = Number.isFinite(this._spreadPages) ? Math.max(1, Math.floor(this._spreadPages)) : 1;
    if (docWidth <= 0) return;

    const entries = this._collectPageEntries();
    const effective = resolvePageEffectiveNumbers(
      entries.map(e => ({ id: e.id, ...(e.pageNumber !== undefined && { pageNumber: e.pageNumber }) })),
    );
    const indexed = entries.map((e, originalIndex) => ({ e, originalIndex }));
    indexed.sort((a, b) => ((effective[a.originalIndex] ?? 0) - (effective[b.originalIndex] ?? 0)) || (a.originalIndex - b.originalIndex));

    const pageWidthOf = (en: CollectedPageEntry): number => {
      if (en.parked) {
        const w = en.element.width;
        return w > 0 ? w : docWidth;
      }
      return Math.max(docWidth, en.element.width || docWidth);
    };
    const pageHeightOf = (en: CollectedPageEntry): number => {
      if (en.parked) {
        const h = en.element.height;
        return h > 0 ? h : docHeight;
      }
      return en.element.height || docHeight;
    };
    const nodeOf = (en: CollectedPageEntry): HTMLElement => {
      if (!en.parked) return en.element;
      return this.querySelector<HTMLElement>(`div[${PARKED_PAGE_ATTR}="${CSS.escape(en.id)}"]`) ?? en.element;
    };

    type Slot = { en: CollectedPageEntry; originalIndex: number; slot: number; pitch: number; height: number; };
    const slots: Slot[] = indexed.map(({ e, originalIndex }) => ({
      en: e,
      originalIndex,
      slot: effective[originalIndex] ?? 0,
      pitch: Math.max(docWidth, pageWidthOf(e)),
      height: pageHeightOf(e),
    }));

    // 문서 bleed 오프셋 — bleed를 편집 영역(문서 경계) 안에 담기 위한 전역 이동량(§18.4).
    // 각 변은 전 면의 최대 bleed를 취해 비대칭 bleed도 한 장으로 수용한다.
    const docBleedLeft = slots.reduce((mx, s) => Math.max(mx, s.en.element.bleedLeft || 0), 0);
    const docBleedRight = slots.reduce((mx, s) => Math.max(mx, s.en.element.bleedRight || 0), 0);
    const docBleedTop = slots.reduce((mx, s) => Math.max(mx, s.en.element.bleedTop || 0), 0);
    const docBleedBottom = slots.reduce((mx, s) => Math.max(mx, s.en.element.bleedBottom || 0), 0);

    // 펼침면 슬롯 단일 소스: 페이지 번호 홀짝(인디자인) 또는 위치 인덱스(마스터 투영).
    // 엔진의 pageSpreadRowOf/positionalRowOf를 그대로 사용한다(공식 중복 금지).
    const rowOf = (s: Slot): number =>
      this._slotMode === 'positional'
        ? positionalRowOf(s.originalIndex, spread).row
        : pageSpreadRowOf(s.slot, spread).row;
    const posOf = (s: Slot): number =>
      this._slotMode === 'positional'
        ? positionalRowOf(s.originalIndex, spread).pos
        : pageSpreadRowOf(s.slot, spread).pos;

    type Row = { top: number; height: number; };
    const rows = new Map<number, Row>();
    for (const s of slots) {
      const row = rowOf(s);
      if (!rows.has(row)) rows.set(row, { top: 0, height: Math.max(docHeight, s.height) });
      else if (s.height > rows.get(row)!.height) rows.get(row)!.height = Math.max(docHeight, s.height);
    }
    let cursorTop = 0;
    let lastRow = -1;
    for (const row of [...rows.keys()].sort((a, b) => a - b)) {
      const info = rows.get(row)!;
      // 선행 빈 행은 소비하지 않는다 — 첫 행은 문서 상단(0)에 붙인다.
      // 단일 지면 문서의 pageNumber가 면 번호(예: 3면 → slot 3)이므로
      // 선행 갭을 소비하면 지면이 면번호만큼 아래로 밀려 렌더가 깨진다.
      const skipped = lastRow === -1 ? 0 : row - (lastRow + 1);
      if (skipped > 0) cursorTop += skipped * (docHeight > 0 ? docHeight : info.height);
      if (lastRow !== -1) cursorTop += SPREAD_ROW_GAP_MM;
      info.top = cursorTop;
      cursorTop += info.height;
      lastRow = row;
    }

    interface Placed extends CollectedPageEntry { left: number; top: number; }
    const placed: Placed[] = [];
    const rowBackdrops = new Map<number, SpreadBackdropBounds>();
    let totalW = 0;
    // pages(면 단위) 모드: 각 면이 trim+bleed 별도 PDF 페이지가 되므로, 편집 화면에서
    // 인접 두 면 사이에 bleed 영역(간격)을 띄운다 — 걸침 프레임이 실제 PDF에서 각 면의
    // bleed 경계에서 잘려나가는 것을 화면에서도 보이게 하기 위함이다. 간격 = 좌면의
    // inner 우측 bleed + 우면의 inner 좌측 bleed(2×bleed). spreads(통짜) 모드는 접힘이라
    // 간격이 없다. 걸침 프레임의 기하·클립은 건드리지 않는다(레이아웃 간격만).
    const isPagesMode = (this._outputMode ?? 'pages') === 'pages';
    const isSpreadsMode = this._outputMode === 'spreads';
    for (const row of rows.keys()) {
      const rowSlots = slots.filter(s => rowOf(s) === row);
      const gridColOf = (s: (typeof slots)[number]): number => posOf(s);
      const pageInCol = (c: number) => rowSlots.find(s => posOf(s) === c);
      const colStarts: number[] = [];
      let acc = 0;
      for (let c = 0; c < spread; c++) {
        colStarts.push(acc);
        const over = rowSlots
          .filter(s => posOf(s) === c)
          .reduce((mx, s) => Math.max(mx, s.pitch), docWidth);
        acc += over;
        if (isPagesMode && c < spread - 1) {
          const leftEl = pageInCol(c)?.en.element;
          const rightEl = pageInCol(c + 1)?.en.element;
          // 거터 단일 소스 — `pairGutterMm`(engine/bleed.ts). 엔진 데이터(PageData)를
          // 경유해 기하(buildRowGutters)와 동일한 값을 보장한다. 엔진 미준비면 간격 없음.
          const leftData = leftEl?.engine?.data;
          const rightData = rightEl?.engine?.data;
          if (leftData && rightData) {
            const gap = pairGutterMm(leftData, rightData, this._outputMode);
            if (gap > 0) acc += gap;
          }
        }
      }
      totalW = Math.max(totalW, acc);
      // 스프레드(종이) 블럭 경계 = trim + 행 내 최대 bleed(§18.4). 전역 bleed 오프셋
      // (docBleed*)만큼 이동해 bleed가 문서(편집 영역) 안쪽에 오게 한다.
      const byPos = [...rowSlots].sort((a, b) => posOf(a) - posOf(b));
      const bleedLeft = byPos[0]?.en.element.bleedLeft || 0;
      const bleedRight = byPos[byPos.length - 1]?.en.element.bleedRight || 0;
      const bleedTop = byPos.reduce((mx, s) => Math.max(mx, s.en.element.bleedTop || 0), 0);
      const bleedBottom = byPos.reduce((mx, s) => Math.max(mx, s.en.element.bleedBottom || 0), 0);
      const leftMm = byPos[0] ? colStarts[gridColOf(byPos[0])] : 0;
      rowBackdrops.set(row, {
        left: leftMm - bleedLeft + docBleedLeft,
        top: rows.get(row)!.top - bleedTop + docBleedTop,
        width: acc - leftMm + bleedLeft + bleedRight,
        height: rows.get(row)!.height + bleedTop + bleedBottom,
        bleedTop,
        bleedRight,
        bleedBottom,
        bleedLeft,
      });
      const rowInfo = rows.get(row);
      const rowTop = rowInfo?.top ?? 0;
      for (const s of rowSlots) {
        const colLeft = colStarts[gridColOf(s)] ?? 0;
        placed.push({ ...s.en, left: colLeft + docBleedLeft, top: rowTop + docBleedTop });
      }
    }

    // 제본(무선·양장) 인접 경계 판정 — 행 내 pos 정렬 기준으로 인접 면 쪽 변을
    // 페이지에 주입한다. 각 면은 행 배치(슬롯 위치)를 알 수 없으므로 문서 요소가
    // 판정한다 (§4.3, §3.3 `resolveEffectiveBleed`의 `innerEdges`와 동일 계약).
    for (const row of rows.keys()) {
      const rowSlots = slots
        .filter(s => rowOf(s) === row)
        .sort((a, b) => posOf(a) - posOf(b));
      rowSlots.forEach((s, i) => {
        const innerEdges: ('left' | 'right')[] = [];
        if (i > 0) innerEdges.push('left');
        if (i < rowSlots.length - 1) innerEdges.push('right');
        s.en.element.setInnerBleedEdges(innerEdges);
        s.en.element.setSpreadsBleedMode(isSpreadsMode);
      });
    }

    let dirty = false;
    for (const p of placed) {
      const style = nodeOf(p).style;
      if (style.position !== 'absolute') { style.position = 'absolute'; dirty = true; }
      if (style.left !== `${p.left}mm`) { style.left = `${p.left}mm`; dirty = true; }
      if (style.top !== `${p.top}mm`) { style.top = `${p.top}mm`; dirty = true; }
    }
    const totalH = rows.size > 0
      ? Math.max(...[...rows.values()].map(r => r.top + r.height))
      : 0;
    const hostStyle = this.style;
    // bleed만큼 확장한 문서 크기 — bleed가 편집 영역(문서 경계) 안에 오게 한다(§18.4).
    if (isPositiveFiniteNumber(totalW) && hostStyle.width !== `${totalW + docBleedLeft + docBleedRight}mm`) {
      hostStyle.width = `${totalW + docBleedLeft + docBleedRight}mm`;
      dirty = true;
    }
    if (isPositiveFiniteNumber(totalH) && hostStyle.height !== `${totalH + docBleedTop + docBleedBottom}mm`) {
      hostStyle.height = `${totalH + docBleedTop + docBleedBottom}mm`;
      dirty = true;
    }
    this._spreadBackdrops = rowBackdrops;
    this._syncSpreadBackdrops();
    if (dirty) this._applyStyle();
  }

  /**
   * 스프레드(행)별 backdrop div를 shadow root에 맞춘다 — 행 전체를 덮는
   * 투명 사각형에 box-shadow를 주어 스프레드 단위 종이 그림자를 만들고, bleed가
   * 있으면 trim에 bleed padding을 더한 바깥 경계에 재단 점선을 그린다(§18.4).
   *
   * backdrop 컨테이너는 `<slot>` 앞(트리 순서)에 두어 슬롯에 투영된 불투명
   * 페이지들보다 아래에 페인트된다 — 그림자는 행 내부 페이지 경계에 번지지
   * 않고 스프레드 외곽에만 나타난다. `pointer-events: none`이므로 히트테스트
   * 경로에도 관여하지 않는다. shadow root 소속이라 light DOM childNodes
   * 수집(`items`·`_collectPagesData`)·엔진·printPostData 모두 영향 없다.
   */
  private _syncSpreadBackdrops(): void {
    if (!this.isConnected) return;
    const root = this._shadowRoot;
    let container = root.querySelector<HTMLDivElement>(`div[${SPREAD_BACKDROP_ATTR}]`);
    if (!container) {
      container = document.createElement('div');
      container.setAttribute(SPREAD_BACKDROP_ATTR, '');
      root.insertBefore(container, root.querySelector('slot'));
    }
    const bounds = this._spreadBackdrops;
    const keys = [...bounds.keys()].sort((a, b) => a - b);
    while (container.children.length > keys.length) container.lastChild?.remove();
    keys.forEach((key, i) => {
      let el = container.children[i] as HTMLDivElement | undefined;
      if (!el) {
        el = document.createElement('div');
        el.style.position = 'absolute';
        el.style.boxSizing = 'border-box';
        el.style.pointerEvents = 'none';
        el.style.boxShadow = SPREAD_BACKDROP_BOX_SHADOW;
        container.appendChild(el);
      }
      const b = bounds.get(key)!;
      el.style.left = `${b.left}mm`;
      el.style.top = `${b.top}mm`;
      el.style.width = `${b.width}mm`;
      el.style.height = `${b.height}mm`;
      // bleed(재단 점선) 경계 — bleedGuideVisible일 때만 스프레드 바깥 경계에 그린다.
      const show = this._bleedGuideVisible;
      el.style.borderTop = show && isPositiveFiniteNumber(b.bleedTop) ? BLEED_GUIDE_CUT_BORDER : '0 none';
      el.style.borderRight = show && isPositiveFiniteNumber(b.bleedRight) ? BLEED_GUIDE_CUT_BORDER : '0 none';
      el.style.borderBottom = show && isPositiveFiniteNumber(b.bleedBottom) ? BLEED_GUIDE_CUT_BORDER : '0 none';
      el.style.borderLeft = show && isPositiveFiniteNumber(b.bleedLeft) ? BLEED_GUIDE_CUT_BORDER : '0 none';
    });
  }

  /**
   * 엔진에 전달할 페이지 데이터를 조립한다. 마운트된 페이지는 DOM 순서의
   * `_rawData()`를, 분리 보관(park)된 페이지는 플레이스홀더 위치의 보관
   * 스냅샷을 사용한다 (가상화 여부와 무관하게 문서 순서 보존).
   */
  private _collectPagesData(): PageData[] {
    if (this._parkedPages.size === 0) {
      return this.items.map(e => e._rawData());
    }
    const out: PageData[] = [];
    for (const node of Array.from(this.childNodes)) {
      if (node.nodeName === 'X-LAYOUT-PAGE') {
        out.push((node as unknown as LayoutPageElement)._rawData());
      } else if (node instanceof HTMLDivElement) {
        const parkedId = node.getAttribute(PARKED_PAGE_ATTR);
        if (parkedId) {
          // 수집은 element.data(= engine.extractData)로 한다 — 분리 중에도
          // 페이지 엔진이 살아 있고 스레드 writeback이 상태를 갱신하므로
          // park 시점 스냅숏이 아닌 현재 엔진 상태가 진실이다 (감사 A-3).
          // flush-then-read (멱등): ensureCommitted가 서브트리를 커밋하고,
          // 편집 소유 PE를 건너뛰는 예외는 parked 요소에 적용되지 않는다
          // (컨트롤러 destroy된 detached 상태) — PE pending을 직접 커밋.
          const parked = this._parkedPages.get(parkedId);
          if (parked) {
            // data setter가 분리 상태에서 엔진 트리를 직접 재구축하므로 이 호출은
            // 직접 DOM 변이 폴백이다 (ID 집합이 다를 때만 재구축).
            parked.element._syncParkedChildrenToEngine();
            parked.element.engine?.ensureCommitted();
            for (const p of parked.element.querySelectorAll('x-layout-text-frame')) {
              const eng = (p as LayoutTextFrameElement).engine;
              if (eng?.hasPendingChanges) eng.layoutText();
            }
            out.push(parked.element.data as PageData);
          }
        }
      }
    }
    return out;
  }

  /**
   * 스레드 배치를 재실행한다 (문서 스코프).
   */
  private _relayoutThreads(): void {
    const engine = this._engine;
    if (!engine?.data.stories?.length) return;
    engine.relayoutThreads();
  }

  /**
   * 스레드 체인 확정 — layout·render 종료 시점(모든 페이지 model push 후) 재실행.
   * 페이지 요소의 요청(`page._delegateThreadChainConfirm`)이 도달하는 진입점.
   * 자기 layout()·render() 중에는 흡수 플래그로 무시되고, 종료 시점에 1회 실행된다.
   */
  confirmThreadChain(): void {
    if (this._suppressThreadConfirm) return;
    this._relayoutThreads();
    this._syncThreadtextFramesToDom();
    this._syncListCounterFramesToDom();
  }

  /**
   * 명명된 목록(`listName`) 카운터를 문서 전체에 재전파하고, 시드가 변경된 프레임 DOM을 갱신한다.
   */
  public syncDocumentListCounters(): boolean {
    const engine = this._engine;
    if (!engine) return false;
    const changedIds = new Set<string>();
    const changed = engine.resolveDocumentListCounters(changedIds);
    if (changed) {
      this._syncThreadtextFramesToDom();
      this._syncListCounterFramesToDom([...changedIds]);
    }
    return changed;
  }

  private _syncListCounterFramesToDom(changedIds?: readonly string[]): void {
    const ids = changedIds ?? this._engine?.consumeLastListCounterChangedIds();
    if (!ids || ids.length === 0) return;
    const idSet = new Set(ids);
    for (const el of this.querySelectorAll('x-layout-text-frame')) {
      const tf = el as LayoutTextFrameElement;
      if (tf.id && idSet.has(tf.id)) {
        tf.render();
      }
    }
  }

  /**
   * 포커스·선택 레이아웃 페이지 pin을 현재 EditManager 상태로 동기화한다.
   *
   * `EditManager`(`focusChange`·`layoutSelectionChange`·`reset()`·이미지 포커스
   * 해제) 및 `setMountManager()`에서 호출되어, 선행 `unpin → _apply()`가 현재
   * 포커스/선택 페이지를 동기적으로 park하지 않도록 보장한다.
   *
   * @returns 없음
   * @throws 없음
   */
  syncMountPins(): void {
    this._syncFocusedPagePin();
    this._syncSelectedLayoutPins();
  }

  /**
   * 문서 레벨 스레드 연결선을 다시 그린다 (크로스페이지 연속선).
   *
   * 선택된 프레임이 속한 스토리에서 서로 다른 페이지에 걸친 인접 쌍(out-port →
   * in-port)을 **문서 로컬 좌표의 연속선**으로 그린다. 페이지별 오버레이가
   * 페이지 경계에서 끊기는 스텁을 그리던 것을, 문서 단일 오버레이가 이어 그린다
   * (줌·스크롤은 문서 transform 상속으로 무료). 마운트되지 않은(parked) 프레임이
   * 낀 세그먼트는 생략한다.
   *
   * @returns 없음
   * @throws 없음
   */
  refreshThreadConnectors(): void {
    const layer = this._ensureDocumentThreadConnectorLayer();
    for (const child of Array.from(layer.children)) child.remove();

    const manager = this._editManager;
    if (!manager || manager.showThreadConnectors === false) {
      this._clearThreadConnectorPins();
      return;
    }
    const chain = resolveThreadConnectorChain<LayoutFrameElement>(
      manager,
      this.ownerDocument,
      (id) => this._threadFrameElement(id),
    );
    if (!chain) {
      this._clearThreadConnectorPins();
      return;
    }

    const { activeSelectedId, ids, resolveContainerFrame } = chain;

    // 선택 프레임의 이전/다음 프레임이 있는 페이지를 마운트 보장한다 (연속선 양 끝).
    this._syncThreadConnectorPins(activeSelectedId, ids);

    const docRect = this.getBoundingClientRect();
    const scale = manager.scale || 1;
    const toLocal = (x: number, y: number): { x: number; y: number } => ({
      x: (x - docRect.left) / scale,
      y: (y - docRect.top) / scale,
    });

    for (let i = 0; i < ids.length - 1; i++) {
      const fromId = ids[i];
      const toId = ids[i + 1];
      if (fromId === undefined || toId === undefined) continue;
      const fromFrame = resolveContainerFrame(fromId);
      const toFrame = resolveContainerFrame(toId);
      if (fromFrame === null || toFrame === null) continue;
      const fromPage = this._threadPageOf(fromFrame);
      const toPage = this._threadPageOf(toFrame);
      if (fromPage === null || toPage === null || fromPage === toPage) continue;
      // 숨김 프레임(자신 또는 조상)은 rect가 0이 되어 원점으로 선이 뻗는다 —
      // 세그먼트 자체를 생략한다 (docs/TEXT_ENGINE.md §28.7, R-V2·§8.3).
      if (this._isThreadFrameHidden(fromFrame) || this._isThreadFrameHidden(toFrame)) continue;

      const fromRect = fromFrame.getBoundingClientRect();
      const toRect = toFrame.getBoundingClientRect();
      // out-port(우측 80% 높이) → in-port(좌측 20% 높이) — 리사이저와 겹치지 않는
      // 포트 앵커.
      const fromPoint = toLocal(fromRect.right, fromRect.top + fromRect.height * 0.8);
      const toPoint = toLocal(toRect.left, toRect.top + toRect.height * 0.2);
      this._drawDocumentThreadSegment(layer, fromPoint, toPoint);
    }
  }

  /**
   * 프레임 자신 또는 조상 프레임이 숨김인지 판정한다 (문서 연결선 유효성).
   *
   * 숨김 프레임은 `getBoundingClientRect()`가 0이므로 그대로 두면 문서
   * 좌상단으로 선이 뻗는다 (docs/TEXT_ENGINE.md §28.7, R-V2).
   *
   * @param frame - 판정 대상 프레임 요소
   * @returns 숨김이면 true
   * @throws 없음
   */
  private _isThreadFrameHidden(frame: Element): boolean {
    let current: Element | null = frame;
    while (current) {
      if (current.localName === 'x-layout-frame' && (current as LayoutFrameElement).visible === false) return true;
      current = current.parentElement;
    }
    return false;
  }

  /**
   * 연결선 표시를 위해 선택 프레임의 이전/다음 프레임이 속한 페이지를 pin/unpin한다.
   *
   * 선택 프레임 자신은 화면에 보이므로 이미 마운트되어 있다. 연결선의 양 끝 세그먼트
   * (이전 프레임→선택, 선택→다음 프레임)를 그리려면 스레드에서 인접한 프레임의
   * 페이지가 마운트되어 있어야 한다 — 그 페이지 id만 pin하고, 더 이상 필요 없는
   * 이전 pin은 해제한다. pin/unpin은 즉시 적용되며(pin→_apply) 스프레드 그룹
   * 폐포로 확장된다.
   *
   * @param selectedFrameId - 현재 선택된 문단 id
   * @param ids - 선택 프레임이 속한 스토리의 문단 id 배열 (스레드 순서)
   * @returns 없음
   * @throws 없음
   */
  private _syncThreadConnectorPins(selectedFrameId: string, ids: readonly string[]): void {
    const mountManager = this._mountManager;
    if (mountManager === null) return;

    const idx = ids.indexOf(selectedFrameId);
    if (idx === -1) {
      this._clearThreadConnectorPins();
      return;
    }

    const want = new Set<string>();
    for (const frameId of [selectedFrameId, ids[idx - 1], ids[idx + 1]]) {
      if (typeof frameId !== 'string') continue;
      const pageId = this._pageIdOfFrame(frameId);
      if (pageId !== null) want.add(pageId);
    }

    this._threadConnectorPinnedIds = this._syncPinSet(mountManager, this._threadConnectorPinnedIds, want);
  }

  /**
   * 이전/다음 pin 집합을 차분 동기화한다.
   *
   * 새 집합을 먼저 `pin()`한 뒤 빠진 id를 `unpin()`하여 중간 `_apply()` 호출 시
   * 새로 유지되어야 할 페이지가 동기적으로 언마운트되는 것을 방지한다.
   *
   * @param mountManager - 마운트 매니저 인스턴스
   * @param prev - 이전 pin 집합
   * @param next - 새 pin 집합
   * @returns 갱신된 pin 집합 (`next`)
   */
  private _syncPinSet(
    mountManager: PageMountManager,
    prev: ReadonlySet<string>,
    next: Set<string>,
  ): Set<string> {
    for (const id of next) {
      if (!prev.has(id)) mountManager.pin(id);
    }
    for (const id of prev) {
      if (!next.has(id)) mountManager.unpin(id);
    }
    return next;
  }

  /**
   * 연결선 pin 집합을 비운다 (선택 해제·연결선 숨김·스토리 미해당 시).
   *
   * @returns 없음
   * @throws 없음
   */
  private _clearThreadConnectorPins(): void {
    const mountManager = this._mountManager;
    if (mountManager !== null) {
      for (const id of this._threadConnectorPinnedIds) mountManager.unpin(id);
    }
    this._threadConnectorPinnedIds = new Set();
  }

  /**
   * 현재 포커스된 문단/이미지 요소가 속한 페이지를 pin/unpin한다.
   *
   * `EditManager._dispatch('focusChange')`는 호스트 리스너(`usePageMountManager`) 및
   * `_refreshThreadConnectors()`보다 먼저 `syncMountPins()`를 호출하므로, 선행
   * `_syncThreadConnectorPins` / `_clearThreadConnectorPins`의 `pin/unpin → _apply()`가
   * 방금 마운트한 포커스 면을 동기적으로 재-park하지 않도록 포커스 면을 먼저 pin한다.
   *
   * @returns 없음
   * @throws 없음
   */
  private _syncFocusedPagePin(): void {
    const mountManager = this._mountManager;
    if (mountManager === null) {
      this._focusedPagePinId = null;
      return;
    }
    const manager = this._editManager;
    const source: Element | null = manager?.focusedTextFrame ?? manager?.focusedImage ?? null;
    const nextPageId = source ? this._resolvePageIdOfElement(source) : null;
    if (nextPageId === this._focusedPagePinId) return;
    const prevPageId = this._focusedPagePinId;
    this._focusedPagePinId = nextPageId;
    if (nextPageId !== null) mountManager.pin(nextPageId);
    if (prevPageId !== null) mountManager.unpin(prevPageId);
  }

  /**
   * 현재 선택된 레이아웃 요소(`editManager.selectedLayouts`)가 속한 페이지를 pin/unpin한다.
   *
   * `EditManager._dispatchLayoutSelection()`은 호스트 리스너 및
   * `_refreshThreadConnectors()`보다 먼저 `syncMountPins()`를 호출하므로, 선행
   * `_clearThreadConnectorPins()` 등이 `_apply()`를 돌리기 전에 선택 면을 먼저 pin해
   * 원거리 스크롤 및 전환 중 선택 프레임 페이지의 동기적 언마운트를 방지한다.
   *
   * @returns 없음
   * @throws 없음
   */
  private _syncSelectedLayoutPins(): void {
    const mountManager = this._mountManager;
    if (mountManager === null) {
      this._selectedLayoutPinnedIds = new Set();
      return;
    }
    const nextIds = new Set<string>();
    for (const el of this._editManager?.selectedLayouts ?? []) {
      const pageId = this._resolvePageIdOfElement(el);
      if (pageId) nextIds.add(pageId);
    }
    this._selectedLayoutPinnedIds = this._syncPinSet(mountManager, this._selectedLayoutPinnedIds, nextIds);
  }

  /**
   * 요소가 속한 페이지 id를 조회한다 (DOM 조상 우선, 분리 시 엔진 트리 폴백).
   *
   * @param el - 대상 요소
   * @returns 페이지 id. 없으면 null
   * @throws 없음
   */
  private _resolvePageIdOfElement(el: Element): string | null {
    const domPageId = el.closest('x-layout-page')?.id;
    if (domPageId) return domPageId;
    if (el.id) {
      const byElId = this._pageIdOfFrame(el.id);
      if (byElId) return byElId;
    }
    const parentFrameId = el.closest('x-layout-frame')?.id;
    return parentFrameId ? this._pageIdOfFrame(parentFrameId) : null;
  }

  /**
   * 문단 id가 속한 페이지 id를 조회한다 (엔진 트리 기준 — parked 페이지도 포함).
   *
   * @param frameId - 문단 id
   * @returns 페이지 id. 없으면 null
   * @throws 없음
   */
  private _pageIdOfFrame(frameId: string): string | null {
    const engine = this._engine;
    if (!engine) return null;
    for (const pageEngine of engine.pageEngines) {
      if (pageEngine.findEngineById(frameId)) return pageEngine.data.id ?? null;
    }
    return null;
  }

  /**
   * 문서 레벨 연결선 오버레이(SVG)를 확보한다 — 문서 로컬 좌표, pointer-events none.
   *
   * @returns 오버레이 SVG
   * @throws 없음
   */
  private _ensureDocumentThreadConnectorLayer(): SVGSVGElement {
    if (this._documentThreadConnectorEl !== null && this._documentThreadConnectorEl.isConnected) {
      return this._documentThreadConnectorEl;
    }
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('thread-connector-layer');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.cssText = [
      'position: absolute',
      'left: 0',
      'top: 0',
      'width: 100%',
      'height: 100%',
      'overflow: visible',
      'pointer-events: none',
      `z-index: ${Z_INDEX_THREAD_CONNECTOR}`,
      'display: block',
    ].join(';');
    this._shadowRoot.appendChild(svg);
    this._documentThreadConnectorEl = svg;
    return svg;
  }

  /**
   * 문단 id의 소유 프레임 요소를 찾는다 (마운트된 경우만).
   *
   * @param textFrameId - 단락 id
   * @returns 컨테이너 프레임 요소. parked/미발견이면 null
   * @throws 없음
   */
  private _threadFrameElement(textFrameId: string): LayoutFrameElement | null {
    const para = this.ownerDocument.getElementById(textFrameId);
    const parent = para?.parentElement ?? null;
    return parent !== null && parent.localName === 'x-layout-frame'
      ? parent as LayoutFrameElement
      : null;
  }

  /**
   * 요소가 속한 페이지 요소를 찾는다 (조상 순회).
   *
   * @param el - 대상 요소
   * @returns 페이지 요소. 없으면 null
   * @throws 없음
   */
  private _threadPageOf(el: Element): LayoutPageElement | null {
    let node: Element | null = el;
    while (node) {
      if (node.localName === 'x-layout-page') return node as LayoutPageElement;
      node = node.parentElement;
    }
    return null;
  }

  /**
   * 문서 레벨 연결선 세그먼트(선 + 도착 화살표)를 그린다.
   *
   * @param layer - 오버레이 SVG
   * @param from - 시작점 (문서 로컬 px)
   * @param to - 도착점 (문서 로컬 px)
   * @returns 없음
   * @throws 없음
   */
  private _drawDocumentThreadSegment(
    layer: SVGSVGElement,
    from: { x: number; y: number },
    to: { x: number; y: number },
  ): void {
    const NS = 'http://www.w3.org/2000/svg';
    const line = document.createElementNS(NS, 'line');
    line.setAttribute('x1', from.x.toFixed(2));
    line.setAttribute('y1', from.y.toFixed(2));
    line.setAttribute('x2', to.x.toFixed(2));
    line.setAttribute('y2', to.y.toFixed(2));
    line.setAttribute('stroke', '#4a90d9');
    line.setAttribute('stroke-width', '1.5');
    line.setAttribute('data-thread-connector', '');
    layer.appendChild(line);

    const polygon = document.createElementNS(NS, 'polygon');
    const points = arrowPoints(from, to).map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
    polygon.setAttribute('points', points);
    polygon.setAttribute('fill', '#4a90d9');
    polygon.setAttribute('data-thread-connector', '');
    layer.appendChild(polygon);
  }

  /**
   * 페이지 위임 게이트용 — 문서 render()/layout() 시리즈 흡수 여부.
   * 흡수 중에는 페이지가 unsynced 판정(O(트리))을 실행하지 않는다.
   */
  get isThreadConfirmSuppressed(): boolean {
    return this._suppressThreadConfirm;
  }

  /**
   * 페이지 위임 게이트용 — 미동기화 스레드 프레임 존재 판정을 문서 스코프로
   * 수행한다. 페이지의 `ctx.engine`은 문서 소속 시 undefined이므로 검사
   * 주체는 문서 요소다.
   */
  hasUnsyncedThreadtextFrames(): boolean {
    return this._hasUnsyncedThreadtextFrames();
  }

  /**
   * 전체 페이지의 구조 변경 플래그를 세운다 — 페이지 재구축이 필요한
   * 문서 레벨 변경(paragraphStyle/textStyle 기본값 주입)용.
   */
  private _markAllPagesStructureDirty(): void {
    for (const page of this.items) {
      page._structureDirty = true;
    }
  }

  /**
   * 스레드 프레임 편집(타이핑) 전파 — 체인 재배치를 예약한다.
   *
   * @param sourcetextFrameId - 편집이 발생한 스레드 프레임 id
   * @param force - 변경 감지 스킵을 우회해 전체 재배치 (프레임 리사이즈 등 지오메트리 변경)
   * @param renderSources - 소스 프레임도 재렌더 (가시성 토글 — §8.3)
   */
  requestThreadRelayout(
    sourcetextFrameId: string,
    force: boolean = false,
    renderSources: boolean = false,
  ): void {
    if (!this._threadRelayoutSources) {
      const sources = new Set<string>();
      this._threadRelayoutSources = sources;
      this._threadRelayoutForce = force;
      this._threadRelayoutRenderSources = renderSources;
      queueMicrotask(() => {
        const carryForce = this._threadRelayoutForce;
        const carryRenderSources = this._threadRelayoutRenderSources;
        this._threadRelayoutSources = null;
        this._threadRelayoutForce = false;
        this._threadRelayoutRenderSources = false;
        this._flushThreadRelayout(sources, carryForce, carryRenderSources);
      });
    } else {
      if (force) this._threadRelayoutForce = true;
      if (renderSources) this._threadRelayoutRenderSources = true;
    }
    this._threadRelayoutSources.add(sourcetextFrameId);
  }

  /**
   * 예약된 스레드 체인 재배치를 실행한다 — 공용 coordinator 위임 (C-1).
   *
   * 본체 로직(writeback·동기화·렌더 범위·재진입 차단)은
   * `thread-relayout-coordinator.ts`가 소유한다. 재진입 차단 플래그는
   * 요소별 인스턴스 상태로 유지한다 (flush 중 파생 relayout 이월 계약 — E-2).
   *
   * @param sources - 편집이 발생한 프레임 id 집합
   * @param force - 변경 감지 스킵 우회 여부
   * @param renderSources - 소스 프레임도 재렌더할지 여부
   */
  private _flushThreadRelayout(
    sources: Set<string>,
    force: boolean = false,
    renderSources: boolean = false,
  ): void {
    if (this._threadRelayoutFlushing) return;
    this._threadRelayoutFlushing = true;
    try {
      flushThreadRelayout(this._threadRelayoutContext(), sources, force, renderSources);
    } finally {
      this._threadRelayoutFlushing = false;
    }
  }

  /** coordinator 주입 컨텍스트. */
  private _threadRelayoutContext(): StoryRelayoutContext {
    return {
      engine: this._engine,
      focusedTextFrameId: this._editManager.focusedTextFrame?.id,
      queryTextFrames: () => this.querySelectorAll<LayoutTextFrameElement>('x-layout-text-frame'),
    };
  }

  /**
   * 스레딩 프레임 DOM model을 엔진 트리 PE(스레드 배치 완료 상태)로 동기화한다
   * — 공용 coordinator 위임 (C-1).
   */
  private _syncThreadtextFramesToDom(): void {
    syncThreadtextFramesToDom(this._threadRelayoutContext());
  }

  /**
   * 스레드 프레임 중 엔진 트리 PE가 아직 스레드 배치가 적용되지 않은 것이 있는지
   * — 공용 coordinator 위임 (C-1).
   */
  private _hasUnsyncedThreadtextFrames(): boolean {
    return hasUnsyncedThreadtextFrames(this._threadRelayoutContext());
  }

  /**
   * PageData를 받아 `<x-layout-page>` 요소를 생성하여 추가하고, 생성된 요소를 반환한다.
   *
   * @param child - 추가할 페이지 데이터
   * @returns 생성된 LayoutPageElement
   */
  appendChildData(child: PageData): LayoutPageElement {
    const pageEl = document.createElement('x-layout-page') as LayoutPageElement;
    const { width, height, columns, gap, paddingTop, paddingRight, paddingBottom, paddingLeft, bleedTop, bleedRight, bleedBottom, bleedLeft, paragraphStyle, textStyle, ...rest } = child;
    pageEl.data = {
      ...rest,
      width: width ?? this._width,
      height: height ?? this._height,
      columns: columns ?? this._columns,
      gap: gap ?? this._gap,
      paddingTop: paddingTop ?? this._paddingTop,
      paddingRight: paddingRight ?? this._paddingRight,
      paddingBottom: paddingBottom ?? this._paddingBottom,
      paddingLeft: paddingLeft ?? this._paddingLeft,
      ...(isPositiveFiniteNumber(bleedTop ?? this._bleedTop) && { bleedTop: bleedTop ?? this._bleedTop }),
      ...(isPositiveFiniteNumber(bleedRight ?? this._bleedRight) && { bleedRight: bleedRight ?? this._bleedRight }),
      ...(isPositiveFiniteNumber(bleedBottom ?? this._bleedBottom) && { bleedBottom: bleedBottom ?? this._bleedBottom }),
      ...(isPositiveFiniteNumber(bleedLeft ?? this._bleedLeft) && { bleedLeft: bleedLeft ?? this._bleedLeft }),
      paragraphStyle: paragraphStyle ?? this._paragraphStyle,
      textStyle: textStyle ?? this._textStyle,
    };
    this.appendChild(pageEl);
    pageEl.bleedGuideVisible = this._bleedGuideVisible;
    pageEl.visibleGuide = this._visibleGuide;
    this.layout();
    return pageEl;
  }

  /**
   * 데이터 기반 자식 페이지 삭제.
   *
   * @param id - 삭제할 페이지의 id
   */
  removeChildData(id: string): void {
    if (this._parkedPages.has(id)) {
      this._parkedPages.delete(id);
      this.querySelector(`div[${PARKED_PAGE_ATTR}="${CSS.escape(id)}"]`)?.remove();
    }
    const child = this.items.find(e => e.id === id);
    if (!child) return;
    Element.prototype.remove.call(child);
    this.layout();
    this.render();
  }

  /**
   * 페이지 요소를 DOM에서 분리하고 보관한다 (DOM 가상화 — 페이지 단위).
   *
   * 보관소는 요소 참조만 유지한다 — 페이지 엔진(`LayoutPageElement.engine`)이
   * 분리 중에도 계속 살아 있고 스레드 writeback이 그 상태를 갱신하므로,
   * park 시점 데이터 스냅숏을 별도로 저장하면 제2의 진실 소스가 되어 수집 시
   * 엔진 상태를 롤백시킨다 (감사 A-3). 수집 경로는 `element.data`
   * (engine.extractData)를 읽는다.
   *
   * @param id - 분리할 페이지의 id
   * @returns 생성된 플레이스홀더. 이미 보관 중이면 기존 플레이스홀더,
   *   대상이 없으면 `null`
   */
  parkPage(id: string): HTMLDivElement | null {
    if (this._parkedPages.has(id)) {
      return this.querySelector<HTMLDivElement>(`div[${PARKED_PAGE_ATTR}="${CSS.escape(id)}"]`);
    }
    const child = this.items.find(e => e.id === id);
    if (!child) return null;
    // 보관 경계에서 pending 개별 setter 변경을 커밋한다 — 수집 경로가
    // element.data(= engine.extractData)를 읽는데 extractData는 dirty를
    // 자가 치유하지 않고 throw한다 (DirtyPendingError 계약 — flush-then-read).
    // 스냅숏 저장은 제2의 진실 소스라 금지 (감사 A-3).
    child.engine?.ensureCommitted();
    const placeholder = document.createElement('div');
    placeholder.setAttribute(PARKED_PAGE_ATTR, id);
    child.replaceWith(placeholder);
    this._parkedPages.set(id, { element: child });
    return placeholder;
  }

  /**
   * 보관된 페이지 요소를 플레이스홀더 자리에 복원한다.
   *
   * 복원된 페이지는 재마운트 상태라 재구축 대상으로 마킹한다 — 이전 루프에서
   * 소각된 `_structureDirty`가 복원 경로에서 재세팅되어야 다음 문서
   * layout()이 플레이스홀더→실제 요소 전환을 엔진 트리에 반영한다.
   *
   * @param id - 복원할 페이지의 id
   * @returns 복원된 페이지 요소. 보관 내역이 없고 이미 마운트되어 있으면 그 요소,
   *   둘 다 없으면 `null`
   */
  unparkPage(id: string): LayoutPageElement | null {
    const parked = this._parkedPages.get(id);
    if (!parked) return this.items.find(e => e.id === id) ?? null;
    const placeholder = this.querySelector<HTMLElement>(`div[${PARKED_PAGE_ATTR}="${CSS.escape(id)}"]`);
    if (placeholder) {
      // 분리 중 스프레드 변경 시 _layoutPageOrder는 placeholder 좌표만 갱신하고
      // 분리 요소는 이전 좌표를 유지한다 — placeholder의 최신 좌표를 복사해
      // stale 좌표로 복귀하는 것을 방지한다 (스프레드 변경 후 재마운트 페이지가
      // 이전 행에 잔류하는 회귀).
      const elStyle = parked.element.style;
      const phStyle = placeholder.style;
      elStyle.position = phStyle.position;
      elStyle.left = phStyle.left;
      elStyle.top = phStyle.top;
      placeholder.replaceWith(parked.element);
    } else {
      this.appendChild(parked.element);
    }
    this._parkedPages.delete(id);
    parked.element._structureDirty = true;
    parked.element.bleedGuideVisible = this._bleedGuideVisible;
    parked.element.visibleGuide = this._visibleGuide;
    return parked.element;
  }

  /**
   * 현재 보관 중인(언마운트된) 페이지 id 목록을 반환한다.
   */
  get parkedPageIds(): string[] {
    return [...this._parkedPages.keys()];
  }

  set data(data: DocumentData) {
    // 문서 요소 자신의 id는 자동 생성하지 않는다 — HTML 마크업이 부여한
    // id(`<x-layout-document id="doc">`)를 data 주입이 난수로 덮어쓰면
    // document.getElementById가 요소를 못 찾는다.
    this._rebuildingChildren = true;
    this._pendingData = data;
    try {
      if (data.id !== undefined) this.id = data.id;
      if (data.width !== undefined) this._width = data.width;
      if (data.height !== undefined) this._height = data.height;
      if (data.columns !== undefined) this._columns = data.columns;
      if (data.gap !== undefined) this._gap = data.gap;
      if (data.paddingTop !== undefined) this._paddingTop = data.paddingTop;
      if (data.paddingRight !== undefined) this._paddingRight = data.paddingRight;
      if (data.paddingBottom !== undefined) this._paddingBottom = data.paddingBottom;
      if (data.paddingLeft !== undefined) this._paddingLeft = data.paddingLeft;
      this._pageStart = data.pageStart ?? 'right';
      this._slotMode = data.slotMode === 'positional' ? 'positional' : 'page-number';
      if (data.spreadPages !== undefined) this._spreadPages = data.spreadPages;
      if (data.paragraphStyle !== undefined) this._paragraphStyle = data.paragraphStyle;
      if (data.textStyle !== undefined) this._textStyle = data.textStyle;
      this._styleName = data.styleName && data.styleName.trim().length > 0 ? data.styleName.trim() : undefined;
      const prevColors = this._colors;
      const prevInkManager = this._inkManager;
      const prevMixedInkGroups = this._mixedInkGroups;
      this._styles = data.styles && data.styles.length > 0 ? data.styles : undefined;
      this._colors = data.colors && Object.keys(data.colors).length > 0 ? data.colors : undefined;
      this._mixedInkGroups = data.mixedInkGroups && data.mixedInkGroups.length > 0 ? data.mixedInkGroups : undefined;
      this._inkManager = data.inkManager;
      this._lists = data.lists && data.lists.length > 0 ? data.lists : undefined;
      if (data.colors !== undefined) {
        void ColorRegistry.getInstance().init(data.colors).catch(() => {});
      } else if (prevColors !== undefined) {
        void ColorRegistry.getInstance().init({}).catch(() => {});
      } else if (
        data.inkManager !== undefined ||
        prevInkManager !== undefined ||
        data.mixedInkGroups !== undefined ||
        prevMixedInkGroups !== undefined
      ) {
        ColorRegistry.getInstance().bumpStyleRevision();
      }
      this._threads = data.stories;
      this._tableStories = data.tableStories && data.tableStories.length > 0 ? data.tableStories : undefined;
      this._masters = data.masters;
      this._defaultMasterId = data.defaultMasterId;
      this._masterVariableContext = data._masterVariableContext;
      this._longDocData = {
        ...(data.textAnchors !== undefined && { textAnchors: data.textAnchors }),
        ...(data.crossReferences !== undefined && { crossReferences: data.crossReferences }),
        ...(data.crossReferenceFormats !== undefined && { crossReferenceFormats: data.crossReferenceFormats }),
        ...(data.tocStyles !== undefined && { tocStyles: data.tocStyles }),
        ...(data.tocInstances !== undefined && { tocInstances: data.tocInstances }),
        ...(data.indexTopics !== undefined && { indexTopics: data.indexTopics }),
        ...(data.indexMarkers !== undefined && { indexMarkers: data.indexMarkers }),
        ...(data.indexOptions !== undefined && { indexOptions: data.indexOptions }),
        ...(data.indexSortMode !== undefined && { indexSortMode: data.indexSortMode }),
        ...(data.footnotes !== undefined && { footnotes: data.footnotes }),
        ...(data.footnoteOptions !== undefined && { footnoteOptions: data.footnoteOptions }),
        ...(data.endnotes !== undefined && { endnotes: data.endnotes }),
        ...(data.endnoteOptions !== undefined && { endnoteOptions: data.endnoteOptions }),
      };
      this._outputMode = data.outputMode;
      this._bleedTop = isPositiveFiniteNumber(data.bleedTop) ? data.bleedTop : 0;
      this._bleedRight = isPositiveFiniteNumber(data.bleedRight) ? data.bleedRight : 0;
      this._bleedBottom = isPositiveFiniteNumber(data.bleedBottom) ? data.bleedBottom : 0;
      this._bleedLeft = isPositiveFiniteNumber(data.bleedLeft) ? data.bleedLeft : 0;

      const normalized = normalizeDocumentData(data);
      const docData: DocumentData = {
        ...normalized,
        ...(this.id && { id: this.id }),
        pageStart: this._pageStart,
        spreadPages: this._spreadPages,
        width: this._width,
        height: this._height,
        columns: this._columns,
        gap: this._gap,
        ...(this._threads !== undefined && { stories: this._threads }),
        ...(this._tableStories !== undefined && this._tableStories.length > 0 && { tableStories: this._tableStories }),
        paragraphStyle: this._paragraphStyle,
        textStyle: this._textStyle,
        ...(this._styleName !== undefined && { styleName: this._styleName }),
      };
      const res = this.resources;
      if (!this._engine) {
        this._engine = DocumentEngine.create(
          docData,
          res.fontLoader,
          res.colorRegistry,
          this._ppm,
        );
        this._engine.crossPageSpan = this._crossPageSpan;
        this._engine.viewGutterEnabled = true;
      } else {
        this._engine.data = docData;
        this._engine.ppm = this._ppm;
      }
      this._deferDisplayPass = this._progressiveOptions.enabled;
      const existingPages = this.items;
      const existingById = new Map<string, LayoutPageElement>();
      for (const page of existingPages) {
        if (page.id) existingById.set(page.id, page);
      }

      // 정규화된 pages로 reconcile — 레거시 입력(children 루트)은
      // 1원소 pages로 래핑되어 자식 유실 없이 복원된다.
      const pages = normalized.pages ?? [];
      const usedIds = new Set<string>();

      // ── (1) 재질화 + 데이터 갱신 (순서 무관) ──────────────────────────
      // id 기준으로 요소를 재사용한다(엔진 상태·커서·이미지 캐시 보존). park된
      // 페이지는 DOM을 재생성하지 않고 요소 props만 갱신한다(A-3). 새 페이지는
      // 생성해 append한다. 각 페이지의 DOM 노드(마운트 요소 또는 parked
      // placeholder)를 nodeById에 기록해 아래 (2) 재배치에서 사용한다.
      const nodeById = new Map<string, HTMLElement>();
      for (const child of pages) {
        // 페이지 번호: auto(미지정) 페이지에는 번호를 주입하지 않는다.
        // 유효 번호는 `resolvePageEffectiveNumbers`가 단일 소스로 해석한다.
        const childId = child.id;
        if (childId && existingById.has(childId)) {
          const existingPage = existingById.get(childId)!;
          usedIds.add(childId);
          (existingPage as unknown as { _rebuildingChildren?: boolean })._rebuildingChildren = true;
          try {
            existingPage.data = child;
          } finally {
            (existingPage as unknown as { _rebuildingChildren?: boolean })._rebuildingChildren = false;
          }
          existingPage.bleedGuideVisible = this._bleedGuideVisible;
          existingPage.visibleGuide = this._visibleGuide;
          nodeById.set(childId, existingPage);
        } else if (childId && this._parkedPages.has(childId)) {
          // G1(가상화): 분리 보관 중인 페이지는 DOM을 재생성하지 않는다.
          // 요소 props만 갱신한다 — 스냅숏은 없고 엔진이 진실 소스다 (A-3).
          const parked = this._parkedPages.get(childId)!;
          usedIds.add(childId);
          parked.element.data = child;
          parked.element.bleedGuideVisible = this._bleedGuideVisible;
          parked.element.visibleGuide = this._visibleGuide;
          // A-4: placeholder도 순서에 맞춰 이동한다 — 아래 (2) 앵커 재배치가
          // placeholder를 mounted 페이지와 동일한 노드로 다룬다.
          const placeholder = this.querySelector<HTMLDivElement>(
            `div[${PARKED_PAGE_ATTR}="${CSS.escape(childId)}"]`,
          );
          if (placeholder) nodeById.set(childId, placeholder);
        } else {
          const pageEl = document.createElement('x-layout-page') as LayoutPageElement;
          pageEl.data = child;
          this.appendChild(pageEl);
          pageEl.bleedGuideVisible = this._bleedGuideVisible;
          pageEl.visibleGuide = this._visibleGuide;
          if (childId) {
            usedIds.add(childId);
            nodeById.set(childId, pageEl);
          }
        }
      }

      // ── (2) 순서 재배치 — 앵커 기반 insertBefore ──────────────────────
      // appendChild(끝 이동) + 고정 스냅숏 skip은 루프가 진행되며 DOM 순서가
      // 바뀐 뒤에도 옛 스냅숏(`existingPages[i]`)과 비교해 skip을 오탐해 순서를
      // 깨뜨렸다(예: [A,B,C]→[B,A,C]가 [C,B,A]로 수집됨). 대신 "직전에 배치한
      // 노드 바로 뒤"에 insertBefore하는 앵커 방식은 임의 순열에서 구조적으로
      // 올바른 순서를 만들고, 이미 순서대로면 이동 0회로 undo/redo 패스트패스를
      // 보존한다.
      let anchor: HTMLElement | null = null;
      for (const child of pages) {
        const node = child.id !== undefined ? nodeById.get(child.id) : undefined;
        if (node === undefined) continue;
        if (anchor === null) {
          if (this.firstElementChild !== node) this.insertBefore(node, this.firstElementChild);
        } else if (anchor.nextElementSibling !== node) {
          this.insertBefore(node, anchor.nextElementSibling);
        }
        anchor = node;
      }

      for (const page of existingPages) {
        if (page.id && !usedIds.has(page.id)) {
          Element.prototype.remove.call(page);
        }
      }

      // 보관 중인데 새 data.pages에 없는 페이지(보관 중 삭제)는 보관소와
      // 플레이스홀더를 함께 정리한다.
      if (this._parkedPages.size > 0) {
        const childIds = new Set(pages.map(c => c.id));
        for (const parkedId of [...this._parkedPages.keys()]) {
          if (!childIds.has(parkedId)) {
            this._parkedPages.delete(parkedId);
            this.querySelector(`div[${PARKED_PAGE_ATTR}="${CSS.escape(parkedId)}"]`)?.remove();
          }
        }
      }

      this._rebuildingChildren = true;
      try {
        this.layout();
      } finally {
        this._rebuildingChildren = false;
      }
      this._deferDisplayPass = false;
      if (this._progressiveOptions.enabled) {
        this._enqueueDisplayPass();
        this.render();
      } else {
        this.render();
      }
    } finally {
      this._rebuildingChildren = false;
      this._pendingData = null;
      this._deferDisplayPass = false;
    }
  }

  get data() {
    if (this._rebuildingChildren && this._pendingData) {
      return this._pendingData;
    }
    if (this._engine?.extractData) return this._engine.extractData;
    return this._rawData();
  }

  _rawData() {
    // 장문 레지스트리 — `_layoutStructure`와 동일 계약: 엔진이 있으면 엔진을
    // 단일 소스로 읽고(커밋된 노트 본문이 살아있는 데이터는 엔진에만 있다),
    // 엔진 미생성 시에만 요소 스냅샷 폴백을 쓴다.
    const liveLongDoc: DocumentData = (this._engine !== undefined
      ? this._engine.data
      : this._longDocData) as DocumentData;
    return {
      ...(this.id && { id: this.id }),
      width: this._width,
      height: this._height,
      columns: this._columns,
      gap: this._gap,
      paddingTop: this._paddingTop,
      paddingRight: this._paddingRight,
      paddingBottom: this._paddingBottom,
      paddingLeft: this._paddingLeft,
      pageStart: this._pageStart,
      spreadPages: this._spreadPages,
      ...(this._slotMode === 'positional' && { slotMode: 'positional' as const }),
      ...(this._outputMode !== undefined && { outputMode: this._outputMode }),
      ...(isPositiveFiniteNumber(this._bleedTop) && { bleedTop: this._bleedTop }),
      ...(isPositiveFiniteNumber(this._bleedRight) && { bleedRight: this._bleedRight }),
      ...(isPositiveFiniteNumber(this._bleedBottom) && { bleedBottom: this._bleedBottom }),
      ...(isPositiveFiniteNumber(this._bleedLeft) && { bleedLeft: this._bleedLeft }),
      paragraphStyle: this.paragraphStyle,
      textStyle: this.textStyle,
      ...(this._styleName !== undefined && { styleName: this._styleName }),
      ...(this._styles !== undefined && this._styles.length > 0 && { styles: this._styles }),
      ...(this._colors !== undefined && Object.keys(this._colors).length > 0 && { colors: this._colors }),
      ...(this._mixedInkGroups !== undefined && this._mixedInkGroups.length > 0 && { mixedInkGroups: this._mixedInkGroups }),
      ...(this._inkManager !== undefined && { inkManager: this._inkManager }),
      ...(this._lists !== undefined && this._lists.length > 0 && { lists: this._lists }),
      ...(this._masters && this._masters.length > 0 && { masters: this._masters }),
      ...(this._defaultMasterId !== undefined && { defaultMasterId: this._defaultMasterId }),
      ...(this._threads !== undefined && { stories: this._threads }),
      ...(this._tableStories !== undefined && this._tableStories.length > 0 && { tableStories: this._tableStories }),
      ...(liveLongDoc.textAnchors !== undefined && { textAnchors: liveLongDoc.textAnchors }),
      ...(liveLongDoc.crossReferences !== undefined && { crossReferences: liveLongDoc.crossReferences }),
      ...(liveLongDoc.crossReferenceFormats !== undefined && { crossReferenceFormats: liveLongDoc.crossReferenceFormats }),
      ...(liveLongDoc.tocStyles !== undefined && { tocStyles: liveLongDoc.tocStyles }),
      ...(liveLongDoc.tocInstances !== undefined && { tocInstances: liveLongDoc.tocInstances }),
      ...(liveLongDoc.indexTopics !== undefined && { indexTopics: liveLongDoc.indexTopics }),
      ...(liveLongDoc.indexMarkers !== undefined && { indexMarkers: liveLongDoc.indexMarkers }),
      ...(liveLongDoc.indexOptions !== undefined && { indexOptions: liveLongDoc.indexOptions }),
      ...(liveLongDoc.indexSortMode !== undefined && { indexSortMode: liveLongDoc.indexSortMode }),
      ...(liveLongDoc.footnotes !== undefined && { footnotes: liveLongDoc.footnotes }),
      ...(liveLongDoc.footnoteOptions !== undefined && { footnoteOptions: liveLongDoc.footnoteOptions }),
      ...(liveLongDoc.endnotes !== undefined && { endnotes: liveLongDoc.endnotes }),
      ...(liveLongDoc.endnoteOptions !== undefined && { endnoteOptions: liveLongDoc.endnoteOptions }),
      pages: this._collectPagesData(),
    }
  }

  get paragraphStyle() { return this._paragraphStyle; }
  get textStyle() { return this._textStyle; }
  get styleName(): string | undefined { return this._styleName; }
  /** 스레딩 정의 (옵셔널) */
  get stories() { return this._threads; }

  /**
   * 스레딩 정의를 갱신하고 체인을 재배치한다 (스레드 편집 커밋 단일 경로).
   *
   * 전체 `layout()`(페이지 reconcile) 없이 엔진 스토리만 교체한 뒤 체인 재배치 ·
   * DOM 동기화 · 영향 프레임 렌더를 수행한다. 스토리에서 방출된 프레임은 빈
   * 비-스레드 상태로 초기화된다 (feed-forward가 주입한 story 전체 텍스트의
   * 중복 표시 방지). 미연결 상태에서는 `_threads`만 저장하고 다음 `layout()`이
   * 주입한다.
   *
   * @param value - 새 스토리 배열 (undefined/빈 배열이면 스레딩 해제)
   * @throws 없음
   *
   * @example
   * ```ts
   * // 수동 링크 결과 커밋 (EditManager.linkTextFrames 내부 경로와 동일)
   * docEl.stories = linkResult.stories;
   * ```
   */
  set stories(value: StoryData[] | undefined) {
    const engine = this._engine;
    const previous = engine?.data.stories ?? [];
    const previousIds = collectStoryFrameIds(previous);
    this._threads = value;
    if (!engine) return;

    const nextIds = collectStoryFrameIds(value ?? []);
    const releasedIds: string[] = [];
    for (const id of previousIds) {
      if (!nextIds.has(id)) releasedIds.push(id);
    }

    engine.data = { ...engine.data, stories: value };
    this._relayoutThreads();
    this._syncThreadtextFramesToDom();
    if (releasedIds.length > 0) {
      releaseThreadFrames(engine, releasedIds, (id) =>
        this.querySelector<LayoutTextFrameElement>(`#${CSS.escape(id)}`) ?? undefined,
      );
    }

    const releasedSet = new Set(releasedIds);
    this.querySelectorAll<LayoutTextFrameElement>('x-layout-text-frame').forEach((para) => {
      if (para.engine?.isThreadtextFrame || (para.id !== '' && releasedSet.has(para.id))) {
        para.render();
      }
      (para.parentElement as (HTMLElement & { refreshThreadPorts?: () => void }) | null)
        ?.refreshThreadPorts?.();
    });
  }

  /** 다중 페이지 표 스레딩 체인. */
  get tableStories(): TableStoryData[] | undefined {
    return this._engine?.data.tableStories ?? this._tableStories;
  }

  set tableStories(value: TableStoryData[] | undefined) {
    this._tableStories = value && value.length > 0 ? value : undefined;
    const engine = this._engine;
    if (!engine) return;
    const { tableStories: _prev, ...rest } = engine.data;
    engine.data = {
      ...rest,
      ...(this._tableStories ? { tableStories: this._tableStories } : {}),
    };
    engine.layout();
    this._syncTableStoriesToDom();
  }

  /**
   * 분할 표 조각에서 편집된 TableData를 마스터 TableData에 역매핑하고
   * 전체 체인의 DOM 조각을 재동기화한다.
   */
  syncTableStoryFromFragment(frameId: string, fragmentTable: TableData): boolean {
    const engine = this._engine;
    if (!engine || !engine.getTableFragmentMeta(frameId)) return false;
    engine.syncTableStoryFromFragment(frameId, fragmentTable);
    this._tableStories = engine.data.tableStories;
    this._syncTableStoriesToDom();
    return true;
  }

  private _findFrameElementById(fid: string): LayoutFrameElement | null {
    const escaped = CSS.escape(fid);
    const direct = this.querySelector<LayoutFrameElement>(`#${escaped}`);
    if (direct) return direct;
    for (const { element } of this._parkedPages.values()) {
      const parkedFrame = element.querySelector<LayoutFrameElement>(`#${escaped}`);
      if (parkedFrame) return parkedFrame;
    }
    return null;
  }

  /**
   * 엔진의 `tableStories` 레이아웃 결과를 각 프레임 DOM `<x-layout-table>`에 반영한다.
   */
  private _syncTableStoriesToDom(): void {
    const engine = this._engine;
    if (!engine) return;
    const tableStories = engine.data.tableStories ?? [];
    for (const story of tableStories) {
      for (const fid of story.frameIds) {
        const frameEl = this._findFrameElementById(fid);
        const fe = engine.findEngineById(fid);
        if (!frameEl || !(fe instanceof FrameEngine)) continue;
        const te = fe.childEngines.find((e): e is TableEngine => e instanceof TableEngine);
        let tableEl = Array.from(frameEl.children).find(
          (c): c is HTMLElement & { data: TableData; layout?: () => void; render?: () => Promise<void> } =>
            c.localName === 'x-layout-table',
        );
        if (!te) {
          if (tableEl) {
            tableEl.remove();
            frameEl.layout();
            (frameEl as HTMLElement & { refreshThreadPorts?: () => void }).refreshThreadPorts?.();
          }
          continue;
        }
        const nextTableData = te.extractData;
        const created = !tableEl;
        if (!tableEl) {
          tableEl = this.ownerDocument.createElement('x-layout-table') as HTMLElement & {
            data: TableData;
            layout?: () => void;
            render?: () => Promise<void>;
          };
          frameEl.appendChild(tableEl);
        }
        tableEl.data = nextTableData;
        if (created) {
          frameEl.layout();
        }
        (frameEl as HTMLElement & { refreshThreadPorts?: () => void }).refreshThreadPorts?.();
      }
    }
  }

  /** 문서 기준 용지 너비 (mm) — 새 페이지 추가 시 기본값 */
  get width() { return this._width; }
  /** 문서 기준 용지 높이 (mm) — 새 페이지 추가 시 기본값 */
  get height() { return this._height; }
  /** 문서 기준 컬럼 그리드 — 새 페이지 추가 시 기본값 */
  get columns() { return this._columns; }
  /** 문서 기준 컬럼 간격 — 새 페이지 추가 시 기본값 */
  get gap() { return this._gap; }
  /** 문서 기준 상단 여백 — 새 페이지 추가 시 기본값 */
  get paddingTop() { return this._paddingTop; }
  /** 문서 기준 우측 여백 — 새 페이지 추가 시 기본값 */
  get paddingRight() { return this._paddingRight; }
  /** 문서 기준 하단 여백 — 새 페이지 추가 시 기본값 */
  get paddingBottom() { return this._paddingBottom; }
  /** 문서 기준 좌측 여백 — 새 페이지 추가 시 기본값 */
  get paddingLeft() { return this._paddingLeft; }
  /** @deprecated round-trip 호환 보존용 — 펼친면 슬롯 계산에서 읽지 않는다. */
  get pageStart() { return this._pageStart; }
  /** 펼친면 구성 페이지 수 (1 기본 — 단면) */
  get spreadPages() { return this._spreadPages; }

  get visibleGuide() { return this._visibleGuide; }
  get type() { return 'document' as const; }
  get zIndex() { return 0; }

  /**
   * EditManagerHost 문서 식별 계약 (E-1).
   *
   * EditManager의 스레드 엔진 해석(`_storyEngine`)이 duck-typing
   * `type === 'document'` 우회 판정 대신 이 메서드로 문서 루트를 식별한다.
   * @returns 문서 호스트이므로 항상 true
   */
  isDocumentHost(): boolean { return true; }

  set visibleGuide(value: boolean) {
    if (this._visibleGuide === value) return;
    this._visibleGuide = value;
    for (const page of this.items) {
      page.visibleGuide = value;
    }
  }

  /** bleed 가이드 라인 표시 여부 (기본 false — 페이지 요소로 전파 전용). */
  get bleedGuideVisible() { return this._bleedGuideVisible; }

  set bleedGuideVisible(value: boolean) {
    if (this._bleedGuideVisible === value) return;
    this._bleedGuideVisible = value;
    for (const page of this.items) {
      page.bleedGuideVisible = value;
    }
    this._syncSpreadBackdrops();
  }

  /**
   * ③′ 시분할 표시 패스 활성화 여부.
   *
   * `true`면 초기 로드·풀 리플로우의 표시 패스(`page.render()`)를 페이지
   * 단위 청크로 분할해 비동기 펌프로 처리한다. 엔진 구축은 동기 유지 —
   * `layout()` 반환 시점에 엔진·스레드·스냅샷 읽기가 완결된다.
   * `false`/`undefined`는 기존 동기 경로(byte-identical).
   *
   * 세터는 플래그만 갱신한다 — 재배치/재렌더를 트리거하지 않는다. 세션 중
   * 해제하면 남은 대기열을 동기로 소진해 즉시 일관 상태로 수렴한다.
   */
  get progressive(): boolean { return this._progressive === true; }

  /** 페이지 요소의 표시 패스 억제 게이트 — 문서 `data` 세터 reconcile 중에만 true. */
  get isDisplayPassDeferred(): boolean { return this._deferDisplayPass; }

  set progressive(value: boolean) {
    if (this._progressive === value) return;
    this._progressive = value;
    this._progressiveOptions = resolveProgressiveOptions(value);
    if (!this._progressiveOptions.enabled && (this._displayPassQueue.size > 0 || this._deferDisplayPass)) {
      this.flushProgressiveLayout();
    }
  }

  /**
   * 다중 면 걸침(스팬) 활성화 여부. 기본 OFF (ENGINE.md § 14 D-21).
   *
   * 게이트는 엔진 레이아웃 패스 안에 있으므로, 토글 시 재레이아웃해야 해석
   * 결과가 즉시 반영된다. OFF에서는 스팬 해석이 즉시 반환되어 비걸침 문서가
   * 기존 동작과 byte-identical을 유지한다.
   */
  get crossPageSpan(): boolean { return this._crossPageSpan; }

  set crossPageSpan(value: boolean) {
    const next = value === true;
    if (this._crossPageSpan === next) return;
    this._crossPageSpan = next;
    if (!this._engine) return;
    this._engine.crossPageSpan = next;
    this.layout();
  }

  set paragraphStyle(value: ParagraphStyle) {
    if (this._paragraphStyle === value) return;
    this._paragraphStyle = value;
    this._markAllPagesStructureDirty();
    this.layout();
    if (this._progressiveOptions.enabled) {
      this._enqueueDisplayPass();
      void this.render();
    } else {
      this.render();
    }
  }

  set textStyle(value: TextStyle) {
    if (this._textStyle === value) return;
    this._textStyle = value;
    this._markAllPagesStructureDirty();
    this.layout();
    if (this._progressiveOptions.enabled) {
      this._enqueueDisplayPass();
      void this.render();
    } else {
      this.render();
    }
  }
}

customElements.define('x-layout-document', LayoutDocumentElement);
