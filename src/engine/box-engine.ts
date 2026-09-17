/**
 * Node.js 호환 박스 레이아웃 계산 엔진.
 *
 * 기존 `LayoutBoxElement`에서 수치 계산 로직을 추출한 순수 엔진.
 * - `relLeft`/`relTop`/`absLeft`/`absTop`/`absWidth`/`absHeight` 계산
 * - `overlayElements` (형제 박스 중 z-index 높고 교차하는 요소)
 * - `contentType`/`contentElement` (자식 트리에서 실제 콘텐츠 식별)
 * - DOM 트리 대신 엔진 트리(부모/자식 엔진 참조) 사용
 * - 부모 엔진 객체를 직접 참조하여 실시간으로 부모 상태 반영
 *
 * @file src/engine/box-engine.ts
 */

import type { BoxData, BoxPosition, BoxRole, BoxBorderStyle, ParagraphData, ImageData, TableData, InheritStyle, ParagraphStyle, TextStyle, TextData } from "@/types";
import type { AbsRect, BoxContentType, EngineResources, GridCalculatorEngineOptions } from "./types";
import type { PrintPostData } from "@/types";
import { createDirtyError, createNoParentError, removeBoxDataFromChildren } from "./types";
import { GridCalculatorEngine } from "./grid-calculator-engine";
import { ImageEngine } from "./image-engine";
import type { RgbaData } from "./image-engine";
import { ParagraphEngine } from "./paragraph-engine";
import { TableEngine, TableCellEngine } from "./table-engine";
import { checkOverlapMm } from "./overlap-engine";
import type { BoxEngineParent } from "./types";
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
 * 박스 레이아웃과 좌표를 계산하는 순수 엔진.
 *
 * 부모 엔진 객체를 직접 참조하여 실시간으로 부모의 absRect/gridCalculator를 읽는다.
 * 반전/데이터 변경 시 부모의 상태가 변경되어도 자동으로 반영된다.
 *
 * @example
 * const boxEngine = BoxEngine.create(
 *   { type: 'box', left: 0, top: 0, width: 3, height: 10, position: 'static' },
 *   documentEngine,
 * );
 * boxEngine.absRect;  // { absLeft: 0, absTop: 0, absWidth: 120, absHeight: 48 }
 */
export class BoxEngine {
  private _data: BoxData;
  private _parent: BoxEngineParent;
  private _childEngines: (BoxEngine | ImageEngine | ParagraphEngine | TableEngine)[] = [];
  private _gridCalculator: GridCalculatorEngine | null = null;

  /** 엔진 트리 구축 시 필요한 리소스. layout() 호출 시 주입된다. */
  private _resources: EngineResources | null = null;

  /** 문서 기본 스타일 (GC 옵션 및 inheritStyle 계산용). layout() 호출 시 주입된다. */
  private _docStyle: { paragraphStyle: ParagraphStyle; textStyle: TextStyle } | null = null;

  private _childrenData: BoxData[] | ParagraphData | TextData | ImageData | TableData | undefined;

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
   * 성능 캐시: absTransform (박스-로컬→P 아핀, docs/BOX_ROTATION.md §2).
   * absRect와 동일한 generation 키 무효화에 더해, 부모 absTransform **참조
   * 변화**도 무효화 키로 감시한다 — TableCellEngine은 소유 박스의 회전을
   * 자기 generation에 반영하지 않으므로(위임), 조상 회전 변경은 부모의
   * absTransform 참조 교체로만 감지 가능하다.
   */
  private _absTransformCache: AbsTransform | null = null;
  private _absTransformParentGen: number = -1;
  private _absTransformSelfGen: number = -1;
  private _absTransformParentRef: AbsTransform | null = null;

  /**
   * 성능 캐시: absTransformS (S 지면 절대→P 아핀 — absTransform의 승격
   * 뷰, docs/BOX_ROTATION.md §2.2 소비자 계약). 캐시 무효화는 absTransform
   * 캐시와 동일 키(own/parent gen + 부모 참조) + 자신의 absRect 참조.
   */
  private _absTransformSCache: AbsTransform | null = null;
  private _absTransformSSelfGen: number = -1;
  private _absTransformSRectRef: AbsRect | null = null;
  private _absTransformSBaseRef: AbsTransform | null = null;

  /**
   * 성능 캐시: overlayElements.
   * 자기 generation, 부모 generation, 형제 박스 generation 합계, 부모 overlayElements 배열 참조 기반 무효화.
   * 형제 generation 합계는 O(N)이지만 overlayElements 자체가 O(N)이므로
   * 캐시 히트 시 checkOverlapMm × 형제 수 + filter × 3회를 스킵하여 이득.
   * 부모 overlayElements 배열 참조로 부모의 overlay 재계산(형제 추가 등)도 감지.
   */
  private _overlayElementsCache: BoxEngine[] | null = null;
  private _overlaySelfGen: number = -1;
  private _overlayParentGen: number = -1;
  private _overlaySiblingGenSum: number = -1;
  private _overlayParentOverlayRef: BoxEngine[] | null = null;

  /**
   * 정적 팩토리 메서드. `new` 직접 사용 금지.
   *
   * @param data - 박스 데이터
   * @param parent - 부모 엔진 (PageEngine | BoxEngine | TableCellEngine)
   * @returns BoxEngine 인스턴스
   */
  static create(data: BoxData, parent: BoxEngineParent): BoxEngine {
    return new this(data, parent);
  }

  /**
   * 부모 없이 박스 엔진을 생성한다 (고아 엔진).
   *
   * `appendChildBoxEngine()`으로 부모에 연결하기 전에 `layout()`을 호출하면 예외가 발생한다.
   * 부모 연결 후 `layout()` 호출 시 좌표 계산이 수행된다.
   *
   * @param data - 박스 데이터
   * @returns 부모가 없는 BoxEngine 인스턴스
   */
  static createOrphan(data: BoxData): BoxEngine {
    return new this(data, null as unknown as BoxEngineParent);
  }

  private constructor(data: BoxData, parent: BoxEngineParent) {
    this._data = this._normalizeRotation(data);
    this._parent = parent;
  }

  /**
   * 박스 데이터를 설정한다.
   *
   * 기하 필드(`left`/`top`/`width`/`height`/`position`) 또는
   * `zIndex`/`role`이 변경된 경우에만 `_generation`을 증가시켜
   * `absRect`/`overlayElements` 캐시를 무효화한다.
   *
   * @param d - 새 박스 데이터
   */
  set data(d: BoxData) {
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
    // omit-when-zero 규약 (docs/BOX_ROTATION.md §8): 회전 0은 필드 소거로
    // 정규화한다 — `rotation: 0`이 data round-trip에 영구 고착되는 것을 방지.
    // `undefined` 주입도 소거한다 — `{ rotation: undefined }` 스프레드는
    // 키가 존재하게 만들어 (in 연산자 참) round-trip byte-identity가 깨진다.
    this._data = this._normalizeRotation(d);
    if (cacheInvalidating) {
      this._generation++;
    }
  }

  /** rotation이 0 또는 undefined인 경우 필드를 소거한다 (omit-when-zero 규약). */
  private _normalizeRotation(d: BoxData): BoxData {
    if (d.rotation === undefined) {
      const { rotation: _removed, ...rest } = d;
      return 'rotation' in d ? rest : d;
    }
    if (d.rotation === 0) return this._omitRotation(d);
    return d;
  }

  private _omitRotation(d: BoxData): BoxData {
    const { rotation: _removed, ...rest } = d;
    return rest;
  }

  /** 현재 박스 데이터 */
  get data(): BoxData {
    return this._data;
  }

  /** Generation counter (캐시 무효화 감지용) */
  get generation(): number {
    return this._generation;
  }

  /**
   * 형제 박스의 `overlayElements` 캐시를 무효화한다.
   * 자식 엔진의 `overlapMode` 변경 시 호출 —
   * `overlayElements`가 `overlapMode`에 의존하지만
   * `overlapMode` 변경은 `data` setter를 거치지 않으므로 명시적 무효화가 필요.
   */
  _invalidateOverlayCache(): void {
    this._generation++;
  }

  /**
   * 엔진이 현재 관리 중인 상태에서 BoxData를 추출한다.
   *
   * `children`은 원본이 아닌 자식 엔진의 `extractData`에서 동적으로 조립한다.
   * 메모이제이션: children이 없는 경우에만 캐시 (자식 변경 추적 비용 회피).
   *
   * @returns 엔진 현재 상태 기반의 BoxData
   */
  get extractData(): BoxData {
    if (this._dirty) throw createDirtyError('BoxEngine');
    const children: BoxData[] | ParagraphData | ImageData | TableData | undefined = (() => {
      if (this._childEngines.length === 0) return undefined;
      const childData = this._childEngines.map(e => e.extractData);
      if (childData.length === 1 && childData[0].type !== 'box') {
        return childData[0] as ParagraphData | ImageData | TableData;
      }
      return childData as BoxData[];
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
  get parent(): BoxEngineParent {
    return this._parent;
  }

  /** 부모 엔진 참조를 갱신한다. */
  set parent(p: BoxEngineParent) {
    if (this._parent === p) return;
    this._parent = p;
    this._generation++;
  }

  /** 박스 position 모드 ('static' | 'absolute') */
  get position(): BoxPosition {
    return this._data.position ?? 'static';
  }

  /** 박스 left 값 (static=컬럼 인덱스, absolute=mm) */
  get left(): number {
    return this._data.left;
  }

  /** 박스 top 값 (mm) */
  get top(): number {
    return this._data.top;
  }

  /** 박스 width 값 (static=컬럼 span, absolute=mm) */
  get width(): number {
    return this._data.width;
  }

  /** 박스 height 값 (static=라인 수, absolute=mm) */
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

  /** 박스 role */
  get role(): BoxRole {
    return this._data.role ?? 'none';
  }

  /** 패딩 (mm) */
  get paddingTop(): number { return this._data.paddingTop ?? 0; }
  get paddingRight(): number { return this._data.paddingRight ?? 0; }
  get paddingBottom(): number { return this._data.paddingBottom ?? 0; }
  get paddingLeft(): number { return this._data.paddingLeft ?? 0; }

  // ── 개별 setter (dirty 표시만, layout() 호출 시 원자 반영) ──

  set position(value: BoxPosition) {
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
   * 박스 회전 각도 (도, 반시계 방향 +). `undefined` = 회전 없음.
   *
   * omit-when-zero 규약(BOX_ROTATION.md §8): 회전이 없어질 때 `0`을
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

  set role(value: BoxRole) {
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

  set borderStyle(value: BoxBorderStyle) {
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
   * 이 박스와 하위 박스들의 `contentUid` 및 `groupMember`를 합산한 그룹 멤버 목록.
   *
   * 읽기 전용 getter — setter가 없으므로 직접 설정 불가.
   * `extractData`에서 이 값을 쉼표 구분 string으로 변환하여 `BoxData.groupMember`에 반영한다.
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
      if (child instanceof BoxEngine) {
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

  /** 외부 엔진(PageEngine)에서 reparent 시 _childrenData에서 박스 데이터를 제거하기 위한 internal API. */
  _removeBoxDataFromChildren(boxId: string): void {
    const [, updated] = removeBoxDataFromChildren(this._childrenData, boxId);
    this._childrenData = updated;
  }

  /** 외부 엔진(PageEngine)에서 reparent 시 _childrenData에 박스 데이터를 추가하기 위한 internal API. */
  _appendChildBoxData(boxData: BoxData): void {
    if (Array.isArray(this._childrenData)) {
      this._childrenData = [...this._childrenData, boxData];
    } else if (this._childrenData === undefined || this._childrenData === null) {
      this._childrenData = [boxData];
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
   * 테이블 셀(TableCellEngine) 내부 static box는 셀 높이로 stretch —
   * DOM(`box.element.ts` `_applyStyle`)이 `tdContentHeight`를 height로 사용하는 것과 일치.
   * absolute: height 그대로.
   */
  get absHeight(): number {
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
   * S→P 아핀 변환 (docs/BOX_ROTATION.md §2.1).
   *
   * 스켈레톤 지면 절대 공간(S)을 회전이 실제 적용된 최종 지면 공간(P)으로
   * 사상한다. 재귀 공식:
   * ```
   * T_box = T_parent ∘ Translate(relLeft, relTop) ∘ RotateAboutCenter(θ, W/2, H/2)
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
   * const p = applyTransform(childBox.absTransform, childBox.absLeft, childBox.absTop);
   * ```
   */
  /**
   * 박스-로컬→P 아핀 변환 (docs/BOX_ROTATION.md §2.1).
   *
   * 스켈레톤 공간에서 자기 박스 로컬(= 자기 absRect 원점 기준) 좌표를
   * 회전이 실제 적용된 최종 지면 공간(P)으로 사상한다. 재귀 공식:
   * ```
   * T_box = T_parent ∘ Translate(relLeft, relTop) ∘ RotateAboutCenter(θ, W/2, H/2)
   * T_page = identity
   * ```
   *
   * - **입력은 자기 박스-로컬 좌표**(자기 absRect 원점 기준, Oracle 반례에서
   *   검증된 프레임) — 자식 박스가 부모 프레임 안에서 자신의 로컬 변환을
   *   합성하는 표준 변환 계층 구조다.
   * - **앵커는 `relLeft/relTop`(부모 로컬)** — Oracle 반례(B 중심 (180,120))가
   *   이 앵커로만 해소된다. absLeft(지면 절대) 앵커는 조상 병진을 이중 적용해
   *   (80,220)을 낳는다 (리스크 레지스터 #2 — 절대 금지).
   * - θ=0이면 `T = Translate(relLeft, relTop)` — 부모가 병진만이면
   *   `Translate(absLeft, absTop)`과 동치 (기존 체인 수렴).
   * - 회전 중심은 박스 로컬 border-box 중심(W/2, H/2).
   * - **지면 절대 좌표를 소비하는 경계 API는 `absTransformS` 게터를
   *   소비한다** (§2.2 승격 계약 — 절대 좌표에 이 게터를 적용하면
   *   조상 병진 이중 적용).
   *
   * 메모이제이션: absRect와 동일한 generation 키(own + parent gen).
   *
   * @returns 박스-로컬→P 아핀 변환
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
   * S(지면 절대)→P 아핀 변환 — absTransform의 승격 뷰 (docs/BOX_ROTATION.md §2.2).
   *
   * `T_S = absTransform ∘ Translate(−absLeft, −absTop)` — 자기 absRect 원점을
   * 지면 절대 좌표계의 원점으로 승격한다. **지면 절대 좌표(printPostData char
   * rect, absRect, displayRect 등 스켈레톤 절대 mm)를 소비하는 모든 경계
   * API는 이 게터를 소비한다.** `absTransform`(박스-로컬 입력)을 절대 좌표에
   * 직접 적용하면 조상 병진이 이중 적용된다 (리스크 레지스터 #2 계열).
   *
   * - 회전 0 박스: `T_S = identity` — 기존 절대 좌표 경로와 수렴.
   * - 문단/이미지/테이블 주입(`_buildParagraphEngine`/`_buildImageEngine`)과
   *   `rotatedAabbOf()`가 소비한다.
   *
   * 메모이제이션: absTransform 캐시 참조 + absRect 참조 + own generation 키.
   *
   * @returns S 지면 절대→P 아핀 변환
   *
   * @example
   * ```ts
   * // 지면 절대 char rect를 최종 지면 좌표로 변환:
   * const p = applyTransform(box.absTransformS, charXMm, charYMm);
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

    // T_S = T_box ∘ Translate(−absLeft, −absTop) — 절대 좌표 → 박스 로컬로
    // 강등 후 T_box 적용. 병진만으로 구성되므로 합성은 정확히 한 번.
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
   * padding을 제외한 영역으로, 자식 image/paragraph가 차지하는 실제 영역.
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
   * 박스가 담고 있는 콘텐츠의 타입.
   * 자식이 1개이고 그 자식이 box면 재귀적으로 파고들어 식별.
   */
  get contentType(): BoxContentType {
    if (this._childEngines.length !== 1) {
      return null;
    }
    const child = this._childEngines[0];
    if (child instanceof BoxEngine) return child.contentType;
    if (child instanceof TableEngine) return 'table';
    if (child instanceof ImageEngine) return 'image';
    if (child instanceof ParagraphEngine) return 'paragraph';
    return null;
  }

  /**
   * 가장 깊은 비-box 자식 엔진.
   * 중첩 box(A→B→image)에서 image 엔진을 반환.
   */
  get contentElement(): ImageEngine | ParagraphEngine | TableEngine | null {
    if (this._childEngines.length !== 1) {
      return null;
    }
    const child = this._childEngines[0];
    if (child instanceof BoxEngine) return child.contentElement;
    return child as ImageEngine | ParagraphEngine | TableEngine | null;
  }

  /**
   * 이 박스보다 z-index가 높고 교차하는 형제 박스 엔진 목록.
   * 부모의 overlayElements(상위 전파) + 부모의 자식 박스 중 z-index 높고 교차하는 것.
   * overlapMode === 'none'인 이미지/단락 박스는 제외.
   *
   * 메모이제이션: 자기 generation, 부모 generation, 형제 박스 generation 합계,
   * 부모 overlayElements 배열 참조가 모두 불변이면 캐시된 결과를 반환.
   * 형제 박스의 위치/zIndex 변경은 형제 generation 증가로 감지되며,
   * 부모의 형제 추가 등은 부모 overlayElements 배열 참조 변경으로 감지된다.
   * @returns 오버레이 박스 엔진 배열
   */
  get overlayElements(): BoxEngine[] {
    const parentGen = this._parent.generation;
    const selfGen = this._generation;
    const siblingBoxes = this._parent.childBoxEngines;
    let siblingGenSum = 0;
    for (const s of siblingBoxes) siblingGenSum += s._generation;

    const parentOverlay = this._parent.isDocument ? null : this._parent.overlayElements;

    if (this._overlayElementsCache !== null
      && this._overlaySelfGen === selfGen
      && this._overlayParentGen === parentGen
      && this._overlaySiblingGenSum === siblingGenSum
      && this._overlayParentOverlayRef === parentOverlay) {
      return this._overlayElementsCache;
    }

    const list: BoxEngine[] = [];
    if (parentOverlay) {
      list.push(...parentOverlay.filter(e => checkOverlapMm(e.rotatedAabbOf(), this.rotatedAabbOf())));
    }

    const self = this;
    let overlay = siblingBoxes.filter(e => e !== self && e.zIndex > this.zIndex);
    overlay = overlay.filter(e => {
      const ct = e.contentType;
      if (ct === 'image') {
        const img = e.contentElement as ImageEngine | null;
        if (img && img.overlapMode === 'none') return false;
      }
      if (ct === 'paragraph') {
        const para = e.contentElement as ParagraphEngine | null;
        if (para && para.overlapMode === 'none') return false;
      }
      if (ct === null) {
        const para = e.childEngines.find(ce => ce instanceof ParagraphEngine) as ParagraphEngine | undefined;
        if (para && para.overlapMode === 'none') return false;
      }
      return true;
    });
    overlay = overlay.filter(e => checkOverlapMm(e.rotatedAabbOf(), this.rotatedAabbOf()));

    list.push(...overlay);

    this._overlayElementsCache = list;
    this._overlaySelfGen = selfGen;
    this._overlayParentGen = parentGen;
    this._overlaySiblingGenSum = siblingGenSum;
    this._overlayParentOverlayRef = parentOverlay;
    return list;
  }

  /**
   * 이 박스의 회전 쿼드 AABB — 오버랩 페어 선택 필터(§4.3)가 소비한다.
   *
   * 스켈레톤 absRect AABB는 회전 시 **과소 포함**(회피 누락)이므로
   * 쿼드 AABB를 사용한다. 쿼드는 박스-로컬 코너 (0,0)~(W,H)를 absTransform으로
   * 변환한 P 공간 좌표다 — 절대 absRect에 absTransform을 적용하면 조상 병진이
   * 이중 적용된다 (리스크 #2 계열 — absTransformS 승격 계약 위반).
   * 회전 0이면 absRect와 동일 값 (byte-identical).
   *
   * @returns P 공간 쿼드 AABB
   *
   * @example
   * ```ts
   * checkOverlapMm(a.rotatedAabbOf(), b.rotatedAabbOf());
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
   * 자신을 부모로 하는 직계 박스 엔진 중 ID가 일치하는 것을 반환한다.
   * BoxEngineParent 인터페이스를 구현.
   */
  findBoxEngineById(id: string): BoxEngine | undefined {
    return this._childEngines.find(
      (e): e is BoxEngine => e instanceof BoxEngine && e.data.id === id,
    );
  }

  /**
   * 이 박스의 자식 엔진 중 ID가 일치하는 엔진을 재귀적으로 검색한다.
   *
   * BoxEngine, ParagraphEngine, ImageEngine, TableEngine 모두 검색 대상이다.
   * 테이블 셀 내부 박스도 재귀적으로 순회한다.
   *
   * @param id - 검색할 엔진 ID
   * @returns 일치하는 엔진 또는 undefined
   */
  findEngineById(id: string): BoxEngine | ParagraphEngine | ImageEngine | TableEngine | undefined {
    if (this._data.id === id) return this;

    for (const ce of this._childEngines) {
      if (ce instanceof ParagraphEngine && ce.id === id) return ce;
      if (ce instanceof ImageEngine && ce.id === id) return ce;
      if (ce instanceof TableEngine && ce.data.id === id) return ce;
    }

    for (const ce of this._childEngines) {
      if (ce instanceof BoxEngine) {
        const found = ce.findEngineById(id);
        if (found) return found;
      }
      if (ce instanceof TableEngine) {
        for (const rowEngine of ce.rowEngines) {
          for (const cellEngine of rowEngine.cellEngines) {
            const cellBox = cellEngine.boxEngine;
            if (cellBox) {
              const found = cellBox.findEngineById(id);
              if (found) return found;
            }
          }
        }
      }
    }

    return undefined;
  }

  /**
   * 이 박스와 하위 트리에서 특정 역할(`role`)을 가진 모든 박스 엔진을 검색한다.
   *
   * @param role - 검색할 박스 역할
   * @returns 일치하는 박스 엔진 배열
   */
  findBoxEnginesByRole(role: BoxRole): BoxEngine[] {
    const results: BoxEngine[] = [];
    if (this.role === role) results.push(this);

    for (const ce of this._childEngines) {
      if (ce instanceof BoxEngine) {
        results.push(...ce.findBoxEnginesByRole(role));
      }
      if (ce instanceof TableEngine) {
        for (const rowEngine of ce.rowEngines) {
          for (const cellEngine of rowEngine.cellEngines) {
            const cellBox = cellEngine.boxEngine;
            if (cellBox) {
              results.push(...cellBox.findBoxEnginesByRole(role));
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
  set childEngines(engines: (BoxEngine | ImageEngine | ParagraphEngine | TableEngine)[]) {
    if (this._childEngines === engines) return;
    this._childEngines = engines;
    this._generation++;
  }

  /** 자식 엔진 목록 */
  get childEngines(): (BoxEngine | ImageEngine | ParagraphEngine | TableEngine)[] {
    return this._childEngines;
  }

  /** 자식 박스 엔진만 필터링하여 반환 (overlayElements 계산용) */
  get childBoxEngines(): BoxEngine[] {
    return this._childEngines.filter((e): e is BoxEngine => e instanceof BoxEngine);
  }

  /** 그리드 계산기 (자식 박스 배치용) */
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
   * 이 박스와 자식 요소들의 printPostData를 생성한다.
   * z-index 오름차순으로 자식을 정렬하여 반환한다.
   */
  get printPostData(): PrintPostData[] {
    if (this._dirty) throw createDirtyError('BoxEngine');
    const data: PrintPostData[] = [];

    const doc = this._findPageEngine();
    const colorRegistry = doc?._colorRegistry;

    const rect = this.absRect;
    const selfTransform = this.absTransform;
    const rotated = !isTranslationOnly(selfTransform);
    // 계약 (docs/BOX_ROTATION.md §3.1): 회전이 있으면 rect.x/y = T·로컬 (0,0)
    // — 박스 로컬 원점의 P 좌표. absTransform은 박스-로컬 입력이므로 (0,0)을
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
      const az = a instanceof BoxEngine ? a.zIndex : 0;
      const bz = b instanceof BoxEngine ? b.zIndex : 0;
      return az - bz;
    });
    for (const child of sorted) {
      if (child instanceof BoxEngine) data.push(...child.printPostData);
      else if (child instanceof ParagraphEngine) data.push(...child.printPostData);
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
    let p: BoxEngineParent = this._parent;
    while (p instanceof BoxEngine) {
      p = p.parent;
    }
    if (p instanceof PageEngine) return p;
    return null;
  }

  /**
   * 자식 데이터를 설정한다.
   *
   * `data` setter는 박스 자체 속성만 담당하고, 자식 데이터는 이 setter가 담당한다.
   * `_data.children`을 읽지 않아 "no children in `_data`" 원칙을 유지한다.
   *
   * @param data - 자식 박스 배열, 또는 단일 컨텐츠(paragraph/image/table)
   */
  set childrenData(data: BoxData[] | ParagraphData | TextData | ImageData | TableData | undefined) {
    this._childrenData = data;
    this._dirty = true;
  }

  get childrenData(): BoxData[] | ParagraphData | TextData | ImageData | TableData | undefined {
    return this._childrenData;
  }

  /**
   * 이 박스의 자식 엔진 트리를 `childrenData` setter로 주입된 데이터에서 재구축한다.
   *
   * PageEngine._buildTree()가 최상위 박스에 대해 호출하며,
   * 내부적으로 재귀적으로 자식 박스의 layout()을 호출한다.
   * 기존 content 엔진(ParagraphEngine, ImageEngine, TableEngine)은 id 매칭으로 보존한다.
   *
   * @param ctx - 트리 구축 컨텍스트 (prevContentEnginesByBoxId, newEnginesCreated)
   * @param childrenData - (deprecated) 자식 데이터. 전달 시 `childrenData` setter 호출. 생략 시 기존 값 사용.
   * @param resources - 엔진 리소스 (ppm, fontLoader, colorRegistry)
   * @param docStyle - 문서 기본 스타일 (paragraphStyle, textStyle)
   */
  layout(
    ctx: BoxBuildContext,
    childrenData?: BoxData[] | ParagraphData | TextData | ImageData | TableData | undefined,
    resources?: EngineResources,
    docStyle?: { paragraphStyle: ParagraphStyle; textStyle: TextStyle },
  ): void {
    if (this._parent === null || this._parent === undefined) {
      throw createNoParentError('BoxEngine', 'appendChildBoxEngine');
    }
    if (childrenData !== undefined) {
      this._childrenData = childrenData;
    }
    if (resources) this._resources = resources;
    if (docStyle) this._docStyle = docStyle;
    if (!this._resources || !this._docStyle) return;

    const boxData = this._data;
    const parent = this._parent;

    const inheritStyle = this._buildInheritStyle(parent);
    const parentGc = parent.gridCalculator;
    const isStatic = boxData.position !== 'absolute';
    const columns = isStatic && parentGc
      ? parentGc.columnWidth.slice(boxData.left, boxData.left + boxData.width)
      : [boxData.width];
    const gap = isStatic && parentGc
      ? parentGc.gaps.slice(boxData.left, boxData.left + boxData.width - 1)
      : [];
    const gcOptions: GridCalculatorEngineOptions = {
      width: this.absWidth,
      height: this.absHeight,
      paddingTop: boxData.paddingTop,
      paddingBottom: boxData.paddingBottom,
      paddingLeft: boxData.paddingLeft,
      paddingRight: boxData.paddingRight,
      columns,
      gap,
      paragraphStyle: this._docStyle!.paragraphStyle,
      textStyle: this._docStyle!.textStyle,
      isBox: true,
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
      // children 없는 재주입이 이미 구축된 paragraph 엔진(스레드 프레임 포함)을
      // 소거하면 안 된다. 명시적 소거는 children: [] 주입으로 수행한다 —
      // 빈 배열은 이 가드를 통과해 아래 경로에서 childEngines를 소거한다.
      this._dirty = false;
      return;
    }

    const prevContentEngines = this._childEngines.filter(
      e => !(e instanceof BoxEngine),
    ) as (ImageEngine | ParagraphEngine | TableEngine)[];
    if (prevContentEngines.length === 0 && boxData.id) {
      const fromMap = ctx.prevContentEnginesByBoxId.get(boxData.id);
      if (fromMap) prevContentEngines.push(...fromMap);
    }

    const childEngines: (BoxEngine | ImageEngine | ParagraphEngine | TableEngine)[] = [];

    if (Array.isArray(this._childrenData)) {
      for (const childBoxData of this._childrenData) {
        const childBE = this._buildChildBoxEngine(childBoxData, ctx);
        childEngines.push(childBE);
      }
    } else {
      const content = this._childrenData;
      if (content.type === 'paragraph' || content.type === 'text') {
        const paraData: ParagraphData = content.type === 'text'
          ? { type: 'paragraph', id: content.id, content: content.content, column: 1, gap: 0, paragraphStyle: content.paragraphStyle, textStyle: content.textStyle }
          : content;
        const pe = this._buildParagraphEngine(paraData, inheritStyle, ctx);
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
   * 자식 BoxData로부터 BoxEngine을 구축하거나 재사용하고 layout()을 재귀 호출한다.
   * reparent(동일 id 박스가 다른 컨테이너로 이동) 시 기존 부모에서 제거한다.
   */
  private _buildChildBoxEngine(
    childBoxData: BoxData,
    ctx: BoxBuildContext,
  ): BoxEngine {
    if (!childBoxData.id) {
      childBoxData = { ...childBoxData, id: generateEngineId() };
    }

    const existingBox = this.findBoxEngineById(childBoxData.id ?? '');
    if (existingBox) {
      const oldParent = existingBox.parent;
      if (oldParent !== this) {
        this._removeBoxFromParent(existingBox, oldParent);
      }
      existingBox.data = childBoxData;
      existingBox.parent = this;
    } else {
      ctx.newEnginesCreated = true;
    }
    const childBoxEngine = existingBox ?? BoxEngine.create(childBoxData, this);

    childBoxEngine.childrenData = childBoxData.children;
    childBoxEngine.layout(ctx, undefined, this._resources!, this._docStyle!);
    return childBoxEngine;
  }

  /**
   * 기존 부모 엔진에서 박스 엔진 참조를 제거한다 (reparent 시).
   */
  private _removeBoxFromParent(box: BoxEngine, oldParent: BoxEngineParent): void {
    if (oldParent instanceof BoxEngine) {
      const children = oldParent.childEngines;
      const idx = children.indexOf(box);
      if (idx >= 0) children.splice(idx, 1);
    } else if (oldParent instanceof PageEngine) {
      const idx = oldParent.childBoxEngines.indexOf(box);
      if (idx >= 0) oldParent.childBoxEngines.splice(idx, 1);
    } else if (oldParent instanceof TableCellEngine) {
      if (oldParent.boxEngine === box) oldParent.boxEngine = null;
    }
  }

  /**
   * 자식 박스 엔진을 추가한다. 다른 부모에 속해 있던 박스인 경우 reparent된다.
   */
  appendChildBoxEngine(boxEngine: BoxEngine): void {
    const oldParent = boxEngine.parent;
    if (oldParent !== this) {
      this._removeBoxFromParent(boxEngine, oldParent);
      boxEngine.parent = this;
    }
    this._childEngines = [...this._childEngines, boxEngine];
    this._appendChildBoxData(boxEngine.data);
    this._generation++;
    this._dirty = true;
  }

  /**
   * 자식 박스 엔진을 제거한다.
   */
  removeChildBoxEngine(boxEngine: BoxEngine): void {
    const idx = this._childEngines.indexOf(boxEngine);
    if (idx < 0) return;
    this._childEngines = this._childEngines.filter((_, i) => i !== idx);
    if (boxEngine.data.id) {
      this._removeBoxDataFromChildren(boxEngine.data.id);
    }
    this._generation++;
    this._dirty = true;
  }

  /**
   * 컨텐츠 엔진(ParagraphEngine | ImageEngine | TableEngine)을 자식으로 추가한다.
   * 박스는 단일 컨텐츠 또는 다중 자식 박스만 가질 수 있다. 컨텐츠 엔진이 이미 자식에 있으면 교체한다.
   */
  appendChildContentEngine(engine: ParagraphEngine | ImageEngine | TableEngine): void {
    const existingContent = this._childEngines.find(e => !(e instanceof BoxEngine));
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
  removeChildContentEngine(engine: ParagraphEngine | ImageEngine | TableEngine): void {
    const idx = this._childEngines.indexOf(engine);
    if (idx < 0) return;
    this._childEngines = this._childEngines.filter((_, i) => i !== idx);
    this._generation++;
    this._dirty = true;
  }

  /**
   * 박스 엔진을 다른 부모로 이동시킨다 (reparent).
   */
  reparentBoxEngine(boxEngine: BoxEngine, newParent: BoxEngineParent): void {
    const oldParent = boxEngine.parent;
    if (oldParent === newParent) return;
    const boxData = boxEngine.data;

    // oldParent의 _childrenData에서 제거
    if (oldParent instanceof PageEngine) {
      if (boxData.id) oldParent._removeBoxDataFromChildren(boxData.id);
    } else if (oldParent instanceof BoxEngine) {
      oldParent._removeBoxDataFromChildren(boxData.id ?? '');
    }

    // 엔진 트리 수정
    this._removeBoxFromParent(boxEngine, oldParent);
    boxEngine.parent = newParent;

    // newParent에 추가 (엔진 트리 + _childrenData)
    if (newParent instanceof PageEngine) {
      newParent.appendChildBoxEngine(boxEngine);
    } else if (newParent instanceof BoxEngine) {
      newParent.appendChildBoxEngine(boxEngine);
    } else if (newParent instanceof TableCellEngine) {
      newParent.boxEngine = boxEngine;
    }
    this._generation++;
    this._dirty = true;
  }

  /**
   * 이 박스와 하위 요소들을 좌우/상하 반전한다.
   *
   * - `static` 박스: `left`는 컬럼 인덱스, `width`는 컬럼 span.
   *   - 좌우: `left = columnCount - left - width`
   *   - 상하: `top = totalLines - top - height`
   * - `absolute` 박스: `left`/`top`/`width`/`height` 모두 mm.
   *   - 부모가 document: `left = containerWidth - left - width`
   *   - 부모가 box: `left = innerWidth - left - width`
   *
   * 보더/패딩 방향도 함께 교환한다. 자식도 재귀적으로 반전한다.
   *
   * @param axis - 반전 축
   * @param container - 부모 컨테이너 메트릭 (컬럼 수, 내부 mm 크기 등)
   * @param metricsById - 각 박스 id별 mm 크기 map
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
      if (child instanceof BoxEngine) {
        child.flipLayout(axis, childContainer, metricsById);
      } else if (child instanceof ParagraphEngine) {
        child.flipLayout(axis);
      }
    }

    this._generation++;
  }

  /**
   * ParagraphData로부터 ParagraphEngine을 구축한다.
   * 기존 단락 엔진이 있을 때, 텍스트/컬럼/스타일/부모 기하가 불변이면
   * `data` setter(전체 리셋) 대신 `updateOverlayContext`(캐시 보존)를 사용한다.
   */
  private _buildParagraphEngine(
    paraData: ParagraphData,
    inheritStyle: InheritStyle,
    ctx: BoxBuildContext,
  ): ParagraphEngine {
    if (!paraData.id) {
      paraData = { ...paraData, id: generateEngineId() };
    }
    const gc = this._gridCalculator;
    if (!gc) {
      throw new Error('BoxEngine.gridCalculator must be set before building ParagraphEngine');
    }
    const column = paraData.column ?? gc.columnWidth;
    const gap = paraData.gap ?? gc.gaps;

    const overlayEngines = this.overlayElements;
    // 문단 소비 좌표(parentAbsRect, char rect 등)는 지면 절대이므로 문단에는
    // 승격된 S-abs→P 변환을 주입한다 (docs/BOX_ROTATION.md §2.2 —
    // T_para = T_box ∘ Translate(−parentAbsRect.origin)).
    const parentAbsTransform = this.absTransformS;

    const newInheritStyle = {
      ...inheritStyle,
      parentHeight: this.absHeight,
      parentWidth: this.absWidth,
    };
    const parentAbsRect = this.absRect;
    const resources = this._resources!;

    const existingPara = this._childEngines.find(e => e instanceof ParagraphEngine);
    if (existingPara) {
      const pe = existingPara as ParagraphEngine;
      const oldData = pe.data;

      const structureUnchanged =
        oldData.content === paraData.content &&
        oldData.column === column &&
        oldData.gap === gap &&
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
          // 조합 중 box layout() 재호출이 content를 지웠다).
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
          parentBox: this,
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
      parentBox: this,
    };
    const pe = ParagraphEngine.create(engineData);
    pe.layoutStructure();
    return pe;
  }

  /**
   * ImageData로부터 ImageEngine을 구축한다.
   * 기존 rgbaData는 URL이 동일할 때 보존하고, Node.js 환경에서 base64 data URI를 자동 디코딩한다.
   */
  private _buildImageEngine(
    imgData: ImageData,
    prevContentEngines: (ImageEngine | ParagraphEngine | TableEngine)[],
    ctx: BoxBuildContext,
  ): ImageEngine {
    if (!imgData.id) {
      imgData = { ...imgData, id: generateEngineId() };
    }
    const contentAbsRect = this.contentAbsRect;
    // 이미지 소비 좌표(contentAbsRect, displayRect)는 지면 절대이므로
    // 승격된 S-abs→P 변환을 주입한다 (docs/BOX_ROTATION.md §2.2).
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
        overlapPadding: imgData.overlapPadding,
        overlapMode: imgData.overlapMode ?? 'path',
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
      overlapPadding: imgData.overlapPadding,
      overlapMode: imgData.overlapMode ?? 'path',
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
   * TableData로부터 TableEngine을 구축하고 셀 내부 박스 엔진을 재귀 구축한다.
   */
  private _buildTableEngine(
    tableData: TableData,
    ctx: BoxBuildContext,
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
        cellEngine.boxEngine = null;
        continue;
      }

      const cellBoxData = cellChildren.length === 1
        ? cellChildren[0]
        : { type: 'box' as const, left: 0, top: 0, width: 1, height: 1, children: cellChildren };
      const cellBoxEngine = this._buildCellBoxEngine(cellBoxData, cellEngine, ctx);
      cellEngine.boxEngine = cellBoxEngine;
    }
    for (const row of te.rowEngines) {
      for (const cell of row.cellEngines) {
        cell._markClean();
      }
    }

    return te;
  }

  /**
   * 테이블 셀 내부 박스 엔진을 구축하거나 재사용하고 layout()을 호출한다.
   *
   * `TableEngine.buildCellBoxEngines()`에서도 호출하여
   * `TableElement._layoutStructure()`가 `engine.layout()` 후 셀 박스 엔진을
   * 재구축할 수 있도록 공개 메서드로 제공한다.
   *
   * @param cellBoxData - 셀 내부 박스 데이터
   * @param cellEngine - 셀 엔진
   * @param ctx - 박스 빌드 컨텍스트
   * @returns 구축 또는 재사용된 BoxEngine
   */
  buildCellBoxEngine(
    cellBoxData: BoxData,
    cellEngine: TableCellEngine,
    ctx: BoxBuildContext,
  ): BoxEngine {
    if (!cellBoxData.id) {
      cellBoxData = { ...cellBoxData, id: generateEngineId() };
    }

    const existingBox = cellEngine.findBoxEngineById(cellBoxData.id ?? '')
      ?? ctx.prevCellBoxEnginesById.get(cellBoxData.id!);
    if (existingBox) {
      const cellBoxId = cellBoxData.id!;
      existingBox.data = cellBoxData;
      if (existingBox.parent !== cellEngine) {
        existingBox.parent = cellEngine;
      } else {
        existingBox._markDirty();
      }
      ctx.prevCellBoxEnginesById.delete(cellBoxId);
    } else {
      ctx.newEnginesCreated = true;
    }
    const cellBoxEngine = existingBox ?? BoxEngine.create(cellBoxData, cellEngine);

    cellBoxEngine.childrenData = cellBoxData.children;
    cellBoxEngine.layout(ctx, undefined, this._resources!, this._docStyle!);
    return cellBoxEngine;
  }

  /**
   * `_buildCellBoxEngine`의 internal 별칭.
   * 기존 호출 호환성을 위해 유지한다.
   */
  private _buildCellBoxEngine = this.buildCellBoxEngine;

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
      _paragraphStyle: object; _textStyle: object; _isBox: boolean;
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
      && g._isBox === opts.isBox;
  }

  /**
   * 부모로부터 상속 스타일을 구성한다.
   */
  private _buildInheritStyle(parent: BoxEngineParent): InheritStyle {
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
 * BoxEngine.layout() 트리 구축 중 공유되는 컨텍스트.
 * - prevContentEnginesByBoxId: 이전 트리의 content 엔진을 id로 보존하여 rgbaData 등 유지
 * - prevCellBoxEnginesById: 이전 트리의 테이블 셀 박스 엔진을 box id로 보존.
 *   라벨 시프트(행/열 삭제, merge/split)로 cellLabel 매칭이 실패해도
 *   단락 `_layoutCache` / 이미지 `rgbaData`를 재사용한다.
 * - newEnginesCreated: 새 엔진이 생성되었는지 여부 (PageEngine._syncEngineIdsToDom 스킵 판단)
 */
export interface BoxBuildContext {
  prevContentEnginesByBoxId: Map<string, (ImageEngine | ParagraphEngine | TableEngine)[]>;
  prevCellBoxEnginesById: Map<string, BoxEngine>;
  newEnginesCreated: boolean;
}