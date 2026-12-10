import { SHORTCUT_MIN_FONT_SIZE, SHORTCUT_MIN_SPACE_RATIO } from "@/constants";
import type { NumericInlineMetricField } from "../run-map";

/**
 * 서식 수치 증감의 단일 소스 (NOTE_EDITING_SHARED_MECHANISM_PLAN §6 B-2 — D4).
 *
 * 본문·각주 표면이 공유하는 "수치형 인라인 필드 상대 증감" 공식이다. 부동소수점
 * 오차 누적을 막기 위해 결과를 1e-9 정밀도로 반올림하고, 엔진 폭 계산이 음수가
 * 되지 않도록 필드별 하한(`fontSize`, `spaceRatio`)으로 클램프한다.
 * `widthRatio`/`letterSpacing` 상한은 엔진이 이미 감당하므로 두지 않는다.
 */

export const METRIC_PRECISION = 1_000_000_000;

/** 수치형 필드의 하한 클램프 값. */
export const metricMinValue = (field: NumericInlineMetricField): number =>
  field === "fontSize" ? SHORTCUT_MIN_FONT_SIZE
    : field === "spaceRatio" ? SHORTCUT_MIN_SPACE_RATIO
    : Number.NEGATIVE_INFINITY;

/** 현재 값에 `delta`를 더하고 하한 클램프 + 1e-9 반올림한 다음 값을 반환한다. */
export const adjustMetricValue = (
  field: NumericInlineMetricField,
  current: number,
  delta: number,
): number =>
  Math.max(metricMinValue(field), Math.round((current + delta) * METRIC_PRECISION) / METRIC_PRECISION);
