import type { NamedStyleDefinition } from "../types/style/named-style.type";
import type { ListStyleConfig, ParagraphStyle } from "../types/style/paragraph-style.type";
import type { TextStyle } from "../types/style/text-style.type";
import type { TextInlineStyle } from "../types";
import type { InheritStyle } from "../types/style/inherit-style.type";
import type { ParagraphBlockStyle } from "../types/layout/text-frame.type";
import { BLOCK_PARAGRAPH_STYLE_FIELDS } from "../constants/defaults";
import { resolveLineGap } from "./line-height";
import { normalizeListLevel } from "./list-numbering";
import { mergeCoupledTextColorLayer } from "./text-color-inheritance";
import { isPrototypePollutionKey } from "./color-resolver";
import { safeDeleteOwnProp } from "./spot-color/safe-record";
import { createLogger } from "../utils/logger";

const namedStyleLogger = createLogger("named-style");

/**
 * 명명 스타일 해석 결과 — basedOn 체인까지 펴서 병합한 부분 스타일.
 * 정의된 필드만 포함하며, 프레임의 로컬 오버라이드/상속 체인 위에 덮어쓴다.
 */
export type ResolvedNamedStyle = {
  textStyle: Partial<TextStyle>;
  paragraphStyle: Partial<ParagraphStyle>;
};

/** basedOn 체인 깊이 상한 — 이상이면 잘라낸다 (순환 방어는 `seen`으로 별도 성립). */
const MAX_BASED_ON_DEPTH = 32;

/**
 * `undefined` 값을 가진 필드를 소거한 부분 객체를 반환한다.
 *
 * `exactOptionalPropertyTypes` 하에서 타입 레벨로는 `undefined`가 불가능하지만,
 * 런타임으로 유입되는 비정형 입력을 방어해 상위 체인의 정의된 필드를
 * `undefined`로 덮지 않게 한다.
 *
 * @param source - 소거 대상 객체
 * @returns `undefined` 값이 제거된 얕은 복사본
 */
export const definedFields = <T extends object>(source: T | undefined): Partial<T> => {
  if (!source) return {};
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (isPrototypePollutionKey(key)) continue;
    if (value !== undefined) result[key] = value;
  }
  return result as Partial<T>;
};

/**
 * 명명 스타일 정의 하나를 basedOn 체인까지 펴서 병합한다.
 *
 * 병합은 **부모 → 자식 순서, 필드 단위, 정의된 필드만** — 자식의 정의된 필드가
 * 부모를 이긴다. 순환·자기참조·부모 없음(dangling basedOn)은 해당 지점에서
 * 체인을 종료하고 경고 후 반환한다. 체인 깊이는 {@link MAX_BASED_ON_DEPTH}로
 * 제한한다.
 *
 * 순수 함수다 — DOM·window 참조 금지 (`verify-engine-node.mjs`가 감지).
 *
 * @param styleName - 프레임이 참조한 스타일 이름
 * @param styles    - 문서 레지스트리 (`DocumentData.styles`)
 * @returns 병합된 부분 스타일. 레지스트리에 이름이 없으면 null (dangling 참조)
 * @throws 없음 — 순환·깊이 초과·dangling basedOn은 잘라서 경고 후 반환
 *
 * @example
 * ```ts
 * const merged = resolveNamedStyle('본문', [
 *   { name: '기본', textStyle: { fontFamily: 'Myoungjo' } },
 *   { name: '본문', basedOn: '기본', textStyle: { fontSize: 4 } },
 * ]);
 * // → { textStyle: { fontFamily: 'Myoungjo', fontSize: 4 }, paragraphStyle: {} }
 * ```
 */
export const resolveNamedStyle = (
  styleName: string,
  styles: readonly NamedStyleDefinition[] | undefined,
  targetType: "paragraph" | "character" = "paragraph",
): ResolvedNamedStyle | null => {
  if (!styles || styles.length === 0) return null;

  const index = new Map<string, NamedStyleDefinition>();
  for (const def of styles) {
    const defType = def.type === "character" ? "character" : "paragraph";
    if (defType !== targetType) continue;
    if (!index.has(def.name)) index.set(def.name, def);
  }

  const root = index.get(styleName);
  if (!root) return null;

  const seen = new Set<string>();
  const chain: NamedStyleDefinition[] = [];
  let cur: NamedStyleDefinition | undefined = root;

  while (cur) {
    if (seen.has(cur.name)) {
      namedStyleLogger.warn(`basedOn cycle detected at "${cur.name}" — stopping chain`);
      break;
    }
    seen.add(cur.name);
    chain.push(cur);

    if (chain.length >= MAX_BASED_ON_DEPTH) {
      namedStyleLogger.warn(`basedOn depth exceeded ${MAX_BASED_ON_DEPTH} — truncating chain`);
      break;
    }

    const parentName = cur.basedOn;
    if (parentName === undefined) break;
    const parent = index.get(parentName);
    if (!parent) {
      namedStyleLogger.warn(`basedOn target "${parentName}" not found — stopping chain`);
      break;
    }
    cur = parent;
  }

  const merged: ResolvedNamedStyle = { textStyle: {}, paragraphStyle: {} };
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const def = chain[i];
    merged.textStyle = mergeCoupledTextColorLayer(merged.textStyle, definedFields(def.textStyle));
    merged.paragraphStyle = { ...merged.paragraphStyle, ...definedFields(def.paragraphStyle) };
  }
  return merged;
};

/**
 * 상속 스타일에 명명 스타일을 fold한 유효 상속 스타일을 산출한다.
 *
 * 명명 스타일 해석은 **이 함수 단일 소스**다 — 엔진의 모든 inheritStyle 생성/갱신
 * 경로(`FrameEngine._buildTextFrameEngine`/`_syncTextFrameForSpan`/
 * `applySpanForeignOverlays`/`clearSpanForeignOverlays`, `PageEngine.refreshTextFrameOverlay`)와
 * DOM의 `LayoutTextFrameElement._layoutStructure`가 동일하게 이 함수를 호출해
 * 화면·PDF 해석이 어긋나지 않게 한다 (DOM-free, §4.5·DO NOT #6).
 *
 * `styleName`이 없거나 dangling(레지스트리 미등록)이면 원본 inheritStyle을 그대로
 * 반환한다 — 정의 레이어를 건너뛰고 상속값 폴백 (§4.4).
 *
 * @param inheritStyle - 문서/페이지 상속 + 부모 기하가 병합된 기저 inheritStyle
 * @param styleName    - 프레임이 참조한 스타일 이름 (미정의/빈 문자열이면 fold 없음)
 * @param styles       - 문서 레지스트리 (`DocumentData.styles`)
 * @returns named 필드가 fold된 새 inheritStyle (원본은 불변)
 * @throws 없음 — dangling은 폴백, 순환은 `resolveNamedStyle`이 잘라 처리
 */
export const foldNamedStyle = (
  inheritStyle: InheritStyle,
  styleName: string | undefined,
  styles: readonly NamedStyleDefinition[] | undefined,
): InheritStyle => {
  if (!styleName) return inheritStyle;
  const named = resolveNamedStyle(styleName, styles);
  return named
    ? mergeCoupledTextColorLayer(
        { ...inheritStyle, ...named.paragraphStyle },
        named.textStyle,
      )
    : inheritStyle;
};

/**
 * 두 inheritStyle이 필드 단위로 동등한지 판정한다 (얕은 값 비교).
 *
 * `structureUnchanged` 판정의 단일 소스 — parentWidth/parentHeight만 비교하면
 * 명명 스타일 정의의 fontSize/fontFamily/color/textAlign 등이 바뀌어도
 * "구조 무변경"으로 오판해 폴드가 반영되지 않는다 (편집 중 스타일셋 실시간 반영의
 * 핵심 회귀). 기하(padding·parentWidth/Height)도 함께 비교하므로 어떤 필드가
 * 바뀌어도 전체 재주입 경로를 탄다.
 *
 * @param a - 이전 inheritStyle
 * @param b - 새 inheritStyle
 * @returns 모든 필드 값이 동등하면 true
 */
export const inheritStyleFieldsEqual = (a: InheritStyle, b: InheritStyle): boolean => {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => a[key as keyof InheritStyle] === b[key as keyof InheritStyle]);
};

/**
 * 블록 b의 유효 ParagraphStyle을 산출한다 (1~5층 병합 + lineGap 모드별 기본값 확정).
 */
export const resolveBlockParagraphStyle = (
  frameEffectivePs: ParagraphStyle,
  block: ParagraphBlockStyle | undefined,
  styles: readonly NamedStyleDefinition[] | undefined,
): ParagraphStyle => {
  if (!block) return frameEffectivePs;
  const named = block.styleName
    ? resolveNamedStyle(block.styleName, styles, "paragraph")?.paragraphStyle
    : undefined;
  const local = definedFields(block.paragraphStyle);
  if (!named && Object.keys(local).length === 0) return frameEffectivePs;

  const rawMerged: ParagraphStyle = {
    ...frameEffectivePs,
    ...definedFields(named),
    ...local,
    verticalAlign: frameEffectivePs.verticalAlign,
  };
  const modeChanged =
    (local.lineGapMode !== undefined || named?.lineGapMode !== undefined) &&
    local.lineGap === undefined &&
    named?.lineGap === undefined;
  if (modeChanged) {
    delete (rawMerged as Record<string, unknown>).lineGap;
  }
  return { ...rawMerged, lineGap: resolveLineGap(rawMerged) };
};

/**
 * 블록 b가 런들에 부여하는 글자 스타일 오버라이드 패치(4층 + 5층)를 산출한다.
 * 블록에 styleName도 textStyle도 없으면 undefined를 반환한다 (O(1) fast-path).
 */
export const resolveBlockTextStylePatch = (
  block: ParagraphBlockStyle | undefined,
  styles: readonly NamedStyleDefinition[] | undefined,
): Partial<TextStyle> | undefined => {
  if (!block) return undefined;
  const namedTs = block.styleName
    ? resolveNamedStyle(block.styleName, styles, "paragraph")?.textStyle
    : undefined;
  const localTs = definedFields(block.textStyle);
  const merged = mergeCoupledTextColorLayer(definedFields(namedTs), localTs);
  return Object.keys(merged).length > 0 ? merged : undefined;
};

/**
 * 편집 계층용: 블록 b의 기저(base) ParagraphStyle (1~4층: 프레임 effective + 블록 styleName).
 */
export const resolveBlockBaseParagraphStyle = (
  frameEffectivePs: ParagraphStyle,
  blockStyleName: string | undefined,
  styles: readonly NamedStyleDefinition[] | undefined,
): ParagraphStyle =>
  resolveBlockParagraphStyle(
    frameEffectivePs,
    blockStyleName ? { styleName: blockStyleName } : undefined,
    styles,
  );

/**
 * 편집 계층용: 블록 b의 기저(base) TextStyle (1~4층: 프레임 effective + 블록 styleName.textStyle).
 */
export const resolveBlockBaseTextStyle = (
  frameEffectiveTs: TextStyle,
  blockStyleName: string | undefined,
  styles: readonly NamedStyleDefinition[] | undefined,
): TextStyle => {
  if (!blockStyleName) return frameEffectiveTs;
  const namedTs = resolveNamedStyle(blockStyleName, styles, "paragraph")?.textStyle;
  return namedTs
    ? mergeCoupledTextColorLayer(frameEffectiveTs, definedFields(namedTs))
    : frameEffectiveTs;
};

/**
 * 블록(4~5층) + 런 문자 스타일(6층) + 런 직접 오버라이드(7층)를 병합해
 * 엔진 파싱 런(`_contents`)에 저장할 유효 인라인 스타일을 산출한다.
 */
export const resolveRunCharacterStyle = (
  characterStyleName: string | undefined,
  textInlineStyle: TextInlineStyle | undefined,
  styles: readonly NamedStyleDefinition[] | undefined,
  blockTextPatch?: Partial<TextStyle> | undefined,
): TextInlineStyle | undefined => {
  const charTextStyle = characterStyleName
    ? resolveNamedStyle(characterStyleName, styles, "character")?.textStyle
    : undefined;
  if (!blockTextPatch && !charTextStyle) return textInlineStyle;
  const merged: TextInlineStyle = mergeCoupledTextColorLayer(
    mergeCoupledTextColorLayer(
      blockTextPatch ? definedFields(blockTextPatch) : {},
      charTextStyle ? definedFields(charTextStyle) : undefined,
    ),
    textInlineStyle ? definedFields(textInlineStyle) : undefined,
  );
  return Object.keys(merged).length > 0 ? merged : undefined;
};

/**
 * 편집 계층용: 런의 기저(base) TextStyle (1~6층: 블록 유효 TextStyle + 런 characterStyleName.textStyle).
 */
export const resolveRunBaseTextStyle = (
  blockEffectiveTs: TextStyle,
  characterStyleName: string | undefined,
  styles: readonly NamedStyleDefinition[] | undefined,
): TextStyle => {
  if (!characterStyleName) return blockEffectiveTs;
  const charTs = resolveNamedStyle(characterStyleName, styles, "character")?.textStyle;
  return charTs
    ? mergeCoupledTextColorLayer(blockEffectiveTs, definedFields(charTs))
    : blockEffectiveTs;
};

/**
 * `ListStyleConfig`에서 `undefined` 필드를 제거하고 `markerStyle`을 정규화한다.
 */
export const cleanListStyle = (
  ls: ListStyleConfig | undefined,
): ListStyleConfig | undefined => {
  if (!ls) return undefined;
  if (ls.type === "none") return { type: "none" };
  const cleaned = definedFields(ls) as Record<string, unknown>;
  if (ls.level !== undefined) {
    cleaned.level = normalizeListLevel(ls.level);
  }
  if (ls.listName !== undefined) {
    const trimmed = ls.listName.trim();
    if (trimmed.length > 0) {
      cleaned.listName = trimmed;
    } else {
      delete cleaned.listName;
    }
  }
  if (ls.markerStyle !== undefined) {
    const ms = definedFields(ls.markerStyle);
    if (Object.keys(ms).length > 0) {
      cleaned.markerStyle = ms;
    } else {
      delete cleaned.markerStyle;
    }
  }
  return cleaned as ListStyleConfig;
};

/**
 * 두 `ListStyleConfig`의 정규화된 값 기준 깊은 동등 비교.
 */
export const areListStylesEqual = (
  a: ListStyleConfig | undefined,
  b: ListStyleConfig | undefined,
): boolean => {
  if (a === b) return true;
  const ca = cleanListStyle(a);
  const cb = cleanListStyle(b);
  if (!ca || !cb) return ca === cb;
  const keysA = Object.keys(ca);
  const keysB = Object.keys(cb);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (k === "markerStyle") {
      const ma = (ca.markerStyle ?? {}) as Record<string, unknown>;
      const mb = (cb.markerStyle ?? {}) as Record<string, unknown>;
      const mKeysA = Object.keys(ma);
      const mKeysB = Object.keys(mb);
      if (mKeysA.length !== mKeysB.length) return false;
      for (const mk of mKeysA) {
        if (ma[mk] !== mb[mk]) return false;
      }
      continue;
    }
    if ((ca as Record<string, unknown>)[k] !== (cb as Record<string, unknown>)[k]) return false;
  }
  return true;
};

/**
 * `ParagraphStyle` 단일 필드 값 비교 — 원시값은 `===`, 중첩 객체(`listStyle`, `hangingPunctuation`)는 깊은 비교.
 */
export const areParagraphFieldValuesEqual = (
  field: string,
  a: unknown,
  b: unknown,
): boolean => {
  if (a === b) return true;
  if (field === "listStyle") {
    return areListStylesEqual(
      a as ListStyleConfig | undefined,
      b as ListStyleConfig | undefined,
    );
  }
  if (field === "hangingPunctuation") {
    if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
      const ha = definedFields(a as Record<string, unknown>);
      const hb = definedFields(b as Record<string, unknown>);
      const ka = Object.keys(ha);
      const kb = Object.keys(hb);
      if (ka.length !== kb.length) return false;
      return ka.every((k) => (ha as Record<string, unknown>)[k] === (hb as Record<string, unknown>)[k]);
    }
    return false;
  }
  return false;
};

/**
 * 문단 필드 패치 적용 시 오버라이드를 제거(`delete`)해야 하는지 판별한다.
 * - `undefined` 전달 시 항상 제거(상속 복귀).
 * - `listStyle: { type: 'none' }`은 상위/기본 `listStyle`이 없을 때만 제거해 `omit-when-undefined`를 유지하고,
 *   상속된 `listStyle`이 존재할 때는 `{ type: 'none' }` 오버라이드를 보존해 목록 해제를 유지한다.
 */
export const shouldClearParagraphFieldOverride = (
  field: string,
  value: unknown,
  baseValue: unknown,
): boolean => {
  if (value === undefined) return true;
  if (
    field === "listStyle" &&
    (value as ListStyleConfig | undefined)?.type === "none" &&
    (baseValue === undefined || (baseValue as ListStyleConfig).type === "none")
  ) {
    return true;
  }
  return areParagraphFieldValuesEqual(field, value, baseValue);
};

/**
 * 단일 블록 엔트리에서 빈 paragraphStyle/textStyle 객체를 제거한다.
 */
export const cleanParagraphBlockStyle = (
  block: ParagraphBlockStyle | undefined,
): ParagraphBlockStyle => {
  if (!block) return {};
  const styleName = block.styleName && block.styleName.length > 0 ? block.styleName : undefined;
  const ps = definedFields(block.paragraphStyle);
  if (ps.listStyle !== undefined) {
    const cleanedLs = cleanListStyle(ps.listStyle);
    if (cleanedLs !== undefined) {
      ps.listStyle = cleanedLs;
    } else {
      delete ps.listStyle;
    }
  }
  const ts = definedFields(block.textStyle);
  return {
    ...(styleName !== undefined && { styleName }),
    ...(Object.keys(ps).length > 0 && { paragraphStyle: ps }),
    ...(Object.keys(ts).length > 0 && { textStyle: ts }),
  };
};

export const isParagraphBlockStyleEmpty = (block: ParagraphBlockStyle | undefined): boolean => {
  if (!block) return true;
  return (
    block.styleName === undefined &&
    (!block.paragraphStyle || Object.keys(definedFields(block.paragraphStyle)).length === 0) &&
    (!block.textStyle || Object.keys(definedFields(block.textStyle)).length === 0)
  );
};

/**
 * 문단 블록 스타일 배열을 정규화한다:
 * 1. 각 엔트리를 cleanParagraphBlockStyle로 정리.
 * 2. 후행 빈 엔트리(`{}`)를 모두 pop.
 * 3. 남은 배열이 비어 있으면 `undefined`를 반환 (omit-when-empty).
 */
export const normalizeParagraphBlocks = (
  paragraphs: readonly ParagraphBlockStyle[] | undefined,
): ParagraphBlockStyle[] | undefined => {
  if (!paragraphs || paragraphs.length === 0) return undefined;
  const cleaned = paragraphs.map((b) => cleanParagraphBlockStyle(b));
  while (cleaned.length > 0 && isParagraphBlockStyleEmpty(cleaned[cleaned.length - 1])) {
    cleaned.pop();
  }
  return cleaned.length > 0 ? cleaned : undefined;
};

/**
 * 줄의 유효 문단 뒤 여백(mm)을 반환한다.
 * `endOfBlock && !clampTruncated`인 줄만 `spaceAfter`를 소비한다.
 */
export const lineSpaceAfterMm = (
  line: { endOfBlock?: boolean; clampTruncated?: boolean; spaceAfter?: number } | undefined,
): number => (line?.endOfBlock && !line?.clampTruncated ? (line.spaceAfter ?? 0) : 0);

/**
 * 객체 키 순서에 무관한 구조적 동등성 비교 (`undefined` 프로퍼티는 미정의로 취급).
 */
export const areStructuredValuesEqual = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!areStructuredValuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime());
  }
  if (a instanceof RegExp || b instanceof RegExp) {
    return a instanceof RegExp && b instanceof RegExp && a.source === b.source && a.flags === b.flags;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size) return false;
    for (const v of a) {
      if (!b.has(v)) return false;
    }
    return true;
  }
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size) return false;
    for (const [k, v] of a) {
      if (!b.has(k) || !areStructuredValuesEqual(v, b.get(k))) return false;
    }
    return true;
  }
  if (typeof a === "object" && typeof b === "object") {
    const recA = a as Record<string, unknown>;
    const recB = b as Record<string, unknown>;
    const keysA = Object.keys(recA).filter((k) => recA[k] !== undefined);
    const keysB = Object.keys(recB).filter((k) => recB[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(recB, key)) return false;
      if (!areStructuredValuesEqual(recA[key], recB[key])) return false;
    }
    return true;
  }
  return false;
};

/**
 * 여러 문단 블록의 유효 `ParagraphStyle`에서 공통 필드(혼합되지 않은 필드)만 교집합으로 반환한다.
 */
export const intersectCommonParagraphStyle = (
  styles: readonly ParagraphStyle[],
): Partial<ParagraphStyle> => {
  const first = styles[0];
  if (first === undefined) return {};
  if (styles.length === 1) return { ...first };
  const common: Record<string, unknown> = {};
  for (const field of BLOCK_PARAGRAPH_STYLE_FIELDS) {
    common[field] = first[field];
  }
  common.verticalAlign = first.verticalAlign;
  for (let i = 1; i < styles.length; i++) {
    const ps = styles[i];
    if (ps === undefined) continue;
    for (const key of Object.keys(common)) {
      const a = common[key];
      const bv = ps[key as keyof ParagraphStyle];
      if (!areStructuredValuesEqual(a, bv)) {
        safeDeleteOwnProp(common, key);
      }
    }
  }
  return common as Partial<ParagraphStyle>;
};

/**
 * 기본 텍스트·문단 스타일에 각주용 명명 문단 스타일을 병합한 유효 각주 스타일을 반환한다.
 * `TextFrameEngine`과 `TableStoryEngine`이 단일 소스로 공유한다.
 */
export const resolveFootnoteEffectiveStylesFromBase = (
  baseTextStyle: TextStyle,
  baseParagraphStyle: ParagraphStyle,
  footnoteParagraphStyleName: string | undefined,
  namedStyles: readonly NamedStyleDefinition[] | undefined,
): { textStyle: TextStyle; paragraphStyle: ParagraphStyle } => {
  const namedFnStyle = footnoteParagraphStyleName
    ? resolveNamedStyle(footnoteParagraphStyleName, namedStyles, "paragraph")
    : undefined;
  return {
    textStyle: mergeCoupledTextColorLayer(
      baseTextStyle,
      definedFields(namedFnStyle?.textStyle),
    ),
    paragraphStyle: {
      ...baseParagraphStyle,
      ...definedFields(namedFnStyle?.paragraphStyle),
    },
  };
};
