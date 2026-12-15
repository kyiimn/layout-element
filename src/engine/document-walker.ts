/**
 * 순수 문서 프레임·스토리·표 셀 읽기 순서 탐색 및 블록/오프셋 페이지 매핑 유틸.
 *
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/document-walker.ts
 */

import { INLINE_MARKER_SENTINEL } from "../constants/defaults";
import type { DocumentData, FrameData, StoryData, TextFrameData, TextInlineData, PageVariableContext } from "../types";
import type { DocumentEngine } from "./document-engine";
import { resolveContentVariables } from "./master-resolver";

export type CollectedFrameTextFrame = {
  frame: FrameData;
  textFrame: TextFrameData;
};

/**
 * 인라인 콘텐츠를 순회하며 각 `TextInlineData` 아이템이 속한 문단 블록 인덱스(`\n` 누적)를 콜백으로 전달한다.
 * 콜백이 `true`를 반환하면 순회를 조기 종료한다.
 */
export const walkInlineContentWithBlockIndex = (
  content: string | (string | TextInlineData)[] | undefined,
  visitor: (item: TextInlineData, blockIdx: number) => boolean | void,
): void => {
  if (!Array.isArray(content)) return;
  let blockIdx = 0;
  for (const item of content) {
    if (typeof item === "string") {
      for (let i = 0; i < item.length; i++) {
        if (item[i] === "\n") blockIdx++;
      }
      continue;
    }
    if (visitor(item, blockIdx) === true) return;
    for (let i = 0; i < item.content.length; i++) {
      if (item.content[i] === "\n") blockIdx++;
    }
  }
};

/** content가 각주/미주 참조 토큰 런을 포함하는지 — 데이터 걷기와 엔진 내용 스캔이 공유한다. */
export const hasNoteTokens = (content: unknown): boolean =>
  Array.isArray(content) &&
  content.some((item) => typeof item !== "string" && (item.footnoteId !== undefined || item.endnoteId !== undefined));

/**
 * 인라인 아이템 하나를 `\n` 기준 문단 블록 단위로 순회한다.
 *
 * - `\n`이 없으면 비어 있지 않을 때 `onSegment(item)`을 1회 호출한다(블록 경계 없음).
 * - `\n`이 있으면 각 비어 있지 않은 부분을 `onSegment(part)`로 호출하고, 부분 사이마다
 *   `onBlockBoundary()`를 호출한다. `part`는 string이면 그 부분 문자열, `TextInlineData`면
 *   `content`만 해당 부분으로 바꾼 새 객체(스타일 보존)다.
 *
 * 이 헬퍼는 `splitInlineContentIntoBlocks`(본 파일)와 데이터 병합의 빈 줄 제거 블록 분할
 * (`data-merge.ts`의 `buildMergeBlocks`)이 공유하는 **단일 `\n` 분할 규칙**이다. 문단 블록
 * 분할 규칙을 별도로 새로 작성하지 않는다 — 한쪽 규칙이 바뀌면 양쪽이 함께 바뀐다.
 *
 * @param item - 분해할 인라인 아이템 (변경하지 않음)
 * @param onSegment - 비어 있지 않은 부분 방문 콜백
 * @param onBlockBoundary - 부분 사이의 문단 블록 경계 콜백
 * @returns 없음
 * @throws 없음
 */
export const forEachInlineBlockSegment = (
  item: string | TextInlineData,
  onSegment: (segment: string | TextInlineData) => void,
  onBlockBoundary: () => void,
): void => {
  const str = typeof item === "string" ? item : item.content;
  if (!str.includes("\n")) {
    if (str.length > 0) onSegment(item);
    return;
  }
  const parts = str.split("\n");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part !== undefined && part.length > 0) {
      onSegment(typeof item === "string" ? part : { ...item, content: part });
    }
    if (i < parts.length - 1) onBlockBoundary();
  }
};

/**
 * 인라인 콘텐츠를 `\n` 기준으로 문단 블록별 아이템 배열로 분할한다.
 */
export const splitInlineContentIntoBlocks = (
  content: string | (string | TextInlineData)[] | undefined,
): (string | TextInlineData)[][] => {
  if (content === undefined) return [[]];
  const items = typeof content === "string" ? [content] : content;
  const blocks: (string | TextInlineData)[][] = [[]];

  for (const item of items) {
    forEachInlineBlockSegment(
      item,
      (segment) => {
        const lastBlock = blocks[blocks.length - 1];
        if (lastBlock !== undefined) lastBlock.push(segment);
      },
      () => blocks.push([]),
    );
  }
  return blocks;
};

/**
 * 문단 블록 아이템 배열에서 0폭 센티넬(`\uFFFC`)을 제외한 순수 평문 텍스트를 추출한다.
 * `variableCtx`가 주어지면 동적 변수 런(`pageNumber`, `pageCount`, `sectionName`)도 치환한다.
 */
export const extractPlainParagraphText = (
  items: readonly (string | TextInlineData)[],
  variableCtx?: PageVariableContext,
): string => {
  const resolved = variableCtx ? resolveContentVariables(items as (string | TextInlineData)[], variableCtx) : items;
  const arr = Array.isArray(resolved) ? resolved : items;
  let out = "";
  for (const item of arr) {
    if (typeof item !== "string" && (item.footnoteId !== undefined || item.endnoteId !== undefined)) {
      continue;
    }
    const s = typeof item === "string" ? item : item.content;
    if (s.includes(INLINE_MARKER_SENTINEL)) {
      out += s.split(INLINE_MARKER_SENTINEL).join("");
    } else {
      out += s;
    }
  }
  return out;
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
 * 프레임 id → 소속 스토리 맵을 만든다. `excludeRoles`에 든 `StoryData.role`(목차·색인·미주 등
 * 파생 스토리)은 제외한다. 긴 문서 엔진(TOC·색인·상호 참조·각주 번호)이 공유한다.
 */
export const buildStoryByFrameId = (
  doc: Pick<DocumentData, "stories">,
  excludeRoles: readonly NonNullable<StoryData["role"]>[] = [],
): Map<string, StoryData> => {
  const map = new Map<string, StoryData>();
  for (const s of doc.stories ?? []) {
    if (s.role !== undefined && excludeRoles.includes(s.role)) continue;
    for (const fid of s.textFrameIds ?? []) map.set(fid, s);
  }
  return map;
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

/** 스레드 스토리 내 평문 오프셋의 배치 위치(페이지 인덱스 + 프레임 ID). */
export type StoryCharOffsetLocation = {
  pageIndex: number;
  frameId?: string;
};

/**
 * 스레드 스토리 내 평문 문자 오프셋(`charOffset`)이 배치된 페이지와 프레임 ID를 반환한다.
 */
export const resolveStoryCharOffsetLocation = (
  documentEngine: DocumentEngine | undefined,
  story: StoryData,
  charOffset: number,
): StoryCharOffsetLocation => {
  if (!documentEngine || !story.textFrameIds || story.textFrameIds.length === 0) {
    return { pageIndex: -1 };
  }
  const pageEngines = documentEngine.pageEngines;
  let lastValid: StoryCharOffsetLocation = { pageIndex: -1 };

  for (const fid of story.textFrameIds) {
    for (let pIdx = 0; pIdx < pageEngines.length; pIdx++) {
      const fe = pageEngines[pIdx]?.findEngineById(fid) as EngineTextFrameLike | undefined;
      if (!fe) continue;
      const from = fe.contentFrom ?? 0;
      // overflowContentFrom === -1은 tail 없음(체인 마지막·소진)이므로
      // 프레임 창문을 story 끝까지 열어둔다 (undefined와 동일 개방 계약).
      const tail = fe.overflowContentFrom;
      const to = tail === undefined || tail < 0 ? Number.POSITIVE_INFINITY : tail;
      if (lastValid.pageIndex === -1 || to > from) {
        lastValid = { pageIndex: pIdx, frameId: fid };
      }
      if (charOffset >= from && charOffset < to) {
        return { pageIndex: pIdx, frameId: fid };
      }
      break;
    }
  }
  return lastValid;
};

/**
 * 스레드 스토리 내 평문 문자 오프셋(`charOffset`)이 배치된 페이지 인덱스를 반환한다.
 */
export const resolveStoryCharOffsetPageIndex = (
  documentEngine: DocumentEngine | undefined,
  story: StoryData,
  charOffset: number,
): number => resolveStoryCharOffsetLocation(documentEngine, story, charOffset).pageIndex;

/** 본문 텍스트에서 각주/미주 참조 토큰을 찾은 위치. `storyOffset`은 편집 평문 오프셋(스토리 절대)이다. */
export type NoteReferenceLocation = {
  storyId?: string;
  frameId?: string;
  storyOffset: number;
};

const scanContentForNoteOffset = (
  content: string | (string | TextInlineData)[] | undefined,
  noteId: string,
): number | undefined => {
  if (!Array.isArray(content)) return undefined;
  let offset = 0;
  for (const item of content) {
    if (typeof item === "string") {
      offset += item.length;
      continue;
    }
    if (item.footnoteId === noteId || item.endnoteId === noteId) return offset;
    offset += item.content.length;
  }
  return undefined;
};

/** 문서에서 각주/미주 참조 토큰의 본문 위치(스토리 또는 독립 프레임 + 평문 오프셋)를 찾는다. */
export const findNoteReferenceLocation = (
  doc: DocumentData,
  noteId: string,
): NoteReferenceLocation | undefined => {
  for (const story of doc.stories ?? []) {
    if (story.role !== undefined && ["toc", "index", "endnote"].includes(story.role)) continue;
    const offset = scanContentForNoteOffset(story.content, noteId);
    if (offset !== undefined) return { storyId: story.id, storyOffset: offset };
  }
  for (const page of doc.pages ?? []) {
    for (const { textFrame } of collectTextFramesInReadingOrder(page.children, {
      includeHidden: true,
      includeTables: true,
    })) {
      const offset = scanContentForNoteOffset(textFrame.content, noteId);
      if (offset !== undefined) return { frameId: textFrame.id, storyOffset: offset };
    }
  }
  return undefined;
};
