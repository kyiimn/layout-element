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

import { DocumentData, LockupData, PageData, FrameData, TableData, PageVariableContext, DEFAULT_ENDNOTE_OPTIONS, DEFAULT_FOOTNOTE_OPTIONS, type NoteItemData, type TextInlineData, type DataRecord, type BookDocumentRuntimeContext } from "@/types";
import { createLogger } from "@/utils/logger";
import { buildEngineResources, getInkManagerKey } from "./color-resolver";
import { normalizeDocumentData } from "./document-normalize";
import { computeDocumentNoteNumbers } from "./note-numbering";
import { applyEndnoteStoryTextToRegistry } from "./endnote-sync";
import { ParagraphBlockStyle, ParagraphStyle, TextStyle } from "@/types";
import type { AbsRect, FontLoaderEngine, ColorRegistryEngine } from "./types";
import { GridCalculatorEngine } from "./grid-calculator-engine";
import type { StoryData } from "@/types";
import { StoryEngine, StoryLayoutOptions, StoryLayoutResult } from "./thread-engine";
import { TextFrameFootnoteContext } from "./text-frame-engine";
import {
  TableStoryEngine,
  stripRowFragmentIds,
  collectCellTextEngines,
  type TableStoryFootnoteSupport,
  type TableStoryLayoutResult,
  type TableFragmentCellMapping,
  type TableFragmentFrameMeta,
} from "./table-story-engine";
import type { DocumentNoteNumbers } from "./note-numbering";
import type { FootnoteOptions, EndnoteOptions } from "@/types";
import { TableBorderStore } from "./border-store";
import { collectAutoThreadChains } from "./auto-thread-splitter";
import { PageEngine } from "./page-engine";
import { buildRowTable, buildRowGutters, type RowGutters, type RowPageEntry, type RowTableDocMeta } from "./cross-page-geometry";
import { resolvePageEffectiveNumbers, resolvePageEffectiveSections } from "./page-order";
import { projectMasterFramesForPage } from "./master-resolver";
import { areListCounterSeedMapsEqual, cloneListCounterState, type ListCounterState } from "./list-numbering";
import { normalizeParagraphBlocks } from "./style-resolver";
import {
  localRectOf,
  resolveCrossPage,
  type CrossPageInboundEntry,
  type CrossPageResolution,
} from "./cross-page-span";
import { filterOverlayCandidates, getOverlayWrapMode } from "./overlay-filter";
import { FrameEngine, type CrossPageSpanOverride } from "./frame-engine";
import { TransientOverlay } from "./transient-overlay";
import { TextFrameEngine } from "./text-frame-engine";
import { hasNoteTokens } from "./document-walker";
import type { ImageEngine } from "./image-engine";
import { TableEngine } from "./table-engine";
import type { PrintPostData } from "@/types/print";
import { createDirtyError } from "./types";

const logger = createLogger("DocumentEngine");

/** 인쇄 스니펫의 면별 배치 (delta = 소유 면 로컬 → 대상 면 로컬). */
export type CrossPagePrintPlacement = {
  pageNumber: number;
  deltaXMm: number;
  deltaYMm: number;
};

export type NoteScanFrameEntry = {
  frameId: string;
  pageIdx: number;
  readingKey: readonly number[];
  content: string | (string | TextInlineData)[];
};

/**
 * 노트 본문 기록(`updateFootnoteBody`)이 소유 채널만 재배치하도록 `_resolveFootnotes`가
 * 산출하는 참조 소유권 인덱스.
 *
 * 키 입력 1회마다 문서 전체(`stories`·페이지 트리·`tableStories`)를 다시 걷지 않기
 * 위한 것이다. 노트 참조 토큰의 토폴로지를 바꾸는 경로(노트 추가·삭제·변환·스토리
 * 변경)는 모두 `_resolveFootnotes`를 거치므로 그 결과가 단일 소스이며, 본문 기록은
 * 토폴로지를 바꾸지 않는다.
 */
type FootnoteOwners = {
  /** 토큰을 포함한 스토리의 thread key. */
  threadKeys: Set<string>;
  /** 토큰을 포함한 독립(비스토리) 텍스트 프레임 id. */
  frameIds: Set<string>;
  /** 토큰을 포함한 셀을 가진 표 스토리 key. */
  tableStoryKeys: Set<string>;
};

/**
 * 인라인 콘텐츠에서 노트 참조 id를 수집한다.
 *
 * @param content - 문자열 또는 인라인 run 배열
 * @param out - 수집 대상 집합(중복은 Set이 흡수)
 * @returns 없음 — `out`을 제자리에서 채운다
 * @throws 없음
 */
const collectNoteTokenIds = (content: unknown, out: Set<string>): void => {
  if (!Array.isArray(content)) return;
  for (const item of content) {
    if (typeof item === "string") continue;
    if (item.footnoteId !== undefined && item.footnoteId !== "") out.add(item.footnoteId);
    if (item.endnoteId !== undefined && item.endnoteId !== "") out.add(item.endnoteId);
  }
};

/**
 * 인쇄용 걸침 프레임 스니펫 (§12).
 *
 * `items`는 소유 면 로컬(mm) 좌표의 일반 `printPostData`이고, 각 면은
 * `deltaXMm`만큼 평행이동해 물리 페이지 경계로 클립해 그린다. 소유 면의
 * 일반 `printPostData`에서는 이 프레임이 제외되어 중복 출력이 없다.
 */
export type CrossPagePrintSnippet = {
  frameId: string;
  ownerPageNumber: number;
  zIndex: number;
  rotationDeg?: number;
  widthMm: number;
  heightMm: number;
  ownerLeftMm: number;
  ownerTopMm: number;
  items: PrintPostData[];
  placements: CrossPagePrintPlacement[];
};

const primitiveArraysEqual = (
  a: readonly string[] | readonly number[] | undefined,
  b: readonly string[] | readonly number[] | undefined,
): boolean => {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
};

const noteSeedsEqual = (
  a: Readonly<{ footnote?: number; endnote?: number }> | undefined,
  b: Readonly<{ footnote?: number; endnote?: number }> | undefined,
): boolean => {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return a.footnote === b.footnote && a.endnote === b.endnote;
};

const bookContextsEqual = (
  a: BookDocumentRuntimeContext | undefined,
  b: BookDocumentRuntimeContext | undefined,
): boolean => {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return (
    a.documentId === b.documentId &&
    a.pageCountText === b.pageCountText &&
    a.chapterNumberText === b.chapterNumberText &&
    primitiveArraysEqual(a.formattedPageNumbers, b.formattedPageNumbers) &&
    primitiveArraysEqual(a.effectivePageNumbers, b.effectivePageNumbers) &&
    areListCounterSeedMapsEqual(a.initialNamedListSeeds, b.initialNamedListSeeds) &&
    noteSeedsEqual(a.initialNoteSeeds, b.initialNoteSeeds)
  );
};

export class DocumentEngine {
  private _data: DocumentData;
  private _ppm: number;
  private _fontLoader: FontLoaderEngine;
  private _colorRegistry: ColorRegistryEngine;
  private _pageEngines: PageEngine[] = [];
  private _adoptedInkManagerKeys = new WeakMap<PageEngine, string>();
  private _masterVariableContext: PageVariableContext | undefined = undefined;

  /** 데이터 병합 활성 레코드 (런타임 전용, 직렬화 금지). */
  private _dataRecordContext: DataRecord | undefined = undefined;
  /** 북 런타임 컨텍스트 (런타임 전용, 직렬화 금지). */
  private _bookContext: BookDocumentRuntimeContext | undefined = undefined;
  /** 마지막 명명 목록 해석의 북 연속(`continueAcrossBook`) 최종 카운터 스냅샷. */
  private _bookFinalNamedListStates: Map<string, ListCounterState> = new Map();
  private _hasNamedListSeedsActive = false;
  private _lastListCounterChangedIds: Set<string> = new Set();
  private _storyEngine: StoryEngine | null = null;
  private _tableStoryEngine: TableStoryEngine | null = null;
  private _tableStoryResults: TableStoryLayoutResult[] = [];
  /**
   * 각주/미주 컨텍스트가 무장된(`setFootnoteContext`) 엔진 집합. 다음 resolve에서
   * 재무장되지 않으면 본문 참조가 사라졌다는 뜻이므로 stale 컨텍스트(본문 한계·
   * 참조 치환 뷰)를 해제해 각주 삭제 시 공간이 회수되게 한다.
   */
  private _footnoteContextEngines: Set<TextFrameEngine> = new Set();
  /**
   * 마지막 `_resolveFootnotes`가 산출한 노트 번호 캐시.
   *
   * `updateFootnoteBody`(본문 변경)는 번호를 바꾸지 않으므로(계획 A-1.6 — 번호
   * 재계산 없음) 이 캐시를 재사용한다. 캐시는 번호를 바꿀 수 있는 경로(노트
   * 추가·삭제·변환·스토리 변경)가 반드시 거치는 `_resolveFootnotes`에서 갱신·
   * 소거되므로 항상 번호의 현재 값이다. 첫 resolve 전에는 누적(null)되며 그때는
   * 폴백 산출한다.
   */
  private _noteNumbersCache: DocumentNoteNumbers | null = null;
  /**
   * 마지막 `_resolveFootnotes`가 산출한 노트 참조 소유권 인덱스. `updateFootnoteBody`가
   * 문서 전체 스캔 없이 소유 채널만 재배치하는 근거다(§9.6 문서 규모 독립성).
   */
  private _footnoteOwners: Map<string, FootnoteOwners> | null = null;
  /** 마지막 resolve의 노트 레지스트리 — 문맥이 공유하는 라이브 맵(본문 기록 시 제자리 갱신). */
  private _footnoteById: Map<string, NoteItemData> | null = null;
  /** 노트 본문 기록 세대 — 공유 라이브 맵 변이를 컨텍스트 비교에서 드러낸다. */
  private _footnoteBodyRevision = 0;
  /** thread key → 소유 스토리. 본문 기록 재무장이 전체 `stories` 순회 없이 대상을 찾는다. */
  private _storyByThreadKey: Map<string, StoryData> | null = null;
  /** 텍스트 프레임 id → 엔진. 본문 기록 재배치가 `findEngineById` 전 트리 탐색을 지불하지 않는다. */
  private _textFrameEngineById: Map<string, TextFrameEngine> | null = null;
  private _masterTableByStoryKey: Map<string, import("@/types").TableData> = new Map();

  /**
   * 다중 면 걸침(스팬) 피처 플래그 (ENGINE.md § 14 D-21).
   *
   * 기본 OFF. OFF이면 `_resolveCrossPage`가 즉시 반환하므로 비걸침 문서는
   * 0비용·byte-identical이다. `DocumentData`에 저장하지 않는다 — 직렬화
   * 데이터에는 선언 descriptor만 존재해야 한다.
   */
  private _crossPageSpan = false;

  /**
   * 뷰 거터 활성 플래그 (ENGINE.md §14).
   *
   * DOM 편집 호스트(`LayoutDocumentElement`)만 `true`로 켜며, Node/pdf-gen 인쇄
   * 경로는 기본 `false`(무갭 물리)를 유지한다. `true`일 때 스팬 렌더
   * (`resolveCrossPage`)와 foreign overlay가 pages 모드 bleed 거터(뷰 좌표)를
   * 반영한다 — `crossPagePrintSnippets`는 이 플래그와 무관하게 무갭이다.
   */
  private _viewGutterEnabled = false;

  /** 이전 레이아웃에서 스팬을 적용했는지 — 플래그 OFF 시 명시적 클린업 트리거(D-20). */
  private _hadCrossPageSpans = false;

  /** 이전 레이아웃에서 foreign overlay가 적용되었는지 — 플래그 OFF 클린업 트리거. */
  private _hadForeignOverlays = false;

  /** 직전 해석에서 스팬/foreign overlay가 바뀌어 DOM 재렌더가 필요한 면 id 집합(§7.1-④-d). */
  private _crossPageDirtyPageIds = new Set<string>();

  /** foreign overlay 토폴로지 캐시 — 쌍 후보는 시그니처 변경 시에만 재열거한다(§11.2). */
  private _foreignTopologyKey = '';
  private _foreignPairs: Array<{
    source: FrameEngine;
    sourcePageNumber: number;
    targetPageNumber: number;
    targetPageIndex: number;
  }> = [];

  /** 면별 foreign overlay 적용 목록 캐시 — 시그니처 동일 시 인스턴스를 재사용한다. */
  private _foreignPageCache = new Map<number, { sig: string; list: FrameEngine[] }>();

  /**
   * 컨트롤러가 직접 등록한 transform 드래그 프레임 id 집합.
   *
   * `draggedFrameIds`(stale 커밋 위치 제외)는 그동안 cross-page transient 오버레이에서만
   * 파생되어, reparent 모드 등 transient가 없는 transform 드래그의 stale 위치가
   * 형제 오버랩에 노출됐다(잔상). 컨트롤러가 "현재 transform으로 이동 중인(커밋
   * 기하가 stale한) 프레임"을 직접 등록해 transient 파생과 합집합한다.
   */
  private _controllerDraggedIds: ReadonlySet<string> = new Set();

  /**
   * 컨트롤러가 transform 드래그 프레임 id 집합을 직접 등록한다.
   *
   * `_buildForeignOverlays`가 transient 파생 id와 합집합해 `draggedFrameIds`로 전파하므로,
   * reparent 모드처럼 transient가 없는 transform 드래그도 stale 커밋 위치가
   * 형제 오버랩 열거에서 제외된다.
   *
   * @param ids - 현재 transform으로 이동 중인(커밋 기하 stale) 프레임 id 집합
   */
  setControllerDraggedIds(ids: ReadonlySet<string>): void {
    if (ids.size === this._controllerDraggedIds.size
      && [...ids].every((id) => this._controllerDraggedIds.has(id))) {
      return;
    }
    this._controllerDraggedIds = ids;
  }

  private constructor(
    data: DocumentData,
    fontLoader: FontLoaderEngine,
    colorRegistry: ColorRegistryEngine,
    ppm?: number,
  ) {
    this._data = normalizeDocumentData(data);
    this._masterVariableContext = data._masterVariableContext;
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
    this._masterVariableContext = d._masterVariableContext;
  }

  /** 마스터 편집 뷰 전용 동적 변수 문맥 오버라이드 설정 */
  set masterVariableContext(ctx: PageVariableContext | undefined) {
    this._masterVariableContext = ctx;
  }

  /** 데이터 병합 활성 레코드 설정 (런타임 전용 — 미리 보기/단일 레코드 채우기). */
  set dataRecordContext(record: DataRecord | undefined) {
    this._dataRecordContext = record;
  }

  /** 북 런타임 컨텍스트 조회 (런타임 전용). */
  get bookContext(): BookDocumentRuntimeContext | undefined {
    return this._bookContext;
  }

  /**
   * 북 런타임 컨텍스트를 주입한다. 값이 변경되면 마스터 변수 문맥과 명명 목록 시드를
   * 즉시 재반영한다. `undefined`면 단일 문서 기본 동작으로 복원한다.
   *
   * @param ctx - 북 문서 런타임 컨텍스트 또는 해제 시 `undefined`
   * @returns 없음
   * @throws 없음
   * @example
   * engine.setBookContext({
   *   documentId: 'doc-2',
   *   formattedPageNumbers: ['4', '5'],
   *   effectivePageNumbers: [4, 5],
   *   pageCountText: '8',
   *   chapterNumberText: '2',
   * });
   */
  setBookContext(ctx: BookDocumentRuntimeContext | undefined): void {
    if (bookContextsEqual(this._bookContext, ctx)) return;
    this._bookContext = ctx;
    if (this._pageEngines.length === 0) return;
    this._resolveMasterPages();
    this.resolveDocumentListCounters();
    this._resolveFootnotes();
  }

  /**
   * 마지막 명명 목록 해석의 최종 카운터 상태 중 `continueAcrossBook === true`인 목록만
   * 깊은 복사해 반환한다.
   *
   * @returns 목록 이름 → 최종 `ListCounterState` 복사본 맵
   * @throws 없음
   * @example
   * const states = engineA.getFinalNamedListStates();
   * engineB.setBookContext({ ...ctx, initialNamedListSeeds: states });
   */
  getFinalNamedListStates(): ReadonlyMap<string, ListCounterState> {
    const out = new Map<string, ListCounterState>();
    for (const [name, state] of this._bookFinalNamedListStates) {
      out.set(name, cloneListCounterState(state));
    }
    return out;
  }

  /**
   * 다음 문서로 이어줄 각주/미주 다음 번호를 반환한다.
   *
   * 각주/미주 번호가 하나도 없으면 주입된 북 시드를 그대로 통과시키고,
   * 없으면 문서 옵션의 시작 번호를 사용한다.
   *
   * @returns `{ footnote, endnote }` 다음 번호 시드
   * @throws 없음
   */
  getFinalNoteSeeds(): { footnote: number; endnote: number } {
    if (this._noteNumbersCache !== null) {
      return { ...this._noteNumbersCache.finalNoteSeeds };
    }
    const incoming = this._bookContext?.initialNoteSeeds;
    return {
      footnote:
        incoming?.footnote ?? Math.max(1, Math.floor(this._data.footnoteOptions?.startAt ?? 1)),
      endnote:
        incoming?.endnote ?? Math.max(1, Math.floor(this._data.endnoteOptions?.startAt ?? 1)),
    };
  }

  get data(): DocumentData {
    return this._data;
  }

  /** 정규화된 페이지 데이터 배열 (단일 소스) */
  get pages(): PageData[] {
    return this._data.pages ?? [];
  }

  /**
   * 정규화된 lockup 레지스트리 (단일 소스: `_data.lockups`).
   *
   * z는 lockup에 저장하지 않는다 — 멤버 전원이 동일 `zIndex`를 보유한다.
   *
   * @returns lockup 배열 (없으면 빈 배열)
   * @throws 없음
   */
  get lockups(): LockupData[] {
    return this._data.lockups ?? [];
  }

  /**
   * lockup 레지스트리를 엔진의 전체 페이지 트리 기준으로 재검증해 설정한다.
   *
   * `LayoutDocumentElement._layoutStructure()`가 DOM 얕은 수집본으로 `data`를
   * 재구성할 때 기존 lockup을 보존하기 위한 경로다. 검증은 페이지 엔진의
   * committed `extractData`(자식 포함)를 기준으로 수행한다.
   *
   * @param lockups - 설정할 lockup 배열
   * @param validate - true면 페이지 엔진 트리와 대조해 무효 엔트리를 prune한다.
   *   `false`는 `_layoutStructure()`처럼 페이지 엔진 편입 전 보존 경로에서만 쓴다.
   * @throws 없음 — 무효 엔트리는 정규화가 drop한다
   */
  setLockups(lockups: LockupData[], validate = true): void {
    const next = { ...this._data };
    if (lockups.length === 0) {
      delete next.lockups;
      this._data = next;
      return;
    }
    if (!validate) {
      next.lockups = lockups;
      this._data = next;
      return;
    }
    let pages: PageData[] = [];
    try {
      this.ensureCommitted();
      pages = this._pageEngines.map(pageEngine => pageEngine.extractData);
    } catch (error) {
      logger.warn('[lockup] engine lockup validation failed', error);
    }
    if (pages.length === 0) {
      next.lockups = lockups;
      this._data = next;
      return;
    }
    const normalized = normalizeDocumentData({ ...this._data, pages, lockups });
    if (normalized.lockups && normalized.lockups.length > 0) next.lockups = normalized.lockups;
    else delete next.lockups;
    this._data = next;
  }

  get ppm(): number { return this._ppm; }
  set ppm(v: number) { this._ppm = v; }

  /** 다중 면 걸침 피처 플래그 (기본 OFF). 다음 `layout()`부터 적용된다. */
  get crossPageSpan(): boolean { return this._crossPageSpan; }
  set crossPageSpan(v: boolean) { this._crossPageSpan = v === true; }

  /** 뷰 거터 활성 여부 (기본 false — 무갭 물리). */
  get viewGutterEnabled(): boolean { return this._viewGutterEnabled; }
  set viewGutterEnabled(v: boolean) {
    if (this._viewGutterEnabled === v) return;
    this._viewGutterEnabled = v === true;
    this._foreignTopologyKey = '';
  }

  get paragraphStyle(): ParagraphStyle | undefined { return this._data.paragraphStyle; }
  get textStyle(): TextStyle | undefined { return this._data.textStyle; }

  /** 직전 레이아웃에서 DOM 텍스트 재렌더가 필요한 면 id 목록(파생, 소비 후에도 유지). */
  get crossPageDirtyPageIds(): ReadonlySet<string> {
    return this._crossPageDirtyPageIds;
  }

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
      ...(this._data.styleName !== undefined && { styleName: this._data.styleName }),
      paragraphStyle: this._data.paragraphStyle,
      textStyle: this._data.textStyle,
      ...(this._data.styles !== undefined && { styles: this._data.styles }),
      ...(this._data.inkManager !== undefined && { inkManager: this._data.inkManager }),
    };
    let anyStylesChanged = false;
    const nextInkKey = getInkManagerKey(docDefaults.inkManager);
    for (const pe of this._pageEngines) {
      const hasPriorDocDefaults =
        Object.prototype.hasOwnProperty.call(pe.docDefaults, "textStyle") ||
        Object.prototype.hasOwnProperty.call(pe.docDefaults, "paragraphStyle");
      const stylesChanged =
        pe.docDefaults.styles !== docDefaults.styles ||
        pe.docDefaults.styleName !== docDefaults.styleName ||
        (hasPriorDocDefaults &&
          (pe.docDefaults.textStyle !== docDefaults.textStyle ||
            pe.docDefaults.paragraphStyle !== docDefaults.paragraphStyle));
      const prevInkKey = this._adoptedInkManagerKeys.get(pe) ?? getInkManagerKey(pe.docDefaults.inkManager);
      const resourcesChanged = prevInkKey !== nextInkKey;
      this._adoptedInkManagerKeys.set(pe, nextInkKey);
      pe.docDefaults = docDefaults;
      // styles는 편집 세션 중 불변(T8)이므로 참조가 바뀐 최초 주입·재주입 시에만
      // 재레이아웃한다 — frameEngine이 이미 구축된 뒤 docDefaults가 주입되는
      // 순서(페이지 layout → adoptPageEngines)를 보정해 named fold가 반영되게 한다.
      if (stylesChanged || resourcesChanged) {
        anyStylesChanged = true;
        pe.relayoutWithLiveChildren();
      }
    }
    if (anyStylesChanged) {
      if (this._data.stories?.length) {
        this.relayoutThreads(undefined, undefined, true);
      }
      if (this._data.tableStories?.length) {
        this._layoutTableStories();
      }
    }
  }

  get resources(): { ppm: number; fontLoader: FontLoaderEngine; colorRegistry: ColorRegistryEngine; inkManager?: import("@/types").InkManagerConfig } {
    return buildEngineResources(this._ppm, this._fontLoader, this._colorRegistry, this._data.inkManager);
  }

  /**
   * 스레드 체인을 배치한다. 페이지 엔진은 DOM 또는 Node 직접 경로에서 이미
   * 구축되어 있다(자체 layout 또는 `adoptPageEngines`). stories가 없으면 no-op.
   */
  layout(): void {
    // 직전 레이아웃의 stale `_footnoteContext`가 1차 스레드 패스에 남아
    // 신규 삽입 각주에서 허위 미해결 경고를 내는 것을 방지한다.
    for (const eng of this._footnoteContextEngines) {
      eng.setFootnoteContext(undefined);
    }
    this._resolveMasterPages();
    this._ensureAutoThreads();
    this._resolveCrossPage();
    this._layoutThreads();
    this._layoutTableStories();
    this.resolveDocumentListCounters();
    this._resolveFootnotes();
  }

  private _resolveFootnotes(): void {
    const previousArmedEngines = this._footnoteContextEngines;
    const armedEngines = new Set<TextFrameEngine>();
    const fragmentCellEngines =
      previousArmedEngines.size > 0 ? this._collectFragmentCellEngines() : new Set<TextFrameEngine>();
    const fns = this._data.footnotes ?? [];
    const ens = this._data.endnotes ?? [];
    const hasFnOpts = this._data.footnoteOptions !== undefined;
    const hasEnOpts = this._data.endnoteOptions !== undefined;
    if ((fns.length === 0 && ens.length === 0 && !hasFnOpts && !hasEnOpts) || this._pageEngines.length === 0) {
      for (const eng of previousArmedEngines) {
        eng.setFootnoteContext(undefined);
        if (fragmentCellEngines.has(eng)) eng.layoutText();
      }
      this._footnoteContextEngines = armedEngines;
      this._noteNumbersCache = null;
      this._footnoteOwners = null;
      this._footnoteById = null;
      this._storyByThreadKey = null;
      this._textFrameEngineById = null;
      return;
    }

    const footnotesById = new Map<string, NoteItemData>();
    for (const fn of fns) footnotesById.set(fn.id, fn);
    const numbers = computeDocumentNoteNumbers(
      this._data,
      this,
      this._bookContext?.initialNoteSeeds,
    );
    this._noteNumbersCache = numbers;
    const options = this._data.footnoteOptions ?? DEFAULT_FOOTNOTE_OPTIONS;
    const endnoteOptions = this._data.endnoteOptions ?? DEFAULT_ENDNOTE_OPTIONS;

    const engineOf = (fid: string | undefined): TextFrameEngine | undefined => {
      if (!fid) return undefined;
      const found = this.findEngineById(fid);
      return found instanceof TextFrameEngine ? found : undefined;
    };
    const makeContext = (carryFrom?: TextFrameEngine): TextFrameFootnoteContext => ({
      footnotesById,
      noteNumbers: numbers.footnotes,
      endnoteNumbers: numbers.endnotes,
      options,
      endnoteOptions,
      bodyRevision: this._footnoteBodyRevision,
      ...(carryFrom !== undefined && { carryFrom }),
    });

    const storyByFrameId = new Map<string, StoryData>();
    const threadKeyByStoryId = new Map<string, string>();
    const affectedThreadKeys = new Set<string>();
    const footnoteOwners = new Map<string, FootnoteOwners>();
    const storyByThreadKey = new Map<string, StoryData>();
    const textFrameEngineById = new Map<string, TextFrameEngine>();
    const ownerOf = (noteId: string): FootnoteOwners => {
      let owners = footnoteOwners.get(noteId);
      if (owners === undefined) {
        owners = { threadKeys: new Set(), frameIds: new Set(), tableStoryKeys: new Set() };
        footnoteOwners.set(noteId, owners);
      }
      return owners;
    };
    for (const s of this._data.stories ?? []) {
      if (s.role === "toc" || s.role === "index" || s.role === "endnote") continue;
      const key = StoryEngine.threadKeyOf(s);
      for (const fid of s.textFrameIds ?? []) storyByFrameId.set(fid, s);
      if (hasNoteTokens(s.content)) {
        affectedThreadKeys.add(key);
        threadKeyByStoryId.set(key, key);
        storyByThreadKey.set(key, s);
        const ids = new Set<string>();
        collectNoteTokenIds(s.content, ids);
        for (const id of ids) ownerOf(id).threadKeys.add(key);
      }
    }

    for (const s of this._data.stories ?? []) {
      if (s.role === "toc" || s.role === "index" || s.role === "endnote") continue;
      if (!affectedThreadKeys.has(StoryEngine.threadKeyOf(s))) continue;
      const engines: TextFrameEngine[] = [];
      for (const fid of s.textFrameIds ?? []) {
        const eng = engineOf(fid);
        if (eng) engines.push(eng);
      }
      if (engines.length === 0) continue;
      for (let i = 0; i < engines.length; i++) {
        const eng = engines[i];
        if (eng === undefined) continue;
        armedEngines.add(eng);
        eng.setFootnoteContext(makeContext(i > 0 ? engines[i - 1] : undefined));
      }
    }

    const standaloneEngineIds: string[] = [];
    const tableCellEngineIds: string[] = [];
    const visitFrameData = (frames: readonly FrameData[], tableStoryMode: boolean): void => {
      for (const fr of frames) {
        const ch = fr.children;
        if (!ch) continue;
        if (Array.isArray(ch)) {
          visitFrameData(ch, tableStoryMode);
          continue;
        }
        if (ch.type === "text-frame") {
          if (ch.id !== undefined && storyByFrameId.has(ch.id)) continue;
          if (hasNoteTokens(ch.content)) {
            (tableStoryMode ? tableCellEngineIds : standaloneEngineIds).push(ch.id ?? "");
            if (ch.id !== undefined && ch.id !== "") {
              const ids = new Set<string>();
              collectNoteTokenIds(ch.content, ids);
              for (const id of ids) ownerOf(id).frameIds.add(ch.id);
            }
          }
          continue;
        }
        if (ch.type === "table") {
          for (const row of ch.children ?? []) {
            for (const cell of row.children ?? []) {
              if (Array.isArray(cell.children)) visitFrameData(cell.children, tableStoryMode);
            }
          }
        }
      }
    };

    for (const page of this._data.pages ?? []) {
      visitFrameData(page.children ?? [], false);
    }
    for (const ts of this._data.tableStories ?? []) {
      const tableStoryKey = ts.id ?? ts.frameIds[0] ?? "";
      for (const fid of ts.frameIds) {
        const found = this.findEngineById(fid);
        const fe = found instanceof FrameEngine ? found : undefined;
        const tableEngine = fe?.childEngines.find((e): e is TableEngine => e instanceof TableEngine);
        if (tableEngine === undefined) continue;
        for (const row of tableEngine.rowEngines) {
          for (const cell of row.cellEngines) {
            const cellFrame = cell.frameEngine;
            if (cellFrame === undefined || cellFrame === null) continue;
            const cellText = cellFrame.contentElement;
            if (cellText instanceof TextFrameEngine && hasNoteTokens(cellText.rawTextContent)) {
              tableCellEngineIds.push(cellText.id ?? "");
              const ids = new Set<string>();
              collectNoteTokenIds(cellText.rawTextContent, ids);
              for (const id of ids) {
                if (tableStoryKey !== "") ownerOf(id).tableStoryKeys.add(tableStoryKey);
              }
            }
          }
        }
      }
    }

    // DOM 병렬 경로 보강: `_layoutStructure`의 문서 스냅샷(`_data.pages`)은 엔진-우선
    // 수집 계약(frame `_rawData()`의 children 배제)상 frame children이 항상 비어 있어
    // 위 `_data` 걷기만으로는 standalone 토큰을 발견하지 못한다. 테이블 셀 경로가 이미
    // 쓰는 엔진 내용 스캔(`hasNoteTokens(rawTextContent)`)을 일반 textFrame으로 확장해
    // page 엔진 트리를 직접 스캔한다. 스토리 소속 프레임은 story 경로가 carryFrom
    // 컨텍스트로 arm하므로 건너뛴다(중복 arm 금지).
    const scanStandaloneEngines = (): void => {
      this._visitTextFrameEngines((eng) => {
        if (eng.id !== undefined && eng.id !== "") textFrameEngineById.set(eng.id, eng);
        if (
          eng.id !== undefined &&
          eng.id !== "" &&
          !storyByFrameId.has(eng.id) &&
          !standaloneEngineIds.includes(eng.id) &&
          !tableCellEngineIds.includes(eng.id) &&
          hasNoteTokens(eng.rawTextContent)
        ) {
          standaloneEngineIds.push(eng.id);
          const ids = new Set<string>();
          collectNoteTokenIds(eng.rawTextContent, ids);
          for (const id of ids) ownerOf(id).frameIds.add(eng.id);
        }
      });
    };
    scanStandaloneEngines();

    const standaloneEngines = standaloneEngineIds.map((fid) => engineOf(fid)).filter(
      (e): e is TextFrameEngine => e !== undefined,
    );
    for (const eng of standaloneEngines) {
      armedEngines.add(eng);
      eng.setFootnoteContext(makeContext());
    }
    const tableCellEngines = [...new Set(tableCellEngineIds)].map((fid) => engineOf(fid)).filter(
      (e): e is TextFrameEngine => e !== undefined,
    );
    for (const eng of tableCellEngines) {
      armedEngines.add(eng);
      eng.setFootnoteContext(makeContext());
    }
    for (const eng of previousArmedEngines) {
      if (!armedEngines.has(eng)) {
        eng.setFootnoteContext(undefined);
        if (fragmentCellEngines.has(eng)) eng.layoutText();
      }
    }
    this._footnoteContextEngines = armedEngines;
    this._footnoteOwners = footnoteOwners;
    this._footnoteById = footnotesById;
    this._storyByThreadKey = storyByThreadKey;
    this._textFrameEngineById = textFrameEngineById;
    const storyEnginesTouched = affectedThreadKeys.size > 0;

    if (storyEnginesTouched) {
      this._layoutThreads({ forceThreadKeys: affectedThreadKeys });
    }
    for (const eng of standaloneEngines) {
      eng.layoutText();
    }
    for (const eng of tableCellEngines) {
      eng.layoutText();
    }
    this._rerunTableStoryFootnotes(footnotesById, numbers, options, endnoteOptions);
  }

  /**
   * 표 스토리 조각 프레임 하단 각주 스트림 드라이버 (플랜 rev2 WU-F2/F3).
   *
   * 조각 간 carry·밴드 소유권이 셀에서 프레임 스트림으로 이동했다 — carry는
   * `TableStoryEngine`의 순차 파이프라인 내부에서 직접 이어지므로 드라이버의
   * 재실행은 **1회**로 단순화되었다. 위 `_resolveFootnotes`의 문맥 주입 + 셀
   * relayout(참조 마커 뷰) 다음에 `TableStoryFootnoteSupport`를 포함해
   * `_layoutTableStories`를 재실행해 스트림이 확정된 조각 배분과 하단 밴드를
   * 설치한다. footnotes가 없거나 표 셀에 토큰·잔존 상태가 전혀 없으면 no-op
   * (무변경 경로 — G4). 잔여 미회수 carry는 `TableFragmentPartition.
   * carryOverUnplaced`로 `tableStoryResults`에 노출되어 프리플라이트가 검출한다.
   */
  private _rerunTableStoryFootnotes(
    footnotesById: ReadonlyMap<string, NoteItemData>,
    numbers: DocumentNoteNumbers,
    options: FootnoteOptions,
    endnoteOptions: EndnoteOptions,
  ): void {
    const tableStories = this._data.tableStories;
    if (!tableStories || tableStories.length === 0) return;
    if (footnotesById.size === 0) return;
    // 각주 인프라만 있고 표 셀에 토큰·잔존 상태가 전혀 없으면 스트림 해석과
    // 수집 모두 변화가 없다 — 변화를 만들 수 없는 문서에 재조판 비용을 만들지
    // 않는다. stale disarm은 `_resolveFootnotes`가 즉시 커밋하므로 이 생략이
    // 미커밋 dirty를 남기지 않는다.
    if (!this._fragmentCellFootnoteWorkExists()) return;
    const support: TableStoryFootnoteSupport = {
      footnotesById,
      noteNumbers: numbers.footnotes,
      endnoteNumbers: numbers.endnotes,
      options,
      endnoteOptions,
    };
    this._layoutTableStories(support);
    // 스트림 모델에서 무장한 조각 셀 엔진을 추적 집합에 편입해 다음 resolve의
    // stale-clear가 각주 삭제 시 컨텍스트를 해제할 수 있게 한다(미추적 시 잔존 누수).
    this._eachFragmentCellTextEngine((_meta, _cellFrameId, eng) => {
      this._footnoteContextEngines.add(eng);
    });
  }

  /**
   * 각주 본문을 엔진 데이터(`_data.footnotes`)에 직접 기록하고 소유 체인만 재배치한다
   * (각주 본문 기록의 유일한 엔진 경로).
   *
   * - **진실의 위치**: `_data.footnotes` 교체는 불변 교체다. `extractData`가 `_data`를
   *   그대로 내보내므로 저장 데이터·undo 스냅샷·pdf-gen 입력이 즉시 같은 값을 본다.
   *   (문서 전체 재주입 `host.data =` 없음 — 일반 텍스트 편집과 같은 비용 구조다.)
   * - **재무장**: 각주 컨텍스트는 `footnotesById` 맵을 공유 참조로 쓰고 등가성 비교는
   *   노트를 객체 참조로 비교한다 — 바뀐 노트만 새 객체로 넣은 **새 맵**을 만들고 소유
   *   체인의 엔진에 `setFootnoteContext(새 컨텍스트)`로 다시 무장한다.
   * - **소유 체인**: 참조 토큰(`footnoteId`)이 속한 스토리의 `textFrameIds` 순서(이월
   *   순서), 표 채널은 해당 표 스토리 경로. 참조가 없는 노트(고아)는 기록만 하고 배치는
   *   생략한다.
   * - **재배치**: 기존 `_layoutThreads({ forceThreadKeys })`·`_rerunTableStoryFootnotes`를
   *   재사용한다. 새 배치 경로를 만들지 않는다. `layoutTableStories`는 조각 맵을 전면
   *   초기화하므로(`fragmentCellMap`/`fragmentFrameMap` clear) 표 채널은 전체 표 스토리
   *   패스로 재실행한다.
   * - **무장 대상 변화 없음**: 노트 추가·삭제·변환·옵션 변경은 `_resolveFootnotes` 경로가
   *   유일 소유자다. 이 API는 무장 집합(`_footnoteContextEngines`)을 바꾸지 않는다.
   * - **번호 재계산 없음**: 본문 변경은 번호를 바꾸지 않는다 — 컨텍스트 구성에
   *   필요한 `noteNumbers`는 `_resolveFootnotes`가 산출한 캐시를 재사용한다.
   *   캐시는 번호를 바꿀 수 있는 경로(노트 추가·삭제·변환)가 거치는 resolve에서
   *   갱신되므로 항상 현재 번호이며, 키 입력에 문서 전체 번호 재산출
   *   (O(문서))이 없다(§9.6 문서 규모 독립성).
   * - **동기 완결**: `setFootnoteContext`는 무장 엔진을 dirty로 세우고, 아래 재배치
   *   경로(`layoutText` 등)가 그 즉시 커밋한다. 이 API가 반환하면 `extractData`·
   *   `printPostData` 읽기 계약(`DirtyPendingError`)이 유효하다.
   * - **DOM-free**: `src/engine/` 전용 — `scripts/verify-engine-node.mjs` 통과 유지.
   *
   * @param footnoteId - 본문을 바꿀 각주 id
   * @param content - 새 본문 (문자열 또는 인라인 run 배열)
   * @param paragraphs - 새 문단 블록 스타일. 전달되고 기존 참조와 같으면 생략
   *   (`updateFootnoteContent`의 omit-when-unchanged 계약과 동일)
   * @returns 기록 성공 여부. 노트가 없으면 false.
   */
  public updateFootnoteBody(
    footnoteId: string,
    content: NoteItemData["content"],
    paragraphs?: ParagraphBlockStyle[],
  ): boolean {
    const fns = this._data.footnotes;
    if (!fns || fns.length === 0) return false;
    const target = this._footnoteById?.get(footnoteId) ?? fns.find((f) => f.id === footnoteId);
    if (!target) return false;
    const paragraphsChanged = paragraphs !== undefined && target.paragraphs !== paragraphs;
    const nextParagraphs = paragraphsChanged
      ? (paragraphs.length > 0 ? paragraphs : undefined)
      : target.paragraphs;
    const nextTarget: NoteItemData = {
      ...target,
      content,
    };
    if (nextParagraphs !== undefined) {
      nextTarget.paragraphs = nextParagraphs;
    } else {
      delete nextTarget.paragraphs;
    }

    // 1. 기록 — 불변 교체 (`extractData`가 `_data`를 그대로 내보내므로 즉시 최신).
    this._data = {
      ...this._data,
      footnotes: fns.map((f) => (f.id === footnoteId ? nextTarget : f)),
    };
    // 문맥이 공유하는 라이브 레지스트리도 같은 값으로 맞춘다 — 무장 엔진이 다음
    // 레이아웃에서 새 본문을 읽는다(새 맵 할당으로 인한 O(노트 수) 복사를 피한다).
    this._footnoteById?.set(footnoteId, nextTarget);

    if (this._pageEngines.length === 0) return true;

    // 2. 소유 채널 산정 — 인덱스가 있으면 소유자만 조회하고, 없으면(첫 resolve 전)
    //    기존 전수 스캔으로 폴백한다.
    const owners = this._footnoteOwners?.get(footnoteId);
    const engineById = this._textFrameEngineById;
    const storyByThreadKey = this._storyByThreadKey;
    let affectedThreadKeys: Set<string>;
    let bodyEngines: TextFrameEngine[];
    let tableChannelNeeded: boolean;
    if (owners !== undefined && engineById !== null && storyByThreadKey !== null) {
      affectedThreadKeys = owners.threadKeys;
      bodyEngines = [...owners.frameIds]
        .map((fid) => engineById.get(fid))
        .filter((e): e is TextFrameEngine => e !== undefined);
      tableChannelNeeded = owners.tableStoryKeys.size > 0;
    } else {
      const hasBodyToken = (contentCandidate: unknown): boolean =>
        Array.isArray(contentCandidate) &&
        contentCandidate.some(
          (item) => typeof item !== "string" && item.footnoteId === footnoteId,
        );
      const storyByFrameId = new Map<string, StoryData>();
      affectedThreadKeys = new Set<string>();
      for (const s of this._data.stories ?? []) {
        if (s.role === "toc" || s.role === "index" || s.role === "endnote") continue;
        for (const fid of s.textFrameIds ?? []) storyByFrameId.set(fid, s);
        if (hasBodyToken(s.content)) affectedThreadKeys.add(StoryEngine.threadKeyOf(s));
      }
      bodyEngines = [];
      this._visitTextFrameEngines((eng) => {
        if (eng.id === undefined || eng.id === "") return;
        if (storyByFrameId.has(eng.id)) return;
        if (hasBodyToken(eng.rawTextContent)) bodyEngines.push(eng);
      });
      tableChannelNeeded = false;
      for (const ts of this._data.tableStories ?? []) {
        if (tableChannelNeeded) break;
        for (const fid of ts.frameIds) {
          const found = this.findEngineById(fid);
          const fe = found instanceof FrameEngine ? found : undefined;
          const tableEngine = fe?.childEngines.find(
            (e): e is TableEngine => e instanceof TableEngine,
          );
          if (tableEngine === undefined) continue;
          for (const row of tableEngine.rowEngines) {
            if (tableChannelNeeded) break;
            for (const cell of row.cellEngines) {
              const cellFrame = cell.frameEngine;
              if (cellFrame === undefined || cellFrame === null) continue;
              const cellText = cellFrame.contentElement;
              if (
                cellText instanceof TextFrameEngine &&
                hasBodyToken(cellText.rawTextContent)
              ) {
                tableChannelNeeded = true;
                break;
              }
            }
          }
        }
      }
    }
    if (
      affectedThreadKeys.size === 0 &&
      bodyEngines.length === 0 &&
      !tableChannelNeeded
    ) {
      // 고아 노트 — 참조 토큰이 없다. 기록만 하고 배치를 생략한다.
      return true;
    }

    // 3. 재무장 — 소유 체인 밴드가 새 본문을 읽도록 엔진 컨텍스트를 교체한다.
    // 번호는 본문 변경이 바꾸지 않으므로(A-1.6 — 번호 재계산 없음) `_resolveFootnotes`
    // 캐시를 재사용한다 — 키 입력당 문서 전체 번호 재산출(O(문서))을 제거한다(§9.6).
    const footnotesById =
      this._footnoteById ?? new Map<string, NoteItemData>(
        (this._data.footnotes ?? []).map((fn) => [fn.id, fn] as const),
      );
    const numbers =
      this._noteNumbersCache ??
      computeDocumentNoteNumbers(this._data, this, this._bookContext?.initialNoteSeeds);
    const options = this._data.footnoteOptions ?? DEFAULT_FOOTNOTE_OPTIONS;
    const endnoteOptions = this._data.endnoteOptions ?? DEFAULT_ENDNOTE_OPTIONS;
    this._footnoteBodyRevision += 1;
    const makeBodyContext = (carryFrom?: TextFrameEngine): TextFrameFootnoteContext => ({
      footnotesById,
      noteNumbers: numbers.footnotes,
      endnoteNumbers: numbers.endnotes,
      options,
      endnoteOptions,
      bodyRevision: this._footnoteBodyRevision,
      ...(carryFrom !== undefined && { carryFrom }),
    });

    const affectedStories: StoryData[] =
      storyByThreadKey !== null
        ? [...affectedThreadKeys]
            .map((key) => storyByThreadKey.get(key))
            .filter((s): s is StoryData => s !== undefined)
        : (this._data.stories ?? []).filter((s) => affectedThreadKeys.has(StoryEngine.threadKeyOf(s)));
    for (const s of affectedStories) {
      const engines: TextFrameEngine[] = [];
      for (const fid of s.textFrameIds ?? []) {
        const found = engineById?.get(fid) ?? this.findEngineById(fid);
        if (found instanceof TextFrameEngine) engines.push(found);
      }
      for (let i = 0; i < engines.length; i++) {
        const eng = engines[i];
        if (eng === undefined) continue;
        eng.setFootnoteContext(
          makeBodyContext(i > 0 ? engines[i - 1] : undefined),
        );
      }
    }
    for (const eng of bodyEngines) eng.setFootnoteContext(makeBodyContext());

    // 4. 재배치 — 소유 체인·밴드 엔진만. 순서는 `_resolveFootnotes`의 재배치 순서를
    //   그대로 따른다(체인 → 밴드 엔진 → 표 스트림).
    if (affectedThreadKeys.size > 0) {
      this._layoutFootnoteThreads(affectedThreadKeys);
    }
    for (const eng of bodyEngines) eng.layoutText();
    if (tableChannelNeeded) {
      this._rerunTableStoryFootnotes(footnotesById, numbers, options, endnoteOptions);
    }
    return true;
  }

  /**
   * 각주 본문 기록 경로의 체인 한정 재배치 — 소유 체인 스레드만 배치한다.
   *
   * `_layoutThreads`는 문서 전체 스레드를 루프하며 무관 스레드에도 스킵 게이트와
   * O(체인) step-1 비교·배치 조회를 지불한다 — 문서 규모에 비례해 키 입력당
   * 비용이 늘어난다(§9.6 문서 규모 독립성). 이 경로는 소유 체인 스레드만 배치
   * 대상으로 한정한다(`onlyThreads`). 각주 본문 기록은 소유 체인 외 스토리의
   * 데이터를 바꾸지 않으므로 그 체인의 배치·참조 신선화가 불필요하다는 사실이
   * 이 한정의 근거다. 소속 확정(claim 판정)은 `StoryEngine.validate`가
   * 전체 stories에서 수행해 first-claim-wins 의미가 보존된다.
   *
   * @param threadKeys - 재배치할 스레드 키(소유 체인) 집합
   * @throws 없음
   */
  private _layoutFootnoteThreads(threadKeys: ReadonlySet<string>): void {
    const stories = this._data.stories;
    if (!stories || stories.length === 0 || this._pageEngines.length === 0) return;
    if (!this._storyEngine) {
      this._storyEngine = StoryEngine.create();
    }
    const engineById = this._textFrameEngineById;
    this._storyEngine.layoutThreads(
      stories,
      (id) => engineById?.get(id) ?? this.findEngineById(id),
      undefined,
      {
        forceThreadKeys: threadKeys,
        onlyThreads: threadKeys,
        skiptextFrameIds: this._collectHiddenTextFrameIds(),
      },
    );
  }

  /**
   * 각주 레지스트리에서 노트 본문을 직독한다 (엔진 `_data` 단일 소스 — 불변 스냅샷,
   * `updateFootnoteBody`가 기록한 값). `extractData`가 `_data`를 그대로 내보내므로
   * 저장 데이터와 동일한 값을 본다. dirty 게이트·페이지 순회가 없다 — 편집 중이어도
   * 항상 유효하다(매니저 `readFootnote`의 엔진 경로).
   */
  public readFootnote(footnoteId: string): NoteItemData | undefined {
    return this._data.footnotes?.find((f) => f.id === footnoteId);
  }

  /** 문서 전체 읽기 순서로 각주 ID 목록을 반환한다. */
  public getFootnoteIdsInReadingOrder(): string[] {
    const numbers =
      this._noteNumbersCache ??
      computeDocumentNoteNumbers(this._data, this, this._bookContext?.initialNoteSeeds);
    return Array.from(numbers.footnotes.keys());
  }

  /**
   * 현재 조각(`fragmentFrameMap`)을 구성하는 조각 표의 모든 셀 텍스트 엔진과
   * 소속 조각 메타를 함께 순회한다. stale 커밋·드라이버 재실행 판정이
   * 같은 순회를 공유한다.
   */
  private _eachFragmentCellTextEngine(
    cb: (meta: TableFragmentFrameMeta, cellFrameId: string | undefined, eng: TextFrameEngine) => void,
  ): void {
    const engine = this._tableStoryEngine;
    if (engine === null) return;
    for (const meta of engine.fragmentFrameMap.values()) {
      const found = this.findEngineById(meta.frameId);
      const fe = found instanceof FrameEngine ? found : undefined;
      const te = fe?.childEngines.find((e): e is TableEngine => e instanceof TableEngine);
      if (!te) continue;
      for (const row of te.rowEngines) {
        for (const cell of row.cellEngines) {
          const cf = cell.frameEngine;
          if (!cf) continue;
          for (const eng of collectCellTextEngines(cf)) cb(meta, cf.data.id, eng);
        }
      }
    }
  }

  /**
   * 현재 조각 셀 텍스트 엔진 집합 — `_resolveFootnotes`의 stale disarm 커밋 대상 판정에 쓴다.
   *
   * 조각 셀은 relayout 이후 엔진 트리에서 소유 상태의 단일 커밋 지점이며,
   * `extractData`/`printPostData`가 커밋 상태를 요구하므로 disarm 대상 조각 셀은
   * resolve 내에서 즉시 plain relayout으로 커밋해야 한다(트리거가 다음 표 스토리
   * 재조판에 달려 있으면 footnote 삭제 직후 dirty 잔존으로 예외가 된다).
   */
  private _collectFragmentCellEngines(): Set<TextFrameEngine> {
    const engines = new Set<TextFrameEngine>();
    this._eachFragmentCellTextEngine((_meta, _cellFrameId, eng) => engines.add(eng));
    return engines;
  }

  /**
   * 드라이버 재실행이 실제 변화를 만들 수 있는지 — 조각 셀에 각주 토큰(참조 마커·
   * 스트림 발생)이나 잔존 각주 상태가 있어야 스트림 해석 재실행이 의미가 있다.
   * 각주 인프라만 있고 표에 각주가 전혀 없는 문서는 전체 표 스토리 재조판 비용을
   * 만들지 않게 한다.
   */
  private _fragmentCellFootnoteWorkExists(): boolean {
    let work = false;
    this._eachFragmentCellTextEngine((_meta, _cellFrameId, eng) => {
      if (!work && (hasNoteTokens(eng.rawTextContent) || eng.footnoteAreaResults.length > 0)) {
        work = true;
      }
    });
    return work;
  }

  /**
   * page 엔진 트리를 DFS로 순회해 모든 텍스트프레임 엔진에 콜백을 수행한다.
   *
   * `readingKey`는 `collectTextFramesInReadingOrder`의 데이터 걷기 정렬 키 경로를
   * 그대로 재현한다 — 프레임 배열 레벨마다 `[top, left, 원본 children 인덱스]`를,
   * 표 레벨은 구조 순서인 `[rowIdx, cellIdx]`를 경로 순서로 이어붙인다. 따라서
   * `readingKey` 사전식 비교 == 데이터 걷기의 DFS 방문 순서다(동일 좌표 타이를
   * 원본 인덱스로 끊는 안정 정렬 규약 포함). 노트 번호 매김의 엔진 보강 스캔
   * (`collectNoteScanSupplement`)과 `scanStandaloneEngines`의 arm 스캔이 이 단일
   * 순회를 공유한다.
   */
  private _visitTextFrameEngines(
    cb: (tf: TextFrameEngine, pageIdx: number, readingKey: readonly number[]) => void,
  ): void {
    for (let pIdx = 0; pIdx < this._pageEngines.length; pIdx++) {
      const pe = this._pageEngines[pIdx];
      if (pe === undefined) continue;
      const rootFrames = pe.childFrameEngines;
      for (let feIdx = 0; feIdx < rootFrames.length; feIdx++) {
        const fe = rootFrames[feIdx];
        if (fe === undefined) continue;
        this._visitTextFrameEnginesWithin(fe, pIdx, [fe.top, fe.left, feIdx], cb);
      }
    }
  }

  private _visitTextFrameEnginesWithin(
    fe: FrameEngine,
    pageIdx: number,
    readingKey: readonly number[],
    cb: (tf: TextFrameEngine, pageIdx: number, readingKey: readonly number[]) => void,
  ): void {
    const children = fe.childEngines;
    for (let idx = 0; idx < children.length; idx++) {
      const eng = children[idx];
      if (eng === undefined) continue;
      if (eng instanceof TextFrameEngine) {
        cb(eng, pageIdx, [...readingKey, idx]);
      } else if (eng instanceof FrameEngine) {
        this._visitTextFrameEnginesWithin(eng, pageIdx, [...readingKey, eng.top, eng.left, idx], cb);
      } else if (eng instanceof TableEngine) {
        for (let rowIdx = 0; rowIdx < eng.rowEngines.length; rowIdx++) {
          const row = eng.rowEngines[rowIdx];
          if (row === undefined) continue;
          for (let cellIdx = 0; cellIdx < row.cellEngines.length; cellIdx++) {
            const cell = row.cellEngines[cellIdx];
            if (cell === undefined) continue;
            const cellFrame = cell.frameEngine;
            if (cellFrame === undefined || cellFrame === null) continue;
            this._visitTextFrameEnginesWithin(
              cellFrame,
              pageIdx,
              [...readingKey, rowIdx, cellIdx, cellFrame.top, cellFrame.left, 0],
              cb,
            );
          }
        }
      }
    }
  }

  /**
   * 노트 번호 매김의 동일 페이지 내 읽기 순서 정렬용 프레임 `readingKey` 맵을 반환한다.
   */
  public collectFrameReadingKeyMap(): Map<string, readonly number[]> {
    const map = new Map<string, readonly number[]>();
    this._visitTextFrameEngines((tf, _pageIdx, readingKey) => {
      if (tf.id === undefined || tf.id === "") return;
      map.set(tf.id, readingKey);
    });
    return map;
  }

  /**
   * 노트 번호 매김의 엔진 보강 스캔 — 데이터 걷기(`computeDocumentNoteNumbers`
   * pass-1)가 발견하지 못한 프레임을 엔진 트리에서 공급한다. `storyFrameIds`는
   * 미방문 토큰 보유 스토리의 프레임 랭크 해석용 요청 집합, `visitedFrameIds`는
   * pass-1이 이미 방문한 텍스트프레임 id다. standalone 토큰 보유 프레임은
   * `rawTextContent`와 함께 공급되고, 스토리 소속 프레임은 랭크 산출용으로만
   * 공급된다(내용은 `doc.stories`가 단일 소스다).
   */
  public collectNoteScanSupplement(
    storyFrameIds: ReadonlySet<string>,
    visitedFrameIds: ReadonlySet<string>,
  ): NoteScanFrameEntry[] {
    const out: NoteScanFrameEntry[] = [];
    this._visitTextFrameEngines((tf, pageIdx, readingKey) => {
      if (tf.id === undefined || tf.id === "") return;
      if (visitedFrameIds.has(tf.id)) return;
      const isStoryFrame = storyFrameIds.has(tf.id);
      if (!isStoryFrame && !hasNoteTokens(tf.rawTextContent)) return;
      out.push({ frameId: tf.id, pageIdx, readingKey, content: tf.rawTextContent });
    });
    return out;
  }

  /**
   * 커밋 직전 문서(`next`)의 최신 각주/미주 번호로 무장된 참조 뷰를 재무장한다.
   *
   * 무장된 뷰는 이전 resolve의 번호 맵을 소유한다 — 커밋(재번호 포함) 직후
   * 요소 리콘사일이 커밋 컨텐츠를 모델에 주입할 때 낡은 맵 뷰가 다시 적용되면
   * 방금 커밋한 번호가 낡은 호수로 되돌려진다. 이 메서드가 커밋 시점에 맵을
   * 커밋 문서 기준으로 교체해 그 되돌림을 원천 차단한다. 각주/미주 인프라가
   * 없는 문서는 no-op이고, 맵 값이 동일하면 `setFootnoteContext`의 동등성
   * 게이트가 재무장을 생략한다(무변경 커밋 비용 없음).
   */
  public syncNoteReferenceViews(next: DocumentData): void {
    if (this._footnoteContextEngines.size === 0) return;
    const fns = next.footnotes ?? [];
    const ens = next.endnotes ?? [];
    if (fns.length === 0 && ens.length === 0 && next.footnoteOptions === undefined && next.endnoteOptions === undefined) return;
    const footnotesById = new Map<string, NoteItemData>();
    for (const fn of fns) footnotesById.set(fn.id, fn);
    const numbers = computeDocumentNoteNumbers(next, this, this._bookContext?.initialNoteSeeds);
    const options = next.footnoteOptions ?? DEFAULT_FOOTNOTE_OPTIONS;
    const endnoteOptions = next.endnoteOptions ?? DEFAULT_ENDNOTE_OPTIONS;
    const makeContext = (): TextFrameFootnoteContext => ({
      footnotesById,
      noteNumbers: numbers.footnotes,
      endnoteNumbers: numbers.endnotes,
      options,
      endnoteOptions,
    });
    for (const eng of this._footnoteContextEngines) eng.setFootnoteContext(makeContext());
  }


  /** 다중 페이지 표 스레딩 배치 결과 (가장 최근 layout() 기준). */
  get tableStoryResults(): readonly TableStoryLayoutResult[] {
    return this._tableStoryResults;
  }

  /**
   * 각 일반 페이지에 적용된 마스터 프레임들을 투영하고, 동적 텍스트 변수 문맥
   * (`pageNumber`, `pageCount`, `sectionName`)을 갱신한다.
   */
  private _resolveMasterPages(): void {
    const pages = this._pageEngines.map((pe) => pe.data);
    if (pages.length === 0) return;

    const effectiveNumbers = resolvePageEffectiveNumbers(
      pages.map((p, i) => ({ id: p.id ?? String(i), pageNumber: p.pageNumber })),
    );
    const effectiveSections = resolvePageEffectiveSections(
      pages.map((p, i) => ({ id: p.id ?? String(i), sectionName: p.sectionName })),
    );
    const docMeta: RowTableDocMeta = {
      width: this._data.width,
      height: this._data.height,
      ...(this._data.slotMode !== undefined && { slotMode: this._data.slotMode }),
      spread: this._data.spreadPages ?? 1,
    };
    const table = buildRowTable(docMeta, pages);
    const masters = this._data.masters ?? [];
    const overrideCtx = this._masterVariableContext;

    for (let i = 0; i < this._pageEngines.length; i++) {
      const pe = this._pageEngines[i];
      const page = pages[i];
      const effNum = effectiveNumbers[i] ?? i + 1;
      const pos = table.get(effNum)?.pos ?? 0;
      const projected = projectMasterFramesForPage({
        pageId: page.id ?? String(i),
        masterId: page.masterId,
        overriddenMasterFrameIds: page.overriddenMasterFrameIds,
        detachedMasterFrameIds: page.detachedMasterFrameIds,
        slotPos: pos,
        masters,
      });
      const bookContext = this._bookContext;
      const varCtx: PageVariableContext = overrideCtx ?? {
        pageNumber: bookContext?.formattedPageNumbers[i] ?? String(effNum),
        pageCount: bookContext?.pageCountText ?? String(this._pageEngines.length),
        sectionName: effectiveSections[i] ?? '',
        chapterNumber: bookContext?.chapterNumberText ?? '1',
      };
      if (overrideCtx === undefined && this._dataRecordContext !== undefined) {
        varCtx.dataRecord = this._dataRecordContext;
      }
      if (pe.setMasterContext(projected, varCtx)) {
        pe.relayoutWithLiveChildren();
      }
    }
  }

  /**
   * 다중 면 걸침 해석·레지스트리·foreign overlay 주입 (ENGINE.md § 14.5-②).
   *
   * 삽입 지점은 `_layoutThreads()` 직전이다 — 진입 시점에 각 페이지의
   * `page.layout()`은 이미 완료되어 있다(DOM: `document.element.ts`,
   * Node/pdf-gen: 페이지별 `engine.layout()` → `adoptPageEngines`).
   * `_layoutThreads()`는 stories만 처리하므로, 스팬 자식 엔진 동기화와
   * 비-스레드 텍스트 재레이아웃도 이 지점의 책임이다(§7.1-②-e).
   */
  /**
   * 행 테이블을 행 index별 `pos` 오름차순 배열로 그룹핑한다 (`_buildViewGutterMaps`·`_buildForeignOverlays` 공용).
   */
  private _groupRowsByPos(table: Map<number, RowPageEntry>): Map<number, RowPageEntry[]> {
    const rows = new Map<number, RowPageEntry[]>();
    for (const entry of table.values()) {
      const list = rows.get(entry.row) ?? [];
      list.push(entry);
      rows.set(entry.row, list);
    }
    for (const list of rows.values()) list.sort((a, b) => a.pos - b.pos);
    return rows;
  }

  /**
   * 뷰 거터 맵을 구축한다 (`viewGutterEnabled`가 false면 null).
   *
   * - `guttersByRow` — 행 index → `RowGutters` (`_resolveOneFrame`이 `resolveCrossPage`에 전달).
   * - `cumByPageNumber` — 페이지 번호 → 누적 거터 (`_enumerateForeignPairs`·`_buildForeignOverlays`가 소비).
   */
  private _buildViewGutterMaps(table: Map<number, RowPageEntry>): { guttersByRow: Map<number, RowGutters>; cumByPageNumber: Map<number, number> } | null {
    if (!this._viewGutterEnabled) return null;
    const rows = this._groupRowsByPos(table);
    const guttersByRow = new Map<number, RowGutters>();
    const cumByPageNumber = new Map<number, number>();
    for (const [row, list] of rows) {
      const gutters = buildRowGutters(list, this._data.outputMode);
      guttersByRow.set(row, gutters);
      for (let i = 0; i < list.length; i++) {
        cumByPageNumber.set(list[i].pageNumber, gutters.cum[i] ?? 0);
      }
    }
    return { guttersByRow, cumByPageNumber };
  }

  private _resolveCrossPage(): void {
    if (!this._crossPageSpan) {
      if (this._hadCrossPageSpans || this._hadForeignOverlays) this._clearCrossPageState();
      return;
    }
    if (this._pageEngines.length === 0) return;

    const pages = this._pageEngines.map(pe => pe.data);
    const docMeta: RowTableDocMeta = {
      width: this._data.width,
      height: this._data.height,
      ...(this._data.slotMode !== undefined && { slotMode: this._data.slotMode }),
      spread: this._data.spreadPages,
      paragraphStyle: this._data.paragraphStyle ?? {},
      textStyle: this._data.textStyle ?? {},
    };
    const table = buildRowTable(docMeta, pages);
    const viewMaps = this._buildViewGutterMaps(table);
    const entryByPageIndex = new Map<number, RowPageEntry>();
    for (const entry of table.values()) entryByPageIndex.set(entry.pageIndex, entry);

    // 선언 데이터 보충: clean 페이지는 `page.layout()`이 스킵되어 엔진 트리가
    // descriptor 주입 이전 상태로 남을 수 있다(F-7 계열). 문서 소유 데이터가
    // 선언의 최신 소스이므로 프레임 id로 보충한다 — 증분 편집(insert/속성 UI)은
    // 엔진이 이미 descriptor를 보유하므로 primary 경로가 그대로 동작한다.
    const declaredById = new Map<string, FrameData>();
    for (const pageData of this._data.pages ?? []) {
      for (const child of pageData.children ?? []) {
        if (child.id) declaredById.set(child.id, child);
      }
    }

    const inbound = new Map<number, CrossPageInboundEntry[]>();
    const touchedPages = new Set<PageEngine>();

    for (let pageIndex = 0; pageIndex < this._pageEngines.length; pageIndex++) {
      const pageEngine = this._pageEngines[pageIndex];
      for (const frame of pageEngine.childFrameEngines) {
        this._eraseNestedCrossPageDescriptors(frame);
        let data = frame.data;
        let override: CrossPageSpanOverride | null = null;
        if (!data.crossPage && data.id) {
          const declared = declaredById.get(data.id);
          if (declared?.crossPage) {
            data = { ...data, crossPage: declared.crossPage };
            frame.data = data;
          }
        }
        if (data.crossPage) {
          const rowEntry = entryByPageIndex.get(pageIndex);
          const gutters = rowEntry && viewMaps ? viewMaps.guttersByRow.get(rowEntry.row) : undefined;
          const resolution = this._resolveOneFrame(docMeta, pages, pageIndex, frame, gutters);
          if (resolution) {
            override = {
              renderRect: resolution.renderRect,
              spanWidthMm: resolution.spanWidthMm,
              spanHeightMm: resolution.renderRect.height,
              totalColumns: resolution.totalColumns,
              ownerPageIndex: resolution.ownerPageIndex,
            };
            this._registerInbound(inbound, resolution, frame);
            for (const index of resolution.pageIndices) {
              const involved = this._pageEngines[index];
              if (involved) touchedPages.add(involved);
            }
          }
        }
        frame.applyCrossPageSpan(override);
      }
    }

    let hadSpans = false;
    for (let pageIndex = 0; pageIndex < this._pageEngines.length; pageIndex++) {
      const pageEngine = this._pageEngines[pageIndex];
      const number = entryByPageIndex.get(pageIndex)?.pageNumber;
      if (number === undefined) continue;
      const list = inbound.get(number) ?? [];
      if (list.length > 0) hadSpans = true;
      pageEngine.setCrossPageInbound(list);
      if (touchedPages.has(pageEngine)) pageEngine.refreshOverlaysAfterCrossPage();
    }
    const overlayChanged = this._buildForeignOverlays(table, viewMaps?.cumByPageNumber);
    this._hadForeignOverlays = this._foreignPageCache.size > 0;
    for (const pageEngine of overlayChanged) pageEngine.refreshOverlaysAfterCrossPage();
    // 커밋 레이아웃에서도 걸침 프레임의 `_spanForeignOverlays`를 재동기화한다 —
    // 드래그 경로(refreshForeignOverlayPreview)와 동일 규칙으로, 소유 면 전환/
    // reverse→forward 전환 후 stale reverse 좌표가 형제 오버랩에 누수되어
    // 텍스트가 한 면 폭만큼 밀리는(오버랩 위치 어긋남) 것을 방지한다.
    this._syncSpanForeignOverlays();

    this._hadCrossPageSpans = hadSpans;

    // DOM 재렌더 대상 면 — 스팬 관여 면(소유/걸친) + foreign overlay 변경 면.
    const dirtyIds = new Set<string>();
    for (const pageEngine of touchedPages) {
      if (pageEngine.data.id) dirtyIds.add(pageEngine.data.id);
    }
    for (const pageEngine of overlayChanged) {
      if (pageEngine.data.id) dirtyIds.add(pageEngine.data.id);
    }
    this._crossPageDirtyPageIds = dirtyIds;
  }

  /**
   * 제스처(리사이즈·드래그) 중 foreign overlay 프리뷰 재계산 (§10.3 보완).
   *
   * 제스처 중에는 `DocumentEngine.layout()`이 0회여야 하므로(C-3, G-6),
   * `FrameEngine.applyCrossPageSpan`이 프리뷰 기하(해석 오버라이드)를 걸어둔
   * 상태에서 foreign overlay 쌍만 재열거·주입하고 영향 면의 텍스트 오버레이를
   * 재동기화한다. 프리뷰 스팬 AABB는 `applyCrossPageSpan`이 `_crossPageSpan`을
   * 갱신했으므로 `_buildForeignOverlays`가 `rotatedAabbOf()`로 자동 소비한다.
   *
   * 커밋은 `layout()`(→`_resolveCrossPage`)이 동일 기하(프리뷰 ≡ 커밋, C-5)로
   * 재계산하므로 이 프리뷰 주입이 잔존해도 정합하다. 복원(비걸침 수렴/취소)도
   * 같은 경로를 거쳐 비걸침 AABB로 재열거되어 목록이 비워진다(sticky 클린업).
   *
   * @returns foreign overlay가 실제로 바뀐 면 엔진 집합 (호출자 재렌더 판정용)
   */
  refreshForeignOverlayPreview(): Set<PageEngine> {
    if (!this._crossPageSpan || this._pageEngines.length === 0) return new Set();
    const pages = this._pageEngines.map(pe => pe.data);
    const docMeta: RowTableDocMeta = {
      width: this._data.width,
      height: this._data.height,
      ...(this._data.slotMode !== undefined && { slotMode: this._data.slotMode }),
      spread: this._data.spreadPages,
      paragraphStyle: this._data.paragraphStyle ?? {},
      textStyle: this._data.textStyle ?? {},
    };
    const table = buildRowTable(docMeta, pages);
    const viewMaps = this._buildViewGutterMaps(table);
    const overlayChanged = this._buildForeignOverlays(table, viewMaps?.cumByPageNumber);
    this._hadForeignOverlays = this._foreignPageCache.size > 0;
    for (const pageEngine of overlayChanged) pageEngine.refreshOverlaysAfterCrossPage();
    this._syncSpanForeignOverlays();
    return overlayChanged;
  }

   /**
   * 소유 면이 바뀐 스팬 프레임의 텍스트를 논리 소유 면 오버레이로 재동기화한다
   * (B-43 문제 B — 제스처 중 소유 면 전환).
   *
   * `_buildForeignOverlays`는 foreign overlay를 논리 소유 면에 주입하지만, 스팬
   * 프레임은 물리 부모(원래 면)의 `overlayElements`를 읽으므로 그 주입을 보지 못한다.
   * `refreshCrossPageLayout`의 `_layoutStructure`가 매 rAF마다 물리 부모 기준으로
   * overlayEngines를 재파생해 덮어쓰므로, foreign 주입이 이미 이뤄진(overlayChanged
   * 빈 Set) 상태에서도 재주입해야 한다. 따라서 changedPages에 의존하지 않고,
   * **소유 면 ≠ 물리 부모**인 스팬 프레임을 항상 찾아, 논리 소유 면의 foreign
   * overlay + 논리 소유 면의 교차 sibling(높은 z)을 합친 전체 오버레이 집합을
   * 재주입한다. 정방향(소유 면 == 물리 부모)은 DOM 파생이 이미 정합하므로 제외해
   * sibling 오버랩이 foreign로 대체되는 회귀를 막는다.
   *
   */
  private _syncSpanForeignOverlays(): void {
    for (let peIndex = 0; peIndex < this._pageEngines.length; peIndex++) {
      const pe = this._pageEngines[peIndex];
      for (const frame of pe.childFrameEngines) {
        const ownerIndex = frame.crossPageSpan?.ownerPageIndex;
        if (ownerIndex === undefined) continue;
        if (ownerIndex === peIndex) {
          // reverse→forward(소유 면 복귀) 전환 시 이전 reverse 단계에서 채워진
          // `_spanForeignOverlays`가 잔류하면 `isSpanReverse`가 거짓 참이 되어
          // 부모 foreignOverlays(정방향) 대신 stale 좌표를 소비한다. 소거 후
          // 정방향으로 재동기화한다.
          frame.clearSpanForeignOverlays();
          continue;
        }
        const ownerPage = this._pageEngines[ownerIndex];
        if (!ownerPage) continue;
        frame.applySpanForeignOverlays(this._spanOverlaySet(frame, ownerPage));
      }
    }
  }

  /**
   * 소유 면 전환 스팬 프레임의 논리 소유 면 오버레이 집합을 조립한다(B-43 보조).
   *
   * foreign overlay(타 면에서 넘어온 높은 z)와, 논리 소유 면의 직속 sibling 중
   * 이 스팬 프레임과 교차하고 더 높은 z인 프레임을 합친다. 스팬 프레임은 소유 면
   * 전환 후 논리 소유 면의 형제 프레임도 피해야 하므로, foreign만 주입하면 그
   * sibling 오버랩이 누락된다.
   *
   * @param frame - 소유 면 전환된 스팬 프레임
   * @param ownerPage - 논리 소유 면 엔진
   * @returns foreign + 교차 sibling 합집합 (중복 없음)
   */
  private _spanOverlaySet(frame: FrameEngine, ownerPage: PageEngine): FrameEngine[] {
    const dragged = ownerPage.draggedFrameIds;
    const candidates = [...ownerPage.foreignOverlays];
    for (const s of ownerPage.childFrameEngines) {
      if (s === frame) continue;
      if (s.data.id && dragged.has(s.data.id)) continue;
      candidates.push(s);
    }
    // 커밋/배치 경로와 동일 규칙(visible·lockup tie-break·textWrapMode·기하)으로
    // 필터링한다 — 수동 판정은 숨김 프레임을 회피 대상으로 주입했다 (ENGINE.md §16 V-4).
    return filterOverlayCandidates(frame, candidates);
  }

  /**
   * 양방향 대칭 쌍을 열거한다(§11.1).
   *
   * 같은 행의 서로 다른 두 면 (Pa, Pb)에서, Pb 소속 프레임 U의 행-로컬 수평
   * 구간이 Pa 소속 프레임 T의 구간과 교차하고 `U.renderZIndex > T.renderZIndex`
   * 이면 U를 Pa의 foreign overlay로 등록한다. 이 단일 공식이 정방향(스팬→걸친 면),
   * 역방향(고-z 광고/이미지→스팬 텍스트), 스팬×스팬을 모두 커버한다.
   *
   * B-43(문제 B): 소속 판정을 **물리 멤버십**(`childFrameEngines`)이 아니라
   * **논리 소유 면**(`crossPageSpan.ownerPageIndex`, 없으면 물리 멤버십)으로
   * 수행한다. 걸침 전환 제스처 중 프레임은 물리적으로 원래 면에 남지만 논리
   * 소유 면이 바뀌므로, 멤버십만 보면 역방향(소유 면 전환) 쌍을 놓친다.
   */
  private _enumerateForeignPairs(
    rows: Map<number, RowPageEntry[]>,
    pageEngines: PageEngine[],
    draggedIds: ReadonlySet<string>,
    cumByPage?: Map<number, number>,
  ): Array<{ source: FrameEngine; sourcePageNumber: number; targetPageNumber: number; targetPageIndex: number }> {
    const EPS = 1e-6;
    const pairs: Array<{ source: FrameEngine; sourcePageNumber: number; targetPageNumber: number; targetPageIndex: number }> = [];

    // 크로스페이지 드래그 중인 프레임(TransientOverlay)은 엔진 위치가 transform으로만
    // 이동해 커밋 기하(childFrameEngines)가 stale하다. 드래그 프레임의 실시간 rect를
    // foreign 쌍의 **source**(위에 얹는 쪽)로만 합류시켜, 스팬 소유 면 문단이 드래그
    // 중에도 회피/해제하도록 한다. target(아래 깔리는 쪽)으로는 합류하지 않는다 —
    // 드래그 프레임 자신의 텍스트 회피는 소속 페이지 `setTransientOverlays`가 담당한다.
    const transientByIndex = new Map<number, FrameEngine[]>();
    for (let i = 0; i < pageEngines.length; i++) {
      const transients = pageEngines[i].transientOverlays as unknown as FrameEngine[];
      if (transients.length > 0) transientByIndex.set(i, [...transients]);
    }

    // 논리 소유 면별 프레임 그룹(1회 구축) — 스팬 프레임은 ownerPageIndex로 재배정,
    // 비스팬 프레임은 물리 부모 index. 행-로컬 수평 좌표는 프레임 AABB(absLeft가
    // 스팬이면 소유 면 로컬)와 논리 소유 면 leftMm을 합산해 올바르게 산출된다.
    // 드래그 중인 프레임은 커밋 위치가 stale하므로 제외하고, 위 transient로만 참여한다.
    // 단 스팬 프레임은 `applyCrossPageSpan` override로 기하가 라이브(crossPageSpan 비어
    // 있지 않음)이므로 제외하지 않는다 — target으로 남아 타 면 foreign overlay를 받아야 한다.
    const ownedByIndex = new Map<number, FrameEngine[]>();
    const physicalPageOf = new Map<FrameEngine, number>();
    for (let i = 0; i < pageEngines.length; i++) {
      for (const frame of pageEngines[i].childFrameEngines) {
        if (frame.data.id && draggedIds.has(frame.data.id) && !frame.crossPageSpan) continue;
        physicalPageOf.set(frame, i);
        const owner = frame.crossPageSpan?.ownerPageIndex ?? i;
        let list = ownedByIndex.get(owner);
        if (!list) { list = []; ownedByIndex.set(owner, list); }
        list.push(frame);
      }
    }

    for (const row of rows.values()) {
      for (const targetEntry of row) {
        if (!pageEngines[targetEntry.pageIndex]) continue;
        for (const sourceEntry of row) {
          if (!pageEngines[sourceEntry.pageIndex]) continue;
          let sources: FrameEngine[];
          if (sourceEntry.pageIndex === targetEntry.pageIndex) {
            // 같은 논리 소유 면 내 쌍은 물리 멤버십이 이미 해당 면(childFrameEngines)인
            // 프레임끼리는 형제 경로가 처리하므로 제외하되, 제스처 중 소유 면 전환으로
            // 물리 부모 !== 논리 소유 면인 프레임은 아직 target 면 childFrameEngines에
            // 없으므로 foreignOverlays(dx=0)로 주입해야 타깃 면 텍스트가 회피한다.
            sources = (ownedByIndex.get(sourceEntry.pageIndex) ?? []).filter(
              f => physicalPageOf.get(f) !== targetEntry.pageIndex,
            );
            if (sources.length === 0) continue;
          } else {
            sources = [
              ...(ownedByIndex.get(sourceEntry.pageIndex) ?? []),
              ...(transientByIndex.get(sourceEntry.pageIndex) ?? []),
            ];
          }
          for (const source of sources) {
            if (getOverlayWrapMode(source) === 'none') continue;
            // 숨김 프레임은 인쇄·회피 미참여 (ENGINE.md §16 V-4) — 타 면 오버레이도 동일.
            if (source.visible === false) continue;
            const sa = source.rotatedAabbOf();
            const sourceCum = cumByPage?.get(sourceEntry.pageNumber) ?? 0;
            const sx1 = sourceEntry.leftMm + sourceCum + sa.absLeft;
            const sx2 = sx1 + sa.absWidth;
            let inject = false;
            for (const target of ownedByIndex.get(targetEntry.pageIndex) ?? []) {
              if (target === source) continue;
              const ta = target.rotatedAabbOf();
              const targetCum = cumByPage?.get(targetEntry.pageNumber) ?? 0;
              const tx1 = targetEntry.leftMm + targetCum + ta.absLeft;
              const tx2 = tx1 + ta.absWidth;
              if (!(sx1 < tx2 - EPS && tx1 < sx2 - EPS)) continue;
              if (!(sa.absTop < ta.absTop + ta.absHeight - EPS && ta.absTop < sa.absTop + sa.absHeight - EPS)) continue;
              if (source.renderZIndex > target.renderZIndex) {
                inject = true;
                break;
              }
            }
            if (inject) {
              pairs.push({
                source,
                sourcePageNumber: sourceEntry.pageNumber,
                targetPageNumber: targetEntry.pageNumber,
                targetPageIndex: targetEntry.pageIndex,
              });
            }
          }
        }
      }
    }
    return pairs;
  }

  /**
   * 면별 foreign overlay 목록을 재구성·diff 적용한다(§11.2).
   *
   * 토폴로지(프레임 id/z/textWrapMode 구성)가 불변이면 쌍 재열거를 생략하고,
   * rect만 갱신한다. 시그니처가 같은 면은 이전 래퍼 인스턴스를 재사용해
   * `_generation` bump(문단 재래핑)을 막는다. 목록이 빈 면은 명시적 `[]`로
   * 클린업한다(sticky).
   *
   * @returns foreign overlay가 실제로 바뀐 면 엔진 집합
   */
  private _buildForeignOverlays(table: Map<number, RowPageEntry>, cumByPage?: Map<number, number>): Set<PageEngine> {
    const pageEngines = this._pageEngines;
    const rows = this._groupRowsByPos(table);

    // 전역 드래그 프레임 id 집합 산출 후 각 면에 전파한다 — `overlayElements`가
    // 소스 면의 stale 커밋 형제를 제외하도록(드래그 중 잔상 방지). 집합이 바뀐 면은
    // 형제 오버랩 문맥이 달라지므로 재래핑 대상으로 합류시킨다.
    const globalDraggedIds = new Set<string>();
    // 컨트롤러 등록분(transform 드래그 — reparent 등 transient 미포함 경로) 우선 합집합.
    for (const id of this._controllerDraggedIds) globalDraggedIds.add(id);
    for (let peIndex = 0; peIndex < pageEngines.length; peIndex++) {
      const pe = pageEngines[peIndex];
      // 제스처 중 소유 면 전환된 스팬 프레임(ownerPageIndex !== 물리 부모 peIndex)은
      // absRect가 새 논리 소유 면 좌표계이므로 물리 부모 면의 형제 오버랩에서 제외한다
      // (물리 부모 면에는 아래 foreignPairs가 물리 부모 좌표계로 병진한 TransientOverlay를 주입).
      for (const f of pe.childFrameEngines) {
        const ownerIdx = f.crossPageSpan?.ownerPageIndex;
        if (ownerIdx !== undefined && ownerIdx !== peIndex && f.data?.id) {
          globalDraggedIds.add(f.data.id);
        }
      }
      for (const t of pe.transientOverlays as unknown as FrameEngine[]) {
        const id = t.data?.id;
        if (id) globalDraggedIds.add(id);
      }
    }
    const draggedChanged = new Set<PageEngine>();
    for (const pe of pageEngines) {
      if (pe.setDraggedFrameIds(globalDraggedIds)) draggedChanged.add(pe);
    }

    const sigParts: string[] = [];
    for (const entry of table.values()) {
      const pe = pageEngines[entry.pageIndex];
      if (!pe) continue;
      for (const frame of pe.childFrameEngines) {
        // 페어 열거는 기하 교차로 (source, target) 쌍을 고르므로 캐시 키에
        // 프레임 AABB도 담는다(B-27) — id/z/wrapMode만으로 키를 걸면 스팬이
        // 드래그로 겹치는 위치로 이동해도 빈 쌍 목록이 재사용돼 정지 상태
        // 회피가 사라진다(드래그 중 임시 오버레이는 무캐시라 회피가 되는
        // 것과 불일치). 타이핑 등 기하 불변 경로는 여전히 캐시 히트다.
        // B-43: 논리 소유 면도 키에 담아 소유 면 전환(걸침 전환)이 쌍 재열거를
        // 트리거한다(멤버십 pageIndex만 담으면 소유 면이 바뀌어도 정지).
        const a = frame.rotatedAabbOf();
        const ownerIdx = frame.crossPageSpan?.ownerPageIndex ?? entry.pageIndex;
        sigParts.push(
          `${ownerIdx}:${frame.data.id ?? ''}:${frame.zIndex}:${getOverlayWrapMode(frame)}`
          + `:${a.absLeft.toFixed(3)}:${a.absTop.toFixed(3)}:${a.absWidth.toFixed(3)}:${a.absHeight.toFixed(3)}`,
        );
      }
      // 드래그 중 transient overlay(실시간 위치)도 키에 합류시켜 이동 시 재열거한다.
      for (const frame of pe.transientOverlays as unknown as FrameEngine[]) {
        const a = frame.rotatedAabbOf();
        sigParts.push(
          `tr:${frame.data.id ?? ''}:${frame.zIndex}:${getOverlayWrapMode(frame)}`
          + `:${a.absLeft.toFixed(3)}:${a.absTop.toFixed(3)}:${a.absWidth.toFixed(3)}:${a.absHeight.toFixed(3)}`,
        );
      }
    }
    // 뷰 거터 시그니처를 토폴로지 키에 포함해 outputMode/bleed/viewGutterEnabled 동적
    // 전환 시 `_foreignPairs`가 stale하지 않게 재열거한다(§4.2c). 맵 순회 순서에
    // 의존하지 않도록 페이지 번호 기준으로 정렬해 직렬화한다.
    const gutterEntries = [...(cumByPage ?? new Map<number, number>()).entries()].sort((a, b) => a[0] - b[0]);
    const gutterSig = this._viewGutterEnabled
      ? `${this._data.outputMode ?? 'pages'}:${gutterEntries.map(([k, v]) => `${k}:${v.toFixed(3)}`).join(',')}`
      : 'g0';
    sigParts.sort();
    const topologyKey = gutterSig + '|' + sigParts.join('|');
    if (topologyKey !== this._foreignTopologyKey) {
      this._foreignTopologyKey = topologyKey;
      this._foreignPairs = this._enumerateForeignPairs(rows, pageEngines, globalDraggedIds, cumByPage);
    }

    const nextCache = new Map<number, { sig: string; list: FrameEngine[] }>();
    const changed = new Set<PageEngine>();
    for (const entry of table.values()) {
      const pe = pageEngines[entry.pageIndex];
      if (!pe) continue;
      const entries: Array<{ source: FrameEngine; id: string; rect: AbsRect }> = [];
      const sourceEntry = table.get(entry.pageNumber);
      for (const pair of this._foreignPairs) {
        if (pair.targetPageNumber !== entry.pageNumber) continue;
        const sourceGeometry = table.get(pair.sourcePageNumber);
        const targetGeometry = sourceEntry;
        if (!sourceGeometry || !targetGeometry) continue;
        const sourceCum = cumByPage?.get(sourceGeometry.pageNumber) ?? 0;
        const targetCum = cumByPage?.get(targetGeometry.pageNumber) ?? 0;
        const dx = (sourceGeometry.leftMm + sourceCum) - (targetGeometry.leftMm + targetCum);
        const abs = pair.source.absRect;
        entries.push({
          source: pair.source,
          id: pair.source.data.id ?? '',
          rect: { absLeft: abs.absLeft + dx, absTop: abs.absTop, absWidth: abs.absWidth, absHeight: abs.absHeight },
        });
      }
      entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const sig = entries
        .map(e => `${e.id}:${e.rect.absLeft.toFixed(3)}:${e.rect.absTop.toFixed(3)}:${e.rect.absWidth.toFixed(3)}:${e.rect.absHeight.toFixed(3)}`)
        .join('|');
      const prev = this._foreignPageCache.get(entry.pageNumber);
      let list: FrameEngine[];
      if (prev && prev.sig === sig) {
        list = prev.list;
      } else {
        list = entries.map(e => new TransientOverlay(e.source, e.rect) as unknown as FrameEngine);
      }
      if (entries.length > 0 || prev) nextCache.set(entry.pageNumber, { sig, list });
      if (!prev || prev.sig !== sig) {
        pe.setForeignOverlays(list);
        changed.add(pe);
      }
    }
    const effectiveByPageIndex = resolvePageEffectiveNumbers(
      pageEngines.map(pe => ({ id: pe.data.id ?? '', pageNumber: pe.data.pageNumber })),
    );
    for (const [pageNumber, prev] of this._foreignPageCache) {
      if (nextCache.has(pageNumber)) continue;
      const peIndex = effectiveByPageIndex.findIndex(n => n === pageNumber);
      const pe = peIndex >= 0 ? pageEngines[peIndex] : undefined;
      if (pe) {
        pe.setForeignOverlays([]);
        if (prev.list.length > 0) changed.add(pe);
      }
    }
    this._foreignPageCache = nextCache;
    for (const pe of draggedChanged) changed.add(pe);
    return changed;
  }

  /** 플래그 OFF 전환 시 잔존 오버라이드/레지스트리를 소거한다(D-20 sticky 클린업). */
  private _clearCrossPageState(): void {
    const dirtyIds = new Set<string>();
    for (const pageEngine of this._pageEngines) {
      const hadSpan = pageEngine.crossPageInbound.length > 0 || pageEngine.foreignOverlays.length > 0
        || pageEngine.childFrameEngines.some(f => f.crossPageSpan);
      if (hadSpan && pageEngine.data.id) dirtyIds.add(pageEngine.data.id);
      for (const frame of pageEngine.childFrameEngines) {
        if (frame.crossPageSpan) frame.applyCrossPageSpan(null);
      }
      if (pageEngine.crossPageInbound.length > 0) pageEngine.setCrossPageInbound([]);
      if (pageEngine.foreignOverlays.length > 0) pageEngine.setForeignOverlays([]);
      pageEngine.refreshOverlaysAfterCrossPage();
    }
    this._crossPageDirtyPageIds = dirtyIds;
    this._foreignPageCache.clear();
    this._foreignPairs = [];
    this._foreignTopologyKey = '';
    this._hadCrossPageSpans = false;
    this._hadForeignOverlays = false;
  }

  /** 단일 프레임의 descriptor를 검증·해석한다. 실패 시 descriptor를 소거한다(§6.4). */
  private _resolveOneFrame(
    docMeta: RowTableDocMeta,
    pages: PageData[],
    pageIndex: number,
    frame: FrameEngine,
    gutters?: RowGutters,
  ): CrossPageResolution | null {
    const data = frame.data;
    if (!data.crossPage) return null;
    const resolution = resolveCrossPage(docMeta, pages, pageIndex, data, true, gutters);
    if (!resolution) {
      this._eraseCrossPageDescriptor(frame, 'D1/D2/D4/D5');
      return null;
    }
    return resolution;
  }

  /** 중첩 프레임의 descriptor는 소거한다(D5) — 걸침은 면 직속 프레임 전용이다. */
  private _eraseNestedCrossPageDescriptors(frame: FrameEngine): void {
    for (const child of frame.childFrameEngines) {
      if (child.data.crossPage) this._eraseCrossPageDescriptor(child, 'D5 nested');
      this._eraseNestedCrossPageDescriptors(child);
    }
  }

  private _eraseCrossPageDescriptor(frame: FrameEngine, reason: string): void {
    const { crossPage: _removed, ...rest } = frame.data;
    const id = frame.data.id ?? '(no id)';
    frame.data = rest;
    logger.warn(`[cross-page] crossPage descriptor erased (${reason}) — frame ${id}`);
  }

  /** 해석 결과를 관여 면별 유입 레지스트리에 등록한다(§4.3). */
  private _registerInbound(
    inbound: Map<number, CrossPageInboundEntry[]>,
    resolution: CrossPageResolution,
    frame: FrameEngine,
  ): void {
    for (let k = 0; k < resolution.pageNumbers.length; k++) {
      const list = inbound.get(resolution.pageNumbers[k]) ?? [];
      list.push({
        frameId: frame.data.id ?? '',
        ownerPageNumber: resolution.ownerPageNumber,
        zIndex: frame.renderZIndex,
        rotationDeg: frame.data.rotation,
        contentType: frame.contentType,
        textWrapMode: getOverlayWrapMode(frame),
        renderRectLocal: localRectOf(resolution, resolution.offsets[k]),
        renderRectOwner: resolution.renderRect,
        sourceFrameEngine: frame,
      });
      inbound.set(resolution.pageNumbers[k], list);
    }
  }

  /**
   * 자동 체인 분할(감사 §6.7.5 옵션 B) — group-article 감지 기반 기사별
   * 체인을 engine.data.stories에 **증분 materialize**한다.
   *
   * **정책 (스레드 편집 공존 모드)**: 명시적/수동 stories가 존재해도 정책을
   * 끄지 않는다. `collectAutoThreadChains`는 기존 stories의 프레임 id 전체를
   * claimed 집합으로 받아 **미클레임 기사 프레임만** 새 체인으로 수집한다.
   * 동일 id의 기존 체인(이전 layout에서 materialize된 자동 체인 포함)은
   * 재생성하지 않는다 (id 중복 가드). 결과:
   * - stories 없음/빈 → 기존과 byte-identical (전량 수집).
   * - stories 있고 새 미클레임 기사 없음 → no-op (기존과 동일).
   * - stories 있고 새 기사 존재 → 새 체인만 append (수동 스레딩과 공존).
   *
   * 수동 스레드 편집(`thread-edit.ts`)은 파생 스토리에 `story-*` id를
   * 부여하므로 자동 체인 id(`auto-thread-*`)는 "수정되지 않은 자동 체인"
   * 전용으로 예약된다 — 재수집이 사용자 편집을 되돌릴 수 없다.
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
    const stories = this._data.stories ?? [];
    const auto = collectAutoThreadChains(this._pageEngines, stories);
    if (auto.length === 0) return;
    const existingIds = new Set<string>();
    for (const story of stories) {
      if (story.id !== undefined) existingIds.add(story.id);
    }
    const newChains = auto.filter(chain => chain.id === undefined || !existingIds.has(chain.id));
    if (newChains.length === 0) return;
    this._data = { ...this._data, stories: [...stories, ...newChains] };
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
   * lockup uid로 레지스트리 엔트리를 조회한다.
   *
   * @param uid - lockup id
   * @returns 일치하는 lockup 또는 undefined
   * @throws 없음
   * @example
   * ```ts
   * const lockup = engine.getLockup('lockup-1');
   * ```
   */
  getLockup(uid: string): LockupData | undefined {
    return this.lockups.find(lockup => lockup.uid === uid);
  }

  /**
   * 프레임 id가 속한 lockup을 조회한다.
   *
   * @param frameId - 프레임 id
   * @returns 소속 lockup 또는 undefined
   * @throws 없음
   * @example
   * ```ts
   * const lockup = engine.getLockupOfFrame('frame-a');
   * ```
   */
  getLockupOfFrame(frameId: string): LockupData | undefined {
    return this.lockups.find(lockup => lockup.memberIds.includes(frameId));
  }

  /**
   * lockup의 멤버 프레임 엔진을 `memberIds` 순서대로 반환한다.
   *
   * @param uid - lockup id
   * @returns 멤버 FrameEngine 배열 (미발견 id는 건너뛴다)
   * @throws 없음
   * @example
   * ```ts
   * const members = engine.getLockupMembers('lockup-1');
   * ```
   */
  getLockupMembers(uid: string): FrameEngine[] {
    const lockup = this.getLockup(uid);
    if (!lockup) return [];
    const members: FrameEngine[] = [];
    for (const memberId of lockup.memberIds) {
      const engine = this.findEngineById(memberId);
      if (engine instanceof FrameEngine) members.push(engine);
    }
    return members;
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
   * 인쇄용 걸침 프레임 스니펫 목록 (§12).
   *
   * 문서 레이아웃 후 한 번만 호출한다 — 면별 스트리밍 렌더 전에 스팬 프레임의
   * 아이템(소유 면 로컬)과 면별 배치(Δx)를 확정해야, 대상 면 렌더 시점에
   * 소유 면 엔진이 GC된 뒤에도 스니펫을 그릴 수 있다.
   *
   * @throws DirtyPendingError dirty 페이지가 있으면
   */
  get crossPagePrintSnippets(): CrossPagePrintSnippet[] {
    if (this.dirty) throw createDirtyError('DocumentEngine');
    const pages = this._pageEngines.map(pe => pe.data);
    const table = buildRowTable({
      width: this._data.width,
      height: this._data.height,
      ...(this._data.slotMode !== undefined && { slotMode: this._data.slotMode }),
      spread: this._data.spreadPages,
      paragraphStyle: this._data.paragraphStyle ?? {},
      textStyle: this._data.textStyle ?? {},
    }, pages);
    // 면 인덱스 → 엔트리. `pageNumber`는 `resolvePageEffectiveNumbers`가 문서
    // 배열 순서로 해석한 유효 번호이며, 행 테이블 엔트리는 항상 번호를 갖는다.
    const entryByPageIndex = new Map<number, RowPageEntry>();
    for (const entry of table.values()) entryByPageIndex.set(entry.pageIndex, entry);
    const snippets = new Map<FrameEngine, CrossPagePrintSnippet>();
    for (let pageIndex = 0; pageIndex < this._pageEngines.length; pageIndex++) {
      const pageEngine = this._pageEngines[pageIndex];
      if (!pageEngine) continue;
      for (const entry of pageEngine.crossPageInbound) {
        const frame = entry.sourceFrameEngine;
        const span = frame.crossPageSpan;
        if (!span) continue;
        // V-4: 숨김 걸침 프레임은 스니펫 자체를 생략한다 (빈 draw unit 방지).
        if (frame.visible === false) continue;
        const ownerEntry = table.get(entry.ownerPageNumber);
        const targetEntry = entryByPageIndex.get(pageIndex);
        if (!ownerEntry || !targetEntry) continue;
        let snippet = snippets.get(frame);
        if (!snippet) {
          snippet = {
            frameId: frame.data.id ?? '',
            ownerPageNumber: entry.ownerPageNumber,
            zIndex: frame.renderZIndex,
            rotationDeg: frame.data.rotation,
            widthMm: span.spanWidthMm,
            heightMm: span.spanHeightMm,
            ownerLeftMm: span.renderRect.left,
            ownerTopMm: span.renderRect.top,
            items: frame.printPostData,
            placements: [],
          };
          snippets.set(frame, snippet);
        }
        snippet.placements.push({
          pageNumber: targetEntry.pageNumber,
          deltaXMm: ownerEntry.leftMm - targetEntry.leftMm,
          deltaYMm: ownerEntry.topMm - targetEntry.topMm,
        });
      }
    }
    return [...snippets.values()].sort((a, b) => a.zIndex - b.zIndex);
  }

  /**
   * 문서 전체 페이지의 문단 오버랩 문맥을 갱신한다.
   *
   * 표시/숨김 토글은 같은 면 형제뿐 아니라 면 걸침(foreign overlay)을 통해
   * 상대 면 문단의 회피 대상도 바꾼다 — 페이지 단위 갱신으로는 상대 면의
   * 워프 공백이 남는다 (docs/ENGINE.md §16, V-4).
   *
   * @param force - true면 오버랩 목록이 동일해도 전 문단을 재래핑한다
   * @returns 재래핑된 textFrame 엔진 id 집합 (DOM 재렌더 범위)
   * @throws 없음
   *
   * @example
   * ```ts
   * frame.visible = false;
   * const changed = docEngine.refreshAllTextFrameOverlays();
   * ```
   */
  public refreshAllTextFrameOverlays(force = false): Set<string> {
    const changed = new Set<string>();
    for (const pageEngine of this._pageEngines) {
      for (const id of pageEngine.refreshAllTextFrameOverlays(force)) changed.add(id);
    }
    return changed;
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
   * 문서 전체 데이터를 엔진 현재 상태에서 추출한다.
   *
   * @throws DirtyPendingError dirty 페이지가 있으면
   */
  get extractData(): DocumentData {
    if (this.dirty) throw createDirtyError('DocumentEngine');
    const { tableStories, ...restData } = this._data;
    const resolvedTableStories = tableStories && tableStories.length > 0
      ? tableStories.map((story) => {
          if (story.table) return story;
          const key = story.id ?? story.frameIds[0] ?? '';
          const cached = key ? this._masterTableByStoryKey.get(key) : undefined;
          return cached ? { ...story, table: cached } : story;
        })
      : undefined;
    return {
      ...restData,
      ...(resolvedTableStories && resolvedTableStories.length > 0 ? { tableStories: resolvedTableStories } : {}),
      pages: this._pageEngines.map(pe => pe.extractData),
    };
  }

  /**
   * 다중 페이지 표 스레딩 체인을 순차 배치한다. `tableStories`가 없으면 no-op.
   */
  private _layoutTableStories(footnotes?: TableStoryFootnoteSupport): TableStoryLayoutResult[] {
    const tableStories = this._data.tableStories;
    if (!tableStories || tableStories.length === 0) {
      this._tableStoryResults = [];
      this._masterTableByStoryKey.clear();
      return [];
    }
    if (!this._tableStoryEngine) {
      this._tableStoryEngine = TableStoryEngine.create();
    }
    // story.table이 생략된 경우 headFrame이 fragment 0으로 덮어쓰이기 전에 마스터 표를 캐시해
    // 재레이아웃/편집 시 후속 행 및 headerRowCount/footerRowCount가 유실되지 않게 보장한다.
    const activeKeys = new Set<string>();
    const resolvedStories = tableStories.map((story) => {
      const key = story.id ?? story.frameIds[0] ?? '';
      if (key) activeKeys.add(key);
      if (story.table) {
        if (key) this._masterTableByStoryKey.set(key, story.table);
        return story;
      }
      const cached = key ? this._masterTableByStoryKey.get(key) : undefined;
      if (cached) {
        return { ...story, table: cached };
      }
      const headFrame = this.findEngineById(story.frameIds[0] ?? '');
      const headTable = headFrame instanceof FrameEngine
        ? headFrame.childEngines.find((e): e is import("./table-engine").TableEngine => 'gridResolution' in e)
        : undefined;
      if (headTable && key) {
        const extracted = headTable.extractData;
        this._masterTableByStoryKey.set(key, extracted);
        return { ...story, table: extracted };
      }
      return story;
    });
    for (const key of this._masterTableByStoryKey.keys()) {
      if (!activeKeys.has(key)) {
        this._masterTableByStoryKey.delete(key);
      }
    }
    this._tableStoryResults = this._tableStoryEngine.layoutTableStories(
      resolvedStories,
      (id) => {
        const found = this.findEngineById(id);
        return found instanceof FrameEngine ? found : undefined;
      },
      {
        ppm: this._ppm,
        fontLoader: this._fontLoader,
        colorRegistry: this._colorRegistry,
        ...(this._data.inkManager !== undefined ? { inkManager: this._data.inkManager } : {}),
      },
      {
        paragraphStyle: this._data.paragraphStyle,
        textStyle: this._data.textStyle,
        ...(this._data.styles !== undefined ? { styles: this._data.styles } : {}),
      },
      footnotes,
    );
    return this._tableStoryResults;
  }

  /**
   * 분할 표 조각의 컨테이너 프레임 메타데이터(`storyKey`, `masterRowIndices`)를 조회한다.
   */
  getTableFragmentMeta(frameId: string): TableFragmentFrameMeta | undefined {
    return this._tableStoryEngine?.fragmentFrameMap.get(frameId);
  }

  /**
   * 분할 표 조각의 셀 프레임 ID에 대응하는 마스터 행/열 매핑을 조회한다.
   */
  getFragmentCellMapping(cellFrameId: string): TableFragmentCellMapping | undefined {
    return this._tableStoryEngine?.fragmentCellMap.get(cellFrameId);
  }

  /**
   * 마스터 표 데이터를 갱신하고 해당 `tableStories` 체인을 즉시 재배치한다.
   */
  commitTableStoryEdit(
    storyId: string,
    updater: (masterTable: import("@/types").TableData) => import("@/types").TableData,
  ): TableStoryLayoutResult[] {
    const tableStories = this._data.tableStories;
    if (!tableStories || tableStories.length === 0) return [];
    const idx = tableStories.findIndex((s) => (s.id ?? s.frameIds[0]) === storyId || s.id === storyId);
    if (idx < 0) return [];
    const story = tableStories[idx];
    if (!story) return [];
    const key = story.id ?? story.frameIds[0] ?? '';
    const headFrame = this.findEngineById(story.frameIds[0] ?? '');
    const headTable = headFrame instanceof FrameEngine
      ? headFrame.childEngines.find((e): e is import("./table-engine").TableEngine => 'gridResolution' in e)
      : undefined;
    const currentMaster = story.table ?? (key ? this._masterTableByStoryKey.get(key) : undefined) ?? headTable?.extractData;
    if (!currentMaster) return [];

    const nextMaster = updater(currentMaster);
    if (key) this._masterTableByStoryKey.set(key, nextMaster);
    const nextStories = [...tableStories];
    nextStories[idx] = { ...story, table: nextMaster };
    this._data = { ...this._data, tableStories: nextStories };
    // plain relayout — 각주 없는 문서(G4)의 기초 산출은 기존 경로 그대로다.
    const plain = this._layoutTableStories();
    // 조각 스트림 복구 — plain 기본 경로는 `tableFootnoteArea`를 해제한다. 각주 인프라가
    // 있는 문서는 resolve가 스트림을 재해석·재설치한다(표준 layout() 흐름과 동일
    // plain → resolve → support 재실행 패턴). 각주가 없으면 no-op이다.
    this._resolveFootnotes();
    return this._tableStoryResults.length > 0 ? this._tableStoryResults : plain;
  }

  /**
   * 분할된 표 조각 프레임에서 발생한 TableData 변경(셀 편집·구조 변경)을
   * `masterRowIndices` 역매핑을 통해 마스터 TableData에 반영하고 전체 체인을 재배치한다.
   */
  syncTableStoryFromFragment(
    frameId: string,
    fragmentTable: TableData,
  ): TableStoryLayoutResult[] {
    const meta = this.getTableFragmentMeta(frameId);
    if (!meta) return [];
    return this.commitTableStoryEdit(meta.storyKey, (master) => {
      const masterRows = [...(master.children ?? [])];
      const fragRows = fragmentTable.children ?? [];
      const headerCount = Math.max(0, Math.min(masterRows.length, master.headerRowCount ?? 0));
      const footerCount = Math.max(0, Math.min(masterRows.length - headerCount, master.footerRowCount ?? 0));

      const bodyIndices = meta.masterRowIndices.filter(
        (mr) => mr >= headerCount && mr < masterRows.length - footerCount,
      );
      let bodySpliceStart = bodyIndices[0] ?? headerCount;
      let bodySpliceDeleteCount = bodyIndices.length;
      let newFragBodyLength = bodyIndices.length;

      if (fragRows.length === meta.masterRowIndices.length) {
        for (let localR = 0; localR < fragRows.length; localR++) {
          const masterR = meta.masterRowIndices[localR];
          const fragRow = fragRows[localR];
          if (masterR === undefined || !fragRow || masterR < 0 || masterR >= masterRows.length) continue;
          const prevMasterRow = masterRows[masterR];
          if (!prevMasterRow) continue;
          // 반복 조각(::frag:N)에서 부여된 suffix id(tr/td/frame/text-frame)는 마스터에 전파하지 않는다.
          const isRepeatedFrag = meta.fragmentIndex > 0 && (masterR < headerCount || masterR >= masterRows.length - footerCount);
          if (isRepeatedFrag) {
            const stripped = stripRowFragmentIds(fragRow);
            masterRows[masterR] = {
              ...stripped,
              ...(prevMasterRow.id !== undefined ? { id: prevMasterRow.id } : {}),
            };
          } else {
            masterRows[masterR] = fragRow;
          }
        }
      } else {
        const bodyIdSet = new Set(
          bodyIndices
            .map((idx) => masterRows[idx]?.id)
            .filter((id): id is string => id !== undefined),
        );
        const footerIdSet = new Set(
          Array.from({ length: footerCount }, (_, f) => masterRows[masterRows.length - footerCount + f]?.id)
            .filter((id): id is string => id !== undefined),
        );
        const firstBodyPos =
          bodyIdSet.size > 0
            ? fragRows.findIndex((r) => {
                const sid = stripRowFragmentIds(r).id;
                return sid !== undefined && bodyIdSet.has(sid);
              })
            : -1;
        const firstFooterPos =
          footerIdSet.size > 0
            ? fragRows.findIndex((r, idx) => {
                if (firstBodyPos >= 0 && idx <= firstBodyPos) return false;
                const sid = stripRowFragmentIds(r).id;
                return sid !== undefined && footerIdSet.has(sid);
              })
            : -1;

        const effectiveHeader =
          headerCount > 0 && firstBodyPos >= 0
            ? firstBodyPos
            : Math.min(headerCount, fragRows.length);
        const effectiveFooter =
          footerCount > 0 && firstFooterPos >= 0
            ? fragRows.length - firstFooterPos
            : Math.min(footerCount, Math.max(0, fragRows.length - effectiveHeader));

        // 머리글/바닥글 영역의 셀 내용 또는 행 추가/삭제를 마스터에 동기화한다.
        if (headerCount > 0 && firstBodyPos >= 0 && effectiveHeader !== headerCount) {
          const newHeaderRows = fragRows.slice(0, effectiveHeader).map(stripRowFragmentIds);
          masterRows.splice(0, headerCount, ...newHeaderRows);
          master = {
            ...master,
            ...(effectiveHeader > 0 ? { headerRowCount: effectiveHeader } : { headerRowCount: 0 }),
          };
        } else {
          for (let h = 0; h < effectiveHeader; h++) {
            const fragRow = fragRows[h];
            const prevMasterRow = masterRows[h];
            if (!fragRow || !prevMasterRow) continue;
            const stripped = stripRowFragmentIds(fragRow);
            masterRows[h] = {
              ...stripped,
              ...(prevMasterRow.id !== undefined ? { id: prevMasterRow.id } : {}),
            };
          }
        }
        if (footerCount > 0 && firstFooterPos >= 0 && effectiveFooter !== footerCount) {
          const newFooterRows = fragRows.slice(firstFooterPos).map(stripRowFragmentIds);
          const footerStartInMaster = masterRows.length - footerCount;
          masterRows.splice(footerStartInMaster, footerCount, ...newFooterRows);
          master = {
            ...master,
            ...(effectiveFooter > 0 ? { footerRowCount: effectiveFooter } : { footerRowCount: 0 }),
          };
        } else {
          for (let f = 0; f < effectiveFooter; f++) {
            const fragRow = fragRows[fragRows.length - effectiveFooter + f];
            const masterFooterIdx = masterRows.length - footerCount + f;
            const prevMasterRow = masterRows[masterFooterIdx];
            if (!fragRow || !prevMasterRow) continue;
            const stripped = stripRowFragmentIds(fragRow);
            masterRows[masterFooterIdx] = {
              ...stripped,
              ...(prevMasterRow.id !== undefined ? { id: prevMasterRow.id } : {}),
            };
          }
        }

        // 행 삽입/삭제 등 행 개수가 바뀐 경우: 본문 슬라이스 구간을 교체
        const fragBodyStart = effectiveHeader;
        const fragBodyEnd = Math.max(fragBodyStart, fragRows.length - effectiveFooter);
        const newFragBodyRows = fragRows.slice(fragBodyStart, fragBodyEnd).map(stripRowFragmentIds);
        newFragBodyLength = newFragBodyRows.length;
        if (bodyIndices.length > 0) {
          bodySpliceStart = bodyIndices[0] ?? headerCount;
          bodySpliceDeleteCount = bodyIndices.length;
          masterRows.splice(bodySpliceStart, bodySpliceDeleteCount, ...newFragBodyRows);
        } else {
          // 빈 본문 조각(예: 비어 있는 tail 조각)에 행이 추가된 경우 직전 조각들의 마지막 본문 행 다음 위치에 삽입한다.
          let prevMaxBodyRow = headerCount - 1;
          for (const otherMeta of this._tableStoryEngine?.fragmentFrameMap.values() ?? []) {
            if (otherMeta.storyKey !== meta.storyKey || otherMeta.fragmentIndex >= meta.fragmentIndex) continue;
            for (const mr of otherMeta.masterRowIndices) {
              if (mr >= headerCount && mr < masterRows.length - footerCount && mr > prevMaxBodyRow) {
                prevMaxBodyRow = mr;
              }
            }
          }
          bodySpliceStart = Math.min(prevMaxBodyRow + 1, Math.max(headerCount, masterRows.length - footerCount));
          bodySpliceDeleteCount = 0;
          masterRows.splice(bodySpliceStart, 0, ...newFragBodyRows);
        }
      }

      const prevMasterRows = master.children ?? [];
      const resolveTableColCount = (
        cw: typeof master.colWidths,
        rows: typeof masterRows,
      ): number => {
        if (Array.isArray(cw)) return cw.length;
        let maxCols = 0;
        for (const r of rows) {
          let sum = 0;
          for (const c of r.children) sum += c.colspan ?? 1;
          if (sum > maxCols) maxCols = sum;
        }
        return maxCols;
      };
      const nextColCount = resolveTableColCount(fragmentTable.colWidths ?? master.colWidths, masterRows);
      const prevColCount = resolveTableColCount(master.colWidths, prevMasterRows);

      // 열 개수가 변경된 경우 조각에 포함되지 않은 마스터 행들의 열 개수도 동기화한다.
      if (nextColCount !== prevColCount && nextColCount > 0) {
        const fragRowSet = new Set(meta.masterRowIndices);
        const refMasterIdx = meta.masterRowIndices[0] ?? 0;
        const refPrevCells = prevMasterRows[refMasterIdx]?.children ?? [];
        const refFragCells = fragRows[0]?.children ?? [];
        const colDelta = nextColCount - prevColCount;
        if (colDelta > 0) {
          let insertIdx = refPrevCells.length;
          for (let i = 0; i < refPrevCells.length; i++) {
            const prevId = refPrevCells[i]?.id;
            const fragId = refFragCells[i]?.id;
            if (prevId && fragId && prevId !== fragId) {
              insertIdx = i;
              break;
            }
          }
          for (let r = 0; r < masterRows.length; r++) {
            if (fragRowSet.has(r)) continue;
            const row = masterRows[r];
            if (!row) continue;
            const nextCells = [...row.children];
            for (let k = 0; k < colDelta; k++) {
              nextCells.splice(Math.min(insertIdx + k, nextCells.length), 0, {
                type: 'td',
                children: [],
              });
            }
            masterRows[r] = { ...row, children: nextCells };
          }
        } else if (colDelta < 0) {
          const removeCount = -colDelta;
          let deleteIdx = nextColCount;
          for (let i = 0; i < refFragCells.length; i++) {
            const prevId = refPrevCells[i]?.id;
            const fragId = refFragCells[i]?.id;
            if (prevId && fragId && prevId !== fragId) {
              deleteIdx = i;
              break;
            }
          }
          for (let r = 0; r < masterRows.length; r++) {
            if (fragRowSet.has(r)) continue;
            const row = masterRows[r];
            if (!row || row.children.length <= nextColCount) continue;
            const nextCells = [...row.children];
            nextCells.splice(Math.min(deleteIdx, nextCells.length - 1), removeCount);
            masterRows[r] = { ...row, children: nextCells };
          }
        }
      }

      let nextBorders = master.borders;
      if (fragmentTable.borders && nextColCount > 0) {
        if (fragRows.length === meta.masterRowIndices.length && nextColCount === prevColCount) {
          const masterStore = TableBorderStore.create(
            masterRows.length,
            nextColCount,
            master.borders,
          );
          masterStore.applySlicedBorders(meta.masterRowIndices, fragmentTable.borders);
          nextBorders = masterStore.toTableBorders();
        } else {
          // 행/열 개수가 바뀐 경우 목표 차원으로 새 스토어를 생성해 차원 불일치를 방지한다.
          const rebuilt = TableBorderStore.create(
            masterRows.length,
            nextColCount,
          );
          if (master.borders && prevColCount > 0) {
            const prevStore = TableBorderStore.create(
              prevMasterRows.length,
              prevColCount,
              master.borders,
            );
            const rowDelta = masterRows.length - prevMasterRows.length;
            const spliceNewEnd = bodySpliceStart + newFragBodyLength;
            const copyCols = Math.min(prevColCount, nextColCount);
            const mapRowToPrev = (r: number): number => {
              if (r < bodySpliceStart) return r;
              if (r >= spliceNewEnd) return Math.max(0, Math.min(prevMasterRows.length - 1, r - rowDelta));
              return Math.min(prevMasterRows.length - 1, r);
            };
            const mapHLineToPrev = (lineR: number): number => {
              if (lineR <= bodySpliceStart) return lineR;
              if (lineR >= spliceNewEnd) return Math.max(0, Math.min(prevMasterRows.length, lineR - rowDelta));
              return Math.min(prevMasterRows.length, lineR);
            };
            for (let r = 0; r <= masterRows.length; r++) {
              const prevLine = mapHLineToPrev(r);
              for (let c = 0; c < copyCols; c++) {
                rebuilt.setHFace(r, c, prevStore.getHFace(prevLine, c));
              }
            }
            for (let r = 0; r < masterRows.length; r++) {
              const prevR = mapRowToPrev(r);
              for (let c = 0; c <= copyCols; c++) {
                rebuilt.setVFace(r, c, prevStore.getVFace(prevR, c));
              }
            }
          }
          if (fragRows.length === meta.masterRowIndices.length) {
            rebuilt.applySlicedBorders(meta.masterRowIndices, fragmentTable.borders);
          } else {
            const effectiveHeader = Math.min(headerCount, fragRows.length);
            const effectiveFooter = Math.min(footerCount, Math.max(0, fragRows.length - effectiveHeader));
            const nextMasterRowIndices = [
              ...Array.from({ length: effectiveHeader }, (_, i) => i),
              ...Array.from({ length: newFragBodyLength }, (_, i) => bodySpliceStart + i),
              ...Array.from({ length: effectiveFooter }, (_, i) => masterRows.length - footerCount + i),
            ];
            if (nextMasterRowIndices.length === fragRows.length) {
              rebuilt.applySlicedBorders(nextMasterRowIndices, fragmentTable.borders);
            }
          }
          nextBorders = rebuilt.toTableBorders();
        }
      }

      const {
        headerRowCount: _mh,
        footerRowCount: _mf,
        rowSizing: _mr,
        ...restMaster
      } = master;

      const nextHeaderCount =
        (master.headerRowCount ?? 0) !== headerCount
          ? master.headerRowCount
          : fragmentTable.headerRowCount;
      const nextFooterCount =
        (master.footerRowCount ?? 0) !== footerCount
          ? master.footerRowCount
          : fragmentTable.footerRowCount;

      return {
        ...restMaster,
        ...(fragmentTable.rowSizing === 'natural' ? { rowSizing: 'natural' as const } : {}),
        ...(nextHeaderCount !== undefined && nextHeaderCount > 0
          ? { headerRowCount: nextHeaderCount }
          : {}),
        ...(nextFooterCount !== undefined && nextFooterCount > 0
          ? { footerRowCount: nextFooterCount }
          : {}),
        ...(fragmentTable.colWidths !== undefined ? { colWidths: fragmentTable.colWidths } : {}),
        ...(nextBorders !== undefined ? { borders: nextBorders } : {}),
        children: masterRows,
      };
    });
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
      { ...opts, skiptextFrameIds: this._collectHiddenTextFrameIds() },
    );
  }

  /**
   * 모든 페이지에서 숨김 서브트리에 속한 문단 엔진 id를 수집한다.
   *
   * 스레드 배치가 숨김 프레임의 텍스트 소비를 건너뛰도록
   * `StoryLayoutOptions.skiptextFrameIds`로 전달된다 (docs/ENGINE.md §16).
   *
   * @returns 숨김 문단 id 집합
   * @throws 없음
   */
  private _collectHiddenTextFrameIds(): ReadonlySet<string> {
    const hidden = new Set<string>();
    for (const pageEngine of this._pageEngines) {
      for (const id of pageEngine.collectHiddenTextFrameIds()) hidden.add(id);
    }
    return hidden;
  }

  /**
   * 스레드 배치를 재실행한다 (편집 전파 경로).
   *
   * @param sourcetextFrameIds - 편집이 발생한 프레임 id 집합
   * @param pinnedtextFrameIds - 스킵 금지 프레임 id 집합 (포커스된 문단)
   * @param force - 변경 감지·범위-증명 스킵을 우회해 전체 재배치 (리사이즈 등 지오메트리 변경)
   * @returns 스레드별 배치 결과 배열
   */
  public relayoutThreads(sourcetextFrameIds?: ReadonlySet<string>, pinnedtextFrameIds?: ReadonlySet<string>, force?: boolean): StoryLayoutResult[] {
    let editPsByThreadKey: Map<string, number> | undefined;
    if (sourcetextFrameIds && sourcetextFrameIds.size > 0) {
      editPsByThreadKey = this._writebackThreadStory(sourcetextFrameIds);
    }
    const results = this._layoutThreads({ editPsByThreadKey, pinnedtextFrameIds, force });
    this.resolveDocumentListCounters();
    return results;
  }

  /**
   * 직전 `resolveDocumentListCounters()` 호출로 시드가 변경·재레이아웃된 프레임 ID들을 반환하고 비운다.
   */
  public consumeLastListCounterChangedIds(): string[] {
    if (this._lastListCounterChangedIds.size === 0) return [];
    const ids = [...this._lastListCounterChangedIds];
    this._lastListCounterChangedIds.clear();
    return ids;
  }

  /**
   * 문서 전체의 명명된 목록(`listName`) 카운터를 페이지·프레임 순서대로 전파한다.
   * 스레드 프레임과 비스레드 단독 프레임 모두를 단일 소스로 동기화한다.
   */
  public resolveDocumentListCounters(outChangedIds?: Set<string>): boolean {
    this._lastListCounterChangedIds.clear();
    const recordChanged = (id: string | undefined): void => {
      if (!id) return;
      this._lastListCounterChangedIds.add(id);
      outChangedIds?.add(id);
    };

    const pageFrames = this._pageEngines.map((pe) => pe.collectVisibleTextFrameEngines());
    let anyUsed = false;
    for (const frames of pageFrames) {
      for (const tf of frames) {
        if (tf.getUsedListNames().size > 0) {
          anyUsed = true;
          break;
        }
      }
      if (anyUsed) break;
    }

    const cloneIncomingBookSeeds = (): Map<string, ListCounterState> => {
      const next = new Map<string, ListCounterState>();
      const incoming = this._bookContext?.initialNamedListSeeds;
      if (incoming !== undefined) {
        for (const [name, state] of incoming) {
          next.set(name, cloneListCounterState(state));
        }
      }
      return next;
    };

    if (!anyUsed && !this._hasNamedListSeedsActive) {
      // Preserve incoming book-level named-list seeds through intermediate docs that use no lists.
      this._bookFinalNamedListStates = cloneIncomingBookSeeds();
      return false;
    }

    const storyByFrameId = new Map<string, { key: string; frameIds: string[] }>();
    for (const thread of this._data.stories ?? []) {
      const key = StoryEngine.threadKeyOf(thread);
      const frameIds = thread.textFrameIds ?? [];
      for (const fid of frameIds) {
        if (!storyByFrameId.has(fid)) {
          storyByFrameId.set(fid, { key, frameIds });
        }
      }
    }

    if (!anyUsed) {
      let cleared = false;
      const clearedStories = new Set<string>();
      for (const frames of pageFrames) {
        for (const tf of frames) {
          if (!tf.setExternalListSeeds(null)) continue;
          const storyInfo = tf.id ? storyByFrameId.get(tf.id) : undefined;
          if (storyInfo) {
            if (!clearedStories.has(storyInfo.key)) {
              clearedStories.add(storyInfo.key);
              for (const fid of storyInfo.frameIds) {
                const eng = this.findEngineById(fid);
                if (eng instanceof TextFrameEngine) {
                  eng.setExternalListSeeds(null);
                }
              }
              this._layoutThreads({
                pinnedtextFrameIds: new Set(storyInfo.frameIds),
                force: true,
              });
              for (const fid of storyInfo.frameIds) {
                recordChanged(fid);
              }
            }
          } else {
            tf.layoutText();
            recordChanged(tf.id);
          }
          cleared = true;
        }
      }
      this._hasNamedListSeedsActive = false;
      this._bookFinalNamedListStates = cloneIncomingBookSeeds();
      return cleared;
    }

    const listDefMap = new Map<
      string,
      { continueAcrossStories: boolean; continueAcrossPages: boolean; continueAcrossBook: boolean }
    >();
    for (const def of this._data.lists ?? []) {
      listDefMap.set(def.name, {
        continueAcrossStories: def.continueAcrossStories !== false,
        continueAcrossPages: def.continueAcrossPages !== false,
        continueAcrossBook: def.continueAcrossBook === true,
      });
    }

    const accumulatedStates = new Map<string, ListCounterState>();
    const bookSeeds = this._bookContext?.initialNamedListSeeds;
    if (bookSeeds !== undefined) {
      for (const [name, state] of bookSeeds) {
        if (listDefMap.get(name)?.continueAcrossBook === true) {
          accumulatedStates.set(name, cloneListCounterState(state));
        }
      }
    }
    const bookFinalStates = cloneIncomingBookSeeds();
    const processedStories = new Set<string>();
    let anyChanged = false;
    let seedsActive = false;

    const buildAllowedSeed = (): Map<string, ListCounterState> | null => {
      if (accumulatedStates.size === 0) return null;
      const out = new Map<string, ListCounterState>();
      for (const [name, st] of accumulatedStates) {
        const def = listDefMap.get(name);
        if (def && !def.continueAcrossStories) continue;
        out.set(name, cloneListCounterState(st));
      }
      return out.size > 0 ? out : null;
    };

    const mergeFinalStates = (finalStates: ReadonlyMap<string, ListCounterState>): void => {
      for (const [name, st] of finalStates) {
        const def = listDefMap.get(name);
        if (def?.continueAcrossBook === true) {
          bookFinalStates.set(name, cloneListCounterState(st));
        }
        if (def && !def.continueAcrossStories) continue;
        accumulatedStates.set(name, cloneListCounterState(st));
      }
    };

    for (let pi = 0; pi < pageFrames.length; pi++) {
      if (pi > 0) {
        for (const [name, def] of listDefMap) {
          if (!def.continueAcrossPages) {
            accumulatedStates.delete(name);
          }
        }
      }
      const framesOnPage = pageFrames[pi];
      if (!framesOnPage) continue;
      for (const tf of framesOnPage) {
        const storyInfo = tf.id ? storyByFrameId.get(tf.id) : undefined;
        if (storyInfo) {
          if (processedStories.has(storyInfo.key)) continue;
          processedStories.add(storyInfo.key);
          const seed = buildAllowedSeed();
          if (seed) seedsActive = true;
          let storySeedChanged = false;
          for (const fid of storyInfo.frameIds) {
            const eng = this.findEngineById(fid);
            if (eng instanceof TextFrameEngine && eng.setExternalListSeeds(seed)) {
              storySeedChanged = true;
            }
          }
          if (storySeedChanged) {
            this._layoutThreads({
              pinnedtextFrameIds: new Set(storyInfo.frameIds),
              force: true,
            });
            for (const fid of storyInfo.frameIds) {
              recordChanged(fid);
            }
            anyChanged = true;
          }
          mergeFinalStates(tf.getFinalNamedListStates());
        } else {
          const seed = buildAllowedSeed();
          if (seed) seedsActive = true;
          if (tf.setExternalListSeeds(seed)) {
            tf.layoutText();
            recordChanged(tf.id);
            anyChanged = true;
          }
          mergeFinalStates(tf.getFinalNamedListStates());
        }
      }
    }

    this._hasNamedListSeedsActive = seedsActive;
    this._bookFinalNamedListStates = bookFinalStates;
    return anyChanged;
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
      if (thread.role === 'endnote') {
        applyEndnoteStoryTextToRegistry(this._data, thread, this);
      }
      const normParagraphs = normalizeParagraphBlocks(sourcePe.paragraphs);
      if (normParagraphs !== undefined) {
        thread.paragraphs = normParagraphs;
      } else {
        delete thread.paragraphs;
      }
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