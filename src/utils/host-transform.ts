import { applyTransform, inverseTransform, effectiveRotationDeg, type AbsTransform } from "@/engine/affine-transform";

/**
 * 프레임 host `style.transform`의 **단일 소유 헬퍼** (docs/ENGINE.md § 13.5).
 *
 * 회전(`rotation` 속성)과 병진(reparent 드래그의 임시 translate)이 하나의
 * `style.transform`을 공유하므로, 모든 기록자는 이 헬퍼로만 쓴다 — 직접
 * `style.transform = 'translate(...)'`을 쓰면 회전을 지우고, 직접
 * `style.transform = ''`을 쓰면 병진과 회전이 함께 소거되어 회전 프레임의
 * reparent 드래그가 시각적으로 점프한다.
 *
 * 표현 규약:
 * - 회전 0 + 병진 0 → `''` (기존 비회전 문서와 byte-identical DOM)
 * - 회전 0 + 병진 ≠ 0 → `translate(Xpx, Ypx)` (기존 표현 그대로)
 * - 회전 ≠ 0 → `translate(Xpx, Ypx) rotate(Rdeg)` — CSS 규약과 동일 표현식
 *
 * `rotationDeg`를 생략하면 요소의 현재 `rotation` 속성에서 회전을 유지한다 —
 * "병진 해제, 회전 유지" reset 계약 (docs/ENGINE.md § 13.5). 명시적 `0`은
 * 회전 해제로 간주한다 (`??`는 0을 생략과 구분한다).
 *
 * @param el - 변환을 적용할 host 요소 (보통 `x-layout-frame`)
 * @param options - 병진(px)과 회전(도). translate 생략은 0, rotationDeg 생략은 현재 회전 유지
 * @returns 없음. `el.style.transform`을 갱신한다
 *
 * @example
 * ```ts
 * // reparent 드래그 중 임시 병진 (회전 보존):
 * applyHostTransform(frame, { translateX: 12, translateY: -4 });
 * // 드래그 종료 — 병진 해제, 회전 유지:
 * applyHostTransform(frame, {});
 * // 회전 갱신:
 * applyHostTransform(frame, { rotationDeg: frame.rotation ?? 0 });
 * ```
 */
export function applyHostTransform(
  el: HTMLElement,
  options: { translateX?: number; translateY?: number; rotationDeg?: number },
): void {
  const tx = options.translateX ?? 0;
  const ty = options.translateY ?? 0;
  // duck-typing: LayoutFrameElement 직접 import 시 frame.element → @/utils 순환 발생.
  const rot = options.rotationDeg ?? (el as { rotation?: number | undefined }).rotation ?? 0;
  const hasTranslate = tx !== 0 || ty !== 0;
  const hasRotation = rot !== 0;

  if (!hasTranslate && !hasRotation) {
    el.style.transform = '';
    return;
  }
  if (!hasRotation) {
    el.style.transform = `translate(${tx}px, ${ty}px)`;
    return;
  }
  if (!hasTranslate) {
    el.style.transform = `rotate(${rot}deg)`;
    return;
  }
  el.style.transform = `translate(${tx}px, ${ty}px) rotate(${rot}deg)`;
}

/**
 * host `style.transform`에서 현재 임시 병진(px)을 읽는다.
 *
 * `applyHostTransform`의 단일 소유 표현 규약에 따라 `translate(Xpx, Ypx)`를
 * 파싱한다. 회전만 있거나 병진이 없으면 `{ x: 0, y: 0 }`을 반환한다.
 * reparent/크로스페이지 드래그 중 엔진 `relLeft/relTop`에 반영되지 않는 임시
 * translate를 lockup 박스 등 소비처가 보정할 때 사용한다.
 *
 * @param el - host 요소 (보통 `x-layout-frame`)
 * @returns 현재 병진 오프셋 (px)
 * @throws 없음
 * @example
 * ```ts
 * const { x, y } = readHostTranslate(frame);
 * ```
 */
export function readHostTranslate(el: HTMLElement): { x: number; y: number } {
  const transform = el.style.transform;
  if (!transform) return { x: 0, y: 0 };
  const match = /translate\(\s*(-?\d+(?:\.\d+)?)px\s*,\s*(-?\d+(?:\.\d+)?)px\s*\)/.exec(transform);
  if (!match) return { x: 0, y: 0 };
  return { x: parseFloat(match[1]!), y: parseFloat(match[2]!) };
}

/**
 * 프레임의 S-abs→P 아핀을 CSS `transform-origin: center` 회전 각도(도)로
 * 환산한다 — DOM 표시는 프레임 자기 중심 회전 하나로 표현되며(§5), 유효 각도는
 * 합성 행렬의 atan2로 산출한다 (float 체인 드리프트 흡수).
 *
 * @param transform - 소유 프레임의 S-abs 아핀 (absTransformS). null/undefined = 회전 없음
 * @returns 유효 각도 (도, `[-180, 180)`). 회전 없으면 0
 *
 * @example
 * ```ts
 * hostRotationDeg(frame.engine?.absTransformS); // 30 (중첩 Σθ 포함)
 * ```
 */
export function hostRotationDeg(transform: AbsTransform | null | undefined): number {
  if (!transform) return 0;
  const deg = effectiveRotationDeg(transform);
  return Math.abs(deg) < 1e-9 ? 0 : deg;
}

/** 컨테이너 엔진 duck-type — `absTransformS`/`absRect` 소유 (Frame·TableCell·Page 공통). */
interface ContainerTransformSource {
  absTransformS: AbsTransform;
  absRect: { absLeft: number; absTop: number };
}

/**
 * 화면 좌표를 컨테이너 **콘텐츠 영역** mm 좌표로 매핑한다
 * (docs/EDITING_LAYOUT.md § 9.1.7, 리뷰 B-3 — insert/placegun 공용).
 *
 * 비회전 컨테이너는 기존 AABB 경로(`clientX − rect.left`)를 그대로 쓴다
 * (byte-identity). **회전 컨테이너**(유효 회전 ≠ 0, 180° 포함)는 AABB가 로컬 mm를
 * 오매핑하므로 소유 페이지 rect를 앵커로 지면 절대 mm를 산출한 뒤 컨테이너의
 * `absTransformS` 역변환으로 S-절대 좌표를 복원하고 원점(`absRect`)·패딩을 차감한다
 * — EDITING_LAYOUT.md § 9.1.1 클릭 공식과 동일한 좌표 계약.
 *
 * @param container - 대상 컨테이너 요소 (page/frame/td — `engine` 노출)
 * @param clientX - 화면 X 좌표
 * @param clientY - 화면 Y 좌표
 * @param pxToMm - 화면 px→mm 변환 (EditManager.screenPxToMm — ppm·scale 포함)
 * @param paddingLeft - 컨테이너 좌측 패딩 (mm, 콘텐츠 원점 보정)
 * @param paddingTop - 컨테이너 상단 패딩 (mm)
 * @returns 컨테이너 콘텐츠 영역 기준 `{ left, top }` mm
 *
 * @example
 * ```ts
 * // 회전 30° 프레임 컨테이너 내부 클릭 지점의 로컬 mm:
 * screenPointToContainerMm(frame, e.clientX, e.clientY,
 *   (px) => manager.screenPxToMm(px), frame.paddingLeft ?? 0, frame.paddingTop ?? 0);
 * ```
 */
export function screenPointToContainerMm(
  container: HTMLElement,
  clientX: number,
  clientY: number,
  pxToMm: (px: number) => number,
  paddingLeft: number,
  paddingTop: number,
): { left: number; top: number } {
  const engine = (container as { engine?: ContainerTransformSource | null }).engine;
  const tS = engine?.absTransformS;
  // A-1 관례와 동일 술어: 회전 존재(180° 포함) 판정. 항등/병환이면 기존 AABB 경로.
  const rotated = !!tS && !(tS.a > 0 && Math.abs(tS.b) <= 1e-9 && Math.abs(tS.c) <= 1e-9);
  if (rotated) {
    const pageRect = (container.closest('x-layout-page') as HTMLElement | null)?.getBoundingClientRect();
    if (pageRect) {
      const ax = pxToMm(clientX - pageRect.left);
      const ay = pxToMm(clientY - pageRect.top);
      const local = applyTransform(inverseTransform(tS), ax, ay);
      const origin = engine.absRect;
      return { left: local.x - origin.absLeft - paddingLeft, top: local.y - origin.absTop - paddingTop };
    }
  }
  const rect = container.getBoundingClientRect();
  return { left: pxToMm(clientX - rect.left) - paddingLeft, top: pxToMm(clientY - rect.top) - paddingTop };
}