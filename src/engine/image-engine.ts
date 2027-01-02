import { DEFAULT_IMAGE_DPI } from "@/constants";
import type { TextWrapMode, ImageObjectFit } from "@/types";
import { resolveOptionalPrintColorSpec } from "./color-resolver";
import { clampCmykByte } from "./spot-color/safe-record";
import type { ImageData, PrintPostData, PrintColorSpec } from "@/types";
import type { ResolvedCornerRadii, RGBColor } from "@/types";
import type { ImageEngineData, MmRect, TextWrapResult, AbsRect, ColorRegistryEngine, InkManagerConfig } from "./types";
import { createDirtyError } from "./types";
import type { AbsTransform } from "./affine-transform";
import {
  applyTransform,
  buildImageContentTransform,
  identityTransform,
  normalizeImageFlip,
  normalizeImageRotation,
} from "./affine-transform";
import { isPrintRotated, resolvePrintRotationField } from "./print-geometry";
import { computeTextWrapSizeMm, clampAbsRectToContent, computeTransformedImageTextWrap } from "./overlap-engine";
import { hasNonZeroCornerRadius } from "./corner-radius";
import { computeObjectFit } from "./object-fit-engine";
import { clampTintPercent, normalizeOptionalTint } from "./tint";
import { normalizePlacedSpotInks } from "./document-normalize";

export type RgbaData = {
  data: Uint8Array;
  width: number;
  height: number;
};

/**
 * 그레이스케일/1비트 이미지 RGBA 픽셀을 별색으로 착색한다:
 * `pixelOut = lerp(white, spotRgb, (1 - gray) * tint/100)` (알파는 보존).
 *
 * 투명 픽셀(alpha === 0)은 변경하지 않으며, 원본 입력을 변이하지 않고
 * 새 버퍼를 반환한다.
 *
 * @param rgba - 원본 RGBA 픽셀 버퍼
 * @param spotRgb - 별색 대표 RGB (0–255)
 * @param tintPct - 0–100 Tint
 * @returns 착색된 RGBA 픽셀 버퍼
 * @throws 없음
 */
export const colorizeGrayscalePixels = (
  rgba: Uint8Array,
  spotRgb: RGBColor,
  tintPct: number,
): Uint8Array => {
  const out = new Uint8Array(rgba.length);
  const tint = clampTintPercent(tintPct) / 100;
  const spotR = clampCmykByte(spotRgb.r);
  const spotG = clampCmykByte(spotRgb.g);
  const spotB = clampCmykByte(spotRgb.b);
  for (let i = 0; i < rgba.length; i += 4) {
    const alpha = rgba[i + 3] ?? 0;
    if (alpha === 0) {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
      out[i + 3] = 0;
      continue;
    }
    const gray = ((rgba[i] ?? 0) * 0.299 + (rgba[i + 1] ?? 0) * 0.587 + (rgba[i + 2] ?? 0) * 0.114) / 255;
    const factor = (1 - gray) * tint;
    out[i] = Math.round(255 - (255 - spotR) * factor);
    out[i + 1] = Math.round(255 - (255 - spotG) * factor);
    out[i + 2] = Math.round(255 - (255 - spotB) * factor);
    out[i + 3] = alpha;
  }
  return out;
};

/**
 * 행별 opaque 컬럼 bitmap을 빌드한다.
 * 각 행은 `ceil(width/8)` 바이트의 Uint8Array — 비트 1 = 해당 컬럼이 불투명.
 * rgbaData 설정 시 1회 호출되어 O(W×H) 스캔을 사전 수행.
 * 이후 `computeSimplePixelTextWrap`에서 라인 범위 행만 머지하여 O(H_line) lookups로 판정.
 *
 * @param rgba - 원본 RGBA 데이터
 * @returns 행별 비트맵 배열
 */
const buildOpaqueRowBitmap = (rgba: RgbaData): Uint8Array[] => {
  const { data, width, height } = rgba;
  const bytesPerRow = Math.ceil(width / 8);
  const result: Uint8Array[] = new Array(height);

  for (let y = 0; y < height; y++) {
    const row = new Uint8Array(bytesPerRow);
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      const alphaIndex = (rowOffset + x) * 4 + 3;
      if (data[alphaIndex] > 0) {
        row[x >> 3] |= 1 << (x & 7);
      }
    }
    result[y] = row;
  }

  return result;
};

export class ImageEngine {
  private _data: ImageEngineData;
  private _rgbaData: RgbaData | null = null;
  private _rgbaDataVersion = 0;
  private _contentAbsRect: AbsRect | null = null;
  /**
   * 소유 프레임의 콘텐츠 영역 내측 모서리 반경 (`FrameEngine.contentCornerRadii`).
   * `FrameEngine`이 이미지 엔진 구축/동기화 시 주입한다 — 둥근 모서리에 의해
   * 잘려나간 코너 바깥의 픽셀을 오버랩 판정에서 제외하는 근거가 된다.
   * `null` = 소유 프레임에 모서리 둥글기 없음 (기존 판정과 바이트 동일).
   */
  private _contentCornerRadii: ResolvedCornerRadii | null = null;
  /**
   * 소유 프레임의 S(지면 절대)→P 아핀 변환 — 승격된 absTransformS 주입 (§2.2).
   * 소비 좌표(contentAbsRect/displayRect)는 지면 절대이므로 프레임-로컬
   * absTransform을 주입하면 조상 병진 이중 적용. `null` = 조상에 회전 없음 —
   * 경계 API(buildPrintPostData 등)는 항등 수렴.
   */
  private _absTransform: AbsTransform | null = null;
  private _id: string | undefined;
  private _zIndex: number | undefined;

  /** 성능 캐시: displayRect. contentAbsRect/data 변경 시 무효화. */
  private _displayRectCache: AbsRect | null = null;
  private _displayRectDirty: boolean = true;

  /** 성능 캐시: 행별 opaque 컬럼 bitmap. rgbaData 설정 시 1회 빌드. computeSimplePixelTextWrap에서 O(H_line) lookups로 사용. */
  private _opaqueRowBitmap: Uint8Array[] | null = null;

  private _dirty: boolean = false;

  static create(data: ImageEngineData): ImageEngine {
    return new this(data);
  }

  private constructor(data: ImageEngineData) {
    this._data = normalizeImageTransformFields(data);
  }

  set data(d: ImageEngineData) {
    this._data = normalizeImageTransformFields(d);
    this._displayRectDirty = true;
  }

  get data(): ImageEngineData {
    return this._data;
  }

  set id(v: string | undefined) {
    this._id = v;
  }

  get id(): string | undefined {
    return this._id;
  }

  set zIndex(v: number | undefined) {
    this._zIndex = v;
    this._dirty = true;
  }

  get zIndex(): number | undefined {
    return this._zIndex;
  }

  set contentAbsRect(rect: AbsRect | null) {
    this._contentAbsRect = rect;
    this._displayRectDirty = true;
    this._dirty = true;
  }

  get contentAbsRect(): AbsRect | null {
    return this._contentAbsRect;
  }

  /**
   * 소유 프레임의 콘텐츠 영역 내측 모서리 반경 (mm).
   *
   * `FrameEngine`이 `contentAbsRect`와 같은 시점에 주입한다. `null` 또는
   * 모두 0인 반경은 클리핑 없음을 의미한다.
   *
   * @returns 내측 모서리 반경 (없으면 `null`)
   * @throws 없음
   */
  get contentCornerRadii(): ResolvedCornerRadii | null {
    return this._contentCornerRadii;
  }

  set contentCornerRadii(radii: ResolvedCornerRadii | null) {
    this._contentCornerRadii = radii;
    this._dirty = true;
  }

  /**
   * 소유 프레임의 외곽 경계 형태 (`'ellipse'` = 타원).
   *
   * `FrameEngine`이 이미지 엔진 구축/동기화 시 주입한다 — 타원 밖 픽셀을
   * 오버랩 판정·클리핑에서 제외하는 근거가 된다. `contentCornerRadii`와
   * 상호 배타이며 shape이 우선한다 (shape이면 반경은 소비되지 않는다).
   * `null` = 소유 프레임이 사각형 (기존 판정과 바이트 동일).
   */
  private _clipShape: 'ellipse' | null = null;

  /** 소유 프레임의 shape (borderRadius와 상호 배타 — shape 우선). */
  get clipShape(): 'ellipse' | null {
    return this._clipShape;
  }

  set clipShape(v: 'ellipse' | null) {
    this._clipShape = v;
    this._dirty = true;
  }

  /**
   * 소유 프레임의 S(지면 절대)→P 아핀 변환 (승격 계약 — §2.2).
   * `null` = 회전 없음 (항등 수렴 — 기존 비회전 문서에서는 설정되지 않는다).
   */
  set absTransform(t: AbsTransform | null) {
    this._absTransform = t;
    this._dirty = true;
  }

  get absTransform(): AbsTransform | null {
    return this._absTransform;
  }

  set rgbaData(input: RgbaData | null) {
    this._rgbaData = input;
    this._opaqueRowBitmap = input ? buildOpaqueRowBitmap(input) : null;
    this._rgbaDataVersion += 1;
  }

  get rgbaData(): RgbaData | null {
    return this._rgbaData;
  }

  /** rgbaData 설정 횟수 — 픽셀 내용 변경을 오버랩 캐시 해시에 반영하기 위한 모노토닉 버전. */
  get rgbaDataVersion(): number {
    return this._rgbaDataVersion;
  }

  /**
   * this 엔진에 rgbaData가 없으면 주어진 픽셀 데이터를 이관한다.
   *
   * 엔진 재구축(reparent) 또는 재사용(element reconcile) 시 이미지의 픽셀 진실
   * (rgbaData)이 유실되면 윤곽(contour) 오버랩이 테두리상자(frame)로 폴백했다가
   * 비동기 재로드 후 복귀해 깜빡인다. 이 관문이 "이미 rgbaData가 있으면 덮지
   * 않고, 없으면 이관"하는 단일 소스다.
   *
   * @param source - 이관할 픽셀 데이터 (없으면 no-op)
   * @returns 없음
   */
  setRgbaIfAbsent(source: RgbaData | null): void {
    if (!source || this._rgbaData) return;
    this.rgbaData = source;
  }

  /** 행별 opaque 컬럼 bitmap (rgbaData 설정 시 자동 빌드). */
  get opaqueRowBitmap(): Uint8Array[] | null {
    return this._opaqueRowBitmap;
  }

  /**
   * 배치 입력용 픽셀 데이터(`rgbaData`)와 파생 bitmap을 해제한다.
   *
   * **계약 (소비 파이프라인 전용)**: 이 엔진이 속한 문서의 **최종 배치가 모두
   * 확정된 뒤** — 이후 어떤 `layout()`/`layoutText()`도 실행되지 않음이 보장된
   * 뒤 — 에만 호출한다. contour 오버랩 회피는 재배치 시 실제 픽셀을 다시
   * 읽으므로, 배치가 남아 있는 상태에서 해제하면 회피가 frame 근사로 떨어진다.
   * DOM 편집 경로(재배치 가능성 상존)에서는 사용 금지.
   * `displayRect`·오버랩 결과·`extractData`·`printPostData` 등 기하 정보는
   * 유지되므로, 확정 후 추출·인쇄에는 영향이 없다.
   *
   * "rgbaData는 URL 변경 시에만 폐기" 원칙의 공식 예외 경로로, 소비자
   * (pdf-gen)가 문서 전체 배치 확정 후 대량 면의 픽셀 피크를 끊는 용도다.
   *
   * @returns 없음
   *
   * @example
   * ```ts
   * // Node 소비 파이프라인 — DocumentEngine.layout() + ensureCommitted() 이후
   * pageEngine.releaseImagePixels(); // 전 트리 이미지 픽셀 해제
   * ```
   */
  releasePixelData(): void {
    this.rgbaData = null;
  }

  get textWrapMode(): TextWrapMode {
    return this.effectiveTextWrapMode;
  }

  get textWrapOffset(): number | { top?: number; right?: number; bottom?: number; left?: number } | undefined {
    return this._data.textWrapOffset;
  }

  /**
   * 이미지 실제 표시 영역 (절대 좌표, mm).
   *
   * objectFit 모드에 따라 단일 소스로 계산한다:
   * - `'cover'`/`'contain'`/`'fill'`: 입력 x/y/width/height를 **무시**하고
   *   `computeObjectFit()` 결과만 사용한다. `contentAbsRect`가 없으면
   *   계산 불가(빈 rect), 원본 크기 미설정이면 프레임 영역으로 폴백.
   * - `'none'`: 입력 x/y/width/height를 그대로 사용한다. 생략된 필드는
   *   x/y → 0, width/height → originalWidth/originalHeight(1:1) 폴백.
   *   `contentAbsRect`가 없으면 입력값을 절대 좌표로 해석한다.
   *
   * 메모이제이션: contentAbsRect/data 변경 시 dirty 플래그로 무효화.
   *
   * @returns 표시 영역 AbsRect
   *
   * @example
   * ```ts
   * // cover: 원본 100×50mm → 프레임 80×80mm → { absLeft: frame.x-60, absTop: frame.y, 160, 80 }
   * // none + { x: 10, y: 5, width: 50, height: 25 } → 프레임 내 (10, 5)에 50×25mm 배치
   * ```
   */
  get displayRect(): AbsRect {
    if (this._displayRectCache !== null && !this._displayRectDirty) {
      return this._displayRectCache;
    }

    const content = this._contentAbsRect;
    const objectFit = this.effectiveObjectFit;
    let result: AbsRect;

    if (objectFit === 'none') {
      // none: 입력 x/y/width/height를 그대로 사용.
      // width/height 생략 시 originalWidth/originalHeight(1:1) 폴백.
      const w = this._data.width ?? this.effectiveOriginalWidth ?? 0;
      const h = this._data.height ?? this.effectiveOriginalHeight ?? 0;
      const relX = this.effectiveX;
      const relY = this.effectiveY;

      result = content
        ? {
            absLeft: content.absLeft + relX,
            absTop: content.absTop + relY,
            absWidth: w,
            absHeight: h,
          }
        : {
            absLeft: relX,
            absTop: relY,
            absWidth: w,
            absHeight: h,
          };
    } else if (!content) {
      // cover/contain/fill이지만 contentAbsRect 미설정(초기 라이프사이클):
      // 계산 불가 — 빈 rect.
      result = { absLeft: 0, absTop: 0, absWidth: 0, absHeight: 0 };
    } else {
      const origW = this.effectiveOriginalWidth;
      const origH = this.effectiveOriginalHeight;

      if (origW <= 0 || origH <= 0) {
        // 원본 크기 미설정 — 프레임 영역으로 폴백(기존 동작 유지).
        result = content;
      } else {
        const fit = computeObjectFit({
          fit: objectFit,
          originalWidth: origW,
          originalHeight: origH,
          frameWidth: content.absWidth,
          frameHeight: content.absHeight,
        });

        result = {
          absLeft: content.absLeft + fit.x,
          absTop: content.absTop + fit.y,
          absWidth: fit.width,
          absHeight: fit.height,
        };
      }
    }

    this._displayRectCache = result;
    this._displayRectDirty = false;
    return result;
  }

  computeTextWrap(lineRectMm: MmRect): TextWrapResult {
    const textWrapMode = this.effectiveTextWrapMode;
    if (textWrapMode === 'none') {
      return { direction: 'NONE', parts: [] };
    }

    if (Math.abs(this.rotation) > 1e-9) {
      const offset = this._data.textWrapOffset;
      const pad = offset === undefined
        ? null
        : typeof offset === 'number'
          ? { top: offset, right: offset, bottom: offset, left: offset }
          : {
              top: offset.top ?? 0,
              right: offset.right ?? 0,
              bottom: offset.bottom ?? 0,
              left: offset.left ?? 0,
            };
      return computeTransformedImageTextWrap(
        lineRectMm,
        identityTransform(),
        null,
        {
          rgbaData: this._rgbaData,
          opaqueRowBitmap: this._opaqueRowBitmap,
          textWrapMode,
          textWrapOffset: this._data.textWrapOffset,
          displayRect: this.displayRect,
          contentAbsRect: this._contentAbsRect,
          contentCornerRadii: this._contentCornerRadii,
          clipShape: this._clipShape ?? undefined,
          flipX: this.flipX,
          flipY: this.flipY,
          rotation: this.rotation,
        },
        pad,
      );
    }

    const displayRect: AbsRect = this.displayRect;

    // displayRect를 contentAbsRect로 클램프하여 프레임 밖 잘린 부분을 오버랩 판정에서 제외.
    // cover 모드 등에서 displayRect가 contentAbsRect 밖으로 넘칠 때,
    // 넘친 부분은 실제로 보이지 않으므로 오버랩 영역에서 제외되어야 한다.
    const clampedAbsRect = clampAbsRectToContent(displayRect, this._contentAbsRect);

    if (clampedAbsRect.absWidth <= 0 || clampedAbsRect.absHeight <= 0) {
      return { direction: 'NONE', parts: [] };
    }

    // 소유 프레임의 둥근 모서리 클리핑 반경 — 'frame' 모드 현(chord) 판정과
    // 'contour' 픽셀 스캔에서 잘려나간 코너 바깥 영역을 제외하는 근거.
    // 모두 0이면 키를 생략해 기존 판정 결과와 바이트 동일.
    const contentCornerRadii = this._contentCornerRadii;
    const isEllipse = this._clipShape === 'ellipse';
    const hasCornerClip = !isEllipse
      && contentCornerRadii !== null
      && hasNonZeroCornerRadius(contentCornerRadii);

    return computeTextWrapSizeMm(lineRectMm, {
      absRect: clampedAbsRect,
      textWrapMode,
      textWrapOffset: this._data.textWrapOffset,
      ...(isEllipse
        ? { shape: 'ellipse' as const }
        : hasCornerClip
          ? { cornerRadii: contentCornerRadii }
          : {}),
      image: this._rgbaData ? {
        rgbaData: this._rgbaData,
        textWrapMode,
        textWrapOffset: this._data.textWrapOffset,
        opaqueRowBitmap: this._opaqueRowBitmap,
        displayRect,
        flipX: this.flipX,
        flipY: this.flipY,
        rotation: this.rotation,
        ...(isEllipse
          ? { clipShape: 'ellipse' as const }
          : hasCornerClip
            ? { contentCornerRadii }
            : {}),
      } : null,
      contentType: 'image',
    });
  }

  layout(): { cropRectMm: AbsRect; displayRectMm: AbsRect } {
    const rect = this.displayRect;
    this._dirty = false;
    return {
      cropRectMm: rect,
      displayRectMm: rect,
    };
  }

  get dpi(): number {
    return this._data.dpi ?? DEFAULT_IMAGE_DPI;
  }

  get effectiveTextWrapMode(): TextWrapMode {
    return this._data.textWrapMode ?? 'contour';
  }

  get effectiveObjectFit(): ImageObjectFit {
    return this._data.objectFit ?? 'cover';
  }

  get effectiveX(): number {
    return this._data.x ?? 0;
  }

  get effectiveY(): number {
    return this._data.y ?? 0;
  }

  get effectiveWidth(): number {
    return this._data.width ?? 0;
  }

  get effectiveHeight(): number {
    return this._data.height ?? 0;
  }

  get effectiveOriginalWidth(): number {
    return this._data.originalWidth ?? 0;
  }

  get effectiveOriginalHeight(): number {
    return this._data.originalHeight ?? 0;
  }

  get flipX(): boolean {
    return this._data.flipX === true;
  }

  get flipY(): boolean {
    return this._data.flipY === true;
  }

  get rotation(): number {
    return this._data.rotation ?? 0;
  }

  /**
   * 이미지 콘텐츠 반전·개별 회전의 S 공간 아핀 변환 (`displayRect` 중심 기준).
   * 무변환이면 `identityTransform()`을 반환한다.
   */
  get contentTransform(): AbsTransform {
    return buildImageContentTransform(
      this.displayRect,
      this._data.flipX,
      this._data.flipY,
      this._data.rotation,
    );
  }

  set flipX(value: boolean | undefined) {
    const next = normalizeImageFlip(value);
    if (this._data.flipX === next) return;
    if (next) {
      this._data = { ...this._data, flipX: true };
    } else {
      const { flipX: _removed, ...rest } = this._data;
      this._data = rest;
    }
    this._dirty = true;
  }

  set flipY(value: boolean | undefined) {
    const next = normalizeImageFlip(value);
    if (this._data.flipY === next) return;
    if (next) {
      this._data = { ...this._data, flipY: true };
    } else {
      const { flipY: _removed, ...rest } = this._data;
      this._data = rest;
    }
    this._dirty = true;
  }

  set rotation(value: number | undefined) {
    const next = normalizeImageRotation(value);
    if (this._data.rotation === next) return;
    if (next !== undefined) {
      this._data = { ...this._data, rotation: next };
    } else {
      const { rotation: _removed, ...rest } = this._data;
      this._data = rest;
    }
    this._dirty = true;
  }

  /**
   * 소유 프레임/페이지 대칭 반전(`FrameEngine.flipLayout`) 시 이미지 콘텐츠도
   * 함께 반전시킨다. 한 축만 반전된 경우 개별 회전 각도의 부호도 반전한다.
   */
  flipLayout(
    axis: 'horizontal' | 'vertical' | 'both',
    containerWidth: number,
    containerHeight: number,
  ): void {
    const nextFlipX = axis === 'horizontal' || axis === 'both' ? !this.flipX : this.flipX;
    const nextFlipY = axis === 'vertical' || axis === 'both' ? !this.flipY : this.flipY;
    const singleAxisFlip = axis === 'horizontal' || axis === 'vertical';
    const nextRotation = singleAxisFlip ? -this.rotation : this.rotation;

    let nextX = this._data.x;
    let nextY = this._data.y;
    if (this.effectiveObjectFit === 'none') {
      const w = this._data.width ?? this.effectiveOriginalWidth ?? 0;
      const h = this._data.height ?? this.effectiveOriginalHeight ?? 0;
      if (axis === 'horizontal' || axis === 'both') {
        nextX = containerWidth - (this._data.x ?? 0) - w;
      }
      if (axis === 'vertical' || axis === 'both') {
        nextY = containerHeight - (this._data.y ?? 0) - h;
      }
    }

    this._data = normalizeImageTransformFields({
      ...this._data,
      ...(nextX !== undefined && { x: nextX }),
      ...(nextY !== undefined && { y: nextY }),
      flipX: nextFlipX,
      flipY: nextFlipY,
      rotation: nextRotation,
    });
    this._displayRectDirty = true;
  }

  // ── 개별 setter (dirty 표시만, layout() 호출 시 원자 반영) ──

  set x(value: number | undefined) {
    if (this._data.x === value) return;
    this._data = { ...this._data, x: value };
    this._displayRectDirty = true;
    this._dirty = true;
  }

  set y(value: number | undefined) {
    if (this._data.y === value) return;
    this._data = { ...this._data, y: value };
    this._displayRectDirty = true;
    this._dirty = true;
  }

  set width(value: number | undefined) {
    if (this._data.width === value) return;
    this._data = { ...this._data, width: value };
    this._displayRectDirty = true;
    this._dirty = true;
  }

  set height(value: number | undefined) {
    if (this._data.height === value) return;
    this._data = { ...this._data, height: value };
    this._displayRectDirty = true;
    this._dirty = true;
  }

  set dpi(value: number) {
    if ((this._data.dpi ?? DEFAULT_IMAGE_DPI) === value) return;
    this._data = { ...this._data, dpi: value };
    this._dirty = true;
  }

  set url(value: string) {
    if (this._data.url === value) return;
    this._data = { ...this._data, url: value };
    this._dirty = true;
  }

  set textWrapMode(value: TextWrapMode) {
    if ((this._data.textWrapMode ?? 'contour') === value) return;
    this._data = { ...this._data, textWrapMode: value };
    this._dirty = true;
  }

  set textWrapOffset(value: number | { top?: number; right?: number; bottom?: number; left?: number } | undefined) {
    if (this._data.textWrapOffset === value) return;
    this._data = { ...this._data, textWrapOffset: value };
    this._dirty = true;
  }

  set objectFit(value: ImageObjectFit) {
    if ((this._data.objectFit ?? 'cover') === value) return;
    this._data = { ...this._data, objectFit: value };
    this._displayRectDirty = true;
    this._dirty = true;
  }

  set originalWidth(value: number | undefined) {
    if (this._data.originalWidth === value) return;
    this._data = { ...this._data, originalWidth: value };
    this._displayRectDirty = true;
    this._dirty = true;
  }

  set originalHeight(value: number | undefined) {
    if (this._data.originalHeight === value) return;
    this._data = { ...this._data, originalHeight: value };
    this._displayRectDirty = true;
    this._dirty = true;
  }

  /** 개별 setter로 인해 커밋되지 않은 변경이 있는지 여부. */
  get dirty(): boolean {
    return this._dirty;
  }

  get extractData(): ImageData {
    if (this._dirty) throw createDirtyError('ImageEngine');
    const d = this._data;

    // 엔진-우선: x/y/width/height는 displayRect(모드별 단일 소스)에서 산출.
    // contentAbsRect가 있으면 프레임 기준 상대 좌표로 변환.
    const display = this.displayRect;
    const content = this._contentAbsRect;
    const x = content ? display.absLeft - content.absLeft : display.absLeft;
    const y = content ? display.absTop - content.absTop : display.absTop;

    return {
      type: 'image',
      id: this._id,
      url: d.url,
      x,
      y,
      width: display.absWidth,
      height: display.absHeight,
      dpi: this.dpi,
      textWrapOffset: d.textWrapOffset,
      textWrapMode: this.effectiveTextWrapMode,
      zIndex: this._zIndex ?? 0,
      originalWidth: this.effectiveOriginalWidth,
      originalHeight: this.effectiveOriginalHeight,
      objectFit: this.effectiveObjectFit,
      ...(this._data.flipX ? { flipX: true } : {}),
      ...(this._data.flipY ? { flipY: true } : {}),
      ...(this._data.rotation !== undefined && this._data.rotation !== 0 ? { rotation: this._data.rotation } : {}),
      ...(this._data.colorizeColor !== undefined ? { colorizeColor: this._data.colorizeColor } : {}),
      ...(this._data.colorizeTint !== undefined && this._data.colorizeTint !== 100 ? { colorizeTint: this._data.colorizeTint } : {}),
      ...(typeof this._data.colorizeOverprint === 'boolean' ? { colorizeOverprint: this._data.colorizeOverprint } : {}),
      ...(() => {
        const placedSpotInks = normalizePlacedSpotInks(this._data.placedSpotInks);
        return placedSpotInks !== undefined ? { placedSpotInks } : {};
      })(),
    };
  }

  /**
   * 이 이미지의 printPostData를 생성한다.
   *
   * @param absRect - 소유 프레임의 콘텐츠 영역 (절대 좌표 mm)
   * @param clipBorderRadius - 소유 프레임의 콘텐츠 클리핑 반경 (mm).
   *   `FrameEngine.printPostData`가 `contentCornerRadii` 중 0이 아닌 값을 전달한다.
   *   생략/모두 0이면 `clipBorderRadius` 키를 생략한다 (omit-when-zero —
   *   기존 비둥근 문서의 print 스냅샷과 바이트 동일).
   * @param clipShape - 소유 프레임의 shape. `'ellipse'`면 타원 클리핑을 방출하고
   *   `clipBorderRadius`는 방출하지 않는다 (shape 우선, 상호 배타).
   * @returns printPostData 배열 (항상 1항목)
   * @throws 없음
   */
  buildPrintPostData(
    absRect: AbsRect,
    clipBorderRadius?: ResolvedCornerRadii,
    clipShape?: 'ellipse',
    resources?: { colorRegistry?: ColorRegistryEngine; inkManager?: InkManagerConfig },
  ): PrintPostData[] {
    const display = this.displayRect;
    const x = display.absLeft - absRect.absLeft;
    const y = display.absTop - absRect.absTop;
    const width = display.absWidth;
    const height = display.absHeight;

    const base = this.extractData;
    const data: ImageData = {
      ...base,
      x,
      y,
      width: width,
      height: height,
    };

    const colorRegistry = resources?.colorRegistry;
    const colorizeColorSpec: PrintColorSpec | undefined = resolveOptionalPrintColorSpec(
      colorRegistry,
      data.colorizeColor,
      {
        ...(data.colorizeTint !== undefined ? { tint: data.colorizeTint } : {}),
        ...(data.colorizeOverprint !== undefined ? { overprint: data.colorizeOverprint } : {}),
        isTextOrLine: false,
        ...(resources?.inkManager !== undefined ? { inkManager: resources.inkManager } : {}),
      },
    );
    const normalizedPlacedSpotInks = normalizePlacedSpotInks(data.placedSpotInks);
    const placedSpotInks = normalizedPlacedSpotInks !== undefined
      ? { placedSpotInks: normalizedPlacedSpotInks }
      : {};

    // omit-when-zero/undefined: 클리핑 반경/타원 shape가 존재할 때만 키를 방출한다.
    // shape(타원)이 cornerRadii보다 우선한다 (상호 배타).
    const clipEntry =
      clipShape === 'ellipse'
        ? { clipShape }
        : clipBorderRadius && hasNonZeroCornerRadius(clipBorderRadius)
          ? { clipBorderRadius }
          : {};

    // 계약 (docs/ENGINE.md § 13.3): 소유 프레임 회전 시 rect 원점에 T 적용.
    // 주입 변환은 S-abs 프레임(absTransformS)이므로 absRect 절대 좌표에 직접
    // 적용한다. data.x/y는 로컬 값 유지(§3.1 — 회전이 크기/로컬 좌표를 바꾸지 않음).
    const t = this._absTransform;
    const rotated = isPrintRotated(t);
    if (rotated && t) {
      const contentOrigin = applyTransform(t, absRect.absLeft, absRect.absTop);
      const imgRotation = resolvePrintRotationField(t);
      return [{
        data,
        rect: {
          x: contentOrigin.x,
          y: contentOrigin.y,
          width: absRect.absWidth,
          height: absRect.absHeight,
        },
        ...(imgRotation !== undefined ? { rotation: imgRotation } : {}),
        ...clipEntry,
        ...(colorizeColorSpec !== undefined ? { colorizeColorSpec } : {}),
        ...placedSpotInks,
      }];
    }

    return [{
      data,
      rect: {
        x: absRect.absLeft,
        y: absRect.absTop,
        width: absRect.absWidth,
        height: absRect.absHeight,
      },
      ...clipEntry,
      ...(colorizeColorSpec !== undefined ? { colorizeColorSpec } : {}),
      ...placedSpotInks,
    }];
  }
}

const normalizeImageTransformFields = (d: ImageEngineData): ImageEngineData => {
  const {
    flipX: rawFx,
    flipY: rawFy,
    rotation: rawRot,
    colorizeTint: rawColorizeTint,
    colorizeOverprint: rawColorizeOverprint,
    placedSpotInks: rawPlacedSpotInks,
    ...rest
  } = d;
  const fx = normalizeImageFlip(rawFx);
  const fy = normalizeImageFlip(rawFy);
  const rot = normalizeImageRotation(rawRot);
  const colorizeTint = normalizeOptionalTint(rawColorizeTint);
  const normalizedPlacedSpotInks = normalizePlacedSpotInks(rawPlacedSpotInks);
  return {
    ...rest,
    ...(fx !== undefined ? { flipX: fx } : {}),
    ...(fy !== undefined ? { flipY: fy } : {}),
    ...(rot !== undefined ? { rotation: rot } : {}),
    ...(colorizeTint !== undefined ? { colorizeTint } : {}),
    ...(typeof rawColorizeOverprint === "boolean" ? { colorizeOverprint: rawColorizeOverprint } : {}),
    ...(normalizedPlacedSpotInks !== undefined
      ? { placedSpotInks: normalizedPlacedSpotInks }
      : {}),
  };
};