import type { TableRowHeightMode } from '../layout/table.type';

/**
 * 삽입할 요소의 타입.
 * - `'frame'`: 빈 프레임 컨테이너
 * - `'text'`: 텍스트 (내부적으로 textFrame로 변환됨)
 * - `'text-frame'`: 단락
 * - `'image'`: 이미지
 * - `'table'`: 표
 * - `'line'`: 독립 직선 (`shape: 'line'`)
 */
export type InsertType = 'frame' | 'text' | 'text-frame' | 'image' | 'table' | 'line';

/**
 * 삽입할 요소의 배치 모드.
 * - `'absolute'`: mm 좌표 기반 절대 배치
 * - `'static'`: 컬럼/라인 그리드 기반 배치
 */
export type InsertPosition = 'absolute' | 'static';

/**
 * 삽입 모드 설정.
 * 삽입 모드가 활성화되면 마우스 드래그로 새 요소를 그려서 삽입할 수 있다.
 */
export type InsertMode = {
  /** 삽입할 요소 타입 */
  type: InsertType;
  /** 배치 모드 */
  position: InsertPosition;
  /** 테이블 생성 시 행 수 (type === 'table'일 때만 사용, 기본값 3) */
  tableRows?: number;
  /** 테이블 생성 시 열 수 (type === 'table'일 때만 사용, 기본값 3) */
  tableCols?: number;
  /**
   * 테이블 생성 시 각 셀을 textFrame frame로 채울지 여부
   * (type === 'table'일 때만 사용, 기본값 true).
   * false면 빈 셀(children: [])로 생성.
   */
  tableFillCells?: boolean;
  /**
   * 테이블 생성 시 행 기본 높이 모드 (type === 'table'일 때만 사용).
   * `'at-least'`면 모든 행이 최소 높이(`height`) 이상으로 셀 콘텐츠에 맞게
   * 자동 확장된다(인디자인 "최소/At Least" 기본값). 생략 시 엔진 기본인
   * 고정 높이(exact) 행이 생성된다 — 미전달 경로는 기존 데이터와
   * byte-identical을 유지한다.
   */
  tableHeightMode?: TableRowHeightMode;
};

/**
 * 삽입 드래그 중 실시간 크기 (`insertPreview` 이벤트).
 * 지금 마우스를 놓으면 만들어질 요소의 크기이며, 커밋과 같은 계산 경로를 쓴다.
 */
export type InsertPreviewDetail =
  | {
      kind: 'rect';
      type: Exclude<InsertType, 'line'>;
      position: InsertPosition;
      /** 너비 (mm) */
      widthMm: number;
      /** 높이 (mm) */
      heightMm: number;
      /** 정적 배치의 그리드 크기 (absolute면 없음) */
      grid?: { columns: number; lines: number };
    }
  | {
      kind: 'line';
      /** 직선 길이 (mm) */
      lengthMm: number;
      /** 각도 (도, 시계 방향) */
      angleDeg: number;
    };

/**
 * 삽입 완료 이벤트의 상세 정보.
 */
export type InsertEventDetail = {
  /** 삽입된 요소의 타입 */
  type: InsertType;
  /** 삽입된 요소의 배치 모드 */
  position: InsertPosition;
  /** 삽입된 최상위 요소 (항상 frame) */
  element: HTMLElement;
  /** 삽입된 요소의 부모 컨테이너 */
  container: HTMLElement;
  /** 삽입 위치 left (static: 컬럼 인덱스, absolute: mm) */
  left: number;
  /** 삽입 위치 top (static: 라인 인덱스, absolute: mm) */
  top: number;
  /** 삽입 크기 width (static: 컬럼 개수, absolute: mm) */
  width: number;
  /** 삽입 크기 height (static: 라인 수, absolute: mm) */
  height: number;
  /** 삽입된 요소의 zIndex */
  zIndex: number;
  /** ESC로 취소되었는지 여부 */
  canceled: boolean;
};