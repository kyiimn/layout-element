/**
 * Node.js 호환 색상 레지스트리 엔진.
 *
 * `ColorRegistry`에서 `fetch`/`document.styleSheets` 의존성을 제거하고
 * 주입된 `CMYKColorSet`을 단일 색상 해석 엔진(`ColorResolver`)에 위임하는 순수 엔진.
 *
 * @file src/engine/color-registry-engine.ts
 */

import type {
  CMYKColor,
  CMYKColorSet,
  BaseColorSwatch,
  TintColorSwatch,
  MixedInkColorSwatch,
  PrintColorSpec,
  PrintColorSpecOptions,
} from "@/types";
import type { ColorRegistryEngine } from "./types";
import { opacityToHex } from "./color-conversion";
import { ColorResolver } from "./color-resolver";

/**
 * Node.js 호환 색상 변환 엔진.
 *
 * `init(colorSet)`으로 색상 데이터를 주입받아 단일 색상 해석 엔진에 위임한다.
 * `fetch`나 DOM API를 사용하지 않는다.
 *
 * @example
 * const engine = ColorRegistryEngineImpl.create();
 * engine.init({ red: { c: 0, m: 255, y: 255, k: 0 } });
 * engine.getCSSColor('red');  // '#FF0000'
 */
export class ColorRegistryEngineImpl implements ColorRegistryEngine {
  private _resolver = new ColorResolver();

  /**
   * 정적 팩토리 메서드.
   * @returns ColorRegistryEngineImpl 인스턴스
   */
  static create(): ColorRegistryEngineImpl {
    return new this();
  }

  private constructor() {}

  /** 초기화 완료 여부 */
  get ready(): boolean {
    return this._resolver.ready;
  }

  /** 색상 셋 변경마다 단조 증가하는 리비전. */
  get revision(): number {
    return this._resolver.revision;
  }

  /**
   * 색상 데이터로 초기화한다 (동기).
   *
   * @param colorSet - CMYK 색상 정의
   * @returns 없음
   */
  init(colorSet: CMYKColorSet): void {
    this._resolver.init(colorSet);
  }

  /**
   * 색상 이름으로 #RRGGBB hex 문자열을 반환한다.
   *
   * @param name - CMYKColorSet에 등록된 키
   * @param tint - 로컬 Tint 농도 (0–100, 기본 100)
   * @returns #RRGGBB hex 또는 'transparent'. 미등록 이름은 기본 색상 hex.
   * @throws {Error} 초기화 전 호출 시, 또는 `name === 'default'`(예약 이름)
   */
  getCSSColor(name: string, tint?: number): string {
    return this._resolver.getCSSColor(name, tint);
  }

  /**
   * 색상 이름을 출력용 PrintColorSpec으로 해석한다.
   *
   * @param name - CMYKColorSet에 등록된 키
   * @param options - Tint/Overprint/텍스트·선 여부/Ink Manager 옵션
   * @returns PrintColorSpec
   * @throws {Error} 초기화 전 호출 시, 또는 `name === 'default'`(예약 이름)
   */
  getPrintColorSpec(name: string, options?: PrintColorSpecOptions): PrintColorSpec {
    return this._resolver.getPrintColorSpec(name, options);
  }

  /**
   * 색상 이름이 별색(Spot) 계열인지 판정한다.
   *
   * @param name - CMYKColorSet에 등록된 키
   * @returns 별색이면 true
   * @throws {Error} 초기화 전 호출 시, 또는 `name === 'default'`(예약 이름)
   */
  isSpot(name: string): boolean {
    return this._resolver.isSpot(name);
  }

  /**
   * 색상 이름의 정규화 스와치 엔트리를 반환한다.
   *
   * @param name - CMYKColorSet에 등록된 키
   * @returns 정규화 스와치 또는 미등록 시 undefined
   * @throws {Error} 초기화 전 호출 시, 또는 `name === 'default'`(예약 이름)
   */
  getSwatch(name: string): BaseColorSwatch | TintColorSwatch | MixedInkColorSwatch | undefined {
    return this._resolver.getSwatch(name);
  }

  /**
   * 그레이스케일 컬러라이즈용 별색 화면 RGB를 단일 단계로 해석한다.
   *
   * `ColorResolver.resolveColorizeSpotRgb`에 위임한다. none/paper/missing/
   * cycle/depth-limit은 `undefined`, base는 합성 틴트, mixed-ink는 기존 화면
   * RGB 해석 결과를 반환한다.
   *
   * @param name - CMYKColorSet에 등록된 키
   * @param tint - 로컬 컬러라이즈 Tint (0–100, 기본 100)
   * @returns `{ rgb, effectiveTint }` 또는 해석 불가 시 `undefined`
   * @throws 없음
   */
  resolveColorizeSpotRgb(
    name: string,
    tint?: number,
  ): { rgb: { r: number; g: number; b: number }; effectiveTint: number } | undefined {
    return this._resolver.resolveColorizeSpotRgb(name, tint);
  }

  /**
   * 0~1 투명도 값을 2자리 hex alpha 문자열로 변환한다.
   *
   * @param opacity - 0~1 투명도. 범위 벗어나면 clamp.
   * @returns 00~FF hex 문자열
   */
  getOpacityHex(opacity: number): string {
    return opacityToHex(opacity);
  }

  /**
   * 색상 이름으로 CMYKColor를 반환한다.
   *
   * @param name - CMYKColorSet에 등록된 키. 미등록 이름은 기본 색상.
   * @returns CMYKColor
   * @throws {Error} 초기화 전 호출 시, 또는 `name === 'default'`(예약 이름)
   */
  get(name: string): CMYKColor {
    return this._resolver.get(name);
  }
}
