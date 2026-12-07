import type { FrameBorderStyle, ResolvedCornerRadii } from "@/types";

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
  const maxR = Math.max(0, Math.min(w, h) / 2);
  const tl = Math.min(Math.max(0, r.tl), maxR);
  const tr = Math.min(Math.max(0, r.tr), maxR);
  const br = Math.min(Math.max(0, r.br), maxR);
  const bl = Math.min(Math.max(0, r.bl), maxR);
  return [
    `M ${x + tl} ${y}`,
    `L ${x + w - tr} ${y}`,
    ...(tr > 0 ? [`A ${tr} ${tr} 0 0 1 ${x + w} ${y + tr}`] : []),
    `L ${x + w} ${y + h - br}`,
    ...(br > 0 ? [`A ${br} ${br} 0 0 1 ${x + w - br} ${y + h}`] : []),
    `L ${x + bl} ${y + h}`,
    ...(bl > 0 ? [`A ${bl} ${bl} 0 0 1 ${x} ${y + h - bl}`] : []),
    `L ${x} ${y + tl}`,
    ...(tl > 0 ? [`A ${tl} ${tl} 0 0 1 ${x + tl} ${y}`] : []),
    "Z",
  ].join(" ");
};

/**
 * SVG 사각형(또는 둥근 모서리 경로) 스트로크 요소를 생성한다.
 */
export const createSvgRect = (opts: OverlayRectOptions): SVGElement => {
  const w = Math.max(0, opts.width);
  const h = Math.max(0, opts.height);
  const r = opts.radiiPx;
  const hasRadius = r && (r.tl > 0 || r.tr > 0 || r.br > 0 || r.bl > 0);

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
