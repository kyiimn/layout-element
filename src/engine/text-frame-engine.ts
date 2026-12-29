import {
  measureFootnoteWithEngine,
  solveColumnWithFootnotes,
  solveSpanningFootnotes,
  warnUnresolvedNoteNumber,
  type BodyLineMetrics,
  type FootnoteAreaResult,
  type FootnoteCarryOver,
  type MeasuredFootnote,
} from "./footnote-layout";
import type { ResolvedNoteNumber } from "./note-numbering";
import { substituteNoteReferences } from "./note-numbering";
import { areStructuredValuesEqual, resolveFootnoteEffectiveStylesFromBase } from "./style-resolver";
import {
  DEFAULT_ENDNOTE_OPTIONS,
  type EndnoteOptions,
  type FootnoteOptions,
  type NoteItemData,
} from "@/types/layout/note.type";

export type TextFrameFootnoteContext = {
  footnotesById: ReadonlyMap<string, NoteItemData>;
  noteNumbers: ReadonlyMap<string, ResolvedNoteNumber>;
  endnoteNumbers?: ReadonlyMap<string, ResolvedNoteNumber>;
  options: FootnoteOptions;
  endnoteOptions?: EndnoteOptions;
  /**
   * 노트 본문 기록 세대. `footnotesById`를 라이브 맵으로 공유하는 경로에서 본문이
   * 바뀐 사실을 O(1)로 비교하기 위한 값이다 — 맵 항목 동일성 비교만으로는 공유 맵
   * 변이가 드러나지 않아 drawList 캐시가 stale 히트한다.
   */
  bodyRevision?: number;
  carryOverIn?: FootnoteCarryOver;
  /**
   * 밴드 solve를 억제하고 참조 마커 뷰만 적용한다 — 표 스토리 조각 셀이 소비한다(WU-F1).
   * 조각 프레임의 각주는 프레임 하단 스트림(`TableEngine.tableFootnoteArea`)이
   * 단일 소유하며, 셀 밴드가 존재하지 않는다(InDesign 네이티브 정합 — ENGINE.md §29).
   */
  suppressFootnoteArea?: boolean;
  /**
   * 같은 스토리 체인의 직전 프레임 엔진. StoryEngine이 체인 순서로 배치하므로
   * 이 프레임 배치 시점에는 직전 프레임의 각주 결과(분할 이월분)가 확정되어 있다.
   */
  carryFrom?: TextFrameEngine;
};

/**
 * Node.js 호환 문단 레이아웃/텍스트 래핑 엔진.
 *
 * 기존 `TextLayoutEngine`에서 DOM 의존성을 제거한 순수 계산 버전.
 * - `LayoutTextFrameElement` 참조 대신 `TextFrameEngineData` 순수 데이터
 * - `FontLoader.getInstance()` 대신 주입된 `FontLoaderEngine`
 * - `getTextWrapSizeMm()` 대신 `./overlap-engine`의 `computeTextWrapSizeMm()`
 * - `GridCalculator.ppm` 대신 `EngineResources.ppm`
 *
 * @file src/engine/text-frame-engine.ts
 */

import {
  DEFAULT_FONT_SIZE,
  DEFAULT_FONT_STYLE,
  DEFAULT_FONT_WEIGHT,
  DEFAULT_FIRST_LINE_INDENT,
  DEFAULT_HANGING_PUNCTUATION,
  DEFAULT_LEFT_INDENT,
  DEFAULT_LETTER_SPACING,
  DEFAULT_LINE_GAP,
  DEFAULT_LINE_GAP_MODE,
  DEFAULT_RIGHT_INDENT,
  DEFAULT_SPACE_AFTER,
  DEFAULT_SPACE_BEFORE,
  DEFAULT_SPACE_RATIO,
  DEFAULT_TEXT_ALIGN,
  DEFAULT_VERTICAL_ALIGN,
  DEFAULT_WIDTH_RATIO,
  DEFAULT_WORD_WRAP,
  DEFAULT_UNDERLINE,
  DEFAULT_BREAKLINE,
  DEFAULT_OUTLINE,
  DEFAULT_UNDERLINE_COLOR,
  DEFAULT_BREAKLINE_COLOR,
  DEFAULT_OUTLINE_COLOR,
  DECORATION_MIN_THICKNESS_MM,
  DECORATION_THICKNESS_RATIO,
  isLineEndForbidden,
  isLineStartForbidden,
  isWordChar,
  isAlnumCode,
  TEXT_INLINE_STYLE_FIELDS,
  RIGHT_INDENT_TAB_CHAR,
  NORMAL_TAB_CHAR,
  INLINE_MARKER_SENTINEL,
  NOTE_REFERENCE_SIZE_RATIO,
  NOTE_REFERENCE_BASELINE_RATIO,
  DEFAULT_LIST_INDENT_MM,
  DEFAULT_LIST_GAP_MM,
  DEFAULT_LIST_MARKER_ALIGN,
  MISSING_GLYPH_HIGHLIGHT_COLOR,
} from "@/constants";
import {
  areListCounterSeedMapsEqual,
  cloneListCounterState,
  computeBlockListMarkersWithState,
  type ListCounterState,
  type ResolvedBlockListMarker,
} from "./list-numbering";
import { computeLineHeightMm, resolveLineGap } from "./line-height";
import { resolveContentVariables, canonicalizeVariableRuns } from "./master-resolver";
import { dataRecordsEqual } from "./data-merge";
import { valueEqual } from "@/utils/value-equal";
import {
  hasAtomicTokenFields,
  InheritStyle,
  NamedStyleDefinition,
  PageVariableContext,
  ParagraphBlockStyle,
  TextInlineData,
  TextInlineStyle,
  ParagraphStyle,
  TextStyle,
  TextPartData,
  TextLineData,
  TextListMarkerData,
  TextDecorationRect,
  TextVariableKind,
  TextVariableRect,
  TextMarkerRect,
  TextCrossReferenceRect,
  TextWrapParts,
  TextFrameData,
  TextFrameColumnRule,
  FrameBorderStyle,
  PrintPostData,
  ResolvedCornerRadii,
  MissingGlyphInfo,
} from "@/types";
import {
  resolveBlockParagraphStyle,
  resolveBlockTextStylePatch,
  resolveRunCharacterStyle,
  normalizeParagraphBlocks,
  isParagraphBlockStyleEmpty,
  lineSpaceAfterMm,
  intersectCommonParagraphStyle,
} from "./style-resolver";
import type { FrameEngine } from "./frame-engine";
import type { AbsTransform } from "./affine-transform";
import { transformShallowEqual } from "./affine-transform";
import {
  AbsRect,
  CursorLineRange,
  CursorPlacement,
  CursorPosition,
  EngineResources,
  MmRect,
  mmRectFromOriginSize,
  TextFrameWrapMode,
  createDirtyError,
  createNoParentError,
} from "./types";
import { _LRU } from "./lru-engine";
import { inlineStyleEqual, countTrailingSpaces, computeStripRange, firstDefinedBoolean, firstFinite, firstNonEmpty, styleShallowEqual } from "./paragraph-text-utils";
import { applyHangingPass, hangingConfig, computeHangExtents, isLastPartAtColumnRightEdge } from "./paragraph-hanging";
import { buildTextFramePrintPostData, sliceInlineContent } from "./paragraph-print";
import { buildTextFrameDrawList, type TextFrameDrawList } from "./paragraph-canvas";
import { _TEXT_DIGEST_BY_REF, _PLAIN_TEXT_BY_REF, _PARSED_CONTENTS_BY_REF, textContentSegs, computePrefixHashKey, overlayKeysFor } from "./paragraph-hash";
import { computeFreeRegions, detectTextWrapWithCache, overlayHashKey, isRelativeTranslationOnly, FreeRegion } from "./paragraph-overlap";
import {
  computeCornerLineInsetsMm,
  hasNonZeroCornerRadius,
  toCornerRadiusHashKey,
  type FramePaddingMm,
} from "./corner-radius";
import { computeEllipseLineInsetsMm, toEllipseOverlayHashKey } from "./ellipse-geometry";

// 순수 헬퍼 재-export — 기존 소비처 import 경로(`@/engine/text-frame-engine`) 호환 유지
export { firstNonEmpty, inlineStyleEqual, countTrailingSpaces, computeStripRange };
export { _LRU };
export { buildTextFramePrintPostData, sliceInlineContent };

/**
 * effective 스타일 병합 시 lineGap의 "주입/상속 생략"을 판정하기 위한
 * 기본값 없는 스타일. `DEFAULT_PARAGRAPH_STYLE`은 lineGap 기본값(1.25)을
 * 포함하므로 병합 후 resolveLineGap이 생략을 감지할 수 없다 — 이 스키마로
 * 병합 후 모드별 기본값을 단일 소스(resolveLineGap)로 보정한다.
 * @throws 없음
 */
/**
 * 미등록 글리프 판정에서 제외하는 비가시 문자 — 제어(Cc)·서식(Cf: ZWJ/ZWNJ 등)·
 * 이형 선택자(VS1~16). 폰트가 cmap에 두지 않는 게 정상이라 누락으로 보고하지 않는다.
 */
const NON_VISIBLE_CHAR_PATTERN = /^[\p{Cc}\p{Cf}\uFE00-\uFE0F]$/u;

const DEFAULT_PARAGRAPH_STYLE_NO_LINE_GAP: ParagraphStyle = {
  lineGap: undefined as unknown as number,
  lineGapMode: DEFAULT_LINE_GAP_MODE,
  verticalAlign: DEFAULT_VERTICAL_ALIGN,
  textAlign: DEFAULT_TEXT_ALIGN,
  hangingPunctuation: DEFAULT_HANGING_PUNCTUATION,
  wordWrap: DEFAULT_WORD_WRAP,
  spaceBefore: DEFAULT_SPACE_BEFORE,
  spaceAfter: DEFAULT_SPACE_AFTER,
  leftIndent: DEFAULT_LEFT_INDENT,
  rightIndent: DEFAULT_RIGHT_INDENT,
  firstLineIndent: DEFAULT_FIRST_LINE_INDENT,
};

const DEFAULT_TEXT_STYLE: Required<TextStyle> = {
  color: '',
  fontFamily: '',
  fontWeight: DEFAULT_FONT_WEIGHT,
  fontStyle: DEFAULT_FONT_STYLE,
  fontSize: DEFAULT_FONT_SIZE,
  letterSpacing: DEFAULT_LETTER_SPACING,
  widthRatio: DEFAULT_WIDTH_RATIO,
  spaceRatio: DEFAULT_SPACE_RATIO,
  underline: DEFAULT_UNDERLINE,
  breakline: DEFAULT_BREAKLINE,
  outline: DEFAULT_OUTLINE,
  underlineColor: DEFAULT_UNDERLINE_COLOR,
  breaklineColor: DEFAULT_BREAKLINE_COLOR,
  outlineColor: DEFAULT_OUTLINE_COLOR,
  colorTint: 100,
  colorOverprint: undefined as unknown as boolean,
  underlineColorTint: undefined as unknown as number,
  underlineColorOverprint: undefined as unknown as boolean,
  breaklineColorTint: undefined as unknown as number,
  breaklineColorOverprint: undefined as unknown as boolean,
  outlineColorTint: undefined as unknown as number,
  outlineColorOverprint: undefined as unknown as boolean,
};

export type ColumnRuleLocalSegment = {
  x: number;
  y1: number;
  y2: number;
  width: number;
  color: string;
  style: FrameBorderStyle;
  tint?: number;
  overprint?: boolean;
};

export const normalizeColumnRule = (rule: TextFrameColumnRule | undefined): TextFrameColumnRule | undefined => {
  if (!rule || !Number.isFinite(rule.width) || rule.width <= 0 || !rule.color) return undefined;
  const insetTop = rule.insetTop !== undefined && Number.isFinite(rule.insetTop) && rule.insetTop > 0
    ? rule.insetTop
    : undefined;
  const insetBottom = rule.insetBottom !== undefined && Number.isFinite(rule.insetBottom) && rule.insetBottom > 0
    ? rule.insetBottom
    : undefined;
  const tint =
    typeof rule.tint === "number" && Number.isFinite(rule.tint)
      ? Math.max(0, Math.min(100, rule.tint))
      : undefined;
  return {
    width: rule.width,
    color: rule.color,
    ...(rule.style !== undefined && rule.style !== 'solid' ? { style: rule.style } : {}),
    ...(insetTop !== undefined ? { insetTop } : {}),
    ...(insetBottom !== undefined ? { insetBottom } : {}),
    ...(tint !== undefined && tint !== 100 ? { tint } : {}),
    ...(typeof rule.overprint === 'boolean' ? { overprint: rule.overprint } : {}),
  };
};

export const columnRulesEqual = (
  a: TextFrameColumnRule | undefined,
  b: TextFrameColumnRule | undefined,
): boolean => {
  const na = normalizeColumnRule(a);
  const nb = normalizeColumnRule(b);
  if (na === nb) return true;
  if (!na || !nb) return false;
  return (
    na.width === nb.width &&
    na.color === nb.color &&
    na.style === nb.style &&
    na.insetTop === nb.insetTop &&
    na.insetBottom === nb.insetBottom &&
    na.tint === nb.tint &&
    na.overprint === nb.overprint
  );
};

/** 엔진 생성 옵션. */
export type TextFrameEngineData = {
  id?: string;
  zIndex?: number;
  content: string | (string | TextInlineData)[];
  column: number | number[];
  gap: number | number[];
  /**
   * 적용된 명명 스타일 이름 (참조). `DocumentData.styles` 레지스트리에서
   * 해석된다. omit-when-undefined — `[스타일없음]`이면 키가 없다.
   * 엔진은 값 해석을 하지 않고 참조만 보존한다 (해석은 FrameEngine의 fold).
   */
  styleName?: string;
  /** `\n` 문단 블록별 스타일·오버라이드 배열. omit-when-empty */
  paragraphs?: ParagraphBlockStyle[];
  /** 문서 명명 스타일 레지스트리 (`DocumentData.styles`). 블록·런 스타일 해석용 */
  styles?: readonly NamedStyleDefinition[];
  /** 다단 구분선 설정 (omit-when-undefined) */
  columnRule?: TextFrameColumnRule;
  /**
   * 다른 프레임이 이 문단을 오버랩 회피 대상으로 볼지 여부.
   * 미지정이면 기존 주입값을 유지한다(초기 기본 `'bounding-box'`).
   */
  textWrapMode?: TextFrameWrapMode;
  paragraphStyle: ParagraphStyle;
  textStyle: TextStyle;
  inheritStyle: InheritStyle;
  overlayEngines: FrameEngine[];
  parentAbsRect: AbsRect;
  /**
   * 소유 프레임의 S(지면 절대)→P 아핀 변환 (docs/ENGINE.md § 13.2).
   *
   * 문단의 모든 소비 좌표(parentAbsRect, char rect, 라인 rect)는 지면 절대이므로
   * 소유 프레임의 **승격된** absTransformS가 주입된다 — 프레임-로컬 absTransform을
   * 절대 좌표에 적용하면 조상 병진이 이중 적용된다 (리스크 #2 계열).
   * `undefined` = 조상에 회전 없음 — 경계 API는 항등으로 수렴 (byte-identical).
   */
  absTransform?: AbsTransform;
  resources: EngineResources;
  parentFrame?: FrameEngine;
}

/**
 * 텍스트 래핑과 다중 컬럼 렌더링을 수행하는 엔진.
 *
 * `TextFrameEngineData`를 받아 텍스트를 래핑하여 `TextLineData[][]`(컬럼별 줄 데이터)로 변환한다.
 * 정적 팩토리 메서드 `create()`로만 인스턴스를 생성한다.
 *
 * 주요 기능:
 * - 텍스트 래핑 (`layoutStructure()` + `layoutText()`): 문자 단위로 줄바꿈 처리
 * - 오버랩 회피: 이미지 등 다른 요소와 겹치는 영역 계산
 * - 스타일 적용: `genLineStyle()`, `genPartStyle()`, `genCharStyle()`으로 CSS 스타일 생성
 * - 엔진 쿼리 API: `getCharRect()`, `getOffsetFromPoint()`, `getCursorPlacement()`
 *
 * 렌더링 파이프라인:
 * 1. `_initLayoutMetrics()` - fontSize, lineGap, lineHeight 초기화
 * 2. `layoutStructure()` - 컬럼 폭/ppm 계산, `layoutText()` - 텍스트 래핑 수행
 */
export class TextFrameEngine {
  private _id: string | undefined;
  private _zIndex: number | undefined;
  private _columnWidths: number[] = [];
  private _inheritStyle: InheritStyle = undefined!;

  private _textContent: string | (string | TextInlineData)[] = "";
  private _rawTextContent: string | (string | TextInlineData)[] = "";
  private _variableContext: PageVariableContext | undefined = undefined;
  private _hasVariableRects: boolean = false;
  private _footnoteContext: TextFrameFootnoteContext | undefined;
  private _footnoteAreaResults: FootnoteAreaResult[] = [];
  /** 각 컬럼의 본문 높이 한계(mm). null이면 제한 없음(기존 동작). 각주 영역이 본문 하단을 점유할 때 배치 패스에 반영된다. */
  private _columnBodyHeightMm: number[] | null = null;
  /** 미등록 글리프 판정 캐시 — `${char}|${fontName}` → `charToGlyphIndex(char) === 0`. */
  private _missingGlyphDetectCache: Map<string, boolean> = new Map();
  /** 미등록 글리프 목록 lazy 캐시 — `missingGlyphs` getter가 산출, 배치 무효화 시 소거. */
  private _missingGlyphsCache: MissingGlyphInfo[] | null = null;

  private _textStyle: TextStyle = {};
  private _paragraphStyle: ParagraphStyle = {};

  private _columnContents: TextLineData[][] = [];
  /** `\n`으로 분리된 라인 원본. 각 라인은 인라인 런 배열이다. */
  private _contents: TextInlineData[][] = [];
  private _gaps: number[] = [];
  private _overflow: number = 0;

  /**
   * 컬럼별 누적 왼쪽 오프셋 (mm). `_columnLeftOffsets[i]` = widths[0..i-1] 합 + gaps[0..i-1] 합.
   * `_layoutColumnsPass` 시작 시 1회 계산, `_createLineWithParts`/`getCharRect`/`getOffsetFromPoint`
   * 에서 O(1) 조회한다. 렌더 전 조회를 위해 `columnLeftOffset()`가 lazy 초기화한다.
   */
  private _columnLeftOffsets: number[] = [];

  /**
   * 컬럼 idx의 왼쪽 오프셋 (mm)을 반환한다.
   *
   * `_columnLeftOffsets`는 `_layoutColumnsPass`가 채우므로 렌더 전에는 비어 있다 —
   * 이때는 원본 공식으로 직접 계산한다. 단일 소스 보장을 위해 두 경로 모두
   * 동일한 prefix sum 공식을 사용한다.
   *
   * @param idx - 컬럼 인덱스
   * @returns 컬럼 왼쪽 오프셋 (mm). idx가 범위 밖이면 0
   *
   * @example
   * ```ts
   * // widths [57.7, 57.7, 57.7], gaps [5, 5]
   * columnLeftOffset(0); // → 0
   * columnLeftOffset(1); // → 62.7 (57.7 + 5)
   * columnLeftOffset(2); // → 125.3 (57.7×2 + 5×2)
   * ```
   */
  private columnLeftOffset(idx: number): number {
    if (idx >= 0 && idx < this._columnLeftOffsets.length) {
      return this._columnLeftOffsets[idx] ?? 0;
    }
    let sum = 0;
    for (let i = 0; i < idx && i < this._columnWidths.length; i++) {
      sum += this._columnWidths[i] ?? 0;
      if (i < this._gaps.length) sum += this._gaps[i] ?? 0;
    }
    return sum;
  }

  private _previousLineCount: number = -1;
  private _previousOverflow: number = -1;

  /**
   * 스레딩: 배치 시작 지점 (평문 오프셋, `\n` 포함).
   * 문서 스레드의 이전 프레임이 소비한 길이 — 0이면 기존 경로와 byte-identical.
   * `textContent` 세터와 무관하게 `_layoutColumnsPass` 시작점으로 쓰인다.
   */
  private _contentFrom: number = 0;

  /**
   * 스레딩 경계 교정 clamp: 이 프레임 배치의 배타적 상한(story plain 오프셋).
   * -1 = 제한 없음. `updateThreadContext`가 설정하고 배치 패스(charLoop)가
   * 소비한다 — 금칙 밀어내기를 출력 변이가 아닌 배치 입력으로 인코딩한다.
   */
  private _tailClampFrom: number = -1;


  /**
   * 스레딩 overset cut 위치 (P2): 마지막 컬럼의 첫 overflow 글자 다음 plain
   * 오프셋. `_layoutColumnsPass`가 기록하고 `_captureThreadTail`이 소비한다 —
   * 잔여 글자를 배치 패스에서 전부 방문하는 대신 tail 이후의 non-newline
   * 잔여를 해석적으로 산출한다. -1 = cut 없음 (비-스레드·clamp 재배치 경로).
   */
  private _oversetCutFrom: number = -1;

  /**
   * 스레딩: 마지막 `layoutText()`가 배치하지 못한 tail (평문 오프셋, `\n` 포함).
   * -1 = tail 없음(전체 배치) 또는 아직 배치 전. `overflowContent` 게터의 근거.
   */
  private _overflowContentFrom: number = -1;

  /** 스레딩: 이 문단이 문서 스레드에 등록된 프레임인지 여부. `updateThreadContext()`에서 설정. */
  private _isThreadtextFrame: boolean = false;

  /**
   * 스레딩: 이 프레임이 체인의 마지막(또는 story 소진 지점) 프레임인지.
   * 중간 프레임의 overflow는 다음 프레임으로 흘러 소비되므로 오류가 아니다 —
   * 빨간 테두리/render-error는 tail에서만 의미가 있다.
   * 기본값 `true` (비-스레드 프레임의 overflow는 항상 오류).
   */
  private _threadTail: boolean = true;

  /**
   * `preserveRenderShapeAcrossReset()`가 예약한 렌더 형태 보존 요청 (1회성).
   * `resetIncrementalState()`가 소비 후 null로 돌아간다.
   */
  private _renderShapePreserved: { lineCount: number; overflow: number } | null = null;

  /**
   * `textContent` 직렬화 다이제스트 캐시 (R-T1 해시 비용 제거).
   *
   * 배치 입력 해시(`_computeLayoutInputHash`)는 매번 `textContent` 전체를
   * 해시 문자열로 조립해왔다 — 키스트로크마다 O(N) 직렬화 비용이 캐시 히트
   * 경로에도 지불되고, 스레드 체인 재배치(DOM render의 layoutText 재호출
   * 포함)에서 프레임당 F×O(N)으로 증폭됐다.
   *
   * 참조 단위 캐싱: 내용 변경은 항상 새 참조로 주입된다(textContent 세터는
   * 대입만 하고, 편집 파이프라인은 `plainToInline`/문자열 연결로 새 객체를
   * 만든다). 참조가 불변이면 직렬화 결과도 불변이므로 **객체 참조당 1회만
   * 직렬화**한다. 캐시는 정적 WeakMap — 스레드 체인의 모든 프레임이 동일
   * 스토리 참조를 소유하므로 head가 직렬화하면 나머지 프레임은 O(1) 조회다
   * (F×O(N) → O(N)). 수명은 참조에 귀속되어 GC 안전.
   *
   * 불변 계약: 주입된 배열을 소비자가 in-place 변이하는 것은 금지다
   * (변이 시 다이제스트가 stale해진다). 현재 코드베이스는 항상 새 배열을
   * 주입한다 (grep: textContent in-place 변이 없음).
   *
   * 핫 경로 O(1): `_lastDigestKey`/`_lastDigest`에 마지막 조회를 저장해
   * 동일 참조 반복 조회(레이아웃 캐시 히트, StoryEngine 스킵 판정)는
   * 인스턴스 필드 2비교로 끝난다.
   */
  private static get _TEXT_DIGEST_BY_REF() { return _TEXT_DIGEST_BY_REF; }

  /**
   * plainText 플래트닝 결과 공유 캐시 (참조 단위). 스레드 체인의 전 프레임이
   * 동일 스토리 참조를 소유하므로 체인당 1회만 O(N) 플래트닝한다 — 프레임별
   * 인스턴스 캐시는 textContent setter마다 무효화되어 체인에서 F×O(N)으로
   * 증폭됐다. 문자열 textContent는 내용 자체가 plainText이므로 캐시 불필요.
   */
  private static get _PLAIN_TEXT_BY_REF() { return _PLAIN_TEXT_BY_REF; }

  /**
   * `_parseContents` 결과(라인 × 런 블록) 공유 캐시 (참조 단위). 파싱 결과는
   * 소스 참조만으로 결정되고, 파서가 런을 **새 객체로 생성**하므로(소스 불변)
   * 체인 엔진 간 배열 공유가 안전하다 — 기존 인스턴스 캐시(`_parsedContentsCache`)
   * 도 동일한 참조 동등성 전제로 동작한다.
   */
  private static get _PARSED_CONTENTS_BY_REF() { return _PARSED_CONTENTS_BY_REF; }

  private _lastDigestKey: unknown = undefined;
  private _lastDigestStyles: readonly NamedStyleDefinition[] | undefined = undefined;
  private _lastDigestParagraphs: readonly ParagraphBlockStyle[] | undefined = undefined;
  private _lastDigest: string | undefined = undefined;
  private _paragraphs: ParagraphBlockStyle[] | undefined = undefined;
  private _namedStyles: readonly NamedStyleDefinition[] | undefined = undefined;
  private _blockEffectivePsCache: (ParagraphStyle | undefined)[] = [];
  private _resolvedListMarkersCache: (ResolvedBlockListMarker | undefined)[] | null = null;
  private _externalListSeeds: Map<string, ListCounterState> | null = null;
  private _finalNamedListStates: Map<string, ListCounterState> = new Map();
  private _blockListGeometryCache: Map<number, {
    text: string;
    width: number;
    charWidths: number[];
    style: TextInlineStyle;
    indentUnitMm: number;
    gapMm: number;
    slotWidthMm: number;
    listBaseIndentMm: number;
    markerReserveMm: number;
    markerAlign: 'left' | 'center' | 'right';
    isCenterOrRight: boolean;
  } | null> = new Map();
  private _blockRanges: readonly { blockIndex: number; start: number; end: number }[] | null = null;

  /** 성능 캐시: 문자별 외부 span 스타일. 키 `${char}|${widthRatio}|${letterSpacing}|${spaceRatio}|${fontSize}`. LRU (5000). */
  private _charOuterStyleCache: _LRU<string, Partial<CSSStyleDeclaration>> = new _LRU(5000);
  /** 성능 캐시: 내부 span 스타일. 장평 변경 시 갱신. */
  private _charInnerStyle: Partial<CSSStyleDeclaration> = {};
  private _charInnerStyleKey: string = "";
  /** 성능 캐시: 문자 폭(mm). 키 `${char}|${fontName}|${fontSize}`. LRU (5000). */
  private _charWidthCache: _LRU<string, number> = new _LRU(5000);
  /**
   * 2단 글자 폭 캐시: 폰트/크기 조합 → (문자 → 폭 mm).
   * 핫 루프에서 매 글자마다 `${char}|${fontName}|${fontSize}` 키 생성을 제거하기 위해
   * 조합 키는 런/파트당 1회만 생성하고, 글자 조회는 단일 문자 키로 수행.
   */
  private _charWidthByFontCache: Map<string, Map<string, number>> = new Map();

  private _lineHeight: number = 0;

  private _data: TextFrameEngineData;
  private _resources: EngineResources;

  private _textWrapMode: TextFrameWrapMode = "bounding-box";
  private _columnRule: TextFrameColumnRule | undefined = undefined;

  /** 성능 캐시: 오버랩 요소의 mm rect 캐시. 렌더링 사이클마다 한 번 구성 후 재사용한다. */
  private _overlayRectsMm: Map<FrameEngine, MmRect> | null = null;

  /**
   * 라인 경계 walk 캐시 (A-9) — `_cursorLineWalk()`의 결과.
   * `columnContents`는 배치 사이클 사이 불변이므로 walk 결과도 불변이다.
   * 무효화 지점은 `_layoutCache`와 동일하다 (resetIncrementalState /
   * updateThreadContext / 배치 완료 저장 시 함께 갱신).
   */
  private _cursorLineWalkCache: {
    ranges: CursorLineRange[][];
    visibleCount: number;
    maxCursorOffset: number;
    /** 마지막 visible 라인 데이터 (A-7 — `lastVisibleLine`의 파생 소스) */
    lastVisibleLineData: TextLineData | undefined;
    /** overflow 라인 부재 (A-7 — `_captureThreadTail`의 소진 판정 파생) */
    overflowHadNoOverflow: boolean;
    /** tail 산식 visible 카운트 (A-7 — 파트 합계 + endOfBlock마다 +1, `\n` 포함 근사) */
    threadVisibleCount: number;
  } | null = null;

  /** Skeleton 캐시: 입력 매개변수 해시가 동일하면 _layoutTextIntoColumns() 결과를 재사용. */
  private _layoutCache: {
    hash: string;
    columnContents: TextLineData[][];
    overflow: number;
    /** 스레딩 tail 시작 오프셋 (스레드 프레임만 의미 있음) */
    overflowContentFrom: number;
    /** 경계 교정 clamp (스레드 프레임만, -1 = 제한 없음) */
    tailClampFrom: number;
    /**
     * 캐시 적용 시점의 `textContent` 참조 (R-T2 히트 경로 게이트).
     * 동일 참조면 inlineStyles 재매핑(`_refreshInlineStylesOnly`, O(placed))이
     * 무의미 — 배치된 런 스타일이 소스와 이미 일치하므로 생략한다.
     */
    textContentRef?: string | (string | TextInlineData)[];
    /**
     * 캐시 적용 시점의 effective 스타일 객체 참조. effective 게터는 dirty 시
     * 새 병합 객체를 만들므로 참조 상이 = 스타일 실변경 — 재매핑(장식·라인
     * 높이 재계산 포함)을 강제한다. 해시에 없는 무영향 필드(굵기·색상·장식
     * 플래그) 변경을 이 게이트가 흡수한다.
     */
    effTextStyleRef?: TextStyle;
    effParagraphStyleRef?: ParagraphStyle;
    stylesRef?: readonly NamedStyleDefinition[];
    paragraphsRef?: ParagraphBlockStyle[];
  } | null = null;

  /**
   * `_parseContents()` 결과 캐시. `textContent`/`styles`/`paragraphs` 참조가 동일하면 편집(블록/런 분해)을 생략.
   * `data` setter / `textContent` setter에서 무효화.
   */
  private _parsedContentsCache: {
    textContent: string | (string | TextInlineData)[];
    styles?: readonly NamedStyleDefinition[];
    paragraphs?: readonly ParagraphBlockStyle[];
    contents: TextInlineData[][];
  } | null = null;

  /**
   * Prefix 캐시: 캐럿 이전 컬럼들의 배치 결과를 재사용. 연속 타이핑 시 재배치 비용을
   * 캐럿 이후 길이에 비례하도록 단축. `textContent` setter에서 무효화하지 않음 —
   * 해시가 정확성을 보장. `data` setter에서만 무효화.
   */
  private _prefixCache: {
    caretOffset: number;
    hash: string;
    columnContents: TextLineData[][];
    startColumnIdx: number;
    startBlockIdx: number;
    startRunIdx: number;
    startCharIdx: number;
  } | null = null;

  /** `_layoutCache` 존재 여부 (외부 스킵 판정용). */
  get hasLayoutCache(): boolean { return this._layoutCache !== null; }

  /**
   * canvas 드로잉 명령 목록 캐시 — runStyleRef 설계(§3.2)라 레이아웃 해시만으로
   * 히트 판정해도 stale 페인트가 없다 (폰트/색상은 페인트 시점 해석). 무효화
   * 지점은 `_layoutCache`와 동일하다.
   */
  private _drawListCache: {
    hash: string;
    drawList: TextFrameDrawList;
  } | null = null;

  /**
   * 이 문단의 canvas 드로잉 명령 목록 (mm 단위 단일 소스).
   *
   * `_computeLayoutInputHash` 게이트 캐시 — 해시 불변이면 O(1) 재사용, 변화 시
   * `buildTextFrameDrawList`로 재구성한다 (printPostData와 동일 워크).
   * 명령은 runStyleRef만 보유하므로 굵기/색상 주입(해시 무영향)에서도 페인트가
   * 항상 현재 스타일을 반영한다.
   *
   * @returns 드로잉 명령 목록
   * @throws DirtyPendingError 개별 setter 미커밋 변경이 있으면
   */
  get drawList(): TextFrameDrawList {
    if (this._dirty) throw createDirtyError('TextFrameEngine');
    const hash = this._computeLayoutInputHash();
    const cached = this._drawListCache;
    if (cached !== null && cached.hash === hash) {
      return cached.drawList;
    }
    // ⑧ 레버 2 — 이전 drawList를 라인 재사용 소스로 전달한다 (lineSpans +
    // lineEquals로 내용 불변 라인의 명령 객체 공유 — 재래핑 프레임의 라인
    // 불변율 실측 99.2% — 명령 객체 신규 할당의 대부분 제거).
    const drawList = buildTextFrameDrawList(this, cached?.drawList ?? null);
    this._drawListCache = { hash, drawList };
    return drawList;
  }

  /**
   * 개별 setter(textContent 등)로 인한 미커밋 변경 존재 여부.
   * 동기 이벤트 구독자가 extractData를 읽기 전에 커밋(render/layoutText)이
   * 선행했는지 판정하는 용도로만 사용한다.
   *
   * @returns `_dirty`가 true면 true
   * @throws 없음
   * @example
   * ```ts
   * engine.textContent = "변경";     // _dirty = true
   * engine.hasPendingChanges;        // → true
   * engine.layoutText();             // 커밋
   * engine.hasPendingChanges;        // → false
   * ```
   */
  public get hasPendingChanges(): boolean { return this._dirty; }

  /** 성능 캐시: effectiveParagraphStyle. _paragraphStyle/_inheritStyle 변경 시 무효화. */
  private _effectivePsCache: ParagraphStyle | null = null;
  private _effectivePsDirty: boolean = true;
  /** 성능 캐시: effectiveTextStyle. _textStyle/_inheritStyle 변경 시 무효화. */
  private _effectiveTsCache: TextStyle | null = null;
  private _effectiveTsDirty: boolean = true;

  private _dirty: boolean = false;

  private _caretHint: number | undefined = undefined;

  /** 성능 캐시: plainText getter 결과. textContent/data setter에서 무효화. */
  private _plainTextCache: string | null = null;

  /**
   * 소스 런 스타일 인덱스. `_textContent`의 각 아이템을 평문 오프셋 공간(`\n` 포함,
   * textarea/RunMap과 동일)의 연속된 런으로 펼친 배열. 지연 구축, `textContent`/`data`
   * setter에서 무효화. `layoutText()`와 무관 (레이아웃 전에도 조회 가능).
   */
  private _styleRuns: readonly {
    start: number;
    end: number;
    blockIndex: number;
    style: TextInlineStyle | undefined;
    rawStyle: TextInlineStyle | undefined;
    characterStyleName: string | undefined;
  }[] | null = null;

  /**
   * 캐시된 평문 텍스트. `textContent`가 배열(인라인 런)이면 런 content를 이어붙인
   * 평문을 반환하고, 문자열이면 그대로 반환한다. 편집 전용 오프셋 판정(`\n` 스킵,
   * 라인 끝 검사, 커서 매핑)은 반드시 이 getter를 사용해야 한다 — `textContent`는
   * 배열일 수 있어 문자열 인덱싱(`textContent[i] === '\n'`)이 항상 실패한다.
   *
   * @returns `textContent`의 평문 문자열
   * @throws 없음 (빈 콘텐츠면 빈 문자열 반환)
   * @example
   * ```ts
   * // textContent가 배열인 경우
   * // ["ab", { content: "굵게", textInlineStyle: {...} }]
   * engine.plainText; // → "ab굵게"
   * ```
   */
  public get plainText(): string {
    if (this._plainTextCache !== null) return this._plainTextCache;
    const tc = this._textContent;
    if (typeof tc === "string") {
      this._plainTextCache = tc;
      return tc;
    }
    const shared = TextFrameEngine._PLAIN_TEXT_BY_REF.get(tc);
    if (shared !== undefined) {
      this._plainTextCache = shared;
      return shared;
    }
    const result = TextFrameEngine.plainTextOf(tc);
    TextFrameEngine._PLAIN_TEXT_BY_REF.set(tc, result);
    this._plainTextCache = result;
    return result;
  }

  /**
   * 콘텐츠의 평문 문자열을 반환한다 (`plainText` 게터와 동일 규약).
   * 스레드 writeback의 편집 범위 산출처럼 엔진 인스턴스 없이 평문이 필요할 때
   * 사용한다. 정적 참조 캐시를 공유하므로 체인당 1회만 O(N) 평탄화를 수행한다.
   *
   * @param content - 텍스트 콘텐츠 (문자열 또는 인라인 런 배열)
   * @returns 평문 문자열 (런 content 이어붙임, `\n` 포함 구조 그대로)
   */
  public static plainTextOf(content: string | (string | TextInlineData)[]): string {
    if (typeof content === "string") return content;
    const shared = TextFrameEngine._PLAIN_TEXT_BY_REF.get(content);
    if (shared !== undefined) return shared;
    let result = "";
    for (const item of content) {
      result += typeof item === "string" ? item : item.content;
    }
    TextFrameEngine._PLAIN_TEXT_BY_REF.set(content, result);
    return result;
  }

  /**
   * 정적 팩토리 메서드. `new` 직접 사용 금지.
   *
   * @param data - 문단 엔진 데이터
   * @returns TextFrameEngine 인스턴스
   */
  public static create(data: TextFrameEngineData): TextFrameEngine {
    return new this(data);
  }

  /**
   * 부모 없이 단락 엔진을 생성한다 (고아 엔진).
   *
   * `content`와 `resources`만으로 생성하며, 부모 관련 필드(parentFrame, parentAbsRect, inheritStyle)는 더미 값으로 초기화된다.
   * `appendChildContentEngine()`으로 부모 프레임에 연결 후 `data` setter로 실제 데이터를 주입해야 한다.
   *
   * @param content - 텍스트 콘텐츠
   * @param resources - 엔진 리소스 (fontLoader, colorRegistry)
   * @returns 부모가 없는 TextFrameEngine 인스턴스
   */
  public static createOrphan(content: string | (string | TextInlineData)[], resources: EngineResources): TextFrameEngine {
    const orphanData: TextFrameEngineData = {
      content,
      column: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      inheritStyle: { parentWidth: 0, parentHeight: 0 },
      overlayEngines: [],
      parentAbsRect: { absLeft: 0, absTop: 0, absWidth: 0, absHeight: 0 },
      resources,
    };
    return new this(orphanData);
  }

  private constructor(data: TextFrameEngineData) {
    this._resources = data.resources;
    this._data = data;
    this.data = data;
  }

  /**
   * 레이아웃 메트릭 초기화. `fontSize`, `lineGap`, `lineHeight`를 계산하고
   * `_columnContents`와 `_overflow`를 리셋한다.
   * `data` 세터와 `inheritStyle` 세터에서 호출된다.
   */
  private _initLayoutMetrics(): void {
    const fontSize = this.effectiveTextStyle.fontSize!;
    const lineGap = this.effectiveParagraphStyle.lineGap!;
    const lineGapMode = this.effectiveParagraphStyle.lineGapMode ?? DEFAULT_LINE_GAP_MODE;

    this._columnContents = [];
    this._overflow = 0;

    this._lineHeight = computeLineHeightMm(lineGap, lineGapMode, fontSize);
  }

  /**
   * 오버랩 영역의 여집합으로부터 텍스트가 배치될 수 있는 자유 영역을 계산한다.
   * `paragraph-overlap.ts`의 `computeFreeRegions` 모듈 함수에 위임한다.
   *
   * @param lineWidth - 라인 너비 (mm)
   * @param textWrapParts - 오버랩 구간 배열
   * @returns 자유 영역 배열
   */
  private _computeFreeRegions(lineWidth: number, textWrapParts: TextWrapParts[]): FreeRegion[] {
    return computeFreeRegions(lineWidth, textWrapParts);
  }

  /**
   * 글자 측정/렌더에 사용할 폰트 family를 해석한다 (인라인 → 문단 effective).
   *
   * 인라인 오버라이드가 없으면 문단 `effectiveTextStyle.fontFamily`를 쓴다 —
   * 문단/페이지 기본 폰트만 지정된 문서에서 측정·캐시·ascent가 첫 폰트로
   * 고정되던 결함을 막는다.
   *
   * @param inlineStyle - 인라인 스타일 오버라이드 (선택)
   * @returns 폰트 family, 지정이 없으면 undefined (FontLoader 첫 폰트 폴백)
   * @throws 없음
   * @example
   * // 문단 textStyle.fontFamily = 'Myoungjo' (인라인 오버라이드 없음)
   * engine._charFontName(undefined); // 'Myoungjo'
   */
  private _charFontName(inlineStyle?: TextInlineStyle): string | undefined {
    const inline = inlineStyle?.fontFamily;
    if (inline !== undefined && inline !== "") return inline;
    const effective = this.effectiveTextStyle.fontFamily;
    return effective !== undefined && effective !== "" ? effective : undefined;
  }

  /**
   * 문자의 레이아웃 폭을 mm 단위로 측정한다.
   *
   * 폰트 메트릭 테이블에서 직접 `glyph.advanceWidth / unitsPerEm * fontSize`로
   * 계산하므로 ppm 변환을 거치지 않아 환경에 완전히 무관하다.
   * `Math.round()`를 사용하지 않아 부동소수점 정밀도를 보존한다.
   *
   * **장평(`widthRatio`) 처리**: 호출자가 `rawWidth × widthRatio`로 장평을 반영한다.
   * 런 오버라이드가 있으면 per-run `widthRatio`를 사용한다.
   *
   * **폴백 폭(`minWidthMm`)**: 공백은 `spaceRatio × fontSize`를 사용하고, 폰트/글리프
   * 메트릭을 조회하지 못한 경우에만 같은 값을 폴백으로 사용한다. 실측된 글리프 폭은
   * 하한으로 덮지 않는다(`i`/`.` 등 좁은 글자의 실제 advance 폭 보존).
   * 런 오버라이드가 있으면 per-run `spaceRatio`를 사용한다.
   *
   * @param char - 측정할 문자
   * @param inlineStyle - 인라인 스타일 오버라이드
   * @returns 문자 폭 (mm, 장평 미적용)
   */
  private _charWidthMm(char: string, inlineStyle?: TextInlineStyle): number {
    const fontSize = inlineStyle?.fontSize ?? this.effectiveTextStyle.fontSize!;
    const minWidthMm = (inlineStyle?.spaceRatio ?? this.spaceRatio) * fontSize;

    if (char === RIGHT_INDENT_TAB_CHAR || char === INLINE_MARKER_SENTINEL) {
      return 0;
    }

    if (char === " " || char === NORMAL_TAB_CHAR) {
      return minWidthMm;
    }

    const fontName = this._charFontName(inlineStyle) ?? "";
    const cacheKey = `${char}|${fontName}|${fontSize}`;
    const cached = this._charWidthCache.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const fontWidth = this._charWidthMmFromFont(char, inlineStyle, fontSize);
    if (fontWidth !== null) {
      this._charWidthCache.set(cacheKey, fontWidth);
      return fontWidth;
    }

    return minWidthMm;
  }

  /**
   * 폰트 메트릭 기반 문자 폭 측정.
   *
   * `FontLoaderEngine`에서 파싱된 폰트 객체에서 `charToGlyph(char)`로
   * 글리프를 조회하고, `glyph.advanceWidth / unitsPerEm * fontSize`로 mm 폭을 계산한다.
   * **장평(`widthRatio`) 곱셈은 호출자에서 적용**한다.
   *
   * cmap 미등록 문자(`charToGlyphIndex === 0`)는 별도의 대표 글리프로
   * 대체하지 않고, 폰트가 선언한 `.notdef` 글리프의 advance 폭을 그대로
   * 사용한다. `.notdef`의 advance가 0/비정상인 경우에만 `null`을 반환해
   * 호출자가 `minWidthMm` 폴백을 쓰게 한다. 일반 글리프의 0 advance
   * (결합 문자 등)는 유효하므로 0을 유지한다.
   *
   * @param char - 측정할 문자
   * @param inlineStyle - 인라인 스타일 오버라이드
   * @param fontSize - 폰트 크기 (mm 단위)
   * @returns 문자 폭 (mm, 장평 미적용). 폰트/글리프 조회 실패 시 `null`
   */
  private _charWidthMmFromFont(char: string, inlineStyle: TextInlineStyle | undefined, fontSize: number): number | null {
    const fontLoader = this._resources.fontLoader;
    const fontName = this._charFontName(inlineStyle);
    const parsedFont = fontLoader.getParsedFont(fontName);
    if (!parsedFont) return null;

    const glyph = parsedFont.charToGlyph(char);
    if (!glyph || glyph.advanceWidth === undefined || glyph.advanceWidth === null) {
      return null;
    }

    const width = (glyph.advanceWidth / parsedFont.unitsPerEm) * fontSize;
    if (width <= 0 && this.isMissingGlyph(char, inlineStyle)) {
      return null;
    }
    return width;
  }

  /**
   * 문자가 현재 요청 폰트의 cmap에 매핑되지 않은 미등록 글리프인지 판정한다.
   *
   * `charToGlyphIndex(char) === 0`(`.notdef`) 판정의 단일 소스로, 폭 측정과
   * 렌더(DOM/canvas 하이라이트), `missingGlyphs` 목록, Preflight가 함께 소비한다.
   * 공백/탭/마커 sentinel과 폰트 자체 미등록(`getParsedFont === null`)은
   * 미등록 글리프로 취급하지 않는다 (폰트 누락은 별도 `text-missing-font` 영역).
   *
   * @param char - 판정할 문자
   * @param inlineStyle - 인라인 스타일 오버라이드
   * @returns 미등록 글리프면 `true`
   */
  public isMissingGlyph(char: string, inlineStyle?: TextInlineStyle): boolean {
    if (char === " " || char === NORMAL_TAB_CHAR || char === RIGHT_INDENT_TAB_CHAR || char === INLINE_MARKER_SENTINEL) {
      return false;
    }
    if (NON_VISIBLE_CHAR_PATTERN.test(char)) {
      return false;
    }
    // 조회는 undefined(= FontLoader 첫 폰트 폴백)를 그대로 넘기고, 캐시 키에만 ""를 쓴다.
    const fontName = this._charFontName(inlineStyle);
    const cacheKey = `${char}|${fontName ?? ""}`;
    const cached = this._missingGlyphDetectCache.get(cacheKey);
    if (cached !== undefined) return cached;

    let parsedFont: ReturnType<typeof this._resources.fontLoader.getParsedFont> = null;
    try {
      parsedFont = this._resources.fontLoader.getParsedFont(fontName);
    } catch {
      parsedFont = null;
    }
    // 폰트 미로드/미등록은 확정 답이 아니므로 캐시하지 않는다 (로드 후 재판정).
    if (!parsedFont || typeof parsedFont.charToGlyphIndex !== "function") {
      return false;
    }
    const missing = parsedFont.charToGlyphIndex(char) === 0;
    this._missingGlyphDetectCache.set(cacheKey, missing);
    return missing;
  }

  /** 폰트 지정이 없을 때 FontLoader가 실제로 쓰는 첫 폰트 family (로더 미준비 시 ""). */
  private _defaultFontFamily(): string {
    try {
      return this._resources.fontLoader.getFontFamily();
    } catch {
      return "";
    }
  }

  /** 미등록 글리프 목록 항목 1건을 만든다 (본문/마커/각주 스캔 공용). */
  private _buildMissingGlyphInfo(
    char: string,
    inlineStyle: TextInlineStyle | undefined,
    position: Omit<MissingGlyphInfo, "char" | "codePoint" | "fontFamily">,
  ): MissingGlyphInfo {
    return {
      char,
      codePoint: char.codePointAt(0) ?? 0,
      fontFamily: this._charFontName(inlineStyle) ?? this._defaultFontFamily(),
      ...position,
    };
  }

  /** 문자열의 미등록 글리프를 순서대로 `result`에 추가한다. */
  private _scanMissingGlyphs(
    result: MissingGlyphInfo[],
    chars: readonly string[],
    styleAt: (index: number) => TextInlineStyle | undefined,
    position: (index: number) => Omit<MissingGlyphInfo, "char" | "codePoint" | "fontFamily">,
  ): void {
    // 파트 content는 글자 단위 배열(서로게이트 쌍은 한 원소) — 원소 인덱스가 inlineStyles 인덱스.
    for (let index = 0; index < chars.length; index++) {
      const ch = chars[index] ?? "";
      const style = styleAt(index);
      if (!this.isMissingGlyph(ch, style)) continue;
      result.push(this._buildMissingGlyphInfo(ch, style, position(index)));
    }
  }

  /** 마지막 줄의 모든 파트가 비어 있으면 해당 줄을 제거한다. */
  private _removeTrailingEmptyLine(columnContent: TextLineData[]): TextLineData[] {
    if (columnContent.length > 0 && columnContent[columnContent.length - 1].parts.every((p) => p.content.length === 0)) {
      return columnContent.slice(0, columnContent.length - 1);
    }
    return columnContent;
  }

  /**
   * 걸침표(hanging punctuation) 방향별 설정을 정규화한다.
   *
   * `hangingPunctuation` 스타일 값(`true`/`false`/객체)을 방향별 boolean과
   * 강제 걸침 여부로 변환한다. effective 체인(주입값 → 상속값 → 기본값
   * `false`)을 따른다.
   *
   * `lineEnd: 'always'`는 **강제 걸침**(InDesign 걸침 '강제'/ CSS
   * `force-end`) — `lineEnd: true`(표준 걸침)의 동작을 포함하되, 줄 안에
   * 들어맞는 닫기 부호도 컬럼 밖으로 내보낸다.
   *
   * @returns `{ lineEnd, lineStart, lineEndAlways }` — 각 방향 걸침 ON 여부와
   *   행말 강제 걸침 여부. `lineEndAlways`가 `true`이면 `lineEnd`도 `true`다.
   * @throws 없음
   *
   * @example
   * ```ts
   * // hangingPunctuation: { lineEnd: 'always' } →
   * // { lineEnd: true, lineStart: false, lineEndAlways: true }
   * // hangingPunctuation: true →
   * // { lineEnd: true, lineStart: true, lineEndAlways: false }
   * ```
   */
  private _hangingConfig(): { lineEnd: boolean; lineStart: boolean; lineEndAlways: boolean } {
    return hangingConfig(this.effectiveParagraphStyle.hangingPunctuation);
  }

  /**
   * 걸침표(hanging punctuation) 규칙을 적용한다.
   *
   * 폭 기준 배치 후 금칙 패스(`_applyLineBreakRules`) **직전에** 실행되는
   * 후처리 패스다. 금칙 교정(push-down/pull-up) 대신 문장부호를 틀 밖으로
   * 내보내 위반 자체를 해소한다 (hang-first).
   *
   * 페어(인접 두 줄)별 결정 순서 — 한 페어에 최대 1회 교정:
   * 1. **행두 걸침**: 위 줄 마지막 글자가 열기 부호(행말 금지)면 아래 줄
   *    앞으로 내보내 왼쪽 밖에 건다. 두 위반(행말 금지 + 아래 줄 행두가
   *    닫기 부호인 충돌 케이스)을 동시에 해소한다.
   * 2. **행말 걸침**: 아래 줄 첫 글자가 닫기 부호(행두 금지)면 아래 줄의
   *    선행 닫기 부호 run 전체를 위 줄 끝으로 당겨 우측 밖에 건다.
   * 3. 둘 다 해당 없으면 금칙 패스가 기존대로 교정한다.
   *
   * `lineEnd: 'always'`(강제 걸침)에서는 위 페어 패스 후 **per-line 패스**가
   * 추가로 실행된다 (InDesign 걸침 '강제'/ CSS `force-end` 대응):
   * 4. **행말 강제 걸침**: 블록의 마지막 줄이 아닌 줄의 끝에서, 이미 컬럼
   *    폭 안에 들어맞은 닫기 부호 run도 `hangs='end'`로 마킹해 컬럼 우측
   *    밖으로 내보낸다. 글자 이동은 없다 — 줄 구성은 그대로 두고 마킹만
   *    추가하며, `_computeCharOffsets`가 나머지 글자로 정렬 폭을 다시
   *    채운다. 결과적으로 텍스트 가장자리(부호 직전 글자)가 컬럼 끝에
   *    맞고 부호만 밖으로 튀어나온다.
   *
   * 가드:
   * - 엣지 게이트: 걸침 방향이 컬럼 경계를 벗어나야 한다 (마지막 파트
   *   우측 끝 === 컬럼 폭 / 첫 파트 left === 0). 오버랩 파트 옆 틈으로는
   *   걸치지 않는다.
   * - `curLastPart.content.length >= 2` (행두 걸침): 내보낸 뒤 파트가
   *   빈 상자로 남아 파트 간 갭이 생기는 것을 방지.
   * - `run < nextFirstPart.content.length` (행말 걸침): 아래 줄 첫 파트에
   *   최소 1자 잔존. 전체를 당기면 빈 줄이 된다.
   * - 탭(`\t`) 파트는 걸침하지 않는다 — 좌우 밀기 탭 정렬과 충돌.
   * - 블록 경계 쌍(`curLine.endOfBlock`/`nextLine.firstOfBlock`)은
   *   걸침하지 않는다 — `\n`으로 끊기는 흐름에서 글자를 이동하면
   *   읽기 순서가 훼손된다. 금칙 패스와 정렬 순서를 맞추기 위한
   *   의도된 차이다 (금칙은 기존 동작 보존을 위해 손대지 않는다).
   *
   * 걸침 글자 마킹은 `TextPartData.hangs`(raw content 인덱스 평행 배열)에
   * 기록되고, `_computeCharOffsets`가 정렬 산출 시 이를 소비한다.
   *
   * @returns 교정을 적용한 페어 키(`${col}:${lineIdx}`) 집합. 금칙 패스가
   *   같은 페어를 재교정해 걸침을 훼손하지 않도록 스킵 목록으로 전달한다.
   *   걸침 기능이 완전 OFF면 빈 집합을 반환한다 (스캔 없음).
   * @throws 없음
   *
   * @example
   * ```ts
   * // "가나다."에서 '.'가 폭 초과로 아래 줄에 내려간 경우 (행말 걸침 ON):
   * // 위 줄: [가, 나, 다, .(hangs='end')] — '.'는 파트 우측 밖에 배치
   * // 아래 줄: [마, 바, ...] — 행두 금칙 위반이 사라짐
   *
   * // "가나다("에서 '('가 위 줄 끝에 남은 경우 (행두 걸침 ON):
   * // 위 줄: [가, 나, 다]
   * // 아래 줄: [(hangs='start'), 가, 나, ...] — '('는 파트 좌측 밖에 배치
   * ```
   */
  private _applyHangingPunctuation(): ReadonlySet<string> {
    return applyHangingPass({
      hangingPunctuation: this.effectiveParagraphStyle.hangingPunctuation,
      columns: this._columnContents,
      columnWidths: this._columnWidths,
      wordWrap: this.wordWrap,
      getLineParagraphStyle: this._paragraphs ? (line) => this._getBlockParagraphStyle(line.blockIndex) : undefined,
      measureChar: (char, inlineStyle) => this.getCharWidths(char, inlineStyle).swidth,
    });
  }

  /**
   * 파트에 적재된 글자들의 배치 소비 폭 합계(mm)를 계산한다.
   *
   * 금칙 패스의 폭 게이트가 pull-up 전후의 파트 폭 위반을 판정할 때
   * 사용한다. 배치 패스(charLoop)와 동일한 소비 폭 공식(`_charConsumedWidthMm`:
   * raw 폭 × widthRatio + letterSpacing, 런 오버라이드 해석, 탭 0)을
   * 글자별로 누적한다 — `charOffsets`는 아직 산출 전이므로 쓰지 않는다.
   *
   * @param part - 폭을 계산할 파트
   * @returns 글자 폭 합계 (mm). 빈 파트는 0.
   * @throws 없음
   */
  private _partContentWidthMm(part: TextPartData): number {
    let sum = 0;
    for (let i = 0; i < part.content.length; i++) {
      sum += this._charConsumedWidthMm(part.content[i]!, part.inlineStyles?.[i]);
    }
    return sum;
  }

  /**
   * 글자의 배치 소비 폭(mm)을 반환한다.
   *
   * 배치 패스(charLoop)가 글자 하나를 배치할 때 소비하는 공식
   * (`_charWidthMm` raw 폭 × widthRatio + letterSpacing, 런별 오버라이드
   * 해석)의 헬퍼다. 탭은 배치 패스와 동일하게 0을 반환한다. 게이트
   * 판정값과 실제 배치 소비 폭이 부동소수점 수준에서 일치하도록 한다 —
   * raw 폭만 누산하면 기본 자간(-0.1em)에서 게이트가 과소평가되고
   * 장평 확대 시 과대낙관이 되어 pull-up이 파트 폭을 초과했다.
   *
   * @param char - 측정할 문자
   * @param inlineStyle - 인라인 스타일 오버라이드
   * @returns 소비 폭 (mm)
   * @throws 없음
   */
  private _charConsumedWidthMm(char: string, inlineStyle: TextInlineStyle | undefined): number {
    if (char === RIGHT_INDENT_TAB_CHAR || char === INLINE_MARKER_SENTINEL) return 0;
    const raw = this._charWidthMm(char, inlineStyle);
    const fontSize = inlineStyle?.fontSize ?? this.effectiveTextStyle.fontSize!;
    const lsMm = (inlineStyle?.letterSpacing ?? this.effectiveTextStyle.letterSpacing!) * fontSize;
    const wr = inlineStyle?.widthRatio ?? this.widthRatio;
    return raw * wr + lsMm;
  }

  /**
   * 워드 시작 지점에서 워드 전체 폭(mm)을 측정한다 (word-wrap 전용).
   *
   * `_layoutColumnsPass`의 charLoop가 글자 하나를 배치할 때 쓰는 것과
   * 동일한 폭 공식(`_charWidthMm` raw 폭 × widthRatio + letterSpacing)과
   * 동일 캐시(`_charWidthCache`)를 사용하므로, lookahead 측정값과 실제
   * 배치 판정값이 부동소수점 수준에서 일치한다 — 이 일치가 "워드를
   * 통째로 배치했는데 중간에서 넘치는" 상황이 구조적으로 발생하지
   * 않음을 보장한다.
   *
   * 스캔은 run 경계를 관통한다(각 글자는 소속 run의 inlineStyle로 측정)
   * — 인라인 스타일 변경이 워드를 쪼개지 않는다. 블록(`\n`) 경계에서는
   * 반드시 종료한다(워드는 블록을 넘지 않는다).
   *
   * @param runs - 현재 블록의 런 배열 (`this.contents[idxBlock]`)
   * @param startRunIdx - 워드 시작 글자의 런 인덱스
   * @param startCharIdx - 워드 시작 글자의 런 내 글자 인덱스
   * @returns 워드 전체 폭 (mm). 시작 글자가 워드 글자가 아니면 0
   * @throws 없음
   *
   * @example
   * ```ts
   * // runs = [{ content: "비용 " }, { content: "3.14", textInlineStyle: {fontSize:5} }]
   * // runIdx=1, charIdx=0 → "3.14" 폭 (run1 스타일 기준)
   * const w = this._measureWordWidthAt(runs, 1, 0);
   * ```
   */
  private _measureWordWidthAt(runs: TextInlineData[], startRunIdx: number, startCharIdx: number): number {
    const letterSpacingEm = this.effectiveTextStyle.letterSpacing!;
    const baseFontSizeMm = this.effectiveTextStyle.fontSize!;
    const baseWr = this.widthRatio;

    let total = 0;
    let r = startRunIdx;
    let c = startCharIdx;
    while (r < runs.length) {
      const run = runs[r]!;
      const inlineStyle = run.textInlineStyle;
      const content = run.content;
      const inlineFontSize = inlineStyle?.fontSize ?? baseFontSizeMm;
      const inlineWr = inlineStyle?.widthRatio ?? baseWr;
      const inlineLsMm = (inlineStyle?.letterSpacing ?? letterSpacingEm) * inlineFontSize;

      for (; c < content.length; c++) {
        const char = content[c]!;
        // 조인터 판정에는 실제 prev/next 컨텍스트가 필요하다 —
        // `.`/`,`는 앞뒤가 모두 alnum일 때만 워드 소속이다. prev/next는
        // run 경계를 관통한다("3" + ".14"는 한 워드) — run 내부만 보면 run
        // 시작 조인터에서 `isWordChar(undefined, '.', '1') === false`로 측정이
        // 조기 종료되어 워드 폭이 과소 산출되고 워드가 쪼개진다.
        const nextInRun = c + 1 < content.length
          ? content[c + 1]
          : r + 1 < runs.length
            ? runs[r + 1]!.content[0]
            : undefined;
        const prevChar = c > 0
          ? content[c - 1]
          : r > startRunIdx
            ? runs[r - 1]!.content[runs[r - 1]!.content.length - 1]
            : undefined;
        if (!isWordChar(prevChar, char, nextInRun)) return total;
        total += this._charWidthMm(char, inlineStyle) * inlineWr + inlineLsMm;
      }
      // run 경계 관통: 다음 run의 첫 글자가 워드에 이어지는지 isWordChar가 판정
      const nextRun = r + 1 < runs.length ? runs[r + 1]! : undefined;
      if (nextRun === undefined) return total;
      const prevChar = content[content.length - 1];
      const nextChar = nextRun.content[0];
      if (nextChar === undefined || !isWordChar(prevChar, nextChar, nextRun.content[1])) return total;
      r++;
      c = 0;
    }
    return total;
  }

  /**
   * 지정 위치가 워드의 시작인지 판정한다 (word-wrap 전용).
   *
   * 현재 글자가 워드 글자이면서, plain-text 흐름상 바로 앞 글자가
   * 워드 글자가 아닐 때 워드 시작이다. prev 조회는 run 경계를 관통한다
   * — 인라인 스타일 변경(별도 런)으로 갈라진 워드("3" + ".14")도 한
   * 워드로 이어진다. 블록 경계(`\n`) 직후는 항상 워드 시작 후보다.
   *
   * @param runs - 현재 블록의 런 배열
   * @param runIdx - 현재 글자의 런 인덱스
   * @param charIdx - 현재 글자의 런 내 글자 인덱스
   * @returns 워드 시작이면 `true`
   * @throws 없음
   */
  private _isWordStartAt(runs: TextInlineData[], runIdx: number, charIdx: number): boolean {
    const char = runs[runIdx]?.content[charIdx];
    if (char === undefined) return false;
    const nextChar = charIdx + 1 < runs[runIdx]!.content.length
      ? runs[runIdx]!.content[charIdx + 1]
      : runIdx + 1 < runs.length
        ? runs[runIdx + 1]!.content[0]
        : undefined;

    // prev 탐색 — run 경계를 역방향으로 관통한다.
    let prevRunIdx = runIdx;
    let prevCharIdx = charIdx - 1;
    while (prevCharIdx < 0) {
      if (prevRunIdx === 0) {
        // 블록 시작 — prev 없음. char 판정만으로 워드 시작 여부가 결정된다.
        return isWordChar(undefined, char, nextChar);
      }
      prevRunIdx--;
      const prevRunContent = runs[prevRunIdx]!.content;
      prevCharIdx = prevRunContent.length - 1;
    }
    const prevChar = runs[prevRunIdx]!.content[prevCharIdx]!;
    const prevPrev = prevCharIdx > 0 ? runs[prevRunIdx]!.content[prevCharIdx - 1] : undefined;
    return isWordChar(prevPrev, char, nextChar) && !isWordChar(prevPrev, prevChar, char);
  }

  /**
   * 한글 조판 금칙문자 규칙을 적용한다.
   *
   * `_layoutTextIntoColumns()`가 글자를 폭 기준으로 배치한 뒤 호출되는
   * 후처리 패스이다. 인접한 두 줄(같은 컬럼 내)의 경계에서 발생한
   * 행두/행말 금칙 위반을 교정한다.
   *
   * @param skipPairs - 걸침 패스(`_applyHangingPunctuation`)가 이미 교정한
   *   페어 키(`${col}:${lineIdx}`) 집합. 이 페어들은 금칙 교정이 걸침
   *   마킹을 훼손할 수 있으므로 스킵한다. 생략 시 전체 페어를 처리한다.
   * @returns 반환값 없음. `_columnContents`를 제자리에서 변형한다.
   * @throws 없음
   */
  private _applyLineBreakRules(skipPairs?: ReadonlySet<string>): void {
    for (let col = 0; col < this._columnContents.length; col++) {
      const columnContent = this._columnContents[col];
      for (let i = 0; i < columnContent.length - 1; i++) {
        if (skipPairs !== undefined && skipPairs.has(`${col}:${i}`)) continue;

        const curLine = columnContent[i];
        const nextLine = columnContent[i + 1];

        if (curLine.parts.length === 0) continue;
        if (nextLine.parts.length === 0) continue;

        const curLastPart = curLine.parts[curLine.parts.length - 1];
        const nextFirstPart = nextLine.parts[0];
        if (curLastPart.content.length === 0 || nextFirstPart.content.length === 0) continue;

        const curLastChar = curLastPart.content[curLastPart.content.length - 1];
        const nextFirstChar = nextFirstPart.content[0];

        const curLineWordWrap = this._getBlockParagraphStyle(curLine.blockIndex).wordWrap ?? false;
        if (isLineStartForbidden(nextFirstChar)) {
          if (curLineWordWrap && isWordChar(undefined, nextFirstChar, nextFirstPart.content[1])) {
            continue;
          }
          if (!isLineEndForbidden(curLastChar)) {
            const nextCharWidth = this._charConsumedWidthMm(nextFirstChar, nextFirstPart.inlineStyles?.[0]);
            const curUsedWidth = this._partContentWidthMm(curLastPart);
            const fits = curUsedWidth + nextCharWidth <= curLastPart.width + 1e-6;

            if (!fits && curLineWordWrap && isWordChar(undefined, curLastChar, nextFirstChar)) {
              continue;
            }

            const movedStyle = nextFirstPart.inlineStyles?.shift();
            const movedHang = nextFirstPart.hangs?.shift();
            nextFirstPart.content.shift();
            if (fits) {
              curLastPart.content.push(nextFirstChar);
              if (curLastPart.inlineStyles) curLastPart.inlineStyles.push(movedStyle);
              else if (movedStyle !== undefined) {
                curLastPart.inlineStyles = new Array(curLastPart.content.length - 1).fill(undefined);
                curLastPart.inlineStyles.push(movedStyle);
              }
              if (curLastPart.hangs) curLastPart.hangs.push(movedHang);
            } else {
              // 밀어내기: cur의 마지막 글자를 next 앞으로 내보낸 뒤 금칙 글자를
              // 그 뒤에 붙인다 — next 행두가 일반 글자가 되고 cur은 폭 이내로
              // 줄어든다. cur 파트가 빌 수 있으므로 잔여 1자 미만이면 금칙
              // 글자만 유지하는 기존 동작(넘침)으로 폴백한다.
              // word-wrap 교정 포기 판정은 위(변이 이전)에서 이미 수행했다 —
              // 여기서 다시 `continue`하면 shift된 글자가 유실된다.
              const outStyle = curLastPart.inlineStyles?.pop();
              const outHang = curLastPart.hangs?.pop();
              const outChar = curLastPart.content.pop();
              if (curLastPart.content.length > 0) {
                nextFirstPart.content.unshift(nextFirstChar);
                nextFirstPart.content.unshift(outChar!);
                if (nextFirstPart.inlineStyles) {
                  nextFirstPart.inlineStyles.unshift(movedStyle);
                  nextFirstPart.inlineStyles.unshift(outStyle);
                } else {
                  nextFirstPart.inlineStyles = new Array(nextFirstPart.content.length - 2).fill(undefined);
                  // content는 [outChar, nextFirstChar, ...] 순서다(unshift 2회) —
                  // 스타일도 마지막 unshift가 선두에 오므로 outStyle을 나중에 넣는다.
                  nextFirstPart.inlineStyles.unshift(movedStyle);
                  nextFirstPart.inlineStyles.unshift(outStyle);
                }
                nextFirstPart.hangs ??= new Array(nextFirstPart.content.length - 2).fill(undefined);
                nextFirstPart.hangs.unshift(movedHang);
                nextFirstPart.hangs.unshift(outHang);
              } else {
                curLastPart.content.push(nextFirstChar);
                if (curLastPart.inlineStyles) curLastPart.inlineStyles.push(movedStyle);
                if (curLastPart.hangs) curLastPart.hangs.push(movedHang);
              }
            }
          }
          continue;
        }

        if (isLineEndForbidden(curLastChar)) {
          if (!isLineStartForbidden(nextFirstChar)) {
            const movedStyle = curLastPart.inlineStyles?.pop();
            const movedHang = curLastPart.hangs?.pop();
            nextFirstPart.content.unshift(curLastChar);
            if (nextFirstPart.inlineStyles) nextFirstPart.inlineStyles.unshift(movedStyle);
            else if (movedStyle !== undefined) {
              nextFirstPart.inlineStyles = new Array(nextFirstPart.content.length).fill(undefined);
              nextFirstPart.inlineStyles[0] = movedStyle;
            }
            if (nextFirstPart.hangs) nextFirstPart.hangs.unshift(movedHang);
            curLastPart.content.pop();
          }
        }
      }
    }
  }

  /**
   * 각 파트의 글자별 x 오프셋(mm)을 `textAlign`에 따라 산출한다.
   *
   * `_layoutTextIntoColumns()`와 걸침/금칙 패스(`_applyHangingPunctuation()`/
   * `_applyLineBreakRules()`) 이후에 호출되어 `TextPartData.charOffsets`를 채운다.
   *
   * 걸침 글자(`TextPartData.hangs` 마킹)는 정렬 폭 합계와 justify 분모에서
   * 제외한다 — 행말: 첫 걸침 부호를 `partWidth - 0.5×w` (반각 돌출)에
   * 배치하고 이후 run은 전체 폭 스택형, 행두: `-swidth` (이후 글자는
   * 0부터). 탭(`\t`) 파트에는 걸침이 없으므로 기존 탭 정렬 경로를
   * 그대로 사용한다.
   *
   * @returns 반환값 없음. `TextPartData.charOffsets`를 제자리에서 채운다.
   * @throws 없음
   */
  private _computeCharOffsets(): void {
    const effTextStyle = this.effectiveTextStyle;
    const baseFontSizeMm = effTextStyle.fontSize!;
    const baseWr = this.widthRatio;
    const baseSpaceRatio = this.spaceRatio;
    const baseLetterSpacingEm = effTextStyle.letterSpacing!;
    const charWidthCache = this._charWidthCache;
    const charWidthByFont = this._charWidthByFontCache;

    for (let c = 0; c < this._columnContents.length; c++) {
      const columnContent = this._columnContents[c];
      if (!columnContent) continue;

      for (let li = 0; li < columnContent.length; li++) {
        const line = columnContent[li];
        if (!line || line.parts.length === 0) continue;

        const textAlign = this._getBlockParagraphStyle(line.blockIndex).textAlign!;
        const isLastLineOfBlock = line.endOfBlock === true;
        const partCount = line.parts.length;

        for (let p = 0; p < partCount; p++) {
          const part = line.parts[p];
          if (!part) continue;
          const content = part.content;
          if (content.length === 0) {
            part.charOffsets = [];
            continue;
          }

          const { stripStart, stripEnd } = this._computeStripRange(part, line, p);
          const strippedCount = stripEnd - stripStart;
          if (strippedCount === 0) {
            part.charOffsets = [];
            continue;
          }

          const partWidth = part.width;

          const charWidths: number[] = new Array(strippedCount);
          let totalWidth = 0;
          let tabIdx = -1;
          let prevFontKey = "";
          let prevFontMap: Map<string, number> | null = null;
          for (let i = 0; i < strippedCount; i++) {
            const ch = content[stripStart + i]!;
            const inlineStyle = part.inlineStyles?.[stripStart + i];
            // getCharWidths 인라인: 객체 할당/중복 getter 제거, 2단 캐시 직조회.
            // letterSpacing/widthRatio/spaceRatio는 런 오버라이드 가능 필드다.
            const fontSize = inlineStyle?.fontSize ?? baseFontSizeMm;
            const lsMm = (inlineStyle?.letterSpacing ?? baseLetterSpacingEm) * fontSize;
            const wr = inlineStyle?.widthRatio ?? baseWr;
            const minWidthMm = (inlineStyle?.spaceRatio ?? baseSpaceRatio) * fontSize;
            if (ch === RIGHT_INDENT_TAB_CHAR && tabIdx === -1) tabIdx = i;
            let rawWidth: number;
            if (ch === RIGHT_INDENT_TAB_CHAR || ch === INLINE_MARKER_SENTINEL) {
              rawWidth = 0;
            } else if (ch === " " || ch === NORMAL_TAB_CHAR) {
              rawWidth = minWidthMm;
            } else {
              const fontKey = (this._charFontName(inlineStyle) ?? "") + "|" + fontSize;
              if (fontKey !== prevFontKey || prevFontMap === null) {
                prevFontMap = charWidthByFont.get(fontKey) ?? null;
                if (prevFontMap === null) {
                  prevFontMap = new Map();
                  charWidthByFont.set(fontKey, prevFontMap);
                }
                prevFontKey = fontKey;
              }
              let cached = prevFontMap.get(ch);
              if (cached === undefined) {
                const fontWidth = this._charWidthMmFromFont(ch, inlineStyle, fontSize);
                if (fontWidth !== null) {
                  prevFontMap.set(ch, fontWidth);
                  charWidthCache.set(ch + "|" + fontKey, fontWidth);
                  cached = fontWidth;
                } else {
                  cached = minWidthMm;
                }
              }
              rawWidth = cached;
            }
            const swidth = (ch === RIGHT_INDENT_TAB_CHAR || ch === INLINE_MARKER_SENTINEL) ? 0 : rawWidth * wr + lsMm;
            charWidths[i] = swidth;
            totalWidth += swidth;
          }

          const offsets = new Array<number>(strippedCount);
          const remaining = Math.max(0, partWidth - totalWidth);
          const listGeo = (p === 0 && line.firstOfBlock === true && line.listMarker !== undefined)
            ? this._getBlockListGeometry(line.blockIndex ?? 0)
            : null;
          const markerReserve = (listGeo !== null && listGeo.isCenterOrRight && (textAlign === "center" || textAlign === "right"))
            ? listGeo.markerReserveMm
            : 0;

          if (tabIdx !== -1) {
            // 좌우 밀기 탭: 탭을 기준으로 파트를 좌측/우측 세그먼트로 분할한다.
            // - 탭 이전 글자: 좌측 정렬 (파트 왼쪽 끝부터; 목록 마커 예약 폭이 있으면 그 뒤부터)
            // - 탭: 우측 세그먼트 시작 위치 (= partWidth - ΣpostWidths)
            // - 탭 이후 글자: 우측 정렬 (파트 오른쪽 끝에 붙임)
            // 탭이 있으면 문단 textAlign을 무시한다 — justify/center 분산은
            // 적용하지 않고 세그먼트별로 left/right를 강제한다.
            // 배치 단계(0-폭 마커)가 이미 전체 세그먼트를 파트 내에
            // 제한했으므로 우측 세그먼트 시작 offset은 항상 탭 이전
            // 글자들의 끝(≥ markerReserve)보다 크거나 같다.
            if (markerReserve > 0 && line.listMarker !== undefined) {
              line.listMarker.x = part.left;
            }
            let postWidths = 0;
            for (let i = tabIdx + 1; i < strippedCount; i++) postWidths += charWidths[i]!;
            const postStart = Math.max(partWidth - postWidths, markerReserve);

            let cursor = markerReserve;
            for (let i = 0; i < tabIdx; i++) {
              offsets[i] = cursor;
              cursor += charWidths[i]!;
            }
            // 탭 앞 커서 주차 좌표 — 좌측 세그먼트의 누적 끝 (커서가 탭 문자에
            // 주차하면 우측 세그먼트 시작(postStart)이 아니라 **탭 이전 텍스트의
            // 끝**에 그려야 한다 — 탭은 좌표 점프 마커일 뿐, 탭 앞 커서가
            // postStart를 참조하면 커서가 탭 뒤(우측 세그먼트)에 그려진다 —
            // 사용자 보고 결함). print 계약에서 탭의 charOffsets는 세그먼트 순서
            // 를 유지해야 하므로 이 값은 별도 필드에 저장한다.
            part.tabLeftEdge = cursor;
            offsets[tabIdx] = postStart;
            cursor = postStart;
            for (let i = tabIdx + 1; i < strippedCount; i++) {
              offsets[i] = cursor;
              cursor += charWidths[i]!;
            }

            part.charOffsets = offsets;
            continue;
          }

          // 걸침 글자 식별 — 탭 파트에는 걸침이 없다(걸침 패스 가드).
          // 행두 걸침은 stripped index 0, 행말 걸침 run은 stripped 접미사다.
          const partHangs = part.hangs;
          let startHangIdx = -1;
          let endHangStart = strippedCount;
          if (partHangs !== undefined && tabIdx === -1) {
            if (partHangs[stripStart] === "start") startHangIdx = 0;
            let k = strippedCount - 1;
            while (k >= 0 && partHangs[stripStart + k] === "end") k--;
            endHangStart = k + 1;
          }
          if (startHangIdx !== -1 || endHangStart < strippedCount) {
            // 정렬 대상은 걸침 글자를 제외한 visible 글자만이다. 폭 합계와
            // justify 분모 모두 visible 기준으로 산출한다.
            //
            // 행말 걸침('end')은 **반각 돌출**이다 (InDesign 걸침 반각 돌출 방식):
            // 걸침 run의 첫 부호가 파트 우측 경계에 폭의 50%만 걸치도록
            // 배치한다 (`offset₀ = partWidth - 0.5 × w₀`) — 부호의 안쪽
            // 절반은 파트 안, 바깥 절반은 컬럼 밖. visible 글자는 첫 부호의
            // 안쪽 절반을 제외한 폭(`partWidth - 0.5 × w₀`)까지만 채워
            // 정렬하므로 visible 끝과 부호 시작이 맞닿는다. run이 이어지면
            // 둘째 부호부터 전체 폭만큼 밖으로 스택된다.
            // 행두 걸침('start')은 부호 전체를 파트 좌측 밖(-swidth)에
            // 둔다 — 열기 부호는 안쪽 절반만 남기면 자간이 시각적으로
            // 트이므로 기존 전각 방식을 유지한다.
            let visibleWidth = 0;
            let visibleCount = 0;
            for (let i = 0; i < strippedCount; i++) {
              if (i === startHangIdx || (i >= endHangStart && i < strippedCount)) continue;
              visibleWidth += charWidths[i]!;
              visibleCount++;
            }
            // 행말 걸침 시 visible이 채우는 파트 폭: 첫 걸침 부호의 안쪽
            // 절반(파트 안에 남는 몫)만큼 줄어든다.
            let visiblePartWidth = partWidth;
            if (endHangStart < strippedCount) {
              visiblePartWidth -= charWidths[endHangStart]! * 0.5;
            }
            const visibleRemaining = Math.max(0, visiblePartWidth - (visibleWidth + markerReserve));

            let hangAlign: "left" | "right" | "center" | "justify";
            if (textAlign === "center") hangAlign = "center";
            else if (textAlign === "right") hangAlign = "right";
            else if (textAlign === "justify") hangAlign = isLastLineOfBlock || visibleCount === 1 ? "left" : "justify";
            else hangAlign = "left";

            let cursor = 0;
            if (hangAlign === "right") {
              if (markerReserve > 0 && line.listMarker !== undefined) {
                line.listMarker.x = part.left + visibleRemaining;
              }
              cursor = visibleRemaining + markerReserve;
            } else if (hangAlign === "center") {
              const blockStart = visibleRemaining / 2;
              if (markerReserve > 0 && line.listMarker !== undefined) {
                line.listMarker.x = part.left + blockStart;
              }
              cursor = blockStart + markerReserve;
            }
            const hangGap = hangAlign === "justify" && visibleCount > 1 ? visibleRemaining / (visibleCount - 1) : 0;

            for (let i = 0; i < strippedCount; i++) {
              if (i === startHangIdx || (i >= endHangStart && i < strippedCount)) continue;
              offsets[i] = cursor;
              cursor += charWidths[i]! + hangGap;
            }

            if (startHangIdx !== -1) offsets[startHangIdx] = -charWidths[startHangIdx]!;
            // 행말 걸침 run: 첫 부호는 반각만 밖으로(경계에 걸침), 이후
            // 전체 폭 스택형 누적.
            let hangCursor = partWidth - charWidths[endHangStart]! * 0.5;
            for (let i = endHangStart; i < strippedCount; i++) {
              offsets[i] = hangCursor;
              hangCursor += charWidths[i]!;
            }

            part.charOffsets = offsets;
            continue;
          }

          const adjRemaining = Math.max(0, partWidth - (totalWidth + markerReserve));

          let align: "left" | "right" | "center" | "justify";
          if (textAlign === "center") align = "center";
          else if (textAlign === "right") align = "right";
          else if (textAlign === "justify") align = isLastLineOfBlock || strippedCount === 1 ? "left" : "justify";
          else align = "left";

          let cursor = 0;
          if (align === "left") {
            for (let i = 0; i < strippedCount; i++) {
              offsets[i] = cursor;
              cursor += charWidths[i]!;
            }
          } else if (align === "right") {
            if (markerReserve > 0 && line.listMarker !== undefined) {
              line.listMarker.x = part.left + adjRemaining;
            }
            cursor = adjRemaining + markerReserve;
            for (let i = 0; i < strippedCount; i++) {
              offsets[i] = cursor;
              cursor += charWidths[i]!;
            }
          } else if (align === "center") {
            const blockStart = adjRemaining / 2;
            if (markerReserve > 0 && line.listMarker !== undefined) {
              line.listMarker.x = part.left + blockStart;
            }
            cursor = blockStart + markerReserve;
            for (let i = 0; i < strippedCount; i++) {
              offsets[i] = cursor;
              cursor += charWidths[i]!;
            }
          } else {
            const gap = strippedCount > 1 ? remaining / (strippedCount - 1) : 0;
            for (let i = 0; i < strippedCount; i++) {
              offsets[i] = cursor;
              cursor += charWidths[i]! + gap;
            }
          }

          part.charOffsets = offsets;
        }
      }
    }
  }

  /**
   * 오버랩 요소(이미지 등)와의 겹침 계산.
   * `paragraph-overlap.ts`의 `detectTextWrapWithCache` 모듈 함수에 위임한다.
   * rect 캐시(`_overlayRectsMm`) 소유권은 클래스에 유지 — 모듈이 구성한
   * 캐시를 반환값으로 받아 write-back한다 (무효화(null) 이후 재구성 반영).
   *
   * @param lineRectMm - 라인 사각형 (mm)
   * @returns cover 여부와 오버랩 구간 배열
   */
  private _detectTextWrapWithCache(lineRectMm: MmRect): { cover: boolean; textWrapParts: TextWrapParts[] } {
    const result = detectTextWrapWithCache(this._data.overlayEngines, lineRectMm, this._overlayRectsMm, this._data.absTransform,
      this._data.parentAbsRect
        ? { x: this._data.parentAbsRect.absLeft, y: this._data.parentAbsRect.absTop }
        : null);
    this._overlayRectsMm = result.rectsMm;
    return { cover: result.cover, textWrapParts: result.textWrapParts };
  }

  /**
   * 부모 `FrameEngine`의 유효 모서리 반경과 외곽 크기·패딩 기하를 반환한다.
   *
   * 라인 코너 인셋(`computeCornerLineInsetsMm`)의 배치 입력이다. 부모 프레임이
   * 없거나(`parentFrame` 미주입 — 스레드 tail 등) 모든 모서리 반경이 0이면
   * `null`을 반환해 호출자가 기존 직사각형 배치 경로를 그대로 쓰게 한다
   * (byte-identity).
   *
   * @returns 부모 코너 기하 (모서리가 없으면 `null`)
   * @throws 없음
   */
  private _getParentCornerGeometry(): {
    frameWidthMm: number;
    frameHeightMm: number;
    effectiveRadii: ResolvedCornerRadii;
    padding: FramePaddingMm;
  } | null {
    const parent = this._data.parentFrame;
    if (!parent) return null;
    // shape 우선 (§2.4): 타원이면 모서리 둥글기는 소비되지 않는다.
    if (parent.isEllipse) return null;
    const effectiveRadii = parent.effectiveCornerRadii;
    if (!hasNonZeroCornerRadius(effectiveRadii)) return null;
    return {
      frameWidthMm: parent.absWidth,
      frameHeightMm: parent.absHeight,
      effectiveRadii,
      padding: {
        top: parent.paddingTop,
        right: parent.paddingRight,
        bottom: parent.paddingBottom,
        left: parent.paddingLeft,
      },
    };
  }

  /**
   * 부모 `FrameEngine`의 타원 shape와 외곽 크기·패딩 기하를 반환한다.
   *
   * 라인 타원 인셋(`computeEllipseLineInsetsMm`)의 배치 입력이다. 부모 프레임이
   * 없거나(`parentFrame` 미주입 — 스레드 tail 등) 사각형이면 `null`을 반환해
   * 호출자가 기존 직사각형 배치 경로를 그대로 쓰게 한다 (byte-identity).
   * `_getParentCornerGeometry`와 상호 배타다 (shape이면 모서리는 소비 무시).
   *
   * @returns 부모 타원 기하 (타원이 아니면 `null`)
   * @throws 없음
   */
  private _getParentEllipseGeometry(): {
    frameWidthMm: number;
    frameHeightMm: number;
    padding: FramePaddingMm;
  } | null {
    const parent = this._data.parentFrame;
    if (!parent) return null;
    if (!parent.isEllipse) return null;
    return {
      frameWidthMm: parent.absWidth,
      frameHeightMm: parent.absHeight,
      padding: {
        top: parent.paddingTop,
        right: parent.paddingRight,
        bottom: parent.paddingBottom,
        left: parent.paddingLeft,
      },
    };
  }

  /**
   * 부모 프레임의 모서리 둥글기 배치 입력 해시 키.
   *
   * `_computeLayoutInputHash`와 `_computePrefixHash`가 동일 키를 사용해야
   * 전체 캐시와 프리픽스 캐시가 일관되게 무효화되므로 단일 소스로 추출했다.
   * 반경·패딩·프레임 크기(라인 인셋의 전체 입력)를 모두 포함한다.
   *
   * @returns `"반경|패딩|폭x높이"` 키 (모서리가 없으면 빈 문자열 — 해시 무영향)
   * @throws 없음
   */
  private _getParentCornerRadiusHashKey(): string {
    const geo = this._getParentCornerGeometry();
    if (!geo) return "";
    const rKey = toCornerRadiusHashKey(geo.effectiveRadii);
    const { top, right, bottom, left } = geo.padding;
    return `${rKey}|${top},${right},${bottom},${left}|${geo.frameWidthMm}x${geo.frameHeightMm}`;
  }

  /**
   * 부모 프레임의 타원 shape 배치 입력 해시 키.
   *
   * `_getParentCornerRadiusHashKey`의 형제 — 타원 기하(`e|패딩|폭x높이`)만
   * 반환한다. `_getParentCornerGeometry`가 shape 우선으로 타원을 제외하므로
   * 두 키는 절대 동시에 비빈값이 되지 않는다 (상호 배타).
   *
   * @returns `"e|패딩|폭x높이"` 키 (타원이 아니면 빈 문자열 — 해시 무영향)
   * @throws 없음
   */
  private _getParentShapeHashKey(): string {
    const geo = this._getParentEllipseGeometry();
    if (!geo) return "";
    const { top, right, bottom, left } = geo.padding;
    return `e|${top},${right},${bottom},${left}|${toEllipseOverlayHashKey(geo.frameWidthMm, geo.frameHeightMm)}`;
  }

  /**
   * 라인의 mm 좌표를 계산하고 오버랩을 감지하여 파트를 구성한다.
   *
   * DOM은 생성하지 않는다. 모든 측정값과 산술은 **mm 단위**로 수행된다.
   *
   * 라인 rect의 top은 **per-line 누적 높이**(이전 라인들의 실제
   * `lineHeight` 합)를 사용하고, 높이는 **pending 폰트 크기**(이번 라인에
   * 배치될 글자들의 max fontSize 근사)를 사용한다. 이는 실제 렌더링
   * 위치(`genLineStyle` → `_getCumulativeLineTop`)와 오버랩 판정 위치를
   * 일치시킨다 — 인라인으로 큰 글자가 섞인 컬럼에서 라인이 실제보다
   * 위에 있다고 판정해 오버랩 회피가 어긋나는 것을 방지한다.
   * 인라인 fontSize 오버라이드가 없는 문단에서는 누적 top이
   * `lineIndex × lineHeight`(균일)와 동일하므로 기존 결과와 정확히
   * 일치한다.
   *
   * @example
   * // 문단 fontSize 4mm, lineGap 1.25, 이전 라인 2개가 6mm 인라인 포함:
   * // cumulativeTopMm = 6 × 1.25 × 2 = 15, pendingMaxFontSizeMm = 4
   * // → lineTopMm = absTop + alignOffset + 15 (균일 가정이면 2 × 5 = 10 — 어긋남)
   *
   * @param columnIndex - 현재 컬럼 인덱스 (`_columnWidths` 조회용)
   * @param isFirstInColumn - 첫 번째 라인 여부 (firstOfText 플래그 설정용)
   * @param isFirstOfBlock - `\n` 직후 첫 라인 여부 (firstOfBlock 플래그 + 들여쓰기용)
   * @param alignOffsetMm - verticalAlign 오프셋 (mm)
   * @param cumulativeTopMm - 이전 라인들의 확정 높이 누적합 (mm). 균일 경로에서는 `lineIndex × lineHeight`
   * @param pendingMaxFontSizeMm - 이번 라인 rect 높이 산출용 max fontSize 근사 (mm). 균일 경로에서는 문단 기본 fontSize
   * @param startRunInlineStyle - 이번 라인에 먼저 배치될 런의 인라인 스타일 (자유 영역 필터 기준치 산출용)
   * @returns cover=true면 라인 전체가 덮임, overflow=true면 컬럼 높이 초과
   */
  private _getBlockParagraphStyle(blockIdx?: number): ParagraphStyle {
    const base = this.effectiveParagraphStyle;
    if (!this._paragraphs || blockIdx === undefined) return base;
    const cached = this._blockEffectivePsCache[blockIdx];
    if (cached !== undefined) return cached;
    const resolved = resolveBlockParagraphStyle(base, this._paragraphs[blockIdx], this._namedStyles);
    this._blockEffectivePsCache[blockIdx] = resolved;
    return resolved;
  }

  /**
   * 문단 인덱스의 유효 문단 속성(상속·명명 스타일·블록 주입 병합 단일 소스)을
   * 반환한다. 각주 hanging indent(`measureFootnoteWithEngine` 2-pass)가 마커
   * 폭을 블록별 유효 들여쓰기에 합산할 때 소비한다 — 명명 문단 스타일의
   * 들여쓰기와 조합되어야 마커 폭 자동 맞춤이 이중 적용되지 않는다.
   *
   * @param blockIndex - 문단 블록 인덱스(`\n` 경계 순서)
   * @returns 유효 `ParagraphStyle`
   * @throws 없음
   */
  public getBlockEffectiveParagraphStyle(blockIndex: number): ParagraphStyle {
    return this._getBlockParagraphStyle(blockIndex);
  }

  private _getBlockBaseFontSize(blockIdx?: number): number {
    if (!this._paragraphs || blockIdx === undefined) return this.effectiveTextStyle.fontSize!;
    return resolveBlockTextStylePatch(this._paragraphs[blockIdx], this._namedStyles)?.fontSize
      ?? this.effectiveTextStyle.fontSize!;
  }

  private _invalidateListMarkerCaches(): void {
    this._resolvedListMarkersCache = null;
    this._finalNamedListStates.clear();
    this._blockListGeometryCache.clear();
  }

  public getUsedListNames(): ReadonlySet<string> {
    const names = new Set<string>();
    const addName = (ls: ParagraphStyle["listStyle"]) => {
      if (!ls || ls.type === "none") return;
      const trimmed = ls.listName?.trim();
      if (trimmed) names.add(trimmed);
    };
    addName(this.effectiveParagraphStyle.listStyle);
    if (this._data.styleName) {
      addName(this._getBlockParagraphStyle(0).listStyle);
    }
    if (this._paragraphs) {
      for (let i = 0; i < this._paragraphs.length; i++) {
        const blk = this._paragraphs[i]!;
        if (blk.paragraphStyle?.listStyle !== undefined) {
          addName(blk.paragraphStyle.listStyle);
        }
        if (blk.styleName) {
          addName(this._getBlockParagraphStyle(i).listStyle);
        }
      }
    }
    return names;
  }

  public setExternalListSeeds(seeds: ReadonlyMap<string, ListCounterState> | null): boolean {
    const used = this.getUsedListNames();
    let filtered: Map<string, ListCounterState> | null = null;
    if (seeds && seeds.size > 0 && used.size > 0) {
      for (const name of used) {
        const st = seeds.get(name);
        if (st) {
          if (!filtered) filtered = new Map();
          filtered.set(name, cloneListCounterState(st));
        }
      }
    }
    if (areListCounterSeedMapsEqual(this._externalListSeeds, filtered)) {
      return false;
    }
    this._externalListSeeds = filtered;
    this._invalidateListMarkerCaches();
    this._dirty = true;
    return true;
  }

  public getFinalNamedListStates(): ReadonlyMap<string, ListCounterState> {
    if (this._resolvedListMarkersCache === null && this._hasAnyListStyle()) {
      this._getResolvedListMarkers();
    }
    return this._finalNamedListStates;
  }

  private _getListSeedHashKey(): string | undefined {
    if (!this._externalListSeeds || this._externalListSeeds.size === 0) return undefined;
    const entries = [...this._externalListSeeds.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => [k, v.counters, v.levelTypes, v.prevLevel]);
    return JSON.stringify(entries);
  }

  private _hasAnyListStyle(): boolean {
    if (this.effectiveParagraphStyle.listStyle !== undefined) return true;
    if (this._data.styleName && this._getBlockParagraphStyle(0).listStyle !== undefined) return true;
    if (!this._paragraphs) return false;
    for (let i = 0; i < this._paragraphs.length; i++) {
      const blk = this._paragraphs[i]!;
      if (blk.paragraphStyle?.listStyle !== undefined) return true;
      if (blk.styleName && this._getBlockParagraphStyle(i).listStyle !== undefined) {
        return true;
      }
    }
    return false;
  }

  private _getResolvedListMarkers(): (ResolvedBlockListMarker | undefined)[] {
    if (this._resolvedListMarkersCache !== null) return this._resolvedListMarkersCache;
    if (!this._hasAnyListStyle()) {
      this._resolvedListMarkersCache = [];
      this._finalNamedListStates.clear();
      return this._resolvedListMarkersCache;
    }
    const count = this.plainText.length > 0 ? this.plainText.split("\n").length : 1;
    const { markers, finalNamedStates } = computeBlockListMarkersWithState(count, (bi) => {
      const blk = this._paragraphs?.[bi];
      const ls = this._getBlockParagraphStyle(bi).listStyle;
      if (!ls || ls.startAt === undefined) return ls;
      if (blk?.paragraphStyle?.listStyle?.startAt !== undefined) return ls;
      if (bi > 0) {
        const prevBlk = this._paragraphs?.[bi - 1];
        const prevLs = this._getBlockParagraphStyle(bi - 1).listStyle;
        if (
          prevLs?.startAt === ls.startAt &&
          prevBlk?.paragraphStyle?.listStyle?.startAt === undefined &&
          prevBlk?.styleName === blk?.styleName
        ) {
          const { startAt: _omit, ...rest } = ls;
          return rest;
        }
      }
      return ls;
    }, this._externalListSeeds ?? undefined);
    this._resolvedListMarkersCache = markers;
    this._finalNamedListStates = finalNamedStates;
    return markers;
  }

  private _resolveListMarkerStyle(blockIndex: number, markerOverride?: Partial<TextStyle>): TextInlineStyle {
    const firstRunStyle = this.contents[blockIndex]?.[0]?.textInlineStyle;
    const blockTsPatch = this._paragraphs ? resolveBlockTextStylePatch(this._paragraphs[blockIndex], this._namedStyles) : undefined;
    const effTs = this.effectiveTextStyle;

    const fontFamily = markerOverride?.fontFamily ?? firstRunStyle?.fontFamily ?? blockTsPatch?.fontFamily ?? effTs.fontFamily;
    const fontSize = markerOverride?.fontSize ?? firstRunStyle?.fontSize ?? blockTsPatch?.fontSize ?? effTs.fontSize;
    const fontWeight = markerOverride?.fontWeight ?? firstRunStyle?.fontWeight ?? blockTsPatch?.fontWeight ?? effTs.fontWeight;
    const fontStyle = markerOverride?.fontStyle ?? firstRunStyle?.fontStyle ?? blockTsPatch?.fontStyle ?? effTs.fontStyle;
    const color = markerOverride?.color ?? firstRunStyle?.color ?? blockTsPatch?.color ?? effTs.color;
    const widthRatio = markerOverride?.widthRatio ?? firstRunStyle?.widthRatio ?? blockTsPatch?.widthRatio ?? effTs.widthRatio;
    const letterSpacing = markerOverride?.letterSpacing ?? firstRunStyle?.letterSpacing ?? blockTsPatch?.letterSpacing ?? effTs.letterSpacing;
    const spaceRatio = markerOverride?.spaceRatio ?? firstRunStyle?.spaceRatio ?? blockTsPatch?.spaceRatio ?? effTs.spaceRatio;

    return {
      ...(fontFamily !== undefined && { fontFamily }),
      ...(fontSize !== undefined && { fontSize }),
      ...(fontWeight !== undefined && { fontWeight }),
      ...(fontStyle !== undefined && { fontStyle }),
      ...(color !== undefined && { color }),
      ...(widthRatio !== undefined && { widthRatio }),
      ...(letterSpacing !== undefined && { letterSpacing }),
      ...(spaceRatio !== undefined && { spaceRatio }),
    };
  }

  private _getBlockListGeometry(blockIndex: number) {
    if (!this._hasAnyListStyle()) return null;
    if (this._blockListGeometryCache.has(blockIndex)) {
      return this._blockListGeometryCache.get(blockIndex) ?? null;
    }
    const markers = this._getResolvedListMarkers();
    const resolved = markers[blockIndex];
    if (!resolved) {
      this._blockListGeometryCache.set(blockIndex, null);
      return null;
    }
    const effPs = this._getBlockParagraphStyle(blockIndex);
    const ls = resolved.config;
    const style = this._resolveListMarkerStyle(blockIndex, ls.markerStyle);
    const charWidths: number[] = new Array(resolved.text.length);
    let width = 0;
    for (let i = 0; i < resolved.text.length; i++) {
      const sw = this.getCharWidths(resolved.text[i]!, style).swidth;
      charWidths[i] = sw;
      width += sw;
    }
    const textAlign = effPs.textAlign ?? DEFAULT_TEXT_ALIGN;
    const isCenterOrRight = textAlign === 'center' || textAlign === 'right';
    const indentUnitMm = Math.max(0, ls.indentMm ?? DEFAULT_LIST_INDENT_MM);
    const gapMm = Math.max(0, ls.gapMm ?? DEFAULT_LIST_GAP_MM);
    const slotWidthMm = Math.max(indentUnitMm, width + gapMm);
    const listBaseIndentMm = isCenterOrRight ? 0 : (resolved.level * indentUnitMm + slotWidthMm);
    const markerReserveMm = isCenterOrRight ? (width + gapMm) : 0;
    const markerAlign = ls.markerAlign ?? DEFAULT_LIST_MARKER_ALIGN;
    const geo = {
      text: resolved.text,
      width,
      charWidths,
      style,
      indentUnitMm,
      gapMm,
      slotWidthMm,
      listBaseIndentMm,
      markerReserveMm,
      markerAlign,
      isCenterOrRight,
    };
    this._blockListGeometryCache.set(blockIndex, geo);
    return geo;
  }

  /**
   * 빈 목록 문단 줄에서 커서가 위치해야 할 컬럼 상대 X 좌표(mm)를 반환한다.
   * 마커가 없는 일반 줄이면 `null`을 반환해 호출자의 기존 정렬 폴백에 위임한다.
   */
  public getEmptyLineCaretXMm(columnIndex: number, lineIndex: number): number | null {
    const line = this.columnContents[columnIndex]?.[lineIndex];
    if (!line || line.firstOfBlock !== true || line.listMarker === undefined) return null;
    const listGeo = this._getBlockListGeometry(line.blockIndex ?? 0);
    if (!listGeo) return null;
    if (!listGeo.isCenterOrRight) {
      if (line.parts.length > 0) {
        return line.parts[0]!.left;
      }
      if (listGeo.markerAlign === "right") {
        return line.listMarker.x + listGeo.width + listGeo.gapMm;
      }
      if (listGeo.markerAlign === "center") {
        return line.listMarker.x + (listGeo.slotWidthMm + listGeo.gapMm + listGeo.width) / 2;
      }
      return line.listMarker.x + listGeo.slotWidthMm;
    }
    const effPs = this._getBlockParagraphStyle(line.blockIndex ?? 0);
    if (effPs.textAlign === "right") {
      return line.listMarker.x + listGeo.width;
    }
    return line.listMarker.x + listGeo.width + listGeo.gapMm;
  }

  private _hasVariableLineMetrics(): boolean {
    const baseFontSizeMmForPending = this.fontSize;
    const effPs = this.effectiveParagraphStyle;
    const effLineGapMode = effPs.lineGapMode ?? DEFAULT_LINE_GAP_MODE;
    if ((effPs.spaceBefore ?? 0) > 0 || (effPs.spaceAfter ?? 0) > 0) return true;
    if (this._paragraphs && this._paragraphs.length > 0) return true;
    return effLineGapMode !== "fixed" && this._contents.some(
      (line) => line.some((run) => (run.textInlineStyle?.fontSize ?? baseFontSizeMmForPending) > baseFontSizeMmForPending),
    );
  }

  /**
   * 컬럼의 본문 높이(mm). 각주 영역이 본문 하단을 점유하면 컬럼별 높이 제한을
   * 반환하고, 미설정 시 프레임 높이를 그대로 반환한다 (기존 동작 byte-identical).
   * 렌더 경로(paragraph-canvas·paragraph-print)가 수직 정렬의 기준 높이로 소비한다 —
   * 배치와 같은 단일 소스를 렌더가 읽어 각주 밴드 위로 본문이 침범하지 않게 한다.
   */
  public _bodyColumnHeightMm(columnIndex: number): number {
    const limit = this._columnBodyHeightMm?.[columnIndex];
    if (limit !== undefined) return Math.max(0, limit);
    return this._inheritStyle?.parentHeight ?? 0;
  }

  /**
   * 배치 패스·라인 경계 walk이 공유하는 컬럼 배치 가능 높이.
   * `_layoutColumnsPass`의 라인 생성(`_createLineWithParts`)과
   * `_cursorLineWalk`의 isoverflow 판정이 이 단일 산식을 소비한다.
   * 제한이 0(각주 영역이 컬럼 전체 점유)이면 `Number.NEGATIVE_INFINITY`(어떤 라인도
   * 배치 불가), 제한 미설정이고 부모 높이도 없으면 `Number.POSITIVE_INFINITY`
   * (무제한 — 오버플로 없음). 렌더 경로(paragraph-canvas·paragraph-print)가
   * 오버플로 경계로 소비해 배치와 같은 경계를 공유한다.
   */
  public _effectiveColumnHeightMm(columnIndex: number): number {
    const limit = this._columnBodyHeightMm?.[columnIndex];
    if (limit !== undefined) {
      const h = Math.max(0, limit);
      return h > 0 ? h + (this._lineHeight - this.fontSize) : Number.NEGATIVE_INFINITY;
    }
    const parentHeight = this._inheritStyle?.parentHeight ?? 0;
    return parentHeight > 0 ? parentHeight + (this._lineHeight - this.fontSize) : Number.POSITIVE_INFINITY;
  }

  /**
   * 수직 정렬 계산의 컬럼 진입점 — 각주 높이 제한 컬럼에서는 본문 한계를
   * 기준으로 alignOffset/lineExtraGap을 산출한다 (기존 경로 byte-identical).
   */
  private _columnVerticalLayoutMmAt(
    column: TextLineData[],
    columnIndex: number,
    baseFontSizeMm: number,
  ): { alignOffsetMm: number; lineExtraGapMm: number } {
    const effHeight = this._effectiveColumnHeightMm(columnIndex);
    const layoutHeight = effHeight === Number.NEGATIVE_INFINITY ? 0 : effHeight;
    return this._computeColumnVerticalLayoutMm(column, layoutHeight, baseFontSizeMm, this._bodyColumnHeightMm(columnIndex));
  }

  private _createLineWithParts(
    columnIndex: number,
    isFirstInColumn: boolean,
    isFirstOfBlock: boolean,
    alignOffsetMm: number,
    cumulativeTopMm: number,
    pendingMaxFontSizeMm: number,
    startRunInlineStyle?: TextInlineStyle,
    blockIndex: number = 0,
    isFirstLineInColumn: boolean = false,
    allowCoverListMarker: boolean = false,
  ): {
    cover: boolean;
    overflow: boolean;
    partWidths: number[];
    lineData: TextLineData;
    markerReserveMm: number;
  } {
    const columnLeftMm = this.columnLeftOffset(columnIndex);
    const lineLeftMm = this._data.parentAbsRect.absLeft + columnLeftMm;
    const effPs = this._getBlockParagraphStyle(blockIndex);
    const spaceBeforeMm = isFirstOfBlock && !isFirstLineInColumn ? Math.max(0, effPs.spaceBefore ?? 0) : 0;
    const lineTopMm = this._data.parentAbsRect.absTop + alignOffsetMm + cumulativeTopMm + spaceBeforeMm;
    const lineWidthMm = this._columnWidths[columnIndex];
    const lineGap = effPs.lineGap ?? DEFAULT_LINE_GAP;
    const lineGapMode = effPs.lineGapMode ?? DEFAULT_LINE_GAP_MODE;
    const lineHeightMm = computeLineHeightMm(lineGap, lineGapMode, pendingMaxFontSizeMm);

    const lineRectMm: MmRect = mmRectFromOriginSize(lineLeftMm, lineTopMm, lineWidthMm, lineHeightMm);

    const { cover, textWrapParts } = this._detectTextWrapWithCache(lineRectMm);

    const effectiveColumnHeight = this._effectiveColumnHeightMm(columnIndex);
    const isOverflow = cumulativeTopMm + spaceBeforeMm + lineHeightMm > effectiveColumnHeight + 1e-6;

    if (cover) {
      const lineData: TextLineData = {
        firstOfText: isFirstInColumn,
        firstOfBlock: isFirstOfBlock,
        parts: [],
        ...(this._paragraphs !== undefined && { blockIndex }),
        ...(spaceBeforeMm > 0 && { spaceBefore: spaceBeforeMm }),
      };
      return { cover: true, overflow: isOverflow, partWidths: [], lineData, markerReserveMm: 0 };
    }

    const freeRegions = this._computeFreeRegions(lineWidthMm, textWrapParts);

    // 부모 프레임 외곽 경계(모서리/타원) 현(chord) 인셋 — 경계가 없으면 0을
    // 유지해 아래 기존 들여쓰기 경로를 그대로 쓴다 (byte-identity). 줄의 세로
    // 잉크 밴드는 렌더링 top(alignOffset + cumulative + spaceBefore) 기준으로 평가한다.
    const cornerGeo = this._getParentCornerGeometry();
    const ellipseGeo = cornerGeo === null ? this._getParentEllipseGeometry() : null;
    let cornerLeftInsetMm = 0;
    let cornerRightInsetMm = 0;
    if (cornerGeo) {
      const glyphHeightMm = Math.min(lineHeightMm, Math.max(this.fontSize, pendingMaxFontSizeMm));
      const cornerInsets = computeCornerLineInsetsMm({
        frameWidthMm: cornerGeo.frameWidthMm,
        frameHeightMm: cornerGeo.frameHeightMm,
        effectiveRadii: cornerGeo.effectiveRadii,
        padding: cornerGeo.padding,
        columnLeftOffsetMm: columnLeftMm,
        columnWidthMm: lineWidthMm,
        lineRelTopMm: alignOffsetMm + cumulativeTopMm + spaceBeforeMm,
        glyphHeightMm,
      });
      cornerLeftInsetMm = cornerInsets.leftInsetMm;
      cornerRightInsetMm = cornerInsets.rightInsetMm;
    } else if (ellipseGeo) {
      const glyphHeightMm = Math.min(lineHeightMm, Math.max(this.fontSize, pendingMaxFontSizeMm));
      const ellipseInsets = computeEllipseLineInsetsMm({
        frameWidthMm: ellipseGeo.frameWidthMm,
        frameHeightMm: ellipseGeo.frameHeightMm,
        padding: ellipseGeo.padding,
        columnLeftOffsetMm: columnLeftMm,
        columnWidthMm: lineWidthMm,
        lineRelTopMm: alignOffsetMm + cumulativeTopMm + spaceBeforeMm,
        glyphHeightMm,
      });
      cornerLeftInsetMm = ellipseInsets.leftInsetMm;
      cornerRightInsetMm = ellipseInsets.rightInsetMm;
    }

    const fontSize = this._getBlockBaseFontSize(blockIndex);
    const listGeo = this._getBlockListGeometry(blockIndex);
    const leftIndentMm = Math.max(0, effPs.leftIndent ?? 0) + (listGeo?.listBaseIndentMm ?? 0);
    const rightIndentMm = Math.max(0, effPs.rightIndent ?? 0);
    const firstLineDeltaMm = listGeo !== null
      ? 0
      : (isFirstOfBlock ? (effPs.firstLineIndent ?? 0) : 0);
    const totalLeftInsetMm = Math.max(0, leftIndentMm + firstLineDeltaMm);

    let adjustedFreeRegions = freeRegions;
    if (cornerLeftInsetMm > 0 || cornerRightInsetMm > 0) {
      // 둥근 모서리 인셋 경로 — 단락 들여쓰기(leftIndent/rightIndent/firstLineIndent)와
      // 코너 인셋을 합산해 가용 영역을 축소한다. 첫 파트는 firstLineIndent를 포함하고
      // 이후 파트는 leftIndent 기준으로 시작을 클램프한다(기존 general 경로와 동일 구조).
      // 남은 폭이 minCharWidthMm보다 작으면 아래 usableRegions 필터에서 전부 제외되어
      // cover: true로 건너뛴다(_layoutColumnsPass의 빈 줄 전진 루프가 처리).
      const cornerMaxX = Math.max(0, lineWidthMm - cornerRightInsetMm - rightIndentMm);
      const cornerMinX = Math.min(
        Math.max(0, cornerLeftInsetMm + leftIndentMm + firstLineDeltaMm),
        cornerMaxX,
      );
      const indentedRegions: FreeRegion[] = [];
      let appliedFirstRegion = false;
      for (const r of freeRegions) {
        const rStart = !appliedFirstRegion
          ? Math.max(r.start, cornerMinX)
          : Math.max(r.start, cornerLeftInsetMm + leftIndentMm);
        const rEnd = Math.min(r.end, cornerMaxX);
        appliedFirstRegion = true;
        if (rEnd > rStart) {
          indentedRegions.push({ start: rStart, end: rEnd });
        }
      }
      adjustedFreeRegions = indentedRegions;
    } else if (leftIndentMm === 0 && rightIndentMm === 0 && (effPs.firstLineIndent === undefined || effPs.firstLineIndent >= 0)) {
      if (totalLeftInsetMm > 0) {
        adjustedFreeRegions = freeRegions.map((r, i) =>
          i === 0 ? { start: r.start + totalLeftInsetMm, end: r.end } : r,
        );
      }
    } else {
      const minX = totalLeftInsetMm;
      const maxX = Math.max(minX, lineWidthMm - rightIndentMm);
      adjustedFreeRegions = freeRegions.map((r, i) => ({
        start: i === 0 ? Math.max(r.start, minX) : Math.max(r.start, leftIndentMm),
        end: Math.min(r.end, maxX),
      }));
    }

    const regionFilterFs = startRunInlineStyle?.fontSize ?? fontSize;
    const regionFilterWr = startRunInlineStyle?.widthRatio ?? this.widthRatio;
    const regionFilterLs = startRunInlineStyle?.letterSpacing ?? this.effectiveTextStyle.letterSpacing!;
    const minCharWidthMm = regionFilterWr * regionFilterFs + regionFilterLs * regionFilterFs;
    const markerReserveForFilter = (isFirstOfBlock && listGeo !== null) ? listGeo.markerReserveMm : 0;
    const usableRegions = adjustedFreeRegions.filter((r, i) =>
      r.end - r.start >= minCharWidthMm + (i === 0 ? markerReserveForFilter : 0),
    );

    /** 첫 블록 줄(`isFirstOfBlock`)에 대한 목록 마커 데이터를 산출한다 (빈 줄·오버플로우 줄 포함). */
    const buildLineListMarker = (): TextListMarkerData | undefined => {
      if (!isFirstOfBlock || listGeo === null) return undefined;
      const fallbackStart = Math.max(0, cornerLeftInsetMm + totalLeftInsetMm);
      const fallbackEnd = Math.max(fallbackStart, lineWidthMm - cornerRightInsetMm - rightIndentMm);
      const rStart = usableRegions[0]?.start ?? fallbackStart;
      const rEnd = usableRegions[0]?.end ?? fallbackEnd;
      let markerX: number;
      if (!listGeo.isCenterOrRight) {
        if (listGeo.markerAlign === 'right') {
          markerX = rStart - listGeo.gapMm - listGeo.width;
        } else if (listGeo.markerAlign === 'center') {
          markerX = rStart - listGeo.slotWidthMm + (listGeo.slotWidthMm - listGeo.gapMm - listGeo.width) / 2;
        } else {
          markerX = rStart - listGeo.slotWidthMm;
        }
      } else if (effPs.textAlign === 'right') {
        markerX = Math.max(rStart, rEnd - listGeo.width);
      } else {
        markerX = rStart + Math.max(0, (rEnd - rStart) - listGeo.width) / 2;
      }
      return {
        text: listGeo.text,
        x: markerX,
        width: listGeo.width,
        charWidths: listGeo.charWidths,
        style: listGeo.style,
      };
    };

    if (usableRegions.length === 0) {
      const emptyMarker = allowCoverListMarker ? buildLineListMarker() : undefined;
      const lineData: TextLineData = {
        firstOfText: isFirstInColumn,
        firstOfBlock: isFirstOfBlock,
        parts: [],
        ...((this._paragraphs !== undefined || listGeo !== null) && { blockIndex }),
        ...(spaceBeforeMm > 0 && { spaceBefore: spaceBeforeMm }),
        ...(emptyMarker !== undefined && { listMarker: emptyMarker }),
      };
      return { cover: true, overflow: isOverflow, partWidths: [], lineData, markerReserveMm: 0 };
    }

    const parts: TextPartData[] = usableRegions.map((region, i) => ({
      content: [],
      left: i === 0 ? region.start : region.start - usableRegions[i - 1].end,
      width: region.end - region.start,
    }));

    const partWidths = usableRegions.map((r) => r.end - r.start);
    const listMarker = buildLineListMarker();

    const lineData: TextLineData = {
      firstOfText: isFirstInColumn,
      firstOfBlock: isFirstOfBlock,
      parts,
      ...((this._paragraphs !== undefined || listGeo !== null) && { blockIndex }),
      ...(spaceBeforeMm > 0 && { spaceBefore: spaceBeforeMm }),
      ...(listMarker !== undefined && { listMarker }),
    };

    return {
      cover: false,
      overflow: isOverflow,
      partWidths,
      lineData,
      markerReserveMm: (isFirstOfBlock && listGeo !== null) ? listGeo.markerReserveMm : 0,
    };
  }

  /**
   * 구조 측정. `_columnWidths`, `_gaps`, `_lineHeight`는 `data` 세터에서
   * 이미 초기화되어 있으므로 여기서는 컬럼 수 검사만 수행한다.
   * 내부 전용. `layoutStructure()`에서만 호출된다.
   */
  private _initStructureAndMeasureColumns(): void {
    if (this.columnCount < 1) return;
  }

  /**
   * `textContent`를 `_contents`(라인 × 런)로 파싱한다.
   * `layoutText()` 호출 시 `textContent`가 변경되었을 수 있으므로
   * 매번 다시 파싱하여 최신 텍스트를 반영한다.
   *
   * 콘텐츠는 하나의 연속 텍스트 흐름이다. 런(`TextInlineData`) 경계는
   * 라인 경계와 무관하므로, 먼저 전체 흐름을 (런 누적, 문자) 시퀀스로
   * 펼친 뒤 `\n` 기준으로 라인을 분리한다. 런이 `\n`을 가로지르면
   * 양쪽 라인으로 분할된다.
   */
  private _parseContents(): void {
    const styles = this._namedStyles;
    const paragraphs = this._paragraphs;
    if (
      this._parsedContentsCache !== null &&
      this._parsedContentsCache.textContent === this._textContent &&
      this._parsedContentsCache.styles === styles &&
      this._parsedContentsCache.paragraphs === paragraphs
    ) {
      this._contents = this._parsedContentsCache.contents;
      return;
    }

    const rawContents = !Array.isArray(this._textContent) ? [{ content: this._textContent }] : this._textContent;

    const sharedEntry = Array.isArray(this._textContent)
      ? TextFrameEngine._PARSED_CONTENTS_BY_REF.get(this._textContent)
      : undefined;
    if (sharedEntry !== undefined && sharedEntry.styles === styles && sharedEntry.paragraphs === paragraphs) {
      this._contents = sharedEntry.contents;
      this._parsedContentsCache = { textContent: this._textContent, styles, paragraphs, contents: sharedEntry.contents };
      return;
    }

    this._contents = [];
    let curLine: TextInlineData[] = [];
    let curRun: TextInlineData | null = null;
    let lastCh = "";
    let blockIdx = 0;
    let blockTextPatch = resolveBlockTextStylePatch(paragraphs?.[0], styles);

    for (const c of rawContents) {
      const characterStyleName = typeof c === "string" ? undefined : c.characterStyleName;
      const rawStyle = typeof c === "string" ? undefined : c.textInlineStyle;
      const variable = typeof c === "string" ? undefined : c.variable;
      const dataFieldName = typeof c === "string" ? undefined : c.dataFieldName;
      const footnoteId = typeof c === "string" ? undefined : c.footnoteId;
      const endnoteId = typeof c === "string" ? undefined : c.endnoteId;
      const crossReferenceId = typeof c === "string" ? undefined : c.crossReferenceId;
      const indexMarkerIds = typeof c === "string" ? undefined : c.indexMarkerIds;
      const textAnchorId = typeof c === "string" ? undefined : c.textAnchorId;
      const tokenFields = typeof c === "string" ? undefined : c;
      const isAtomic = hasAtomicTokenFields(tokenFields);
      const content = typeof c === "string" ? c : c.content;
      if (isAtomic) curRun = null;
      let style = resolveRunCharacterStyle(characterStyleName, rawStyle, styles, blockTextPatch);
      if (
        (footnoteId !== undefined || endnoteId !== undefined) &&
        this._footnoteContext !== undefined
      ) {
        const noteOpts =
          endnoteId !== undefined
            ? (this._footnoteContext.endnoteOptions ?? DEFAULT_ENDNOTE_OPTIONS)
            : this._footnoteContext.options;
        const refCharName = noteOpts.referenceCharacterStyleName;
        if (refCharName && !characterStyleName) {
          style = resolveRunCharacterStyle(refCharName, rawStyle, styles, blockTextPatch);
        }
        const pos = noteOpts.referencePosition;
        if (pos === "superscript" || pos === "subscript") {
          const baseFs = style?.fontSize ?? this.effectiveTextStyle.fontSize ?? DEFAULT_FONT_SIZE;
          style = {
            ...(style ?? {}),
            fontSize: baseFs * NOTE_REFERENCE_SIZE_RATIO,
            baselineShift:
              pos === "superscript" ? baseFs * NOTE_REFERENCE_BASELINE_RATIO : -(baseFs * NOTE_REFERENCE_BASELINE_RATIO),
          };
        }
      }
      for (const ch of content) {
        lastCh = ch;
        if (ch === "\n") {
          this._contents.push(curLine);
          curLine = [];
          curRun = null;
          blockIdx = this._contents.length;
          blockTextPatch = resolveBlockTextStylePatch(paragraphs?.[blockIdx], styles);
          style = resolveRunCharacterStyle(characterStyleName, rawStyle, styles, blockTextPatch);
          continue;
        }
        const prev = curLine[curLine.length - 1];
        const prevIsAtomic = hasAtomicTokenFields(prev);
        const canMerge =
          !isAtomic &&
          !prevIsAtomic &&
          curRun !== null &&
          prev === curRun &&
          inlineStyleEqual(prev.textInlineStyle, style);
        if (canMerge) {
          prev.content += ch;
        } else {
          curRun = {
            content: ch,
            textInlineStyle: style,
            ...(variable !== undefined && { variable }),
            ...(dataFieldName !== undefined && { dataFieldName }),
            ...(footnoteId !== undefined && { footnoteId }),
            ...(endnoteId !== undefined && { endnoteId }),
            ...(crossReferenceId !== undefined && { crossReferenceId }),
            ...(indexMarkerIds !== undefined && indexMarkerIds.length > 0 && { indexMarkerIds }),
            ...(textAnchorId !== undefined && { textAnchorId }),
          };
          curLine.push(curRun);
        }
      }
      if (isAtomic) curRun = null;
    }
    if (curLine.length > 0 || lastCh === "\n") this._contents.push(curLine);

    if (Array.isArray(this._textContent)) {
      TextFrameEngine._PARSED_CONTENTS_BY_REF.set(this._textContent, { styles, paragraphs, contents: this._contents });
    }
    this._parsedContentsCache = { textContent: this._textContent, styles, paragraphs, contents: this._contents };
  }

  /**
   * 문자 단위 줄바꿈 렌더링을 실행한다. `layoutStructure()`가 먼저 호출되어
   * 구조 데이터가 준비되어 있어야 한다.
   * 내부 전용. `layoutText()`에서만 호출된다.
   */
  private _layoutTextIntoColumns(): void {
    if (this.columnCount < 1) return;

    // A-9/A-7: 배치 사이클 시작 — 이전 배치의 walk 캐시는 무효다.
    // `_captureThreadTail`(배치 중, 캐시 저장 직전)이 walk를 소비하므로
    // stale walk를 읽으면 tail이 이전 배치 기준이 된다 (verify-virtualization
    // K3 실측 결함 — Q 삽입 후 head tail이 stale walk에서 산출됨).
    this._cursorLineWalkCache = null;

    // 배치 캐시 키는 clamp를 제외한 **기본 입력**이다. clamp는 StoryEngine이
    // 경계 교정 시 잠깐 심는 일회성 상한이라 소모되지만, 그 결과(교정된
    // columnContents/tail)는 committed 상태다. 캐시 키에 clamp를 넣으면
    // 소모 직후의 render-path layoutText(무clamp)가 캐시 미스로 재배치되어
    // 앞 프레임이 밀어낸 글자를 되가져와 다음 프레임과 **중복**된다
    // (실측: 경계 '(' 가 양쪽 프레임에 동시 표시). pending clamp가 있으면
    // 아래에서 캐시를 우회해 반드시 clamp를 적용한 새 배치를 만든다.
    const baseHash = this._computeLayoutInputHash();
    const pendingClamp = this._tailClampFrom >= 0;
    if (!pendingClamp && this._layoutCache && this._layoutCache.hash === baseHash) {
      this._columnContents = this._layoutCache.columnContents;
      this._overflow = this._layoutCache.overflow;
      this._overflowContentFrom = this._layoutCache.overflowContentFrom;
      this._tailClampFrom = this._layoutCache.tailClampFrom;
      this._overlayRectsMm = null;
      // R-T2 same-ref 게이트: 해시 일치 + textContent 참조까지 동일하면
      // 배치된 inlineStyles가 소스 런 스타일과 이미 일치한다 — 재매핑
      // (_refreshInlineStylesOnly, O(placed) 스트림 소비 + deco 재계산)은
      // no-op이므로 생략한다. effective 스타일 참조도 함께 비교한다 — 문단
      // 레벨 스타일 변경(해시 무영향 필드: 굵기·색상·장식 플래그)은 effective
      // 게터가 새 병합 객체를 만들어 참조가 바뀌므로, 이 비교가 그 경우
      // 재매핑(장식선 색상 등 재계산)을 강제한다. 참조가 다르면 기존 경로대로
      // 재매핑하고, 참조 미저장 캐시도 안전 폴백으로 재매핑한다.
      if (this._layoutCache.textContentRef !== this._textContent
        || this._layoutCache.effTextStyleRef !== this.effectiveTextStyle
        || this._layoutCache.effParagraphStyleRef !== this.effectiveParagraphStyle
        || this._layoutCache.stylesRef !== this._namedStyles
        || this._layoutCache.paragraphsRef !== this._paragraphs) {
        this._refreshInlineStylesOnly();
      }
      this._caretHint = undefined;
      return;
    }

    const verticalAlign = this.effectiveParagraphStyle.verticalAlign!;
    const caretOffset = this._caretHint;
    if (
      !pendingClamp &&
      caretOffset !== undefined && caretOffset > 0 &&
      this._prefixCache !== null &&
      verticalAlign !== 'center' && verticalAlign !== 'bottom' && verticalAlign !== 'justify'
    ) {
      const cachedCaret = this._prefixCache.caretOffset;
      const prefixHash = this._computePrefixHash(cachedCaret);
      if (this._prefixCache.hash === prefixHash) {
        this._applyPrefixCache(caretOffset);
        this._caretHint = undefined;
        return;
      }
    }

    this._columnContents = [];
    this._overflow = 0;
    this._overlayRectsMm = null;
    this._parseContents();

    const baseFontSizeMm = this.fontSize;

    this._layoutColumnsPass(new Array(this.columnCount).fill(0));

    // verticalAlign('center'/'bottom'/'justify') 이동 후 라인의 세로 위치가 바뀌면
    // 오버랩 및 부모 프레임 코너 현(chord) 인셋도 달라져 재배치가 필요하다.
    // ('top'이면 alignOffsets/lineExtraGaps가 모두 0이므로 2차 패스가 불필요하다.)
    if (verticalAlign === 'center' || verticalAlign === 'bottom' || verticalAlign === 'justify') {
      let prevLineExtraGaps: number[] = new Array(this.columnCount).fill(0);
      for (let iter = 0; iter < 3; iter++) {
        const layouts = this._columnContents.map((column, colIdx) =>
          this._columnVerticalLayoutMmAt(column, colIdx, baseFontSizeMm),
        );
        const alignOffsetsMm = layouts.map(l => l.alignOffsetMm);
        const lineExtraGapsMm = layouts.map(l => l.lineExtraGapMm);
        if (alignOffsetsMm.every(o => o === 0) && lineExtraGapsMm.every(g => g === 0)) break;

        const prevLineCounts = this._columnContents.map(c => c.length);
        this._layoutColumnsPass(alignOffsetsMm, 0, 0, 0, 0, lineExtraGapsMm);
        const newLineCounts = this._columnContents.map(c => c.length);
        const lineCountsUnchanged = prevLineCounts.every((n, i) => n === newLineCounts[i]);
        const extraGapsUnchanged = lineExtraGapsMm.every((g, i) => Math.abs(g - (prevLineExtraGaps[i] ?? 0)) < 1e-6);
        prevLineExtraGaps = lineExtraGapsMm;
        if (lineCountsUnchanged && extraGapsUnchanged) break;
      }
    }

    const hangPairs = this._applyHangingPunctuation();
    this._applyLineBreakRules(hangPairs);
    this._computeCharOffsets();
    this._computePerLineHeights();
    this._computeDecorations();
    this._computeVariableRects();

    this._captureThreadTail();

    this._previousLineCount = this._columnContents.reduce((sum, col) => sum + col.length, 0);
    this._previousOverflow = this._overflow;

    // 경계 교정 clamp 소모 — clamp는 "이번 배치의 인위적 상한"이라 배치가
    // 반영한 시점에 소모된다. 남기면 이후 배치가 stale 절대 오프셋 상한을
    // 계속 적용한다 (소진/파문 재분할에서 contentFrom이 상한보다 뒤면
    // 0자 배치·스킵 환산 char=-1 크래시 — 50k 12프레임 34키 연속 타이핑
    // 실측 결함). 재지정이 필요하면 StoryEngine 경계 교정이 다시 심는다.
    // ⑦ clamp 유지(clamp 시프트 동조) 설계는 실측 반증: 유지가 preserve
    // 실패를 21→35로 늘려 재래핑 증가 — 원복 (docs/PERFORMANCE.md §12.3 L9).
    this._tailClampFrom = -1;
    // clamp는 캐시 키에서 제외되므로 drawList 캐시 키(동일 baseHash)가
    // 교정 전후 배치를 구분하지 못한다 — clamp가 만든 배치는 명시 무효화.
    if (pendingClamp) this._drawListCache = null;

    // 배치가 columnContents/footnoteAreaResults를 확정했다 — 미등록 목록 캐시 소거.
    // 판정 캐시도 함께 비워 폰트 로드/교체 이후의 stale 판정을 막는다(배치당 고유 글자 수만큼만 재계산).
    this._missingGlyphsCache = null;
    this._missingGlyphDetectCache.clear();

    this._layoutCache = {
      hash: baseHash,
      columnContents: this._columnContents,
      overflow: this._overflow,
      overflowContentFrom: this._overflowContentFrom,
      tailClampFrom: this._tailClampFrom,
      textContentRef: this._textContent,
      effTextStyleRef: this.effectiveTextStyle,
      effParagraphStyleRef: this.effectiveParagraphStyle,
      stylesRef: this._namedStyles,
      paragraphsRef: this._paragraphs,
    };
    // 배치가 columnContents를 재작성했다 — walk 캐시를 무효화한다 (A-9).
    this._cursorLineWalkCache = null;

    if (caretOffset !== undefined && caretOffset > 0 && verticalAlign !== 'center' && verticalAlign !== 'bottom' && verticalAlign !== 'justify') {
      this._buildPrefixCache(caretOffset);
    }

    this._caretHint = undefined;
  }

  /**
   * 캐시된 배치 결과의 `inlineStyles`만 현재 `textContent`에서 재매핑한다.
   *
   * Skeleton 캐시 히트 시(배치 영향 필드인 fontFamily/fontSize/fontStyle이
   * 불변, fontWeight/color만 변경) 호출된다. 배치 결과(라인/파트 구조,
   * 글자 순서, charOffsets)는 캐시된 그대로 유지하고, 각 파트의
   * `inlineStyles[j]`만 최신 `_contents`에서 다시 채운다.
   *
   * 알고리즘: `_contents`를 평탄화된 글자 스트림으로 순회하며,
   * `columnContents`의 각 파트 `content` 글자를 순서대로 소비하여
   * 대응하는 런의 `textInlineStyle`을 `inlineStyles[j]`에 설정한다.
   * `_applyLineBreakRules()`로 인한 라인 간 글자 이동이 있어도
   * 전체 평탄화 순서는 불변이므로 정확히 매칭된다.
   */
  private _refreshInlineStylesOnly(): void {
    this._parseContents();
    // 인라인 fontFamily 변경이 글자의 미등록 여부를 바꿀 수 있다 — 목록 캐시 소거.
    this._missingGlyphsCache = null;

    let blockIdx = 0;
    let runIdx = 0;
    let charIdx = 0;

    const nextStyle = (): TextInlineStyle | undefined => {
      while (blockIdx < this._contents.length) {
        const runs = this._contents[blockIdx];
        if (runIdx >= runs.length) {
          blockIdx++;
          runIdx = 0;
          charIdx = 0;
          continue;
        }
        const run = runs[runIdx];
        if (charIdx >= run.content.length) {
          runIdx++;
          charIdx = 0;
          continue;
        }
        const style = run.textInlineStyle;
        charIdx++;
        return style;
      }
      return undefined;
    };

    for (const column of this._columnContents) {
      for (const line of column) {
        for (const part of line.parts) {
          if (part.content.length === 0) {
            part.inlineStyles = [];
            continue;
          }
          const styles: (TextInlineStyle | undefined)[] = new Array(part.content.length);
          for (let j = 0; j < part.content.length; j++) {
            styles[j] = nextStyle();
          }
          part.inlineStyles = styles;
        }
      }
    }

    this._computePerLineHeights();
    this._computeDecorations();
    this._computeVariableRects();
  }

  /**
   * 캐럿 이전 텍스트 + 배치 파라미터의 해시를 계산한다.
   * `_prefixCache`에 저장된 `caretOffset`으로 계산하여, 연속 타이핑 시
   * 이전 키스트로크의 prefix와 현재 텍스트의 동일 구간을 비교한다.
   */
  private _paragraphBlockHashSegs(): string[] | undefined {
    const markers = this._hasAnyListStyle() ? this._getResolvedListMarkers() : undefined;
    if ((!this._paragraphs || this._paragraphs.length === 0) && (!markers || markers.length === 0)) {
      return undefined;
    }
    const segs: string[] = [];
    if (this._paragraphs && this._paragraphs.length > 0) {
      for (let bi = 0; bi < this._paragraphs.length; bi++) {
        const blk = this._paragraphs[bi];
        if (isParagraphBlockStyleEmpty(blk)) {
          segs.push(`pb:${bi}:`);
        } else {
          const eps = this._getBlockParagraphStyle(bi);
          segs.push(`pb:${bi}:${eps.lineGap},${eps.lineGapMode ?? ""},${eps.textAlign},${eps.firstLineIndent ?? ""},${eps.leftIndent ?? 0},${eps.rightIndent ?? 0},${eps.spaceBefore ?? 0},${eps.spaceAfter ?? 0},${JSON.stringify(eps.hangingPunctuation ?? false)},${eps.wordWrap ?? false}${eps.listStyle !== undefined ? `,${JSON.stringify(eps.listStyle)}` : ""}`);
        }
      }
    }
    if (markers) {
      for (let bi = 0; bi < markers.length; bi++) {
        const m = markers[bi];
        if (m !== undefined) segs.push(`lm:${bi}:${m.text}`);
      }
    }
    return segs.length > 0 ? segs : undefined;
  }

  private _computePrefixHash(caretOffset: number): string {
    const pAbsLeft = this._data.parentAbsRect.absLeft;
    const pAbsTop = this._data.parentAbsRect.absTop;
    const effPs = this.effectiveParagraphStyle;
    // 부모 프레임 모서리 둥글기/타원 — 라인 인셋의 배치 입력 (비어있으면 미전달).
    const cornerKey = this._getParentCornerRadiusHashKey();
    const shapeKey = this._getParentShapeHashKey();
    return computePrefixHashKey({
      caretOffset,
      plainText: this.plainText,
      textContent: this._textContent,
      columnWidths: this._columnWidths,
      gaps: this._gaps,
      lineHeight: this._lineHeight,
      lineGap: effPs.lineGap!,
      lineGapMode: effPs.lineGapMode ?? DEFAULT_LINE_GAP_MODE,
      widthRatio: this.widthRatio,
      letterSpacing: this.effectiveTextStyle.letterSpacing!,
      spaceRatio: this.spaceRatio,
      fontSize: this.effectiveTextStyle.fontSize!,
      fontFamily: this.effectiveTextStyle.fontFamily ?? '',
      parentHeight: this._inheritStyle?.parentHeight ?? 0,
      textAlign: effPs.textAlign!,
      verticalAlign: effPs.verticalAlign!,
      hangingPunctuation: effPs.hangingPunctuation,
      wordWrap: effPs.wordWrap ?? false,
      spaceBefore: effPs.spaceBefore,
      spaceAfter: effPs.spaceAfter,
      leftIndent: effPs.leftIndent,
      rightIndent: effPs.rightIndent,
      firstLineIndent: effPs.firstLineIndent,
      ...(effPs.listStyle !== undefined && { listStyle: effPs.listStyle }),
      ...(this._getListSeedHashKey() !== undefined && { listSeedKey: this._getListSeedHashKey() }),
      styles: this._namedStyles,
      paragraphs: this._paragraphs,
      paragraphBlockHashSegs: this._paragraphBlockHashSegs(),
      contentFrom: this._contentFrom,
      tailClampFrom: this._tailClampFrom,
      overlayKeys: this._data.overlayEngines.map((el) => this._overlayHashKey(el, pAbsLeft, pAbsTop)),
      ownRotationKey: this._ownRotationKey(),
      bodyHeightLimits: this._columnBodyHeightMm,
      // 부모 프레임 모서리 둥글기/타원 — 비어있지 않을 때만 전달 (기존 해시와 바이트 동일).
      ...(cornerKey && { cornerRadiusKey: cornerKey }),
      ...(shapeKey && { shapeKey }),
    });
  }

  /**
   * 배치 종료 후 스레딩 tail 시작점을 기록한다.
   *
   * 스레딩 tail의 단일 소스는 **표시 영역에 들어가는 마지막 라인까지의 누적
   * 글자 수**다. 배치 패스(`_layoutColumnsPass`)는 전체 텍스트를 컬럼에
   * 배치하고, `overflow`는 라인 높이 초과 라인의 글자 수이므로 — 배치 커서가
   * 아니라 `columnContents`를 라인 높이 순서로 순회해 visible 라인 글자 수를
   * 세는 것이 정확하다 (`visibleChars`와 동일 산식, 단 `\n` 포함 plain 공간
   * 으로 환산 — endOfBlock 라인 뒤 `\n` 1자 포함).
   *
   * @returns 없음. `_overflowContentFrom`을 설정한다.
   */
  private _captureThreadTail(): void {
    if (!this._isThreadtextFrame
      || (this._overflow <= 0 && this._tailClampFrom < 0 && this._oversetCutFrom < 0)) {
      this._overflowContentFrom = -1;
      return;
    }
    const parentHeight = this._inheritStyle?.parentHeight ?? 0;
    if (parentHeight <= 0) {
      this._overflowContentFrom = -1;
      return;
    }
    // A-7: visible 카운트와 소진 판정은 라인 경계 walk(`_cursorLineWalk`)에서
    // 파생한다 — 구 자체 walk(`columnLoop`)는 동일 오버플로 산식의 복제였다.
    // 파생 산식 대응:
    // - visibleCount === walk.threadVisibleCount (파트 합계 + endOfBlock마다 +1)
    // - exhausted === walk.overflowBoundary === null (overflow 라인 부재)
    //   단, clamp는 "용량은 남았지만 인위적으로 끊는" 입력이므로 walk의
    //   라인 높이 판정만으로는 exhausted가 true — 아래 clamp 가드가 소유한다.
    const walk = this._cursorLineWalk();
    const exhausted = walk.overflowHadNoOverflow;
    const visibleCount = walk.threadVisibleCount;

    // 전체 라인이 수용되면 tail 없음 (마지막 라인의 endOfText는 tail 아님).
    // 단, 경계 교정 clamp가 배치를 제한했으면 tail은 clamp 위치다 —
    // clamp는 "용량은 남았지만 인위적으로 여기서 끊고 다음 프레임으로
    // 이어진다"는 배치 입력이므로, 소진(-1) 판정은 clamp가 없을 때뿐이다.
    if (exhausted && this._overflow <= 0 && this._tailClampFrom < 0 && this._oversetCutFrom < 0) {
      this._overflowContentFrom = -1;
      return;
    }
    this._overflowContentFrom = this._tailClampFrom >= 0
      ? this._tailClampFrom
      : this._contentFrom + visibleCount;

    // 스레딩 overset cut (P2): 중간 프레임이 첫 overflow 글자에서 배치를 종료했으면
    // tail 이후 잔여를 해석적으로 산출해 기존 계약(스토리 끝까지 카운트, `\n` 미포함
    // 근사 + 마지막 라인 아티팩트)과 동일한 `> 0` 의미를 유지한다. 레거시 카운트는
    // 실측상 `\n` 미집계·+1 아티팩트가 있는 근사였으므로(실측: N=4000에서
    // overflow=4043 > 배치 4000), 정확한 잔여 산출이 오히려 근사 제거다. 소비처가
    // `> 0` 판정만 하므로(테두리 게이트는 라인 순회 기반, `render-error` 페이로드
    // 정밀도는 계약상 요구되지 않음) 중간 프레임에서만 정확 산출로 전환한다 —
    // tail 프레임과 비-스레드 문단은 기존 배치 경로 그대로다 (스냅샷 byte 동일).
    if (this._oversetCutFrom >= 0) {
      const plain = this.plainText;
      let remainder = 0;
      for (let i = this._oversetCutFrom; i < plain.length; i++) {
        if (plain[i] !== "\n") remainder++;
      }
      this._overflow = remainder + 1;
      this._oversetCutFrom = -1;
    }
  }

  /**
   * 스레딩 tail: 이 프레임이 배치하지 못한 콘텐츠의 시작 plain 오프셋.
   *
   * @returns tail 시작 오프셋. tail이 없거나 아직 배치 전이면 `-1`.
   */
  public get overflowContentFrom(): number {
    return this._overflowContentFrom;
  }

  /**
   * 스레딩 tail 콘텐츠 — 이 프레임이 배치하지 못한 나머지 (inline run 보존).
   *
   * `_overflowContentFrom`부터 `_textContent` 끝까지를 런 경계에서 슬라이싱한다.
   * 슬라이싱은 run의 절반 지점에서도 문자열을 분리하므로(스타일은 동일해
   * 안전), 런 경계 보존은 가능한 한 유지되지만 문자열 런 내부 분할이
   * 발생할 수 있다 — 스타일이 같으므로 배치 결과에 영향 없음.
   *
   * @returns tail 콘텐츠 배열. tail이 없으면 빈 배열.
   */
  public get overflowContent(): (string | TextInlineData)[] {
    if (this._overflowContentFrom < 0 || this._overflow <= 0) return [];
    return sliceInlineContent(this._textContent, this._overflowContentFrom, Number.MAX_SAFE_INTEGER);
  }

  /** 이 문단이 문서 스레드에 등록된 프레임인지 여부 */
  public get isThreadtextFrame(): boolean {
    return this._isThreadtextFrame;
  }

  /**
   * 이 프레임이 스레드 체인의 tail(오버플로우 표시 대상)인지.
   *
   * 스레드 중간 프레임의 overflow는 다음 프레임으로 흘러 소비되므로 오류가
   * 아니다. 빨간 테두리/`render-error`는 이 값이 true일 때만 의미가 있다.
   * 비-스레드 프레임은 항상 true.
   */
  public get isThreadTail(): boolean {
    return this._threadTail;
  }

  /**
   * 스레딩 문맥을 갱신한다. 문서 스레드 feed-forward 패스가 호출한다.
   *
   * - `isThreadtextFrame`: 스레드 프레임 여부. `true`면 `overflowContent`가 활성화된다.
   * - `contentFrom`: 배치 시작 plain 오프셋. 0이면 전체 배치(기존 경로).
   * - `threadTail`: 체인 마지막 프레임 여부. 중간 프레임의 overflow는
   *   소비되므로 오류 표시에서 제외한다.
   *
   * `threadTail`은 P2 overset 컷의 배치 입력이다 — `oversetCutArmed`가
   * `!threadTail`을 조건으로 하므로 threadTail 전환은 `_overflow` 산출을
   * 바꾼다. 캐시 무효화 조건에 포함한다 (감사 A-8 — "표시 전용" 주석과의
   * 모순 해소). `contentFrom` 변경과 `isThreadtextFrame` 전환도 무효화한다
   * (`isThreadtextFrame` 전환 시 캐시된 `overflowContentFrom`(-1)이 stale해진다).
   * `_layoutCache` 해시에는 `contentFrom > 0`일 때만 `tf:` 키로 반영된다.
   *
   * @param ctx - 스레딩 문맥. `contentFrom`은 이전 프레임이 소비한 길이.
   */
  public updateThreadContext(ctx: {
    contentFrom?: number;
    isThreadtextFrame?: boolean;
    threadTail?: boolean;
    tailClampFrom?: number;
  }): void {
    const threadTailChanged = ctx.threadTail !== undefined && ctx.threadTail !== this._threadTail;
    this._threadTail = ctx.threadTail ?? this._threadTail;
    const contentFrom = ctx.contentFrom ?? this._contentFrom;
    const isThreadtextFrame = ctx.isThreadtextFrame ?? this._isThreadtextFrame;
    const tailClampFrom = ctx.tailClampFrom ?? this._tailClampFrom;
    if (contentFrom !== this._contentFrom || isThreadtextFrame !== this._isThreadtextFrame
      || tailClampFrom !== this._tailClampFrom || threadTailChanged) {
      this._contentFrom = contentFrom;
      this._isThreadtextFrame = isThreadtextFrame;
      this._tailClampFrom = tailClampFrom;
      this._layoutCache = null;
      this._prefixCache = null;
      this._overflowContentFrom = -1;
      this._cursorLineWalkCache = null;
    }
  }

  /**
   * 스레딩: 현재 배치 시작 오프셋.
   */
  public get contentFrom(): number {
    return this._contentFrom;
  }

  /**
   * plain-text 오프셋을 `_contents`의 (blockIdx, runIdx, charIdx)로 변환한다.
   *
   * **계약 — plain 오프셋 = 이미 소비한 글자 수, 반환값 = 그 오프셋부터 배치를
   * 재개할 첫 라인 위치다.** plain 텍스트는 블록(라인)들을 `\n`으로 연결한 것이고
   * 블록 b의 시작을 `S_b`, content 길이를 `L_b`라 하면 라인이 소유하는 구간은:
   *
   * - 내용이 있는 라인 (`L_b > 0`): 글자 구간 `[S_b, S_b + L_b)`. 구분자
   *   `\n`(=`S_b + L_b`)은 **이 라인의 끝**에 속하므로, 그 위치에서 재개하면
   *   다음 라인 시작(`S_{b+1}`, charIdx 0)이다.
   * - 엔터만 있는 라인 (`L_b === 0`): 글자가 없으므로 구분자 위치 == 라인
   *   시작(`S_b`). 이 위치는 **그 빈 라인 자신**이 소유한다 — 건너뛰면 프레임
   *   시작의 빈 라인들이 통째로 소실된다.
   * - `plainOffset`이 텍스트 끝 이후(마지막 라인의 구분자 포함) → `null`.
   *
   * 반환 `charIdx`는 **항상 0 이상**이다. 과거 구현은 `offset + runLen >
   * plainOffset`만 검사해 빈 블록(런 0개)을 통과할 수 없었고, 그 결과 빈 라인
   * 시작 오프셋이 다음 텍스트 블록에 음수 `charIdx`로 매핑됐다 —
   * `_layoutColumnsPass`가 `content[-1]`(undefined)을 읽어 프레임 시작 빈
   * 라인들이 사라지고(스레드 프레임 간 엔터 라인 무시), 현재 소스에서는 글자
   * 폭 조회(`_charWidthMmFromFont` → `codePointAt`)가 예외를 던졌다.
   *
   * 호출처는 `_layoutColumnsPass`(프레임 시작 `contentFrom`)와
   * `_buildPrefixCache`(재배치 재개점) — 두 경로가 이 단일 매핑을 공유한다.
   *
   * @param plainOffset - plain 텍스트 오프셋 (`\n` 포함, 0 기반)
   * @returns 매핑 위치 또는 `null` (텍스트 소진/범위 밖)
   */
  private _plainOffsetToContentsPos(plainOffset: number): { blockIdx: number; runIdx: number; charIdx: number } | null {
    let blockStart = 0;
    for (let blockIdx = 0; blockIdx < this._contents.length; blockIdx++) {
      const runs = this._contents[blockIdx];
      let blockLen = 0;
      for (const run of runs) blockLen += run.content.length;

      if (blockLen === 0) {
        // 엔터만 있는 라인: 구분자 위치 == 라인 시작 → 이 빈 라인이 소유한다.
        if (plainOffset === blockStart) return { blockIdx, runIdx: 0, charIdx: 0 };
      } else if (plainOffset < blockStart + blockLen) {
        // 아직 배치하지 않은 글자가 이 라인에 남아 있다. 라인 시작(또는 앞
        // 라인 구분자 위치 — 구분자는 앞 라인 소유이므로 이 라인 시작으로
        // 귀속)이면 charIdx 0, 내부면 해당 런/글자로 매핑한다.
        if (plainOffset <= blockStart) return { blockIdx, runIdx: 0, charIdx: 0 };
        let runStart = blockStart;
        for (let runIdx = 0; runIdx < runs.length; runIdx++) {
          const runLen = runs[runIdx].content.length;
          if (plainOffset < runStart + runLen) {
            return { blockIdx, runIdx, charIdx: plainOffset - runStart };
          }
          runStart += runLen;
        }
      } else if (plainOffset === blockStart + blockLen) {
        // 내용이 있는 라인의 구분자 위치 — 이 라인은 전부 소비됐고 다음 라인부터
        // 재개한다. 다음 블록이 없으면 마지막 라인의 끝 = story 소진(null).
        const nextBlockIdx = blockIdx + 1;
        return nextBlockIdx < this._contents.length
          ? { blockIdx: nextBlockIdx, runIdx: 0, charIdx: 0 }
          : null;
      }

      blockStart += blockLen + 1; // 라인 구분자 '\n'
    }
    return null;
  }

  /**
   * 전체 재배치 후 prefix 캐시를 구축한다.
   * 캐럿 이전의 컬럼들을 저장하고, 재배치 시작점을 계산한다.
   *
   * 수정된 시작 위치 계산:
   * - prefixColumnCount === 0 (캐럿이 첫 컬럼 내부): 캐시 구축하지 않음 (return)
   * - prefixColumnCount > 0: 시작점 = `_plainOffsetToContentsPos(globalOffset)`
   *   (컬럼 경계에 해당하는 plain-text 오프셋)
   */
  private _buildPrefixCache(caretOffset: number): void {
    const plain = this.plainText;
    if (caretOffset >= plain.length) return;

    // 스레딩 프레임의 caretOffset은 story 절대 plain 공간이다(textContent가
    // story 전체). 컬럼 글자수 누적은 이 프레임의 배치 영역(contentFrom부터
    // 시작하는 로컬 렌더 공간, 0 기반)이므로 비교 전에 로컬로 환산한다.
    // 누락 시 절대 캐럿(f2: ≥1112)이 항상 전 컬럼 문자수(~1115)보다 크거나
    // 같아 전 컬럼이 prefix로 분류되고 startColumn이 columnCount가 되어
    // 재배치 패스가 0회 반복 — 두 번째 키스트로크부터 새 글자가 배치에
    // 반영되지 않는다 (f2 타이핑 회귀. 검증: verify-threading-browser [9]).
    const caretLocal = caretOffset - this._contentFrom;
    if (caretLocal < 0) return;

    let globalOffset = 0;
    let prefixColumnCount = 0;

    for (let c = 0; c < this._columnContents.length; c++) {
      const column = this._columnContents[c];
      let colCharCount = 0;
      for (const line of column) {
        for (const part of line.parts) {
          colCharCount += part.content.length;
        }
        // endOfBlock 라인 뒤의 블록 구분자 '\n'도 plain offset에 포함된다.
        // caretOffset가 plain 기준이므로 컬럼 경계 계산에 이를 반영해야 한다.
        // 누락 시 globalOffset이 컬럼당 블록 수만큼 짧아져 재개 위치가
        // 앞 블록 중간을 가리키고, 앞 단의 마지막 글자들이 현재 단으로
        // 당겨와 렌더된다 (3단 문서의 2·3단 타이핑 시 재현).
        // globalOffset은 로컬이므로 plain(전체 story) 인덱싱에는 contentFrom을 더한다.
        if (line.endOfBlock && this._contentFrom + globalOffset + colCharCount + 1 <= plain.length && plain[this._contentFrom + globalOffset + colCharCount] === '\n') {
          colCharCount++;
        }
      }
      if (globalOffset + colCharCount <= caretLocal) {
        prefixColumnCount = c + 1;
        globalOffset += colCharCount;
      } else {
        break;
      }
    }

    // 전 컬럼이 prefix(= 캐럿이 마지막 컬럼 끝 이후)면 캐시를 만들지 않는다 —
    // startColumn이 columnCount가 되어 재배치가 no-op이 되는 독 상태 방지.
    if (prefixColumnCount === 0 || prefixColumnCount >= this._columnContents.length) return;

    // 재개 위치는 절대 plain 공간(textContent) 기준이다 — 로컬 globalOffset에
    // contentFrom을 더해 contents 위치를 산출한다.
    const pos = this._plainOffsetToContentsPos(this._contentFrom + globalOffset);
    if (!pos) return;

    this._prefixCache = {
      caretOffset,
      hash: this._computePrefixHash(caretOffset),
      columnContents: this._columnContents.slice(0, prefixColumnCount),
      startColumnIdx: prefixColumnCount,
      startBlockIdx: pos.blockIdx,
      startRunIdx: pos.runIdx,
      startCharIdx: pos.charIdx,
    };
  }

  /**
   * prefix 캐시를 적용하여 캐럿 이전 컬럼은 재사용, 이후만 재배치한다.
   * `_layoutColumnsPass`를 일반화하여 `startColumn`부터 시작한다.
   */
  private _applyPrefixCache(caretOffset: number): void {
    const cache = this._prefixCache!;
    this._parseContents();

    this._columnContents = [...cache.columnContents];
    this._overflow = 0;
    this._overlayRectsMm = null;

    const startColumn = cache.startColumnIdx;
    const startBlockIdx = cache.startBlockIdx;
    const startRunIdx = cache.startRunIdx;
    const startCharIdx = cache.startCharIdx;

    this._layoutColumnsPass(
      new Array(this.columnCount).fill(0),
      startColumn,
      startBlockIdx,
      startRunIdx,
      startCharIdx,
    );

    const hangPairs = this._applyHangingPunctuation();
    this._applyLineBreakRules(hangPairs);
    this._computeCharOffsets();
    this._computePerLineHeights();
    this._computeDecorations();
    this._computeVariableRects();

    this._captureThreadTail();

    this._previousLineCount = this._columnContents.reduce((sum, col) => sum + col.length, 0);
    this._previousOverflow = this._overflow;

    this._missingGlyphsCache = null;
    const fullHash = this._computeLayoutInputHash();
    this._layoutCache = {
      hash: fullHash,
      columnContents: this._columnContents,
      overflow: this._overflow,
      overflowContentFrom: this._overflowContentFrom,
      tailClampFrom: this._tailClampFrom,
      textContentRef: this._textContent,
      effTextStyleRef: this.effectiveTextStyle,
      effParagraphStyleRef: this.effectiveParagraphStyle,
      stylesRef: this._namedStyles,
      paragraphsRef: this._paragraphs,
    };
    // 배치가 columnContents를 재작성했다 — walk 캐시를 무효화한다 (A-9).
    this._cursorLineWalkCache = null;

    this._buildPrefixCache(caretOffset);
  }

  /**
   * 각 라인의 `maxFontSize`와 `lineHeight`를 산출하여 `TextLineData`에 채운다.
   *
   * 라인 높이 = `maxFontSize × lineGap`이며, 라인 내 모든 파트의
   * 인라인 `fontSize`와 문단 기본 `fontSize` 중 최대값을 사용한다.
   *
   * 레이아웃(라인 분할/오버플로우 판정) 완료 후 호출된다.
   * 레이아웃 과정 중에는 고정 `_lineHeight`를 사용하고,
   * 완료 후 이 메서드가 실제 라인별 높이를 결정한다.
   *
   * @example
   * // 라인에 기본(4mm)과 인라인(6mm) 글자가 섞인 경우:
   * // line.maxFontSize = 6, line.lineHeight = 6 × 1.25 = 7.5
   */
  private _computePerLineHeights(): void {
    for (const column of this._columnContents) {
      for (const line of column) {
        const effPs = this._getBlockParagraphStyle(line.blockIndex);
        const lineGap = effPs.lineGap ?? DEFAULT_LINE_GAP;
        const lineGapMode = effPs.lineGapMode ?? DEFAULT_LINE_GAP_MODE;
        const maxFs = this._computeLineMaxFontSize(line);
        line.maxFontSize = maxFs;
        line.lineHeight = computeLineHeightMm(lineGap, lineGapMode, maxFs);
        if (line.endOfBlock && !line.clampTruncated) {
          const sa = Math.max(0, effPs.spaceAfter ?? 0);
          if (sa > 0) line.spaceAfter = sa;
          else delete line.spaceAfter;
        } else {
          delete line.spaceAfter;
        }
      }
    }
  }

  /**
   * 장식선(밑줄/취소선) 구간 rect를 산출해 `TextPartData.decorationRects`를 채운다.
   *
   * 레이아웃 후처리 패스로, `charOffsets`(수평)과 `line.maxFontSize`/`lineHeight`(수직)가
   * 확정된 뒤에 호출되어야 한다. 각 글자의 밑줄/취소선 속성과 색상이 같은 인접
   * 글자(run 경계를 관통해도)는 하나의 선 구간으로 묶는다. 속성이 없거나
   * `false`인 글자는 구간을 끊는다.
   *
   * 수직 기준(모두 mm, **라인 top 기준** — 누적 top 미포함, 소비처가 라인 위치를 더한다):
   * - 밑줄 y = 글자 em frame 하단(바닥 고정 규칙: lineTop + lineMaxFontSize)에서 두께만큼 위 — `line.maxFontSize - 두께`
   * - 취소선 y = 글자 em frame 중앙 — `line.maxFontSize/2 - 두께/2`
   * - 두께 = `fontSize × 0.06` (최소 0.12mm)
   * - 인라인 큰 글자와 섞인 라인에서도 `maxFontSize` 하단 앵커 덕분에 모든 글자 em frame 안에 선이 유지된다
   *   (베이스라인이 아니라 em frame 하단 기준 — 글자 아래 바로 붙는 신문 조판 밑줄 위치)
   *
   * 수평 기준: 파트 로컬 x = `charOffsets[strippedIdx]`, 폭 = 글자 배치 폭(`getCharWidths().swidth`).
   * 걸침 글자(`hangs`)는 선 구간에서 제외한다 — 컬럼 밖으로 돌출된 부호에 밑줄이
   * 따라가면 교정 전 배치와 어긋난다.
   *
   * @example
   * // 'abc'에 밑줄, 'd'는 취소선 런 → 'abc'가 하나의 밑줄 rect로 묶인다
   * engine._computeDecorations();
   * // part.decorationRects === [{ kind: 'underline', x: 0, y: ..., width: Σswidth, ... }]
   */
  private _computeDecorations(): void {
    // 얼리-익시트: 문단 전체에 활성 장식이 하나도 없으면 O(placed) 폭 조회를 전부
    // 건너뛴다. 활성 판정은 O(runs) — `_contents`(파싱된 런)와 문단 effective
    // 스타일만 스캔한다. 런이 `underline`/`breakline`을 명시하지 않으면 문단
    // effective 폴백이 `true`일 수 있으므로 문단 레벨 플래그도 함께 검사한다.
    // (스레딩 대용량 편집 실측에서 본 패스가 키당 52%(17.14ms/키)를 차지했고,
    // 장식이 없는 문단의 결과는 모든 part의 `decorationRects = undefined`라
    // 하위 클리어 워크와 byte-identical하다 — PERFORMANCE.md §12.1 ①.)
    if (!this._decorationActive()) {
      this._clearAllDecorationRects();
      return;
    }

    const eff = this.effectiveTextStyle;
    const baseFontSizeMm = eff.fontSize!;
    const colorRegistry = this._resources.colorRegistry;

    for (let c = 0; c < this._columnContents.length; c++) {
      const column = this._columnContents[c];
      for (let li = 0; li < column.length; li++) {
        const line = column[li];
        if (!line) continue;

        for (let pi = 0; pi < line.parts.length; pi++) {
          const part = line.parts[pi];
          if (!part || part.content.length === 0) {
            part.decorationRects = undefined;
            continue;
          }

          const { stripStart, stripEnd } = this._computeStripRange(part, line, pi);
          if (stripEnd <= stripStart) {
            part.decorationRects = undefined;
            continue;
          }
          const rects: TextDecorationRect[] = [];
          // 밑줄/취소선 트랙을 독립 유지 — 한 글자에 둘 다 활성이면 두 rect가 모두 산출된다.
          const runs: Record<'underline' | 'breakline', {
            active: boolean; color: string; colorName: string; colorTint: number; colorOverprint: boolean | undefined; thickness: number; startMm: number; endMm: number;
          }> = {
            underline: { active: false, color: '', colorName: '', colorTint: 100, colorOverprint: undefined, thickness: 0, startMm: 0, endMm: 0 },
            breakline: { active: false, color: '', colorName: '', colorTint: 100, colorOverprint: undefined, thickness: 0, startMm: 0, endMm: 0 },
          };
          type Track = typeof runs['underline'];

          const flushTrack = (track: Track, kind: 'underline' | 'breakline'): void => {
            if (!track.active) return;
            // rect.y는 **라인 top 기준**(누적 top 미포함 — DOM이 파트를 라인에
            // 배치하므로 라인 누적은 소비처가 추가한다). 수직 앵커는 getCharRect/
            // genCharStyle의 검증된 규칙(글자 하단 고정: lineTop + lineMaxFontSize)을 따른다.
            const charBottomMm = line.maxFontSize ?? baseFontSizeMm;
            const yForKind = kind === 'underline'
              ? charBottomMm - track.thickness
              : charBottomMm / 2 - track.thickness / 2;
            rects.push({
              kind,
              x: track.startMm,
              y: yForKind,
              width: track.endMm - track.startMm,
              height: track.thickness,
              color: track.color,
              colorName: track.colorName,
              colorTint: track.colorTint,
              ...(track.colorOverprint !== undefined ? { colorOverprint: track.colorOverprint } : {}),
            });
            track.active = false;
          };

          for (let i = stripStart; i < stripEnd; i++) {
            const char = part.content[i]!;
            if (char === RIGHT_INDENT_TAB_CHAR) {
              flushTrack(runs.underline, 'underline');
              flushTrack(runs.breakline, 'breakline');
              continue;
            }

            const inlineStyle = part.inlineStyles?.[i];
            const fs = inlineStyle?.fontSize ?? baseFontSizeMm;
            const thickness = Math.max(fs * DECORATION_THICKNESS_RATIO, DECORATION_MIN_THICKNESS_MM);

            // 색상 폴백 체인: 런 장식색상 → 문단 장식색상 → 런 글자색상 → 문단 글자색상.
            // DEFAULT_TEXT_STYLE이 ''이므로 ?? 대신 빈 문자열을 건너뛴다.
            // 명시적 장식 색상이 있으면 본문 colorTint/colorOverprint 폴백을 차단한다.
            const explicitUlColor = firstNonEmpty(inlineStyle?.underlineColor, eff.underlineColor);
            const explicitBlColor = firstNonEmpty(inlineStyle?.breaklineColor, eff.breaklineColor);
            const hasExplicitUlColor = explicitUlColor !== '';
            const hasExplicitBlColor = explicitBlColor !== '';
            const ulColorName = hasExplicitUlColor ? explicitUlColor : firstNonEmpty(inlineStyle?.color, eff.color);
            const blColorName = hasExplicitBlColor ? explicitBlColor : firstNonEmpty(inlineStyle?.color, eff.color);
            const ulTint = hasExplicitUlColor
              ? firstFinite([inlineStyle?.underlineColorTint, eff.underlineColorTint], 100)
              : firstFinite([inlineStyle?.underlineColorTint, eff.underlineColorTint, inlineStyle?.colorTint, eff.colorTint], 100);
            const blTint = hasExplicitBlColor
              ? firstFinite([inlineStyle?.breaklineColorTint, eff.breaklineColorTint], 100)
              : firstFinite([inlineStyle?.breaklineColorTint, eff.breaklineColorTint, inlineStyle?.colorTint, eff.colorTint], 100);
            const ulOverprint = hasExplicitUlColor
              ? firstDefinedBoolean([inlineStyle?.underlineColorOverprint, eff.underlineColorOverprint])
              : firstDefinedBoolean([inlineStyle?.underlineColorOverprint, eff.underlineColorOverprint, inlineStyle?.colorOverprint, eff.colorOverprint]);
            const blOverprint = hasExplicitBlColor
              ? firstDefinedBoolean([inlineStyle?.breaklineColorOverprint, eff.breaklineColorOverprint])
              : firstDefinedBoolean([inlineStyle?.breaklineColorOverprint, eff.breaklineColorOverprint, inlineStyle?.colorOverprint, eff.colorOverprint]);
            const ulOn = (inlineStyle?.underline ?? eff.underline!) === true;
            const blOn = (inlineStyle?.breakline ?? eff.breakline!) === true;

            const charStartMm = this._charOffsetMmAt(part, i - stripStart, stripStart);
            const charEndMm = charStartMm + this._charSwidthAt(part, i, inlineStyle);

            for (const kind of ['underline', 'breakline'] as const) {
              const track = runs[kind];
              const on = kind === 'underline' ? ulOn : blOn;
              const colorNameForKind = kind === 'underline' ? ulColorName : blColorName;
              const tintForKind = kind === 'underline' ? ulTint : blTint;
              const overprintForKind = kind === 'underline' ? ulOverprint : blOverprint;
              if (!on) {
                flushTrack(track, kind);
                continue;
              }
              if (track.active && colorNameForKind === track.colorName && tintForKind === track.colorTint && overprintForKind === track.colorOverprint) {
                track.endMm = charEndMm;
                track.thickness = Math.max(track.thickness, thickness);
              } else {
                flushTrack(track, kind);
                track.active = true;
                track.color = colorNameForKind !== '' ? colorRegistry.getCSSColor(colorNameForKind, tintForKind) : '';
                track.colorName = colorNameForKind;
                track.colorTint = tintForKind;
                track.colorOverprint = overprintForKind;
                track.thickness = thickness;
                track.startMm = charStartMm;
                track.endMm = charEndMm;
              }
            }
          }
          flushTrack(runs.underline, 'underline');
          flushTrack(runs.breakline, 'breakline');

          part.decorationRects = rects.length > 0 ? rects : undefined;
        }
      }
    }
  }

  /**
   * 문단 전체에 활성 장식(밑줄/취소선)이 존재하는지 검사한다.
   *
   * 활성 판정은 런 레벨(O(runs))만 스캔한다 — `_computeDecorations`의 글자
   * 순회가 글자마다 `inlineStyle?.underline ?? eff.underline` 폴백으로 판정하므로,
   * 문단 effective 플래그가 true면 어차피 전체가 활성이고, false면 true로 명시한
   * 런만 활성이다. 즉 "활성 존재 ⟺ eff 플래그 true 또는 true로 명시한 런 존재"다.
   *
   * 검사는 `_parseContents()` 이후에만 호출해야 한다 — `_contents`(파싱된 런)가
   * 현재 `textContent`를 반영해야 정확하다. 세 호출부(`_layoutTextIntoColumns`,
   * `_applyPrefixCache`, `_refreshInlineStylesOnly`) 모두 `_parseContents()` 선행.
   *
   * @returns 활성 장식이 하나라도 있으면 true, 전부 비활성이면 false
   * @throws 사용하지 않음 (스캔 전용)
   * @example
   * // eff.underline=false, 런 [{content:"a"},{content:"b",textInlineStyle:{underline:true}}]
   * engine._decorationActive(); // → true (런 2가 활성)
   * // 전부 장식 없는 런이면 → false
   */
  private _decorationActive(): boolean {
    const eff = this.effectiveTextStyle;
    if (eff.underline === true || eff.breakline === true) return true;
    for (let b = 0; b < this._contents.length; b++) {
      const runs = this._contents[b];
      for (let r = 0; r < runs.length; r++) {
        const s = runs[r].textInlineStyle;
        if (s !== undefined && (s.underline === true || s.breakline === true)) return true;
      }
    }
    return false;
  }

  /**
   * 모든 파트의 `decorationRects`를 `undefined`로 클리어한다.
   *
   * `_computeDecorations` 얼리-익시트 경로의 결과를 만드는 워크 — 전체 재래핑은
   * 새 파트(초기값 undefined)라 no-op와 같지만, `_applyPrefixCache`/`_refreshInlineStylesOnly`
   * 경로는 이전 배치의 파트 객체를 재사용하므로 stale rect가 남지 않도록 반드시
   * 순회 클리어해야 한다 (장식이 꺼진 상태에서의 재매핑/증분 배치).
   *
   * @throws 사용하지 않음 (순회 클리어 전용)
   */
  private _clearAllDecorationRects(): void {
    for (let c = 0; c < this._columnContents.length; c++) {
      const column = this._columnContents[c];
      for (let li = 0; li < column.length; li++) {
        const line = column[li];
        if (!line) continue;
        for (let pi = 0; pi < line.parts.length; pi++) {
          const part = line.parts[pi];
          if (part) part.decorationRects = undefined;
        }
      }
    }
  }

  /** 배치 결과에 동적 변수 토큰 rect가 하나 이상 존재하는지 여부. */
  get hasVariableRects(): boolean {
    return this._hasVariableRects;
  }

  /**
   * 동적 텍스트 변수 토큰 구간 rect를 산출해 `TextPartData.variableRects`를 채운다.
   *
   * 가이드 표시(`visibleGuide === true`) 시 일반 텍스트와 구분해 시각 표시를 그릴 때
   * 소비한다. 변수 런이 없으면 즉시 클리어 후 반환한다.
   */
  private _computeVariableRects(): void {
    let hasAnyVar = false;
    let hasAnyMarker = false;
    let hasAnyCrossRef = false;
    for (let b = 0; b < this._contents.length; b++) {
      const runs = this._contents[b];
      for (let r = 0; r < runs.length; r++) {
        const run = runs[r];
        if (!run) continue;
        if (run.variable !== undefined) hasAnyVar = true;
        if ((run.indexMarkerIds !== undefined && run.indexMarkerIds.length > 0) || run.textAnchorId !== undefined) {
          hasAnyMarker = true;
        }
        if (run.crossReferenceId !== undefined) hasAnyCrossRef = true;
        if (hasAnyVar && hasAnyMarker && hasAnyCrossRef) break;
      }
      if (hasAnyVar && hasAnyMarker && hasAnyCrossRef) break;
    }

    if (!hasAnyVar && !hasAnyMarker && !hasAnyCrossRef) {
      if (this._hasVariableRects) {
        this._clearAllVariableRects();
        this._hasVariableRects = false;
      }
      return;
    }

    const startPos = this._contentFrom > 0 ? this._plainOffsetToContentsPos(this._contentFrom) : null;
    let blockIdx = startPos?.blockIdx ?? 0;
    let runIdx = startPos?.runIdx ?? 0;
    let charIdx = startPos?.charIdx ?? 0;

    const nextToken = (): {
      variable?: TextVariableKind;
      markerKind?: "indexMarker" | "textAnchor";
      crossRefId?: string;
    } => {
      while (blockIdx < this._contents.length) {
        const runs = this._contents[blockIdx];
        if (runIdx >= runs.length) {
          blockIdx++;
          runIdx = 0;
          charIdx = 0;
          continue;
        }
        const run = runs[runIdx];
        if (charIdx >= run.content.length) {
          runIdx++;
          charIdx = 0;
          continue;
        }
        const variable = run.variable;
        const markerKind =
          run.indexMarkerIds !== undefined && run.indexMarkerIds.length > 0
            ? ("indexMarker" as const)
            : run.textAnchorId !== undefined
              ? ("textAnchor" as const)
              : undefined;
        const crossRefId = run.crossReferenceId;
        charIdx++;
        return { variable, markerKind, crossRefId };
      }
      return {};
    };

    const baseFontSizeMm = this.effectiveTextStyle.fontSize!;
    let anyRects = false;

    for (let c = 0; c < this._columnContents.length; c++) {
      const column = this._columnContents[c];
      for (let li = 0; li < column.length; li++) {
        const line = column[li];
        if (!line) continue;
        const lineMaxFs = line.maxFontSize ?? baseFontSizeMm;

        for (let pi = 0; pi < line.parts.length; pi++) {
          const part = line.parts[pi];
          if (!part || part.content.length === 0) {
            if (part) {
              part.variableRects = undefined;
              part.markerRects = undefined;
              part.crossReferenceRects = undefined;
            }
            continue;
          }

          let partHasVar = false;
          let partHasMarker = false;
          let partHasCrossRef = false;
          const partVars: (TextVariableKind | undefined)[] = new Array(part.content.length);
          const partMarkers: (("indexMarker" | "textAnchor") | undefined)[] = new Array(part.content.length);
          const partCrossRefs: (string | undefined)[] = new Array(part.content.length);
          for (let j = 0; j < part.content.length; j++) {
            const tok = nextToken();
            partVars[j] = tok.variable;
            partMarkers[j] = tok.markerKind;
            partCrossRefs[j] = tok.crossRefId;
            if (tok.variable !== undefined) partHasVar = true;
            if (tok.markerKind !== undefined) partHasMarker = true;
            if (tok.crossRefId !== undefined) partHasCrossRef = true;
          }

          if (!partHasVar && !partHasMarker && !partHasCrossRef) {
            part.variableRects = undefined;
            part.markerRects = undefined;
            part.crossReferenceRects = undefined;
            continue;
          }

          const { stripStart, stripEnd } = this._computeStripRange(part, line, pi);
          if (stripEnd <= stripStart) {
            part.variableRects = undefined;
            part.markerRects = undefined;
            part.crossReferenceRects = undefined;
            continue;
          }

          const rects: TextVariableRect[] = [];
          const markerRects: TextMarkerRect[] = [];
          const crossRefRects: TextCrossReferenceRect[] = [];
          let activeKind: TextVariableKind | undefined = undefined;
          let startMm = 0;
          let endMm = 0;
          let maxCharFs = 0;
          let activeCrossRefId: string | undefined = undefined;
          let crStartMm = 0;
          let crEndMm = 0;
          let crMaxFs = 0;

          const flush = (): void => {
            if (activeKind === undefined) return;
            const width = endMm - startMm;
            if (width > 0) {
              rects.push({
                kind: activeKind,
                x: startMm,
                y: Math.max(0, lineMaxFs - maxCharFs),
                width,
                height: maxCharFs,
              });
            }
            activeKind = undefined;
          };

          const flushCrossRef = (): void => {
            if (activeCrossRefId === undefined) return;
            const width = crEndMm - crStartMm;
            if (width > 0) {
              crossRefRects.push({
                x: crStartMm,
                y: Math.max(0, lineMaxFs - crMaxFs),
                width,
                height: crMaxFs,
              });
            }
            activeCrossRefId = undefined;
          };

          for (let i = stripStart; i < stripEnd; i++) {
            const char = part.content[i]!;
            const mKind = partMarkers[i];
            if (mKind !== undefined) {
              const inlineStyle = part.inlineStyles?.[i];
              const fs = inlineStyle?.fontSize ?? baseFontSizeMm;
              const charStartMm = this._charOffsetMmAt(part, i - stripStart, stripStart);
              markerRects.push({
                kind: mKind,
                x: charStartMm,
                y: Math.max(0, lineMaxFs - fs),
                height: fs,
              });
            }
            const crId = partCrossRefs[i];
            if (crId !== undefined) {
              const inlineStyle = part.inlineStyles?.[i];
              const fs = inlineStyle?.fontSize ?? baseFontSizeMm;
              const charStartMm = this._charOffsetMmAt(part, i - stripStart, stripStart);
              const charEndMm = charStartMm + this._charSwidthAt(part, i, inlineStyle);
              if (activeCrossRefId === crId) {
                crEndMm = charEndMm;
                if (fs > crMaxFs) crMaxFs = fs;
              } else {
                flushCrossRef();
                activeCrossRefId = crId;
                crStartMm = charStartMm;
                crEndMm = charEndMm;
                crMaxFs = fs;
              }
            } else {
              flushCrossRef();
            }
            const v = partVars[i];
            if (v === undefined || char === RIGHT_INDENT_TAB_CHAR) {
              flush();
              continue;
            }
            const inlineStyle = part.inlineStyles?.[i];
            const fs = inlineStyle?.fontSize ?? baseFontSizeMm;
            const charStartMm = this._charOffsetMmAt(part, i - stripStart, stripStart);
            const charEndMm = charStartMm + this._charSwidthAt(part, i, inlineStyle);

            if (activeKind === v) {
              endMm = charEndMm;
              if (fs > maxCharFs) maxCharFs = fs;
            } else {
              flush();
              activeKind = v;
              startMm = charStartMm;
              endMm = charEndMm;
              maxCharFs = fs;
            }
          }
          flush();
          flushCrossRef();

          if (rects.length > 0) {
            part.variableRects = rects;
            anyRects = true;
          } else {
            part.variableRects = undefined;
          }
          if (markerRects.length > 0) {
            part.markerRects = markerRects;
            anyRects = true;
          } else {
            part.markerRects = undefined;
          }
          if (crossRefRects.length > 0) {
            part.crossReferenceRects = crossRefRects;
            anyRects = true;
          } else {
            part.crossReferenceRects = undefined;
          }
        }
      }
    }

    this._hasVariableRects = anyRects;
  }

  /** 모든 파트의 `variableRects`, `markerRects`, `crossReferenceRects`를 `undefined`로 클리어한다. */
  private _clearAllVariableRects(): void {
    for (let c = 0; c < this._columnContents.length; c++) {
      const column = this._columnContents[c];
      for (let li = 0; li < column.length; li++) {
        const line = column[li];
        if (!line) continue;
        for (let pi = 0; pi < line.parts.length; pi++) {
          const part = line.parts[pi];
          if (part) {
            part.variableRects = undefined;
            part.markerRects = undefined;
            part.crossReferenceRects = undefined;
          }
        }
      }
    }
  }

  /**
   * 파트의 stripped 글자 인덱스에 대한 charOffset(mm)를 반환한다.
   * `charOffsets` 미산출 시 0으로 폴백한다.
   */
  private _charOffsetMmAt(part: TextPartData, strippedIdx: number, _stripStart: number): number {
    return part.charOffsets !== undefined && strippedIdx < part.charOffsets.length
      ? part.charOffsets[strippedIdx]!
      : 0;
  }

  /**
   * 파트의 raw 글자 인덱스에 대한 배치 폭(swidth, mm)을 반환한다.
   * 걸침 글자는 0을 반환한다(선 구간 제외).
   */
  private _charSwidthAt(part: TextPartData, rawIdx: number, inlineStyle: TextInlineStyle | undefined): number {
    const char = part.content[rawIdx]!;
    if (part.hangs !== undefined && (part.hangs[rawIdx] === 'start' || part.hangs[rawIdx] === 'end')) {
      return 0;
    }
    return this.getCharWidths(char, inlineStyle).swidth;
  }
  /**
   * 라인에 실제 배치된 글자들의 최대 폰트 크기를 계산한다.
   *
   * 라인 내 모든 파트의 `inlineStyles` 글자별 폰트 크기와 문단 기본
   * `fontSize` 중 최대값을 사용한다. 빈 파트(cover 라인 등)는 기본값을
   * 반환한다 — `_computePerLineHeights`와 동일 규칙의 단일 소스로서,
   * `_layoutColumnsPass`의 per-line 누적 top 계산과 렌더링 높이
   * (`genLineStyle`)가 항상 동일 값을 사용하도록 보장한다.
   *
   * @example
   * // 문단 기본 fontSize 4mm, 라인에 6mm 인라인 런이 있는 경우:
   * // _computeLineMaxFontSize(line) → 6
   * // → line.lineHeight = 6 × lineGap (mm)
   *
   * @param line - 라인 데이터
   * @returns 라인의 최대 폰트 크기 (mm). 인라인 오버라이드가 없으면 문단 기본값
   */
  private _computeLineMaxFontSize(line: TextLineData): number {
    const baseFontSize = this._getBlockBaseFontSize(line.blockIndex);
    let maxFs = baseFontSize;
    for (const part of line.parts) {
      if (!part.inlineStyles) continue;
      for (const style of part.inlineStyles) {
        if (style?.fontSize !== undefined && style.fontSize > maxFs) {
          maxFs = style.fontSize;
        }
      }
    }
    return maxFs;
  }

  /**
   * 아직 높이가 확정되지 않은 마지막 라인의 `maxFontSize`/`lineHeight`를
   * 확정하고, per-line 누적 top에 반영한다.
   *
   * `_layoutColumnsPass`가 **다음 라인을 생성하기 직전에** 호출한다.
   * 라인의 실제 높이는 글자가 배치된 후에야 알 수 있으므로, 라인 생성
   * 시점의 rect 근사(pending)와 달리 이 값이 실제 렌더링 높이
   * (`genLineStyle` → `_getCumulativeLineTop`)와 일치하는 확정값이다.
   *
   * 마지막 라인은 항상 미확정 상태이다 — 확정은 다음 라인 생성 직전에만
   * 일어나고, `_removeTrailingEmptyLine`이 제거하는 라인도 항상 마지막
   * (미확정) 라인이므로, 확정된 라인이 제거되어 누적 top이 어긋나는 경우는
   * 없다.
   *
   * @example
   * // columnContent = [line0(확정됨, 5mm), line1(미확정, 6mm 인라인 포함)]
   * // cumulativeTopMm = 5일 때 호출:
   * // → line1.maxFontSize = 6, line1.lineHeight = 6 × lineGap
   * // → 반환값 = 5 + 6 × lineGap
   *
   * @param columnContent - 현재 컬럼의 라인 배열
   * @param cumulativeTopMm - 현재까지 확정된 라인 높이 누적합 (mm)
   * @returns 갱신된 누적 top (mm)
   */
  private _confirmLineHeight(
    columnContent: TextLineData[],
    cumulativeTopMm: number,
  ): number {
    const line = columnContent[columnContent.length - 1];
    if (line && line.lineHeight === undefined) {
      const effPs = this._getBlockParagraphStyle(line.blockIndex);
      const maxFs = this._computeLineMaxFontSize(line);
      const lineGap = effPs.lineGap ?? DEFAULT_LINE_GAP;
      const lineGapMode = effPs.lineGapMode ?? DEFAULT_LINE_GAP_MODE;
      line.maxFontSize = maxFs;
      line.lineHeight = computeLineHeightMm(lineGap, lineGapMode, maxFs);
      const sb = line.spaceBefore ?? 0;
      const sa = (line.endOfBlock && !line.clampTruncated) ? Math.max(0, effPs.spaceAfter ?? 0) : 0;
      if (sa > 0) line.spaceAfter = sa;
      return cumulativeTopMm + sb + line.lineHeight + sa;
    }
    return cumulativeTopMm;
  }

  /**
   * 배치 커서부터 폭 누적이 컬럼 폭에 도달할 때까지 스캔한 런들의
   * 최대 폰트 크기를 계산한다 (오버랩 판정 rect 높이 근사).
   *
   * `_layoutColumnsPass`가 라인을 **생성하기 직전에** 호출하며, 반환값에
   * `lineGap`을 곱해 라인 rect의 높이로 사용한다. 라인에 실제로 배치될
   * 글자들은 오버랩 파트가 라인 폭을 좁히면 스캔 범위보다 적어질 수
   * 있으므로 근사값 ≥ 실제값이다 — 오차 방향이 안전(과도 회피)하다:
   * 근사 높이가 크면 rect 하단이 내려가 아래쪽 오버랩 요소를 더 많이
   * 피하게 될 뿐, 텍스트가 요소 위로 덮이는 반대 방향의 오차는 없다.
   *
   * 폭 계산은 charLoop의 배치 폭 공식(`원본폭 × widthRatio +
   * letterSpacing × fontSize`)과 동일하며 `_charWidthByFontCache`를
   * 공유한다. 라인은 블록(`\n` 구분)을 넘지 않으므로 시작 블록만 스캔한다.
   *
   * @example
   * // 문단 fontSize 4mm, 커서 이후 "큰글자(6mm) 30mm분 + 일반(4mm) ..."
   * // 컬럼 폭 60mm 스캔 → 6mm 런이 폭 범위 안에 포함 → 6 반환
   * // → 라인 rect 높이 = 6 × lineGap
   *
   * @param startBlock - 스캔 시작 블록 인덱스 (`_contents` 기준)
   * @param startRun - 시작 블록 내 런 인덱스
   * @param startChar - 시작 런 내 글자 인덱스
   * @param widthBudgetMm - 스캔 폭 상한 (mm, 통상 컬럼 폭)
   * @returns 스캔 범위 런들의 최대 폰트 크기 (mm)
   */
  private _computePendingMaxFontSize(
    startBlock: number,
    startRun: number,
    startChar: number,
    widthBudgetMm: number,
  ): number {
    const baseFontSizeMm = this._getBlockBaseFontSize(startBlock);
    const effTextStyle = this.effectiveTextStyle;
    const baseWr = this.widthRatio;
    const baseSpaceRatio = this.spaceRatio;
    const baseLetterSpacingEm = effTextStyle.letterSpacing!;
    const charWidthByFont = this._charWidthByFontCache;

    let maxFs = baseFontSizeMm;
    let widthMm = 0;

    // 라인은 블록(`\n` 구분)을 넘지 않으므로 시작 블록만 스캔한다.
    const runs = this._contents[startBlock];
    if (!runs) return maxFs;

    for (let runIdx = startRun; runIdx < runs.length; runIdx++) {
      const run = runs[runIdx];
      const inlineStyle = run.textInlineStyle;
      const runFontSize = inlineStyle?.fontSize ?? baseFontSizeMm;
      if (runFontSize > maxFs) maxFs = runFontSize;

      const runWr = inlineStyle?.widthRatio ?? baseWr;
      const letterSpacingMm = (inlineStyle?.letterSpacing ?? baseLetterSpacingEm) * runFontSize;
      const minWidthMm = (inlineStyle?.spaceRatio ?? baseSpaceRatio) * runFontSize;
      const fontKey = (this._charFontName(inlineStyle) ?? '') + '|' + runFontSize;
      let fontWidthMap = charWidthByFont.get(fontKey);
      if (fontWidthMap === undefined) {
        fontWidthMap = new Map();
        charWidthByFont.set(fontKey, fontWidthMap);
      }

      for (let charIdx = runIdx === startRun ? startChar : 0; charIdx < run.content.length; charIdx++) {
        const char = run.content[charIdx];
        let rawWidth: number;
        if (char === RIGHT_INDENT_TAB_CHAR) {
          rawWidth = 0;
        } else if (char === ' ' || char === NORMAL_TAB_CHAR) {
          rawWidth = minWidthMm;
        } else {
          let cached = fontWidthMap.get(char);
          if (cached === undefined) {
            const fontWidth = this._charWidthMmFromFont(char, inlineStyle, runFontSize);
            if (fontWidth !== null) {
              fontWidthMap.set(char, fontWidth);
              this._charWidthCache.set(char + '|' + fontKey, fontWidth);
              cached = fontWidth;
            } else {
              cached = minWidthMm;
            }
          }
          rawWidth = cached;
        }
        widthMm += rawWidth * runWr + letterSpacingMm;
        if (widthMm >= widthBudgetMm) return maxFs;
      }
    }
    return maxFs;
  }

  /**
   * 특정 컬럼/라인의 높이를 반환한다.
   *
   * @param columnIndex - 컬럼 인덱스
   * @param lineIndex - 라인 인덱스
   * @returns 라인 높이 (mm). 라인 데이터가 없으면 `baseLineHeight`
   */
  private _getLineHeightForLine(columnIndex: number, lineIndex: number): number {
    const line = this._columnContents[columnIndex]?.[lineIndex];
    return line?.lineHeight ?? this.baseLineHeight;
  }

  /**
   * 특정 컬럼에서 주어진 라인 인덱스까지의 누적 높이(해당 라인 직전까지)를 반환한다.
   *
   * @param columnIndex - 컬럼 인덱스
   * @param lineIndex - 라인 인덱스 (이 라인 직전까지 누적)
   * @returns 누적 높이 (mm)
   */
  private _getCumulativeLineTop(columnIndex: number, lineIndex: number): number {
    const column = this._columnContents[columnIndex];
    if (!column) return 0;
    let cum = 0;
    for (let i = 0; i < lineIndex && i < column.length; i++) {
      const line = column[i];
      const sb = line?.spaceBefore ?? 0;
      const lineH = line?.lineHeight ?? this.baseLineHeight;
      const sa = lineSpaceAfterMm(line);
      cum += sb + lineH + sa;
    }
    return cum + (column[lineIndex]?.spaceBefore ?? 0);
  }

  /**
   * 라인 내 char의 수직 offset을 반환한다 (단일 소스).
   *
   * 하단 앵커 원칙: 모든 글자의 하단을 라인의 fontSize 영역 하단에 맞춘다.
   * `lineMaxFontSize`가 `charFontSize`보다 크면 offset > 0 (아래로 내려 하단 맞춤).
   * `lineMaxFontSize`가 `charFontSize`와 같으면 offset = 0.
   *
   * `genCharStyle`, `genCharStyleFlat`, `getCharRect`, `buildTextFramePrintPostData`가
   * 모두 이 메서드를 사용하여 단일 소스를 보장한다.
   *
   * @param lineMaxFontSize - 라인의 최대 폰트 크기 (mm)
   * @param charFontSize - char의 폰트 크기 (mm)
   * @returns 라인 top 기준 수직 offset (mm, ≥ 0)
   */
  public _getCharVerticalOffset(
    lineMaxFontSize: number,
    charFontSize: number,
    baselineShiftMm = 0,
  ): number {
    return lineMaxFontSize - charFontSize - baselineShiftMm;
  }

  /**
   * 글자의 baseline y 오프셋 (라인 top 기준, mm) — canvas fillText 소비용.
   *
   * TEXT_ENGINE.md §28.4 금지 2 (구 TEXT_ENGINE.md §28.2 (구 CANVAS_RENDERING.md §4.1)): paint가 DOM rect bottom에서 역산하는 것은
   * 엔진 게터 밖의 새 좌표 공식이므로 금지 — baseline은 엔진이 opentype
   * ascender(`getParsedFont().ascender / unitsPerEm`)에서 산출해 제공한다.
   * 하단 앵커 렌더와 동일한 글자 상자(top = lineTop + verticalOffset, 높이 =
   * charFontSize)에서 baseline은 상자 상단에서 ascent 비율만큼 내려온 위치다.
   * 폰트 파싱이 불가하면 CSS 표준 ascent 근사(0.8)로 폴백한다.
   *
   * @param inlineStyle - 인라인 스타일 오버라이드 (fontFamily 소비)
   * @param charFontSize - 글자 폰트 크기 (mm)
   * @returns 라인 top 기준 baseline 오프셋 (mm, > 0)
   */
  public getCharAscentMm(inlineStyle: TextInlineStyle | undefined, charFontSize: number): number {
    const fontName = this._charFontName(inlineStyle);
    const cacheKey = `ascent|${fontName ?? ""}`;
    if (this._ascentRatioCacheKey !== cacheKey) {
      let ratio = 0.8;
      try {
        const parsed = this._resources.fontLoader.getParsedFont(fontName);
        if (parsed && parsed.unitsPerEm > 0 && parsed.ascender !== undefined) {
          ratio = parsed.ascender / parsed.unitsPerEm;
        }
      } catch {
        // 폰트 메트릭 조회 실패 시 CSS 표준 ascent 근사(0.8)로 그린다 —
        // fillText baseline이 반드시 필요한 paint 경로 전용 게터다.
      }
      this._ascentRatioCacheKey = cacheKey;
      this._ascentRatioCache = ratio;
    }
    return this._ascentRatioCache * charFontSize;
  }

  /** ascent 비율 캐시 — fontFamily 단위 (폰트 메트릭은 세션 내 불변). */
  private _ascentRatioCache: number = 0.8;
  private _ascentRatioCacheKey: string = '';

  /**
   * 컬럼별 레이아웃 패스를 수행한다.
   * `_layoutTextIntoColumns`의 핵심 루프를 추출한 것으로,
   * `alignOffsetsMm` 파라미터로 각 컬럼의 verticalAlign 오프셋을 받는다.
   *
   * `this.contents`는 `\n`으로 분리된 라인 배열이며, 각 라인은
   * `TextInlineData[]`(런 배열)이다. 런을 펼쳐서 중간 배열(flatChars)을
   * 만들지 않고 (runIdx, charIdx) 이중 인덱스로 직접 순회한다.
   *
   * @param alignOffsetsMm - 컬럼별 alignOffsetMm 배열 (top 정렬이면 모두 0)
   * @param startColumn - 재배치 시작 컬럼 (prefix 캐시 시 0이 아님)
   * @param startBlockIdx - 재배치 시작 블록 인덱스
   * @param startRunIdx - 재배치 시작 런 인덱스
   * @param startCharIdx - 재배치 시작 글자 인덱스
   */
  private _layoutColumnsPass(
    alignOffsetsMm: number[],
    startColumn: number = 0,
    startBlockIdx: number = 0,
    startRunIdx: number = 0,
    startCharIdx: number = 0,
    lineExtraGapsMm?: number[],
  ): void {
    if (startColumn === 0) {
      this._columnContents = [];
      this._overflow = 0;
      this._overflowContentFrom = -1;
      // 컬럼 왼쪽 오프셋 prefix sum: columnLeft(idx) = widths[0..idx-1] 합 + gaps[0..idx-1] 합.
      // cum에 gap도 함께 누적해야 한다 — width만 누적하고 직전 gap 하나만 더하면
      // 3단(idx≥2)부터 이전 gap들이 누락되어 라인 rect가 실제보다 왼쪽으로
      // 계산되고, 오버랩 회피 free region이 오른쪽으로 치우쳐진다.
      this._columnLeftOffsets = new Array(this._columnWidths.length + 1);
      let cum = 0;
      this._columnLeftOffsets[0] = 0;
      for (let i = 0; i < this._columnWidths.length; i++) {
        cum += this._columnWidths[i];
        if (i < this._gaps.length) cum += this._gaps[i];
        this._columnLeftOffsets[i + 1] = cum;
      }
    }
    this._overlayRectsMm = null;

    // 스레딩: 이전 프레임이 소비한 prefix를 `_contents` 위치로 환산해 시작점으로 쓴다.
    // `_contentFrom > 0`이면 배치는 이 위치부터 시작하고, 컬럼은 처음부터 채운다.
    let skipBlockIdx = startBlockIdx;
    let skipRunIdx = startRunIdx;
    let skipCharIdx = startCharIdx;
    if (startColumn === 0 && this._contentFrom > 0) {
      const pos = this._plainOffsetToContentsPos(this._contentFrom);
      if (pos) {
        skipBlockIdx = pos.blockIdx;
        skipRunIdx = pos.runIdx;
        skipCharIdx = pos.charIdx;
      } else {
        // contentFrom이 plain 범위를 벗어나면(이전 프레임이 전부 소비) 배치 대상 없음.
        skipBlockIdx = this._contents.length;
      }
    }
    this._overlayRectsMm = null;

    // 인라인 fontSize 오버라이드가 있으면 라인 rect를 per-line 높이로 계산한다
    // (오버랩 판정/overflow 판정을 실제 렌더링 위치와 일치시킨다). 오버라이드가
    // 없으면 모든 라인 높이가 균일(base)하므로 기존 균일 경로를 쓴다 — 성능과
    // 결과를 그대로 보존한다. 'fixed' 모드는 인라인 fontSize 오버라이드가 있어도
    // 모든 라인 높이가 lineGap으로 균일하므로 항상 균일 경로를 쓴다.
    const baseFontSizeMmForPending = this.fontSize;
    const hasVariableLineMetrics = this._hasVariableLineMetrics();

    let beforeIdxBlock = skipBlockIdx;
    let beforeRunIdx = skipRunIdx;
    let beforeCharIdx = skipCharIdx;

    // 스레딩 경계 교정 clamp: 이 프레임의 배치가 끝나는 story plain 오프셋
    // (배타적 상한). -1이면 제한 없음. 지정되면 charLoop가 이 위치의 글자를
    // 배치하지 않고 종료해 tail이 clamp 위치에서 재산출된다 — 프레임 경계
    // 금칙 밀어내기를 "출력 변이(shiftVisibleTail)"가 아니라 "배치 입력
    // 인코딩"으로 수행하는 단일소스 경로다 (charOffsets가 항상 파생 상태를
    // 유지한다 — 소거 시 getCharRect/print 좌표가 x=0 폴백으로 붕괴).
    const clampFrom = this._tailClampFrom;

    // 스레딩 overset cut (P2): 스레드 프레임(경계 교정 clamp 없음)은 마지막
    // 컬럼의 첫 overflow 글자 다음 위치에서 배치를 종료한다 — 잔여 글자를 전부
    // 방문해 `overflow++`로 카운트하는 대신 `_captureThreadTail`이 tail 이후
    // 잔여를 해석적으로 산출한다. overflow 라인의 글자는 어디에도 소비되지
    // 않는다(중간 프레임 overflow는 다음 프레임이 재배치하고, DOM은 overflow
    // 라인 span을 생성하지 않으며, print는 overflow 게이팅으로 제외된다).
    // clamp 재배치 프레임은 제외한다 — clamp 이후 글자는 다음 프레임 소속이라
    // "이 프레임의 잔여" 해석이 성립하지 않는다. 비-스레드 프레임은 기존
    // 경로 그대로다 (스냅샷 byte 동일).
    const oversetCutArmed = this._isThreadtextFrame && this._tailClampFrom < 0 && !this._threadTail;
    this._oversetCutFrom = -1;

    // blockIdx 순회의 블록 시작 plain 오프셋 — clamp 판정이 plain 공간에서
    // 정확하도록 블록 누적을 추적한다. beforeIdxBlock부터 세는 이유:
    // contentFrom 스킵과 clamp가 모두 절대 plain 공간이기 때문이다.
    let blockPlainStart = 0;
    for (let b = 0; b < beforeIdxBlock; b++) {
      const runsB = this._contents[b];
      for (const r of runsB) blockPlainStart += r.content.length;
      blockPlainStart += 1; // 블록 구분자 \n
    }

    for (let curColumn = startColumn; curColumn < this.columnCount; curColumn++) {
      let columnContent: TextLineData[] = [];
      let hasLine = false;
      let partWidths: number[] = [];
      let currentPartIdx = 0;
      let cumulativeWidths: number[] = [];
      let isColumnOverflow = false;
      // 경계 교정 clamp가 배치를 끊었는지 — clamp는 배치 절대 상한이므로
      // 이후 블록의 "직전 라인 = 블록 마지막 라인" 마킹을 금지한다.
      let clampHit = false;
      // per-line 라인 rect 계산 상태: 컬럼 내 확정 라인 높이 누적합 (mm).
      // 미확정(undefined)인 마지막 라인만 확정 대상이며, 확정은 다음 라인
      // 생성 직전에 이루어진다. 균일 경로에서는 사용되지 않는다.
      let cumulativeTopMm = 0;

      let idxBlock = beforeIdxBlock;
      let runIdx = beforeRunIdx;
      let charIdx = beforeCharIdx;
      const alignOffsetMm = alignOffsetsMm[curColumn] ?? 0;
      const lineExtraGapMm = lineExtraGapsMm?.[curColumn] ?? 0;
      const columnWidthMm = this._columnWidths[curColumn];

      for (; idxBlock < this.contents.length; idxBlock++) {
        const runs = this.contents[idxBlock];
        if (idxBlock !== beforeIdxBlock) { runIdx = 0; charIdx = 0; }
        if (idxBlock !== beforeIdxBlock) {
          blockPlainStart += this._contents[idxBlock - 1].reduce((s, r) => s + r.content.length, 0) + 1;
        }

        const blockTotalChars = runs.reduce((sum, r) => sum + r.content.length, 0);
        let flatIdxInBlock = 0;
        for (let r = 0; r < runIdx; r++) flatIdxInBlock += runs[r].content.length;
        flatIdxInBlock += charIdx;

        if (!hasLine || (runIdx === 0 && charIdx === 0)) {
          let isFirstLineInLoop = true;
          while (true) {
            const isFirstInColumn = curColumn === 0 && columnContent.length < 1 && isFirstLineInLoop;
            const isFirstLineInColumn = columnContent.length === 0 || columnContent.every((l) => l.parts.length === 0);
            let cumulativeTopForRect: number;
            let pendingMaxFontSizeMm: number;
            if (hasVariableLineMetrics) {
              cumulativeTopMm = this._confirmLineHeight(columnContent, cumulativeTopMm);
              cumulativeTopForRect = cumulativeTopMm;
              pendingMaxFontSizeMm = this._computePendingMaxFontSize(idxBlock, runIdx, charIdx, columnWidthMm);
            } else {
              cumulativeTopForRect = columnContent.length * this._lineHeight;
              pendingMaxFontSizeMm = baseFontSizeMmForPending;
            }
            const result = this._createLineWithParts(
              curColumn,
              isFirstInColumn,
              runIdx === 0 && charIdx === 0,
              alignOffsetMm + columnContent.length * lineExtraGapMm,
              cumulativeTopForRect,
              pendingMaxFontSizeMm,
              runs[runIdx]?.textInlineStyle,
              idxBlock,
              isFirstLineInColumn,
            );
            isColumnOverflow = result.overflow;

            if (columnContent.length > 0 && !result.cover && !clampHit) {
              const prevEndLine = columnContent[columnContent.length - 1];
              prevEndLine.endOfBlock = true;
              const prevSa = Math.max(0, this._getBlockParagraphStyle(prevEndLine.blockIndex).spaceAfter ?? 0);
              if (prevSa > 0) prevEndLine.spaceAfter = prevSa;
            }

            if (result.cover) {
              columnContent.push(result.lineData);
              partWidths = [];
              hasLine = false;
              isFirstLineInLoop = false;
              if (result.overflow) {
                break;
              }
              continue;
            }

            if (result.overflow) {
              columnContent.push(result.lineData);
              hasLine = false;
              partWidths = [];
              break;
            }

            columnContent.push(result.lineData);
            hasLine = true;
            partWidths = result.partWidths;
            currentPartIdx = 0;
            cumulativeWidths = new Array(partWidths.length).fill(0);
            if (result.markerReserveMm > 0 && cumulativeWidths.length > 0) {
              cumulativeWidths[0] = result.markerReserveMm;
            }
            isFirstLineInLoop = false;
            break;
          }

          if (!hasLine) {
            if (isColumnOverflow && curColumn < this._columnWidths.length - 1) {
              // 컬럼 전환 phantom 제거 — mid-block 경로(2952/2990/3035/3053의
              // _removeTrailingEmptyLine)와 대칭. 블록 경계가 컬럼 마지막 라인과
              // 일치해 다음 블록 첫 라인 생성이 overflow로 break하면, 방금 push된
              // 빈 라인(cover·non-cover 모두)은 다음 컬럼에서 재배치되는 콘텐츠의
              // placeholder다. cover+overflow(2768) 경로도 동일 — 다음 컬럼이 같은
              // 위치의 라인을 재생성한다. 남겨두면 _cursorLineWalk가 이를 첫
              // overflow 라인으로 판정해 overflowBoundary가 블록 마지막 \n 위치에
              // 걸리고(maxVisibleCursorOffset), ArrowRight 클램프가 다음 컬럼
              // 진입을 차단·개행 위치로 역행시킨다 (verify-overflow-cursor-clamp
              // §11). 마지막 컬럼은 여기에 들어오지 않는다(2791 조건) — 그곳의
              // overflow 라인은 genuine 숨김 콘텐츠이므로 유지된다(§8 계약).
              columnContent = this._removeTrailingEmptyLine(columnContent);
              break;
            }
          }

          // 스레딩 overset cut (P2): 라인 생성 루프가 마지막 컬럼에서 overflow
          // 로 종료했으면(= 첫 overflow 라인 생성 직후, 배치 전) 컷 위치를
          // 기록하고 블록 순회를 종료한다 — 잔여 글자를 방문하지 않는다.
          if (oversetCutArmed && !hasLine && isColumnOverflow
            && curColumn === this.columnCount - 1) {
            this._oversetCutFrom = blockPlainStart + flatIdxInBlock;
            break;
          }

          if (!hasLine || partWidths.length === 0) {
            if (isColumnOverflow) {
              // 마지막 컬럼에서 블록 첫 라인부터 넘치면 charLoop에 들어가지 않으므로
              // 이 블록의 숨은 글자를 여기서 센다 — 세지 않으면 넘침이 블록 경계에서
              // 시작할 때 overflow가 0으로 남아 overset이 검출되지 않는다.
              // clamp 재배치 프레임은 제외한다 (clamp 이후 글자는 다음 프레임 소속).
              if (clampFrom < 0) this._overflow += blockTotalChars - flatIdxInBlock;
              continue;
            }
            break;
          }
        }

        const letterSpacingEm = this.effectiveTextStyle.letterSpacing!;
        const effTextStyle = this.effectiveTextStyle;
        const baseFontSizeMm = effTextStyle.fontSize!;
        const baseWr = this.widthRatio;
        const baseSpaceRatio = this.spaceRatio;
        const lastColumnIdx = this._columnWidths.length - 1;
        const charWidthCache = this._charWidthCache;
        const charWidthByFont = this._charWidthByFontCache;
        // word-wrap 게이트 — 블록당 1회 읽어 글자당 getter 체인을 피한다.
        const ww = this.wordWrap;

        charLoop: while (runIdx < runs.length) {
          const run = runs[runIdx];
          const inlineStyle = run.textInlineStyle;
          const content = run.content;
          const inlineFontSize = inlineStyle?.fontSize ?? baseFontSizeMm;
          const inlineFontName = this._charFontName(inlineStyle) ?? "";
          const inlineWr = inlineStyle?.widthRatio ?? baseWr;
          const inlineLsMm = (inlineStyle?.letterSpacing ?? letterSpacingEm) * inlineFontSize;
          const inlineSpaceRatio = inlineStyle?.spaceRatio ?? baseSpaceRatio;
          const letterSpacingMm = inlineLsMm;
          const minWidthMm = inlineSpaceRatio * inlineFontSize;

          const fontKey = inlineFontName + "|" + inlineFontSize;
          let fontWidthMap = charWidthByFont.get(fontKey);
          if (fontWidthMap === undefined) {
            fontWidthMap = new Map();
            charWidthByFont.set(fontKey, fontWidthMap);
          }

          for (; charIdx < content.length; charIdx++, flatIdxInBlock++) {
            const char = content[charIdx];

            // 경계 교정 clamp: 배치 상한 이후 글자는 배치하지 않는다 —
            // charLoop를 탈출하면 남은 컬럼 용량과 무관하게 tail이 clamp
            // 위치에서 확정된다 (이후 프레임이 이 지점부터 이어받는다).
            if (clampFrom >= 0 && blockPlainStart + flatIdxInBlock >= clampFrom) {
              clampHit = true;
              // 이 줄은 clamp로 인위적으로 끊긴다 — 블록/텍스트 마지막 줄이
              // 아니므로 정렬·걸침 패스에 명시적으로 알린다 (endOfBlock/
              // endOfText 플래그는 실제 텍스트 경계만 나타내야 한다).
              const clampLine = columnContent[columnContent.length - 1];
              if (clampLine !== undefined && clampLine.parts.some((p) => p.content.length > 0)) {
                clampLine.clampTruncated = true;
              }
              break charLoop;
            }

            // _charWidthMm 인라인: 런당 1회 조합 키, 글자별 단일 키 조회
            let rawCharWidth: number;
            if (char === RIGHT_INDENT_TAB_CHAR || char === INLINE_MARKER_SENTINEL) {
              rawCharWidth = 0;
            } else if (char === " " || char === NORMAL_TAB_CHAR) {
              rawCharWidth = minWidthMm;
            } else {
              let cached = fontWidthMap.get(char);
              if (cached === undefined) {
                const fontWidth = this._charWidthMmFromFont(char, inlineStyle, inlineFontSize);
                if (fontWidth !== null) {
                  fontWidthMap.set(char, fontWidth);
                  charWidthCache.set(char + "|" + fontKey, fontWidth);
                  cached = fontWidth;
                } else {
                  cached = minWidthMm;
                }
              }
              rawCharWidth = cached;
            }
            const charWidth = (char === RIGHT_INDENT_TAB_CHAR || char === INLINE_MARKER_SENTINEL) ? 0 : rawCharWidth * inlineWr + letterSpacingMm;

            const targetLine = columnContent[columnContent.length - 1];
            const targetPart = targetLine.parts[currentPartIdx];

            const isLastCharInBlock = flatIdxInBlock >= blockTotalChars - 1;

            // word-wrap: 워드 시작에서 미리 측정(eager lookahead)해 통째로
            // 배치한다. 측정이 charLoop 폭 공식·캐시·epsilon과 동일하므로 통째
            // 배치 후 mid-word 넘침은 구조적으로 발생하지 않고, 되돌리기도
            // 필요 없다. OFF면 이 블록 전체가 스킵된다(기존 경로와 동일).
            // currentPartIdx가 파트 범위 밖이면 (d) 라인 브레이크 직후의
            // 재시도 중이다 — lookahead를 건너뛰어 무한 재진입을 막는다
            // (새 라인 생성 시 currentPartIdx=0으로 리셋되며 재활성화).
            // 저비용 프리필터: 비-alnum 글자(한글·공백·부호 — 대부분의
            // 글자)는 워드 시작 후보가 아니므로 즉시 스킵한다. alnum이어도
            // 직전 글자가 alnum이면 워드 중간이므로 스킵한다 — 정규식·함수
            // 호출 없이 코드 포인트 비교로 처리하는 것이 타이핑 핫 루프에서
            // 유의미하다 (조인터 엣지는 _isWordStartAt가 정밀 판정한다).
            if (ww) {
              const charCode = char.charCodeAt(0);
              const charIsAlnum =
                (charCode >= 48 && charCode <= 57) ||
                (charCode >= 65 && charCode <= 90) ||
                (charCode >= 97 && charCode <= 122);
              if (
                charIsAlnum &&
                currentPartIdx < partWidths.length &&
                (charIdx === 0 || !isAlnumCode(content[charIdx - 1]!)) &&
                this._isWordStartAt(runs, runIdx, charIdx)
              ) {
                const wordWidth = this._measureWordWidthAt(runs, runIdx, charIdx);
                const partRemaining = partWidths[currentPartIdx] - cumulativeWidths[currentPartIdx];
                if (wordWidth > partRemaining + 1e-6) {
                  // (b) 라인 내 이후 파트가 워드 전체를 품으면 그 파트로 이동.
                  //     워드가 파트를 건너뛴 구간(이미지 위)은 비워 둔다.
                  let jumped = false;
                  for (let pj = currentPartIdx + 1; pj < partWidths.length; pj++) {
                    if (wordWidth <= partWidths[pj] + 1e-6) {
                      currentPartIdx = pj;
                      jumped = true;
                      break;
                    }
                  }
                  if (!jumped) {
                    // (c) 강제 분할 vs (d) 라인 브레이크 판정: 워드가 현재 라인의
                    //     어떤 파트에도 통째로 못 들면(폭 초과) 강제 분할이다 —
                    //     기존 char-by-char 경로가 잔여를 채우고 넘치는 시점에
                    //     다음 파트/라인/컬럼에서 이어받는다(이 워드는 분할
                    //     확정 — mid-word 넘침 허용).
                    //     반대로 워드 폭이 라인 내 최대 파트 폭 이하라면 이번
                    //     라인의 잔여 부족일 뿐이므로 라인 브레이크가 정답이다.
                    const maxPartWidth = partWidths.length > 0 ? Math.max(...partWidths) : 0;
                    if (wordWidth <= maxPartWidth + 1e-6) {
                      // (d) 라인 브레이크: currentPartIdx를 파트 범위 밖으로
                      //     밀어 1차 fitting과 part-hop을 모두 실패시킨다 —
                      //     기존 넘침 경로(라인 생성 while(true))가 즉시
                      //     트리거되고, 새 라인의 currentPartIdx=0 리셋 후 이
                      //     글자부터 배치된다. 워드 시작 글자는 아직 배치 전이므로
                      //     charIdx도 되돌려 재시도 대상으로 만든다(생략 시 이
                      //     글자가 스킵된다). 재시도 중에는 currentPartIdx가
                      //     범위 밖이라 lookahead가 재진입하지 않는다.
                      currentPartIdx = partWidths.length;
                      charIdx--;
                      flatIdxInBlock--;
                      continue;
                    }
                  }
                }
                // (a) 잔여에 들어감 → 기존 경로 그대로.
              }
            }

            if (cumulativeWidths[currentPartIdx] + charWidth <= partWidths[currentPartIdx] + 1e-6) {
              cumulativeWidths[currentPartIdx] += charWidth;
              targetPart.content.push(char);
              (targetPart.inlineStyles ??= []).length = targetPart.content.length;
              targetPart.inlineStyles[targetPart.content.length - 1] = inlineStyle;

              if (isLastCharInBlock) {
                targetLine.endOfBlock = true;
              }

              if (isColumnOverflow) {
                if (curColumn < lastColumnIdx) {
                  if (!isLastCharInBlock) {
                    columnContent = this._removeTrailingEmptyLine(columnContent);
                  }
                  break charLoop;
                } else if (oversetCutArmed) {
                  // 스레딩 overset cut (P2): 마지막 컬럼 overflow 상태에서 배치되는
                  // 첫 글자 — 이후 잔여는 해석 산출로 대체한다.
                  this._oversetCutFrom = blockPlainStart + flatIdxInBlock;
                  break charLoop;
                } else {
                  this._overflow++;
                }
              }
              continue;
            }

            let placed = false;
            currentPartIdx++;
            while (currentPartIdx < partWidths.length) {
              if (cumulativeWidths[currentPartIdx] + charWidth <= partWidths[currentPartIdx] + 1e-6) {
                cumulativeWidths[currentPartIdx] += charWidth;
                const part = targetLine.parts[currentPartIdx];
                part.content.push(char);
                (part.inlineStyles ??= []).length = part.content.length;
                part.inlineStyles[part.content.length - 1] = inlineStyle;
                placed = true;
                break;
              }
              currentPartIdx++;
            }

            if (placed) {
              if (isLastCharInBlock) {
                targetLine.endOfBlock = true;
              }

              if (isColumnOverflow) {
                if (curColumn < lastColumnIdx) {
                  if (!isLastCharInBlock) {
                    columnContent = this._removeTrailingEmptyLine(columnContent);
                  }
                  break charLoop;
                } else if (oversetCutArmed) {
                  // 스레딩 overset cut (P2): part-hop으로 배치된 첫 overflow 글자 —
                  // 이후 잔여는 해석 산출로 대체한다.
                  this._oversetCutFrom = blockPlainStart + flatIdxInBlock;
                  break charLoop;
                } else {
                  this._overflow++;
                }
              }
              continue;
            }

            while (true) {
              let cumulativeTopForRect: number;
              let pendingMaxFontSizeMm: number;
              if (hasVariableLineMetrics) {
                cumulativeTopMm = this._confirmLineHeight(columnContent, cumulativeTopMm);
                cumulativeTopForRect = cumulativeTopMm;
                pendingMaxFontSizeMm = this._computePendingMaxFontSize(idxBlock, runIdx, charIdx, columnWidthMm);
              } else {
                cumulativeTopForRect = columnContent.length * this._lineHeight;
                pendingMaxFontSizeMm = baseFontSizeMmForPending;
              }
              const result = this._createLineWithParts(
                curColumn,
                false,
                false,
                alignOffsetMm + columnContent.length * lineExtraGapMm,
                cumulativeTopForRect,
                pendingMaxFontSizeMm,
                runs[runIdx]?.textInlineStyle,
                idxBlock,
                columnContent.length === 0 || columnContent.every((l) => l.parts.length === 0),
              );
              isColumnOverflow = result.overflow;

              if (result.cover) {
                columnContent.push(result.lineData);
                partWidths = [];
                hasLine = false;
                if (result.overflow) {
                  if (curColumn < lastColumnIdx) {
                    if (!isLastCharInBlock) {
                      columnContent = this._removeTrailingEmptyLine(columnContent);
                    }
                    break charLoop;
                  } else if (oversetCutArmed) {
                    // 스레딩 overset cut (P2): 마지막 컬럼 커버 라인 + overflow —
                    // 커버 라인의 글자는 배치 불가이므로 현재 글자부터 잔여다.
                    this._oversetCutFrom = blockPlainStart + flatIdxInBlock;
                    break charLoop;
                  } else {
                    this._overflow++;
                    break charLoop;
                  }
                }
                continue;
              }

              if (result.overflow) {
                if (curColumn < lastColumnIdx) {
                  if (!isLastCharInBlock) {
                    columnContent = this._removeTrailingEmptyLine(columnContent);
                  }
                  hasLine = false;
                  partWidths = [];
                  break charLoop;
                } else {
                  // 스레딩 overset cut (P2): 마지막 컬럼에서 첫 overflow 라인이
                  // 생성된 순간, "다음 글자"(현재 글자)가 첫 overflow 대상이다.
                  // 이 위치에서 배치를 종료한다 — 잔여 글자를 전부 방문해
                  // `overflow++`로 카운트하는 대신 `_captureThreadTail`이 해석
                  // 산출한다. overflow 라인의 글자는 어디에도 소비되지 않는다
                  // (중간 프레임 overflow는 다음 프레임이 재배치하고, DOM은
                  // overflow 라인 span을 생성하지 않으며, print는 overflow
                  // 게이팅으로 제외된다). clamp 재배치 프레임은 제외 — clamp
                  // 이후 글자는 다음 프레임 소속이라 잔여 해석이 성립하지 않는다.
                  if (oversetCutArmed) {
                    this._oversetCutFrom = blockPlainStart + flatIdxInBlock;
                    break charLoop;
                  }
                  this._overflow++;
                }
              }

              columnContent.push(result.lineData);
              hasLine = true;
              partWidths = result.partWidths;
              currentPartIdx = 0;
              cumulativeWidths = new Array(partWidths.length).fill(0);

              const newLine = columnContent[columnContent.length - 1];

              // 행두금칙 밀어내기 (배치 단계 통합): 새 라인의 첫 글자가 행두에
              // 올 수 없는 부호이면, 직전 라인의 마지막 글자들을 함께 새 라인
              // 앞으로 내보낸다. 배치 시점에 해소하므로 후속 글자들이 자연
              // 재배치되어 후처리 지역 교정의 초과 전이(다음 줄 폭 위반)가
              // 원천 차단된다. 가드: 컬럼/블록 첫 라인 제외, 직전 파트 잔여
              // 2자 이상, 직전 마지막 글자가 행말금칙이면 기존 후처리 위임,
              // 연쇄 pop은 최대 2자(잔여 위반은 후처리 금칙 패스가 폴백).
              if (
                columnContent.length >= 2 &&
                newLine.parts.length > 0 &&
                isLineStartForbidden(char)
              ) {
                const prevLine = columnContent[columnContent.length - 2];
                const prevLastPart = prevLine?.parts[prevLine.parts.length - 1];
                const prevLastChar = prevLastPart?.content[prevLastPart.content.length - 1];
                const prevIsBlockStart = prevLine?.firstOfBlock === true || prevLine === undefined;
                // 걸침(lineEnd)이 이 위반을 실제로 처리할 수 있을 때만 블록 첫
                // 라인의 밀어내기를 후처리에 위임한다. 엣지 게이트(라인 우측 끝)를
                // 통과하지 못하면 걸침 패스가 스킵하고, 후처리 금칙 push-down은
                // 대상 줄의 잔여 폭을 검사하지 않아 가득 찬 다음 줄의 마지막
                // 글자를 라인 밖으로 밀어낸다. 그 경우 배치 단계에서 밀어내기 처리해
                // 후속 글자를 자연 재배치한다.
                const prevBlockPs = this._getBlockParagraphStyle(prevLine?.blockIndex ?? idxBlock);
                const curBlockPs = this._getBlockParagraphStyle(idxBlock);
                const curBlockWordWrap = curBlockPs.wordWrap ?? false;
                const hangingHandlesLineEnd =
                  hangingConfig(prevBlockPs.hangingPunctuation).lineEnd &&
                  prevLine !== undefined &&
                  prevLine.endOfBlock !== true &&
                  isLastPartAtColumnRightEdge(prevLine, columnWidthMm);
                if (
                  prevLastPart !== undefined &&
                  prevLastPart.content.length >= 2 &&
                  prevLastChar !== undefined &&
                  !isLineEndForbidden(prevLastChar) &&
                  (!prevIsBlockStart || !hangingHandlesLineEnd) &&
                  !(curBlockWordWrap && isWordChar(undefined, prevLastChar, char))
                ) {
                  const pushed: string[] = [];
                  const pushedStyles: (TextInlineStyle | undefined)[] = [];
                  let popped = 0;
                  let from = prevLastPart.content[prevLastPart.content.length - 1]!;
                  while (
                    popped < 2 &&
                    prevLastPart.content.length - pushed.length >= 2 &&
                    (popped === 0 || isLineStartForbidden(from)) &&
                    !(curBlockWordWrap && popped > 0 &&
                      isWordChar(prevLastPart.content[prevLastPart.content.length - 2], from, undefined))
                  ) {
                    pushed.unshift(from);
                    pushedStyles.unshift(prevLastPart.inlineStyles?.pop());
                    const poppedWidth = this._charWidthMm(from, prevLastPart.inlineStyles?.[prevLastPart.inlineStyles.length - 1]);
                    prevLastPart.content.pop();
                    cumulativeWidths[partWidths.length - 1] = Math.max(0, cumulativeWidths[partWidths.length - 1] - poppedWidth);
                    from = prevLastPart.content[prevLastPart.content.length - 1]!;
                    popped++;
                    if (!isLineStartForbidden(from)) break;
                  }
                  const firstPart = newLine.parts[0];
                  if (firstPart !== undefined && pushed.length > 0) {
                    for (let pk = pushed.length - 1; pk >= 0; pk--) {
                      firstPart.content.unshift(pushed[pk]!);
                      // 길이 보정은 content.unshift **이전** 길이로 맞춘다 —
                      // unshift 후 content.length로 설정하면 이어지는
                      // styles.unshift가 배열을 한 칸 더 늘려 inlineStyles가
                      // content보다 길어진다(인덱스 평행 계약 위반).
                      const styles = (firstPart.inlineStyles ??= []);
                      styles.length = Math.max(0, firstPart.content.length - 1);
                      styles.unshift(pushedStyles[pk]);
                    }
                    // 누적 폭도 pushed 글자의 인라인 스타일(장평/폰트크기/자간)을
                    // 반영한다 — undefined로 재계산하면 장평 있는 글자가 파트 잔여
                    // 폭을 넘어도 배치가 통과한다.
                    cumulativeWidths[0] = pushed.reduce((s, c, i) => {
                      const st = pushedStyles[i];
                      const wr = st?.widthRatio ?? this.widthRatio;
                      const fs = st?.fontSize ?? this.effectiveTextStyle.fontSize!;
                      const lsMm = (st?.letterSpacing ?? this.effectiveTextStyle.letterSpacing!) * fs;
                      return s + this._charWidthMm(c, st) * wr + lsMm;
                    }, 0);
                  }
                }
              }

              if (cumulativeWidths[currentPartIdx] + charWidth <= partWidths[currentPartIdx] + 1e-6) {
                cumulativeWidths[currentPartIdx] += charWidth;
                const part = newLine.parts[currentPartIdx];
                part.content.push(char);
                (part.inlineStyles ??= []).length = part.content.length;
                part.inlineStyles[part.content.length - 1] = inlineStyle;
                break;
              }

              currentPartIdx++;
              while (currentPartIdx < partWidths.length) {
                if (cumulativeWidths[currentPartIdx] + charWidth <= partWidths[currentPartIdx] + 1e-6) {
                  cumulativeWidths[currentPartIdx] += charWidth;
                  const part = newLine.parts[currentPartIdx];
                  part.content.push(char);
                  (part.inlineStyles ??= []).length = part.content.length;
                  part.inlineStyles[part.content.length - 1] = inlineStyle;
                  break;
                }
                currentPartIdx++;
              }

              if (currentPartIdx >= partWidths.length) {
                const maxPartWidth = partWidths.length > 0 ? Math.max(...partWidths) : 0;
                if (charWidth > maxPartWidth + 1e-6) {
                  const part = newLine.parts[0];
                  part.content.push(char);
                  (part.inlineStyles ??= []).length = part.content.length;
                  part.inlineStyles[part.content.length - 1] = inlineStyle;
                  cumulativeWidths[0] += charWidth;
                  break;
                }
                columnContent = this._removeTrailingEmptyLine(columnContent);
                charIdx--;
                flatIdxInBlock--;
                currentPartIdx = 0;
                continue;
              }

              break;
            }

            if (isColumnOverflow && curColumn < lastColumnIdx) {
              break charLoop;
            }

            if (isLastCharInBlock) {
              const lastBlkLine = columnContent[columnContent.length - 1];
              lastBlkLine.endOfBlock = true;
              const blkSa = Math.max(0, this._getBlockParagraphStyle(lastBlkLine.blockIndex).spaceAfter ?? 0);
              if (blkSa > 0) lastBlkLine.spaceAfter = blkSa;
            }

            if (isColumnOverflow) {
              if (curColumn < lastColumnIdx) {
                if (!isLastCharInBlock) {
                  columnContent = this._removeTrailingEmptyLine(columnContent);
                }
                break charLoop;
              } else if (oversetCutArmed) {
                // 스레딩 overset cut (P2): 새 라인으로 넘어간 첫 overflow 글자 —
                // 이후 잔여는 해석 산출로 대체한다.
                this._oversetCutFrom = blockPlainStart + flatIdxInBlock;
                break charLoop;
              } else {
                this._overflow++;
              }
            }
          }
          charIdx = 0;
          runIdx++;
        }

        if (oversetCutArmed && this._oversetCutFrom >= 0) break;
        if (isColumnOverflow) {
          if (curColumn < this._columnWidths.length - 1) break;
        }
      }

      if (
        curColumn === 0 &&
        this.contents.length === 0 &&
        columnContent.length === 0 &&
        (!this._isThreadtextFrame || this._contentFrom === 0) &&
        this._getBlockListGeometry(0) !== null
      ) {
        const emptyResult = this._createLineWithParts(
          curColumn,
          true,
          true,
          alignOffsetMm,
          0,
          baseFontSizeMmForPending,
          undefined,
          0,
          true,
          true,
        );
        emptyResult.lineData.endOfBlock = true;
        emptyResult.lineData.endOfText = true;
        columnContent.push(emptyResult.lineData);
      }

      if (columnContent.length > 0) {
        const isEndOfText = !clampHit
          && idxBlock === this.contents.length
          && this.contents.length > 0
          && runIdx >= this.contents[this.contents.length - 1].length;
        if (isEndOfText || isColumnOverflow) {
          columnContent[columnContent.length - 1].endOfText = true;
        }
      }

      beforeRunIdx = runIdx;
      beforeCharIdx = charIdx;
      beforeIdxBlock = idxBlock;

      if (curColumn < this._columnContents.length) {
        this._columnContents[curColumn] = columnContent;
      } else {
        this._columnContents.push(columnContent);
      }
    }
  }

  /**
   * 오버랩 요소 하나의 해시 키(배치에 영향을 주는 모든 요소)를 생성한다.
   * `paragraph-overlap.ts`의 `overlayHashKey` 모듈 함수에 위임한다.
   *
   * `_computeLayoutInputHash`와 `_computePrefixHash`가 동일 키를 사용해야
   * prefix 캐시와 전체 캐시가 일관되게 무효화되므로 단일 소스로 추출했다.
   *
   * 이미지 오버랩 판정(`ImageEngine.computeTextWrap`)은 프레임 rect(`el.absRect`)가
   * 아니라 **`displayRect`**(objectFit/none x/y/w/h 기반 실제 표시 영역)를
   * 기준으로 수행한다. 따라서 `objectFit` 변경이나 `'none'` 모드의
   * x/y/width/height 변경은 displayRect 변화 → 오버랩 회피 결과 변화로
   * 이어지므로, 해시는 반드시 displayRect를 포함해야 stale 캐시 히트를
   * 막을 수 있다 (프레임 rect는 이때 불변이므로 감지 불가).
   *
   * @param el - 오버랩 프레임 엔진
   * @param pAbsLeft - 부모 프레임 절대 left (mm)
   * @param pAbsTop - 부모 프레임 절대 top (mm)
   * @returns 오버랩 요소 해시 키
   */
  private _overlayHashKey(el: FrameEngine, pAbsLeft: number, pAbsTop: number): string {
    return overlayHashKey(el, pAbsLeft, pAbsTop);
  }

  /**
   * 텍스트 프레임 자체 회전(S→P 아핀의 회전 성분)의 레이아웃 해시 키.
   *
   * 오버랩 상대각은 `relativeTransform(T_para, T_overlay)`의 회전 차이로
   * 결정되지만, `overlayHashKey`(오버레이 회전)와 `parentAbsRect` 원점(위치)은
   * 문단 소유 프레임의 회전을 담지 못한다. 회전만 바꾸면 해시가 불변하여
   * `_layoutCache`가 stale 재사용되므로 회전 성분(a,b,c,d)을 키에 포함한다.
   *
   * @returns 회전이 있으면 `"ot:a,b,c,d"`, 없으면 빈 문자열(무영향)
   */
  private _ownRotationKey(): string {
    const t = this._data.absTransform;
    if (!t || isRelativeTranslationOnly(t)) return "";
    return "ot:" + t.a.toFixed(6) + "," + t.b.toFixed(6) + "," + t.c.toFixed(6) + "," + t.d.toFixed(6);
  }

  /**
   * `textContent` 직렬화(해시 텍스트 부분)를 참조 단위 캐시에서 조회한다.
   *
   * 직렬화 규칙은 기존 `_computeLayoutInputHash` 인라인 코드와 byte 동일:
   * 블록 content를 순서대로 push하고, 인라인 스타일 블록은 폭 영향 필드
   * (fontFamily/fontSize/fontStyle/letterSpacing/widthRatio/spaceRatio)만
   * `s:` 키로 이어붙인다. fontWeight/color는 무영향이므로 제외 — 스타일만
   * 변경된 주입(굵게/색상)에서 캐시 히트 → 재래핑 생략 계약을 유지한다.
   *
   * 캐시 키는 참조(배열) 또는 문자열 내용 자체다. 내용 변경은 항상 새 참조로
   * 주입되므로 참조 불변 = 직렬화 불변. 스레드 체인의 전 프레임이 동일 스토리
   * 참조를 소유하므로 head의 직렬화 1회로 체인 전체가 O(1) 조회로 수렴한다.
   *
   * @returns 해시에 push할 텍스트 직렬화 문자열
   */
  private _textContentDigest(): string {
    const tc = this._textContent;
    if (typeof tc === "string") {
      return tc;
    }
    const styles = this._namedStyles;
    const paragraphs = this._paragraphs;
    if (
      this._lastDigestKey === tc &&
      this._lastDigestStyles === styles &&
      this._lastDigestParagraphs === paragraphs &&
      this._lastDigest !== undefined
    ) {
      return this._lastDigest;
    }
    const cached = TextFrameEngine._TEXT_DIGEST_BY_REF.get(tc);
    if (cached !== undefined && cached.styles === styles && cached.paragraphs === paragraphs) {
      this._lastDigestKey = tc;
      this._lastDigestStyles = styles;
      this._lastDigestParagraphs = paragraphs;
      this._lastDigest = cached.digest;
      return cached.digest;
    }
    const digest = textContentSegs(tc, styles, paragraphs).join("|");
    TextFrameEngine._TEXT_DIGEST_BY_REF.set(tc, { styles, paragraphs, digest });
    this._lastDigestKey = tc;
    this._lastDigestStyles = styles;
    this._lastDigestParagraphs = paragraphs;
    this._lastDigest = digest;
    return digest;
  }

  /**
   * 레이아웃 입력 매개변수 해시를 계산한다.
   * 해시가 동일하면 레이아웃 결과가 동일하므로 `_layoutTextIntoColumns()`를 생략할 수 있다.
   *
   * @returns 해시 문자열
   */
  private _computeLayoutInputHash(): string {
    const parts: string[] = [];

    // R-T1: 텍스트 직렬화는 참조(또는 문자열) 단위 캐시 재사용 — 키스트로크마다
    // O(N) 직렬화를 O(1) 조회로. 직렬화 규칙은 기존 인라인 코드와 byte 동일.
    // 빈 배열은 push하지 않았던 기존 규칙(파트 0개)을 그대로 유지한다.
    if (typeof this._textContent === "string") {
      parts.push(this._textContent);
    } else if (this._textContent.length > 0) {
      parts.push(this._textContentDigest());
    }

    const pAbsLeft = this._data.parentAbsRect.absLeft;
    const pAbsTop = this._data.parentAbsRect.absTop;

    for (const overlayKey of overlayKeysFor(this._data.overlayEngines, (el) => this._overlayHashKey(el, pAbsLeft, pAbsTop))) {
      parts.push(overlayKey);
    }
    const ownRotationKey = this._ownRotationKey();
    if (ownRotationKey) parts.push(ownRotationKey);
    // 부모 프레임 모서리 둥글기/타원 — 라인 인셋의 배치 입력 (비어있으면 미추가).
    const cornerKey = this._getParentCornerRadiusHashKey();
    const shapeKey = this._getParentShapeHashKey();

    parts.push(
      "cw:" + this._columnWidths.join(","),
      "g:" + this._gaps.join(","),
      "lh:" + this._lineHeight,
      // lineGap/lineGapMode 원시 키 — fixed/fixed-min에서 base lineHeight가
      // 결정적이지 않다. (fixed-min, 3) vs (fixed-min, 3.5)는 base 동일(=fs)이지만
      // 인라인 maxFs < lineGap 라인의 per-line 높이가 다르므로 원시 값도 키에
      // 포함해 stale 캐시 히트를 방지한다. _computePrefixHash와 동일 키를 유지한다.
      "lg:" + this.effectiveParagraphStyle.lineGap!,
      "lgm:" + (this.effectiveParagraphStyle.lineGapMode ?? DEFAULT_LINE_GAP_MODE),
      "wr:" + this.widthRatio,
      "ls:" + this.effectiveTextStyle.letterSpacing!,
      "sr:" + this.spaceRatio,
      "fs:" + this.effectiveTextStyle.fontSize!,
      // 문단 기본 폰트 패밀리 — _charWidthMm의 폰트 소스(inlineStyle 미지정 시
      // 빈 문자열 폴백 → FontLoader 기본)는 이 값에서 갈린다 — 실측 결함: 폰트
      // 패밀리 교체가 재래핑 0회(글자 폭이 폰트별 상이하므로 stale 배치 —
      // docs/PERFORMANCE.md §2.11 사례).
      "ffn:" + (this.effectiveTextStyle.fontFamily ?? ""),
      "ph:" + (this._inheritStyle?.parentHeight ?? 0),
      // charOffsets(정렬), alignOffsetMm(수직 정렬), free regions(들여쓰기)에
      // 반영되는 필드. DOM 경로에서는 data setter가 resetIncrementalState()로
      // 캐시를 무효화하지만, 엔진 직접 경로(Node.js / 향후 canvas 렌더링)에서는
      // paragraphStyle/textStyle 개별 setter만으로 캐시가 살아 있으므로
      // 해시에 포함해 stale 히트를 방지한다.
      "ta:" + this.effectiveParagraphStyle.textAlign!,
      "va:" + this.effectiveParagraphStyle.verticalAlign!,
      // 걸침 여부는 라인 경계 교정(걸침/금칙)과 charOffsets에 직접 개입하므로
      // 해시에 포함해야 한다.
      "hp:" + JSON.stringify(this.effectiveParagraphStyle.hangingPunctuation ?? false),
      // 워드 래핑 여부는 배치(워드 단위 라인 브레이크)에 직접 개입하므로
      // 해시에 포함해야 한다. _computePrefixHash와 동일 키.
      "ww:" + (this.effectiveParagraphStyle.wordWrap ?? false),
      // 부모 프레임 모서리 둥글기/타원 — 라인 인셋에 직접 개입하므로 해시에
      // 포함한다. 경계가 없으면 빈 문자열(키 미추가) — 기존 해시와 바이트 동일.
      // _computePrefixHash와 동일 키.
      ...(cornerKey ? ["cr:" + cornerKey] : [] as string[]),
      ...(shapeKey ? ["sh:" + shapeKey] : [] as string[]),
      ...((this.effectiveParagraphStyle.spaceBefore ?? 0) !== 0 ? ["sb:" + this.effectiveParagraphStyle.spaceBefore] : [] as string[]),
      ...((this.effectiveParagraphStyle.spaceAfter ?? 0) !== 0 ? ["sa:" + this.effectiveParagraphStyle.spaceAfter] : [] as string[]),
      ...((this.effectiveParagraphStyle.leftIndent ?? 0) !== 0 ? ["li:" + this.effectiveParagraphStyle.leftIndent] : [] as string[]),
      ...((this.effectiveParagraphStyle.rightIndent ?? 0) !== 0 ? ["ri:" + this.effectiveParagraphStyle.rightIndent] : [] as string[]),
      ...((this.effectiveParagraphStyle.firstLineIndent ?? 0) !== 0 ? ["fli:" + this.effectiveParagraphStyle.firstLineIndent] : [] as string[]),
      ...(this.effectiveParagraphStyle.listStyle !== undefined ? ["ls:" + JSON.stringify(this.effectiveParagraphStyle.listStyle)] : [] as string[]),
      ...(this._getListSeedHashKey() !== undefined ? ["lseed:" + this._getListSeedHashKey()] : [] as string[]),
      ...(this._paragraphBlockHashSegs() ?? [] as string[]),
      ...(this._contentFrom > 0 ? ["tf:" + this._contentFrom] : [] as string[]),
      ...((this._columnBodyHeightMm?.length ?? 0) > 0
        ? ["fbl:" + this._columnBodyHeightMm!.map((v) => Math.round(v * 1e6) / 1e6).join(",")]
        : [] as string[]),
      // 경계 교정 clamp는 키에 넣지 않는다 — clamp는 소모되는 일회성 입력이고,
      // 그 결과는 committed 상태다. pending clamp는 캐시 조회를 우회해
      // (`_layoutTextIntoColumns`의 pendingClamp 분기) 반드시 적용된다.
    );

    return parts.join("|");
  }

  /**
   * 구조적 레이아웃만 계산하고 캐싱한다. 컬럼 폭, 간격, lineHeight 등을
   * private 필드에 저장한다.
   * 내부적으로 `_initStructureAndMeasureColumns()`를 호출한다.
   */
  public layoutStructure(): void {
    this._initStructureAndMeasureColumns();
  }

  /**
   * 문자 단위 줄바꿈 렌더링을 실행한다. `layoutStructure()`가 먼저 호출되어
   * 구조 데이터가 준비되어 있어야 한다.
   * 내부적으로 `_layoutTextIntoColumns()`를 호출한다.
   */
  public layoutText(): void {
    if (!this._data.parentFrame) {
      throw createNoParentError('TextFrameEngine', 'appendChildContentEngine');
    }
    if (!this._isMeasuringContentHeight) {
      this._measuredContentHeightCache = null;
    }
    this._layoutTextIntoColumns();
    if (this._footnoteContext !== undefined) {
      this._solveFootnotesForColumns();
    } else if (this._footnoteAreaResults.length > 0) {
      this._footnoteAreaResults = [];
    }
    this._dirty = false;
    // 레이아웃 확정 시점의 plainText와 일치하는 상태에서 walk 캐시(consumedNewline 포함)를
    // 고정해, 이후 textContent 변경(hasPendingChanges=true) 시 stale _columnContents와
    // 새 plainText가 혼용되지 않도록 한다.
    this._cursorLineWalk();
  }

  get footnoteAreaResults(): readonly FootnoteAreaResult[] {
    return this._footnoteAreaResults;
  }

  get footnoteCarryOut(): FootnoteCarryOver | undefined {
    return this._footnoteAreaResults[this._footnoteAreaResults.length - 1]?.carryOverOut;
  }

  /**
   * 이 프레임에 배치된 미등록 글리프 목록.
   *
   * 본문·목록 마커·각주(텍스트 프레임 각주 영역)를 결정론적 순서로 스캔한
   * 발생 목록을 반환한다. 판정은 `isMissingGlyph` 단일 소스며, 텍스트 데이터
   * (Unicode)는 변경하지 않는다. DOM 하이라이트·`missing-glyph` 이벤트·Preflight가
   * 이 목록(또는 같은 판정)을 소비한다.
   */
  public get missingGlyphs(): readonly MissingGlyphInfo[] {
    if (this._missingGlyphsCache === null) {
      this._missingGlyphsCache = this._collectMissingGlyphs();
    }
    return this._missingGlyphsCache;
  }

  private _collectMissingGlyphs(): MissingGlyphInfo[] {
    const result: MissingGlyphInfo[] = [];

    for (let c = 0; c < this._columnContents.length; c++) {
      const column = this._columnContents[c];
      if (!column) continue;
      for (let li = 0; li < column.length; li++) {
        const line = column[li];
        if (!line) continue;

        if (line.firstOfBlock === true && line.listMarker !== undefined) {
          const marker = line.listMarker;
          this._scanMissingGlyphs(
            result,
            Array.from(marker.text),
            () => marker.style,
            (mi) => ({ region: "list-marker", columnIndex: c, lineIndex: li, partIndex: -1, charIndex: mi }),
          );
        }

        for (let pi = 0; pi < line.parts.length; pi++) {
          const part = line.parts[pi];
          if (!part) continue;
          this._scanMissingGlyphs(
            result,
            part.content,
            (j) => part.inlineStyles?.[j],
            (j) => ({ region: "body", columnIndex: c, lineIndex: li, partIndex: pi, charIndex: j }),
          );
        }
      }
    }

    for (let c = 0; c < this._footnoteAreaResults.length; c++) {
      const fnArea = this._footnoteAreaResults[c];
      if (!fnArea) continue;
      for (let bi = 0; bi < fnArea.blocks.length; bi++) {
        const blk = fnArea.blocks[bi];
        if (!blk) continue;
        for (let li = 0; li < blk.lines.length; li++) {
          const line = blk.lines[li];
          if (!line) continue;
          for (let pi = 0; pi < line.parts.length; pi++) {
            const part = line.parts[pi];
            if (!part) continue;
            this._scanMissingGlyphs(
              result,
              part.content,
              (j) => part.inlineStyles?.[j],
              (j) => ({
                region: "footnote",
                columnIndex: c,
                lineIndex: li,
                partIndex: pi,
                charIndex: j,
                footnoteId: blk.footnoteId,
                blockIndex: bi,
              }),
            );
          }
        }
      }
    }

    return result;
  }

  private _footnoteContextEquals(
    a: TextFrameFootnoteContext | undefined,
    b: TextFrameFootnoteContext | undefined,
  ): boolean {
    if (a === b) return true;
    if (a === undefined || b === undefined) return false;
    if (a.options !== b.options || a.endnoteOptions !== b.endnoteOptions || a.carryFrom !== b.carryFrom) {
      return false;
    }
    if ((a.bodyRevision ?? 0) !== (b.bodyRevision ?? 0)) return false;
    // carryOverIn은 배치 입력(분할 간주 잔여분)의 실제 변경이다 — 비교 대상에서 누락하면
    // 다른 필드가 동일할 때 컨텍스트가 '동일'로 판정되어 캐리가 적용되지 않는다.
    const aCarry = a.carryOverIn;
    const bCarry = b.carryOverIn;
    if ((aCarry === undefined) !== (bCarry === undefined)) return false;
    if (aCarry !== undefined && bCarry !== undefined) {
      if (aCarry.footnoteId !== bCarry.footnoteId || aCarry.fromLineIdx !== bCarry.fromLineIdx) {
        return false;
      }
    }
    // 밴드 억제 플래그도 배치 입력의 실제 변경이다 — 셀 밴드 → 프레임 스트림 전환에서
    // 플래그가 비교에서 누락되면 잔존 밴드 캐시가 무효화되지 않는다(WU-F1).
    if ((a.suppressFootnoteArea ?? false) !== (b.suppressFootnoteArea ?? false)) return false;
    if (a.footnotesById.size !== b.footnotesById.size || a.noteNumbers.size !== b.noteNumbers.size) {
      return false;
    }
    for (const [id, note] of a.footnotesById) {
      if (b.footnotesById.get(id) !== note) return false;
    }
    for (const [id, num] of a.noteNumbers) {
      const other = b.noteNumbers.get(id);
      if (other === undefined || other.referenceText !== num.referenceText || other.noteText !== num.noteText) {
        return false;
      }
    }
    const aEn = a.endnoteNumbers;
    const bEn = b.endnoteNumbers;
    if ((aEn?.size ?? 0) !== (bEn?.size ?? 0)) return false;
    for (const [id, num] of aEn ?? []) {
      const other = bEn?.get(id);
      if (other === undefined || other.referenceText !== num.referenceText || other.noteText !== num.noteText) {
        return false;
      }
    }
    return true;
  }

  public setFootnoteContext(ctx: TextFrameFootnoteContext | undefined): void {
    if (this._footnoteContextEquals(this._footnoteContext, ctx)) return;
    this._footnoteContext = ctx;
    this._parsedContentsCache = null;
    this._layoutCache = null;
    this._prefixCache = null;
    this._plainTextCache = null;
    this._styleRuns = null;
    this._blockRanges = null;
    this._columnBodyHeightMm = null;
    // drawList는 각주 글리프(buildFootnoteGlyphAreas)를 포함하는데, drawList 캐시
    // 게이트(_computeLayoutInputHash)는 각주 본문을 키에 넣지 않으므로 컨텍스트가
    // 바뀌어도 stale 히트가 된다. 컨텍스트 변경은 drawList 입력의 실질 변경이므로
    // 캐시를 무효화한다 (아니면 각주 타이핑이 canvas에 반영되지 않는다).
    this._drawListCache = null;
    if (ctx === undefined) {
      this._textContent = this._rawTextContent;
    } else {
      const viewed = this._applyFootnoteReferenceView(this._rawTextContent);
      if (viewed !== undefined) this._textContent = viewed;
    }
    this._dirty = true;
  }

  /**
   * 각주·미주 참조 토큰 런의 표시 문자열을 `noteNumbers`의 참조 문자열로 재조정한
   * 레이아웃 뷰를 반환한다. 저장값이 이미 최신이어 참조 번호 치환이 불필요해도,
   * 참조 토큰이 있으면 **항상 새 배열 참조**를 돌려준다.
   *
   * 이유: 파싱 결과(`_parseContents`)는 참조 번호 치환뿐 아니라 각주/미주 옵션
   * (`referencePosition`의 윗첨자·아래첨자, `referenceCharacterStyleName`)에도
   * 의존하는데, 공유 파싱 캐시(`_PARSED_CONTENTS_BY_REF`)는 `_textContent` **참조만**
   * 키로 삼는다. 컨텍스트 무장 전(`_layoutThreads`)에 파싱된 콘텐츠(윗첨자 미적용)가
   * 이 참조 키로 남아 있으면, 무장 후 재파싱이 stale 히트해 윗첨자가 적용되지 않는다.
   * 무장 시 참조를 새로 만들면 공유 캐시가 자연히 miss해 컨텍스트를 반영한 파싱이
   * 수행된다. 참조 번호가 실제로 바뀌면 `substituteNoteReferences`가 이미 새 배열을
   * 반환하므로 그대로 쓴다.
   */
  private _applyFootnoteReferenceView(content: string | (string | TextInlineData)[]): string | (string | TextInlineData)[] {
    const ctx = this._footnoteContext;
    if (ctx === undefined) return content;
    if (!Array.isArray(content)) return content;
    const hasNoteTokens = content.some(
      (item) => typeof item !== "string" && (item.footnoteId !== undefined || item.endnoteId !== undefined),
    );
    if (!hasNoteTokens) return content;
    const substituted = substituteNoteReferences(content, {
      footnotes: ctx.noteNumbers,
      endnotes: ctx.endnoteNumbers ?? new Map<string, ResolvedNoteNumber>(),
    });
    return substituted === content ? content.slice() : substituted;
  }

  private _collectBodyLineMetrics(): { colsMetrics: BodyLineMetrics[][]; anyFootnote: boolean } {
    const startPos = this._contentFrom > 0 ? this._plainOffsetToContentsPos(this._contentFrom) : null;
    let blockIdx = startPos?.blockIdx ?? 0;
    let runIdx = startPos?.runIdx ?? 0;
    let charIdx = startPos?.charIdx ?? 0;

    const nextFootnoteId = (): string | undefined => {
      while (blockIdx < this._contents.length) {
        const runs = this._contents[blockIdx];
        if (runIdx >= runs.length) {
          blockIdx++;
          runIdx = 0;
          charIdx = 0;
          continue;
        }
        const run = runs[runIdx];
        if (charIdx >= run.content.length) {
          runIdx++;
          charIdx = 0;
          continue;
        }
        const fid = run.footnoteId;
        charIdx++;
        return fid;
      }
      return undefined;
    };

    const baseLineH = this._lineHeight;
    const baseLineGapMm = this._lineHeight - this.fontSize;
    const colsMetrics: BodyLineMetrics[][] = [];
    let anyFootnote = false;

    for (let c = 0; c < this._columnContents.length; c++) {
      const col = this._columnContents[c] ?? [];
      const colMetrics: BodyLineMetrics[] = [];
      let cumY = 0;
      for (let li = 0; li < col.length; li++) {
        const line = col[li];
        const lh = line?.lineHeight ?? baseLineH;
        const sb = line?.spaceBefore ?? 0;
        const sa = lineSpaceAfterMm(line);
        const passBottomMm = cumY + sb + lh - baseLineGapMm;
        cumY = cumY + sb + lh + sa;

        const fids: string[] = [];
        for (const part of line?.parts ?? []) {
          for (let j = 0; j < part.content.length; j++) {
            const fid = nextFootnoteId();
            if (fid !== undefined && !fids.includes(fid)) {
              fids.push(fid);
              anyFootnote = true;
            }
          }
        }
        colMetrics.push({ lineIndex: li, bottomMm: passBottomMm, footnoteIds: fids });
      }
      colsMetrics.push(colMetrics);
    }

    return { colsMetrics, anyFootnote };
  }

  /**
   * 각주 영역 제한(컬럼 하단 점유 높이)을 배치 패스 컬럼 높이에 반영해
   * 밀린 본문이 다음 컬럼·다음 체인 프레임으로 자연히 흐르도록 수렴시킨다.
   * 출력 잘라내기(slice)가 아니라 배치 입력(컬럼별 본문 높이 한계)을 반복
   * 갱신하는 단일 소스이며, `_footnoteAreaResults[k].bodyMaxBottomMm`이
   * 다음 패스의 컬럼 높이 한계로 사용된다.
   */
  private _solveFootnotesForColumns(): void {
    const ctx = this._footnoteContext;
    if (!ctx) {
      this._footnoteAreaResults = [];
      return;
    }
    if (ctx.suppressFootnoteArea === true) {
      // 참조 마커 뷰만 적용 — 프레임 스트림 소유 계약(WU-F1). 본문 높이 한계
      // (`_columnBodyHeightMm`)을 건드리지 않는다: 밴드가 사라진 셀의 본문은
      // 컬럼 전체를 다시 쓸 수 있어야 measureContentHeightMm 합성도 자연스럽다.
      this._footnoteAreaResults = [];
      return;
    }

    const colHeightMm = Math.max(0, this._inheritStyle?.parentHeight ?? 0);
    const measuring = this._isMeasuringContentHeight;
    const isStoryEnd = measuring ? true : !this._isThreadtextFrame || this._threadTail;
    const anchorToBody = measuring || (isStoryEnd && ctx.options.placeEndOfStoryAtBottom === true);

    const measure = new Map<string, MeasuredFootnote>();
    const makeMeasurer = (widthMm: number, absLeftMm: number) => (
      footnoteId: string,
      fromLineIdx?: number,
      yOffsetMm?: number,
    ): MeasuredFootnote => {
      const hasOverlay = (this._data.overlayEngines?.length ?? 0) > 0;
      const yKey = hasOverlay && yOffsetMm !== undefined ? `@y${Math.round(yOffsetMm * 1000)}` : "";
      const key = `${footnoteId}@${fromLineIdx ?? 0}@${Math.round(widthMm * 1000)}${yKey}`;
      const cached = measure.get(key);
      if (cached !== undefined) return cached;
      if (hasOverlay && yOffsetMm !== undefined) {
        const bandAbsTop = this._data.parentAbsRect.absTop + yOffsetMm;
        const measured = this._measureFootnoteAt(widthMm, colHeightMm, absLeftMm, ctx, footnoteId, fromLineIdx, bandAbsTop);
        measure.set(key, measured);
        return measured;
      }
      const first = this._measureFootnoteAt(widthMm, colHeightMm, absLeftMm, ctx, footnoteId, fromLineIdx);
      if (!hasOverlay || first.totalHeightMm <= 0) {
        measure.set(key, first);
        return first;
      }
      const bandAbsTop = this._data.parentAbsRect.absTop + Math.max(0, colHeightMm - first.totalHeightMm);
      const refined = this._measureFootnoteAt(widthMm, colHeightMm, absLeftMm, ctx, footnoteId, fromLineIdx, bandAbsTop);
      measure.set(key, refined);
      return refined;
    };

    const limitsEqual = (a: number[] | null, b: number[] | null): boolean => {
      if (a === b) return true;
      if (a === null || b === null || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) {
        if (Math.abs((a[i] ?? 0) - (b[i] ?? 0)) > 1e-9) return false;
      }
      return true;
    };
    const seenLimits = new Map<string, FootnoteAreaResult[]>();

    let carry = ctx.carryOverIn;
    const carryFrame = ctx.carryFrom;
    if (carry === undefined && carryFrame !== undefined) {
      const pulled = carryFrame.footnoteCarryOut;
      if (pulled !== undefined) carry = pulled;
    }

    let results: FootnoteAreaResult[] = [];

    const spanned = ctx.options.spanFootnotesAcrossColumns && this._columnContents.length > 1;
    const frameWidthMm = this.inheritStyle.parentWidth;
    const colWidths = this._columnWidths;

    for (let iter = 0; iter <= this.columnCount + 2; iter++) {
      const { colsMetrics, anyFootnote } = this._collectBodyLineMetrics();

      if (!anyFootnote && carry === undefined) {
        // 가시 본문에 각주 참조가 없다. 한계가 남아 있으면 참조 줄과 각주가 후속
        // 컬럼/프레임으로 이월된 상태다 — 컬럼 할당을 되돌리지 않는다(이월 상태 고정).
        // 각주 삭제 회수는 setFootnoteContext의 컨텍스트 변경 리셋이 담당한다.
        this._footnoteAreaResults = [];
        return;
      }

      results = [];
      let spannedPushedLimits: number[] | undefined;
      if (spanned) {
        const solved = solveSpanningFootnotes({
          columnHeightMm: colHeightMm,
          columnsBodyLines: colsMetrics,
          ...(carry !== undefined && { carryOverNote: carry }),
          options: ctx.options,
          measureFootnote: makeMeasurer(frameWidthMm, this._data.parentAbsRect.absLeft),
          anchorToBody,
          allowColumnReflow: true,
        });
        results.push(solved.footnoteResult);
        spannedPushedLimits = solved.pushedBodyLimitsMm;
      } else {
        let colLeftOffset = 0;
        let iterCarry = carry;
        for (let c = 0; c < this._columnContents.length; c++) {
          const colW = colWidths[c] ?? frameWidthMm;
          const res = solveColumnWithFootnotes({
            columnHeightMm: colHeightMm,
            bodyLines: colsMetrics[c] ?? [],
            ...(iterCarry !== undefined && { carryOverNote: iterCarry }),
            options: ctx.options,
            measureFootnote: makeMeasurer(colW, this._data.parentAbsRect.absLeft + colLeftOffset),
            anchorToBody,
          });
          results.push(res);
          iterCarry = res.carryOverOut;
          colLeftOffset += colW + (this._gaps[c] ?? 0);
        }
      }

      // 스팬 수렴은 전 컬럼이 동일 밴드 하단을 공유한다(InDesign 스팬 계약) — 단일
      // 결과를 복제하고, 경계 진동 이월이 확정되면 컬럼별 푸시 한계를 적용한다.
      const firstResultBottom = results[0]?.bodyMaxBottomMm;
      const nextLimits = spanned
        ? (spannedPushedLimits ??
          Array.from({ length: this._columnContents.length }, () => firstResultBottom ?? 0))
        : results.map((res) => res.bodyMaxBottomMm);
      const signature = nextLimits.map((v) => Math.round(v * 1e6) / 1e6).join(",");
      const revisited = seenLimits.get(signature);
      if (revisited !== undefined) {
        // 주기 상태(예: 이월한계와 본문 회복이 교대하는 경우) — 마지막 해석의 한계를
        // 레이아웃에 고정해 렌더 상태와 확정 결과를 일치시키고 종료한다.
        this._columnBodyHeightMm = [...nextLimits];
        this._layoutTextIntoColumns();
        this._footnoteAreaResults = results;
        return;
      }
      seenLimits.set(signature, results);
      if (limitsEqual(nextLimits, this._columnBodyHeightMm)) {
        this._footnoteAreaResults = results;
        return;
      }
      this._columnBodyHeightMm = [...nextLimits];
      this._layoutTextIntoColumns();
    }

    this._footnoteAreaResults = [];
  }

  private _measureFootnoteAt(
    widthMm: number,
    maxHeightMm: number,
    absLeftMm: number,
    ctx: TextFrameFootnoteContext,
    footnoteId: string,
    fromLineIdx?: number,
    absTopMmOverride?: number,
  ): MeasuredFootnote {
    const registeredNote = ctx.footnotesById.get(footnoteId);
    const note = registeredNote ?? { id: footnoteId, content: "" };
    const numberInfo = ctx.noteNumbers.get(footnoteId);
    const numText = numberInfo?.noteText ?? "1";
    if (registeredNote === undefined) warnUnresolvedNoteNumber(footnoteId, "measure-note");
    if (numberInfo === undefined) warnUnresolvedNoteNumber(footnoteId, "measure-number");
    const { textStyle: fnInheritText, paragraphStyle: fnInheritPara } = this.resolveFootnoteEffectiveStyles();
    const baseParams = {
      note,
      noteNumberText: numText,
      options: ctx.options,
      widthMm,
      maxHeightMm,
      ...(fromLineIdx !== undefined && { fromLineIdx }),
      inheritTextStyle: fnInheritText,
      inheritParagraphStyle: fnInheritPara,
      resources: this._resources,
      ...(this._namedStyles !== undefined && { styles: this._namedStyles }),
      overlayEngines: this._data.overlayEngines,
      parentFrame: this._data.parentFrame,
      absLeftMm,
    };
    const first = measureFootnoteWithEngine({
      ...baseParams,
      absTopMm: absTopMmOverride ?? this._data.parentAbsRect.absTop,
    });
    if (absTopMmOverride !== undefined
      || (this._data.overlayEngines?.length ?? 0) === 0
      || first.totalHeightMm <= 0) {
      return first;
    }
    const bandAbsTop = this._data.parentAbsRect.absTop + Math.max(0, maxHeightMm - first.totalHeightMm);
    return measureFootnoteWithEngine({ ...baseParams, absTopMm: bandAbsTop });
  }

  /**
   * 각주 영역 렌더링(DOM/Canvas/Print)용 해석된 유효 각주 텍스트·문단 스타일을 반환한다.
   * InDesign 표준처럼 각주 본문은 지정 문단 스타일이 없으면 본문 스타일을 그대로 상속한다 (기본 축소 없음).
   */
  public resolveFootnoteEffectiveStyles(): { textStyle: TextStyle; paragraphStyle: ParagraphStyle } {
    return resolveFootnoteEffectiveStylesFromBase(
      this.effectiveTextStyle,
      this.effectiveParagraphStyle,
      this._footnoteContext?.options.footnoteParagraphStyleName,
      this._namedStyles,
    );
  }

  /**
   * 표시 컨텐츠에 적용된 각주 번호 prefix 구성요소를 반환한다.
   *
   * 각주 인컨텍스트 편집이 표시 오프셋 ↔ note 본문 오프셋을 환산할 때 소비한다.
   */
  public getFootnotePrefix(footnoteId: string): { noteNumberText: string; separator: string } | undefined {
    const ctx = this._footnoteContext;
    if (ctx === undefined) return undefined;
    if (ctx.footnotesById.size === 0) return undefined;
    const numberInfo = ctx.noteNumbers.get(footnoteId);
    if (numberInfo === undefined) warnUnresolvedNoteNumber(footnoteId, "prefix");
    return {
      noteNumberText: numberInfo?.noteText ?? "1",
      separator: ctx.options.separator,
    };
  }

  /**
   * 오버랩 문맥(overlayEngines, parentAbsRect, inheritStyle)만 경량 갱신한다.
   *
   * `data` setter와 달리 `_layoutCache`를 무효화하지 않는다.
   * 프레임 드래그/리사이즈 시 오버랩 관계가 변할 수 있지만,
   * 텍스트 레이아웃 입력 해시가 동일하면 캐시된 결과를 재사용한다.
   * `_overlayRectsMm`만 null로 리셋하여 다음 `_detectTextWrapWithCache`가
   * 새 rect를 구성하도록 한다.
   *
   * @param overlayEngines - 새 오버랩 엔진 배열
   * @param parentAbsRect - 새 부모 프레임 절대 사각형
   * @param inheritStyle - 새 상속 스타일 (parentHeight/parentWidth 포함)
   * @param absTransform - 새 소유 프레임 S(지면 절대)→P 아핀 — 승격된
   *   absTransformS 주입 (docs/ENGINE.md § 13.2).
   *   생략 시 기존 값 유지 — 회전 0 문서에서는 항상 생략된다 (기존 계약 무영향).
   */
  public updateOverlayContext(
    overlayEngines: FrameEngine[],
    parentAbsRect: AbsRect,
    inheritStyle: InheritStyle,
    absTransform?: AbsTransform,
  ): void {
    const oldParentWidth = this._data.inheritStyle?.parentWidth;
    const oldInherit = this._inheritStyle;
    const metricsChanged =
      oldInherit?.fontSize !== inheritStyle.fontSize ||
      oldInherit?.lineGap !== inheritStyle.lineGap ||
      oldInherit?.lineGapMode !== inheritStyle.lineGapMode;
    this._data = {
      ...this._data,
      overlayEngines,
      parentAbsRect,
      inheritStyle,
      ...(absTransform !== undefined ? { absTransform } : {}),
    };
    this._inheritStyle = inheritStyle;
    this._effectivePsDirty = true;
    this._effectiveTsDirty = true;
    this._overlayRectsMm = null;
    // 부모 폭이 변하면 컬럼 폭 파생 상태를 재계산한다 — columnWidths는
    // data setter(_applyColumnGapFromData)에서만 계산되므로, 이 경량 갱신이
    // 폭만 바꾸면 무효한 columnWidths(초기 시간차의 parentWidth 0에서 온
    // 음수)가 REUSE 판정을 우회해 영구 고착된다. 실측 회귀: 초기 reconcile
    // 시간차에 parentWidth 0으로 생성된 PE가 이후 371 갱신에서 columnWidths
    // -3.33을 유지해 315개 빈 라인으로 렌더됨 (IME/일반 문단 공통).
    if (oldParentWidth !== inheritStyle.parentWidth) {
      this._applyColumnGapFromData();
    }
    // 폰트 메트릭(fontSize/lineGap/lineGapMode)이 바뀌면 `_lineHeight`와 배치를
    // 재계산한다 — 명명 스타일 fold가 fontSize/lineGap을 바꿔도
    // structureUnchanged가 이를 감지하지 못하는 경우(같은 styleName·같은
    // parentWidth/Height)에 updateOverlayContext로 우회되어 `_lineHeight`가
    // 초기 기본값으로 고착되는 회귀를 막는다 (verify-named-style S3·S5).
    if (metricsChanged) {
      this._initLayoutMetrics();
      // `_initLayoutMetrics()`가 `_columnContents = []`로 비우므로 레이아웃
      // 캐시까지 무효화해야 한다 — 캐시가 남아 `hasLayoutCache === true`면
      // `_refreshTextFrameOverlays`가 `layoutText()`를 건너뛰어 텍스트가 통째로
      // 증발한다 (결함 3 잔여 엣지케이스).
      this.resetIncrementalState();
    }
  }

  /**
   * 증분 렌더링 상태를 초기화한다. 구조 변경 후 전체 재생성을 보장하기 위해
   * `previousLineCount`와 `previousOverflow`를 -1로 설정한다.
   */
  public resetIncrementalState(): void {
    if (this._renderShapePreserved) {
      // preserveRenderShapeAcrossReset()이 예약한 형태 유지 요청이 있으면
      // 라인 수/오버플로우 센티널만 보존하고 캐시는 무효화한다.
      const { lineCount, overflow } = this._renderShapePreserved;
      this._previousLineCount = lineCount;
      this._previousOverflow = overflow;
      this._renderShapePreserved = null;
    } else {
      this._previousLineCount = -1;
      this._previousOverflow = -1;
    }
    this._layoutCache = null;
    this._overlayRectsMm = null;
    this._cursorLineWalkCache = null;
    this._drawListCache = null;
    this._measuredContentHeightCache = null;
    this._missingGlyphsCache = null;
    this._missingGlyphDetectCache.clear();
    this._invalidateListMarkerCaches();
  }

  /**
   * 색상 리소스(같은 이름의 Lab/Tint/Overprint 변경 포함) 반영 후
   * 증분 캐시를 무효화하고 장식선 색상을 재해석한다.
   *
   * @returns 없음
   * @throws 없음
   */
  public refreshStyleResources(): void {
    this.resetIncrementalState();
    this._charOuterStyleCache = new _LRU(5000);
    this._charFlatStyleTextCache = new _LRU(5000);
    this._charFlatStyleTopCache = new _LRU(5000);
    if (this._columnContents.length > 0) {
      this._computeDecorations();
    }
  }

  /**
   * 다음 `data` setter의 `resetIncrementalState()`가 라인 수/오버플로우
   * 센티널을 보존하도록 현재 렌더 형태를 예약한다.
   *
   * 래핑(line breaking)에 영향을 주지 않는 스타일 변경(예: `textAlign`)은
   * 라인 수가 불변하다. 그런데 `data` setter는 센티널을 -1로 리셋하여
   * `_perfShouldFullRecreate()`가 항상 true가 되고, DOM diff 경로가 차단되어
   * 전체 span 재생성(2000자 문단에서 ~30ms)이 발생한다. 이 메서드로 렌더 직전
   * 형태를 예약하면 `layoutText()`가 커밋한 새 형태와 비교되고, 라인 수가 같으면
   * 증분 diff(position-only 델타)가 실행된다.
   *
   * 안전 가드: `layoutText()` 후 라인 수/오버플로우가 실제로 다르면
   * `_perfShouldFullRecreate()` 비교가 false→true로 정상 전체 재생성한다.
   * 예약은 1회성이며, 이후 `data` setter 호출에는 다시 -1 센티널이 적용된다.
   *
   * @returns void
   *
   * @example
   * ```ts
   * // 정렬 변경: 래핑 불변이므로 형태 보존 예약 후 data 주입
   * engine.preserveRenderShapeAcrossReset();
   * textFrame.layout();  // data setter → 센티널 보존
   * ```
   */
  public preserveRenderShapeAcrossReset(): void {
    this._renderShapePreserved = {
      lineCount: this._previousLineCount,
      overflow: this._previousOverflow,
    };
  }

  /**
   * 컬럼 스타일 생성 (라인 절대 위치 기반 컨테이너).
   *
   * `overflow`는 걸침표 설정에 따라 조건화된다 — 걸침 ON이면 걸침 글자가
   * 컬럼 밖으로 페인트되어야 하므로 `'visible'`, OFF면 기존 방어 동작인
   * `'hidden'`을 유지한다 (기존 렌더링과 byte 동일).
   *
   * @param idx - 컬럼 인덱스 (0-based)
   * @returns 컬럼 CSS 스타일 객체
   * @throws 없음
   */
  public genColumnStyle(idx: number): Partial<CSSStyleDeclaration> {
    const left = this._columnWidths.slice(0, idx).reduce((a, b) => a + b, 0) + this._gaps.slice(0, idx).reduce((a, b) => a + b, 0);
    const height = this._inheritStyle.parentHeight;
    const width = this._columnWidths[idx];
    const hang = this._hangingConfig();
    const anyBlockHang = this._paragraphs?.some((_, bi) => {
      const cfg = hangingConfig(this._getBlockParagraphStyle(bi).hangingPunctuation);
      return cfg.lineEnd || cfg.lineStart;
    }) ?? false;
    const hasHang = hang.lineEnd || hang.lineStart || anyBlockHang;

    return {
      boxSizing: "border-box",
      display: "block",
      height: `${height}mm`,
      left: `${left}mm`,
      lineHeight: `1em`,
      maxHeight: `${height}mm`,
      maxWidth: `${width}mm`,
      minHeight: `${height}mm`,
      minWidth: `${width}mm`,
      // 걸침 ON: 걸침 글자가 컬럼 밖으로 렌더링되므로 클리핑을 해제한다.
      // OFF: 기존 방어 동작(hidden) 유지 — byte-identical.
      overflow: hasHang ? "visible" : "hidden",
      position: "absolute",
      top: "0",
      width: `${width}mm`,
    };
  }

  /**
   * 줄 스타일 생성.
   *
   * 라인 높이는 문단 기본 `fontSize` 기준으로 항상 고정이다. 인라인 폰트가
   * 커도 라인 높이가 변하지 않으며, 큰 폰트의 글자는 하단 앵커로 배치된다
   * (span의 `top` 계산은 `LayoutColumnElement`가 담당).
   *
   * `columnIndex` + `lineIndex` → `position: absolute` + `top` (verticalAlign offset + lineIndex × lineHeight)
   *
   * 엔진 우선 원칙: 엔진이 각 라인의 절대 y 좌표를 산출하고 DOM은 좌표에 라인을 배치한다.
   * `top` = `alignOffsetMm + lineIndex × lineHeight` (mm)로,
   * `buildTextFramePrintPostData`의 `lineTopMm` 계산과 동일하다.
   *
   * @param columnIndex - 컬럼 인덱스 (0-based). `top` 계산에 필요.
   * @param lineIndex - 컬럼 내 라인 인덱스 (0-based). `top` 계산에 필요.
   * @returns 줄 CSS 스타일 객체. `columnIndex`/`lineIndex` 생략 시 `position: absolute` 미적용 (레거시 호환).
   * @example
   * ```ts
   * // 2번째 컬럼의 3번째 라인 스타일
   * const style = engine.genLineStyle(1, 2);
   * // top = alignOffsetMm + 2 * lineHeight (mm)
   * ```
   */
  public genLineStyle(columnIndex?: number, lineIndex?: number): Partial<CSSStyleDeclaration> {
    const positionStyle: Partial<CSSStyleDeclaration> = {};
    if (columnIndex !== undefined && lineIndex !== undefined) {
      const baseFontSizeMm = this.fontSize;
      const column = this._columnContents[columnIndex] ?? [];
      const { alignOffsetMm, lineExtraGapMm } = this._columnVerticalLayoutMmAt(column, columnIndex, baseFontSizeMm);
      const cumulativeTop = this._getCumulativeLineTop(columnIndex, lineIndex);
      const isLastLine = lineIndex === column.length - 1;
      const lineMaxFontSize = column[lineIndex]?.maxFontSize ?? baseFontSizeMm;
      positionStyle.position = "absolute";
      positionStyle.top = `${alignOffsetMm + cumulativeTop + lineIndex * lineExtraGapMm}mm`;
      positionStyle.height = `${isLastLine ? lineMaxFontSize : this._getLineHeightForLine(columnIndex, lineIndex)}mm`;
    }

    return {
      display: "flex",
      flexDirection: "row",
      flexWrap: "nowrap",
      flexShrink: "0",
      maxWidth: "100%",
      width: "100%",
      ...positionStyle,
    };
  }

  /**
   * 파트 스타일 생성.
   *
   * - `letterSpacing` → em 단위 적용
   * - `textAlign` → `justify-content` 매핑 ('justify' → 'space-between')
   *
   * 인라인 스타일(폰트/색상)은 라인/파트가 아닌 글자(span) 단위로 적용된다.
   *
   * @returns 파트 CSS 스타일 객체
   */
  public genPartStyle(): Partial<CSSStyleDeclaration> {
    const textAlign = this.effectiveParagraphStyle.textAlign!;

    let justifyContent: "center" | "flex-start" | "flex-end" | "space-between";
    switch (textAlign) {
      case "center":
        justifyContent = "center";
        break;
      case "left":
        justifyContent = "flex-start";
        break;
      case "right":
        justifyContent = "flex-end";
        break;
      default:
        justifyContent = "space-between";
        break;
    }

    return {
      display: "inline-flex",
      flexDirection: "row",
      flexWrap: "nowrap",
      alignItems: "baseline",
      justifyContent,
    };
  }

  /**
   * 글자 스타일 캐시 키를 만든다 (외부 span / flat CSS / flat top 3개 캐시 공용).
   *
   * 차원은 char·장평·자간·공백비·크기·라인 최대 크기·폰트·아웃라인 두께·아웃라인
   * 색상이다. 색상이 빠지면 색만 다른 런이 첫 색의 strokeText를 공유한다.
   *
   * @param char - 대상 문자
   * @param inlineStyle - 인라인 스타일 오버라이드 (선택)
   * @param lineMaxFontSize - 라인 최대 폰트 크기 (mm, 선택)
   * @returns 캐시 키
   * @throws 없음
   * @example
   * // 기본 스타일 '가'
   * engine._charStyleKey('가', undefined, undefined); // "가|1|-0.1|0.5|4|4|...|0|"
   */
  private _charStyleKey(char: string, inlineStyle: TextInlineStyle | undefined, lineMaxFontSize: number | undefined): string {
    const wr = inlineStyle?.widthRatio ?? this.widthRatio;
    const lsEm = inlineStyle?.letterSpacing ?? this.effectiveTextStyle.letterSpacing!;
    const sr = inlineStyle?.spaceRatio ?? this.spaceRatio;
    const fs = inlineStyle?.fontSize ?? this.effectiveTextStyle.fontSize!;
    const lmfs = lineMaxFontSize ?? fs;
    const fontName = this._charFontName(inlineStyle) ?? "";
    const ol = inlineStyle?.outline ?? this.effectiveTextStyle.outline!;
    const explicitOutlineColor = firstNonEmpty(inlineStyle?.outlineColor, this.effectiveTextStyle.outlineColor);
    const outlineColorName = ol > 0
      ? (explicitOutlineColor !== '' ? explicitOutlineColor : (inlineStyle?.color ?? this.effectiveTextStyle.color!))
      : '';
    const outlineTint = explicitOutlineColor !== ''
      ? firstFinite([inlineStyle?.outlineColorTint, this.effectiveTextStyle.outlineColorTint], 100)
      : firstFinite([inlineStyle?.outlineColorTint, this.effectiveTextStyle.outlineColorTint, inlineStyle?.colorTint, this.effectiveTextStyle.colorTint], 100);
    return `${char}|${wr}|${lsEm}|${sr}|${fs}|${lmfs}|${fontName}|${ol}|${outlineColorName}|${outlineTint}`;
  }

  /**
   * 글자 외부 span 스타일 생성.
   *
   * `_charWidthMm`으로 원본 폭을 측정한 뒤 `widthRatio`를 곱해 `width`를 고정한다.
   * 내부 span(`genCharInnerStyle`)이 `scale`로 glyph 축소를 담당한다.
   * 공백은 `fontSize × spaceRatio`로 고정한다.
   *
   * @param char - 대상 문자
   * @param inlineStyle - 인라인 스타일 오버라이드 (선택)
   * @returns 외부 span CSS 스타일 객체
   */
  public genCharStyle = (char: string, inlineStyle?: TextInlineStyle, lineMaxFontSize?: number): Partial<CSSStyleDeclaration> => {
    const wr = inlineStyle?.widthRatio ?? this.widthRatio;
    const lsEm = inlineStyle?.letterSpacing ?? this.effectiveTextStyle.letterSpacing!;
    const sr = inlineStyle?.spaceRatio ?? this.spaceRatio;
    const fs = inlineStyle?.fontSize ?? this.effectiveTextStyle.fontSize!;
    const lmfs = lineMaxFontSize ?? fs;
    const ol = inlineStyle?.outline ?? this.effectiveTextStyle.outline!;
    const explicitOutlineColor = firstNonEmpty(inlineStyle?.outlineColor, this.effectiveTextStyle.outlineColor);
    const outlineColorName = ol > 0
      ? (explicitOutlineColor !== '' ? explicitOutlineColor : (inlineStyle?.color ?? this.effectiveTextStyle.color!))
      : '';
    const cacheKey = this._charStyleKey(char, inlineStyle, lineMaxFontSize);
    const cached = this._charOuterStyleCache.get(cacheKey);
    if (cached) return cached;

    const lsMm = lsEm * fs;
    const { width, minWidth, missingBackground } = this._charBoxCss(char, inlineStyle, wr, lsMm, sr, fs);
    const style: Partial<CSSStyleDeclaration> = {
      display: "inline-block",
      width,
      minWidth,
      maxWidth: width,
      textAlign: "center",
      visibility: char === NORMAL_TAB_CHAR ? "hidden" : undefined,
      ...missingBackground,
    };

    if (ol > 0) {
      const colorRegistry = this._resources.colorRegistry;
      const outlineTint = explicitOutlineColor !== ''
        ? firstFinite([inlineStyle?.outlineColorTint, this.effectiveTextStyle.outlineColorTint], 100)
        : firstFinite([inlineStyle?.outlineColorTint, this.effectiveTextStyle.outlineColorTint, inlineStyle?.colorTint, this.effectiveTextStyle.colorTint], 100);
      const outlineCssColor = outlineColorName !== '' ? colorRegistry.getCSSColor(outlineColorName, outlineTint) : '';
      style.webkitTextStroke = `${ol * fs}mm ${outlineCssColor}`;
    }

    const topMm = this._getCharVerticalOffset(lmfs, fs, inlineStyle?.baselineShift ?? 0);
    if (topMm !== 0) {
      style.position = 'relative';
      style.top = `${topMm}mm`;
    }

    this._charOuterStyleCache.set(cacheKey, style);
    return style;
  };

  /**
   * 글자 span의 박스 폭 CSS(`width`/`minWidth`)와 미등록 하이라이트 배경을 산출한다.
   *
   * `genCharStyle`/`genCharStyleFlat` 공용. 공백/탭의 `minWidth`는 `spaceRatio × fontSize`,
   * 우측 탭은 0, 일반 문자는 측정 폭(`width`)과 동일하다(좁은 글자 보존 — 하한 클램프 없음).
   * 미등록 글리프는 `.notdef` 폭 셀에 하이라이트 배경만 얹고 글리프는 숨기지 않는다.
   */
  private _charBoxCss(
    char: string,
    inlineStyle: TextInlineStyle | undefined,
    wr: number,
    lsMm: number,
    sr: number,
    fs: number,
  ): { width: string; minWidth: string; missingBackground: Partial<CSSStyleDeclaration> } {
    let widthMm: number;
    if (char === RIGHT_INDENT_TAB_CHAR) {
      widthMm = 0;
    } else if (char === " " || char === NORMAL_TAB_CHAR) {
      widthMm = sr * fs * wr + lsMm;
    } else {
      widthMm = this._charWidthMm(char, inlineStyle) * wr + lsMm;
    }
    const width = `${widthMm}mm`;
    let minWidth = width;
    if (char === RIGHT_INDENT_TAB_CHAR) minWidth = "0mm";
    else if (char === " " || char === NORMAL_TAB_CHAR) minWidth = `${sr * fs}mm`;
    return {
      width,
      minWidth,
      missingBackground: this.isMissingGlyph(char, inlineStyle) ? { backgroundColor: MISSING_GLYPH_HIGHLIGHT_COLOR } : {},
    };
  }

  /** `genCharStyleFlatCss`의 직렬화 캐시 (LRU — 글자×스타일 조합 수준, 문단 수백 개에서 5,000 엔트리면 충분). */
  private _charFlatStyleTextCache: _LRU<string, string> = new _LRU(5000);
  /** `getCachedCharFlatStyleTop`의 수직 앵커 캐시 — `_charFlatStyleTextCache`와 동일 키. */
  private _charFlatStyleTopCache: _LRU<string, string> = new _LRU(5000);

  /**
   * charOffsets(절대 좌표) 경로 단일 span 스타일의 직렬화 캐시.
   *
   * `genCharStyleFlat`은 매 호출 새 객체를 조립하고, 소비처
   * (`LayoutColumnElement._applySpanStyle` full 모드)는 이를 `cssText`로
   * span에 쓴다. 스레드 head 시프트 편집에서 하류 프레임 span의 대부분은
   * "같은 슬롯에 다른 글자"로 재적용되어 스킵이 구조적으로 불가하다
   * (감사 L-2 실측: 재적용 span의 96%가 글자 변경). 이 경로를
   * `Object.assign(객체)`에서 `cssText = 캐시된 문자열` 단일 쓰기로 전환해
   * CSSOM 파서가 한 번에 처리하도록 한다.
   *
   * 캐시 키는 `genCharStyle`과 동일 성분(char/wr/ls/sr/fs/lmfs/fontName/ol).
   *
   * **직렬화 규칙**: `camelCase` 키를 kebab-case로 변환, `undefined`/빈 문자열
   * 값은 건너뛴다. 규칙 변경 시 소비처(full 모드)와 동일 커밋에서 갱신할 것.
   *
   * @param char - 대상 문자
   * @param inlineStyle - 인라인 스타일 오버라이드 (선택)
   * @param lineMaxFontSize - 라인 최대 폰트 크기 (mm, 선택)
   * @returns `cssText`에 직접 대입 가능한 스타일 문자열
   * @throws 없음
   */
  public genCharStyleFlatCss = (char: string, inlineStyle?: TextInlineStyle, lineMaxFontSize?: number): string => {
    const cacheKey = this._charStyleKey(char, inlineStyle, lineMaxFontSize);
    const cached = this._charFlatStyleTextCache.get(cacheKey);
    if (cached !== undefined) return cached;

    const flat = this.genCharStyleFlat(char, inlineStyle, lineMaxFontSize);
    const kebab = (key: string): string => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
    const parts: string[] = [];
    for (const [key, value] of Object.entries(flat)) {
      if (value === undefined || value === '') continue;
      parts.push(`${kebab(key)}:${value}`);
    }
    const text = parts.join(';');
    this._charFlatStyleTextCache.set(cacheKey, text);
    this._charFlatStyleTopCache.set(cacheKey, flat.top ?? '0');
    return text;
  };

  /**
   * charOffsets 경로 단일 span의 수직 하단 앵커 `top` 값을 캐시에서 반환한다.
   *
   * L-2 경로가 `cssText` 단일 쓰기로 전환된 뒤 `top` 계산을 위해
   * `genCharStyleFlat`을 재호출하면 객체 조립 비용이 되살아난다 — 캐시 키는
   * `genCharStyleFlatCss`와 동일하고, 값은 직렬화 시점의 `flatStyle.top ?? '0'`이다.
   * 항상 `genCharStyleFlatCss`와 같은 키로 먼저 호출할 것 (캐시가 함께 채워진다).
   *
   * @param char - 대상 문자
   * @param inlineStyle - 인라인 스타일 오버라이드 (선택)
   * @param lineMaxFontSize - 라인 최대 폰트 크기 (mm, 선택)
   * @returns CSS `top` 문자열 (`'0'` 폴백 포함)
   * @throws 없음
   */
  public getCachedCharFlatStyleTop = (char: string, inlineStyle?: TextInlineStyle, lineMaxFontSize?: number): string => {
    return this._charFlatStyleTopCache.get(this._charStyleKey(char, inlineStyle, lineMaxFontSize)) ?? '0';
  };

  /**
   * 내부 span 스타일 생성. `scale` transform으로 glyph 시각 축소.
   * 외부 span과 분리되어 레이아웃 프레임 크기에 영향을 주지 않는다.
   *
   * `inlineStyle.widthRatio` 오버라이드가 있으면 per-run 장평을 적용하고,
   * 없으면 문단 effective `widthRatio`를 사용한다.
   *
   * **보정 계수 `0.88`**: opentype.js advanceWidth와 브라우저 렌더링 간 격차를 보정.
   * 절대 변경하거나 제거해서는 안 된다.
   *
   * @param inlineStyle - 인라인 스타일 오버라이드 (선택). `widthRatio`만 소비한다
   * @returns 내부 span CSS 스타일 객체
   */
  public genCharInnerStyle = (inlineStyle?: TextInlineStyle): Partial<CSSStyleDeclaration> => {
    const wr = inlineStyle?.widthRatio ?? this.widthRatio;
    const key = `inner|${wr}`;
    if (key === this._charInnerStyleKey) return this._charInnerStyle;
    this._charInnerStyleKey = key;
    this._charInnerStyle = {
      display: "inline-block",
      scale: `${wr * 0.88} 1`,
      transformOrigin: "0 center",
    };
    return this._charInnerStyle;
  };

  /**
   * charOffsets(절대 좌표) 경로에서 단일 span에 적용할 통합 스타일을 반환한다.
   *
   * @param char - 대상 문자
   * @param inlineStyle - 인라인 스타일 오버라이드 (선택)
   * @returns 단일 span용 CSS 스타일 객체
   */
  public genCharStyleFlat = (char: string, inlineStyle?: TextInlineStyle, lineMaxFontSize?: number): Partial<CSSStyleDeclaration> => {
    const wr = inlineStyle?.widthRatio ?? this.widthRatio;
    const lsEm = inlineStyle?.letterSpacing ?? this.effectiveTextStyle.letterSpacing!;
    const sr = inlineStyle?.spaceRatio ?? this.spaceRatio;
    const fs = inlineStyle?.fontSize ?? this.effectiveTextStyle.fontSize!;
    const lmfs = lineMaxFontSize ?? fs;
    const lsMm = lsEm * fs;
    const { width, minWidth, missingBackground } = this._charBoxCss(char, inlineStyle, wr, lsMm, sr, fs);
    const style: Partial<CSSStyleDeclaration> = {
      display: "inline-block",
      width,
      minWidth,
      maxWidth: width,
      scale: `${wr * 0.88} 1`,
      transformOrigin: "0 center",
      visibility: char === RIGHT_INDENT_TAB_CHAR || char === NORMAL_TAB_CHAR ? "hidden" : undefined,
      ...missingBackground,
    };

    const ol = inlineStyle?.outline ?? this.effectiveTextStyle.outline!;
    if (ol > 0) {
      const explicitOutlineColor = firstNonEmpty(inlineStyle?.outlineColor, this.effectiveTextStyle.outlineColor);
      const outlineColorName = explicitOutlineColor !== ''
        ? explicitOutlineColor
        : (inlineStyle?.color ?? this.effectiveTextStyle.color!);
      const outlineTint = explicitOutlineColor !== ''
        ? firstFinite([inlineStyle?.outlineColorTint, this.effectiveTextStyle.outlineColorTint], 100)
        : firstFinite([inlineStyle?.outlineColorTint, this.effectiveTextStyle.outlineColorTint, inlineStyle?.colorTint, this.effectiveTextStyle.colorTint], 100);
      const outlineCssColor = outlineColorName !== '' ? this._resources.colorRegistry.getCSSColor(outlineColorName, outlineTint) : '';
      style.webkitTextStroke = `${ol * fs}mm ${outlineCssColor}`;
    }

    const topMm = this._getCharVerticalOffset(lmfs, fs, inlineStyle?.baselineShift ?? 0);
    if (topMm !== 0) {
      style.top = `${topMm}mm`;
    }

    return style;
  };

  /**
   * 문자의 원본 폭(mm, 장평 미적용)과 장평 적용 폭(mm)을 반환한다.
   *
   * @param char - 대상 문자
   * @param inlineStyle - 인라인 스타일 오버라이드 (선택)
   * @returns `{ rawWidth: 원본 폭 mm, swidth: 장평 적용 폭 mm, widthRatio: 현재 장평 }`
   */
  public getCharWidths = (char: string, inlineStyle?: TextInlineStyle): { rawWidth: number; swidth: number; widthRatio: number } => {
    const wr = inlineStyle?.widthRatio ?? this.widthRatio;
    const fontSize = inlineStyle?.fontSize ?? this.effectiveTextStyle.fontSize!;
    const lsEm = inlineStyle?.letterSpacing ?? this.effectiveTextStyle.letterSpacing!;
    const spaceRatio = inlineStyle?.spaceRatio ?? this.spaceRatio;
    let rawWidth: number;
    if (char === RIGHT_INDENT_TAB_CHAR || char === INLINE_MARKER_SENTINEL) {
      rawWidth = 0;
      return { rawWidth, swidth: 0, widthRatio: wr };
    } else if (char === " " || char === NORMAL_TAB_CHAR) {
      rawWidth = spaceRatio * fontSize;
    } else {
      rawWidth = this._charWidthMm(char, inlineStyle);
    }
    const lsMm = lsEm * fontSize;
    const swidth = rawWidth * wr + lsMm;
    return { rawWidth, swidth, widthRatio: wr };
  };

  /**
   * 컬럼 내 가시 라인 수를 세고 `verticalAlign`에 따른 y 오프셋(mm)을 계산한다.
   *
   * `buildTextFramePrintPostData`의 `alignOffsetMm` 계산 로직과 동일하다:
   * - `visibleLineCount` = `effectiveColumnHeightMm` 내 표시 가능한 라인 수
   * - `contentHeightMm` = `(visibleLineCount - 1) * lineHeight + fontSize` (마지막 라인은 lineHeight 대신 fontSize)
   * - `center`: `(columnHeight - contentHeight) / 2`
   * - `bottom`: `columnHeight - contentHeight`
   * - `top` 또는 contentHeight >= columnHeight: 0
   *
   * 엔진 우선 원칙에 따라 화면 렌더링(getCharRect, genLineStyle)과
   * printPostData(buildTextFramePrintPostData)가 동일한 오프셋을 사용한다.
   *
   * @param column - 해당 컬럼의 `TextLineData[]`
   * @param effectiveColumnHeightMm - 표시 가능 영역 높이 (mm). `parentHeight + (lineHeight - fontSize)`.
   * @param baseFontSizeMm - 기본 폰트 크기 (mm)
   * @param columnHeightMm - 컬럼 전체 높이 (mm). `parentHeight`.
   * @returns verticalAlign 오프셋 (mm). `top`이거나 콘텐츠가 꽉 차면 0.
   * @example
   * ```ts
   * // center 정렬, 10줄 라인 영역에 3줄만 표시되는 경우
   * const offset = engine._computeAlignOffsetMm(column, 40, 4, 40);
   * // visibleLineCount=3, contentHeight=2*8+4=20, offset=(40-20)/2=10
   * ```
   */
  public _computeAlignOffsetMm(
    column: TextLineData[],
    effectiveColumnHeightMm: number,
    baseFontSizeMm: number,
    columnHeightMm: number,
  ): number {
    return this._computeColumnVerticalLayoutMm(
      column,
      effectiveColumnHeightMm,
      baseFontSizeMm,
      columnHeightMm,
    ).alignOffsetMm;
  }

  /**
   * 컬럼 내 가시 라인 수를 세고 `verticalAlign`(`top`/`center`/`bottom`/`justify`)에 따른
   * 시작 y 오프셋(`alignOffsetMm`)과 라인 간 추가 간격(`lineExtraGapMm`)을 계산한다.
   */
  public _computeColumnVerticalLayoutMm(
    column: TextLineData[],
    effectiveColumnHeightMm: number,
    baseFontSizeMm: number,
    columnHeightMm: number,
  ): { alignOffsetMm: number; lineExtraGapMm: number } {
    if (columnHeightMm <= 0) return { alignOffsetMm: 0, lineExtraGapMm: 0 };

    let visibleLineCount = 0;
    let cumulativeHeightMm = 0;
    for (let li = 0; li < column.length; li++) {
      const line = column[li];
      if (!line) continue;
      const sb = line.spaceBefore ?? 0;
      const lineH = line.lineHeight ?? this._lineHeight;
      const sa = (line.endOfBlock && !line.clampTruncated) ? (line.spaceAfter ?? 0) : 0;
      if (effectiveColumnHeightMm > 0 && cumulativeHeightMm + sb + lineH > effectiveColumnHeightMm + 1e-6) break;
      cumulativeHeightMm += sb + lineH + sa;
      visibleLineCount++;
    }

    let contentHeightMm: number;
    if (visibleLineCount === 0) {
      contentHeightMm = 0;
    } else {
      let cum = 0;
      for (let i = 0; i < visibleLineCount - 1; i++) {
        const line = column[i];
        const sb = line?.spaceBefore ?? 0;
        const lineH = line?.lineHeight ?? this._lineHeight;
        const sa = lineSpaceAfterMm(line);
        cum += sb + lineH + sa;
      }
      const lastLine = column[visibleLineCount - 1];
      const lastSb = lastLine?.spaceBefore ?? 0;
      const lastLineMaxFs = lastLine?.maxFontSize ?? baseFontSizeMm;
      contentHeightMm = cum + lastSb + lastLineMaxFs;
    }

    const verticalAlign = this.effectiveParagraphStyle.verticalAlign!;

    if (verticalAlign === 'center' && columnHeightMm > contentHeightMm) {
      return { alignOffsetMm: (columnHeightMm - contentHeightMm) / 2, lineExtraGapMm: 0 };
    }
    if (verticalAlign === 'bottom' && columnHeightMm > contentHeightMm) {
      return { alignOffsetMm: columnHeightMm - contentHeightMm, lineExtraGapMm: 0 };
    }
    if (verticalAlign === 'justify' && visibleLineCount >= 2 && columnHeightMm > contentHeightMm) {
      return {
        alignOffsetMm: 0,
        lineExtraGapMm: (columnHeightMm - contentHeightMm) / (visibleLineCount - 1),
      };
    }
    return { alignOffsetMm: 0, lineExtraGapMm: 0 };
  }

  /**
   * 이 문단 엔진이 모든 줄(overflow 포함)을 배치하는 데 필요한 순수 콘텐츠 높이(mm)를 반환한다.
   *
   * `_computeColumnVerticalLayoutMm`과 동일한 줄 높이·`spaceBefore`·`spaceAfter`·마지막 줄
   * `maxFontSize` 공식을 사용하며, 표 행 높이 자동 확장(`heightMode: 'at-least'`)의
   * 단일 진실 소스로 소비된다.
   *
   * @param availableWidthMm - 선택적 가용 폭(mm). 지정 시 해당 폭 기준으로 측정 후 원래 폭을 복원한다.
   * @returns 필요한 콘텐츠 높이 (mm). 줄이 없으면 0.
   */
  private _measuredContentHeightCache: { widthMm: number; heightMm: number } | null = null;
  private _isMeasuringContentHeight = false;

  public measureContentHeightMm(availableWidthMm?: number): number {
    const UNBOUNDED_COLUMN_HEIGHT_MM = 1_000_000;
    const MEASURE_WIDTH_EPSILON_MM = 1e-6;
    const prevWidths = [...this._columnWidths];
    const hasPrevParentHeight = this._inheritStyle ? 'parentHeight' in this._inheritStyle : false;
    const prevParentHeight = this._inheritStyle?.parentHeight;
    const totalPrevWidth = prevWidths.reduce((sum, w) => sum + w, 0);
    const targetWidthMm =
      availableWidthMm !== undefined && availableWidthMm > 0 ? availableWidthMm : totalPrevWidth;
    if (
      !this._dirty &&
      this._measuredContentHeightCache !== null &&
      Math.abs(this._measuredContentHeightCache.widthMm - targetWidthMm) <= MEASURE_WIDTH_EPSILON_MM
    ) {
      return this._measuredContentHeightCache.heightMm;
    }
    const hasCustomWidth =
      availableWidthMm !== undefined &&
      availableWidthMm > 0 &&
      Math.abs(availableWidthMm - totalPrevWidth) > MEASURE_WIDTH_EPSILON_MM;
    const isMultiCol = prevWidths.length > 1;
    const overrideWidth = hasCustomWidth && !isMultiCol;
    const overrideMultiColWidth = hasCustomWidth && isMultiCol && totalPrevWidth > 0;
    const overrideParentHeight = this._inheritStyle !== undefined;
    if (overrideWidth && availableWidthMm !== undefined) {
      this._columnWidths = [availableWidthMm];
      this._dirty = true;
    } else if (overrideMultiColWidth && availableWidthMm !== undefined) {
      const scale = availableWidthMm / totalPrevWidth;
      this._columnWidths = prevWidths.map((w) => w * scale);
      this._dirty = true;
    }
    if (overrideParentHeight && this._inheritStyle) {
      this._inheritStyle.parentHeight = UNBOUNDED_COLUMN_HEIGHT_MM;
      this._dirty = true;
    }
    const prevBodyLimits = this._columnBodyHeightMm;
    // 측정은 무한 컬럼이므로 이전 비측정 solve의 각주 본문 한계도 해제해야 한다 —
    // 잔존 한계가 본문을 잘라 참조 라인을 가리면 밴드 미검출·합성 높이 오차가 된다.
    this._columnBodyHeightMm = null;
    this._isMeasuringContentHeight = true;
    try {
      if (this._dirty || this._columnContents.length === 0) {
        this.layoutText();
      }
      const baseFontSizeMm = this.fontSize;
      const computeMaxColHeight = (): number => {
        const spannedBand =
          this._footnoteAreaResults.length === 1 && this._columnContents.length > 1
            ? (this._footnoteAreaResults[0]?.occupiedHeightMm ?? 0)
            : null;
        let maxH = 0;
        for (let colIdx = 0; colIdx < this._columnContents.length; colIdx++) {
          const column = this._columnContents[colIdx];
          if (!column || column.length === 0) continue;
          let cum = 0;
          for (let i = 0; i < column.length - 1; i++) {
            const line = column[i];
            const sb = line?.spaceBefore ?? 0;
            const lineH = line?.lineHeight ?? this._lineHeight;
            const sa = lineSpaceAfterMm(line);
            cum += sb + lineH + sa;
          }
          const lastLine = column[column.length - 1];
          const lastSb = lastLine?.spaceBefore ?? 0;
          const lastLineMaxFs = lastLine?.maxFontSize ?? baseFontSizeMm;
          const colHeight = cum + lastSb + lastLineMaxFs;
          if (spannedBand === null) {
            maxH = Math.max(maxH, colHeight + (this._footnoteAreaResults[colIdx]?.occupiedHeightMm ?? 0));
          } else {
            maxH = Math.max(maxH, colHeight);
          }
        }
        if (spannedBand !== null) maxH += spannedBand;
        return maxH;
      };

      let maxColHeightMm = computeMaxColHeight();
      const firstColLines = this._columnContents[0]?.length ?? 0;
      if (isMultiCol && overrideParentHeight && this._inheritStyle && firstColLines > 1 && maxColHeightMm > 0) {
        const BALANCE_EPSILON_MM = 0.0005;
        const MAX_BALANCE_ITERS = 20;
        let lo = 0;
        let hi = maxColHeightMm;
        let bestColHeightMm = maxColHeightMm;
        for (let iter = 0; iter < MAX_BALANCE_ITERS && hi - lo > BALANCE_EPSILON_MM; iter++) {
          const mid = (lo + hi) * 0.5;
          this._inheritStyle.parentHeight = mid;
          this._dirty = true;
          this.layoutText();
          const colH = computeMaxColHeight();
          if (this._overflow === 0 && colH <= mid + 1e-6) {
            hi = mid;
            bestColHeightMm = colH;
          } else {
            lo = mid;
          }
        }
        maxColHeightMm = bestColHeightMm;
      }

      this._measuredContentHeightCache = { widthMm: targetWidthMm, heightMm: maxColHeightMm };
      return maxColHeightMm;
    } finally {
      if (overrideWidth || overrideMultiColWidth) {
        this._columnWidths = prevWidths;
        this._dirty = true;
      }
      if (overrideParentHeight && this._inheritStyle) {
        if (hasPrevParentHeight) {
          this._inheritStyle.parentHeight = prevParentHeight;
        } else {
          delete (this._inheritStyle as { parentHeight?: number }).parentHeight;
        }
        this._dirty = true;
      }
      this._columnBodyHeightMm = prevBodyLimits;
      if (overrideWidth || overrideMultiColWidth || overrideParentHeight) {
        this.layoutText();
      }
      this._isMeasuringContentHeight = false;
    }
  }

  /**
   * source offset에 해당하는 문자의 절대 mm 사각형을 반환한다.
   *
   * `verticalAlign`에 따른 `alignOffsetMm`이 `lineTopMm`에 반영된다.
   * 이는 `buildTextFramePrintPostData`의 y 좌표 계산과 동일하다.
   *
   * `charOffsets`는 `_computeCharOffsets`에서 leading/trailing space를 strip한
   * 기준으로 산출되므로, raw content index를 stripped index로 변환하여
   * 조회해야 한다. strip 범위 밖(leading/trailing space)의 offset에 대해서는
   * 인접한 stripped 문자의 rect를 반환한다.
   *
   * @param sourceOffset - 소스 텍스트 내 문자 오프셋
   * @returns 문자 절대 사각형 (mm). 해당 문자가 없으면 null.
   */
  public getCharRect(sourceOffset: number): MmRect | null {
    if (!this._columnContents) return null;

    // 오프셋 공간 정규화: 입력은 커서 모델 공간(plain — textarea·walk와 정렬)이고
    // columnContents 파트 합산은 endOfBlock마다 `\n`을 소비하지 않는다
    // (cc = plain − 이전 endOfBlock 수). 보정 없으면 `\n` 이후 라인에서
    // 한 글자 뒤 글자를 그린다.
    const ccOffset = sourceOffset - this._ccShiftFor(sourceOffset);

    const baseFontSizeMm = this.fontSize;

    let offset = 0;
    for (let c = 0; c < this._columnContents.length; c++) {
      const column = this._columnContents[c];
      const columnLeftMm = this.columnLeftOffset(c);

      const { alignOffsetMm, lineExtraGapMm } = this._columnVerticalLayoutMmAt(column, c, baseFontSizeMm);

      let cumulativeTopMm = 0;
      for (let li = 0; li < column.length; li++) {
        const line = column[li];
        const sb = line?.spaceBefore ?? 0;
        const sa = lineSpaceAfterMm(line);
        const lineTopMm = this._data.parentAbsRect.absTop + alignOffsetMm + cumulativeTopMm + sb + li * lineExtraGapMm;
        const lineH = line?.lineHeight ?? this._lineHeight;

        let partStartMm = 0;
        for (let p = 0; p < line.parts.length; p++) {
          const part = line.parts[p];
          partStartMm += part.left;
          if (ccOffset >= offset && ccOffset < offset + part.content.length) {
            const localIdx = ccOffset - offset;
            const charOffsets = part.charOffsets;
            let charLeftInPart = 0;
            let charWidth = 0;
            // 좌우 밀기 탭의 커서 주차 (결함 G): 탭 문자 자체의 charOffsets는
            // 우측 세그먼트 시작(좌표 점프 마커)이므로, 탭 앞 커서가 그 위치를
            // 참조하면 커서가 탭 뒤(우측 정렬 세그먼트)에 그려진다 — 사용자 보고
            // "우측밀기탭 앞에 커서가 위치하면 커서는 탭뒤에 그려진다". 탭 앞
            // 커서의 정합 위치는 **탭 이전 텍스트의 끝**(좌측 세그먼트 누적 끝 —
            // `_computeCharOffsets`가 `tabLeftEdge`에 기록)이고, 폭 0의 탭 문자
            // rect는 커서가 그 지점(이전 글자 잉크 우측)에 주차된다.
            if (part.content[localIdx] === RIGHT_INDENT_TAB_CHAR) {
              const tabLeft = part.tabLeftEdge ?? (charOffsets !== undefined && localIdx > 0 ? charOffsets[localIdx - 1] ?? 0 : 0);
              const prevChar = localIdx > 0 ? part.content[localIdx - 1] : undefined;
              let prevRight = tabLeft;
              if (charOffsets && localIdx > 0 && charOffsets[localIdx - 1] !== undefined) {
                prevRight = charOffsets[localIdx - 1]! + (prevChar && prevChar !== ' ' && prevChar !== RIGHT_INDENT_TAB_CHAR
                  ? this.getCharWidths(prevChar, part.inlineStyles?.[localIdx - 1]).swidth
                  : 0);
              }
              const left = this._data.parentAbsRect.absLeft + columnLeftMm + partStartMm + prevRight;
              const lineMaxFs2 = line.maxFontSize ?? baseFontSizeMm;
              const top = lineTopMm + this._getCharVerticalOffset(lineMaxFs2, baseFontSizeMm);
              return {
                left,
                right: left,
                top,
                bottom: top + baseFontSizeMm,
                width: 0,
                height: baseFontSizeMm,
              };
            }
            if (charOffsets && charOffsets.length > 0) {
              const { stripStart, stripEnd } = this._computeStripRange(part, line, p);
              let strippedIdx: number;
              if (localIdx < stripStart) {
                // strip된 leading space의 커서 주차 위치는 첫 visible 글자의
                // 왼쪽 경계를 참조한다 — 마지막 visible 인덱스를 참조하면 커서가
                // 라인 끝으로 밀려난다.
                strippedIdx = 0;
                charLeftInPart = charOffsets[0] ?? 0;
                const nextOff = charOffsets[1];
                charWidth = nextOff !== undefined
                  ? nextOff - (charOffsets[0] ?? 0)
                  : part.width - (charOffsets[0] ?? 0);
              } else if (localIdx >= stripEnd) {
                // strip된 trailing space의 커서 주차 위치는 마지막 visible 글자의
                // 오른쪽 경계를 참조한다 — part.width 폴백은 justify 분산 갭을
                // 삼켜 atEndOfChar 커서가 라인 끝 밖으로 나간다.
                const lastIdx = charOffsets.length - 1;
                strippedIdx = lastIdx;
                charLeftInPart = charOffsets[lastIdx];
                charWidth = this.getCharWidths(
                  part.content[stripEnd - 1]!,
                  part.inlineStyles?.[stripEnd - 1],
                ).swidth;
              } else {
                strippedIdx = localIdx - stripStart;
                charLeftInPart = charOffsets[strippedIdx];
                const hang = part.hangs?.[localIdx];
                if (hang !== undefined) {
                  charWidth = this.getCharWidths(part.content[localIdx]!, part.inlineStyles?.[localIdx]).swidth;
                } else if (strippedIdx + 1 < charOffsets.length) {
                  charWidth = charOffsets[strippedIdx + 1] - charOffsets[strippedIdx];
                } else {
                  // 파트 말미 글자: atEndOfChar 커서 주차가 소비하는 우측 경계는
                  // 글자 잉크 폭(swidth)이다 — part.width 잔여는 커서를 파트
                  // 여백 끝(짧은 마지막 라인에서 화면 밖)으로 밀어낸다.
                  // strip 분기(:3880)와 동일 규칙.
                  charWidth = this.getCharWidths(part.content[localIdx]!, part.inlineStyles?.[localIdx]).swidth;
                }
              }
            }
            // part.left는 첫 파트의 절대 start, 이후 파트는 이전 파트 끝에서의
            // 갭이므로 파트 시작 절대 오프셋을 누적한다 (buildTextFramePrintPostData의
            // partStartMm 규칙과 동일 — 누적 없이는 multi-part 라인에서 이후 파트
            // 좌표가 오버랩 쪽으로 어긋난다).
            const left = this._data.parentAbsRect.absLeft + columnLeftMm + partStartMm + charLeftInPart;
            const lineMaxFs = line.maxFontSize ?? baseFontSizeMm;
            const charFs = part.inlineStyles?.[localIdx]?.fontSize ?? baseFontSizeMm;
            const top = lineTopMm + this._getCharVerticalOffset(lineMaxFs, charFs);
            return {
              left,
              right: left + charWidth,
              top,
              bottom: top + charFs,
              width: charWidth,
              height: charFs,
            };
          }
          offset += part.content.length;
          partStartMm += part.width;
        }
        cumulativeTopMm += sb + lineH + sa;
      }
    }

    return null;
  }

  /**
   * 조합(IME) 범위의 **마커 밑줄 rect 목록**을 산출한다 — canvas 편집 모드
   * 조합 밑줄 overlay의 엔진 단일 소스 (EDITING_TEXT.md §6.8).
   *
   * 런 장식(`decorationRects`)은 런 underline 설정이 ON일 때만 산출되지만,
   * 조합 마커는 런 설정과 무관하게 항상 그려진다(IME 피드백 마커 계약 —
   * §6.2). 이 게터는 `_computeDecorations`와 동일 기하 규칙(라인 하단 원점:
   * y = lineTop + lineMaxFontSize − 두께, 두께 = fontSize × 0.06 최소
   * 0.12mm, 색상 폴백 체인)을 조합 범위 글자에 적용하고, underline은 **강제
   * 활성**한다. breakline은 런 설정 ON일 때만 추가된다 (마커 대상 아님).
   *
   * 수평 구간은 라인/파트 순회 + plain offset 누적(`getCharRect`와 동일 워크)
   * 으로 조합 범위와 교차하는 글자를 수집하고, 같은 라인(동일 lineTop)·같은
   * 색상의 연속 글자를 하나의 rect로 병합한다. 색상이 달라지면 구간을 끊는다
   * (`_computeDecorations`의 트랙 규칙과 동일).
   *
   * 좌표계: **지면 절대 mm** (parentAbsRect 포함 — getCharRect 반환값과 동일).
   * 소비처(mapper/컨트롤러)가 문단 로컬 px로 변환한다 — 엔진은 mm 단일 소스
   * 원칙을 유지하고 px 변환·오버레이 조립은 소비처가 소유한다.
   *
   * @param sourceOffset - 조합 시작 plain 오프셋. **프레임-로컬** (contentFrom
   *   미포함 — getCharRect와 동일 계약). 스레드 프레임의 story 절대 커서 공간
   *   오프셋을 전달하면 overset 라인의 잘못된 위치에 마커가 그려진다 — 소비처
   *   (컨트롤러 `_renderCompositionOverlay`)는 `start - model.contentFrom`으로
   *   로컬 환산 후 전달해야 한다.
   * @param length - 조합 텍스트 길이
   * @returns 마커 rect 배열 (underline만 — breakline은 런 설정이 있을 때만
   *   포함). 배치 전·범위 미배치면 빈 배열.
   * @throws 없음
   */
  public getCompositionMarkerRects(sourceOffset: number, length: number): TextDecorationRect[] {
    const rects: TextDecorationRect[] = [];
    if (!this._columnContents || length <= 0) return rects;

    const ccStart = sourceOffset - this._ccShiftFor(sourceOffset);
    const ccEnd = ccStart + length;
    const baseFontSizeMm = this.fontSize;
    const eff = this.effectiveTextStyle;

    let offset = 0;
    for (let c = 0; c < this._columnContents.length; c++) {
      const column = this._columnContents[c];
      const columnLeftMm = this.columnLeftOffset(c);
      const { alignOffsetMm, lineExtraGapMm } = this._columnVerticalLayoutMmAt(column, c, baseFontSizeMm);

      let cumulativeTopMm = 0;
      for (let li = 0; li < column.length; li++) {
        const line = column[li];
        const sb = line?.spaceBefore ?? 0;
        const sa = lineSpaceAfterMm(line);
        const lineTopMm = this._data.parentAbsRect.absTop + alignOffsetMm + cumulativeTopMm + sb + li * lineExtraGapMm;
        const lineH = line?.lineHeight ?? this._lineHeight;

        let partStartMm = 0;
        for (let p = 0; p < line.parts.length; p++) {
          const part = line.parts[p];
          if (!part || part.content.length === 0) {
            // printPostData 동일 워크 — 빈 파트도 left+width를 누적한다
            // (part.left는 이전 파트 끝에서의 갭이다).
            if (part) partStartMm += part.left + part.width;
            continue;
          }
          partStartMm += part.left;
          const partAbsLeftMm = partStartMm;
          const partLen = part.content.length;
          const partRangeStart = offset;
          const partRangeEnd = offset + partLen;
          offset += partLen;
          if (ccEnd <= partRangeStart || ccStart >= partRangeEnd) {
            partStartMm += part.width;
            continue;
          }

          const { stripStart, stripEnd } = this._computeStripRange(part, line, p);
          const lineMaxFs = line.maxFontSize ?? baseFontSizeMm;
          const charBottomMm = lineMaxFs;
          type Track = { active: boolean; colorName: string; colorTint: number; colorOverprint: boolean | undefined; thickness: number; startMm: number; endMm: number };
          const tracks: Record<'underline' | 'breakline', Track> = {
            underline: { active: false, colorName: '', colorTint: 100, colorOverprint: undefined, thickness: 0, startMm: 0, endMm: 0 },
            breakline: { active: false, colorName: '', colorTint: 100, colorOverprint: undefined, thickness: 0, startMm: 0, endMm: 0 },
          };
          const flushTrack = (kind: 'underline' | 'breakline'): void => {
            const track = tracks[kind];
            if (!track.active) return;
            const yForKind = kind === 'underline'
              ? charBottomMm - track.thickness
              : charBottomMm / 2 - track.thickness / 2;
            rects.push({
              kind,
              x: this._data.parentAbsRect.absLeft + columnLeftMm + partAbsLeftMm + track.startMm,
              y: lineTopMm + yForKind,
              width: track.endMm - track.startMm,
              height: track.thickness,
              color: track.colorName !== '' ? this._resources.colorRegistry.getCSSColor(track.colorName, track.colorTint) : '',
              colorName: track.colorName,
              colorTint: track.colorTint,
              ...(track.colorOverprint !== undefined ? { colorOverprint: track.colorOverprint } : {}),
            });
            track.active = false;
          };

          for (let i = stripStart; i < stripEnd; i++) {
            const plainIdx = partRangeStart + i;
            if (plainIdx < ccStart || plainIdx >= ccEnd) {
              flushTrack('underline');
              flushTrack('breakline');
              continue;
            }
            const inlineStyle = part.inlineStyles?.[i];
            const fs = inlineStyle?.fontSize ?? baseFontSizeMm;
            const thickness = Math.max(fs * DECORATION_THICKNESS_RATIO, DECORATION_MIN_THICKNESS_MM);
            const explicitUlColor = firstNonEmpty(inlineStyle?.underlineColor, eff.underlineColor);
            const explicitBlColor = firstNonEmpty(inlineStyle?.breaklineColor, eff.breaklineColor);
            const hasExplicitUlColor = explicitUlColor !== '';
            const hasExplicitBlColor = explicitBlColor !== '';
            const ulColorName = hasExplicitUlColor ? explicitUlColor : firstNonEmpty(inlineStyle?.color, eff.color);
            const blColorName = hasExplicitBlColor ? explicitBlColor : firstNonEmpty(inlineStyle?.color, eff.color);
            const ulTint = hasExplicitUlColor
              ? firstFinite([inlineStyle?.underlineColorTint, eff.underlineColorTint], 100)
              : firstFinite([inlineStyle?.underlineColorTint, eff.underlineColorTint, inlineStyle?.colorTint, eff.colorTint], 100);
            const blTint = hasExplicitBlColor
              ? firstFinite([inlineStyle?.breaklineColorTint, eff.breaklineColorTint], 100)
              : firstFinite([inlineStyle?.breaklineColorTint, eff.breaklineColorTint, inlineStyle?.colorTint, eff.colorTint], 100);
            const ulOverprint = hasExplicitUlColor
              ? firstDefinedBoolean([inlineStyle?.underlineColorOverprint, eff.underlineColorOverprint])
              : firstDefinedBoolean([inlineStyle?.underlineColorOverprint, eff.underlineColorOverprint, inlineStyle?.colorOverprint, eff.colorOverprint]);
            const blOverprint = hasExplicitBlColor
              ? firstDefinedBoolean([inlineStyle?.breaklineColorOverprint, eff.breaklineColorOverprint])
              : firstDefinedBoolean([inlineStyle?.breaklineColorOverprint, eff.breaklineColorOverprint, inlineStyle?.colorOverprint, eff.colorOverprint]);
            // underline은 조합 마커로 강제 활성 — breakline만 런 설정 폴백.
            const blOn = (inlineStyle?.breakline ?? eff.breakline!) === true;
            const charStartMm = this._charOffsetMmAt(part, i - stripStart, stripStart);
            const charEndMm = charStartMm + this._charSwidthAt(part, i, inlineStyle);

            for (const kind of ['underline', 'breakline'] as const) {
              const track = tracks[kind];
              const on = kind === 'underline' ? true : blOn;
              const colorNameForKind = kind === 'underline' ? ulColorName : blColorName;
              const tintForKind = kind === 'underline' ? ulTint : blTint;
              const overprintForKind = kind === 'underline' ? ulOverprint : blOverprint;
              if (!on) {
                flushTrack(kind);
                continue;
              }
              if (track.active && colorNameForKind === track.colorName && tintForKind === track.colorTint && overprintForKind === track.colorOverprint) {
                track.endMm = charEndMm;
                track.thickness = Math.max(track.thickness, thickness);
              } else {
                flushTrack(kind);
                track.active = true;
                track.colorName = colorNameForKind;
                track.colorTint = tintForKind;
                track.colorOverprint = overprintForKind;
                track.thickness = thickness;
                track.startMm = charStartMm;
                track.endMm = charEndMm;
              }
            }
          }
          flushTrack('underline');
          flushTrack('breakline');

          partStartMm += part.width;
        }
        cumulativeTopMm += sb + lineH + sa;
      }
    }
    return rects;
  }

  /**
   * 파트의 leading/trailing space strip 범위를 계산한다.
   *
   * `_computeCharOffsets`와 동일한 strip 로직을 적용하여
   * `charOffsets` 인덱스를 raw content 인덱스로 변환할 때 사용한다.
   *
   * @param part - 파트 데이터
   * @param line - 파트가 속한 라인
   * @param partIdx - 라인 내 파트 인덱스
   * @returns `{ stripStart, stripEnd }` — raw content 기준 strip 범위
   */
  private _computeStripRange(part: TextPartData, line: TextLineData, partIdx: number): { stripStart: number; stripEnd: number } {
    return computeStripRange(part, line, partIdx);
  }

  /**
   * 컬럼별 걸침 돌출 폭(mm)을 산출한다.
   *
   * 걸침 글자는 컬럼 경계 밖(좌측 여백/컬럼 간 갭/문서 우측 여백)에
   * 렌더링되므로, 클릭 히트테스트(`getOffsetFromPoint`)의 컬럼 탐색
   * 게이트도 이 돌출 폭만큼 확장해야 한다. 돌출 폭은 라인 배치
   * 결과(`columnContents`의 `hangs` 마킹)에서 온디맨드로 계산한다 —
   * 레이아웃 캐시/프리픽스 캐시 어느 경로로 `_columnContents`가
   * 채워졌든 항상 현재 상태를 반영한다.
   *
   * @returns 컬럼 인덱스별 `{ left, right }` 돌출 폭 (mm). 걸침 없는
   *   컬럼은 `{ left: 0, right: 0 }`
   * @throws 없음
   */
  private _computeHangExtents(): { left: number; right: number }[] {
    return computeHangExtents({
      columns: this._columnContents,
      columnWidths: this._columnWidths,
      measureChar: (char, inlineStyle) => this.getCharWidths(char, inlineStyle).swidth,
    });
  }

  /**
   * 라인 끝 주차 offset(plain, 프레임 로컬)을 반환한다 — walk range endOffset.
   * endOfBlock 라인에서 `\n`이 실제로 존재하면 그 위치(= 마지막 가시 글자 뒤
   * 주차 offset)다. 히트테스트가 말미 글자 우측(라인 끝 주차)을 매핑할 때
   * 소비한다 — cc 공간은 "G 우측"과 "X 좌측"을 구분할 수 없어(같은 cc 값)
   * plain 변환을 일괄 적용하면 `\n`을 지나쳐 다음 라인 시작으로 매핑된다.
   *
   * @param columnIdx - 컬럼 인덱스
   * @param lineIdx - 라인 인덱스
   * @returns 라인 끝 주차 offset(프레임 로컬 plain). `\n`이 없는 라인이면 null.
   * @throws 없음
   */
  private _lineEndPlainOffset(columnIdx: number, lineIdx: number): number | null {
    const range = this.cursorLineRanges[columnIdx]?.[lineIdx];
    if (!range) return null;
    const absIdx = this._contentFrom + range.endOffset;
    const plain = this.plainText;
    if (absIdx >= plain.length || plain[absIdx] !== '\n') return null;
    return range.endOffset;
  }

  /**
   * mm 좌표에 가장 가까운 source offset을 반환한다.
   *
   * 2단계 조회다:
   * 1. **strict containment** — 클릭 지점이 컬럼/라인/파트 히트 범위(걸침 돌출
   *    포함) 안에 있을 때 정확한 글자 중심 매핑을 반환한다. 기존 동작 그대로다.
   * 2. **nearest 폴백** — strict가 놓친 지점(라인 사이 행간, 마지막 라인 뒤
   *    여백, 마지막 라인 파트 우측 빈 공간, 문단 하단 여백)에서 DOM 경로
   *    (`getCharOffsetFromPoint`의 라인 밴드 중심 거리 스냅)과 동일한
   *    사용자 경험을 제공한다. 캔버스 모드 문단은 span 트리가 없어 이 엔진
   *    쿼리가 유일한 클릭 매핑 경로이므로, 폴백 부재는 빈 공간 클릭 시
   *    커서가 offset 0으로 폭주하는 UX 결함이 된다 (실측: DOM nearest=31,
   *    캔버스 strict=null → 커서 0).
   *
   * 폴백 규칙 (DOM `getCharOffsetFromPoint` 시맨틱 재현):
   * - x는 먼저 컬럼 히트 범위로 클램프(걸침 돌출 포함), y는 **visible 라인
   *   밴드**로 클램프한다 — 오버플로 라인은 DOM이 `display:none`(span 부재),
   *   canvas가 드로잉 생략이므로 매핑 대상이 아니다. 문단 높이 위·아래는
   *   각각 첫/마지막 visible 라인으로 스냅한다.
   * - 스냅된 라인의 파트들 중 클램프된 x를 히트하는 파트가 있으면 그 파트의
   *   글자 중심 매핑을 반환하고, 없으면 라인 끝(마지막 파트의 stripEnd) 또는
   *   라인 시작(첫 파트의 stripStart)에 x 위치가 따라 배치된다.
   * - 빈 라인(파트 없음/내용 없음)은 라인 시작 offset을 반환한다 (DOM 동일).
   * - 컨텐츠가 전혀 없는 문단은 null을 유지한다 — 클릭으로 커서를 놓을
   *   곳이 없다.
   *
   * @param xMm - 지면 기준 절대 X (mm)
   * @param yMm - 지면 기준 절대 Y (mm)
   * @returns `{ textOffset: number }` 또는 null
   * @throws 없음
   * @example
   * ```ts
   * const model = TextFrameEngine.create({ content: "가나다라", ... });
   * model.layoutStructure(); model.layoutText();
   * // 마지막 라인 뒤 하단 여백 클릭 → DOM과 동일하게 마지막 visible 글자 뒤
   * model.getOffsetFromPoint(absLeft + 10, absTop + 999); // { textOffset: 4 }
   * ```
   */
  public getOffsetFromPoint(xMm: number, yMm: number): CursorPosition | null {
    // 반환값은 plain(프레임 로컬) — 라인 끝 주차는 walk endOffset(plain)을
    // 직접 반환하므로 일괄 cc 변환을 적용하면 이중 변환이 된다.
    return this._getOffsetFromPointStrict(xMm, yMm)
      ?? this._getOffsetFromPointNearest(xMm, yMm);
  }

  /**
   * strict containment 히트테스트 — 컬럼/라인/파트 밴드 내부 클릭의 정확 매핑.
   * `getOffsetFromPoint`의 1단계. 기존 로직에서 분리만 했다 (동작 byte-identical).
   *
   * @param xMm - 지면 기준 절대 X (mm)
   * @param yMm - 지면 기준 절대 Y (mm)
   * @returns `{ textOffset: number }` 또는 null
   * @throws 없음
   */
  private _getOffsetFromPointStrict(xMm: number, yMm: number): CursorPosition | null {
    const relX = xMm - this._data.parentAbsRect.absLeft;
    const relY = yMm - this._data.parentAbsRect.absTop;

    const hangExtents = this._computeHangExtents();
    let columnIdx = -1;
    let columnLeftMm = 0;
    for (let c = 0; c < this._columnWidths.length; c++) {
      const xStart = this.columnLeftOffset(c);
      const xEnd = xStart + this._columnWidths[c];
      const isLastColumn = c === this._columnWidths.length - 1;
      const ext = hangExtents[c] ?? { left: 0, right: 0 };
      if (relX >= xStart - ext.left && (isLastColumn ? relX <= xEnd + ext.right : relX < xEnd + ext.right)) {
        columnIdx = c;
        columnLeftMm = xStart;
        break;
      }
    }
    if (columnIdx < 0) return null;

    const column = this._columnContents[columnIdx];
    if (!column) return null;

    const baseFontSizeMm = this.fontSize;
    const { alignOffsetMm, lineExtraGapMm } = this._columnVerticalLayoutMmAt(column, columnIdx, baseFontSizeMm);

    let lineIdx = -1;
    let cumulativeTopMm = 0;
    // 게이트로 다음 라인으로 편입된 경우 그 라인의 yStart를 0.15mm(변환 오차
    // 흡수) 느슨히 수신한다 — relY가 경계에서 미세 아래(예: 4.799901 < yStart
    // 4.8)라도 편입 라인에 귀속되어야 null(귀속 실패 → nearest 폴백 → 이전
    // 라인 개행 위치)이 되지 않는다.
    let relaxedStart = false;
    for (let li = 0; li < column.length; li++) {
      const line = column[li];
      const sb = line?.spaceBefore ?? 0;
      const sa = lineSpaceAfterMm(line);
      const lineH = line?.lineHeight ?? this._lineHeight;
      const yStart = alignOffsetMm + cumulativeTopMm + sb + li * lineExtraGapMm;
      const yEnd = yStart + lineH;
      const effectiveStart = relaxedStart ? yStart - 0.15 : yStart;
      if (relY >= effectiveStart && relY < yEnd) {
        if (relY >= yEnd - 0.15 && relY < yEnd && li < column.length - 1) {
          cumulativeTopMm += sb + lineH + sa;
          relaxedStart = true;
          continue;
        }
        lineIdx = li;
        break;
      }
      cumulativeTopMm += sb + lineH + sa;
    }
    if (lineIdx < 0) return null;

    const relLineX = relX - columnLeftMm;

    let globalOffset = 0;
    for (let ci = 0; ci < this._columnContents.length; ci++) {
      const col = this._columnContents[ci];
      for (let li = 0; li < col.length; li++) {
        const ln = col[li];
        const isTargetLine = ci === columnIdx && li === lineIdx;
        // part.left는 둘째 파트부터 "이전 파트 끝에서의 갭"이므로 라인 내 절대
        // 오프셋은 left+width 누적이어야 한다 (RULES §1.9 엣지 게이트와 동일 공식).
        let partStartMm = 0;
        for (let p = 0; p < ln.parts.length; p++) {
          const part = ln.parts[p];
          if (part.content.length === 0) {
            partStartMm += part.left + part.width;
            continue;
          }
          partStartMm += part.left;

          if (isTargetLine) {
            const { stripStart, stripEnd } = this._computeStripRange(part, ln, p);
            const hangs = part.hangs;
            // 걸침 글자는 파트 경계 밖에 렌더링되므로 히트 범위도 그만큼 확장한다.
            // 행말 걸침은 반각 돌출 — 첫 부호의 안쪽 절반은 파트 안이므로
            // 밖 돌출량은 run 전체 폭에서 첫 부호 폭의 절반을 뺀 몫이다.
            let hangLeftMm = 0;
            let hangRightMm = 0;
            if (hangs !== undefined) {
              if (hangs[stripStart] === "start") {
                hangLeftMm = this.getCharWidths(part.content[stripStart]!, part.inlineStyles?.[stripStart]).swidth;
              }
              let firstHangOfRun = true;
              for (let k = stripEnd - 1; k >= stripStart && hangs[k] === "end"; k--) {
                const w = this.getCharWidths(part.content[k]!, part.inlineStyles?.[k]).swidth;
                hangRightMm += firstHangOfRun ? w * 0.5 : w;
                firstHangOfRun = false;
              }
            }
            const partLeft = partStartMm - hangLeftMm;
            const partRight = partStartMm + part.width + hangRightMm;
            if (relLineX >= partLeft && relLineX <= partRight) {
              const charOffsets = part.charOffsets;
              if (!charOffsets || charOffsets.length === 0) return null;

              const partRelX = relLineX - partStartMm;
              let offsetInPart = 0;
              for (let i = 0; i < charOffsets.length; i++) {
                const rawIdx = stripStart + i;
                const hang = hangs?.[rawIdx];
                const charSwidth = this.getCharWidths(part.content[rawIdx]!, part.inlineStyles?.[rawIdx]).swidth;
                // 말미 글자의 히트 셀 우측 경계도 잉크 폭 — part.width면 중심이
                // 컬럼 중앙으로 밀려 말미 글자 우측 빈공간 클릭이 글자 "앞"으로
                // 매핑된다 (파트 우측 빈공간 = 라인 끝 계약 위반).
                const charRight = hang !== undefined || i + 1 >= charOffsets.length
                  ? charOffsets[i] + charSwidth
                  : charOffsets[i + 1];
                const charCenter = (charOffsets[i] + charRight) / 2;
                if (partRelX < charCenter) {
                  offsetInPart = i;
                  break;
                }
                offsetInPart = i + 1;
              }

              // 말미 글자 우측 클릭 + 엔터 라인(\n 실재) → 라인 끝 주차 offset
              // (plain 직접 반환 — cc 공간은 이 경계와 다음 라인 첫 글자 좌측을
              // 구분할 수 없어 일괄 변환이 \n을 지나친다). 호출부가 이미 plain이므로
              // getOffsetFromPoint는 변환 없이 통과한다.
              const pastTerminal = offsetInPart >= charOffsets.length && p === ln.parts.length - 1;
              if (pastTerminal && ln.endOfBlock) {
                const lineEnd = this._lineEndPlainOffset(ci, li);
                if (lineEnd !== null) return { textOffset: lineEnd };
              }
              return { textOffset: this._ccOffsetToPlain(globalOffset + stripStart + offsetInPart) };
            }
          }

          globalOffset += part.content.length;
          partStartMm += part.width;
        }
      }
    }

    return null;
  }

  /**
   * nearest 히트테스트 폴백 — strict containment가 놓친 지점(행간, 라인 뒤
   * 여백, 문단 하단)의 클릭을 DOM 경로와 동일한 "가장 가까운 텍스트 위치"로
   * 매핑한다. `getOffsetFromPoint`의 2단계 (캔버스 모드 유일 경로).
   *
   * DOM `getCharOffsetFromPoint` 시맨틱 재현:
   * 1. x 컬럼 스냅 — 컬럼 히트 범위(걸침 돌출 포함) 밖의 x는 가장 가까운
   *    컬럼으로 클램프한다. 컬럼 사이 gap은 **오른쪽 컬럼이 우선**이다
   *    (DOM 루프의 `dist < bestDist` 동률 유지 규칙과 동일).
   * 2. y visible 라인 스냅 — visible 라인 밴드 중 중심 거리가 가장 가까운
   *    라인으로 클램프한다. 오버플로 라인은 매핑 대상에서 제외한다 (DOM
   *    `display:none`·canvas 드로잉 생략과 정합).
   * 3. 라인 내 x 매핑 — 스냅된 라인의 파트들에서 strict와 동일한 글자 중심
   *    규칙으로 offset을 산출한다. 파트 히트 범위 밖(파트 우측 빈 공간,
   *    leading 영역)이면 라인의 마지막/첫 배치 offset 경계로 클램프한다.
   *
   * 컨텐츠가 전혀 없는 문단(첫 visible 라인도 배치 내용 없음)은 null —
   * DOM 경로도 span이 없어 null을 반환하는 지점이다.
   *
   * @param xMm - 지면 기준 절대 X (mm)
   * @param yMm - 지면 기준 절대 Y (mm)
   * @returns `{ textOffset: number }` 또는 null
   * @throws 없음
   * @example
   * ```ts
   * // "가나다" (한 라인) + 클릭이 파트 우측 10mm 빈 공간 → 라인 끝 3
   * model.getOffsetFromPoint(absLeft + partRight + 10, absTop + lineH / 2);
   * // { textOffset: 3 }
   * ```
   */
  private _getOffsetFromPointNearest(xMm: number, yMm: number): CursorPosition | null {
    if (this._columnContents.length === 0) return null;
    const relX = xMm - this._data.parentAbsRect.absLeft;
    const relY = yMm - this._data.parentAbsRect.absTop;

    // ── 1. x 컬럼 스냅 (DOM getCharOffsetFromPoint 컬럼 선택 규칙) ──
    const hangExtents = this._computeHangExtents();
    let columnIdx = -1;
    let columnLeftMm = 0;
    let bestDist = Infinity;
    for (let c = 0; c < this._columnWidths.length; c++) {
      const xStart = this.columnLeftOffset(c);
      const xEnd = xStart + this._columnWidths[c];
      const isLastColumn = c === this._columnWidths.length - 1;
      const ext = hangExtents[c] ?? { left: 0, right: 0 };
      // strict와 동일 히트 범위(걸침 포함)로 포함 판정 우선, 밖이면 거리 계산
      if (relX >= xStart - ext.left && (isLastColumn ? relX <= xEnd + ext.right : relX < xEnd + ext.right)) {
        columnIdx = c;
        columnLeftMm = xStart;
        bestDist = -1; // 포함 — 이후 컬럼은 거리 무관 대체 금지
        break;
      }
      const dist = relX < xStart ? xStart - relX : relX - xEnd;
      if (dist < bestDist) {
        bestDist = dist;
        columnIdx = c;
        columnLeftMm = xStart;
      }
    }
    if (columnIdx < 0) return null;
    const column = this._columnContents[columnIdx];
    if (!column || column.length === 0) return null;

    // ── 2. y visible 라인 스냅 ──
    const baseFontSizeMm = this.fontSize;
    const { alignOffsetMm, lineExtraGapMm } = this._columnVerticalLayoutMmAt(column, columnIdx, baseFontSizeMm);

    // visible 라인 판별 — renderText/column.element의 overflow 판정과 동일 산식:
    // 누적 높이 + lineHeight > effectiveColumnHeight + 1e-6 이면 overflow
    let lineIdx = -1;
    let bestLineDist = Infinity;
    let cumulativeTopMm = 0;
    for (let li = 0; li < column.length; li++) {
      const line = column[li];
      const sb = line?.spaceBefore ?? 0;
      const sa = lineSpaceAfterMm(line);
      const lineH = line?.lineHeight ?? this._lineHeight;
      const yStart = alignOffsetMm + cumulativeTopMm + sb + li * lineExtraGapMm;
      const yEnd = yStart + lineH;
      const effHeight = this._effectiveColumnHeightMm(columnIdx);
      const isOverflow =
        effHeight === Number.NEGATIVE_INFINITY ||
        (effHeight !== Number.POSITIVE_INFINITY && cumulativeTopMm + sb + lineH > effHeight + 1e-6);
      cumulativeTopMm += sb + lineH + sa;
      if (isOverflow) continue; // 오버플로 라인은 매핑 대상 아님 (DOM도 span 부재)
      const center = (yStart + yEnd) / 2;
      const dist = Math.abs(relY - center);
      if (dist < bestLineDist) {
        bestLineDist = dist;
        lineIdx = li;
      }
    }
    if (lineIdx < 0) return null;
    const line = column[lineIdx];

    // ── 3. 라인 내 x 매핑 — 파트 히트(걸침 포함) → 글자 중심, 밖 → 경계 클램프 ──
    const relLineX = relX - columnLeftMm;

    // 3a. 파트 히트 범위(strict와 동일 확장) 안이면 글자 중심 규칙
    let globalOffset = 0;
    for (let ci = 0; ci < this._columnContents.length; ci++) {
      const col = this._columnContents[ci];
      for (let li = 0; li < col.length; li++) {
        const ln = col[li];
        for (let p = 0; p < ln.parts.length; p++) {
          const part = ln.parts[p];
          if (part.content.length === 0) continue;

          if (ci === columnIdx && li === lineIdx) {
            const inPart = this._offsetInPartFromX(part, ln, p, relLineX);
            if (inPart !== null) {
              // 말미 글자 우측 + 엔터 라인(\n 실재) → 라인 끝 주차 offset
              // (plain 직접 반환 — strict와 동일 경계 규칙).
              const pastTerminal = inPart >= part.content.length && p === ln.parts.length - 1;
              if (pastTerminal && ln.endOfBlock) {
                const lineEnd = this._lineEndPlainOffset(ci, li);
                if (lineEnd !== null) return { textOffset: lineEnd };
              }
              return { textOffset: this._ccOffsetToPlain(globalOffset + inPart) };
            }
          }
          globalOffset += part.content.length;
        }
      }
    }

    // ── 3b. 파트 밖 — 라인 경계 walk 단일 소스 기반 경계 클램프 ──
    // 라인 시작 offset은 _cursorLineWalk의 startOffset(plain, 선행 공백
    // 포함)이 단일 소스다. 파트 합계를 손으로 재유도하면 대상 라인 이후까지
    // 더해지는(빈 라인 클릭 = cc 전체 content 수 → 텍스트 끝 매핑) 결함과,
    // cc 공간이 빈 라인 위치를 표현하지 못하는(0글자) 제약이 매번 분기로
    // 쌓인다. walk 기반 산식은 두 결함을 동시에 제거한다.
    // 파트가 전부 빈 라인(엔터만 있는 라인)은 lastPartRight가 -Infinity라
    // relLineX >= lastPartRight가 항상 참 — 일반 경로가 그대로 처리한다.
    const targetRange = this.cursorLineRanges[columnIdx]?.[lineIdx];
    if (!targetRange) return null;
    const lineStartOffset = targetRange.startOffset;
    let lastPartRight = -Infinity;
    let lastPartStartOffset = 0;
    let lastPartStripEnd = 0;
    let accumulated = 0;
    for (let p = 0; p < line.parts.length; p++) {
      const part = line.parts[p];
      if (part.content.length === 0) continue;
      const { stripEnd } = this._computeStripRange(part, line, p);
      lastPartRight = Math.max(lastPartRight, part.left + part.width);
      lastPartStartOffset = accumulated;
      lastPartStripEnd = stripEnd;
      accumulated += part.content.length;
    }
    if (relLineX >= lastPartRight) {
      // 파트 우측 빈공간 — 엔터 라인(\n 실재)이면 라인 끝 주차 offset
      // (plain 직접 반환), 그 외는 라인 시작 + 라인 내 파트 오프셋.
      if (line.endOfBlock) {
        const lineEnd = this._lineEndPlainOffset(columnIdx, lineIdx);
        if (lineEnd !== null) return { textOffset: lineEnd };
      }
      return { textOffset: lineStartOffset + lastPartStartOffset + lastPartStripEnd };
    }
    return { textOffset: lineStartOffset };
  }

  /**
   * 파트 히트 범위(걸침 돌출 포함) 안의 x를 글자 중심 규칙으로 파트 내
   * offset에 매핑한다. `_getOffsetFromPointNearest` 3a 단계가 소비한다 —
   * strict 히트테스트의 파트 내 매핑 로직과 동일하다 (걸침 확장 포함).
   * 반환값은 cc 공간(파트 합산)의 파트 시작 기준 offset이므로 호출자가
   * 파트 배치 시작 global offset을 가산해야 한다.
   *
   * @param part - 배치 파트
   * @param line - 소속 라인
   * @param partIdx - 라인 내 파트 인덱스
   * @param relLineX - 컬럼 기준 x (mm)
   * @returns 파트 내 offset 또는 null (히트 범위 밖)
   * @throws 없음
   */
  private _offsetInPartFromX(part: TextPartData, line: TextLineData, partIdx: number, relLineX: number): number | null {
    const { stripStart, stripEnd } = this._computeStripRange(part, line, partIdx);
    const hangs = part.hangs;
    let hangLeftMm = 0;
    let hangRightMm = 0;
    if (hangs !== undefined) {
      if (hangs[stripStart] === "start") {
        hangLeftMm = this.getCharWidths(part.content[stripStart]!, part.inlineStyles?.[stripStart]).swidth;
      }
      let firstHangOfRun = true;
      for (let k = stripEnd - 1; k >= stripStart && hangs[k] === "end"; k--) {
        const w = this.getCharWidths(part.content[k]!, part.inlineStyles?.[k]).swidth;
        hangRightMm += firstHangOfRun ? w * 0.5 : w;
        firstHangOfRun = false;
      }
    }
    const partLeft = part.left - hangLeftMm;
    const partRight = part.left + part.width + hangRightMm;
    if (relLineX < partLeft || relLineX > partRight) return null;

    const charOffsets = part.charOffsets;
    if (!charOffsets || charOffsets.length === 0) return null;

    const partRelX = relLineX - part.left;
    let offsetInPart = 0;
    for (let i = 0; i < charOffsets.length; i++) {
      const rawIdx = stripStart + i;
      const hang = hangs?.[rawIdx];
      const charSwidth = this.getCharWidths(part.content[rawIdx]!, part.inlineStyles?.[rawIdx]).swidth;
      // 말미 글자의 히트 셀 우측 경계도 잉크 폭 — part.width면 중심이 컬럼
      // 중앙으로 밀려 말미 글자 우측 빈공간 클릭이 글자 "앞"으로 매핑된다.
      const charRight = hang !== undefined || i + 1 >= charOffsets.length
        ? charOffsets[i] + charSwidth
        : charOffsets[i + 1];
      const charCenter = (charOffsets[i] + charRight) / 2;
      if (partRelX < charCenter) {
        offsetInPart = i;
        break;
      }
      offsetInPart = i + 1;
    }
    return stripStart + offsetInPart;
  }

  /**
   * 특정 source offset의 커서 배치 정보를 반환한다.
   *
   * 라인 소속 판정은 `cursorLineRanges`(엔진 라인 경계 walk 단일 소스,
   * AGENTS.md 계약)에서 수행한다. columnContents 파트 합산 워크는 `\n`을
   * 소비하지 않아 엔터 이후 라인에서 오프셋이 한 글자 어긋난다 — walk range의
   * `endOffset`은 `\n` 소비를 반영하므로 소속 라인이 정확해진다.
   *
   * @param sourceOffset - story 절대 오프셋 (커서 계약 — story 절대 좌표계)
   * @param preferLineEnd - true면 줄 마지막 문자 우측에 배치
   * @returns 커서 배치 정보 또는 null. 배치 참조 오프셋은 프레임 로컬
   *   (mapper가 `_contentFrom`으로 절대 변환). 텍스트 끝 offset은 endOfBlock
   *   라인 소속으로 판정한다 (`endOffset`은 `\n` 위치라 텍스트 끝을 커버하지
   *   않기 때문).
   */
  public getCursorPlacement(sourceOffset: number, preferLineEnd = false): CursorPlacement | null {
    const ranges = this.cursorLineRanges;
    const plainLen = this.plainText.length;
    let target: CursorLineRange | null = null;
    for (const column of ranges) {
      for (const range of column) {
        // 라인 소속: [startOffset, startOffset + rangeLength) — endOffset은 \n
        // 위치(다음 start - 1)라 경계 offset(endOffset + 1)은 다음 라인 귀속
        // (startOffset ≥ 규칙과 동일). 텍스트 끝 offset은 마지막 range 소유.
        const rangeLength = range.endOffset - range.startOffset + 1;
        if (sourceOffset >= range.startOffset && sourceOffset < range.startOffset + rangeLength) {
          target = range;
          break;
        }
      }
      if (target) break;
    }

    // preferLineEnd 시맨틱 (§6 phantom end 계약): 라인 "끝 주차"를 요구하는
    // 조회다. 라인 중간 offset은 lv로 이동시키지 않는다 — 클릭한 글자 오른쪽에
    // 커서가 그려져야 한다. 라인 끝 경계(offset ≥ lastVisible 또는 endOffset)
    // 일 때만 lv을 참조한다 — 이것이 phantom end placement다. 라인 중간 offset을
    // lv로 이동시키면 클릭과 커서가 어긋난다 (verify-canvas-parity 발견 —
    // DOM 경로는 _sourceToPlacement 맵이 중간 offset을 그대로 유지했었다).
    if (preferLineEnd) {
      if (!target) return null;
      const lv = target.lastVisible;
      if (lv === null) return null;
      const endBoundary = target.endOffset === plainLen ? plainLen : target.endOffset;
      if (sourceOffset >= lv && sourceOffset >= endBoundary) {
        return { sourceOffset: lv, atEndOfChar: true };
      }
      const rect = this.getCharRect(sourceOffset);
      if (!rect) return { sourceOffset: lv, atEndOfChar: true };
      return { sourceOffset, atEndOfChar: false };
    }

    const rect = this.getCharRect(sourceOffset);
    if (!rect) return null;
    return { sourceOffset, atEndOfChar: false };
  }


  /**
   * `\n` 경과 판정 코어 (RULES §2.9-3 — 같은 판정을 2곳에 쓰지 않는다).
   *
   * walk 순회하며 "대상 오프셋이 어떤 endOfBlock 라인의 `\n`을 지나쳤는가"의
   * 단일 소스. 조기 종료 게이트만 `gate` 파라미터가 결정한다:
   *
   * - `'inclusive'` — `plainOffset < startOffset`에서 종료. 오프셋이 속한 라인
   *   자신의 `\n`(위치 = endOffset)까지 소비된 것으로 센다. **커서 주차**용
   *   (`_ccShiftFor`): 라인 끝 경계 offset은 마지막 글자 뒤에 주차되어야 하므로
   *   자기 라인의 `\n`을 소비한 것으로 판정한다.
   * - `'strict'` — `plainOffset <= startOffset`에서 종료. 자기 라인의 `\n`은
   *   미포함. **선택 경계**용 (`_ccNewlinesBefore`): 경계 [start, end)는 "start
   *   글자부터 end 미만까지의 글자"이므로 경계 위치보다 엄격히 앞선 `\n`만
   *   소비된 것이다. 포함 게이트를 선택에 쓰면 라인 중간 offset마다 1글자씩
   *   뒤로 밀린다 — 실측: plain "ABC\n\n\nDEFGHIJKLMN"의 [6,10)이 cc 워크
   *   6..10 = G,H,I,J로 그려짐(D,E,F,G가 정답).
   *
   * 두 게이트의 차이는 조기 종료 비교 1글자뿐이며, `\n` 경과 판정
   * (`endOfBlock && plainOffset > range.endOffset` + `plain[contentFrom +
   * endOffset] === '\n'` 재확인)은 완전히 동일하다. 이 판정이 2곳에 복제되면
   * 게이트 방향 혼동이 재발한다(감사 §3.1 — c8928dc 3차 재발의 근원). 게이트
   * 차이는 파라미터 이름이 계약을 대신 서술한다.
   *
   * 스레드 프레임: walk `endOffset`은 프레임 로컬이므로 plain 절대 인덱싱에는
   * `_contentFrom`을 더한다(비-스레드는 contentFrom 0 항등). 텍스트 끝 trailing
   * `\n`의 endOffset 계약 어긋남(감산 조건 불충족)은 part 길이 클램핑이
   * 흡수한다(범위 초과 cc는 rect를 만들지 않음).
   *
   * @param plainOffset - plain 공간(프레임 로컬) 오프셋
   * @param gate - `'inclusive'` = 자기 라인 `\n` 포함(커서 주차), `'strict'` = 자기 라인 `\n` 미포함(선택 경계)
   * @returns 지나친 `\n` 개수 (cc 보정 shift)
   * @throws 없음
   * @example
   * ```ts
   * // plain "ABC\n\n\nDEFGHIJKLMN" — cc 공간은 "ABCDEFGHIJKLMN"(0..13)
   * // 커서 주차(포함): 라인 끝 경계가 자기 라인의 \n을 소비
   * model._ccNewlinesPassedBefore(3, 'inclusive');  // 1 (\n@3 소비) → cc 2 = C
   * // 선택 경계(엄격): 자기 라인의 \n은 미포함
   * model._ccNewlinesPassedBefore(3, 'strict');     // 0 (자기 라인의 \n@3은 미포함)
   * model._ccNewlinesPassedBefore(6, 'strict');     // 3 (\n@3,4,5 소비) → cc 3 = D
   * ```
   */
  private _ccNewlinesPassedBefore(plainOffset: number, gate: 'inclusive' | 'strict'): number {
    const ranges = this._cursorLineWalk().ranges;
    let shift = 0;
    for (const column of ranges) {
      for (const range of column) {
        // walk 공간 = plain 공간 (endOffset은 \n 위치) — walk의 startOffset으로
        // 대상 오프셋이 이 라인 이전인지 판정한다.
        if (gate === 'inclusive'
          ? plainOffset < range.startOffset
          : plainOffset <= range.startOffset) return shift;
        if (range.endOfBlock && range.consumedNewline && plainOffset > range.endOffset) {
          shift++;
        }
      }
    }
    return shift;
  }

  private _ccShiftFor(plainOffset: number): number {
    return this._ccNewlinesPassedBefore(plainOffset, 'inclusive');
  }

  /**
   * plain 공간 오프셋 이전(엄격)에 소비된 `\n` 개수를 반환한다 — 선택 rect
   * 경계의 plain→cc 변환용.
   *
   * 판정은 `_ccNewlinesPassedBefore(offset, 'strict')` 코어로 위임한다 —
   * 게이트 계약(엄격/포함)은 코어 JSDoc이 단일 소유한다 (RULES §2.9-2/§2.9-3).
   *
   * @param plainOffset - plain 공간(프레임 로컬) 오프셋
   * @returns 이 오프셋보다 엄격히 앞선 위치에서 레이아웃이 소비한 `\n` 개수
   * @throws 없음
   * @example
   * ```ts
   * // plain "ABC\n\n\nDEFGHIJKLMN" — cc 공간은 "ABCDEFGHIJKLMN"(0..13)
   * model._ccNewlinesBefore(3);  // 0  (자기 라인의 \n@3은 미포함 — 엄격)
   * model._ccNewlinesBefore(6);  // 3  (\n@3,4,5 소비) → cc 3 = D
   * model._ccNewlinesBefore(10); // 3  → cc 7 = H의 다음 경계(제외)
   * ```
   */
  private _ccNewlinesBefore(plainOffset: number): number {
    return this._ccNewlinesPassedBefore(plainOffset, 'strict');
  }

  /**
   * columnContents(cc) 공간 오프셋을 plain 공간 오프셋으로 변환한다 —
   * `_ccShiftFor`의 역함수. cc 워크는 endOfBlock 라인의 `\n`을 소비하지
   * 않으므로, cc offset이 어떤 `\n`을 "지나쳤는지"를 라인별 cc 누적
   * 길이와 비교해 보정한다.
   *
   * `\n` 경과 판정(`_ccNewlinesPassedBefore` 코어)과 게이트는 동일하나
   * 순회 대상이 다르다: 코어는 walk(`_cursorLineWalk`) 기반이고 이 함수는
   * cc 누적(`_columnContents`) 기반 — cc offset은 "ccEnd 이상" 판정이 필요해
   * walk 오프셋으로 변환 불가하다 (통합하지 않는 이유). 게이트 방향 계약:
   * `ccOffset >= ccEnd` = 이 라인의 `\n` **엄격히 이후** 지나침 — `_ccShiftFor`
   * (inclusive)와 정확히 역방향 변환이다.
   *
   * 히트테스트(`getOffsetFromPoint`)의 반환값은 파트 합산(cc) 공간이지만
   * 편집 커서 계약은 plain 공간이다 — `getCharRect` 입력이 plain(내부에서
   * `_ccShiftFor`로 cc 보정)인 것과 대칭을 이루어, 매핑 결과도 plain으로
   * 정규화해야 클릭→커서가 어긋나지 않는다 (멀티블록 문단에서 `\n`마다
   * +1 어긋남 — 실측: plain 13 클릭 → cc 12 매핑).
   *
   * @param ccOffset - cc 공간(파트 합산) 오프셋
   * @returns plain 공간 오프셋 (프레임 로컬 — 호출자 getOffsetFromPoint 계약)
   * @throws 없음
   * @example
   * ```ts
   * // "가나다\n라마바" — cc: "가나다라마바"(0..5), plain: 0..6
   * model._ccOffsetToPlain(3); // 3 ("라" 앞 — 첫 블록 내부)
   * model._ccOffsetToPlain(5); // 6 ("바" 뒤 = 두 번째 \n 지나침)
   * ```
   */
  private _ccOffsetToPlain(ccOffset: number): number {
    const plain = this.plainText;
    if (plain.indexOf('\n') === -1) return ccOffset;
    let shift = 0;
    let acc = 0;
    for (const column of this._columnContents) {
      for (const line of column) {
        const lineLen = line.parts.reduce((a, part) => a + part.content.length, 0);
        const ccEnd = acc + lineLen;
        if (line.endOfBlock) {
          // 이 라인의 \n 위치(plain 로컬) — walk endOffset과 동일 규칙.
          const newlinePlainIdx = this._endOfBlockNewlinePlainIdx(acc, lineLen, shift);
          if (newlinePlainIdx !== null && ccOffset >= ccEnd) {
            shift++;
          } else if (newlinePlainIdx === null && ccOffset >= ccEnd) {
            // \n이 없는 endOfBlock(텍스트 끝) — 보정 없음
          }
        }
        acc = ccEnd;
      }
    }
    return ccOffset + shift;
  }

  /**
   * endOfBlock 라인의 `\n` plain 인덱스를 조회한다. cc 누적값과 지나친
   * `\n` 수(shift)에서 plain 인덱스를 복원한다 — `_ccOffsetToPlain`의
   * 역방향 복원 헬퍼이며, `\n` 위치 판정(`contentFrom + endOffset` 절대
   * 인덱싱 + 실제 `\n` 재확인)은 `_ccNewlinesPassedBefore` 코어와 동일
   * 계약을 따른다 (RULES §2.9-3 상호 참조).
   *
   * 인덱스 공간: accLine/lineLen은 프레임 로컬 cc 누적이므로 복원값도
   * 프레임 로컬 plain 인덱스다 — story plain 인덱싱에는 `_contentFrom`을
   * 더해 절대 공간으로 읽는다 (비-스레드는 contentFrom 0 항등). 절대
   * 인덱싱 누락 시 contentFrom > 0 프레임에서 개행 뒤 클릭 매핑이 -1
   * 어긋난다 (실측: thread1-frame2 엔터 후 라인1 첫 글자 클릭 → cc 5 →
   * plain 5 반환, 정답 6).
   *
   * @param accLine - 이 라인의 cc 시작(누적 배치 길이, 프레임 로컬)
   * @param lineLen - 이 라인의 cc 길이(파트 합산)
   * @param shift - 이 라인 이전에 지나친 `\n` 수
   * @returns `\n`의 plain 인덱스(프레임 로컬) 또는 null (`\n`이 없는 endOfBlock)
   * @throws 없음
   */
  private _endOfBlockNewlinePlainIdx(accLine: number, lineLen: number, shift: number): number | null {
    const plain = this.plainText;
    // 라인의 cc 끝에 shift를 더하면 plain 공간에서의 라인 끝(\n 위치)이다
    const candidate = accLine + lineLen + shift;
    const absIdx = this._contentFrom + candidate;
    return absIdx < plain.length && plain[absIdx] === '\n' ? candidate : null;
  }

  /**
   * 특정 source offset의 커서 배치를 프레임 로컬 columnContents 워크로
   * 반환한다 — `getCharRect`와 동일 오프셋 공간(파트 합산, `\n` 미소비)을
   * 소비하며, 커서가 위치할 수 없는 offset(leading space·strip된 trailing
   * space·`\n` 위치)은 소속 라인의 가시 경계(firstVisible·lastVisible
   * atEndOfChar)로 클램프한다.
   *
   * @param sourceOffset - 프레임 로컬 오프셋
   * @param preferLineEnd - true면 줄 마지막 가시 문자 우측에 배치
   * @returns 커서 배치 정보 또는 null
   */
  public getCursorPlacementLocal(sourceOffset: number, preferLineEnd = false): CursorPlacement | null {
    const lineInfo = this._findLineBySourceOffsetLocal(sourceOffset);
    if (!lineInfo) return null;
    if (preferLineEnd) {
      const lastPart = lineInfo.line.parts[lineInfo.line.parts.length - 1];
      if (!lastPart || lastPart.content.length === 0) return null;
      const lastCharOffset = lineInfo.globalOffset + lineInfo.offsetInLine + lastPart.content.length - 1;
      return { sourceOffset: lastCharOffset, atEndOfChar: true };
    }

    const rect = this.getCharRect(sourceOffset);
    if (!rect) return null;
    return { sourceOffset, atEndOfChar: false };
  }

  private _findLineBySourceOffsetLocal(sourceOffset: number): { line: TextLineData; globalOffset: number; offsetInLine: number } | null {
    if (!this._columnContents) return null;
    let globalOffset = 0;
    for (let c = 0; c < this._columnContents.length; c++) {
      const column = this._columnContents[c];
      for (let li = 0; li < column.length; li++) {
        const line = column[li];
        let lineLen = 0;
        for (const part of line.parts) lineLen += part.content.length;
        if (sourceOffset >= globalOffset && sourceOffset <= globalOffset + lineLen) {
          return { line, globalOffset, offsetInLine: sourceOffset - globalOffset };
        }
        globalOffset += lineLen;
      }
    }
    return null;
  }

  /** 상속 스타일을 설정한다. */
  set inheritStyle(inheritStyle: InheritStyle) {
    this._inheritStyle = inheritStyle;
    this._data = { ...this._data, inheritStyle };
    this._initLayoutMetrics();
  }

  /**
   * 선택 범위 [start, end)의 선택 하이라이트 rect 배열을 산출한다 (mm 단위) —
   * canvas 모드 선택 렌더의 단일 소스.
   *
   * §4.4 선택 rect 산출 계약: 라인 소속은 `cursorLineRanges` walk, 라인 y는
   * `_computeAlignOffsetMm`(verticalAlign) + 누적 lineHeight, 컬럼 x는
   * `columnLeftOffset`, 런별 분리 높이는 `_getCharVerticalOffset`로 산출한다 —
   * 좌표 공식 재유도 금지(§10). rect x 좌표는 지면 절대 mm(getCharRect와 동일).
   *
   * 오프셋 공간: 입력은 plain(커서 모델·textarea 계약)이고 파트 합산 walk는
   * cc 공간(endOfBlock마다 `\n` 미소비)이다 — 진입에서 `_ccNewlinesBefore`
   * 엄격 시프트로 양 경계를 cc로 변환한다. 커서 주차용 포함 게이트
   * (`_ccShiftFor`)를 선택에 쓰면 라인 중간 offset마다 +1 뒤로 밀린다
   * (실측: "ABC\n\n\nDEFGHIJKLMN"의 [6,10)이 G,H,I,J에 그려짐 — 정답 D,E,F,G).
   *
   * @param start - 시작 오프셋 (plain 공간, 포함)
   * @param end - 끝 오프셋 (plain 공간, 제외)
   * @returns 선택 rect 배열 (지면 절대 mm). 빈 범위면 빈 배열.
   * @throws 없음
   */
  public getSelectionRects(start: number, end: number): MmRect[] {
    if (start >= end || !this._columnContents) return [];
    const ccStart = start - this._ccNewlinesBefore(start);
    const ccEnd = end - this._ccNewlinesBefore(end);
    const rects: MmRect[] = [];
    const baseFontSizeMm = this.fontSize;

    let offset = 0;
    for (let c = 0; c < this._columnContents.length; c++) {
      const column = this._columnContents[c];
      const columnLeftMm = this.columnLeftOffset(c);
      const { alignOffsetMm, lineExtraGapMm } = this._columnVerticalLayoutMmAt(column, c, baseFontSizeMm);
      const effectiveColumnHeight = this._effectiveColumnHeightMm(c);

      let hasOverflowed = false;
      let cumulativeTopMm = 0;
      for (let li = 0; li < column.length; li++) {
        const line = column[li]!;
        const sb = line?.spaceBefore ?? 0;
        const sa = lineSpaceAfterMm(line);
        const lineH = line?.lineHeight ?? this._lineHeight;
        // 오버플로 라인(각주 밴드 아래·가시 영역 밖)은 selection mask에서 제외한다 —
        // visibleChars·_cursorLineWalk와 동일한 경계. plain offset은 숨김 라인도
        // source offset 공간에 존재하므로 계속 전진해야 한다.
        const isOverflow: boolean = hasOverflowed
          || (effectiveColumnHeight !== Number.POSITIVE_INFINITY
            && cumulativeTopMm + sb + lineH > effectiveColumnHeight + 1e-6);
        hasOverflowed = hasOverflowed || isOverflow;
        if (isOverflow) {
          for (let p = 0; p < line.parts.length; p++) {
            offset += line.parts[p].content.length;
          }
          cumulativeTopMm += sb + lineH + sa;
          continue;
        }
        const lineTopMm = this._data.parentAbsRect.absTop + alignOffsetMm + cumulativeTopMm + sb + li * lineExtraGapMm;
        const lineMaxFs = line?.maxFontSize ?? baseFontSizeMm;

        let partStartMm = 0;
        for (let p = 0; p < line.parts.length; p++) {
          const part = line.parts[p];
          partStartMm += part.left;
          const partLen = part.content.length;
          const partEnd = offset + partLen;
          if (partLen > 0 && partEnd > ccStart && offset < ccEnd) {
            const selStartInPart = Math.max(0, ccStart - offset);
            const selEndInPart = Math.min(partLen, ccEnd - offset);
            const { stripStart, stripEnd } = this._computeStripRange(part, line, p);
            const charOffsets = part.charOffsets;

            if (charOffsets && charOffsets.length > 0) {
              // 선택 시작 글자의 좌측 경계 — strip 이전(leading space)은 첫
              // visible 글자의 좌측, strip 이후(trailing space)는 마지막 visible
              // 글자의 우측 경계를 참조한다 (getCharRect strip 폴백과 동일).
              const startLocal = Math.max(selStartInPart, stripStart);
              const endLocalRaw = Math.min(selEndInPart, stripEnd);
              const startIdx = Math.min(startLocal - stripStart, charOffsets.length - 1);
              const endIdx = Math.max(Math.min(endLocalRaw - stripStart - 1, charOffsets.length - 1), startIdx);

              const leftMm = this._data.parentAbsRect.absLeft + columnLeftMm + partStartMm + (charOffsets[startIdx] ?? 0);
              const lastIdx = Math.max(endIdx, startIdx);
              const lastCharRight = startIdx === endIdx && endLocalRaw >= stripEnd
                ? part.width
                : (charOffsets[lastIdx + 1] ?? part.width);
              let rightMm = this._data.parentAbsRect.absLeft + columnLeftMm + partStartMm + lastCharRight;

              // 선택 범위가 trailing space(strip 이후)까지 포함하면 마지막
              // visible 글자의 실측 폭(swidth)으로 우측 경계를 확장한다.
              if (endLocalRaw >= stripEnd && stripEnd > stripStart) {
                const lastVisible = stripEnd - 1;
                const lastSwidth = this.getCharWidths(
                  part.content[lastVisible]!,
                  part.inlineStyles?.[lastVisible],
                ).swidth;
                rightMm = this._data.parentAbsRect.absLeft + columnLeftMm + partStartMm
                  + (charOffsets[charOffsets.length - 1] ?? 0) + lastSwidth;
              }

              const charFsStart = part.inlineStyles?.[Math.min(selStartInPart, partLen - 1)]?.fontSize ?? baseFontSizeMm;
              const topMm = lineTopMm + this._getCharVerticalOffset(lineMaxFs, charFsStart);
              rects.push({
                left: leftMm,
                right: rightMm,
                top: topMm,
                bottom: topMm + charFsStart,
                width: rightMm - leftMm,
                height: charFsStart,
              });
            }
          }
          offset += partLen;
          partStartMm += part.width;
        }
        cumulativeTopMm += sb + lineH + sa;
      }
    }
    return rects;
  }

  /** 현재 상속 스타일 */
  get inheritStyle(): InheritStyle {
    return this._inheritStyle;
  }

  get data(): TextFrameEngineData {
    return this._data;
  }

  /**
   * 데이터 재주입 게이트 — 레이아웃 입력이 불변이면 캐시 소각을 생략한다.
   *
   * `TextFrameEngineData`는 엔진이 소유한 객체 참조를 받는 내부 주입 계약이지만,
   * `extractData` 왕복(round-trip)은 `paragraphStyle`/`textStyle`을 매번 새
   * 객체로 재조립하므로 순수 참조 비교만으로는 재주입을 잡지 못한다. 스타일 3종
   * (paragraphStyle/textStyle/inheritStyle)은 얕은 필드 비교로 보완하고, 나머지는
   * 참조 비교한다 (감사 결함 2 — 무조건 소각이 스레드 체인 `_threadInputUnchanged`의
   * `hasLayoutCache` 조건까지 깨는 전이 차단).
   *
   * 게이트 통과 시 `resetIncrementalState()`를 생략해 `_layoutCache`·`_prefixCache`·
   * `_renderShapePreserved`를 보존하고, effective 스타일 dirty만 세운다.
   * `_applyColumnGapFromData`는 부모 그리드 파생값이므로 항상 재계산한다.
   *
   * 게이트는 재주입에만 발화한다 — 생성자가 `this._data`를 미리 설정한 뒤 setter를
   * 호출하는 첫 주입은 `_lineHeight === 0`(초기값)으로 구별해 항상 완전 경로로
   * 흐른다 (`_initLayoutMetrics`만이 `_lineHeight`를 계산하므로).
   *
   * 진짜 편집 경로(`textContent` setter)는 이 게이트와 무관하게 기존 무효화를 유지한다.
   */
  set data(options: TextFrameEngineData) {
    if (this._lineHeight !== 0 && this._dataInputEquivalent(options, this._data)) {
      this._data = options;
      this._resources = options.resources;
      this._inheritStyle = options.inheritStyle;
      this._namedStyles = options.styles;
      this._paragraphs = options.paragraphs;
      this._blockEffectivePsCache = [];
      this._invalidateListMarkerCaches();
      this._effectivePsDirty = true;
      this._effectiveTsDirty = true;
      if (options.textWrapMode !== undefined) this._textWrapMode = options.textWrapMode;
      this._columnRule = normalizeColumnRule(options.columnRule);
      this._applyColumnGapFromData();
      return;
    }

    this._lineHeight = 0;

    this._data = options;
    this._resources = options.resources;
    this._inheritStyle = options.inheritStyle;
    this._namedStyles = options.styles;
    this._paragraphs = options.paragraphs;
    this._blockEffectivePsCache = [];
    this._invalidateListMarkerCaches();
    this._rawTextContent = this._isThreadtextFrame && options.content === ''
      ? this._rawTextContent
      : canonicalizeVariableRuns(options.content);
    this._textContent = resolveContentVariables(this._rawTextContent, this._variableContext) ?? this._rawTextContent;
    this._plainTextCache = null;
    this._styleRuns = null;
    this._blockRanges = null;
    this._parsedContentsCache = null;
    this._prefixCache = null;
    this._paragraphStyle = options.paragraphStyle;
    this._textStyle = options.textStyle;
    this._id = options.id;
    this._zIndex = options.zIndex;
    if (options.textWrapMode !== undefined) this._textWrapMode = options.textWrapMode;
    this._columnRule = normalizeColumnRule(options.columnRule);

    this._effectivePsDirty = true;
    this._effectiveTsDirty = true;

    this._applyColumnGapFromData();
    this._initLayoutMetrics();
    this.resetIncrementalState();
  }

  /**
   * 새 `data`가 현재 `_data`와 레이아웃 입력으로 동등한지 판정한다.
   * 비교 방식은 레이아웃 입력 해시의 소비 필드 커버리지를 기준으로 한다:
   * - `content`, `overlayEngines`, `parentAbsRect`, `resources`, `parentFrame`, `id`, `zIndex` — 참조 비교
   * - `column`, `gap` — `valueEqual` (number | number[] 값 비교)
   * - `paragraphStyle`, `textStyle`, `inheritStyle` — 얕은 필드 비교
   *   (`extractData` 왕복이 스타일을 매번 새 객체로 조립하는 것을 흡수)
   *
   * @param next - 새로 주입될 데이터
   * @param prev - 현재 `_data`
   * @returns 레이아웃 입력이 동등하면 true (캐시 소각 생략 가능)
   */
  private _dataInputEquivalent(next: TextFrameEngineData, prev: TextFrameEngineData): boolean {
    return (
      next.content === prev.content
      && next.styles === prev.styles
      && next.paragraphs === prev.paragraphs
      && next.overlayEngines === prev.overlayEngines
      && next.parentAbsRect === prev.parentAbsRect
      && next.resources === prev.resources
      && next.parentFrame === prev.parentFrame
      && next.id === prev.id
      && next.zIndex === prev.zIndex
      && next.styleName === prev.styleName
      && transformShallowEqual(next.absTransform, prev.absTransform)
      && valueEqual(next.column, prev.column)
      && valueEqual(next.gap, prev.gap)
      && columnRulesEqual(next.columnRule, prev.columnRule)
      && styleShallowEqual(next.paragraphStyle, prev.paragraphStyle)
      && styleShallowEqual(next.textStyle, prev.textStyle)
      && styleShallowEqual(next.inheritStyle as Record<string, unknown>, prev.inheritStyle as Record<string, unknown>)
    );
  }

  /**
   * `data` 또는 개별 column/gap/parentFrame setter가 호출한 후
   * 테이블 셀 보정을 포함한 column/gap 파생 상태(`_gaps`, `_columnWidths`)를 재계산한다.
   */
  private _applyColumnGapFromData(): void {
    const options = this._data;
    const gc = options.parentFrame?.gridCalculator;
    const parentParent = options.parentFrame?.parent as { isTableCellEngine?: boolean } | undefined;
    const inTableCell = !!parentParent?.isTableCellEngine && !!gc;
    const column = inTableCell ? gc.columnWidth : options.column;
    const gap = inTableCell ? gc.gaps : options.gap;

    this._gaps = (() => {
      const colCount = Array.isArray(column) ? column.length : column || 1;
      if (Array.isArray(gap)) return gap.slice(0, colCount - 1);
      return Array.from({ length: colCount - 1 }).map(() => gap as number);
    })();

    this._columnWidths = (() => {
      if (Array.isArray(column)) return column;
      const colCount = (column as number) || 1;
      return Array.from<number>({ length: colCount }).map(
        () => (this.inheritStyle.parentWidth - this._gaps.reduce((a, b) => a + b, 0)) / colCount,
      );
    })();
  }

  /**
   * 텍스트 콘텐츠를 설정한다.
   *
   * 변수 토큰의 `content`는 문맥에서 유도되는 표시 값이므로 정규 플레이스홀더로 정규화한 뒤
   * 원본에 남긴다 — 편집 레이어가 미리보기 값이 섞인 콘텐츠를 기록해도 원본은 항상 복원 가능하다.
   *
   * @param value - 새 텍스트 콘텐츠
   * @returns 없음
   * @throws 없음
   */
  public set textContent(value: string | (string | TextInlineData)[]) {
    this._rawTextContent = canonicalizeVariableRuns(value);
    const noteViewed = this._applyFootnoteReferenceView(value);
    this._textContent = resolveContentVariables(noteViewed, this._variableContext) ?? noteViewed;
    this._plainTextCache = null;
    this._styleRuns = null;
    this._parsedContentsCache = null;
    this._invalidateListMarkerCaches();
    this._dirty = true;
  }

  /** 현재 텍스트 콘텐츠 */
  public get textContent(): string | (string | TextInlineData)[] {
    return this._textContent;
  }

  /** 저장 원본 콘텐츠 (변수·참조 번호 치환 전 데이터) */
  public get rawTextContent(): string | (string | TextInlineData)[] {
    return this._rawTextContent;
  }

  /**
   * 페이지별 동적 변수 문맥을 갱신한다.
   * 문맥이 변경되었고 원본 콘텐츠에 `variable` 런이 실제로 존재할 때만 캐시를 무효화한다.
   */
  public updateVariableContext(ctx: PageVariableContext | undefined): boolean {
    const prev = this._variableContext;
    if (
      prev?.pageNumber === ctx?.pageNumber &&
      prev?.pageCount === ctx?.pageCount &&
      prev?.sectionName === ctx?.sectionName &&
      prev?.chapterNumber === ctx?.chapterNumber &&
      dataRecordsEqual(prev?.dataRecord, ctx?.dataRecord)
    ) {
      return false;
    }
    this._variableContext = ctx;
    const resolved = resolveContentVariables(this._rawTextContent, ctx) ?? this._rawTextContent;
    if (resolved === this._textContent) {
      return false;
    }
    this._textContent = resolved;
    this._plainTextCache = null;
    this._styleRuns = null;
    this._blockRanges = null;
    this._parsedContentsCache = null;
    this._prefixCache = null;
    this._layoutCache = null;
    this._dirty = true;
    return true;
  }

  /**
   * 텍스트 콘텐츠의 **참조만** 신선화한다 — 배치 상태·dirty·스킵 판정은 불변.
   *
   * StoryEngine 범위-증명 스킵 프레임이 구 story 참조를 보유한 채 남는
   * 것(편집 소싱 시 하류 롤백 — f2bbe8b)을 상태 자체에서 제거하는 전용
   * 경로다 (감사 A-6). `textContent` setter가 세우는 `_dirty`·파생 캐시
   * 무효화를 우회하므로, 호출 후에도 `_istextFrameClean` 스킵 판정 3조건
   * (`hasLayoutCache`·`hasPendingChanges === false`·contentFrom 불변)이
   * 그대로 성립한다.
   *
   * 무효화하는 것 (2종 — 참조 키가 없는 직접 유도 메모):
   * - `_plainTextCache` — `_boundaryCorrection`이 `plainText[contentFrom]`으로
   *   금칙 판정을 하고 편집 진입 시 textarea/runMap 동기가 소비한다. 참조만
   *   교체하면 구 story plain이 남아 (i) 경계 교정이 구 글자를 읽고 (ii)
   *   편집 커밋이 구 plain을 story에 writeback한다 (f2bbe8b의 메모 경로).
   * - `_styleRuns` — `getInlineStyleAt`·`getCommonStyleInRange`의 런 인덱스.
   *   신 참조의 런 구조와 어긋나면 인라인 스타일 조회가 구 런 경계를 반환한다.
   *
   * 보존하는 것:
   * - `_dirty`/`_layoutCache`/`_parsedContentsCache` — 스킵 판정에 필요한
   *   배치 상태. `_parsedContentsCache`는 참조 비교(`textContent === this._textContent`)
   *   로 스스로 치유되고, `_layoutCache`는 해시가 digest를 포함해 내용 변경
   *   참조는 자연 미스된다 (해시 무영향 참조는 히트 유지 — R-T2 same-ref 게이트가
   *   재매핑을 소유).
   * - digest 캐시(`_TEXT_DIGEST_BY_REF`)는 참조를 키로 하므로 다음 해시에서
   *   1회 재계산 후 정적 WeakMap에 수렴한다 (체인당 O(N) 1회).
   *
   * @param value - 신선화할 텍스트 콘텐츠 참조 (호출자가 slice 불변을 보증)
   * @throws TypeError value가 문자열도 런 배열도 아닐 때
   * @example
   * ```ts
   * // StoryEngine step-1: clean 프레임의 구 story 참조를 현재 story로 신선화
   * if (engine.textContent !== storyContent && this._istextFrameClean(...)) {
   *   engine.refreshStoryReference(storyContent); // dirty·캐시 불변 → 스킵 유지
   * }
   * ```
   */
  public refreshStoryReference(
    value: string | (string | TextInlineData)[],
    paragraphs?: ParagraphBlockStyle[],
  ): void {
    if (typeof value !== "string" && !Array.isArray(value)) {
      throw new TypeError("refreshStoryReference: value must be a string or inline run array");
    }
    this._textContent = this._applyFootnoteReferenceView(value);
    if (paragraphs !== undefined) {
      this._paragraphs = paragraphs;
      this._blockEffectivePsCache = [];
      this._invalidateListMarkerCaches();
    }
    // 참조 키 없는 직접 유도 메모만 무효화 — 재산출은 정적 참조 캐시로 수렴.
    this._plainTextCache = null;
    this._styleRuns = null;
    this._blockRanges = null;
  }

  /**
   * 하류 증분 (§3.4): 상류 편집으로 배치 윈도우가 시프트되었을 때, **배치 출력이
   * 불변임을 증명하면** 재래핑을 통째로 건너뛰고 bookkeeping만 갱신한다.
   *
   * 배치는 `(textContent 내용, contentFrom, 지오메트리)`의 순수 함수다. 상류
   * 삽입(Δ자)은 이 프레임의 새 contentFrom을 oldFrom + Δ로 시프트시키는데,
   * story도 동일 Δ만큼 시프트됐으므로 **새 윈도우 [newFrom, newFrom+visible)가
   * 가리키는 텍스트가 이전 배치가 소비한 텍스트와 동일하면** 결과물
   * `columnContents`는 정의상 동일하다 (지오메트리·스타일·오버랩은 불변 —
   * 변경 시 `data` setter/`updateOverlayContext`가 캐시를 이미 무효화했다).
   *
   * 증명 워크: 이전 배치의 가시 스트림(컬럼×라인×파트 content 결합, endOfBlock
   * 뒤 `\n` 포함 — renderText/plain 오프셋 워크와 동일 규칙)을 새 story의
   * `[newFrom..]` 슬라이스와 앞에서부터 비교한다. **조기 발산**: 첫 글자가
   * 다르면 즉시 실패 — 라인 경계를 넘는 편집(파문 프레임)은 라인 첫 글자
   * 근처에서 발산하므로 실패 비용이 O(라인)에 수렴한다. 성립 프레임(실측:
   * 하류 9개 중 7개)은 O(window)의 단순 비교로 `_layoutColumnsPass`·
   * 금칙·걸침·charOffsets·장식 전 패스를 대체한다.
   *
   * 성공 시 갱신:
   * - `_contentFrom = newContentFrom` — 배치 출력은 불변이므로 `_columnContents`·
   *   `_layoutCache.columnContents`는 그대로 둔다.
   * - `_overflowContentFrom = oldTail + shift` — tail bookkeeping도 동일 시프트.
   * - `_layoutCache.hash`의 `tf:` 키가 새 contentFrom을 인코딩하도록 해시만
   *   재계산 (캐시 내용 불변 — 키 문자열 재구성 비용만).
   * - `_plainTextCache`/`_styleRuns` — 새 story 참조로 재유도됨
   *   (`refreshStoryReference`와 동일한 무효화).
   * - `_cursorLineWalkCache = null` — 라인 워크의 절대 오프셋이 contentFrom을
   *   참조하므로 재계산 유도.
   *
   * `_prefixCache`는 스레드 프레임의 로컬 캐럿 기반이 아니라는 점은 기존
   * `updateThreadContext`와 동일하다 — 해당 경로가 어차피 contentFrom 변경 시
   * 무효화하므로 여기서도 null로 만든다.
   *
   * @param newContentFrom - 시프트된 배치 시작 오프셋 (새 story 절대 공간)
   * @param shift - 상류 편집이 이 프레임 시작점에 가한 오프셋 변화량
   *   (삽입 길이 양수, 삭제 음수). `newContentFrom - _contentFrom`과 일치해야 한다.
   * @returns 배치 출력 보존이 증명되어 스킵했으면 true, 재배치 필요면 false
   * @throws 없음 — 증명 실패는 false 반환 (호출자는 기존 경로로 폴백)
   * @example
   * ```ts
   * // StoryEngine feed-forward: 하류 프레임이 파문 밖이면 시프트 보존 시도
   * if (!engine.preserveThreadWindowShift(newFrom, newFrom - engine.contentFrom)) {
   *   engine.updateThreadContext({ contentFrom: newFrom, isThreadtextFrame: true });
   *   engine.layoutText();
   * }
   * ```
   */
  public preserveThreadWindowShift(newContentFrom: number, shift: number): boolean {
    // 게이트 (O(1)): 배치된 상태의 스레드 프레임만 시프트 보존이 정의된다.
    // `_dirty`는 허용한다 — StoryEngine step-1의 textContent 재주입이 세운
    // dirty이며, 증명 성공 시 "배치에 반영됨"을 확정하므로 false로 청산한다.
    if (this._layoutCache === null || !this._isThreadtextFrame) return false;
    if (this._hasAnyListStyle()) return false;
    if (shift === 0 || newContentFrom === this._contentFrom) return false;
    if (newContentFrom - this._contentFrom !== shift) return false;
    if (newContentFrom < 0) return false;
    // 빈 배치(소진) 프레임은 tail이 없어 증명 대상이 아니다 — 재배치 경로 유지.
    if (this._overflowContentFrom < 0) return false;
    // 경계 교정 clamp가 심어져 있으면 보존하지 않는다 — clamp는 "인위적 배치
    // 상한"이라 시프트 대칭이 깨진다 (이전 교정의 clamp 잔재가 새 윈도우에서
    // 0자 배치를 만들어 story 유실 — 실측 결함. clamp는 배치 시 소모되므로
    // 재배치 경로가 항상 새로 판정한다). ⑦ clamp 시프트 동조 확장은 실측 실패 —
    // 유지가 preserve 실패를 증가시켜 재래핑 낭비 (flush 18→33ms — 원복).
    if (this._tailClampFrom >= 0) return false;

    const plain = this.plainText;
    if (newContentFrom >= plain.length) return false;

    // 이전 배치가 소비한 가시 스트림을 캐시된 columnContents에서 재구성한다.
    // 규칙은 renderText/plain 워크와 동일: 파트 content 결합 + endOfBlock 뒤 '\n'.
    let consumed = 0;
    let matched = true;
    for (let c = 0; c < this._columnContents.length && matched; c++) {
      const column = this._columnContents[c];
      for (let li = 0; li < column.length; li++) {
        const line = column[li];
        for (const part of line.parts) {
          for (const ch of part.content) {
            if (plain[newContentFrom + consumed] !== ch) { matched = false; break; }
            consumed++;
          }
          if (!matched) break;
        }
        if (!matched) break;
        if (line.endOfBlock) {
          // 블록 구분자 '\n'도 배치 소비에 포함된다 (plain 워크 규칙).
          if (plain[newContentFrom + consumed] !== "\n") { matched = false; break; }
          consumed++;
        }
      }
    }
    if (!matched) return false;

    const oldTail = this._overflowContentFrom;
    this._contentFrom = newContentFrom;
    this._overflowContentFrom = oldTail + shift;
    this._prefixCache = null;
    this._cursorLineWalkCache = null;
    this._plainTextCache = null;
    this._styleRuns = null;
    // clamp는 "이번 배치의 인위적 상한"이다 — 시프트된 윈도우에서는 무효하므로
    // 인스턴스와 캐시 양쪽에서 청산한다. 캐시에 남기면 해시 히트 복원
    // (L1590 경로)이 stale clamp를 부활시켜 이후 재래핑이 절대 오프셋
    // 상한을 잘못 적용한다 (파문 도달 프레임의 0자 배치 → story 유실).
    // 증명 성공 = 새 textContent가 배치에 이미 반영됨 — dirty 청산.
    this._dirty = false;
    // 캐시 유지: 해시 키의 tf:/tc: 부분에 contentFrom/tailClampFrom을 인코딩하므로
    // 새 값으로 재계산한다. 내용은 불변이므로 (동일 columnContents/overflow)
    // 키 문자열만 재구성된다.
    this._layoutCache!.hash = this._computeLayoutInputHash();
    this._layoutCache!.overflowContentFrom = this._overflowContentFrom;
    this._layoutCache!.tailClampFrom = -1;
    this._layoutCache!.textContentRef = this._textContent;
    // drawList 캐시는 유지한다 — drawList는 배치 출력(columnContents)의 순수
    // 함수인데 시프트 보존이 배치 출력을 불변으로 유지하므로 캐시가 그대로
    // 유효하다 (게터의 hash 재계산이 stale 히트를 구조적으로 차단 — runStyleRef
    // 계약상 폰트/색상은 페인트 시점 해석이라 무효화 사유가 없다). null로
    // 날리면 파문 도달 시 4,000자 drawList를 재빌드한다 (④ 실측: 빌드 미스 33회/10키).
    // layoutText()를 생략하고 확정 상태를 유지하므로 walk 캐시(consumedNewline 포함)도
    // 현재 plainText와 일치하는 시점에 즉시 고정한다.
    this._cursorLineWalk();
    return true;
  }

  /**
   * 편집 위치 힌트를 설정한다. `layoutText()`가 prefix 캐시 적용 시도에 사용.
   * `textContent` setter 후, `layoutText()` 호출 전에 설정. 소비 후 자동 리셋.
   */
  public set caretHint(offset: number | undefined) {
    this._caretHint = offset;
  }

  public get caretHint(): number | undefined {
    return this._caretHint;
  }

  /** `\n`으로 분리된 라인 원본 (라인 × 인라인 런 배열) */
  public get contents(): TextInlineData[][] {
    return this._contents;
  }

  /** 텍스트 스타일 */
  public get textStyle(): TextStyle {
    return this.effectiveTextStyle;
  }

  public set textStyle(value: TextStyle) {
    if (this._textStyle === value) return;
    this._textStyle = value;
    this._effectiveTsDirty = true;
    this._initLayoutMetrics();
    this._dirty = true;
  }

  public get paragraphStyle(): ParagraphStyle {
    return this.effectiveParagraphStyle;
  }

  public set paragraphStyle(value: ParagraphStyle) {
    if (this._paragraphStyle === value) return;
    this._paragraphStyle = value;
    this._blockEffectivePsCache = [];
    this._invalidateListMarkerCaches();
    this._effectivePsDirty = true;
    this._initLayoutMetrics();
    this._dirty = true;
  }

  public get paragraphs(): ParagraphBlockStyle[] | undefined {
    return this._paragraphs;
  }

  public set paragraphs(value: ParagraphBlockStyle[] | undefined) {
    const normalized = normalizeParagraphBlocks(value);
    if (this._paragraphs === normalized) return;
    if (this._paragraphs === undefined && normalized === undefined) return;
    if (
      this._paragraphs !== undefined &&
      normalized !== undefined &&
      this._paragraphs.length === normalized.length &&
      areStructuredValuesEqual(this._paragraphs, normalized)
    ) {
      return;
    }
    this._paragraphs = normalized;
    this._blockEffectivePsCache = [];
    this._invalidateListMarkerCaches();
    this._styleRuns = null;
    this._parsedContentsCache = null;
    this._prefixCache = null;
    this._dirty = true;
  }

  /** 컬럼 수 */
  public get columnCount(): number {
    return this._columnWidths.length;
  }

  /** 컬럼별 줄 데이터 */
  public get columnContents(): TextLineData[][] {
    return this._columnContents;
  }

  /** 컬럼 간격 배열 (mm) */
  public get gaps(): number[] {
    return this._gaps;
  }

  /**
   * 문단 기본 라인 높이 (mm). `baseFontSize × lineGap`.
   *
   * 모든 라인의 높이 하한선이다. `_lineHeight`와 동일한 값이지만
   * 외부에서는 이 getter를 통해서만 기본 라인 높이에 접근한다.
   *
   * @returns 기본 라인 높이 (mm)
   */
  public get baseLineHeight(): number {
    return this._lineHeight;
  }

  /**
   * 특정 컬럼/라인의 최대 폰트 크기를 반환한다.
   *
   * @param columnIndex - 컬럼 인덱스
   * @param lineIndex - 라인 인덱스
   * @returns 라인의 최대 폰트 크기 (mm). 라인 데이터가 없으면 `fontSize`
   */
  public getLineMaxFontSize(columnIndex: number, lineIndex: number): number {
    return this._columnContents[columnIndex]?.[lineIndex]?.maxFontSize ?? this.fontSize;
  }

  /**
   * 현재 적용된 폰트 크기 (mm).
   * `textStyle.fontSize` → `inheritStyle.fontSize` → `DEFAULT_FONT_SIZE` 순서로 해결.
   *
   * 마지막 라인은 `lineHeight`가 아닌 `fontSize`만큼만 높이를 차지하는 규칙
   * (`FrameEngine.absHeight`의 `lineHeight * height - (lineHeight - fontSize)` 공식)과
   * 일관되게 참조하기 위해 사용한다.
   *
   * @returns 폰트 크기 (mm)
   */
  public get fontSize(): number {
    return this.effectiveTextStyle.fontSize!;
  }

  /**
   * 소유 프레임의 S(지면 절대)→P 아핀 변환 (docs/ENGINE.md § 13.2) —
   * 주입된 승격 변환(absTransformS)을 반환한다.
   *
   * `undefined` = 조상에 회전 없음 — 경계 API는 항등으로 수렴
   * (기존 비회전 문서와 byte-identical). print/경계 API가 소비한다.
   *
   * @returns 소유 프레임의 아핀 변환, 회전 없으면 undefined
   */
  public get absTransform(): AbsTransform | undefined {
    return this._data.absTransform;
  }

  /** 오버플로우된 문자 수 */
  public get overflow(): number {
    return this._overflow;
  }

  /**
   * 오버플로우 발생 여부.
   *
   * `overflow > 0`와 동일하지만, 의미를 명확히 하기 위해 boolean 게터를 제공한다.
   *
   * @returns 오버플로우가 발생했으면 `true`
   */
  public get hasOverflow(): boolean {
    return this._overflow > 0;
  }

  /**
   * 입력된 텍스트의 총 문자 수.
   *
   * `textContent`가 문자열이면 `string.length`, 배열이면 각 런의 `content.length` 합산.
   * `TextInlineData` 원소는 `content` 필드 길이를 사용하고, 문자열 원소는 그 자체의 길이를 사용한다.
   * `\n`은 `_parseContents`가 라인 분리에만 사용하므로 총 문자 수에는 포함되지 않는다.
   *
   * @returns 총 문자 수
   * @example
   * const model = TextFrameEngine.create({ content: "abc\ndef", ... });
   * model.layoutStructure(); model.layoutText();
   * model.totalChars; // 6 (개행 제외)
   */
  public get totalChars(): number {
    if (typeof this._textContent === "string") {
      return this._textContent.split("\n").reduce((sum, line) => sum + line.length, 0);
    }
    return this._textContent.reduce((sum, run) => {
      const content = typeof run === "string" ? run : run.content;
      return sum + content.split("\n").reduce((s, line) => s + line.length, 0);
    }, 0);
  }

  /**
   * 마지막 visible 라인 (라인 경계 walk 파생 — A-7). 스레딩 경계 교정
   * (StoryEngine)이 프레임 경계의 금칙 상태를 읽는 단일 소스다.
   *
   * 구 자체 walk(`effectiveHeight + 1e-6` 누적)는 `_cursorLineWalk`의 오버플로
   * 판정과 동일 산식을 복제한 제3 walk였다 — 파생으로 교체해 발산을 구조적으로
   * 소거한다 (감사 A-7).
   *
   * @returns 마지막 visible 라인 데이터 (visible 라인이 없으면 undefined)
   */
  public get lastVisibleLine(): TextLineData | undefined {
    return this._cursorLineWalk().lastVisibleLineData;
  }

  /**
   * 컬럼 영역 내에 실제로 보이는(visible) 문자 수.
   *
   * `_layoutTextIntoColumns`가 산출한 `columnContents`에서 컬럼 유효 높이를
   * 초과하지 않는(visible) 라인의 part content 길이를 합산한다.
   * 오버플로우로 `display: none` 처리된 라인의 문자는 제외된다.
   *
   * visible 판정 기준은 `_createLineWithParts`의 `isOverflow`와 동일하게
   * `effectiveColumnHeight = parentHeight + (lineHeight - fontSize)`를 사용한다.
   * 단, 마지막 라인은 `lineHeight`가 아닌 `fontSize`만큼만 높이를 차지하는 규칙을 반영하며,
   * 한 번 overflow가 발생하면 이후 라인은 모두 overflow로 처리한다.
   *
   * @returns visible 문자 수
   * @example
   * const model = TextFrameEngine.create({ content: "...긴 텍스트...", ... });
   * model.layoutStructure(); model.layoutText();
   * console.log(model.visibleChars); // 예: 1800
   * console.log(model.totalChars - model.visibleChars); // 오버플로우 문자 수
   */
  public get visibleChars(): number {
    return this._cursorLineWalk().visibleCount;
  }

  /**
   * 커서가 위치할 수 있는 마지막(최대) source 오프셋 — 오버플로(숨김) 라인 진입 금지 경계.
   *
   * `columnContents`를 `visibleChars`와 동일한 라인 높이 기준
   * (`effectiveColumnHeight = parentHeight + (lineHeight - fontSize)`)으로 순회하여
   * **마지막 컬럼의** 첫 overflow 라인 직전까지의 plain 공간 오프셋을 누적한다.
   * 누적 규칙은 `TextEditCoordinateMapper._rebuildMappings`의 source offset
   * walk와 동일하다 (파트 content 길이 = 선행 공백 + 가시 문자 + 후행 공백,
   * endOfBlock 라인 뒤 `\n` 소비).
   *
   * 경계 채택이 마지막 컬럼 한정인 이유: 비-마지막 컬럼의 overflow 라인은 콘텐츠가
   * 다음 컬럼에서 보이는 컬럼 전환 phantom이지 숨김 콘텐츠가 아니다. 블록 경계가
   * 컬럼 마지막 라인과 일치할 때 남던 빈 placeholder가 첫 overflow 라인으로
   * 오판되면 경계가 블록 마지막 `\n`에 걸려 ArrowRight 클램프가 다음 컬럼
   * 진입을 차단·개행 위치로 역행시켰다 (verify-overflow-cursor-clamp §11).
   *
   * 경계 값: 마지막 컬럼의 첫 overflow 라인 시작 오프셋의 바로 앞 문자가 `\n`이면
   * 그 `\n` 위치 (endOfBlock phantom placement 존재), 아니면 직전 라인 후행 공백을
   * 건너뛴 첫 공백/마지막 가시 문자 다음 오프셋(trailing space atEndOfChar placement
   * 또는 라인 끝 phantom end placement 존재). 두 경우 모두
   * `getCursorPlacement(offset, preferLineEnd=true)`가 유효한 배치를 반환하므로
   * 이 오프셋의 커서는 항상 마지막 visible 라인에 그려진다.
   *
   * 스레드 프레임의 커서 내비게이션은 프레임 경계 이관(`EditManager`)이 소유하므로
   * 이 값을 소비하지 않는다. 게터는 프레임 로컬 오프셋을 반환한다 — 비-스레드 문단은
   * contentFrom이 0이므로 story 절대 오프셋과 동일하다.
   *
   * @returns 최대 커서 오프셋. 마지막 컬럼에 오버플로 라인이 없으면(전체 visible,
   *   배치 전, 부모 높이 미설정) `-1`.
   * @throws 없음
   * @example
   * const model = TextFrameEngine.create({ content: "AAAA\nBBBB", ... });
   * model.layoutStructure(); model.layoutText(); // BBBB가 오버플로인 높이
   * model.maxVisibleCursorOffset; // 4 — \n 위치(마지막 visible 라인 끝)
   * // "AAAABBBB"가 "AAAAB"만 들어가고 "BBB"가 오버플로이면 5 — phantom end placement
   */
  public get maxVisibleCursorOffset(): number {
    return this._cursorLineWalk().maxCursorOffset;
  }

  /**
   * 커서 내비게이션의 라인별 source offset 경계 — 라인 경계의 단일 소스.
   *
   * `columnContents`를 1회 순회하여 라인별 `{startOffset, endOffset, firstVisible,
   * lastVisible, endOfBlock, columnIndex, lineIndex}` 배열을 산출한다. 누적 규칙은
   * `TextEditCoordinateMapper._rebuildMappings`의 source offset walk와 동일하다
   * (파트 content 길이 = 선행 공백 + 가시 문자 + 후행 공백, endOfBlock 라인 뒤
   * `\n` 소비). `visibleChars`/`maxVisibleCursorOffset`도 이 walk를 소비한다 —
   * 세 walk가 분기하면 배치 불일치가 발생하므로 구조적으로 통합한다.
   *
   * **소유권 규칙 (경계 offset 이중 소속)**: 소프트 래핑된 라인 i의 `endOffset`은
   * 라인 i+1의 `startOffset`과 같은 값이다 — 이 경계 offset은 편집 커서 기준
   * 다음 라인 소속(`getLineInfoBySourceOffset` ≥ start 규칙)이며, 시각적으로는
   * 라인 i 끝 (phantom end placement)을 의미할 수 있다. 어느 쪽인지는 커서의
   * 배치 (atEndOfChar/bias)가 결정한다 — 이 게터는 경계 값만 소유한다.
   * endOfBlock 라인은 예외다: `\n`이 실제로 존재하면 endOffset은 `\n` 위치
   * (다음 라인 startOffset - 1 — `\n`은 라인 i 소유), 텍스트 끝(endOfBlock이면서
   * `\n`이 없음)이면 endOffset은 텍스트 끝 offset이다.
   *
   * 게터는 프레임 로컬 오프셋을 반환한다 — 비-스레드 문단은 contentFrom이 0이므로
   * story 절대 오프셋과 동일하다. 스레드 프레임의 story 절대 변환은 소비자
   * (TextEditCoordinateMapper, contentFrom 보유)가 수행한다.
   *
   * @example
   * const model = TextFrameEngine.create({ content: "가나다\n라마바", ... });
   * model.layoutStructure(); model.layoutText();
   * model.cursorLineRanges; // [[{startOffset: 0, endOffset: 3(\\n), ...},
   *                         //  {startOffset: 4, endOffset: 7, ...}]]
   * // 라인 0: plain 0~2(가나다) + \n(3) — endOffset 3은 \n 위치
   * // 라인 1: plain 4~6(라마바) — endOffset 7 = 텍스트 끝
   */
  public get cursorLineRanges(): CursorLineRange[][] {
    return this._cursorLineWalk().ranges;
  }

  /**
   * 라인 경계 walk의 평탄화 라인 수 — 컬럼순 누적 합계.
   * 편집 계층(`_toFlatLineIndex`/`_fromFlatLineIndex`)의 수직 이동이 소비한다.
   * @returns 전체 컬럼의 라인 수 합계. 미배치면 0.
   * @throws 없음
   */
  public get cursorLineCount(): number {
    let count = 0;
    for (const column of this._columnContents) {
      count += column.length;
    }
    return count;
  }

  /**
   * 라인 경계 walk의 단일 구현 — visibleChars/maxVisibleCursorOffset/cursorLineRanges가 공유한다.
   * 결과는 `_cursorLineWalkCache`로 캐싱된다 (columnContents가 배치 사이 불변;
   * 무효화는 `_layoutCache`와 동일 지점 — 감사 A-9).
   * @private
   */
  private _cursorLineWalk(): {
    ranges: CursorLineRange[][];
    visibleCount: number;
    maxCursorOffset: number;
    lastVisibleLineData: TextLineData | undefined;
    overflowHadNoOverflow: boolean;
    threadVisibleCount: number;
  } {
    if (this._cursorLineWalkCache !== null) {
      return this._cursorLineWalkCache;
    }
    const effectiveColumnHeightByColumn = this._columnContents.map((_, c) =>
      this._effectiveColumnHeightMm(c),
    );
    const plain = this.plainText;

    const ranges: CursorLineRange[][] = [];
    let visible = 0;
    // A-7: `_captureThreadTail` 산식과 동일한 plain 공간 visible 카운트 —
    // walk가 추가로 `\n`을 소비할 때마다 +1 (tail 오프셋은 \n 포함 plain 공간).
    let threadVisibleCount = 0;
    let lastVisibleLineData: TextLineData | undefined = undefined;
    let overflowBoundary: number | null = null;
    let offset = 0;
    // 경계 채택 가능 컬럼 — 마지막 컬럼만. 비-마지막 컬럼의 overflow 라인은
    // 콘텐츠가 다음 컬럼에서 보이는 컬럼 전환 phantom(블록 경계 placeholder,
    // cover 라인)이지 숨김 콘텐츠가 아니다. 배치(_layoutColumnsPass)는 비-마지막
    // 컬럼에 채워진 overflow 라인을 남기지 않으므로(전환 시 제거), 마지막 컬럼의
    // overflow만이 genuine 숨김 콘텐츠의 시작이다.
    const lastWalkColumnIndex = this._columnContents.length - 1;

    for (let c = 0; c < this._columnContents.length; c++) {
      const lines = this._columnContents[c] ?? [];
      const columnRanges: CursorLineRange[] = [];
      let accumulatedHeightMm = 0;
      let hasOverflowed = false;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const lineStartOffset = offset;
        const sb = line?.spaceBefore ?? 0;
        const sa = lineSpaceAfterMm(line);
        const lineHeightMm = line?.lineHeight ?? this._lineHeight;
        const effectiveColumnHeight = effectiveColumnHeightByColumn[c];
        const isOverflow: boolean = hasOverflowed
          || (effectiveColumnHeight !== Number.POSITIVE_INFINITY
            && accumulatedHeightMm + sb + lineHeightMm > effectiveColumnHeight + 1e-6);
        hasOverflowed = hasOverflowed || isOverflow;
        if (isOverflow && overflowBoundary === null && c === lastWalkColumnIndex) {
          // 경계는 오버플로 라인의 시작 offset 기준 — 마지막 컬럼의 첫 overflow
          // 라인 시작의 바로 앞 문자가 \n이면 그 \n 위치(endOfBlock phantom placement 존재),
          // 아니면 후행 공백을 건너뛴 첫 공백/마지막 가시 문자 다음 offset
          // (trailing space atEndOfChar 또는 라인 끝 phantom end placement 존재).
          // walk 오프셋은 프레임 로컬(0 = contentFrom 글자)이고 plain은 story
          // 전체이므로 판정 인덱싱은 contentFrom을 더한 절대 공간으로 읽는다
          // (결과값 overflowBoundary는 로컬 공간을 유지 — 비-스레드 문단은
          // contentFrom 0이라 항등이므로 기존 동작 byte-identical).
          if (lineStartOffset > 0 && plain[this._contentFrom + lineStartOffset - 1] === '\n') {
            overflowBoundary = lineStartOffset - 1;
          } else {
            let b = lineStartOffset;
            while (b > 0 && plain[this._contentFrom + b - 1] === ' ') b--;
            overflowBoundary = b;
          }
        }

        // plain offset은 오버플로 여부와 무관하게 전진 — 숨김 라인도 source offset 공간에 존재.
        let leadingSpaces = 0;
        if (line.parts.length > 0 && line.firstOfBlock !== true) {
          const first = line.parts[0].content;
          for (let k = 0; k < first.length && first[k] === ' '; k++) leadingSpaces++;
        }
        let lastVisibleOffset: number | null = null;
        for (let p = 0; p < line.parts.length; p++) {
          const part = line.parts[p];
          const isLast = p === line.parts.length - 1;
          const content = part.content;
          const firstCharIdx = (p === 0 && line.firstOfBlock !== true) ? leadingSpaces : 0;
          // strip 규칙: 마지막 파트의 trailing space는 렌더에서 제외 —
          // endOfBlock은 공백을 유지하므로 마지막 글자까지 가시 범위.
          const trailingStrip = (isLast && line.endOfBlock !== true)
            ? countTrailingSpaces(content)
            : 0;
          for (let k = 0; k < content.length; k++) {
            const isRendered = k >= firstCharIdx && k < content.length - trailingStrip;
            if (isRendered) {
              lastVisibleOffset = offset;
            }
            offset++;
          }
        }
        if (isOverflow) {
          // 가시 글자 수에는 오버플로 라인이 포함되지 않는다 (visibleChars 계약).
        } else {
          // 기존 visibleChars 계약: Σ 파트 content 길이. endOfBlock +1은
          // \n이 실제로 존재할 때만 — plain에 \n이 없는 마지막 블록은 제외한다
          // (없는 \n을 세면 총합이 totalChars를 초과한다).
          for (const part of line.parts) {
            visible += part.content.length;
          }
          // threadVisibleCount (A-7 — `_captureThreadTail` 산식): 파트 합계 +
          // endOfBlock마다 +1 (구 산식은 \n 존재를 조건 검사하지 않았다 —
          // "마지막 라인의 endOfText는 tail 아님" 가드가 소진 판정을 담당하므로
          // 이 근사를 byte로 보존한다).
          for (const part of line.parts) {
            threadVisibleCount += part.content.length;
          }
          if (line.endOfBlock) threadVisibleCount++;
          lastVisibleLineData = line;
        }
        // plain 인덱싱은 절대 공간 (walk 오프셋 로컬 + contentFrom).
        const consumedNewline =
          line.endOfBlock === true &&
          offset < plain.length &&
          plain[this._contentFrom + offset] === '\n';
        if (consumedNewline) {
          offset++;
        }
        accumulatedHeightMm += sb + lineHeightMm + sa;
        columnRanges.push({
          startOffset: lineStartOffset,
          // endOfBlock + 실제 \n 소비 시: offset이 \n 다음 위치이므로 -1로 \n
          // 위치를 가리킨다. endOfBlock이지만 \n이 없는 마지막 블록(텍스트 끝)은
          // offset이 그대로 텍스트 끝이므로 감산하지 않는다 — 감산하면 커서의
          // 마지막 가시 문자 뒤 offset(텍스트 끝 주차)이 이 라인의 [start, end]
          // 범위 밖으로 빠진다 (감사 A-5 — docstring 예시와의 모순 해소).
          endOffset: (line.endOfBlock === true && offset < plain.length)
            ? offset - 1
            : offset,
          firstVisible: lineStartOffset + leadingSpaces,
          lastVisible: lastVisibleOffset,
          endOfBlock: line.endOfBlock === true,
          consumedNewline,
        });
      }
      ranges.push(columnRanges);
    }

    // 오버플로 없으면 -1 (기존 계약 — 클램프 비활성 신호)
    const maxCursorOffset = overflowBoundary !== null
      ? overflowBoundary
      : -1;
    this._cursorLineWalkCache = {
      ranges,
      visibleCount: visible,
      maxCursorOffset,
      lastVisibleLineData,
      overflowHadNoOverflow: overflowBoundary === null,
      threadVisibleCount,
    };
    return this._cursorLineWalkCache;
  }

  /** 이 문단 엔진의 리소스 번들 (inkManager 포함) */
  public get resources(): EngineResources {
    return this._resources;
  }

  /** 장평 비율 */
  public get widthRatio(): number {
    return this.effectiveTextStyle.widthRatio!;
  }

  public get spaceRatio(): number {
    return this.effectiveTextStyle.spaceRatio!;
  }

  /** 워드 래핑 여부 (ParagraphStyle.wordWrap — 기본 false) */
  public get wordWrap(): boolean {
    return this.effectiveParagraphStyle.wordWrap ?? DEFAULT_WORD_WRAP;
  }

  /** 컬럼 너비 배열 (mm) */
  public get columnWidths(): number[] {
    return this._columnWidths;
  }

  /** 컬럼 정의 (number=동일 너비 N개, number[]=명시적 너비). layout() 시 _columnWidths/_gaps 재계산. */
  public get column(): number | number[] {
    return this._data.column;
  }

  public set column(value: number | number[]) {
    if (this._data.column === value) return;
    this._data = { ...this._data, column: value };
    this._applyColumnGapFromData();
    this._initLayoutMetrics();
    this._dirty = true;
  }

  /** 컬럼 간격 정의. layout() 시 _gaps 재계산. */
  public get gap(): number | number[] {
    return this._data.gap;
  }

  public set gap(value: number | number[]) {
    if (this._data.gap === value) return;
    this._data = { ...this._data, gap: value };
    this._applyColumnGapFromData();
    this._initLayoutMetrics();
    this._dirty = true;
  }

  /**
   * 단락의 단 설정(column/gap)을 좌우 반전한다.
   *
   * `horizontal`/`both` 축일 때 `column`/`gap`이 `number[]`인 경우 배열을 역순으로 만든다.
   * `number` (균등)인 경우 대칭이므로 그대로 유지한다.
   * `vertical` 축은 단락에 영향을 주지 않는다.
   *
   * @param axis - 반전 축
   */
  public flipLayout(axis: 'horizontal' | 'vertical' | 'both'): void {
    if (axis !== 'horizontal' && axis !== 'both') return;
    if (Array.isArray(this._data.column)) {
      this._data = { ...this._data, column: [...this._data.column].reverse() };
    }
    if (Array.isArray(this._data.gap)) {
      this._data = { ...this._data, gap: [...this._data.gap].reverse() };
    }
    this._applyColumnGapFromData();
    this._initLayoutMetrics();
  }

  /** 개별 setter로 인해 커밋되지 않은 변경이 있는지 여부. */
  public get dirty(): boolean {
    return this._dirty;
  }

  /** 이전 레이아웃의 전체 줄 수 */
  public get previousLineCount(): number {
    return this._previousLineCount;
  }

  /** 이전 레이아웃의 오버플로우 문자 수 */
  public get previousOverflow(): number {
    return this._previousOverflow;
  }

  /** 확대/축소 비율 (현재는 1 고정) */
  public get scale(): number {
    return 1;
  }

  /** 확대/축소 비율을 설정한다. (현재는 무효) */
  public set scale(v: number) {
    void v;
  }

  /**
   * 이 문단의 오버랩 처리 모드.
   * 'frame'이면 다른 문단이 이 프레임를 오버랩 요소로 처리한다.
   */
  public get textWrapMode(): TextFrameWrapMode {
    return this._textWrapMode;
  }

  public set textWrapMode(v: TextFrameWrapMode) {
    this._textWrapMode = v;
  }

  public get columnRule(): TextFrameColumnRule | undefined {
    return this._columnRule;
  }

  public set columnRule(v: TextFrameColumnRule | undefined) {
    const normalized = normalizeColumnRule(v);
    if (columnRulesEqual(normalized, this._columnRule)) return;
    this._columnRule = normalized;
    this._dirty = true;
  }

  /**
   * 다단(2단 이상) 텍스트 프레임의 단 사이 세로 구분선 로컬 좌표를 계산한다.
   */
  public computeColumnRuleSegments(): ColumnRuleLocalSegment[] {
    const rule = this._columnRule;
    if (!rule || rule.width <= 0 || this._columnWidths.length < 2) return [];
    const parentH = this._inheritStyle?.parentHeight ?? 0;
    const y1 = Math.max(0, rule.insetTop ?? 0);
    const y2 = Math.max(y1, parentH - Math.max(0, rule.insetBottom ?? 0));
    if (y2 <= y1) return [];
    const segments: ColumnRuleLocalSegment[] = [];
    for (let i = 0; i < this._columnWidths.length - 1; i++) {
      const x = this.columnLeftOffset(i) + (this._columnWidths[i] ?? 0) + (this._gaps[i] ?? 0) / 2;
      segments.push({
        x,
        y1,
        y2,
        width: rule.width,
        color: rule.color,
        style: rule.style ?? 'solid',
        ...(rule.tint !== undefined ? { tint: rule.tint } : {}),
        ...(rule.overprint !== undefined ? { overprint: rule.overprint } : {}),
      });
    }
    return segments;
  }

  set id(v: string | undefined) {
    this._id = v;
  }

  get id(): string | undefined {
    return this._id;
  }

  set zIndex(v: number | undefined) {
    this._zIndex = v;
  }

  get zIndex(): number | undefined {
    return this._zIndex;
  }

  /**
   * 내부 소비용: 상속값 + 주입값 + 기본값을 모두 병합한 문단 스타일.
   * 메모이제이션: _paragraphStyle/_inheritStyle 변경 시 dirty 플래그로 무효화.
   * @returns 병합된 ParagraphStyle
   */
  get effectiveParagraphStyle(): ParagraphStyle {
    if (this._effectivePsCache !== null && !this._effectivePsDirty) {
      return this._effectivePsCache;
    }
    // lineGap은 기본값 없이 병합한다 — DEFAULT_PARAGRAPH_STYLE의 배율 기본값이
    // 먼저 채워지면 fixed 계열 모드에서 mm 재해석 footgun이 생긴다. 병합 후
    // resolveLineGap(단일 소스)이 모드별 기본값(ratio 1.25 / fixed·fixed-min 6mm)을
    // 채운다. 주입/상속값이 있으면 항상 그 값을 유지한다.
    this._effectivePsCache = { ...DEFAULT_PARAGRAPH_STYLE_NO_LINE_GAP, ...this._inheritStyle, ...this._paragraphStyle };
    this._effectivePsCache = { ...this._effectivePsCache, lineGap: resolveLineGap(this._effectivePsCache) };
    this._effectivePsDirty = false;
    return this._effectivePsCache;
  }

  /**
   * 내부 소비용: 상속값 + 주입값 + 기본값을 모두 병합한 텍스트 스타일.
   *
   * 과거 데이터 호환: 주입/상속 객체에 **명시적 `undefined` 키**가 있으면
   * 스프레드가 DEFAULT 값을 덮어쓴다. 신규 필드(underline/breakline/outline
   * 및 색상)가 과거 저장 데이터에 부재할 수 있으므로, undefined 키는
   * DEFAULT 값으로 폴백되도록 정리한다.
   *
   * 메모이제이션: _textStyle/_inheritStyle 변경 시 dirty 플래그로 무효화.
   * @returns 병합된 TextStyle
   */
  get effectiveTextStyle(): TextStyle {
    if (this._effectiveTsCache !== null && !this._effectiveTsDirty) {
      return this._effectiveTsCache;
    }
    const merged = { ...DEFAULT_TEXT_STYLE, ...this._inheritStyle, ...this._textStyle };
    // undefined 키 정리 — DEFAULT 값으로 폴백되도록 한다.
    for (const key of Object.keys(merged) as (keyof TextStyle)[]) {
      if (merged[key] === undefined) {
        delete (merged as Record<string, unknown>)[key];
        const defaultValue = (DEFAULT_TEXT_STYLE as Record<string, unknown>)[key as string];
        if (defaultValue !== undefined) {
          (merged as Record<string, unknown>)[key] = defaultValue;
        }
      }
    }
    this._effectiveTsCache = merged;
    this._effectiveTsDirty = false;
    return this._effectiveTsCache;
  }

  /**
   * `_textContent`에서 소스 런 인덱스를 구축한다.
   *
   * 각 아이템(string 또는 `TextInlineData`)을 평문 오프셋 공간의 연속된 런으로
   * 펼친다. 오프셋 공간은 `\n`을 포함하며 textarea/`RunMap`과 정확히 일치한다.
   * `layoutText()`와 무관하므로 레이아웃 전에도 조회 가능하다.
   *
   * @returns 런 인덱스 (정렬됨, 비중첩, 연속)
   */
  private _buildStyleRuns(): {
    start: number;
    end: number;
    blockIndex: number;
    style: TextInlineStyle | undefined;
    rawStyle: TextInlineStyle | undefined;
    characterStyleName: string | undefined;
  }[] {
    const content = this._textContent;
    const styles = this._namedStyles;
    const paragraphs = this._paragraphs;
    const ranges: { blockIndex: number; start: number; end: number }[] = [];
    const runs: {
      start: number;
      end: number;
      blockIndex: number;
      style: TextInlineStyle | undefined;
      rawStyle: TextInlineStyle | undefined;
      characterStyleName: string | undefined;
    }[] = [];

    const items = typeof content === "string" ? (content.length === 0 ? [] : [content]) : content;
    let offset = 0;
    let blockIdx = 0;
    let blockStart = 0;
    let blockTextPatch = resolveBlockTextStylePatch(paragraphs?.[0], styles);

    for (const item of items) {
      const str = typeof item === "string" ? item : item.content;
      const charStyleName = typeof item === "string" ? undefined : item.characterStyleName;
      const rawStyle = typeof item === "string" ? undefined : item.textInlineStyle;
      if (!str.includes("\n")) {
        const effStyle = resolveRunCharacterStyle(charStyleName, rawStyle, styles, blockTextPatch);
        runs.push({
          start: offset,
          end: offset + str.length,
          blockIndex: blockIdx,
          style: effStyle,
          rawStyle,
          characterStyleName: charStyleName,
        });
        offset += str.length;
      } else {
        let segStart = 0;
        for (let i = 0; i <= str.length; i++) {
          if (i === str.length || str[i] === "\n") {
            const segEnd = i < str.length ? i + 1 : i;
            if (segEnd > segStart) {
              const len = segEnd - segStart;
              const effStyle = resolveRunCharacterStyle(charStyleName, rawStyle, styles, blockTextPatch);
              runs.push({
                start: offset,
                end: offset + len,
                blockIndex: blockIdx,
                style: effStyle,
                rawStyle,
                characterStyleName: charStyleName,
              });
              offset += len;
            }
            if (i < str.length && str[i] === "\n") {
              ranges.push({ blockIndex: blockIdx, start: blockStart, end: offset - 1 });
              blockIdx += 1;
              blockStart = offset;
              blockTextPatch = resolveBlockTextStylePatch(paragraphs?.[blockIdx], styles);
            }
            segStart = i + 1;
          }
        }
      }
    }
    ranges.push({ blockIndex: blockIdx, start: blockStart, end: offset });
    this._blockRanges = ranges;
    return runs;
  }

  private _getStyleRunEntryAt(sourceOffset: number) {
    const runs = this._styleRuns ?? (this._styleRuns = this._buildStyleRuns());
    if (runs.length === 0) return undefined;
    let lo = 0, hi = runs.length - 1, found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (runs[mid].start <= sourceOffset) { found = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    if (found >= 0 && sourceOffset < runs[found].end) return runs[found];
    const last = runs[runs.length - 1];
    if (found === runs.length - 1 && sourceOffset === last.end) return last;
    return undefined;
  }

  public getInlineStyleAt(sourceOffset: number): TextInlineStyle | undefined {
    return this._getStyleRunEntryAt(sourceOffset)?.rawStyle;
  }

  public getBlockIndexAt(sourceOffset: number): number {
    if (!this._styleRuns || !this._blockRanges) {
      this._styleRuns = this._buildStyleRuns();
    }
    const ranges = this._blockRanges!;
    if (ranges.length === 0) return 0;
    let lo = 0, hi = ranges.length - 1, found = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (ranges[mid].start <= sourceOffset) { found = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ranges[found].blockIndex;
  }

  public getBlockIndicesInRange(startOffset: number, endOffset: number): { startBlock: number; endBlock: number } {
    if (startOffset === endOffset) {
      const b = this.getBlockIndexAt(startOffset);
      return { startBlock: b, endBlock: b };
    }
    const lo = Math.min(startOffset, endOffset);
    const hi = Math.max(startOffset, endOffset);
    return {
      startBlock: this.getBlockIndexAt(lo),
      endBlock: this.getBlockIndexAt(hi - 1),
    };
  }

  public getEffectiveParagraphStyleAt(sourceOffset: number): ParagraphStyle {
    return this._getBlockParagraphStyle(this.getBlockIndexAt(sourceOffset));
  }

  public getCommonParagraphStyleInRange(startOffset: number, endOffset: number): Partial<ParagraphStyle> {
    const { startBlock, endBlock } = this.getBlockIndicesInRange(startOffset, endOffset);
    const styles: ParagraphStyle[] = [];
    for (let b = startBlock; b <= endBlock; b++) {
      styles.push(this._getBlockParagraphStyle(b));
    }
    return intersectCommonParagraphStyle(styles);
  }

  public getCommonBlockStyleNameInRange(
    startOffset: number,
    endOffset: number,
  ): { name: string | null; mixed: boolean; hasOverride: boolean } {
    const { startBlock, endBlock } = this.getBlockIndicesInRange(startOffset, endOffset);
    const getInfo = (b: number): { name: string | null; hasOverride: boolean } => {
      if (!this._paragraphs) {
        return {
          name: this._data.styleName ?? null,
          hasOverride: Object.keys(this._paragraphStyle).length > 0 || Object.keys(this._textStyle).length > 0,
        };
      }
      const blk = this._paragraphs[b];
      return {
        name: blk?.styleName ?? this._data.styleName ?? null,
        hasOverride: !isParagraphBlockStyleEmpty({
          paragraphStyle: blk?.paragraphStyle,
          textStyle: blk?.textStyle,
        }),
      };
    };
    const first = getInfo(startBlock);
    let hasOverride = first.hasOverride;
    for (let b = startBlock + 1; b <= endBlock; b++) {
      const cur = getInfo(b);
      if (cur.name !== first.name) {
        return { name: null, mixed: true, hasOverride: false };
      }
      if (cur.hasOverride) hasOverride = true;
    }
    return { name: first.name, mixed: false, hasOverride };
  }

  public getCommonCharacterStyleNameInRange(
    startOffset: number,
    endOffset: number,
  ): { name: string | null; mixed: boolean; hasOverride: boolean } {
    const lo = Math.min(startOffset, endOffset);
    const hi = Math.max(startOffset, endOffset);
    if (hi <= lo) return { name: null, mixed: false, hasOverride: false };
    const runs = this._styleRuns ?? (this._styleRuns = this._buildStyleRuns());
    let firstSeen = false;
    let firstName: string | null = null;
    let hasOverride = false;
    for (const run of runs) {
      if (run.end <= lo) continue;
      if (run.start >= hi) break;
      const name = run.characterStyleName ?? null;
      if (!firstSeen) {
        firstSeen = true;
        firstName = name;
      } else if (name !== firstName) {
        return { name: null, mixed: true, hasOverride: false };
      }
      if (run.rawStyle && Object.keys(run.rawStyle).length > 0) {
        hasOverride = true;
      }
    }
    return { name: firstName, mixed: false, hasOverride };
  }

  /**
   * 소스 오프셋의 유효(effective) 텍스트 스타일을 반환한다.
   *
   * `effectiveTextStyle`(기본값 + 상속값 + 문단 주입값 병합)에 해당 위치 런의
   * 인라인 스타일 8개 필드(`fontFamily`, `fontSize`, `fontWeight`,
   * `fontStyle`, `color`, `letterSpacing`, `widthRatio`, `spaceRatio`)를
   * 오버라이드한다. 런 스타일의 `undefined` 필드는 무시한다 (명시적
   * `undefined` 키가 기본값을 덮어쓰지 않도록 조건부 spread).
   *
   * @param sourceOffset - 평문 오프셋 (`\n` 포함)
   * @returns 해당 위치의 유효 텍스트 스타일 (모든 필드 materialized)
   *
   * @example
   * ```ts
   * // 문단 기본: fontSize 4, color 'black'. 런: { fontWeight: 700 }
   * engine.getEffectiveStyleAt(2);
   * // → { color: 'black', fontFamily: '...', fontWeight: 700, fontStyle: 'normal', fontSize: 4, ... }
   * ```
   */
  public getEffectiveStyleAt(sourceOffset: number): TextStyle {
    const inline = this._getStyleRunEntryAt(sourceOffset)?.style;
    const base = this.effectiveTextStyle;
    if (!inline) return base;
    return {
      ...base,
      ...(inline.fontFamily !== undefined && { fontFamily: inline.fontFamily }),
      ...(inline.fontSize !== undefined && { fontSize: inline.fontSize }),
      ...(inline.fontWeight !== undefined && { fontWeight: inline.fontWeight }),
      ...(inline.fontStyle !== undefined && { fontStyle: inline.fontStyle }),
      ...(inline.color !== undefined && { color: inline.color }),
      ...(inline.letterSpacing !== undefined && { letterSpacing: inline.letterSpacing }),
      ...(inline.widthRatio !== undefined && { widthRatio: inline.widthRatio }),
      ...(inline.spaceRatio !== undefined && { spaceRatio: inline.spaceRatio }),
      ...(inline.underline !== undefined && { underline: inline.underline }),
      ...(inline.breakline !== undefined && { breakline: inline.breakline }),
      ...(inline.outline !== undefined && { outline: inline.outline }),
      ...(inline.colorTint !== undefined && { colorTint: inline.colorTint }),
      ...(inline.colorOverprint !== undefined && { colorOverprint: inline.colorOverprint }),
      ...(inline.underlineColor !== undefined && { underlineColor: inline.underlineColor }),
      ...(inline.underlineColorTint !== undefined && { underlineColorTint: inline.underlineColorTint }),
      ...(inline.underlineColorOverprint !== undefined && { underlineColorOverprint: inline.underlineColorOverprint }),
      ...(inline.breaklineColor !== undefined && { breaklineColor: inline.breaklineColor }),
      ...(inline.breaklineColorTint !== undefined && { breaklineColorTint: inline.breaklineColorTint }),
      ...(inline.breaklineColorOverprint !== undefined && { breaklineColorOverprint: inline.breaklineColorOverprint }),
      ...(inline.outlineColor !== undefined && { outlineColor: inline.outlineColor }),
      ...(inline.outlineColorTint !== undefined && { outlineColorTint: inline.outlineColorTint }),
      ...(inline.outlineColorOverprint !== undefined && { outlineColorOverprint: inline.outlineColorOverprint }),
    };
  }

  /**
   * 범위 내 모든 위치의 유효 스타일이 일치하는 필드만 반환한다.
   *
   * 인라인 오버라이드 가능 필드(`color`, `fontFamily`, `fontWeight`,
   * `fontStyle`, `fontSize`, `letterSpacing`, `widthRatio`, `spaceRatio`)는
   * 범위 내 런들을 순회하며 공통값만 유지한다. 문단 전용 필드(`ParagraphStyle` 소속)는
   * 이 TextStyle 반환에 포함하지 않는다 — `effectiveParagraphStyle`을 직접 조회한다.
   *
   * 런 단위로 비교하므로 O(범위 내 런 수)이다 — 문자 수에 비례하지 않는다.
   *
   * @param startOffset - 범위 시작 오프셋 (포함)
   * @param endOffset - 범위 끝 오프셋 (미포함)
   * @returns 공통 필드만 포함된 텍스트 스타일. 빈 범위면 전체 effective 스타일
   *
   * @example
   * ```ts
   * // "ab굵게cd"에서 [2, 6) 선택 (bold run + plain run 걸침)
   * engine.getCommonStyleInRange(2, 6);
   * // → { letterSpacing, widthRatio, spaceRatio, fontSize: 4, ... }
   * //    fontWeight는 bold(700) vs plain(400) 상이 → 제외
   * ```
   */
  public getCommonStyleInRange(startOffset: number, endOffset: number): TextStyle {
    const base = this.effectiveTextStyle;
    if (endOffset <= startOffset) return { ...base };

    const INLINE_FIELDS = TEXT_INLINE_STYLE_FIELDS;
    const runs = this._styleRuns ?? (this._styleRuns = this._buildStyleRuns());

    let first = true;
    const common: Partial<Record<string, string | number | boolean>> = {};

    for (const run of runs) {
      if (run.end <= startOffset) continue;
      if (run.start >= endOffset) break;

      const eff = this.getEffectiveStyleAt(Math.max(run.start, startOffset));
      for (const field of INLINE_FIELDS) {
        const val = eff[field];
        if (first) {
          if (val !== undefined) common[field] = val;
        } else if (common[field] !== val) {
          delete common[field];
        }
      }
      first = false;
    }

    if (first) return { ...base };

    return common as TextStyle;
  }

  get extractData(): TextFrameData {
    if (this._dirty) throw createDirtyError('TextFrameEngine');
    const paragraphStyle: Record<string, unknown> = {};
    for (const key of Object.keys(this._paragraphStyle)) {
      if (this._paragraphStyle[key as keyof ParagraphStyle] !== undefined) {
        paragraphStyle[key] = this._paragraphStyle[key as keyof ParagraphStyle];
      }
    }
    const textStyle: Record<string, unknown> = {};
    for (const key of Object.keys(this._textStyle)) {
      if (this._textStyle[key as keyof TextStyle] !== undefined) {
        textStyle[key] = this._textStyle[key as keyof TextStyle];
      }
    }
    const rawContent = this._rawTextContent;
    const content = canonicalizeVariableRuns(rawContent);
    const isThreadtextFrame = this._isThreadtextFrame && this._contentFrom > 0;
    const normalizedParagraphs = normalizeParagraphBlocks(this._paragraphs);
    return {
      type: 'text-frame',
      id: this._id,
      ...(this._data.styleName !== undefined && { styleName: this._data.styleName }),
      content: isThreadtextFrame ? undefined : content,
      ...(normalizedParagraphs !== undefined && !isThreadtextFrame && { paragraphs: normalizedParagraphs }),
      column: this._columnWidths,
      gap: this._gaps,
      ...(this._columnRule !== undefined && { columnRule: this._columnRule }),
      paragraphStyle: Object.keys(paragraphStyle).length > 0 ? paragraphStyle as ParagraphStyle : undefined,
      textStyle: Object.keys(textStyle).length > 0 ? textStyle as TextStyle : undefined,
      textWrapMode: this._textWrapMode ?? 'bounding-box',
      zIndex: this._zIndex ?? 0,
    };
  }

  /**
   * 이 문단의 printPostData를 생성한다.
   * columnContents를 순회하여 글자별 위치·폰트·색상을 픽셀 좌표로 변환한다.
   * DOM 의존성 없이 엔진 데이터만으로 생성한다.
   */
  get printPostData(): PrintPostData[] {
    if (this._dirty) throw createDirtyError('TextFrameEngine');
    const cr = this._resources.colorRegistry;
    const fl = this._resources.fontLoader;
    const parentAbsRect = this._data.parentAbsRect;
    return buildTextFramePrintPostData(
      this, cr, fl,
      this.extractData,
      parentAbsRect.absLeft, parentAbsRect.absTop,
      this._inheritStyle?.parentWidth ?? 0,
      this._inheritStyle?.parentHeight ?? 0,
    );
  }
}
