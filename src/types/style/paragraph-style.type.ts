import type { TextStyle } from "./text-style.type";

/** 수평 정렬 방식. 'justify'는 양쪽 정렬 (신문 본문에서 주로 사용) */
export type TextAlign = 'left' | 'right' | 'center' | 'justify';

/** 수직 정렬 방식. 프레임 내에서 텍스트 콘텐츠의 수직 위치 */
export type VerticalAlign = 'top' | 'center' | 'bottom' | 'justify';

/**
 * 걸침표 (hanging punctuation) 방향별 설정.
 *
 * 필드를 생략하면 해당 방향은 OFF이다.
 *
 * @example
 * // 행말 걸침만 켜기 (표준 — 오버플로우 시에만 걸침)
 * { lineEnd: true }
 * // 행말 + 행두 걸침 모두 켜기
 * { lineEnd: true, lineStart: true }
 * // 행말 강제 걸침 — 줄 안에 들어맞아도 항상 컬럼 밖으로 걸침
 * { lineEnd: 'always' }
 */
export type HangingPunctuationConfig = {
  /**
   * 행말 걸침: 닫기 문장부호(`. , ) ] }` 등)를 줄 우측 밖으로 걸침.
   *
   * - `true` — **표준 걸침** (InDesign 걸침 '표준'/ CSS `allow-end`):
   *   부호가 다음 줄 행두로 넘어갈 위기(오버플로우)일 때만 위 줄 끝으로
   *   당겨와 걸친다. 줄 안에 들어맞으면 그대로 둔다.
   * - `'always'` — **강제 걸침** (InDesign 걸침 '강제'/ CSS `force-end`):
   *   줄 끝의 닫기 부호가 이미 컬럼 폭 안에 들어맞아도 컬럼 우측 밖으로
   *   내보내 걸친다. 나머지 글자가 정렬을 다시 채워 텍스트 가장자리를
   *   맞춘다. 블록 마지막 줄(`\n` 직전)과 텍스트 마지막 줄은 좌측 정렬
   *   대상이 아니므로 제외된다.
   */
  lineEnd?: boolean | 'always';

  /** 행두 걸침: 열기 문장부호(`( [ {` 등)가 다음 줄 시작 왼쪽 밖으로 걸침 */
  lineStart?: boolean;
};

/**
 * 행간 계산 모드.
 *
 * - `'ratio'` — `lineGap`을 fontSize 배율로 해석 (기본값, 기존 동작과 byte-identical)
 * - `'fixed'` — `lineGap`을 **고정 mm** 행 높이로 해석 (InDesign 고정 행간)
 * - `'fixed-min'` — `lineGap`을 **최소 보장 mm** 행 높이로 해석. 라인의
 *   `maxFontSize`가 고정값보다 크면 그 값(maxFontSize 자체, 배율 재적용 없음)으로 스케일업
 */
export type LineGapMode = 'ratio' | 'fixed' | 'fixed-min';

/**
 * 문단 수준의 레이아웃 속성을 정의.
 *
 * `lineGap`의 해석은 `lineGapMode`에 따른다. 기본 모드(`'ratio'`)에서는
 * `lineGap`이 `fontSize`에 대한 **배율**이며, 실제 행 높이(lineHeight)는
 * `computeLineHeightMm()`(src/engine/line-height.ts) 단일 소스로 계산된다.
 *
 * | mode | lineGap | fontSize (mm) | lineHeight (mm) | 설명 |
 * |------|---------|---------------|-----------------|------|
 * | ratio | 1.5 | 4 | 6 | 150% 행간 (배율) |
 * | fixed | 6 | 4 | 6 | 고정 6mm (fontSize 무시) |
 * | fixed-min | 5 | 4 | 5 | 최소 보장 5mm |
 * | fixed-min | 5 | 8 | 8 | 8mm 인라인 글자 → max(5, 8) 스케일업 |
 */
export type ParagraphStyle = {
  /**
   * 행간 값. `lineGapMode`에 따라 해석이 달라진다 (기본 모드 'ratio': 배율).
   *
   * 생략 시 모드별 기본값이 적용된다 — 'ratio': `DEFAULT_LINE_GAP`(1.25 배율),
   * 'fixed'/'fixed-min': `DEFAULT_LINE_GAP_FIXED`(6mm). 명시하면 항상 그 값을 유지한다.
   */
  lineGap?: number;

  /**
   * 행간 계산 모드. 기본값: `'ratio'` (생략 시 기존 동작과 byte-identical).
   *
   * 비인라인(non-inlinable) 문단 필드 — 런에 적용되지 않고 항상 문단 소속이다.
   * 그리드(static frame 그리드 좌표·`absHeight`·insert 스냅·가이드 컬럼)는
   * **문서 수준** `PageData.paragraphStyle`의 모드를 따르고, 문단 자체의
   * 텍스트 라인 높이는 문단 effective 스타일의 모드를 따른다 (기존 `lineGap`과
   * 동일한 두 층위 구조).
   *
   * @example
   * ```ts
   * // 고정 6mm 행간
   * textFrame.paragraphStyle = { lineGap: 6, lineGapMode: 'fixed' };
   * // 최소 5mm — 8mm 인라인 글자가 있는 줄만 8mm로 스케일업
   * textFrame.paragraphStyle = { lineGap: 5, lineGapMode: 'fixed-min' };
   * // lineGap 생략 — fixed 계열은 기본 6mm (DEFAULT_LINE_GAP_FIXED)
   * textFrame.paragraphStyle = { lineGapMode: 'fixed' };
   * ```
   */
  lineGapMode?: LineGapMode;

  /** 수직 정렬. 기본값: 'top' */
  verticalAlign?: VerticalAlign;

  /** 수평 정렬. 기본값: 'justify' */
  textAlign?: TextAlign;

  /**
   * 걸침표 (hanging punctuation). 기본값: false (OFF).
   *
   * - `true`: 행말 + 행두 걸침 모두 ON
   * - `HangingPunctuationConfig` 객체: 방향별 설정
   * - `false`/`undefined`: OFF — 기존 레이아웃과 byte 단위로 동일
   *
   * 걸침은 금칙(禁則) 교정에 우선한다. ON일 때 닫기 부호가 다음 줄
   * 행두에 놓일 상황에서는 금칙 push-down 대신 걸침으로 교정하고,
   * 열기 부호가 행말에 놓일 상황에서는 금칙 pull-up 대신 다음 줄
   * 행두 왼쪽 밖으로 내보낸다. 비인라인(non-inlinable) 문단 필드이므로
   * 스타일 주입 시 항상 문단 스타일로 적용된다.
   *
   * @example
   * ```ts
   * // 문단에 걸침표 전체 ON
   * textFrame.paragraphStyle = { ...textFrame.paragraphStyle, hangingPunctuation: true };
   * // 행말 걸침만 ON
   * textFrame.paragraphStyle = { hangingPunctuation: { lineEnd: true } };
   * ```
   */
  hangingPunctuation?: boolean | HangingPunctuationConfig;

  /**
   * 워드 래핑 (영문·숫자 단위 줄바꿈). 기본값: false (OFF).
   * ...
   */
  wordWrap?: boolean;

  /**
   * 문단 앞 간격 (mm, ≥ 0). 블록 첫 줄(`firstOfBlock === true`) 위에 추가된다.
   * 단, 컬럼 최상단 첫 줄(`columnLineIndex === 0`)에서는 InDesign 표준에 따라 0으로 생략된다.
   * 기본값: 0 (omit-when-undefined/zero).
   */
  spaceBefore?: number;

  /**
   * 문단 뒤 간격 (mm, ≥ 0). 블록 마지막 줄(`endOfBlock === true && !clampTruncated`) 아래에 추가된다.
   * 기본값: 0 (omit-when-undefined/zero).
   */
  spaceAfter?: number;

  /**
   * 문단 전체 좌측 들여쓰기 (mm, ≥ 0). 블록의 모든 줄 좌측 시작점을 오른쪽으로 이동한다.
   * 기본값: 0 (omit-when-undefined/zero).
   */
  leftIndent?: number;

  /**
   * 문단 전체 우측 들여쓰기 (mm, ≥ 0). 블록의 모든 줄 우측 가용 끝점을 왼쪽으로 이동한다.
   * 기본값: 0 (omit-when-undefined/zero).
   */
  rightIndent?: number;

  /**
   * 문단 첫 줄 들여쓰기/내어쓰기 (mm, 실수 — 양수: 첫 줄 들여쓰기, 음수: 내어쓰기/hanging indent).
   * 블록 첫 줄의 좌측 인셋을 `Math.max(0, (leftIndent ?? 0) + (firstLineIndent ?? 0))`로 계산한다.
   * 기본값: 0 (omit-when-undefined/zero).
   */
  firstLineIndent?: number;

  /**
   * 글머리 기호 및 번호 매기기 설정.
   * 비인라인(non-inlinable) 문단 전용 속성. 생략 시 목록 비활성 (omit-when-undefined).
   */
  listStyle?: ListStyleConfig;
};

/** 목록 마커 유형 */
export type ListMarkerType =
  | 'none'
  | 'bullet'
  | 'decimal'
  | 'lower-alpha'
  | 'upper-alpha'
  | 'lower-roman'
  | 'upper-roman';

/** left/justify 정렬 시 마커 슬롯 내 마커 정렬 */
export type ListMarkerAlign = 'left' | 'center' | 'right';

/**
 * 문단 목록(글머리 기호 / 번호 매기기) 설정.
 *
 * 생략(`undefined`) 시 목록이 비활성화되며 기존 동작과 byte-identical하다.
 */
export type ListStyleConfig = {
  /** 마커 유형 (필수) */
  type: ListMarkerType;

  /**
   * 글머리 기호 문자 (`type === 'bullet'`일 때만 유효).
   * 생략 시 기본값 `'•'` (U+2022).
   */
  bulletChar?: string;

  /**
   * 다단계 목록 들여쓰기 깊이 (0..8 정수).
   * 생략 시 `0`.
   */
  level?: number;

  /**
   * 계층형 번호 조합 여부 (`type !== 'bullet'`일 때 유효).
   * - `false` (기본값): 현재 레벨 번호만 표시 (예: `a.`)
   * - `true`: 0레벨부터 현재 레벨까지 각 레벨 번호를 `.`으로 결합 (예: `1.1.`, `1.a.`)
   */
  hierarchical?: boolean;

  /**
   * 번호 포맷 템플릿 (`type !== 'bullet'`일 때 유효).
   * `{n}` 플레이스홀더가 산출된 번호 문자열(또는 계층형 결합 문자열)로 치환된다.
   * 생략 시 기본값 `'{n}.'`.
   */
  format?: string;

  /**
   * 번호 시작값 재지정 (1 이상의 정수, `type !== 'bullet'`일 때 유효).
   * 지정된 블록에서 현재 레벨의 카운터를 `startAt`으로 리셋하고,
   * 더 깊은 하위 레벨 카운터는 모두 초기화한다.
   */
  startAt?: number;

  /**
   * 레벨당 기본 들여쓰기 및 마커 슬롯 기준 폭 (mm, >= 0).
   * 생략 시 `DEFAULT_LIST_INDENT_MM` (5mm).
   */
  indentMm?: number;

  /**
   * 마커 우측 끝과 본문 첫 글자 사이 간격 (mm, >= 0).
   * 생략 시 `DEFAULT_LIST_GAP_MM` (2mm).
   */
  gapMm?: number;

  /**
   * `textAlign`이 `'left' | 'justify'`일 때 마커 슬롯 내 마커 정렬.
   * 생략 시 `'left'`. (`'center' | 'right'` 문단 정렬에서는 무시되고 본문 앞 `gapMm`에 붙는다.)
   */
  markerAlign?: ListMarkerAlign;

  /**
   * 마커 전용 글자 스타일 오버라이드 (색상, 굵기, 폰트 등).
   * 지정하지 않은 속성은 블록 첫 글자(빈 문단이면 블록 기본 TextStyle)의 속성을 상속한다.
   */
  markerStyle?: Partial<TextStyle>;

  /**
   * 명명된 목록 시퀀스 식별자 (`DocumentData.lists[].name` 또는 임의 문자열).
   * - 생략(`undefined`): 지역 익명 목록 — 일반 문단·`bullet`·다른 목록 개입 시 리셋되며
   *   현재 프레임/스토리 범위 내에서만 번호를 매긴다 (기존 동작 byte-identical).
   * - 지정: 동일 `listName`끼리 독립 카운터를 유지하여 일반 문단 개입 시에도 리셋되지 않으며,
   *   문서 전체(페이지·비스레드 프레임 경계 포함)에서 번호를 이어간다.
   */
  listName?: string;
};
