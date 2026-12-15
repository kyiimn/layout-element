/**
 * 색인 마커의 본문 위치·상태 판정 (순수, DOM-free).
 *
 * @file src/engine/index-location.ts
 */

import type { DocumentData, FrameData, StoryData, TextInlineData } from "../types";
import type { DocumentEngine } from "./document-engine";
import { buildStoryByFrameId, collectTextFramesInReadingOrder } from "./document-walker";

export type IndexMarkerLocation = {
  storyId?: string;
  frameId?: string;
  storyOffset: number;
};

export type IndexMarkerStatus = "ok" | "hidden" | "overset" | "pasteboard" | "master" | "missing";

const EXCLUDED_INDEX_STORY_ROLES = ["toc", "index", "endnote"] as const;

type EngineFrameLayoutLike = {
  contentFrom?: number;
  overflowContentFrom?: number;
};

const scanContentForMarkerOffset = (
  content: string | (string | TextInlineData)[] | undefined,
  markerId: string,
): number | undefined => {
  if (!Array.isArray(content)) return undefined;
  let offset = 0;
  for (const item of content) {
    if (typeof item === "string") {
      offset += item.length;
      continue;
    }
    if (item.indexMarkerIds !== undefined && item.indexMarkerIds.includes(markerId)) {
      return offset;
    }
    offset += item.content.length;
  }
  return undefined;
};

const isPasteboardFrame = (
  frame: FrameData,
  pageWidth: number | undefined,
  pageHeight: number | undefined,
): boolean => {
  if (pageWidth === undefined || pageHeight === undefined) return false;
  if (
    typeof frame.left !== "number" ||
    typeof frame.top !== "number" ||
    typeof frame.width !== "number" ||
    typeof frame.height !== "number"
  ) {
    return false;
  }
  const right = frame.left + frame.width;
  const bottom = frame.top + frame.height;
  return right <= 0 || frame.left >= pageWidth || bottom <= 0 || frame.top >= pageHeight;
};

const isMasterFrame = (frame: FrameData): boolean =>
  frame.masterLayer !== undefined || frame.masterOriginId !== undefined;

const resolveFrameStatus = (
  frame: FrameData | undefined,
  visibleFrameIds: ReadonlySet<string>,
  pageHidden: boolean,
  pageWidth: number | undefined,
  pageHeight: number | undefined,
): IndexMarkerStatus => {
  if (frame === undefined) return "missing";
  const fid = frame.id;
  if (pageHidden || frame.visible === false || (fid !== undefined && !visibleFrameIds.has(fid))) {
    return "hidden";
  }
  if (isPasteboardFrame(frame, pageWidth, pageHeight)) return "pasteboard";
  if (isMasterFrame(frame)) return "master";
  return "ok";
};

const resolveStoryMarkerFrameAndOverset = (
  story: StoryData,
  storyOffset: number,
  documentEngine: DocumentEngine | undefined,
): { frameId?: string; isOverset: boolean } => {
  const frameIds = story.textFrameIds ?? [];
  if (!documentEngine || frameIds.length === 0) {
    return { ...(frameIds[0] !== undefined && { frameId: frameIds[0] }), isOverset: false };
  }
  const pageEngines = documentEngine.pageEngines;
  let lastMatchedFrameId: string | undefined;
  let lastTailOverflow = false;

  for (const fid of frameIds) {
    for (let pIdx = 0; pIdx < pageEngines.length; pIdx++) {
      const fe = pageEngines[pIdx]?.findEngineById(fid) as EngineFrameLayoutLike | undefined;
      if (!fe) continue;
      lastMatchedFrameId = fid;
      const from = fe.contentFrom ?? 0;
      const tail = fe.overflowContentFrom;
      const to = tail === undefined || tail < 0 ? Number.POSITIVE_INFINITY : tail;
      if (storyOffset >= from && storyOffset < to) {
        return { frameId: fid, isOverset: false };
      }
      lastTailOverflow = tail !== undefined && tail >= 0 && storyOffset >= tail;
      break;
    }
  }
  return {
    ...(lastMatchedFrameId !== undefined && { frameId: lastMatchedFrameId }),
    isOverset: lastTailOverflow,
  };
};

/** 문서에서 색인 마커 토큰의 본문 위치(스토리 또는 독립 프레임 + 평문 오프셋)를 찾는다. */
export const resolveIndexMarkerLocation = (
  doc: DocumentData,
  markerId: string,
): IndexMarkerLocation | undefined => {
  for (const story of doc.stories ?? []) {
    if (
      story.role !== undefined &&
      (EXCLUDED_INDEX_STORY_ROLES as readonly string[]).includes(story.role)
    ) {
      continue;
    }
    const offset = scanContentForMarkerOffset(story.content, markerId);
    if (offset !== undefined) return { storyId: story.id, storyOffset: offset };
  }
  for (const page of doc.pages ?? []) {
    for (const { textFrame } of collectTextFramesInReadingOrder(page.children, {
      includeHidden: true,
      includeTables: true,
    })) {
      const offset = scanContentForMarkerOffset(textFrame.content, markerId);
      if (offset !== undefined) return { frameId: textFrame.id, storyOffset: offset };
    }
  }
  return undefined;
};

type MarkerStatusContext = {
  visibleFrameIds: Set<string>;
  frameInfoById: Map<
    string,
    { frame: FrameData; pageHidden: boolean; pageWidth?: number; pageHeight?: number }
  >;
  storyByFrameId: Map<string, StoryData>;
};

const buildMarkerStatusContext = (doc: DocumentData): MarkerStatusContext => {
  const visibleFrameIds = new Set<string>();
  const frameInfoById = new Map<
    string,
    { frame: FrameData; pageHidden: boolean; pageWidth?: number; pageHeight?: number }
  >();

  for (const page of doc.pages ?? []) {
    const pageHidden = (page as { visible?: boolean }).visible === false;
    const pageWidth = page.width ?? doc.width;
    const pageHeight = page.height ?? doc.height;

    if (!pageHidden) {
      for (const { frame, textFrame } of collectTextFramesInReadingOrder(page.children, {
        includeHidden: false,
        includeTables: true,
      })) {
        if (textFrame.id !== undefined) visibleFrameIds.add(textFrame.id);
        if (frame.id !== undefined) visibleFrameIds.add(frame.id);
      }
    }

    for (const { frame, textFrame } of collectTextFramesInReadingOrder(page.children, {
      includeHidden: true,
      includeTables: true,
    })) {
      const info = {
        frame,
        pageHidden,
        ...(pageWidth !== undefined && { pageWidth }),
        ...(pageHeight !== undefined && { pageHeight }),
      };
      if (textFrame.id !== undefined) frameInfoById.set(textFrame.id, info);
      if (frame.id !== undefined) frameInfoById.set(frame.id, info);
    }
  }

  return {
    visibleFrameIds,
    frameInfoById,
    storyByFrameId: buildStoryByFrameId(doc, [...EXCLUDED_INDEX_STORY_ROLES]),
  };
};

const resolveStatusWithContext = (
  doc: DocumentData,
  markerId: string,
  ctx: MarkerStatusContext,
  documentEngine?: DocumentEngine,
): IndexMarkerStatus => {
  const visitedStories = new Set<StoryData>();
  for (const story of ctx.storyByFrameId.values()) {
    if (visitedStories.has(story)) continue;
    visitedStories.add(story);

    const storyOffset = scanContentForMarkerOffset(story.content, markerId);
    if (storyOffset === undefined) continue;

    const placed = resolveStoryMarkerFrameAndOverset(story, storyOffset, documentEngine);
    if (placed.isOverset) return "overset";

    if (placed.frameId !== undefined) {
      const info = ctx.frameInfoById.get(placed.frameId);
      if (info !== undefined) {
        return resolveFrameStatus(
          info.frame,
          ctx.visibleFrameIds,
          info.pageHidden,
          info.pageWidth,
          info.pageHeight,
        );
      }
    }
    const frameIds = story.textFrameIds ?? [];
    if (frameIds.length > 0 && frameIds.every((fid) => !ctx.visibleFrameIds.has(fid))) {
      return "hidden";
    }
    return "ok";
  }

  for (const page of doc.pages ?? []) {
    const pageHidden = (page as { visible?: boolean }).visible === false;
    const pageWidth = page.width ?? doc.width;
    const pageHeight = page.height ?? doc.height;
    for (const { frame, textFrame } of collectTextFramesInReadingOrder(page.children, {
      includeHidden: true,
      includeTables: true,
    })) {
      if (scanContentForMarkerOffset(textFrame.content, markerId) !== undefined) {
        return resolveFrameStatus(frame, ctx.visibleFrameIds, pageHidden, pageWidth, pageHeight);
      }
    }
  }

  return "missing";
};

/**
 * 색인 마커의 상태를 판정한다 (`PB`=대지, `HL`=숨김, `PN`=오버셋, `master`, `missing`, `ok`).
 * `collectTextFramesInReadingOrder`와 `buildStoryByFrameId`를 재사용해 조상/스레드 프레임 숨김을 정확히 판정한다.
 */
export const resolveIndexMarkerStatus = (
  doc: DocumentData,
  markerId: string,
  documentEngine?: DocumentEngine,
): IndexMarkerStatus => {
  if ((doc.indexMarkers ?? []).find((m) => m.id === markerId) === undefined) return "missing";
  return resolveStatusWithContext(doc, markerId, buildMarkerStatusContext(doc), documentEngine);
};

/**
 * 문서 내 모든 색인 마커의 상태를 단일 문서 순회로 일괄 판정한다.
 */
export const resolveIndexMarkerStatuses = (
  doc: DocumentData,
  documentEngine?: DocumentEngine,
): Map<string, IndexMarkerStatus> => {
  const result = new Map<string, IndexMarkerStatus>();
  const markers = doc.indexMarkers ?? [];
  if (markers.length === 0) return result;
  const ctx = buildMarkerStatusContext(doc);
  for (const m of markers) {
    result.set(m.id, resolveStatusWithContext(doc, m.id, ctx, documentEngine));
  }
  return result;
};
