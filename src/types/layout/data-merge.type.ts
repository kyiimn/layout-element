/**
 * 데이터 병합(Data Merge) 전용 타입.
 *
 * Adobe InDesign "데이터 병합"에 대응하는 필드 자리표시자·레코드·옵션의 엔진 계약을 정의한다.
 * 데이터 소스(CSV 파싱·필드 목록·레코드 저장)는 **호스트 소유**이며, 엔진은 이미 파싱된
 * `DataRecord`만 소비한다. 이 모듈은 다른 레이아웃 타입을 import하지 않는 **독립 타입 모듈**로
 * 유지한다(순환 import 방지).
 */

/**
 * 데이터 병합 레코드 1건 — 필드명 → 문자열 값.
 * 필드가 없거나 값이 비어 있으면 화면·PDF에 아무것도 표시하지 않는다(0폭 토큰으로 본문에는 남는다).
 */
export type DataRecord = Record<string, string>;

/**
 * 데이터 병합 옵션.
 *
 * - `recordsPerPage: 'single'` (기본) — 레코드 1건당 템플릿 전체 페이지 1벌 (폼레터/메일머지)
 * - `recordsPerPage: number` — 페이지당 N건 (라벨/카드 타일링)
 * - `removeBlankLines` — 빈 필드로만 이루어진 줄 제거 (InDesign "Remove Blank Lines For Empty Fields")
 * - `tileColumns` — 타일링 시 페이지당 타일 열 수 (기본 `ceil(sqrt(N))`)
 * - `tileSpacing` — 타일 사이 간격 (mm, 기본 0)
 */
export type DataMergeOptions = {
  /** 'single' = 레코드당 템플릿 전체 페이지 1벌. number N = 페이지당 N레코드. 기본 'single'. */
  recordsPerPage?: 'single' | number;
  /** 빈 필드만으로 구성된 줄 제거. 기본 false. */
  removeBlankLines?: boolean;
  /** 타일링(`recordsPerPage: number`) 시 페이지당 타일 열 수. 기본 `ceil(sqrt(N))`. */
  tileColumns?: number;
  /** 타일 사이 간격 (mm). 기본 0. */
  tileSpacing?: number;
};
