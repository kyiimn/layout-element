/**
 * Node.js 호환 색상 레지스트리 엔진.
 *
 * `ColorRegistry`에서 `fetch`/`document.styleSheets` 의존성을 제거하고
 * 주입된 `CMYKColorSet`으로 CMYK→RGB 변환만 수행하는 순수 엔진.
 *
 * @file src/engine/color-registry-engine.ts
 */

import type { CMYKColor, CMYKColorSet } from "@/types";
import type { ColorRegistryEngine } from "./types";
import { cmykToRgb, opacityToHex, rgbToHex } from "./color-conversion";

/**
 * Node.js 호환 색상 변환 엔진.
 *
 * `init(colorSet)`으로 색상 데이터를 주입받아
 * `getCSSColor(name)`에서 CMYK→RGB→hex 변환을 수행한다.
 * `fetch`나 DOM API를 사용하지 않는다.
 *
 * @example
 * const engine = ColorRegistryEngineImpl.create();
 * engine.init({ red: { c: 0, m: 255, y: 255, k: 0 } });
 * engine.getCSSColor('red');  // '#FF0000'
 */
export class ColorRegistryEngineImpl implements ColorRegistryEngine {
  private _colorSet: CMYKColorSet = {};
  private _defaultColor: CMYKColor = { c: 0, m: 0, y: 0, k: 255 };
  private _ready: boolean = false;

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
    return this._ready;
  }

  /**
   * 색상 데이터로 초기화한다 (동기).
   *
   * @param colorSet - CMYK 색상 정의
   */
  init(colorSet: CMYKColorSet): void {
    this._colorSet = colorSet;
    this._defaultColor = { c: 0, m: 0, y: 0, k: 255 };
    this._ready = true;
  }

  /**
   * 색상 이름으로 #RRGGBB hex 문자열을 반환한다.
   *
   * @param name - CMYKColorSet에 등록된 키
   * @returns #RRGGBB hex. 미등록 이름은 기본 색상 hex.
   * @throws {Error} 초기화 전 호출 시, 또는 `name === 'default'`(예약 이름)
   */
  getCSSColor(name: string): string {
    if (!this._ready) throw new Error('color map is not ready');
    if (name === 'default') {
      throw new Error("ColorRegistryEngine.getCSSColor: 'default' is a reserved name and cannot be used as a color name");
    }
    return Object.keys(this._colorSet).includes(name)
      ? rgbToHex(cmykToRgb(this._colorSet[name]))
      : rgbToHex(cmykToRgb(this._defaultColor));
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
    if (!this._ready) throw new Error('color map is not ready');
    if (name === 'default') {
      throw new Error("ColorRegistryEngine.get: 'default' is a reserved name and cannot be used as a color name");
    }
    return this._colorSet[name] ?? this._defaultColor;
  }
}