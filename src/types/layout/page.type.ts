import { ParagraphStyle, TextStyle } from "../style";
import { FrameData } from "./frame.type";
import { StoryData } from "./thread.type";

/**
 * 문서 전체의 루트 데이터. 용지 크기, 컬럼 그리드, 기본 스타일을 정의한다.
 *
 * 렌더링 파이프라인:
 * 1. `LayoutPageElement`가 `data` setter를 통해 이 데이터를 받음
 * 2. `GridCalculator.create(this._data)`로 컬럼 좌표(`Rect[]`) 계산
 * 3. `textStyle` + `paragraphStyle`을 합쳐 `InheritStyle` 생성 후 자식에게 전파
 *
 * @example
 * const doc: PageData = {
 *   width: 257,    // A4 너비 (mm)
 *   height: 370,   // A4 높이 (mm)
 *   columns: 6,    // 6등분 컬럼
 *   gap: 3,        // 컬럼 간격 3mm
 *   paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
 *   textStyle: { fontFamily: 'Noto Sans', fontSize: 4, color: '#000' },
 *   children: [/* FrameData 배열 *\/]
 * };
 */
export type PageData = {
  /** 고유 식별자 (선택) */
  id?: string;

  /**
   * 페이지 면 번호 (1-based, 선택 필드).
   *
   * - **auto**: 미지정(`undefined`) — 저장하지 않는다. 유효 번호는 문서 배열
   *   순서로 `resolvePageEffectiveNumbers`가 유도한다.
   * - **explicit**: 지정(양의 정수) — 저장되며 공백(gap)을 만들 수 있다.
   */
  pageNumber?: number;

  /** 용지 너비. 기본값 없음 (필수) */
  width: number;

  /** 용지 높이. 기본값 없음 (필수) */
  height: number;

  /** 상단 여백. 기본값: 0 */
  paddingTop?: number;

  /** 우측 여백. 기본값: 0 */
  paddingRight?: number;

  /** 하단 여백. 기본값: 0 */
  paddingBottom?: number;

  /** 좌측 여백. 기본값: 0 */
  paddingLeft?: number;

  /**
   * 컬럼 그리드 정의.
   * - `number`: 균등 분할 컬럼 개수 (예: 6 → 용지를 6등분)
   * - `number[]`: 각 컬럼의 명시적 너비 (예: [30, 50, 30] → 3개 컬럼, 각각 30mm·50mm·30mm)
   */
  columns: number | number[];

  /**
   * 컬럼 간격.
   * - `number`: 모든 컬럼 간격 동일 (mm)
   * - `number[]`: 각 간격의 명시적 크기. 길이 = `columns - 1`
   */
  gap: number | number[];

  /** 문서 전체 기본 문단 스타일 (필수). 자식 요소에서 오버라이드 가능 */
  paragraphStyle: ParagraphStyle;

  /** 문서 전체 기본 텍스트 스타일 (필수). 자식 요소에서 오버라이드 가능 */
  textStyle: TextStyle;

  /** 최상위 프레임 자식들 */
  children?: FrameData[];

  /**
   * 텍스트 스레딩 정의 (옵셔널 — 생략 시 스레딩 미사용, 기존 동작 byte-identical).
   * thread가 story 콘텐츠의 단일 소스이며, 프레임 문단은 표시 범위만 소유한다.
   *
   * @deprecated Phase B(페이지 모델)에서 문서 계층으로 이동. 레거시 입력
   * 호환을 위해 타입에만 유지 — 엔진은 `DocumentData.stories`만 읽는다.
   * 신규 코드는 문서 데이터의 `stories`를 사용할 것.
   */
  stories?: StoryData[];
};