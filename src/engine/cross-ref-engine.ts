/**
 * 순수 상호 참조(Cross-Reference) 평가·갱신 엔진.
 *
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/cross-ref-engine.ts
 */

import {
  DEFAULT_CROSS_REF_FORMATS,
  type BookData,
  type CrossReferenceBuildingBlock,
  type CrossReferenceData,
  type CrossReferenceFormatData,
  type DocumentData,
  type FrameData,
  type PageData,
  type ParagraphBlockStyle,
  type StoryData,
  type TextFrameData,
  type TextHighlightItem,
  type TextInlineData,
} from "../types";
import type { DocumentEngine } from "./document-engine";
import { resolveBookNumbering } from "./book-numbering";
import { FrameEngine } from "./frame-engine";
import { TextFrameEngine } from "./text-frame-engine";
import {
  buildStoryByFrameId,
  collectTextFramesInReadingOrder,
  extractPlainParagraphText,
  resolveStoryBlockPageIndex,
  splitInlineContentIntoBlocks,
  walkInlineContentWithBlockIndex,
} from "./document-walker";
import { resolvePageEffectiveNumbers, resolvePageEffectiveSections } from "./page-order";
import { resolveParagraphListMarkerTexts } from "./paragraph-list-marker";

export type ResolvedParagraphLocation = {
  pageIndex: number;
  pageNumber: string;
  sectionName: string;
  frameId?: string;
  storyId?: string;
  paragraphIndex: number;
  paraNum: string;
  paraText: string;
  styleName?: string;
  /** 북 컨텍스트의 챕터 번호 문자열 (단일 문서 기본값 '1'). omit-when-undefined. */
  chapterNumber?: string;
};

export type CrossReferenceStatus = "ok" | "outOfDate" | "unresolved" | "targetDocMissing";

export type BookCrossRefDocEntry = {
  documentId: string;
  documentIndex: number;
  doc: DocumentData;
  engine?: DocumentEngine;
  formattedPageNumbers: readonly string[];
  effectivePageNumbers: readonly number[];
  effectiveSections: readonly string[];
  formattedChapterNumber: string;
};

export type BookCrossRefContext = {
  /** 현재 평가 중인 소스 문서의 ID */
  sourceDocumentId: string;
  /** documentId → 북 문서 엔트리 맵 */
  documentsById: ReadonlyMap<string, BookCrossRefDocEntry>;
};

export type EvaluatedCrossReference = {
  status: CrossReferenceStatus;
  text: string;
  runs: TextInlineData[];
  target?: ResolvedParagraphLocation;
};

const findTextFrameInFrames = (
  frames: readonly FrameData[] | undefined,
  targetId: string,
): TextFrameData | undefined =>
  collectTextFramesInReadingOrder(frames, { includeHidden: true, includeTables: true }).find(
    (pair) => pair.textFrame.id === targetId,
  )?.textFrame;

const findPageIndexForFrameId = (pages: readonly PageData[], frameId: string): number => {
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    if (page !== undefined && findTextFrameInFrames(page.children, frameId) !== undefined) {
      return i;
    }
  }
  return -1;
};

/**
 * 문서 내 특정 문단(스토리 또는 텍스트 프레임)의 실제 배치 페이지 및 텍스트/번호를 해석한다.
 */
export const resolveParagraphLocationInDocument = (
  doc: DocumentData,
  engine?: DocumentEngine,
  frameId?: string,
  storyId?: string,
  paragraphIndex = 0,
): ResolvedParagraphLocation | undefined => {
  const pages = doc.pages ?? [];
  if (pages.length === 0) return undefined;

  let story: StoryData | undefined;
  if (storyId !== undefined) {
    story = doc.stories?.find((s) => s.id === storyId);
  } else if (frameId !== undefined) {
    story = doc.stories?.find((s) => s.textFrameIds?.includes(frameId));
  }

  let content: string | (string | TextInlineData)[] | undefined;
  let paragraphs: ParagraphBlockStyle[] | undefined;
  let candidateFrameIds: string[] = [];
  let resolvedFrameStyleName: string | undefined;

  if (story) {
    content = story.content;
    paragraphs = story.paragraphs;
    candidateFrameIds = story.textFrameIds ?? [];
    const firstFrameId = candidateFrameIds[0];
    if (firstFrameId !== undefined) {
      for (const p of pages) {
        const tf = findTextFrameInFrames(p.children, firstFrameId);
        if (tf) {
          resolvedFrameStyleName = tf.styleName;
          break;
        }
      }
    }
  } else if (frameId !== undefined) {
    for (const p of pages) {
      const tf = findTextFrameInFrames(p.children, frameId);
      if (tf) {
        content = tf.content;
        paragraphs = tf.paragraphs;
        candidateFrameIds = [frameId];
        resolvedFrameStyleName = tf.styleName;
        break;
      }
    }
  }

  if (content === undefined && candidateFrameIds.length === 0) return undefined;

  const blocks = splitInlineContentIntoBlocks(content);
  if (paragraphIndex < 0 || paragraphIndex >= blocks.length) return undefined;

  let pageIndex = resolveStoryBlockPageIndex(
    engine,
    { textFrameIds: candidateFrameIds },
    paragraphIndex,
    false,
  );
  if (pageIndex < 0) {
    for (const fid of candidateFrameIds) {
      const idx = findPageIndexForFrameId(pages, fid);
      if (idx >= 0) {
        pageIndex = idx;
        break;
      }
    }
  }
  if (pageIndex < 0) return undefined;

  const effectiveNumbers = resolvePageEffectiveNumbers(
    pages.map((p, i) => ({ id: p.id ?? `page-${i}`, ...(p.pageNumber !== undefined && { pageNumber: p.pageNumber }) })),
  );
  const effectiveSections = resolvePageEffectiveSections(
    pages.map((p, i) => ({ id: p.id ?? `page-${i}`, ...(p.sectionName !== undefined && { sectionName: p.sectionName }) })),
  );

  const markerPage = pages[pageIndex];
  const markers = resolveParagraphListMarkerTexts(blocks.length, {
    baseParagraphStyle: { ...doc.paragraphStyle, ...(markerPage?.paragraphStyle ?? {}) },
    docStyleName: doc.styleName,
    pageStyleName: markerPage?.styleName,
    frameStyleName: resolvedFrameStyleName,
    paragraphs,
    styles: doc.styles,
  });

  const pageNumber = String(effectiveNumbers[pageIndex] ?? pageIndex + 1);
  const sectionName = effectiveSections[pageIndex] ?? "";
  const paraNum = markers[paragraphIndex] ?? "";
  const targetBlock = blocks[paragraphIndex] ?? [];
  const paraText = extractPlainParagraphText(targetBlock, {
    pageNumber,
    pageCount: String(pages.length),
    sectionName,
  });
  const blockStyleName = paragraphs?.[paragraphIndex]?.styleName;

  return {
    pageIndex,
    pageNumber,
    sectionName,
    ...(frameId !== undefined && { frameId }),
    ...(story?.id !== undefined && { storyId: story.id }),
    paragraphIndex,
    paraNum,
    paraText,
    ...(blockStyleName !== undefined && { styleName: blockStyleName }),
  };
};

const findAnchorParagraphIndex = (
  content: string | (string | TextInlineData)[] | undefined,
  anchorId: string,
): number => {
  let found = -1;
  walkInlineContentWithBlockIndex(content, (item, blockIdx) => {
    if (item.textAnchorId === anchorId) {
      found = blockIdx;
      return true;
    }
    return false;
  });
  return found;
};

const findAnchorInFrames = (
  frames: readonly FrameData[] | undefined,
  anchorId: string,
): { frameId: string; paragraphIndex: number } | undefined => {
  if (!frames) return undefined;
  for (const frame of frames) {
    const ch = frame.children;
    if (!ch) continue;
    if (Array.isArray(ch)) {
      const found = findAnchorInFrames(ch, anchorId);
      if (found) return found;
    } else if (ch.type === "text-frame" && ch.id) {
      const pIdx = findAnchorParagraphIndex(ch.content, anchorId);
      if (pIdx >= 0) return { frameId: ch.id, paragraphIndex: pIdx };
    } else if (ch.type === "table" && ch.children) {
      for (const row of ch.children) {
        for (const cell of row.children ?? []) {
          const found = findAnchorInFrames(cell.children, anchorId);
          if (found) return found;
        }
      }
    }
  }
  return undefined;
};

/**
 * 문서 내 특정 텍스트 앵커(`textAnchorId`)의 문단 위치 및 실제 배치 페이지를 해석한다.
 */
export const resolveTextAnchorLocationInDocument = (
  doc: DocumentData,
  engine: DocumentEngine | undefined,
  anchorId: string,
): ResolvedParagraphLocation | undefined => {
  if (doc.stories) {
    for (const story of doc.stories) {
      const pIdx = findAnchorParagraphIndex(story.content, anchorId);
      if (pIdx >= 0) {
        return resolveParagraphLocationInDocument(doc, engine, story.textFrameIds?.[0], story.id, pIdx);
      }
    }
  }
  for (const page of doc.pages ?? []) {
    const found = findAnchorInFrames(page.children, anchorId);
    if (found) {
      return resolveParagraphLocationInDocument(doc, engine, found.frameId, undefined, found.paragraphIndex);
    }
  }
  return undefined;
};

const resolveFormatById = (doc: DocumentData, formatId: string): CrossReferenceFormatData | undefined =>
  doc.crossReferenceFormats?.find((f) => f.id === formatId) ??
  DEFAULT_CROSS_REF_FORMATS.find((f) => f.id === formatId);

const evaluateBuildingBlock = (
  block: CrossReferenceBuildingBlock,
  targetLoc: ResolvedParagraphLocation,
  fallbackCharStyle?: string,
): TextInlineData => {
  const charStyle = block.characterStyleName ?? fallbackCharStyle;
  let content = "";
  switch (block.type) {
    case "text":
      content = block.value;
      break;
    case "paraNum":
      content = targetLoc.paraNum;
      break;
    case "paraText":
      content = targetLoc.paraText;
      break;
    case "fullPara":
      content =
        targetLoc.paraNum.length > 0 && targetLoc.paraText.length > 0
          ? `${targetLoc.paraNum} ${targetLoc.paraText}`
          : `${targetLoc.paraNum}${targetLoc.paraText}`;
      break;
    case "partialPara": {
      const idx = targetLoc.paraText.indexOf(block.delimiter);
      if (idx < 0) {
        content = targetLoc.paraText;
      } else {
        const end = block.includeDelimiter ? idx + block.delimiter.length : idx;
        content = targetLoc.paraText.slice(0, end);
      }
      break;
    }
    case "pageNum":
      content = targetLoc.pageNumber;
      break;
    case "sectionName":
      content = targetLoc.sectionName;
      break;
    case "chapterNum":
      content = targetLoc.chapterNumber ?? "1";
      break;
  }
  return {
    content,
    ...(charStyle !== undefined && { characterStyleName: charStyle }),
  };
};

const resolveLocationInDocument = (
  doc: DocumentData,
  xref: CrossReferenceData,
  engine?: DocumentEngine,
): ResolvedParagraphLocation | undefined =>
  xref.destinationType === "textAnchor"
    ? xref.targetAnchorId !== undefined
      ? resolveTextAnchorLocationInDocument(doc, engine, xref.targetAnchorId)
      : undefined
    : resolveParagraphLocationInDocument(
        doc,
        engine,
        xref.targetFrameId,
        xref.targetStoryId,
        xref.targetParagraphIndex ?? 0,
      );

const applyBookNumberingToLocation = (
  loc: ResolvedParagraphLocation,
  entry: BookCrossRefDocEntry,
): ResolvedParagraphLocation => ({
  ...loc,
  pageNumber: entry.formattedPageNumbers[loc.pageIndex] ?? loc.pageNumber,
  sectionName: entry.effectiveSections[loc.pageIndex] ?? loc.sectionName,
  chapterNumber: entry.formattedChapterNumber,
});

/**
 * 상호 참조(`CrossReferenceData`)를 평가해 상태(`ok` / `outOfDate` / `unresolved` /
 * `targetDocMissing`)와 생성된 인라인 런을 반환한다.
 *
 * `bookContext`를 전달하면 타 문서 참조(`targetDocumentId`)를 대상 문서 엔트리에서
 * 해석하고, 동일 문서 참조도 북 번호 결과(`formattedPageNumbers`·`formattedChapterNumber`)를
 * 사용한다. 미전달 시 기존 단일 문서 경로와 100% 동일하다.
 *
 * @param doc - 소스 문서
 * @param xref - 평가할 상호 참조
 * @param engine - 소스 문서 엔진 (선택)
 * @param bookContext - 북 상호 참조 컨텍스트 (선택)
 * @returns 평가 상태·텍스트·런·대상 위치
 * @throws 없음
 */
export const evaluateCrossReference = (
  doc: DocumentData,
  xref: CrossReferenceData,
  engine?: DocumentEngine,
  bookContext?: BookCrossRefContext,
): EvaluatedCrossReference => {
  const format = resolveFormatById(doc, xref.formatId);
  if (!format) {
    return { status: "unresolved", text: xref.lastResolvedText, runs: [] };
  }

  const targetDocId = xref.targetDocumentId;
  const isExternal =
    targetDocId !== undefined && targetDocId !== bookContext?.sourceDocumentId;

  let targetLoc: ResolvedParagraphLocation | undefined;
  if (isExternal && targetDocId !== undefined) {
    const targetEntry = bookContext?.documentsById.get(targetDocId);
    if (targetEntry === undefined) {
      return { status: "targetDocMissing", text: xref.lastResolvedText, runs: [] };
    }
    const baseLoc = resolveLocationInDocument(targetEntry.doc, xref, targetEntry.engine);
    if (!baseLoc) {
      return { status: "unresolved", text: xref.lastResolvedText, runs: [] };
    }
    targetLoc = applyBookNumberingToLocation(baseLoc, targetEntry);
  } else {
    targetLoc = resolveLocationInDocument(doc, xref, engine);
    if (!targetLoc) {
      return { status: "unresolved", text: xref.lastResolvedText, runs: [] };
    }
    const sourceEntry = bookContext?.documentsById.get(bookContext.sourceDocumentId);
    if (sourceEntry !== undefined) {
      targetLoc = applyBookNumberingToLocation(targetLoc, sourceEntry);
    }
  }

  const runs = format.buildingBlocks
    .map((b) => evaluateBuildingBlock(b, targetLoc, xref.characterStyleName))
    .filter((r) => r.content.length > 0);
  const text = runs.map((r) => r.content).join("");

  const isUpToDate =
    text === xref.lastResolvedText &&
    (xref.lastResolvedPage === undefined || xref.lastResolvedPage === targetLoc.pageNumber);

  return {
    status: isUpToDate ? "ok" : "outOfDate",
    text,
    runs,
    target: targetLoc,
  };
};

const updateCrossRefTokensInContent = (
  content: string | (string | TextInlineData)[] | undefined,
  resolvedById: ReadonlyMap<string, EvaluatedCrossReference>,
): { changed: false } | { changed: true; content: (string | TextInlineData)[] } => {
  if (!Array.isArray(content)) return { changed: false };
  let changed = false;
  const next: (string | TextInlineData)[] = [];
  let i = 0;

  while (i < content.length) {
    const item = content[i];
    if (item === undefined) break;
    if (typeof item === "string" || item.crossReferenceId === undefined) {
      next.push(item);
      i++;
      continue;
    }

    const xrefId = item.crossReferenceId;
    let j = i + 1;
    while (j < content.length) {
      const follow = content[j];
      if (follow !== undefined && typeof follow !== "string" && follow.crossReferenceId === xrefId) {
        j++;
      } else {
        break;
      }
    }

    const ev = resolvedById.get(xrefId);
    if (!ev || ev.status === "unresolved") {
      next.push(...content.slice(i, j));
      i = j;
      continue;
    }

    const expectedRuns: TextInlineData[] =
      ev.runs.length > 0
        ? ev.runs.map((r) => ({ ...r, crossReferenceId: xrefId }))
        : [{ content: ev.text, crossReferenceId: xrefId, ...(item.characterStyleName !== undefined && { characterStyleName: item.characterStyleName }) }];

    const sliceLen = j - i;
    const sameLength = sliceLen === expectedRuns.length;
    const exactMatch =
      sameLength &&
      expectedRuns.every((er, idx) => {
        const cur = content[i + idx];
        return (
          typeof cur !== "string" &&
          cur?.content === er.content &&
          cur?.characterStyleName === er.characterStyleName
        );
      });

    if (exactMatch) {
      next.push(...content.slice(i, j));
    } else {
      changed = true;
      for (const er of expectedRuns) next.push(er);
    }
    i = j;
  }

  return changed ? { changed: true, content: next } : { changed: false };
};

type ContentMapper = (
  content: string | (string | TextInlineData)[] | undefined,
) => { changed: false } | { changed: true; content: (string | TextInlineData)[] };

const mapFramesContent = (
  frames: readonly FrameData[] | undefined,
  mapContent: ContentMapper,
): { changed: false } | { changed: true; frames: FrameData[] } => {
  if (!frames) return { changed: false };
  let changed = false;
  const nextFrames = frames.map((frame) => {
    const ch = frame.children;
    if (!ch) return frame;
    if (Array.isArray(ch)) {
      const sub = mapFramesContent(ch, mapContent);
      if (!sub.changed) return frame;
      changed = true;
      return { ...frame, children: sub.frames };
    }
    if (ch.type === "text-frame") {
      const res = mapContent(ch.content);
      if (!res.changed) return frame;
      changed = true;
      return { ...frame, children: { ...ch, content: res.content } };
    }
    if (ch.type === "table" && ch.children) {
      let tableChanged = false;
      const nextRows = ch.children.map((row) => {
        if (!row.children) return row;
        let rowChanged = false;
        const nextCells = row.children.map((cell) => {
          const sub = mapFramesContent(cell.children, mapContent);
          if (!sub.changed) return cell;
          rowChanged = true;
          return { ...cell, children: sub.frames };
        });
        if (!rowChanged) return row;
        tableChanged = true;
        return { ...row, children: nextCells };
      });
      if (!tableChanged) return frame;
      changed = true;
      return { ...frame, children: { ...ch, children: nextRows } };
    }
    return frame;
  });
  return changed ? { changed: true, frames: nextFrames } : { changed: false };
};

const mapDocumentContents = (
  doc: DocumentData,
  mapContent: ContentMapper,
): {
  changed: boolean;
  pages?: DocumentData["pages"];
  stories?: DocumentData["stories"];
  footnotes?: DocumentData["footnotes"];
  endnotes?: DocumentData["endnotes"];
  tableStories?: DocumentData["tableStories"];
} => {
  let changed = false;

  const pages = doc.pages?.map((page) => {
    const res = mapFramesContent(page.children, mapContent);
    if (!res.changed) return page;
    changed = true;
    return { ...page, children: res.frames };
  });

  const stories = doc.stories?.map((story) => {
    const res = mapContent(story.content);
    if (!res.changed) return story;
    changed = true;
    return { ...story, content: res.content };
  });

  const footnotes = doc.footnotes?.map((fn) => {
    const res = mapContent(fn.content);
    if (!res.changed) return fn;
    changed = true;
    return { ...fn, content: res.content };
  });

  const endnotes = doc.endnotes?.map((en) => {
    const res = mapContent(en.content);
    if (!res.changed) return en;
    changed = true;
    return { ...en, content: res.content };
  });

  const tableStories = doc.tableStories?.map((ts) => {
    const tbl = ts.table;
    if (!tbl || !tbl.children) return ts;
    let tableChanged = false;
    const nextRows = tbl.children.map((row) => {
      let rowChanged = false;
      const nextCells = row.children.map((cell) => {
        const sub = mapFramesContent(cell.children, mapContent);
        if (!sub.changed) return cell;
        rowChanged = true;
        return { ...cell, children: sub.frames };
      });
      if (!rowChanged) return row;
      tableChanged = true;
      return { ...row, children: nextCells };
    });
    if (!tableChanged) return ts;
    changed = true;
    return { ...ts, table: { ...tbl, children: nextRows } };
  });

  return {
    changed,
    ...(pages !== undefined && { pages }),
    ...(stories !== undefined && { stories }),
    ...(footnotes !== undefined && { footnotes }),
    ...(endnotes !== undefined && { endnotes }),
    ...(tableStories !== undefined && { tableStories }),
  };
};

/**
 * 문서 내 모든 상호 참조를 재평가하고 본문의 `{ crossReferenceId }` 런 및
 * `lastResolvedText`/`lastResolvedPage`를 갱신한 새 `DocumentData`를 반환한다.
 */
export const updateAllCrossReferences = (
  doc: DocumentData,
  engine?: DocumentEngine,
  bookContext?: BookCrossRefContext,
): DocumentData => {
  if (!doc.crossReferences || doc.crossReferences.length === 0) return doc;

  const resolvedById = new Map<string, EvaluatedCrossReference>();
  let anyRefMetaChanged = false;

  const nextRefs: CrossReferenceData[] = doc.crossReferences.map((xref) => {
    const ev = evaluateCrossReference(doc, xref, engine, bookContext);
    resolvedById.set(xref.id, ev);
    if (ev.status === "unresolved" || !ev.target) return xref;
    if (
      xref.lastResolvedText === ev.text &&
      xref.lastResolvedPage === ev.target.pageNumber
    ) {
      return xref;
    }
    anyRefMetaChanged = true;
    return {
      ...xref,
      lastResolvedText: ev.text,
      lastResolvedPage: ev.target.pageNumber,
    };
  });

  const mapped = mapDocumentContents(doc, (content) => updateCrossRefTokensInContent(content, resolvedById));

  if (!anyRefMetaChanged && !mapped.changed) return doc;

  return {
    ...doc,
    crossReferences: nextRefs,
    ...(mapped.pages !== undefined && { pages: mapped.pages }),
    ...(mapped.stories !== undefined && { stories: mapped.stories }),
    ...(mapped.footnotes !== undefined && { footnotes: mapped.footnotes }),
    ...(mapped.endnotes !== undefined && { endnotes: mapped.endnotes }),
    ...(mapped.tableStories !== undefined && { tableStories: mapped.tableStories }),
  };
};

const stripCrossRefTokensInContent = (
  content: string | (string | TextInlineData)[] | undefined,
  xrefId: string,
): { changed: false } | { changed: true; content: (string | TextInlineData)[] } => {
  if (!Array.isArray(content)) return { changed: false };
  let changed = false;
  const next: (string | TextInlineData)[] = [];
  for (const item of content) {
    if (typeof item === "string" || item.crossReferenceId !== xrefId) {
      next.push(item);
      continue;
    }
    changed = true;
    const { crossReferenceId: _omit, ...rest } = item;
    if (rest.characterStyleName === undefined && rest.textInlineStyle === undefined) {
      next.push(rest.content);
    } else {
      next.push(rest);
    }
  }
  if (!changed) return { changed: false };
  const merged: (string | TextInlineData)[] = [];
  for (const item of next) {
    const prev = merged[merged.length - 1];
    if (prev !== undefined && typeof prev === "string" && typeof item === "string") {
      merged[merged.length - 1] = prev + item;
    } else {
      merged.push(item);
    }
  }
  return { changed: true, content: merged };
};

/**
 * 상호 참조를 일반 텍스트로 변환한다 (Convert to Text).
 *
 * 본문/스토리/각주/미주/표 스토리의 모든 `TextInlineData` 중
 * `crossReferenceId === xrefId`인 런에서 `crossReferenceId` 필드만 제거하고
 * 해석된 텍스트·문자 스타일·인라인 스타일을 보존한다. 다른 필드가 없는 순수
 * 문자열 런은 일반 문자열로 단순화한다. `doc.crossReferences`에서 해당 항목을
 * 제거하며, 남은 항목이 없으면 키를 생략한다(omit-when-empty).
 *
 * @param doc - 변환할 문서 (변경하지 않음)
 * @param xrefId - 일반 텍스트로 변환할 상호 참조 ID
 * @returns 변환 반영 여부와 새 문서
 * @throws 없음
 */
export const convertCrossReferenceToTextInDocument = (
  doc: DocumentData,
  xrefId: string,
): { changed: false } | { changed: true; doc: DocumentData } => {
  const mapped = mapDocumentContents(doc, (content) => stripCrossRefTokensInContent(content, xrefId));

  const nextRefs = doc.crossReferences?.filter((x) => x.id !== xrefId);
  const registryChanged =
    doc.crossReferences !== undefined &&
    nextRefs !== undefined &&
    nextRefs.length !== doc.crossReferences.length;

  if (!mapped.changed && !registryChanged) return { changed: false };

  const next: DocumentData = {
    ...doc,
    ...(mapped.pages !== undefined && { pages: mapped.pages }),
    ...(mapped.stories !== undefined && { stories: mapped.stories }),
    ...(mapped.footnotes !== undefined && { footnotes: mapped.footnotes }),
    ...(mapped.endnotes !== undefined && { endnotes: mapped.endnotes }),
    ...(mapped.tableStories !== undefined && { tableStories: mapped.tableStories }),
  };
  if (nextRefs !== undefined) {
    if (nextRefs.length > 0) next.crossReferences = nextRefs;
    else delete next.crossReferences;
  }
  return { changed: true, doc: next };
};

export type CrossRefParagraphTarget = {
  key: string;
  label: string;
  pageNumber: string;
  paraNum: string;
  paraText: string;
  storyId?: string;
  frameId?: string;
  paragraphIndex: number;
};

/**
 * 문서 내 상호 참조 가능한 모든 본문 문단 목록을 읽기 순서대로 수집한다.
 * `toc`, `index`, `endnote` 역할 스토리는 제외하며 표 셀과 스레드 스토리, 유효 페이지 번호를 모두 반영한다.
 */
export const collectCrossReferenceParagraphTargets = (
  doc: DocumentData,
  engine?: DocumentEngine,
): CrossRefParagraphTarget[] => {
  const pages = doc.pages ?? [];
  const effectiveNumbers = resolvePageEffectiveNumbers(
    pages.map((p, i) => ({ id: p.id ?? `page-${i}`, ...(p.pageNumber !== undefined && { pageNumber: p.pageNumber }) })),
  );
  const effectiveSections = resolvePageEffectiveSections(
    pages.map((p, i) => ({ id: p.id ?? `page-${i}`, ...(p.sectionName !== undefined && { sectionName: p.sectionName }) })),
  );

  const storyByFrameId = buildStoryByFrameId(doc, ["toc", "index", "endnote"]);

  const visitedStories = new Set<string>();
  const targets: CrossRefParagraphTarget[] = [];

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const page = pages[pIdx];
    if (page === undefined) continue;
    const pairs = collectTextFramesInReadingOrder(page.children, { includeHidden: true, includeTables: true });
    for (const { textFrame } of pairs) {
      const story = textFrame.id ? storyByFrameId.get(textFrame.id) : undefined;
      if (story) {
        const sKey = story.id ?? (story.textFrameIds ?? []).join("|");
        if (visitedStories.has(sKey)) continue;
        visitedStories.add(sKey);

        const blocks = splitInlineContentIntoBlocks(story.content);
        const markers = resolveParagraphListMarkerTexts(blocks.length, {
          baseParagraphStyle: { ...doc.paragraphStyle, ...(page.paragraphStyle ?? {}) },
          docStyleName: doc.styleName,
          pageStyleName: page.styleName,
          frameStyleName: textFrame.styleName,
          paragraphs: story.paragraphs,
          styles: doc.styles,
        });
        for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
          const block = blocks[bIdx];
          if (block === undefined) continue;
          const blockPage = resolveStoryBlockPageIndex(engine, story, bIdx, false);
          const actualPageIdx = blockPage >= 0 ? blockPage : pIdx;
          const pageNumber = String(effectiveNumbers[actualPageIdx] ?? actualPageIdx + 1);
          const sectionName = effectiveSections[actualPageIdx] ?? "";
          const plain = extractPlainParagraphText(block, {
            pageNumber,
            pageCount: String(pages.length),
            sectionName,
          }).trim();
          if (plain.length === 0) continue;
          const paraNum = markers[bIdx] ?? "";
          const prefix = paraNum.length > 0 ? `${paraNum} ` : "";
          targets.push({
            key: `story:${story.id ?? sKey}:${bIdx}`,
            label: `${pageNumber}p · ${prefix}${plain.slice(0, 40)}`,
            pageNumber,
            paraNum,
            paraText: plain,
            ...(story.id !== undefined && { storyId: story.id }),
            ...(textFrame.id !== undefined && { frameId: textFrame.id }),
            paragraphIndex: bIdx,
          });
        }
        continue;
      }

      const blocks = splitInlineContentIntoBlocks(textFrame.content);
      const markers = resolveParagraphListMarkerTexts(blocks.length, {
        baseParagraphStyle: { ...doc.paragraphStyle, ...(page.paragraphStyle ?? {}) },
        docStyleName: doc.styleName,
        pageStyleName: page.styleName,
        frameStyleName: textFrame.styleName,
        paragraphs: textFrame.paragraphs,
        styles: doc.styles,
      });
      const pageNumber = String(effectiveNumbers[pIdx] ?? pIdx + 1);
      const sectionName = effectiveSections[pIdx] ?? "";
      for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
        const block = blocks[bIdx];
        if (block === undefined) continue;
        const plain = extractPlainParagraphText(block, {
          pageNumber,
          pageCount: String(pages.length),
          sectionName,
        }).trim();
        if (plain.length === 0) continue;
        const paraNum = markers[bIdx] ?? "";
        const prefix = paraNum.length > 0 ? `${paraNum} ` : "";
        targets.push({
          key: `frame:${textFrame.id ?? `${pIdx}-${bIdx}`}:${bIdx}`,
          label: `${pageNumber}p · ${prefix}${plain.slice(0, 40)}`,
          pageNumber,
          paraNum,
          paraText: plain,
          ...(textFrame.id !== undefined && { frameId: textFrame.id }),
          paragraphIndex: bIdx,
        });
      }
    }
  }

  return targets;
};

export type CrossRefLinkRect = {
  sourcePageIndex: number;
  rects: { absLeft: number; absTop: number; absWidth: number; absHeight: number }[];
  targetPageIndex: number;
  /** 타 문서 대상 참조 시 대상 문서 ID. omit-when-undefined. */
  targetDocumentId?: string;
};

export type CrossReferenceHighlightToken =
  | { type: "reference"; id: string }
  | { type: "anchor"; id: string };

const tokenRangeInContent = (
  content: string | (string | TextInlineData)[] | undefined,
  token: CrossReferenceHighlightToken,
): { start: number; end: number } | null => {
  if (!Array.isArray(content)) return null;
  let start = -1;
  let end = -1;
  let offset = 0;
  for (const item of content) {
    const len = typeof item === "string" ? item.length : item.content.length;
    const matches =
      typeof item !== "string" &&
      (token.type === "reference"
        ? item.crossReferenceId === token.id
        : item.textAnchorId === token.id);
    if (matches) {
      if (start < 0) start = offset;
      end = offset + len;
    }
    offset += len;
  }
  if (start < 0) return null;
  return { start, end };
};

/** 토큰 히트 — 프레임 로컬 오프셋과 소유 텍스트 프레임 엔진. (목차·상호 참조 링크 rect 공용) */
export type TokenRangeHit = {
  fe: TextFrameEngine;
  localStart: number;
  localEnd: number;
  pageIndex: number;
};

/** 페이지 인덱스 + id로 텍스트 프레임 엔진을 해석한다 (프레임 엔진이면 contentElement 우회). */
const resolveTextFrameEngineAtPage = (
  engine: DocumentEngine,
  pageIdx: number,
  frameId: string,
): TextFrameEngine | undefined => {
  const found = engine.pageEngines[pageIdx]?.findEngineById(frameId);
  const fe = found instanceof FrameEngine ? found.contentElement : found;
  return fe instanceof TextFrameEngine ? fe : undefined;
};

/** 명시적 스토리/프레임 절대 범위 [start, end)를 소유 텍스트 프레임의 로컬 히트로 매핑한다. (목차·상호 참조 링크 rect 공용) */
export const collectRangeHits = (
  doc: DocumentData,
  engine: DocumentEngine,
  storyId: string | undefined,
  frameId: string | undefined,
  start: number,
  end: number,
): TokenRangeHit[] => {
  const hits: TokenRangeHit[] = [];
  const pageEngines = engine.pageEngines;

  if (storyId !== undefined) {
    const story = (doc.stories ?? []).find((s) => s.id === storyId);
    for (const fid of story?.textFrameIds ?? []) {
      let pageIdx = -1;
      let fe: TextFrameEngine | undefined;
      for (let p = 0; p < pageEngines.length; p++) {
        const candidate = resolveTextFrameEngineAtPage(engine, p, fid);
        if (candidate) {
          pageIdx = p;
          fe = candidate;
          break;
        }
      }
      if (!fe || pageIdx < 0) continue;
      const from = fe.contentFrom;
      const tail = fe.overflowContentFrom;
      const to = tail === undefined || tail < 0 ? Number.POSITIVE_INFINITY : tail;
      const localStart = Math.max(start, from);
      const localEnd = Math.min(end, to);
      if (localStart >= localEnd) continue;
      hits.push({ fe, localStart: localStart - from, localEnd: localEnd - from, pageIndex: pageIdx });
    }
    return hits;
  }

  if (frameId !== undefined) {
    for (let p = 0; p < pageEngines.length; p++) {
      const fe = resolveTextFrameEngineAtPage(engine, p, frameId);
      if (fe) {
        const from = fe.contentFrom;
        const tail = fe.overflowContentFrom;
        const to = tail === undefined || tail < 0 ? Number.POSITIVE_INFINITY : tail;
        const localStart = Math.max(start, from);
        const localEnd = Math.min(end, to);
        if (localStart < localEnd) {
          hits.push({
            fe,
            localStart: localStart - from,
            localEnd: localEnd - from,
            pageIndex: p,
          });
        }
        break;
      }
    }
  }

  return hits;
};

const collectTokenRangeHits = (
  doc: DocumentData,
  engine: DocumentEngine,
  token: CrossReferenceHighlightToken,
): TokenRangeHit[] => {
  const hits: TokenRangeHit[] = [];
  const storyByFrameId = buildStoryByFrameId(doc);

  for (let pageIdx = 0; pageIdx < (doc.pages ?? []).length; pageIdx++) {
    const page = doc.pages?.[pageIdx];
    if (!page?.children) continue;
    for (const { frame, textFrame } of collectTextFramesInReadingOrder(page.children, {
      includeHidden: false,
      includeTables: true,
    })) {
      if (textFrame.id !== undefined && storyByFrameId.has(textFrame.id)) continue;
      const lookupId = frame.id ?? textFrame.id;
      if (lookupId === undefined) continue;
      const range = tokenRangeInContent(textFrame.content, token);
      if (range === null) continue;
      const fe = resolveTextFrameEngineAtPage(engine, pageIdx, lookupId);
      if (fe) hits.push({ fe, localStart: range.start, localEnd: range.end, pageIndex: pageIdx });
    }
  }

  for (const story of doc.stories ?? []) {
    const range = tokenRangeInContent(story.content, token);
    if (range === null) continue;
    hits.push(...collectRangeHits(doc, engine, story.id, undefined, range.start, range.end));
  }

  return hits;
};

/** 프레임 로컬 히트를 페이지별 절대 rect 그룹으로 모은다 (목차·상호 참조 링크 rect 공용). */
export const collectHitRectGroups = (
  hits: readonly TokenRangeHit[],
): Map<number, CrossRefLinkRect["rects"]> => {
  const rectsByPage = new Map<number, CrossRefLinkRect["rects"]>();
  for (const hit of hits) {
    const hitRects = hit.fe.getSelectionRects(hit.localStart, hit.localEnd).map((r) => ({
      absLeft: r.left,
      absTop: r.top,
      absWidth: r.width,
      absHeight: r.height,
    }));
    if (hitRects.length === 0) continue;
    const existing = rectsByPage.get(hit.pageIndex);
    if (existing === undefined) rectsByPage.set(hit.pageIndex, hitRects);
    else existing.push(...hitRects);
  }
  return rectsByPage;
};

/**
 * 상호 참조 런의 실제 배치 rect(토큰 구간)와 대상 페이지를 엔진 단일 소스로 산출한다.
 * pdf-gen의 /GoTo 링크 어노테이션이 이 산출을 소비한다 (프레임 전체 rect 근사 제거).
 *
 * 소스 토큰은 비스레드 텍스트 프레임(프레임 로컬 `content`)과 스레드 스토리
 * (`StoryData.content`, 프레임이 표시 범위만 소유) 양쪽에 존재할 수 있으므로
 * 두 경로를 모두 스캔한다. 스레드 스토리는 스토리 절대 오프셋을 프레임 창문
 * (`contentFrom`..`overflowContentFrom`)으로 매핑해 `getSelectionRects`의
 * 프레임 로컬 오프셋으로 변환한다.
 */
export const collectCrossReferenceLinkRects = (
  doc: DocumentData,
  engine: DocumentEngine,
  bookContext?: BookCrossRefContext,
): CrossRefLinkRect[] => {
  const xrefs = doc.crossReferences;
  if (!xrefs || xrefs.length === 0) return [];
  const out: CrossRefLinkRect[] = [];
  for (const xref of xrefs) {
    const ev = evaluateCrossReference(doc, xref, engine, bookContext);
    if (ev.status === "unresolved" || ev.status === "targetDocMissing" || !ev.target) continue;
    const hits = collectTokenRangeHits(doc, engine, { type: "reference", id: xref.id });
    if (hits.length === 0) continue;
    for (const [sourcePageIndex, rects] of collectHitRectGroups(hits)) {
      out.push({
        sourcePageIndex,
        rects,
        targetPageIndex: ev.target.pageIndex,
        ...(xref.targetDocumentId !== undefined && { targetDocumentId: xref.targetDocumentId }),
      });
    }
  }
  return out;
};

const buildBookCrossRefEntries = (
  book: BookData,
  docsById: ReadonlyMap<string, DocumentData>,
  enginesById?: ReadonlyMap<string, DocumentEngine>,
): Map<string, BookCrossRefDocEntry> => {
  const numbering = resolveBookNumbering(book, docsById);
  const entries = new Map<string, BookCrossRefDocEntry>();
  for (let i = 0; i < book.documents.length; i++) {
    const entry = book.documents[i];
    if (entry === undefined) continue;
    const doc = docsById.get(entry.id);
    const num = numbering.documents[i];
    if (doc === undefined || num === undefined) continue;
    const engine = enginesById?.get(entry.id);
    entries.set(entry.id, {
      documentId: entry.id,
      documentIndex: i,
      doc,
      ...(engine !== undefined && { engine }),
      formattedPageNumbers: num.formattedPageNumbers,
      effectivePageNumbers: num.effectivePageNumbers,
      effectiveSections: num.effectiveSections,
      formattedChapterNumber: num.formattedChapterNumber,
    });
  }
  return entries;
};

/**
 * 북 전체 문서의 상호 참조를 문서 간 컨텍스트로 재평가·갱신한다.
 *
 * @param book - 북 매니페스트
 * @param docsById - 문서 ID → 문서 데이터 맵
 * @param enginesById - 문서 ID → 레이아웃 엔진 맵 (선택)
 * @returns 변경된 문서 ID → 새 문서 데이터 맵 (변경분만 포함)
 * @throws 없음
 */
export const refreshBookCrossReferences = (
  book: BookData,
  docsById: ReadonlyMap<string, DocumentData>,
  enginesById?: ReadonlyMap<string, DocumentEngine>,
): Map<string, DocumentData> => {
  const working = new Map<string, DocumentData>(docsById);
  const changed = new Map<string, DocumentData>();
  // Numbering and page counts do not change during cross-reference text refresh; compute once (O(N)).
  const entries = buildBookCrossRefEntries(book, working, enginesById);
  for (const entry of book.documents) {
    const doc = working.get(entry.id);
    if (doc === undefined) continue;
    if (!doc.crossReferences || doc.crossReferences.length === 0) continue;
    const bookContext: BookCrossRefContext = {
      sourceDocumentId: entry.id,
      documentsById: entries,
    };
    const next = updateAllCrossReferences(doc, enginesById?.get(entry.id), bookContext);
    if (next !== doc) {
      working.set(entry.id, next);
      changed.set(entry.id, next);
      const prevEntry = entries.get(entry.id);
      if (prevEntry !== undefined) {
        entries.set(entry.id, { ...prevEntry, doc: next });
      }
    }
  }
  return changed;
};

/** 평문 오프셋이 속한 문단 블록의 `[start, end)` 범위를 해석한다 (블록 구분자는 `\n`). */
const findBlockRangeAtOffset = (
  content: string | (string | TextInlineData)[] | undefined,
  offset: number,
): { start: number; end: number } | null => {
  if (content === undefined) return null;
  const items = typeof content === "string" ? [content] : content;
  let blockStart = 0;
  let cur = 0;
  for (const item of items) {
    const str = typeof item === "string" ? item : item.content;
    for (let i = 0; i < str.length; i++) {
      if (str[i] === "\n") {
        const blockEnd = cur + i;
        if (offset >= blockStart && offset < blockEnd) {
          return { start: blockStart, end: blockEnd };
        }
        blockStart = blockEnd + 1;
      }
    }
    cur += str.length;
  }
  if (offset >= blockStart && offset < cur) {
    return { start: blockStart, end: cur };
  }
  return null;
};

const MIN_EMPTY_ANCHOR_WIDTH_MM = 0.5;

/** 프레임 로컬 히트를 `TextHighlightItem`으로 변환한다 (배치되지 않은 범위는 제외). */
const buildHighlightItemsFromHits = (
  hits: readonly TokenRangeHit[],
  ensureVisibleMinWidth = false,
): TextHighlightItem[] => {
  const items: TextHighlightItem[] = [];
  for (const hit of hits) {
    const frameId = hit.fe.id;
    if (frameId === undefined) continue;
    let rects = hit.fe.getSelectionRects(hit.localStart, hit.localEnd);
    if (rects.length === 0) continue;
    if (ensureVisibleMinWidth && rects.every((r) => r.width < MIN_EMPTY_ANCHOR_WIDTH_MM)) {
      rects = rects.map((r) => ({
        ...r,
        width: MIN_EMPTY_ANCHOR_WIDTH_MM,
        right: r.left + MIN_EMPTY_ANCHOR_WIDTH_MM,
      }));
    }
    items.push({
      frameId,
      kind: "cross-ref",
      rects,
      ...(hit.fe.absTransform !== undefined && { absTransform: hit.fe.absTransform }),
    });
  }
  return items;
};

/** 텍스트 앵커가 속한 문단 전체를 하이라이트 아이템으로 산출한다. */
const collectAnchorParagraphItems = (
  doc: DocumentData,
  engine: DocumentEngine,
  anchorId: string,
): TextHighlightItem[] => {
  const loc = findTextAnchorLocation(doc, anchorId, { includeHidden: false });
  if (loc === undefined) return [];

  let content: string | (string | TextInlineData)[] | undefined;
  if (loc.storyId !== undefined) {
    content = (doc.stories ?? []).find((s) => s.id === loc.storyId)?.content;
  } else if (loc.frameId !== undefined) {
    const targetFrameId = loc.frameId;
    content = findStandaloneTextFrameMatch(
      doc,
      ({ frame, textFrame }) =>
        (textFrame.id === targetFrameId || frame.id === targetFrameId) ? textFrame.content : undefined,
      false,
    );
  }

  const range = findBlockRangeAtOffset(content, loc.storyOffset);
  if (range === null) return [];

  return buildHighlightItemsFromHits(
    collectRangeHits(doc, engine, loc.storyId, loc.frameId, range.start, range.end),
    true,
  );
};

/**
 * 상호 참조 패널 hover 하이라이트용 rect를 엔진 단일 소스로 산출한다.
 *
 * 참조(`crossReferenceId`)는 토큰 구간을, 텍스트 앵커(`textAnchorId`)는 앵커가 속한
 * 문단 블록 전체를 `TextHighlightItem`으로 반환한다. 회전 컨텍스트는 `absTransform`으로
 * 보존한다(페이지 오버레이가 코너 변환). 배치되지 않은(오버셋 등) 범위는 제외한다.
 */
export const collectCrossReferenceHighlightItems = (
  doc: DocumentData,
  engine: DocumentEngine,
  token: CrossReferenceHighlightToken,
): TextHighlightItem[] => {
  if (token.type === "anchor") {
    return collectAnchorParagraphItems(doc, engine, token.id);
  }
  return buildHighlightItemsFromHits(collectTokenRangeHits(doc, engine, token));
};

/** 문단 인덱스가 가리키는 블록의 시작 평문 오프셋 (스토리/프레임 로컬). */
const findParagraphStartOffsetInContent = (
  content: string | (string | TextInlineData)[] | undefined,
  paragraphIndex: number,
): number | undefined => {
  if (content === undefined) return undefined;
  if (paragraphIndex <= 0) return 0;
  const items = typeof content === "string" ? [content] : content;
  let offset = 0;
  let block = 0;
  for (const item of items) {
    const str = typeof item === "string" ? item : item.content;
    for (let i = 0; i < str.length; i++) {
      if (str[i] === "\n") {
        block++;
        if (block === paragraphIndex) return offset + i + 1;
      }
    }
    offset += str.length;
  }
  return undefined;
};

const scanContentForAnchorOffset = (
  content: string | (string | TextInlineData)[] | undefined,
  anchorId: string,
): number | undefined => {
  if (!Array.isArray(content)) return undefined;
  let offset = 0;
  for (const item of content) {
    if (typeof item === "string") {
      offset += item.length;
      continue;
    }
    if (item.textAnchorId === anchorId) return offset;
    offset += item.content.length;
  }
  return undefined;
};

export type CrossReferenceTargetLocation = {
  storyId?: string;
  frameId?: string;
  storyOffset: number;
};

const findStandaloneTextFrameMatch = <T>(
  doc: DocumentData,
  visit: (pair: { frame: FrameData; textFrame: TextFrameData }) => T | undefined,
  includeHidden = true,
): T | undefined => {
  for (const page of doc.pages ?? []) {
    for (const pair of collectTextFramesInReadingOrder(page.children, {
      includeHidden,
      includeTables: true,
    })) {
      const hit = visit(pair);
      if (hit !== undefined) return hit;
    }
  }
  return undefined;
};

/** 문서에서 텍스트 앵커 토큰의 본문 위치(스토리 또는 독립 프레임 + 평문 오프셋)를 찾는다. */
export const findTextAnchorLocation = (
  doc: DocumentData,
  anchorId: string,
  options?: { includeHidden?: boolean },
): CrossReferenceTargetLocation | undefined => {
  for (const story of doc.stories ?? []) {
    if (story.role !== undefined && ["toc", "index", "endnote"].includes(story.role)) continue;
    const offset = scanContentForAnchorOffset(story.content, anchorId);
    if (offset !== undefined) return { storyId: story.id, storyOffset: offset };
  }
  const storyByFrameId = buildStoryByFrameId(doc);
  return findStandaloneTextFrameMatch(
    doc,
    ({ frame, textFrame }) => {
      if (textFrame.id !== undefined && storyByFrameId.has(textFrame.id)) return undefined;
      const offset = scanContentForAnchorOffset(textFrame.content, anchorId);
      const frameId = textFrame.id ?? frame.id;
      return offset !== undefined && frameId !== undefined ? { frameId, storyOffset: offset } : undefined;
    },
    options?.includeHidden ?? true,
  );
};

/** 문서에서 상호 참조 토큰(`crossReferenceId`)의 본문 위치(스토리 또는 독립 프레임 + 평문 오프셋)를 찾는다. */
export const findCrossReferenceSourceLocation = (
  doc: DocumentData,
  xrefId: string,
): CrossReferenceTargetLocation | undefined => {
  const token: CrossReferenceHighlightToken = { type: "reference", id: xrefId };
  for (const story of doc.stories ?? []) {
    if (story.role !== undefined && ["toc", "index", "endnote"].includes(story.role)) continue;
    const range = tokenRangeInContent(story.content, token);
    if (range !== null) return { storyId: story.id, storyOffset: range.start };
  }
  const storyByFrameId = buildStoryByFrameId(doc);
  return findStandaloneTextFrameMatch(doc, ({ frame, textFrame }) => {
    if (textFrame.id !== undefined && storyByFrameId.has(textFrame.id)) return undefined;
    const range = tokenRangeInContent(textFrame.content, token);
    const frameId = textFrame.id ?? frame.id;
    return range !== null && frameId !== undefined ? { frameId, storyOffset: range.start } : undefined;
  });
};

/**
 * 상호 참조가 가리키는 대상(문단 또는 텍스트 앵커)의 본문 평문 오프셋 위치를 해석한다.
 *
 * `storyOffset`은 편집 평문 오프셋(스토리 절대 또는 독립 프레임 로컬)이며
 * `focusTextFrame({ cursorOffset })`와 동일 좌표계다. 문단 대상은 문단 시작 오프셋,
 * 앵커 대상은 앵커 토큰 오프셋이다.
 */
export const findCrossReferenceTargetLocation = (
  doc: DocumentData,
  xref: CrossReferenceData,
  engine?: DocumentEngine,
): CrossReferenceTargetLocation | undefined => {
  if (xref.destinationType === "textAnchor") {
    const anchorId = xref.targetAnchorId;
    if (anchorId === undefined) return undefined;
    return findTextAnchorLocation(doc, anchorId);
  }

  const loc = resolveParagraphLocationInDocument(
    doc,
    engine,
    xref.targetFrameId,
    xref.targetStoryId,
    xref.targetParagraphIndex ?? 0,
  );
  if (loc === undefined) return undefined;

  let content: string | (string | TextInlineData)[] | undefined;
  if (loc.storyId !== undefined) {
    content = (doc.stories ?? []).find((s) => s.id === loc.storyId)?.content;
  } else if (loc.frameId !== undefined) {
    const targetFrameId = loc.frameId;
    content = findStandaloneTextFrameMatch(doc, ({ frame, textFrame }) =>
      (textFrame.id === targetFrameId || frame.id === targetFrameId) ? textFrame.content : undefined,
    );
  }

  const storyOffset = findParagraphStartOffsetInContent(content, loc.paragraphIndex);
  if (storyOffset === undefined) return undefined;
  return {
    ...(loc.storyId !== undefined && { storyId: loc.storyId }),
    ...(loc.frameId !== undefined && { frameId: loc.frameId }),
    storyOffset,
  };
};

/** 평문 오프셋이 속한 상호 참조 토큰의 id와 전체 범위를 해석한다. */
export const resolveCrossReferenceRangeAtOffset = (
  content: string | (string | TextInlineData)[] | undefined,
  offset: number,
): { id: string; start: number; end: number } | undefined => {
  if (!Array.isArray(content)) return undefined;
  let cur = 0;
  let activeId: string | undefined;
  let activeStart = -1;
  let activeEnd = -1;
  let matched = false;
  for (const item of content) {
    const len = typeof item === "string" ? item.length : item.content.length;
    const itemId = typeof item !== "string" ? item.crossReferenceId : undefined;
    if (itemId !== undefined && itemId === activeId) {
      activeEnd = cur + len;
    } else {
      if (matched && activeId !== undefined) {
        return { id: activeId, start: activeStart, end: activeEnd };
      }
      activeId = itemId;
      activeStart = cur;
      activeEnd = cur + len;
    }
    if (activeId !== undefined && offset >= cur && offset < cur + len) {
      matched = true;
    }
    cur += len;
  }
  if (matched && activeId !== undefined) {
    return { id: activeId, start: activeStart, end: activeEnd };
  }
  return undefined;
};

/** 평문 오프셋이 속한 상호 참조 토큰의 id를 해석한다 (본문 참조블럭 우클릭 감지). */
export const resolveCrossReferenceIdAtOffset = (
  content: string | (string | TextInlineData)[] | undefined,
  offset: number,
): string | undefined => resolveCrossReferenceRangeAtOffset(content, offset)?.id;
