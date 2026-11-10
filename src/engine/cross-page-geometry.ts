/**
 * 다중 면 걸침 편집 기하 서비스 (CROSS_PAGE_FRAME.md §5, 계약 C-1).
 *
 * 편집 기하(면 소속·행 판정·스냅·인코딩)의 유일 소스다. 모든 함수는 순수하고
 * mm 기반이라 Node에서 검증 가능하다. 화면 좌표(px)는 컨트롤러가 진입 시
 * 1회만 mm로 변환해 넘긴다.
 *
 * 좌표 규약(현행 `GridCalculatorEngine` 실측에 맞춘다):
 * - 페이지 그리드의 `columnCoords[i].x1`은 **이미 페이지 패딩을 포함**한다
 *   (`GridCalculatorEngine._calcColumnGridCoords`가 `paddingLeft`에서 시작).
 *   따라서 면-로컬 x는 `columnCoords[i].x1` 그대로이고 패딩을 다시 더하지 않는다.
 * - `static` 프레임의 `left`는 면-로컬 컬럼 경계, `top`은 라인 인덱스,
 *   `width`는 컬럼 수, `height`는 라인 수다.
 * - `absolute` 프레임의 `left`/`top`은 `FrameEngine.relLeft`/`relTop`과 동일하게
 *   **프레임 자체 패딩을 포함**한다(`paddingLeft + left`). 인코더가 선언값을
 *   산출할 때 프레임 패딩을 빼야 스팬↔비스팬 전환에서 위치가 튀지 않는다.
 *
 * @file src/engine/cross-page-geometry.ts
 */

import type { CrossPageDescriptor, FrameData, PageData, ParagraphStyle, TextStyle } from "@/types";
import { GridCalculatorEngine } from "./grid-calculator-engine";

/** 면-로컬 또는 행-로컬 mm 사각형. */
export type CrossPageRect = { left: number; top: number; width: number; height: number };

/** 스팬 프레임의 선언 position. */
export type SpanPosition = 'static' | 'absolute';

/** 인코더 결과 — 소유 면 번호 + descriptor가 반영된 FrameData. */
export type SpanPlacement = {
  ownerPageNumber: number;
  frameData: FrameData;
  /** 해석기(`resolveCrossPage`) 통과용 — 소유 면의 pages 배열 인덱스. */
  ownerPageIndex: number;
};

/** `buildRowTable` 입력 문서 메타. `spread` 미지정 시 1. */
export interface RowTableDocMeta {
  width: number;
  height: number;
  spread?: number;
  pageStart?: 'left' | 'right';
  /** 라인 높이 정합용 — `PageEngine.effectiveParagraphStyle`과 동일 병합 규칙으로 소비된다. */
  paragraphStyle?: ParagraphStyle;
  /** 라인 높이 정합용 — `PageEngine.effectiveTextStyle`과 동일 병합 규칙으로 소비된다. */
  textStyle?: TextStyle;
}

/** 행 테이블의 면 엔트리. `pageData`는 참조, `gridCalculator`는 파생(저장 금지). */
export interface RowPageEntry {
  /** `pages` 배열 내 0-based 인덱스 */
  pageIndex: number;
  /** 명시 또는 가상 부여된 페이지 번호(1-based) */
  pageNumber: number;
  /** 스프레드 행 인덱스(0-based) */
  row: number;
  /** 행 내 슬롯 위치(0 .. spread-1) */
  pos: number;
  /** 행-로컬 좌측(= `_layoutPageOrder`의 colStarts[pos]) */
  leftMm: number;
  /** 행 내 상단 오프셋 — 행 내 상단 정렬이므로 항상 0 */
  topMm: number;
  /** 물리 폭(패딩 포함) */
  widthMm: number;
  /** 물리 높이 */
  heightMm: number;
  pageData: PageData;
  /** 이 면의 단일 면 그리드 — `PageEngine._createGridCalculator()`와 동일 옵션 */
  gridCalculator: GridCalculatorEngine;
}

// mm 허용 오차. 인라인 프리뷰(B-21)가 CSS mm → 레이아웃 px(1/64px ≈ 0.004mm
// 양자화) → mm 왕복을 거쳐 커밋에 들어오므로 스냐프 판정은 이 오차를 흡수해야
// 한다. 도메인 최소 임계(rightInLeft 1mm)보다 50배 작아 안전하다.
const EPS = 0.02;

function pageWidthOf(docWidth: number, page: PageData): number {
  return Math.max(docWidth, page.width || docWidth);
}

function pageHeightOf(docHeight: number, page: PageData): number {
  return page.height || docHeight;
}

function createGridCalculator(
  entry: Pick<RowPageEntry, 'widthMm' | 'heightMm' | 'pageData'>,
  docMeta: RowTableDocMeta,
): GridCalculatorEngine {
  const page = entry.pageData;
  return GridCalculatorEngine.create({
    width: page.width,
    height: page.height,
    paddingTop: page.paddingTop,
    paddingBottom: page.paddingBottom,
    paddingLeft: page.paddingLeft,
    paddingRight: page.paddingRight,
    columns: page.columns,
    gap: page.gap,
    paragraphStyle: { ...docMeta.paragraphStyle, ...page.paragraphStyle },
    textStyle: { ...docMeta.textStyle, ...page.textStyle },
    isFrame: false,
  });
}

/**
 * 행 테이블을 구성한다 (`_layoutPageOrder`의 슬롯 부여·피치 공식과 동일).
 *
 * 페이지 번호가 없는 면은 `_layoutPageOrder`와 동일하게 미사용 양의 정수를
 * 문서 순서대로 가상 부여한다. 반환 Map의 key는 pageNumber다.
 */
export function buildRowTable(
  docMeta: RowTableDocMeta,
  pages: ReadonlyArray<PageData>,
): Map<number, RowPageEntry> {
  const table = new Map<number, RowPageEntry>();
  if (pages.length === 0) return table;

  const spread = Math.max(1, Math.floor(docMeta.spread ?? 1));
  const docWidth = docMeta.width;
  const docHeight = docMeta.height;

  const ordered = pages
    .map((pageData, pageIndex) => ({ pageData, pageIndex }))
    .sort((a, b) => {
      const na = a.pageData.pageNumber;
      const nb = b.pageData.pageNumber;
      if (na === undefined && nb === undefined) return a.pageIndex - b.pageIndex;
      if (na === undefined) return 1;
      if (nb === undefined) return -1;
      return na - nb || a.pageIndex - b.pageIndex;
    });

  let numberedMax = 0;
  for (const { pageData } of ordered) {
    if (pageData.pageNumber !== undefined && pageData.pageNumber > numberedMax) {
      numberedMax = pageData.pageNumber;
    }
  }
  let nextVirtual = Math.max(1, Math.floor(numberedMax) + 1);

  const lead = (docMeta.pageStart ?? 'right') === 'left' ? 0 : spread - 1;
  const rowOf = (num: number) => Math.floor((lead + num - 1) / spread);
  const posOf = (num: number) => (lead + num - 1) % spread;

  const slots = ordered.map(({ pageData, pageIndex }) => {
    const num = pageData.pageNumber !== undefined
      ? Math.max(1, Math.floor(pageData.pageNumber))
      : nextVirtual++;
    return {
      pageData,
      pageIndex,
      pageNumber: num,
      row: rowOf(num),
      pos: posOf(num),
      pitch: pageWidthOf(docWidth, pageData),
    };
  });

  const pitchAt = new Map<string, number>();
  for (const s of slots) {
    const key = `${s.row}:${s.pos}`;
    pitchAt.set(key, Math.max(pitchAt.get(key) ?? docWidth, s.pitch, docWidth));
  }

  const colStartsByRow = new Map<number, number[]>();
  const rows = new Set(slots.map(s => s.row));
  for (const row of rows) {
    const starts: number[] = [];
    let acc = 0;
    for (let c = 0; c < spread; c++) {
      starts.push(acc);
      acc += pitchAt.get(`${row}:${c}`) ?? docWidth;
    }
    colStartsByRow.set(row, starts);
  }

  for (const s of slots) {
    const widthMm = pageWidthOf(docWidth, s.pageData);
    const heightMm = pageHeightOf(docHeight, s.pageData);
    const entry: RowPageEntry = {
      pageIndex: s.pageIndex,
      pageNumber: s.pageNumber,
      row: s.row,
      pos: s.pos,
      leftMm: colStartsByRow.get(s.row)![s.pos],
      topMm: 0,
      widthMm,
      heightMm,
      pageData: s.pageData,
      gridCalculator: createGridCalculator({ widthMm, heightMm, pageData: s.pageData }, docMeta),
    };
    table.set(s.pageNumber, entry);
  }
  return table;
}

/** 같은 행의 면들을 pos 오름차순으로 반환한다. */
export function rowPagesOf(table: Map<number, RowPageEntry>, ownerPageNumber: number): RowPageEntry[] {
  const owner = table.get(ownerPageNumber);
  if (!owner) return [];
  return [...table.values()]
    .filter(e => e.row === owner.row)
    .sort((a, b) => a.pos - b.pos);
}

/**
 * 행-로컬 x가 속한 면을 반환한다.
 *
 * 판정은 닫힌 구간 `[leftMm, leftMm + widthMm]`이다. 경계 x(폴드가 정확히
 * 끝나는 지점)는 **좌측 면** 소속이므로 가장 왼쪽의 일치 면을 고른다.
 */
export function pageAtRowX(rowPages: RowPageEntry[], xMm: number): RowPageEntry | null {
  for (const entry of rowPages) {
    if (xMm >= entry.leftMm - EPS && xMm <= entry.leftMm + entry.widthMm + EPS) return entry;
  }
  return null;
}

/** 사각형을 좌상단 기준으로 정규화한다(상방향/좌방향 드래그 부정합 봉쇄). */
export function normalizeRect(rect: CrossPageRect): CrossPageRect {
  const left = Math.min(rect.left, rect.left + rect.width);
  const top = Math.min(rect.top, rect.top + rect.height);
  return { left, top, width: Math.abs(rect.width), height: Math.abs(rect.height) };
}

function columnIndexAt(gc: GridCalculatorEngine, localX: number): number {
  const coords = gc.columnCoords;
  let index = 0;
  for (let i = 0; i < coords.length; i++) {
    if (localX >= coords[i].x1 - EPS) index = i;
    else break;
  }
  return index;
}

function columnCountUntil(gc: GridCalculatorEngine, localRight: number): number {
  const coords = gc.columnCoords;
  let count = 0;
  for (let i = 0; i < coords.length; i++) {
    if (coords[i].x1 < localRight - EPS) count = i + 1;
    else break;
  }
  return count;
}

function contentRight(gc: GridCalculatorEngine): number {
  const coords = gc.columnCoords;
  return coords.length > 0 ? coords[coords.length - 1].x2 : 0;
}

function lineIndexAt(gc: GridCalculatorEngine, localY: number): number {
  if (gc.lineHeight <= 0) return 0;
  return Math.max(0, Math.floor((localY - (gc.columnCoords[0]?.y1 ?? 0)) / gc.lineHeight + EPS));
}

function lineCountFor(gc: GridCalculatorEngine, rectHeightMm: number): number {
  if (gc.lineHeight <= 0) return 1;
  return Math.max(1, Math.round(rectHeightMm / gc.lineHeight));
}

function padLeftOf(frameData: FrameData): number {
  return frameData.paddingLeft ?? 0;
}

function padTopOf(frameData: FrameData): number {
  return frameData.paddingTop ?? 0;
}

/** 인코더 공통 — 선언 position을 스팬 인코딩 position('static'|'absolute')으로 정규화한다. */
function spanPositionOf(frameData: FrameData): SpanPosition {
  return (frameData.position ?? 'static') === 'absolute' ? 'absolute' : 'static';
}

/** 인코더 공통 — 소유 면 엔트리와 배치된 frameData로 SpanPlacement를 조립한다. */
function spanPlacementOf(owner: RowPageEntry, frameData: FrameData): SpanPlacement {
  return { ownerPageNumber: owner.pageNumber, ownerPageIndex: owner.pageIndex, frameData };
}

/** 인코더 공통 — 면 구간을 훑어 소유/끝 면과 각 면 로컬 좌표를 구한다. */
type SpanSpan = {
  owner: RowPageEntry;
  terminal: RowPageEntry;
  ownerLocalLeft: number;
  ownerLocalRight: number;
  terminalLocalRight: number;
  destCount: number;
  rowPages: RowPageEntry[];
  ownerIndexInRow: number;
  terminalIndexInRow: number;
};

function locateSpan(
  rowPages: RowPageEntry[],
  ownerPageNumber: number,
  leftRowMm: number,
  rightRowMm: number,
): SpanSpan | null {
  const ownerIndexInRow = rowPages.findIndex(e => e.pageNumber === ownerPageNumber);
  if (ownerIndexInRow < 0) return null;
  const owner = rowPages[ownerIndexInRow];
  const terminal = pageAtRowX(rowPages, rightRowMm);
  if (!terminal) return null;
  const terminalIndexInRow = rowPages.findIndex(e => e.pageNumber === terminal.pageNumber);
  if (terminalIndexInRow <= ownerIndexInRow) return null;
  return {
    owner,
    terminal,
    ownerLocalLeft: leftRowMm - owner.leftMm,
    ownerLocalRight: rightRowMm - owner.leftMm,
    terminalLocalRight: rightRowMm - terminal.leftMm,
    destCount: terminalIndexInRow - ownerIndexInRow,
    rowPages,
    ownerIndexInRow,
    terminalIndexInRow,
  };
}

function descriptorFor(
  span: SpanSpan,
  position: SpanPosition,
): { destWidth?: number; destWidthMm?: number } {
  if (position === 'static') {
    return { destWidth: Math.min(span.terminal.gridCalculator.columnCount, Math.max(1, columnCountUntil(span.terminal.gridCalculator, span.terminalLocalRight))) };
  }
  const gc = span.terminal.gridCalculator;
  const contentLeft = gc.columnCoords[0]?.x1 ?? 0;
  const widthMm = Math.min(gc.editableWidth, Math.max(1, span.terminalLocalRight - contentLeft));
  return { destWidthMm: widthMm };
}

/**
 * insert 드래그 사각형을 스팬 배치로 인코딩한다.
 *
 * @returns `null`이면 단일 면 내 드래그 — 호출자는 기존 일반 insert 경로를 쓴다.
 * @param template 새로 만들 프레임의 선언 데이터(스타일/패딩/자식). 절대 좌표
 *   인코딩이 프레임 자체 패딩을 빼야 하므로 필요하다.
 */
export function encodeSpanInsert(
  rowPages: RowPageEntry[],
  dragRectRowMm: CrossPageRect,
  position: SpanPosition,
  template: FrameData,
): SpanPlacement | null {
  const rect = normalizeRect(dragRectRowMm);
  const leftPage = pageAtRowX(rowPages, rect.left);
  const rightPage = pageAtRowX(rowPages, rect.left + rect.width);
  if (!leftPage || !rightPage) return null;
  if (rightPage.pageNumber === leftPage.pageNumber) return null;
  const span = locateSpan(rowPages, leftPage.pageNumber, rect.left, rect.left + rect.width);
  if (!span) return null;
  return encodeSpanGeometry(span, position, template, rect);
}

function encodeSpanGeometry(
  span: SpanSpan,
  position: SpanPosition,
  template: FrameData,
  rect: CrossPageRect,
): SpanPlacement {
  const ownerGc = span.owner.gridCalculator;
  const descriptor = { direction: 'next' as const, destCount: span.destCount, ...descriptorFor(span, position) };
  if (position === 'static') {
    const left = columnIndexAt(ownerGc, span.ownerLocalLeft);
    const top = lineIndexAt(ownerGc, rect.top - span.owner.topMm);
    const height = lineCountFor(ownerGc, rect.height);
    const frameData: FrameData = {
      ...template,
      position: 'static',
      left,
      top,
      width: ownerGc.columnCount - left,
      height,
      zIndex: Math.max(1, template.zIndex ?? 0),
      crossPage: descriptor,
    };
    return { ownerPageNumber: span.owner.pageNumber, ownerPageIndex: span.owner.pageIndex, frameData };
  }
  const left = span.ownerLocalLeft - padLeftOf(template);
  const top = rect.top - span.owner.topMm - padTopOf(template);
  // 해석기와 동일한 클램프(끝 면 content 좌측 + destWidthMm)로 폭을 산출한다 —
  // raw 드래그 끝을 쓰면 declared width와 렌더 spanWidth가 어긋난다.
  const terminalGc = span.terminal.gridCalculator;
  const terminalContentLeft = terminalGc.columnCoords[0]?.x1 ?? 0;
  const destWidthMm = descriptor.destWidthMm ?? 1;
  const endRowMm = span.terminal.leftMm + terminalContentLeft + destWidthMm;
  const width = endRowMm - (span.owner.leftMm + span.ownerLocalLeft);
  const frameData: FrameData = {
    ...template,
    position: 'absolute',
    left,
    top,
    width,
    height: rect.height,
    zIndex: Math.max(1, template.zIndex ?? 0),
    crossPage: descriptor,
  };
  return { ownerPageNumber: span.owner.pageNumber, ownerPageIndex: span.owner.pageIndex, frameData };
}

function clearSpan(frameData: FrameData): FrameData {
  if (!('crossPage' in frameData)) return frameData;
  const { crossPage: _removed, ...rest } = frameData;
  return rest;
}

/**
 * 우측 리사이즈 커밋을 인코딩한다.
 *
 * 끝점이 소유 면 안이면 descriptor를 소거하고 소유 그리드 폭으로 재인코딩한다
 * (명시적 전환). 다른 면까지 넘으면 `destCount`/`destWidth`를 갱신하고 static
 * 폭은 소유 면 풀폭을 유지한다.
 */
export function encodeSpanResizeRight(
  rowPages: RowPageEntry[],
  ownerPageNumber: number,
  frameData: FrameData,
  rightEdgeRowMm: number,
): SpanPlacement {
  const ownerIndexInRow = rowPages.findIndex(e => e.pageNumber === ownerPageNumber);
  const owner = rowPages[ownerIndexInRow] ?? rowPages[0];
  const terminal = pageAtRowX(rowPages, rightEdgeRowMm);
  const position: SpanPosition = spanPositionOf(frameData);
  const ownerLocalRight = rightEdgeRowMm - owner.leftMm;
  if (!terminal || terminal.pageNumber === owner.pageNumber) {
    return spanPlacementOf(owner, encodeSinglePageRight(owner, frameData, ownerLocalRight));
  }
  const terminalIndexInRow = rowPages.findIndex(e => e.pageNumber === terminal.pageNumber);
  const destCount = Math.max(1, terminalIndexInRow - ownerIndexInRow);
  const terminalLocalRight = rightEdgeRowMm - terminal.leftMm;
  const terminalGc = terminal.gridCalculator;
  const terminalContentLeft = terminalGc.columnCoords[0]?.x1 ?? 0;

  if (position === 'absolute') {
    // 해석기와 동일 클램프: 끝 면 content 좌측 + destWidthMm가 렌더 종점이다.
    const destWidthMm = Math.min(terminalGc.editableWidth, Math.max(1, terminalLocalRight - terminalContentLeft));
    const startLocal = padLeftOf(frameData) + frameData.left;
    const width = (terminal.leftMm - owner.leftMm) + terminalContentLeft + destWidthMm - startLocal;
    return spanPlacementOf(owner, {
      ...frameData,
      width: Math.max(1, width),
      zIndex: Math.max(1, frameData.zIndex ?? 0),
      crossPage: { direction: 'next', destCount, destWidthMm },
    });
  }

  const ownerGc = owner.gridCalculator;
  const left = Math.max(0, Math.min(ownerGc.columnCount - 1, frameData.left));
  const destWidth = Math.min(terminalGc.columnCount, Math.max(1, columnCountUntil(terminalGc, terminalLocalRight)));
  return spanPlacementOf(owner, {
    ...frameData,
    left,
    width: ownerGc.columnCount - left,
    zIndex: Math.max(1, frameData.zIndex ?? 0),
    crossPage: { direction: 'next', destCount, destWidth },
  });
}

function encodeSinglePageRight(owner: RowPageEntry, frameData: FrameData, ownerLocalRight: number): FrameData {
  const cleared = clearSpan(frameData);
  const gc = owner.gridCalculator;
  if ((frameData.position ?? 'static') === 'static') {
    const width = Math.max(1, columnCountUntil(gc, ownerLocalRight) - frameData.left);
    return { ...cleared, width };
  }
  const right = Math.max(1, ownerLocalRight - padLeftOf(frameData) - frameData.left);
  return { ...cleared, width: right };
}

/**
 * 좌측 리사이즈 커밋을 인코딩한다. 새 좌단이 다른 면이면 소유 면이 바뀐다(D-9).
 */
export function encodeSpanResizeLeft(
  rowPages: RowPageEntry[],
  ownerPageNumber: number,
  frameData: FrameData,
  leftEdgeRowMm: number,
): SpanPlacement {
  const position: SpanPosition = spanPositionOf(frameData);
  const ownerIndexInRow = rowPages.findIndex(e => e.pageNumber === ownerPageNumber);
  const owner = rowPages[ownerIndexInRow] ?? rowPages[0];
  const newOwner = pageAtRowX(rowPages, leftEdgeRowMm) ?? owner;
  const newOwnerIndex = rowPages.findIndex(e => e.pageNumber === newOwner.pageNumber);
  const oldDestCount = Math.max(0, Math.floor(frameData.crossPage?.destCount ?? 0));
  const terminalIndex = ownerIndexInRow + oldDestCount;
  const newDestCount = terminalIndex - newOwnerIndex;
  const localLeft = leftEdgeRowMm - newOwner.leftMm;
  const zIndex = Math.max(1, frameData.zIndex ?? 0);

  if (position === 'absolute') {
    const terminalEntry = rowPages[Math.min(terminalIndex, rowPages.length - 1)];
    const terminalGc = terminalEntry.gridCalculator;
    const terminalContentLeft = terminalGc.columnCoords[0]?.x1 ?? 0;
    // 비걸침: 우측 끝점 보존 — 원본 left+width(=relLeft+width)를 끝 면(구 소유 면)
    // content 좌측 기준 mm로 환산한다. descriptor가 있으면 그대로 유지한다.
    const destWidthMm = frameData.crossPage?.destWidthMm
      ?? Math.max(1, Math.min(terminalGc.editableWidth, padLeftOf(frameData) + (frameData.left ?? 0) + (frameData.width ?? 1) - terminalContentLeft));
    // 기존 우측 종점(행-로컬) — 구 소유 면 로컬이 아니라 행 좌표로 보정한다.
    const rowRight = terminalEntry.leftMm + terminalContentLeft + destWidthMm;
    const left = localLeft - padLeftOf(frameData);
    const width = Math.max(1, rowRight - (newOwner.leftMm + localLeft));
    if (newDestCount <= 0) {
      return {
        ownerPageNumber: newOwner.pageNumber,
        ownerPageIndex: newOwner.pageIndex,
        frameData: { ...clearSpan(frameData), left, width, zIndex },
      };
    }
    return {
      ownerPageNumber: newOwner.pageNumber,
      ownerPageIndex: newOwner.pageIndex,
      frameData: {
        ...frameData,
        left,
        width,
        zIndex,
        crossPage: { direction: 'next', destCount: newDestCount, destWidthMm },
      },
    };
  }

  const newOwnerGc = newOwner.gridCalculator;
  const left = Math.max(0, Math.min(newOwnerGc.columnCount - 1, columnIndexAt(newOwnerGc, localLeft)));
  const terminalEntry = rowPages[Math.min(terminalIndex, rowPages.length - 1)];
  const terminalGc = terminalEntry.gridCalculator;
  // 비걸침: 우측 끝점 보존 — 원본 단 범위(left+width)가 끝 면(구 소유 면)의 단수다.
  // descriptor가 있으면 그대로 유지한다.
  const destWidth = frameData.crossPage?.destWidth
    ?? Math.max(1, Math.min(terminalGc.columnCount, Math.floor((frameData.left ?? 0) + (frameData.width ?? 1))));
  if (newDestCount <= 0) {
    // 단일 면 축소: 구 스팬 우측 종점을 보존한다. `newOwnerGc.columnCount - left`는
    // 새 소유 면 우단까지 확장돼 좌단이 면을 넘어가는 순간 폭이 커지는 오류를
    // 낸다(B-37 — 절대 분기의 `rowRight` 보존과 대칭).
    const rightLocal = terminalGc.columnCoords[Math.max(0, destWidth - 1)]?.x2 ?? (terminalGc.columnCoords[0]?.x1 ?? 0);
    const rowRight = terminalEntry.leftMm + rightLocal;
    const width = Math.max(1, columnCountUntil(newOwnerGc, rowRight - newOwner.leftMm) - left);
    return {
      ownerPageNumber: newOwner.pageNumber,
      ownerPageIndex: newOwner.pageIndex,
      frameData: { ...clearSpan(frameData), left, width, zIndex },
    };
  }
  return {
    ownerPageNumber: newOwner.pageNumber,
    ownerPageIndex: newOwner.pageIndex,
    frameData: {
      ...frameData,
      left,
      width: newOwnerGc.columnCount - left,
      zIndex,
      crossPage: { direction: 'next', destCount: newDestCount, destWidth },
    },
  };
}

/**
 * 드롭(이동) 사각형을 인코딩한다.
 *
 * static: **단수 보존**(B-25) — 드롭 상자는 위치(좌상단 열·상단 라인)만
 * 제공하고 크기는 선언 총단수에서 온다. 렌더 mm 폭을 다시 단수로 유도하면
 * 단 너비가 다른 면들 사이에서 소유 면 풀폭 강제와 종점 커버 규칙이 맞물려
 * 왕복마다 단수가 자란다(B-24 실측: 3단 프레임 → 재걸침 3+1=4단 → 수렴
 * 4단). 소유 면 잔여 단수가 총단수를 못 담으면 잔여분이 다음 면(들)의
 * 단수로 이어지고, 한 면이면 `null`(호출자의 일반 배치/수렴 경로).
 *
 * absolute: mm 연속 좌표라 드롭 상자 폭이 곧 선언 폭이다 — raw 그대로
 * 통과한다(양변이 동일 평행이동).
 */
export function encodeSpanDrop(
  rowPages: RowPageEntry[],
  ownerPageNumber: number,
  frameData: FrameData,
  dropRectRowMm: CrossPageRect,
): SpanPlacement | null {
  const rect = normalizeRect(dropRectRowMm);
  const leftPage = pageAtRowX(rowPages, rect.left);
  if (!leftPage) return null;
  const position: SpanPosition = spanPositionOf(frameData);
  if (position === 'absolute') {
    const rightPage = pageAtRowX(rowPages, rect.left + rect.width);
    if (!rightPage) return null;
    if (rightPage.pageNumber === leftPage.pageNumber) return null;
    const rightInLeft = leftPage.leftMm + leftPage.widthMm - rect.left;
    if (rightInLeft <= 1) return null;
    const span = locateSpan(rowPages, leftPage.pageNumber, rect.left, rect.left + rect.width);
    if (!span) return null;
    return encodeSpanGeometry(span, position, frameData, rect);
  }
  const ownerIdx = rowPages.findIndex(e => e.pageNumber === leftPage.pageNumber);
  if (ownerIdx < 0 || ownerIdx >= rowPages.length - 1) return null;
  const ownerGc = leftPage.gridCalculator;
  const left = columnIndexAt(ownerGc, rect.left - leftPage.leftMm);
  let remaining = staticSpanTotalColumns(rowPages, ownerPageNumber, frameData) - (ownerGc.columnCount - left);
  if (remaining < 1) return null;
  let idx = ownerIdx + 1;
  while (idx < rowPages.length && remaining > rowPages[idx].gridCalculator.columnCount) {
    remaining -= rowPages[idx].gridCalculator.columnCount;
    idx++;
  }
  if (idx >= rowPages.length) idx = rowPages.length - 1;
  const terminalGc = rowPages[idx].gridCalculator;
  const frameDataOut: FrameData = {
    ...frameData,
    position: 'static',
    left,
    top: lineIndexAt(ownerGc, rect.top - leftPage.topMm),
    width: ownerGc.columnCount - left,
    height: lineCountFor(ownerGc, rect.height),
    zIndex: Math.max(1, frameData.zIndex ?? 0),
    crossPage: {
      direction: 'next',
      destCount: idx - ownerIdx,
      destWidth: Math.max(1, Math.min(terminalGc.columnCount, remaining)),
    },
  };
  return { ownerPageNumber: leftPage.pageNumber, ownerPageIndex: leftPage.pageIndex, frameData: frameDataOut };
}

/**
 * static 프레임의 총 단 수 — 선언 기준(B-25). 스팬이면 소유 면 잔여 단수 +
 * 체인 면들의 단수(끝 면은 destWidth), 비걸침이면 `width` 그 자체.
 * 렌더 mm 폭에서 유도하지 않는다 — 단은 단이고 렌더 폭은 렌더 폭이다.
 */
function staticSpanTotalColumns(
  rowPages: RowPageEntry[],
  ownerPageNumber: number,
  frameData: FrameData,
): number {
  const ownerIdx = rowPages.findIndex(e => e.pageNumber === ownerPageNumber);
  if (ownerIdx < 0) return 1;
  const ownerGc = rowPages[ownerIdx].gridCalculator;
  const cp = frameData.crossPage;
  if (!cp || cp.direction !== 'next') {
    return Math.max(1, Math.min(ownerGc.columnCount, Math.floor(frameData.width ?? 1)));
  }
  const left = Math.max(0, Math.min(ownerGc.columnCount - 1, Math.floor(frameData.left ?? 0)));
  let total = ownerGc.columnCount - left;
  const destCount = Math.max(0, Math.floor(cp.destCount));
  for (let k = 1; k <= destCount; k++) {
    const entry = rowPages[ownerIdx + k];
    if (!entry) break;
    total += k < destCount
      ? entry.gridCalculator.columnCount
      : Math.max(1, Math.floor(cp.destWidth ?? 1));
  }
  return total;
}

/**
 * 스팬이 단일 면으로 수렴하는 드롭의 배치 인코딩 — descriptor를 소거한다
 * (명시적 전환). 드롭 상자의 중심 면을 소유 면으로 삼는다.
 *
 * static: **총단수 보존**(B-19/B-25) — 선언 총단수를 중심 면 그리드에 그대로
 * 얹는다(면 수용량 초과분은 클램프). 렌더 mm 폭을 다시 양자화하면 면 경계
 * 패딩이 재유입되고(B-24) 단 너비가 다른 면에서 상방 드리프트한다.
 * absolute: mm 폭을 그대로 통과한다(거터 위에 있든 없든 크기 불변).
 */
export function encodeSpanCollapse(
  rowPages: RowPageEntry[],
  ownerPageNumber: number,
  frameData: FrameData,
  dropRectRowMm: CrossPageRect,
): SpanPlacement | null {
  const rect = normalizeRect(dropRectRowMm);
  const page = pageAtRowX(rowPages, rect.left + rect.width / 2);
  if (!page) return null;
  const gc = page.gridCalculator;
  const localLeft = rect.left - page.leftMm;
  const localTop = rect.top - page.topMm;
  const position: SpanPosition = spanPositionOf(frameData);
  const { crossPage: _removed, ...rest } = frameData;
  if (position === 'absolute') {
    return {
      ownerPageNumber: page.pageNumber,
      ownerPageIndex: page.pageIndex,
      frameData: {
        ...rest,
        position: 'absolute',
        left: Math.max(0, localLeft - padLeftOf(frameData)),
        top: Math.max(0, localTop - padTopOf(frameData)),
        width: Math.max(1, rect.width),
        height: Math.max(1, rect.height),
        zIndex: Math.max(1, frameData.zIndex ?? 0),
      },
    };
  }
  const left = columnIndexAt(gc, localLeft);
  const width = Math.max(1, Math.min(
    gc.columnCount - left,
    staticSpanTotalColumns(rowPages, ownerPageNumber, frameData),
  ));
  return {
    ownerPageNumber: page.pageNumber,
    ownerPageIndex: page.pageIndex,
    frameData: {
      ...rest,
      position: 'static',
      left,
      top: lineIndexAt(gc, localTop),
      width,
      height: lineCountFor(gc, rect.height),
      zIndex: Math.max(1, frameData.zIndex ?? 0),
    },
  };
}

/**
 * 속성 UI 전환 인코딩. `destCount <= 0`이면 descriptor를 소거한다.
 */
export function encodeSpanFromProperty(
  frameData: FrameData,
  destCount: number,
  destWidth?: number,
  destWidthMm?: number,
): FrameData {
  if (!Number.isFinite(destCount) || destCount <= 0) return clearSpan(frameData);
  const position: SpanPosition = spanPositionOf(frameData);
  const descriptor = position === 'static'
    ? { direction: 'next' as const, destCount: Math.floor(destCount), destWidth: destWidth ?? 1 }
    : { direction: 'next' as const, destCount: Math.floor(destCount), destWidthMm: destWidthMm ?? 1 };
  return {
    ...frameData,
    zIndex: Math.max(1, frameData.zIndex ?? 0),
    crossPage: descriptor,
  };
}

/**
 * position 전환(static ↔ absolute) 시 스팬 descriptor의 위치 전용 필드를 변환한다.
 *
 * descriptor의 폭 필드는 position별로 다르다(§4.2): `static` → `destWidth`(단 수),
 * `absolute` → `destWidthMm`(끝 면 content 좌측 기준 mm). `convertPosition`이
 * position만 바꾸고 descriptor를 그대로 두면 `resolveCrossPage`가 반대쪽 필드를
 * 읽지 못해(무시+warn) 끝 면 폭이 기본값(`columnWidth[0]`/`1`)으로 떨어지고,
 * 이후 이동 인코더가 그 오염된 폭을 재입력해 너비가 표류한다.
 *
 * 끝 면 렌더 종점(`endLocalMm`)을 보존하도록 양방향으로 변환한다 — static은
 * `columnCoords[destWidth−1].x2`, absolute는 `contentLeft + destWidthMm`가 종점이므로
 * 같은 종점을 유지하면 렌더 spanWidth가 변환 전후로 동일하다(WYSIWYG).
 *
 * @param rowPages - 소유 면이 속한 스프레드 행의 페이지 엔트리 목록
 * @param ownerPageNumber - 소유 면 페이지 번호
 * @param descriptor - 변환할 스팬 descriptor
 * @param targetPosition - 변환 목표 position (`'static'` | `'absolute'`)
 * @returns 변환된 descriptor. 대상이 아니거나(비걸침·방향 불일치) 끝 면 미발견 시 `null`.
 * @example
 * ```ts
 * // static → absolute: destWidth 3단을 끝 면 mm 폭으로 변환
 * convertSpanDescriptor(rowPages, 1, { direction: 'next', destCount: 1, destWidth: 3 }, 'absolute');
 * // → { direction: 'next', destCount: 1, destWidthMm: 120 }
 * ```
 */
export function convertSpanDescriptor(
  rowPages: RowPageEntry[],
  ownerPageNumber: number,
  descriptor: CrossPageDescriptor,
  targetPosition: SpanPosition,
): CrossPageDescriptor | null {
  if (descriptor.direction !== 'next') return null;
  const ownerIdx = rowPages.findIndex(e => e.pageNumber === ownerPageNumber);
  if (ownerIdx < 0) return null;
  const destCount = Math.max(1, Math.floor(descriptor.destCount));
  const terminal = rowPages[ownerIdx + destCount];
  if (!terminal) return null;
  const terminalGc = terminal.gridCalculator;
  const contentLeft = terminalGc.columnCoords[0]?.x1 ?? 0;

  if (targetPosition === 'absolute') {
    // static → absolute: destWidth(단) → destWidthMm(mm) — 끝 면 우측 끝 보존.
    const destWidth = Math.max(1, Math.min(terminalGc.columnCount, Math.round(descriptor.destWidth ?? 1)));
    const endLocalMm = terminalGc.columnCoords[destWidth - 1]?.x2 ?? 0;
    return { direction: 'next', destCount, destWidthMm: Math.max(1, endLocalMm - contentLeft) };
  }
  // absolute → static: destWidthMm(mm) → destWidth(단) — 같은 종점을 단 수로 환산.
  const destWidthMm = descriptor.destWidthMm ?? terminalGc.columnWidth[0];
  const destWidth = Math.max(1, columnCountUntil(terminalGc, contentLeft + destWidthMm));
  return { direction: 'next', destCount, destWidth };
}

/** 행 폭 경계 — 드래그 사각형을 행 좌우로 클램프한다. */
export function clampRectToRow(rowPages: RowPageEntry[], rect: CrossPageRect): CrossPageRect {
  if (rowPages.length === 0) return rect;
  const first = rowPages[0];
  const last = rowPages[rowPages.length - 1];
  const minX = first.leftMm;
  const maxX = last.leftMm + last.widthMm;
  const left = Math.min(Math.max(rect.left, minX), maxX);
  const right = Math.min(Math.max(rect.left + rect.width, left), maxX);
  const top = Math.min(Math.max(rect.top, first.topMm), first.topMm + first.heightMm);
  const bottom = Math.min(Math.max(rect.top + rect.height, top), first.topMm + first.heightMm);
  return { left, top, width: right - left, height: bottom - top };
}

/**
 * 걸침(move) 드래그의 행(스프레드) 경계 클램프 — 강체 이동(크기 보존) 전용.
 *
 * insert용 `clampRectToRow`는 드래그 영역이 곧 새 프레임 크기이므로 폭/높이까지
 * 행 안으로 축소한다. 반면 걸침 프레임의 **이동**은 스팬 폭/높이가 고정이므로
 * 위치(`left`/`top`)만 행 좌우·상하 경계로 밀어 넣고 크기는 보존해야 한다 —
 * 크기를 축소하면 스팬이 무너진다(계약 D-4 "걸침은 스프레드 한 줄 내에서만").
 * 크기 불변이므로 프리뷰 ≡ 커밋(C-5)이 구조적으로 유지된다.
 *
 * 경계는 페이지 **콘텐츠 영역**(페이지 패딩 제외)이다 — 페이지 그리드 좌표는
 * 이미 패딩을 포함하므로(`columnCoords[0].x1 === paddingLeft`,
 * `y1 === paddingTop`, 마지막 `x2 === width − paddingRight`) 그대로 쓴다.
 * 수직 하단은 `contentHeight`(= height − paddingTop − paddingBottom)로
 * 아래 여백(paddingBottom)을 반영한다. 물리 `widthMm`/`heightMm`를 그대로 쓰면
 * 우/하 여백까지 프레임이 넘어간다.
 *
 * 수평: `left ∈ [minX, maxX − width]` (스팬 좌우 끝이 콘텐츠 영역 밖으로 나가지 않음).
 * 수직: `top ∈ [minY, maxY − height]` (행 상하 콘텐츠 경계 — `topMm`은 항상 0).
 *
 * @param rowPages - 소유 면이 속한 스프레드 행의 페이지 엔트리 (pos 오름차순)
 * @param rect - 행-로컬 mm 드롭 사각형 (정규화된 좌상단 기준)
 * @returns left/top이 콘텐츠 영역 경계로 클램프된 사각형. width/height는 입력 그대로 보존.
 * @throws 없음 — rowPages가 비어 있으면 rect를 그대로 반환한다.
 * @example
 * ```ts
 * // 2면 스프레드(각 폭 210mm, 좌우 패딩 10mm → 콘텐츠 폭 190mm씩).
 * // 콘텐츠 우측 경계 maxX = 210 + 190 = 400mm, 스팬 폭 300mm.
 * // left는 maxX − width(= 400 − 300 = 100mm)로 클램프되어 우측 여백을 넘지 않는다.
 * clampSpanMoveToRow(rowPages, { left: 150, top: 0, width: 300, height: 40 });
 * // → { left: 100, top: 10, width: 300, height: 40 } (top도 콘텐츠 상단 paddingTop으로 클램프)
 * ```
 */
export function clampSpanMoveToRow(rowPages: RowPageEntry[], rect: CrossPageRect): CrossPageRect {
  if (rowPages.length === 0) return rect;
  const first = rowPages[0];
  const last = rowPages[rowPages.length - 1];
  const firstGc = first.gridCalculator;
  const lastGc = last.gridCalculator;
  // 콘텐츠 경계 — 페이지 그리드 좌표는 패딩을 이미 포함한다.
  const minX = first.leftMm + (firstGc.columnCoords[0]?.x1 ?? 0);
  const maxX = last.leftMm + (lastGc.columnCoords[lastGc.columnCoords.length - 1]?.x2 ?? last.widthMm);
  const minY = firstGc.columnCoords[0]?.y1 ?? 0;
  const maxY = Math.max(...rowPages.map((e) => (e.gridCalculator.columnCoords[0]?.y1 ?? 0) + e.gridCalculator.contentHeight));
  return {
    left: Math.min(Math.max(rect.left, minX), Math.max(minX, maxX - rect.width)),
    top: Math.min(Math.max(rect.top, minY), Math.max(minY, maxY - rect.height)),
    width: rect.width,
    height: rect.height,
  };
}

/** 정적 스팬의 소유 면 풀폭 종료 좌표를 반환한다(프리뷰 보조). */
export function ownerContentRight(rowPage: RowPageEntry): number {
  return rowPage.leftMm + contentRight(rowPage.gridCalculator);
}

/**
 * static 프레임이 대상 그리드에 착지할 때의 렌더 크기(mm) — 선언 단/라인 수를
 * 대상 그리드의 피치로 양자화한 값의 엔진 단일 소스 (드롭 앵커·착지 프리뷰 공유,
 * B-22). 편집 계층(`_staticLandingSize`)이 `columnCoords`를 직접 재계산하던 것을
 * 끌어올린다.
 *
 * @param gc - 대상 면 그리드
 * @param widthCols - 선언 단 수
 * @param heightLines - 선언 라인 수
 * @returns 대상 그리드에서의 렌더 `{ width, height }` (mm)
 * @throws 없음
 */
export function staticLandingSizeMm(
  gc: GridCalculatorEngine,
  widthCols: number,
  heightLines: number,
): { width: number; height: number } {
  const coords = gc.columnCoords;
  if (coords.length < 1) return { width: 0, height: 0 };
  const pitch = coords.length >= 2 ? coords[1].x1 - coords[0].x1 : coords[0].x2 - coords[0].x1;
  const gap = coords.length >= 2 ? pitch - (coords[0].x2 - coords[0].x1) : 0;
  const cols = Math.max(1, Math.floor(widthCols));
  return {
    width: Math.max(1, cols * pitch - gap),
    height: Math.max(0, Math.floor(heightLines) * gc.lineHeight - (gc.lineHeight - gc.fontSize)),
  };
}
