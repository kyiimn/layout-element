import { CMYKColorSet, ColorMap, BaseColorSwatch, TintColorSwatch, MixedInkColorSwatch, PrintColorSpec, PrintColorSpecOptions } from "@/types";
import { cmykToRgb, hexToRgb, opacityToHex } from "@/engine/color-conversion";
import { ColorResolver } from "@/engine/color-resolver";
import { createLogger } from "@/utils/logger";
import { GenerationGate, loadJsonResource } from "./resource-loader-base";

const logger = createLogger("ColorRegistry");

/**
 * 색상 데이터 로드 함수 타입.
 *
 * 외부에서 `ColorRegistry.registerLoader()`로 등록할 커스텀 로더가
 * 반환해야 하는 시그니처.
 *
 * @returns 서버 또는 다른 소스에서 로드한 `CMYKColorSet`
 *
 * @example
 * ```ts
 * ColorRegistry.registerLoader(async () => {
 *   const res = await fetch('/api/v1/colors');
 *   return res.json() as Promise<CMYKColorSet>;
 * });
 * ```
 */
export type ColorLoaderFn = () => Promise<CMYKColorSet>;

/**
 * CMYK/별색 색상 로드 및 해석을 관리하는 싱글턴 레지스트리.
 *
 * `color.json`에서 `CMYKColorSet`을 로드하여 내부에 보관하고,
 * `getCSSColor(name, tint?)` 호출 시 단일 색상 해석 엔진(`ColorResolver`)으로
 * 화면용 CSS 색상을 반환한다. 스타일시트에 CSS 변수를 주입하지 않는다.
 *
 * 컴포넌트에서 `backgroundColor: "red"`처럼 등록된 색상 이름을 사용하면
 * `getCSSColor()`가 반환한 hex 문자열로 렌더링된다.
 *
 * `registerLoader()`로 커스텀 로더를 등록하면 기본 `fetch('color.json')` 대신
 * 해당 로더를 사용한다.
 */
export class ColorRegistry {
  private static _instance?: ColorRegistry;
  private static _customLoader?: ColorLoaderFn;

  private _resolver = new ColorResolver();
  private _styleRevision = 0;
  private _initGate = new GenerationGate();

  private constructor() {
  }

  /** 색상 셋 또는 스타일 리소스(`inkManager`/`mixedInkGroups`) 변경 시 단조 증가하는 리비전. */
  public get revision(): number {
    return this._resolver.revision + this._styleRevision;
  }

  /** `inkManager`나 `mixedInkGroups`만 변경된 경우에도 하위 렌더 캐시를 무효화한다. */
  public bumpStyleRevision(): number {
    this._styleRevision += 1;
    return this.revision;
  }

  /**
   * 커스텀 색상 로더를 등록한다.
   *
   * 등록된 로더는 `_loadServer()`에서 기본 `fetch('color.json')` 대신 우선 사용된다.
   * 이미 초기화된 인스턴스가 있어도 새 로더가 다음 `init()` 호출부터 적용된다.
   *
   * @param loader - `CMYKColorSet`를 반환하는 비동기 함수
   * @returns 없음
   *
   * @example
   * ```ts
   * // API 서버에서 색상 데이터를 로드하도록 커스터마이징
   * ColorRegistry.registerLoader(async () => {
   *   const res = await fetch('/api/v1/colors');
   *   if (!res.ok) throw new Error('failed to load colors');
   *   return res.json() as Promise<CMYKColorSet>;
   * });
   * ```
   */
  public static registerLoader(loader: ColorLoaderFn): void {
    ColorRegistry._customLoader = loader;
  }

  /**
   * 등록된 커스텀 로더를 제거하고 기본 로더로 되돌린다.
   *
   * @returns 없음
   */
  public static resetLoader(): void {
    ColorRegistry._customLoader = undefined;
  }

  /** 서버에서 `color.json` 로드 (또는 커스텀 로더 사용) */
  private async _loadServer(): Promise<CMYKColorSet> {
    return loadJsonResource<CMYKColorSet>('color.json', ColorRegistry._customLoader);
  }

  /** 싱글턴 인스턴스 반환 */
  public static getInstance() {
    if (!this._instance) {
      this._instance = new this();
    }
    return this._instance;
  }

  /**
   * 색상 셋으로 초기화한다 (비동기 로더 지원).
   *
   * @param colorSet - 스와치 색상 셋 (생략 시 로더/fetch 사용)
   * @returns 초기화된 colorMap
   * @throws {Error} 로드 실패 시
   */
  public async init(colorSet?: CMYKColorSet) {
    const gen = this._initGate.next();
    try {
      colorSet ??= await this._loadServer();
      if (!this._initGate.isCurrent(gen)) {
        // superseded: 아직 초기화되지 않았다면 colorMap(예외 발생)을 호출하지 않는다.
        return this.ready ? this.colorMap : [];
      }
      this._resolver.init(colorSet);

      return this.colorMap;
    } catch (e) {
      logger.error("ColorRegistry load failed", e);
      throw e;
    }
  }

  /**
   * CSS 색상 문자열 반환.
   *
   * 등록된 색상 이름이면 해당 색상의 `#RRGGBB` hex 문자열을 반환한다.
   * `[None]`은 `'transparent'`, `[Paper]`는 `#FFFFFF`다. `tint`를 지정하면
   * 불투명 망점 Tint를 적용한다. 등록되지 않은 이름은 기본 색상(K100 검정)의
   * hex로 폴백된다.
   *
   * **`'default'` 이름은 사용 금지**: `getCSSColor('default')`는 `Error`를
   * throw한다. 외부 코드는 명시적인 색상 이름을 사용해야 한다.
   *
   * @param name - 색상 이름. `'default'`는 금지.
   * @param tint - 로컬 Tint 농도 (0–100, 기본 100)
   * @returns `#RRGGBB` hex 문자열 또는 `'transparent'`.
   * @throws {Error} 초기화 전 호출 시, 또는 `name`이 `'default'`인 경우.
   */
  public getCSSColor(name: string, tint?: number): string {
    return this._resolver.getCSSColor(name, tint);
  }

  /**
   * 색상 이름을 출력용 `PrintColorSpec`으로 해석한다.
   *
   * @param name - 색상 이름. `'default'`는 금지.
   * @param options - Tint/Overprint/텍스트·선 여부/Ink Manager 옵션
   * @returns PrintColorSpec
   * @throws {Error} 초기화 전 호출 시, 또는 `name`이 `'default'`인 경우.
   */
  public getPrintColorSpec(name: string, options?: PrintColorSpecOptions): PrintColorSpec {
    return this._resolver.getPrintColorSpec(name, options);
  }

  /**
   * 색상 이름이 별색(Spot) 계열인지 판정한다.
   *
   * @param name - 색상 이름
   * @returns 별색이면 true
   * @throws {Error} 초기화 전 호출 시, 또는 `name`이 `'default'`인 경우.
   */
  public isSpot(name: string): boolean {
    return this._resolver.isSpot(name);
  }

  /**
   * 색상 이름의 정규화 스와치 엔트리를 반환한다.
   *
   * @param name - 색상 이름
   * @returns 정규화 스와치 또는 undefined
   * @throws {Error} 초기화 전 호출 시, 또는 `name`이 `'default'`인 경우.
   */
  public getSwatch(name: string): BaseColorSwatch | TintColorSwatch | MixedInkColorSwatch | undefined {
    return this._resolver.getSwatch(name);
  }

  /**
   * 그레이스케일 컬러라이즈용 별색 화면 RGB를 단일 단계로 해석한다.
   *
   * `ColorResolver.resolveColorizeSpotRgb`에 위임한다. none/paper/missing/
   * cycle/depth-limit은 `undefined`를 반환하고, base는 합성 틴트를, mixed-ink는
   * 기존 화면 RGB 해석 결과를 반환한다.
   *
   * @param name - 스와치 이름
   * @param tint - 로컬 컬러라이즈 Tint (0–100, 기본 100)
   * @returns `{ rgb, effectiveTint }` 또는 해석 불가 시 `undefined`
   * @throws 없음
   */
  public resolveColorizeSpotRgb(
    name: string,
    tint?: number,
  ): { rgb: { r: number; g: number; b: number }; effectiveTint: number } | undefined {
    return this._resolver.resolveColorizeSpotRgb(name, tint);
  }

  /**
   * 0~1 투명도 값을 2자리 hex alpha 문자열로 변환한다.
   *
   * CSS `opacity`와 동일한 0~1 범위를 받아 `00`(완전 투명) ~ `FF`(완전 불투명)
   * hex 2자리로 변환한다. `getCSSColor()`가 반환한 `#RRGGBB` hex 뒤에 결합하여
   * `#RRGGBBAA` 형태의 8자리 hex 색상을 만드는 데 사용한다.
   *
   * @param opacity - 0~1 범위의 투명도. 범위를 벗어나면 clamp 처리된다.
   * @returns 2자리 hex alpha 문자열 (`00`~`FF`)
   *
   * @example
   * ```ts
   * registry.getOpacityHex(0);   // → '00'
   * registry.getOpacityHex(0.5);  // → '80'
   * registry.getOpacityHex(1);   // → 'FF'
   * ```
   */
  public getOpacityHex(opacity: number) {
    return opacityToHex(opacity);
  }

  /**
   * CMYK 색상값 반환.
   *
   * 등록된 색상 이름이면 레거시·Base·Tint·MixedInk 모두 유효한 `CMYKColor`를
   * 반환하고, 등록되지 않은 이름이면 K100 검정을 폴백으로 반환한다.
   *
   * **`'default'` 이름은 사용 금지**: `get('default')`는 `Error`를 throw한다.
   *
   * @param name - 색상 이름. `'default'`는 금지.
   * @returns 해당 색상의 CMYK 값 또는 등록되지 않은 이름은 K100 검정.
   * @throws {Error} 초기화 전 호출 시, 또는 `name`이 `'default'`인 경우.
   */
  public get(name: string) {
    return this._resolver.get(name);
  }

  /**
   * RGB-CMYK 색상 쌍 배열 반환 (레거시 하위 호환 API).
   *
   * 주의: `[None]`은 흰색 RGB 폴백을, `cmyk` 캐시가 없는 Lab 전용 별색은
   * `(Lab sRGB, K100 CMYK)` 호환 쌍을 반환한다. 신규 코드는
   * `getCSSColor()` 또는 `getPrintColorSpec()`을 사용해야 한다.
   */
  get colorMap(): ColorMap[] {
    if (!this.ready) throw new Error('color map is not ready');
    const entries: ColorMap[] = this._resolver.keys().map((key) => {
      const cmyk = this._resolver.get(key);
      const raw = this._resolver.rawEntry(key);
      if (raw !== undefined && raw !== null && typeof raw === "object" && !Array.isArray(raw) && !("kind" in raw)) {
        return { rgb: cmykToRgb(cmyk), cmyk };
      }
      const rgb = hexToRgb(this._resolver.getCSSColor(key));
      if (rgb === null) {
        return { rgb: cmykToRgb(cmyk), cmyk };
      }
      return { rgb, cmyk };
    });
    const defaultCmyk = this._resolver.defaultColor;
    entries.push({
      rgb: cmykToRgb(defaultCmyk),
      cmyk: defaultCmyk,
    });
    return entries;
  }

  /** 초기화 완료 여부 */
  get ready() {
    return this._resolver.ready;
  }
}
