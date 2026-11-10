/**
 * 크로스페이지 드래그 중 임시 오버랩 회피용 경량 래퍼.
 *
 * 드래그 중인 frame은 여전히 원본 페이지의 엔진 트리에 남아 있고 `transform`
 * 으로만 시각 이동하므로, 대상 페이지의 문단 오버랩 판정(`overlayEngines`)에
 * 나타나지 않는다. 이 클래스는 실제 `FrameEngine`의 콘텐츠 의미론(`contentType`,
 * `contentElement`)을 유지하면서, `absRect`만 대상 페이지 로컬 좌표계로 재배치한
 * "보기(view)"를 제공한다.
 *
 * 이미지(frame의 `contentType === 'image'`)는 픽셀(contour) 판정이 이미지의
 * `displayRect`(원 페이지 좌표)를 소비하므로, `TransientImageOverlay`가
 * `displayRect`를 대상 페이지 좌표로 병진(translate)한 이미지 뷰를 제공한다 —
 * 문단 라인 rect는 대상 페이지 좌표이므로 좌표계를 맞춰 픽셀 판정이 정확하다.
 *
 * 오버랩 판정 경로(`detectTextWrapWithCache`/`overlayHashKey`)가 접근하는 최소
 * 멤버만 제공하며, 비회전 드래그(`rotation === undefined`)만 지원한다 — 회전
 * 프레임은 `_snapCrossPageStaticPreview`/`_tryReparent` 가드와 동일하게 제외된다.
 *
 * 엔진-우선 원칙: 이 클래스는 순수 데이터/위임 객체로 DOM을 참조하지 않는다.
 * 실제로는 `FrameEngine` 타입으로 캐스팅되어 `overlayEngines` 배열에 주입된다.
 *
 * @file src/engine/transient-overlay.ts
 */

import type { FrameEngine } from "./frame-engine";
import type { ImageEngine } from "./image-engine";
import type { TextFrameEngine } from "./text-frame-engine";
import type { TableEngine } from "./table-engine";
import type { AbsRect, FrameContentType, MmRect, TextWrapResult } from "./types";
import type { AbsTransform } from "./affine-transform";
import { identityTransform, rotatedAabb } from "./affine-transform";

/**
 * 크로스페이지 드래그 중 이미지 frame의 오버랩 판정용 경량 이미지 뷰.
 *
 * 이미지 contour 판정(`ImageEngine.computeTextWrap`)은 이미지의 `displayRect`
 * (원 페이지 좌표)를 소비하는데, 대상 페이지 문단의 라인 rect는 대상 페이지
 * 좌표다. 이 뷰는 `displayRect`를 대상 페이지 좌표로 병진하고, `computeTextWrap`은
 * 라인 rect를 원 페이지 좌표로 역병진한 뒤 소스 엔진에 위임한다 — 오버랩 판정
 * 결과(라인 기준 부분 x 오프셋)는 공통 병진에 불변이므로 그대로 유효하다.
 */
export class TransientImageOverlay {
  private _source: ImageEngine;
  private _deltaX: number;
  private _deltaY: number;

  /**
   * @param source - 드래그 중인 이미지 frame의 실제 ImageEngine (픽셀/모드 위임용)
   * @param deltaX - 원 페이지 → 대상 페이지 병진 X (mm)
   * @param deltaY - 원 페이지 → 대상 페이지 병진 Y (mm)
   */
  constructor(source: ImageEngine, deltaX: number, deltaY: number) {
    this._source = source;
    this._deltaX = deltaX;
    this._deltaY = deltaY;
  }

  get textWrapMode() {
    return this._source.textWrapMode;
  }

  get textWrapOffset() {
    return this._source.textWrapOffset;
  }

  get rgbaData() {
    return this._source.rgbaData;
  }

  get opaqueRowBitmap() {
    return this._source.opaqueRowBitmap;
  }

  /** 대상 페이지 좌표로 병진된 이미지 표시 영역. */
  get displayRect(): AbsRect {
    const src = this._source.displayRect;
    return {
      absLeft: src.absLeft + this._deltaX,
      absTop: src.absTop + this._deltaY,
      absWidth: src.absWidth,
      absHeight: src.absHeight,
    };
  }

  /**
   * 대상 페이지 좌표로 병진된 프레임 콘텐츠 영역(contentAbsRect).
   *
   * 회전 이미지 프레임의 contour 판정(`rotatedPixelTextWrap`)은 프레임에 잘린
   * 영역을 제외하기 위해 `contentAbsRect`를 소비하는데, 이 뷰가 이를 노출하지
   * 않으면 클램프가 누락되어 잘린 영역까지 오버랩으로 계산된다.
   */
  get contentAbsRect(): AbsRect | null {
    const src = this._source.contentAbsRect;
    if (!src) return null;
    return {
      absLeft: src.absLeft + this._deltaX,
      absTop: src.absTop + this._deltaY,
      absWidth: src.absWidth,
      absHeight: src.absHeight,
    };
  }

  /**
   * 라인 rect(대상 페이지 좌표)를 원 페이지 좌표로 역병진해 소스 엔진에 위임한다.
   *
   * @param lineRectMm - 문단 라인 사각형 (대상 페이지 좌표, mm)
   * @returns 오버랩 판정 결과 (라인 기준 부분 — 공통 병진 불변)
   */
  computeTextWrap(lineRectMm: MmRect): TextWrapResult {
    return this._source.computeTextWrap({
      ...lineRectMm,
      left: lineRectMm.left - this._deltaX,
      right: lineRectMm.right - this._deltaX,
      top: lineRectMm.top - this._deltaY,
      bottom: lineRectMm.bottom - this._deltaY,
    });
  }
}

/**
 * 크로스페이지 드래그 중 드래그 frame을 대상 페이지 문단의 오버랩 회피
 * 대상으로 주입하기 위한 경량 래퍼.
 *
 * @example
 * ```ts
 * const overlay = new TransientOverlay(draggedFrame.engine, {
 *   absLeft: 20, absTop: 10, absWidth: 60, absHeight: 24,
 * });
 * pageEngine.setTransientOverlay(overlay as unknown as FrameEngine);
 * ```
 */
export class TransientOverlay {
  private _source: FrameEngine;
  private _rect: AbsRect;
  private _imageView: TransientImageOverlay | null = null;

  /**
   * @param source - 드래그 중인 frame의 실제 FrameEngine (contentType/contentElement 위임용)
   * @param rect - 대상 페이지 로컬(mm) 사각형. 지면 절대 좌표는 페이지 로컬과 동일
   *   (각 PageEngine.absRect는 (0,0) 원점이므로).
   */
  constructor(source: FrameEngine, rect: AbsRect) {
    this._source = source;
    this._rect = rect;
  }

  /** 대상 페이지 로컬(mm) 사각형. */
  get absRect(): AbsRect {
    return this._rect;
  }

  /**
   * 소스 프레임의 선언 데이터 위임 — foreign 쌍 열거/토폴로지 캐시 키가
   * `data.id`로 드래그 소스를 식별하도록 `FrameEngine` 표면과 정합한다.
   */
  get data() {
    return this._source.data;
  }

  /** 드래그 중 위치 갱신. */
  set rect(value: AbsRect) {
    this._rect = value;
  }

  /**
   * 소스 프레임의 유효 회전(Σθ) 선형부를 유지하고, 대상 페이지 중심 기준
   * 회전으로 재앵커한 S-abs→P 아핀. 비회전이면 항등.
   */
  get absTransformS(): AbsTransform {
    const src = this._source.absTransformS;
    const a = src.a, b = src.b, c = src.c, d = src.d;
    if (Math.abs(b) < 1e-9 && Math.abs(c) < 1e-9) return identityTransform();
    const cx = this._rect.absLeft + this._rect.absWidth / 2;
    const cy = this._rect.absTop + this._rect.absHeight / 2;
    return {
      a, b, c, d,
      e: cx - a * cx - c * cy,
      f: cy - b * cx - d * cy,
    };
  }

  /**
   * 오버랩 순서용 z (소스 선언 z 위임 — D-12 스팬 bump 미포함).
   *
   * 오버랩 게이트(`filterOverlayCandidates`·`_enumerateForeignPairs`)는
   * 프레임의 **선언 z**(역할 보정, 스팬 가시성 bump 제외)로 위/아래를 비교해야
   * 같은 선언 z를 가진 프레임들이 걸침 여부와 무관하게 동일하게 동작한다.
   * 스팬 프레임은 렌더 z(`renderZIndex`)만 `max(1, …)`로 올라가므로(페이지 배경
   * 가림 방지) 이 bump를 오버랩 비교에 누수시키면 기본 z 이미지가 스팬 문단
   * 아래로 오판정되어 회피가 누락된다. 따라서 오버랩 순서는 선언 z를 쓴다.
   */
  get zIndex(): number {
    return this._source.zIndex;
  }

  /** 유효 렌더 z-순서(소스 위임) — 단일 규칙 `renderZIndex`(D-12) 소비. */
  get renderZIndex(): number {
    return this._source.renderZIndex;
  }

  /** 자식 엔진 (소스 위임) — `contentType === null` 컨테이너 분기 대응. */
  get childEngines() {
    return this._source.childEngines;
  }

  /** 콘텐츠 타입 (소스 frame 위임). 이미지면 픽셀 판정 경로가 활성화된다. */
  get contentType(): FrameContentType {
    return this._source.contentType;
  }

  /**
   * 가장 깊은 비-frame 자식 엔진. 이미지면 대상 페이지 좌표로 병진된
   * `TransientImageOverlay`를, 그 외에는 소스 엔진을 그대로 반환한다.
   */
  get contentElement(): ImageEngine | TextFrameEngine | TableEngine | TransientImageOverlay | null {
    if (this.contentType === 'image') {
      if (!this._imageView) {
        const src = this._source.contentElement as ImageEngine | null;
        const srcRect = this._source.absRect;
        this._imageView = src
          ? new TransientImageOverlay(src, this._rect.absLeft - srcRect.absLeft, this._rect.absTop - srcRect.absTop)
          : null;
      }
      return this._imageView;
    }
    return this._source.contentElement;
  }

  /**
   * 회전 쿼드의 AABB — `absRect`(스켈레톤)에 `absTransformS`(회전)를 적용해 계산.
   * 비회전이면 `absTransformS`가 항등이라 `absRect`와 동일 값(byte-identical).
   */
  rotatedAabbOf(): AbsRect {
    return rotatedAabb(this.absTransformS, this._rect);
  }
}
