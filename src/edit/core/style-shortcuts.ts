import {
  SHORTCUT_BOLD_WEIGHT,
  SHORTCUT_MIN_FONT_SIZE,
  SHORTCUT_MIN_SPACE_RATIO,
  SHORTCUT_OUTLINE_THICKNESS,
} from "@/constants";
import type { TextInlineStyle } from "@/types/style";
import type { NumericInlineMetricField } from "../run-map";
import type { EditableKeyEvent } from "./key-policy";

/**
 * 서식 수치 증감의 단일 소스 (NOTE_EDITING_SHARED_MECHANISM_PLAN §6 B-2 — D4).
 *
 * 본문·각주 표면이 공유하는 "수치형 인라인 필드 상대 증감" 공식이다. 부동소수점
 * 오차 누적을 막기 위해 결과를 1e-9 정밀도로 반올림하고, 엔진 폭 계산이 음수가
 * 되지 않도록 필드별 하한(`fontSize`, `spaceRatio`)으로 클램프한다.
 * `widthRatio`/`letterSpacing` 상한은 엔진이 이미 감당하므로 두지 않는다.
 */

const METRIC_PRECISION = 1_000_000_000;

/** 수치형 필드의 하한 클램프 값. */
const metricMinValue = (field: NumericInlineMetricField): number =>
  field === "fontSize" ? SHORTCUT_MIN_FONT_SIZE
    : field === "spaceRatio" ? SHORTCUT_MIN_SPACE_RATIO
    : Number.NEGATIVE_INFINITY;

/**
 * 현재 값에 `delta`를 더하고 하한 클램프 + 1e-9 반올림한 다음 값을 반환한다.
 *
 * @param field - 수치형 인라인 스타일 필드
 * @param current - 현재 스타일 수치
 * @param delta - 증감량
 * @returns 하한 클램프 및 반올림된 다음 수치
 */
export const adjustMetricValue = (
  field: NumericInlineMetricField,
  current: number,
  delta: number,
): number =>
  Math.max(metricMinValue(field), Math.round((current + delta) * METRIC_PRECISION) / METRIC_PRECISION);

export type ShortcutSteps = {
  fontSize: number;
  widthRatio: number;
  letterSpacing: number;
  spaceRatio: number;
};

export type StyleShortcutCommand =
  | { kind: "toggle"; field: "fontWeight"; value: number }
  | { kind: "toggle"; field: "fontStyle"; value: "italic" }
  | { kind: "toggle"; field: "underline"; value: true }
  | { kind: "toggle"; field: "breakline"; value: true }
  | { kind: "toggle"; field: "outline"; value: number }
  | { kind: "adjust"; field: NumericInlineMetricField; delta: number }
  | { kind: "indentList"; delta: 1 | -1 };

/**
 * 키보드 이벤트를 서식/목록 들여쓰기 단축키 명령으로 파싱한다.
 *
 * @param event - 구조적 키보드 이벤트
 * @param steps - 필드별 증감 스텝
 * @returns 매칭된 단축키 명령, 해당 없으면 null
 */
export const parseStyleShortcut = (
  event: EditableKeyEvent,
  steps: ShortcutSteps,
): StyleShortcutCommand | null => {
  if (!event.ctrlKey && !event.metaKey) return null;
  const key = event.key.toLowerCase();
  const alt = event.altKey;
  const shift = event.shiftKey;

  if (!alt && !shift) {
    if (event.code === "BracketRight") return { kind: "indentList", delta: 1 };
    if (event.code === "BracketLeft") return { kind: "indentList", delta: -1 };
    if (key === "b") return { kind: "toggle", field: "fontWeight", value: SHORTCUT_BOLD_WEIGHT };
    if (key === "i") return { kind: "toggle", field: "fontStyle", value: "italic" };
    if (key === "u") return { kind: "toggle", field: "underline", value: true };
    return null;
  }
  if (!alt) {
    if (key === "x") return { kind: "toggle", field: "breakline", value: true };
    if (key === "o") return { kind: "toggle", field: "outline", value: SHORTCUT_OUTLINE_THICKNESS };
    if (event.code === "Period") return { kind: "adjust", field: "fontSize", delta: steps.fontSize };
    if (event.code === "Comma") return { kind: "adjust", field: "fontSize", delta: -steps.fontSize };
    return null;
  }
  if (!shift) {
    if (event.code === "BracketLeft") return { kind: "adjust", field: "widthRatio", delta: steps.widthRatio };
    if (event.code === "BracketRight") return { kind: "adjust", field: "widthRatio", delta: -steps.widthRatio };
    return null;
  }
  if (event.code === "BracketLeft") return { kind: "adjust", field: "letterSpacing", delta: steps.letterSpacing };
  if (event.code === "BracketRight") return { kind: "adjust", field: "letterSpacing", delta: -steps.letterSpacing };
  if (event.code === "Comma") return { kind: "adjust", field: "spaceRatio", delta: steps.spaceRatio };
  if (event.code === "Period") return { kind: "adjust", field: "spaceRatio", delta: -steps.spaceRatio };
  return null;
};

/** 서식 단축키가 적용되는 대상(본문·각주 표면 어댑터). */
export type StyleShortcutTarget = {
  toggle<K extends keyof TextInlineStyle>(field: K, value: NonNullable<TextInlineStyle[K]>): void;
  adjust(field: NumericInlineMetricField, delta: number): void;
  indentList?: (delta: 1 | -1) => boolean;
};

/**
 * 파싱된 단축키 명령을 대상의 toggle/adjust/indentList 경로로 전달한다(D4 단일 소스).
 *
 * toggle 필드별로 분기해 `cmd.value`를 각 필드 타입으로 좁힌다 — 본문·각주
 * 어댑터가 각자 소유한 선택/커서(pending) 토글·증감을 공통 진입점으로 호출한다.
 *
 * @param cmd - `parseStyleShortcut`이 반환한 단축키 명령
 * @param target - 본문·각주 표면 어댑터
 * @returns 명령이 실제로 적용되었으면 true
 */
export const applyStyleShortcutCommand = (
  cmd: StyleShortcutCommand,
  target: StyleShortcutTarget,
): boolean => {
  if (cmd.kind === "indentList") {
    return target.indentList?.(cmd.delta) ?? false;
  }
  if (cmd.kind === "adjust") {
    target.adjust(cmd.field, cmd.delta);
    return true;
  }
  switch (cmd.field) {
    case "fontWeight":
      target.toggle("fontWeight", cmd.value);
      return true;
    case "fontStyle":
      target.toggle("fontStyle", cmd.value);
      return true;
    case "underline":
      target.toggle("underline", cmd.value);
      return true;
    case "breakline":
      target.toggle("breakline", cmd.value);
      return true;
    case "outline":
      target.toggle("outline", cmd.value);
      return true;
  }
  return false;
};
