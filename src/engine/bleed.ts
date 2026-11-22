/**
 * 재단 여백(bleed) 유효값 해석 (DOM-free, mm 기반 — Node 호환).
 *
 * 한 면의 유효 bleed 4면을 반환하는 단일 소스다. 편집 표시(가이드·containment
 * 완화)와 PDF 박스 계산이 반드시 같은 함수를 소비해 화면과 출력이 어긋나지
 * 않게 한다.
 *
 * 좌표 불변(T2): bleed는 레이아웃 좌표를 바꾸지 않는다. 이 함수는 오직
 * 표시·출력 경계값을 산출할 뿐, 페이지 루트 크기·프레임 좌표에는 관여하지
 * 않는다.
 *
 * @file src/engine/bleed.ts
 */

import type { PageData } from "@/types";

/**
 * 한 면의 유효 bleed 4면을 반환한다 (mm).
 *
 * @param page - 페이지 데이터
 * @param options.spreadsMode - spreads 출력 모드면 true. 이 문서의
 *   "스프레드 인접 경계"는 접힘이므로, 해당 쪽 bleed를 0으로 강제 클램프한다.
 * @param options.innerEdges - spreadsMode에서만 사용. 인접 경계 방향
 *   ('left' | 'right' | 둘 다) — 행 내 슬롯 위치로 결정된다.
 * @returns 4면 유효 bleed (항상 0 이상, 0이면 해당 변 bleed 없음)
 * @throws 없음 — 음수·비숫자는 0으로 클램프해 치유한다
 *
 * @example
 * // pages 모드 — 4면 그대로 (음수는 0 클램프)
 * resolveEffectiveBleed({ width: 257, height: 370, columns: 6, gap: 3,
 *   paragraphStyle: {}, textStyle: {}, bleedLeft: 3, bleedRight: 3,
 *   bleedTop: 3, bleedBottom: -1 });
 * // → { top: 3, right: 3, bottom: 0, left: 3 }
 *
 * // spreads 모드 — 좌측이 인접 경계(접힘)면 좌측 bleed를 0으로 클램프
 * resolveEffectiveBleed({ width: 257, height: 370, columns: 6, gap: 3,
 *   paragraphStyle: {}, textStyle: {}, bleedLeft: 3, bleedRight: 3 },
 *   { spreadsMode: true, innerEdges: ['left'] });
 * // → { top: 0, right: 3, bottom: 0, left: 0 }
 */
export const resolveEffectiveBleed = (
  page: PageData,
  options?: { spreadsMode?: boolean; innerEdges?: ('left' | 'right')[] },
): { top: number; right: number; bottom: number; left: number } => {
  const clamp = (value: number | undefined): number =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;

  let top = clamp(page.bleedTop);
  let right = clamp(page.bleedRight);
  let bottom = clamp(page.bleedBottom);
  let left = clamp(page.bleedLeft);

  if (options?.spreadsMode && options.innerEdges?.length) {
    // 스프레드 인접 경계는 접힘이므로 자르지 않는다 — bleed를 0으로 강제
    // 클램프한다(§1.2). 0이 아닌 값이 설정돼 있으면 모순 설정을 1회 경고한다.
    // `left`/`right`는 위 `clamp()`가 이미 음수·NaN을 0으로 정규화했으므로
    // 그 값과 직접 비교하면 된다 (원시 객체 재생성 불필요).
    let clampedAny = false;
    for (const edge of options.innerEdges) {
      if (edge === 'left' && left > 0) { left = 0; clampedAny = true; }
      if (edge === 'right' && right > 0) { right = 0; clampedAny = true; }
    }
    if (clampedAny) {
      console.warn(
        '[bleed] spreads mode clamps inner-edge bleed to 0 (fold, not cut) — non-zero value ignored',
      );
    }
  }

  return { top, right, bottom, left };
};
