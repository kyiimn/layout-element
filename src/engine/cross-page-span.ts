/**
 * 다중 면 걸침 해석기 (ENGINE.md § 14.4, rev 7 연속 공간).
 *
 * 선언 descriptor(`FrameData.crossPage`)를 소유 면 기준 렌더 기하로 해석한다.
 * 순수 함수이며 입력 데이터를 변이하지 않는다 — 소거(D1~D5)는 `null` 반환으로
 * 알리고, 데이터 정리는 호출자(`DocumentEngine`)가 수행한다.
 *
 * rev 7: 콘텐츠가 볼 그리드는 **연속 공간**(스팬 콘텐츠 폭 위 균등 단 —
 * FrameEngine._spanGridOptions)이며, 해석기는 렌더 사각형·관여 면·총단수만
 * 산출한다. 면 경계 거터를 단 간격에 주입하던 복합 단(composite)은 폐지됐다
 * — 콘텐츠는 걸침 여부를 기하로 알 수 없다(C-2 기하 레벨 강화).
 *
 * 좌표 규약은 `cross-page-geometry.ts`와 동일하다: 페이지 그리드 좌표는
 * 페이지 패딩을 이미 포함하므로 면-로컬 x에 패딩을 다시 더하지 않는다.
 *
 * @file src/engine/cross-page-span.ts
 */

import type { FrameData, PageData } from "@/types";
import type { FrameEngine } from "./frame-engine";
import {
  buildRowTable,
  rowPagesOf,
  type CrossPageRect,
  type RowGutters,
  type RowPageEntry,
  type RowTableDocMeta,
} from "./cross-page-geometry";

/** 해석 결과 — 소유 면 기준 렌더 기하 + 레지스트리 메타. */
export type CrossPageResolution = {
  pageNumbers: number[];
  pageIndices: number[];
  offsets: number[];
  /** 소유 면(데이터가 사는 면) 번호·인덱스 — 회전 자동 걸침은 최좌측 교차 면과 다를 수 있다(R-2). */
  ownerPageNumber: number;
  ownerPageIndex: number;
  renderRect: CrossPageRect;
  spanWidthMm: number;
  /**
   * 정적 스팬의 총 단 수(소유 잔여 + 체인 면 단수 — 선언 기준, B-25 파생).
   * UI 속성 패널의 단수 표시 소스다 — 소유 면 쪽 `width`만 표시하면 걸쳤을 때
   * 원래 단수에서 dest 단수만큼 모자라 보인다(B-26). absolute는 mm 의미라 미정의.
   */
  totalColumns?: number;
};

/**
 * 걸친 면의 유입 레지스트리 엔트리 (§4.3) — 파생 상태, 저장 금지.
 *
 * 소비자: 정방향/역방향 오버랩(§11), 인쇄 스니펫 배치(§12), 가상화 pin(§8.4).
 */
export type CrossPageInboundEntry = {
  frameId: string;
  ownerPageNumber: number;
  /** `renderZIndex` — 선언 z에 단조 +1 반영(배경 z=0 위 배치) */
  zIndex: number;
  rotationDeg?: number;
  contentType: 'text-frame' | 'image' | 'table' | null;
  textWrapMode: 'contour' | 'bounding-box' | 'none';
  /** 이 면 로컬 mm (음수 x 허용) */
  renderRectLocal: CrossPageRect;
  /** 소유-로컬 원본 (인쇄·재인코딩 기준) */
  renderRectOwner: CrossPageRect;
  sourceFrameEngine: FrameEngine;
};

const clamp = (v: number, min: number, max: number): number => {
  return Math.min(Math.max(v, min), max);
};

const pageEntryOf = (table: Map<number, RowPageEntry>, pages: ReadonlyArray<PageData>, pageIndex: number): RowPageEntry | null => {
  const pageData = pages[pageIndex];
  if (!pageData) return null;
  const number = pageData.pageNumber ?? [...table.values()].find(e => e.pageIndex === pageIndex)?.pageNumber;
  if (number === undefined) return null;
  return table.get(number) ?? null;
};

const staticVerticalMm = (frameData: FrameData, gc: RowPageEntry['gridCalculator']): { top: number; height: number } => {
  const top = frameData.top * gc.lineHeight;
  const raw = frameData.height * gc.lineHeight - (gc.lineHeight - gc.fontSize);
  const contentHeight = gc.contentHeight;
  const height = contentHeight > 0 ? Math.min(raw, contentHeight - top) : raw;
  return { top, height: Math.max(0, height) };
};

/**
 * 선언 기하의 렌더 사각형 (편집 프리뷰 폴백용 뷰 — R1·B-35).
 *
 * descriptor 없는 단일 면 배치(리사이즈 축소·collapse)의 프리뷰 인라인 박스용
 * 렌더 공식 `(N-1)×lineHeight + fontSize`를 contentHeight로 클램프해 반환한다
 * — 커밋 렌더(`FrameEngine.absHeight`)와 동일하게 contentHeight를 클램프하므로
 * 프리뷰도 같은 자로 잘라야 프리뷰 ≡ 커밋 (C-5 WYSIWYP)이다. 클램프 공간은
 * 콘텐츠 로컬(선언 top 라인 오프셋) 기준으로 세 뷰가 동일하다.
 *
 * @param frameData - 선언 프레임 데이터 (배치 결과)
 * @param owner - 소유 면 행 엔트리 (그리드 계산기 보유)
 * @param offsetLeftMm - 소유 면 전환에 따른 행-로컬 x 오프셋 (기본 0)
 * @returns 렌더 사각형 (mm, 소유 면 로컬 + offsetLeftMm)
 * @throws 없음
 */
export function declaredRenderRectOf(frameData: FrameData, owner: RowPageEntry, offsetLeftMm = 0): CrossPageRect {
  const gc = owner.gridCalculator;
  if ((frameData.position ?? 'static') === 'absolute') {
    return {
      left: (frameData.paddingLeft ?? 0) + frameData.left + offsetLeftMm,
      top: (frameData.paddingTop ?? 0) + frameData.top,
      width: frameData.width,
      height: frameData.height,
    };
  }
  const leftIdx = Math.max(0, Math.min(gc.columnCount - 1, frameData.left));
  const x1 = gc.columnCoords[leftIdx]?.x1 ?? 0;
  const x2 = gc.columnCoords[Math.min(gc.columnCount - 1, leftIdx + frameData.width - 1)]?.x2 ?? x1;
  const y1 = gc.columnCoords[leftIdx]?.y1 ?? 0;
  const lineTop = gc.lineHeight * frameData.top;
  const rawHeight = frameData.height * gc.lineHeight - (gc.lineHeight - gc.fontSize);
  const height = gc.contentHeight > 0 ? Math.min(rawHeight, gc.contentHeight - lineTop) : rawHeight;
  return {
    left: x1 + offsetLeftMm,
    top: y1 + lineTop,
    width: x2 - x1,
    height: Math.max(0, height),
  };
}

/**
 * 스팬 선언을 해석한다.
 *
 * @param ownerPageIndex - `pages` 배열 내 소유 면 0-based 인덱스
 * @param isTopLevelOnPage - 면 직속 프레임 여부(중첩 프레임이면 D5)
 * @returns 해석 결과 또는 `null`. `null`은 (a) descriptor 없음 (b) D1~D5 소거
 *   대상이다 — 호출자는 descriptor 존재 여부로 구분한다.
 */
export function resolveCrossPage(
  docMeta: RowTableDocMeta,
  pages: ReadonlyArray<PageData>,
  ownerPageIndex: number,
  frameData: FrameData,
  isTopLevelOnPage: boolean = true,
  gutters?: RowGutters,
): CrossPageResolution | null {
  const cp = frameData.crossPage;
  if (!cp || cp.direction !== 'next') return null;
  if (!isTopLevelOnPage) return null;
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

  const ownerGutter = gutters?.cum[ownerIndexInRow] ?? 0;
  const terminalGutter = gutters?.cum[ownerIndexInRow + destCount] ?? 0;
  const spanWidthMm =
    (terminal.leftMm + terminalGutter - (owner.leftMm + ownerGutter))
    + endLocalMm - startLocalMm;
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
    offsets.push((entry.leftMm + (gutters?.cum[k] ?? 0)) - (owner.leftMm + ownerGutter));
  }

  return {
    pageNumbers,
    pageIndices,
    offsets,
    ownerPageNumber: owner.pageNumber,
    ownerPageIndex: owner.pageIndex,
    renderRect: { left: startLocalMm, top: topMm, width: spanWidthMm, height: heightMm },
    spanWidthMm,
    totalColumns,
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
