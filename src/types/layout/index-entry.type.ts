/**
 * 색인(Index) 데이터 모델.
 */

import type { BookDocumentScope } from "./book.type";

export type IndexPageRangeType =
  | "currentPage"
  | "toNextStyleChange"
  | "toNextUseOfStyle"
  | "toEndOfStory"
  | "toEndOfDocument"
  | "toEndOfSection"
  | "forNextParagraphs"
  | "forNextPages"
  | "suppressPageNumber";

export type IndexCrossRefType =
  | "see"
  | "seeAlso"
  | "seeHerein"
  | "seeAlsoHerein"
  | "seeAlsoAuto"
  | "custom";

export type IndexTopicCrossRef = {
  type: IndexCrossRefType;
  targetTopicId: string;
  /** type === 'custom'일 때 사용자 정의 문구. omit-when-undefined */
  label?: string;
};

/** 한글 색인 정렬/섹션 모드. 'consonant'(자음순 ㄱ..ㅎ) / 'consonantPlusVowel'(자음+모음순 가..하). */
export type IndexKoreanSortMode = "consonant" | "consonantPlusVowel";

export type IndexTopicData = {
  id: string;
  /** 최대 4단계 계층 토픽 (Level 1은 필수) */
  levels: [string, string?, string?, string?];
  /** 각 레벨별 정렬 기준 문자열. 생략 시 levels[i] 사용 */
  sortBy?: [string?, string?, string?, string?];
  crossRefs?: IndexTopicCrossRef[];
};

export type IndexMarkerData = {
  id: string;
  topicId: string;
  pageRangeType: IndexPageRangeType;
  /** pageRangeType === 'toNextUseOfStyle'일 때 대상 문단 스타일 이름 */
  pageRangeStyleName?: string;
  /** pageRangeType === 'forNextParagraphs' | 'forNextPages'일 때 카운트 */
  pageRangeCount?: number;
  /** 페이지 번호 문자 스타일 오버라이드 */
  numberStyleOverride?: string;
};

/** `EditManager.generateIndex`의 배치 옵션. */
export type IndexGenerateCallOptions = { placement?: "auto" | "place-gun"; bookScope?: BookDocumentScope };

export type IndexGenerateOptions = {
  title: string;
  titleStyleName?: string;
  format: "nested" | "run-in";
  includeSectionHeadings: boolean;
  includeEmptySections?: boolean;
  sectionHeadingStyleName?: string;
  levelStyleNames?: [string?, string?, string?, string?];
  pageNumberStyleName?: string;
  crossRefStyleName?: string;
  crossRefTopicStyleName?: string;
  /** 기존 색인 스토리를 제자리 갱신할지(false면 신규 스토리 생성). 기본 true. omit-when-default */
  replaceExisting?: boolean;
  /** 숨김 프레임(visible: false)의 마커 포함 여부. 기본 false. omit-when-default */
  includeHiddenEntries?: boolean;
  /** 북 문서 포함. omit-when-false. */
  includeBookDocuments?: boolean;
  separators?: {
    followingTopic?: string;      // 기본 '  ' (공백 2칸)
    betweenPageNumbers?: string;  // 기본 ',\u2002' (쉼표 + EN 공백)
    betweenEntries?: string;      // 기본 '; ' (Run-in)
    pageRange?: string;           // 기본 '–'
    beforeCrossRef?: string;      // 기본 '. '
    entryEnd?: string;            // 기본 ''
  };
};
