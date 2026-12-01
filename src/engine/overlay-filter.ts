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
 * 있었다(`docs/ENGINE.md § 14` §11.3, B-27). 이 모듈은 커밋 경로의 규칙을
 * 단일 루틴으로 추출해 드래그 경로가 동일 규칙을 공유하도록 한다.
 *
 * z-게이트는 2-키 비교다: `renderZIndex`가 다르면 기존 strict `>` 비교(byte-identical),
 * 동률이면 **같은 lockup 멤버 쌍에 한해** 내부 순서(LockupOrderKey)로 tie-break한다
 * (`docs/ENGINE.md § 15`, R16/F1~F3). 순서 단일 소스는 `memberIds`(I4)이며 엔진
 * 트리의 형제 배열 순서가 이를 그대로 반영한다.
 *
 * 엔진-우선 원칙: DOM을 참조하지 않으며 Node.js에서도 실행된다
 * (`scripts/verify-engine-node.mjs`).
 *
 * @file src/engine/overlay-filter.ts
 */

import { checkTextWrapMm } from "./overlap-engine";
import { TextFrameEngine } from "./text-frame-engine";
import type { AbsRect, FrameContentType } from "./types";
import type { FrameShape } from "@/types";

/** textWrapMode가 'none'인 콘텐츠 엔진을 식별하기 위한 최소 구조. */
interface WrapModeCarrier {
  textWrapMode?: "contour" | "bounding-box" | "none";
}

/** 오버랩 후보의 textWrapMode 판정에 필요한 최소 멤버 (`FrameEngine`·`TransientOverlay` 공통). */
export interface WrapModeCandidate {
  readonly shape?: FrameShape;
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
  if (candidate.shape === "line") return "none";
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
 * lockup 내부 순서 tie-break 키 — 같은 lockup 멤버 쌍의 위/아래 판정용.
 *
 * lockup 멤버는 공유 z(`docs/ENGINE.md § 15` R5/I2)를 가지므로 `renderZIndex`가
 * 항상 동률이고, z-게이트만으로는 위/아래가 결정되지 않는다. 내부 스택킹 순서는
 * `memberIds`(I4)가 단일 소스이며, 엔진 트리는 부모 `children` 데이터 순서로
 * 구축되므로 부모 자식 배열 내 프레임 위치의 상대 비교가 곧 `memberIds` 상대
 * 순서다. `order`가 클수록 위(나중에 페인트)다.
 *
 * z-index 재정렬(`buildZOrderDocument`)은 `children` 배열 순서를 바꾸지 않고
 * `zIndex` 값만 바꾸므로 이 키는 재정렬에 영향받지 않는다 — z 변화는
 * generation을 올려 오버랩 캐시만 무효화한다.
 */
export type LockupOrderKey = {
  /** 소속 lockup uid (`FrameData.lockupId`). */
  readonly lockupId: string;
  /** 부모 자식 배열 내 프레임 상대 위치 (I4에 의해 memberIds 상대 순서와 동치). 높을수록 위. */
  readonly order: number;
};

/**
 * 오버랩 후보가 필터에 필요한 최소 멤버.
 *
 * `FrameEngine`(커밋된 형제/foreign overlay)과 `TransientOverlay`(드래그 임시
 * 오버레이)가 모두 구조적으로 충족한다. `contentElement`는 이미지·문단 콘텐츠
 * 엔진 또는 그 뷰(이미지면 `TransientImageOverlay`)를, `childEngines`는 컨테이너
 * 프레임(`contentType === null`)의 자식 엔진을 노출한다.
 */
export interface OverlayCandidate extends WrapModeCandidate {
  /** 런타임 투영된 마스터 프레임 여부 */
  readonly isMasterProjected?: boolean;
  /**
   * 표시 여부 (`FrameEngine.visible`). `false`(숨김) 후보는 회피 대상에서
   * 제외된다 — 화면 미표시 = 인쇄 미참여 = 워프 미참여 (docs/ENGINE.md §16, V-4).
   *
   * `TransientOverlay`(foreign/스팬 원격 뷰)도 소스 프레임의 `visible`을
   * 위임하므로 숨김 소스는 동일하게 제외된다.
   */
  readonly visible?: boolean;
  /**
   * 후보의 오버랩 순서용 z — **렌더 z**(`renderZIndex`, 선언 z에 단조 +1).
   *
   * 배경(페이지 `:host`, z=0) 위 배치를 위해 선언 z에 +1을 일괄 적용한 값이다.
   * +1은 단조 변환이라 모든 프레임의 상대 순서가 보존되므로, 페인트·회피·인쇄가
   * 동일한 `renderZIndex`를 소비해 걸침/비걸침·동률 z 판정이 단일화된다.
   */
  readonly renderZIndex: number;
  /**
   * lockup 내부 순서 tie-break 키 — `renderZIndex` 동률일 때만 소비된다.
   *
   * 비lockup 프레임과 `TransientOverlay`는 제공하지 않는다(undefined → 키 없음 →
   * 기존 무회피 동작). `FrameEngine`만 lockup 소속일 때 키를 노출한다.
   */
  readonly lockupOrderKey?: LockupOrderKey | null;
  rotatedAabbOf(): AbsRect;
}

/**
 * 오버랩 소비자(문단을 감싸는 프레임)가 필터에 필요한 최소 멤버.
 */
export interface OverlayConsumer {
  /** 런타임 투영된 마스터 프레임 여부 */
  readonly isMasterProjected?: boolean;
  readonly renderZIndex: number;
  /**
   * lockup 내부 순서 tie-break 키 — 후보와 동일 계약(동률 z에서만 소비).
   *
   * 소비자가 lockup 비소속이면 null/undefined이며, 이 경우 동률 후보는 전부
   * 회피하지 않는다(기존 동작 유지).
   */
  readonly lockupOrderKey?: LockupOrderKey | null;
  rotatedAabbOf(): AbsRect;
}

/**
 * 오버랩 위/아래 판정 — z-게이트 단일 소스.
 *
 * 1순위는 `renderZIndex` strict 비교다(기존 경로와 byte-identical). 동률일 때만
 * **같은 lockup 멤버 쌍**을 내부 순서(`memberIds` == 형제 배열 순서)로 tie-break한다.
 *
 * 스코프(F3): 비lockup 동률 z와 서로 다른 lockup 간 동률 shared z는 lockup 도입과
 * 무관하게 정착된 동작이므로 tie-break 대상에서 제외한다 — 기존 "무회피"를 유지한다.
 *
 * @param candidate - 오버랩 후보
 * @param consumer - 오버랩을 소비하는 프레임
 * @returns 후보가 소비자보다 위(회피 대상)이면 true
 * @throws 없음
 *
 * @example
 * ```ts
 * const candidate = (lockupId: string, order: number): OverlayCandidate => ({
 *   contentType: null,
 *   contentElement: null,
 *   childEngines: [],
 *   renderZIndex: 1,
 *   lockupOrderKey: { lockupId, order },
 *   rotatedAabbOf: () => ({ absLeft: 0, absTop: 0, absWidth: 1, absHeight: 1 }),
 * });
 * // 같은 lockup, z 동률: order 3 > 1 → 위 (회피)
 * isOverlayAbove(candidate('L', 3), candidate('L', 1)); // true
 * // 다른 lockup: uid 불일치 → 무회피 (F3)
 * isOverlayAbove(candidate('L2', 3), candidate('L1', 1)); // false
 * ```
 */
const isOverlayAbove = (
  candidate: OverlayCandidate,
  consumer: OverlayConsumer,
): boolean => {
  // 마스터 프레임은 일반 페이지 프레임을 회피하지 않는다 (마스터 레이아웃 고정).
  if (consumer.isMasterProjected === true && candidate.isMasterProjected !== true) {
    return false;
  }
  // 일반 페이지 프레임은 마스터 프레임(underlay/overlay 무관, textWrapMode !== 'none')을 항상 회피한다.
  if (candidate.isMasterProjected === true && consumer.isMasterProjected !== true) {
    return true;
  }
  if (candidate.renderZIndex !== consumer.renderZIndex) {
    return candidate.renderZIndex > consumer.renderZIndex;
  }
  const candidateKey = candidate.lockupOrderKey ?? null;
  const consumerKey = consumer.lockupOrderKey ?? null;
  if (candidateKey === null || consumerKey === null) return false;
  return candidateKey.lockupId === consumerKey.lockupId
    && candidateKey.order > consumerKey.order;
};

/**
 * 오버랩 후보 배열을 커밋/배치 경로와 동일한 규칙으로 필터링한다.
 *
 * 게이트(순서대로):
 * 1. z-순서: `isOverlayAbove(candidate, consumer)` — 양쪽 모두 렌더 z(선언 z + 1)로
 *    비교하고, 동률이면 같은 lockup 멤버 쌍만 내부 순서로 tie-break한다.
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
  let overlay = candidates.filter(e => e.visible !== false);

  overlay = overlay.filter(e => isOverlayAbove(e, consumer));

  overlay = overlay.filter(e => getOverlayWrapMode(e) !== "none");

  overlay = overlay.filter(e =>
    checkTextWrapMm(e.rotatedAabbOf(), consumer.rotatedAabbOf()),
  );

  return overlay;
}
