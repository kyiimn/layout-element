/**
 * 자동 목차(TOC) 데이터 모델.
 */

export type TocPageNumberPosition = "after" | "before" | "none";

export type TocEntryMapping = {
  /** 수집 대상 문단 스타일 이름 */
  sourceStyleName: string;
  /** 목차 계층 레벨 (1..9) */
  level: number;
  /** 생성된 목차 항목에 적용할 문단 스타일 이름 */
  entryStyleName?: string;
  /** 페이지 번호 위치. 기본 'after' */
  pageNumberPosition?: TocPageNumberPosition;
  /** 페이지 번호 문자 스타일 이름 */
  pageNumberStyleName?: string;
  /** 항목과 번호 사이 구분 문자열. 기본 `NORMAL_TAB_CHAR`(일반 탭). `\t`(우측밀기 탭) 금지. */
  betweenEntryAndNumber?: string;
  /** 구분 문자열에 적용할 문자 스타일 이름 */
  betweenStyleName?: string;
  /** 동일 레벨 내 가나다/알파벳 정렬 여부 */
  sortAlphabetically?: boolean;
};

export type TocStyleDefinition = {
  id: string;
  name: string;
  title: string;
  titleStyleName?: string;
  entries: TocEntryMapping[];
  replaceExisting?: boolean;
  includeHidden?: boolean;
  includeListNumbering?: boolean;
  createTextAnchors?: boolean;
  createPdfBookmarks?: boolean;
};

export type TocInstanceData = {
  id: string;
  tocStyleId: string;
  storyId: string;
  sourceHash: string;
};
