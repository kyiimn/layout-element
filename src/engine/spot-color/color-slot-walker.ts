/**
 * 문서 전역 색상 슬롯 순회 엔진 (L2 DOM-free).
 *
 * `color-references.ts`에서 추출되어 문서·페이지·프레임·표·셀·이미지·문단·
 * 스토리·각주/미주·마스터·스타일·Mixed Ink Group·Ink Manager·스와치 DAG의
 * 모든 색상 이름 슬롯 순회를 단일 모듈로 소유한다.
 *
 * @file src/engine/spot-color/color-slot-walker.ts
 */

import type {
  DocumentData,
  FrameData,
  ImageData,
  NoteItemData,
  PageData,
  ParagraphBlockStyle,
  ParagraphStyle,
  StoryData,
  TableCellData,
  TableData,
  TextData,
  TextFrameData,
  TextInlineData,
  TextInlineStyle,
  TextStyle,
} from "@/types";
import { forEachExistingArrayItem } from "../dense-array";
import { isForbiddenSwatchKey } from "./plate-identity";
import {
  MAX_RECURSION_DEPTH,
  isPlainObjectRecord,
  safeIsArray,
  safeObjectEntries,
  safeReadProp,
  safeWriteOwnProp,
} from "./safe-record";

/** 색상 이름 변환 함수 (동일 이름 반환 시 변경 없음). */
export type ColorNameMapper = (name: string) => string;

/**
 * `visitDocumentColorSlots` 순회 범위.
 * - `"all"`: 문서의 모든 색상 참조 슬롯(본문 + 카테고리 계획 대상)을 순회한다.
 * - `"body"`: 본문 슬롯만 순회한다.
 */
export type DocumentColorSlotScope = "all" | "body";

const STYLE_COLOR_FIELDS = [
  "color",
  "outlineColor",
  "underlineColor",
  "breaklineColor",
] as const;

const visitStyle = (
  style: Partial<TextStyle> | Partial<TextInlineStyle> | undefined,
  mapper: ColorNameMapper,
): void => {
  if (!style || typeof style !== "object") return;
  for (const field of STYLE_COLOR_FIELDS) {
    const value = safeReadProp(style, field);
    if (typeof value === "string" && value !== "") {
      const next = mapper(value);
      if (next !== value) safeWriteOwnProp(style, field, next);
    }
  }
};

const visitInlineContent = (
  content: string | (string | TextInlineData)[] | undefined,
  mapper: ColorNameMapper,
): void => {
  forEachExistingArrayItem(content, (item) => {
    if (!item || typeof item !== "object") return;
    visitStyle(safeReadProp(item, "textInlineStyle") as Partial<TextInlineStyle> | undefined, mapper);
  });
};

const visitParagraphStyle = (
  ps: ParagraphStyle | undefined,
  mapper: ColorNameMapper,
): void => {
  if (!ps || typeof ps !== "object") return;
  const listStyle = safeReadProp(ps, "listStyle");
  if (!listStyle || typeof listStyle !== "object") return;
  visitStyle(safeReadProp(listStyle, "markerStyle") as Partial<TextStyle> | undefined, mapper);
};

const visitParagraphBlocks = (
  paragraphs: ParagraphBlockStyle[] | undefined,
  mapper: ColorNameMapper,
): void => {
  forEachExistingArrayItem(paragraphs, (block) => {
    if (!block || typeof block !== "object") return;
    visitStyle(safeReadProp(block, "textStyle") as Partial<TextStyle> | undefined, mapper);
    visitParagraphStyle(safeReadProp(block, "paragraphStyle") as ParagraphStyle | undefined, mapper);
  });
};

const visitTextFrame = (tf: TextFrameData, mapper: ColorNameMapper): void => {
  visitStyle(safeReadProp(tf, "textStyle") as Partial<TextStyle> | undefined, mapper);
  visitParagraphStyle(safeReadProp(tf, "paragraphStyle") as ParagraphStyle | undefined, mapper);
  visitParagraphBlocks(safeReadProp(tf, "paragraphs") as ParagraphBlockStyle[] | undefined, mapper);
  visitInlineContent(safeReadProp(tf, "content") as string | (string | TextInlineData)[] | undefined, mapper);
  const columnRule = safeReadProp(tf, "columnRule");
  if (columnRule && typeof columnRule === "object") {
    const ruleColor = safeReadProp(columnRule, "color");
    if (typeof ruleColor === "string" && ruleColor !== "") {
      const next = mapper(ruleColor);
      if (next !== ruleColor) safeWriteOwnProp(columnRule, "color", next);
    }
  }
};

const visitLegacyText = (td: TextData, mapper: ColorNameMapper): void => {
  visitStyle(safeReadProp(td, "textStyle") as Partial<TextStyle> | undefined, mapper);
};

const visitImage = (
  image: ImageData,
  mapper: ColorNameMapper,
  onImage?: (image: ImageData) => void,
): void => {
  const colorizeColor = safeReadProp(image, "colorizeColor");
  if (typeof colorizeColor === "string" && colorizeColor !== "") {
    const next = mapper(colorizeColor);
    if (next !== colorizeColor) safeWriteOwnProp(image, "colorizeColor", next);
  }
  onImage?.(image);
};

const visitTableCell = (
  cell: TableCellData,
  mapper: ColorNameMapper,
  onImage: ((image: ImageData) => void) | undefined,
  visited: WeakSet<object>,
  depth: number,
): void => {
  if (!cell || typeof cell !== "object" || depth > MAX_RECURSION_DEPTH || visited.has(cell)) return;
  visited.add(cell);
  const bg = safeReadProp(cell, "backgroundColor");
  if (typeof bg === "string" && bg !== "") {
    const next = mapper(bg);
    if (next !== bg) safeWriteOwnProp(cell, "backgroundColor", next);
  }
  const diag = safeReadProp(cell, "diagonalColor");
  if (typeof diag === "string" && diag !== "") {
    const next = mapper(diag);
    if (next !== diag) safeWriteOwnProp(cell, "diagonalColor", next);
  }
  const children = safeReadProp(cell, "children");
  forEachExistingArrayItem(children, (child) => {
    if (child && typeof child === "object") {
      visitFrame(child as FrameData, mapper, onImage, visited, depth + 1);
    }
  });
};

const visitTable = (
  table: TableData,
  mapper: ColorNameMapper,
  onImage: ((image: ImageData) => void) | undefined,
  visited: WeakSet<object>,
  depth: number,
): void => {
  if (!table || typeof table !== "object" || depth > MAX_RECURSION_DEPTH || visited.has(table)) return;
  visited.add(table);
  const borders = safeReadProp(table, "borders");
  if (borders && typeof borders === "object") {
    for (const matrix of [safeReadProp(borders, "h"), safeReadProp(borders, "v")]) {
      forEachExistingArrayItem(matrix, (row) => {
        forEachExistingArrayItem(row, (face) => {
          if (!face || typeof face !== "object") return;
          const color = safeReadProp(face, "color");
          if (typeof color === "string" && color !== "") {
            const next = mapper(color);
            if (next !== color) safeWriteOwnProp(face, "color", next);
          }
        });
      });
    }
  }
  const rows = safeReadProp(table, "children");
  forEachExistingArrayItem(rows, (row) => {
    if (!row || typeof row !== "object") return;
    const cells = safeReadProp(row, "children");
    forEachExistingArrayItem(cells, (cell) => {
      if (cell && typeof cell === "object") {
        visitTableCell(cell as TableCellData, mapper, onImage, visited, depth + 1);
      }
    });
  });
};

const visitFrame = (
  frame: FrameData,
  mapper: ColorNameMapper,
  onImage: ((image: ImageData) => void) | undefined,
  visited: WeakSet<object>,
  depth: number,
): void => {
  if (!frame || typeof frame !== "object" || depth > MAX_RECURSION_DEPTH || visited.has(frame)) return;
  visited.add(frame);
  const bg = safeReadProp(frame, "backgroundColor");
  if (typeof bg === "string" && bg !== "") {
    const next = mapper(bg);
    if (next !== bg) safeWriteOwnProp(frame, "backgroundColor", next);
  }
  const border = safeReadProp(frame, "borderColor");
  if (typeof border === "string" && border !== "") {
    const next = mapper(border);
    if (next !== border) safeWriteOwnProp(frame, "borderColor", next);
  }
  const lineStyle = safeReadProp(frame, "lineStyle");
  if (lineStyle && typeof lineStyle === "object") {
    const strokeColor = safeReadProp(lineStyle, "strokeColor");
    if (typeof strokeColor === "string" && strokeColor !== "") {
      const next = mapper(strokeColor);
      if (next !== strokeColor) safeWriteOwnProp(lineStyle, "strokeColor", next);
    }
  }
  const children = safeReadProp(frame, "children") as FrameData["children"];
  if (!children) return;
  if (safeIsArray(children)) {
    forEachExistingArrayItem(children, (child) => {
      if (child && typeof child === "object") {
        visitFrame(child as FrameData, mapper, onImage, visited, depth + 1);
      }
    });
    return;
  }
  if (typeof children !== "object") return;
  const childType = safeReadProp(children, "type");
  if (childType === "text-frame") {
    visitTextFrame(children as TextFrameData, mapper);
  } else if (childType === "text") {
    visitLegacyText(children as TextData, mapper);
  } else if (childType === "image") {
    visitImage(children as ImageData, mapper, onImage);
  } else if (childType === "table") {
    visitTable(children as TableData, mapper, onImage, visited, depth + 1);
  }
};

const visitStory = (story: StoryData, mapper: ColorNameMapper): void => {
  visitParagraphBlocks(safeReadProp(story, "paragraphs") as ParagraphBlockStyle[] | undefined, mapper);
  visitInlineContent(safeReadProp(story, "content") as string | (string | TextInlineData)[] | undefined, mapper);
};

const visitNoteItem = (note: NoteItemData, mapper: ColorNameMapper): void => {
  visitParagraphBlocks(safeReadProp(note, "paragraphs") as ParagraphBlockStyle[] | undefined, mapper);
  visitInlineContent(safeReadProp(note, "content") as string | (string | TextInlineData)[] | undefined, mapper);
};

const visitNoteOptions = (options: unknown, mapper: ColorNameMapper): void => {
  if (typeof options !== "object" || options === null) return;
  for (const key of ["rule", "ruleAbove", "continuationRuleAbove"] as const) {
    const rule = safeReadProp(options, key);
    if (typeof rule !== "object" || rule === null) continue;
    const color = safeReadProp(rule, "color");
    if (typeof color === "string" && color !== "") {
      const next = mapper(color);
      if (next !== color) {
        safeWriteOwnProp(rule, "color", next);
      }
    }
  }
};

const visitPage = (
  page: PageData,
  mapper: ColorNameMapper,
  onImage?: (image: ImageData) => void,
): void => {
  if (!page || typeof page !== "object") return;
  visitStyle(safeReadProp(page, "textStyle") as Partial<TextStyle> | undefined, mapper);
  visitParagraphStyle(safeReadProp(page, "paragraphStyle") as ParagraphStyle | undefined, mapper);
  forEachExistingArrayItem(safeReadProp(page, "children"), (child) => {
    if (child && typeof child === "object") {
      visitFrame(child as FrameData, mapper, onImage, new WeakSet(), 0);
    }
  });
  forEachExistingArrayItem(safeReadProp(page, "stories"), (story) => {
    if (story && typeof story === "object") visitStory(story as StoryData, mapper);
  });
};

/**
 * 문서의 모든 색상 이름 슬롯을 단일 순회로 방문한다.
 *
 * `onRemapInkManager` 콜백이 주어지면 `inkManager.inks` 변경 필요 시 호출된다.
 */
export const walkDocumentColorSlots = (
  doc: DocumentData,
  mapper: ColorNameMapper,
  options?: {
    onImage?: (image: ImageData) => void;
    readOnly?: boolean;
    includeInkManager?: boolean;
    scope?: DocumentColorSlotScope;
    onRemapInkManager?: (doc: DocumentData, mapper: ColorNameMapper) => void;
  },
): void => {
  const onImage = options?.onImage;
  const readOnly = options?.readOnly ?? false;
  const includeInkManager = options?.includeInkManager ?? true;
  const scope: DocumentColorSlotScope = options?.scope ?? "all";

  // 구간 1: 본문 슬롯 SSOT
  visitStyle(safeReadProp(doc, "textStyle") as Partial<TextStyle> | undefined, mapper);
  visitParagraphStyle(safeReadProp(doc, "paragraphStyle") as ParagraphStyle | undefined, mapper);

  const pages = safeReadProp(doc, "pages");
  const children = safeReadProp(doc, "children");
  if (safeIsArray(pages)) {
    forEachExistingArrayItem(pages, (page) => {
      if (!page || typeof page !== "object") return;
      visitPage(page as PageData, mapper, onImage);
    });
  } else if (safeIsArray(children)) {
    forEachExistingArrayItem(children, (frame) => {
      if (!frame || typeof frame !== "object") return;
      visitFrame(frame as FrameData, mapper, onImage, new WeakSet(), 0);
    });
  }
  forEachExistingArrayItem(safeReadProp(doc, "stories"), (story) => {
    if (!story || typeof story !== "object") return;
    visitStory(story as StoryData, mapper);
  });
  forEachExistingArrayItem(safeReadProp(doc, "footnotes"), (note) => {
    if (!note || typeof note !== "object") return;
    visitNoteItem(note as NoteItemData, mapper);
  });
  forEachExistingArrayItem(safeReadProp(doc, "endnotes"), (note) => {
    if (!note || typeof note !== "object") return;
    visitNoteItem(note as NoteItemData, mapper);
  });
  forEachExistingArrayItem(safeReadProp(doc, "tableStories"), (tableStory) => {
    if (!tableStory || typeof tableStory !== "object") return;
    const table = safeReadProp(tableStory, "table") as TableData | undefined;
    if (table) visitTable(table, mapper, onImage, new WeakSet(), 0);
  });

  if (scope === "body") return;

  // 구간 2: 카테고리-계획 슬롯
  forEachExistingArrayItem(safeReadProp(doc, "masters"), (master) => {
    if (!master || typeof master !== "object") return;
    const m = master as { textStyle?: Partial<TextStyle>; paragraphStyle?: ParagraphStyle; pages?: PageData[] };
    const mTextStyle = safeReadProp(m, "textStyle") as Partial<TextStyle> | undefined;
    if (mTextStyle !== undefined) visitStyle(mTextStyle, mapper);
    visitParagraphStyle(safeReadProp(m, "paragraphStyle") as ParagraphStyle | undefined, mapper);
    forEachExistingArrayItem(safeReadProp(m, "pages"), (page) => {
      if (!page || typeof page !== "object") return;
      visitPage(page as PageData, mapper, onImage);
    });
  });
  forEachExistingArrayItem(safeReadProp(doc, "styles"), (style) => {
    if (!style || typeof style !== "object") return;
    visitStyle(safeReadProp(style, "textStyle") as Partial<TextStyle> | undefined, mapper);
    visitParagraphStyle(safeReadProp(style, "paragraphStyle") as ParagraphStyle | undefined, mapper);
  });
  visitNoteOptions(safeReadProp(doc, "footnoteOptions"), mapper);
  visitNoteOptions(safeReadProp(doc, "endnoteOptions"), mapper);

  forEachExistingArrayItem(safeReadProp(doc, "mixedInkGroups"), (group) => {
    if (!group || typeof group !== "object") return;
    const inks = safeReadProp(group, "inks");
    forEachExistingArrayItem(inks, (ink) => {
      if (!isPlainObjectRecord(ink)) return;
      const inkType = safeReadProp(ink, "type");
      const inkName = safeReadProp(ink, "name");
      if (inkType === "spot" && typeof inkName === "string" && inkName !== "") {
        const next = mapper(inkName);
        if (next !== inkName) safeWriteOwnProp(ink, "name", next);
      }
    });
  });

  const docInkManager = safeReadProp(doc, "inkManager");
  const docInks = isPlainObjectRecord(docInkManager) ? safeReadProp(docInkManager, "inks") : undefined;
  if (includeInkManager && isPlainObjectRecord(docInks) && readOnly) {
    for (const [key, value] of safeObjectEntries(docInks)) {
      if (key !== "") mapper(key);
      if (!isPlainObjectRecord(value)) continue;
      const aliasTo = safeReadProp(value, "aliasTo");
      if (typeof aliasTo === "string" && aliasTo !== "") {
        mapper(aliasTo);
      }
    }
  } else if (includeInkManager && isPlainObjectRecord(docInks)) {
    let inkNeedsRemap = false;
    for (const [key, value] of safeObjectEntries(docInks)) {
      const mappedKey = key !== "" ? mapper(key) : key;
      if (mappedKey !== key) {
        inkNeedsRemap = true;
        break;
      }
      if (!isPlainObjectRecord(value)) continue;
      const aliasTo = safeReadProp(value, "aliasTo");
      if (typeof aliasTo === "string" && aliasTo !== "") {
        if (mapper(aliasTo) !== aliasTo) {
          inkNeedsRemap = true;
          break;
        }
      }
    }
    if (inkNeedsRemap) {
      options?.onRemapInkManager?.(doc, mapper);
    }
  }

  const docColors = safeReadProp(doc, "colors");
  if (isPlainObjectRecord(docColors)) {
    for (const [swatchKey, entry] of safeObjectEntries(docColors)) {
      if (isForbiddenSwatchKey(swatchKey)) continue;
      if (!isPlainObjectRecord(entry)) continue;
      const entryKind = safeReadProp(entry, "kind");
      if (entryKind === "tint") {
        const parentName = safeReadProp(entry, "parentName");
        if (typeof parentName === "string" && parentName !== "") {
          const next = mapper(parentName);
          if (next !== parentName) safeWriteOwnProp(entry, "parentName", next);
        }
      } else if (entryKind === "mixed-ink") {
        const components = safeReadProp(entry, "components");
        if (safeIsArray(components)) {
          forEachExistingArrayItem(components, (comp) => {
            if (!isPlainObjectRecord(comp)) return;
            const compType = safeReadProp(comp, "type");
            const compName = safeReadProp(comp, "name");
            if (compType === "spot" && typeof compName === "string" && compName !== "") {
              const next = mapper(compName);
              if (next !== compName) safeWriteOwnProp(comp, "name", next);
            }
          });
        }
      }
    }
  }
};
