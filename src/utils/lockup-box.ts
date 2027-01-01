/**
 * lockup 묶음 박스 오버레이 기하 유틸.
 *
 * 멤버 프레임의 union bbox를 계산하는 순수 함수와, 그 결과를 SVG `<rect>`로
 * 그리는 헬퍼다. 좌표는 `getBoundingClientRect`(transform/scale 반영)를 쓰지
 * 않고 부모 로컬 px 단위(엔진 mm × ppm + 임시 병진)를 사용한다 — 엔진 우선
 * 원칙에 따라 DOM px를 계산에 역주입하지 않는다.
 *
 * @file src/utils/lockup-box.ts
 */

import { rotationAboutCenterTransform, composeTransform, rotatedAabb, translationTransform } from "@/engine/affine-transform";
import { isPositiveFiniteNumber } from "@/engine/color-resolver";
import { readHostTranslate } from "./host-transform";

/** 부모 로컬 사각형 (px). */
export type LockupBoxRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

/**
 * 멤버 엔진의 부모 로컬 기하로 회전 AABB를 계산한다 (부모 로컬 mm).
 *
 * 회전 없는 프레임은 스켈레톤 rect(`relLeft/relTop/width/height`)를 그대로
 * 반환한다. 회전 있는 프레임은 엔진 `absTransform`의 자가 로컬 변환
 * `Translate(relLeft, relTop) ∘ Spin(W/2, H/2)`과 동일한 합성으로 사각형을
 * 회전시켜 그 AABB를 산출한다 — lockup 박스가 회전된 영역을 모두 커버하도록
 * 한다. `rotation`은 엔진 `rotation`(CSS 시계방향, 도)을 그대로 사용한다.
 *
 * @param geo - 멤버 부모 로컬 기하 (`relLeft/relTop/width/height/rotation`)
 * @returns 부모 로컬 mm 회전 AABB
 * @throws 없음
 * @example
 * ```ts
 * const aabb = lockupMemberAabbMm({
 *   relLeft: 10, relTop: 10, width: 100, height: 50, rotation: 45,
 * });
 * ```
 */
export function lockupMemberAabbMm(geo: {
  relLeft: number;
  relTop: number;
  width: number;
  height: number;
  rotation: number;
}): LockupBoxRect {
  if (geo.rotation === 0) {
    return { left: geo.relLeft, top: geo.relTop, width: geo.width, height: geo.height };
  }
  const spin = rotationAboutCenterTransform(geo.rotation, geo.width / 2, geo.height / 2);
  const local = composeTransform(translationTransform(geo.relLeft, geo.relTop), spin);
  const aabb = rotatedAabb(local, { absLeft: 0, absTop: 0, absWidth: geo.width, absHeight: geo.height });
  return { left: aabb.absLeft, top: aabb.absTop, width: aabb.absWidth, height: aabb.absHeight };
}

/**
 * lockup 멤버 프레임들의 union bbox를 계산한다 (단위 무관 — px 사각형 배열 입력).
 *
 * @param rects - 멤버별 부모 로컬 사각형
 * @returns union 사각형. 유효 사각형이 2개 미만이면 null
 * @throws 없음
 * @example
 * ```ts
 * const box = computeLockupBoxUnion(pxRects);
 * if (box) drawLockupBoxRect(layer, box);
 * ```
 */
export function computeLockupBoxUnion(rects: readonly LockupBoxRect[]): LockupBoxRect | null {
  if (rects.length < 2) return null;
  let minLeft = Infinity;
  let minTop = Infinity;
  let maxRight = -Infinity;
  let maxBottom = -Infinity;
  for (const rect of rects) {
    minLeft = Math.min(minLeft, rect.left);
    minTop = Math.min(minTop, rect.top);
    maxRight = Math.max(maxRight, rect.left + rect.width);
    maxBottom = Math.max(maxBottom, rect.top + rect.height);
  }
  if (!Number.isFinite(minLeft) || !Number.isFinite(minTop)) return null;
  return {
    left: minLeft,
    top: minTop,
    width: Math.max(0, maxRight - minLeft),
    height: Math.max(0, maxBottom - minTop),
  };
}

/**
 * lockup 박스 오버레이 SVG를 생성한다 (부모 로컬, pointer-events none).
 *
 * @param zIndex - 오버레이 z-index
 * @returns 위치가 잡힌 SVG 요소
 * @throws 없음
 */
export function createLockupBoxLayer(zIndex: number): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('lockup-box-layer');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  svg.style.cssText = [
    'position: absolute',
    'left: 0',
    'top: 0',
    'width: 100%',
    'height: 100%',
    'overflow: visible',
    'pointer-events: none',
    `z-index: ${zIndex}`,
    'display: block',
  ].join(';');
  return svg;
}

/** lockup 박스 오버레이 대상 멤버의 최소 표면 (프레임 요소). */
export interface LockupBoxMember extends HTMLElement {
  readonly engine: {
    readonly relLeft: number;
    readonly relTop: number;
    readonly absWidth: number;
    readonly absHeight: number;
    readonly rotation?: number;
  } | undefined;
}

/**
 * 호스트 인라인 스타일의 `mm` 수치 문자열을 파싱한다.
 *
 * 크로스페이지 스냅 프리뷰(`_applySpanInline`)는 `style.left/top/width/height`에
 * `${mm}mm`를 기록해 엔진 기하를 일시 덮어쓴다. lockup 박스가 인라인 프리뷰
 * 위치를 놓쳐 이전 페이지에 남지 않도록 해당 값을 우선 읽는다.
 *
 * @param value - 인라인 스타일 문자열 (예: `"12.5mm"`)
 * @returns 파싱된 mm 수치. 비어 있거나 mm 단위가 아니면 null
 * @throws 없음
 */
const readInlineMm = (value: string): number | null => {
  const trimmed = value.trim();
  if (!trimmed.endsWith('mm')) return null;
  const numPart = trimmed.slice(0, -2).trim();
  if (numPart.length === 0) return null;
  const parsed = Number(numPart);
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * lockup 박스 오버레이를 갱신하고 (필요 시) 생성한 레이어를 반환한다.
 *
 * 페이지/프레임 두 호스트가 동일한 기하·레이어 수명 규칙을 쓰도록 단일화한다 —
 * 멤버 2개 미만·ppm 0·union 없음이면 레이어를 제거하고 null을 반환한다.
 *
 * @param root - 레이어를 부착할 shadow root
 * @param layer - 현재 레이어 (없으면 null)
 * @param members - lockup 멤버 요소 (null이면 해제)
 * @param ppm - px/mm 변환 비율
 * @param zIndex - 생성 시 레이어 z-index
 * @returns 갱신된 레이어, 제거되었으면 null
 * @throws 없음
 * @example
 * ```ts
 * el._lockupBoxEl = updateLockupBoxOverlay(el._shadowRoot, el._lockupBoxEl, members, ppm, 99996);
 * ```
 */
export function updateLockupBoxOverlay(
  root: ShadowRoot,
  layer: SVGSVGElement | null,
  members: readonly LockupBoxMember[] | null,
  ppm: number,
  zIndex: number,
): SVGSVGElement | null {
  const clear = (): null => {
    layer?.remove();
    return null;
  };
  if (!members || members.length < 2) return clear();
  if (!isPositiveFiniteNumber(ppm)) return clear();

  const rects: LockupBoxRect[] = [];
  for (const member of members) {
    const engine = member.engine;
    if (!engine) continue;
    const translate = readHostTranslate(member);
    const aabb = lockupMemberAabbMm({
      relLeft: readInlineMm(member.style.left) ?? engine.relLeft,
      relTop: readInlineMm(member.style.top) ?? engine.relTop,
      width: readInlineMm(member.style.width) ?? engine.absWidth,
      height: readInlineMm(member.style.height) ?? engine.absHeight,
      rotation: engine.rotation ?? 0,
    });
    rects.push({
      left: aabb.left * ppm + translate.x,
      top: aabb.top * ppm + translate.y,
      width: aabb.width * ppm,
      height: aabb.height * ppm,
    });
  }

  const box = computeLockupBoxUnion(rects);
  if (box === null) return clear();
  const target = layer === null || !layer.isConnected ? createLockupBoxLayer(zIndex) : layer;
  if (target !== layer) root.appendChild(target);
  drawLockupBoxRect(target, box);
  return target;
}

/**
 * 오버레이 SVG에 lockup union 사각형을 (재)그린다.
 *
 * 기존 `<rect>`를 제거한 뒤 새 사각형을 추가한다. 1px 안쪽 오프셋으로 멤버
 * 프레임의 `selected`/`lockup-selected` 아웃라인과 겹치지 않게 한다.
 *
 * @param layer - 오버레이 SVG
 * @param rect - 부모 로컬 px 사각형
 * @returns 없음
 * @throws 없음
 */
export function drawLockupBoxRect(layer: SVGSVGElement, rect: LockupBoxRect): void {
  for (const child of Array.from(layer.children)) child.remove();
  const pad = 1;
  const rectEl = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  rectEl.setAttribute('x', (rect.left - pad).toFixed(2));
  rectEl.setAttribute('y', (rect.top - pad).toFixed(2));
  rectEl.setAttribute('width', (rect.width + pad * 2).toFixed(2));
  rectEl.setAttribute('height', (rect.height + pad * 2).toFixed(2));
  rectEl.setAttribute('fill', 'rgba(255, 59, 48, 0.02)');
  rectEl.setAttribute('stroke', '#ff3b30');
  rectEl.setAttribute('stroke-width', '2');
  rectEl.setAttribute('stroke-dasharray', '6 4');
  rectEl.setAttribute('data-lockup-box', '');
  layer.appendChild(rectEl);
}
