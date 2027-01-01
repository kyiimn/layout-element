/**
 * 순수 각주(Footnotes) 반복 수렴 조판 엔진.
 *
 * 컬럼 하단 각주 영역 점유 높이와 본문 유효 하단(`effectiveBodyBottom`)을
 * 반복 수렴 루프로 계산하며, 경계 진동 방지·분할 각주·다단 걸침·오버랩 회피를 지원한다.
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/footnote-layout.ts
 */

import type {
  FootnoteOptions,
  NamedStyleDefinition,
  NoteItemData,
  NoteRuleOptions,
  ParagraphBlockStyle,
  ParagraphStyle,
  TextInlineStyle,
  TextInlineData,
  TextLineData,
  TextStyle,
} from "../types";
import { createLogger } from "../utils/logger";
import { isPositiveFiniteNumber } from "./color-resolver";
import { FrameEngine } from "./frame-engine";
import { PageEngine } from "./page-engine";
import { TextFrameEngine } from "./text-frame-engine";
import { computeLineHeightMm, resolveLineGap } from "./line-height";
import {
  DEFAULT_FONT_SIZE,
  DEFAULT_LINE_GAP_MODE,
  INLINE_MARKER_SENTINEL,
  NORMAL_TAB_CHAR,
  RIGHT_INDENT_TAB_CHAR,
} from "@/constants";
import { computeStripRange } from "./paragraph-text-utils";
import type { EngineResources } from "./types";

const MAX_SPANNING_FOOTNOTE_PASSES = 32;
const LINE_DOMINANCE_VERTICAL_WEIGHT = 1e6;
const FOOTNOTE_LINE_KEY_EPSILON_MM = 1e-6;
const FOOTNOTE_UNDERLINE_KEY_DECIMALS = 4;
const noteNumberingLogger = createLogger("note-numbering");

/** 각주 측정 서브-인스턴스의 최소 프레임 높이 (mm) — `maxHeightMm`보다 작을 때의 조판 캔버스 하한. */
const FOOTNOTE_MEASURE_MIN_HEIGHT_MM = 10;

const warnedUnresolvedNoteNumbers = new Set<string>();

export const warnUnresolvedNoteNumber = (footnoteId: string, site: string): void => {
  const key = `${site}:${footnoteId}`;
  if (warnedUnresolvedNoteNumbers.has(key)) return;
  warnedUnresolvedNoteNumbers.add(key);
  noteNumberingLogger.warn(`note number map lacks "${footnoteId}" at ${site} — rendering without resolved number`);
};

export type FootnoteCarryOver = {
  footnoteId: string;
  fromLineIdx: number;
  rule: NoteRuleOptions;
};

export type LaidOutFootnoteBlock = {
  footnoteId: string;
  isContinuation: boolean;
  yMm: number;
  heightMm: number;
  lines: TextLineData[];
  /** hanging indent 폭(mm) — 0이면 미적용. 빈 라인(개행만 있는 라인) 위치 산출이 소비한다. */
  hangIndentMm: number;
};

export type FootnoteAreaResult = {
  occupiedHeightMm: number;
  ruleY: number;
  rule: NoteRuleOptions;
  blocks: LaidOutFootnoteBlock[];
  carryOverOut?: FootnoteCarryOver;
  /** 본문이 점유할 수 있는 하단 한계(mm) — 배치 패스의 컬럼 본문 높이 제한으로 사용된다. */
  bodyMaxBottomMm: number;
  bodyLineCount: number;
};

export type BodyLineMetrics = {
  lineIndex: number;
  /** 배치 패스 적합 하단 (mm). 마지막 라인의 line gap·spaceAfter는 배치 패스와 동일하게 제외한다. */
  bottomMm: number;
  footnoteIds: readonly string[];
};

export type MeasuredFootnote = {
  footnoteId: string;
  lines: TextLineData[];
  lineHeightsMm: number[];
  totalHeightMm: number;
  /**
   * 각주 본문 hanging indent 폭(mm) — `options.hangingIndent`가 마커 너비로
   * 주입되면 마커 너비(첫 본문 글자 좌측 x), 아니면 0. 밴드 블록에 실려
   * `collectFootnoteGlyphAreasCore`가 빈 라인(개행만 있는 라인) 위치에 소비한다.
   */
  hangIndentMm: number;
};

export type FootnoteSolveInput = {
  columnHeightMm: number;
  bodyLines: readonly BodyLineMetrics[];
  carryOverNote?: FootnoteCarryOver;
  options: FootnoteOptions;
  measureFootnote: (footnoteId: string, fromLineIdx?: number, yOffsetMm?: number) => MeasuredFootnote;
  /** 본문 하단 앵커. 기본(false)은 InDesign처럼 컬럼 하단에 붙는다. */
  anchorToBody?: boolean;
};

const buildNoteDisplayContent = (
  note: NoteItemData,
  noteNumberText: string,
  separator: string,
): (string | TextInlineData)[] => {
  const prefix = `${noteNumberText}${separator}`;
  if (typeof note.content === "string") {
    return [prefix, note.content];
  }
  return [prefix, ...note.content];
};

/** 표시 콘텐츠의 문단 블록 수 — `\n` 경계마다 +1(각주 hanging indent의 블록별 주입용). */
const countNoteBlocks = (content: string | (string | TextInlineData)[]): number => {
  let newlines = 0;
  const countIn = (text: string): void => {
    for (const ch of text) {
      if (ch === "\n") newlines++;
    }
  };
  if (typeof content === "string") {
    countIn(content);
  } else {
    for (const item of content) countIn(typeof item === "string" ? item : item.content);
  }
  return newlines + 1;
};

/**
 * `TextFrameEngine` 서브-인스턴스로 단일 각주 항목을 조판하고 줄별 높이를 측정한다.
 * 부모 프레임의 `overlayEngines`와 각주 영역 `absTransform`을 전달하면 이미지/도형 오버랩을 회피한다.
 */
export const measureFootnoteWithEngine = (params: {
  note: NoteItemData;
  noteNumberText: string;
  options: FootnoteOptions;
  widthMm: number;
  maxHeightMm: number;
  fromLineIdx?: number;
  inheritTextStyle: TextStyle;
  inheritParagraphStyle: ParagraphStyle;
  resources: EngineResources;
  styles?: readonly NamedStyleDefinition[];
  overlayEngines?: FrameEngine[];
  parentFrame?: FrameEngine;
  absLeftMm?: number;
  absTopMm?: number;
}): MeasuredFootnote => {
  const content = buildNoteDisplayContent(
    params.note,
    params.noteNumberText,
    params.options.separator,
  );
  const absLeft = params.absLeftMm ?? 0;
  const absTop = params.absTopMm ?? 0;
  const height = Math.max(FOOTNOTE_MEASURE_MIN_HEIGHT_MM, params.maxHeightMm);
  let parentFrame = params.parentFrame;
  if (!parentFrame) {
    const dummyPage = PageEngine.create(
      {
        id: `fn-page-${params.note.id}`,
        pageNumber: 1,
        width: params.widthMm,
        height,
        columns: 1,
        gap: 0,
        paragraphStyle: params.inheritParagraphStyle,
        textStyle: params.inheritTextStyle,
        children: [],
      },
      params.resources.fontLoader,
      params.resources.colorRegistry,
    );
    parentFrame = FrameEngine.create(
      {
        id: `fn-host-${params.note.id}`,
        type: "frame",
        position: "absolute",
        left: absLeft,
        top: absTop,
        width: params.widthMm,
        height,
      },
      dummyPage,
    );
  }
  const buildEngine = (paragraphs?: ParagraphBlockStyle[]): TextFrameEngine => {
    const engine = TextFrameEngine.create({
      id: `fn-${params.note.id}`,
      content,
      column: 1,
      gap: 0,
      paragraphStyle: params.inheritParagraphStyle,
      textStyle: params.inheritTextStyle,
      ...(paragraphs !== undefined ? { paragraphs } : (params.note.paragraphs !== undefined && { paragraphs: params.note.paragraphs })),
      ...(params.options.footnoteParagraphStyleName !== undefined && {
        styleName: params.options.footnoteParagraphStyleName,
      }),
      ...(params.styles !== undefined && { styles: params.styles }),
      inheritStyle: {
        parentWidth: params.widthMm,
        parentHeight: height,
      },
      overlayEngines: params.overlayEngines ?? [],
      parentAbsRect: {
        absLeft,
        absTop,
        absWidth: params.widthMm,
        absHeight: height,
      },
      parentFrame,
      resources: params.resources,
    });
    return engine;
  };
  let subEngine = buildEngine();
  subEngine.layoutStructure();
  subEngine.layoutText();

  // hanging indent 2-pass — 1차 레이아웃으로 마커 너비(첫 본문 글자 좌측 x)를
  // 엔진 기하에서 실측한 뒤(두 자리 번호·구분자 자동 대응 — InDesign의 수동 indent
  // 레시피 한계를 넘는다), 2차 엔진에 블록별 문단 속성으로 주입한다. 주입 규칙:
  // 각 블록 leftIndent = 유효값 + 마커 폭, 첫 블록 firstLineIndent = 유효값 − 마커
  // 폭(마커 라인은 원점 유지), 이후 블록 firstLineIndent = leftIndent(엔터 문단의
  // 모든 라인도 마커 폭에 정렬). 조판만 바뀌고 표시 공간(prefix + plain 1:1)은
  // 불변 — 히트·캐럿·인쇄가 같은 엔진 산출을 소비한다(pdf-gen 동일 출력).
  let hangIndentMm = 0;
  if (params.options.hangingIndent === true) {
    const prefixSlots = footnotePrefixLength(params.noteNumberText, params.options.separator);
    const firstBodyRect = subEngine.getCharRect(prefixSlots);
    hangIndentMm = firstBodyRect !== null ? Math.max(0, firstBodyRect.left - absLeft) : 0;
    if (hangIndentMm > 0 && firstBodyRect !== null) {
      const blockCount = countNoteBlocks(content);
      const hangParagraphs: ParagraphBlockStyle[] = Array.from({ length: blockCount }, (_, blockIndex) => {
        const eff = subEngine.getBlockEffectiveParagraphStyle(blockIndex);
        const leftIndent = (eff.leftIndent ?? 0) + hangIndentMm;
        // 블록 0: 마커 라인이 원점(0)에 남도록 first에서 마커 폭을 차감한다.
        // 이후 블록: 모든 라인(첫 줄 포함)이 마커 폭에 정렬 — 라인 x = left + first이므로 first는 0.
        const firstLineIndent = blockIndex === 0 ? (eff.firstLineIndent ?? 0) - hangIndentMm : 0;
        const origBlock = params.note.paragraphs?.[blockIndex];
        return {
          ...(origBlock ?? {}),
          paragraphStyle: {
            ...(origBlock?.paragraphStyle ?? {}),
            leftIndent,
            firstLineIndent,
          },
        };
      });
      subEngine = buildEngine(hangParagraphs);
      subEngine.layoutStructure();
      subEngine.layoutText();
    }
  }

  const allLines = subEngine.columnContents[0] ?? [];
  const startIdx = Math.max(0, params.fromLineIdx ?? 0);
  const lines = allLines.slice(startIdx);
  const fnPara = subEngine.effectiveParagraphStyle;
  const defaultLineH = computeLineHeightMm(
    resolveLineGap(fnPara),
    fnPara.lineGapMode ?? DEFAULT_LINE_GAP_MODE,
    subEngine.effectiveTextStyle.fontSize ?? DEFAULT_FONT_SIZE,
  );

  const lineHeightsMm = lines.map((l) => {
    const h = l.lineHeight ?? defaultLineH;
    return h > 0 ? h : defaultLineH;
  });
  const totalHeightMm = lineHeightsMm.reduce((a, b) => a + b, 0);

  return {
    footnoteId: params.note.id,
    lines,
    lineHeightsMm,
    totalHeightMm,
    hangIndentMm,
  };
};

const collectOrderedUniqueFootnotes = (
  lines: readonly BodyLineMetrics[],
  excluded: ReadonlySet<string>,
): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of lines) {
    for (const fid of line.footnoteIds) {
      if (excluded.has(fid) || seen.has(fid)) continue;
      seen.add(fid);
      out.push(fid);
    }
  }
  return out;
};
const MAX_FOOTNOTE_Y_REFINEMENTS = 3;
const FOOTNOTE_Y_EPSILON_MM = 1e-4;
const MAX_AREA_PERCENT_UNLIMITED = 100;
const PERCENT_DIVISOR = 100;

/**
 * 각주 옵션 `maxAreaPercent`로부터 컬럼/프레임 내 각주 영역이 차지할 수 있는
 * 최대 높이(mm)를 산출한다. 미설정·100 이상이면 컬럼 전체 높이(무제한)를 반환한다.
 */
const resolveMaxFootnoteBandHeightMm = (
  columnHeightMm: number,
  options: FootnoteOptions,
): number => {
  const pct = options.maxAreaPercent;
  if (pct === undefined || !Number.isFinite(pct) || pct <= 0 || pct >= MAX_AREA_PERCENT_UNLIMITED) {
    return columnHeightMm;
  }
  return columnHeightMm * (pct / PERCENT_DIVISOR);
};

/**
 * 배치된 각주 블록의 실제 `yMm` 위치에서 오버랩을 재측정한다.
 *
 * 초기 측정은 전체 밴드 높이나 다중 각주 스택·본문 하단 앵커 위치를 모르기 때문에
 * 실제 배치 좌표와 다른 Y에서 오버랩을 계산할 수 있다. 배치 좌표가 확정된 시점에
 * 블록별 실제 `yMm`으로 재측정해 높이가 변하면 상위 루프를 재실행하고, 높이가 같으면
 * 해당 Y 기준 `lines`로 교체해 X축 회피와 Y축 배치를 일치시킨다.
 */
const refineMeasuredListAtActualY = (
  measuredList: { footnoteId: string; isContinuation: boolean; measured: MeasuredFootnote }[],
  startCursorY: number,
  gapBetweenMm: number,
  carryOverNote: FootnoteCarryOver | undefined,
  yHints: Map<string, number>,
  yRefinementCount: number,
  measureFootnote: (footnoteId: string, fromLineIdx?: number, yOffsetMm?: number) => MeasuredFootnote,
): { heightChanged: boolean; nextRefinementCount: number } => {
  if (yRefinementCount >= MAX_FOOTNOTE_Y_REFINEMENTS) {
    return { heightChanged: false, nextRefinementCount: yRefinementCount };
  }
  let cursorY = startCursorY;
  let anyHintMismatch = false;
  let heightChanged = false;
  for (const item of measuredList) {
    const fromIdx = item.isContinuation && carryOverNote ? carryOverNote.fromLineIdx : 0;
    const key = `${item.footnoteId}@${fromIdx}`;
    const prevHint = yHints.get(key);
    const blockY = cursorY;
    cursorY += item.measured.totalHeightMm + gapBetweenMm;
    if (prevHint === undefined || Math.abs(prevHint - blockY) > FOOTNOTE_Y_EPSILON_MM) {
      anyHintMismatch = true;
      yHints.set(key, blockY);
      const reMeasured = measureFootnote(item.footnoteId, fromIdx, blockY);
      if (Math.abs(reMeasured.totalHeightMm - item.measured.totalHeightMm) > FOOTNOTE_Y_EPSILON_MM) {
        heightChanged = true;
      }
      item.measured = reMeasured;
    }
  }
  return {
    heightChanged,
    nextRefinementCount: anyHintMismatch ? yRefinementCount + 1 : yRefinementCount,
  };
};

/**
 * 단일 컬럼에 대해 본문 줄과 하단 각주 영역의 반복 수렴 루프를 실행한다.
 * InDesign 기본: 각주는 컬럼 하단에 붙는다. `isStoryEndColumn === true` &&
 * `options.placeEndOfStoryAtBottom`일 때만 해당 컬럼의 각주를 본문 바로 아래 배치한다.
 */
export const solveColumnWithFootnotes = (input: FootnoteSolveInput): FootnoteAreaResult => {
  const { columnHeightMm, bodyLines, carryOverNote, options, measureFootnote, anchorToBody } = input;
  const rule = carryOverNote ? options.continuationRuleAbove : options.ruleAbove;
  const ruleHeightMm = rule.enabled ? rule.weightMm + rule.offsetMm : 0;
  const gapBeforeMm = options.minGapBeforeFirstFootnoteMm;
  const gapBetweenMm = options.spaceBetweenFootnotesMm;
  const anchorAtBodyBottom = anchorToBody === true;
  const maxBandHeightMm = resolveMaxFootnoteBandHeightMm(columnHeightMm, options);
  const minAllowedBodyBottom = columnHeightMm - maxBandHeightMm;

  let activeLines = [...bodyLines];
  const excludedIds = new Set<string>();
  const blocks: LaidOutFootnoteBlock[] = [];
  const yHints = new Map<string, number>();
  let yRefinementCount = 0;

  for (let iter = 0; iter <= bodyLines.length + 2 + MAX_FOOTNOTE_Y_REFINEMENTS; iter++) {
    const fnIds = collectOrderedUniqueFootnotes(activeLines, excludedIds);

    if (!carryOverNote && fnIds.length === 0) {
      const trimmed = activeLines.length !== bodyLines.length;
      const lastKept = activeLines[activeLines.length - 1];
      if (trimmed && lastKept !== undefined) {
        // 경계 진동 방지(플랜 WU-NOTE-2 — InDesign 동일 동작): 참조 줄 L과 각주 f_k를
        // 함께 이월한다. 후속 컬럼이 참조 런을 다시 수집해 각주를 배치하므로 유실되지
        // 않고, 이월처가 없는 꼬리에서는 L과 f_k가 함께 오버셋된다.
        return {
          occupiedHeightMm: 0,
          ruleY: columnHeightMm,
          rule,
          blocks: [],
          bodyMaxBottomMm: lastKept.bottomMm,
          bodyLineCount: activeLines.length,
        };
      }
      // 본문 전체가 트림된 경우(각주 밴드가 컬럼보다 큼): 밴드가 앵커로 삼을 참조가
      // 하나도 남지 않았으므로 본문을 유지하고 각주를 미배치(preflight 경고)로 둔다 —
      // 본문 전체가 후속 컬럼으로 증발하는 것을 방지한다.
      return {
        occupiedHeightMm: 0,
        ruleY: columnHeightMm,
        rule,
        blocks: [],
        bodyMaxBottomMm: columnHeightMm,
        bodyLineCount: activeLines.length,
      };
    }

    const measuredList: { footnoteId: string; isContinuation: boolean; measured: MeasuredFootnote }[] = [];
    if (carryOverNote) {
      measuredList.push({
        footnoteId: carryOverNote.footnoteId,
        isContinuation: true,
        measured: measureFootnote(
          carryOverNote.footnoteId,
          carryOverNote.fromLineIdx,
          yHints.get(`${carryOverNote.footnoteId}@${carryOverNote.fromLineIdx}`),
        ),
      });
    }
    for (const fid of fnIds) {
      if (carryOverNote && fid === carryOverNote.footnoteId) continue;
      measuredList.push({
        footnoteId: fid,
        isContinuation: false,
        measured: measureFootnote(fid, 0, yHints.get(`${fid}@0`)),
      });
    }

    const notesSumMm = measuredList.reduce((acc, m) => acc + m.measured.totalHeightMm, 0);
    const interGapMm = gapBetweenMm * Math.max(0, measuredList.length - 1);
    const totalNotesMm = notesSumMm + interGapMm;
    const totalFnHeightMm = ruleHeightMm + gapBeforeMm + totalNotesMm;
    const effectiveBodyBottom = columnHeightMm - totalFnHeightMm;
    const lastActiveLine = activeLines[activeLines.length - 1];
    const lastActiveBottom = lastActiveLine !== undefined ? lastActiveLine.bottomMm : 0;
    const withinBandLimit = totalFnHeightMm <= maxBandHeightMm + FOOTNOTE_LINE_KEY_EPSILON_MM;

    if (lastActiveBottom <= effectiveBodyBottom + FOOTNOTE_LINE_KEY_EPSILON_MM && withinBandLimit) {
      const anchorCursorY = lastActiveBottom + ruleHeightMm + gapBeforeMm;
      let cursorY = anchorAtBodyBottom ? anchorCursorY : columnHeightMm - totalNotesMm;
      const refined = refineMeasuredListAtActualY(
        measuredList,
        cursorY,
        gapBetweenMm,
        carryOverNote,
        yHints,
        yRefinementCount,
        measureFootnote,
      );
      yRefinementCount = refined.nextRefinementCount;
      if (refined.heightChanged) continue;
      const ruleY = cursorY - (rule.enabled ? rule.offsetMm : 0);
      blocks.length = 0;
      for (const item of measuredList) {
        blocks.push({
          footnoteId: item.footnoteId,
          isContinuation: item.isContinuation,
          yMm: cursorY,
          heightMm: item.measured.totalHeightMm,
          lines: item.measured.lines,
          hangIndentMm: item.measured.hangIndentMm,
        });
        cursorY += item.measured.totalHeightMm + gapBetweenMm;
      }
      return {
        occupiedHeightMm: totalFnHeightMm,
        ruleY,
        rule,
        blocks,
        bodyMaxBottomMm: effectiveBodyBottom,
        bodyLineCount: activeLines.length,
      };
    }

    blocks.length = 0;

    if (options.allowSplitFootnotes && measuredList.length > 0) {
      const clampedBodyLimit = Math.max(effectiveBodyBottom, minAllowedBodyBottom);
      const fittingLines = activeLines.filter((l) => l.bottomMm <= clampedBodyLimit + FOOTNOTE_LINE_KEY_EPSILON_MM);
      const candidateBodyLines = fittingLines.length > 0 ? fittingLines : activeLines;
      const lastCandidateLine = candidateBodyLines[candidateBodyLines.length - 1];
      const candidateBodyBottom =
        lastCandidateLine !== undefined ? lastCandidateLine.bottomMm : 0;
      const candidateFnIds = collectOrderedUniqueFootnotes(candidateBodyLines, excludedIds);
      const allCandidatePresent =
        candidateFnIds.length === fnIds.length ||
        (carryOverNote !== undefined && candidateFnIds.length === 0 && measuredList.length === 1);

      const lastItem = measuredList[measuredList.length - 1];
      if (allCandidatePresent && lastItem !== undefined) {
        const prevItems = measuredList.slice(0, -1);
        const prevNotesHeight =
          prevItems.reduce((a, m) => a + m.measured.totalHeightMm, 0) +
          gapBetweenMm * Math.max(0, prevItems.length);
        const availableByBody =
          columnHeightMm - candidateBodyBottom - ruleHeightMm - gapBeforeMm - prevNotesHeight;
        const availableByBand =
          maxBandHeightMm - ruleHeightMm - gapBeforeMm - prevNotesHeight;
        const availableForLast = Math.min(availableByBody, availableByBand);

        let fitCount = 0;
        let usedH = 0;
        for (const lh of lastItem.measured.lineHeightsMm) {
          if (usedH + lh <= availableForLast + FOOTNOTE_LINE_KEY_EPSILON_MM) {
            usedH += lh;
            fitCount++;
          } else {
            break;
          }
        }

        if (fitCount >= 1 && fitCount < lastItem.measured.lines.length) {
          const finalTotalNotes = prevNotesHeight + usedH;
          const finalFnHeight = ruleHeightMm + gapBeforeMm + finalTotalNotes;
          const anchorCursorY = candidateBodyBottom + ruleHeightMm + gapBeforeMm;
          let cursorY = anchorAtBodyBottom ? anchorCursorY : columnHeightMm - finalTotalNotes;
          const refinement = refineMeasuredListAtActualY(
            measuredList,
            cursorY,
            gapBetweenMm,
            carryOverNote,
            yHints,
            yRefinementCount,
            measureFootnote,
          );
          yRefinementCount = refinement.nextRefinementCount;
          if (refinement.heightChanged) {
            continue;
          }
          const ruleY = cursorY - (rule.enabled ? rule.offsetMm : 0);
          for (const prev of prevItems) {
            blocks.push({
              footnoteId: prev.footnoteId,
              isContinuation: prev.isContinuation,
              yMm: cursorY,
              heightMm: prev.measured.totalHeightMm,
              lines: prev.measured.lines,
              hangIndentMm: prev.measured.hangIndentMm,
            });
            cursorY += prev.measured.totalHeightMm + gapBetweenMm;
          }
          blocks.push({
            footnoteId: lastItem.footnoteId,
            isContinuation: lastItem.isContinuation,
            yMm: cursorY,
            heightMm: usedH,
            lines: lastItem.measured.lines.slice(0, fitCount),
            hangIndentMm: lastItem.measured.hangIndentMm,
          });
          const baseOffset = lastItem.isContinuation && carryOverNote ? carryOverNote.fromLineIdx : 0;
          return {
            occupiedHeightMm: finalFnHeight,
            ruleY,
            rule,
            blocks,
            carryOverOut: {
              footnoteId: lastItem.footnoteId,
              fromLineIdx: baseOffset + fitCount,
              rule: options.continuationRuleAbove,
            },
            bodyMaxBottomMm: columnHeightMm - finalFnHeight,
            bodyLineCount: candidateBodyLines.length,
          };
        }
      }
    }

    if (!withinBandLimit) {
      if (fnIds.length > 0) {
        const lastFnId = fnIds[fnIds.length - 1];
        if (lastFnId !== undefined) {
          excludedIds.add(lastFnId);
          const idx = activeLines.findIndex((l) => l.footnoteIds.includes(lastFnId));
          if (idx !== -1) {
            activeLines = activeLines.slice(0, idx);
            continue;
          }
        }
      } else if (carryOverNote !== undefined) {
        // 이월 각주 자체가 maxBandHeightMm를 초과하고 분할 불가하면 다음 컬럼/프레임으로 이월한다.
        return {
          occupiedHeightMm: 0,
          ruleY: columnHeightMm,
          rule,
          blocks: [],
          carryOverOut: carryOverNote,
          bodyMaxBottomMm: columnHeightMm,
          bodyLineCount: activeLines.length,
        };
      }
    }

    const nextLines = activeLines.filter((l) => l.bottomMm <= effectiveBodyBottom + FOOTNOTE_LINE_KEY_EPSILON_MM);

    if (nextLines.length === activeLines.length) {
      const popped = activeLines[activeLines.length - 1];
      if (popped === undefined) break;
      for (const fid of popped.footnoteIds) excludedIds.add(fid);
      activeLines = activeLines.slice(0, -1);
      continue;
    }

    activeLines = nextLines;
  }

  return {
    occupiedHeightMm: 0,
    ruleY: columnHeightMm,
    rule,
    blocks: [],
    bodyMaxBottomMm: columnHeightMm,
    bodyLineCount: activeLines.length,
  };
};

/**
 * 표 스토리 조각 프레임 하단 스트림 전용 큐 solver (플랜 WU-F8 — NF6(a) 해소).
 *
 * `solveColumnWithFootnotes`의 단일 carry 계약(텍스트 프레임 전용 — 불변 유지)과
 * 달리 이웃(solver)은 **다중 각주 큐**를 참조 순서로 채워 넣는다:
 * 1. 직전 조각의 이월 각주(`carryOverNotes`)가 큐 선두이고, 본문 유사-라인의
 *    참조 각주가 뒤를 잇는다(story placed-집합 필터는 caller 소관).
 * 2. 큐를 하단 앵커(column bottom)에 차례로 배치하고, 잔여 공간에서 최초 미완
 *    각주의 라인 접두를 배치하며(`allowSplitFootnotes`), 뒤따르는 각주 전체를
 *    후속 이월(carryOuts)로 넘긴다.
 * 3. 밴드가 큰 각주를 수용하지 못하면 **본문 행을 뒤에서 한 개씩 아껴 재시도**한다
 *    (note-priority — InDesign 컬럼 각주와 동일 가치). 최후 본문 1행은 구조적
 *    최소 유지 가드로 남는다(빈 표 조각 프레임 방지) — 가드 후에도 넘치면 잔여는
 *    이월(carryOuts)로 체인된다.
 *
 * 본문 행은 원자 단위(반환이 없다)이므로 열 라인의 pop/분할과 달리 행 전체만
 * 소비하며, `bodyLineCount`/`bodyMaxBottomMm`는 파이프라인의 블록 경계 스냅
 * 예산(WU-F2)이 소비한다.
 */
export const solveStreamWithFootnotes = (input: {
  columnHeightMm: number;
  /** 프레임에 배정된 본문 행 유사-라인(bottomMm = 누적 행 하단) */
  bodyLines: readonly BodyLineMetrics[];
  /** 직전 조각에서 이월된 각주 목록(참조 순서) */
  carryOverNotes?: readonly FootnoteCarryOver[];
  options: FootnoteOptions;
  measureFootnote: (footnoteId: string, fromLineIdx?: number, yOffsetMm?: number) => MeasuredFootnote;
}): { result: FootnoteAreaResult; carryOuts: FootnoteCarryOver[] } => {
  const { columnHeightMm, options, measureFootnote } = input;
  const gapBeforeMm = options.minGapBeforeFirstFootnoteMm;
  const gapBetweenMm = options.spaceBetweenFootnotesMm;
  const EPS = FOOTNOTE_LINE_KEY_EPSILON_MM;
  const maxBandHeightMm = resolveMaxFootnoteBandHeightMm(columnHeightMm, options);

  let activeLines = [...input.bodyLines];
  let carryList = [...(input.carryOverNotes ?? [])];
  const excluded = new Set<string>();
  const yHints = new Map<string, number>();
  let yRefinementCount = 0;

  /** 현재 activeLines 기준 단일 배치 시뮬레이션 — 큐 점유(선배치) + 하단 앵커 좌표. */
  const simulate = (lastActiveBottomMm: number): {
    blocks: LaidOutFootnoteBlock[];
    carryOuts: FootnoteCarryOver[];
    placedTotalMm: number;
    placedCount: number;
    headroomMm: number;
  } => {
    const rule = carryList.length > 0 ? options.continuationRuleAbove : options.ruleAbove;
    const ruleHeightMm = rule.enabled ? rule.weightMm + rule.offsetMm : 0;
    const headroomMm = gapBeforeMm + ruleHeightMm;
    // 본문 하단(마지막 행) 아래 잔여와 maxAreaPercent 상한 중 작은 값만 스트림이 점유한다 —
    // 본문 축소(행 양보)는 solver가 큐 넘침 시 행을 한 개씩 아껴 수행하고, 블록 경계 스냅은 파이프라인이 수행한다.
    const availableByColumn = Math.max(0, columnHeightMm - headroomMm - lastActiveBottomMm);
    const availableByBand = Math.max(0, maxBandHeightMm - headroomMm);
    const availableForNotes = Math.min(availableByColumn, availableByBand);

    const seenCarry = new Set(carryList.map((c) => c.footnoteId));
    const fnIds = collectOrderedUniqueFootnotes(activeLines, excluded).filter(
      (fid) => !seenCarry.has(fid),
    );
    const queue: { footnoteId: string; fromLineIdx: number; isContinuation: boolean; fromLineBase: number }[] = [
      ...carryList.map((c) => ({ footnoteId: c.footnoteId, fromLineIdx: c.fromLineIdx, isContinuation: true, fromLineBase: c.fromLineIdx })),
      ...fnIds.map((fid) => ({ footnoteId: fid, fromLineIdx: 0, isContinuation: false, fromLineBase: 0 })),
    ];

    const blocks: LaidOutFootnoteBlock[] = [];
    const carryOuts: FootnoteCarryOver[] = [];
    let placedTotalMm = 0;
    let placedCount = 0;
    for (let q = 0; q < queue.length; q++) {
      const item = queue[q];
      if (item === undefined) continue;
      const remaining = availableForNotes - placedTotalMm;
      const hintKey = `${item.footnoteId}@${item.fromLineBase}`;
      const measured = measureFootnote(item.footnoteId, item.fromLineIdx, yHints.get(hintKey));
      if (measured.lines.length === 0) continue;
      let fitCount = 0;
      let usedH = 0;
      for (const lh of measured.lineHeightsMm) {
        if (usedH + lh <= remaining + EPS) {
          usedH += lh;
          fitCount++;
        } else {
          break;
        }
      }
      if (fitCount === measured.lines.length) {
        const topY = placedTotalMm;
        blocks.push({
          footnoteId: item.footnoteId,
          isContinuation: item.isContinuation,
          yMm: topY,
          heightMm: measured.totalHeightMm,
          lines: measured.lines,
          hangIndentMm: measured.hangIndentMm,
        });
        placedTotalMm += measured.totalHeightMm + gapBetweenMm;
        placedCount++;
        continue;
      }
      if (fitCount >= 1 && options.allowSplitFootnotes) {
        // 부분 배치 — 잔여 라인과 뒤따르는 큐 항목 전체를 후속 이월로 넘긴다.
        const usedLines = measured.lines.slice(0, fitCount);
        let partialH = 0;
        for (let k = 0; k < fitCount; k++) partialH += measured.lineHeightsMm[k] ?? 0;
        blocks.push({
          footnoteId: item.footnoteId,
          isContinuation: item.isContinuation,
          yMm: placedTotalMm,
          heightMm: partialH,
          lines: usedLines,
          hangIndentMm: measured.hangIndentMm,
        });
        carryOuts.push({
          footnoteId: item.footnoteId,
          fromLineIdx: item.fromLineBase + fitCount,
          rule: options.continuationRuleAbove,
        });
        for (let j = q + 1; j < queue.length; j++) {
          const queued = queue[j];
          if (queued === undefined) continue;
          carryOuts.push({
            footnoteId: queued.footnoteId,
            fromLineIdx: Math.max(0, queued.fromLineIdx),
            rule: options.continuationRuleAbove,
          });
        }
        placedTotalMm += partialH + gapBetweenMm;
        placedCount++;
        break;
      }
      // 하나도 못 들어감 — 이 항목부터 큐 잔여 전체를 후속 이월한다.
      for (let j = q; j < queue.length; j++) {
        const queued = queue[j];
        if (queued === undefined) continue;
        carryOuts.push({
          footnoteId: queued.footnoteId,
          fromLineIdx: Math.max(0, queued.fromLineIdx),
          rule: options.continuationRuleAbove,
        });
      }
      break;
    }
    return { blocks, carryOuts, placedTotalMm, placedCount, headroomMm };
  };

  for (let iter = 0; iter <= input.bodyLines.length + carryList.length + 2 + MAX_FOOTNOTE_Y_REFINEMENTS; iter++) {
    const lastActiveBottom = activeLines.length > 0 ? (activeLines[activeLines.length - 1]?.bottomMm ?? 0) : 0;
    const sim = simulate(lastActiveBottom);
    const queueEmpty = sim.blocks.length === 0 && sim.carryOuts.length === 0;
    const placedNotesHeightMm = Math.max(0, sim.placedTotalMm - (sim.placedCount >= 1 ? gapBetweenMm : 0));
    const areaHeightMm = sim.headroomMm + placedNotesHeightMm;
    const settledWithQueue = sim.blocks.length > 0 || (queueEmpty && carryList.length > 0);

    if (!settledWithQueue && queueEmpty && carryList.length === 0) {
      // 배치할 각주가 없다 — 트림된 행 유지(컬럼 solver 경계 진동 이월 계약 동일).
      const trimmed = activeLines.length !== input.bodyLines.length;
      if (trimmed && activeLines.length > 0) {
        const lastKept = activeLines[activeLines.length - 1];
        return {
          result: {
            occupiedHeightMm: 0,
            ruleY: columnHeightMm,
            rule: options.ruleAbove,
            blocks: [],
            bodyMaxBottomMm: lastKept?.bottomMm ?? columnHeightMm,
            bodyLineCount: activeLines.length,
          },
          carryOuts: [],
        };
      }
      return {
        result: {
          occupiedHeightMm: 0,
          ruleY: columnHeightMm,
          rule: options.ruleAbove,
          blocks: [],
          bodyMaxBottomMm: columnHeightMm,
          bodyLineCount: activeLines.length,
        },
        carryOuts: [],
      };
    }

    // note-priority 본문 행 양보 — 큐가 넘치고 마지막 본문 1행이 남아 있으면
    // 한 행 양보 후 재시도한다(구조적 가드: 1행은 유지 — 빈 표 조각 방지).
    if (sim.carryOuts.length > 0 && activeLines.length > 1) {
      const popped = activeLines[activeLines.length - 1];
      if (popped !== undefined) {
        for (const fid of popped.footnoteIds) excluded.add(fid);
        activeLines = activeLines.slice(0, -1);
        continue;
      }
    }

    const rule = carryList.length > 0 ? options.continuationRuleAbove : options.ruleAbove;
    // 하단 앵커: 마지막 각주의 하단을 컬럼 하단에 맞춘다(스트림은 본문 바로 아래 모드가 없다).
    // 스트림 블록의 상대 y는 큐 배치(simulate)에서 누적되므로 노트 스팬 높이만큼만
    // 아래로 당긴다 — 이중 차감하면 마지막 블록이 컬럼 하단을 gapBetweenMm만큼 넘는다.
    const noteTopY = columnHeightMm - Math.max(0, placedNotesHeightMm);
    if (yRefinementCount < MAX_FOOTNOTE_Y_REFINEMENTS && sim.blocks.length > 0) {
      let anyHintMismatch = false;
      let heightChanged = false;
      for (const blk of sim.blocks) {
        const fromIdx = blk.isContinuation
          ? (carryList.find((c) => c.footnoteId === blk.footnoteId)?.fromLineIdx ?? 0)
          : 0;
        const hintKey = `${blk.footnoteId}@${fromIdx}`;
        const actualY = noteTopY + blk.yMm;
        const prevHint = yHints.get(hintKey);
        if (prevHint === undefined || Math.abs(prevHint - actualY) > FOOTNOTE_Y_EPSILON_MM) {
          anyHintMismatch = true;
          yHints.set(hintKey, actualY);
          const reMeasured = measureFootnote(blk.footnoteId, fromIdx, actualY);
          const isPartial =
            blk === sim.blocks[sim.blocks.length - 1] &&
            sim.carryOuts.some((c) => c.footnoteId === blk.footnoteId && c.fromLineIdx > fromIdx);
          const expectedFullH = isPartial
            ? reMeasured.lineHeightsMm
                .slice(0, blk.lines.length)
                .reduce((acc, h) => acc + h, 0)
            : reMeasured.totalHeightMm;
          if (Math.abs(expectedFullH - blk.heightMm) > FOOTNOTE_Y_EPSILON_MM) {
            heightChanged = true;
          } else {
            blk.lines = reMeasured.lines.slice(0, blk.lines.length);
          }
        }
      }
      if (anyHintMismatch) {
        yRefinementCount++;
        if (heightChanged) continue;
      }
    }
    const ruleY = noteTopY - (rule.enabled ? rule.offsetMm : 0);
    for (const blk of sim.blocks) blk.yMm = noteTopY + blk.yMm;

    return {
      result: {
        occupiedHeightMm: Math.max(0, areaHeightMm),
        ruleY,
        rule,
        blocks: sim.blocks,
        ...(sim.carryOuts.length > 0 ? { carryOverOut: sim.carryOuts[0] } : {}),
        bodyMaxBottomMm: Math.min(columnHeightMm, Math.max(0, noteTopY - sim.headroomMm)),
        bodyLineCount: activeLines.length,
      },
      carryOuts: sim.carryOuts,
    };
  }

  // 반복 상한 — 현행 해석 고정(빈 밴드 + 전 잔여 이월).
  return {
    result: {
      occupiedHeightMm: 0,
      ruleY: columnHeightMm,
      rule: options.continuationRuleAbove,
      blocks: [],
      ...(carryList[0] !== undefined && { carryOverOut: carryList[0] }),
      bodyMaxBottomMm: columnHeightMm,
      bodyLineCount: activeLines.length,
    },
    carryOuts: [...carryList],
  };
};
/**
 * 읽기 순서의 특정 각주(`targetFootnoteId`)가 처음 등장하는 줄부터 그 이후의
 * 모든 본문 줄을 트리밍한다. 스팬 각주 밴드가 넘칠 때 앞쪽 각주를 우선 보존하기
 * 위해 뒤쪽 각주부터 제거할 때 사용한다.
 *
 * @param activePerCol - 현재 활성 컬럼별 본문 줄 목록
 * @param targetFootnoteId - 제거할(이월할) 각주 ID
 * @returns 해당 각주 및 그 이후 줄이 제거된 컬럼별 본문 줄 목록
 */
const trimFromFootnoteInReadingOrder = (
  activePerCol: readonly (readonly BodyLineMetrics[])[],
  targetFootnoteId: string,
): BodyLineMetrics[][] => {
  let found = false;
  return activePerCol.map((col) => {
    if (found) return [];
    const idx = col.findIndex((line) => line.footnoteIds.includes(targetFootnoteId));
    if (idx === -1) return [...col];
    found = true;
    return col.slice(0, idx);
  });
};

const isPrefixOf = (prefix: readonly string[], full: readonly string[]): boolean => {
  if (prefix.length > full.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i] !== full[i]) return false;
  }
  return true;
};

/**
 * 뒤쪽 각주 우선 제거로 인해 `effectiveBottom`보다 위쪽 줄이 잘린 컬럼이 있으면
 * 해당 컬럼의 이월 한계(`pushedBodyLimitsMm`)를 산출한다.
 */
const computeSpanningPushedLimitsIfNeeded = (
  columnsBodyLines: readonly (readonly BodyLineMetrics[])[],
  activePerCol: readonly (readonly BodyLineMetrics[])[],
  effectiveBottom: number,
): number[] | undefined => {
  let needsPerCol = false;
  let pushedOut = false;
  const limits = activePerCol.map((col, c) => {
    if (pushedOut) return 0;
    const orig = columnsBodyLines[c] ?? [];
    if (col.length < orig.length) {
      const firstDropped = orig[col.length];
      if (firstDropped !== undefined && firstDropped.bottomMm <= effectiveBottom + FOOTNOTE_LINE_KEY_EPSILON_MM) {
        needsPerCol = true;
        pushedOut = true;
        const lastKept = col[col.length - 1];
        return lastKept !== undefined ? lastKept.bottomMm : 0;
      }
    }
    return effectiveBottom;
  });
  return needsPerCol ? limits : undefined;
};

export const solveSpanningFootnotes = (params: {
  columnHeightMm: number;
  columnsBodyLines: readonly (readonly BodyLineMetrics[])[];
  carryOverNote?: FootnoteCarryOver;
  options: FootnoteOptions;
  measureFootnote: (footnoteId: string, fromLineIdx?: number, yOffsetMm?: number) => MeasuredFootnote;
  /** 본문 하단 앵커. 기본(false)은 InDesign처럼 컬럼 하단에 붙는다. */
  anchorToBody?: boolean;
  /**
   * true면 `TextFrameEngine`처럼 다단 컬럼 간 본문 리플로우가 가능한 호출자다.
   * `effectiveBottom`이 양수이고 밴드 상한 내라면, 앞쪽 컬럼 초과로 인해 뒤쪽 각주를
   * 성급히 제거하기 전에 균일 `effectiveBottom`으로 컬럼 리플로우를 먼저 시도한다.
   */
  allowColumnReflow?: boolean;
}): {
  sharedBandHeightMm: number;
  bodyLineCounts: number[];
  footnoteResult: FootnoteAreaResult;
  /**
   * 경계 진동 이월 확정 시 컬럼별 본문 하단 한계(mm) — 참조 줄과 각주를 함께 후속
   * 컬럼/프레임으로 이월한다(플랜 WU-NOTE-2). 미지정이면 `footnoteResult.bodyMaxBottomMm`
   * 를 전 컬럼에 적용한다(밴드 수렴 — 전 컬럼 동일 밴드 하단이 스팬 계약이다).
   */
  pushedBodyLimitsMm?: number[];
} => {
  const {
    columnHeightMm,
    columnsBodyLines,
    carryOverNote,
    options,
    measureFootnote,
    anchorToBody,
    allowColumnReflow,
  } = params;
  const anchorAtBodyBottom = anchorToBody === true;
  const rule = carryOverNote ? options.continuationRuleAbove : options.ruleAbove;
  const ruleHeightMm = rule.enabled ? rule.weightMm + rule.offsetMm : 0;
  const gapBeforeMm = options.minGapBeforeFirstFootnoteMm;
  const gapBetweenMm = options.spaceBetweenFootnotesMm;
  const maxBandHeightMm = resolveMaxFootnoteBandHeightMm(columnHeightMm, options);

  let activePerCol = columnsBodyLines.map((col) => [...col]);
  const yHints = new Map<string, number>();
  let yRefinementCount = 0;

  for (let iter = 0; iter < MAX_SPANNING_FOOTNOTE_PASSES + MAX_FOOTNOTE_Y_REFINEMENTS; iter++) {
    const allOrderedIds: string[] = [];
    const seen = new Set<string>();
    for (const col of activePerCol) {
      for (const line of col) {
        for (const fid of line.footnoteIds) {
          if (!seen.has(fid)) {
            seen.add(fid);
            allOrderedIds.push(fid);
          }
        }
      }
    }

    if (!carryOverNote && allOrderedIds.length === 0) {
      const trimmedExists = activePerCol.some(
        (col, c) => col.length !== (columnsBodyLines[c] ?? []).length,
      );
      if (!trimmedExists) {
        return {
          sharedBandHeightMm: 0,
          bodyLineCounts: activePerCol.map((c) => c.length),
          footnoteResult: {
            occupiedHeightMm: 0,
            ruleY: columnHeightMm,
            rule,
            blocks: [],
            bodyMaxBottomMm: columnHeightMm,
            bodyLineCount: 0,
          },
        };
      }
      const pushedPerCol = activePerCol.map((col, c) => {
        if (col.length === (columnsBodyLines[c] ?? []).length) return columnHeightMm;
        const lastKept = col[col.length - 1];
        return lastKept !== undefined ? lastKept.bottomMm : columnHeightMm;
      });
      return {
        sharedBandHeightMm: 0,
        bodyLineCounts: activePerCol.map((c) => c.length),
        footnoteResult: {
          occupiedHeightMm: 0,
          ruleY: columnHeightMm,
          rule,
          blocks: [],
          bodyMaxBottomMm: Math.min(...pushedPerCol),
          bodyLineCount: activePerCol[0]?.length ?? 0,
        },
        pushedBodyLimitsMm: pushedPerCol,
      };
    }

    const measuredList: { footnoteId: string; isContinuation: boolean; measured: MeasuredFootnote }[] = [];
    if (carryOverNote) {
      measuredList.push({
        footnoteId: carryOverNote.footnoteId,
        isContinuation: true,
        measured: measureFootnote(
          carryOverNote.footnoteId,
          carryOverNote.fromLineIdx,
          yHints.get(`${carryOverNote.footnoteId}@${carryOverNote.fromLineIdx}`),
        ),
      });
    }
    for (const fid of allOrderedIds) {
      if (carryOverNote && fid === carryOverNote.footnoteId) continue;
      measuredList.push({
        footnoteId: fid,
        isContinuation: false,
        measured: measureFootnote(fid, 0, yHints.get(`${fid}@0`)),
      });
    }

    const notesSum = measuredList.reduce((a, m) => a + m.measured.totalHeightMm, 0);
    const interGap = gapBetweenMm * Math.max(0, measuredList.length - 1);
    const totalNotes = notesSum + interGap;
    const sharedBandHeightMm = ruleHeightMm + gapBeforeMm + totalNotes;
    const effectiveBottom = columnHeightMm - sharedBandHeightMm;
    const withinBandLimit = sharedBandHeightMm <= maxBandHeightMm + FOOTNOTE_LINE_KEY_EPSILON_MM;

    const maxLastBottom = Math.max(0, ...activePerCol.map((col) => col[col.length - 1]?.bottomMm ?? 0));

    // 스팬 모드에서도 분할 각주 허용 시 1줄 이상 본문이 남았는데 각주가 넘치면 마지막 각주 분할
    if (
      options.allowSplitFootnotes &&
      measuredList.length > 0 &&
      (effectiveBottom < maxLastBottom - FOOTNOTE_LINE_KEY_EPSILON_MM || !withinBandLimit)
    ) {
      const minFirstBottom = Math.min(
        ...activePerCol.map((col) => {
          const first = col[0];
          return first !== undefined ? first.bottomMm : 0;
        }),
      );
      const availByBody = columnHeightMm - minFirstBottom - ruleHeightMm - gapBeforeMm;
      const availByBand = maxBandHeightMm - ruleHeightMm - gapBeforeMm;
      const availForNotes = Math.min(availByBody, availByBand);
      const prevItems = measuredList.slice(0, -1);
      const lastItem = measuredList[measuredList.length - 1];
      const prevNotesHeight =
        prevItems.reduce((acc, m) => acc + m.measured.totalHeightMm, 0) +
        gapBetweenMm * prevItems.length;
      const remainingForLast = availForNotes - prevNotesHeight;
      if (lastItem !== undefined && remainingForLast > 0) {
        let fitCount = 0;
        let usedH = 0;
        for (const h of lastItem.measured.lineHeightsMm) {
          if (usedH + h <= remainingForLast + FOOTNOTE_LINE_KEY_EPSILON_MM) {
            usedH += h;
            fitCount++;
          } else {
            break;
          }
        }
        if (fitCount >= 1 && fitCount < lastItem.measured.lines.length) {
          const finalTotalNotes = prevNotesHeight + usedH;
          const finalFnHeight = ruleHeightMm + gapBeforeMm + finalTotalNotes;
          const finalBandBottom = columnHeightMm - finalFnHeight;
          const keptPerCol = activePerCol.map((col) =>
            col.filter((l) => l.bottomMm <= finalBandBottom + FOOTNOTE_LINE_KEY_EPSILON_MM),
          );
          const pushedLimits = computeSpanningPushedLimitsIfNeeded(
            columnsBodyLines,
            keptPerCol,
            finalBandBottom,
          );
          const firstKeptBottom =
            minFirstBottom > finalBandBottom ? minFirstBottom + ruleHeightMm + gapBeforeMm : undefined;
          let cursorY = anchorAtBodyBottom
            ? (firstKeptBottom ?? columnHeightMm - finalTotalNotes)
            : columnHeightMm - finalTotalNotes;
          const refinement = refineMeasuredListAtActualY(
            measuredList,
            cursorY,
            gapBetweenMm,
            carryOverNote,
            yHints,
            yRefinementCount,
            measureFootnote,
          );
          yRefinementCount = refinement.nextRefinementCount;
          if (refinement.heightChanged) {
            continue;
          }
          const ruleY = cursorY - (rule.enabled ? rule.offsetMm : 0);
          const blocks: LaidOutFootnoteBlock[] = [];
          for (const prev of prevItems) {
            blocks.push({
              footnoteId: prev.footnoteId,
              isContinuation: prev.isContinuation,
              yMm: cursorY,
              heightMm: prev.measured.totalHeightMm,
              lines: prev.measured.lines,
              hangIndentMm: prev.measured.hangIndentMm,
            });
            cursorY += prev.measured.totalHeightMm + gapBetweenMm;
          }
          blocks.push({
            footnoteId: lastItem.footnoteId,
            isContinuation: lastItem.isContinuation,
            yMm: cursorY,
            heightMm: usedH,
            lines: lastItem.measured.lines.slice(0, fitCount),
            hangIndentMm: lastItem.measured.hangIndentMm,
          });
          const baseOffset = lastItem.isContinuation && carryOverNote ? carryOverNote.fromLineIdx : 0;
          return {
            sharedBandHeightMm: finalFnHeight,
            bodyLineCounts: keptPerCol.map((c) => c.length),
            footnoteResult: {
              occupiedHeightMm: finalFnHeight,
              ruleY,
              rule,
              blocks,
              carryOverOut: {
                footnoteId: lastItem.footnoteId,
                fromLineIdx: baseOffset + fitCount,
                rule: options.continuationRuleAbove,
              },
              bodyMaxBottomMm: finalBandBottom,
              bodyLineCount: keptPerCol[0]?.length ?? 0,
            },
            ...(pushedLimits !== undefined && { pushedBodyLimitsMm: pushedLimits }),
          };
        }
      }
    }

    if (!withinBandLimit) {
      if (allOrderedIds.length > 0) {
        const lastFid = allOrderedIds[allOrderedIds.length - 1];
        if (lastFid !== undefined) {
          activePerCol = trimFromFootnoteInReadingOrder(activePerCol, lastFid);
          continue;
        }
      } else if (carryOverNote !== undefined) {
        return {
          sharedBandHeightMm: 0,
          bodyLineCounts: activePerCol.map((c) => c.length),
          footnoteResult: {
            occupiedHeightMm: 0,
            ruleY: columnHeightMm,
            rule,
            blocks: [],
            carryOverOut: carryOverNote,
            bodyMaxBottomMm: columnHeightMm,
            bodyLineCount: activePerCol[0]?.length ?? 0,
          },
        };
      }
    }

    const trimmedPerCol = activePerCol.map((col) =>
      col.filter((l) => l.bottomMm <= effectiveBottom + FOOTNOTE_LINE_KEY_EPSILON_MM),
    );
    const trimmedIds: string[] = [];
    const trimmedSeen = new Set<string>();
    for (const col of trimmedPerCol) {
      for (const line of col) {
        for (const fid of line.footnoteIds) {
          if (!trimmedSeen.has(fid)) {
            trimmedSeen.add(fid);
            trimmedIds.push(fid);
          }
        }
      }
    }

    // 다단 리플로우 가능한 엔진(`TextFrameEngine`)이 호출한 경우, 앞쪽 컬럼이 아직
    // `effectiveBottom`으로 리플로우되지 않아 일부 각주가 잘렸다면 뒤쪽 각주를 바로
    // 버리지 않고 균일 `effectiveBottom`을 반환해 컬럼 간 리플로우를 먼저 시도한다.
    if (
      allowColumnReflow === true &&
      withinBandLimit &&
      effectiveBottom > 0 &&
      trimmedIds.length < allOrderedIds.length &&
      columnsBodyLines.some((col) => (col[col.length - 1]?.bottomMm ?? 0) > effectiveBottom + FOOTNOTE_LINE_KEY_EPSILON_MM)
    ) {
      return {
        sharedBandHeightMm,
        bodyLineCounts: trimmedPerCol.map((c) => c.length),
        footnoteResult: {
          occupiedHeightMm: sharedBandHeightMm,
          ruleY: columnHeightMm - totalNotes - (rule.enabled ? rule.offsetMm : 0),
          rule,
          blocks: [],
          bodyMaxBottomMm: effectiveBottom,
          bodyLineCount: trimmedPerCol[0]?.length ?? 0,
        },
      };
    }

    // 컬럼별 물리 경계 트리밍만으로는 앞쪽 컬럼의 각주가 뒤쪽 컬럼의 각주보다 먼저
    // 잘리거나(읽기 순서 역전) 앞쪽 각주 단독으로는 들어갈 수 있는 경우에도 함께 잘린다.
    // 읽기 순서상 뒤쪽 각주부터 제거해 앞쪽 각주에 우선권을 부여한다.
    if (
      allOrderedIds.length > 1 &&
      (!isPrefixOf(trimmedIds, allOrderedIds) || trimmedIds.length === 0)
    ) {
      const lastFid = allOrderedIds[allOrderedIds.length - 1];
      if (lastFid !== undefined) {
        activePerCol = trimFromFootnoteInReadingOrder(activePerCol, lastFid);
        continue;
      }
    }

    const changed = trimmedPerCol.some((col, idx) => {
      const prevCol = activePerCol[idx];
      return prevCol !== undefined && col.length !== prevCol.length;
    });
    activePerCol = trimmedPerCol;

    if (!changed) {
      const bodyCursorY = maxLastBottom + ruleHeightMm + gapBeforeMm;
      const bottomCursorY = columnHeightMm - totalNotes;
      let cursorY = anchorAtBodyBottom
        ? (bodyCursorY > bottomCursorY ? bottomCursorY : bodyCursorY)
        : bottomCursorY;
      const refined = refineMeasuredListAtActualY(
        measuredList,
        cursorY,
        gapBetweenMm,
        carryOverNote,
        yHints,
        yRefinementCount,
        measureFootnote,
      );
      yRefinementCount = refined.nextRefinementCount;
      if (refined.heightChanged) continue;
      const pushedLimits = computeSpanningPushedLimitsIfNeeded(
        columnsBodyLines,
        activePerCol,
        effectiveBottom,
      );
      const ruleY = cursorY - (rule.enabled ? rule.offsetMm : 0);
      const blocks: LaidOutFootnoteBlock[] = measuredList.map((item) => {
        const blk: LaidOutFootnoteBlock = {
          footnoteId: item.footnoteId,
          isContinuation: item.isContinuation,
          yMm: cursorY,
          heightMm: item.measured.totalHeightMm,
          lines: item.measured.lines,
          hangIndentMm: item.measured.hangIndentMm,
        };
        cursorY += item.measured.totalHeightMm + gapBetweenMm;
        return blk;
      });
      return {
        sharedBandHeightMm,
        bodyLineCounts: activePerCol.map((c) => c.length),
        footnoteResult: {
          occupiedHeightMm: sharedBandHeightMm,
          ruleY,
          rule,
          blocks,
          bodyMaxBottomMm: effectiveBottom,
          bodyLineCount: activePerCol[0]?.length ?? 0,
        },
        ...(pushedLimits !== undefined && { pushedBodyLimitsMm: pushedLimits }),
      };
    }
  }

  return {
    sharedBandHeightMm: 0,
    bodyLineCounts: activePerCol.map((c) => c.length),
    footnoteResult: {
      occupiedHeightMm: 0,
      ruleY: columnHeightMm,
      rule,
      blocks: [],
      bodyMaxBottomMm: columnHeightMm,
      bodyLineCount: activePerCol[0]?.length ?? 0,
    },
  };
};

export type FootnoteGlyphRect = {
  kind: "underline" | "breakline";
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
  colorName: string;
  colorTint?: number;
  colorOverprint?: boolean;
};

export type FootnoteGlyph = {
  char: string;
  /**
   * 표시 컨텐츠(번호 prefix 포함) 내 오프셋.
   *
   * 첫(단일) 블록은 전체 표시 컨텐츠의 절대 오프셋이다. 분할(carryOver)된
   * 각주는 캐리 부분만 블록 라인 슬라이스에 들어오므로 continuation 블록은
   * `displayAcc`가 블록 로컬 0부터 누적된다 — 교차 블록 커서·선택(WU-E 계획)은
   * note-절대 커버리지 계층에서 블록 로컬↔본문 절대 값을 정렬해야 한다.
   * 각주 인컨텍스트 편집이 표시 오프셋 ↔ note 본문 오프셋
   * (`footnoteDisplayOffsetToNoteOffset`)을 환산할 때 소비한다.
   */
  sourceOffset: number;
  xMm: number;
  yMm: number;
  widthMm: number;
  fontSizeMm: number;
  lineMaxFontSizeMm: number;
  baselineShiftMm?: number;
  inlineStyle?: TextInlineStyle;
  /** 요청 폰트에 미등록인 글리프 여부 — DOM 렌더 하이라이트·Preflight가 소비한다. */
  missing?: boolean;
};

export type FootnoteGlyphBlock = {
  footnoteId: string;
  isContinuation: boolean;
  /**
   * 이 블록 최초 문자의 표시 컨텐츠 절대 오프셋.
   *
   * 첫 블록은 0(prefix 시작), 이월(carryOver) 블록은 앞 블록들의 표시 컨텐츠
   * 문자 수 합이다. glyph `sourceOffset`(블록 로컬)과 합산하면 **엔진 체인**
   * 표시 오프셋이 된다 — 타 프레임 체인 정렬은 편집 계층 체인 베이스 소관이다.
   */
  sourceOffsetBase: number;
  /** 이 블록이 소유한 표시 컨텐츠 문자 수 (raw 파트 합산 — 스트립·0폭 슬롯 포함). 편집 계층 커버리지가 소비. */
  chars: number;
  /** 블록 표면 상단/높이(mm) — 원본 `LaidOutFootnoteBlock`에서 전달 (textarea 배치 등 편집 계층 소비용). */
  yMm: number;
  heightMm: number;
  glyphs: FootnoteGlyph[];
  decos: FootnoteGlyphRect[];
  /** 빈 라인(개행만 있는 라인 — glyph 없음)의 표시 오프셋·위치. 커서·클릭·내비게이션이 소비. */
  emptyLines: FootnoteEmptyLine[];
  /**
   * 렌더 라인(빈 라인 제외)이 소유한 개행 슬롯의 체인 로컬 표시 오프셋 — 라인 순서.
   * 커서 주차가 소비한다: 표시 오프셋이 이 슬롯이면 본문 `getCursorPlacement`의
   * 개행 경계 예외와 동일하게 bias 무관 이전 라인 끝에 주차한다.
   */
  newlineSlots: number[];
};

/** 빈 라인(개행 \n만 있는 라인)의 표시 오프셋·기하. glyph가 없으므로 별도로 기록한다. */
export type FootnoteEmptyLine = {
  /** 빈 라인의 개행 \n 슬롯 표시 오프셋 (prefix 포함 — glyph `sourceOffset`와 같은 좌표계). */
  sourceOffset: number;
  /** 빈 라인 시작 x(mm) — 컬럼 왼쪽(`colLeftMm`). */
  xMm: number;
  /** 빈 라인 top(mm, 블록 로컬 — glyph `yMm`와 같은 좌표계). */
  yMm: number;
  /** 빈 라인 높이(mm). */
  heightMm: number;
};

export type FootnoteGlyphArea = {
  isSpanning: boolean;
  colLeftMm: number;
  colWidthMm: number;
  rule: {
    xMm: number;
    yMm: number;
    widthMm: number;
    weightMm: number;
    style: NoteRuleOptions["style"];
    colorName: string;
    tint?: number;
    overprint?: boolean;
  } | null;
  blocks: FootnoteGlyphBlock[];
};

/**
 * 글자 기하 산출에 필요한 글자 메트릭 제공자 계약 — `TextFrameEngine`이 만족한다.
 * 표 하단 스트림의 블록 렌더 서브 엔진도 글자 폭·세로 오프셋을 제공한다(WU-F4).
 */
export type FootnoteGlyphMetrics = {
  getCharWidths(char: string, inlineStyle?: TextInlineStyle): { swidth: number };
  _getCharVerticalOffset(
    lineMaxFontSizeMm: number,
    fontSizeMm: number,
    baselineShiftMm: number,
  ): number;
  isMissingGlyph(char: string, inlineStyle?: TextInlineStyle): boolean;
};

/**
 * 각주 영역의 글자·장식 기하를 산출하는 **공유 핵심부** — 텍스트 프레임
 * (`buildFootnoteGlyphAreas`)과 표 하단 스트림(`buildTableFootnoteGlyphAreas`)이
 * 같은 산출을 공유한다(플랜 WU-F4 — 복사 금지 단일 소스).
 */
const collectFootnoteGlyphAreasCore = (
  metrics: FootnoteGlyphMetrics,
  placements: readonly {
    isSpanning: boolean;
    colLeftMm: number;
    colWidthMm: number;
    fnResult: FootnoteAreaResult | null;
  }[],
  defaultFnFs: number,
): FootnoteGlyphArea[] => {
  const areas: FootnoteGlyphArea[] = [];
  // 노트별 이월 체인 base — 같은 노트의 블록 나열 순서(컬럼·프레임 경계 포함) = 표시 컨텐츠 순서.
  // 영역 루프 밖에 두어 이월 체인(base 누적)이 컬럼·프레임 경계를 넘어 유지된다.
  const blockBase = new Map<string, number>();
  for (const placement of placements) {
    const fnArea = placement.fnResult;
    const colW = placement.colWidthMm;
    const colLeftMm = placement.colLeftMm;
    if (!fnArea || fnArea.blocks.length === 0) {
      continue;
    }
    const ruleBlock: FootnoteGlyphArea["rule"] = fnArea.rule.enabled && isPositiveFiniteNumber(fnArea.rule.weightMm)
      ? {
          xMm: colLeftMm + (fnArea.rule.leftIndentMm ?? 0),
          yMm: fnArea.ruleY,
          widthMm: fnArea.rule.widthMm ?? colW,
          weightMm: fnArea.rule.weightMm,
          style: fnArea.rule.style,
          colorName: fnArea.rule.color,
          ...(fnArea.rule.tint !== undefined && { tint: fnArea.rule.tint }),
          ...(fnArea.rule.overprint !== undefined && { overprint: fnArea.rule.overprint }),
        }
      : null;
    const blocks: FootnoteGlyphBlock[] = [];
    for (const blk of fnArea.blocks) {
      const glyphs: FootnoteGlyph[] = [];
      const decos: FootnoteGlyphRect[] = [];
      const emptyLines: FootnoteEmptyLine[] = [];
      const newlineSlots: number[] = [];
      // 블록 로컬 누적 — 절대 정렬은 이 블록의 첫 문자 절대 오프셋(sourceOffsetBase)으로 한다
      let displayAcc = 0;
      // 라인 누적 top(블록 로컬) — 이전 라인들의 lineHeight 합. glyph·장식 rect의
      // 블록 로컬 y에 더해진다. 누락되면 래핑된 노트의 모든 라인이 같은 y에 중첩되어
      // (밴드 렌더·캐럿·히트·선택·인쇄의 공통 소스) 라인 구분이 소실된다. 측정
      // (`measureFootnoteWithEngine`)의 블록 높이 산출과 동일한 라인 스택이다.
      let lineTopMm = 0;
      for (const fnLine of blk.lines) {
        const fnMaxFs = fnLine.maxFontSize ?? defaultFnFs;
        let fnPartStartMm = 0;
        const glyphsBefore = glyphs.length;
        // 라인이 소모한 표시 슬롯 수 판정용 — trailing 빈 줄 판별의 근거
        // (공백 전용 마지막 라인은 glyph 없어도 슬롯을 소모한다).
        const displayAccBeforeLine = displayAcc;
        for (let pi = 0; pi < fnLine.parts.length; pi++) {
          const part = fnLine.parts[pi];
          if (!part || part.content.length === 0) {
            if (part) fnPartStartMm += part.left + part.width;
            continue;
          }
          fnPartStartMm += part.left;
          const partAbsLeft = colLeftMm + fnPartStartMm;
          const charOffsets = part.charOffsets;
          const { stripStart, stripEnd } = computeStripRange(part, fnLine, pi);
          for (let j = stripStart; j < stripEnd; j++) {
            const ch = part.content[j];
            if (!ch || ch.length === 0 || ch === "\r" || ch === INLINE_MARKER_SENTINEL || ch === NORMAL_TAB_CHAR || ch === RIGHT_INDENT_TAB_CHAR) continue;
            const ist = part.inlineStyles?.[j];
            const chFs = ist?.fontSize ?? defaultFnFs;
            const glyphStyle = { fontSize: chFs, ...ist };
            const k = j - stripStart;
            const chX = charOffsets !== undefined && k < charOffsets.length ? (charOffsets[k] ?? 0) : 0;
            glyphs.push({
              char: ch,
              sourceOffset: displayAcc + j,
              xMm: partAbsLeft + chX,
              yMm: blk.yMm + lineTopMm + metrics._getCharVerticalOffset(fnMaxFs, chFs, ist?.baselineShift ?? 0),
              widthMm: metrics.getCharWidths(ch, glyphStyle).swidth,
              fontSizeMm: chFs,
              lineMaxFontSizeMm: fnMaxFs,
              missing: metrics.isMissingGlyph(ch, glyphStyle),
              ...(ist?.baselineShift !== undefined && { baselineShiftMm: ist.baselineShift }),
              ...(ist !== undefined && { inlineStyle: ist }),
            });
          }
          for (const deco of part.decorationRects ?? []) {
            decos.push({
              kind: deco.kind,
              xMm: partAbsLeft + deco.x,
              yMm: blk.yMm + lineTopMm + deco.y,
              widthMm: deco.width,
              heightMm: deco.height,
              colorName: deco.colorName ?? "",
              ...(deco.colorTint !== undefined && { colorTint: deco.colorTint }),
              ...(deco.colorOverprint !== undefined && { colorOverprint: deco.colorOverprint }),
            });
          }
          displayAcc += part.content.length;
          fnPartStartMm += part.width;
        }
        // 빈 라인(개행만 있는 라인 — glyph 없음)을 기록한다. glyph가 없으면 커서·
        // 클릭·내비게이션이 이 라인을 인식하지 못하므로, \n 슬롯의 표시 오프셋과 위치를
        // 남긴다(비-빈 라인은 glyph가 그 자체로 위치를 제공하므로 기록하지 않는다).
        if (glyphs.length === glyphsBefore && fnLine.endOfBlock === true && fnLine.endOfText !== true) {
          emptyLines.push({
            // 체인 로컬 표시 오프셋 — `enumerateFootnoteGlyphsFromAreas`가 glyph에
            // 더하는 `sourceOffsetBase`와 동일하게 블록 base를 합산한다.
            sourceOffset: (blockBase.get(blk.footnoteId) ?? 0) + displayAcc,
            // hanging indent 시 빈 라인(개행 전용 라인)도 본문 라인과 같은 마커 폭에 정렬한다.
            xMm: colLeftMm + blk.hangIndentMm,
            yMm: blk.yMm + lineTopMm,
            heightMm: fnLine.lineHeight ?? defaultFnFs,
          });
        }
        // 문서 끝 trailing \n이 만든 마지막 빈 줄(endOfText 전용 빈 라인)을 기록한다.
        // 이 라인은 밴드에 실제 라인 높이로 조판되지만(endOfText=true, endOfBlock=false,
        // 표시 슬롯 소모 0), 위의 빈 라인 분기(endOfBlock 게이트)는 건너뛴다. 기록이
        // 없으면 "마지막 라인 끝 Enter" 직후 커서(문단 길이 = 이 줄의 시작)가
        // emptyLines 매치도 glyph 탐색도 실패해 past-end 폴백(마지막 glyph 우측)에
        // 주차된다 — 커서가 Enter 이전 위치에 머무는 결함 + 그 상태 타이핑·클릭·라인
        // 이동의 논리/가시 어긋남(verify-note-edit의 마지막 줄 결함). 라인이 표시 슬롯을
        // 소모하면(공백 전용 라인 등) past-end가 이 라인의 시작이 아니므로 기록하지
        // 않는다 — 그때의 past-end 주차(마지막 glyph 우측)는 정확하며 변경 금지.
        if (
          glyphs.length === glyphsBefore
          && displayAcc === displayAccBeforeLine
          && fnLine.endOfText === true
        ) {
          emptyLines.push({
            sourceOffset: (blockBase.get(blk.footnoteId) ?? 0) + displayAcc,
            xMm: colLeftMm + blk.hangIndentMm,
            yMm: blk.yMm + lineTopMm,
            heightMm: fnLine.lineHeight ?? defaultFnFs,
          });
        }
        lineTopMm += fnLine.lineHeight ?? 0;
        // 블록 경계 \n 슬롯 (\n 포함 노트의 표시 공간을 `prefix + plain` 1:1로 닫는다).
        // 파트는 렌더 문자만 담아 \n를 소거하는데, 표시↔note 환산
        // (`footnoteDisplayOffsetToNoteOffset` = display − prefix)은 그 슬롯을
        // 전제한다. 소거하면 첫 \n 이후의 모든 소비자(히트·캐럿·라인·선택·차고)가
        // 노트 논리 오프셋에서 \n 수만큼 앞당겨진다(endOfText 라인은 소스 \n가
        // 이미 앞 라인의 경계 슬롯으로 계수되므로 슬롯을 더하지 않는다).
        if (fnLine.endOfBlock === true && fnLine.endOfText !== true) {
          // 렌더 라인(빈 라인 제외)의 개행 슬롯 — 커서 주차 소비(caret \n 예외).
          // 빈 라인의 슬롯은 emptyLines.sourceOffset이 단일 소유한다(주차 = 빈 라인 시작).
          if (glyphs.length > glyphsBefore) {
            newlineSlots.push((blockBase.get(blk.footnoteId) ?? 0) + displayAcc);
          }
          displayAcc += 1;
        }
      }
      // 이월 체인 — displayAcc(raw 파트 합산 — 스트립·0폭 문자 슬롯 포함)가 이 블록이
      // 소유한 표시 컨텐츠 문자 수다. chars는 블록 데이터에 실려 편집 계층 커버리지가 재합산하지 않는다.
      blocks.push({
        footnoteId: blk.footnoteId,
        isContinuation: blk.isContinuation,
        sourceOffsetBase: blockBase.get(blk.footnoteId) ?? 0,
        chars: displayAcc,
        yMm: blk.yMm,
        heightMm: blk.heightMm,
        glyphs,
        decos,
        emptyLines,
        newlineSlots,
      });
      blockBase.set(blk.footnoteId, (blockBase.get(blk.footnoteId) ?? 0) + displayAcc);
    }
    areas.push({ isSpanning: placement.isSpanning, colLeftMm, colWidthMm: colW, rule: ruleBlock, blocks });
  }
  return areas;
};

/**
 * 각주 영역의 글자·장식 기하를 단일 소스로 산출한다. 인쇄(paragraph-print),
 * 캔버스(paragraph-canvas), DOM(text-frame.element)이 이 산출을 소비해
 * 세 경로의 좌표·순회 중복을 없앤다. 스타일 해석(CMYK/명령/span)은 각 소비자가
 * `inlineStyle` 해석으로 수행한다.
 */
export const buildFootnoteGlyphAreas = (engine: TextFrameEngine): FootnoteGlyphArea[] => {
  const fnAreas = engine.footnoteAreaResults;
  if (fnAreas.length === 0) return [];
  const colWidths = engine.columnWidths;
  const gaps = engine.gaps;
  const isSpanning = fnAreas.length === 1 && engine.columnContents.length > 1;
  const { textStyle: fnEffText } = engine.resolveFootnoteEffectiveStyles();
  const defaultFnFs = fnEffText.fontSize ?? engine.effectiveTextStyle.fontSize ?? DEFAULT_FONT_SIZE;
  const totalFrameW = engine.columnContents.length === 1
    ? (colWidths[0] ?? 0)
    : colWidths.reduce((a, b) => a + b, 0) + gaps.reduce((a, b) => a + b, 0);
  let colLeftMm = 0;
  const placements: {
    isSpanning: boolean;
    colLeftMm: number;
    colWidthMm: number;
    fnResult: FootnoteAreaResult | null;
  }[] = [];
  for (let c = 0; c < fnAreas.length; c++) {
    const colW = isSpanning ? totalFrameW : (colWidths[c] ?? 0);
    placements.push({ isSpanning, colLeftMm, colWidthMm: colW, fnResult: fnAreas[c] ?? null });
    colLeftMm += colW + (gaps[c] ?? 0);
  }
  return collectFootnoteGlyphAreasCore(engine, placements, defaultFnFs);
};

/**
 * 표 스토리 조각 프레임 하단 각주 스트림의 확정 상태(WU-F2).
 * `TableEngine.tableFootnoteArea`로 설치되며 DOM·인쇄·글자 기하가 소비한다.
 */
export type TableFootnoteAreaData = {
  /** 프레임 콘텐츠 박스 기준 solver 결과 — rule/ruleY/blocks/carryOverOut/occupiedHeightMm. */
  result: FootnoteAreaResult;
  /** 각주 기하·인쇄 변환에 쓰는 글자 메트릭 소스 엔진(레이아웃하지 않는다). */
  metricsEngine: TextFrameEngine;
  /** 밴드 폭 = 프레임 콘텐츠 폭(mm). */
  frameContentWidthMm: number;
  /**
   * 밴드 좌표계(프레임 콘텐츠 박스) 원점의 표 요소 내 오프셋(mm) — 프레임 패딩 인셋.
   * DOM 밴드·캐럿/선택 오버레이가 엔진 좌표를 화면에 두기 위해 공유한다(단일 소스 —
   * DOM이 부모 프레임 패딩을 재구성하지 않는다).
   */
  frameContentOffsetMm: { left: number; top: number };
  /** 각주 문단 스타일 기반 기본 글자 크기(mm) — 라인 `maxFontSize` 누락 시 폴백. */
  defaultFontSizeMm: number;
  /** 스트림 해석에 사용된 리소스(폰트/컬러 레지스트리) — 인쇄 변환 소비. */
  resources: EngineResources;
  /**
   * noteId → 표시 prefix(noteNumberText+separator) — 스트림 노트 편집 계층이
   * 표시↔본문 오프셋을 환산할 때 소비한다(텍스트 프레임 `getFootnotePrefix` 동형).
   */
  notePrefixes: ReadonlyMap<string, { noteNumberText: string; separator: string }>;
};

/**
 * 표 스토리 조각 프레임 하단 각주 스트림(`TableEngine.tableFootnoteArea`)의
 * 글자 기하 — 프레임 콘텐츠 박스 기준 단일 영역이다(WU-F4/F5).
 */
export const buildTableFootnoteGlyphAreas = (
  engine: { tableFootnoteArea?: TableFootnoteAreaData },
): FootnoteGlyphArea[] => {
  const areaData = engine.tableFootnoteArea;
  if (!areaData || areaData.result.blocks.length === 0) return [];
  const metrics = areaData.metricsEngine;
  return collectFootnoteGlyphAreasCore(
    metrics,
    [{ isSpanning: true, colLeftMm: 0, colWidthMm: areaData.frameContentWidthMm, fnResult: areaData.result }],
    areaData.defaultFontSizeMm,
  );
};

/** 표시 컨텐츠 선두의 번호 prefix(`noteNumberText + separator`) 길이. */
export const footnotePrefixLength = (noteNumberText: string, separator: string): number =>
  noteNumberText.length + separator.length;

/** 표시 컨텐츠 절대 오프셋을 note 본문 오프셋으로 환산한다 (하한 0 클램프). */
export const footnoteDisplayOffsetToNoteOffset = (
  displayOffset: number,
  noteNumberText: string,
  separator: string,
): number => Math.max(0, displayOffset - footnotePrefixLength(noteNumberText, separator));

/** note 본문 오프셋을 표시 컨텐츠 절대 오프셋으로 환산한다 (음수는 0 클램프). */
export const footnoteNoteOffsetToDisplayOffset = (
  noteOffset: number,
  noteNumberText: string,
  separator: string,
): number => footnotePrefixLength(noteNumberText, separator) + Math.max(0, noteOffset);

/** 클릭 지점 히트 결과 — 커서가 놓이는 표시 컨텐츠 경계 오프셋. */
export type FootnoteBlockHit = {
  footnoteId: string;
  displayOffset: number;
  isContinuation: boolean;
};

/** 히트 → note 절대 표시/논리 오프셋 환산 (체인 베이스 + prefix 단일 소스). */
export const resolveNoteOffsetFromHit = (
  hit: FootnoteBlockHit | undefined,
  footnoteId: string,
  prefix: { noteNumberText: string; separator: string },
  chainDisplayBase: number,
): { displayOffset: number; noteOffset: number } | undefined => {
  if (hit === undefined || hit.footnoteId !== footnoteId) return undefined;
  const displayOffset = chainDisplayBase + hit.displayOffset;
  return {
    displayOffset,
    noteOffset: footnoteDisplayOffsetToNoteOffset(displayOffset, prefix.noteNumberText, prefix.separator),
  };
};

/** 커서 배치 rect (프레임 로컬 mm). */
export type FootnoteCaretRect = {
  xMm: number;
  yMm: number;
  heightMm: number;
};

/** 이월 체인을 **엔진 로컬** 표시 오프셋으로 정렬한 glyph 나열 — `sourceOffset = sourceOffsetBase(프레임 내 체인) + 블록 로컬`. */
export const enumerateFootnoteGlyphsFromAreas = (
  areas: readonly FootnoteGlyphArea[],
  footnoteId: string,
): FootnoteGlyph[] => {
  const out: FootnoteGlyph[] = [];
  for (const area of areas) {
    for (const blk of area.blocks) {
      if (blk.footnoteId !== footnoteId) continue;
      for (const g of blk.glyphs) {
        out.push({ ...g, sourceOffset: blk.sourceOffsetBase + g.sourceOffset });
      }
    }
  }
  return out;
};

export const enumerateFootnoteGlyphs = (
  engine: TextFrameEngine,
  footnoteId: string,
): FootnoteGlyph[] => enumerateFootnoteGlyphsFromAreas(buildFootnoteGlyphAreas(engine), footnoteId);

/** 조각 프레임 하단 스트림의 glyph 나열 — 본문 편집 계층과 동일 계약(엔진 체인 로컬 오프셋). */
export const enumerateTableFootnoteGlyphs = (
  engine: { tableFootnoteArea?: TableFootnoteAreaData },
  footnoteId: string,
): FootnoteGlyph[] => enumerateFootnoteGlyphsFromAreas(buildTableFootnoteGlyphAreas(engine), footnoteId);

/** 빈 라인(개행만 있는 라인) 나열 — `sourceOffset`은 이미 체인 로컬(블록 base 합산 완료). */
export const enumerateFootnoteEmptyLinesFromAreas = (
  areas: readonly FootnoteGlyphArea[],
  footnoteId: string,
): FootnoteEmptyLine[] => {
  const out: FootnoteEmptyLine[] = [];
  for (const area of areas) {
    for (const blk of area.blocks) {
      if (blk.footnoteId !== footnoteId) continue;
      for (const empty of blk.emptyLines) out.push({ ...empty });
    }
  }
  return out;
};

export const enumerateFootnoteEmptyLines = (
  engine: TextFrameEngine,
  footnoteId: string,
): FootnoteEmptyLine[] => enumerateFootnoteEmptyLinesFromAreas(buildFootnoteGlyphAreas(engine), footnoteId);

export const enumerateTableFootnoteEmptyLines = (
  engine: { tableFootnoteArea?: TableFootnoteAreaData },
  footnoteId: string,
): FootnoteEmptyLine[] => enumerateFootnoteEmptyLinesFromAreas(buildTableFootnoteGlyphAreas(engine), footnoteId);

/**
 * 같은 시각 라인에 속한 glyph의 baseline 키(`yMm + fontSizeMm + baselineShiftMm`).
 *
 * @param glyph - 각주 글리프
 * @returns 라인 식별용 baseline 위치(mm)
 * @throws 없음
 */
const footnoteBaselineKey = (glyph: FootnoteGlyph): number =>
  glyph.yMm + glyph.fontSizeMm + (glyph.baselineShiftMm ?? 0);

/** 각주 글리프 라인 — 시각 라인 하나의 x 범위와 세로 기하(mm). */
export type FootnoteGlyphLine = {
  /** 라인 첫 glyph의 표시 오프셋 */
  from: number;
  /** 라인 마지막 glyph 다음 표시 오프셋 */
  to: number;
  /** 라인 좌측 x(mm) */
  fromMm: number;
  /** 라인 우측 x(mm) */
  toMm: number;
  /** 라인 상단(mm) */
  topMm: number;
  /** 라인 높이(mm) — 그 라인의 최대 글자 크기 */
  heightMm: number;
  /** 라인 최하단(mm) — 밑줄 위치 */
  bottomMm: number;
};

/**
 * 각주 글리프를 시각 라인 단위로 묶는다.
 *
 * `topMm` 그룹핑은 정확히 같은 `yMm`을 공유하는 glyph만 합친다 — 같은 라인에서도
 * 첨자·혼합 폰트 크기는 `yMm`이 다르므로 선택 하이라이트는 그대로 두고, baseline이
 * 같은 라인 판정이 필요한 곳(내비게이션·조합 밑줄)은 별도 헬퍼를 쓴다.
 *
 * @param glyphs - 엔진 체인 로컬 표시 오프셋을 가진 glyph 나열(읽기 순서)
 * @returns 라인별 밴드(x는 mm, `bottomMm`은 글자 하단)
 * @throws 없음
 */
export const groupFootnoteGlyphsIntoLines = (
  glyphs: readonly FootnoteGlyph[],
): FootnoteGlyphLine[] => {
  const lines: FootnoteGlyphLine[] = [];
  for (const glyph of glyphs) {
    const last = lines[lines.length - 1];
    if (last !== undefined && Math.abs(last.topMm - glyph.yMm) < FOOTNOTE_LINE_KEY_EPSILON_MM) {
      last.to = Math.max(last.to, glyph.sourceOffset + 1);
      last.fromMm = Math.min(last.fromMm, glyph.xMm);
      last.toMm = Math.max(last.toMm, glyph.xMm + glyph.widthMm);
      last.heightMm = Math.max(last.heightMm, glyph.lineMaxFontSizeMm);
      last.bottomMm = Math.max(last.bottomMm, glyph.yMm + glyph.fontSizeMm);
      continue;
    }
    lines.push({
      from: glyph.sourceOffset,
      to: glyph.sourceOffset + 1,
      fromMm: glyph.xMm,
      toMm: glyph.xMm + glyph.widthMm,
      topMm: glyph.yMm,
      heightMm: glyph.lineMaxFontSizeMm,
      bottomMm: glyph.yMm + glyph.fontSizeMm,
    });
  }
  return lines;
};

/** 각주 시각 라인 경계 — 표시 오프셋(체인 로컬) 기준. */
export type FootnoteLineBounds = { start: number; end: number };

/**
 * 표시 오프셋이 속한 시각 라인의 경계를 baseline 기준으로 산출한다.
 *
 * 개행 `\n` 슬롯(글리프 없는 1칸 갭)에 걸린 오프셋은 그 슬롯을 종료하는 이전 라인에
 * 속한다 — 다음 라인 첫 글자로 넘기면 위/아래 이동이 라인 경계에서 실패한다.
 *
 * @param glyphs - 엔진 체인 로컬 표시 오프셋을 가진 glyph 나열(읽기 순서)
 * @param emptyLineOffsets - glyph가 없는 빈 라인(개행 전용)의 표시 오프셋
 * @param displayOffset - 판정할 표시 오프셋(체인 로컬)
 * @returns 라인 경계(표시 오프셋) 또는 글리프·빈 라인이 없으면 null
 * @throws 없음
 */
export const resolveFootnoteLineBounds = (
  glyphs: readonly FootnoteGlyph[],
  emptyLineOffsets: readonly number[],
  displayOffset: number,
): FootnoteLineBounds | null => {
  if (emptyLineOffsets.includes(displayOffset)) {
    return { start: displayOffset, end: displayOffset };
  }
  let target: FootnoteGlyph | undefined;
  for (const glyph of glyphs) {
    if (glyph.sourceOffset >= displayOffset) {
      target = glyph;
      break;
    }
  }
  if (target !== undefined && target.sourceOffset > displayOffset && displayOffset > 0) {
    const idx = glyphs.indexOf(target);
    target = idx > 0 ? glyphs[idx - 1] : target;
  }
  if (target === undefined) target = glyphs[glyphs.length - 1];
  if (target === undefined) return null;

  const targetKey = footnoteBaselineKey(target);
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const glyph of glyphs) {
    if (Math.abs(footnoteBaselineKey(glyph) - targetKey) < FOOTNOTE_LINE_KEY_EPSILON_MM) {
      start = Math.min(start, glyph.sourceOffset);
      end = Math.max(end, glyph.sourceOffset + 1);
    }
  }
  if (start === Number.POSITIVE_INFINITY) return null;
  return { start, end };
};

/**
 * 조합 밑줄용 라인 밴드 — baseline이 같은 glyph를 묶어 최좌·최우 x와 최하단을 낸다.
 *
 * @param glyphs - 엔진 체인 로컬 표시 오프셋을 가진 glyph 나열(읽기 순서)
 * @returns baseline 라인별 밴드(mm)
 * @throws 없음
 */
export const groupFootnoteGlyphsIntoUnderlineBands = (
  glyphs: readonly FootnoteGlyph[],
): Array<{ leftMm: number; rightMm: number; bottomMm: number }> => {
  const byLine = new Map<string, { leftMm: number; rightMm: number; bottomMm: number }>();
  for (const glyph of glyphs) {
    const key = footnoteBaselineKey(glyph).toFixed(FOOTNOTE_UNDERLINE_KEY_DECIMALS);
    const bottomMm = glyph.yMm + glyph.fontSizeMm;
    const prev = byLine.get(key);
    if (prev === undefined) {
      byLine.set(key, {
        leftMm: glyph.xMm,
        rightMm: glyph.xMm + glyph.widthMm,
        bottomMm,
      });
      continue;
    }
    prev.leftMm = Math.min(prev.leftMm, glyph.xMm);
    prev.rightMm = Math.max(prev.rightMm, glyph.xMm + glyph.widthMm);
    prev.bottomMm = Math.max(prev.bottomMm, bottomMm);
  }
  return [...byLine.values()];
};


/**
 * 노트 블록의 엔진 체인 요약 — 이월 체인 편집 계층(커버리지·재호스트·히트 환산)의
 * 단일 소스. 문자 수는 블록 데이터(`FootnoteGlyphBlock.chars` — buildFootnoteGlyphAreas
 * 파트 합산), rect/기하는 glyph 블록에서 온다. 블록 순서 = 표시 컨텐츠 순서.
 */
export type FootnoteBlockInfo = {
  /** 엔진 체인 로컬 표시 시작 오프셋 (buildFootnoteGlyphAreas sourceOffsetBase) */
  localDisplayStart: number;
  /** 표시 컨텐츠 문자 수 (raw 파트 합산) */
  chars: number;
  yMm: number;
  heightMm: number;
  /** 블록 glyph의 x 범위 (프레임 로컬 mm) */
  minXmm: number;
  maxXmm: number;
};

export const enumerateFootnoteBlocksFromAreas = (
  areas: readonly FootnoteGlyphArea[],
  footnoteId: string,
): FootnoteBlockInfo[] => {
  const out: FootnoteBlockInfo[] = [];
  for (const area of areas) {
    for (const blk of area.blocks) {
      if (blk.footnoteId !== footnoteId) continue;
      let minX = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      for (const g of blk.glyphs) {
        minX = Math.min(minX, g.xMm);
        maxX = Math.max(maxX, g.xMm + g.widthMm);
      }
      out.push({
        localDisplayStart: blk.sourceOffsetBase,
        chars: blk.chars,
        yMm: blk.yMm,
        heightMm: blk.heightMm,
        minXmm: minX === Number.POSITIVE_INFINITY ? 0 : minX,
        maxXmm: maxX === Number.NEGATIVE_INFINITY ? 0 : maxX,
      });
    }
  }
  return out;
};

export const enumerateFootnoteBlocks = (
  engine: TextFrameEngine,
  footnoteId: string,
): FootnoteBlockInfo[] => enumerateFootnoteBlocksFromAreas(buildFootnoteGlyphAreas(engine), footnoteId);

/**
 * 조각 프레임 하단 스트림의 블록 요약 — `enumerateFootnoteBlocks`와 동일 계약
 * (sourceOffsetBase는 조각 체인 내 누적, 파이프라인 단건 영역이라 프레임 내 누적이다).
 */
export const enumerateTableFootnoteBlocks = (
  engine: { tableFootnoteArea?: TableFootnoteAreaData },
  footnoteId: string,
): FootnoteBlockInfo[] => enumerateFootnoteBlocksFromAreas(buildTableFootnoteGlyphAreas(engine), footnoteId);

/**
 * 클릭 지점(mmX, mmY — 프레임 로컬)이 닿는 각주 블록과 문자 경계를 매핑한다.
 *
 * displayOffset은 **엔진 체인(프레임 내 이월 포함) 로컬 표시 오프셋**이다 —
 * 체인의 다른 프레임 누적 정렬은 편집 계층 체인 베이스 소관이다. 라인 밴드
 * (glyph y ~ y + lineMaxFontSize)에 닿는 glyph 중 문자 중점이 가장 가까운 것을
 * 찾고, 중점 좌/우로 커서를 문자 앞/뒤로 배치한다. 밴드가 닿지 않으면 수직
 * 최근접 glyph로 폴백한다. glyph이 없으면 undefined.
 */
export const getFootnoteBlockHitFromAreas = (
  areas: readonly FootnoteGlyphArea[],
  mmX: number,
  mmY: number,
): FootnoteBlockHit | undefined => {
  // 빈 라인(개행만 있는 라인) 히트 — glyph가 없으므로 y 범위 판정으로 매핑한다.
  // 클릭 y가 빈 라인의 [top, top+height]에 닿으면 그 라인의 \n 슬롯으로 배치한다.
  for (const area of areas) {
    for (const blk of area.blocks) {
      for (const empty of blk.emptyLines) {
        // ±FOOTNOTE_LINE_KEY_EPSILON_MM 허용 — 빈 라인 top 경계에서 좌표 환산 부동소수 오차로 범위 밖으로
        // 밀리는 것을 방지한다(라인 높이 > 0 이므로 오차는 절대 FOOTNOTE_LINE_KEY_EPSILON_MM 미만).
        if (mmY >= empty.yMm - FOOTNOTE_LINE_KEY_EPSILON_MM && mmY <= empty.yMm + empty.heightMm + FOOTNOTE_LINE_KEY_EPSILON_MM) {
          return {
            footnoteId: blk.footnoteId,
            displayOffset: empty.sourceOffset,
            isContinuation: blk.isContinuation,
          };
        }
      }
    }
  }
  let bestGlyph: FootnoteGlyph | undefined;
  let bestBlock: FootnoteGlyphBlock | undefined;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const area of areas) {
    for (const blk of area.blocks) {
      for (const g of blk.glyphs) {
        const center = g.yMm + g.lineMaxFontSizeMm / 2;
        const bandHalf = g.lineMaxFontSizeMm / 2;
        const dy = Math.max(0, Math.abs(mmY - center) - bandHalf);
        const mid = g.xMm + g.widthMm / 2;
        const dx = Math.max(0, Math.abs(mmX - mid) - g.widthMm / 2);
        // 라인 판정(dy)이 수평 판정(dx)을 **항상** 지배한다(사전식 (dy, dx)).
        // 단일 스칼라 `dy*(fs+1)+dx`는 짧은 라인 뒤 빈공간 클릭에서 인접한 긴
        // 라인의 glyph에 빨려 들어간다 — 같은 라인(dy=0)의 glyph라도 짧은 라인이라
        // x가 클릭 x에서 멀면, x가 가까운 인접 라인 glyph(dy>0)에 진다. 수직 거리를
        // 열 폭 상한보다 크게 가중해 "잘못된 라인보다 옆 문자가 낫다"를 유지하면서도
        // 빈공간 클릭이 클릭한 라인의 끝으로 수렴하게 한다.
        const dist = dy * LINE_DOMINANCE_VERTICAL_WEIGHT + dx;
        if (dist < bestDist) {
          bestDist = dist;
          bestGlyph = g;
          bestBlock = blk;
        }
      }
    }
  }
  if (bestGlyph === undefined || bestBlock === undefined) return undefined;
  return {
    footnoteId: bestBlock.footnoteId,
    // 엔진 체인 로컬 표시 오프셋 — 프레임 내 이월 base 합산 (타 프레임 정렬은 편집 계층 체인 베이스)
    displayOffset: bestBlock.sourceOffsetBase + (
      mmX < bestGlyph.xMm + bestGlyph.widthMm / 2
        ? bestGlyph.sourceOffset
        : bestGlyph.sourceOffset + 1
    ),
    isContinuation: bestBlock.isContinuation,
  };
};

export const getFootnoteBlockHitFromPoint = (
  engine: TextFrameEngine,
  mmX: number,
  mmY: number,
): FootnoteBlockHit | undefined =>
  getFootnoteBlockHitFromAreas(buildFootnoteGlyphAreas(engine), mmX, mmY);

/**
 * 밴드 포함 판정 (라우팅 전용) — 프레임 로컬 (mmX, mmY)이 각주 밴드 사각
 * (컬럼 x 범위 × 블록 y 범위) 안에 드는지를 판정한다.
 *
 * 최근접 판정(`getFootnoteBlockHitFromAreas`)과 **분리**된 계약이다 (계획 A-4/B6):
 * 히트 라우팅은 포함 판정으로 표면을 결정하고, 포함된 블록의 오프셋 해석만
 * 기존 최근접 구현을 재사용한다 — 밴드 밖 본문 클릭이 최근접 각주로 오분류되는
 * 결함(B6)을 원천 봉쇄한다. 표시·입력·인쇄가 소비하는 좌표는 모두 엔진 기하
 * (`buildFootnoteGlyphAreas`) 단일 소스다.
 */
export type FootnoteBandRoute = {
  footnoteId: string;
  blockTopMm: number;
  blockBottomMm: number;
};

const getFootnoteBandInclusionFromAreas = (
  areas: readonly FootnoteGlyphArea[],
  mmX: number,
  mmY: number,
): FootnoteBandRoute | undefined => {
  for (const area of areas) {
    if (mmX < area.colLeftMm || mmX > area.colLeftMm + area.colWidthMm) continue;
    for (const blk of area.blocks) {
      if (blk.glyphs.length === 0 && blk.emptyLines.length === 0) continue;
      if (mmY >= blk.yMm && mmY <= blk.yMm + blk.heightMm) {
        return {
          footnoteId: blk.footnoteId,
          blockTopMm: blk.yMm,
          blockBottomMm: blk.yMm + blk.heightMm,
        };
      }
    }
  }
  return undefined;
};

export const getFootnoteBandInclusion = (
  engine: TextFrameEngine,
  mmX: number,
  mmY: number,
): FootnoteBandRoute | undefined =>
  getFootnoteBandInclusionFromAreas(buildFootnoteGlyphAreas(engine), mmX, mmY);

/**
 * 조각 프레임 하단 표 스트림 각주 밴드 포함 판정 (라우팅/surface hitTest 전용).
 *
 * `mmX`, `mmY`는 표 스트림 각주 영역 원점(`tableFootnoteArea.frameContentOffsetMm`)을
 * 차감한 로컬 mm 좌표다.
 */
export const getTableFootnoteBandInclusion = (
  engine: { tableFootnoteArea?: TableFootnoteAreaData },
  mmX: number,
  mmY: number,
): FootnoteBandRoute | undefined =>
  getFootnoteBandInclusionFromAreas(buildTableFootnoteGlyphAreas(engine), mmX, mmY);

/** 조각 프레임 하단 스트림의 클릭 히트 — 본문 히트와 동일 계약(조각 체인 로컬 오프셋). */
export const getTableFootnoteBlockHitFromPoint = (
  engine: { tableFootnoteArea?: TableFootnoteAreaData },
  mmX: number,
  mmY: number,
): FootnoteBlockHit | undefined =>
  getFootnoteBlockHitFromAreas(buildTableFootnoteGlyphAreas(engine), mmX, mmY);

/**
 * 각주 본문 커서(표시 컨텐츠 절대 오프셋)의 배치 rect을 반환한다.
 *
 * 정확히 닿는 glyph이 있으면 그 좌측 배치, 없으면 다음 glyph의 좌측(스트립·0폭 문자
 * 스너프), 글자가 더 없으면 마지막 glyph 우측 끝 — 메인 텍스트의 phantom end
 * 배치 규약과 동일하게 본문 끝에서 우측 주차한다.
 *
 * `preferLineEnd`(본문 §6 phantom end 계약의 glyph 공간 해석)에서는 display
 * offset이 라인 끝 경계(다음 glyph이 새 라인에 속)일 때만 이전 라인 마지막
 * glyph 우측에 주차한다 — `bias: 'end'` 주차(End·ArrowRight 라인 끝 주차)의
 * 시각과 본문 커서를 일치시킨다. 라인 중간 offset은 이동시키지 않는다(클릭과
 * 커서의 정합 — 본문 `getCursorPlacement`와 동일 규칙).
 */
export const getFootnoteCaretRectFromAreas = (
  areas: readonly FootnoteGlyphArea[],
  footnoteId: string,
  displayOffset: number,
  preferLineEnd = false,
): FootnoteCaretRect | undefined => {
  // 빈 라인(개행만 있는 라인) 커서 — glyph가 없으므로 기록된 빈 라인 위치로 배치한다.
  // displayOffset이 빈 라인의 \n 슬롯과 일치하면 그 라인의 시작(컬럼 왼쪽)에 그린다.
  // 표시 오프셋은 각주별로 0에서 시작하므로 같은 영역의 다른 각주 빈 줄과 값이 겹칠 수 있다 —
  // 이 각주의 블록만 조회한다(검증: footnote-layout.test.ts · table-story-footnote.test.ts NF-caret).
  for (const area of areas) {
    for (const blk of area.blocks) {
      if (blk.footnoteId !== footnoteId) continue;
      const empty = blk.emptyLines.find((e) => e.sourceOffset === displayOffset);
      if (empty !== undefined) {
        return { xMm: empty.xMm, yMm: empty.yMm, heightMm: empty.heightMm };
      }
    }
  }
  const glyphs = enumerateFootnoteGlyphsFromAreas(areas, footnoteId);
  let nextIdx = -1;
  for (let i = 0; i < glyphs.length; i++) {
    const g = glyphs[i];
    if (g !== undefined && g.sourceOffset >= displayOffset) {
      nextIdx = i;
      break;
    }
  }
  if (nextIdx === -1) {
    const last = glyphs[glyphs.length - 1];
    if (last === undefined) return undefined;
    return { xMm: last.xMm + last.widthMm, yMm: last.yMm, heightMm: last.lineMaxFontSizeMm };
  }
  // 개행 슬롯 주차 — 본문 `getCursorPlacement`의 개행 경계 예외와 동일 계약.
  // 표시 오프셋이 이 라인의 개행(\n) 슬롯이면 bias와 무관하게 이전 라인 마지막
  // glyph 우측에 주차한다. glyph 탐색이 슬롯을 모르므로(렌더 문자만 glyph화)
  // 이 규칙이 없으면 라인 끝 주차 커서가 개행 뒤 "다음 보이는 glyph" 좌측으로
  // 빠지고, 그 next가 빈 라인을 건너면 두 줄 아래 — 클릭 라인 끝 주차 커서가
  // 엉뚱한 라인에 그려지는 결함(실측: display 5가 셋째줄 좌측)이 된다.
  if (nextIdx > 0) {
    let isNewlineSlot = false;
    for (const area of areas) {
      for (const blk of area.blocks) {
        if (blk.footnoteId !== footnoteId) continue;
        if (blk.newlineSlots.includes(displayOffset)) {
          isNewlineSlot = true;
          break;
        }
      }
      if (isNewlineSlot) break;
    }
    if (isNewlineSlot) {
      const prev = glyphs[nextIdx - 1];
      if (prev !== undefined) {
        return { xMm: prev.xMm + prev.widthMm, yMm: prev.yMm, heightMm: prev.lineMaxFontSizeMm };
      }
    }
  }
  // 라인 경계 판정 — 이전 glyph과 다음 glyph의 라인 소속 비교. baseline 키
  // (y + fontSize + baselineShift = 블록 y + 라인 top + 라인 최대 폰트)는 같은
  // 라인 내 모든 glyph이 정확히 공유하는 값이므로 부동소수 오차 허용(FOOTNOTE_LINE_KEY_EPSILON_MM)으로
  // 비교한다. 라인 높이 > 0 이므로 다른 라인 간 키 차이는 절대 FOOTNOTE_LINE_KEY_EPSILON_MM 미만이 아니다.
  if (preferLineEnd && nextIdx > 0) {
    const prev = glyphs[nextIdx - 1];
    const next = glyphs[nextIdx];
    if (prev !== undefined && next !== undefined) {
      const prevLineKey = prev.yMm + prev.fontSizeMm + (prev.baselineShiftMm ?? 0);
      const nextLineKey = next.yMm + next.fontSizeMm + (next.baselineShiftMm ?? 0);
      if (Math.abs(prevLineKey - nextLineKey) >= FOOTNOTE_LINE_KEY_EPSILON_MM) {
        return { xMm: prev.xMm + prev.widthMm, yMm: prev.yMm, heightMm: prev.lineMaxFontSizeMm };
      }
    }
  }
  const next = glyphs[nextIdx];
  if (next === undefined) return undefined;
  return { xMm: next.xMm, yMm: next.yMm, heightMm: next.lineMaxFontSizeMm };
};

export const getFootnoteCaretRect = (
  engine: TextFrameEngine,
  footnoteId: string,
  displayOffset: number,
  preferLineEnd = false,
): FootnoteCaretRect | undefined =>
  getFootnoteCaretRectFromAreas(buildFootnoteGlyphAreas(engine), footnoteId, displayOffset, preferLineEnd);

/**
 * 타이핑 경계 bias — 표시 오프셋이 소프트랩 라인 경계에 있으면 `end`(이전 라인 끝),
 * 아니면 `start`. 본문 표면의 `_typingBoundaryBias`(getCursorPlacement preferLineEnd)
 * 와 동일 의미론을 각주 글리프 기하에서 판정한다.
 *
 * @param areas - 각주 글리프 영역
 * @param footnoteId - 노트 id
 * @param displayOffset - 판정할 표시 오프셋(체인 로컬)
 * @returns `end`면 이전 라인 끝 소유, `start`면 다음 라인 앞 소유
 * @throws 없음
 */
export const resolveFootnoteTypingBiasFromAreas = (
  areas: readonly FootnoteGlyphArea[],
  footnoteId: string,
  displayOffset: number,
): "start" | "end" => {
  if (displayOffset <= 0) return "start";
  for (const area of areas) {
    for (const blk of area.blocks) {
      if (blk.footnoteId !== footnoteId) continue;
      if (blk.emptyLines.some((e) => e.sourceOffset === displayOffset)) return "start";
      if (blk.newlineSlots.includes(displayOffset)) return "start";
    }
  }
  const glyphs = enumerateFootnoteGlyphsFromAreas(areas, footnoteId);
  let nextIdx = -1;
  for (let i = 0; i < glyphs.length; i++) {
    const g = glyphs[i];
    if (g !== undefined && g.sourceOffset >= displayOffset) {
      nextIdx = i;
      break;
    }
  }
  if (nextIdx <= 0) return "start";
  const prev = glyphs[nextIdx - 1];
  const next = glyphs[nextIdx];
  if (prev === undefined || next === undefined) return "start";
  const prevLineKey = prev.yMm + prev.fontSizeMm + (prev.baselineShiftMm ?? 0);
  const nextLineKey = next.yMm + next.fontSizeMm + (next.baselineShiftMm ?? 0);
  return Math.abs(prevLineKey - nextLineKey) >= FOOTNOTE_LINE_KEY_EPSILON_MM ? "end" : "start";
};

/**
 * 텍스트 프레임 각주 본문의 타이핑 경계 bias.
 *
 * @param engine - 각주를 소유한 텍스트 프레임 엔진
 * @param footnoteId - 노트 id
 * @param displayOffset - 표시 오프셋(체인 로컬)
 * @returns `end` 또는 `start`
 * @throws 없음
 */
export const resolveFootnoteTypingBias = (
  engine: TextFrameEngine,
  footnoteId: string,
  displayOffset: number,
): "start" | "end" =>
  resolveFootnoteTypingBiasFromAreas(buildFootnoteGlyphAreas(engine), footnoteId, displayOffset);

/**
 * 표 하단 스트림 각주 본문의 타이핑 경계 bias.
 *
 * @param engine - 표 각주 영역을 가진 엔진
 * @param footnoteId - 노트 id
 * @param displayOffset - 표시 오프셋(체인 로컬)
 * @returns `end` 또는 `start`
 * @throws 없음
 */
export const resolveTableFootnoteTypingBias = (
  engine: { tableFootnoteArea?: TableFootnoteAreaData },
  footnoteId: string,
  displayOffset: number,
): "start" | "end" =>
  resolveFootnoteTypingBiasFromAreas(buildTableFootnoteGlyphAreas(engine), footnoteId, displayOffset);

/** 조각 프레임 하단 스트림의 커서 배치 rect — 본문 커서와 동일 계약. */
export const getTableFootnoteCaretRect = (
  engine: { tableFootnoteArea?: TableFootnoteAreaData },
  footnoteId: string,
  displayOffset: number,
  preferLineEnd = false,
): FootnoteCaretRect | undefined =>
  getFootnoteCaretRectFromAreas(buildTableFootnoteGlyphAreas(engine), footnoteId, displayOffset, preferLineEnd);

/**
 * 각주 시각 라인 밴드(빈 라인 포함) — 수직 이동의 단일 소스.
 *
 * glyph은 렌더 문자만 담으므로 라인화는 baseline 키(캐럿 경계 판정과 동일
 * `y + fontSize + baselineShift`, 1e-6 mm)로 그룹핑하고, 빈 라인은 기록된
 * 자기 개행 슬롯을 하나의 0폭 밴드로 병합한다. 라인 범위는 표시 공간
 * `prefix + plain` 1:1을 연속으로 분할한다 — 개행 슬롯을 소유한 라인은
 * `[firstSrc, pastLast+1)`, 래핑(소프트 래핑, 개행 없음) 라인은
 * `[firstSrc, 다음 라인 첫 슬롯)`이다. 수직 이동이 이 목록의 인접 인덱스로
 * 이동하면 빈 라인을 건너뛰는 2줄 점프가 구조적으로 불가능하다.
 */
export type FootnoteNoteLine = {
  /** 라인의 첫 표시 슬롯(체인 로컬) — 첫 glyph 또는 빈 라인의 개행 슬롯. */
  startDisplay: number;
  /** 마지막 배치 glyph + 1. 빈 라인은 startDisplay와 같다 — 클릭 공백 주차·carry 상한. */
  pastLastDisplay: number;
  /** 배타적 경계 — 개행 슬롯 소유 시 pastLast+1, 아니면 다음 라인 첫 슬롯. */
  endDisplay: number;
  /** 밴드 상단(mm, 블록 로컬 좌표계 — glyph `yMm`와 동일). */
  yTopMm: number;
  /** 밴드 하단(mm) — 다음 라인 상단 또는 블록 하단. */
  yBottomMm: number;
  maxFs: number;
  /** 빈 라인(개행만 있는 라인) 여부. */
  empty: boolean;
};

const enumFootnoteNoteLinesFromAreas = (
  areas: readonly FootnoteGlyphArea[],
  footnoteId: string,
): FootnoteNoteLine[] => {
  type Entity = {
    start: number;
    pastLast: number;
    end: number;
    yTop: number;
    yBottom: number;
    maxFs: number;
    empty: boolean;
  };
  const entities: Entity[] = [];
  const lineKey = (g: FootnoteGlyph): number => g.yMm + g.fontSizeMm + (g.baselineShiftMm ?? 0);
  for (const area of areas) {
    for (const blk of area.blocks) {
      if (blk.footnoteId !== footnoteId) continue;
      const base = blk.sourceOffsetBase;
      let group: FootnoteGlyph[] = [];
      const groupTopMm = (): number => {
        const first = group[0];
        if (first === undefined) return 0;
        return lineKey(first) - first.lineMaxFontSizeMm;
      };
      const flush = (): void => {
        const first = group[0];
        const last = group[group.length - 1];
        if (first === undefined || last === undefined) return;
        const pastLast = base + last.sourceOffset + 1;
        const ownsNewline = blk.newlineSlots.includes(pastLast);
        entities.push({
          start: base + first.sourceOffset,
          pastLast,
          end: ownsNewline ? pastLast + 1 : pastLast,
          yTop: groupTopMm(),
          yBottom: 0,
          maxFs: first.lineMaxFontSizeMm,
          empty: false,
        });
        group = [];
      };
      for (const g of blk.glyphs) {
        const prev = group[group.length - 1];
        if (prev !== undefined && Math.abs(lineKey(g) - lineKey(prev)) > FOOTNOTE_LINE_KEY_EPSILON_MM) {
          flush();
        }
        group.push(g);
      }
      flush();
      for (const empty of blk.emptyLines) {
        entities.push({
          start: empty.sourceOffset,
          pastLast: empty.sourceOffset,
          end: empty.sourceOffset + 1,
          yTop: empty.yMm,
          yBottom: empty.yMm + empty.heightMm,
          maxFs: empty.heightMm,
          empty: true,
        });
      }
    }
  }
  entities.sort((a, b) => a.start - b.start);
  // 밴드 하단 — 다음 entity 상단(스택 타일링), 마지막은 자기 상단+maxFs.
  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    if (e === undefined) continue;
    const next = entities[i + 1];
    if (!e.empty && next !== undefined) e.yBottom = next.yTop;
    else if (!e.empty) e.yBottom = e.yTop + e.maxFs;
  }
  return entities.map((e) => ({
    startDisplay: e.start,
    pastLastDisplay: e.pastLast,
    endDisplay: e.end,
    yTopMm: e.yTop,
    yBottomMm: e.yBottom,
    maxFs: e.maxFs,
    empty: e.empty,
  }));
};

export const enumerateFootnoteNoteLines = (
  engine: TextFrameEngine,
  footnoteId: string,
): FootnoteNoteLine[] => enumFootnoteNoteLinesFromAreas(buildFootnoteGlyphAreas(engine), footnoteId);

export const enumerateTableFootnoteNoteLines = (
  engine: { tableFootnoteArea?: TableFootnoteAreaData },
  footnoteId: string,
): FootnoteNoteLine[] => enumFootnoteNoteLinesFromAreas(buildTableFootnoteGlyphAreas(engine), footnoteId);
