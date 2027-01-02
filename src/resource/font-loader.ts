import { Font } from "@/types";
import { getOpenType, type OpenTypeModule } from "@/engine/font-loader-engine";
import type { Font as ParsedFont } from "opentype.js";
import { createLogger } from "@/utils/logger";
import { GenerationGate, loadJsonResource } from "./resource-loader-base";

const logger = createLogger("FontLoader");

function fnv1aHash32(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

/**
 * `_computeFontsSignature`가 직렬화하는 폰트 식별 필드.
 *
 * `Font` 타입은 `family`/`ttfFilename`/`base64Data`만 선언하지만, 서버
 * 데이터가 `weight`/`style`을 추가로 담을 수 있으므로 시그니처 비교가
 * 굵기·기울임 변경까지 감지하도록 확장 필드를 허용한다(`Font`는 이 타입에
 * 할당 가능).
 */
type FontSignatureFields = {
  family: string;
  weight?: string | number;
  style?: string;
  ttfFilename?: string;
  base64Data?: string;
};

/**
 * 폰트 로드 함수 타입.
 *
 * 외부에서 `FontLoader.registerLoader()`로 등록할 커스텀 로더가
 * 반환해야 하는 시그니처.
 *
 * @returns 서버 또는 다른 소스에서 로드한 `Font[]`
 *
 * @example
 * ```ts
 * FontLoader.registerLoader(async () => {
 *   const res = await fetch('/api/v1/fonts');
 *   return res.json() as Promise<Font[]>;
 * });
 * ```
 */
export type FontLoaderFn = () => Promise<Font[]>;

/**
 * 폰트 로드 및 등록을 관리하는 싱글턴 매니저.
 *
 * `fonts.json`에서 `Font[]` 데이터를 로드하고,
 * `FontFace` API로 브라우저에 폰트를 등록한다.
 *
 * `base64Data`가 있는 폰트는 인라인 데이터로 로드하고,
 * `ttfFilename`만 있는 폰트는 서버에서 TTF 파일을 가져온다.
 * `base64Data`가 우선순위를 갖는다.
 *
 * `registerLoader()`로 커스텀 로더를 등록하면 기본 `fetch('fonts.json')` 대신
 * 해당 로더를 사용한다.
 */
export class FontLoader {
  private static _instance?: FontLoader;
  private static _customLoader?: FontLoaderFn;

  private _fontFaces: { name: string, fontFace: FontFace; }[] = [];
  private _ready: boolean = false;
  private _revision: number = 0;
  private _lastFontsSignature?: string;

  private _initGate = new GenerationGate();
  private _initInFlightCount = 0;
  private _parseGate = new GenerationGate();

  /**
   * 폰트 메트릭 파싱 결과 캐시.
   * 폰트 패밀리명(`Font.family`)을 키로, 파싱된 폰트 객체를 값으로 저장한다.
   * `init()` 시 `base64Data`가 있는 폰트를 한 번 파싱하여 캐싱한다.
   * `_parsed === false`이면 항상 빈 맵이다.
   */
  private _parsedFonts: Map<string, ParsedFont> = new Map();

  /**
   * 폰트 메트릭 파싱 활성화 여부.
   * `init()` 후 `true`로 설정되며, `getParsedFont()` 호출 시 활성화 상태를 확인한다.
   */
  private _parsed: boolean = false;

  private constructor() {
  }

  /**
   * 커스텀 폰트 로더를 등록한다.
   *
   * 등록된 로더는 `_loadServer()`에서 기본 `fetch('fonts.json')` 대신 우선 사용된다.
   * 이미 초기화된 인스턴스가 있어도 새 로더가 다음 `init()` 호출부터 적용된다.
   *
   * @param loader - `Font[]`를 반환하는 비동기 함수
   *
   * @example
   * ```ts
   * // API 서버에서 폰트 데이터를 로드하도록 커스터마이징
   * FontLoader.registerLoader(async () => {
   *   const res = await fetch('/api/v1/fonts');
   *   if (!res.ok) throw new Error('failed to load fonts');
   *   return res.json() as Promise<Font[]>;
   * });
   * ```
   */
  public static registerLoader(loader: FontLoaderFn): void {
    FontLoader._customLoader = loader;
  }

  /**
   * 등록된 커스텀 로더를 제거하고 기본 로더로 되돌린다.
   */
  public static resetLoader(): void {
    FontLoader._customLoader = undefined;
  }

  /** 서버에서 `fonts.json` 로드 (또는 커스텀 로더 사용) */
  private async _loadServer(): Promise<Font[]> {
    return loadJsonResource<Font[]>('fonts.json', FontLoader._customLoader);
  }

  /** 싱글턴 인스턴스 반환 */
  public static getInstance() {
    if (!this._instance) {
      this._instance = new this();
    }
    return this._instance;
  }

  public async init(fonts?: Font[]) {
    if (this._ready && this._initInFlightCount === 0) {
      const prevSignature = this._lastFontsSignature;
      const candidateSignature = fonts !== undefined
        ? this._computeFontsSignature(fonts)
        : undefined;
      if (prevSignature !== undefined && candidateSignature === prevSignature) {
        return this._fontFaces;
      }
    }
    const gen = this._initGate.next();
    this._initInFlightCount += 1;

    try {
      fonts ??= await this._loadServer();
      if (!this._initGate.isCurrent(gen)) return this._fontFaces;

      // FontFace 객체를 먼저 생성·로드한 뒤에만 DOM을 변경한다. 로드 실패 시
      // 기존 document.fonts가 그대로 유지되도록 clear/add를 로드 성공 이후로 미룬다.
      const loadedFontFaces = await Promise.all(
        fonts.filter(f => f.ttfFilename || f.base64Data).map(async (f: FontSignatureFields) => {
          const source = f.base64Data
            ? `url("data:font/ttf;base64,${f.base64Data}") format("truetype")`
            : `url("${f.ttfFilename}") format("truetype")`;
          const descriptors: FontFaceDescriptors = {};
          if (f.weight !== undefined) descriptors.weight = String(f.weight);
          if (f.style !== undefined) descriptors.style = f.style;
          const fontFace = new FontFace(f.family, source, descriptors);

          return { name: f.family, fontFace: await fontFace.load() };
        })
      );
      if (!this._initGate.isCurrent(gen)) return this._fontFaces;

      // 호스트 앱 폰트를 보존하기 위해 FontLoader가 이전에 등록한 FontFace만 제거한다.
      const docFonts = globalThis.document?.fonts;
      if (docFonts) {
        for (const { fontFace } of this._fontFaces) {
          docFonts.delete(fontFace);
        }
        for (const { fontFace } of loadedFontFaces) {
          docFonts.add(fontFace);
        }
      }
      this._fontFaces = loadedFontFaces;
      this._revision++;

      const parsed = await this._parseFonts(fonts);
      if (!this._initGate.isCurrent(gen)) return this._fontFaces;
      // 파싱 실패 시 시그니처를 캐시하지 않아 동일 폰트 재시도가 정상 동작한다.
      this._lastFontsSignature = parsed ? this._computeFontsSignature(fonts) : undefined;
      this._ready = true;

      return this._fontFaces;
    } catch (e) {
      logger.error("FontLoader load failed", e);
      throw e;
    } finally {
      this._initInFlightCount = Math.max(0, this._initInFlightCount - 1);
    }
  }

  /**
   * 폰트 배열에서 폰트 메트릭 객체를 파싱하여 캐싱한다.
   *
   * `base64Data`가 있는 폰트는 base64에서 직접 파싱하고, `ttfFilename`만 있는
   * 폰트는 fetch로 ArrayBuffer를 로드하여 파싱한다. 화면 모드에서는 대부분
   * `ttfFilename`을 사용하므로 이 경로가 필수적이다.
   *
   * @param fonts - 파싱할 폰트 배열
   * @returns 모든 요청 파싱이 성공했는지 여부 (`getOpenType` 실패·개별 파싱
   *   실패·세대 무효화 시 `false`, 파싱 대상이 없으면 `true`)
   */
  private async _parseFonts(fonts: Font[]): Promise<boolean> {
    const pGen = this._parseGate.next();
    this._parsed = false;
    this._parsedFonts.clear();
    this._revision++;

    // opentype.js는 engine의 지연 로드 경로(getOpenType)를 재사용한다 — 정적
    // import로 되돌리면 정적+동적 이중 포함이 생겨 번들러 경고(INEFFECTIVE_DYNAMIC_IMPORT)가
    // 재발하고 지연 로드 이득이 소멸한다. 파싱 대상이 없으면 모듈 로드 자체를 생략한다.
    const needsParse = fonts.some(f => f.base64Data || f.ttfFilename);
    if (!needsParse) {
      this._parsed = true;
      return true;
    }
    let opentype: OpenTypeModule;
    try {
      opentype = await getOpenType();
    } catch (e) {
      logger.warn('opentype.js load failed — font metrics unavailable', e);
      return false;
    }
    if (!this._parseGate.isCurrent(pGen)) return false;

    let allParsed = true;
    const nextParsed = new Map<string, ParsedFont>();
    for (const f of fonts) {
      if (!f.base64Data && !f.ttfFilename) continue;
      try {
        let buffer: ArrayBuffer;
        if (f.base64Data) {
          const binaryString = atob(f.base64Data);
          buffer = new ArrayBuffer(binaryString.length);
          const view = new Uint8Array(buffer);
          for (let i = 0; i < binaryString.length; i++) {
            view[i] = binaryString.charCodeAt(i);
          }
        } else {
          const res = await fetch(f.ttfFilename!);
          if (!res.ok) throw new Error(`failed to fetch font "${f.family}"`);
          buffer = await res.arrayBuffer();
        }
        if (!this._parseGate.isCurrent(pGen)) return false;
        const parsed = opentype.parse(buffer);
        nextParsed.set(f.family, parsed);
      } catch (e) {
        logger.warn(`font parse failed for "${f.family}"`, e);
        allParsed = false;
      }
    }
    if (this._parseGate.isCurrent(pGen)) {
      if (allParsed) {
        this._parsedFonts = nextParsed;
        this._parsed = true;
        this._revision++;
      } else {
        this._parsedFonts.clear();
        this._parsed = false;
        this._revision++;
      }
    }
    return allParsed;
  }

  /**
   * 파싱된 폰트 메트릭 객체를 반환한다.
   *
   * @param fontName - 요청할 폰트 패밀리명. 생략 시 첫 번째 폰트.
   * @returns 파싱된 폰트 객체. 파싱 실패/해당 폰트 누락 시 `null`.
   */
  public getParsedFont(fontName?: string): ParsedFont | null {
    if (!this._parsed) return null;
    if (fontName) {
      return this._parsedFonts.get(fontName) || null;
    }
    const first = this._parsedFonts.values().next();
    return first.done ? null : first.value;
  }

  /**
   * 폰트 배열의 내용을 식별 가능한 문자열로 직렬화한다.
   *
   * 같은 폰트 데이터로 `init()`이 재호출되었는지 비교하기 위해 사용된다.
   * 배열 순서, 각 폰트의 `family`/`weight`/`style`/`ttfFilename`/`base64Data`를
   * 기준으로 결정론적 문자열을 생성한다.
   *
   * @param fonts - 직렬화할 폰트 배열
   * @returns 폰트 배열의 signature 문자열
   * @example
   * ```ts
   * const sig = loader._computeFontsSignature(fonts);
   * loader._lastFontsSignature = sig;
   * ```
   */
  private _computeFontsSignature(fonts: Font[]): string {
    return JSON.stringify(
      fonts.map((f: FontSignatureFields) => [
        f.family,
        f.weight ?? null,
        f.style ?? null,
        f.ttfFilename ?? null,
        f.base64Data !== undefined ? `${f.base64Data.length}:${fnv1aHash32(f.base64Data)}` : null,
      ]),
    );
  }

  /**
   * 폰트 패밀리명 반환.
   * @param fontName 요청된 폰트명
   * @returns 기본 폰트 패밀리명
   */
  public getFontFamily(fontName?: string) {
    if (!this.ready) throw new Error('font map is not ready');
    if (this._fontFaces.length === 0) return "";
    return this._fontFaces.find(f => f.name === fontName)?.fontFace.family || this._fontFaces[0].fontFace.family;
  }

  get fontFaces() {
    if (!this.ready) throw new Error('font map is not ready');
    return this._fontFaces.map(f => f.fontFace);
  }

  /** 초기화 완료 여부 */
  get ready() {
    return this._ready;
  }

  /** 폰트 목록/파싱 결과가 변경될 때마다 단조 증가하는 리비전 */
  get revision(): number {
    return this._revision;
  }
};