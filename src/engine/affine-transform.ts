/**
 * 2×3 아핀 변환 수학 — 프레임 회전 기능(ENGINE.md § 13.1~13.2)의 단일 소스.
 *
 * 좌표 공간:
 * - **S (skeleton space)**: 기존 병진 체인(`absLeft/absTop`)이 만드는 지면 절대 공간.
 *   엔진 내부 계산(래핑, 그리드, 오버랩, absRect)은 모두 S에서 수행된다.
 * - **P (true page space)**: 회전이 실제 적용된 최종 화면/출력 공간.
 * - **T (AbsTransform)**: S→P를 사상하는 2×3 아핀 행렬.
 *   `x' = a·x + c·y + e`, `y' = b·x + d·y + f`
 *
 * 계약 (docs/ENGINE.md § 13 §2):
 * - 회전+병진만 허용 (스케일/전단 없음) — 역변환이 항상 회전+병진으로 존재한다.
 * - 회전 각도는 도(degree) 단위. 정규화 범위 `[-180, 180)`.
 * - θ=0일 때 `T = identity` — 기존 병진 체인과 byte-identical 수렴.
 *
 * DOM/CSS 2×3 행렬(`transform: matrix(a,b,c,d,e,f)`)과 동일 표현식을 사용해
 * DOM 렌더 경로(단계 4)에서 이 값을 그대로 CSS 문자열로 소비할 수 있다.
 *
 * @file src/engine/affine-transform.ts
 */

import type { AbsRect } from "./types";

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/** 도(degree)를 라디안(radian)으로 변환한다. */
export const degToRad = (degrees: number): number => degrees * DEG_TO_RAD;

/** 라디안(radian)을 도(degree)로 변환한다. */
export const radToDeg = (radians: number): number => radians * RAD_TO_DEG;

/**
 * S(스켈레톤 지면 절대 mm)→P(최종 지면 mm) 2×3 아핀 변환.
 *
 * `{a, b, c, d, e, f}`는 CSS `matrix()` 규약과 동일하다:
 * - `a` = cos(θ), `b` = sin(θ) — 선형부 1행 (x'의 x/y 계수)
 * - `c` = -sin(θ), `d` = cos(θ) — 선형부 2행
 * - `e`/`f` — 병진 (mm)
 *
 * @example
 * ```ts
 * // 30° 회전 + 10mm 병진:
 * // T = { a: 0.866, b: 0.5, c: -0.5, d: 0.866, e: 10, f: 0 }
 * const p = applyTransform(T, 5, 3); // S 좌표 (5,3)의 P 좌표
 * ```
 */
export type AbsTransform = {
  /** 선형부 [0][0] = cos(θ) */
  a: number;
  /** 선형부 [1][0] = sin(θ) */
  b: number;
  /** 선형부 [0][1] = -sin(θ) */
  c: number;
  /** 선형부 [1][1] = cos(θ) */
  d: number;
  /** 병진 X (mm) */
  e: number;
  /** 병진 Y (mm) */
  f: number;
};

/** 점 (mm 단위 2D). `applyTransform`의 반환 타입. */
export type AbsTransformPoint = {
  x: number;
  y: number;
};

/**
 * 항등 변환 (S === P).
 *
 * @returns 항등 AbsTransform
 *
 * @example
 * ```ts
 * applyTransform(identityTransform(), 12, 34); // → { x: 12, y: 34 }
 * ```
 */
export function identityTransform(): AbsTransform {
  return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
}

/**
 * 변환이 항등(또는 병진 전용)인지 판정한다.
 *
 * `isTranslationOnly`는 오버랩 fast-path(ENGINE.md § 13.4)의 게이트다:
 * 선형부가 항등이면 상대 변환이 병진 전용이므로 기존 AABB 간격 수학을
 * 그대로 사용한다 (byte-identical 경로). `b`/`c`만 검사하면 회전 유무가
 * 결정된다 (a/d는 정규화된 회전에서 항상 1 근사).
 *
 * ⚠️ 180° 경계 (ENGINE.md § 13.2, 리뷰 A-1): θ=180°(또는 −180°)에서도
 * `sin`은 ≈0이므로 `|b|,|c|≤ε`가 참이 된다. 그러나 선형부는 `−I`(a=d=−1)다 —
 * `a > 0`을 함께 확인하지 않으면 180°를 "병진 전용"으로 오판해 이동/리사이즈
 * 방향 반전과 printPostData 미회전(WYSIWYP 위반)이 발생한다.
 *
 * @param t - 판정할 변환
 * @param epsilon - 선형부 허용 오차 (기본 1e-9)
 * @returns 병진 전용(회전 없음)이면 true
 *
 * @example
 * ```ts
 * isTranslationOnly(identityTransform());                       // → true
 * isTranslationOnly(translationTransform(10, 20));              // → true
 * isTranslationOnly(rotationAboutCenterTransform(90, 50, 50));  // → false
 * ```
 */
export function isTranslationOnly(t: AbsTransform, epsilon: number = 1e-9): boolean {
  // `a > 0 && d > 0`는 180°(선형부 −I)와 단독 반전(flipX/flipY)을 병진 전용으로 오판하지 않게 한다.
  return t.a > 0 && t.d > 0 && Math.abs(t.b) <= epsilon && Math.abs(t.c) <= epsilon;
}

/**
 * 병진 전용 변환을 만든다.
 *
 * @param dx - 병진 X (mm)
 * @param dy - 병진 Y (mm)
 * @returns 병진 AbsTransform
 *
 * @example
 * ```ts
 * applyTransform(translationTransform(10, 20), 0, 0); // → { x: 10, y: 20 }
 * ```
 */
export function translationTransform(dx: number, dy: number): AbsTransform {
  return { a: 1, b: 0, c: 0, d: 1, e: dx, f: dy };
}

/**
 * 점 (cx, cy)을 중심으로 θ도 회전하는 변환을 만든다.
 *
 * `p ↦ c + R(θ)·(p - c)` — 자기 중심 회전(요구사항 R2)의 수학적 본체.
 * 부모 체인 합성(§2.1 공식의 `Translate(W/2,H/2) ∘ R(θ) ∘ Translate(-W/2,-H/2)`
 * 부분)을 한 번의 행렬 곱으로 축약한 값이다.
 *
 * @param degrees - 회전 각도 (도, CSS 관례 — 양의 각도 = 화면 기준 시계 방향 +)
 * @param cx - 회전 중심 X (mm)
 * @param cy - 회전 중심 Y (mm)
 * @returns 중심 회전 AbsTransform
 *
 * @example
 * ```ts
 * // (100,100) 크기 100×100 프레임를 90° 회전:
 * const t = rotationAboutCenterTransform(90, 150, 150);
 * // 로컬 (100,100) [우하단] → (100,100) 좌표계에서 (100,0) [상단] 근처로 이동
 * ```
 */
export function rotationAboutCenterTransform(
  degrees: number,
  cx: number,
  cy: number,
): AbsTransform {
  const rad = degToRad(degrees);
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  // c + R·(p - c) = R·p + (c - R·c)
  return {
    a: cos,
    b: sin,
    c: -sin,
    d: cos,
    e: cx - cos * cx + sin * cy,
    f: cy - sin * cx - cos * cy,
  };
}

/**
 * 두 변환을 합성한다: `compose(A, B) = A ∘ B` (B를 먼저 적용, A를 나중에).
 *
 * 변환 체인(§2.1)의 합성 순서 계약: 자식 변환은 부모 변환 **아래**에서
 * 적용되므로 `T_child = compose(T_parent, T_local)` — `T_parent`가 나중에
 * 적용된다. 이 순서를 바꾸면 조상 병진이 이중 적용된다 (Oracle 반례).
 *
 * @param outer - 나중에 적용되는 변환 (부모)
 * @param inner - 먼저 적용되는 변환 (자식 로컬)
 * @returns 합성 변환
 *
 * @example
 * ```ts
 * // 부모 병진(100,0) 아래에서 자식 중심 회전:
 * const parent = translationTransform(100, 0);
 * const spin = rotationAboutCenterTransform(90, 50, 50);
 * const t = compose(parent, spin); // p ↦ parent(spin(p))
 * ```
 */
export function composeTransform(outer: AbsTransform, inner: AbsTransform): AbsTransform {
  return {
    a: outer.a * inner.a + outer.c * inner.b,
    b: outer.b * inner.a + outer.d * inner.b,
    c: outer.a * inner.c + outer.c * inner.d,
    d: outer.b * inner.c + outer.d * inner.d,
    e: outer.a * inner.e + outer.c * inner.f + outer.e,
    f: outer.b * inner.e + outer.d * inner.f + outer.f,
  };
}

/**
 * S 좌표점을 P 좌표점으로 변환한다: `p' = T · p`.
 *
 * @param t - 적용할 변환
 * @param x - S 공간 X (mm)
 * @param y - S 공간 Y (mm)
 * @returns P 공간 좌표 (mm)
 *
 * @example
 * ```ts
 * const t = translationTransform(10, 5);
 * applyTransform(t, 3, 2); // → { x: 13, y: 7 }
 * ```
 */
export function applyTransform(t: AbsTransform, x: number, y: number): AbsTransformPoint {
  return {
    x: t.a * x + t.c * y + t.e,
    y: t.b * x + t.d * y + t.f,
  };
}

/**
 * 변환의 역변환을 계산한다.
 *
 * 회전+병진 전용 계약(§1)하에서 선형부는 항상 정규직교(cos²+sin²=1)이므로
 * 역선형부는 전치로 얻는다 — 일반 2×2 역식의 불필요한 나눗셈을 피한다.
 * 편집 역변환(클릭→캐럿, EDITING_LAYOUT.md § 9.1.1)의 단일 소스.
 *
 * @param t - 대상 변환
 * @returns 역변환 (`applyTransform(inverseTransform(t), applyTransform(t, p)) === p`)
 *
 * @example
 * ```ts
 * const t = rotationAboutCenterTransform(30, 100, 100);
 * const inv = inverseTransform(t);
 * const p = applyTransform(t, 5, 7);
 * const back = applyTransform(inv, p.x, p.y); // → { x: 5, y: 5 }
 * ```
 */
export function inverseTransform(t: AbsTransform): AbsTransform {
  // 선형부 R = [[a, c], [b, d]] — 회전 행렬이므로 R⁻¹ = Rᵀ = [[a, b], [c, d]]
  // p' = R·p + t → p = Rᵀ·(p' - t)
  return {
    a: t.a,
    b: t.c,
    c: t.b,
    d: t.d,
    e: -(t.a * t.e + t.b * t.f),
    f: -(t.c * t.e + t.d * t.f),
  };
}

/**
 * 변환의 선형부 역(회전 전치 Rᵀ)을 이동 델타에 적용한다.
 *
 * 드래그 등 **병진 무관** 델타(px/mm 이동량)를 소유 프레임의 회전을 제거한
 * 좌표계로 강등할 때 쓴다 — `applyTransform(inverseTransform(t), dx, dy)`는
 * 병진(e/f)까지 적용해 델타에 원치 않는 이동을 더하므로, 델타에는 선형부만
 * 적용해야 한다. 회전 성분이 없으면(번역 전용/항등) 항등 반환.
 *
 * @param t - 대상 변환 (S→P 아핀). null/undefined면 항등
 * @param dx - X 델타
 * @param dy - Y 델타
 * @returns 역회전된 델타
 *
 * @example
 * ```ts
 * const t = rotationAboutCenterTransform(30, 0, 0);
 * inverseRotateDelta(t, 10, 0); // → { dx: 8.66, dy: -5 }
 * ```
 */
export function inverseRotateDelta(
  t: AbsTransform | null | undefined,
  dx: number,
  dy: number,
): { dx: number; dy: number } {
  // `isTranslationOnly`는 180°(선형부 −I)와 Y축 반전(d <= 0)을 항등으로 오판하지 않게 한다 (리뷰 A-1).
  if (!t || isTranslationOnly(t)) {
    return { dx, dy };
  }
  return { dx: t.a * dx + t.b * dy, dy: t.c * dx + t.d * dy };
}

/**
 * 변환의 선형부를 이동 델타에 **순방향** 적용한다 (`inverseRotateDelta`의
 * 대칭 — EDITING_LAYOUT.md § 9.1.2 "순방향 선형 델타 회전"의 단일 소스).
 *
 * 다중 선택 리사이즈/이동에서 메인 프레임 로컬(S 공간) 델타를 화면(P 공간) 델타로
 * 승격한 뒤 타깃 프레임 로컬로 재강등하는 2단 합성(R_target⁻¹ · R_main)의 첫 단계로
 * 쓰인다. 편집 계층이 행렬 곱을 inline으로 수행하던 것을 엔진으로 끌어올린다.
 * 회전 성분이 없으면(번역 전용/항등/180° 제외) 항등 반환.
 *
 * @param t - 대상 변환 (S→P 아핀). null/undefined면 항등
 * @param dx - X 델타 (S 공간)
 * @param dy - Y 델타 (S 공간)
 * @returns P 공간 델타
 *
 * @example
 * ```ts
 * const t = rotationAboutCenterTransform(30, 0, 0);
 * rotateDelta(t, 10, 0); // → { dx: 8.66, dy: 5 }
 * ```
 */
export function rotateDelta(
  t: AbsTransform | null | undefined,
  dx: number,
  dy: number,
): { dx: number; dy: number } {
  // `isTranslationOnly`는 180°(선형부 −I)와 Y축 반전(d <= 0)을 항등으로 오판하지 않게 한다 (리뷰 A-1).
  if (!t || isTranslationOnly(t)) {
    return { dx, dy };
  }
  return { dx: t.a * dx + t.c * dy, dy: t.b * dx + t.d * dy };
}

/**
 * 변환의 유효 회전 각도를 도 단위로 산출한다.
 *
 * 합성 행렬에서 산출하므로 체인 각도의 float 누적 드리프트를 흡수한다
 * (§2.3 — 내부 비교/판정용 각도의 단일 소스). 결과는 `[-180, 180)`로
 * 정규화된다.
 *
 * @param t - 대상 변환
 * @returns 유효 회전 각도 (도, `[-180, 180)`)
 *
 * @example
 * ```ts
 * effectiveRotationDeg(rotationAboutCenterTransform(270, 0, 0)); // → -90
 * effectiveRotationDeg(identityTransform());                     // → 0
 * ```
 */
export function effectiveRotationDeg(t: AbsTransform): number {
  const deg = radToDeg(Math.atan2(t.b, t.a));
  return deg >= 180 ? deg - 360 : deg;
}

/**
 * 임의 각도(도)를 `[-180, 180)` 범위로 정규화한다. `-0` 및 부동소수 0 근사는 `0`으로 수렴한다.
 *
 * @param deg - 입력 각도 (도)
 * @returns `[-180, 180)` 정규화 각도 (비유한수는 `0`)
 */
export function normalizeRotationDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const norm = (((deg + 180) % 360) + 360) % 360 - 180;
  if (Math.abs(norm) <= 1e-9 || Object.is(norm, -0)) return 0;
  if (norm >= 180 - 1e-9) return -180;
  return norm;
}

/**
 * 이미지 반전 플래그를 `omit-when-false` 규약으로 정규화한다.
 *
 * @param value - 입력 반전 플래그
 * @returns `true`이면 `true`, 그 외 `undefined`
 */
export const normalizeImageFlip = (value: boolean | undefined): true | undefined =>
  value === true ? true : undefined;

/**
 * 이미지 개별 회전 각도를 `omit-when-zero` + `[-180, 180)` 규약으로 정규화한다.
 *
 * @param value - 입력 각도 (도)
 * @returns `0`/비유한수/`undefined`이면 `undefined`, 그 외 `[-180, 180)` 정규화 값
 */
export const normalizeImageRotation = (value: number | undefined): number | undefined => {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  const norm = normalizeRotationDeg(value);
  return norm !== 0 ? norm : undefined;
};

/**
 * S 공간 사각형(AbsRect)의 4 모서리를 P 공간 좌표로 변환한다.
 *
 * 쿼드의 규약(§3.1): 반환 순서는 `[좌상, 우상, 우하, 좌하]` — 로컬 rect의
 * `(0,0)→(w,0)→(w,h)→(0,h)` 대응. 외부 소비자 재구성 공식
 * `p_page = origin + R(θ)·p_local`과 동치인 4점 집합이다.
 *
 * @param t - S→P 변환
 * @param rect - S 공간 사각형 (mm)
 * @returns 4 모서리 P 좌표 (좌상/우상/우하/좌하 순서)
 *
 * @example
 * ```ts
 * const corners = rectCornersTransform(translationTransform(10, 0), {
 *   absLeft: 0, absTop: 0, absWidth: 50, absHeight: 20,
 * });
 * // → [{x:10,y:0}, {x:60,y:0}, {x:60,y:20}, {x:10,y:20}]
 * ```
 */
export function rectCornersTransform(t: AbsTransform, rect: AbsRect): [
  AbsTransformPoint, AbsTransformPoint, AbsTransformPoint, AbsTransformPoint,
] {
  const { absLeft, absTop, absWidth, absHeight } = rect;
  return [
    applyTransform(t, absLeft, absTop),
    applyTransform(t, absLeft + absWidth, absTop),
    applyTransform(t, absLeft + absWidth, absTop + absHeight),
    applyTransform(t, absLeft, absTop + absHeight),
  ];
}

/**
 * 볼록 쿼드와 수평 밴드의 교차 x-구간을 산출한다 (오버랩 스캔라인, §4.1).
 *
 * 볼록성 보장에 의해 교차 영역의 x-범위는 단일 구간 `[minX, maxX]`다 —
 * 쿼드 4정점 중 밴드(y ∈ [bandTop, bandBottom]) 내부의 정점과
 * 쿼드 에지-밴드 경계 교차점을 모아 산출한다. 볼록성에 의해 이 4점 중
 * 극단값이 곧 구간이므로 O(4)이다 (Sutherland-Hodgman 불필요).
 *
 * @param corners - 볼록 쿼드 4점 (P 공간 mm)
 * @param bandTop - 라인 밴드 상단 Y (mm)
 * @param bandBottom - 라인 밴드 하단 Y (mm)
 * @returns 교차 x-구간. 밴드와 교차하지 않으면 null
 * @throws 없음
 *
 * @example
 * ```ts
 * // 45° 기울인 정사각형이 라인 밴드와 교차하는 x-구간:
 * quadScanlineBand(corners, 10, 14.8); // → { minX, maxX } | null
 * ```
 */
export function quadScanlineBand(
  corners: readonly AbsTransformPoint[],
  bandTop: number,
  bandBottom: number,
): { minX: number; maxX: number } | null {
  if (!(bandBottom > bandTop)) return null;

  const inBand = (y: number): boolean => y > bandTop && y < bandBottom;
  const xs: number[] = [];

  // 1. 밴드 내부에 있는 쿼드 정점의 x
  for (const c of corners) {
    if (inBand(c.y)) xs.push(c.x);
  }

  // 2. 쿼드 에지와 밴드 상/하 경계의 교차점 X
  const n = corners.length;
  for (let i = 0; i < n; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % n];
    for (const bandY of [bandTop, bandBottom]) {
      const dy = b.y - a.y;
      if (Math.abs(dy) < 1e-12) continue;
      const t = (bandY - a.y) / (b.y - a.y);
      if (t > 0 && t < 1) {
        xs.push(a.x + t * (b.x - a.x));
      }
    }
  }

  if (xs.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  for (const x of xs) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
  }
  return { minX, maxX };
}

/**
 * 점이 볼록 쿼드 내부(경계 포함)에 있는지 판정한다 — cover 테스트의 단일 소스.
 *
 * 쿼드가 시계/반시계 방향 어느 쪽이든 동작하도록 모든 교차 곱이 동일 부호인지로
 * 판정한다 (point-in-convex-polygon, §4.3 cover 판정).
 *
 * @param quad - 볼록 쿼드 4점 (순서 유지)
 * @param px - 점 X (mm)
 * @param py - 점 Y (mm)
 * @returns 내부(또는 경계)면 true
 * @throws 없음
 *
 * @example
 * ```ts
 * pointInConvexQuad(corners, rectCornersTransform(t, lineRect)[0].x, ...);
 * ```
 */
export function pointInConvexQuad(
  corners: readonly AbsTransformPoint[],
  px: number,
  py: number,
): boolean {
  const n = corners.length;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % n];
    const cross = (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x);
    if (Math.abs(cross) < 1e-12) continue; // 경계 위 — 동일 취급
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/**
 * 변환된 사각형(쿼드)의 축정렬 경계 상자(AABB)를 계산한다.
 *
 * 오버랩 페어 선택(§4.3)에서 스켈레톤 absRect AABB는 회전 시 **과소 포함**
 * (회피 누락)이므로, 쿼드 AABB를 대신 사용한다. 과대 포함만 유발하는 안전한
 * 근사다. `checkTextWrapMm(AbsRect)` 시그니처 호환을 위해 AbsRect로 반환한다.
 *
 * @param t - S→P 변환
 * @param rect - S 공간 사각형
 * @returns P 공간에서의 쿼드 AABB
 *
 * @example
 * ```ts
 * // 45° 회전된 100×100 프레임의 AABB는 ~141.4×141.4로 부풀어야 한다:
 * rotatedAabb(rotationAboutCenterTransform(45, 50, 50),
 *   { absLeft: 0, absTop: 0, absWidth: 100, absHeight: 100 });
 * ```
 */
export function rotatedAabb(t: AbsTransform, rect: AbsRect): AbsRect {
  const corners = rectCornersTransform(t, rect);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of corners) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { absLeft: minX, absTop: minY, absWidth: maxX - minX, absHeight: maxY - minY };
}

/**
 * 두 변환이 필드 단위로 동일한지 비교한다 (exact 비교 — NaN 없음 전제).
 *
 * `TextFrameEngine.set data` 재주입 게이트의 참조 비교 보완용 — 엔진이
 * `absTransform`을 매번 새 객체로 주입해도 값이 같으면 캐시 소각을 생략한다
 * (`styleShallowEqual`과 동일 역할, 변환 전용).
 *
 * @param a - 비교 대상 A (undefined 허용)
 * @param b - 비교 대상 B (undefined 허용)
 * @returns 모든 필드가 동일하면 true
 * @throws 없음
 *
 * @example
 * ```ts
 * transformShallowEqual(identityTransform(), { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }); // true
 * transformShallowEqual(undefined, identityTransform());                              // false
 * ```
 */
export function transformShallowEqual(
  a: AbsTransform | undefined,
  b: AbsTransform | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return a.a === b.a && a.b === b.b && a.c === b.c
    && a.d === b.d && a.e === b.e && a.f === b.f;
}

/** 리사이즈 핸들 방향 식별자 (8방향). */
export type AnchorHandle = 'top' | 'bottom' | 'left' | 'right' | 'nw' | 'ne' | 'sw' | 'se';

/**
 * 시각 앵커 보정 (docs/EDITING_LAYOUT.md § 9.1.3) — absolute 리사이즈에서
 * 반대편 핸들의 화면(P 공간) 위치를 고정하기 위한 원점(left/top) 재산출의
 * 엔진 단일 소스.
 *
 * 수식 (§4-2): 프레임 로컬 점 q의 부모-로컬 화면 위치
 * `A(q, C) = (left,top) + C + R(θ)·(q − C)` (C = (W/2, H/2)). 고정점 q_fix의
 * P 위치 보존 ⟺ `Δleft = B.x(q0,W0,H0) − B.x(q1,W1,H1)`, 여기서
 * `B(q,W,H) = (W/2,H/2) + R(θ)·(q − (W/2,H/2))` — `rotationAboutCenterTransform`
 * 를 중심 (W/2,H/2)에 적용한 점과 동치이므로 그 엔진 함수로만 계산한다
 * (cos/sin inline 재구현 금지 — 단일 소스).
 *
 * @param handle - 리사이즈 핸들 (고정점 q0/q1 결정)
 * @param degrees - 프레임 자기 회전 각도 (도)
 * @param sWidth - 옛 width (선언 공간)
 * @param sHeight - 옛 height
 * @param sLeft - 옛 left
 * @param sTop - 옛 top
 * @param width - 새 width
 * @param height - 새 height
 * @returns 보정된 `{ left, top }`. θ=0이면 `{ sLeft, sTop }` 그대로 (RC-3 byte-identity)
 * @throws 없음
 *
 * @example
 * ```ts
 * // θ=90°, right 핸들, W 100→120: Δleft = (100−120)/2 = −10, Δtop = (120−100)/2 = +10
 * anchorDelta('right', 90, 100, 50, 0, 0, 120, 50);
 * // → { left: -10, top: 10 }  (부호는 CSS 시계방향 R(θ) 관례 고정 — §4-2 worked example)
 * ```
 */
export function anchorDelta(
  handle: AnchorHandle,
  degrees: number,
  sWidth: number,
  sHeight: number,
  sLeft: number,
  sTop: number,
  width: number,
  height: number,
): { left: number; top: number } {
  if (degrees === 0) return { left: sLeft, top: sTop };

  // q_fix 표 (§4-2): 핸들별 고정점 — 옛 rect 로컬 q0, 새 rect 로컬 q1.
  let q0x: number;
  let q0y: number;
  let q1x: number;
  let q1y: number;
  switch (handle) {
    case 'right':
    case 'bottom':
    case 'se':
      q0x = 0; q0y = 0; q1x = 0; q1y = 0;
      break;
    case 'left':
    case 'sw':
      q0x = sWidth; q0y = 0; q1x = width; q1y = 0;
      break;
    case 'top':
    case 'ne':
      q0x = 0; q0y = sHeight; q1x = 0; q1y = height;
      break;
    case 'nw':
      q0x = sWidth; q0y = sHeight; q1x = width; q1y = height;
      break;
  }

  const b0 = applyTransform(rotationAboutCenterTransform(degrees, sWidth / 2, sHeight / 2), q0x, q0y);
  const b1 = applyTransform(rotationAboutCenterTransform(degrees, width / 2, height / 2), q1x, q1y);

  return { left: sLeft + b0.x - b1.x, top: sTop + b0.y - b1.y };
}

/**
 * 이미지 콘텐츠 반전(`flipX`/`flipY`)과 개별 회전(`rotationDeg`)을 `displayRect` 중심
 * 기준으로 합성하는 2×3 아핀 변환을 생성한다.
 *
 * 변환 순서: `Translate(cx, cy) ∘ R(θ) ∘ Scale(sx, sy) ∘ Translate(-cx, -cy)`
 * (이미지 로컬 반전 후 회전 — CSS `rotate(θ) scale(sx, sy)` 및 PDF CTM과 동일 규약).
 * `sx, sy ∈ {-1, +1}`이므로 선형부는 항상 직교(`M⁻¹ = Mᵀ`)하며 `inverseTransform`이
 * 정확히 성립한다.
 *
 * @param displayRect - 이미지 기준 표시 영역 (mm)
 * @param flipX - 좌우 반전 여부
 * @param flipY - 상하 반전 여부
 * @param rotationDeg - 이미지 개별 회전 각도 (도, 화면 y-down 시계 방향 +)
 * @returns S 공간 아핀 변환. 무변환이면 `identityTransform()`
 */
export function buildImageContentTransform(
  displayRect: AbsRect,
  flipX?: boolean,
  flipY?: boolean,
  rotationDeg?: number,
): AbsTransform {
  const sx = flipX === true ? -1 : 1;
  const sy = flipY === true ? -1 : 1;
  const deg = rotationDeg !== undefined && Number.isFinite(rotationDeg) ? rotationDeg : 0;
  const hasRot = Math.abs(deg) > 1e-9;

  if (sx === 1 && sy === 1 && !hasRot) {
    return identityTransform();
  }

  const cx = displayRect.absLeft + displayRect.absWidth / 2;
  const cy = displayRect.absTop + displayRect.absHeight / 2;
  const rad = degToRad(deg);
  const cos = hasRot ? Math.cos(rad) : 1;
  const sin = hasRot ? Math.sin(rad) : 0;

  const a = sx * cos;
  const b = sx * sin;
  const c = -sy * sin;
  const d = sy * cos;

  return {
    a,
    b,
    c,
    d,
    e: cx - (a * cx + c * cy),
    f: cy - (b * cx + d * cy),
  };
}

/**
 * 볼록 다각형을 축 정렬 사각형(`rect`)으로 클리핑한다 (Sutherland-Hodgman).
 *
 * 회전된 이미지의 `displayRect` 쿼드를 소유 프레임의 `contentAbsRect`로
 * 정직하게 잘라내어 보이는 실제 볼록 다각형을 산출할 때 사용한다.
 *
 * @param poly - 볼록 다각형 정점 배열 (mm)
 * @param rect - 클리핑 경계 사각형 (mm)
 * @returns 클리핑된 볼록 다각형 정점 배열 (교차 없으면 빈 배열)
 */
export function clipConvexPolygonToRect(
  poly: readonly AbsTransformPoint[],
  rect: AbsRect,
): AbsTransformPoint[] {
  if (poly.length === 0 || rect.absWidth <= 0 || rect.absHeight <= 0) return [];

  const minX = rect.absLeft;
  const maxX = rect.absLeft + rect.absWidth;
  const minY = rect.absTop;
  const maxY = rect.absTop + rect.absHeight;

  const clipEdge = (
    input: readonly AbsTransformPoint[],
    inside: (p: AbsTransformPoint) => boolean,
    intersect: (a: AbsTransformPoint, b: AbsTransformPoint) => AbsTransformPoint,
  ): AbsTransformPoint[] => {
    if (input.length === 0) return [];
    const output: AbsTransformPoint[] = [];
    for (let i = 0; i < input.length; i++) {
      const curr = input[i];
      const prev = input[(i + input.length - 1) % input.length];
      const currIn = inside(curr);
      const prevIn = inside(prev);
      if (currIn) {
        if (!prevIn) output.push(intersect(prev, curr));
        output.push(curr);
      } else if (prevIn) {
        output.push(intersect(prev, curr));
      }
    }
    return output;
  };

  let res = clipEdge(
    poly,
    (p) => p.x >= minX,
    (a, b) => {
      const t = (minX - a.x) / (b.x - a.x);
      return { x: minX, y: a.y + t * (b.y - a.y) };
    },
  );
  res = clipEdge(
    res,
    (p) => p.x <= maxX,
    (a, b) => {
      const t = (maxX - a.x) / (b.x - a.x);
      return { x: maxX, y: a.y + t * (b.y - a.y) };
    },
  );
  res = clipEdge(
    res,
    (p) => p.y >= minY,
    (a, b) => {
      const t = (minY - a.y) / (b.y - a.y);
      return { x: a.x + t * (b.x - a.x), y: minY };
    },
  );
  res = clipEdge(
    res,
    (p) => p.y <= maxY,
    (a, b) => {
      const t = (maxY - a.y) / (b.y - a.y);
      return { x: a.x + t * (b.x - a.x), y: maxY };
    },
  );
  return res;
}

/** print 회전 각도 0 판정 허용 오차 (deg) — `rotationFieldOf` omit-when-zero 게이트. */
const ROTATION_EPSILON_DEG = 1e-9;

/** print 스냅샷 직사각형 (mm). `transformPrintRect`의 반환 타입. */
export type PrintRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/**
 * 로컬 rect 원점에 소유 프레임의 S→P 아핀을 적용한 print rect를 만든다.
 *
 * `printRectOf`/`printCharRectOf`(paragraph-print)의 중복 구현을 통합한 SSOT다.
 * 계약 (docs/ENGINE.md § 13.3): 회전이 있으면 원점만 `T·(x,y)`로 전환하고
 * 크기(`width`/`height`)는 로컬 유지한다. **병진 전용**(`isTranslationOnly`)은
 * 변환을 생략해 기존 원점을 그대로 반환한다 (byte-identical — 회전 없음 경로).
 *
 * ⚠️ 180°(선형부 `−I`)는 병진 전용이 아니므로 원점에 반전이 적용된다.
 *
 * @param x - 로컬 원점 X (mm)
 * @param y - 로컬 원점 Y (mm)
 * @param width - 로컬 너비 (mm)
 * @param height - 로컬 높이 (mm)
 * @param transform - 소유 프레임 아핀 (undefined = 회전 없음)
 * @returns print rect (원점만 변환, 크기 유지)
 * @throws 없음
 *
 * @example
 * ```ts
 * // 회전 30° 프레임의 로컬 원점 (10, 20)은 최종 공전 위치로 전환된다:
 * transformPrintRect(10, 20, 50, 30, frame.absTransform);
 * // 병진 전용/undefined는 원점 그대로:
 * transformPrintRect(10, 20, 50, 30, undefined); // → { x: 10, y: 20, width: 50, height: 30 }
 * ```
 */
export function transformPrintRect(
  x: number,
  y: number,
  width: number,
  height: number,
  transform: AbsTransform | undefined,
): PrintRect {
  if (!transform || isTranslationOnly(transform)) {
    return { x, y, width, height };
  }
  const p = applyTransform(transform, x, y);
  return { x: p.x, y: p.y, width, height };
}

/**
 * 유효 회전 각도가 0(ε 이내)이면 `undefined`를 반환한다 (omit-when-zero 규약 —
 * print 스냅샷 byte-identity의 뼈대, docs/ENGINE.md § 13.6).
 *
 * 180°(선형부 `−I`)는 회전이므로 생략하지 않고 `180`을 반환한다
 * (`effectiveRotationDeg`는 `[-180, 180)` 정규화로 `−180`을 반환하므로
 * P75 계약 "180° must return 180"에 맞게 `+180`으로 정규화한다).
 *
 * @param transform - 소유 프레임 아핀 (undefined 허용)
 * @returns 유효 각도 (도, 180°는 +180) 또는 undefined (회전 없음)
 * @throws 없음
 *
 * @example
 * ```ts
 * rotationFieldOf(undefined);                                  // → undefined (필드 생략)
 * rotationFieldOf(rotationAboutCenterTransform(90, 0, 0));    // → 90
 * rotationFieldOf(rotationAboutCenterTransform(180, 50, 50)); // → 180
 * ```
 */
export function rotationFieldOf(transform: AbsTransform | undefined): number | undefined {
  if (!transform || isTranslationOnly(transform)) return undefined;
  const deg = effectiveRotationDeg(transform);
  if (Math.abs(deg) < ROTATION_EPSILON_DEG) return undefined;
  if (Math.abs(Math.abs(deg) - 180) <= ROTATION_EPSILON_DEG) return 180;
  return deg;
}

/** print 스냅샷 선분 (mm). `transformSegment`의 반환 타입. */
export type PrintSegment = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
};

/**
 * 두 끝점을 모두 소유 프레임의 S→P 아핀으로 변환한 선분을 만든다.
 *
 * 표 셀 대각선(`tl-br`/`tr-bl`)처럼 **시작점과 끝점을 모두 회전**해야 하는
 * 선분의 단일 소스다. 병진 전용(`isTranslationOnly`)은 변환을 생략해
 * 비회전 좌표를 그대로 반환한다 (byte-identical).
 *
 * @param x1 - 시작점 X (mm)
 * @param y1 - 시작점 Y (mm)
 * @param x2 - 끝점 X (mm)
 * @param y2 - 끝점 Y (mm)
 * @param transform - 소유 프레임 아핀 (undefined = 회전 없음)
 * @returns 양 끝점이 모두 변환된 선분
 * @throws 없음
 *
 * @example
 * ```ts
 * // 회전된 표 셀의 tl-br 대각선: (sx1,sy1) → (sx2,sy2)
 * transformSegment(sx1, sy1, sx2, sy2, tableTransform);
 * ```
 */
export function transformSegment(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  transform: AbsTransform | undefined,
): PrintSegment {
  if (!transform || isTranslationOnly(transform)) {
    return { x1, y1, x2, y2 };
  }
  const p1 = applyTransform(transform, x1, y1);
  const p2 = applyTransform(transform, x2, y2);
  return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
}

/**
 * 소유 프레임 클립 rect와 아이템 clipRect를 교차시킨다 (오버셋 클리핑).
 *
 * `table-engine.ts` 오버셋 클리핑 로직을 분리한 SSOT다. 회전이 없으면 AABB 교차,
 * 회전이 있으면 아이템 clipRect를 프레임 로컬 좌표로 역변환해 교차한 뒤 다시
 * 페이지 좌표로 복원한다 (기존 수식 1:1 보존).
 *
 * @param itemClipRect - 아이템 클립 rect (페이지 공간 원점 + 크기)
 * @param frameClipRect - 프레임 클립 rect (페이지 공간 원점 + 로컬 크기)
 * @param rotation - 프레임 유효 회전 각도 (도, undefined = 회전 없음)
 * @returns 교차된 clip rect
 * @throws 없음
 *
 * @example
 * ```ts
 * intersectRotatedClipRect({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 100, height: 100 }, undefined);
 * ```
 */
export function intersectRotatedClipRect(
  itemClipRect: PrintRect,
  frameClipRect: PrintRect,
  rotation: number | undefined,
  itemRotation?: number | undefined,
): PrintRect {
  if (
    !Number.isFinite(itemClipRect.x) ||
    !Number.isFinite(itemClipRect.y) ||
    !Number.isFinite(itemClipRect.width) ||
    !Number.isFinite(itemClipRect.height) ||
    !Number.isFinite(frameClipRect.x) ||
    !Number.isFinite(frameClipRect.y) ||
    !Number.isFinite(frameClipRect.width) ||
    !Number.isFinite(frameClipRect.height) ||
    (rotation !== undefined && !Number.isFinite(rotation)) ||
    (itemRotation !== undefined && !Number.isFinite(itemRotation))
  ) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const itemW = Math.max(0, itemClipRect.width);
  const itemH = Math.max(0, itemClipRect.height);
  const frameW = Math.max(0, frameClipRect.width);
  const frameH = Math.max(0, frameClipRect.height);
  const hasRotation = rotation !== undefined && Math.abs(rotation) >= 1e-9;
  const effItemRot = itemRotation ?? rotation ?? 0;
  const effFrameRot = rotation ?? 0;
  const hasRelativeRotation = itemRotation !== undefined && Math.abs(effItemRot - effFrameRot) >= 1e-9;

  if (!hasRotation && !hasRelativeRotation) {
    const x1 = Math.max(itemClipRect.x, frameClipRect.x);
    const y1 = Math.max(itemClipRect.y, frameClipRect.y);
    const x2 = Math.min(itemClipRect.x + itemW, frameClipRect.x + frameW);
    const y2 = Math.min(itemClipRect.y + itemH, frameClipRect.y + frameH);
    return { x: x1, y: y1, width: Math.max(0, x2 - x1), height: Math.max(0, y2 - y1) };
  }
  const frameRad = degToRad(effFrameRot);
  const cosA = Math.cos(frameRad);
  const sinA = Math.sin(frameRad);

  let localX1: number;
  let localY1: number;
  let localX2: number;
  let localY2: number;

  if (hasRelativeRotation) {
    const itemRad = degToRad(effItemRot);
    const cosI = Math.cos(itemRad);
    const sinI = Math.sin(itemRad);
    const corners: Array<[number, number]> = [
      [itemClipRect.x, itemClipRect.y],
      [itemClipRect.x + itemW * cosI, itemClipRect.y + itemW * sinI],
      [itemClipRect.x - itemH * sinI, itemClipRect.y + itemH * cosI],
      [itemClipRect.x + itemW * cosI - itemH * sinI, itemClipRect.y + itemW * sinI + itemH * cosI],
    ];
    localX1 = Number.POSITIVE_INFINITY;
    localY1 = Number.POSITIVE_INFINITY;
    localX2 = Number.NEGATIVE_INFINITY;
    localY2 = Number.NEGATIVE_INFINITY;
    for (const [cx, cy] of corners) {
      const dx = cx - frameClipRect.x;
      const dy = cy - frameClipRect.y;
      const lx = dx * cosA + dy * sinA;
      const ly = -dx * sinA + dy * cosA;
      if (lx < localX1) localX1 = lx;
      if (ly < localY1) localY1 = ly;
      if (lx > localX2) localX2 = lx;
      if (ly > localY2) localY2 = ly;
    }
  } else {
    const dx = itemClipRect.x - frameClipRect.x;
    const dy = itemClipRect.y - frameClipRect.y;
    localX1 = dx * cosA + dy * sinA;
    localY1 = -dx * sinA + dy * cosA;
    localX2 = localX1 + itemW;
    localY2 = localY1 + itemH;
  }

  const ix1 = Math.max(localX1, 0);
  const iy1 = Math.max(localY1, 0);
  const ix2 = Math.min(localX2, frameW);
  const iy2 = Math.min(localY2, frameH);
  return {
    x: frameClipRect.x + ix1 * cosA - iy1 * sinA,
    y: frameClipRect.y + ix1 * sinA + iy1 * cosA,
    width: Math.max(0, ix2 - ix1),
    height: Math.max(0, iy2 - iy1),
  };
}