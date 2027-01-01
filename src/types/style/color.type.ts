/** RGB 색상값. 각 채널 0-255 범위 */
export type RGBColor = {
  /** Red (0–255) */
  r: number;

  /** Green (0–255) */
  g: number;

  /** Blue (0–255) */
  b: number;
};

/** CMYK 색상값. 인쇄용 색상 표현. 각 채널 0-255 범위 */
export type CMYKColor = {
  /** Cyan (0–255) */
  c: number;

  /** Magenta (0–255) */
  m: number;

  /** Yellow (0–255) */
  y: number;

  /** Key/Black (0–255) */
  k: number;
};

/** CIE L*a*b* 색상 (D50 백색점, ICC PCS 인코딩). */
export type LabColor = {
  /** 명도, 0–100 */
  l: number;
  /** a* 축, -128–127 (녹–적) */
  a: number;
  /** b* 축, -128–127 (청–황) */
  b: number;
};

/** Adobe Color Book 엔트리 출처 참조. */
export type ColorBookRef = {
  /** Adobe Color Book 식별자 (`.acb` 헤더의 `bookId`). */
  bookId: string;
  /** 컬러북 표시 이름. */
  bookName: string;
  /** `.acb` 레코드의 색상 코드 (trim된 6바이트 코드). */
  code: string;
  /** 출처 `.acb` 형식 버전. */
  acbVersion?: number;
};

/** PDF ink type (`/MixingHints` `/InkType` 의미론). */
export type InkType = 'normal' | 'opaque' | 'opaque-ignore' | 'transparent';

/** 예약 시스템 스와치 역할 (SC-D6). */
export type SystemSwatchRole = 'none' | 'paper' | 'black' | 'registration';

type BaseColorSwatchCommon = {
  kind: 'base';
  colorType: 'process' | 'spot';
  /** PDF `/Separation` 판 이름. spot 스와치에서 필수(미지정 시 스와치 키). */
  spotName?: string;
  systemRole?: SystemSwatchRole;
  inkType?: InkType;
  /** 0.0–1.0 (PDF `/MixingHints` `/Solidities`). */
  solidity?: number;
  bookRef?: ColorBookRef;
  /** 외부 배치 링크(PDF/EPS/PSD/TIFF)에서 수집된 별색 여부. */
  linkedExternal?: boolean;
  description?: string;
};

/** 기본(Base) 스와치: process/spot, CMYK/Lab 원본 색 모델. */
export type BaseColorSwatch =
  | (BaseColorSwatchCommon & {
      colorModel: 'cmyk';
      /** 0–255. `colorModel === 'cmyk'`일 때 원본. */
      cmyk: CMYKColor;
      lab?: LabColor;
    })
  | (BaseColorSwatchCommon & {
      colorModel: 'lab';
      /** D50 Lab. `colorModel === 'lab'`일 때 원본. */
      lab: LabColor;
      /** 선택적 ICC 변환 캐시/폴백. */
      cmyk?: CMYKColor;
    });

/** Tint 스와치: 단일 Base 스와치의 농도 비율 (Tint 중첩 금지). */
export type TintColorSwatch = {
  kind: 'tint';
  /** Base 스와치 키. Base/Tint 중첩은 금지 (InDesign 표준). */
  parentName: string;
  /** 농도 비율, 0–100. */
  tint: number;
  description?: string;
};

/** Mixed Ink(DeviceN) 스와치의 단일 색소 성분. */
export type MixedInkComponent = {
  /** `'Cyan'|'Magenta'|'Yellow'|'Black'` 또는 spot BaseColorSwatch 키. */
  name: string;
  type: 'process' | 'spot';
  /** 성분 농도 비율, 0–100. */
  tint: number;
};

/** Mixed Ink(DeviceN) 스와치. */
export type MixedInkColorSwatch = {
  kind: 'mixed-ink';
  /** 1–16 성분, 최소 1개 spot 포함, 이름 중복 금지. */
  components: MixedInkComponent[];
  groupId?: string;
  description?: string;
};

/** Mixed Ink Group 정의 — 혼합 잉크 스와치 집합을 생성하는 템플릿. */
export type MixedInkGroupDef = {
  id: string;
  name: string;
  inks: Array<{
    name: string;
    type: 'process' | 'spot';
    initialPct: number;
    repeat: number;
    incrementPct: number;
  }>;
};

/**
 * 문서 색상 셋의 모든 엔트리.
 *
 * 레거시 문서는 평범한 `{ c, m, y, k }` (`CMYKColor`)를 저장하고,
 * 신규 엔트리는 판별 유니온(discriminated union) 스와치 객체를 사용한다.
 */
export type ColorSwatchEntry =
  | CMYKColor
  | BaseColorSwatch
  | TintColorSwatch
  | MixedInkColorSwatch;

/**
 * 이름으로 CMYK 색상에 접근하기 위한 딕셔너리.
 *
 * `ColorRegistry.getInstance()`와 `ColorRegistryEngineImpl`이 이 데이터를
 * 보관하고, `getCSSColor(name)` 호출 시 해당 색상을 RGB로 변환하여
 * `#RRGGBB` hex로 반환한다.
 *
 * 이 딕셔너리의 **키(색상 이름)가 곧 스타일 필드의 색상 값**이다.
 * `TextStyle.color`, `TextInlineStyle.color`, `FrameData.backgroundColor`,
 * `FrameData.borderColor`는 모두 여기에 등록된 키만 사용해야 하며,
 * `ColorRegistry.getCSSColor()`가 키를 `#RRGGBB` hex 문자열로
 * 변환한다. 등록되지 않은 이름이나 CSS 색상 문자열(`#000`, `rgb(...)`)은
 * 기본 색상 hex로 폴백된다.
 *
 * @example
 * // color.json 예시
 * {
 *   "black": { "c": 0, "m": 0, "y": 0, "k": 255 },
 *   "red": { "c": 0, "m": 255, "y": 255, "k": 0 }
 * }
 */
export type CMYKColorSet = Record<string, ColorSwatchEntry>;

/** 별색 잉크의 대체 색공간 정의. */
export type SpotAlternateSpec =
  | { readonly model: 'cmyk'; readonly cmyk: CMYKColor }
  | { readonly model: 'lab'; readonly lab: LabColor; readonly fallbackCmyk?: CMYKColor };

/** 출력용 해석 색상 사양 (SC-D14 — 그라디언트 스톱 값으로 재사용 가능한 불변 구조). */
export type PrintColorSpec =
  | { readonly kind: 'none' }
  | { readonly kind: 'paper' }
  | {
      readonly kind: 'process';
      readonly cmyk: CMYKColor;
      readonly overprint?: boolean;
      readonly overprintMode?: 0 | 1;
    }
  | {
      readonly kind: 'registration';
      /** 0–100 */
      readonly tint: number;
      readonly overprint?: boolean;
      readonly overprintMode?: 0 | 1;
    }
  | {
      readonly kind: 'spot';
      readonly spotName: string;
      /** 0–100 */
      readonly tint: number;
      readonly alternate: SpotAlternateSpec;
      readonly inkType?: InkType;
      readonly solidity?: number;
      readonly overprint?: boolean;
      readonly overprintMode?: 0 | 1;
    }
  | {
      readonly kind: 'devicen';
      readonly colorants: ReadonlyArray<{
        /** `'Cyan'|'Magenta'|'Yellow'|'Black'` 또는 spot 이름. */
        readonly name: string;
        readonly type: 'process' | 'spot';
        /** 0–100 */
        readonly tint: number;
        readonly alternate?: SpotAlternateSpec;
        readonly solidity?: number;
        readonly inkType?: InkType;
      }>;
      readonly overprint?: boolean;
      readonly overprintMode?: 0 | 1;
    };

/** Ink Manager 개별 잉크 오버라이드. */
export type SpotInkOverride = {
  convertToProcess?: boolean;
  aliasTo?: string;
  printingOrder?: number;
  inkType?: InkType;
  solidity?: number;
};

/** 문서 레벨 Ink Manager 설정 (SC-D8). */
export type InkManagerConfig = {
  allSpotsToProcess?: boolean;
  useStandardLabValues?: boolean;
  inks?: Record<string, SpotInkOverride>;
  /** `[Black]` 100% 자동 오버프린트 (기본 true). */
  overprintBlack100?: boolean;
  /** 기본 Overprint Mode (기본 1 = non-zero overprint mode). */
  defaultOverprintMode?: 0 | 1;
};

/** 외부 배치 아트워크에서 수집된 별색 메타데이터. */
export type PlacedSpotInkInfo = {
  spotName: string;
  alternate: SpotAlternateSpec;
  solidity?: number;
  sourceFormat: 'pdf' | 'eps' | 'ai' | 'psd' | 'tiff';
};

/** `PrintColorSpec` 해석 옵션. */
export type PrintColorSpecOptions = {
  /** 로컬 Tint 농도 (0–100, 기본 100). */
  tint?: number;
  /** 명시적 오버프린트 지정. 미지정 시 `[Black]` 100% 자동 오버프린트를 판정한다. */
  overprint?: boolean;
  /** 텍스트/선 요소 여부 — `[Black]` 자동 오버프린트 판정에 사용. */
  isTextOrLine?: boolean;
  /** 문서 Ink Manager 설정. */
  inkManager?: InkManagerConfig;
  /**
   * `inkManager`의 `allSpotsToProcess`·`convertToProcess`·`aliasTo` 오버라이드를
   * `PrintColorSpec`에 직접 반영할지 여부 (기본 `false`).
   * `packages/pdf-renderer`의 `resolve-ink-plan` 파이프라인은 원형 `spot`/`devicen`
   * 스펙을 받아 ICC Lab→CMYK 변환과 외부 아트워크 병합을 수행하므로 기본값 `false`를 유지한다.
   */
  applyInkManagerOverrides?: boolean;
};

/** `[None]` 스와치 이름 — 그리기 연산 생략. */
export const SYSTEM_SWATCH_NONE = '[None]';
/** `[Paper]` 스와치 이름 — 백지(0% 잉크, 녹아웃). */
export const SYSTEM_SWATCH_PAPER = '[Paper]';
/** `[Black]` 스와치 이름 — Process K=100% + 자동 오버프린트 대상. */
export const SYSTEM_SWATCH_BLACK = '[Black]';
/** `[Registration]` 스와치 이름 — PDF `/Separation /All`. */
export const SYSTEM_SWATCH_REGISTRATION = '[Registration]';

/** 예약 시스템 스와치 4종 이름 집합. */
export const SYSTEM_SWATCH_NAMES: ReadonlySet<string> = new Set([
  SYSTEM_SWATCH_NONE,
  SYSTEM_SWATCH_PAPER,
  SYSTEM_SWATCH_BLACK,
  SYSTEM_SWATCH_REGISTRATION,
]);

/** PDF 예약 spot 색소 이름 (`/All`, `/None`). */
export const PDF_RESERVED_SPOT_NAMES: ReadonlySet<string> = new Set(['All', 'None']);

/** PDF process 색소 이름 (`/DeviceN` CMYK colorants). */
export const PDF_PROCESS_COLORANT_NAMES: ReadonlySet<string> = new Set([
  'Cyan',
  'Magenta',
  'Yellow',
  'Black',
]);

/** Canonical PDF process colorant order (ISO 32000-1 Table 72). */
export const PDF_PROCESS_COLORANT_ORDER = [
  'Cyan',
  'Magenta',
  'Yellow',
  'Black',
] as const;

/** ISO 32000-1 Annex C.2 Table C.1: PDF Name 최대 바이트 길이. */
export const MAX_PDF_NAME_BYTES = 127;

/** 프로토타입 오염 방지용 금지 스와치 키. */
export const FORBIDDEN_SWATCH_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/** ISO 32000-1 Table 2 delimiter bytes (plus `#`) that must be `#XX`-escaped in PDF Names. */
export const PDF_NAME_DELIMITER_BYTES: ReadonlySet<number> = new Set([
  0x23, // '#'
  0x25, // '%'
  0x28, // '('
  0x29, // ')'
  0x2f, // '/'
  0x3c, // '<'
  0x3e, // '>'
  0x5b, // '['
  0x5d, // ']'
  0x7b, // '{'
  0x7d, // '}'
]);

/** Ink Manager `aliasTo` targets that are reserved system swatches or PDF reserved spot names. */
export const FORBIDDEN_ALIAS_TARGETS: ReadonlySet<string> = new Set<string>([
  SYSTEM_SWATCH_NONE,
  SYSTEM_SWATCH_PAPER,
  SYSTEM_SWATCH_REGISTRATION,
  SYSTEM_SWATCH_BLACK,
  ...Array.from(PDF_RESERVED_SPOT_NAMES),
]);

/** DeviceN / Mixed Ink 스와치 최대 채널 수. */
export const MAX_DEVICEN_CHANNELS = 16;
