import type { FrameBorderStyle, ResolvedCornerRadii } from "@/types";
import { isPositiveFiniteNumber } from "@/engine/color-resolver";

const SVG_NS = "http://www.w3.org/2000/svg";

export type OverlayLineOptions = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stroke: string;
  strokeWidth: number;
  dasharray?: string;
  nonScalingStroke?: boolean;
};

export type OverlayRectOptions = {
  x: number;
  y: number;
  width: number;
  height: number;
  stroke: string;
  strokeWidth: number;
  dasharray?: string;
  nonScalingStroke?: boolean;
  radiiPx?: ResolvedCornerRadii;
};

/**
 * 테두리/안내선 스타일을 SVG `stroke-dasharray` 문자열로 변환한다.
 */
export const strokeDasharrayForBorderStyle = (
  style: FrameBorderStyle,
  strokeWidthPx: number,
): string | undefined => {
  if (style === "dashed") {
    return `${Math.max(2, strokeWidthPx * 3)} ${Math.max(2, strokeWidthPx * 2)}`;
  }
  if (style === "dotted") {
    const unit = Math.max(1, strokeWidthPx);
    return `${unit} ${unit}`;
  }
  return undefined;
};

/**
 * ShadowRoot 내부에 오버레이 전용 `<svg>` 요소를 생성하거나 재사용한다.
 */
export const ensureOverlaySvg = (
  shadowRoot: ShadowRoot,
  attrName: string,
  zIndex?: number,
): SVGSVGElement => {
  const existing = shadowRoot.querySelector(`svg[${attrName}]`);
  if (existing && existing.namespaceURI === SVG_NS) {
    const svg = existing as SVGSVGElement;
    if (zIndex !== undefined) {
      svg.style.zIndex = String(zIndex);
    }
    return svg;
  }
  const svg = document.createElementNS(SVG_NS, "svg") as SVGSVGElement;
  svg.setAttribute(attrName, "");
  svg.style.position = "absolute";
  svg.style.top = "0";
  svg.style.left = "0";
  svg.style.pointerEvents = "none";
  svg.style.overflow = "visible";
  if (zIndex !== undefined) {
    svg.style.zIndex = String(zIndex);
  }
  shadowRoot.appendChild(svg);
  return svg;
};

/**
 * 오버레이 `<svg>`의 좌표계(`viewBox`)와 레이아웃 크기를 동기화한다.
 * `usePercentSize`가 `false`이면 명시적 px 크기를 부여해 부모 호스트보다 큰 표 보더도
 * SVG 자신의 레이아웃 박스 안에 수용한다.
 */
export const configureOverlaySvgBox = (
  svg: SVGSVGElement,
  widthPx: number,
  heightPx: number,
  usePercentSize = true,
): void => {
  const safeW = Math.max(widthPx, 0);
  const safeH = Math.max(heightPx, 0);
  svg.setAttribute("viewBox", `0 0 ${safeW} ${safeH}`);
  svg.setAttribute("preserveAspectRatio", "none");
  if (usePercentSize) {
    svg.style.width = "100%";
    svg.style.height = "100%";
  } else {
    svg.style.width = `${safeW}px`;
    svg.style.height = `${safeH}px`;
  }
};

/**
 * SVG `<line>` 요소를 생성한다.
 */
export const createSvgLine = (opts: OverlayLineOptions): SVGLineElement => {
  const line = document.createElementNS(SVG_NS, "line") as SVGLineElement;
  line.setAttribute("x1", String(opts.x1));
  line.setAttribute("y1", String(opts.y1));
  line.setAttribute("x2", String(opts.x2));
  line.setAttribute("y2", String(opts.y2));
  line.setAttribute("stroke", opts.stroke);
  line.setAttribute("stroke-width", String(opts.strokeWidth));
  if (opts.dasharray) {
    line.setAttribute("stroke-dasharray", opts.dasharray);
  }
  if (opts.nonScalingStroke) {
    line.setAttribute("vector-effect", "non-scaling-stroke");
  }
  return line;
};

const buildRoundedRectPathData = (
  x: number,
  y: number,
  w: number,
  h: number,
  r: ResolvedCornerRadii,
): string => {
  const safeW = isPositiveFiniteNumber(w) ? w : 0;
  const safeH = isPositiveFiniteNumber(h) ? h : 0;
  const maxR = Math.max(0, Math.min(safeW, safeH) / 2);
  const tl = Math.min(isPositiveFiniteNumber(r.tl) ? r.tl : 0, maxR);
  const tr = Math.min(isPositiveFiniteNumber(r.tr) ? r.tr : 0, maxR);
  const br = Math.min(isPositiveFiniteNumber(r.br) ? r.br : 0, maxR);
  const bl = Math.min(isPositiveFiniteNumber(r.bl) ? r.bl : 0, maxR);
  return [
    `M ${x + tl} ${y}`,
    `L ${x + safeW - tr} ${y}`,
    ...(isPositiveFiniteNumber(tr) ? [`A ${tr} ${tr} 0 0 1 ${x + safeW} ${y + tr}`] : []),
    `L ${x + safeW} ${y + safeH - br}`,
    ...(isPositiveFiniteNumber(br) ? [`A ${br} ${br} 0 0 1 ${x + safeW - br} ${y + safeH}`] : []),
    `L ${x + bl} ${y + safeH}`,
    ...(isPositiveFiniteNumber(bl) ? [`A ${bl} ${bl} 0 0 1 ${x} ${y + safeH - bl}`] : []),
    `L ${x} ${y + tl}`,
    ...(isPositiveFiniteNumber(tl) ? [`A ${tl} ${tl} 0 0 1 ${x + tl} ${y}`] : []),
    "Z",
  ].join(" ");
};

/**
 * SVG 사각형(또는 둥근 모서리 경로) 스트로크 요소를 생성한다.
 */
export const createSvgRect = (opts: OverlayRectOptions): SVGElement => {
  const w = isPositiveFiniteNumber(opts.width) ? opts.width : 0;
  const h = isPositiveFiniteNumber(opts.height) ? opts.height : 0;
  const r = opts.radiiPx;
  const hasRadius = r && (
    isPositiveFiniteNumber(r.tl) || isPositiveFiniteNumber(r.tr)
    || isPositiveFiniteNumber(r.br) || isPositiveFiniteNumber(r.bl)
  );

  let el: SVGElement;
  if (hasRadius) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", buildRoundedRectPathData(opts.x, opts.y, w, h, r));
    el = path;
  } else {
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("x", String(opts.x));
    rect.setAttribute("y", String(opts.y));
    rect.setAttribute("width", String(w));
    rect.setAttribute("height", String(h));
    el = rect;
  }

  el.setAttribute("fill", "none");
  el.setAttribute("stroke", opts.stroke);
  el.setAttribute("stroke-width", String(opts.strokeWidth));
  if (opts.dasharray) {
    el.setAttribute("stroke-dasharray", opts.dasharray);
  }
  if (opts.nonScalingStroke) {
    el.setAttribute("vector-effect", "non-scaling-stroke");
  }
  return el;
};
