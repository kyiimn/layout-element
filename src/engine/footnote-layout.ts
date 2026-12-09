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
  ParagraphStyle,
  TextInlineStyle,
  TextInlineData,
  TextLineData,
  TextStyle,
} from "../types";
import { FrameEngine } from "./frame-engine";
import { PageEngine } from "./page-engine";
import { TextFrameEngine } from "./text-frame-engine";
import { computeLineHeightMm, resolveLineGap } from "./line-height";
import {
  DEFAULT_FONT_SIZE,
  DEFAULT_LINE_GAP_MODE,
  INLINE_MARKER_SENTINEL,
  RIGHT_INDENT_TAB_CHAR,
} from "@/constants";
import { computeStripRange } from "./paragraph-text-utils";
import type { EngineResources } from "./types";

/** 각주 측정 서브-인스턴스의 최소 프레임 높이 (mm) — `maxHeightMm`보다 작을 때의 조판 캔버스 하한. */
const FOOTNOTE_MEASURE_MIN_HEIGHT_MM = 10;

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
};

export type FootnoteSolveInput = {
  columnHeightMm: number;
  bodyLines: readonly BodyLineMetrics[];
  carryOverNote?: FootnoteCarryOver;
  options: FootnoteOptions;
  measureFootnote: (footnoteId: string, fromLineIdx?: number) => MeasuredFootnote;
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
  const subEngine = TextFrameEngine.create({
    id: `fn-${params.note.id}`,
    content,
    column: 1,
    gap: 0,
    paragraphStyle: params.inheritParagraphStyle,
    textStyle: params.inheritTextStyle,
    ...(params.note.paragraphs !== undefined && { paragraphs: params.note.paragraphs }),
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
  subEngine.layoutStructure();
  subEngine.layoutText();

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

  let activeLines = [...bodyLines];
  const excludedIds = new Set<string>();
  const blocks: LaidOutFootnoteBlock[] = [];

  for (let iter = 0; iter <= bodyLines.length + 2; iter++) {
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
        measured: measureFootnote(carryOverNote.footnoteId, carryOverNote.fromLineIdx),
      });
    }
    for (const fid of fnIds) {
      if (carryOverNote && fid === carryOverNote.footnoteId) continue;
      measuredList.push({
        footnoteId: fid,
        isContinuation: false,
        measured: measureFootnote(fid, 0),
      });
    }

    const notesSumMm = measuredList.reduce((acc, m) => acc + m.measured.totalHeightMm, 0);
    const interGapMm = gapBetweenMm * Math.max(0, measuredList.length - 1);
    const totalNotesMm = notesSumMm + interGapMm;
    const totalFnHeightMm = ruleHeightMm + gapBeforeMm + totalNotesMm;
    const effectiveBodyBottom = columnHeightMm - totalFnHeightMm;
    const lastActiveBottom = activeLines.length > 0 ? activeLines[activeLines.length - 1]!.bottomMm : 0;

    if (lastActiveBottom <= effectiveBodyBottom + 1e-6) {
      const anchorCursorY = lastActiveBottom + ruleHeightMm + gapBeforeMm;
      let cursorY = anchorAtBodyBottom ? anchorCursorY : columnHeightMm - totalNotesMm;
      const ruleY = cursorY - (rule.enabled ? rule.offsetMm : 0);
      blocks.length = 0;
      for (const item of measuredList) {
        blocks.push({
          footnoteId: item.footnoteId,
          isContinuation: item.isContinuation,
          yMm: cursorY,
          heightMm: item.measured.totalHeightMm,
          lines: item.measured.lines,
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
      const fittingLines = activeLines.filter((l) => l.bottomMm <= effectiveBodyBottom + 1e-6);
      const candidateBodyLines = fittingLines.length > 0 ? fittingLines : activeLines;
      const candidateBodyBottom =
        candidateBodyLines.length > 0 ? candidateBodyLines[candidateBodyLines.length - 1]!.bottomMm : 0;
      const candidateFnIds = collectOrderedUniqueFootnotes(candidateBodyLines, excludedIds);
      const allCandidatePresent =
        candidateFnIds.length === fnIds.length ||
        (carryOverNote !== undefined && candidateFnIds.length === 0 && measuredList.length === 1);

      if (allCandidatePresent) {
        const lastItem = measuredList[measuredList.length - 1]!;
        const prevItems = measuredList.slice(0, -1);
        const prevNotesHeight =
          prevItems.reduce((a, m) => a + m.measured.totalHeightMm, 0) +
          gapBetweenMm * Math.max(0, prevItems.length);
        const availableForLast =
          columnHeightMm - candidateBodyBottom - ruleHeightMm - gapBeforeMm - prevNotesHeight;

        let fitCount = 0;
        let usedH = 0;
        for (const lh of lastItem.measured.lineHeightsMm) {
          if (usedH + lh <= availableForLast + 1e-6) {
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
          const ruleY = cursorY - (rule.enabled ? rule.offsetMm : 0);
          for (const prev of prevItems) {
            blocks.push({
              footnoteId: prev.footnoteId,
              isContinuation: prev.isContinuation,
              yMm: cursorY,
              heightMm: prev.measured.totalHeightMm,
              lines: prev.measured.lines,
            });
            cursorY += prev.measured.totalHeightMm + gapBetweenMm;
          }
          blocks.push({
            footnoteId: lastItem.footnoteId,
            isContinuation: lastItem.isContinuation,
            yMm: cursorY,
            heightMm: usedH,
            lines: lastItem.measured.lines.slice(0, fitCount),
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

    const nextLines = activeLines.filter((l) => l.bottomMm <= effectiveBodyBottom + 1e-6);

    if (nextLines.length === activeLines.length) {
      if (activeLines.length === 0) break;
      const popped = activeLines[activeLines.length - 1]!;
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
 * `spanFootnotesAcrossColumns === true`일 때 프레임 내 모든 컬럼이 공유하는
 * 하단 각주 밴드 높이를 수렴시킨다.
 */
export const solveSpanningFootnotes = (params: {
  columnHeightMm: number;
  columnsBodyLines: readonly (readonly BodyLineMetrics[])[];
  carryOverNote?: FootnoteCarryOver;
  options: FootnoteOptions;
  measureFootnote: (footnoteId: string, fromLineIdx?: number) => MeasuredFootnote;
  /** 본문 하단 앵커. 기본(false)은 InDesign처럼 컬럼 하단에 붙는다. */
  anchorToBody?: boolean;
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
  const { columnHeightMm, columnsBodyLines, carryOverNote, options, measureFootnote, anchorToBody } = params;
  const anchorAtBodyBottom = anchorToBody === true;
  const rule = carryOverNote ? options.continuationRuleAbove : options.ruleAbove;
  const ruleHeightMm = rule.enabled ? rule.weightMm + rule.offsetMm : 0;
  const gapBeforeMm = options.minGapBeforeFirstFootnoteMm;
  const gapBetweenMm = options.spaceBetweenFootnotesMm;

  let activePerCol = columnsBodyLines.map((col) => [...col]);

  for (let iter = 0; iter < 32; iter++) {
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
        measured: measureFootnote(carryOverNote.footnoteId, carryOverNote.fromLineIdx),
      });
    }
    for (const fid of allOrderedIds) {
      if (carryOverNote && fid === carryOverNote.footnoteId) continue;
      measuredList.push({
        footnoteId: fid,
        isContinuation: false,
        measured: measureFootnote(fid, 0),
      });
    }

    const notesSum = measuredList.reduce((a, m) => a + m.measured.totalHeightMm, 0);
    const interGap = gapBetweenMm * Math.max(0, measuredList.length - 1);
    const totalNotes = notesSum + interGap;
    const sharedBandHeightMm = ruleHeightMm + gapBeforeMm + totalNotes;
    const effectiveBottom = columnHeightMm - sharedBandHeightMm;

    const maxLastBottom = Math.max(0, ...activePerCol.map((col) => col[col.length - 1]?.bottomMm ?? 0));

    // 스팬 모드에서도 분할 각주 허용 시 1줄 이상 본문이 남았는데 각주가 넘치면 마지막 각주 분할
    if (
      options.allowSplitFootnotes &&
      measuredList.length > 0 &&
      effectiveBottom < maxLastBottom - 1e-6
    ) {
      const minFirstBottom = Math.min(
        ...activePerCol.map((col) => (col.length > 0 ? col[0]!.bottomMm : 0)),
      );
      const availForNotes = columnHeightMm - minFirstBottom - ruleHeightMm - gapBeforeMm;
      const prevItems = measuredList.slice(0, -1);
      const lastItem = measuredList[measuredList.length - 1]!;
      const prevNotesHeight =
        prevItems.reduce((acc, m) => acc + m.measured.totalHeightMm, 0) +
        gapBetweenMm * prevItems.length;
      const remainingForLast = availForNotes - prevNotesHeight;
      if (remainingForLast > 0) {
        let fitCount = 0;
        let usedH = 0;
        for (const h of lastItem.measured.lineHeightsMm) {
          if (usedH + h <= remainingForLast + 1e-6) {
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
            col.filter((l) => l.bottomMm <= finalBandBottom + 1e-6),
          );
          const firstKeptBottom =
            minFirstBottom > finalBandBottom ? minFirstBottom + ruleHeightMm + gapBeforeMm : undefined;
          let cursorY = anchorAtBodyBottom
            ? (firstKeptBottom ?? columnHeightMm - finalTotalNotes)
            : columnHeightMm - finalTotalNotes;
          const ruleY = cursorY - (rule.enabled ? rule.offsetMm : 0);
          const blocks: LaidOutFootnoteBlock[] = [];
          for (const prev of prevItems) {
            blocks.push({
              footnoteId: prev.footnoteId,
              isContinuation: prev.isContinuation,
              yMm: cursorY,
              heightMm: prev.measured.totalHeightMm,
              lines: prev.measured.lines,
            });
            cursorY += prev.measured.totalHeightMm + gapBetweenMm;
          }
          blocks.push({
            footnoteId: lastItem.footnoteId,
            isContinuation: lastItem.isContinuation,
            yMm: cursorY,
            heightMm: usedH,
            lines: lastItem.measured.lines.slice(0, fitCount),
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
          };
        }
      }
    }

    const trimmedPerCol = activePerCol.map((col) =>
      col.filter((l) => l.bottomMm <= effectiveBottom + 1e-6),
    );
    const changed = trimmedPerCol.some((col, idx) => col.length !== activePerCol[idx]!.length);
    activePerCol = trimmedPerCol;

    if (!changed) {
      const bodyCursorY = maxLastBottom + ruleHeightMm + gapBeforeMm;
      const bottomCursorY = columnHeightMm - totalNotes;
      let cursorY = anchorAtBodyBottom
        ? (bodyCursorY > bottomCursorY ? bottomCursorY : bodyCursorY)
        : bottomCursorY;
      const ruleY = cursorY - (rule.enabled ? rule.offsetMm : 0);
      const blocks: LaidOutFootnoteBlock[] = measuredList.map((item) => {
        const blk: LaidOutFootnoteBlock = {
          footnoteId: item.footnoteId,
          isContinuation: item.isContinuation,
          yMm: cursorY,
          heightMm: item.measured.totalHeightMm,
          lines: item.measured.lines,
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
  baselineShiftMm: number | undefined;
  inlineStyle: TextInlineStyle | undefined;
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
  } | null;
  blocks: FootnoteGlyphBlock[];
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
  const areas: FootnoteGlyphArea[] = [];
  let colLeftMm = 0;
  const totalFrameW = engine.columnContents.length === 1
    ? (colWidths[0] ?? 0)
    : colWidths.reduce((a, b) => a + b, 0) + gaps.reduce((a, b) => a + b, 0);

  // 노트별 이월 체인 base — 같은 노트의 블록 나열 순서(컬럼·프레임 경계 포함) = 표시 컨텐츠 순서.
  // 컬럼 루프 밖에 두어 프레임 내 이월 체인(base 누적)이 컬럼 경계를 넘어 유지된다.
  const blockBase = new Map<string, number>();
  for (let c = 0; c < fnAreas.length; c++) {
    const fnArea = fnAreas[c];
    const colW = isSpanning ? totalFrameW : (colWidths[c] ?? 0);
    if (!fnArea || fnArea.blocks.length === 0) {
      colLeftMm += colW + (gaps[c] ?? 0);
      continue;
    }
    const ruleBlock: FootnoteGlyphArea["rule"] = fnArea.rule.enabled
      ? {
          xMm: colLeftMm + (fnArea.rule.leftIndentMm ?? 0),
          yMm: fnArea.ruleY,
          widthMm: fnArea.rule.widthMm ?? colW,
          weightMm: fnArea.rule.weightMm,
          style: fnArea.rule.style,
          colorName: fnArea.rule.color,
        }
      : null;
    const blocks: FootnoteGlyphBlock[] = [];
    for (const blk of fnArea.blocks) {
      const glyphs: FootnoteGlyph[] = [];
      const decos: FootnoteGlyphRect[] = [];
      // 블록 로컬 누적 — 절대 정렬은 이 블록의 첫 문자 절대 오프셋(sourceOffsetBase)으로 한다
      let displayAcc = 0;
      for (const fnLine of blk.lines) {
        const fnMaxFs = fnLine.maxFontSize ?? defaultFnFs;
        let fnPartStartMm = 0;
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
            if (!ch || ch.length === 0 || ch === "\r" || ch === INLINE_MARKER_SENTINEL || ch === RIGHT_INDENT_TAB_CHAR) continue;
            const ist = part.inlineStyles?.[j];
            const chFs = ist?.fontSize ?? defaultFnFs;
            const k = j - stripStart;
            const chX = charOffsets !== undefined && k < charOffsets.length ? (charOffsets[k] ?? 0) : 0;
            glyphs.push({
              char: ch,
              sourceOffset: displayAcc + j,
              xMm: partAbsLeft + chX,
              yMm: blk.yMm + engine._getCharVerticalOffset(fnMaxFs, chFs, ist?.baselineShift ?? 0),
              widthMm: engine.getCharWidths(ch, { fontSize: chFs, ...ist }).swidth,
              fontSizeMm: chFs,
              lineMaxFontSizeMm: fnMaxFs,
              baselineShiftMm: ist?.baselineShift,
              inlineStyle: ist,
            });
          }
          for (const deco of part.decorationRects ?? []) {
            decos.push({
              kind: deco.kind,
              xMm: partAbsLeft + deco.x,
              yMm: blk.yMm + deco.y,
              widthMm: deco.width,
              heightMm: deco.height,
              colorName: deco.colorName ?? "",
            });
          }
          displayAcc += part.content.length;
          fnPartStartMm += part.width;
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
      });
      blockBase.set(blk.footnoteId, (blockBase.get(blk.footnoteId) ?? 0) + displayAcc);
    }
    areas.push({ isSpanning, colLeftMm, colWidthMm: colW, rule: ruleBlock, blocks });
    colLeftMm += colW + (gaps[c] ?? 0);
  }
  return areas;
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

/** 커서 배치 rect (프레임 로컬 mm). */
export type FootnoteCaretRect = {
  xMm: number;
  yMm: number;
  heightMm: number;
};

/** 이월 체인을 **엔진 로컬** 표시 오프셋으로 정렬한 glyph 나열 — `sourceOffset = sourceOffsetBase(프레임 내 체인) + 블록 로컬`. */
export const enumerateFootnoteGlyphs = (
  engine: TextFrameEngine,
  footnoteId: string,
): FootnoteGlyph[] => {
  const out: FootnoteGlyph[] = [];
  for (const area of buildFootnoteGlyphAreas(engine)) {
    for (const blk of area.blocks) {
      if (blk.footnoteId !== footnoteId) continue;
      for (const g of blk.glyphs) {
        out.push({ ...g, sourceOffset: blk.sourceOffsetBase + g.sourceOffset });
      }
    }
  }
  return out;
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

export const enumerateFootnoteBlocks = (
  engine: TextFrameEngine,
  footnoteId: string,
): FootnoteBlockInfo[] => {
  const out: FootnoteBlockInfo[] = [];
  for (const area of buildFootnoteGlyphAreas(engine)) {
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

/**
 * 클릭 지점(mmX, mmY — 프레임 로컬)이 닿는 각주 블록과 문자 경계를 매핑한다.
 *
 * displayOffset은 **엔진 체인(프레임 내 이월 포함) 로컬 표시 오프셋**이다 —
 * 체인의 다른 프레임 누적 정렬은 편집 계층 체인 베이스 소관이다. 라인 밴드
 * (glyph y ~ y + lineMaxFontSize)에 닿는 glyph 중 문자 중점이 가장 가까운 것을
 * 찾고, 중점 좌/우로 커서를 문자 앞/뒤로 배치한다. 밴드가 닿지 않으면 수직
 * 최근접 glyph로 폴백한다. glyph이 없으면 undefined.
 */
export const getFootnoteBlockHitFromPoint = (
  engine: TextFrameEngine,
  mmX: number,
  mmY: number,
): FootnoteBlockHit | undefined => {
  let bestGlyph: FootnoteGlyph | undefined;
  let bestBlock: FootnoteGlyphBlock | undefined;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const area of buildFootnoteGlyphAreas(engine)) {
    for (const blk of area.blocks) {
      for (const g of blk.glyphs) {
        const center = g.yMm + g.lineMaxFontSizeMm / 2;
        const bandHalf = g.lineMaxFontSizeMm / 2;
        const dy = Math.max(0, Math.abs(mmY - center) - bandHalf);
        const mid = g.xMm + g.widthMm / 2;
        const dx = Math.max(0, Math.abs(mmX - mid) - g.widthMm / 2);
        // 수직 밴드 이탈을 수평 이탈보다 우선 퇴화시킨다 — 잘못된 라인보다 옆 문자가 낫다
        const dist = dy * (g.lineMaxFontSizeMm + 1) + dx;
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

/**
 * 각주 본문 커서(표시 컨텐츠 절대 오프셋)의 배치 rect을 반환한다.
 *
 * 정확히 닿는 glyph이 있으면 그 좌측 배치, 없으면 다음 glyph의 좌측(스트립·0폭 문자
 * 스너프), 글자가 더 없으면 마지막 glyph 우측 끝 — 메인 텍스트의 phantom end
 * 배치 규약과 동일하게 본문 끝에서 우측 주차한다.
 */
export const getFootnoteCaretRect = (
  engine: TextFrameEngine,
  footnoteId: string,
  displayOffset: number,
): FootnoteCaretRect | undefined => {
  const glyphs = enumerateFootnoteGlyphs(engine, footnoteId);
  const next = glyphs.find((g) => g.sourceOffset >= displayOffset);
  if (next) {
    return { xMm: next.xMm, yMm: next.yMm, heightMm: next.lineMaxFontSizeMm };
  }
  const last = glyphs[glyphs.length - 1];
  if (last === undefined) return undefined;
  return { xMm: last.xMm + last.widthMm, yMm: last.yMm, heightMm: last.lineMaxFontSizeMm };
};
