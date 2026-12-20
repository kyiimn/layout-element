/**
 * 텍스트 앵커 정의 (`DocumentData.textAnchors`).
 */
export type TextAnchorData = {
  id: string;
  name: string;
};

/**
 * 상호 참조 형식 빌딩 블록.
 */
export type CrossReferenceBuildingBlock =
  | { type: "text"; value: string; characterStyleName?: string }
  | { type: "fullPara"; characterStyleName?: string }
  | { type: "paraText"; characterStyleName?: string }
  | { type: "paraNum"; characterStyleName?: string }
  | { type: "pageNum"; characterStyleName?: string }
  | { type: "sectionName"; characterStyleName?: string }
  | { type: "chapterNum"; characterStyleName?: string }
  | { type: "partialPara"; delimiter: string; includeDelimiter?: boolean; characterStyleName?: string };

/**
 * 상호 참조 형식 정의 (`DocumentData.crossReferenceFormats`).
 */
export type CrossReferenceFormatData = {
  id: string;
  name: string;
  buildingBlocks: CrossReferenceBuildingBlock[];
};

export type CrossReferenceDestinationType = "paragraph" | "textAnchor";

/**
 * 상호 참조 인스턴스 (`DocumentData.crossReferences`).
 */
export type CrossReferenceData = {
  id: string;
  destinationType: CrossReferenceDestinationType;
  /** destinationType === 'paragraph' 일 때 대상 프레임 또는 스토리 ID */
  targetFrameId?: string;
  targetStoryId?: string;
  /** 대상 스토리/프레임 내 0-기반 문단 블록 인덱스 */
  targetParagraphIndex?: number;
  /** destinationType === 'textAnchor' 일 때 대상 TextAnchorData.id */
  targetAnchorId?: string;
  /** 북 소속 타 문서 참조 시 대상 문서 ID. 동일 문서 참조는 생략. omit-when-undefined. */
  targetDocumentId?: string;
  /** 적용된 CrossReferenceFormatData.id */
  formatId: string;
  /** 전체 상호 참조 필드에 적용할 문자 스타일. omit-when-undefined */
  characterStyleName?: string;
  /** 마지막 갱신 시 산출된 평문 문자열 (outOfDate 판별 기준) */
  lastResolvedText: string;
  /** 마지막 갱신 시 산출된 대상 페이지 번호 */
  lastResolvedPage?: string;
};

/**
 * InDesign 표준 기본 내장 상호 참조 형식 6종.
 */
export const DEFAULT_CROSS_REF_FORMATS: readonly CrossReferenceFormatData[] = [
  {
    id: "preset-full-para-page",
    name: "전체 단락 및 페이지 번호",
    buildingBlocks: [
      { type: "fullPara" },
      { type: "text", value: " (" },
      { type: "pageNum" },
      { type: "text", value: "쪽)" },
    ],
  },
  {
    id: "preset-full-para",
    name: "전체 단락",
    buildingBlocks: [{ type: "fullPara" }],
  },
  {
    id: "preset-para-text-page",
    name: "단락 텍스트 및 페이지 번호",
    buildingBlocks: [
      { type: "text", value: "\"" },
      { type: "paraText" },
      { type: "text", value: "\" (" },
      { type: "pageNum" },
      { type: "text", value: "쪽)" },
    ],
  },
  {
    id: "preset-para-text",
    name: "단락 텍스트",
    buildingBlocks: [{ type: "paraText" }],
  },
  {
    id: "preset-para-num",
    name: "단락 번호",
    buildingBlocks: [{ type: "paraNum" }],
  },
  {
    id: "preset-page-num",
    name: "페이지 번호",
    buildingBlocks: [
      { type: "pageNum" },
      { type: "text", value: "쪽" },
    ],
  },
];
