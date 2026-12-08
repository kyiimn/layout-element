/**
 * 순수 상호 참조(Cross-Reference) 평가·갱신 엔진.
 *
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/cross-ref-engine.ts
 */

import { INLINE_MARKER_SENTINEL } from "../constants/defaults";
import {
  DEFAULT_CROSS_REF_FORMATS,
  type CrossReferenceBuildingBlock,
  type CrossReferenceData,
  type CrossReferenceFormatData,
  type DocumentData,
  type FrameData,
  type PageData,
  type ParagraphBlockStyle,
  type StoryData,
  type TextFrameData,
  type TextInlineData,
} from "../types";
import type { DocumentEngine } from "./document-engine";
import { collectTextFramesInReadingOrder, resolveStoryBlockPageIndex } from "./document-walker";
import { computeBlockListMarkersWithState } from "./list-numbering";
import { resolveContentVariables } from "./master-resolver";
import { resolvePageEffectiveNumbers, resolvePageEffectiveSections } from "./page-order";
import { resolveBlockBaseParagraphStyle } from "./style-resolver";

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
};

export type CrossReferenceStatus = "ok" | "outOfDate" | "unresolved";

export type EvaluatedCrossReference = {
  status: CrossReferenceStatus;
  text: string;
  runs: TextInlineData[];
  target?: ResolvedParagraphLocation;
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
    const str = typeof item === "string" ? item : item.content;
    if (!str.includes("\n")) {
      if (str.length > 0) {
        blocks[blocks.length - 1]!.push(item);
      }
      continue;
    }
    const parts = str.split("\n");
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (part.length > 0) {
        if (typeof item === "string") {
          blocks[blocks.length - 1]!.push(part);
        } else {
          blocks[blocks.length - 1]!.push({ ...item, content: part });
        }
      }
      if (i < parts.length - 1) {
        blocks.push([]);
      }
    }
  }
  return blocks;
};

/**
 * 문단 블록 아이템 배열에서 0폭 센티넬(`\uFFFC`)을 제외한 순수 평문 텍스트를 추출한다.
 * `variableCtx`가 주어지면 동적 변수 런(`pageNumber`, `pageCount`, `sectionName`)도 치환한다.
 */
export const extractPlainParagraphText = (
  items: readonly (string | TextInlineData)[],
  variableCtx?: { pageNumber: string; pageCount: string; sectionName: string },
): string => {
  const resolved = variableCtx ? resolveContentVariables(items as (string | TextInlineData)[], variableCtx) : items;
  const arr = Array.isArray(resolved) ? resolved : items;
  let out = "";
  for (const item of arr) {
    const s = typeof item === "string" ? item : item.content;
    if (s.includes(INLINE_MARKER_SENTINEL)) {
      out += s.split(INLINE_MARKER_SENTINEL).join("");
    } else {
      out += s;
    }
  }
  return out;
};

const findTextFrameInFrames = (
  frames: readonly FrameData[] | undefined,
  targetId: string,
): TextFrameData | undefined => {
  if (!frames) return undefined;
  for (const frame of frames) {
    const ch = frame.children;
    if (!ch) continue;
    if (Array.isArray(ch)) {
      const found = findTextFrameInFrames(ch, targetId);
      if (found) return found;
    } else if (ch.type === "text-frame" && ch.id === targetId) {
      return ch;
    } else if (ch.type === "table" && ch.children) {
      for (const row of ch.children) {
        for (const cell of row.children ?? []) {
          const found = findTextFrameInFrames(cell.children, targetId);
          if (found) return found;
        }
      }
    }
  }
  return undefined;
};

const findPageIndexForFrameId = (pages: readonly PageData[], frameId: string): number => {
  for (let i = 0; i < pages.length; i++) {
    if (findTextFrameInFrames(pages[i]!.children, frameId) !== undefined) {
      return i;
    }
  }
  return -1;
};

const resolveParagraphListMarkers = (
  doc: DocumentData,
  paragraphs: readonly ParagraphBlockStyle[] | undefined,
  blockCount: number,
  frameStyleName: string | undefined,
  pageParagraphStyle: PageData["paragraphStyle"] | undefined,
): string[] => {
  const basePara = { ...doc.paragraphStyle, ...pageParagraphStyle };
  const { markers } = computeBlockListMarkersWithState(blockCount, (idx) => {
    const blk = paragraphs?.[idx];
    const resolvedBase = resolveBlockBaseParagraphStyle(
      basePara,
      blk?.styleName ?? frameStyleName,
      doc.styles,
    );
    return blk?.paragraphStyle?.listStyle ?? resolvedBase.listStyle;
  });
  return markers.map((m) => m?.text ?? "");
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
    if (candidateFrameIds.length > 0) {
      for (const p of pages) {
        const tf = findTextFrameInFrames(p.children, candidateFrameIds[0]!);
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

  const markers = resolveParagraphListMarkers(
    doc,
    paragraphs,
    blocks.length,
    resolvedFrameStyleName,
    pages[pageIndex]?.paragraphStyle,
  );

  const pageNumber = String(effectiveNumbers[pageIndex] ?? pageIndex + 1);
  const sectionName = effectiveSections[pageIndex] ?? "";
  const paraNum = markers[paragraphIndex] ?? "";
  const paraText = extractPlainParagraphText(blocks[paragraphIndex]!, {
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
  if (!Array.isArray(content)) return -1;
  let blockIdx = 0;
  for (const item of content) {
    if (typeof item === "string") {
      for (let i = 0; i < item.length; i++) {
        if (item[i] === "\n") blockIdx++;
      }
      continue;
    }
    if (item.textAnchorId === anchorId) {
      return blockIdx;
    }
    for (let i = 0; i < item.content.length; i++) {
      if (item.content[i] === "\n") blockIdx++;
    }
  }
  return -1;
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
  }
  return {
    content,
    ...(charStyle !== undefined && { characterStyleName: charStyle }),
  };
};

/**
 * 단일 상호 참조(`CrossReferenceData`)를 평가해 상태(`ok` / `outOfDate` / `unresolved`)와
 * 생성된 인라인 런을 반환한다.
 */
export const evaluateCrossReference = (
  doc: DocumentData,
  xref: CrossReferenceData,
  engine?: DocumentEngine,
): EvaluatedCrossReference => {
  const format = resolveFormatById(doc, xref.formatId);
  if (!format) {
    return { status: "unresolved", text: xref.lastResolvedText, runs: [] };
  }

  const targetLoc =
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

  if (!targetLoc) {
    return { status: "unresolved", text: xref.lastResolvedText, runs: [] };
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
): { changed: boolean; content: string | (string | TextInlineData)[] | undefined } => {
  if (!Array.isArray(content)) return { changed: false, content };
  let changed = false;
  const next: (string | TextInlineData)[] = [];
  let i = 0;

  while (i < content.length) {
    const item = content[i]!;
    if (typeof item === "string" || item.crossReferenceId === undefined) {
      next.push(item);
      i++;
      continue;
    }

    const xrefId = item.crossReferenceId;
    let j = i + 1;
    while (j < content.length) {
      const follow = content[j]!;
      if (typeof follow !== "string" && follow.crossReferenceId === xrefId) {
        j++;
      } else {
        break;
      }
    }

    const ev = resolvedById.get(xrefId);
    if (!ev || ev.status === "unresolved") {
      for (let k = i; k < j; k++) next.push(content[k]!);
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
      for (let k = i; k < j; k++) next.push(content[k]!);
    } else {
      changed = true;
      for (const er of expectedRuns) next.push(er);
    }
    i = j;
  }

  return { changed, content: changed ? next : content };
};

const updateCrossRefTokensInFrames = (
  frames: readonly FrameData[] | undefined,
  resolvedById: ReadonlyMap<string, EvaluatedCrossReference>,
): { changed: boolean; frames: FrameData[] | undefined } => {
  if (!frames) return { changed: false, frames: undefined };
  let changed = false;
  const nextFrames = frames.map((frame) => {
    const ch = frame.children;
    if (!ch) return frame;
    if (Array.isArray(ch)) {
      const sub = updateCrossRefTokensInFrames(ch, resolvedById);
      if (!sub.changed) return frame;
      changed = true;
      return { ...frame, children: sub.frames! };
    }
    if (ch.type === "text-frame") {
      const res = updateCrossRefTokensInContent(ch.content, resolvedById);
      if (!res.changed) return frame;
      changed = true;
      return { ...frame, children: { ...ch, content: res.content! } };
    }
    if (ch.type === "table" && ch.children) {
      let tableChanged = false;
      const nextRows = ch.children.map((row) => {
        if (!row.children) return row;
        let rowChanged = false;
        const nextCells = row.children.map((cell) => {
          const sub = updateCrossRefTokensInFrames(cell.children, resolvedById);
          if (!sub.changed) return cell;
          rowChanged = true;
          return { ...cell, children: sub.frames! };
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
  return { changed, frames: changed ? nextFrames : (frames as FrameData[]) };
};

/**
 * 문서 내 모든 상호 참조를 재평가하고 본문의 `{ crossReferenceId }` 런 및
 * `lastResolvedText`/`lastResolvedPage`를 갱신한 새 `DocumentData`를 반환한다.
 */
export const updateAllCrossReferences = (
  doc: DocumentData,
  engine?: DocumentEngine,
): DocumentData => {
  if (!doc.crossReferences || doc.crossReferences.length === 0) return doc;

  const resolvedById = new Map<string, EvaluatedCrossReference>();
  let anyRefMetaChanged = false;

  const nextRefs: CrossReferenceData[] = doc.crossReferences.map((xref) => {
    const ev = evaluateCrossReference(doc, xref, engine);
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

  let anyContentChanged = false;
  const nextPages = doc.pages?.map((page) => {
    const res = updateCrossRefTokensInFrames(page.children, resolvedById);
    if (!res.changed) return page;
    anyContentChanged = true;
    return { ...page, children: res.frames! };
  });

  const nextStories = doc.stories?.map((story) => {
    const res = updateCrossRefTokensInContent(story.content, resolvedById);
    if (!res.changed) return story;
    anyContentChanged = true;
    return { ...story, content: res.content! };
  });

  const nextFootnotes = doc.footnotes?.map((fn) => {
    const res = updateCrossRefTokensInContent(fn.content, resolvedById);
    if (!res.changed) return fn;
    anyContentChanged = true;
    return { ...fn, content: res.content! };
  });

  const nextEndnotes = doc.endnotes?.map((en) => {
    const res = updateCrossRefTokensInContent(en.content, resolvedById);
    if (!res.changed) return en;
    anyContentChanged = true;
    return { ...en, content: res.content! };
  });

  const nextTableStories = doc.tableStories?.map((ts) => {
    const tbl = ts.table;
    if (!tbl || !tbl.children) return ts;
    let tableChanged = false;
    const nextRows = tbl.children.map((row) => {
      let rowChanged = false;
      const nextCells = row.children.map((cell) => {
        const sub = updateCrossRefTokensInFrames(cell.children, resolvedById);
        if (!sub.changed) return cell;
        rowChanged = true;
        return { ...cell, children: sub.frames! };
      });
      if (!rowChanged) return row;
      tableChanged = true;
      return { ...row, children: nextCells };
    });
    if (!tableChanged) return ts;
    anyContentChanged = true;
    return { ...ts, table: { ...tbl, children: nextRows } };
  });

  if (!anyRefMetaChanged && !anyContentChanged) return doc;

  return {
    ...doc,
    crossReferences: nextRefs,
    ...(nextPages !== undefined && { pages: nextPages }),
    ...(nextStories !== undefined && { stories: nextStories }),
    ...(nextFootnotes !== undefined && { footnotes: nextFootnotes }),
    ...(nextEndnotes !== undefined && { endnotes: nextEndnotes }),
    ...(nextTableStories !== undefined && { tableStories: nextTableStories }),
  };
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

  const storyByFrameId = new Map<string, StoryData>();
  for (const s of doc.stories ?? []) {
    if (s.role === "toc" || s.role === "index" || s.role === "endnote") continue;
    for (const fid of s.textFrameIds ?? []) storyByFrameId.set(fid, s);
  }

  const visitedStories = new Set<string>();
  const targets: CrossRefParagraphTarget[] = [];

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const page = pages[pIdx]!;
    const pairs = collectTextFramesInReadingOrder(page.children, { includeHidden: true, includeTables: true });
    for (const { textFrame } of pairs) {
      const story = textFrame.id ? storyByFrameId.get(textFrame.id) : undefined;
      if (story) {
        const sKey = story.id ?? (story.textFrameIds ?? []).join("|");
        if (visitedStories.has(sKey)) continue;
        visitedStories.add(sKey);

        const blocks = splitInlineContentIntoBlocks(story.content);
        const markers = resolveParagraphListMarkers(
          doc,
          story.paragraphs,
          blocks.length,
          textFrame.styleName,
          page.paragraphStyle,
        );
        for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
          const actualPageIdx =
            resolveStoryBlockPageIndex(engine, story, bIdx, false) >= 0
              ? resolveStoryBlockPageIndex(engine, story, bIdx, false)
              : pIdx;
          const pageNumber = String(effectiveNumbers[actualPageIdx] ?? actualPageIdx + 1);
          const sectionName = effectiveSections[actualPageIdx] ?? "";
          const plain = extractPlainParagraphText(blocks[bIdx]!, {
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
      const markers = resolveParagraphListMarkers(
        doc,
        textFrame.paragraphs,
        blocks.length,
        textFrame.styleName,
        page.paragraphStyle,
      );
      const pageNumber = String(effectiveNumbers[pIdx] ?? pIdx + 1);
      const sectionName = effectiveSections[pIdx] ?? "";
      for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
        const plain = extractPlainParagraphText(blocks[bIdx]!, {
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
