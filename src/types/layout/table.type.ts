import type { FrameData, FrameBorderStyle } from "./frame.type";

/**
 * 단일 보더 면(face)의 값.
 *
 * 테이블 그리드 위에 존재하는 독립적인 보더 단위.
 * 셀과 별개로 테이블이 관리하며, 기본값은 `{ width: 0, color: 'black', style: 'solid' }` (그리지 않음)이다.
 *
 * @example
 * // 0.1mm 검은 실선
 * { width: 0.1, color: 'black', style: 'solid' }
 */
export type BorderFace = {
  /** 두께 (mm). 0 = 그리지 않음 */
  readonly width: number;
  /** 색상 (ColorRegistry CMYK 이름) */
  readonly color: string;
  /** 스타일 */
  readonly style: FrameBorderStyle;
  /** 색상 Tint 농도 (0–100, 기본 100, omit-when-default). */
  readonly tint?: number;
  /** 색상 오버프린트 지정 (생략 시 `[Black]` 100%는 자동 오버프린트, 그 외 false; omit-when-undefined). */
  readonly overprint?: boolean;
};

/** `BorderFace`의 별칭 (Phase 0/2 계획 용어와의 타입 동등성 유지). */
export type TableBorderFace = BorderFace;

/**
 * 테이블 전체 보더 면 집합.
 *
 * - `h[line][col]`: 수평 면. `line`은 0~`rowCount` (행 사이 + 외곽). `col`은 0~`colCount-1`.
 *   배열 크기: `(rowCount + 1) × colCount`
 * - `v[row][line]`: 수직 면. `row`는 0~`rowCount-1`. `line`은 0~`colCount` (열 사이 + 외곽).
 *   배열 크기: `rowCount × (colCount + 1)`
 *
 * 3×3 테이블 예시:
 * ```
 *      col0      col1      col2
 *    ┌─────────┬─────────┬─────────┐
 * h0 │ h[0][0] │ h[0][1] │ h[0][2] │  ← 최상단 (3개)
 *    ├─────────┼─────────┼─────────┤
 * h1 │ h[1][0] │ h[1][1] │ h[1][2] │  ← 1-2행 사이
 *    ├─────────┼─────────┼─────────┤
 * h2 │ h[2][0] │ h[2][1] │ h[2][2] │  ← 2-3행 사이
 *    ├─────────┼─────────┼─────────┤
 * h3 │ h[3][0] │ h[3][1] │ h[3][2] │  ← 최하단
 *    └─────────┴─────────┴─────────┘
 *    v[0][0]   v[0][1]   v[0][2]   v[0][3]  ← 1행 (4개)
 *    v[1][0]   v[1][1]   v[1][2]   v[1][3]  ← 2행
 *    v[2][0]   v[2][1]   v[2][2]   v[2][3]  ← 3행
 * ```
 *
 * 생략 시 모든 면이 기본값 `{ width: 0, color: 'black', style: 'solid' }` (그리지 않음)이다.
 */
export type TableBorders = {
  /** 수평 면. `hFaces[line][col]`. `line`: 0~rowCount, `col`: 0~colCount-1 */
  readonly h: BorderFace[][];
  /** 수직 면. `vFaces[row][line]`. `row`: 0~rowCount-1, `line`: 0~colCount */
  readonly v: BorderFace[][];
};

/**
 * 테이블 데이터. frame의 콘텐츠 타입(`FrameData.children`에 직접 지정).
 *
 * 테이블 자체의 위치/크기/배경/외곽 테두리는 부모 frame가 정의한다.
 * 테이블은 부모 frame의 콘텐츠 영역(frame width/height - padding)을 가득 채우며,
 * 내부를 colWidths × 행 높이 그리드로 분할한다.
 *
 * 셀 내부 테두리는 `borders`에서 면(face) 단위로 관리한다.
 * 셀 자체는 테두리를 보유하지 않고, 부모 테이블의 면에 대한 getter/setter 프록시 역할만 한다.
 *
 * @example
 * // frame 안에 3컬럼 테이블, 모든 외곽 0.1mm 검은 실선
 * const frame: FrameData = {
 *   type: 'frame', left: 0, top: 0, width: 3, height: 10,
 *   children: {
 *     type: 'table',
 *     colWidths: [40, 30, 30],
 *     borders: {
 *       h: [
 *         [{ width: 0.1, color: 'black', style: 'solid' }, ...],  // h0
 *         [{ width: 0, color: 'black', style: 'solid' }, ...],    // h1 (내부, 안 그림)
 *         ...
 *       ],
 *       v: [
 *         [{ width: 0.1, color: 'black', style: 'solid' }, ...],  // v0
 *         ...
 *       ],
 *     },
 *     children: [
 *       { type: 'tr', height: 5, children: [
 *         { type: 'td', children: [{ type: 'frame', ... }] },
 *       ]},
 *     ],
 *   },
 * };
 */
export type TableRowHeightMode = 'exact' | 'at-least';

export type TableRowBreakBefore = 'auto' | 'frame';

export type TableRowSizingMode = 'fit-frame' | 'natural';

export type TableData = {
  /** 타입 식별자 (리터럴) */
  type: 'table';

  /** 고유 식별자 (선택) */
  id?: string;

  /**
   * 컬럼별 너비(mm).
   * - `number` = 모든 컬럼 동일 너비
   * - `number[]` = 컬럼별 개별 너비. 합이 부모 frame 콘텐츠 폭과 일치 권장.
   * - 누락 시 콘텐츠 폭을 컬럼 수로 균등 분할.
   * @unit mm
   */
  colWidths?: number | number[];

  /**
   * 테이블 전체 보더 면 집합.
   * 생략 시 모든 면이 기본값(그리지 않음)이다.
   */
  borders?: TableBorders;

  /**
   * 행 높이 결정 방식.
   * - `'fit-frame'` (기본/생략): 기존 CTS 동작 — 행 높이 합을 부모 프레임 contentHeight에 정규화
   * - `'natural'`: 각 행의 height/heightMode(at-least)에 따라 자연 높이 합산
   * omit-when-default (`'fit-frame'`/생략 시 키 미방출).
   */
  rowSizing?: TableRowSizingMode;

  /**
   * 다중 페이지 분할 시 매 프레임 상단에 반복할 머리글 행 수 (0 이상 정수).
   * omit-when-zero.
   */
  headerRowCount?: number;

  /**
   * 다중 페이지 분할 시 매 프레임 하단에 반복할 바닥글 행 수 (0 이상 정수).
   * omit-when-zero.
   */
  footerRowCount?: number;

  /** 행 데이터 (자식). 기존 명명 규칙에 따라 `children` 사용 */
  children?: TableRowData[];
};

/**
 * 테이블 행 데이터.
 *
 * @example
 * { type: 'tr', height: 10, children: [cell1, cell2, cell3] }
 */
export type TableRowData = {
  /** 타입 식별자 (리터럴) */
  type: 'tr';

  /** 고유 식별자 (선택) */
  id?: string;

  /**
   * 행 높이 (고정 높이 또는 `heightMode === 'at-least'`일 때 최소 높이).
   * @unit mm
   */
  height: number;

  /**
   * 행 높이 모드.
   * - `'exact'` (기본/생략): 고정 높이 (초과 콘텐츠는 overset)
   * - `'at-least'`: `height`를 최소 높이로 삼아 셀 내용에 맞춰 자동 확장
   * omit-when-exact.
   */
  heightMode?: TableRowHeightMode;

  /**
   * `heightMode === 'at-least'`일 때 최대 행 높이(mm).
   * 생략 또는 0 이하이면 무제한.
   * @unit mm
   */
  maxHeight?: number;

  /**
   * true이면 다음 행과 같은 프레임에 유지 (분할 방지).
   * omit-when-false.
   */
  keepWithNext?: boolean;

  /**
   * `'frame'`이면 이 행 앞에서 강제 다음 프레임 분할.
   * omit-when-auto.
   */
  breakBefore?: TableRowBreakBefore;

  /** 셀 데이터 (자식) */
  children: TableCellData[];
};

/**
 * 테이블 셀 데이터.
 *
 * 각 셀은 frame들을 자식으로 가지며(textFrame/image/nested-table은 항상 frame로 감싸임),
 * 자체 GridCalculator(columns=1)를 보유하여 cell 내부를 frame 배치 컨텍스트로 동작시킨다.
 *
 * 셀 자체는 테두리를 보유하지 않는다. 테두리는 부모 테이블의 `borders` 면에서 관리되며,
 * 셀의 border getter/setter는 부모 테이블 면에 대한 프록시 역할만 한다.
 * 병합 셀의 border getter는 여러 면을 조회하며, 값이 섞여 있으면 `undefined`를 반환한다.
 *
 * @example
 * {
 *   type: 'td',
 *   colspan: 2,
 *   backgroundColor: 'lightgray',
 *   diagonals: ['tl-br'],
 *   children: [{ type: 'frame', ... }],
 * }
 */
export type TableCellData = {
  /** 타입 식별자 (리터럴) */
  type: 'td';

  /** 고유 식별자 (선택) */
  id?: string;

  /** 열 병합. 기본 1 */
  colspan?: number;

  /** 행 병합. 기본 1 */
  rowspan?: number;

  /**
   * 배경색. ColorRegistry에 등록된 CMYK 색상 이름 사용.
   * `ColorRegistry.getCSSColor()` 가 `#RRGGBB` hex로 변환.
   */
  backgroundColor?: string;

  /** 배경색 Tint 농도 (0–100, 기본 100, omit-when-default). */
  backgroundTint?: number;

  /** 배경색 오버프린트 지정 (생략 시 `[Black]` 100%는 자동 오버프린트, 그 외 false; omit-when-undefined). */
  backgroundOverprint?: boolean;

  /** 배경색 투명도 (0~1). 생략 시 1(불투명) */
  backgroundOpacity?: number;

  /**
   * 대각선. 셀 내부에 그려진다 (보더 공유 대상 아님).
   * - `'tl-br'`: 좌상→우하
   * - `'tr-bl'`: 우상→좌하
   * 복수 지정 가능 (X 표시).
   */
  diagonals?: Array<'tl-br' | 'tr-bl'>;

  /** 대각선 두께. @unit mm. 생략 시 0.1mm */
  diagonalWidth?: number;

  /** 대각선 색상. ColorRegistry CMYK 색상 이름. `undefined`면 대각선을 그리지 않음 */
  diagonalColor?: string;

  /** 대각선 색상 Tint 농도 (0–100, 기본 100, omit-when-default). */
  diagonalTint?: number;

  /** 대각선 색상 오버프린트 지정 (생략 시 `[Black]` 100%는 자동 오버프린트, 그 외 false; omit-when-undefined). */
  diagonalOverprint?: boolean;

  /** 셀 내부 상단 여백 (mm) */
  paddingTop?: number;

  /** 셀 내부 우측 여백 (mm) */
  paddingRight?: number;

  /** 셀 내부 하단 여백 (mm) */
  paddingBottom?: number;

  /** 셀 내부 좌측 여백 (mm) */
  paddingLeft?: number;

  /** 셀 내용. FrameData[]만 허용 — textFrame/image/table은 항상 frame로 감싸임 */
  children: FrameData[];
};