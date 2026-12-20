/**
 * 자동 목차(TOC) 데이터 모델.
 */

import type { DocumentData } from "./document.type";
import type { BookDocumentScope } from "./book.type";

export type TocPageNumberPosition = "after" | "before" | "none";

/**
 * 생성된 목차 항목에 적용할 문단 스타일 참조 (InDesign Entry Style 메뉴).
 * - `sameAsSource`: [같은 스타일] — 원본 문단의 유효 문단 스타일을 그대로 적용.
 * - `named`: 문서에 정의된 문단 스타일 이름.
 * `entryStyle` 생략 = 문단 스타일 미지정(프레임 기본 스타일) — 레거시 호환 상태.
 */
export type TocEntryStyle =
  | { type: "sameAsSource" }
  | { type: "named"; styleName: string };

/** 번호 문단 처리 (InDesign Numbered Paragraphs). 생략 = `includeFullParagraph`. */
export type TocNumberedParagraphs =
  | "includeFullParagraph"
  | "includeNumbersOnly"
  | "excludeNumbers";

export type TocEntryMapping = {
  /** 수집 대상 문단 스타일 이름 */
  sourceStyleName: string;
  /** 목차 계층 레벨 (1..9) */
  level: number;
  /** 생성된 목차 항목에 적용할 문단 스타일 참조 (omit-when-undefined = 문단 스타일 미지정) */
  entryStyle?: TocEntryStyle;
  /** 페이지 번호 위치. 기본 'after' */
  pageNumberPosition?: TocPageNumberPosition;
  /** 페이지 번호 문자 스타일 이름 */
  pageNumberStyleName?: string;
  /** 항목과 번호 사이 구분 문자열. 기본 `NORMAL_TAB_CHAR` (프리셋은 `TOC_SEPARATOR_PRESETS` 참조). */
  betweenEntryAndNumber?: string;
  /** 구분 문자열에 적용할 문자 스타일 이름 */
  betweenStyleName?: string;
  /** 동일 레벨 내 가나다/알파벳 정렬 여부 */
  sortAlphabetically?: boolean;
  /** @deprecated 레거시 `entryStyle` 표기. 쓰기 금지 — 읽기는 `resolveTocEntryStyle`만. */
  entryStyleName?: string;
};

export type TocStyleDefinition = {
  id: string;
  name: string;
  title: string;
  titleStyleName?: string;
  entries: TocEntryMapping[];
  /** 기본 true (omit-when-default) */
  replaceExisting?: boolean;
  /** 기본 false (omit-when-default) */
  includeHidden?: boolean;
  /** 기본 "includeFullParagraph" */
  numberedParagraphs?: TocNumberedParagraphs;
  /** @deprecated 레거시 boolean. 쓰기 금지 — 읽기는 `resolveTocNumberedParagraphs`만. */
  includeListNumbering?: boolean;
  /** 기본 false (omit-when-default) */
  createTextAnchors?: boolean;
  /** 기본 true (omit-when-default; false만 기록) */
  createPdfBookmarks?: boolean;
  /** 기본 false (omit-when-default) */
  runIn?: boolean;
  /** 북 문서 포함. omit-when-false. 북 미개방(현재)이면 엔진은 이 값을 읽지 않는다(소스 범위로 결정). */
  includeBookDocuments?: boolean;
};

/** 생성 시점의 목차 항목 스냅샷 — PDF 북마크·하이퍼링크·갱신 판정이 저장된 목차 텍스트와 일치하도록 하는 단일 소스. */
export type TocGeneratedEntry = {
  text: string;
  level: number;
  /** 원본 문단의 배치 페이지 인덱스(문서 배열 기준 0-based). 북 확장 시 결합 오프셋을 더한다. */
  pageIndex: number;
  /** 목차 스토리 content 평문 기준 항목 텍스트 구간 [start, end) (하이퍼링크 rect용). */
  textRange: { start: number; end: number };
  /** 북 소속 시 문서 ID. omit-when-undefined. */
  documentId?: string;
  /** 북 소속 시 문서 순번(0-based). 단일 문서(index 0)는 생략된다. */
  documentIndex?: number;
};

export type TocInstanceData = {
  id: string;
  tocStyleId: string;
  storyId: string;
  sourceHash: string;
  /** omit-when-empty. 생성·갱신 시 기록(레거시 인스턴스에는 없음 — pdf-gen이 재수집 폴백). */
  generatedEntries?: TocGeneratedEntry[];
  /** omit-when-default(true). 생성·갱신 시 `style.createPdfBookmarks !== false`를 기록 — 스타일 삭제 후에도 북마크/하이퍼링크 생성 의도가 유지된다(U-3). */
  bookmarks?: boolean;
};

/** `EditManager.generateToc`/`saveTocStyleAndGenerateToc`의 배치 옵션. */
export type TocGenerateOptions = { placement?: "auto" | "place-gun"; bookScope?: BookDocumentScope };

/** 해석 함수 (단일 소스 — 레거시 필드 읽기는 여기만). */
export const resolveTocEntryStyle = (
  entry: Pick<TocEntryMapping, "entryStyle" | "entryStyleName">,
): TocEntryStyle | undefined =>
  entry.entryStyle ??
  (entry.entryStyleName !== undefined
    ? { type: "named", styleName: entry.entryStyleName }
    : undefined);

export const resolveTocNumberedParagraphs = (
  style: Pick<TocStyleDefinition, "numberedParagraphs" | "includeListNumbering">,
): TocNumberedParagraphs => {
  if (style.numberedParagraphs !== undefined) return style.numberedParagraphs;
  return style.includeListNumbering === false ? "excludeNumbers" : "includeFullParagraph";
};

/**
 * PDF 상호작용(북마크·하이퍼링크) 게이트 단일 소스.
 * - 스냅샷(`generatedEntries`)이 있으면 인스턴스에 기록된 `bookmarks`(기본 true)를 따른다 — 스타일 삭제 후에도 유지(U-3).
 * - 레거시(스냅샷 없음)는 스타일의 명시적 `createPdfBookmarks === true`에만 의존한다(기존 동작 보존).
 */
export const isTocPdfInteractive = (
  doc: Pick<DocumentData, "tocStyles">,
  instance: Pick<TocInstanceData, "tocStyleId" | "generatedEntries" | "bookmarks">,
): boolean => {
  if (instance.generatedEntries !== undefined) {
    return instance.bookmarks !== false;
  }
  return doc.tocStyles?.find((s) => s.id === instance.tocStyleId)?.createPdfBookmarks === true;
};
