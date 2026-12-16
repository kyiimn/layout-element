import type { TextStyle, ParagraphStyle } from "../style";
import type { FrameData, FrameRole } from "../layout/frame.type";
import type { IndexGenerateOptions } from "../layout/index-entry.type";
import type { TocStyleDefinition } from "../layout/toc.type";
import type { LayoutFrameElement } from "@/components/layout/frame.element";
import type { LayoutTextFrameElement } from "@/components/layout/text-frame.element";
import type { LayoutPageElement } from "@/components/layout/page.element";
import type { LayoutTableCellElement } from "@/components/layout/td.element";

/**
 * Place Gun으로 장전할 컨텐츠의 종류.
 *
 * - `'text'`: 텍스트 단락. 클릭 위치의 textFrame 요소에 텍스트를 주입한다.
 * - `'image'`: 이미지. 클릭 위치의 image 요소에 이미지 URL을 주입한다.
 * - `'element'`: 요소 패턴. 클릭 위치에 FrameData 트리를 주입한다.
 * - `'style'`: 스타일 패턴. 클릭한 textFrame에 텍스트/문단 스타일을 주입한다.
 * - `'story'`: 파생 스토리(목차·색인). 배치 커밋 시점에 목차/색인을 (재)생성한다.
 *
 * @readonly
 */
export type PlaceGunContentType = 'text' | 'image' | 'element' | 'style' | 'story';

/**
 * Place Gun 항목의 세부 종류. 이미지/광고의 URL 패턴을 결정한다.
 *
 * - `'article'`: 기사. `contentType === 'text'`와 함께 사용.
 * - `'image'`: 이미지. `contentType === 'image'`와 함께 사용.
 * - `'ad'`: 광고. `contentType === 'image'`와 함께 사용.
 * - `'element'`: 요소 패턴. `contentType === 'element'`와 함께 사용.
 * - `'style'`: 스타일 패턴. `contentType === 'style'`와 함께 사용.
 * - `'toc'`: 목차 스토리. `contentType === 'story'`와 함께 사용.
 * - `'index'`: 색인 스토리. `contentType === 'story'`와 함께 사용.
 *
 * @readonly
 */
export type PlaceGunSubType = 'article' | 'image' | 'ad' | 'element' | 'style' | 'toc' | 'index';

/**
 * 기사 컨텐츠의 본문 데이터.
 */
export type ArticleContent = {
  /** 기사 고유 식별자. */
  uid: string;
  /** 기사 제목. */
  title: string;
  /** 기사 본문 텍스트. */
  body: string;
  /** 기자명(검별). 빈 문자열일 수 있다. 주입 시 본문 맨 뒤에 `\t{byline}`으로 결합되어 주입된다. */
  byline: string;
};

/**
 * 이미지/광고 컨텐츠의 본문 데이터.
 */
export type ImageContent = {
  /** 이미지/광고 고유 식별자. */
  uid: string;
  /** 이미지/광고 설명 (캡션). */
  caption: string;
  /** 이미지/광고 접근 URL. */
  url: string;
  /** 원본 이미지 너비 (픽셀). */
  width: number;
  /** 원본 이미지 높이 (픽셀). */
  height: number;
  /** 이미지 해상도 (DPI). */
  dpi: number;
};

/**
 * 요소 패턴 컨텐츠의 본문 데이터.
 *
 * 저장된 FrameData 트리와 position 정보를 포함한다.
 * 주입 시 position에 따라 클릭 위치를 기준으로 좌표를 계산한다.
 */
export type ElementPatternContent = {
  /** 패턴 고유 식별자. */
  uid: string;
  /** 저장된 FrameData (id 제거됨, 최상위 left/top=0). */
  frameData: FrameData;
  /** 프레임 배치 모드. */
  position: 'static' | 'absolute';
};

/**
 * 스타일 패턴 컨텐츠의 본문 데이터.
 *
 * 주입 시 클릭한 textFrame의 textStyle/paragraphStyle을 덮어쓴다.
 */
export type StylePatternContent = {
  /** 패턴 고유 식별자. */
  uid: string;
  /** 주입할 텍스트 스타일. */
  textStyle: Partial<TextStyle>;
  /** 주입할 문단 스타일. */
  paragraphStyle: Partial<ParagraphStyle>;
};

/**
 * 파생 스토리(목차) Place Gun 배치 콘텐츠. 배치 커밋 시점에 목차를 (재)생성한다.
 */
export type TocStoryPlaceContent = {
  role: "toc";
  tocStyleId: string;
  /** `saveTocStyleAndGenerateToc` Place Gun 대기 시 배치 시점까지 스타일을 스냅샷으로 보관(1 커밋 = 1 Undo). */
  tocStyle?: TocStyleDefinition;
};

/**
 * 파생 스토리(색인) Place Gun 배치 콘텐츠. 배치 커밋 시점에 색인을 (재)생성한다.
 * 옵션은 배치 시점까지 item에 스냅샷으로 보관한다.
 */
export type IndexStoryPlaceContent = {
  role: "index";
  options: IndexGenerateOptions;
};

/**
 * 파생 스토리(목차·색인) Place Gun 배치 콘텐츠.
 */
export type StoryPlaceContent = TocStoryPlaceContent | IndexStoryPlaceContent;

/**
 * Place Gun에 장전된 단일 컨텐츠 항목.
 *
 * InDesign의 Place Gun 개념을 차용하여, 메모리에 순차적으로 장전된
 * 컨텐츠를 문서 위에서 클릭할 때마다 하나씩 배치한다.
 * 리스트의 맨 앞(index 0)이 "다음으로 쏠 항목"이다.
 *
 * @example
 * ```ts
 * const articleItem: PlaceGunItem = {
 *   contentType: 'text',
 *   subType: 'article',
 *   title: '기사 제목',
 *   sourceId: 'article-123',
 *   content: { uid: 'article-123', title: '기사 제목', body: '오늘의 뉴스...' },
 * };
 *
 * const imageItem: PlaceGunItem = {
 *   contentType: 'image',
 *   subType: 'image',
 *   title: '사진 제목',
 *   sourceId: 'img-456',
 *   content: { uid: 'img-456', caption: '캡션 설명', url: '/storage/image/img-456?variant=work' },
 * };
 * ```
 */
export type PlaceGunItem = {
  /** 컨텐츠 종류 (text, image, element, style, story). */
  contentType: PlaceGunContentType;
  /** 세부 종류. URL 패턴 결정에 사용. */
  subType: PlaceGunSubType;
  /** 패널에 표시할 항목 제목. */
  title: string;
  /** 원본 컨텐츠의 고유 식별자 (API ID, 파일 경로 등). */
  sourceId: string;
  /**
   * 컨텐츠 본문 데이터.
   * - `contentType === 'text'`: {@link ArticleContent} (uid, title, body).
   * - `contentType === 'image'`: {@link ImageContent} (uid, caption).
   * - `contentType === 'element'`: {@link ElementPatternContent} (uid, frameData, position).
   * - `contentType === 'style'`: {@link StylePatternContent} (uid, textStyle, paragraphStyle).
   * - `contentType === 'story'`: {@link StoryPlaceContent} (role, tocStyleId / indexId).
   */
  content: ArticleContent | ImageContent | ElementPatternContent | StylePatternContent | StoryPlaceContent;
};

/**
 * Place Gun 상태 변경 이벤트의 상세 정보.
 *
 * `placeGunChange` 이벤트 리스너로 전달되며, 항목 리스트나 일시정지
 * 상태가 변경되었을 때 디스패치된다.
 */
export type PlaceGunChangeEventDetail = {
  /** 변경 후 장전된 항목 리스트 (얕은 복사). */
  items: PlaceGunItem[];
  /** 변경 후 일시정지 여부. */
  paused: boolean;
};

/**
 * `placeGunBefore` 이벤트의 상세 정보.
 *
 * Place Gun 항목이 frame에 주입되기 **직전**에 디스패치된다.
 * 호스트 프로그램은 이 이벤트를 수신하여 주입 전 사전 작업(로그 기록,
 * 검증, UI 피드백 등)을 수행할 수 있다.
 *
 * @example
 * ```ts
 * manager.addEventListener('placeGunBefore', (event) => {
 *   const detail = event.placeGunBeforeDetail!;
 *   console.log('주입 예정:', detail.item.title, '→ frame:', detail.frame.id);
 * });
 * ```
 */
export type PlaceGunBeforeEventDetail = {
  /** 주입할 Place Gun 항목. */
  item: PlaceGunItem;
  /** 주입 대상 frame 요소. */
  frame: HTMLElement;
};

/**
 * `placeGunAfter` 이벤트의 상세 정보.
 *
 * Place Gun 항목이 frame에 주입된 **직후**에 디스패치된다.
 * 주입 성공 여부와 주입된 항목/frame 정보를 포함한다.
 *
 * @example
 * ```ts
 * manager.addEventListener('placeGunAfter', (event) => {
 *   const detail = event.placeGunAfterDetail!;
 *   console.log('주입 완료:', detail.item.title, '→ frame:', detail.frame.id, '성공:', detail.success);
 * });
 * ```
 */
export type PlaceGunAfterEventDetail = {
  /** 주입된 Place Gun 항목. */
  item: PlaceGunItem;
  /** 주입 대상 frame 요소. */
  frame: HTMLElement;
  /** 주입 성공 여부. 매칭 실패 시 `false`. */
  success: boolean;
};
/**
 * Headless 배치가 받는 대상 요소.
 *
 * 문서 내 `x-layout-frame` / `x-layout-page` / `x-layout-td` 중 하나다.
 * 공개 API(`EditManager.planPlaceGunItem`/`placeGunItem`)는 id 문자열만 받으므로
 * 테이블 셀(id 없음)은 클릭 경로가 요소를 직접 전달할 때만 대상이 된다.
 */
export type PlaceGunTargetElement =
  | LayoutFrameElement
  | LayoutPageElement
  | LayoutTableCellElement;

/**
 * 배치 모드 — 주입 분기의 기계 판독형 이름.
 *
 * `planItem`이 계산한 3-case 분기 결과를 호출자가 문자열로 판정할 수 있게 한다.
 */
export type PlaceGunPlaceMode =
  | "article-group"    // 조상 group-article → 자손 title/body
  | "article-role"     // 대상 role === title | body
  | "article-fallback" // 그 외 → 첫 textFrame 본문
  | "image-group"      // 조상 group-image → 자손 image/caption
  | "image-role"       // 대상 role === image | caption
  | "image-fallback"   // 그 외 → image 요소 + 캡션
  | "ad-group"         // image와 동일 경로, subType 'ad'
  | "ad-role"
  | "ad-fallback"
  | "style"
  | "element"
  | "story"
  | "story-bind"
  | "unsupported";

/**
 * 계획 실패 사유.
 *
 * - `'unsupported-content'`: text/image/element/style/story 외 contentType
 * - `'unsupported-target'`: resolve된 요소가 contentType 요구와 불일치
 * - `'unknown-target'`: targetId resolve 실패
 * - `'no-content-element'`: 대상에 주입 가능한 textFrame/image 요소가 없음
 * - `'locked'`: 대상 frame `lock === true`
 * - `'hidden'`: 대상 frame `visible === false`
 */
export type PlaceGunPlanFailureReason =
  | "unsupported-content"
  | "unsupported-target"
  | "unknown-target"
  | "no-content-element"
  | "locked"
  | "hidden";

/**
 * text/image plan의 주입 대상 한 건.
 *
 * `frame`은 주입으로 내용/`contentUid`가 갱신될 frame이고, `role`은 group/role
 * 분기에서 판정된 역할이다. `contentKind`는 주입될 내용 종류를 나타낸다.
 */
export type PlaceGunPlanTarget = {
  /** 주입 대상 frame. */
  frame: LayoutFrameElement;
  /** group/role 분기에서 판정된 역할. fallback 대상은 생략된다. */
  role?: FrameRole;
  /** 주입될 내용 종류. */
  contentKind: "title" | "body" | "image" | "caption" | "fallback";
};

/**
 * text/image plan이 공유하는 필드.
 *
 * `kind`만 다르고 나머지 계획 정보는 동일하다. 두 멤버를 분리해 `kind` 판별
 * (discriminated union)이 정확히 동작하도록 한다.
 */
type PlaceGunInjectPlanBase = {
  mode: PlaceGunPlaceMode;
  /** group 모드일 때 조상 group frame. 호출자의 groupMember 중복 검사용. */
  groupFrame?: LayoutFrameElement;
  /** 주입될 (frame, role) 목록. 호출자는 frame.contentUid/groupMember를 읽어 충돌 판정. */
  targets: PlaceGunPlanTarget[];
  /** group 모드에서 주입 가능한 요소가 없는 role. 호출자의 requireRole 정책에 사용. */
  missingRoles: FrameRole[];
};

/**
 * `planItem` 결과 — 문서를 변경하지 않는다.
 *
 * `ok: true`인 경우 kind별로 계획 정보가 다르다.
 *
 * @example
 * ```ts
 * const plan = manager.planPlaceGunItem('frame-body', articleItem);
 * if (plan.ok && plan.kind === 'text') {
 *   // plan.targets: 주입될 frame 목록, plan.missingRoles: 누락 role
 * }
 * ```
 */
export type PlaceGunContentPlan =
  | ({ ok: true; kind: "text" } & PlaceGunInjectPlanBase)
  | ({ ok: true; kind: "image" } & PlaceGunInjectPlanBase)
  | {
      ok: true;
      kind: "style";
      mode: "style";
      target: { frame: LayoutFrameElement; textFrame: LayoutTextFrameElement };
    }
  | {
      ok: true;
      kind: "element";
      mode: "element";
      container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement;
      /** item.content.frameData를 컨테이너에 clamp한 생성 rect. */
      rect: { left: number; top: number; width: number; height: number };
      position: "static" | "absolute";
    }
  | { ok: true; kind: "story"; mode: "story"; container: LayoutPageElement }
  | { ok: true; kind: "story"; mode: "story-bind"; frame: LayoutFrameElement; textFrame: LayoutTextFrameElement }
  | {
      ok: false;
      reason: PlaceGunPlanFailureReason;
      message: string;
    };

/** `_placeTocStory`/`_placeIndexStory`가 소비하는 파생 스토리 배치 계획. */
export type PlaceGunTocStoryPlan =
  | { mode: "story"; container: LayoutPageElement; pointMm?: { x: number; y: number } }
  | { mode: "story-bind"; frame: LayoutFrameElement; textFrame: LayoutTextFrameElement };

/**
 * `placeItem` 결과 — 실제 주입/생성 후 반환한다.
 *
 * `placed === false`이면 문서는 변경되지 않았다.
 */
export type PlaceGunPlaceResult = {
  /** 주입/생성 성공 여부. */
  placed: boolean;
  /** 배치한 컨텐츠 kind. */
  kind: "text" | "image" | "element" | "style" | "story";
  /** 원본 항목의 subType. */
  subType: PlaceGunSubType;
  /** 판정된 배치 모드. 실패 시 `'unsupported'`. */
  mode: PlaceGunPlaceMode;
  /** 원본 항목의 sourceId. */
  sourceId: string;
  /** 주입으로 갱신된 기존 프레임 id (contentUid가 기록된 프레임). */
  affectedFrameIds: string[];
  /** element 패턴 또는 story 배치로 새로 생성된 프레임 id. */
  createdFrameIds: string[];
  /** plan에서 계산된 missingRoles 사본. */
  missingRoles: FrameRole[];
};
