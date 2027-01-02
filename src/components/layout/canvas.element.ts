/**
 * `<x-layout-canvas>` — 문단 단위 canvas 텍스트 렌더러 (TEXT_ENGINE.md §28 (구 CANVAS_RENDERING.md 단계 2)).
 *
 * `TextFrameEngine.drawList`(mm 단위 드로잉 명령)를 `<canvas>` 1장으로 페인트한다.
 * 엔진-우선 계약:
 * - 좌표는 엔진 게터(drawList)만 소비 — paint 시점에 mm×ppm으로 변환 (§10 금지 5항).
 * - 폰트/색상은 runStyleRef를 페인트 시점에 해석 — stale 불가능 (§3.2 수정 설계).
 * - baseline은 `getCharAscentMm`(opentype ascender 엔진 게터)로 소비 — rect 역산 금지 (§4.1).
 * - 해상도 배율 = 호스트 scale × DPR, 총 캡 ≤4 — backing store는 로컬 px 기준,
 *   호스트 scale은 CSS transform (§28.3 메모리/DPR).
 * - 행두 걸침의 음수 x 돌출을 위해 좌우 bleed 여백 확보 (§8 걸침 클립).
 * - fillText는 `document.fonts` 폰트 로드 후에만 실행 (폰트별 FontFace.loaded 게이트).
 * - 히든 텍스트 레이어(a11y) 필수 — find-in-page·스크린리더 회복 (§7).
 *
 * @example
 * ```ts
 * const c = document.createElement('x-layout-canvas') as LayoutCanvasElement;
 * textFrame._shadowRoot.appendChild(c);
 * c.paint();  // drawList → canvas
 * ```
 *
 * @file src/components/layout/canvas.element.ts
 */

import {
  computePositiveOutlineStrokeMm,
  isPositiveFiniteNumber,
  isSkippableShapePaintColorName,
  isSkippableTextOutlineColorName,
  normalizeReservedLookupName,
  resolveImplicitBlackColorName,
} from "@/engine/color-resolver";
import { TextFrameEngine, resolveTextRunPaintColor } from "@/engine";
import type { DrawCommand, TextFrameDrawList } from "@/engine/paragraph-canvas";
import type { TextStyle, InheritStyle, TextInlineStyle } from "@/types";
import { SYSTEM_SWATCH_NONE } from "@/types";
import { resolveCssColorName } from "@/utils";
import { getActiveColorRevision } from "@/utils/css-color";
import { FontLoader } from "@/resource/font-loader";
import { ColorRegistry } from "@/resource/color-registry";
import {
  CROSS_REFERENCE_GUIDE_BG_COLOR,
  CROSS_REFERENCE_GUIDE_BORDER_COLOR,
  DEFAULT_CANVAS_DRAW_MODE,
  DEFAULT_PPM,
  MISSING_GLYPH_HIGHLIGHT_COLOR,
  VARIABLE_GUIDE_BG_COLOR,
  VARIABLE_GUIDE_BORDER_COLOR,
} from "@/constants/defaults";

const HOST_STYLE_ID = '__layout_canvas_style__';

/**
 * DPR 캡 — §28.3 메모리/DPR 정책 (backing store 과다 방지).
 *
 * 총 해상도 배율은 `호스트 scale × devicePixelRatio`이며 이 캡은 **총배율**에
 * 적용된다. 호스트 확대(150~200%) × 레티나(DPR 2)에서도 배치 등가 해상도를
 * 담보하기 위해 캡 4 — 200% × DPR 2 = 4가 정확히 커버된다.
 */
const MAX_DEVICE_PIXEL_RATIO = 4;

/** 텍스트 런의 채움/외곽선 색상을 해석한다 (canvas 경로·fillText 공용). */
const resolveCanvasRunPaint = (
  inline: TextInlineStyle | undefined,
  ts: TextStyle,
  fallbackStyle: TextStyle | undefined,
  inherit: Partial<InheritStyle>,
  kind: "color" | "outline",
): { name: string; tint: number } =>
  fallbackStyle !== undefined
    ? resolveTextRunPaintColor(inline, ts, fallbackStyle, kind, inherit)
    : resolveTextRunPaintColor(inline, ts, inherit, kind);

const resolveCanvasColorSafe = (
  colorRegistry: ColorRegistry,
  name: string,
  tint: number | undefined,
): string => {
  const resolvedName = resolveImplicitBlackColorName(name);
  try {
    return colorRegistry.getCSSColor(resolvedName, tint);
  } catch {
    const css = resolveCssColorName(resolvedName, tint);
    return css.startsWith("#") || css === "transparent" ? css : "transparent";
  }
};

const resolveCanvasPaintCss = (
  colorRegistry: ColorRegistry,
  paint: { name: string; tint: number },
): string => resolveCanvasColorSafe(colorRegistry, paint.name, paint.tint);

/**
 * glyph/fillText 공용 글리프 채움/외곽선 페인트 해석 SSOT.
 *
 * `_paintCharGlyph`와 `_paintChar`가 중복하던 채움/외곽선 해석을 단일 경로로
 * 통합한다. 채움과 외곽선이 모두 투명이면 `null`(페인트 스킵)을 반환한다.
 *
 * @param cmd - 단일 글자 드로잉 명령
 * @param colorRegistry - 색 해석 레지스트리
 * @returns 채움/외곽선 CSS·외곽선 페인트·가시성·외곽선 두께(mm), 스킵 시 `null`
 * @throws 없음
 */
const resolveCanvasGlyphPaint = (
  cmd: Extract<DrawCommand, { kind: 'char' }>,
  colorRegistry: ColorRegistry,
): {
  fillCss: string;
  outlinePaint: { name: string; tint: number } | null;
  hasFill: boolean;
  hasOutline: boolean;
  ol: number;
} | null => {
  const rs = cmd.runStyle;
  const inline = rs.inlineStyle;
  const ts: TextStyle = rs.textFrame.textStyle ?? {};
  const fallbackStyle = rs.textFrame.fallbackTextStyle;
  const inherit = (rs.textFrame.inheritStyle ?? {}) as Partial<InheritStyle>;

  const paintedColor = resolveCanvasRunPaint(inline, ts, fallbackStyle, inherit, "color");
  const fontSizeMm = cmd.fontSizeMm;
  const outlineEm = inline?.outline ?? ts.outline ?? fallbackStyle?.outline ?? inherit.outline ?? 0;
  const ol = computePositiveOutlineStrokeMm(outlineEm, fontSizeMm) ?? 0;
  const rawFillCss = normalizeReservedLookupName(paintedColor.name) !== SYSTEM_SWATCH_NONE
    ? resolveCanvasPaintCss(colorRegistry, paintedColor)
    : 'transparent';
  const hasFill = rawFillCss !== 'transparent';
  const outlinePaint = isPositiveFiniteNumber(ol)
    ? resolveCanvasRunPaint(inline, ts, fallbackStyle, inherit, "outline")
    : null;
  const rawOutlineCss =
    isPositiveFiniteNumber(ol) &&
    outlinePaint !== null &&
    !isSkippableTextOutlineColorName(outlinePaint.name)
      ? resolveCanvasPaintCss(colorRegistry, outlinePaint)
      : 'transparent';
  const hasOutline = rawOutlineCss !== 'transparent';
  if (!hasFill && !hasOutline) return null;
  return {
    fillCss: rawFillCss,
    outlinePaint,
    hasFill,
    hasOutline,
    ol,
  };
};

/** 걸침 돌출 bleed (mm) — 행두/행말 돌출량 상한 근사(글자 폭 ≤ 라인 폭 전제). */
const HANG_BLEED_MM = 20;

/** 글리프 Path2D LRU 캐시 용량 — 폰트×글자 조합 (문서 스케일에서 충분). */
const GLYPH_PATH_CACHE_CAPACITY = 8000;

/** 글리프 Path2D 캐시 — `(fontId|char)` 키, unitsPerEm 좌표계 경로. */
const glyphPathCache = new Map<string, Path2D | null>();

/** 파싱 폰트 객체 → 안정적 캐시 키. WeakMap으로 객체 수명에 추종한다. */
const parsedFontIds = new WeakMap<object, number>();
let parsedFontIdSeq = 0;
const fontIdOf = (parsedFont: object): number => {
  let id = parsedFontIds.get(parsedFont);
  if (id === undefined) {
    id = parsedFontIdSeq++;
    parsedFontIds.set(parsedFont, id);
  }
  return id;
};

/**
 * 가변 폰트(wght variation 축) 여부 — synthetic bold 판정에 소비한다.
 * 축이 있으면 wght 경로가 굵기를 소유하고, 없으면 정적 폰트로 synthetic
 * bold(fill+stroke 획 확장)가 그 책임을 이어받는다.
 *
 * @param parsedFont - 파싱된 폰트
 * @returns wght 축 보유 여부
 */
const hasWeightAxis = (parsedFont: NonNullable<ReturnType<FontLoader['getParsedFont']>>): boolean => {
  try {
    const fvar = (parsedFont as unknown as { tables?: { fvar?: { axes?: { tag?: string }[] } } }).tables?.fvar;
    return !!fvar?.axes?.some(a => a.tag === 'wght');
  } catch {
    return false;
  }
};

/**
 * synthetic bold 획 확장 두께(px) — 6단계(400~900) 선형 곡선.
 *
 * 400=기본(0), 900=최대 — 700이 기존 계약(fontSizePx/30)을 유지하도록
 * (weight−400)/300 × fontSizePx/30으로 정규화한다. 가변 폰트는 variation
 * 경로가 굵기를 소유하므로 0(이중 확장 방지) — hasWeightAxis가 그 판정을
 * 담당한다.
 *
 * @param weight - 요청 fontWeight (400~900 클램프)
 * @param fontSizePx - 글자 크기(px)
 * @param isVariableFont - 파싱 폰트가 wght 축을 보유하는지 (variation이 굵기 소유)
 * @returns 획 확장 두께(px). 400 또는 가변 폰트면 0
 */
const syntheticBoldThicknessPx = (weight: number, fontSizePx: number, isVariableFont: boolean): number => {
  if (isVariableFont) return 0;
  const w = Math.max(400, Math.min(900, weight));
  if (w <= 400) return 0;
  return (fontSizePx / 30) * ((w - 400) / 300);
};

/**
 * opentype 글리프 경로를 unitsPerEm 좌표계 Path2D로 변환해 캐시한다.
 *
 * opentype `getPath(x, y, fontSize, { xScale, yScale })`의 기본 스케일은
 * `fontSize / unitsPerEm`이고 `xScale: 1, yScale: 1`을 지정하면 폰트 원본
 * 좌표(unitsPerEm 스케일)가 유지된다. `getPath`가 이미 y-up 폰트 좌표계를
 * y-down 캔버스 좌표계로 반전(`-cmd.y`)하므로, 이 경로를 baseline 기준
 * 페인트에 그대로 쓸 수 있다. 폰트 크기 무관 재사용 — 페인트가
 * `ctx.scale(fontSizePx / unitsPerEm)`으로 변환한다.
 *
 * **weight 정합**: `toPathData(options, font)`는 `font` 인자가 있어야
 * `font.variation.getTransform(glyph, options.variation)`으로 가변 폰트
 * 변형(wght)을 적용한다 — font 미전달 시 기본 weight(400) 경로로 캐시되어
 * 굵게 주입이 시각적으로 무시된다. 캐시 키에 weight를 포함해 글리프×weight
 * 조합별로 경로를 분리한다.
 *
 * @param parsedFont - 파싱된 폰트
 * @param char - 글자
 * @param weight - 요청 fontWeight (가변 폰트의 wght 축 값 — 정적 폰트는 무시)
 * @returns 캐시된 Path2D. 경로 없는 글리프(빈 명령)면 null
 */
const glyphPathOf = (
  parsedFont: NonNullable<ReturnType<FontLoader['getParsedFont']>>,
  char: string,
  weight: number,
): Path2D | null => {
  const key = `${fontIdOf(parsedFont)}|${char}|${weight}`;
  const cached = glyphPathCache.get(key);
  if (cached !== undefined) return cached;

  let result: Path2D | null = null;
  try {
    const glyph = parsedFont.charToGlyph(char) as unknown as {
      toPathData(options?: object, font?: unknown): string;
    };
    // flipYBase: 0 필수 — toPathData 기본(flipY:true, flipYBase undefined)은
    // 글리프 boundingBox 중심(y1+y2)을 기준으로 y를 반전해 bbox top이 0에
    // 정렬된 경로를 만든다 (실측: bench 4mm에서 라인 전체 +9px 하강 — G9 판정
    // 역방향 증명 완료). flipYBase 0은 y_down = -y_up(baseline 기준)으로
    // 변환해 getPath의 y-down 좌표계와 동일해진다 — baseline 페인트 계약.
    // font 인자 + variation: 가변 폰트의 wght 축을 페인트 시점에 해석한다.
    const d = glyph.toPathData({
      decimalPlaces: 3, optimize: false, flipY: true, flipYBase: 0,
      variation: { wght: weight },
    }, parsedFont);
    if (d.length > 0) {
      result = new Path2D(d);
    }
  } catch {
    result = null;
  }

  if (glyphPathCache.size >= GLYPH_PATH_CACHE_CAPACITY) {
    const oldest = glyphPathCache.keys().next();
    if (!oldest.done) glyphPathCache.delete(oldest.value);
  }
  glyphPathCache.set(key, result);
  return result;
};

export class LayoutCanvasElement extends HTMLElement {
  private _shadowRoot: ShadowRoot;
  private _canvas: HTMLCanvasElement;
  private _styleEl: HTMLStyleElement;
  private _a11yText: HTMLDivElement;
  private _resolutionQuery: MediaQueryList | null = null;
  private _resolutionListener: (() => void) | null = null;

  /** 뷰포트 재노출 감시 — 스크롤/줌으로 화면 밖 문단이 재진입할 때 재페인트 트리거. */
  private _viewportObserver: IntersectionObserver | null = null;

  private _engine: TextFrameEngine | null = null;

  /**
   * a11y 텍스트 마지막 할당값 — paint()의 textContent 재할당 게이트.
   * `textContent =`는 텍스트 노드를 제거+삽입해 레이아웃 트리를 dirty시킨다:
   * 스레딩 flush마다 laid 프레임의 2,400자 텍스트를 무조건 재할당하면
   * 문서 전체(실측 5,775/5,782 객체) Layout이 매 키 재계산된다 (⑤ 병목,
   * Layout 62.6ms/키 — docs/PERFORMANCE.md §12.4-⑤ 소거). 값 불변 시 할당을
   * 생략해 Layout dirty를 편집 파문 프레임으로 한정한다.
   */
  private _a11yTextValue: string | null = null;

  /**
   * 마지막 페인트의 drawList 참조 — paint 스킵 게이트 (⑦).
   * engine.drawList는 해시 히트 시 동일 참조를 반환하므로 참조 동등 = 배치 출력 불변.
   * drawList가 재구성되면 참조가 달라져 게이트가 풀리고 전체 페인트가 재실행된다.
   */
  private _lastDrawList: TextFrameDrawList | null = null;

  /** 마지막 페인트의 캔버스 상태 키 (backingW x backingH @dpr). */
  private _lastPaintKey: string | null = null;

  /** `document.fonts.ready.then` 중복 등록 방지 플래그 (RC-07/WU-19). */
  private _pendingFontReadyRetry = false;

  /** 히트 가능 여부 — 인터랙션 레이어 계약(EDITING_TEXT.md §5.0)에서 소유자가 설정한다. */
  private _pointerEvents: 'auto' | 'none' = 'auto';

  /**
   * 텍스트 드로잉 방식 (TEXT_ENGINE.md §28.2 drawMode (구 TEXT_ENGINE.md §28.2 (구 CANVAS_RENDERING.md §4.1))).
   * - `'fillText'`(기본): 브라우저 래스터라이저에 위임 — 힌팅·서브픽셀을
   *   얻지만 DOM 렌더와 래스터화 차이가 남을 수 있다.
   * - `'glyph'`: opentype.js 글리프 경로를 Path2D로 fill — 배치(advanceWidth)와
   *   래스터화(글리프 윤곽)가 동일 소스. 인쇄 패리티에 유리, 힌팅 없음.
   * 전환 시 `drawMode` setter가 재페인트를 예약한다.
   */
  private _drawMode: 'fillText' | 'glyph' = DEFAULT_CANVAS_DRAW_MODE;

  constructor() {
    super();
    this._shadowRoot = this.attachShadow({ mode: 'open' });

    this._styleEl = document.createElement('style');
    this._styleEl.id = HOST_STYLE_ID;

    this._canvas = document.createElement('canvas');
    this._canvas.style.display = 'block';

    // a11y 히든 텍스트 레이어 — 문단 plain text 1개 요소 (§7 필수 구성).
    this._a11yText = document.createElement('div');
    this._a11yText.setAttribute('aria-hidden', 'false');
    this._a11yText.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;';

    this._shadowRoot.appendChild(this._styleEl);
    this._shadowRoot.appendChild(this._canvas);
    this._shadowRoot.appendChild(this._a11yText);
  }

  connectedCallback() {
    this._applyHostStyle();
    this._watchResolution();
    this._watchViewport();
  }

  disconnectedCallback() {
    if (this._resolutionQuery && this._resolutionListener) {
      this._resolutionQuery.removeEventListener('change', this._resolutionListener);
      this._resolutionListener = null;
      this._resolutionQuery = null;
    }
    this._viewportObserver?.disconnect();
    this._viewportObserver = null;
  }

  /** 연결된 TextFrameEngine — drawList 단일 소스. */
  set engine(engine: TextFrameEngine | null) {
    this._engine = engine;
  }

  get engine(): TextFrameEngine | null {
    return this._engine;
  }

  /**
   * canvas 히트 가능 여부 — 인터랙션 레이어 계약(EDITING_TEXT.md §5.0)의
   * 표시 전용화. `'none'`이면 canvas가 마우스 이벤트를 가로채지 않고 문단
   * shadow root의 히트 레이어가 단일 소유한다(조용한 전환 계약).
   *
   * @param value - `'auto'`(기존 동작) 또는 `'none'`(표시 전용)
   */
  set pointerEvents(value: 'auto' | 'none') {
    if (this._pointerEvents === value) return;
    this._pointerEvents = value;
    this._styleEl.dataset.key = '';
    this._applyHostStyle();
  }

  get pointerEvents(): 'auto' | 'none' {
    return this._pointerEvents;
  }

  /** 텍스트 드로잉 방식 전환 — 변경 시 즉시 재페인트한다. */
  set drawMode(mode: 'fillText' | 'glyph') {
    if (this._drawMode === mode) return;
    this._drawMode = mode;
    // drawMode는 페인트 시점 분기이므로 drawList 캐시 키에 없다 — 무효화하지
    // 않으면 paint()가 캐시 히트로 즉시 반환해 모드 전환이 반영되지 않는다.
    this._lastPaintKey = null;
    if (this._engine) this.paint();
  }

  get drawMode(): 'fillText' | 'glyph' {
    return this._drawMode;
  }

  /** 외부에서 페인트 캐시를 즉시 무효화해 다음 `paint()`에서 재렌더링을 강제한다. */
  public invalidatePaintCache(): void {
    this._lastPaintKey = null;
  }

  private _applyHostStyle(): void {
    const key = `${this.parentElement?.clientWidth ?? 0}|${this._pointerEvents}`;
    if (this._styleEl.dataset.key === key && this._styleEl.sheet && this._styleEl.sheet.cssRules.length > 0) {
      return;
    }
    this._styleEl.dataset.key = key;
    while (this._styleEl.sheet && this._styleEl.sheet.cssRules.length > 0) {
      this._styleEl.sheet.deleteRule(0);
    }
    if (this._styleEl.sheet) {
      // 인터랙션 레이어 계약(EDITING_TEXT.md §5.0): canvas는 표시 전용 —
      // 히트는 문단 shadow root의 레이어가 단일 소유한다.
      const pe = this._pointerEvents === 'none' ? ' pointer-events: none;' : '';
      this._styleEl.sheet.insertRule(`:host { display: block; position: relative; overflow: visible;${pe} }`, 0);
    }
  }

  /** `matchMedia('(resolution)')` 변경 시에만 재페인트 (§8 — 모니터 이동·브라우저 줌). */
  private _watchResolution(): void {
    if (this._resolutionQuery || typeof window === 'undefined' || !window.matchMedia) return;
    this._resolutionQuery = window.matchMedia('(resolution)');
    this._resolutionListener = () => {
      if (this._engine) this.paint();
    };
    this._resolutionQuery.addEventListener('change', this._resolutionListener);
  }

  /**
   * 뷰포트 재진입 감시 — 화면 밖 fill 생략 후 스크롤·줌으로 다시 노출될 때
   * 재페인트한다. `paint()`의 `inViewport` 게이트는 재호출을 전제로 재판정하지만,
   * 스크롤·호스트 `transform: scale` 확대/축소는 `paint()`를 재호출하는 트리거가
   * 없으므로(페이지 가상화 `PageMountManager`의 IO는 페이지 단위만 감시) 이
   * 문단 단위 IO가 그 공백을 메운다. `isIntersecting` 전환 시에만 `paint()`를
   * 호출하며, 재페인트 여부는 `paint()` 내부의 스킵 게이트(`offscreen:` 키)가
   * 다시 소유한다.
   */
  private _watchViewport(): void {
    if (this._viewportObserver || typeof IntersectionObserver === 'undefined') return;
    // 2px 히스테리시스 밴드 — PageMountManager와 동일 (fractional px 경계 flapping 방지).
    this._viewportObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && this._engine) this.paint();
        }
      },
      { root: null, threshold: 0, rootMargin: '2px' },
    );
    this._viewportObserver.observe(this);
  }

  /**
   * drawList를 canvas에 페인트한다.
   *
   * 폰트 로드 전이면 paint를 건너뛰고 로드 완료 후 재시도한다 (폴백 폰트
   * 페인트 방지 — §8). 명령 목록은 엔진 `drawList`에서 직접 소비하며
   * 좌표 공식을 재계산하지 않는다.
   *
   * @throws 없음 — 엔진 부재·미배치면 noop
   */
  paint(): void {
    const engine = this._engine;
    if (!engine) return;
    if (engine.hasPendingChanges) return;

    const pageEl = (this.parentElement as unknown as { _findPageElement?: () => { engine?: { ppm: number }; visibleGuide?: boolean } | null } | null)
      ?._findPageElement?.() ?? this._findPageElement();
    const ppm = pageEl?.engine?.ppm ?? DEFAULT_PPM;
    const visibleGuide = pageEl?.visibleGuide ?? true;
    const hostScale = this._findHostScale();
    // 총 해상도 배율 = 호스트 CSS scale × devicePixelRatio (§28.3 DPR·scale 계약).
    // 호스트 transform: scale(1.5)에서 backing store가 local px × DPR뿐이면
    // 비트맵이 그대로 1.5배 업스케일되어 흐려진다 — scale을 해상도에 반영하고
    // 표시 크기는 local px를 유지한다(CSS transform이 표시 확대를 소유 —
    // DOM 경로와 동일 컴포지팅).
    const dpr = Math.min((hostScale || 1) * (window.devicePixelRatio || 1), MAX_DEVICE_PIXEL_RATIO);

    const parentWidthMm = engine.inheritStyle?.parentWidth ?? 0;
    const parentHeightMm = engine.inheritStyle?.parentHeight ?? 0;
    if (parentWidthMm <= 0 || parentHeightMm <= 0) return;

    const bleedMm = HANG_BLEED_MM;
    const widthLocalPx = (parentWidthMm + bleedMm * 2) * ppm;
    const heightLocalPx = parentHeightMm * ppm;
    const backingW = Math.ceil(widthLocalPx * dpr);
    const backingH = Math.ceil(heightLocalPx * dpr);

    const colorRegistry = this._findColorRegistry();
    const fontLoader = this._findFontLoader();
    if (!colorRegistry || !fontLoader) return;

    if (!this._fontsReadyFor(engine, fontLoader)) {
      // 폰트 로드 완료 후 재페인트 — FontLoader.init의 FontFace.load() 완료를
      // document.fonts.ready로 대기한다 (폰트별 게이트는 재시도 시 _fontsReadyFor가 담당).
      // _pendingFontReadyRetry는 중복 `document.fonts.ready.then` 등록을 방지한다(RC-07).
      if (!this._pendingFontReadyRetry && typeof document !== 'undefined' && document.fonts) {
        this._pendingFontReadyRetry = true;
        void document.fonts.ready.then(() => {
          this._pendingFontReadyRetry = false;
          if (this.isConnected) this.paint();
        });
      }
      return;
    }

    // paint 스킵 게이트 (⑦ 스레드 편집 실측 — 하류 시프트 후 배치 출력이 불변인
    // 프레임까지 매 키 3.6~5.9ms fill을 재실행했다). 배치 입력 해시·DPR·캔버스
    // 크기가 마지막 페인트와 불변이면 fill 결과가 비트맵 재현으로 동일하므로
    // clear+fill 전체를 생략한다 — a11y 텍스트는 drawList가 이미 갱신된 후
    // 값 비교 게이트가 소유한다(아래). 폰트/색상은 runStyleRef 페인트 시점 해석
    // (§3.2)이므로 stale 해시 히트가 페인트를 오염시키지 않는다 — 폰트는
    // _fontsReadyFor가 통과한 상태라 해시 키(fontName) 이상 동작이 없고, 색상은
    // name → hex 치환이 ColorRegistry 단일 소스라 해시(fontName 커밋)와 무관하게
    // 동일 결과가 보장된다.
    const colorRev = getActiveColorRevision(colorRegistry);
    const dprKey = `${backingW}x${backingH}@${dpr}:${visibleGuide ? 1 : 0}:r${colorRev}`;
    const drawList = engine.drawList;

    // 뷰포트 교차 게이트 (⑦ 레버 3 — 제품 결정): 화면에 표시되지 않는 캔버스의
    // fill은 시각 효과가 없다 (실측: 뷰포트 밖 11/12 프레임의 alpha 해시 불변 —
    // 밖 프레임의 fill이 낭비). a11y 텍스트는 밖에서도 갱신해 접근성·히트테스트
    // 정합을 유지하고 fill만 생략한다. 밖에서 fill을 생략한 상태로 안으로
    // 들어오면 참조/키가 불변이라 스킵 게이트가 차단하므로, **뷰포트 상태 전환은
    // 스킵 게이트를 통과하는 경로로 별도 기록**한다. 재진입 시의 재페인트
    // 트리거는 `_watchViewport`의 문단 단위 IntersectionObserver가 소유한다 —
    // 스크롤·호스트 zoom은 paint()를 재호출하지 않으므로 IO가 없으면 재노출
    // 문단이 빈 캔버스로 남는다 (결함 수정 — 2026-10-09 실측).
    const viewportRect = this._canvas.getBoundingClientRect();
    const inViewport = viewportRect.bottom > 0 && viewportRect.right > 0
      && viewportRect.top < (window.innerHeight ?? 0)
      && viewportRect.left < (window.innerWidth ?? 0);
    const a11yText = drawList.chars.map(c => c.char).join('');
    if (a11yText !== this._a11yTextValue) {
      this._a11yTextValue = a11yText;
      this._a11yText.textContent = a11yText;
    }
    if (!inViewport) {
      // 밖 상태 기록 — 재노출 시 이 키 변화가 스킵 게이트를 통과시킨다.
      this._lastPaintKey = 'offscreen:' + dprKey;
      this._lastDrawList = drawList;
      return;
    }
    if (this._lastPaintKey === dprKey && this._lastDrawList === drawList) {
      return;
    }
    this._lastPaintKey = dprKey;
    this._lastDrawList = drawList;

    if (this._canvas.width !== backingW || this._canvas.height !== backingH) {
      this._canvas.width = backingW;
      this._canvas.height = backingH;
      this._canvas.style.width = `${widthLocalPx}px`;
      this._canvas.style.height = `${heightLocalPx}px`;
      this._canvas.style.marginLeft = `${-bleedMm * ppm}px`;
    }

    const ctx = this._canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, widthLocalPx, heightLocalPx);
    ctx.textBaseline = 'alphabetic';


    // drawList 좌표계: lineLeftMm은 문단 컨텐츠 좌측 기준(0 = 부모 프레임 좌측),
    // canvas는 bleed만큼 좌측으로 확장했으므로 paint x = (bleed + lineLeft + charOffset) × ppm.
    const absLeftMm = engine.data?.parentAbsRect?.absLeft ?? 0;
    const absTopMm = engine.data?.parentAbsRect?.absTop ?? 0;
    void absLeftMm;
    void absTopMm;

    if (visibleGuide && drawList.variables && drawList.variables.length > 0) {
      for (const cmd of drawList.variables) {
        this._paintSpanGuide(ctx, cmd, ppm, bleedMm, VARIABLE_GUIDE_BG_COLOR, VARIABLE_GUIDE_BORDER_COLOR);
      }
    }
    if (visibleGuide && drawList.crossReferences && drawList.crossReferences.length > 0) {
      for (const cmd of drawList.crossReferences) {
        this._paintSpanGuide(ctx, cmd, ppm, bleedMm, CROSS_REFERENCE_GUIDE_BG_COLOR, CROSS_REFERENCE_GUIDE_BORDER_COLOR);
      }
    }
    if (visibleGuide && drawList.markers && drawList.markers.length > 0) {
      for (const cmd of drawList.markers) {
        this._paintMarkerGuide(ctx, cmd, ppm, bleedMm);
      }
    }
    for (const cmd of drawList.footnoteRules ?? []) {
      this._paintFootnoteRule(ctx, cmd, colorRegistry, ppm, bleedMm);
    }
    for (const cmd of drawList.chars as Extract<DrawCommand, { kind: 'char' }>[]) {
      if (this._drawMode === 'glyph') {
        this._paintCharGlyph(ctx, cmd, engine, colorRegistry, ppm, bleedMm, fontLoader);
      } else {
        this._paintChar(ctx, cmd, engine, colorRegistry, ppm, bleedMm, fontLoader);
      }
    }
    for (const cmd of drawList.decos as Extract<DrawCommand, { kind: 'deco' }>[]) {
      this._paintDeco(ctx, cmd, colorRegistry, ppm, bleedMm);
    }
  }

  /**
   * 미등록 글리프(`engine.isMissingGlyph`) 셀에 분홍 하이라이트를 깐다 (글리프 뒤).
   * glyph/fillText 두 모드가 공유하며, 판정은 엔진 단일 소스를 따른다.
   */
  private _paintMissingGlyphHighlight(
    ctx: CanvasRenderingContext2D,
    cmd: Extract<DrawCommand, { kind: 'char' }>,
    engine: TextFrameEngine,
    ppm: number,
    bleedMm: number,
  ): void {
    const inline = cmd.runStyle.inlineStyle;
    if (!engine.isMissingGlyph(cmd.char, inline)) return;
    const xPx = (bleedMm + cmd.lineLeftMm + cmd.charOffsetMm) * ppm;
    const topPx = (cmd.lineTopMm + engine._getCharVerticalOffset(cmd.lineMaxFontSizeMm, cmd.fontSizeMm, cmd.baselineShiftMm ?? 0)) * ppm;
    const wPx = cmd.widthMm * ppm;
    const hPx = cmd.fontSizeMm * ppm;
    ctx.save();
    ctx.fillStyle = MISSING_GLYPH_HIGHLIGHT_COLOR;
    ctx.fillRect(xPx, topPx, wPx, hPx);
    ctx.restore();
  }

  /**
   * glyph 모드: opentype.js 글리프 경로(Path2D)로 글자를 fill한다.
   *
   * - 경로는 **unitsPerEm 좌표계**로 글리프당 1개 캐시(glyphPathOf) — 페인트가
   *   `ctx.scale(fontSizePx / unitsPerEm)`으로 변환한다. 배치(advanceWidth)와
   *   래스터화(글리프 윤곽)가 동일 폰트 소스에서 나온다.
   * - 장평은 fillText 경로와 동일 계수 `scale(wr × 0.88)` — DOM span transform 재현.
   * - cmap 미등록 글자(gid 0)는 대표 글자로 치환하지 않고 폰트 `.notdef`
   *   경로를 그린다. 미등록 글자에는 분홍 배경 하이라이트를 함께 그린다.
   * - 파싱 폰트 부재/경로 없음/폰트 로더 미준비면 fillText로 폴백한다 —
   *   브라우저 시스템 폴백 글리프가 그 책임을 이어받는다.
   */
  private _paintCharGlyph(
    ctx: CanvasRenderingContext2D,
    cmd: Extract<DrawCommand, { kind: 'char' }>,
    engine: TextFrameEngine,
    colorRegistry: ColorRegistry,
    ppm: number,
    bleedMm: number,
    fontLoader: FontLoader,
  ): void {
    const rs = cmd.runStyle;
    const inline = rs.inlineStyle;
    const ts: TextStyle = rs.textFrame.textStyle ?? {};
    const fallbackStyle = rs.textFrame.fallbackTextStyle;
    const inherit = (rs.textFrame.inheritStyle ?? {}) as Partial<InheritStyle>;

    const fontFamilyName = inline?.fontFamily ?? ts.fontFamily ?? fallbackStyle?.fontFamily ?? inherit.fontFamily;
    let parsedFont: ReturnType<FontLoader['getParsedFont']> = null;
    try {
      parsedFont = fontLoader.getParsedFont(fontFamilyName || undefined);
    } catch {
      parsedFont = null;
    }

    const fontSizeMm = cmd.fontSizeMm;
    const paint = resolveCanvasGlyphPaint(cmd, colorRegistry);
    if (!paint) return;
    const { fillCss: cssColor, outlinePaint, hasFill, hasOutline } = paint;
    const outlineMm = paint.ol;

    const xPx = (bleedMm + cmd.lineLeftMm + cmd.charOffsetMm) * ppm;
    const frameTopMm = cmd.lineTopMm + engine._getCharVerticalOffset(cmd.lineMaxFontSizeMm, fontSizeMm, cmd.baselineShiftMm ?? 0);
    const ascentMm = engine.getCharAscentMm(inline, fontSizeMm);
    const baselinePx = (frameTopMm + ascentMm) * ppm;

    const wr = inline?.widthRatio ?? engine.widthRatio;
    const fontWeight = inline?.fontWeight ?? ts.fontWeight ?? fallbackStyle?.fontWeight ?? inherit.fontWeight ?? 400;
    const fontStyle = inline?.fontStyle ?? ts.fontStyle ?? fallbackStyle?.fontStyle ?? inherit.fontStyle ?? 'normal';

    const path = parsedFont ? glyphPathOf(parsedFont, cmd.char, fontWeight) : null;

    if (!path || !parsedFont) {
      // 폴백: 파싱 폰트/경로 부재 글자만 브라우저 래스터라이저로 그린다 —
      // 시스템 폴백 글리프가 DOM 경로와 동일한 선택을 따른다.
      this._paintChar(ctx, cmd, engine, colorRegistry, ppm, bleedMm, fontLoader);
      return;
    }

    this._paintMissingGlyphHighlight(ctx, cmd, engine, ppm, bleedMm);

    const unitsPerEm = parsedFont.unitsPerEm > 0 ? parsedFont.unitsPerEm : 1000;
    const fontSizePx = fontSizeMm * ppm;
    const glyphScaleY = fontSizePx / unitsPerEm;
    const glyphScaleX = glyphScaleY * wr * 0.88;

    ctx.save();
    if (hasFill) ctx.fillStyle = cssColor;
    ctx.translate(xPx, baselinePx);
    // italic (synthetic oblique): baseline 고정 수평 shear — 상단이 오른쪽으로
    // 기움. opentype 경로에는 font-style 개념이 없어 브라우저의 synthetic
    // italic(fillText의 ctx.font 'italic' prefix)을 변환으로 재현한다.
    // Chrome synthetic italic 실측 관행 14도 — 12도는 4mm 글자에서 폭 증가가
    // AA 경계에 흡수되어 시각 구분이 어렵다.
    if (fontStyle === 'italic') {
      const skew = Math.tan(14 * Math.PI / 180);
      ctx.transform(1, 0, -skew, 1, 0, 0);
    }
    // 단일 scale 조합: 글자 크기(unitsPerEm→px) × 장평(0.88 계수 — DOM과 동일).
    ctx.scale(glyphScaleX, glyphScaleY);
    if (hasOutline && outlinePaint !== null) {
      ctx.strokeStyle = resolveCanvasPaintCss(colorRegistry, outlinePaint);
      // _paintChar(ctx.scale(wr * 0.88, 1) + lineWidth = outlineMm * 2 * ppm)와
      // 가로/세로 양축 픽셀 폭을 1:1 일치시키기 위해 fontSizePx/unitsPerEm(glyphScaleY)로 역보정한다.
      ctx.lineWidth = glyphScaleY > 0 ? (outlineMm * 2 * ppm) / glyphScaleY : outlineMm * 2 * ppm;
      ctx.stroke(path);
    }
    if (hasFill) {
      ctx.fill(path);
      // synthetic bold — 정적 폰트(단일 FontFace, variation 축 없음)는 wght 축이
      // 없어 경로 레벨 굵기를 가질 수 없다. fill+stroke 획 확장으로 임의 굵기를
      // 소유한다. 6단계(400~900) 지원: 400=기본(확장 없음), 900=최대 — 두께는
      // (weight − 400)/300 × fontSizePx/30의 선형 곡선으로 700이 기존 계약
      // (fontSizePx/30)을 유지한다. 가변 폰트는 variation 경로가 소유하므로
      // 이중 확장을 피한다.
      const syntheticBoldPx = syntheticBoldThicknessPx(
        fontWeight, fontSizePx, hasWeightAxis(parsedFont));
      if (syntheticBoldPx > 0) {
        ctx.strokeStyle = cssColor;
        // lineWidth는 scale 좌표계(unitsPerEm)에서 해석된다 — scale 이후 stroke이므로
        // 목표 px 두께를 scale 역수로 환산한다. 환산 없이 px를 그대로 넣으면
        // scale 0.015로 실질 소멸한다 (실측: 잉크 0 증가).
        ctx.lineWidth = glyphScaleY > 0 ? syntheticBoldPx / glyphScaleY : syntheticBoldPx;
        ctx.lineJoin = 'round';
        ctx.stroke(path);
      }
    }
    ctx.restore();
  }

  /**
   * 단일 글자 명령을 fillText로 그린다 — 장평(0.88 계수)·outline·색상을
   * 페인트 시점에 해석한다.
   */
  private _paintChar(
    ctx: CanvasRenderingContext2D,
    cmd: Extract<DrawCommand, { kind: 'char' }>,
    engine: TextFrameEngine,
    colorRegistry: ColorRegistry,
    ppm: number,
    bleedMm: number,
    fontLoader: FontLoader,
  ): void {
    const rs = cmd.runStyle;
    const inline = rs.inlineStyle;
    const ts: TextStyle = rs.textFrame.textStyle ?? {};
    const fallbackStyle = rs.textFrame.fallbackTextStyle;
    const inherit = (rs.textFrame.inheritStyle ?? {}) as Partial<InheritStyle>;

    const fontFamilyName = inline?.fontFamily ?? ts.fontFamily ?? fallbackStyle?.fontFamily ?? inherit.fontFamily;
    let family = 'sans-serif';
    try {
      family = fontFamilyName
        ? fontLoaderGetFamily(fontFamilyName, fontLoader)
        : fontLoaderGetFamily(undefined, fontLoader);
    } catch {
      // 폰트 로더 미준비 — 기본 폰트(sans-serif)로 그리고 폰트별 게이트가 재페인트를 담당한다.
    }
    const fontSizeMm = cmd.fontSizeMm;
    const fontWeight = inline?.fontWeight ?? ts.fontWeight ?? fallbackStyle?.fontWeight ?? inherit.fontWeight ?? 400;
    const fontStyle = inline?.fontStyle ?? ts.fontStyle ?? fallbackStyle?.fontStyle ?? inherit.fontStyle ?? 'normal';
    const fontSizePx = fontSizeMm * ppm;

    const paint = resolveCanvasGlyphPaint(cmd, colorRegistry);
    if (!paint) return;
    const { fillCss: cssColor, outlinePaint, hasFill, hasOutline } = paint;
    const outlineMm = paint.ol;

    const xPx = (bleedMm + cmd.lineLeftMm + cmd.charOffsetMm) * ppm;
    // baseline = 라인 top + verticalOffset(하단 앵커 상자 top) + ascent
    const frameTopMm = cmd.lineTopMm + engine._getCharVerticalOffset(cmd.lineMaxFontSizeMm, fontSizeMm, cmd.baselineShiftMm ?? 0);
    const ascentMm = engine.getCharAscentMm(inline, fontSizeMm);
    const baselinePx = (frameTopMm + ascentMm) * ppm;

    const wr = inline?.widthRatio ?? engine.widthRatio;

    this._paintMissingGlyphHighlight(ctx, cmd, engine, ppm, bleedMm);

    ctx.save();
    ctx.font = `normal ${fontWeight} ${fontSizePx}px ${family}`;
    if (hasFill) ctx.fillStyle = cssColor;
    // glyph 경로와 동일 변환 순서: translate → italic shear → 장평 scale.
    // shear를 캔버스 원점(= baseline 이전)에 적용하면 y=baselinePx 만큼
    // 수평 이탈(-baselinePx·tan14°)하고, 아웃라인을 scale 이전에 그리면
    // 장평이 적용되지 않는다.
    ctx.translate(xPx, baselinePx);
    const isItalic = fontStyle === 'italic';
    if (isItalic) {
      ctx.transform(1, 0, -Math.tan(14 * Math.PI / 180), 1, 0, 0);
    }
    ctx.scale(wr * 0.88, 1);
    if (hasOutline && outlinePaint !== null) {
      ctx.strokeStyle = resolveCanvasPaintCss(colorRegistry, outlinePaint);
      ctx.lineWidth = outlineMm * 2 * ppm;
      ctx.strokeText(cmd.char, 0, 0);
    }
    if (hasFill) {
      ctx.fillText(cmd.char, 0, 0);
      // synthetic bold — glyph 경로와 동일 6단계 곡선(syntheticBoldThicknessPx).
      // fillText 좌표계는 이미 px라 역수 환산이 불필요하다.
      const parsedFont = (fontLoader ?? engine.resources?.fontLoader)?.getParsedFont(fontFamilyName);
      const isVar = parsedFont ? hasWeightAxis(parsedFont) : false;
      const boldPx = syntheticBoldThicknessPx(fontWeight, fontSizePx, isVar);
      if (boldPx > 0) {
        ctx.strokeStyle = cssColor;
        ctx.lineWidth = boldPx;
        ctx.lineJoin = 'round';
        ctx.strokeText(cmd.char, 0, 0);
      }
    }
    ctx.restore();
  }

  /** 스팬 토큰 가이드(배경 틴트 + 점선 밑줄 — 동적 변수·상호 참조 공용)를 그린다. */
  private _paintSpanGuide(
    ctx: CanvasRenderingContext2D,
    cmd: Extract<DrawCommand, { kind: 'variable' | 'crossReference' }>,
    ppm: number,
    bleedMm: number,
    bgColor: string,
    borderColor: string,
  ): void {
    const xPx = (bleedMm + cmd.xMm) * ppm;
    const yPx = cmd.yMm * ppm;
    const wPx = cmd.widthMm * ppm;
    const hPx = cmd.heightMm * ppm;
    ctx.save();
    ctx.fillStyle = bgColor;
    ctx.fillRect(xPx, yPx, wPx, hPx);
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = Math.max(1, 0.25 * ppm);
    ctx.setLineDash?.([Math.max(2, 0.8 * ppm), Math.max(2, 0.6 * ppm)]);
    const lineY = yPx + hPx;
    ctx.beginPath();
    ctx.moveTo(xPx, lineY);
    ctx.lineTo(xPx + wPx, lineY);
    ctx.stroke();
    ctx.restore();
  }

  /** 마커(^ / ⚓) 가이드를 그린다. */
  private _paintMarkerGuide(
    ctx: CanvasRenderingContext2D,
    cmd: Extract<DrawCommand, { kind: 'marker' }>,
    ppm: number,
    bleedMm: number,
  ): void {
    ctx.save();
    ctx.font = '8px sans-serif';
    ctx.fillStyle = cmd.markerKind === 'indexMarker' ? '#0284c7' : '#059669';
    ctx.textBaseline = 'top';
    ctx.fillText(
      cmd.markerKind === 'indexMarker' ? '^' : '⚓',
      (bleedMm + cmd.xMm) * ppm,
      cmd.yMm * ppm,
    );
    ctx.restore();
  }

  /** 각주 구분선을 그린다. */
  private _paintFootnoteRule(
    ctx: CanvasRenderingContext2D,
    cmd: Extract<DrawCommand, { kind: 'footnoteRule' }>,
    colorRegistry: ColorRegistry,
    ppm: number,
    bleedMm: number,
  ): void {
    if (!isPositiveFiniteNumber(cmd.weightMm)) return;
    const trimmed = cmd.colorName.trim();
    if (trimmed !== '' && isSkippableShapePaintColorName(cmd.colorName)) return;
    const cssColor = resolveCanvasColorSafe(colorRegistry, trimmed !== '' ? cmd.colorName : '', cmd.tint);
    if (!cssColor || cssColor === 'transparent') return;
    ctx.save();
    ctx.strokeStyle = cssColor;
    ctx.lineWidth = Math.max(0.5, cmd.weightMm * ppm);
    if (cmd.style === 'dashed') ctx.setLineDash([4, 2]);
    else if (cmd.style === 'dotted') ctx.setLineDash([1.5, 1.5]);
    const yPx = cmd.yMm * ppm;
    ctx.beginPath();
    ctx.moveTo((bleedMm + cmd.xMm) * ppm, yPx);
    ctx.lineTo((bleedMm + cmd.xMm + cmd.widthMm) * ppm, yPx);
    ctx.stroke();
    ctx.restore();
  }

  /** 장식선 명령을 fillRect로 그린다. */
  private _paintDeco(
    ctx: CanvasRenderingContext2D,
    cmd: Extract<DrawCommand, { kind: 'deco' }>,
    colorRegistry: ColorRegistry,
    ppm: number,
    bleedMm: number,
  ): void {
    const trimmed = cmd.colorName.trim();
    if (trimmed !== '' && isSkippableShapePaintColorName(cmd.colorName)) return;
    const cssColor = resolveCanvasColorSafe(colorRegistry, trimmed !== '' ? cmd.colorName : '', cmd.colorTint);
    if (!cssColor || cssColor === 'transparent') return;
    ctx.save();
    ctx.fillStyle = cssColor;
    ctx.fillRect(
      (bleedMm + cmd.xMm) * ppm,
      cmd.yMm * ppm,
      cmd.widthMm * ppm,
      cmd.heightMm * ppm,
    );
    ctx.restore();
  }

  /**
   * 폰트 로드 게이트 — 명령이 소비하는 모든 패밀리의 `FontFace.loaded`가
   * 해석됐는지 판정한다 (§8 — document.fonts.ready는 후행 추가 폰트를
   * 커버하지 못하므로 폰트별 게이트).
   */
  private _fontsReadyFor(engine: TextFrameEngine, fontLoader: FontLoader): boolean {
    if (!fontLoader.ready) return false;
    const families = new Set<string>();
    const collect = (rs: { inlineStyle?: { fontFamily?: string } | undefined; textFrame: { textStyle: { fontFamily?: string }; fallbackTextStyle?: { fontFamily?: string } | undefined; inheritStyle?: { fontFamily?: string } | undefined } }) => {
      const f = rs.inlineStyle?.fontFamily ?? rs.textFrame.textStyle.fontFamily
        ?? rs.textFrame.fallbackTextStyle?.fontFamily ?? rs.textFrame.inheritStyle?.fontFamily;
      if (f) families.add(f);
    };
    for (const c of engine.drawList.chars) collect(c.runStyle);
    try {
      for (const face of fontLoader.fontFaces) {
        void face;
      }
    } catch { /* ready false — 이미 게이트에서 걸러짐 */ }
    // FontLoader가 FontFace를 document.fonts에 등록하므로 패밀리별 check()로 판정.
    if (typeof document !== 'undefined' && document.fonts) {
      for (const family of families) {
        if (!document.fonts.check(`16px ${family}`)) return false;
      }
    }
    return true;
  }

  private _findPageElement(): { engine?: { ppm: number }; visibleGuide?: boolean } | null {
    let el: Element | null = this.parentElement;
    while (el) {
      if (el.localName === 'x-layout-page' || el.localName === 'x-layout-document') {
        const engine = (el as unknown as { engine?: { ppm: number }; visibleGuide?: boolean }).engine;
        if (engine) return el as unknown as { engine?: { ppm: number }; visibleGuide?: boolean };
      }
      el = el.parentElement;
    }
    return null;
  }

  /**
   * 호스트 화면 scale을 상향 순회로 해석한다 (EditManager.scale 덕 타이핑).
   *
   * EditManager(`setScale()`로 호스트가 알려준 CSS transform 배율)를 소유한
   * 루트(page/document)까지 올라가 `scale` 게터 값을 채택한다. instanceof
   * 순환 참조 회피를 위해 다른 탐색 헬퍼들과 동일한 localName/duck-typing
   * 패턴을 사용한다. 발견 실패 시 1 (scale 무관 기존 동작) — 독립 루트
   * 단순 프리뷰에서 동작을 바꾸지 않는다.
   *
   * @returns 호스트 화면 scale (기본 1). 0 이하 값은 1로 정규화.
   * @throws 없음
   */
  private _findHostScale(): number {
    let el: Element | null = this.parentElement;
    while (el) {
      const manager = (el as unknown as { editManager?: { scale?: number } }).editManager;
      const scale = manager?.scale;
      if (typeof scale === 'number' && scale > 0) return scale;
      el = el.parentElement;
    }
    return 1;
  }

  private _findColorRegistry(): ColorRegistry | null {
    let el: Element | null = this.parentElement;
    while (el) {
      if (el.localName === 'x-layout-document') {
        const res = (el as unknown as { resources?: { colorRegistry?: ColorRegistry } }).resources;
        if (res?.colorRegistry) return res.colorRegistry;
      }
      el = el.parentElement;
    }
    try {
      return ColorRegistry.getInstance();
    } catch {
      return null;
    }
  }

  private _findFontLoader(): FontLoader | null {
    let el: Element | null = this.parentElement;
    while (el) {
      if (el.localName === 'x-layout-document') {
        const res = (el as unknown as { resources?: { fontLoader?: FontLoader } }).resources;
        if (res?.fontLoader) return res.fontLoader;
      }
      el = el.parentElement;
    }
    try {
      return FontLoader.getInstance();
    } catch {
      return null;
    }
  }
}

/**
 * FontLoader 싱글톤에서 패밀리명을 조회한다 — 인라인 폰트 패밀리 →
 * 등록된 FontFace.family 변환은 DOM 경로(`genCharStyle` 소비처)와 동일
 * 체인을 유지해야 한다.
 *
 * @param fontName - 문단 데이터의 fontFamily 이름 (빈 문자열이면 기본 폰트)
 * @param fontLoader - 주입된 FontLoader 인스턴스 (미지정 시 싱글턴 폴백)
 * @returns 등록된 FontFace 패밀리명
 * @throws 없음 — 로더 미준비면 빈 문자열 (paint가 sans-serif로 폴백)
 */
const fontLoaderGetFamily = (fontName?: string, fontLoader?: FontLoader | null): string => {
  try {
    return (fontLoader ?? FontLoader.getInstance()).getFontFamily(fontName || undefined);
  } catch {
    return fontName || '';
  }
};

customElements.define('x-layout-canvas', LayoutCanvasElement);