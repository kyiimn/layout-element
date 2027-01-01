import type { AtomicInlineTokenFields, NamedStyleDefinition, ParagraphBlockStyle, TextInlineStyle, TextInlineData, TextStyle, TextVariableKind } from "@/types";
import { hasAtomicTokenFields, hasLongDocTokenFields } from "@/types";
import { INLINE_MARKER_SENTINEL } from "@/constants";
import { mergeCoupledTextColorLayer } from "@/engine/text-color-inheritance";
import {
  cleanParagraphBlockStyle,
  normalizeParagraphBlocks,
  resolveBlockBaseTextStyle,
  resolveRunBaseTextStyle,
  shouldClearParagraphFieldOverride,
} from "@/engine/style-resolver";

/**
 * 평문 텍스트와 인라인 스타일 런(run)의 매핑.
 */
export type RunEntry = {
  /** 런 시작 오프셋 (평문 기준, 포함) */
  start: number;
  /** 런 종료 오프셋 (평문 기준, 미포함) */
  end: number;
  /** 이 런에 적용되는 인라인 스타일. undefined면 문단/문자 기본 스타일 */
  style: TextInlineStyle | undefined;
  /** 이 런이 참조하는 문자 스타일 이름 (`type === 'character'`). omit-when-undefined */
  characterStyleName?: string;
  /** 동적 변수 토큰 종류. 지정된 런은 인접 런과 절대 병합하지 않으며 원자 토큰으로 동작한다. */
  variable?: TextVariableKind;
  /** 데이터 병합 필드명 (`variable === 'dataField'`일 때). omit-when-undefined */
  dataFieldName?: string;
  /** 각주 참조 토큰 ID (`DocumentData.footnotes[].id`). omit-when-undefined */
  footnoteId?: string;
  /** 미주 참조 토큰 ID (`DocumentData.endnotes[].id`). omit-when-undefined */
  endnoteId?: string;
  /** 상호 참조 필드 ID (`DocumentData.crossReferences[].id`). omit-when-undefined */
  crossReferenceId?: string;
  /** 색인 마커 ID 목록 (`DocumentData.indexMarkers[].id`). omit-when-empty */
  indexMarkerIds?: string[];
  /** 텍스트 앵커 ID (`DocumentData.textAnchors[].id`). omit-when-undefined */
  textAnchorId?: string;
};

export type RunMap = RunEntry[];

type AtomicTokenFields = AtomicInlineTokenFields;

/**
 * 런 또는 인라인 아이템이 긴 문서 토큰(각주·미주·상호 참조·색인 마커·텍스트 앵커)인지 판정한다.
 * 동적 변수(`variable`)는 포함하지 않는다 — 판정 단일 소스 (플랜 WU-0.2).
 */
export function isLongDocTokenRun(entry: AtomicTokenFields | undefined): boolean {
  return hasLongDocTokenFields(entry);
}

/**
 * 런 또는 인라인 아이템이 인접 런과 병합할 수 없는 원자 토큰인지 판정한다.
 */
export function isAtomicTokenRun(entry: AtomicTokenFields | undefined): boolean {
  return hasAtomicTokenFields(entry);
}

/**
 * 평문 오프셋이 원자 토큰 런 내부(`start < offset < end`)인지 판정한다.
 *
 * @param runMap - 평문 오프셋 기준 런 목록
 * @param offset - 판정할 평문 오프셋
 * @returns 원자 토큰 내부면 `true`
 */
export function isOffsetInsideAtomicToken(runMap: readonly RunEntry[], offset: number): boolean {
  return runMap.some((e) => isAtomicTokenRun(e) && offset > e.start && offset < e.end);
}

/**
 * 원자 토큰 런 내부의 평문 오프셋을 경계 밖으로 스냅한다.
 *
 * `bias === 'left'` → 토큰 시작, `'right'` → 토큰 끝, `'nearest'` → 가까운 쪽 경계.
 * 원자 토큰 내부가 아니면 `offset`을 그대로 반환한다.
 *
 * @param runMap - 평문 오프셋 기준 런 목록
 * @param offset - 스냅할 평문 오프셋
 * @param bias - 스냅 방향 (`nearest` | `left` | `right`)
 * @returns 스냅된 평문 오프셋
 */
export function snapOffsetOutsideAtomicToken(
  runMap: readonly RunEntry[],
  offset: number,
  bias: 'nearest' | 'left' | 'right' = 'nearest',
): number {
  const entry = runMap.find((e) => isAtomicTokenRun(e) && offset > e.start && offset < e.end);
  if (!entry) return offset;
  if (bias === 'left') return entry.start;
  if (bias === 'right') return entry.end;
  return offset - entry.start <= entry.end - offset ? entry.start : entry.end;
}

/**
 * 선택 범위 `[start, end)`가 원자 토큰 내부에서 시작하거나 끝나면 토큰 전체로 확장한다.
 *
 * 드래그 선택이 원자 토큰을 반쪽만 선택하는 것을 방지한다. 시작점은 토큰 `start`,
 * 끝점은 토큰 `end`로 확장하며, 경계에 정확히 놓인 지점은 확장하지 않는다.
 *
 * @param runMap - 평문 오프셋 기준 런 목록
 * @param start - 선택 시작 평문 오프셋 (포함)
 * @param end - 선택 끝 평문 오프셋 (미포함)
 * @returns 확장된 `{ start, end }`
 */
export function expandRangeOutsideAtomicTokens(
  runMap: readonly RunEntry[],
  start: number,
  end: number,
): { start: number; end: number } {
  let s = Math.min(start, end);
  let e = Math.max(start, end);
  for (const entry of runMap) {
    if (!isAtomicTokenRun(entry)) continue;
    if (s > entry.start && s < entry.end) s = entry.start;
    if (e > entry.start && e < entry.end) e = entry.end;
  }
  return { start: s, end: e };
}

const pickAtomicTokenFields = (entry: AtomicTokenFields): AtomicTokenFields => {
  return {
    ...(entry.variable !== undefined && { variable: entry.variable }),
    ...(entry.dataFieldName !== undefined && { dataFieldName: entry.dataFieldName }),
    ...(entry.footnoteId !== undefined && { footnoteId: entry.footnoteId }),
    ...(entry.endnoteId !== undefined && { endnoteId: entry.endnoteId }),
    ...(entry.crossReferenceId !== undefined && { crossReferenceId: entry.crossReferenceId }),
    ...(entry.indexMarkerIds !== undefined && entry.indexMarkerIds.length > 0 && {
      indexMarkerIds: [...entry.indexMarkerIds],
    }),
    ...(entry.textAnchorId !== undefined && { textAnchorId: entry.textAnchorId }),
  };
}

export function plainToInline(text: string, runMap: RunMap): (string | TextInlineData)[] {
  if (runMap.length === 0) {
    return [text];
  }

  const result: (string | TextInlineData)[] = [];
  let cursor = 0;

  for (const entry of runMap) {
    if (entry.start > cursor) {
      result.push(text.slice(cursor, entry.start));
      cursor = entry.start;
    }
    if (entry.end > cursor) {
      const content = text.slice(cursor, entry.end);
      if (content.length > 0) {
        if (
          entry.style === undefined &&
          entry.characterStyleName === undefined &&
          !isAtomicTokenRun(entry)
        ) {
          result.push(content);
        } else {
          result.push({
            content,
            ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
            ...(entry.style !== undefined && { textInlineStyle: entry.style }),
            ...pickAtomicTokenFields(entry),
          });
        }
      }
      cursor = entry.end;
    }
  }

  if (cursor < text.length) {
    result.push(text.slice(cursor));
  }

  return result;
}

export function inlineToPlain(content: string | (string | TextInlineData)[]): { text: string; runMap: RunMap } {
  if (typeof content === "string") {
    return { text: content, runMap: [{ start: 0, end: content.length, style: undefined }] };
  }

  let text = "";
  const runMap: RunMap = [];
  for (const item of content) {
    const len = itemLength(item);
    const charName = itemCharacterStyleName(item);
    const atomic = typeof item === "string" ? {} : pickAtomicTokenFields(item);
    runMap.push({
      start: text.length,
      end: text.length + len,
      style: itemStyle(item),
      ...(charName !== undefined && { characterStyleName: charName }),
      ...atomic,
    });
    text += typeof item === "string" ? item : item.content;
  }
  return { text, runMap: mergeAdjacentSameStyle(runMap) };
}

export function runMapFromContent(content: string | (string | TextInlineData)[]): RunMap {
  if (typeof content === "string") {
    return content.length === 0 ? [] : [{ start: 0, end: content.length, style: undefined }];
  }

  let offset = 0;
  const runMap: RunMap = [];
  for (const item of content) {
    const len = itemLength(item);
    const charName = itemCharacterStyleName(item);
    const atomic = typeof item === "string" ? {} : pickAtomicTokenFields(item);
    runMap.push({
      start: offset,
      end: offset + len,
      style: itemStyle(item),
      ...(charName !== undefined && { characterStyleName: charName }),
      ...atomic,
    });
    offset += len;
  }
  return mergeAdjacentSameStyle(runMap);
}

/**
 * 주어진 오프셋이 속한 런의 스타일을 반환한다.
 *
 * @param runMap - 런 맵
 * @param offset - 평문 오프셋
 * @returns 해당 오프셋의 인라인 스타일. `undefined`면 문단 기본 스타일
 */
export function getStyleAtOffset(runMap: RunMap, offset: number): TextInlineStyle | undefined {
  for (const entry of runMap) {
    if (offset >= entry.start && offset < entry.end) {
      return entry.style;
    }
  }
  const last = runMap[runMap.length - 1];
  if (last && offset === last.end) {
    return last.style;
  }
  return undefined;
}

/**
 * 런 맵의 특정 범위에 인라인 스타일을 적용한다.
 *
 * 범위가 기존 런 경계를 가로지르면 해당 런을 분할하고, 범위 내의 런들에
 * 새 스타일을 오버라이드한다. 적용 후 인접한 같은 스타일 런은 병합하여
 * 런 맵을 최소화한다.
 *
 * @param runMap - 원본 런 맵 (변경하지 않음)
 * @param start - 스타일 적용 시작 오프셋 (포함)
 * @param end - 스타일 적용 종료 오프셋 (미포함)
 * @param style - 적용할 인라인 스타일. 기존 스타일 위에 오버라이드된다
 * @returns 새로운 런 맵
 * @example
 * ```ts
 * applyStyleToRange(runMap, 5, 10, { fontWeight: 700 })
 * // → offset 5~9의 텍스트가 굵게 표시되도록 런 맵 갱신
 * ```
 */
export function applyStyleToRange(
  runMap: RunMap,
  start: number,
  end: number,
  style: Partial<TextInlineStyle>,
): RunMap {
  if (start >= end) return runMap;

  const result: RunMap = [];

  for (const entry of runMap) {
    if (entry.end <= start || entry.start >= end) {
      result.push(entry);
      continue;
    }

    if (entry.start < start) {
      result.push({
        start: entry.start,
        end: start,
        style: entry.style,
        ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
        ...pickAtomicTokenFields(entry),
      });
    }

    const segStart = Math.max(entry.start, start);
    const segEnd = Math.min(entry.end, end);
    const mergedStyle = entry.style
      ? (mergeCoupledTextColorLayer(entry.style, style) as TextInlineStyle)
      : ({ ...style } as TextInlineStyle | undefined);
    result.push({
      start: segStart,
      end: segEnd,
      style: mergedStyle && Object.keys(mergedStyle).length > 0 ? mergedStyle : undefined,
      ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
      ...pickAtomicTokenFields(entry),
    });

    if (entry.end > end) {
      result.push({
        start: end,
        end: entry.end,
        style: entry.style,
        ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
        ...pickAtomicTokenFields(entry),
      });
    }
  }

  return mergeAdjacentSameStyle(result);
}

/**
 * per-run 상대 증감이 가능한 `TextInlineStyle` 수치 필드.
 * 텍스트 스타일 단축키(크기/자간/장평/공백비율 조절)가 사용한다.
 */
export type NumericInlineMetricField = "fontSize" | "letterSpacing" | "widthRatio" | "spaceRatio";

export function adjustStyleInRange(
  runMap: RunMap,
  start: number,
  end: number,
  paragraphTextStyle: TextStyle,
  field: NumericInlineMetricField,
  adjust: (current: number | undefined) => number,
  getBaseStyleForEntry?: (entry: RunEntry) => TextStyle,
): RunMap {
  if (start >= end) return runMap;

  const result: RunMap = [];

  for (const entry of runMap) {
    if (entry.end <= start || entry.start >= end) {
      result.push(entry);
      continue;
    }

    if (entry.start < start) {
      result.push({
        start: entry.start,
        end: start,
        style: entry.style,
        ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
        ...pickAtomicTokenFields(entry),
      });
    }

    const segStart = Math.max(entry.start, start);
    const segEnd = Math.min(entry.end, end);
    const baseStyle = getBaseStyleForEntry ? getBaseStyleForEntry(entry) : paragraphTextStyle;
    const current = entry.style?.[field] ?? baseStyle[field];
    const patch: Partial<TextInlineStyle> = { [field]: adjust(current) };
    const mergedStyle = entry.style
      ? { ...entry.style, ...patch }
      : { ...patch } as TextInlineStyle | undefined;
    result.push({
      start: segStart,
      end: segEnd,
      style: mergedStyle && Object.keys(mergedStyle).length > 0 ? mergedStyle : undefined,
      ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
      ...pickAtomicTokenFields(entry),
    });

    if (entry.end > end) {
      result.push({
        start: end,
        end: entry.end,
        style: entry.style,
        ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
        ...pickAtomicTokenFields(entry),
      });
    }
  }

  return mergeAdjacentSameStyle(result);
}

export function mergeAdjacentSameStyle(runMap: RunMap): RunMap {
  if (runMap.length === 0) return [];

  const result: RunMap = [];
  for (const entry of runMap) {
    if (entry.start >= entry.end) continue;
    const prev = result[result.length - 1];
    if (
      prev &&
      prev.end === entry.start &&
      !isAtomicTokenRun(prev) &&
      !isAtomicTokenRun(entry) &&
      inlineStyleEqual(prev.style, entry.style) &&
      prev.characterStyleName === entry.characterStyleName
    ) {
      prev.end = entry.end;
    } else {
      result.push({ ...entry });
    }
  }
  return result;
}

const inlineStyleEqual = (a: TextInlineStyle | undefined, b: TextInlineStyle | undefined): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.fontFamily === b.fontFamily &&
    a.fontSize === b.fontSize &&
    a.fontWeight === b.fontWeight &&
    a.fontStyle === b.fontStyle &&
    a.color === b.color &&
    a.colorTint === b.colorTint &&
    a.colorOverprint === b.colorOverprint &&
    a.letterSpacing === b.letterSpacing &&
    a.widthRatio === b.widthRatio &&
    a.spaceRatio === b.spaceRatio &&
    a.underline === b.underline &&
    a.breakline === b.breakline &&
    a.outline === b.outline &&
    a.underlineColor === b.underlineColor &&
    a.underlineColorTint === b.underlineColorTint &&
    a.underlineColorOverprint === b.underlineColorOverprint &&
    a.breaklineColor === b.breaklineColor &&
    a.breaklineColorTint === b.breaklineColorTint &&
    a.breaklineColorOverprint === b.breaklineColorOverprint &&
    a.outlineColor === b.outlineColor &&
    a.outlineColorTint === b.outlineColorTint &&
    a.outlineColorOverprint === b.outlineColorOverprint
  );
};

/**
 * 런 맵을 문단 기본 스타일 기준으로 정규화한다.
 *
 * 1. 문단 유효 텍스트 스타일과 **정의된 필드가 모두 동일한** 런은 해제한다
 *    (`style: undefined`로 복귀) — 문단과 차이가 없는 런은 인라인 구조를
 *    유지할 의미가 없다.
 * 2. 인접한 동일 스타일 런을 병합한다 (`mergeAdjacentSameStyle`과 동일 규칙).
 *
 * 텍스트 길이를 변경하지 않으므로 모든 오프셋은 불변이다.
 *
 * @param runMap - 원본 런 맵
 * @param paragraphTextStyle - 문단의 유효 텍스트 스타일 (`TextFrameEngine.effectiveTextStyle`)
 * @returns 정규화된 새 런 맵
 */
export function normalizeRunMap(
  runMap: RunMap,
  paragraphTextStyle: TextStyle,
  getRunBaseStyle?: (entry: RunEntry) => TextStyle,
): RunMap {
  const result: RunMap = [];
  for (const entry of runMap) {
    if (entry.start >= entry.end) continue;

    let style: TextInlineStyle | undefined = entry.style;
    const baseStyle = getRunBaseStyle ? getRunBaseStyle(entry) : paragraphTextStyle;
    if (entry.characterStyleName === undefined && style && inlineStyleMatchesTextFrame(style, baseStyle)) {
      style = undefined;
    }

    const prev = result[result.length - 1];
    if (
      prev &&
      prev.end === entry.start &&
      !isAtomicTokenRun(prev) &&
      !isAtomicTokenRun(entry) &&
      inlineStyleEqual(prev.style, style) &&
      prev.characterStyleName === entry.characterStyleName
    ) {
      prev.end = entry.end;
    } else {
      result.push({
        start: entry.start,
        end: entry.end,
        style,
        ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
        ...pickAtomicTokenFields(entry),
      });
    }
  }
  return result;
}

/**
 * 런의 인라인 스타일이 문단 유효 텍스트 스타일과 동일한지 판정한다.
 *
 * 런에 정의된 모든 필드가 문단 기본과 같으면 `true`. 런에 정의되지 않은
 * 필드(undefined)는 문단 기본을 따르는 것이므로 비교에서 제외한다.
 */
const inlineStyleMatchesTextFrame = (
  style: TextInlineStyle,
  paragraphTextStyle: TextStyle,
): boolean => {
  if (style.fontFamily !== undefined && style.fontFamily !== paragraphTextStyle.fontFamily) return false;
  if (style.fontSize !== undefined && style.fontSize !== paragraphTextStyle.fontSize) return false;
  if (style.fontWeight !== undefined && style.fontWeight !== paragraphTextStyle.fontWeight) return false;
  if (style.fontStyle !== undefined && style.fontStyle !== paragraphTextStyle.fontStyle) return false;
  if (style.color !== undefined && style.color !== paragraphTextStyle.color) return false;
  if (style.colorTint !== undefined && style.colorTint !== paragraphTextStyle.colorTint) return false;
  if (style.colorOverprint !== undefined && style.colorOverprint !== paragraphTextStyle.colorOverprint) return false;
  if (style.letterSpacing !== undefined && style.letterSpacing !== paragraphTextStyle.letterSpacing) return false;
  if (style.widthRatio !== undefined && style.widthRatio !== paragraphTextStyle.widthRatio) return false;
  if (style.spaceRatio !== undefined && style.spaceRatio !== paragraphTextStyle.spaceRatio) return false;
  if (style.underline !== undefined && style.underline !== paragraphTextStyle.underline) return false;
  if (style.breakline !== undefined && style.breakline !== paragraphTextStyle.breakline) return false;
  if (style.outline !== undefined && style.outline !== paragraphTextStyle.outline) return false;
  if (style.underlineColor !== undefined && style.underlineColor !== paragraphTextStyle.underlineColor) return false;
  if (style.underlineColorTint !== undefined && style.underlineColorTint !== paragraphTextStyle.underlineColorTint) return false;
  if (style.underlineColorOverprint !== undefined && style.underlineColorOverprint !== paragraphTextStyle.underlineColorOverprint) return false;
  if (style.breaklineColor !== undefined && style.breaklineColor !== paragraphTextStyle.breaklineColor) return false;
  if (style.breaklineColorTint !== undefined && style.breaklineColorTint !== paragraphTextStyle.breaklineColorTint) return false;
  if (style.breaklineColorOverprint !== undefined && style.breaklineColorOverprint !== paragraphTextStyle.breaklineColorOverprint) return false;
  if (style.outlineColor !== undefined && style.outlineColor !== paragraphTextStyle.outlineColor) return false;
  if (style.outlineColorTint !== undefined && style.outlineColorTint !== paragraphTextStyle.outlineColorTint) return false;
  if (style.outlineColorOverprint !== undefined && style.outlineColorOverprint !== paragraphTextStyle.outlineColorOverprint) return false;
  return true;
};

/**
 * patch를 상속 스타일 기준으로 해석한다 — 상속 회귀(inherit revert) 규칙.
 *
 * 1. patch 필드 값이 **undefined** → "해당 필드의 오버라이드 제거" 의미로 해석해
 *    제거 목록에 넣는다.
 * 2. patch 필드 값이 inheritStyle의 같은 필드와 **동일** → 명시적 오버라이드가
 *    기본에 불과하므로 제거 목록에 넣는다 (기본을 따르는 중복 방지).
 * 3. 나머지 필드는 일반 주입값으로 유지한다.
 *
 * @param patch - 적용할 부분 스타일. `undefined` 값은 오버라이드 제거 의미
 * @param inheritStyle - 대상 textFrame의 상속 스타일 (null 필드 허용)
 * @returns 정리된 patch. 이 값들을 그대로 주입하면 상속 회귀가 반영된다
 */
export function resolvePatchAgainstInherit<T extends Record<string, unknown>>(
  patch: T,
  inheritStyle: Record<string, unknown> | undefined,
): T {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(patch)) {
    const value = patch[key];
    if (shouldClearParagraphFieldOverride(key, value, inheritStyle?.[key])) continue;
    result[key] = value;
  }
  return result as T;
}

/**
 * 런 맵에서 지정 필드의 오버라이드를 제거한다 (상속 회귀).
 *
 * 모든 런의 `style`에서 `fields`에 해당하는 키를 delete한다. 제거 후 빈 스타일이
 * 된 런은 `style: undefined`로 정리되고, 인접 동일 런은 병합된다.
 * 텍스트 길이를 변경하지 않으므로 오프셋은 불변이다.
 *
 * @param runMap - 원본 런 맵
 * @param fields - 제거할 필드명 배열
 * @returns 정리된 새 런 맵
 */
export function stripRunFields(runMap: RunMap, fields: readonly string[]): RunMap {
  const result: RunMap = [];
  for (const entry of runMap) {
    if (!entry.style) {
      result.push({ ...entry });
      continue;
    }
    const style = { ...entry.style };
    for (const field of fields) {
      delete style[field as keyof TextInlineStyle];
    }
    const cleanedStyle = Object.keys(style).length > 0 ? style : undefined;
    const prev = result[result.length - 1];
    if (
      prev &&
      prev.end === entry.start &&
      !isAtomicTokenRun(prev) &&
      !isAtomicTokenRun(entry) &&
      inlineStyleEqual(prev.style, cleanedStyle) &&
      prev.characterStyleName === entry.characterStyleName
    ) {
      prev.end = entry.end;
    } else {
      result.push({
        start: entry.start,
        end: entry.end,
        style: cleanedStyle,
        ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
        ...pickAtomicTokenFields(entry),
      });
    }
  }
  return result;
}

/**
 * 런 맵의 지정 범위에서만 필드 오버라이드를 제거한다.
 *
 * 선택 범위 토글 오프가 문단 전체의 같은 필드를 지우지 않도록, 범위 밖 런은
 * 원본 스타일을 유지한 채 범위 경계에서 런을 분할한다. 제거 후 빈 스타일이 된
 * 런은 `style: undefined`로 정리되고 인접 동일 런은 병합된다. 텍스트 길이는
 * 변하지 않으므로 오프셋도 불변이다.
 *
 * @param runMap - 원본 런 맵
 * @param start - 제거 시작 오프셋 (포함, plain 기준)
 * @param end - 제거 끝 오프셋 (배타, plain 기준)
 * @param field - 제거할 인라인 스타일 필드
 * @returns 정리된 새 런 맵
 * @throws 없음 — 범위가 비었거나 역전이면 입력을 그대로 반환한다
 * @example
 * // "abc" 전체가 bold인 문단에서 [1, 2)만 bold 해제
 * removeStyleFieldInRange(runMap, 1, 2, 'fontWeight');
 * // → [{0,1,bold}, {1,2,undefined}, {2,3,bold}]
 */
export function removeStyleFieldInRange(
  runMap: RunMap,
  start: number,
  end: number,
  field: keyof TextInlineStyle,
): RunMap {
  if (start >= end) return runMap;

  const result: RunMap = [];
  for (const entry of runMap) {
    if (entry.end <= start || entry.start >= end) {
      result.push(entry);
      continue;
    }

    const cutStart = Math.max(entry.start, start);
    const cutEnd = Math.min(entry.end, end);

    if (entry.start < cutStart) {
      result.push({
        start: entry.start,
        end: cutStart,
        style: entry.style,
        ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
        ...pickAtomicTokenFields(entry),
      });
    }

    let cleanedStyle: TextInlineStyle | undefined;
    if (entry.style) {
      const next: TextInlineStyle = { ...entry.style };
      delete next[field];
      cleanedStyle = Object.keys(next).length > 0 ? next : undefined;
    }

    const prev = result[result.length - 1];
    if (
      prev &&
      prev.end === cutStart &&
      !isAtomicTokenRun(prev) &&
      !isAtomicTokenRun(entry) &&
      inlineStyleEqual(prev.style, cleanedStyle) &&
      prev.characterStyleName === entry.characterStyleName
    ) {
      prev.end = cutEnd;
    } else {
      result.push({
        start: cutStart,
        end: cutEnd,
        style: cleanedStyle,
        ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
        ...pickAtomicTokenFields(entry),
      });
    }

    if (cutEnd < entry.end) {
      result.push({
        start: cutEnd,
        end: entry.end,
        style: entry.style,
        ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
        ...pickAtomicTokenFields(entry),
      });
    }
  }

  const merged: RunMap = [];
  for (const entry of result) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.end === entry.start &&
      !isAtomicTokenRun(prev) &&
      !isAtomicTokenRun(entry) &&
      inlineStyleEqual(prev.style, entry.style) &&
      prev.characterStyleName === entry.characterStyleName
    ) {
      prev.end = entry.end;
    } else {
      merged.push({ ...entry });
    }
  }
  return merged;
}

/**
 * 인라인 콘텐츠 배열의 지정 위치에 텍스트를 제자리 삽입한다.
 *
 * 편집 델타 경로가 `plainToInline()` 전체 재구축(문단 전체 O(N) 런 배열 신규 생성)
 * 대신 사용한다. 아이템 단위 슬라이스 스플라이스이므로 비용은 문단 길이가 아닌
 * **변경 런 수에 비례**한다. 삽입된 텍스트의 스타일은 `insertStyle`로 결정된다:
 * - `undefined`(미지정): 삽입점 직전 런의 스타일을 이어받는다 (타이핑 연속성).
 *   경계 분할이 필요하면 런을 분할한다.
 * - 지정됨: 해당 스타일의 런을 삽입하고 인접 동일 스타일 런을 병합한다.
 *
 * @param content - 원본 인라인 콘텐츠 (변경하지 않음)
 * @param at - 삽입 위치 (평문 오프셋. `\n` 포함 평문 기준)
 * @param text - 삽입할 텍스트. `\n`을 포함할 수 있다 (엔진 `_parseContents`가 라인 분할)
 * @param insertStyle - 삽입 텍스트에 적용할 인라인 스타일. `undefined`면 직전 런 스타일 이어받기
 * @returns 삽입 반영된 새 콘텐츠 배열. 원본은 불변
 * @throws 삽입 위치가 평문 길이를 벗어나면 Error
 * @example
 * ```ts
 * const content = ["ab", { content: "굵게", textInlineStyle: { fontWeight: 700 } }, "cd"];
 * insertTextIntoInline(content, 2, "XY");
 * // → ["abXY", { content: "굵게", textInlineStyle: { fontWeight: 700 } }, "cd"]
 * ```
 */
export function insertTextIntoInline(
  content: string | (string | TextInlineData)[],
  at: number,
  text: string,
  insertStyle?: TextInlineStyle,
): (string | TextInlineData)[] {
  if (text.length === 0) return cloneInlineContent(content);
  if (at < 0) throw new Error(`insertTextIntoInline: at(${at}) is negative`);
  const items = typeof content === "string" ? [content] : content;
  return spliceTextIntoRuns(items, at, 0, text, insertStyle);
}

/**
 * 인라인 콘텐츠의 평문에서 지정 범위를 제자리 삭제한다.
 *
 * 편집 델타 경로가 `plainToInline()` 전체 재구축 대신 사용한다. 삭제 후
 * 경계가 맞닿은 동일 스타일 런은 병합한다.
 *
 * @param content - 원본 인라인 콘텐츠 (변경하지 않음)
 * @param start - 삭제 시작 위치 (평문 오프셋, 포함)
 * @param deleteCount - 삭제할 문자 수. `\n`을 포함할 수 있다 (줄 병합)
 * @returns 삭제 반영된 새 콘텐츠 배열. 원본은 불변
 * @throws `start + deleteCount`가 평문 길이를 벗어나면 Error
 * @example
 * ```ts
 * const content = ["ab", { content: "굵게", textInlineStyle: { fontWeight: 700 } }, "cd"];
 * deleteTextFromInline(content, 2, 2);
 * // → ["abcd"] — 굵게 런 삭제 후 인접 일반 런과 병합
 * ```
 */
export function deleteTextFromInline(
  content: string | (string | TextInlineData)[],
  start: number,
  deleteCount: number,
): (string | TextInlineData)[] {
  if (deleteCount <= 0) return cloneInlineContent(content);
  if (start < 0) throw new Error(`deleteTextFromInline: start(${start}) is negative`);
  const items = typeof content === "string" ? [content] : content;
  return spliceTextIntoRuns(items, start, deleteCount, undefined, undefined);
}

/**
 * 인라인 콘텐츠에 (삭제 → 삽입) 스플라이스를 한 패스에 적용한다.
 *
 * `insertTextIntoInline`/`deleteTextFromInline`의 공통 코어. 스타일이 다른 런
 * 경계에 삽입하면 런을 분할하고, 인접 동일 스타일 런은 병합한다. 문자열 아이템은
 * `style: undefined` 런으로 취급한다. 평문 전체를 재조립하지 않고 아이템 단위로
 * 슬라이스하므로 문단 길이가 아닌 변경 런 수에 비례한다.
 *
 * @param items - 인라인 콘텐츠 아이템 배열 (변경하지 않음)
 * @param at - 편집 시작 위치 (평문 오프셋. `\n` 포함 평문 기준)
 * @param deleteCount - 삭제할 문자 수 (0 이상)
 * @param insertText - 삽입할 텍스트. `\n` 포함 가능. `undefined`면 삭제 전용
 * @param insertStyle - 삽입 텍스트에 적용할 스타일. `undefined`면 삽입점 직전
 *   런의 스타일을 이어받는다 (커서 앞 글자와 동일 스타일 연속성)
 * @returns 편집 반영된 새 콘텐츠 배열
 * @throws `at`/`deleteCount`가 평문 범위를 벗어나면 Error
 */
const spliceTextIntoRuns = (
  items: readonly (string | TextInlineData)[],
  at: number,
  deleteCount: number,
  insertText: string | undefined,
  insertStyle: TextInlineStyle | undefined,
): (string | TextInlineData)[] => {
  let remaining = at;
  let index = 0;
  while (index < items.length) {
    const len = itemLength(items[index]);
    if (remaining < len) break;
    remaining -= len;
    index++;
  }
  if (index >= items.length && remaining > 0) {
    throw new Error(`spliceTextIntoRuns: at(${at}) exceeds plain length`);
  }

  const result: (string | TextInlineData)[] = [];
  for (let i = 0; i < index; i++) result.push(items[i]);

  let toDelete = deleteCount;

  if (toDelete > 0) {
    // 삭제: 삽입점이 걸친 아이템부터 순서대로 좌측 보존 → 삽입 → 우측 보존
    let offset = remaining;
    let inserted = false;
    while ((toDelete > 0 || (insertText !== undefined && !inserted)) && index < items.length) {
      const item = items[index];
      const len = itemLength(item);
      const isAtomic = typeof item !== "string" && isAtomicTokenRun(item);
      if (offset > 0 && !isAtomic) {
        result.push(sliceItem(item, 0, offset));
      }
      if (!inserted && insertText !== undefined && insertText.length > 0) {
        const style = insertStyle !== undefined ? insertStyle : itemStyleAtStart(item, remaining);
        const charName = itemCharacterStyleName(item);
        result.push({
          content: insertText,
          ...(charName !== undefined && { characterStyleName: charName }),
          ...(style !== undefined && { textInlineStyle: style }),
        });
        inserted = true;
      }
      const take = Math.min(toDelete, len - offset);
      toDelete -= take;
      const tailStart = offset + take;
      if (tailStart < len && !isAtomic) {
        result.push(sliceItem(item, tailStart, len));
      }
      offset = 0;
      index++;
    }
    if (toDelete > 0) {
      throw new Error(`spliceTextIntoRuns: delete range [${at}, ${at + deleteCount}) exceeds plain length`);
    }
    if (insertText !== undefined && !inserted) {
      const style = insertStyle !== undefined
        ? insertStyle
        : boundaryRunStyle(items, index - 1);
      const charName = boundaryRunCharacterStyle(items, index - 1);
      if (insertText.length > 0) {
        result.push({
          content: insertText,
          ...(charName !== undefined && { characterStyleName: charName }),
          ...(style !== undefined && { textInlineStyle: style }),
        });
      }
    }
  } else if (insertText !== undefined && insertText.length > 0) {
    if (index < items.length) {
      const item = items[index];
      const len = itemLength(item);
      const isAtomic = typeof item !== "string" && isAtomicTokenRun(item);
      if (isAtomic && remaining > 0 && remaining < len) {
        // 원자 토큰 내부 삽입은 차단(no-op)한다 — 커서가 원자 토큰 내부에 놓이지
        // 않도록 스냅이 선행하지만, 직접 호출 방어 시에도 토큰 뒤로 몰래 붙이지 않는다.
        return [...items];
      } else {
        if (remaining > 0) result.push(sliceItem(item, 0, remaining));
        const style = insertStyle !== undefined
          ? insertStyle
          : remaining > 0 ? itemStyleAtStart(item, remaining) : itemStyleAtBoundary(items, index);
        const charName = remaining > 0
          ? itemCharacterStyleName(item)
          : itemCharacterStyleAtBoundary(items, index);
        result.push({
          content: insertText,
          ...(charName !== undefined && { characterStyleName: charName }),
          ...(style !== undefined && { textInlineStyle: style }),
        });
        if (remaining < len) result.push(sliceItem(item, remaining, len));
        index++;
      }
    } else {
      const style = insertStyle !== undefined ? insertStyle : boundaryRunStyle(items, index - 1);
      const charName = boundaryRunCharacterStyle(items, index - 1);
      result.push({
        content: insertText,
        ...(charName !== undefined && { characterStyleName: charName }),
        ...(style !== undefined && { textInlineStyle: style }),
      });
    }
  }

  while (index < items.length) {
    result.push(items[index]);
    index++;
  }

  return mergeInlineItems(result);
};

/** 아이템의 평문 길이를 반환한다. */
const itemLength = (item: string | TextInlineData): number => {
  return typeof item === "string" ? item.length : item.content.length;
};

/** 아이템의 [from, to) 부분 문자열을 같은 타입으로 잘라낸다. */
const sliceItem = (item: string | TextInlineData, from: number, to: number): string | TextInlineData => {
  if (typeof item === "string") return item.slice(from, to);
  return {
    content: item.content.slice(from, to),
    ...(item.characterStyleName !== undefined && { characterStyleName: item.characterStyleName }),
    ...(item.textInlineStyle !== undefined && { textInlineStyle: item.textInlineStyle }),
    ...pickAtomicTokenFields(item),
  };
};

/** 인라인 아이템의 스타일을 반환한다 (문자열이면 undefined). */
const itemStyle = (item: string | TextInlineData | undefined): TextInlineStyle | undefined => {
  return typeof item === "string" || item === undefined ? undefined : item.textInlineStyle;
};

/** 인라인 아이템의 문자 스타일 이름을 반환한다 (문자열이면 undefined). */
const itemCharacterStyleName = (item: string | TextInlineData | undefined): string | undefined => {
  return typeof item === "string" || item === undefined ? undefined : item.characterStyleName;
};

/**
 * 삽입점이 아이템 중간에 걸친 경우 삽입 텍스트의 스타일을 결정한다.
 *
 * 걸친 아이템의 스타일을 이어받는다 — 타이핑 연속성(직전 글자와 같은 런에
 * 이어짐)과 런 분할 최소화를 위한 규칙이다.
 */
const itemStyleAtStart = (
  item: string | TextInlineData,
  _offsetInItem: number
): TextInlineStyle | undefined => {
  return itemStyle(item);
};

/**
 * 삽입점이 아이템 경계(삭제 없음)인 경우 삽입 텍스트의 스타일을 결정한다.
 *
 * 직전 아이템의 스타일을 이어받는다 — 커서 앞 글자와 동일 스타일 연속성.
 */
const itemStyleAtBoundary = (
  items: readonly (string | TextInlineData)[],
  boundaryIndex: number,
): TextInlineStyle | undefined => {
  return itemStyle(boundaryIndex > 0 ? items[boundaryIndex - 1] : undefined);
};

const itemCharacterStyleAtBoundary = (
  items: readonly (string | TextInlineData)[],
  boundaryIndex: number,
): string | undefined => {
  return itemCharacterStyleName(boundaryIndex > 0 ? items[boundaryIndex - 1] : undefined);
};

const boundaryRunStyle = (
  items: readonly (string | TextInlineData)[],
  prevIndex: number,
): TextInlineStyle | undefined => {
  if (prevIndex < 0) return undefined;
  return itemStyle(items[prevIndex]);
};

const boundaryRunCharacterStyle = (
  items: readonly (string | TextInlineData)[],
  prevIndex: number,
): string | undefined => {
  if (prevIndex < 0) return undefined;
  return itemCharacterStyleName(items[prevIndex]);
};

/**
 * 인라인 아이템 배열을 정규화한다 — 빈 아이템 제거 + 셸 객체 문자열 환원 + 인접 동일 스타일 병합.
 *
 * 스플라이스 결과에 생긴 빈 조각(`content: ""`)을 제거하고, `textInlineStyle`이
 * 없는 셸 객체(`{content}` 뿐인 `TextInlineData`)는 문단 기본 스타일 런과 동일하므로
 * 일반 문자열로 환원한다. 환원된 문자열은 인접 문자열과 병합되고, 스타일이 같은
 * 경계 런도 하나로 합쳐 엔진 입력 형식을 유지한다.
 *
 * @param items - 정규화할 인라인 아이템 배열 (변경하지 않음)
 * @returns 정규화된 새 아이템 배열
 */
const mergeInlineItems = (items: (string | TextInlineData)[]): (string | TextInlineData)[] => {
  const result: (string | TextInlineData)[] = [];
  for (const raw of items) {
    const hasContent = typeof raw === "string" ? raw.length > 0 : raw.content.length > 0;
    if (!hasContent) continue;
    // 셸 객체는 일반 문자열로 환원한다 — 저장 데이터에 스타일 없는 객체가
    // 문자 단위로 누적되는 것을 근원에서 차단한다.
    const item: string | TextInlineData =
      typeof raw !== "string" &&
      raw.textInlineStyle === undefined &&
      raw.characterStyleName === undefined &&
      !isAtomicTokenRun(raw)
        ? raw.content
        : raw;
    const prev = result[result.length - 1];
    if (prev !== undefined && typeof prev === "string" && typeof item === "string") {
      result[result.length - 1] = prev + item;
      continue;
    }
    const prevStyle = itemStyle(prev);
    const curStyle = itemStyle(item);
    const prevChar = itemCharacterStyleName(prev);
    const curChar = itemCharacterStyleName(item);
    if (prev !== undefined &&
        !(typeof prev !== "string" && isAtomicTokenRun(prev)) &&
        !(typeof item !== "string" && isAtomicTokenRun(item)) &&
        prevChar === curChar &&
        inlineStyleEqual(prevStyle, curStyle) &&
        typeof prev !== "string" && typeof item !== "string") {
      prev.content += item.content;
      continue;
    }
    result.push(
      typeof item === "string"
        ? item
        : {
            content: item.content,
            ...(item.characterStyleName !== undefined && { characterStyleName: item.characterStyleName }),
            ...(item.textInlineStyle !== undefined && { textInlineStyle: item.textInlineStyle }),
            ...pickAtomicTokenFields(item),
          },
    );
  }
  return result;
};

/**
 * 저장된 인라인 콘텐츠를 정규화한다 — 셸 객체 문자열 환원 + 인접 문자열 병합
 * + 인접 동일 스타일 런 병합.
 *
 * 런 맵 기준으로는 정규화된 상태여도 저장된 content 배열에는 과거 편집 경로가
 * 남긴 스타일 없는 셸 객체(예: `{ content: "s" }`)가 누적되어 있을 수 있다.
 * `normalizeRunMap`/`normalizeNow`의 early return이 이를 정리하지 못하므로,
 * content 기준 정규화가 필요한 곳(예: `TextEditController.normalizeNow`)에서
 * 이 함수를 사용한다. 텍스트 길이를 변경하지 않으므로 오프셋은 불변이다.
 *
 * @param content - 원본 인라인 콘텐츠 (변경하지 않음)
 * @returns 정규화된 새 콘텐츠
 * @example
 * ```ts
 * normalizeInlineContent(["abc", { content: "d" }, { content: "ef" }])
 * // → ["abcdef"] — 셸 객체 해제 + 인접 문자열 병합
 * normalizeInlineContent([
 *   "ab",
 *   { content: "굵게", textInlineStyle: { fontWeight: 700 } },
 *   { content: "!", textInlineStyle: { fontWeight: 700 } },
 * ])
 * // → ["ab", { content: "굵게!", textInlineStyle: { fontWeight: 700 } }]
 * ```
 */
export function normalizeInlineContent(
  content: string | (string | TextInlineData)[],
): (string | TextInlineData)[] {
  const items = typeof content === "string" ? [content] : content;
  return mergeInlineItems(items);
}

/** 인라인 콘텐츠를 얕게 복제한다 (no-op 편집용). */
const cloneInlineContent = (content: string | (string | TextInlineData)[]): (string | TextInlineData)[] => {
  if (typeof content === "string") return [content];
  const result: (string | TextInlineData)[] = [];
  for (const item of content) {
    result.push(typeof item === "string" ? item : { ...item });
  }
  return result;
};

/**
 * 런 맵의 `[start, end)` 구간에 문자 스타일 이름(`characterStyleName`)을 설정/해제한다.
 * 기존 `entry.style`(직접 오버라이드)은 유지한다.
 */
export function applyCharacterStyleNameToRange(
  runMap: RunMap,
  start: number,
  end: number,
  name: string | null,
): RunMap {
  if (start >= end) return runMap;
  const charName = name !== null && name.length > 0 ? name : undefined;
  const result: RunMap = [];

  for (const entry of runMap) {
    if (entry.end <= start || entry.start >= end) {
      result.push(entry);
      continue;
    }
    if (entry.start < start) {
      result.push({
        start: entry.start,
        end: start,
        style: entry.style,
        ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
        ...pickAtomicTokenFields(entry),
      });
    }
    const segStart = Math.max(entry.start, start);
    const segEnd = Math.min(entry.end, end);
    result.push({
      start: segStart,
      end: segEnd,
      style: entry.style,
      ...(charName !== undefined && { characterStyleName: charName }),
      ...pickAtomicTokenFields(entry),
    });
    if (entry.end > end) {
      result.push({
        start: end,
        end: entry.end,
        style: entry.style,
        ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
        ...pickAtomicTokenFields(entry),
      });
    }
  }
  return mergeAdjacentSameStyle(result);
}

/**
 * 런 맵의 `[start, end)` 구간에서 인라인 스타일 오버라이드(`entry.style`)만 제거한다.
 * 런의 `characterStyleName`과 원자 토큰 필드는 그대로 보존한다.
 *
 * @param runMap - 대상 RunMap
 * @param start - 시작 텍스트 오프셋 (inclusive)
 * @param end - 끝 텍스트 오프셋 (exclusive)
 * @returns 인라인 오버라이드가 제거되고 인접 동일 런이 병합된 새 RunMap
 */
export function clearInlineStyleOverridesInRange(
  runMap: RunMap,
  start: number,
  end: number,
): RunMap {
  if (start >= end || runMap.length === 0) return runMap;
  const result: RunMap = [];

  for (const entry of runMap) {
    if (entry.end <= start || entry.start >= end) {
      result.push(entry);
      continue;
    }
    if (entry.start < start) {
      result.push({
        start: entry.start,
        end: start,
        style: entry.style,
        ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
        ...pickAtomicTokenFields(entry),
      });
    }
    const segStart = Math.max(entry.start, start);
    const segEnd = Math.min(entry.end, end);
    result.push({
      start: segStart,
      end: segEnd,
      style: {},
      ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
      ...pickAtomicTokenFields(entry),
    });
    if (entry.end > end) {
      result.push({
        start: end,
        end: entry.end,
        style: entry.style,
        ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
        ...pickAtomicTokenFields(entry),
      });
    }
  }
  return mergeAdjacentSameStyle(result);
}

/** `\n`으로 구분된 각 블록의 평문 오프셋 구간 `[start, end]`를 반환한다. */
export function getBlockRangesFromPlain(
  plainText: string,
): { blockIndex: number; start: number; end: number }[] {
  const ranges: { blockIndex: number; start: number; end: number }[] = [];
  let start = 0;
  let blockIndex = 0;
  for (let i = 0; i < plainText.length; i++) {
    if (plainText[i] === "\n") {
      ranges.push({ blockIndex, start, end: i });
      blockIndex++;
      start = i + 1;
    }
  }
  ranges.push({ blockIndex, start, end: plainText.length });
  return ranges;
}

/** 평문 오프셋이 속한 `\n` 블록 인덱스를 반환한다. */
export function getBlockIndexAtPlainOffset(plainText: string, offset: number): number {
  const clamped = Math.max(0, Math.min(offset, plainText.length));
  let blockIndex = 0;
  for (let i = 0; i < clamped; i++) {
    if (plainText[i] === "\n") blockIndex++;
  }
  return blockIndex;
}

/** 평문 범위 `[startOffset, endOffset)`가 걸친 블록 인덱스 범위를 반환한다. */
export function getBlockRangeForOffsets(
  plainText: string,
  startOffset: number,
  endOffset: number,
): { startBlock: number; endBlock: number } {
  if (startOffset >= endOffset) {
    const b = getBlockIndexAtPlainOffset(plainText, startOffset);
    return { startBlock: b, endBlock: b };
  }
  return {
    startBlock: getBlockIndexAtPlainOffset(plainText, startOffset),
    endBlock: getBlockIndexAtPlainOffset(plainText, endOffset - 1),
  };
}

/**
 * 텍스트 스플라이스(삭제·삽입)에 맞춰 `ParagraphBlockStyle[]`을 동기화한다.
 * - `Enter`(\n 삽입): 분할 전 블록의 스타일을 새 블록에 복제 계승한다.
 * - `\n` 삭제 병합: 합쳐진 블록은 앞 블록(`startBlock`)의 스타일을 유지한다.
 */
export function spliceParagraphBlocks(
  paragraphs: readonly ParagraphBlockStyle[] | undefined,
  plainBefore: string,
  at: number,
  deleteCount: number,
  insertText?: string,
  options?: { nextStyleName?: string },
): ParagraphBlockStyle[] | undefined {
  const nextStyleName = options?.nextStyleName;
  if ((!paragraphs || paragraphs.length === 0) && !nextStyleName) return undefined;
  const startBlock = getBlockIndexAtPlainOffset(plainBefore, at);
  const endBlock = getBlockIndexAtPlainOffset(plainBefore, at + deleteCount);
  const deletedBlocks = endBlock - startBlock;
  const insertedNewlines = insertText ? insertText.split("\n").length - 1 : 0;
  if (deletedBlocks === 0 && insertedNewlines === 0) {
    return paragraphs as ParagraphBlockStyle[] | undefined;
  }

  const totalBefore = plainBefore.split("\n").length;
  const arr: ParagraphBlockStyle[] = [];
  const len = Math.max(totalBefore, paragraphs?.length ?? 0);
  for (let i = 0; i < len; i++) {
    arr.push(paragraphs?.[i] ? { ...paragraphs[i] } : {});
  }

  if (deletedBlocks > 0) {
    arr.splice(startBlock + 1, deletedBlocks);
  }
  if (insertedNewlines > 0) {
    const template = cleanParagraphBlockStyle(arr[startBlock]);
    const clonedParagraphStyle = template.paragraphStyle !== undefined
      ? { ...template.paragraphStyle }
      : undefined;
    if (clonedParagraphStyle?.listStyle !== undefined && clonedParagraphStyle.listStyle.startAt !== undefined) {
      const { startAt: _omitStartAt, ...restListStyle } = clonedParagraphStyle.listStyle;
      clonedParagraphStyle.listStyle = restListStyle;
    }
    const clones: ParagraphBlockStyle[] = [];
    for (let k = 0; k < insertedNewlines; k++) {
      if (nextStyleName !== undefined && k === 0) {
        clones.push({ styleName: nextStyleName });
        continue;
      }
      clones.push({
        ...(template.styleName !== undefined && { styleName: template.styleName }),
        ...(clonedParagraphStyle !== undefined && {
          paragraphStyle: {
            ...clonedParagraphStyle,
            ...(clonedParagraphStyle.listStyle !== undefined && { listStyle: { ...clonedParagraphStyle.listStyle } }),
          },
        }),
        ...(template.textStyle !== undefined && { textStyle: { ...template.textStyle } }),
      });
    }
    arr.splice(startBlock + 1, 0, ...clones);
  }
  return normalizeParagraphBlocks(arr);
}

/**
 * 런의 시작 오프셋이 속한 블록(4·5층)과 런의 문자 스타일(6층)을 반영한
 * 인라인 런 기저 TextStyle(1~6층 병합)을 계산한다.
 */
export function resolveRunBaseStyleForOffset(
  frameTextStyle: TextStyle,
  paragraphs: readonly ParagraphBlockStyle[] | undefined,
  styles: readonly NamedStyleDefinition[] | undefined,
  plain: string,
  entry: { start: number; characterStyleName?: string },
): TextStyle {
  const bIdx = getBlockIndexAtPlainOffset(plain, entry.start);
  const blk = paragraphs?.[bIdx];
  const blockBaseTs = resolveBlockBaseTextStyle(frameTextStyle, blk?.styleName, styles);
  const blockEffTs = blk?.textStyle ? { ...blockBaseTs, ...blk.textStyle } : blockBaseTs;
  return resolveRunBaseTextStyle(blockEffTs, entry.characterStyleName, styles);
}

/**
 * 문단 스타일 정의에서 유효한 다음 스타일(`nextStyle`) 이름을 조회한다.
 *
 * 자기 자신(`nextStyle === currentStyleName`)이거나 대상 문단 스타일이 존재하지 않으면
 * `undefined`를 반환한다.
 */
export const resolveNextParagraphStyleName = (
  styles: readonly NamedStyleDefinition[] | undefined,
  currentStyleName: string | undefined,
): string | undefined => {
  if (!styles || styles.length === 0 || !currentStyleName) return undefined;
  const def = styles.find((s) => s.type !== "character" && s.name === currentStyleName);
  if (!def?.nextStyle || def.nextStyle === currentStyleName) return undefined;
  const targetExists = styles.some((s) => s.type !== "character" && s.name === def.nextStyle);
  return targetExists ? def.nextStyle : undefined;
};

/**
 * 삭제 범위 `[delStart, delEnd)`가 원자 토큰 런과 1글자라도 겹치면 해당 원자 토큰 전체를
 * 삭제 범위에 포함시킨 뒤, 제거된 원자 토큰 목록과 갱신된 RunMap을 반환한다.
 */
export function spliceRunMapWithRemovedTokens(
  runMap: RunMap,
  delStart: number,
  delEnd: number,
  insertLength: number,
  insertStyle?: TextInlineStyle,
  insertCharacterStyleName?: string,
): { runMap: RunMap; removedTokens: RunEntry[]; adjustedDelStart: number; adjustedDelEnd: number } {
  let adjustedDelStart = delStart;
  let adjustedDelEnd = delEnd;
  const removedTokens: RunEntry[] = [];

  if (delStart < delEnd) {
    for (const entry of runMap) {
      if (isAtomicTokenRun(entry) && entry.start < delEnd && entry.end > delStart) {
        if (entry.start < adjustedDelStart) adjustedDelStart = entry.start;
        if (entry.end > adjustedDelEnd) adjustedDelEnd = entry.end;
        removedTokens.push({ ...entry, ...pickAtomicTokenFields(entry) });
      }
    }
  }

  const deletedLen = adjustedDelEnd - adjustedDelStart;
  const delta = insertLength - deletedLen;
  const result: RunMap = [];

  for (const entry of runMap) {
    if (entry.end <= adjustedDelStart) {
      result.push({ ...entry, ...pickAtomicTokenFields(entry) });
      continue;
    }
    if (entry.start >= adjustedDelEnd) {
      result.push({
        start: entry.start + delta,
        end: entry.end + delta,
        style: entry.style,
        ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
        ...pickAtomicTokenFields(entry),
      });
      continue;
    }
    if (entry.start < adjustedDelStart) {
      result.push({
        start: entry.start,
        end: adjustedDelStart,
        style: entry.style,
        ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
        ...pickAtomicTokenFields(entry),
      });
    }
    if (entry.end > adjustedDelEnd) {
      result.push({
        start: adjustedDelStart + insertLength,
        end: entry.end + delta,
        style: entry.style,
        ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }),
        ...pickAtomicTokenFields(entry),
      });
    }
  }

  if (insertLength > 0) {
    result.push({
      start: adjustedDelStart,
      end: adjustedDelStart + insertLength,
      style: insertStyle,
      ...(insertCharacterStyleName !== undefined && { characterStyleName: insertCharacterStyleName }),
    });
    result.sort((a, b) => a.start - b.start);
  }

  return {
    runMap: mergeAdjacentSameStyle(result),
    removedTokens,
    adjustedDelStart,
    adjustedDelEnd,
  };
}

/**
 * `spliceRunMapWithRemovedTokens`의 삭제 전용 래퍼.
 */
export function deleteRangeFromRunMap(
  runMap: RunMap,
  delStart: number,
  delEnd: number,
): { runMap: RunMap; removedTokens: RunEntry[]; adjustedDelStart: number; adjustedDelEnd: number } {
  return spliceRunMapWithRemovedTokens(runMap, delStart, delEnd, 0);
}

/**
 * 인라인 콘텐츠의 `[insertAt, insertAt + deleteLen)` 구간을 원자 토큰 런으로 교체·삽입한다.
 *
 * @param content - 원본 인라인 콘텐츠 (변경하지 않음)
 * @param insertAt - 삽입 위치 (평문 오프셋)
 * @param deleteLen - 삽입 위치에서 먼저 삭제할 문자 수
 * @param displayStr - 토큰의 표시 문자열. 빈 문자열은 보이지 않는 토큰을 뜻하므로 0폭 센티널로 삽입한다
 * @param tokenFields - 토큰에 기록할 원자 필드와 스타일
 * @returns 삽입 반영된 새 콘텐츠 배열
 * @throws `insertAt`/`deleteLen`이 평문 범위를 벗어나면 Error
 */
export function insertAtomicTokenIntoContent(
  content: string | (string | TextInlineData)[] | undefined,
  insertAt: number,
  deleteLen: number,
  displayStr: string,
  tokenFields: AtomicTokenFields & { characterStyleName?: string; style?: TextInlineStyle },
): (string | TextInlineData)[] {
  const safeContent = content ?? "";
  const baseContent =
    deleteLen > 0
      ? deleteTextFromInline(safeContent, insertAt, deleteLen)
      : safeContent;
  const tokenText = displayStr.length > 0 ? displayStr : INLINE_MARKER_SENTINEL;

  const insertedContent = insertTextIntoInline(baseContent, insertAt, tokenText);
  const { text: nextPlain, runMap: nextRuns } = inlineToPlain(insertedContent);

  const tokenEnd = insertAt + tokenText.length;
  const markedRuns: RunMap = [];
  for (const entry of nextRuns) {
    if (entry.end <= insertAt || entry.start >= tokenEnd) {
      markedRuns.push(entry);
      continue;
    }
    if (entry.start < insertAt) {
      markedRuns.push({ ...entry, end: insertAt, ...pickAtomicTokenFields(entry) });
    }
    markedRuns.push({
      start: Math.max(entry.start, insertAt),
      end: Math.min(entry.end, tokenEnd),
      style: tokenFields.style ?? entry.style,
      ...(tokenFields.characterStyleName !== undefined
        ? { characterStyleName: tokenFields.characterStyleName }
        : entry.characterStyleName !== undefined
          ? { characterStyleName: entry.characterStyleName }
          : {}),
      ...pickAtomicTokenFields(tokenFields),
    });
    if (entry.end > tokenEnd) {
      markedRuns.push({ ...entry, start: tokenEnd, ...pickAtomicTokenFields(entry) });
    }
  }

  return plainToInline(nextPlain, markedRuns);
}

/**
 * 선택 범위 `[start, end)`의 인라인 스타일 필드를 토글하고 정규화한 RunMap을 반환한다.
 * 본문(`TextEditController._toggleInlineStyle`)과 각주(`EditManager._toggleNoteSelectionStyle`)가
 * 동일한 토글·기저 복귀·정규화 계약을 공유한다.
 */
export const toggleStyleInRunMap = <K extends keyof TextInlineStyle>(params: {
  runMap: RunMap;
  start: number;
  end: number;
  field: K;
  value: NonNullable<TextInlineStyle[K]>;
  effectiveStyle: TextInlineStyle;
  getEffectiveStyleAt: (offset: number) => Partial<TextInlineStyle>;
  resolveRunBaseStyle: (entry: RunEntry) => Partial<TextInlineStyle>;
}): RunMap => {
  const { runMap, start, end, field, value, effectiveStyle, getEffectiveStyleAt, resolveRunBaseStyle } = params;
  let allMatch = true;
  for (let i = start; i < end; i++) {
    if (getEffectiveStyleAt(i)[field] !== value) {
      allMatch = false;
      break;
    }
  }
  let nextRuns: RunMap;
  if (allMatch) {
    const offValue = (field === "fontWeight" ? 400
      : field === "fontStyle" ? "normal"
      : field === "outline" ? 0
      : false) as NonNullable<TextInlineStyle[K]>;
    const hasBaseMatch = runMap.some(
      (e) => e.end > start && e.start < end && resolveRunBaseStyle(e)[field] === value,
    );
    nextRuns = hasBaseMatch
      ? applyStyleToRange(runMap, start, end, { [field]: offValue } as Partial<TextInlineStyle>)
      : removeStyleFieldInRange(runMap, start, end, field);
  } else {
    nextRuns = applyStyleToRange(runMap, start, end, { [field]: value } as Partial<TextInlineStyle>);
  }
  return normalizeRunMap(nextRuns, effectiveStyle, resolveRunBaseStyle);
};

/**
 * 선택 범위 `[start, end)`의 수치형 인라인 스타일 필드를 per-run 상대 증감하고 정규화한 RunMap을 반환한다.
 * 본문(`TextEditController._adjustSelectionMetric`)과 각주(`EditManager._adjustNoteSelectionMetric`)가
 * 동일한 증감·정규화 계약을 공유한다.
 */
export const adjustMetricInRunMap = (params: {
  runMap: RunMap;
  start: number;
  end: number;
  field: NumericInlineMetricField;
  effectiveStyle: TextInlineStyle;
  adjustValue: (current: number | undefined) => number;
  resolveRunBaseStyle: (entry: RunEntry) => Partial<TextInlineStyle>;
}): RunMap => {
  const { runMap, start, end, field, effectiveStyle, adjustValue, resolveRunBaseStyle } = params;
  const nextRuns = adjustStyleInRange(
    runMap,
    start,
    end,
    effectiveStyle,
    field,
    adjustValue,
    resolveRunBaseStyle,
  );
  return normalizeRunMap(nextRuns, effectiveStyle, resolveRunBaseStyle);
};

/** `[start, end)`에서 각주/미주 참조 토큰 런을 제외한 평문을 반환한다 (텍스트 복사용). */
export function excludeNoteTokenText(
  plainText: string,
  runMap: RunMap,
  start: number,
  end: number,
): string {
  let out = "";
  for (const entry of runMap) {
    if (entry.end <= start || entry.start >= end) continue;
    if (entry.footnoteId !== undefined || entry.endnoteId !== undefined) continue;
    const s = Math.max(entry.start, start);
    const e = Math.min(entry.end, end);
    if (e > s) out += plainText.slice(s, e);
  }
  return out;
}

/** `[start, end)`의 각주/미주 참조 토큰을 보존한 채 나머지 평문을 삭제한다 (텍스트 잘라내기용). */
export function deleteTextExcludingNoteTokens(
  content: string | (string | TextInlineData)[],
  runMap: RunMap,
  start: number,
  end: number,
): (string | TextInlineData)[] {
  const noteRuns: { start: number; end: number }[] = [];
  for (const entry of runMap) {
    if (entry.end <= start || entry.start >= end) continue;
    if (entry.footnoteId !== undefined || entry.endnoteId !== undefined) {
      noteRuns.push({ start: entry.start, end: entry.end });
    }
  }
  if (noteRuns.length === 0) return deleteTextFromInline(content, start, end - start);

  let result = cloneInlineContent(content);
  let cursor = end;
  for (let i = noteRuns.length - 1; i >= 0; i--) {
    const run = noteRuns[i];
    if (run !== undefined && run.end < cursor) {
      result = deleteTextFromInline(result, run.end, cursor - run.end);
    }
    cursor = run !== undefined ? run.start : cursor;
  }
  if (cursor > start) {
    result = deleteTextFromInline(result, start, cursor - start);
  }
  return result;
}
