/**
 * 다중 면 걸침(크로스 페이지) 해석기 — 순수 함수 (DOM-free).
 *
 * `docs/CROSS_PAGE_FRAME.md` rev 3의 §4(해석기) 계약을 구현한다.
 * 걸침 프레임 하나를 **소유 면 로컬 좌표계**에서 하나의 렌더 사각형으로
 * 해석하고, 소유 면 + 걸친 면들의 슬롯/오프셋/복합 단을 산출한다.
 *
 * 이 모듈은 기하·판정만 담당한다. 레지스트리 생성(§3.3)과 소유 `FrameEngine`
 * 오버라이드 주입(§6.3)은 `DocumentEngine._resolveCrossPage()`가 소비한다.
 *
 * 계약 요점:
 * - 소유 면은 항상 스팬의 최좌측으로 정규화된다 (D-2).
 * - 오프셋 표 `offset(owner→j) = Σ pages[k].width` — 행 내 페이지는 갭 없이 인접 (A7).
 * - 정적 텍스트만 복합 단(§4.4)을 산출한다. `gaps[i]`는 column i **뒤**의 갭이며
 *   세그먼트 경계에는 내부 갭 대신 거터 `Fᵢ`가 들어간다.
 * - 회전 프레임은 descriptor 없이 쿼드(§4.5)로 자동 걸침한다 — 폭 오버라이드 없음.
 *
 * @file src/engine/cross-page-span.ts
 */

import { GridCalculatorEngine } from "./grid-calculator-engine";
import { mmRectFromOriginSize } from "./types";
import type { MmRect } from "./types";
import type { FrameContentType } from "./types";
import type { DocumentData, PageData, FrameData, TextWrapMode } from "@/types";
import type { FrameEngine } from "./frame-engine";

/** 소유 면 로컬 2D 점 (mm). 회전 쿼드 정점. */
export type CrossPagePoint = {
  x: number;
  y: number;
};

/**
 * 축정렬 걸침 해석 결과 (§4.1).
 *
 * `renderRect`는 **소유 면 로컬** 좌표계다. 각 걸친 면의 로컬 좌표는
 * `left − offsets[i]`로 파생된다 (§2 오프셋 표).
 */
export type CrossPageResolution = {
  /** [소유, D₁, …, Dₙ] — 행 내 슬롯 연속. */
  pageNumbers: number[];
  /** `offset(owner→j)` (mm) — `offsets[0] === 0`. */
  offsets: number[];
  /** 소유 면 로컬 렌더 사각형 (§4.3). */
  renderRect: MmRect;
  /** 정적 텍스트 전용 복합 단 (§4.4). */
  composite?: { widths: number[]; gaps: number[] };
  /** `renderRect.width`와 동일한 스팬 전폭 (mm). */
  spanWidthMm: number;
};

/**
 * 회전 자동 걸침 해석 결과 (§8 R-1, §4.5).
 *
 * 폭 오버라이드가 없다 — 선언 사각형에 회전 변환을 적용한 쿼드가 그대로
 * 넘침을 만든다 (R-4).
 */
export type RotatedCrossPageResolution = {
  /** 교차한 면들의 슬롯 번호 (좌→우, 2개 이상). */
  pageNumbers: number[];
  /** `offset(owner→j)` (mm) — `offsets[0]`은 가장 좌측 교차 면 기준. */
  offsets: number[];
  /** 소유 면 로컬 회전 쿼드 정점 4개. */
  quad: CrossPagePoint[];
  /** 쿼드 AABB — 소유 면 로컬. */
  aabb: MmRect;
  /** 회전 전 선언 사각형 (소유 면 로컬) — 오버랩 소스 재구성 기준. */
  declaredRect: MmRect;
};

/**
 * 걸친 면의 유입 프레임 레지스트리 항목 (§3.3 — 파생·미저장).
 *
 * `DocumentEngine._resolveCrossPage()`가 매 문서 레이아웃마다 소거 후 재생성한다.
 * 포션 다각형은 없다 — 소유-로컬 렌더 사각형 + 오프셋 표로 전부 계산된다.
 */
export type CrossPageInboundEntry = {
  /** 걸침 프레임 id. */
  frameId: string;
  /** 소유 면 슬롯 번호. */
  ownerPageNumber: number;
  /** 오버랩 비교·인쇄 드로우 순서용 z-index — D-12 하한(≥ 1) 적용값. */
  zIndex: number;
  /** 회전 자동 걸침 각도 (회전 프레임만). */
  rotationDeg?: number;
  /** 콘텐츠 타입 (빈 프레임이면 null). */
  contentType: FrameContentType;
  /** 오버랩 소스 자격 — `'none'`이면 §7.2 주입에서 제외. */
  textWrapMode: TextWrapMode;
  /** 이 면(P) 로컬 mm로 환산된 렌더 사각형 — 음수 x 허용. */
  renderRectLocal: MmRect;
  /** 소유-로컬 원본 렌더 사각형 — 인쇄 배치·좌측 재인코딩 기준. */
  renderRectOwner: MmRect;
  /** 오버랩 주입·인쇄용 실제 프레임 엔진 참조. */
  sourceFrameEngine: FrameEngine;
};

/** 부동소수 비교 epsilon (mm). */
const EPS = 1e-6;

/**
 * 페이지 데이터로부터 그리드를 파생한다 — 문서 기본 스타일 병합 포함.
 *
 * `PageEngine._createGridCalculator`와 동일한 effective 스타일 병합 규칙을
 * 사용해 lineHeight/fontSize가 실제 페이지 엔진과 일치한다.
 *
 * @param docData - 문서 데이터 (문서 기본 스타일 소스)
 * @param pageData - 페이지 데이터
 * @returns 그리드 계산 엔진
 * @throws 없음
 *
 * @example
 * ```ts
 * const grid = gridOf(docData, pageData);
 * grid.columnCoords[0].x1; // 첫 단의 content 좌측(mm)
 * ```
 */
const gridOf = (docData: DocumentData, pageData: PageData): GridCalculatorEngine => {
  return GridCalculatorEngine.create(
    {
      width: pageData.width,
      height: pageData.height,
      paddingTop: pageData.paddingTop,
      paddingRight: pageData.paddingRight,
      paddingBottom: pageData.paddingBottom,
      paddingLeft: pageData.paddingLeft,
      columns: pageData.columns,
      gap: pageData.gap,
      paragraphStyle: { ...docData.paragraphStyle, ...pageData.paragraphStyle },
      textStyle: { ...docData.textStyle, ...pageData.textStyle },
      isFrame: false,
    },
    undefined,
  );
};

/**
 * 슬롯 번호 → PageData 맵을 만든다.
 *
 * @param docData - 문서 데이터
 * @returns pageNumber 키 맵 (pageNumber 미지정 페이지는 제외)
 * @throws 없음
 *
 * @example
 * ```ts
 * const byNumber = pagesByNumber(docData).get(3);
 * ```
 */
const pagesByNumber = (docData: DocumentData): Map<number, PageData> => {
  const map = new Map<number, PageData>();
  for (const p of docData.pages ?? []) {
    if (p.pageNumber !== undefined) map.set(p.pageNumber, p);
  }
  return map;
};

/**
 * 슬롯 번호의 행/열 위치를 계산한다 — `_layoutPageOrder`와 동일 공식.
 *
 * @param docData - 문서 데이터 (`pageStart`/`spreadPages`)
 * @param pageNumber - 슬롯 번호 (1 기반)
 * @returns `spread`(행 폭), `pos`(행 내 열), `row`(행 인덱스)
 * @throws 없음
 *
 * @example
 * ```ts
 * // spread 2, pageStart 'right' → 1번 슬롯은 pos 1(우측), row 0
 * rowPlacement(docData, 1); // → { spread: 2, pos: 1, row: 0 }
 * ```
 */
const rowPlacement = (
  docData: DocumentData,
  pageNumber: number,
): { spread: number; pos: number; row: number } => {
  const spread = Math.max(1, docData.spreadPages ?? 1);
  const lead = docData.pageStart === "left" ? 0 : spread - 1;
  const linear = lead + pageNumber - 1;
  return { spread, pos: linear % spread, row: Math.floor(linear / spread) };
};

/**
 * 해석 실패를 경고한다 — 데이터 거부가 아니라 일반 프레임 폴백 신호.
 *
 * @param reason - 소거 사유 코드/설명 (§4.6 D1~D5)
 * @param frameData - 문제 프레임 데이터
 * @returns 없음
 * @throws 없음
 *
 * @example
 * ```ts
 * warnInvalid('D1: destCount < 1', frameData);
 * ```
 */
const warnInvalid = (reason: string, frameData: FrameData): void => {
  if (typeof console === "undefined" || typeof console.warn !== "function") return;
  console.warn(`[cross-page] crossPage descriptor ignored — ${reason}`, {
    frameId: frameData.id,
    crossPage: frameData.crossPage,
  });
};

/**
 * 프레임 콘텐츠가 텍스트 계열인지 재귀 판정한다 (복합 단 대상 판별).
 *
 * @param children - `FrameData.children`
 * @returns 단일 텍스트 프레임/텍스트이면 true
 * @throws 없음
 *
 * @example
 * ```ts
 * isTextFrameContent({ type: 'text-frame', content: '본문' }); // true
 * isTextFrameContent({ type: 'image', url: '…' });            // false
 * ```
 */
const isTextFrameContent = (children: FrameData["children"]): boolean => {
  if (children === undefined) return false;
  if (Array.isArray(children)) {
    return children.length === 1 && isTextFrameContent(children[0]!.children);
  }
  return children.type === "text-frame" || children.type === "text";
};

/**
 * 정적 프레임의 소유-로컬 세로 범위를 계산한다 — 마지막 라인 갭 제외 공식.
 *
 * @param grid - 소유 면 그리드
 * @param top - 프레임 `top` (라인 수)
 * @param height - 프레임 `height` (라인 수)
 * @returns `{ topMm, heightMm }` (mm)
 * @throws 없음
 *
 * @example
 * ```ts
 * staticVerticalRange(grid, 0, 20); // 마지막 라인 line gap을 제외한 높이
 * ```
 */
const staticVerticalRange = (
  grid: GridCalculatorEngine,
  leftCol: number,
  top: number,
  height: number,
): { topMm: number; heightMm: number } => {
  const anchor = grid.columnCoords[leftCol] ?? grid.columnCoords[0];
  const topMm = anchor ? anchor.y1 + top * grid.lineHeight : top * grid.lineHeight;
  const rawHeight = height * grid.lineHeight - (grid.lineHeight - grid.fontSize);
  const available = grid.contentHeight - top * grid.lineHeight;
  return { topMm, heightMm: Math.max(0, Math.min(rawHeight, available)) };
};

/**
 * 선언 기하로부터 소유-로컬 사각형을 만든다 (회전 전 · 폭 오버라이드 없음).
 *
 * @param grid - 소유 면 그리드
 * @param pageData - 소유 면 데이터 (절대 좌표 padding 기준)
 * @param frameData - 프레임 데이터
 * @returns 소유-로컬 선언 사각형 또는 null(기하 무효)
 * @throws 없음
 *
 * @example
 * ```ts
 * declaredOwnerRect(grid, pageData, frameData);
 * ```
 */
const declaredOwnerRect = (
  grid: GridCalculatorEngine,
  pageData: PageData,
  frameData: FrameData,
): MmRect | null => {
  if ((frameData.position ?? "static") !== "absolute") {
    const left = frameData.left;
    const width = frameData.width;
    if (left < 0 || width < 1 || left + width > grid.columnCount) return null;
    const start = grid.columnCoords[left];
    const end = grid.columnCoords[left + width - 1];
    if (!start || !end) return null;
    const { topMm, heightMm } = staticVerticalRange(grid, left, frameData.top, frameData.height);
    return mmRectFromOriginSize(start.x1, topMm, end.x2 - start.x1, heightMm);
  }

  if (frameData.width < 0 || frameData.height < 0) return null;
  return mmRectFromOriginSize(
    (pageData.paddingLeft ?? 0) + frameData.left,
    (pageData.paddingTop ?? 0) + frameData.top,
    frameData.width,
    frameData.height,
  );
};

/**
 * 축정렬 걸침을 해석한다 (§4.2 검증 + §4.3 기하 + §4.4 복합 단).
 *
 * **호출자 계약**: 면 직속(top-level) 프레임만 전달해야 한다 — 중첩 프레임
 * 판정은 엔진 트리를 아는 `DocumentEngine`이 소유한다 (§4.2-4, D5).
 *
 * **소거(→ `null`) 조건**: §4.2 검증 1~3·5 위반, §4.3 기하 검증 실패,
 * 정적 `destWidth`/절대 `destWidthMm` 범위 외 (§4.6 D1~D2).
 *
 * @param docData - 문서 데이터 (pageStart/spreadPages/pages 포함)
 * @param ownerPageData - 소유 면(프레임이 속한 면) 데이터
 * @param frameData - 걸침 프레임 데이터 (crossPage descriptor 포함)
 * @returns 해석 성공 시 `CrossPageResolution`, 무효 시 `null`
 * @throws 없음 — 무효 조건은 모두 `null`로 수렴한다.
 *
 * @example
 * ```ts
 * // 6단 소유 면의 5·6번 단 → 우측 면 첫 2단
 * const res = resolveCrossPage(docData, ownerPage, {
 *   type: 'frame', position: 'static',
 *   left: 4, top: 0, width: 2, height: 20,
 *   crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
 * });
 * res?.pageNumbers;          // [owner, owner+1]
 * res?.composite?.widths;    // [소유 2단 폭, 거터, 끝 2단 폭] (텍스트일 때)
 * ```
 */
export const resolveCrossPage = (
  docData: DocumentData,
  ownerPageData: PageData,
  frameData: FrameData,
): CrossPageResolution | null => {
  const descriptor = frameData.crossPage;
  if (descriptor === undefined) return null;

  if (descriptor.direction !== "next") {
    warnInvalid("D1: direction must be 'next'", frameData);
    return null;
  }

  if (frameData.rotation !== undefined) {
    warnInvalid("D3: rotation set — descriptor ignored, automatic quad span applies", frameData);
    return null;
  }

  const destCount = descriptor.destCount;
  if (!Number.isFinite(destCount) || destCount < 1) {
    warnInvalid("D1: destCount must be >= 1", frameData);
    return null;
  }

  const ownerNumber = ownerPageData.pageNumber;
  if (ownerNumber === undefined) {
    warnInvalid("D1: owner page has no pageNumber", frameData);
    return null;
  }

  const { spread, pos } = rowPlacement(docData, ownerNumber);
  if (pos + destCount > spread - 1) {
    warnInvalid("D1: span crosses spread row boundary", frameData);
    return null;
  }

  const pageMap = pagesByNumber(docData);
  const pageList: PageData[] = [ownerPageData];
  for (let i = 1; i <= destCount; i++) {
    const page = pageMap.get(ownerNumber + i);
    if (page === undefined) {
      warnInvalid(`D1: destination page ${ownerNumber + i} missing (non-contiguous slots)`, frameData);
      return null;
    }
    pageList.push(page);
  }

  const grids = pageList.map((page) => gridOf(docData, page));
  const ownerGrid = grids[0]!;
  const terminalGrid = grids[grids.length - 1]!;
  const position = frameData.position ?? "static";

  const offsets: number[] = [0];
  for (let i = 1; i < pageList.length; i++) {
    offsets.push(offsets[i - 1]! + (pageList[i - 1]!.width ?? 0));
  }

  let originExtent: number;
  let terminalExtent: number;
  let renderRect: MmRect;

  if (position === "static") {
    if (
      !Number.isFinite(frameData.left)
      || !Number.isFinite(frameData.width)
      || frameData.left < 0
      || frameData.width < 1
      || frameData.left + frameData.width !== ownerGrid.columnCount
    ) {
      warnInvalid("D2: static frame must end at owner page columnCount", frameData);
      return null;
    }

    if (descriptor.destWidthMm !== undefined) {
      warnInvalid("D2: destWidthMm on a static frame is ignored", frameData);
    }

    const destWidth = descriptor.destWidth;
    if (
      destWidth === undefined
      || !Number.isFinite(destWidth)
      || destWidth < 1
      || destWidth > terminalGrid.columnCount
    ) {
      warnInvalid("D2: static destWidth out of [1, terminal columnCount]", frameData);
      return null;
    }

    const start = ownerGrid.columnCoords[frameData.left]!;
    const end = ownerGrid.columnCoords[frameData.left + frameData.width - 1]!;
    const { topMm, heightMm } = staticVerticalRange(ownerGrid, frameData.left, frameData.top, frameData.height);
    originExtent = end.x2 - start.x1;
    terminalExtent = terminalGrid.columnCoords[destWidth - 1]!.x2 - terminalGrid.columnCoords[0]!.x1;
    renderRect = mmRectFromOriginSize(start.x1, topMm, 0, heightMm);
  } else {
    if (descriptor.destWidth !== undefined) {
      warnInvalid("D2: destWidth on an absolute frame is ignored", frameData);
    }

    const destWidthMm = descriptor.destWidthMm;
    if (
      destWidthMm === undefined
      || !Number.isFinite(destWidthMm)
      || destWidthMm <= 0
      || destWidthMm > terminalGrid.editableWidth + EPS
    ) {
      warnInvalid("D2: absolute destWidthMm out of (0, terminal editableWidth]", frameData);
      return null;
    }

    if (
      !Number.isFinite(frameData.width)
      || frameData.width < 0
      || frameData.width > ownerGrid.editableWidth + EPS
      || Math.abs(frameData.left + frameData.width - ownerGrid.editableWidth) > EPS
    ) {
      warnInvalid("D2: absolute frame must end at owner page content right edge", frameData);
      return null;
    }

    originExtent = frameData.width;
    terminalExtent = destWidthMm;
    renderRect = mmRectFromOriginSize(
      (ownerPageData.paddingLeft ?? 0) + frameData.left,
      (ownerPageData.paddingTop ?? 0) + frameData.top,
      originExtent,
      frameData.height,
    );
  }

  const spanWidthMm = computeSpanWidth(pageList, grids, originExtent, terminalExtent);
  const resolvedRect = mmRectFromOriginSize(renderRect.left, renderRect.top, spanWidthMm, renderRect.height);

  const result: CrossPageResolution = {
    pageNumbers: pageList.map((page) => page.pageNumber!),
    offsets,
    renderRect: resolvedRect,
    spanWidthMm,
  };

  if (position === "static" && isTextFrameContent(frameData.children)) {
    result.composite = buildComposite(pageList, grids, descriptor.destWidth!, frameData.left, frameData.width);
  } else if (position === "absolute") {
    const textModel = absoluteTextModel(frameData.children);
    if (textModel !== null) {
      result.composite = buildAbsoluteComposite(pageList, grids, frameData.width, descriptor.destWidthMm!, textModel);
    }
  }

  return result;
};

/**
 * 스팬 전폭을 계산한다 — 소유측 + Σ(거터 + 중간 content 폭) + 끝측.
 *
 * @param pageList - 스팬에 속한 면들 (좌→우)
 * @param grids - 각 면의 그리드
 * @param originExtent - 소유 면에서의 프레임 폭
 * @param terminalExtent - 끝 면에서의 프레임 폭
 * @returns 스팬 전폭 (mm)
 * @throws 없음
 *
 * @example
 * ```ts
 * computeSpanWidth(pages, grids, 80, 40); // 거터·중간 면 폭 포함
 * ```
 */
const computeSpanWidth = (
  pageList: PageData[],
  grids: GridCalculatorEngine[],
  originExtent: number,
  terminalExtent: number,
): number => {
  let width = originExtent;
  for (let j = 0; j < pageList.length - 1; j++) {
    const gutter = (pageList[j]!.paddingRight ?? 0) + (pageList[j + 1]!.paddingLeft ?? 0);
    const destExtent = j === pageList.length - 2 ? terminalExtent : grids[j + 1]!.editableWidth;
    width += gutter + destExtent;
  }
  return width;
};

/**
 * 복합 단 배열을 만든다 (§4.4 — 정적 텍스트 전용).
 *
 * `gaps[i]`는 column i **뒤**의 갭이다 — 소비자는 `colLeftMm += widths[i] + gaps[i]`
 * 규약을 따른다. 세그먼트 경계의 내부 갭은 거터 `Fᵢ`로 대체된다.
 *
 * @param pageList - 스팬에 속한 면들 (좌→우)
 * @param grids - 각 면의 그리드
 * @param destWidth - 끝 면에서 차지할 단 수
 * @param ownerLeft - 소유 면에서 프레임이 시작하는 단 인덱스
 * @param ownerWidth - 소유 면에서 차지하는 단 수
 * @returns `{ widths, gaps }`
 * @throws 없음
 *
 * @example
 * ```ts
 * buildComposite(pages, grids, 2, 4, 2);
 * // widths.length === gaps.length + 1
 * ```
 */
const buildComposite = (
  pageList: PageData[],
  grids: GridCalculatorEngine[],
  destWidth: number,
  ownerLeft: number,
  ownerWidth: number,
): { widths: number[]; gaps: number[] } => {
  const widths: number[] = [];
  const gaps: number[] = [];

  for (let j = 0; j < pageList.length; j++) {
    const grid = grids[j]!;
    const isTerminal = j === pageList.length - 1;
    const startCol = j === 0 ? ownerLeft : 0;
    const span = j === 0 ? ownerWidth : isTerminal ? destWidth : grid.columnCount;

    for (let c = startCol; c < startCol + span; c++) {
      widths.push(grid.columnWidth[c]!);
    }
    for (let c = startCol; c < startCol + span - 1; c++) {
      gaps.push(grid.gaps[c]!);
    }
    if (!isTerminal) {
      gaps.push((pageList[j]!.paddingRight ?? 0) + (pageList[j + 1]!.paddingLeft ?? 0));
    }
  }

  return { widths, gaps };
};

/**
 * 절대 좌표 걸침 프레임의 텍스트 단 모델을 추출한다.
 *
 * `text-frame`은 선언 `column`/`gap`을, `text`는 단일 단(선언 없음)을 의미한다.
 * 텍스트가 아니면 `null` — 복합 단을 만들지 않는다.
 *
 * @param children - `FrameData.children`
 * @returns 선언 단 모델 또는 null
 * @throws 없음
 *
 * @example
 * ```ts
 * absoluteTextModel({ type: 'text-frame', content: '…', column: 2, gap: 3 });
 * // → { column: 2, gap: 3 }
 * ```
 */
const absoluteTextModel = (
  children: FrameData["children"],
): { column?: number | number[]; gap?: number | number[] } | null => {
  if (children === undefined || Array.isArray(children)) return null;
  if (children.type === "text-frame") return { column: children.column, gap: children.gap };
  if (children.type === "text") return {};
  return null;
};

/**
 * 절대 좌표 걸침의 복합 단을 만든다 (§4.4 absolute 확장).
 *
 * 각 페이지 세그먼트의 mm 폭(소유 = 선언 `width`, 중간 = `editableWidth`,
 * 끝 = `destWidthMm`)에 선언 단 모델을 **스케일 적용**해 그 구간을 정확히
 * 채우고, 세그먼트 경계에는 내부 갭 대신 거터 `Fᵢ`를 넣는다 (D-14).
 *
 * - `column` 배열: 배열 비율을 유지하며 구간 폭에 맞게 스케일.
 * - `column` 수 N: `(W − (N−1)G)/N` 균등 단.
 * - 선언 없음: 구간당 1단.
 *
 * @param pageList - 스팬에 속한 면들 (좌→우)
 * @param grids - 각 면의 그리드
 * @param ownerWidth - 소유 면에서의 프레임 폭 (mm)
 * @param destWidthMm - 끝 면에서의 프레임 폭 (mm)
 * @param model - 선언 단 모델 (`column`/`gap`)
 * @returns `{ widths, gaps }`
 * @throws 없음
 *
 * @example
 * ```ts
 * buildAbsoluteComposite(pages, grids, 40, 40, { column: 2, gap: 3 });
 * // 2면: widths 4개(18.5×4), gaps [3, 거터, 3]
 * ```
 */
const buildAbsoluteComposite = (
  pageList: PageData[],
  grids: GridCalculatorEngine[],
  ownerWidth: number,
  destWidthMm: number,
  model: { column?: number | number[]; gap?: number | number[] },
): { widths: number[]; gaps: number[] } => {
  const segmentWidths = [
    ownerWidth,
    ...grids.slice(1, -1).map((grid) => grid.editableWidth),
    destWidthMm,
  ];

  const declaredArray = Array.isArray(model.column) ? model.column : null;
  const declaredCount = declaredArray !== null
    ? declaredArray.length
    : (typeof model.column === "number" && model.column >= 1 ? Math.floor(model.column) : 1);
  const gapAt = (index: number): number => {
    if (Array.isArray(model.gap)) return model.gap[index] ?? 0;
    return model.gap ?? 0;
  };

  const widths: number[] = [];
  const gaps: number[] = [];

  for (let j = 0; j < segmentWidths.length; j++) {
    const segmentWidth = Math.max(0, segmentWidths[j]!);
    let columnWidths: number[];

    if (declaredArray !== null) {
      const interiorGaps = Math.max(0, declaredArray.length - 1);
      let gapTotal = 0;
      for (let i = 0; i < interiorGaps; i++) gapTotal += gapAt(i);
      const available = Math.max(0, segmentWidth - gapTotal);
      const declaredTotal = declaredArray.reduce((a, b) => a + b, 0);
      const scale = declaredTotal > 0 ? available / declaredTotal : 1;
      columnWidths = declaredArray.map((w) => Math.max(0, w * scale));
    } else {
      const interiorGaps = Math.max(0, declaredCount - 1);
      let gapTotal = 0;
      for (let i = 0; i < interiorGaps; i++) gapTotal += gapAt(i);
      const available = segmentWidth - gapTotal;
      if (declaredCount < 1 || available <= EPS) {
        columnWidths = [segmentWidth];
      } else {
        columnWidths = Array.from({ length: declaredCount }).map(() => available / declaredCount);
      }
    }

    for (const width of columnWidths) widths.push(width);
    for (let i = 0; i < columnWidths.length - 1; i++) gaps.push(gapAt(i));
    if (j < segmentWidths.length - 1) {
      gaps.push((pageList[j]!.paddingRight ?? 0) + (pageList[j + 1]!.paddingLeft ?? 0));
    }
  }

  return { widths, gaps };
};

/**
 * 사각형을 중심 기준으로 회전한 쿼드 정점을 반환한다 (§4.5).
 *
 * `rotationAboutCenterTransform`과 동일한 수학(`p ↦ c + R(θ)·(p − c)`)을
 * 정점 4개에 직접 적용한다.
 *
 * @param rect - 회전 전 사각형 (소유 면 로컬)
 * @param rotationDeg - 회전 각도 (도, 반시계 방향 +)
 * @returns 좌상→우상→우하→좌하 순서의 쿼드 정점
 * @throws 없음
 *
 * @example
 * ```ts
 * rotationQuadOf(mmRectFromOriginSize(10, 10, 50, 20), 30);
 * ```
 */
export const rotationQuadOf = (rect: MmRect, rotationDeg: number): CrossPagePoint[] => {
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const corners: Array<[number, number]> = [
    [rect.left, rect.top],
    [rect.right, rect.top],
    [rect.right, rect.bottom],
    [rect.left, rect.bottom],
  ];
  return corners.map(([x, y]) => {
    const dx = x - cx;
    const dy = y - cy;
    return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
  });
};

/**
 * 점 목록의 AABB를 계산한다.
 *
 * @param points - 점 목록 (최소 1개)
 * @returns AABB (`MmRect`)
 * @throws 없음
 *
 * @example
 * ```ts
 * aabbOfPoints(rotationQuadOf(rect, 45));
 * ```
 */
export const aabbOfPoints = (points: CrossPagePoint[]): MmRect => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return mmRectFromOriginSize(minX, minY, maxX - minX, maxY - minY);
};

/**
 * OBB(쿼드)와 AABB의 교차를 SAT로 판정한다 (§4.5).
 *
 * 분리축 = 면 x/y 2축 + 쿼드 로컬 x/y 2축 (총 4축). 어느 한 축에서
 * 투영 구간이 분리되면 교차하지 않는다.
 *
 * @param quad - 쿼드 정점 4개
 * @param aabb - 축정렬 사각형
 * @returns 교차하면 true (접촉 포함)
 * @throws 없음
 *
 * @example
 * ```ts
 * obbIntersectsAabb(rotationQuadOf(rect, 30), pageRect);
 * ```
 */
export const obbIntersectsAabb = (quad: CrossPagePoint[], aabb: MmRect): boolean => {
  const axes: CrossPagePoint[] = [
    { x: 1, y: 0 },
    { x: 0, y: 1 },
  ];
  for (let i = 0; i < 2; i++) {
    const edge = { x: quad[i + 1]!.x - quad[i]!.x, y: quad[i + 1]!.y - quad[i]!.y };
    const len = Math.hypot(edge.x, edge.y);
    if (len > EPS) axes.push({ x: edge.x / len, y: edge.y / len });
  }

  const aabbCorners: CrossPagePoint[] = [
    { x: aabb.left, y: aabb.top },
    { x: aabb.right, y: aabb.top },
    { x: aabb.right, y: aabb.bottom },
    { x: aabb.left, y: aabb.bottom },
  ];

  for (const axis of axes) {
    let quadMin = Infinity;
    let quadMax = -Infinity;
    for (const p of quad) {
      const proj = p.x * axis.x + p.y * axis.y;
      if (proj < quadMin) quadMin = proj;
      if (proj > quadMax) quadMax = proj;
    }
    let boxMin = Infinity;
    let boxMax = -Infinity;
    for (const p of aabbCorners) {
      const proj = p.x * axis.x + p.y * axis.y;
      if (proj < boxMin) boxMin = proj;
      if (proj > boxMax) boxMax = proj;
    }
    if (quadMax < boxMin - EPS || boxMax < quadMin - EPS) return false;
  }
  return true;
};

/**
 * 회전 프레임의 자동 걸침을 해석한다 (§8 R-1, §4.5).
 *
 * descriptor 없이 쿼드가 같은 행의 2개 이상 면과 교차하면 성공한다.
 * 폭 오버라이드가 없다 — 선언 사각형 + 회전 변환이 넘침을 만든다 (R-4).
 *
 * @param docData - 문서 데이터
 * @param ownerPageData - 선언 부모 면 데이터 (R-2 — 데이터 이동 없음)
 * @param frameData - 회전 프레임 데이터
 * @returns 교차 면/쿼드/AABB 또는 null(회전 없음·기하 무효·1면 이하)
 * @throws 없음 — 무효 조건은 모두 `null`로 수렴한다.
 *
 * @example
 * ```ts
 * const res = resolveRotatedCrossPage(docData, ownerPage, rotatedFrame);
 * res?.pageNumbers.length; // 2 이상이면 자동 걸침
 * ```
 */
export const resolveRotatedCrossPage = (
  docData: DocumentData,
  ownerPageData: PageData,
  frameData: FrameData,
): RotatedCrossPageResolution | null => {
  if (frameData.rotation === undefined) return null;

  const ownerNumber = ownerPageData.pageNumber;
  if (ownerNumber === undefined) return null;

  const ownerGrid = gridOf(docData, ownerPageData);
  const declared = declaredOwnerRect(ownerGrid, ownerPageData, frameData);
  if (declared === null) return null;

  const quad = rotationQuadOf(declared, frameData.rotation);
  const aabb = aabbOfPoints(quad);

  const { row } = rowPlacement(docData, ownerNumber);
  const rowPages: Array<{ page: PageData; pos: number }> = [];
  for (const page of docData.pages ?? []) {
    if (page.pageNumber === undefined) continue;
    const placement = rowPlacement(docData, page.pageNumber);
    if (placement.row !== row) continue;
    rowPages.push({ page, pos: placement.pos });
  }
  rowPages.sort((a, b) => a.pos - b.pos);

  const ownerIndex = rowPages.findIndex((entry) => entry.page.pageNumber === ownerNumber);
  if (ownerIndex < 0) return null;

  const originLeft = physicalLeftOf(rowPages, ownerIndex);
  const offsets = new Map<number, number>();
  for (let i = 0; i < rowPages.length; i++) {
    const page = rowPages[i]!.page;
    offsets.set(page.pageNumber!, physicalLeftOf(rowPages, i) - originLeft);
  }

  const rowHeight = Math.max(...rowPages.map((entry) => entry.page.height));
  if (aabb.top < -EPS || aabb.bottom > rowHeight + EPS) return null;

  const pageNumbers: number[] = [];
  const hitOffsets: number[] = [];
  for (const entry of rowPages) {
    const offset = offsets.get(entry.page.pageNumber!)!;
    const pageAabb = mmRectFromOriginSize(offset, 0, entry.page.width, entry.page.height);
    if (!obbIntersectsAabb(quad, pageAabb)) continue;
    pageNumbers.push(entry.page.pageNumber!);
    hitOffsets.push(offset);
  }

  if (pageNumbers.length < 2) return null;

  return { pageNumbers, offsets: hitOffsets, quad, aabb, declaredRect: declared };
};

/**
 * 행 내 i번째 페이지의 물리 좌측을 소유 면 좌상단 원점으로 계산한다.
 *
 * @param rowPages - 행 내 페이지 목록 (pos 오름차순)
 * @param index - 대상 인덱스
 * @returns 소유 면 좌측 기준 물리 x (mm, 좌측 면이면 음수)
 * @throws 없음
 *
 * @example
 * ```ts
 * physicalLeftOf(rowPages, 0);           // 첫 면 = 0
 * physicalLeftOf(rowPages, 1);           // 두 번째 면 = 첫 면 폭
 * ```
 */
const physicalLeftOf = (rowPages: Array<{ page: PageData; pos: number }>, index: number): number => {
  let left = 0;
  for (let i = 0; i < index; i++) left += rowPages[i]!.page.width;
  return left;
};
