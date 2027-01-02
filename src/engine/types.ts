/**
 * 엔진 계층의 공유 타입 정의.
 *
 * 이 파일은 Node.js 호환 엔진 계층 전체에서 사용되는 타입을 정의한다.
 * DOM, Canvas, FontFace 등 브라우저 의존 API를 참조하지 않는다.
 * 모든 좌표는 mm 단위이며, 픽셀 변환은 엔진 사용자가 ppm을 통해 수행한다.
 *
 * @file src/engine/types.ts
 */

// 이 파일 내부에서 사용하는 타입은 import type으로 가져옴.
// noUnusedLocals를 만족하기 위해 로컬 사용이 없는 타입은 export type from으로만 재내보냄.
import type {
  TextWrapParts,
  TextWrapMode,
  TextFrameWrapMode,
  ImageObjectFit,
  Font,
  CMYKColorSet,
  CMYKColor,
  BaseColorSwatch,
  TintColorSwatch,
  MixedInkColorSwatch,
  PrintColorSpec,
  PrintColorSpecOptions,
  InkManagerConfig,
  PlacedSpotInkInfo,
  ParagraphStyle,
  TextStyle,
  TextLineData,
  FrameData,
  TextFrameData,
  ImageData,
  TableData,
  TextData,
  ResolvedCornerRadii,
} from "@/types";
import type { GridResolution } from "./table-grid-resolver";
import type { FrameEngine } from "./frame-engine";
import type { GridCalculatorEngine } from "./grid-calculator-engine";
import type { AbsTransform } from "./affine-transform";

// 로컬에서 사용하지 않고 재내보내기만 하는 타입 (noUnusedLocals 회피)
export type {
  DocumentData,
  FrameData,
  PageData,
  ImageData,
  TextFrameData,
  TableData,
  TextData,
  FrameRole,
  FramePosition,
  FrameBorderStyle,
} from "@/types";

export type {
  TextInlineStyle,
  TextInlineData,
  TextPartData,
} from "@/types";

export type { CursorPosition } from "@/types";

export type {
  BookData,
  BookDocumentEntry,
  BookDocumentNumberingOverride,
  BookDocumentRuntimeContext,
  BookNumberFormat,
  BookNumberingOptions,
  BookPageOrderPolicy,
  BookSyncOptions,
} from "@/types";

// ─────────────────────────────────────────────────────────────
// 기하 타입 (mm 단위)
// ─────────────────────────────────────────────────────────────

/**
 * 절대 좌표 기반 사각형 (mm).
 * 엔진이 계산한 지면 기준 절대 위치와 크기.
 */
export type AbsRect = {
  /** 지면 좌상단 기준 절대 X (mm) */
  absLeft: number;
  /** 지면 좌상단 기준 절대 Y (mm) */
  absTop: number;
  /** 절대 너비 (mm) */
  absWidth: number;
  /** 지면 좌상단 기준 절대 하단 Y (mm) */
  absHeight: number;
};

/**
 * mm 단위 사각형 (left/right/top/bottom 표현).
 * 오버랩 판정 등 내부 연산에 사용.
 */
export type MmRect = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
};

/**
 * 좌상단 원점 + 크기(mm)로 MmRect(모서리 표현)를 구성한다.
 *
 * `AbsRect`(원점+크기) 또는 스칼라 좌표로부터 `MmRect`의 파생 모서리
 * (left/right/top/bottom)를 계산하는 단일 소스. 오버랩 판정 등 모서리
 * 기반 교차 연산에서 사용하는 표현을 만들 때 호출한다.
 *
 * @param left - 좌상단 X (mm)
 * @param top - 좌상단 Y (mm)
 * @param width - 너비 (mm)
 * @param height - 높이 (mm)
 * @returns `{ left, right, top, bottom, width, height }` (mm)
 * @throws 없음
 *
 * @example
 * ```ts
 * mmRectFromOriginSize(10, 20, 30, 40);
 * // → { left: 10, right: 40, top: 20, bottom: 60, width: 30, height: 40 }
 * ```
 */
export function mmRectFromOriginSize(
  left: number,
  top: number,
  width: number,
  height: number,
): MmRect {
  return { left, right: left + width, top, bottom: top + height, width, height };
}

/**
 * AbsRect(절대 원점 + 크기)를 MmRect(모서리 표현)로 변환한다.
 *
 * 오버랩 판정 계층이 `absRect`를 모서리 표현(`left/right/top/bottom`)으로
 * 각자 인라인 변환하던 중복을 단일 소스로 제거한다 (AbsRect↔MmRect 변환 단일화).
 * `left = absLeft`, `right = absLeft + absWidth`, `top = absTop`,
 * `bottom = absTop + absHeight`로 파생한다.
 *
 * @param absRect - 절대 좌표 사각형 (mm)
 * @returns `{ left, right, top, bottom, width, height }` (mm)
 * @throws 없음
 *
 * @example
 * ```ts
 * absRectToMmRect({ absLeft: 10, absTop: 20, absWidth: 30, absHeight: 40 });
 * // → { left: 10, right: 40, top: 20, bottom: 60, width: 30, height: 40 }
 * ```
 */
export function absRectToMmRect(absRect: AbsRect): MmRect {
  return mmRectFromOriginSize(absRect.absLeft, absRect.absTop, absRect.absWidth, absRect.absHeight);
}

/**
 * 컬럼 그리드 좌표.
 * GridCalculatorEngine이 각 컬럼의 경계를 계산한 결과.
 * @/core의 `Rect`와 동일 구조이나 엔진 계층에서 독립적으로 정의.
 */
export type GridRect = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
};

// ─────────────────────────────────────────────────────────────
// 오버랩 타입
// ─────────────────────────────────────────────────────────────

/** 오버랩 방향. NONE=겹침 없음, COVERS=전체 덮임, PART=일부 겹침 */
export type TextWrapDirection = "NONE" | "COVERS" | "PART";

/** 오버랩 판정 결과 */
export type TextWrapResult = {
  direction: TextWrapDirection;
  parts: TextWrapParts[];
};

/**
 * 오버랩 판정 입력.
 * `LayoutFrameElement` 대신 순수 데이터를 받는다.
 */
export type TextWrapInput = {
  /** 오버랩 요소의 절대 사각형 */
  absRect: AbsRect;
  /** 오버랩 처리 모드 */
  textWrapMode: TextWrapMode | TextFrameWrapMode;
  /** 오버랩 패딩 (mm) */
  textWrapOffset?: number | { top?: number; right?: number; bottom?: number; left?: number };
  /**
   * 오버레이의 둥근 모서리 유효 반경 (mm).
   * 프레임 오버레이면 `FrameEngine.effectiveCornerRadii`, 이미지 오버레이면
   * 소유 프레임의 `contentCornerRadii`(가시 클리핑 반경)이다.
   * 생략/모두 0이면 직사각형 판정 — 기존 오버랩 결과와 바이트 동일.
   */
  cornerRadii?: ResolvedCornerRadii;
  /**
   * 오버레이 프레임의 외곽 경계 형태. `'ellipse'`면 rect/cornerRadii 판정을
   * 대신 타원 현(chord) 판정으로 교체한다. 생략/`'rect'`면 기존 판정과 바이트 동일.
   */
  shape?: 'ellipse';
  /** 이미지 엔진 (textWrapMode === 'contour'일 때 픽셀 검사용) */
  image?: ImageEngineRef | null;
  /** 콘텐츠 타입 ('image' | 'text-frame' | 'table' | null) */
  contentType: FrameContentType;
};

/** 이미지 엔진 참조 (순환 참조 방지를 위한 최소 인터페이스) */
export type ImageEngineRef = {
  /** 디코딩된 RGBA 데이터 (없으면 null — 아직 로드 안 됨) */
  rgbaData: { data: Uint8Array; width: number; height: number } | null;
  /** rgbaData 설정 시 증가하는 모노토닉 버전 — 픽셀 내용 변경을 캐시 해시에 반영한다. */
  rgbaDataVersion?: number;
  /** 오버랩 모드 */
  textWrapMode: TextWrapMode;
  /** 오버랩 패딩 */
  textWrapOffset?: number | { top?: number; right?: number; bottom?: number; left?: number };
  /** 행별 opaque 컬럼 bitmap (rgbaData 빌드 시 자동 생성). null이면 rgbaData에서 직접 스캔으로 폴백. */
  opaqueRowBitmap?: Uint8Array[] | null;
  /**
   * object-fit으로 계산된 이미지 실제 표시 영역 (절대 좌표, mm).
   * `contentAbsRect` 밖으로 넘친 원본 표시 영역으로, RGBA 픽셀 매핑의 기준.
   * `absRect` (TextWrapInput)가 `contentAbsRect`로 클램프된 영역인 경우,
   * 픽셀 함수는 이 `displayRect`로 scaleX/scaleY를 계산하여 정확한 픽셀을 샘플링한다.
   * undefined면 `absRect`와 동일한 영역으로 간주 (기존 동작).
   */
  displayRect?: AbsRect | null;
  /**
   * 이미지 소유 프레임의 콘텐츠 영역 (mm) — displayRect가 이 영역을 넘치면
   * 넘친 부분은 프레임에 잘려 보이지 않으므로 오버랩 판정에서 제외한다.
   * 없으면(undefined/null) 클램프 생략.
   */
  contentAbsRect?: AbsRect | null;
  /**
   * 이미지 소유 프레임의 콘텐츠 영역 내측 모서리 반경 (`FrameEngine.contentCornerRadii`, mm).
   * 둥근 모서리에 의해 잘려나간 코너 바깥의 픽셀은 화면/PDF에서 보이지 않으므로
   * 'contour' 픽셀 스캔에서 투명(클리핑됨)으로 간주한다.
   * 생략/모두 0이면 픽셀 필터 미적용 — 기존 판정 결과와 바이트 동일.
   */
  contentCornerRadii?: ResolvedCornerRadii | null;
  /**
   * 이미지 소유 프레임의 shape. `'ellipse'`면 타원 밖 픽셀을 클리핑됨으로 간주한다.
   * `contentCornerRadii`와 상호 배타 (shape 우선).
   */
  clipShape?: 'ellipse';
  /** 좌우 반전 여부 (기본 false). */
  readonly flipX?: boolean;
  /** 상하 반전 여부 (기본 false). */
  readonly flipY?: boolean;
  /** 이미지 콘텐츠 개별 회전 각도 (도, `[-180, 180)`, 기본 0). */
  readonly rotation?: number;
};

/**
 * 오버랩 판정이 소비하는 이미지 참조 — `ImageEngineRef`(픽셀 접근)에
 * `computeTextWrap`(contentAbsRect 클램프 + 픽셀/기하 분기 진입점)을 더한
 * 공통 인터페이스. `ImageEngine`과 `TransientImageOverlay` 모두 이를 만족한다.
 */
export interface ImageOverlapSource extends ImageEngineRef {
  /** 라인 rect에 대한 오버랩 판정 (contentAbsRect 클램프 + 픽셀/기하 분기). */
  computeTextWrap(lineRectMm: MmRect): TextWrapResult;
}

// ─────────────────────────────────────────────────────────────
// 프레임 콘텐츠 타입
// ─────────────────────────────────────────────────────────────

/** 프레임가 담고 있는 콘텐츠의 종류 */
export type FrameContentType = "image" | "text-frame" | "table" | null;

/** FrameEngine이 부모로 참조하는 최소 인터페이스. */
export type FrameEngineParent = {
  gridCalculator: GridCalculatorEngine | null;
  absRect: AbsRect;
  /**
   * 프레임-로컬→P 아핀 변환 (docs/ENGINE.md § 13 §2) — 자식 FrameEngine.absTransform이
   * 부모 변환 위에 자신의 로컬 변환을 합성할 때 소비한다.
   * PageEngine은 identity (페이지는 회전하지 않음), FrameEngine은 재귀 합성,
   * TableCellEngine은 셀 프레임(셀 absRect 원점 기준) 정렬 위임.
   */
  absTransform: AbsTransform;
  /**
   * S(지면 절대)→P 아핀 변환 — absTransform의 승격 뷰 (§2.2 소비자 계약).
   * 지면 절대 좌표를 소비하는 경계 API(printPostData, 오버랩 쿼드)가
   * 소비한다. PageEngine은 identity, FrameEngine은 absTransform ∘
   * Translate(−absRect.origin), TableCellEngine은 셀 프레임 위임.
   */
  absTransformS: AbsTransform;
  isDocument: boolean;
  overlayElements: FrameEngine[];
  childFrameEngines: FrameEngine[];
  /**
   * 걸친 면으로 유입되는 foreign overlay 소스 (PageEngine만 제공).
   *
   * `FrameEngine.overlayElements`가 이 목록을 형제 프레임과 병합해 단일
   * 게이트웨이를 이룬다(§11.4). 문서/프레임/셀은 미제공(undefined).
   */
  readonly foreignOverlays?: readonly FrameEngine[];
  /**
   * 크로스페이지 드래그 중인 프레임 id 집합 (PageEngine만 제공).
   *
   * 드래그 프레임의 커밋 위치는 transform으로만 이동해 stale하므로, `overlayElements`
   * 가 형제 목록(`childFrameEngines`)에서 이 id들을 제외해 소스 면 문단이 stale
   * 형제를 회피(잔상)하지 않게 한다. 문서/프레임/셀은 미제공(undefined).
   */
  readonly draggedFrameIds?: ReadonlySet<string>;
  findFrameEngineById(id: string): FrameEngine | undefined;
  paddingTop: number;
  /** Generation counter — child FrameEngine uses this to detect parent changes for cache invalidation. */
  readonly generation: number;
};

// ─────────────────────────────────────────────────────────────
// 리소스 엔진 인터페이스
// ─────────────────────────────────────────────────────────────

/**
 * Node.js 호환 폰트 로더 인터페이스.
 *
 * `FontFace` API나 `document.fonts`를 사용하지 않고,
 * `opentype.js`로 폰트 메트릭만 파싱하여 제공한다.
 * 브라우저의 `FontLoader` 싱글톤이 내부적으로 이 인터페이스를 구현한
 * 엔진을 소유하고 메트릭 조회를 위임한다.
 */
export type FontLoaderEngine = {
  /** 초기화 완료 여부 */
  readonly ready: boolean;
  /** 폰트 목록/파싱 결과가 변경될 때마다 단조 증가하는 리비전 */
  readonly revision?: number;
  /**
   * 폰트 배열로 초기화한다.
   * @param fonts - 폰트 메타데이터 + base64Data/ttfFilename
   * @throws {Error} 폰트 파싱 실패 시
   */
  init(fonts: Font[]): Promise<void>;
  /**
   * 파싱된 폰트 객체를 반환한다.
   * @param fontName - 폰트 family 이름. 생략 시 첫 번째 폰트.
   * @returns opentype.Font 객체. 파싱 실패/누락 시 null.
   */
  getParsedFont(fontName?: string): ParsedFont | null;
  /**
   * 폰트 패밀리명을 반환한다.
   * @param fontName - 조회할 family 이름. 생략 시 첫 번째 폰트.
   * @returns FontFace.family에 해당하는 문자열
   */
  getFontFamily(fontName?: string): string;
};

/**
 * opentype.js 파싱 결과 타입 (최소 인터페이스).
 * `opentype.Font`의 `charToGlyph`/`charToGlyphIndex`/`unitsPerEm`/`advanceWidth`만 사용.
 *
 * glyph path 경로(TEXT_ENGINE.md §28.2 (구 TEXT_ENGINE.md §28.2 (구 TEXT_ENGINE.md §28.2 (구 CANVAS_RENDERING.md §4.1) B안)))는 `charToGlyph()`가 반환하는
 * 글리프 객체의 `getPath()`를 소비한다 — opentype.js 2.x의 `Glyph.getPath(x, y,
 * fontSize, options, font)`는 y-up 폰트 좌표계를 y-down 캔버스 좌표계로 변환한
 * Path(`commands: M/L/Q/C/Z`)를 반환한다. `xScale`/`yScale` 옵션으로 스케일을
 * 고정해 unitsPerEm 좌표계 경로를 얻을 수 있다 (글리프당 Path2D 캐시의 근거).
 */
export type ParsedFont = {
  /** 폰트의 units per em */
  unitsPerEm: number;
  /** 폰트 ascent (opentype hhea 테이블, unitsPerEm 스케일 — 옵셔널: 미제공 폰트는 0.8 근사 폴백) */
  ascender?: number;
  /**
   * 문자를 글리프로 변환한다.
   * cmap에 매핑이 없는 문자는 `.notdef`(gid 0) 글리프를 반환한다.
   * @param char - 변환할 문자
   * @returns 글리프 객체
   */
  charToGlyph(char: string): { advanceWidth: number };
  /**
   * 문자의 glyph id를 조회한다 (cmap 직접 조회).
   * 폴백 폭 계산에서 `.notdef`(gid 0) 매핑을 감지하는 데 사용한다.
   * @param char - 조회할 문자
   * @returns glyph id. cmap 매핑이 없으면 0
   */
  charToGlyphIndex(char: string): number;
};

/**
 * Node.js 호환 색상 레지스트리 인터페이스.
 *
 * `fetch()`나 `document.styleSheets`를 사용하지 않고,
 * 주입된 `CMYKColorSet`으로 CMYK→RGB 변환만 수행한다.
 */
export type ColorRegistryEngine = {
  /** 초기화 완료 여부 */
  readonly ready: boolean;
  /** 색상 셋·스타일 리소스 변경마다 단조 증가하는 리비전. */
  readonly revision?: number;
  /**
   * 색상 데이터로 초기화한다 (동기).
   * @param colorSet - CMYK 색상 정의
   * @returns 없음
   */
  init(colorSet: CMYKColorSet): void;
  /**
   * 색상 이름으로 CMYKColor를 반환한다.
   *
   * Lab 전용 별색(`colorModel === 'lab'`이고 `cmyk` 캐시 미지정)은 SC-D4(ICC 없는
   * 간이 Lab→CMYK 폴백 금지) 원칙에 따라 `defaultColor`(K100)를 반환한다. 화면 렌더링은
   * `getCSSColor()`, 인쇄 출력은 `getPrintColorSpec()`을 사용해야 한다.
   * @param name - CMYKColorSet에 등록된 키. 미등록 이름은 기본 색상.
   * @returns CMYKColor
   */
  get(name: string): CMYKColor;
  /**
   * 색상 이름으로 #RRGGBB hex 문자열을 반환한다.
   * @param name - CMYKColorSet에 등록된 키
   * @param tint - 로컬 Tint 농도 (0–100, 기본 100)
   * @returns #RRGGBB hex 또는 'transparent'. 미등록 이름은 기본 색상 hex.
   */
  getCSSColor(name: string, tint?: number): string;
  /**
   * 색상 이름을 출력용 PrintColorSpec으로 해석한다.
   * @param name - CMYKColorSet에 등록된 키
   * @param options - Tint/Overprint/텍스트·선 여부/Ink Manager 옵션
   * @returns PrintColorSpec
   */
  getPrintColorSpec(name: string, options?: PrintColorSpecOptions): PrintColorSpec;
  /**
   * 색상 이름이 별색(Spot) 계열인지 판정한다.
   * @param name - CMYKColorSet에 등록된 키
   * @returns 별색이면 true
   */
  isSpot(name: string): boolean;
  /**
   * 색상 이름의 원본 스와치 엔트리를 반환한다.
   * @param name - CMYKColorSet에 등록된 키
   * @returns 정규화된 스와치 또는 미등록 시 undefined
   */
  getSwatch(name: string): BaseColorSwatch | TintColorSwatch | MixedInkColorSwatch | undefined;
  /**
   * 투명도 값을 2자리 hex alpha로 변환한다.
   * @param opacity - 0~1 투명도
   * @returns 00~FF hex 문자열
   */
  getOpacityHex(opacity: number): string;
};

/**
 * 엔진이 필요로 하는 리소스 번들.
 * PageEngine 생성 시 주입되어 하위 엔진으로 전파된다.
 */
export type EngineResources = {
  /** pixels-per-mm. 외부 주입 (Locked Decision 1) */
  ppm: number;
  /** Node 호환 폰트 로더 */
  fontLoader: FontLoaderEngine;
  /** Node 호환 색상 레지스트리 */
  colorRegistry: ColorRegistryEngine;
  /** 문서 레벨 Ink Manager 설정 (선택). */
  inkManager?: InkManagerConfig;
};

// ─────────────────────────────────────────────────────────────
// 커서 배치 타입
// ─────────────────────────────────────────────────────────────

/**
 * 커서 배치 정보: 특정 source offset에 커서를 표시할 위치를 나타낸다.
 *
 * 엔진 계층에서 `TextFrameEngine.getCursorPlacement()`가 반환하고,
 * 편집 계층(`@/edit/text-edit-coordinate-mapper.ts`)이 소비한다.
 * 엔진이 편집 계층에 타입 의존성을 갖지 않도록 이 파일에 원본을 정의한다.
 */
export type CursorPlacement = {
  /** 커서가 참조할 가시 문자의 source offset */
  sourceOffset: number;
  /** true면 커서를 문자의 우측 끝에 배치, false면 좌측에 배치 */
  atEndOfChar: boolean;
};

/**
 * 라인별 source offset 경계 — 커서 내비게이션의 라인 경계 단일 소스.
 *
 * `TextFrameEngine.cursorLineRanges`가 산출하고, 편집 계층
 * (`@/edit/text-edit-coordinate-mapper.ts`)이 라인 소속 판정·내비게이션
 * 목적으로 소비한다. 오프셋은 프레임 로컬(비-스레드 문단은 story 절대와 동일).
 */
export type CursorLineRange = {
  /** 라인의 시작 source offset (선행 공백 포함) */
  startOffset: number;
  /**
   * 라인에서 커서가 위치할 수 있는 마지막 source offset — endOfBlock 라인은
   * `\n`이 실제로 존재하면 `\n` 위치, 텍스트 끝(endOfBlock이지만 `\n` 없음)이면
   * 텍스트 끝 offset, 그 외(소프트 래핑)에는 다음 라인의 `startOffset`과 같은
   * 경계 값. 시각적으로는 이전 라인 끝(phantom end)을 의미할 수 있으며 어느 쪽인지는
   * 커서 배치가 결정.
   */
  endOffset: number;
  /** 라인의 첫 배치 가능 글자 offset (선행 공백 건너뜀). 빈 라인이면 startOffset. */
  firstVisible: number | null;
  /** 라인의 마지막 배치 가능 글자 offset (후행 공백 제외). 렌더 가능 글자가 없으면 null. */
  lastVisible: number | null;
  /** 라인이 블록의 끝인지 (`\n` 직전) */
  endOfBlock: boolean;
  /** 레이아웃 시점에 이 라인이 실제로 `\n` 문자를 소비했는지 여부 */
  consumedNewline?: boolean;
};

// ─────────────────────────────────────────────────────────────
// 엔진 옵션 타입
// ─────────────────────────────────────────────────────────────

/**
 * GridCalculatorEngine 옵션.
 * 기존 `GridCalculatorOptions`에서 `element` 참조를 제거하고
 * `isFrame` 불리언으로 대체한 순수 데이터 형태.
 */
export type GridCalculatorEngineOptions = {
  /** 컨테이너 너비 (mm) */
  width: number;
  /** 컨테이너 높이 (mm) */
  height: number;
  /** 상단 패딩 (mm) */
  paddingTop?: number;
  /** 하단 패딩 (mm) */
  paddingBottom?: number;
  /** 좌측 패딩 (mm) */
  paddingLeft?: number;
  /** 우측 패딩 (mm) */
  paddingRight?: number;
  /** 컬럼 정의. number=동일 너비 컬럼 수, number[]=명시적 너비 배열 */
  columns: number | number[];
  /** 컬럼 간격. number=균일, number[]=개별 간격 */
  gap: number | number[];
  /** 문단 스타일 (lineGap 등) */
  paragraphStyle: ParagraphStyle;
  /** 텍스트 스타일 (fontSize 등) */
  textStyle: TextStyle;
  /**
   * 이 컨테이너가 프레임인지 여부.
   * 기존 `instanceof LayoutFrameElement` 체크를 대체.
   * 프레임인 경우 첫/마지막 컬럼 너비에서 패딩을 차감한다.
   */
  isFrame: boolean;
};

/**
 * ImageEngine 옵션.
 * `ImageData`에서 렌더링에 불필요한 필드를 제외한 순수 계산용.
 *
 * `id`와 `zIndex`는 엔진 필드(`ImageEngine._id`/`_zIndex`)로 관리되며,
 * 이 인터페이스에는 포함되지 않는다. 엔진 생성 후 `id`/`zIndex` setter로 설정한다.
 */
export type ImageEngineData = {
  /** 엔진 트리 내 식별자 (선택). DOM 동기화 시 사용. */
  id?: string;
  /** 이미지 URL (엔진은 로드하지 않음, 참조용) */
  url: string;
  /** 프레임 내 이미지 표시 시작 X (mm) */
  x?: number;
  /** 프레임 내 이미지 표시 시작 Y (mm) */
  y?: number;
  /** 이미지 표시 너비 (mm) */
  width?: number;
  /** 이미지 표시 높이 (mm) */
  height?: number;
  /** 이미지 해상도 (DPI) */
  dpi: number;
  /** 오버랩 패딩 (mm) */
  textWrapOffset?: number | { top?: number; right?: number; bottom?: number; left?: number };
  /** 오버랩 처리 모드 */
  textWrapMode: TextWrapMode;
  /** object-fit 프리셋 */
  objectFit: ImageObjectFit;
  /** 원본 이미지 너비 (mm) */
  originalWidth?: number;
  /** 원본 이미지 높이 (mm) */
  originalHeight?: number;
  /** 좌우 반전 여부 */
  flipX?: boolean;
  /** 상하 반전 여부 */
  flipY?: boolean;
  /** 이미지 콘텐츠 개별 회전 각도 (도) */
  rotation?: number;
  /** 그레이스케일/1비트 이미지 별색 착색 스와치 키 (omit-when-undefined) */
  colorizeColor?: string;
  /** 별색 착색 Tint 농도 (0–100, 기본 100) */
  colorizeTint?: number;
  /** 별색 착색 오버프린트 지정 (기본 false) */
  colorizeOverprint?: boolean;
  /** 배치 이미지 내장 별색 목록 (omit-when-empty) */
  placedSpotInks?: PlacedSpotInkInfo[];
};

// ─────────────────────────────────────────────────────────────
// 레이아웃 결과 타입
// ─────────────────────────────────────────────────────────────

/** 이미지 레이아웃 결과 */
export type ImageLayoutResult = {
  /** 크롭/표시 영역 (mm) */
  cropRectMm: AbsRect;
  /** 디스플레이 영역 (mm) */
  displayRectMm: AbsRect;
};

/** 프레임 레이아웃 결과 */
export type FrameLayoutResult = {
  /** 프레임 절대 사각형 */
  absRect: AbsRect;
  /** 자식 레이아웃 결과 (재귀) */
  children: LayoutResult[];
};

/** 테이블 레이아웃 결과 */
export type TableLayoutResult = {
  /** 그리드 해석 결과 */
  gridResolution: GridResolution;
};

/** 문단 레이아웃 결과 */
export type TextFrameLayoutResult = {
  /** 컬럼별 줄 데이터 */
  columnContents: TextLineData[][];
  /** 오버플로우 문자 수 */
  overflow: number;
  /** 컬럼 너비 배열 (mm) */
  columnWidths: number[];
  /** 컬럼 간격 배열 (mm) */
  gaps: number[];
  /** 줄 높이 (mm) */
  lineHeight: number;
};

/** 모든 레이아웃 결과의 유니언 */
export type LayoutResult =
  | FrameLayoutResult
  | ImageLayoutResult
  | TableLayoutResult
  | TextFrameLayoutResult;

// ─────────────────────────────────────────────────────────────
// Dirty Guard — 개별 setter로 pending 변경이 있을 때 extractData/printPostData 조회를 차단
// ─────────────────────────────────────────────────────────────

/**
 * 엔진에 커밋되지 않은 개별 setter 변경이 있을 때 발생하는 에러.
 *
 * 개별 프로퍼티 setter(`left`, `width`, `paddingTop` 등)는 `_dirty` 플래그를 true로 설정하고
 * 즉시 렌더링/재계산을 수행하지 않는다. `layout()` 호출 시점에 모든 dirty 변경이
 * 원자적으로 반영된 후 `_dirty`가 false로 해제된다.
 *
 * dirty 상태에서 `extractData` / `printPostData` 조회 시 이 에러가 발생하여
 * 부분 갱신된 데이터가 외부로 전파되는 것을 차단한다.
 *
 * ## 계약 (명시적 스냅샷 경계)
 *
 * `extractData` / `printPostData`는 **순수 읽기**로 유지된다 — 읽기가 레이아웃을
 * 유발하지 않으며, dirty를 자가 치유(layout() 자동 호출)하지 않는다. 이유:
 *
 * 1. **편집 파이프라인 순서 보호**: 편집 중 단락의 dirty는 rAF 디바운스 커밋
 *    (커밋 → 이벤트 발행, PERFORMANCE.md §4.1)이 소유한다. 읽기가 자가 치유하면
 *    `caretHint`(prefix 캐시 용)를 조기 소비시켜 커밋 순서 계약을 깬다.
 * 2. **O(1) 읽기 유지**: `printPostData`는 전체 트리를 재귀 순회하므로 이 안에서
 *    `PageEngine.layout()`(전체 트리 재구축)이 유발되면 읽기 비용이 O(N)으로
 *    폭증하고, 순회 중 자식 엔진 배열이 교체되는 재진입 결과가 섞일 수 있다.
 * 3. **타입별 커밋 의미 차이**: Frame/Image는 `layout()`, TextFrame는 `layoutText()`,
 *    Table은 `layout()` + `buildCellFrameEngines()` — 단일 "자가 치유" 루틴이
 *    의미 없는 커밋을 수행할 수 있다.
 *
 * 따라서 일관 스냅샷이 필요한 소비자(저장/내보내기/print)는 **자체 flush를 먼저
 * 수행**: 편집 세션 활성 중이 아니면 `PageEngine.ensureCommitted()`를 호출하거나
 * 직렬 `layout()` 패스를 통과시킨 후 읽는다. 커밋 후 이벤트가 발행되는 정상 편집
 * 흐름에서는 이 에러가 관찰되지 않는다. 이 에러가 보인다면 **순서 어긋남(버그) 신호**다.
 *
 * `engine.hasPendingChanges`로 읽기 전 이 에러 가능 여부를 선제 판정할 수 있다.
 * 타입 판별: `e instanceof Error && e.name === 'DirtyPendingError'`.
 *
 * @example
 * ```ts
 * // 소비자(스냅샷 경계)의 올바른 패턴 — flush-then-read
 * if (docEngine.dirty) docEngine.ensureCommitted();
 * const snapshot = docEngine.printPostData;
 *
 * frameEngine.left = 100;       // _dirty = true
 * frameEngine.width = 50;       // _dirty = true
 * frameEngine.extractData;      // ❌ throws DirtyPendingError (순서 어긋남 신호)
 * frameEngine.layout(ctx, ...); // 커밋 — _dirty = false
 * frameEngine.extractData;      // ✅ 정상
 * ```
 *
 * @param engineName - 엔진 클래스명 (예: "FrameEngine")
 * @returns 발생시킬 `DirtyPendingError` 인스턴스 (name = "DirtyPendingError")
 */
export class DirtyPendingError extends Error {
  constructor(engineName: string) {
    super(
      `${engineName} has pending changes from individual setters. ` +
      `This is a read path and does not auto-commit. Flush first: call the ` +
      `document-level PageEngine.ensureCommitted() (outside an active edit ` +
      `session) or the engine's own layout()/layoutText(), then read again. ` +
      `If this fires during a normal edit flow it indicates a commit-ordering bug.`,
    );
    this.name = 'DirtyPendingError';
  }
}

/**
 * @deprecated 구조 기반 에러 판별 대신 `new DirtyPendingError(name)`을 사용하십시오.
 * 하위 호환을 위해 유지 — 반환 인스턴스는 `name === 'DirtyPendingError'`를 갖는다.
 *
 * @param engineName - 엔진 클래스명 (예: "FrameEngine")
 * @returns 발생시킬 `DirtyPendingError` 인스턴스
 */
export const createDirtyError = (engineName: string): Error => {
  return new DirtyPendingError(engineName);
};

/**
 * 고아 엔진(부모 없이 생성된 엔진)에서 `layout()` 호출 시 발생하는 에러.
 *
 * `createOrphan()`으로 부모 없이 생성된 엔진은 `appendChildFrameEngine()` 등으로
 * 부모에 연결하기 전에 `layout()`을 호출하면 이 에러가 발생한다.
 *
 * @param engineName - 엔진 클래스명
 * @param attachMethod - 부모에 연결하기 위해 호출해야 할 메서드명
 * @returns 발생시킬 Error 인스턴스
 */
export const createNoParentError = (engineName: string, attachMethod: string): Error => {
  return new Error(
    `${engineName} has no parent. Call ${attachMethod}() to attach to a parent before layout().`,
  );
};

// ─────────────────────────────────────────────────────────────
// 로컬에서 import한 타입을 엔진 파일들이 ./types에서 import할 수 있도록 재내보내기.
export type {
  TextWrapParts,
  TextWrapMode,
  TextFrameWrapMode,
  ImageObjectFit,
  Font,
  CMYKColorSet,
  CMYKColor,
  BaseColorSwatch,
  TintColorSwatch,
  MixedInkColorSwatch,
  PrintColorSpec,
  PrintColorSpecOptions,
  InkManagerConfig,
  PlacedSpotInkInfo,
  ParagraphStyle,
  TextStyle,
  InheritStyle,
  TextLineData,
  PrintPostData,
  PrintPostDataChar,
  PrintPostDataRect,
  PrintPostBorderEdge,
  PrintPostDiagonal,
  ResolvedCornerRadii,
  TableCellData,
  TableRowData,
} from "@/types";

export type { GridResolution } from "./table-grid-resolver";

// ── Flip Layout Types ──

export type FlipAxis = 'horizontal' | 'vertical' | 'both';

export type FlipLayoutOptions = {
  axis: FlipAxis;
  targetId?: string;
};

export type FrameMetricsById = Map<string, { absWidth: number; absHeight: number }>;

// ─────────────────────────────────────────────────────────────
// Children Data 동기화 헬퍼 — reparent/append/remove 시 _childrenData 갱신
// ─────────────────────────────────────────────────────────────

/**
 * `FrameData.children`에서 특정 ID를 가진 프레임 데이터를 재귀 탐색하여 제거한다.
 *
 * @param children - 탐색 대상 자식 데이터 (FrameData[] 또는 단일 컨텐츠)
 * @param frameId - 제거할 프레임의 ID
 * @returns [제거된 FrameData | null, 갱신된 children]
 */
export const removeFrameDataFromChildren = (
  children: FrameData[] | TextFrameData | ImageData | TableData | TextData | undefined,
  frameId: string,
): [FrameData | null, FrameData[] | TextFrameData | ImageData | TableData | TextData | undefined] => {
  if (!children || !Array.isArray(children)) return [null, children];
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.type === 'frame' && child.id === frameId) {
      const removed = child;
      const remaining = children.filter((_, idx) => idx !== i);
      return [removed, remaining];
    }
    if (child.type === 'frame' && child.children && Array.isArray(child.children)) {
      const [removed, updatedSubChildren] = removeFrameDataFromChildren(child.children, frameId);
      if (removed) {
        const updated = [...children];
        updated[i] = { ...child, children: updatedSubChildren };
        return [removed, updated];
      }
    }
  }
  return [null, children];
};