/**
 * 색인(Index) 데이터 모델.
 */

export type IndexPageRangeType =
  | "currentPage"
  | "toNextStyleChange"
  | "toNextUseOfStyle"
  | "toEndOfStory"
  | "toEndOfDocument"
  | "forNextParagraphs"
  | "forNextPages"
  | "suppressPageNumber";

export type IndexCrossRefType = "see" | "seeAlso" | "seeHerein" | "seeAlsoHerein";

export type IndexTopicCrossRef = {
  type: IndexCrossRefType;
  targetTopicId: string;
};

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
  separators?: {
    followingTopic?: string;      // 기본 '  ' (공백 2칸)
    betweenPageNumbers?: string;  // 기본 ',\u2002' (쉼표 + EN 공백)
    betweenEntries?: string;      // 기본 '; ' (Run-in)
    pageRange?: string;           // 기본 '–'
    beforeCrossRef?: string;      // 기본 '. '
    entryEnd?: string;            // 기본 ''
  };
};
