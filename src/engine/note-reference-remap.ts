/**
 * 프레임 서브트리의 각주/미주 참조 토큰을 수집·재매핑하는 순수 모듈.
 *
 * 프레임 복사·붙여넣기에서 참조 토큰(`footnoteId`/`endnoteId`)은 원본 레지스트리
 * id를 그대로 담고 있어, 붙여넣은 프레임이 원본 노트를 공유하거나(복사) 고아
 * 참조가 된다(잘라내기). 이 모듈은 복사 시 참조 id를 수집하고, 붙여넣기 시
 * 참조 id를 새 id로 재발급하며 새 레지스트리 엔트리(`NoteItemData`)를 산출한다.
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/note-reference-remap.ts
 */

import type {
  FrameData,
  ImageData,
  NoteItemData,
  TableCellData,
  TableData,
  TableRowData,
  TextData,
  TextFrameData,
  TextInlineData,
} from "../types";
import { genUUID } from "../utils/gen-uuid";
import { collectReferencedInlineIdsFromFrames } from "./document-cleanup";

/** 프레임 서브트리에서 참조 중인 각주/미주 id 목록을 수집한다 (복사용). */
export const collectReferencedNoteIds = (
  frames: readonly FrameData[],
): { footnoteIds: string[]; endnoteIds: string[] } => {
  const refs = collectReferencedInlineIdsFromFrames(frames);
  return { footnoteIds: [...refs.footnoteIds], endnoteIds: [...refs.endnoteIds] };
};

type NoteIdMap = ReadonlyMap<string, string>;

const remapInlineContent = (
  content: string | (string | TextInlineData)[] | undefined,
  footnoteMap: NoteIdMap,
  endnoteMap: NoteIdMap,
): string | (string | TextInlineData)[] | undefined => {
  if (typeof content === "string" || content === undefined) return content;
  return content.map((item) => {
    if (typeof item === "string") return item;
    if (item.footnoteId !== undefined && footnoteMap.has(item.footnoteId)) {
      return { ...item, footnoteId: footnoteMap.get(item.footnoteId) };
    }
    if (item.endnoteId !== undefined && endnoteMap.has(item.endnoteId)) {
      return { ...item, endnoteId: endnoteMap.get(item.endnoteId) };
    }
    return item;
  });
};

const remapTable = (table: TableData, footnoteMap: NoteIdMap, endnoteMap: NoteIdMap): TableData => ({
  ...table,
  ...(table.children !== undefined
    ? {
        children: table.children.map(
          (row: TableRowData): TableRowData => ({
            ...row,
            children: row.children.map(
              (cell: TableCellData): TableCellData => ({
                ...cell,
                children: cell.children.map((frame) => remapFrame(frame, footnoteMap, endnoteMap)),
              }),
            ),
          }),
        ),
      }
    : {}),
});

const remapLeaf = (
  leaf: TextFrameData | TextData | ImageData | TableData,
  footnoteMap: NoteIdMap,
  endnoteMap: NoteIdMap,
): TextFrameData | TextData | ImageData | TableData => {
  switch (leaf.type) {
    case "text-frame":
      return { ...leaf, content: remapInlineContent(leaf.content, footnoteMap, endnoteMap) };
    case "text":
    case "image":
      return leaf;
    case "table":
      return remapTable(leaf, footnoteMap, endnoteMap);
  }
};

const remapFrame = (frame: FrameData, footnoteMap: NoteIdMap, endnoteMap: NoteIdMap): FrameData => {
  const children = frame.children;
  return {
    ...frame,
    ...(children !== undefined
      ? {
          children: Array.isArray(children)
            ? children.map((child) => remapFrame(child, footnoteMap, endnoteMap))
            : remapLeaf(children, footnoteMap, endnoteMap),
        }
      : {}),
  };
};

export type RemappedNoteReferences = {
  frames: FrameData[];
  footnotes: NoteItemData[];
  endnotes: NoteItemData[];
};

/**
 * 프레임 서브트리의 각주/미주 참조 id를 새 id로 재매핑하고, 대응하는 새
 * 레지스트리 엔트리를 산출한다 (붙여넣기용).
 *
 * `footnotes`/`endnotes`는 복사 시점에 수집한 원본 노트 본문이다. 참조된 id만
 * 재매핑되며, 매핑되지 않은 id(원본 레지스트리에 없는 고아 참조)는 그대로 둔다.
 *
 * @param frames - 복사된 프레임 서브트리 (원본 참조 id 보유)
 * @param footnotes - 복사 시점에 수집한 원본 각주 본문
 * @param endnotes - 복사 시점에 수집한 원본 미주 본문
 * @returns 참조가 재매핑된 프레임과 새 id의 레지스트리 엔트리
 */
export const remapNoteReferences = (
  frames: readonly FrameData[],
  footnotes: readonly NoteItemData[],
  endnotes: readonly NoteItemData[],
): RemappedNoteReferences => {
  const refs = collectReferencedInlineIdsFromFrames(frames);

  const footnoteById = new Map(footnotes.map((f) => [f.id, f]));
  const endnoteById = new Map(endnotes.map((e) => [e.id, e]));

  const footnoteMap = new Map<string, string>();
  for (const id of refs.footnoteIds) {
    if (footnoteById.has(id)) footnoteMap.set(id, `fn-${genUUID()}`);
  }
  const endnoteMap = new Map<string, string>();
  for (const id of refs.endnoteIds) {
    if (endnoteById.has(id)) endnoteMap.set(id, `en-${genUUID()}`);
  }

  const remappedFrames = frames.map((frame) => remapFrame(frame, footnoteMap, endnoteMap));

  const newFootnotes: NoteItemData[] = [];
  for (const [oldId, newId] of footnoteMap.entries()) {
    const orig = footnoteById.get(oldId);
    if (orig !== undefined) newFootnotes.push({ ...orig, id: newId });
  }
  const newEndnotes: NoteItemData[] = [];
  for (const [oldId, newId] of endnoteMap.entries()) {
    const orig = endnoteById.get(oldId);
    if (orig !== undefined) newEndnotes.push({ ...orig, id: newId });
  }

  return { frames: remappedFrames, footnotes: newFootnotes, endnotes: newEndnotes };
};
