/**
 * 문서 엔진 (Phase B — 페이지 모델).
 *
 * 문서는 페이지 배열(`PageEngine[]`)과 스레드 정의, 전역 기본 스타일의 단일 소스다.
 * - 페이지 스코프 배치(그리드·프레임·오버레이)는 각 `PageEngine`이 소유한다.
 * - 스레드는 페이지를 가로지르므로 문서 엔진이 소유한다: `StoryEngine` 조정,
 *   story writeback, 범위-증명 스킵, dirty/stale 신선화.
 * - `findEngineById`는 전 페이지 트리를 가로질러 조회한다 (id 기반 — 문단 id는
 *   전 페이지 통틀어 유일).
 *
 * Node.js 호환: DOM/Canvas/FontFace를 참조하지 않는다.
 * DOM 요소(`LayoutPageElement`)는 이 엔진의 결과를 표시만 한다.
 *
 * @file src/engine/document-engine.ts
 */

import { DocumentData, PageData, normalizeDocumentData } from "@/types";
import { ParagraphStyle, TextStyle, TextWrapMode } from "@/types";
import type { AbsRect, FlipLayoutOptions, FontLoaderEngine, ColorRegistryEngine, MmRect, FrameContentType } from "./types";
import { mmRectFromOriginSize, absRectToMmRect } from "./types";
import { GridCalculatorEngine } from "./grid-calculator-engine";
import { StoryEngine, StoryLayoutOptions, StoryLayoutResult } from "./thread-engine";
import { collectAutoThreadChains } from "./auto-thread-splitter";
import { PageEngine } from "./page-engine";
import { TextFrameEngine } from "./text-frame-engine";
import { FrameEngine } from "./frame-engine";
import type { ImageEngine } from "./image-engine";
import type { TableEngine } from "./table-engine";
import type { PrintPostData } from "@/types/print";
import { createDirtyError } from "./types";
import { resolveCrossPage, resolveRotatedCrossPage } from "./cross-page-span";
import type { CrossPageInboundEntry } from "./cross-page-span";
import { checkTextWrapMm } from "./overlap-engine";
import { TransientOverlay } from "./transient-overlay";

/**
 * 문서 전용 계약 (감사 D-7 — FrameEngineParent 스텁 격리).
 *
 * DocumentEngine이 FrameEngineParent를 "암시적으로 만족"하기 위해 두던
 * 스텁들(childFrameEngines[]/appendChildFrameEngine 등 no-op/absRect 0/
 * gridCalculator 매호출 생성)은 실제 소비처가 0건인 설계 부채였다. 페이지
 * 트리에 진입하는 엔진의 부모는 PageEngine이므로 문서는 FrameEngineParent
 * 계약에서 격리되고, 이 인터페이스는 문서 엔진의 **실제 표면**만 선언한다.
 *
 * @example
 * ```ts
 * // 호출부는 문서 엔진을 FrameEngineParent로 기대하지 않는다 —
 * // DocumentEngineParent로 소비하거나 구체 DocumentEngine을 쓴다.
 * function orchestrate(doc: DocumentEngineParent): void {
 *   doc.relayoutThreads();
 * }
 * ```
 */
export interface DocumentEngineParent {
  /** 문서 자체는 절대 (0,0) 사각형이 아니다 — 표시 계층이 좌표를 소유 */
  readonly absRect: AbsRect;
  /** 스레드 조정 — story writeback + 체인 재배치 (문서 스코프 단일 소스) */
  relayoutThreads(sourcetextFrameIds?: ReadonlySet<string>, pinnedtextFrameIds?: ReadonlySet<string>): StoryLayoutResult[];
  /** 문서 전체 dirty 소진 (명시적 스냅샷 경계) */
  ensureCommitted(): void;
}

/**
 * 인쇄 파이프라인이 소비하는 걸침 스팬 데이터 (§9.2).
 * `frameEngine.printPostData`는 스팬 전폭 좌표이므로, pdf-gen이 스니펫을 만들 때
 * `rectOwner` 원점을 빼서 스니펫 로컬로 평행이동한다.
 */
export type CrossPagePrintSpan = {
  frameId: string;
  frameEngine: FrameEngine;
  ownerPageNumber: number;
  pageNumbers: number[];
  offsets: number[];
  rectOwner: MmRect;
  rotationDeg?: number;
  zIndex: number;
};

export class DocumentEngine {
  private _data: DocumentData;
  private _ppm: number;
  private _fontLoader: FontLoaderEngine;
  private _colorRegistry: ColorRegistryEngine;
  private _pageEngines: PageEngine[] = [];
  private _storyEngine: StoryEngine | null = null;
  private _crossPagePrintSpans: CrossPagePrintSpan[] = [];

  private constructor(
    data: DocumentData,
    fontLoader: FontLoaderEngine,
    colorRegistry: ColorRegistryEngine,
    ppm?: number,
  ) {
    this._data = normalizeDocumentData(data);
    this._ppm = ppm ?? 0;
    this._fontLoader = fontLoader;
    this._colorRegistry = colorRegistry;
  }

  /**
   * 정적 팩토리. `new` 직접 사용 금지.
   *
   * @param data - 문서 데이터 (레거시 children 입력도 normalize로 수용)
   * @param fontLoader - 폰트 로더 엔진
   * @param colorRegistry - 컬러 레지스트리 엔진
   * @param ppm - pixels-per-mm (옵셔널, 표시 전용)
   * @returns DocumentEngine 인스턴스
   */
  static create(
    data: DocumentData,
    fontLoader: FontLoaderEngine,
    colorRegistry: ColorRegistryEngine,
    ppm?: number,
  ): DocumentEngine {
    return new this(data, fontLoader, colorRegistry, ppm);
  }

  set data(d: DocumentData) {
    this._data = normalizeDocumentData(d);
  }

  get data(): DocumentData {
    return this._data;
  }

  /** 정규화된 페이지 데이터 배열 (단일 소스) */
  get pages(): PageData[] {
    return this._data.pages ?? [];
  }

  get ppm(): number { return this._ppm; }
  set ppm(v: number) { this._ppm = v; }

  get paragraphStyle(): ParagraphStyle | undefined { return this._data.paragraphStyle; }
  get textStyle(): TextStyle | undefined { return this._data.textStyle; }

  /**
   * 문서 dirty 여부 — 소유 페이지 엔진 dirty의 집계 (단일 소스: PageEngine._dirty).
   *
   * PageEngine은 개별 setter/appendChild 등에서 `_dirty = true`를 세우고
   * `layout()`에서 해제한다. 문서는 자체 dirty 플래그를 두지 않고 페이지의
   * 상태를 집계한다 — 이중 소스는 문서 계층에서 가드가 무력화되는 원인이 된다
   * (감사 A-1: 구현은 있었으나 `_dirty`를 세는 경로가 없어 DirtyPendingError
   * 가드가 도달 불가능했다).
   *
   * @returns 소유 페이지 중 하나라도 dirty이면 true
   */
  get dirty(): boolean {
    return this._pageEngines.some(pageEngine => pageEngine.dirty);
  }

  get pageEngines(): PageEngine[] { return this._pageEngines; }

  /**
   * DOM이 소유한 페이지 엔진을 편입한다 (engine 복제 방지 — 단일 소스 유지).
   *
   * 각 페이지 요소(`LayoutPageElement`)가 독립적으로 만든 `PageEngine`을
   * 문서 엔진의 페이지 배열로 등록한다. 페이지 엔진은 기존 인스턴스 그대로
   * 재사용되므로 `_layoutCache`·rgbaData 등 증분 상태가 보존된다.
   *
   * 이후 `_layoutThreads`는 이 배열을 가로질러 프레임 문단을 조회한다.
   *
   * @param pageEngines - 페이지 엔진 배열 (문서 순서)
   */
  adoptPageEngines(pageEngines: PageEngine[]): void {
    this._pageEngines = [...pageEngines];
    const docDefaults = {
      paragraphStyle: this._data.paragraphStyle,
      textStyle: this._data.textStyle,
    };
    for (const pe of this._pageEngines) {
      pe.docDefaults = docDefaults;
    }
  }

  get resources(): { ppm: number; fontLoader: FontLoaderEngine; colorRegistry: ColorRegistryEngine } {
    return { ppm: this._ppm, fontLoader: this._fontLoader, colorRegistry: this._colorRegistry };
  }

  /**
   * 스레드 체인을 배치한다. 페이지 엔진은 DOM 또는 Node 직접 경로에서 이미
   * 구축되어 있다(자체 layout 또는 `adoptPageEngines`). stories가 없으면 no-op.
   */
  layout(): void {
    this._ensureAutoThreads();
    this._resolveCrossPage();
    this._layoutThreads();
  }

  /**
   * 자동 체인 분할(감사 §6.7.5 옵션 B) — group-article 감지 기반 기사별
   * 체인을 engine.data.stories에 materialize한다.
   *
   * **정책 게이트**: 데이터에 명시적 stories가 존재하면 정책 OFF — 호스트
   * 정의가 우선하며 기존 동작은 byte-identical이다. 명시적 stories가 없고
   * group-article 프레임 감지 결과가 있을 때만 자동 체인을 주입한다.
   *
   * **반영 대상은 이 엔진의 `_data.stories`뿐이다** — 모든 스레드 소비자
   * (thread-relayout-coordinator, edit-manager, document/page 요소)가
   * `engine.data.stories`를 직접 읽으므로 소비자 변경 없이 자동 체인이
   * 타이핑 전파·writeback·커서 이관 전 경로에 보인다. 호스트 데이터 객체는
   * 변이하지 않는다 (단일 소스는 엔진 — RULES.md §3).
   *
   * story는 발명하지 않는다: 자동 체인의 `content`는 undefined이며
   * `StoryEngine` step-1 폴백(`thread.content ?? head.textContent`)이
   * head 프레임이 소유한 텍스트를 story로 쓴다. 이후 편집 writeback은
   * `originOf`를 통해 이 materialize된 객체에 기록된다 (identity 계약 —
   * materialize는 최초 1회이고 이후 재사용하므로 writeback 기록이 유지된다).
   */
  private _ensureAutoThreads(): void {
    const stories = this._data.stories;
    if (stories !== undefined && stories.length > 0) return;
    const auto = collectAutoThreadChains(this._pageEngines, stories);
    if (auto.length === 0) return;
    this._data = { ...this._data, stories: auto };
  }

  /**
   * 다중 면 걸침 해석 단계 (§5.1-②) — 매 문서 레이아웃마다 실행.
   *
   * 순서 계약상 이 단계는 페이지 트리 구축(①) 이후·스레딩(③) 이전에 실행된다.
   * 하는 일:
   * 1. 모든 면의 유입 레지스트리와 최상위 프레임의 걸침 오버라이드를 소거한다
   *    (declarative 재파생 — 잔재 방지).
   * 2. 면 직속 프레임을 축정렬 descriptor 경로/회전 쿼드 경로로 해석한다.
   * 3. 유효 해석에 대해 소유 `FrameEngine` 렌더 오버라이드를 주입하고,
   *    각 관여 면에 유입 레지스트리 항목(로컬 좌표 환산)을 추가한다.
   *
   * 걸침 후보가 하나도 없으면 레지스트리 소거 후 즉시 반환한다 —
   * 비걸침 문서는 0비용이며 기존 레이아웃과 byte-identical하다 (R4).
   *
   * @returns 없음
   * @throws 없음 — 무효 descriptor는 해석기가 `null`로 수렴시킨다.
   *
   * @example
   * ```ts
   * engine.layout();
   * engine.pageEngines[0].crossPageInbound; // [{ frameId, renderRectLocal, … }]
   * ```
   */
  private _resolveCrossPage(): void {
    this._crossPagePrintSpans = [];
    const candidates = new Set<FrameEngine>();
    for (const pageEngine of this._pageEngines) {
      pageEngine.clearCrossPageInbound();
      for (const frameEngine of pageEngine.childFrameEngines) {
        frameEngine.clearCrossPageSpan();
        if (frameEngine.crossPage !== undefined || frameEngine.rotation !== undefined) {
          candidates.add(frameEngine);
        } else {
          this._clearCrossPageComposite(frameEngine);
        }
      }
    }
    if (candidates.size === 0) return;

    const docData = { ...this._data, pages: this._pageEngines.map((pe) => pe.data) };
    const pageByNumber = new Map<number, PageEngine>();
    for (const pageEngine of this._pageEngines) {
      const number = pageEngine.data.pageNumber;
      if (number !== undefined) pageByNumber.set(number, pageEngine);
    }

    type ResolvedSpan = {
      frame: FrameEngine;
      ownerPageNumber: number;
      pageNumbers: number[];
      offsets: number[];
      renderRectOwner: MmRect;
      rotationDeg?: number;
    };
    const resolved: ResolvedSpan[] = [];

    for (const pageEngine of this._pageEngines) {
      const ownerPage = pageEngine.data;
      const ownerNumber = ownerPage.pageNumber;
      if (ownerNumber === undefined) continue;

      for (const frameEngine of pageEngine.childFrameEngines) {
        const frameData = frameEngine.data;

        if (frameData.rotation !== undefined) {
          const rotated = resolveRotatedCrossPage(docData, ownerPage, frameData);
          if (rotated === null) continue;
          frameEngine.setCrossPageActive(true);
          resolved.push({
            frame: frameEngine,
            ownerPageNumber: ownerNumber,
            pageNumbers: rotated.pageNumbers,
            offsets: rotated.offsets,
            renderRectOwner: rotated.declaredRect,
            rotationDeg: frameData.rotation,
          });
          continue;
        }

        if (frameData.crossPage === undefined) continue;
        const span = resolveCrossPage(docData, ownerPage, frameData);
        if (span === null) continue;

        frameEngine.setCrossPageSpan({
          renderRect: span.renderRect,
          spanWidthMm: span.spanWidthMm,
          spanHeightMm: span.renderRect.height,
          ...(span.composite ? { composite: span.composite } : {}),
        });
        if (span.composite) {
          this._applyCrossPageComposite(frameEngine, span.composite);
        }
        resolved.push({
          frame: frameEngine,
          ownerPageNumber: ownerNumber,
          pageNumbers: span.pageNumbers,
          offsets: span.offsets,
          renderRectOwner: span.renderRect,
        });
      }
    }

    const resolvedFrames = new Set(resolved.map((item) => item.frame));
    for (const frameEngine of candidates) {
      if (!resolvedFrames.has(frameEngine)) this._clearCrossPageComposite(frameEngine);
    }

    for (const item of resolved) {
      const frameId = item.frame.data.id;
      if (frameId === undefined) continue;

      const contentType = item.frame.contentType;
      const textWrapMode = this._crossPageTextWrapMode(item.frame);

      for (let i = 0; i < item.pageNumbers.length; i++) {
        const target = pageByNumber.get(item.pageNumbers[i]!);
        if (target === undefined) continue;

        const offset = item.offsets[i]!;
        const renderRectLocal = mmRectFromOriginSize(
          item.renderRectOwner.left - offset,
          item.renderRectOwner.top,
          item.renderRectOwner.width,
          item.renderRectOwner.height,
        );

        const entry: CrossPageInboundEntry = {
          frameId,
          ownerPageNumber: item.ownerPageNumber,
          zIndex: item.frame.renderZIndex,
          contentType,
          textWrapMode,
          renderRectLocal,
          renderRectOwner: item.renderRectOwner,
          sourceFrameEngine: item.frame,
          ...(item.rotationDeg !== undefined ? { rotationDeg: item.rotationDeg } : {}),
        };
        target.setCrossPageInbound([...target.crossPageInbound, entry]);
      }
    }

    this._crossPagePrintSpans = resolved
      .filter((item) => (item.frame.data.id ?? "") !== "")
      .map((item) => ({
        frameId: item.frame.data.id!,
        frameEngine: item.frame,
        ownerPageNumber: item.ownerPageNumber,
        pageNumbers: item.pageNumbers,
        offsets: item.offsets,
        rectOwner: item.renderRectOwner,
        ...(item.rotationDeg !== undefined ? { rotationDeg: item.rotationDeg } : {}),
        zIndex: item.frame.renderZIndex,
      }));

    if (resolved.length > 0) {
      const foreign = this._buildForeignOverlays();
      const touchedPages = new Set<PageEngine>();
      for (const [frameId, overlays] of foreign) {
        const engine = this.findEngineById(frameId);
        if (!(engine instanceof FrameEngine)) continue;
        engine.setForeignOverlays(overlays);
        for (const pageEngine of this._pageEngines) {
          if (pageEngine.findEngineById(frameId) === engine) touchedPages.add(pageEngine);
        }
      }
      for (const pageEngine of touchedPages) pageEngine.refreshOverlays();
    }
  }

  /**
   * 걸침 프레임의 외래 오버랩 소스를 계산한다 (§7.2 — 정/역/스팬×스팬 단일 알고리즘).
   *
   * 각 면의 엔티티(로컬 프레임 + 유입 걸침 프레임)를 열거하고, 텍스트 소비자 T가
   * z가 엄격히 높은 교차 소스 U를 회피하도록 합성 `TransientOverlay`(소비자
   * 소유-로컬 좌표)를 만든다. 같은 소유 면 쌍은 기존 형제 `overlayElements`가
   * 처리하므로 제외한다(이중 주입 방지).
   *
   * @returns 소비자 프레임 id → 외래 오버랩 소스 배열 (파생·미저장)
   * @throws 없음
   *
   * @example
   * ```ts
   * const foreign = this._buildForeignOverlays();
   * pageEngine.setForeignOverlays(foreign);
   * pageEngine.refreshOverlays();
   * ```
   */
  private _buildForeignOverlays(): Map<string, FrameEngine[]> {
    type Entity = {
      frameId: string;
      ownerPageNumber: number;
      z: number;
      contentType: FrameContentType;
      textWrapMode: TextWrapMode;
      source: FrameEngine;
      rectLocal: MmRect;
      ownerOffset: number;
    };

    const byPage = new Map<number, Entity[]>();
    const ensureList = (pageNumber: number): Entity[] => {
      const existing = byPage.get(pageNumber);
      if (existing) return existing;
      const created: Entity[] = [];
      byPage.set(pageNumber, created);
      return created;
    };

    for (const pageEngine of this._pageEngines) {
      const pageNumber = pageEngine.data.pageNumber;
      if (pageNumber === undefined) continue;
      const list = ensureList(pageNumber);
      for (const frame of pageEngine.childFrameEngines) {
        const frameId = frame.data.id;
        if (frameId === undefined) continue;
        list.push({
          frameId,
          ownerPageNumber: pageNumber,
          z: frame.renderZIndex,
          contentType: frame.contentType,
          textWrapMode: this._crossPageTextWrapMode(frame),
          source: frame,
          rectLocal: absRectToMmRect(frame.absRect),
          ownerOffset: 0,
        });
      }
      for (const entry of pageEngine.crossPageInbound) {
        list.push({
          frameId: entry.frameId,
          ownerPageNumber: entry.ownerPageNumber,
          z: entry.zIndex,
          contentType: entry.contentType,
          textWrapMode: entry.textWrapMode,
          source: entry.sourceFrameEngine,
          rectLocal: entry.renderRectLocal,
          ownerOffset: entry.renderRectOwner.left - entry.renderRectLocal.left,
        });
      }
    }

    const out = new Map<string, FrameEngine[]>();
    const seen = new Set<string>();
    for (const entities of byPage.values()) {
      for (const consumer of entities) {
        if (!(consumer.source.contentElement instanceof TextFrameEngine)) continue;
        for (const source of entities) {
          if (source.source === consumer.source) continue;
          if (consumer.ownerPageNumber === source.ownerPageNumber) continue;
          if (source.z <= consumer.z) continue;
          if (source.textWrapMode === "none") continue;
          const key = `${consumer.frameId}|${source.frameId}`;
          if (seen.has(key)) continue;

          const consumerRect: AbsRect = {
            absLeft: consumer.rectLocal.left,
            absTop: consumer.rectLocal.top,
            absWidth: consumer.rectLocal.width,
            absHeight: consumer.rectLocal.height,
          };
          const localSourceRect = {
            absLeft: source.rectLocal.left,
            absTop: source.rectLocal.top,
            absWidth: source.rectLocal.width,
            absHeight: source.rectLocal.height,
          };
          const localOverlay = new TransientOverlay(source.source, localSourceRect);
          if (!checkTextWrapMm(consumerRect, localOverlay.rotatedAabbOf())) continue;

          const injectedRect = {
            absLeft: source.rectLocal.left + consumer.ownerOffset,
            absTop: source.rectLocal.top,
            absWidth: source.rectLocal.width,
            absHeight: source.rectLocal.height,
          };
          const overlay = new TransientOverlay(source.source, injectedRect);
          seen.add(key);
          const list = out.get(consumer.frameId);
          if (list) list.push(overlay as unknown as FrameEngine);
          else out.set(consumer.frameId, [overlay as unknown as FrameEngine]);
        }
      }
    }
    return out;
  }

  /**
   * 걸침 프레임 텍스트 엔진에 복합 단을 주입하고 재래핑한다 (§4.4 해석 패스 경로).
   *
   * @param frame - 소유 프레임 엔진
   * @param composite - 해석기가 산출한 복합 단
   * @returns 없음
   * @throws 없음
   *
   * @example
   * ```ts
   * this._applyCrossPageComposite(frame, { widths: [37, 37, 37, 37], gaps: [3, 20, 3] });
   * ```
   */
  private _applyCrossPageComposite(
    frame: FrameEngine,
    composite: { widths: number[]; gaps: number[] },
  ): void {
    const content = frame.contentElement;
    if (!(content instanceof TextFrameEngine)) return;
    content.setCrossPageColumns(composite.widths, composite.gaps);
    content.layoutText();
  }

  /**
   * 걸침 복합 단을 해제하고 선언 column/gap 파생으로 복귀시킨다 (§4.6 소거 폴백).
   *
   * @param frame - 소유 프레임 엔진
   * @returns 없음
   * @throws 없음
   *
   * @example
   * ```ts
   * clearCrossPageComposite(frame); // 무효 descriptor → 일반 프레임으로 degrade
   * ```
   */
  private _clearCrossPageComposite(frame: FrameEngine): void {
    const content = frame.contentElement;
    if (!(content instanceof TextFrameEngine)) return;
    if (content.clearCrossPageColumns()) content.layoutText();
  }

  /**
   * 프레임 콘텐츠의 오버랩 소스 자격(`textWrapMode`)을 판정한다 (§7.2).
   *
   * 이미지/텍스트는 실제 엔진 값, 표는 `'frame'`, 빈/중첩 프레임은 자식
   * 텍스트 프레임 값을 사용한다(없으면 `'frame'`).
   *
   * @param frame - 대상 프레임 엔진
   * @returns 실타입 `TextWrapMode` (`'contour' | 'bounding-box' | 'none'`)
   * @throws 없음
   *
   * @example
   * ```ts
   * this._crossPageTextWrapMode(imageFrame); // 'contour' | 'bounding-box' | 'none'
   * ```
   */
  private _crossPageTextWrapMode(frame: FrameEngine): TextWrapMode {
    const contentType = frame.contentType;
    if (contentType === "image") {
      const image = frame.contentElement as ImageEngine | null;
      return image?.textWrapMode ?? "contour";
    }
    if (contentType === "text-frame") {
      const text = frame.contentElement as TextFrameEngine | null;
      return text?.textWrapMode ?? "bounding-box";
    }
    if (contentType === "table") return "bounding-box";
    const text = frame.childEngines.find(
      (engine): engine is TextFrameEngine => engine instanceof TextFrameEngine,
    );
    return text?.textWrapMode ?? "bounding-box";
  }

  /**
   * 전 페이지 트리를 가로질러 엔진을 조회한다 (id 기반).
   *
   * @param id - 검색할 엔진 ID
   * @returns 일치하는 엔진 또는 undefined
   */
  findEngineById(id: string): FrameEngine | TextFrameEngine | ImageEngine | TableEngine | undefined {
    for (const pageEngine of this._pageEngines) {
      const found = pageEngine.findEngineById(id);
      if (found) return found;
    }
    return undefined;
  }

  /**
   * 여러 ID의 엔진을 전 페이지 트리 1회 순회로 일괄 조회한다.
   *
   * @param ids - 검색할 엔진 ID 집합
   * @returns id → 엔진 맵
   */
  findEnginesByIds(ids: ReadonlySet<string>): Map<string, FrameEngine | TextFrameEngine | ImageEngine | TableEngine> {
    const out = new Map<string, FrameEngine | TextFrameEngine | ImageEngine | TableEngine>();
    for (const pageEngine of this._pageEngines) {
      for (const [id, engine] of pageEngine.findEnginesByIds(ids)) {
        out.set(id, engine);
      }
    }
    return out;
  }

  /**
   * 문서 전체 printPostData (페이지 순서, 페이지별 z-index 정렬).
   *
   * @throws DirtyPendingError dirty 페이지가 있으면
   */
  get printPostData(): PrintPostData[] {
    if (this.dirty) throw createDirtyError('DocumentEngine');
    const out: PrintPostData[] = [];
    for (const pageEngine of this._pageEngines) {
      out.push(...pageEngine.printPostData);
    }
    return out;
  }

  /**
   * 모든 페이지 엔진의 pending 변경을 커밋한다 (명시적 스냅샷 경계).
   */
  public ensureCommitted(): void {
    for (const pageEngine of this._pageEngines) {
      pageEngine.ensureCommitted();
    }
  }

  /**
   * 인쇄용 걸침 스팬 목록 (§9.2 — 파생·미저장).
   *
   * @returns 현재 문서 레이아웃에서 해석된 걸침 프레임 목록
   * @throws 없음
   *
   * @example
   * ```ts
   * docEngine.crossPagePrintSpans; // [{ frameId, frameEngine, rectOwner, pageNumbers, offsets, zIndex }]
   * ```
   */
  get crossPagePrintSpans(): readonly CrossPagePrintSpan[] {
    return this._crossPagePrintSpans;
  }

  /**
   * 문서 전체 데이터를 엔진 현재 상태에서 추출한다.
   *
   * @throws DirtyPendingError dirty 페이지가 있으면
   */
  get extractData(): DocumentData {
    if (this.dirty) throw createDirtyError('DocumentEngine');
    return {
      ...this._data,
      pages: this._pageEngines.map(pe => pe.extractData),
    };
  }

  /**
   * 스레드 체인을 순차 배치한다. stories가 없으면 no-op.
   * 로직은 PageEngine에서 이동 없이 그대로 이식 (PageEngine 소스 참조).
   */
  private _layoutThreads(opts?: StoryLayoutOptions): StoryLayoutResult[] {
    const stories = this._data.stories;
    if (!stories || stories.length === 0) return [];
    if (!this._storyEngine) {
      this._storyEngine = StoryEngine.create();
    }
    return this._storyEngine.layoutThreads(
      stories,
      id => this.findEngineById(id),
      ids => this.findEnginesByIds(ids),
      opts,
    );
  }

  /**
   * 스레드 배치를 재실행한다 (편집 전파 경로).
   *
   * @param sourcetextFrameIds - 편집이 발생한 프레임 id 집합
   * @param pinnedtextFrameIds - 스킵 금지 프레임 id 집합 (포커스된 문단)
   * @returns 스레드별 배치 결과 배열
   */
  public relayoutThreads(sourcetextFrameIds?: ReadonlySet<string>, pinnedtextFrameIds?: ReadonlySet<string>): StoryLayoutResult[] {
    let editPsByThreadKey: Map<string, number> | undefined;
    if (sourcetextFrameIds && sourcetextFrameIds.size > 0) {
      editPsByThreadKey = this._writebackThreadStory(sourcetextFrameIds);
    }
    return this._layoutThreads({ editPsByThreadKey, pinnedtextFrameIds });
  }

  /**
   * 지정 스레드 프레임들을 신선한 상태로 만든다 (범위-증명 편집 안전장치).
   *
   * @param textFrameIds - 신선화 대상 프레임(문단) id 집합
   * @returns 신선화가 실제로 수행됐으면 true
   */
  public ensureThreadtextFramesFresh(textFrameIds: ReadonlySet<string>): boolean {
    const stories = this._data.stories;
    if (!stories || stories.length === 0) return false;
    if (textFrameIds.size === 0) return false;
    const te = this._storyEngine;
    if (!te) return false;
    const touched = new Set<string>();
    for (const thread of stories) {
      const ids = thread.textFrameIds ?? [];
      if (!ids.some(id => textFrameIds.has(id))) continue;
      const key = StoryEngine.threadKeyOf(thread);
      if (te.hasStaleSkippedtextFrames(key)) touched.add(key);
    }
    if (touched.size === 0) return false;
    this._layoutThreads();
    for (const thread of stories) {
      const key = StoryEngine.threadKeyOf(thread);
      if (!touched.has(key)) continue;
      for (const id of thread.textFrameIds ?? []) {
        const pe = this.findEngineById(id);
        if (pe instanceof TextFrameEngine && pe.hasPendingChanges) {
          pe.layoutText();
        }
      }
    }
    return true;
  }

  /**
   * 편집 프레임의 textContent를 소속 스레드의 story에 writeback한다.
   *
   * PageEngine 구현과 동일 로직 — 소유자만 DocumentEngine으로 바뀌었다.
   * story(stories[].content)는 문서 데이터의 원본 객체에 기록된다 (객체 identity
   * 계약 — StoryEngine이 커밋 체인을 키잉할 때 동일 참조를 요구).
   *
   * @param sourcetextFrameIds - 편집이 발생한 프레임 id 집합
   * @returns 스레드 키 → 편집 시작 오프셋(Ps) 맵
   */
  private _writebackThreadStory(sourcetextFrameIds: ReadonlySet<string>): Map<string, number> {
    const editPsByThread = new Map<string, number>();
    const stories = this._data.stories;
    if (!stories) return editPsByThread;
    // 소속 판정은 StoryEngine.validate의 first-claim-wins 단일 소스를 소비한다
    // (RULES §1.10 — validate(정합성)·layoutThreads(배치)·writeback(story 기록)이
    // 동일 판정을 사용해야 한다. 별도 claimed Set은 발산 원인이므로 금지).
    // 소속 조회는 **판정된(judged) textFrameIds**로 한다 — 중복 소속 프레임은
    // 첫 thread만 소유하므로 둘째 thread에서 편집 프레임을 찾지 않는다.
    // story 기록은 originOf로 되찾은 **원본 객체**에 한다 — validate 복사본에
    // 기록하면 engine.data.stories 원본에 반영되지 않아 story가 소실된다
    // (identity 계약).
    const originThreads = stories;
    const validThreads = StoryEngine.validate(stories);
    for (const judgedThread of validThreads) {
      const judgedIds = (judgedThread.textFrameIds ?? []).filter(Boolean);
      const sourceId = judgedIds.find(id => sourcetextFrameIds.has(id));
      if (sourceId === undefined) continue;
      const thread = StoryEngine.originOf(judgedThread, originThreads);
      if (thread === undefined) continue;
      const sourcePe = this.findEngineById(sourceId);
      if (!(sourcePe instanceof TextFrameEngine)) continue;
      const oldStory = thread.content;
      const newStory = sourcePe.textContent;
      thread.content = newStory;
      const key = StoryEngine.threadKeyOf(thread);
      if (oldStory === undefined) {
        editPsByThread.set(key, 0);
      } else {
        const oldPlain = TextFrameEngine.plainTextOf(oldStory);
        const newPlain = sourcePe.plainText;
        if (oldPlain.length === newPlain.length
          && this._firstDiffOffset(oldPlain, newPlain) === oldPlain.length) {
          editPsByThread.set(key, sourcePe.contentFrom);
        } else {
          editPsByThread.set(key, this._firstDiffOffset(oldPlain, newPlain));
        }
      }
    }
    return editPsByThread;
  }

  /**
   * 두 문자열의 첫 차이 오프셋을 반환한다. 동일하면 짧은 쪽 길이를 반환한다.
   *
   * @param a - 이전 story
   * @param b - 새 story
   * @returns 첫 차이 오프셋
   */
  private _firstDiffOffset(a: string, b: string): number {
    const n = Math.min(a.length, b.length);
    let i = 0;
    while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
    return i;
  }

  /**
   * flipLayout은 페이지 엔진 소유 — 문서는 페이지에 위임한다.
   * (FrameEngineParent 스텁이 아니라 실제 위임 메서드로 유지 — DOM page.element가
   *  문서 스코프 반전을 요청할 수 있다.)
   */
  flipLayout(options: FlipLayoutOptions): void {
    for (const pageEngine of this._pageEngines) {
      pageEngine.flipLayout(options);
    }
  }

  /** 프레임 레이아웃 결과 스코프다운 스텁 (문서는 페이지 배열만 소유). */
  get frameLayoutResults(): PageData[] {
    return this._pageEngines.map(pe => pe.extractData);
  }

  /** AbsRect 스텁 (문서는 물리적 사각형이 아니다 — 표시 계층이 좌표를 소유). */
  get absRect(): AbsRect { return { absLeft: 0, absTop: 0, absWidth: 0, absHeight: 0 }; }

  /**
   * 그리드 계산기 스텁 — 그리드는 페이지 스코프 (PageEngine 소유).
   *
   * 매호출 `GridCalculatorEngine.create`였던 스텁(D-7)을 싱글턴으로 교체한다 —
   * 호출자는 0건이지만 미래 호출자가 매호출 새 인스턴스 할당을 유발하지
   * 않도록 불변 빈 계산기를 1회만 생성한다.
   */
  private static readonly _EMPTY_GRID = GridCalculatorEngine.create(
    { width: 0, height: 0, columns: 1, gap: 0, paragraphStyle: {}, textStyle: {}, isFrame: true },
  );
  get gridCalculator(): GridCalculatorEngine { return DocumentEngine._EMPTY_GRID; }
}