/**
 * 순수 자동 목차(TOC) 수집·생성·갱신 엔진.
 *
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/toc-engine.ts
 */

import { INLINE_MARKER_SENTINEL } from "../constants/defaults";
import type {
  DocumentData,
  FrameData,
  ParagraphBlockStyle,
  StoryData,
  TextAnchorData,
  TextInlineData,
  TocEntryMapping,
  TocInstanceData,
  TocStyleDefinition,
} from "../types";
import {
  extractPlainParagraphText,
  resolveParagraphLocationInDocument,
  splitInlineContentIntoBlocks,
} from "./cross-ref-engine";
import type { DocumentEngine } from "./document-engine";
import { collectTextFramesInReadingOrder } from "./document-walker";
import { computeBlockListMarkersWithState } from "./list-numbering";
import { resolvePageEffectiveNumbers } from "./page-order";
import { resolveBlockBaseParagraphStyle } from "./style-resolver";

export type CollectedTocEntry = {
  text: string;
  pageNumber: string;
  pageIndex: number;
  level: number;
  mapping: TocEntryMapping;
  frameId?: string;
  storyId?: string;
  paragraphIndex: number;
  targetAnchorId?: string;
};

export type BuiltTocPayload = {
  entries: CollectedTocEntry[];
  content: (string | TextInlineData)[];
  paragraphs: ParagraphBlockStyle[];
  sourceHash: string;
};

const KO_COLLATOR = new Intl.Collator("ko-KR");

const fnv1aHex = (input: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
};

type TocSortNode = {
  entry: CollectedTocEntry;
  children: TocSortNode[];
};

const sortTocNodesRecursive = (nodes: TocSortNode[]): TocSortNode[] => {
  const sortedChildren = nodes.map((n) => ({
    ...n,
    children: sortTocNodesRecursive(n.children),
  }));

  const result: TocSortNode[] = [];
  let i = 0;
  while (i < sortedChildren.length) {
    const cur = sortedChildren[i]!;
    if (!cur.entry.mapping.sortAlphabetically) {
      result.push(cur);
      i++;
      continue;
    }
    let j = i + 1;
    while (
      j < sortedChildren.length &&
      sortedChildren[j]!.entry.level === cur.entry.level &&
      sortedChildren[j]!.entry.mapping.sortAlphabetically === true
    ) {
      j++;
    }
    const slice = sortedChildren.slice(i, j).sort((a, b) => KO_COLLATOR.compare(a.entry.text, b.entry.text));
    result.push(...slice);
    i = j;
  }
  return result;
};

const sortTocEntriesHierarchically = (entries: CollectedTocEntry[]): CollectedTocEntry[] => {
  const roots: TocSortNode[] = [];
  const stack: TocSortNode[] = [];

  for (const entry of entries) {
    const node: TocSortNode = { entry, children: [] };
    while (stack.length > 0 && stack[stack.length - 1]!.entry.level >= entry.level) {
      stack.pop();
    }
    if (stack.length === 0) {
      roots.push(node);
    } else {
      stack[stack.length - 1]!.children.push(node);
    }
    stack.push(node);
  }

  const sortedRoots = sortTocNodesRecursive(roots);
  const out: CollectedTocEntry[] = [];
  const flatten = (list: TocSortNode[]): void => {
    for (const n of list) {
      out.push(n.entry);
      if (n.children.length > 0) flatten(n.children);
    }
  };
  flatten(sortedRoots);
  return out;
};

const findExistingAnchorInBlock = (items: readonly (string | TextInlineData)[]): string | undefined => {
  for (const item of items) {
    if (typeof item !== "string" && item.textAnchorId !== undefined) {
      return item.textAnchorId;
    }
  }
  return undefined;
};

/**
 * 문서 내 페이지 순서·읽기 순서대로 목차 대상 문단을 수집한다.
 */
export const collectTocEntries = (
  doc: DocumentData,
  tocStyle: TocStyleDefinition,
  documentEngine?: DocumentEngine,
): CollectedTocEntry[] => {
  const pages = doc.pages ?? [];
  if (pages.length === 0 || tocStyle.entries.length === 0) return [];

  const mappingByStyle = new Map<string, TocEntryMapping>();
  for (const m of tocStyle.entries) {
    mappingByStyle.set(m.sourceStyleName, m);
  }

  const effectiveNumbers = resolvePageEffectiveNumbers(
    pages.map((p, i) => ({ id: p.id ?? `page-${i}`, ...(p.pageNumber !== undefined && { pageNumber: p.pageNumber }) })),
  );

  const storyByFrameId = new Map<string, StoryData>();
  for (const s of doc.stories ?? []) {
    if (s.role === "toc" || s.role === "index") continue;
    for (const fid of s.textFrameIds ?? []) {
      storyByFrameId.set(fid, s);
    }
  }

  const visitedStoryIds = new Set<string>();
  const includeHidden = tocStyle.includeHidden === true;
  const includeListNumbering = tocStyle.includeListNumbering !== false;
  const collected: CollectedTocEntry[] = [];

  for (let pageIdx = 0; pageIdx < pages.length; pageIdx++) {
    const page = pages[pageIdx]!;
    const framePairs = collectTextFramesInReadingOrder(page.children, { includeHidden, includeTables: true });

    for (const { textFrame } of framePairs) {
      const tfId = textFrame.id;
      const story = tfId ? storyByFrameId.get(tfId) : undefined;

      if (story) {
        const sKey = story.id ?? (story.textFrameIds ?? []).join("|");
        if (visitedStoryIds.has(sKey)) continue;
        visitedStoryIds.add(sKey);

        const blocks = splitInlineContentIntoBlocks(story.content);
        const basePara = { ...doc.paragraphStyle, ...page.paragraphStyle };
        const { markers } = computeBlockListMarkersWithState(blocks.length, (idx) => {
          const blk = story.paragraphs?.[idx];
          const resolved = resolveBlockBaseParagraphStyle(
            basePara,
            blk?.styleName ?? textFrame.styleName ?? page.styleName ?? doc.styleName,
            doc.styles,
          );
          return blk?.paragraphStyle?.listStyle ?? resolved.listStyle;
        });

        for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
          const blkStyle = story.paragraphs?.[bIdx];
          const effStyleName =
            blkStyle?.styleName ?? textFrame.styleName ?? page.styleName ?? doc.styleName;
          if (!effStyleName) continue;
          const mapping = mappingByStyle.get(effStyleName);
          if (!mapping) continue;

          const plain = extractPlainParagraphText(blocks[bIdx]!).trim();
          if (plain.length === 0) continue;

          const paraNum = includeListNumbering ? (markers[bIdx]?.text ?? "") : "";
          const text = paraNum.length > 0 ? `${paraNum} ${plain}` : plain;

          const loc = resolveParagraphLocationInDocument(doc, documentEngine, tfId, story.id, bIdx);
          const actualPageIdx = loc?.pageIndex ?? pageIdx;
          const actualPageNum = loc?.pageNumber ?? String(effectiveNumbers[actualPageIdx] ?? actualPageIdx + 1);
          const anchorId = findExistingAnchorInBlock(blocks[bIdx]!);

          collected.push({
            text,
            pageNumber: actualPageNum,
            pageIndex: actualPageIdx,
            level: mapping.level,
            mapping,
            ...(tfId !== undefined && { frameId: tfId }),
            ...(story.id !== undefined && { storyId: story.id }),
            paragraphIndex: bIdx,
            ...(anchorId !== undefined && { targetAnchorId: anchorId }),
          });
        }
        continue;
      }

      const blocks = splitInlineContentIntoBlocks(textFrame.content);
      const basePara = { ...doc.paragraphStyle, ...page.paragraphStyle };
      const { markers } = computeBlockListMarkersWithState(blocks.length, (idx) => {
        const blk = textFrame.paragraphs?.[idx];
        const resolved = resolveBlockBaseParagraphStyle(
          basePara,
          blk?.styleName ?? textFrame.styleName ?? page.styleName ?? doc.styleName,
          doc.styles,
        );
        return blk?.paragraphStyle?.listStyle ?? resolved.listStyle;
      });

      for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
        const blkStyle = textFrame.paragraphs?.[bIdx];
        const effStyleName =
          blkStyle?.styleName ?? textFrame.styleName ?? page.styleName ?? doc.styleName;
        if (!effStyleName) continue;
        const mapping = mappingByStyle.get(effStyleName);
        if (!mapping) continue;

        const plain = extractPlainParagraphText(blocks[bIdx]!).trim();
        if (plain.length === 0) continue;

        const paraNum = includeListNumbering ? (markers[bIdx]?.text ?? "") : "";
        const text = paraNum.length > 0 ? `${paraNum} ${plain}` : plain;
        const pageNumber = String(effectiveNumbers[pageIdx] ?? pageIdx + 1);
        const anchorId = findExistingAnchorInBlock(blocks[bIdx]!);

        collected.push({
          text,
          pageNumber,
          pageIndex: pageIdx,
          level: mapping.level,
          mapping,
          ...(tfId !== undefined && { frameId: tfId }),
          paragraphIndex: bIdx,
          ...(anchorId !== undefined && { targetAnchorId: anchorId }),
        });
      }
    }
  }

  return sortTocEntriesHierarchically(collected);
};

/**
 * 수집된 목차 항목으로부터 `StoryData.content`, `paragraphs`, `sourceHash`를 조립한다.
 */
export const buildTocStoryPayload = (
  doc: DocumentData,
  tocStyle: TocStyleDefinition,
  documentEngine?: DocumentEngine,
): BuiltTocPayload => {
  const entries = collectTocEntries(doc, tocStyle, documentEngine);
  const content: (string | TextInlineData)[] = [];
  const paragraphs: ParagraphBlockStyle[] = [];

  if (tocStyle.title.length > 0) {
    content.push(tocStyle.title);
    paragraphs.push({
      ...(tocStyle.titleStyleName !== undefined && { styleName: tocStyle.titleStyleName }),
    });
  }

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (content.length > 0) {
      content.push("\n");
    }
    const pos = entry.mapping.pageNumberPosition ?? "after";
    const between = entry.mapping.betweenEntryAndNumber ?? "\t";
    const betweenRun: TextInlineData | string | null =
      between.length > 0
        ? entry.mapping.betweenStyleName !== undefined
          ? { content: between, characterStyleName: entry.mapping.betweenStyleName }
          : between
        : null;
    const numRun: TextInlineData | string =
      entry.mapping.pageNumberStyleName !== undefined
        ? { content: entry.pageNumber, characterStyleName: entry.mapping.pageNumberStyleName }
        : entry.pageNumber;

    if (pos === "after") {
      content.push(entry.text);
      if (betweenRun !== null) content.push(betweenRun);
      content.push(numRun);
    } else if (pos === "before") {
      content.push(numRun);
      if (betweenRun !== null) content.push(betweenRun);
      content.push(entry.text);
    } else {
      content.push(entry.text);
    }

    paragraphs.push({
      ...(entry.mapping.entryStyleName !== undefined && { styleName: entry.mapping.entryStyleName }),
    });
  }

  const hashSeed = JSON.stringify({
    title: tocStyle.title,
    titleStyleName: tocStyle.titleStyleName,
    includeHidden: tocStyle.includeHidden === true,
    includeListNumbering: tocStyle.includeListNumbering !== false,
    entries: entries.map((e) => ({
      text: e.text,
      pageNumber: e.pageNumber,
      level: e.level,
      pos: e.mapping.pageNumberPosition ?? "after",
      between: e.mapping.betweenEntryAndNumber ?? "\t",
      entryStyle: e.mapping.entryStyleName,
      pageNumStyle: e.mapping.pageNumberStyleName,
      betweenStyle: e.mapping.betweenStyleName,
      sortAlpha: e.mapping.sortAlphabetically === true,
    })),
  });

  return {
    entries,
    content,
    paragraphs,
    sourceHash: fnv1aHex(hashSeed),
  };
};

/**
 * 목차 인스턴스가 최신 문서 상태와 다른지(`out-of-date`) 판정한다.
 */
export const isTocOutOfDate = (
  doc: DocumentData,
  tocInstance: TocInstanceData,
  documentEngine?: DocumentEngine,
): boolean => {
  const tocStyle = doc.tocStyles?.find((s) => s.id === tocInstance.tocStyleId);
  if (!tocStyle) return false;
  const payload = buildTocStoryPayload(doc, tocStyle, documentEngine);
  return payload.sourceHash !== tocInstance.sourceHash;
};

const prependAnchorToParagraphContent = (
  content: string | (string | TextInlineData)[] | undefined,
  paragraphIndex: number,
  anchorId: string,
): (string | TextInlineData)[] => {
  const blocks = splitInlineContentIntoBlocks(content);
  const next: (string | TextInlineData)[] = [];
  for (let i = 0; i < blocks.length; i++) {
    if (i > 0) next.push("\n");
    if (i === paragraphIndex) {
      next.push({ content: INLINE_MARKER_SENTINEL, textAnchorId: anchorId });
    }
    next.push(...blocks[i]!);
  }
  return next;
};

const attachTextAnchorsForToc = (
  doc: DocumentData,
  entries: CollectedTocEntry[],
): { doc: DocumentData; entries: CollectedTocEntry[] } => {
  let nextDoc = doc;
  const newAnchors: TextAnchorData[] = [...(doc.textAnchors ?? [])];
  const updatedEntries = entries.map((entry) => {
    if (entry.targetAnchorId !== undefined) return entry;
    const anchorId = `ta-toc-${fnv1aHex(`${entry.storyId ?? entry.frameId ?? ""}:${entry.paragraphIndex}:${entry.text}`)}`;
    const anchor: TextAnchorData = { id: anchorId, name: entry.text };
    newAnchors.push(anchor);

    if (entry.storyId && nextDoc.stories) {
      nextDoc = {
        ...nextDoc,
        stories: nextDoc.stories.map((s) =>
          s.id === entry.storyId
            ? { ...s, content: prependAnchorToParagraphContent(s.content, entry.paragraphIndex, anchorId) }
            : s,
        ),
      };
    } else if (entry.frameId && nextDoc.pages) {
      const updateFrames = (frames: FrameData[]): FrameData[] =>
        frames.map((f) => {
          if (Array.isArray(f.children)) return { ...f, children: updateFrames(f.children) };
          if (f.children && f.children.type === "text-frame" && f.children.id === entry.frameId) {
            return {
              ...f,
              children: {
                ...f.children,
                content: prependAnchorToParagraphContent(f.children.content, entry.paragraphIndex, anchorId),
              },
            };
          }
          if (f.children && f.children.type === "table" && f.children.children) {
            return {
              ...f,
              children: {
                ...f.children,
                children: f.children.children.map((row) => ({
                  ...row,
                  children: row.children.map((cell) =>
                    cell.children ? { ...cell, children: updateFrames(cell.children) } : cell,
                  ),
                })),
              },
            };
          }
          return f;
        });
      nextDoc = {
        ...nextDoc,
        pages: nextDoc.pages.map((p) => (p.children ? { ...p, children: updateFrames(p.children) } : p)),
      };
    }

    return { ...entry, targetAnchorId: anchorId };
  });

  if (newAnchors.length !== (doc.textAnchors?.length ?? 0)) {
    nextDoc = { ...nextDoc, textAnchors: newAnchors };
  }
  return { doc: nextDoc, entries: updatedEntries };
};

/**
 * 목차를 생성하거나 기존 목차(`replaceExisting === true`)를 제자리 갱신한다.
 */
export const generateOrUpdateToc = (
  doc: DocumentData,
  tocStyleId: string,
  targetStoryOrFrameId?: string,
  documentEngine?: DocumentEngine,
): { doc: DocumentData; tocInstance: TocInstanceData; createdStory?: StoryData } | null => {
  const tocStyle = doc.tocStyles?.find((s) => s.id === tocStyleId);
  if (!tocStyle) return null;

  let workingDoc = doc;
  const payload = buildTocStoryPayload(workingDoc, tocStyle, documentEngine);

  if (tocStyle.createTextAnchors === true) {
    const anchored = attachTextAnchorsForToc(workingDoc, payload.entries);
    workingDoc = anchored.doc;
  }

  const existingInstance =
    tocStyle.replaceExisting !== false
      ? workingDoc.tocInstances?.find((inst) => inst.tocStyleId === tocStyleId)
      : undefined;

  if (existingInstance) {
    const updatedInstance: TocInstanceData = {
      ...existingInstance,
      sourceHash: payload.sourceHash,
    };
    const nextStories = (workingDoc.stories ?? []).map((s) =>
      s.id === existingInstance.storyId
        ? { ...s, role: "toc" as const, content: payload.content, paragraphs: payload.paragraphs }
        : s,
    );
    const nextInstances = (workingDoc.tocInstances ?? []).map((inst) =>
      inst.id === existingInstance.id ? updatedInstance : inst,
    );
    return {
      doc: { ...workingDoc, stories: nextStories, tocInstances: nextInstances },
      tocInstance: updatedInstance,
    };
  }

  const storyId = `story-toc-${fnv1aHex(`${tocStyleId}:${payload.sourceHash}`)}`;
  const instanceId = `toc-${fnv1aHex(`${tocStyleId}:${storyId}`)}`;
  const createdStory: StoryData = {
    id: storyId,
    role: "toc",
    textFrameIds: targetStoryOrFrameId ? [targetStoryOrFrameId] : [],
    content: payload.content,
    paragraphs: payload.paragraphs,
  };
  const tocInstance: TocInstanceData = {
    id: instanceId,
    tocStyleId,
    storyId,
    sourceHash: payload.sourceHash,
  };

  return {
    doc: {
      ...workingDoc,
      stories: [...(workingDoc.stories ?? []), createdStory],
      tocInstances: [...(workingDoc.tocInstances ?? []), tocInstance],
    },
    tocInstance,
    createdStory,
  };
};
