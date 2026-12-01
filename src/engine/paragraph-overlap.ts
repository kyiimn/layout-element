/**
 * TextFrameEngine 오버랩 회피 서브모듈 — 자유 영역 계산·겹침 판정 캐시·오버랩 해시 키.
 *
 * `text-frame-engine.ts`의 `_computeFreeRegions`/`_detectTextWrapWithCache`/
 * `_overlayHashKey`를 본문 그대로 이동한 파일이다. 클래스 상태 접근은 인자
 * 주입으로 치환되며, 판정 수식·`_overlayRectsMm` 무효화 시점·`textWrapMode
 * 'none'` 조기 반환 시맨틱은 1바이트도 변경하지 않는다 — snapshot
 * byte-identical 계약.
 *
 * 오버랩 판정 자체는 `./overlap-engine`의 순수 함수(`computeTextWrapSizeMm`)가
 * 단일 관문이다. 이 모듈은 판정 캐시(`_overlayRectsMm`) 상호작용 경계를
 * 유지하는 위임 계층이다 — 캐시 소유권은 클래스에 남고, 본 모듈은 캐시를
 * 파라미터로 받아 구성 결과를 반환한다(호출자가 write-back).
 *
 * 소비처:
 * - `text-frame-engine.ts` — private 메서드 위임 (호출부 시그니처 불변)
 *   - `_computeFreeRegions()` → `computeFreeRegions()`
 *   - `_detectTextWrapWithCache()` → `detectTextWrapWithCache()` (rect 캐시 주입)
 *   - `_overlayHashKey()` → `overlayHashKey()`
 * - `_computeLayoutInputHash`/`_computePrefixHash` → `_overlayHashKey` 위임 유지
 *   (`paragraph-hash.ts`의 `overlayKeysFor`는 keyFn 주입 제네릭으로 유지)
 *
 * @file src/engine/paragraph-overlap.ts
 */

import type { FrameEngine } from "./frame-engine";
import { computeTextWrapSizeMm, mergeTextWrapParts, clampAbsRectToContent } from "./overlap-engine";
import {
  hasNonZeroCornerRadius,
  isPointInsideRoundedRectMm,
  toCornerRadiusHashKey,
} from "./corner-radius";
import { isPointInsideEllipseMm, toEllipseOverlayHashKey } from "./ellipse-geometry";
import type {
  ImageEngineRef,
  ImageOverlapSource,
  MmRect,
  AbsRect,
  TextWrapMode,
  TextWrapParts,
  TextFrameWrapMode,
} from "./types";
import { absRectToMmRect } from "./types";
import type { AbsTransform, AbsTransformPoint } from "./affine-transform";
import {
  inverseTransform,
  composeTransform,
  applyTransform,
  quadScanlineBand,
  pointInConvexQuad,
  effectiveRotationDeg,
  identityTransform,
} from "./affine-transform";

/** 상대 회전 판정 엡실론 — 오버랩 fast-path(§4.2)의 각도 게이트. */
const RELATIVE_ROTATION_EPSILON = 1e-9;

/**
 * 문단과 오버레이 프레임의 **상대 아핀**을 구한다.
 *
 * 문단의 작업 프레임(S 지면 절대 — 라인 rect가 사는 프레임)에서 오버레이의
 * 모양이 어떻게 보이는지를 결정하는 변환 R_rel = T_para⁻¹ ∘ T_overlayS.
 * 둘의 유효 각도가 같으면 상대 변환은 병진 전용(fast-path, §4.2) — 기존
 * 간격 수학이 그대로 유효하다. **양변 모두 S-abs 프레임이어야 한다** —
 * 프레임-로컬 absTransform을 그대로 넣으면 프레임이 어긋나 상대 판정이
 * 무의미해진다.
 *
 * @param paraTransform - 문단 소유 프레임의 S-abs 아핀 (undefined = identity)
 * @param overlayTransform - 오버레이 소유 프레임의 S-abs 아핀 (undefined = 회전 없음)
 * @returns 상대 아핀 (overlay → para frame)
 * @throws 없음
 *
 * @example
 * ```ts
 * const rel = relativeTransform(engine.absTransform, overlay.absTransformS);
 * // rel이 병진 전용이면 기존 AABB 간격 수학 유지 (byte-identical)
 * ```
 */
export function relativeTransform(
  paraTransform: AbsTransform | undefined,
  overlayTransform: AbsTransform | undefined,
): AbsTransform {
  const para = paraTransform ?? identityTransform();
  const overlay = overlayTransform ?? identityTransform();
  return composeTransform(inverseTransform(para), overlay);
}

/**
 * 상대 아핀이 병진 전용인지 (회전 성분 없음).
 *
 * @param t - 판정할 상대 아핀
 * @returns 병진 전용이면 true (기존 간격 수학 경로 — byte-identical)
 * @throws 없음
 *
 * @example
 * ```ts
 * isRelativeTranslationOnly(rel); // 상대각 ≈ 0 → 기존 경로
 * ```
 */
export function isRelativeTranslationOnly(t: AbsTransform, epsilon: number = RELATIVE_ROTATION_EPSILON): boolean {
  return Math.abs(t.b) <= epsilon && Math.abs(t.c) <= epsilon;
}

/** 라인 내 텍스트 배치 가능 구간 (mm). */
export type FreeRegion = { start: number; end: number };

/**
 * 오버랩 영역의 여집합으로부터 텍스트가 배치될 수 있는 자유 영역을 계산한다.
 * 오버랩이 없으면 `[{ start: 0, end: lineWidth }]`를 반환한다.
 *
 * @param lineWidth - 라인 너비 (mm)
 * @param textWrapParts - 오버랩 구간 배열
 * @returns 자유 영역 배열
 * @throws 없음
 */
export function computeFreeRegions(lineWidth: number, textWrapParts: TextWrapParts[]): FreeRegion[] {
  if (textWrapParts.length === 0) {
    return [{ start: 0, end: lineWidth }];
  }

  const freeRegions: FreeRegion[] = [];
  let prevEnd = 0;

  for (const textWrap of textWrapParts) {
    if (textWrap.x1 > prevEnd) {
      freeRegions.push({ start: prevEnd, end: textWrap.x1 });
    }
    prevEnd = Math.max(prevEnd, textWrap.x2);
  }

  if (prevEnd < lineWidth) {
    freeRegions.push({ start: prevEnd, end: lineWidth });
  }

  return freeRegions;
}

/**
 * 오버랩 요소(이미지 등)와의 겹침 계산.
 * 성능 최적화: rect 캐시(`rectsMm`)를 사용하여 렌더링 사이클마다
 * 오버랩 요소의 mm rect를 한 번 구성 후 재사용한다.
 * COVER면 라인 전체가 덮인 것이고, PART면 일부만 덮인 것이다.
 *
 * **회전 경로 (docs/ENGINE.md § 13 §4)**: paraTransform이 주어지면 각
 * 오버레이의 **상대 아핀**을 구해 오버레이 모양을 문단 작업 프레임으로
 * 변환한다 — 상대각 ≈ 0이면 기존 간격 수학(fast-path, byte-identical),
 * 상대 회전이 있으면 쿼드 스캔라인으로 라인 밴드 ∩ 오버레이 쿼드의
 * 정확한 x-구간을 산출한다 ('contour' 픽셀 모드도 v1에서는 쿼드 폴백 — 보수적).
 *
 * 캐시 소유권은 클래스(`TextFrameEngine._overlayRectsMm`)에 남는다 —
 * 이 함수는 캐시를 파라미터로 받아 null이면 구성하고, 구성된 캐시를
 * 반환값으로 돌려준다. 호출자(엔진 위임자)가 필드에 write-back한다.
 *
 * @example
 * // 엔진 위임자의 전형적 사용 (캐시 write-back 포함):
 * const result = detectTextWrapWithCache(
 *   this._data.overlayEngines,
 *   lineRectMm,
 *   this._overlayRectsMm,
 * );
 * this._overlayRectsMm = result.rectsMm; // 무효화(null) 이후 재구성 반영
 *
 * @param overlayEngines - 오버랩 프레임 엔진 배열 (엔진 `_data.overlayEngines`)
 * @param lineRectMm - 라인 사각형 (mm)
 * @param rectsMm - 현재 rect 캐시 (null이면 이번 호출에서 구성)
 * @param paraTransform - 문단 소유 프레임의 S-abs 아핀 (생략 = 회전 없음 문서)
 * @param paraOrigin - 문단 프레임 원점 (parentAbsRect.origin — 문단 로컬 강등용.
 *   생략/null = 비회전 문단 — 문단 로컬 === S-abs)
 * @returns cover 여부와 오버랩 구간 배열, 구성된 rect 캐시
 * @throws 없음
 */
export function detectTextWrapWithCache(
  overlayEngines: readonly FrameEngine[],
  lineRectMm: MmRect,
  rectsMm: Map<FrameEngine, MmRect> | null,
  paraTransform?: AbsTransform,
  paraOrigin?: AbsTransformPoint | null,
): { cover: boolean; textWrapParts: TextWrapParts[]; rectsMm: Map<FrameEngine, MmRect> } {
  const textFrameOrigin = paraOrigin ?? null;
  const textWrapEls = overlayEngines;
  let cover = false;
  let parts: TextWrapParts[] = [];

  let cache = rectsMm;
  if (cache === null) {
    cache = new Map();
    for (const el of textWrapEls) {
      cache.set(el, absRectToMmRect(el.absRect));
    }
  }

  for (const el of textWrapEls) {
    const elRect = cache.get(el);
    if (!elRect) continue;

    // 상대 회전 판정 — 문단 작업 프레임에서 오버레이가 기울어졌는지.
    // 라인 rect는 S-abs 좌표지만 래핑이 소비하는 것은 **문단 프레임**
    // (parentAbsRect 원점 기준 — 라인 y 누적·파트 x 모두 문단 로컬)이므로,
    // 오버레이 쿼드를 rel = T_para⁻¹ ∘ T_overlayS로 문단 프레임으로
    // 변환해 비교한다 (docs/ENGINE.md § 13.4). 회전 문단에서
    // 비회전 오버레이는 이 프레임에서 −Σθ 기울어진 쿼드가 되어
    // 기울어진 라인 밴드와 정확히 교차 판정된다.
    const rel = relativeTransform(paraTransform, el.absTransformS);
    const relativeRotated = !isRelativeTranslationOnly(rel);
    // 이미지 오버랩 간격(textWrapOffset) — 회전 경로에서도 반영해야 하므로
    // y-밴드 스킵·쿼드/픽셀 판정 전에 미리 읽어 정규화한다 (비회전 경로는
    // computeTextWrapSizeMm이 내부 정규화하므로 여기서만 쓰인다).
    const overlayImg = el.contentType === "image" ? (el.contentElement as ImageOverlapSource | null) : null;
    const pad = overlayImg ? normalizeWrapOffset(overlayImg.textWrapOffset) : null;
    // 문단 로컬 밴드 — rel 적용 쿼드와 같은 프레임 (lineRect − parentAbs.origin).
    // paraTransform이 항등(비회전 문단)이면 문단 로컬 === S-abs (기존 좌표 그대로).
    const localBand = paraOrigin
      ? {
          left: lineRectMm.left - paraOrigin.x,
          right: lineRectMm.right - paraOrigin.x,
          top: lineRectMm.top - paraOrigin.y,
          bottom: lineRectMm.bottom - paraOrigin.y,
          width: lineRectMm.width,
          height: lineRectMm.height,
        }
      : lineRectMm;

    // y-밴드 스킵 — 프레임별로 게이트 좌표가 다르다:
    // - fast-path (rel 병진 전용): 판정도 S-abs로 수행하므로 기존 게이트
    //   (S-abs lineRect vs S-abs elRect) 그대로 — byte-identical.
    // - 쿼드 폴백 (상대 회전): 판정은 문단 로컬 프레임이므로 rel 쿼드
    //   (문단 로컬) y-범위 vs localBand — 스켈레톤 elRect는 과소 포함이므로
    //   쿼드 y-범위를 사용한다.
    if (relativeRotated) {
      const overlayQuad = relQuadInParaFrame(rel, el, textFrameOrigin);
      let qMinY = Infinity;
      let qMaxY = -Infinity;
      for (const c of overlayQuad) {
        if (c.y < qMinY) qMinY = c.y;
        if (c.y > qMaxY) qMaxY = c.y;
      }
      if (localBand.bottom <= qMinY - (pad?.top ?? 0) || localBand.top >= qMaxY + (pad?.bottom ?? 0)) continue;
    } else {
      // fast-path: 기존 수직 밴드 스킵 그대로 (byte-identical)
      if (lineRectMm.bottom <= elRect.top || lineRectMm.top >= elRect.bottom) {
        continue;
      }
    }

    let mode: TextWrapMode | TextFrameWrapMode = "contour";
    let padding: number | { top?: number; right?: number; bottom?: number; left?: number } | undefined;

    const contentType = el.contentType;
    let type: { direction: "NONE" | "COVERS" | "PART"; parts: TextWrapParts[] };

    if (contentType === "image") {
      const img = overlayImg;
      if (img) {
        mode = img.textWrapMode;
        padding = img.textWrapOffset;
        // 'none' 조기 반환 — 회전/비회전 무관하게 오버랩 회피를 하지 않는다.
        // overlayElements 목록 제외가 캐시 stale로 누락될 수 있으므로 이 관문이
        // 세이프티 넷 역할을 한다 (computeTextWrapSizeMm의 'none' 조기 반환과 동일 계약).
        if (mode === 'none') continue;
        if (relativeRotated) {
          if (mode === 'contour') {
            // 회전 상대각 ≠ 0 + contour: v2 픽셀 윤곽 샘플링 (쿼드 폴백 대신)
            type = rotatedPixelTextWrap(localBand, rel, textFrameOrigin, el, img, pad);
          } else {
            // 회전 상대각 ≠ 0 + frame: 쿼드 스캔라인 (기하 AABB)
            type = rotatedQuadTextWrap(localBand, rel, textFrameOrigin, el, pad);
          }
        } else {
          // fast-path: 이미지 판정은 S-abs absRect/displayRect와 비교하므로
          // 라인 rect의 **S-abs 원본**을 전달한다 (문단 로컬 강등 금지 —
          // 이미지 displayRect는 지면 절대 좌표라 localBand와 프레임이 어긋난다).
          type = img.computeTextWrap(lineRectMm);
        }
      } else {
        type = { direction: 'NONE', parts: [] };
      }
    } else {
      if (relativeRotated) {
        type = rotatedQuadTextWrap(localBand, rel, textFrameOrigin, el);
      } else {
        // fast-path: frame/textFrame/table 판정도 S-abs absRect 비교 — S-abs 원본 전달.
        // 오버레이 프레임에 모서리 둥글기가 있으면 유효 반경을 전달해 둥근
        // 코너 바깥 빈 영역까지 하위 텍스트가 채워지도록 한다 (없으면 키 생략 —
        // 기존 판정과 바이트 동일).
        const effRadii = el.effectiveCornerRadii;
        type = computeTextWrapSizeMm(lineRectMm, {
          absRect: el.absRect,
          textWrapMode: mode,
          textWrapOffset: padding,
          image: null,
          contentType: contentType ?? 'text-frame',
          ...(el.isEllipse
            ? { shape: 'ellipse' as const }
            : hasNonZeroCornerRadius(effRadii)
              ? { cornerRadii: effRadii }
              : {}),
        });
      }
    }

  if (type.direction === "COVERS") cover = true;
  if (type.direction === "PART") parts = parts.concat(type.parts);
  }

  return { cover, textWrapParts: mergeTextWrapParts(parts), rectsMm: cache };
}



/**
 * 상대 아핀을 오버레이 absRect에 적용해 **문단 작업 프레임**(parentAbsRect
 * 원점 기준 — 라인 밴드가 사는 프레임)의 쿼드 4점을 산출한다 (§4.1).
 *
 * `rel = T_para⁻¹ ∘ T_overlayS` — T_para/T_overlayS 모두 S-abs 프레임이므로
 * rel(absRect)은 문단 회전이 제거된 프레임(문단 로컬 + parentAbsRect 원점)의
 * 사각형이다. 비회전 오버레이 × 회전 문단에서 rel = −Σθ — 오버레이가
 * 기울어진 라인 밴드에서 실제 화면처럼 −Σθ 기울어져 판정된다.
 *
 * @param rel - 상대 아핀 (T_para⁻¹ ∘ T_overlayS)
 * @param el - 오버레이 프레임 엔진
 * @returns 문단 로컬 프레임 쿼드 4점
 * @throws 없음
 *
 * @example
 * ```ts
 * const quad = relQuadInParaFrame(rel, el);
 * const band = quadScanlineBand(quad, localBand.top, localBand.bottom);
 * ```
 */
function relQuadInParaFrame(
  rel: AbsTransform,
  el: FrameEngine,
  paraOrigin: AbsTransformPoint | null,
): [AbsTransformPoint, AbsTransformPoint, AbsTransformPoint, AbsTransformPoint] {
  return relQuadFromRect(rel, el.absRect, paraOrigin);
}

/**
 * 임의의 S-abs 사각형을 상대 아핀으로 문단 로컬 프레임 쿼드로 변환한다.
 * `relQuadInParaFrame`의 rect 주입 버전 — 오버랩 간격(textWrapOffset)으로
 * 확장된 사각형을 변환할 때 사용한다.
 *
 * @param rel - 상대 아핀 (T_para⁻¹ ∘ T_overlayS)
 * @param rect - S-abs 사각형
 * @param paraOrigin - 문단 프레임 원점 (없으면 null)
 * @returns 문단 로컬 프레임 쿼드 4점
 */
function relQuadFromRect(
  rel: AbsTransform,
  rect: AbsRect,
  paraOrigin: AbsTransformPoint | null,
): [AbsTransformPoint, AbsTransformPoint, AbsTransformPoint, AbsTransformPoint] {
  const shift = (p: AbsTransformPoint): AbsTransformPoint =>
    paraOrigin
      ? { x: p.x - paraOrigin.x, y: p.y - paraOrigin.y }
      : p;
  return [
    shift(applyTransform(rel, rect.absLeft, rect.absTop)),
    shift(applyTransform(rel, rect.absLeft + rect.absWidth, rect.absTop)),
    shift(applyTransform(rel, rect.absLeft + rect.absWidth, rect.absTop + rect.absHeight)),
    shift(applyTransform(rel, rect.absLeft, rect.absTop + rect.absHeight)),
  ];
}

/**
 * textWrapOffset(오버랩 간격)을 방향별 숫자로 정규화한다.
 *
 * @param offset - number(전방향) 또는 { top?, right?, bottom?, left? }
 * @returns `{ top, right, bottom, left }` (mm), 미설정이면 null
 */
function normalizeWrapOffset(
  offset: number | { top?: number; right?: number; bottom?: number; left?: number } | undefined,
): { top: number; right: number; bottom: number; left: number } | null {
  if (offset === undefined) return null;
  if (typeof offset === "number") {
    return { top: offset, right: offset, bottom: offset, left: offset };
  }
  return {
    top: offset.top ?? 0,
    right: offset.right ?? 0,
    bottom: offset.bottom ?? 0,
    left: offset.left ?? 0,
  };
}

/**
 * 회전 상대 아핀 기반 쿼드 오버랩 판정 (v1 쿼드 폴백 — frame/path 공용).
 *
 * 입력 라인 밴드는 **문단 로컬 프레임**(localBand — detect 본문에서
 * lineRect − parentAbs.origin으로 강등)이며, 오버레이 쿼드도 rel로 같은
 * 프레임으로 변환한 뒤 밴드 ∩ 쿼드의 x-구간을 스캔라인으로 산출하고,
 * cover는 라인 rect 4모서리가 쿼드 내부인지로 판정한다.
 *
 * @param localBand - 라인 사각형 (문단 로컬 프레임 mm)
 * @param el - 오버레이 프레임 엔진
 * @returns textWrap 판정 결과
 * @throws 없음
 *
 * @example
 * ```ts
 * const type = rotatedQuadTextWrap(localBand, rel, textFrameOrigin, el);
 * // COVERS: 라인 4모서리가 모두 쿼드 내부 / PART: 밴드 교차 구간
 * ```
 */
function rotatedQuadTextWrap(
  localBand: MmRect,
  rel: AbsTransform,
  paraOrigin: AbsTransformPoint | null,
  el: FrameEngine,
  padding: { top: number; right: number; bottom: number; left: number } | null = null,
): { direction: "NONE" | "COVERS" | "PART"; parts: TextWrapParts[] } {
  const rect = el.absRect;
  const expanded = padding
    ? {
        absLeft: rect.absLeft - padding.left,
        absTop: rect.absTop - padding.top,
        absWidth: rect.absWidth + padding.left + padding.right,
        absHeight: rect.absHeight + padding.top + padding.bottom,
      }
    : rect;
  const quad = relQuadFromRect(rel, expanded, paraOrigin);

  // cover: 라인 rect 4모서리가 모두 쿼드 내부 (문단 로컬 프레임)
  const lineCorners: [AbsTransformPoint, AbsTransformPoint, AbsTransformPoint, AbsTransformPoint] = [
    { x: localBand.left, y: localBand.top },
    { x: localBand.right, y: localBand.top },
    { x: localBand.right, y: localBand.bottom },
    { x: localBand.left, y: localBand.bottom },
  ];
  let allInside = true;
  for (const c of lineCorners) {
    if (!pointInConvexQuad(quad, c.x, c.y)) {
      allInside = false;
      break;
    }
  }
  if (allInside) {
    return { direction: "COVERS", parts: [{ x1: 0, x2: localBand.width }] };
  }

  // PART: 밴드 ∩ 쿼드 x-구간 → 라인-상대 구간 (쿼드/밴드 모두 문단 로컬).
  // 쿼드는 라인 컬럼보다 넓을 수 있으므로 라인 rect 폭으로 클립한다 —
  // 기존 computeTextWrapSizeMm의 교차 클립과 동일 계약. 미클립 시
  // free region이 컬럼 폭을 초과해 다단 래핑이 붕괴한다.
  const band = quadScanlineBand(quad, localBand.top, localBand.bottom);
  if (!band) return { direction: "NONE", parts: [] };
  const x1 = Math.max(0, band.minX - localBand.left);
  const x2 = Math.min(localBand.width, band.maxX - localBand.left);
  if (x2 <= x1) return { direction: "NONE", parts: [] };
  return { direction: "PART", parts: [{ x1, x2 }] };
}

/**
 * 회전 상대각 ≠ 0인 이미지(contour 픽셀 판정)의 라인 밴드 오버랩 판정 (v2).
 *
 * v1 쿼드 폴백은 이미지 AABB 쿼드 전체를 회피하므로 `textWrapMode: 'contour'`
 * 의 픽셀 윤곽이 무시된다. 이 함수는 라인 밴드(문단 프레임)를 `rel⁻¹`로 이미지
 * 픽셀 프레임에 역변환해 회전된 밴드를 얻고, 밴드 내 불투명 픽셀을 스캔라인으로
 * 샘플링한 뒤 다시 문단 프레임의 라인-상대 x로 역매핑한다 (ENGINE.md § 13.4 v2).
 *
 * 픽셀 데이터가 없으면 v1 쿼드 폴백으로 강등한다.
 *
 * @param localBand - 라인 사각형 (문단 로컬 프레임 mm)
 * @param rel - 상대 아핀 (overlay → para frame)
 * @param paraOrigin - 문단 프레임 원점 (없으면 null)
 * @param el - 오버레이 프레임 엔진 (쿼드 폴백용)
 * @param img - 오버레이 이미지 픽셀 참조 (ImageEngineRef — ImageEngine 또는 TransientImageOverlay)
 * @param padding - 정규화된 오버랩 간격. null이면 간격 없음
 * @returns 오버랩 판정 결과
 */
function rotatedPixelTextWrap(
  localBand: MmRect,
  rel: AbsTransform,
  paraOrigin: AbsTransformPoint | null,
  el: FrameEngine,
  img: ImageEngineRef,
  padding: { top: number; right: number; bottom: number; left: number } | null = null,
): { direction: "NONE" | "COVERS" | "PART"; parts: TextWrapParts[] } {
  const rgba = img.rgbaData;
  if (!rgba) {
    return rotatedQuadTextWrap(localBand, rel, paraOrigin, el, padding);
  }
  const displayRect = img.displayRect;
  if (!displayRect || displayRect.absWidth <= 0 || displayRect.absHeight <= 0) {
    return { direction: "NONE", parts: [] };
  }

  const scaleX = rgba.width / displayRect.absWidth;
  const scaleY = rgba.height / displayRect.absHeight;
  // 프레임 콘텐츠 영역(contentAbsRect)으로 픽셀 스캔 범위를 클램프한다 — cover 등에서
  // displayRect가 contentAbsRect 밖으로 넘치면 넘친 부분은 프레임에 잘려 보이지
  // 않으므로 오버랩에서 제외해야 한다 (clampAbsRectToContent 단일 소스 — 비회전
  // computeTextWrap과 동일 계약). 회전 프레임에서도 contentAbsRect(스켈레톤 공간)와
  // displayRect는 같은 공간이므로 단순 AABB 교차로 정확하다.
  const clamp = clampAbsRectToContent(displayRect, img.contentAbsRect);
  // 타원/둥근 모서리 클리핑 판정용 사각형(클램프 영역) — 회전 프레임에서도
  // contentAbsRect/displayRect는 같은 스켈레톤 공간이므로 클램프 rect 기준으로
  // 픽셀을 필터한다. 소유 프레임에 타원/모서리가 없으면 필터 미적용 (바이트 동일).
  const contentClipShape = el.isEllipse ? ('ellipse' as const) : undefined;
  const contentCornerRadii = el.contentCornerRadii;
  const hasCornerClip = contentClipShape === undefined && hasNonZeroCornerRadius(contentCornerRadii);
  const clipRect = contentClipShape === 'ellipse' || hasCornerClip
    ? {
        left: clamp.absLeft,
        top: clamp.absTop,
        right: clamp.absLeft + clamp.absWidth,
        bottom: clamp.absTop + clamp.absHeight,
      }
    : null;
  const clipPxMin = Math.max(0, (clamp.absLeft - displayRect.absLeft) * scaleX);
  const clipPxMax = Math.min(rgba.width, (clamp.absLeft + clamp.absWidth - displayRect.absLeft) * scaleX);
  const clipPyMin = Math.max(0, (clamp.absTop - displayRect.absTop) * scaleY);
  const clipPyMax = Math.min(rgba.height, (clamp.absTop + clamp.absHeight - displayRect.absTop) * scaleY);
  const invRel = inverseTransform(rel);
  const ox = paraOrigin?.x ?? 0;
  const oy = paraOrigin?.y ?? 0;

  // 라인 밴드(문단 S-abs = localBand + paraOrigin) → 이미지 픽셀 좌표
  const toPx = (x: number, y: number) => {
    const p = applyTransform(invRel, x + ox, y + oy);
    return { x: (p.x - displayRect.absLeft) * scaleX, y: (p.y - displayRect.absTop) * scaleY };
  };
  const corners = [
    toPx(localBand.left, localBand.top),
    toPx(localBand.right, localBand.top),
    toPx(localBand.right, localBand.bottom),
    toPx(localBand.left, localBand.bottom),
  ];

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const c of corners) {
    if (c.x < minX) minX = c.x;
    if (c.x > maxX) maxX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.y > maxY) maxY = c.y;
  }

  // 밴드 내 불투명 픽셀 → 라인-상대 x 수집
  const lineXs: number[] = [];
  const bitmap = img.opaqueRowBitmap;
  const yStart = Math.max(0, Math.floor(minY), Math.floor(clipPyMin));
  const yEnd = Math.min(rgba.height, Math.ceil(maxY), Math.ceil(clipPyMax));
  for (let py = yStart; py < yEnd; py++) {
    const band = quadScanlineBand(corners, py - 0.5, py + 0.5);
    if (!band) continue;
    const xStart = Math.max(0, Math.floor(band.minX), Math.floor(clipPxMin));
    const xEnd = Math.min(rgba.width, Math.ceil(band.maxX), Math.ceil(clipPxMax));
    if (xEnd <= xStart) continue;
    for (let px = xStart; px < xEnd; px++) {
      const opaque = bitmap
        ? ((bitmap[py]?.[px >> 3] ?? 0) & (1 << (px & 7))) !== 0
        : rgba.data[(py * rgba.width + px) * 4 + 3] > 0;
      if (!opaque) continue;
      // 타원/둥근 모서리 클리핑 영역 바깥의 불투명 픽셀은 화면/PDF에서 보이지
      // 않으므로 오버랩 판정에서 제외한다. shape(타원)이 cornerRadii보다 우선한다.
      if (clipRect) {
        const pxMmX = displayRect.absLeft + px / scaleX;
        const pxMmY = displayRect.absTop + py / scaleY;
        if (contentClipShape === 'ellipse') {
          if (!isPointInsideEllipseMm(pxMmX, pxMmY, clipRect)) continue;
        } else if (!isPointInsideRoundedRectMm(pxMmX, pxMmY, clipRect, contentCornerRadii)) {
          continue;
        }
      }
      const p = applyTransform(rel, displayRect.absLeft + px / scaleX, displayRect.absTop + py / scaleY);
      // 이미지 S-abs → 문단 S-abs(rel) → 문단 로컬(-paraOrigin) → 라인-상대(-localBand.left)
      lineXs.push(p.x - ox - localBand.left);
    }
  }

  if (lineXs.length === 0) return { direction: "NONE", parts: [] };

  // 라인-상대 x 정렬 → 인접 픽셀(투영 폭 이내) 병합 → 구간
  const sorted = [...lineXs].sort((a, b) => a - b);
  const mmPerCol = displayRect.absWidth / rgba.width;
  let parts: TextWrapParts[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] - prev <= mmPerCol * 1.5) {
      prev = sorted[i];
    } else {
      parts.push({ x1: Math.max(0, start), x2: Math.min(localBand.width, prev + mmPerCol) });
      start = sorted[i];
      prev = sorted[i];
    }
  }
  parts.push({ x1: Math.max(0, start), x2: Math.min(localBand.width, prev + mmPerCol) });

  // 오버랩 간격(textWrapOffset) — 이미지 로컬 프레임의 좌/우 패딩으로 각 구간을
  // 수평 확장한다 (회전에 의한 방향 회전은 근사 — 균일 패딩·소회전에서 정확).
  if (padding && (padding.left > 0 || padding.right > 0)) {
    parts = parts.map((p) => ({
      x1: Math.max(0, p.x1 - padding.left),
      x2: Math.min(localBand.width, p.x2 + padding.right),
    }));
  }

  if (parts.length === 1 && parts[0].x1 <= 0 && parts[0].x2 >= localBand.width) {
    return { direction: "COVERS", parts: [{ x1: 0, x2: localBand.width }] };
  }
  return { direction: "PART", parts: mergeTextWrapParts(parts) };
}

/**
 * 오버랩 요소 하나의 해시 키(배치에 영향을 주는 모든 요소)를 생성한다.
 *
 * `_computeLayoutInputHash`와 `_computePrefixHash`가 동일 키를 사용해야
 * prefix 캐시와 전체 캐시가 일관되게 무효화되므로 단일 소스로 추출했다.
 *
 * 이미지 오버랩 판정(`ImageEngine.computeTextWrap`)은 프레임 rect(`el.absRect`)가
 * 아니라 **`displayRect`**(objectFit/none x/y/w/h 기반 실제 표시 영역)를
 * 기준으로 수행한다. 따라서 `objectFit` 변경이나 `'none'` 모드의
 * x/y/width/height 변경은 displayRect 변화 → 오버랩 회피 결과 변화로
 * 이어지므로, 해시는 반드시 displayRect를 포함해야 stale 캐시 히트를
 * 막을 수 있다 (프레임 rect는 이때 불변이므로 감지 불가).
 *
 * @param el - 오버랩 프레임 엔진
 * @param pAbsLeft - 부모 프레임 절대 left (mm)
 * @param pAbsTop - 부모 프레임 절대 top (mm)
 * @returns 오버랩 요소 해시 키
 * @throws 없음
 */
export function overlayHashKey(el: FrameEngine, pAbsLeft: number, pAbsTop: number): string {
  let mode: TextWrapMode | TextFrameWrapMode = "contour";
  let hasRgba = false;
  let rgbaVersion = 0;
  let paddingKey = "";
  let displayRectKey = "";
  if (el.contentType === "image") {
    const img = el.contentElement as ImageEngineRef | null;
    if (img) {
      mode = img.textWrapMode;
      hasRgba = img.rgbaData !== null;
      rgbaVersion = img.rgbaDataVersion ?? 0;
      const pad = img.textWrapOffset;
      if (pad === undefined) {
        paddingKey = "0";
      } else if (typeof pad === "number") {
        paddingKey = "n" + pad;
      } else {
        paddingKey = "o" + (pad.top ?? 0) + "," + (pad.right ?? 0) + "," + (pad.bottom ?? 0) + "," + (pad.left ?? 0);
      }
      // 오버랩 판정의 실제 기준 영역. objectFit/'none' x/y/w/h 변경 감지용.
      // ImageEngineRef.displayRect는 optional이지만 ImageEngine 구현은 항상
      // 반환하므로, 미제공(레거시 stub) 시 빈 키로 폴백한다.
      const dr = img.displayRect;
      displayRectKey = dr
        ? "d:" + (dr.absLeft - pAbsLeft) + "," + (dr.absTop - pAbsTop) + "," + dr.absWidth + "," + dr.absHeight
        : "d:-";
    }
  }
  const rect = el.absRect;
  const relLeft = rect.absLeft - pAbsLeft;
  const relTop = rect.absTop - pAbsTop;
  // 상대 회전 항 — 오버레이 회전은 스켈레톤 absRect/displayRect 불변으로
  // 기존 키가 감지 못하는 stale 간격(리스크 #4)을 방어한다.
  // 회전 존재 시 쿼드 AABB를 키에 반영한다 — "각도만"은 같은 각도+다른
  // 중심을 구분 못 하므로(§4.3), 쿼드 AABB가 중심 이동을 포함한 형태 전체를
  // 결정한다. identity(회전 0 문서)일 때는 항상 빈 문자열 — 기존 키와 byte 동일.
  const t = el.absTransformS;
  const rotated = t && !isRelativeTranslationOnly(t, RELATIVE_ROTATION_EPSILON);
  const relAngleKey = rotated
    ? ",r:" + effectiveRotationDeg(t).toFixed(6)
    + ",ra:" + el.rotatedAabbOf().absLeft.toFixed(6)
    + "," + el.rotatedAabbOf().absTop.toFixed(6)
    + "," + el.rotatedAabbOf().absWidth.toFixed(6)
    + "," + el.rotatedAabbOf().absHeight.toFixed(6)
    : "";
  // 오버레이 프레임의 모서리 둥글기 — 둥근 코너 바깥 빈 영역의 회피 결과를
  // 바꾸는 입력이므로 해시에 반영한다. 반경이 없으면 빈 문자열(키 미추가) —
  // 기존 해시와 바이트 동일.
  // shape 우선 (§2.4): 타원이면 모서리 둥글기는 소비되지 않으므로 `,cr:`를
  // 방출하지 않는다 (타원 프레임이 보존된 borderRadius를 가져도 해시가
  // 불필요하게 무효화되지 않는다).
  const crKey = el.isEllipse ? "" : toCornerRadiusHashKey(el.effectiveCornerRadii);
  const cornerRadiusHashPart = crKey ? ",cr:" + crKey : "";
  // 타원 오버레이 — 타원 기하(현 회피)를 바꾸는 입력이므로 해시에 반영한다.
  // 사각형이면 빈 문자열(키 미추가) — 기존 해시와 바이트 동일.
  const ellipseKey = el.isEllipse
    ? ",sh:" + toEllipseOverlayHashKey(rect.absWidth, rect.absHeight)
    : "";
  return "o:" + relLeft + "," + relTop + "," + rect.absWidth + "," + rect.absHeight
    + "," + mode + "," + (hasRgba ? "1:" + rgbaVersion : 0) + "," + paddingKey + "," + displayRectKey
    + relAngleKey + cornerRadiusHashPart + ellipseKey;
}