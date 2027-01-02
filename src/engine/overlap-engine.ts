/**
 * Node.js 호환 오버랩 판정 순수 함수.
 *
 * 기존 `src/utils/check-textWrap.ts`에서 DOM 의존성을 제거한 버전.
 * - `LayoutFrameElement` 파라미터를 `TextWrapInput` 순수 데이터로 대체
 * - `imageEl.canvas.getContext('2d').getImageData()`를 `ImageEngine.rgbaData`로 대체
 * - `checkTextWrap()`도 `AbsRect` 기반 순수 함수로 포팅
 *
 * @file src/engine/overlap-engine.ts
 */

import type {
  AbsRect,
  MmRect,
  TextWrapInput,
  TextWrapParts,
  TextWrapResult,
  ImageEngineRef,
  ResolvedCornerRadii,
} from "./types";
import { absRectToMmRect } from "./types";
import type { AbsTransform, AbsTransformPoint } from "./affine-transform";
import {
  applyTransform,
  buildImageContentTransform,
  clipConvexPolygonToRect,
  composeTransform,
  inverseTransform,
  quadScanlineBand,
  rectCornersTransform,
} from "./affine-transform";
import { isPrintTranslationOnly } from "./print-geometry";
import {
  computeRoundedRectOverlaySpanMm,
  hasNonZeroCornerRadius,
  isPointInsideRoundedRectMm,
} from "./corner-radius";
import { computeEllipseOverlaySpanMm, isPointInsideEllipseMm } from "./ellipse-geometry";
import { isPositiveFiniteNumber } from "./color-resolver";

/**
 * 두 사각형이 교차하는지 판정한다.
 *
 * @param a - 첫 번째 사각형 (절대 좌표)
 * @param b - 두 번째 사각형 (절대 좌표)
 * @returns 교차하면 true
 *
 * @example
 * checkTextWrapMm(
 *   { absLeft: 0, absTop: 0, absWidth: 100, absHeight: 50 },
 *   { absLeft: 50, absTop: 25, absWidth: 100, absHeight: 50 },
 * ); // true
 */
export function checkTextWrapMm(a: AbsRect, b: AbsRect): boolean {
  const aRight = a.absLeft + a.absWidth;
  const aBottom = a.absTop + a.absHeight;
  const bRight = b.absLeft + b.absWidth;
  const bBottom = b.absTop + b.absHeight;
  return !(aRight <= b.absLeft || a.absLeft >= bRight || aBottom <= b.absTop || a.absTop >= bBottom);
}

/**
 * 이미지 표시 영역(displayRect)을 소유 프레임의 콘텐츠 영역(contentAbsRect)으로
 * 클램프한다. cover 등에서 displayRect가 contentAbsRect를 넘치면 넘친 부분은
 * 프레임에 잘려 보이지 않으므로 오버랩 판정에서 제외한다 (단일 소스).
 *
 * @param displayRect - 이미지 실제 표시 영역 (mm)
 * @param contentAbsRect - 소유 프레임 콘텐츠 영역 (mm). 없으면 클램프 생략
 * @returns 교차 영역 (mm). contentAbsRect가 없으면 displayRect 그대로
 *
 * @example
 * ```ts
 * clampAbsRectToContent(
 *   { absLeft: 20, absTop: 20, absWidth: 100, absHeight: 80 },
 *   { absLeft: 40, absTop: 40, absWidth: 50, absHeight: 40 },
 * ); // → { absLeft: 40, absTop: 40, absWidth: 50, absHeight: 40 }
 * ```
 */
export function clampAbsRectToContent(
  displayRect: AbsRect,
  contentAbsRect: AbsRect | null | undefined,
): AbsRect {
  if (!contentAbsRect) return displayRect;
  const absLeft = Math.max(displayRect.absLeft, contentAbsRect.absLeft);
  const absTop = Math.max(displayRect.absTop, contentAbsRect.absTop);
  const right = Math.min(displayRect.absLeft + displayRect.absWidth, contentAbsRect.absLeft + contentAbsRect.absWidth);
  const bottom = Math.min(displayRect.absTop + displayRect.absHeight, contentAbsRect.absTop + contentAbsRect.absHeight);
  return { absLeft, absTop, absWidth: right - absLeft, absHeight: bottom - absTop };
}

/**
 * 라인 사각형과 오버랩 요소 사이의 겹침을 mm 단위로 계산한다.
 *
 * 모든 오버랩 판정(이미지 `ImageEngine.computeTextWrap`, 문단
 * `TextFrameEngine._detectTextWrapWithCache`)이 수렴하는 **단일 관문**이다.
 *
 * `textWrapMode === 'none'`이면 오버랩 회피를 하지 않는다 — 라인이 요소와
 * 기하학적으로 겹쳐도 텍스트가 요소 아래에 그대로 쓰여진다. 이 조기 반환은
 * `FrameEngine.overlayElements`의 목록 제외와 독립적인 세이프티 넷이다:
 * 개별 setter 경로에서 목록 캐시가 stale해 `'none'` 요소가
 * `overlayEngines`에 남아 있어도 이 관문에서 NONE을 반환해 시맨틱이 유지된다.
 *
 * @param lineRectMm - 라인 사각형 (mm)
 * @param overlay - 오버랩 요소 입력 (절대 좌표 + 모드 + 이미지 참조)
 * @returns 오버랩 판정 결과 (NONE/COVERS/PART + 겹침 구간)
 *
 * @example
 * const result = computeTextWrapSizeMm(lineRect, {
 *   absRect: { absLeft: 50, absTop: 20, absWidth: 40, absHeight: 30 },
 *   textWrapMode: 'frame',
 *   contentType: 'image',
 *   image: null,
 * });
 * // result.direction === 'PART'
 *
 * // 'none'이면 기하학적 교차와 무관하게 회피 없음
 * computeTextWrapSizeMm(lineRect, {
 *   absRect: { absLeft: 50, absTop: 20, absWidth: 40, absHeight: 30 },
 *   textWrapMode: 'none',
 *   contentType: 'image',
 *   image: null,
 * }).direction; // 'NONE'
 */
export function computeTextWrapSizeMm(lineRectMm: MmRect, overlay: TextWrapInput): TextWrapResult {
  if (overlay.textWrapMode === 'none') {
    return { direction: 'NONE', parts: [] };
  }

  const r1 = lineRectMm;
  const r2: MmRect = absRectToMmRect(overlay.absRect);

  let padTop = 0, padRight = 0, padBottom = 0, padLeft = 0;
  let hasTextWrapOffset = false;
  const padding = overlay.textWrapOffset;
  if (padding !== undefined) {
    padTop = typeof padding === 'number' ? padding : padding.top ?? 0;
    padRight = typeof padding === 'number' ? padding : padding.right ?? 0;
    padBottom = typeof padding === 'number' ? padding : padding.bottom ?? 0;
    padLeft = typeof padding === 'number' ? padding : padding.left ?? 0;
    hasTextWrapOffset = true;
  }

  const textWrapMode = overlay.textWrapMode;
  const image = overlay.image;
  const isImage = overlay.contentType === 'image' && image !== null && image !== undefined;


  const effectiveR2 = hasTextWrapOffset
    ? { left: r2.left - padLeft, right: r2.right + padRight, top: r2.top - padTop, bottom: r2.bottom + padBottom }
    : { left: r2.left, right: r2.right, top: r2.top, bottom: r2.bottom };

  if (r1.bottom <= effectiveR2.top || r1.top >= effectiveR2.bottom) {
    return { direction: 'NONE', parts: [] };
  }

  const intersectionStart = Math.max(r1.left, effectiveR2.left);
  const intersectionEnd = Math.min(r1.right, effectiveR2.right);
  const rawTextWrapWidth = intersectionEnd - intersectionStart;
  if (rawTextWrapWidth <= 0) {
    return { direction: 'NONE', parts: [] };
  }

  const relStart = intersectionStart - r1.left;
  const relEnd = intersectionEnd - r1.left;

  // 'contour' 모드 + 이미지 + RGBA 데이터 → 픽셀 단위 판정
  if (textWrapMode === 'contour' && isImage && image.rgbaData) {
    return computePixelTextWrap(
      r1, r2, image,
      padTop, padRight, padBottom, padLeft, hasTextWrapOffset,
    );
  }

  // 타원 오버레이 — 확장 타원과 라인 세로 밴드의 실제 현(chord) 교차 구간만
  // 차단한다 (타원 밖 빈 영역은 회피하지 않는다). shape이 cornerRadii보다 우선한다.
  if (overlay.shape === 'ellipse') {
    const span = computeEllipseOverlaySpanMm({
      rect: { left: r2.left, top: r2.top, right: r2.right, bottom: r2.bottom },
      pad: { top: padTop, right: padRight, bottom: padBottom, left: padLeft },
      bandTop: r1.top,
      bandBottom: r1.bottom,
    });
    if (!span) {
      return { direction: 'NONE', parts: [] };
    }
    const spanStart = Math.max(r1.left, span.minX);
    const spanEnd = Math.min(r1.right, span.maxX);
    if (spanEnd <= spanStart) {
      return { direction: 'NONE', parts: [] };
    }
    if (span.minX <= r1.left && span.maxX >= r1.right) {
      return { direction: 'COVERS', parts: [{ x1: 0, x2: r1.width }] };
    }
    return { direction: 'PART', parts: [{ x1: spanStart - r1.left, x2: spanEnd - r1.left }] };
  }

  // 둥근 모서리 오버레이 — 확장 둥근 사각형과 라인 세로 밴드의 실제 현(chord)
  // 교차 구간만 차단한다 (잘려나간 빈 코너 영역은 회피하지 않는다).
  // cornerRadii가 없으면 기존 직사각형 판정과 바이트 동일.
  if (overlay.cornerRadii && hasNonZeroCornerRadius(overlay.cornerRadii)) {
    const span = computeRoundedRectOverlaySpanMm({
      rect: r2,
      radii: overlay.cornerRadii,
      pad: { top: padTop, right: padRight, bottom: padBottom, left: padLeft },
      bandTop: r1.top,
      bandBottom: r1.bottom,
    });
    if (!span) {
      return { direction: 'NONE', parts: [] };
    }
    const spanStart = Math.max(r1.left, span.minX);
    const spanEnd = Math.min(r1.right, span.maxX);
    if (spanEnd <= spanStart) {
      return { direction: 'NONE', parts: [] };
    }
    if (span.minX <= r1.left && span.maxX >= r1.right) {
      return { direction: 'COVERS', parts: [{ x1: 0, x2: r1.width }] };
    }
    return { direction: 'PART', parts: [{ x1: spanStart - r1.left, x2: spanEnd - r1.left }] };
  }

  // 'frame' 모드 또는 이미지 아님 또는 RGBA 없음 → 기하학적 판정
  if (r2.left <= r1.left && r2.right >= r1.right) {
    return { direction: 'COVERS', parts: [{ x1: 0, x2: r1.width }] };
  }

  return { direction: 'PART', parts: [{ x1: relStart, x2: relEnd }] };
}

/**
 * RGBA 픽셀 데이터를 사용한 정밀 오버랩 판정.
 * `ImageEngineRef`에서 rgbaData를 읽어 픽셀 단위로 불투명 영역을 찾는다.
 */
function computePixelTextWrap(
  r1: MmRect,
  r2: MmRect,
  image: ImageEngineRef,
  padTop: number,
  padRight: number,
  padBottom: number,
  padLeft: number,
  hasTextWrapOffset: boolean,
): TextWrapResult {
  const imgRectMm: MmRect = r2;

  const rgba = image.rgbaData!;
  if (!isPositiveFiniteNumber(imgRectMm.width) || !isPositiveFiniteNumber(imgRectMm.height)) {
    return { direction: 'NONE', parts: [] };
  }

  // image.displayRect가 제공되면 원본 표시 영역 기준으로 픽셀 스케일을 계산.
  // r2 (imgRectMm)는 contentAbsRect로 클램프된 영역이므로,
  // RGBA 픽셀 매핑은 원본 displayRect 기준이어야 정확한 픽셀을 샘플링.
  const pixelRectMm: MmRect = image.displayRect
    ? absRectToMmRect(image.displayRect)
    : imgRectMm;

  if (!isPositiveFiniteNumber(pixelRectMm.width) || !isPositiveFiniteNumber(pixelRectMm.height)) {
    return { direction: 'NONE', parts: [] };
  }

  const scaleX = rgba.width / pixelRectMm.width;
  const scaleY = rgba.height / pixelRectMm.height;

  // 소유 프레임의 콘텐츠 내측 모서리 반경 — 둥근 코너 바깥 픽셀을 클리핑된
  // 것으로 간주하는 필터의 근거 (없으면 기존 픽셀 판정과 바이트 동일).
  const cornerRadii = image.contentCornerRadii;
  // 소유 프레임의 타원 shape — 타원 밖 픽셀을 클리핑된 것으로 간주한다.
  const clipShape = image.clipShape;

  if (hasTextWrapOffset) {
    return computeEllipseTextWrap(
      r1, imgRectMm, pixelRectMm, rgba,
      scaleX, scaleY,
      padTop, padRight, padBottom, padLeft,
      cornerRadii,
      clipShape,
      image.flipX === true,
      image.flipY === true,
    );
  }

  const bitmap = image.opaqueRowBitmap;
  const flipX = image.flipX === true;
  const flipY = image.flipY === true;
  if (bitmap) {
    return computeSimplePixelTextWrap(
      r1, imgRectMm, pixelRectMm, rgba, scaleX, scaleY, bitmap, cornerRadii, clipShape, flipX, flipY,
    );
  }

  return computeSimplePixelTextWrap(
    r1, imgRectMm, pixelRectMm, rgba, scaleX, scaleY, null, cornerRadii, clipShape, flipX, flipY,
  );
}

/**
 * 타원 패딩 기반 오버랩 판정.
 *
 * `cornerRadii`(소유 프레임 내측 반경)가 있으면 둥근 코너 사분면 바깥의
 * 불투명 픽셀을 클리핑된 것으로 간주해 스킵한다 — 화면/PDF에서 보이지
 * 않는 픽셀이 오버랩을 유발하지 않게 한다.
 */
function computeEllipseTextWrap(
  r1: MmRect,
  imgMmRect: MmRect,
  pixelRectMm: MmRect,
  rgba: { data: Uint8Array; width: number; height: number },
  scaleX: number,
  scaleY: number,
  padTop: number,
  padRight: number,
  padBottom: number,
  padLeft: number,
  cornerRadii: ResolvedCornerRadii | null | undefined = undefined,
  clipShape: 'ellipse' | null | undefined = undefined,
  flipX: boolean = false,
  flipY: boolean = false,
): TextWrapResult {

  const sampleTopMm = Math.max(imgMmRect.top, r1.top - padBottom);
  const sampleBottomMm = Math.min(imgMmRect.bottom, r1.bottom + padTop);

  let sy: number;
  let sh: number;

  if (sampleBottomMm > sampleTopMm) {
    const relY = sampleTopMm - pixelRectMm.top;
    sy = Math.max(0, Math.floor(relY * scaleY));
    sh = Math.min(rgba.height - sy, Math.ceil((sampleBottomMm - sampleTopMm) * scaleY));
  } else if (r1.bottom <= imgMmRect.top) {
    sy = 0;
    sh = Math.min(rgba.height, Math.ceil(padTop * scaleY));
  } else {
    sh = Math.min(rgba.height, Math.ceil(padBottom * scaleY));
    sy = rgba.height - sh;
  }

  // 픽셀 x 샘플링 범위: pixelRectMm(원본 표시 영역)에서 imgMmRect(클램프) 내 픽셀만.
  // imgMmRect가 pixelRectMm 안쪽이므로, clamp된 영역의 픽셀 x 범위를 계산.
  const pixStartX = Math.max(0, Math.floor((imgMmRect.left - pixelRectMm.left) * scaleX));
  const pixEndX = Math.min(rgba.width, Math.ceil((imgMmRect.right - pixelRectMm.left) * scaleX));
  const sx = pixStartX;
  const sw = pixEndX - pixStartX;

  if (sw <= 0 || sh <= 0) {
    // 기하학적 fallback
    const expandedR2 = {
      left: imgMmRect.left - padLeft,
      right: imgMmRect.right + padRight,
      top: imgMmRect.top - padTop,
      bottom: imgMmRect.bottom + padBottom,
    };
    if (r1.bottom <= expandedR2.top || r1.top >= expandedR2.bottom) {
      return { direction: 'NONE', parts: [] };
    }
    const expStart = Math.max(r1.left, expandedR2.left);
    const expEnd = Math.min(r1.right, expandedR2.right);
    if (expEnd <= expStart) {
      return { direction: 'NONE', parts: [] };
    }
    if (expandedR2.left <= r1.left && expandedR2.right >= r1.right) {
      return { direction: 'COVERS', parts: [{ x1: 0, x2: r1.width }] };
    }
    return { direction: 'PART', parts: [{ x1: expStart - r1.left, x2: expEnd - r1.left }] };
  }

  const opaqueColumns = new Set<number>();
  const hasEllipseClip = clipShape === 'ellipse';
  const hasCornerClip = !hasEllipseClip
    && cornerRadii !== undefined
    && cornerRadii !== null
    && hasNonZeroCornerRadius(cornerRadii);

  for (let y = 0; y < sh; y++) {
    const pixelMmY = (sy + y) / scaleY + pixelRectMm.top;

    let dy: number;
    if (pixelMmY < r1.top) {
      dy = r1.top - pixelMmY;
    } else if (pixelMmY > r1.bottom) {
      dy = pixelMmY - r1.bottom;
    } else {
      dy = 0;
    }

    const vertPad = pixelMmY < r1.top ? padBottom : padTop;
    if (vertPad <= 0 && dy > 0) continue;
    if (vertPad > 0 && dy > vertPad) continue;

    for (let x = 0; x < sw; x++) {
      const srcY = flipY ? (rgba.height - 1 - (y + sy)) : (y + sy);
      const srcX = flipX ? (rgba.width - 1 - (x + sx)) : (x + sx);
      const alphaIndex = (srcY * rgba.width + srcX) * 4 + 3;
      if (rgba.data[alphaIndex] === 0) continue;

      const pixelMmX = (sx + x) / scaleX + pixelRectMm.left;

      // 타원/둥근 모서리 클리핑 영역 밖 픽셀은 투명(클리핑됨)으로 간주한다.
      // shape(타원)이 cornerRadii보다 우선한다.
      if (hasEllipseClip) {
        if (!isPointInsideEllipseMm(pixelMmX, pixelMmY, imgMmRect)) continue;
      } else if (hasCornerClip && !isPointInsideRoundedRectMm(pixelMmX, pixelMmY, imgMmRect, cornerRadii)) {
        continue;
      }

      let dx: number;
      if (pixelMmX < r1.left) {
        dx = r1.left - pixelMmX;
      } else if (pixelMmX > r1.right) {
        dx = pixelMmX - r1.right;
      } else {
        dx = 0;
      }

      const horizPad = pixelMmX < r1.left ? padRight : padLeft;
      if (horizPad <= 0 && dx > 0) continue;

      const ndx = horizPad > 0 ? dx / horizPad : 0;
      const ndy = vertPad > 0 ? dy / vertPad : 0;

      if (ndx * ndx + ndy * ndy <= 1) {
        opaqueColumns.add(x + sx);
      }
    }
  }

  if (opaqueColumns.size === 0) {
    return { direction: 'NONE', parts: [] };
  }

  // mmPerColumn은 원본 표시 영역 기준 (pixelRectMm).
  const mmPerColumn = pixelRectMm.width / rgba.width;
  const paddedParts: { x1: number; x2: number }[] = [];
  for (const col of Array.from(opaqueColumns).sort((a, b) => a - b)) {
    const colStart = pixelRectMm.left - r1.left + col * mmPerColumn - padLeft;
    const colEnd = pixelRectMm.left - r1.left + (col + 1) * mmPerColumn + padRight;
    // 결과를 imgMmRect (클램프 영역)로 x축 클립 — 프레임 밖 잘린 부분 제외.
    const clipStart = imgMmRect.left - r1.left - padLeft;
    const clipEnd = imgMmRect.right - r1.left + padRight;
    const clampedStart = Math.max(colStart, clipStart);
    const clampedEnd = Math.min(colEnd, clipEnd);
    if (clampedEnd > 0 && clampedStart < r1.width) {
      paddedParts.push({
        x1: Math.max(0, clampedStart),
        x2: Math.min(r1.width, clampedEnd),
      });
    }
  }

  if (paddedParts.length === 0) {
    return { direction: 'NONE', parts: [] };
  }

  const merged = mergeTextWrapParts(paddedParts);
  if (merged.length === 1 && merged[0].x1 <= 0 && merged[0].x2 >= r1.width) {
    return { direction: 'COVERS', parts: [{ x1: 0, x2: r1.width }] };
  }
  return { direction: 'PART', parts: merged };
}

/**
 * 단순 픽셀 오버랩 판정 (패딩 없음).
 *
 * 사전 빌드된 행별 bitmap이 제공되면 O(H_line) bit lookups로 opaque 컬럼을
 * 머지하고, 없으면 rgba alpha 채널을 직접 스캔한다 — 두 경로는 동일한
 * opaque 컬럼 집합을 산출한다(단일 소스).
 *
 * @param r1 - 라인 사각형 (mm)
 * @param imgMmRect - contentAbsRect로 클램프된 이미지 영역 (mm)
 * @param pixelRectMm - 원본 displayRect (픽셀 매핑 기준, mm)
 * @param rgba - 원본 RGBA 데이터
 * @param scaleX - 픽셀→mm x 스케일 (px/mm)
 * @param scaleY - 픽셀→mm y 스케일 (px/mm)
 * @param bitmap - 행별 opaque 컬럼 bitmap. null이면 rgba.data 직접 스캔 폴백
 * @param cornerRadii - 소유 프레임 내측 모서리 반경. 있으면 코너 세로 밴드의
 *   행에서만 픽셀별 둥근 사각형 필터를 적용한다 (bitmap fast-path 보존)
 * @returns 오버랩 판정 결과
 */
function computeSimplePixelTextWrap(
  r1: MmRect,
  imgMmRect: MmRect,
  pixelRectMm: MmRect,
  rgba: { data: Uint8Array; width: number; height: number },
  scaleX: number,
  scaleY: number,
  bitmap: Uint8Array[] | null,
  cornerRadii: ResolvedCornerRadii | null | undefined = undefined,
  clipShape: 'ellipse' | null | undefined = undefined,
  flipX: boolean = false,
  flipY: boolean = false,
): TextWrapResult {
  const imgIntersectionStart = Math.max(r1.left, imgMmRect.left);
  const imgIntersectionEnd = Math.min(r1.right, imgMmRect.right);
  const imgRawTextWrapWidth = imgIntersectionEnd - imgIntersectionStart;
  if (imgRawTextWrapWidth <= 0) {
    return { direction: 'NONE', parts: [] };
  }

  // imgMmRect는 pixelRectMm 안쪽(클램프)이므로, 픽셀 좌표는 pixelRectMm 기준.
  const relativeX = imgIntersectionStart - pixelRectMm.left;
  const relativeY = Math.max(r1.top, imgMmRect.top) - pixelRectMm.top;
  const relativeHeight = Math.min(r1.bottom, imgMmRect.bottom) - Math.max(r1.top, imgMmRect.top);

  const sx = Math.floor(relativeX * scaleX);
  const sy = Math.floor(relativeY * scaleY);
  const sw = Math.ceil(imgRawTextWrapWidth * scaleX);
  const sh = Math.ceil(relativeHeight * scaleY);

  if (sw <= 0 || sh <= 0) {
    return { direction: 'NONE', parts: [] };
  }

  const opaqueColumns = new Set<number>();
  const endX = sx + sw;
  // 둥근 모서리 클리핑 — 코너 세로 밴드에 걸친 행에서만 픽셀별 필터를 적용한다
  // (직선 몸통 구간 행은 둥근 사각형이 전폭이므로 bitmap fast-path 그대로).
  const hasEllipseClip = clipShape === 'ellipse';
  const hasCornerClip = !hasEllipseClip
    && cornerRadii !== undefined
    && cornerRadii !== null
    && hasNonZeroCornerRadius(cornerRadii);
  const cornerTopBandEnd = hasCornerClip
    ? imgMmRect.top + Math.max(cornerRadii!.tl, cornerRadii!.tr)
    : -Infinity;
  const cornerBottomBandStart = hasCornerClip
    ? imgMmRect.bottom - Math.max(cornerRadii!.bl, cornerRadii!.br)
    : Infinity;
  for (let y = 0; y < sh; y++) {
    const srcY = flipY ? (rgba.height - 1 - (sy + y)) : (sy + y);
    const row = bitmap ? bitmap[srcY] : null;
    if (bitmap && !row) continue;
    let rowCornerFilter = false;
    let pixelMmY = 0;
    if (hasEllipseClip) {
      // 타원은 직선 몸통 구간이 없으므로 모든 행에서 픽셀별 필터를 적용한다
      // (corner의 bitmap fast-path는 타원에 성립하지 않는다).
      pixelMmY = (sy + y) / scaleY + pixelRectMm.top;
      rowCornerFilter = true;
    } else if (hasCornerClip) {
      pixelMmY = (sy + y) / scaleY + pixelRectMm.top;
      rowCornerFilter = pixelMmY < cornerTopBandEnd || pixelMmY > cornerBottomBandStart;
    }
    for (let x = sx; x < endX; x++) {
      const srcX = flipX ? (rgba.width - 1 - x) : x;
      const opaque = bitmap
        ? (row![srcX >> 3] & (1 << (srcX & 7))) !== 0
        : rgba.data[(srcY * rgba.width + srcX) * 4 + 3] > 0;
      if (!opaque) continue;
      if (rowCornerFilter) {
        const pixelMmX = x / scaleX + pixelRectMm.left;
        if (hasEllipseClip) {
          if (!isPointInsideEllipseMm(pixelMmX, pixelMmY, imgMmRect)) continue;
        } else if (!isPointInsideRoundedRectMm(pixelMmX, pixelMmY, imgMmRect, cornerRadii)) {
          continue;
        }
      }
      opaqueColumns.add(x);
    }
  }

  if (opaqueColumns.size === 0) {
    return { direction: 'NONE', parts: [] };
  }

  const isFullyCovering = opaqueColumns.size === sw
    && imgIntersectionStart <= r1.left
    && imgIntersectionEnd >= r1.right;
  if (isFullyCovering) {
    return { direction: 'COVERS', parts: [{ x1: 0, x2: r1.width }] };
  }

  const sortedCols = Array.from(opaqueColumns).sort((a, b) => a - b);
  const mmPerColumn = pixelRectMm.width / rgba.width;
  const imgRelStart = pixelRectMm.left - r1.left;

  const parts: TextWrapParts[] = [];
  let partStart = sortedCols[0];
  let prevCol = sortedCols[0];

  for (let i = 1; i < sortedCols.length; i++) {
    if (sortedCols[i] === prevCol + 1) {
      prevCol = sortedCols[i];
    } else {
      parts.push({
        x1: imgRelStart + partStart * mmPerColumn,
        x2: imgRelStart + (prevCol + 1) * mmPerColumn,
      });
      partStart = sortedCols[i];
      prevCol = sortedCols[i];
    }
  }
  parts.push({
    x1: imgRelStart + partStart * mmPerColumn,
    x2: imgRelStart + (prevCol + 1) * mmPerColumn,
  });

  return { direction: 'PART', parts };
}

/**
 * 인접한 오버랩 구간을 병합한다.
 * 기존 `mergeTextWrapParts()`와 동일 로직 — O(n) 정렬 후 스캔.
 *
 * @param parts - 병합할 오버랩 구간 배열
 * @returns 병합된 오버랩 구간 배열
 */
export function mergeTextWrapParts(parts: TextWrapParts[]): TextWrapParts[] {
  if (parts.length === 0) return [];
  const sorted = [...parts].sort((a, b) => a.x1 - b.x1);
  const merged: TextWrapParts[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const last = merged[merged.length - 1];
    if (sorted[i].x1 <= last.x2) {
      last.x2 = Math.max(last.x2, sorted[i].x2);
    } else {
      merged.push({ ...sorted[i] });
    }
  }
  return merged;
}

/**
 * 아핀 변환(이미지 반전·개별 회전 × 소유 프레임 상대 회전)이 포함된 이미지의
 * 오버랩(`bounding-box` 및 `contour`)을 정직하게 계산하는 단일 관문.
 *
 * - `bounding-box` 또는 `rgbaData === null`: `T_img(displayRect)`를 `contentAbsRect`로
 *   클리핑한 실제 볼록 다각형으로 스캔라인 교차 및 cover를 판정한다.
 * - `contour` + `rgbaData`: `T_total = T_frameRel ∘ T_img`의 역변환으로 라인 밴드(패딩 포함)를
 *   픽셀 공간에 사상한 뒤, 각 불투명 픽셀을 `S` 공간 클리핑(`contentAbsRect`, `ellipse`,
 *   `cornerRadii`) 및 문단 공간 4방향 타원 패딩(`textWrapOffset`)으로 정밀 검증한다.
 */
export function computeTransformedImageTextWrap(
  localBand: MmRect,
  frameRel: AbsTransform,
  paraOrigin: AbsTransformPoint | null,
  img: ImageEngineRef,
  padding: { top: number; right: number; bottom: number; left: number } | null = null,
): TextWrapResult {
  if (img.textWrapMode === 'none') {
    return { direction: 'NONE', parts: [] };
  }

  const displayRect = img.displayRect;
  if (!displayRect || displayRect.absWidth <= 0 || displayRect.absHeight <= 0) {
    return { direction: 'NONE', parts: [] };
  }

  const imgTransform = buildImageContentTransform(displayRect, img.flipX, img.flipY, img.rotation);
  const padTop = padding?.top ?? 0;
  const padRight = padding?.right ?? 0;
  const padBottom = padding?.bottom ?? 0;
  const padLeft = padding?.left ?? 0;
  const ox = paraOrigin?.x ?? 0;
  const oy = paraOrigin?.y ?? 0;

  const contentRect = img.contentAbsRect;
  const clipMmRect = contentRect ? absRectToMmRect(contentRect) : null;
  const hasEllipseClip = img.clipShape === 'ellipse' && clipMmRect !== null;
  const contentCornerRadii = img.contentCornerRadii;
  const hasCornerClip = !hasEllipseClip
    && clipMmRect !== null
    && contentCornerRadii !== undefined
    && contentCornerRadii !== null
    && hasNonZeroCornerRadius(contentCornerRadii);

  const rgba = img.rgbaData;
  if (img.textWrapMode !== 'contour' || !rgba) {
    const imgQuadS = rectCornersTransform(imgTransform, displayRect);
    const polyS = contentRect
      ? clipConvexPolygonToRect(imgQuadS, contentRect)
      : imgQuadS;
    if (polyS.length < 3) {
      return { direction: 'NONE', parts: [] };
    }
    const polyPara = polyS.map((pt) => {
      const q = applyTransform(frameRel, pt.x, pt.y);
      return paraOrigin ? { x: q.x - ox, y: q.y - oy } : q;
    });

    const band = quadScanlineBand(polyPara, localBand.top - padBottom, localBand.bottom + padTop);
    if (!band) return { direction: 'NONE', parts: [] };
    let x1 = Math.max(0, band.minX - padLeft - localBand.left);
    let x2 = Math.min(localBand.width, band.maxX + padRight - localBand.left);
    if (x2 <= x1) return { direction: 'NONE', parts: [] };

    if (clipMmRect && (hasEllipseClip || hasCornerClip)) {
      if (isPrintTranslationOnly(frameRel)) {
        const shiftedClip = {
          left: clipMmRect.left + frameRel.e - ox,
          right: clipMmRect.right + frameRel.e - ox,
          top: clipMmRect.top + frameRel.f - oy,
          bottom: clipMmRect.bottom + frameRel.f - oy,
        };
        const span = hasEllipseClip
          ? computeEllipseOverlaySpanMm({
              rect: shiftedClip,
              pad: { top: padTop, right: padRight, bottom: padBottom, left: padLeft },
              bandTop: localBand.top,
              bandBottom: localBand.bottom,
            })
          : computeRoundedRectOverlaySpanMm({
              rect: shiftedClip,
              radii: contentCornerRadii!,
              pad: { top: padTop, right: padRight, bottom: padBottom, left: padLeft },
              bandTop: localBand.top,
              bandBottom: localBand.bottom,
            });
        if (!span) return { direction: 'NONE', parts: [] };
        x1 = Math.max(x1, span.minX - localBand.left);
        x2 = Math.min(x2, span.maxX - localBand.left);
      } else {
        const invFrame = inverseTransform(frameRel);
        const ySamples = [
          localBand.top - padBottom,
          localBand.top,
          (localBand.top + localBand.bottom) * 0.5,
          localBand.bottom,
          localBand.bottom + padTop,
        ];
        const isInsideAtRx = (rx: number): boolean => {
          const lx = localBand.left + rx;
          for (const ly of ySamples) {
            const sPt = applyTransform(invFrame, lx + ox, ly + oy);
            if (hasEllipseClip
              ? isPointInsideEllipseMm(sPt.x, sPt.y, clipMmRect)
              : isPointInsideRoundedRectMm(sPt.x, sPt.y, clipMmRect, contentCornerRadii)) {
              return true;
            }
          }
          return false;
        };
        const steps = 32;
        const stepSize = (x2 - x1) / steps;
        let firstIdx = -1;
        let lastIdx = -1;
        for (let i = 0; i <= steps; i++) {
          if (isInsideAtRx(x1 + i * stepSize)) {
            if (firstIdx === -1) firstIdx = i;
            lastIdx = i;
          }
        }
        if (firstIdx === -1) return { direction: 'NONE', parts: [] };
        let minIn = x1 + firstIdx * stepSize;
        if (firstIdx > 0) {
          let lo = x1 + (firstIdx - 1) * stepSize;
          let hi = minIn;
          for (let b = 0; b < 8; b++) {
            const mid = (lo + hi) * 0.5;
            if (isInsideAtRx(mid)) hi = mid; else lo = mid;
          }
          minIn = hi;
        }
        let maxIn = x1 + lastIdx * stepSize;
        if (lastIdx < steps) {
          let lo = maxIn;
          let hi = x1 + (lastIdx + 1) * stepSize;
          for (let b = 0; b < 8; b++) {
            const mid = (lo + hi) * 0.5;
            if (isInsideAtRx(mid)) lo = mid; else hi = mid;
          }
          maxIn = lo;
        }
        if (maxIn <= minIn) return { direction: 'NONE', parts: [] };
        x1 = Math.max(x1, minIn - padLeft);
        x2 = Math.min(x2, maxIn + padRight);
      }
    }

    if (x2 <= x1) return { direction: 'NONE', parts: [] };
    if (x1 <= 0 && x2 >= localBand.width) {
      return { direction: 'COVERS', parts: [{ x1: 0, x2: localBand.width }] };
    }
    return { direction: 'PART', parts: [{ x1, x2 }] };
  }

  const scaleX = rgba.width / displayRect.absWidth;
  const scaleY = rgba.height / displayRect.absHeight;
  const totalTransform = composeTransform(frameRel, imgTransform);
  const invTotal = inverseTransform(totalTransform);
  const hasPad = padTop > 0 || padRight > 0 || padBottom > 0 || padLeft > 0;

  const toPx = (lx: number, ly: number): AbsTransformPoint => {
    const p = applyTransform(invTotal, lx + ox, ly + oy);
    return { x: (p.x - displayRect.absLeft) * scaleX, y: (p.y - displayRect.absTop) * scaleY };
  };
  const corners = [
    toPx(localBand.left - padRight, localBand.top - padBottom),
    toPx(localBand.right + padLeft, localBand.top - padBottom),
    toPx(localBand.right + padLeft, localBand.bottom + padTop),
    toPx(localBand.left - padRight, localBand.bottom + padTop),
  ];

  let minY = Infinity;
  let maxY = -Infinity;
  for (const c of corners) {
    if (c.y < minY) minY = c.y;
    if (c.y > maxY) maxY = c.y;
  }

  const bitmap = img.opaqueRowBitmap;
  const yStart = Math.max(0, Math.floor(minY));
  const yEnd = Math.min(rgba.height, Math.ceil(maxY));
  const mmPerCol = Math.hypot(totalTransform.a / scaleX, totalTransform.c / scaleY);
  const halfCol = mmPerCol * 0.5;
  const lineXs: number[] = [];
  const paddedParts: TextWrapParts[] = [];

  for (let py = yStart; py < yEnd; py++) {
    const band = quadScanlineBand(corners, py - 0.5, py + 0.5);
    if (!band) continue;
    const xStart = Math.max(0, Math.floor(band.minX));
    const xEnd = Math.min(rgba.width, Math.ceil(band.maxX));
    if (xEnd <= xStart) continue;

    for (let px = xStart; px < xEnd; px++) {
      const opaque = bitmap
        ? ((bitmap[py]?.[px >> 3] ?? 0) & (1 << (px & 7))) !== 0
        : rgba.data[(py * rgba.width + px) * 4 + 3] > 0;
      if (!opaque) continue;

      const ux = displayRect.absLeft + (px + 0.5) / scaleX;
      const uy = displayRect.absTop + (py + 0.5) / scaleY;
      const s = applyTransform(imgTransform, ux, uy);

      if (clipMmRect) {
        if (s.x < clipMmRect.left || s.x > clipMmRect.right || s.y < clipMmRect.top || s.y > clipMmRect.bottom) {
          continue;
        }
        if (hasEllipseClip) {
          if (!isPointInsideEllipseMm(s.x, s.y, clipMmRect)) continue;
        } else if (hasCornerClip && !isPointInsideRoundedRectMm(s.x, s.y, clipMmRect, contentCornerRadii)) {
          continue;
        }
      }

      const p = applyTransform(frameRel, s.x, s.y);
      const lx = p.x - ox;
      const ly = p.y - oy;

      if (!hasPad) {
        if (ly < localBand.top || ly > localBand.bottom) continue;
        lineXs.push(lx - localBand.left);
      } else {
        const dy = ly < localBand.top ? localBand.top - ly : ly > localBand.bottom ? ly - localBand.bottom : 0;
        const vertPad = ly < localBand.top ? padBottom : padTop;
        if (dy > 0 && (vertPad <= 0 || dy > vertPad)) continue;

        const dx = lx < localBand.left ? localBand.left - lx : lx > localBand.right ? lx - localBand.right : 0;
        const horizPad = lx < localBand.left ? padRight : padLeft;
        if (dx > 0 && (horizPad <= 0 || dx > horizPad)) continue;

        const ndx = horizPad > 0 ? dx / horizPad : 0;
        const ndy = vertPad > 0 ? dy / vertPad : 0;
        if (ndx * ndx + ndy * ndy > 1) continue;

        const x1 = Math.max(0, lx - halfCol - localBand.left - padLeft);
        const x2 = Math.min(localBand.width, lx + halfCol - localBand.left + padRight);
        if (x2 > x1) {
          paddedParts.push({ x1, x2 });
        }
      }
    }
  }

  let parts: TextWrapParts[];
  if (hasPad) {
    if (paddedParts.length === 0) return { direction: 'NONE', parts: [] };
    parts = mergeTextWrapParts(paddedParts);
  } else {
    if (lineXs.length === 0) return { direction: 'NONE', parts: [] };
    const sorted = [...lineXs].sort((a, b) => a - b);
    const rawParts: TextWrapParts[] = [];
    let start = sorted[0];
    let prev = sorted[0];
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] - prev <= mmPerCol * 1.5) {
        prev = sorted[i];
      } else {
        const x1 = Math.max(0, start - mmPerCol * 0.5);
        const x2 = Math.min(localBand.width, prev + mmPerCol * 0.5);
        if (x2 > x1) rawParts.push({ x1, x2 });
        start = sorted[i];
        prev = sorted[i];
      }
    }
    const x1 = Math.max(0, start - mmPerCol * 0.5);
    const x2 = Math.min(localBand.width, prev + mmPerCol * 0.5);
    if (x2 > x1) rawParts.push({ x1, x2 });
    if (rawParts.length === 0) return { direction: 'NONE', parts: [] };
    parts = mergeTextWrapParts(rawParts);
  }

  if (parts.length === 1 && parts[0].x1 <= 0 && parts[0].x2 >= localBand.width) {
    return { direction: 'COVERS', parts: [{ x1: 0, x2: localBand.width }] };
  }
  return { direction: 'PART', parts };
}