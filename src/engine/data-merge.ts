import type { DataMergeOptions, DataRecord } from "@/types/layout/data-merge.type";
import type {
  DocumentData,
  FrameData,
  MasterPageData,
  PageData,
  ParagraphBlockStyle,
  StoryData,
  TableData,
  TextInlineData,
  TextFrameData,
} from "@/types";
import { cloneFrameDataWithNewIds } from "@/utils/clone-layout-data";
import { genUUID } from "@/utils/gen-uuid";
import { normalizeParagraphBlocks } from "./style-resolver";
import { collectEffectiveMasterFramesForSlot, resolvePageSlotPosMap } from "./master-resolver";

/**
 * 두 데이터 병합 레코드의 얕은 동등 판정 (변경감지 전용).
 * `undefined` ↔ `undefined`는 동등, 키 집합과 각 값이 모두 같으면 동등.
 */
export const dataRecordsEqual = (a: DataRecord | undefined, b: DataRecord | undefined): boolean => {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  return ak.every((k) => a[k] === b[k]);
};

const substituteDataFieldRuns = (
  content: readonly (string | TextInlineData)[],
  record: DataRecord,
): (string | TextInlineData)[] =>
  content.map((item) => {
    if (typeof item !== 'object' || item === null || item.variable !== 'dataField') return item;
    const { variable: _variable, dataFieldName: _dataFieldName, ...rest } = item;
    return { ...rest, content: record[item.dataFieldName ?? ''] ?? '' };
  });

/**
 * 런 배열의 `dataField` 토큰을 레코드 값으로 구체화한다.
 *
 * 구체화된 런은 `variable`/`dataFieldName`이 제거된 평문 런이 되며, 이후 렌더 시
 * 더 이상 치환되지 않는다 (InDesign 병합 출력의 "실제 데이터"와 동일).
 * `pageNumber`/`pageCount`/`sectionName` 등 기존 변수 토큰은 그대로 유지한다.
 */
export const resolveRecordContent = (
  content: string | (string | TextInlineData)[] | undefined,
  record: DataRecord,
  options?: { removeBlankLines?: boolean },
): string | (string | TextInlineData)[] | undefined => {
  if (content === undefined || typeof content === 'string') return content;

  const substituted = substituteDataFieldRuns(content, record);

  if (!options?.removeBlankLines) return substituted;
  return removeBlankLines(content, substituted);
};

type MergeBlock = {
  hadDataField: boolean;
  runs: (string | TextInlineData)[];
};

const isDataFieldItem = (item: string | TextInlineData): boolean =>
  typeof item !== 'string' && item.variable === 'dataField';

const isNonEmptyInlineItem = (item: string | TextInlineData): boolean =>
  typeof item === 'string' ? item !== '' : item.content !== '';

const buildMergeBlocks = (
  original: readonly (string | TextInlineData)[],
  substituted: readonly (string | TextInlineData)[],
): MergeBlock[] => {
  const blocks: MergeBlock[] = [{ hadDataField: false, runs: [] }];

  for (let idx = 0; idx < original.length; idx++) {
    const orig = original[idx];
    const sub = substituted[idx];
    if (orig === undefined || sub === undefined) continue;

    if (isDataFieldItem(orig)) {
      const current = blocks[blocks.length - 1];
      if (current !== undefined) {
        current.hadDataField = true;
        if (isNonEmptyInlineItem(sub)) {
          current.runs.push(sub);
        }
      }
      continue;
    }

    const str = typeof orig === 'string' ? orig : orig.content;
    if (!str.includes('\n')) {
      if (str.length > 0) {
        const current = blocks[blocks.length - 1];
        if (current !== undefined && isNonEmptyInlineItem(sub)) {
          current.runs.push(sub);
        }
      }
      continue;
    }

    const parts = str.split('\n');
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part !== undefined && part.length > 0) {
        const current = blocks[blocks.length - 1];
        if (current !== undefined) {
          current.runs.push(typeof orig === 'string' ? part : { ...orig, content: part });
        }
      }
      if (i < parts.length - 1) {
        blocks.push({ hadDataField: false, runs: [] });
      }
    }
  }

  return blocks;
};

const countNewlinesInRuns = (runs: readonly (string | TextInlineData)[]): number => {
  let count = 0;
  for (const r of runs) {
    const s = typeof r === 'string' ? r : r.content;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\n') count++;
    }
  }
  return count;
};

const remapParagraphBlocks = (
  original: readonly (string | TextInlineData)[],
  substituted: readonly (string | TextInlineData)[],
  paragraphs: readonly ParagraphBlockStyle[],
  removeBlank: boolean,
): ParagraphBlockStyle[] | undefined => {
  const blocks = buildMergeBlocks(original, substituted);
  const remapped: ParagraphBlockStyle[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block === undefined) continue;
    if (removeBlank && block.hadDataField && block.runs.length === 0) continue;

    const style = paragraphs[i] ?? {};
    const outCount = 1 + countNewlinesInRuns(block.runs);
    for (let k = 0; k < outCount; k++) {
      remapped.push(style);
    }
  }

  return normalizeParagraphBlocks(remapped);
};

/**
 * 빈 필드로만 이루어진 문단 줄 제거 (InDesign "Remove Blank Lines For Empty Fields").
 *
 * 원본(`original`)의 비-`dataField` 항목에 포함된 `\n`을 기준으로 문단 블록을 나누어
 * "dataField 토큰을 포함했던 문단 블록"을 판별하고, 치환 후(`substituted`) 그 블록이
 * 완전히 비었을 때만 제거한다. 원래부터 비어 있던 문단(의도적 `\n\n` 간격)과
 * 치환 값에 `\n`이 포함된 다중 줄 필드는 손상 없이 보존한다.
 */
export const removeBlankLines = (
  original: readonly (string | TextInlineData)[],
  substituted: readonly (string | TextInlineData)[],
): (string | TextInlineData)[] => {
  const blocks = buildMergeBlocks(original, substituted);
  const kept: (string | TextInlineData)[] = [];
  let keptBlockCount = 0;

  for (const block of blocks) {
    const isEmpty = block.runs.length === 0;

    if (block.hadDataField && isEmpty) continue;
    if (keptBlockCount > 0) kept.push('\n');
    kept.push(...block.runs);
    keptBlockCount++;
  }

  return kept;
};

const resolveTextContent = (
  content: (string | TextInlineData)[],
  paragraphs: ParagraphBlockStyle[] | undefined,
  record: DataRecord,
  options?: { removeBlankLines?: boolean },
): { content: (string | TextInlineData)[]; paragraphs?: ParagraphBlockStyle[] } => {
  const substituted = substituteDataFieldRuns(content, record);
  const resolvedContent = options?.removeBlankLines
    ? removeBlankLines(content, substituted)
    : substituted;
  const resolvedParagraphs =
    paragraphs !== undefined
      ? remapParagraphBlocks(content, substituted, paragraphs, Boolean(options?.removeBlankLines))
      : undefined;
  return {
    content: resolvedContent,
    ...(resolvedParagraphs !== undefined && { paragraphs: resolvedParagraphs }),
  };
};

const resolveFrameTreeContent = (
  frame: FrameData,
  record: DataRecord,
  options?: { removeBlankLines?: boolean },
): FrameData => {
  const children = frame.children;
  if (children === undefined) return frame;

  if (Array.isArray(children)) {
    return {
      ...frame,
      children: children.map((child) => resolveFrameTreeContent(child, record, options)),
    };
  }

  if (children.type === 'text-frame') {
    const textFrame: TextFrameData = children;
    if (textFrame.content === undefined || !Array.isArray(textFrame.content)) return frame;

    const { content: resolvedContent, paragraphs: resolvedParagraphs } = resolveTextContent(
      textFrame.content,
      textFrame.paragraphs,
      record,
      options,
    );
    const { content: _content, paragraphs: _paragraphs, ...restTf } = textFrame;
    return {
      ...frame,
      children: {
        ...restTf,
        content: resolvedContent,
        ...(resolvedParagraphs !== undefined && { paragraphs: resolvedParagraphs }),
      },
    };
  }

  if (children.type === 'table') {
    const table: TableData = children;
    if (table.children === undefined) return frame;
    return {
      ...frame,
      children: {
        ...table,
        children: table.children.map((row) => ({
          ...row,
          children: row.children.map((cell) => ({
            ...cell,
            children: cell.children.map((cellFrame) =>
              resolveFrameTreeContent(cellFrame, record, options),
            ),
          })),
        })),
      },
    };
  }

  return frame;
};

const stripLockupIdsFromFrame = (frame: FrameData): FrameData => {
  const { lockupId: _lockupId, ...rest } = frame;
  const children = rest.children;
  if (children === undefined) return rest;

  if (Array.isArray(children)) {
    return {
      ...rest,
      children: children.map(stripLockupIdsFromFrame),
    };
  }

  if (children.type === 'table' && children.children !== undefined) {
    return {
      ...rest,
      children: {
        ...children,
        children: children.children.map((row) => ({
          ...row,
          children: row.children.map((cell) => ({
            ...cell,
            children: cell.children.map(stripLockupIdsFromFrame),
          })),
        })),
      },
    };
  }

  return rest;
};

const stripMasterMarkers = (frame: FrameData): FrameData => {
  const {
    masterLayer: _masterLayer,
    masterOriginId: _masterOriginId,
    _masterProjected: _projected,
    allowMasterOverride: _allowMasterOverride,
    primaryFlow: _primaryFlow,
    ...rest
  } = frame;
  const children = rest.children;
  if (children === undefined) return rest;

  if (Array.isArray(children)) {
    return {
      ...rest,
      children: children.map(stripMasterMarkers),
    };
  }

  if (children.type === 'table' && children.children !== undefined) {
    return {
      ...rest,
      children: {
        ...children,
        children: children.children.map((row) => ({
          ...row,
          children: row.children.map((cell) => ({
            ...cell,
            children: cell.children.map(stripMasterMarkers),
          })),
        })),
      },
    };
  }

  return rest;
};

const stripPageMergeMeta = (
  sourcePage: PageData,
): Omit<
  PageData,
  | 'pageNumber'
  | 'stories'
  | 'guides'
  | 'masterId'
  | 'overriddenMasterFrameIds'
  | 'detachedMasterFrameIds'
  | 'marginOverridden'
> => {
  const {
    pageNumber: _pageNumber,
    stories: _pageStories,
    guides: _pageGuides,
    masterId: _masterId,
    overriddenMasterFrameIds: _overridden,
    detachedMasterFrameIds: _detached,
    marginOverridden: _marginOverridden,
    ...restPage
  } = sourcePage;
  return restPage;
};

const resolvePageContentForRecord = (
  sourcePage: PageData,
  record: DataRecord,
  slotPos: number,
  masters: readonly MasterPageData[],
  remap: Map<string, string>,
  options?: DataMergeOptions,
): FrameData[] => {
  const ownChildren = (sourcePage.children ?? []).map((frame) =>
    resolveFrameTreeContent(frame, record, options),
  );

  if (sourcePage.masterId === undefined || masters.length === 0) {
    return ownChildren.map((frame) => stripLockupIdsFromFrame(cloneFrameDataWithNewIds(frame, remap)));
  }

  const effective = collectEffectiveMasterFramesForSlot(masters, sourcePage.masterId, slotPos);
  const suppressed = new Set([
    ...(sourcePage.overriddenMasterFrameIds ?? []),
    ...(sourcePage.detachedMasterFrameIds ?? []),
  ]);
  const surviving =
    suppressed.size > 0 ? effective.filter((f) => !f.id || !suppressed.has(f.id)) : effective;

  const underlay: FrameData[] = [];
  const overlay: FrameData[] = [];
  for (const masterFrame of surviving) {
    const resolved = resolveFrameTreeContent(masterFrame, record, options);
    const baked = stripMasterMarkers(stripLockupIdsFromFrame(cloneFrameDataWithNewIds(resolved, remap)));
    if (masterFrame.masterLayer === 'overlay') overlay.push(baked);
    else underlay.push(baked);
  }

  return [
    ...underlay,
    ...ownChildren.map((frame) => stripLockupIdsFromFrame(cloneFrameDataWithNewIds(frame, remap))),
    ...overlay,
  ];
};

const clonePageForRecord = (
  sourcePage: PageData,
  record: DataRecord,
  slotPos: number,
  masters: readonly MasterPageData[],
  remap: Map<string, string>,
  options?: DataMergeOptions,
): PageData => {
  const restPage = stripPageMergeMeta(sourcePage);
  const sourceGuides = sourcePage.guides;
  return {
    ...restPage,
    id: genUUID(),
    ...(sourceGuides !== undefined && { guides: sourceGuides.map((g) => ({ ...g, id: genUUID() })) }),
    children: resolvePageContentForRecord(sourcePage, record, slotPos, masters, remap, options),
  };
};

const cloneStoriesForRecord = (
  stories: readonly StoryData[],
  record: DataRecord,
  remap: Map<string, string>,
  options?: DataMergeOptions,
): StoryData[] =>
  stories.map((story) => {
    const { paragraphs: _origParagraphs, ...restStory } = story;
    const cloned: StoryData = { ...restStory, id: genUUID() };

    if (Array.isArray(story.content)) {
      const { content, paragraphs } = resolveTextContent(story.content, story.paragraphs, record, options);
      cloned.content = content;
      if (paragraphs !== undefined) {
        cloned.paragraphs = paragraphs;
      }
    } else if (_origParagraphs !== undefined) {
      cloned.paragraphs = _origParagraphs;
    }

    if (story.textFrameIds !== undefined) {
      cloned.textFrameIds = story.textFrameIds.map((id) => remap.get(id) ?? id);
    }

    return cloned;
  });

const buildTiledPages = (
  sourcePage: PageData,
  records: DataRecord[],
  recordsPerPage: number,
  slotPos: number,
  masters: readonly MasterPageData[],
  templateStories: readonly StoryData[],
  options: DataMergeOptions,
): { pages: PageData[]; stories: StoryData[] } => {
  const tileColumns = options.tileColumns ?? Math.ceil(Math.sqrt(recordsPerPage));
  if (!Number.isInteger(tileColumns) || tileColumns < 1) {
    throw new Error('mergeDocumentData: tileColumns must be a positive integer');
  }
  const spacing = options.tileSpacing ?? 0;
  if (!Number.isFinite(spacing) || spacing < 0) {
    throw new Error('mergeDocumentData: tileSpacing must be a non-negative finite number');
  }

  const tileRows = Math.ceil(recordsPerPage / tileColumns);
  const tileWidth = sourcePage.width;
  const tileHeight = sourcePage.height;
  const pageWidth = tileColumns * tileWidth + (tileColumns - 1) * spacing;
  const pageHeight = tileRows * tileHeight + (tileRows - 1) * spacing;

  const restSourcePage = stripPageMergeMeta(sourcePage);
  const pages: PageData[] = [];
  const stories: StoryData[] = [];

  for (let start = 0; start < records.length; start += recordsPerPage) {
    const chunk = records.slice(start, start + recordsPerPage);
    const tiles: FrameData[] = chunk.map((record, i) => {
      const remap = new Map<string, string>();
      const col = i % tileColumns;
      const row = Math.floor(i / tileColumns);
      stories.push(...cloneStoriesForRecord(templateStories, record, remap, options));
      return {
        type: 'frame',
        id: genUUID(),
        position: 'absolute',
        left: col * (tileWidth + spacing),
        top: row * (tileHeight + spacing),
        width: tileWidth,
        height: tileHeight,
        children: resolvePageContentForRecord(sourcePage, record, slotPos, masters, remap, options),
      };
    });
    pages.push({
      ...restSourcePage,
      id: genUUID(),
      width: pageWidth,
      height: pageHeight,
      children: tiles,
    });
  }

  return { pages, stories };
};

/**
 * 템플릿 문서를 레코드 배열로 병합해 새 문서를 생성한다 (InDesign "데이터 병합" 대응).
 *
 * - `recordsPerPage: 'single'` (기본): 레코드 1건 = 템플릿 전체 페이지 1벌. 각 레코드마다
 *   템플릿의 모든 페이지를 복제(id 재발급)하고 `dataField` 토큰을 구체화한다.
 * - `recordsPerPage: number N`: 레코드 1건 = 타일 1개. 템플릿(단일 페이지) 콘텐츠를
 *   `tileColumns × tileRows` 그리드로 배치해 페이지당 최대 N개 타일을 생성한다.
 */
export const mergeDocumentData = (
  template: DocumentData,
  records: DataRecord[],
  options?: DataMergeOptions,
): DocumentData => {
  const recordsPerPage = options?.recordsPerPage ?? 'single';
  const templatePages = template.pages ?? [];
  const masters = template.masters ?? [];
  const templateStories = template.stories ?? [];
  const slotMap = resolvePageSlotPosMap(template);
  const { lockups: _docLockups, stories: _docStories, tableStories: _docTableStories, ...restDoc } = template;

  if (records.length === 0) {
    return { ...restDoc, pages: [] };
  }

  if (templatePages.length === 0) {
    throw new Error('mergeDocumentData: template must have at least 1 page');
  }

  if (recordsPerPage === 'single') {
    const pages: PageData[] = [];
    const stories: StoryData[] = [];
    for (const record of records) {
      const remap = new Map<string, string>();
      for (const sourcePage of templatePages) {
        const slotPos = slotMap.get(sourcePage.id ?? '') ?? 0;
        pages.push(clonePageForRecord(sourcePage, record, slotPos, masters, remap, options));
      }
      stories.push(...cloneStoriesForRecord(templateStories, record, remap, options));
    }
    return {
      ...restDoc,
      pages,
      ...(stories.length > 0 && { stories }),
    };
  }

  if (templatePages.length !== 1) {
    throw new Error('mergeDocumentData: recordsPerPage as a number requires a single-page template');
  }
  if (!Number.isInteger(recordsPerPage) || recordsPerPage < 1) {
    throw new Error('mergeDocumentData: recordsPerPage must be a positive integer');
  }
  const sourcePage = templatePages[0];
  const slotPos = slotMap.get(sourcePage.id ?? '') ?? 0;
  const tiled = buildTiledPages(sourcePage, records, recordsPerPage, slotPos, masters, templateStories, options ?? {});
  return {
    ...restDoc,
    pages: tiled.pages,
    ...(tiled.stories.length > 0 && { stories: tiled.stories }),
  };
};
