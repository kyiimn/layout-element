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
    visitStyle((item as TextInlineData).textInlineStyle, mapper);
  });
};

const visitParagraphStyle = (
  ps: ParagraphStyle | undefined,
  mapper: ColorNameMapper,
): void => {
  if (!ps || typeof ps !== "object") return;
  const listStyle = ps.listStyle;
  if (!listStyle || typeof listStyle !== "object") return;
  visitStyle(listStyle.markerStyle, mapper);
};

const visitParagraphBlocks = (
  paragraphs: ParagraphBlockStyle[] | undefined,
  mapper: ColorNameMapper,
): void => {
  forEachExistingArrayItem(paragraphs, (block) => {
    if (!block || typeof block !== "object") return;
    const b = block as ParagraphBlockStyle;
    visitStyle(b.textStyle, mapper);
    visitParagraphStyle(b.paragraphStyle, mapper);
  });
};

const visitTextFrame = (tf: TextFrameData, mapper: ColorNameMapper): void => {
  visitStyle(tf.textStyle, mapper);
  visitParagraphStyle(tf.paragraphStyle, mapper);
  visitParagraphBlocks(tf.paragraphs, mapper);
  visitInlineContent(tf.content, mapper);
  if (
    tf.columnRule &&
    typeof tf.columnRule === "object" &&
    typeof tf.columnRule.color === "string" &&
    tf.columnRule.color !== ""
  ) {
    const next = mapper(tf.columnRule.color);
    if (next !== tf.columnRule.color) safeWriteOwnProp(tf.columnRule, "color", next);
  }
};

const visitLegacyText = (td: TextData, mapper: ColorNameMapper): void => {
  visitStyle(td.textStyle, mapper);
};

const visitImage = (
  image: ImageData,
  mapper: ColorNameMapper,
  onImage?: (image: ImageData) => void,
): void => {
  if (typeof image.colorizeColor === "string" && image.colorizeColor !== "") {
    const next = mapper(image.colorizeColor);
    if (next !== image.colorizeColor) safeWriteOwnProp(image, "colorizeColor", next);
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
  if (typeof cell.backgroundColor === "string" && cell.backgroundColor !== "") {
    const next = mapper(cell.backgroundColor);
    if (next !== cell.backgroundColor) safeWriteOwnProp(cell, "backgroundColor", next);
  }
  if (typeof cell.diagonalColor === "string" && cell.diagonalColor !== "") {
    const next = mapper(cell.diagonalColor);
    if (next !== cell.diagonalColor) safeWriteOwnProp(cell, "diagonalColor", next);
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
  if (table.borders && typeof table.borders === "object") {
    for (const matrix of [table.borders.h, table.borders.v]) {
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
  if (typeof frame.backgroundColor === "string" && frame.backgroundColor !== "") {
    const next = mapper(frame.backgroundColor);
    if (next !== frame.backgroundColor) safeWriteOwnProp(frame, "backgroundColor", next);
  }
  if (typeof frame.borderColor === "string" && frame.borderColor !== "") {
    const next = mapper(frame.borderColor);
    if (next !== frame.borderColor) safeWriteOwnProp(frame, "borderColor", next);
  }
  if (frame.lineStyle && typeof frame.lineStyle.strokeColor === "string" && frame.lineStyle.strokeColor !== "") {
    const next = mapper(frame.lineStyle.strokeColor);
    if (next !== frame.lineStyle.strokeColor) safeWriteOwnProp(frame.lineStyle, "strokeColor", next);
  }
  const children = safeReadProp(frame, "children") as FrameData["children"];
  if (!children) return;
  if (Array.isArray(children)) {
    forEachExistingArrayItem(children, (child) => {
      if (child && typeof child === "object") {
        visitFrame(child as FrameData, mapper, onImage, visited, depth + 1);
      }
    });
    return;
  }
  if (typeof children !== "object") return;
  if (children.type === "text-frame") {
    visitTextFrame(children, mapper);
  } else if (children.type === "text") {
    visitLegacyText(children, mapper);
  } else if (children.type === "image") {
    visitImage(children, mapper, onImage);
  } else if (children.type === "table") {
    visitTable(children, mapper, onImage, visited, depth + 1);
  }
};

const visitStory = (story: StoryData, mapper: ColorNameMapper): void => {
  visitParagraphBlocks(story.paragraphs, mapper);
  visitInlineContent(story.content, mapper);
};

const visitNoteItem = (note: NoteItemData, mapper: ColorNameMapper): void => {
  visitParagraphBlocks(note.paragraphs, mapper);
  visitInlineContent(note.content, mapper);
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
  visitStyle(page.textStyle, mapper);
  visitParagraphStyle(page.paragraphStyle, mapper);
  forEachExistingArrayItem(page.children, (child) => {
    if (child && typeof child === "object") {
      visitFrame(child as FrameData, mapper, onImage, new WeakSet(), 0);
    }
  });
  forEachExistingArrayItem(page.stories, (story) => {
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
  if (Array.isArray(pages)) {
    forEachExistingArrayItem(pages, (page) => {
      if (!page || typeof page !== "object") return;
      visitPage(page as PageData, mapper, onImage);
    });
  } else if (Array.isArray(children)) {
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
      if (isPlainObjectRecord(ink) && ink.type === "spot" && typeof ink.name === "string" && ink.name !== "") {
        const next = mapper(ink.name);
        if (next !== ink.name) safeWriteOwnProp(ink, "name", next);
      }
    });
  });

  const docInkManager = safeReadProp(doc, "inkManager");
  const docInks = isPlainObjectRecord(docInkManager) ? safeReadProp(docInkManager, "inks") : undefined;
  if (includeInkManager && isPlainObjectRecord(docInks) && readOnly) {
    for (const [key, value] of safeObjectEntries(docInks)) {
      if (key !== "") mapper(key);
      if (isPlainObjectRecord(value) && typeof value.aliasTo === "string" && value.aliasTo !== "") {
        mapper(value.aliasTo);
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
      if (isPlainObjectRecord(value) && typeof value.aliasTo === "string" && value.aliasTo !== "") {
        if (mapper(value.aliasTo) !== value.aliasTo) {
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
      if (!isPlainObjectRecord(entry) || !("kind" in entry)) continue;
      if (entry.kind === "tint") {
        if (typeof entry.parentName === "string" && entry.parentName !== "") {
          const next = mapper(entry.parentName);
          if (next !== entry.parentName) safeWriteOwnProp(entry, "parentName", next);
        }
      } else if (entry.kind === "mixed-ink" && Array.isArray(entry.components)) {
        forEachExistingArrayItem(entry.components, (comp) => {
          if (
            isPlainObjectRecord(comp) &&
            comp.type === "spot" &&
            typeof comp.name === "string" &&
            comp.name !== ""
          ) {
            const next = mapper(comp.name);
            if (next !== comp.name) safeWriteOwnProp(comp, "name", next);
          }
        });
      }
    }
  }
};
