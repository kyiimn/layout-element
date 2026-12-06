import type {
  TableData,
  TableRowData,
  TableCellData,
  FrameData,
  TableStoryData,
  ParagraphStyle,
  TextStyle,
  NamedStyles,
} from "@/types";
import type { EngineResources } from "./types";
import type { CellPlacement } from "./table-grid-resolver";
import type { TableBorderStore } from "./border-store";
import { FrameEngine, type FrameBuildContext } from "./frame-engine";
import { TableEngine } from "./table-engine";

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
};

export type TablePartitionResult = {
  fragments: TableFragmentPartition[];
  /** 모든 프레임에 배치되지 못하고 남은 본문 행 수 */
  overflowRowCount: number;
};

export type TableStoryLayoutResult = {
  storyId?: string;
  frameIds: string[];
  fragments: TableFragmentPartition[];
  /** 남은 본문 행이 발생한 마지막 프레임 id (전부 수용되면 undefined) */
  oversetAtFrameId?: string;
  overflowRowCount: number;
};

type RowBlock = {
  rowIndices: number[];
  height: number;
  keepWithNext: boolean;
  breakBefore: 'auto' | 'frame';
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
    };
  }

  const headerCount = Math.max(0, Math.min(rowCount, masterTable.headerRowCount ?? 0));
  const footerCount = Math.max(0, Math.min(rowCount - headerCount, masterTable.footerRowCount ?? 0));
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
    const firstRow = rows[r]!;
    const lastRow = rows[blockEnd]!;
    bodyBlocks.push({
      rowIndices,
      height,
      keepWithNext: lastRow.keepWithNext === true,
      breakBefore: firstRow.breakBefore ?? 'auto',
    });
    r = blockEnd + 1;
  }

  const fragments: TableFragmentPartition[] = [];
  let blockCursor = 0;

  for (let fi = 0; fi < frameBudgets.length; fi++) {
    const budget = frameBudgets[fi]!;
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
      const blk = bodyBlocks[blockCursor]!;
      if (blk.breakBefore === 'frame' && assignedBlocks.length > 0) {
        break;
      }
      if (usedBodyHeight + blk.height <= bodyBudget + EPSILON) {
        assignedBlocks.push(blk);
        usedBodyHeight += blk.height;
        blockCursor++;
      } else if (assignedBlocks.length === 0) {
        // 단일 블록이 가용 높이보다 커도 최소 1블록은 배치해 무한 루프 방지
        assignedBlocks.push(blk);
        usedBodyHeight += blk.height;
        blockCursor++;
        isOverset = true;
        break;
      } else {
        break;
      }
    }

    // keepWithNext 역추적: 마지막 블록이 keepWithNext이고 아직 다음 블록이 남았으며
    // 현재 프레임에 2개 이상 블록이 담겼으면 마지막 블록을 다음 프레임으로 넘김
    if (
      assignedBlocks.length >= 2 &&
      blockCursor < bodyBlocks.length &&
      fi < frameBudgets.length - 1 &&
      assignedBlocks[assignedBlocks.length - 1]!.keepWithNext
    ) {
      assignedBlocks.pop();
      blockCursor--;
    }

    const bodyRowIndices = assignedBlocks.flatMap((b) => b.rowIndices);
    const masterRowIndices = [...headerIndices, ...bodyRowIndices, ...footerIndices];
    const totalFragHeight = headerHeight + usedBodyHeight + footerHeight;
    if (totalFragHeight > budget + EPSILON) {
      isOverset = true;
    }

    fragments.push({
      frameIndex: fi,
      masterRowIndices,
      bodyStartRow: bodyRowIndices.length > 0 ? bodyRowIndices[0]! : -1,
      bodyEndRow: bodyRowIndices.length > 0 ? bodyRowIndices[bodyRowIndices.length - 1]! : -1,
      isOverset,
    });
  }

  let overflowRowCount = 0;
  for (let i = blockCursor; i < bodyBlocks.length; i++) {
    overflowRowCount += bodyBlocks[i]!.rowIndices.length;
  }

  return { fragments, overflowRowCount };
};

const scopeFrameIdsForFragment = (frame: FrameData, suffix: string): FrameData => {
  const children = frame.children;
  return {
    ...frame,
    ...(frame.id !== undefined ? { id: `${frame.id}${suffix}` } : {}),
    ...(children !== undefined
      ? {
          children: Array.isArray(children)
            ? children.map((c) => scopeFrameIdsForFragment(c, suffix))
            : { ...children, ...(children.id !== undefined ? { id: `${children.id}${suffix}` } : {}) },
        }
      : {}),
  };
};

const cloneRowForFragment = (row: TableRowData, suffix: string | null): TableRowData => {
  if (suffix === null) return row;
  return {
    ...row,
    ...(row.id !== undefined ? { id: `${row.id}${suffix}` } : {}),
    children: row.children.map((td): TableCellData => ({
      ...td,
      ...(td.id !== undefined ? { id: `${td.id}${suffix}` } : {}),
      children: td.children.map((cf) => scopeFrameIdsForFragment(cf, suffix)),
    })),
  };
};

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
  const headerCount = Math.max(0, Math.min(rowCount, masterTable.headerRowCount ?? 0));
  const footerCount = Math.max(0, Math.min(rowCount - headerCount, masterTable.footerRowCount ?? 0));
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
  const {
    headerRowCount: _h,
    footerRowCount: _f,
    ...restMaster
  } = masterTable;

  const tableData: TableData = {
    ...restMaster,
    id: partition.frameIndex === 0 ? masterTable.id : `${masterTable.id ?? 'table'}${suffix}`,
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
  static create(): TableStoryEngine {
    return new TableStoryEngine();
  }

  private constructor() {}

  layoutTableStories(
    tableStories: readonly TableStoryData[],
    findFrameById: (id: string) => FrameEngine | undefined,
    resources: EngineResources,
    docStyle: { paragraphStyle: ParagraphStyle; textStyle: TextStyle; styles?: NamedStyles },
  ): TableStoryLayoutResult[] {
    const results: TableStoryLayoutResult[] = [];

    for (const story of tableStories) {
      if (!story.frameIds || story.frameIds.length === 0) continue;

      const frames: FrameEngine[] = [];
      for (const fid of story.frameIds) {
        const fe = findFrameById(fid);
        if (fe) frames.push(fe);
      }
      if (frames.length === 0) continue;

      const headFrame = frames[0]!;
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
        height: 10000,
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

      const measuredTable = measureFrame.childEngines.find(
        (e): e is TableEngine => e instanceof TableEngine,
      );
      if (!measuredTable || !measuredTable.gridResolution || !measuredTable.borderStore) continue;

      const resolvedRowHeights = measuredTable.gridResolution.rowHeights;
      const placements = measuredTable.gridResolution.placements;
      const masterBorderStore = measuredTable.borderStore;

      // 2. 각 프레임의 콘텐츠 가용 높이 수집 및 분할
      const frameBudgets = frames.map((fe) =>
        Math.max(0, fe.absRect.absHeight - fe.paddingTop - fe.paddingBottom),
      );
      const partitioned = partitionTableRows(
        masterTable,
        resolvedRowHeights,
        placements,
        frameBudgets,
      );

      // 3. 각 프레임의 TableEngine에 슬라이스된 조각 주입
      for (let i = 0; i < frames.length; i++) {
        const fe = frames[i]!;
        const part = partitioned.fragments[i]!;
        const { tableData, fragmentRowHeights } = buildTableFragmentData(
          masterTable,
          part,
          masterBorderStore,
          resolvedRowHeights,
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
        for (const row of te.rowEngines) {
          for (const cell of row.cellEngines) {
            if (cell.frameEngine) {
              te.layoutCellTextFrames(cell.frameEngine);
            }
          }
        }
      }

      const lastPart = partitioned.fragments[partitioned.fragments.length - 1];
      const hasOverset =
        partitioned.overflowRowCount > 0 || (lastPart?.isOverset ?? false);

      results.push({
        ...(story.id !== undefined ? { storyId: story.id } : {}),
        frameIds: story.frameIds,
        fragments: partitioned.fragments,
        ...(hasOverset ? { oversetAtFrameId: frames[frames.length - 1]!.data.id } : {}),
        overflowRowCount: partitioned.overflowRowCount,
      });
    }

    return results;
  }
}
