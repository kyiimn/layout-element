/**
 * 순수 상호 참조(Cross-Reference) 평가·갱신 엔진.
 *
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/cross-ref-engine.ts
 */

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
import { computeBlockListMarkersWithState } from "./list-numbering";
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
        const markers = resolveParagraphListMarkers(
          doc,
          story.paragraphs,
          blocks.length,
          textFrame.styleName,
          page.paragraphStyle,
        );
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
};

const tokenRangeInContent = (
  content: string | (string | TextInlineData)[] | undefined,
  xrefId: string,
): { start: number; end: number } | null => {
  if (!Array.isArray(content)) return null;
  let start = -1;
  let end = -1;
  let offset = 0;
  for (const item of content) {
    const len = typeof item === "string" ? item.length : item.content.length;
    if (typeof item !== "string" && item.crossReferenceId === xrefId) {
      if (start < 0) start = offset;
      end = offset + len;
    }
    offset += len;
  }
  if (start < 0) return null;
  return { start, end };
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
): CrossRefLinkRect[] => {
  const xrefs = doc.crossReferences;
  if (!xrefs || xrefs.length === 0) return [];
  const storyByFrameId = buildStoryByFrameId(doc);
  const pageEngines = engine.pageEngines;

  const out: CrossRefLinkRect[] = [];
  for (const xref of xrefs) {
    const ev = evaluateCrossReference(doc, xref, engine);
    if (ev.status === "unresolved" || !ev.target) continue;
    const rects: { absLeft: number; absTop: number; absWidth: number; absHeight: number }[] = [];
    let foundPageIdx = -1;

    const textFrameEngineAt = (pageIdx: number, frameId: string): TextFrameEngine | undefined => {
      const found = pageEngines[pageIdx]?.findEngineById(frameId);
      const fe = found instanceof FrameEngine ? found.contentElement : found;
      return fe instanceof TextFrameEngine ? fe : undefined;
    };

    const pushRects = (fe: TextFrameEngine, localStart: number, localEnd: number): void => {
      for (const rect of fe.getSelectionRects(localStart, localEnd)) {
        rects.push({ absLeft: rect.left, absTop: rect.top, absWidth: rect.width, absHeight: rect.height });
      }
    };

    // 1) 비스레드 텍스트 프레임·표 셀의 로컬 content (스레드 프레임은 아래 스토리 스캔이 처리)
    const visitFrames = (frames: readonly FrameData[]): void => {
      for (const frame of frames) {
        const ch = frame.children;
        if (!ch) continue;
        if (Array.isArray(ch)) {
          visitFrames(ch);
          continue;
        }
        if (ch.type === "text-frame") {
          if (ch.id !== undefined && storyByFrameId.has(ch.id)) continue;
          if (frame.id === undefined) continue;
          const range = tokenRangeInContent(ch.content, xref.id);
          if (range === null) continue;
          const fe = textFrameEngineAt(foundPageIdx, frame.id);
          if (fe) pushRects(fe, range.start, range.end);
          continue;
        }
        if (ch.type === "table") {
          for (const row of ch.children ?? []) {
            for (const cell of row.children ?? []) {
              if (Array.isArray(cell.children)) visitFrames(cell.children);
            }
          }
        }
      }
    };

    const pages = doc.pages ?? [];
    for (let pageIdx = 0; pageIdx < pages.length; pageIdx++) {
      const page = pages[pageIdx];
      if (!page?.children) continue;
      foundPageIdx = pageIdx;
      rects.length = 0;
      visitFrames(page.children);
      if (rects.length > 0) break;
    }

    // 2) 스레드 스토리 content — 스토리 절대 오프셋을 표시 프레임의 로컬 오프셋으로 매핑
    if (rects.length === 0) {
      for (const story of doc.stories ?? []) {
        const range = tokenRangeInContent(story.content, xref.id);
        if (range === null) continue;
        for (const fid of story.textFrameIds ?? []) {
          let framePageIdx = -1;
          let fe: TextFrameEngine | undefined;
          for (let p = 0; p < pageEngines.length; p++) {
            const candidate = textFrameEngineAt(p, fid);
            if (candidate) {
              framePageIdx = p;
              fe = candidate;
              break;
            }
          }
          if (!fe || framePageIdx < 0) continue;
          const from = fe.contentFrom;
          const tail = fe.overflowContentFrom;
          const to = tail === undefined || tail < 0 ? Number.POSITIVE_INFINITY : tail;
          const localStart = Math.max(range.start, from);
          const localEnd = Math.min(range.end, to);
          if (localStart >= localEnd) continue;
          foundPageIdx = framePageIdx;
          pushRects(fe, localStart - from, localEnd - from);
          break;
        }
        if (rects.length > 0) break;
      }
    }

    if (rects.length > 0) {
      out.push({ sourcePageIndex: foundPageIdx, rects, targetPageIndex: ev.target.pageIndex });
    }
  }
  return out;
};
