import {
  enumerateFootnoteNoteLines,
  enumerateTableFootnoteNoteLines,
  footnotePrefixLength,
} from "@/engine/footnote-layout";
import {
  navigateArrowLeft,
  navigateArrowRight,
  navigateVertical,
  navigateHome,
  navigateEnd,
  type NavContext,
} from "../text-navigation";
import type { EditManager, NoteSelectionRange } from "../edit-manager";
import type { NoteTextSurface } from "./note-text-surface";
import { isAtomicTokenRun, runMapFromContent } from "../run-map";
import {
  resolveShiftClickAnchor,
  type EditableKeyEvent,
  type EditableNavigationKey,
} from "../core";

/** 각주 내비게이션이 컨트롤러에서 요구하는 콜백·표면 계약. */
export type NoteNavigationDeps = {
  manager: EditManager;
  footnoteId: string;
  surface: Pick<NoteTextSurface, "getLineAt" | "paragraphRangeAt" | "length">;
  plainText: () => string;
  mountInOwnedFrame: () => void;
  syncTextareaFromNote: () => void;
  paintCaret: () => void;
  paintSelection: () => void;
};

/**
 * offset이 속한 시각 라인의 논리 경계 — 본문 `mapper` 라인 walk와 동일 의미.
 *
 * @param deps - 표면·내비게이션 콜백
 * @param offset - note 논리 오프셋
 * @returns 블록으로 클램프된 `[start, end)` 라인 경계. 블록이 없으면 null.
 * @throws 없음
 */
const noteVisualLineBounds = (
  deps: NoteNavigationDeps,
  offset: number,
): { start: number; end: number } | null => {
  const para = deps.surface.paragraphRangeAt(offset);
  if (para === null) return null;
  const line = deps.surface.getLineAt(offset);
  if (line === null) return { start: para.start, end: para.end };
  const start = Math.max(line.start, para.start);
  const end = Math.min(line.end, para.end);
  if (start > end) return { start: para.start, end: para.end };
  return { start, end };
};

/**
 * 수직 이동 목표 offset — 엔진 라인 밴드(빈 라인 포함)의 인접 인덱스 이동.
 *
 * @param deps - 표면·내비게이션 콜백
 * @param offset - 현재 note 오프셋
 * @param direction - -1(위) / 1(아래)
 * @returns 이동 목표 오프셋, 라인 경계를 벗어나면 null
 * @throws 없음
 */
const computeVerticalNoteOffset = (
  deps: NoteNavigationDeps,
  offset: number,
  direction: -1 | 1,
): number | null => {
  const coverages = deps.manager.getNoteBlockCoverages(deps.footnoteId);
  if (coverages.length === 0) return null;
  const prefix = coverages[0]?.prefix;
  if (prefix === undefined) return null;
  const prefixLen = footnotePrefixLength(prefix.noteNumberText, prefix.separator);
  type VLine = { start: number; pastLast: number; end: number; empty: boolean };
  const lines: VLine[] = [];
  const seenEngines = new Set<object>();
  for (const cov of coverages) {
    const engineKey = cov.channel === "stream" ? cov.tableEngine : cov.textEngine;
    if (engineKey === undefined || seenEngines.has(engineKey)) continue;
    seenEngines.add(engineKey);
    const covLines = cov.channel === "stream"
      ? (cov.tableEngine === undefined ? [] : enumerateTableFootnoteNoteLines(cov.tableEngine, deps.footnoteId))
      : (cov.textEngine === undefined ? [] : enumerateFootnoteNoteLines(cov.textEngine, deps.footnoteId));
    for (const l of covLines) {
      lines.push({
        start: Math.max(0, l.startDisplay - prefixLen + cov.chainBase),
        pastLast: l.pastLastDisplay - prefixLen + cov.chainBase,
        end: l.endDisplay - prefixLen + cov.chainBase,
        empty: l.empty,
      });
    }
  }
  if (lines.length === 0) return null;
  let curIdx = lines.findIndex((l) => offset >= l.start && offset < l.end);
  if (curIdx === -1) curIdx = lines.length - 1;
  const targetIdx = curIdx + direction;
  if (targetIdx < 0 || targetIdx >= lines.length) return null;
  const cur = lines[curIdx];
  const target = lines[targetIdx];
  if (cur === undefined || target === undefined) return null;
  return target.start + Math.min(offset - cur.start, target.pastLast - target.start);
};

/**
 * 각주 커서 내비게이션 — 본문 `text-navigation` 코어를 같은 bias·선택 계약으로 소비한다.
 *
 * @param deps - 표면·내비게이션 콜백
 * @param ev - textarea keydown 이벤트
 * @returns 내비게이션 키를 소비했으면 true
 * @throws 없음
 */
export const handleNoteNavigation = (
  deps: NoteNavigationDeps,
  key: EditableNavigationKey,
  ev: EditableKeyEvent,
): boolean => {
  const focused = deps.manager.focusedNote;
  if (focused === null || focused.footnoteId !== deps.footnoteId) return false;

  const cursor: { offset: number; bias: "start" | "end"; selection: NoteSelectionRange | null } = {
    offset: focused.noteOffset,
    bias: focused.bias,
    selection: focused.selection,
  };
  const syncCursor = (): void => {
    deps.manager.moveNoteCaret(cursor.offset, cursor.selection, cursor.bias);
  };

  const ctx: NavContext = {
    content: deps.plainText(),
    offset: cursor.offset,
    hasShortcut: ev.ctrlKey === true || ev.metaKey === true,
    isShift: ev.shiftKey === true,
    cursor,
    mapper: { findVisualLineBounds: (o) => deps.surface.getLineAt(o) },
    isThreadtextFrame: false,
    // 각주 오버셋 꼬리 커서 계약(Appendix C D5 §6.2): 표시 컨텐츠 밖 past-end 진입 허용(표면 고유 동작).
    cursorMaxOffset: () => null,
    extendSelection: (newOffset) => {
      ctx.releasePendingOnCursorMove();
      const rawSel = cursor.selection;
      const sel = rawSel === null
        ? null
        : { start: Math.min(rawSel.start, rawSel.end), end: Math.max(rawSel.start, rawSel.end) };
      const anchor = resolveShiftClickAnchor(sel, cursor.offset, cursor.offset);
      cursor.offset = newOffset;
      cursor.bias = "start";
      cursor.selection = anchor === newOffset
        ? null
        : { start: Math.min(anchor, newOffset), end: Math.max(anchor, newOffset) };
      syncCursor();
    },
    releasePendingOnCursorMove: () => {
      const had = deps.manager.pendingNextStyle !== undefined;
      deps.manager._releaseNotePending();
      return had;
    },
    transferCursorAcrossThreadBoundary: () => false,
    extendSelectionAcrossThreadBoundary: () => false,
    computeVerticalOffset: (dir) => computeVerticalNoteOffset(deps, cursor.offset, dir),
    threadBoundaryDown: () => null,
    threadBoundaryUp: () => null,
    findLineStart: (_content, offset) => deps.surface.paragraphRangeAt(offset)?.start ?? 0,
    findLineEnd: (_content, offset) => deps.surface.paragraphRangeAt(offset)?.end ?? deps.surface.length,
    getLogicalLineStart: (offset) => noteVisualLineBounds(deps, offset)?.start ?? 0,
    getEndKeyOffset: (offset) => noteVisualLineBounds(deps, offset)?.end ?? deps.surface.length,
    syncTextareaSelection: () => {
      syncCursor();
      deps.syncTextareaFromNote();
    },
    updateCursorPosition: () => {
      syncCursor();
      deps.paintCaret();
    },
    updateSelection: () => {
      syncCursor();
      deps.paintSelection();
    },
    emitStyleChange: () => deps.manager._notifyNoteStyleChange(),
    notifyCursorMove: () => deps.manager._notifyNoteCursorMove(deps.footnoteId),
    snapVariableOffset: (targetOffset, direction) => {
      const note = deps.manager.readFootnote(deps.footnoteId);
      if (note === undefined) return targetOffset;
      const runMap = runMapFromContent(note.content);
      const varRun = runMap.find((e) => isAtomicTokenRun(e) && targetOffset > e.start && targetOffset < e.end);
      if (!varRun) return targetOffset;
      return direction === "left" ? varRun.start : varRun.end;
    },
  };

  const hasActiveSelection = focused.selection !== null && focused.selection.start !== focused.selection.end;
  const canNavigateAdjacent = ev.shiftKey !== true && !hasActiveSelection
    && ev.ctrlKey !== true && ev.metaKey !== true && ev.altKey !== true;
  const precomputedVerticalOffset = canNavigateAdjacent
    ? (key === "up"
        ? computeVerticalNoteOffset(deps, focused.noteOffset, -1)
        : key === "down"
          ? computeVerticalNoteOffset(deps, focused.noteOffset, 1)
          : undefined)
    : undefined;

  if (canNavigateAdjacent) {
    if (
      key === "left" &&
      focused.noteOffset === 0 &&
      focused.bias === "start" &&
      deps.manager.navigateToAdjacentFootnote(deps.footnoteId, -1)
    ) {
      return true;
    }
    if (
      key === "right" &&
      focused.noteOffset >= deps.surface.length &&
      deps.manager.navigateToAdjacentFootnote(deps.footnoteId, 1)
    ) {
      return true;
    }
    if (
      key === "up" &&
      precomputedVerticalOffset === null &&
      deps.manager.navigateToAdjacentFootnote(deps.footnoteId, -1)
    ) {
      return true;
    }
    if (
      key === "down" &&
      precomputedVerticalOffset === null &&
      deps.manager.navigateToAdjacentFootnote(deps.footnoteId, 1)
    ) {
      return true;
    }
  }

  switch (key) {
    case "left":
      navigateArrowLeft(ctx);
      break;
    case "right":
      navigateArrowRight(ctx);
      break;
    case "up":
      if (precomputedVerticalOffset !== undefined) {
        navigateVertical({ ...ctx, computeVerticalOffset: () => precomputedVerticalOffset }, -1);
      } else {
        navigateVertical(ctx, -1);
      }
      break;
    case "down":
      if (precomputedVerticalOffset !== undefined) {
        navigateVertical({ ...ctx, computeVerticalOffset: () => precomputedVerticalOffset }, 1);
      } else {
        navigateVertical(ctx, 1);
      }
      break;
    case "home":
      navigateHome(ctx);
      break;
    case "end":
      navigateEnd(ctx);
      break;
    case "pageUp":
    case "pageDown":
      return false;
  }
  // 이동 후 갱신(textarea 동기·커서/선택 배치·스타일·cursorMove)은 공유 코어
  // `finishNavigation`이 단일 소유한다. 각주 표면은 커버리지 재호스트(재료화+이관)
  // 만 남긴다 — 멀티 커버리지/가상화 고유 표면 책임.
  deps.mountInOwnedFrame();
  return true;
};
