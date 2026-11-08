/**
 * 다중 면 걸침 해석기 (CROSS_PAGE_FRAME.md §6).
 *
 * 선언 descriptor(`FrameData.crossPage`)를 소유 면 기준 렌더 기하 + 복합 단으로
 * 해석한다. 순수 함수이며 입력 데이터를 변이하지 않는다 — 소거(D1~D5)는
 * `null` 반환으로 알리고, 데이터 정리는 호출자(`DocumentEngine`)가 수행한다.
 *
 * 좌표 규약은 `cross-page-geometry.ts`와 동일하다: 페이지 그리드 좌표는
 * 페이지 패딩을 이미 포함하므로 면-로컬 x에 패딩을 다시 더하지 않는다.
 *
 * @file src/engine/cross-page-span.ts
 */

import type { FrameData, PageData } from "@/types";
import type { AbsRect } from "./types";
import type { FrameEngine } from "./frame-engine";
import {
  buildRowTable,
  pageAtRowX,
  rowPagesOf,
  type CrossPageRect,
  type RowPageEntry,
  type RowTableDocMeta,
} from "./cross-page-geometry";

/** 복합 단(패딩 차감 전 원시 폭 + 거터 포함 간격). */
export type CompositeColumns = { widths: number[]; gaps: number[] };

/** 해석 결과 — 소유 면 기준 렌더 기하 + 레지스트리 메타. */
export type CrossPageResolution = {
  pageNumbers: number[];
  pageIndices: number[];
  offsets: number[];
  /** 소유 면(데이터가 사는 면) 번호·인덱스 — 회전 자동 걸침은 최좌측 교차 면과 다를 수 있다(R-2). */
  ownerPageNumber: number;
  ownerPageIndex: number;
  renderRect: CrossPageRect;
  composite?: CompositeColumns;
  spanWidthMm: number;
  /**
   * 정적 스팬의 총 단 수(소유 잔여 + 체인 면 단수 — 선언 기준, B-25 파생).
   * UI 속성 패널의 단수 표시 소스다 — 소유 면 쪽 `width`만 표시하면 걸쳤을 때
   * 원래 단수에서 dest 단수만큼 모자라 보인다(B-26). absolute는 mm 의미라 미정의.
   */
  totalColumns?: number;
  /** 회전 자동 걸침(R4) 여부 */
  rotated: boolean;
};

/**
 * 걸친 면의 유입 레지스트리 엔트리 (§4.3) — 파생 상태, 저장 금지.
 *
 * 소비자: 정방향/역방향 오버랩(§11), 인쇄 스니펫 배치(§12), 가상화 pin(§8.4).
 */
export type CrossPageInboundEntry = {
  frameId: string;
  ownerPageNumber: number;
  /** `renderZIndex` — D-12의 `Math.max(1, …)` 반영 */
  zIndex: number;
  rotationDeg?: number;
  contentType: 'text-frame' | 'image' | 'table' | null;
  textWrapMode: 'contour' | 'frame' | 'none';
  /** 이 면 로컬 mm (음수 x 허용) */
  renderRectLocal: CrossPageRect;
  /** 소유-로컬 원본 (인쇄·재인코딩 기준) */
  renderRectOwner: CrossPageRect;
  sourceFrameEngine: FrameEngine;
};

const EPS = 1e-6;

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), max);
}

function pageEntryOf(table: Map<number, RowPageEntry>, pages: ReadonlyArray<PageData>, pageIndex: number): RowPageEntry | null {
  const pageData = pages[pageIndex];
  if (!pageData) return null;
  const number = pageData.pageNumber ?? [...table.values()].find(e => e.pageIndex === pageIndex)?.pageNumber;
  if (number === undefined) return null;
  return table.get(number) ?? null;
}

type Segment = { kind: 'col' | 'gap'; start: number; end: number };

function pageSegments(entry: RowPageEntry): Segment[] {
  const gc = entry.gridCalculator;
  const base = entry.leftMm;
  const coords = gc.columnCoords;
  const segments: Segment[] = [];
  for (let i = 0; i < coords.length; i++) {
    if (i > 0) {
      segments.push({ kind: 'gap', start: base + coords[i - 1].x2, end: base + coords[i].x1 });
    }
    segments.push({ kind: 'col', start: base + coords[i].x1, end: base + coords[i].x2 });
  }
  return segments;
}

function foldGap(leftEntry: RowPageEntry, rightEntry: RowPageEntry): Segment {
  const leftCoords = leftEntry.gridCalculator.columnCoords;
  const rightCoords = rightEntry.gridCalculator.columnCoords;
  const leftEnd = leftEntry.leftMm + (leftCoords[leftCoords.length - 1]?.x2 ?? 0);
  const rightStart = rightEntry.leftMm + (rightCoords[0]?.x1 ?? 0);
  return { kind: 'gap', start: leftEnd, end: rightStart };
}

/**
 * 스팬 구간의 원시 복합 단을 만든다(§6.3).
 *
 * 각 면의 컬럼 세그먼트와 컬럼 간 갭, 면 사이 폴드 거터를 하나의 전역 축으로
 * 펼친 뒤 스팬 구간으로 클립한다. 정적 스팬은 컬럼이 완전히 포함되어 §6.3의
 * `widths`/`F_k` 공식과 정확히 일치하고, 절대 스팬은 부분 교차 컬럼/거터가
 * 비율대로 잘린다.
 */
export function buildCompositeColumns(
  rowPages: RowPageEntry[],
  ownerIndexInRow: number,
  terminalIndexInRow: number,
  startRowMm: number,
  endRowMm: number,
): CompositeColumns {
  const segments: Segment[] = [];
  for (let k = ownerIndexInRow; k <= terminalIndexInRow; k++) {
    const entry = rowPages[k];
    if (!entry) continue;
    if (k > ownerIndexInRow) segments.push(foldGap(rowPages[k - 1], entry));
    segments.push(...pageSegments(entry));
  }

  const clipped: Segment[] = [];
  for (const seg of segments) {
    const start = Math.max(seg.start, startRowMm);
    const end = Math.min(seg.end, endRowMm);
    if (end - start <= EPS) continue;
    clipped.push({ kind: seg.kind, start, end });
  }
  while (clipped.length > 0 && clipped[0].kind === 'gap') clipped.shift();
  while (clipped.length > 0 && clipped[clipped.length - 1].kind === 'gap') clipped.pop();

  const widths: number[] = [];
  const gaps: number[] = [];
  let pendingGap = 0;
  for (const seg of clipped) {
    if (seg.kind === 'gap') {
      pendingGap += seg.end - seg.start;
      continue;
    }
    if (widths.length > 0) gaps.push(pendingGap);
    pendingGap = 0;
    widths.push(seg.end - seg.start);
  }
  while (gaps.length < widths.length - 1) gaps.push(0);
  return { widths, gaps };
}

function staticVerticalMm(frameData: FrameData, gc: RowPageEntry['gridCalculator']): { top: number; height: number } {
  const top = frameData.top * gc.lineHeight;
  const raw = frameData.height * gc.lineHeight - (gc.lineHeight - gc.fontSize);
  const contentHeight = gc.contentHeight;
  const height = contentHeight > 0 ? Math.min(raw, contentHeight - top) : raw;
  return { top, height: Math.max(0, height) };
}

function declaredRectOf(frameData: FrameData, owner: RowPageEntry): CrossPageRect {
  const gc = owner.gridCalculator;
  if ((frameData.position ?? 'static') === 'absolute') {
    return {
      left: (frameData.paddingLeft ?? 0) + frameData.left,
      top: (frameData.paddingTop ?? 0) + frameData.top,
      width: frameData.width,
      height: frameData.height,
    };
  }
  const left = clamp(Math.floor(frameData.left), 0, Math.max(0, gc.columnCount - 1));
  const x1 = gc.columnCoords[left]?.x1 ?? 0;
  const columnCount = clamp(frameData.width, 1, gc.columnCount - left);
  const x2 = gc.columnCoords[left + columnCount - 1]?.x2 ?? x1;
  const vertical = staticVerticalMm(frameData, gc);
  return { left: x1, top: (gc.columnCoords[left]?.y1 ?? 0) + vertical.top, width: x2 - x1, height: vertical.height };
}

/**
 * 회전 프레임의 자동 걸침(R4) — 선언 사각형 쿼드를 같은 행의 각 면 사각형과
 * SAT(4축)로 교차 판정한다. 폭 오버라이드 없음(R-4): 렌더 기하는 선언 사각형
 * 그대로이고 회전은 CSS가 적용한다.
 */
export function resolveRotatedCrossPage(
  docMeta: RowTableDocMeta,
  pages: ReadonlyArray<PageData>,
  ownerPageIndex: number,
  frameData: FrameData,
): CrossPageResolution | null {
  const table = buildRowTable(docMeta, pages);
  const owner = pageEntryOf(table, pages, ownerPageIndex);
  if (!owner) return null;
  const rotation = frameData.rotation ?? 0;
  if (rotation === 0) return null;
  const rect = declaredRectOf(frameData, owner);
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const rad = (-rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const quad = [
    { x: rect.left, y: rect.top },
    { x: rect.left + rect.width, y: rect.top },
    { x: rect.left + rect.width, y: rect.top + rect.height },
    { x: rect.left, y: rect.top + rect.height },
  ].map(p => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
  });

  const row = rowPagesOf(table, owner.pageNumber);
  const ownerIndexInRow = row.findIndex(e => e.pageNumber === owner.pageNumber);
  // 좌·우 양방향 교차 감지 — 회전 AABB는 소유 면을 기준으로 좌측으로도 삐져나갈 수 있다.
  const hits: number[] = [];
  for (let k = 0; k < row.length; k++) {
    if (k === ownerIndexInRow) continue;
    const entry = row[k];
    const box = {
      left: entry.leftMm - owner.leftMm,
      top: 0,
      right: entry.leftMm - owner.leftMm + entry.widthMm,
      bottom: entry.heightMm,
    };
    if (quadIntersectsBox(quad, box)) hits.push(k);
  }
  if (hits.length === 0) return null;
  const involved = [ownerIndexInRow, ...hits].sort((a, b) => a - b);
  return {
    pageNumbers: involved.map(k => row[k].pageNumber),
    pageIndices: involved.map(k => row[k].pageIndex),
    offsets: involved.map(k => row[k].leftMm - owner.leftMm),
    ownerPageNumber: owner.pageNumber,
    ownerPageIndex: owner.pageIndex,
    renderRect: rect,
    spanWidthMm: rect.width,
    rotated: true,
  };
}

type Point = { x: number; y: number };
type Box = { left: number; top: number; right: number; bottom: number };

function quadIntersectsBox(quad: Point[], box: Box): boolean {
  const boxQuad: Point[] = [
    { x: box.left, y: box.top },
    { x: box.right, y: box.top },
    { x: box.right, y: box.bottom },
    { x: box.left, y: box.bottom },
  ];
  return !hasSeparatingAxis(quad, boxQuad) && !hasSeparatingAxis(boxQuad, quad);
}

function hasSeparatingAxis(a: Point[], b: Point[]): boolean {
  for (let i = 0; i < a.length; i++) {
    const p1 = a[i];
    const p2 = a[(i + 1) % a.length];
    const axis = { x: -(p2.y - p1.y), y: p2.x - p1.x };
    const len = Math.hypot(axis.x, axis.y);
    if (len <= EPS) continue;
    const nx = axis.x / len;
    const ny = axis.y / len;
    const project = (pts: Point[]) => {
      let min = Infinity;
      let max = -Infinity;
      for (const p of pts) {
        const v = p.x * nx + p.y * ny;
        if (v < min) min = v;
        if (v > max) max = v;
      }
      return { min, max };
    };
    const pa = project(a);
    const pb = project(b);
    if (pa.max <= pb.min + EPS || pb.max <= pa.min + EPS) return true;
  }
  return false;
}

/**
 * 스팬 선언을 해석한다.
 *
 * @param ownerPageIndex - `pages` 배열 내 소유 면 0-based 인덱스
 * @param isTopLevelOnPage - 면 직속 프레임 여부(중첩 프레임이면 D5)
 * @returns 해석 결과 또는 `null`. `null`은 (a) descriptor 없음 (b) D1~D5 소거
 *   대상 (c) 회전 프레임 중 하나다 — 호출자는 descriptor 존재 여부로 구분한다.
 */
export function resolveCrossPage(
  docMeta: RowTableDocMeta,
  pages: ReadonlyArray<PageData>,
  ownerPageIndex: number,
  frameData: FrameData,
  isTopLevelOnPage: boolean = true,
): CrossPageResolution | null {
  const cp = frameData.crossPage;
  if (!cp || cp.direction !== 'next') return null;
  if (!isTopLevelOnPage) return null;
  if ((frameData.rotation ?? 0) !== 0) return null;
  if (cp.destCount < 1) return null;

  const destCount = Math.floor(cp.destCount);
  const table = buildRowTable(docMeta, pages);
  const owner = pageEntryOf(table, pages, ownerPageIndex);
  if (!owner) return null;
  const row = rowPagesOf(table, owner.pageNumber);
  const ownerIndexInRow = row.findIndex(e => e.pageNumber === owner.pageNumber);
  if (ownerIndexInRow < 0) return null;
  if (row.length - 1 - ownerIndexInRow < destCount) return null;

  const ownerGc = owner.gridCalculator;
  const terminal = row[ownerIndexInRow + destCount];
  const terminalGc = terminal.gridCalculator;
  const position = frameData.position ?? 'static';

  let startLocalMm: number;
  let endLocalMm: number;
  let topMm: number;
  let heightMm: number;
  let destWidth = 1;

  if (position === 'static') {
    if (frameData.left < 0 || frameData.left >= ownerGc.columnCount) return null;
    const left = Math.floor(frameData.left);
    destWidth = clamp(Math.round(cp.destWidth ?? 1), 1, terminalGc.columnCount);
    startLocalMm = ownerGc.columnCoords[left].x1;
    endLocalMm = terminalGc.columnCoords[destWidth - 1].x2;
    const vertical = staticVerticalMm(frameData, ownerGc);
    topMm = (ownerGc.columnCoords[left]?.y1 ?? 0) + vertical.top;
    heightMm = vertical.height;
  } else {
    startLocalMm = (frameData.paddingLeft ?? 0) + frameData.left;
    const contentLeft = terminalGc.columnCoords[0]?.x1 ?? 0;
    const widthMm = clamp(cp.destWidthMm ?? terminalGc.columnWidth[0], 1, terminalGc.editableWidth);
    endLocalMm = contentLeft + widthMm;
    topMm = (frameData.paddingTop ?? 0) + frameData.top;
    heightMm = frameData.height;
  }

  const spanWidthMm = (terminal.leftMm - owner.leftMm) + endLocalMm - startLocalMm;
  if (!(spanWidthMm > 0)) return null;

  let totalColumns: number | undefined;
  if (position === 'static') {
    const left = Math.floor(frameData.left);
    totalColumns = ownerGc.columnCount - left;
    for (let k = 1; k <= destCount; k++) {
      const entry = row[ownerIndexInRow + k];
      if (!entry) break;
      totalColumns += k < destCount ? entry.gridCalculator.columnCount : destWidth;
    }
  }

  const pageNumbers: number[] = [];
  const pageIndices: number[] = [];
  const offsets: number[] = [];
  for (let k = ownerIndexInRow; k <= ownerIndexInRow + destCount; k++) {
    const entry = row[k];
    pageNumbers.push(entry.pageNumber);
    pageIndices.push(entry.pageIndex);
    offsets.push(entry.leftMm - owner.leftMm);
  }

  return {
    pageNumbers,
    pageIndices,
    offsets,
    ownerPageNumber: owner.pageNumber,
    ownerPageIndex: owner.pageIndex,
    renderRect: { left: startLocalMm, top: topMm, width: spanWidthMm, height: heightMm },
    composite: buildCompositeColumns(
      row,
      ownerIndexInRow,
      ownerIndexInRow + destCount,
      owner.leftMm + startLocalMm,
      terminal.leftMm + endLocalMm,
    ),
    spanWidthMm,
    totalColumns,
    rotated: false,
  };
}

/** 해석 결과의 렌더 사각형을 면 k 로컬 좌표로 변환한다(레지스트리용). */
export function localRectOf(resolution: CrossPageResolution, pageOffsetMm: number): CrossPageRect {
  return {
    left: resolution.renderRect.left - pageOffsetMm,
    top: resolution.renderRect.top,
    width: resolution.renderRect.width,
    height: resolution.renderRect.height,
  };
}

/** AABB 기반 회전 소스의 대상 면 로컬 사각형. */
export function localAabbOf(aabb: AbsRect, pageOffsetMm: number): CrossPageRect {
  return { left: aabb.absLeft - pageOffsetMm, top: aabb.absTop, width: aabb.absWidth, height: aabb.absHeight };
}

/** 행-로컬 x → 해당 면 (해석기 보조). */
export function pageAtX(rowPages: RowPageEntry[], xMm: number): RowPageEntry | null {
  return pageAtRowX(rowPages, xMm);
}
