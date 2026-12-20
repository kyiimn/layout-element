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
  type BookData,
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
  type TocPageNumberPosition,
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
import { resolveBookNumbering } from "./book-numbering";
import { resolvePageEffectiveNumbers } from "./page-order";
import { resolveParagraphListMarkerTexts } from "./paragraph-list-marker";

/** 목차 소스 문서 1건. 단일 문서 목차는 이 배열에 문서 1건을 담는다. */
export type TocSourceDocument = {
  doc: DocumentData;
  documentEngine?: DocumentEngine;
  /** 북 소속 시 문서 ID. 단일 문서면 생략. */
  documentId?: string;
  /** 북 번호 계산 결과의 포맷 페이지 번호 배열. 생략 시 단일 문서 resolvePageEffectiveNumbers 폴백. */
  formattedPageNumbers?: readonly string[];
  /** 북 번호 계산 결과의 수치 페이지 번호 배열. */
  effectivePageNumbers?: readonly number[];
};

/** 목차 소스 범위 — 수집 순서 = 배열 순서(북에서는 북 순서). */
export type TocSourceScope = readonly TocSourceDocument[];

export const toTocSourceScope = (
  doc: DocumentData,
  documentEngine?: DocumentEngine,
): TocSourceScope => [{ doc, ...(documentEngine !== undefined && { documentEngine }) }];

/**
 * 북 매니페스트와 문서 맵으로 북 TOC 소스 범위를 구성한다.
 * 각 소스 문서에 `resolveBookNumbering` 산출 페이지 번호와 `documentId`를 주입한다.
 *
 * @param book - 북 매니페스트
 * @param docsById - 문서 ID → 문서 데이터 맵
 * @param enginesById - 문서 ID → 레이아웃 엔진 맵 (선택)
 * @returns 북 순서 TOC 소스 범위
 * @throws 없음
 */
export const buildBookTocScope = (
  book: BookData,
  docsById: ReadonlyMap<string, DocumentData>,
  enginesById?: ReadonlyMap<string, DocumentEngine>,
): TocSourceScope => {
  const numbering = resolveBookNumbering(book, docsById);
  const scope: TocSourceDocument[] = [];
  for (let i = 0; i < book.documents.length; i++) {
    const entry = book.documents[i];
    if (entry === undefined) continue;
    const doc = docsById.get(entry.id);
    if (doc === undefined) continue;
    const num = numbering.documents[i];
    const engine = enginesById?.get(entry.id);
    scope.push({
      doc,
      documentId: entry.id,
      ...(engine !== undefined && { documentEngine: engine }),
      ...(num !== undefined && {
        formattedPageNumbers: num.formattedPageNumbers,
        effectivePageNumbers: num.effectivePageNumbers,
      }),
    });
  }
  return scope;
};

export type CollectedTocEntry = {
  text: string;
  pageNumber: string;
  pageIndex: number;
  /** 소스 범위 내 문서 순번(단일 문서 0) — 북 확장에서 문서 식별에 사용. */
  documentIndex: number;
  /** 북 소속 시 문서 ID. 단일 문서면 생략. */
  documentId?: string;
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
  const scanDocumentCount =
    tocStyle.includeBookDocuments === true && scope.length > 0 ? scope.length : 1;

  for (let documentIndex = 0; documentIndex < scanDocumentCount; documentIndex++) {
    const source = scope[documentIndex];
    if (source === undefined) continue;
    const doc = source.doc;
    const documentEngine = source.documentEngine;
    const pages = doc.pages ?? [];
    if (pages.length === 0) continue;

    const effectiveNumbers = source.effectivePageNumbers !== undefined
      ? [...source.effectivePageNumbers]
      : resolvePageEffectiveNumbers(
          pages.map((p, i) => ({ id: p.id ?? `page-${i}`, ...(p.pageNumber !== undefined && { pageNumber: p.pageNumber }) })),
        );
    const formattedPages = source.formattedPageNumbers;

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
          ...(source.documentId !== undefined && { documentId: source.documentId }),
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
        const pageNumberOf = (idx: number): string =>
          formattedPages !== undefined
            ? (formattedPages[idx] ?? String(effectiveNumbers[idx] ?? idx + 1))
            : String(effectiveNumbers[idx] ?? idx + 1);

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
              const fallback = loc?.pageNumber ?? String(effectiveNumbers[pageIndex] ?? pageIndex + 1);
              return {
                pageIndex,
                pageNumber: formattedPages !== undefined ? (formattedPages[pageIndex] ?? fallback) : fallback,
              };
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
  const scannedSourceCount =
    tocStyle.includeBookDocuments === true && scope.length > 0 ? scope.length : 1;
  const scannedSources = scope.slice(0, scannedSourceCount);
  const includesBookIdentity = scannedSources.some(
    (s) => s.documentId !== undefined || s.formattedPageNumbers !== undefined,
  );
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
        ...(includesBookIdentity && {
          documentId: e.documentId ?? null,
          documentIndex: e.documentIndex,
        }),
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
    ...(includesBookIdentity && {
      documents: scannedSources.map((s) => ({
        id: s.documentId ?? null,
        pages: s.formattedPageNumbers ?? null,
      })),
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

/**
 * 북 소스 범위의 각 문서에 해당 `documentIndex` 앵커를 분산 삽입한다.
 *
 * @param scope - TOC 소스 범위 (북 순서)
 * @param entries - 수집된 목차 항목
 * @returns 변경된 문서의 `documentIndex → DocumentData` 맵과 갱신된 항목
 * @throws 없음
 */
export const attachTextAnchorsForBookToc = (
  scope: TocSourceScope,
  entries: CollectedTocEntry[],
): { documents: Map<number, DocumentData>; entries: CollectedTocEntry[] } => {
  let currentEntries = entries;
  const documents = new Map<number, DocumentData>();
  for (let documentIndex = 0; documentIndex < scope.length; documentIndex++) {
    const source = scope[documentIndex];
    if (source === undefined) continue;
    const needsAnchor = currentEntries.some(
      (e) => e.documentIndex === documentIndex && e.targetAnchorId === undefined,
    );
    if (!needsAnchor) continue;
    const anchored = attachTextAnchorsForToc(source.doc, currentEntries, documentIndex);
    currentEntries = anchored.entries;
    if (anchored.doc !== source.doc) documents.set(documentIndex, anchored.doc);
  }
  return { documents, entries: currentEntries };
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
    const includeDocumentFields = entry.documentId !== undefined || entry.documentIndex !== 0;
    generatedEntries.push({
      text: entry.text,
      level: entry.level,
      pageIndex: entry.pageIndex,
      textRange: { start: range.start, end: range.end },
      ...(entry.documentId !== undefined && { documentId: entry.documentId }),
      ...(includeDocumentFields && { documentIndex: entry.documentIndex }),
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

const upsertTocStory = (
  doc: DocumentData,
  storyId: string,
  payload: ReturnType<typeof buildTocStoryPayload>,
  nextInstances: TocInstanceData[],
): DocumentData => {
  const storyExists = (doc.stories ?? []).some((s) => s.id === storyId);
  if (storyExists) {
    return {
      ...doc,
      stories: (doc.stories ?? []).map((s) =>
        s.id === storyId
          ? { ...s, role: "toc" as const, content: payload.content, paragraphs: payload.paragraphs }
          : s,
      ),
      tocInstances: nextInstances,
    };
  }
  const createdStory: StoryData = {
    id: storyId,
    role: "toc",
    textFrameIds: [],
    content: payload.content,
    paragraphs: payload.paragraphs,
  };
  return {
    ...doc,
    stories: [...(doc.stories ?? []), createdStory],
    tocInstances: nextInstances,
  };
};

const regenerateTocInstanceWithScope = (
  doc: DocumentData,
  instance: TocInstanceData,
  tocStyle: TocStyleDefinition,
  scope: TocSourceScope,
): { doc: DocumentData; tocInstance: TocInstanceData } | null => {
  const payload = buildTocStoryPayload(scope, tocStyle);
  const tocInstance = createTocInstance(
    instance,
    payload,
    instance.storyId,
    tocStyle.createPdfBookmarks !== false,
  );
  const nextInstances = (doc.tocInstances ?? []).map((inst) =>
    inst.id === instance.id ? tocInstance : inst,
  );
  return {
    doc: upsertTocStory(doc, instance.storyId, payload, nextInstances),
    tocInstance,
  };
};

/**
 * 북 전체 문서의 TOC 인스턴스를 갱신한다.
 *
 * `includeBookDocuments === true`인 스타일은 북 전체 문서를 스코프로, 아니면 해당 문서만
 * 스코프로 재생성한다. `createTextAnchors === true`이면 앵커를 각 소스 문서에 분산 삽입한다.
 *
 * @param book - 북 매니페스트
 * @param docsById - 문서 ID → 문서 데이터 맵
 * @param enginesById - 문서 ID → 레이아웃 엔진 맵 (선택)
 * @returns 변경된 문서 ID → 새 문서 데이터 맵
 * @throws 없음
 */
export const refreshBookTocInstances = (
  book: BookData,
  docsById: ReadonlyMap<string, DocumentData>,
  enginesById?: ReadonlyMap<string, DocumentEngine>,
): Map<string, DocumentData> => {
  const working = new Map<string, DocumentData>(docsById);
  const changed = new Map<string, DocumentData>();
  const recordChange = (docId: string, doc: DocumentData): void => {
    working.set(docId, doc);
    changed.set(docId, doc);
  };

  for (const entry of book.documents) {
    const startDoc = working.get(entry.id);
    if (startDoc === undefined) continue;
    const instanceIds = (startDoc.tocInstances ?? []).map((instance) => instance.id);
    let doc = startDoc;
    let docChanged = false;
    const engine = enginesById?.get(entry.id);
    const isBookScope = book.documents.length > 0;

    for (const instanceId of instanceIds) {
      const currentDoc = doc;
      const instance = currentDoc.tocInstances?.find((i) => i.id === instanceId);
      if (instance === undefined) continue;
      const tocStyle = currentDoc.tocStyles?.find((s) => s.id === instance.tocStyleId);
      if (tocStyle === undefined) continue;

      const useBookScope = tocStyle.includeBookDocuments === true && isBookScope;
      let scope: TocSourceScope = useBookScope
        ? buildBookTocScope(book, working, enginesById)
        : toTocSourceScope(currentDoc, engine);

      let activeDoc = currentDoc;
      if (tocStyle.createTextAnchors === true) {
        const baseEntries = collectTocEntries(scope, tocStyle);
        const anchored = attachTextAnchorsForBookToc(scope, baseEntries);
        for (const [documentIndex, anchoredDoc] of anchored.documents) {
          const source = scope[documentIndex];
          if (source === undefined) continue;
          if (source.documentId === undefined || source.documentId === entry.id) {
            activeDoc = anchoredDoc;
          } else {
            recordChange(source.documentId, anchoredDoc);
          }
        }
        if (useBookScope) {
          if (activeDoc !== currentDoc) working.set(entry.id, activeDoc);
          scope = buildBookTocScope(book, working, enginesById);
        } else {
          scope = toTocSourceScope(activeDoc, engine);
        }
      }

      const res = regenerateTocInstanceWithScope(activeDoc, instance, tocStyle, scope);
      if (res === null) continue;
      doc = res.doc;
      docChanged = true;
      working.set(entry.id, doc);
    }

    if (docChanged) recordChange(entry.id, doc);
  }

  return changed;
};

/**
 * 북 스코프 TOC를 생성하거나 기존 인스턴스를 제자리 갱신한다.
 *
 * `includeBookDocuments === true`이면 북 전체 문서를 스코프로, 아니면 대상 문서만
 * 스코프로 사용한다. `createTextAnchors === true`이면 앵커를 각 소스 문서에 분산 삽입한다.
 *
 * @param book - 북 매니페스트
 * @param docsById - 문서 ID → 문서 데이터 맵
 * @param tocStyleId - TOC 스타일 ID
 * @param targetDocumentId - TOC 인스턴스를 소유할 문서 ID
 * @param targetStoryOrFrameId - 생성 스토리에 연결할 대상 스토리/프레임 ID (선택)
 * @param enginesById - 문서 ID → 레이아웃 엔진 맵 (선택)
 * @returns 변경된 문서 맵·인스턴스·생성 스토리 (스타일/문서 없으면 null). `documents`는 변경되지 않은 문서를 포함한 전체 working 맵이다 (`refreshBookTocInstances`는 변경분만 반환).
 * @throws 없음
 */
export const generateOrUpdateBookToc = (
  book: BookData,
  docsById: ReadonlyMap<string, DocumentData>,
  tocStyleId: string,
  targetDocumentId: string,
  targetStoryOrFrameId?: string,
  enginesById?: ReadonlyMap<string, DocumentEngine>,
): { documents: Map<string, DocumentData>; tocInstance: TocInstanceData; createdStory?: StoryData } | null => {
  const working = new Map<string, DocumentData>(docsById);
  const targetDoc0 = working.get(targetDocumentId);
  if (targetDoc0 === undefined) return null;
  const tocStyle = targetDoc0.tocStyles?.find((s) => s.id === tocStyleId);
  if (tocStyle === undefined) return null;

  const useBookScope = tocStyle.includeBookDocuments === true && book.documents.length > 0;
  let scope: TocSourceScope = useBookScope
    ? buildBookTocScope(book, working, enginesById)
    : toTocSourceScope(targetDoc0, enginesById?.get(targetDocumentId));

  let targetDoc = targetDoc0;
  if (tocStyle.createTextAnchors === true) {
    const baseEntries = collectTocEntries(scope, tocStyle);
    const anchored = attachTextAnchorsForBookToc(scope, baseEntries);
    for (const [documentIndex, anchoredDoc] of anchored.documents) {
      const source = scope[documentIndex];
      if (source === undefined) continue;
      if (source.documentId === undefined || source.documentId === targetDocumentId) {
        targetDoc = anchoredDoc;
      } else {
        working.set(source.documentId, anchoredDoc);
      }
    }
    working.set(targetDocumentId, targetDoc);
    scope = useBookScope
      ? buildBookTocScope(book, working, enginesById)
      : toTocSourceScope(targetDoc, enginesById?.get(targetDocumentId));
  }

  const payload = buildTocStoryPayload(scope, tocStyle);
  const existingInstance =
    tocStyle.replaceExisting !== false
      ? targetDoc.tocInstances?.find((inst) => inst.tocStyleId === tocStyleId)
      : undefined;

  if (existingInstance !== undefined) {
    const tocInstance = createTocInstance(
      existingInstance,
      payload,
      existingInstance.storyId,
      tocStyle.createPdfBookmarks !== false,
    );
    const nextInstances = (targetDoc.tocInstances ?? []).map((inst) =>
      inst.id === existingInstance.id ? tocInstance : inst,
    );
    const nextDoc = upsertTocStory(targetDoc, existingInstance.storyId, payload, nextInstances);
    working.set(targetDocumentId, nextDoc);
    return { documents: working, tocInstance };
  }

  const existingStoryIds = new Set((targetDoc.stories ?? []).map((st) => st.id));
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
  const nextDoc: DocumentData = {
    ...targetDoc,
    stories: [...(targetDoc.stories ?? []), createdStory],
    tocInstances: [...(targetDoc.tocInstances ?? []), tocInstance],
  };
  working.set(targetDocumentId, nextDoc);
  return { documents: working, tocInstance, createdStory };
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

export type TocOutlineNode = {
  title: string;
  level: number;
  pageIndex: number;
  documentId?: string;
  documentIndex?: number;
};

/** PDF 북마크 노드(스냅샷 우선, 레거시 폴백) — pdf-gen이 레벨 트리를 만들기 전 단일 소스. */
export const resolveTocOutlineNodes = (
  doc: DocumentData,
  instance: TocInstanceData,
  documentEngine?: DocumentEngine,
): TocOutlineNode[] => {
  if (!isTocPdfInteractive(doc, instance)) return [];
  if (instance.generatedEntries !== undefined) {
    return resolveEffectiveTocEntries(doc, instance).map((entry) => ({
      title: entry.text,
      level: entry.level,
      pageIndex: entry.pageIndex,
      ...(entry.documentId !== undefined && { documentId: entry.documentId }),
      ...(entry.documentIndex !== undefined && { documentIndex: entry.documentIndex }),
    }));
  }
  const style = doc.tocStyles?.find((s) => s.id === instance.tocStyleId);
  if (style === undefined) return [];
  return collectTocEntries(toTocSourceScope(doc, documentEngine), style).map((e) => ({
    title: e.text,
    level: e.level,
    pageIndex: e.pageIndex,
    ...(e.documentId !== undefined && { documentId: e.documentId }),
    ...(e.documentIndex !== 0 && { documentIndex: e.documentIndex }),
  }));
};

export type TocEntryLinkRect = {
  sourcePageIndex: number;
  rects: CrossRefLinkRect["rects"];
  targetPageIndex: number;
  /** 북 소속 항목의 대상 문서 ID. omit-when-undefined. */
  targetDocumentId?: string;
};

/** 스토리 content의 평문 — 스냅샷 `textRange`가 현재 본문을 가리키는지 검증한다. */
const plainTextOfStoryContent = (content: StoryData["content"]): string =>
  extractPlainParagraphText(typeof content === "string" ? [content] : (content ?? []));

/** 목차 스토리의 현재 표시 내용을 반영한 유효 항목(수동 편집 반영). */
export type EffectiveTocEntry = {
  text: string;
  level: number;
  pageIndex: number;
  /** 현재 스토리 평문 기준 항목 제목 구간. 해석 불가 시 생략(링크 미생성). */
  textRange?: { start: number; end: number };
  documentId?: string;
  documentIndex?: number;
};

type StoryBlockRange = { start: number; end: number; text: string };

const collectStoryBlockRanges = (content: StoryData["content"]): StoryBlockRange[] => {
  const blocks = splitInlineContentIntoBlocks(content);
  const out: StoryBlockRange[] = [];
  let cursor = 0;
  for (const block of blocks) {
    const text = extractPlainParagraphText(block);
    out.push({ start: cursor, end: cursor + text.length, text });
    cursor += text.length + 1;
  }
  return out;
};

/**
 * 항목 블록 평문에서 제목(페이지 번호 제외) 구간을 분리한다.
 *
 * TOC 스타일의 `pageNumberPosition`·`betweenEntryAndNumber`를 사용해 `after`는 마지막
 * 구분자 이후를 페이지 번호로, `before`는 첫 구분자 이전을 페이지 번호로 본다.
 */
const resolveHeadingInText = (
  text: string,
  position: TocPageNumberPosition,
  between: string,
): { text: string; start: number; end: number } | null => {
  let start = 0;
  let end = text.length;
  if (position === "after" && between.length > 0) {
    const idx = text.lastIndexOf(between);
    if (idx >= 0) end = idx;
  } else if (position === "before" && between.length > 0) {
    const idx = text.indexOf(between);
    if (idx >= 0) start = idx + between.length;
  }
  const sliced = text.slice(start, end);
  const trimmed = sliced.trim();
  if (trimmed.length === 0) return null;
  const lead = sliced.length - sliced.trimStart().length;
  return { text: trimmed, start: start + lead, end: start + lead + trimmed.length };
};

/**
 * TOC 인스턴스의 스냅샷 항목에 현재 TOC 스토리(수동 편집 포함)를 반영한 유효 항목을 산출한다.
 *
 * - 스냅샷 `textRange` 구간이 현재 평문과 일치하면(미편집·스타일만 편집) 스냅샷을 그대로 사용한다.
 * - 텍스트가 편집되어 구간이 어긋나면 현재 스토리 블록(문단) 순서로 항목을 대응시키고,
 *   TOC 스타일의 페이지 번호 위치·구분자로 제목 구간을 재산출한다(런인 모드는 항목 구분자로 분할).
 * - 해석 실패 항목은 스냅샷 텍스트를 유지하되 `textRange`를 생략해 링크를 만들지 않는다.
 *
 * @param doc - 문서 데이터
 * @param instance - TOC 인스턴스(스냅샷 포함)
 * @returns 현재 스토리 내용을 반영한 유효 항목 목록
 * @throws 없음
 */
export const resolveEffectiveTocEntries = (
  doc: DocumentData,
  instance: TocInstanceData,
): EffectiveTocEntry[] => {
  const generated = instance.generatedEntries;
  if (generated === undefined || generated.length === 0) return [];
  const snapshotEntries: EffectiveTocEntry[] = generated.map((ge) => ({
    text: ge.text,
    level: ge.level,
    pageIndex: ge.pageIndex,
    textRange: { ...ge.textRange },
    ...(ge.documentId !== undefined && { documentId: ge.documentId }),
    ...(ge.documentIndex !== undefined && { documentIndex: ge.documentIndex }),
  }));
  const story = (doc.stories ?? []).find((s) => s.id === instance.storyId);
  if (story === undefined) return snapshotEntries;
  const storyPlainText = plainTextOfStoryContent(story.content);
  const blocks = collectStoryBlockRanges(story.content);
  const tocStyle = doc.tocStyles?.find((s) => s.id === instance.tocStyleId);
  const titleBlocks =
    tocStyle !== undefined
      ? tocStyle.title.length > 0
        ? 1
        : 0
      : blocks.length > generated.length
        ? blocks.length - generated.length
        : 0;
  const mappingForLevel = (level: number): TocEntryMapping | undefined =>
    tocStyle?.entries.find((entry) => entry.level === level);

  let runInSegments: { start: number; end: number; text: string }[] | null = null;
  if (tocStyle?.runIn === true) {
    const entryBlock = blocks[titleBlocks];
    if (entryBlock !== undefined) {
      const segments: { start: number; end: number; text: string }[] = [];
      let cursor = 0;
      let valid = true;
      for (let i = 0; i < generated.length; i++) {
        if (i === generated.length - 1) {
          segments.push({
            start: entryBlock.start + cursor,
            end: entryBlock.end,
            text: entryBlock.text.slice(cursor),
          });
        } else {
          const sepIdx = entryBlock.text.indexOf(RUN_IN_ENTRY_SEPARATOR, cursor);
          if (sepIdx < 0) {
            valid = false;
            break;
          }
          segments.push({
            start: entryBlock.start + cursor,
            end: entryBlock.start + sepIdx,
            text: entryBlock.text.slice(cursor, sepIdx),
          });
          cursor = sepIdx + RUN_IN_ENTRY_SEPARATOR.length;
        }
      }
      if (valid) runInSegments = segments;
    }
  }

  return generated.map((ge, index): EffectiveTocEntry => {
    const base = snapshotEntries[index]!;
    const range = ge.textRange;
    if (storyPlainText.slice(range.start, range.end) === ge.text) return base;
    const mapping = mappingForLevel(ge.level);
    const position = mapping?.pageNumberPosition ?? "after";
    const between = mapping?.betweenEntryAndNumber ?? NORMAL_TAB_CHAR;

    if (runInSegments !== null) {
      const segment = runInSegments[index];
      if (segment !== undefined) {
        const heading = resolveHeadingInText(segment.text, position, between);
        if (heading !== null) {
          return {
            ...base,
            text: heading.text,
            textRange: { start: segment.start + heading.start, end: segment.start + heading.end },
          };
        }
      }
      const { textRange: _omitRange, ...withoutRange } = base;
      return withoutRange;
    }

    const block = blocks[titleBlocks + index];
    if (block !== undefined) {
      const heading = resolveHeadingInText(block.text, position, between);
      if (heading !== null) {
        return {
          ...base,
          text: heading.text,
          textRange: { start: block.start + heading.start, end: block.start + heading.end },
        };
      }
    }
    const { textRange: _omitRange, ...withoutRange } = base;
    return withoutRange;
  });
};

/**
 * 목차 항목 하이퍼링크 rect를 엔진 단일 소스로 산출한다(유효 항목 구간 → `collectRangeHits`).
 * 수동 편집된 TOC 스토리도 `resolveEffectiveTocEntries`가 현재 텍스트 구간을 재산출해 링크를 유지한다.
 */
export const collectTocEntryLinkRects = (
  doc: DocumentData,
  documentEngine: DocumentEngine,
): TocEntryLinkRect[] => {
  const out: TocEntryLinkRect[] = [];
  for (const inst of doc.tocInstances ?? []) {
    if (!isTocPdfInteractive(doc, inst)) continue;
    const entries = resolveEffectiveTocEntries(doc, inst);
    if (entries.length === 0) continue;
    const story = (doc.stories ?? []).find((s) => s.id === inst.storyId);
    if (story === undefined) continue;
    const storyPlainText = plainTextOfStoryContent(story.content);
    for (const entry of entries) {
      const range = entry.textRange;
      if (range === undefined) continue;
      if (range.start < 0 || range.end > storyPlainText.length || range.end <= range.start) continue;
      const hits = collectRangeHits(doc, documentEngine, story.id, undefined, range.start, range.end);
      for (const [sourcePageIndex, rects] of collectHitRectGroups(hits)) {
        out.push({
          sourcePageIndex,
          rects,
          targetPageIndex: entry.pageIndex,
          ...(entry.documentId !== undefined && { targetDocumentId: entry.documentId }),
        });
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
