import { EditManager } from "./edit-manager";
import { isProjectedOverrideAllowed, resolveProjectedHierarchyFromElement } from "./master-projected-hierarchy";
import { LayoutFrameElement } from "@/components/layout/frame.element";
import { LayoutTextFrameElement } from "@/components/layout/text-frame.element";
import { LayoutImageElement } from "@/components/layout/image.element";
import { LayoutPageElement } from "@/components/layout/page.element";
import { LayoutTableCellElement } from "@/components/layout/td.element";
import { staticGridContains, clampStaticToContainer, clampAbsoluteToContainer, appendBylineToBody, snapMmToGrid, screenPointToContainerMm } from "@/utils";
import { DEFAULT_IMAGE_DPI, Z_INDEX_INSERT_PREVIEW, Z_INDEX_ROLE_AD, Z_INDEX_ROLE_HEADER, Z_INDEX_MAX_LAYOUT } from "@/constants";
import { extractPlainParagraphText, splitInlineContentIntoBlocks } from "@/engine";
import type {
  PlaceGunItem,
  ArticleContent,
  ImageContent,
  ElementPatternContent,
  StylePatternContent,
  StoryPlaceContent,
  PlaceGunTargetElement,
  PlaceGunContentPlan,
  PlaceGunPlaceMode,
  PlaceGunPlaceResult,
  PlaceGunPlanTarget,
  PlaceGunTocStoryPlan,
} from "@/types/edit";
import type { FrameData, FrameRole } from "@/types/layout/frame.type";

/** 잠김/숨김으로 인한 배치 거부 사유. */
type PlaceGunAvailabilityError = {
  ok: false;
  reason: 'locked' | 'hidden';
  message: string;
};

/**
 * Place Gun 클릭 배치를 관리하는 컨트롤러.
 *
 * `EditManager.placeGunActive`가 true일 때 frame 요소의 `mousedown` 이벤트에서
 * `handleFrameMouseDown`이 호출되어, 장전된 맨 위 항목을 클릭한 frame의 기존
 * textFrame/image 요소에 주입한다.
 *
 * 기사(text) 항목의 주입은 클릭한 frame의 역할에 따라 3가지 케이스로 분기한다:
 * 1. 조상에 `role === 'group-article'`인 frame가 있으면 그 그룹 내의
 *    `title`/`body` frame에 각각 제목/본문을 주입한다.
 * 2. 클릭한 frame의 role이 `title`/`body`이면 그에 맞는 내용을 주입한다.
 * 3. 그 외는 본문을 주입한다 (byline이 존재하면 본문 맨 뒤에 `\t{byline}` 결합).
 *
 * 이미지/광고(image) 항목의 주입도 동일한 패턴으로 3가지 케이스로 분기한다:
 * 1. 조상에 `role === 'group-image'`인 frame가 있으면 그 그룹 내의
 *    `image`/`caption` frame에 각각 이미지 URL/캡션을 주입한다.
 * 2. 클릭한 frame의 role이 `image` 또는 `caption`이면 그에 맞는 내용을 주입한다.
 * 3. 그 외는 image 요소에 URL을, textFrame 요소에 캡션을 주입한다.
 *
 * @example
 * ```ts
 * // EditManager가 관리 — 직접 생성하지 않음
 * manager.loadPlaceGun(items);
 * // → placeGunActive가 true가 되면 자동 attach
 * ```
 */
export class PlaceGunController {
  private _manager: EditManager;
  private _cursorApplied = false;

  /**
   * element 패턴 배치 미리보기 프레임.
   *
   * 다음으로 쏠 항목의 `contentType === 'element'`일 때만 표시된다.
   * mousemove 시 마우스 위치 + 패턴 frameData의 width/height로 점선 프레임를 그린다.
   * detach, mousedown(배치), 항목 변경, 일시정지 시 제거된다.
   */
  private _previewEl: HTMLDivElement | null = null;

  /**
   * 현재 하이라이트 중인 컨테이너 요소.
   * `reparent-target` DOM 속성(주황색 테두리)으로 배치될 부모를 표시한다.
   * InsertController 삽입 하이라이트와 동일한 속성/CSS를 재사용한다.
   */
  private _highlightTarget: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement | null = null;

  private _boundOnMouseMove: (event: MouseEvent) => void;

  /**
   * @param manager - 이 컨트롤러가 속한 EditManager 인스턴스
   */
  constructor(manager: EditManager) {
    this._manager = manager;
    this._boundOnMouseMove = this._onMouseMove.bind(this);
  }

  /**
   * 문서 커서를 `copy`로 변경하고 element 패턴 preview용 mousemove 리스너를 등록한다.
   */
  attach(): void {
    this._applyCursor(true);
    document.addEventListener('mousemove', this._boundOnMouseMove);
  }

  /**
   * 커서를 복원하고 preview를 제거하며 mousemove 리스너를 해제한다.
   */
  detach(): void {
    this._applyCursor(false);
    this._removePreview();
    this._clearHighlight();
    document.removeEventListener('mousemove', this._boundOnMouseMove);
  }

  /**
   * 배치 계획을 계산한다. 문서를 변경하지 않는다.
   *
   * 컨텐츠 타입별 plan 헬퍼로 위임하며, `subType === 'ad'`인 image 항목은
   * mode를 `ad-*`로 치환한다 (주입 경로는 image와 동일). content 형태가
   * 계약과 다르면 `unsupported-content`로 반환한다 (JS/MCP 입력 방어).
   *
   * @param target - resolve된 대상 요소 (클릭 경로가 전달)
   * @param item - 배치할 PlaceGun 항목
   * @returns 계획. 대상/role/요소 상태에 따라 ok=false 사유를 반환
   * @throws 없음 — 실패는 `ok: false` 사유로 반환한다
   * @example
   * ```ts
   * const plan = controller.planItem(frame, articleItem);
   * if (plan.ok && plan.kind === 'text' && plan.missingRoles.length > 0) {
   *   // role 누락 — 호출자 정책에 따라 거부
   * }
   * ```
   */
  planItem(
    target: PlaceGunTargetElement,
    item: PlaceGunItem,
    options?: { ignoreProjectedLock?: boolean },
  ): PlaceGunContentPlan {
    const invalid = this._validateContent(item);
    if (invalid !== null) {
      return { ok: false, reason: 'unsupported-content', message: invalid };
    }
    const ignoreProjectedLock = options?.ignoreProjectedLock ?? false;
    switch (item.contentType) {
      case 'element':
        return this._planElement(target, item, ignoreProjectedLock);
      case 'style':
        return this._planStyle(target, ignoreProjectedLock);
      case 'story':
        return this._planStory(target, item, ignoreProjectedLock);
      case 'text':
        return this._planArticle(target, ignoreProjectedLock);
      case 'image': {
        const plan = this._planImageOrAd(target, ignoreProjectedLock);
        // subType 'ad'면 mode를 ad-*로 치환한다 (주입 경로는 image와 동일)
        if (plan.ok && plan.kind === 'image' && item.subType === 'ad') {
          return { ...plan, mode: plan.mode.replace('image', 'ad') as PlaceGunPlaceMode };
        }
        return plan;
      }
      default:
        return {
          ok: false,
          reason: 'unsupported-content',
          message: `Unsupported contentType: ${item.contentType}`,
        };
    }
  }

  /**
   * PlaceGun item의 content 형태를 런타임 검증한다.
   *
   * TypeScript 타입은 컴파일 타임만 보장하므로, JS 호스트나 MCP(Phase B)의
   * JSON 입력이 `frameData` 없는 element 항목 등을 보내면 주입 단계에서
   * TypeError가 난다. 여기서 먼저 걸러 `unsupported-content`로 반환한다.
   *
   * @param item - 배치할 PlaceGun 항목
   * @returns 오류 메시지. 정상이면 `null`
   * @throws 없음
   */
  private _validateContent(item: PlaceGunItem): string | null {
    const isRecord = (value: unknown): value is Record<string, unknown> =>
      typeof value === 'object' && value !== null;
    const isString = (value: unknown): value is string => typeof value === 'string';
    const isFiniteNumber = (value: unknown): value is number =>
      typeof value === 'number' && Number.isFinite(value);

    const content: unknown = item.content;
    if (!isRecord(content)) return `content must be an object: ${item.contentType}`;

    switch (item.contentType) {
      case 'text':
        if (!isString(content.uid) || !isString(content.title) || !isString(content.body)) {
          return 'article content requires uid/title/body strings';
        }
        if (content.byline !== undefined && !isString(content.byline)) {
          return 'article byline must be a string';
        }
        return null;
      case 'image':
        if (!isString(content.uid) || !isString(content.url) || !isString(content.caption)) {
          return 'image content requires uid/url/caption strings';
        }
        if (!isFiniteNumber(content.width) || !isFiniteNumber(content.height)) {
          return 'image content requires finite width/height';
        }
        return null;
      case 'element': {
        const frameData = content.frameData;
        if (
          !isRecord(frameData)
          || !isFiniteNumber(frameData.left)
          || !isFiniteNumber(frameData.top)
          || !isFiniteNumber(frameData.width)
          || !isFiniteNumber(frameData.height)
        ) {
          return 'element content requires frameData with finite left/top/width/height';
        }
        if (content.position !== 'static' && content.position !== 'absolute') {
          return 'element content requires position "static" or "absolute"';
        }
        return null;
      }
      case 'style':
        if (!isRecord(content.textStyle) || !isRecord(content.paragraphStyle)) {
          return 'style content requires textStyle/paragraphStyle objects';
        }
        return null;
      case 'story':
        if (content.role === 'toc') {
          if (!isString(content.tocStyleId) || content.tocStyleId.length === 0) {
            return 'toc story content requires a non-empty tocStyleId';
          }
          return null;
        }
        if (content.role === 'index') {
          const options = content.options;
          if (
            !isRecord(options)
            || !isString(options.title)
            || (options.format !== 'nested' && options.format !== 'run-in')
            || typeof options.includeSectionHeadings !== 'boolean'
          ) {
            return 'index story content requires options with title/format/includeSectionHeadings';
          }
          if (options.replaceExisting !== undefined && typeof options.replaceExisting !== 'boolean') {
            return 'index story options.replaceExisting must be a boolean';
          }
          return null;
        }
        return 'story content requires role "toc" or "index"';
      default:
        return null;
    }
  }

  /**
   * frame이 배치 대상으로 사용 가능한지 검사한다.
   *
   * 대상 자신뿐 아니라 조상 frame 체인까지 검사한다. 잠기거나 숨겨진
   * 컨테이너의 자식을 직접 타깃팅해도 그 서브트리는 변경할 수 없다.
   *
   * @param frame - 검사할 frame
   * @returns 잠김/숨김 실패 계획. 사용 가능하면 `null`
   * @throws 없음
   */
  private _frameAvailabilityError(
    frame: LayoutFrameElement,
    ignoreProjectedLock = false,
  ): PlaceGunAvailabilityError | null {
    const local = this._localFrameAvailabilityError(frame, ignoreProjectedLock);
    if (local !== null) return local;
    return this._ancestorAvailabilityError(frame, ignoreProjectedLock);
  }

  /**
   * frame 자신의 잠김/숨김만 검사한다.
   *
   * @param frame - 검사할 frame
   * @returns 잠김/숨김 실패 계획. 사용 가능하면 `null`
   * @throws 없음
   */
  private _localFrameAvailabilityError(
    frame: LayoutFrameElement,
    ignoreProjectedLock = false,
  ): PlaceGunAvailabilityError | null {
    if (frame.visible === false) {
      return { ok: false, reason: 'hidden', message: `Target frame is hidden: ${frame.id}` };
    }
    const isProjected = frame.hasAttribute('data-master-projected');
    if (isProjected && ignoreProjectedLock) {
      if (!isProjectedOverrideAllowed(frame)) {
        return { ok: false, reason: 'locked', message: `Master frame disallows override: ${frame.id}` };
      }
      return null;
    }
    if (frame.lock) {
      return { ok: false, reason: 'locked', message: `Target frame is locked: ${frame.id}` };
    }
    return null;
  }

  /**
   * 대상의 조상 frame 체인에서 잠김/숨김을 검사한다.
   *
   * @param target - 검사할 대상 요소 (frame/page/table cell)
   * @returns 조상 잠김/숨김 실패 계획. 없으면 `null`
   * @throws 없음
   */
  private _ancestorAvailabilityError(
    target: PlaceGunTargetElement,
    ignoreProjectedLock = false,
  ): PlaceGunAvailabilityError | null {
    let current: Element | null = target.parentElement;
    while (current) {
      if (current instanceof LayoutFrameElement) {
        const local = this._localFrameAvailabilityError(current, ignoreProjectedLock);
        if (local !== null) return local;
      }
      current = current.parentElement;
    }
    return null;
  }

  /**
   * group 자손 frame이 text 주입 대상으로 유효한지 검사한다.
   *
   * 잠김/숨김 frame은 주입 대상에서 제외한다 (잠금 트리 무변경 계약).
   *
   * @param frame - 검사할 후보 frame. 없으면 `null`
   * @returns 주입 가능 여부
   * @throws 없음
   */
  private _isInjectableTextFrame(
    frame: LayoutFrameElement | null,
    ignoreProjectedLock = false,
  ): frame is LayoutFrameElement {
    if (frame === null || frame.visible === false) return false;
    if (this._localFrameAvailabilityError(frame, ignoreProjectedLock) !== null) return false;
    return this._findTextFrameInFrame(frame) !== null;
  }

  /**
   * group 자손 frame이 image 주입 대상으로 유효한지 검사한다.
   *
   * @param frame - 검사할 후보 frame. 없으면 `null`
   * @returns 주입 가능 여부
   * @throws 없음
   */
  private _isInjectableImageFrame(
    frame: LayoutFrameElement | null,
    ignoreProjectedLock = false,
  ): frame is LayoutFrameElement {
    if (frame === null || frame.visible === false) return false;
    if (this._localFrameAvailabilityError(frame, ignoreProjectedLock) !== null) return false;
    return this._findImageInFrame(frame) !== null;
  }

  /**
   * 기사(text) 배치 계획 — role 3-case.
   *
   * 대상 자신이 `group-article`이면 그 그룹으로 취급하고, 아니면 조상 그룹을 찾는다.
   * 그룹/자손 중 잠기거나 숨겨진 frame은 주입 대상에서 제외한다.
   *
   * @param target - 대상 요소 (frame이어야 함)
   * @returns 계획. article-group / article-role / article-fallback
   * @throws 없음 — 실패는 `ok: false` 사유로 반환한다
   */
  private _planArticle(
    target: PlaceGunTargetElement,
    ignoreProjectedLock = false,
  ): PlaceGunContentPlan {
    if (!(target instanceof LayoutFrameElement)) {
      return { ok: false, reason: 'unsupported-target', message: 'Article placement requires a frame target' };
    }
    const targetError = this._frameAvailabilityError(target, ignoreProjectedLock);
    if (targetError !== null) return targetError;

    const groupArticle = target.role === 'group-article'
      ? target
      : this._findAncestorByRole(target, 'group-article');
    if (groupArticle) {
      const groupError = this._frameAvailabilityError(groupArticle, ignoreProjectedLock);
      if (groupError !== null) return groupError;

      const targets: PlaceGunPlanTarget[] = [];
      const missingRoles: FrameRole[] = [];

      const titleFrame = this._findDescendantFrameByRole(groupArticle, 'title');
      if (this._isInjectableTextFrame(titleFrame, ignoreProjectedLock)) {
        targets.push({ frame: titleFrame, role: 'title', contentKind: 'title' });
      } else {
        missingRoles.push('title');
      }

      const bodyFrame = this._findDescendantFrameByRole(groupArticle, 'body');
      if (this._isInjectableTextFrame(bodyFrame, ignoreProjectedLock)) {
        targets.push({ frame: bodyFrame, role: 'body', contentKind: 'body' });
      } else {
        missingRoles.push('body');
      }

      if (targets.length === 0) {
        return {
          ok: false,
          reason: 'no-content-element',
          message: `group-article has no injectable title/body frames: ${groupArticle.id}`,
        };
      }
      return { ok: true, kind: 'text', mode: 'article-group', groupFrame: groupArticle, targets, missingRoles };
    }

    const role = target.role;
    if (role === 'title' || role === 'body') {
      if (this._findTextFrameInFrame(target) === null) {
        return { ok: false, reason: 'no-content-element', message: `Role ${role} frame has no text frame: ${target.id}` };
      }
      return {
        ok: true, kind: 'text', mode: 'article-role',
        targets: [{ frame: target, role, contentKind: role }], missingRoles: [],
      };
    }

    if (this._findTextFrameInFrame(target) === null) {
      return { ok: false, reason: 'no-content-element', message: `Frame has no text frame: ${target.id}` };
    }
    return {
      ok: true, kind: 'text', mode: 'article-fallback',
      targets: [{ frame: target, contentKind: 'fallback' }], missingRoles: [],
    };
  }

  /**
   * 이미지/광고(image) 배치 계획 — role 3-case.
   *
   * mode는 항상 `image-*`를 반환한다. `subType === 'ad'`의 mode 치환은 `planItem`이 수행한다.
   * 대상 자신이 `group-image`이면 그 그룹으로 취급한다.
   *
   * @param target - 대상 요소 (frame이어야 함)
   * @returns 계획. image-group / image-role / image-fallback
   * @throws 없음 — 실패는 `ok: false` 사유로 반환한다
   */
  private _planImageOrAd(
    target: PlaceGunTargetElement,
    ignoreProjectedLock = false,
  ): PlaceGunContentPlan {
    if (!(target instanceof LayoutFrameElement)) {
      return { ok: false, reason: 'unsupported-target', message: 'Image placement requires a frame target' };
    }
    const targetError = this._frameAvailabilityError(target, ignoreProjectedLock);
    if (targetError !== null) return targetError;

    const groupImage = target.role === 'group-image'
      ? target
      : this._findAncestorByRole(target, 'group-image');
    if (groupImage) {
      const groupError = this._frameAvailabilityError(groupImage, ignoreProjectedLock);
      if (groupError !== null) return groupError;

      const targets: PlaceGunPlanTarget[] = [];
      const missingRoles: FrameRole[] = [];

      const imageFrame = this._findDescendantFrameByRole(groupImage, 'image');
      if (this._isInjectableImageFrame(imageFrame, ignoreProjectedLock)) {
        targets.push({ frame: imageFrame, role: 'image', contentKind: 'image' });
      } else {
        missingRoles.push('image');
      }

      const captionFrame = this._findDescendantFrameByRole(groupImage, 'caption');
      if (this._isInjectableTextFrame(captionFrame, ignoreProjectedLock)) {
        targets.push({ frame: captionFrame, role: 'caption', contentKind: 'caption' });
      } else {
        missingRoles.push('caption');
      }

      if (targets.length === 0) {
        return {
          ok: false,
          reason: 'no-content-element',
          message: `group-image has no injectable image/caption frames: ${groupImage.id}`,
        };
      }
      return { ok: true, kind: 'image', mode: 'image-group', groupFrame: groupImage, targets, missingRoles };
    }

    const role = target.role;
    if (role === 'image') {
      if (this._findImageInFrame(target) === null) {
        return { ok: false, reason: 'no-content-element', message: `Role image frame has no image element: ${target.id}` };
      }
      return {
        ok: true, kind: 'image', mode: 'image-role',
        targets: [{ frame: target, role: 'image', contentKind: 'image' }], missingRoles: [],
      };
    }
    if (role === 'caption') {
      if (this._findTextFrameInFrame(target) === null) {
        return { ok: false, reason: 'no-content-element', message: `Role caption frame has no text frame: ${target.id}` };
      }
      return {
        ok: true, kind: 'image', mode: 'image-role',
        targets: [{ frame: target, role: 'caption', contentKind: 'caption' }], missingRoles: [],
      };
    }

    // fallback: image 요소 우선, 없으면 textFrame 캡션
    if (this._findImageInFrame(target) !== null) {
      return {
        ok: true, kind: 'image', mode: 'image-fallback',
        targets: [{ frame: target, contentKind: 'image' }], missingRoles: [],
      };
    }
    if (this._findTextFrameInFrame(target) !== null) {
      return {
        ok: true, kind: 'image', mode: 'image-fallback',
        targets: [{ frame: target, contentKind: 'fallback' }], missingRoles: [],
      };
    }
    return { ok: false, reason: 'no-content-element', message: `Frame has no image or text element: ${target.id}` };
  }

  /**
   * 스타일 패턴 배치 계획.
   *
   * @param target - 대상 요소 (frame이어야 함)
   * @returns 계획. 대상 frame 내 첫 textFrame
   * @throws 없음 — 실패는 `ok: false` 사유로 반환한다
   */
  private _planStyle(
    target: PlaceGunTargetElement,
    ignoreProjectedLock = false,
  ): PlaceGunContentPlan {
    if (!(target instanceof LayoutFrameElement)) {
      return { ok: false, reason: 'unsupported-target', message: 'Style placement requires a frame target' };
    }
    const targetError = this._frameAvailabilityError(target, ignoreProjectedLock);
    if (targetError !== null) return targetError;
    const textFrame = this._findTextFrameInFrame(target);
    if (textFrame === null) {
      return { ok: false, reason: 'no-content-element', message: `Frame has no text frame: ${target.id}` };
    }
    return { ok: true, kind: 'style', mode: 'style', target: { frame: target, textFrame } };
  }

  /**
   * 파생 스토리(목차) 배치 계획.
   *
   * 페이지 클릭은 새 프레임 생성(story), 프레임 클릭은 비어 있고 스토리 미할당인
   * textFrame에 바인딩(story-bind)한다.
   *
   * @param target - 대상 요소 (page 또는 frame)
   * @returns 계획. story / story-bind
   * @throws 없음 — 실패는 `ok: false` 사유로 반환한다
   */
  private _planStory(
    target: PlaceGunTargetElement,
    item: PlaceGunItem,
    ignoreProjectedLock = false,
  ): PlaceGunContentPlan {
    if (target instanceof LayoutPageElement) {
      return { ok: true, kind: 'story', mode: 'story', container: target };
    }
    if (target instanceof LayoutFrameElement) {
      const targetError = this._frameAvailabilityError(target, ignoreProjectedLock);
      if (targetError !== null) return targetError;
      const textFrame = this._findTextFrameInFrame(target);
      if (textFrame === null) {
        return { ok: false, reason: 'no-content-element', message: `Frame has no text frame: ${target.id}` };
      }
      const blocks = splitInlineContentIntoBlocks(textFrame.data.content);
      const isEmpty = blocks
        .map((b) => extractPlainParagraphText(b).trim())
        .join('')
        .trim().length === 0;
      const assigned = this._manager.getStories().some((s) => s.textFrameIds?.includes(textFrame.id));
      const content = item.content as StoryPlaceContent;
      if (!isEmpty || assigned) {
        const roleLabel = content.role === 'index' ? 'Index' : 'TOC';
        return {
          ok: false,
          reason: 'unsupported-target',
          message: `${roleLabel} story requires an empty, unassigned text frame: ${target.id}`,
        };
      }
      if (content.role === 'toc') {
        if (!this._manager.needsTocPlacement(content.tocStyleId)) {
          return {
            ok: false,
            reason: 'unsupported-target',
            message: `TOC style "${content.tocStyleId}" already has an active instance; binding another frame is not allowed`,
          };
        }
      } else if (!this._manager.needsIndexPlacement(content.options)) {
        return {
          ok: false,
          reason: 'unsupported-target',
          message: `Index "${content.options.title}" already exists; binding another frame is not allowed`,
        };
      }
      return { ok: true, kind: 'story', mode: 'story-bind', frame: target, textFrame };
    }
    return { ok: false, reason: 'unsupported-target', message: 'Story placement requires a page or frame target' };
  }

  /**
   * element 패턴 배치 계획 — item content의 frameData를 컨테이너에 clamp.
   *
   * 위치는 item content에서 온다 (클릭 경로가 패치 / headless는 패턴 저장 위치).
   * 분기 순서는 기존 동작을 유지한다: `absolute`가 항상 우선이고, 테이블 셀의
   * `static`만 1×1 셀 채움으로 고정된다.
   *
   * 컨테이너 안전 가드는 클릭 경로(`_findPatternContainer`)와 동일하다:
   * 테이블 콘텐츠 프레임과 비-frame 자식을 가진 프레임, 내용이 있는 static 셀은 거부한다.
   *
   * @param target - 컨테이너 (frame / page / table cell)
   * @param item - 배치할 PlaceGun 항목
   * @returns 계획. clamp 완료된 생성 rect
   * @throws 없음 — 실패는 `ok: false` 사유로 반환한다
   */
  private _planElement(
    target: PlaceGunTargetElement,
    item: PlaceGunItem,
    ignoreProjectedLock = false,
  ): PlaceGunContentPlan {
    const content = item.content as ElementPatternContent;
    const { frameData, position } = content;

    if (target instanceof LayoutFrameElement) {
      const targetError = this._frameAvailabilityError(target, ignoreProjectedLock);
      if (targetError !== null) return targetError;
      if (target.contentType === 'table' || target.items.some((child) => child.type !== 'frame')) {
        return {
          ok: false,
          reason: 'unsupported-target',
          message: `Element pattern requires an empty frame or frame-only container: ${target.id}`,
        };
      }
    } else {
      const ancestorError = this._ancestorAvailabilityError(target, ignoreProjectedLock);
      if (ancestorError !== null) return ancestorError;
      if (target instanceof LayoutTableCellElement && position === 'static' && target.items.length > 0) {
        return {
          ok: false,
          reason: 'unsupported-target',
          message: `Static element pattern requires an empty table cell: ${target.id}`,
        };
      }
    }

    let rect: { left: number; top: number; width: number; height: number };
    if (position === 'absolute') {
      const clamped = clampAbsoluteToContainer(target, frameData.left, frameData.top, frameData.width, frameData.height);
      rect = { left: clamped.left, top: clamped.top, width: clamped.width, height: clamped.height };
    } else if (target instanceof LayoutTableCellElement) {
      // 기존 동작 유지: static 셀 컨테이너는 항상 1x1
      rect = { left: 0, top: 0, width: 1, height: 1 };
    } else {
      const clamped = clampStaticToContainer(target, frameData.left, frameData.top, frameData.width, frameData.height);
      rect = { left: clamped.left, top: clamped.top, width: clamped.width, height: clamped.height };
    }

    return { ok: true, kind: 'element', mode: 'element', container: target, rect, position };
  }

  /**
   * 계획에 따라 실제 주입/생성을 수행한다.
   *
   * 큐 소비, 커서 변경, `placeGunBefore`/`placeGunAfter` 발행, `layoutAdd` 발행,
   * 클릭 억제를 하지 않는다. 주입은 `planItem`이 계산한 targets를 그대로 소비하므로
   * 판정(3-case 탐색)은 계획 단일 소스에서만 수행된다.
   *
   * @param target - resolve된 대상 요소 (클릭 경로가 전달)
   * @param item - 배치할 PlaceGun 항목
   * @returns 주입 결과. `placed === false`면 문서는 변경되지 않았다
   * @throws 없음 — 실패는 `placed: false`로 반환한다
   * @example
   * ```ts
   * const result = controller.placeItem(frame, articleItem);
   * if (result.placed) {
   *   // result.affectedFrameIds: contentUid가 기록된 frame id
   * }
   * ```
   */
  placeItem(
    target: PlaceGunTargetElement,
    item: PlaceGunItem,
    options?: { pointMm?: { x: number; y: number } },
  ): PlaceGunPlaceResult {
    const kind: PlaceGunPlaceResult['kind'] =
      item.contentType === 'text' ? 'text'
      : item.contentType === 'image' ? 'image'
      : item.contentType === 'element' ? 'element'
      : item.contentType === 'story' ? 'story'
      : 'style';

    const plan = this.planItem(target, item);
    if (!plan.ok) return this._unsupportedResult(kind, item);

    if (plan.kind === 'element') {
      const zIndex = this._getNextZIndex(plan.container);
      const content = item.content as ElementPatternContent;
      const newFrameData: FrameData = {
        ...content.frameData,
        left: plan.rect.left,
        top: plan.rect.top,
        width: plan.rect.width,
        height: plan.rect.height,
        zIndex,
      };
      const newFrameEl = plan.container.appendChildData(newFrameData) as LayoutFrameElement;
      this._manager.flushPendingNoteEntries(newFrameData);
      const createdFrameIds = newFrameEl instanceof LayoutFrameElement && newFrameEl.id !== '' ? [newFrameEl.id] : [];
      return {
        placed: true, kind, subType: item.subType, mode: 'element',
        sourceId: item.sourceId, affectedFrameIds: [], createdFrameIds,
        missingRoles: [],
      };
    }

    if (plan.kind === 'text') {
      this._applyTextPlan(plan, item.content as ArticleContent);
      return {
        placed: true, kind, subType: item.subType, mode: plan.mode,
        sourceId: item.sourceId,
        affectedFrameIds: plan.targets
          .map((planTarget) => planTarget.frame.id)
          .filter((id) => id !== ''),
        createdFrameIds: [],
        missingRoles: plan.missingRoles,
      };
    }

    if (plan.kind === 'image') {
      this._applyImagePlan(plan, item.content as ImageContent);
      return {
        placed: true, kind, subType: item.subType, mode: plan.mode,
        sourceId: item.sourceId,
        affectedFrameIds: plan.targets
          .map((planTarget) => planTarget.frame.id)
          .filter((id) => id !== ''),
        createdFrameIds: [],
        missingRoles: plan.missingRoles,
      };
    }

    if (plan.kind === 'story') {
      const pointMm = options?.pointMm;
      const storyPlan: PlaceGunTocStoryPlan =
        plan.mode === 'story-bind'
          ? { mode: 'story-bind', frame: plan.frame, textFrame: plan.textFrame }
          : { mode: 'story', container: plan.container, ...(pointMm !== undefined && { pointMm }) };
      const storyContent = item.content as StoryPlaceContent;
      const { committed, createdFrameIds } =
        storyContent.role === 'toc'
          ? this._manager._placeTocStory(storyPlan, storyContent)
          : this._manager._placeIndexStory(storyPlan, storyContent);
      if (!committed) return this._unsupportedResult(kind, item);
      return {
        placed: true, kind, subType: item.subType, mode: plan.mode,
        sourceId: item.sourceId,
        affectedFrameIds: plan.mode === 'story-bind' && plan.frame.id !== '' ? [plan.frame.id] : [],
        createdFrameIds,
        missingRoles: [],
      };
    }

    const { frame, textFrame } = plan.target;
    this._applyStyleToTextFrame(textFrame, item);
    return {
      placed: true, kind, subType: item.subType, mode: 'style',
      sourceId: item.sourceId,
      affectedFrameIds: frame.id !== '' ? [frame.id] : [],
      createdFrameIds: [],
      missingRoles: [],
    };
  }

  /**
   * text 계획을 문서에 적용한다.
   *
   * @param plan - `kind: 'text'` 계획
   * @param article - 기사 content
   * @throws 없음
   */
  private _applyTextPlan(
    plan: Extract<PlaceGunContentPlan, { ok: true; kind: 'text' }>,
    article: ArticleContent,
  ): void {
    const bodyWithByline = appendBylineToBody(article.body, article.byline);
    for (const planTarget of plan.targets) {
      const textFrame = this._findTextFrameInFrame(planTarget.frame);
      if (textFrame === null) continue;
      const text = planTarget.contentKind === 'title' ? article.title : bodyWithByline;
      this._injectText(textFrame, text);
      planTarget.frame.contentUid = article.uid;
      planTarget.frame.requestRerenderAffectedTextFrames();
    }
    if (plan.groupFrame) this._addGroupMember(plan.groupFrame, article.uid);
  }

  /**
   * image 계획을 문서에 적용한다.
   *
   * @param plan - `kind: 'image'` 계획
   * @param image - 이미지/광고 content
   * @throws 없음
   */
  private _applyImagePlan(
    plan: Extract<PlaceGunContentPlan, { ok: true; kind: 'image' }>,
    image: ImageContent,
  ): void {
    for (const planTarget of plan.targets) {
      if (planTarget.contentKind === 'image') {
        const imageEl = this._findImageInFrame(planTarget.frame);
        if (imageEl === null) continue;
        this._applyImageToElement(imageEl, image, planTarget.frame);
      } else {
        const textFrame = this._findTextFrameInFrame(planTarget.frame);
        if (textFrame === null) continue;
        this._injectText(textFrame, image.caption);
      }
      planTarget.frame.contentUid = image.uid;
      planTarget.frame.requestRerenderAffectedTextFrames();
    }
    if (plan.groupFrame) this._addGroupMember(plan.groupFrame, image.uid);
  }

  /**
   * group frame의 `groupMember`에 UID를 중복 없이 추가한다.
   *
   * @param groupFrame - group-article / group-image frame
   * @param uid - 추가할 컨텐츠 UID
   * @throws 없음
   */
  private _addGroupMember(groupFrame: LayoutFrameElement, uid: string): void {
    const members = groupFrame.groupMember;
    if (!members.includes(uid)) {
      groupFrame.groupMember = [...members, uid];
    }
  }

  /**
   * textFrame에 스타일 패턴을 적용한다.
   *
   * @param textFrame - 대상 textFrame (계획이 이미 resolve함)
   * @param item - 스타일 패턴 항목
   * @throws 없음
   */
  private _applyStyleToTextFrame(textFrame: LayoutTextFrameElement, item: PlaceGunItem): void {
    const content = item.content as StylePatternContent;
    const data = textFrame.data;
    textFrame.data = {
      ...data,
      textStyle: { ...data.textStyle, ...content.textStyle },
      paragraphStyle: { ...data.paragraphStyle, ...content.paragraphStyle },
    };
    textFrame.markStructureChangedAndRender();
    this._manager.notifyTextChange(textFrame);
  }

  /**
   * 실패 결과를 생성한다.
   *
   * @param kind - 컨텐츠 kind
   * @param item - 원본 항목
   * @param missingRoles - 계획에서 계산된 누락 role (있으면)
   * @returns `placed: false` 결과
   * @throws 없음
   */
  private _unsupportedResult(
    kind: PlaceGunPlaceResult['kind'],
    item: PlaceGunItem,
    missingRoles: FrameRole[] = [],
  ): PlaceGunPlaceResult {
    return {
      placed: false, kind, subType: item.subType, mode: 'unsupported',
      sourceId: item.sourceId, affectedFrameIds: [], createdFrameIds: [], missingRoles,
    };
  }

  /**
   * element 패턴 item의 복제본에 클릭 위치를 패치한다.
   *
   * 큐의 원본 item은 불변으로 남는다(재배치 가능성). position 모드에 따라
   * static이면 `_mmToStatic`으로 스냅, absolute이면 mm 그대로다.
   *
   * @param item - 원본 PlaceGun 항목
   * @param container - 클릭 위치의 주입 컨테이너
   * @param event - mousedown 이벤트
   * @returns 위치가 패치된 item 복제본
   * @throws 없음
   * @example
   * ```ts
   * const patched = this._patchElementItemPosition(item, container, event);
   * this.placeItem(container, patched); // 큐 원본의 frameData.left는 불변
   * ```
   */
  private _patchElementItemPosition(
    item: PlaceGunItem,
    container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement,
    event: MouseEvent,
  ): PlaceGunItem {
    const content = item.content as ElementPatternContent;
    const { left: leftMm, top: topMm } = this._screenToContainerMm(
      event.clientX, event.clientY, container,
    );
    let left: number;
    let top: number;
    if (content.position === 'absolute') {
      left = leftMm;
      top = topMm;
    } else if (container instanceof LayoutTableCellElement) {
      left = 0;
      top = 0;
    } else {
      const snapped = this._mmToStatic(leftMm, topMm, container);
      left = snapped.left;
      top = snapped.top;
    }
    return {
      ...item,
      content: {
        ...content,
        frameData: { ...content.frameData, left, top },
      },
    };
  }

  /**
   * 클릭 이벤트로 element 패턴을 배치한다.
   *
   * 컨테이너 탐색 → 위치 패치 → `placeItem` 순서로 수행하며, 두 클릭 핸들러가
   * 공유한다. 컨테이너를 찾지 못하면 `placed: false` 결과를 반환한다.
   *
   * @param item - element 항목
   * @param event - mousedown 이벤트
   * @returns 배치 결과와 사용된 컨테이너
   * @throws 없음
   */
  private _placeElementFromEvent(
    item: PlaceGunItem,
    event: MouseEvent,
  ): {
    result: PlaceGunPlaceResult;
    container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement | null;
  } {
    const content = item.content as ElementPatternContent;
    const container = this._findPatternContainer(
      event.clientX, event.clientY,
      content.position, content.frameData.width, content.frameData.height,
    );
    if (container === null) {
      return { result: this._unsupportedResult('element', item), container: null };
    }
    return {
      result: this.placeItem(container, this._patchElementItemPosition(item, container, event)),
      container,
    };
  }

  /**
   * `placeItem`이 생성한 프레임에 `layoutAdd` 이벤트를 발행한다.
   *
   * `layoutAdd` 발행은 클릭 경로의 책임이다 — headless `placeItem`은 발행하지 않는다.
   *
   * @param result - placeItem 결과 (`createdFrameIds` 포함)
   * @param container - 주입 컨테이너
   * @throws 없음
   */
  private _dispatchLayoutAddForCreated(
    result: PlaceGunPlaceResult,
    container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement,
  ): void {
    for (const frameId of result.createdFrameIds) {
      const created = this._manager.pageEl.querySelector(`#${CSS.escape(frameId)}`);
      if (created instanceof LayoutFrameElement) {
        this._manager._dispatchLayoutAdd({ element: created, container, source: 'insert' });
      }
    }
  }

  /**
   * document 빈 공간의 mousedown 이벤트를 처리하여 element 패턴 또는 story(목차) 항목을 배치한다.
   *
   * 두 항목만 처리하며, 다른 contentType은 무시한다.
   * 배치 성공 후에만 큐 항목을 소비한다 — 실패 시 항목은 큐에 남는다.
   *
   * @param doc - mousedown이 발생한 document 요소
   * @param event - mousedown 이벤트
   * @returns 배치 성공 여부
   */
  handleDocumentMouseDown(doc: LayoutPageElement, event: MouseEvent): boolean {
    if (event.button !== 0) return false;

    const manager = this._manager;
    if (!manager.placeGunActive) return false;

    const nextItem = manager.placeGunItems[0];
    if (!nextItem) return false;

    if (nextItem.contentType !== 'element' && nextItem.contentType !== 'story') {
      if (nextItem.contentType === 'text' || nextItem.contentType === 'image') {
        const primaryCandidate = this._findEmptyPrimaryFrameOnPage(doc, nextItem.contentType);
        if (primaryCandidate) {
          return this.handleFrameMouseDown(primaryCandidate, event);
        }
      }
      return false;
    }

    event.preventDefault();
    event.stopPropagation();

    this._removePreview();
    this._clearHighlight();

    manager._dispatchPlaceGunBefore(nextItem, doc);

    const item = nextItem;
    let placedSuccess = false;
    try {
      const { result, container } = this._placeFromDocumentClick(item, doc, event);

      if (!result.placed || container === null) {
        manager._suppressLayoutClick();
        return false;
      }

      manager._consumePlaceGunItem();

      // layoutAdd 발행은 클릭 경로의 책임 (기존 동작 보존)
      this._dispatchLayoutAddForCreated(result, container);
      placedSuccess = true;

      manager._suppressLayoutClick();
      return true;
    } finally {
      manager._dispatchPlaceGunAfter(item, doc, placedSuccess);
    }
  }

  /** story(목차)는 클릭점에, element 패턴은 컨테이너 탐색 결과에 배치한다. */
  private _placeFromDocumentClick(
    item: PlaceGunItem,
    doc: LayoutPageElement,
    event: MouseEvent,
  ): {
    result: PlaceGunPlaceResult;
    container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement | null;
  } {
    if (item.contentType === 'story') {
      const { left, top } = this._screenToContainerMm(event.clientX, event.clientY, doc);
      return { result: this.placeItem(doc, item, { pointMm: { x: left, y: top } }), container: doc };
    }
    return this._placeElementFromEvent(item, event);
  }

  /**
   * frame의 mousedown 이벤트를 처리하여 Place Gun 항목을 주입한다.
   *
   * @param frame - mousedown이 발생한 frame 요소
   * @param event - mousedown 이벤트
   * @returns 주입 성공 여부. 매칭 실패 시 `false`.
   */
  handleFrameMouseDown(frame: LayoutFrameElement, event: MouseEvent): boolean {
    if (event.button !== 0) return false;

    const manager = this._manager;
    if (!manager.placeGunActive) return false;

    const nextItem = manager.placeGunItems[0];
    if (!nextItem) return false;

    if (frame.visible === false) return false;

    let targetFrame = frame;
    if (targetFrame.lock) {
      const hierarchy = resolveProjectedHierarchyFromElement(targetFrame);
      if (
        nextItem.contentType === 'element'
        || nextItem.contentType === 'story'
        || !hierarchy
        || !hierarchy.allowOverride
      ) {
        return false;
      }
      const dryPlan = this.planItem(targetFrame, nextItem, { ignoreProjectedLock: true });
      if (!dryPlan.ok) return false;

      event.preventDefault();
      event.stopPropagation();

      this._removePreview();
      this._clearHighlight();

      const materialized = manager._requestMasterAutoOverride({
        pageId: hierarchy.pageId,
        rootMasterOriginId: hierarchy.rootMasterOriginId,
        targetMasterOriginId: hierarchy.targetMasterOriginId,
      });
      if (!materialized) {
        manager._suppressLayoutClick();
        return false;
      }
      targetFrame = materialized;
    } else {
      event.preventDefault();
      event.stopPropagation();

      this._removePreview();
      this._clearHighlight();
    }

    manager._dispatchPlaceGunBefore(nextItem, targetFrame);

    // 주입 성공을 **소비 이전**에 확정한다 — 실패 경로에서 먼저 소비하면 항목이
    // 소실되고, 성공 이벤트를 그대로 발행하면 거짓 성공이 된다.
    const item = nextItem;
    let placedSuccess = false;

    try {
      let result: PlaceGunPlaceResult;
      let elementContainer: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement | null = null;

      if (item.contentType === 'element') {
        const placed = this._placeElementFromEvent(item, event);
        result = placed.result;
        elementContainer = placed.container;
      } else {
        result = this.placeItem(targetFrame, item);
      }

      if (!result.placed) {
        manager._suppressLayoutClick();
        return false;
      }

      manager._consumePlaceGunItem();

      // layoutAdd 발행은 클릭 경로의 책임 (element 생성 시)
      if (item.contentType === 'element' && elementContainer !== null) {
        this._dispatchLayoutAddForCreated(result, elementContainer);
      }
      placedSuccess = true;

      manager._suppressLayoutClick();
      return true;
    } finally {
      manager._dispatchPlaceGunAfter(item, targetFrame, placedSuccess);
    }
  }

  /**
   * frame의 조상 중 지정된 role을 가진 가장 가까운 frame를 찾는다.
   *
   * @param frame - 탐색 시작 frame
   * @param role - 찾을 role
   * @returns 매칭된 조상 frame. 없으면 `null`.
   */
  private _findAncestorByRole(frame: LayoutFrameElement, role: string): LayoutFrameElement | null {
    let current: Element | null = frame.parentElement;
    while (current) {
      if (current instanceof LayoutFrameElement && current.role === role) {
        return current;
      }
      current = current.parentElement;
    }
    return null;
  }

  /**
   * frame의 자손 중 지정된 role을 가진 첫 번째 frame를 찾는다.
   *
   * @param frame - 탐색 시작 frame
   * @param role - 찾을 role
   * @returns 매칭된 자손 frame. 없으면 `null`.
   */
  private _findDescendantFrameByRole(frame: LayoutFrameElement, role: string): LayoutFrameElement | null {
    const found = frame.querySelector<LayoutFrameElement>(`x-layout-frame[role="${role}"]`);
    return found ?? null;
  }

  /**
   * frame 내의 첫 번째 textFrame 요소를 찾는다.
   *
   * `contentType === 'text-frame'`이면 직계 자식을 우선 사용하고, 직계 자식이
   * 없으면(중첩 frame 경유) 자손 검색으로 폴백한다. 엔진 `contentType`은
   * 최심 자식 기준으로 재귀 판정되므로 직계 `items` 탐색만으로는 중첩 구조를
   * 놓친다.
   *
   * @param frame - 검색할 frame
   * @returns textFrame 요소. 없으면 `null`.
   */
  private _findTextFrameInFrame(frame: LayoutFrameElement): LayoutTextFrameElement | null {
    if (frame.contentType === 'text-frame') {
      const direct = frame.items.find(
        (child): child is LayoutTextFrameElement => child instanceof LayoutTextFrameElement,
      );
      if (direct) return direct;
    }
    return frame.querySelector<LayoutTextFrameElement>('x-layout-text-frame');
  }

  /**
   * frame 내의 첫 번째 image 요소를 찾는다.
   *
   * `contentType === 'image'`이면 직계 자식을 우선 사용하고, 없으면 자손 검색으로
   * 폴백한다 (중첩 frame 경유).
   *
   * @param frame - 검색할 frame
   * @returns image 요소. 없으면 `null`.
   */
  private _findImageInFrame(frame: LayoutFrameElement): LayoutImageElement | null {
    if (frame.contentType === 'image') {
      const direct = frame.items.find(
        (child): child is LayoutImageElement => child instanceof LayoutImageElement,
      );
      if (direct) return direct;
    }
    return frame.querySelector<LayoutImageElement>('x-layout-image');
  }

  /**
   * textFrame에 텍스트를 주입한다.
   *
   * `textFrame.data` setter로 content를 설정하고, model이 있으면
   * `model.textContent`를 직접 갱신한 후 `markStructureChangedAndRender()`로
   * 재렌더링한다.
   *
   * @param textFrame - 주입 대상 textFrame
   * @param text - 주입할 텍스트
   */
  private _injectText(textFrame: LayoutTextFrameElement, text: string): void {
    textFrame.content = text;
    this._manager.notifyTextChange(textFrame);
  }

  /**
   * image 요소에 이미지 데이터를 주입한다.
   *
   * 원본 이미지의 픽셀 크기를 dpi로 mm 변환하여 `originalWidth`/`originalHeight`
   * (mm)로 설정하고 `objectFit: 'cover'`로 지정한다. `x`/`y`/`width`/`height`는
   * `LayoutImageElement`의 `data` setter가 `objectFit` + 프레임 크기로 자동 계산한다.
   *
   * @param imageEl - 주입 대상 image 요소
   * @param image - 이미지 content 객체 (px 단위 width/height/dpi 포함)
   * @param frame - image 요소를 포함하는 frame
   */
  private _applyImageToElement(
    imageEl: LayoutImageElement,
    image: ImageContent,
    frame: LayoutFrameElement,
  ): void {
    void frame;
    const data = imageEl.data;
    const dpi = image.dpi || data.dpi || DEFAULT_IMAGE_DPI;
    const origWidthMm = (image.width / dpi) * 25.4;
    const origHeightMm = (image.height / dpi) * 25.4;

    imageEl.data = {
      ...data,
      x: undefined,
      y: undefined,
      width: undefined,
      height: undefined,
      dpi,
      url: image.url,
      originalWidth: origWidthMm,
      originalHeight: origHeightMm,
      objectFit: 'cover',
    };
    void imageEl.render();
  }

  /**
   * 클릭 위치에서 요소 패턴을 주입할 컨테이너를 찾는다.
   *
   * `elementsFromPoint`로 클릭 위치의 요소 목록을 가져와,
   * frame-only 컨테이너(비-frame 자식이 없는 frame)를 찾는다.
   * 찾지 못하면 document로 폴백한다.
   *
   * `editableRootId`가 설정된 경우 root frame 내부의 frame만 허용한다.
   *
   * static 모드에서는 추가로, 클릭 좌표 + 패턴 크기(width 컬럼 스팬, height 라인 수)로
   * 계산한 요소 영역이 후보 frame의 컬럼/라인 그리드 안에 완전히 들어오는지 검증한다.
   * 벗어나면 더 바깥 컨테이너로 폴백한다.
   *
   * @param clientX - 클릭 X 좌표
   * @param clientY - 클릭 Y 좌표
   * @param position - 패턴 배치 모드 (`'static'` 또는 `'absolute'`)
   * @param patternWidth - 패턴의 width (static: 컬럼 스팬 수, absolute: mm)
   * @param patternHeight - 패턴의 height (static: 라인 수, absolute: mm)
   * @returns 주입 컨테이너 (frame 또는 document)
   */
  private _findPatternContainer(
    clientX: number,
    clientY: number,
    position: 'static' | 'absolute',
    patternWidth: number,
    patternHeight: number,
  ): LayoutPageElement | LayoutFrameElement | LayoutTableCellElement | null {
    const manager = this._manager;
    const rootId = manager.editableRootId;
    const rootFrame = rootId
      ? manager.pageEl.querySelector(`#${CSS.escape(rootId)}`) as LayoutFrameElement | null
      : null;

    const elements = document.elementsFromPoint(clientX, clientY);
    // 클릭 지점의 페이지 — 문서 호스트(다중 페이지)에서 루트 프레임 없이
    // 빈 영역에 배치될 때의 주입 컨테이너다. 독립 페이지 호스트(레거시)에서는
    // 스택에 호스트 자신이 포함되어 기존 동작과 동일하다.
    let pageHit: LayoutPageElement | null = null;
    for (const el of elements) {
      if (el instanceof LayoutTableCellElement) {
        if (position === 'static' && el.items.length > 0) continue;
        if (rootFrame && !rootFrame.contains(el)) continue;
        if (position === 'static') {
          const model = el.model;
          const colCount = model?.columnCount ?? 1;
          const lineCount = model?.contentHeight && model.lineHeight
            ? Math.floor(model.contentHeight / model.lineHeight) + 1
            : patternHeight;
          const span = Math.max(1, Math.min(patternWidth, colCount));
          if (patternHeight > lineCount) continue;
          const { left: leftMm, top: topMm } = this._screenToContainerMm(clientX, clientY, el);
          const staticCoords = this._mmToStatic(leftMm, topMm, el);
          if (!staticGridContains(el, staticCoords.left, staticCoords.top, span, patternHeight)) {
            continue;
          }
        }
        return el;
      }
      if (el instanceof LayoutFrameElement) {
        if (el.lock) continue;
        if (el.visible === false) continue;
        const hasNonFrameChild = el.items.some(item => item.type !== 'frame');
        if (hasNonFrameChild) continue;
        if (el.contentType === 'table') continue;
        if (rootFrame && !rootFrame.contains(el)) continue;

        if (position === 'static') {
          const { left: leftMm, top: topMm } = this._screenToContainerMm(clientX, clientY, el);
          const staticCoords = this._mmToStatic(leftMm, topMm, el);
          const span = Math.max(1, Math.min(patternWidth, el.model?.columnCount ?? 1));
          if (!staticGridContains(el, staticCoords.left, staticCoords.top, span, patternHeight)) {
            continue;
          }
        }
        return el;
      }
      if (el instanceof LayoutPageElement) {
        pageHit = el;
        break;
      }
    }

    if (rootFrame && !rootFrame.lock && rootFrame.visible !== false) {
      return rootFrame;
    }
    if (pageHit) {
      return pageHit;
    }
    // 호스트가 독립 페이지인 안전 폴백 (스택이 비어있는 비정상 상황).
    const host = manager.pageEl;
    return host instanceof LayoutPageElement ? host : null;
  }

  /**
   * 화면 좌표를 컨테이너 내부 mm 좌표로 변환한다.
   *
   * 컨테이너의 padding을 고려하여 편집 영역 기준 좌표를 반환한다.
   *
   * @param clientX - 화면 X 좌표
   * @param clientY - 화면 Y 좌표
   * @param container - 주입 대상 컨테이너
   * @returns 컨테이너 편집 영역 기준 (left, top) mm 좌표
   */
  private _screenToContainerMm(
    clientX: number,
    clientY: number,
    container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement,
  ): { left: number; top: number } {
    const manager = this._manager;

    let containerPaddingLeft = 0;
    let containerPaddingTop = 0;
    if (container instanceof LayoutFrameElement) {
      containerPaddingLeft = container.paddingLeft ?? 0;
      containerPaddingTop = container.paddingTop ?? 0;
    }

    const mapped = screenPointToContainerMm(
      container, clientX, clientY,
      (px) => manager.screenPxToMm(px),
      containerPaddingLeft, containerPaddingTop,
    );
    return { left: Math.max(0, mapped.left), top: Math.max(0, mapped.top) };
  }

  /**
   * mm 좌표를 static 그리드 좌표(컬럼 인덱스, 줄 수)로 변환한다.
   *
   * 컨테이너의 GridCalculator에서 컬럼 좌표와 lineHeight를 가져와 계산한다.
   *
   * @param leftMm - 컨테이너 편집 영역 기준 X mm 좌표
   * @param topMm - 컨테이너 편집 영역 기준 Y mm 좌표
   * @param container - 주입 대상 컨테이너
   * @returns { left: 컬럼 인덱스, top: 줄 수 }
   */
  private _mmToStatic(
    leftMm: number,
    topMm: number,
    container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement,
  ): { left: number; top: number } {
    const model = container.model;
    if (!model) return { left: 0, top: 0 };

    const { column, line } = snapMmToGrid(model, leftMm, topMm);
    return { left: column, top: line };
  }

  /**
   * 컨테이너 내 자식 요소들의 최대 zIndex + 1을 반환한다.
   *
   * role 고정 zIndex(ad/header)는 제외하고 계산한다.
   *
   * @param container - 주입 대상 컨테이너
   * @returns 새 frame의 zIndex
   */
  private _getNextZIndex(container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement): number {
    const items = container.items;
    if (items.length === 0) return 1;
    const maxZ = Math.max(...items.map(i => {
      const z = i.zIndex ?? 0;
      if (z === Z_INDEX_ROLE_AD || z === Z_INDEX_ROLE_HEADER) return 0;
      return z;
    }));
    return Math.min(maxZ + 1, Z_INDEX_MAX_LAYOUT);
  }

  /**
   * mousemove 이벤트 핸들러.
   *
   * 다음으로 쏠 항목이 `contentType === 'element'`일 때만 preview를 갱신한다.
   * 항목이 없거나 element가 아니면 preview를 제거한다.
   *
   * @param event - mousemove 이벤트
   */
  private _onMouseMove(event: MouseEvent): void {
    const manager = this._manager;
    if (!manager.placeGunActive) {
      this._removePreview();
      this._clearHighlight();
      return;
    }

    const nextItem = manager.placeGunItems[0];
    if (!nextItem || nextItem.contentType !== 'element') {
      this._removePreview();
      this._clearHighlight();
      return;
    }

    const docRect = manager.pageEl.getBoundingClientRect();
    if (
      event.clientX < docRect.left ||
      event.clientX > docRect.right ||
      event.clientY < docRect.top ||
      event.clientY > docRect.bottom
    ) {
      this._removePreview();
      this._clearHighlight();
      return;
    }

    const content = nextItem.content as ElementPatternContent;
    const { frameData, position } = content;

    const container = this._findPatternContainer(event.clientX, event.clientY, position, frameData.width, frameData.height);
    if (!container) {
      this._removePreview();
      this._clearHighlight();
      return;
    }

    this._updateHighlight(container);
    this._updatePreview(event.clientX, event.clientY, position, frameData);
  }

  /**
   * 미리보기 점선 프레임 DOM 요소를 생성한다.
   *
   * InsertController의 `_createPreview`와 동일한 스타일(`2px dashed #1a73e8`,
   * `rgba(26, 115, 232, 0.1)` 배경)을 사용하여 시각적 일관성을 유지한다.
   *
   * @returns 생성된 미리보기 div 요소
   */
  private _createPreview(): HTMLDivElement {
    const el = document.createElement('div');
    el.style.position = 'fixed';
    el.style.border = '2px dashed #1a73e8';
    el.style.backgroundColor = 'rgba(26, 115, 232, 0.1)';
    el.style.pointerEvents = 'none';
    el.style.zIndex = String(Z_INDEX_INSERT_PREVIEW);
    el.style.display = 'none';
    document.body.appendChild(el);
    return el;
  }

  /**
   * 미리보기 사각형을 제거한다.
   */
  private _removePreview(): void {
    if (this._previewEl) {
      this._previewEl.remove();
      this._previewEl = null;
    }
  }

  /**
   * 배치될 부모 컨테이너를 `reparent-target` 속성으로 하이라이트한다.
   * 이전 하이라이트 대상과 다르면 이전 속성을 제거하고 새 컨테이너에 설정한다.
   *
   * @param target - 하이라이트할 컨테이너 (frame, document 또는 TD)
   */
  private _updateHighlight(target: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement): void {
    if (this._highlightTarget === target) return;
    this._clearHighlight();
    target.setAttribute('reparent-target', '');
    this._highlightTarget = target;
  }

  /**
   * 컨테이너 하이라이트를 제거한다.
   */
  private _clearHighlight(): void {
    if (this._highlightTarget) {
      this._highlightTarget.removeAttribute('reparent-target');
      this._highlightTarget = null;
    }
  }

  /**
   * 미리보기 프레임의 화면 위치와 크기를 계산하여 갱신한다.
   *
   * position 분기:
   * - `absolute`: 마우스 위치를 컨테이너 mm 좌표로 변환 → ppm으로 화면 px 변환.
   *   프레임 좌상단을 마우스 위치로, 크기는 frameData.width/height(mm)를 ppm으로 변환.
   * - `static`: `_mmToStatic`으로 컬럼 인덱스/줄 수를 구하고,
   *   컬럼 span × 컬럼 너비, 줄 수 × lineHeight로 화면 px 크기 계산.
   *
   * @param clientX - 마우스 화면 X 좌표 (px)
   * @param clientY - 마우스 화면 Y 좌표 (px)
   * @param container - 배치 대상 컨테이너
   * @param position - 패턴 배치 모드 ('static' | 'absolute')
   * @param frameData - 패턴 FrameData (width/height 사용)
   */
  private _updatePreview(
    clientX: number,
    clientY: number,
    position: 'static' | 'absolute',
    frameData: FrameData,
  ): void {
    if (!this._previewEl) {
      this._previewEl = this._createPreview();
    }

    const manager = this._manager;
    const rootId = manager.editableRootId;
    const rootEl = rootId
      ? manager.pageEl.querySelector(`#${CSS.escape(rootId)}`) as LayoutFrameElement | null
      : null;
    // 커서 지점의 페이지가 미리보기 클램핑 루트다 — 클릭(press) 시
    // `_findPatternContainer`가 같은 지점의 페이지를 주입 컨테이너로
    // 반환하므로 미리보기와 실제 배치가 항상 일치한다.
    const pageHost = manager.resolvePageAtPoint(clientX, clientY);
    const root = (rootEl && !rootEl.lock && rootEl.visible !== false) ? rootEl : pageHost;
    if (!root) {
      // 지점 아래 주입 가능한 루트(페이지/루트 프레임)가 없다.
      this._previewEl.style.display = 'none';
      return;
    }
    const rect = root.getBoundingClientRect();
    const screenPpm = manager.pageEl.ppm * manager.scale;

    const cx = Math.max(rect.left, Math.min(clientX, rect.right));
    const cy = Math.max(rect.top, Math.min(clientY, rect.bottom));

    let rootPaddingLeft = 0;
    let rootPaddingTop = 0;
    if (root instanceof LayoutFrameElement) {
      rootPaddingLeft = root.paddingLeft ?? 0;
      rootPaddingTop = root.paddingTop ?? 0;
    }

    if (position === 'absolute') {
      const leftMm = Math.max(0, manager.screenPxToMm(cx - rect.left) - rootPaddingLeft);
      const topMm = Math.max(0, manager.screenPxToMm(cy - rect.top) - rootPaddingTop);

      const leftPx = rect.left + (leftMm + rootPaddingLeft) * screenPpm;
      const topPx = rect.top + (topMm + rootPaddingTop) * screenPpm;
      const widthPx = frameData.width * screenPpm;
      const heightPx = frameData.height * screenPpm;

      this._previewEl.style.left = `${Math.round(leftPx)}px`;
      this._previewEl.style.top = `${Math.round(topPx)}px`;
      this._previewEl.style.width = `${Math.round(widthPx)}px`;
      this._previewEl.style.height = `${Math.round(heightPx)}px`;
      this._previewEl.style.display = 'block';
      return;
    }

    const model = root.model;
    if (!model) {
      this._previewEl.style.display = 'none';
      return;
    }

    const leftMm = Math.max(0, manager.screenPxToMm(cx - rect.left) - rootPaddingLeft);
    const topMm = Math.max(0, manager.screenPxToMm(cy - rect.top) - rootPaddingTop);

    const { columnCoords, lineHeight, columnCount } = model;
    const editAreaTopMm = columnCoords[0]?.y1 ?? 0;

    const { column: nearestColumn, line: nearestLine } = snapMmToGrid(model, leftMm, topMm);
    const span = Math.max(1, Math.min(frameData.width, columnCount));

    const containerLineCount = lineHeight > 0
      ? Math.floor(Math.round((model.editableHeight / lineHeight) * 1e6) / 1e6) + 1
      : 0;
    const clampedLine = Math.max(0, Math.min(Math.max(0, containerLineCount - frameData.height), nearestLine));

    const startCol = Math.max(0, Math.min(nearestColumn, columnCount - span));
    const endCol = Math.min(columnCount - 1, startCol + span - 1);
    const snapLeftMm = columnCoords[startCol]?.x1 ?? 0;
    const snapRightMm = columnCoords[endCol]?.x2 ?? 0;

    const leftPx = rect.left + (snapLeftMm + rootPaddingLeft) * screenPpm;
    const topPx = rect.top + (editAreaTopMm + rootPaddingTop + clampedLine * lineHeight) * screenPpm;
    const widthPx = (snapRightMm - snapLeftMm) * screenPpm;
    const heightPx = frameData.height * lineHeight * screenPpm;

    this._previewEl.style.left = `${Math.round(leftPx)}px`;
    this._previewEl.style.top = `${Math.round(topPx)}px`;
    this._previewEl.style.width = `${Math.round(widthPx)}px`;
    this._previewEl.style.height = `${Math.round(heightPx)}px`;
    this._previewEl.style.display = 'block';
  }

  /**
   * Place Gun 활성 상태에 따라 이 컨트롤러가 관리하는 문서의 커서를 `copy`로 변경하거나 복원한다.
   *
   * @param active - 활성 여부
   */
  private _applyCursor(active: boolean): void {
    if (active === this._cursorApplied) return;
    // EditManager는 per-document 인스턴스이므로 자신이 관리하는 문서 요소만 변경한다.
    this._manager.pageEl.style.cursor = active ? 'copy' : '';
    this._cursorApplied = active;
  }

  /**
   * 빈 페이지 영역 Place Gun 클릭 시 1순위(이미 Override된 빈 Primary 프레임) →
   * 2순위(투영 상태의 Primary 프레임) 순서로 수용 가능한 프레임을 탐색한다.
   */
  private _findEmptyPrimaryFrameOnPage(
    doc: LayoutPageElement,
    kind: 'text' | 'image',
  ): LayoutFrameElement | null {
    const isFrameEmptyForKind = (frame: LayoutFrameElement): boolean => {
      if (frame.contentUid) return false;
      if (kind === 'text') {
        const tf = this._findTextFrameInFrame(frame);
        if (!tf) return false;
        const c = tf.content;
        if (typeof c === 'string') return c.trim().length === 0;
        return c.every((seg) =>
          typeof seg === 'string' ? seg.trim().length === 0 : seg.content.trim().length === 0,
        );
      }
      const img = this._findImageInFrame(frame);
      if (!img) return false;
      return !img.url || img.url.length === 0;
    };

    const selector = `x-layout-frame[data-master-primary="${kind}"]`;
    const candidates = Array.from(doc.querySelectorAll<LayoutFrameElement>(selector));

    // 1순위: 이미 실체화된 로컬 빈 Primary 프레임
    for (const el of candidates) {
      if (el.hasAttribute('data-master-projected')) continue;
      if (el.lock || el.visible === false) continue;
      if (isFrameEmptyForKind(el)) return el;
    }

    // 2순위: 아직 투영 상태이고 Override가 허용된 Primary 프레임
    for (const el of candidates) {
      if (!el.hasAttribute('data-master-projected')) continue;
      if (el.visible === false) continue;
      if (!isProjectedOverrideAllowed(el)) continue;
      return el;
    }

    return null;
  }
}