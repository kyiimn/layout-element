/**
 * 순수 자동 목차(TOC) 수집·생성·갱신 엔진.
 *
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/toc-engine.ts
 */

import { INLINE_MARKER_SENTINEL, NORMAL_TAB_CHAR } from "../constants/defaults";
import type {
  DocumentData,
  FrameData,
  PageData,
  ParagraphBlockStyle,
  StoryData,
  TextAnchorData,
  TextInlineData,
  TocEntryMapping,
  TocInstanceData,
  TocStyleDefinition,
} from "../types";
import { resolveParagraphLocationInDocument } from "./cross-ref-engine";
import type { DocumentEngine } from "./document-engine";
import {
  buildStoryByFrameId,
  collectTextFramesInReadingOrder,
  extractPlainParagraphText,
  splitInlineContentIntoBlocks,
} from "./document-walker";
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
    const cur = sortedChildren[i];
    if (cur === undefined) break;
    if (!cur.entry.mapping.sortAlphabetically) {
      result.push(cur);
      i++;
      continue;
    }
    let j = i + 1;
    while (j < sortedChildren.length) {
      const nextNode = sortedChildren[j];
      if (
        nextNode === undefined ||
        nextNode.entry.level !== cur.entry.level ||
        nextNode.entry.mapping.sortAlphabetically !== true
      ) {
        break;
      }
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
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top === undefined || top.entry.level < entry.level) break;
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    if (parent === undefined) {
      roots.push(node);
    } else {
      parent.children.push(node);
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

  const storyByFrameId = buildStoryByFrameId(doc, ["toc", "index"]);

  const visitedStoryIds = new Set<string>();
  const includeHidden = tocStyle.includeHidden === true;
  const includeListNumbering = tocStyle.includeListNumbering !== false;
  const collected: CollectedTocEntry[] = [];

  /** 스토리/프레임 한 본문의 문단 블록을 순회해 매핑된 스타일의 목차 항목을 수집한다. */
  const collectFromSource = (
    source: Pick<StoryData, "content" | "paragraphs">,
    ctx: {
      page: PageData;
      frameStyleName: string | undefined;
      frameId: string | undefined;
      storyId?: string;
      resolvePlacement: (blockIdx: number) => { pageIndex: number; pageNumber: string };
    },
  ): void => {
    const blocks = splitInlineContentIntoBlocks(source.content);
    const basePara = { ...doc.paragraphStyle, ...ctx.page.paragraphStyle };
    const effectiveStyleNameOf = (idx: number): string | undefined =>
      source.paragraphs?.[idx]?.styleName ?? ctx.frameStyleName ?? ctx.page.styleName ?? doc.styleName;
    const { markers } = computeBlockListMarkersWithState(blocks.length, (idx) => {
      const resolved = resolveBlockBaseParagraphStyle(basePara, effectiveStyleNameOf(idx), doc.styles);
      return source.paragraphs?.[idx]?.paragraphStyle?.listStyle ?? resolved.listStyle;
    });

    for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
      const block = blocks[bIdx];
      if (block === undefined) continue;
      const effStyleName = effectiveStyleNameOf(bIdx);
      if (!effStyleName) continue;
      const mapping = mappingByStyle.get(effStyleName);
      if (!mapping) continue;

      const plain = extractPlainParagraphText(block).trim();
      if (plain.length === 0) continue;

      const paraNum = includeListNumbering ? (markers[bIdx]?.text ?? "") : "";
      const text = paraNum.length > 0 ? `${paraNum} ${plain}` : plain;
      const placement = ctx.resolvePlacement(bIdx);
      const anchorId = findExistingAnchorInBlock(block);

      collected.push({
        text,
        pageNumber: placement.pageNumber,
        pageIndex: placement.pageIndex,
        level: mapping.level,
        mapping,
        ...(ctx.frameId !== undefined && { frameId: ctx.frameId }),
        ...(ctx.storyId !== undefined && { storyId: ctx.storyId }),
        paragraphIndex: bIdx,
        ...(anchorId !== undefined && { targetAnchorId: anchorId }),
      });
    }
  };

  for (let pageIdx = 0; pageIdx < pages.length; pageIdx++) {
    const page = pages[pageIdx];
    if (page === undefined) continue;
    const framePairs = collectTextFramesInReadingOrder(page.children, { includeHidden, includeTables: true });

    for (const { textFrame } of framePairs) {
      const tfId = textFrame.id;
      const story = tfId ? storyByFrameId.get(tfId) : undefined;
      const pageNumberOf = (idx: number): string => String(effectiveNumbers[idx] ?? idx + 1);

      if (story) {
        const sKey = story.id ?? (story.textFrameIds ?? []).join("|");
        if (visitedStoryIds.has(sKey)) continue;
        visitedStoryIds.add(sKey);

        collectFromSource(story, {
          page,
          frameStyleName: textFrame.styleName,
          frameId: tfId,
          storyId: story.id,
          resolvePlacement: (bIdx) => {
            const loc = resolveParagraphLocationInDocument(doc, documentEngine, tfId, story.id, bIdx);
            const pageIndex = loc?.pageIndex ?? pageIdx;
            return { pageIndex, pageNumber: loc?.pageNumber ?? pageNumberOf(pageIndex) };
          },
        });
        continue;
      }

      collectFromSource(textFrame, {
        page,
        frameStyleName: textFrame.styleName,
        frameId: tfId,
        resolvePlacement: () => ({ pageIndex: pageIdx, pageNumber: pageNumberOf(pageIdx) }),
      });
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
    const entry = entries[i];
    if (entry === undefined) continue;
    if (content.length > 0) {
      content.push("\n");
    }
    const pos = entry.mapping.pageNumberPosition ?? "after";
    const between = entry.mapping.betweenEntryAndNumber ?? NORMAL_TAB_CHAR;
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
      between: e.mapping.betweenEntryAndNumber ?? NORMAL_TAB_CHAR,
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
    const block = blocks[i];
    if (block === undefined) continue;
    if (i > 0) next.push("\n");
    if (i === paragraphIndex) {
      next.push({ content: INLINE_MARKER_SENTINEL, textAnchorId: anchorId });
    }
    next.push(...block);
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
    // 의도적 방어: 결정론적 id가 유실 전 기존 엔트리와 우연히 일치하면 레지스트리 중복 push 금지
    const anchorIdTaken = newAnchors.some((a) => a.id === anchorId);
    if (!anchorIdTaken) newAnchors.push(anchor);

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
  const existingStoryExists =
    existingInstance !== undefined &&
    (workingDoc.stories ?? []).some((s) => s.id === existingInstance.storyId);

  if (existingInstance && existingStoryExists) {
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

  const existingStoryIds = new Set((workingDoc.stories ?? []).map((st) => st.id));
  let storyId = existingInstance !== undefined
    ? existingInstance.storyId
    : `story-toc-${fnv1aHex(`${tocStyleId}:${payload.sourceHash}`)}`;
  let serial = 1;
  while (existingStoryIds.has(storyId)) {
    storyId = `story-toc-${fnv1aHex(`${tocStyleId}:${payload.sourceHash}:${serial}`)}`;
    serial++;
  }
  const instanceId = existingInstance !== undefined
    ? existingInstance.id
    : `toc-${fnv1aHex(`${tocStyleId}:${storyId}`)}`;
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
  const nextInstances = existingInstance !== undefined
    ? (workingDoc.tocInstances ?? []).map((inst) => (inst.id === existingInstance.id ? tocInstance : inst))
    : [...(workingDoc.tocInstances ?? []), tocInstance];

  return {
    doc: {
      ...workingDoc,
      stories: [...(workingDoc.stories ?? []), createdStory],
      tocInstances: nextInstances,
    },
    tocInstance,
    createdStory,
  };
};
