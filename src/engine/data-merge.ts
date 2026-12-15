import type { DataMergeOptions, DataRecord } from "@/types/layout/data-merge.type";
import type {
  DocumentData,
  FrameData,
  PageData,
  ParagraphBlockStyle,
  TableData,
  TextInlineData,
  TextFrameData,
} from "@/types";
import { cloneFrameDataWithNewIds } from "@/utils/clone-layout-data";
import { genUUID } from "@/utils/gen-uuid";
import { normalizeParagraphBlocks } from "./style-resolver";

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
    if (textFrame.content === undefined) return frame;

    if (Array.isArray(textFrame.content)) {
      const substituted = substituteDataFieldRuns(textFrame.content, record);
      const resolvedContent = options?.removeBlankLines
        ? removeBlankLines(textFrame.content, substituted)
        : substituted;
      const { paragraphs: origParagraphs, ...restTf } = textFrame;
      const remappedParagraphs =
        origParagraphs !== undefined
          ? remapParagraphBlocks(
              textFrame.content,
              substituted,
              origParagraphs,
              Boolean(options?.removeBlankLines),
            )
          : undefined;
      return {
        ...frame,
        children: {
          ...restTf,
          content: resolvedContent,
          ...(remappedParagraphs !== undefined && { paragraphs: remappedParagraphs }),
        },
      };
    }

    return frame;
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

/**
 * 템플릿 문서를 레코드 배열로 병합해 새 문서를 생성한다 (InDesign "데이터 병합" 대응).
 *
 * v1은 `recordsPerPage: 'single'`(레코드 1건 = 페이지 1장)만 지원하며, 템플릿은 단일
 * 페이지 문서여야 한다. 각 레코드마다 템플릿 페이지를 복제(id 재발급)하고 `dataField`
 * 토큰을 구체화한다. `recordsPerPage: number`(라벨 타일링)은 v1 범위 외다.
 */
export const mergeDocumentData = (
  template: DocumentData,
  records: DataRecord[],
  options?: DataMergeOptions,
): DocumentData => {
  const recordsPerPage = options?.recordsPerPage ?? 'single';
  if (recordsPerPage !== 'single') {
    throw new Error('mergeDocumentData: recordsPerPage !== "single" is not supported (v1)');
  }

  const templatePages = template.pages ?? [];
  if (templatePages.length !== 1) {
    throw new Error('mergeDocumentData: template must be a single-page document (v1)');
  }

  const { lockups: _docLockups, stories: _docStories, tableStories: _docTableStories, ...restDoc } = template;
  if (records.length === 0) {
    return { ...restDoc, pages: [] };
  }

  const sourcePage = templatePages[0];
  const { pageNumber: _pageNumber, stories: _pageStories, guides: sourceGuides, ...restPage } = sourcePage;

  const mergedPages: PageData[] = records.map((record) => {
    const resolvedChildren = (sourcePage.children ?? []).map((frame) =>
      resolveFrameTreeContent(frame, record, options),
    );
    return {
      ...restPage,
      id: genUUID(),
      ...(sourceGuides !== undefined && {
        guides: sourceGuides.map((g) => ({ ...g, id: genUUID() })),
      }),
      children: resolvedChildren.map((frame) => stripLockupIdsFromFrame(cloneFrameDataWithNewIds(frame))),
    };
  });

  return { ...restDoc, pages: mergedPages };
};
