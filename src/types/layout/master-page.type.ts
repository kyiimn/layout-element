import type { LockupData } from "./document.type";
import type { PageData } from "./page.type";
import type { DataRecord } from "./data-merge.type";
import type { TextStyle } from "../style/text-style.type";

/**
 * 동적 텍스트 변수 토큰 종류.
 *
 * - `'pageNumber'`: 현재 페이지의 유효 면 번호 (`resolvePageEffectiveNumbers` 산출값, 마스터 편집 뷰에서는 마스터 `prefix`)
 * - `'pageCount'`: 문서 전체 페이지 수 (`DocumentData.pages.length`)
 * - `'sectionName'`: 현재 페이지의 유효 섹션/장 이름 (`resolvePageEffectiveSections` 산출값)
 * - `'chapterNumber'`: 현재 페이지의 챕터 번호 (북 컨텍스트 산출값, 단일 문서 기본값 `'1'`)
 * - `'dataField'`: 데이터 병합 필드 토큰 (`TextInlineData.dataFieldName`이 가리키는 레코드 필드 값)
 */
export type TextVariableKind =
  | 'pageNumber'
  | 'pageCount'
  | 'sectionName'
  | 'chapterNumber'
  | 'dataField';

/**
 * 마스터 슬롯 내 주 콘텐츠 흐름 프레임 종류.
 *
 * - `'text'`: 기본 텍스트 프레임 (Primary Text Frame — 슬롯당 최대 1개)
 * - `'image'`: 기본 이미지 프레임 (Primary Image Frame — 슬롯당 최대 1개)
 */
export type PrimaryFlowKind = 'text' | 'image';

/**
 * 페이지별 동적 변수 치환 문맥.
 * `DocumentEngine`이 산출하여 각 `PageEngine` → `FrameEngine` → `TextFrameEngine`으로 전파한다.
 */
export type PageVariableContext = {
  /** 현재 페이지 번호 문자열 (예: '1', '12', 또는 마스터 편집 모드 시 '[쪽번호]') */
  pageNumber: string;
  /** 전체 페이지 수 문자열 (예: '32', 또는 마스터 편집 모드 시 '[전체쪽수]') */
  pageCount: string;
  /** 현재 페이지의 유효 섹션 이름 (없으면 빈 문자열 '', 마스터 편집 모드 시 '[섹션이름]') */
  sectionName: string;
  /** 현재 페이지의 챕터 번호 문자열 (단일 문서 기본값 '1', 마스터 편집 모드 시 '[장번호]') */
  chapterNumber?: string;
  /**
   * 현재 페이지에 바인딩된 데이터 병합 레코드. omit-when-undefined.
   * 지정 시 `variable: 'dataField'` 런을 이 레코드 값으로 치환한다.
   * 지정되지 않으면(`undefined`) 데이터 필드 런은 자리표시자 상태를 유지한다.
   */
  dataRecord?: DataRecord;
};

/**
 * 마스터 페이지(Parent Page) 스프레드 데이터.
 *
 * 단면(`pages.length === 1`) 또는 좌/우 펼침면(`pages.length === 2`, 최대 `spreadPages`) 슬롯을 소유한다.
 * 각 슬롯은 일반 `PageData`와 동일한 구조를 가지며, 슬롯 0은 좌측(Verso/단면), 슬롯 1은 우측(Recto)에 대응한다.
 */
export type MasterPageData = {
  /** 마스터 고유 식별자 (UUID) */
  id: string;

  /** 페이지 패널 배지용 짧은 접두사 (예: 'A', 'B', 'C'). 문서 내 유일. */
  prefix: string;

  /** 마스터 표시 이름 (예: '마스터', '본문 레이아웃', '챕터 시작') */
  name: string;

  /**
   * 부모 마스터 ID (`DocumentData.masters[].id`).
   * 지정 시 부모 마스터의 슬롯 프레임들 위에 이 마스터의 슬롯 프레임들이 합성된다.
   * 부모 마스터의 특정 프레임을 이 마스터에서 제외하려면 해당 슬롯 `PageData.overriddenMasterFrameIds`에 기록한다.
   * omit-when-undefined.
   */
  basedOnMasterId?: string;

  /**
   * 마스터 면 슬롯 배열 (최소 1개).
   * 각 슬롯의 `children`이 해당 위치(좌/우)의 일반 페이지에 투영된다.
   */
  pages: PageData[];

  /** 마스터 내부 프레임 lockup 레지스트리. omit-when-empty */
  lockups?: LockupData[];

  /** Legacy master-level text style defaults (retained for color-reference normalization). omit-when-undefined */
  textStyle?: Partial<TextStyle>;
};

