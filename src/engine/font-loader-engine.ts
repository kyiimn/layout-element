/**
 * Node.js 호환 폰트 로더 엔진.
 *
 * `FontLoader`에서 `FontFace`/`document.fonts` 의존성을 제거하고
 * `opentype.js` 파싱만 수행하는 순수 엔진.
 *
 * 브라우저의 `FontLoader` 싱글톤이 내부적으로 이 엔진을 소유하고
 * 폰트 메트릭 조회를 위임한다. Node 환경에서는 직접 사용.
 *
 * @file src/engine/font-loader-engine.ts
 */

import type { Font } from "@/types";
import type { FontLoaderEngine, ParsedFont } from "./types";
import { GenerationGate } from "./generation-gate";

/**
 * opentype.js 모듈의 최소 인터페이스.
 * `opentype.parse(buffer)` → `Font` 객체.
 */
export type OpenTypeModule = {
  parse(buffer: ArrayBuffer | Uint8Array): ParsedFont;
};

/**
 * opentype.js 모듈 로딩 (지연 로드).
 * 브라우저와 Node 모두에서 동작.
 *
 * `resource/font-loader.ts`(브라우저 FontLoader)도 이 경로를 재사용한다 —
 * 정적 import가 병존하면 번들러가 INEFFECTIVE_DYNAMIC_IMPORT 경고를 내고
 * 동적 import의 청크 분리 이득이 소멸한다 (정리 커밋: react 번들 경고 해소).
 */
let _opentype: OpenTypeModule | null = null;
export async function getOpenType(): Promise<OpenTypeModule> {
  if (_opentype) return _opentype;

  // ESM/tsx 환경에서 import("opentype.js")가 실패할 수 있으므로
  // module.createRequire를 먼저 시도
  try {
    const mod = await import("module");
    if (typeof mod.createRequire === 'function') {
      let reqUrl = '';
      try { reqUrl = import.meta.url; } catch { reqUrl = ''; }
      if (!reqUrl) {
        const g = globalThis as { __filename?: string };
        const proc = (process as { cwd?: () => string });
        const cwd = typeof proc.cwd === 'function' ? proc.cwd() : '/';
        reqUrl = g.__filename ?? ('file://' + cwd + '/');
      }
      const requireFn = mod.createRequire(reqUrl);
      _opentype = requireFn('opentype.js') as unknown as OpenTypeModule;
      return _opentype;
    }
  } catch { /* fallback below */ }

  const mod = await import("opentype.js");
  _opentype = mod as unknown as OpenTypeModule;
  return _opentype;
}

/**
 * Node.js 호환 폰트 메트릭 엔진.
 *
 * `FontFace` API 없이 `opentype.js`로 폰트를 파싱하여
 * 글리프 advanceWidth를 제공한다.
 *
 * @example
 * const engine = FontLoaderEngineImpl.create();
 * await engine.init([
 *   { family: 'Myoungjo', base64Data: '...' },
 * ]);
 * const parsed = engine.getParsedFont('Myoungjo');
 * const glyph = parsed?.charToGlyph('한');
 * const width = glyph ? glyph.advanceWidth / parsed.unitsPerEm * 4 : 2;
 */
export class FontLoaderEngineImpl implements FontLoaderEngine {
  private _parsedFonts: Map<string, ParsedFont> = new Map();
  private _fonts: Font[] = [];
  private _failedFamilies: string[] = [];
  private _initGate = new GenerationGate();
  private _ready: boolean = false;
  private _revision: number = 0;

  /**
   * 정적 팩토리 메서드.
   * @returns FontLoaderEngineImpl 인스턴스
   */
  static create(): FontLoaderEngineImpl {
    return new this();
  }

  private constructor() {}

  /** 초기화 완료 여부 */
  get ready(): boolean {
    return this._ready;
  }

  /** 폰트 목록/파싱 결과가 변경될 때마다 단조 증가하는 리비전 */
  get revision(): number {
    return this._revision;
  }

  /** 최근 init()에서 opentype 파싱에 실패한 폰트 패밀리 목록 */
  get failedFamilies(): readonly string[] {
    return this._failedFamilies;
  }

  /**
   * 폰트 배열로 초기화한다.
   * `base64Data`가 있는 폰트만 파싱한다.
   * `ttfFilename`만 있는 폰트는 외부에서 fetch 후 base64Data를 채워 재호출해야 한다.
   *
   * @param fonts - 폰트 메타데이터 배열
   * @throws {Error} opentype.js 로드 실패 또는 파싱 실패 시
   */
  async init(fonts: Font[]): Promise<void> {
    const gen = this._initGate.next();
    this._fonts = fonts;
    this._parsedFonts.clear();
    this._failedFamilies = [];
    this._ready = false;
    this._revision++;

    const opentype = await getOpenType();
    if (!this._initGate.isCurrent(gen)) return;

    const nextParsed = new Map<string, ParsedFont>();
    const failed: string[] = [];

    for (const font of fonts) {
      if (!font.base64Data) continue;

      try {
        const binaryStr = atob(font.base64Data);
        const len = binaryStr.length;
        const bytes = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
          bytes[i] = binaryStr.charCodeAt(i);
        }
        const parsed = opentype.parse(bytes.buffer);
        nextParsed.set(font.family, parsed);
      } catch (err) {
        failed.push(font.family);
        if (typeof console !== "undefined" && typeof console.warn === "function") {
          console.warn(`[FontLoaderEngine] Failed to parse font "${font.family}"`, err);
        }
      }
    }

    if (!this._initGate.isCurrent(gen)) return;
    this._parsedFonts = nextParsed;
    this._failedFamilies = failed;
    this._ready = true;
    this._revision++;
  }

  /**
   * 파싱된 폰트 객체를 반환한다.
   *
   * @param fontName - 폰트 family 이름. 생략 시 첫 번째 입력 폰트.
   * @returns ParsedFont 객체, 없으면 null (`FontLoaderEngine` 계약).
   * @throws 없음 — 누락은 예외가 아니라 null이다(측정 호출부가 minWidth로 폴백).
   */
  getParsedFont(fontName?: string): ParsedFont | null {
    if (!this._ready || this._fonts.length === 0) {
      return null;
    }

    const targetName = fontName ?? this._fonts[0]!.family;
    return this._parsedFonts.get(targetName) ?? null;
  }

  /**
   * 폰트 패밀리명을 반환한다.
   *
   * @param fontName - 조회할 family 이름. 생략 시 첫 번째 폰트.
   * @returns Font.family 문자열
   * @throws {Error} 초기화 전이거나 폰트가 없는 경우.
   */
  getFontFamily(fontName?: string): string {
    if (!this._ready || this._fonts.length === 0) {
      throw new Error("font map is not ready");
    }

    if (fontName) {
      const font = this._fonts.find(f => f.family === fontName);
      if (font) return font.family;
    }

    return this._fonts[0].family;
  }
}