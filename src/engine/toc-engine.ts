/**
 * 순수 자동 목차(TOC) 수집·생성·갱신 엔진.
 *
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/toc-engine.ts
 */

import { INLINE_MARKER_SENTINEL, NORMAL_TAB_CHAR } from "../constants/defaults";
import {
  isTocPdfInteractive,
  resolveTocEntryStyle,
  resolveTocNumberedParagraphs,
  type DocumentData,
  type FrameData,
  type PageData,
  type ParagraphBlockStyle,
  type StoryData,
  type TextAnchorData,
  type TextInlineData,
  type TocEntryMapping,
  type TocGeneratedEntry,
  type TocInstanceData,
  type TocNumberedParagraphs,
  type TocStyleDefinition,
} from "../types";
import { fnv1aHex } from "./id-hash";
import { collectHitRectGroups, collectRangeHits, resolveParagraphLocationInDocument, type CrossRefLinkRect } from "./cross-ref-engine";
import type { DocumentEngine } from "./document-engine";
import {
  buildStoryByFrameId,
  collectTextFramesInReadingOrder,
  extractPlainParagraphText,
  splitInlineContentIntoBlocks,
} from "./document-walker";
import { resolvePageEffectiveNumbers } from "./page-order";
import { resolveParagraphListMarkerTexts } from "./paragraph-list-marker";

/** 목차 소스 문서 1건. 단일 문서 목차는 이 배열에 문서 1건을 담는다. */
export type TocSourceDocument = {
  doc: DocumentData;
  documentEngine?: DocumentEngine;
};

/** 목차 소스 범위 — 수집 순서 = 배열 순서(북에서는 북 순서). */
export type TocSourceScope = readonly TocSourceDocument[];

export const toTocSourceScope = (
  doc: DocumentData,
  documentEngine?: DocumentEngine,
): TocSourceScope => [{ doc, ...(documentEngine !== undefined && { documentEngine }) }];

export type CollectedTocEntry = {
  text: string;
  pageNumber: string;
  pageIndex: number;
  /** 소스 범위 내 문서 순번(단일 문서 0) — 북 확장에서 문서 식별에 사용. */
  documentIndex: number;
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
  /** `entries[i]`와 1:1. 목차 스토리 content 평문 기준 [start, end). */
  entryTextRanges: ReadonlyArray<{ start: number; end: number }>;
  sourceHash: string;
};

/** 정렬 로캘 단일 소스(문서 언어 속성 도입 시 이 상수 소비 지점만 변경). */
export const DEFAULT_TOC_SORT_LANGUAGE = "ko-KR";
const TOC_SORT_COLLATOR = new Intl.Collator(DEFAULT_TOC_SORT_LANGUAGE);
const RUN_IN_ENTRY_SEPARATOR = "; ";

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
    const slice = sortedChildren.slice(i, j).sort((a, b) => TOC_SORT_COLLATOR.compare(a.entry.text, b.entry.text));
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

/** 번호 문단 3분기(InDesign Numbered Paragraphs)에 따른 항목 텍스트 해석. */
const resolveTocEntryText = (
  plainText: string,
  paraNum: string,
  mode: TocNumberedParagraphs,
): string => {
  if (mode === "includeNumbersOnly") return paraNum.length > 0 ? paraNum : plainText;
  if (mode === "excludeNumbers") return plainText;
  return paraNum.length > 0 ? `${paraNum} ${plainText}` : plainText;
};

/**
 * 문서 내 페이지 순서·읽기 순서대로 목차 대상 문단을 수집한다.
 */
export const collectTocEntries = (
  scope: TocSourceScope,
  tocStyle: TocStyleDefinition,
): CollectedTocEntry[] => {
  if (scope.length === 0 || tocStyle.entries.length === 0) return [];

  const mappingByStyle = new Map<string, TocEntryMapping>();
  for (const m of tocStyle.entries) {
    mappingByStyle.set(m.sourceStyleName, m);
  }

  const includeHidden = tocStyle.includeHidden === true;
  const numberedParagraphs = resolveTocNumberedParagraphs(tocStyle);
  const collected: CollectedTocEntry[] = [];

  for (let documentIndex = 0; documentIndex < scope.length; documentIndex++) {
    const source = scope[documentIndex];
    if (source === undefined) continue;
    const doc = source.doc;
    const documentEngine = source.documentEngine;
    const pages = doc.pages ?? [];
    if (pages.length === 0) continue;

    const effectiveNumbers = resolvePageEffectiveNumbers(
      pages.map((p, i) => ({ id: p.id ?? `page-${i}`, ...(p.pageNumber !== undefined && { pageNumber: p.pageNumber }) })),
    );

    const storyByFrameId = buildStoryByFrameId(doc, ["toc", "index", "endnote"]);

    const visitedStoryIds = new Set<string>();

    /** 스토리/프레임 한 본문의 문단 블록을 순회해 매핑된 스타일의 목차 항목을 수집한다. */
    const collectFromSource = (
      sourceStory: Pick<StoryData, "content" | "paragraphs">,
      ctx: {
        page: PageData;
        frameStyleName: string | undefined;
        frameId: string | undefined;
        storyId?: string;
        resolvePlacement: (blockIdx: number) => { pageIndex: number; pageNumber: string };
      },
    ): void => {
      const blocks = splitInlineContentIntoBlocks(sourceStory.content);
      const effectiveStyleNameOf = (idx: number): string | undefined =>
        sourceStory.paragraphs?.[idx]?.styleName ?? ctx.frameStyleName ?? ctx.page.styleName ?? doc.styleName;
      const markers = resolveParagraphListMarkerTexts(blocks.length, {
        baseParagraphStyle: { ...doc.paragraphStyle, ...ctx.page.paragraphStyle },
        docStyleName: doc.styleName,
        pageStyleName: ctx.page.styleName,
        frameStyleName: ctx.frameStyleName,
        paragraphs: sourceStory.paragraphs,
        styles: doc.styles,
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

        const text = resolveTocEntryText(plain, markers[bIdx] ?? "", numberedParagraphs);
        const placement = ctx.resolvePlacement(bIdx);
        const anchorId = findExistingAnchorInBlock(block);

        collected.push({
          text,
          pageNumber: placement.pageNumber,
          pageIndex: placement.pageIndex,
          documentIndex,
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
  }

  return sortTocEntriesHierarchically(collected);
};

/**
 * 수집된 목차 항목으로부터 `StoryData.content`, `paragraphs`, `entryTextRanges`, `sourceHash`를 조립한다.
 */
export const buildTocStoryPayload = (
  scope: TocSourceScope,
  tocStyle: TocStyleDefinition,
): BuiltTocPayload => {
  const entries = collectTocEntries(scope, tocStyle);
  const content: (string | TextInlineData)[] = [];
  const paragraphs: ParagraphBlockStyle[] = [];
  const entryTextRanges: { start: number; end: number }[] = [];
  let cursor = 0;

  const push = (item: string | TextInlineData): void => {
    content.push(item);
    cursor += typeof item === "string" ? item.length : item.content.length;
  };

  const resolveEntryStyleName = (entry: CollectedTocEntry): string | undefined => {
    const entryStyle = resolveTocEntryStyle(entry.mapping);
    if (entryStyle === undefined) return undefined;
    return entryStyle.type === "sameAsSource" ? entry.mapping.sourceStyleName : entryStyle.styleName;
  };

  if (tocStyle.title.length > 0) {
    push(tocStyle.title);
    paragraphs.push({
      ...(tocStyle.titleStyleName !== undefined && { styleName: tocStyle.titleStyleName }),
    });
  }

  const emitEntry = (entry: CollectedTocEntry): void => {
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
    const emitText = (): void => {
      const start = cursor;
      push(entry.text);
      entryTextRanges.push({ start, end: cursor });
    };
    if (pos === "after") {
      emitText();
      if (betweenRun !== null) push(betweenRun);
      push(numRun);
    } else if (pos === "before") {
      push(numRun);
      if (betweenRun !== null) push(betweenRun);
      emitText();
    } else {
      emitText();
    }
  };

  if (tocStyle.runIn === true) {
    if (entries.length > 0 && content.length > 0) push("\n");
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry === undefined) continue;
      if (i > 0) push(RUN_IN_ENTRY_SEPARATOR);
      emitEntry(entry);
    }
    const first = entries[0];
    if (first !== undefined) {
      const styleName = resolveEntryStyleName(first);
      paragraphs.push({ ...(styleName !== undefined && { styleName }) });
    }
  } else {
    for (const entry of entries) {
      if (content.length > 0) push("\n");
      emitEntry(entry);
      const styleName = resolveEntryStyleName(entry);
      paragraphs.push({ ...(styleName !== undefined && { styleName }) });
    }
  }

  const numberedParagraphs = resolveTocNumberedParagraphs(tocStyle);
  const hashSeed = JSON.stringify({
    title: tocStyle.title,
    titleStyleName: tocStyle.titleStyleName,
    includeHidden: tocStyle.includeHidden === true,
    includeListNumbering: numberedParagraphs !== "excludeNumbers",
    entries: entries.map((e) => {
      const entryStyle = resolveTocEntryStyle(e.mapping);
      return {
        text: e.text,
        pageNumber: e.pageNumber,
        level: e.level,
        pos: e.mapping.pageNumberPosition ?? "after",
        between: e.mapping.betweenEntryAndNumber ?? NORMAL_TAB_CHAR,
        entryStyle: entryStyle?.type === "named" ? entryStyle.styleName : undefined,
        pageNumStyle: e.mapping.pageNumberStyleName,
        betweenStyle: e.mapping.betweenStyleName,
        sortAlpha: e.mapping.sortAlphabetically === true,
        ...(entryStyle?.type === "sameAsSource" && { sameStyle: true }),
      };
    }),
    ...(numberedParagraphs === "includeNumbersOnly" && { numbersOnly: true }),
    ...(tocStyle.runIn === true && { runIn: true }),
  });

  return {
    entries,
    content,
    paragraphs,
    entryTextRanges,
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
  const payload = buildTocStoryPayload(toTocSourceScope(doc, documentEngine), tocStyle);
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

/**
 * 원본 문단에 목차 텍스트 앵커(`ta-toc-*`)를 삽입한다 (`createTextAnchors`).
 * 소스 범위가 북(여러 문서)일 때 각 소스 문서에 적용할 수 있도록 `documentIndex`가
 * 일치하는 항목만 처리한다 — 단일 문서 목차는 항상 0이므로 동작이 같다.
 */
export const attachTextAnchorsForToc = (
  doc: DocumentData,
  entries: CollectedTocEntry[],
  documentIndex = 0,
): { doc: DocumentData; entries: CollectedTocEntry[] } => {
  let nextDoc = doc;
  const newAnchors: TextAnchorData[] = [...(doc.textAnchors ?? [])];
  const updatedEntries = entries.map((entry) => {
    if (entry.documentIndex !== documentIndex) return entry;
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

/** 수집 결과 + 스토리로부터 인스턴스 스냅샷(`generatedEntries`·`bookmarks`)을 만든다. */
const createTocInstance = (
  base: TocInstanceData,
  payload: BuiltTocPayload,
  storyId: string,
  bookmarks: boolean,
): TocInstanceData => {
  const generatedEntries: TocGeneratedEntry[] = [];
  for (let i = 0; i < payload.entries.length; i++) {
    const entry = payload.entries[i];
    const range = payload.entryTextRanges[i];
    if (entry === undefined || range === undefined) continue;
    generatedEntries.push({
      text: entry.text,
      level: entry.level,
      pageIndex: entry.pageIndex,
      textRange: { start: range.start, end: range.end },
    });
  }
  return {
    id: base.id,
    tocStyleId: base.tocStyleId,
    storyId,
    sourceHash: payload.sourceHash,
    ...(generatedEntries.length > 0 && { generatedEntries }),
    ...(bookmarks === false && { bookmarks: false }),
  };
};

/** 기존 인스턴스 하나를 현재 문서 상태로 재생성(스타일 `replaceExisting`와 무관). 스토리 소실 시 같은 id로 재생성. */
const regenerateTocInstance = (
  doc: DocumentData,
  instance: TocInstanceData,
  documentEngine?: DocumentEngine,
): { doc: DocumentData; tocInstance: TocInstanceData; createdStory?: StoryData } | null => {
  const tocStyle = doc.tocStyles?.find((s) => s.id === instance.tocStyleId);
  if (!tocStyle) return null;
  let workingDoc = doc;
  const payload = buildTocStoryPayload(toTocSourceScope(workingDoc, documentEngine), tocStyle);
  if (tocStyle.createTextAnchors === true) {
    workingDoc = attachTextAnchorsForToc(workingDoc, payload.entries, 0).doc;
  }
  const tocInstance = createTocInstance(instance, payload, instance.storyId, tocStyle.createPdfBookmarks !== false);
  const nextInstances = (workingDoc.tocInstances ?? []).map((inst) => (inst.id === instance.id ? tocInstance : inst));
  const storyExists = (workingDoc.stories ?? []).some((s) => s.id === instance.storyId);
  if (storyExists) {
    const nextStories = (workingDoc.stories ?? []).map((s) =>
      s.id === instance.storyId
        ? { ...s, role: "toc" as const, content: payload.content, paragraphs: payload.paragraphs }
        : s);
    return { doc: { ...workingDoc, stories: nextStories, tocInstances: nextInstances }, tocInstance };
  }
  const createdStory: StoryData = {
    id: instance.storyId,
    role: "toc",
    textFrameIds: [],
    content: payload.content,
    paragraphs: payload.paragraphs,
  };
  return {
    doc: { ...workingDoc, stories: [...(workingDoc.stories ?? []), createdStory], tocInstances: nextInstances },
    tocInstance,
    createdStory,
  };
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

  const existingInstance =
    tocStyle.replaceExisting !== false
      ? doc.tocInstances?.find((inst) => inst.tocStyleId === tocStyleId)
      : undefined;
  if (existingInstance !== undefined) {
    return regenerateTocInstance(doc, existingInstance, documentEngine);
  }

  let workingDoc = doc;
  const payload = buildTocStoryPayload(toTocSourceScope(workingDoc, documentEngine), tocStyle);
  if (tocStyle.createTextAnchors === true) {
    const anchored = attachTextAnchorsForToc(workingDoc, payload.entries, 0);
    workingDoc = anchored.doc;
  }

  const existingStoryIds = new Set((workingDoc.stories ?? []).map((st) => st.id));
  let storyId = `story-toc-${fnv1aHex(`${tocStyleId}:${payload.sourceHash}`)}`;
  let serial = 1;
  while (existingStoryIds.has(storyId)) {
    storyId = `story-toc-${fnv1aHex(`${tocStyleId}:${payload.sourceHash}:${serial}`)}`;
    serial++;
  }
  const instanceId = `toc-${fnv1aHex(`${tocStyleId}:${storyId}`)}`;
  const createdStory: StoryData = {
    id: storyId,
    role: "toc",
    textFrameIds: targetStoryOrFrameId ? [targetStoryOrFrameId] : [],
    content: payload.content,
    paragraphs: payload.paragraphs,
  };
  const tocInstance = createTocInstance(
    { id: instanceId, tocStyleId, storyId, sourceHash: payload.sourceHash },
    payload,
    storyId,
    tocStyle.createPdfBookmarks !== false,
  );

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

/** 인스턴스 목록을 현재 문서 상태로 제자리 재생성한다(스타일 존재 시). */
export const refreshTocInstances = (
  doc: DocumentData,
  instanceIds: readonly string[],
  documentEngine?: DocumentEngine,
): { doc: DocumentData; refreshedCount: number } | null => {
  const targets = (doc.tocInstances ?? []).filter((inst) => instanceIds.includes(inst.id));
  if (targets.length === 0) return null;
  let working = doc;
  let refreshedCount = 0;
  for (const inst of targets) {
    const res = regenerateTocInstance(working, inst, documentEngine);
    if (res === null) continue;
    working = res.doc;
    refreshedCount++;
  }
  return refreshedCount > 0 ? { doc: working, refreshedCount } : null;
};

/** Place Gun 배치가 필요한지(배치된 인스턴스가 아직 없는지) 판정한다. */
export const needsTocPlacement = (doc: DocumentData, tocStyleId: string): boolean => {
  const tocStyle = doc.tocStyles?.find((s) => s.id === tocStyleId);
  if (!tocStyle) return false;
  if (tocStyle.replaceExisting === false) return true;
  return !(doc.tocInstances ?? []).some((i) => i.tocStyleId === tocStyleId);
};

/** 포커스 텍스트 프레임이 속한 목차 인스턴스를 조회한다. */
export const findTocInstanceForFrame = (
  doc: DocumentData,
  textFrameId: string | undefined,
): TocInstanceData | undefined => {
  if (textFrameId === undefined) return undefined;
  for (const inst of doc.tocInstances ?? []) {
    const story = (doc.stories ?? []).find((s) => s.id === inst.storyId);
    if (story?.textFrameIds?.includes(textFrameId)) return inst;
  }
  return undefined;
};

/** PDF 북마크 노드(스냅샷 우선, 레거시 폴백) — pdf-gen이 레벨 트리를 만들기 전 단일 소스. */
export const resolveTocOutlineNodes = (
  doc: DocumentData,
  instance: TocInstanceData,
  documentEngine?: DocumentEngine,
): { title: string; level: number; pageIndex: number }[] => {
  if (!isTocPdfInteractive(doc, instance)) return [];
  if (instance.generatedEntries !== undefined) {
    return instance.generatedEntries.map((g) => ({ title: g.text, level: g.level, pageIndex: g.pageIndex }));
  }
  const style = doc.tocStyles?.find((s) => s.id === instance.tocStyleId);
  if (style === undefined) return [];
  return collectTocEntries(toTocSourceScope(doc, documentEngine), style).map((e) => ({
    title: e.text,
    level: e.level,
    pageIndex: e.pageIndex,
  }));
};

export type TocEntryLinkRect = {
  sourcePageIndex: number;
  rects: CrossRefLinkRect["rects"];
  targetPageIndex: number;
};

/** 스토리 content의 평문 — 스냅샷 `textRange`가 현재 본문을 가리키는지 검증한다. */
const plainTextOfStoryContent = (content: StoryData["content"]): string =>
  extractPlainParagraphText(typeof content === "string" ? [content] : (content ?? []));

/**
 * 목차 항목 하이퍼링크 rect를 엔진 단일 소스로 산출한다(스냅샷 `textRange` → `collectRangeHits`).
 * 갱신 없이 목차 텍스트를 수동 편집해 스냅샷 구간이 현재 본문과 어긋난 항목은
 * 잘못된 위치의 링크 대신 내보내지 않는다.
 */
export const collectTocEntryLinkRects = (
  doc: DocumentData,
  documentEngine: DocumentEngine,
): TocEntryLinkRect[] => {
  const out: TocEntryLinkRect[] = [];
  for (const inst of doc.tocInstances ?? []) {
    if (!isTocPdfInteractive(doc, inst)) continue;
    const generatedEntries = inst.generatedEntries;
    if (generatedEntries === undefined || generatedEntries.length === 0) continue;
    const story = (doc.stories ?? []).find((s) => s.id === inst.storyId);
    if (story === undefined) continue;
    const storyPlainText = plainTextOfStoryContent(story.content);
    for (const ge of generatedEntries) {
      if (storyPlainText.slice(ge.textRange.start, ge.textRange.end) !== ge.text) continue;
      const hits = collectRangeHits(doc, documentEngine, story.id, undefined, ge.textRange.start, ge.textRange.end);
      for (const [sourcePageIndex, rects] of collectHitRectGroups(hits)) {
        out.push({ sourcePageIndex, rects, targetPageIndex: ge.pageIndex });
      }
    }
  }
  return out;
};

export const upsertTocStylePure = (
  existing: TocStyleDefinition[],
  style: TocStyleDefinition,
): TocStyleDefinition[] => {
  const idx = existing.findIndex((s) => s.id === style.id);
  return idx >= 0 ? existing.map((s, i) => (i === idx ? style : s)) : [...existing, style];
};

/** 스타일을 정규화한다 — 레거시 필드(`entryStyleName`·`includeListNumbering`) 제거 + 기본값 omit(byte-identity). */
export const canonicalizeTocStyle = (style: TocStyleDefinition): TocStyleDefinition => {
  const numberedParagraphs = resolveTocNumberedParagraphs(style);
  return {
    id: style.id,
    name: style.name,
    title: style.title,
    ...(style.titleStyleName !== undefined && { titleStyleName: style.titleStyleName }),
    entries: style.entries.map((e) => {
      const entryStyle = resolveTocEntryStyle(e);
      return {
        sourceStyleName: e.sourceStyleName,
        level: e.level,
        ...(entryStyle !== undefined && { entryStyle }),
        ...(e.pageNumberPosition !== undefined && e.pageNumberPosition !== "after" && { pageNumberPosition: e.pageNumberPosition }),
        ...(e.pageNumberStyleName !== undefined && { pageNumberStyleName: e.pageNumberStyleName }),
        ...(e.betweenEntryAndNumber !== undefined && e.betweenEntryAndNumber !== NORMAL_TAB_CHAR && { betweenEntryAndNumber: e.betweenEntryAndNumber }),
        ...(e.betweenStyleName !== undefined && { betweenStyleName: e.betweenStyleName }),
        ...(e.sortAlphabetically === true && { sortAlphabetically: true }),
      };
    }),
    ...(style.replaceExisting === false && { replaceExisting: false }),
    ...(style.includeHidden === true && { includeHidden: true }),
    ...(numberedParagraphs !== "includeFullParagraph" && { numberedParagraphs }),
    ...(style.createTextAnchors === true && { createTextAnchors: true }),
    ...(style.createPdfBookmarks === false && { createPdfBookmarks: false }),
    ...(style.runIn === true && { runIn: true }),
    ...(style.includeBookDocuments === true && { includeBookDocuments: true }),
  };
};
