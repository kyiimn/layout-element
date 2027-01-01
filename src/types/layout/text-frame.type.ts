import { ParagraphStyle, TextStyle } from "../style";
import type { FrameBorderStyle } from "./frame.type";
import { TextInlineData } from "./text/text-inline.type";

/**
 * 다단 텍스트 프레임의 단 사이 세로 구분선(Column Rule) 설정.
 */
export type TextFrameColumnRule = {
  /** 구분선 두께 (mm). 0 이하이면 비표시 */
  width: number;
  /** 구분선 색상 (`ColorRegistry` CMYK 키 이름) */
  color: string;
  /** 선 스타일. 기본값 `'solid'` */
  style?: FrameBorderStyle;
  /** 상단 인셋 오프셋 (mm, 양수면 위에서 안쪽으로 축소). 기본값 0 */
  insetTop?: number;
  /** 하단 인셋 오프셋 (mm, 양수면 아래에서 안쪽으로 축소). 기본값 0 */
  insetBottom?: number;
  /** 구분선 색상 Tint 농도 (0–100, 기본 100, omit-when-default). */
  tint?: number;
  /** 구분선 색상 오버프린트 지정 (생략 시 `[Black]` 100%는 자동 오버프린트, 그 외 false; omit-when-undefined). */
  overprint?: boolean;
};

/**
 * `\n`으로 구분된 개별 문단 블록(0 기반 blockIdx)의 스타일 데이터.
 *
 * `TextFrameData.paragraphs[blockIdx]` 또는 `StoryData.paragraphs[blockIdx]`에 위치하며,
 * 프레임 기본 스타일(`TextFrameData.styleName`/`paragraphStyle`/`textStyle`) 위에 덮어쓴다.
 * 모든 필드가 비어 있는 엔트리는 `{}`로 표현되고, 배열의 후행 `{}`는 제거되며,
 * 유효 엔트리가 하나도 없으면 `paragraphs` 배열 자체를 생략(undefined)한다.
 */
export type ParagraphBlockStyle = {
  /** 이 문단 블록이 참조하는 명명 문단 스타일 이름 (`type !== 'character'`). omit-when-undefined */
  styleName?: string;
  /** 이 문단 블록의 문단 속성 로컬 오버라이드 (`verticalAlign` 제외). omit-when-empty */
  paragraphStyle?: Partial<ParagraphStyle>;
  /** 이 문단 블록의 기본 글자 속성 로컬 오버라이드. omit-when-empty */
  textStyle?: Partial<TextStyle>;
};

/**
 * 다중 컬럼 텍스트 영역 데이터. 텍스트 래핑, 인라인 런 스타일링을 지원한다.
 *
 * `TextFrameEngine.layoutStructure()` + `layoutText()`이 텍스트를 래핑하여 `TextLineData[]`로 변환하고,
 * `LayoutColumnElement`가 이를 렌더링한다.
 *
 * `content` 필드는 두 가지 형태를 지원:
 * 1. `"단순 문자열"` → 전체에 동일 스타일 적용
 * 2. `["문자열", TextInlineData, ...]` → 하나의 연속 텍스트 흐름에서 구간별 개별 스타일
 *
 * @example
 * // 단순 문자열
 * { type: 'text-frame', content: "모든 텍스트에 동일한 스타일" }
 *
 * @example
 * // 인라인 런 스타일
 * {
 *   type: 'text-frame',
 *   content: [
 *     "기본 스타일 텍스트 ",
 *     { content: "굵은 텍스트", textInlineStyle: { fontWeight: 700 } },
 *     " 다시 기본 스타일"
 *   ]
 * }
 */

/**
 * textFrame가 다른 요소의 overlay(텍스트 회피) 대상이 될지 제어한다.
 *
 * `ImageData.textWrapMode`와 대칭 구조이지만, textFrame는 텍스트 영역이므로
 * 이미지의 `'contour'` 모드(투명 픽셀 경로 추종)는 적용하지 않는다.
 *
 * - `'frame'`: (기본값) textFrame를 감싼 프레임가 다른 textFrame의 텍스트 회피 대상이 된다.
 * - `'none'`: textFrame를 감싼 프레임가 다른 textFrame의 텍스트 회피 대상에서 제외된다.
 *   본문과 시각적으로 겹치되 텍스트가 회피하지 않아야 하는 영역에 사용한다.
 */
export type TextFrameWrapMode = 'bounding-box' | 'none';

export type TextFrameData = {
  /** 타입 식별자 (리터럴) */
  type: 'text-frame';

  /** 고유 식별자 */
  id?: string;

  /**
   * 하위 컬럼 그리드 정의. `PageData.columns`와 동일 형식.
   * 생략 시 부모의 컬럼 설정을 상속받음.
   */
  column?: number | number[];

  /**
   * 하위 컬럼 간격. `PageData.gap`과 동일 형식.
   * 생략 시 부모의 간격 설정을 상속받음.
   */
  gap?: number | number[];

  /**
   * 다단(2단 이상) 텍스트 프레임의 단 사이 세로 구분선 설정.
   * 생략 또는 `width <= 0`이면 표시하지 않는다(**omit-when-undefined**).
   */
  columnRule?: TextFrameColumnRule;

  /**
   * 텍스트 콘텐츠.
   * - `string`: 전체에 동일 스타일 적용
   * - `(string | TextInlineData)[]`: 하나의 연속 텍스트 흐름에서 구간별 개별 스타일.
   *   런은 라인 경계와 무관하며 `\n`으로 라인이 분리된다.
   *
   * 스레딩 프레임(문서 `stories`에 등록된 문단)에서는 head 프레임만 이 값을
   * 소유하고, 후속 프레임은 엔진 feed-forward로 주입받는다 (직렬화 시 생략).
   */
  content?: string | (string | TextInlineData)[];

  /** 문단 스타일. 상위 `InheritStyle`의 값을 오버라이드 */
  paragraphStyle?: ParagraphStyle;

  /** `\n`으로 구분된 문단 블록별 스타일·오버라이드 배열. omit-when-empty */
  paragraphs?: ParagraphBlockStyle[];

  /** 텍스트 스타일. 상위 `InheritStyle`의 값을 오버라이드 */
  textStyle?: TextStyle;

  /**
   * 적용된 명명 스타일 이름 (참조). omit-when-undefined —
   * `[스타일없음]` 선택 시 이 키를 소거한다. 값 복사가 아니라 참조만 저장한다.
   *
   * 해석 순서: 문서/페이지 상속 → 이 스타일 정의(`DocumentData.styles`) →
   * 이 프레임의 `textStyle`/`paragraphStyle`(로컬 오버라이드) → 런 인라인.
   *
   * 레지스트리에 없는 이름(dangling)이면 정의 레이어를 건너뛰고
   * 상속값으로 폴백한다.
   */
  styleName?: string;

  /** 렌더링 순서 (z-index) */
  zIndex?: number;

  /**
   * 다른 textFrame가 이 textFrame를 감싼 프레임를 텍스트 회피 대상으로 취급할지 제어.
   * 생략 시 `'frame'`(회피 대상)가 적용된다.
   *
   * `'none'`으로 설정하면 다른 textFrame가 이 프레임와 겹쳐도 텍스트를 회피하지 않는다.
   * 본문과 시각적으로 겹치되 텍스트 회피가 필요 없는 영역에 사용한다.
   *
   * @example
   * // 오버랩 프레임 위를 겹치는 textFrame — 다른 textFrame가 이 영역을 회피하지 않음
   * { type: 'text-frame', content: "겹침 텍스트", textWrapMode: 'none' }
   */
  textWrapMode?: TextFrameWrapMode;
}