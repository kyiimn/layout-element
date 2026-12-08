/**
 * 순수 문서 프레임·스토리·표 셀 읽기 순서 탐색 및 블록/오프셋 페이지 매핑 유틸.
 *
 * DOM·window 참조 금지 (`verify-engine-dom-free.mjs` 준수).
 *
 * @file src/engine/document-walker.ts
 */

import type { FrameData, StoryData, TextFrameData } from "../types";
import type { DocumentEngine } from "./document-engine";

export type CollectedFrameTextFrame = {
  frame: FrameData;
  textFrame: TextFrameData;
};

type EngineColumnLineLike = {
  blockIndex?: number;
  isOverflow?: boolean;
};

type EngineTextFrameLike = {
  columnContents?: EngineColumnLineLike[][];
  contentFrom?: number;
  overflowContentFrom?: number;
};

/**
 * 프레임 트리를 읽기 순서(위→아래, 좌→우)로 재귀 순회해 텍스트 프레임을 수집한다.
 * 그룹 프레임(`Array.isArray(children)`)과 표 셀(`children.type === 'table'`)을 모두 포함한다.
 */
export const collectTextFramesInReadingOrder = (
  frames: readonly FrameData[] | undefined,
  options?: { includeHidden?: boolean; includeTables?: boolean },
): CollectedFrameTextFrame[] => {
  if (!frames || frames.length === 0) return [];
  const includeHidden = options?.includeHidden === true;
  const includeTables = options?.includeTables !== false;

  const sorted = [...frames].sort((a, b) => {
    const ay = a.top ?? 0;
    const by = b.top ?? 0;
    if (Math.abs(ay - by) > 1e-6) return ay - by;
    return (a.left ?? 0) - (b.left ?? 0);
  });

  const out: CollectedFrameTextFrame[] = [];
  for (const frame of sorted) {
    if (!includeHidden && frame.visible === false) continue;
    const ch = frame.children;
    if (!ch) continue;
    if (Array.isArray(ch)) {
      out.push(...collectTextFramesInReadingOrder(ch, options));
    } else if (ch.type === "text-frame") {
      out.push({ frame, textFrame: ch });
    } else if (includeTables && ch.type === "table") {
      for (const row of ch.children ?? []) {
        for (const cell of row.children ?? []) {
          if (cell.children && cell.children.length > 0) {
            out.push(...collectTextFramesInReadingOrder(cell.children, options));
          }
        }
      }
    }
  }
  return out;
};

/**
 * 스레드 스토리 내 전역 문단 블록 인덱스(`blockIndex`)가 실제 배치된 페이지 인덱스를 반환한다.
 * `TextFrameEngine`의 `line.blockIndex`는 이미 스토리 전역 인덱스이므로 오프셋을 중복 가산하지 않는다.
 */
export const resolveStoryBlockPageIndex = (
  documentEngine: DocumentEngine | undefined,
  story: StoryData,
  blockIndex: number,
  preferLast = false,
): number => {
  if (!documentEngine || !story.textFrameIds || story.textFrameIds.length === 0) return -1;
  const pageEngines = documentEngine.pageEngines;
  let matched = -1;

  for (const fid of story.textFrameIds) {
    for (let pIdx = 0; pIdx < pageEngines.length; pIdx++) {
      const fe = pageEngines[pIdx]?.findEngineById(fid) as EngineTextFrameLike | undefined;
      if (!fe?.columnContents) continue;
      for (const col of fe.columnContents) {
        for (const line of col) {
          if (line.isOverflow) continue;
          if (line.blockIndex === blockIndex) {
            if (!preferLast) return pIdx;
            matched = pIdx;
          }
        }
      }
      break;
    }
  }
  return matched;
};

/**
 * 스레드 스토리 내 평문 문자 오프셋(`charOffset`)이 배치된 페이지 인덱스를 반환한다.
 */
export const resolveStoryCharOffsetPageIndex = (
  documentEngine: DocumentEngine | undefined,
  story: StoryData,
  charOffset: number,
): number => {
  if (!documentEngine || !story.textFrameIds || story.textFrameIds.length === 0) return -1;
  const pageEngines = documentEngine.pageEngines;
  let lastValidPage = -1;

  for (const fid of story.textFrameIds) {
    for (let pIdx = 0; pIdx < pageEngines.length; pIdx++) {
      const fe = pageEngines[pIdx]?.findEngineById(fid) as EngineTextFrameLike | undefined;
      if (!fe) continue;
      lastValidPage = pIdx;
      const from = fe.contentFrom ?? 0;
      const to = fe.overflowContentFrom;
      if (charOffset >= from && (to === undefined || charOffset < to)) {
        return pIdx;
      }
      break;
    }
  }
  return lastValidPage;
};
