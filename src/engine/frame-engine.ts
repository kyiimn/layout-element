/**
 * Node.js 호환 프레임 레이아웃 계산 엔진.
 *
 * 기존 `LayoutFrameElement`에서 수치 계산 로직을 추출한 순수 엔진.
 * - `relLeft`/`relTop`/`absLeft`/`absTop`/`absWidth`/`absHeight` 계산
 * - `overlayElements` (형제 프레임 중 z-index 높고 교차하는 요소)
 * - `contentType`/`contentElement` (자식 트리에서 실제 콘텐츠 식별)
 * - DOM 트리 대신 엔진 트리(부모/자식 엔진 참조) 사용
 * - 부모 엔진 객체를 직접 참조하여 실시간으로 부모 상태 반영
 *
 * @file src/engine/frame-engine.ts
 */

import type { FrameData, FramePosition, FrameRole, FrameBorderStyle, FrameBorderRadius, FrameShape, FrameLineStyle, ResolvedLineStyle, ResolvedCornerRadii, TextFrameData, ImageData, TableData, InheritStyle, NamedStyles, ParagraphStyle, TextStyle, TextData, PageVariableContext, PrimaryFlowKind } from "@/types";
import type { AbsRect, FrameContentType, EngineResources, GridCalculatorEngineOptions } from "./types";
import type { PrintPostData } from "@/types";
import { isPositiveFiniteNumber, maxPositiveFiniteMm, resolveOptionalPrintPaint } from "./color-resolver";
import { safeDeleteOwnProp } from "./spot-color/safe-record";
import { clampOpacityUnit } from "./tint";
import { createDirtyError, createNoParentError, removeFrameDataFromChildren } from "./types";
import { GridCalculatorEngine } from "./grid-calculator-engine";
import { ImageEngine } from "./image-engine";
import type { RgbaData } from "./image-engine";
import { TextFrameEngine, columnRulesEqual } from "./text-frame-engine";
import { TableEngine, TableCellEngine } from "./table-engine";
import { checkTextWrapMm } from "./overlap-engine";
import {
  flipBorderRadius,
  hasNonZeroCornerRadius,
  normalizeBorderRadius,
  resolveContentCornerRadii,
  resolveEffectiveCornerRadii,
} from "./corner-radius";
import { normalizeFrameShape } from "./ellipse-geometry";
import { normalizeOptionalTint } from "./tint";
import { normalizePlacedSpotInks } from "./document-normalize";
import { normalizeLineStyle, resolveLineStyle } from "./line-geometry";
import { filterOverlayCandidates, type LockupOrderKey } from "./overlay-filter";
import type { FrameEngineParent } from "./types";
import { PageEngine, generateEngineId } from "./page-engine";
import { DEFAULT_BORDER_STYLE, Z_INDEX_ROLE_AD, Z_INDEX_ROLE_HEADER, Z_INDEX_MASTER_OVERLAY_BASE, Z_INDEX_MASTER_OVERLAY_MAX } from "@/constants";
import { valueEqual } from "@/utils/value-equal";
import { isNodeJs, decodeBase64ImageToRgbaSync } from "./image-decoder";
import { foldNamedStyle, inheritStyleFieldsEqual, areStructuredValuesEqual } from "./style-resolver";
import {
  composeTransform,
  rotationAboutCenterTransform,
  applyTransform,
  rotatedAabb,
  type AbsTransform,
} from "./affine-transform";
import { isPrintRotated, resolvePrintRotationField } from "./print-geometry";

/** 걸침 렌더 오버라이드 — 소유 면 기준 해석 기하(§9.1, rev 7 연속 공간). */
export type CrossPageSpanOverride = {
  renderRect: import("./cross-page-geometry").CrossPageRect;
  spanWidthMm: number;
  spanHeightMm: number;
  /**
   * 정적 스팬 총단수(선언 기준) — 연속 공간 그리드의 균등 단 수이자 속성
   * 패널 단수 표시 소스(B-26). absolute·rotated는 미정의(1단/선언 슬라이스).
   */
  totalColumns?: number;
  /**
   * 스팬 소유 면 0-based pageIndex — 걸침 전환 제스처 중 논리 소유 면 판정용.
   *
   * 걸침 프레임은 제스처 중 물리적으로는 원래 면의 `childFrameEngines`에 남지만,
   * 좌측 걸침 전환 시 논리 소유 면이 바뀐다. foreign overlay 쌍 열거(B-42 보완)가
   * 이 논리 소유 면을 단일 소스로 소비하도록 명시적으로 보존한다.
   */
  ownerPageIndex?: number;
};

/**
 * 프레임 레이아웃과 좌표를 계산하는 순수 엔진.
 *
 * 부모 엔진 객체를 직접 참조하여 실시간으로 부모의 absRect/gridCalculator를 읽는다.
 * 반전/데이터 변경 시 부모의 상태가 변경되어도 자동으로 반영된다.
 *
 * @example
 * const frameEngine = FrameEngine.create(
 *   { type: 'frame', left: 0, top: 0, width: 3, height: 10, position: 'static' },
 *   documentEngine,
 * );
 * frameEngine.absRect;  // { absLeft: 0, absTop: 0, absWidth: 120, absHeight: 48 }
 */
export class FrameEngine {
  private _data: FrameData;
  private _parent: FrameEngineParent;
  private _childEngines: (FrameEngine | ImageEngine | TextFrameEngine | TableEngine)[] = [];
  private _gridCalculator: GridCalculatorEngine | null = null;

  /** 걸침 렌더 오버라이드 — `DocumentEngine._resolveCrossPage`만 주입/소거한다. */
  private _crossPageSpan: CrossPageSpanOverride | null = null;

  /**
   * 비걸침 크로스페이지 이동 드래그의 "착지 크기" 전용 임시 오버라이드.
   *
   * 스팬 오버라이드(`_crossPageSpan`)와 달리 **크기(폭/높이)만** 재해석한다 —
   * `absWidth`/`absHeight`/`activeSpanGridOptions`/그리드 계산·콘텐츠 재래핑이
   * 이 값을 소비하지만, `absLeft`/`absTop`(위치)·`crossPageSpan` getter(라우팅)·
   * `overlayElements`(스팬 reverse)·`absTransformS`는 소비하지 않는다. 따라서
   * 비걸침 프레임에 일시 적용해도 `engine.crossPageSpan`이 null로 유지되어
   * `_applyReparentDragMove`의 스팬/비스팬 라우팅이 뒤집히지 않는다(모드 플립 방지).
   *
   * 단 너비가 다른 페이지로 static 프레임을 이동할 때 착지 폭(목표 단 피치)이
   * 선언 폭과 달라, 이 오버라이드가 드래그 중 내부 콘텐츠 재래핑과 transient
   * 오버랩 폭(`_applyCrossPageOverlays`가 `engine.absWidth`를 읽음)을 목표 기하로
   * 동기화한다. `_crossPageSpan`과 상호 배타적이며(스팬 프레임은 이 경로에
   * 진입하지 않음) 커밋/ESC 전에 반드시 null로 해제된다.
   */
  private _transientSizeOverride: CrossPageSpanOverride | null = null;
  private _autoHeightOverride: number | null = null;

  /** 소유 면 전환 스팬의 논리 소유 면 foreign overlay (B-43 — overlayElements 소비용). null이면 정방향(물리 부모 기준). */
  private _spanForeignOverlays: FrameEngine[] | null = null;

  /**
   * 크로스페이지 드래그 중 이 프레임이 소비자(consumer)일 때 사용할 오버랩 후보 뷰.
   *
   * 드래그 프레임 자신의 오버랩 판정은 물리 부모(A면)의 형제/foreign을 소비하면
   * 안 되고, 타깃 페이지(B면)의 형제/foreign을 소스 페이지(A) 로컬로 병진한 뷰를
   * 소비해야 한다. `null`이면 정상 소비(물리 부모 형제/foreign), non-null이면 이
   * 목록만 소비한다. (`TransientOverlay`를 `FrameEngine`으로 캐스팅해 보관한다.)
   *
   * `_spanForeignOverlays`(B-43)와 달리 **소스 면의 형제/foreign 전체를 대체**하는
   * 소비자 채널이며, 드래그 종료/취소/드롭 시 `clearTransientConsumerOverlays()`로
   * 반드시 해제된다. 저장 데이터(`extractData`)에 유출되지 않는 파생 상태다.
   */
  private _transientConsumerOverlays: FrameEngine[] | null = null;

  /** 선언 단 의도 메모(§9.5) — 스팬 중 추출 시 복원해 composite 유입을 막는다. */
  private _declaredTextGeometry: { column?: number | number[]; gap?: number | number[] } | null = null;

  /** 엔진 트리 구축 시 필요한 리소스. layout() 호출 시 주입된다. */
  private _resources: EngineResources | null = null;

  /** 문서 기본 스타일 (GC 옵션 및 inheritStyle 계산용). layout() 호출 시 주입된다. */
  private _docStyle: { paragraphStyle: ParagraphStyle; textStyle: TextStyle; styles?: NamedStyles } | null = null;

  /** 명명 스타일 레지스트리 (`DocumentData.styles`) — docStyle 주입 경로로 전파된 값. */
  private get _namedStyles(): readonly NamedStyles[number][] | undefined {
    return this._docStyle?.styles;
  }

  private _childrenData: FrameData[] | TextFrameData | TextData | ImageData | TableData | undefined;

  /** Generation counter — incremented on data/parent/gridCalculator change. */
  private _generation: number = 0;

  /**
   * 개별 setter로 pending 변경이 있는지 추적.
   * `true`면 `extractData`/`printPostData` 조회 시 예외 발생.
   * `data` 세터(전체 교체) 또는 `layout()` 호출 시 `false`로 해제.
   */
  private _dirty: boolean = false;

  /** 성능 캐시: absRect. parent generation 및 자신의 generation mismatch 시 무효화. */
  private _absRectCache: AbsRect | null = null;
  private _absRectParentGen: number = -1;
  private _absRectSelfGen: number = -1;

  /**
   * 성능 캐시: absTransform (프레임-로컬→P 아핀, docs/ENGINE.md § 13 §2).
   * absRect와 동일한 generation 키 무효화에 더해, 부모 absTransform **참조
   * 변화**도 무효화 키로 감시한다 — TableCellEngine은 소유 프레임의 회전을
   * 자기 generation에 반영하지 않으므로(위임), 조상 회전 변경은 부모의
   * absTransform 참조 교체로만 감지 가능하다.
   */
  private _absTransformCache: AbsTransform | null = null;
  private _absTransformParentGen: number = -1;
  private _absTransformSelfGen: number = -1;
  private _absTransformParentRef: AbsTransform | null = null;

  /**
   * 성능 캐시: absTransformS (S 지면 절대→P 아핀 — absTransform의 승격
   * 뷰, docs/ENGINE.md § 13.2 소비자 계약). 캐시 무효화는 absTransform
   * 캐시와 동일 키(own/parent gen + 부모 참조) + 자신의 absRect 참조.
   */
  private _absTransformSCache: AbsTransform | null = null;
  private _absTransformSSelfGen: number = -1;
  private _absTransformSRectRef: AbsRect | null = null;
  private _absTransformSBaseRef: AbsTransform | null = null;

  /**
   * 성능 캐시: overlayElements.
   * 자기 generation, 부모 generation, 형제 프레임 generation 합계, 부모 overlayElements 배열 참조 기반 무효화.
   * 형제 generation 합계는 O(N)이지만 overlayElements 자체가 O(N)이므로
   * 캐시 히트 시 checkTextWrapMm × 형제 수 + filter × 3회를 스킵하여 이득.
   * 부모 overlayElements 배열 참조로 부모의 overlay 재계산(형제 추가 등)도 감지.
   */
  private _overlayElementsCache: FrameEngine[] | null = null;
  private _overlaySelfGen: number = -1;
  private _overlayParentGen: number = -1;
  private _overlaySiblingGenSum: number = -1;
  private _overlayForeignGenSum: number = -1;
  private _overlayParentOverlayRef: FrameEngine[] | null = null;

  /**
   * 성능 캐시: lockupOrderKey (오버랩 z 동률 tie-break 키).
   *
   * `filterOverlayCandidates`가 후보마다 키를 읽으므로, 형제 배열에서 `indexOf`를
   * 매번 수행하면 소비자 평가당 O(N²)가 된다. 자기 generation + 부모 generation +
   * **위치 검증**(`siblings[cachedOrder] === this`)으로 캐시한다.
   *
   * 부모 `FrameEngine`의 `childFrameEngines`는 접근마다 새 배열을 반환하므로 배열
   * 참조를 캐시 키로 쓸 수 없다 — 위치 검증이 재배열(children 순서 변경)을 O(1)로
   * 감지한다. `_lockupKeyCache === undefined`는 미계산, `null`은 계산 결과 없음.
   */
  private _lockupKeyCache: LockupOrderKey | null | undefined = undefined;
  private _lockupKeyOrder: number = -1;
  private _lockupKeySelfGen: number = -1;
  private _lockupKeyParentGen: number = -1;

  /**
   * 정적 팩토리 메서드. `new` 직접 사용 금지.
   *
   * @param data - 프레임 데이터
   * @param parent - 부모 엔진 (PageEngine | FrameEngine | TableCellEngine)
   * @returns FrameEngine 인스턴스
   */
  static create(data: FrameData, parent: FrameEngineParent): FrameEngine {
    return new this(data, parent);
  }

  /**
   * 프레임 전체 불투명도(`opacity`)를 정규화한다.
   * `undefined`, 비유한수, `>= 1`이면 `undefined`를 반환하고(omit-when-one), 그 외 `[0, 1)`로 클램프한다.
   */
  static normalizeOpacity(value: number | undefined): number | undefined {
    if (value === undefined || !Number.isFinite(value) || value >= 1 - 1e-9) return undefined;
    return Math.max(0, value);
  }

  /**
   * 부모 없이 프레임 엔진을 생성한다 (고아 엔진).
   *
   * `appendChildFrameEngine()`으로 부모에 연결하기 전에 `layout()`을 호출하면 예외가 발생한다.
   * 부모 연결 후 `layout()` 호출 시 좌표 계산이 수행된다.
   *
   * @param data - 프레임 데이터
   * @returns 부모가 없는 FrameEngine 인스턴스
   */
  static createOrphan(data: FrameData): FrameEngine {
    return new this(data, null as unknown as FrameEngineParent);
  }

  private constructor(data: FrameData, parent: FrameEngineParent) {
    const normalized = this._normalizeColorEffectFields(
      this._normalizeOpacityField(
        this._normalizeLineStyleField(
          this._normalizeShapeField(
            this._normalizeBorderRadiusField(this._normalizeRotation(data)),
          ),
        ),
      ),
    );
    if ('autoHeight' in normalized && normalized.autoHeight !== true) {
      const { autoHeight: _ah, ...rest } = normalized;
      this._data = rest;
    } else {
      this._data = normalized;
    }
    this._parent = parent;
  }

  /**
   * 프레임 데이터를 설정한다.
   *
   * 기하 필드(`left`/`top`/`width`/`height`/`position`), `zIndex`/`role`, 회전,
   * `crossPage`, `lockupId`가 변경된 경우에만 `_generation`을 증가시켜
   * `absRect`/`overlayElements`/`lockupOrderKey` 캐시를 무효화한다.
   *
   * `lockupId`는 기하를 바꾸지 않지만 lockup 내부 오버랩 회피의 판정 입력이므로
   * generation을 올린다(I7′ — `docs/ENGINE.md § 15.3`). create/disband는 모든
   * lockupId 변이 경로가 이 세터를 통과하므로 형제 캐시 전파까지 전경로 커버된다.
   * `_dirty`는 lockupId에 연결하지 않는다(개별 setter·pending 계약과 무관).
   *
   * @param d - 새 프레임 데이터
   */
  set data(d: FrameData) {
    const old = this._data;
    const cacheInvalidating =
      old.left !== d.left ||
      old.top !== d.top ||
      old.width !== d.width ||
      old.height !== d.height ||
      (old.position ?? 'static') !== (d.position ?? 'static') ||
      old.zIndex !== d.zIndex ||
      old.role !== d.role ||
      (old.rotation ?? 0) !== (d.rotation ?? 0) ||
      old.crossPage !== d.crossPage ||
      old.lockupId !== d.lockupId ||
      // 표시/숨김은 오버랩 회피 대상 여부를 바꾼다 — 형제 overlayElements 캐시
      // (형제 generation 합계 키)를 무효화해야 warp 해제가 즉시 반영된다 (V-4).
      (old.visible !== false) !== (d.visible !== false) ||
      // 모서리 둥글기는 형제 텍스트의 오버랩 회피 기하(현)를 바꾼다. 텍스트 재조판은
      // overlayHashKey의 `,cr:` 키로 즉시 반영되지만, 형제 overlayElements 캐시
      // (형제 generation 합계)와의 일관성·미래 방어를 위해 self generation도 무효화한다.
      !areStructuredValuesEqual(old.borderRadius, normalizeBorderRadius(d.borderRadius)) ||
      // shape(타원/선)은 borderRadius와 동일하게 형제 텍스트 회피 기하와 내부 텍스트 라인
      // 인셋을 바꾸므로 self generation 무효화가 필요하다 (동일 계약).
      (old.shape ?? 'rect') !== (d.shape ?? 'rect') ||
      !areStructuredValuesEqual(old.lineStyle, normalizeLineStyle(d.lineStyle));
    // omit-when-zero 규약 (docs/ENGINE.md § 13.6): 회전 0은 필드 소거로
    // 정규화한다 — `rotation: 0`이 data round-trip에 영구 고착되는 것을 방지.
    // `undefined` 주입도 소거한다 — `{ rotation: undefined }` 스프레드는
    // 키가 존재하게 만들어 (in 연산자 참) round-trip byte-identity가 깨진다.
    this._data = this._normalizeOptionalFields(d);
    if (cacheInvalidating) {
      this._generation++;
    }
  }

  /**
   * 선택 필드의 omit-when-undefined 규약을 적용한다.
   *
   * `rotation`은 0/undefined를 소거하고, `lockupId`는 undefined 키를 소거한다.
   * 키가 남으면 spread 기반 `extractData`가 `lockupId: undefined`를 방출해
   * lockup 미사용 문서의 byte-identity가 깨진다.
   *
   * `visible`은 **omit-when-true** 규약을 따른다 (docs/ENGINE.md §16, V-2) —
   * 기본값 `true`/`undefined`는 키를 방출하지 않아 기능 도입 전 문서의
   * 직렬화 결과가 byte 단위로 동일하다.
   *
   * `borderRadius`는 **omit-when-zero** 규약을 따른다 — 0/모서리 전부 0은
   * 키를 소거하고, 나머지는 정규화된 형태(스칼라 축약/양수 키만 포함 객체)로
   * 정규화한다 (`_normalizeBorderRadiusField`).
   *
   * @param d - 주입 프레임 데이터
   * @returns 선택 필드가 정규화된 프레임 데이터
   * @throws 없음
   */
  private _normalizeOptionalFields(d: FrameData): FrameData {
    const rotated = this._normalizeRotation(d);
    let normalized = rotated;
    if (rotated.visible !== false && 'visible' in rotated) {
      const { visible: _omitted, ...rest } = rotated;
      normalized = rest;
    }
    normalized = this._normalizeBorderRadiusField(normalized);
    normalized = this._normalizeShapeField(normalized);
    normalized = this._normalizeLineStyleField(normalized);
    normalized = this._normalizeOpacityField(normalized);
    normalized = this._normalizeColorEffectFields(normalized);
    if (normalized.autoHeight !== true && 'autoHeight' in normalized) {
      const { autoHeight: _omitted, ...rest } = normalized;
      normalized = rest;
    }
    if (normalized.lockupId !== undefined) return normalized;
    if (!('lockupId' in normalized)) return normalized;
    const rest = { ...normalized };
    delete rest.lockupId;
    return rest;
  }

  /** rotation이 0 또는 undefined인 경우 필드를 소거한다 (omit-when-zero 규약). */
  private _normalizeRotation(d: FrameData): FrameData {
    if (d.rotation === undefined) {
      const { rotation: _removed, ...rest } = d;
      return 'rotation' in d ? rest : d;
    }
    if (d.rotation === 0) return this._omitRotation(d);
    return d;
  }

  private _omitRotation(d: FrameData): FrameData {
    const { rotation: _removed, ...rest } = d;
    return rest;
  }

  /**
   * `borderRadius` 필드를 omit-when-zero 규약으로 정규화한다.
   *
   * `normalizeBorderRadius` 결과가 `undefined`(직각)면 키를 소거해
   * `extractData` round-trip이 `borderRadius: 0`을 영구 고착시키는 것을
   * 방지한다. 생성자와 `data` setter 양쪽에서 호출된다 — `FrameEngine.create`
   * 경로(생성자)도 `borderRadius: 0`이 저장 데이터에 유출되지 않아야 한다.
   *
   * @param d - 주입 프레임 데이터
   * @returns borderRadius가 정규화된 프레임 데이터
   * @throws 없음
   */
  private _normalizeBorderRadiusField(d: FrameData): FrameData {
    const normalizedRadius = normalizeBorderRadius(d.borderRadius);
    if (normalizedRadius === undefined) {
      if (!('borderRadius' in d)) return d;
      const { borderRadius: _omitted, ...rest } = d;
      return rest;
    }
    return { ...d, borderRadius: normalizedRadius };
  }

  /**
   * `shape` 필드를 omit-when-undefined 규약으로 정규화한다.
   *
   * `undefined`/`'rect'`는 키를 소거해 `extractData` round-trip이
   * `shape: 'rect'`를 영구 고착시키는 것을 방지한다. `'ellipse'`만 방출한다.
   *
   * @param d - 주입 프레임 데이터
   * @returns shape가 정규화된 프레임 데이터
   * @throws 없음
   */
  private _normalizeShapeField(d: FrameData): FrameData {
    const normalized = normalizeFrameShape(d.shape);
    if (normalized !== undefined) return d;
    if (!('shape' in d)) return d;
    const { shape: _omitted, ...rest } = d;
    return rest;
  }

  /**
   * `lineStyle` 필드를 omit-when-undefined 규약으로 정규화한다.
   * `shape !== 'line'`이거나 모든 필드가 기본값이면 키를 소거한다.
   */
  private _normalizeLineStyleField(d: FrameData): FrameData {
    if (d.shape !== 'line') {
      if (!('lineStyle' in d)) return d;
      const { lineStyle: _omitted, ...rest } = d;
      return rest;
    }
    const normalized = normalizeLineStyle(d.lineStyle);
    if (normalized === undefined) {
      if (!('lineStyle' in d)) return d;
      const { lineStyle: _omitted, ...rest } = d;
      return rest;
    }
    return { ...d, lineStyle: normalized };
  }

  /**
   * 배경/테두리 Tint·Overprint 필드를 omit-when-default 규약으로 정규화한다.
   * `tint === 100` 또는 비숫자는 소거하지만, `backgroundOverprint`와
   * `borderOverprint`의 명시적 boolean(녹아웃 `false` 포함)은 그대로 보존한다.
   */
  private _normalizeColorEffectFields(d: FrameData): FrameData {
    let changed = false;
    const out: Record<string, unknown> = { ...d };
    for (const key of ["backgroundTint", "borderTint"] as const) {
      if (!(key in out)) continue;
      const value = out[key];
      const normalized = normalizeOptionalTint(value);
      if (normalized === undefined) {
        safeDeleteOwnProp(out, key);
        changed = true;
      } else if (normalized !== value) {
        out[key] = normalized;
        changed = true;
      }
    }
    for (const key of ["backgroundOverprint", "borderOverprint"] as const) {
      if (key in out && typeof out[key] !== "boolean") {
        safeDeleteOwnProp(out, key);
        changed = true;
      }
    }
    return changed ? (out as FrameData) : d;
  }

  /**
   * `opacity` 필드를 omit-when-one 규약으로 정규화한다.
   * `undefined`, 비유한수, `>= 1`은 키를 소거한다.
   */
  private _normalizeOpacityField(d: FrameData): FrameData {
    const normalized = FrameEngine.normalizeOpacity(d.opacity);
    if (normalized === undefined) {
      if (!('opacity' in d)) return d;
      const { opacity: _omitted, ...rest } = d;
      return rest;
    }
    if (normalized === d.opacity) return d;
    return { ...d, opacity: normalized };
  }

  /** 현재 프레임 데이터 */
  get data(): FrameData {
    return this._data;
  }

  /** Generation counter (캐시 무효화 감지용) */
  get generation(): number {
    return this._generation;
  }

  /**
   * 형제 프레임의 `overlayElements` 캐시를 무효화한다.
   * 자식 엔진의 `textWrapMode` 변경 시 호출 —
   * `overlayElements`가 `textWrapMode`에 의존하지만
   * `textWrapMode` 변경은 `data` setter를 거치지 않으므로 명시적 무효화가 필요.
   */
  _invalidateOverlayCache(): void {
    this._generation++;
  }

  /** 런타임 투영된 마스터 프레임 여부 */
  get isMasterProjected(): boolean {
    return this._data._masterProjected === true;
  }

  /** 마스터 레이어 ('underlay' | 'overlay') */
  get masterLayer(): 'underlay' | 'overlay' {
    return this._data.masterLayer === 'overlay' ? 'overlay' : 'underlay';
  }

  /** 마스터 잠금 해제 허용 여부 (기본값 true) */
  get allowMasterOverride(): boolean {
    return this._data.allowMasterOverride !== false;
  }

  /** 기본 콘텐츠 흐름 지정 ('text' | 'image' | undefined) */
  get primaryFlow(): PrimaryFlowKind | undefined {
    return this._data.primaryFlow;
  }

  private _getPageVariableContext(): PageVariableContext | undefined {
    let p: FrameEngineParent | null = this._parent;
    while (p instanceof FrameEngine) {
      p = p.parent;
    }
    return p instanceof PageEngine ? p.variableContext : undefined;
  }

  /**
   * 엔진이 현재 관리 중인 상태에서 FrameData를 추출한다.
   *
   * `children`은 원본이 아닌 자식 엔진의 `extractData`에서 동적으로 조립한다.
   * 메모이제이션: children이 없는 경우에만 캐시 (자식 변경 추적 비용 회피).
   *
   * @returns 엔진 현재 상태 기반의 FrameData
   */
  get extractData(): FrameData {
    if (this._dirty) throw createDirtyError('FrameEngine');
    const {
      lock: declaredLock,
      _masterProjected: _mp,
      masterLayer,
      masterOriginId,
      allowMasterOverride,
      primaryFlow,
      ...baseData
    } = this._data;
    const children: FrameData[] | TextFrameData | ImageData | TableData | undefined = (() => {
      if (this._childEngines.length === 0) return undefined;
      const childData = this._childEngines.map(e => e.extractData);
      if (childData.length === 1 && childData[0].type !== 'frame') {
        return childData[0] as TextFrameData | ImageData | TableData;
      }
      return childData as FrameData[];
    })();

    const groupMember = this.groupMember;

    const guardedChildren = this._guardDeclaredTextGeometry(children);

    return {
      ...baseData,
      position: this.position,
      zIndex: this.zIndex,
      role: this.role,
      paddingTop: this.paddingTop,
      paddingRight: this.paddingRight,
      paddingBottom: this.paddingBottom,
      paddingLeft: this.paddingLeft,
      borderTopWidth: this._data.borderTopWidth ?? 0,
      borderBottomWidth: this._data.borderBottomWidth ?? 0,
      borderLeftWidth: this._data.borderLeftWidth ?? 0,
      borderRightWidth: this._data.borderRightWidth ?? 0,
      borderStyle: this._data.borderStyle ?? DEFAULT_BORDER_STYLE,
      backgroundOpacity: FrameEngine.normalizeOpacity(this._data.backgroundOpacity) ?? 1,
      priority: this._data.priority ?? 0,
      ...(declaredLock === true ? { lock: true } : {}),
      ...(masterLayer === 'overlay' ? { masterLayer: 'overlay' as const } : {}),
      ...(masterOriginId !== undefined && !this.isMasterProjected ? { masterOriginId } : {}),
      ...(allowMasterOverride === false && !this.isMasterProjected ? { allowMasterOverride: false } : {}),
      ...(primaryFlow !== undefined && !this.isMasterProjected ? { primaryFlow } : {}),
      ...(groupMember.length > 0 ? { groupMember: groupMember.join(',') } : {}),
      children: guardedChildren,
    };
  }

  /** 부모 엔진 참조 */
  get parent(): FrameEngineParent {
    return this._parent;
  }

  /** 부모 엔진 참조를 갱신한다. */
  set parent(p: FrameEngineParent) {
    if (this._parent === p) return;
    this._parent = p;
    this._generation++;
  }

  /** 프레임 position 모드 ('static' | 'absolute') */
  get position(): FramePosition {
    return this._data.position ?? 'static';
  }

  /** 프레임 left 값 (static=컬럼 인덱스, absolute=mm) */
  get left(): number {
    return this._data.left;
  }

  /** 프레임 top 값 (mm) */
  get top(): number {
    return this._data.top;
  }

  /** 프레임 width 값 (static=컬럼 span, absolute=mm) */
  get width(): number {
    return this._data.width;
  }

  /** 프레임 height 값 (static=라인 수, absolute=mm) */
  get height(): number {
    return this._data.height;
  }

  /** z-index (role 기반 override 적용) */
  get zIndex(): number {
    const role = this._data.role;
    if (role === 'ad') return Z_INDEX_ROLE_AD;
    if (role === 'header') return Z_INDEX_ROLE_HEADER;
    return this._data.zIndex ?? 0;
  }

  /**
   * 렌더 z-순서 — 배경(페이지 `:host`, z=0) 위에 놓기 위해 **선언 z에 단조 +1**을
   * 일괄 적용한다. 단조 변환이므로 모든 프레임의 상대 순서가 보존되어, 걸침/비걸침
   * 구분 없이 페인트·회피·인쇄가 단일 값(`renderZIndex`)을 공유할 수 있다.
   *
   * role(`ad`/`header`)은 이미 예약 밴드(91000/91001)에 있어 배경에 가려지지 않으므로
   * +1 대상에서 제외한다(role은 선언 `zIndex`와 동일 값).
   */
  get renderZIndex(): number {
    if (this.isMasterProjected) {
      if (this.masterLayer === 'overlay') {
        return Math.min(Z_INDEX_MASTER_OVERLAY_MAX, Z_INDEX_MASTER_OVERLAY_BASE + Math.max(0, this._data.zIndex ?? 0));
      }
      return 0;
    }
    const role = this._data.role;
    if (role === 'ad') return Z_INDEX_ROLE_AD;
    if (role === 'header') return Z_INDEX_ROLE_HEADER;
    return (this._data.zIndex ?? 0) + 1;
  }

  /**
   * lockup 내부 순서 tie-break 키 — 오버랩 z 동률 판정의 2차 키.
   *
   * 같은 lockup의 멤버는 공유 z(`docs/ENGINE.md § 15` R5)로 `renderZIndex`가
   * 동률이므로, z만으로는 위/아래가 결정되지 않는다. `memberIds`(I4)가 내부
   * 스택킹의 단일 소스이며 엔진 트리는 부모 `children` 데이터 순서로 구축되므로,
   * 부모 자식 배열 내 프레임 위치의 상대 비교가 곧 `memberIds` 상대 순서다.
   *
   * z-index 재정렬(`buildZOrderDocument`)은 children 순서를 바꾸지 않고 zIndex
   * 값만 바꾸므로 이 키는 불변이며, z 변화는 generation을 올려 오버랩 캐시만
   * 무효화한다. 캐시는 (자기 generation, 부모 generation, 위치 검증)으로
   * 무효화되므로 children 재배열도 정확히 반영된다.
   *
   * @returns lockup 소속이면 `{ lockupId, order }`, 비소속/orphan/위치 미발견이면 null
   * @throws 없음
   *
   * @example
   * ```ts
   * // children [T, I] 가 같은 lockup L: T.order 0 < I.order 1 → I가 위
   * textFrame.lockupOrderKey; // { lockupId: 'L', order: 0 }
   * imageFrame.lockupOrderKey; // { lockupId: 'L', order: 1 }
   * ```
   */
  get lockupOrderKey(): LockupOrderKey | null {
    const lockupId = this._data.lockupId;
    if (lockupId === undefined) return null;
    const parent = this._parent;
    if (!parent) return null;
    // 부모 FrameEngine의 `childFrameEngines`는 매 접근 새 배열을 만든다 — 캐시 히트
    // 경로의 할당을 피하려고 안정 배열(`_childEngines`)을 쓴다. 프레임 상대 순서는
    // 필터링 후 배열과 동일하다. PageEngine은 자체 배열 필드를 그대로 반환한다.
    const siblings = parent instanceof FrameEngine
      ? parent.childEngines
      : parent.childFrameEngines;
    const selfGen = this._generation;
    const parentGen = parent.generation;
    const cached = this._lockupKeyCache;
    if (
      cached !== undefined
      && this._lockupKeySelfGen === selfGen
      && this._lockupKeyParentGen === parentGen
      && cached !== null
      && cached.lockupId === lockupId
      && siblings[this._lockupKeyOrder] === this
    ) {
      return cached;
    }
    const order = siblings.indexOf(this);
    const key: LockupOrderKey | null = order >= 0 ? { lockupId, order } : null;
    this._lockupKeyCache = key;
    this._lockupKeyOrder = order;
    this._lockupKeySelfGen = selfGen;
    this._lockupKeyParentGen = parentGen;
    return key;
  }

  /** 프레임 role */
  get role(): FrameRole {
    return this._data.role ?? 'none';
  }

  /** 패딩 (mm) */
  get paddingTop(): number { return this._data.paddingTop ?? 0; }
  get paddingRight(): number { return this._data.paddingRight ?? 0; }
  get paddingBottom(): number { return this._data.paddingBottom ?? 0; }
  get paddingLeft(): number { return this._data.paddingLeft ?? 0; }

  // ── 개별 setter (dirty 표시만, layout() 호출 시 원자 반영) ──

  set position(value: FramePosition) {
    if ((this._data.position ?? 'static') === value) return;
    this._data = { ...this._data, position: value };
    this._generation++;
    this._dirty = true;
  }

  set left(value: number) {
    if (this._data.left === value) return;
    this._data = { ...this._data, left: value };
    this._generation++;
    this._dirty = true;
  }

  set top(value: number) {
    if (this._data.top === value) return;
    this._data = { ...this._data, top: value };
    this._generation++;
    this._dirty = true;
  }

  set width(value: number) {
    if (this._data.width === value) return;
    this._data = { ...this._data, width: value };
    this._generation++;
    this._dirty = true;
  }

  set height(value: number) {
    if (this._data.height === value) return;
    this._data = { ...this._data, height: value };
    this._generation++;
    this._dirty = true;
  }

  set zIndex(value: number) {
    if (this._data.zIndex === value) return;
    this._data = { ...this._data, zIndex: value };
    this._generation++;
    this._dirty = true;
  }

  /**
   * 프레임 회전 각도 (도, CSS 관례 — 양의 각도 = 화면 기준 시계 방향 +). `undefined` = 회전 없음.
   *
   * omit-when-zero 규약(ENGINE.md § 13.6): 회전이 없어질 때 `0`을
   * 저장하지 않고 필드를 소거한다 — `extractData` round-trip이
   * `rotation: 0`을 영구 고착시키는 것을 방지한다.
   *
   * `_generation++`로 absRect/absTransform/overlayElements 캐시를 무효화하고
   * `_dirty`를 세운다 (개별 setter 공통 계약 — layout() 시점 원자 반영).
   */
  set rotation(value: number | undefined) {
    const normalized = value === 0 ? undefined : value;
    if ((this._data.rotation ?? undefined) === normalized) return;
    this._data = { ...this._data, rotation: normalized };
    this._generation++;
    this._dirty = true;
  }

  /** 회전 각도 (도). `undefined` = 회전 없음 (기본). */
  get rotation(): number | undefined {
    return this._data.rotation;
  }

  set role(value: FrameRole) {
    if (this._data.role === value) return;
    this._data = { ...this._data, role: value };
    this._generation++;
    this._dirty = true;
  }

  set paddingTop(value: number) {
    if ((this._data.paddingTop ?? 0) === value) return;
    this._data = { ...this._data, paddingTop: value };
    this._dirty = true;
  }

  set paddingRight(value: number) {
    if ((this._data.paddingRight ?? 0) === value) return;
    this._data = { ...this._data, paddingRight: value };
    this._dirty = true;
  }

  set paddingBottom(value: number) {
    if ((this._data.paddingBottom ?? 0) === value) return;
    this._data = { ...this._data, paddingBottom: value };
    this._dirty = true;
  }

  set paddingLeft(value: number) {
    if ((this._data.paddingLeft ?? 0) === value) return;
    this._data = { ...this._data, paddingLeft: value };
    this._dirty = true;
  }

  set borderTopWidth(value: number) {
    if ((this._data.borderTopWidth ?? 0) === value) return;
    this._data = { ...this._data, borderTopWidth: value };
    this._dirty = true;
  }

  set borderRightWidth(value: number) {
    if ((this._data.borderRightWidth ?? 0) === value) return;
    this._data = { ...this._data, borderRightWidth: value };
    this._dirty = true;
  }

  set borderBottomWidth(value: number) {
    if ((this._data.borderBottomWidth ?? 0) === value) return;
    this._data = { ...this._data, borderBottomWidth: value };
    this._dirty = true;
  }

  set borderLeftWidth(value: number) {
    if ((this._data.borderLeftWidth ?? 0) === value) return;
    this._data = { ...this._data, borderLeftWidth: value };
    this._dirty = true;
  }

  set borderStyle(value: FrameBorderStyle) {
    if ((this._data.borderStyle ?? DEFAULT_BORDER_STYLE) === value) return;
    this._data = { ...this._data, borderStyle: value };
    this._dirty = true;
  }

  set borderColor(value: string | undefined) {
    if (this._data.borderColor === value) return;
    this._data = { ...this._data, borderColor: value };
    this._dirty = true;
  }

  /**
   * 프레임 모서리 둥글기 (mm). `undefined` = 직각.
   *
   * @returns 정규화된 모서리 둥글기 (omit-when-zero — 직각이면 `undefined`)
   * @throws 없음
   */
  get borderRadius(): FrameBorderRadius | undefined {
    return this._data.borderRadius;
  }

  /**
   * 프레임 모서리 둥글기를 설정한다.
   *
   * 주입값은 `normalizeBorderRadius`로 정규화한다(직각 → 키 소거, 균일 양수 →
   * 스칼라 축약, 그 외 → 양수 키만 포함 객체) — data round-trip byte-identity
   * 변경 시 `_generation++`(캐시 무효화) + `_dirty`를 세우고, 헤드리스 경로에서도
   * 즉시 정합되도록 기존 자식 엔진(`ImageEngine.contentCornerRadii`,
   * `TextFrameEngine.layoutText`)을 동기화한다.
   *
   * @param v - 새 모서리 둥글기 (0/전 모서리 0이면 직각으로 정규화)
   * @throws 없음
   *
   * @example
   * ```ts
   * frameEngine.borderRadius = 5;             // 네 모서리 5mm
   * frameEngine.borderRadius = { tl: 3 };     // 좌상단만 3mm
   * frameEngine.borderRadius = 0;             // 직각 — borderRadius 키 소거
   * ```
   */
  set borderRadius(v: FrameBorderRadius | undefined) {
    const normalized = normalizeBorderRadius(v);
    const prev = this._data.borderRadius;
    if (areStructuredValuesEqual(prev, normalized)) return;
    if (normalized === undefined) {
      const { borderRadius: _omitted, ...rest } = this._data;
      this._data = rest;
    } else {
      this._data = { ...this._data, borderRadius: normalized };
    }
    this._generation++;
    this._dirty = true;
    const nextContentRadii = this.contentCornerRadii;
    for (const child of this._childEngines) {
      if (child instanceof ImageEngine) {
        child.contentCornerRadii = nextContentRadii;
      } else if (child instanceof TextFrameEngine) {
        child.layoutText();
      }
    }
  }

  /**
   * 프레임 외곽 경계 형태 (mm). `undefined` = 사각형.
   *
   * @returns 정규화된 형태 (omit-when-undefined — 사각형이면 `undefined`)
   * @throws 없음
   */
  get shape(): FrameShape | undefined {
    return this._data.shape;
  }

  /**
   * 프레임 외곽 경계 형태를 설정한다.
   *
   * 주입값은 `normalizeFrameShape`로 정규화한다(`'rect'`/undefined → 키 소거) —
   * data round-trip byte-identity 계약을 유지한다. 변경 시 `_generation++` +
   * `_dirty`를 세우고, 헤드리스 경로에서도 즉시 정합되도록 기존 자식 엔진
   * (`ImageEngine.clipShape`, `TextFrameEngine.layoutText`)을 동기화한다.
   *
   * @param v - 새 형태 (`'ellipse'`만 저장, 그 외 사각형으로 정규화)
   * @throws 없음
   *
   * @example
   * ```ts
   * frameEngine.shape = 'ellipse';  // 타원 (정사각형이면 원)
   * frameEngine.shape = 'rect';     // 사각형 — shape 키 소거
   * ```
   */
  set shape(v: FrameShape | undefined) {
    const normalized = normalizeFrameShape(v);
    if (this._data.shape === normalized) return;
    if (normalized === undefined) {
      const { shape: _omitted, ...rest } = this._data;
      this._data = rest;
    } else {
      this._data = { ...this._data, shape: normalized };
    }
    this._generation++;
    this._dirty = true;
    const nextClipShape = this.isEllipse ? ('ellipse' as const) : null;
    for (const child of this._childEngines) {
      if (child instanceof ImageEngine) {
        child.clipShape = nextClipShape;
      } else if (child instanceof TextFrameEngine) {
        child.layoutText();
      }
    }
  }

  /**
   * 프레임 외곽 경계가 타원인지 여부.
   *
   * 모든 소비 지점(렌더·기하·해시·클립)은 이 getter만 본다 — `shape === 'ellipse'`
   * 일 때 borderRadius(코너 둥글기)는 소비되지 않는다(데이터 보존, shape 우선).
   *
   * @returns 타원 프레임이면 true
   * @throws 없음
   */
  get isEllipse(): boolean {
    return this._data.shape === 'ellipse';
  }

  /** 프레임 외곽 경계가 직선인지 여부. */
  get isLine(): boolean {
    return this._data.shape === 'line';
  }

  /** 직선 스타일 (정규화된 raw 값, omit-when-default). 방어적 복사본을 반환한다. */
  get lineStyle(): FrameLineStyle | undefined {
    return this._data.lineStyle ? { ...this._data.lineStyle } : undefined;
  }

  /** 직선 스타일 (모든 필드가 기본값으로 해석된 값). */
  get resolvedLineStyle(): ResolvedLineStyle {
    return resolveLineStyle(this._data.lineStyle);
  }

  set lineStyle(v: FrameLineStyle | undefined) {
    const next = this._normalizeLineStyleField(
      v === undefined
        ? (() => {
            const { lineStyle: _omitted, ...rest } = this._data;
            return rest;
          })()
        : { ...this._data, lineStyle: v },
    );
    if (areStructuredValuesEqual(this._data.lineStyle, next.lineStyle)) return;
    this._data = next;
    this._generation++;
    this._dirty = true;
  }

  /**
   * 타원 테두리의 유효 균일 스트로크 두께 (mm).
   *
   * 타원 테두리는 닫힌 곡선 하나이므로 4면 두께 중 **최댓값**을 단일 두께로
   * 사용한다 (면별 개별 두께는 기하적으로 성립하지 않는다). 사각형 프레임이거나
   * 4면이 전부 0이면 0을 반환한다. DOM/PDF가 동일 공식을 소비한다.
   *
   * @returns 유효 스트로크 두께 (타원이 아니거나 테두리 없으면 0)
   * @throws 없음
   */
  get effectiveEllipseStrokeWidthMm(): number {
    if (!this.isEllipse) return 0;
    return maxPositiveFiniteMm([
      this._data.borderTopWidth ?? 0,
      this._data.borderRightWidth ?? 0,
      this._data.borderBottomWidth ?? 0,
      this._data.borderLeftWidth ?? 0,
    ]);
  }

  /**
   * 프레임의 현재 폭·높이에 맞게 클램핑된 유효 외곽 4모서리 반경 (mm).
   *
   * CSS Backgrounds & Borders Level 3 규격에 따라 인접 코너 반경의 합이
   * 변의 길이를 넘지 않도록 비례 축소된 값이다 (`resolveEffectiveCornerRadii`).
   *
   * @returns 유효 외곽 반경 (직각이면 모두 0)
   * @throws 없음
   */
  get effectiveCornerRadii(): ResolvedCornerRadii {
    return resolveEffectiveCornerRadii(
      this._data.borderRadius,
      this.absWidth,
      this.absHeight,
    );
  }

  /**
   * 프레임의 안쪽 여백(padding)이 반영된 콘텐츠 영역의 유효 내측 4모서리 반경 (mm).
   *
   * 각 모서리는 동심 내측 값 `max(0, r_k − min(P_x, P_y))`이다 — 자식
   * 이미지 클리핑(`printPostData`의 `clipBorderRadius`)과 내부 텍스트 라인
   * 인셋의 기준이 된다.
   *
   * @returns 콘텐츠 영역 내측 반경 (직각이면 모두 0)
   * @throws 없음
   */
  get contentCornerRadii(): ResolvedCornerRadii {
    return resolveContentCornerRadii(this.effectiveCornerRadii, {
      top: this.paddingTop,
      right: this.paddingRight,
      bottom: this.paddingBottom,
      left: this.paddingLeft,
    });
  }

  set backgroundColor(value: string | undefined) {
    if (this._data.backgroundColor === value) return;
    this._data = { ...this._data, backgroundColor: value };
    this._dirty = true;
  }

  set backgroundOpacity(value: number | undefined) {
    const normalized = FrameEngine.normalizeOpacity(value);
    if (normalized === undefined) {
      if (!('backgroundOpacity' in this._data)) return;
      const { backgroundOpacity: _omitted, ...rest } = this._data;
      this._data = rest;
      this._dirty = true;
      return;
    }
    if (this._data.backgroundOpacity === normalized) return;
    this._data = { ...this._data, backgroundOpacity: normalized };
    this._dirty = true;
  }

  get opacity(): number | undefined {
    return this._data.opacity;
  }

  set opacity(value: number | undefined) {
    const next = this._normalizeOpacityField(
      value === undefined
        ? (() => {
            const { opacity: _omitted, ...rest } = this._data;
            return rest;
          })()
        : { ...this._data, opacity: value },
    );
    if (next.opacity === this._data.opacity && ('opacity' in next) === ('opacity' in this._data)) return;
    this._data = next;
    this._dirty = true;
  }

  set priority(value: number) {
    if ((this._data.priority ?? 0) === value) return;
    this._data = { ...this._data, priority: value };
    this._dirty = true;
  }

  set lock(value: boolean) {
    if ((this._data.lock ?? false) === value) return;
    this._data = { ...this._data, lock: value };
    this._dirty = true;
  }

  /**
   * 표시 여부. `false`(숨김) — omit-when-true 직렬화 규약 (docs/ENGINE.md §16).
   *
   * @returns 표시 여부 (기본 `true`)
   * @throws 없음
   */
  get visible(): boolean {
    return this._data.visible !== false;
  }

  /**
   * 표시/숨김을 설정한다.
   *
   * `true`는 필드 소거(기본값 표현), `false`만 `visible: false`로 방출한다.
   * 가시성 변경은 형제 `overlayElements` 캐시의 입력이므로 `_generation`을
   * 올려 캐시를 무효화한다 — warp 대상 목록이 stale하면 화면/인쇄 패리티가
   * 깨진다 (V-4).
   *
   * @param v - 표시 여부 (`false` = 숨김)
   * @throws 없음 — 기하 불변의 가역 연산이다
   *
   * @example
   * ```ts
   * frameEngine.visible = false; // 숨김 — printPostData·overlay 대상 제외
   * frameEngine.visible = true;  // 표시 — visible 키 소거 (byte-identity)
   * ```
   */
  set visible(v: boolean) {
    const shouldHide = v === false;
    if (shouldHide === (this._data.visible === false)) return;
    if (shouldHide) {
      this._data = { ...this._data, visible: false };
    } else {
      const { visible: _omitted, ...rest } = this._data;
      this._data = rest;
    }
    this._generation++;
    this._dirty = true;
  }

  set contentUid(value: string | undefined) {
    if (this._data.contentUid === value) return;
    this._data = { ...this._data, contentUid: value };
    this._dirty = true;
  }

  get contentUid(): string | undefined {
    return this._data.contentUid;
  }

  /**
   * 이 프레임와 하위 프레임들의 `contentUid` 및 `groupMember`를 합산한 그룹 멤버 목록.
   *
   * 읽기 전용 getter — setter가 없으므로 직접 설정 불가.
   * `extractData`에서 이 값을 쉼표 구분 string으로 변환하여 `FrameData.groupMember`에 반영한다.
   *
   * @returns 고유한 contentUid/groupMember 문자열 배열 (중복 제거)
   */
  get groupMember(): string[] {
    const members = new Set<string>();
    if (this._data.contentUid) members.add(this._data.contentUid);
    if (this._data.groupMember) {
      for (const m of this._data.groupMember.split(',').filter(s => s.length > 0)) {
        members.add(m);
      }
    }
    for (const child of this._childEngines) {
      if (child instanceof FrameEngine) {
        for (const m of child.groupMember) {
          members.add(m);
        }
      }
    }
    return [...members];
  }

  /** 개별 setter로 인해 커밋되지 않은 변경이 있는지 여부. */
  get dirty(): boolean {
    return this._dirty;
  }

  /** 외부 엔진(PageEngine)에서 reparent 시 dirty를 표시하기 위한 public API. */
  _markDirty(): void {
    this._dirty = true;
    this._generation++;
  }

  /** 외부 엔진(PageEngine)에서 reparent 시 _childrenData에서 프레임 데이터를 제거하기 위한 internal API. */
  _removeFrameDataFromChildren(frameId: string): void {
    const [, updated] = removeFrameDataFromChildren(this._childrenData, frameId);
    this._childrenData = updated;
  }

  /** 외부 엔진(PageEngine)에서 reparent 시 _childrenData에 프레임 데이터를 추가하기 위한 internal API. */
  _appendChildFrameData(frameData: FrameData): void {
    if (Array.isArray(this._childrenData)) {
      this._childrenData = [...this._childrenData, frameData];
    } else if (this._childrenData === undefined || this._childrenData === null) {
      this._childrenData = [frameData];
    }
  }

  /**
   * 부모 기준 상대 X 좌표 (mm).
   * static: 부모 그리드의 컬럼 좌표.
   * absolute: 부모 패딩 + left.
   */
  get relLeft(): number {
    if (this.position !== 'absolute') {
      const gc = this._parent.gridCalculator;
      if (!gc) return 0;
      const coord = gc.columnCoords[this.left];
      return coord ? coord.x1 : 0;
    }
    return this.paddingLeft + this.left;
  }

  /**
   * 부모 기준 상대 Y 좌표 (mm).
   * static: 부모 그리드의 컬럼 y1 + lineHeight × top.
   * absolute: 부모 패딩 + top.
   */
  get relTop(): number {
    if (this.position !== 'absolute') {
      const gc = this._parent.gridCalculator;
      if (!gc) return 0;
      const { columnCoords, lineHeight } = gc;
      const coord = columnCoords[this.left];
      return coord ? coord.y1 + (lineHeight * this.top) : 0;
    }
    return this.paddingTop + this.top;
  }

  /**
   * 지면 기준 절대 X 좌표 (mm).
   * 부모가 document면 relLeft와 동일, 아니면 부모 absLeft + relLeft.
   */
  get absLeft(): number {
    if (this._crossPageSpan) return this._crossPageSpan.renderRect.left;
    if (this._parent.isDocument) return this.relLeft;
    return this._parent.absRect.absLeft + this.relLeft;
  }

  /**
   * 지면 기준 절대 Y 좌표 (mm).
   * 부모가 document면 relTop과 동일, 아니면 부모 absTop + relTop.
   */
  get absTop(): number {
    if (this._crossPageSpan) return this._crossPageSpan.renderRect.top;
    if (this._parent.isDocument) return this.relTop;
    return this._parent.absRect.absTop + this.relTop;
  }

  /**
   * 절대 너비 (mm).
   * static: 부모 그리드 컬럼 좌표로 계산.
   * absolute: width 그대로.
   */
  get absWidth(): number {
    if (this._transientSizeOverride) return this._transientSizeOverride.spanWidthMm;
    if (this._crossPageSpan) return this._crossPageSpan.spanWidthMm;
    if (this.position !== 'absolute') {
      const gc = this._parent.gridCalculator;
      if (!gc) return 0;
      return gc.columnSpanWidthMm(this.left, this.width);
    }
    return this.width;
  }

  /**
   * 절대 높이 (mm).
   * static: lineHeight × height - (lineHeight - fontSize).
   * 부모 contentHeight로 클램프.
   * 테이블 셀(TableCellEngine) 내부 static frame는 셀 높이로 stretch —
   * DOM(`frame.element.ts` `_applyStyle`)이 `tdContentHeight`를 height로 사용하는 것과 일치.
   * absolute: height 그대로.
   */
  get absHeight(): number {
    if (this._transientSizeOverride) return this._transientSizeOverride.spanHeightMm;
    if (this._crossPageSpan) return this._crossPageSpan.spanHeightMm;
    if (this._autoHeightOverride !== null) return this._autoHeightOverride;
    if (this.position !== 'absolute') {
      const gc = this._parent.gridCalculator;
      if (!gc) return 0;
      if ((this._parent as { isTableCellEngine?: boolean }).isTableCellEngine) {
        return Math.max(0, gc.contentHeight);
      }
      return gc.clampedLineSpanHeightMm(this.height, this.relTop - this._parent.paddingTop);
    }
    return this.height;
  }

  /**
   * 절대 사각형 (mm).
   * 메모이제이션: 자신의 generation 및 부모의 generation이 변경되지 않으면 캐시 재사용.
   * @returns 절대 사각형 AbsRect
   */
  get absRect(): AbsRect {
    const parentGen = this._parent.generation;
    if (this._absRectCache !== null
      && this._absRectParentGen === parentGen
      && this._absRectSelfGen === this._generation) {
      return this._absRectCache;
    }

    const result: AbsRect = {
      absLeft: this.absLeft,
      absTop: this.absTop,
      absWidth: this.absWidth,
      absHeight: this.absHeight,
    };

    this._absRectCache = result;
    this._absRectParentGen = parentGen;
    this._absRectSelfGen = this._generation;
    return result;
  }

  /**
   * 프레임-로컬→P 아핀 변환 (docs/ENGINE.md § 13.2).
   *
   * 스켈레톤 공간에서 자기 프레임 로컬(= 자기 absRect 원점 기준) 좌표를
   * 회전이 실제 적용된 최종 지면 공간(P)으로 사상한다. 재귀 공식:
   * ```
   * T_frame = T_parent ∘ Translate(relLeft, relTop) ∘ RotateAboutCenter(θ, W/2, H/2)
   * T_page = identity
   * ```
   *
   * - **입력은 자기 프레임-로컬 좌표**(자기 absRect 원점 기준, Oracle 반례에서
   *   검증된 프레임) — 자식 프레임가 부모 프레임 안에서 자신의 로컬 변환을
   *   합성하는 표준 변환 계층 구조다.
   * - **앵커는 `relLeft/relTop`(부모 로컬)** — Oracle 반례(B 중심 (180,120))가
   *   이 앵커로만 해소된다. absLeft(지면 절대) 앵커는 조상 병진을 이중 적용해
   *   (80,220)을 낳는다 (리스크 레지스터 #2 — 절대 금지). `relLeft/relTop`은
   *   기존 게터를 재사용한다 (static: 그리드 컬럼 좌표, absolute:
   *   `paddingLeft + left` 자체패딩 퀴크 포함).
   * - θ=0이면 `T = Translate(relLeft, relTop)` — 부모가 병진만이면
   *   `Translate(absLeft, absTop)`과 동치 (기존 체인 수렴).
   * - 회전 중심은 프레임 로컬 border-box 중심(W/2, H/2).
   * - **지면 절대 좌표를 소비하는 경계 API는 `absTransformS` 게터를
   *   소비한다** (§2.2 승격 계약 — 절대 좌표에 이 게터를 적용하면
   *   조상 병진 이중 적용).
   *
   * 메모이제이션: absRect와 동일한 generation 키(own + parent gen).
   *
   * @returns 프레임-로컬→P 아핀 변환
   *
   * @example
   * ```ts
   * // 회전 부모의 자식 중심은 공전한다 (B 로컬 중심 입력):
   * const c = { x: child.absWidth / 2, y: child.absHeight / 2 };
   * const p = applyTransform(child.absTransform, c.x, c.y);
   * ```
   */
  get absTransform(): AbsTransform {
    const parentGen = this._parent.generation;
    const parentTransform = this._parent.absTransform;
    if (this._absTransformCache !== null
      && this._absTransformParentGen === parentGen
      && this._absTransformSelfGen === this._generation
      && this._absTransformParentRef === parentTransform) {
      return this._absTransformCache;
    }

    const rotation = this._data.rotation ?? 0;
    // 회전 중심은 스켈레톤(선언) 크기의 절반이어야 한다 — transient 착지 크기
    // 오버라이드가 `absWidth`/`absHeight`를 목표 기하로 바꿔도, 비스팬 병진 앵커
    // (`relLeft`/`relTop`, 아래)는 소스 선언 위치 그대로이므로 회전 중심을 착지
    // 크기로 재유도하면 `Translate(소스) ∘ Rotate(θ, 착지중심)`가 되어 자식
    // `absTransformS`(char 좌표·오버랩·print)의 회전 중심이 어긋난다. 선언 크기로
    // 고정하면 transient 활성/비활성 모두 byte-identical(비스팬 비오버라이드 시
    // `absWidth` === `_declaredAbsWidth()`).
    const spinW = this._transientSizeOverride ? this._declaredAbsWidth() : this.absWidth;
    const spinH = this._transientSizeOverride ? this._declaredAbsHeight() : this.absHeight;
    const spin = rotation === 0
      ? { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }
      : rotationAboutCenterTransform(rotation, spinW / 2, spinH / 2);

    let result: AbsTransform;
    if (this._crossPageSpan) {
      // 스팬 프레임은 소유 면 절대 공간에 detach된다 — 병진 앵커는 absLeft/absTop
      // (소유 면 로컬 = 지면 절대)이고 부모(페이지, identity) 변환을 생략한다.
      // relLeft는 물리 부모(원래 면) 로컬이라 소유 면 전환 시 absRect(renderRect
      // = 소유 면 로컬)와 발산한다(B-43 — rotatedAabbOf/foreign 쌍 열거의 좌표
      // 이중 소스 제거).
      const translate = { a: 1, b: 0, c: 0, d: 1, e: this.absLeft, f: this.absTop };
      result = composeTransform(translate, spin);
    } else {
      const translate = { a: 1, b: 0, c: 0, d: 1, e: this.relLeft, f: this.relTop };
      const local = composeTransform(translate, spin);
      result = composeTransform(parentTransform, local);
    }

    this._absTransformCache = result;
    this._absTransformParentGen = parentGen;
    this._absTransformSelfGen = this._generation;
    this._absTransformParentRef = parentTransform;
    return result;
  }

  /**
   * S(지면 절대)→P 아핀 변환 — absTransform의 승격 뷰 (docs/ENGINE.md § 13.2).
   *
   * `T_S = absTransform ∘ Translate(−absLeft, −absTop)` — 자기 absRect 원점을
   * 지면 절대 좌표계의 원점으로 승격한다. **지면 절대 좌표(printPostData char
   * rect, absRect, displayRect 등 스켈레톤 절대 mm)를 소비하는 모든 경계
   * API는 이 게터를 소비한다.** `absTransform`(프레임-로컬 입력)을 절대 좌표에
   * 직접 적용하면 조상 병진이 이중 적용된다 (리스크 레지스터 #2 계열).
   *
   * - 회전 0 프레임: `T_S = identity` — 기존 절대 좌표 경로와 수렴.
   * - 문단/이미지/테이블 주입(`_buildTextFrameEngine`/`_buildImageEngine`)과
   *   `rotatedAabbOf()`가 소비한다.
   *
   * 메모이제이션: absTransform 캐시 참조 + absRect 참조 + own generation 키.
   *
   * @returns S 지면 절대→P 아핀 변환
   *
   * @example
   * ```ts
   * // 지면 절대 char rect를 최종 지면 좌표로 변환:
   * const p = applyTransform(frame.absTransformS, charXMm, charYMm);
   * ```
   */
  get absTransformS(): AbsTransform {
    const base = this.absTransform;
    const rect = this.absRect;
    if (this._absTransformSCache !== null
      && this._absTransformSSelfGen === this._generation
      && this._absTransformSRectRef === rect
      && this._absTransformSBaseRef === base) {
      return this._absTransformSCache;
    }

    // T_S = T_frame ∘ Translate(−absLeft, −absTop) — 절대 좌표 → 프레임 로컬로
    // 강등 후 T_frame 적용. 병진만으로 구성되므로 합성은 정확히 한 번.
    const result = composeTransform(base, {
      a: 1, b: 0, c: 0, d: 1,
      e: -rect.absLeft,
      f: -rect.absTop,
    });

    this._absTransformSCache = result;
    this._absTransformSSelfGen = this._generation;
    this._absTransformSRectRef = rect;
    this._absTransformSBaseRef = base;
    return result;
  }

  /**
   * 콘텐츠 영역의 절대 사각형 (mm).
   * padding을 제외한 영역으로, 자식 image/textFrame가 차지하는 실제 영역.
   * `LayoutImageElement.absLeft/absTop/absWidth/absHeight`와 동일 공식.
   */
  get contentAbsRect(): AbsRect {
    return {
      absLeft: this.absLeft + this.paddingLeft,
      absTop: this.absTop + this.paddingTop,
      absWidth: this.absWidth - this.paddingLeft - this.paddingRight,
      absHeight: this.absHeight - this.paddingTop - this.paddingBottom,
    };
  }

  /**
   * 프레임가 담고 있는 콘텐츠의 타입.
   * 자식이 1개이고 그 자식이 frame면 재귀적으로 파고들어 식별.
   */
  get contentType(): FrameContentType {
    if (this._childEngines.length !== 1) {
      return null;
    }
    const child = this._childEngines[0];
    if (child instanceof FrameEngine) return child.contentType;
    if (child instanceof TableEngine) return 'table';
    if (child instanceof ImageEngine) return 'image';
    if (child instanceof TextFrameEngine) return 'text-frame';
    return null;
  }

  /**
   * 가장 깊은 비-frame 자식 엔진.
   * 중첩 frame(A→B→image)에서 image 엔진을 반환.
   */
  get contentElement(): ImageEngine | TextFrameEngine | TableEngine | null {
    if (this._childEngines.length !== 1) {
      return null;
    }
    const child = this._childEngines[0];
    if (child instanceof FrameEngine) return child.contentElement;
    return child as ImageEngine | TextFrameEngine | TableEngine | null;
  }

  /**
   * 이 프레임보다 z-index가 높고 교차하는 형제 프레임 엔진 목록.
   * 부모의 overlayElements(상위 전파) + 부모의 자식 프레임 중 z-index 높고 교차하는 것.
   * textWrapMode === 'none'인 이미지/단락 프레임는 제외.
   *
   * 메모이제이션: 자기 generation, 부모 generation, 형제 프레임 generation 합계,
   * 부모 overlayElements 배열 참조가 모두 불변이면 캐시된 결과를 반환.
   * 형제 프레임의 위치/zIndex 변경은 형제 generation 증가로 감지되며,
   * 부모의 형제 추가 등은 부모 overlayElements 배열 참조 변경으로 감지된다.
   * @returns 오버레이 프레임 엔진 배열
   */
  get overlayElements(): FrameEngine[] {
    const parentGen = this._parent.generation;
    const selfGen = this._generation;
    // B-43: 스팬 프레임이 논리 소유 면 foreign overlay(_spanForeignOverlays)를
    // 보유한 경우에만(역방향 제스처) 그걸 소비한다. 커밋 후 reparent로 소유 면 ==
    // 물리 부모가 되면 _spanForeignOverlays가 null이 되어, 물리 부모 기반(정방향)으로 폴백.
    const isSpanReverse = this._crossPageSpan !== null && this._spanForeignOverlays !== null;
    // 소비자 채널은 "바깥 분기"(비걸침 프레임이 실제로 소유 면을 벗어난 경우) 전용 —
    // 커밋된 걸침(선언 `_data.crossPage`)·전환 중(스팬 프리뷰 `_crossPageSpan`) 프레임은
    // span 경로가 오버랩을 담당하므로 배제한다. 커서만 타 면에 올라간 프레임은 컨트롤러가
    // `reparentOutside`로 배제하므로 여기까지 오면 엔진 위치가 실제로 클램프된 상태다.
    const isTransientConsumer = this._transientConsumerOverlays !== null
      && (this._data.crossPage === undefined || this._data.crossPage === null)
      && this._crossPageSpan === null;
    const rawSiblingFramees = (isSpanReverse || isTransientConsumer) ? [] : this._parent.childFrameEngines;
    const foreignFramees = isSpanReverse
      ? this._spanForeignOverlays!
      : isTransientConsumer
        ? this._transientConsumerOverlays!
        : (this._parent.foreignOverlays ?? []);
    // 크로스페이지 드래그 중인 형제는 커밋 위치가 stale하므로 제외한다 — 그 프레임은
    // transient overlay(대상 면)로만 오버랩에 참여한다(소스 면 잔상 방지).
    const draggedIds = this._parent.draggedFrameIds;
    const siblingFramees = draggedIds && draggedIds.size > 0
      ? rawSiblingFramees.filter(f => !(f.data.id && draggedIds.has(f.data.id)))
      : rawSiblingFramees;
    let siblingGenSum = 0;
    for (const s of siblingFramees) siblingGenSum += s._generation;
    // foreign/transient 래퍼는 소스의 generation을 위임한다 — 숨김·이동 등
    // 소스 변화가 소비자 캐시(자기/부모/형제 gen)에 드러나지 않으므로 별도 키.
    let foreignGenSum = 0;
    for (const f of foreignFramees) {
      foreignGenSum += (f as { generation?: number }).generation ?? 0;
    }

    const parentOverlay = this._parent.isDocument ? null : this._parent.overlayElements;

    if (this._overlayElementsCache !== null
      && this._overlaySelfGen === selfGen
      && this._overlayParentGen === parentGen
      && this._overlaySiblingGenSum === siblingGenSum
      && this._overlayForeignGenSum === foreignGenSum
      && this._overlayParentOverlayRef === parentOverlay) {
      return this._overlayElementsCache;
    }

    const list: FrameEngine[] = [];
    if (parentOverlay) {
      // 상위(페이지) 오버레이 경로도 숨김 후보를 제외한다 — foreign 래퍼는
      // 소스의 `visible`을 위임하므로 여기서 일관되게 걸러진다 (V-4).
      list.push(...parentOverlay.filter(
        e => e.visible !== false && checkTextWrapMm(e.rotatedAabbOf(), this.rotatedAabbOf()),
      ));
    }

    // 자기 자신을 제외한 후보를 단일 오버랩 필터 루틴으로 거른다(커밋/드래그 공유).
    const candidates = [...siblingFramees, ...foreignFramees].filter(e => e !== this);
    list.push(...filterOverlayCandidates(this, candidates));

    this._overlayElementsCache = list;
    this._overlaySelfGen = selfGen;
    this._overlayParentGen = parentGen;
    this._overlaySiblingGenSum = siblingGenSum;
    this._overlayForeignGenSum = foreignGenSum;
    this._overlayParentOverlayRef = parentOverlay;
    return list;
  }

  /**
   * 이 프레임의 회전 쿼드 AABB — 오버랩 페어 선택 필터(§4.3)가 소비한다.
   *
   * 스켈레톤 absRect AABB는 회전 시 **과소 포함**(회피 누락)이므로
   * 쿼드 AABB를 사용한다. 쿼드는 프레임-로컬 코너 (0,0)~(W,H)를 absTransform으로
   * 변환한 P 공간 좌표다 — 절대 absRect에 absTransform을 적용하면 조상 병진이
   * 이중 적용된다 (리스크 #2 계열 — absTransformS 승격 계약 위반).
   * 회전 0이면 absRect와 동일 값 (byte-identical).
   *
   * @returns P 공간 쿼드 AABB
   *
   * @example
   * ```ts
   * checkTextWrapMm(a.rotatedAabbOf(), b.rotatedAabbOf());
   * ```
   */
  rotatedAabbOf(): AbsRect {
    const { absWidth, absHeight } = this.absRect;
    return rotatedAabb(this.absTransform, { absLeft: 0, absTop: 0, absWidth, absHeight });
  }

  /**
   * 자신을 부모로 하는 직계 프레임 엔진 중 ID가 일치하는 것을 반환한다.
   * FrameEngineParent 인터페이스를 구현.
   */
  findFrameEngineById(id: string): FrameEngine | undefined {
    return this._childEngines.find(
      (e): e is FrameEngine => e instanceof FrameEngine && e.data.id === id,
    );
  }

  /**
   * 이 프레임의 자식 엔진 중 ID가 일치하는 엔진을 재귀적으로 검색한다.
   *
   * FrameEngine, TextFrameEngine, ImageEngine, TableEngine 모두 검색 대상이다.
   * 테이블 셀 내부 프레임도 재귀적으로 순회한다.
   *
   * @param id - 검색할 엔진 ID
   * @returns 일치하는 엔진 또는 undefined
   */
  findEngineById(id: string): FrameEngine | TextFrameEngine | ImageEngine | TableEngine | undefined {
    if (this._data.id === id) return this;

    for (const ce of this._childEngines) {
      if (ce instanceof TextFrameEngine && ce.id === id) return ce;
      if (ce instanceof ImageEngine && ce.id === id) return ce;
      if (ce instanceof TableEngine && ce.data.id === id) return ce;
    }

    for (const ce of this._childEngines) {
      if (ce instanceof FrameEngine) {
        const found = ce.findEngineById(id);
        if (found) return found;
      }
      if (ce instanceof TableEngine) {
        for (const rowEngine of ce.rowEngines) {
          for (const cellEngine of rowEngine.cellEngines) {
            const cellFrame = cellEngine.frameEngine;
            if (cellFrame) {
              const found = cellFrame.findEngineById(id);
              if (found) return found;
            }
          }
        }
      }
    }

    return undefined;
  }

  /**
   * 이 프레임와 하위 트리에서 특정 역할(`role`)을 가진 모든 프레임 엔진을 검색한다.
   *
   * @param role - 검색할 프레임 역할
   * @returns 일치하는 프레임 엔진 배열
   */
  findFrameEnginesByRole(role: FrameRole): FrameEngine[] {
    const results: FrameEngine[] = [];
    if (this.role === role) results.push(this);

    for (const ce of this._childEngines) {
      if (ce instanceof FrameEngine) {
        results.push(...ce.findFrameEnginesByRole(role));
      }
      if (ce instanceof TableEngine) {
        for (const rowEngine of ce.rowEngines) {
          for (const cellEngine of rowEngine.cellEngines) {
            const cellFrame = cellEngine.frameEngine;
            if (cellFrame) {
              results.push(...cellFrame.findFrameEnginesByRole(role));
            }
          }
        }
      }
    }

    return results;
  }

  /**
   * 자식 엔진 목록을 설정한다.
   * 엔진 트리를 구축할 때 호출.
   *
   * @param engines - 자식 엔진 배열
   */
  set childEngines(engines: (FrameEngine | ImageEngine | TextFrameEngine | TableEngine)[]) {
    if (this._childEngines === engines) return;
    this._childEngines = engines;
    this._generation++;
  }

  /** 자식 엔진 목록 */
  get childEngines(): (FrameEngine | ImageEngine | TextFrameEngine | TableEngine)[] {
    return this._childEngines;
  }

  /** 자식 프레임 엔진만 필터링하여 반환 (overlayElements 계산용) */
  get childFrameEngines(): FrameEngine[] {
    return this._childEngines.filter((e): e is FrameEngine => e instanceof FrameEngine);
  }

  /**
   * 자식 프레임의 부모-로컬 최대 right(mm) — 리사이즈 최소 폭 게이트의 단일 소스
   * (FRAME_HISTORY.md § 2.2 I-1 / V2-16).
   *
   * 회전 자식은 스켈레톤 absRect가 과소 포함하므로 `rotatedAabbOf()`(쿼드 AABB,
   * 페이지 절대)로 판정하고, 비회전 자식은 `absLeft + absWidth`로 판정한다. 둘 다
   * 부모 절대 원점을 감산해 부모-로컬 right로 강등한다 — 편집 계층이 이 산술을
   * 재계산하던 것을 엔진으로 끌어올린다.
   *
   * @returns 부모-로컬 mm 최대 right (자식 프레임이 없으면 0)
   */
  get childMinRightMm(): number {
    let maxRightMm = 0;
    const frameAbsLeft = this.absLeft;
    for (const child of this.childFrameEngines) {
      let childRightMm: number;
      if (child.rotation !== undefined) {
        const aabb = child.rotatedAabbOf();
        childRightMm = (aabb.absLeft - frameAbsLeft) + aabb.absWidth;
      } else {
        childRightMm = (child.absLeft - frameAbsLeft) + child.absWidth;
      }
      if (childRightMm > maxRightMm) maxRightMm = childRightMm;
    }
    return maxRightMm;
  }

  /**
   * 자식 프레임의 부모-로컬 최대 bottom(mm) — 리사이즈 최소 높이 게이트의 단일 소스
   * (FRAME_HISTORY.md § 2.2 I-1 / V2-16).
   *
   * `childMinRightMm`과 동일 계약 — 회전 자식은 `rotatedAabbOf()`, 비회전 자식은
   * `absTop + absHeight`로 판정하고 부모 절대 원점을 감산한다.
   *
   * @returns 부모-로컬 mm 최대 bottom (자식 프레임이 없으면 0)
   */
  get childMinBottomMm(): number {
    let maxBottomMm = 0;
    const frameAbsTop = this.absTop;
    for (const child of this.childFrameEngines) {
      let childBottomMm: number;
      if (child.rotation !== undefined) {
        const aabb = child.rotatedAabbOf();
        childBottomMm = (aabb.absTop - frameAbsTop) + aabb.absHeight;
      } else {
        childBottomMm = (child.absTop - frameAbsTop) + child.absHeight;
      }
      if (childBottomMm > maxBottomMm) maxBottomMm = childBottomMm;
    }
    return maxBottomMm;
  }

  /** 그리드 계산기 (자식 프레임 배치용) */
  get gridCalculator(): GridCalculatorEngine | null {
    return this._gridCalculator;
  }

  /** 그리드 계산기를 설정한다. */
  set gridCalculator(calc: GridCalculatorEngine | null) {
    this._gridCalculator = calc;
    this._generation++;
  }

  /** document 타입 여부 (항상 false) */
  get isDocument(): boolean {
    return false;
  }

  /**
   * 이 프레임와 자식 요소들의 printPostData를 생성한다.
   * z-index 오름차순으로 자식을 정렬하여 반환한다.
   */
  get printPostData(): PrintPostData[] {
    return this._buildPrintPostData(1);
  }

  private _buildPrintPostData(inheritedOpacity: number): PrintPostData[] {
    if (this._dirty) throw createDirtyError('FrameEngine');
    // V-4: 숨김 프레임은 자기 엔트리(테두리·배경 포함)와 하위 전체를 조립하지
    // 않는다. 이 한 곳의 가드가 PageEngine/DocumentEngine/걸침 스니펫 모든 인쇄
    // 소비자를 커버한다 (docs/ENGINE.md §16).
    if (this._data.visible === false) return [];
    const data: PrintPostData[] = [];

    const doc = this._findPageEngine();
    const colorRegistry = doc?._colorRegistry;
    const inkManager = doc?.inkManager;

    const selfOpacity = this._data.opacity ?? 1;
    const effectiveOpacity = clampOpacityUnit(inheritedOpacity * selfOpacity);
    const hasOpacity = effectiveOpacity < 1 - 1e-9;

    const rect = this.absRect;
    const selfTransform = this.absTransform;
    const rotated = isPrintRotated(selfTransform);
    // 계약 (docs/ENGINE.md § 13.3): 회전이 있으면 rect.x/y = T·로컬 (0,0)
    // — 프레임 로컬 원점의 P 좌표. absTransform은 프레임-로컬 입력이므로 (0,0)을
    // 적용한다 (absRect 절대 원점을 적용하면 조상 병진 이중 적용).
    // 회전 없으면 기존 절대 원점 (byte-identical).
    const entryOrigin = rotated
      ? applyTransform(selfTransform, 0, 0)
      : { x: rect.absLeft, y: rect.absTop };
    const selfRotation = rotated ? resolvePrintRotationField(selfTransform) : undefined;
    if (this.isLine) {
      const resolved = this.resolvedLineStyle;
      const lineStyle = this._data.lineStyle;
      const { cmyk: strokeCmyk, colorSpec } = resolveOptionalPrintPaint(colorRegistry, resolved.strokeColor, {
        ...(lineStyle?.strokeTint !== undefined ? { tint: lineStyle.strokeTint } : {}),
        ...(lineStyle?.strokeOverprint !== undefined ? { overprint: lineStyle.strokeOverprint } : {}),
        isTextOrLine: true,
        ...(inkManager !== undefined ? { inkManager } : {}),
      });
      data.push({
        color: strokeCmyk,
        ...(colorSpec !== undefined ? { colorSpec } : {}),
        ...(hasOpacity ? { opacity: effectiveOpacity } : {}),
        data: this.extractData,
        rect: {
          x: entryOrigin.x,
          y: entryOrigin.y,
          width: rect.absWidth,
          height: rect.absHeight,
        },
        ...(selfRotation !== undefined && Math.abs(selfRotation) >= 1e-9
          ? { rotation: selfRotation }
          : {}),
      });
      return data;
    }

    const rawBorder = this._data.borderColor;
    const rawBg = this._data.backgroundColor;
    const hasVisibleBorder =
      (this._data.borderStyle as string) !== "none" &&
      (this._data.shape === "ellipse"
        ? isPositiveFiniteNumber(this.effectiveEllipseStrokeWidthMm)
        : isPositiveFiniteNumber(this._data.borderTopWidth) ||
          isPositiveFiniteNumber(this._data.borderRightWidth) ||
          isPositiveFiniteNumber(this._data.borderBottomWidth) ||
          isPositiveFiniteNumber(this._data.borderLeftWidth));
    const borderPaint = hasVisibleBorder
      ? resolveOptionalPrintPaint(colorRegistry, rawBorder, {
          ...(this._data.borderTint !== undefined ? { tint: this._data.borderTint } : {}),
          ...(this._data.borderOverprint !== undefined ? { overprint: this._data.borderOverprint } : {}),
          isTextOrLine: true,
          ...(inkManager !== undefined ? { inkManager } : {}),
        })
      : undefined;
    const borderColorSpec = borderPaint?.colorSpec;
    const borderCmyk = borderPaint?.cmyk;
    const backgroundPaint = resolveOptionalPrintPaint(colorRegistry, rawBg, {
      ...(this._data.backgroundTint !== undefined ? { tint: this._data.backgroundTint } : {}),
      ...(this._data.backgroundOverprint !== undefined ? { overprint: this._data.backgroundOverprint } : {}),
      isTextOrLine: false,
      ...(inkManager !== undefined ? { inkManager } : {}),
    });
    data.push({
      color: borderCmyk,
      ...(borderColorSpec !== undefined ? { colorSpec: borderColorSpec } : {}),
      backgroundColor: backgroundPaint.cmyk,
      ...(backgroundPaint.colorSpec !== undefined ? { backgroundColorSpec: backgroundPaint.colorSpec } : {}),
      backgroundOpacity: FrameEngine.normalizeOpacity(this._data.backgroundOpacity) ?? 1,
      ...(hasOpacity ? { opacity: effectiveOpacity } : {}),
      data: this.extractData,
      rect: {
        x: entryOrigin.x,
        y: entryOrigin.y,
        width: rect.absWidth,
        height: rect.absHeight,
      },
      ...(selfRotation !== undefined && Math.abs(selfRotation) >= 1e-9
        ? { rotation: selfRotation }
        : {}),
    });

    const sorted = [...this._childEngines].sort((a, b) => {
      const az = a instanceof FrameEngine ? a.zIndex : 0;
      const bz = b instanceof FrameEngine ? b.zIndex : 0;
      return az - bz;
    });
    // 자식 이미지에 전달할 콘텐츠 클리핑 반경/타원 shape — omit-when-zero/undefined
    // (모두 0이면 undefined를 전달해 PrintPostData에서 키가 생략된다).
    const contentRadii = this.contentCornerRadii;
    const clipBorderRadius = hasNonZeroCornerRadius(contentRadii)
      ? contentRadii
      : undefined;
    const clipShape = this.isEllipse ? ('ellipse' as const) : undefined;
    const appendWithOpacity = (items: PrintPostData[]): void => {
      if (!hasOpacity) {
        data.push(...items);
        return;
      }
      for (const item of items) {
        const nextOpacity = item.opacity !== undefined
          ? clampOpacityUnit(item.opacity * effectiveOpacity)
          : effectiveOpacity;
        data.push({
          ...item,
          ...(nextOpacity < 1 - 1e-9 ? { opacity: nextOpacity } : {}),
        });
      }
    };
    for (const child of sorted) {
      if (child instanceof FrameEngine) data.push(...child._buildPrintPostData(effectiveOpacity));
      else if (child instanceof TextFrameEngine) appendWithOpacity(child.printPostData);
      else if (child instanceof ImageEngine) {
        appendWithOpacity(child.buildPrintPostData(this.contentAbsRect, clipBorderRadius, clipShape, {
          ...(colorRegistry !== undefined ? { colorRegistry } : {}),
          ...(inkManager !== undefined ? { inkManager } : {}),
        }));
      }
      else if (child instanceof TableEngine) {
        appendWithOpacity(child.printPostData);
      }
    }

    return data;
  }

  private _findPageEngine(): PageEngine | null {
    let p: FrameEngineParent = this._parent;
    while (!(p instanceof PageEngine)) {
      if (p instanceof FrameEngine) {
        p = p.parent;
      } else if (p instanceof TableCellEngine) {
        const owner = p.parentFrame;
        if (!owner) return null;
        p = owner.parent;
      } else {
        return null;
      }
    }
    return p;
  }

  /**
   * 자식 데이터를 설정한다.
   *
   * `data` setter는 프레임 자체 속성만 담당하고, 자식 데이터는 이 setter가 담당한다.
   * `_data.children`을 읽지 않아 "no children in `_data`" 원칙을 유지한다.
   *
   * @param data - 자식 프레임 배열, 또는 단일 컨텐츠(textFrame/image/table)
   */
  set childrenData(data: FrameData[] | TextFrameData | TextData | ImageData | TableData | undefined) {
    this._childrenData = data;
    this._dirty = true;
  }

  get childrenData(): FrameData[] | TextFrameData | TextData | ImageData | TableData | undefined {
    return this._childrenData;
  }

  /**
   * 이 프레임의 자식 엔진 트리를 `childrenData` setter로 주입된 데이터에서 재구축한다.
   *
   * PageEngine._buildTree()가 최상위 프레임에 대해 호출하며,
   * 내부적으로 재귀적으로 자식 프레임의 layout()을 호출한다.
   * 기존 content 엔진(TextFrameEngine, ImageEngine, TableEngine)은 id 매칭으로 보존한다.
   *
   * @param ctx - 트리 구축 컨텍스트 (prevContentEnginesByFrameId, newEnginesCreated)
   * @param childrenData - (deprecated) 자식 데이터. 전달 시 `childrenData` setter 호출. 생략 시 기존 값 사용.
   * @param resources - 엔진 리소스 (ppm, fontLoader, colorRegistry)
   * @param docStyle - 문서 기본 스타일 (paragraphStyle, textStyle)
   */
  layout(
    ctx: FrameBuildContext,
    childrenData?: FrameData[] | TextFrameData | TextData | ImageData | TableData | undefined,
    resources?: EngineResources,
    docStyle?: { paragraphStyle: ParagraphStyle; textStyle: TextStyle; styles?: NamedStyles },
  ): void {
    if (this._parent === null || this._parent === undefined) {
      throw createNoParentError('FrameEngine', 'appendChildFrameEngine');
    }
    if (childrenData !== undefined) {
      this._childrenData = childrenData;
    }
    if (resources) this._resources = resources;
    if (docStyle) this._docStyle = docStyle;
    if (!this._resources || !this._docStyle) return;

    const frameData = this._data;
    const parent = this._parent;

    const inheritStyle = this._buildInheritStyle(parent);
    const parentGc = parent.gridCalculator;
    const isStatic = frameData.position !== 'absolute';
    const columns = isStatic && parentGc
      ? parentGc.columnWidth.slice(frameData.left, frameData.left + frameData.width)
      : [frameData.width];
    const gap = isStatic && parentGc
      ? parentGc.gaps.slice(frameData.left, frameData.left + frameData.width - 1)
      : [];
    const gcOptions: GridCalculatorEngineOptions = {
      width: this._declaredAbsWidth(),
      height: this._declaredAbsHeight(),
      paddingTop: frameData.paddingTop,
      paddingBottom: frameData.paddingBottom,
      paddingLeft: frameData.paddingLeft,
      paddingRight: frameData.paddingRight,
      columns,
      gap,
      paragraphStyle: this._docStyle!.paragraphStyle,
      textStyle: this._docStyle!.textStyle,
      isFrame: true,
    };

    const existingGc = this._gridCalculator;
    if (existingGc && this._gcParamsEqual(existingGc, gcOptions)) {
      // 파라미터 동일 → GC 재사용, _calcColumnGridCoords 재실행 스킵
    } else {
      this._gridCalculator = GridCalculatorEngine.create(gcOptions, this._resources!.ppm);
    }

    if (this._childrenData === undefined) {
      // children 미주입(undefined)은 기존 childEngines를 유지한다 —
      // DOM `_rawData()`는 children을 의도적으로 제외하므로(엔진-우선 원칙),
      // children 없는 재주입이 이미 구축된 textFrame 엔진(스레드 프레임 포함)을
      // 소거하면 안 된다. 명시적 소거는 children: [] 주입으로 수행한다 —
      // 빈 배열은 이 가드를 통과해 아래 경로에서 childEngines를 소거한다.
      this._dirty = false;
      return;
    }

    const prevContentEngines = this._childEngines.filter(
      e => !(e instanceof FrameEngine),
    ) as (ImageEngine | TextFrameEngine | TableEngine)[];
    if (prevContentEngines.length === 0 && frameData.id) {
      const fromMap = ctx.prevContentEnginesByFrameId.get(frameData.id);
      if (fromMap) prevContentEngines.push(...fromMap);
    }

    const childEngines: (FrameEngine | ImageEngine | TextFrameEngine | TableEngine)[] = [];

    if (Array.isArray(this._childrenData)) {
      for (const childFrameData of this._childrenData) {
        const childBE = this._buildChildFrameEngine(childFrameData, ctx);
        childEngines.push(childBE);
      }
    } else {
      const content = this._childrenData;
      if (content.type === 'text-frame' || content.type === 'text') {
        const paraData: TextFrameData = content.type === 'text'
          ? { type: 'text-frame', id: content.id, content: content.content, column: 1, gap: 0, paragraphStyle: content.paragraphStyle, textStyle: content.textStyle }
          : content;
        const pe = this._buildTextFrameEngine(paraData, inheritStyle, ctx);
        childEngines.push(pe);
      } else if (content.type === 'image') {
        const ie = this._buildImageEngine(content, prevContentEngines, ctx);
        childEngines.push(ie);
      } else if (content.type === 'table') {
        const te = this._buildTableEngine(content, ctx);
        childEngines.push(te);
      }
    }

    this._childEngines = childEngines;
    this._generation++;
    this._dirty = false;

    // 선언 기하로 재구축한 직후 스팬 오버라이드를 자기 상태로 다시 적용한다 —
    // DOM 드리븐 재레이아웃(드래그/선택/속성 변경)이 스팬을 조용히 해제하면
    // 다음 문서 레이아웃까지 시각 상태가 어긋난다(§7.1-②, C-4).
    if (this._crossPageSpan || this._transientSizeOverride) {
      this._syncGridCalculatorForSpan();
      this._syncContentEnginesForSpan();
    }
  }

  /** 걸침 렌더 오버라이드 (`null`이면 비걸침). */
  get crossPageSpan(): CrossPageSpanOverride | null {
    return this._crossPageSpan;
  }

  /**
   * 스팬 활성 시 현재 연속 공간 GC 옵션, 비활성이면 `null`.
   *
   * DOM `refreshCrossPageLayout`이 엔진 GC와 다른 `_model` 인스턴스를 가리킬
   * 때(재구축으로 갈라진 경우) 같은 공식으로 동기화하기 위한 단일 소스다.
   */
  get activeSpanGridOptions(): GridCalculatorEngineOptions | null {
    const override = this._transientSizeOverride ?? this._crossPageSpan;
    return override ? this._spanGridOptions(override) : null;
  }

  /**
   * 걸침 렌더 오버라이드를 적용/해제한다 (§9.1).
   *
   * 동일 오버라이드는 no-op. 변경 시 `_generation++`(캐시 무효화)만 수행하고
   * `_dirty`는 세우지 않는다 — 스냅숏 경계는 커밋 경로가 소유한다.
   *
   * @returns 실제로 변경되었으면 true
   */
  applyCrossPageSpan(span: CrossPageSpanOverride | null, ctx?: FrameBuildContext): boolean {
    if (spanOverrideEqual(this._crossPageSpan, span)) return false;
    this._crossPageSpan = span;
    if (span === null) {
      this._spanForeignOverlays = null;
    }
    // `_transientSizeOverride`(비스팬 착지 크기)와의 상호 배타성 복원 — 비스팬 단일 면
    // 착지에서 transient가 남은 채 스팬으로 전환되면 `absWidth`/`absHeight`가 stale
    // 착지 크기를 반환해 오버랩 기하가 어긋난다(잔상).
    this._transientSizeOverride = null;
    this._generation++;
    this._syncGridCalculatorForSpan();
    this._syncContentEnginesForSpan(ctx);
    return true;
  }

  /**
   * 비걸침 크로스페이지 이동 드래그의 "착지 크기" 임시 오버라이드를 적용/해제한다.
   *
   * 스팬 오버라이드와 동일한 그리드·콘텐츠 재래핑 파이프라인을 쓰되 `_crossPageSpan`
   * 은 건드리지 않는다 — 크기(`absWidth`/`absHeight`)만 목표 기하로 바꾸고 위치·라우팅·
   * 스팬 reverse는 선언값을 유지한다. `_crossPageSpan`이 활성(스팬 프레임)이면 호출되지
   * 않아야 하며, 커밋/ESC 전에 반드시 null로 해제된다.
   *
   * @param override - 착지 크기 오버라이드(단일 면). null이면 선언 기하로 복원.
   * @returns 실제로 변경되었으면 true
   */
  applyTransientSize(override: CrossPageSpanOverride | null): boolean {
    if (spanOverrideEqual(this._transientSizeOverride, override)) return false;
    this._transientSizeOverride = override;
    this._generation++;
    this._syncGridCalculatorForSpan();
    this._syncContentEnginesForSpan();
    return true;
  }

  /**
   * 스팬 프레임의 텍스트 오버레이 문맥을 **논리 소유 면**의 foreign overlay로
   * 재동기화한다(B-43 문제 B — 제스처 중 소유 면 전환).
   *
   * `_syncTextFrameForSpan`이 주입한 `overlayElements`는 물리 부모(원래 면)의
   * 형제·foreign을 합치므로, 소유 면이 전환된 스팬 프레임에서는 형제 좌표가
   * 혼합 공간(물리 부모 로컬 vs 소유 면 로컬)이 된다. 문서 엔진이 논리 소유 면의
   * foreign overlay(`TransientOverlay` — 이미 소유 면 좌표로 병진)를 전달하면
   * 이 메서드가 이를 텍스트 자식의 유일한 오버레이로 재주입한다.
   *
   * @param overlays - 논리 소유 면의 foreign overlay 목록(소유 면 좌표 병진 완료)
   * @returns 텍스트 자식 오버레이 문맥을 실제로 갱신했는지 여부
   */
  applySpanForeignOverlays(overlays: readonly FrameEngine[]): boolean {
    const next = [...overlays];
    const refChanged = this._spanForeignOverlays === null
      || next.length !== this._spanForeignOverlays.length
      || next.some((o, i) => o !== this._spanForeignOverlays![i]);
    this._spanForeignOverlays = next;
    if (refChanged) this._generation++;
    let changed = false;
    for (const child of this._childEngines) {
      if (child instanceof TextFrameEngine) {
        const inheritStyle = this._buildInheritStyle(this._parent);
        const inheritWithStyle = foldNamedStyle(inheritStyle, child.data.styleName, this._namedStyles);
        child.updateOverlayContext(
          next,
          this.absRect,
          {
            ...inheritWithStyle,
            parentHeight: this.absHeight,
            parentWidth: this.absWidth,
          },
          this.absTransformS,
        );
        child.layoutText();
        changed = true;
      }
    }
    return changed;
  }

  /**
   * reverse→forward(소유 면 복귀) 전환 시 잔류 reverse overlay를 소거하고,
   * 정방향 `overlayElements`(부모 foreignOverlays + 형제 기반)로 텍스트를
   * 재동기화한다.
   *
   * `applySpanForeignOverlays([])`는 텍스트에 **빈 목록**을 주입해 정방향
   * foreignOverlays를 잃게 하므로 사용하지 않는다 — 여기서는 `_spanForeignOverlays`를
   * null로 비운 뒤(→ `isSpanReverse` false → `overlayElements`가 부모 foreignOverlays로
   * 폴백) 그 결과를 재주입한다. 정방향 상태(`_spanForeignOverlays`가 이미 null)면
   * no-op이다.
   *
   * @returns 텍스트 자식 오버레이 문맥을 실제로 갱신했는지 여부
   */
  clearSpanForeignOverlays(): boolean {
    if (this._spanForeignOverlays === null) return false;
    this._spanForeignOverlays = null;
    this._generation++;
    let changed = false;
    for (const child of this._childEngines) {
      if (child instanceof TextFrameEngine) {
        const inheritStyle = this._buildInheritStyle(this._parent);
        const inheritWithStyle = foldNamedStyle(inheritStyle, child.data.styleName, this._namedStyles);
        child.updateOverlayContext(
          this.overlayElements,
          this.absRect,
          {
            ...inheritWithStyle,
            parentHeight: this.absHeight,
            parentWidth: this.absWidth,
          },
          this.absTransformS,
        );
        child.layoutText();
        changed = true;
      }
    }
    return changed;
  }

  /**
   * 크로스페이지 드래그 중 이 프레임(소비자)의 오버랩 후보 뷰를 설정한다.
   *
   * `overlayElements` getter가 물리 부모의 형제/foreign 대신 이 목록을 소비하도록
   * 한다. `_generation++`로 `overlayElements` 메모이제이션 캐시(자기 generation 키)를
   * 무효화한다. 드래그 종료/취소/드롭 시 `clearTransientConsumerOverlays()`로 해제.
   *
   * @param overlays - 타깃 페이지 후보의 `TransientOverlay`(소스 페이지 로컬 rect)
   * @returns 없음
   */
  setTransientConsumerOverlays(overlays: FrameEngine[]): void {
    this._transientConsumerOverlays = overlays;
    this._generation++;
  }

  /**
   * 크로스페이지 드래그 소비자 오버랩 후보 뷰를 해제한다.
   *
   * `overlayElements` getter가 다시 물리 부모(형제/foreign) 기반으로 폴백하도록
   * 한다. 이미 해제된 상태(null)면 no-op이다.
   *
   * @returns 실제로 해제되었는지 여부
   */
  clearTransientConsumerOverlays(): boolean {
    if (this._transientConsumerOverlays === null) return false;
    this._transientConsumerOverlays = null;
    this._generation++;
    return true;
  }

  /**
   * `gridCalculator`를 현재 상태의 그리드로 **in-place** 갱신한다.
   *
   * `frameEl._model === engine.gridCalculator` 참조 동일성을 보존해야 DOM
   * (`text-frame.element.ts`의 `parentModel` 조회)이 같은 인스턴스를 계속 본다.
   */
  private _syncGridCalculatorForSpan(): void {
    const gcOptions = this._spanGridOptions(this._transientSizeOverride ?? this._crossPageSpan);
    if (this._gridCalculator) {
      this._gridCalculator.data = gcOptions;
    } else {
      this._gridCalculator = GridCalculatorEngine.create(gcOptions, this._resources?.ppm);
    }
  }

  /**
   * 현재(스팬 활성/비활성) 상태의 GC 옵션 — 그리드 구성의 단일 소스.
   *
   * 스팬 활성 시 **연속 공간 그리드**(rev 7): 스팬 렌더 사각형 위에 균등 단을
   * 얹는다. 면 경계 거터와 면별 그리드 단폭은 콘텐츠 기하에서 완전히 제거된다
   * (C-2 기하 레벨 — 콘텐츠는 걸침 여부를 알 수 없다).
   * - static: `totalColumns` 균등 단 + 소유 면 그리드 gap 1개 값을 균일 적용
   * - absolute: `[spanWidthMm]` 1단 (비걸침 absolute와 동일 구성)
   *
   * 비활성 시 `layout()`의 선언 공식과 동일하다.
   *
   * @param span - 현재 오버라이드 (`null`이면 선언 기하)
   * @returns GridCalculatorEngine 생성/갱신 옵션
   */
  private _spanGridOptions(span: CrossPageSpanOverride | null): GridCalculatorEngineOptions {
    const frameData = this._data;
    const parentGc = this._parent.gridCalculator;
    const isStatic = (frameData.position ?? 'static') !== 'absolute';
    const padding = {
      paddingTop: frameData.paddingTop,
      paddingBottom: frameData.paddingBottom,
      paddingLeft: frameData.paddingLeft,
      paddingRight: frameData.paddingRight,
    };
    const style = {
      paragraphStyle: this._docStyle?.paragraphStyle ?? {},
      textStyle: this._docStyle?.textStyle ?? {},
    };

    if (!span) {
      return {
        width: this._declaredAbsWidth(),
        height: this._declaredAbsHeight(),
        ...padding,
        ...style,
        columns: isStatic && parentGc
          ? parentGc.columnWidth.slice(frameData.left, frameData.left + frameData.width)
          : [frameData.width],
        gap: isStatic && parentGc
          ? parentGc.gaps.slice(frameData.left, frameData.left + frameData.width - 1)
          : [],
        isFrame: true,
      };
    }

    const base = {
      width: span.spanWidthMm,
      height: span.spanHeightMm,
      ...padding,
      ...style,
      isFrame: true,
    };
    if (isStatic && span.totalColumns !== undefined) {
      // number 컬럼 경로가 (spanWidth − 패딩 − Σgap)을 N등분 — 균등 단.
      const gapValue = parentGc && parentGc.gaps.length > 0 ? parentGc.gaps[0] : 0;
      return { ...base, columns: Math.max(1, Math.floor(span.totalColumns)), gap: gapValue };
    }
    return {
      ...base,
      columns: isStatic && parentGc
        ? parentGc.columnWidth.slice(frameData.left, frameData.left + frameData.width)
        : [span.spanWidthMm],
      gap: isStatic && parentGc
        ? parentGc.gaps.slice(frameData.left, frameData.left + frameData.width - 1)
        : [],
    };
  }

  /** 스팬 오버라이드를 무시한 선언 기하 폭. */
  private _declaredAbsWidth(): number {
    if (this._data.position === 'absolute') return this._data.width;
    const gc = this._parent.gridCalculator;
    if (!gc) return 0;
    return gc.columnSpanWidthMm(this._data.left, this._data.width);
  }

  /** 스팬 오버라이드를 무시한 선언 기하 높이 (`absHeight`와 동일 공식). */
  private _declaredAbsHeight(): number {
    if (this._autoHeightOverride !== null) return this._autoHeightOverride;
    if (this._data.position === 'absolute') return this._data.height;
    const gc = this._parent.gridCalculator;
    if (!gc) return 0;
    if ((this._parent as { isTableCellEngine?: boolean }).isTableCellEngine) {
      return Math.max(0, gc.contentHeight);
    }
    const relTopOffset = (gc.columnCoords[this._data.left]?.y1 ?? 0) + gc.lineHeight * this._data.top - this._parent.paddingTop;
    return gc.clampedLineSpanHeightMm(this._data.height, relTopOffset);
  }

  /** 콘텐츠 엔진 동기화 — 이미지 재빌드 금지, 표는 셀 프레임 재구축(§7.1-②-e). */
  private _syncContentEnginesForSpan(ctx?: FrameBuildContext): void {
    for (const child of this._childEngines) {
      if (child instanceof TextFrameEngine) {
        this._syncTextFrameForSpan(child);
      } else if (child instanceof ImageEngine) {
        child.contentAbsRect = this.contentAbsRect;
        child.contentCornerRadii = this.contentCornerRadii;
        child.clipShape = this.isEllipse ? 'ellipse' : null;
        child.absTransform = this.absTransformS;
        child.layout();
      } else if (child instanceof TableEngine) {
        const prevCells = ctx?.prevCellFrameEnginesById ?? child.collectPrevCellFrameEngines();
        child.layout();
        child.buildCellFrameEngines(this, {
          prevContentEnginesByFrameId: new Map(),
          prevCellFrameEnginesById: prevCells,
          newEnginesCreated: false,
        });
        this.syncAutoHeightFromTable(child);
      }
    }
  }

  /** 텍스트 자식의 단/간격/상속 폭을 해석 기하로 재주입한다 (§9.2). */
  private _syncTextFrameForSpan(pe: TextFrameEngine): void {
    const gc = this._gridCalculator;
    if (!gc) return;
    const { column, gap } = this._spanTextGeometry(gc);
    const inheritStyle = this._buildInheritStyle(this._parent);
    const inheritWithStyle = foldNamedStyle(inheritStyle, pe.data.styleName, this._namedStyles);
    pe.data = {
      ...pe.data,
      column,
      gap,
      inheritStyle: {
        ...inheritWithStyle,
        parentHeight: this.absHeight,
        parentWidth: this.absWidth,
      },
      overlayEngines: this.overlayElements,
      parentAbsRect: this.absRect,
      absTransform: this.absTransformS,
      ...(this._namedStyles !== undefined && { styles: this._namedStyles }),
      resources: this._resources ?? pe.data.resources,
      parentFrame: this,
    };
    pe.layoutStructure();
    pe.layoutText();
  }

  /**
   * 해석 폭 위의 단 구성을 결정한다 (§9.2).
   *
   * 그리드 정렬 단(선언 `column` 없음)은 GC의 연속 균등 단을 그대로 쓰고,
   * 사용자 지정 단 수(예: 1단 제목)는 해석 폭을 등분해 유지하며,
   * 사용자 지정 폭 배열은 비율을 보존해 스케일링한다.
   */
  private _spanTextGeometry(gc: GridCalculatorEngine): { column: number | number[]; gap: number | number[] } {
    const declared = this._declaredTextGeometry;
    const declaredColumn = declared?.column;
    if (typeof declaredColumn === 'number') {
      const n = Math.max(1, Math.floor(declaredColumn));
      if (n === 1) return { column: [gc.editableWidth], gap: [] };
      const gapValue = typeof declared?.gap === 'number' ? declared.gap : 0;
      return {
        column: Array.from({ length: n }, () => gc.editableWidth / n),
        gap: Array.from({ length: n - 1 }, () => gapValue),
      };
    }
    if (Array.isArray(declaredColumn)) {
      const total = declaredColumn.reduce((a, b) => a + b, 0);
      const scale = total > 0 ? gc.editableWidth / total : 1;
      return {
        column: declaredColumn.map(w => w * scale),
        gap: Array.isArray(declared?.gap) ? [...declared.gap] : [],
      };
    }
    return { column: [...gc.columnWidth], gap: [...gc.gaps] };
  }

  /**
   * 자식 `TextFrameElement`가 부모 재빌드 없이 직접 `column`/`gap`/`data`를
   * 변경했을 때 선언 단 의도를 동기화한다(`extractData` 누락 방지).
   *
   * @param column - 선언 단 정의(`undefined`면 그리드 상속)
   * @param gap - 선언 단 간격(`undefined`면 그리드 상속)
   */
  public syncDeclaredTextGeometry(
    column: number | number[] | undefined,
    gap: number | number[] | undefined,
  ): void {
    this._captureDeclaredTextGeometry({ type: 'text-frame', content: '', column, gap });
  }

  /** 선언 단 의도를 메모한다(§9.5). 그리드 정렬이면 `undefined`로 정규화한다. */
  private _captureDeclaredTextGeometry(paraData: TextFrameData): void {
    const gc = this._gridCalculator;
    const column = paraData.column;
    // 비교 대상 2종(§9.2 이원 비교): ① 현시점 GC ② 선얭 단일 면 그리드 파생.
    // ①만 비교하면 "저장 폭 배열 + 이후 걸침 전환" 조합에서 커스텀 단으로
    // 오분류돼 D-3 연속 단 계약을 위반한다.
    const declaredGcWidths = this._declaredSinglePageColumns();
    const aligned = column === undefined
      || (Array.isArray(column) && gc !== null
        && (widthsEqual(column, gc.columnWidth) || widthsEqual(column, declaredGcWidths)));
    this._declaredTextGeometry = {
      column: aligned ? undefined : column,
      gap: aligned ? undefined : paraData.gap,
    };
  }

  /**
   * 선얭 단일 면 그리드의 단 폭 슬라이스 — 소유 면 페이지 그리드에서 프레임의
   * `left..left+width` 구간을 재파생한다(§9.2 비교 대상 ②).
   *
   * @returns 단 폭 배열 (파생 불가 시 빈 배열)
   */
  private _declaredSinglePageColumns(): number[] {
    const frameData = this._data;
    if ((frameData.position ?? 'static') === 'absolute') return [];
    const parentGc = this._parent.gridCalculator;
    if (!parentGc) return [];
    return parentGc.columnWidth.slice(frameData.left, frameData.left + frameData.width);
  }

  /**
   * 추출에서 선언 단 의도를 복원한다 (§9.5, D-18 — rev 7 B-30 일반화).
   *
   * `TextFrameEngine.extractData`는 항상 구체화된 `column`/`gap`을 반환하므로,
   * 이를 그대로 재주입하면 DOM 텍스트프레임 요소의 `column` 프로퍼티가 배열로
   * 구체화되어 **그리드 정렬(`column === undefined`)이 영구 소실**된다. rev 6까지
   * 이 가드는 `_crossPageSpan !== null`일 때만 작동해, 스팬→일반(수렴) 상태에서
   * 추출된 materialized 배열이 이동 커밋 재주입으로 유입되면 재스팬 후 모든
   * 레이아웃이 오염 배열을 기준으로 재스케일되어 텍스트가 소유 면 폭으로
   * 압축됐다(사용자 증상: 이동 후 텍스트 소유 면 제한, 재오픈하면 정상).
   * rev 7부터 **스팬 상태와 무관하게** 메모된 선언 의도로 항상 복원한다 —
   * 이동 왕복이 재주입 과정에서 그리드 정렬을 자가 치유한다.
   *
   * @param children - 추출된 자식 데이터
   * @returns 선언 단 의도로 치환된 자식 데이터
   */
  private _guardDeclaredTextGeometry(
    children: FrameData[] | TextFrameData | ImageData | TableData | undefined,
  ): FrameData[] | TextFrameData | ImageData | TableData | undefined {
    if (!this._declaredTextGeometry || !children) return children;
    if (Array.isArray(children) || children.type !== 'text-frame') return children;
    return {
      ...children,
      column: this._declaredTextGeometry.column,
      gap: this._declaredTextGeometry.gap,
    };
  }

  /**
   * 자식 FrameData로부터 FrameEngine을 구축하거나 재사용하고 layout()을 재귀 호출한다.
   * reparent(동일 id 프레임가 다른 컨테이너로 이동) 시 기존 부모에서 제거한다.
   */
  private _buildChildFrameEngine(
    childFrameData: FrameData,
    ctx: FrameBuildContext,
  ): FrameEngine {
    if (!childFrameData.id) {
      childFrameData = { ...childFrameData, id: generateEngineId() };
    }

    const existingFrame = this.findFrameEngineById(childFrameData.id ?? '');
    if (existingFrame) {
      const oldParent = existingFrame.parent;
      if (oldParent !== this) {
        this._removeFrameFromParent(existingFrame, oldParent);
      }
      existingFrame.data = childFrameData;
      existingFrame.parent = this;
    } else {
      ctx.newEnginesCreated = true;
    }
    const childFrameEngine = existingFrame ?? FrameEngine.create(childFrameData, this);

    childFrameEngine.childrenData = childFrameData.children;
    childFrameEngine.layout(ctx, undefined, this._resources!, this._docStyle!);
    return childFrameEngine;
  }

  /**
   * 기존 부모 엔진에서 프레임 엔진 참조를 제거한다 (reparent 시).
   */
  private _removeFrameFromParent(frame: FrameEngine, oldParent: FrameEngineParent): void {
    if (oldParent instanceof FrameEngine) {
      const children = oldParent.childEngines;
      const idx = children.indexOf(frame);
      if (idx >= 0) children.splice(idx, 1);
    } else if (oldParent instanceof PageEngine) {
      const idx = oldParent.childFrameEngines.indexOf(frame);
      if (idx >= 0) oldParent.childFrameEngines.splice(idx, 1);
    } else if (oldParent instanceof TableCellEngine) {
      if (oldParent.frameEngine === frame) oldParent.frameEngine = null;
    }
  }

  /**
   * 자식 프레임 엔진을 추가한다. 다른 부모에 속해 있던 프레임인 경우 reparent된다.
   */
  appendChildFrameEngine(frameEngine: FrameEngine): void {
    const oldParent = frameEngine.parent;
    if (oldParent !== this) {
      this._removeFrameFromParent(frameEngine, oldParent);
      frameEngine.parent = this;
    }
    this._childEngines = [...this._childEngines, frameEngine];
    this._appendChildFrameData(frameEngine.data);
    this._generation++;
    this._dirty = true;
  }

  /**
   * 자식 프레임 엔진을 제거한다.
   */
  removeChildFrameEngine(frameEngine: FrameEngine): void {
    const idx = this._childEngines.indexOf(frameEngine);
    if (idx < 0) return;
    this._childEngines = this._childEngines.filter((_, i) => i !== idx);
    if (frameEngine.data.id) {
      this._removeFrameDataFromChildren(frameEngine.data.id);
    }
    this._generation++;
    this._dirty = true;
  }

  /**
   * 컨텐츠 엔진(TextFrameEngine | ImageEngine | TableEngine)을 자식으로 추가한다.
   * 프레임는 단일 컨텐츠 또는 다중 자식 프레임만 가질 수 있다. 컨텐츠 엔진이 이미 자식에 있으면 교체한다.
   */
  appendChildContentEngine(engine: TextFrameEngine | ImageEngine | TableEngine): void {
    const existingContent = this._childEngines.find(e => !(e instanceof FrameEngine));
    if (existingContent) {
      this._childEngines = this._childEngines.map(e => e === existingContent ? engine : e);
    } else {
      this._childEngines = [...this._childEngines, engine];
    }
    this._generation++;
    this._dirty = true;
  }

  /**
   * 컨텐츠 엔진을 자식에서 제거한다.
   */
  removeChildContentEngine(engine: TextFrameEngine | ImageEngine | TableEngine): void {
    const idx = this._childEngines.indexOf(engine);
    if (idx < 0) return;
    this._childEngines = this._childEngines.filter((_, i) => i !== idx);
    this._generation++;
    this._dirty = true;
  }

  /**
   * 프레임 엔진을 다른 부모로 이동시킨다 (reparent).
   */
  reparentFrameEngine(frameEngine: FrameEngine, newParent: FrameEngineParent): void {
    const oldParent = frameEngine.parent;
    if (oldParent === newParent) return;
    const frameData = frameEngine.data;

    // oldParent의 _childrenData에서 제거
    if (oldParent instanceof PageEngine) {
      if (frameData.id) oldParent._removeFrameDataFromChildren(frameData.id);
    } else if (oldParent instanceof FrameEngine) {
      oldParent._removeFrameDataFromChildren(frameData.id ?? '');
    }

    // 엔진 트리 수정
    this._removeFrameFromParent(frameEngine, oldParent);
    frameEngine.parent = newParent;

    // newParent에 추가 (엔진 트리 + _childrenData)
    if (newParent instanceof PageEngine) {
      newParent.appendChildFrameEngine(frameEngine);
    } else if (newParent instanceof FrameEngine) {
      newParent.appendChildFrameEngine(frameEngine);
    } else if (newParent instanceof TableCellEngine) {
      newParent.frameEngine = frameEngine;
    }
    this._generation++;
    this._dirty = true;
  }

  /**
   * 이 프레임와 하위 요소들을 좌우/상하 반전한다.
   *
   * - `static` 프레임: `left`는 컬럼 인덱스, `width`는 컬럼 span.
   *   - 좌우: `left = columnCount - left - width`
   *   - 상하: `top = totalLines - top - height`
   * - `absolute` 프레임: `left`/`top`/`width`/`height` 모두 mm.
   *   - 부모가 document: `left = containerWidth - left - width`
   *   - 부모가 frame: `left = innerWidth - left - width`
   *
   * 보더/패딩 방향도 함께 교환한다. 자식도 재귀적으로 반전한다.
   *
   * @param axis - 반전 축
   * @param container - 부모 컨테이너 메트릭 (컬럼 수, 내부 mm 크기 등)
   * @param metricsById - 각 프레임 id별 mm 크기 map
   */
  flipLayout(
    axis: 'horizontal' | 'vertical' | 'both',
    container: {
      columns: number;
      heightLines: number;
      innerWidth: number;
      innerHeight: number;
      width: number;
      height: number;
      isDocument: boolean;
    },
    metricsById: Map<string, { absWidth: number; absHeight: number }>,
  ): void {
    if (this._data.lock) return;

    if (this._data.position === 'absolute') {
      const refWidth = container.isDocument ? container.width : container.innerWidth;
      const refHeight = container.isDocument ? container.height : container.innerHeight;
      if (axis === 'horizontal' || axis === 'both') {
        this._data = { ...this._data, left: refWidth - this._data.left - this._data.width };
      }
      if (axis === 'vertical' || axis === 'both') {
        this._data = { ...this._data, top: refHeight - this._data.top - this._data.height };
      }
    } else {
      if (axis === 'horizontal' || axis === 'both') {
        this._data = { ...this._data, left: container.columns - this._data.left - this._data.width };
      }
      if (axis === 'vertical' || axis === 'both') {
        this._data = { ...this._data, top: container.heightLines - this._data.top - this._data.height };
      }
    }

    // 보더/패딩 방향 교환
    if (axis === 'horizontal' || axis === 'both') {
      const tmpB = this._data.borderLeftWidth;
      this._data = { ...this._data, borderLeftWidth: this._data.borderRightWidth, borderRightWidth: tmpB };
      const tmpP = this._data.paddingLeft;
      this._data = { ...this._data, paddingLeft: this._data.paddingRight, paddingRight: tmpP };
    }
    if (axis === 'vertical' || axis === 'both') {
      const tmpB = this._data.borderTopWidth;
      this._data = { ...this._data, borderTopWidth: this._data.borderBottomWidth, borderBottomWidth: tmpB };
      const tmpP = this._data.paddingTop;
      this._data = { ...this._data, paddingTop: this._data.paddingBottom, paddingBottom: tmpP };
    }

    // 모서리 둥글기 대칭 이동 — 반전 축에 맞춰 코너를 스왑하고 omit-when-zero
    // 정규화를 유지한다 (flipBorderRadius는 직각이면 undefined 반환).
    if (this._data.borderRadius !== undefined) {
      const flipped = flipBorderRadius(this._data.borderRadius, axis);
      if (flipped === undefined) {
        const { borderRadius: _omitted, ...rest } = this._data;
        this._data = rest;
      } else {
        this._data = { ...this._data, borderRadius: flipped };
      }
    }

    // 자식 재귀 반전
    const injected = this._data.id ? metricsById.get(this._data.id) : undefined;
    const childContainer = {
      columns: this._data.width,
      heightLines: this._data.height,
      innerWidth: this._data.position === 'absolute'
        ? this._data.width - (this._data.paddingLeft ?? 0) - (this._data.paddingRight ?? 0)
        : (injected?.absWidth ?? this._data.width) - (this._data.paddingLeft ?? 0) - (this._data.paddingRight ?? 0),
      innerHeight: this._data.position === 'absolute'
        ? this._data.height - (this._data.paddingTop ?? 0) - (this._data.paddingBottom ?? 0)
        : (injected?.absHeight ?? this._data.height) - (this._data.paddingTop ?? 0) - (this._data.paddingBottom ?? 0),
      width: this._data.position === 'absolute' ? this._data.width : (injected?.absWidth ?? this._data.width),
      height: this._data.position === 'absolute' ? this._data.height : (injected?.absHeight ?? this._data.height),
      isDocument: false,
    };

    for (const child of this._childEngines) {
      if (child instanceof FrameEngine) {
        child.flipLayout(axis, childContainer, metricsById);
      } else if (child instanceof TextFrameEngine) {
        child.flipLayout(axis);
      } else if (child instanceof ImageEngine) {
        child.flipLayout(axis, childContainer.innerWidth, childContainer.innerHeight);
      }
    }

    // flipLayout은 전체 기하를 동기 완결하는 배치 연산이다(개별 setter pending 아님).
    // _dirty를 세우면 PageEngine.flipLayout이 반환하는 extractData가 DirtyPendingError로
    // throw한다 — dirty는 "개별 setter 미커밋" 표식으로만 사용한다.
    this._generation++;
  }

  /**
   * TextFrameData로부터 TextFrameEngine을 구축한다.
   * 기존 단락 엔진이 있을 때, 텍스트/컬럼/스타일/부모 기하가 불변이면
   * `data` setter(전체 리셋) 대신 `updateOverlayContext`(캐시 보존)를 사용한다.
   */
  private _buildTextFrameEngine(
    paraData: TextFrameData,
    inheritStyle: InheritStyle,
    ctx: FrameBuildContext,
  ): TextFrameEngine {
    if (!paraData.id) {
      paraData = { ...paraData, id: generateEngineId() };
    }
    this._captureDeclaredTextGeometry(paraData);
    const gc = this._gridCalculator;
    if (!gc) {
      throw new Error('FrameEngine.gridCalculator must be set before building TextFrameEngine');
    }
    const column = paraData.column ?? gc.columnWidth;
    const gap = paraData.gap ?? gc.gaps;

    const overlayEngines = this.overlayElements;
    // 문단 소비 좌표(parentAbsRect, char rect 등)는 지면 절대이므로 문단에는
    // 승격된 S-abs→P 변환을 주입한다 (docs/ENGINE.md § 13.2 —
    // T_para = T_frame ∘ Translate(−parentAbsRect.origin)).
    const parentAbsTransform = this.absTransformS;

    const inheritWithStyle = foldNamedStyle(inheritStyle, paraData.styleName, this._namedStyles);
    const newInheritStyle = {
      ...inheritWithStyle,
      parentHeight: this.absHeight,
      parentWidth: this.absWidth,
    };
    const parentAbsRect = this.absRect;
    const resources = this._resources!;

    const existingPara = this._childEngines.find(e => e instanceof TextFrameEngine);
    if (existingPara) {
      const pe = existingPara as TextFrameEngine;
      const oldData = pe.data;

      const structureUnchanged =
        oldData.content === paraData.content &&
        oldData.paragraphs === paraData.paragraphs &&
        oldData.styles === this._namedStyles &&
        oldData.column === column &&
        oldData.gap === gap &&
        oldData.paragraphStyle === paraData.paragraphStyle &&
        oldData.textStyle === paraData.textStyle &&
        oldData.styleName === paraData.styleName &&
        columnRulesEqual(oldData.columnRule, paraData.columnRule) &&
        inheritStyleFieldsEqual(oldData.inheritStyle, newInheritStyle);

      if (structureUnchanged) {
        pe.updateOverlayContext(overlayEngines, parentAbsRect, newInheritStyle, parentAbsTransform);
        pe.updateVariableContext(this._getPageVariableContext());
      } else {
        pe.data = {
          id: paraData.id,
          zIndex: paraData.zIndex,
          ...(paraData.styleName !== undefined && { styleName: paraData.styleName }),
          ...(paraData.paragraphs !== undefined
            ? { paragraphs: paraData.paragraphs }
            : (pe?.paragraphs !== undefined ? { paragraphs: pe.paragraphs } : {})),
          ...(this._namedStyles !== undefined && { styles: this._namedStyles }),
          content: paraData.content ?? pe.textContent,
          column,
          gap,
          ...(paraData.columnRule !== undefined && { columnRule: paraData.columnRule }),
          paragraphStyle: paraData.paragraphStyle ?? {},
          textStyle: paraData.textStyle ?? {},
          inheritStyle: newInheritStyle,
          overlayEngines,
          parentAbsRect,
          absTransform: parentAbsTransform,
          resources,
          parentFrame: this,
        };
        pe.updateVariableContext(this._getPageVariableContext());
        pe.layoutStructure();
      }
      return pe;
    }

    ctx.newEnginesCreated = true;
    const engineData = {
      id: paraData.id,
      zIndex: paraData.zIndex,
      ...(paraData.styleName !== undefined && { styleName: paraData.styleName }),
      ...(paraData.paragraphs !== undefined && { paragraphs: paraData.paragraphs }),
      ...(this._namedStyles !== undefined && { styles: this._namedStyles }),
      content: paraData.content ?? '',
      column,
      gap,
      ...(paraData.columnRule !== undefined && { columnRule: paraData.columnRule }),
      paragraphStyle: paraData.paragraphStyle ?? {},
      textStyle: paraData.textStyle ?? {},
      inheritStyle: newInheritStyle,
      overlayEngines,
      parentAbsRect,
      absTransform: parentAbsTransform,
      resources,
      parentFrame: this,
    };
    const pe = TextFrameEngine.create(engineData);
    pe.updateVariableContext(this._getPageVariableContext());
    pe.layoutStructure();
    return pe;
  }

  /**
   * ImageData로부터 ImageEngine을 구축한다.
   * 기존 rgbaData는 URL이 동일할 때 보존하고, Node.js 환경에서 base64 data URI를 자동 디코딩한다.
   */
  private _buildImageEngine(
    imgData: ImageData,
    prevContentEngines: (ImageEngine | TextFrameEngine | TableEngine)[],
    ctx: FrameBuildContext,
  ): ImageEngine {
    if (!imgData.id) {
      imgData = { ...imgData, id: generateEngineId() };
    }
    const contentAbsRect = this.contentAbsRect;
    // 이미지 소비 좌표(contentAbsRect, displayRect)는 지면 절대이므로
    // 승격된 S-abs→P 변환을 주입한다 (docs/ENGINE.md § 13.2).
    const parentAbsTransform = this.absTransformS;

    const existing = this._childEngines.find(e => e instanceof ImageEngine)
      ?? prevContentEngines.find(e => e instanceof ImageEngine);
    if (existing) {
      const imgEngine = existing as ImageEngine;
      const prevUrl = imgEngine.data.url;
      const preservedRgba = (prevUrl === imgData.url) ? imgEngine.rgbaData : null;
      imgEngine.data = {
        url: imgData.url,
        x: imgData.x,
        y: imgData.y,
        width: imgData.width,
        height: imgData.height,
        dpi: imgData.dpi,
        textWrapOffset: imgData.textWrapOffset,
        textWrapMode: imgData.textWrapMode ?? 'contour',
        objectFit: imgData.objectFit ?? 'cover',
        originalWidth: imgData.originalWidth,
        originalHeight: imgData.originalHeight,
        ...(imgData.flipX ? { flipX: true } : {}),
        ...(imgData.flipY ? { flipY: true } : {}),
        ...(imgData.rotation !== undefined && imgData.rotation !== 0 ? { rotation: imgData.rotation } : {}),
        ...(imgData.colorizeColor !== undefined ? { colorizeColor: imgData.colorizeColor } : {}),
        ...(imgData.colorizeTint !== undefined && imgData.colorizeTint !== 100 ? { colorizeTint: imgData.colorizeTint } : {}),
        ...(typeof imgData.colorizeOverprint === 'boolean' ? { colorizeOverprint: imgData.colorizeOverprint } : {}),
        ...(() => {
          const placedSpotInks = normalizePlacedSpotInks(imgData.placedSpotInks);
          return placedSpotInks !== undefined ? { placedSpotInks } : {};
        })(),
      };
      imgEngine.id = imgData.id;
      imgEngine.zIndex = imgData.zIndex;
      imgEngine.contentAbsRect = contentAbsRect;
      imgEngine.contentCornerRadii = this.contentCornerRadii;
      imgEngine.clipShape = this.isEllipse ? 'ellipse' : null;
      imgEngine.absTransform = parentAbsTransform;
      if (preservedRgba) {
        imgEngine.rgbaData = preservedRgba;
      } else {
        imgEngine.rgbaData = this._decodeRgbaIfNode(imgData.url);
      }
      imgEngine.layout();
      return imgEngine;
    }
    ctx.newEnginesCreated = true;
    const newEngine = ImageEngine.create({
      url: imgData.url,
      x: imgData.x,
      y: imgData.y,
      width: imgData.width,
      height: imgData.height,
      dpi: imgData.dpi,
      textWrapOffset: imgData.textWrapOffset,
      textWrapMode: imgData.textWrapMode ?? 'contour',
      objectFit: imgData.objectFit ?? 'cover',
      originalWidth: imgData.originalWidth,
      originalHeight: imgData.originalHeight,
      ...(imgData.flipX ? { flipX: true } : {}),
      ...(imgData.flipY ? { flipY: true } : {}),
      ...(imgData.rotation !== undefined && imgData.rotation !== 0 ? { rotation: imgData.rotation } : {}),
      ...(imgData.colorizeColor !== undefined ? { colorizeColor: imgData.colorizeColor } : {}),
      ...(imgData.colorizeTint !== undefined && imgData.colorizeTint !== 100 ? { colorizeTint: imgData.colorizeTint } : {}),
      ...(typeof imgData.colorizeOverprint === 'boolean' ? { colorizeOverprint: imgData.colorizeOverprint } : {}),
      ...(() => {
        const placedSpotInks = normalizePlacedSpotInks(imgData.placedSpotInks);
        return placedSpotInks !== undefined ? { placedSpotInks } : {};
      })(),
    });
    newEngine.id = imgData.id;
    newEngine.zIndex = imgData.zIndex;
    newEngine.contentAbsRect = contentAbsRect;
    newEngine.contentCornerRadii = this.contentCornerRadii;
    newEngine.clipShape = this.isEllipse ? 'ellipse' : null;
    newEngine.absTransform = parentAbsTransform;
    newEngine.rgbaData = this._decodeRgbaIfNode(imgData.url);
    newEngine.layout();
    return newEngine;
  }

  private _decodeRgbaIfNode(url: string): RgbaData | null {
    if (!isNodeJs()) return null;
    if (!url.startsWith('data:image/')) return null;
    return decodeBase64ImageToRgbaSync(url);
  }

  /**
   * TableData로부터 TableEngine을 구축하고 셀 내부 프레임 엔진을 재귀 구축한다.
   */
  private _buildTableEngine(
    tableData: TableData,
    ctx: FrameBuildContext,
  ): TableEngine {
    if (!tableData.id) {
      tableData = { ...tableData, id: generateEngineId() };
    }
    const existing = this._childEngines.find(e => e instanceof TableEngine) as TableEngine | undefined;
    const te = existing ?? TableEngine.create(tableData, this);
    if (existing) {
      te.data = tableData;
    }
    te.childrenData = tableData.children ?? [];
    te.layout();
    te.buildCellFrameEngines(this, ctx);
    this.syncAutoHeightFromTable(te);

    return te;
  }

  /**
   * `autoHeight === true`인 프레임의 `_autoHeightOverride` 및 `GridCalculatorEngine`을
   * 내부 `TableEngine.totalHeightMm` 기준으로 동기화한다.
   *
   * @returns 해석 높이(`_autoHeightOverride`)가 변경되었으면 `true`
   */
  syncAutoHeightFromTable(te?: TableEngine): boolean {
    const tableEngine =
      te ?? (this._childEngines.find((e) => e instanceof TableEngine) as TableEngine | undefined);
    if (!tableEngine) return false;

    const rebuildGridCalculator = (targetHeight: number): void => {
      if (!this._gridCalculator || !this._docStyle || !this._resources) return;
      this._gridCalculator = GridCalculatorEngine.create(
        {
          width: this._declaredAbsWidth(),
          height: targetHeight,
          paddingTop: this._data.paddingTop,
          paddingBottom: this._data.paddingBottom,
          paddingLeft: this._data.paddingLeft,
          paddingRight: this._data.paddingRight,
          columns: this._gridCalculator.columnWidth,
          gap: this._gridCalculator.gaps,
          paragraphStyle: this._docStyle.paragraphStyle,
          textStyle: this._docStyle.textStyle,
          isFrame: true,
        },
        this._resources.ppm,
      );
    };

    if (this._data.autoHeight === true) {
      const MIN_AUTO_HEIGHT_MM = 1;
      const nextHeight = Math.max(
        tableEngine.totalHeightMm + this.paddingTop + this.paddingBottom,
        MIN_AUTO_HEIGHT_MM,
      );
      if (this._autoHeightOverride === null || Math.abs(this._autoHeightOverride - nextHeight) > 1e-6) {
        this._autoHeightOverride = nextHeight;
        this._generation++;
        rebuildGridCalculator(nextHeight);
        return true;
      }
      return false;
    }

    if (this._autoHeightOverride !== null) {
      this._autoHeightOverride = null;
      this._generation++;
      rebuildGridCalculator(this._declaredAbsHeight());
      return true;
    }
    return false;
  }

  /**
   * 테이블 셀 내부 프레임 엔진을 구축하거나 재사용하고 layout()을 호출한다.
   *
   * `TableEngine.buildCellFrameEngines()`에서도 호출하여
   * `TableElement._layoutStructure()`가 `engine.layout()` 후 셀 프레임 엔진을
   * 재구축할 수 있도록 공개 메서드로 제공한다.
   *
   * @param cellFrameData - 셀 내부 프레임 데이터
   * @param cellEngine - 셀 엔진
   * @param ctx - 프레임 빌드 컨텍스트
   * @returns 구축 또는 재사용된 FrameEngine
   */
  buildCellFrameEngine(
    cellFrameData: FrameData,
    cellEngine: TableCellEngine,
    ctx: FrameBuildContext,
  ): FrameEngine {
    if (!cellFrameData.id) {
      cellFrameData = { ...cellFrameData, id: generateEngineId() };
    }

    const existingFrame = cellEngine.findFrameEngineById(cellFrameData.id ?? '')
      ?? ctx.prevCellFrameEnginesById.get(cellFrameData.id!);
    if (existingFrame) {
      const cellFrameId = cellFrameData.id!;
      existingFrame.data = cellFrameData;
      if (existingFrame.parent !== cellEngine) {
        existingFrame.parent = cellEngine;
      } else {
        existingFrame._markDirty();
      }
      ctx.prevCellFrameEnginesById.delete(cellFrameId);
    } else {
      ctx.newEnginesCreated = true;
    }
    const cellFrameEngine = existingFrame ?? FrameEngine.create(cellFrameData, cellEngine);

    cellFrameEngine.childrenData = cellFrameData.children;
    cellFrameEngine.layout(ctx, undefined, this._resources!, this._docStyle!);
    return cellFrameEngine;
  }

  /**
   * 기존 GridCalculatorEngine의 입력 파라미터와 새 옵션이 동일한지 비교한다.
   * 동일하면 _calcColumnGridCoords 재실행을 스킵하여 GC 인스턴스를 재사용.
   */
  private _gcParamsEqual(
    existing: GridCalculatorEngine,
    opts: GridCalculatorEngineOptions,
  ): boolean {
    const g = existing as unknown as {
      _width: number; _height: number;
      _paddingTop: number; _paddingBottom: number; _paddingLeft: number; _paddingRight: number;
      _inputColumns: number | number[]; _inputGap: number | number[];
      _paragraphStyle: object; _textStyle: object; _isFrame: boolean;
    };
    return g._width === opts.width
      && g._height === opts.height
      && g._paddingTop === (opts.paddingTop || 0)
      && g._paddingBottom === (opts.paddingBottom || 0)
      && g._paddingLeft === (opts.paddingLeft || 0)
      && g._paddingRight === (opts.paddingRight || 0)
      && valueEqual(g._inputColumns, opts.columns)
      && valueEqual(g._inputGap, opts.gap)
      && g._paragraphStyle === opts.paragraphStyle
      && g._textStyle === opts.textStyle
      && g._isFrame === opts.isFrame;
  }

  /**
   * 자식(문단/이미지)에 상속할 스타일을 구성한다.
   *
   * padding은 **이 프레임 자기 padding**에서 읽어야 한다. 문단 `:host`의
   * `top`은 이 padding을 기준으로 부모 프레임 내부에 배치되므로, 부모의 부모
   * (페이지) padding을 읽으면 페이지 padding이 문단 `top`에 이중 반영되어
   * 리레이아웃(드래그) 시 문단이 페이지 padding만큼 아래로 밀린다.
   *
   * `parentWidth`/`parentHeight`는 호출부에서 `this.absWidth`/`this.absHeight`로
   * 재정의되므로 여기서는 참조용 값이다.
   *
   * @param parent - 이 프레임의 부모(gridCalculator 참조용)
   * @returns 자식 상속 스타일 (padding은 이 프레임 기준)
   * @throws 없음
   */
  private _buildInheritStyle(parent: FrameEngineParent): InheritStyle {
    const gc = parent.gridCalculator;
    const padTop = this.paddingTop;
    const padRight = this.paddingRight;
    const padBottom = this.paddingBottom;
    const padLeft = this.paddingLeft;
    const docStyle = this._docStyle;
    return {
      ...(docStyle?.textStyle ?? {}),
      ...(docStyle?.paragraphStyle ?? {}),
      parentWidth: gc ? gc.editableWidth : 0,
      parentHeight: gc ? gc.editableHeight : 0,
      paddingTop: padTop,
      paddingRight: padRight,
      paddingBottom: padBottom,
      paddingLeft: padLeft,
    };
  }
}

/**
 * FrameEngine.layout() 트리 구축 중 공유되는 컨텍스트.
 * - prevContentEnginesByFrameId: 이전 트리의 content 엔진을 id로 보존하여 rgbaData 등 유지
 * - prevCellFrameEnginesById: 이전 트리의 테이블 셀 프레임 엔진을 frame id로 보존.
 *   라벨 시프트(행/열 삭제, merge/split)로 cellLabel 매칭이 실패해도
 *   단락 `_layoutCache` / 이미지 `rgbaData`를 재사용한다.
 * - newEnginesCreated: 새 엔진이 생성되었는지 여부 (PageEngine._syncEngineIdsToDom 스킵 판단)
 */
export type FrameBuildContext = {
  prevContentEnginesByFrameId: Map<string, (ImageEngine | TextFrameEngine | TableEngine)[]>;
  prevCellFrameEnginesById: Map<string, FrameEngine>;
  newEnginesCreated: boolean;
};
/** 걸침 오버라이드 동등 비교 (수치 허용오차 1e-6). `totalColumns`는 그리드 구성 입력이므로 비교에 포함한다. */
const spanOverrideEqual = (a: CrossPageSpanOverride | null, b: CrossPageSpanOverride | null): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.spanWidthMm === b.spanWidthMm
    && a.spanHeightMm === b.spanHeightMm
    && a.renderRect.left === b.renderRect.left
    && a.renderRect.top === b.renderRect.top
    && a.renderRect.width === b.renderRect.width
    && a.renderRect.height === b.renderRect.height
    && a.totalColumns === b.totalColumns;
}

const widthsEqual = (a: number[] | undefined, b: number[] | undefined): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.length !== b.length) return false;
  return a.every((v, i) => Math.abs(v - b[i]) <= 1e-6);
}
