/**
 * 오버랩 후보 필터 — 단일 소스 루틴.
 *
 * 커밋/배치(`FrameEngine.overlayElements` 게터)와 크로스페이지 드래그 임시 오버레이
 * 병합(`PageEngine._refreshTextFrameOverlays`)이 서로 다른 게이트를 쓰던 것을 하나의
 * 순수 함수로 통합한다. 후보의 z-순서·textWrapMode·기하 교차 판정 규칙이 한 곳에서
 * 유지되므로, 향후 규칙 변경도 단일 지점 수정으로 끝난다.
 *
 * 배경: 드래그 중 `TransientOverlay`는 `_transientOverlays` 채널로 문단에 직접
 * 합쳐졌고, 그 병합은 `checkTextWrapMm`(기하 교차)만 걸었을 뿐 `overlayElements`의
 * z-게이트와 textWrapMode 게이트를 건너뛰었다. 그 결과 드래그 중에는 z가 낮은
 * 프레임도 회피되고 커밋 후에는 게이트를 통과하지 못해 회피가 사라지는 불일치가
 * 있었다(`docs/CROSS_PAGE_FRAME.md` §11.3, B-27). 이 모듈은 커밋 경로의 규칙을
 * 단일 루틴으로 추출해 드래그 경로가 동일 규칙을 공유하도록 한다.
 *
 * 엔진-우선 원칙: DOM을 참조하지 않으며 Node.js에서도 실행된다
 * (`scripts/verify-engine-node.mjs`).
 *
 * @file src/engine/overlay-filter.ts
 */

import { checkTextWrapMm } from "./overlap-engine";
import { TextFrameEngine } from "./text-frame-engine";
import type { AbsRect, FrameContentType } from "./types";

/** textWrapMode가 'none'인 콘텐츠 엔진을 식별하기 위한 최소 구조. */
interface WrapModeCarrier {
  textWrapMode?: "contour" | "bounding-box" | "none";
}

/** 오버랩 후보의 textWrapMode 판정에 필요한 최소 멤버 (`FrameEngine`·`TransientOverlay` 공통). */
export interface WrapModeCandidate {
  readonly contentType: FrameContentType;
  readonly contentElement: unknown;
  readonly childEngines: readonly unknown[];
}

/**
 * 후보의 유효 textWrapMode를 결정한다 (단일 소스).
 *
 * - image: `contentElement.textWrapMode ?? 'contour'`
 * - text-frame: `contentElement.textWrapMode ?? 'bounding-box'`
 * - 컨테이너(`contentType === null`): 자식 `TextFrameEngine`의 textWrapMode ?? 'bounding-box'
 * - table/기타: 'bounding-box'
 *
 * @param candidate - contentType/contentElement/childEngines를 노출하는 후보
 * @returns 유효 textWrapMode
 */
export function getOverlayWrapMode(
  candidate: WrapModeCandidate,
): "contour" | "bounding-box" | "none" {
  const ct = candidate.contentType;
  const content = candidate.contentElement as WrapModeCarrier | null;
  if (ct === "image") return content?.textWrapMode ?? "contour";
  if (ct === "text-frame") return content?.textWrapMode ?? "bounding-box";
  if (ct === null) {
    const para = candidate.childEngines.find(
      (ce): ce is TextFrameEngine => ce instanceof TextFrameEngine,
    );
    return para?.textWrapMode ?? "bounding-box";
  }
  return "bounding-box";
}

/**
 * 오버랩 후보가 필터에 필요한 최소 멤버.
 *
 * `FrameEngine`(커밋된 형제/foreign overlay)과 `TransientOverlay`(드래그 임시
 * 오버레이)가 모두 구조적으로 충족한다. `contentElement`는 이미지·문단 콘텐츠
 * 엔진 또는 그 뷰(이미지면 `TransientImageOverlay`)를, `childEngines`는 컨테이너
 * 프레임(`contentType === null`)의 자식 엔진을 노출한다.
 */
export interface OverlayCandidate extends WrapModeCandidate {
  /**
   * 후보의 오버랩 순서용 z — **선언 z**(역할 보정, D-12 스팬 bump 미포함).
   *
   * 렌더 z(`renderZIndex`)는 스팬 프레임이 후속 면 배경에 가려지지 않도록
   * `max(1, zIndex)`로 올라가는데(D-12), 이 bump를 오버랩 위/아래 비교에 쓰면
   * 같은 선언 z의 이미지가 스팬 문단 아래로 오판정되어 걸침 면 회피가 누락된다.
   * 오버랩 순서는 렌더 z가 아니라 선언 z로만 판정한다.
   */
  readonly zIndex: number;
  rotatedAabbOf(): AbsRect;
}

/**
 * 오버랩 소비자(문단을 감싸는 프레임)가 필터에 필요한 최소 멤버.
 */
export interface OverlayConsumer {
  readonly zIndex: number;
  rotatedAabbOf(): AbsRect;
}

/**
 * 오버랩 후보 배열을 커밋/배치 경로와 동일한 규칙으로 필터링한다.
 *
 * 게이트(순서대로):
 * 1. z-순서: `candidate.zIndex > consumer.zIndex` — 양쪽 모두 선언 z(역할 보정,
 *    D-12 스팬 bump 미포함)로 비교한다. 렌더 z bump를 배제하므로 걸침 면/동일 면
 *    상관없이 같은 선언 z는 동일하게 판정된다.
 * 2. textWrapMode: `none`인 이미지/문단 프레임 제외.
 * 3. 기하 교차: `checkTextWrapMm(후보 회전 AABB, 소비자 회전 AABB)`.
 *
 * 소비자 자신은 후보 목록에서 제외된 상태로 전달해야 한다(호출자 책임).
 *
 * @param consumer - 오버랩을 소비하는 프레임(문단의 부모 프레임)
 * @param candidates - 오버랩 후보 배열
 * @returns 게이트를 통과한 후보 배열 (입력 타입 보존)
 *
 * @example
 * ```ts
 * const candidates = [
 *   ...this._parent.childFrameEngines,
 *   ...(this._parent.foreignOverlays ?? []),
 * ].filter(e => e !== this);
 * const overlay = filterOverlayCandidates(this, candidates);
 * ```
 */
export function filterOverlayCandidates<T extends OverlayCandidate>(
  consumer: OverlayConsumer,
  candidates: readonly T[],
): T[] {
  let overlay = candidates.filter(e => e.zIndex > consumer.zIndex);

  overlay = overlay.filter(e => getOverlayWrapMode(e) !== "none");

  overlay = overlay.filter(e =>
    checkTextWrapMm(e.rotatedAabbOf(), consumer.rotatedAabbOf()),
  );

  return overlay;
}
