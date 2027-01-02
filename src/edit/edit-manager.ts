import { LayoutTextFrameElement } from "@/components/layout/text-frame.element";
import { DocumentEngine, TextFrameEngine, TableEngine, FrameEngine, checkTextWrapMm, pairGutterMm, findStoryFrameSlot, linkStoryFrames, splitStory, unlinkStoryFrame, overrideMasterFrameOnPage, resolvePageSlotPos, mergeCoupledTextColorLayer } from "@/engine";
import { LayoutPageElement } from "@/components/layout/page.element";
import { LayoutFrameElement } from "@/components/layout/frame.element";
import { LayoutTableCellElement } from "@/components/layout/td.element";
import { LayoutTableElement } from "@/components/layout/table.element";
import { queryAllAcrossLightAndShadow, queryFirstAcrossLightAndShadow } from "@/utils/host-context";
import type { EditManagerHost } from "./edit-manager-host";
import type { TextEditController, CurrentStyle } from "./text-edit-controller";
import type { TextInlineStyle, TextStyle, ParagraphStyle, NamedStyleDefinition } from "@/types/style";
import { clearInlineStyleOverridesInRange, inlineToPlain, plainToInline, normalizeRunMap, resolvePatchAgainstInherit, stripRunFields, applyStyleToRange, applyCharacterStyleNameToRange, adjustMetricInRunMap, toggleStyleInRunMap, getBlockRangeForOffsets, type NumericInlineMetricField, type RunEntry, type RunMap } from "./run-map";
import {
  adjustMetricValue,
  applyParagraphBlockOverlay,
  applyParagraphStyleOverridePatch,
  applyStyleNameThenNextToBlocks,
  extractStyleOverridePayload,
  findOwningHost,
  indentListInBlocks,
  resolveClearCharacterStyleOverrideRange,
  resolveClearParagraphOverrideInlineRange,
  resolveTargetBlockRange,
  type CursorBias,
  type PendingStyleTarget,
} from "./core";
import { NotePendingStyle, queryNoteCurrentStyle, queryNoteRunStyleAt } from "./note";
import { footnotePrefixLength, enumerateFootnoteBlocks, enumerateTableFootnoteBlocks, type FootnoteBlockInfo } from "@/engine/footnote-layout";
import { InsertController } from "./insert-controller";
import { LayoutEditController } from "./layout-edit-controller";
import { LayoutSelectionController } from "./layout-selection-controller";
import { PlaceGunController } from "./place-gun-controller";
import { createLogger } from "@/utils/logger";
import { isPositiveFiniteNumber } from "@/engine/color-resolver";
import { ThreadLinkController } from "./thread-link-controller";
import { threadtextFrameCoverage, filterTopLevelLayouts, findStoryByTextFrameId, resolveThreadFocusTarget } from "./edit-manager-introspect";
import { clipRangeTotextFrame, computeThreadSelectionMaskRects, clampOffsetToThreadChain, findThreadByTextFrameId, mapPointToThreadtextFrames, type ThreadtextFrameHit } from "./thread-selection";
import type { LayoutSelectionElement } from "@/components/edit/selection.element";
import { SelectionRange } from "@/types/edit";
import type { StorySelectionState } from "@/types/edit";
import type { InsertMode, InsertEventDetail, InsertPreviewDetail, InsertPosition, LayoutEditType, LayoutEditModeInput, LayoutAddEventDetail, LayoutRemoveEventDetail, EditModeState, FramePropertyChangeEventDetail, ContextMenuEventDetail, MasterAutoOverrideRequest, MasterPrimaryActivateDetail, PlaceGunItem, PlaceGunChangeEventDetail, PlaceGunBeforeEventDetail, PlaceGunAfterEventDetail, PlaceGunTargetElement, PlaceGunContentPlan, PlaceGunPlaceResult, PlaceGunTocStoryPlan, StoryPlaceContent, TocStoryPlaceContent, TableCellSelectionChangeDetail, TableCellSelection, ImagePropertyChangeEventDetail, ThreadChangeEventDetail, ThreadRejectReason, ThreadTarget, ThreadFrameState, LockupChangeEventDetail, ZIndexOrder, ZOrderChangeEventDetail, ZOrderChangeGroup, AlignCapability, AlignSelectedOptions, DistributeSelectedOptions, AlignChangeEventDetail, AlignFrameChangeItem } from "@/types/edit";
import type { PageVariableContext, TextVariableKind } from "@/types/layout/master-page.type";
import type { DataRecord } from "@/types/layout/data-merge.type";
import type { AtomicInlineTokenFields, StoryData, TableStoryData, TableData, PageData } from "@/types";
import type { DocumentData, LockupData, LockupValidationResult, FramePosition, PageGuide, ParagraphBlockStyle, FrameData, TextInlineData, TextAnchorData, CrossReferenceData, CrossReferenceDestinationType, CrossReferenceFormatData, TocInstanceData, TocStyleDefinition, TocGenerateOptions, IndexGenerateOptions, IndexGenerateCallOptions, IndexStoryPlaceContent, IndexKoreanSortMode, IndexMarkerData, IndexPageRangeType, IndexTopicData, EndnoteOptions, FootnoteOptions, NoteItemData, TextHighlightItem, BookDocumentScope } from "@/types";
import { DEFAULT_ENDNOTE_OPTIONS, DEFAULT_FOOTNOTE_OPTIONS } from "@/types";
import { buildCrossPageTransitionDocument, buildDisbandLockupDocument, buildLockupDocument, buildLockupPositionDocument, buildNormalizeZOrderDocument, buildRepositionDocument, buildZOrderDocument, validateLockupCreation as validateLockupCreationInDocument, buildAlignDocument, buildDistributeDocument, computeAlignDeltas, computeDistributeDeltas, computeFrameLocalVisualAabb, computeOwnerBoxes, snapAndClampStaticLockup, buildRowTable, groupFramesIntoAlignUnits, planAlignMemberMove, normalizeDocumentData, normalizePageGuides, pruneOrphanedLongDocEntries as pruneOrphanedLongDocEntriesPure, evaluateCrossReference, updateAllCrossReferences as updateAllCrossReferencesPure, convertCrossReferenceToTextInDocument, generateOrUpdateToc, refreshTocInstances, needsTocPlacement, canonicalizeTocStyle, upsertTocStylePure, generateOrUpdateBookToc, generateOrUpdateIndex, generateOrUpdateBookIndex, needsIndexPlacement,   computeDocumentNoteNumbers, type DocumentNoteNumbers,   syncEndnoteStories, patchEndnoteStoryBody, findNoteReferenceLocation, resolveEndnoteIdAtStoryOffset, collectReferencedNoteIds, collectCrossReferenceHighlightItems, findCrossReferenceTargetLocation, findCrossReferenceSourceLocation, findTextAnchorLocation, resolveCrossReferenceRangeAtOffset, resolveIndexMarkerLocation, resolveIndexMarkerPageTexts, resolveIndexMarkerStatuses, capitalizeIndexTopicLevels, mergeIndexTopics, findIndexOccurrences, type CrossReferenceHighlightToken, type IndexCapitalizeScope, type IndexMarkerStatus } from "@/engine";
import type { RepositionAnchor, SpanTransitionInput, AlignKind, DistributeKind, AlignReference, AlignStaticPolicy, AlignUnitInput, AlignRect } from "@/engine";
import { collectFrameLocations } from "@/types/layout/lockup-data";
import { genUUID } from "@/utils/gen-uuid";
import { clampLockupDelta } from "@/utils/lockup-delta";
import { mmToColumns, mmToColumnsCeil, snapMmToGrid } from "@/utils/static-grid-containment";
import { resolveTextFramePpm } from "@/utils/resolve-paragraph-ppm";
import type { FrameRole } from "@/types/layout";
import { LayoutImageElement } from "@/components/layout/image.element";
import { ImageEditController } from "./image-edit-controller";
import { DEFAULT_SHORTCUT_METRIC_STEPS, INLINE_MARKER_SENTINEL, PARAGRAPH_STYLE_FIELDS, TEXT_INLINE_STYLE_FIELDS, type ShortcutMetricSteps } from "@/constants";
import { normalizeParagraphBlocks, shouldClearParagraphFieldOverride, areStructuredValuesEqual } from "@/engine/style-resolver";
import { applyTransform, inverseTransform, isTranslationOnly } from "@/engine/affine-transform";
import { canonicalizeVariablePlaceholder, resolveVariableContextValue } from "@/engine/master-resolver";
import { deleteRangeFromRunMap, expandRangeOutsideAtomicTokens, insertAtomicTokenIntoContent, isLongDocTokenRun, resolveRunBaseStyleForOffset, runMapFromContent, snapOffsetOutsideAtomicToken, spliceParagraphBlocks } from "./run-map";
import { spliceNoteContent } from "./note-content-splice";
import { NoteTextController } from "./note-text-controller";
import { getMountedPages } from "./snap-context";

const editManagerLogger = createLogger("EditManager");

const DEFAULT_TABLE_CONT_PAGE_WIDTH_MM = 210;
const DEFAULT_TABLE_CONT_PAGE_HEIGHT_MM = 297;
const DEFAULT_TABLE_CONT_PAGE_COLUMNS = 1;
const DEFAULT_TABLE_CONT_PAGE_GAP_MM = 0;
const DEFAULT_TABLE_CONT_FRAME_OFFSET_MM = 10;
const DEFAULT_TABLE_CONT_FRAME_SIZE_MM = 100;

/** 레이아웃 편집 대상 요소 (frame 및 TD) */
export type LayoutElement = LayoutFrameElement | LayoutTableCellElement;

/**
 * 스타일 재정의(Redefine Style) 시 대상에서 추출한 로컬 오버라이드 페이로드.
 */
export type RedefineStylePayload = {
  targetType: 'paragraph' | 'character';
  styleName: string;
  textStylePatch: Partial<TextStyle>;
  paragraphStylePatch: Partial<ParagraphStyle>;
};

/**
 * lockup 커밋 대상 문서 요소의 최소 계약.
 *
 * `_rawData()`는 DOM 현재 상태(프레임 lockupId 포함)를 조립하므로 lockup
 * 구조 변경의 커밋 소스로 사용한다. `data` setter가 문서 1회 커밋이다.
 */
type LockupCommitHost = HTMLElement & {
  _rawData(): DocumentData;
  data: DocumentData;
  engine?: DocumentEngine;
};

/**
 * flatten 순회 컨테이너 최소 계약 (items + localName).
 *
 * frame/td/page/document 요소를 모두 수용한다. `LayoutElement` 공용체를
 * 건드리지 않고 이 파일의 순회 함수 시그니처만 넓힌다.
 */
type FlattenContainer = {
  readonly items: { readonly zIndex: number; readonly localName: string }[];
};

/**
 * 글로벌 편집 관리 이벤트 타입.
 */
const UNRESOLVED_CROSS_REFERENCE_TEXT = "[미해결 참조]";
const AUTO_STORY_FRAME_FALLBACK_PADDING_MM = 15;
const AUTO_STORY_FRAME_MIN_SIZE_MM = 40;
const SHIFT_EXTEND_TRANSFER_WINDOW_MS = 200;
const PAGE_GUTTER_TOLERANCE_PX = 2;
const REPARENT_DELTA_EPSILON_MM = 1e-4;

/** 파생 스토리(목차·색인) 자동 프레임을 페이지 여백에 맞춰 만든다(편집기 배치 전용 — `_ensureStoryHasTextFrame`과 공유). */
const buildAutoStoryFrame = (
  page: PageData,
  tfId: string,
  frameId: string,
  rectOverride?: { left: number; top: number; width: number; height: number },
): FrameData => {
  const padL = page.paddingLeft ?? AUTO_STORY_FRAME_FALLBACK_PADDING_MM;
  const padR = page.paddingRight ?? AUTO_STORY_FRAME_FALLBACK_PADDING_MM;
  const padT = page.paddingTop ?? AUTO_STORY_FRAME_FALLBACK_PADDING_MM;
  const padB = page.paddingBottom ?? AUTO_STORY_FRAME_FALLBACK_PADDING_MM;
  const rect = rectOverride ?? {
    left: padL,
    top: padT,
    width: Math.max(AUTO_STORY_FRAME_MIN_SIZE_MM, page.width - padL - padR),
    height: Math.max(AUTO_STORY_FRAME_MIN_SIZE_MM, page.height - padT - padB),
  };
  return {
    id: frameId,
    type: "frame",
    position: "absolute",
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    children: {
      type: "text-frame",
      id: tfId,
      content: "",
    },
  };
};

/** Place Gun 클릭점에서 페이지 여백까지 이어지는 목차 프레임 — 클릭점은 최소 크기가 들어가도록 클램프한다. */
const buildTocStoryFrameAtPoint = (
  page: PageData,
  tfId: string,
  frameId: string,
  pointMm: { x: number; y: number },
): FrameData => {
  const padR = page.paddingRight ?? AUTO_STORY_FRAME_FALLBACK_PADDING_MM;
  const padB = page.paddingBottom ?? AUTO_STORY_FRAME_FALLBACK_PADDING_MM;
  const left = Math.min(Math.max(pointMm.x, 0), Math.max(0, page.width - AUTO_STORY_FRAME_MIN_SIZE_MM));
  const top = Math.min(Math.max(pointMm.y, 0), Math.max(0, page.height - AUTO_STORY_FRAME_MIN_SIZE_MM));
  return buildAutoStoryFrame(page, tfId, frameId, {
    left,
    top,
    width: Math.max(AUTO_STORY_FRAME_MIN_SIZE_MM, page.width - left - padR),
    height: Math.max(AUTO_STORY_FRAME_MIN_SIZE_MM, page.height - top - padB),
  });
};

export type EditManagerEventType =
  | 'focusChange'
  | 'textChange'
  | 'styleChange'
  | 'selectionStart'
  | 'selectionEnd'
  | 'cursorMove'
  | 'layoutSelectionChange'
  | 'layoutMove'
  | 'layoutResize'
  | 'layoutAdd'
  | 'layoutRemove'
  | 'insert'
  | 'insertCancel'
  | 'modeChange'
  | 'framePropertyChange'
  | 'contextMenu'
  | 'placeGunChange'
  | 'placeGunBefore'
  | 'placeGunAfter'
  | 'cellSelectionChange'
  | 'imageMove'
  | 'imageResize'
  | 'imagePropertyChange'
  | 'threadChange'
  | 'lockupChange'
  | 'zOrderChange'
  | 'masterOverrideRequest'
  | 'masterPrimaryActivateRequest'
  | 'dragPageSpanChange'
  | 'pageGuidesChange'
  | 'alignChange'
  | 'alignKeyObjectChange'
  | 'layoutPreview'
  | 'insertPreview'
  | 'documentMutation'
  | 'noteFocusChange';

/**
 * 드래그·리사이즈 중 실시간 기하 프리뷰 상세 (`layoutPreview` 이벤트).
 */
export type LayoutPreviewDetail = {
  target: LayoutFrameElement;
  position: FramePosition;
  left: number;
  top: number;
  width: number;
  height: number;
  rotation?: number;
};

/**
 * 글로벌 편집 관리 이벤트.
 */
export type EditManagerEvent = {
  /** 이벤트 타입 */
  type: EditManagerEventType;
  /** 이벤트가 발생한 단락 요소 (포커스된 단락) */
  textFrame: LayoutTextFrameElement;
  /** 이벤트가 발생한 편집 컨트롤러 (레이아웃/삽입/PlaceGun 이벤트에서는 null) */
  controller: TextEditController | null;
  /** 이전 포커스 단락 (focusChange 이벤트에서만) */
  previousTextFrame?: LayoutTextFrameElement | null;
  /** 이전 편집 컨트롤러 (focusChange 이벤트에서만) */
  previousController?: TextEditController | null;
  /**
   * 커서/선택 위치의 유효 스타일 (styleChange 이벤트에서만).
   *
   * selection이 없으면 커서 위치의 최종 스타일(상속 + 문단 + 런 병합),
   * selection이 있으면 영역 내 모든 위치에서 공통인 필드만 담긴다 —
   * 영역 내에 상이한 값이 있는 필드는 생략된다. textStyle/paragraphStyle 각각 반환.
   */
  style?: CurrentStyle;
  /**
   * 현재 pending style (styleChange 이벤트에서만).
   *
   * 커서 상태의 pending 토글(`togglePendingInlineStyle`)이 발화한
   * styleChange에만 담긴다 — 호스트 툴바는 `style`(커서 유효 스타일) 대신
   * 이 값을 표시한다 (pending은 이후 입력의 전체 인라인 스타일이므로).
   * `undefined`면 pending이 없는 일반 styleChange다 — 기존 수신자의
   * `pendingNextStyle !== undefined` 무시 로직과 충돌하지 않는다.
   */
  pendingStyle?: Partial<TextInlineStyle>;
  /** 레이아웃 선택 변경 시 선택된 요소들 (layoutSelectionChange 이벤트에서만) */
  selectedLayouts?: LayoutElement[];
  /** 레이아웃 선택 변경 시 이전 선택 요소들 (layoutSelectionChange 이벤트에서만) */
  previousLayouts?: LayoutElement[];
  /** 레이아웃 이동 이벤트에서 이동된 요소 (layoutMove 이벤트에서만) */
  layoutElement?: LayoutElement;
  /** 삽입 완료 시 삽입된 요소 (insert 이벤트에서만) */
  element?: HTMLElement;
  /** 삽입 완료 시 부모 컨테이너 (insert 이벤트에서만) */
  container?: HTMLElement;
  /** reparent 모드에서 이동 후 부모 컨테이너 (layoutMove 이벤트에서만, reparent 시에만) */
  newContainer?: HTMLElement;
  /** reparent 모드에서 이동 전 부모 컨테이너 (layoutMove 이벤트에서만, reparent 시에만) */
  previousContainer?: HTMLElement;
  /** 이동 전 left 값 (layoutMove 이벤트에서만) */
  previousLeft?: number;
  /** 이동 전 top 값 (layoutMove 이벤트에서만) */
  previousTop?: number;
  /** 이동 후 left 값 (layoutMove, insert 이벤트에서만) */
  left?: number;
  /** 이동 후 top 값 (layoutMove, insert 이벤트에서만) */
  top?: number;
  /** 이동이 취소되었는지 여부 (ESC 취소 시 true) (layoutMove, insert 이벤트에서만) */
  canceled?: boolean;
  /** 리사이즈 전 width 값 (layoutResize 이벤트에서만) */
  previousWidth?: number;
  /** 리사이즈 전 height 값 (layoutResize 이벤트에서만) */
  previousHeight?: number;
  /** 리사이즈 후 width 값 (layoutResize, insert 이벤트에서만) */
  width?: number;
  /** 리사이즈 후 height 값 (layoutResize, insert 이벤트에서만) */
  height?: number;
  /** 삽입 요소의 배치 모드 (insert 이벤트에서만) */
  position?: InsertPosition;
  /** 삽입 요소의 zIndex (insert 이벤트에서만) */
  zIndex?: number;
  /** 레이아웃 요소 추가 상세 정보 (layoutAdd 이벤트에서만) */
  layoutAddDetail?: LayoutAddEventDetail;
  /** 레이아웃 요소 제거 상세 정보 (layoutRemove 이벤트에서만) */
  layoutRemoveDetail?: LayoutRemoveEventDetail;
  /** 모드 전환 전 상태 (modeChange 이벤트에서만) */
  previousMode?: EditModeState;
  /** 모드 전환 후 상태 (modeChange 이벤트에서만) */
  mode?: EditModeState;
  /** Frame 속성 변경 상세 정보 (framePropertyChange 이벤트에서만) */
  framePropertyDetail?: FramePropertyChangeEventDetail;
  /** 컨텍스트 메뉴 상세 정보 (contextMenu 이벤트에서만) */
  contextMenuDetail?: ContextMenuEventDetail;
  /** Place Gun 상태 변경 상세 정보 (placeGunChange 이벤트에서만) */
  placeGunDetail?: PlaceGunChangeEventDetail;
  /** Place Gun 발사 전 상세 정보 (placeGunBefore 이벤트에서만) */
  placeGunBeforeDetail?: PlaceGunBeforeEventDetail;
  /** Place Gun 발사 후 상세 정보 (placeGunAfter 이벤트에서만) */
  placeGunAfterDetail?: PlaceGunAfterEventDetail;
  /** 셀 블록 선택 변경 상세 정보 (cellSelectionChange 이벤트에서만) */
  cellSelectionDetail?: TableCellSelectionChangeDetail;
  /** 이미지 이동 이벤트 상세 정보 (imageMove 이벤트에서만) */
  imageDetail?: ImageMoveResizeEventDetail;
  /** 이미지 속성 변경 상세 정보 (imagePropertyChange 이벤트에서만) */
  imagePropertyDetail?: ImagePropertyChangeEventDetail;
  /** 스레드 변경 상세 정보 (threadChange 이벤트에서만) */
  threadChangeDetail?: ThreadChangeEventDetail;
  /** lockup 변경 상세 정보 (lockupChange 이벤트에서만) */
  lockupDetail?: LockupChangeEventDetail;
  /** z-order 변경 상세 정보 (zOrderChange 이벤트에서만) */
  zOrderDetail?: ZOrderChangeEventDetail;
  /** 마스터 항목 잠금 해제(Override) 요청 상세 정보 */
  masterOverrideDetail?: { pageId: string; masterOriginId: string };
  /** Primary Text/Image Frame 클릭·더블클릭 활성화 요청 상세 정보 */
  masterPrimaryActivateDetail?: MasterPrimaryActivateDetail;
  /** 걸침 드래그 관여 페이지 ID 목록 (`dragPageSpanChange` 이벤트에서만) */
  pageIds?: string[];
  /** 사용자 가이드선이 변경된 페이지 ID (`pageGuidesChange` 이벤트에서만) */
  pageId?: string;
  /** 변경 후 사용자 가이드선 목록 (`pageGuidesChange` 이벤트에서만) */
  guides?: PageGuide[];
  /** 정렬·분배 완료 상세 정보 (`alignChange` 이벤트에서만) */
  alignDetail?: AlignChangeEventDetail;
  /** Key Object 변경 상세 (`alignKeyObjectChange` 이벤트에서만) */
  alignKeyObjectId?: string | null;
  /** 드래그·리사이즈 중 실시간 기하 프리뷰 (`layoutPreview` 이벤트에서만, null이면 프리뷰 종료) */
  layoutPreviewDetail?: LayoutPreviewDetail | null;
  /** 삽입 드래그 중 실시간 크기 (`insertPreview` 이벤트에서만, null이면 프리뷰 종료) */
  insertPreviewDetail?: InsertPreviewDetail | null;
  /** 각주 본문 편집 포커스 변경 (`noteFocusChange` 이벤트에서만, null이면 블러) */
  noteFocusDetail?: { footnoteId: string | null };
  /**
   * 각주 본문 표면에서 발생한 이벤트의 대상 노트 id (note `textChange`·`cursorMove`에서만).
   * 본문(텍스트 프레임) 이벤트는 이 필드가 없고 `controller`/`textFrame`으로 대상을 식별한다.
   */
  footnoteId?: string;
}

/**
 * 각주 본문 인컨텍스트 편집 포커스 상태 (`noteFocusDetail`, `focusedNote`).
 */
export type FocusedNoteState = {
  footnoteId: string;
  /** note 본문 오프셋(논리 단일 축 — 표시 컨텐츠 오프셋은 prefix 산술로 환산) */
  noteOffset: number;
  /** 라인 경계 offset의 소속(bias) — 본문 `CursorModel.bias`와 동일 의미론('end' = 이전 라인 끝 주차). */
  bias: 'start' | 'end';
  /** textarea 선택(논리) — 편집 표면에서 실제 드래그/캐럿 위치. 접힌 상태면 null */
  selection: NoteSelectionRange | null;
};

const CLICK_CONSUME_CLEANUP_DELAY_MS = 350;

/** note 본문(논리) 선택 구간. */
export type NoteSelectionRange = { start: number; end: number };

/** 편집 포커스 스냅샷 — 본문 또는 각주 표면 (B-5). */
export type EditingFocusRef =
  | { kind: "text"; frameId: string; offset: number; selection: SelectionRange | null; bias?: CursorBias }
  | { kind: "note"; footnoteId: string; noteOffset: number; selection: NoteSelectionRange | null; bias: CursorBias };

/**
 * 한 note 본문의 블록 커버리지 — 이 월(carryOver) 블록이 소유하는 note-논리
 * 구간과 렌더 프레임. 컬럼이월은 같은 프레임의 복수 블록, 프레임 체인 이월은
 * 복수 프레임 블록으로 1 note가 복수 커버리지를 갖는다.
 */
export type NoteBlockCoverage = {
  frameId: string | undefined;
  frameElement: NoteEditHost;
  /** 채널 — text(스토리 체인) | stream(조각 프레임 하단 스트림) — WU-F9 */
  channel: NoteEditHostChannel;
  /** 표시 prefix (noteNumberText+separator) — 채널별 단일 소스 */
  prefix: { noteNumberText: string; separator: string };
  /** 이 커버리지의 체인 베이스(표시 오프셋 — 앞 커버리지 문자 수 합) */
  chainBase: number;
  /** 텍스트 채널 엔진 — 스트림 채널이면 undefined */
  textEngine: TextFrameEngine | undefined;
  /** 스트림 채널 표 엔진 — 텍스트 채널이면 undefined */
  tableEngine: TableEngine | undefined;
  /** note-논리 오프셋 시작 (포함) */
  start: number;
  /** note-논리 오프셋 끝 (미포함) */
  end: number;
  /** 이 블록의 엔진 체인 로컬 표시 시작 오프셋 */
  localDisplayStart: number;
  /** 이 블록의 표시 컨텐츠 문자 수 (스트립·0폭 슬롯 포함 — 파트 합산) */
  displayChars: number;
  /** 표면 rect/기하 (프레임 로컬 mm — textarea/선택 배치 소비) */
  minXmm: number;
  maxXmm: number;
  yMm: number;
  heightMm: number;
};

/**
 * 노트 편집 세션의 호스트 요소 — 텍스트 프레임(스토리 채널) 또는 표(조각 스트림 채널).
 */
export type NoteEditHost = LayoutTextFrameElement | LayoutTableElement;

/**
 * 노트 본문의 체인 엔트리 — 표시 흐름(스트림 조각·스토리 스레드) 순서의 프레임 단위 요약.
 * 마운트되지 않은(parked) 프레임도 체인 순서·문자 수 집계에 참여한다:
 * 엔진은 park 후에도 유지되고 문자 수는 표시 오프셋 산출의 참이기 때문이다.
 */
/**
 * 노트 체인 채널 — 텍스트 프레임 스토리 또는 표 스토리 조각 프레임 하단 스트림.
 * 채널 상호 배타(한 각주의 참조는 단일 채널) — 스트림 블록이 존재하면 스트림만.
 */
export type NoteEditHostChannel = 'text' | 'stream';

type NoteChainFrameEntry = {
  frameId: string;
  /** 마운트된 프레임 요소. parked 프레임이면 `null` — 커버리지/호스팅에서 제외되고 머터리얼라이즈 대상이 된다 */
  frameElement: LayoutTextFrameElement | LayoutTableElement | null;
  /** 텍스트 채널 엔진 — 스트림 채널이면 undefined */
  engine: TextFrameEngine | undefined;
  /** 스트림 채널의 표 엔진 — 텍스트 채널이면 undefined */
  tableEngine: TableEngine | undefined;
  channel: NoteEditHostChannel;
  /** 표시 prefix (noteNumberText+separator) — 채널별 단일 소스에서 수집 */
  prefix: { noteNumberText: string; separator: string };
  /** 이 엔트리의 블록 요약 (text: enumerateFootnoteBlocks, stream: enumerateTableFootnoteBlocks) */
  blocks: FootnoteBlockInfo[];
  /** 이 엔트리의 note 절대 표시 시작 (앞 엔트리 문자 수 합 — parked 포함) */
  start: number;
  /** 이 엔트리가 소유한 표시 컨텐츠 문자 수 (raw 파트 합산) */
  chars: number;
};

/**
 * 이미지 이동/크기 조절 이벤트 상세 정보.
 */
export type ImageMoveResizeEventDetail = {
  /** 이동/크기 조절된 이미지 요소 */
  image: LayoutImageElement;
  /** 변경 전 x (mm) */
  previousX?: number;
  /** 변경 전 y (mm) */
  previousY?: number;
  /** 변경 전 width (mm) */
  previousWidth?: number;
  /** 변경 전 height (mm) */
  previousHeight?: number;
  /** 변경 후 x (mm) */
  x?: number;
  /** 변경 후 y (mm) */
  y?: number;
  /** 변경 후 width (mm) */
  width?: number;
  /** 변경 후 height (mm) */
  height?: number;
  /** ESC 취소 여부 */
  canceled?: boolean;
}

/**
 * 이벤트 리스너 함수 타입.
 */
export type EditManagerEventListener = (event: EditManagerEvent) => void;

/**
 * 글로벌 편집 관리자 (싱글톤).
 *
 * 문서 내 모든 `TextEditController` 인스턴스를 중앙에서 관리한다.
 * 한 번에 하나의 단락만 포커스를 가질 수 있으며, 포커스가 이동하면
 * 이전 단락의 선택 영역이 자동으로 해제된다.
 *
 * 외부 편집 UI에서 편집 상태를 제어하고 이벤트를 수신할 수 있도록
 * 이벤트 시스템과 상태 조회 API를 제공한다.
 *
 * @example
 * ```ts
 * const manager = layoutDocEl.editManager;
 *
 * // 이벤트 리스너 등록
 * manager.addEventListener('focusChange', (e) => {
 *   console.log('Focus moved to', e.textFrame);
 * });
 * manager.addEventListener('textChange', (e) => {
 *   console.log('Text changed in', e.textFrame);
 * });
 * manager.addEventListener('styleChange', (e) => {
 *   console.log('Style changed in', e.textFrame);
 * });
 *
 * // 상태 조회
 * const focusedTextFrame = manager.focusedTextFrame;
 * const cursorOffset = manager.cursorOffset;
 * const selection = manager.selection;
 * const style = manager.currentStyle;
 * ```
 */

const MAX_MAX_AREA_PERCENT = 99;
const MIN_MAX_AREA_PERCENT = 1;
const MAX_AREA_PERCENT_UNLIMITED = 100;

export class EditManager {
  /**
   * 이 EditManager가 관리하는 호스트 요소 (page/document 공통 계약 — E-1).
   *
   * 실제 소비 표면(`querySelector*`/`ppm`/`visibleGuide` + Element 기능)만
   * 요구한다 — document 요소가 페이지로 위장하는 타입 거짓말을 제거한다.
   */
  private _pageEl: EditManagerHost & HTMLElement;
  private _controllers: Set<TextEditController> = new Set();
  private _focusedController: TextEditController | null = null;
  private _focusedNote: FocusedNoteState | null = null;
  private _noteEditSession: NoteTextController | null = null;
  /** 각주 표면 pending 스타일 — 본문 컨트롤러와 같은 `PendingStyleTarget` 계약. */
  private readonly _notePending = new NotePendingStyle({
    getBaseStyle: () => {
      const focused = this._focusedNote;
      return focused === null
        ? {}
        : { ...this._noteInsertionStyle(focused.footnoteId, focused.noteOffset) };
    },
    notifyStyleChange: () => this._notifyNoteStyleChange(),
  });
  private _lastFocusedFrame: LayoutFrameElement | null = null;
  private _restoreFocusTimerId: ReturnType<typeof setTimeout> | null = null;
  private _listeners: Map<EditManagerEventType, Set<EditManagerEventListener>> = new Map();
  private _dispatching = false;
  private _selectedLayouts: LayoutElement[] = [];
  private _lockupBoxParent: { refreshLockupBox?: (members: LayoutFrameElement[] | null) => void } | null = null;
  private _isLayoutDragging = false;
  private _isLayoutResizing = false;
  private _insertController: InsertController | null = null;
  private _insertMode: InsertMode | null = null;
  private _clickConsumeHandler: ((e: MouseEvent) => void) | null = null;
  private _clickConsumeTimer: ReturnType<typeof setTimeout> | null = null;
  private _layoutEditMode: boolean = false;
  private _layoutEditType: LayoutEditType = 'move';
  private _imageEditMode: boolean = false;
  private _focusedImage: LayoutImageElement | null = null;
  private _imageEditController: ImageEditController | null = null;
  /** 이미지 편집 모드 진입 이전 모드. ESC/blur 시 복귀용. */
  private _imageEditModeRestoreTarget: 'layout' | null = null;
  private _selectionController: LayoutSelectionController | null = null;
  private _threadLinkController: ThreadLinkController | null = null;
  /** 스레드 연결선 표시 여부 (휘발성 — 기본 true). */
  private _showThreadConnectors = true;
  /** P4 전용 삽입 컨트롤러 (생성 전용 — 리스너 미부착). */
  private _threadInsertController: InsertController | null = null;
  private _layoutEditController: LayoutEditController | null = null;
  private _editableRoles: Set<FrameRole> | null = null;
  private _editableFrameIds: Set<string> | null = null;
  private _selectableRoles: Set<FrameRole> | null = null;
  private _selectableFrameIds: Set<string> | null = null;
  private _selectableRootId: string | null = null;

  /** 정렬·분배 Key Object 유닛/프레임 id (없으면 null). 선택 축소·변경 시 자동 해제된다. */
  private _alignKeyObjectId: string | null = null;

  private _placeGunItems: PlaceGunItem[] = [];
  private _placeGunPaused: boolean = false;
  private _placeGunController: PlaceGunController | null = null;
  private _pendingNoteEntries: { footnotes: NoteItemData[]; endnotes: NoteItemData[] } | null = null;
  private _masterAutoOverrideHandler: ((req: MasterAutoOverrideRequest) => LayoutFrameElement | null) | null = null;

  /** 스레드 교차 선택 파생 상태 (단일 소스는 포커스 컨트롤러 SelectionRange — RULES §1.10) */
  private _threadSelection: StorySelectionState | null = null;

  /**
   * 마지막 프레임 경계 이관(커서/선택)의 키 컨텍스트 — 키 hold 자동 반복 중의
   * shiftKey 재평가 결함 방어용. `recordTransferKeyContext`가 기록하고,
   * `_heldKeyIsShiftExtending`이 소비한다.
   */
  private _lastTransferKeyContext: { key: string; shift: boolean; time: number } | null = null;

  /**
   * 프레임 경계 이관 시점의 키 컨텍스트를 기록한다 (컨트롤러 _onKeydown 소비).
   *
   * 현행 유일 호출부(컨트롤러 `_extendSelectionAcrossThreadBoundary`)가 확장
   * 이관에서만 호출하므로 `shift`는 항상 true다 — 감사 REF-5에서 상수
   * 파라미터 제거가 검토되었으나, 이관 컨텍스트(key+shift)의 의미적 명시성
   * (소비처 `_heldKeyIsShiftExtending`이 `ctx.shift`를 명시 판정)과 비-확장
   * 이관 방어 확장 가능성을 위해 파라미터를 유지한다.
   *
   * @param key - 이관을 유발한 커서 키 (event.key)
   * @param shift - 이관 시점의 shiftKey
   * @returns 없음
   * @throws 없음
   */
  recordTransferKeyContext(key: string, shift: boolean): void {
    this._lastTransferKeyContext = { key, shift, time: Date.now() };
  }

  /**
   * 직전 이관이 Shift 확장이었고 현재 repeat keydown이 같은 커서 키의 연속인지
   * 판정한다 — 키 hold 중 브라우저가 shiftKey=false로 재평가한 keydown을 이관
   * 시점의 shift 상태로 교정하는 데 소비된다 (시간 창 200ms — repeat 간격
   * 30~50ms의 여유 상한. Shift를 진짜 뗀 새 누름은 repeat=false라 이 경로가
   * 발화하지 않는다).
   *
   * @param key - 현재 repeat keydown의 커서 키
   * @returns 교정이 필요하면 true (이관 시점 shift가 true였던 경우)
   * @throws 없음
   */
  _heldKeyIsShiftExtending(key: string): boolean {
    const ctx = this._lastTransferKeyContext;
    if (!ctx) return false;
    if (Date.now() - ctx.time > SHIFT_EXTEND_TRANSFER_WINDOW_MS) return false;
    return ctx.key === key && ctx.shift;
  }
  /** mask 재동기 rAF 병합 핸들 */
  private _threadMaskRafId: number | null = null;
  /** 타 프레임 mask 요소 레지스트리 (textFrameId → 요소). 포커스 프레임은 컨트롤러 소유로 제외 */
  private _threadMasks = new Map<string, { el: LayoutSelectionElement; textFrameId: string }>();

  /**
   * CSS `transform: scale(s)`이 적용된 환경을 위한 화면 scale 보정 계수.
   * `screenPxToMm()`/`screenDeltaToMm()`이 `originalPpm * scale`을 사용해
   * 변환된 픽셀 좌표를 mm으로 정확히 환산한다. 기본값 1.0.
   */
  private _scale: number = 1;

  /**
   * 편집 중 보더가 없는 frame/td에 빨간 점선 placeholder border를 표시할지 여부.
   * 휘발성 — 데이터에 저장되지 않으며 편집 세션 중에만 적용된다.
   */
  private _showPlaceholderBorders: boolean = true;

  /**
   * 모드 전환 이벤트 억제 플래그.
   *
   * 모드 setter가 내부에서 다른 모드 setter를 호출할 때 중간 상태의
   * `modeChange` 이벤트가 발생하는 것을 방지한다.
   * 최종적으로 모드가 확정된 후 한 번만 이벤트가 발생한다.
   */
  private _modeChangeSuppressed: boolean = false;

  /** 편집 루트 frame id. null이면 제한 없음. 지정 시 해당 frame 내부 요소만 편집 가능, Root 자체는 편집 불가. */
  private _editableRootId: string | null = null;

  /** 드래그/리사이즈 시 그리드 스냅 활성 여부. true면 스냅, false면 자유 이동/크기. */
  private _snapEnabled = true;
  private _smartGuidesEnabled = true;

  /** 스페이스 키 누름 여부. 팬 모드에서 마키/드래그를 억제한다. 외부에서 설정. */
  private _spacePressed = false;

  /**
   * 텍스트 스타일 단축키의 증감량 (엔진 저장 단위).
   *
   * 호스트가 업체 표시 단위(Q·pt·U 등)에 맞춰 교체한다 — 단축키 1회가
   * 표시값 1만큼 움직이게 한다. 기본값은 `DEFAULT_SHORTCUT_METRIC_STEPS`
   * (기존 상수와 동일)이므로 주입하지 않으면 기존 동작을 유지한다.
   */
  shortcutSteps: ShortcutMetricSteps = { ...DEFAULT_SHORTCUT_METRIC_STEPS };

  /**
   * 이 EditManager가 관리하는 호스트 요소.
   *
   * 문서별로 독립적인 인스턴스이므로, 전역 DOM 순회(`document.querySelectorAll`)
   * 대신 이 요소의 하위 트리만 순회한다. page/document 공통 계약(`EditManagerHost`)
   * 으로 반환한다 — 호출부 6곳이 Element 기능(getBoundingClientRect 등)을 함께
   * 쓰므로 인터섹션 타입을 유지한다 (E-1, 호환 유지).
   */
  get pageEl(): EditManagerHost & HTMLElement { return this._pageEl; }

  /**
   * 화면 좌표 지점을 포함하는 편집 페이지를 해석한다 (다중 페이지 문서 지원).
   *
   * - 호스트가 독립 페이지(레거시 단일 페이지 구성)면 좌표와 무관하게 그 페이지.
   * - 문서 호스트면 `elementsFromPoint` 스택에서 호스트 하위의 첫 페이지를
   *   찾는다. **마우스가 처음 눌린(pressed) 지점에서 호출하면 그 페이지가
   *   이 상호작용의 편집 페이지가 된다** — 삽입/place-gun/reparent 스코프의
   *   단일 해석 경로다.
   *
   * @param clientX - 화면 X 좌표 (px)
   * @param clientY - 화면 Y 좌표 (px)
   * @returns 지점을 포함하는 페이지 요소. 문서 배경(페이지 없음)이면 null.
   *
   * @example
   * ```ts
   * // 삽입 드래그 시작 시 — press 지점의 페이지가 편집 페이지
   * const page = manager.resolvePageAtPoint(event.clientX, event.clientY);
   * if (!page) return; // 페이지 밖 — 삽입 불가
   * ```
   */
  resolvePageAtPoint(clientX: number, clientY: number): LayoutPageElement | null {
    // 독립 페이지 호스트(레거시 단일 페이지) — 좌표 무관 호스트 자신.
    if (this._pageEl instanceof LayoutPageElement) return this._pageEl;
    const stack = document.elementsFromPoint(clientX, clientY);
    for (const el of stack) {
      if (el instanceof LayoutPageElement && this._pageEl.contains(el)) return el;
    }
    // 기하학적 폴백 — 드래그 중인 프레임(transform으로 커서를 따라감)이 지점을
    // 가리면 히트 스택에 타 페이지가 나타나지 않고 소속 페이지 조상만 남는다.
    // rect containment로 지점을 포함하는 페이지를 찾아 가림을 무력화한다.
    // 전 페이지 rect를 1회만 측정해 포함 검사·거터 폴백이 강제 리플로우를 공유한다.
    const pageRects = [...this._pageEl.querySelectorAll<LayoutPageElement>('x-layout-page')]
      .map((page) => ({ page, rect: page.getBoundingClientRect() }));
    for (const { page, rect } of pageRects) {
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        return page;
      }
    }
    // pages 모드 bleed 거터 폴백(§4.5b, I-3) — 인접 두 면 사이 bleed 간격에 커서가
    // 위치하면 rect 포함 검사는 어느 면에도 속하지 않아 null을 반환한다. 기하 변환
    // 불변식(I-3: 거터는 우측 면 소속)과 일치하도록 우측 면으로 해석한다.
    const outputMode = this._storyEngine?.data.outputMode ?? 'pages';
    if (outputMode === 'pages') {
      const gutterPages = pageRects
        .filter(({ rect: r }) => clientY >= r.top && clientY <= r.bottom)
        .sort((a, b) => a.rect.left - b.rect.left);
      const tolMm = this.screenDeltaToMm(PAGE_GUTTER_TOLERANCE_PX);
      for (let i = 0; i + 1 < gutterPages.length; i++) {
        const { page: leftPage, rect: leftRect } = gutterPages[i];
        const { page: rightPage, rect: rightRect } = gutterPages[i + 1];
        if (!(leftRect.right < clientX && clientX < rightRect.left)) continue;
        const leftData = leftPage.engine?.data;
        const rightData = rightPage.engine?.data;
        if (!leftData || !rightData) continue;
        const expectedGapMm = pairGutterMm(leftData, rightData, outputMode);
        const gapMm = this.screenDeltaToMm(rightRect.left - leftRect.right);
        if (Math.abs(gapMm - expectedGapMm) <= tolMm) return rightPage;
      }
    }
    return null;
  }

  /**
   * 스레드 조정 엔진을 해석한다 (문서 엔진 우선, 독립 페이지 폴백).
   *
   * 루트가 문서 요소(`LayoutDocumentElement`)면 `DocumentEngine`을 반환하고,
   * 독립 페이지(레거시 단일 페이지 구성)면 `PageEngine`을 반환한다. 두 엔진은
   * 스레드 API(`relayoutThreads`/`ensureThreadtextFramesFresh`/`findEngineById`/
   * `findEnginesByIds`/`data.stories`)가 구조적으로 동일하므로 호출부는
   * 구조적 타입으로 소비한다.
   *
   * @returns 문서 또는 페이지 엔진. 연결 전이면 undefined.
   */
  private get _storyEngine(): DocumentEngine | undefined {
    // 루트 자체가 문서 요소일 수 있다 (문서가 EditManager를 소유하는 경우).
    // 문서 식별은 duck-typing `type === 'document'`가 아닌 EditManagerHost의
    // isDocumentHost/engine 계약으로 정식화한다 (E-1).
    let el: Element | null = this._pageEl;
    while (el) {
      const host = el as Partial<EditManagerHost>;
      if (host.isDocumentHost?.() === true) {
        return host.engine as DocumentEngine | undefined;
      }
      el = el.parentElement;
    }
    // 독립 페이지 폴백 — document 아래의 page는 위 루프에서 document 호스트를
    // 발견한다. 이 폴백은 레거시 단일 페이지(문서 없는 루트) 전용이다.
    return (this._pageEl as unknown as { storyEngine?: DocumentEngine }).storyEngine;
  }

  /**
   * 문서 요소의 시분할 표시 패스 대기열을 동기 소진한다 (③′).
   *
   * 포커스는 렌더된 컬럼/span 좌표계를 요구하므로 편집 진입 전에 대기열을
   * 소진한다. 문서 요소가 없거나(독립 페이지) 시분할이 비활성이면 no-op.
   */
  private _flushProgressiveDisplay(): void {
    let el: Element | null = this._pageEl;
    while (el) {
      const docEl = el as unknown as { flushProgressiveLayout?: () => void };
      if (typeof docEl.flushProgressiveLayout === 'function') {
        docEl.flushProgressiveLayout();
        return;
      }
      el = el.parentElement;
    }
  }

  /**
   * 주어진 문서 요소를 관리하는 편집 관리자를 생성한다.
   *
   * 문서별로 하나의 인스턴스를 생성하며, `LayoutPageElement.connectedCallback`
   * 또는 외부(LayoutEditor React 컴포넌트)가 인스턴스를 생성해 `editManager`
   * 프로퍼티로 할당한다. 생성 시 `LayoutSelectionController`를 즉시 생성하고
   * attach하여 클릭/더블클릭/컨텍스트메뉴 이벤트를 문서 연결과 동시에 처리한다.
   *
   * @param pageEl - 이 EditManager가 관리할 호스트 요소 (page/document 공통)
   */
  constructor(pageEl: EditManagerHost & HTMLElement) {
    this._pageEl = pageEl;
    this._selectionController = new LayoutSelectionController(this._pageEl, this);
    this._selectionController.attach();
    this._threadLinkController = new ThreadLinkController(this._pageEl, this);
    this._threadLinkController.attach();
  }

  /**
   * `reset()` 후 컨트롤러 이벤트 리스너를 재등록한다.
   *
   * `reset()`이 `_selectionController.detach()`를 호출하여 리스너가 해제된 후,
   * `layoutEditMode = false`는 no-op이므로 `_updateControllers()`가 호출되지 않아
   * 리스너가 재등록되지 않는다. 이 메서드를 명시적으로 호출해야 한다.
   */
  reattachControllers(): void {
    this._selectionController?.attach();
    // 스레드 포트 드래그 연결 컨트롤러도 재등록한다 — 누락 시 reset() 후
    // layoutEditMode=false(선택 모드)에서는 _updateControllers()가 no-op이라
    // 포트 드래그 체결이 영구히 비활성화된다.
    this._threadLinkController?.attach();
    if (this._layoutEditController) {
      this._layoutEditController.attach();
    }
    // 장전/활성 상태에서만 재부착한다 — headless(plan/place)가 지연 생성한
    // 컨트롤러를 큐가 비어 있는데도 attach하면 커서가 copy로 바뀌고
    // mousemove 리스너가 남는다.
    if (this._placeGunController && this.placeGunActive) {
      this._placeGunController.attach();
    }
  }

  /**
   * 현재 편집 모드 상태 스냅샷을 반환한다.
   *
   * `modeChange` 이벤트의 payload 생성에 사용된다.
   *
   * @returns 현재 모드 상태
   */
  private _getModeState(): EditModeState {
    return {
      textEditMode: this._textEditMode,
      layoutEditMode: this._layoutEditMode,
      layoutEditType: this._layoutEditType,
      imageEditMode: this._imageEditMode,
      insertMode: this._insertMode,
    };
  }

  /**
   * 모드 전환 이벤트를 발생시킨다.
   *
   * `textEditMode`/`layoutEditMode`/`insertMode` setter에서 모드가 실제로 변경된 후 호출된다.
   * 이전 모드 상태와 새 모드 상태를 payload로 전달한다.
   *
   * @param previousMode - 전환 전 모드 상태
   * @internal
   */
  _dispatchModeChange(previousMode: EditModeState): void {
    this.clearSmartGuides();
    if (this._dispatching) return;
    if (this._modeChangeSuppressed) return;
    const listeners = this._listeners.get('modeChange');
    if (!listeners || listeners.size === 0) return;

    const mode = this._getModeState();
    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'modeChange',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            previousMode,
            mode,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /** @internal 걸침 드래그 관여 페이지 ID 목록 변경 이벤트를 발행한다. */
  _dispatchDragPageSpanChange(pageIds: string[]): void {
    const listeners = this._listeners.get('dragPageSpanChange');
    if (!listeners || listeners.size === 0) return;
    for (const listener of listeners) {
      try {
        listener({
          type: 'dragPageSpanChange',
          textFrame: null as unknown as LayoutTextFrameElement,
          controller: null,
          pageIds,
        });
      } catch (e) {
        editManagerLogger.error(e);
      }
    }
  }

  /** @internal 페이지 사용자 가이드선 변경 이벤트를 발행한다. */
  _dispatchPageGuidesChange(pageId: string, guides: PageGuide[]): void {
    const listeners = this._listeners.get('pageGuidesChange');
    if (!listeners || listeners.size === 0) return;
    for (const listener of listeners) {
      try {
        listener({
          type: 'pageGuidesChange',
          textFrame: null as unknown as LayoutTextFrameElement,
          controller: null,
          pageId,
          guides,
        });
      } catch (e) {
        editManagerLogger.error(e);
      }
    }
  }

  /**
   * CSS `transform: scale(s)`이 적용된 환경을 위한 화면 scale 보정 계수를 설정한다.
   * 이후 `screenPxToMm()`/`screenDeltaToMm()`이 `originalPpm * scale`을 사용해
   * 변환된 픽셀 좌표를 mm으로 정확히 환산한다.
   *
   * @example
   * ```ts
   * const manager = layoutDocEl.editManager;
   * manager.setScale(0.5);  // zoom 50% 환경
   * manager.setScale(1);    // 원본
   * ```
   */
  setScale(scale: number): void {
    if (scale <= 0) {
      throw new Error(`EditManager.setScale: scale은 0보다 커야 합니다 (입력값: ${scale}).`);
    }
    this._scale = scale;
    this._pageEl.querySelectorAll<LayoutTextFrameElement>('x-layout-text-frame').forEach((p) => {
      p.markStructureChangedAndRender();
    });
  }

  /** scale 보정 계수를 1로 원복한다. 컴포넌트 unmount 시 호출한다. */
  resetScale(): void {
    this._scale = 1;
  }

  /**
   * 모든 편집 상태를 초기화한다. LayoutEditor 컴포넌트가 unmount될 때 호출한다.
   *
   * 싱글톤 EditManager는 컴포넌트 전환 시에도 인스턴스가 유지되므로,
   * 이전 문서의 편집 상태(선택, 포커스, 모드, 컨트롤러, 필터 등)가
   * 새 문서에서 그대로 남아 요소 그리기 등의 동작을 방해하는 것을 방지한다.
   *
   * - 선택된 레이아웃 요소의 DOM 속성(`selected`, `text-focused`)을 제거한다.
   * - 포커스된 컨트롤러를 해제하고 blur 처리한다.
   * - 드래그/리사이즈 상태를 초기화한다.
   * - 모드(레이아웃 편집, 텍스트 편집, 삽입)를 모두 비활성화한다.
   * - 필터 역할/ID/루트를 초기화한다.
   * - 하위 컨트롤러(SelectionController 제외)를 detach/destroy한다.
   * - 클릭 소비 핸들러와 타이머를 정리한다.
   * - scale을 1로 원복한다.
   * - 이벤트 리스너는 제거하지 않는다 (React useEffect cleanup이 담당).
   *
    * @example
    * ```ts
    * // LayoutEditor unmount 시
    * React.useEffect(() => {
    *   return () => { layoutDocEl.editManager?.reset(); };
    * }, [layoutDocEl]);
    * ```
   */
  reset(): void {
    this.clearThreadSelection();

    for (const el of this._selectedLayouts) {
      el.removeAttribute('selected');
      el.removeAttribute('text-focused');
    }
    this._selectedLayouts = [];
    this._alignKeyObjectId = null;
    this._syncAlignKeyObjectAttribute();

    if (this._restoreFocusTimerId !== null) {
      clearTimeout(this._restoreFocusTimerId);
      this._restoreFocusTimerId = null;
    }
    this._blurFocusedTextFrame();
    this._focusedController = null;
    this._lastFocusedFrame = null;
    this.blurNote();

    this._isLayoutDragging = false;
    this._isLayoutResizing = false;
    this._dragTargets = [];
    this._dragStartPositions.clear();

    this._modeChangeSuppressed = true;
    this.textEditMode = false;
    this.layoutEditMode = false;
    this._imageEditMode = false;
    this._releaseImageFocus(false);
    this._imageEditModeRestoreTarget = null;
    this._syncMountPins();
    this.insertMode = null;
    this._modeChangeSuppressed = false;

    if (this._selectionController) {
      this._selectionController.detach();
    }
    this._threadLinkController?.detach();

    this._editableRoles = null;
    this._editableFrameIds = null;
    this._editableTextRoles = null;
    this._editableParentFrameIds = null;
    this._editableTextFrameIds = null;
    this._selectableRoles = null;
    this._selectableFrameIds = null;
    this._selectableRootId = null;
    this._editableRootId = null;
    this._snapEnabled = true;
    this._smartGuidesEnabled = true;
    this.clearSmartGuides();
    this._spacePressed = false;
    this._clearHoveredElement();

    if (this._layoutEditController) {
      this._layoutEditController.destroy();
      this._layoutEditController = null;
    }
    if (this._imageEditController) {
      this._imageEditController.destroy();
      this._imageEditController = null;
    }
    this._insertController = null;
    this._threadInsertController = null;
    this._placeGunController = null;

    this._removeClickConsumeHandler();

    this._placeGunItems = [];
    this._placeGunPaused = false;
    this._multiSelect = false;
    this._scale = 1;

    this._dispatchModeChange({
      textEditMode: false,
      layoutEditMode: false,
      layoutEditType: 'move',
      imageEditMode: false,
      insertMode: null,
    });
  }

  /** 현재 scale 보정 계수를 반환한다. */
  get scale(): number {
    return this._scale;
  }

  /** 보더 없는 frame/td의 placeholder border 표시 여부를 반환한다. */
  get showPlaceholderBorders(): boolean {
    return this._showPlaceholderBorders;
  }

  /**
   * 보더 없는 frame/td의 placeholder border 표시 여부를 설정한다.
   * 변경 시 모든 frame/td에 `[show-placeholder-borders]` 속성을 토글하여
   * CSS 규칙이 즉시 반응하도록 하고, document의 가이드 컬럼 표시도
   * 함께 토글한다.
   */
  set showPlaceholderBorders(value: boolean) {
    if (this._showPlaceholderBorders === value) return;
    this._showPlaceholderBorders = value;
    const frames = queryAllAcrossLightAndShadow(this._pageEl, 'x-layout-frame');
    for (const el of frames) {
      if (value) {
        el.setAttribute('show-placeholder-borders', '');
      } else {
        el.removeAttribute('show-placeholder-borders');
      }
    }
    const tds = queryAllAcrossLightAndShadow(this._pageEl, 'x-layout-td');
    for (const el of tds) {
      (el as unknown as { layout: () => void }).layout();
    }
    this._pageEl.visibleGuide = value;
    this.refreshLockupBox();
  }

  /**
   * 화면 clientX/clientY 픽셀 좌표를 mm으로 환산한다.
   * `transform: scale(s)` 환경에서 `getBoundingClientRect()`가 반환하는 픽셀과
   * 같은 좌표계이므로 `originalPpm * s`로 나누어 정확하게 환산한다.
   *
   * @example
   * ```ts
   * const leftMm = manager.screenPxToMm(event.clientX - rect.left);
   * ```
   */
  screenPxToMm(px: number): number {
    return px / (this._pageEl.ppm * this._scale);
  }

  /** mm 값을 현재 배율의 화면 픽셀로 환산한다. */
  mmToScreenPx(mm: number): number {
    return mm * (this._pageEl.ppm * this._scale);
  }

  /**
   * 화면 픽셀 델타(deltaX/deltaY)를 mm 델타로 환산한다.
   * `screenPxToMm`의 델타 전용 wrapper.
   */
  screenDeltaToMm(deltaPx: number): number {
    return deltaPx / (this._pageEl.ppm * this._scale);
  }

  /**
   * 편집 컨트롤러를 등록한다.
   * `TextEditController` 생성자에서 호출된다.
   * @internal
   */
  _register(controller: TextEditController): void {
    this._controllers.add(controller);
  }

  /**
   * 편집 컨트롤러를 해제한다.
   * `TextEditController.destroy()`에서 호출된다.
   * 포커스된 컨트롤러가 해제되면 포커스를 null로 설정한다.
   * @internal
   */
  _unregister(controller: TextEditController): void {
    this._controllers.delete(controller);
    if (this._focusedController === controller) {
      const previousTextFrame = controller['_textFrame'] as LayoutTextFrameElement;
      this._clearFrameSelectionForTextFrame(previousTextFrame);

      const parentFrame = previousTextFrame?.parentElement;
      if (parentFrame instanceof LayoutFrameElement && this._selectedLayouts.includes(parentFrame)) {
        const previousLayouts = [...this._selectedLayouts];
        parentFrame.removeAttribute('selected');
        this._selectedLayouts = this._selectedLayouts.filter(el => el !== parentFrame);
        this._dispatchLayoutSelection(previousLayouts);
      }

      this._lastFocusedFrame = null;
      this._focusedController = null;
      // 스레드 교차 선택 강등: 선택의 단일 소스(포커스 컨트롤러 SelectionRange)가
      // 사라졌으므로 파생 스냅샷도 소멸시킨다 — getter가 컨트롤러 없이
      // `_threadSelection` 필드를 폴백 반환해 park된(포커스 소실) 상태에서
      // 선택이 살아있는 것처럼 보이는 누수를 방지한다.
      this._threadSelection = null;
      this._dispatch('focusChange', null, previousTextFrame, controller);
    }
  }

  /**
   * 포커스를 요청한다.
   * `TextEditController._onFocus()`에서 호출된다.
   * 다른 컨트롤러가 포커스를 가지고 있으면 해당 컨트롤러의 선택 영역을 해제하고
   * blur 처리한 후, 새 컨트롤러에게 포커스를 부여한다.
   * @internal
   */
  _requestFocus(controller: TextEditController): void {
    if (this._focusedController === controller) return;
    if (this._focusedNote !== null) this.blurNote();

    const previousController = this._focusedController;
    const previousTextFrame = previousController?.['_textFrame'] as LayoutTextFrameElement | undefined;

    this._flushProgressiveDisplay();

    // 범위-증명 편집 안전장치 (단일 관문): 스킵되어 구 story 참조를 보유한
    // 스레드 프레임을 편집 소스로 삼기 전에 신선화한다. 생략하면 커밋이 구
    // 내용 기반으로 이뤄져 다른 프레임의 편집이 덮어써진다 (실측: IME 커밋·
    // 경계 backspace·역방향 페이지 편집 시나리오에서 story 소실 재현).
    // 포커스 진입의 모든 경로(focusTextFrame/텍스트 클릭/더블클릭/테이블
    // 키보드)가 textarea focus → 이 관문으로 수렴하므로 여기서 1회만 검사한다.
    // 신선화 시 textarea/runMap은 postRender 동기화가 필요하므로 flushRender한다.
    const newTextFrame = controller['_textFrame'] as LayoutTextFrameElement;
    if (newTextFrame.id) {
      const engine = this._storyEngine;
      const refreshed = engine?.ensureThreadtextFramesFresh(new Set([newTextFrame.id]));
      if (refreshed) {
        newTextFrame.flushRender();
      }
    }

    // _blurInternal이 _releaseFocus를 호출하면 focusChange가 중복 dispatch되므로
    // 먼저 해제한다. 대신 _releaseFocus가 소비할 pending textChange를 여기서
    // 회수해 focusChange 이후에 동일 순서로 발행한다(유실 방지).
    const pendingTextChange = previousController
      ? (previousController as unknown as { _consumePendingTextChange(): boolean })._consumePendingTextChange()
      : false;
    this._focusedController = null;

    if (previousController) {
      (previousController as unknown as { _clearSelection(): void })._clearSelection();
      (previousController as unknown as { _blurInternal(): void })._blurInternal();
    }
    this._scheduleThreadMaskSync();

    const nextTableEl = newTextFrame.closest('x-layout-table') as LayoutTableElement | null;
    if (this._pendingTableStorySyncEl && this._pendingTableStorySyncEl !== nextTableEl) {
      const syncEl = this._pendingTableStorySyncEl;
      this._pendingTableStorySyncEl = null;
      this.syncTableStoryFragment(syncEl);
    }

    if (previousTextFrame) {
      this._clearFrameSelectionForTextFrame(previousTextFrame);
    }
    this._selectFrameForTextFrame(newTextFrame);
    this._lastFocusedFrame = newTextFrame.parentElement instanceof LayoutFrameElement
      ? newTextFrame.parentElement
      : null;
    this._focusedController = controller;
    this._dispatch('focusChange', controller, previousTextFrame ?? null, previousController);
    if (pendingTextChange && previousController) {
      this._dispatch('textChange', previousController);
    }
  }

  /**
   * 포커스를 해제한다.
   * `TextEditController._onBlur()`에서 호출된다.
   * @internal
   */
  _releaseFocus(controller: TextEditController): void {
    if (this._focusedController !== controller) return;
    const previousTextFrame = controller['_textFrame'] as LayoutTextFrameElement;
    this._clearFrameSelectionForTextFrame(previousTextFrame);
    this._focusedController = null;
    this._dispatch('focusChange', null, previousTextFrame, controller);
    this._scheduleThreadMaskSync();

    if (this._pendingTableStorySyncEl) {
      const syncEl = this._pendingTableStorySyncEl;
      this._pendingTableStorySyncEl = null;
      this.syncTableStoryFragment(syncEl);
    }
    if (controller._consumePendingTextChange()) {
      this._dispatch('textChange', controller);
    }
  }

  /**
   * 텍스트 변경 이벤트를 발생시킨다.
   * `TextEditController`에서 텍스트가 변경될 때 호출된다.
   * @internal
   */
  /** @internal */
  _relayoutOverlappingTextFrames(sourceFrame: LayoutFrameElement): void {
    const sourceEngine = sourceFrame.engine;
    if (!sourceEngine) return;
    const sourceAabb = sourceEngine.rotatedAabbOf();
    for (const tf of queryAllAcrossLightAndShadow(this._pageEl, 'x-layout-text-frame')) {
      if (!(tf instanceof LayoutTextFrameElement)) continue;
      const owner = tf.parentElement;
      if (!(owner instanceof LayoutFrameElement) || owner === sourceFrame) continue;
      const ownerEngine = owner.engine;
      if (!ownerEngine) continue;
      const overlapsNow = checkTextWrapMm(ownerEngine.rotatedAabbOf(), sourceAabb);
      const overlappedBefore = ownerEngine.overlayElements.includes(sourceEngine);
      if (overlapsNow || overlappedBefore) {
        tf.layout();
        void tf.render();
      }
    }
  }

  private _syncTableAutoGrowForTextFrame(tf: LayoutTextFrameElement | undefined): void {
    const tableEl = tf?.closest?.('x-layout-table') as LayoutTableElement | null | undefined;
    if (!tableEl || !tableEl.isNaturalRowSizing()) return;
    tableEl.relayoutFromEngine();
  }

  _notifyTextChange(controller: TextEditController): void {
    this._resolveThreadCommitHost()?.syncDocumentListCounters?.();
    const tf = controller['_textFrame'] as LayoutTextFrameElement | undefined;
    const tableEl = tf?.closest?.('x-layout-table') as LayoutTableElement | null | undefined;
    if (tableEl) {
      this._pendingTableStorySyncEl = tableEl;
      this._syncTableAutoGrowForTextFrame(tf);
    }
    this._dispatch('textChange', controller);
    this._scheduleThreadMaskSync();
  }

  /**
   * 텍스트 변경 이벤트를 외부에서 발생시킨다.
   *
   * `TextEditController`를 거치지 않고 텍스트가 변경되는 경로
   * (PlaceGun 주입, AI fit 등)에서 호출하여 `textChange` 이벤트를
   * 디스패치한다. 구독자(`LayoutEditor`의 동기화 핸들러 등)는
   * 이벤트 페이로드에 의존하지 않고 자체적으로 최신 `element.data`를
   * 읽어 React state와 동기화한다.
   *
   * @param textFrame - 텍스트가 변경된 textFrame 요소. 이벤트 페이로드의
   *   `textFrame` 필드에 설정된다.
   * @example
   * ```ts
   * const manager = layoutDocEl.editManager;
   * // PlaceGun/AI fit 등 컨트롤러 외부 경로에서 텍스트 주입 후
   * manager.notifyTextChange(textFrame);
   * ```
   */
  notifyTextChange(textFrame: LayoutTextFrameElement): void {
    if (this._dispatching) return;
    // 구독자가 element.data → engine.extractData를 동기 읽으므로, 미커밋 dirty가
    // 남아 있으면 dirty 가드가 throw된다. 디스패치 전에 커밋을 보장한다.
    const model = textFrame.model;
    if (model?.hasPendingChanges) {
      textFrame.flushRender();
    }
    const tableEl = textFrame.closest?.('x-layout-table') as LayoutTableElement | null | undefined;
    if (tableEl) {
      this._pendingTableStorySyncEl = null;
      if (!this.syncTableStoryFragment(tableEl)) {
        this._syncTableAutoGrowForTextFrame(textFrame);
      }
    }
    this._resolveThreadCommitHost()?.syncDocumentListCounters?.();
    const listeners = this._listeners.get('textChange');
    if (!listeners || listeners.size === 0) return;

    const event: EditManagerEvent = {
      type: 'textChange',
      textFrame,
      controller: null,
    };

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 스타일 변경 이벤트를 발생시킨다.
   * `TextEditController`에서 스타일이 변경될 때 호출된다.
   * @internal
   */
  _notifyStyleChange(controller: TextEditController): void {
    this._dispatch('styleChange', controller);
  }

  /**
   * 선택 시작 이벤트를 발생시킨다.
   * `TextEditController`에서 선택이 시작될 때 호출된다.
   * @internal
   */
  _notifySelectionStart(controller: TextEditController): void {
    this._dispatch('selectionStart', controller);
  }

  /**
   * 선택 종료 이벤트를 발생시킨다.
   * `TextEditController`에서 선택이 종료될 때 호출된다.
   * @internal
   */
  _notifySelectionEnd(controller: TextEditController): void {
    this._dispatch('selectionEnd', controller);
  }

  /**
   * 커서 이동 이벤트를 발생시킨다.
   * 키보드 입력, 마우스 클릭, 외부 API 등 커서 위치가 변경될 때 호출된다.
   * 키보드 연속 입력 시 최초 KeyDown과 마지막 KeyUp에만 발생한다.
   * @internal
   */
  _notifyCursorMove(controller: TextEditController): void {
    this._dispatch('cursorMove', controller);
  }

  /**
   * 이벤트 리스너를 등록한다.
   */
  addEventListener(type: EditManagerEventType, listener: EditManagerEventListener): void {
    let set = this._listeners.get(type);
    if (!set) {
      set = new Set();
      this._listeners.set(type, set);
    }
    set.add(listener);
  }

  /**
   * 이벤트 리스너를 제거한다.
   */
  removeEventListener(type: EditManagerEventType, listener: EditManagerEventListener): void {
    this._listeners.get(type)?.delete(listener);
  }

  /**
   * 현재 포커스된 단락 요소를 반환한다.
   * 포커스된 단락이 없으면 `null`이다.
   */
  get focusedTextFrame(): LayoutTextFrameElement | null {
    return this._focusedController?.['_textFrame'] as LayoutTextFrameElement | null ?? null;
  }

  /**
   * 현재 포커스된 편집 컨트롤러를 반환한다.
   * 포커스된 컨트롤러가 없으면 `null`이다.
   */
  get focusedController(): TextEditController | null {
    return this._focusedController;
  }

  /**
   * 현재 커서 위치를 반환한다.
   * 포커스된 단락이 없으면 `null`이다.
   */
  get cursorOffset(): number | null {
    return this._focusedController?.cursorOffset ?? null;
  }

  /**
   * 현재 선택 영역을 반환한다.
   * 선택이 없거나 포커스된 단락이 없으면 `null`이다.
   * DOM의 `Selection` API와 유사하게 현재 selection 객체를 직접 조회할 수 있다.
   */
  get selection(): SelectionRange | null {
    return this._focusedController?.selection ?? null;
  }

  /**
   * 현재 선택 영역의 평문 텍스트를 반환한다. 선택이 없거나 빈 선택이면 빈 문자열.
   * 0폭 색인 마커 센티널은 제외한다.
   */
  get focusedSelectionText(): string {
    if (this._focusedNote !== null) return "";
    const sel = this.selection;
    if (sel === null) return "";
    const { start, end } = sel.normalized();
    if (start.textOffset === end.textOffset) return "";
    const plain = this.focusedTextFrame?.engine?.plainText ?? "";
    return plain
      .slice(start.textOffset, end.textOffset)
      .split(INLINE_MARKER_SENTINEL)
      .join("")
      .trim();
  }

  /**
   * 현재 커서 위치에서 유효한 스타일을 반환한다.
   * note 편집 상태면 노트 커서의 표면 스타일, 포커스된 단락이 없으면 `null`이다.
   */
  get currentStyle(): CurrentStyle | null {
    if (this._focusedNote !== null) return this._noteCurrentStyle();
    return this._focusedController?.currentStyle ?? null;
  }

  /**
   * 현재 선택 영역에 인라인 스타일을 적용한다.
   *
   * 선택 영역이 없으면 아무 동작도 하지 않는다.
   *
   * @param style - 적용할 인라인 스타일 (부분 객체)
   */
  applyInlineStyle(style: Partial<TextInlineStyle>): void {
    if (this._focusedNote !== null) {
      this._applyNoteInlineStyle(style);
      return;
    }
    this._focusedController?._applyInlineStyle(style);
  }

  /**
   * 현재 포커스된 텍스트 프레임의 커서 위치에 동적 텍스트 변수 토큰을 삽입한다.
   */
  insertTextVariable(kind: TextVariableKind): boolean {
    if (this._focusedNote !== null) {
      return this._insertNoteTextVariable(kind);
    }
    if (!this._focusedController) return false;
    return this._focusedController._insertTextVariable(kind);
  }

  /**
   * 현재 포커스된 텍스트 프레임의 커서 위치(또는 선택 범위를 대체하며)에 데이터 병합 필드
   * 토큰(`variable: 'dataField'`)을 삽입한다.
   *
   * 미리보기 중이면 활성 레코드의 값이, 아니면 `«필드명»` 자리표시자가 표시된다. 저장되는
   * 원본은 항상 정규 플레이스홀더다.
   *
   * @param fieldName - 데이터 병합 필드명 (빈 문자열이면 삽입하지 않는다)
   * @returns 삽입 성공 여부. 각주 편집 중이거나 포커스된 텍스트 프레임이 없으면 `false`
   * @throws 없음
   */
  insertDataField(fieldName: string): boolean {
    if (this._focusedNote !== null) return false;
    if (!this._focusedController) return false;
    return this._focusedController._insertDataField(fieldName);
  }

  /**
   * 데이터 병합 미리보기용 활성 레코드를 문서 호스트에 주입하고 전체 재조판을 요청한다.
   *
   * `undefined`를 전달하면 미리보기를 해제해 모든 데이터 필드가 자리표시자로 복원된다.
   * 독립 페이지 구성(문서 호스트 없음)에서는 아무 작업도 하지 않는다.
   *
   * @param record - 주입할 활성 레코드. `undefined`면 해제
   * @returns 없음
   * @throws 없음
   */
  setDataRecordContext(record: DataRecord | undefined): void {
    let el: Element | null = this._pageEl;
    while (el) {
      const host = el as Partial<EditManagerHost>;
      if (host.isDocumentHost?.() === true) {
        host.dataRecordContext = record;
        return;
      }
      el = el.parentElement;
    }
  }

  private _insertNoteTextVariable(kind: TextVariableKind): boolean {
    const focused = this._focusedNote;
    if (focused === null) return false;
    const note = this.readFootnote(focused.footnoteId);
    if (note === undefined) return false;
    const covs = this.getNoteBlockCoverages(focused.footnoteId);
    const ownerPage = covs[0]?.frameElement?.closest("x-layout-page") as { engine?: { variableContext?: PageVariableContext } } | null;
    const ctxVal = resolveVariableContextValue(ownerPage?.engine?.variableContext, kind);
    const displayStr = ctxVal && ctxVal.length > 0 ? ctxVal : canonicalizeVariablePlaceholder(kind);
    const { text: plain, runMap } = inlineToPlain(note.content);
    const sel = focused.selection;
    const hasSel = sel !== null && sel.start !== sel.end;
    const rawInsertAt = hasSel ? Math.max(0, Math.min(sel.start, sel.end)) : focused.noteOffset;
    const insertAt = Math.max(0, Math.min(rawInsertAt, plain.length));
    const deleteLen = hasSel ? Math.min(plain.length, Math.max(sel.start, sel.end)) - insertAt : 0;
    const { adjustedDelStart, adjustedDelEnd } = deleteLen > 0
      ? deleteRangeFromRunMap(runMap, insertAt, insertAt + deleteLen)
      : { adjustedDelStart: insertAt, adjustedDelEnd: insertAt };
    const adjLen = adjustedDelEnd - adjustedDelStart;
    const nextContent = insertAtomicTokenIntoContent(
      note.content,
      adjustedDelStart,
      adjLen,
      displayStr,
      { variable: kind },
    );
    const nextParagraphs = spliceParagraphBlocks(note.paragraphs, plain, adjustedDelStart, adjLen, displayStr);
    const committed = this.updateFootnoteContent(focused.footnoteId, nextContent, nextParagraphs ?? []);
    if (!committed) return false;
    this.moveNoteCaret(adjustedDelStart + displayStr.length, null, 'start');
    if (this._noteEditSession !== null) {
      this._noteEditSession.syncAfterExternalEdit();
    } else {
      this._notifyNoteStyleChange();
      this._notifyNoteCursorMove(focused.footnoteId);
    }
    return true;
  }

  /**
   * 현재 선택 영역의 인라인 스타일 필드를 토글한다.
   *
   * @param field - 토글할 필드명
   * @param value - 적용할 값
   */
  toggleInlineStyle<K extends keyof TextInlineStyle>(field: K, value: NonNullable<TextInlineStyle[K]>): void {
    if (this._focusedNote !== null) {
      this._toggleNoteSelectionStyle(field, value);
      return;
    }
    this._focusedController?._toggleInlineStyle(field, value);
  }

  /**
   * 커서 상태(selection 없음)에서 인라인 스타일 필드를 **pending style**로 토글한다.
   *
   * 기존 런/문단은 변경하지 않고 이후 타이핑/붙여넣기/IME 확정 텍스트에
   * 적용될 대기 스타일만 변경한다. 판정 기준과 발화 계약은
   * `TextEditController._togglePendingInlineStyle` 참조 — `styleChange`
   * 이벤트의 `pendingStyle` 페이로드로 호스트 툴바가 pending 상태를
   * 표시한다. note 편집 상태면 노트 pending/런 토글로 라우팅된다.
   * 포커스된 표면이 없으면 무음 무시한다.
   *
   * @param field - 토글할 필드명
   * @param value - 토글 ON 값
   */
  togglePendingInlineStyle<K extends keyof TextInlineStyle>(field: K, value: NonNullable<TextInlineStyle[K]>): void {
    if (this._focusedNote !== null) {
      this._toggleNoteOrPendingStyle(field, value);
      return;
    }
    this._focusedController?._togglePendingInlineStyle(field, value);
  }

  /**
   * 커서 상태(selection 없음)에서 수치형 인라인 스타일 필드를 **pending style**로
   * 증감한다 — InDesign 타이핑 속성 증감과 동일 개념 (§ 4.1.6).
   *
   * `pendingNextStyle ?? pendingBaseStyle`의 해당 필드값에 `delta`를 더해
   * pending을 재설정한다. selection 있으면 per-run 상대 증감 경로로 위임한다.
   * note 편집 상태면 노트 pending/런 증감으로 라우팅된다. 포커스된 표면이
   * 없으면 무음 무시한다.
   *
   * @param field - 증감할 수치형 필드 (`fontSize` | `letterSpacing` | `widthRatio` | `spaceRatio`)
   * @param delta - 증감량 (양수: 증가, 음수: 감소)
   */
  adjustPendingMetric(field: NumericInlineMetricField, delta: number): void {
    if (this._focusedNote !== null) {
      this._adjustNoteOrPendingMetric(field, delta);
      return;
    }
    this._focusedController?._adjustOrPendingMetric(field, delta);
  }

  /**
   * 텍스트/문단 스타일 주입의 단일 진입점.
   *
   * 편집 상태에 따라 주입 대상을 판별한다:
   * 1. 텍스트 편집 모드에서 포커스 + selection 있음 → 선택 범위에 인라인 주입
   *    (컨트롤러에 위임)
   * 2. 텍스트 편집 모드에서 포커스 + selection 없음 → 커서가 인라인 런 안이면
   *    해당 런만 업데이트, 런 밖이면 textFrame 자체 스타일 수정 + 전체 캐스케이드
   *    (컨트롤러에 위임 — 인라인 불가 필드는 항상 textFrame로 라우팅)
   * 3. 포커스 없이 selected 상태 → **선택된 모든** textFrame / textFrame-frame의
   *    단일 textFrame에 순회 주입. lock된 대상은 스킵하고, 하나라도 성공하면 `true`.
   *
   * 어느 경로든 처리 후 런 맵을 정규화하고 커서/selection을 보존한다.
   *
   * @param textPatch - 적용할 TextStyle 부분 객체 (제공된 필드만 부분 업데이트)
   * @param paragraphPatch - 적용할 ParagraphStyle 부분 객체 (제공된 필드만)
   * @returns 최소 1개 대상에 주입이 수행되었으면 `true`
   */
  applyTextStyle(textPatch: Partial<TextStyle> = {}, paragraphPatch: Partial<ParagraphStyle> = {}): boolean {
    // note(각주/미주 본문) 편집 상태 분기 — 단일 진입점 확장.
    // 문단 patch는 각주 문단 블록에 적용(B-4a), 런(인라인) patch는 선택/커서 상태로 라우팅.
    if (this._focusedNote !== null) {
      const textApplied = Object.keys(textPatch).length > 0 ? this._applyNoteInlineStyle(textPatch) : false;
      const paragraphApplied = Object.keys(paragraphPatch).length > 0 ? this.applyNoteParagraphStyle(paragraphPatch) : false;
      return textApplied || paragraphApplied;
    }
    if (this._focusedController) {
      this._focusedController._applyTextStyle(textPatch, paragraphPatch);
      // 스레드 교차 선택의 문단 스타일 의미론: paragraphPatch(문단 전용 필드)가
      // 있고 selection이 스레드 체인을 가로지르면, anchor 프레임(포커스 — 위
      // _applyTextStyle이 이미 처리)을 제외한 "선택이 닿는 타 프레임"에도
      // 적용한다. 인라인 patch는 story-절대 런 적용(applyStyleToRange)이라
      // 교차가 이미 성립하므로 타 프레임 라우팅이 불필요하다 (v1 검증 [9]).
      this._applyThreadParagraphStyleToSiblings(textPatch, paragraphPatch);
      return true;
    }

    // 포커스 없이 selected 상태인 textFrame / textFrame-frame 경로 — 다중 선택 지원
    const targets = this._resolveSelectedTextFrameTargets();
    let succeeded = false;
    for (const target of targets) {
      if (this._applyTextFrameLevelStyle(target, textPatch, paragraphPatch)) {
        succeeded = true;
      }
    }
    if (succeeded && Object.keys(paragraphPatch as Record<string, unknown>).length > 0) {
      this._resolveThreadCommitHost()?.syncDocumentListCounters?.();
    }
    return succeeded;
  }

  /**
   * 현재 편집 중인 문단 블록(또는 선택 블록들)의 목록 들여쓰기 깊이(`listStyle.level`)를 증감한다.
   */
  public indentList(delta: 1 | -1): boolean {
    if (this._focusedNote !== null) return this._indentNoteList(delta);
    if (this._focusedController) {
      return this._focusedController._indentList(delta);
    }
    return false;
  }

  private _applyStyleNameToFrame(target: LayoutTextFrameElement, next: string | undefined): void {
    const oldValue = target.styleName;
    target.styleName = next;
    if (target.paragraphs && target.paragraphs.length > 0) {
      const cleared = target.paragraphs.map((blk) => {
        const { styleName: _s, ...rest } = blk;
        return rest;
      });
      target.paragraphs = normalizeParagraphBlocks(cleared);
    }
    this._syncTableAutoGrowForTextFrame(target);
    this._dispatchFramePropertyChange({
      frame: target,
      property: 'styleName',
      oldValue,
      newValue: next,
    });
  }

  /** @internal */
  _resolveDocumentStyles(model: TextFrameEngine): readonly NamedStyleDefinition[] | undefined {
    if (model.data.styles && model.data.styles.length > 0) return model.data.styles;
    const host = this._resolveThreadCommitHost() as (HTMLElement & {
      data?: { styles?: readonly NamedStyleDefinition[] };
      engine?: { docDefaults?: { styles?: readonly NamedStyleDefinition[] } };
    }) | null;
    return host?.data?.styles ?? host?.engine?.docDefaults?.styles;
  }

  /**
   * 선택된 문단 블록(또는 프레임 전체 블록)에 `name`을 시작으로 `nextStyle` 체인을 순차 일괄 적용한다.
   */
  public applyStyleNameThenNext(name: string): boolean {
    if (this._focusedNote !== null) return this._applyNoteStyleNameThenNext(name);
    if (this._focusedController) {
      return this._focusedController._applyParagraphStyleNameThenNext(name);
    }

    const targets = this._resolveSelectedTextFrameTargets();
    let succeeded = false;
    for (const target of targets) {
      const model = target.model;
      if (!model) continue;
      const totalBlocks = model.plainText.split("\n").length;
      if (totalBlocks <= 1) {
        this._applyStyleNameToFrame(target, name);
        succeeded = true;
        continue;
      }
      const styles = this._resolveDocumentStyles(model);
      const arr = applyStyleNameThenNextToBlocks(
        model.paragraphs,
        totalBlocks,
        0,
        totalBlocks - 1,
        name,
        styles,
      );
      const oldStyleName = target.styleName;
      if (oldStyleName !== undefined) {
        delete target.styleName;
      }
      const normalized = normalizeParagraphBlocks(arr);
      model.paragraphs = normalized;
      target.paragraphs = normalized;
      target.flushRender();
      this._dispatchFramePropertyChange({
        frame: target,
        property: "styleName",
        oldValue: oldStyleName,
        newValue: undefined,
      });
      succeeded = true;
    }
    if (succeeded) {
      this._resolveThreadCommitHost()?.syncDocumentListCounters?.();
    }
    return succeeded;
  }

  /**
   * 선택(또는 포커스)된 textFrame의 명명 스타일 참조를 기록/소거한다.
   * 값 복사를 하지 않는다 — `TextFrameData.styleName`만 변경한다 (T2).
   *
   * 표적 규칙은 `applyTextStyle`과 동일하다:
   * 1. 텍스트 편집 포커스가 있으면 포커스 프레임에만 적용.
   * 2. 레이아웃 다중 선택이면 선택된 textFrame 전부에 적용.
   * 3. 대상 textFrame이 없으면 `false` (무동작).
   *
   * 각 적용마다 `framePropertyChange { property: 'styleName' }`을 발화해
   * 호스트 undo 스냅샷이 참조 변경 전 상태로 되돌릴 수 있게 한다.
   *
   * @param name - 스타일 이름. `null`이면 참조 소거(`[스타일없음]`).
   * @returns 적용된 프레임이 하나라도 있으면 true
   * @throws 없음 — 대상 없음은 false 반환
   *
   * @example
   * ```ts
   * manager.applyStyleName('본문');   // 참조 기록
   * manager.applyStyleName(null);     // [스타일없음] — styleName 키 소거
   * ```
   */
  applyStyleName(name: string | null): boolean {
    if (this._focusedNote !== null) return this.applyNoteParagraphStyleName(name);
    if (this._focusedController) {
      return this._focusedController._applyParagraphStyleName(name);
    }

    const next = name ?? undefined;
    const targets = this._resolveSelectedTextFrameTargets();
    let succeeded = false;
    for (const target of targets) {
      this._applyStyleNameToFrame(target, next);
      succeeded = true;
    }
    if (succeeded) {
      this._resolveThreadCommitHost()?.syncDocumentListCounters?.();
    }
    return succeeded;
  }

  /**
   * 포커스된 편집기의 선택 영역 런들에 문자 스타일 이름(`characterStyleName`)을 적용한다.
   * 선택 영역이 없거나 레이아웃 선택 모드이면 `false`를 반환한다 (no-op).
   */
  applyCharacterStyleName(name: string | null): boolean {
    if (this._focusedNote !== null) return this.applyNoteCharacterStyleName(name);
    if (!this._focusedController) return false;
    return this._focusedController._applyCharacterStyleName(name);
  }

  /**
   * 선택(또는 포커스)된 텍스트 프레임/문단 블록의 로컬 오버라이드를 제거한다.
   * `styleName`, `characterStyleName`, `variable`은 보존한다.
   */
  clearParagraphStyleOverrides(): boolean {
    if (this._focusedNote !== null) return this._clearNoteParagraphStyleOverrides();
    if (this._focusedController) {
      return this._focusedController._clearParagraphStyleOverrides();
    }
    const targets = this._resolveSelectedTextFrameTargets();
    let succeeded = false;
    for (const target of targets) {
      const oldValue = target.styleName;
      target.textStyle = {};
      target.paragraphStyle = {};
      if (target.paragraphs && target.paragraphs.length > 0) {
        const cleared = target.paragraphs.map((blk) => ({
          ...(blk.styleName !== undefined && { styleName: blk.styleName }),
        }));
        target.paragraphs = normalizeParagraphBlocks(cleared);
      }
      const model = target.model;
      if (model) {
        const { text: plain, runMap } = inlineToPlain(model.textContent);
        if (plain.length > 0) {
          const clearedRuns = clearInlineStyleOverridesInRange(runMap, 0, plain.length);
          model.textContent = plainToInline(plain, clearedRuns);
        }
        target.flushRender();
      }
      this._dispatchFramePropertyChange({
        frame: target,
        property: 'styleName',
        oldValue,
        newValue: oldValue,
      });
      succeeded = true;
    }
    return succeeded;
  }

  /**
   * 포커스된 편집기의 선택 영역(또는 커서 위치 런)에서 인라인 문자 스타일 오버라이드를 제거한다.
   * `characterStyleName`은 보존한다.
   */
  clearCharacterStyleOverrides(): boolean {
    if (this._focusedNote !== null) return this._clearNoteCharacterStyleOverrides();
    if (!this._focusedController) return false;
    return this._focusedController._clearCharacterStyleOverrides();
  }

  /**
   * 현재 선택(또는 포커스)된 대상의 로컬 오버라이드를 추출하여 스타일 재정의 페이로드를 반환한다.
   */
  extractStyleOverrideForRedefine(targetType: 'paragraph' | 'character'): RedefineStylePayload | null {
    if (this._focusedNote !== null) {
      return this._extractNoteStyleOverrideForRedefine(targetType);
    }
    if (this._focusedController) {
      return this._focusedController._extractStyleOverrideForRedefine(targetType);
    }
    if (targetType !== 'paragraph') return null;
    const targets = this._resolveSelectedTextFrameTargets();
    if (targets.length === 0) return null;

    const firstStyleName = targets[0]?.styleName;
    if (!firstStyleName) return null;
    if (targets.some((t) => t.styleName !== firstStyleName)) return null;

    let textStylePatch: Partial<TextStyle> = {};
    const paragraphStylePatch: Partial<ParagraphStyle> = {};
    for (const target of targets) {
      textStylePatch = mergeCoupledTextColorLayer(textStylePatch, target.textStyle);
      Object.assign(paragraphStylePatch, target.paragraphStyle ?? {});
      const firstBlock = target.paragraphs?.[0];
      if (firstBlock?.textStyle) {
        textStylePatch = mergeCoupledTextColorLayer(textStylePatch, firstBlock.textStyle);
      }
      if (firstBlock?.paragraphStyle) Object.assign(paragraphStylePatch, firstBlock.paragraphStyle);
      const model = target.model;
      if (model) {
        const { runMap } = inlineToPlain(model.textContent);
        for (const entry of runMap) {
          if (entry.characterStyleName === undefined && entry.style && Object.keys(entry.style).length > 0) {
            textStylePatch = mergeCoupledTextColorLayer(textStylePatch, entry.style);
          }
        }
      }
    }
    if (Object.keys(textStylePatch).length === 0 && Object.keys(paragraphStylePatch).length === 0) {
      return null;
    }
    return {
      targetType: 'paragraph',
      styleName: firstStyleName,
      textStylePatch,
      paragraphStylePatch,
    };
  }

  /**
   * 스레드 교차 selection에 paragraphPatch(문단 전용 필드)를 타 프레임에
   * 전파한다.
   *
   * anchor 프레임(포커스 컨트롤러)은 `_applyTextStyle`이 이미 paragraphPatch를
   * 적용했으므로 이중 적용 금지다 — 이 메서드는 selection이 교차할 때
   * **anchor 프레임을 제외한 나머지 프레임**에만 `_applyTextFrameLevelStyle`을
   * 수행한다. 문단 전용 필드는 모두 ParagraphStyle 소속으로
   * paragraphPatch에 담겨 오므로 patch 합병이 없다. 인라인 가능 필드는
   * selection 경로의 의미("그 영역에만 적용")를 유지하기 위해 전파하지 않는다.
   *
   * @param _textPatch - 미사용 (문단 필드의 ParagraphStyle 분리 후 시그니처 호환 유지)
   * @param paragraphPatch - 전파할 ParagraphStyle 부분 객체. 비어 있으면 no-op.
   * @returns 없음
   * @throws 없음
   */
  private _applyThreadParagraphStyleToSiblings(
    _textPatch: Partial<TextStyle>,
    paragraphPatch: Partial<ParagraphStyle>,
  ): void {
    const controller = this._focusedController;
    if (!controller) return;
    const selection = controller.selection;
    if (!selection) return;
    const { start, end } = selection.normalized();
    if (start.textOffset >= end.textOffset) return;

    const textFrame = (controller as unknown as { _textFrame: LayoutTextFrameElement })._textFrame;
    const threadId = findThreadByTextFrameId(this._storyEngine, textFrame.id ?? '');
    if (!threadId) return;
    const engine = this._storyEngine;
    const thread = (engine?.data.stories ?? []).find(t => t.id === threadId);
    const textFrameIds = thread?.textFrameIds ?? [];

    const model = (controller as unknown as { _textFrame: LayoutTextFrameElement })._textFrame.model;
    const isMultiBlock = model !== undefined && model !== null && (model.plainText.includes('\n') || (model.paragraphs?.length ?? 0) > 0);
    // 다중 블록 스레드에서는 블록별 문단 속성이 StoryData.paragraphs 단일 소스에 저장되므로
    // verticalAlign(프레임 박스 전용)만 타 프레임에 전파한다.
    const siblingPatch: Partial<ParagraphStyle> = isMultiBlock
      ? (paragraphPatch.verticalAlign !== undefined ? { verticalAlign: paragraphPatch.verticalAlign } : {})
      : paragraphPatch;
    if (Object.keys(siblingPatch).length === 0) return;

    for (const textFrameId of textFrameIds) {
      if (textFrameId === textFrame.id) continue;
      const coverage = this._threadtextFrameCoverage(textFrameId);
      const clipped = clipRangeTotextFrame(coverage, start.textOffset, end.textOffset);
      if (!clipped) continue;
      const el = this._pageEl.querySelector('#' + CSS.escape(textFrameId));
      if (!(el instanceof LayoutTextFrameElement)) continue;
      this._applyTextFrameLevelStyle(el, {}, siblingPatch);
      el.markStructureChangedAndRender();
    }
    this._scheduleThreadMaskSync();
  }

  /**
   * 이후 입력에 적용될 대기 스타일(pending style)을 설정한다.
   *
   * 포커스된 컨트롤러에 위임한다. 기존 런/문단에는 즉시 적용하지 않고 보관하며,
   * 이후 타이핑/붙여넣기/IME 확정 텍스트가 이 스타일의 런으로 삽입된다.
   * 커서 이동·selection 형성 시 해제된다. note 편집 상태면 노트 세션 pending으로
   * 라우팅된다 (이후 타이핑이 `setNoteBodyText`의 삽입 런이 된다).
   *
   * @param style - 이후 입력에 적용할 인라인 스타일 (부분 객체). `undefined`면 해제
   * @returns 설정 성공 여부 (포커스된 표면이 없으면 false)
   */
  setPendingNextStyle(style: Partial<TextInlineStyle> | undefined): boolean {
    const target = this._activePendingTarget();
    if (target === null) return false;
    target.setPendingNextStyle(style);
    if (this._focusedNote !== null) this._notifyNoteStyleChange();
    return true;
  }

  /**
   * 포커스 표면의 pending 스타일 대상 — 매니저가 표면 분기를 한 곳으로 모은다.
   *
   * @returns 각주/본문 표면의 `PendingStyleTarget`, 포커스가 없으면 null
   * @throws 없음
   */
  private _activePendingTarget(): PendingStyleTarget | null {
    if (this._focusedNote !== null) return this._notePending;
    return this._focusedController;
  }

  /**
   * 현재 대기 스타일을 반환한다.
   *
   * @returns 포커스된 표면(노트 세션 또는 컨트롤러)의 대기 스타일. 없으면 `undefined`
   */
  get pendingNextStyle(): Partial<TextInlineStyle> | undefined {
    return this._activePendingTarget()?.pendingNextStyle;
  }

  /**
   * pending 병합의 기저 스타일을 반환한다.
   *
   * 현재 커서 위치의 삽입점 유효 스타일(인라인 포함)로, 호스트가 pending을
   * **최초로 설정할 때** 이 값으로 시드해야 한다 — pending은 "이후 입력에
   * 적용될 전체 스타일"이므로 새로 설정하는 필드만 덮어쓰고 나머지는 현재
   * 위치의 유효 스타일을 유지해야 타이핑 연속성이 보존된다. note 편집 상태는
   * 노트 커서 위치 런의 삽입 스타일(각주/미주 유효 스타일 + 런 오버라이드)이
   * 기저가 된다. 복사본을 반환하므로 currentStyle 내부 객체의 참조 유출이
   * 없다.
   *
   * @returns pending 병합의 기저가 될 유효 스타일
   */
  get pendingBaseStyle(): Partial<TextInlineStyle> {
    return this._activePendingTarget()?.pendingBaseStyle ?? {};
  }

  /**
   * 레이아웃 선택 상태에서 스타일 주입 대상 textFrame 목록을 수집한다.
   *
   * selected 요소가 textFrame이면 그대로, content-type='text-frame' frame면
   * 그 frame의 contentElement(단일 textFrame)를 대상에 추가한다. 복수 선택이면
   * 모든 selected 요소가 대상이 된다. lock 등 접근 불가 대상은 이 단계에서 제외한다.
   */
  private _resolveSelectedTextFrameTargets(): LayoutTextFrameElement[] {
    const targets: LayoutTextFrameElement[] = [];
    for (const el of this._selectedLayouts) {
      if (el instanceof LayoutTextFrameElement) {
        if (this._textFrameEditableForStyleInjection(el)) targets.push(el);
        continue;
      }
      if (el instanceof LayoutFrameElement && el.contentType === 'text-frame') {
        const content = el.contentElement;
        if (content instanceof LayoutTextFrameElement && this._textFrameEditableForStyleInjection(content)) {
          targets.push(content);
        }
      }
    }
    return targets;
  }

  /**
   * 스타일 주입 대상 textFrame가 편집 가능한지 판정한다.
   * lock 등 편집 제한을 `isTextFrameEditable`로 재사용한다.
   */
  private _textFrameEditableForStyleInjection(textFrame: LayoutTextFrameElement): boolean {
    if (this.textEditMode) {
      return this.isTextFrameEditable(textFrame);
    }
    const parentFrame = textFrame.parentElement instanceof LayoutFrameElement ? textFrame.parentElement : null;
    return !parentFrame || !this._isFrameOrAncestorLocked(parentFrame);
  }

  /**
   * textFrame 자체 스타일에 부분 업데이트를 적용하고, 명시 주입 필드를
   * 내부 모든 인라인 런에 캐스케이드한 뒤 런 맵을 정규화한다.
   *
   * 컨트롤러가 없는(포커스 없는) selected 상태에서 동작하므로 런 맵은
   * `inlineToPlain(model.textContent)`에서 직접 추출한다.
   */
  private _applyTextFrameLevelStyle(
    textFrame: LayoutTextFrameElement,
    textPatch: Partial<TextStyle>,
    paragraphPatch: Partial<ParagraphStyle>,
  ): boolean {
    const model = textFrame.model;
    if (!model) return false;

    // 상속 회귀(inherit revert): patch 값이 inheritStyle과 동일하면 오버라이드를
    // 만들지 않고 기존 오버라이드를 제거한다. undefined 값도 오버라이드 제거 의미.
    const inheritStyle = model.inheritStyle as Record<string, unknown> | undefined;
    const resolvedTextPatch = resolvePatchAgainstInherit(
      textPatch as Record<string, unknown>,
      inheritStyle,
    ) as Partial<TextStyle>;
    const resolvedTextFramePatch = resolvePatchAgainstInherit(
      paragraphPatch as Record<string, unknown>,
      inheritStyle,
    ) as Partial<ParagraphStyle>;

    const INLINE_FIELDS = TEXT_INLINE_STYLE_FIELDS;
    const PARAGRAPH_FIELDS = PARAGRAPH_STYLE_FIELDS;
    const revertTextFields: string[] = [];
    const revertTextFrameFields: string[] = [];
    for (const field of INLINE_FIELDS) {
      // '명시적으로 undefined를 전달한' 필드만 오버라이드 제거 대상이다.
      // Partial 객체의 미정의 필드도 undefined이므로 hasOwnProperty로 구분하지 않으면
      // patch에 없는 모든 인라인 필드가 전체 런에서 삭제되는 재앙이 발생한다.
      const isExplicitlyPassed = Object.prototype.hasOwnProperty.call(textPatch, field);
      if (!isExplicitlyPassed) continue;
      if (textPatch[field] === undefined || textPatch[field] === inheritStyle?.[field]) {
        revertTextFields.push(field);
      }
    }
    for (const field of PARAGRAPH_FIELDS) {
      // ParagraphStyle 필드도 동일한 상속 회귀 감지를 적용한다.
      // patch 값이 inheritStyle과 동일하거나 명시적으로 undefined이면
      // textFrame.paragraphStyle의 해당 필드 override를 제거해야 한다.
      const isExplicitlyPassed = Object.prototype.hasOwnProperty.call(paragraphPatch, field);
      if (!isExplicitlyPassed) continue;
      if (shouldClearParagraphFieldOverride(field, paragraphPatch[field], inheritStyle?.[field])) {
        revertTextFrameFields.push(field);
      }
    }

    // DOM element의 textStyle/paragraphStyle setter를 사용한다 — 엔진 우선 단일 소스.
    // model.textStyle(엔진)을 직접 고치면 직후의 textFrame.layout()이
    // DOM element의 _textStyle(갱신 전 값)로 엔진을 되돌려 덮어쓴다.
    // element setter는 DOM 필드 갱신 + layout() + scheduleRender()를 수행한다.
    //
    // 상속 회귀 필드가 있으면 resolvePatchAgainstInherit이 해당 필드를 제거하므로
    // resolvedTextPatch/resolvedTextFramePatch가 빈 객체가 될 수 있다.
    // 그 경우에도 textFrame.textStyle/paragraphStyle에서 기존 override를
    // 제거해야 하므로, revert 필드가 있으면 항상 setter를 호출한다.
    const needsTextStyleUpdate = Object.keys(resolvedTextPatch).length > 0 || revertTextFields.length > 0;
    const needsParagraphStyleUpdate = Object.keys(resolvedTextFramePatch).length > 0 || revertTextFrameFields.length > 0;
    if (needsTextStyleUpdate) {
      const nextTextStyle: Partial<TextStyle> = { ...textFrame.textStyle, ...resolvedTextPatch };
      for (const field of revertTextFields) {
        delete (nextTextStyle as Record<string, unknown>)[field];
      }
      textFrame.textStyle = nextTextStyle as TextStyle;
    }
    if (needsParagraphStyleUpdate) {
      const nextParagraphStyle: Partial<ParagraphStyle> = { ...textFrame.paragraphStyle, ...resolvedTextFramePatch };
      for (const field of revertTextFrameFields) {
        delete (nextParagraphStyle as Record<string, unknown>)[field];
      }
      textFrame.paragraphStyle = nextParagraphStyle as ParagraphStyle;
    }

    // 다중 블록 오버라이드가 존재하는 경우, 프레임 일괄 변경으로 덮어쓴 필드를 블록 오버라이드에서 제거
    if (textFrame.paragraphs && textFrame.paragraphs.length > 0) {
      const explicitTextKeys = Object.keys(textPatch);
      const explicitParaKeys = Object.keys(paragraphPatch);
      if (explicitTextKeys.length > 0 || explicitParaKeys.length > 0) {
        const cleanedBlocks = textFrame.paragraphs.map((blk) => {
          const nextBlk = { ...blk };
          if (nextBlk.paragraphStyle && explicitParaKeys.length > 0) {
            const ps = { ...nextBlk.paragraphStyle };
            for (const k of explicitParaKeys) delete (ps as Record<string, unknown>)[k];
            if (Object.keys(ps).length > 0) nextBlk.paragraphStyle = ps;
            else delete nextBlk.paragraphStyle;
          }
          if (nextBlk.textStyle && explicitTextKeys.length > 0) {
            const ts = { ...nextBlk.textStyle };
            for (const k of explicitTextKeys) delete (ts as Record<string, unknown>)[k];
            if (Object.keys(ts).length > 0) nextBlk.textStyle = ts;
            else delete nextBlk.textStyle;
          }
          return nextBlk;
        });
        textFrame.paragraphs = normalizeParagraphBlocks(cleanedBlocks);
      }
    }

    // 상속 회귀로 제거할 인라인 필드가 있으면 전체 런 맵에서 제거한다
    let runMap: RunMap;
    if (revertTextFields.length > 0) {
      runMap = stripRunFields(inlineToPlain(model.textContent).runMap, revertTextFields);
    } else {
      runMap = inlineToPlain(model.textContent).runMap;
    }

    // 문단 기본을 '주입 후' 값으로 비교해야 캐스케이드로 기본과 같아진 필드가 정리된다
    const paragraphTextStyle = model.effectiveTextStyle;

    // 스탬프 대상 필드: 런에 필드 오버라이드가 남아 있으면 문단 폴백을 가리므로,
    // 캐스케이드 값과 함께 주입한 뒤 문단 기본과 동일해진 필드는 제거한다.
    // 데코 필드(underline/breakline/outline/색상)도 동일 — 런에 박힌 stale
    // underline:false 등이 문단 폴백을 가리면 "문단 전체 적용"이 부분 적용으로 깨진다.
    const STAMP_FIELDS = [...INLINE_FIELDS] as (keyof TextInlineStyle)[];
    const getRunBase = (entry: { start: number; characterStyleName?: string }): TextStyle =>
      resolveRunBaseStyleForOffset(paragraphTextStyle, model.paragraphs, model.data.styles, model.plainText, entry);

    const hasResolvedTextPatch = (resolvedTextPatch as Record<string, unknown>);
    if (STAMP_FIELDS.some((field) => hasResolvedTextPatch[field] !== undefined)) {
      for (const entry of runMap) {
        if (!entry.style) continue;
        const baseStyle = getRunBase(entry);
        entry.style = mergeCoupledTextColorLayer(entry.style, resolvedTextPatch) as TextInlineStyle;
        for (const field of INLINE_FIELDS) {
          if (entry.style[field] === baseStyle[field]) {
            delete entry.style[field];
          }
        }
      }
    }

    const normalized = normalizeRunMap(runMap, model.effectiveTextStyle, getRunBase);
    model.textContent = plainToInline(inlineToPlain(model.textContent).text, normalized);
    // textContent setter가 _dirty만 설정하므로, 이벤트를 받는 쪽이
    // extractData/printPostData를 읽기 전에 커밋(layoutText)이 반드시 선행해야 한다.
    textFrame.flushRender();
    this._syncTableAutoGrowForTextFrame(textFrame);
    return true;
  }

  /**
   * 등록된 모든 편집 컨트롤러를 반환한다.
   */
  get controllers(): Set<TextEditController> {
    return new Set(this._controllers);
  }

  /**
   * 단락 요소 또는 ID로 포커스를 설정한다.
   *
   * 지정된 단락이 편집 모드가 아니면 `editable = true`로 설정하여
   * `TextEditController`를 생성한 뒤 포커스를 부여한다.
   * 단락을 찾을 수 없거나 등록되지 않은 경우 `false`를 반환한다.
   *
   * @param target - 포커스를 설정할 단락 요소 또는 단락 요소의 ID
   * @param options - 커서 위치 및 선택 영역 설정 옵션 (선택 사항)
   * @param options.cursorOffset - 포커스 후 커서를 배치할 소스 텍스트 오프셋.
   *   생략하면 커서 위치를 변경하지 않는다.
   * @param options.selection - 포커스 후 설정할 선택 영역.
   *   `cursorOffset`과 함께 지정하면 `selection`의 적용이 우선이며,
   *   커서 위치는 `selection.focus.textOffset`으로 설정된다.
   * @returns 포커스 설정 성공 여부
   */
  focusTextFrame(
    target: LayoutTextFrameElement | string,
    options?: { cursorOffset?: number; selection?: SelectionRange; cursorBias?: CursorBias },
  ): boolean {
    // EDITING_TEXT.md §3.6.6 계약: 텍스트 편집 모드가 아니면 자동 활성화한다.
    if (!this._textEditMode) this.textEditMode = true;
    let textFrame: LayoutTextFrameElement | null;

    if (typeof target === 'string') {
      textFrame = this._materializeTextFrame(target);
    } else {
      textFrame = target;
    }

    if (!textFrame) return false;

    if (this._isAncestorHidden(textFrame)) return false;

    let resolvedOptions = options;
    if (!options?.selection && options?.cursorOffset === undefined) {
      const redirect = this._findThreadFocusRedirectTarget(textFrame, { materialize: true });
      if (redirect) {
        textFrame = redirect.textFrame;
        resolvedOptions = { cursorOffset: redirect.cursorOffset };
      }
    }

    if (!textFrame.editableText) {
      textFrame.editableText = true;
    }

    let controller = this._findControllerByTextFrame(textFrame);
    if (!controller) {
      // 컨트롤러 인덱스(Set)에 없어도 문단에 실제 연결된 컨트롤러가 있으면
      // 그것을 소유한다 — destroy/재생성은 편집 세션(IME 조합·pending 스타일·
      // 커서)을 파괴하고 네이티브 blur를 유발한다 (실측: 미포커스 문단 빠른
      // dblclick에서 focused 소실 — 인덱스 누락 판정이 이 경로를 탔다).
      controller = textFrame.editController;
    }
    if (!controller) {
      textFrame.editableText = false;
      textFrame.editableText = true;
      controller = this._findControllerByTextFrame(textFrame);
    }
    if (!controller) return false;

    if (this._focusedNote !== null) {
      this.blurNote();
    }
    controller.focus();

    if (resolvedOptions?.selection) {
      controller.setSelection(resolvedOptions.selection);
    } else if (resolvedOptions?.cursorOffset !== undefined) {
      controller.setCursor(
        { textOffset: resolvedOptions.cursorOffset },
        resolvedOptions.cursorBias ?? 'start',
      );
    }

    return true;
  }

  /**
   * 문단 id로 문단 요소를 확정한다 — 분리(parked) 상태면 먼저 마운트를 시도한다.
   *
   * 이미 DOM에 마운트되어 있으면 즉시 반환하고(fast-path — 불필요한 엔진 트리
   * 순회 회피), 없을 때만 호스트의 `ensureTextFrameMounted`를 호출한 뒤 DOM을
   * 재조회한다("마운트 후 조회" — ThreadStatusChip·PageUp/Down 스레드 이동과
   * 동일한 순서의 엔진 내부 버전). 미구현 호스트·불명 id·마운트 실패에는 기존
   * `querySelector` 결과(또는 `null`)를 그대로 돌려준다.
   *
   * @param textFrameId - 문단 id
   * @returns 문단 요소. DOM에 없으면 `null`
   * @throws 없음 — 호스트 훅 계약상 마운트 실패는 예외가 아니다
   */
  private _materializeTextFrame(textFrameId: string): LayoutTextFrameElement | null {
    const selector = '#' + CSS.escape(textFrameId);
    const existing = this._pageEl.querySelector(selector);
    if (existing instanceof LayoutTextFrameElement) return existing;
    this._pageEl.ensureTextFrameMounted?.(textFrameId);
    const el = this._pageEl.querySelector(selector);
    return el instanceof LayoutTextFrameElement ? el : null;
  }

  private _findThreadFocusRedirectTarget(
    textFrame: LayoutTextFrameElement,
    options: { materialize?: boolean } = {},
  ): { textFrame: LayoutTextFrameElement; cursorOffset: number } | null {
    if (!textFrame.id) return null;
    // materialize는 마운트 부작용을 수반한다 — 실제 리다이렉트 경로만 true를
    // 명시하고, 후보 나열(Tab 필터)은 기본값 false로 무부작용을 유지한다 (P2).
    const materialize = options.materialize === true;
    const focusableEls = new Map<string, LayoutTextFrameElement>();
    const resolved = resolveThreadFocusTarget(this._storyEngine, textFrame.id, (id) => {
      const el = materialize
        ? this._materializeTextFrame(id)
        : this._pageEl.querySelector('#' + CSS.escape(id));
      if (el instanceof LayoutTextFrameElement && !this._isAncestorHidden(el)) {
        focusableEls.set(id, el);
        return true;
      }
      return false;
    });
    if (!resolved || resolved.targetTextFrameId === textFrame.id) return null;
    const targetEl = focusableEls.get(resolved.targetTextFrameId);
    if (!targetEl) return null;
    return { textFrame: targetEl, cursorOffset: resolved.cursorOffset };
  }

  /**
   * 빈 후속 스레드 프레임 클릭·더블클릭 시 실제 커서가 놓여야 할 앞선 프레임의 끝으로
   * 포커스를 리다이렉트한다.
   *
   * @internal
   */
  _resolveThreadFocusRedirect(textFrame: LayoutTextFrameElement): boolean {
    const redirect = this._findThreadFocusRedirectTarget(textFrame, { materialize: true });
    if (!redirect) return false;
    return this.focusTextFrame(redirect.textFrame, { cursorOffset: redirect.cursorOffset });
  }

  private _getAdjacentThreadCoverage(
    textFrameIds: string[],
    currentIdx: number,
  ): {
    prevId: string | null;
    prevHasCoverage: boolean;
    nextId: string | null;
    nextHasCoverage: boolean;
  } {
    const prevId = currentIdx > 0 ? textFrameIds[currentIdx - 1] : null;
    const prevHasCoverage = prevId !== null && this._threadtextFrameCoverage(prevId) !== null;
    const nextId = currentIdx < textFrameIds.length - 1 ? textFrameIds[currentIdx + 1] : null;
    const nextHasCoverage = nextId !== null && this._threadtextFrameCoverage(nextId) !== null;
    return { prevId, prevHasCoverage, nextId, nextHasCoverage };
  }

  private _isEmptyTrailingThreadFrame(textFrame: LayoutTextFrameElement): boolean {
    if (!textFrame.id || !textFrame.model?.isThreadtextFrame) return false;
    return this._findThreadFocusRedirectTarget(textFrame, { materialize: false }) !== null;
  }

  private _findThreadCoverageBounds(textFrameIds: string[]): {
    first: { id: string; start: number; end: number } | null;
    last: { id: string; start: number; end: number } | null;
  } {
    let first: { id: string; start: number; end: number } | null = null;
    let last: { id: string; start: number; end: number } | null = null;
    for (const id of textFrameIds) {
      const cov = this._threadtextFrameCoverage(id);
      if (!cov) continue;
      const entry = { id, start: cov.start, end: cov.end };
      if (first === null) first = entry;
      last = entry;
    }
    return { first, last };
  }

  /**
   * 단락 요소에 해당하는 편집 컨트롤러를 찾는다.
   */
  private _findControllerByTextFrame(textFrame: LayoutTextFrameElement): TextEditController | null {
    for (const controller of this._controllers) {
      if ((controller as unknown as { _textFrame: LayoutTextFrameElement })._textFrame === textFrame) {
        return controller;
      }
    }
    return null;
  }

  /**
   * 단락 요소 또는 ID로 포커스를 해제한다.
   *
   * 지정된 단락이 현재 포커스된 단락이면 커서와 선택 영역을 숨기고
   * `focusChange` 이벤트를 발생시킨다. 포커스된 단락이 아니면 아무 동작도 하지 않는다.
   *
   * `target`을 생략하면 현재 포커스된 단락의 포커스를 해제한다.
   *
   * @param target - 포커스를 해제할 단락 요소, 단락 요소의 ID, 또는 생략
   * @returns 포커스 해제 성공 여부. 포커스된 단락이 없으면 `false`.
   */
  blurTextFrame(target?: LayoutTextFrameElement | string): boolean {
    if (!this._focusedController) return false;

    if (target === undefined) {
      (this._focusedController as unknown as { _blurInternal(): void })._blurInternal();
      return true;
    }

    let textFrame: LayoutTextFrameElement | null;

    if (typeof target === 'string') {
      const element = this._pageEl.querySelector('#' + CSS.escape(target));
      textFrame = element instanceof LayoutTextFrameElement
        ? element
        : null;
    } else {
      textFrame = target;
    }

    if (!textFrame) return false;

    const currentTextFrame = this._focusedController['_textFrame'] as LayoutTextFrameElement;
    if (currentTextFrame !== textFrame) return false;

    (this._focusedController as unknown as { _blurInternal(): void })._blurInternal();
    return true;
  }

  /**
   * 스레드 프레임의 story 절대 오프셋 커버리지.
   * `edit-manager-introspect.ts`의 `threadtextFrameCoverage` 모듈 함수에 위임한다.
   */
  private _threadtextFrameCoverage(
    textFrameId: string,
  ): { start: number; end: number } | null {
    return threadtextFrameCoverage(this._storyEngine, textFrameId);
  }

  /**
   * story 절대 오프셋이 현재 포커스된 스레드 프레임의 visible 영역 밖이면
   * 소유 프레임으로 포커스를 이관한다.
   * 스레드 프레임의 편집 커서는 story 절대 좌표계를 쓴다 (mapper 통일).
   * 화살표/타이핑으로 커서가 프레임의 visible 영역을 벗어나면 사용자에게
   * 커서가 보이지 않는다 — 이관 대상 프레임을 찾아 같은 story 오프셋으로
   * 포커스를 옮긴다. 커서가 story 끝을 넘으면 마지막 프레임 tail에 머문다.
   *
   * **경계점 소유 편입**: 커서가 두 프레임의 경계(= 이전 tail === 다음
   * contentFrom)에 있으면 양쪽 coverage 모두 소유권을 주장한다. 이때는
   * 이동 방향으로 소유를 정한다 — 왼쪽 이동(ArrowLeft/ArrowUp)이면 이전
   * 프레임 끝, 오른쪽/아래 이동이면 다음 프레임 시작. 방향 미지정(null,
   * 타이핑 흐름 넘김)이면 현재 프레임을 유지한다 (갑작스러운 포커스 점프 방지).
   *
   * @param storyOffset - story 절대 오프셋
   * @param approachDirection - 이동 방향 ('left' | 'right' | null).
   *   경계점에서의 소유 프레임 판정에만 사용된다.
   * @returns 포커스를 이관했으면 true (이관 없이 현재 프레임 유지면 false)
   */
  transferCursorToOwningThreadtextFrame(
    storyOffset: number,
    approachDirection: 'left' | 'right' | null = null,
  ): boolean {
    const current = this.focusedTextFrame;
    const engine = this._storyEngine;
    if (!engine || !current) return false;

    const owner = findStoryByTextFrameId(engine, current.id);
    if (!owner) return false;
    const textFrameIds = owner.textFrameIds ?? [];
    const currentIdx = textFrameIds.indexOf(current.id);
    if (currentIdx < 0) return false;

    // 현재 프레임이 소유하면 이관 없음 — 경계점에서는 방향이 소유를 결정한다.
    // 경계점은 start(= 이전 프레임 tail과 공유)와 end(= 다음 프레임 start와 공유)
    // 양쪽이 있다 — tail 오프셋은 이전 프레임의 visible 끝이자 다음 프레임의
    // 배치 시작이므로 양쪽 coverage가 동시에 주장한다. 왼쪽 이동은 start 경계점에서
    // 이전 프레임으로 편입, 오른쪽/아래 이동은 end 경계점에서 다음 프레임으로
    // 편입한다 (실측 결함: end 경계점 분기 부재로 ArrowDown@tail이 "소유" 판정으로
    // early return해 다음 프레임으로 이관되지 않았다).
    const own = this._threadtextFrameCoverage(current.id);
    const atBoundaryStart = own !== null && storyOffset === own.start;
    const atBoundaryEnd = own !== null && storyOffset === own.end;
    const { prevId, prevHasCoverage, nextId, nextHasCoverage } =
      this._getAdjacentThreadCoverage(textFrameIds, currentIdx);
    if (own && storyOffset >= own.start && storyOffset <= own.end) {
      const hasLeftClaim = atBoundaryStart && approachDirection === 'left' && prevHasCoverage;
      const hasRightClaim = atBoundaryEnd && approachDirection === 'right' && nextHasCoverage;
      if (!hasLeftClaim && !hasRightClaim) {
        return false;
      }
    }

    // 이관 대상: 오프셋을 커버하는 프레임 (없으면 경계 클램프)
    let targetId: string | null = null;
    let targetOffset = storyOffset;
    if (atBoundaryStart && approachDirection === 'left' && prevHasCoverage && prevId !== null) {
      // 경계점 왼쪽 편입: 이전 프레임의 끝(= 현재 start)으로
      targetId = prevId;
      targetOffset = storyOffset;
    } else if (atBoundaryEnd && approachDirection === 'right' && nextHasCoverage && nextId !== null) {
      // 경계점 오른쪽 편입: 다음 프레임의 시작(= 현재 end)으로.
      // 커서는 다음 프레임의 첫 글자 앞에 놓인다 — ArrowDown@tail의 자연스러운
      // 착지점이며, ArrowRight@tail과 동일한 오프셋 시맨틱(경계 공유 지점)이다.
      targetId = nextId;
      targetOffset = storyOffset;
    } else {
      for (const id of textFrameIds) {
        const cov = this._threadtextFrameCoverage(id);
        if (!cov) continue;
        if (storyOffset >= cov.start && storyOffset <= cov.end) {
          if (id === current.id) return false;
          targetId = id;
          targetOffset = storyOffset;
          break;
        }
      }
    }
    if (targetId === null) {
      // 커버 프레임 없음 — story 앞/뒤 비어 있지 않은 프레임으로 클램프
      const { first, last } = this._findThreadCoverageBounds(textFrameIds);
      if (first && storyOffset <= first.start) {
        targetId = first.id;
        targetOffset = first.start;
      } else if (last) {
        targetId = last.id;
        targetOffset = last.end;
      }
    }
    if (targetId === null || targetId === current.id) return false;

    const targetEl = this._materializeTextFrame(targetId);
    if (!targetEl) return false;
    if (!targetEl.editableText) {
      targetEl.editableText = true;
    }
    this.focusTextFrame(targetEl, { cursorOffset: targetOffset });
    return true;
  }

  /**
   * Shift+Arrow 선택 확장의 프레임 경계 이관 — anchor를 story 절대로
   * 보존한 채 focus 오프셋의 소유 프레임으로 포커스를 옮긴다.
   *
   * `transferCursorToOwningThreadtextFrame`과 소유 판정(경계점 방향 소유)을
   * 공유하지만, 커서 이관과 달리 **selection을 유지·확장**한다 — 이관 전
   * 컨트롤러의 selection anchor(없으면 현재 offset)를 취득해 대상 프레임
   * 컨트롤러에 `SelectionRange.fromOffsets(anchor, storyOffset)`로
   * 재구성한다. story 절대 좌표계 덕분에 anchor는 프레임이 바뀌어도
   * 그대로 유효하다.
   *
   * **overset 클램프**: storyOffset이 체인 어느 프레임 커버리지에도 닿지
   * 않으면(overset 진입 시도) `clampOffsetToThreadChain`으로 체인
   * 가장자리로 끌여당겨진다 — 표시되지 않는 구간으로의 확장은 금지다.
   *
   * **수직 이동의 x-carry 미지원**: 프레임 경계에서 수직 확장은 이전/다음
   * 프레임의 경계 오프셋(이전 tail 또는 다음 contentFrom)으로 착지한다 —
   * 엔진 라인 데이터가 프레임별로 분리되어 x 좌표 이월의 정확성을
   * 보장할 수 없다 (v2 계약).
   *
   * @param storyOffset - 확장할 story 절대 평문 오프셋
   * @param approachDirection - 이동 방향. 경계점에서의 소유 프레임 판정과
   *   이관 착지점(좌측=이전 프레임 끝, 우측/하측=다음 프레임 시작)에 사용된다.
   * @returns 이관+확장이 일어났으면 true. 소유 프레임 유지/이관 불가면 false.
   * @throws 없음
   * @example
   * ```ts
   * // frame1 끝(coverage end)에서 Shift+ArrowRight — 다음 프레임 시작으로 확장
   * manager.transferSelectionToOwningThreadtextFrame(cov1.end + 1, 'right');
   * ```
   */
  transferSelectionToOwningThreadtextFrame(
    storyOffset: number,
    approachDirection: 'left' | 'right' | 'up' | 'down',
  ): boolean {
    const current = this.focusedTextFrame;
    const engine = this._storyEngine;
    if (!engine || !current) return false;

    const owner = findStoryByTextFrameId(engine, current.id);
    if (!owner) return false;
    const textFrameIds = owner.textFrameIds ?? [];
    const currentIdx = textFrameIds.indexOf(current.id);
    if (currentIdx < 0) return false;

    const direction: 'left' | 'right' = approachDirection === 'left' || approachDirection === 'up'
      ? 'left'
      : 'right';

    // 확장 focus가 현재 프레임 커버리지 내부면 이관 없음 — 일반 Shift 확장은
    // 컨트롤러 내부 경로(`_extendSelection`)가 소유한다. 이 함수는 coverage
    // 밖 목표만 이관한다. 경계 공유 오프셋은 방향 소유 판정과 동일하게
    // 밖 목표로 취급한다 (left → 이전 프레임, right → 다음 프레임).
    const { prevId, prevHasCoverage, nextId, nextHasCoverage } =
      this._getAdjacentThreadCoverage(textFrameIds, currentIdx);
    const own = this._threadtextFrameCoverage(current.id);
    if (own && storyOffset > own.start && storyOffset < own.end) return false;
    if (own && storyOffset === own.start && direction === 'right' && currentIdx > 0) return false;
    if (own && storyOffset === own.end && direction === 'left' && currentIdx < textFrameIds.length - 1) return false;

    // anchor 취득 — 이관 대상 판정에 실패해도 컨트롤러를 건드리지 않는다.
    const focusedController = this._focusedController;
    if (!focusedController) return false;
    const selection = focusedController.selection;

    // 이관 대상 프레임 판정 — 커서 이관과 동일 규칙(경계점 방향 소유)이되,
    // 확장은 "목표 오프셋의 소유 프레임"으로 포커스만 옮기고 selection은
    // anchor + storyOffset으로 재구성된다. 빈 후속/선행 프레임(coverage === null)은
    // 이관 대상에서 제외한다.
    let targetId: string | null = null;
    if (direction === 'left' && prevHasCoverage && prevId !== null && own !== null && storyOffset < own.start) {
      targetId = prevId;
    } else if (direction === 'right' && nextHasCoverage && nextId !== null && own !== null && storyOffset > own.end) {
      targetId = nextId;
    } else {
      for (const id of textFrameIds) {
        if (id === current.id) continue;
        const cov = this._threadtextFrameCoverage(id);
        if (cov && storyOffset >= cov.start && storyOffset <= cov.end) {
          targetId = id;
          break;
        }
      }
    }
    if (targetId === null || targetId === current.id) return false;

    // overset 클램프 — 목표가 체인 합집합 밖이면 가장자리로 끌어당긴다.
    const chainCovs = textFrameIds.map(id => this._threadtextFrameCoverage(id));
    const clampedOffset = clampOffsetToThreadChain(chainCovs, storyOffset);

    // anchor 3단 복원 — 키 반복(hold) 환경에서 이전 프레임의 keydown이
    // 클리어된 상태로 처리되면 컨트롤러 selection이 null일 수 있다. 이때
    // (1) 현재 selection (2) 마지막 mask 동기 스냅샷(_threadSelection —
    // 이관 직전 anchor의 유일한 생존본) (3) 커서 offset 순으로 복원해
    // 교차 선택이 절반 소실되는 것을 방지한다.
    const finalAnchor = selection?.anchor.textOffset
      ?? this._threadSelection?.anchor
      ?? (focusedController as unknown as { cursorOffset: number }).cursorOffset;

    const targetEl = this._materializeTextFrame(targetId);
    if (!targetEl) return false;
    if (!targetEl.editableText) {
      targetEl.editableText = true;
    }
    if (!this.focusTextFrame(targetEl, {
      cursorOffset: clampedOffset,
    })) {
      return false;
    }
    // setSelection을 cursorOffset(=setCursor) 이후에 수행한다 — focusTextFrame의
    // selection 옵션은 setSelection(anchor, focus)만 하고 `CursorModel.offset`을
    // 갱신하지 않는다. offset이 이전 프레임의 옛값으로 남으면 다음 Shift 키가
    // coverage 밖 목표(옛값 ± 1)를 계산해 되돌아가는 이관 루프가 생긴다.
    // [이중 갱신 의존성 — 감사 REF-3] setSelection도 offset을 focus로 갱신하므로
    // 이 호출은 방어적 중복이며, 어느 쪽 계약으로 회귀해도 offset이 최신으로
    // 수렴한다. **정리 시 의존성**: cursorOffset 경로 또는 setSelection의
    // offset 갱신 중 하나를 제거하려면 나머지 하나가 offset을 갱신함을 먼저
    // 확인해야 한다 — 양쪽 모두 갱신하지 않게 줄이면 이관 루프가 재발한다
    // (EDITING_TEXT.md §14.1.1 구현 계약. verify-thread-selection 항목 14-19).
    const targetController = this._focusedController;
    targetController?.setSelection(SelectionRange.fromOffsets(finalAnchor, clampedOffset));
    this._scheduleThreadMaskSync();
    return true;
  }

  // ─── Thread Selection ─────────────────────────────────────────

  /**
   * 스레드 교차 텍스트 선택을 설정한다.
   *
   * 스레드 미발견이면 `false`. focus 오프셋의 소유 프레임을 판정해(경계는
   * 다음 프레임 우선, coverage 밖은 최근접 프레임 가장자리 클램프) 선택을
   * 적용한다 — 포커스 컨트롤러가 체인 소속이면 그대로 `setSelection`하고,
   * 아니면 `focusTextFrame(프레임요소, { selection })`로 포커스를 옮긴다.
   * 적용 후 타 프레임 mask를 rAF 재동기한다.
   *
   * @param threadId - 대상 스레드 id
   * @param anchor - 선택 시작 (story 절대 평문 오프셋, 방향 보존)
   * @param focus - 선택 끝 (story 절대 평문 오프셋, 방향 보존)
   * @returns 설정 성공 여부. 스레드 미발견이면 false.
   * @throws 없음
   * @example
   * ```ts
   * manager.setThreadSelection('thread-1', 50, 150); // frame1 시작 ~ frame2 중간
   * ```
   */
  setThreadSelection(threadId: string, anchor: number, focus: number): boolean {
    const engine = this._storyEngine;
    if (!engine) return false;
    const thread = (engine.data.stories ?? []).find(t => t.id === threadId);
    if (!thread) return false;
    const textFrameIds = thread.textFrameIds ?? [];
    if (textFrameIds.length === 0) return false;

    // focus 오프셋 소유 프레임 판정: 경계 오프셋은 다음 프레임 우선(이전
    // 프레임 cov.end == 다음 cov.start). coverage 밖은 실제 텍스트가 표시 중인
    // 첫/마지막 프레임으로 클램프한다 (빈 후속 프레임 제외).
    let ownertextFrameId: string | null = null;
    for (const id of textFrameIds) {
      const cov = this._threadtextFrameCoverage(id);
      if (cov && focus >= cov.start && focus < cov.end) {
        ownertextFrameId = id;
        break;
      }
    }
    if (ownertextFrameId === null) {
      const { first, last } = this._findThreadCoverageBounds(textFrameIds);
      if (!first) {
        ownertextFrameId = textFrameIds[0];
      } else if (focus <= first.start) {
        ownertextFrameId = first.id;
      } else {
        ownertextFrameId = (last ?? first).id;
      }
    }

    const ownerEl = this._pageEl.querySelector('#' + CSS.escape(ownertextFrameId));
    if (!(ownerEl instanceof LayoutTextFrameElement)) return false;

    const focusedController = this._focusedController;
    const focusedTextFrameId = focusedController
      ? (focusedController as unknown as { _textFrame: LayoutTextFrameElement })._textFrame.id
      : undefined;
    const focusedInChain = focusedTextFrameId !== undefined && focusedTextFrameId !== null
      && textFrameIds.some(id => id === focusedTextFrameId);

    if (focusedInChain && focusedController) {
      // anchor 방향 보존 — normalized가 아니다 (역방향 드래그 보존 계약).
      focusedController.setSelection(SelectionRange.fromOffsets(anchor, focus));
    } else {
      if (!this.focusTextFrame(ownerEl, { selection: SelectionRange.fromOffsets(anchor, focus) })) {
        return false;
      }
    }

    this._scheduleThreadMaskSync();
    return true;
  }

  /**
   * 스레드 교차 선택을 해제한다 — 전 프레임 mask 제거 + 컨트롤러 selection 해제.
   *
   * @returns 없음
   * @throws 없음
   */
  clearThreadSelection(): void {
    this._clearThreadMasks();
    this._threadSelection = null;
    const controller = this._focusedController;
    if (controller) {
      const textFrame = (controller as unknown as { _textFrame: LayoutTextFrameElement })._textFrame;
      const engine = this._storyEngine;
      if (textFrame.id && findThreadByTextFrameId(engine, textFrame.id)) {
        (controller as unknown as { _clearSelection(): void })._clearSelection();
      }
    }
  }

  /**
   * 현재 스레드 교차 선택을 반환한다 (파생 뷰).
   *
   * 단일 소스는 포커스 컨트롤러의 `SelectionRange`다 — 컨트롤러 selection이
   * 스레드 프레임 소속이면 `{ threadId, anchor, focus }`를 조립하고 아니면
   * null. 이중 상태 없음: `_threadSelection` 필드는 mask 동기 중간 스냅샷일
   * 뿐 진실이 아니다. **컨트롤러 부재 폴백 계약 (감사 REF-8)**: `!controller`
   * 시 반환하는 필드값은 unpark 전 잔존 스냅샷일 수 있다 — 소멸은 park 강등
   * 계약(`_unregister`의 null화)이 보장하며, park 경로 밖 파생 경로에서
   * 스냅샷이 남아 있으면 park 전 상태가 노출될 수 있다 (현행 계약 — 동작
   * 변경 없음).
   *
   * @returns 스레드 교차 선택 상태. 비스레드/선택 없음이면 null.
   * @throws 없음
   */
  get threadSelection(): StorySelectionState | null {
    const controller = this._focusedController;
    if (!controller) return this._threadSelection;
    const selection = controller.selection;
    if (!selection) return null;
    const textFrame = (controller as unknown as { _textFrame: LayoutTextFrameElement })._textFrame;
    const threadId = findThreadByTextFrameId(this._storyEngine, textFrame.id ?? '');
    if (!threadId) return null;
    return { threadId, anchor: selection.anchor.textOffset, focus: selection.focus.textOffset };
  }

  /**
   * 스레드 체인 프레임 히트테스트 위임 — 클라이언트 좌표를 story 절대
   * 평문 오프셋으로 매핑한다 (`thread-selection.ts` 순수 유틸 소비).
   *
   * @param threadId - 대상 스레드 id
   * @param clientX - 뷰포트 x 좌표
   * @param clientY - 뷰포트 y 좌표
   * @returns 히트 결과. 스레드 미발견/어떤 프레임도 히트하지 않으면 null.
   * @throws 없음
   */
  mapPointToThreadOffset(threadId: string, clientX: number, clientY: number): ThreadtextFrameHit | null {
    return mapPointToThreadtextFrames(this._storyEngine, threadId, this._pageEl, clientX, clientY, this._scale);
  }

  /**
   * 문단 id의 소속 스레드 id를 조회한다 (컨트롤러 드래그 폴백용 공개 위임).
   *
   * @param textFrameId - 프레임 문단 id
   * @returns 소속 스레드 id. 비스레드/미발견이면 null.
   * @throws 없음
   */
  findThreadIdByTextFrame(textFrameId: string): string | null {
    return findThreadByTextFrameId(this._storyEngine, textFrameId);
  }

  /**
   * 두 프레임을 스레드로 연결한다 (스레드 생성/확장).
   *
   * 대상 프레임은 자기 콘텐츠가 비어 있어야 한다 — 스레딩은 story 텍스트를
   * 대상 프레임에 주입하므로, 기존 콘텐츠가 있으면 소실되기 때문이다
   * (텍스트 소실 금지 불변식). 대상이 다른 스토리(2프레임 이상)에 소속된
   * 경우 병합은 v1 비지원이며 `threadChange{kind:'reject', reason:'target-threaded'}`
   * 로 거절된다. 성공 시 `threadChange{kind:'link'}`가 발생하고 호스트
   * undo 히스토리가 스냅샷을 갱신한다.
   *
    * @param source - 삽입 기준 프레임 (`ThreadTarget`)
    * @param target - 삽입할 프레임 (`ThreadTarget`)
    * @param options - 삽입 위치. 기본 `{ position: 'after' }`
    * @param options.position - 소스 기준 `'after'`(out-port) / `'before'`(in-port prepend)
    * @param options.force - true면 대상 콘텐츠가 있어도 `target-has-content` 거절을
    *   건너뛰고 강제 연결한다. 대상의 기존 텍스트는 story 주입으로 폐기되므로
    *   호출자는 사용자 확인 후에만 사용해야 한다 (텍스트 소실 명시 승인).
    * @returns 성공 시 true. 거절 시 false (+`threadChange` reject 디스패치)
    * @throws 없음
   *
   * @example
   * ```ts
   * // A의 out-port → B (A 뒤에 B 삽입)
   * manager.linkTextFrames(frameA, frameB);
   * // B의 in-port → A (B 앞에 A 삽입)
   * manager.linkTextFrames(frameB, frameA, { position: 'before' });
   * ```
   */
  linkTextFrames(
    source: ThreadTarget,
    target: ThreadTarget,
    options?: { position?: 'after' | 'before'; force?: boolean },
  ): boolean {
    const resolvedSource = this._resolveThreadTarget(source);
    const resolvedTarget = this._resolveThreadTarget(target);
    const sourceId = resolvedSource.frameId;
    const targetId = resolvedTarget.frameId;
    const reject = (reason: ThreadRejectReason): false => {
      this._dispatchThreadChange({
        kind: 'reject',
        reason,
        sourceId: sourceId ?? undefined,
        targetId: targetId ?? undefined,
      });
      return false;
    };

    const engine = this._storyEngine;
    if (!engine || !sourceId || !targetId) return reject('not-found');
    if (this._isThreadTargetLocked(resolvedSource.element)
      || this._isThreadTargetLocked(resolvedTarget.element)) return reject('locked');
    const host = this._resolveThreadCommitHost();
    if (!host) return reject('not-found');

    host.confirmThreadChain();
    const stories = engine.data.stories ?? [];
    const resolvableIds = this._collectThreadResolvableIds(engine, stories, [sourceId, targetId]);
    const sourcePe = engine.findEngineById(sourceId);
    const sourceContent = sourcePe instanceof TextFrameEngine ? sourcePe.textContent : undefined;
    const result = linkStoryFrames(
      stories,
      sourceId,
      targetId,
      options?.position ?? 'after',
      resolvableIds,
      {
        targetIsEmpty: this._isThreadFrameEmpty(engine, targetId) || (options?.force ?? false),
        sourceContent,
      },
    );
    if (!result.ok) return reject(result.reason);

    this.clearThreadSelection();
    host.stories = result.stories;
    this._dispatchThreadChange({
      kind: 'link',
      storyId: result.storyId,
      textFrameIds: result.textFrameIds,
      sourceId,
      targetId,
    });
    return true;
  }

  /**
   * 프레임을 소속 스토리에서 제거한다 (excise — 단일 프레임 해제).
   *
   * 잔여 체인의 텍스트는 재류하며, 해제된 프레임은 무소속·빈 상태로 방출된다
   * (텍스트 소실 없음). 결과 체인이 1프레임이면 스토리를 유지해 자동 분할의
   * 재클레임을 막는다.
   *
   * @param target - 해제할 프레임 (`ThreadTarget`)
   * @returns 성공 시 true. 미소속/미발견/잠김이면 false (+reject 디스패치)
   * @throws 없음
   */
  unlinkTextFrame(target: ThreadTarget): boolean {
    const resolved = this._resolveThreadTarget(target);
    const targetId = resolved.frameId;
    const reject = (reason: ThreadRejectReason): false => {
      this._dispatchThreadChange({ kind: 'reject', reason, targetId: targetId ?? undefined });
      return false;
    };

    const engine = this._storyEngine;
    if (!engine || !targetId) return reject('not-found');
    if (this._isThreadTargetLocked(resolved.element)) return reject('locked');
    const host = this._resolveThreadCommitHost();
    if (!host) return reject('not-found');

    host.confirmThreadChain();
    const stories = engine.data.stories ?? [];
    const resolvableIds = this._collectThreadResolvableIds(engine, stories, [targetId]);
    const result = unlinkStoryFrame(stories, targetId, resolvableIds);
    if (!result.ok) return reject(result.reason);

    this.clearThreadSelection();
    host.stories = result.stories;
    this._dispatchThreadChange({
      kind: 'unlink',
      storyId: result.storyId,
      textFrameIds: result.textFrameIds,
      targetId,
    });
    return true;
  }

  /**
   * 스토리를 대상 프레임 경계에서 분할한다 ("스레드 해제").
   *
   * 상류는 전체 텍스트를 유지하고(새 tail에서 오버셋 가능), 하류는 빈 프레임
   * 체인으로 분리된다. InDesign의 "연결 해제 후 하류 프레임은 비어 있음"
   * 패리티이며 텍스트는 소실되지 않는다.
   *
   * @param target - 분할 기준 프레임 (`ThreadTarget`)
   * @param at - `'after'` = target까지 상류 / `'before'` = target부터 하류
   * @returns 성공 시 true. 경계 무효(체인 끝)면 false (+reject `'invalid'`)
   * @throws 없음
   */
  splitThread(target: ThreadTarget, at: 'before' | 'after'): boolean {
    const resolved = this._resolveThreadTarget(target);
    const targetId = resolved.frameId;
    const reject = (reason: ThreadRejectReason): false => {
      this._dispatchThreadChange({ kind: 'reject', reason, targetId: targetId ?? undefined });
      return false;
    };

    const engine = this._storyEngine;
    if (!engine || !targetId) return reject('not-found');
    if (this._isThreadTargetLocked(resolved.element)) return reject('locked');
    const host = this._resolveThreadCommitHost();
    if (!host) return reject('not-found');

    host.confirmThreadChain();
    const stories = engine.data.stories ?? [];
    const resolvableIds = this._collectThreadResolvableIds(engine, stories, [targetId]);
    const result = splitStory(stories, targetId, at, resolvableIds);
    if (!result.ok) return reject(result.reason);

    this.clearThreadSelection();
    host.stories = result.stories;
    this._dispatchThreadChange({
      kind: 'split',
      storyId: result.storyId,
      textFrameIds: result.textFrameIds,
      targetId,
    });
    return true;
  }

  /**
   * 포트 드래그 드롭 지점에 새 text-frame 프레임을 생성한다 (P4).
   *
   * 삽입 컨트롤러의 생성 로직을 재사용하며(`InsertController.createTextFrameLike`),
   * 문서 호스트에서는 `layout()`으로 엔진 트리 편입까지 보장한다. `container`가
   * 주어지면(group-article 등) 그 내부에, 아니면 드롭 지점 페이지에 생성한다.
   * 연결은 호출자가 `linkTextFrames`로 수행한다.
   *
   * @param sourceFrame - 소스 컨테이너 프레임
   * @param clientX - 드롭 화면 X
   * @param clientY - 드롭 화면 Y
   * @param container - 생성 대상 컨테이너 프레임. 없으면 페이지.
   * @returns 생성된 프레임 요소. 컨테이너 밖이면 null
   * @throws 없음
   *
   * @example
   * ```ts
   * const created = manager.createThreadTextFrameAt(frameA, dropX, dropY);
   * ```
   */
  createThreadTextFrameAt(
    sourceFrame: LayoutFrameElement,
    clientX: number,
    clientY: number,
    container?: LayoutFrameElement,
  ): LayoutFrameElement | null {
    if (!this._threadInsertController) {
      this._threadInsertController = new InsertController(this._pageEl, this);
    }
    const created = this._threadInsertController.createTextFrameLike(sourceFrame, clientX, clientY, container);
    if (!created) return null;
    // 신규 프레임의 문단에 편집 가능 상태를 반영한다 (텍스트 편집 모드에서
    // 생성된 문단이 편집 불가로 남는 것을 방지 — insert/placegun과 동일 계약).
    this._applyEditableTextToAllTextFrames();
    let el: Element | null = this._pageEl;
    while (el) {
      if ((el as unknown as { isDocumentHost?: () => boolean }).isDocumentHost?.() === true) {
        (el as unknown as { layout?: () => void }).layout?.();
        break;
      }
      el = el.parentElement;
    }
    return created;
  }

  /**
   * 스레드 연결선 표시 여부 (휘발성 UI 상태 — 문서 데이터에 저장되지 않는다).
   *
   * `false`면 선택 시에도 연결선 오버레이를 그리지 않는다. 호스트 프리퍼런스가
   * `editorMetadata`로 영속화하고 로드 시 이 setter로 복원한다.
   *
   * @example
   * ```ts
   * manager.showThreadConnectors = false;   // 연결선 숨김
   * manager.showThreadConnectors;          // false
   * ```
   */
  get showThreadConnectors(): boolean {
    return this._showThreadConnectors;
  }

  set showThreadConnectors(value: boolean) {
    if (value === this._showThreadConnectors) return;
    this._showThreadConnectors = value;
    this._refreshThreadConnectors();
  }

  /**
   * 현재 유효 스토리 배열을 반환한다 (스레드 엔진 단일 소스).
   *
   * 문서 호스트는 `DocumentEngine`, 독립 페이지는 암묵 문서 엔진의
   * `data.stories`를 반환한다 — `PageEngine.data.stories`(레거시 폐기 필드)가
   * 아니다. 연결 전이면 빈 배열.
   *
   * @returns 스토리 배열 (읽기 전용 소비)
   * @throws 없음
   *
   * @example
   * ```ts
   * const story = manager.getStories().find((s) => s.textFrameIds?.includes(frameId));
   * ```
   */
  getStories(): StoryData[] {
    return this._storyEngine?.data.stories ?? [];
  }

  /**
   * 현재 문서(또는 단독 페이지)의 표 스레딩(`tableStories`) 목록을 반환한다.
   */
  getTableStories(): TableStoryData[] {
    return this._storyEngine?.data.tableStories ?? [];
  }

  /**
   * 현재 선택 또는 텍스트 포커스가 가리키는 표 스레드 프레임(`x-layout-frame`) id를 반환한다.
   */
  getSelectedTableThreadFrameId(): string | null {
    const resolveTableOuterFrameId = (el: Element | null): string | null => {
      if (!el) return null;
      const tableEl = el.closest('x-layout-table');
      const outer = tableEl?.parentElement;
      if (outer && outer.localName === 'x-layout-frame' && outer.id) return outer.id;
      return null;
    };

    const focused = this.focusedTextFrame;
    if (focused) {
      const fromFocused = resolveTableOuterFrameId(focused);
      if (fromFocused) return fromFocused;
    }

    const tableStories = this.getTableStories();
    for (const element of this._selectedLayouts) {
      if (element.localName === 'x-layout-td') {
        const fromTd = resolveTableOuterFrameId(element);
        if (fromTd) return fromTd;
        continue;
      }
      if (element.localName !== 'x-layout-frame') continue;
      const fromInner = resolveTableOuterFrameId(element);
      if (fromInner) return fromInner;
      if (element.id && (
        tableStories.some((s) => s.frameIds.includes(element.id))
        || queryFirstAcrossLightAndShadow(element, ':scope > x-layout-table') !== null
      )) {
        return element.id;
      }
    }
    return null;
  }

  /**
   * 현재 선택이 가리키는 스레드 프레임(단락) id를 반환한다.
   *
   * 포커스된 단락 우선, 없으면 선택된 프레임들 중 첫 직계 text-frame 자식.
   * 스레드 연결선(P3) 시각화의 선택 스코프 소스다.
   *
   * @returns 단락 id. 선택 없음/대상 없음이면 null
   * @throws 없음
   *
   * @example
   * ```ts
   * const frameId = manager.getSelectedThreadFrameId();
   * ```
   */
  getSelectedThreadFrameId(): string | null {
    const focused = this.focusedTextFrame;
    if (focused?.id) return focused.id;
    for (const element of this._selectedLayouts) {
      if (element.localName !== 'x-layout-frame') continue;
      const para = queryFirstAcrossLightAndShadow(element as LayoutFrameElement, 'x-layout-text-frame');
      const id = para?.id;
      if (id) return id;
    }
    return null;
  }

  /**
   * 프레임의 스레드 상태를 조회한다 — 포트 상태·체인 탐색·메뉴 활성화의 단일 소스.
   *
   * @param target - 조회할 프레임 (`ThreadTarget`)
   * @returns 상태. 미소속/미발견이면 null
   * @throws 없음
   *
   * @example
   * ```ts
   * const state = manager.getThreadState(frame);
   * // state.isOverset === true → out-port 빨간 + 표시
   * ```
   */
  getThreadState(target: ThreadTarget): ThreadFrameState | null {
    const { frameId } = this._resolveThreadTarget(target);
    const engine = this._storyEngine;
    if (!engine || !frameId) return null;
    const stories = engine.data.stories ?? [];
    const slot = findStoryFrameSlot(stories, frameId);
    if (slot === null) return null;
    const story = stories[slot.storyIndex];
    if (story === undefined) return null;
    const ids = story.textFrameIds ?? [];
    // 삭제된 프레임(stale id)을 제외한다 — 엔진이 해석하는 프레임만으로 체인
    // 판정해야 마지막 프레임 삭제 후 실질 tail이 된 프레임의 오버셋이 누락되지
    // 않는다 (설계 §1 stale id 계약).
    const resolvableIds = ids.filter((id) => engine.findEngineById(id) instanceof TextFrameEngine);
    const index = resolvableIds.indexOf(frameId);
    if (index < 0) return null;
    const pe = engine.findEngineById(frameId);
    const isTail = index === resolvableIds.length - 1;
    return {
      storyId: story.id ?? ids.join('\u0000'),
      index,
      prevId: index > 0 ? (resolvableIds[index - 1] ?? null) : null,
      nextId: index < resolvableIds.length - 1 ? (resolvableIds[index + 1] ?? null) : null,
      isHead: index === 0,
      isTail,
      isOverset: pe instanceof TextFrameEngine && isTail && pe.overflowContentFrom >= 0,
      totalFrames: resolvableIds.length,
    };
  }

  /**
   * 단일 `x-layout-table`을 직계 자식으로 가진 프레임의 표 스레드 상태를 반환한다.
   */
  getTableThreadState(
    frameEl: LayoutFrameElement,
  ): { index: number; totalFrames: number; isOverset: boolean } | null {
    const engine = this._storyEngine;
    const frameId = frameEl.id;
    if (!engine || !frameId) return null;

    const tableStories = engine.data.tableStories ?? [];
    for (let si = 0; si < tableStories.length; si++) {
      const story = tableStories[si];
      if (!story) continue;
      const frameIndex = story.frameIds.indexOf(frameId);
      if (frameIndex < 0) continue;
      const result = engine.tableStoryResults[si];
      const isTail = frameIndex === story.frameIds.length - 1;
      const fragOverset = result?.fragments[frameIndex]?.isOverset ?? false;
      const tailOverflow = isTail && (result?.overflowRowCount ?? 0) > 0;
      return {
        index: frameIndex,
        totalFrames: story.frameIds.length,
        isOverset: fragOverset || tailOverflow,
      };
    }

    const fe = engine.findEngineById(frameId);
    const te = fe instanceof FrameEngine
      ? fe.childEngines.find((e): e is TableEngine => e instanceof TableEngine)
      : undefined;
    if (!te) return null;
    return {
      index: 0,
      totalFrames: 1,
      isOverset: te.isOverset,
    };
  }

  /**
   * 표 프레임과 대상 프레임(빈 프레임 또는 표 프레임)을 `DocumentData.tableStories`에 연결한다.
   */
  linkTableFrames(sourceFrameEl: LayoutFrameElement, targetFrameEl: LayoutFrameElement): boolean {
    const engine = this._storyEngine;
    const sourceId = sourceFrameEl.id;
    const targetId = targetFrameEl.id;
    const reject = (reason: ThreadRejectReason): false => {
      this._dispatchThreadChange({
        kind: 'reject',
        reason,
        ...(sourceId ? { sourceId } : {}),
        ...(targetId ? { targetId } : {}),
      });
      return false;
    };

    if (!engine || !sourceId || !targetId) return reject('not-found');
    if (sourceId === targetId) return reject('self');
    if (this._isThreadTargetLocked(sourceFrameEl) || this._isThreadTargetLocked(targetFrameEl)) {
      return reject('locked');
    }

    const host = this._resolveThreadCommitHost() as (HTMLElement & { tableStories?: TableStoryData[] }) | null;
    if (!host) return reject('not-found');

    const currentStories = engine.data.tableStories ?? [];
    // 대상이 이미 다른 표 스토리에 속해 있으면 거절
    const targetInStory = currentStories.some((s) => s.frameIds.includes(targetId));
    if (targetInStory) return reject('target-threaded');

    // 대상이 텍스트 스토리에 속해 있거나 기존 콘텐츠(텍스트/이미지/다른 표 등)를 보유하고 있으면 거절
    const targetInTextStory = (engine.data.stories ?? []).some((s) => s.textFrameIds?.includes(targetId));
    if (targetInTextStory) return reject('target-has-content');
    const targetFe = engine.findEngineById(targetId);
    if (!(targetFe instanceof FrameEngine)) return reject('not-found');
    if (targetFe.childEngines.length > 0) return reject('target-has-content');

    const existingIdx = currentStories.findIndex((s) => s.frameIds.includes(sourceId));
    if (existingIdx < 0) {
      const sourceFe = engine.findEngineById(sourceId);
      const hasTable = sourceFe instanceof FrameEngine
        && sourceFe.childEngines.some((e) => e instanceof TableEngine);
      if (!hasTable) return reject('not-found');
    }

    let nextStories: TableStoryData[];
    if (existingIdx >= 0) {
      const story = currentStories[existingIdx];
      if (!story) return false;
      const insertAt = story.frameIds.indexOf(sourceId) + 1;
      const nextFrameIds = [...story.frameIds];
      nextFrameIds.splice(insertAt, 0, targetId);
      nextStories = [...currentStories];
      nextStories[existingIdx] = { ...story, frameIds: nextFrameIds };
    } else {
      nextStories = [
        ...currentStories,
        {
          id: `table-story-${sourceId}`,
          frameIds: [sourceId, targetId],
        },
      ];
    }

    host.tableStories = nextStories;
    return true;
  }

  /**
   * 명시된 프레임 ID 목록을 하나의 `TableStoryData` 체인으로 연결한다 (`table.thread` op용).
   */
  threadTableFrames(frameIds: readonly string[], storyId?: string): boolean {
    const engine = this._storyEngine;
    if (!engine || frameIds.length < 2) return false;
    const host = this._resolveThreadCommitHost() as (HTMLElement & {
      tableStories?: TableStoryData[];
      querySelector?: (sel: string) => Element | null;
    }) | null;
    if (!host) return false;

    const headId = frameIds[0];
    if (!headId) return false;
    const uniqueIds = new Set(frameIds);
    if (uniqueIds.size !== frameIds.length) return false;

    for (const fid of frameIds) {
      const fe = engine.findEngineById(fid);
      if (!(fe instanceof FrameEngine) || fe.data.lock === true) return false;
      const domEl = host.querySelector?.(`x-layout-frame#${CSS.escape(fid)}`) as HTMLElement | null;
      if (domEl && this._isThreadTargetLocked(domEl)) return false;
    }

    const existingStories = engine.data.tableStories ?? [];
    const matchingExisting = existingStories.find(
      (s) => (storyId !== undefined && s.id === storyId) || s.frameIds[0] === headId,
    );
    const headFe = engine.findEngineById(headId);
    const headTableEngine = headFe instanceof FrameEngine
      ? headFe.childEngines.find((e): e is TableEngine => e instanceof TableEngine)
      : undefined;
    if (!matchingExisting?.table && !headTableEngine) return false;

    const resolvedStoryId = storyId ?? matchingExisting?.id ?? `table-story-${genUUID().slice(0, 8)}`;
    const cleanedStories = existingStories
      .filter((s) => s.id !== resolvedStoryId && s.id !== matchingExisting?.id)
      .map((s) => ({
        ...s,
        frameIds: s.frameIds.filter((fid) => !uniqueIds.has(fid)),
      }))
      .filter((s) => s.frameIds.length >= 2);

    const masterTable = matchingExisting?.table ?? headTableEngine?.data;
    const nextStories: TableStoryData[] = [
      ...cleanedStories,
      {
        id: resolvedStoryId,
        frameIds: [...frameIds],
        ...(masterTable ? { table: masterTable } : {}),
      },
    ];
    host.tableStories = nextStories;
    return true;
  }

  /**
   * 표 분할 대상 프레임을 확보(빈 프레임 탐색 또는 새 페이지 + 동일 크기 프레임 생성)한 뒤
   * `DocumentData.tableStories`에 연결한다.
   */
  splitTableToNextFrame(
    sourceFrame: LayoutFrameElement | string,
    options?: { targetFrameId?: string; findEmptyFrame?: boolean },
  ): { targetFrameId: string; linked: boolean } | null {
    const engine = this._storyEngine;
    const sourceId = typeof sourceFrame === 'string' ? sourceFrame : sourceFrame.id;
    if (!engine || !sourceId) return null;

    const host = this._resolveThreadCommitHost() as (HTMLElement & {
      engine?: DocumentEngine;
      data?: DocumentData;
      tableStories?: TableStoryData[];
      querySelector?: (sel: string) => Element | null;
    }) | null;
    if (!host) return null;

    const prevDocData = this._readFullDocument(host as LockupCommitHost);
    if (!prevDocData) return null;

    const sourceFe = engine.findEngineById(sourceId);
    if (!(sourceFe instanceof FrameEngine) || sourceFe.data.lock === true) return null;
    const sourceDomEl = typeof sourceFrame === 'string'
      ? (host.querySelector?.(`x-layout-frame#${CSS.escape(sourceId)}`) as LayoutFrameElement | null)
      : sourceFrame;
    if (sourceDomEl && this._isThreadTargetLocked(sourceDomEl)) return null;

    const existingStories = prevDocData.tableStories ?? [];
    const inExistingStory = existingStories.some((s) => s.frameIds.includes(sourceId));
    const hasTable = sourceFe.childEngines.some((e) => e instanceof TableEngine);
    if (!inExistingStory && !hasTable) return null;

    const existingTextStories = prevDocData.stories ?? [];
    const pages = prevDocData.pages ?? [];
    const rawSourcePageIndex = pages.findIndex((p) => (p.children ?? []).some((c) => c.id === sourceId));
    const sourcePageIndex = rawSourcePageIndex >= 0 ? rawSourcePageIndex : 0;
    let targetFrameId = options?.targetFrameId;

    if (!targetFrameId && options?.findEmptyFrame) {
      // 인디자인 방식: 오버플로 분할은 현재 페이지 및 이후 페이지에서만 빈 프레임을 탐색한다(이전 페이지 역행 금지).
      for (let pIdx = sourcePageIndex; pIdx < pages.length; pIdx++) {
        const pageData = pages[pIdx];
        if (!pageData) continue;
        for (const childData of pageData.children ?? []) {
          const cid = childData.id;
          if (!cid || cid === sourceId) continue;
          const child = engine.findEngineById(cid);
          if (!(child instanceof FrameEngine)) continue;
          if (child.data.lock === true) continue;
          if (child.childEngines.length > 0) continue;
          if (existingStories.some((s) => s.frameIds.includes(cid))) continue;
          if (existingTextStories.some((s) => s.textFrameIds?.includes(cid))) continue;
          const domCand = host.querySelector?.(`x-layout-frame#${CSS.escape(cid)}`) as HTMLElement | null;
          if (domCand && this._isThreadTargetLocked(domCand)) continue;
          targetFrameId = cid;
          break;
        }
        if (targetFrameId) break;
      }
    }

    let newPage: PageData | null = null;
    const targetExists = targetFrameId ? engine.findEngineById(targetFrameId) instanceof FrameEngine : false;

    if (!targetFrameId || !targetExists) {
      const uid = genUUID().slice(0, 8);
      const newFrameId = targetFrameId ?? `frame-table-cont-${uid}`;
      const sourcePage = pages[sourcePageIndex] ?? pages[0];
      const srcData = sourceFe.data;
      const framePos = srcData.position ?? 'absolute';
      const padTop = sourcePage?.paddingTop ?? prevDocData.paddingTop;
      const padRight = sourcePage?.paddingRight ?? prevDocData.paddingRight;
      const padBottom = sourcePage?.paddingBottom ?? prevDocData.paddingBottom;
      const padLeft = sourcePage?.paddingLeft ?? prevDocData.paddingLeft;
      const bleedTop = sourcePage?.bleedTop ?? prevDocData.bleedTop;
      const bleedRight = sourcePage?.bleedRight ?? prevDocData.bleedRight;
      const bleedBottom = sourcePage?.bleedBottom ?? prevDocData.bleedBottom;
      const bleedLeft = sourcePage?.bleedLeft ?? prevDocData.bleedLeft;

      newPage = {
        id: `page-table-cont-${uid}`,
        width: sourcePage?.width ?? prevDocData.width ?? DEFAULT_TABLE_CONT_PAGE_WIDTH_MM,
        height: sourcePage?.height ?? prevDocData.height ?? DEFAULT_TABLE_CONT_PAGE_HEIGHT_MM,
        columns: sourcePage?.columns ?? prevDocData.columns ?? DEFAULT_TABLE_CONT_PAGE_COLUMNS,
        gap: sourcePage?.gap ?? prevDocData.gap ?? DEFAULT_TABLE_CONT_PAGE_GAP_MM,
        ...(padTop !== undefined && { paddingTop: padTop }),
        ...(padRight !== undefined && { paddingRight: padRight }),
        ...(padBottom !== undefined && { paddingBottom: padBottom }),
        ...(padLeft !== undefined && { paddingLeft: padLeft }),
        ...(bleedTop !== undefined && isPositiveFiniteNumber(bleedTop) && { bleedTop }),
        ...(bleedRight !== undefined && isPositiveFiniteNumber(bleedRight) && { bleedRight }),
        ...(bleedBottom !== undefined && isPositiveFiniteNumber(bleedBottom) && { bleedBottom }),
        ...(bleedLeft !== undefined && isPositiveFiniteNumber(bleedLeft) && { bleedLeft }),
        ...(sourcePage?.styleName !== undefined && { styleName: sourcePage.styleName }),
        ...(sourcePage?.masterId !== undefined && { masterId: sourcePage.masterId }),
        ...(sourcePage?.sectionName !== undefined && { sectionName: sourcePage.sectionName }),
        paragraphStyle: sourcePage?.paragraphStyle ?? prevDocData.paragraphStyle ?? {},
        textStyle: sourcePage?.textStyle ?? prevDocData.textStyle ?? {},
        children: [
          {
            type: 'frame',
            id: newFrameId,
            position: framePos,
            left: framePos === 'static'
              ? (srcData.left ?? 0)
              : (srcData.left ?? sourceFe.absLeft ?? DEFAULT_TABLE_CONT_FRAME_OFFSET_MM),
            top: framePos === 'static'
              ? (srcData.top ?? 0)
              : (srcData.top ?? sourceFe.absTop ?? DEFAULT_TABLE_CONT_FRAME_OFFSET_MM),
            width: framePos === 'static'
              ? (srcData.width ?? 1)
              : (srcData.width ?? sourceFe.absWidth ?? DEFAULT_TABLE_CONT_FRAME_SIZE_MM),
            height: srcData.height ?? sourceFe.absHeight ?? DEFAULT_TABLE_CONT_FRAME_SIZE_MM,
            ...(srcData.autoHeight === true && { autoHeight: true }),
            ...(srcData.zIndex !== undefined && { zIndex: srcData.zIndex }),
            ...(srcData.paddingTop !== undefined && { paddingTop: srcData.paddingTop }),
            ...(srcData.paddingRight !== undefined && { paddingRight: srcData.paddingRight }),
            ...(srcData.paddingBottom !== undefined && { paddingBottom: srcData.paddingBottom }),
            ...(srcData.paddingLeft !== undefined && { paddingLeft: srcData.paddingLeft }),
            children: [],
          },
        ],
      };
      targetFrameId = newFrameId;
    }

    if (newPage && targetFrameId !== undefined) {
      const existingStory = existingStories.find((s) => s.frameIds.includes(sourceId));
      const resolvedTargetFrameId = targetFrameId;
      const nextStories: TableStoryData[] = existingStory
        ? existingStories.map((s) => {
            if (s.id !== existingStory.id) return s;
            const ids = [...s.frameIds];
            ids.splice(ids.indexOf(sourceId) + 1, 0, resolvedTargetFrameId);
            return { ...s, frameIds: ids };
          })
        : [
            ...existingStories,
            {
              id: `table-story-${sourceId}`,
              frameIds: [sourceId, resolvedTargetFrameId],
            },
          ];
      const nextPages = [...(prevDocData.pages ?? [])];
      nextPages.splice(sourcePageIndex + 1, 0, newPage);
      host.data = {
        ...prevDocData,
        pages: nextPages,
        tableStories: nextStories,
      };
      return { targetFrameId, linked: true };
    }

    const latestSource = host.querySelector?.(`x-layout-frame#${CSS.escape(sourceId)}`) as LayoutFrameElement | null;
    const latestTarget = host.querySelector?.(`x-layout-frame#${CSS.escape(targetFrameId)}`) as LayoutFrameElement | null;
    let linked = false;
    if (latestSource && latestTarget) {
      linked = this.linkTableFrames(latestSource, latestTarget);
    } else {
      const currentStories = (host.tableStories ?? engine.data.tableStories ?? []);
      const existingStory = currentStories.find((s) => s.frameIds.includes(sourceId));
      const nextFrameIds = existingStory
        ? (() => {
            const ids = [...existingStory.frameIds];
            ids.splice(ids.indexOf(sourceId) + 1, 0, targetFrameId);
            return ids;
          })()
        : [sourceId, targetFrameId];
      linked = this.threadTableFrames(nextFrameIds, existingStory?.id);
    }
    return { targetFrameId, linked };
  }

  /**
   * 분할 표 조각에서 편집된 TableData를 마스터 TableData에 역매핑하고 전체 체인을 재배치한다.
   */
  syncTableStoryFragment(tableEl: HTMLElement & { data: TableData }): boolean {
    const parentFrame = tableEl.parentElement;
    if (!parentFrame || parentFrame.localName !== 'x-layout-frame' || !parentFrame.id) return false;
    const host = this._resolveThreadCommitHost() as
      | (HTMLElement & { syncTableStoryFromFragment?: (frameId: string, data: TableData) => boolean })
      | null;
    if (!host?.syncTableStoryFromFragment) return false;
    return host.syncTableStoryFromFragment(parentFrame.id, tableEl.data);
  }

  /**
   * `ThreadTarget`을 프레임 문단 id와 잠금 판정용 요소로 해석한다.
   *
   * 컨테이너 프레임은 자동 분할기와 동일하게 첫 `x-layout-text-frame` 자손을
   * 사용한다 (중첩 frame·테이블 셀 관통).
   *
   * @param target - 해석 대상 (`ThreadTarget`)
   * @returns `{ frameId, element }`. 해석 실패 시 frameId null
   * @throws 없음
   */
  private _resolveThreadTarget(target: ThreadTarget): { frameId: string | null; element: HTMLElement | null } {
    if (typeof target === 'string') {
      if (!target) return { frameId: null, element: null };
      const el = this._threadDomScope().querySelector<HTMLElement>('#' + CSS.escape(target));
      return { frameId: target, element: el };
    }
    const el = target as HTMLElement;
    if (el.localName === 'x-layout-text-frame') {
      return { frameId: el.id || null, element: el };
    }
    if (el.localName === 'x-layout-frame') {
      const para = el.querySelector<HTMLElement>('x-layout-text-frame');
      return { frameId: para?.id || null, element: el };
    }
    return { frameId: null, element: null };
  }

  /**
   * 요소 자신 또는 조상 프레임 중 하나라도 lock이면 true.
   *
   * @param element - 검사 시작 요소 (null이면 false)
   * @returns 잠김 여부
   * @throws 없음
   */
  private _isThreadTargetLocked(element: HTMLElement | null): boolean {
    let el: Element | null = element;
    while (el) {
      if (el.localName === 'x-layout-frame' && (el as LayoutFrameElement).lock === true) return true;
      el = el.parentElement;
    }
    return false;
  }

  /**
   * 가상화 호스트의 포커스·선택 페이지 pin 상태를 현재 EditManager와 동기화한다.
   */
  private _syncMountPins(): void {
    this._pageEl.syncMountPins?.();
  }

  /**
   * 모든 페이지의 스레드 연결선 오버레이를 갱신한다 (P3).
   *
   * 선택·포커스·스레드 변경 시 호출된다. 페이지가 없으면 no-op.
   *
   * @returns 없음
   * @throws 없음
   */
  private _refreshThreadConnectors(): void {
    // 단독 페이지 호스트(`_pageEl`이 `x-layout-page` 자신)일 때는 자손 검색이
    // 빈 결과를 반환하므로 자기 자신의 오버레이를 직접 갱신한다 (커밋 호스트
    // `_resolveThreadCommitHost`의 독립 페이지 폴백과 일치).
    if (this._pageEl.localName === 'x-layout-page') {
      this._pageEl.refreshThreadConnectors?.();
      return;
    }
    // 문서 호스트: 문서 레벨 크로스페이지 연속선 + 페이지별 동일 페이지 선.
    this._pageEl.refreshThreadConnectors?.();
    this._pageEl
      .querySelectorAll<EditManagerHost & HTMLElement>('x-layout-page')
      .forEach((page) => page.refreshThreadConnectors?.());
  }

  /**
   * 모든 페이지의 스레드 연결선 오버레이를 갱신한다 (공개 진입점).
   *
   * 드래그·리사이즈 중 프레임 위치/크기 변경 시 연결선이 실시간 추종하도록
   * 편집 컨트롤러가 호출한다. 선택 스코프가 없으면 no-op.
   *
   * @returns 없음
   * @throws 없음
   */
  refreshThreadConnectors(): void {
    this._refreshThreadConnectors();
  }

  /**
   * 스토리 커밋 대상을 해석한다 — 문서 요소(우선) 또는 독립 페이지 요소.
   *
   * 두 요소 모두 `stories` setter와 `confirmThreadChain()`을 제공한다 (P0 API).
   *
   * @returns 커밋 호스트. 미발견이면 null
   * @throws 없음
   */
  private _resolveThreadCommitHost():
    | (HTMLElement & { confirmThreadChain(): void; syncDocumentListCounters?: () => boolean; stories?: StoryData[] })
    | null {
    let el: Element | null = this._pageEl;
    while (el) {
      if ((el as unknown as { isDocumentHost?: () => boolean }).isDocumentHost?.() === true) {
        return el as unknown as HTMLElement & { confirmThreadChain(): void; syncDocumentListCounters?: () => boolean; stories?: StoryData[] };
      }
      el = el.parentElement;
    }
    if (this._pageEl.localName === 'x-layout-page') {
      return this._pageEl as unknown as HTMLElement & { confirmThreadChain(): void; syncDocumentListCounters?: () => boolean; stories?: StoryData[] };
    }
    return null;
  }

  /**
   * 스레드 대상 id 조회·잠금 판정을 수행할 DOM 스코프를 반환한다.
   *
   * 문서 호스트가 있으면 문서 전체(전 페이지), 독립 페이지면 페이지 요소.
   *
   * @returns 조회 스코프 (문서 요소 또는 페이지 요소)
   * @throws 없음
   */
  private _threadDomScope(): ParentNode {
    let el: Element | null = this._pageEl;
    while (el) {
      if ((el as unknown as { isDocumentHost?: () => boolean }).isDocumentHost?.() === true) return el;
      el = el.parentElement;
    }
    return this._pageEl;
  }

  /**
   * 엔진 트리에서 해석 가능한 스레드 프레임 문단 id 집합을 배치 조회로 만든다.
   *
   * @param engine - 스토리 소유 엔진
   * @param stories - 현재 유효 스토리 배열
   * @param extraIds - 추가로 포함할 프레임 id (소스/대상)
   * @returns 해석 가능한 `TextFrameEngine` id 집합
   * @throws 없음
   */
  private _collectThreadResolvableIds(
    engine: DocumentEngine,
    stories: readonly StoryData[],
    extraIds: readonly string[],
  ): Set<string> {
    const candidates = new Set<string>();
    for (const id of extraIds) {
      if (id) candidates.add(id);
    }
    for (const story of stories) {
      for (const id of story.textFrameIds ?? []) {
        if (id) candidates.add(id);
      }
    }
    const lookup = engine.findEnginesByIds(candidates);
    const resolvableIds = new Set<string>();
    for (const [id, found] of lookup) {
      if (found instanceof TextFrameEngine) resolvableIds.add(id);
    }
    return resolvableIds;
  }

  /**
   * 프레임 엔진의 평문 콘텐츠가 비어 있는지 판정한다 (link 대상 검증).
   *
   * @param engine - 스토리 소유 엔진
   * @param frameId - 프레임 문단 id
   * @returns 비어 있으면 true. 엔진 미발견/비-문단이면 false
   * @throws 없음
   */
  private _isThreadFrameEmpty(engine: DocumentEngine, frameId: string): boolean {
    const pe = engine.findEngineById(frameId);
    if (!(pe instanceof TextFrameEngine)) return false;
    return pe.plainText.length === 0;
  }

  /**
   * 대상 프레임 문단의 평문 콘텐츠가 비어 있는지 판정한다.
   *
   * link 대상의 사전 검증(`target-has-content` 거절)과 드래그 중 유효 대상
   * 하이라이트가 같은 판정을 공유하도록 공개한다. 콘텐츠 있는 프레임은 연결
   * 대상이 될 수 없으므로(`ThreadLinkController._isValidTarget`) 하이라이트에서
   * 제외된다.
   *
   * @param target - 검사 대상 (`ThreadTarget`)
   * @returns 비어 있으면 true. 미발견/비-문단이면 false
   * @throws 없음
   */
  isThreadFrameEmpty(target: ThreadTarget): boolean {
    const { frameId } = this._resolveThreadTarget(target);
    const engine = this._storyEngine;
    if (!engine || !frameId) return false;
    return this._isThreadFrameEmpty(engine, frameId);
  }

  /**
   * mask 재동기를 rAF 1회로 병합 예약한다.
   *
   * 실행 시점(rAF 콜백)에 컨트롤러 selection을 다시 읽으므로, 편집 → 체인
   * 재배치 flush가 완료된 이후의 신선한 엔진 상태로 재클립된다. 편집 경로의
   * 체인 재배치는 마이크로태스크(`requestThreadRelayout` — E-2 계약)에서
   * 실행되므로, rAF 콜백 진입 직후 예약된 microtask가 남아 있으면 이를
   * 먼저 소진한다 (rAF 콜백은 microtask drain 이후에 실행되므로 재배치가
   * 완료된 상태가 보장된다 — E-2 microtask 계약 이후 시점 보장).
   *
   * @returns 없음
   * @throws 없음
   */
  _scheduleThreadMaskSync(): void {
    if (this._threadMaskRafId !== null) return;
    this._threadMaskRafId = requestAnimationFrame(() => {
      this._threadMaskRafId = null;
      this._flushProgressiveDisplay();
      this._syncThreadSelectionMasks();
    });
  }

  /**
   * 타 프레임 mask를 현재 포커스 컨트롤러 selection에서 재동기한다.
   *
   * (a) selection 없음/비스레드 → 전 mask 제거.
   * (b) 스레드 → 체인 각 프레임에 대해 `clipRangeTotextFrame(threadtextFrameCoverage)`
   *     교차가 비면 해당 프레임 mask 제거, 있으면 mask 요소 확보(문단 shadow에
   *     `<x-layout-selection data-thread-selection>` append — 포커스 프레임은
   *     컨트롤러가 소유하므로 manager mask 생략) + `computeThreadSelectionMaskRects`
   *     로 `setRanges`. 연결 해제된 문단은 레지스트리에서 폐기.
   *
   * @returns 없음
   * @throws 없음
   */
  private _syncThreadSelectionMasks(): void {
    const controller = this._focusedController;
    const selection = controller?.selection ?? null;
    if (!selection) {
      this._clearThreadMasks();
      this._threadSelection = null;
      return;
    }
    const textFrame = (controller as unknown as { _textFrame: LayoutTextFrameElement })._textFrame;
    const threadId = findThreadByTextFrameId(this._storyEngine, textFrame.id ?? '');
    if (!threadId) {
      this._clearThreadMasks();
      this._threadSelection = null;
      return;
    }
    this._threadSelection = {
      threadId,
      anchor: selection.anchor.textOffset,
      focus: selection.focus.textOffset,
    };
    const engine = this._storyEngine;
    const thread = (engine?.data.stories ?? []).find(t => t.id === threadId);
    const textFrameIds = thread?.textFrameIds ?? [];
    const { start, end } = selection.normalized();
    const startAbs = start.textOffset;
    const endAbs = end.textOffset;

    for (const id of textFrameIds) {
      if (id === textFrame.id) {
        // 포커스 프레임은 컨트롤러 mask 단일 소유 — 이전 상태에서 생성된
        // manager mask(포커스 이관 전 '타 프레임'이었을 때 만들어진 것)를
        // 제거해 이중 하이라이트를 방지한다.
        this._disposeThreadMask(id);
        continue;
      }
      const coverage = this._threadtextFrameCoverage(id);
      const clipped = clipRangeTotextFrame(coverage, startAbs, endAbs);
      if (!clipped) {
        this._disposeThreadMask(id);
        continue;
      }
      const el = this._pageEl.querySelector('#' + CSS.escape(id));
      if (!(el instanceof LayoutTextFrameElement) || !el.isConnected) {
        this._disposeThreadMask(id);
        continue;
      }
      const rects = computeThreadSelectionMaskRects(el, clipped.start, clipped.end);
      if (rects.length === 0) {
        this._disposeThreadMask(id);
        continue;
      }
      const mask = this._acquireThreadMask(el, id);
      mask.el.setRanges(rects);
    }
  }

  /**
   * 프레임 문단의 manager mask 요소를 확보한다 (풀 패턴).
   *
   * 문단 shadow에 `<x-layout-selection data-thread-selection>`을 append하고
   * 레지스트리에 등록한다. 기존 요소가 있으면 재사용한다.
   *
   * @param textFrame - mask를 부착할 문단 요소
   * @param textFrameId - 레지스트리 키
   * @returns 확보된 mask 요소
   * @throws 없음
   */
  private _acquireThreadMask(textFrame: LayoutTextFrameElement, textFrameId: string): { el: LayoutSelectionElement; textFrameId: string } {
    const existing = this._threadMasks.get(textFrameId);
    if (existing && existing.el.isConnected) return existing;
    if (existing) existing.el.remove();
    const el = document.createElement('x-layout-selection') as LayoutSelectionElement;
    el.setAttribute('data-thread-selection', '');
    textFrame.shadowRoot?.appendChild(el);
    const entry = { el, textFrameId };
    this._threadMasks.set(textFrameId, entry);
    return entry;
  }

  /**
   * 프레임 문단의 manager mask 요소를 제거하고 레지스트리에서 폐기한다.
   *
   * @param textFrameId - 레지스트리 키
   * @returns 없음
   * @throws 없음
   */
  private _disposeThreadMask(textFrameId: string): void {
    const entry = this._threadMasks.get(textFrameId);
    if (!entry) return;
    entry.el.remove();
    this._threadMasks.delete(textFrameId);
  }

  /**
   * 전 manager mask 요소를 제거한다 (clear·비스레드 전환 공용).
   *
   * @returns 없음
   * @throws 없음
   */
  private _clearThreadMasks(): void {
    if (this._threadMaskRafId !== null) {
      cancelAnimationFrame(this._threadMaskRafId);
      this._threadMaskRafId = null;
    }
    for (const id of [...this._threadMasks.keys()]) {
      this._disposeThreadMask(id);
    }
  }

  /**
   * 모든 단락의 편집 모드를 비활성화한다.
   */
  deactivateAll(): void {
    this.textEditMode = false;
  }

  // ─── Text Edit Mode ───────────────────────────────────────────

  private _textEditMode: boolean = false;
  private _pendingTableStorySyncEl: LayoutTableElement | null = null;
  private _editableTextRoles: Set<FrameRole> | null = null;
  private _editableParentFrameIds: Set<string> | null = null;
  private _editableTextFrameIds: Set<string> | null = null;

  /**
   * 텍스트 편집 모드 활성 여부.
   *
   * `true`이면 `isTextFrameEditable()` 통과 시 textFrame 편집(커서, 선택, IME 입력)이 가능하다.
   * `false`이면 모든 textFrame가 편집 불가이며 포커스가 해제된다.
   *
   * 활성화 시 `editableTextRoles`/`editableParentFrameIds`/`editableTextFrameIds`를
   * 명시적으로 지정하지 않으면 lock과 `editableRootId` 제한을 제외한 모든
   * textFrame가 편집 가능하다 (모두 허용 규칙).
   *
   * @example
   * ```ts
   * const manager = layoutDocEl.editManager;
   * manager.setEditableTextRoles(['body', 'title']);
   * manager.textEditMode = true;
   * // → 부모 frame role이 'body' 또는 'title'인 textFrame만 편집 가능
   * ```
   */
  get textEditMode(): boolean { return this._textEditMode; }
  set textEditMode(value: boolean) {
    if (this._textEditMode === value) return;
    const prevMode = this._getModeState();
    if (value) {
      this._modeChangeSuppressed = true;
      this.layoutEditMode = false;
      this._deactivateImageEditMode();
      this.insertMode = null;
      this._modeChangeSuppressed = false;
    }
    this._textEditMode = value;
    if (!value) {
      if (this._restoreFocusTimerId !== null) {
      clearTimeout(this._restoreFocusTimerId);
      this._restoreFocusTimerId = null;
    }
    this._blurFocusedTextFrame();
      this.blurNote();
      this._applyEditableTextToAllTextFrames();
    } else {
      // 대입 이후에 축소한다 — 이전 순서는 내부 focusTextFrame()이 모드 false를
      // 보고 항상 실패해 선택 축소 후 포커스가 잡히지 않았다.
      this._reduceSelectionToSingleForTextMode();
      this._applyEditableTextToAllTextFrames();
    }
    this._dispatchModeChange(prevMode);
  }



  /**
   * 편집 허용 frame role 집합 (텍스트 편집용). `null`이면 role 기반 제한 없음.
   *
   * textFrame의 부모 frame role이 이 집합에 포함되어야 편집 가능하다.
   *
   * @param roles - 허용할 FrameRole 배열. `null`이면 role 제한 해제.
   *
   * @example
   * ```ts
   * manager.setEditableTextRoles(['body', 'title', 'none']);
   * manager.setEditableTextRoles(null);  // role 제한 없음
   * ```
   */
  setEditableTextRoles(roles: FrameRole[] | null): void {
    this._editableTextRoles = roles === null ? null : new Set(roles);
    if (this._textEditMode) this._applyEditableTextToAllTextFrames();
  }

  get editableTextRoles(): ReadonlySet<FrameRole> | null {
    return this._editableTextRoles;
  }

  /**
   * 편집 허용 frame id 집합 (텍스트 편집용). `null`이면 frame id 기반 제한 없음.
   *
   * textFrame의 부모 frame id가 이 집합에 포함되어야 편집 가능하다.
   *
   * @param ids - 허용할 frame id 배열. `null`이면 frame id 제한 해제.
   */
  setEditableParentFrameIds(ids: string[] | null): void {
    this._editableParentFrameIds = ids === null ? null : new Set(ids);
    if (this._textEditMode) this._applyEditableTextToAllTextFrames();
  }

  get editableParentFrameIds(): ReadonlySet<string> | null {
    return this._editableParentFrameIds;
  }

  /**
   * 편집 허용 textFrame id 집합. `null`이면 textFrame id 기반 제한 없음.
   *
   * textFrame 자체의 id가 이 집합에 포함되어야 편집 가능하다.
   *
   * @param ids - 허용할 textFrame id 배열. `null`이면 textFrame id 제한 해제.
   */
  setEditableTextFrameIds(ids: string[] | null): void {
    this._editableTextFrameIds = ids === null ? null : new Set(ids);
    if (this._textEditMode) this._applyEditableTextToAllTextFrames();
  }

  get editableTextFrameIds(): ReadonlySet<string> | null {
    return this._editableTextFrameIds;
  }

  /**
   * 개별 textFrame id를 텍스트 편집 허용 목록에 추가한다.
   *
   * @param id - 추가할 textFrame id
   */
  addEditableTextFrame(id: string): void {
    if (this._editableTextFrameIds === null) {
      this._editableTextFrameIds = new Set();
    }
    this._editableTextFrameIds.add(id);
    if (this._textEditMode) this._applyEditableTextToAllTextFrames();
  }

  /**
   * 개별 textFrame id를 텍스트 편집 허용 목록에서 제거한다.
   *
   * @param id - 제거할 textFrame id
   */
  removeEditableTextFrame(id: string): void {
    if (this._editableTextFrameIds === null) return;
    this._editableTextFrameIds.delete(id);
    if (this._textEditMode) this._applyEditableTextToAllTextFrames();
  }

  /**
   * 특정 textFrame가 텍스트 편집 가능한지 판별한다.
   *
   * 판별 규칙:
   * 1. `_textEditMode`가 `true`여야 함
   * 2. 조상 frame 중 lock이 없어야 함
   * 3. `_editableRootId`가 지정된 경우, textFrame가 Root 내부에 있어야 함
   * 4. `_editableTextRoles`가 `null`이 아니면 부모 frame의 role이 Set에 포함되어야 함
   * 5. `_editableParentFrameIds`가 `null`이 아니면 부모 frame의 id가 Set에 포함되어야 함
   * 6. `_editableTextFrameIds`가 `null`이 아니면 textFrame 자체 id가 Set에 포함되어야 함
   * 7. 모든 필터가 `null`이면 Root 내부의 모든 textFrame 편집 가능
   *
   * @param textFrame - 판별할 textFrame 요소
   * @returns 편집 가능 여부
   */
  isTextFrameEditable(textFrame: LayoutTextFrameElement): boolean {
    if (!this._textEditMode) return false;
    if (this._isAncestorFrameLocked(textFrame)) return false;
    if (this._isAncestorHidden(textFrame)) return false;
    if (!this._isWithinEditableRoot(textFrame)) return false;

    const parentFrame = textFrame.parentElement;
    if (this._editableTextRoles !== null) {
      if (!parentFrame || !this._editableTextRoles.has(parentFrame.role)) return false;
    }
    if (this._editableParentFrameIds !== null) {
      if (!parentFrame || !this._editableParentFrameIds.has(parentFrame.id)) return false;
    }
    if (this._editableTextFrameIds !== null) {
      if (!this._editableTextFrameIds.has(textFrame.id)) return false;
    }
    return true;
  }

  /**
   * frame 자체 또는 조상 frame 중 lock이 설정된 것이 있는지 확인한다.
   *
   * @param frame - 확인할 frame 요소
   * @returns lock된 frame가 하나라도 있으면 `true`
   */
  private _isFrameOrAncestorLocked(frame: LayoutElement): boolean {
    let current: Element | null = frame;
    while (current) {
      if (current instanceof LayoutFrameElement && current.lock) return true;
      current = current.parentElement;
    }
    return false;
  }

  /**
   * 요소의 조상 frame 중 lock이 설정된 것이 있는지 확인한다.
   * textFrame 등 frame가 아닌 요소의 편집 가능 여부 판별에 사용된다.
   *
   * @param element - 확인할 요소 (textFrame 등)
   * @returns 조상 frame 중 lock된 것이 있으면 `true`
   */
  private _isAncestorFrameLocked(element: Element): boolean {
    let current: Element | null = element.parentElement;
    while (current) {
      if (current instanceof LayoutFrameElement && current.lock) return true;
      current = current.parentElement;
    }
    return false;
  }

  /**
   * 자기 또는 조상 프레임이 숨김(`visible === false`)인지 판정한다.
   *
   * 숨김 프레임은 아무 이벤트도 받지 않는다 (docs/EDITING_LAYOUT.md §15, R-V5) —
   * 선택·드래그·리사이즈·텍스트/이미지 편집 진입 predicate가 재사용한다.
   *
   * @param frame - 판정 대상 요소 (프레임/문단/이미지/표)
   * @returns 하나라도 숨겨졌으면 true — 하위 전체가 이벤트에서 차단된다
   * @throws 없음
   *
   * @example
   * ```ts
   * manager._isFrameOrAncestorHidden(hiddenFrame); // true
   * manager._isFrameOrAncestorHidden(hiddenFrame.querySelector('x-layout-text-frame')!); // true
   * ```
   */
  private _isFrameOrAncestorHidden(frame: LayoutElement): boolean {
    let current: Element | null = frame;
    while (current) {
      if (current instanceof LayoutFrameElement && current.visible === false) return true;
      current = current.parentElement;
    }
    return false;
  }

  /**
   * 요소의 조상 프레임 중 숨김이 있는지 판정한다.
   *
   * `_isAncestorFrameLocked`와 동일한 경계(parentElement부터) — textFrame/image
   * 등 프레임가 아닌 요소의 편집 진입 판정에 사용한다.
   *
   * @param element - 확인할 요소 (textFrame/image 등)
   * @returns 조상 frame 중 숨김이 있으면 true
   * @throws 없음
   */
  private _isAncestorHidden(element: Element): boolean {
    let current: Element | null = element.parentElement;
    while (current) {
      if (current instanceof LayoutFrameElement && current.visible === false) return true;
      current = current.parentElement;
    }
    return false;
  }

  /**
   * 프레임(들)의 표시/숨김을 일괄 변경한다.
   *
   * 사이드바 눈(Eye) 토글의 공식 진입점이다 (docs/EDITING_LAYOUT.md §15, R-V6). 대상
   * 프레임의 `visible` setter를 경유하므로 표시 상태 변경 → 편집 상태 정리 →
   * `framePropertyChange` 발화가 프레임별로 정확히 1회씩 일어난다. 불명 id는
   * 스킵하며, 전원 미발견/무변경이면 `false`(문서·이벤트·선택 무변경)다.
   *
   * @param frameIds - 대상 프레임 id 목록 (빈 배열/불명 id는 no-op 스킵)
   * @param visible - 표시 여부 (`false` = 숨김)
   * @returns 하나라도 실제 변경되었으면 `true`, 무변경이면 `false`
   * @throws 없음 — 가시성에는 거절 사유가 없다 (모든 프레임을 숨길 수 있다)
   *
   * @example
   * ```ts
   * manager.setFrameVisibility(['frame-a'], false); // 단일 숨김
   * manager.setFrameVisibility(node.memberFrameIds ?? [node.frameId], !node.visible);
   * ```
   */
  setFrameVisibility(frameIds: readonly string[], visible: boolean): boolean {
    const next = visible !== false;
    let changed = false;
    for (const id of frameIds) {
      const element = this._resolveLayoutElement(id);
      if (!(element instanceof LayoutFrameElement)) continue;
      if (element.visible === next) continue;
      element.visible = next;
      changed = true;
    }
    return changed;
  }

  /**
   * 프레임(들)의 편집 잠금을 일괄 변경한다.
   *
   * 사이드바 잠금(Lock) 컬럼의 공식 진입점이다 (`docs/EDITING_LAYOUT.md` §2.4.2).
   * 대상 프레임의 `lock` setter를 경유하므로 편집 상태 정리(선택 프룬·blur·제스처
   * 취소)·`editable-layout` 재적용·`framePropertyChange` 발화가 프레임별로 정확히
   * 1회씩 일어난다. 불명 id는 스킵하며, 전원 미발견/무변경이면 `false`다.
   *
   * 잠금 **해제 가능 여부**는 호출자(편집 모드 정책)의 몫이다 — 엔진은 요청된
   * 상태를 그대로 적용한다. 문서 로드 시 역할 기반 강제 잠금은
   * `applyRoleToDocumentData`(apps/cts/layout)가 부여한다.
   *
   * @param frameIds - 대상 프레임 id 목록 (빈 배열/불명 id는 no-op 스킵)
   * @param locked - 잠금 여부 (`true` = 잠금)
   * @returns 하나라도 실제 변경되었으면 `true`, 무변경이면 `false`
   * @throws 없음
   *
   * @example
   * ```ts
   * manager.setFrameLock(['frame-a'], true);  // 잠금
   * manager.setFrameLock(node.memberFrameIds ?? [node.frameId], !node.lock);
   * ```
   */
  setFrameLock(frameIds: readonly string[], locked: boolean): boolean {
    const next = locked === true;
    let changed = false;
    for (const id of frameIds) {
      const element = this._resolveLayoutElement(id);
      if (!(element instanceof LayoutFrameElement)) continue;
      if (element.lock === next) continue;
      element.lock = next;
      changed = true;
    }
    return changed;
  }

  /**
   * 표시/숨김 토글 시점의 편집 상태 정리 (docs/EDITING_LAYOUT.md §15, V-5).
   *
   * 숨김 대상 서브트리에 걸린 선택·텍스트 포커스·이미지 포커스·진행 중
   * 드래그/리사이즈를 정리하고 `editable-layout`을 재적용한다. 역방향
   * (`false → true`)에서는 정리 대상이 없어 재적용만 수행된다.
   *
   * @param frames - 표시 상태가 변경된 프레임 요소 목록
   * @returns 없음
   * @throws 없음
   *
   * @example
   * ```ts
   * frame.visible = false; // setter가 내부에서 호출한다
   * ```
   */
  _applyVisibilitySideEffects(frames: readonly LayoutFrameElement[]): void {
    this._resetEditStateInSubtrees(frames);
  }

  /**
   * 잠금 토글 시점의 편집 상태 정리 (`docs/EDITING_LAYOUT.md` §2.4.2).
   *
   * 잠금은 숨김과 동일하게 대상 프레임을 편집·선택 불가로 만든다. 따라서 숨김과
   * 같은 정리(진행 중 제스처 취소·포커스 blur·선택 프룬·`editable-layout` 재적용)를
   * 거쳐야 잠금 직후 선택 핸들/편집 커서가 남지 않는다. 잠그는 프레임이 lockup
   * 소속이면 같은 유닛 멤버도 정리 대상에 포함한다 — API로 단일 멤버만 잠글 때
   * 다른 멤버가 선택된 채 남는 부분 선택을 원천 차단한다(§14.3). 해제 시에는
   * 정리 대상이 없어 `editable-layout` 재적용만 실효를 가진다.
   *
   * @param frames - 잠금 상태가 변경된 프레임 요소 목록
   * @returns 없음
   * @throws 없음
   *
   * @example
   * ```ts
   * frame.lock = true; // setter가 내부에서 호출한다
   * manager.setFrameLock(['frame-a'], true); // lockup이면 유닛 전체 프룬
   * ```
   */
  _applyLockSideEffects(frames: readonly LayoutFrameElement[]): void {
    const expanded: LayoutFrameElement[] = [];
    const seen = new Set<LayoutFrameElement>();
    const add = (frame: LayoutFrameElement): void => {
      if (seen.has(frame)) return;
      seen.add(frame);
      expanded.push(frame);
    };
    for (const frame of frames) {
      add(frame);
      if (frame.lock !== true || !frame.id) continue;
      const lockup = this.getLockupOfFrame(frame.id);
      if (!lockup) continue;
      for (const member of this.getLockupMembers(lockup.uid)) add(member);
    }
    this._resetEditStateInSubtrees(expanded);
  }

  /**
   * 표시/숨김·잠금 토글의 공통 편집 상태 정리.
   *
   * 진행 중 드래그/리사이즈 취소 → 대상 하위 텍스트/이미지 포커스 blur →
   * `_lastFocusedFrame` 폴백 해제 → `_pruneSelectionsInSubtrees` →
   * `_applyEditableLayoutToAllFramees`.
   *
   * @param frames - 상태가 변경된 프레임 목록
   * @returns 없음
   * @throws 없음
   */
  private _resetEditStateInSubtrees(frames: readonly LayoutFrameElement[]): void {
    if (frames.length === 0) return;
    const inSubtree = (element: Element | null): boolean =>
      element !== null && frames.some((frame) => frame === element || frame.contains(element));

    this._layoutEditController?.cancelActiveGesturesInSubtrees(frames);

    const focusedTextFrame = this._focusedController?.['_textFrame'] as LayoutTextFrameElement | undefined;
    if (focusedTextFrame && inSubtree(focusedTextFrame)) this.blurTextFrame();
    if (this._noteEditSession?.hostFrame && inSubtree(this._noteEditSession.hostFrame)) this.blurNote();
    if (this._focusedImage && inSubtree(this._focusedImage)) this.blurImage();
    // `_pruneUnselectableSelections`는 포커스된 프레임을 보존하므로, 숨김 대상은
    // `_lastFocusedFrame` 폴백까지 끊은 뒤 명시적으로 프룬한다 (§4.4 1/2).
    if (this._lastFocusedFrame && inSubtree(this._lastFocusedFrame)) this._lastFocusedFrame = null;
    this._pruneSelectionsInSubtrees(frames);

    this._applyEditableLayoutToAllFramees();
  }

  /**
   * 숨김 대상 서브트리에 속한 레이아웃 선택을 포커스 예외 없이 제거한다.
   *
   * `_pruneUnselectableSelections`와 달리 `_getFocusedParentFrame()` 예외를
   * 적용하지 않는다 — 숨김 프레임은 포커스 유지 대상이 될 수 없다.
   *
   * @param frames - 표시 상태가 변경된 프레임 목록
   * @returns 없음
   * @throws 없음
   */
  private _pruneSelectionsInSubtrees(frames: readonly LayoutFrameElement[]): void {
    if (this._selectedLayouts.length === 0) return;
    const inSubtree = (element: Element): boolean =>
      frames.some((frame) => frame === element || frame.contains(element));
    const removed = this._selectedLayouts.filter((element) => inSubtree(element));
    if (removed.length === 0) return;

    const previousLayouts = [...this._selectedLayouts];
    for (const element of removed) {
      element.removeAttribute('selected');
      element.removeAttribute('text-focused');
    }
    this._selectedLayouts = this._selectedLayouts.filter((element) => !inSubtree(element));
    this._dispatchLayoutSelection(previousLayouts);
  }

  /**
   * 현재 포커스된 단락의 포커스를 해제한다.
   */
  private _blurFocusedTextFrame(): void {
    if (this._focusedController) {
      (this._focusedController as unknown as { _blurInternal(): void })._blurInternal();
    }
  }

  /**
   * 현재 포커스된 단락의 부모 frame를 반환한다.
   * 포커스된 단락이 없으면 `_lastFocusedFrame`를 폴백으로 사용한다.
   * 둘 다 없으면 `null`을 반환한다.
   *
   * @returns 포커스된 단락의 부모 frame, 폴백 frame, 또는 `null`
   */
  private _getFocusedParentFrame(): LayoutFrameElement | null {
    const focusedTextFrame = this._focusedController?.['_textFrame'] as LayoutTextFrameElement | undefined;
    const focusedParentFrame = focusedTextFrame?.parentElement;
    return (focusedParentFrame instanceof LayoutFrameElement ? focusedParentFrame : null)
      ?? this._lastFocusedFrame;
  }

  /**
   * 텍스트 편집 포커스가 들어온 textFrame의 부모 frame를 레이아웃 선택한다.
   * 기존 선택은 모두 해제하고 부모 frame만 단일 선택으로 설정한다.
   * 텍스트 편집 모드는 단일 textFrame 포커스만 허용하므로 멀티선택을 허용하지 않는다.
   *
   * @param textFrame - 포커스를 얻은 단락. null이면 아무 일도 하지 않는다.
   */
  private _selectFrameForTextFrame(textFrame: LayoutTextFrameElement | null): void {
    if (!textFrame) return;
    const parentFrame = textFrame.parentElement;
    if (!(parentFrame instanceof LayoutFrameElement)) return;
    this._selectFrameElement(parentFrame);
  }

  /**
   * 각주 편집 진입 시 호스트 프레임을 선택한다 — 본문 `_requestFocus`의
   * `_selectFrameForTextFrame`과 동일한 프레임 선택 계약(프레임 선택 + `text-focused`).
   *
   * @param hostElement - 노트 커밋 호스트(텍스트 프레임 또는 표)
   * @throws 없음
   */
  private _selectFrameForNoteHost(hostElement: NoteEditHost | null): void {
    if (!hostElement) return;
    const parentFrame = hostElement.parentElement;
    if (!(parentFrame instanceof LayoutFrameElement)) return;
    this._selectFrameElement(parentFrame);
  }

  /**
   * 프레임 요소를 단일 선택하고 `text-focused`를 표시한다 — 텍스트·각주 편집 공통.
   *
   * @param parentFrame - 단일 선택할 프레임 요소
   * @throws 없음
   */
  private _selectFrameElement(parentFrame: LayoutFrameElement): void {
    const previousLayouts = [...this._selectedLayouts];
    const isAlreadySelected = this._selectedLayouts.length === 1 && this._selectedLayouts[0] === parentFrame;

    if (!isAlreadySelected) {
      for (const prev of this._selectedLayouts) {
        prev.removeAttribute('selected');
        prev.removeAttribute('text-focused');
      }
      this._selectedLayouts = [parentFrame];
      parentFrame.setAttribute('selected', '');
    }
    parentFrame.setAttribute('text-focused', '');
    this._clearTableCellSelections([parentFrame]);
    this._dispatchLayoutSelection(previousLayouts);
  }

  /**
   * 텍스트 편집 포커스가 해제되어도 레이아웃 선택은 유지된다.
   * 단, `text-focused` 속성은 제거하여 라벨이 다시 표시되도록 한다.
   *
   * @param textFrame - 포커스를 잃은 단락. null이면 아무 일도 하지 않는다.
   */
  private _clearFrameSelectionForTextFrame(textFrame: LayoutTextFrameElement | null): void {
    if (!textFrame) return;
    const parentFrame = textFrame.parentElement;
    if (parentFrame instanceof LayoutFrameElement) {
      parentFrame.removeAttribute('text-focused');
    }
  }

  /**
   * 텍스트 편집 모드 진입 시 멀티 선택을 단일 선택으로 줄인다.
   *
   * 선택된 항목 중 `contentType === 'text-frame'`인 frame가 있으면
   * 그중 DOM 순서상 가장 위에 있는 항목만 남기고 모두 선택 해제한다.
   * 그렇지 않으면 가장 위에 있는 항목만 남기고 모두 선택 해제한다.
   */
  private _reduceSelectionToSingleForTextMode(): void {
    if (this._selectedLayouts.length === 0) return;

    const textFrameFramees = this._selectedLayouts.filter(
      (el): el is LayoutFrameElement => el instanceof LayoutFrameElement && el.contentType === 'text-frame'
    );

    const target = textFrameFramees.length > 0 ? textFrameFramees[0] : this._selectedLayouts[0];
    if (!target) return;

    if (this._selectedLayouts.length > 1) {
      const previousLayouts = [...this._selectedLayouts];
      for (const el of this._selectedLayouts) {
        if (el !== target) {
          el.removeAttribute('selected');
          el.removeAttribute('text-focused');
        }
      }
      this._selectedLayouts = [target];
      this._dispatchLayoutSelection(previousLayouts);
    }

    if (target instanceof LayoutFrameElement) {
      const textFrame = queryFirstAcrossLightAndShadow(target, 'x-layout-text-frame');
      if (textFrame instanceof LayoutTextFrameElement) {
        this.focusTextFrame(textFrame);
      }
    }
  }

  /**
   * 현재 편집 가능 상태에 따라 문서 내 모든 textFrame의 `editableText` 속성을 갱신한다.
   * `isTextFrameEditable()` 결과를 textFrame별로 적용한다.
   */
  private _applyEditableTextToAllTextFrames(): void {
    const textFrames = this._pageEl.querySelectorAll<LayoutTextFrameElement>('x-layout-text-frame');
    textFrames.forEach((textFrame) => {
      const editable = this.isTextFrameEditable(textFrame);
      if (textFrame.editableText !== editable) {
        textFrame.editableText = editable;
      }
    });
  }

  /**
   * 레이아웃 편집 모드 활성 여부.
   *
   * `true`이면 레이아웃 편집이 활성화되어 `isFrameEditable()` 통과 시 frame 편집(드래그/리사이즈)이 가능하다.
   * `false`이면 모든 frame가 편집 불가이며 선택도 해제된다.
   *
   * 활성화 시 `editableRoles`/`editableFrameIds`를 명시적으로 지정하지 않으면
   * lock과 `editableRootId` 제한을 제외한 모든 frame가 편집 가능하다 (모두 허용 규칙).
   *
   * @example
   * ```ts
   * const manager = layoutDocEl.editManager;
   * manager.setEditableRoles(['body', 'title']);
   * manager.layoutEditMode = true;
   * // → role이 'body' 또는 'title'인 frame만 편집 가능
   *
   * // 부모 변경(reparent) 모드: frame를 다른 컨테이너로 옮기거나 빼낼 수 있다
   * manager.layoutEditMode = { type: 'reparent' };
   * ```
   *
   * @param value - `true`/`false` 또는 `{ type: 'move' | 'reparent' }`.
   *                `true`는 `{ type: 'move' }`와 동일.
   */
  get layoutEditMode(): boolean { return this._layoutEditMode; }
  set layoutEditMode(value: LayoutEditModeInput) {
    // 입력 정규화: boolean → { type: 'move' | (비활성) }
    let nextActive: boolean;
    let nextType: LayoutEditType;
    if (value === false) {
      nextActive = false;
      nextType = this._layoutEditType; // 유지 (다시 켤 때 복원)
    } else if (value === true) {
      nextActive = true;
      nextType = 'move';
    } else {
      nextActive = true;
      nextType = value.type;
    }

    // 동일 상태면 no-op
    if (this._layoutEditMode === nextActive && this._layoutEditType === nextType) return;

    const prevMode = this._getModeState();
    if (nextActive) {
      this._modeChangeSuppressed = true;
      this.textEditMode = false;
      this._deactivateImageEditMode();
      this.insertMode = null;
      this._modeChangeSuppressed = false;
    }
    this._layoutEditMode = nextActive;
    this._layoutEditType = nextType;
    this._applyEditableLayoutToAllFramees();
    this._updateControllers();
    this._dispatchModeChange(prevMode);
  }

  /**
   * 현재 레이아웃 편집 모드의 동작 타입.
   *
   * - `'move'`: 기본 이동 모드. 부모 내부에서만 이동 (경계 클램핑 적용).
   * - `'reparent'`: 부모 변경 모드. 드래그로 frame를 자유롭게 이동하고
   *   mouseup 시 커서 위치의 컨테이너로 reparenting.
   *
   * `layoutEditMode`가 `false`일 때도 이전 타입을 유지하여 반환한다.
   */
  get layoutEditType(): LayoutEditType { return this._layoutEditType; }

  // ─── Image Edit Mode ──────────────────────────────────────────

  /**
   * 이미지 편집 모드 활성 여부.
   *
   * `true`이면 문서 내 모든 편집 가능한 이미지를 드래그(위치 이동)/휴(크기 조절)로
   * 직접 조작할 수 있다. `focusImage()`로 포커스된 이미지가 조작 대상이 되며,
   * 포커스 없이 이미지를 클릭하면 자동으로 포커스가 부여된다.
   *
   * 모드 진입/해제는 `focusImage()`/`blurImage()` 또는 이미지 더블클릭/ESC를
   * 사용한다. 이 setter로 직접 `false`를 지정하면 포커스와 컨트롤러가 해제된다.
   */
  get imageEditMode(): boolean { return this._imageEditMode; }
  set imageEditMode(value: boolean) {
    if (this._imageEditMode === value) return;
    const prevMode = this._getModeState();
    if (value) {
      this._modeChangeSuppressed = true;
      this.textEditMode = false;
      this.layoutEditMode = false;
      this.insertMode = null;
      this._modeChangeSuppressed = false;
    } else {
      this._releaseImageFocus();
      this._imageEditModeRestoreTarget = null;
    }
    this._imageEditMode = value;
    this._updateImageEditController();
    this._dispatchModeChange(prevMode);
  }

  /**
   * 현재 이미지 편집 포커스가 있는 이미지 요소.
   * 포커스가 없으면 `null`이다.
   */
  get focusedImage(): LayoutImageElement | null {
    return this._focusedImage;
  }

  /**
   * 이미지 편집 모드를 활성화하고 이미지에 포커스를 부여한다.
   *
   * 다른 편집 모드(text/layout/insert)가 활성 상태면 해제하고 진입한다.
   * 이미지 편집 모드 진입 시 **레이아웃 편집 모드였다면** ESC로 이미지 편집을
   * 종료할 때 레이아웃 편집 모드로 복귀하기 위해 이전 모드를 기록한다.
   *
   * `isImageEditable()`과 달리 모드 활성 여부는 검사하지 않는다 — 이 메서드가
   * 모드 진입 자체를 수행하기 때문이다. lock/편집 루트만 검사한다.
   *
   * @param target - 포커스할 이미지 요소 또는 이미지 요소의 ID
   * @param options.fromLayoutEditMode - 레이아웃 편집 모드에서 진입했음을 명시.
   *   `true`면 ESC 종료 시 레이아웃 편집 모드로 복귀한다.
   * @returns 포커스 설정 성공 여부
   */
  focusImage(
    target: LayoutImageElement | string,
    options?: { fromLayoutEditMode?: boolean },
  ): boolean {
    let image: LayoutImageElement | null;
    if (typeof target === 'string') {
      const element = this._findElementById(target);
      image = element instanceof LayoutImageElement ? element : null;
    } else {
      image = target;
    }
    if (!image || !this._isConnectedOrParkedInHost(image)) return false;
    this._flushProgressiveDisplay();
    if (this._isAncestorFrameLocked(image)) return false;
    if (this._isAncestorHidden(image)) return false;
    if (!this._isWithinEditableRoot(image)) return false;

    const wasLayoutEditMode = options?.fromLayoutEditMode ?? this._layoutEditMode;

    if (this._imageEditMode && this._focusedImage === image) return true;

    const prevFocused = this._focusedImage;
    if (prevFocused && prevFocused !== image) {
      this._clearFrameSelectionForImage(prevFocused);
    }

    const prevMode = this._getModeState();
    if (!this._imageEditMode) {
      this._modeChangeSuppressed = true;
      this.textEditMode = false;
      this.layoutEditMode = false;
      this.insertMode = null;
      this._modeChangeSuppressed = false;
      this._imageEditMode = true;
    }

    this._focusedImage = image;
    this._imageEditModeRestoreTarget = wasLayoutEditMode ? 'layout' : null;
    image.setAttribute('image-edit-focus', '');
    this._selectFrameForImage(image);
    this._syncMountPins();
    this._updateImageEditController();
    this._dispatchModeChange(prevMode);
    return true;
  }

  /**
   * 이미지 편집 포커스가 들어온 이미지의 부모 frame를 레이아웃 선택한다.
   *
   * 텍스트 포커스(`_selectFrameForTextFrame`)와 동일한 패턴으로
   * 부모 frame에 `selected`(빨간 테두리) + `text-focused`(타입 라벨 숨김)를
   * 설정한다. 시각적으로 "기본 빨간 테두리 + 라벨 숨김" 상태가 된다.
   *
   * @param image - 포커스를 얻은 이미지
   */
  private _selectFrameForImage(image: LayoutImageElement): void {
    const parentFrame = image.parentElement;
    if (!(parentFrame instanceof LayoutFrameElement)) return;

    const previousLayouts = [...this._selectedLayouts];
    const isAlreadySelected = this._selectedLayouts.length === 1 && this._selectedLayouts[0] === parentFrame;

    if (!isAlreadySelected) {
      for (const prev of this._selectedLayouts) {
        prev.removeAttribute('selected');
        prev.removeAttribute('text-focused');
      }
      this._selectedLayouts = [parentFrame];
      parentFrame.setAttribute('selected', '');
    }
    parentFrame.setAttribute('text-focused', '');
    this._clearTableCellSelections([parentFrame]);
    this._dispatchLayoutSelection(previousLayouts);
  }

  /**
   * 이미지 편집 포커스가 해제된 이미지의 부모 frame에서 `text-focused` 속성을 제거한다.
   *
   * 텍스트 포커스 해제(`_clearFrameSelectionForTextFrame`)와 동일하게
   * 레이아웃 선택(selected)은 유지하고 text-focused만 제거하여
   * 타입 라벨이 다시 표시되게 한다.
   *
   * @param image - 포커스를 잃은 이미지
   */
  private _clearFrameSelectionForImage(image: LayoutImageElement): void {
    const parentFrame = image.parentElement;
    if (parentFrame instanceof LayoutFrameElement) {
      parentFrame.removeAttribute('text-focused');
    }
  }

  /**
   * 이미지 편집 포커스를 해제한다.
   *
   * 이미지 편집 모드 자체는 유지된다 (다른 이미지를 클릭해 계속 편집 가능).
   * 모드까지 완전히 종료하려면 `imageEditMode = false` 또는 ESC를 사용한다.
   *
   * @param target - 해제할 이미지. 생략 시 현재 포커스된 이미지
   * @returns 포커스 해제 성공 여부
   */
  blurImage(target?: LayoutImageElement | string): boolean {
    if (!this._focusedImage) return false;
    if (target !== undefined) {
      let image: LayoutImageElement | null;
      if (typeof target === 'string') {
        const element = this._findElementById(target);
        image = element instanceof LayoutImageElement ? element : null;
      } else {
        image = target;
      }
      if (!image || this._focusedImage !== image) return false;
    }
    this._releaseImageFocus();
    return true;
  }

  /**
   * 특정 이미지가 이미지 편집 가능한지 판별한다.
   *
   * 판별 규칙:
   * 1. 이미지 편집 모드가 활성 상태여야 함
   * 2. 조상 frame 중 lock이 없어야 함
   * 3. 편집 루트(`_editableRootId`) 내부에 있어야 함
   *
   * @param image - 판별할 이미지 요소
   * @returns 편집 가능 여부
   */
  isImageEditable(image: LayoutImageElement): boolean {
    if (!this._imageEditMode) return false;
    if (this._isAncestorFrameLocked(image)) return false;
    if (this._isAncestorHidden(image)) return false;
    if (!this._isWithinEditableRoot(image)) return false;
    return true;
  }

  /**
   * 이미지 편집 모드 컨트롤러의 attach/detach를 모드 상태에 동기화한다.
   */
  private _updateImageEditController(): void {
    if (this._imageEditMode) {
      if (!this._imageEditController) {
        this._imageEditController = new ImageEditController(this._pageEl, this);
      }
      this._imageEditController.attach();
    } else if (this._imageEditController) {
      this._imageEditController.detach();
    }
  }

  /**
   * 이미지 편집 포커스가 있을 때, 레이아웃 선택이 포커스된 이미지의 부모 frame를
   * 포함하지 않으면 이미지 편집 포커스를 해제한다.
   *
   * "다른 요소를 클릭하여 selection이 이동하면 포커스를 잃어야 한다"는
   * 요구사항의 구현이다. 텍스트 편집 포커스와 달리 이미지 편집 포커스는
   * selection이 다른 frame로 이동하면 유지될 이유가 없다 (드래그/휠 조작이
   * selection이 아닌 포커스에 결합되어 있기 때문).
   *
   * @param newSelections - 갱신된 선택 요소 배열
   */
  private _releaseImageFocusIfFrameDeselected(newSelections: LayoutElement[]): void {
    if (!this._focusedImage) return;
    const focusFrame = this._focusedImage.parentElement;
    if (focusFrame instanceof LayoutFrameElement && newSelections.includes(focusFrame)) return;
    this.blurImage();
  }

  /**
   * 모드 상태만 비활성화한다 (modeChange 이벤트/포커스 해제 없음).
   * 다른 모드 setter의 상호 배타 처리 내부에서 호출된다.
   */
  private _deactivateImageEditMode(): void {
    if (!this._imageEditMode) return;
    this._imageEditMode = false;
    this._releaseImageFocus();
    this._imageEditModeRestoreTarget = null;
    this._updateImageEditController();
  }

  /**
   * 이미지 편집 포커스를 해제한다 (image-edit-focus 속성 + 부모 frame text-focused 제거).
   * 레이아웃 선택(selected)은 유지한다.
   */
  private _releaseImageFocus(syncPins: boolean = true): void {
    if (!this._focusedImage) return;
    this._focusedImage.removeAttribute('image-edit-focus');
    this._clearFrameSelectionForImage(this._focusedImage);
    this._focusedImage = null;
    if (syncPins) this._syncMountPins();
  }

  /**
   * 이미지 편집 모드를 종료하고 이전 모드(레이아웃 편집)로 복귀한다.
   *
   * ImageEditController의 ESC 처리에서 호출된다. 진입 시 레이아웃 편집 모드였다면
   * 레이아웃 편집 모드로 복귀하고, 아니면 모든 모드를 끈다.
   *
   * @internal
   */
  _exitImageEditModeWithRestore(): void {
    if (!this._imageEditMode) return;
    const restoreLayout = this._imageEditModeRestoreTarget === 'layout';
    this.imageEditMode = false;
    if (restoreLayout) {
      this.layoutEditMode = true;
    }
  }

  private _updateControllers(): void {
    if (this._selectionController) {
      this._selectionController.attach();
    }
    this._threadLinkController?.attach();

    if (this._layoutEditMode) {
      if (!this._layoutEditController) {
        this._layoutEditController = new LayoutEditController(this._pageEl, this);
      }
      this._layoutEditController.attach();
    } else {
      if (this._layoutEditController) {
        this._layoutEditController.detach();
      }
    }
  }

  /**
   * 선택 허용 role 집합. `null`이면 role 기반 제한 없음.
   * 선택 전용 필터가 설정되면 편집 필터 대신 사용된다.
   *
   * @param roles - 선택 허용할 FrameRole 배열. `null`이면 role 제한 해제.
   *
   * @example
   * ```ts
   * manager.setSelectableRoles(['body', 'title']);
   * // body, title frame만 선택 가능
   * ```
   */
  setSelectableRoles(roles: FrameRole[] | null): void {
    this._selectableRoles = roles === null ? null : new Set(roles);
  }

  get selectableRoles(): ReadonlySet<FrameRole> | null {
    return this._selectableRoles;
  }

  /**
   * 선택 허용 frame id 집합. `null`이면 id 기반 제한 없음.
   * 선택 전용 필터가 설정되면 편집 필터 대신 사용된다.
   *
   * @param ids - 선택 허용할 frame id 배열. `null`이면 id 제한 해제.
   */
  setSelectableFrameIds(ids: string[] | null): void {
    this._selectableFrameIds = ids === null ? null : new Set(ids);
  }

  get selectableFrameIds(): ReadonlySet<string> | null {
    return this._selectableFrameIds;
  }

  /**
   * 선택 루트 frame id. `null`이면 제한 없음.
   * 지정 시 해당 frame 내부 요소만 선택 가능, Root 자체는 선택 불가.
   * 선택 전용 루트가 설정되면 편집 루트 대신 사용된다.
   *
   * @param id - 선택 루트 frame id. `null`이면 제한 해제.
   */
  setSelectableRootId(id: string | null): void {
    this._selectableRootId = id;
  }

  get selectableRootId(): string | null {
    return this._selectableRootId;
  }

  /**
   * 편집 허용 role 집합. `null`이면 role 기반 제한 없음.
   *
   * @param roles - 허용할 FrameRole 배열. `null`이면 role 제한 해제.
   *
   * @example
   * ```ts
   * manager.setEditableRoles(['body', 'title', 'none']);  // 본문, 제목, 역할 없는 frame 허용
   * manager.setEditableRoles(null);                         // role 제한 없음
   * ```
   */
  setEditableRoles(roles: FrameRole[] | null): void {
    this._editableRoles = roles === null ? null : new Set(roles);
    if (this._layoutEditMode) this._applyEditableLayoutToAllFramees();
  }

  get editableRoles(): ReadonlySet<FrameRole> | null {
    return this._editableRoles;
  }

  /**
   * 편집 허용 frame id 집합. `null`이면 id 기반 제한 없음.
   *
   * @param ids - 허용할 frame id 배열. `null`이면 id 제한 해제.
   *
   * @example
   * ```ts
   * manager.setEditableFrameIds(['frame-1', 'frame-2']);
   * manager.addEditableFrame('frame-3');       // 개별 추가
   * manager.removeEditableFrame('frame-1');    // 개별 제거
   * ```
   */
  setEditableFrameIds(ids: string[] | null): void {
    this._editableFrameIds = ids === null ? null : new Set(ids);
    if (this._layoutEditMode) this._applyEditableLayoutToAllFramees();
  }

  get editableFrameIds(): ReadonlySet<string> | null {
    return this._editableFrameIds;
  }

  /**
   * 개별 frame id를 편집 허용 목록에 추가한다.
   * `_editableFrameIds`가 `null`이면 새 Set을 생성한다.
   *
   * @param id - 추가할 frame id
   */
  addEditableFrame(id: string): void {
    if (this._editableFrameIds === null) {
      this._editableFrameIds = new Set();
    }
    this._editableFrameIds.add(id);
    if (this._layoutEditMode) this._applyEditableLayoutToAllFramees();
  }

  /**
   * 개별 frame id를 편집 허용 목록에서 제거한다.
   *
   * @param id - 제거할 frame id
   */
  removeEditableFrame(id: string): void {
    if (this._editableFrameIds === null) return;
    this._editableFrameIds.delete(id);
    if (this._layoutEditMode) this._applyEditableLayoutToAllFramees();
  }

  /**
   * 편집 루트 frame id를 설정한다.
   *
   * `null`이 아닌 값을 설정하면, 해당 frame 내부의 요소만 편집 가능하다.
   * 루트 frame 자체는 이동/크기 조정이 불가하다 (편집 컨테이너 역할).
   * `null`을 설정하면 루트 제한이 해제되어 문서 전체가 편집 대상이 된다.
   *
   * layout 편집 모드와 text 편집 모드 모두에 공유되어 적용된다.
   *
   * @example
   * ```ts
   * manager.setEditableRootId('frame-1');
   * manager.setEditableRoles(['body']);
   * manager.layoutEditMode = true;
   * // → frame-1 내부의 role='body' frame만 편집 가능
   * // → frame-1 자체는 편집 불가 (컨테이너)
   * // → frame-1 외부의 frame는 편집 불가
   * ```
   */
  setEditableRootId(id: string | null): void {
    this._editableRootId = id;
    if (this._layoutEditMode) this._applyEditableLayoutToAllFramees();
    if (this._textEditMode) this._applyEditableTextToAllTextFrames();
  }

  get editableRootId(): string | null {
    return this._editableRootId;
  }

  /** 드래그/리사이즈 시 그리드 스냅 활성 여부. */
  get snapEnabled(): boolean {
    return this._snapEnabled;
  }

  set snapEnabled(value: boolean) {
    this._snapEnabled = value;
  }

  /** 스마트 가이드 및 사용자 가이드선 스냅 활성 여부 (기본값: true). */
  get smartGuidesEnabled(): boolean {
    return this._smartGuidesEnabled;
  }

  set smartGuidesEnabled(value: boolean) {
    this._smartGuidesEnabled = value;
    for (const page of getMountedPages(this._pageEl)) {
      page.userGuidesSuppressed = !value;
    }
    if (!value) {
      this.clearSmartGuides();
    }
  }

  /** 마운트된 모든 페이지 요소의 스마트 가이드 오버레이를 일괄 해제한다. */
  clearSmartGuides(): void {
    for (const page of getMountedPages(this._pageEl)) {
      page.setSmartGuides([]);
    }
  }

  /**
   * 지정된 페이지의 사용자 가이드선 목록을 정규화해 반영하고 `pageGuidesChange`를 발행한다.
   */
  updatePageGuides(pageId: string, guides: PageGuide[]): void {
    const normalized = normalizePageGuides(guides) ?? [];
    const targetPage = getMountedPages(this._pageEl).find((p) => p.id === pageId) ?? null;
    if (!targetPage) return;
    targetPage.guides = normalized;
    this._dispatchPageGuidesChange(pageId, normalized);
  }

  /** 스페이스 키 누름 여부. 팬 모드에서 마키/드래그 억제용. */
  get spacePressed(): boolean {
    return this._spacePressed;
  }

  set spacePressed(value: boolean) {
    this._spacePressed = value;
  }

  /**
   * 요소가 지정된 선택 루트 frame의 내부(자손)에 있는지 확인한다.
   *
   * 선택 전용 루트(`_selectableRootId`)가 설정되면 그것을 사용하고,
   * 아니면 편집 루트(`_editableRootId`)를 사용한다.
   * 둘 다 null이면 제한 없이 `true`를 반환한다.
   *
   * @param element - 확인할 요소
   * @returns 루트가 지정되지 않았거나, 요소가 루트의 자손이면 `true`.
   *           요소가 루트 자체이거나 루트 외부이면 `false`.
   */
  private _isWithinRoot(element: Element, rootId: string | null): boolean {
    if (rootId === null) return true;
    if (element.id === rootId) return false;
    let current: Element | null = element.parentElement;
    let topAncestor: Element | null = null;
    while (current) {
      if (current.id === rootId) return true;
      topAncestor = current;
      current = current.parentElement;
    }
    // parked 페이지는 _pageEl에서 분리되어 parentElement가 null이므로,
    // _pageEl에 보관된 페이지 내부 요소라면 _pageEl 및 그 조상까지 루트 일치 여부를 확인한다.
    if (this._isParkedPageInHost(topAncestor)) {
      let hostCurrent: Element | null = this._pageEl;
      while (hostCurrent) {
        if (hostCurrent.id === rootId) return true;
        hostCurrent = hostCurrent.parentElement;
      }
    }
    return false;
  }

  private _isParkedPageInHost(topAncestor: Element | null): boolean {
    return Boolean(
      topAncestor?.localName === 'x-layout-page' &&
      topAncestor.id &&
      this._pageEl.findParkedElementById?.(topAncestor.id) === topAncestor,
    );
  }

  private _isConnectedOrParkedInHost(element: Element): boolean {
    if (element.isConnected) return true;
    if (!this._pageEl.isConnected) return false;
    let current: Element | null = element.parentElement;
    let topAncestor: Element | null = null;
    while (current) {
      topAncestor = current;
      current = current.parentElement;
    }
    return this._isParkedPageInHost(topAncestor);
  }

  private _isWithinSelectableRoot(element: Element): boolean {
    return this._isWithinRoot(element, this._selectableRootId ?? this._editableRootId);
  }

  /**
   * 요소가 지정된 루트 frame의 내부(자손)에 있는지 확인한다.
   *
   * @param element - 확인할 요소
   * @returns 루트가 지정되지 않았거나, 요소가 루트의 자손이면 `true`.
   *           요소가 루트 자체이거나 루트 외부이면 `false`.
   */
  private _isWithinEditableRoot(element: Element): boolean {
    return this._isWithinRoot(element, this._editableRootId);
  }

  /**
   * 특정 frame가 레이아웃 편집 가능한지 판별한다.
   *
   * 판별 규칙:
   * 1. `_layoutEditMode`가 `true`여야 함
   * 2. frame 자체 또는 조상 frame 중 lock이 없어야 함
   * 3. `_editableRootId`가 지정된 경우, frame가 Root 내부에 있어야 함 (Root 자체는 불가)
   * 4. `_editableRoles`가 `null`이 아니면 frame.role이 Set에 포함되어야 함
   * 5. `_editableFrameIds`가 `null`이 아니면 frame.id가 Set에 포함되어야 함
   * 6. 모든 필터가 `null`이면 Root 내부의 모든 frame 편집 가능
   *
   * @param frame - 판별할 frame 요소
   * @returns 편집 가능 여부
   */
  isFrameEditable(frame: LayoutElement): boolean {
    if (!this._layoutEditMode) return false;
    if (this._isFrameOrAncestorLocked(frame)) return false;
    if (this._isFrameOrAncestorHidden(frame)) return false;
    if (!this._isWithinEditableRoot(frame)) return false;
    if (frame instanceof LayoutFrameElement) {
      if (this._editableRoles !== null && !this._editableRoles.has(frame.role)) return false;
      if (this._editableFrameIds !== null && !this._editableFrameIds.has(frame.id)) return false;
    }
    return true;
  }

  /**
   * 특정 frame가 선택 가능한지 판별한다.
   *
   * `isFrameEditable()`과 달리 `_layoutEditMode` 여부와 무관하게 동작한다.
   * 선택 전용 필터(`_selectableRoles`, `_selectableFrameIds`)가 설정되면 그에 따르고,
   * 설정이 없으면 편집 필터(`_editableRoles`, `_editableFrameIds`)를 대신 사용한다.
   * 루트 제한은 선택 전용 `_selectableRootId`를 우선하되, 없으면 `_editableRootId`를 사용한다.
   * lock 상태의 frame는 선택할 수 없다.
   *
   * @param frame - 판별할 frame 요소
   * @returns 선택 가능 여부
   */
  isFrameSelectable(frame: LayoutElement): boolean {
    if (this._isFrameOrAncestorLocked(frame)) return false;
    if (this._isFrameOrAncestorHidden(frame)) return false;
    if (!this._isWithinSelectableRoot(frame)) return false;
    if (frame instanceof LayoutFrameElement) {
      const roles = this._selectableRoles ?? this._editableRoles;
      if (roles !== null && !roles.has(frame.role)) return false;
      const ids = this._selectableFrameIds ?? this._editableFrameIds;
      if (ids !== null && !ids.has(frame.id)) return false;
    }
    return true;
  }

  /**
   * 현재 편집 가능 상태에 따라 문서 내 모든 frame의 `editableLayout` 속성을 갱신한다.
   * `isFrameEditable()` 결과를 frame별로 적용한다.
   *
   * 동시에, 필터 변경으로 인해 더 이상 `isFrameSelectable()`을 통과하지 못하게 된
   * 선택된 frame의 선택을 해제한다. 일반 모드에서 `editableRoles=null`로 모든 frame가
   * 선택 가능했던 상태에서 레이아웃 편집 모드 진입 시 `editableRoles`가 좁혀지면,
   * 새 필터 기준에서 선택 불가능해진 frame들은 자동으로 선택 해제된다.
   * 포커스된 textFrame의 부모 frame는 텍스트 편집 포커스 유지를 위해 보존된다.
   */
  private _applyEditableLayoutToAllFramees(): void {
    const frames = this._pageEl.querySelectorAll<LayoutFrameElement>('x-layout-frame');
    frames.forEach((frame) => {
      const editable = this.isFrameEditable(frame);
      if (frame.editableLayout !== editable) {
        frame.editableLayout = editable;
      }
    });

    this._pruneUnselectableSelections();
  }

  /**
   * 현재 선택된 레이아웃 요소 중 `isFrameSelectable()`을 통과하지 못하는 요소를
   * 선택에서 제거한다. 포커스된 textFrame의 부모 frame는 보존한다.
   *
   * `setEditableRoles` / `setEditableFrameIds` / `setEditableRootId` / `layoutEditMode`
   * 변경 시 `_applyEditableLayoutToAllFramees`를 통해 호출되어, 필터 좁힘으로 인해
   * 선택 불가능해진 frame의 선택이 남지 않도록 한다.
   */
  private _pruneUnselectableSelections(): void {
    if (this._selectedLayouts.length === 0) return;
    const previousLayouts = [...this._selectedLayouts];
    const focusedParentFrame = this._getFocusedParentFrame();

    const removed: LayoutElement[] = [];
    const kept: LayoutElement[] = [];
    for (const el of this._selectedLayouts) {
      if (!this.isFrameSelectable(el) && el !== focusedParentFrame) {
        el.removeAttribute('selected');
        el.removeAttribute('text-focused');
        removed.push(el);
      } else {
        kept.push(el);
      }
    }

    if (removed.length === 0) return;
    this._selectedLayouts = kept;
    this._dispatchLayoutSelection(previousLayouts);
  }

  /**
   * 레이아웃 요소를 선택한다.
   *
   * `isFrameSelectable()`을 통과한 frame 요소만 선택할 수 있다.
   * 편집 모드가 꺼져 있어도 선택은 가능하다 (lock/root/role/id 필터만 적용).
   * `multi`가 `false`(기본값)이면 기존 선택을 모두 해제하고 지정된 요소만 선택한다.
   * `multi`가 `true`이면 기존 선택에 지정된 요소를 추가/토글한다.
   *
   * @param target - 선택할 레이아웃 요소, 요소의 ID, 또는 그 배열
   * @returns 선택 성공 여부. 하나도 선택하지 못하면 `false`
   */
  selectLayout(target: LayoutElement | string | (LayoutElement | string)[]): boolean {
    const targets = Array.isArray(target) ? target : [target];
    const newSelections: LayoutElement[] = [];

    for (const t of targets) {
      const element = this._resolveLayoutElement(t);
      if (!element) continue;
      if (this._isFrameOrAncestorLocked(element)) continue;
      if (!this._isWithinSelectableRoot(element)) continue;
      if (!this.isFrameSelectable(element)) continue;
      newSelections.push(element);
    }

    if (newSelections.length === 0) return false;

    const previousLayouts = [...this._selectedLayouts];

    // text-focused 속성은 텍스트 포커스 시스템이 소유하므로,
    // 포커스된 textFrame의 부모 frame에서는 selectLayout이 제거하지 않는다.
    const focusedParentFrame = this._getFocusedParentFrame();

    if (this._multiSelect) {
      for (const el of newSelections) {
        const idx = this._selectedLayouts.indexOf(el);
        if (idx >= 0) {
          this._selectedLayouts.splice(idx, 1);
          el.removeAttribute('selected');
          if (el !== focusedParentFrame) {
            el.removeAttribute('text-focused');
          }
        } else {
          this._selectedLayouts.push(el);
          el.setAttribute('selected', '');
          this._clearHoveredElement(el);
        }
      }
      this._clearTableCellSelections(this._selectedLayouts);
    } else {
      for (const prev of this._selectedLayouts) {
        prev.removeAttribute('selected');
        if (prev !== focusedParentFrame) {
          prev.removeAttribute('text-focused');
        }
      }
      this._selectedLayouts = newSelections;
      for (const el of newSelections) {
        el.setAttribute('selected', '');
        this._clearHoveredElement(el);
      }
      this._clearTableCellSelections(newSelections);
    }

    // 이미지 편집 포커스가 있고 새 선택이 포커스 frame가 아니면 포커스를 해제한다.
    this._releaseImageFocusIfFrameDeselected(newSelections);

    this._dispatchLayoutSelection(previousLayouts);
    return true;
  }

  /**
   * 단일 요소를 명시적으로 선택한다. `multiSelect` 상태와 무관하게
   * 기존 선택을 모두 제거하고 대상 요소만 선택하여 `layoutSelectionChange`를 1회 발생시킨다.
   *
   * 컨텍스트 메뉴 우클릭 등 clear+select를 원자적으로 수행해야 하는 경우 사용한다.
   *
   * @param target - 선택할 단일 레이아웃 요소.
   * @returns 선택 성공 여부. 대상이 검증을 통과하지 못하면 `false`를 반환하고
   *   기존 선택은 유지된다.
   */
  selectLayoutExclusive(target: LayoutElement | string): boolean {
    const element = this._resolveLayoutElement(target);
    if (!element) return false;
    if (this._isFrameOrAncestorLocked(element)) return false;
    if (!this._isWithinSelectableRoot(element)) return false;
    if (!this.isFrameSelectable(element)) return false;

    if (this._selectedLayouts.length === 1 && this._selectedLayouts[0] === element) return true;

    const previousLayouts = [...this._selectedLayouts];
    const focusedParentFrame = this._getFocusedParentFrame();

    for (const prev of this._selectedLayouts) {
      prev.removeAttribute('selected');
      if (prev !== focusedParentFrame) {
        prev.removeAttribute('text-focused');
      }
    }

    this._selectedLayouts = [element];
    element.setAttribute('selected', '');

    this._clearTableCellSelections([element]);
    this._releaseImageFocusIfFrameDeselected([element]);

    this._dispatchLayoutSelection(previousLayouts);
    return true;
  }

  /**
   * 레이아웃 선택을 모두 해제한다.
   *
   * `preserveFocusedFrame`가 `true`(기본값)이면 텍스트 편집 포커스가 있는
   * textFrame의 부모 frame는 모드 전환 시에도 선택 상태를 유지한다.
   * `false`이면 포커스 frame 보� 없이 모든 선택을 해제한다
   * (빈 공간 클릭 등 명시적 선택 해제 시 사용).
   *
   * @param preserveFocusedFrame - 포커스된 textFrame의 부모 frame 선택을 유지할지 여부.
   *   기본값 `true`. 빈 공간 클릭 등 명시적 해제 시 `false`로 호출한다.
   */
  clearLayoutSelection(preserveFocusedFrame: boolean = true): void {
    const preserveFrame = preserveFocusedFrame ? this._getFocusedParentFrame() : null;
    this._clearTableCellSelections(preserveFrame ? [preserveFrame] : []);
    if (this._selectedLayouts.length === 0) return;
    const previousLayouts = [...this._selectedLayouts];

    if (preserveFocusedFrame) {
      for (const el of this._selectedLayouts) {
        if (el === preserveFrame) continue;
        el.removeAttribute('selected');
        el.removeAttribute('text-focused');
      }

      if (preserveFrame) {
        this._selectedLayouts = [preserveFrame];
      } else {
        this._selectedLayouts = [];
      }
    } else {
      this._lastFocusedFrame = null;
      for (const el of this._selectedLayouts) {
        el.removeAttribute('selected');
        el.removeAttribute('text-focused');
      }
      this._selectedLayouts = [];
    }
    this._releaseImageFocusIfFrameDeselected(this._selectedLayouts);
    this._dispatchLayoutSelection(previousLayouts);
  }

  private _hoveredElement: Element | null = null;

  /**
   * 문서 내 단일 요소에만 `hovered` 속성을 유지한다.
   * 이전에 hover된 다른 요소가 있으면 `hovered`를 즉시 제거한다.
   *
   * @internal
   */
  _setHoveredElement(el: Element | null): void {
    if (this._hoveredElement && this._hoveredElement !== el) {
      this._hoveredElement.removeAttribute('hovered');
    }
    this._hoveredElement = el;
    if (el && !el.hasAttribute('selected')) {
      el.setAttribute('hovered', '');
    }
  }

  /**
   * 지정 요소(생략 시 문서 내 모든 요소)의 `hovered` 속성을 회수한다.
   *
   * @internal
   */
  _clearHoveredElement(el?: Element): void {
    if (el) {
      el.removeAttribute('hovered');
      if (this._hoveredElement === el) {
        this._hoveredElement = null;
      }
      return;
    }
    if (this._hoveredElement) {
      this._hoveredElement.removeAttribute('hovered');
      this._hoveredElement = null;
    }
    for (const h of queryAllAcrossLightAndShadow(this._pageEl, '[hovered]')) {
      h.removeAttribute('hovered');
    }
  }

  /**
   * 현재 선택된 레이아웃에 속하지 않는 표(또는 동일 표 내 다른 셀)의 셀 블록 선택과 오버레이를 해제한다.
   */
  private _clearTableCellSelections(activeLayouts: readonly LayoutElement[] = []): void {
    const activeTdsByTable = new Map<Element, Set<Element>>();
    for (const el of activeLayouts) {
      const tbl = el.closest('x-layout-table');
      if (!tbl) continue;
      let tdSet = activeTdsByTable.get(tbl);
      if (!tdSet) {
        tdSet = new Set<Element>();
        activeTdsByTable.set(tbl, tdSet);
      }
      const td = el.closest('x-layout-td');
      if (td) tdSet.add(td);
    }
    for (const t of queryAllAcrossLightAndShadow(this._pageEl, 'x-layout-table')) {
      const kc = (t as unknown as {
        keyboardController?: {
          selection: unknown;
          getSelectedCells?: () => Element[];
        };
      }).keyboardController;
      if (!kc || !kc.selection) continue;

      const activeTds = activeTdsByTable.get(t);
      if (activeTds && activeTds.size > 0) {
        const selectedCells = new Set(kc.getSelectedCells?.() ?? []);
        const matchesSelectedCell = Array.from(activeTds).some((td) => selectedCells.has(td));
        if (matchesSelectedCell) continue;
      }

      kc.selection = null;
      this._dispatchCellSelectionChange({
        selection: null,
        selectedCells: [],
        source: 'programmatic',
      });
    }
  }

  /**
   * 현재 선택된 레이아웃 요소들을 반환한다.
   */
  get selectedLayouts(): LayoutElement[] {
    return [...this._selectedLayouts];
  }

  /**
   * 현재 선택된 레이아웃 요소들의 ID 배열을 반환한다.
   */
  get selectedLayoutIds(): string[] {
    return this._selectedLayouts.map(el => el.id).filter(Boolean);
  }

  private _multiSelect = false;

  /** 드래그 중인 이동 대상 요소들 (중첩 하위 요소 제외) */
  private _dragTargets: LayoutFrameElement[] = [];
  /** 각 드래그 대상 요소의 시작 위치 */
  private _dragStartPositions: Map<LayoutFrameElement, { left: number; top: number }> = new Map();

  /**
   * 현재 삽입 모드를 반환한다. 활성화되지 않은 경우 `null`이다.
   */
  get insertMode(): InsertMode | null {
    return this._insertMode;
  }

  /**
   * 삽입 모드를 설정한다.
   *
   * `null`이 아닌 값을 설정하면 드래그-삽입 모드가 활성화되어
   * 문서 표면에서 드래그로 새 요소를 그릴 수 있다.
   * `null`을 설정하면 삽입 모드가 비활성화된다.
   */
  set insertMode(mode: InsertMode | null) {
    if (this._insertMode === mode) return;

    const isDragging = this._insertController?.isDragging ?? false;
    const prevMode = this._getModeState();

    if (mode) {
      // 다른 편집 모드는 드래그 중에도 반드시 비활성화한다.
      // isDragging 우회는 커서 변경/선택 해제 등 드래그를 방해하는 부작용에만 적용한다.
      this._modeChangeSuppressed = true;
      this.layoutEditMode = false;
      this.textEditMode = false;
      this._deactivateImageEditMode();
      this._modeChangeSuppressed = false;

      if (!isDragging) {
        this.clearLayoutSelection(false);
      }

      const pageEl = this._pageEl;
      if (!pageEl.isConnected) {
        throw new Error('EditManager.insertMode: 편집 호스트 요소(page/document)가 연결되어 있지 않습니다.');
      }

      if (!isDragging) {
        this._pageEl.querySelectorAll<LayoutFrameElement>('x-layout-frame').forEach((frame) => {
          frame.style.cursor = 'crosshair';
        });
      }

      if (!this._insertController) {
        this._insertController = new InsertController(pageEl, this);
      }
      this._insertController.setMode(mode);
      this._insertMode = mode;
    } else {
      if (this._insertController) {
        this._insertController.setMode(null);
      }
      this._insertMode = null;

      this._pageEl.querySelectorAll<LayoutFrameElement>('x-layout-frame').forEach((frame) => {
        frame.style.cursor = '';
      });
    }
    this._dispatchModeChange(prevMode);
  }

  /**
   * 삽입 모드를 활성화한다. `insertMode = mode`와 동일하다.
   */
  activateInsert(mode: InsertMode): void {
    this.insertMode = mode;
  }

  /**
   * 삽입 모드 중 mousedown 이벤트를 InsertController에 위임한다.
   * 레이아웃 편집 핸들러(_onLayoutMouseDown 등)에서 삽입 모드일 때 호출한다.
   */
  handleInsertMouseDown(event: MouseEvent): void {
    if (!this._insertController || !this._insertMode) return;
    this._insertController.startDrag(event);
  }

  /**
   * Place Gun 활성 상태에서 frame mousedown 이벤트를 PlaceGunController에 위임한다.
   * `LayoutFrameElement`의 mousedown 핸들러에서 호출한다.
   *
   * @param frame - mousedown이 발생한 frame 요소
   * @param event - mousedown 이벤트
   * @returns 주입 성공 여부
   */
  handlePlaceGunMouseDown(frame: LayoutFrameElement, event: MouseEvent): boolean {
    if (!this._placeGunController || !this.placeGunActive) return false;
    return this._placeGunController.handleFrameMouseDown(frame, event);
  }

  handlePlaceGunDocumentMouseDown(doc: LayoutPageElement, event: MouseEvent): boolean {
    if (!this._placeGunController || !this.placeGunActive) return false;
    return this._placeGunController.handleDocumentMouseDown(doc, event);
  }

  /**
   * 삽입 모드를 비활성화한다. `insertMode = null`과 동일하다.
   */
  deactivateInsert(): void {
    this.insertMode = null;
  }

  /**
   * 삽입 완료 이벤트를 발생시킨다.
   * @internal
   */
  _dispatchInsert(detail: InsertEventDetail): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('insert');
    if (!listeners || listeners.size === 0) return;

    this._suppressLayoutClick();
    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            ...detail,
            type: 'insert',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 삽입 취소 이벤트를 발생시킨다.
   * @internal
   */
  _dispatchInsertCancel(): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('insertCancel');
    if (!listeners || listeners.size === 0) return;

    this._suppressLayoutClick();
    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'insertCancel',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 다중 선택 모드를 설정한다. `true`면 다음 `selectLayout` 호출이 토글 모드로 동작한다.
   * @internal
   */
  _setMultiSelect(value: boolean): void {
    this._multiSelect = value;
  }

  /**
   * 드래그/리사이즈 완료 직후 발생하는 클릭 이벤트를 억제한다.
   *
   * 마우스가 frame 밖에서 mouseup되면 후속 click 이벤트가 빈 영역 클릭으로
   * 처리되어 선택이 해제되는 것을 방지한다. window capture phase에
   * 일회성 click 리스너를 등록하여 `LayoutSelectionController._onClick`보다
   * 먼저 실행되어 click을 소비한다. click이 발생하지 않으면 타임아웃(350ms) 후
   * 자동 제거된다. 타이머는 브라우저 기본 dblclick 임계값(~300ms)보다 길게
   * 설정하여 두 번째 click도 확실히 억제한다.
   * @internal
   */
  _suppressLayoutClick(): void {
    if (this._clickConsumeHandler !== null) {
      window.removeEventListener('click', this._clickConsumeHandler, true);
      if (this._clickConsumeTimer !== null) {
        clearTimeout(this._clickConsumeTimer);
      }
    }

    this._clickConsumeHandler = (e: MouseEvent): void => {
      e.stopPropagation();
      e.preventDefault();
      this._removeClickConsumeHandler();
    };

    window.addEventListener('click', this._clickConsumeHandler, true);

    this._clickConsumeTimer = setTimeout(() => {
      this._removeClickConsumeHandler();
    }, CLICK_CONSUME_CLEANUP_DELAY_MS);
  }

  /**
   * 등록된 click 소비 리스너와 타이머를 정리한다.
   * @internal
   */
  private _removeClickConsumeHandler(): void {
    if (this._clickConsumeHandler !== null) {
      window.removeEventListener('click', this._clickConsumeHandler, true);
      this._clickConsumeHandler = null;
    }
    if (this._clickConsumeTimer !== null) {
      clearTimeout(this._clickConsumeTimer);
      this._clickConsumeTimer = null;
    }
  }

  /**
   * 선택된 레이아웃 요소들 중에서 중첩(ancestor-descendant) 관계에 있는
   * 하위 요소를 제외하고, 최상위 요소만 반환한다.
   *
   * 두 요소가 서로 ancestor-descendant 관계에 있으면 ancestor만 유지하고
   * descendant는 제외한다. 서로 독립적인(형제 또는 다른 트리의) 요소들은 모두 유지한다.
   *
   * @example
   * ```ts
   * // frameA 안에 frameB가 중첩되어 있고, frameC는 독립적인 경우:
   * // selectedLayouts = [frameA, frameB, frameC]
   * // → getTopLevelDragTargets() = [frameA, frameC]
   * // (frameB는 frameA의 하위 요소이므로 제외됨)
   * ```
   *
   * @returns 중첩 하위 요소가 제거된 최상위 레이아웃 요소 배열
   */
  getTopLevelDragTargets(): LayoutFrameElement[] {
    return this._filterTopLevelLayouts(this._selectedLayouts);
  }

  /**
   * 선택된 프레임들을 방향키로 누지(nudge) 이동한다.
   *
   * - `position: 'static'` 프레임: 단/라인 단위로 1씩 이동 (Shift 여부 무관).
   * - `position: 'absolute'` 프레임: `deltaMm`만큼 이동 (Shift 시 `shiftDeltaMm`).
   *
   * 부모 편집 영역 경계를 벗어나지 않도록 클램핑한다.
   * 각 프레임에 대해 `_dispatchLayoutMove` 이벤트를 발생시켜 undo/redo 스택에 push한다.
   *
   * @param directionX - 가로 방향 (-1, 0, 1)
   * @param directionY - 세로 방향 (-1, 0, 1)
   * @param deltaMm - 기본 이동량 (mm). absolute 프레임에 적용.
   * @param shiftDeltaMm - Shift 누름 시 이동량 (mm). absolute 프레임에만 적용.
   * @example
   * ```ts
   * // ArrowUp: 위로 1mm (absolute), 위로 1라인 (static)
   * manager.nudgeSelectedLayouts(0, -1, 1, 10);
   * // Shift+ArrowUp: 위로 10mm (absolute), 위로 1라인 (static)
   * manager.nudgeSelectedLayouts(0, -1, 1, 10);
   * ```
   */
  nudgeSelectedLayouts(
    directionX: number,
    directionY: number,
    deltaMm: number,
    shiftDeltaMm: number,
    shiftKey: boolean,
  ): void {
    const targets = this.getTopLevelDragTargets();
    if (targets.length === 0) return;

    const mm = shiftKey ? shiftDeltaMm : deltaMm;

    const lockup = this.getLockupState();
    if (lockup) {
      const members = this.getLockupMembers(lockup.uid);
      if (members.length >= 2) {
        if (!this.isLockupLocked(lockup.uid)) this._nudgeLockup(members, directionX, directionY, mm);
        return;
      }
    }
    // 혼합 선택(lockup + 비멤버): lockup은 유닛 균일 델타, 나머지는 개별 누지.
    const units = this.getSelectedLockupUnits();
    if (units.length > 0) {
      const unitMemberIds = new Set(units.flatMap(unit => unit.memberIds));
      for (const unit of units) {
        const members = this.getLockupMembers(unit.uid).filter(member => targets.includes(member));
        if (members.length >= 2 && !this.isLockupLocked(unit.uid)) {
          this._nudgeLockup(members, directionX, directionY, mm);
        }
      }
      for (const frame of targets) {
        if (frame.id && unitMemberIds.has(frame.id)) continue;
        this._nudgeFrame(frame, directionX, directionY, mm);
      }
      return;
    }
    if (targets.some(frame => frame.lockupId !== undefined)) return;

    for (const frame of targets) {
      this._nudgeFrame(frame, directionX, directionY, mm);
    }
  }

  /**
   * 단일 frame을 방향키 누지 델타만큼 이동한다 (부모 경계 클램프).
   *
   * `position: 'absolute'`는 mm, `'static'`은 단/라인 단위로 이동하며 이동이
   * 발생한 경우에만 `layoutMove`를 발생시킨다.
   *
   * @param frame - 이동할 frame
   * @param directionX - 가로 방향 (-1, 0, 1)
   * @param directionY - 세로 방향 (-1, 0, 1)
   * @param mm - absolute 이동량 (mm)
   * @returns 없음
   * @throws 없음
   */
  private _nudgeFrame(
    frame: LayoutFrameElement,
    directionX: number,
    directionY: number,
    mm: number,
  ): void {
    const prevLeft = frame.left;
    const prevTop = frame.top;

    if (frame.position === 'absolute') {
      const parentModel = frame.parentModel;
      const parentW = frame.inheritStyle?.parentWidth ?? 0;
      const parentH = parentModel ? parentModel.contentHeight : (frame.inheritStyle?.parentHeight ?? 0);
      const maxLeft = Math.max(0, parentW - frame.width);
      const maxTop = Math.max(0, parentH - frame.height);
      frame.left = Math.max(0, Math.min(maxLeft, prevLeft + directionX * mm));
      frame.top = Math.max(0, Math.min(maxTop, prevTop + directionY * mm));
    } else {
      const parentModel = frame.parentModel;
      if (!parentModel) return;
      const { columnCount } = parentModel;
      const editableTextHeight = parentModel.editableTextHeight;
      const lineHeight = parentModel.lineHeight;
      // RULES §1.8 — 마지막 라인 line gap 제외 공식. fontSize를 빼지 않으면
      // 프레임이 부모 하단까지 내려가지 않는다(금지 공식).
      const maxTop = Math.max(0, Math.floor((editableTextHeight - parentModel.fontSize) / lineHeight) - frame.height + 1);
      const newLeft = Math.max(0, Math.min(columnCount - frame.width, prevLeft + directionX));
      const newTop = Math.max(0, Math.min(maxTop, prevTop + directionY));
      frame.left = newLeft;
      frame.top = newTop;
    }

    if (frame.left !== prevLeft || frame.top !== prevTop) {
      this._dispatchLayoutMove(frame, prevLeft, prevTop, frame.left, frame.top, false);
    }
  }

  /**
   * lockup 선택을 균일 델타로 누지 이동한다 (union 경계 클램프).
   *
   * @param members - lockup 멤버 프레임 요소
   * @param directionX - 가로 방향 (-1, 0, 1)
   * @param directionY - 세로 방향 (-1, 0, 1)
   * @param mm - absolute 이동량 (mm)
   * @throws 없음
   */
  private _nudgeLockup(
    members: LayoutFrameElement[],
    directionX: number,
    directionY: number,
    mm: number,
  ): void {
    const first = members[0];
    if (!first) return;
    const isAbsolute = first.position === 'absolute';
    const deltaLeft = isAbsolute ? directionX * mm : directionX;
    const deltaTop = isAbsolute ? directionY * mm : directionY;

    const rects = members.map(member => ({
      left: member.left + deltaLeft,
      top: member.top + deltaTop,
      width: member.width,
      height: member.height,
    }));

    let bounds: Parameters<typeof clampLockupDelta>[3];
    if (isAbsolute) {
      bounds = {
        mode: 'absolute',
        parentWidth: first.inheritStyle?.parentWidth ?? 0,
        parentHeight: first.parentModel
          ? first.parentModel.contentHeight
          : (first.inheritStyle?.parentHeight ?? 0),
      };
    } else {
      const parentModel = first.parentModel;
      if (!parentModel) return;
      bounds = {
        mode: 'static',
        columnCount: parentModel.columnCount,
        maxLineBottom: Math.floor(
          (parentModel.editableTextHeight - parentModel.fontSize) / parentModel.lineHeight,
        ) + 1,
      };
    }

    const clamped = clampLockupDelta(rects, deltaLeft, deltaTop, bounds);
    for (const member of members) {
      const previousLeft = member.left;
      const previousTop = member.top;
      member.left = previousLeft + clamped.deltaLeft;
      member.top = previousTop + clamped.deltaTop;
      if (member.left !== previousLeft || member.top !== previousTop) {
        this._dispatchLayoutMove(member, previousLeft, previousTop, member.left, member.top, false);
      }
    }
  }

  /**
   * 주어진 레이아웃 요소 목록에서 중첩 관계의 하위 요소를 제거하고
   * 최상위 요소만 필터링한다.
   * `edit-manager-introspect.ts`의 `filterTopLevelLayouts` 모듈 함수에 위임한다.
   *
   * @param elements - 필터링할 레이아웃 요소 목록
   * @returns 중첩 하위 요소가 제거된 LayoutFrameElement 배열.
   */
  private _filterTopLevelLayouts(elements: LayoutElement[]): LayoutFrameElement[] {
    return filterTopLevelLayouts(elements);
  }

  /**
   * 드래그 이동을 시작한다.
   *
   * 선택된 요소들 중에서 중첩 관계를 필터링하여 최상위 요소만 이동 대상으로 설정한다.
   * 각 이동 대상의 시작 위치(left, top)를 기록하여 드래그 중 상대적 이동에 사용한다.
   *
   * @internal
   */
  _startLayoutDrag(): void {
    this._isLayoutDragging = true;
    this._dragTargets = this.getTopLevelDragTargets();
    this._dragStartPositions.clear();
    for (const target of this._dragTargets) {
      this._dragStartPositions.set(target, { left: target.left, top: target.top });
    }
  }

  /**
   * 드래그 이동을 종료하고 내부 상태를 초기화한다.
   * @internal
   */
  _endLayoutDrag(): void {
    this._isLayoutDragging = false;
    this._dragTargets = [];
    this._dragStartPositions.clear();
  }

  /**
   * 레이아웃 크기 조정을 시작한다.
   * @internal
   */
  _startLayoutResize(): void {
    this._isLayoutResizing = true;
  }

  /**
   * 레이아웃 크기 조정을 종료하고 내부 상태를 초기화한다.
   * @internal
   */
  _endLayoutResize(): void {
    this._isLayoutResizing = false;
  }

  /**
   * 현재 레이아웃 드래그 이동 중인지 반환한다.
   * @internal
   */
  _isDraggingLayout(): boolean {
    return this._isLayoutDragging;
  }

  /**
   * 현재 레이아웃 크기 조정 중인지 반환한다.
   * @internal
   */
  _isResizingLayout(): boolean {
    return this._isLayoutResizing;
  }

  /**
   * 현재 삽입 드래그를 진행 중인지 반환한다.
   * @internal
   */
  _isInsertDragging(): boolean {
    return this._insertController?.isDragging ?? false;
  }

  /**
   * 현재 드래그 중인 이동 대상 요소들을 반환한다.
   * @internal
   */
  _getDragTargets(): LayoutFrameElement[] {
    return this._dragTargets;
  }

  /**
   * 지정된 이동 대상 요소의 드래그 시작 위치를 반환한다.
   *
   * @param element - 시작 위치를 조회할 요소
   * @returns 시작 위치 객체 `{ left, top }`. 요소가 드래그 대상이 아니면 `undefined`.
   * @internal
   */
  _getDragStartPosition(element: LayoutFrameElement): { left: number; top: number } | undefined {
    return this._dragStartPositions.get(element);
  }

  /**
   * 레이아웃 요소가 DOM에서 제거될 때 선택에서 해제한다.
   * @internal
   */
  _unregisterLayout(element: LayoutElement): void {
    const idx = this._selectedLayouts.indexOf(element);
    if (idx >= 0) {
      const previousLayouts = [...this._selectedLayouts];
      this._selectedLayouts.splice(idx, 1);
      element.removeAttribute('selected');
      element.removeAttribute('text-focused');
      this._dispatchLayoutSelection(previousLayouts);
    }
  }

  /**
   * 서브트리 detach 시 서브트리 내부의 잔류 선택·이미지 포커스를 정리한다.
   *
   * `_unregisterLayout()`이 detach된 요소 자체만 선택 해제하는 반면, 이 메서드는
   * 서브트리 전체를 스위프한다. 가상화의 페이지 단위 장기 detach에서, 선택된 자식
   * 프레임를 포함한 페이지가 통째로 분리될 때 자식 선택이 `_selectedLayouts`에
   * stale로 남는 것(G3)을 방지한다. 텍스트 포커스는 자식 문단의 컨트롤러
   * destroy → `_unregister()` 경로에서 이미 정리되므로 여기서 다루지 않는다.
   *
   * data setter reconcile churn(reorder)에서는 fast path 가드로 무비용 복귀한다.
   *
   * @param root - detach된 서브트리의 루트 요소 (페이지 프레임 등)
   * @internal
   */
  _unregisterLayoutSubtree(root: Element): void {
    if (this._selectedLayouts.length === 0 && !this._focusedImage && !this._imageEditMode) return;

    const inSubtree = (el: Element | null): boolean => {
      if (!el) return false;
      if (el === root) return true;
      if (root.contains(el)) return true;
      // detach(replaceWith) 처리 순서에 따라 부모가 먼저 분리되기 전 자식이 이미
      // 분리되어 `contains`가 false를 반환하는 타이밍이 있다. 둘 다 분리 중이면
      // 같은 detach 서브트리로 간주해 함께 스위프한다.
      return !el.isConnected && !root.isConnected;
    };

    const previousLayouts = [...this._selectedLayouts];
    // removeAttribute가 중첩 detach(자식 frame)의 재진입 disconnectedCallback을
    // 유발해 자식이 먼저 선택을 제거할 수 있다 — 스위프 대상 결정과 반영을 분리해
    // 실제 변화가 있을 때만 디스패치한다 (중복 layoutSelectionChange 방지).
    for (const el of previousLayouts) {
      if (!inSubtree(el)) continue;
      el.removeAttribute('selected');
      el.removeAttribute('text-focused');
    }

    const current = [...this._selectedLayouts];
    const kept = current.filter(el => !inSubtree(el));
    if (kept.length !== current.length) {
      this._selectedLayouts = kept;
      this._dispatchLayoutSelection(previousLayouts);
    }

    const focusedImage = this._focusedImage;
    if (focusedImage && inSubtree(focusedImage)) {
      // blurImage()는 포커스만 해제하고 모드 플래그는 유지하므로, detach된
      // 이미지를 가리키는 모드가 잔류하지 않도록 모드도 함께 종료한다.
      // imageEditMode setter가 modeChange를 디스패치한다.
      this.blurImage();
      this.imageEditMode = false;
    }
  }

  /**
   * 레이아웃 요소의 이동 완료/취소 이벤트를 발생시킨다.
   *
   * reparent 모드에서 부모가 변경된 경우 `newContainer`와 `previousContainer`를 전달한다.
   * 일반 move 모드에서는 두 필드 모두 `undefined`이다.
   * @internal
   */
  _dispatchLayoutMove(
    element: LayoutElement,
    previousLeft: number,
    previousTop: number,
    left: number,
    top: number,
    canceled: boolean,
    newContainer?: HTMLElement,
    previousContainer?: HTMLElement,
  ): void {
    if (this._dispatching) return;
    this._refreshThreadConnectors();
    const listeners = this._listeners.get('layoutMove');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'layoutMove',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            layoutElement: element,
            previousLeft,
            previousTop,
            left,
            top,
            canceled,
            newContainer,
            previousContainer,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 레이아웃 요소의 크기 조정 완료/취소 이벤트를 발생시킨다.
   * @internal
   */
  _dispatchLayoutResize(
    element: LayoutElement,
    previousLeft: number,
    previousTop: number,
    previousWidth: number,
    previousHeight: number,
    left: number,
    top: number,
    width: number,
    height: number,
    canceled: boolean,
  ): void {
    if (this._dispatching) return;
    this._refreshThreadConnectors();
    const listeners = this._listeners.get('layoutResize');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'layoutResize',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            layoutElement: element,
            previousLeft,
            previousTop,
            previousWidth,
            previousHeight,
            left,
            top,
            width,
            height,
            canceled,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 이벤트 타입의 구독자가 있는지 반환한다 — 비용이 있는 계산을 구독자 없이
   * 수행하지 않기 위한 선행 검사에 쓴다.
   * @internal
   */
  _hasListeners(type: EditManagerEventType): boolean {
    const listeners = this._listeners.get(type);
    return !!listeners && listeners.size > 0;
  }

  /**
   * 삽입 드래그 크기 프리뷰를 발생시킨다. `null`이면 프리뷰 종료.
   * @internal
   */
  _dispatchInsertPreview(detail: InsertPreviewDetail | null): void {
    const listeners = this._listeners.get('insertPreview');
    if (!listeners || listeners.size === 0) return;

    for (const listener of listeners) {
      try {
        listener({
          type: 'insertPreview',
          textFrame: null as unknown as LayoutTextFrameElement,
          controller: null,
          insertPreviewDetail: detail,
        });
      } catch (e) {
        editManagerLogger.error(e);
      }
    }
  }

  _dispatchLayoutPreview(detail: LayoutPreviewDetail | null): void {
    const listeners = this._listeners.get('layoutPreview');
    if (!listeners || listeners.size === 0) return;

    for (const listener of listeners) {
      try {
        listener({
          type: 'layoutPreview',
          textFrame: null as unknown as LayoutTextFrameElement,
          controller: null,
          ...(detail ? { layoutElement: detail.target } : {}),
          layoutPreviewDetail: detail,
        });
      } catch (e) {
        editManagerLogger.error(e);
      }
    }
  }

  /**
   * 이미지 위치 이동 완료/취소 이벤트를 발생시킨다.
   *
   * @param image - 이동된 이미지 요소
   * @param previous - 이동 전 x/y (mm)
   * @param current - 이동 후 x/y (mm)
   * @param canceled - ESC 취소 여부
   * @internal
   */
  _dispatchImageMove(
    image: LayoutImageElement,
    previous: { x: number; y: number },
    current: { x: number; y: number },
    canceled: boolean,
  ): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('imageMove');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'imageMove',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            imageDetail: {
              image,
              previousX: previous.x,
              previousY: previous.y,
              x: current.x,
              y: current.y,
              canceled,
            },
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 이미지 크기 조절 완료 이벤트를 발생시킨다.
   *
   * @param image - 크기가 조절된 이미지 요소
   * @param previous - 조절 전 width/height (mm)
   * @param current - 조절 후 width/height (mm)
   * @internal
   */
  _dispatchImageResize(
    image: LayoutImageElement,
    previous: { width: number; height: number },
    current: { width: number; height: number },
  ): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('imageResize');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'imageResize',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            imageDetail: {
              image,
              previousWidth: previous.width,
              previousHeight: previous.height,
              width: current.width,
              height: current.height,
            },
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 이미지 속성 변경 이벤트를 발생시킨다.
   *
   * @param detail - 변경 상세 정보
   * @internal
   */
  _dispatchImagePropertyChange(detail: ImagePropertyChangeEventDetail): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('imagePropertyChange');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'imagePropertyChange',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            imagePropertyDetail: detail,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 스레드 변경 이벤트를 발생시킨다.
   *
   * @param detail - 스레드 변경 상세 (link/unlink/split/reject)
   * @internal
   */
  _dispatchThreadChange(detail: ThreadChangeEventDetail): void {
    if (this._dispatching) return;
    this._refreshThreadConnectors();
    const listeners = this._listeners.get('threadChange');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'threadChange',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            threadChangeDetail: detail,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * id로 호스트 DOM 또는 보관(parked) 페이지 내부의 요소를 조회한다.
   */
  private _findElementById(id: string): Element | null {
    const selector = '#' + CSS.escape(id);
    return this._pageEl.querySelector(selector) ?? this._pageEl.findParkedElementById?.(id) ?? null;
  }

  private _resolveLayoutElement(target: LayoutElement | string): LayoutElement | null {
    if (typeof target === 'string') {
      const element = this._findElementById(target);
      if (element instanceof LayoutFrameElement) {
        return element;
      }
      return null;
    }
    return target;
  }

  /**
   * 레이아웃 요소 추가 이벤트를 발생시킨다.
   * 삽입 모드, reparent, 프로그래밍 방식 모두 포함한다.
   * @internal
   */
  _dispatchLayoutAdd(detail: LayoutAddEventDetail): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('layoutAdd');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'layoutAdd',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            layoutAddDetail: detail,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 레이아웃 요소 제거 이벤트를 발생시킨다.
   * reparent 시 이전 컨테이너에서 제거, 프로그래밍 방식 제거 모두 포함한다.
   * @internal
   */
  _dispatchLayoutRemove(detail: LayoutRemoveEventDetail): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('layoutRemove');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'layoutRemove',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            layoutRemoveDetail: detail,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 현재 선택이 정확히 한 lockup의 전체 멤버 집합과 일치하면 그 lockup을 반환한다.
   *
   * 부분 선택·혼합 선택(두 lockup)·비-frame 선택은 lockup 선택이 아니다.
   *
   * @returns lockup 엔트리 또는 null
   * @throws 없음
   * @example
   * ```ts
   * const lockup = manager.getLockupState();
   * if (lockup) console.log(lockup.memberIds);
   * ```
   */
  /**
   * lockup 멤버 중 실제로 선택 가능한(숨김·잠금·필터 통과) 멤버 id 목록.
   *
   * 숨김/잠금 멤버는 `selectLayout`이 선택하지 않으므로, `memberIds` 전체로
   * "전원 선택"을 판정하면 부분 숨김 lockup의 핸들·누지·Ctrl 해제가 전부 불능이 된다.
   *
   * @param lockup - 대상 lockup
   * @returns 선택 가능 멤버 id (lockup 선언 순서)
   * @throws 없음
   */
  private _selectableLockupMemberIds(lockup: LockupData): string[] {
    const ids: string[] = [];
    for (const memberId of lockup.memberIds) {
      const element = this._resolveLayoutElement(memberId);
      if (!(element instanceof LayoutFrameElement)) continue;
      if (!this.isFrameSelectable(element)) continue;
      ids.push(memberId);
    }
    return ids;
  }

  getLockupState(): LockupData | null {
    if (this._selectedLayouts.length === 0) return null;
    const host = this._resolveLockupCommitHost();
    if (!host) return null;
    const lockups = host.engine?.lockups ?? [];
    if (lockups.length === 0) return null;

    const frameIds: string[] = [];
    for (const element of this._selectedLayouts) {
      if (!(element instanceof LayoutFrameElement) || !element.id) return null;
      frameIds.push(element.id);
    }
    const frameIdSet = new Set(frameIds);
    return lockups.find(lockup => {
      const selectable = this._selectableLockupMemberIds(lockup);
      return selectable.length >= 2
        && selectable.length === frameIds.length
        && selectable.every(memberId => frameIdSet.has(memberId));
    }) ?? null;
  }

  /**
   * 선택 집합이 **전원 포함**하고 있는 lockup들을 반환한다 (혼합 선택 포함).
   *
   * `getLockupState()`가 "선택 == 한 lockup 전체"일 때만 lockup을 반환하는 것과
   * 달리, 이 함수는 혼합 선택(lockup + 비멤버, 두 lockup)에서도 각 lockup을
   * 찾아낸다. 이동(nudge)에서 lockup을 유닛으로 취급하는 판정에 쓴다 — 부분
   * 선택된 lockup은 반환되지 않아 개별 이동이 차단된다.
   *
   * @returns 전 멤버가 선택된 lockup 엔트리 배열 (없으면 빈 배열)
   * @throws 없음
   * @example
   * ```ts
   * // lockup A(memberIds: ['a1','a2']) + 비멤버 'b' 선택
   * manager.getSelectedLockupUnits(); // → [{ uid: 'lockup-1', memberIds: ['a1','a2'] }]
   * ```
   */
  getSelectedLockupUnits(): LockupData[] {
    if (this._selectedLayouts.length === 0) return [];
    const host = this._resolveLockupCommitHost();
    if (!host) return [];
    const lockups = host.engine?.lockups ?? [];
    if (lockups.length === 0) return [];

    const frameIds = new Set<string>();
    for (const element of this._selectedLayouts) {
      if (element instanceof LayoutFrameElement && element.id) frameIds.add(element.id);
    }
    return lockups.filter(lockup => {
      const selectable = this._selectableLockupMemberIds(lockup);
      return selectable.length >= 2 && selectable.every(memberId => frameIds.has(memberId));
    });
  }

  /**
   * lockup 전체를 선택하거나(추가 선택) 토글한다.
   *
   * `additive`가 `false`면 lockup 멤버만 선택한다(기존 선택 교체).
   * `additive`가 `true`면 전원이 이미 선택된 경우 전원 해제, 아니면 미선택
   * 멤버만 추가한다(lockup 단위 토글).
   *
   * @param uid - lockup id
   * @param additive - Ctrl/Cmd 추가 선택 여부
   * @throws 없음
   */
  selectLockup(uid: string, additive: boolean): void {
    const members = this.getLockupMembers(uid);
    if (members.length < 2) return;
    // 잠긴 유닛은 선택/토글 대상이 아니다 — selectLayout이 잠긴 멤버를
    // 건너뛰어 부분 선택을 만들면 이후 드래그에서 잠긴 멤버가 끌려간다.
    if (this.isLockupLocked(uid)) return;
    if (!additive) {
      if (this.getLockupState()?.uid === uid) return;
      this._setMultiSelect(false);
      this.selectLayout(members);
      return;
    }
    const selectableMembers = members.filter(member => this.isFrameSelectable(member));
    const allSelected = selectableMembers.length > 0
      && selectableMembers.every(member => member.hasAttribute('selected'));
    this._setMultiSelect(true);
    if (allSelected) {
      for (const member of selectableMembers) this.selectLayout(member);
    } else {
      for (const member of selectableMembers) {
        if (!member.hasAttribute('selected')) this.selectLayout(member);
      }
    }
    this._setMultiSelect(false);
  }

  /**
   * 프레임 id가 속한 lockup을 조회한다.
   *
   * @param frameId - 프레임 id
   * @returns 소속 lockup 또는 undefined
   * @throws 없음
   */
  getLockupOfFrame(frameId: string): LockupData | undefined {
    const host = this._resolveLockupCommitHost();
    if (!host) return undefined;
    const lockups = host.engine?.lockups ?? [];
    return lockups.find(lockup => lockup.memberIds.includes(frameId));
  }

  /**
   * lockup uid로 레지스트리 엔트리를 조회한다.
   *
   * @param uid - lockup id
   * @returns lockup 엔트리 또는 undefined
   * @throws 없음
   */
  getLockup(uid: string): LockupData | undefined {
    const host = this._resolveLockupCommitHost();
    if (!host) return undefined;
    const lockups = host.engine?.lockups ?? [];
    return lockups.find(lockup => lockup.uid === uid);
  }

  /**
   * lockup 멤버 프레임 요소를 `memberIds` 순서대로 반환한다.
   *
   * @param uid - lockup id
   * @returns 멤버 프레임 요소 배열 (미발견 id는 건너뛴다)
   * @throws 없음
   */
  getLockupMembers(uid: string): LayoutFrameElement[] {
    const lockup = this.getLockup(uid);
    if (!lockup) return [];
    const members: LayoutFrameElement[] = [];
    for (const memberId of lockup.memberIds) {
      const element = this._resolveLayoutElement(memberId);
      if (element instanceof LayoutFrameElement) members.push(element);
    }
    return members;
  }

  /**
   * lockup 유닛의 잠금 상태를 판정한다.
   *
   * lockup은 선택·이동·reparent의 단위이므로, 멤버 중 하나라도 잠겨 있으면
   * 유닛 전체가 잠긴 것으로 취급한다 (`EDITING_LAYOUT.md` §14.3). 멤버 자신의
   * `lock`뿐 아니라 조상 프레임 lock도 판정에 포함한다 — 트리 모델의
   * `ancestorLocked` 상속과 동일한 유효 잠금이다. 부분 잠금 상태에서 잠긴
   * 멤버만 빼고 유닛을 움직이면 상대 배치가 깨지므로, 선택 확장·드래그·nudge는
   * 이 술어로 유닛 단위 차단한다.
   *
   * @param uid - lockup id
   * @returns 유닛이 잠겼으면 `true`. 미발견/멤버 2개 미만은 `false`
   * @throws 없음
   *
   * @example
   * ```ts
   * if (manager.isLockupLocked(lockup.uid)) return; // 드래그 세션 미개시
   * ```
   */
  isLockupLocked(uid: string): boolean {
    const members = this.getLockupMembers(uid);
    return members.length >= 2 && members.some(member => this._isFrameOrAncestorLocked(member));
  }

  /**
   * lockup 생성 가능 여부를 §6.1 규칙으로 검증한다 (문서 무변경).
   *
   * @param memberIds - 선택된 프레임 id 목록
   * @returns 통과 시 `{ ok: true }`, 위반 시 거부 코드
   * @throws 없음
   * @example
   * ```ts
   * if (manager.validateLockupCreation(ids).ok) manager.createLockup(ids);
   * ```
   */
  validateLockupCreation(memberIds: readonly string[]): LockupValidationResult {
    const host = this._resolveLockupCommitHost();
    if (!host) return { ok: false, code: 'LOCKUP_NO_PARENT' };
    const doc = this._readFullDocument(host);
    if (!doc) return { ok: false, code: 'LOCKUP_NO_PARENT' };
    return validateLockupCreationInDocument(doc, memberIds);
  }

  /**
   * 선택한 프레임들을 하나의 lockup으로 묶는다.
   *
   * 멤버 전원에 공유 z(`max(멤버 zIndex)`)와 새 `lockupId`를 부여하고,
   * 문서 데이터를 **1회 커밋**한 뒤 `lockupChange`를 1회 발생시킨다.
   *
   * @param memberIds - 묶을 프레임 id 목록 (≥2, 동일 부모·동일 position)
   * @returns 생성된 lockup uid, 검증 실패/문서 호스트 부재 시 null
   * @throws 없음 — 검증 실패는 null 반환으로 처리한다
   * @example
   * ```ts
   * const uid = manager.createLockup(['frame-a', 'frame-b']);
   * ```
   */
  createLockup(memberIds: readonly string[]): string | null {
    const host = this._resolveLockupCommitHost();
    if (!host) return null;
    const doc = this._readFullDocument(host);
    if (!doc) return null;
    const uid = genUUID();
    const built = buildLockupDocument(doc, memberIds, uid);
    if (!built) return null;
    host.data = built.document;
    this._syncLockupSelectedAttribute();
    this._dispatchLockupChange({
      operation: 'create',
      uid,
      parentId: built.lockup.parentId,
      memberIds: [...built.lockup.memberIds],
    });
    return uid;
  }

  /**
   * lockup을 해제한다. z는 무연산이며 문서 데이터를 1회 커밋한다.
   *
   * @param uid - 해제할 lockup id
   * @returns 해제 성공 여부 (미발견/문서 호스트 부재 시 false)
   * @throws 없음
   * @example
   * ```ts
   * manager.disbandLockup('lockup-1');
   * ```
   */
  disbandLockup(uid: string): boolean {
    const host = this._resolveLockupCommitHost();
    if (!host) return false;
    const doc = this._readFullDocument(host);
    if (!doc) return false;
    const built = buildDisbandLockupDocument(doc, uid);
    if (!built) return false;
    host.data = built.document;
    this._syncLockupSelectedAttribute();
    this._dispatchLockupChange({
      operation: 'delete',
      uid,
      parentId: built.lockup.parentId,
      memberIds: [...built.lockup.memberIds],
    });
    return true;
  }

  /**
   * 현재 선택 프레임의 겹침 순서를 변경한다.
   *
   * `getTopLevelDragTargets()` 기준으로 대상을 모으고, lockup/role/걸침 규칙은
   * `buildZOrderDocument`가 적용한다. 문서를 1회 커밋하고 `zOrderChange`를
   * 1회 발생시킨다 — 프레임별 setter 루프(N 이벤트/N 레이아웃)는 금지된다.
   *
   * @param order - 변경 방향
   * @returns true = 실제 변경 발생, false = 대상 없음 또는 검증 no-op
   * @throws 없음 — 실패는 false로 처리한다
   * @example
   * ```ts
   * manager.reorderSelectedLayouts('bring-to-front');
   * ```
   */
  reorderSelectedLayouts(order: ZIndexOrder): boolean {
    const memberIds = this.getTopLevelDragTargets()
      .map(target => target.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    if (memberIds.length === 0) return false;
    const host = this._resolveLockupCommitHost();
    if (!host) return false;
    const doc = this._readFullDocument(host);
    if (!doc) return false;
    const built = buildZOrderDocument(doc, memberIds, order);
    if (!built) return false;
    host.data = built.document;
    this._syncLockupSelectedAttribute();
    this._dispatchZOrderChange({
      order,
      trigger: 'command',
      changes: built.changes,
      unchanged: false,
    });
    return true;
  }

  /**
   * 유닛(lockup이면 전체 멤버)을 같은 부모의 지정 위치로 이동한다.
   *
   * `buildRepositionDocument`가 정책 계산(lockup 원자성·제외 필터·걸침 스코프·
   * 클램프)을 수행하고, 성공 시 문서를 1회 커밋한 뒤 `zOrderChange`를 1회
   * 발행한다. no-op(현재 위치와 동일 삽입)은 빌더가 빈 `zBefore`/`zAfter`를
   * 반환하며, 이 메서드는 그때 커밋·이벤트 없이 `false`를 반환한다.
   *
   * @param frameIds - 이동 대상 프레임 id (lockup 멤버는 전체)
   * @param parentId - 대상 부모 id — 같은 계층 내 이동만 허용
   * @param anchor - 기준 유닛 프레임 id와 삽입 위치
   * @returns true = 커밋·이벤트 발생, false = no-op 또는 검증 실패(무변경)
   * @throws 없음 — 실패는 false로 처리한다
   * @example
   * ```ts
   * manager.reorderLayoutsToPosition(['frame-b'], 'page-1', {
   *   frameId: 'frame-c',
   *   position: 'before',
   * });
   * ```
   */
  reorderLayoutsToPosition(
    frameIds: string[],
    parentId: string,
    anchor: RepositionAnchor,
  ): boolean {
    const host = this._resolveLockupCommitHost();
    if (!host) return false;
    const doc = this._readFullDocument(host);
    if (!doc) return false;
    const built = buildRepositionDocument(doc, frameIds, parentId, anchor);
    if ('error' in built) return false;
    // no-op: 빌더가 z 변경이 없는 결과를 반환하면 커밋·이벤트 없이 중단한다.
    if (Object.keys(built.zBefore).length === 0) return false;
    host.data = built.next;
    this._syncLockupSelectedAttribute();
    this._dispatchZOrderChange({
      order: 'reposition',
      trigger: 'command',
      changes: [{
        parentId,
        memberIds: Object.keys(built.zBefore),
        involvedPageNumbers: built.involvedPageNumbers,
        zBefore: built.zBefore,
        zAfter: built.zAfter,
      }],
      unchanged: false,
    });
    return true;
  }

  /**
   * 문서(또는 단일 컨테이너)의 z 단편화를 정리한다 — 명시 유지보수 커맨드.
   *
   * `buildNormalizeZOrderDocument`가 각 컨테이너의 직계 유닛을 뒤→앞 순서로
   * 연속 z로 재번호한다. lock/role 예약/예약 z 프레임은 고정 앵커로 두고 그
   * 사이 구간에서만 압축하며, lockup 유닛은 전 멤버 동일 z를 받는다.
   * 성공 시 문서를 1회 커밋하고 `zOrderChange`(`order:'normalize'`)를 1회
   * 발행한다. 재정렬(reposition)과 달리 최소 diff가 아니라 다수 프레임의 z를
   * 다시 쓸 수 있으므로, 호출은 사용자 명령(저장 전 정리·가져오기 후 정리)
   * 에서만 수행한다.
   *
   * @param parentId - 정리할 단일 컨테이너 id(페이지 또는 프레임). 생략 시 전체
   * @returns true = 커밋·이벤트 발생, false = 변경 없음/부모 미발견(무변경)
   * @throws 없음 — 실패는 false로 처리한다
   * @example
   * ```ts
   * manager.normalizeZOrder();          // 문서 전체 컨테이너 정리
   * manager.normalizeZOrder('page-1');  // 특정 페이지만 정리
   * ```
   */
  normalizeZOrder(parentId?: string): boolean {
    const host = this._resolveLockupCommitHost();
    if (!host) return false;
    const doc = this._readFullDocument(host);
    if (!doc) return false;
    const built = buildNormalizeZOrderDocument(doc, parentId);
    if (!built) return false;
    host.data = built.next;
    this._syncLockupSelectedAttribute();
    this._dispatchZOrderChange({
      order: 'normalize',
      trigger: 'command',
      changes: built.changes,
      unchanged: false,
    });
    return true;
  }

  /**
   * 걸침 전환 정합 루틴 — 걸침 descriptor 생성/확장 커밋 직후 호출한다.
   *
   * `placement: 'front'`(기본)는 관여 면 합집합 기준 최상단 배치를 수행한다
   * (`buildZOrderDocument(doc, [frameId], 'bring-to-front')` 재사용). 커밋이
   * 문서 레이아웃을 돌리므로 걸침 파생 상태(registry/foreign overlay/인쇄
   * 스니펫)가 같은 트랜잭션에서 재계산된다(T7). `placement: 'preserve'`는
   * z를 유지하고 파생 재계산만 커밋 경로에 맡긴다.
   *
   * @param frameIds - 걸침 프레임 id 또는 id 배열 (다중 선택 확장을 1회 커밋으로 처리)
   * @param options - placement 기본값 `'front'`
   * @returns true = z 배치가 수반된 실제 변경 발생
   * @throws 없음 — 실패는 false로 처리한다
   * @example
   * ```ts
   * // 걸침 생성/확장 커밋 직후
   * manager.normalizeSpanZ(frameId);
   * manager.normalizeSpanZ([frameA, frameB]);
   * ```
   */
  normalizeSpanZ(frameIds: string | readonly string[], options?: { placement?: 'front' | 'preserve' }): boolean {
    const placement = options?.placement ?? 'front';
    if (placement === 'preserve') return false;
    const host = this._resolveLockupCommitHost();
    if (!host) return false;
    const doc = this._readFullDocument(host);
    if (!doc) return false;
    const locations = collectFrameLocations(doc.pages ?? []);
    const requestedIds = typeof frameIds === 'string' ? [frameIds] : [...new Set(frameIds)];
    const spanIds = requestedIds.filter(frameId => {
      const frame = locations.get(frameId)?.frame;
      return frame?.crossPage !== undefined && frame.crossPage.destCount >= 1;
    });
    if (spanIds.length === 0) return false;
    const built = buildZOrderDocument(doc, spanIds, 'bring-to-front');
    if (!built) return false;
    host.data = built.document;
    this._syncLockupSelectedAttribute();
    this._dispatchZOrderChange({
      order: 'bring-to-front',
      trigger: 'span-transition',
      changes: built.changes,
      unchanged: false,
    });
    return true;
  }

  /**
   * 걸침 descriptor 전환을 엔진에서 조립하고 1회 커밋한다.
   *
   * `buildCrossPageTransitionDocument`로 descriptor를 조립하고, 걸침 생성/확장된
   * 프레임은 `placement: 'front'`(기본)에서 `buildZOrderDocument(..., 'bring-to-front')`
   * 로 관여 면 최상단 배치(tie-break)를 같은 커밋에 흡수한다. 커밋 후
   * `zOrderChange`를 1회 발행한다 — 걸침 전환 경로의 엔진 소유화 진입점이다.
   *
   * @param frameIds - 대상 프레임 id 또는 id 배열 (면 직속 프레임만 처리)
   * @param partial - 걸침 전환 입력 (crossPageCount/destWidth/destWidthMm)
   * @param options - placement 기본값 'front', positionChanged 기본값 false
   * @returns true = 문서 커밋 발생
   * @throws 없음 — 실패는 false로 처리한다
   * @example
   * ```ts
   * manager.applyCrossPageSpan(['frame-a'], { crossPageCount: 1 });
   * ```
   */
  applyCrossPageSpan(
    frameIds: string | readonly string[],
    partial: SpanTransitionInput,
    options?: { placement?: 'front' | 'preserve'; positionChanged?: boolean },
  ): boolean {
    const host = this._resolveLockupCommitHost();
    if (!host) return false;
    const doc = this._readFullDocument(host);
    if (!doc) return false;
    const ids = typeof frameIds === 'string' ? [frameIds] : [...new Set(frameIds)];
    const built = buildCrossPageTransitionDocument(doc, ids, partial, options?.positionChanged ?? false);
    if (!built || !built.changed) return false;

    let next = built.document;
    let changes: ZOrderChangeGroup[] = [];
    if ((options?.placement ?? 'front') === 'front' && built.expandedIds.length > 0) {
      const zBuilt = buildZOrderDocument(next, built.expandedIds, 'bring-to-front');
      if (zBuilt) {
        next = zBuilt.document;
        changes = zBuilt.changes;
      }
    }

    host.data = next;
    this._syncLockupSelectedAttribute();
    this._dispatchZOrderChange({
      order: 'bring-to-front',
      trigger: 'span-transition',
      changes,
      unchanged: changes.length === 0,
    });
    return true;
  }

  /**
   * lockup 전체의 position 모드를 단위로 변환한다.
   *
   * static → absolute는 각 멤버의 기존 변환을 적용한 뒤 문서를 1회 커밋한다.
   * absolute → static은 union bbox 좌상단을 앵커로 1회 스냅하고, 앵커 기준
   * 열/행 델타를 전 멤버에 적용해 상대 배치를 보존한다. union이 부모 그리드에
   * 들어가지 않으면 전체를 거부하고 아무것도 변경하지 않는다. z는 불변이다.
   *
   * @param uid - lockup id
   * @param target - 변환 목표 position
   * @returns 변환 성공 여부
   * @throws 없음 — 실패는 false로 처리한다
   * @example
   * ```ts
   * manager.convertLockupPosition(uid, 'absolute');
   * ```
   */
  convertLockupPosition(uid: string, target: FramePosition): boolean {
    const lockup = this.getLockup(uid);
    if (!lockup) return false;
    const members = this.getLockupMembers(uid);
    if (members.length < 2) return false;
    const host = this._resolveLockupCommitHost();
    if (!host) return false;

    const first = members[0];
    if (first === undefined) return false;
    if (first.position === target) return true;
    if (!members.every(member => member.parentModel)) return false;

    const placements = new Map<string, {
      position: FramePosition;
      left: number;
      top: number;
      width: number;
      height: number;
    }>();

    if (target === 'absolute') {
      for (const member of members) {
        if (!member.id) return false;
        placements.set(member.id, {
          position: 'absolute',
          left: member.relLeft,
          top: member.relTop,
          width: member.absWidth,
          height: member.absHeight,
        });
      }
    } else {
      const model = first.parentModel;
      if (model === undefined) return false;
      const origin = model.columnCoords[0];
      if (!origin) return false;
      const minLeft = Math.min(...members.map(member => member.left));
      const minTop = Math.min(...members.map(member => member.top));
      const { column: anchorColumn, line: anchorLine } = snapMmToGrid(model, minLeft, minTop);
      const anchorRawColumn = mmToColumns(model, minLeft);
      const anchorRawLine = Math.round((minTop - origin.y1) / model.lineHeight);
      const maxLineBottom = Math.floor(
        (model.editableTextHeight - model.fontSize) / model.lineHeight,
      ) + 1;

      for (const member of members) {
        if (!member.id) return false;
        const rawColumn = mmToColumns(model, member.left);
        const rawLine = Math.round((member.top - origin.y1) / model.lineHeight);
        const left = anchorColumn + (rawColumn - anchorRawColumn);
        const top = anchorLine + (rawLine - anchorRawLine);
        const width = Math.max(1, mmToColumnsCeil(model, member.width));
        const height = Math.max(1, Math.round(member.height / model.lineHeight));
        if (
          left < 0
          || left + width > model.columnCount
          || top < 0
          || top + height > maxLineBottom
        ) {
          return false;
        }
        placements.set(member.id, { position: 'static', left, top, width, height });
      }
    }

    const doc = this._readFullDocument(host);
    if (!doc) return false;
    const nextDoc = buildLockupPositionDocument(doc, uid, placements);
    if (!nextDoc) return false;
    host.data = nextDoc;
    this.selectLockup(uid, false);
    this._dispatchLockupChange({
      operation: 'update',
      uid,
      parentId: lockup.parentId,
      memberIds: [...lockup.memberIds],
    });
    return true;
  }

  /**
   * 레지스트리에서 무효 lockup 엔트리를 prune하고 필요한 경우 문서를 1회 커밋한다.
   *
   * 멤버 삭제(개별/부모 cascade)로 멤버가 2개 미만이 되거나 부모가 사라진
   * 엔트리는 `normalizeDocumentData`가 drop한다. 삭제 경로에서 명시 호출한다.
   *
   * @returns 레지스트리가 실제로 변경되어 커밋했으면 true
   * @throws 없음
   */
  pruneLockups(): boolean {
    const host = this._resolveLockupCommitHost();
    if (!host) return false;
    const doc = this._readFullDocument(host);
    if (!doc) return false;
    if (!doc.lockups || doc.lockups.length === 0) return false;
    const normalized = normalizeDocumentData(doc);
    if (!areStructuredValuesEqual(doc.lockups, normalized.lockups ?? [])) {
      host.data = normalized;
      this._syncLockupSelectedAttribute();
      return true;
    }
    return false;
  }

  /**
   * 문서 전체 데이터에 순수 변이를 적용하고 1회 커밋한다 (1 Undo 스냅샷).
   */
  protected _commitDocumentMutation(mutator: (doc: DocumentData) => DocumentData | null): boolean {
    const host = this._resolveLockupCommitHost();
    if (!host) return false;
    const doc = this._readFullDocument(host);
    if (!doc) return false;
    const next = mutator(doc);
    if (!next || next === doc) return false;
    host.engine?.syncNoteReferenceViews(next);
    host.data = normalizeDocumentData(next);
    const listeners = this._listeners.get('documentMutation');
    if (listeners) {
      for (const listener of listeners) {
        try {
          listener({ type: 'documentMutation' } as EditManagerEvent);
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    }
    return true;
  }

  /**
   * 본문에서 참조가 사라진 고아 각주·미주·색인마커·텍스트앵커·상호참조를
   * 정리하고, 필요한 경우 각주/미주 번호 및 미주 스토리를 동기화한다.
   */
  pruneOrphanedLongDocEntries(): boolean {
    return this._commitDocumentMutation((doc) => {
      const pruned = pruneOrphanedLongDocEntriesPure(doc);
      if (pruned === doc) return null;
      const host = this._resolveLockupCommitHost();
      const renumbered = this._renumberAllNoteTokens(pruned, host?.engine ?? undefined);
      return syncEndnoteStories(renumbered, this._storyEngine);
    });
  }

  protected _insertInlineTokenInDocument(
    doc: DocumentData,
    frameId: string,
    insertAt: number,
    deleteLen: number,
    displayStr: string,
    tokenFields: Partial<AtomicInlineTokenFields & Pick<TextInlineData, "characterStyleName">>,
  ): DocumentData {
    const storyIdx = doc.stories?.findIndex((s) => s.textFrameIds?.includes(frameId)) ?? -1;
    if (storyIdx >= 0 && doc.stories) {
      const targetStory = doc.stories[storyIdx];
      if (targetStory === undefined) return doc;
      const nextContent = insertAtomicTokenIntoContent(targetStory.content, insertAt, deleteLen, displayStr, tokenFields);
      const nextStories = [...doc.stories];
      nextStories[storyIdx] = { ...targetStory, content: nextContent };
      return { ...doc, stories: nextStories };
    }

    const updateFrames = (frames: FrameData[]): { changed: boolean; frames: FrameData[] } => {
      let changed = false;
      const nextFrames = frames.map((f) => {
        if (Array.isArray(f.children)) {
          const sub = updateFrames(f.children);
          if (!sub.changed) return f;
          changed = true;
          return { ...f, children: sub.frames };
        }
        if (f.children && f.children.type === "text-frame" && f.children.id === frameId) {
          changed = true;
          return {
            ...f,
            children: {
              ...f.children,
              content: insertAtomicTokenIntoContent(f.children.content, insertAt, deleteLen, displayStr, tokenFields),
            },
          };
        }
        if (f.children && f.children.type === "table" && f.children.children) {
          let tblChanged = false;
          const nextRows = f.children.children.map((row) => {
            if (!row.children) return row;
            let rowChanged = false;
            const nextCells = row.children.map((cell) => {
              if (!cell.children) return cell;
              const sub = updateFrames(cell.children);
              if (!sub.changed) return cell;
              rowChanged = true;
              return { ...cell, children: sub.frames };
            });
            if (!rowChanged) return row;
            tblChanged = true;
            return { ...row, children: nextCells };
          });
          if (!tblChanged) return f;
          changed = true;
          return { ...f, children: { ...f.children, children: nextRows } };
        }
        return f;
      });
      return { changed, frames: changed ? nextFrames : frames };
    };

    const nextPages = doc.pages?.map((p) => {
      if (!p.children) return p;
      const res = updateFrames(p.children);
      return res.changed ? { ...p, children: res.frames } : p;
    });
    const nextTableStories = doc.tableStories?.map((ts) => {
      const tbl = ts.table;
      if (!tbl?.children) return ts;
      let tblChanged = false;
      const nextRows = tbl.children.map((row) => {
        if (!row.children) return row;
        let rowChanged = false;
        const nextCells = row.children.map((cell) => {
          if (!cell.children) return cell;
          const sub = updateFrames(cell.children);
          if (!sub.changed) return cell;
          rowChanged = true;
          return { ...cell, children: sub.frames };
        });
        if (!rowChanged) return row;
        tblChanged = true;
        return { ...row, children: nextCells };
      });
      return tblChanged ? { ...ts, table: { ...tbl, children: nextRows } } : ts;
    });
    return {
      ...doc,
      ...(nextPages !== undefined && { pages: nextPages }),
      ...(nextTableStories !== undefined && { tableStories: nextTableStories }),
    };
  }

  /**
   * 현재 포커스된 텍스트 프레임 커서 위치에 텍스트 앵커(`\uFFFC`)를 삽입한다 (1 Undo 스냅샷).
   */
  insertTextAnchor(name: string, target?: { frameId: string; offset: number }): TextAnchorData | null {
    const frameId = target?.frameId ?? this.focusedTextFrame?.id;
    if (!frameId) return null;
    const offset = target?.offset ?? this._focusedController?.cursorOffset ?? 0;
    const anchor: TextAnchorData = { id: `ta-${genUUID()}`, name };
    const committed = this._commitDocumentMutation((doc) => {
      const withToken = this._insertInlineTokenInDocument(doc, frameId, offset, 0, INLINE_MARKER_SENTINEL, {
        textAnchorId: anchor.id,
      });
      return {
        ...withToken,
        textAnchors: [...(doc.textAnchors ?? []), anchor],
      };
    });
    return committed ? anchor : null;
  }

  /**
   * 현재 포커스된 텍스트 프레임 커서 위치에 상호 참조 필드를 삽입한다 (1 Undo 스냅샷).
   */
  insertCrossReference(params: {
    destinationType: CrossReferenceDestinationType;
    targetFrameId?: string;
    targetStoryId?: string;
    targetParagraphIndex?: number;
    targetAnchorId?: string;
    formatId: string;
    characterStyleName?: string;
    frameId?: string;
    offset?: number;
  }): CrossReferenceData | null {
    const frameId = params.frameId ?? this.focusedTextFrame?.id;
    if (!frameId) return null;
    const offset = params.offset ?? this._focusedController?.cursorOffset ?? 0;
    let created: CrossReferenceData | null = null;

    const committed = this._commitDocumentMutation((doc) => {
      const host = this._resolveLockupCommitHost();
      const draft: CrossReferenceData = {
        id: `xr-${genUUID()}`,
        destinationType: params.destinationType,
        ...(params.targetFrameId !== undefined && { targetFrameId: params.targetFrameId }),
        ...(params.targetStoryId !== undefined && { targetStoryId: params.targetStoryId }),
        ...(params.targetParagraphIndex !== undefined && { targetParagraphIndex: params.targetParagraphIndex }),
        ...(params.targetAnchorId !== undefined && { targetAnchorId: params.targetAnchorId }),
        formatId: params.formatId,
        ...(params.characterStyleName !== undefined && { characterStyleName: params.characterStyleName }),
        lastResolvedText: "",
      };
      const ev = evaluateCrossReference(doc, draft, host?.engine ?? undefined);
      const displayStr = ev.text.length > 0 ? ev.text : UNRESOLVED_CROSS_REFERENCE_TEXT;
      created = {
        ...draft,
        lastResolvedText: ev.text,
        ...(ev.target?.pageNumber !== undefined && { lastResolvedPage: ev.target.pageNumber }),
      };
      let withToken = doc;
      if (ev.runs.length > 1) {
        let curOffset = offset;
        for (const run of ev.runs) {
          withToken = this._insertInlineTokenInDocument(withToken, frameId, curOffset, 0, run.content, {
            crossReferenceId: created.id,
            ...(run.characterStyleName !== undefined
              ? { characterStyleName: run.characterStyleName }
              : params.characterStyleName !== undefined
                ? { characterStyleName: params.characterStyleName }
                : {}),
          });
          curOffset += run.content.length;
        }
      } else {
        const singleCharStyle = ev.runs[0]?.characterStyleName ?? params.characterStyleName;
        withToken = this._insertInlineTokenInDocument(doc, frameId, offset, 0, displayStr, {
          crossReferenceId: created.id,
          ...(singleCharStyle !== undefined && { characterStyleName: singleCharStyle }),
        });
      }
      return {
        ...withToken,
        crossReferences: [...(doc.crossReferences ?? []), created],
      };
    });

    return committed ? created : null;
  }

  /**
   * 문서 내 모든 상호 참조를 재평가·갱신한다 (1 Undo 스냅샷).
   */
  updateCrossReferences(): boolean {
    return this._commitDocumentMutation((doc) => {
      const host = this._resolveLockupCommitHost();
      const next = updateAllCrossReferencesPure(doc, host?.engine ?? undefined);
      return next === doc ? null : next;
    });
  }

  /**
   * 상호 참조를 일반 텍스트로 변환한다 (Convert to Text — 1 Undo 스냅샷).
   *
   * @param xrefId - 일반 텍스트로 변환할 상호 참조 ID
   * @returns 변환이 커밋되면 true, 대상이 없으면 false
   */
  convertCrossReferenceToText(xrefId: string): boolean {
    return this._commitDocumentMutation((doc) => {
      const res = convertCrossReferenceToTextInDocument(doc, xrefId);
      return res.changed ? res.doc : null;
    });
  }

  /**
   * 사용자 정의 상호 참조 형식을 추가 또는 수정한다 (1 Undo 스냅샷).
   */
  upsertCrossReferenceFormat(format: CrossReferenceFormatData): boolean {
    return this._commitDocumentMutation((doc) => {
      const existing = doc.crossReferenceFormats ?? [];
      const idx = existing.findIndex((f) => f.id === format.id);
      const nextFormats =
        idx >= 0
          ? existing.map((f, i) => (i === idx ? format : f))
          : [...existing, format];
      return { ...doc, crossReferenceFormats: nextFormats };
    });
  }

  /**
   * 사용자 정의 상호 참조 형식을 삭제한다 (1 Undo 스냅샷).
   */
  deleteCrossReferenceFormat(formatId: string): boolean {
    return this._commitDocumentMutation((doc) => {
      const existing = doc.crossReferenceFormats;
      if (!existing) return null;
      const filtered = existing.filter((f) => f.id !== formatId);
      if (filtered.length === existing.length) return null;
      const next = { ...doc };
      if (filtered.length > 0) next.crossReferenceFormats = filtered;
      else delete next.crossReferenceFormats;
      return next;
    });
  }

  /**
   * 문서 전체(story·페이지 프레임·표 셀·tableStories)의 인라인 콘텐츠에 항목 단위
   * 변이를 적용한다. `mapItem`이 `false`를 반환하면 해당 항목을 생략하고, 변이가
   * 없는 배열·스토리·프레임은 원본 참조를 그대로 유지한다 (무변경 byte-identical).
   */
  private _mapInlineItemsInDocument(
    doc: DocumentData,
    mapItem: (item: string | TextInlineData) => string | TextInlineData | false,
  ): DocumentData {
    const mapContent = (c: string | (string | TextInlineData)[] | undefined) => {
      if (!Array.isArray(c)) return c;
      let changed = false;
      const out: (string | TextInlineData)[] = [];
      for (const item of c) {
        const next = mapItem(item);
        if (next === false) {
          changed = true;
          continue;
        }
        if (next !== item) changed = true;
        out.push(next);
      }
      return changed ? out : c;
    };

    const nextStories = doc.stories?.map((s) => {
      if (!s.content) return s;
      const mapped = mapContent(s.content);
      return mapped === s.content ? s : { ...s, content: mapped };
    });

    const mapFrames = (frames: FrameData[]): FrameData[] =>
      frames.map((f) => {
        const ch = f.children;
        if (!ch) return f;
        if (Array.isArray(ch)) return { ...f, children: mapFrames(ch) };
        if (ch.type === "text-frame" && ch.content !== undefined) {
          const mapped = mapContent(ch.content);
          return mapped === ch.content ? f : { ...f, children: { ...ch, content: mapped } };
        }
        if (ch.type === "table") {
          const rows = ch.children ?? [];
          let tableChanged = false;
          const nextRows = rows.map((row) =>
            Array.isArray(row.children)
              ? {
                  ...row,
                  children: row.children.map((cell) =>
                    Array.isArray(cell.children)
                      ? { ...cell, children: mapFrames(cell.children) }
                      : cell,
                  ),
                }
              : row,
          );
          tableChanged = rows.some((row, i) => nextRows[i] !== row);
          return tableChanged ? { ...f, children: { ...ch, children: nextRows } as typeof ch } : f;
        }
        return f;
      });

    const nextPages = doc.pages?.map((p) =>
      Array.isArray(p.children) ? { ...p, children: mapFrames(p.children) } : p,
    );

    let tableStoriesChanged = false;
    const nextTableStories = doc.tableStories?.map((ts) => {
      const tbl = ts.table;
      if (!tbl || !Array.isArray(tbl.children)) return ts;
      let changed = false;
      const nextRows = tbl.children.map((row) =>
        Array.isArray(row.children)
          ? {
              ...row,
              children: row.children.map((cell) => {
                if (!Array.isArray(cell.children)) return cell;
                const mapped = mapFrames(cell.children);
                if (mapped === cell.children) return cell;
                changed = true;
                return { ...cell, children: mapped };
              }),
            }
          : row,
      );
      if (!changed && !tbl.children.some((row, i) => nextRows[i] !== row)) return ts;
      tableStoriesChanged = true;
      return { ...ts, table: { ...tbl, children: nextRows } };
    });

    const mapNotes = (notes: NoteItemData[] | undefined): NoteItemData[] | undefined =>
      notes?.map((note) => {
        const mapped = mapContent(note.content);
        return mapped === undefined || mapped === note.content ? note : { ...note, content: mapped };
      });
    const nextFootnotes = mapNotes(doc.footnotes);
    const nextEndnotes = mapNotes(doc.endnotes);

    const next: DocumentData = {
      ...doc,
      ...(nextStories !== undefined && { stories: nextStories }),
      ...(nextPages !== undefined && { pages: nextPages }),
      ...(nextFootnotes !== undefined && { footnotes: nextFootnotes }),
      ...(nextEndnotes !== undefined && { endnotes: nextEndnotes }),
    };
    if (tableStoriesChanged && nextTableStories !== undefined) {
      next.tableStories = nextTableStories;
    }
    return next;
  }

  /** `indexMarkerIds`에서 `dropIds`를 제거하되, 토큰이 비면 센티넬 항목을 통째로 생략한다. */
  private _dropIndexMarkerTokensInDocument(doc: DocumentData, dropIds: ReadonlySet<string>): DocumentData {
    return this._mapInlineItemsInDocument(doc, (item) => {
      if (typeof item === "string" || !item.indexMarkerIds) return item;
      const remaining = item.indexMarkerIds.filter((id) => !dropIds.has(id));
      if (remaining.length === item.indexMarkerIds.length) return item;
      if (remaining.length > 0) return { ...item, indexMarkerIds: remaining };
      if (item.textAnchorId !== undefined || item.content !== INLINE_MARKER_SENTINEL) {
        const { indexMarkerIds: _omit, ...rest } = item;
        return rest;
      }
      return false;
    });
  }

  /**
   * 상호 참조 인스턴스 및 본문 내 참조 토큰을 1 Undo 스냅샷으로 삭제한다.
   */
  deleteCrossReference(xrefId: string): boolean {
    return this._commitDocumentMutation((doc) => {
      const existing = doc.crossReferences;
      if (!existing) return null;
      const nextRefs = existing.filter((x) => x.id !== xrefId);
      if (nextRefs.length === existing.length) return null;
      const next = this._mapInlineItemsInDocument(doc, (item) =>
        typeof item === "string" || item.crossReferenceId !== xrefId ? item : false,
      );
      if (nextRefs.length > 0) next.crossReferences = nextRefs;
      else delete next.crossReferences;
      return next;
    });
  }

  /**
   * 텍스트 앵커를 레지스트리와 본문에서 제거한다 (1 Undo 스냅샷).
   *
   * InDesign 표준: 앵커 삭제 시 이를 가리키던 `crossReferences`는 유지(unresolved)한다.
   * `pruneOrphanedLongDocEntries`와 동일 계약이므로 추가 정리 금지.
   */
  deleteTextAnchor(anchorId: string): boolean {
    return this._commitDocumentMutation((doc) => {
      const existing = doc.textAnchors;
      if (!existing || !existing.some((a) => a.id === anchorId)) return null;

      const nextAnchors = (doc.textAnchors ?? []).filter((a) => a.id !== anchorId);
      const next = this._mapInlineItemsInDocument(doc, (item) => {
        if (typeof item === "string" || item.textAnchorId !== anchorId) return item;
        if (
          item.content !== INLINE_MARKER_SENTINEL ||
          item.indexMarkerIds !== undefined ||
          item.footnoteId !== undefined ||
          item.endnoteId !== undefined ||
          item.crossReferenceId !== undefined ||
          item.variable !== undefined
        ) {
          const { textAnchorId: _removed, ...rest } = item;
          return rest;
        }
        return false;
      });
      if (nextAnchors.length > 0) next.textAnchors = nextAnchors;
      else delete next.textAnchors;
      return next;
    });
  }

  /**
   * 자동 목차를 생성하거나 기존 목차 인스턴스를 제자리 갱신한다 (1 Undo 스냅샷).
   */
  protected _ensureStoryHasTextFrame(
    doc: DocumentData,
    storyId: string,
    preferPageIndex: "first" | "last",
    framePrefix: string,
  ): DocumentData {
    const story = doc.stories?.find((s) => s.id === storyId);
    if (!story || (story.textFrameIds?.length ?? 0) > 0) return doc;
    const pages = doc.pages ?? [];
    if (pages.length === 0) return doc;
    const pageIdx = preferPageIndex === "first" ? 0 : pages.length - 1;
    const targetPage = pages[pageIdx];
    if (targetPage === undefined) return doc;
    const tfId = `tf-${framePrefix}-${genUUID()}`;
    const frameId = `f-${framePrefix}-${genUUID()}`;
    const newFrame = buildAutoStoryFrame(targetPage, tfId, frameId);
    const nextPages = pages.map((p, i) =>
      i === pageIdx ? { ...p, children: [...(p.children ?? []), newFrame] } : p,
    );
    const nextStories = (doc.stories ?? []).map((s) =>
      s.id === storyId ? { ...s, textFrameIds: [tfId] } : s,
    );
    return { ...doc, pages: nextPages, stories: nextStories };
  }

  private _loadTocPlaceGun(tocStyleId: string, styleName?: string, tocStyle?: TocStyleDefinition): void {
    const alreadyLoaded = this.placeGunItems.some(
      (i) =>
        i.contentType === "story"
        && (i.content as StoryPlaceContent).role === "toc"
        && (i.content as TocStoryPlaceContent).tocStyleId === tocStyleId,
    );
    if (alreadyLoaded) return;
    this.loadPlaceGun([
      {
        contentType: "story",
        subType: "toc",
        title: `목차: ${styleName ?? tocStyleId}`,
        sourceId: tocStyleId,
        content: { role: "toc", tocStyleId, ...(tocStyle !== undefined && { tocStyle }) },
      },
    ]);
  }

  /**
   * 북 스코프 작업 결과 맵에서 현재 문서를 제외한 변경 문서를 콜백으로 통지한다.
   */
  private _notifyChangedBookDocuments(
    bookScope: BookDocumentScope,
    documents: ReadonlyMap<string, DocumentData>,
  ): void {
    const others = new Map<string, DocumentData>();
    for (const [id, next] of documents) {
      if (id === bookScope.documentId) continue;
      if (bookScope.docsById.get(id) !== next) others.set(id, next);
    }
    if (others.size > 0) bookScope.onOtherDocumentsChanged?.(others);
  }

  /**
   * 단일 문서 또는 북 스코프로 TOC를 생성·갱신한다.
   *
   * 북 스코프(`bookScope`)가 있으면 현재 문서를 `docsById`의 대상 문서 자리에 주입해
   * `generateOrUpdateBookToc`을 호출하고, 대상 외 변경 문서를 콜백으로 통지한다.
   */
  private _generateTocScoped(
    doc: DocumentData,
    tocStyleId: string,
    targetFrameId: string | undefined,
    engine: DocumentEngine | undefined,
    bookScope: BookDocumentScope | undefined,
  ): { doc: DocumentData; tocInstance: TocInstanceData; createdStory?: StoryData } | null {
    if (bookScope === undefined) {
      const res = generateOrUpdateToc(doc, tocStyleId, targetFrameId, engine);
      if (res === null) return null;
      return {
        doc: res.doc,
        tocInstance: res.tocInstance,
        ...(res.createdStory !== undefined && { createdStory: res.createdStory }),
      };
    }
    const docs = new Map<string, DocumentData>(bookScope.docsById);
    docs.set(bookScope.documentId, doc);
    const engines =
      engine !== undefined
        ? new Map<string, DocumentEngine>([[bookScope.documentId, engine]])
        : undefined;
    const res = generateOrUpdateBookToc(
      bookScope.book,
      docs,
      tocStyleId,
      bookScope.documentId,
      targetFrameId,
      engines,
    );
    if (res === null) return null;
    const nextDoc = res.documents.get(bookScope.documentId);
    if (nextDoc === undefined) return null;
    this._notifyChangedBookDocuments(bookScope, res.documents);
    return {
      doc: nextDoc,
      tocInstance: res.tocInstance,
      ...(res.createdStory !== undefined && { createdStory: res.createdStory }),
    };
  }

  /**
   * 단일 문서 또는 북 스코프로 색인 스토리를 생성·갱신한다.
   */
  private _generateIndexScoped(
    doc: DocumentData,
    options: IndexGenerateOptions,
    targetFrameId: string | undefined,
    engine: DocumentEngine | undefined,
    bookScope: BookDocumentScope | undefined,
  ): { doc: DocumentData; story: StoryData } | null {
    if (bookScope === undefined) {
      const res = generateOrUpdateIndex(doc, options, targetFrameId, engine);
      return { doc: res.doc, story: res.story };
    }
    const docs = new Map<string, DocumentData>(bookScope.docsById);
    docs.set(bookScope.documentId, doc);
    const engines =
      engine !== undefined
        ? new Map<string, DocumentEngine>([[bookScope.documentId, engine]])
        : undefined;
    const res = generateOrUpdateBookIndex(
      bookScope.book,
      docs,
      options,
      bookScope.documentId,
      targetFrameId,
      engines,
    );
    if (res === null) return null;
    const nextDoc = res.documents.get(bookScope.documentId);
    if (nextDoc === undefined) return null;
    this._notifyChangedBookDocuments(bookScope, res.documents);
    return { doc: nextDoc, story: res.story };
  }

  generateToc(tocStyleId: string, targetFrameId?: string, options?: TocGenerateOptions): TocInstanceData | null {
    const placement = options?.placement ?? "auto";
    const bookScope = options?.bookScope;
    const host = this._resolveLockupCommitHost();
    if (placement === "place-gun" && targetFrameId === undefined && host && bookScope === undefined) {
      const current = this._readFullDocument(host);
      if (current !== null && current !== undefined && needsTocPlacement(current, tocStyleId)) {
        const style = current.tocStyles?.find((s) => s.id === tocStyleId);
        this._loadTocPlaceGun(tocStyleId, style?.name);
        return null;
      }
    }

    let createdOrUpdated: TocInstanceData | null = null;
    const committed = this._commitDocumentMutation((doc) => {
      const host = this._resolveLockupCommitHost();
      const res = this._generateTocScoped(doc, tocStyleId, targetFrameId, host?.engine ?? undefined, bookScope);
      if (!res) return null;
      createdOrUpdated = res.tocInstance;
      return this._ensureStoryHasTextFrame(res.doc, res.tocInstance.storyId, "first", "toc");
    });
    return committed ? createdOrUpdated : null;
  }

  /**
   * 목차 스타일 upsert + 생성/갱신을 1 커밋(1 Undo)으로 수행한다.
   * `placement: "place-gun"`이고 대상 프레임이 없으면 스타일만 저장하고 Place Gun을 장전한다.
   */
  saveTocStyleAndGenerateToc(
    tocStyle: TocStyleDefinition,
    targetFrameId?: string,
    options?: TocGenerateOptions,
  ): TocInstanceData | null {
    const placement = options?.placement ?? "auto";
    const bookScope = options?.bookScope;
    const canonical = canonicalizeTocStyle(tocStyle);
    if (placement === "place-gun" && targetFrameId === undefined && bookScope === undefined) {
      const host = this._resolveLockupCommitHost();
      const current = host ? this._readFullDocument(host) : null;
      const willPlace =
        current !== null &&
        current !== undefined &&
        needsTocPlacement(
          { ...current, tocStyles: upsertTocStylePure(current.tocStyles ?? [], canonical) },
          canonical.id,
        );
      if (willPlace) {
        this._loadTocPlaceGun(canonical.id, canonical.name, canonical);
        return null;
      }
    }

    let createdOrUpdated: TocInstanceData | null = null;
    const committed = this._commitDocumentMutation((doc) => {
      const docWithStyle: DocumentData = { ...doc, tocStyles: upsertTocStylePure(doc.tocStyles ?? [], canonical) };
      const host = this._resolveLockupCommitHost();
      const res = this._generateTocScoped(
        docWithStyle,
        canonical.id,
        targetFrameId,
        host?.engine ?? undefined,
        bookScope,
      );
      if (res === null) return null;
      createdOrUpdated = res.tocInstance;
      const story = res.doc.stories?.find((s) => s.id === res.tocInstance.storyId);
      const hasFrame = story !== undefined ? (story.textFrameIds?.length ?? 0) > 0 : false;
      if (!hasFrame) {
        return this._ensureStoryHasTextFrame(res.doc, res.tocInstance.storyId, "first", "toc");
      }
      return res.doc;
    });
    return committed ? createdOrUpdated : null;
  }

  /**
   * 기존 목차 인스턴스(또는 문서 내 모든 목차)를 갱신한다 (1 Undo 스냅샷).
   */
  updateToc(tocStyleId?: string): boolean {
    return this._commitDocumentMutation((doc) => {
      const host = this._resolveLockupCommitHost();
      const ids = (doc.tocInstances ?? [])
        .filter((i) => tocStyleId === undefined || i.tocStyleId === tocStyleId)
        .map((i) => i.id);
      const res = refreshTocInstances(doc, ids, host?.engine ?? undefined);
      if (res === null) return null;
      let next = res.doc;
      const targetIdSet = new Set(ids);
      for (const inst of res.doc.tocInstances ?? []) {
        if (!targetIdSet.has(inst.id)) continue;
        const story = next.stories?.find((s) => s.id === inst.storyId);
        if (story !== undefined && (story.textFrameIds?.length ?? 0) === 0) {
          next = this._ensureStoryHasTextFrame(next, inst.storyId, "first", "toc");
        }
      }
      return next;
    });
  }

  /**
   * 목차 스타일 정의를 추가하거나 수정한다 (1 Undo 스냅샷).
   */
  upsertTocStyle(tocStyle: TocStyleDefinition): boolean {
    return this._commitDocumentMutation((doc) => {
      const canonical = canonicalizeTocStyle(tocStyle);
      return { ...doc, tocStyles: upsertTocStylePure(doc.tocStyles ?? [], canonical) };
    });
  }

  /**
   * 목차 스타일이 Place Gun 배치를 필요로 하는지(미배치이거나 replaceExisting=false) 판정한다.
   */
  needsTocPlacement(tocStyleId: string): boolean {
    const host = this._resolveLockupCommitHost();
    const doc = host ? this._readFullDocument(host) : null;
    if (doc === null || doc === undefined) return false;
    return needsTocPlacement(doc, tocStyleId);
  }

  private _placeDerivedStory(
    plan: PlaceGunTocStoryPlan,
    prefix: "toc" | "index",
    shouldCreateFrame: (doc: DocumentData) => boolean,
    applyStory: (
      doc: DocumentData,
      targetFrameId: string | undefined,
      engine: DocumentEngine | undefined,
    ) => DocumentData | null,
  ): { committed: boolean; createdFrameIds: string[] } {
    const created: string[] = [];
    const committed = this._commitDocumentMutation((doc) => {
      const host = this._resolveLockupCommitHost();
      let working = doc;
      let targetFrameId: string | undefined;
      if (plan.mode === "story-bind") {
        targetFrameId = plan.textFrame.id;
      } else if (!shouldCreateFrame(working)) {
        targetFrameId = undefined;
      } else {
        const containerId = plan.container.id;
        const targetPage = (working.pages ?? []).find((p) => p.id === containerId);
        if (targetPage === undefined) return null;
        const tfId = `tf-${prefix}-${genUUID()}`;
        const frameId = `f-${prefix}-${genUUID()}`;
        const newFrame =
          plan.pointMm === undefined
            ? buildAutoStoryFrame(targetPage, tfId, frameId)
            : buildTocStoryFrameAtPoint(targetPage, tfId, frameId, plan.pointMm);
        working = {
          ...working,
          pages: (working.pages ?? []).map((p) =>
            p.id === containerId ? { ...p, children: [...(p.children ?? []), newFrame] } : p,
          ),
        };
        targetFrameId = tfId;
        created.push(frameId);
      }
      return applyStory(working, targetFrameId, host?.engine ?? undefined);
    });
    return { committed, createdFrameIds: committed ? created : [] };
  }

  /**
   * Place Gun `story` 목차 항목 배치: 1 커밋 = 1 Undo.
   */
  _placeTocStory(
    plan: PlaceGunTocStoryPlan,
    content: TocStoryPlaceContent,
  ): { committed: boolean; createdFrameIds: string[] } {
    const withPendingStyle = (doc: DocumentData): DocumentData =>
      content.tocStyle !== undefined
        ? { ...doc, tocStyles: upsertTocStylePure(doc.tocStyles ?? [], canonicalizeTocStyle(content.tocStyle)) }
        : doc;
    return this._placeDerivedStory(
      plan,
      "toc",
      (doc) => needsTocPlacement(withPendingStyle(doc), content.tocStyleId),
      (doc, targetFrameId, engine) => {
        const res = generateOrUpdateToc(withPendingStyle(doc), content.tocStyleId, targetFrameId, engine);
        return res === null ? null : res.doc;
      },
    );
  }

  /**
   * Place Gun `story` 색인 항목 배치: 1 커밋 = 1 Undo.
   */
  _placeIndexStory(
    plan: PlaceGunTocStoryPlan,
    content: IndexStoryPlaceContent,
  ): { committed: boolean; createdFrameIds: string[] } {
    return this._placeDerivedStory(
      plan,
      "index",
      (doc) => needsIndexPlacement(doc, content.options),
      (doc, targetFrameId, engine) => generateOrUpdateIndex(doc, content.options, targetFrameId, engine).doc,
    );
  }

  /**
   * 목차 스타일 정의를 삭제한다 (1 Undo 스냅샷).
   */
  deleteTocStyle(tocStyleId: string): boolean {
    return this._commitDocumentMutation((doc) => {
      const existing = doc.tocStyles;
      if (!existing) return null;
      const filtered = existing.filter((s) => s.id !== tocStyleId);
      if (filtered.length === existing.length) return null;
      const next = { ...doc };
      if (filtered.length > 0) next.tocStyles = filtered;
      else delete next.tocStyles;
      return next;
    });
  }

  /**
   * 색인 토픽을 추가하거나 수정한다 (1 Undo 스냅샷).
   */
  upsertIndexTopic(topic: IndexTopicData): boolean {
    return this._commitDocumentMutation((doc) => {
      const existing = doc.indexTopics ?? [];
      const idx = existing.findIndex((t) => t.id === topic.id);
      const nextTopics =
        idx >= 0 ? existing.map((t, i) => (i === idx ? topic : t)) : [...existing, topic];
      return { ...doc, indexTopics: nextTopics };
    });
  }

  /**
   * 현재 포커스된 텍스트 프레임 커서 위치에 색인 마커(`\uFFFC`)를 삽입한다 (1 Undo 스냅샷).
   */
  insertIndexMarker(params: {
    topicId: string;
    pageRangeType?: IndexPageRangeType;
    pageRangeStyleName?: string;
    pageRangeCount?: number;
    numberStyleOverride?: string;
    frameId?: string;
    offset?: number;
  }): IndexMarkerData | null {
    const frameId = params.frameId ?? this.focusedTextFrame?.id;
    if (!frameId) return null;
    const offset = params.offset ?? this._focusedController?.cursorOffset ?? 0;
    const marker: IndexMarkerData = {
      id: `im-${genUUID()}`,
      topicId: params.topicId,
      pageRangeType: params.pageRangeType ?? "currentPage",
      ...(params.pageRangeStyleName !== undefined && { pageRangeStyleName: params.pageRangeStyleName }),
      ...(params.pageRangeCount !== undefined && { pageRangeCount: params.pageRangeCount }),
      ...(params.numberStyleOverride !== undefined && { numberStyleOverride: params.numberStyleOverride }),
    };
    const committed = this._commitDocumentMutation((doc) => {
      const withToken = this._insertInlineTokenInDocument(doc, frameId, offset, 0, INLINE_MARKER_SENTINEL, {
        indexMarkerIds: [marker.id],
      });
      return {
        ...withToken,
        indexMarkers: [...(doc.indexMarkers ?? []), marker],
      };
    });
    return committed ? marker : null;
  }

  /**
   * 색인 마커 속성을 갱신한다 (1 Undo 스냅샷).
   */
  updateIndexMarker(marker: IndexMarkerData): boolean {
    return this._commitDocumentMutation((doc) => {
      const existing = doc.indexMarkers;
      if (!existing) return null;
      const idx = existing.findIndex((m) => m.id === marker.id);
      if (idx < 0) return null;
      const nextMarkers = existing.map((m, i) => (i === idx ? marker : m));
      return { ...doc, indexMarkers: nextMarkers };
    });
  }

  /**
   * 색인 마커를 레지스트리와 본문에서 제거한다 (1 Undo 스냅샷).
   */
  deleteIndexMarker(markerId: string): boolean {
    return this._commitDocumentMutation((doc) => {
      const existing = doc.indexMarkers;
      if (!existing) return null;
      const nextMarkers = existing.filter((m) => m.id !== markerId);
      if (nextMarkers.length === existing.length) return null;
      const dropIds = new Set<string>([markerId]);
      const next = this._dropIndexMarkerTokensInDocument(doc, dropIds);
      if (nextMarkers.length > 0) next.indexMarkers = nextMarkers;
      else delete next.indexMarkers;
      return next;
    });
  }

  /**
   * 특정 색인 토픽에 연결된 모든 색인 마커를 1 Undo 스냅샷으로 일괄 삭제한다.
   */
  deleteIndexMarkersForTopic(topicId: string): boolean {
    return this._commitDocumentMutation((doc) => {
      const existing = doc.indexMarkers;
      if (!existing) return null;
      const dropIds = new Set(existing.filter((m) => m.topicId === topicId).map((m) => m.id));
      if (dropIds.size === 0) return null;
      const nextMarkers = existing.filter((m) => !dropIds.has(m.id));
      const next = this._dropIndexMarkerTokensInDocument(doc, dropIds);
      if (nextMarkers.length > 0) next.indexMarkers = nextMarkers;
      else delete next.indexMarkers;
      return next;
    });
  }

  /**
   * 색인 스토리(`role: 'index'`)를 생성하거나 제자리 갱신한다 (1 Undo 스냅샷).
   * `placement: "place-gun"`이고 대상 프레임이 없으며 신규 색인이 필요하면 Place Gun을 장전하고 `null`을 반환한다.
   */
  generateIndex(
    options: IndexGenerateOptions,
    targetFrameId?: string,
    generateOptions?: IndexGenerateCallOptions,
  ): StoryData | null {
    const placement = generateOptions?.placement ?? "auto";
    const bookScope = generateOptions?.bookScope;
    const host = this._resolveLockupCommitHost();
    if (placement === "place-gun" && targetFrameId === undefined && host && bookScope === undefined) {
      const current = this._readFullDocument(host);
      if (current !== null && current !== undefined && needsIndexPlacement(current, options)) {
        const nextItem: PlaceGunItem = {
          contentType: "story",
          subType: "index",
          title: `색인: ${options.title}`,
          sourceId: `index:${options.title}`,
          content: { role: "index", options },
        };
        const existingIdx = this.placeGunItems.findIndex(
          (i) => i.contentType === "story" && (i.content as StoryPlaceContent).role === "index",
        );
        if (existingIdx >= 0) {
          this.loadPlaceGun(
            this.placeGunItems.map((item, idx) => (idx === existingIdx ? nextItem : item)),
          );
        } else {
          this.loadPlaceGun([nextItem]);
        }
        return null;
      }
    }

    let generatedStory: StoryData | null = null;
    const committed = this._commitDocumentMutation((doc) => {
      const host = this._resolveLockupCommitHost();
      const res = this._generateIndexScoped(
        doc,
        options,
        targetFrameId,
        host?.engine ?? undefined,
        bookScope,
      );
      if (res === null) return null;
      generatedStory = res.story;
      return res.story.id
        ? this._ensureStoryHasTextFrame(res.doc, res.story.id, "last", "index")
        : res.doc;
    });
    return committed ? generatedStory : null;
  }

  /**
   * 색인 스토리가 Place Gun 배치를 필요로 하는지(신규 생성 여부) 판정한다.
   */
  needsIndexPlacement(options: IndexGenerateOptions): boolean {
    const host = this._resolveLockupCommitHost();
    const doc = host ? this._readFullDocument(host) : null;
    if (doc === null || doc === undefined) return false;
    return needsIndexPlacement(doc, options);
  }

  /**
   * 색인 마커의 본문 위치로 포커스를 이동하고 화면 밖이면 스크롤한다.
   */
  goToIndexMarker(markerId: string): boolean {
    const host = this._resolveLockupCommitHost();
    if (host === null) return false;
    const doc = this._readFullDocument(host);
    if (doc === null) return false;
    const loc = resolveIndexMarkerLocation(doc, markerId);
    if (loc === undefined) return false;
    return this._focusBodyLocation(loc);
  }

  /**
   * 라이브 `DocumentEngine`을 반영해 마커별 유효 페이지 번호 텍스트("N" 또는 "N–M")를 계산한다.
   */
  resolveIndexMarkerPageTexts(doc?: DocumentData): Map<string, string> {
    const host = this._resolveLockupCommitHost();
    const targetDoc = doc ?? (host ? this._readFullDocument(host) : null);
    if (targetDoc === null) return new Map();
    return resolveIndexMarkerPageTexts(targetDoc, host?.engine ?? undefined);
  }

  /**
   * 라이브 `DocumentEngine`을 반영해 문서 내 모든 색인 마커의 상태(`HL`/`PN`/`PB`/`master`/`missing`/`ok`)를 일괄 판정한다.
   */
  resolveIndexMarkerStatuses(doc?: DocumentData): Map<string, IndexMarkerStatus> {
    const host = this._resolveLockupCommitHost();
    const targetDoc = doc ?? (host ? this._readFullDocument(host) : null);
    if (targetDoc === null) return new Map();
    return resolveIndexMarkerStatuses(targetDoc, host?.engine ?? undefined);
  }

  /**
   * 색인 토픽과 그 마커·본문 토큰·이 토픽을 가리키는 상호참조를 1 Undo 스냅샷으로 삭제한다.
   */
  deleteIndexTopic(topicId: string): boolean {
    return this._commitDocumentMutation((doc) => {
      const existing = doc.indexTopics;
      if (!existing || !existing.some((t) => t.id === topicId)) return null;

      const dropIds = new Set(
        (doc.indexMarkers ?? []).filter((m) => m.topicId === topicId).map((m) => m.id),
      );
      const nextMarkers = (doc.indexMarkers ?? []).filter((m) => !dropIds.has(m.id));

      let next: DocumentData = { ...doc };
      if (dropIds.size > 0) {
        next = this._dropIndexMarkerTokensInDocument(next, dropIds);
      }

      const nextTopics = existing
        .filter((t) => t.id !== topicId)
        .map((t) => {
          if (t.crossRefs === undefined) return t;
          const filtered = t.crossRefs.filter((cr) => cr.targetTopicId !== topicId);
          if (filtered.length === t.crossRefs.length) return t;
          if (filtered.length === 0) {
            const { crossRefs: _omit, ...rest } = t;
            return rest;
          }
          return { ...t, crossRefs: filtered };
        });

      if (nextTopics.length > 0) next.indexTopics = nextTopics;
      else delete next.indexTopics;
      if (nextMarkers.length > 0) next.indexMarkers = nextMarkers;
      else delete next.indexMarkers;
      return next;
    });
  }

  /**
   * 색인 토픽을 복제한다 (새 id, 동일 levels·sortBy·crossRefs). 1 Undo 스냅샷.
   */
  duplicateIndexTopic(topicId: string): IndexTopicData | null {
    let duplicated: IndexTopicData | null = null;
    const committed = this._commitDocumentMutation((doc) => {
      const existing = doc.indexTopics;
      if (!existing) return null;
      const source = existing.find((t) => t.id === topicId);
      if (!source) return null;
      const copy: IndexTopicData = {
        ...source,
        id: `it-${genUUID()}`,
        levels: [...source.levels] as [string, string?, string?, string?],
        ...(source.sortBy !== undefined && { sortBy: [...source.sortBy] as [string?, string?, string?, string?] }),
        ...(source.crossRefs !== undefined && { crossRefs: source.crossRefs.map((cr) => ({ ...cr })) }),
      };
      duplicated = copy;
      return { ...doc, indexTopics: [...existing, copy] };
    });
    return committed ? duplicated : null;
  }

  /**
   * 본문 참조·상호참조가 전혀 없는 미사용 색인 토픽을 제거한다 (1 Undo 스냅샷).
   */
  removeUnusedIndexTopics(): boolean {
    return this._commitDocumentMutation((doc) => {
      const existing = doc.indexTopics;
      if (!existing) return null;

      const referencedTopicIds = new Set<string>();
      for (const m of doc.indexMarkers ?? []) referencedTopicIds.add(m.topicId);
      for (const t of existing) {
        if (t.crossRefs !== undefined && t.crossRefs.length > 0) {
          referencedTopicIds.add(t.id);
          for (const cr of t.crossRefs) referencedTopicIds.add(cr.targetTopicId);
        }
      }

      const nextTopics = existing.filter((t) => referencedTopicIds.has(t.id));
      if (nextTopics.length === existing.length) return null;
      if (nextTopics.length > 0) return { ...doc, indexTopics: nextTopics };
      const next: DocumentData = { ...doc };
      delete next.indexTopics;
      return next;
    });
  }

  /**
   * 색인 한글 정렬 모드를 설정한다 (1 Undo 스냅샷). 기본값 'consonant'는 omit-when-default로 키를 생략한다.
   */
  setIndexSortMode(mode: IndexKoreanSortMode): boolean {
    return this._commitDocumentMutation((doc) => {
      if ((doc.indexSortMode ?? "consonant") === mode) return null;
      const next: DocumentData = { ...doc };
      if (mode === "consonant") delete next.indexSortMode;
      else next.indexSortMode = mode;
      return next;
    });
  }

  /**
   * 색인 토픽에 대문자화(첫 영문자)를 범위별로 적용한다 (1 Undo 스냅샷).
   */
  capitalizeIndexTopics(scope: IndexCapitalizeScope, topicId?: string): boolean {
    return this._commitDocumentMutation((doc) => {
      const existing = doc.indexTopics;
      if (!existing || existing.length === 0) return null;
      const nextTopics = capitalizeIndexTopicLevels(existing, scope, topicId);
      const changed = nextTopics.some((nt, i) => {
        const prev = existing[i];
        if (prev === undefined) return true;
        const levelsChanged = nt.levels.some((lv, li) => lv !== prev.levels[li]);
        const sortChanged =
          (nt.sortBy?.some((s, si) => s !== prev.sortBy?.[si]) ?? false) ||
          (prev.sortBy !== undefined && nt.sortBy === undefined);
        return levelsChanged || sortChanged;
      });
      if (!changed) return null;
      return { ...doc, indexTopics: nextTopics };
    });
  }

  /**
   * 가져온 색인 토픽 목록을 병합한다 (1 Undo 스냅샷). 동일 `levels` 토픽은 재사용한다.
   */
  importIndexTopics(imported: IndexTopicData[]): boolean {
    return this._commitDocumentMutation((doc) => {
      if (imported.length === 0) return null;
      const res = mergeIndexTopics(doc, imported);
      return res.added > 0 ? res.doc : null;
    });
  }

  /**
   * 본문에서 선택 텍스트의 모든 출현에 동일 토픽 마커를 1 커밋으로 삽입한다.
   * 동일 프레임/스토리 내 뒤쪽 오프셋부터 역순 삽입해 오프셋 밀림을 방지한다.
   */
  addIndexMarkersForAllOccurrences(
    topicId: string,
    searchText: string,
    options: { wholeWord?: boolean; caseSensitive?: boolean } = {},
  ): number {
    const host = this._resolveLockupCommitHost();
    if (host === null) return 0;
    const doc = this._readFullDocument(host);
    if (doc === null) return 0;
    const occurrences = findIndexOccurrences(doc, searchText, options);
    if (occurrences.length === 0) return 0;

    // 뒤쪽 오프셋부터 삽입해 앞쪽 마커 삽입으로 인한 +1 오프셋 밀림을 방지한다.
    const sortedDescending = [...occurrences].sort((a, b) => b.offset - a.offset);
    let created = 0;
    this._commitDocumentMutation((d) => {
      let next = d;
      const addedMarkers: IndexMarkerData[] = [];
      for (const occ of sortedDescending) {
        const marker: IndexMarkerData = {
          id: `im-${genUUID()}`,
          topicId,
          pageRangeType: "currentPage",
        };
        next = this._insertInlineTokenInDocument(next, occ.frameId, occ.offset, 0, INLINE_MARKER_SENTINEL, {
          indexMarkerIds: [marker.id],
        });
        addedMarkers.push(marker);
        created++;
      }
      return { ...next, indexMarkers: [...(next.indexMarkers ?? []), ...addedMarkers] };
    });
    return created;
  }

  /**
   * 색인 토픽 업서트와 선택 텍스트 모든 출현 마커 삽입을 1 Undo 스냅샷으로 원자 실행한다.
   */
  upsertIndexTopicAndInsertMarkersForAllOccurrences(
    topic: IndexTopicData,
    searchText: string,
    options: { wholeWord?: boolean; caseSensitive?: boolean } = {},
  ): number {
    const host = this._resolveLockupCommitHost();
    if (host === null) return 0;
    const doc = this._readFullDocument(host);
    if (doc === null) return 0;
    const occurrences = findIndexOccurrences(doc, searchText, options);
    if (occurrences.length === 0) return 0;

    const sortedDescending = [...occurrences].sort((a, b) => b.offset - a.offset);
    let created = 0;
    this._commitDocumentMutation((d) => {
      const existing = d.indexTopics ?? [];
      const idx = existing.findIndex((t) => t.id === topic.id);
      const nextTopics =
        idx >= 0 ? existing.map((t, i) => (i === idx ? topic : t)) : [...existing, topic];
      let next: DocumentData = { ...d, indexTopics: nextTopics };
      const addedMarkers: IndexMarkerData[] = [];
      for (const occ of sortedDescending) {
        const marker: IndexMarkerData = {
          id: `im-${genUUID()}`,
          topicId: topic.id,
          pageRangeType: "currentPage",
        };
        next = this._insertInlineTokenInDocument(next, occ.frameId, occ.offset, 0, INLINE_MARKER_SENTINEL, {
          indexMarkerIds: [marker.id],
        });
        addedMarkers.push(marker);
        created++;
      }
      return { ...next, indexMarkers: [...(next.indexMarkers ?? []), ...addedMarkers] };
    });
    return created;
  }

  /**
   * 현재 포커스된 텍스트 프레임 커서 위치에 각주 참조 토큰과 각주 본문을 삽입한다 (1 Undo 스냅샷).
   */
  insertFootnote(
    content: string | (string | TextInlineData)[] = "",
    target?: { frameId: string; offset: number },
  ): NoteItemData | null {
    const frameId = target?.frameId ?? this.focusedTextFrame?.id;
    if (!frameId) return null;
    const offset = target?.offset ?? this._focusedController?.cursorOffset ?? 0;
    const item: NoteItemData = { id: `fn-${genUUID()}`, content };

    const committed = this._commitDocumentMutation((doc) => {
      const withPlaceholder = this._insertInlineTokenInDocument(doc, frameId, offset, 0, "*", {
        footnoteId: item.id,
      });
      const withNote: DocumentData = {
        ...withPlaceholder,
        footnotes: [...(doc.footnotes ?? []), item],
      };
      return this._renumberAllNoteTokens(withNote);
    });

    return committed ? item : null;
  }

  /**
   * 현재 포커스된 텍스트 프레임 커서 위치에 미주 참조 토큰과 미주 본문을 삽입한다 (1 Undo 스냅샷).
   */
  insertEndnote(
    content: string | (string | TextInlineData)[] = "",
    target?: { frameId: string; offset: number },
  ): NoteItemData | null {
    const frameId = target?.frameId ?? this.focusedTextFrame?.id;
    if (!frameId) return null;
    const offset = target?.offset ?? this._focusedController?.cursorOffset ?? 0;
    const item: NoteItemData = { id: `en-${genUUID()}`, content };

    const committed = this._commitDocumentMutation((doc) => {
      const withPlaceholder = this._insertInlineTokenInDocument(doc, frameId, offset, 0, "*", {
        endnoteId: item.id,
      });
      const withNote: DocumentData = {
        ...withPlaceholder,
        endnotes: [...(doc.endnotes ?? []), item],
      };
      const updated = this._renumberAllNoteTokens(withNote);
      return this._ensureEndnoteStoriesHaveTextFrames(syncEndnoteStories(updated, this._storyEngine));
    });

    return committed ? item : null;
  }

  /**
   * 각주 본문 내용을 수정한다 (A-1 엔진 기록 단일 경로 — 문서 재주입 없음).
   * `paragraphs`가 전달되고 현재 노트의 `paragraphs`와 참조가 다를 때만 함께 반영한다
   * (전달 없으면 기존 참조 유지 — omit-when-unchanged). 기록·소유 체인 재배치는
   * `DocumentEngine.updateFootnoteBody`가 동기 완결하므로 반환 직후 `extractData`
   * 읽기 계약이 유효하다. 성공 시 본문과 같은 `textChange`를 발행해 호스트의 기존
   * 디바운스 경로(데이터 동기화·undo 스냅샷)가 처리한다 — 노트 전용 동기화 분기는 없다.
   */
  updateFootnoteContent(
    footnoteId: string,
    content: string | (string | TextInlineData)[],
    paragraphs?: ParagraphBlockStyle[],
    notify = true,
  ): boolean {
    const engine = this._storyEngine;
    if (engine === undefined) return false;
    const committed = engine.updateFootnoteBody(footnoteId, content, paragraphs);
    if (!committed) return false;
    this._rerenderNoteChainHosts(footnoteId);
    this._noteEditSession?.resync();
    if (notify) this._dispatch('textChange', null, undefined, undefined, { footnoteId });
    return true;
  }

  /**
   * 각주 본문 변경의 소유 체인 호스트(텍스트 프레임·표)를 재렌더한다 — 이전의
   * `host.data` 전체 재주입 대신 체인 한정 렌더(키 입력 비용 = 소유 체인)다.
   * 엔진 커밋이 동기 완결된 직후 호출되므로 재렌더는 신선한 배치를 소비하고,
   * 세션 호스트 프레임의 렌더 훅(`noteEditSession.resync`)이 오버레이를 재배치한다.
   */
  private _rerenderNoteChainHosts(footnoteId: string): void {
    for (const entry of this._resolveNoteChainEntries(footnoteId)) {
      const host = entry.frameElement;
      if (host === null) continue;
      if (entry.channel === 'stream') {
        // 표 호스트 — 조각 스트림 하단 밴드는 표 렌더 파이프라인이 소유한다.
        void host.render();
      } else if (host instanceof LayoutTextFrameElement) {
        host.scheduleRender();
      }
    }
  }

  /**
   * 각주 본문 인컨텍스트 편집 포커스를 부여한다 (본문 텍스트 편집과 상호 배타).
   *
   * 블록 클릭 경로는 `hostElement`를 전달해 편집 세션(커밋 DOM)을 그 프레임에
   * 개시한다 — 세션은 매니저가 단일 소유하며 커서가 다른 커버리지(컬럼/프레임
   * 체인 이월 블록)로 넘어가면 컨트롤러가 재호스트한다. hostElement 없이의
   * 포커스는 상태만 갱신한다 (커밋 DOM 개입 없음).
   */
  focusNote(
    footnoteId: string,
    noteOffset: number,
    hostElement?: NoteEditHost,
    options?: { selection?: NoteSelectionRange | null; bias?: CursorBias },
  ): void {
    this._flushProgressiveDisplay();
    // focusTextFrame과 동일하게 비편집 모드 진입도 텍스트 편집 모드를 자동 활성화한다.
    if (!this._textEditMode) this.textEditMode = true;
    if (this._focusedController !== null) this.blurTextFrame();
    const clamped = Math.max(0, noteOffset);
    const note = this.readFootnote(footnoteId);
    const noteRunMap = note !== undefined ? runMapFromContent(note.content) : null;
    const snappedOffset = noteRunMap !== null
      ? snapOffsetOutsideAtomicToken(noteRunMap, clamped, 'nearest')
      : clamped;
    const rawSelection = options?.selection ?? null;
    const snappedSelection = rawSelection !== null && noteRunMap !== null
      ? expandRangeOutsideAtomicTokens(noteRunMap, rawSelection.start, rawSelection.end)
      : rawSelection;
    const next: FocusedNoteState = {
      footnoteId,
      noteOffset: snappedOffset,
      bias: options?.bias ?? 'start',
      selection: snappedSelection,
    };
    const prev = this._focusedNote;
    this._focusedNote = next;
    if (prev?.footnoteId !== next.footnoteId || prev?.noteOffset !== next.noteOffset) {
      this._notePending.setPendingNextStyle(undefined);
    }
    if (prev?.footnoteId !== next.footnoteId) {
      this._notePending.resetLastStyleSnapshot();
      this._dispatchNoteFocus(footnoteId);
    }
    this._notifyNoteStyleChange();
    if (hostElement !== undefined && hostElement.isConnected) {
      this._selectFrameForNoteHost(hostElement);
      this._ensureNoteEditSession(footnoteId, hostElement);
    }
  }

  /** 노트 편집 세션을 보장하고 커밋 DOM을 호스트 요소에 개시한다. */
  private _ensureNoteEditSession(footnoteId: string, hostElement: NoteEditHost): void {
    if (this._noteEditSession !== null && this._noteEditSession.footnoteId !== footnoteId) {
      this._destroyNoteEditSession();
    }
    if (this._noteEditSession === null) {
      this._noteEditSession = new NoteTextController(this, footnoteId);
    }
    // 동일 호스트·동일 노트 재진입(블록 클릭 재초점)도 mountIn으로 돌려
    // textarea 커서를 클릭 오프셋에 정렬하고 소유 커버리지 블록 위로 재배치한다.
    this._noteEditSession.mountIn(hostElement);
  }

  /** 현재 노트 편집 세션 (커밋 DOM 단일 소유). 편집 중이 아니면 `null`. */
  get noteEditSession(): NoteTextController | null {
    return this._noteEditSession;
  }

  /** 각주 본문 편집 세션의 커서·선택을 갱신한다 (이벤트 발행 없이). */
  moveNoteCaret(noteOffset: number, selection?: NoteSelectionRange | null, bias: 'start' | 'end' = 'start'): void {
    if (this._focusedNote === null) return;
    this._focusedNote = {
      footnoteId: this._focusedNote.footnoteId,
      noteOffset: Math.max(0, noteOffset),
      bias,
      selection: selection ?? null,
    };
  }

  /**
   * 현재 문서의 각주 ID 목록을 읽기 순서대로 수집한다.
   */
  private _collectOrderedFootnoteIds(): string[] {
    if (this._storyEngine !== undefined) {
      return this._storyEngine.getFootnoteIdsInReadingOrder();
    }
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const el of queryAllAcrossLightAndShadow(this._pageEl, 'x-layout-text-frame, x-layout-table')) {
      if (el instanceof LayoutTextFrameElement && el.engine !== undefined) {
        for (const area of el.engine.footnoteAreaResults) {
          for (const blk of area.blocks) {
            if (!seen.has(blk.footnoteId)) {
              seen.add(blk.footnoteId);
              ids.push(blk.footnoteId);
            }
          }
        }
      } else if ('engine' in el && el.engine instanceof TableEngine) {
        const tArea = el.engine.tableFootnoteArea;
        if (tArea !== undefined) {
          for (const blk of tArea.result.blocks) {
            if (!seen.has(blk.footnoteId)) {
              seen.add(blk.footnoteId);
              ids.push(blk.footnoteId);
            }
          }
        }
      }
    }
    return ids;
  }

  /**
   * 각주 영역 편집 중 화살표 키가 현재 각주 항목의 시작/끝 경계를 넘을 때
   * 인접한 이전(-1) 또는 다음(1) 각주 항목으로 포커스와 커서를 이관한다.
   *
   * @param footnoteId - 현재 포커스된 각주 ID
   * @param direction - `-1`(이전 각주 끝) 또는 `1`(다음 각주 시작)
   * @returns 인접 각주로 이동했으면 `true`, 문서의 첫/마지막 각주 경계면 `false`
   */
  navigateToAdjacentFootnote(footnoteId: string, direction: -1 | 1): boolean {
    const orderedIds = this._collectOrderedFootnoteIds();
    const curIdx = orderedIds.indexOf(footnoteId);
    if (curIdx === -1) return false;
    const targetId = orderedIds[curIdx + direction];
    if (targetId === undefined) return false;
    const targetNote = this.readFootnote(targetId);
    if (targetNote === undefined) return false;

    let entries = this._resolveNoteChainEntries(targetId);
    if (entries.length === 0) return false;
    const targetEntry = direction < 0 ? entries[entries.length - 1] : entries[0];
    if (targetEntry === undefined) return false;
    let host: NoteEditHost | null = targetEntry.frameElement;
    if (host === null) {
      this._pageEl.ensureTextFrameMounted?.(targetEntry.frameId);
      entries = this._resolveNoteChainEntries(targetId);
      const refreshed = direction < 0 ? entries[entries.length - 1] : entries[0];
      host = refreshed?.frameElement ?? null;
    }
    if (host === null || !host.isConnected) return false;

    const targetLen = inlineToPlain(targetNote.content).text.length;
    const targetOffset = direction < 0 ? targetLen : 0;
    this.focusNote(targetId, targetOffset, host);
    if (direction < 0 && targetLen > 0) {
      this.moveNoteCaret(targetLen, null, 'end');
      this._noteEditSession?.mountIn(host);
    }
    this._notifyNoteCursorMove(targetId);
    return true;
  }

  /** 각주 본문 편집 포커스를 해제한다. */
  blurNote(): void {
    if (this._focusedNote === null) return;
    const hostParent = this._noteEditSession?.hostFrame?.parentElement;
    if (hostParent instanceof LayoutFrameElement) {
      hostParent.removeAttribute('text-focused');
    }
    // 조합 중 blurNote() 호출 시 destroy() 내부의 finalizeOnBlur → setNoteBodyText가
    // 유효한 _focusedNote를 읽을 수 있도록 세션 해체를 _focusedNote 초기화보다 먼저 실행한다.
    // 재진입 방지를 위해 _noteEditSession 참조를 먼저 비운 뒤 destroy()를 호출한다.
    this._destroyNoteEditSession();
    this._focusedNote = null;
    this._notePending.setPendingNextStyle(undefined);
    this._notePending.resetLastStyleSnapshot();
    this._dispatchNoteFocus(null);
  }

  private _destroyNoteEditSession(): void {
    const session = this._noteEditSession;
    this._noteEditSession = null;
    session?.destroy();
  }

  /** 현재 각주 본문 편집 포커스 상태. 편집 중이 아니면 `null`. */
  get focusedNote(): FocusedNoteState | null {
    return this._focusedNote;
  }

  /** 각주 영역(밴드)의 편집 세션을 프로그램적으로 개시한다 (호스트 요소 해석 포함). */
  focusNoteInArea(footnoteId: string, noteOffset = 0): boolean {
    this.focusNote(footnoteId, noteOffset, undefined);
    this._materializeOwnedNoteFrame(footnoteId);
    const coverages = this.getNoteBlockCoverages(footnoteId);
    const spans = coverages.map((c) => ({ host: c, start: c.start, end: c.end }));
    const owned = findOwningHost(spans, noteOffset)?.host ?? null;
    if (owned === null) return false;
    this._selectFrameForNoteHost(owned.frameElement);
    this._ensureNoteEditSession(footnoteId, owned.frameElement);
    owned.frameElement.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    return true;
  }

  /** 대상 위치(스토리/프레임 + 평문 오프셋)의 소유 프레임으로 포커스를 이관하고 화면 밖이면 스크롤한다. */
  private _focusBodyLocation(loc: { storyId?: string; frameId?: string; storyOffset: number }): boolean {
    const host = this._resolveLockupCommitHost();
    if (host === null) return false;
    const doc = this._readFullDocument(host);
    if (doc === null) return false;

    let frameId: string | undefined;
    if (loc.storyId !== undefined) {
      const story = (doc.stories ?? []).find((s) => s.id === loc.storyId);
      const ids = story?.textFrameIds ?? [];
      let owningId: string | undefined;
      let boundaryFallbackId: string | undefined;
      for (const id of ids) {
        const cov = this._threadtextFrameCoverage(id);
        if (cov === null) continue;
        if (loc.storyOffset >= cov.start && loc.storyOffset < cov.end) {
          owningId = id;
          break;
        }
        if (loc.storyOffset === cov.end) {
          boundaryFallbackId = id;
        }
      }
      frameId = owningId ?? boundaryFallbackId ?? ids[0];
    } else {
      frameId = loc.frameId;
    }
    if (frameId === undefined) return false;

    const textFrame = this._materializeTextFrame(frameId);
    if (textFrame === null) return false;
    const ok = this.focusTextFrame(textFrame, { cursorOffset: loc.storyOffset });
    if (ok) {
      textFrame.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    }
    return ok;
  }

  /** 본문의 각주/미주 참조 토큰 위치로 포커스를 옮긴다 (각주 영역 → 본문 마커 이동). */
  focusNoteReferenceInBody(noteId: string): boolean {
    const host = this._resolveLockupCommitHost();
    if (host === null) return false;
    const doc = this._readFullDocument(host);
    if (doc === null) return false;
    const loc = findNoteReferenceLocation(doc, noteId);
    if (loc === undefined) return false;
    return this._focusBodyLocation(loc);
  }

  /** 상호 참조 토큰이 삽입된 본문 위치(소스)로 포커스를 이동하고 화면 밖이면 스크롤한다. */
  focusCrossReferenceSource(xrefId: string): boolean {
    const host = this._resolveLockupCommitHost();
    if (host === null) return false;
    const doc = this._readFullDocument(host);
    if (doc === null) return false;
    const loc = findCrossReferenceSourceLocation(doc, xrefId);
    if (loc === undefined) return false;
    return this._focusBodyLocation(loc);
  }

  /** 상호 참조가 가리키는 대상(문단 또는 앵커) 위치로 포커스를 이동하고 화면 밖이면 스크롤한다. */
  focusCrossReferenceTarget(xrefId: string): boolean {
    const host = this._resolveLockupCommitHost();
    if (host === null) return false;
    const doc = this._readFullDocument(host);
    if (doc === null) return false;
    const xref = (doc.crossReferences ?? []).find((x) => x.id === xrefId);
    if (xref === undefined) return false;
    const loc = findCrossReferenceTargetLocation(doc, xref, this._storyEngine);
    if (loc === undefined) return false;
    return this._focusBodyLocation(loc);
  }

  /** 텍스트 앵커 토큰 위치로 포커스를 이동하고 화면 밖이면 스크롤한다. */
  focusTextAnchorInBody(anchorId: string): boolean {
    const host = this._resolveLockupCommitHost();
    if (host === null) return false;
    const doc = this._readFullDocument(host);
    if (doc === null) return false;
    const loc = findTextAnchorLocation(doc, anchorId);
    if (loc === undefined) return false;
    return this._focusBodyLocation(loc);
  }

  /** 뷰포트 좌표를 텍스트 프레임의 스켈레톤 mm 좌표 및 스토리/로컬 평문 오프셋으로 변환한다 (회전 프레임 역변환·Shadow DOM 경계 포함). */
  private _resolveStoryPointAtOffset(
    textFrame: LayoutTextFrameElement,
    clientX: number,
    clientY: number,
  ): { sMm: { x: number; y: number }; storyOffset: number } | undefined {
    const engine = textFrame.engine;
    if (engine === undefined) return undefined;
    const rect = textFrame.getBoundingClientRect();
    const ppm = resolveTextFramePpm(textFrame);
    const scale = this.scale || 1;
    const absRect = engine.data.parentAbsRect;
    const ownTransform = engine.absTransform;
    const rotated = ownTransform !== undefined && !isTranslationOnly(ownTransform);
    let sMm: { x: number; y: number };
    if (rotated && ownTransform !== undefined) {
      let pageEl: LayoutPageElement | null = null;
      let cur: Node | null = textFrame;
      while (cur !== null) {
        if (cur instanceof LayoutPageElement) {
          pageEl = cur;
          break;
        }
        cur = cur.parentNode ?? (cur instanceof ShadowRoot ? cur.host : null);
      }
      if (pageEl === null && this._pageEl instanceof LayoutPageElement) {
        pageEl = this._pageEl;
      }
      const pageRect = pageEl?.getBoundingClientRect();
      const pMmX = pageRect !== undefined
        ? (clientX - pageRect.left) / (scale * ppm)
        : (clientX - rect.left) / (scale * ppm) + absRect.absLeft;
      const pMmY = pageRect !== undefined
        ? (clientY - pageRect.top) / (scale * ppm)
        : (clientY - rect.top) / (scale * ppm) + absRect.absTop;
      sMm = applyTransform(inverseTransform(ownTransform), pMmX, pMmY);
    } else {
      sMm = {
        x: (clientX - rect.left) / (scale * ppm) + absRect.absLeft,
        y: (clientY - rect.top) / (scale * ppm) + absRect.absTop,
      };
    }
    const hit = engine.getOffsetFromPoint(sMm.x, sMm.y);
    if (hit === null) return undefined;
    return { sMm, storyOffset: hit.textOffset + engine.contentFrom };
  }

  /** 본문 텍스트 프레임의 뷰포트 클릭 지점이 속한 상호 참조 id를 해석한다 (참조블럭 우클릭 감지). */
  resolveCrossReferenceIdAtPoint(
    textFrame: LayoutTextFrameElement,
    clientX: number,
    clientY: number,
  ): string | undefined {
    const engine = textFrame.engine;
    const textFrameId = textFrame.id;
    if (engine === undefined || textFrameId === undefined) return undefined;
    const resolved = this._resolveStoryPointAtOffset(textFrame, clientX, clientY);
    if (resolved === undefined) return undefined;

    const story = findStoryByTextFrameId(this._storyEngine, textFrameId);
    const content = story !== null ? story.content : textFrame.data.content;
    const matched = resolveCrossReferenceRangeAtOffset(content, resolved.storyOffset);
    if (matched === undefined) return undefined;

    const from = engine.contentFrom;
    const localStart = Math.max(0, matched.start - from);
    const localEnd = Math.max(localStart, matched.end - from);
    const rects = engine.getSelectionRects(localStart, localEnd);
    const { x, y } = resolved.sMm;
    const HIT_TOLERANCE_MM = 0.5;
    const hitsTokenRect = rects.some(
      (r) =>
        x >= r.left - HIT_TOLERANCE_MM &&
        x <= r.right + HIT_TOLERANCE_MM &&
        y >= r.top - HIT_TOLERANCE_MM &&
        y <= r.bottom + HIT_TOLERANCE_MM,
    );
    return hitsTokenRect ? matched.id : undefined;
  }

  /** 상호 참조 패널 hover 하이라이트를 마운트된 페이지에 적용하거나(null) 해제한다. */
  setCrossReferenceHighlight(token: CrossReferenceHighlightToken | null): void {
    const engine = this._storyEngine;
    const pages = getMountedPages(this._pageEl);
    if (engine === undefined || token === null) {
      for (const page of pages) {
        page.replaceTextHighlights(["cross-ref"], null);
      }
      return;
    }
    const host = this._resolveLockupCommitHost();
    const doc = host !== null ? this._readFullDocument(host) : null;
    if (doc === null) {
      for (const page of pages) {
        page.replaceTextHighlights(["cross-ref"], null);
      }
      return;
    }

    const items = collectCrossReferenceHighlightItems(doc, engine, token);
    const itemsByPage = new Map<string, TextHighlightItem[]>();
    for (const item of items) {
      let pageId: string | undefined;
      for (const pe of engine.pageEngines) {
        if (pe.findEngineById(item.frameId) !== undefined) {
          pageId = pe.data.id ?? undefined;
          break;
        }
      }
      if (pageId === undefined) continue;
      const list = itemsByPage.get(pageId);
      if (list === undefined) itemsByPage.set(pageId, [item]);
      else list.push(item);
    }

    for (const page of pages) {
      const pageItems = itemsByPage.get(page.id);
      page.replaceTextHighlights(["cross-ref"], pageItems ?? null);
    }
  }

  /** 미주 스토리에서 뷰포트 클릭 지점이 속한 미주 id를 해석한다 (본문 마커 이동 우클릭 감지). */
  resolveEndnoteIdAtPoint(
    textFrame: LayoutTextFrameElement,
    clientX: number,
    clientY: number,
  ): string | undefined {
    const textFrameId = textFrame.id;
    if (textFrameId === undefined) return undefined;
    const story = findStoryByTextFrameId(this._storyEngine, textFrameId);
    if (story === null || story.role !== "endnote" || story.id === undefined) return undefined;

    const host = this._resolveLockupCommitHost();
    if (host === null) return undefined;
    const doc = this._readFullDocument(host);
    if (doc === null) return undefined;

    const resolved = this._resolveStoryPointAtOffset(textFrame, clientX, clientY);
    if (resolved === undefined) return undefined;

    return resolveEndnoteIdAtStoryOffset(doc, story.id, resolved.storyOffset, this._storyEngine);
  }

  /** 프레임 서브트리가 참조하는 각주/미주 본문을 레지스트리에서 수집한다 (프레임 복사용). */
  collectReferencedNotes(
    frames: readonly FrameData[],
  ): { footnotes: NoteItemData[]; endnotes: NoteItemData[] } {
    const ids = collectReferencedNoteIds(frames);
    const footnotes: NoteItemData[] = [];
    for (const id of ids.footnoteIds) {
      const note = this.readFootnote(id);
      if (note !== undefined) footnotes.push(note);
    }
    const endnotes: NoteItemData[] = [];
    for (const id of ids.endnoteIds) {
      const note = this.readEndnote(id);
      if (note !== undefined) endnotes.push(note);
    }
    return { footnotes, endnotes };
  }

  /** 붙여넣은 프레임의 각주/미주 레지스트리 엔트리를 문서에 추가한다 (1 Undo — 번호 재매김·미주 스토리 동기화 포함). */
  addDuplicatedNotes(footnotes: readonly NoteItemData[], endnotes: readonly NoteItemData[]): boolean {
    if (footnotes.length === 0 && endnotes.length === 0) return false;
    return this._commitDocumentMutation((doc) => {
      let next = doc;
      if (footnotes.length > 0) {
        next = { ...next, footnotes: [...(next.footnotes ?? []), ...footnotes] };
      }
      if (endnotes.length > 0) {
        next = { ...next, endnotes: [...(next.endnotes ?? []), ...endnotes] };
      }
      next = this._renumberAllNoteTokens(next);
      if (endnotes.length > 0) {
        next = this._ensureEndnoteStoriesHaveTextFrames(syncEndnoteStories(next, this._storyEngine));
      }
      return next;
    });
  }

  /** 붙여넣기 복제 노트를 배치 전 대기열에 보관한다 — 배치 취소 시 고아가 남지 않도록 지연 커밋한다. */
  setPendingNoteEntries(footnotes: readonly NoteItemData[], endnotes: readonly NoteItemData[]): void {
    if (footnotes.length === 0 && endnotes.length === 0) {
      this._pendingNoteEntries = null;
      return;
    }
    this._pendingNoteEntries = { footnotes: [...footnotes], endnotes: [...endnotes] };
  }

  /** 프레임 배치 직후 해당 프레임이 참조하는 보류 복제 노트만 문서에 반영한다 (Place Gun 배치 훅 — 부분 취소 시 고아 방지). */
  flushPendingNoteEntries(placedFrames?: FrameData | readonly FrameData[]): void {
    if (this._pendingNoteEntries === null) return;
    if (placedFrames === undefined) {
      const { footnotes, endnotes } = this._pendingNoteEntries;
      this._pendingNoteEntries = null;
      this.addDuplicatedNotes(footnotes, endnotes);
      return;
    }

    const frames = Array.isArray(placedFrames) ? placedFrames : [placedFrames];
    const refs = collectReferencedNoteIds(frames);
    const fnSet = new Set(refs.footnoteIds);
    const enSet = new Set(refs.endnoteIds);

    const commitFootnotes: NoteItemData[] = [];
    const remainFootnotes: NoteItemData[] = [];
    for (const fn of this._pendingNoteEntries.footnotes) {
      (fnSet.has(fn.id) ? commitFootnotes : remainFootnotes).push(fn);
    }

    const commitEndnotes: NoteItemData[] = [];
    const remainEndnotes: NoteItemData[] = [];
    for (const en of this._pendingNoteEntries.endnotes) {
      (enSet.has(en.id) ? commitEndnotes : remainEndnotes).push(en);
    }

    this._pendingNoteEntries =
      remainFootnotes.length === 0 && remainEndnotes.length === 0
        ? null
        : { footnotes: remainFootnotes, endnotes: remainEndnotes };

    this.addDuplicatedNotes(commitFootnotes, commitEndnotes);
  }

  /** 현재 편집 포커스(본문 또는 각주)의 스냅샷을 반환한다. 편집 중이 아니면 null. */
  captureEditingFocus(): EditingFocusRef | null {
    if (this._focusedNote !== null) {
      return {
        kind: "note",
        footnoteId: this._focusedNote.footnoteId,
        noteOffset: this._focusedNote.noteOffset,
        selection: this._focusedNote.selection,
        bias: this._focusedNote.bias,
      };
    }
    const textFrame = this.focusedTextFrame;
    const cursorOffset = this.cursorOffset;
    if (textFrame !== null && cursorOffset !== null) {
      return {
        kind: "text",
        frameId: textFrame.id,
        offset: cursorOffset,
        selection: this.selection,
        ...(this._focusedController !== null && { bias: this._focusedController.cursorBias }),
      };
    }
    return null;
  }

  /** 편집 포커스를 같은 표면·같은 위치로 복원한다 (B-5 — 본문·각주 모두). */
  restoreEditingFocus(ref: EditingFocusRef): void {
    if (ref.kind === "note") {
      // 같은 표면·같은 위치 복귀 — 상태만이 아니라 커밋 DOM(세션)도 복원한다.
      // 머터리얼라이즈 판정은 포커스 상태를 읽으므로 상태 복원이 선행한다;
      // 소유 커버리지 프레임이 parked 상태면 먼저 머터리얼라이즈해 재마운트한다.
      this.focusNote(ref.footnoteId, ref.noteOffset, undefined, {
        selection: ref.selection,
        bias: ref.bias,
      });
      this._materializeOwnedNoteFrame(ref.footnoteId);
      const coverages = this.getNoteBlockCoverages(ref.footnoteId);
      const spans = coverages.map((c) => ({ host: c, start: c.start, end: c.end }));
      const owned = findOwningHost(spans, ref.noteOffset)?.host ?? null;
      if (owned !== null) {
        this._selectFrameForNoteHost(owned.frameElement);
        this._ensureNoteEditSession(ref.footnoteId, owned.frameElement);
      }
      return;
    }
    this.focusTextFrame(ref.frameId, {
      cursorOffset: ref.offset,
      ...(ref.selection !== null && { selection: ref.selection }),
      ...(ref.bias !== undefined && { cursorBias: ref.bias }),
    });
  }

  /**
   * 편집 포커스를 다음 매크로태스크에서 복원한다 (B-5 — 다이얼로그 닫힘 경로).
   *
   * 다이얼로그를 닫을 때 외부 포커스 관리자(FloatingFocusManager 등)가 동기적으로
   * 포커스를 가져가므로, 같은 태스크에서 복원하면 그 returnFocus가 우리 복원을
   * 덮어쓴다. 복원 시점을 코어가 소유해 호스트가 `setTimeout`으로 우회하지 않게
   * 한다.
   */
  restoreEditingFocusDeferred(ref: EditingFocusRef): void {
    if (this._restoreFocusTimerId !== null) {
      clearTimeout(this._restoreFocusTimerId);
    }
    this._restoreFocusTimerId = setTimeout(() => {
      this._restoreFocusTimerId = null;
      this.restoreEditingFocus(ref);
    }, 0);
  }

  /**
   * 노트 본문의 엔진 체인 엔트리 — 표시 흐름(스레드) 순서의 단일 소스.
   *
   * 블록 커버리지·체인 베이스·머터리얼라이즈 판정이 모두 이 나열을 소비한다.
   * 순서는 노트 토큰이 속한 스토리의 `textFrameIds` 순서다 — DOM 문서 순서와
   * 스레드 순서는 독립적이므로(스레드는 임의 순서로 연결 가능) 커버리지 수집이
   * 문서 순서를 가정하면 이월 노트의 구간 해석이 뒤집힌다. 마운트(가시)되지
   * 않은 프레임도 엔진은 유지되므로(park 엔진 보존 계약) 엔진 스코프의 블록은
   * 문자 수 집계에 포함되고, 커버리지(호스팅 가능 대상)만 마운트 프레임으로
   * 한정한다. 스토리를 해석할 수 없으면(레거시 단일 페이지) 문서 순서로 폴백한다.
   */
  private _resolveNoteChainEntries(footnoteId: string): NoteChainFrameEntry[] {
    // 스트림 채널(플랜 WU-F9) — 표 스토리 조각 프레임의 하단 각주 스트림에 블록이
    // 있으면 그 채널만 노트 체인이 된다(채널 상호 배타). 조각 프레임은 별도 park
    // 대상이 아니지만 문서 레벨 페이지 가상화(마운트 매니저)로 조각 DOM이 언마운트될
    // 수 있다 — 문자 수 집계는 엔진(`tableStoryResults` → 조각 표 엔진)으로 상시
    // 완전하게 산출하고(텍스트 채널의 parked 프레임 엔진 문자 집계와 대등), 마운트
    // 여부만 DOM에서 해석한다(커버리지는 마운트 호스트 한정 — 텍스트 채널과 동일 계약).
    const streamEngine = this._storyEngine;
    const storyResults = streamEngine?.tableStoryResults ?? [];
    if (streamEngine !== undefined && storyResults.length > 0) {
      const mountedByEngine = new Map<TableEngine, LayoutTableElement>();
      for (const el of queryAllAcrossLightAndShadow(this._pageEl, 'x-layout-table')) {
        const te = (el as LayoutTableElement).engine;
        if (te !== undefined) mountedByEngine.set(te, el as LayoutTableElement);
      }
      const streamEntries: NoteChainFrameEntry[] = [];
      let streamChainBase = 0;
      for (const result of storyResults) {
        for (const fragment of result.fragments) {
          const frameId = result.frameIds[fragment.frameIndex];
          if (frameId === undefined) continue;
          const fe = streamEngine.findEngineById(frameId);
          if (!(fe instanceof FrameEngine)) continue;
          const tableEngine = fe.childEngines.find((e): e is TableEngine => e instanceof TableEngine);
          if (tableEngine === undefined) continue;
          const blocks = enumerateTableFootnoteBlocks(tableEngine, footnoteId);
          if (blocks.length === 0) continue;
          const prefix = tableEngine.tableFootnoteArea?.notePrefixes.get(footnoteId);
          if (prefix === undefined) continue;
          const chars = blocks.reduce((a: number, b: FootnoteBlockInfo) => a + b.chars, 0);
          streamEntries.push({
            frameId: tableEngine.data.id ?? frameId,
            frameElement: mountedByEngine.get(tableEngine) ?? null,
            engine: undefined,
            tableEngine,
            channel: 'stream',
            prefix,
            blocks,
            start: streamChainBase,
            chars,
          });
          streamChainBase += chars;
        }
      }
      if (streamEntries.length > 0) return streamEntries;
    }
    // 폴백 — 문서 엔진을 해석할 수 없는 호스트(레거시 단일 페이지)에서 마운트 DOM을
    // 직접 순회한다(기존 경로).
    const streamEntries: NoteChainFrameEntry[] = [];
    let streamChainBase = 0;
    for (const el of queryAllAcrossLightAndShadow(this._pageEl, 'x-layout-table')) {
      const tableElement = el as LayoutTableElement;
      const tableEngine = tableElement.engine;
      if (tableEngine === undefined) continue;
      const blocks = enumerateTableFootnoteBlocks(tableEngine, footnoteId);
      if (blocks.length === 0) continue;
      const prefix = tableEngine.tableFootnoteArea?.notePrefixes.get(footnoteId);
      if (prefix === undefined) continue;
      const chars = blocks.reduce((a: number, b: FootnoteBlockInfo) => a + b.chars, 0);
      streamEntries.push({
        frameId: tableEngine.data.id ?? '',
        frameElement: tableElement,
        engine: undefined,
        tableEngine,
        channel: 'stream',
        prefix,
        blocks,
        start: streamChainBase,
        chars,
      });
      streamChainBase += chars;
    }
    if (streamEntries.length > 0) return streamEntries;
    const mounted = new Map<string, { el: LayoutTextFrameElement; engine: TextFrameEngine }>();
    let anchorId: string = '';
    for (const el of queryAllAcrossLightAndShadow(this._pageEl, 'x-layout-text-frame')) {
      const frameElement = el as LayoutTextFrameElement;
      const engine = frameElement.engine;
      if (engine === undefined || engine.getFootnotePrefix(footnoteId) === undefined) continue;
      const id = engine.id ?? '';
      if (!mounted.has(id)) mounted.set(id, { el: frameElement, engine });
      if (anchorId === '' && enumerateFootnoteBlocks(engine, footnoteId).length > 0) anchorId = id;
    }
    if (anchorId === '') return [];

    type OrderedFrame = { id: string; el: LayoutTextFrameElement | null; engine: TextFrameEngine };
    const ordered: OrderedFrame[] = [];
    const storyEngine = this._storyEngine;
    if (storyEngine !== undefined) {
      const stories = storyEngine.data.stories ?? [];
      const slot = findStoryFrameSlot(stories, anchorId);
      if (slot !== null) {
        const ids = (stories[slot.storyIndex]?.textFrameIds ?? []).filter(
          (id) => storyEngine.findEngineById(id) instanceof TextFrameEngine,
        );
        for (const id of ids) {
          const engine = storyEngine.findEngineById(id) as TextFrameEngine | undefined;
          if (engine === undefined) continue;
          const fromMount = mounted.get(id);
          ordered.push({ id, el: fromMount?.el ?? null, engine: fromMount?.engine ?? engine });
        }
      }
    }
    if (ordered.length === 0) {
      for (const [id, m] of mounted) ordered.push({ id, el: m.el, engine: m.engine });
    }

    const prefixOf = (engine: TextFrameEngine) => engine.getFootnotePrefix(footnoteId);
    const entries: NoteChainFrameEntry[] = [];
    let chainBase = 0;
    for (const frame of ordered) {
      const blocks: FootnoteBlockInfo[] = enumerateFootnoteBlocks(frame.engine, footnoteId);
      const chars = blocks.reduce((a: number, b: FootnoteBlockInfo) => a + b.chars, 0);
      if (frame.el === null && blocks.length === 0) continue;
      const prefix = prefixOf(frame.engine);
      if (prefix === undefined) continue;
      entries.push({
        frameId: frame.id,
        frameElement: frame.el,
        engine: frame.engine,
        tableEngine: undefined,
        channel: 'text',
        prefix,
        blocks,
        start: chainBase,
        chars,
      });
      chainBase += chars;
    }
    return entries;
  }

  /**
   * 노트의 커서(논리) 소윅 표시 구간을 parked(미마운트) 프레임이 들고 있는 찾아 마운트한다.
   *
   * 커밋 DOM은 프레임의 shadow root가 필요하므로 세션은 parked 프레임을 호스트할
   * 수 없다 — 커서가 이월 구간(체인 실구간)으로 넘어갔는데 그 프레임이 가시
   * 마운트 밖이면 호스트의 `ensureTextFrameMounted` 계약(`_materializeTextFrame`)으로
   * 마운트하고 세션이 재판정에서 그 프레임으로 재호스트한다. 가시 마운트의 마지막
   * 블록 실구간 안의 커서는 이 경로가 발화하지 않는다(확장 꼬리 바인딩 유지),
   * 오버셋 꼬리(전체 표시 컨텐츠 밖)는 소유 프레임이 없다(정의된 커버리지 상실 동작).
   *
   * @returns 마운트에 성공해 소유 프레임이 DOM에 등장했으면 `true`
   */
  _materializeOwnedNoteFrame(footnoteId: string): boolean {
    const focused = this._focusedNote;
    if (focused === null || focused.footnoteId !== footnoteId) return false;
    const entries = this._resolveNoteChainEntries(footnoteId);
    if (entries.length === 0) return false;
    const firstEntry = entries[0];
    if (firstEntry === undefined) return false;
    const prefix = firstEntry.prefix;
    const caretDisplay = focused.noteOffset + footnotePrefixLength(prefix.noteNumberText, prefix.separator);
    const mountedEntries = entries.filter((e) => e.frameElement !== null);
    const lastMounted = mountedEntries[mountedEntries.length - 1];
    if (lastMounted !== undefined && caretDisplay < lastMounted.start + lastMounted.chars) return false;
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (entry === undefined) continue;
      const end = entry.start + entry.chars;
      const owns = caretDisplay >= entry.start && (caretDisplay < end || (caretDisplay === end && i === entries.length - 1));
      if (owns && entry.frameElement === null) {
        this._materializeTextFrame(entry.frameId);
        if (entry.channel === 'stream') {
          for (const tbl of queryAllAcrossLightAndShadow(this._pageEl, 'x-layout-table')) {
            if ((tbl as LayoutTableElement).engine === entry.tableEngine) return true;
          }
          return false;
        }
        const el = this._pageEl.querySelector('#' + CSS.escape(entry.frameId));
        return el instanceof LayoutTextFrameElement;
      }
      if (owns) return false;
    }
    return false;
  }

  /**
   * 한 note 본문의 블록 커버리지를 블록 단위로 수집한다.
   *
   * 각 블록의 엔진 체인(glyph sourceOffsetBase)과 이 블록 전의 체인 누적
   * 표시 문자 수(체인 베이스 — 스토리 순서, parked 프레임 문자 수 포함)에서
   * note-논리 구간을 환산한다. 첫 블록은 0에서 시작(표시 prefix 포함), 마지막
   * 블록은 본문 끝으로 닫는다. 재호스트 판정 · 커서/textarea 배치 · 클릭 note
   * 환산이 소비한다. 커버리지(호스팅 대상)는 마운트 프레임만이다 — parked
   * 프레임의 소유 구간은 `_materializeOwnedNoteFrame`이 세션 진입에 해소한다.
   */
  getNoteBlockCoverages(footnoteId: string): NoteBlockCoverage[] {
    const note = this.readFootnote(footnoteId);
    if (note === undefined) return [];
    const entries = this._resolveNoteChainEntries(footnoteId);
    const firstEntry = entries[0];
    if (firstEntry === undefined) return [];
    const prefix = firstEntry.prefix;
    const bodyLength = inlineToPlain(note.content).text.length;
    const prefixLen = footnotePrefixLength(prefix.noteNumberText, prefix.separator);

    const coverages: NoteBlockCoverage[] = [];
    for (const entry of entries) {
      if (entry.frameElement === null) continue;
      for (const blk of entry.blocks) {
        if (blk.chars <= 0) continue;
        const noteStart = Math.max(0, entry.start + blk.localDisplayStart - prefixLen);
        if (coverages.length > 0) {
          coverages[coverages.length - 1].end = noteStart;
        }
        coverages.push({
          frameId: entry.frameId,
          frameElement: entry.frameElement,
          channel: entry.channel,
          prefix: entry.prefix,
          chainBase: entry.start,
          textEngine: entry.engine,
          tableEngine: entry.tableEngine,
          start: noteStart,
          end: bodyLength,
          localDisplayStart: blk.localDisplayStart,
          displayChars: blk.chars,
          minXmm: blk.minXmm,
          maxXmm: blk.maxXmm,
          yMm: blk.yMm,
          heightMm: blk.heightMm,
        });
      }
    }
    return coverages;
  }

  /**
   * 이 프레임의 노트 표시가 체인에서 시작하는 누적 표시 문자 수 — 체인(스토리)
   * 순서상 자기 전 프레임 엔트리의 표시 시작. 클릭(엔진 체인 로컬) → note-논리
   * 환산과 커서/선택의 로컬 역산이 소비한다.
   */
  getFootnoteChainDisplayBase(footnoteId: string, frameElement: NoteEditHost): number {
    const entries = this._resolveNoteChainEntries(footnoteId);
    return entries.find((e) => e.frameId === (frameElement.id ?? ''))?.start ?? 0;
  }

  /** 각주 레지스트리에서 노트를 읽어 반환한다 (엔진 `_data` 직독 — 런 보존 참조의 원본). */
  readFootnote(footnoteId: string): NoteItemData | undefined {
    const engine = this._storyEngine;
    if (engine !== undefined) return engine.readFootnote(footnoteId);
    // 엔진을 해석할 수 없는 호스트(레거시 단일 페이지) — 전체 문서 추출 폴백.
    const host = this._resolveLockupCommitHost();
    if (host === null) return undefined;
    const doc = this._readFullDocument(host);
    if (doc === null) return undefined;
    return (doc.footnotes ?? []).find((f) => f.id === footnoteId);
  }

  /** 미주 레지스트리에서 노트를 읽어 반환한다 (불변 스냅샷 — `readFootnote` 대칭). */
  readEndnote(endnoteId: string): NoteItemData | undefined {
    const host = this._resolveLockupCommitHost();
    if (host === null) return undefined;
    const doc = this._readFullDocument(host);
    if (doc === null) return undefined;
    return (doc.endnotes ?? []).find((e) => e.id === endnoteId);
  }

  /**
   * 문서의 각주/미주 실제 참조 번호 산출 결과를 읽어 반환한다 (읽기 전용 — 커밋·이벤트 없음, 문서를 바꾸지 않는다).
   *
   * `_renumberAllNoteTokens`이 본문 토큰에 커밋하는 단일 소스(`computeDocumentNoteNumbers`)를
   * 동일 문서 컨텍스트(live 엔진 — 스레드 토큰의 실제 배치 페이지 색인 해석 포함)로 위임한다.
   * 화면 본문 참조 · pdf-gen 출력과 동일 번호를 보장하는 소비 경로다 — 호스트 표면(미주 목록
   * 마커 등)은 독자 번호 계산 없이 이 접근자만 소비한다. host·doc이 없으면 정의되지 않는다
   * (컨텍스트 부재 — 소비자는 마커 폴백으로 처리).
   */
  getNoteReferenceNumbers(): DocumentNoteNumbers | undefined {
    const host = this._resolveLockupCommitHost();
    if (host === null) return undefined;
    const doc = this._readFullDocument(host);
    if (doc === null) return undefined;
    return computeDocumentNoteNumbers(doc, host.engine);
  }

  /**
   * 각주 본문 인컨텍스트 편집 커밋 단일 경로 — `spliceNoteContent` + `updateFootnoteContent`.
   * 무변경(`null` 스플라이스)은 커밋 없이 커서만 반영한다. 노트 pending이 있으면
   * 삽입 텍스트의 런이 pending 스타일로 삽입되고 pending은 유지된다(연속 타이핑).
   * 커밋 후 노트 `styleChange`를 발행해 표면(리본)이 pending/커서 스타일을 따른다.
   */
  setNoteBodyText(
    bodyText: string,
    caretNoteOffset: number,
    options?: { nextStyleName?: string; replaceRange?: { start: number; end: number } },
  ): boolean {
    const focused = this._focusedNote;
    if (focused === null) return false;
    const note = this.readFootnote(focused.footnoteId);
    if (note === undefined) return false;
    const spliceOptions = {
      cursorOffset: focused.noteOffset,
      ...(this._notePending.pendingNextStyle !== undefined ? { insertStyle: this._notePending.pendingNextStyle } : {}),
      ...(options?.nextStyleName !== undefined ? { nextStyleName: options.nextStyleName } : {}),
      ...(options?.replaceRange !== undefined ? { replaceRange: options.replaceRange } : {}),
    };
    const spliced = spliceNoteContent(
      note,
      bodyText,
      spliceOptions,
    );
    if (spliced === null) return false;
    this._focusedNote = {
      footnoteId: focused.footnoteId,
      noteOffset: Math.max(0, caretNoteOffset),
      bias: 'start',
      selection: null,
    };
    const committed = this.updateFootnoteContent(focused.footnoteId, spliced.content, spliced.paragraphs ?? []);
    if (committed && spliced.deletedRange !== undefined) {
      this._pruneOrphanedNoteTokens(
        spliced.deletedRange.prevRuns,
        spliced.deletedRange.start,
        spliced.deletedRange.end,
      );
    }
    this._notifyNoteStyleChange();
    return committed;
  }

  /**
   * 각주 삭제에서 장문 토큰이 제거된 경우 고아 레지스트리 엔트리를 정리한다.
   *
   * @internal
   */
  _pruneOrphanedNoteTokens(prevRuns: RunMap, delStart: number, delEnd: number): void {
    if (delStart >= delEnd) return;
    const hadLongDocToken = prevRuns.some(
      (r) => r.start < delEnd && r.end > delStart && isLongDocTokenRun(r),
    );
    if (!hadLongDocToken) return;
    this.pruneOrphanedLongDocEntries();
  }

  /**
   * note 본문 선택 구간(또는 커서)에 인라인 서식을 적용/보류한다 (1 Undo, 런 보존).
   *
   * selection 있음 → 선택 범위에 즉시 주입(`applyStyleToRange` 조합). selection
   * 없음(커서) → **pending style로 보류**한다 — note 본문에는 body 경로의
   * textFrame 캐스케이드 대상이 없고, 커서 상태 편집은 "이후 입력에 적용"이
   * 의미론이다(pending 기계정비 — P3-G2 보류 분의 해소). 빈 patch는 무동작.
   * 커밋은 `updateFootnoteContent` 경로만 사용한다.
   */
  private _applyNoteInlineStyle(textPatch: Partial<TextInlineStyle>): boolean {
    const focused = this._focusedNote;
    if (focused === null) return false;
    if (Object.keys(textPatch).length === 0) return false;
    const selection = focused.selection;
    if (selection === null || selection.start === selection.end) {
      this._notePending.setPendingNextStyle({
        ...(this._notePending.pendingNextStyle ?? this._notePending.pendingBaseStyle),
        ...textPatch,
      });
      this._notifyNoteStyleChange();
      return true;
    }
    const start = Math.max(0, Math.min(selection.start, selection.end));
    const end = Math.max(selection.start, selection.end);
    const note = this.readFootnote(focused.footnoteId);
    if (note === undefined) return false;
    const { text, runMap } = inlineToPlain(note.content);
    const fnEff = this._noteFootnoteEffectiveText(focused.footnoteId) as TextStyle;
    const styles = this._storyEngine?.data.styles;
    const nextRuns = normalizeRunMap(
      applyStyleToRange(runMap, start, end, textPatch),
      fnEff,
      (e) => resolveRunBaseStyleForOffset(fnEff, note.paragraphs, styles, text, e),
    );
    const committed = this.updateFootnoteContent(focused.footnoteId, plainToInline(text, nextRuns));
    this._notifyNoteStyleChange();
    return committed;
  }

  /** note 본문 선택 구간에 문자 스타일 이름을 적용/해제한다 (1 Undo, 런 보존 — 본문 경로도 커서 상태에서 selection 요구는 동일). */
  applyNoteCharacterStyleName(name: string | null): boolean {
    const focused = this._focusedNote;
    if (focused === null) return false;
    const selection = focused.selection;
    if (selection === null) return false;
    const start = Math.max(0, Math.min(selection.start, selection.end));
    const end = Math.max(selection.start, selection.end);
    if (end <= start) return false;
    const note = this.readFootnote(focused.footnoteId);
    if (note === undefined) return false;
    const { text, runMap } = inlineToPlain(note.content);
    const nextRuns = applyCharacterStyleNameToRange(runMap, start, end, name);
    const committed = this.updateFootnoteContent(focused.footnoteId, plainToInline(text, nextRuns));
    this._notifyNoteStyleChange();
    return committed;
  }

  /** 명시 평문 오프셋 범위의 문단 블록 범위 — 표면 `applyParagraphStyle(range, …)`의 단일 소스. */
  private _noteParagraphBlockRangeFromOffsets(
    text: string,
    start: number,
    end: number,
  ): { startBlock: number; endBlock: number; totalBlocks: number } {
    const totalBlocks = text.split("\n").length;
    const { startBlock, endBlock } = getBlockRangeForOffsets(text, start, end);
    return { startBlock, endBlock, totalBlocks };
  }

  /** 각주 문단에 문단 속성 patch를 적용한다 (B-4a — D13 해소, A-1 기록). */
  applyNoteParagraphStyle(patch: Partial<ParagraphStyle>, range?: { start: number; end: number }): boolean {
    const focused = this._focusedNote;
    if (focused === null) return false;
    if (Object.keys(patch).length === 0) return false;
    const note = this.readFootnote(focused.footnoteId);
    if (note === undefined) return false;
    const { text } = inlineToPlain(note.content);
    const { startBlock, endBlock, totalBlocks } = range !== undefined
      ? this._noteParagraphBlockRangeFromOffsets(text, range.start, range.end)
      : resolveTargetBlockRange(text, focused.noteOffset, focused.selection);
    const { paragraphStyle: fnEffPara } = this._noteFootnoteEffectiveStyles(focused.footnoteId);
    const styles = this._storyEngine?.data.styles;
    const arr = applyParagraphBlockOverlay(note.paragraphs, totalBlocks, startBlock, endBlock, (cur) => {
      applyParagraphStyleOverridePatch(cur, patch, fnEffPara, styles);
    });
    const normalized = normalizeParagraphBlocks(arr);
    const committed = this.updateFootnoteContent(focused.footnoteId, note.content, normalized ?? []);
    if (committed) this._notifyNoteStyleChange();
    return committed;
  }

  /** 각주 문단에 명명 문단 스타일을 적용/해제한다 (B-4a — D13 해소). */
  applyNoteParagraphStyleName(name: string | null, range?: { start: number; end: number }): boolean {
    const focused = this._focusedNote;
    if (focused === null) return false;
    const note = this.readFootnote(focused.footnoteId);
    if (note === undefined) return false;
    const { text } = inlineToPlain(note.content);
    const { startBlock, endBlock, totalBlocks } = range !== undefined
      ? this._noteParagraphBlockRangeFromOffsets(text, range.start, range.end)
      : resolveTargetBlockRange(text, focused.noteOffset, focused.selection);
    const nextName = name ?? undefined;
    const arr = applyParagraphBlockOverlay(note.paragraphs, totalBlocks, startBlock, endBlock, (cur) => {
      if (nextName === undefined) delete cur.styleName;
      else cur.styleName = nextName;
    });
    const normalized = normalizeParagraphBlocks(arr);
    const committed = this.updateFootnoteContent(focused.footnoteId, note.content, normalized ?? []);
    if (committed) this._notifyNoteStyleChange();
    return committed;
  }

  /** 각주/미주 유효 텍스트·문단 스타일(상속 포함)을 소유 엔진(마운트 우선, 미마운트 폴백)에서 산출한다. */
  _noteFootnoteEffectiveStyles(footnoteId: string): { textStyle: TextStyle; paragraphStyle: ParagraphStyle } {
    const entries = this._resolveNoteChainEntries(footnoteId);
    const resolveFromEntry = (entry: (typeof entries)[number]): { textStyle: TextStyle; paragraphStyle: ParagraphStyle } | null => {
      if (entry.channel === 'stream') {
        const metrics = entry.tableEngine?.tableFootnoteArea?.metricsEngine;
        return metrics !== undefined ? metrics.resolveFootnoteEffectiveStyles() : null;
      }
      return entry.engine !== undefined ? entry.engine.resolveFootnoteEffectiveStyles() : null;
    };
    for (const entry of entries) {
      if (entry.frameElement === null) continue;
      const resolved = resolveFromEntry(entry);
      if (resolved !== null) return resolved;
    }
    for (const entry of entries) {
      const resolved = resolveFromEntry(entry);
      if (resolved !== null) return resolved;
    }
    return { textStyle: {}, paragraphStyle: {} };
  }

  /** 각주/미주 옵션에 지정된 기본 문단 스타일 이름(`footnoteParagraphStyleName` / `endnoteParagraphStyleName`). */
  _noteFallbackParagraphStyleName(footnoteId: string): string | undefined {
    const doc = this._storyEngine?.data;
    if (doc === undefined) return undefined;
    if (doc.endnotes?.some((e) => e.id === footnoteId)) {
      return doc.endnoteOptions?.endnoteParagraphStyleName;
    }
    return doc.footnoteOptions?.footnoteParagraphStyleName;
  }

  /**
   * 한 엔진의 노트 유효 글자 스타일 — 노트 런 오버라이드의 기저.
   */
  _noteFootnoteEffectiveText(footnoteId: string): TextStyle {
    return this._noteFootnoteEffectiveStyles(footnoteId).textStyle;
  }

  /**
   * 노트 커서 오프셋의 **삽입 스타일** — 이후 입력 런이 이어받는 스타일.
   * 본문 경로와 동일 의미론: 직전 글자가 있으면 직전 글자 런, 없으면 커서 위치 런.
   * 런 오버라이드는 각주/미주 유효 스타일 위에 병합한다.
   */
  private _noteRunStyleAt(footnoteId: string, noteOffset: number): { style: Partial<TextInlineStyle>; entry: RunEntry | undefined } {
    const note = this.readFootnote(footnoteId);
    if (note === undefined) return { style: {}, entry: undefined };
    const { textStyle, paragraphStyle } = this._noteFootnoteEffectiveStyles(footnoteId);
    return queryNoteRunStyleAt(
      {
        note,
        effectiveTextStyle: textStyle,
        effectiveParagraphStyle: paragraphStyle,
        documentStyles: this._storyEngine?.data.styles,
      },
      noteOffset,
    );
  }

  /** 노트 삽입 스타일 — `pendingBaseStyle`·pending 시드·커밋 병합의 단일 소스. */
  private _noteInsertionStyle(footnoteId: string, noteOffset: number): Partial<TextInlineStyle> {
    return { ...this._noteRunStyleAt(footnoteId, noteOffset).style };
  }

  /**
   * 노트 커서/선택의 표면 스타일(`currentStyle` 페이로드) — body 컨트롤러와 동일
   * CurrentShape. 커서 위치의 런 오버라이드·문자 스타일 이름과 커서 문단 블록의
   * 문단 상태를 담는다(B-4a — note 경로의 문단 속성·명명 문단 주입은
   * `applyNoteParagraphStyle`·`applyNoteParagraphStyleName`이 소유).
   */
  private _noteCurrentStyle(): CurrentStyle | null {
    const focused = this._focusedNote;
    if (focused === null) return null;
    const note = this.readFootnote(focused.footnoteId);
    if (note === undefined) return null;
    const { textStyle, paragraphStyle } = this._noteFootnoteEffectiveStyles(focused.footnoteId);
    return queryNoteCurrentStyle(
      {
        note,
        effectiveTextStyle: textStyle,
        effectiveParagraphStyle: paragraphStyle,
        documentStyles: this._storyEngine?.data.styles,
      },
      focused.noteOffset,
      focused.selection,
    );
  }

  private _indentNoteList(delta: 1 | -1): boolean {
    const focused = this._focusedNote;
    if (focused === null) return false;
    const note = this.readFootnote(focused.footnoteId);
    if (note === undefined) return false;
    const { text } = inlineToPlain(note.content);
    const { startBlock, endBlock, totalBlocks } = resolveTargetBlockRange(text, focused.noteOffset, focused.selection);
    const { paragraphStyle: fnEffPara } = this._noteFootnoteEffectiveStyles(focused.footnoteId);
    const styles = this._storyEngine?.data.styles;
    const arr = applyParagraphBlockOverlay(note.paragraphs, totalBlocks, startBlock, endBlock, () => {});
    const changed = indentListInBlocks(arr, startBlock, endBlock, delta, fnEffPara, styles);
    if (!changed) return false;
    const normalized = normalizeParagraphBlocks(arr);
    const committed = this.updateFootnoteContent(focused.footnoteId, note.content, normalized ?? []);
    if (committed) this._notifyNoteStyleChange();
    return committed;
  }

  private _applyNoteStyleNameThenNext(name: string): boolean {
    const focused = this._focusedNote;
    if (focused === null) return false;
    const note = this.readFootnote(focused.footnoteId);
    if (note === undefined) return false;
    const { text } = inlineToPlain(note.content);
    const { startBlock, endBlock, totalBlocks } = resolveTargetBlockRange(
      text,
      focused.noteOffset,
      focused.selection,
    );
    const styles = this._storyEngine?.data.styles;
    const arr = applyStyleNameThenNextToBlocks(
      note.paragraphs,
      totalBlocks,
      startBlock,
      endBlock,
      name,
      styles,
    );
    const normalized = normalizeParagraphBlocks(arr);
    const committed = this.updateFootnoteContent(focused.footnoteId, note.content, normalized ?? []);
    if (committed) this._notifyNoteStyleChange();
    return committed;
  }

  private _clearNoteParagraphStyleOverrides(): boolean {
    const focused = this._focusedNote;
    if (focused === null) return false;
    const note = this.readFootnote(focused.footnoteId);
    if (note === undefined) return false;
    const { text, runMap } = inlineToPlain(note.content);
    const { startBlock, endBlock, totalBlocks } = resolveTargetBlockRange(text, focused.noteOffset, focused.selection);
    const arr = applyParagraphBlockOverlay(note.paragraphs, totalBlocks, startBlock, endBlock, (cur) => {
      delete cur.paragraphStyle;
      delete cur.textStyle;
    });
    const { start, end } = resolveClearParagraphOverrideInlineRange(
      text,
      startBlock,
      endBlock,
      focused.selection,
    );
    const nextRuns = end > start ? clearInlineStyleOverridesInRange(runMap, start, end) : runMap;
    const normalized = normalizeParagraphBlocks(arr);
    const committed = this.updateFootnoteContent(focused.footnoteId, plainToInline(text, nextRuns), normalized ?? []);
    if (committed) this._notifyNoteStyleChange();
    return committed;
  }

  private _clearNoteCharacterStyleOverrides(): boolean {
    const focused = this._focusedNote;
    if (focused === null) return false;
    const note = this.readFootnote(focused.footnoteId);
    if (note === undefined) return false;
    const { text, runMap } = inlineToPlain(note.content);
    if (text.length === 0) return false;
    const range = resolveClearCharacterStyleOverrideRange(
      text,
      runMap,
      focused.noteOffset,
      focused.selection,
    );
    if (range === null) return false;
    const nextRuns = clearInlineStyleOverridesInRange(runMap, range.start, range.end);
    const committed = this.updateFootnoteContent(focused.footnoteId, plainToInline(text, nextRuns));
    if (committed) this._notifyNoteStyleChange();
    return committed;
  }

  private _extractNoteStyleOverrideForRedefine(targetType: 'paragraph' | 'character'): RedefineStylePayload | null {
    const focused = this._focusedNote;
    if (focused === null) return null;
    const note = this.readFootnote(focused.footnoteId);
    if (note === undefined) return null;
    const cur = this._noteCurrentStyle();
    if (cur === null) return null;
    const { text, runMap } = inlineToPlain(note.content);
    const { startBlock } = resolveTargetBlockRange(text, focused.noteOffset, focused.selection);
    return extractStyleOverridePayload({
      targetType,
      styleName: targetType === 'character' ? cur.characterStyleName : cur.paragraphStyleName,
      mixed: targetType === 'character' ? cur.characterStyleNameMixed : cur.paragraphStyleNameMixed,
      override: targetType === 'character' ? cur.characterStyleNameOverride : cur.paragraphStyleNameOverride,
      plain: text,
      runMap,
      offset: focused.noteOffset,
      selection: focused.selection,
      block: note.paragraphs?.[startBlock],
      startBlock,
    });
  }

  /** 노트 표면의 `styleChange` 발행 — 직전 발행 스타일과 동일하면 생략한다(본문과 동일 dedupe). */
  _notifyNoteStyleChange(): void {
    const focused = this._focusedNote;
    if (focused === null) return;
    this._notePending.emitStyleChangeIfChanged(this._noteCurrentStyle(), () => {
      this._dispatch('styleChange', null, undefined, undefined, { footnoteId: focused.footnoteId });
    });
  }

  /** 노트 선택 시작 이벤트 발행 — 본문 `_notifySelectionStart` 대응. */
  _notifyNoteSelectionStart(footnoteId: string): void {
    this._dispatch('selectionStart', null, undefined, undefined, { footnoteId });
  }

  /** 노트 선택 종료 이벤트 발행 — 본문 `_notifySelectionEnd` 대응. */
  _notifyNoteSelectionEnd(footnoteId: string): void {
    this._dispatch('selectionEnd', null, undefined, undefined, { footnoteId });
  }

  /**
   * 노트 표면의 `cursorMove` 발행 — 본문 `_notifyCursorMove(controller)`의 각주 대응.
   * 페이로드는 `null` controller + `footnoteId`다(호스트 cursorMove 소비자는 null-safe —
   * `layout-editor`의 페이지 포커스·선택 스타일 동기화 경로가 `focusedController`/
   * `focusedTextFrame` 부재를 이미 가드한다).
   */
  _notifyNoteCursorMove(footnoteId: string): void {
    this._dispatch('cursorMove', null, undefined, undefined, { footnoteId });
  }

  /**
   * 노트 문단 스타일 체인 해석용 문서 스타일 목록 — 각주 본문의 문단 스타일은
   * 프레임 엔진 컨텍스트가 없으므로 `DocumentData.styles`를 직접 읽는다
   * (본문 `_resolveDocumentStyles`의 각주 대응 — 각주 sub-engine은 문서 스타일을
   * 모델에 갖지 않는다). 문서 엔진을 해석할 수 없으면 `undefined`.
   */
  _noteDocumentStyles(): readonly NamedStyleDefinition[] | undefined {
    return this._storyEngine?.data.styles;
  }

  /**
   * 조합 확정/취소의 무조건 textChange 보장 — 본문 `_onCompositionEnd:2562` /
   * `_onCompositionCancel:2471-2472` 대응. update 경로가 이미 engine을 반영했으면
   * splice diff가 null이어도 확정/취소 이벤트는 1회 보장한다(0회 결함 해소).
   */
  notifyNoteTextChange(): void {
    const footnoteId = this._focusedNote?.footnoteId;
    this._dispatch('textChange', null, undefined, undefined, footnoteId !== undefined ? { footnoteId } : undefined);
  }

  /**
   * 사용자 커서 이동·selection 형성에 따른 노트 pending 해제 — body의
   * `_releasePendingOnCursorMove`와 동일 계약. 입력(타이핑) 유발 커서 이동은
   * 세션이 입력 플래그로 걸러 이 경로로 오지 않는다 (연속 타이핑 pending 유지).
   */
  _releaseNotePending(): void {
    if (this._focusedNote === null) return;
    this._notePending.releasePending();
  }

  /**
   * 커서 상태의 노트 pending 증감 — body `_adjustPendingMetric`과 동일 계약
   * (pending ?? 삽입점 유효 스타일 기저, 필드별 하한 클램프, 1e-9 정밀도).
   */
  private _adjustNotePendingMetric(field: NumericInlineMetricField, delta: number): void {
    if (this._focusedNote === null) return;
    this._notePending.adjustPendingMetric(field, delta);
  }

  /**
   * 노트 커서 상태의 pending 토글 — body `_togglePendingInlineStyle`과 동일 계약.
   * 판정 기저는 `pending ?? 삽입점 스타일`; 토글 값과 동일하면 pending에서 필드
   * 제거(빈 pending은 해제), 아니면 주입. 발화는 노트 `styleChange`(pendingStyle 페이로드).
   */
  private _toggleNotePendingStyle<K extends keyof TextInlineStyle>(field: K, value: NonNullable<TextInlineStyle[K]>): void {
    if (this._focusedNote === null) return;
    this._notePending.togglePendingMetric(field, value);
  }

  /**
   * 노트 selection 상태의 런 토글 커밋 — body `_toggleInlineStyle`과 동일 의미론.
   * 전 구간이 토글 값이면 해제(기저가 토글 값을 갖는 런은 off 값 주입, 아니면
   * 필드 제거), 아니면 값 주입. 커밋은 `updateFootnoteContent` 단일 경로.
   */
  private _toggleNoteSelectionStyle<K extends keyof TextInlineStyle>(field: K, value: NonNullable<TextInlineStyle[K]>): boolean {
    const focused = this._focusedNote;
    if (focused === null) return false;
    const selection = focused.selection;
    if (selection === null) return false;
    const start = Math.max(0, Math.min(selection.start, selection.end));
    const end = Math.max(selection.start, selection.end);
    if (end <= start) return false;
    const note = this.readFootnote(focused.footnoteId);
    if (note === undefined) return false;
    const { text, runMap } = inlineToPlain(note.content);
    const fnEff = this._noteFootnoteEffectiveText(focused.footnoteId) as TextStyle;
    const styles = this._storyEngine?.data.styles;
    const nextRuns = toggleStyleInRunMap({
      runMap,
      start,
      end,
      field,
      value,
      effectiveStyle: fnEff,
      getEffectiveStyleAt: (offset) => {
        const entry = runMap.find((e) => e.start <= offset && offset < e.end);
        if (entry === undefined) return fnEff;
        return mergeCoupledTextColorLayer(resolveRunBaseStyleForOffset(fnEff, note.paragraphs, styles, text, entry), entry.style) as TextStyle;
      },
      resolveRunBaseStyle: (e) => resolveRunBaseStyleForOffset(fnEff, note.paragraphs, styles, text, e),
    });
    const committed = this.updateFootnoteContent(focused.footnoteId, plainToInline(text, nextRuns));
    this._notifyNoteStyleChange();
    return committed;
  }

  /** 노트 라우터 — selection 있으면 런 토글 커밋, 커서면 pending 토글 (body 라우터와 동일 분기). */
  private _toggleNoteOrPendingStyle<K extends keyof TextInlineStyle>(field: K, value: NonNullable<TextInlineStyle[K]>): void {
    const focused = this._focusedNote;
    if (focused === null) return;
    if (focused.selection !== null && focused.selection.start !== focused.selection.end) {
      this._toggleNoteSelectionStyle(field, value);
    } else {
      this._toggleNotePendingStyle(field, value);
    }
  }

  /** 노트 라우터 — selection 있으면 per-run 상대 증감 커밋, 커서면 pending 증감 (body 라우터와 동일 분기). */
  private _adjustNoteOrPendingMetric(field: NumericInlineMetricField, delta: number): void {
    const focused = this._focusedNote;
    if (focused === null) return;
    if (focused.selection !== null && focused.selection.start !== focused.selection.end) {
      this._adjustNoteSelectionMetric(field, delta);
    } else {
      this._adjustNotePendingMetric(field, delta);
    }
  }

  /**
   * 노트 selection 상태의 수치 필드 per-run 상대 증감 — body
   * `_adjustSelectionMetric`과 동일 계약(`adjustStyleInRange` + 기저
   * 각주/미주 유효 스타일 + 필드별 하한 클램프). 커밋은 `updateFootnoteContent`.
   */
  private _adjustNoteSelectionMetric(field: NumericInlineMetricField, delta: number): void {
    const focused = this._focusedNote;
    if (focused === null) return;
    const selection = focused.selection;
    if (selection === null) return;
    const start = Math.max(0, Math.min(selection.start, selection.end));
    const end = Math.max(selection.start, selection.end);
    if (end <= start) return;
    const note = this.readFootnote(focused.footnoteId);
    if (note === undefined) return;
    const { text, runMap } = inlineToPlain(note.content);
    const fnEff = this._noteFootnoteEffectiveText(focused.footnoteId) as TextStyle;
    const styles = this._storyEngine?.data.styles;
    const nextRuns = adjustMetricInRunMap({
      runMap,
      start,
      end,
      field,
      effectiveStyle: fnEff,
      adjustValue: (current) => adjustMetricValue(field, current ?? 0, delta),
      resolveRunBaseStyle: (entry) => resolveRunBaseStyleForOffset(fnEff, note.paragraphs, styles, text, entry),
    });
    this.updateFootnoteContent(focused.footnoteId, plainToInline(text, nextRuns));
    this._notifyNoteStyleChange();
  }

  /**
   * 각주 표면의 서식 단축키 토글/증감 대상 — 코어 `applyStyleShortcutCommand`가
   * 소비한다(D4 단일 소스). 본문 표면과 같은 코어 진입점을 쓰며, 리스트 들여쓰기
   * 계열은 `EditManager.indentList`가 각주 문단 블록으로 라우팅한다.
   */
  get noteStyleShortcutTarget(): {
    toggle: <K extends keyof TextInlineStyle>(field: K, value: NonNullable<TextInlineStyle[K]>) => void;
    adjust: (field: NumericInlineMetricField, delta: number) => void;
    indentList: (delta: 1 | -1) => boolean;
  } {
    return {
      toggle: (field, value) => this._toggleNoteOrPendingStyle(field, value),
      adjust: (field, delta) => this._adjustNoteOrPendingMetric(field, delta),
      indentList: (delta) => this.indentList(delta),
    };
  }

  private _dispatchNoteFocus(footnoteId: string | null): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('noteFocusChange');
    if (!listeners || listeners.size === 0) return;
    const event: EditManagerEvent = {
      type: 'noteFocusChange',
      textFrame: null as unknown as LayoutTextFrameElement,
      controller: null,
      noteFocusDetail: { footnoteId },
    };
    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 색인 토픽 업서트와 색인 마커 삽입을 단일 커밋(1 Undo 스냅샷)으로 처리한다.
   */
  upsertIndexTopicAndInsertMarker(
    topic: IndexTopicData,
    markerParams: {
      pageRangeType: IndexPageRangeType;
      pageRangeStyleName?: string;
      pageRangeCount?: number;
      numberStyleOverride?: string;
      frameId?: string;
      offset?: number;
    },
  ): IndexMarkerData | null {
    const frameId = markerParams.frameId ?? this.focusedTextFrame?.id;
    if (!frameId) return null;
    const offset = markerParams.offset ?? this._focusedController?.cursorOffset ?? 0;
    const marker: IndexMarkerData = {
      id: `im-${genUUID()}`,
      topicId: topic.id,
      pageRangeType: markerParams.pageRangeType,
      ...(markerParams.pageRangeStyleName !== undefined && { pageRangeStyleName: markerParams.pageRangeStyleName }),
      ...(markerParams.pageRangeCount !== undefined && { pageRangeCount: markerParams.pageRangeCount }),
      ...(markerParams.numberStyleOverride !== undefined && { numberStyleOverride: markerParams.numberStyleOverride }),
    };

    const committed = this._commitDocumentMutation((doc) => {
      const existing = doc.indexTopics ?? [];
      const idx = existing.findIndex((t) => t.id === topic.id);
      const nextTopics = idx >= 0
        ? existing.map((t, i) => (i === idx ? topic : t))
        : [...existing, topic];
      const withToken = this._insertInlineTokenInDocument(doc, frameId, offset, 0, INLINE_MARKER_SENTINEL, {
        indexMarkerIds: [marker.id],
      });
      return {
        ...withToken,
        indexTopics: nextTopics,
        indexMarkers: [...(doc.indexMarkers ?? []), marker],
      };
    });
    return committed ? marker : null;
  }

  private _renumberAllNoteTokens(doc: DocumentData, documentEngine?: DocumentEngine): DocumentData {
    const host = this._resolveLockupCommitHost();
    const numbers = computeDocumentNoteNumbers(doc, documentEngine ?? host?.engine ?? undefined);
    return this._mapInlineItemsInDocument(doc, (item) => {
      if (typeof item === "string") return item;
      if (item.footnoteId !== undefined) {
        const ref = numbers.footnotes.get(item.footnoteId)?.referenceText;
        if (ref !== undefined && ref !== item.content) return { ...item, content: ref };
        return item;
      }
      if (item.endnoteId !== undefined) {
        const ref = numbers.endnotes.get(item.endnoteId)?.referenceText;
        if (ref !== undefined && ref !== item.content) return { ...item, content: ref };
      }
      return item;
    });
  }

  /**
   * 각주 옵션을 갱신한다 (1 Undo 스냅샷).
   */
  updateFootnoteOptions(patch: Partial<FootnoteOptions>): boolean {
    return this._commitDocumentMutation((doc) => {
      const nextOpts: FootnoteOptions = {
        ...(doc.footnoteOptions ?? DEFAULT_FOOTNOTE_OPTIONS),
        ...patch,
      };
      if (nextOpts.prefix === "") delete nextOpts.prefix;
      if (nextOpts.suffix === "") delete nextOpts.suffix;
      // 기본값(false)은 저장하지 않는다 — hangingIndent는 `=== true`만 유효하므로
      // 명시적 false를 직렬화하면 문서 JSON에 무의미한 기본 필드가 남는다.
      if (nextOpts.hangingIndent !== true) delete nextOpts.hangingIndent;
      if (
        nextOpts.maxAreaPercent === undefined ||
        !Number.isFinite(nextOpts.maxAreaPercent) ||
        nextOpts.maxAreaPercent <= 0 ||
        nextOpts.maxAreaPercent >= MAX_AREA_PERCENT_UNLIMITED
      ) {
        delete nextOpts.maxAreaPercent;
      } else {
        nextOpts.maxAreaPercent = Math.min(
          MAX_MAX_AREA_PERCENT,
          Math.max(MIN_MAX_AREA_PERCENT, Math.round(nextOpts.maxAreaPercent)),
        );
      }
      return this._renumberAllNoteTokens({ ...doc, footnoteOptions: nextOpts });
    });
  }

  /**
   * 미주 옵션을 갱신하고 미주 스토리를 동기화한다 (1 Undo 스냅샷).
   */
  updateEndnoteOptions(patch: Partial<EndnoteOptions>): boolean {
    return this._commitDocumentMutation((doc) => {
      const nextOpts: EndnoteOptions = {
        ...(doc.endnoteOptions ?? DEFAULT_ENDNOTE_OPTIONS),
        ...patch,
      };
      if (nextOpts.prefix === "") delete nextOpts.prefix;
      if (nextOpts.suffix === "") delete nextOpts.suffix;
      return this._ensureEndnoteStoriesHaveTextFrames(
        syncEndnoteStories(this._renumberAllNoteTokens({ ...doc, endnoteOptions: nextOpts }), this._storyEngine),
      );
    });
  }

  private _ensureEndnoteStoriesHaveTextFrames(doc: DocumentData): DocumentData {
    let finalDoc = doc;
    for (const s of doc.stories ?? []) {
      if (s.role === "endnote" && s.id) {
        finalDoc = this._ensureStoryHasTextFrame(finalDoc, s.id, "last", "endnote");
      }
    }
    return finalDoc;
  }

  /**
   * 각주를 레지스트리와 본문 참조 토큰에서 제거하고 번호를 재매긴다 (1 Undo 스냅샷).
   */
  deleteFootnote(footnoteId: string): boolean {
    // 불변식 ND-1 — 삭제된 노트의 편집 세션은 즉시 해체한다(커버리지 상실로 잔존 방지).
    if (this._noteEditSession !== null && this._noteEditSession.footnoteId === footnoteId) {
      this.blurNote();
    }
    return this._commitDocumentMutation((doc) => {
      const existing = doc.footnotes;
      if (!existing) return null;
      const nextFootnotes = existing.filter((f) => f.id !== footnoteId);
      if (nextFootnotes.length === existing.length) return null;
      const stripped = this._mapInlineItemsInDocument(doc, (item) =>
        typeof item === "string" || item.footnoteId !== footnoteId ? item : false,
      );
      const withRegistry: DocumentData = { ...stripped };
      if (nextFootnotes.length > 0) withRegistry.footnotes = nextFootnotes;
      else delete withRegistry.footnotes;
      return this._renumberAllNoteTokens(withRegistry);
    });
  }

  /**
   * 미주를 레지스트리와 본문 참조 토큰에서 제거하고 번호를 재매긴 뒤
   * 미주 스토리를 동기화한다 (1 Undo 스냅샷) — 참조가 모두 사라지면 빈
   * `role: 'endnote'` 스토리는 `syncEndnoteStories` 계약대로 제거된다.
   */
  deleteEndnote(endnoteId: string): boolean {
    return this._commitDocumentMutation((doc) => {
      const existing = doc.endnotes;
      if (!existing) return null;
      const nextEndnotes = existing.filter((e) => e.id !== endnoteId);
      if (nextEndnotes.length === existing.length) return null;
      const stripped = this._mapInlineItemsInDocument(doc, (item) =>
        typeof item === "string" || item.endnoteId !== endnoteId ? item : false,
      );
      const withRegistry: DocumentData = { ...stripped };
      if (nextEndnotes.length > 0) withRegistry.endnotes = nextEndnotes;
      else delete withRegistry.endnotes;
      const renumbered = this._renumberAllNoteTokens(withRegistry);
      return syncEndnoteStories(renumbered, this._storyEngine);
    });
  }

  /**
   * 미주 본문 내용을 수정하고 미주 스토리를 동기화한다 (1 Undo 스냅샷).
   * `paragraphs`가 전달되고 현재 노트의 `paragraphs`와 참조가 다를 때만 함께 반영한다
   * (전달 없으면 기존 참조 유지 — omit-when-unchanged, 각주용과 동일 계약).
   */
  updateEndnoteContent(
    endnoteId: string,
    content: string | (string | TextInlineData)[],
    paragraphs?: ParagraphBlockStyle[],
  ): boolean {
    return this._commitDocumentMutation((doc) => {
      const ens = doc.endnotes ?? [];
      const target = ens.find((e) => e.id === endnoteId);
      if (!target) return null;
      const nextParagraphs = paragraphs !== undefined && paragraphs.length > 0 ? paragraphs : undefined;
      const paragraphsChanged = paragraphs !== undefined && target.paragraphs !== nextParagraphs;
      const next = {
        ...doc,
        endnotes: ens.map((e) => {
          if (e.id !== endnoteId) return e;
          const updated: NoteItemData = { ...e, content };
          if (paragraphsChanged) {
            if (nextParagraphs !== undefined) updated.paragraphs = nextParagraphs;
            else delete updated.paragraphs;
          }
          return updated;
        }),
      };
      const body: (string | TextInlineData)[] =
        typeof content === "string" ? (content.length > 0 ? [content] : []) : content;
      const patched = patchEndnoteStoryBody(next, endnoteId, body, this._storyEngine);
      return syncEndnoteStories(this._renumberAllNoteTokens(patched ?? next), this._storyEngine);
    });
  }

  /**
   * 문서 내 모든 각주를 미주로 일괄 변환한다 (1 Undo 스냅샷).
   */
  convertFootnotesToEndnotes(): boolean {
    if (this._focusedNote !== null) this.blurNote();
    return this._commitDocumentMutation((doc) => {
      const fns = doc.footnotes ?? [];
      if (fns.length === 0) return null;

      const swappedContent = this._mapInlineItemsInDocument(doc, (item) => {
        if (typeof item === "string" || item.footnoteId === undefined) return item;
        const { footnoteId: _omittedFootnoteId, ...rest } = item;
        return { ...rest, endnoteId: _omittedFootnoteId };
      });

      const nextDoc: DocumentData = {
        ...swappedContent,
        endnotes: [...(doc.endnotes ?? []), ...fns],
      };
      delete nextDoc.footnotes;
      return this._ensureEndnoteStoriesHaveTextFrames(
        syncEndnoteStories(this._renumberAllNoteTokens(nextDoc), this._storyEngine),
      );
    });
  }

  /**
   * 문서 내 모든 미주를 각주로 일괄 변환한다 (1 Undo 스냅샷).
   */
  convertEndnotesToFootnotes(): boolean {
    return this._commitDocumentMutation((doc) => {
      const ens = doc.endnotes ?? [];
      if (ens.length === 0) return null;

      const nextDoc: DocumentData = {
        ...this._mapInlineItemsInDocument(doc, (item) => {
          if (typeof item === "string" || item.endnoteId === undefined) return item;
          const { endnoteId: _omittedEndnoteId, ...rest } = item;
          return { ...rest, footnoteId: _omittedEndnoteId };
        }),
        footnotes: [...(doc.footnotes ?? []), ...ens],
      };
      delete nextDoc.endnotes;
      return syncEndnoteStories(this._renumberAllNoteTokens(nextDoc), this._storyEngine);
    });
  }

  /**
   * lockup 변경 이벤트를 발생시킨다.
   *
   * @param detail - lockup 변경 상세
   * @throws 없음 — 리스너 예외는 로그만 남긴다
   * @internal
   */
  _dispatchLockupChange(detail: LockupChangeEventDetail): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('lockupChange');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'lockupChange',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            lockupDetail: detail,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * z-order 변경 이벤트를 발생시킨다 (문서 커밋 이후 1회).
   *
   * @param detail - z-order 변경 상세
   * @throws 없음 — 리스너 예외는 로그만 남긴다
   * @internal
   */
  private _dispatchZOrderChange(detail: ZOrderChangeEventDetail): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('zOrderChange');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'zOrderChange',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            zOrderDetail: detail,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * lockup 명령용 전체 문서 스냅샷을 읽는다 (프레임 자식 포함).
   *
   * `_rawData()`는 프레임 `children`을 포함하지 않으므로 문서 커밋에 쓰면
   * 자식 콘텐츠가 유실된다. 엔진의 committed `extractData`를 단일 소스로 쓴다.
   *
   * @param host - 문서 호스트
   * @returns 전체 문서 데이터 또는 엔진 부재/추출 실패 시 null
   * @throws 없음
   */
  private _readFullDocument(host: LockupCommitHost): DocumentData | null {
    if (!host.engine) return null;
    try {
      const focusedTf = this.focusedTextFrame;
      if (focusedTf?.model?.hasPendingChanges) {
        focusedTf.flushRender();
      }
      host.engine.ensureCommitted();
      return host.engine.extractData;
    } catch (error) {
      editManagerLogger.error('[layout-element] 문서 스냅샷 추출 실패', error);
      return null;
    }
  }

  /**
   * lockup 커밋 대상 문서 요소를 찾는다 (문서 호스트 없으면 null).
   *
   * @returns 문서 요소 또는 null (독립 페이지 구성)
   * @throws 없음
   */
  private _resolveLockupCommitHost(): LockupCommitHost | null {
    let el: Element | null = this._pageEl;
    while (el) {
      if ((el as unknown as { isDocumentHost?: () => boolean }).isDocumentHost?.() === true) {
        return el as unknown as LockupCommitHost;
      }
      el = el.parentElement;
    }
    return null;
  }

  /**
   * Frame 속성(role, groupMember, priority) 변경 이벤트를 발생시킨다.
   * 프로그래밍 방식으로 속성이 변경될 때 호출된다.
   * @internal
   */
  _dispatchFramePropertyChange(detail: FramePropertyChangeEventDetail): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('framePropertyChange');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'framePropertyChange',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            framePropertyDetail: detail,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * lockup 선택 파생 속성(`lockup-selected`)을 프레임에 반영한다.
   *
   * 선택 집합이 한 lockup의 전체 멤버와 일치할 때만 멤버에 속성을 부여한다.
   * 이 속성은 휘발성이며 저장되지 않는다 — 리사이즈 핸들 숨김 CSS가 소비한다.
   *
   * @throws 없음
   */
  private _syncLockupSelectedAttribute(): void {
    const lockup = this.getLockupState();
    const memberIds = new Set(lockup?.memberIds ?? []);
    for (const frame of this._pageEl.querySelectorAll<LayoutFrameElement>('x-layout-frame')) {
      if (frame.id && memberIds.has(frame.id)) frame.setAttribute('lockup-selected', '');
      else frame.removeAttribute('lockup-selected');
    }
    this._syncLockupBox(lockup);
  }

  /**
   * lockup 묶음 박스 오버레이를 현재 lockup 선택 상태에 맞게 갱신한다.
   *
   * 이전에 박스를 그렸던 부모 컨테이너를 먼저 해제한 뒤, 현재 lockup 멤버의
   * 공통 부모(페이지 또는 프레임)에 union bbox 박스를 그린다. 멤버가 2개
   * 미만이거나 부모를 찾지 못하면 박스를 해제한다.
   *
   * 박스는 **편집 오버레이**다 — 안내선(`showPlaceholderBorders`)이 켜져 있을
   * 때만 그린다(선택 모드·레이아웃 편집 모드 모두). 안내선 숨김에서는 해제만
   * 수행한다.
   *
   * @param lockup - 현재 lockup 선택 상태 (null이면 해제)
   * @returns 없음
   * @throws 없음
   */
  private _syncLockupBox(lockup: LockupData | null): void {
    this._lockupBoxParent?.refreshLockupBox?.(null);
    this._lockupBoxParent = null;
    if (!this._showPlaceholderBorders) return;
    if (!lockup) return;
    const members = this.getLockupMembers(lockup.uid);
    if (members.length < 2) return;
    const parent = members[0]?.parentElement;
    if (!parent) return;
    const host = parent as unknown as { refreshLockupBox?: (members: LayoutFrameElement[] | null) => void };
    if (typeof host.refreshLockupBox !== 'function') return;
    host.refreshLockupBox(members);
    this._lockupBoxParent = host;
  }

  /**
   * lockup 묶음 박스 오버레이를 즉시 재계산해 갱신한다.
   *
   * lockup 단위 드래그 중 멤버 위치가 변해도 선택은 그대로이므로, 드래그
   * rAF 경로가 이 메서드를 호출해 박스가 멤버를 따라오게 한다.
   *
   * @returns 없음
   * @throws 없음
   */
  refreshLockupBox(): void {
    this._syncLockupBox(this.getLockupState());
  }

  /**
   * 현재 지정된 Key Object 유닛/프레임 id를 반환한다.
   *
   * @returns Key Object id (없으면 null)
   * @throws 없음
   */
  get alignKeyObjectId(): string | null {
    return this._alignKeyObjectId;
  }

  /**
   * Key Object 유닛의 멤버 프레임 id 집합을 계산한다.
   *
   * @returns 멤버 id 집합 (Key Object 미지정이면 빈 집합)
   * @throws 없음
   */
  private _alignKeyObjectMemberIds(): Set<string> {
    const id = this._alignKeyObjectId;
    if (id === null) return new Set();
    const lockup = this.getLockup(id);
    if (lockup) return new Set(lockup.memberIds);
    return new Set([id]);
  }

  /**
   * Key Object `data-align-key-object` 속성을 프레임에 반영한다.
   *
   * @returns 없음
   * @throws 없음
   */
  private _syncAlignKeyObjectAttribute(): void {
    const memberIds = this._alignKeyObjectMemberIds();
    for (const frame of this._pageEl.querySelectorAll<LayoutFrameElement>('x-layout-frame')) {
      if (frame.id && memberIds.has(frame.id)) frame.setAttribute('data-align-key-object', '');
      else frame.removeAttribute('data-align-key-object');
    }
  }

  /**
   * 선택 축소·변경 시 Key Object를 자동 해제한다.
   *
   * @returns 없음
   * @throws 없음
   */
  private _autoClearAlignKeyObject(): void {
    if (this._alignKeyObjectId === null) return;
    const capability = this.getAlignCapability();
    const memberIds = this._alignKeyObjectMemberIds();
    const stillSelected = memberIds.size > 0
      && [...memberIds].every(id => this._selectedLayouts.some(el => el.id === id));
    if (capability.unitCount < 2 || !capability.canUseKeyObject || !stillSelected) {
      this._alignKeyObjectId = null;
      this._syncAlignKeyObjectAttribute();
      this._dispatchAlignKeyObjectChange();
    }
  }

  /**
   * Key Object를 지정하거나 해제한다.
   *
   * `id === null`이면 해제한다. 지정 시 유효 유닛(선택 집합의 최상위 단일 프레임
   * 또는 lockup uid/멤버 id)이며 유닛 수 2개 이상일 때만 성공한다. lockup 멤버
   * id는 해당 lockup uid로 정규화된다.
   *
   * @param id - Key Object로 지정할 프레임/유닛 id, null이면 해제
   * @returns 지정/해제 성공 여부
   * @throws 없음
   * @example
   * ```ts
   * manager.setAlignKeyObject('frame-a');   // 지정
   * manager.setAlignKeyObject(null);        // 해제
   * ```
   */
  setAlignKeyObject(id: string | null): boolean {
    if (id === null) {
      if (this._alignKeyObjectId === null) return true;
      this._alignKeyObjectId = null;
      this._syncAlignKeyObjectAttribute();
      this._dispatchAlignKeyObjectChange();
      return true;
    }
    const capability = this.getAlignCapability();
    if (capability.unitCount < 2 || !capability.canUseKeyObject) return false;
    const normalized = this._normalizeAlignUnitId(id);
    if (normalized === null) return false;
    if (this._alignKeyObjectId === normalized) return true;
    this._alignKeyObjectId = normalized;
    this._syncAlignKeyObjectAttribute();
    this._dispatchAlignKeyObjectChange();
    return true;
  }

  /**
   * Key Object id를 유닛 id로 정규화한다 (lockup 멤버 → lockup uid).
   *
   * @param id - 프레임/유닛 id
   * @returns 정규화된 유닛 id 또는 무효 시 null
   * @throws 없음
   */
  private _normalizeAlignUnitId(id: string): string | null {
    const targets = this.getTopLevelDragTargets();
    const lockupUnits = this.getSelectedLockupUnits();
    const frame = this._resolveLayoutElement(id);
    if (frame instanceof LayoutFrameElement) {
      if (!targets.includes(frame)) return null;
      if (frame.lockupId !== undefined) {
        return lockupUnits.some(unit => unit.uid === frame.lockupId) ? frame.lockupId : null;
      }
      return id;
    }
    return lockupUnits.some(unit => unit.uid === id) ? id : null;
  }

  /**
   * 정렬·분배 기능의 현재 가능 상태를 반환한다.
   *
   * UI(리본·컨텍스트 메뉴)의 활성/비활성 판정 단일 소스다.
   *
   * @returns 가능 상태 스냅샷
   * @throws 없음
   */
  getAlignCapability(): AlignCapability {
    const targets = this.getTopLevelDragTargets();
    const lockupUnits = this.getSelectedLockupUnits();
    const lockupMemberIds = new Set(lockupUnits.flatMap(unit => unit.memberIds));
    let partialLockup = false;
    for (const frame of targets) {
      if (frame.lockupId !== undefined && !lockupMemberIds.has(frame.id)) {
        partialLockup = true;
        break;
      }
      if (this._isFrameOrAncestorLocked(frame) || frame.engine?.isMasterProjected) {
        partialLockup = true;
        break;
      }
    }
    for (const unit of lockupUnits) {
      if (this.isLockupLocked(unit.uid)) {
        partialLockup = true;
        break;
      }
    }
    const unitCount = targets.filter(frame => !lockupMemberIds.has(frame.id)).length + lockupUnits.length;
    const shareContainer = this._targetsShareContainer(targets);
    const alignCompatible = this._targetsAreAlignCompatible(targets);
    const pageDirect = targets.length > 0 && targets.every(t => t.parentElement instanceof LayoutPageElement);
    const spreadAvailable = pageDirect && this._documentSpreadPages() >= 2;

    return {
      unitCount,
      canAlign: !partialLockup && unitCount >= 1 && (unitCount < 2 || alignCompatible),
      canAlignToSelection: !partialLockup && unitCount >= 2 && shareContainer,
      canAlignToSpread: !partialLockup && unitCount >= 1 && spreadAvailable && (unitCount < 2 || shareContainer),
      canUseKeyObject: !partialLockup && unitCount >= 2 && shareContainer,
      canDistribute: !partialLockup && unitCount >= 3 && shareContainer,
      canDistributeSpacing: !partialLockup && unitCount >= 2 && shareContainer,
      keyObjectId: this._alignKeyObjectId,
      isMultiPage: new Set(targets.map(t => t.parentElement)).size > 1,
    };
  }

  /**
   * 문서의 `spreadPages` 값을 조회한다.
   *
   * @returns spreadPages (기본 1)
   * @throws 없음
   */
  private _documentSpreadPages(): number {
    const host = this._resolveLockupCommitHost();
    return host?.engine?.data?.spreadPages ?? 1;
  }

  /**
   * 대상들이 공통 좌표 공간(같은 부모 또는 같은 스프레드 행)을 공유하는지 판정한다.
   *
   * @param targets - 대상 프레임
   * @returns 같은 부모 또는 같은 스프레드 행이면 true
   * @throws 없음
   */
  private _targetsShareContainer(targets: readonly LayoutFrameElement[]): boolean {
    const first = targets[0];
    if (first === undefined) return false;
    const firstParent = first.parentElement;
    if (targets.every(t => t.parentElement === firstParent)) return true;
    if (!targets.every(t => t.parentElement instanceof LayoutPageElement)) return false;
    return this._pagesShareRow(targets);
  }

  /**
   * 대상들이 정렬 호환 컨테이너인지 판정한다 (canAlign 전용 — 행 검사 없음).
   *
   * 단일 유닛은 항상 호환(여백/페이지 기준), 2+ 유닛은 같은 부모이거나 전부
   * 페이지 직계(각자 면 기준 정렬 가능)일 때만 호환이다. `_targetsShareContainer`가
   * selection/key-object/분배용으로 같은 행을 요구하는 것과 달리, margin/page
   * 기준은 서로 다른 행의 면 직계도 허용한다(§8.1).
   *
   * @param targets - 대상 프레임
   * @returns 정렬 호환이면 true
   * @throws 없음
   */
  private _targetsAreAlignCompatible(targets: readonly LayoutFrameElement[]): boolean {
    const first = targets[0];
    if (first === undefined) return false;
    const firstParent = first.parentElement;
    if (targets.every(t => t.parentElement === firstParent)) return true;
    return targets.every(t => t.parentElement instanceof LayoutPageElement);
  }

  /**
   * 페이지 직계 대상들이 같은 스프레드 행에 속하는지 판정한다.
   *
   * `buildRowTable`(단일 소스)의 행 인덱스를 대조해 서로 다른 행(예: 1면·3면)을
   * 거부한다 — UI 활성화와 실행 거부의 불일치를 제거한다.
   *
   * @param targets - 페이지 직계 프레임
   * @returns 같은 행이면 true
   * @throws 없음
   */
  private _pagesShareRow(targets: readonly LayoutFrameElement[]): boolean {
    const host = this._resolveLockupCommitHost();
    if (!host) return false;
    const pageEls = queryAllAcrossLightAndShadow(host, 'x-layout-page');
    if (pageEls.length <= 1) return true;
    const doc = this._readFullDocument(host);
    if (!doc) return false;
    const pages = doc.pages ?? [];
    const table = buildRowTable(
      { width: doc.width, height: doc.height, spread: doc.spreadPages ?? 1, ...(doc.slotMode !== undefined && { slotMode: doc.slotMode }), paragraphStyle: doc.paragraphStyle, textStyle: doc.textStyle },
      pages,
    );
    const rows = new Set<number>();
    for (const target of targets) {
      const page = target.parentElement;
      if (!(page instanceof LayoutPageElement)) return false;
      const index = pageEls.indexOf(page);
      const entry = [...table.values()].find(e => e.pageIndex === index);
      if (!entry) return false;
      rows.add(entry.row);
    }
    return rows.size <= 1;
  }

  /**
   * 선택된 프레임들을 정렬한다.
   *
   * @param kind - 정렬 종류
   * @param options - 정렬 옵션
   * @returns 정렬 실행 여부 (no-op/거부 시 false)
   * @throws 없음
   */
  alignSelectedLayouts(kind: AlignKind, options?: AlignSelectedOptions): boolean {
    return this._executeAlign(this.getTopLevelDragTargets(), kind, 'align', options);
  }

  /**
   * 선택된 프레임들을 분배한다.
   *
   * @param kind - 분배 종류
   * @param options - 분배 옵션
   * @returns 분배 실행 여부 (no-op/거부 시 false)
   * @throws 없음
   */
  distributeSelectedLayouts(kind: DistributeKind, options?: DistributeSelectedOptions): boolean {
    return this._executeAlign(this.getTopLevelDragTargets(), kind, 'distribute', options);
  }

  /**
   * 선택 상태를 바꾸지 않고 ID 기반으로 정렬한다.
   *
   * @param frameIds - 대상 프레임 id
   * @param kind - 정렬 종류
   * @param options - 정렬 옵션
   * @returns 정렬 실행 여부 (no-op/거부 시 false)
   * @throws 없음
   */
  alignFrames(frameIds: readonly string[], kind: AlignKind, options?: AlignSelectedOptions): boolean {
    const targets = this._resolveFramesByIds(frameIds);
    return this._executeAlign(targets, kind, 'align', options);
  }

  /**
   * 선택 상태를 바꾸지 않고 ID 기반으로 분배한다.
   *
   * @param frameIds - 대상 프레임 id
   * @param kind - 분배 종류
   * @param options - 분배 옵션
   * @returns 분배 실행 여부 (no-op/거부 시 false)
   * @throws 없음
   */
  distributeFrames(frameIds: readonly string[], kind: DistributeKind, options?: DistributeSelectedOptions): boolean {
    const targets = this._resolveFramesByIds(frameIds);
    return this._executeAlign(targets, kind, 'distribute', options);
  }

  /**
   * id 목록을 프레임 요소 배열로 해석한다 (lockup 확장 + 중첩 중복 제거).
   *
   * - lockup 멤버 id가 전달되면 해당 lockup **전체**로 확장한다 (§5.2 D — 부분
   *   lockup 거부 대신 확장).
   * - 부모+자식 id가 함께 전달되면 최상위(부모)만 남긴다 (자식은 부모 이동에
   *   따라 자동 이동).
   *
   * @param frameIds - 프레임 id
   * @returns 최상위 프레임 요소 배열 (미발견/비프레임 제외, 중복 제거)
   * @throws 없음
   */
  private _resolveFramesByIds(frameIds: readonly string[]): LayoutFrameElement[] {
    const frames: LayoutFrameElement[] = [];
    const seen = new Set<string>();
    for (const frameId of frameIds) {
      const element = this._resolveLayoutElement(frameId);
      if (!(element instanceof LayoutFrameElement)) continue;
      const lockupId = element.lockupId;
      if (lockupId !== undefined) {
        for (const member of this.getLockupMembers(lockupId)) {
          if (member.id && !seen.has(member.id)) {
            seen.add(member.id);
            frames.push(member);
          }
        }
      } else if (element.id && !seen.has(element.id)) {
        seen.add(element.id);
        frames.push(element);
      }
    }
    return this._filterTopLevelLayouts(frames);
  }

  /**
   * 대상 프레임 집합의 시각 AABB를 계산한다 (멤버 합집합).
   *
   * @param frames - 프레임 요소
   * @returns 합집합 AABB
   * @throws 없음
   */
  /**
   * 단일 프레임의 부모-로컬 시각 AABB를 계산한다.
   *
   * @param frame - 프레임 요소
   * @returns 시각 AABB (부모 로컬 mm)
   * @throws 없음
   */
  private _frameVisualAabb(frame: LayoutFrameElement): AlignRect {
    const engine = frame.engine;
    return computeFrameLocalVisualAabb(
      engine?.relLeft ?? 0,
      engine?.relTop ?? 0,
      engine?.absWidth ?? 0,
      engine?.absHeight ?? 0,
      engine?.rotation ?? 0,
    );
  }

  /**
   * 대상 프레임을 유닛(단일 프레임 / lockup)으로 그룹화한다.
   *
   * @param targets - 대상 프레임
   * @returns 유닛 배열 + 부분 lockup 여부
   * @throws 없음
   */
  private _groupAlignUnits(targets: readonly LayoutFrameElement[]): { units: AlignUnitInput[]; partialLockup: boolean } {
    return groupFramesIntoAlignUnits(
      targets.map(frame => {
        const lockupId = frame.lockupId;
        const lockup = lockupId !== undefined ? this.getLockup(lockupId) : undefined;
        return {
          id: frame.id ?? '',
          ...(lockupId !== undefined && { lockupId }),
          ...(lockup !== undefined && { lockupMemberIds: lockup.memberIds }),
          aabb: this._frameVisualAabb(frame),
          position: frame.position,
          ...this._unitOwnerRects(frame),
        };
      }),
    );
  }

  /**
   * 프레임의 소유 여백/트림 박스를 계산한다.
   *
   * @param frame - 프레임 요소
   * @returns 소유 여백/트림 박스 (없으면 빈 객체)
   * @throws 없음
   */
  private _unitOwnerRects(frame: LayoutFrameElement): Pick<AlignUnitInput, 'ownerMarginRect' | 'ownerPageRect'> {
    const parent = frame.parentElement;
    const gc = frame.parentModel;
    if (!gc) {
      // 그리드 없는 부모(absolute 프레임) — 부모 엔진 치수·패딩으로 폴백.
      const parentEngine = (parent as LayoutFrameElement | null)?.engine;
      if (parentEngine) {
        const boxes = computeOwnerBoxes(
          parentEngine.absWidth,
          parentEngine.absHeight,
          parentEngine.paddingTop,
          parentEngine.paddingRight,
          parentEngine.paddingBottom,
          parentEngine.paddingLeft,
        );
        return { ownerMarginRect: boxes.margin, ownerPageRect: boxes.trim };
      }
      return {};
    }
    const margin: AlignRect = {
      left: gc.columnCoords[0]?.x1 ?? 0,
      top: gc.columnCoords[0]?.y1 ?? 0,
      width: gc.editableWidth,
      height: gc.editableTextHeight,
    };
    let trim: AlignRect;
    if (parent instanceof LayoutPageElement) {
      trim = { left: 0, top: 0, width: parent.width, height: parent.height };
    } else if (parent instanceof LayoutTableCellElement) {
      const cell = parent as LayoutTableCellElement;
      trim = { left: 0, top: 0, width: cell.absWidth, height: cell.absHeight };
    } else {
      const parentEngine = (parent as LayoutFrameElement | null)?.engine;
      trim = parentEngine
        ? { left: 0, top: 0, width: parentEngine.absWidth, height: parentEngine.absHeight }
        : margin;
    }
    return { ownerMarginRect: margin, ownerPageRect: trim };
  }

  /**
   * 기준 여백/페이지/스프레드 참조 박스를 계산한다.
   *
   * @param targets - 대상 프레임
   * @param reference - 기준
   * @returns 참조 박스 (없으면 null)
   * @throws 없음
   */
  private _containerRefRect(targets: readonly LayoutFrameElement[], reference: AlignReference): AlignRect | null {
    const first = targets[0];
    if (first === undefined) return null;
    if (reference === 'margin' || reference === 'page') {
      const owner = this._unitOwnerRects(first);
      return reference === 'margin' ? (owner.ownerMarginRect ?? null) : (owner.ownerPageRect ?? null);
    }
    return null;
  }

  /**
   * 대상이 크로스페이지 재부모·수평 재인코딩을 필요로 하는지 판정한다.
   *
   * @param targets - 대상 프레임
   * @param units - 유닛
   * @param deltas - 델타
   * @returns Full Commit Path 필요 여부
   * @throws 없음
   */
  private _needsFullCommit(targets: readonly LayoutFrameElement[], units: readonly AlignUnitInput[], deltas: readonly { unitId: string; dx: number; dy: number }[]): boolean {
    const parents = new Set(targets.map(t => t.parentElement));
    if (parents.size > 1) return true;
    const spreadPages = this._documentSpreadPages();
    const deltaByUnit = new Map(deltas.map(d => [d.unitId, d]));
    for (const unit of units) {
      const delta = deltaByUnit.get(unit.unitId);
      if (!delta) continue;
      if (Math.abs(delta.dx) <= REPARENT_DELTA_EPSILON_MM) continue;
      for (const memberId of unit.memberIds) {
        const frame = this._resolveLayoutElement(memberId);
        if (!(frame instanceof LayoutFrameElement)) continue;
        if (frame.crossPage !== undefined && frame.crossPage.destCount >= 1) return true;
        // 페이지 직계 absolute 프레임이 스프레드에서 면 경계를 넘으면 재부모가 필요하다
        // (같은 면에서 시작해도 분배 등으로 인접 면으로 밀려날 수 있다).
        if (spreadPages >= 2 && frame.parentElement instanceof LayoutPageElement && frame.position === 'absolute') {
          const page = frame.parentElement as LayoutPageElement;
          const newLeft = frame.left + delta.dx;
          if (newLeft < 0 || newLeft + frame.width > page.width) return true;
        }
      }
    }
    return false;
  }

  /**
   * 정렬·분배 실행 파이프라인 (Fast Live Path vs Full Commit Path).
   *
   * @param targets - 대상 프레임
   * @param kind - 정렬/분배 종류
   * @param operation - 'align' | 'distribute'
   * @param options - 옵션
   * @returns 실행 여부
   * @throws 없음
   */
  private _executeAlign(
    targets: LayoutFrameElement[],
    kind: AlignKind | DistributeKind,
    operation: 'align' | 'distribute',
    options?: AlignSelectedOptions | DistributeSelectedOptions,
  ): boolean {
    if (targets.length === 0) return false;
    // 호환되지 않는 컨테이너(예: td/중첩 프레임 + 페이지 직계 혼합)는 조기 거부 —
    // Full Commit Path(다중 부모)가 페이지 직계만 지원하므로 조용한 실패를 막는다.
    if (targets.length >= 2 && !this._targetsAreAlignCompatible(targets)) return false;
    const { units, partialLockup } = this._groupAlignUnits(targets);
    if (partialLockup) return false;
    if (units.length === 0) return false;
    for (const frame of targets) {
      if (!frame.isConnected) return false;
      if (this._isFrameOrAncestorLocked(frame)) return false;
      if (frame.engine?.isMasterProjected) return false;
    }

    const reference = options?.reference ?? 'auto';
    const keyObjectId = options?.keyObjectId ?? this._alignKeyObjectId ?? undefined;
    const staticPolicy = options?.staticPolicy;
    const spacingMm = (options as DistributeSelectedOptions | undefined)?.spacingMm;

    // 다중 부모(같은 스프레드 행) — 행 로컬 좌표가 필요하므로 Fast Live 델타를
    // 우회하고 Full Commit Path로 직행한다(행 로컬 델타가 페이지 로컬로 오인돼
    // no-op으로 빠지는 것을 방지).
    const isMultiParent = new Set(targets.map(t => t.parentElement)).size > 1;

    let changes: AlignFrameChangeItem[];
    if (reference === 'spread' || isMultiParent) {
      const built = this._runFullCommitAlign(units, kind, operation, reference, keyObjectId, spacingMm, staticPolicy);
      if (!built) return false;
      changes = built;
    } else {
      const containerRefRect = this._containerRefRect(targets, reference);
      const deltas = operation === 'distribute'
        ? computeDistributeDeltas({
          units,
          kind: kind as DistributeKind,
          reference,
          keyObjectUnitId: keyObjectId,
          containerRefRect: containerRefRect ?? undefined,
          spacingMm,
        })
        : computeAlignDeltas({
          units,
          kind: kind as AlignKind,
          reference,
          keyObjectUnitId: keyObjectId,
          containerRefRect: containerRefRect ?? undefined,
        });
      if (deltas.length === 0) return false;
      if (this._needsFullCommit(targets, units, deltas)) {
        const built = this._runFullCommitAlign(units, kind, operation, reference, keyObjectId, spacingMm, staticPolicy);
        if (!built) return false;
        changes = built;
      } else {
        changes = this._applyFastLiveAlign(units, deltas, staticPolicy);
      }
    }

    if (changes.length === 0) return false;

    this._dispatchAlignChange({
      operation,
      kind,
      reference,
      keyObjectId,
      spacingMm,
      changes,
      unchanged: false,
    });
    return true;
  }

  /**
   * Full Commit Path — 문서를 1회 커밋해 정렬·분배를 반영한다.
   *
   * @param units - 유닛
   * @param kind - 정렬/분배 종류
   * @param operation - 'align' | 'distribute'
   * @param reference - 기준
   * @param keyObjectId - Key Object id
   * @param spacingMm - 고정 간격(mm)
   * @param staticPolicy - static 정책
   * @returns 변경 항목 (거부/no-op이면 null)
   * @throws 없음
   */
  private _runFullCommitAlign(
    units: readonly AlignUnitInput[],
    kind: AlignKind | DistributeKind,
    operation: 'align' | 'distribute',
    reference: AlignReference,
    keyObjectId?: string,
    spacingMm?: number,
    staticPolicy?: AlignStaticPolicy,
  ): AlignFrameChangeItem[] | null {
    const host = this._resolveLockupCommitHost();
    if (!host) return null;
    const doc = this._readFullDocument(host);
    if (!doc) return null;
    const frameIds = units.flatMap(unit => unit.memberIds);
    const built = operation === 'distribute'
      ? buildDistributeDocument(doc, { frameIds, kind: kind as DistributeKind, reference, keyObjectId, spacingMm, staticPolicy })
      : buildAlignDocument(doc, { frameIds, kind: kind as AlignKind, reference, keyObjectId, staticPolicy });
    if (!built) return null;
    host.data = built.document;
    this._syncLockupSelectedAttribute();
    this._syncAlignKeyObjectAttribute();
    return built.changes;
  }

  /**
   * Fast Live Path — DOM 프레임에 델타를 직접 적용한다 (재부모/재인코딩 없음).
   *
   * @param units - 유닛
   * @param deltas - 델타
   * @param staticPolicy - static 정책
   * @returns 변경 항목 (no-op은 빈 배열)
   * @throws 없음
   */
  private _applyFastLiveAlign(
    units: readonly AlignUnitInput[],
    deltas: readonly { unitId: string; dx: number; dy: number }[],
    staticPolicy?: AlignStaticPolicy,
  ): AlignFrameChangeItem[] {
    const deltaByUnit = new Map(deltas.map(d => [d.unitId, d]));
    const changes: AlignFrameChangeItem[] = [];
    for (const unit of units) {
      const delta = deltaByUnit.get(unit.unitId);
      if (!delta) continue;

      // static lockup: 균일 (dCol, dLine) + clampLockupDelta (§4.5 — 개별 스냅 금지).
      if (unit.kind === 'lockup' && unit.position === 'static') {
        const members = unit.memberIds
          .map(memberId => this._resolveLayoutElement(memberId))
          .filter((el): el is LayoutFrameElement => el instanceof LayoutFrameElement);
        const first = members[0];
        if (!first) continue;
        const gc = first.parentModel;
        if (!gc) continue;
        const snapInputs = members.map(m => ({
          left: m.left,
          top: m.top,
          width: m.width,
          height: m.height,
          relLeft: m.engine?.relLeft ?? 0,
          relTop: m.engine?.relTop ?? 0,
          absWidth: m.engine?.absWidth ?? 0,
          absHeight: m.engine?.absHeight ?? 0,
        }));
        const { dCol, dLine } = snapAndClampStaticLockup(snapInputs, delta.dx, delta.dy, gc);
        if (dCol === 0 && dLine === 0) continue;
        for (const member of members) {
          const previousLeft = member.left;
          const previousTop = member.top;
          member.left = previousLeft + dCol;
          member.top = previousTop + dLine;
          changes.push({
            frameId: member.id ?? '',
            parentId: member.parentElement?.getAttribute('id') ?? '',
            previousLeft,
            previousTop,
            left: member.left,
            top: member.top,
          });
        }
        continue;
      }

      for (const memberId of unit.memberIds) {
        const frame = this._resolveLayoutElement(memberId);
        if (!(frame instanceof LayoutFrameElement)) continue;
        const previousLeft = frame.left;
        const previousTop = frame.top;
        const parentId = frame.parentElement?.getAttribute('id') ?? '';
        const isSpan = frame.crossPage !== undefined && frame.crossPage.destCount >= 1;
        const gc = frame.parentModel ?? undefined;
        const engine = frame.engine;
        const snapInput = frame.position === 'static'
          ? {
            left: frame.left,
            top: frame.top,
            width: frame.width,
            height: frame.height,
            relLeft: engine?.relLeft ?? 0,
            relTop: engine?.relTop ?? 0,
            absWidth: engine?.absWidth ?? 0,
            absHeight: engine?.absHeight ?? 0,
          }
          : undefined;
        const plan = planAlignMemberMove({
          left: previousLeft,
          top: previousTop,
          position: frame.position,
          isSpan,
          dx: delta.dx,
          dy: delta.dy,
          ...(staticPolicy !== undefined && { staticPolicy }),
          ...(gc !== undefined && { grid: gc }),
          ...(snapInput !== undefined && { snapInput }),
          paddingLeft: frame.paddingLeft,
          paddingTop: frame.paddingTop,
        });
        if (plan.kind === 'noop') continue;
        if (plan.kind === 'convert-absolute') {
          frame.convertPosition('absolute');
        }
        frame.left = plan.left;
        frame.top = plan.top;
        changes.push({
          frameId: memberId,
          parentId,
          previousLeft,
          previousTop,
          left: frame.left,
          top: frame.top,
        });
      }
    }
    if (changes.length > 0) {
      this._syncLockupSelectedAttribute();
      this._refreshThreadConnectors();
    }
    return changes;
  }

  /**
   * `alignChange` 이벤트를 발생시킨다.
   *
   * @param detail - 정렬·분배 완료 상세
   * @returns 없음
   * @throws 없음
   */
  private _dispatchAlignChange(detail: AlignChangeEventDetail): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('alignChange');
    if (!listeners || listeners.size === 0) return;
    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'alignChange',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            alignDetail: detail,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * `alignKeyObjectChange` 이벤트를 발생시킨다.
   *
   * @returns 없음
   * @throws 없음
   */
  private _dispatchAlignKeyObjectChange(): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('alignKeyObjectChange');
    if (!listeners || listeners.size === 0) return;
    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'alignKeyObjectChange',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            alignKeyObjectId: this._alignKeyObjectId,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  private _dispatchLayoutSelection(previousLayouts: LayoutElement[]): void {
    this._syncLockupSelectedAttribute();
    this._autoClearAlignKeyObject();
    this._syncMountPins();
    this._refreshThreadConnectors();
    if (this._dispatching) return;
    const listeners = this._listeners.get('layoutSelectionChange');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'layoutSelectionChange',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            selectedLayouts: [...this._selectedLayouts],
            previousLayouts,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  setMasterAutoOverrideHandler(
    handler: ((req: MasterAutoOverrideRequest) => LayoutFrameElement | null) | null,
  ): void {
    this._masterAutoOverrideHandler = handler;
  }

  _requestMasterAutoOverride(req: MasterAutoOverrideRequest): LayoutFrameElement | null {
    if (this._masterAutoOverrideHandler) {
      return this._masterAutoOverrideHandler(req);
    }
    const host = this._pageEl as unknown as {
      isDocumentHost?: () => boolean;
      data?: import("../types").DocumentData;
      querySelector: <T extends Element = Element>(selector: string) => T | null;
    };
    if (host.isDocumentHost?.() !== true || !host.data) return null;
    const slotPos = resolvePageSlotPos(host.data, req.pageId);
    const res = overrideMasterFrameOnPage(host.data, req.pageId, req.rootMasterOriginId, slotPos);
    if (!res) return null;
    host.data = res.doc;
    const targetCreatedId = res.originToCreatedIdMap.get(req.targetMasterOriginId) ?? res.createdFrameId;
    return host.querySelector<LayoutFrameElement>(`x-layout-frame[id="${targetCreatedId}"]`);
  }

  _dispatchMasterOverrideRequest(detail: { pageId: string; masterOriginId: string }): void {
    const listeners = this._listeners.get('masterOverrideRequest');
    if (!listeners || listeners.size === 0) return;
    for (const listener of listeners) {
      try {
        listener({
          type: 'masterOverrideRequest',
          textFrame: null as unknown as LayoutTextFrameElement,
          controller: null,
          masterOverrideDetail: detail,
        });
      } catch (e) {
        editManagerLogger.error(e);
      }
    }
  }

  _dispatchMasterPrimaryActivateRequest(detail: MasterPrimaryActivateDetail): void {
    const listeners = this._listeners.get('masterPrimaryActivateRequest');
    if (!listeners || listeners.size === 0) return;
    for (const listener of listeners) {
      try {
        listener({
          type: 'masterPrimaryActivateRequest',
          textFrame: null as unknown as LayoutTextFrameElement,
          controller: null,
          masterPrimaryActivateDetail: detail,
        });
      } catch (e) {
        editManagerLogger.error(e);
      }
    }
  }

  /**
   * 컨텍스트 메뉴 이벤트를 디스패치한다.
   *
   * @param detail - 컨텍스트 메뉴 이벤트 상세 정보
   * @internal
   */
  _dispatchContextMenu(detail: ContextMenuEventDetail): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('contextMenu');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'contextMenu',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            contextMenuDetail: detail,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 셀 블록 선택 변경 이벤트를 디스패치한다.
   *
   * `TableKeyboardController._updateSelection`이 셀 블록(mode/anchor/focus)을
   * 변경한 직후 호출한다. 기존 `layoutSelectionChange`와는 독립적으로 동작하며,
   * 셀 블록 메타데이터와 실제 선택된 TD 요소 배열을 전달한다.
   *
   * @param detail - 셀 블록 선택 변경 상세 정보
   * @internal
   */
  _dispatchCellSelectionChange(detail: TableCellSelectionChangeDetail): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('cellSelectionChange');
    if (!listeners || listeners.size === 0) return;

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'cellSelectionChange',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            cellSelectionDetail: detail,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * 이벤트를 발생시킨다.
   */
  private _dispatch(
    type: EditManagerEventType,
    controller: TextEditController | null,
    previousTextFrame?: LayoutTextFrameElement | null,
    previousController?: TextEditController | null,
    extras?: { footnoteId?: string },
  ): void {
    if (type === 'focusChange') {
      this._syncMountPins();
      this._refreshThreadConnectors();
    }
    if (this._dispatching) return;
    const listeners = this._listeners.get(type);
    if (!listeners || listeners.size === 0) return;

    const event: EditManagerEvent = {
      type,
      textFrame: controller ? controller['_textFrame'] as LayoutTextFrameElement : null as unknown as LayoutTextFrameElement,
      controller,
      ...(previousTextFrame !== undefined && { previousTextFrame }),
      ...(previousController !== undefined && { previousController }),
      ...(extras?.footnoteId !== undefined && { footnoteId: extras.footnoteId }),
    };
    if (type === 'styleChange') {
      if (controller) {
        event.style = controller.currentStyle;
        event.pendingStyle = controller.pendingNextStyle;
      } else if (this._focusedNote !== null) {
        // note 표면 — 커밋 DOM 컨트롤러가 없으므로 노트 삽입 스타일/pending으로 채운다
        const noteStyle = this._noteCurrentStyle();
        if (noteStyle !== null) event.style = noteStyle;
        if (this._notePending.pendingNextStyle !== undefined) event.pendingStyle = this._notePending.pendingNextStyle;
      }
    }

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  // ─── Place Gun ───────────────────────────────────────────────

  /**
   * 현재 Place Gun에 장전된 항목 리스트를 반환한다.
   *
   * 리스트의 맨 앞(index 0)이 "다음으로 쏠 항목"이다.
   * 반환되는 배열은 내부 배열의 얕은 복사이므로 안전하게 수정할 수 있다.
   *
   * @returns 장전된 항목 배열 (얕은 복사)
   *
   * @example
   * ```ts
   * const items = manager.placeGunItems;
   * if (items.length > 0) {
   *   console.log('다음 항목:', items[0]?.title);
   * }
   * ```
   */
  get placeGunItems(): PlaceGunItem[] {
    return [...this._placeGunItems];
  }

  /**
   * Place Gun이 일시정지 상태인지 반환한다.
   *
   * `true`이면 장전된 항목이 있어도 클릭 배치가 동작하지 않고
   * 커서도 기본 상태로 유지된다.
   *
   * @returns 일시정지 여부
   */
  get placeGunPaused(): boolean {
    return this._placeGunPaused;
  }

  /**
   * Place Gun이 활성 상태인지 반환한다.
   *
   * 활성 = 항목이 1개 이상 장전되어 있고 일시정지되지 않음.
   * 활성 상태에서만 문서 클릭 시 항목이 배치된다.
   *
   * @returns 활성 여부
   */
  get placeGunActive(): boolean {
    return this._placeGunItems.length > 0 && !this._placeGunPaused;
  }

  /**
   * Place Gun에 항목들을 장전한다.
   *
   * 기존에 장전된 항목은 모두 교체된다. 항목이 1개 이상이면 자동으로
   * PlaceGunController가 생성되어 문서 클릭 리스너가 활성화된다.
   *
   * @param items - 장전할 항목 배열. 빈 배열이면 `unloadPlaceGun()`과 동일.
   *
   * @example
   * ```ts
   * manager.loadPlaceGun([
   *   { contentType: 'text', title: '기사1', sourceId: 'a1', content: '내용...' },
   *   { contentType: 'image', title: '사진1', sourceId: 'i1', content: '/img/1.png' },
   * ]);
   * ```
   */
  loadPlaceGun(items: readonly PlaceGunItem[]): void {
    this._pendingNoteEntries = null;
    if (items.length === 0) {
      this.unloadPlaceGun();
      return;
    }
    this._placeGunItems = [...items];
    this._placeGunPaused = false;
    this._syncPlaceGunController();
    this._dispatchPlaceGunChange();
  }

  /**
   * Place Gun에 장전된 모든 항목을 비운다.
   *
   * 일시정지 상태도 해제되고 PlaceGunController가 제거된다.
   */
  unloadPlaceGun(): void {
    this._pendingNoteEntries = null;
    if (this._placeGunItems.length === 0 && !this._placeGunPaused && !this._placeGunController) return;
    this._placeGunItems = [];
    this._placeGunPaused = false;
    this._syncPlaceGunController();
    this._dispatchPlaceGunChange();
  }

  /**
   * 특정 인덱스의 항목을 제거한다.
   *
   * @param index - 제거할 항목의 0-based 인덱스
   * @throws {RangeError} index가 범위를 벗어나면
   */
  removePlaceGunItem(index: number): void {
    if (index < 0 || index >= this._placeGunItems.length) {
      throw new RangeError(`EditManager.removePlaceGunItem: index ${index}가 범위를 벗어났습니다 (길이: ${this._placeGunItems.length}).`);
    }
    this._placeGunItems.splice(index, 1);
    if (this._placeGunItems.length === 0) {
      this._pendingNoteEntries = null;
    }
    this._syncPlaceGunController();
    this._dispatchPlaceGunChange();
  }

  /**
   * 항목의 순서를 변경한다.
   *
   * `from` 인덱스의 항목을 `to` 인덱스로 이동한다.
   * 맨 위(0)로 옮기면 다음으로 쏠 항목이 된다.
   *
   * @param from - 이동할 항목의 현재 인덱스
   * @param to - 항목의 새 인덱스
   * @throws {RangeError} from 또는 to가 범위를 벗어나면
   *
   * @example
   * ```ts
   * // 3번째 항목을 맨 위로
   * manager.reorderPlaceGunItems(2, 0);
   * ```
   */
  reorderPlaceGunItems(from: number, to: number): void {
    const len = this._placeGunItems.length;
    if (from < 0 || from >= len) {
      throw new RangeError(`EditManager.reorderPlaceGunItems: from ${from}가 범위를 벗어났습니다 (길이: ${len}).`);
    }
    if (to < 0 || to >= len) {
      throw new RangeError(`EditManager.reorderPlaceGunItems: to ${to}가 범위를 벗어났습니다 (길이: ${len}).`);
    }
    if (from === to) return;
    const [item] = this._placeGunItems.splice(from, 1);
    this._placeGunItems.splice(to, 0, item);
    this._dispatchPlaceGunChange();
  }

  /**
   * Place Gun 일시정지 상태를 설정한다.
   *
   * `true`로 설정하면 장전된 항목이 있어도 클릭 배치가 동작하지 않고
   * 커서가 기본 상태로 복원된다. `false`면 다시 배치 가능 상태가 된다.
   *
   * @param paused - 일시정지 여부
   */
  setPlaceGunPaused(paused: boolean): void {
    if (this._placeGunPaused === paused) return;
    this._placeGunPaused = paused;
    this._syncPlaceGunController();
    this._dispatchPlaceGunChange();
  }

  /**
   * 맨 위 항목을 소비하고 반환한다.
   *
   * PlaceGunController가 클릭 배치를 완료한 후 호출된다.
   * 항목이 제거되고 리스트가 갱신되며, 리스트가 비면 컨트롤러가 자동
   * 비활성화된다.
   *
   * @returns 소비된 항목. 장전된 항목이 없거나 일시정지 상태면 `null`.
   * @internal
   */
  _consumePlaceGunItem(): PlaceGunItem | null {
    if (!this.placeGunActive) return null;
    const [item, ...rest] = this._placeGunItems;
    this._placeGunItems = rest;
    this._syncPlaceGunController();
    this._dispatchPlaceGunChange();
    return item ?? null;
  }

  /**
   * Place Gun 배치 계획을 계산한다. 문서를 변경하지 않는다.
   *
   * `targetId`를 이 문서에서 resolve한 뒤 컨트롤러에 위임한다. 프레임/페이지 id만
   * 해석하며(테이블 셀은 id가 없다), contentType과 대상 종류가 맞지 않으면
   * `ok: false` + `unsupported-target`을 반환한다.
   *
   * @param targetId - 대상 프레임(또는 element 패턴의 컨테이너) id
   * @param item - 배치할 PlaceGun 항목
   * @returns 계획. resolve 실패·role/요소 상태에 따라 ok=false 사유를 반환
   * @throws 없음 — 실패는 `ok: false` 사유로 반환한다
   * @example
   * ```ts
   * const plan = manager.planPlaceGunItem('frame-body', articleItem);
   * if (plan.ok && plan.kind === 'text' && plan.missingRoles.length > 0) {
   *   // role 누락 — 호출자 정책에 따라 거부
   * }
   * ```
   */
  planPlaceGunItem(
    targetId: string,
    item: PlaceGunItem,
    options?: { ignoreProjectedLock?: boolean },
  ): PlaceGunContentPlan {
    const target = this._resolvePlaceGunTarget(targetId);
    if (target === null) {
      return { ok: false, reason: 'unknown-target', message: `Unknown target: ${targetId}` };
    }
    if (!this._placeGunController) {
      this._placeGunController = new PlaceGunController(this);
    }
    return this._placeGunController.planItem(target, item, options);
  }

  /**
   * Place Gun 배치를 수행한다. 큐 소비·커서 변경·이벤트 발행을 하지 않는다.
   *
   * headless 호출자는 사람의 Place Gun 큐를 침범하지 않는다 — `placeGunItems`,
   * `placeGunBefore`/`placeGunAfter`, `layoutAdd`, 커서는 모두 클릭 경로 소유다.
   *
   * @param targetId - 대상 프레임(또는 element 패턴의 컨테이너) id
   * @param item - 배치할 PlaceGun 항목
   * @returns 주입 결과. `placed === false`면 문서는 변경되지 않았다
   * @throws 없음 — 실패는 `placed: false`로 반환한다
   * @example
   * ```ts
   * const result = manager.placeGunItem('frame-body', articleItem);
   * if (result.placed) {
   *   // result.affectedFrameIds: contentUid가 기록된 frame id
   * }
   * ```
   */
  placeGunItem(
    targetId: string,
    item: PlaceGunItem,
    options?: { pointMm?: { x: number; y: number } },
  ): PlaceGunPlaceResult {
    const kind: PlaceGunPlaceResult['kind'] =
      item.contentType === 'text' ? 'text'
        : item.contentType === 'image' ? 'image'
          : item.contentType === 'element' ? 'element'
            : item.contentType === 'story' ? 'story'
              : 'style';

    const target = this._resolvePlaceGunTarget(targetId);
    if (target === null) {
      return {
        placed: false, kind, subType: item.subType, mode: 'unsupported',
        sourceId: item.sourceId, affectedFrameIds: [], createdFrameIds: [], missingRoles: [],
      };
    }
    if (!this._placeGunController) {
      this._placeGunController = new PlaceGunController(this);
    }
    return this._placeGunController.placeItem(target, item, options);
  }

  /**
   * `targetId`를 문서에서 프레임 또는 페이지 요소로 resolve한다.
   *
   * @param targetId - 대상 id
   * @returns resolve된 요소. 실패 시 `null`
   * @throws 없음 — 미존재 id는 `null`로 반환한다
   */
  private _resolvePlaceGunTarget(targetId: string): PlaceGunTargetElement | null {
    // 독립 페이지 호스트는 자기 자신이 조회 루트라 querySelector로 잡히지 않는다.
    if (this.pageEl instanceof LayoutPageElement && this.pageEl.id === targetId) {
      return this.pageEl;
    }
    const el = this.pageEl.querySelector(`#${CSS.escape(targetId)}`);
    if (el instanceof LayoutFrameElement || el instanceof LayoutPageElement) return el;
    return null;
  }

  /**
   * 현재 장전/일시정지 상태에 따라 PlaceGunController를 동기화한다.
   *
   * `placeGunActive`가 true면 컨트롤러를 생성/활성화하고,
   * false면 컨트롤러를 비활성화한다.
   */
  private _syncPlaceGunController(): void {
    if (this.placeGunActive) {
      if (!this._placeGunController) {
        this._placeGunController = new PlaceGunController(this);
      }
      this._placeGunController.attach();
    } else {
      if (this._placeGunController) {
        this._placeGunController.detach();
      }
    }
  }

  /**
   * `placeGunChange` 이벤트를 발생시킨다.
   */
  private _dispatchPlaceGunChange(): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('placeGunChange');
    if (!listeners || listeners.size === 0) return;

    const detail: PlaceGunChangeEventDetail = {
      items: [...this._placeGunItems],
      paused: this._placeGunPaused,
    };

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'placeGunChange',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            placeGunDetail: detail,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * `placeGunBefore` 이벤트를 발생시킨다.
   * PlaceGunController가 항목을 주입하기 직전에 호출한다.
   *
   * @param item - 주입할 Place Gun 항목
   * @param frame - 주입 대상 frame 요소
   * @internal
   */
  _dispatchPlaceGunBefore(item: PlaceGunItem, frame: HTMLElement): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('placeGunBefore');
    if (!listeners || listeners.size === 0) return;

    const detail: PlaceGunBeforeEventDetail = { item, frame };

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'placeGunBefore',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            placeGunBeforeDetail: detail,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * `placeGunAfter` 이벤트를 발생시킨다.
   * PlaceGunController가 항목 주입을 완료한 직후에 호출한다.
   *
   * @param item - 주입된 Place Gun 항목
   * @param frame - 주입 대상 frame 요소
   * @param success - 주입 성공 여부
   * @internal
   */
  _dispatchPlaceGunAfter(item: PlaceGunItem, frame: HTMLElement, success: boolean): void {
    if (this._dispatching) return;
    const listeners = this._listeners.get('placeGunAfter');
    if (!listeners || listeners.size === 0) return;

    const detail: PlaceGunAfterEventDetail = { item, frame, success };

    this._dispatching = true;
    try {
      for (const listener of listeners) {
        try {
          listener({
            type: 'placeGunAfter',
            textFrame: null as unknown as LayoutTextFrameElement,
            controller: null,
            placeGunAfterDetail: detail,
          });
        } catch (e) {
          editManagerLogger.error(e);
        }
      }
    } finally {
      this._dispatching = false;
    }
  }

  /**
   * Tab/Shift+Tab 키로 편집 가능한 요소 사이를 순환 이동한다.
   *
   * 현재 편집 모드에 따라 동작 대상이 결정된다:
   * - **텍스트 편집 모드** (`textEditMode === true`): 문서 내 편집 가능한
   *   모든 `LayoutTextFrameElement`를 zIndex 오름차순으로 평탄화한 뒤,
   *   현재 포커스된 단락의 다음/이전 단락으로 포커스를 이동한다.
   *   `focusTextFrame()`를 호출해 `editableText` 활성화, 부모 frame 자동 선택,
   *   `focusChange` 이벤트 발생을 한 번에 수행한다.
   * - **레이아웃 편집 모드** (그 외): 문서 내 선택 가능한 모든 `LayoutFrameElement`를
   *   zIndex 오름차순으로 평탄화한 뒤, 현재 선택된 마지막 frame의 다음/이전 frame로
   *   단일 선택을 이동한다. `selectLayout()`을 호출해 기존 선택을 모두 해제하고
   *   대상만 선택하며 `layoutSelectionChange` 이벤트를 발생시킨다.
   *   Tab은 항상 단일 선택이므로 `_setMultiSelect(true)`를 호출하지 않는다.
   *
   * 인쇄 모드 또는 삽입 모드에서는 동작하지 않고 `false`를 반환한다.
   * 후보가 하나도 없으면 `false`를 반환한다.
   *
   * @param shiftKey - `true`면 Shift+Tab (역방향), `false`면 Tab (순방향)
   * @returns 이동 성공 여부. 가드 조건 미충족 또는 후보 없음 시 `false`
   */
  navigateByTab(shiftKey: boolean): boolean {
    // 삽입 모드에서는 Tab 동작을 수행하지 않는다.
    if (this._insertMode !== null) return false;

    const isTextMode = this._textEditMode;
    const isImageMode = this._imageEditMode;

    let clearedCellSelection = false;
    for (const t of queryAllAcrossLightAndShadow(this._pageEl as HTMLElement, 'x-layout-table')) {
      const kc = (t as unknown as { keyboardController?: { selection: TableCellSelection | null } }).keyboardController;
      if (kc?.selection) {
        kc.selection = null;
        (t as unknown as { _renderSelectionOverlay: (sel: null) => void })._renderSelectionOverlay(null);
        clearedCellSelection = true;
      }
    }
    if (clearedCellSelection) {
      this._dispatchCellSelectionChange({
        selection: null,
        selectedCells: [],
        source: 'keyboard',
      });
    }

    if (isImageMode) {
      // 이미지 편집 모드: 편집 가능한 이미지를 순회하며 포커스를 이동한다.
      const candidates: LayoutImageElement[] = [];
      this._flattenImages(this._pageEl as unknown as LayoutElement, candidates);
      if (candidates.length === 0) return false;

      const current = this._focusedImage;
      const currentIdx = current ? candidates.indexOf(current) : -1;

      const nextIdx = shiftKey
        ? (currentIdx <= 0 ? candidates.length - 1 : currentIdx - 1)
        : (currentIdx < 0 ? 0 : (currentIdx + 1) % candidates.length);

      this.focusImage(candidates[nextIdx]);
      return true;
    }

    if (isTextMode) {
      const noteHost = this._focusedNote !== null
        ? (this.getNoteBlockCoverages(this._focusedNote.footnoteId)[0]?.frameElement ?? null)
        : null;
      const current = this.focusedTextFrame
        ?? (noteHost instanceof LayoutTextFrameElement ? noteHost : null);
      if (current) {
        const td = current.closest('x-layout-td') as LayoutTableCellElement | null;
        if (td) {
          const table = td.closest('x-layout-table') as LayoutTableElement | null;
          const kc = table?.keyboardController;
          if (table && kc && kc.handleTab(shiftKey)) {
            return true;
          }
        }
      }

      const rawCandidates: LayoutTextFrameElement[] = [];
      this._flattenTextFrames(this._pageEl as unknown as LayoutElement, rawCandidates);
      const candidates = rawCandidates.filter(
        (tf) => tf === current || !this._isEmptyTrailingThreadFrame(tf),
      );
      if (candidates.length === 0) return false;

      let currentIdx = current ? candidates.indexOf(current) : -1;
      if (currentIdx < 0 && noteHost !== null) {
        // 표 스트림 각주에 포커스가 있는 경우, 표 요소 이후(또는 이전)의 텍스트 프레임으로 이어간다.
        const pos = candidates.findIndex(
          (tf) => (noteHost.compareDocumentPosition(tf) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
        );
        if (!shiftKey) {
          currentIdx = pos >= 0 ? pos - 1 : candidates.length - 1;
        } else {
          currentIdx = pos >= 0 ? pos : 0;
        }
      }

      const nextIdx = shiftKey
        ? (currentIdx <= 0 ? candidates.length - 1 : currentIdx - 1)
        : (currentIdx < 0 ? 0 : (currentIdx + 1) % candidates.length);

      const nextPara = candidates[nextIdx];
      // 스레드 프레임의 Tab 이관 커서 (결함 E): 컨트롤러가 처음 만들어지는
      // 프레임의 기본 커서는 0이지만, 스레드 프레임의 0은 자기 coverage
      // [contentFrom, ...) 밖 체인 시작점이다 — 그대로 타이핑하면 (a) 삽입이
      // 체인 0 시작 위치에 씌워지고 (b) 커서가 자기 범위 밖 상태로 커밋 흐름의
      // 이관을 유발 — 사용자 보고 "Tab으로 다음 문단에 가서 타이핑을 쭉 하면
      // 커서가 첫 스레드로 넘어감" (실측: vpage-0 커서 500 → Tab → vpage-1
      // 커서 0). Tab 이관은 스레드 프레임의 커서를 자기 coverage 시작
      // (contentFrom)으로 지정한다 — 비-스레드는 기존 동작(커서 지정 없음).
      const nextModel = nextPara.model;
      const nextOffset = nextModel?.isThreadtextFrame ? (nextModel.contentFrom ?? 0) : undefined;
      if (nextOffset !== undefined) {
        this.focusTextFrame(nextPara, { cursorOffset: nextOffset });
      } else {
        this.focusTextFrame(nextPara);
      }
      return true;
    } else {
      // 레이아웃 편집 모드: 선택 가능한 frame 평탄화 (위와 동일한 캐스트 사유).
      // 빈 셀(TD 자체)도 후보에 포함된다 — _flattenTableFramees가 TD를 넣는다.
      const candidates: LayoutElement[] = [];
      this._flattenFramees(this._pageEl as unknown as LayoutElement, candidates);
      if (candidates.length === 0) return false;

      const current = this._selectedLayouts.length > 0
        ? this._selectedLayouts[this._selectedLayouts.length - 1]
        : null;

      // 후보를 lockup 단위로 묶는다. lockup 멤버를 개별 필터링하면 current가
      // 사라져 currentIdx가 -1이 되고(항상 첫/마지막으로 점프), 빈 표 셀까지
      // 필터링된다. 유닛은 첫 멤버 위치에 한 번만 만들고, 선택 시 멤버 전원을
      // 선택한다. 비-lockup 후보(빈 표 셀 포함)는 단일 유닛으로 유지한다.
      type TabUnit = { elements: LayoutElement[] };
      const units: TabUnit[] = [];
      const lockupUnitIndex = new Map<string, number>();
      for (const candidate of candidates) {
        const lockup = candidate instanceof LayoutFrameElement && candidate.id
          ? this.getLockupOfFrame(candidate.id)
          : undefined;
        if (!lockup) {
          units.push({ elements: [candidate] });
          continue;
        }
        // 잠긴 유닛은 Tab 후보에서 제외한다 — 부분 선택을 만들지 않는다(§14.3).
        if (this.isLockupLocked(lockup.uid)) continue;
        if (lockupUnitIndex.has(lockup.uid)) continue;
        const members = this.getLockupMembers(lockup.uid);
        lockupUnitIndex.set(lockup.uid, units.length);
        units.push({ elements: members.length >= 2 ? members : [candidate] });
      }
      if (units.length === 0) return false;

      let currentIdx = -1;
      if (current instanceof LayoutFrameElement && current.id) {
        const currentLockup = this.getLockupOfFrame(current.id);
        if (currentLockup) currentIdx = lockupUnitIndex.get(currentLockup.uid) ?? -1;
      }
      if (currentIdx < 0 && current) {
        currentIdx = units.findIndex(unit => unit.elements.includes(current));
      }

      const nextIdx = shiftKey
        ? (currentIdx <= 0 ? units.length - 1 : currentIdx - 1)
        : (currentIdx < 0 ? 0 : (currentIdx + 1) % units.length);

      const nextUnit = units[nextIdx];
      if (!nextUnit) return false;
      if (nextUnit.elements.length >= 2) {
        this._setMultiSelect(false);
        this.selectLayout(nextUnit.elements);
        return true;
      }
      // Tab은 항상 단일 선택 — _setMultiSelect(true) 호출 없이 selectLayout만 호출.
      const firstElement = nextUnit.elements[0];
      if (firstElement === undefined) return false;
      this.selectLayout(firstElement);
      return true;
    }
  }

  /**
   * 형제 요소들을 zIndex 오름차순으로 안정 정렬한다.
   *
   * `frame.zIndex` getter를 사용하여 role override(ad=91000, header=91001)가
   * 정렬 순서에 반영되도록 한다. 동일한 zIndex를 가진 요소는 원래 순서를 유지한다.
   * (ECMAScript 2019 이후 `Array.prototype.sort`는 안정 정렬을 보장한다.)
   *
   * @param items - 정렬할 형제 요소 배열 (frame/textFrame/image/table 혼합 가능)
   * @returns zIndex 오름차순으로 정렬된 새 배열 (원본 불변)
   */
  private _sortSiblings<T extends { zIndex: number }>(items: readonly T[]): T[] {
    return [...items].sort((a, b) => a.zIndex - b.zIndex);
  }

  /**
   * 컨테이너 하위의 모든 선택 가능한 frame와 빈 셀 TD를 평탄화하여 수집한다.
   *
   * Pre-order DFS로 순회하며, 각 컨테이너의 자식을 `_sortSiblings`로 zIndex 정렬한다.
   * - `LayoutFrameElement`이고 `isFrameSelectable` 통과 시 result에 추가.
   *   단, 부모 frame가 lock 상태가 아니면 자식으로 재귀 (lock은 조상 lock을 통해
   *   `isFrameSelectable`/`isFrameEditable`이 자동으로 차단하므로, lock된 frame의
   *   자식도 `isFrameSelectable`에서 걸러짐).
   * - `LayoutTableElement` → `_flattenTableFramees`로 위임.
   * - `LayoutTextFrameElement`, `LayoutImageElement` → 건너뜀.
   *
   * @param container - 순회할 컨테이너 (document 또는 frame)
   * @param result - 수집 결과를 누적할 배열
   */
  private _flattenFramees(container: LayoutElement | FlattenContainer, result: LayoutElement[]): void {
    const sorted = this._sortSiblings(container.items);
    for (const child of sorted) {
      if (child instanceof LayoutFrameElement) {
        if (this.isFrameSelectable(child)) {
          result.push(child);
        }
        // lock 여부와 무관하게 자식으로 재귀 — 자식이 선택 가능하면 수집해야 함.
        // 단, lock된 frame의 자식은 isFrameSelectable이 조상 lock을 검사하므로 자동 제외됨.
        this._flattenFramees(child, result);
      } else if (child instanceof LayoutTableElement) {
        this._flattenTableFramees(child, result);
      } else if (child.localName === 'x-layout-page' || child.localName === 'x-layout-document') {
        this._flattenFramees(child as unknown as FlattenContainer, result);
      }
    }
  }

  /**
   * 컨테이너 하위의 모든 편집 가능한 textFrame를 평탄화하여 수집한다.
   *
   * Pre-order DFS로 순회하며, 각 컨테이너의 자식을 `_sortSiblings`로 zIndex 정렬한다.
   * - `LayoutTextFrameElement`이고 `isTextFrameEditable` 통과 시 result에 추가.
   * - `LayoutFrameElement` → 자식으로 재귀 (하위에 textFrame가 있을 수 있음).
   * - `LayoutTableElement` → `_flattenTableTextFrames`로 위임.
   * - `LayoutImageElement` → 건너뜀.
   *
   * @param container - 순회할 컨테이너 (document 또는 frame)
   * @param result - 수집 결과를 누적할 배열
   */
  private _flattenTextFrames(container: LayoutElement | FlattenContainer, result: LayoutTextFrameElement[]): void {
    const sorted = this._sortSiblings(container.items);
    for (const child of sorted) {
      if (child instanceof LayoutTextFrameElement) {
        if (this.isTextFrameEditable(child)) {
          result.push(child);
        }
      } else if (child instanceof LayoutFrameElement) {
        this._flattenTextFrames(child, result);
      } else if (child instanceof LayoutTableElement) {
        this._flattenTableTextFrames(child, result);
      } else if (child.localName === 'x-layout-page' || child.localName === 'x-layout-document') {
        this._flattenTextFrames(child as unknown as FlattenContainer, result);
      }
    }
  }

  /**
   * 컨테이너 하위의 모든 편집 가능한 이미지를 평탄화하여 수집한다.
   *
   * `_flattenTextFrames`와 동일한 Pre-order DFS + zIndex 정렬 순회를 따른다.
   * Tab/Shift+Tab으로 이미지 편집 포커스를 순회할 때 사용된다.
   *
   * @param container - 순회할 컨테이너 (document 또는 frame)
   * @param result - 수집 결과를 누적할 배열
   */
  private _flattenImages(container: LayoutElement | FlattenContainer, result: LayoutImageElement[]): void {
    const sorted = this._sortSiblings(container.items);
    for (const child of sorted) {
      if (child instanceof LayoutImageElement) {
        if (this.isImageEditable(child)) {
          result.push(child);
        }
      } else if (child instanceof LayoutFrameElement) {
        this._flattenImages(child, result);
      } else if (child instanceof LayoutTableElement) {
        this._flattenTableImages(child, result);
      } else if (child.localName === 'x-layout-page' || child.localName === 'x-layout-document') {
        this._flattenImages(child as unknown as FlattenContainer, result);
      }
    }
  }

  /**
   * 표 내부의 모든 편집 가능한 이미지를 평탄화하여 수집한다.
   *
   * `_flattenTableTextFrames`와 동일하게 `table.gridResolution`의 placements를
   * (gridRow, gridCol) 오름차순으로 정렬하여 각 셀 frame 하위의 이미지를 수집한다.
   *
   * @param table - 순회할 표 요소
   * @param result - 수집 결과를 누적할 배열
   */
  private _flattenTableImages(table: LayoutTableElement, result: LayoutImageElement[]): void {
    const grid = table.gridResolution;
    if (!grid || grid.placements.length === 0) return;

    const sortedPlacements = [...grid.placements].sort(
      (a, b) => a.gridRow - b.gridRow || a.gridCol - b.gridCol,
    );

    for (const placement of sortedPlacements) {
      const td = this._findTdAt(table, placement.gridRow, placement.gridCol);
      if (!td) continue;
      const frame = td.items[0];
      if (!frame) continue;
      this._flattenImages(frame, result);
    }
  }

  /**
   * 표 내부의 모든 선택 가능한 frame와 빈 셀 TD를 평탄화하여 수집한다.
   *
   * `table.gridResolution`의 placements를 (gridRow, gridCol) 오름차순으로 정렬한 뒤,
   * 각 placement에 해당하는 TD를 찾아 첫 번째 frame를 후보로 검사한다.
   * - frame가 존재하고 `isFrameSelectable` 통과 시 result에 추가.
   * - frame가 없는 빈 셀이면 TD 자체를 result에 추가한다. 빈 셀은 TD 자체가
   *   선택 대상이므로(클릭 시 `selectLayout(td)`), Tab 순환에서도 동일하게
   *   TD를 후보로 포함해야 빈 셀로 이동할 수 있다.
   * - `_flattenFramees(frame, result)` 호출로 frame 하위의 모든 frame를 수집한다.
   *   (중첩 frame 및 중첩 table은 `_flattenFramees`가 내부적으로 처리한다.)
   *
   * @example
   * // 2×2 표에서 (0,0)에만 frame가 있는 경우 수집 순서:
   * // [(0,0)의 frame, (0,1)의 TD, (1,0)의 TD, (1,1)의 TD]
   *
   * @param table - 순회할 표 요소
   * @param result - 수집 결과를 누적할 배열
   */
  private _flattenTableFramees(table: LayoutTableElement, result: LayoutElement[]): void {
    const grid = table.gridResolution;
    if (!grid || grid.placements.length === 0) return;

    const sortedPlacements = [...grid.placements].sort(
      (a, b) => a.gridRow - b.gridRow || a.gridCol - b.gridCol,
    );

    for (const placement of sortedPlacements) {
      const td = this._findTdAt(table, placement.gridRow, placement.gridCol);
      if (!td) continue;
      const frame = td.items[0];
      if (!frame) {
        if (this.isFrameSelectable(td)) result.push(td);
        continue;
      }

      if (this.isFrameSelectable(frame)) {
        result.push(frame);
      }
      // _flattenFramees already handles nested frames AND nested tables (LayoutTableElement
      // children are dispatched to _flattenTableFramees). No explicit nested-table loop needed.
      this._flattenFramees(frame, result);
    }
  }

  /**
   * 표 내부의 모든 편집 가능한 textFrame를 평탄화하여 수집한다.
   *
   * `table.gridResolution`의 placements를 (gridRow, gridCol) 오름차순으로 정렬한 뒤,
   * 각 placement에 해당하는 TD를 찾아 첫 번째 frame의 하위 textFrame를 검사한다.
   * - `_flattenTextFrames(frame, result)` 호출로 frame 하위의 모든 textFrame를 수집한다.
   *   (중첩 frame 및 중첩 table은 `_flattenTextFrames`가 내부적으로 처리한다.)
   *
   * @param table - 순회할 표 요소
   * @param result - 수집 결과를 누적할 배열
   */
  private _flattenTableTextFrames(table: LayoutTableElement, result: LayoutTextFrameElement[]): void {
    const grid = table.gridResolution;
    if (!grid || grid.placements.length === 0) return;

    const sortedPlacements = [...grid.placements].sort(
      (a, b) => a.gridRow - b.gridRow || a.gridCol - b.gridCol,
    );

    for (const placement of sortedPlacements) {
      const td = this._findTdAt(table, placement.gridRow, placement.gridCol);
      if (!td) continue;
      const frame = td.items[0];
      if (!frame) continue;

      // _flattenTextFrames already collects textFrames from frame.items AND handles
      // nested frames/tables. No explicit textFrame or nested-table loop needed.
      this._flattenTextFrames(frame, result);
    }
  }

  /**
   * 표에서 지정된 (gridRow, gridCol) 좌표에 해당하는 TD를 찾는다.
   *
   * `table.items`는 TR 배열이며, 각 TR의 `items`는 TD 배열이다.
   * placement의 gridRow로 TR을 찾고, 해당 TR의 TD 중 cellLabels가
   * placement 좌표를 포함하는 TD를 반환한다.
   *
   * @param table - 검색할 표 요소
   * @param gridRow - placement의 시작 행 인덱스
   * @param gridCol - placement의 시작 열 인덱스
   * @returns 해당 좌표의 TD 요소, 찾지 못하면 null
   */
  private _findTdAt(table: LayoutTableElement, gridRow: number, gridCol: number): LayoutTableCellElement | null {
    const tr = table.items[gridRow];
    if (!tr) return null;
    const targetLabel = this._coordToLabel(gridRow, gridCol);
    for (const td of tr.items) {
      if (td.cellLabels.includes(targetLabel)) return td;
    }
    for (const td of tr.items) {
      if (td.cellLabel === targetLabel) return td;
    }
    // fallback: 첫 번째 TD (gridResolution과 DOM이 불일치하는 극단적 케이스)
    return tr.items[0] ?? null;
  }

  /**
   * (row, col) 좌표를 셀 라벨(A1, B2, ...)로 변환한다.
   *
   * @param row - 행 인덱스 (0부터)
   * @param col - 열 인덱스 (0부터)
   * @returns 셀 라벨 문자열
   */
  private _coordToLabel(row: number, col: number): string {
    const ASCII_UPPER_A_CODE = 65;
    const ALPHABET_RADIX = 26;
    let label = '';
    let n = row;
    do {
      label = String.fromCharCode(ASCII_UPPER_A_CODE + (n % ALPHABET_RADIX)) + label;
      n = Math.floor(n / ALPHABET_RADIX) - 1;
    } while (n >= 0);
    return `${label}${col + 1}`;
  }
}
