/**
 * `TextFrameData.content` 배열 내 인라인 런에 적용되는 스타일.
 *
 * `TextStyle`의 부분집합 + `fontStyle`로 구성된다.
 * `textAlign`은 포함하지 않는다. 정렬은 문단 전체(`ParagraphStyle.textAlign`)에서만 제어된다.
 *
 * 자간(`letterSpacing`), 장평(`widthRatio`), 공백 너비 비율(`spaceRatio`)은
 * **인라인 런 단위로 오버라이드 가능**하다. 미정의 시 문단 effective 값
 * (`TextStyle` → `InheritStyle` → 기본값)을 따른다. 폭 계산(`_charWidthMm`,
 * `charOffsets`)과 렌더링(`genCharStyle*`)은 항상 per-run 값을 소비한다.
 *
 * 색상(`color`)과 폰트 패밀리(`fontFamily`)의 제약은 `TextStyle`과
 * 동일하다 — `color`는 `ColorRegistry`에 등록된 CMYK 색상 이름,
 * `fontFamily`는 `FontLoader`에 등록된 `Font.family` 값만 사용 가능하며,
 * CSS 색상 문자열이나 CSS `font-family` 키워드는 지원하지 않는다.
 * 자세한 내용은 `TextStyle` 문서를 참조.
 *
 * @see TextStyle
 */
export type TextInlineStyle = {
  /**
   * 폰트 패밀리명.
   *
   * `FontLoader`에 등록된 `Font.family` 값만 사용 가능.
   * `FontLoader.getFontFamily()`가 일치하는 등록 폰트를 찾아
   * 실제 `FontFace.family`를 반환한다. 일치하지 않으면 등록된 첫 번째
   * 폰트로 폴백된다.
   */
  fontFamily?: string;

  /** 글자 크기 (mm) */
  fontSize?: number;

  /** 베이스라인 수직 이동 (mm, 양수 = 위첨자 상승, 음수 = 아래첨자 하강) */
  baselineShift?: number;

  /** 폰트 굵기 */
  fontWeight?: number;

  /** 폰트 스타일 (예: 'normal', 'italic') */
  fontStyle?: 'normal' | 'italic';

  /**
   * 글자 색상.
   *
   * `ColorRegistry`에 등록된 CMYK 색상 이름(`CMYKColorSet`의 키)만
   * 사용 가능. `ColorRegistry.getCSSColor()`가 `#RRGGBB` hex로
   * 변환한다. 등록되지 않은 이름(또는 CSS 색상 문자열)은
   * 기본 색상 hex로 폴백된다.
   */
  color?: string;

  /** 글자 색상 Tint 농도 (0–100, 기본 100, omit-when-default). */
  colorTint?: number;

  /** 글자 색상 오버프린트 지정. */
  colorOverprint?: boolean;

  /**
   * 자간 (em 단위). 글자 사이 추가 간격.
   *
   * 미정의 시 문단 effective `letterSpacing`을 따른다.
   * 폭 계산 시 `letterSpacing × fontSize`(mm)가 글자 폭에 더해진다.
   */
  letterSpacing?: number;

  /**
   * 장평 비율. 1.0 = 100%, 0.8 = 80%로 수평 압축.
   *
   * 미정의 시 문단 effective `widthRatio`을 따른다.
   * 렌더링은 `scale: ${widthRatio * 0.88} 1`로 글리프를 축소한다.
   */
  widthRatio?: number;

  /**
   * 공백 너비 비율 (em 단위). 공백 문자의 최소 렌더링 너비.
   *
   * 미정의 시 문단 effective `spaceRatio`을 따른다.
   * 공백 폭은 `spaceRatio × fontSize`(mm)로 고정되며 결함 글리프의
   * 최소 폭 바닥값으로도 사용된다.
   */
  spaceRatio?: number;

  /**
   * 밑줄 활성화.
   *
   * CSS `text-decoration`이 아닌 엔진 산출 mm 좌표의 실제 선(rect)으로
   * 그려진다. `underlineColor` 미지정 시 글자 색상을 따른다.
   * 미정의 시 문단 effective `underline`을 따른다.
   */
  underline?: boolean;

  /**
   * 취소선(중앙선) 활성화.
   *
   * 글자 em frame 수직 중앙에 엔진 산출 mm 좌표의 실제 선으로 그려진다.
   * `breaklineColor` 미지정 시 글자 색상을 따른다.
   * 미정의 시 문단 effective `breakline`을 따른다.
   */
  breakline?: boolean;

  /**
   * 글자 외곽선(outline) 두께 (em 단위).
   *
   * 화면은 `-webkit-text-stroke`, 인쇄는 mm 두께 + CMYK 색상으로 구현된다.
   * `0`이면 외곽선 없음. 미정의 시 문단 effective `outline`을 따른다.
   */
  outline?: number;

  /**
   * 밑줄 색상. `ColorRegistry` 등록 CMYK 색상 이름.
   * 미지정 시 글자 `color`를 따른다.
   * `overline`은 현재 텍스트 장식 모델 범위 외다(추후 `PrintPostTextDecoration` 및
   * `draw-text-decoration.ts`와 함께 일괄 추가).
   */
  underlineColor?: string;

  /** 밑줄 색상 Tint 농도 (0–100, 기본 100, omit-when-default). */
  underlineColorTint?: number;

  /** 밑줄 색상 오버프린트 지정. */
  underlineColorOverprint?: boolean;

  /**
   * 취소선 색상. `ColorRegistry` 등록 CMYK 색상 이름.
   * 미지정 시 글자 `color`를 따른다.
   * `overline`은 현재 텍스트 장식 모델 범위 외다(추후 `PrintPostTextDecoration` 및
   * `draw-text-decoration.ts`와 함께 일괄 추가).
   */
  breaklineColor?: string;

  /** 취소선 색상 Tint 농도 (0–100, 기본 100, omit-when-default). */
  breaklineColorTint?: number;

  /** 취소선 색상 오버프린트 지정. */
  breaklineColorOverprint?: boolean;

  /**
   * 외곽선 색상. `ColorRegistry` 등록 CMYK 색상 이름.
   * 미지정 시 글자 `color`를 따른다.
   */
  outlineColor?: string;

  /** 외곽선 색상 Tint 농도 (0–100, 기본 100, omit-when-default). */
  outlineColorTint?: number;

  /** 외곽선 색상 오버프린트 지정. */
  outlineColorOverprint?: boolean;
}