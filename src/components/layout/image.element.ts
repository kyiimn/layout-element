import { InheritStyle, ImageData, ImageObjectFit, PlacedSpotInkInfo, TextWrapMode } from "@/types";
import { LayoutFrameElement } from "./frame.element";
import { genUUID, createAiProcessingOverlay, setAiProcessingActive, isAiProcessingActive, removeAiProcessingOverlay, normalizeTint, computePositivePxFromMm, resolveDomSurfacePaint, syncDomOverprintAttr } from "@/utils";
import { DEFAULT_IMAGE_DPI } from "@/constants";
import { ImageEngine, normalizeImageFlip, normalizeImageRotation, toCssBorderRadiusMm, colorizeGrayscalePixels } from "@/engine";
import { arePlacedSpotInksEqual, normalizePlacedSpotInks } from "@/engine/document-normalize";
import { ColorRegistry } from "@/resource/color-registry";
import { GenerationGate } from "@/resource/resource-loader-base";

/**
 * URL 로더 함수 타입.
 *
 * 원본 URL을 받아 실제로 로드할 URL로 변환한다. 동기 또는 비동기로 동작할 수 있으며,
 * 인쇄 모드처럼 인라인 데이터(`data:` URL)를 직접 반환하는 시나리오도 지원한다.
 *
 * @param url 원본 URL (`ImageData.url`)
 * @param data 이미지 데이터 전체. 로더가 컨텍스트(예: `dpi`)를 참조할 때 사용
 * @returns 실제로 로드할 URL 문자열, 또는 로드하지 않을 경우 `undefined`/`null`
 *
 * @example
 * ```ts
 * // 동기 변환 예: CDN 경로로 치환
 * LayoutImageElement.urlLoader = (url) => `https://cdn.example.com/${url}`;
 *
 * // 비동기 변환 예: 서버에서 서명된 URL 발급
 * LayoutImageElement.urlLoader = async (url) => {
 *   const res = await fetch(`/api/sign?url=${encodeURIComponent(url)}`);
 *   const { signedUrl } = await res.json();
 *   return signedUrl;
 * };
 *
 * // 인쇄 모드: data: URL을 직접 반환
 * LayoutImageElement.urlLoader = (url) => `data:image/png;base64,...`;
 * ```
 */
export type URLLoader = (
  url: string,
  data: ImageData,
) => string | null | undefined | Promise<string | null | undefined>;

/**
 * 이미지 크롭 렌더링 요소. `<x-layout-image>` 커스텀 엘리먼트.
 *
 * `ImageData`를 받아 `<canvas>`를 사용해 크롭된 이미지를 렌더링한다.
 * 원본 이미지에서 `x`, `y`, `width`, `height`로 정의된 영역을
 * `dpi`를 기준으로 mm 단위로 변환하여 표시한다.
 *
 * ### Custom URL Loader
 *
 * 정적 멤버 `LayoutImageElement.urlLoader`에 {@link URLLoader}를 설정하면,
 * `render()` 시점에 원본 URL(`ImageData.url`)을 loader를 거쳐 실제 로드할 URL로 변환한다.
 * loader가 설정되지 않으면 원본 URL을 그대로 사용한다(기존 동작).
 * loader는 모든 이미지 요소 인스턴스에서 공유된다.
 *
 * @example
 * ```ts
 * // 로더 설정
 * LayoutImageElement.urlLoader = (url) => `https://cdn.example.com/${url}`;
 *
 * // 로더 해제 (원본 URL 직접 사용)
 * LayoutImageElement.urlLoader = undefined;
 * ```
 */
export class LayoutImageElement extends HTMLElement {
  private _inheritStyle?: InheritStyle;
  private _engine?: ImageEngine;

  private _canvas?: HTMLCanvasElement;
  private _shadowRoot: ShadowRoot;

  private _x?: number;
  private _y?: number;
  private _width?: number;
  private _height?: number;
  private _dpi: number = DEFAULT_IMAGE_DPI;
  private _url?: string;
  private _zIndex: number = 0;
  private _textWrapOffset?: number | { top?: number; right?: number; bottom?: number; left?: number };
  private _textWrapMode: TextWrapMode = 'contour';

  private _originalWidth?: number;
  private _originalHeight?: number;
  private _objectFit: ImageObjectFit = 'cover';
  private _flipX?: boolean;
  private _flipY?: boolean;
  private _rotation?: number;
  private _colorizeColor?: string;
  private _colorizeTint?: number;
  private _colorizeOverprint?: boolean;
  private _placedSpotInks?: PlacedSpotInkInfo[];

  /**
   * 캐싱된 `HTMLImageElement`. `render()`가 호출될 때마다 `new Image()`를 만들고
   * `onload`를 기다리는 비용을 피하기 위해, 한 번 로드한 이미지를 재사용한다.
   * 캐시 키는 `_cachedImageSrc`이며, `url`이나 `urlLoader` 결과가 바뀌면 무효화된다.
   */
  private _cachedImage?: HTMLImageElement;

  /**
   * `_cachedImage`가 로드된 resolved URL.
   * `_resolveUrl()` 결과와 비교하여 캐시 유효성을 판정한다.
   */
  private _cachedImageSrc?: string;

  /**
   * 진행 중인 이미지 로드 Promise. 같은 URL에 대한 `render()` 동시 호출 시
   * 중복 네트워크 요청을 방지한다.
   */
  private _imageLoadingPromise?: Promise<HTMLImageElement | null>;

  /** 진행 중인 `_imageLoadingPromise`의 대상 URL (동시 동일 URL 로드 병합 키). */
  private _inFlightImageSrc: string | null = null;

  /**
   * 캐싱된 `_resolveUrl()` 결과. `url`이 바뀌지 않는 한 재계산하지 않아
   * `render()`가 완전 동기 경로로 실행될 수 있다.
   */
  private _cachedResolvedUrl?: string | null;
  private _hasRenderedImage = false;
  private _cachedResolvedUrlChecked = false;

  private _renderGate?: GenerationGate;
  private _loadGate?: GenerationGate;

  /**
   * 전역 URL 로더. 모든 `LayoutImageElement` 인스턴스가 공유한다.
   *
   * `undefined`가 아니면 `render()` 시점에 원본 URL(`ImageData.url`)을 로더에 전달하여
   * 실제로 로드할 URL을 얻는다. `undefined`면 원본 URL을 그대로 사용한다.
   *
   * @example
   * ```ts
   * LayoutImageElement.urlLoader = async (url) => fetchSignedUrl(url);
   * ```
   */
  static urlLoader?: URLLoader;

  constructor() {
    super();
    this._shadowRoot = this.attachShadow({ mode: "open" });
  }

  connectedCallback() {
    this.layout();
    createAiProcessingOverlay(this._shadowRoot);
  }

  disconnectedCallback() {
    removeAiProcessingOverlay(this._shadowRoot);
    // 이미지 캐시(_cachedImage, _cachedImageSrc, _cachedResolvedUrl)를 보존한다.
    //
    // 부모 frame/document의 data setter reconcile 과정에서 appendChild가 같은
    // 부모 내에서 요소를 재배치할 때 브라우저가 disconnectedCallback을
    // 트리거한다. 이때 _clearImageCache()를 호출하면 캐시된 HTMLImageElement와
    // resolved URL이 날아가서, 이어지는 connectedCallback → render()가
    // 비동기 재로딩 경로(await _resolveUrl + await _loadImage)로 빠지고
    // canvas가 빈 상태로 페인트되어 이미지 깜빡임이 발생한다.
    //
    // disconnectedCallback은 "DOM에서 분리됨"을 의미할 뿐 "요소가 파괴됨"이
    // 아니므로, 이미지 캐시는 URL 변경(data/url setter)이나 명시적
    // _clearImageCache() 호출 시에만 무효화한다.
    //
    // 엔진을 부모 childEngines에서 splice하지 않는다 — frame.element.ts 참조.
    // PageEngine._buildTree()가 전체 트리를 재구축하므로 불필요하며,
    // 기존 엔진을 유지하는 편이 재사용 측면에서 더 효율적이다.
    //
    // blob URL의 수명은 imageUrlCache(모듈 레벨)에서 관리한다.
    // 요소가 DOM에서 분리되더라도 같은 세션 내에서 재사용될 수 있으므로
    // revokeObjectURL을 호출하지 않는다. 전체 해제는 앱 수명 주기
    // 종료 시 releaseLayoutImageCache()에서 수행한다.
  }

  /**
   * 이 이미지에 연결된 ImageEngine 인스턴스를 반환한다.
   *
   * 엔진은 `data` setter에서 생성/갱신되며,
   * RGBA 데이터는 `render()` 후 canvas에서 추출하여 주입된다.
   *
   * @returns ImageEngine 인스턴스. 연결 전이면 undefined.
   */
  get engine(): ImageEngine | undefined { return this._engine; }

  /**
   * 구조 계산: 스타일 규칙 생성 및 캔버스 요소 생성.
   * 첫 호출 시 `<style>`과 `<canvas>`를 shadow DOM에 추가한다.
   * 내부 전용. `layout()`에서만 호출된다.
   */
  private _layoutStructure() {
    if (!this.isConnected) return;

    if (!this.parentModel || !this._inheritStyle) return;

    let styleEl = this._shadowRoot.querySelector('style');
    let needsStyleInit = !styleEl
      || !styleEl.sheet
      || styleEl.sheet.cssRules.length === 0;

    if (needsStyleInit) {
      if (styleEl) styleEl.remove();
      styleEl = document.createElement("style");
      this._shadowRoot.appendChild(styleEl);
      if (!styleEl.sheet) throw new Error("stylesheet is not initialized");

      styleEl.sheet.insertRule(":host {}", 0);

      // 이미지 편집 모드 포커스 표시. EditManager.focusImage()가 설정하는
      // image-edit-focus 속성에 반응한다. 시각 테두리는 부모 frame의
      // selected(빨간 테두리) + text-focused(라벨 숨김)로 표현하므로
      // 여기서는 커서만 변경한다.
      styleEl.sheet.insertRule(
        ":host([image-edit-focus]) { cursor: move; }",
        1,
      );

      this._shadowRoot.appendChild(document.createElement('slot'));
    }

    if (!this._canvas || !this._canvas.isConnected) {
      this._canvas = document.createElement('canvas');
      Object.assign<CSSStyleDeclaration, Partial<CSSStyleDeclaration>>(
        this._canvas.style,
        {
          backgroundColor: 'transparent',
          height: "100%",
          width: "100%",
        }
      );
      this.appendChild(this._canvas);
    }
  }

  private _syncHostOverprintAttribute(): void {
    const ownerOpacity = this._resolveOwnerFrameOpacity();
    const opacityVisible = Number.isFinite(ownerOpacity) && ownerOpacity > 0;
    const paint = resolveDomSurfacePaint(this, {
      kind: "shape-fill",
      colorName: this._colorizeColor,
      tint: this._colorizeTint,
      overprint: this._colorizeOverprint,
      opacity: opacityVisible ? ownerOpacity : 0,
      geometryVisible: Boolean(this._url?.trim()) && (this._hasRenderedImage || !this._cachedResolvedUrlChecked),
    });
    syncDomOverprintAttr(this, paint.overprintActive);
  }

  /** 소유 `<x-layout-frame>` 조상의 유효 opacity를 곱산한다 (undefined = 1). */
  private _resolveOwnerFrameOpacity(): number {
    let opacity = 1;
    let el: Element | null = this.parentElement;
    while (el) {
      if (el.localName === 'x-layout-frame') {
        const o = (el as unknown as { opacity?: number }).opacity;
        opacity *= o !== undefined ? o : 1;
      }
      el = el.parentElement;
    }
    return opacity;
  }

  /**
   * CSS 스타일 적용: 이미지 위치/크기/z-index 스타일을 갱신한다.
   * 내부 전용. `layout()`에서만 호출된다.
   */
  private _applyStyle() {
    if (!this.isConnected) return;
    if (!this.parentModel || !this._inheritStyle) return;

    const paddingTop = this._inheritStyle.paddingTop || 0;

    const styleEl = this._shadowRoot.querySelector('style');
    const sheet = styleEl?.sheet;
    if (sheet && sheet.cssRules.length > 0) {
      const hostRule = sheet.cssRules[0] as CSSStyleRule;
      Object.assign<CSSStyleDeclaration, Partial<CSSStyleDeclaration>>(
        hostRule.style,
        {
          display: 'flex',
          height: `${this.absHeight}mm`,
          left: `${this.relLeft}mm`,
          position: 'absolute',
          top: `${paddingTop}mm`,
          width: `${this.absWidth}mm`,
          zIndex: `${this.zIndex}`,
        }
      );
    }

    this.refreshParentCornerClip();
    this.refreshParentShapeClip();
    this._syncHostOverprintAttribute();
  }

  /** 스와치 리소스 변경 시 data-overprint 속성 및 캔버스 렌더를 함께 갱신한다. */
  public refreshStyleResources(): void {
    this._syncHostOverprintAttribute();
    void this.render();
  }

  /**
   * 소유 프레임의 둥근 모서리에 맞춰 이 이미지의 클리핑을 갱신한다.
   *
   * `:host`는 프레임의 콘텐츠 영역(`contentAbsRect`)에 정확히 일치하므로
   * (`left/relLeft`, `top/paddingTop`, `width/height` = 콘텐츠 폭·높이),
   * 부모 엔진의 `contentCornerRadii`(패딩 반영 내측 반경)를 `border-radius`로
   * 적용하고 `overflow: hidden`으로 canvas를 클리핑한다 — 엔진의
   * `printPostData` `clipBorderRadius`·오버랩 픽셀 판정과 1:1 출력 일치.
   * 부모 엔진이 없거나 반경이 모두 0이면 인라인 스타일을 해제한다
   * (기존 직각 프레임 동작 불변).
   *
   * 프레임의 `borderRadius`/크기/패딩 변경 시 `LayoutFrameElement`가 호출하고,
   * 이미지 자체의 `_applyStyle()` 말미에서도 항상 호출된다.
   *
   * @returns 없음
   * @throws 없음
   */
  refreshParentCornerClip(): void {
    const parentEngine = this.parentElement?.engine;
    if (!parentEngine) {
      this.style.borderRadius = '';
      this.style.overflow = '';
      return;
    }
    const cssRadius = toCssBorderRadiusMm(parentEngine.contentCornerRadii);
    this.style.borderRadius = cssRadius;
    this.style.overflow = cssRadius ? 'hidden' : '';
  }

  /**
   * 소유 프레임의 타원 shape에 맞춰 이 이미지의 클리핑을 갱신한다.
   *
   * 캔버스 `:host`는 프레임 콘텐츠 영역(`contentAbsRect`)에 정확히 일치하므로
   * `clip-path: ellipse(50% 50%)`가 콘텐츠 타원과 1:1 일치한다. shape이 타원이면
   * corner 클리핑(border-radius)을 해제하고 clip-path를 적용하며(shape 우선),
   * 사각형이면 clip-path만 해제한다(코너 클리핑은 `refreshParentCornerClip` 담당).
   *
   * 프레임의 `shape` 변경 시 `LayoutFrameElement`가 호출한다.
   */
  refreshParentShapeClip(): void {
    const parentEngine = this.parentElement?.engine;
    if (parentEngine?.isEllipse === true) {
      this.style.borderRadius = '';
      this.style.clipPath = 'ellipse(50% 50% at 50% 50%)';
      this.style.overflow = 'hidden';
    } else {
      this.style.clipPath = '';
    }
  }

  /**
   * 레이아웃 오케스트레이터. `_layoutStructure()`와 `_applyStyle()`를 순서대로 호출한다.
   * 기존 호출자와의 호환성을 위해 유지한다.
   */
  layout() {
    if (!this.isConnected) return;

    this._layoutStructure();
    this._applyStyle();
  }

  /**
   * 캔버스 이미지 렌더링: 원본 이미지에서 크롭 영역을 추출하여 캔버스에 그린다.
   * `dpi`를 기준으로 픽셀/mm 변환을 수행한다.
   *
   * 깜빡임 방지를 위해 캔버스를 먼저 비우지 않는다. `_drawImage()`가 새 캔버스
   * 크기가 기존과 다를 때만 `width`/`height`를 설정(이때 내용이 지워진 뒤 즉시
   * `drawImage`로 채운다)하고, 크기가 같으면 `clearRect` + `drawImage`로
   * 교체한다. 캐시 히트 시에는 `await` 없이 완전 동기로 실행되므로 빈 프레임이
   * 노출되지 않는다.
   *
   * `urlLoader`가 설정되어 있으면 원본 URL을 loader에 전달하여 실제 로드할 URL을
   * 얻는다. loader가 `null`/`undefined`를 반환하면 이미지를 로드하지 않는다.
   */
  async render() {
    if (!this.isConnected || !this.canvas) return;
    const renderGate = (this._renderGate ??= new GenerationGate());
    const gen = renderGate.next();
    const requestedUrl = this.url;

    const ctx = this.canvas.getContext('2d')!;

    if (!requestedUrl) {
      this._cachedResolvedUrl = null;
      this._fillTransparent(ctx);
      this._syncHostOverprintAttribute();
      return;
    }

    // 캐시된 resolved URL이 있으면 await 없이 동기 경로로 진행
    let resolvedUrl: string | null | undefined;
    if (this._cachedResolvedUrl !== undefined && this._cachedResolvedUrl !== null) {
      resolvedUrl = this._cachedResolvedUrl;
    } else {
      resolvedUrl = await this._resolveUrl(requestedUrl);
      if (!renderGate.isCurrent(gen) || this.url !== requestedUrl || !this.isConnected) return;
      this._cachedResolvedUrl = resolvedUrl;
    }

    if (!resolvedUrl) {
      this._clearImageCache();
      this._hasRenderedImage = false;
      this._cachedResolvedUrlChecked = true;
      this._syncHostOverprintAttribute();
      this._fillTransparent(ctx);
      // 엔진 rgbaData는 보존되므로 오버랩 회피도 유지된다 — 영향 단락만
      // 최신 상태로 갱신한다.
      this._notifyTextWrapTextFrames();
      return;
    }

    // 캐시 히트: 동기 drawImage (await 없음, 빈 프레임 없음)
    if (this._cachedImage && this._cachedImageSrc === resolvedUrl) {
      this._drawImage(ctx, this._cachedImage);
      this._feedRgbaToEngine(this._cachedImage);
      this._notifyTextWrapTextFrames();
      return;
    }

    // 캐시 미스: 로드 후 그리기 (동일 URL 진행 중 로드는 캐시를 지우지 않고 병합한다)
    if (!(this._imageLoadingPromise && this._inFlightImageSrc === resolvedUrl)) {
      this._clearImageCache();
    }

    const img = await this._loadImage(resolvedUrl);
    if (!renderGate.isCurrent(gen) || this.url !== requestedUrl || !this.isConnected) return;
    if (!img) {
      // 로드 실패는 표시 수준의 실패다. 엔진 rgbaData는 보존되므로(
      // _clearImageCache가 더 이상 지우지 않음), 엔진에 이미지가 있다면
      // 오버랩 회피는 유지되는 것이 맞다. 영향 단락을 갱신해 DOM 캔버스가
      // 비어 있어도 엔진 판정과 인쇄 출력의 정합성을 유지한다.
      this._dispatchRenderError('image-load-failed', resolvedUrl);
      this._notifyTextWrapTextFrames();
      return;
    }
    this._drawImage(ctx, img);
    this._feedRgbaToEngine(img);

    this._notifyTextWrapTextFrames();
  }

  /**
   * 원본 이미지에서 RGBA 픽셀 데이터를 추출하여 ImageEngine에 주입한다.
   * object-fit 렌더링된 canvas가 아닌 원본 이미지 픽셀을 주입한다.
   */
  private _feedRgbaToEngine(img: HTMLImageElement): void {
    if (!this._engine) return;
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (w <= 0 || h <= 0) return;
    try {
      const tmpCanvas = document.createElement('canvas');
      tmpCanvas.width = w;
      tmpCanvas.height = h;
      const tmpCtx = tmpCanvas.getContext('2d')!;
      tmpCtx.drawImage(img, 0, 0);
      const imageData = tmpCtx.getImageData(0, 0, w, h);
      const rgbaData = {
        data: new Uint8Array(imageData.data.buffer),
        width: w,
        height: h,
      };
      this._engine.rgbaData = rgbaData;

      const parentFrameEngine = this.parentElement?.engine;
      if (parentFrameEngine) {
        const treeImgEngine = parentFrameEngine.childEngines.find(e => e instanceof ImageEngine) as ImageEngine | undefined;
        if (treeImgEngine && treeImgEngine !== this._engine) {
          treeImgEngine.rgbaData = rgbaData;
        }
      }
    } catch {
      // CORS taint 등 — 엔진은 rgbaData 없이 기하학적 fallback 사용
    }
  }

  /**
   * 이미지 로드 완료 후 오버랩되는 단락에게 재렌더링을 요청한다.
   * 최초 로딩 시 이미지 canvas가 비어 있는 상태에서 단락이 먼저 렌더링되어
   * 오버랩 판정이 누락되는 문제를 해결한다.
   */
  private _notifyTextWrapTextFrames(): void {
    const parent = this.parentElement;
    if (!parent) return;
    parent.requestRerenderAffectedTextFrames();
  }

  /**
   * 캔버스를 투명하게 채운다. 캔버스 크기를 유지하면서 `clearRect`만 수행하여
   * 불필요한 리사이즈로 인한 깜빡임을 방지한다.
   */
  private _fillTransparent(ctx: CanvasRenderingContext2D): void {
    ctx.clearRect(0, 0, this.canvas!.width, this.canvas!.height);
  }

  /**
   * `HTMLImageElement`를 로드하고 캐싱한다.
   * 같은 `src`에 대한 동시 호출은 진행 중인 Promise를 재사용하여 중복 네트워크
   * 요청을 방지한다.
   *
   * @param src - 로드할 이미지 URL
   * @returns 로드된 `HTMLImageElement`. 로드 실패 시 `null`
   */
  private _loadImage(src: string): Promise<HTMLImageElement | null> {
    if (this._imageLoadingPromise && this._inFlightImageSrc === src) {
      return this._imageLoadingPromise;
    }

    const loadGate = (this._loadGate ??= new GenerationGate());
    const loadGen = loadGate.next();
    this._inFlightImageSrc = src;
    this._imageLoadingPromise = new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (!loadGate.isCurrent(loadGen)) {
          resolve(null);
          return;
        }
        this._cachedImage = img;
        this._cachedImageSrc = src;
        this._imageLoadingPromise = undefined;
        this._inFlightImageSrc = null;
        resolve(img);
      };
      img.onerror = () => {
        if (!loadGate.isCurrent(loadGen)) {
          resolve(null);
          return;
        }
        this._imageLoadingPromise = undefined;
        this._inFlightImageSrc = null;
        resolve(null);
      };
      img.src = src;
    });
    return this._imageLoadingPromise;
  }

  /**
   * 캔버스에 이미지를 그린다.
   *
   * 엔진의 `displayRect`(objectFit/originalWidth/originalHeight/contentAbsRect 기반)
   * 를 단일 소스로 사용하여 표시 위치와 크기를 결정한다. DOM이 독자적으로
   * x/y/width/height를 계산하지 않는다.
   *
   * 깜빡임 방지: 새 캔버스 크기가 기존과 같으면 `clearRect` + `drawImage`로
   * 교체하고, 다르면 `width`/`height`를 설정한 뒤 즉시 `drawImage`로 채운다.
   *
   * @param ctx - 캔버스 2D 컨텍스트
   * @param img - 로드된 이미지 (work 이미지)
   */
  private _drawImage(ctx: CanvasRenderingContext2D, img: HTMLImageElement): void {
    this._hasRenderedImage = true;
    this._cachedResolvedUrlChecked = true;
    if (typeof this._syncHostOverprintAttribute === "function") {
      this._syncHostOverprintAttribute();
    }
    const ppm = this.dpi / 25.4;
    const canvas = this.canvas!;

    const canvasW = computePositivePxFromMm(this.absWidth, ppm);
    const canvasH = computePositivePxFromMm(this.absHeight, ppm);
    if (canvasW === undefined || canvasH === undefined) return;

    if (canvas.width !== canvasW || canvas.height !== canvasH) {
      canvas.width = canvasW;
      canvas.height = canvasH;
    } else {
      ctx.clearRect(0, 0, canvasW, canvasH);
    }

    // 엔진-우선: displayRect가 objectFit 계산 결과의 단일 소스.
    // contentAbsRect가 없는 초기 라이프사이클에서는 effectiveX/Y/Width/Height(데이터 주입값) 폴백.
    const engine = this._engine;
    let dx: number;
    let dy: number;
    let dw: number;
    let dh: number;

    if (engine) {
      const displayRect = engine.displayRect;
      const content = engine.contentAbsRect;
      if (content) {
        // displayRect는 절대 좌표이므로 contentAbsRect 기준 상대 오프셋으로 변환
        dx = Math.round((displayRect.absLeft - content.absLeft) * ppm);
        dy = Math.round((displayRect.absTop - content.absTop) * ppm);
      } else {
        // contentAbsRect가 없으면 effectiveX/Y(데이터 주입값)를 상대 오프셋으로 사용
        dx = Math.round(engine.effectiveX * ppm);
        dy = Math.round(engine.effectiveY * ppm);
      }
      dw = Math.round(displayRect.absWidth * ppm);
      dh = Math.round(displayRect.absHeight * ppm);
    } else {
      // 엔진이 없는 극초기 폴백 (connectedCallback 이전)
      dx = 0;
      dy = 0;
      dw = Math.round(this.absWidth * ppm);
      dh = Math.round(this.absHeight * ppm);
    }

    const flipX = engine ? engine.flipX : this._flipX === true;
    const flipY = engine ? engine.flipY : this._flipY === true;
    const rotation = engine ? engine.rotation : (this._rotation ?? 0);
    const hasRot = Math.abs(rotation) > 1e-9;

    try {
      if (!flipX && !flipY && !hasRot) {
        ctx.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight, dx, dy, dw, dh);
      } else {
        ctx.save();
        ctx.translate(dx + dw / 2, dy + dh / 2);
        if (hasRot) {
          ctx.rotate((rotation * Math.PI) / 180);
        }
        if (flipX || flipY) {
          ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
        }
        ctx.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight, -dw / 2, -dh / 2, dw, dh);
        ctx.restore();
      }
      this._applyColorize(ctx, canvasW, canvasH);
    } catch (e) {
      this._dispatchRenderError('image-draw-failed', String(e));
    }
  }

  /**
   * 그레이스케일/1비트 이미지 캔버스에 별색 착색을 적용한다.
   *
   * @param ctx - 캔버스 2D 컨텍스트
   * @param width - 캔버스 픽셀 폭
   * @param height - 캔버스 픽셀 높이
   * @returns 없음
   * @throws 없음 — 캔버스 픽셀 API가 없는 환경에서는 무동작
   */
  private _applyColorize(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    if (!this._colorizeColor) return;
    if (typeof ctx.getImageData !== "function" || typeof ctx.putImageData !== "function") return;
    let spot: { rgb: { r: number; g: number; b: number }; effectiveTint: number } | undefined;
    try {
      const docEl = this.closest?.("x-layout-document") as
        | { colorRegistry?: ColorRegistry; resources?: { colorRegistry?: ColorRegistry } }
        | null
        | undefined;
      const registry =
        docEl?.colorRegistry ??
        docEl?.resources?.colorRegistry ??
        ColorRegistry.getInstance();
      if (!registry.ready) return;
      spot = registry.resolveColorizeSpotRgb(this._colorizeColor, this._colorizeTint ?? 100);
    } catch {
      return;
    }
    if (!spot) return;
    try {
      const imageData = ctx.getImageData(0, 0, width, height);
      const colored = colorizeGrayscalePixels(
        new Uint8Array(imageData.data.buffer, imageData.data.byteOffset, imageData.data.byteLength),
        spot.rgb,
        spot.effectiveTint,
      );
      imageData.data.set(colored);
      ctx.putImageData(imageData, 0, 0);
    } catch {
      // CORS taint 등 캔버스 픽셀 접근 불가 시 원본 표시 유지
    }
  }

  /**
   * `render-error` CustomEvent를 디스패치한다.
   *
   * @param type - 에러 타입 (`'image-load-failed'` | `'image-draw-failed'`)
   * @param message - 에러 메시지
   */
  private _dispatchRenderError(type: string, message: string): void {
    this.dispatchEvent(new CustomEvent('render-error', {
      detail: { id: this.id, type, message },
      bubbles: true,
      composed: true,
    }));
  }

  /**
   * DOM 표시 캐시(resolved URL, HTMLImageElement, 로딩 Promise)를 무효화한다.
   * `url`/`data` 세터 변경이나 캐시 미스 재시도 시 호출하여 새 이미지를 강제로 로드하게 한다.
   *
   * 엔진 `rgbaData`는 지우지 않는다 — 오버랩 판정의 진실은 엔진이 소유하며,
   * DOM 로드 실패는 표시 수준의 문제일 뿐이다. 인쇄/내보내기는 엔진 픽셀로
   * 그리므로 DOM 로드 실패와 무관하게 이미지가 출력된다. rgbaData는
   * 성공 경로(`_feedRgbaToEngine`)가 다시 주입하거나, 엔진 데이터 교체에서
   * 무효화된다.
   */
  private _clearImageCache(): void {
    this._hasRenderedImage = false;
    this._cachedResolvedUrlChecked = false;
    this._cachedImage = undefined;
    this._cachedImageSrc = undefined;
    this._imageLoadingPromise = undefined;
    this._inFlightImageSrc = null;
    this._cachedResolvedUrl = undefined;
  }

  /**
   * 원본 URL을 로더를 거쳐 실제 로드할 URL로 변환한다.
   *
   * @param url 원본 URL (`ImageData.url`)
   * @returns 실제로 로드할 URL. `null`/`undefined`면 로드하지 않음
   */
  private async _resolveUrl(url: string): Promise<string | null | undefined> {
    const loader = LayoutImageElement.urlLoader;
    if (!loader) return url;
    const result = await loader(url, this.data);
    return result;
  }



  set data(data: ImageData) {
    if (!data.id) data = { ...data, id: genUUID() };
    if (data.id !== undefined) this.id = data.id;
    if (data.zIndex !== undefined) this._zIndex = data.zIndex;
    if (data.textWrapOffset !== undefined) this._textWrapOffset = data.textWrapOffset;
    if (data.textWrapMode !== undefined) this._textWrapMode = data.textWrapMode;

    const urlChanged = this._url !== data.url;
    this._x = data.x;
    this._y = data.y;
    this._width = data.width;
    this._height = data.height;
    this._dpi = data.dpi;
    this._url = data.url;
    this._originalWidth = data.originalWidth;
    this._originalHeight = data.originalHeight;
    this._objectFit = data.objectFit ?? 'cover';
    this._flipX = normalizeImageFlip(data.flipX);
    this._flipY = normalizeImageFlip(data.flipY);
    this._rotation = normalizeImageRotation(data.rotation);
    this._colorizeColor = data.colorizeColor;
    this._colorizeTint = normalizeTint(data.colorizeTint);
    this._colorizeOverprint = typeof data.colorizeOverprint === "boolean" ? data.colorizeOverprint : undefined;
    this._placedSpotInks = normalizePlacedSpotInks(data.placedSpotInks);

    if (urlChanged) {
      this._renderGate?.invalidate();
      this._loadGate?.invalidate();
      this._clearImageCache();
      if (this._engine) this._engine.rgbaData = null;
    }

    this._updateEngine();
    this._syncHostOverprintAttribute();

    this.layout();
    this.render();
  }

  /**
   * ImageEngine 인스턴스를 생성/갱신한다.
   *
   * 엔진-우선 원칙: x/y/width/height/objectFit/originalWidth/originalHeight를
   * 엔진에 전달하면 엔진의 `displayRect` getter가 모드별로 계산한다.
   * - `'cover'`/`'contain'`/`'fill'`: 입력 x/y/width/height를 무시하고 자동 계산.
   * - `'none'`: 입력 x/y/width/height를 그대로 사용.
   */
  private _updateEngine(): void {
    const parentFrame = this.parentElement;
    const parentFrameEngine = parentFrame?.engine;
    const existing = parentFrameEngine?.childEngines.find(e => e instanceof ImageEngine);
    if (existing && this._engine !== existing) {
      const preservedRgba = this._engine?.rgbaData ?? null;
      this._engine = existing;
      existing.setRgbaIfAbsent(preservedRgba);
    }

    const engineData = {
      url: this._url || '',
      x: this._x,
      y: this._y,
      width: this._width,
      height: this._height,
      dpi: this._dpi,
      textWrapOffset: this._textWrapOffset,
      textWrapMode: this._textWrapMode,
      objectFit: this._objectFit,
      originalWidth: this._originalWidth,
      originalHeight: this._originalHeight,
      ...(this._flipX ? { flipX: true } : {}),
      ...(this._flipY ? { flipY: true } : {}),
      ...(this._rotation !== undefined && this._rotation !== 0 ? { rotation: this._rotation } : {}),
      ...(this._colorizeColor !== undefined ? { colorizeColor: this._colorizeColor } : {}),
      ...(this._colorizeTint !== undefined && this._colorizeTint !== 100 ? { colorizeTint: this._colorizeTint } : {}),
      ...(typeof this._colorizeOverprint === "boolean" ? { colorizeOverprint: this._colorizeOverprint } : {}),
      ...(this._placedSpotInks !== undefined ? { placedSpotInks: this._placedSpotInks } : {}),
    };
    if (!this._engine) {
      this._engine = ImageEngine.create(engineData);
      if (parentFrameEngine) {
        parentFrameEngine.childEngines = [...parentFrameEngine.childEngines, this._engine];
      }
    } else {
      this._engine.data = engineData;
    }
    if (this._engine) {
      this._engine.id = this.id;
      this._engine.zIndex = this._zIndex;
      if (parentFrameEngine) {
        this._engine.contentAbsRect = parentFrameEngine.contentAbsRect;
        // 소유 프레임의 S-abs→P 아핀 (ENGINE.md § 13.2 승격 계약) —
        // contentAbsRect가 지면 절대이므로 absTransformS를 주입한다.
        this._engine.absTransform = parentFrameEngine.absTransformS;
      }
      this._engine.layout();
    }
  }

  /**
   * 이미지 표시 시작 X 위치 (mm).
   *
   * `objectFit`이 `'none'`일 때만 렌더링에 반영된다. 그 외 모드
   * (`cover`/`contain`/`fill`)에서는 엔진의 `displayRect`가 자동 계산한 값만 사용된다.
   */
  set x(value: number | undefined) {
    if (this._x === value) return;
    this._x = value;
    this._updateEngine();
    this.render();
    this.parentElement?.requestRerenderAffectedTextFrames();
  }

  /**
   * 이미지 표시 시작 Y 위치 (mm).
   *
   * `objectFit`이 `'none'`일 때만 렌더링에 반영된다. 그 외 모드
   * (`cover`/`contain`/`fill`)에서는 엔진의 `displayRect`가 자동 계산한 값만 사용된다.
   */
  set y(value: number | undefined) {
    if (this._y === value) return;
    this._y = value;
    this._updateEngine();
    this.render();
    this.parentElement?.requestRerenderAffectedTextFrames();
  }

  /**
   * 이미지 표시 너비 (mm).
   *
   * `objectFit`이 `'none'`일 때만 렌더링에 반영된다. 그 외 모드
   * (`cover`/`contain`/`fill`)에서는 엔진의 `displayRect`가 자동 계산한 값만 사용된다.
   */
  set width(value: number | undefined) {
    if (this._width === value) return;
    this._width = value;
    this._updateEngine();
    this.render();
    this.parentElement?.requestRerenderAffectedTextFrames();
  }

  /**
   * 이미지 표시 높이 (mm).
   *
   * `objectFit`이 `'none'`일 때만 렌더링에 반영된다. 그 외 모드
   * (`cover`/`contain`/`fill`)에서는 엔진의 `displayRect`가 자동 계산한 값만 사용된다.
   */
  set height(value: number | undefined) {
    if (this._height === value) return;
    this._height = value;
    this._updateEngine();
    this.render();
    this.parentElement?.requestRerenderAffectedTextFrames();
  }

  set dpi(value: number) {
    if (this._dpi === value) return;
    this._dpi = value;
    this._updateEngine();
    this.render();
  }

  set url(value: string | undefined) {
    if (this._url === value) return;
    this._url = value;
    this._renderGate?.invalidate();
    this._loadGate?.invalidate();
    this._clearImageCache();
    this._updateEngine();
    // URL이 실제로 바뀌었으므로 이전 이미지의 픽셀은 오버랩 판정에서
    // 무효다. 새 rgbaData는 로드 성공 후 _feedRgbaToEngine이 재주입한다.
    if (this._engine) this._engine.rgbaData = null;
    this.render();
  }

  /**
   * 서버에서 이미지 콘텐츠가 갱신된 경우(예: skipPathExtraction 변경으로
   * work PNG가 재생성됨) 캐시를 무효화하고 재로드한다.
   *
   * URL(`IMAGE/{uid}`)은 동일하므로 `url` setter는 no-op이 된다. 호스트가
   * 이 메서드를 호출해 요소 내부 캐시(해석 URL·HTMLImageElement)와 엔진
   * rgbaData를 무효화하고, `urlLoader`를 다시 거쳐 새 콘텐츠를 로드·렌더한다.
   *
   * @returns void — 실제 렌더링은 비동기(`render()`)로 진행된다.
   */
  reloadImage = (): void => {
    this._renderGate?.invalidate();
    this._loadGate?.invalidate();
    this._clearImageCache();
    if (this._engine) this._engine.rgbaData = null;
    this.render();
  };

  set zIndex(value: number) {
    if (this._zIndex === value) return;
    this._zIndex = value;
    this._updateEngine();
    this.layout();
    this.render();
    this.parentElement?.requestRerenderAffectedTextFrames();
  }

  set textWrapOffset(value: number | { top?: number; right?: number; bottom?: number; left?: number } | undefined) {
    if (this._textWrapOffset === value) return;
    this._textWrapOffset = value;
    this.layout();
    this._updateEngine();
    this.render();
    this.parentElement?.requestRerenderAffectedTextFrames();
  }

  get textWrapOffset() {
    return this._textWrapOffset;
  }

  /**
   * 오버랩 처리 모드를 설정한다.
   *
   * `'contour'` = 불투명 픽셀 윤곽 따라 흐름(기본값), `'frame'` = 프레임 rect 기준 오버랩,
   * `'none'` = 오버랩 회피 없음(텍스트가 이미지 아래에 쓰여짐).
   *
   * 변경 시 영향받는 단락을 재렌더링한다.
   *
   * @param value - 오버랩 모드
   */
  set textWrapMode(value: TextWrapMode) {
    if (this._textWrapMode === value) return;
    this._textWrapMode = value;
    this.layout();
    this._updateEngine();
    this.render();
    this.parentElement?.requestRerenderAffectedTextFrames();
  }

  get textWrapMode(): TextWrapMode {
    return this._textWrapMode;
  }

  set originalWidth(value: number | undefined) {
    this._originalWidth = value;
    this._updateEngine();
    this.render();
    this.parentElement?.requestRerenderAffectedTextFrames();
  }

  get originalWidth(): number | undefined {
    return this._originalWidth;
  }

  set originalHeight(value: number | undefined) {
    this._originalHeight = value;
    this._updateEngine();
    this.render();
    this.parentElement?.requestRerenderAffectedTextFrames();
  }

  get originalHeight(): number | undefined {
    return this._originalHeight;
  }

  set objectFit(value: ImageObjectFit) {
    if (this._objectFit === value) return;
    this._objectFit = value;
    this._updateEngine();
    this.render();
    this.parentElement?.requestRerenderAffectedTextFrames();
  }

  get objectFit(): ImageObjectFit {
    return this._objectFit;
  }

  set flipX(value: boolean | undefined) {
    const next = normalizeImageFlip(value);
    if (this._flipX === next) return;
    this._flipX = next;
    this._updateEngine();
    this.render();
    this.parentElement?.requestRerenderAffectedTextFrames();
  }

  get flipX(): boolean {
    return this._flipX === true;
  }

  set flipY(value: boolean | undefined) {
    const next = normalizeImageFlip(value);
    if (this._flipY === next) return;
    this._flipY = next;
    this._updateEngine();
    this.render();
    this.parentElement?.requestRerenderAffectedTextFrames();
  }

  get flipY(): boolean {
    return this._flipY === true;
  }

  set rotation(value: number | undefined) {
    const next = normalizeImageRotation(value);
    if (this._rotation === next) return;
    this._rotation = next;
    this._updateEngine();
    this.render();
    this.parentElement?.requestRerenderAffectedTextFrames();
  }

  get rotation(): number {
    return this._rotation ?? 0;
  }

  get colorizeColor(): string | undefined { return this._colorizeColor; }
  set colorizeColor(value: string | undefined) {
    if (this._colorizeColor === value) return;
    this._colorizeColor = value;
    this._syncHostOverprintAttribute();
    this._updateEngine();
    this.render();
  }

  get colorizeTint(): number | undefined { return this._colorizeTint; }
  set colorizeTint(value: number | undefined) {
    const next = normalizeTint(value);
    if (this._colorizeTint === next) return;
    this._colorizeTint = next;
    this._syncHostOverprintAttribute();
    this._updateEngine();
    this.render();
  }

  get colorizeOverprint(): boolean | undefined { return this._colorizeOverprint; }
  set colorizeOverprint(value: boolean | undefined) {
    const next = typeof value === "boolean" ? value : undefined;
    if (this._colorizeOverprint === next) return;
    this._colorizeOverprint = next;
    this._syncHostOverprintAttribute();
    this._layoutStructure();
    this._applyStyle();
    this._updateEngine();
    this.render();
  }

  get placedSpotInks(): PlacedSpotInkInfo[] | undefined {
    return normalizePlacedSpotInks(this._placedSpotInks);
  }
  set placedSpotInks(value: PlacedSpotInkInfo[] | undefined) {
    const next = normalizePlacedSpotInks(value);
    if (arePlacedSpotInksEqual(this._placedSpotInks, next)) return;
    this._placedSpotInks = next;
    this._updateEngine();
  }

  /**
   * AI 처리 중 상태를 반환한다.
   *
   * `data` getter에 포함되지 않는 휘발성 속성으로, 저장/직렬화 시 자동 제외된다.
   *
   * @returns AI 처리 중 여부
   *
   * @example
   * ```ts
   * if (imageElement.aiProcessing) {
   *   // AI 처리 중 로직
   * }
   * ```
   */
  get aiProcessing(): boolean {
    return isAiProcessingActive(this._shadowRoot);
  }

  /**
   * AI 처리 중 상태를 설정한다.
   *
   * `true`이면 요소를 반투명 오버레이로 덮고 shimmer + spinner 애니메이션을 표시한다.
   * 오버레이는 `pointer-events: auto`로 마우스 이벤트를 가로채 요소 조작을 차단한다.
   * `layout()`/`render()`를 트리거하지 않으므로 비용이 거의 없다.
   * `data` setter와 독립적이며 저장 시 직렬화되지 않는다.
   *
   * @param value - `true`면 AI 처리 중 오버레이 표시, `false`면 숨김
   *
   * @example
   * ```ts
   * // AI 처리 시작
   * imageElement.aiProcessing = true;
   *
   * // AI 처리 완료
   * imageElement.aiProcessing = false;
   * ```
   */
  set aiProcessing(value: boolean) {
    setAiProcessingActive(this._shadowRoot, value);
  }

  get data() {
    if (this._engine?.extractData) return this._engine.extractData;
    return this._rawData();
  }

  _rawData(): ImageData {
    // 엔진-우선: x/y/width/height는 엔진 displayRect(모드별 단일 소스)에서 산출.
    // - cover/contain/fill: 자동 계산값, - none: 입력값(엔진이 그대로 반환).
    // 엔진/콘텐츠 rect 미설정 초기 라이프사이클에서만 DOM 저장값을 폴백으로 사용.
    const engine = this._engine;
    let x: number | undefined = this._x;
    let y: number | undefined = this._y;
    let width: number | undefined = this._width;
    let height: number | undefined = this._height;

    if (engine && engine.contentAbsRect) {
      const displayRect = engine.displayRect;
      const content = engine.contentAbsRect;
      x = displayRect.absLeft - content.absLeft;
      y = displayRect.absTop - content.absTop;
      width = displayRect.absWidth;
      height = displayRect.absHeight;
    }

    return {
      id: this.id,
      zIndex: this._zIndex,
      textWrapOffset: this._textWrapOffset,
      textWrapMode: this._textWrapMode,
      x,
      y,
      width,
      height,
      dpi: this._dpi,
      url: this._url || '',
      originalWidth: this._originalWidth,
      originalHeight: this._originalHeight,
      objectFit: this._objectFit,
      ...(this._flipX ? { flipX: true } : {}),
      ...(this._flipY ? { flipY: true } : {}),
      ...(this._rotation !== undefined && this._rotation !== 0 ? { rotation: this._rotation } : {}),
      ...(this._colorizeColor !== undefined ? { colorizeColor: this._colorizeColor } : {}),
      ...(this._colorizeTint !== undefined && this._colorizeTint !== 100 ? { colorizeTint: this._colorizeTint } : {}),
      ...(typeof this._colorizeOverprint === "boolean" ? { colorizeOverprint: this._colorizeOverprint } : {}),
      ...(this._placedSpotInks !== undefined ? { placedSpotInks: this._placedSpotInks } : {}),
      type: this.type,
    };
  }

  get x() {
    const engine = this._engine;
    if (engine && engine.contentAbsRect) {
      return engine.displayRect.absLeft - engine.contentAbsRect.absLeft;
    }
    return this._x;
  }
  get y() {
    const engine = this._engine;
    if (engine && engine.contentAbsRect) {
      return engine.displayRect.absTop - engine.contentAbsRect.absTop;
    }
    return this._y;
  }
  get width() {
    const engine = this._engine;
    if (engine) return engine.displayRect.absWidth;
    return this._width;
  }
  get height() {
    const engine = this._engine;
    if (engine) return engine.displayRect.absHeight;
    return this._height;
  }
  get dpi() { return this._dpi; }
  get url() { return this._url; }
  get zIndex() { return this._zIndex; }

  get canvas() { return this._canvas; }
  get type() { return 'image' as const; }

  get parentElement() {
    return super.parentElement as LayoutFrameElement;
  }

  get parentModel() {
    return this.parentElement?.model;
  }

  set inheritStyle(style: InheritStyle | undefined) {
    this._inheritStyle = style;
    this.layout();
    this._updateEngine();
    this.render();
  }

  get inheritStyle() {
    return this._inheritStyle;
  }

  get relLeft() {
    return this._inheritStyle?.paddingLeft || 0;
  }

  get relTop() {
    if (!this._inheritStyle || !this.parentModel) return 0;
    return this._inheritStyle.paddingTop || 0;
  }

  get absLeft(): number {
    return this.parentElement.absLeft + this.relLeft;
  }

  get absTop(): number {
    return this.parentElement.absTop + this.relTop;
  }

  get absWidth() {
    if (!this._inheritStyle) return 0;
    return this._inheritStyle.parentWidth;
  }

  get absHeight() {
    if (!this._inheritStyle) return 0;
    return this._inheritStyle.parentHeight;
  }
}
customElements.define("x-layout-image", LayoutImageElement);