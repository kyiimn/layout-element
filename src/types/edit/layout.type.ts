import type { InsertMode } from "./insert.type";
import type { FrameRole, FrameBorderRadius, FrameLineStyle } from "@/types/layout";
import type { LayoutFrameElement } from "@/components/layout/frame.element";
import type { LayoutPageElement } from "@/components/layout/page.element";
import type { LayoutTableCellElement } from "@/components/layout/td.element";
import type { LayoutImageElement } from "@/components/layout/image.element";
import type { ImageObjectFit } from "@/types/layout/image.type";
import type { AlignKind, DistributeKind, AlignReference, AlignStaticPolicy } from "@/engine/align-distribute";

/**
 * 레이아웃 편집 모드의 동작 타입.
 *
 * - `'move'`: 기본 이동 모드. 드래그하여 frame를 현재 부모 내에서 이동한다.
 *   부모 경계를 벗어날 수 없으며, static 모드에서는 컬럼/라인 스냅이 적용된다.
 * - `'reparent'`: 부모 변경 모드. 드래그 중 부모 경계를 무시하고 자유롭게
 *   이동하며, mouseup 시 커서 위치의 컨테이너로 frame를 reparenting한다.
 *   이를 통해 frame를 다른 frame 안으로 넣거나, 부모 밖으로 빼낼 수 있다.
 */
export type LayoutEditType = 'move' | 'reparent';

/**
 * 레이아웃 편집 모드 설정.
 *
 * `true`는 `{ type: 'move' }`와 동일하며, 하위 호환성을 보장한다.
 * `false`는 편집 모드 비활성화.
 */
export type LayoutEditModeConfig = {
  /** 편집 동작 타입 */
  type: LayoutEditType;
};

/**
 * `layoutEditMode` setter 입력 타입.
 *
 * - `true`  → `{ type: 'move' }` (기본 이동 모드)
 * - `false` → 편집 모드 비활성화
 * - `{ type: 'move' | 'reparent' }` → 지정한 타입으로 활성화
 */
export type LayoutEditModeInput = boolean | LayoutEditModeConfig;

/**
 * 편집 모드 상태 스냅샷.
 *
 * `modeChange` 이벤트의 payload로 전달되며, 전환 전후의 모드 상태를 담는다.
 * 네 모드(text/layout/image/insert)는 동시에 하나만 활성화될 수 있으며,
 * 나머지는 항상 비활성화 상태이다.
 */
export type EditModeState = {
  /** 텍스트 편집 모드 활성 여부 */
  textEditMode: boolean;
  /** 레이아웃 편집 모드 활성 여부 */
  layoutEditMode: boolean;
  /** 레이아웃 편집 모드의 동작 타입 (layoutEditMode가 false여도 유지됨) */
  layoutEditType: LayoutEditType;
  /** 이미지 편집 모드 활성 여부 */
  imageEditMode: boolean;
  /** 삽입 모드. `null`이면 비활성화 */
  insertMode: InsertMode | null;
};

/**
 * 레이아웃 요소 추가 이벤트 상세 정보.
 *
 * `layoutAdd` 이벤트는 레이아웃 요소(frame, textFrame, image)가 DOM에 추가될 때 발생한다.
 * 삽입 모드, reparent, 프로그래밍 방식(`appendChildData`) 모두 포함한다.
 */
export type LayoutAddEventDetail = {
  /** 추가된 요소 (LayoutFrameElement | LayoutTextFrameElement | LayoutImageElement) */
  element: HTMLElement;
  /** 추가된 요소의 부모 컨테이너 (LayoutPageElement | LayoutFrameElement) */
  container: HTMLElement;
  /** 추가 방식 */
  source: 'insert' | 'reparent' | 'programmatic';
};

/**
 * 레이아웃 요소 제거 이벤트 상세 정보.
 *
 * `layoutRemove` 이벤트는 레이아웃 요소(frame, textFrame, image)가 DOM에서 제거될 때 발생한다.
 * reparent 시 이전 컨테이너에서 제거되는 경우와 프로그래밍 방식 제거 모두 포함한다.
 */
export type LayoutRemoveEventDetail = {
  /** 제거된 요소 (LayoutFrameElement | LayoutTextFrameElement | LayoutImageElement) */
  element: HTMLElement;
  /** 제거되기 전 부모 컨테이너 (LayoutPageElement | LayoutFrameElement) */
  previousContainer: HTMLElement;
  /** 제거 방식 */
  source: 'reparent' | 'programmatic';
};

/**
 * Frame 속성 변경 이벤트에서 변경된 속성을 식별하는 타입.
 *
 * `framePropertyChange` 이벤트의 `property` 필드로 사용되며,
 * 어떤 속성이 변경되었는지 리스너에 알려준다.
 */
export type FramePropertyName = 'role' | 'contentUid' | 'groupMember' | 'priority' | 'zIndex' | 'visible' | 'lock' | 'styleName' | 'masterLayer' | 'allowMasterOverride' | 'primaryFlow' | 'borderRadius' | 'shape' | 'lineStyle';

/**
 * 컨텍스트 메뉴 이벤트 상세 정보.
 *
 * `contextMenu` 이벤트는 frame 또는 document에서 우클릭(`contextmenu` DOM 이벤트) 시 발생한다.
 * 선택 룰에 따라 우클릭한 요소의 선택 상태를 갱신한 후 디스패치된다.
 *
 * @example
 * ```ts
 * layoutDocEl.editManager.addEventListener('contextMenu', (event) => {
 *   const detail = event.contextMenuDetail!;
 *   console.log('우클릭한 요소:', detail.element);
 *   console.log('마우스 위치:', detail.mouseX, detail.mouseY);
 *   console.log('현재 선택된 요소들:', detail.selectedLayouts);
 * });
 * ```
 */
export type ContextMenuEventDetail = {
  /** 우클릭이 발생한 요소 (frame 또는 document). `null`이면 빈 공간 우클릭 */
  element: LayoutFrameElement | LayoutPageElement | LayoutTableCellElement | null;
  /** 뷰포트 기준 마우스 X 좌표 (clientX) */
  mouseX: number;
  /** 뷰포트 기준 마우스 Y 좌표 (clientY) */
  mouseY: number;
  /** 이벤트 발생 시 선택된 레이아웃 요소들 (선택 갱신 후) */
  selectedLayouts: (LayoutFrameElement | LayoutTableCellElement)[];
  /** 마스터 투영 프레임 우클릭 시 원본 마스터 프레임 ID */
  masterOriginId?: string;
  /** 마스터 투영 프레임 우클릭 시 최상위(root) 원본 마스터 프레임 ID */
  rootMasterOriginId?: string;
  /** 마스터 투영 프레임의 잠금 해제(Override) 허용 여부 */
  allowMasterOverride?: boolean;
  /** 마스터 투영 프레임 우클릭 시 대상 페이지 ID */
  pageId?: string;
  /** 각주/미주 밴드 우클릭 시 대상 노트 ID (본문 마커 이동 액션용) */
  footnoteId?: string;
  /** 본문 상호 참조 블록 우클릭 시 대상 참조 ID (대상 이동 액션용) */
  crossReferenceId?: string;
};

/**
 * Place Gun / 호스트 자동 Override 요청 상세 정보.
 */
export type MasterAutoOverrideRequest = {
  pageId: string;
  rootMasterOriginId: string;
  targetMasterOriginId: string;
};

/**
 * Primary Text/Image Frame 클릭·더블클릭 활성화 요청 상세 정보.
 */
export type MasterPrimaryActivateDetail = {
  pageId: string;
  rootMasterOriginId: string;
  targetMasterOriginId: string;
  kind: 'text' | 'image';
  clientX: number;
  clientY: number;
};

/**
 * Frame 속성 변경 이벤트 상세 정보.
 *
 * `framePropertyChange` 이벤트는 frame의 의미적 속성(role, groupMember, priority)이
 * 프로그래밍 방식으로 변경될 때 발생한다. DOM 속성(attribute)만 변경된 경우에는
 * 발생하지 않는다.
 *
 * @example
 * ```ts
 * layoutDocEl.editManager.addEventListener('framePropertyChange', (event) => {
 *   const { frame, property, oldValue, newValue } = event.framePropertyDetail!;
 *   console.log(`${frame.id}.${property}: ${oldValue} → ${newValue}`);
 * });
 * ```
 */
export type FramePropertyChangeEventDetail = {
  /** 속성이 변경된 frame 요소 */
  frame: HTMLElement;
  /** 변경된 속성명 */
  property: FramePropertyName;
  /** 변경 전 값 */
  oldValue: FrameRole | FrameBorderRadius | FrameLineStyle | string[] | number | string | boolean | undefined;
  /** 변경 후 값 */
  newValue: FrameRole | FrameBorderRadius | FrameLineStyle | string[] | number | string | boolean | undefined;
};

/**
 * 이미지 속성 변경 이벤트에서 변경된 속성을 식별하는 타입.
 *
 * `imagePropertyChange` 이벤트의 `property` 필드로 사용되며,
 * 어떤 속성이 변경되었는지 리스너에 알려준다.
 */
export type ImagePropertyName = 'x' | 'y' | 'width' | 'height' | 'objectFit' | 'flipX' | 'flipY' | 'rotation';

/**
 * 이미지 속성 변경 이벤트 상세 정보.
 *
 * `imagePropertyChange` 이벤트는 이미지 편집 모드(ImageEditController)의
 * 드래그/휠 조작으로 이미지의 위치(x/y), 크기(width/height), objectFit이
 * 변경될 때 발생한다.
 *
 * @example
 * ```ts
 * layoutDocEl.editManager.addEventListener('imagePropertyChange', (event) => {
 *   const detail = event.imagePropertyDetail!;
 *   console.log(`${detail.property}: ${detail.oldValue} → ${detail.newValue}`);
 * });
 * ```
 */
export type ImagePropertyChangeEventDetail = {
  /** 속성이 변경된 이미지 요소 */
  image: LayoutImageElement;
  /** 변경된 속성명 */
  property: ImagePropertyName;
  /** 변경 전 값 */
  oldValue: number | boolean | ImageObjectFit | undefined;
  /** 변경 후 값 */
  newValue: number | boolean | ImageObjectFit | undefined;
  /**
   * 변경 원인.
   * - `'drag'`: 이미지 편집 모드 드래그 (x/y)
   * - `'wheel'`: 이미지 편집 모드 휠 (width/height)
   * - `'programmatic'`: 프로그래밍 방식 setter 호출
   */
  source: 'drag' | 'wheel' | 'programmatic';
};

/**
 * lockup 변경 이벤트 상세 정보.
 *
 * `lockupChange` 이벤트는 `EditManager.createLockup`/`disbandLockup`과
 * lockup 단위 구조 변경(reparent/position/z 재정렬)이 문서 데이터를 1회
 * 커밋한 뒤 발생한다.
 *
 * @example
 * ```ts
 * manager.addEventListener('lockupChange', (event) => {
 *   const detail = event.lockupDetail!;
 *   if (detail.operation === 'create') console.log(detail.uid, detail.memberIds);
 * });
 * ```
 */
export type LockupChangeEventDetail = {
  /** 변경 종류 */
  operation: 'create' | 'update' | 'delete';
  /** lockup id */
  uid: string;
  /** 변경 후 부모 id */
  parentId: string;
  /** 변경 후 멤버 id 목록 (부모 children 순서) */
  memberIds: string[];
  /** 변경 전 멤버 id 목록 (update/delete에서 유용) */
  previousMemberIds?: string[];
  /** 변경 전 부모 id (reparent에서 유용) */
  previousParentId?: string;
};

/**
 * 프레임 겹침 순서 변경 방향.
 *
 * `EditManager.reorderSelectedLayouts`의 입력이며, UI(리본/컨텍스트 메뉴/단축키)는
 * 방향 값만 전달한다. 정책 계산은 엔진(`buildZOrderDocument`)이 소유한다.
 */
export type ZIndexOrder = 'bring-to-front' | 'bring-forward' | 'send-backward' | 'send-to-back' | 'reposition' | 'normalize';

/**
 * z-order 변경 그룹 — 부모(또는 걸침 스코프)별 1개.
 *
 * 하나의 사용자 명령이 서로 다른 부모의 프레임을 함께 변경할 수 있으므로
 * (`getTopLevelDragTargets()`가 여러 페이지/컨테이너를 포함할 수 있다) 그룹으로
 * 나눠 전달한다. `memberIds`는 이동 대상뿐 아니라 스왑으로 z가 바뀐 형제까지
 * 포함한다.
 */
export type ZOrderChangeGroup = {
  /** 대상의 부모 컨테이너 id (페이지 또는 프레임) */
  parentId: string;
  /** z가 변경된 프레임 id 전체 (이동 대상 + 스왑된 형제 포함) */
  memberIds: string[];
  /** 관여 면 번호 — 걸침 프레임이 포함된 그룹만 채움, 일반 그룹은 빈 배열 */
  involvedPageNumbers: number[];
  /** memberId → 변경 전 declared zIndex */
  zBefore: Record<string, number>;
  /** memberId → 변경 후 declared zIndex */
  zAfter: Record<string, number>;
};

/**
 * z-order 변경 이벤트 상세 정보.
 *
 * `zOrderChange` 이벤트는 `reorderSelectedLayouts`/`normalizeSpanZ`가 문서를
 * **1회 커밋**한 뒤 1회 발생한다(중간 프레임별 이벤트 금지 — I5). 호스트는
 * 기존 rAF 병합·JSON dedupe 경로로 1 undo 스텝을 만든다.
 *
 * @example
 * ```ts
 * manager.addEventListener('zOrderChange', (event) => {
 *   const detail = event.zOrderDetail!;
 *   if (detail.trigger === 'command') console.log(detail.order, detail.changes);
 * });
 * ```
 */
export type ZOrderChangeEventDetail = {
  /** 프레임 배치 방향 */
  order: ZIndexOrder;
  /** 'command': 사용자 reorder 명령, 'span-transition': 걸침 전환 정합 루틴 */
  trigger: 'command' | 'span-transition';
  /** 부모(또는 걸침 스코프)별 변경 그룹 */
  changes: ZOrderChangeGroup[];
  /** true = 검증 결과 변경 없음 (no-op) */
  unchanged: boolean;
};

/**
 * 정렬/분배 명령에서 프레임 한 건의 변경 항목.
 *
 * `alignChange` 이벤트 상세(`AlignChangeEventDetail.changes`)의 원소이며,
 * 엔진 빌더(`buildAlignDocument`/`buildDistributeDocument`)의 `changes`와
 * 동일한 형태다. 크로스페이지 재부모 시 `previousPageId`/`pageId`로 소유 면
 * 이동을 기록한다.
 *
 * @example
 * ```ts
 * const item: AlignFrameChangeItem = {
 *   frameId: 'frame-a',
 *   parentId: 'page-1',
 *   previousLeft: 10,
 *   previousTop: 20,
 *   left: 30,
 *   top: 20,
 * };
 * ```
 */
export type AlignFrameChangeItem = {
  /** 변경된 프레임 id */
  frameId: string;
  /** 직계 부모 id (페이지 또는 프레임) */
  parentId: string;
  /** 변경 전 소유 페이지 id (크로스페이지 재부모 시에만) */
  previousPageId?: string;
  /** 변경 후 소유 페이지 id (크로스페이지 재부모 시에만) */
  pageId?: string;
  /** 변경 전 left */
  previousLeft: number;
  /** 변경 전 top */
  previousTop: number;
  /** 변경 후 left */
  left: number;
  /** 변경 후 top */
  top: number;
};

/**
 * 정렬/분배 완료 이벤트 상세 정보.
 *
 * `alignChange` 이벤트는 배치 전체 완료 후 **정확히 1회** 발생한다 (Undo 스텝
 * 분리 방지). `unchanged === true`인 no-op은 이벤트가 발행되지 않는다.
 *
 * @example
 * ```ts
 * manager.addEventListener('alignChange', (event) => {
 *   const detail = event.alignDetail!;
 *   if (!detail.unchanged) console.log(detail.kind, detail.changes);
 * });
 * ```
 */
export type AlignChangeEventDetail = {
  /** 연산 종류 */
  operation: 'align' | 'distribute';
  /** 정렬/분배 종류 */
  kind: AlignKind | DistributeKind;
  /** 기준 */
  reference: AlignReference;
  /** Key Object id (지정 시) */
  keyObjectId?: string;
  /** 고정 간격(mm) (분배에서 지정 시) */
  spacingMm?: number;
  /** 프레임별 변경 항목 */
  changes: AlignFrameChangeItem[];
  /** true = 변경 없음 (이벤트는 발행되지 않음) */
  unchanged: boolean;
};

/**
 * 정렬 공통 옵션.
 *
 * `alignSelectedLayouts`/`alignFrames`의 옵션 입력이다.
 */
export type AlignSelectedOptions = {
  /** 기준 (기본 'auto') */
  reference?: AlignReference;
  /** Key Object id */
  keyObjectId?: string;
  /** static 프레임 정책 (기본 'snap-grid') */
  staticPolicy?: AlignStaticPolicy;
};

/**
 * 분배 옵션 — 정렬 옵션에 고정 간격(mm)을 더한다.
 */
export type DistributeSelectedOptions = AlignSelectedOptions & {
  /** 고정 간격 분배(mm) */
  spacingMm?: number;
};

/**
 * 정렬/분배 기능의 현재 가능 상태 스냅샷.
 *
 * `EditManager.getAlignCapability()`가 반환하며, UI(리본·컨텍스트 메뉴)의
 * 활성/비활성 판정의 단일 소스다.
 */
export type AlignCapability = {
  /** 선택된 최상위 유효 유닛 수 (lockup은 1유닛) */
  unitCount: number;
  /** 정렬 가능 여부 (>= 1유닛, 모든 유닛이 호환 컨테이너/비잠금/비부분lockup) */
  canAlign: boolean;
  /** 'selection' 기준 정렬 가능 여부 (>= 2유닛 및 동일 부모 또는 동일 스프레드 행) */
  canAlignToSelection: boolean;
  /** 'spread' 기준 사용 가능 여부 (페이지 직계이며 spreadPages >= 2 또는 유효 스프레드 존재) */
  canAlignToSpread: boolean;
  /** 'key-object' 지정 가능 여부 (>= 2유닛 및 동일 부모 또는 동일 스프레드 행) */
  canUseKeyObject: boolean;
  /** 자동 균등 분배 가능 여부 (>= 3유닛 및 동일 부모 또는 동일 스프레드 행) */
  canDistribute: boolean;
  /** 고정 간격 분배 가능 여부 (>= 2유닛 및 동일 부모 또는 동일 스프레드 행) */
  canDistributeSpacing: boolean;
  /** 현재 지정된 Key Object 유닛/프레임 ID (없으면 null) */
  keyObjectId: string | null;
  /** 선택 대상이 서로 다른 페이지에 걸쳐 있는지 여부 (다중 면 분배 margin/page 가드용) */
  isMultiPage?: boolean;
};