import { ParagraphStyle, TextStyle } from "../style";
import { FrameData } from "./frame.type";
import { StoryData } from "./thread.type";

/**
 * 페이지 로컬 사용자 가이드선 정의 (비인쇄 편집 보조 데이터).
 */
export type PageGuide = {
  /** 가이드선 고유 식별자 (편집·삭제·Undo 추적용) */
  id: string;
  /** 'x' = 세로 가이드선 (X 좌표 고정), 'y' = 가로 가이드선 (Y 좌표 고정) */
  axis: 'x' | 'y';
  /** 페이지 trim 좌상단 (0, 0) 기준 위치 (mm). 음수/초과값(도련·여백 영역) 허용 */
  offsetMm: number;
  /** 잠금 여부. true일 때만 방출 (omit-when-falsy) */
  locked?: boolean;
};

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
   * 재단 여백(bleed) — 상단. trim 밖으로 뻗쳐 인쇄하는 잉크 영역 (mm).
   *
   * - 0/생략 = bleed 없음. 직렬화에서 **omit-when-zero**.
   * - `width`/`height`(trim)·`padding`(안전 여백)과 **독립**이다.
   * - 레이아웃 좌표에 영향을 주지 않는다 — 오직 편집 표시와
   *   PDF 박스·오프셋 계산만 소비한다.
   * - 레지스트리 단위가 아니라 **면 단위** 값이다. 스프레드 내부(접힘)
   *   경계에는 0을 두는 것이 기본이고, 무선 제본(밀링+접착)용으로만
   *   내부 bleed > 0을 사용한다.
   */
  bleedTop?: number;

  /** 재단 여백 — 우측 (mm). @see bleedTop */
  bleedRight?: number;

  /** 재단 여백 — 하단 (mm). @see bleedTop */
  bleedBottom?: number;

  /** 재단 여백 — 좌측 (mm). @see bleedTop */
  bleedLeft?: number;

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

  /**
   * 페이지 기본 명명 문단 스타일 이름 (`DocumentData.styles` 참조).
   * 페이지 `textStyle`/`paragraphStyle`보다 낮은 우선순위로 fold된다. omit-when-undefined.
   */
  styleName?: string;

  /** 최상위 프레임 자식들 */
  children?: FrameData[];

  /**
   * 이 페이지에 적용된 마스터 페이지 ID (`DocumentData.masters[].id`).
   * 미지정(`undefined`)이면 마스터 없음(`[없음]`). omit-when-undefined.
   */
  masterId?: string;

  /**
   * 마스터(`masterId`)에 연결된 페이지에서 사용자가 `PageSpecDialog` 등으로
   * 여백·도련·용지 기하를 개별 수정(로컬 오버라이드)했음을 표시한다.
   *
   * - `true`인 경우 페이지 이동·삽입·삭제 시 마스터 슬롯 기하로 덮어쓰지 않고,
   *   `spreadPages >= 2`에서 좌/우 면 방향 전환 시 자신의 `(안쪽, 바깥쪽)`만 대칭 반전한다.
   * - 마스터 미연결 페이지(`masterId === undefined`)이거나 미오버라이드 상태에서는
   *   생략한다 (`omit-when-falsy`).
   */
  marginOverridden?: boolean;

  /**
   * 이 페이지에서 로컬 Override(잠금 해제 후 편집 또는 로컬 삭제)되어
   * 마스터 자동 투영에서 제외할 원본 마스터 프레임 ID 목록. omit-when-empty.
   */
  overriddenMasterFrameIds?: string[];

  /**
   * 이 페이지에서 `Detach from Parent(마스터에서 분리)`를 통해 마스터와의 연결이 완전히 끊어진
   * 원본 마스터 프레임 ID 목록.
   *
   * - `projectMasterFramesForPage`에서 `overriddenMasterFrameIds`와 동일하게 자동 투영을 억제한다.
   * - `removeMasterLocalOverrides`(마스터 로컬 수정 초기화) 실행 시에도 지워지지 않아 분리된 프레임과 마스터 원본의 중복 출현을 막는다.
   * - `applyMasterToPages`(마스터 새로 적용/해제, `clearOverrides !== false`) 시에만 초기화된다.
   * omit-when-empty.
   */
  detachedMasterFrameIds?: string[];

  /**
   * 이 페이지에서 시작하는 챕터/섹션 이름.
   * 다음 `sectionName` 지정 페이지가 나오기 전까지 후속 페이지들에 전방 상속된다.
   * 빈 문자열/미지정은 생략 (omit-when-empty).
   */
  sectionName?: string;

  /** 사용자 가이드선 목록. 비어 있거나 미사용 시 생략 (omit-when-empty). */
  guides?: PageGuide[];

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