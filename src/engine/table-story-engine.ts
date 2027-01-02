import type {
  TableData,
  TableRowData,
  TableCellData,
  FrameData,
  TableStoryData,
  ParagraphStyle,
  TextStyle,
  NamedStyles,
  FootnoteOptions,
  EndnoteOptions,
  NoteItemData,
  TextInlineData,
} from "@/types";
import { DEFAULT_FONT_SIZE } from "@/constants";
import type { EngineResources } from "./types";
import type { CellPlacement } from "./table-grid-resolver";
import type { TableBorderStore } from "./border-store";
import { FrameEngine, type FrameBuildContext } from "./frame-engine";
import { TableEngine } from "./table-engine";
import { TextFrameEngine, type TextFrameFootnoteContext } from "./text-frame-engine";
import { resolveFootnoteEffectiveStylesFromBase } from "./style-resolver";
import {
  measureFootnoteWithEngine,
  solveStreamWithFootnotes,
  warnUnresolvedNoteNumber,
  type BodyLineMetrics,
  type FootnoteAreaResult,
  type FootnoteCarryOver,
  type MeasuredFootnote,
  type TableFootnoteAreaData,
} from "./footnote-layout";
import type { ResolvedNoteNumber } from "./note-numbering";

const MEASURE_FRAME_MAX_HEIGHT_MM = 10_000;

/**
 * 마스터 표의 머리글/바닥글 행 수를 `rowCount`로 클램핑해 해석한다.
 *
 * `headerRowCount`/`footerRowCount`가 전체 행 수를 넘거나 서로 겹치지 않도록
 * `Math.max(0, Math.min(...))`로 정규화한다. `buildTableFragmentData`·각주 스트림
 * 계획·프래그먼트 파티션에서 반복되던 클램핑을 단일 SSOT로 통합한다.
 *
 * @param masterTable - 마스터 표 데이터
 * @param rowCount - 마스터 행 수
 * @returns 클램핑된 `{ headerCount, footerCount }`
 * @throws 없음
 *
 * @example
 * ```ts
 * resolveTableBandCounts({ headerRowCount: 2, footerRowCount: 1 }, 10);
 * // → { headerCount: 2, footerCount: 1 }
 * ```
 */
const toSafeNonNegativeInt = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : 0;

export const resolveTableBandCounts = (
  masterTable: TableData,
  rowCount: number,
): { headerCount: number; footerCount: number } => {
  const safeRowCount = toSafeNonNegativeInt(rowCount);
  const headerCount = Math.min(safeRowCount, toSafeNonNegativeInt(masterTable.headerRowCount));
  const footerCount = Math.min(safeRowCount - headerCount, toSafeNonNegativeInt(masterTable.footerRowCount));
  return { headerCount, footerCount };
};

export type TableFragmentPartition = {
  /** 체인 내 프레임 인덱스 (0-based) */
  frameIndex: number;
  /** 이 프레임에 배치될 마스터 행 인덱스 목록 (머리글 + 본문 + 바닥글 순서) */
  masterRowIndices: number[];
  /** 본문 시작 마스터 행 인덱스 (본문 없으면 -1) */
  bodyStartRow: number;
  /** 본문 끝 마스터 행 인덱스 (포함, 본문 없으면 -1) */
  bodyEndRow: number;
  /** 단일 블록이 프레임 가용 높이를 초과해 강제 배치된 경우 true */
  isOverset: boolean;
  /**
   * 프레임 하단 각주 스트림에서 수신 조각이 없어 회수되지 못한 분할 잔여 각주
   * id 목록(WU-F2/NF3·WU-F8 다중 carry) — omit-when-undefined.
   * 프리플라이트 `footnote-overset`이 소비한다.
   */
  carryOverUnplaced?: { footnoteIds: readonly string[] };
};

export type TablePartitionResult = {
  fragments: TableFragmentPartition[];
  /** 모든 프레임에 배치되지 못하고 남은 본문 행 수 */
  overflowRowCount: number;
  /**
   * 소비된 본문 블록 수(블록 단위 커서). 순차 조각 배분(각주 스트림 파이프라인,
   * WU-F2)이 프레임 간 남은 블록 추적에 소비한다. 기존 병렬 경로는 읽지 않는다.
   */
  endBlockCount: number;
};

export type TableFragmentCellMapping = {
  storyKey: string;
  frameId: string;
  fragmentIndex: number;
  masterRowIndex: number;
  /** 마스터 행 내 물리적 셀 배열 인덱스 (`masterTable.children[masterRowIndex].children[masterColIndex]`) */
  masterColIndex: number;
};

export type TableFragmentFrameMeta = {
  storyKey: string;
  frameId: string;
  fragmentIndex: number;
  masterRowIndices: number[];
};

export type TableStoryLayoutResult = {
  storyId?: string;
  frameIds: string[];
  fragments: TableFragmentPartition[];
  /** 남은 본문 행이 발생한 마지막 프레임 id (전부 수용되면 undefined) */
  oversetAtFrameId?: string;
  overflowRowCount: number;
};

/**
 * 표 스토리 조각 배치에 주입되는 각주 문맥 묶음 (DOM-free, 플랜 WU-A/F2).
 *
 * `DocumentEngine._resolveFootnotes`가 계산한 각주 재료를 `layoutTableStories`의
 * 5번째 선택 인자로 전달한다. `undefined`(또는 `footnotesById`가 비어 있음)이면
 * 현행 경로 그대로 실행된다 — 각주가 없는 문서는 1바이트도 달라지지 않는다(G4).
 *
 * 조각 간 각주 carry는 이 묶음을 거치지 않는다 — 조각 프레임 하단 각주 스트림이
 * 순차 파이프라인 내부에서 직전 조각의 이월 목록을 직접 이어받는다(WU-F2/F8).
 */
export type TableStoryFootnoteSupport = {
  footnotesById: ReadonlyMap<string, NoteItemData>;
  noteNumbers: ReadonlyMap<string, ResolvedNoteNumber>;
  endnoteNumbers: ReadonlyMap<string, ResolvedNoteNumber>;
  options: FootnoteOptions;
  endnoteOptions: EndnoteOptions;
};

type RowBlock = {
  rowIndices: number[];
  height: number;
  keepWithNext: boolean;
  breakBefore: 'auto' | 'frame';
};

const buildCellContext = (support: TableStoryFootnoteSupport): TextFrameFootnoteContext => ({
  footnotesById: support.footnotesById,
  noteNumbers: support.noteNumbers,
  endnoteNumbers: support.endnoteNumbers,
  options: support.options,
  endnoteOptions: support.endnoteOptions,
  // 밴드는 프레임 하단 스트림이 단일 소유한다(WU-F1) — 셀은 참조 마커 뷰만 적용.
  suppressFootnoteArea: true,
});

export const collectCellTextEngines = (cellFrame: FrameEngine): TextFrameEngine[] => {
  const textEngines: TextFrameEngine[] = [];
  const walk = (frame: FrameEngine): void => {
    for (const eng of frame.childEngines) {
      if (eng instanceof TextFrameEngine) textEngines.push(eng);
      else if (eng instanceof FrameEngine) walk(eng);
    }
  };
  walk(cellFrame);
  return textEngines;
};

/**
 * 측정 프레임의 셀 텍스트 엔진에 각주 **참조 마커** 문맥을 주입하고 기존 Pass 2
 * (`buildCellFrameEngines` → `measureCellRequiredHeightMm` → `measureContentHeightMm`)
 * 를 재실행해 마커 뷰가 반영된 행 자연 높이를 산출한다(플랜 WU-F2 — InDesign 스트림
 * 모델에서 행 높이에 밴드를 합산하지 않는다; 밴드는 프레임 예산에서 차감된다).
 * 행 높이 수학을 새로 두지 않는다 — 측정 지점은 기존 `buildCellFrameEngines` 단일
 * 경로를 재사용한다(§0.3).
 */
const applyMeasureFootnoteContext = (frame: FrameEngine, support: TableStoryFootnoteSupport): void => {
  const te = frame.childEngines.find((e): e is TableEngine => e instanceof TableEngine);
  if (te === undefined) return;
  // 행 자연 높이 재계산은 buildCellFrameEngines Pass 2의 'at-least' 행 게이트에서만 일어난다.
  // 'at-least' 행이 없으면('exact' 행뿐인) 셀 높이와 무관한 고정 행이므로 문맥 주입·셀 재구축이
  // 버려지는 측정 트리에서 아무 효과도 없다 — 내부 게이트와 같은 조건으로 건너뛴다.
  if (!te.childrenData.some((row) => row.heightMode === 'at-least')) return;
  const ctx = buildCellContext(support);
  for (const row of te.rowEngines) {
    for (const cell of row.cellEngines) {
      const cellFrame = cell.frameEngine;
      if (!cellFrame) continue;
      for (const textEng of collectCellTextEngines(cellFrame)) {
        textEng.setFootnoteContext(ctx);
      }
    }
  }
  const reCtx: FrameBuildContext = {
    prevContentEnginesByFrameId: new Map(),
    prevCellFrameEnginesById: new Map(),
    newEnginesCreated: false,
  };
  te.buildCellFrameEngines(frame, reCtx);
};

const EPSILON = 1e-6;

/**
 * 마스터 표의 행들을 프레임별 가용 높이(`frameBudgets`)에 따라 분할한다.
 *
 * - `headerRowCount`: 매 프레임 상단에 반복
 * - `footerRowCount`: 매 프레임 하단에 반복
 * - `rowspan > 1`: 스팬 범위가 분할되지 않도록 원자적 블록으로 묶음
 * - `keepWithNext`: 다음 블록과 같은 프레임에 유지 (무한 루프 방지 게이트 포함)
 * - `breakBefore: 'frame'`: 블록 앞에서 강제 프레임 분할
 */
export const partitionTableRows = (
  masterTable: TableData,
  resolvedRowHeights: readonly number[],
  placements: readonly CellPlacement[],
  frameBudgets: readonly number[],
  perFrameRowHeights?: ReadonlyArray<readonly number[]>,
  options?: { startBlockCount?: number; keepWithNextPopback?: boolean },
): TablePartitionResult => {
  const rows = masterTable.children ?? [];
  const rowCount = rows.length;
  if (rowCount === 0 || frameBudgets.length === 0) {
    return {
      fragments: frameBudgets.map((_, frameIndex) => ({
        frameIndex,
        masterRowIndices: [],
        bodyStartRow: -1,
        bodyEndRow: -1,
        isOverset: false,
      })),
      overflowRowCount: rowCount,
      endBlockCount: 0,
    };
  }

  const { headerCount, footerCount } = resolveTableBandCounts(masterTable, rowCount);
  const bodyStart = headerCount;
  const bodyEndExclusive = rowCount - footerCount;

  const headerIndices: number[] = [];
  for (let i = 0; i < headerCount; i++) headerIndices.push(i);

  const footerIndices: number[] = [];
  for (let i = bodyEndExclusive; i < rowCount; i++) footerIndices.push(i);

  let headerHeight = 0;
  for (const idx of headerIndices) headerHeight += resolvedRowHeights[idx] ?? 0;

  let footerHeight = 0;
  for (const idx of footerIndices) footerHeight += resolvedRowHeights[idx] ?? 0;

  // 본문 행을 rowspan 기준 원자적 블록으로 묶기
  const spanEndByRow = new Map<number, number>();
  for (const p of placements) {
    if (p.spanRows > 1 && p.gridRow >= bodyStart && p.gridRow < bodyEndExclusive) {
      const clampedEnd = Math.min(bodyEndExclusive - 1, p.gridRow + p.spanRows - 1);
      const prev = spanEndByRow.get(p.gridRow) ?? p.gridRow;
      if (clampedEnd > prev) spanEndByRow.set(p.gridRow, clampedEnd);
    }
  }

  const bodyBlocks: RowBlock[] = [];
  let r = bodyStart;
  while (r < bodyEndExclusive) {
    let blockEnd = spanEndByRow.get(r) ?? r;
    for (let k = r; k <= blockEnd; k++) {
      const innerEnd = spanEndByRow.get(k);
      if (innerEnd !== undefined && innerEnd > blockEnd) {
        blockEnd = innerEnd;
      }
    }
    const rowIndices: number[] = [];
    let height = 0;
    for (let k = r; k <= blockEnd; k++) {
      rowIndices.push(k);
      height += resolvedRowHeights[k] ?? 0;
    }
    const firstRow = rows[r];
    const lastRow = rows[blockEnd];
    if (!firstRow || !lastRow) break;
    bodyBlocks.push({
      rowIndices,
      height,
      keepWithNext: lastRow.keepWithNext === true,
      breakBefore: firstRow.breakBefore ?? 'auto',
    });
    r = blockEnd + 1;
  }

  const fragments: TableFragmentPartition[] = [];
  let blockCursor = Math.max(0, Math.min(bodyBlocks.length, options?.startBlockCount ?? 0));

  const sumRowIndices = (indices: readonly number[], heights: readonly number[]): number => {
    let sum = 0;
    for (const idx of indices) sum += heights[idx] ?? 0;
    return sum;
  };

  for (let fi = 0; fi < frameBudgets.length; fi++) {
    const budget = frameBudgets[fi] ?? 0;
    const frameRowHeights = perFrameRowHeights?.[fi] ?? resolvedRowHeights;
    const headerHeight = sumRowIndices(headerIndices, frameRowHeights);
    const footerHeight = sumRowIndices(footerIndices, frameRowHeights);
    if (blockCursor >= bodyBlocks.length) {
      // 본문이 이미 모두 배치된 후 남은 빈 프레임
      fragments.push({
        frameIndex: fi,
        masterRowIndices: fi === 0 ? [...headerIndices, ...footerIndices] : [],
        bodyStartRow: -1,
        bodyEndRow: -1,
        isOverset: false,
      });
      continue;
    }

    const bodyBudget = Math.max(0, budget - headerHeight - footerHeight);
    const assignedBlocks: RowBlock[] = [];
    let usedBodyHeight = 0;
    let isOverset = false;

    while (blockCursor < bodyBlocks.length) {
      const blk = bodyBlocks[blockCursor];
      if (!blk) break;
      if (blk.breakBefore === 'frame' && assignedBlocks.length > 0) {
        break;
      }
      const blkHeight = perFrameRowHeights
        ? sumRowIndices(blk.rowIndices, frameRowHeights)
        : blk.height;
      if (usedBodyHeight + blkHeight <= bodyBudget + EPSILON) {
        assignedBlocks.push(blk);
        usedBodyHeight += blkHeight;
        blockCursor++;
      } else if (assignedBlocks.length === 0) {
        // 단일 블록이 가용 높이보다 커도 최소 1블록은 배치해 무한 루프 방지
        assignedBlocks.push(blk);
        usedBodyHeight += blkHeight;
        blockCursor++;
        isOverset = true;
        break;
      } else {
        break;
      }
    }

    // keepWithNext 역추적: 마지막 블록이 keepWithNext이고 아직 다음 블록이 남았으며
    // 현재 프레임에 2개 이상 블록이 담겼으면 연쇄 keepWithNext 블록까지 함께 다음 프레임으로 넘김.
    // `keepWithNextPopback`은 단일 프레임 예산(순차 파이프라인 — WU-F2)으로 호출할 때
    // 마지막 프레임 가드(`fi < length - 1`)가 항상 거짓이 되는 것을 회피하게 한다 —
    // 기본값 경로는 무변경(byte-identical).
    while (
      assignedBlocks.length >= 2 &&
      blockCursor < bodyBlocks.length &&
      (fi < frameBudgets.length - 1 || options?.keepWithNextPopback === true) &&
      assignedBlocks[assignedBlocks.length - 1]?.keepWithNext
    ) {
      const popped = assignedBlocks.pop();
      if (!popped) break;
      const poppedHeight = perFrameRowHeights
        ? sumRowIndices(popped.rowIndices, frameRowHeights)
        : popped.height;
      usedBodyHeight = Math.max(0, usedBodyHeight - poppedHeight);
      blockCursor--;
    }

    const bodyRowIndices = assignedBlocks.flatMap((b) => b.rowIndices);
    const masterRowIndices = [...headerIndices, ...bodyRowIndices, ...footerIndices];
    const totalFragHeight = headerHeight + usedBodyHeight + footerHeight;
    if (totalFragHeight > budget + EPSILON) {
      isOverset = true;
    }

    const firstBodyRow = bodyRowIndices[0];
    const lastBodyRow = bodyRowIndices[bodyRowIndices.length - 1];
    fragments.push({
      frameIndex: fi,
      masterRowIndices,
      bodyStartRow: firstBodyRow !== undefined ? firstBodyRow : -1,
      bodyEndRow: lastBodyRow !== undefined ? lastBodyRow : -1,
      isOverset,
    });
  }

  let overflowRowCount = 0;
  for (let i = blockCursor; i < bodyBlocks.length; i++) {
    overflowRowCount += bodyBlocks[i]?.rowIndices.length ?? 0;
  }

  return { fragments, overflowRowCount, endBlockCount: blockCursor };
};

const FOOTNOTE_STREAM_EPSILON = 1e-6;
const FRAGMENT_STREAM_MAX_SNAP_ITERATIONS = 3;

type FootnoteStreamPlan = {
  fragments: TableFragmentPartition[];
  areas: (TableFootnoteAreaData | undefined)[];
  overflowRowCount: number;
  /** 마지막 프레임까지 소비된 본문 블록 수 — TablePartitionResult.endBlockCount 병합용. */
  endBlockCount: number;
};

const collectContentFootnoteIds = (
  content: string | readonly (string | TextInlineData)[] | undefined,
  acc: string[],
): void => {
  if (!Array.isArray(content)) return;
  for (const item of content) {
    if (typeof item !== "string" && item.footnoteId !== undefined && !acc.includes(item.footnoteId)) {
      acc.push(item.footnoteId);
    }
  }
};

const walkCellFramesForFootnoteIds = (frame: FrameData, acc: string[]): void => {
  const ch = frame.children;
  if (ch === undefined) return;
  if (!Array.isArray(ch)) {
    if (ch.type === "text-frame") collectContentFootnoteIds(ch.content, acc);
    else if (ch.type === "table") {
      for (const row of ch.children ?? []) {
        for (const cell of row.children ?? []) {
          for (const cf of cell.children ?? []) walkCellFramesForFootnoteIds(cf, acc);
        }
      }
    }
    return;
  }
  for (const child of ch) walkCellFramesForFootnoteIds(child, acc);
};

/**
 * 마스터 행이 참조하는 각주 id(내용 순서, 행 내 중복 제거) — 머리/바닥글 반복 행도
 * 참조 토큰을 그대로 보고한다(파이프라인의 story placed-집합이 초과 배치를 막는다).
 */
const collectRowFootnoteIds = (rows: readonly TableRowData[], masterRowIndex: number): string[] => {
  const acc: string[] = [];
  const row = rows[masterRowIndex];
  if (row === undefined) return acc;
  for (const cell of row.children ?? []) {
    for (const cf of cell.children ?? []) walkCellFramesForFootnoteIds(cf, acc);
  }
  return acc;
};

/**
 * 조각 프레임 하단 각주 스트림(WU-F2 — InDesign 네이티브 정합).
 *
 * 각 조각 프레임을 순차 방문해 (1) 남은 행 블록을 프레임 예산에 배정하고,
 * (2) 배정 행을 유사-라인(`bottomMm` = 누적 행 하단, `footnoteIds` = 행 참조)으로
 * `solveStreamWithFootnotes` 큐 solver(WU-F8)에 넘겨 프레임 하단 스트림을 해석하며,
 * (3) 스트림이 침식하면 `bodyMaxBottomMm` 기준 행 예산 축소로 블록 경계 스냅을
 * 재시도한다(상한 3회). 스트림의 이월 목록이 다음 조각 프레임에 직접 이어지고
 * (셀 개입 없음 — InDesign의 페이지 하단 스트림 이월), 스토리 단위 placed-집합은
 * 머리/바닥글 반복 행의 초과 배치를 막는다.
 */
const planFootnoteFragmentStreams = (params: {
  masterTable: TableData;
  resolvedRowHeights: readonly number[];
  placements: readonly CellPlacement[];
  frames: readonly FrameEngine[];
  frameBudgets: readonly number[];
  perFrameRowHeights: ReadonlyArray<readonly number[]>;
  support: TableStoryFootnoteSupport;
  resources: EngineResources;
  docStyle: { paragraphStyle: ParagraphStyle; textStyle: TextStyle; styles?: NamedStyles };
  storyKey: string;
}): FootnoteStreamPlan => {
  const { masterTable, resolvedRowHeights, placements, frames, frameBudgets, perFrameRowHeights, support, resources, docStyle, storyKey } = params;
  const masterRows = masterTable.children ?? [];
  const rowCountAll = masterRows.length;
  const { headerCount, footerCount } = resolveTableBandCounts(masterTable, rowCountAll);
  const footerStart = rowCountAll - footerCount;
  const isBodyMasterRow = (mr: number): boolean => mr >= headerCount && mr < footerStart;
  const bodyRowCount = Math.max(0, rowCountAll - headerCount - footerCount);

  const sumMasterRows = (from: number, heights: readonly number[]): number => {
    let sum = 0;
    for (let mr = from; mr < rowCountAll; mr++) sum += heights[mr] ?? 0;
    return sum;
  };

  // 각주 문단 스타일 해석 — TextFrameEngine.resolveFootnoteEffectiveStyles와 단일 헬퍼 공유.
  const { textStyle: fnInheritText, paragraphStyle: fnInheritPara } = resolveFootnoteEffectiveStylesFromBase(
    docStyle.textStyle,
    docStyle.paragraphStyle,
    support.options.footnoteParagraphStyleName,
    docStyle.styles,
  );
  const fnDefaultFs = fnInheritText.fontSize ?? DEFAULT_FONT_SIZE;
  const fnStyles = docStyle.styles;

  const fragments: TableFragmentPartition[] = [];
  const areas: (TableFootnoteAreaData | undefined)[] = [];
  let carryList: FootnoteCarryOver[] = [];
  let blockCursor = 0;
  const placedFootnoteIds = new Set<string>();

  for (let i = 0; i < frames.length; i++) {
    const fe = frames[i];
    if (fe === undefined) continue;
    const content = fe.contentAbsRect;
    const frameRowHeights = perFrameRowHeights[i] ?? resolvedRowHeights;
    const footerHeight = sumMasterRows(footerStart, frameRowHeights);
    const columnHeightMm = Math.max(0, frameBudgets[i] ?? 0);
    const contentWidthMm = Math.max(1, content.absWidth);

    const measureCache = new Map<string, MeasuredFootnote>();
    const measureFn = (footnoteId: string, fromLineIdx?: number, yOffsetMm?: number): MeasuredFootnote => {
      const hasOverlay = fe.overlayElements.length > 0;
      const yKey = hasOverlay && yOffsetMm !== undefined ? `@y${Math.round(yOffsetMm * 1000)}` : "";
      const cacheKey = `${footnoteId}@${fromLineIdx ?? 0}${yKey}`;
      const cached = measureCache.get(cacheKey);
      if (cached !== undefined) return cached;
      const registeredNote = support.footnotesById.get(footnoteId);
      const note = registeredNote ?? { id: footnoteId, content: "" };
      const numberInfo = support.noteNumbers.get(footnoteId);
      const numText = numberInfo?.noteText ?? "1";
      if (registeredNote === undefined) warnUnresolvedNoteNumber(footnoteId, "table-measure-note");
      if (numberInfo === undefined) warnUnresolvedNoteNumber(footnoteId, "table-measure-number");
      const base = {
        note,
        noteNumberText: numText,
        options: support.options,
        widthMm: contentWidthMm,
        maxHeightMm: columnHeightMm,
        ...(fromLineIdx !== undefined ? { fromLineIdx } : {}),
        inheritTextStyle: fnInheritText,
        inheritParagraphStyle: fnInheritPara,
        ...(fnStyles !== undefined ? { styles: fnStyles } : {}),
        resources,
        overlayEngines: fe.overlayElements,
        parentFrame: fe,
        absLeftMm: content.absLeft,
      };
      if (hasOverlay && yOffsetMm !== undefined) {
        const measured = measureFootnoteWithEngine({ ...base, absTopMm: content.absTop + yOffsetMm });
        measureCache.set(cacheKey, measured);
        return measured;
      }
      const first = measureFootnoteWithEngine({ ...base, absTopMm: content.absTop });
      let measured = first;
      if (hasOverlay && first.totalHeightMm > 0) {
        // 밴드 하단 재측정 refine — 텍스트 프레임 makeMeasurer와 동일(오버랩 회피 정밀화).
        const bandAbsTop = content.absTop + Math.max(0, columnHeightMm - first.totalHeightMm);
        measured = measureFootnoteWithEngine({ ...base, absTopMm: bandAbsTop });
      }
      measureCache.set(cacheKey, measured);
      return measured;
    };

    const installArea = (area: FootnoteAreaResult | undefined): TableFootnoteAreaData | undefined => {
      if (area === undefined || area.blocks.length === 0) return undefined;
      const metricsEngine = TextFrameEngine.create({
        id: `fn-metrics-${storyKey}-${i}`,
        content: "",
        column: 1,
        gap: 0,
        paragraphStyle: fnInheritPara,
        textStyle: fnInheritText,
        ...(fnStyles !== undefined ? { styles: fnStyles } : {}),
        inheritStyle: { parentWidth: contentWidthMm, parentHeight: columnHeightMm },
        overlayEngines: [],
        parentAbsRect: {
          absLeft: content.absLeft,
          absTop: content.absTop,
          absWidth: contentWidthMm,
          absHeight: columnHeightMm,
        },
        absTransform: fe.absTransformS,
        parentFrame: fe,
        resources,
      });
      const notePrefixes = new Map<string, { noteNumberText: string; separator: string }>();
      for (const id of support.footnotesById.keys()) {
        notePrefixes.set(id, {
          noteNumberText: support.noteNumbers.get(id)?.noteText ?? "1",
          separator: support.options.separator,
        });
      }
      return {
        result: area,
        metricsEngine,
        frameContentWidthMm: contentWidthMm,
        frameContentOffsetMm: {
          left: content.absLeft - fe.absRect.absLeft,
          top: content.absTop - fe.absRect.absTop,
        },
        defaultFontSizeMm: fnDefaultFs,
        resources,
        notePrefixes,
      };
    };

    let acceptedPart: TableFragmentPartition | undefined;
    let acceptedEndBlockCount = blockCursor;
    let acceptedArea: FootnoteAreaResult | undefined;
    let frameCarryOuts: FootnoteCarryOver[] = [];
    let snapBudget = columnHeightMm;
    for (let snap = 0; snap < FRAGMENT_STREAM_MAX_SNAP_ITERATIONS; snap++) {
      const res = partitionTableRows(
        masterTable,
        resolvedRowHeights,
        placements,
        [snapBudget],
        [frameRowHeights],
        {
          ...(blockCursor > 0 && { startBlockCount: blockCursor }),
          ...(i < frames.length - 1 && { keepWithNextPopback: true }),
        },
      );
      const candidate = res.fragments[0];
      if (candidate === undefined) {
        acceptedPart = { frameIndex: i, masterRowIndices: [], bodyStartRow: -1, bodyEndRow: -1, isOverset: false };
        acceptedEndBlockCount = blockCursor;
        acceptedArea = undefined;
        break;
      }
      const hasBodyRows = candidate.masterRowIndices.some(isBodyMasterRow);
      if (!hasBodyRows) {
        // 본문 소진 프레임 — 병렬 경로와 동일하게 남는 프레임의 행은 비운다(fi===0 제외).
        // 이월분은 이 프레임 스트림에서 계속된다(carry-only).
        const solved = solveStreamWithFootnotes({
          columnHeightMm,
          bodyLines: [],
          carryOverNotes: carryList,
          options: support.options,
          measureFootnote: measureFn,
        });
        frameCarryOuts = solved.carryOuts;
        acceptedPart = {
          frameIndex: i,
          masterRowIndices: i === 0 ? [...candidate.masterRowIndices] : [],
          bodyStartRow: -1,
          bodyEndRow: -1,
          isOverset: false,
        };
        acceptedEndBlockCount = res.endBlockCount;
        acceptedArea = solved.result;
        break;
      }
      const rows = candidate.masterRowIndices;
      const pseudoLines: BodyLineMetrics[] = [];
      let cumBottom = 0;
      for (let li = 0; li < rows.length; li++) {
        const mr = rows[li];
        if (mr === undefined) continue;
        const h = frameRowHeights[mr] ?? 0;
        pseudoLines.push({
          lineIndex: li,
          bottomMm: cumBottom + h,
          footnoteIds: collectRowFootnoteIds(masterRows, mr).filter((fid) => !placedFootnoteIds.has(fid)),
        });
        cumBottom += h;
      }
      const solved = solveStreamWithFootnotes({
        columnHeightMm,
        bodyLines: pseudoLines,
        carryOverNotes: carryList,
        options: support.options,
        measureFootnote: measureFn,
      });
      const area = solved.result;
      frameCarryOuts = solved.carryOuts;
      if (area.bodyLineCount >= pseudoLines.length) {
        // 모든 행이 스트림 하단 이내에 수용됨 — 배정 확정.
        acceptedPart = candidate;
        acceptedEndBlockCount = res.endBlockCount;
        acceptedArea = area;
        break;
      }
      // 스트림이 침식 — 행 예산 축소(블록 경계 스냅). bodyMaxBottomMm의 의미가
      // 해석 분기마다 다르다:
      // - settled(블록 ≥ 1): 프레임 하단 밴드 상한(columnHeight − placed − headroom)이므로
      //   표 전체 하단(푸터 반복 행 포함)이 그 아래에 있어야 한다 — partition의
      //   `-headerHeight − footerHeight` 차감과 상쇄하지 않는다(푸터 행이 밴드를
      //   덮는 것을 방지 — InDesign 하단 스트림 계약).
      // - trimmed(블록 0): 마지막 유지 행 하단(밴드 상한 아님 — 푸터는 그 아래
      //   반복 배치되므로 partition의 -footerHeight 차감을 상쇄해 유지 행 집합을
      //   보존한다(+footerHeight — solver의 pop이 푸터 행을 가짜 여유로 소비한
      //   분이 행 유지에 돌아간다).
      const nextBudget = Math.min(
        columnHeightMm,
        area.blocks.length === 0 ? area.bodyMaxBottomMm + footerHeight : area.bodyMaxBottomMm,
      );
      const noProgress = Math.abs(nextBudget - snapBudget) <= FOOTNOTE_STREAM_EPSILON;
      if (noProgress || snap === FRAGMENT_STREAM_MAX_SNAP_ITERATIONS - 1) {
        // 경계 진동/상한 — 현재 해석을 확정한다(solver 자체 반복 상한과 동일 원칙).
        acceptedPart = candidate;
        acceptedEndBlockCount = res.endBlockCount;
        acceptedArea = area;
        break;
      }
      snapBudget = nextBudget;
    }

    if (acceptedPart === undefined) {
      fragments.push({ frameIndex: i, masterRowIndices: [], bodyStartRow: -1, bodyEndRow: -1, isOverset: false });
      areas.push(undefined);
      continue;
    }
    if (acceptedArea !== undefined) {
      for (const b of acceptedArea.blocks) placedFootnoteIds.add(b.footnoteId);
    }
    // 큐 solver의 이월 목록이 다음 조각의 큐 선두가 된다(WU-F8 — 다중 carry).
    carryList = frameCarryOuts;
    // 스냅 상한 수용 케이스 — solver가 pop해 이월 목록에 놓지 못한 간주(수용 조각에
    // 남아 있는(이동하지 않는) 행의 참조 간주)를 구제 병합한다. 머리/바닥글 반복 행의
    // 각주가 대표적이며, 이동하는 본문 행의 각주는 행과 함께 다음 조각 유사-라인에
    // 재수집되므로(pop 행 집합 = 유지 행 집합 이후 꼬리) 중복 병합되지 않는다.
    const keptCount = Math.max(0, acceptedArea?.bodyLineCount ?? 0);
    for (let li = acceptedPart.masterRowIndices.length - 1; li >= keptCount; li--) {
      const row = acceptedPart.masterRowIndices[li];
      if (row === undefined) continue;
      for (const fid of collectRowFootnoteIds(masterRows, row)) {
        if (placedFootnoteIds.has(fid)) continue;
        if (carryList.some((c) => c.footnoteId === fid)) continue;
        carryList.push({ footnoteId: fid, fromLineIdx: 0, rule: support.options.continuationRuleAbove });
      }
    }
    fragments.push({
      frameIndex: i,
      masterRowIndices: [...acceptedPart.masterRowIndices],
      bodyStartRow: acceptedPart.bodyStartRow,
      bodyEndRow: acceptedPart.bodyEndRow,
      isOverset: acceptedPart.isOverset,
    });
    areas.push(installArea(acceptedArea));
    blockCursor = acceptedEndBlockCount;
  }

  // 마지막 조각 이후에도 남은 carry는 수신 조각이 없다 — 잔여 미회수(NF3)로 노출한다.
  const lastFragment = fragments[fragments.length - 1];
  if (carryList.length > 0 && lastFragment !== undefined) {
    fragments[fragments.length - 1] = {
      ...lastFragment,
      ...(lastFragment.carryOverUnplaced === undefined
        ? { carryOverUnplaced: { footnoteIds: carryList.map((c) => c.footnoteId) } }
        : {}),
    };
  }

  let consumedBodyRows = 0;
  for (const f of fragments) {
    for (const mr of f.masterRowIndices) {
      if (isBodyMasterRow(mr)) consumedBodyRows++;
    }
  }

  return {
    fragments,
    areas,
    overflowRowCount: Math.max(0, bodyRowCount - consumedBodyRows),
    endBlockCount: blockCursor,
  };
};

const FRAG_ID_SUFFIX_RE = /::frag:\d+$/;

const stripFragSuffix = (id: string | undefined): string | undefined =>
  id !== undefined ? id.replace(FRAG_ID_SUFFIX_RE, '') : undefined;

const transformTableIds = (
  table: TableData,
  mapId: (id: string | undefined) => string | undefined,
): TableData => {
  const mappedTableId = mapId(table.id);
  return {
    ...table,
    ...(mappedTableId !== undefined ? { id: mappedTableId } : {}),
    ...(table.children !== undefined
      ? { children: table.children.map((r) => transformRowIds(r, mapId)) }
      : {}),
  };
};

const transformFrameIds = (
  frame: FrameData,
  mapId: (id: string | undefined) => string | undefined,
): FrameData => {
  const mappedId = mapId(frame.id);
  const children = frame.children;
  return {
    ...frame,
    ...(mappedId !== undefined ? { id: mappedId } : {}),
    ...(children !== undefined
      ? {
          children: Array.isArray(children)
            ? children.map((c) => transformFrameIds(c, mapId))
            : children.type === 'table'
              ? transformTableIds(children, mapId)
              : (() => {
                  const mappedChildId = mapId(children.id);
                  return { ...children, ...(mappedChildId !== undefined ? { id: mappedChildId } : {}) };
                })(),
        }
      : {}),
  };
};

const transformRowIds = (
  row: TableRowData,
  mapId: (id: string | undefined) => string | undefined,
): TableRowData => {
  const mappedRowId = mapId(row.id);
  return {
    ...row,
    ...(mappedRowId !== undefined ? { id: mappedRowId } : {}),
    children: row.children.map((td): TableCellData => {
      const mappedTdId = mapId(td.id);
      return {
        ...td,
        ...(mappedTdId !== undefined ? { id: mappedTdId } : {}),
        children: td.children.map((cf) => transformFrameIds(cf, mapId)),
      };
    }),
  };
};

/**
 * 분할 조각의 행(`tr`/`td`/내부 `frame`/중첩 `table`)에 부여된 `::frag:N` ID 접미사를 재귀적으로 제거한다.
 */
export const stripRowFragmentIds = (row: TableRowData): TableRowData =>
  transformRowIds(row, stripFragSuffix);

const cloneRowForFragment = (row: TableRowData, suffix: string | null): TableRowData =>
  suffix === null ? row : transformRowIds(row, (id) => (id !== undefined ? `${id}${suffix}` : undefined));

/**
 * 분할 조각에 해당하는 `TableData`와 확정 행 높이 배열을 조립한다.
 */
export const buildTableFragmentData = (
  masterTable: TableData,
  partition: TableFragmentPartition,
  masterBorderStore: TableBorderStore,
  resolvedRowHeights: readonly number[],
): { tableData: TableData; fragmentRowHeights: number[] } => {
  const masterRows = masterTable.children ?? [];
  const rowCount = masterRows.length;
  const { headerCount, footerCount } = resolveTableBandCounts(masterTable, rowCount);
  const footerStart = rowCount - footerCount;

  const isRepeatedRow = (mr: number): boolean =>
    partition.frameIndex > 0 && (mr < headerCount || mr >= footerStart);

  const suffix = `::frag:${partition.frameIndex}`;
  const children: TableRowData[] = [];
  const fragmentRowHeights: number[] = [];

  for (const mr of partition.masterRowIndices) {
    const row = masterRows[mr];
    if (!row) continue;
    children.push(cloneRowForFragment(row, isRepeatedRow(mr) ? suffix : null));
    fragmentRowHeights.push(resolvedRowHeights[mr] ?? row.height);
  }

  const slicedBorders = masterBorderStore.sliceByRowIndices(partition.masterRowIndices);

  const tableData: TableData = {
    ...masterTable,
    ...(partition.frameIndex === 0
      ? (masterTable.id !== undefined ? { id: masterTable.id } : {})
      : { id: `${masterTable.id ?? 'table'}${suffix}` }),
    rowSizing: 'natural',
    borders: slicedBorders,
    children,
  };

  return { tableData, fragmentRowHeights };
};

/**
 * 다중 페이지 표 스레딩 오케스트레이터 (Node.js 호환, DOM-free).
 */
export class TableStoryEngine {
  private _fragmentCellMap: Map<string, TableFragmentCellMapping> = new Map();
  private _fragmentFrameMap: Map<string, TableFragmentFrameMeta> = new Map();

  static create(): TableStoryEngine {
    return new TableStoryEngine();
  }

  private constructor() {}

  get fragmentCellMap(): ReadonlyMap<string, TableFragmentCellMapping> {
    return this._fragmentCellMap;
  }

  get fragmentFrameMap(): ReadonlyMap<string, TableFragmentFrameMeta> {
    return this._fragmentFrameMap;
  }

  layoutTableStories(
    tableStories: readonly TableStoryData[],
    findFrameById: (id: string) => FrameEngine | undefined,
    resources: EngineResources,
    docStyle: { paragraphStyle: ParagraphStyle; textStyle: TextStyle; styles?: NamedStyles },
    footnotes?: TableStoryFootnoteSupport,
  ): TableStoryLayoutResult[] {
    const support: TableStoryFootnoteSupport | undefined =
      footnotes !== undefined && footnotes.footnotesById.size > 0
        ? footnotes
        : undefined;
    const results: TableStoryLayoutResult[] = [];
    this._fragmentCellMap.clear();
    this._fragmentFrameMap.clear();

    for (const story of tableStories) {
      if (!story.frameIds || story.frameIds.length === 0) continue;

      const frames: FrameEngine[] = [];
      for (const fid of story.frameIds) {
        const fe = findFrameById(fid);
        if (fe) frames.push(fe);
      }
      if (frames.length === 0) continue;

      const headFrame = frames[0];
      if (!headFrame) continue;
      const storyKey = story.id ?? story.frameIds[0] ?? '';
      const headTableEngine = headFrame.childEngines.find(
        (e): e is TableEngine => e instanceof TableEngine,
      );
      const masterTable = story.table ?? headTableEngine?.extractData;
      if (!masterTable) continue;

      // 1. 헤드 프레임 폭 기준으로 마스터 표의 자연 행 높이를 2-Pass 측정
      const measureTableData: TableData = {
        ...masterTable,
        rowSizing: 'natural',
      };
      const measureFrameData: FrameData = {
        type: 'frame',
        position: 'absolute',
        left: 0,
        top: 0,
        width: headFrame.absRect.absWidth,
        height: MEASURE_FRAME_MAX_HEIGHT_MM,
        paddingTop: headFrame.paddingTop,
        paddingRight: headFrame.paddingRight,
        paddingBottom: headFrame.paddingBottom,
        paddingLeft: headFrame.paddingLeft,
        children: measureTableData,
      };
      const measureFrame = FrameEngine.create(measureFrameData, headFrame.parent);
      const measureCtx: FrameBuildContext = {
        prevContentEnginesByFrameId: new Map(),
        prevCellFrameEnginesById: new Map(),
        newEnginesCreated: false,
      };
      measureFrame.layout(measureCtx, measureTableData, resources, docStyle);
      if (support) applyMeasureFootnoteContext(measureFrame, support);

      const measuredTable = measureFrame.childEngines.find(
        (e): e is TableEngine => e instanceof TableEngine,
      );
      if (!measuredTable || !measuredTable.gridResolution || !measuredTable.borderStore) continue;

      const resolvedRowHeights = measuredTable.gridResolution.rowHeights;
      const placements = measuredTable.gridResolution.placements;
      const masterBorderStore = measuredTable.borderStore;

      // 1b. 후속 프레임의 콘텐츠 폭이 헤드 프레임과 다르면 해당 폭 기준으로 행 높이를 재측정
      const headContentWidth = Math.max(
        1,
        headFrame.absRect.absWidth - headFrame.paddingLeft - headFrame.paddingRight,
      );
      const heightsByContentWidth = new Map<number, readonly number[]>();
      heightsByContentWidth.set(Math.round(headContentWidth * 1000), resolvedRowHeights);
      let hasDistinctWidth = false;
      const perFrameRowHeights: Array<readonly number[]> = frames.map((fe) => {
        const cw = Math.max(1, fe.absRect.absWidth - fe.paddingLeft - fe.paddingRight);
        const key = Math.round(cw * 1000);
        const cached = heightsByContentWidth.get(key);
        if (cached) return cached;
        hasDistinctWidth = true;
        const wFrame = FrameEngine.create(
          {
            ...measureFrameData,
            width: fe.absRect.absWidth,
            paddingTop: fe.paddingTop,
            paddingRight: fe.paddingRight,
            paddingBottom: fe.paddingBottom,
            paddingLeft: fe.paddingLeft,
          },
          fe.parent,
        );
        const wCtx: FrameBuildContext = {
          prevContentEnginesByFrameId: new Map(),
          prevCellFrameEnginesById: new Map(),
          newEnginesCreated: false,
        };
        wFrame.layout(wCtx, measureTableData, resources, docStyle);
        if (support) applyMeasureFootnoteContext(wFrame, support);
        const wTable = wFrame.childEngines.find((e): e is TableEngine => e instanceof TableEngine);
        const heights = wTable?.gridResolution?.rowHeights ?? resolvedRowHeights;
        heightsByContentWidth.set(key, heights);
        return heights;
      });

      // 2. 각 프레임의 콘텐츠 가용 높이 수집 및 분할(각주 스트림 모델에서는 순차 파이프라인 — WU-F2)
      const frameBudgets = frames.map((fe) =>
        Math.max(0, fe.absRect.absHeight - fe.paddingTop - fe.paddingBottom),
      );
      let partitioned: TablePartitionResult;
      const fragmentAreas: (TableFootnoteAreaData | undefined)[] = [];
      if (support) {
        const plan = planFootnoteFragmentStreams({
          masterTable,
          resolvedRowHeights,
          placements,
          frames,
          frameBudgets,
          perFrameRowHeights,
          support,
          resources,
          docStyle,
          storyKey,
        });
        partitioned = {
          fragments: plan.fragments,
          overflowRowCount: plan.overflowRowCount,
          endBlockCount: plan.endBlockCount,
        };
        for (const area of plan.areas) fragmentAreas.push(area);
      } else {
        partitioned = partitionTableRows(
          masterTable,
          resolvedRowHeights,
          placements,
          frameBudgets,
          hasDistinctWidth ? perFrameRowHeights : undefined,
        );
        for (let i = 0; i < frames.length; i++) fragmentAreas.push(undefined);
      }

      // 3. 각 프레임의 TableEngine에 슬라이스된 조각 주입
      for (let i = 0; i < frames.length; i++) {
        const fe = frames[i];
        const part = partitioned.fragments[i];
        if (!fe || !part) continue;
        const frameId = fe.data.id ?? story.frameIds[i] ?? '';
        const { tableData, fragmentRowHeights } = buildTableFragmentData(
          masterTable,
          part,
          masterBorderStore,
          perFrameRowHeights[i] ?? resolvedRowHeights,
        );

        let te = fe.childEngines.find((e): e is TableEngine => e instanceof TableEngine);
        if (!te) {
          te = TableEngine.create(tableData, fe);
          fe.childEngines = [te];
        } else {
          te.data = tableData;
        }
        te.childrenData = tableData.children ?? [];
        te.layout(undefined, fragmentRowHeights);
        const buildCtx: FrameBuildContext = {
          prevContentEnginesByFrameId: new Map(),
          prevCellFrameEnginesById: te.collectPrevCellFrameEngines(),
          newEnginesCreated: false,
        };
        te.buildCellFrameEngines(fe, buildCtx, true);
        if (frameId) {
          this._fragmentFrameMap.set(frameId, {
            storyKey,
            frameId,
            fragmentIndex: i,
            masterRowIndices: [...part.masterRowIndices],
          });
        }
        // 프레임 하단 각주 스트림 설치/정리(WU-F2) — 각주 없는 경로는 stale area를
        // 해제해 각주 삭제 후의 잔존 밴드를 막는다(데이터 필드가 아니므로 산출 불변).
        te.tableFootnoteArea = support ? (fragmentAreas[i] ?? undefined) : undefined;
        for (let localR = 0; localR < te.rowEngines.length; localR++) {
          const row = te.rowEngines[localR];
          if (!row) continue;
          const masterRowIndex = part.masterRowIndices[localR] ?? localR;
          for (let localC = 0; localC < row.cellEngines.length; localC++) {
            const cell = row.cellEngines[localC];
            if (!cell?.frameEngine) continue;
            const cellFrameId = cell.frameEngine.data.id;
            if (support) {
              // 참조 마커 뷰만 적용 — 셀 밴드는 존재하지 않고 프레임 하단 스트림이
              // 단일 소유한다(WU-F1/F2 · InDesign 네이티브 정합).
              for (const textEng of collectCellTextEngines(cell.frameEngine)) {
                textEng.setFootnoteContext(buildCellContext(support));
              }
            }
            te.layoutCellTextFrames(cell.frameEngine);
            if (cellFrameId) {
              this._fragmentCellMap.set(cellFrameId, {
                storyKey,
                frameId,
                fragmentIndex: i,
                masterRowIndex,
                masterColIndex: localC,
              });
            }
          }
        }
      }

      const oversetPart = partitioned.fragments.find((p) => p.isOverset);
      const oversetFrameIdFromPart =
        oversetPart !== undefined ? frames[oversetPart.frameIndex]?.data.id : undefined;
      const lastFrameId = frames[frames.length - 1]?.data.id;
      const oversetAtFrameId =
        oversetFrameIdFromPart ??
        (partitioned.overflowRowCount > 0 ? lastFrameId : undefined);

      results.push({
        ...(story.id !== undefined ? { storyId: story.id } : {}),
        frameIds: story.frameIds,
        fragments: partitioned.fragments,
        ...(oversetAtFrameId !== undefined ? { oversetAtFrameId } : {}),
        overflowRowCount: partitioned.overflowRowCount,
      });
    }

    return results;
  }
}
