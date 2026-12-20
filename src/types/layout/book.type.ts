/**
 * InDesign Book(`.indb`) 대응 북 매니페스트 데이터 모델.
 *
 * 북은 개별 문서의 본문을 복사하지 않고 순서 있는 문서 포인터 목록과
 * 북 전역 정책(스타일 소스, 번호 매기기, 동기화 옵션)만 저장한다.
 *
 * @file src/types/layout/book.type.ts
 */

import type { ListCounterState } from "../../engine/list-numbering";
import type { DocumentData } from "./document.type";

/** 번호 서식 (페이지 번호 및 챕터 번호 공통). */
export type BookNumberFormat =
  | "decimal"
  | "decimal-zero"
  | "lower-roman"
  | "upper-roman"
  | "lower-alpha"
  | "upper-alpha";

/** 북 전역 페이지 번호 연속 규칙 (InDesign Book Page Numbering Options). */
export type BookPageOrderPolicy =
  | "continue-from-previous"
  | "continue-on-next-odd"
  | "continue-on-next-even";

export type BookNumberingOptions = {
  /** 기본 'continue-from-previous'. omit-when-default. */
  pageOrder?: BookPageOrderPolicy;
  /**
   * odd/even 시작 정책으로 인해 빈 슬롯이 필요할 때 앞 문서 끝에 자동 빈 페이지 삽입 여부.
   * 기본 false. omit-when-false.
   */
  insertBlankPage?: boolean;
  /**
   * 문서 추가/삭제/재정렬/페이지 변경 시 자동으로 페이지·섹션·챕터 번호 재계산 여부.
   * 기본 true. omit-when-true (false만 기록).
   */
  autoUpdatePageAndSectionNumbers?: boolean;
  /**
   * `{{pageCount}}` 변수의 해석 기준.
   * - 'book': 북 전체 유효 페이지 수(기본값)
   * - 'document': 해당 문서 단독 페이지 수
   * omit-when-default('book').
   */
  pageCountScope?: "book" | "document";
};

/** 개별 문서의 번호 매기기 오버라이드 (InDesign Document Numbering Options). */
export type BookDocumentNumberingOverride = {
  /** 페이지 번호 모드. 기본 'auto'(북 정책 따름). */
  pageMode?: "auto" | "start-at";
  /** `pageMode === 'start-at'`일 때 시작 페이지 번호(>= 1). */
  startPageNumber?: number;
  /** 페이지 번호 서식. 기본 'decimal'. */
  pageNumberFormat?: BookNumberFormat;
  /** 페이지 번호 접두사(예: 'A-', '부록-'). omit-when-empty. */
  pageNumberPrefix?: string;
  /** 페이지 번호 라벨에 접두사를 포함할지 여부. 기본 true. omit-when-true(false만 기록). */
  includePrefixInPageNumbers?: boolean;
  /** 챕터 번호 모드. 기본 'continue'. */
  chapterMode?: "continue" | "same-as-previous" | "start-at";
  /** `chapterMode === 'start-at'`일 때 시작 챕터 번호(>= 1). */
  startChapterNumber?: number;
  /** 챕터 번호 서식. 기본 'decimal'. */
  chapterNumberFormat?: BookNumberFormat;
};

/** 북에 소속된 개별 문서 엔트리(포인터). 본문 `DocumentData`는 포함하지 않는다. */
export type BookDocumentEntry = {
  /** 북 내 문서 고유 식별자 (호스트 문서 UID 또는 UUID). */
  id: string;
  /** 표시 이름 (예: '01_서문.pubx', '제1장 개요'). */
  title: string;
  /**
   * 호스트 저장소 참조 키(파일 경로, DB UID 등). 엔진은 불투명 문자열로 취급.
   */
  sourceRef: string;
  /** 문서별 번호 오버라이드. omit-when-empty. */
  numbering?: BookDocumentNumberingOverride;
  /**
   * 마지막 번호 계산 시 캐시된 요약(목록 UI 즉시 표시용, 단일 소스는 아님).
   * 재계산 시 항상 덮어쓰며, 엔진 계산 입력으로 사용하지 않는다.
   */
  cachedPageRange?: {
    startPageLabel: string;
    endPageLabel: string;
    pageCount: number;
    chapterLabel: string;
    blankPageInserted?: boolean;
  };
  /**
   * 마지막 전체 번호 계산 시 캐시된 continueAcrossBook 명명 목록 최종 상태.
   * omit-when-empty. 재계산 시 덮어쓴다.
   */
  cachedListSeeds?: Readonly<Record<string, ListCounterState>>;
  /**
   * 마지막 전체 번호 계산 시 캐시된 각주/미주 다음 번호(북 연속 확장).
   * omit-when-empty. 재계산 시 덮어쓴다.
   */
  cachedNoteSeeds?: Readonly<{ footnote?: number; endnote?: number }>;
};

/** 스타일 소스 동기화 옵션 (InDesign Synchronize Options). */
export type BookSyncOptions = {
  paragraphStyles?: boolean; // 기본 true
  characterStyles?: boolean; // 기본 true
  colors?: boolean; // 기본 true
  masters?: boolean; // 기본 true
  tocStyles?: boolean; // 기본 true
  crossReferenceFormats?: boolean; // 기본 true
  lists?: boolean; // 기본 true
  footnoteOptions?: boolean; // 기본 false
  endnoteOptions?: boolean; // 기본 false
};

/** 북 루트 매니페스트 데이터 (InDesign .indb 대응). */
export type BookData = {
  /** 북 고유 식별자 */
  id: string;
  /** 북 제목 */
  name: string;
  /** 순서가 있는 소속 문서 엔트리 목록 */
  documents: BookDocumentEntry[];
  /**
   * 스타일 소스 문서 ID (`documents[].id`).
   * 미지정 또는 목록에 없으면 `documents[0]?.id`로 정규화 치유.
   */
  styleSourceDocumentId?: string;
  /** 북 전역 번호 매기기 옵션. omit-when-empty. */
  numberingOptions?: BookNumberingOptions;
  /** 마지막 사용 동기화 옵션 프리셋. omit-when-empty. */
  syncOptions?: BookSyncOptions;
};

/**
 * `DocumentEngine.setBookContext`에 주입하는 문서 런타임 북 컨텍스트.
 * 화면 렌더링과 PDF 추출이 동일한 번호·챕터·명명 목록 시드를 공유한다.
 */
export type BookDocumentRuntimeContext = {
  documentId: string;
  /** `resolveBookNumbering`이 산출한 이 문서의 페이지별 포맷 번호 */
  formattedPageNumbers: readonly string[];
  /** `resolveBookNumbering`이 산출한 이 문서의 수치 유효 번호 */
  effectivePageNumbers: readonly number[];
  /** `{{pageCount}}`에 주입할 문자열 (`pageCountScope` 반영) */
  pageCountText: string;
  /** `{{chapterNumber}}`에 주입할 문자열 */
  chapterNumberText: string;
  /** 앞 문서들에서 전달된 명명 목록 카운터 초기 시드 (continueAcrossBook) */
  initialNamedListSeeds?: ReadonlyMap<string, ListCounterState>;
  /** 앞 문서들에서 전달된 각주/미주 다음 번호 초기 시드 (continueAcrossBook) */
  initialNoteSeeds?: Readonly<{ footnote?: number; endnote?: number }>;
};

/**
 * 북 스코프 TOC/색인 생성을 위한 문서 스냅샷 컨텍스트 (EditManager → 엔진 북 함수).
 *
 * 호스트는 `BookHostAdapter`로 북 문서들을 로딩해 이 컨텍스트를 전달하고,
 * 대상 문서 외에 엔진이 변경한 문서(예: 텍스트 앵커 삽입)를 콜백으로 통지받아 저장한다.
 */
export type BookDocumentScope = {
  /** 북 매니페스트 */
  book: BookData;
  /** 문서 ID → 최신 DocumentData (활성 문서 포함) */
  docsById: ReadonlyMap<string, DocumentData>;
  /** 활성(대상) 문서 ID — `docsById` 키와 일치해야 한다 */
  documentId: string;
  /** 대상 문서를 제외하고 엔진이 변경한 문서를 호스트에 통지 */
  onOtherDocumentsChanged?: (documents: ReadonlyMap<string, DocumentData>) => void;
};
