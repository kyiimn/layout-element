import { BLOCK_PARAGRAPH_STYLE_FIELDS, TEXT_INLINE_STYLE_FIELDS } from "@/constants/defaults";
import { isParagraphBlockStyleEmpty, resolveBlockBaseParagraphStyle } from "@/engine/style-resolver";
import type { NamedStyleDefinition, NoteItemData, ParagraphStyle, TextInlineStyle, TextStyle } from "@/types";
import type { ParagraphStyleQueryResult, StyleQueryResult, TextRange } from "../core";
import {
  getBlockIndexAtPlainOffset,
  getBlockRangeForOffsets,
  inlineToPlain,
  resolveRunBaseStyleForOffset,
  type RunEntry,
} from "../run-map";

export type NoteStyleQueryContext = {
  note: NoteItemData;
  effectiveTextStyle: Partial<TextInlineStyle>;
  effectiveParagraphStyle: ParagraphStyle;
  documentStyles: readonly NamedStyleDefinition[] | undefined;
};

/**
 * 노트 본문 특정 오프셋의 삽입점 런 스타일과 런 엔트리를 해석한다.
 *
 * @param ctx - 노트 항목, 유효 각주 스타일, 문서 명명 스타일
 * @param noteOffset - 노트 평문 기준 커서 오프셋
 * @returns 삽입점 유효 인라인 스타일 및 해당 런 엔트리
 */
export const queryNoteRunStyleAt = (
  ctx: NoteStyleQueryContext,
  noteOffset: number,
): { style: Partial<TextInlineStyle>; entry: RunEntry | undefined } => {
  const { text, runMap } = inlineToPlain(ctx.note.content);
  const prevIsChar = noteOffset > 0 && text[noteOffset - 1] !== "\n";
  const probe = prevIsChar ? noteOffset - 1 : noteOffset;
  const last = runMap[runMap.length - 1];
  const entry = runMap.find((e) => e.start <= probe && probe < e.end)
    ?? (last !== undefined && probe === last.end && probe > 0 ? last : undefined);
  const runBase = resolveRunBaseStyleForOffset(
    ctx.effectiveTextStyle as TextStyle,
    ctx.note.paragraphs,
    ctx.documentStyles,
    text,
    { start: probe, ...(entry?.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }) },
  );
  return { style: { ...runBase, ...(entry?.style ?? {}) }, entry };
};

/**
 * 노트 본문 선택 범위의 공통 인라인 스타일을 계산한다.
 *
 * @param ctx - 노트 항목, 유효 각주 스타일, 문서 명명 스타일
 * @param start - 선택 시작 오프셋
 * @param end - 선택 끝 오프셋
 * @returns 공통 인라인 스타일
 */
export const queryNoteCommonStyle = (
  ctx: NoteStyleQueryContext,
  start: number,
  end: number,
): StyleQueryResult => {
  if (end <= start) return { textStyle: { ...ctx.effectiveTextStyle } };
  const { text: plain, runMap } = inlineToPlain(ctx.note.content);
  const common: Partial<Record<string, string | number | boolean>> = {};
  let first = true;
  for (const entry of runMap) {
    if (entry.end <= start) continue;
    if (entry.start >= end) break;
    const runBase = resolveRunBaseStyleForOffset(
      ctx.effectiveTextStyle as TextStyle,
      ctx.note.paragraphs,
      ctx.documentStyles,
      plain,
      { start: Math.max(entry.start, start), ...(entry.characterStyleName !== undefined && { characterStyleName: entry.characterStyleName }) },
    );
    const eff: Partial<TextInlineStyle> = { ...runBase, ...(entry.style ?? {}) };
    for (const field of TEXT_INLINE_STYLE_FIELDS) {
      const val = eff[field];
      if (first) {
        if (val !== undefined) common[field] = val;
      } else if (common[field] !== val) {
        delete common[field];
      }
    }
    first = false;
  }
  if (first) return { textStyle: { ...ctx.effectiveTextStyle } };
  return { textStyle: { ...common } as Partial<TextInlineStyle> };
};

/**
 * 노트 본문 범위의 공통 문단 스타일과 문단 스타일 이름을 계산한다.
 *
 * @param ctx - 노트 항목, 유효 각주 스타일, 문서 명명 스타일
 * @param range - 조회할 평문 오프셋 범위
 * @returns 공통 문단 스타일 및 스타일 이름(혼합 시 null)
 */
export const queryNoteParagraphStyle = (
  ctx: NoteStyleQueryContext,
  range: TextRange,
): ParagraphStyleQueryResult => {
  const plain = inlineToPlain(ctx.note.content).text;
  const startBlock = getBlockIndexAtPlainOffset(plain, range.start);
  const endBlock = range.end > range.start
    ? getBlockIndexAtPlainOffset(plain, range.end - 1)
    : startBlock;
  const getEffectiveBlockPara = (b: number): ParagraphStyle => {
    const blk = ctx.note.paragraphs?.[b];
    const basePs = resolveBlockBaseParagraphStyle(
      ctx.effectiveParagraphStyle,
      blk?.styleName,
      ctx.documentStyles,
    );
    return { ...basePs, ...(blk?.paragraphStyle ?? {}) };
  };
  const firstPs = getEffectiveBlockPara(startBlock);
  const firstStyleName = ctx.note.paragraphs?.[startBlock]?.styleName ?? null;
  if (startBlock === endBlock) {
    return { paragraphStyle: firstPs, styleName: firstStyleName };
  }
  const common: Partial<Record<string, unknown>> = {};
  for (const field of BLOCK_PARAGRAPH_STYLE_FIELDS) {
    common[field] = firstPs[field];
  }
  common.verticalAlign = firstPs.verticalAlign;
  let sameName = true;
  for (let b = startBlock + 1; b <= endBlock; b++) {
    if ((ctx.note.paragraphs?.[b]?.styleName ?? null) !== firstStyleName) sameName = false;
    const ps = getEffectiveBlockPara(b);
    for (const key of Object.keys(common)) {
      const a = common[key];
      const bv = ps[key as keyof ParagraphStyle];
      if (key === "hangingPunctuation" ? JSON.stringify(a) !== JSON.stringify(bv) : a !== bv) {
        delete common[key];
      }
    }
  }
  return {
    paragraphStyle: common as Partial<ParagraphStyle>,
    styleName: sameName ? firstStyleName : null,
  };
};

export type NoteCurrentStyleResult = {
  textStyle: TextStyle;
  paragraphStyle: ParagraphStyle;
  paragraphStyleName: string | null;
  paragraphStyleNameMixed: boolean;
  paragraphStyleNameOverride: boolean;
  characterStyleName: string | null;
  characterStyleNameMixed: boolean;
  characterStyleNameOverride: boolean;
};

/**
 * 노트 커서/선택의 전체 표면 스타일(`CurrentStyle` 페이로드)을 계산한다.
 *
 * `NoteTextSurface`와 `EditManager._noteCurrentStyle`이 동일한 캐스케이드·혼합·
 * 오버라이드 규칙을 공유하도록 단일화한 함수다.
 *
 * @param ctx - 노트 항목, 유효 각주 스타일, 문서 명명 스타일
 * @param noteOffset - 현재 커서 오프셋
 * @param selection - 현재 선택 범위(없으면 null)
 * @returns `CurrentStyle` 호환 스타일 요약 객체
 */
export const queryNoteCurrentStyle = (
  ctx: NoteStyleQueryContext,
  noteOffset: number,
  selection: TextRange | null,
): NoteCurrentStyleResult => {
  const { text, runMap } = inlineToPlain(ctx.note.content);
  const getBlockInfo = (b: number): { name: string | null; hasOverride: boolean; effective: ParagraphStyle } => {
    const blk = ctx.note.paragraphs?.[b];
    const basePs = resolveBlockBaseParagraphStyle(
      ctx.effectiveParagraphStyle,
      blk?.styleName,
      ctx.documentStyles,
    );
    return {
      name: blk?.styleName ?? null,
      hasOverride: !isParagraphBlockStyleEmpty({ paragraphStyle: blk?.paragraphStyle, textStyle: blk?.textStyle }),
      effective: { ...basePs, ...(blk?.paragraphStyle ?? {}) },
    };
  };

  if (selection !== null && selection.start < selection.end) {
    const start = Math.max(0, Math.min(selection.start, selection.end));
    const end = Math.min(text.length, Math.max(selection.start, selection.end));
    const commonText = queryNoteCommonStyle(ctx, start, end).textStyle;
    let firstRun = true;
    let cFirstName: string | null = null;
    let cMixed = false;
    let cHasOverride = false;
    for (const entry of runMap) {
      if (entry.end <= start) continue;
      if (entry.start >= end) break;
      const name = entry.characterStyleName ?? null;
      if (firstRun) {
        cFirstName = name;
      } else if (!cMixed && name !== cFirstName) {
        cMixed = true;
        cFirstName = null;
      }
      if (entry.style && Object.keys(entry.style).length > 0) cHasOverride = true;
      firstRun = false;
    }

    const { startBlock, endBlock } = getBlockRangeForOffsets(text, start, end);
    const paraResult = queryNoteParagraphStyle(ctx, { start, end });
    const firstBlk = getBlockInfo(startBlock);
    let pMixed = false;
    let pHasOverride = firstBlk.hasOverride;
    for (let b = startBlock + 1; b <= endBlock; b++) {
      const cur = getBlockInfo(b);
      if (!pMixed && cur.name !== firstBlk.name) pMixed = true;
      if (cur.hasOverride) pHasOverride = true;
    }

    return {
      textStyle: commonText as TextStyle,
      paragraphStyle: paraResult.paragraphStyle as ParagraphStyle,
      paragraphStyleName: paraResult.styleName,
      paragraphStyleNameMixed: pMixed,
      paragraphStyleNameOverride: pMixed ? false : pHasOverride,
      characterStyleName: cMixed ? null : cFirstName,
      characterStyleNameMixed: cMixed,
      characterStyleNameOverride: cMixed ? false : cHasOverride,
    };
  }

  const caret = Math.min(noteOffset, text.length);
  const runAt = queryNoteRunStyleAt(ctx, caret);
  const blockIdx = getBlockIndexAtPlainOffset(text, caret);
  const blkInfo = getBlockInfo(blockIdx);
  const prevIsChar = caret > 0 && text[caret - 1] !== "\n";
  const cName = prevIsChar ? (runAt.entry?.characterStyleName ?? null) : null;
  const cOverride = prevIsChar && runAt.entry?.style !== undefined && Object.keys(runAt.entry.style).length > 0;
  return {
    textStyle: runAt.style as TextStyle,
    paragraphStyle: blkInfo.effective,
    paragraphStyleName: blkInfo.name,
    paragraphStyleNameMixed: false,
    paragraphStyleNameOverride: blkInfo.hasOverride,
    characterStyleName: cName,
    characterStyleNameMixed: false,
    characterStyleNameOverride: cOverride,
  };
};
