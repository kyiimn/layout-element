import type {
  ListStyleConfig,
  NamedStyleDefinition,
  ParagraphBlockStyle,
  ParagraphStyle,
  TextStyle,
} from "@/types";
import { BLOCK_PARAGRAPH_STYLE_FIELDS } from "@/constants/defaults";
import { normalizeListLevel } from "@/engine/list-numbering";
import { COUPLED_TEXT_COLOR_CHANNELS, mergeCoupledTextColorLayer } from "@/engine/text-color-inheritance";
import {
  areParagraphFieldValuesEqual,
  resolveBlockBaseParagraphStyle,
  shouldClearParagraphFieldOverride,
} from "@/engine/style-resolver";
import {
  deleteRangeFromRunMap,
  getBlockIndexAtPlainOffset,
  getBlockRangeForOffsets,
  getBlockRangesFromPlain,
  resolveNextParagraphStyleName,
  type RunEntry,
  type RunMap,
} from "../run-map";

/**
 * 문단 스타일 명령의 순수 블록 조작.
 *
 * 본문·각주 표면이 공유하는 "문단 블록 배열에 [startBlock..endBlock] 오버레이를
 * 적용"하는 단일 소스다. 문단 경계 산정(`getBlockRangeForOffsets`·`getBlockIndexAtPlainOffset`)
 * 은 run-map이 소유하고, 이 모듈은 그 경계 위에 스타일 patch·명명 스타일을 적용하는
 * 배열 변환을 소유한다. 원본 블록을 변이하지 않는다.
 */

/**
 * `[startBlock..endBlock]` 블록에 오버레이를 적용한 새 문단 블록 배열을 만든다.
 *
 * @param existing - 기존 문단 블록 배열
 * @param totalBlocks - 전체 문단 블록 수
 * @param startBlock - 시작 블록 인덱스
 * @param endBlock - 끝 블록 인덱스
 * @param overlay - 대상 블록에 적용할 변이 콜백
 * @returns 새 문단 블록 배열
 */
export const applyParagraphBlockOverlay = (
  existing: readonly ParagraphBlockStyle[] | undefined,
  totalBlocks: number,
  startBlock: number,
  endBlock: number,
  overlay: (block: ParagraphBlockStyle) => void,
): ParagraphBlockStyle[] => {
  const src = existing ?? [];
  const arr: ParagraphBlockStyle[] = [];
  for (let i = 0; i < totalBlocks; i++) {
    const block = src[i] ? { ...src[i] } : {};
    if (i >= startBlock && i <= endBlock) overlay(block);
    arr.push(block);
  }
  return arr;
};

export type BackspaceListStyleAction =
  | { action: "outdent"; listStyle: NonNullable<ParagraphStyle["listStyle"]> }
  | { action: "clear" };

/**
 * 블록 시작 위치에서 Backspace 입력 시 적용할 목록 스타일 해제/내어쓰기 동작을 계산한다.
 *
 * @param listStyle - 현재 블록의 유효 목록 스타일
 * @returns level > 0이면 level 감소 동작, level 0이면 listStyle 해제 동작, 목록이 아니면 null
 * @throws 없음
 */
export const resolveBackspaceListStylePatch = (
  listStyle: ParagraphStyle["listStyle"],
): BackspaceListStyleAction | null => {
  if (listStyle === undefined) return null;
  if ((listStyle.level ?? 0) > 0) {
    return {
      action: "outdent",
      listStyle: {
        ...listStyle,
        level: normalizeListLevel((listStyle.level ?? 0) - 1),
      },
    };
  }
  return { action: "clear" };
};

/**
 * 명명 문단 스타일 상속과 `type: 'none'` 해제를 반영한 블록의 유효 목록 스타일을 반환한다.
 *
 * @param effectiveParagraphStyle - 상위 유효 문단 스타일
 * @param block - 대상 문단 블록
 * @param styles - 문서 명명 스타일 목록
 * @returns 유효 목록 스타일(없거나 해제되었으면 undefined)
 */
export const resolveEffectiveBlockListStyle = (
  effectiveParagraphStyle: ParagraphStyle,
  block: ParagraphBlockStyle | undefined,
  styles: readonly NamedStyleDefinition[] | undefined,
): ParagraphStyle["listStyle"] => {
  const basePs = resolveBlockBaseParagraphStyle(
    effectiveParagraphStyle,
    block?.styleName,
    styles,
  );
  const resolved = block?.paragraphStyle?.listStyle ?? basePs.listStyle;
  return resolved?.type === "none" ? undefined : resolved;
};

/**
 * 상속된 목록 스타일이 있을 때 `{ type: 'none' }` 승격, 없으면 키 제거를 계산한다.
 *
 * @param baseParagraphStyle - 명명 스타일 상속 후 기본 문단 스타일
 * @param currentBlockParagraphStyle - 현재 블록의 로컬 문단 스타일
 * @returns 목록 해제 반영 후 문단 스타일 패치
 */
export const computeClearedBlockListStylePatch = (
  baseParagraphStyle: ParagraphStyle,
  currentBlockParagraphStyle: Partial<ParagraphStyle> | undefined,
): Partial<ParagraphStyle> => {
  const next: Partial<ParagraphStyle> = { ...(currentBlockParagraphStyle ?? {}) };
  if (baseParagraphStyle.listStyle !== undefined && baseParagraphStyle.listStyle.type !== "none") {
    next.listStyle = { type: "none" };
  } else {
    delete next.listStyle;
  }
  return next;
};

/**
 * 선택 범위 또는 커서 오프셋이 속한 문단 블록 범위(`[startBlock..endBlock]`)를 계산한다.
 *
 * @param plain - 전체 평문 텍스트
 * @param offset - 현재 커서 오프셋
 * @param selection - 정규화된 선택 범위 (없거나 접혀 있으면 null)
 * @returns 시작/끝 블록 인덱스와 전체 블록 수
 */
const normalizePlainSelection = (
  selection: { start: number; end: number } | null,
): { start: number; end: number } | null => {
  if (selection === null || selection.start === selection.end) return null;
  return {
    start: Math.min(selection.start, selection.end),
    end: Math.max(selection.start, selection.end),
  };
};

export const resolveTargetBlockRange = (
  plain: string,
  offset: number,
  selection: { start: number; end: number } | null,
): { startBlock: number; endBlock: number; totalBlocks: number } => {
  const totalBlocks = plain.split("\n").length;
  const norm = normalizePlainSelection(selection);
  if (norm !== null) {
    return { ...getBlockRangeForOffsets(plain, norm.start, norm.end), totalBlocks };
  }
  const b = getBlockIndexAtPlainOffset(plain, offset);
  return { startBlock: b, endBlock: b, totalBlocks };
};

/**
 * `[startBlock..endBlock]` 블록들에 `startStyleName`부터 `nextStyle` 체인을 순차 적용한다.
 * 각 블록의 로컬 오버라이드는 초기화하고 `styleName`만 설정한다.
 *
 * @param existing - 기존 문단 블록 배열
 * @param totalBlocks - 전체 문단 블록 수
 * @param startBlock - 시작 블록 인덱스
 * @param endBlock - 끝 블록 인덱스
 * @param startStyleName - 시작 명명 스타일 이름
 * @param styles - 문서 명명 스타일 목록
 * @returns 갱신된 문단 블록 배열
 */
export const applyStyleNameThenNextToBlocks = (
  existing: readonly ParagraphBlockStyle[] | undefined,
  totalBlocks: number,
  startBlock: number,
  endBlock: number,
  startStyleName: string,
  styles: readonly NamedStyleDefinition[] | undefined,
): ParagraphBlockStyle[] => {
  const arr = applyParagraphBlockOverlay(existing, totalBlocks, startBlock, endBlock, () => {});
  let currName = startStyleName;
  for (let b = startBlock; b <= endBlock; b++) {
    arr[b] = { styleName: currName };
    currName = resolveNextParagraphStyleName(styles, currName) ?? currName;
  }
  return arr;
};

/**
 * `[startBlock..endBlock]` 블록들의 목록 들여쓰기 깊이(`listStyle.level`)를 증감한다.
 *
 * @param blocks - 복제된 문단 블록 배열 (제자리 갱신)
 * @param startBlock - 시작 블록 인덱스
 * @param endBlock - 끝 블록 인덱스
 * @param delta - 레벨 증감량 (+1 또는 -1)
 * @param effectiveParagraphStyle - 상위 유효 문단 스타일
 * @param styles - 문서 명명 스타일 목록
 * @returns 하나 이상의 블록이 변경되었으면 true
 */
export const indentListInBlocks = (
  blocks: ParagraphBlockStyle[],
  startBlock: number,
  endBlock: number,
  delta: 1 | -1,
  effectiveParagraphStyle: ParagraphStyle,
  styles: readonly NamedStyleDefinition[] | undefined,
): boolean => {
  let changed = false;
  for (let b = startBlock; b <= endBlock; b++) {
    const curBlk = blocks[b];
    if (!curBlk) continue;
    const curLs = resolveEffectiveBlockListStyle(effectiveParagraphStyle, curBlk, styles);
    if (curLs === undefined) continue;
    const nextLevel = normalizeListLevel((curLs.level ?? 0) + delta);
    if (nextLevel === (curLs.level ?? 0)) continue;
    const basePs = resolveBlockBaseParagraphStyle(
      effectiveParagraphStyle,
      curBlk.styleName,
      styles,
    );
    const nextBlockPs: Partial<ParagraphStyle> = { ...(curBlk.paragraphStyle ?? {}) };
    const nextLs = { ...curLs, level: nextLevel };
    if (areParagraphFieldValuesEqual("listStyle", nextLs, basePs.listStyle)) {
      delete nextBlockPs.listStyle;
    } else {
      nextBlockPs.listStyle = nextLs;
    }
    blocks[b] = { ...curBlk, paragraphStyle: nextBlockPs };
    changed = true;
  }
  return changed;
};

/**
 * 문자 스타일 오버라이드 제거 대상 범위를 계산한다.
 * 선택이 있으면 선택 범위를, 없으면 `offset - 1`의 런(동일 `characterStyleName` 인접 런 포함)을 반환한다.
 *
 * @param plain - 전체 평문 텍스트
 * @param runMap - 현재 런 맵
 * @param offset - 현재 커서 오프셋
 * @param selection - 정규화된 선택 범위 (없거나 접혀 있으면 null)
 * @returns 제거 대상 `[start, end)` 범위, 대상이 없으면 null
 */
export const resolveClearCharacterStyleOverrideRange = (
  plain: string,
  runMap: readonly RunEntry[],
  offset: number,
  selection: { start: number; end: number } | null,
): { start: number; end: number } | null => {
  const norm = normalizePlainSelection(selection);
  if (norm !== null) {
    return norm;
  }
  if (offset <= 0 || plain[offset - 1] === "\n") return null;
  const targetIdx = runMap.findIndex((e) => e.start <= offset - 1 && offset - 1 < e.end);
  if (targetIdx < 0) return null;
  const targetEntry = runMap[targetIdx];
  if (!targetEntry) return null;
  let rangeStart = targetEntry.start;
  let rangeEnd = targetEntry.end;
  if (targetEntry.characterStyleName !== undefined) {
    for (let i = targetIdx - 1; i >= 0; i--) {
      const prev = runMap[i];
      if (!prev || prev.end !== rangeStart || prev.characterStyleName !== targetEntry.characterStyleName) break;
      rangeStart = prev.start;
    }
    for (let i = targetIdx + 1; i < runMap.length; i++) {
      const next = runMap[i];
      if (!next || next.start !== rangeEnd || next.characterStyleName !== targetEntry.characterStyleName) break;
      rangeEnd = next.end;
    }
  }
  return rangeEnd > rangeStart ? { start: rangeStart, end: rangeEnd } : null;
};

/**
 * 문단 스타일 오버라이드 제거 시 인라인 런 오버라이드를 지울 평문 범위를 계산한다.
 * 선택이 있으면 선택 범위만, 없으면 `[startBlock..endBlock]` 전체 범위를 반환한다.
 *
 * @param plain - 전체 평문 텍스트
 * @param startBlock - 시작 블록 인덱스
 * @param endBlock - 끝 블록 인덱스
 * @param selection - 정규화된 선택 범위 (없거나 접혀 있으면 null)
 * @returns 인라인 오버라이드 제거 `[start, end)` 범위
 */
export const resolveClearParagraphOverrideInlineRange = (
  plain: string,
  startBlock: number,
  endBlock: number,
  selection: { start: number; end: number } | null,
): { start: number; end: number } => {
  const norm = normalizePlainSelection(selection);
  if (norm !== null) {
    return norm;
  }
  const blockRanges = getBlockRangesFromPlain(plain);
  return {
    start: blockRanges[startBlock]?.start ?? 0,
    end: blockRanges[endBlock]?.end ?? plain.length,
  };
};

/**
 * 스타일 재정의(Redefine Style)용 로컬 오버라이드 패치를 추출한다.
 *
 * @param params - 대상 유형, 스타일 이름·혼합·오버라이드 여부, 평문·런맵·커서/선택·블록 정보
 * @returns 재정의 패치 페이로드, 추출 불가 시 null
 */
export const extractStyleOverridePayload = (params: {
  targetType: "paragraph" | "character";
  styleName: string | null | undefined;
  mixed: boolean | undefined;
  override: boolean | undefined;
  plain: string;
  runMap: readonly RunEntry[];
  offset: number;
  selection: { start: number; end: number } | null;
  baseTextStyle?: Partial<TextStyle>;
  baseParagraphStyle?: Partial<ParagraphStyle>;
  block?: ParagraphBlockStyle;
  startBlock: number;
}): {
  targetType: "paragraph" | "character";
  styleName: string;
  textStylePatch: Partial<TextStyle>;
  paragraphStylePatch: Partial<ParagraphStyle>;
} | null => {
  const { styleName, mixed, override, plain, runMap, offset, selection } = params;
  if (!styleName || mixed || !override) return null;

  if (params.targetType === "character") {
    const norm = normalizePlainSelection(selection);
    const start = norm !== null ? norm.start : Math.max(0, offset - 1);
    const end = norm !== null ? norm.end : Math.min(plain.length, start + 1);
    const matchingEntries = runMap.filter((entry) => entry.end > start && entry.start < end);
    const textStylePatch: Partial<TextStyle> = {};
    if (matchingEntries.length > 0) {
      const firstStyle = matchingEntries[0]?.style ?? {};
      for (const [key, val] of Object.entries(firstStyle)) {
        if (val === undefined) continue;
        if (matchingEntries.every((e) => (e.style as Record<string, unknown> | undefined)?.[key] === val)) {
          (textStylePatch as Record<string, unknown>)[key] = val;
        }
      }
      for (const [colorKey, tintKey, opKey] of COUPLED_TEXT_COLOR_CHANNELS) {
        const anyHasExplicitColor = matchingEntries.some((e) => {
          const c = (e.style as Record<string, unknown> | undefined)?.[colorKey];
          return typeof c === "string" && c.trim() !== "";
        });
        if (anyHasExplicitColor && (textStylePatch as Record<string, unknown>)[colorKey] === undefined) {
          delete (textStylePatch as Record<string, unknown>)[tintKey];
          delete (textStylePatch as Record<string, unknown>)[opKey];
        }
      }
    }
    return { targetType: "character", styleName, textStylePatch, paragraphStylePatch: {} };
  }

  let textStylePatch: Partial<TextStyle> = mergeCoupledTextColorLayer(
    params.baseTextStyle ?? {},
    params.block?.textStyle,
  );
  const paragraphStylePatch: Partial<ParagraphStyle> = {
    ...(params.baseParagraphStyle ?? {}),
    ...(params.block?.paragraphStyle ?? {}),
  };
  const blockRange = getBlockRangesFromPlain(plain)[params.startBlock];
  if (blockRange) {
    for (const entry of runMap) {
      if (entry.end <= blockRange.start || entry.start >= blockRange.end) continue;
      if (entry.characterStyleName === undefined && entry.style && Object.keys(entry.style).length > 0) {
        textStylePatch = mergeCoupledTextColorLayer(textStylePatch, entry.style);
      }
    }
  }
  return { targetType: "paragraph", styleName, textStylePatch, paragraphStylePatch };
};

/**
 * 문단 블록에 문단 스타일 patch를 오버레이하며, 상속된 기본 스타일과 동일한 필드는 오버라이드에서 제거한다.
 * 본문 표면과 각주 표면이 공유한다.
 *
 * @param block - 대상 문단 블록
 * @param patch - 적용할 문단 스타일 패치
 * @param effectiveParagraphStyle - 프레임/각주의 유효 문단 스타일
 * @param styles - 문서 명명 스타일 목록
 */
export const applyParagraphStyleOverridePatch = (
  block: ParagraphBlockStyle,
  patch: Partial<ParagraphStyle>,
  effectiveParagraphStyle: ParagraphStyle,
  styles: readonly NamedStyleDefinition[] | undefined,
): void => {
  const basePs = resolveBlockBaseParagraphStyle(effectiveParagraphStyle, block.styleName, styles);
  const nextBlockPs: Partial<ParagraphStyle> = { ...(block.paragraphStyle ?? {}) };
  for (const field of BLOCK_PARAGRAPH_STYLE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(patch, field)) continue;
    const value = patch[field];
    if (shouldClearParagraphFieldOverride(field, value, basePs[field])) {
      delete (nextBlockPs as Record<string, unknown>)[field];
    } else {
      (nextBlockPs as Record<string, unknown>)[field] = value;
    }
  }
  block.paragraphStyle = nextBlockPs;
};

/**
 * Enter 키 처리 결과 — 빈 목록 블록 탈출 또는 개행 삽입(`nextStyleName` 포함).
 */
export type EnterActionResolution =
  | { kind: "exitList"; blockIndex: number; blockStart: number }
  | {
      kind: "insertNewline";
      replaceStart: number;
      replaceEnd: number;
      nextStyleName: string | undefined;
    };

/**
 * Enter 키 입력 시 빈 목록 블록 탈출 여부와 다음 블록의 `nextStyleName`을 해석한다.
 * 본문과 각주 어댑터가 공유한다.
 *
 * @param params - 평문, 선택 범위, 커서 오프셋, 문단 블록, 유효 스타일, 문서 스타일 맵
 * @returns 목록 탈출 또는 개행 삽입 액션
 */
export const resolveEnterAction = (params: {
  plain: string;
  offset: number;
  selection: { start: number; end: number } | null;
  blocks: readonly ParagraphBlockStyle[] | undefined;
  effectiveParagraphStyle: ParagraphStyle;
  styles: readonly NamedStyleDefinition[] | undefined;
  fallbackStyleName?: string;
}): EnterActionResolution => {
  const { plain, offset, selection, blocks, effectiveParagraphStyle, styles, fallbackStyleName } = params;
  const norm = normalizePlainSelection(selection);
  const hasSelection = norm !== null;
  const replaceStart = norm !== null ? Math.max(0, norm.start) : offset;
  const replaceEnd = norm !== null ? Math.min(plain.length, norm.end) : offset;
  const blockRanges = getBlockRangesFromPlain(plain);

  if (!hasSelection) {
    const blockIdx = getBlockIndexAtPlainOffset(plain, replaceStart);
    const blockRange = blockRanges[blockIdx];
    const block = blocks?.[blockIdx];
    const resolvedLs = resolveEffectiveBlockListStyle(effectiveParagraphStyle, block, styles);
    if (blockRange !== undefined && blockRange.start === blockRange.end && resolvedLs !== undefined) {
      return { kind: "exitList", blockIndex: blockIdx, blockStart: blockRange.start };
    }
  }

  const endBlockIdx = getBlockIndexAtPlainOffset(plain, replaceEnd);
  const blockEnd = blockRanges[endBlockIdx]?.end;
  let nextStyleName: string | undefined;
  if (blockEnd !== undefined && replaceEnd === blockEnd) {
    const startBlockIdx = getBlockIndexAtPlainOffset(plain, replaceStart);
    const currentStyleName = blocks?.[startBlockIdx]?.styleName ?? fallbackStyleName;
    if (currentStyleName !== undefined) {
      nextStyleName = resolveNextParagraphStyleName(styles, currentStyleName);
    }
  }

  return {
    kind: "insertNewline",
    replaceStart,
    replaceEnd,
    nextStyleName,
  };
};

/**
 * Backspace / Delete 키 처리 결과 — 본문·각주 컨트롤러가 공유하는 삭제 대상 해석.
 */
export type DeleteKeyAction =
  | { kind: "selection"; start: number; end: number }
  | { kind: "listPatch"; blockIndex: number; blockStart: number; patch: BackspaceListStyleAction }
  | { kind: "noop" }
  | { kind: "range"; start: number; end: number };

/**
 * Backspace / Delete 키 입력 시 선택 삭제, 빈 블록 앞 목록 해제/내어쓰기,
 * 원자 토큰 경계 확장 삭제 중 어느 동작을 수행할지 해석한다.
 */
export const resolveDeleteKeyAction = (params: {
  key: "backspace" | "delete";
  plain: string;
  offset: number;
  selection: { start: number; end: number } | null;
  prevRuns: RunMap;
  resolveBlockListStyle: (blockIndex: number) => ListStyleConfig | undefined;
}): DeleteKeyAction => {
  const { key, plain, offset, selection, prevRuns, resolveBlockListStyle } = params;
  if (selection !== null && selection.start !== selection.end) {
    const start = Math.max(0, Math.min(selection.start, selection.end));
    const end = Math.min(plain.length, Math.max(selection.start, selection.end));
    if (start < end) {
      return { kind: "selection", start, end };
    }
  }

  if (key === "backspace") {
    const blockRanges = getBlockRangesFromPlain(plain);
    const curBlockIdx = getBlockIndexAtPlainOffset(plain, offset);
    const curBlockRange = blockRanges[curBlockIdx];
    const curBlockLs = resolveBlockListStyle(curBlockIdx);
    const listPatch =
      curBlockRange !== undefined && offset === curBlockRange.start
        ? resolveBackspaceListStylePatch(curBlockLs)
        : null;
    if (listPatch !== null && curBlockRange !== undefined) {
      return { kind: "listPatch", blockIndex: curBlockIdx, blockStart: curBlockRange.start, patch: listPatch };
    }
    if (offset <= 0) {
      return { kind: "noop" };
    }
    const { adjustedDelStart, adjustedDelEnd } = deleteRangeFromRunMap(prevRuns, offset - 1, offset);
    return adjustedDelStart < adjustedDelEnd
      ? { kind: "range", start: adjustedDelStart, end: adjustedDelEnd }
      : { kind: "noop" };
  }

  if (offset >= plain.length) {
    return { kind: "noop" };
  }
  const { adjustedDelStart, adjustedDelEnd } = deleteRangeFromRunMap(prevRuns, offset, offset + 1);
  return adjustedDelStart < adjustedDelEnd
    ? { kind: "range", start: adjustedDelStart, end: adjustedDelEnd }
    : { kind: "noop" };
};
