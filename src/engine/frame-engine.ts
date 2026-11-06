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

import type { FrameData, FramePosition, FrameRole, FrameBorderStyle, TextFrameData, ImageData, TableData, InheritStyle, ParagraphStyle, TextStyle, TextData, CrossPageDescriptor } from "@/types";
import type { AbsRect, FrameContentType, EngineResources, GridCalculatorEngineOptions, MmRect } from "./types";
import type { PrintPostData } from "@/types";
import { createDirtyError, createNoParentError, removeFrameDataFromChildren } from "./types";
import { GridCalculatorEngine } from "./grid-calculator-engine";
import { ImageEngine } from "./image-engine";
import type { RgbaData } from "./image-engine";
import { TextFrameEngine } from "./text-frame-engine";
import { TableEngine, TableCellEngine } from "./table-engine";
import { checkTextWrapMm } from "./overlap-engine";
import type { FrameEngineParent } from "./types";
import { PageEngine, generateEngineId } from "./page-engine";
import { DEFAULT_BORDER_STYLE } from "@/constants";
import { valueEqual } from "@/utils/value-equal";
import { isNodeJs, decodeBase64ImageToRgbaSync } from "./image-decoder";
import {
  composeTransform,
  rotationAboutCenterTransform,
  isTranslationOnly,
  applyTransform,
  effectiveRotationDeg,
  type AbsTransform,
} from "./affine-transform";

/**
 * 다중 면 걸침 렌더 오버라이드 — `DocumentEngine._resolveCrossPage()` 산출.
 *
 * 소유 면 로컬 렌더 사각형과 스팬 전폭/높이만 담는다. 파생 상태이므로
 * `extractData`/직렬화에 포함되지 않는다.
 */
export type CrossPageSpanOverride = {
  /** 소유 면 로컬 렌더 사각형 (mm). */
  renderRect: MmRect;
  /** 스팬 전폭 (mm) — `renderRect.width`와 동일. */
  spanWidthMm: number;
  /** 스팬 렌더 높이 (mm) — `renderRect.height`와 동일. */
  spanHeightMm: number;
  /** 정적 텍스트 복합 단 (§4.4) — 콘텐츠 엔진 재구축 경로로 전달된다. */
  composite?: { widths: number[]; gaps: number[] };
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

  /**
   * 다중 면 걸침 렌더 오버라이드 (`docs/CROSS_PAGE_FRAME.md` §6.3).
   *
   * `DocumentEngine._resolveCrossPage()`가 매 문서 레이아웃마다 주입/소거한다.
   * **선언 기하(`_data`)는 불변**이며, 이 값은 `absWidth`/`absHeight`/`absRect`
   * 파생에만 쓰인다 — `extractData`는 선언값을 반환한다 (§3.2).
   */
  private _crossPageSpan: CrossPageSpanOverride | null = null;

  /**
   * 걸침 활성 플래그 — 회전 자동 걸침은 폭 오버라이드가 없으므로(R-4)
   * 레지스트리 등록 여부를 별도로 보유한다. `renderZIndex`(D-12)의 게이트.
   */
  private _crossPageActive: boolean = false;

  /**
   * 외래(걸침) 오버랩 소스 — `DocumentEngine._buildForeignOverlays()`가 주입하는
   * 합성 소스(TransientOverlay). `overlayElements` 결과 뒤에 합류해 엔진·DOM
   * 모든 오버랩 소비 경로가 동일 목록을 본다 (§7.3).
   */
  private _foreignOverlays: FrameEngine[] = [];

  /** 엔진 트리 구축 시 필요한 리소스. layout() 호출 시 주입된다. */
  private _resources: EngineResources | null = null;

  /** 문서 기본 스타일 (GC 옵션 및 inheritStyle 계산용). layout() 호출 시 주입된다. */
  private _docStyle: { paragraphStyle: ParagraphStyle; textStyle: TextStyle } | null = null;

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
   * 성능 캐시: absTransform (프레임-로컬→P 아핀, docs/FRAME_ROTATION.md §2).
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
   * 뷰, docs/FRAME_ROTATION.md §2.2 소비자 계약). 캐시 무효화는 absTransform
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
  private _overlayParentOverlayRef: FrameEngine[] | null = null;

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
    this._data = this._normalizeRotation(data);
    this._parent = parent;
  }

  /**
   * 프레임 데이터를 설정한다.
   *
   * 기하 필드(`left`/`top`/`width`/`height`/`position`) 또는
   * `zIndex`/`role`이 변경된 경우에만 `_generation`을 증가시켜
   * `absRect`/`overlayElements` 캐시를 무효화한다.
   *
   * @param d - 새 프레임 데이터
   */
  set data(d: FrameData) {
    if (d.rotation !== undefined && d.crossPage !== undefined) {
      const { crossPage: _removed, ...rest } = d;
      void _removed;
      d = rest;
      if (typeof console !== "undefined" && typeof console.warn === "function") {
        console.warn("[cross-page] descriptor removed: rotation set (D3)", { frameId: d.id });
      }
    }
    const old = this._data;
    const cacheInvalidating =
      old.left !== d.left ||
      old.top !== d.top ||
      old.width !== d.width ||
      old.height !== d.height ||
      (old.position ?? 'static') !== (d.position ?? 'static') ||
      old.zIndex !== d.zIndex ||
      old.role !== d.role ||
      (old.rotation ?? 0) !== (d.rotation ?? 0);
    // omit-when-zero 규약 (docs/FRAME_ROTATION.md §8): 회전 0은 필드 소거로
    // 정규화한다 — `rotation: 0`이 data round-trip에 영구 고착되는 것을 방지.
    // `undefined` 주입도 소거한다 — `{ rotation: undefined }` 스프레드는
    // 키가 존재하게 만들어 (in 연산자 참) round-trip byte-identity가 깨진다.
    this._data = this._normalizeRotation(d);
    if (cacheInvalidating) {
      this._generation++;
    }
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
    const children: FrameData[] | TextFrameData | ImageData | TableData | undefined = (() => {
      if (this._childEngines.length === 0) return undefined;
      const childData = this._childEngines.map(e => e.extractData);
      if (childData.length === 1 && childData[0].type !== 'frame') {
        return childData[0] as TextFrameData | ImageData | TableData;
      }
      return childData as FrameData[];
    })();

    const groupMember = this.groupMember;

    return {
      ...this._data,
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
      backgroundOpacity: this._data.backgroundOpacity ?? 1,
      priority: this._data.priority ?? 0,
      lock: this._data.lock ?? false,
      ...(groupMember.length > 0 ? { groupMember: groupMember.join(',') } : {}),
      children,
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
    if (role === 'ad') return 91000;
    if (role === 'header') return 91001;
    return this._data.zIndex ?? 0;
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
   * 프레임 회전 각도 (도, 반시계 방향 +). `undefined` = 회전 없음.
   *
   * omit-when-zero 규약(FRAME_ROTATION.md §8): 회전이 없어질 때 `0`을
   * 저장하지 않고 필드를 소거한다 — `extractData` round-trip이
   * `rotation: 0`을 영구 고착시키는 것을 방지한다.
   *
   * `_generation++`로 absRect/absTransform/overlayElements 캐시를 무효화하고
   * `_dirty`를 세운다 (개별 setter 공통 계약 — layout() 시점 원자 반영).
   */
  set rotation(value: number | undefined) {
    const normalized = value === 0 ? undefined : value;
    if ((this._data.rotation ?? undefined) === normalized) return;
    if (normalized !== undefined && this._data.crossPage !== undefined) {
      const { crossPage: _removed, ...rest } = this._data;
      void _removed;
      this._data = { ...rest, rotation: normalized };
      if (typeof console !== "undefined" && typeof console.warn === "function") {
        console.warn("[cross-page] descriptor removed: rotation set (D3)", { frameId: this._data.id });
      }
    } else {
      this._data = { ...this._data, rotation: normalized };
    }
    this._generation++;
    this._dirty = true;
  }

  /** 회전 각도 (도). `undefined` = 회전 없음 (기본). */
  get rotation(): number | undefined {
    return this._data.rotation;
  }

  /** 선언형 다중 면 걸침 descriptor (없으면 `undefined`). */
  get crossPage(): CrossPageDescriptor | undefined {
    return this._data.crossPage;
  }

  /** 현재 주입된 걸침 렌더 오버라이드 (파생 — 미저장). */
  get crossPageSpan(): CrossPageSpanOverride | null {
    return this._crossPageSpan;
  }

  /** 걸침 렌더 오버라이드 활성 여부 (D-12 z-index 하한 등의 게이트). */
  get isCrossPageSpanActive(): boolean {
    return this._crossPageSpan !== null || this._crossPageActive;
  }

  /**
   * 렌더 z-index — 걸침 프레임은 D-12 하한(≥ 1)을 적용한다.
   *
   * 선언 `zIndex`(및 `extractData`)는 불변이며, 이 값은 DOM 페인트·오버랩
   * 비교·인쇄 드로우 순서의 단일 소스다. 후속 면 `:host` 배경(Step 5)이
   * z-index 0 프레임을 덮는 문제를 구조적으로 제거한다.
   *
   * @returns role override 또는 D-12 하한이 적용된 렌더 z-index
   * @throws 없음
   *
   * @example
   * ```ts
   * frame.zIndex;       // 선언값 0
   * frame.renderZIndex; // 걸침 활성 시 1
   * ```
   */
  get renderZIndex(): number {
    const role = this._data.role;
    if (role === 'ad') return 91000;
    if (role === 'header') return 91001;
    const declared = this._data.zIndex ?? 0;
    return this._crossPageActive ? Math.max(1, declared) : declared;
  }

  /**
   * 걸침 렌더 오버라이드를 주입/소거한다 (`DocumentEngine._resolveCrossPage()` 전용).
   *
   * `_data`는 건드리지 않고 `_generation`만 증가시켜 `absRect`·`overlayElements`
   * 캐시를 무효화한다. `_dirty`는 세우지 않는다 — 스냅숏 경계를 깨지 않기 위함.
   *
   * @param span - 새 오버라이드 또는 `null`(소거)
   * @returns 없음
   * @throws 없음
   *
   * @example
   * ```ts
   * frame.setCrossPageSpan({
   *   renderRect: mmRectFromOriginSize(10, 20, 300, 60),
   *   spanWidthMm: 300,
   *   spanHeightMm: 60,
   * });
   * frame.absWidth; // 300 (선언 폭 오버라이드)
   * ```
   */
  setCrossPageSpan(span: CrossPageSpanOverride | null): void {
    const active = span !== null;
    if (span === null && this._crossPageSpan === null && !this._crossPageActive) return;
    this._crossPageSpan = span;
    this._crossPageActive = active;
    this._generation++;
  }

  /**
   * 회전 자동 걸침 활성 상태를 설정한다 (§8 R-1 — 폭 오버라이드 없음).
   *
   * @param active - 걸침 레지스트리에 등록되면 true
   * @returns 없음
   * @throws 없음
   *
   * @example
   * ```ts
   * frame.setCrossPageActive(true); // renderZIndex ≥ 1
   * ```
   */
  setCrossPageActive(active: boolean): void {
    if (this._crossPageActive === active) return;
    this._crossPageActive = active;
    this._generation++;
  }

  /**
   * 외래 오버랩 소스를 교체한다 (§7.3 — 파생 상태, 저장 금지).
   *
   * `overlayElements` 캐시를 무효화하고 generation을 올려 문단 재래핑을 유도한다.
   *
   * @param overlays - 새 외래 합성 소스 배열
   * @returns 없음
   * @throws 없음
   *
   * @example
   * ```ts
   * frameEngine.setForeignOverlays(foreignSources);
   * ```
   */
  setForeignOverlays(overlays: FrameEngine[]): void {
    if (this._foreignOverlays === overlays) return;
    this._foreignOverlays = overlays;
    this._overlayElementsCache = null;
    this._generation++;
  }

  /** 걸침 렌더 오버라이드를 소거한다. */
  clearCrossPageSpan(): void {
    this.setCrossPageSpan(null);
    this.setCrossPageActive(false);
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

  set backgroundColor(value: string | undefined) {
    if (this._data.backgroundColor === value) return;
    this._data = { ...this._data, backgroundColor: value };
    this._dirty = true;
  }

  set backgroundOpacity(value: number | undefined) {
    if (this._data.backgroundOpacity === value) return;
    this._data = { ...this._data, backgroundOpacity: value };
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
    if (this._parent.isDocument) return this.relLeft;
    return this._parent.absRect.absLeft + this.relLeft;
  }

  /**
   * 지면 기준 절대 Y 좌표 (mm).
   * 부모가 document면 relTop과 동일, 아니면 부모 absTop + relTop.
   */
  get absTop(): number {
    if (this._parent.isDocument) return this.relTop;
    return this._parent.absRect.absTop + this.relTop;
  }

  /**
   * 절대 너비 (mm).
   * static: 부모 그리드 컬럼 좌표로 계산.
   * absolute: width 그대로.
   */
  get absWidth(): number {
    if (this._crossPageSpan !== null) return this._crossPageSpan.spanWidthMm;
    return this._baseAbsWidth;
  }

  /**
   * 선언 기하 기반 절대 너비 — 걸침 오버라이드를 제외한 값.
   *
   * 그리드 계산(`layout()`의 GC 옵션)과 콘텐츠 레이아웃 입력은 이 값을 쓴다 —
   * P1에서는 오버라이드가 렌더 기하(`absRect`)에만 작용하고, 복합 단 주입(P2)이
   * 콘텐츠 레이아웃을 스팬 폭으로 확장한다.
   *
   * @returns 선언 기하 절대 너비 (mm)
   * @throws 없음
   *
   * @example
   * ```ts
   * frame._baseAbsWidth; // 걸침 여부와 무관한 선언 폭
   * ```
   */
  private get _baseAbsWidth(): number {
    if (this.position !== 'absolute') {
      const gc = this._parent.gridCalculator;
      if (!gc) return 0;
      const { columnCoords, columnCount } = gc;
      const col = Math.min(columnCount, this.left + this.width) - 1;
      if (col < 0 || !columnCoords[col] || !columnCoords[this.left]) return 0;
      return columnCoords[col].x2 - columnCoords[this.left].x1;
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
    if (this._crossPageSpan !== null) return this._crossPageSpan.spanHeightMm;
    return this._baseAbsHeight;
  }

  /**
   * 선언 기하 기반 절대 높이 — 걸침 오버라이드를 제외한 값.
   *
   * @returns 선언 기하 절대 높이 (mm)
   * @throws 없음
   *
   * @example
   * ```ts
   * frame._baseAbsHeight; // 걸침 여부와 무관한 선언 높이
   * ```
   */
  private get _baseAbsHeight(): number {
    if (this.position !== 'absolute') {
      const gc = this._parent.gridCalculator;
      if (!gc) return 0;
      if ((this._parent as { isTableCellEngine?: boolean }).isTableCellEngine) {
        return Math.max(0, gc.contentHeight);
      }
      const { fontSize, lineHeight, contentHeight } = gc;
      let calcHeight = lineHeight * this.height - (lineHeight - fontSize);
      if (contentHeight) {
        const parentPadTop = this._parent.paddingTop;
        calcHeight = Math.min(calcHeight, contentHeight - (this.relTop - parentPadTop));
      }
      return Math.max(0, calcHeight);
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
   * S→P 아핀 변환 (docs/FRAME_ROTATION.md §2.1).
   *
   * 스켈레톤 지면 절대 공간(S)을 회전이 실제 적용된 최종 지면 공간(P)으로
   * 사상한다. 재귀 공식:
   * ```
   * T_frame = T_parent ∘ Translate(relLeft, relTop) ∘ RotateAboutCenter(θ, W/2, H/2)
   * T_page = identity
   * ```
   *
   * - **앵커는 `relLeft`/`relTop`(부모 로컬)** — `absLeft`(지면 절대)를 앵커로
   *   쓰면 조상 병진이 이중 적용된다 (Oracle 반례: 정답 (180,120) vs 오류 (80,220)).
   * - θ=0이면 `RotateAboutCenter`가 항등이므로 `T = Translate(absLeft, absTop)` —
   *   기존 병진 체인과 정확히 수렴 (구조적 byte-identity).
   * - `relLeft/relTop`은 기존 게터를 재사용한다 (static: 그리드 컬럼 좌표,
   *   absolute: `paddingLeft + left` 자체패딩 퀴크 포함).
   * - 회전 중심은 border-box 중심(W/2, H/2).
   *
   * 메모이제이션: absRect와 동일한 generation 키(own + parent gen).
   *
   * @returns S→P 아핀 변환
   *
   * @example
   * ```ts
   * // 90° 회전된 부모의 자식 중심은 공전한다:
   * const p = applyTransform(childFrame.absTransform, childFrame.absLeft, childFrame.absTop);
   * ```
   */
  /**
   * 프레임-로컬→P 아핀 변환 (docs/FRAME_ROTATION.md §2.1).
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
   *   (80,220)을 낳는다 (리스크 레지스터 #2 — 절대 금지).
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
    const spin = rotation === 0
      ? { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }
      : rotationAboutCenterTransform(rotation, this.absWidth / 2, this.absHeight / 2);
    const translate = { a: 1, b: 0, c: 0, d: 1, e: this.relLeft, f: this.relTop };
    const local = composeTransform(translate, spin);
    const result = composeTransform(parentTransform, local);

    this._absTransformCache = result;
    this._absTransformParentGen = parentGen;
    this._absTransformSelfGen = this._generation;
    this._absTransformParentRef = parentTransform;
    return result;
  }

  /**
   * S(지면 절대)→P 아핀 변환 — absTransform의 승격 뷰 (docs/FRAME_ROTATION.md §2.2).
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
    const siblingFramees = this._parent.childFrameEngines;
    let siblingGenSum = 0;
    for (const s of siblingFramees) siblingGenSum += s._generation;

    const parentOverlay = this._parent.isDocument ? null : this._parent.overlayElements;

    if (this._overlayElementsCache !== null
      && this._overlaySelfGen === selfGen
      && this._overlayParentGen === parentGen
      && this._overlaySiblingGenSum === siblingGenSum
      && this._overlayParentOverlayRef === parentOverlay) {
      return this._overlayElementsCache;
    }

    const list: FrameEngine[] = [];
    if (parentOverlay) {
      list.push(...parentOverlay.filter(e => checkTextWrapMm(e.rotatedAabbOf(), this.rotatedAabbOf())));
    }

    const self = this;
    let overlay = siblingFramees.filter(e => e !== self && e.zIndex > this.zIndex);
    overlay = overlay.filter(e => {
      const ct = e.contentType;
      if (ct === 'image') {
        const img = e.contentElement as ImageEngine | null;
        if (img && img.textWrapMode === 'none') return false;
      }
      if (ct === 'text-frame') {
        const para = e.contentElement as TextFrameEngine | null;
        if (para && para.textWrapMode === 'none') return false;
      }
      if (ct === null) {
        const para = e.childEngines.find(ce => ce instanceof TextFrameEngine) as TextFrameEngine | undefined;
        if (para && para.textWrapMode === 'none') return false;
      }
      return true;
    });
    overlay = overlay.filter(e => checkTextWrapMm(e.rotatedAabbOf(), this.rotatedAabbOf()));

    list.push(...overlay);
    if (this._foreignOverlays.length > 0) list.push(...this._foreignOverlays);

    this._overlayElementsCache = list;
    this._overlaySelfGen = selfGen;
    this._overlayParentGen = parentGen;
    this._overlaySiblingGenSum = siblingGenSum;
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
    const t = this.absTransform;
    const w = this.absRect.absWidth;
    const h = this.absRect.absHeight;
    const corners = [
      applyTransform(t, 0, 0),
      applyTransform(t, w, 0),
      applyTransform(t, w, h),
      applyTransform(t, 0, h),
    ];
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
    if (this._dirty) throw createDirtyError('FrameEngine');
    const data: PrintPostData[] = [];

    const doc = this._findPageEngine();
    const colorRegistry = doc?._colorRegistry;

    const rect = this.absRect;
    const selfTransform = this.absTransform;
    const rotated = !isTranslationOnly(selfTransform);
    // 계약 (docs/FRAME_ROTATION.md §3.1): 회전이 있으면 rect.x/y = T·로컬 (0,0)
    // — 프레임 로컬 원점의 P 좌표. absTransform은 프레임-로컬 입력이므로 (0,0)을
    // 적용한다 (absRect 절대 원점을 적용하면 조상 병진 이중 적용).
    // 회전 없으면 기존 절대 원점 (byte-identical).
    const entryOrigin = rotated
      ? applyTransform(selfTransform, 0, 0)
      : { x: rect.absLeft, y: rect.absTop };
    const selfRotation = rotated ? effectiveRotationDeg(selfTransform) : undefined;
    data.push({
      color: this._data.borderColor && colorRegistry
        ? colorRegistry.get(this._data.borderColor)
        : undefined,
      backgroundColor: this._data.backgroundColor && colorRegistry
        ? colorRegistry.get(this._data.backgroundColor)
        : undefined,
      backgroundOpacity: this._data.backgroundOpacity ?? 1,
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
    for (const child of sorted) {
      if (child instanceof FrameEngine) data.push(...child.printPostData);
      else if (child instanceof TextFrameEngine) data.push(...child.printPostData);
      else if (child instanceof ImageEngine) {
        data.push(...child.buildPrintPostData(this.contentAbsRect));
      }
      else if (child instanceof TableEngine) {
        data.push(...child.printPostData);
      }
    }

    return data;
  }

  private _findPageEngine(): PageEngine | null {
    let p: FrameEngineParent = this._parent;
    while (p instanceof FrameEngine) {
      p = p.parent;
    }
    if (p instanceof PageEngine) return p;
    return null;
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
    docStyle?: { paragraphStyle: ParagraphStyle; textStyle: TextStyle },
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
      width: this._baseAbsWidth,
      height: this._baseAbsHeight,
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

    // 자식 재귀 반전
    const injected = this._data.id ? metricsById.get(this._data.id) : undefined;
    const childContainer = {
      columns: this._data.position === 'absolute' ? this._data.width : this._data.width,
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
      }
    }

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
    const gc = this._gridCalculator;
    if (!gc) {
      throw new Error('FrameEngine.gridCalculator must be set before building TextFrameEngine');
    }
    const column = paraData.column ?? gc.columnWidth;
    const gap = paraData.gap ?? gc.gaps;

    const overlayEngines = this.overlayElements;
    const crossPageColumns = this._crossPageSpan?.composite;
    // 문단 소비 좌표(parentAbsRect, char rect 등)는 지면 절대이므로 문단에는
    // 승격된 S-abs→P 변환을 주입한다 (docs/FRAME_ROTATION.md §2.2 —
    // T_para = T_frame ∘ Translate(−parentAbsRect.origin)).
    const parentAbsTransform = this.absTransformS;

    const newInheritStyle = {
      ...inheritStyle,
      parentHeight: this._baseAbsHeight,
      parentWidth: this._baseAbsWidth,
    };
    const parentAbsRect = this.absRect;
    const resources = this._resources!;

    const existingPara = this._childEngines.find(e => e instanceof TextFrameEngine);
    if (existingPara) {
      const pe = existingPara as TextFrameEngine;
      const oldData = pe.data;

      const structureUnchanged =
        oldData.content === paraData.content &&
        oldData.column === column &&
        oldData.gap === gap &&
        valueEqual(oldData.crossPageColumns?.widths, crossPageColumns?.widths) &&
        valueEqual(oldData.crossPageColumns?.gaps, crossPageColumns?.gaps) &&
        oldData.paragraphStyle === paraData.paragraphStyle &&
        oldData.textStyle === paraData.textStyle &&
        oldData.inheritStyle.parentWidth === newInheritStyle.parentWidth &&
        oldData.inheritStyle.parentHeight === newInheritStyle.parentHeight;

      if (structureUnchanged) {
        pe.updateOverlayContext(overlayEngines, parentAbsRect, newInheritStyle, parentAbsTransform);
      } else {
        pe.data = {
          id: paraData.id,
          zIndex: paraData.zIndex,
          // content 미지정(undefined) 주입은 기존 textContent를 보존한다 —
          // DOM `_rawData()`는 편집 중 문단의 content를 제외할 수 있고,
          // `?? ''`로 강제하면 편집 중 재주입이 내용을 소거한다 (IME 회귀:
          // 조합 중 frame layout() 재호출이 content를 지웠다).
          content: paraData.content ?? pe.textContent,
          column,
          gap,
          paragraphStyle: paraData.paragraphStyle ?? {},
          textStyle: paraData.textStyle ?? {},
          inheritStyle: newInheritStyle,
          overlayEngines,
          parentAbsRect,
          absTransform: parentAbsTransform,
          resources,
          parentFrame: this,
          ...(crossPageColumns ? { crossPageColumns } : {}),
        };
        pe.layoutStructure();
      }
      return pe;
    }

    ctx.newEnginesCreated = true;
    const engineData = {
      id: paraData.id,
      zIndex: paraData.zIndex,
      content: paraData.content ?? '',
      column,
      gap,
      paragraphStyle: paraData.paragraphStyle ?? {},
      textStyle: paraData.textStyle ?? {},
      inheritStyle: newInheritStyle,
      overlayEngines,
      parentAbsRect,
      absTransform: parentAbsTransform,
      resources,
      parentFrame: this,
      ...(crossPageColumns ? { crossPageColumns } : {}),
    };
    const pe = TextFrameEngine.create(engineData);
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
    // 승격된 S-abs→P 변환을 주입한다 (docs/FRAME_ROTATION.md §2.2).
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
      };
      imgEngine.id = imgData.id;
      imgEngine.zIndex = imgData.zIndex;
      imgEngine.contentAbsRect = contentAbsRect;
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
    });
    newEngine.id = imgData.id;
    newEngine.zIndex = imgData.zIndex;
    newEngine.contentAbsRect = contentAbsRect;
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

    const placements = te.gridResolution?.placements ?? [];
    for (const placement of placements) {
      const rowEngine = te.rowEngines[placement.gridRow];
      if (!rowEngine) continue;

      const placementIdx = rowEngine.cellEngines.findIndex(
        ce => ce.x === placement.x && ce.y === (placement.y - rowEngine.y),
      );
      if (placementIdx < 0) continue;
      const cellEngine = rowEngine.cellEngines[placementIdx];

      const cellChildren = placement.cell.children;
      if (!cellChildren || cellChildren.length === 0) {
        cellEngine.frameEngine = null;
        continue;
      }

      const cellFrameData = cellChildren.length === 1
        ? cellChildren[0]
        : { type: 'frame' as const, left: 0, top: 0, width: 1, height: 1, children: cellChildren };
      const cellFrameEngine = this._buildCellFrameEngine(cellFrameData, cellEngine, ctx);
      cellEngine.frameEngine = cellFrameEngine;
    }
    for (const row of te.rowEngines) {
      for (const cell of row.cellEngines) {
        cell._markClean();
      }
    }

    return te;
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
   * `_buildCellFrameEngine`의 internal 별칭.
   * 기존 호출 호환성을 위해 유지한다.
   */
  private _buildCellFrameEngine = this.buildCellFrameEngine;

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
   * 부모로부터 상속 스타일을 구성한다.
   */
  private _buildInheritStyle(parent: FrameEngineParent): InheritStyle {
    const gc = parent.gridCalculator;
    const padTop = (parent as { paddingTop?: number }).paddingTop ?? 0;
    const padRight = (parent as { paddingRight?: number }).paddingRight ?? 0;
    const padBottom = (parent as { paddingBottom?: number }).paddingBottom ?? 0;
    const padLeft = (parent as { paddingLeft?: number }).paddingLeft ?? 0;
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
export interface FrameBuildContext {
  prevContentEnginesByFrameId: Map<string, (ImageEngine | TextFrameEngine | TableEngine)[]>;
  prevCellFrameEnginesById: Map<string, FrameEngine>;
  newEnginesCreated: boolean;
}