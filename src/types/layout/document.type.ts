import {
  CMYKColorSet,
  InkManagerConfig,
  MixedInkGroupDef,
  NamedStyles,
  ParagraphStyle,
  TextStyle,
} from "../style";
import { FrameData } from "./frame.type";
import type { MasterPageData, PageVariableContext } from "./master-page.type";
import { PageData } from "./page.type";
import { StoryData, TableStoryData } from "./thread.type";
import type {
  CrossReferenceData,
  CrossReferenceFormatData,
  TextAnchorData,
} from "./cross-reference.type";
import type { TocInstanceData, TocStyleDefinition } from "./toc.type";
import type {
  IndexGenerateOptions,
  IndexKoreanSortMode,
  IndexMarkerData,
  IndexTopicData,
} from "./index-entry.type";
import type {
  EndnoteOptions,
  FootnoteOptions,
  NoteItemData,
} from "./note.type";

/**
 * 프레임 lockup 레지스트리 엔트리.
 *
 * lockup은 동일 부모·동일 배치 모드의 직계 프레임 집합이며, 하나의 z 슬래브로
 * 동작한다. `memberIds`가 단일 소스이고 `FrameData.lockupId`는 파생 인덱스다.
 * z는 이 레지스트리에 저장하지 않는다 — 멤버 전원이 동일 `zIndex`를 보유한다.
 *
 * @example
 * ```ts
 * const lockup: LockupData = {
 *   uid: 'lockup-1',
 *   parentId: 'page-1',
 *   memberIds: ['frame-a', 'frame-b'],
 * };
 * ```
 */
export type LockupData = {
  /** lockup 고유 id */
  uid: string;

  /** 멤버들의 직계 부모 id (`PageData.id` 또는 `FrameData.id`) */
  parentId: string;

  /** 멤버 프레임 id 목록 — 부모 `children` 순서로 정규화된 순서 */
  memberIds: string[];

  /** 선택적 표시 이름 (v1 UI에서는 사용하지 않아도 된다) */
  label?: string;
};

/**
 * 문서 전체의 루트 데이터. 페이지 배열과 스레드 정의, 전역 기본 스타일을 정의한다.
 *
 * 계층 구조 (Phase B — 페이지 모델):
 * ```
 * DocumentData            ← 문서 (페이지 배열 + 스레드 + 전역 스타일 기본값)
 *   ├─ pages: PageData[]  ← 페이지 (용지 크기·컬럼 그리드·프레임 자식)
 *   │    └─ children: FrameData[]  ← 페이지 내 floating 요소 (프레임)
 *   └─ stories: StoryData[]     ← 페이지 경계를 가로지르는 텍스트 흐름
 * ```
 *
 * 렌더링 파이프라인:
 * 1. `LayoutDocumentElement`가 `data` setter를 통해 이 데이터를 받음
 * 2. `DocumentEngine`이 각 `PageData`를 `PageEngine`으로 배치
 * 3. `stories`는 문서 엔진이 소유하며 프레임 문단(전 페이지 통틀어 유일한 id)을
 *    페이지를 가로질러 조회해 feed-forward 배치한다
 *
 * @example
 * const doc: DocumentData = {
 *   pages: [{
 *     width: 257,    // A4 너비 (mm)
 *     height: 370,   // A4 높이 (mm)
 *     columns: 6,    // 6등분 컬럼
 *     gap: 3,        // 컬럼 간격 3mm
 *     paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
 *     textStyle: { fontFamily: 'Noto Sans', fontSize: 4, color: '#000' },
 *     children: [/* FrameData 배열 *\/],
 *   }],
 *   stories: [{ id: 't1', textFrameIds: ['p1', 'p2'], content: '...' }],
 * };
 */
export type DocumentData = {
  /** 고유 식별자 (선택) */
  id?: string;

  /**
   * 페이지 배열. 각 페이지는 용지 크기·컬럼 그리드·프레임 자식을 소유한다.
   * 레거시 입력(페이지 개념 없는 단일 캔버스)은 `normalizeDocumentData()`가
   * 1원소 pages로 래핑한다.
   */
  pages?: PageData[];

  /**
   * 텍스트 스레딩 정의 (옵셔널 — 생략 시 스레딩 미사용, 기존 동작 byte-identical).
   * thread가 story 콘텐츠의 단일 소스이며, 프레임 문단은 표시 범위만 소유한다.
   * 프레임 문단 id는 전 페이지 통틀어 유일해야 한다.
   */
  stories?: StoryData[];

  /**
   * 다중 페이지 표 스레딩 정의 (옵셔널 — 생략 시 표 스레딩 미사용, 기존 동작 byte-identical).
   * omit-when-empty.
   */
  tableStories?: TableStoryData[];

  /**
   * 문서 전체 기본 문단 스타일. 페이지가 오버라이드하지 않은 필드의 기본값으로
   * 사용된다 (문서→페이지 상속). 페이지·프레임에서 오버라이드 가능.
   */
  paragraphStyle: ParagraphStyle;

  /**
   * 문서 전체 기본 텍스트 스타일. 페이지가 오버라이드하지 않은 필드의 기본값으로
   * 사용된다 (문서→페이지 상속). 페이지·프레임에서 오버라이드 가능.
   */
  textStyle: TextStyle;

  /**
   * 문서 전체 기본 명명 문단 스타일 이름 (`styles` 참조).
   * 문서 `textStyle`/`paragraphStyle`보다 낮은 우선순위로 fold된다. omit-when-undefined.
   */
  styleName?: string;

  /**
   * 문서 기준 용지 너비 (mm). 개별 페이지 크기가 아니라 문서 전체의 기준점 —
   * 페이지마다 다른 사이즈를 가질 수 있으나, 새 페이지 추가 시 이 값이 기본값이 된다.
   */
  width: number;

  /**
   * 문서 기준 용지 높이 (mm). 개별 페이지 크기가 아니라 문서 전체의 기준점.
   */
  height: number;

  /**
   * 문서 기준 컬럼 그리드 정의. 새 페이지 추가 시 기본값이 된다.
   */
  columns: number | number[];

  /**
   * 문서 기준 컬럼 간격. 새 페이지 추가 시 기본값이 된다.
   */
  gap: number | number[];

  /** 문서 기준 상단 여백 (mm). 새 페이지 추가 시 기본값이 된다. */
  paddingTop?: number;

  /** 문서 기준 우측 여백 (mm). 새 페이지 추가 시 기본값이 된다. */
  paddingRight?: number;

  /** 문서 기준 하단 여백 (mm). 새 페이지 추가 시 기본값이 된다. */
  paddingBottom?: number;

  /** 문서 기준 좌측 여백 (mm). 새 페이지 추가 시 기본값이 된다. */
  paddingLeft?: number;

  /**
   * 문서 기준 재단 여백 4면 (mm) — **새 페이지 추가 시 기본값.**
   * 기존 `paddingTop/…`와 완전히 동일한 패턴(문서 기본값은 상속 폴백이
   * 아니라 생성 시 복사 원본). 엔진·pdf-gen은 **페이지 필드만** 읽는다.
   */
  bleedTop?: number;

  /** 문서 기준 재단 여백 — 우측 (mm). @see bleedTop */
  bleedRight?: number;

  /** 문서 기준 재단 여백 — 하단 (mm). @see bleedTop */
  bleedBottom?: number;

  /** 문서 기준 재단 여백 — 좌측 (mm). @see bleedTop */
  bleedLeft?: number;

  /**
   * 출력 모드 — 'pages'(기본) | 'spreads'. **단일 소스는 이 필드다** (T10).
   *
   * omit-when-undefined. pdf-gen은 이 값을 그대로 읽어 PDF 페이지 조성을
   * 결정한다 — 호출부 인자·운영 정책은 없다. 편집 UI는 LayoutEditor 페이지
   * 패널이 소유하고, 호스트는 문서 생성 시점에 기본값을 기록한다
   * (CTS 'pages' / DTP 'spreads').
   */
  outputMode?: 'pages' | 'spreads';

  /**
   * 펼침면 슬롯 단일 소스 선택.
   * - `'page-number'`(기본, 생략): 페이지 유효 번호의 홀짝(홀수=우/recto, 짝수=좌/verso).
   *   인디자인과 동일 — 문서·북의 단일 소스다.
   * - `'positional'`: 배열 인덱스(0-based) = 슬롯 위치. 마스터 편집 뷰 투영 전용.
   * omit-when-default. 저장 문서에는 `'positional'`이 기록되지 않는다.
   */
  slotMode?: 'page-number' | 'positional';

  /**
   * @deprecated 폐기 — 좌/우는 `slotMode`(페이지 번호 홀짝)로 유도한다.
   * 직렬화 호환을 위해 round-trip만 보존되며 어떤 슬롯 계산도 읽지 않는다.
   * 신규 코드는 사용하지 말 것.
   */
  pageStart?: 'left' | 'right';

  /**
   * 펼친면 구성 페이지 수 (기본값 1 — 단면, 한쪽씩 표시).
   * 2 이상이면 좌우로 펼친 면을 함께 표시한다. 상속값이 아니라 문서 기준값이다.
   */
  spreadPages?: number;

  /**
   * @deprecated 레거시 0.x 입력 (페이지 개념 없는 단일 캔버스). 최상위 프레임
   * 배열로서 정규화에서 1원소 `pages`의 `children`으로 이동한다. 신규 코드는
   * `pages`를 사용할 것.
   */
  children?: FrameData[];

  /**
   * 프레임 lockup 레지스트리 (문서 레벨 단일 배열, 단일 소스).
   *
   * omit-when-empty: lockup이 하나도 없으면 이 필드 자체를 방출하지 않는다
   * (lockup 미사용 문서의 직렬화 byte-identity 계약). 의미상 각 lockup은
   * 항상 한 페이지 서브트리 내부에 존재하며 `parentId`가 이를 보장한다.
   *
   * @example
   * ```ts
   * // lockup 미사용 — 필드 생략
   * { pages: [{ width: 257, height: 370, columns: 6, gap: 3, ... }] }
   *
   * // lockup 사용
   * {
   *   pages: [{ id: 'page-1', ... }],
   *   lockups: [{ uid: 'lockup-1', parentId: 'page-1', memberIds: ['a', 'b'] }],
   * }
   * ```
   */
  lockups?: LockupData[];

  /**
   * 명명 스타일 레지스트리 (문서 임베드). omit-when-empty —
   * 정의가 하나도 없으면 직렬화에서 키를 방출하지 않는다.
   * 해석 소스이자 편집기 스타일 콤보의 옵션 소스(단일 소스)다.
   *
   * 문서 내 `name`은 유일하다 — 중복 입력은 `normalizeDocumentData()`가
   * 첫 등장 항목만 유지한다 (결정론적 치유).
   */
  styles?: NamedStyles;

  /**
   * CMYK 색상 스냅샷 (문서 임베드). omit-when-empty.
   * 형식은 기존 `CMYKColorSet`(0-255) 그대로 재사용한다.
   * 화면 해석은 기존 `ColorRegistry` 경로를 그대로 쓴다 — 이 필드는
   * "해석 엔진"이 아니라 "스냅샷 데이터"다.
   */
  colors?: CMYKColorSet;

  /** Mixed Ink Group 정의 목록. omit-when-empty. */
  mixedInkGroups?: MixedInkGroupDef[];

  /** 문서 레벨 Ink Manager 설정. omit-when-undefined. */
  inkManager?: InkManagerConfig;

  /** 마스터 페이지 레지스트리. omit-when-empty */
  masters?: MasterPageData[];

  /** 새 페이지 추가 시 기본 적용할 마스터 ID (`masters[].id`). omit-when-undefined */
  defaultMasterId?: string;

  /**
   * 명명된 목록 정의 레지스트리 (InDesign Define Lists 대응).
   * omit-when-empty: 정의가 없으면 키를 방출하지 않는다 (기존 문서 byte-identity).
   */
  lists?: ListDefinition[];

  /**
   * 텍스트 앵커 레지스트리 (omit-when-empty).
   */
  textAnchors?: TextAnchorData[];

  /**
   * 사용자 정의 상호 참조 형식 레지스트리 (omit-when-empty).
   */
  crossReferenceFormats?: CrossReferenceFormatData[];

  /**
   * 상호 참조 인스턴스 레지스트리 (omit-when-empty).
   */
  crossReferences?: CrossReferenceData[];

  /**
   * 자동 목차 스타일 정의 레지스트리 (omit-when-empty).
   */
  tocStyles?: TocStyleDefinition[];

  /**
   * 생성된 목차 인스턴스 레지스트리 (omit-when-empty).
   */
  tocInstances?: TocInstanceData[];

  /**
   * 색인 토픽 레지스트리 (omit-when-empty).
   */
  indexTopics?: IndexTopicData[];

  /**
   * 색인 마커 레지스트리 (omit-when-empty).
   */
  indexMarkers?: IndexMarkerData[];

  /**
   * 색인 생성 옵션 (omit-when-undefined).
   */
  indexOptions?: IndexGenerateOptions;

  /**
   * 색인 한글 정렬/섹션 모드(패널 + 생성 색인 공통). 기본 'consonant'(자음순 ㄱ..ㅎ). omit-when-default.
   */
  indexSortMode?: IndexKoreanSortMode;

  /**
   * 각주 본문 레지스트리 (omit-when-empty).
   */
  footnotes?: NoteItemData[];

  /**
   * 미주 본문 레지스트리 (omit-when-empty).
   */
  endnotes?: NoteItemData[];

  /**
   * 문서 전역 각주 옵션 (omit-when-undefined).
   */
  footnoteOptions?: FootnoteOptions;

  /**
   * 문서 전역 미주 옵션 (omit-when-undefined).
   */
  endnoteOptions?: EndnoteOptions;

  /**
   * @internal 런타임 전용 — 마스터 편집 뷰에서 변수 토큰(`pageNumber`, `pageCount`, `sectionName`)을
   * `[쪽번호]`, `[전체쪽수]`, `[섹션이름]`으로 표시하기 위한 문맥 오버라이드. 직렬화 금지.
   */
  _masterVariableContext?: PageVariableContext;
};

/**
 * 문서 레벨 명명 목록 정의 (InDesign Define Lists 대응).
 * `DocumentData.lists[]`에 저장된다.
 */
export type ListDefinition = {
  /** 목록 이름 (문서 내 유일 키, 공백 트림) */
  name: string;

  /**
   * 서로 다른 텍스트 프레임/스토리 간 번호 연속 여부.
   * 생략 시 `true` (문서 전체에서 번호 연속). `false`면 각 스토리/프레임마다 1부터 시작.
   */
  continueAcrossStories?: boolean;

  /**
   * 페이지 경계를 넘어 번호를 이어갈지 여부.
   * 생략 시 `true`. `false`면 새 페이지에 진입할 때 카운터를 리셋.
   */
  continueAcrossPages?: boolean;

  /**
   * 북 문서 경계를 넘어 번호를 이어갈지 여부.
   * 생략 시 `false` (기존 문서 무변화). `true`면 앞 문서의 최종 카운터를 이어받는다.
   */
  continueAcrossBook?: boolean;
};


/** FrameData 재수출 (정규화 계약 문서용 — 실제 소비는 page.type.ts). */
export type { FrameData };

/**
 * lockup 사용자 명령 거부 코드 (§6.1).
 *
 * 로드/외부 데이터 경로는 이 코드를 사용하지 않는다 — 그 경로는 throw 없이
 * 엔트리를 폐기해 치유한다.
 */
export type LockupErrorCode =
  | 'LOCKUP_TOO_FEW'
  | 'LOCKUP_PARENT_MISMATCH'
  | 'LOCKUP_POSITION_MISMATCH'
  | 'LOCKUP_ROLE_FORBIDDEN'
  | 'LOCKUP_ALREADY_MEMBER'
  | 'LOCKUP_NESTED'
  | 'LOCKUP_CROSSPAGE_MEMBER'
  | 'LOCKUP_NO_PARENT'
  | 'LOCKUP_FIT_REJECTED';

/** lockup 생성/변환 검증 결과. */
export type LockupValidationResult =
  | { ok: true }
  | { ok: false; code: LockupErrorCode };
