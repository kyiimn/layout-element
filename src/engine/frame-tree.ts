/**
 * 프레임 트리 순회·구조 공유 매핑·안전 깊은 복제 단일 엔진 (L2 DOM-free).
 *
 * 깊이 상한(`MAX_RECURSION_DEPTH = 128`)과 `WeakSet` 순환 참조 가드를 내장해
 * 비신뢰/손상 중첩 구조에서도 스택 오버플로 없이 동작한다 (`RF-05`).
 *
 * 그룹 프레임(`children: FrameData[]`)과 표 프레임(`children: { type: 'table', children: rows -> cells -> frames }`)
 * 및 일반 트리(`rows -> cells`)를 모두 지원한다.
 *
 * @file src/engine/frame-tree.ts
 */

import {
  MAX_RECURSION_DEPTH,
  safeIsArray,
  safeReadProp,
  safeStructuredClone,
} from "./spot-color/safe-record";

export type FrameTreeOrder = "pre" | "post";

export type FrameTreeWalkOptions = {
  /** 순회 순서 (`"pre"` 기본, `"post"`는 자식 선행). */
  order?: FrameTreeOrder;
  /** 최대 재귀 깊이 (기본 `MAX_RECURSION_DEPTH = 128`). */
  maxDepth?: number;
  /** 테이블 셀 내부 자식 포함 여부 (기본 `true`). */
  includeTableCells?: boolean;
};

type FrameNodeLike = Record<string, unknown>;

const isTableObject = (value: unknown): value is FrameNodeLike =>
  Boolean(value && typeof value === "object" && safeReadProp(value, "type") === "table");

const getDirectChildren = (
  node: FrameNodeLike,
  includeTableCells: boolean,
): FrameNodeLike[] => {
  const out: FrameNodeLike[] = [];
  const children = safeReadProp(node, "children");
  if (safeIsArray(children)) {
    for (let i = 0; i < children.length; i += 1) {
      if (!(i in children)) continue;
      const child = children[i];
      if (child && typeof child === "object") {
        out.push(child as FrameNodeLike);
      }
    }
  } else if (includeTableCells && isTableObject(children)) {
    const tableRows = safeReadProp(children, "children");
    if (safeIsArray(tableRows)) {
      for (let r = 0; r < tableRows.length; r += 1) {
        if (!(r in tableRows)) continue;
        const row = tableRows[r];
        if (!row || typeof row !== "object") continue;
        const cells = safeReadProp(row, "children");
        if (!safeIsArray(cells)) continue;
        for (let c = 0; c < cells.length; c += 1) {
          if (!(c in cells)) continue;
          const cell = cells[c];
          if (!cell || typeof cell !== "object") continue;
          const cellFrames = safeReadProp(cell, "children");
          if (!safeIsArray(cellFrames)) continue;
          for (let f = 0; f < cellFrames.length; f += 1) {
            if (!(f in cellFrames)) continue;
            const cf = cellFrames[f];
            if (cf && typeof cf === "object") {
              out.push(cf as FrameNodeLike);
            }
          }
        }
      }
    }
  }
  if (includeTableCells) {
    const rows = safeReadProp(node, "rows");
    if (safeIsArray(rows)) {
      for (let r = 0; r < rows.length; r += 1) {
        if (!(r in rows)) continue;
        const row = rows[r];
        if (!row || typeof row !== "object") continue;
        const cells = safeReadProp(row, "cells");
        if (!safeIsArray(cells)) continue;
        for (let c = 0; c < cells.length; c += 1) {
          if (!(c in cells)) continue;
          const cell = cells[c];
          if (cell && typeof cell === "object") {
            out.push(cell as FrameNodeLike);
          }
        }
      }
    }
  }
  return out;
};

/**
 * 프레임 트리를 읽기 전용으로 순회한다 (추가 노드 복제 0).
 *
 * @param nodes - 루트 노드 목록
 * @param visitor - 각 노드에 호출되는 콜백 (`false` 반환 시 해당 분기 하강 중단)
 * @param options - 순회 순서·깊이 상한·표 셀 포함 여부
 * @returns 없음
 * @throws 없음
 */
export const walkFrameTree = <T extends object>(
  nodes: ReadonlyArray<T> | undefined,
  visitor: (node: T, depth: number) => boolean | void,
  options?: FrameTreeWalkOptions,
): void => {
  if (!safeIsArray(nodes)) return;
  const order: FrameTreeOrder = options?.order ?? "pre";
  const maxDepth = options?.maxDepth ?? MAX_RECURSION_DEPTH;
  const includeTableCells = options?.includeTableCells ?? true;
  const visited = new WeakSet<object>();

  const visit = (node: unknown, depth: number): void => {
    if (!node || typeof node !== "object") return;
    if (depth > maxDepth) return;
    if (visited.has(node)) return;
    visited.add(node);

    const rec = node as FrameNodeLike;
    if (order === "pre") {
      if (visitor(node as T, depth) === false) return;
    }

    const children = getDirectChildren(rec, includeTableCells);
    for (let i = 0; i < children.length; i += 1) {
      visit(children[i], depth + 1);
    }

    if (order === "post") {
      visitor(node as T, depth);
    }
  };

  for (let i = 0; i < nodes.length; i += 1) {
    if (!(i in nodes)) continue;
    visit(nodes[i], 0);
  }
};

/**
 * 변경이 발생한 분기만 새 배열/객체로 교체하는 구조 공유(structural sharing) 맵.
 *
 * 미변경 노드는 원본 참조(`===`)를 그대로 보존한다.
 * 그룹 프레임(`children[]`), `publix` 표 프레임(`children: { type: 'table', children: rows -> cells -> frames }`),
 * 일반 `rows -> cells` 트리를 모두 지원한다.
 *
 * @param nodes - 루트 노드 배열
 * @param mapper - 각 노드를 변환하는 함수
 * @param options - 순회 순서·깊이 상한·표 셀 포함 여부
 * @returns 변환된 배열 (변경 없으면 원본 참조 유지)
 * @throws 없음
 */
export const mapFrameTreeShallow = <T extends object>(
  nodes: ReadonlyArray<T>,
  mapper: (node: T, depth: number) => T,
  options?: FrameTreeWalkOptions,
): ReadonlyArray<T> => {
  if (!safeIsArray(nodes)) return nodes;
  const order: FrameTreeOrder = options?.order ?? "pre";
  const maxDepth = options?.maxDepth ?? MAX_RECURSION_DEPTH;
  const includeTableCells = options?.includeTableCells ?? true;
  const visited = new WeakSet<object>();

  const mapList = <U extends object>(list: ReadonlyArray<U>, depth: number): ReadonlyArray<U> => {
    let changed = false;
    const out: U[] = new Array(list.length);
    for (let i = 0; i < list.length; i += 1) {
      if (!(i in list)) continue;
      const orig = list[i]!;
      const next = mapNode(orig as unknown as T, depth) as unknown as U;
      out[i] = next;
      if (next !== orig) changed = true;
    }
    return changed ? out : list;
  };

  const mapTableObject = (tableObj: FrameNodeLike, depth: number): FrameNodeLike => {
    const rawRows = safeReadProp(tableObj, "children");
    if (!safeIsArray(rawRows)) return tableObj;
    let rowsChanged = false;
    const nextRows = new Array(rawRows.length);
    for (let r = 0; r < rawRows.length; r += 1) {
      if (!(r in rawRows)) continue;
      const row = rawRows[r] as FrameNodeLike;
      if (!row || typeof row !== "object") {
        nextRows[r] = row;
        continue;
      }
      const rawCells = safeReadProp(row, "children");
      if (!safeIsArray(rawCells)) {
        nextRows[r] = row;
        continue;
      }
      let cellsChanged = false;
      const nextCells = new Array(rawCells.length);
      for (let c = 0; c < rawCells.length; c += 1) {
        if (!(c in rawCells)) continue;
        const cell = rawCells[c] as FrameNodeLike;
        if (!cell || typeof cell !== "object") {
          nextCells[c] = cell;
          continue;
        }
        const rawCellFrames = safeReadProp(cell, "children");
        if (safeIsArray(rawCellFrames)) {
          const nextCellFrames = mapList(rawCellFrames as ReadonlyArray<T>, depth + 1);
          if (nextCellFrames !== rawCellFrames) {
            nextCells[c] = { ...cell, children: nextCellFrames };
            cellsChanged = true;
            continue;
          }
        }
        nextCells[c] = cell;
      }
      if (cellsChanged) {
        nextRows[r] = { ...row, children: nextCells };
        rowsChanged = true;
      } else {
        nextRows[r] = row;
      }
    }
    return rowsChanged ? { ...tableObj, children: nextRows } : tableObj;
  };

  const mapNode = (node: T, depth: number): T => {
    if (!node || typeof node !== "object") return node;
    if (depth > maxDepth) return node;
    if (visited.has(node)) return node;
    visited.add(node);

    let current: T = order === "pre" ? mapper(node, depth) : node;
    if (!current || typeof current !== "object") return current;
    const rec = current as FrameNodeLike;
    let cloned: FrameNodeLike | null = null;

    const ensureClone = (): FrameNodeLike => {
      if (!cloned) cloned = { ...rec };
      return cloned;
    };

    const rawChildren = safeReadProp(rec, "children");
    if (safeIsArray(rawChildren)) {
      const nextChildren = mapList(rawChildren as ReadonlyArray<T>, depth + 1);
      if (nextChildren !== rawChildren) {
        ensureClone().children = nextChildren;
      }
    } else if (includeTableCells && isTableObject(rawChildren)) {
      const nextTable = mapTableObject(rawChildren, depth);
      if (nextTable !== rawChildren) {
        ensureClone().children = nextTable;
      }
    }

    if (includeTableCells) {
      const rawRows = safeReadProp(rec, "rows");
      if (safeIsArray(rawRows)) {
        let rowsChanged = false;
        const nextRows = new Array(rawRows.length);
        for (let r = 0; r < rawRows.length; r += 1) {
          if (!(r in rawRows)) continue;
          const row = rawRows[r] as FrameNodeLike;
          if (!row || typeof row !== "object") {
            nextRows[r] = row;
            continue;
          }
          const rawCells = safeReadProp(row, "cells");
          if (safeIsArray(rawCells)) {
            const nextCells = mapList(rawCells as ReadonlyArray<T>, depth + 1);
            if (nextCells !== rawCells) {
              nextRows[r] = { ...row, cells: nextCells };
              rowsChanged = true;
              continue;
            }
          }
          nextRows[r] = row;
        }
        if (rowsChanged) {
          ensureClone().rows = nextRows;
        }
      }
    }

    current = (cloned ?? current) as T;
    if (order === "post") {
      current = mapper(current, depth);
    }
    return current;
  };

  return mapList<T>(nodes, 0);
};

/**
 * 프레임 트리를 `safeStructuredClone` 기반으로 안전하게 깊은 복제한다.
 *
 * frozen 객체·순환 참조·throwing Proxy가 포함되어도 예외 없이 안전 복제한다.
 *
 * @param nodes - 복제할 루트 프레임 배열
 * @returns 깊게 복제된 새 배열
 * @throws 없음
 */
export const cloneFrameTreeDeep = <T extends object>(
  nodes: ReadonlyArray<T> | undefined,
): T[] => {
  if (!safeIsArray(nodes)) return [];
  const cloned = safeStructuredClone(nodes, "plain");
  return safeIsArray(cloned) ? (cloned as T[]) : [];
};
