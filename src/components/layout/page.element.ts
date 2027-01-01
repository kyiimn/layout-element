import { Z_INDEX_TYPE_LABEL, Z_INDEX_THREAD_CONNECTOR, Z_INDEX_LOCKUP_BOX, Z_INDEX_BLEED_GUIDE, Z_INDEX_USER_GUIDE, Z_INDEX_SMART_GUIDE, Z_INDEX_TEXT_HIGHLIGHT, BLEED_GUIDE_TRIM_BORDER, BLEED_GUIDE_BOX_BORDER, MARGIN_GUIDE_BORDER, PARKED_PAGE_ATTR } from "@/constants";
import { PageData, PageGuide, ParagraphStyle, TextStyle, FrameData, Font, CMYKColorSet, StoryData } from "@/types";
import { normalizePageGuides } from "@/engine";
import { isPositiveFiniteNumber } from "@/engine/color-resolver";
import type { TextHighlightItem } from "@/types";
import type { ActiveSmartGuide } from "@/edit/snap-engine";
import { LayoutFrameElement } from "./frame.element";
import { LayoutTextFrameElement } from "./text-frame.element";
import { LayoutImageElement } from "./image.element";
import { LayoutGuideColumnElement } from "./guide-column.element";
import type { LayoutTableElement } from "./table.element";
import type { LayoutDocumentElement } from "./document.element";
import type { FlipLayoutOptions } from "@/engine";
import { EditManager } from "@/edit/edit-manager";
import type { EditManagerHost } from "@/edit/edit-manager-host";
import { PageEngine, FrameEngine, DocumentEngine, applyTransform } from "@/engine";
import { collectStoryFrameIds } from "@/engine";
import type { FontLoaderEngine, ColorRegistryEngine, ParsedFont, GridCalculatorEngine, AbsTransform } from "@/engine";
import { FontLoader } from "@/resource/font-loader";
import { ColorRegistry } from "@/resource/color-registry";
import { flushThreadRelayout, syncThreadtextFramesToDom, hasUnsyncedThreadtextFrames, type StoryRelayoutContext } from "@/utils/thread-relayout-coordinator";
import { releaseThreadFrames } from "@/utils/release-thread-frames";
import { arrowPoints, resolveThreadConnectorChain } from "@/utils/thread-connector";
import { measurePpm } from "@/utils/measure-ppm";
import { genUUID, transformMmRectCorners } from "@/utils";
import { updateLockupBoxOverlay } from "@/utils/lockup-box";

/** 찾기/바꾸기 일반 매치 하이라이트 채우기 (반투명 노란 계열). */
const TEXT_HIGHLIGHT_FIND_FILL = "rgba(250, 204, 21, 0.32)";
/** 찾기/바꾸기 활성 매치 하이라이트 채우기 (반투명 주황 계열). */
const TEXT_HIGHLIGHT_ACTIVE_FILL = "rgba(251, 146, 60, 0.48)";
/** 상호 참조 패널 hover 하이라이트 채우기 (반투명 파랑 계열 — 찾기/바꾸기와 시각 구분). */
const TEXT_HIGHLIGHT_CROSS_REF_FILL = "rgba(59, 130, 246, 0.30)";

const isIdentityAbsTransform = (t: AbsTransform | undefined): boolean =>
  t === undefined ||
  (t.a === 1 && t.b === 0 && t.c === 0 && t.d === 1 && t.e === 0 && t.f === 0);

/**
 * `FontLoader` 싱글톤을 `FontLoaderEngine` 인터페이스로 래핑하는 어댑터.
 *
 * 브라우저 환경에서 `FontLoader`가 `FontFace` 등록과 opentype.js 파싱을
 * 모두 수행하므로, 엔진 계층에 메트릭 조회만 위임한다.
 */
export class FontLoaderSingletonAdapter implements FontLoaderEngine {
  private _fl: FontLoader;

  constructor(fl: FontLoader) {
    this._fl = fl;
  }

  get ready(): boolean {
    return this._fl.ready;
  }

  async init(fonts: Font[]): Promise<void> {
    await this._fl.init(fonts);
  }

  getParsedFont(fontName?: string): ParsedFont | null {
    return this._fl.getParsedFont(fontName) as unknown as ParsedFont | null;
  }

  getFontFamily(fontName?: string): string {
    return this._fl.getFontFamily(fontName);
  }
}

/**
 * `ColorRegistry` 싱글톤을 `ColorRegistryEngine` 인터페이스로 래핑하는 어댑터.
 */
export class ColorRegistrySingletonAdapter implements ColorRegistryEngine {
  private _cr: ColorRegistry;

  constructor(cr: ColorRegistry) {
    this._cr = cr;
  }

  get ready(): boolean {
    return this._cr.ready;
  }

  get revision(): number {
    return this._cr.revision;
  }

  init(colorSet: CMYKColorSet): void {
    void this._cr.init(colorSet);
  }

  get(name: string): { c: number; m: number; y: number; k: number } {
    return this._cr.get(name);
  }

  getCSSColor(name: string, tint?: number): string {
    return this._cr.getCSSColor(name, tint);
  }

  getPrintColorSpec(name: string, options?: import("@/types").PrintColorSpecOptions): import("@/types").PrintColorSpec {
    return this._cr.getPrintColorSpec(name, options);
  }

  isSpot(name: string): boolean {
    return this._cr.isSpot(name);
  }

  getSwatch(name: string): import("@/types").BaseColorSwatch | import("@/types").TintColorSwatch | import("@/types").MixedInkColorSwatch | undefined {
    return this._cr.getSwatch(name);
  }

  getOpacityHex(opacity: number): string {
    return this._cr.getOpacityHex(opacity);
  }
}

/**
 * 문서 루트 요소. `<x-layout-page>` 커스텀 엘리먼트.
 *
 * `PageData`를 받아 전체 렌더링 파이프라인을 조율한다.
 *
 * 렌더링 파이프라인:
 * 1. `renderLayout()` - 동기. DOM 트리 구축, 자식 프레임 생성, `GridCalculator` 생성
 * 2. `renderImage()` - 비동기. 이미지 로딩 및 `<canvas>` 크롭, 재귀 전파
 * 3. `renderText()` - 동기. 텍스트 래핑, 컬럼 엘리먼트 생성
 *
 * 주요 책임:
 * - `ColorRegistry`, `FontLoader` 싱글턴 초기화
 * - 최상위 `InheritStyle` 생성 및 자식에게 전파
 * - 컬럼 가이드(`<x-layout-guide-column>`) 렌더링
 */
export class LayoutPageElement extends HTMLElement implements EditManagerHost {
  private _engine?: PageEngine;
  private _ppm: number = 0;

  private _shadowRoot: ShadowRoot;
  private _root?: HTMLDivElement;

  /** 걸침 관여 면 여부 (§8.1) — containment 완화 상태. */
  private _spanActive = false;
  private _labelEl: HTMLDivElement | null = null;

  /** bleed > 0 면 여부 — containment 완화 상태 (가이드 토글과 무관, T3). */
  private _bleedActive = false;

  /** bleed 4면 (mm). `data` 세터에서 설정, 표시는 `_displayBleed()`가 내부 변을 0으로 클램프. */
  private _bleedTop = 0;
  private _bleedRight = 0;
  private _bleedBottom = 0;
  private _bleedLeft = 0;

  /**
   * 제본(무선·양장) 인접 경계 방향. 스프레드 행 내 인접 면 쪽 변을 가리킨다.
   * 문서 요소(`_layoutPageOrder`)가 행·슬롯으로 판정해 주입한다 — 이 면만으로는
   * 알 수 없는 행 배치 컨텍스트다 (§4.3 제본 영역 표시). bleed > 0인 제본 변은
   * 절단선과 구분되는 이중선으로 그린다.
   */
  private _innerBleedEdges: ReadonlyArray<'left' | 'right'> = [];

  /** spreads 출력 모드 여부 (§18.6). true일 때만 인접(접힘) 변 bleed를 표시에서 클램프한다. */
  private _spreadsMode = false;

  /** bleed 가이드 라인 표시 토글 (기본 false — 콘텐츠 표시는 별개). */
  private _bleedGuideVisible = false;

  /** bleed trim(재단 실선) 경계 레이어 요소 (pointer-events none). */
  private _bleedTrimEl: HTMLDivElement | null = null;
  /** 개별 면 실제 bleed 박스 경계 레이어 요소 (pointer-events none). */
  private _bleedBoxEl: HTMLDivElement | null = null;
  /** 페이지 여백(편집 가능 영역) 점선 가이드 요소 (pointer-events none). */
  private _marginGuideEl: HTMLDivElement | null = null;

  /** `data` 세터에서 자식을 재구축할 때 observer 중복 트리거를 방지하는 플래그. */
  private _rebuildingChildren = false;

  /** `_rebuildingChildren`이 true인 동안 getter가 반환할 캐시된 데이터. */
  private _pendingData: PageData | null = null;

  /** 마스터 페이지 메타데이터 (omit-when-*) */
  private _masterId: string | undefined = undefined;
  private _marginOverridden: boolean | undefined = undefined;
  private _overriddenMasterFrameIds: string[] | undefined = undefined;
  private _detachedMasterFrameIds: string[] | undefined = undefined;
  private _sectionName: string | undefined = undefined;
  private _styleName: string | undefined = undefined;

  /**
   * 가상화로 DOM에서 분리된 페이지 프레임 보관소 (G1 방어).
   *
   * `parkPage()`가 프레임 요소를 `PARKED_PAGE_ATTR` 플레이스홀더로 교체하고
   * 요소+스냅샷 데이터를 여기에 보관한다. 보관된 페이지는 `data` setter의
   * DOM 재생성 대상에서 제외되지만, `_collectChildrenData()`가 엔진
   * `childrenData`에 합류시켜 엔진 트리·스레딩·printPostData는 완결을 유지한다.
   */
  private _parkedPages = new Map<string, { element: LayoutFrameElement }>();

  private _visibleGuide: boolean;

  private _width: number = 0;
  private _height: number = 0;
  private _paddingTop: number = 0;
  private _paddingBottom: number = 0;
  private _paddingLeft: number = 0;
  private _paddingRight: number = 0;

  private _columns: number | number[] = 1;
  private _gap: number | number[] = 0;
  private _pageNumber?: number;

  private _paragraphStyle: ParagraphStyle = {};
  private _textStyle: TextStyle = {};

  /** 스레딩 정의 (옵셔널). `data` 세터에서 설정되어 엔진에 전달된다. */
  private _threads?: StoryData[];

  /** 스레드 연결선 오버레이 (페이지 로컬 SVG — 선택 스토리 체인 시각화). */
  private _threadConnectorEl: SVGSVGElement | null = null;

  /** lockup 묶음 박스 오버레이 (페이지 로컬 SVG — 선택 lockup 유닛 시각화). */
  private _lockupBoxEl: SVGSVGElement | null = null;

  /** 사용자 가이드선 목록 (페이지 trim (0,0) 기준 mm, omit-when-empty). */
  private _guides: PageGuide[] | undefined = undefined;

  /** 강조 표시 중인 가이드선 ID (드래그/호버 시). */
  private _highlightedGuideId: string | null = null;

  /** 피처 플래그(`rulersAndGuides: false`)에 의한 사용자 가이드선 렌더 억제 여부. */
  private _userGuidesSuppressed = false;

  /** 사용자 가이드선 오버레이 (페이지 로컬 SVG, pointer-events: none). */
  private _userGuideLayerEl: SVGSVGElement | null = null;

  /** 스마트 가이드 스냅 선 오버레이 (페이지 로컬 SVG, pointer-events: none). */
  private _smartGuideLayerEl: SVGSVGElement | null = null;

  /** 찾기/바꾸기 텍스트 하이라이트 오버레이 (페이지 로컬 SVG, pointer-events: none). */
  private _textHighlightLayerEl: SVGSVGElement | null = null;
  private _textHighlightItems: TextHighlightItem[] = [];

  /**
   * 페이지 구조 변경 플래그 — 문서 `layout()`의 페이지 루프 게이트가 소비한다.
   *
   * 페이지 데이터 주입(`set data`), 페이지 프로퍼티 setter, 자식 데이터
   * 증감(`appendChildData`/`removeChildData`)이 세우고, `layout()`이 소각한다.
   * 문서 루프는 이 플래그(또는 엔진 dirty)가 있는 페이지만 `_layoutStructure()`
   * 재실행한다.
   */
  _structureDirty = true;

  /** 스레드 체인 재배치 예약 소스(편집 프레임 id) 집합. 마이크로태스크에서 소비. */
  private _threadRelayoutSources: Set<string> | null = null;
  private _threadRelayoutFlushing = false;
  /** 예약된 flush 중 force(지오메트리 변경) 요청 여부 — 소스와 함께 이월된다. */
  private _threadRelayoutForce = false;
  /** 표시/숨김 토글처럼 소스 프레임도 재렌더해야 하는 요청인지. */
  private _threadRelayoutRenderSources = false;

  /**
   * 독립 루트용 암묵 문서 엔진. 문서 요소 아래가 아닌 페이지가 stories를
   * 가지면 문서 스코프 조정을 위해 사용한다 (스레드 단일 소유 원칙 유지 —
   * PageEngine이 아닌 DocumentEngine이 스레드를 소유).
   */
  private _threadDocEngine?: DocumentEngine;

  /**
   * 이 문서 요소 전용 EditManager 인스턴스.
   *
   * constructor에서 생성되어 요소 생명주기 내내 존재한다.
   * 하위 frame/textFrame 요소들은 parent 체인을 통해 이 인스턴스에 접근한다.
   */
  private _editManager: EditManager | null = null;

  /**
   * 이 페이지가 소속된 문서(또는 자기 자신이 루트일 때 자기 자신)의
   * EditManager 인스턴스를 반환한다.
   *
   * 문서(`<x-layout-document>`) 아래에 있으면 문서의 인스턴스를 위임받고,
   * 독립 루트(레거시 단일 페이지 구성)이면 자기 자신의 인스턴스를 소유한다.
   *
   * @returns EditManager 인스턴스.
   */
  get editManager(): EditManager {
    const docEl = this._findDocumentElement();
    if (docEl) return docEl.editManager;
    if (!this._editManager) {
      this._editManager = new EditManager(this);
    }
    return this._editManager;
  }

  /**
   * 부모 체인을 타고 소속 문서 요소를 찾는다.
   *
   * @returns 문서 요소. 문서 아래가 아니면 `null`.
   */
  _findDocumentElement(): LayoutDocumentElement | null {
    // localName + 메서드 존재 여부로 판정한다 (instanceof 금지 —
    // document.element와 순환 참조 회피. 메서드 검사는 모듈 평가 순서상
    // page가 먼저 upgrade되어 조상이 아직 미승인 plain Element인 경우를
    // 제외한다 — 이 경우 standalone 경로로 동작하고 문서 upgrade 후 재확정).
    let el: Element | null = this.parentElement;
    while (el) {
      if (el.localName === 'x-layout-document'
        && typeof (el as unknown as { confirmThreadChain?: unknown }).confirmThreadChain === 'function') {
        return el as unknown as LayoutDocumentElement;
      }
      el = el.parentElement;
    }
    return null;
  }

  /**
   * 이 문서 요소에 연결된 PageEngine 인스턴스를 반환한다.
   *
   * 엔진은 `connectedCallback`에서 ppm 측정 후 생성되며,
   * 하위 frame/textFrame 요소들이 엔진 트리에 접근할 수 있도록 한다.
   *
   * @returns PageEngine 인스턴스. 연결 전이면 undefined.
   */
  get engine(): PageEngine | undefined { return this._engine; }

  /**
   * 분리(park) 중 DOM 자식 구조를 페이지 엔진에 반영하는 **폴백** 경로.
   *
   * 정상 경로는 `data` setter가 분리 상태에서 `childrenData`를 직접 재구축한다
   * (중첩·테이블·텍스트 포함). 이 메서드는 data setter를 거치지 않은 직접 DOM
   * 변이를 위해 최상위 프레임 ID 집합이 다를 때만 재구축한다.
   *
   * @returns 없음
   * @throws 없음 — 엔진 부재 시 no-op
   */
  _syncParkedChildrenToEngine(): void {
    const engine = this._engine;
    if (!engine) return;
    const domIds = this.items.map((e) => e.id);
    const engineIds = engine.childFrameEngines.map((e) => e.data.id ?? '');
    const same = domIds.length === engineIds.length && domIds.every((id, i) => id === engineIds[i]);
    if (same) return;
    engine.childrenData = this.items.map((e) => e._rawData());
    engine.layout();
  }

  /**
   * 걸침 프레임 관여 면의 containment 완화 (§8.1, C-4).
   *
   * 걸침 프레임은 소유 면 호스트 박스를 넘어 페인트되므로 `paint` 클립을
   * 해제해야 한다. `layout` containment는 유지한다 — 자식 배치 계산은
   * 페이지 내부에서 끝난다.
   */
  setSpanActive(active: boolean): void {
    if (this._spanActive === active) return;
    this._spanActive = active;
    this._refreshContainment();
  }

  /**
   * 페인트 containment 단일 소스 — 스팬 관여 면 또는 유효 bleed > 0 면은
   * 페인트 클립을 해제한다 (§4.2).
   *
   * 값은 기존 스팬 경로가 검증한 `'style'`을 그대로 따른다. 이 줄이 유일한
   * containment 결정 지점이다 — `setSpanActive`와 bleed 갱신 모두 여기를 거친다.
   */
  private _refreshContainment(): void {
    const relaxed = this._spanActive || this._bleedActive;
    if (this._root) this._root.style.contain = relaxed ? 'style' : 'layout paint style';
  }

  /**
   * 편집 화면 표시용 유효 bleed (mm).
   *
   * spreads 모드에서는 InDesign 스프레드 뷰와 동일하게 **접힘(인접) 변 bleed를
   * 표시에서 제외**한다 — 접힘은 자르지 않으므로 bleed가 없다(§18.2). pages(면
   * 단위) 모드에서는 각 면이 별도 PDF 페이지이므로 인접 변도 bleed 경계가 존재해
   * 4면 전부 표시한다. `_innerBleedEdges`(문서 요소가 행·슬롯으로 판정해 주입)에
   * 속한 변은 spreads 모드에서만 0으로 클램프한다. **PDF 출력 경로는 이 헬퍼를
   * 쓰지 않는다** (pdf-gen은 내부 bleed를 보존한다 — §5.3·T7).
   *
   * @returns 표시용 유효 bleed 4면 (spreads 모드의 접힘 변만 0)
   * @throws 없음
   */
  private _displayBleed(): { top: number; right: number; bottom: number; left: number } {
    const isLeftInner = this._spreadsMode && this._innerBleedEdges.includes('left');
    const isRightInner = this._spreadsMode && this._innerBleedEdges.includes('right');
    return {
      top: this._bleedTop,
      right: isRightInner ? 0 : this._bleedRight,
      bottom: this._bleedBottom,
      left: isLeftInner ? 0 : this._bleedLeft,
    };
  }

  /**
   * bleed trim(재단 실선) 및 개별 면 실제 bleed 박스 경계 라인을 렌더링한다 (§4.3).
   *
   * bleed가 전부 0이거나 `bleedGuideVisible`이 false면 요소를 제거한다.
   * 스프레드 외곽 점선 경계는 문서 요소(`_syncSpreadBackdrops`)가 그리고,
   * 페이지는 면 단위 trim 실선(`[data-bleed-trim]`)과 각 면의 실제 유효 bleed
   * 박스(`[data-bleed-box]`, InDesign식 붉은 실선)를 그린다. spreads 모드에서는
   * `_displayBleed()`가 접힘(인접) 변을 0으로 클램프하므로 면 사이에는 그리지 않는다.
   * guide-column 선례대로 `pointer-events: none` + 배경 레벨 z-index다.
   */
  private _renderBleedGuide(): void {
    const b = this._displayBleed();
    const bt = isPositiveFiniteNumber(b.top) ? b.top : 0;
    const br = isPositiveFiniteNumber(b.right) ? b.right : 0;
    const bb = isPositiveFiniteNumber(b.bottom) ? b.bottom : 0;
    const bl = isPositiveFiniteNumber(b.left) ? b.left : 0;
    const active = isPositiveFiniteNumber(bt) || isPositiveFiniteNumber(br)
      || isPositiveFiniteNumber(bb) || isPositiveFiniteNumber(bl);
    if (!active || !this._bleedGuideVisible || !this._root) {
      if (this._bleedTrimEl) {
        this._bleedTrimEl.remove();
        this._bleedTrimEl = null;
      }
      if (this._bleedBoxEl) {
        this._bleedBoxEl.remove();
        this._bleedBoxEl = null;
      }
      return;
    }

    const slot = this._root.querySelector('slot');
    if (!this._bleedTrimEl) {
      this._bleedTrimEl = document.createElement('div');
      this._bleedTrimEl.setAttribute('data-bleed-trim', '');
      this._bleedTrimEl.style.cssText = [
        'position: absolute',
        'box-sizing: border-box',
        'background: transparent',
        'pointer-events: none',
        `z-index: ${Z_INDEX_BLEED_GUIDE}`,
      ].join(';');
      this._root.insertBefore(this._bleedTrimEl, slot);
    }

    if (!this._bleedBoxEl) {
      this._bleedBoxEl = document.createElement('div');
      this._bleedBoxEl.setAttribute('data-bleed-box', '');
      this._bleedBoxEl.style.cssText = [
        'position: absolute',
        'box-sizing: border-box',
        'background: transparent',
        'pointer-events: none',
        `z-index: ${Z_INDEX_BLEED_GUIDE}`,
      ].join(';');
      this._root.insertBefore(this._bleedBoxEl, slot);
    }

    const trimEl = this._bleedTrimEl;
    // InDesign식 — 바깥 변에만 trim 경계선을 그린다. spreads 모드의 접힘(내부) 변은
    // 표시용 유효 bleed가 0이므로 선이 그려지지 않는다(접힘은 재단하지 않음).
    trimEl.style.left = '0mm';
    trimEl.style.top = '0mm';
    trimEl.style.width = `${this._width}mm`;
    trimEl.style.height = `${this._height}mm`;
    trimEl.style.borderTop = isPositiveFiniteNumber(bt) ? BLEED_GUIDE_TRIM_BORDER : '0 none';
    trimEl.style.borderRight = isPositiveFiniteNumber(br) ? BLEED_GUIDE_TRIM_BORDER : '0 none';
    trimEl.style.borderBottom = isPositiveFiniteNumber(bb) ? BLEED_GUIDE_TRIM_BORDER : '0 none';
    trimEl.style.borderLeft = isPositiveFiniteNumber(bl) ? BLEED_GUIDE_TRIM_BORDER : '0 none';

    const boxEl = this._bleedBoxEl;
    boxEl.style.left = `${-bl}mm`;
    boxEl.style.top = `${-bt}mm`;
    boxEl.style.width = `${this._width + bl + br}mm`;
    boxEl.style.height = `${this._height + bt + bb}mm`;
    boxEl.style.borderTop = isPositiveFiniteNumber(bt) ? BLEED_GUIDE_BOX_BORDER : '0 none';
    boxEl.style.borderRight = isPositiveFiniteNumber(br) ? BLEED_GUIDE_BOX_BORDER : '0 none';
    boxEl.style.borderBottom = isPositiveFiniteNumber(bb) ? BLEED_GUIDE_BOX_BORDER : '0 none';
    boxEl.style.borderLeft = isPositiveFiniteNumber(bl) ? BLEED_GUIDE_BOX_BORDER : '0 none';
  }

  /**
   * 페이지 여백(편집 가능 영역) 경계 점선 가이드를 렌더링한다.
   *
   * `visibleGuide`가 false이거나 4면 여백이 모두 0이면 요소를 제거한다.
   */
  private _renderMarginGuide(): void {
    const hasMargin = this._paddingTop > 0 || this._paddingRight > 0 || this._paddingBottom > 0 || this._paddingLeft > 0;
    const editableW = this._width - this._paddingLeft - this._paddingRight;
    const editableH = this._height - this._paddingTop - this._paddingBottom;
    if (!this._visibleGuide || !hasMargin || editableW <= 0 || editableH <= 0 || !this._root) {
      if (this._marginGuideEl) {
        this._marginGuideEl.remove();
        this._marginGuideEl = null;
      }
      return;
    }

    const slot = this._root.querySelector('slot');
    if (!this._marginGuideEl) {
      this._marginGuideEl = document.createElement('div');
      this._marginGuideEl.setAttribute('data-margin-guide', '');
      this._marginGuideEl.style.cssText = [
        'position: absolute',
        'box-sizing: border-box',
        'background: transparent',
        'pointer-events: none',
        `border: ${MARGIN_GUIDE_BORDER}`,
        `z-index: ${Z_INDEX_BLEED_GUIDE}`,
      ].join(';');
      this._root.insertBefore(this._marginGuideEl, slot);
    }

    this._marginGuideEl.style.left = `${this._paddingLeft}mm`;
    this._marginGuideEl.style.top = `${this._paddingTop}mm`;
    this._marginGuideEl.style.width = `${editableW}mm`;
    this._marginGuideEl.style.height = `${editableH}mm`;
  }

  /**
   * 이 문서의 GridCalculatorEngine을 반환한다 (엔진 기반).
   *
   * @returns GridCalculatorEngine. 엔진이 없으면 undefined.
   */
  get model(): GridCalculatorEngine | undefined { return this._engine?.gridCalculator; }

  /**
   * 측정된 pixels-per-mm 값을 반환한다.
   *
   * @returns ppm 값. 측정 전이면 0.
   */
  get ppm(): number { return this._ppm; }

  /**
   * ppm을 무효화하고 재측정한다.
   * 줌 레벨 변경이나 CSS transform 후 호출해야 한다.
   */
  resetPpm(): void {
    this._ppm = 0;
    if (this._engine) {
      this._measurePpm();
      this._engine.ppm = this._ppm;
    }
  }

  constructor() {
    super();

    this._shadowRoot = this.attachShadow({ mode: "open" });
    this._visibleGuide = true;
  }

  connectedCallback() {
    this._measurePpm();
    // 문서 아래 페이지는 문서 요소가 전역 리스너를 소유한다 (중복 Tab 이동 방지).
    // 독립 루트일 때만 자체 등록한다.
    if (this._findDocumentElement()) {
      // 문서 편입 전(미연결 상태)에 실수로 생성된 단독 EditManager가 있으면 즉시 해제한다.
      if (this._editManager) {
        this._editManager.reset();
        this._editManager = null;
      }
    } else {
      this.addEventListener('mousedown', this._onPlaceGunMouseDown);
      window.addEventListener('keydown', this._onWindowKeyDown, true);
    }
    this.layout();
    if (this._isDisplayPassDeferred()) return;
    this.render();
  }

  disconnectedCallback() {
    this.removeEventListener('mousedown', this._onPlaceGunMouseDown);
    window.removeEventListener('keydown', this._onWindowKeyDown, true);
    if (this._editManager) this._editManager.reset();
  }

  private _onWindowKeyDown = (event: KeyboardEvent): void => {
    if (this._findDocumentElement()) return;
    const path = event.composedPath();
    const inTable = path.some((el) => el instanceof HTMLElement && el.closest('x-layout-table'));
    const hasSelectedFrameInTd = this.editManager.selectedLayouts.some(frame =>
      frame instanceof HTMLElement && frame.closest('x-layout-td')
    );

    if (event.key === 'F5') {
      if (this.editManager.layoutEditMode && (inTable || hasSelectedFrameInTd)) {
        event.preventDefault();
      }
    }
    if (event.altKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      if (!hasSelectedFrameInTd) return;
      const focusedTable = this._findFocusedTable();
      if (focusedTable) {
        const kc = (focusedTable as unknown as { keyboardController?: { selection: unknown } }).keyboardController;
        if (kc && kc.selection) {
          event.preventDefault();
        }
      }
    }
    if (event.key === 'Tab') {
      const active = document.activeElement;
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLButtonElement || active instanceof HTMLSelectElement) {
        return;
      }
      // textFrame shadow DOM 내부의 편집 textarea: activeElement은 host로
      // retarget되므로 위 검사를 통과한다. composedPath()[0]이 실제 이벤트
      // 대상(편집 textarea)인지 검사하여 TextEditController가 Tab을 처리하게 한다.
      const target = event.composedPath()[0];
      if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
        return;
      }
      const handled = this.editManager.navigateByTab(event.shiftKey);
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
  };

  private _findFocusedTable(): LayoutTableElement | null {
    const focused = this.editManager.focusedTextFrame;
    if (!focused) return null;
    const td = focused.closest('x-layout-td');
    if (!td) return null;
    const table = td.closest('x-layout-table');
    return table as LayoutTableElement | null;
  }

  /**
   * Place Gun 활성 상태일 때 document 빈 공간 mousedown을 EditManager에 위임한다.
   *
   * frame 자식에서 발생한 mousedown은 frame의 `_onPlaceGunMouseDown`이 먼저 처리하고
   * `stopPropagation`을 호출하므로 여기에 도달하지 않는다.
   * element 항목은 빈 공간에 새 프레임을 배치하고, text/image 항목은 페이지 내 Primary 프레임을 탐색한다.
   */
  private _onPlaceGunMouseDown = (event: MouseEvent): void => {
    if (this._findDocumentElement()) return;
    const manager = this.editManager;
    if (!manager.placeGunActive) return;
    const nextItem = manager.placeGunItems[0];
    if (!nextItem) return;
    if (
      nextItem.contentType !== 'element'
      && nextItem.contentType !== 'text'
      && nextItem.contentType !== 'image'
    ) {
      return;
    }
    manager.handlePlaceGunDocumentMouseDown(this, event);
  };

  private _measurePpm(): void {
    if (this._ppm > 0) return;
    this._ppm = measurePpm('LayoutPageElement');
  }

  /**
   * 구조 계산: PageEngine 데이터 할당 및 엔진 생성/갱신.
   * 내부 전용. `layout()`에서만 호출된다.
   */
  private _layoutStructure() {
    if (!this.isConnected) return null;

    this._measurePpm();

    const hostDoc = this._findDocumentElement();
    const hostRes = hostDoc?.resources;
    const fontLoader = hostRes?.fontLoader ?? new FontLoaderSingletonAdapter(FontLoader.getInstance());
    const colorRegistry = hostRes?.colorRegistry ?? new ColorRegistrySingletonAdapter(ColorRegistry.getInstance());
    const docData: PageData = {
      id: this.id,
      width: this._width,
      height: this._height,
      paddingTop: this._paddingTop,
      paddingBottom: this._paddingBottom,
      paddingLeft: this._paddingLeft,
      paddingRight: this._paddingRight,
      ...(isPositiveFiniteNumber(this._bleedTop) && { bleedTop: this._bleedTop }),
      ...(isPositiveFiniteNumber(this._bleedRight) && { bleedRight: this._bleedRight }),
      ...(isPositiveFiniteNumber(this._bleedBottom) && { bleedBottom: this._bleedBottom }),
      ...(isPositiveFiniteNumber(this._bleedLeft) && { bleedLeft: this._bleedLeft }),
      columns: this._columns,
      gap: this._gap,
      ...(this._pageNumber !== undefined && { pageNumber: this._pageNumber }),
      paragraphStyle: this._paragraphStyle,
      textStyle: this._textStyle,
      ...(this._styleName ? { styleName: this._styleName } : {}),
      stories: this._threads,
      ...(this._masterId !== undefined && { masterId: this._masterId }),
      ...(this._marginOverridden === true && { marginOverridden: true }),
      ...(this._overriddenMasterFrameIds && this._overriddenMasterFrameIds.length > 0 && { overriddenMasterFrameIds: this._overriddenMasterFrameIds }),
      ...(this._detachedMasterFrameIds && this._detachedMasterFrameIds.length > 0 && { detachedMasterFrameIds: this._detachedMasterFrameIds }),
      ...(this._sectionName ? { sectionName: this._sectionName } : {}),
    };
    if (!this._engine) {
      this._engine = PageEngine.create(docData, fontLoader, colorRegistry, this._ppm);
    } else {
      this._engine.data = docData;
      this._engine.ppm = this._ppm;
    }

    this._engine.childrenData = this._collectChildrenData();
    this._engine.layout();

    if (this._engine.newEnginesCreated) {
      this._syncEngineIdsToDom();
    }

    return this;
  }

  /**
   * 엔진 `childrenData`를 조립한다. 마운트된 프레임는 DOM 순서의 `_rawData()`를,
   * 분리 보관(park)된 페이지는 플레이스홀더 위치의 보관 요소 `data`
   * (engine.extractData)를 사용한다.
   *
   * 플레이스홀더가 원래 DOM 인덱스에 남아 있으므로 엔진 자식 순서는 가상화
   * 여부와 무관하게 항상 문서 순서와 일치한다. 보관 페이지가 하나도 없으면
   * 기존 경로(`items.map`)와 byte-identical한 결과를 반환한다.
   *
   * 보관소는 요소 참조만 유지한다 — 보관 중에도 프레임 엔진이 살아 있고
   * park 시점 스냅숏을 저장하면 수집 시 엔진 상태를 롤백시킨다 (감사 A-3).
   *
   * @returns 엔진에 전달할 최상위 프레임 데이터 배열
   */
  private _collectChildrenData(): FrameData[] {
    if (this._parkedPages.size === 0) {
      return this.items
        .filter(e => !e.hasAttribute('data-master-projected'))
        .map(e => e._rawData());
    }
    const out: FrameData[] = [];
    for (const node of Array.from(this.childNodes)) {
      if (node.nodeName === 'X-LAYOUT-FRAME') {
        if (!(node as Element).hasAttribute('data-master-projected')) {
          out.push((node as unknown as LayoutFrameElement)._rawData());
        }
        } else if (node instanceof HTMLDivElement) {
          const parkedId = node.getAttribute(PARKED_PAGE_ATTR);
          if (parkedId) {
            const parked = this._parkedPages.get(parkedId);
            if (parked) {
            // flush-then-read: extractData는 dirty를 자가 치유하지 않고
            // throw한다. reconcile 사이클 중 data setter가 보관 요소 엔진에
            // pending을 남길 수 있어 수집 시점에 커밋한다. 스냅숏 저장은
            // 제2의 진실 소스라 금지 (감사 A-3).
            // 커밋 2단계: (1) ensureCommitted — Frame/Image/Table을 타입별 커밋.
            // (2) PE pending 직접 커밋 — ensureCommitted는 편집 세션(rAF
            // 디바운스) 소유 PE를 건너뛰지만 parked 요소는 컨트롤러가 destroy된
            // detached 상태라 소유 경쟁이 없으므로 layoutText()로 커밋한다.
            this._engine?.ensureCommitted();
            for (const p of parked.element.querySelectorAll('x-layout-text-frame')) {
              const eng = (p as LayoutTextFrameElement).engine;
              if (eng?.hasPendingChanges) eng.layoutText();
            }
            out.push(parked.element.data as FrameData);
            }
          }
        }
    }
    return out;
  }

  /**
   * 엔진 트리의 id를 DOM 자식 요소에 동기화한다.
   * PageEngine._buildFrameEngine이 FrameData.id가 없을 때 generateEngineId()로
   * id를 발급한다. 이 id를 DOM 요소에 write-back하여,
   * 자식 connectedCallback의 findFrameEngineById(this.id)가 정상 작동하도록 한다.
   */
  private _syncEngineIdsToDom(): void {
    if (!this._engine) return;
    const engineFramees = this._engine.childFrameEngines;
    // G1(가상화): 보관 페이지는 DOM에 없으므로 위치 기반 매칭이 어긋난다.
    // id 기반 매칭으로 전환한다 — 보관 항목은 스킵하고, id 없는 DOM 프레임에
    // 엔진이 발급한 id를 write-back하는 기존 동작은 폴백으로 유지한다.
    // 보관 페이지의 id는 park 시점에 항상 존재하므로 폴백과 충돌하지 않는다.
    const domById = new Map<string, LayoutFrameElement>();
    const idLessDom: LayoutFrameElement[] = [];
    for (const frame of this.items) {
      if (frame.id) domById.set(frame.id, frame);
      else idLessDom.push(frame);
    }
    let idLessIdx = 0;
    for (const engineFrame of engineFramees) {
      const engineId = engineFrame.data.id;
      if (!engineId) continue;
      const domFrame = domById.get(engineId);
      if (domFrame) {
        this._syncEngineIdsToDomRecursive(engineFrame, domFrame);
        continue;
      }
      if (this._parkedPages.has(engineId)) continue;
      const target = idLessIdx < idLessDom.length ? idLessDom[idLessIdx++] : undefined;
      if (target) {
        target.id = engineId;
        this._syncEngineIdsToDomRecursive(engineFrame, target);
      }
    }
  }

  private _syncEngineIdsToDomRecursive(engineFrame: FrameEngine, domFrame: LayoutFrameElement): void {
    const engineChildren = engineFrame.childEngines;
    const domChildren = Array.from(domFrame.children).filter(
      (c): c is HTMLElement => c.localName === 'x-layout-frame' || c.localName === 'x-layout-text-frame'
        || c.localName === 'x-layout-image' || c.localName === 'x-layout-table',
    );
    for (let i = 0; i < engineChildren.length && i < domChildren.length; i++) {
      const engineChild = engineChildren[i];
      const domChild = domChildren[i];
      let engineId: string | undefined;
      if ('id' in engineChild && engineChild.id !== undefined) {
        engineId = engineChild.id;
      } else if ('data' in engineChild && engineChild.data?.id !== undefined) {
        engineId = engineChild.data.id;
      }
      if (engineId && domChild.id !== engineId) {
        domChild.id = engineId;
      }
      if (engineChild instanceof FrameEngine && domChild instanceof LayoutFrameElement) {
        this._syncEngineIdsToDomRecursive(engineChild, domChild);
      }
    }
  }

  /**
   * CSS 스타일 적용: shadow DOM 내의 `:host` 규칙과 루트 div 스타일을 생성/갱신한다.
   * 내부 전용. `layout()`에서만 호출된다.
   */
  private _applyStyle() {
    if (!this._shadowRoot.querySelector(":scope > style")) {
      const styleEl = document.createElement('style');
      this._shadowRoot.appendChild(styleEl);
      if (!styleEl.sheet) throw new Error("stylesheet is not initialized");

      styleEl.sheet.insertRule(":host {}", 0);
      styleEl.sheet.insertRule("@media screen { :host([reparent-target]) { box-shadow: #ff9800 0px 0px 0px 2px inset; } }", 1);
      styleEl.sheet.insertRule("@media print { [data-margin-guide], [data-bleed-trim], [data-bleed-box], [data-user-guides], [data-smart-guides] { display: none !important; } }", 2);
      styleEl.sheet.insertRule('@media screen { .type-label { position: absolute; top: 0; left: 0; padding: 2px 6px; color: #fff; font-family: "Wanted Sans Variable"; font-size: 12px; line-height: 1.3; pointer-events: none; user-select: none; cursor: default; z-index: ' + Z_INDEX_TYPE_LABEL + '; display: none; white-space: nowrap; } }', 2);
      styleEl.sheet.insertRule('@media screen { :host([reparent-target]) .type-label { display: block; background: rgba(255, 152, 0, 0.85); } }', 3);
      const rule = styleEl.sheet.cssRules[0] as CSSStyleRule;
      Object.assign<CSSStyleDeclaration, Partial<CSSStyleDeclaration>>(
        rule.style,
        {
          display: 'inline-flex',
          position: 'relative',
          userSelect: 'none',
        }
      );
      rule.style.setProperty('height', 'fit-content', 'important');
      rule.style.setProperty('width', 'fit-content', 'important');
      // InDesign 스프레드 뷰와 동일하게, trim 흰 배경은 `:host`가 소유한다.
      // 인접 면의 이 불투명 배경이 내부(거터) bleed 콘텐츠를 덮어 편집 중에는
      // 내부 bleed가 보이지 않게 한다(내부 bleed는 단일 페이지 PDF 내보내기에서만 채워짐).
      rule.style.setProperty('background-color', '#ffffff', 'important');
    }

    if (!this._root) {
      this._root = document.createElement('div');
      this._shadowRoot.appendChild(this._root);

      this._labelEl = document.createElement('div');
      this._labelEl.classList.add('type-label');
      this._labelEl.textContent = '지면';
      this._root.appendChild(this._labelEl);

      this._shadowRoot.appendChild(document.createElement('slot'));
    }
    Object.assign<CSSStyleDeclaration, Partial<CSSStyleDeclaration>>(
      this._root.style,
      {
        boxSizing: 'border-box',
        display: 'inline-block',
        position: 'relative',
        height: `${this._height}mm`,
        width: `${this._width}mm`,
      }
    );
    // L-3 (감사 §6.4a — 화면 렌더링 이점): 페이지 내부의 레이아웃·페인트를
    // 페이지 경계로 한정한다. 페이지는 명시 mm 크기를 가지고 자식의 변이가
    // 이웃 페이지에 역영향을 주지 않으므로 containment의 전제가 성립한다.
    // 이득은 JS 시간이 아니라 브라우저 페인트·컴포지트 범위 클립이므로 헤드리스
    // 벤치마크로는 측정되지 않는다 (사용자 판정 — 실제 화면에서 체감 검증).
    // paint 클립 범위는 루트 div이고 걸침 돌출은 페이지 안쪽이므로 걸침표
    // 시각 계약과 충돌하지 않음은 verify-hanging-punctuation-browser 11P로 확인.
    // 걸침 관여 면은 페인트 클립을 해제한 상태를 레이아웃마다 유지한다 —
    // `setSpanActive`의 early-return이 재적용을 막으므로 여기서 단일 소스로 반영한다.
    this._refreshContainment();
    this._renderBleedGuide();
    this._renderMarginGuide();
    this._renderUserGuides();
  }

  /**
   * 가이드 컬럼 요소 생성 및 스타일 적용.
   * 내부 전용. `layout()`에서만 호출된다.
   */
  private _renderGuideColumns() {
    const grid = this._engine?.gridCalculator;
    if (!grid) return;

    const existing = Array.from(this._root?.children || []).filter(
      (e): e is HTMLElement & {
        rect: unknown; fontSize: number; lineHeight: number; visible: boolean;
        left: number; top: number; width: number; height: number;
      } => e.nodeName === "X-LAYOUT-GUIDE-COLUMN",
    );

    if (existing.length === grid.columnCoords.length) {
      for (let i = 0; i < grid.columnCoords.length; i++) {
        const coord = grid.columnCoords[i];
        const el = existing[i];
        const nl = coord.x1, nt = coord.y1, nw = coord.x2 - coord.x1, nh = coord.y2 - coord.y1;
        if (el.left !== nl || el.top !== nt || el.width !== nw || el.height !== nh) {
          (el as unknown as { rect: unknown }).rect = coord;
        }
        if (el.fontSize !== grid.fontSize) el.fontSize = grid.fontSize;
        if (el.lineHeight !== grid.lineHeight) el.lineHeight = grid.lineHeight;
        if (el.visible !== this._visibleGuide) el.visible = this._visibleGuide;
      }
      return;
    }

    existing.forEach(e => e.remove());

    for (let i = 0; i < grid.columnCoords.length; i++) {
      const coord = grid.columnCoords[i];
      const colEl = document.createElement('x-layout-guide-column') as HTMLElement & {
        rect: unknown; fontSize: number; lineHeight: number; visible: boolean;
      };
      colEl.rect = coord;
      colEl.fontSize = grid.fontSize;
      colEl.lineHeight = grid.lineHeight;
      colEl.visible = this._visibleGuide;
      this._root?.appendChild(colEl);
    }
  }

  /**
   * 자식 요소에 InheritStyle 전파.
   * 내부 전용. `layout()`에서만 호출된다.
   */
  private _propagateInheritStyle() {
    const grid = this._engine?.gridCalculator;
    if (!grid) return;
    this.items.forEach(childEl => {
      childEl.inheritStyle = {
        ...this.textStyle,
        ...this.paragraphStyle,
        parentHeight: grid.editableHeight,
        parentWidth: grid.editableWidth,
      };
    });
  }

  /**
   * 문서 소유 시분할 표시 패스 억제 여부 (③′).
   * 문서 `data` 세터 reconcile 중에만 문서 요소가 플래그를 인상한다.
   *
   * @returns 문서가 reconcile 중이면 true (자체 render 억제)
   */
  private _isDisplayPassDeferred(): boolean {
    return this._findDocumentElement()?.isDisplayPassDeferred === true;
  }

  /**
   * 레이아웃 오케스트레이터. `_layoutStructure()`, `_applyStyle()`,
   * `_renderGuideColumns()`, `_propagateInheritStyle()`를 순서대로 호출한다.
   * 기존 호출자(`connectedCallback`, 세터)와의 호환성을 위해 유지한다.
   */
  layout() {
    if (!this.isConnected) return null;

    this._layoutStructure();
    this._structureDirty = false;
    this._applyStyle();
    this._renderGuideColumns();
    this._propagateInheritStyle();
    if (this._findDocumentElement()) {
      this._delegateThreadChainConfirm();
    } else {
      this._relayoutThreads();
      this._syncThreadtextFramesToDom();
    }
    this.refreshThreadConnectors();
    return this;
  }

  /**
   * 자식 요소를 z-index 역순으로 렌더링한다.
   * 이미지 로딩 등 비동기 처리를 위해 각 자식의 `render()`를 await한다.
   */
  async render() {
    if (!this.isConnected) return null;
    const sortedItems = [...this.items].sort((a, b) => b.zIndex - a.zIndex);
    for (let i = 0; i < sortedItems.length; i++) {
      await sortedItems[i].render()
    }
    // 자식 render가 model을 재생성한 경우(스레드 프레임이 아직 미적용이면)
    // 스레드 체인을 재확정한다 — 초기 로드의 실질적 확정 지점.
    // 문서 소속 페이지의 위임 게이트는 _delegateThreadChainConfirm이 소유한다
    // (ctx.engine이 문서 소속 시 undefined — 검사 주체는 문서 요소).
    // 독립 루트에서는 암묵 문서 엔진이 처리한다.
    if (this._findDocumentElement()) {
      this._delegateThreadChainConfirm();
    } else if (this._hasUnsyncedThreadtextFrames()) {
      this._relayoutThreads();
      this._syncThreadtextFramesToDom();
    }
    return this;
  }

  /**
   * 스레드 소유 DocumentEngine을 해석한다.
   *
   * 문서 요소 아래면 null(문서가 소유). 독립 루트이고 stories가 있으면
   * 암묵 문서 엔진(1페이지 문서 취급)을 구축·갱신해 반환한다. 엔진 인스턴스는
   * 재사용하므로 StoryEngine 커밋 기록(범위-증명 스킵 근거)이 유지된다.
   *
   * @returns 스레드 소유 엔진. stories가 없으면 undefined.
   */
  private _resolveThreadDocEngine(): DocumentEngine | undefined {
    if (this._findDocumentElement()) return undefined;
    if (!this._threads || this._threads.length === 0 || !this._engine) return undefined;
    const hostDoc = this._findDocumentElement();
    const hostRes = hostDoc?.resources;
    const fontLoader = hostRes?.fontLoader ?? new FontLoaderSingletonAdapter(FontLoader.getInstance());
    const colorRegistry = hostRes?.colorRegistry ?? new ColorRegistrySingletonAdapter(ColorRegistry.getInstance());
    if (!this._threadDocEngine) {
      this._threadDocEngine = DocumentEngine.create(
        { id: this.id || undefined, stories: this._threads,
          width: this._width, height: this._height,
          columns: this._columns, gap: this._gap,
          paragraphStyle: this._paragraphStyle, textStyle: this._textStyle },
        fontLoader,
        colorRegistry,
        this._ppm,
      );
    } else {
      this._threadDocEngine.data = {
        ...this._threadDocEngine.data,
        stories: this._threads,
      };
    }
    return this._threadDocEngine;
  }

  /**
   * 이 페이지의 스레드 소유 DocumentEngine을 반환한다 (EditManager용).
   *
   * 문서 아래면 undefined — 문서의 엔진을 사용해야 한다.
   *
   * @returns 암묵 문서 엔진 또는 undefined.
   */
  get storyEngine(): DocumentEngine | undefined {
    return this._resolveThreadDocEngine();
  }

  /**
   * 스레드 체인 확정(layout 재배치 + 프레임 DOM 동기화).
   *
   * 문서 아래의 페이지는 문서 요소에 `hasUnsyncedThreadtextFrames` 판정을
   * 위임하고, 미동기화 프레임이 있을 때만 확정을 전달한다. 흡수 플래그
   * (문서 layout()/render() 시리즈) 동안은 판정 비용 O(트리) 자체를
   * 생략한다. 독립 루트는 암묵 문서 엔진을 사용해 자체 확정한다.
   */
  private _delegateThreadChainConfirm(): void {
    const docEl = this._findDocumentElement();
    if (docEl) {
      if (!docEl.isThreadConfirmSuppressed && docEl.hasUnsyncedThreadtextFrames()) {
        docEl.confirmThreadChain();
      }
      return;
    }
    this._relayoutThreads();
    this._syncThreadtextFramesToDom();
  }

  /**
   * 선택된 프레임이 속한 스토리의 연결선을 다시 그린다 (P3 — InDesign Show Text Threads).
   *
   * 선택 스코프: 포커스된 단락 또는 선택된 프레임의 직계 text-frame이 속한
   * 스토리만 표시한다. 체인 인접 쌍(out-port → in-port)을 페이지 로컬 px로
   * 그리며, 두 프레임이 다른 면에 있으면 이 면 가장자리까지 스텁을 그린다
   * (페이지별 오버레이 구조 — 줌·스크롤은 페이지 transform 상속으로 무료).
   * 마운트되지 않은(parked) 프레임이 낀 세그먼트는 생략한다.
   *
   * @returns 없음
   * @throws 없음
   */
  refreshThreadConnectors(): void {
    const layer = this._ensureThreadConnectorLayer();
    for (const child of Array.from(layer.children)) child.remove();

    const manager = this.editManager;
    if (!manager || manager.showThreadConnectors === false) return;
    const chain = resolveThreadConnectorChain<LayoutFrameElement>(
      manager,
      this.ownerDocument,
      (id) => this._threadFrameElement(id),
    );
    if (!chain) return;

    const { ids, resolveContainerFrame } = chain;

    for (let i = 0; i < ids.length - 1; i++) {
      const fromFrame = resolveContainerFrame(ids[i]!);
      const toFrame = resolveContainerFrame(ids[i + 1]!);
      if (fromFrame === null || toFrame === null) continue;
      const fromPage = this._threadPageOf(fromFrame);
      const toPage = this._threadPageOf(toFrame);
      // 숨김 프레임(자신 또는 조상) 세그먼트는 생략한다 — parked 생략과 동일한 필터.
      if (this._isThreadFrameHidden(fromFrame) || this._isThreadFrameHidden(toFrame)) continue;
      const fromPoint = this._threadPortPoint(fromFrame, 'out');
      const toPoint = this._threadPortPoint(toFrame, 'in');
      if (fromPoint === null || toPoint === null) continue;

      // 동일 페이지 세그먼트만 그린다 — 크로스페이지 세그먼트는 문서 레벨
      // 오버레이가 연속선으로 그린다 (페이지별 스텁은 문서 연속선으로 대체).
      if (fromPage === this && toPage === this) {
        this._drawThreadSegment(layer, fromPoint, toPoint);
      }
    }
  }

  /**
   * 프레임 자신 또는 조상 프레임이 숨김인지 판정한다 (연결선 세그먼트 유효성).
   *
   * `display: none` 하위의 프레임은 엔진 좌표가 남아 있어 세그먼트가 허공에
   * 그려질 수 있으므로 DOM 조상 체인으로 판정한다 (docs/EDITING_LAYOUT.md §15, R-V2).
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
   * 연결선 오버레이(SVG)를 확보한다 — 페이지 로컬 좌표, pointer-events none.
   *
   * @returns 오버레이 SVG
   * @throws 없음
   */
  private _ensureThreadConnectorLayer(): SVGSVGElement {
    if (this._threadConnectorEl !== null && this._threadConnectorEl.isConnected) {
      return this._threadConnectorEl;
    }
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('thread-connector-layer');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');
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
    this._threadConnectorEl = svg;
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
   * 프레임 포트 앵커를 페이지 로컬 px로 계산한다 (엔진 absTransform — 회전 정확).
   *
   * in-port = 프레임 로컬 (0,0), out-port = (absWidth, absHeight)의 P 공간 사상.
   *
   * @param frameEl - 컨테이너 프레임 요소
   * @param kind - `'in'` | `'out'`
   * @returns 페이지 로컬 px. 엔진/페이지 미발견이면 null
   * @throws 없음
   */
  private _threadPortPoint(frameEl: LayoutFrameElement, kind: 'in' | 'out'): { x: number; y: number } | null {
    const engine = frameEl.engine;
    const page = this._threadPageOf(frameEl);
    if (!engine || !page) return null;
    const local = engine.absTransform;
    // in-port는 상단 20%, out-port는 상단 80%(하단 20%) 높이 — 리사이저(모서리
    // 핸들)와 겹치지 않도록 CSS 포트 위치와 동일한 앵커를 사용한다.
    const point = kind === 'in'
      ? applyTransform(local, 0, engine.absHeight * 0.2)
      : applyTransform(local, engine.absWidth, engine.absHeight * 0.8);
    const ppm = page.ppm;
    return { x: point.x * ppm, y: point.y * ppm };
  }

  /**
   * 연결선 세그먼트(선 + 도착 화살표)를 오버레이에 그린다.
   *
   * @param layer - 오버레이 SVG
   * @param from - 시작점 (페이지 로컬 px)
   * @param to - 도착점 (페이지 로컬 px)
   * @returns 없음
   * @throws 없음
   */
  private _drawThreadSegment(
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
   * lockup 묶음 박스 오버레이를 갱신한다 (선택 lockup 유닛의 union bbox).
   *
   * `members`가 null 또는 2개 미만이면 오버레이를 제거한다. EditManager가
   * 선택 변경·lockup 드래그 시 호출한다. 좌표는 멤버 엔진의 부모 로컬 mm
   * (`relLeft/relTop/absWidth/absHeight`)를 ppm으로 px 환산하고, reparent/
   * 크로스페이지 드래그 중의 임시 병진(`readHostTranslate`)을 더해 실제 표시
   * 위치를 따른다 — `getBoundingClientRect`(transform/scale 반영)를 쓰지 않아
   * 확대/축소 환경에서도 실제 프레임 위치와 일치한다.
   *
   * @param members - lockup 멤버 프레임 요소 (null이면 해제)
   * @returns 없음
   * @throws 없음
   */
  refreshLockupBox(members: LayoutFrameElement[] | null): void {
    this._lockupBoxEl = updateLockupBoxOverlay(
      this._shadowRoot, this._lockupBoxEl, members, this.ppm, Z_INDEX_LOCKUP_BOX,
    );
  }

  /**
   * 스레드 체인 확정 — 독립 루트는 자체 엔진, 문서 아래는 문서 위임.
   *
   * `EditManager` 스레드 편집 연산이 커밋 전 최신 체인 상태를 보장하기 위해
   * 호출한다 (document 요소의 동명 메서드와 동일 계약).
   *
   * @returns 없음
   * @throws 없음
   */
  confirmThreadChain(): void {
    this._delegateThreadChainConfirm();
  }

  /**
   * 스레드 프레임을 배치한다 (독립 루트 전용).
   *
   * 독립 루트의 stories는 암묵 문서 엔진이 소유한다. 문서 아래의 페이지는
   * 문서 요소가 스레드를 담당하므로 이 메서드는 호출되지 않는다.
   */
  private _relayoutThreads(): void {
    const storyEngine = this._resolveThreadDocEngine();
    if (!storyEngine || !this._engine) return;
    storyEngine.adoptPageEngines([this._engine]);
    storyEngine.layout();
  }

  /**
   * 스레드 프레임 편집(타이핑) 전파 — 체인 재배치를 예약한다.
   *
   * 편집 중인 프레임의 model.textContent가 story의 새 진실이므로, 체인
   * 재배치 시 stories.content를 소스 프레임의 textContent로 갱신한다
   * (writeback). 마이크로태스크로 통합해 키 입력마다 체인 전체를
   * 재배치하는 비용을 한 번으로 묶는다. 문서 아래의 페이지는 요청을
   * 소속 문서 요소에 위임한다.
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
    const docEl = this._findDocumentElement();
    if (docEl) {
      docEl.requestThreadRelayout(sourcetextFrameId, force, renderSources);
      return;
    }
    if (!this._threads || this._threads.length === 0) return;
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
   * 예약된 스레드 체인 재배치를 실행한다 (독립 루트 전용) — 공용 coordinator
   * 위임 (C-1). 본체 로직은 `thread-relayout-coordinator.ts`가 소유하며,
   * 재진입 차단 플래그는 요소별 인스턴스 상태로 유지한다 (E-2 계약).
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

  /** coordinator 주입 컨텍스트 (독립 루트 전용 위임 엔진). */
  private _threadRelayoutContext(): StoryRelayoutContext {
    return {
      engine: this._resolveThreadDocEngine(),
      focusedTextFrameId: this.editManager.focusedTextFrame?.id,
      queryTextFrames: () => this.querySelectorAll<LayoutTextFrameElement>('x-layout-text-frame'),
    };
  }

  /**
   * 스레딩 프레임 DOM model을 엔진 트리 PE(스레드 배치 완료 상태)로 동기화한다
   * — 공용 coordinator 위임 (C-1).
   *
   * @returns void
   */
  private _syncThreadtextFramesToDom(): void {
    syncThreadtextFramesToDom(this._threadRelayoutContext());
  }

  /**
   * 스레드 프레임 중 엔진 트리 PE가 아직 스레드 배치가 적용되지 않은 것이 있는지
   * — 공용 coordinator 위임 (C-1).
   *
   * @returns 미적용 스레드 프레임이 있으면 true
   */
  private _hasUnsyncedThreadtextFrames(): boolean {
    return hasUnsyncedThreadtextFrames(this._threadRelayoutContext());
  }

  appendChild<T extends Node>(node: T) {
    const grid = this._engine?.gridCalculator;
    if (grid && ['X-LAYOUT-FRAME', 'X-LAYOUT-TEXT-FRAME', 'X-LAYOUT-IMAGE'].includes(node.nodeName)) {
      const childEl = node as unknown as (LayoutFrameElement | LayoutTextFrameElement | LayoutImageElement);
      childEl.inheritStyle = {
        ...this.textStyle,
        ...this.paragraphStyle,
        parentHeight: grid.editableHeight,
        parentWidth: grid.editableWidth,
      };
    }
    return super.appendChild(node);
  }

  /**
   * FrameData를 받아 `<x-layout-frame>` 요소를 생성하여 추가하고, 생성된 요소를 반환한다.
   *
   * `data` setter의 전체 초기화 파이프라인이 실행되므로, document의
   * `GridCalculator`에 맞춰 모델/상속 스타일이 올바르게 설정된다.
   * 외부(예: `LayoutEditController`의 reparent)에서 새 frame를 추가할 때 사용한다.
   *
   * @param child - 추가할 frame 데이터
   * @returns 생성된 LayoutFrameElement
   */
  appendChildData(child: FrameData): LayoutFrameElement {
    this._structureDirty = true;
    const frameEl = document.createElement('x-layout-frame') as LayoutFrameElement;
    frameEl.data = child;
    this.appendChild(frameEl);
    this.layout();
    frameEl.requestRerenderAffectedTextFrames();
    return frameEl;
  }

  /**
   * 데이터 기반 자식 frame 삭제.
   *
   * id로 자식 DOM 요소를 찾아 제거한 뒤 엔진을 재구축한다.
   * DOM 직접 `remove()` 대신 이 메서드를 사용해야 엔진 우선 원칙을 준수한다.
   *
   * @param id - 삭제할 frame의 id
   */
  removeChildData(id: string): void {
    this._structureDirty = true;
    if (this._parkedPages.has(id)) {
      this._parkedPages.delete(id);
      this.querySelector(`div[${PARKED_PAGE_ATTR}="${CSS.escape(id)}"]`)?.remove();
    }
    const child = this.items.find(e => e.id === id);
    if (!child) return;
    Element.prototype.remove.call(child);
    this.layout();
    this.render();
    // 오버랩 회피 재계산: 제거된 frame와 겹치던 형제 단락을 재렌더링한다.
    // frame 레벨 removeChildData와 대칭 — page에는 requestRerenderAffectedTextFrames가
    // 없으므로 남은 frame 각각에 대해 호출해 크로스페이지 이동 시 원 페이지의
    // 텍스트가 빈 공간을 다시 채우도록 한다.
    for (const remaining of this.items) {
      remaining.requestRerenderAffectedTextFrames();
    }
  }

  /**
   * 크로스페이지 드래그 중 임시 오버레이를 적용/해제하고 문단을 재렌더링한다.
   *
   * 드래그 중인 frame(다중 선택이면 여럿)을 이 페이지 문단의 `overlayEngines`에
   * 주입하여 텍스트가 회피하도록 하고, 교차하는 문단만 즉시 재렌더링한다.
   * 빈 배열이면 임시 오버레이를 해제해 원래 래핑으로 복귀한다.
   *
   * @param overlays - 드래그 중인 frame들의 `TransientOverlay` (FrameEngine으로 캐스팅).
   *   빈 배열이면 해제.
   */
  setTransientDragOverlays(overlays: FrameEngine[]): void {
    this._engine?.setTransientOverlays(overlays);
    for (const tf of this.querySelectorAll<LayoutTextFrameElement>('x-layout-text-frame')) {
      tf.renderForDrag();
    }
  }

  /**
   * 페이지 프레임를 DOM에서 분리하고 보관한다 (DOM 가상화).
   *
   * 프레임 요소를 `PARKED_PAGE_ATTR` 플레이스홀더 div로 교체하고 요소+데이터
   * 스냅샷을 보관소에 남긴다. 엔진 트리에서는 유지되므로(`_collectChildrenData`
   * 가 플레이스홀더 위치의 데이터를 합류) 스레딩·추출·내보내기가 정상 동작한다.
   * 플레이스홀더 크기는 호출자(`PageMountManager`)가 분리 전 footprint로 지정한다.
   *
   * @param id - 분리할 최상위 프레임의 id
   * @returns 생성된 플레이스홀더. 이미 보관 중이면 기존 플레이스홀더,
   *   대상이 없으면 `null`
   *
   * @example
   * ```ts
   * const w = frameEl.offsetWidth, h = frameEl.offsetHeight;
   * const ph = pageEl.parkPage('page-042');
   * if (ph) { ph.style.width = `${w}px`; ph.style.height = `${h}px`; }
   * ```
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
    // PageEngine.ensureCommitted()가 서브트리(parked 자식 포함)를 타입별로
    // 커밋한다. 스냅숏 저장은 제2의 진실 소스라 금지 (감사 A-3).
    this._engine?.ensureCommitted();
    const placeholder = document.createElement('div');
    placeholder.setAttribute(PARKED_PAGE_ATTR, id);
    child.replaceWith(placeholder);
    this._parkedPages.set(id, { element: child });
    return placeholder;
  }

  /**
   * 보관된 페이지 프레임를 플레이스홀더 자리에 복원한다.
   *
   * `replaceWith`로 재삽입하면 `connectedCallback` → `layout()`이 실행되어
   * 기존 엔진에 재연결된다(엔진은 분리 중에도 유지되므로 캐시 히트).
   * 텍스트 커서 복원의 mapper 재구축은 문단 `connectedCallback`의 예약 렌더가
   * 담당하므로, 호출자는 이미지 등 비동기 페인트가 필요할 때만 `render()`를
   * 호출하면 된다.
   *
   * @param id - 복원할 페이지의 id
   * @returns 복원된 프레임 요소. 보관 내역이 없고 이미 마운트되어 있으면 그 요소,
   *   둘 다 없으면 `null`
   *
   * @example
   * ```ts
   * const frameEl = pageEl.unparkPage('page-042');
   * if (frameEl) await frameEl.render();
   * ```
   */
  unparkPage(id: string): LayoutFrameElement | null {
    const parked = this._parkedPages.get(id);
    if (!parked) return this.items.find(e => e.id === id) ?? null;
    const placeholder = this.querySelector(`div[${PARKED_PAGE_ATTR}="${CSS.escape(id)}"]`);
    if (placeholder) {
      placeholder.replaceWith(parked.element);
    } else {
      this.appendChild(parked.element);
    }
    this._parkedPages.delete(id);
    // 스레드 교차 선택 mask 복원: park 중 mask가 폐기되었어도 선택 상태는
    // story 절대 좌표(포커스 컨트롤러 SelectionRange)라 소실되지 않는다 —
    // 재동기(rAF 병합)가 복원된 프레임의 shadow에 mask를 재부착한다.
    this.editManager?._scheduleThreadMaskSync();
    return parked.element;
  }

  /**
   * 현재 보관 중인(언마운트된) 페이지 id 목록을 반환한다.
   *
   * @returns 보관 중인 페이지 id 배열 (보관 순서)
   */
  get parkedPageIds(): string[] {
    return [...this._parkedPages.keys()];
  }

  /**
   * 분리(park) 상태에서 주입되는 자식 트리에 선행 id를 발급한다.
   *
   * 엔진은 id 없는 프레임에 자체 id(A)를 발급하고, 이어지는 DOM data setter는
   * 별도 UUID(B)를 발급한다. `_syncEngineIdsToDom`의 위치 폴백은 **id-less DOM**
   * 전용이라 B가 이미 있는 신규 최상위 프레임에 A를 덮어쓰지 못해 A≠B가 된다.
   * 엔진 구축 전에 동일 id를 부여해 양쪽을 일치시킨다(원본 데이터 불변).
   *
   * @param data - 주입 페이지 데이터
   * @returns id가 보강된 새 페이지 데이터
   * @throws 없음
   */
  private _assignDetachedChildIds(data: PageData): PageData {
    const nodeTypes = new Set(['frame', 'text-frame', 'text', 'image', 'table']);
    const visit = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(visit);
      if (value === null || typeof value !== 'object') return value;
      const obj = value as Record<string, unknown>;
      const next: Record<string, unknown> = { ...obj };
      if (nodeTypes.has(String(obj['type'])) && (next['id'] === undefined || next['id'] === '')) {
        next['id'] = genUUID();
      }
      if ('children' in obj) next['children'] = visit(obj['children']);
      return next;
    };
    return { ...data, children: visit(data.children) as PageData['children'] };
  }

  set data(data: PageData) {
    if (!this.isConnected) data = this._assignDetachedChildIds(data);
    this._structureDirty = true;
    // 문서 요소 자신의 id는 자동 생성하지 않는다 — HTML 마크업이 부여한
    // id(`<x-layout-page id="doc">`)를 data 주입이 난수로 덮어쓰면
    // document.getElementById가 요소를 못 찾는다. 엔진은 _rawData()에서
    // this.id(마크업 id 또는 기존값)를 주입받는다. 자식 프레임/문단은
    // reconcile 키로 쓰이므로 자동 생성을 유지한다.
    this._rebuildingChildren = true;
    this._pendingData = data;
    try {
      if (data.id !== undefined) this.id = data.id;
      this._pageNumber = data.pageNumber;
      if (data.paddingTop !== undefined) this._paddingTop = data.paddingTop;
      if (data.paddingBottom !== undefined) this._paddingBottom = data.paddingBottom;
      if (data.paddingLeft !== undefined) this._paddingLeft = data.paddingLeft;
      if (data.paddingRight !== undefined) this._paddingRight = data.paddingRight;

      this._bleedTop = isPositiveFiniteNumber(data.bleedTop) ? data.bleedTop : 0;
      this._bleedRight = isPositiveFiniteNumber(data.bleedRight) ? data.bleedRight : 0;
      this._bleedBottom = isPositiveFiniteNumber(data.bleedBottom) ? data.bleedBottom : 0;
      this._bleedLeft = isPositiveFiniteNumber(data.bleedLeft) ? data.bleedLeft : 0;
      // InDesign식 — 내부(거터) 변 bleed는 편집 표시에서 제외한다(§4.3/§4.5).
      // PDF 출력(pdf-gen)은 내부 bleed를 보존하므로 이 클램프를 쓰지 않는다.
      const displayBleed = this._displayBleed();
      const bleedActive = isPositiveFiniteNumber(displayBleed.top) || isPositiveFiniteNumber(displayBleed.right)
        || isPositiveFiniteNumber(displayBleed.bottom) || isPositiveFiniteNumber(displayBleed.left);
      if (this._bleedActive !== bleedActive) {
        this._bleedActive = bleedActive;
        this._refreshContainment();
      }

      this._width = data.width;
      this._height = data.height;
      this._columns = data.columns;
      this._gap = data.gap;
      this._paragraphStyle = data.paragraphStyle;
      this._textStyle = data.textStyle;
      this._threads = data.stories;
      this._masterId = data.masterId;
      this._marginOverridden = data.marginOverridden === true ? true : undefined;
      this._overriddenMasterFrameIds = data.overriddenMasterFrameIds;
      this._detachedMasterFrameIds = data.detachedMasterFrameIds;
      this._sectionName = data.sectionName;
      this._styleName = data.styleName;
      this._guides = normalizePageGuides(data.guides);

      // reconcile 전에 엔진의 문서 속성(width/height/columns/gap/styles)만 갱신한다.
      // childrenData + layout()은 reconcile 후에 호출해야 구 content가 엔진에
      // 재주입되지 않는다. 단, GridCalculatorEngine은 여기서 갱신하여
      // 자식 connectedCallback이 읽는 columnCoords가 신선하도록 한다.
      const fontLoader = new FontLoaderSingletonAdapter(FontLoader.getInstance());
      const colorRegistry = new ColorRegistrySingletonAdapter(ColorRegistry.getInstance());
      const docData: PageData = {
        id: this.id,
        width: this._width,
        height: this._height,
        paddingTop: this._paddingTop,
        paddingBottom: this._paddingBottom,
        paddingLeft: this._paddingLeft,
        paddingRight: this._paddingRight,
        ...(isPositiveFiniteNumber(this._bleedTop) && { bleedTop: this._bleedTop }),
        ...(isPositiveFiniteNumber(this._bleedRight) && { bleedRight: this._bleedRight }),
        ...(isPositiveFiniteNumber(this._bleedBottom) && { bleedBottom: this._bleedBottom }),
        ...(isPositiveFiniteNumber(this._bleedLeft) && { bleedLeft: this._bleedLeft }),
        columns: this._columns,
        gap: this._gap,
        ...(this._pageNumber !== undefined && { pageNumber: this._pageNumber }),
        paragraphStyle: this._paragraphStyle,
        textStyle: this._textStyle,
        ...(this._styleName ? { styleName: this._styleName } : {}),
        stories: this._threads,
        ...(this._masterId !== undefined && { masterId: this._masterId }),
        ...(this._marginOverridden === true && { marginOverridden: true }),
        ...(this._overriddenMasterFrameIds && this._overriddenMasterFrameIds.length > 0 && { overriddenMasterFrameIds: this._overriddenMasterFrameIds }),
        ...(this._detachedMasterFrameIds && this._detachedMasterFrameIds.length > 0 && { detachedMasterFrameIds: this._detachedMasterFrameIds }),
        ...(this._sectionName ? { sectionName: this._sectionName } : {}),
        ...(this._guides && this._guides.length > 0 && { guides: this._guides }),
      };
      if (!this._engine) {
        this._engine = PageEngine.create(docData, fontLoader, colorRegistry, this._ppm);
      } else {
        this._engine.data = docData;
        this._engine.ppm = this._ppm;
      }
      if (!this.isConnected) {
        // 분리(park) 중에는 layout()/_layoutStructure()가 isConnected 가드로 조기
        // 반환한다 — 주입 데이터의 전체 트리(중첩 프레임·테이블·텍스트 스타일)로
        // 엔진을 직접 재구축해야 extractData가 stale해지지 않는다.
        this._engine.childrenData = data.children ?? [];
      }
      this._engine.layout();

      const existingFramees = this.items.filter(f => !f.hasAttribute('data-master-projected'));
      const existingById = new Map<string, LayoutFrameElement>();
      for (const frame of existingFramees) {
        if (frame.id) existingById.set(frame.id, frame);
      }

      const children = data.children || [];
      const usedIds = new Set<string>();

      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        const childId = child.id;

        if (childId && existingById.has(childId)) {
          const existingFrame = existingById.get(childId)!;
          usedIds.add(childId);
          (existingFrame as unknown as { _rebuildingChildren?: boolean })._rebuildingChildren = true;
          try {
            existingFrame.data = child;
          } finally {
            (existingFrame as unknown as { _rebuildingChildren?: boolean })._rebuildingChildren = false;
          }
          if (existingFrame.parentElement === this && existingFramees[i] === existingFrame) {
            continue;
          }
          this.appendChild(existingFrame);
        } else {
          if (childId && this._parkedPages.has(childId)) {
            // G1(가상화): 분리 보관 중인 페이지는 DOM을 재생성하지 않는다.
            // 엔진은 _collectChildrenData()의 플레이스홀더 위치 병합으로 유지되며,
            // 보관 요소의 프로퍼티는 detach 안전 경로(data setter)로 갱신한다
            // (미연결 요소의 생성 경로와 동일 — layout/render는 early-return).
            // 스냅숏은 없고 엔진이 진실 소스다 (감사 A-3).
            const parked = this._parkedPages.get(childId)!;
            usedIds.add(childId);
            parked.element.data = child;
            continue;
          }
          const frameEl = document.createElement('x-layout-frame') as LayoutFrameElement;
          frameEl.data = child;
          this.appendChild(frameEl);
          if (childId) usedIds.add(childId);
        }
      }

      for (const frame of existingFramees) {
        if (frame.id && !usedIds.has(frame.id)) {
          Element.prototype.remove.call(frame);
        }
      }

      // 보관 중인데 새 data.children에 없는 페이지(보관 중 삭제)는 보관소와
      // 플레이스홀더를 함께 정리한다. 방치하면 엔진에 고스트 데이터가 남는다.
      if (this._parkedPages.size > 0) {
        const childIds = new Set(children.map(c => c.id));
        for (const parkedId of [...this._parkedPages.keys()]) {
          if (!childIds.has(parkedId)) {
            this._parkedPages.delete(parkedId);
            this.querySelector(`div[${PARKED_PAGE_ATTR}="${CSS.escape(parkedId)}"]`)?.remove();
          }
        }
      }

      if (!this.isConnected && this._engine.newEnginesCreated) {
        // 분리 상태에서 새로 발급된 엔진 id를 DOM에 write-back한다 (연결 경로의
        // _layoutStructure 후 동기화와 동일 계약).
        this._syncEngineIdsToDom();
      }

      // reconcile 후 layout()이 _layoutStructure()를 통해 childrenData를
      // 신선한 DOM 데이터로 재설정 + 엔진 트리 재구축한다.
      // _rebuildingChildren을 유지하여 _propagateInheritStyle이 각 frame/textFrame의
      // layout()을 중복 호출하지 않도록 한다.
      this._rebuildingChildren = true;
      try {
        this.layout();
      } finally {
        this._rebuildingChildren = false;
      }
      if (this._isDisplayPassDeferred()) return;
      this.render();
    } finally {
      this._rebuildingChildren = false;
      this._pendingData = null;
    }
  }

  set width(value: number) {
    if (this._width === value) return;
    this._width = value;
    this._structureDirty = true;
    this.layout();
    this.render();
  }

  set height(value: number) {
    if (this._height === value) return;
    this._height = value;
    this._structureDirty = true;
    this.layout();
    this.render();
  }

  set paddingTop(value: number) {
    if (this._paddingTop === value) return;
    this._paddingTop = value;
    this._structureDirty = true;
    this.layout();
    this.render();
  }

  set paddingBottom(value: number) {
    if (this._paddingBottom === value) return;
    this._paddingBottom = value;
    this._structureDirty = true;
    this.layout();
    this.render();
  }

  set paddingLeft(value: number) {
    if (this._paddingLeft === value) return;
    this._paddingLeft = value;
    this._structureDirty = true;
    this.layout();
    this.render();
  }

  set paddingRight(value: number) {
    if (this._paddingRight === value) return;
    this._paddingRight = value;
    this._structureDirty = true;
    this.layout();
    this.render();
  }

  /**
   * bleed 값 변경 후 `_bleedActive`·containment·가이드를 일괄 갱신한다.
   * 4면 세터가 공유하는 단일 경로다 (표시용 유효 bleed 기준 — 내부 변 제외).
   */
  private _refreshBleedState(): void {
    const b = this._displayBleed();
    const active = isPositiveFiniteNumber(b.top) || isPositiveFiniteNumber(b.right)
      || isPositiveFiniteNumber(b.bottom) || isPositiveFiniteNumber(b.left);
    if (this._bleedActive !== active) {
      this._bleedActive = active;
      this._refreshContainment();
    }
    this._renderBleedGuide();
    this._renderMarginGuide();
  }

  set bleedTop(value: number) {
    const clamped = isPositiveFiniteNumber(value) ? value : 0;
    if (this._bleedTop === clamped) return;
    this._bleedTop = clamped;
    this._structureDirty = true;
    this._refreshBleedState();
    this.layout();
    this.render();
  }

  set bleedRight(value: number) {
    const clamped = isPositiveFiniteNumber(value) ? value : 0;
    if (this._bleedRight === clamped) return;
    this._bleedRight = clamped;
    this._structureDirty = true;
    this._refreshBleedState();
    this.layout();
    this.render();
  }

  set bleedBottom(value: number) {
    const clamped = isPositiveFiniteNumber(value) ? value : 0;
    if (this._bleedBottom === clamped) return;
    this._bleedBottom = clamped;
    this._structureDirty = true;
    this._refreshBleedState();
    this.layout();
    this.render();
  }

  set bleedLeft(value: number) {
    const clamped = isPositiveFiniteNumber(value) ? value : 0;
    if (this._bleedLeft === clamped) return;
    this._bleedLeft = clamped;
    this._structureDirty = true;
    this._refreshBleedState();
    this.layout();
    this.render();
  }

  set columns(value: number | number[]) {
    if (this._columns === value) return;
    this._columns = value;
    this._structureDirty = true;
    this.layout();
    this.render();
  }

  set gap(value: number | number[]) {
    if (this._gap === value) return;
    this._gap = value;
    this._structureDirty = true;
    this.layout();
    this.render();
  }

  set paragraphStyle(value: ParagraphStyle) {
    if (this._paragraphStyle === value) return;
    this._paragraphStyle = value;
    this._structureDirty = true;
    this.layout();
    this.render();
  }

  set textStyle(value: TextStyle) {
    if (this._textStyle === value) return;
    this._textStyle = value;
    this._structureDirty = true;
    this.layout();
    this.render();
  }

  get styleName(): string | undefined { return this._styleName; }

  set styleName(value: string | undefined) {
    const normalized = value && value.trim().length > 0 ? value.trim() : undefined;
    if (this._styleName === normalized) return;
    this._styleName = normalized;
    this._structureDirty = true;
    this.layout();
    this.render();
  }

  get data() {
    if (this._rebuildingChildren && this._pendingData) {
      return this._pendingData;
    }
    if (this._engine?.extractData) return this._engine.extractData;
    return this._rawData();
  }

  _rawData() {
    return {
      id: this.id,
      width: this.width,
      height: this.height,
      paddingTop: this.paddingTop,
      paddingBottom: this.paddingBottom,
      paddingLeft: this.paddingLeft,
      paddingRight: this.paddingRight,
      ...(isPositiveFiniteNumber(this.bleedTop) && { bleedTop: this.bleedTop }),
      ...(isPositiveFiniteNumber(this.bleedRight) && { bleedRight: this.bleedRight }),
      ...(isPositiveFiniteNumber(this.bleedBottom) && { bleedBottom: this.bleedBottom }),
      ...(isPositiveFiniteNumber(this.bleedLeft) && { bleedLeft: this.bleedLeft }),
      columns: this.columns,
      gap: this.gap,
      ...(this._pageNumber !== undefined && { pageNumber: this._pageNumber }),
      paragraphStyle: this.paragraphStyle,
      textStyle: this.textStyle,
      ...(this._styleName ? { styleName: this._styleName } : {}),
      ...(this._masterId !== undefined && { masterId: this._masterId }),
      ...(this._marginOverridden === true && { marginOverridden: true }),
      ...(this._overriddenMasterFrameIds && this._overriddenMasterFrameIds.length > 0 && { overriddenMasterFrameIds: this._overriddenMasterFrameIds }),
      ...(this._detachedMasterFrameIds && this._detachedMasterFrameIds.length > 0 && { detachedMasterFrameIds: this._detachedMasterFrameIds }),
      ...(this._sectionName ? { sectionName: this._sectionName } : {}),
      ...(this._guides && this._guides.length > 0 && { guides: this._guides }),
      children: this._collectChildrenData(),
    }
  }

  /**
   * `DocumentEngine._resolveMasterPages()`가 생성/갱신한 마스터 투영 프레임 엔진들을
   * DOM `<x-layout-frame data-master-projected="true">` 요소와 동기화한다.
   */
  syncMasterProjectedDom(): void {
    if (!this.isConnected || !this._engine) return;
    const projectedEngines = this._engine.masterProjectedEngines;
    const existingProjected = Array.from(
      this.querySelectorAll<LayoutFrameElement>(':scope > x-layout-frame[data-master-projected="true"]'),
    );
    const existingById = new Map<string, LayoutFrameElement>();
    for (const el of existingProjected) {
      if (el.id) existingById.set(el.id, el);
    }

    const mergeProjectedMeta = (extracted: FrameData, src: FrameData): FrameData => ({
      ...extracted,
      _masterProjected: true,
      ...(src.masterOriginId !== undefined && { masterOriginId: src.masterOriginId }),
      ...(src.masterLayer === 'overlay' && { masterLayer: 'overlay' as const }),
      ...(src.allowMasterOverride === false && { allowMasterOverride: false }),
      ...(src.primaryFlow !== undefined && { primaryFlow: src.primaryFlow }),
      ...(Array.isArray(extracted.children) && Array.isArray(src.children)
        ? {
            children: extracted.children.map((ec, i) =>
              src.children && Array.isArray(src.children) && src.children[i]
                ? mergeProjectedMeta(ec, src.children[i]!)
                : ec,
            ),
          }
        : {}),
    });

    const activeIds = new Set<string>();
    for (const pe of projectedEngines) {
      const id = pe.data.id;
      if (!id) continue;
      activeIds.add(id);
      const frameData = mergeProjectedMeta(pe.extractData, {
        ...pe.data,
        ...(pe.masterLayer === 'overlay' && { masterLayer: 'overlay' as const }),
        ...(pe.allowMasterOverride === false && { allowMasterOverride: false }),
        ...(pe.primaryFlow !== undefined && { primaryFlow: pe.primaryFlow }),
      });
      let el = existingById.get(id);
      if (!el) {
        el = document.createElement('x-layout-frame') as LayoutFrameElement;
        el.id = id;
        this.appendChild(el);
      }
      el.data = frameData;
      void el.render();
    }

    for (const el of existingProjected) {
      if (!el.id || !activeIds.has(el.id)) {
        el.remove();
      }
    }
  }

  get width() { return this._width; }
  get height() { return this._height; }
  get paddingTop() { return this._paddingTop; }
  get paddingBottom() { return this._paddingBottom; }
  get paddingLeft() { return this._paddingLeft; }
  get paddingRight() { return this._paddingRight; }
  get bleedTop() { return this._bleedTop; }
  get bleedRight() { return this._bleedRight; }
  get bleedBottom() { return this._bleedBottom; }
  get bleedLeft() { return this._bleedLeft; }
  get innerWidth() { return this._width - this.paddingLeft - this.paddingRight; }
  get innerHeight() { return this._height - this.paddingTop - this.paddingBottom; }
  get columns() { return this._columns; }
  get gap() { return this._gap; }
  /** 페이지 번호 (1-based, 문서 순서). 미지정 시 undefined. */
  get pageNumber() { return this._pageNumber; }
  get paragraphStyle() { return this._paragraphStyle; }
  get textStyle() { return this._textStyle; }
  /** 스레딩 정의 (옵셔널) */
  get stories() { return this._threads; }

  /**
   * 스레딩 정의를 갱신하고 체인을 재배치한다 (독립 페이지 경로).
   *
   * 문서 아래의 페이지는 문서가 스레드를 소유하므로 이 setter는 `_threads`만
   * 저장한다 (문서 요소의 `stories` setter가 커밋 경로다). 독립 루트에서는
   * 암묵 문서 엔진에 스토리를 주입하고 체인 재배치 · DOM 동기화 · 방출 프레임
   * 초기화를 수행한다.
   *
   * @param value - 새 스토리 배열 (undefined/빈 배열이면 스레딩 해제)
   * @throws 없음
   */
  set stories(value: StoryData[] | undefined) {
    const engine = this._resolveThreadDocEngine();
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

  get visibleGuide() { return this._visibleGuide; }
  get type() { return 'page' as const; }
  get zIndex() { return 0; }

  /**
   * bleed 가이드 라인 표시 여부 (기본 false).
   *
   * 표시 토글만 담당한다 — bleed 콘텐츠 표시(containment 완화)와 무관하다 (T3).
   */
  get bleedGuideVisible() { return this._bleedGuideVisible; }

  set bleedGuideVisible(value: boolean) {
    if (this._bleedGuideVisible === value) return;
    this._bleedGuideVisible = value;
    this._renderBleedGuide();
    this._renderMarginGuide();
  }

  /**
   * 인접(거터) 경계 방향을 설정한다 (§4.3, InDesign식).
   *
   * 스프레드 행 내 인접 면 쪽 변(`'left'`/`'right'`)을 문서 요소가 주입한다.
   * 이 면은 행 배치(슬롯 위치)를 알 수 없으므로 판정은 호출부가 소유한다
   * (§3.3 `resolveEffectiveBleed`의 `innerEdges`와 동일 계약). spreads 모드에서만
   * 인접(접힘) 변 bleed를 표시에서 0으로 클램프한다(§18.2) — pages 모드는 각 면이
   * 별도 PDF 페이지이므로 인접 변도 bleed 경계를 표시한다.
   *
   * @param edges - 인접(거터) 경계 방향 배열 (빈 배열이면 표시 클램프 없음)
   * @returns 없음
   */
  setInnerBleedEdges(edges: ReadonlyArray<'left' | 'right'>): void {
    const same = this._innerBleedEdges.length === edges.length
      && this._innerBleedEdges.every((edge, i) => edges[i] === edge);
    if (same) return;
    this._innerBleedEdges = [...edges];
    this._refreshBleedState();
  }

  /**
   * spreads 출력 모드 여부를 설정한다 (§18.6).
   *
   * spreads 모드에서만 접힘(인접) 변 bleed를 표시에서 클램프한다 — pages 모드는
   * 각 면이 별도 PDF 페이지이므로 인접 변도 bleed 경계를 4면 전부 표시한다.
   *
   * @param spreads - spreads 출력 모드면 true
   * @returns 없음
   */
  setSpreadsBleedMode(spreads: boolean): void {
    if (this._spreadsMode === spreads) return;
    this._spreadsMode = spreads;
    this._refreshBleedState();
  }

  /**
   * EditManagerHost 문서 식별 계약 (E-1).
   *
   * 독립 페이지(레거시 단일 페이지 구성)는 문서 호스트가 아니므로 false —
   * EditManager의 스레드 엔진 해석이 `storyEngine` 폴백 경로로 간다.
   * @returns 문서 호스트가 아니므로 항상 false
   */
  isDocumentHost(): boolean { return false; }

  set visibleGuide(value: boolean) {
    this._visibleGuide = value;

    if (!this._root) {
      return;
    }

    const guideEl = this._root.getElementsByTagName('x-layout-guide-column');
    Array.from(guideEl).forEach(e => {
      (e as LayoutGuideColumnElement).visible = this._visibleGuide;
    });
    this._renderMarginGuide();
    this._renderUserGuides();
    for (const tf of this.querySelectorAll('x-layout-text-frame')) {
      const tfEl = tf as { model?: { hasVariableRects?: boolean }; render?: () => void };
      if (tfEl.model?.hasVariableRects) {
        tfEl.render?.();
      }
    }
  }

  /** 사용자 가이드선 목록 (페이지 trim (0, 0) 기준 mm). */
  get guides(): PageGuide[] {
    return this._guides ? [...this._guides] : [];
  }

  set guides(value: PageGuide[]) {
    const normalized = normalizePageGuides(value);
    this._guides = normalized;
    if (this._engine) {
      const current = this._engine.data;
      const { guides: _old, ...rest } = current;
      this._engine.data = normalized && normalized.length > 0
        ? { ...rest, guides: normalized }
        : rest;
    }
    this._renderUserGuides();
  }

  /** 특정 사용자 가이드선 ID를 강조 표시한다 (호버/드래그 중). */
  setHighlightedGuideId(id: string | null): void {
    if (this._highlightedGuideId === id) return;
    this._highlightedGuideId = id;
    this._renderUserGuides();
  }

  /** 피처 플래그에 의해 사용자 가이드선 표시를 억제할지 여부. */
  get userGuidesSuppressed(): boolean {
    return this._userGuidesSuppressed;
  }

  set userGuidesSuppressed(value: boolean) {
    if (this._userGuidesSuppressed === value) return;
    this._userGuidesSuppressed = value;
    this._renderUserGuides();
  }

  /** 스마트 가이드 스냅 선분 오버레이를 갱신한다. 빈 배열이면 레이어를 비운다. */
  setSmartGuides(guides: ReadonlyArray<ActiveSmartGuide>): void {
    if (guides.length === 0 || this._width <= 0 || this._height <= 0) {
      if (this._smartGuideLayerEl) {
        this._smartGuideLayerEl.replaceChildren();
      }
      return;
    }

    const svg = this._ensureOverlaySvgLayer('smart');
    svg.setAttribute('viewBox', `0 0 ${this._width} ${this._height}`);
    svg.setAttribute('preserveAspectRatio', 'none');

    const ns = 'http://www.w3.org/2000/svg';
    const frag = document.createDocumentFragment();
    const tickHalfMm = 1.2;

    for (const g of guides) {
      const line = document.createElementNS(ns, 'line');
      if (g.axis === 'x') {
        line.setAttribute('x1', String(g.posMm));
        line.setAttribute('y1', String(g.startMm));
        line.setAttribute('x2', String(g.posMm));
        line.setAttribute('y2', String(g.endMm));
      } else {
        line.setAttribute('x1', String(g.startMm));
        line.setAttribute('y1', String(g.posMm));
        line.setAttribute('x2', String(g.endMm));
        line.setAttribute('y2', String(g.posMm));
      }
      line.setAttribute('stroke', g.source === 'guide' ? '#0284c7' : '#ec4899');
      line.setAttribute('stroke-width', '1');
      line.setAttribute('vector-effect', 'non-scaling-stroke');
      if (g.source === 'page-center' || g.source === 'margin-center') {
        line.setAttribute('stroke-dasharray', '4 3');
      }
      frag.appendChild(line);

      if (g.source === 'sibling') {
        for (const endCoord of [g.startMm, g.endMm]) {
          const tick = document.createElementNS(ns, 'line');
          if (g.axis === 'x') {
            tick.setAttribute('x1', String(g.posMm - tickHalfMm));
            tick.setAttribute('y1', String(endCoord));
            tick.setAttribute('x2', String(g.posMm + tickHalfMm));
            tick.setAttribute('y2', String(endCoord));
          } else {
            tick.setAttribute('x1', String(endCoord));
            tick.setAttribute('y1', String(g.posMm - tickHalfMm));
            tick.setAttribute('x2', String(endCoord));
            tick.setAttribute('y2', String(g.posMm + tickHalfMm));
          }
          tick.setAttribute('stroke', '#ec4899');
          tick.setAttribute('stroke-width', '1');
          tick.setAttribute('vector-effect', 'non-scaling-stroke');
          frag.appendChild(tick);
        }
      }
    }

    svg.replaceChildren(frag);
  }

  /**
   * 찾기/바꾸기 텍스트 하이라이트 오버레이를 갱신한다.
   *
   * `null` 또는 빈 배열이면 레이어를 제거한다. 레이어는 최초 비-빈 설정 시에만
   * 생성되며(휘발성 — `extractData`/직렬화/`data`와 무관), mm viewBox 좌표로
   * 렌더링한다(스마트 가이드와 동일 규약). 항목별 rect는 소유 회전 컨텍스트로
   * 코너 변환해 축정렬이면 `<rect>`, 그렇지 않으면 `<polygon>`으로 그린다.
   */
  set textHighlights(items: readonly TextHighlightItem[] | null) {
    this._textHighlightItems = items ? [...items] : [];
    this._renderTextHighlights();
  }

  /**
   * 지정한 `kind` 집합에 해당하는 하이라이트만 교체하고 다른 `kind`의 하이라이트는 보존한다.
   * 찾기/바꾸기(`find`, `find-active`)와 상호 참조(`cross-ref`)가 서로를 덮어쓰지 않도록 사용한다.
   */
  replaceTextHighlights(
    kinds: readonly TextHighlightItem["kind"][],
    items: readonly TextHighlightItem[] | null,
  ): void {
    const kindSet = new Set(kinds);
    const preserved = this._textHighlightItems.filter((item) => !kindSet.has(item.kind));
    const next = items && items.length > 0 ? [...preserved, ...items] : preserved;
    this._textHighlightItems = next;
    this._renderTextHighlights();
  }

  private _renderTextHighlights(): void {
    const list = this._textHighlightItems;
    if (list.length === 0 || this._width <= 0 || this._height <= 0) {
      if (this._textHighlightLayerEl) {
        this._textHighlightLayerEl.remove();
        this._textHighlightLayerEl = null;
      }
      return;
    }

    const svg = this._ensureOverlaySvgLayer("highlight");
    svg.setAttribute("viewBox", `0 0 ${this._width} ${this._height}`);
    svg.setAttribute("preserveAspectRatio", "none");

    const ns = "http://www.w3.org/2000/svg";
    const frag = document.createDocumentFragment();

    for (const item of list) {
      const fill =
        item.kind === "find-active"
          ? TEXT_HIGHLIGHT_ACTIVE_FILL
          : item.kind === "cross-ref"
            ? TEXT_HIGHLIGHT_CROSS_REF_FILL
            : TEXT_HIGHLIGHT_FIND_FILL;
      const axisAligned = isIdentityAbsTransform(item.absTransform);

      for (const rect of item.rects) {
        const el = document.createElementNS(ns, axisAligned ? "rect" : "polygon");
        el.setAttribute("data-kind", item.kind);
        el.setAttribute("fill", fill);
        if (axisAligned) {
          el.setAttribute("x", String(rect.left));
          el.setAttribute("y", String(rect.top));
          el.setAttribute("width", String(rect.width));
          el.setAttribute("height", String(rect.height));
        } else {
          const points = transformMmRectCorners(rect, item.absTransform)
            .map(([x, y]) => `${x},${y}`)
            .join(" ");
          el.setAttribute("points", points);
        }
        frag.appendChild(el);
      }
    }

    svg.replaceChildren(frag);
  }

  private _ensureOverlaySvgLayer(kind: 'user' | 'smart' | 'highlight'): SVGSVGElement {
    const existing =
      kind === 'user'
        ? this._userGuideLayerEl
        : kind === 'smart'
          ? this._smartGuideLayerEl
          : this._textHighlightLayerEl;
    if (existing !== null && (existing.isConnected || existing.parentNode === this._shadowRoot)) {
      return existing;
    }
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const dataAttr =
      kind === 'user'
        ? 'data-user-guides'
        : kind === 'smart'
          ? 'data-smart-guides'
          : 'data-text-highlights';
    const zIndex =
      kind === 'user'
        ? Z_INDEX_USER_GUIDE
        : kind === 'smart'
          ? Z_INDEX_SMART_GUIDE
          : Z_INDEX_TEXT_HIGHLIGHT;
    svg.setAttribute(dataAttr, 'true');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');
    svg.style.cssText = [
      'position: absolute',
      'left: 0',
      'top: 0',
      'width: 100%',
      'height: 100%',
      'overflow: visible',
      'pointer-events: none',
      `z-index: ${zIndex}`,
      'display: block',
    ].join(';');
    this._shadowRoot.appendChild(svg);
    if (kind === 'user') this._userGuideLayerEl = svg;
    else if (kind === 'smart') this._smartGuideLayerEl = svg;
    else this._textHighlightLayerEl = svg;
    return svg;
  }

  private _renderUserGuides(): void {
    if (!this.isConnected) {
      if (this._userGuideLayerEl) {
        this._userGuideLayerEl.replaceChildren();
      }
      return;
    }
    const guides = this._guides;
    const suppressed = this._userGuidesSuppressed || this.editManager?.smartGuidesEnabled === false;
    if (!this._visibleGuide || suppressed || !guides || guides.length === 0 || this._width <= 0 || this._height <= 0) {
      if (this._userGuideLayerEl) {
        this._userGuideLayerEl.replaceChildren();
      }
      return;
    }

    const svg = this._ensureOverlaySvgLayer('user');
    svg.setAttribute('viewBox', `0 0 ${this._width} ${this._height}`);
    svg.setAttribute('preserveAspectRatio', 'none');

    const bleed = this._displayBleed();
    const minX = -bleed.left;
    const maxX = this._width + bleed.right;
    const minY = -bleed.top;
    const maxY = this._height + bleed.bottom;

    const ns = 'http://www.w3.org/2000/svg';
    const frag = document.createDocumentFragment();

    for (const guide of guides) {
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('data-guide-id', guide.id);
      if (guide.axis === 'x') {
        line.setAttribute('x1', String(guide.offsetMm));
        line.setAttribute('y1', String(minY));
        line.setAttribute('x2', String(guide.offsetMm));
        line.setAttribute('y2', String(maxY));
      } else {
        line.setAttribute('x1', String(minX));
        line.setAttribute('y1', String(guide.offsetMm));
        line.setAttribute('x2', String(maxX));
        line.setAttribute('y2', String(guide.offsetMm));
      }
      const isHighlighted = this._highlightedGuideId === guide.id;
      const strokeColor = isHighlighted
        ? '#0284c7'
        : guide.locked
          ? '#0891b2'
          : '#06b6d4';
      line.setAttribute('stroke', strokeColor);
      line.setAttribute('stroke-width', isHighlighted ? '1.5' : '1');
      line.setAttribute('vector-effect', 'non-scaling-stroke');
      if (guide.locked) {
        line.setAttribute('stroke-dasharray', '5 3');
      }
      frag.appendChild(line);
    }

    svg.replaceChildren(frag);
  }

  get items() {
    return Array.from(this.querySelectorAll<LayoutFrameElement>(":scope > x-layout-frame"));
  }

  /**
   * 문서 또는 지정된 프레임의 하위 요소 배치를 좌우/상하/상하좌우 반전한다.
   *
   * `targetId`를 지정하면 해당 프레임가 root가 되며 **root 프레임의 하위 요소들만** 반전한다.
   * root 프레임 자체(위치/보더/패딩)는 유지된다.
   * 생략 시 문서가 root이며, 문서의 하위 프레임들만 반전한다.
   *
   * 반전 전 편집 상태(포커스, 선택)를 해제한 후 `data` setter를 통해 반전된 데이터를
   * 적용한다. `data` setter가 `layout()` + `render()`를 자동 처리한다.
   *
   * @param options - 반전 옵션
   * @param options.axis - 반전 축 (`'horizontal'` | `'vertical'` | `'both'`)
   * @param options.targetId - 반전 root 프레임 id. 생략 시 문서가 root.
   * @throws {Error} `targetId`가 지정되었으나 해당 id를 가진 프레임를 찾지 못한 경우
   *
   * @example
   * ```ts
   * // 문서의 하위 프레임들을 좌우 반전
   * pageEl.flipLayout({ axis: 'horizontal' });
   *
   * // 특정 프레임의 하위 요소들만 상하 반전
   * pageEl.flipLayout({ axis: 'vertical', targetId: 'frame-42' });
   *
   * // 180도 회전
   * pageEl.flipLayout({ axis: 'both' });
   * ```
   */
  flipLayout(options: FlipLayoutOptions): void {
    this.editManager.blurTextFrame();
    this.editManager.clearLayoutSelection(false);

    if (this._engine) {
      const flipped = this._engine.flipLayout(options);
      this.data = flipped;
    }
  }
}

customElements.define('x-layout-page', LayoutPageElement);