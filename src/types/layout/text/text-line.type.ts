import { TextInlineStyle } from "../../style";
import type { TextVariableKind } from "../master-page.type";

/**
 * 동적 텍스트 변수 토큰 구간 rect. 파트 로컬 mm 좌표.
 *
 * 가이드 표시(`visibleGuide === true`) 시 캔버스/DOM 편집기가 일반 텍스트와
 * 구분해 시각 표시(배경 틴트·점선 밑줄)를 그릴 때 소비한다. 인쇄/PDF 경로에서는
 * 사용하지 않는다.
 */
export type TextVariableRect = {
  /** 변수 토큰 종류 */
  kind: TextVariableKind;

  /** 파트 기준 좌측 x (mm) */
  x: number;

  /** 라인 top 기준 y (mm) */
  y: number;

  /** 변수 토큰 폭 (mm) */
  width: number;

  /** 변수 토큰 높이 (mm) */
  height: number;
};

/**
 * 0폭 인라인 마커(색인 마커 `^`, 텍스트 앵커 `⚓`) 위치 rect. 파트 로컬 mm 좌표.
 * 가이드 표시(`visibleGuide === true`) 시 캔버스/DOM 편집기가 인디케이터를 그릴 때 소비한다.
 */
export type TextMarkerRect = {
  kind: 'indexMarker' | 'textAnchor';
  x: number;
  y: number;
  height: number;
};

/**
 * 상호 참조 필드 토큰 구간 rect. 파트 로컬 mm 좌표.
 *
 * 가이드 표시(`visibleGuide === true`) 시 캔버스/DOM 편집기가 일반 텍스트와
 * 구분해 시각 표시(배경 틴트·점선 밑줄)를 그릴 때 소비한다. 인쇄/PDF 경로에서는
 * 사용하지 않는다.
 */
export type TextCrossReferenceRect = {
  /** 파트 기준 좌측 x (mm) */
  x: number;

  /** 라인 top 기준 y (mm) */
  y: number;

  /** 상호 참조 토큰 폭 (mm) */
  width: number;

  /** 상호 참조 토큰 높이 (mm) */
  height: number;
};

/**
 * 장식선(밑줄/취소선) 구간 rect. 파트 로컬 mm 좌표.
 *
 * `_computeDecorations()` 후처리 패스가 같은 스타일(활성 필드 + 색상)의
 * 인접 글자를 하나의 run으로 묶어 산출한다. `x`/`width`는 파트 왼쪽 끝
 * 기준, `y`/`height`는 라인 top 기준이다.
 */
export type TextDecorationRect = {
  /** 선 종류 */
  kind: 'underline' | 'breakline';

  /** 파트 기준 좌측 x (mm) */
  x: number;

  /** 라인 top 기준 y (mm) */
  y: number;

  /** 선 폭 (mm) */
  width: number;

  /** 선 두께 (mm) */
  height: number;

  /**
   * 선 색상 (CSS hex). `ColorRegistry.getCSSColor()`로 변환된 값.
   * 지정 색상이 없으면 글자 색상(`color`)을 따른다.
   */
  color: string;

  /**
   * 선 색상의 원본 이름. `ColorRegistry` 등록 CMYK 색상 이름.
   * print export(`buildTextFramePrintPostData`)가 CMYK로 재변환할 때
   * hex 역변환 없이 이 이름으로 `colorRegistry.get()`을 수행한다.
   */
  colorName: string;

  /** 선 색상 Tint 농도 (0–100, 기본 100). */
  colorTint?: number;

  /** 선 색상 오버프린트 지정. */
  colorOverprint?: boolean;
};

/**
 * `TextLayoutEngine.layoutText()`의 출력물. 텍스트 래핑 후 **한 줄**에 해당하는 데이터.
 *
 * **내부 전용 타입**: 외부에서 직접 생성하지 않는다.
 * `TextLayoutEngine`이 텍스트 래핑 과정에서 자동 생성하며,
 * `LayoutColumnElement`가 이 데이터를 소비하여 각 줄을 렌더링한다.
 *
 * 플래그 조합 예시:
 * | firstOfBlock | endOfBlock | firstOfText | endOfText | 의미 |
 * |:---:|:---:|:---:|:---:|------|
 * | ✓ | ✓ | ✓ | ✓ | 전체 텍스트가 한 줄 |
 * | ✓ | | ✓ | | 첫 블록의 첫 줄 |
 * | | ✓ | | | 어떤 블록의 마지막 줄 |
 * | ✓ | | | | 새 블록의 시작 줄 |
 * | | | | ✓ | 전체 텍스트의 마지막 줄 |
 */

export type TextWrapParts = { x1: number; x2: number; };

export type TextPartData = {
  /** 이 파트(세그먼트)에 포함된 글자 배열 (글자 단위 분리) */
  content: string[];

  /**
   * 각 글자에 적용되는 인라인 스타일.
   *
   * `content[i]`에 대응하며, 원소가 `undefined`이면 해당 글자는
   * 문단 기본 스타일을 사용한다. 런(run) 경계에서 파트가 분할되므로
   * 하나의 파트 내부에서는 일반적으로 동일한 스타일이 적용되지만,
   * 금칙 교정 등으로 런 경계를 가로지르는 파트에서는 글자별로
   * 다른 스타일이 지정될 수 있다.
   */
  inlineStyles?: (TextInlineStyle | undefined)[];

  /** 줄 시작점으로부터의 좌측 여백 (mm) - 오버랩 요소 회피용 */
  left: number;

  /** 파트의 가로 폭 (mm) - 텍스트가 배치될 수 있는 공간 */
  width: number;

  /**
   * 각 글자의 파트 내 x 오프셋 (mm, 정렬 반영).
   *
   * `TextLayoutEngine._computeCharOffsets()` 후처리 패스가 산출한다.
   * `content[i]`의 좌측 끝 x 좌표(파트 기준)가 `charOffsets[i]`에 저장된다.
   * 글자의 렌더링 폭(`genCharStyle()`의 `width`)과 무관하게,
   * `textAlign`(`left`/`right`/`center`/`justify`)에 따른 정렬 후 위치이다.
   *
   * - `left`: `charOffsets[i] = Σ charWidth[0..i-1]`
   * - `right`: `charOffsets[i] = (partWidth - Σ charWidth) + Σ charWidth[0..i-1]`
   * - `center`: `charOffsets[i] = (partWidth - Σ charWidth) / 2 + Σ charWidth[0..i-1]`
   * - `justify`: 첫 글자는 0, 마지막 글자는 `partWidth - lastCharWidth`,
   *   중간 간격은 `(partWidth - Σ charWidth) / (charCount - 1)`로 균등 분배.
   *   단, 마지막 줄(`endOfBlock`)이거나 글자가 1개이면 `left`와 동일.
   *
   * `undefined`인 경우 레거시 호환 — `LayoutColumnElement.renderText()`는
   * 기존 flexbox `justify-content` 경로로 폴백한다.
   *
   * 걸침표(hanging punctuation) 글자의 오프셋은 파트 경계 부근/밖이다:
   * 행말 걸침은 첫 부호가 `partWidth - 0.5×w` (반각 돌출 — 폭의 50%만
   * 밖으로), 이후 run은 전체 폭 스택형. 행두 걸침은 `-swidth`.
   *
   * 글자 폭에는 `letterSpacingMm`이 포함되어 있으므로(see `_charWidthMm` 호출부),
   * `charOffsets` 산출 시 letter-spacing을 별도로 더하지 않는다.
   */
  charOffsets?: number[];

  /**
   * 걸침표(hanging punctuation) 글자 마킹.
   *
   * `content[i]`에 평행한 배열(원시 content 인덱스 기준 — `inlineStyles`와
   * 동일한 인덱싱)로, 걸침 글자 위치에만 값이 있고 나머지는 `undefined`이다.
   *
   * - `'end'`: 행말 걸침 — 첫 부호가 파트 우측 경계에 폭의 50%만 걸침
   *   (`charOffsets[k] = partWidth - 0.5×w`, 이후 run은 전체 폭 스택형)
   * - `'start'`: 행두 걸침 — 파트 좌측 밖으로 걸침
   *   (`charOffsets[0] = -swidth`, 이후 글자는 0부터 시작)
   *
   * `_applyHangingPunctuation()` 후처리 패스가 채운다. 걸침 글자는
   * 정렬(align) 폭 합계에서 제외되고, 소비처(`getCharRect`,
   * `getOffsetFromPoint`, `buildTextFramePrintPostData`)는 이 마킹으로
   * 걸침 글자의 실제 폭/클릭 범위를 계산한다.
   *
  * `undefined`이거나 해당 인덱스가 `undefined`이면 걸침 아님.
  */
  hangs?: ('start' | 'end' | undefined)[];

  /**
   * 좌우 밀기 탭의 좌측 세그먼트 누적 끝 (파트 기준 mm).
   *
   * `_computeCharOffsets()`의 탭 브랜치가 기록한다 — 탭 문자 자체의
   * `charOffsets[tabIdx]`는 우측 세그먼트 시작 위치(좌표 점프 마커)이므로,
   * **탭 앞 커서 주차**(`getCharRect`/`getCursorPlacement`)는 이 값을 참조해
   * 탭 이전 텍스트의 끝에 커서를 그린다. 탭 브랜치가 실행되지 않은 파트는
   * `undefined` (비-탭 파트).
   *
   * 소비처: `getCharRect` (탭 문자의 커서 주차 rect).
   */
  tabLeftEdge?: number;

  /**
   * 장식선(밑줄/취소선) 구간 rect 목록.
   *
   * `_computeDecorations()` 후처리 패스가 채운다. 같은 스타일(활성 필드 +
   * 색상)의 인접 글자는 하나의 run으로 묶인다. `content`와 길이·순서가
   * 동기화되는 `hangs`/`inlineStyles`와 달리, 장식선은 글자와 1:1 대응이
   * 아니라 **구간** 단위이므로 별도 배열로 둔다.
   *
   * `undefined`이면 이 파트에 장식선이 없다.
   *
   * 소비처: `LayoutColumnElement.renderText()`(실제 선 div 렌더링),
   * `buildTextFramePrintPostData`(인쇄 export).
   */
  decorationRects?: TextDecorationRect[];

  /**
   * 동적 텍스트 변수 토큰 구간 rect 목록.
   *
   * `_computeVariableRects()` 후처리 패스가 채운다. 변수가 없는 파트는 `undefined`.
   */
  variableRects?: TextVariableRect[];

  /**
   * 0폭 인라인 마커(색인 마커/텍스트 앵커) 위치 rect 목록.
   */
  markerRects?: TextMarkerRect[];

  /**
   * 상호 참조 필드 토큰 구간 rect 목록.
   *
   * `_computeVariableRects()` 후처리 패스가 채운다. 상호 참조가 없는 파트는 `undefined`.
   */
  crossReferenceRects?: TextCrossReferenceRect[];
};

export type TextLineData = {
  /** 이 줄이 라인의 첫 번째 줄인지 (`\n` 직후 라인) */
  firstOfBlock?: boolean;

  /** 이 줄이 전체 텍스트의 첫 번째 줄인지 */
  firstOfText?: boolean;

  /** 이 줄이 라인의 마지막 줄인지 (`\n` 직전 라인) */
  endOfBlock?: boolean;

  /** 이 줄이 전체 텍스트의 마지막 줄인지 */
  endOfText?: boolean;

  /**
   * 이 줄이 **스레드 경계 교정 clamp**로 인위적으로 끊긴 줄인지.
   *
   * 스토리는 다음 프레임에서 계속되므로 이 줄은 블록/텍스트의 마지막 줄이
   * 아니다 — 정렬(justify)은 마지막 줄 예외를 적용하지 않고, 걸침 패스는
   * 인위적 경계에서 컬럼 밖으로 내보내지 않도록 이 줄을 스킵한다.
   * `_layoutColumnsPass`가 clamp에 닿은 줄에만 설정한다 (일반 배치에는 없음).
   */
  clampTruncated?: boolean;

  /** 이 줄을 구성하는 수평 파트(오버랩 영역 사이의 세그먼트) 목록 */
  parts: TextPartData[];

  /**
   * 이 줄의 최대 폰트 크기 (mm).
   *
   * 줄에 배치된 모든 파트의 인라인 스타일(`inlineStyles[j].fontSize`)과
   * 문단 기본 폰트 크기 중 최대값이다. 라인 높이(`lineHeight`)의 산출 근거.
   *
   * 빈 줄(cover 줄 등)이거나 인라인 스타일이 없는 줄은 문단 기본 폰트 크기와 같다.
   */
  maxFontSize?: number;

  /**
   * 이 줄의 높이 (mm).
   * ...
   */
  lineHeight?: number;

  /** 이 줄이 속한 `\n` 문단 블록 인덱스 (0 기반, 엔진 내부 파생값) */
  blockIndex?: number;

  /** 이 줄 위에 적용된 문단 앞 여백 (mm, > 0일 때만 설정 — omit-when-zero) */
  spaceBefore?: number;

  /** 이 줄 아래에 적용된 문단 뒤 여백 (mm, > 0일 때만 설정 — omit-when-zero) */
  spaceAfter?: number;

  /** 이 줄(`firstOfBlock === true`)의 글머리 기호/번호 마커 파생 데이터 (엔진 내부 파생값) */
  listMarker?: TextListMarkerData;
};

/** 엔진이 파생한 목록 마커 렌더링 데이터 (직렬화 대상 아님) */
export type TextListMarkerData = {
  /** 렌더링할 최종 마커 문자열 (예: '•', '1.', '1.2.') */
  text: string;
  /** 컬럼 좌측 끝 기준 마커 시작 x 좌표 (mm) */
  x: number;
  /** 엔진이 측정한 마커 총 폭 (mm) */
  width: number;
  /** 마커 각 글자의 소비 폭 (mm) — DOM/Canvas/PDF 글자 배치용 */
  charWidths: number[];
  /** 마커 렌더링 스타일 (color, fontSize, fontFamily, fontWeight, fontStyle 등 해석 완료) */
  style: TextInlineStyle;
};
