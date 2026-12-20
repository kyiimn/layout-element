import { buildRowTable, buildRowGutters, rowPagesOf, viewXToPhysicalX, physicalXToViewX, pageViewLeftMm, type RowGutters, type RowPageEntry, type RowTableDocMeta } from "@/engine";
import type { LayoutPageElement } from "@/components/layout/page.element";
import type { PageData, ParagraphStyle, TextStyle } from "@/types";

/**
 * 걸침 편집 계층 공유 기하 문맥 (LEC·InsertController 단일 소스 — R3).
 *
 * 두 컨트롤러가 각각 유지하던 ~45행 쌍둥이(`_spanCtxForPage` ≈ `_spanRowContext`)와
 * 문서 메타 조립 5중(resolveCrossPage 3중 + buildRowTable 2중), 소유 면 leftMm
 * 조립 3중을 통합한다. 문서 엔진 표면은 순환 import 회피를 위해 덕타이핑한다
 * (DocumentEngine을 직접 import하지 않는다).
 */

/** 걸침 편집 판정용 문서 엔진 표면 (순환 import 회피 — 덕타이핑). */
export type SpanDocEngine = {
  data: {
    width: number;
    height: number;
    spreadPages?: number;
    slotMode?: 'page-number' | 'positional';
    paragraphStyle?: ParagraphStyle;
    textStyle?: TextStyle;
    /** 출력 모드 — 뷰 거터 산출에만 소비 (undefined → 'pages') */
    outputMode?: 'pages' | 'spreads';
  };
  pageEngines: Array<{ data: PageData }>;
};

/** 걸침 편집 문서 호스트 — crossPageSpan 플래그·엔진·layout 진입점 (덕타이핑). */
export type SpanDocHost = HTMLElement & {
  crossPageSpan?: boolean;
  engine?: SpanDocEngine;
  layout?: () => void;
};

/** 스프레드 행 기하 문맥 (행 테이블 단일 소스 — 소유 면 엔트리 포함). */
export type SpanRowCtx = {
  doc: SpanDocHost;
  engine: SpanDocEngine;
  pageEls: LayoutPageElement[];
  rowPages: RowPageEntry[];
  ownerEntry: RowPageEntry;
  ownerPageEl: LayoutPageElement;
  originLeft: number;
  originTop: number;
  originLeftMm: number;
  originTopMm: number;
  /** 문서 출력 모드 (undefined → 'pages' 정규화) */
  outputMode: 'pages' | 'spreads';
  /** 행 뷰 거터 테이블 — resolveCrossPage 호출 시 전달 */
  gutters: RowGutters;
  /** 뷰 행-로컬 x → 물리 행-로컬 x (드래그 입력 브리지가 소비) */
  viewToPhysicalX: (viewXMm: number) => number;
  /** 물리 행-로컬 x → 뷰 행-로컬 x */
  physicalToViewX: (physicalXMm: number) => number;
  /** pageIndex 기준 뷰 행-로컬 좌단 x(mm) — 프리뷰 offsetMm·삽입 원점이 소비 */
  pageViewLeftMm: (pageIndex: number) => number;
};

/**
 * 걸침 편집 문서 호스트를 해석한다.
 *
 * 편집 루트가 문서 요소이고 `crossPageSpan` 플래그가 true이며 엔진이 있을 때만
 * 호스트를 반환한다 (플래그 OFF/단일 페이지 레거시면 null).
 *
 * @param host - EditManager의 편집 루트 (`pageEl`)
 * @returns 걸침 활성 문서 호스트. 비활성이면 null.
 * @throws 없음
 */
export function resolveSpanDocHost(host: HTMLElement): SpanDocHost | null {
  const doc = host.localName === 'x-layout-document'
    ? host
    : host.closest?.('x-layout-document');
  const spanDoc = (doc as unknown as SpanDocHost | null) ?? null;
  return spanDoc?.crossPageSpan === true && spanDoc.engine ? spanDoc : null;
}

/**
 * 문서 엔진 메타를 행 테이블 해석 메타로 조립한다.
 *
 * B-34: 문서 스타일 미주입 시에도 엔진 경로(DocumentEngine)와 동일한 `?? {}`
 * 정규화 — 편집/엔진 두 경로의 행 테이블 해석이 구조적으로 같다.
 * buildRowTable과 resolveCrossPage 양쪽 첫 인자로 그대로 소비된다.
 *
 * @param engine - 걸침 편집 문서 엔진 표면
 * @returns 행 테이블 해석 메타 (스타일은 항상 정규화된 객체)
 * @throws 없음
 */
export function spanRowDocMeta(engine: SpanDocEngine): RowTableDocMeta {
  const meta = engine.data;
  return {
    width: meta.width,
    height: meta.height,
    spread: meta.spreadPages,
    ...(meta.slotMode !== undefined && { slotMode: meta.slotMode }),
    paragraphStyle: meta.paragraphStyle ?? {},
    textStyle: meta.textStyle ?? {},
  };
}

/**
 * 문서 엔진의 페이지 데이터 배열을 조립한다 (resolveCrossPage 소비용).
 *
 * @param engine - 걸침 편집 문서 엔진 표면
 * @returns 페이지 엔진 데이터 배열
 * @throws 없음
 */
export function spanRowPagesData(engine: SpanDocEngine): PageData[] {
  return engine.pageEngines.map(pe => pe.data);
}

/**
 * 소유 면 페이지가 속한 스프레드 행의 기하 문맥을 구축한다 (행 테이블 단일 소스).
 *
 * DOM의 페이지 요소들에서 엔진 데이터를 수집해 행 테이블을 구축하고, 소유 면
 * 엔트리(id 우선·폴백 pageNumber 매칭)와 행의 페이지 목록, 화면·mm 원점을
 * 조립한다. 문맥의 단일 소스는 buildRowTable이다 — 컨트롤러가 자체 계산하는
 * 경우 행 해석이 엔진과 발산한다(계약 C-1).
 *
 * @param doc - 걸침 활성 문서 호스트 (`resolveSpanDocHost` 결과)
 * @param ownerPageEl - 소유(또는 시작) 면 페이지 요소
 * @returns 스프레드 행 기하 문맥. 해석 불가(엔진 부재·빈 페이지·엔트리 미발견)면 null.
 * @throws 없음
 */
export function buildSpanRowContext(doc: SpanDocHost, ownerPageEl: LayoutPageElement): SpanRowCtx | null {
  if (!doc.engine) return null;
  const engine = doc.engine;
  const pageEls = [...doc.querySelectorAll<LayoutPageElement>('x-layout-page')];
  // 유효 번호는 문서 엔진 전체 페이지 집합(mounted + parked) 기준으로 계산해야
  // 한다 — DOM x-layout-page만 쓰면 parked(auto) 페이지가 행 해석에서 빠진다.
  const pagesData = engine.pageEngines.map(pe => pe.data);
  if (pagesData.length === 0) return null;
  const table = buildRowTable(spanRowDocMeta(engine), pagesData);
  const entries = [...table.values()];
  const ownerEntry = entries.find(e => e.pageData.id !== undefined && e.pageData.id === ownerPageEl.id);
  if (!ownerEntry) return null;
  const rowPages = rowPagesOf(table, ownerEntry.pageNumber);
  const rowEls = rowPages
    .map(e => pageEls.find(el => el.id === e.pageData.id))
    .filter((el): el is LayoutPageElement => el !== undefined);
  if (rowEls.length === 0) return null;
  const outputMode = engine.data.outputMode ?? 'pages';
  const gutters = buildRowGutters(rowPages, outputMode);
  return {
    doc,
    engine,
    pageEls,
    rowPages,
    ownerEntry,
    ownerPageEl,
    originLeft: Math.min(...rowEls.map(el => el.getBoundingClientRect().left)),
    originTop: Math.min(...rowEls.map(el => el.getBoundingClientRect().top)),
    // 행-로컬 mm 원점 — 선행 빈 슬롯(홀짝 recto 시작: 1페이지 앞 빈 슬롯)이 있으면 leftMm은 0이 아니다.
    originLeftMm: Math.min(...rowPages.map(e => e.leftMm)),
    originTopMm: 0,
    outputMode,
    gutters,
    viewToPhysicalX: (viewXMm) => viewXToPhysicalX(rowPages, gutters, viewXMm),
    physicalToViewX: (physicalXMm) => physicalXToViewX(rowPages, gutters, physicalXMm),
    pageViewLeftMm: (pageIndex) => pageViewLeftMm(rowPages, gutters, pageIndex),
  };
}
