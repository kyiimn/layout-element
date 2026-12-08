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
  TextInlineData,
  TextLineData,
  TextStyle,
} from "../types";
import { FrameEngine } from "./frame-engine";
import { PageEngine } from "./page-engine";
import { TextFrameEngine } from "./text-frame-engine";
import type { EngineResources } from "./types";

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
  bodyMaxBottomMm: number;
  bodyLineCount: number;
  droppedOscillatingLine: boolean;
};

export type BodyLineMetrics = {
  lineIndex: number;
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
  const height = Math.max(10, params.maxHeightMm);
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
  const fs = subEngine.effectiveTextStyle.fontSize ?? 3.5;
  const lg = subEngine.effectiveParagraphStyle.lineGap ?? 1.25;
  const defaultLineH = fs * lg;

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
 */
export const solveColumnWithFootnotes = (input: FootnoteSolveInput): FootnoteAreaResult => {
  const { columnHeightMm, bodyLines, carryOverNote, options, measureFootnote } = input;
  const rule = carryOverNote ? options.continuationRuleAbove : options.ruleAbove;
  const ruleHeightMm = rule.enabled ? rule.weightMm + rule.offsetMm : 0;
  const gapBeforeMm = options.minGapBeforeFirstFootnoteMm;
  const gapBetweenMm = options.spaceBetweenFootnotesMm;

  let activeLines = [...bodyLines];
  const excludedIds = new Set<string>();
  const seenLineCounts = new Set<number>();
  let droppedOscillatingLine = false;

  for (let iter = 0; iter <= bodyLines.length + 2; iter++) {
    const fnIds = collectOrderedUniqueFootnotes(activeLines, excludedIds);

    if (!carryOverNote && fnIds.length === 0) {
      return {
        occupiedHeightMm: 0,
        ruleY: columnHeightMm,
        rule,
        blocks: [],
        bodyMaxBottomMm: columnHeightMm,
        bodyLineCount: activeLines.length,
        droppedOscillatingLine,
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
      // 수렴 완료
      const blocks: LaidOutFootnoteBlock[] = [];
      let cursorY =
        options.placeEndOfStoryAtBottom === false
          ? lastActiveBottom + ruleHeightMm + gapBeforeMm
          : columnHeightMm - totalNotesMm;
      const ruleY = cursorY - (rule.enabled ? rule.offsetMm : 0);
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
        droppedOscillatingLine,
      };
    }

    // 분할 각주 시도: 마지막 각주만 넘치고 allowSplitFootnotes가 true인 경우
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
          let cursorY = columnHeightMm - finalTotalNotes;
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
            droppedOscillatingLine,
          };
        }
      }
    }

    const nextLines = activeLines.filter((l) => l.bottomMm <= effectiveBodyBottom + 1e-6);

    if (nextLines.length === activeLines.length) {
      // 모든 줄이 effectiveBodyBottom 위인데도 못 들어가는 경우(이론상 방어) 또는 마지막 줄 제거
      if (activeLines.length === 0) break;
      const popped = activeLines[activeLines.length - 1]!;
      for (const fid of popped.footnoteIds) excludedIds.add(fid);
      activeLines = activeLines.slice(0, -1);
      continue;
    }

    if (seenLineCounts.has(nextLines.length)) {
      // 경계 진동 감지: 해당 줄과 그 안의 각주를 함께 다음 컬럼/프레임으로 이월하고 종료
      droppedOscillatingLine = true;
      for (const dropped of activeLines.slice(nextLines.length)) {
        for (const fid of dropped.footnoteIds) excludedIds.add(fid);
      }
      activeLines = nextLines;
      const finalFnIds = collectOrderedUniqueFootnotes(activeLines, excludedIds);
      if (!carryOverNote && finalFnIds.length === 0) {
        return {
          occupiedHeightMm: 0,
          ruleY: columnHeightMm,
          rule,
          blocks: [],
          bodyMaxBottomMm: columnHeightMm,
          bodyLineCount: activeLines.length,
          droppedOscillatingLine: true,
        };
      }
      continue;
    }

    seenLineCounts.add(activeLines.length);
    activeLines = nextLines;
  }

  return {
    occupiedHeightMm: 0,
    ruleY: columnHeightMm,
    rule,
    blocks: [],
    bodyMaxBottomMm: columnHeightMm,
    bodyLineCount: activeLines.length,
    droppedOscillatingLine,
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
}): {
  sharedBandHeightMm: number;
  bodyLineCounts: number[];
  footnoteResult: FootnoteAreaResult;
} => {
  const { columnHeightMm, columnsBodyLines, carryOverNote, options, measureFootnote } = params;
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
          droppedOscillatingLine: false,
        },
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
          let cursorY = columnHeightMm - finalTotalNotes;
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
          const keptPerCol = activePerCol.map((col) => col.slice(0, Math.min(1, col.length)));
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
              bodyMaxBottomMm: columnHeightMm - finalFnHeight,
              bodyLineCount: keptPerCol[0]?.length ?? 0,
              droppedOscillatingLine: false,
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
      let cursorY =
        options.placeEndOfStoryAtBottom === false
          ? maxLastBottom + ruleHeightMm + gapBeforeMm
          : columnHeightMm - totalNotes;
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
          droppedOscillatingLine: false,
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
      droppedOscillatingLine: false,
    },
  };
};
