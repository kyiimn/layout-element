import { CURSOR_WIDTH_PX } from "@/constants/defaults";
import { resolveTextFramePpm } from "@/utils/resolve-paragraph-ppm";
import { clientToFrameLocalMm, resolveNoteHitFromClientPoint } from "@/utils/note-band-routing";
import {
  enumerateFootnoteEmptyLines,
  enumerateFootnoteGlyphs,
  enumerateTableFootnoteEmptyLines,
  enumerateTableFootnoteGlyphs,
  footnotePrefixLength,
  getFootnoteBandInclusion,
  getFootnoteCaretRect,
  getTableFootnoteBandInclusion,
  getTableFootnoteCaretRect,
  groupFootnoteGlyphsIntoLines,
  groupFootnoteGlyphsIntoUnderlineBands,
  resolveFootnoteLineBounds,
  resolveFootnoteTypingBias,
  resolveTableFootnoteTypingBias,
  type FootnoteGlyph,
} from "@/engine/footnote-layout";
import {
  findWordBoundaries,
  type CursorBias,
  type CursorRect,
  type EditableTextSurface,
  type LogicalLine,
  type ParagraphStyleQueryResult,
  type SelectionRect,
  type StyleQueryResult,
  type SurfaceHit,
  type SurfaceHost,
  type TextRange,
  type ViewportPoint,
} from "../core";
import {
  deleteRangeFromRunMap,
  getBlockIndexAtPlainOffset,
  getBlockRangesFromPlain,
  inlineToPlain,
  runMapFromContent,
  snapOffsetOutsideAtomicToken,
} from "../run-map";
import { replaceTextInRange } from "../find-replace";
import {
  queryNoteCommonStyle,
  queryNoteParagraphStyle,
  queryNoteRunStyleAt,
  type NoteStyleQueryContext,
} from "./note-style-query";
import type { ParagraphStyle, TextInlineStyle } from "@/types/style";
import type { EditManager, NoteBlockCoverage, NoteEditHost } from "../edit-manager";

/** 커버리지별 glyph 슬라이스 — 선택 밴드·조합 밑줄 오버레이의 공유 입력. */
export type CoveredGlyphSlice = {
  frameElement: NoteEditHost;
  glyphs: FootnoteGlyph[];
  /** 프레임 로컬 mm 원점 보정 (스트림 채널은 표 요소 원점) */
  offset: { left: number; top: number };
  ppm: number;
};

/** 조합 밑줄 한 줄의 px 좌표 (프레임 로컬). */
export type UnderlineRect = {
  left: number;
  top: number;
  width: number;
};

/** 표면 어댑터가 매니저·세션에서 요구하는 최소 조회 훅. */
export type NoteTextSurfaceDeps = {
  manager: EditManager;
  footnoteId: string;
  coverageForOffset: (offset: number) => NoteBlockCoverage | null;
  plainText: () => string;
};

/** 각주 표면 어댑터 — `EditableTextSurface` + 오버레이/내비게이션이 쓰는 기하 조회. */
export type NoteTextSurface = EditableTextSurface & {
  selectionRectsByCoverage(
    start: number,
    end: number,
  ): Array<{ frameElement: NoteEditHost; rects: SelectionRect[] }>;
  compositionUnderlineRectsByCoverage(
    start: number,
    end: number,
  ): Array<{ frameElement: NoteEditHost; rects: UnderlineRect[] }>;
  coveredGlyphSlices(start: number, end: number): CoveredGlyphSlice[];
  typingBoundaryBias(offset: number): CursorBias;
  hitTestClamped(point: ViewportPoint): SurfaceHit | null;
  replaceRangeResolved(
    start: number,
    end: number,
    text: string,
    insertStyle?: Partial<TextInlineStyle>,
  ): { adjStart: number; committed: boolean };
};

/**
 * 각주 커버리지·엔진 기하를 소비해 `EditableTextSurface` 계약을 구현한다.
 *
 * 컨트롤러는 이벤트·세션 수명·오버레이만 소유하고, 논리 텍스트 조회·오프셋 환산·
 * 기하 rect 산출은 이 어댑터가 단일 소스로 제공한다(Part IX §1 — 얇은 어댑터).
 *
 * @param deps - 매니저·노트 id·커버리지/평문 조회 훅
 * @returns 각주 표면 어댑터
 * @throws 없음
 */
export const createNoteTextSurface = (deps: NoteTextSurfaceDeps): NoteTextSurface => {
  const { manager, footnoteId } = deps;

  const selectionRectsByCoverage = (
    start: number,
    end: number,
  ): Array<{ frameElement: NoteEditHost; rects: SelectionRect[] }> => {
    const out: Array<{ frameElement: NoteEditHost; rects: SelectionRect[] }> = [];
    for (const slice of coveredGlyphSlices(start, end)) {
      const { frameElement, glyphs, offset, ppm } = slice;
      const rects: SelectionRect[] = groupFootnoteGlyphsIntoLines(glyphs).map((line) => ({
        left: (line.fromMm + offset.left) * ppm,
        top: (line.topMm + offset.top) * ppm,
        width: Math.max(0, (line.toMm - line.fromMm) * ppm),
        height: line.heightMm * ppm,
      }));
      out.push({ frameElement, rects });
    }
    return out;
  };

  const coveredGlyphSlices = (start: number, end: number): CoveredGlyphSlice[] => {
    const coverages = manager.getNoteBlockCoverages(footnoteId);
    if (coverages.length === 0) return [];
    const prefix = coverages[0]?.prefix;
    if (prefix === undefined) return [];
    const prefixLen = footnotePrefixLength(prefix.noteNumberText, prefix.separator);
    const fromAbsolute = start + prefixLen;
    const toAbsolute = end + prefixLen;
    const out: CoveredGlyphSlice[] = [];
    for (const entry of coverages) {
      const fromLocal = Math.max(fromAbsolute - entry.chainBase, entry.localDisplayStart);
      const toLocal = Math.min(toAbsolute - entry.chainBase, entry.localDisplayStart + entry.displayChars);
      if (fromLocal >= toLocal) continue;
      const glyphList = entry.channel === "stream"
        ? (entry.tableEngine === undefined ? [] : enumerateTableFootnoteGlyphs(entry.tableEngine, footnoteId))
        : (entry.textEngine === undefined ? [] : enumerateFootnoteGlyphs(entry.textEngine, footnoteId));
      const glyphs = glyphList.filter((g) => g.sourceOffset >= fromLocal && g.sourceOffset < toLocal);
      if (glyphs.length === 0) continue;
      out.push({
        frameElement: entry.frameElement,
        glyphs,
        offset: entry.channel === "stream"
          ? (entry.tableEngine?.tableFootnoteArea?.frameContentOffsetMm ?? { left: 0, top: 0 })
          : { left: 0, top: 0 },
        ppm: resolveTextFramePpm(entry.frameElement),
      });
    }
    return out;
  };

  const compositionUnderlineRectsByCoverage = (
    start: number,
    end: number,
  ): Array<{ frameElement: NoteEditHost; rects: UnderlineRect[] }> => {
    const out: Array<{ frameElement: NoteEditHost; rects: UnderlineRect[] }> = [];
    for (const { frameElement, glyphs, offset, ppm } of coveredGlyphSlices(start, end)) {
      const rects: UnderlineRect[] = groupFootnoteGlyphsIntoUnderlineBands(glyphs).map((line) => ({
        left: (line.leftMm + offset.left) * ppm,
        top: (line.bottomMm + offset.top) * ppm,
        width: Math.max(0, (line.rightMm - line.leftMm) * ppm),
      }));
      out.push({ frameElement, rects });
    }
    return out;
  };

  const typingBoundaryBias = (offset: number): CursorBias => {
    const coverage = deps.coverageForOffset(offset);
    if (coverage === null) return "start";
    const prefixLen = footnotePrefixLength(coverage.prefix.noteNumberText, coverage.prefix.separator);
    const localDisplay = offset + prefixLen - coverage.chainBase;
    return coverage.channel === "stream"
      ? (coverage.tableEngine === undefined
          ? "start"
          : resolveTableFootnoteTypingBias(coverage.tableEngine, footnoteId, localDisplay))
      : (coverage.textEngine === undefined
          ? "start"
          : resolveFootnoteTypingBias(coverage.textEngine, footnoteId, localDisplay));
  };

  const buildStyleQueryContext = (): NoteStyleQueryContext | null => {
    const note = manager.readFootnote(footnoteId);
    if (note === undefined) return null;
    const { textStyle, paragraphStyle } = manager._noteFootnoteEffectiveStyles(footnoteId);
    return {
      note,
      effectiveTextStyle: textStyle,
      effectiveParagraphStyle: paragraphStyle,
      documentStyles: manager._noteDocumentStyles(),
    };
  };

  const resolveCoverageHit = (
    coverage: NoteBlockCoverage,
    frameRect: DOMRect,
    ppm: number,
    scale: number,
    point: ViewportPoint,
  ): SurfaceHit | null => {
    const resolved = coverage.channel === "stream"
      ? (coverage.tableEngine === undefined
          ? undefined
          : resolveNoteHitFromClientPoint({
              rect: frameRect,
              ppm,
              scale,
              clientX: point.x,
              clientY: point.y,
              footnoteId,
              prefix: coverage.prefix,
              chainDisplayBase: coverage.chainBase,
              channel: "stream",
              tableEngine: coverage.tableEngine,
              originMm: coverage.tableEngine.tableFootnoteArea?.frameContentOffsetMm ?? { left: 0, top: 0 },
            }))
      : (coverage.textEngine === undefined
          ? undefined
          : resolveNoteHitFromClientPoint({
              rect: frameRect,
              ppm,
              scale,
              clientX: point.x,
              clientY: point.y,
              footnoteId,
              prefix: coverage.prefix,
              chainDisplayBase: coverage.chainBase,
              channel: "text",
              textEngine: coverage.textEngine,
            }));
    if (resolved === undefined) return null;
    const note = manager.readFootnote(footnoteId);
    const offset = note !== undefined
      ? snapOffsetOutsideAtomicToken(runMapFromContent(note.content), resolved.noteOffset, "nearest")
      : resolved.noteOffset;
    return { offset };
  };

  const hitTestExact = (point: ViewportPoint): SurfaceHit | null => {
    for (const coverage of manager.getNoteBlockCoverages(footnoteId)) {
      const ppm = resolveTextFramePpm(coverage.frameElement);
      const frameRect = coverage.frameElement.getBoundingClientRect();
      const scale = manager.scale || 1;
      const { mmX, mmY } = clientToFrameLocalMm(frameRect, ppm, scale, point.x, point.y);
      const streamOrigin = coverage.tableEngine?.tableFootnoteArea?.frameContentOffsetMm ?? { left: 0, top: 0 };
      const inBand = coverage.channel === "stream"
        ? coverage.tableEngine !== undefined
            && getTableFootnoteBandInclusion(
              coverage.tableEngine,
              mmX - streamOrigin.left,
              mmY - streamOrigin.top,
            )?.footnoteId === footnoteId
        : coverage.textEngine !== undefined
            && getFootnoteBandInclusion(coverage.textEngine, mmX, mmY)?.footnoteId === footnoteId;
      if (!inBand) continue;
      const hit = resolveCoverageHit(coverage, frameRect, ppm, scale, point);
      if (hit !== null) return hit;
    }
    return null;
  };

  const hitTestClamped = (point: ViewportPoint): SurfaceHit | null => {
    const exact = hitTestExact(point);
    if (exact !== null) return exact;
    const scale = manager.scale || 1;
    let best: { coverage: NoteBlockCoverage; frameRect: DOMRect; ppm: number; dist: number } | null = null;
    for (const coverage of manager.getNoteBlockCoverages(footnoteId)) {
      const frameRect = coverage.frameElement.getBoundingClientRect();
      const ppm = resolveTextFramePpm(coverage.frameElement);
      const dy = point.y < frameRect.top ? frameRect.top - point.y : point.y > frameRect.bottom ? point.y - frameRect.bottom : 0;
      const dx = point.x < frameRect.left ? frameRect.left - point.x : point.x > frameRect.right ? point.x - frameRect.right : 0;
      const dist = dy * dy + dx * dx;
      if (best === null || dist < best.dist) {
        best = { coverage, frameRect, ppm, dist };
      }
    }
    if (best === null) return null;
    return resolveCoverageHit(best.coverage, best.frameRect, best.ppm, scale, point);
  };

  const replaceRangeResolved = (
    start: number,
    end: number,
    text: string,
    insertStyle?: Partial<TextInlineStyle>,
  ): { adjStart: number; committed: boolean } => {
    const normStart = Math.min(start, end);
    const normEnd = Math.max(start, end);
    const note = manager.readFootnote(footnoteId);
    if (note === undefined) return { adjStart: normStart, committed: false };
    const plain = inlineToPlain(note.content).text;
    let adjStart = normStart;
    let adjEnd = normEnd;
    let prevRuns: ReturnType<typeof runMapFromContent> | null = null;
    if (adjStart < adjEnd) {
      prevRuns = runMapFromContent(note.content);
      const { adjustedDelStart, adjustedDelEnd } = deleteRangeFromRunMap(prevRuns, adjStart, adjEnd);
      adjStart = adjustedDelStart;
      adjEnd = adjustedDelEnd;
    }
    const result = replaceTextInRange(note.content, note.paragraphs, plain, adjStart, adjEnd, text, insertStyle);
    const committed = manager.updateFootnoteContent(
      footnoteId,
      result.content,
      result.paragraphs ?? (note.paragraphs !== undefined ? [] : undefined),
      false,
    );
    if (committed && prevRuns !== null) {
      manager._pruneOrphanedNoteTokens(prevRuns, adjStart, adjEnd);
    }
    return { adjStart, committed };
  };

  return {
    get id(): string {
      return footnoteId;
    },
    get length(): number {
      return deps.plainText().length;
    },
    getPlainText(start: number, end: number): string {
      return deps.plainText().slice(start, end);
    },
    replaceRange(start: number, end: number, text: string, insertStyle?: Partial<TextInlineStyle>): void {
      replaceRangeResolved(start, end, text, insertStyle);
    },
    cutRange(start: number, end: number): string {
      const text = deps.plainText().slice(start, end);
      replaceRangeResolved(start, end, "");
      return text;
    },
    replaceRangeResolved,
    getCursorRect(offset: number, bias: CursorBias): CursorRect | null {
      const coverage = deps.coverageForOffset(offset);
      if (coverage === null) return null;
      const preferLineEnd = bias === "end";
      const prefixLen = footnotePrefixLength(coverage.prefix.noteNumberText, coverage.prefix.separator);
      const localDisplay = offset + prefixLen - coverage.chainBase;
      const caret = coverage.channel === "stream"
        ? (coverage.tableEngine === undefined
            ? undefined
            : getTableFootnoteCaretRect(coverage.tableEngine, footnoteId, localDisplay, preferLineEnd))
        : (coverage.textEngine === undefined
            ? undefined
            : getFootnoteCaretRect(coverage.textEngine, footnoteId, localDisplay, preferLineEnd));
      if (caret === undefined) return null;
      const contentOffset = coverage.channel === "stream"
        ? (coverage.tableEngine?.tableFootnoteArea?.frameContentOffsetMm ?? { left: 0, top: 0 })
        : { left: 0, top: 0 };
      const ppm = resolveTextFramePpm(coverage.frameElement);
      return {
        left: (caret.xMm + contentOffset.left) * ppm,
        top: (caret.yMm + contentOffset.top) * ppm,
        width: CURSOR_WIDTH_PX,
        height: caret.heightMm * ppm,
      };
    },
    hitTest: hitTestExact,
    getLineAt(offset: number): LogicalLine | null {
      const coverage = deps.coverageForOffset(offset);
      if (coverage === null) return null;
      const prefixLen = footnotePrefixLength(coverage.prefix.noteNumberText, coverage.prefix.separator);
      const localDisplay = offset + prefixLen - coverage.chainBase;
      const emptyLines = coverage.channel === "stream"
        ? (coverage.tableEngine === undefined ? [] : enumerateTableFootnoteEmptyLines(coverage.tableEngine, footnoteId))
        : (coverage.textEngine === undefined ? [] : enumerateFootnoteEmptyLines(coverage.textEngine, footnoteId));
      if (emptyLines.some((e) => e.sourceOffset === localDisplay)) {
        return { start: offset, end: offset };
      }
      const glyphs = coverage.channel === "stream"
        ? (coverage.tableEngine === undefined ? [] : enumerateTableFootnoteGlyphs(coverage.tableEngine, footnoteId))
        : (coverage.textEngine === undefined ? [] : enumerateFootnoteGlyphs(coverage.textEngine, footnoteId));
      const bounds = resolveFootnoteLineBounds(
        glyphs,
        emptyLines.map((e) => e.sourceOffset),
        localDisplay,
      );
      if (bounds === null) return null;
      return {
        start: Math.max(0, bounds.start + coverage.chainBase - prefixLen),
        end: Math.max(0, bounds.end + coverage.chainBase - prefixLen),
      };
    },
    getSelectionRects(start: number, end: number): SelectionRect[] {
      if (start >= end) return [];
      const rects: SelectionRect[] = [];
      for (const entry of selectionRectsByCoverage(start, end)) {
        rects.push(...entry.rects);
      }
      return rects;
    },
    getHosts(): readonly SurfaceHost[] {
      const hosts: SurfaceHost[] = [];
      for (const c of manager.getNoteBlockCoverages(footnoteId)) {
        if (c.frameId !== undefined) hosts.push({ id: c.frameId });
      }
      return hosts;
    },
    wordRangeAt(offset: number): TextRange | null {
      const range = findWordBoundaries(deps.plainText(), offset);
      return range.start === range.end ? null : range;
    },
    paragraphRangeAt(offset: number): TextRange | null {
      const plain = deps.plainText();
      const idx = getBlockIndexAtPlainOffset(plain, offset);
      const range = getBlockRangesFromPlain(plain)[idx];
      return range ? { start: range.start, end: range.end } : null;
    },
    getInsertionStyle(offset: number): Partial<TextInlineStyle> {
      const ctx = buildStyleQueryContext();
      return ctx === null ? {} : queryNoteRunStyleAt(ctx, offset).style;
    },
    getCommonStyle(start: number, end: number): StyleQueryResult {
      const ctx = buildStyleQueryContext();
      return ctx === null ? { textStyle: {} } : queryNoteCommonStyle(ctx, start, end);
    },
    getParagraphStyle(range: TextRange): ParagraphStyleQueryResult {
      const ctx = buildStyleQueryContext();
      return ctx === null ? { paragraphStyle: {}, styleName: null } : queryNoteParagraphStyle(ctx, range);
    },
    applyParagraphStyle(range: TextRange, patch: Partial<ParagraphStyle>): void {
      manager.applyNoteParagraphStyle(patch, range);
    },
    applyParagraphStyleName(range: TextRange, name: string | null): void {
      manager.applyNoteParagraphStyleName(name, range);
    },
    commit(_reason): void {},
    selectionRectsByCoverage,
    compositionUnderlineRectsByCoverage,
    coveredGlyphSlices,
    typingBoundaryBias,
    hitTestClamped,
  };
};
