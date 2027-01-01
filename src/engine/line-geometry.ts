/**
 * 직선(`FrameData.shape === 'line'`) 전용 정규화 및 순수 기하·화살표 연산 모듈.
 *
 * DOM·PDF 라이브러리에 의존하지 않는 순수 엔진 모듈이며, DOM 렌더(`frame.element.ts`)와
 * PDF 렌더(`@publix/imaging/src/pdf/draw-line.ts`)가 동일한 기하·트림·대시 공식을 공유한다.
 *
 * @file src/engine/line-geometry.ts
 */

import {
  DEFAULT_LINE_ARROWHEAD,
  DEFAULT_LINE_ARROW_SCALE,
  DEFAULT_LINE_CAP,
  DEFAULT_LINE_STROKE_COLOR,
  DEFAULT_LINE_STROKE_STYLE,
  DEFAULT_LINE_STROKE_WIDTH_MM,
  LINE_MIN_FRAME_HEIGHT_MM,
  LINE_MIN_LENGTH_MM,
  LINE_SHIFT_ANGLE_STEP_DEG,
  MAX_LINE_ARROW_SCALE,
  MAX_LINE_STROKE_WIDTH_MM,
  MIN_LINE_ARROW_SCALE,
  MIN_LINE_STROKE_WIDTH_MM,
} from "../constants";
import { clampTintPercent, normalizeOptionalTint } from "./tint";
import { isPositiveFiniteNumber, normalizeReservedLookupName } from "./color-resolver";
import type {
  FrameLineStyle,
  LineArrowhead,
  LineCap,
  LineStrokeStyle,
  ResolvedLineStyle,
} from "../types";

export type LinePointMm = { x: number; y: number };

export type LineFrameRect = {
  left: number;
  top: number;
  width: number;
  height: number;
  /** 정규화된 회전각 [-180, 180) deg (0이면 0) */
  rotation: number;
};

export type ConstrainedLineEndpoint = {
  point: LinePointMm;
  /** 스냅된 각도 (deg, 45° 배수) */
  snappedAngleDeg: number;
  /** 스냅 축 분류 — 1D 스마트 가이드 스냅 연동에 사용 */
  axisKind: "horizontal" | "vertical" | "diagonal";
};

export type ArrowheadPrimitive =
  | {
      kind: "polygon";
      points: LinePointMm[];
      trimMm: number;
    }
  | {
      kind: "polyline";
      points: LinePointMm[];
      strokeWidthMm: number;
      lineCap: LineCap;
      trimMm: number;
    }
  | {
      kind: "circle";
      cx: number;
      cy: number;
      r: number;
      filled: boolean;
      strokeWidthMm: number;
      trimMm: number;
    };

const VALID_LINE_STROKE_STYLES = new Set<LineStrokeStyle>([
  "solid",
  "dotted",
  "dashed",
  "dash-dot",
  "double",
]);

const VALID_LINE_CAPS = new Set<LineCap>(["butt", "round", "square"]);

const VALID_LINE_ARROWHEADS = new Set<LineArrowhead>([
  "none",
  "triangle",
  "triangle-open",
  "stealth",
  "circle",
  "circle-open",
  "diamond",
  "bar",
]);

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const round2 = (value: number): number => Math.round(value * 100) / 100;
const round3 = (value: number): number => Math.round(value * 1000) / 1000;

/** 각도를 `[-180, 180)` 범위로 정규화한다 (`-0`은 `0`으로 정규화). */
export const normalizeLineAngleDeg = (deg: number): number => {
  if (!Number.isFinite(deg)) return 0;
  let r = ((deg + 180) % 360 + 360) % 360 - 180;
  if (Math.abs(r) < 1e-9) r = 0;
  return r;
};

export const isValidLineStrokeStyle = (v: unknown): v is LineStrokeStyle =>
  typeof v === "string" && VALID_LINE_STROKE_STYLES.has(v as LineStrokeStyle);

export const isValidLineCap = (v: unknown): v is LineCap =>
  typeof v === "string" && VALID_LINE_CAPS.has(v as LineCap);

export const isValidLineArrowhead = (v: unknown): v is LineArrowhead =>
  typeof v === "string" && VALID_LINE_ARROWHEADS.has(v as LineArrowhead);

/**
 * 선택 필드를 기본값으로 채워 완전한 `ResolvedLineStyle`을 반환한다.
 */
export const resolveLineStyle = (style?: FrameLineStyle): ResolvedLineStyle => ({
  strokeWidth: clamp(
    typeof style?.strokeWidth === "number" && Number.isFinite(style.strokeWidth)
      ? style.strokeWidth
      : DEFAULT_LINE_STROKE_WIDTH_MM,
    MIN_LINE_STROKE_WIDTH_MM,
    MAX_LINE_STROKE_WIDTH_MM,
  ),
  strokeColor:
    typeof style?.strokeColor === "string" && style.strokeColor.trim().length > 0
      ? normalizeReservedLookupName(style.strokeColor)
      : DEFAULT_LINE_STROKE_COLOR,
  ...(typeof style?.strokeTint === "number"
    ? { strokeTint: clampTintPercent(style.strokeTint) }
    : {}),
  ...(typeof style?.strokeOverprint === "boolean"
    ? { strokeOverprint: style.strokeOverprint }
    : {}),
  strokeStyle: isValidLineStrokeStyle(style?.strokeStyle)
    ? style.strokeStyle
    : DEFAULT_LINE_STROKE_STYLE,
  lineCap: isValidLineCap(style?.lineCap) ? style.lineCap : DEFAULT_LINE_CAP,
  startArrow: isValidLineArrowhead(style?.startArrow)
    ? style.startArrow
    : DEFAULT_LINE_ARROWHEAD,
  endArrow: isValidLineArrowhead(style?.endArrow)
    ? style.endArrow
    : DEFAULT_LINE_ARROWHEAD,
  arrowScale: clamp(
    typeof style?.arrowScale === "number" && Number.isFinite(style.arrowScale)
      ? style.arrowScale
      : DEFAULT_LINE_ARROW_SCALE,
    MIN_LINE_ARROW_SCALE,
    MAX_LINE_ARROW_SCALE,
  ),
});

/**
 * `FrameLineStyle`을 omit-when-default 규약으로 정규화한다.
 * 모든 필드가 기본값이면 `undefined`를 반환한다.
 */
export const normalizeLineStyle = (
  style: FrameLineStyle | undefined,
): FrameLineStyle | undefined => {
  if (!style) return undefined;
  const resolved = resolveLineStyle(style);
  const strokeWidth = round3(resolved.strokeWidth);
  const arrowScale = round2(resolved.arrowScale);

  const strokeTint = normalizeOptionalTint(style.strokeTint);
  const out: FrameLineStyle = {
    ...(strokeWidth !== DEFAULT_LINE_STROKE_WIDTH_MM && { strokeWidth }),
    ...(resolved.strokeColor !== DEFAULT_LINE_STROKE_COLOR && {
      strokeColor: resolved.strokeColor,
    }),
    ...(resolved.strokeStyle !== DEFAULT_LINE_STROKE_STYLE && {
      strokeStyle: resolved.strokeStyle,
    }),
    ...(resolved.lineCap !== DEFAULT_LINE_CAP && { lineCap: resolved.lineCap }),
    ...(resolved.startArrow !== DEFAULT_LINE_ARROWHEAD && {
      startArrow: resolved.startArrow,
    }),
    ...(resolved.endArrow !== DEFAULT_LINE_ARROWHEAD && {
      endArrow: resolved.endArrow,
    }),
    ...(arrowScale !== DEFAULT_LINE_ARROW_SCALE && { arrowScale }),
    ...(strokeTint !== undefined && strokeTint !== 100 && { strokeTint }),
    ...(typeof style.strokeOverprint === "boolean" && { strokeOverprint: style.strokeOverprint }),
  };

  return Object.keys(out).length === 0 ? undefined : out;
};

/**
 * 시작점(start) → 끝점(end)으로부터 선 프레임 기하(`left/top/width/height/rotation`)를 계산한다.
 */
export const endpointsToLineFrameRect = (
  start: LinePointMm,
  end: LinePointMm,
  strokeWidthMm: number = DEFAULT_LINE_STROKE_WIDTH_MM,
): LineFrameRect => {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const rawLen = Math.hypot(dx, dy);
  const width = Math.max(LINE_MIN_LENGTH_MM, round2(rawLen));
  const safeStroke = Number.isFinite(strokeWidthMm)
    ? clamp(strokeWidthMm, MIN_LINE_STROKE_WIDTH_MM, MAX_LINE_STROKE_WIDTH_MM)
    : DEFAULT_LINE_STROKE_WIDTH_MM;
  const height = Math.max(LINE_MIN_FRAME_HEIGHT_MM, round3(safeStroke));
  const angleDeg =
    rawLen < 1e-6 ? 0 : normalizeLineAngleDeg((Math.atan2(dy, dx) * 180) / Math.PI);
  const rawRot = Math.abs(angleDeg) < 0.005 ? 0 : round2(angleDeg);
  const rotation = rawRot >= 180 ? -180 : rawRot;
  const cx = (start.x + end.x) / 2;
  const cy = (start.y + end.y) / 2;
  return {
    left: round2(cx - width / 2),
    top: round2(cy - height / 2),
    width,
    height,
    rotation,
  };
};

/**
 * 선 프레임 기하(`left, top, width, height, rotationDeg`)로부터 부모 로컬 공간의
 * 시작점(start)과 끝점(end)을 복원한다.
 */
export const lineFrameRectToEndpoints = (
  rect: { left: number; top: number; width: number; height: number },
  rotationDeg: number = 0,
): { start: LinePointMm; end: LinePointMm } => {
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const rad = (rotationDeg * Math.PI) / 180;
  const halfCos = (rect.width / 2) * Math.cos(rad);
  const halfSin = (rect.width / 2) * Math.sin(rad);
  return {
    start: { x: cx - halfCos, y: cy - halfSin },
    end: { x: cx + halfCos, y: cy + halfSin },
  };
};

/**
 * 앵커(`anchor`) 기준 포인터(`target`)를 `stepDeg`(기본 45°) 배수 방향으로 투영한다.
 * - 수평(0°/±180°)이면 `point.y === anchor.y` 정확 동치
 * - 수직(±90°)이면 `point.x === anchor.x` 정확 동치
 */
export const constrainLineEndpointByAngle = (
  anchor: LinePointMm,
  target: LinePointMm,
  stepDeg: number = LINE_SHIFT_ANGLE_STEP_DEG,
): ConstrainedLineEndpoint => {
  const dx = target.x - anchor.x;
  const dy = target.y - anchor.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) {
    return {
      point: { x: anchor.x, y: anchor.y },
      snappedAngleDeg: 0,
      axisKind: "horizontal",
    };
  }
  const rawDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const safeStep = isPositiveFiniteNumber(stepDeg) ? stepDeg : LINE_SHIFT_ANGLE_STEP_DEG;
  const snappedDeg = normalizeLineAngleDeg(Math.round(rawDeg / safeStep) * safeStep);
  const normMod = ((snappedDeg % 180) + 180) % 180;

  if (normMod === 0) {
    return {
      point: { x: target.x, y: anchor.y },
      snappedAngleDeg: snappedDeg,
      axisKind: "horizontal",
    };
  }
  if (normMod === 90) {
    return {
      point: { x: anchor.x, y: target.y },
      snappedAngleDeg: snappedDeg,
      axisKind: "vertical",
    };
  }
  const rad = (snappedDeg * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const proj = Math.max(0, dx * ux + dy * uy);
  return {
    point: { x: anchor.x + proj * ux, y: anchor.y + proj * uy },
    snappedAngleDeg: snappedDeg,
    axisKind: "diagonal",
  };
};

/**
 * 선 모양별 대시 배열 (단위: 호출자 단위 — mm 또는 pt).
 */
export const computeLineDashArray = (
  strokeStyle: LineStrokeStyle,
  strokeWidth: number,
  lineCap: LineCap = "butt",
): number[] => {
  const safeWidth =
    typeof strokeWidth === "number" && Number.isFinite(strokeWidth)
      ? strokeWidth
      : DEFAULT_LINE_STROKE_WIDTH_MM;
  const t = Math.max(safeWidth, 0.01);
  switch (strokeStyle) {
    case "dashed":
      return [t * 3, t * 1.5];
    case "dotted":
      return lineCap === "round" ? [t * 0.01, t * 2] : [t, t];
    case "dash-dot":
      return [t * 4, t * 1.5, t, t * 1.5];
    case "solid":
    case "double":
    default:
      return [];
  }
};

/**
 * 이중선(`strokeStyle === 'double'`)의 평행선 두께와 중심선 오프셋.
 */
export const computeDoubleLineMetrics = (
  strokeWidth: number,
): { bandWidth: number; offset: number } => {
  const safeWidth =
    typeof strokeWidth === "number" && Number.isFinite(strokeWidth) && strokeWidth >= 0
      ? strokeWidth
      : DEFAULT_LINE_STROKE_WIDTH_MM;
  return {
    bandWidth: safeWidth / 3,
    offset: safeWidth / 3,
  };
};

/**
 * 프레임 로컬 좌표계에서 화살표 프리미티브 기하를 계산한다.
 * @param arrowhead - 화살표 종류
 * @param strokeWidthMm - 선 굵기 (mm)
 * @param arrowScale - 화살표 크기 배율
 * @param tipX - 끝점 X (`start`: 0, `end`: width)
 * @param cy - 중심선 Y (`height / 2`)
 * @param dir - 진행 방향 (`start`: -1, `end`: +1)
 */
export const computeArrowheadGeometry = (
  arrowhead: LineArrowhead,
  strokeWidthMm: number,
  arrowScale: number,
  tipX: number,
  cy: number,
  dir: -1 | 1,
): ArrowheadPrimitive | null => {
  if (arrowhead === "none") return null;
  if (!Number.isFinite(tipX) || !Number.isFinite(cy)) return null;

  const safeWidth =
    typeof strokeWidthMm === "number" && Number.isFinite(strokeWidthMm)
      ? strokeWidthMm
      : DEFAULT_LINE_STROKE_WIDTH_MM;
  const safeScale =
    typeof arrowScale === "number" && Number.isFinite(arrowScale) && arrowScale > 0
      ? clamp(arrowScale, MIN_LINE_ARROW_SCALE, MAX_LINE_ARROW_SCALE)
      : DEFAULT_LINE_ARROW_SCALE;
  const t = Math.max(safeWidth, MIN_LINE_STROKE_WIDTH_MM);
  const s = dir;
  const u = Math.max(t, DEFAULT_LINE_STROKE_WIDTH_MM) * safeScale;

  switch (arrowhead) {
    case "triangle":
      return {
        kind: "polygon",
        points: [
          { x: tipX, y: cy },
          { x: tipX - s * 3.2 * u, y: cy - 1.4 * u },
          { x: tipX - s * 3.2 * u, y: cy + 1.4 * u },
        ],
        trimMm: 2.6 * u,
      };
    case "triangle-open":
      return {
        kind: "polyline",
        points: [
          { x: tipX - s * 2.8 * u, y: cy - 1.5 * u },
          { x: tipX - s * 0.4 * t, y: cy },
          { x: tipX - s * 2.8 * u, y: cy + 1.5 * u },
        ],
        strokeWidthMm: t,
        lineCap: "round",
        trimMm: 0.8 * t,
      };
    case "stealth":
      return {
        kind: "polygon",
        points: [
          { x: tipX, y: cy },
          { x: tipX - s * 3.6 * u, y: cy - 1.5 * u },
          { x: tipX - s * 2.4 * u, y: cy },
          { x: tipX - s * 3.6 * u, y: cy + 1.5 * u },
        ],
        trimMm: 2.2 * u,
      };
    case "circle":
      return {
        kind: "circle",
        cx: tipX - s * 1.3 * u,
        cy,
        r: 1.3 * u,
        filled: true,
        strokeWidthMm: 0,
        trimMm: 1.3 * u,
      };
    case "circle-open":
      return {
        kind: "circle",
        cx: tipX - s * 1.3 * u,
        cy,
        r: Math.max(0.2, 1.3 * u - t / 2),
        filled: false,
        strokeWidthMm: t,
        trimMm: Math.max(0, 2.6 * u - t / 2),
      };
    case "diamond":
      return {
        kind: "polygon",
        points: [
          { x: tipX, y: cy },
          { x: tipX - s * 1.8 * u, y: cy - 1.3 * u },
          { x: tipX - s * 3.6 * u, y: cy },
          { x: tipX - s * 1.8 * u, y: cy + 1.3 * u },
        ],
        trimMm: 3.2 * u,
      };
    case "bar":
      return {
        kind: "polyline",
        points: [
          { x: tipX - s * (t / 2), y: cy - 1.8 * u },
          { x: tipX - s * (t / 2), y: cy + 1.8 * u },
        ],
        strokeWidthMm: t,
        lineCap: "butt",
        trimMm: t / 2,
      };
    default:
      return null;
  }
};

/**
 * 양끝 화살표 단축 거리를 반영한 선 본체 `[x1, x2]` 구간(mm)을 계산한다.
 * 선 길이가 양끝 트림 합 이하이면 `null`을 반환해 본체 스트로크를 생략한다.
 */
export const computeTrimmedLineSegmentMm = (
  widthMm: number,
  startTrimMm: number,
  endTrimMm: number,
): { x1: number; x2: number } | null => {
  if (
    !isPositiveFiniteNumber(widthMm) ||
    !Number.isFinite(startTrimMm) ||
    !Number.isFinite(endTrimMm)
  ) {
    return null;
  }
  const x1 = startTrimMm;
  const x2 = widthMm - endTrimMm;
  if (x2 <= x1 + 1e-4) return null;
  return { x1, x2 };
};
