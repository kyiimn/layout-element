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
import { createLogger } from "@/utils/logger";
import { isPositiveFiniteNumber } from "./color-resolver";

const logger = createLogger("Bleed");

/** bleed 필드만 읽는 소스 — `PageData` 전체 없이 유효 bleed를 해석할 수 있는 최소 형. */
export type BleedSource = Pick<PageData, 'bleedTop' | 'bleedRight' | 'bleedBottom' | 'bleedLeft'>;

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
  page: BleedSource,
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
      logger.warn(
        'spreads mode clamps inner-edge bleed to 0 (fold, not cut) — non-zero value ignored',
      );
    }
  }

  return { top, right, bottom, left };
};

/**
 * pages 출력 모드에서 인접 두 면 사이의 뷰 거터(mm)를 산출한다.
 *
 * 각 면이 trim+bleed 박스를 가진 별도 PDF 페이지가 되는 pages 모드에서는 편집 화면의
 * 면 간 간격이 좌면의 우측 bleed + 우면의 좌측 bleed(비대칭 허용)다. spreads 모드는
 * 접힘이므로 간격이 없다(0). 바깥 좌우 변·상하 bleed는 이 계산에 등장하지 않는다 —
 * 면 원점을 밀지 않고 바깥으로 넘치므로 뷰 거터에 관여하지 않는다.
 *
 * 이 함수가 `_layoutPageOrder`(DOM 배치)와 `buildRowGutters`(§4.2) 양쪽의 유일한
 * 거터 산출 경로다 — 두 경로의 값 발산을 구조적으로 봉쇄한다.
 *
 * @param left - 좌측 면의 bleed 데이터 (유효 bleed는 `resolveEffectiveBleed`가 해석)
 * @param right - 우측 면의 bleed 데이터
 * @param outputMode - 문서 출력 모드. undefined면 'pages' (DocumentData.outputMode 계약)
 * @returns 뷰 거터(mm). spreads 모드 또는 bleed 0이면 0. 항상 0 이상
 * @throws 없음 — 음수·비숫자는 `resolveEffectiveBleed`가 0으로 클램프한다
 *
 * @example
 * ```ts
 * // pages 모드 — 좌면 bleedRight 3mm + 우면 bleedLeft 2mm (비대칭)
 * pairGutterMm({ bleedRight: 3 }, { bleedLeft: 2 }, 'pages');  // → 5
 * // spreads 모드 — 접힘: 간격 없음
 * pairGutterMm({ bleedRight: 3 }, { bleedLeft: 2 }, 'spreads'); // → 0
 * ```
 */
export const pairGutterMm = (
  left: BleedSource,
  right: BleedSource,
  outputMode: 'pages' | 'spreads' | undefined,
): number => {
  if ((outputMode ?? 'pages') !== 'pages') return 0;
  const gap = resolveEffectiveBleed(left).right + resolveEffectiveBleed(right).left;
  return gap > 0 ? gap : 0;
};

/**
 * bleed 필드 중 유효 양수만 골라 `omit-when-undefined/zero` 규약으로 반환한다.
 *
 * `page-engine.ts`와 `master-ops.ts`의 4면 bleed 조건부 직렬화(`undefined`/비양수 생략)를
 * 단일 SSOT로 통합한다. 반환값을 `{ ...pickPositiveBleed(spec) }`로 펼쳐 사용한다.
 *
 * @param spec - bleed 필드를 보유한 소스 (PageData/MasterGeometrySpec 호환)
 * @returns 유효 양수 bleed만 포함한 부분 객체
 * @throws 없음
 *
 * @example
 * ```ts
 * pickPositiveBleed({ bleedTop: 3, bleedRight: 0, bleedBottom: -1, bleedLeft: undefined });
 * // → { bleedTop: 3 }
 * ```
 */
export const pickPositiveBleed = (
  spec: BleedSource,
): Partial<Pick<PageData, 'bleedTop' | 'bleedRight' | 'bleedBottom' | 'bleedLeft'>> => ({
  ...(spec.bleedTop !== undefined && isPositiveFiniteNumber(spec.bleedTop) && { bleedTop: spec.bleedTop }),
  ...(spec.bleedRight !== undefined && isPositiveFiniteNumber(spec.bleedRight) && { bleedRight: spec.bleedRight }),
  ...(spec.bleedBottom !== undefined && isPositiveFiniteNumber(spec.bleedBottom) && { bleedBottom: spec.bleedBottom }),
  ...(spec.bleedLeft !== undefined && isPositiveFiniteNumber(spec.bleedLeft) && { bleedLeft: spec.bleedLeft }),
});
