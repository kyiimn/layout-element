import type { ParagraphStyle } from "./paragraph-style.type";
import type { TextStyle } from "./text-style.type";

/**
 * 문서에 임베드되는 명명 스타일 정의.
 *
 * 이름(`name`)이 참조 토큰이다 — 프레임의 `TextFrameData.styleName`이 이 이름으로
 * 정의를 찾는다. uid는 문서에 저장되지 않는다 (import 시 이름 매칭 계약).
 *
 * `textStyle`/`paragraphStyle`는 부분(partial) 정의다 — 정의된 필드만 상속 체인 위에
 * 덮어쓰고, 정의되지 않은 필드는 하위 층의 값이 그대로 통과한다.
 *
 * @example
 * ```ts
 * const body: NamedStyleDefinition = {
 *   name: '본문',
 *   sort: 1,
 *   textStyle: { fontFamily: 'Myoungjo', fontSize: 4 },
 *   paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
 * };
 * ```
 */
/** 명명 스타일 종류. 생략 시 `'paragraph'`와 동일하게 취급한다. */
export type NamedStyleType = 'paragraph' | 'character';

export type NamedStyleDefinition = {
  /** 스타일 이름 — 동일 타입(paragraph / character) 내 유일 참조 토큰 */
  name: string;

  /**
   * 스타일 종류. omit-when-undefined === `'paragraph'` (기존 문서 byte-identity).
   * `'character'`일 때 `paragraphStyle`은 무시된다.
   */
  type?: NamedStyleType;

  /**
   * 표시 순서. 주입 시 DB(`TextStylePresetInfo.sort`) 값을 복사한다.
   * 해석(resolution)에는 관여하지 않는다 — 순수 표시 메타데이터.
   */
  sort?: number;

  /**
   * 기반 스타일 이름(선택). 해석 시 기반 스타일 정의를 먼저 편 후 이 정의의
   * 필드를 덮어쓴다. 순환·자기참조는 무시된다.
   */
  basedOn?: string;

  /**
   * 다음 단락 스타일 이름 (문단 스타일 전용, `type !== 'character'`).
   * 이 스타일이 적용된 단락의 끝에서 Enter를 입력하면 새로 생성되는 단락에
   * 이 이름의 스타일이 자동 적용된다. omit-when-undefined.
   */
  nextStyle?: string;

  /** 문단 기본 글자 속성 (부분 정의) */
  textStyle?: Partial<TextStyle>;

  /** 문단 속성 (부분 정의) */
  paragraphStyle?: Partial<ParagraphStyle>;
};

/** 배열형으로 저장된다 — `sort` 순서 보존 + 순회 단순성. 문서 내 `name` 유일. */
export type NamedStyles = NamedStyleDefinition[];
