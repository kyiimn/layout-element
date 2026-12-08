import { CMYKColorSet, NamedStyles, ParagraphStyle, TextStyle } from "../style";
import { FrameData } from "./frame.type";
import type { MasterPageData, PageVariableContext } from "./master-page.type";
import { PageData, PageGuide } from "./page.type";
import { StoryData, TableStoryData } from "./thread.type";
import type {
  CrossReferenceData,
  CrossReferenceFormatData,
  TextAnchorData,
} from "./cross-reference.type";
import type { TocInstanceData, TocStyleDefinition } from "./toc.type";
import type {
  IndexGenerateOptions,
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
   * 페이지 시작 방향 — 페이지 흐름이 펼침면 그리드의 어느 쪽에서 시작하는지.
   * - `'right'`: recto 시작 (기본값) — 1페이지 앞에 `spreadPages - 1`개의
   *   빈 슬롯을 두고 첫 행 우측 끝에서 시작한다.
   * - `'left'`: verso 시작 — 1페이지가 첫 슬롯을 채우고 행이 가득 차게
   *   이어진다.
   * 펼침면(spread) 계산의 기준이 된다. 상속값이 아니라 문서 기준값이다.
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
};

/** lockup 검증 중 수집한 프레임 위치 정보 (부모·조상 체인). */
import { collectFrameLocations, normalizeLockupRegistry, rewritePages } from "./lockup-data";

/**
 * 명명 스타일 레지스트리 입력을 정규화한다 (omit-when-empty + name 중복 치유).
 *
 * `name`은 문서 내 유일해야 한다. 중복 입력은 첫 등장 항목만 유지하고
 * 나머지는 폐기한다 (결정론적 — 배열 순서 기준). `undefined`/빈 배열은
 * `undefined`를 반환해 직렬화 시 키를 방출하지 않게 한다.
 *
 * @param raw - 정규화 전 스타일 레지스트리 입력
 * @returns name이 유일하게 정규화된 스타일 배열, 입력이 비어 있으면 undefined
 * @throws 없음 — 잘못된 엔트리는 폐기로 치유한다
 */
function normalizeNamedStyles(raw: unknown): NamedStyles | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;

  const seen = new Set<string>();
  const result: NamedStyles = [];

  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const rawEntry = entry as { name?: unknown; type?: unknown };
    const name = rawEntry.name;
    if (typeof name !== "string" || name.length === 0) continue;

    let normalizedEntry = entry as NamedStyles[number];
    let effectiveType: "paragraph" | "character" = "paragraph";
    if (rawEntry.type === "character") {
      effectiveType = "character";
    } else if (rawEntry.type !== undefined && rawEntry.type !== "paragraph") {
      console.warn(`[named-style] invalid style type "${String(rawEntry.type)}" for "${name}" — treating as "paragraph"`);
      const copy = { ...normalizedEntry };
      delete copy.type;
      normalizedEntry = copy;
    }

    const key = `${effectiveType}\0${name}`;
    if (seen.has(key)) {
      console.warn(`[named-style] duplicate ${effectiveType} style name "${name}" — keeping first occurrence`);
      continue;
    }
    seen.add(key);

    if (normalizedEntry.nextStyle !== undefined) {
      const trimmedNext = typeof normalizedEntry.nextStyle === "string"
        ? normalizedEntry.nextStyle.trim()
        : "";
      if (effectiveType === "character" || trimmedNext.length === 0) {
        const { nextStyle: _omitNext, ...rest } = normalizedEntry;
        normalizedEntry = rest;
      } else if (trimmedNext !== normalizedEntry.nextStyle) {
        normalizedEntry = { ...normalizedEntry, nextStyle: trimmedNext };
      }
    }

    result.push(normalizedEntry);
  }

  return result.length > 0 ? result : undefined;
}

/**
 * 문서 레벨 명명 목록 정의(`DocumentData.lists`)를 정규화한다 (omit-when-empty + name 중복 치유).
 */
function normalizeListDefinitions(raw: unknown): ListDefinition[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;

  const seen = new Set<string>();
  const result: ListDefinition[] = [];

  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const rawEntry = entry as { name?: unknown; continueAcrossStories?: unknown; continueAcrossPages?: unknown };
    if (typeof rawEntry.name !== "string") continue;
    const name = rawEntry.name.trim();
    if (name.length === 0 || seen.has(name)) continue;
    seen.add(name);
    result.push({
      name,
      ...(typeof rawEntry.continueAcrossStories === "boolean" && { continueAcrossStories: rawEntry.continueAcrossStories }),
      ...(typeof rawEntry.continueAcrossPages === "boolean" && { continueAcrossPages: rawEntry.continueAcrossPages }),
    });
  }

  return result.length > 0 ? result : undefined;
}

/**
 * CMYK 색상 스냅샷 입력을 정규화한다 (omit-when-empty).
 *
 * `undefined`/빈 객체는 `undefined`를 반환해 직렬화 시 키를 방출하지 않게
 * 한다. 비어 있지 않은 객체는 그대로 통과한다 (형식 변환 없음).
 *
 * @param raw - 정규화 전 색상셋 입력
 * @returns 비어 있지 않은 색상셋, 입력이 비어 있으면 undefined
 * @throws 없음 — 순수 패스스루/소거
 */
function normalizeColorSet(raw: unknown): CMYKColorSet | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  if (Object.keys(raw).length === 0) return undefined;
  return raw as CMYKColorSet;
}

/**
 * bleed 4면 입력을 정규화한다 (omit-when-zero + 음수/비숫자 → 소거).
 *
 * 0·음수·비숫자는 모두 "bleed 없음"으로 취급해 키를 방출하지 않는다.
 * `width/height`(trim)·`padding`(안전 여백)과 독립이며 레이아웃 좌표에
 * 영향을 주지 않는다 — 순수 소거·클램프다.
 *
 * @param raw - 정규화 전 bleed 필드를 담은 객체 (문서 또는 페이지)
 * @returns bleed > 0인 필드만 남긴 부분 객체, 전부 무효면 빈 객체
 * @throws 없음 — 순수 소거/클램프
 */
function normalizeBleedQuad(
  raw: { bleedTop?: number; bleedRight?: number; bleedBottom?: number; bleedLeft?: number },
): Pick<PageData, 'bleedTop' | 'bleedRight' | 'bleedBottom' | 'bleedLeft'> {
  const positive = (v: number | undefined): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
  const bleedTop = positive(raw.bleedTop);
  const bleedRight = positive(raw.bleedRight);
  const bleedBottom = positive(raw.bleedBottom);
  const bleedLeft = positive(raw.bleedLeft);
  return {
    ...(bleedTop !== undefined && { bleedTop }),
    ...(bleedRight !== undefined && { bleedRight }),
    ...(bleedBottom !== undefined && { bleedBottom }),
    ...(bleedLeft !== undefined && { bleedLeft }),
  };
}

/**
 * outputMode 입력을 정규화한다. `'pages'`·`'spreads'` 외 값은 소거하고 경고한다.
 *
 * @param raw - 정규화 전 outputMode 값
 * @returns 유효한 모드, 무효/미지정이면 undefined (기본 `'pages'` 폴백)
 * @throws 없음 — 무효값은 소거로 치유
 */
function normalizeOutputMode(raw: unknown): 'pages' | 'spreads' | undefined {
  if (raw === 'pages' || raw === 'spreads') return raw;
  if (raw !== undefined) {
    console.warn(`[output-mode] invalid outputMode ${JSON.stringify(raw)} — discarded (default 'pages')`);
  }
  return undefined;
}

function normalizeMasterFrameTree(
  children: FrameData[] | undefined,
  seenPrimary?: Set<'text' | 'image'>,
): FrameData[] | undefined {
  if (!Array.isArray(children) || children.length === 0) return children;
  let changed = false;
  const result: FrameData[] = [];
  for (const frame of children) {
    if (frame._masterProjected === true) {
      changed = true;
      continue;
    }
    let nextFrame = frame;
    let frameCloned = false;
    const ensureCloned = (): FrameData => {
      if (!frameCloned) {
        nextFrame = { ...frame };
        frameCloned = true;
        changed = true;
      }
      return nextFrame;
    };

    if ('primaryFlow' in frame) {
      const pf = frame.primaryFlow;
      if (pf !== 'text' && pf !== 'image') {
        delete ensureCloned().primaryFlow;
      } else if (seenPrimary) {
        if (seenPrimary.has(pf)) {
          console.warn(`[master-page] duplicate primaryFlow "${pf}" on frame "${frame.id ?? ''}" — cleared`);
          delete ensureCloned().primaryFlow;
        } else {
          seenPrimary.add(pf);
        }
      }
    }

    if ('allowMasterOverride' in nextFrame) {
      if (nextFrame.primaryFlow !== undefined || nextFrame.allowMasterOverride !== false) {
        delete ensureCloned().allowMasterOverride;
      }
    }

    if (Array.isArray(frame.children)) {
      const nextNested = normalizeMasterFrameTree(frame.children, seenPrimary);
      if (nextNested !== frame.children) {
        ensureCloned().children = nextNested;
      }
    }
    result.push(nextFrame);
  }
  return changed ? result : children;
}

function normalizePageMasterFields(
  page: PageData,
  validMasterIds: ReadonlySet<string>,
  dedupePrimaryFlow = false,
): PageData {
  const hasMasterKey =
    'masterId' in page ||
    'marginOverridden' in page ||
    'overriddenMasterFrameIds' in page ||
    'detachedMasterFrameIds' in page ||
    'sectionName' in page;
  const seenPrimary = dedupePrimaryFlow ? new Set<'text' | 'image'>() : undefined;
  const strippedChildren = normalizeMasterFrameTree(page.children, seenPrimary);
  const childrenChanged = strippedChildren !== page.children;

  if (!hasMasterKey && !childrenChanged) {
    return page;
  }

  const next: PageData = { ...page };
  if (childrenChanged) {
    next.children = strippedChildren;
  }

  const hasValidMaster =
    typeof next.masterId === 'string' && next.masterId.length > 0 && validMasterIds.has(next.masterId);
  if (!hasValidMaster) {
    delete next.masterId;
  }
  if (!hasValidMaster || next.marginOverridden !== true) {
    delete next.marginOverridden;
  }

  if ((hasValidMaster || dedupePrimaryFlow) && Array.isArray(next.overriddenMasterFrameIds)) {
    const deduped = Array.from(
      new Set(next.overriddenMasterFrameIds.filter((id): id is string => typeof id === 'string' && id.length > 0)),
    );
    if (deduped.length > 0) {
      next.overriddenMasterFrameIds = deduped;
    } else {
      delete next.overriddenMasterFrameIds;
    }
  } else {
    delete next.overriddenMasterFrameIds;
  }

  if (hasValidMaster && Array.isArray(next.detachedMasterFrameIds)) {
    const deduped = Array.from(
      new Set(next.detachedMasterFrameIds.filter((id): id is string => typeof id === 'string' && id.length > 0)),
    );
    if (deduped.length > 0) {
      next.detachedMasterFrameIds = deduped;
    } else {
      delete next.detachedMasterFrameIds;
    }
  } else {
    delete next.detachedMasterFrameIds;
  }

  if (typeof next.sectionName === 'string' && next.sectionName.trim().length > 0) {
    next.sectionName = next.sectionName.trim();
  } else {
    delete next.sectionName;
  }

  return next;
}

/**
 * 페이지 사용자 가이드선 배열을 정규화한다.
 * 유효 엔트리가 없거나 배열이 아니면 `undefined`를 반환해 `omit-when-empty`를 보장한다.
 */
export const normalizePageGuides = (raw: unknown): PageGuide[] | undefined => {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;

  const result: PageGuide[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object') continue;
    const candidate = entry as Partial<PageGuide>;
    if (candidate.axis !== 'x' && candidate.axis !== 'y') continue;
    if (typeof candidate.offsetMm !== 'number' || !Number.isFinite(candidate.offsetMm)) continue;

    let id = typeof candidate.id === 'string' && candidate.id.length > 0 ? candidate.id : '';
    if (!id || seenIds.has(id)) {
      let suffix = 0;
      let fallback = `guide-${i}-${candidate.axis}`;
      while (seenIds.has(fallback)) {
        suffix += 1;
        fallback = `guide-${i}-${candidate.axis}-${suffix}`;
      }
      id = fallback;
    }
    seenIds.add(id);

    const offsetMm = Math.round(candidate.offsetMm * 100) / 100;
    result.push({
      id,
      axis: candidate.axis,
      offsetMm,
      ...(candidate.locked === true && { locked: true }),
    });
  }

  return result.length > 0 ? result : undefined;
};

function normalizeMasters(raw: unknown): MasterPageData[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;

  const seenIds = new Set<string>();
  const validMasters: MasterPageData[] = [];

  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const candidate = entry as Partial<MasterPageData>;
    if (
      typeof candidate.id !== 'string' || candidate.id.length === 0 ||
      typeof candidate.prefix !== 'string' || candidate.prefix.length === 0 ||
      typeof candidate.name !== 'string' || candidate.name.length === 0 ||
      !Array.isArray(candidate.pages) || candidate.pages.length === 0
    ) {
      continue;
    }
    if (seenIds.has(candidate.id)) continue;
    seenIds.add(candidate.id);

    const normalizedPages = candidate.pages.map((slot) => {
      const { bleedTop: _bt, bleedRight: _br, bleedBottom: _bb, bleedLeft: _bl, guides: rawGuides, ...restSlot } = slot;
      const normalizedGuides = normalizePageGuides(rawGuides);
      const withBleed: PageData = {
        ...restSlot,
        ...normalizeBleedQuad(slot),
        ...(normalizedGuides !== undefined && { guides: normalizedGuides }),
      };
      return normalizePageMasterFields(withBleed, new Set(), true);
    });

    const masterCopy: MasterPageData = {
      id: candidate.id,
      prefix: candidate.prefix,
      name: candidate.name,
      ...(typeof candidate.basedOnMasterId === 'string' && candidate.basedOnMasterId.length > 0 && {
        basedOnMasterId: candidate.basedOnMasterId,
      }),
      pages: normalizedPages,
    };

    if (candidate.lockups !== undefined) {
      const { lockups, rewrittenFrames } = normalizeLockupRegistry(candidate.lockups, masterCopy.pages);
      if (lockups.length > 0) {
        masterCopy.lockups = lockups;
        masterCopy.pages = rewritePages(masterCopy.pages, rewrittenFrames);
      }
    }

    validMasters.push(masterCopy);
  }

  if (validMasters.length === 0) return undefined;

  const byId = new Map(validMasters.map((m) => [m.id, m]));
  for (const master of validMasters) {
    if (master.basedOnMasterId === undefined) continue;
    if (master.basedOnMasterId === master.id || !byId.has(master.basedOnMasterId)) {
      console.warn(`[master-page] circular or invalid basedOnMasterId "${master.basedOnMasterId}" on master "${master.id}" — cleared`);
      delete master.basedOnMasterId;
      continue;
    }
    // 사이클 검사: master → parent → ...
    const visited = new Set<string>([master.id]);
    let currId: string | undefined = master.basedOnMasterId;
    while (currId !== undefined) {
      if (visited.has(currId)) {
        console.warn(`[master-page] circular or invalid basedOnMasterId "${master.basedOnMasterId}" on master "${master.id}" — cleared`);
        delete master.basedOnMasterId;
        break;
      }
      visited.add(currId);
      currId = byId.get(currId)?.basedOnMasterId;
    }
  }

  return validMasters;
}

/**
 * 문서 데이터를 신형(페이지 모델)으로 정규화한다.
 *
 * 단일 소스 규칙: DOM `data` setter와 `DocumentEngine` 양쪽이 이 함수를 공유한다.
 * - `pages`가 있으면 그대로 반환 (신형).
 * - `pages`가 없고 `children`(레거시 PageData 배열)이 있으면 1원소 pages로 래핑.
 *   레거시 루트의 `stories`·전역 스타일은 문서 속성으로 승격되어 그대로 유지되며,
 *   **geometry 전체(width/height/columns/gap/padding 4면)가 pages[0]에 복사된다**
 *   (레거시 루트의 padding은 면(페이지) 속성이다 — 누락되면 페이지 그리드가
 *   좌측 0부터 시작해 컬럼 폭 합계보다 남은 폭이 전부 우측 여백으로 보이는
 *   좌표 붕괴가 발생한다. 인쇄(pdf-gen)도 같은 정규화를 거치므로 인쇄
 *   패리티까지 무너뜨린다).
 * - 양쪽 모두 없으면 `pages: []`.
 *
 * lockup 레지스트리도 이 함수에서 검증·치유한다: 유효하지 않은 엔트리는
 * drop하고, 유효 엔트리 기준으로 프레임 `lockupId`를 정합하며, `memberIds`를
 * 부모 `children` 순서로 재정렬한다. lockup이 하나도 없으면 `lockups` 필드를
 * 방출하지 않는다 (byte-identity 계약).
 *
 * 원본 객체는 변경하지 않는다 (순수 함수).
 *
 * @param raw - 정규화 전 문서 데이터 (레거시 또는 신형)
 * @returns 정규화된 신형 문서 데이터 (pages 필드 보장)
 * @throws 없음 — 잘못된 lockup은 폐기로 치유한다
 *
 * @example
 * ```ts
 * // 레거시 입력 — children이 padding·geometry와 함께 pages로 래핑된다
 * normalizeDocumentData({ width: 257, height: 370, columns: 6, gap: 3,
 *   paddingLeft: 10, paddingRight: 10, paragraphStyle: {}, textStyle: {},
 *   children: [frame] });
 * // → { pages: [{ width: 257, paddingLeft: 10, ..., children: [frame] }] }
 *
 * // 신형 입력 — 무변경 반환
 * normalizeDocumentData({ pages: [{ width: 257, ... }] });
 * // → { pages: [{ width: 257, ... }] }
 * ```
 */
export function normalizeDocumentData(raw: DocumentData): Required<Pick<DocumentData, "pages">> & DocumentData {
  const base: Required<Pick<DocumentData, "pages">> & DocumentData = raw.pages !== undefined
    ? { ...raw, pages: raw.pages, pageStart: raw.pageStart ?? 'right', spreadPages: raw.spreadPages ?? 1 }
    : (() => {
        const legacyChildren = raw.children ?? [];
        const legacy = raw as DocumentData & {
          width?: number; height?: number;
          columns?: number | number[]; gap?: number | number[];
        };
        return {
          ...raw,
          pageStart: raw.pageStart ?? 'right',
          spreadPages: raw.spreadPages ?? 1,
          pages: [{
            width: legacy.width ?? 0,
            height: legacy.height ?? 0,
            paddingTop: raw.paddingTop,
            paddingRight: raw.paddingRight,
            paddingBottom: raw.paddingBottom,
            paddingLeft: raw.paddingLeft,
            columns: legacy.columns ?? 1,
            gap: legacy.gap ?? 0,
            paragraphStyle: raw.paragraphStyle ?? {},
            textStyle: raw.textStyle ?? {},
            children: legacyChildren,
          }],
        };
      })();

  const normalizedStyles = normalizeNamedStyles(raw.styles);
  const normalizedColors = normalizeColorSet(raw.colors);
  const normalizedLists = normalizeListDefinitions(raw.lists);
  if (typeof base.styleName === 'string' && base.styleName.trim().length > 0) {
    base.styleName = base.styleName.trim();
  } else {
    delete base.styleName;
  }
  if (normalizedStyles !== undefined) base.styles = normalizedStyles;
  else delete base.styles;
  if (normalizedColors !== undefined) base.colors = normalizedColors;
  else delete base.colors;
  if (normalizedLists !== undefined) base.lists = normalizedLists;
  else delete base.lists;

  if (Array.isArray(base.textAnchors) && base.textAnchors.length > 0) {
    base.textAnchors = base.textAnchors;
  } else {
    delete base.textAnchors;
  }
  if (Array.isArray(base.crossReferenceFormats) && base.crossReferenceFormats.length > 0) {
    base.crossReferenceFormats = base.crossReferenceFormats;
  } else {
    delete base.crossReferenceFormats;
  }
  if (Array.isArray(base.crossReferences) && base.crossReferences.length > 0) {
    base.crossReferences = base.crossReferences;
  } else {
    delete base.crossReferences;
  }
  if (Array.isArray(base.tocStyles) && base.tocStyles.length > 0) {
    base.tocStyles = base.tocStyles;
  } else {
    delete base.tocStyles;
  }
  if (Array.isArray(base.tocInstances) && base.tocInstances.length > 0) {
    base.tocInstances = base.tocInstances;
  } else {
    delete base.tocInstances;
  }
  if (Array.isArray(base.indexTopics) && base.indexTopics.length > 0) {
    base.indexTopics = base.indexTopics;
  } else {
    delete base.indexTopics;
  }
  if (Array.isArray(base.indexMarkers) && base.indexMarkers.length > 0) {
    base.indexMarkers = base.indexMarkers;
  } else {
    delete base.indexMarkers;
  }
  if (base.indexOptions === undefined) {
    delete base.indexOptions;
  }
  if (Array.isArray(base.footnotes) && base.footnotes.length > 0) {
    base.footnotes = base.footnotes;
  } else {
    delete base.footnotes;
  }
  if (Array.isArray(base.endnotes) && base.endnotes.length > 0) {
    base.endnotes = base.endnotes;
  } else {
    delete base.endnotes;
  }
  if (base.footnoteOptions === undefined) {
    delete base.footnoteOptions;
  }
  if (base.endnoteOptions === undefined) {
    delete base.endnoteOptions;
  }

  const normalizedBleed = normalizeBleedQuad(base);
  if (normalizedBleed.bleedTop !== undefined) base.bleedTop = normalizedBleed.bleedTop;
  else delete base.bleedTop;
  if (normalizedBleed.bleedRight !== undefined) base.bleedRight = normalizedBleed.bleedRight;
  else delete base.bleedRight;
  if (normalizedBleed.bleedBottom !== undefined) base.bleedBottom = normalizedBleed.bleedBottom;
  else delete base.bleedBottom;
  if (normalizedBleed.bleedLeft !== undefined) base.bleedLeft = normalizedBleed.bleedLeft;
  else delete base.bleedLeft;

  const normalizedMode = normalizeOutputMode(base.outputMode);
  if (normalizedMode !== undefined) base.outputMode = normalizedMode;
  else delete base.outputMode;

  const normalizedMasters = normalizeMasters(raw.masters);
  if (normalizedMasters !== undefined) base.masters = normalizedMasters;
  else delete base.masters;

  const validMasterIds = new Set((normalizedMasters ?? []).map((m) => m.id));
  if (typeof base.defaultMasterId !== 'string' || !validMasterIds.has(base.defaultMasterId)) {
    delete base.defaultMasterId;
  }
  if ('_masterVariableContext' in base) {
    delete base._masterVariableContext;
  }

  // 페이지 단위 bleed 및 마스터 필드 정규화 (§3.1·§3.2) — 문서 최상위 bleed와 동일한
  // omit-when-zero·음수/비숫자 소거를 각 면에 적용한다. bleed/마스터 없는 페이지는
  // 키를 추가하지 않아 byte-identity를 유지한다.
  base.pages = base.pages.map((page) => {
    // bleed 키를 먼저 구조분해로 제거한 뒤 정규화 결과만 재조립한다.
    // `{...page, ...bleed}`는 normalizeBleedQuad가 생략한 0/음수 키를 page에
    // 잔존시키므로(M-3-1), omit-when-zero 계약을 보장할 수 없다.
    const { bleedTop: _bt, bleedRight: _br, bleedBottom: _bb, bleedLeft: _bl, guides: rawGuides, styleName: rawPageStyleName, ...restPage } = page;
    const normalizedGuides = normalizePageGuides(rawGuides);
    const normalizedPageStyleName = typeof rawPageStyleName === 'string' && rawPageStyleName.trim().length > 0
      ? rawPageStyleName.trim()
      : undefined;
    const withBleed: PageData = {
      ...restPage,
      ...(normalizedPageStyleName !== undefined && { styleName: normalizedPageStyleName }),
      ...normalizeBleedQuad(page),
      ...(normalizedGuides !== undefined && { guides: normalizedGuides }),
    };
    return normalizePageMasterFields(withBleed, validMasterIds);
  });

  if ('tableStories' in base) {
    if (!Array.isArray(base.tableStories)) {
      delete base.tableStories;
    } else {
      const validStories = base.tableStories.filter(
        (s) => s && Array.isArray(s.frameIds) && s.frameIds.length > 0,
      );
      if (validStories.length === 0) {
        delete base.tableStories;
      } else {
        base.tableStories = validStories;
      }
    }
  }

  const pages = base.pages;
  const locations = collectFrameLocations(pages);
  const rawLockups: unknown = raw.lockups;
  const hasLockupMetadata = rawLockups !== undefined
    || [...locations.values()].some(location =>
      location.frame.lockupId !== undefined || 'lockupId' in location.frame);

  if (!hasLockupMetadata && !('lockups' in base)) return base;

  const { lockups, rewrittenFrames, discarded } = normalizeLockupRegistry(rawLockups, pages);
  if (discarded > 0) {
    console.warn(`[lockup] dropped ${discarded} invalid lockup ${discarded === 1 ? 'entry' : 'entries'}`);
  }

  const nextPages = rewritePages(pages, rewrittenFrames);
  const withoutLockups = { ...base };
  delete withoutLockups.lockups;
  if (lockups.length > 0) withoutLockups.lockups = lockups;
  withoutLockups.pages = nextPages;
  return withoutLockups;
}

/**
 * 레거시 판정. 레거시 입력(페이지 개념 없는 단일 캔버스)이면 true.
 * 판정 근거: `pages` 필드 부재. `children`이 PageData 배열이었던 0.x 입력만
 * 레거시로 간주한다.
 *
 * @param raw - 판정 대상 문서 데이터
 * @returns 레거시 형태이면 true
 */
export function isLegacyDocumentData(raw: DocumentData): boolean {
  return raw.pages === undefined && raw.children !== undefined;
}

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
