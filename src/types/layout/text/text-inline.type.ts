import { TextInlineStyle } from "../../style";
import type { TextVariableKind } from "../master-page.type";

/**
 * `TextFrameData.content` 배열 내 스타일 런(run) 데이터.
 *
 * 콘텐츠는 하나의 연속 텍스트 흐름이며, 일반 문자열과 `TextInlineData`를
 * 혼합하여 사용할 수 있다. 일반 문자열은 상속 스타일을 그대로 사용하고,
 * `TextInlineData`는 `textInlineStyle`로 해당 구간만 스타일을 오버라이드한다.
 *
 * 런은 라인/블록 경계와 무관하다. 한 라인이 여러 런을 가로지를 수 있고,
 * 한 런이 여러 라인에 걸쳐 흐를 수 있다.
 *
 * @example
 * const content: (string | TextInlineData)[] = [
 *   "기본 스타일 텍스트 ",
 *   { content: "굵은 텍스트", textInlineStyle: { fontWeight: 700 } },
 *   " 다시 기본 스타일"
 * ];
 */
export type TextInlineData = {
  /** 텍스트 내용 */
  content: string;

  /** 문자 스타일 이름 참조 (`DocumentData.styles` 내 `type === 'character'`). omit-when-undefined */
  characterStyleName?: string;

  /** 이 런에만 적용되는 스타일 */
  textInlineStyle?: TextInlineStyle;

  /**
   * 동적 텍스트 변수 토큰 종류. omit-when-undefined.
   * 지정 시 엔진이 페이지 문맥(`PageVariableContext`) 값으로 치환하여 조판한다.
   */
  variable?: TextVariableKind;

  /**
   * 데이터 병합 필드명 (열 이름). `variable === 'dataField'`일 때만 의미를 가진다.
   * omit-when-undefined. `content`는 표시용 자리표시자로만 쓰이고,
   * 필드의 정체성은 이 필드가 보존한다 (extractData의 캐노니컬라이즈가 content를 덮어써도 유지).
   */
  dataFieldName?: string;

  /** 각주 참조 토큰 ID (`DocumentData.footnotes[].id`). omit-when-undefined */
  footnoteId?: string;

  /** 미주 참조 토큰 ID (`DocumentData.endnotes[].id`). omit-when-undefined */
  endnoteId?: string;

  /** 상호 참조 필드 ID (`DocumentData.crossReferences[].id`). omit-when-undefined */
  crossReferenceId?: string;

  /** 색인 마커 ID 목록 (`DocumentData.indexMarkers[].id`). omit-when-empty */
  indexMarkerIds?: string[];

  /** 텍스트 앵커 ID (`DocumentData.textAnchors[].id`). omit-when-undefined */
  textAnchorId?: string;
}

/** 인라인 원자 토큰 판정의 대상 필드 (`TextInlineData`와 `RunEntry`의 공통 부분 집합). */
export type AtomicInlineTokenFields = Pick<
  TextInlineData,
  "variable" | "dataFieldName" | "footnoteId" | "endnoteId" | "crossReferenceId" | "indexMarkerIds" | "textAnchorId"
>;

/**
 * 긴 문서 토큰(각주·미주·상호 참조·색인 마커·텍스트 앵커) 필드 판정 단일 소스.
 * 색인 마커는 omit-when-empty 계약과 정합하게 빈 배열이 아닐 때만 원자로 본다.
 */
export const hasLongDocTokenFields = (fields: AtomicInlineTokenFields | undefined): boolean => {
  if (!fields) return false;
  return (
    fields.footnoteId !== undefined ||
    fields.endnoteId !== undefined ||
    fields.crossReferenceId !== undefined ||
    (fields.indexMarkerIds !== undefined && fields.indexMarkerIds.length > 0) ||
    fields.textAnchorId !== undefined
  );
};

/**
 * 인라인 원자 토큰(동적 변수 + 긴 문서 토큰) 필드 판정 단일 소스.
 * 원자 토큰 런은 인접 런과 병합되지 않고, 삭제 시 통째로 제거된다.
 */
export const hasAtomicTokenFields = (fields: AtomicInlineTokenFields | undefined): boolean =>
  fields?.variable !== undefined || hasLongDocTokenFields(fields);