/**
 * 문서 전역 스와치 참조 재기록기 (DOM 무의존 순수 모듈).
 *
 * 문서 내 모든 색상 참조 15개 경로(스타일·프레임·이미지·표·각주 구분선·스와치 DAG·
 * Mixed Ink Group·Ink Manager)를 단일 순회기로 방문해 이름 변경·치환·병합·미사용
 * 판정·참조 계수를 원자적으로 수행한다.
 *
 * @file src/engine/color-references.ts
 */

import type {
  BaseColorSwatch,
  CMYKColorSet,
  ColorSwatchEntry,
  DocumentData,
  FrameData,
  ImageData,
  MixedInkColorSwatch,
  MixedInkComponent,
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
import {
  MAX_DEVICEN_CHANNELS,
  PDF_PROCESS_COLORANT_NAMES,
  SYSTEM_SWATCH_BLACK,
  SYSTEM_SWATCH_NAMES,
  SYSTEM_SWATCH_NONE,
  SYSTEM_SWATCH_PAPER,
} from "@/types";
import { forEachExistingArrayItem, mapDense } from "./dense-array";
import { collectPlacedSpotPlateKeys } from "./document-normalize";
import {
  deduplicateMixedInkGroupInks,
  mergeMixedInkComponentsByPlate,
} from "./spot-color/mixed-ink-rules";
import {
  isCustomSpotBaseSwatch,
  isForbiddenSwatchKey,
  isLegacyCmykColor,
  isPlainObjectRecord,
  isReservedSpotColorantName,
  isValidIdentifierString,
  isValidMixedInkSpotComponent,
  MAX_RECURSION_DEPTH,
  normalizeReservedLookupName,
  normalizeSpotColorantName,
  normalizeSpotPlateKey,
  resolveEffectiveSpotName,
  safeHasOwn,
  safeObjectEntries,
  safeObjectKeys,
  safeReadProp,
  safeShallowClonePlainRecord,
  safeStructuredClone,
  tryNormalizeSwatchEntry,
} from "./color-resolver";
import {
  breakInkAliasCycles,
  remapInkOverridesMap,
  isValidCustomSpotAliasSwatch,
  isValidInkAliasTargetName,
  isValidInkManagerKey,
} from "./ink-alias";
import { clampTintPercent } from "./tint";

/** 스타일 객체에서 색상 이름을 보유하는 4개 필드. */
const STYLE_COLOR_FIELDS = ["color", "underlineColor", "breaklineColor", "outlineColor"] as const;

/**
 * 시스템 예약 스와치 또는 PDF 프로세스 원색 이름인지 판정한다.
 *
 * @param name - 스와치 이름
 * @returns 보호 대상 이름이면 true
 * @throws 없음
 */
const isProtectedSwatchName = (name: string): boolean =>
  SYSTEM_SWATCH_NAMES.has(normalizeReservedLookupName(name))
  || isReservedSpotColorantName(name);

/**
 * 대상 스와치 이름이 비(非)별색 잉크 키인지 판정한다.
 *
 * @param doc - 스와치 정의를 조회할 문서.
 * @param name - remap된 Ink Manager 키.
 * @returns 시스템/프로세스 이름이거나 색상 셋의 명시적 프로세스 스와치이면 true.
 * @throws This function does not throw.
 */
const isNonSpotInkTarget = (doc: DocumentData, name: string): boolean => {
  if (isProtectedSwatchName(name)) return true;
  const entry =
    isPlainObjectRecord(doc.colors)
    && safeHasOwn(doc.colors, name)
      ? safeReadProp(doc.colors, name)
      : undefined;
  if (entry === undefined) return false;
  const normalized = tryNormalizeSwatchEntry(entry as ColorSwatchEntry);
  if (normalized === undefined) return true;
  if (normalized.kind !== "base" || normalized.colorType === "process") return true;
  return normalized.systemRole !== undefined;
};

const isInvalidAliasTarget = (doc: DocumentData, name: string): boolean => {
  if (!isValidInkAliasTargetName(name)) return true;
  if (PDF_PROCESS_COLORANT_NAMES.has(name)) return false;
  if (!isPlainObjectRecord(doc.colors)) return false;
  if (safeHasOwn(doc.colors, name)) {
    const entry = safeReadProp(doc.colors, name);
    if (entry === undefined) return false;
    return !isValidCustomSpotAliasSwatch(name, entry);
  }
  const targetPlate = normalizeSpotPlateKey(name);
  for (const [k, entry] of safeObjectEntries(doc.colors)) {
    if (isForbiddenSwatchKey(k)) continue;
    if (normalizeSpotPlateKey(k) === targetPlate) {
      if (entry === undefined) return false;
      return !isValidCustomSpotAliasSwatch(k, entry);
    }
  }
  return false;
};

/** 색상 이름 변환 함수 (동일 이름 반환 시 변경 없음). */
type NameMapper = (name: string) => string;

const safeWriteProp = (target: object, key: string, value: unknown): boolean => {
  try {
    if (Object.isFrozen(target)) return false;
    (target as Record<string, unknown>)[key] = value;
    return true;
  } catch {
    return false;
  }
};

const safeDeleteProp = (target: object, key: string): boolean => {
  if (Object.isFrozen(target)) return false;
  try {
    return Reflect.deleteProperty(target, key);
  } catch {
    return false;
  }
};

/**
 * 스타일 객체의 4개 색상 필드를 변환한다.
 *
 * @param style - TextStyle/TextInlineStyle 또는 부분 스타일
 * @param mapper - 색상 이름 변환 함수
 * @returns 없음 (제자리 변이)
 * @throws 없음
 */
const visitStyle = (style: Partial<TextStyle> | Partial<TextInlineStyle> | undefined, mapper: NameMapper): void => {
  if (!style || typeof style !== "object") return;
  for (const field of STYLE_COLOR_FIELDS) {
    const value = safeReadProp(style, field);
    if (typeof value === "string" && value !== "") {
      const next = mapper(value);
      if (next !== value) safeWriteProp(style, field, next);
    }
  }
};

/**
 * 인라인 콘텐츠 배열의 textInlineStyle을 방문한다.
 *
 * @param content - 텍스트 콘텐츠 (문자열 또는 인라인 런 배열)
 * @param mapper - 색상 이름 변환 함수
 * @returns 없음
 * @throws 없음
 */
const visitInlineContent = (
  content: string | (string | TextInlineData)[] | undefined,
  mapper: NameMapper,
): void => {
  forEachExistingArrayItem(content, (item) => {
    if (!item || typeof item !== "object") return;
    visitStyle((item as TextInlineData).textInlineStyle, mapper);
  });
};

/**
 * ParagraphStyle의 `listStyle.markerStyle`을 방문한다.
 *
 * @param ps - 문단 스타일
 * @param mapper - 색상 이름 변환 함수
 * @returns 없음
 * @throws 없음
 */
const visitParagraphStyle = (
  ps: ParagraphStyle | undefined,
  mapper: NameMapper,
): void => {
  if (!ps || typeof ps !== "object") return;
  const listStyle = ps.listStyle;
  if (!listStyle || typeof listStyle !== "object") return;
  visitStyle(listStyle.markerStyle, mapper);
};

/**
 * 문단 블록 스타일 배열의 textStyle 및 paragraphStyle.listStyle.markerStyle을 방문한다.
 *
 * @param paragraphs - 문단 블록 배열
 * @param mapper - 색상 이름 변환 함수
 * @returns 없음
 * @throws 없음
 */
const visitParagraphBlocks = (
  paragraphs: ParagraphBlockStyle[] | undefined,
  mapper: NameMapper,
): void => {
  forEachExistingArrayItem(paragraphs, (block) => {
    if (!block || typeof block !== "object") return;
    const b = block as ParagraphBlockStyle;
    visitStyle(b.textStyle, mapper);
    visitParagraphStyle(b.paragraphStyle, mapper);
  });
};

/**
 * TextFrameData의 모든 색상 이름 슬롯을 방문한다.
 *
 * @param tf - 텍스트 프레임 데이터
 * @param mapper - 색상 이름 변환 함수
 * @returns 없음
 * @throws 없음
 */
const visitTextFrame = (tf: TextFrameData, mapper: NameMapper): void => {
  visitStyle(tf.textStyle, mapper);
  visitParagraphStyle(tf.paragraphStyle, mapper);
  visitParagraphBlocks(tf.paragraphs, mapper);
  visitInlineContent(tf.content, mapper);
  if (tf.columnRule && typeof tf.columnRule === "object" && typeof tf.columnRule.color === "string" && tf.columnRule.color !== "") {
    const next = mapper(tf.columnRule.color);
    if (next !== tf.columnRule.color) safeWriteProp(tf.columnRule, "color", next);
  }
};

/**
 * TextData(레거시)의 textStyle을 방문한다.
 *
 * @param td - 레거시 텍스트 데이터
 * @param mapper - 색상 이름 변환 함수
 * @returns 없음
 * @throws 없음
 */
const visitLegacyText = (td: TextData, mapper: NameMapper): void => {
  visitStyle(td.textStyle, mapper);
};

/**
 * ImageData의 colorizeColor와 placedSpotInks를 방문한다.
 *
 * @param image - 이미지 데이터
 * @param mapper - 색상 이름 변환 함수
 * @param onImage - 이미지 데이터 콜백 (placedSpotInks 수집용)
 * @returns 없음
 * @throws 없음
 */
const visitImage = (image: ImageData, mapper: NameMapper, onImage?: (image: ImageData) => void): void => {
  if (typeof image.colorizeColor === "string" && image.colorizeColor !== "") {
    const next = mapper(image.colorizeColor);
    if (next !== image.colorizeColor) safeWriteProp(image, "colorizeColor", next);
  }
  onImage?.(image);
};

/**
 * TableCellData의 배경/대각선 색상과 내부 프레임을 방문한다.
 *
 * @param cell - 셀 데이터
 * @param mapper - 색상 이름 변환 함수
 * @param onImage - 이미지 콜백
 * @returns 없음
 * @throws 없음
 */
const visitTableCell = (
  cell: TableCellData,
  mapper: NameMapper,
  onImage: ((image: ImageData) => void) | undefined,
  visited: WeakSet<object>,
  depth: number,
): void => {
  if (!cell || typeof cell !== "object" || depth > MAX_RECURSION_DEPTH || visited.has(cell)) return;
  visited.add(cell);
  if (typeof cell.backgroundColor === "string" && cell.backgroundColor !== "") {
    const next = mapper(cell.backgroundColor);
    if (next !== cell.backgroundColor) safeWriteProp(cell, "backgroundColor", next);
  }
  if (typeof cell.diagonalColor === "string" && cell.diagonalColor !== "") {
    const next = mapper(cell.diagonalColor);
    if (next !== cell.diagonalColor) safeWriteProp(cell, "diagonalColor", next);
  }
  const children = safeReadProp(cell, "children");
  forEachExistingArrayItem(children, (child) => {
    if (child && typeof child === "object") visitFrame(child as FrameData, mapper, onImage, visited, depth + 1);
  });
};

/**
 * TableData의 보더 면·셀·행을 방문한다.
 *
 * @param table - 테이블 데이터
 * @param mapper - 색상 이름 변환 함수
 * @param onImage - 이미지 콜백
 * @returns 없음
 * @throws 없음
 */
const visitTable = (
  table: TableData,
  mapper: NameMapper,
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
            if (next !== color) safeWriteProp(face, "color", next);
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
      if (cell && typeof cell === "object") visitTableCell(cell as TableCellData, mapper, onImage, visited, depth + 1);
    });
  });
};

/**
 * FrameData의 배경/테두리/직선 색상과 자식 콘텐츠를 재귀 방문한다.
 *
 * @param frame - 프레임 데이터
 * @param mapper - 색상 이름 변환 함수
 * @param onImage - 이미지 콜백
 * @returns 없음
 * @throws 없음
 */
const visitFrame = (
  frame: FrameData,
  mapper: NameMapper,
  onImage: ((image: ImageData) => void) | undefined,
  visited: WeakSet<object>,
  depth: number,
): void => {
  if (!frame || typeof frame !== "object" || depth > MAX_RECURSION_DEPTH || visited.has(frame)) return;
  visited.add(frame);
  if (typeof frame.backgroundColor === "string" && frame.backgroundColor !== "") {
    const next = mapper(frame.backgroundColor);
    if (next !== frame.backgroundColor) safeWriteProp(frame, "backgroundColor", next);
  }
  if (typeof frame.borderColor === "string" && frame.borderColor !== "") {
    const next = mapper(frame.borderColor);
    if (next !== frame.borderColor) safeWriteProp(frame, "borderColor", next);
  }
  if (frame.lineStyle && typeof frame.lineStyle.strokeColor === "string" && frame.lineStyle.strokeColor !== "") {
    const next = mapper(frame.lineStyle.strokeColor);
    if (next !== frame.lineStyle.strokeColor) safeWriteProp(frame.lineStyle, "strokeColor", next);
  }
  const children = safeReadProp(frame, "children") as FrameData["children"];
  if (!children) return;
  if (Array.isArray(children)) {
    forEachExistingArrayItem(children, (child) => {
      if (child && typeof child === "object") visitFrame(child as FrameData, mapper, onImage, visited, depth + 1);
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

/**
 * StoryData의 문단/인라인 스타일을 방문한다.
 *
 * @param story - 스토리 데이터
 * @param mapper - 색상 이름 변환 함수
 * @returns 없음
 * @throws 없음
 */
const visitStory = (story: StoryData, mapper: NameMapper): void => {
  visitParagraphBlocks(story.paragraphs, mapper);
  visitInlineContent(story.content, mapper);
};

/**
 * Footnote/Endnote 본문 아이템의 스타일을 방문한다.
 *
 * @param note - 노트 아이템
 * @param mapper - 색상 이름 변환 함수
 * @returns 없음
 * @throws 없음
 */
const visitNoteItem = (note: NoteItemData, mapper: NameMapper): void => {
  visitParagraphBlocks(note.paragraphs, mapper);
  visitInlineContent(note.content, mapper);
};

/**
 * 각주/미주 옵션의 구분선 색상(`rule`/`ruleAbove`/`continuationRuleAbove`)을 방문한다.
 *
 * @param options - 각주/미주 옵션 객체
 * @param mapper - 색상 이름 변환 함수
 * @returns 없음
 * @throws 없음
 */
const visitNoteOptions = (options: unknown, mapper: NameMapper): void => {
  if (typeof options !== "object" || options === null) return;
  for (const key of ["rule", "ruleAbove", "continuationRuleAbove"] as const) {
    const rule = safeReadProp(options, key);
    if (typeof rule !== "object" || rule === null) continue;
    const color = safeReadProp(rule, "color");
    if (typeof color === "string" && color !== "") {
      const next = mapper(color);
      if (next !== color) {
        safeWriteProp(rule, "color", next);
      }
    }
  }
};

/**
 * 페이지의 기본 스타일·프레임·레거시 스토리를 방문한다.
 *
 * @param page - 페이지 데이터
 * @param mapper - 색상 이름 변환 함수
 * @param onImage - 이미지 콜백
 * @returns 없음
 * @throws 없음
 */
const visitPage = (page: PageData, mapper: NameMapper, onImage?: (image: ImageData) => void): void => {
  if (!page || typeof page !== "object") return;
  visitStyle(page.textStyle, mapper);
  visitParagraphStyle(page.paragraphStyle, mapper);
  forEachExistingArrayItem(page.children, (child) => {
    if (child && typeof child === "object") visitFrame(child as FrameData, mapper, onImage, new WeakSet(), 0);
  });
  forEachExistingArrayItem(page.stories, (story) => {
    if (story && typeof story === "object") visitStory(story as StoryData, mapper);
  });
};

/**
 * 문서의 모든 색상 이름 슬롯(15개 경로 + 확장 경로)을 단일 순회로 방문한다.
 *
 * @param doc - 문서 데이터
 * @param mapper - 색상 이름 변환 함수
 * @param onImage - 이미지 콜백 (선택)
 * @returns 없음
 * @throws 없음
 */
/**
 * `visitDocumentColorSlots` 순회 범위.
 * - `"all"`: 문서의 모든 색상 참조 슬롯(본문 + 카테고리 계획 대상)을 순회한다.
 * - `"body"`: `book-sync.ts`에서 별도 카테고리 플래너(`planColors`, `planNamedStyles`,
 *   `planMasters`, `planOptionsObject`, `planMixedInkGroups`, `planInkManager`)로
 *   관리되지 않는 본문 슬롯(`textStyle`, `paragraphStyle`, `pages`/`children`,
 *   `stories`, `footnotes`, `endnotes`, `tableStories`)만 순회한다.
 */
export type DocumentColorSlotScope = "all" | "body";

export const visitDocumentColorSlots = (
  doc: DocumentData,
  mapper: NameMapper,
  onImage?: (image: ImageData) => void,
  readOnly = false,
  includeInkManager = true,
  scope: DocumentColorSlotScope = "all",
): void => {
  // 구간 1: 본문 슬롯 SSOT (scope === "body" | "all" 공통)
  visitStyle(doc.textStyle, mapper);
  visitParagraphStyle(doc.paragraphStyle, mapper);

  if (Array.isArray(doc.pages)) {
    forEachExistingArrayItem(doc.pages, (page) => {
      if (!page || typeof page !== "object") return;
      visitPage(page as PageData, mapper, onImage);
    });
  } else if (Array.isArray(doc.children)) {
    // WU-P58-03 (B-04): document-cleanup.ts와 대칭 — 비정규화 레거시 문서의 doc.children 순회
    forEachExistingArrayItem(doc.children, (frame) => {
      if (!frame || typeof frame !== "object") return;
      visitFrame(frame as FrameData, mapper, onImage, new WeakSet(), 0);
    });
  }
  forEachExistingArrayItem(doc.stories, (story) => {
    if (!story || typeof story !== "object") return;
    visitStory(story as StoryData, mapper);
  });
  forEachExistingArrayItem(doc.footnotes, (note) => {
    if (!note || typeof note !== "object") return;
    visitNoteItem(note as NoteItemData, mapper);
  });
  forEachExistingArrayItem(doc.endnotes, (note) => {
    if (!note || typeof note !== "object") return;
    visitNoteItem(note as NoteItemData, mapper);
  });
  forEachExistingArrayItem(doc.tableStories, (tableStory) => {
    if (!tableStory || typeof tableStory !== "object") return;
    const table = (tableStory as { table?: TableData }).table;
    if (table) visitTable(table, mapper, onImage, new WeakSet(), 0);
  });

  if (scope === "body") return;

  // 구간 2: 카테고리-계획 슬롯 (scope === "all" 전용)
  forEachExistingArrayItem(doc.masters, (master) => {
    if (!master || typeof master !== "object") return;
    const m = master as { textStyle?: Partial<TextStyle>; paragraphStyle?: ParagraphStyle; pages?: PageData[] };
    if (m.textStyle !== undefined) visitStyle(m.textStyle, mapper);
    visitParagraphStyle(m.paragraphStyle, mapper);
    forEachExistingArrayItem(m.pages, (page) => {
      if (!page || typeof page !== "object") return;
      visitPage(page as PageData, mapper, onImage);
    });
  });
  forEachExistingArrayItem(doc.styles, (style) => {
    if (!style || typeof style !== "object") return;
    const s = style as { textStyle?: Partial<TextStyle>; paragraphStyle?: ParagraphStyle };
    visitStyle(s.textStyle, mapper);
    visitParagraphStyle(s.paragraphStyle, mapper);
  });
  visitNoteOptions(doc.footnoteOptions, mapper);
  visitNoteOptions(doc.endnoteOptions, mapper);

  forEachExistingArrayItem(doc.mixedInkGroups, (group) => {
    if (!group || typeof group !== "object") return;
    const inks = safeReadProp(group, "inks");
    forEachExistingArrayItem(inks, (ink) => {
      if (isPlainObjectRecord(ink) && ink.type === "spot" && typeof ink.name === "string" && ink.name !== "") {
        const next = mapper(ink.name);
        if (next !== ink.name) safeWriteProp(ink, "name", next);
      }
    });
  });

  if (includeInkManager && isPlainObjectRecord(doc.inkManager?.inks) && readOnly) {
    for (const [key, value] of safeObjectEntries(doc.inkManager.inks)) {
      if (key !== "") mapper(key);
      if (isPlainObjectRecord(value) && typeof value.aliasTo === "string" && value.aliasTo !== "") {
        mapper(value.aliasTo);
      }
    }
  } else if (includeInkManager && isPlainObjectRecord(doc.inkManager?.inks)) {
    const inks = doc.inkManager.inks;
    let inkNeedsRemap = false;
    for (const [key, value] of safeObjectEntries(inks)) {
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
      finalizeRemappedInkManagerInPlace(doc, mapper);
    }
  }

  if (isPlainObjectRecord(doc.colors)) {
    for (const [swatchKey, entry] of safeObjectEntries(doc.colors)) {
      if (isForbiddenSwatchKey(swatchKey)) continue;
      if (!isPlainObjectRecord(entry) || !("kind" in entry)) continue;
      if (entry.kind === "tint") {
        if (typeof entry.parentName === "string" && entry.parentName !== "") {
          const next = mapper(entry.parentName);
          if (next !== entry.parentName) safeWriteProp(entry, "parentName", next);
        }
      } else if (entry.kind === "mixed-ink" && Array.isArray(entry.components)) {
        forEachExistingArrayItem(entry.components, (comp) => {
          if (
            isPlainObjectRecord(comp)
            && comp.type === "spot"
            && typeof comp.name === "string"
            && comp.name !== ""
          ) {
            const next = mapper(comp.name);
            if (next !== comp.name) safeWriteProp(comp, "name", next);
          }
        });
      }
    }
  }
};

/**
 * `colors` 맵의 키를 이름 변경한다 (원본 불변).
 *
 * @param colors - 원본 색상 셋
 * @param from - 기존 키
 * @param to - 새 키
 * @returns 키가 교체된 새 색상 셋
 * @throws {Error} 대상 키가 이미 존재할 때
 */
const renameColorSetKey = (
  colors: CMYKColorSet | undefined,
  from: string,
  to: string,
): CMYKColorSet | undefined => {
  if (isForbiddenSwatchKey(to)) {
    throw new Error(`Invalid target swatch name "${to}"`);
  }
  if (!colors || from === to) return colors;
  if (!safeHasOwn(colors, from)) return colors;
  if (safeHasOwn(colors, to)) {
    throw new Error(`Cannot rename swatch "${from}" to existing swatch "${to}"`);
  }
  const next: CMYKColorSet = {};
  for (const [key, value] of safeObjectEntries(colors)) {
    if (isForbiddenSwatchKey(key)) continue;
    if (key === from) {
      next[to] = value as ColorSwatchEntry;
      continue;
    }
    next[key] = value as ColorSwatchEntry;
  }
  return next;
};

/**
 * `colors` 맵에서 지정 키들을 제거한다 (원본 불변).
 *
 * @param colors - 원본 색상 셋
 * @param removeNames - 제거할 키 집합
 * @returns 키 제거된 새 색상 셋
 * @throws 없음
 */
const removeColorSetKeys = (
  colors: CMYKColorSet | undefined,
  removeNames: ReadonlySet<string>,
): CMYKColorSet | undefined => {
  if (!colors) return colors;
  const next: CMYKColorSet = {};
  for (const [key, value] of safeObjectEntries(colors)) {
    if (isForbiddenSwatchKey(key)) continue;
    if (!removeNames.has(key)) next[key] = value as ColorSwatchEntry;
  }
  return next;
};

/**
 * Mixed Ink 성분 이름의 물리 별색 판 키를 색상 맵의 `spotName` 기준으로 해석한다.
 *
 * @param colors - 문서 색상 셋 (미지정 시 키 자체 사용)
 * @param swatchKey - 성분 스와치 키
 * @returns 정규화된 물리 별색 판 키
 * @throws 없음
 */
export const resolveMixedSpotPlateKey = (
  colors: CMYKColorSet | undefined,
  swatchKey: string,
): string => {
  const raw =
    colors !== undefined && safeHasOwn(colors, swatchKey)
      ? safeReadProp(colors, swatchKey)
      : undefined;
  const normalized = raw !== undefined ? tryNormalizeSwatchEntry(raw as ColorSwatchEntry) : undefined;
  const normalizedSpotName =
    normalized !== undefined ? safeReadProp(normalized, "spotName") : undefined;
  const rawSpotName =
    normalized !== undefined &&
    normalized.kind === "base" &&
    typeof normalizedSpotName === "string" &&
    normalizedSpotName.trim().length > 0
      ? normalizedSpotName
      : swatchKey;
  return normalizeSpotPlateKey(rawSpotName);
};

export const mergeMixedComponents = (
  components: MixedInkComponent[],
  colors?: CMYKColorSet,
): MixedInkComponent[] =>
  mergeMixedInkComponentsByPlate(
    components,
    (comp) => resolveMixedSpotPlateKey(colors, comp.name),
  );

/**
 * 프로세스 Base 스와치를 DeviceN 프로세스 채널 성분으로 분해한다.
 *
 * @param swatch - 프로세스 Base 스와치
 * @param componentTint - 원 성분 Tint (0–100)
 * @returns 4색 프로세스 성분 목록 (0 채널은 생략)
 * @throws 없음
 */
export const decomposeProcessSwatch = (
  swatch: BaseColorSwatch,
  componentTint: number,
): MixedInkComponent[] => {
  if (swatch.cmyk === undefined) return [];
  const safeComponentTint = Number.isFinite(componentTint) ? clampTintPercent(componentTint) : 0;
  const channelTint = (channel: number, channelName: string): MixedInkComponent[] => {
    const safeChannel = Number.isFinite(channel) ? Math.max(0, Math.min(255, channel)) : 0;
    const scaled = clampTintPercent(safeComponentTint * (safeChannel / 255));
    return scaled > 0 ? [{ name: channelName, type: "process", tint: scaled }] : [];
  };
  return [
    ...channelTint(swatch.cmyk.c, "Cyan"),
    ...channelTint(swatch.cmyk.m, "Magenta"),
    ...channelTint(swatch.cmyk.y, "Yellow"),
    ...channelTint(swatch.cmyk.k, "Black"),
  ];
};

/**
 * 치환/병합 후 Mixed Ink의 프로세스 치환 채널을 정리하고, spot 성분이
 * 없어진 Mixed Ink를 제거하며 해당 참조를 대상 색상으로 정리한다.
 *
 * @param doc - 변이 대상 문서 사본
 * @param affectedMixedNames - 이번 연산으로 성분이 치환된 Mixed Ink 키 목록
 * @param targetName - 치환 대상 색상 이름
 * @returns 없음 (제자리 변이)
 * @throws 없음
 */
const cleanupMixedInksAfterReplacement = (
  doc: DocumentData,
  affectedMixedNames: ReadonlySet<string>,
  targetName: string,
): void => {
  const isSystemBlackTarget = normalizeReservedLookupName(targetName) === SYSTEM_SWATCH_BLACK;
  const colors = doc.colors;
  if (!colors) {
    cleanupMixedInkGroupsAfterReplacement(
      doc,
      targetName,
      PDF_PROCESS_COLORANT_NAMES.has(targetName) || isSystemBlackTarget,
    );
    return;
  }
  const targetEntry = safeHasOwn(colors, targetName)
    ? safeReadProp(colors, targetName)
    : undefined;
  const targetNormalized =
    targetEntry !== undefined ? tryNormalizeSwatchEntry(targetEntry as ColorSwatchEntry) : undefined;
  const targetIsProcess =
    targetNormalized !== undefined
      ? targetNormalized.kind === "base" && targetNormalized.colorType === "process"
      : PDF_PROCESS_COLORANT_NAMES.has(targetName) || isSystemBlackTarget;

  const degenerateKeys = new Set<string>();
  for (const mixedKey of affectedMixedNames) {
    const entry = colors[mixedKey];
    if (!entry) continue;
    const normalized = tryNormalizeSwatchEntry(entry);
    if (normalized === undefined || normalized.kind !== "mixed-ink") continue;

    let components = mapDense(normalized.components, (comp) =>
      isPlainObjectRecord(comp) ? { ...comp } : comp,
    ).filter((comp): comp is MixedInkComponent => isPlainObjectRecord(comp));

    if (targetIsProcess) {
      const processed: MixedInkComponent[] = [];
      for (const comp of components) {
        if (comp.type !== "spot" || comp.name !== targetName) {
          processed.push(comp);
          continue;
        }
        if (PDF_PROCESS_COLORANT_NAMES.has(targetName)) {
          processed.push({ ...comp, type: "process" });
        } else if (targetNormalized !== undefined && targetNormalized.kind === "base") {
          const decomposed = decomposeProcessSwatch(targetNormalized, comp.tint);
          processed.push(...decomposed);
        } else if (isSystemBlackTarget) {
          processed.push({ ...comp, name: "Black", type: "process" });
        }
      }
      components = processed;
    }

    components = components.filter(
      (comp) =>
        comp.type === "process" ||
        isValidMixedInkSpotComponent(colors, comp.name),
    );
    components = mergeMixedComponents(components, colors);
    const hasSpot = components.some((comp) => comp.type === "spot");

    if (components.length === 0 || !hasSpot || components.length > MAX_DEVICEN_CHANNELS) {
      degenerateKeys.add(mixedKey);
      safeDeleteProp(colors, mixedKey);
      continue;
    }
    normalized.components = components;
    safeWriteProp(entry as object, "components", components);
  }

  if (degenerateKeys.size > 0) {
    const degenerateMapper: NameMapper = (name) =>
      degenerateKeys.has(name) ? targetName : name;
    visitDocumentColorSlots(doc, degenerateMapper);
  }

  cleanupMixedInkGroupsAfterReplacement(doc, targetName, targetIsProcess);
};

/**
 * 치환/병합 후 Mixed Ink Group의 `type: "spot"` 잔류 및 중복·무효 스팟을 정리한다.
 *
 * - PDF 프로세스 원색(`Cyan`/`Magenta`/`Yellow`/`Black`)으로 치환된 spot 잉크는
 *   `type: "process"`로 재분류하고 동일 이름 중복을 병합한다.
 * - 일반 복합 CMYK 프로세스 스와치로 치환된 spot 잉크는 그룹에서 제거한다.
 * - `doc.colors`가 존재하는 경우 유효하지 않은 spot 성분 및 동일 키/NFC 별색판 중복을 제거한다.
 * - 정리 결과 유효한 spot 잉크가 하나도 남지 않은 그룹은 제거한다.
 *
 * @param doc - 변이 대상 문서 사본
 * @param targetName - 치환 대상 색상 이름
 * @param targetIsProcess - 치환 대상이 프로세스 색상인지 여부
 * @returns 없음 (제자리 변이)
 * @throws 없음
 */
const cleanupMixedInkGroupsAfterReplacement = (
  doc: DocumentData,
  targetName: string,
  targetIsProcess: boolean,
): void => {
  const groups = doc.mixedInkGroups;
  if (!Array.isArray(groups) || groups.length === 0) return;

  const nextGroups: typeof groups = [];
  let changed = false;
  forEachExistingArrayItem(groups, (groupRaw) => {
    if (!groupRaw || typeof groupRaw !== "object") {
      changed = true;
      return;
    }
    const group = groupRaw as (typeof groups)[number];
    if (!Array.isArray(group.inks)) {
      changed = true;
      return;
    }
    let groupChanged = false;
    const candidates: typeof group.inks = [];
    const replacedIndices = new Set<number>();
    forEachExistingArrayItem(group.inks, (inkRaw) => {
      if (!inkRaw || typeof inkRaw !== "object") {
        groupChanged = true;
        return;
      }
      const ink = inkRaw as (typeof group.inks)[number];
      if (ink.type === "process") {
        candidates.push(ink);
        return;
      }
      if (targetIsProcess && ink.name === targetName) {
        groupChanged = true;
        if (PDF_PROCESS_COLORANT_NAMES.has(ink.name)) {
          replacedIndices.add(candidates.length);
          candidates.push({ ...ink, type: "process" as const });
        } else if (normalizeReservedLookupName(ink.name) === SYSTEM_SWATCH_BLACK) {
          replacedIndices.add(candidates.length);
          candidates.push({ ...ink, name: "Black", type: "process" as const });
        }
        return;
      }
      if (doc.colors !== undefined && !isValidMixedInkSpotComponent(doc.colors, ink.name)) {
        groupChanged = true;
        return;
      }
      candidates.push(ink);
    });
    const deduped = deduplicateMixedInkGroupInks(candidates, {
      replacedIndices,
      resolvePlateKey: (ink) => resolveMixedSpotPlateKey(doc.colors, ink.name),
    });
    if (deduped.length !== group.inks.length) {
      groupChanged = true;
    }
    if (groupChanged) {
      changed = true;
      const hasSpot = deduped.some((ink) => ink.type === "spot");
      if (!hasSpot) return;
      safeWriteProp(group, "inks", deduped);
    }
    nextGroups.push(group);
  });

  if (!changed) return;
  if (nextGroups.length === 0) {
    safeDeleteProp(doc, "mixedInkGroups");
  } else {
    safeWriteProp(doc, "mixedInkGroups", nextGroups);
  }
};

/**
 * `sourceNames`에 속한 Mixed Ink 스와치 키 목록을 수집한다.
 *
 * @param doc - 문서 데이터
 * @param sourceNames - 성분에서 치환될 색상 이름 집합
 * @returns 영향을 받는 Mixed Ink 키 목록
 * @throws 없음
 */
const collectAffectedMixedInkKeys = (
  doc: DocumentData,
  sourceNames: ReadonlySet<string>,
): Set<string> => {
  const affected = new Set<string>();
  if (!doc.colors) return affected;
  let changed = true;
  while (changed) {
    changed = false;
    for (const [key, entry] of safeObjectEntries(doc.colors)) {
      if (isForbiddenSwatchKey(key)) continue;
      if (entry === undefined || affected.has(key)) continue;
      const normalized = tryNormalizeSwatchEntry(entry as ColorSwatchEntry);
      if (normalized === undefined || normalized.kind !== "mixed-ink") continue;
      if (normalized.components.some(
        (comp) =>
          comp.type === "spot" &&
          (sourceNames.has(comp.name) || affected.has(comp.name)),
      )) {
        affected.add(key);
        changed = true;
      }
    }
  }
  return affected;
};

/**
 * 문서 내 스와치 이름을 변경한다 (스와치 키 + 모든 참조).
 *
 * @param doc - 원본 문서 (불변)
 * @param from - 기존 스와치 이름
 * @param to - 새 스와치 이름
 * @returns 이름 변경된 새 문서
 * @throws {Error} 보호된 스와치를 조작하거나 대상 이름이 이미 존재할 때
 */
const assertValidMutationTargetName = (name: string): void => {
  const normalized = normalizeReservedLookupName(name);
  if (
    isForbiddenSwatchKey(name) ||
    (!SYSTEM_SWATCH_NAMES.has(normalized) && !isValidIdentifierString(normalized))
  ) {
    throw new Error(`Invalid target swatch name "${String(name)}"`);
  }
};

const cloneDocumentData = (doc: DocumentData): DocumentData => {
  const cloned = safeStructuredClone(doc, "plain");
  // DocumentData 전용 폴백: plain object가 아니면 빈 문서 객체로 안전 강등한다.
  return (isPlainObjectRecord(cloned) ? cloned : {}) as DocumentData;
};

const assertValidMutationSourceName: (
  name: unknown,
  label: string,
) => asserts name is string = (name, label) => {
  if (typeof name !== "string" || name === "") {
    throw new Error(`Invalid swatch ${label} name: expected a non-empty string`);
  }
};

/**
 * `startName` 스와치가 tint `parentName` 또는 mixed-ink `spot` 성분을 통해
 * `sourceSet`에 속한 스와치에 직·간접적으로 의존하는지 전이적으로(DFS, cycle-safe) 검사한다.
 */
const dependsTransitivelyOnAny = (
  colors: CMYKColorSet | undefined,
  startName: string,
  sourceSet: ReadonlySet<string>,
): boolean => {
  if (!colors || sourceSet.size === 0) return false;
  const visited = new Set<string>();
  const stack: string[] = [startName];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined || visited.has(current)) continue;
    visited.add(current);
    if (!safeHasOwn(colors, current)) continue;
    const raw = safeReadProp(colors, current);
    if (raw === undefined) continue;
    const norm = tryNormalizeSwatchEntry(raw as ColorSwatchEntry);
    if (norm === undefined) continue;
    if (norm.kind === "tint") {
      if (sourceSet.has(norm.parentName)) return true;
      if (!visited.has(norm.parentName)) stack.push(norm.parentName);
    } else if (norm.kind === "mixed-ink") {
      for (const comp of norm.components) {
        if (comp.type !== "spot") continue;
        if (sourceSet.has(comp.name)) return true;
        if (!visited.has(comp.name)) stack.push(comp.name);
      }
    }
  }
  return false;
};

const assertReplacementTargetSafe = (
  colors: CMYKColorSet | undefined,
  sourceSet: ReadonlySet<string>,
  targetName: string,
): void => {
  if (!colors || !safeHasOwn(colors, targetName)) return;
  const rawTarget = safeReadProp(colors, targetName);
  if (rawTarget === undefined) return;
  const normalizedTarget = tryNormalizeSwatchEntry(rawTarget as ColorSwatchEntry);
  if (normalizedTarget === undefined) return;
  if (
    (normalizedTarget.kind === "tint" || normalizedTarget.kind === "mixed-ink") &&
    dependsTransitivelyOnAny(colors, targetName, sourceSet)
  ) {
    throw new Error(
      normalizedTarget.kind === "tint"
        ? `Cannot replace/merge parent swatch into its own dependent tint swatch "${targetName}"`
        : `Cannot replace/merge spot swatch into dependent mixed-ink swatch "${targetName}"`,
    );
  }
};

const roundTintTo4 = (value: number): number => Math.round(value * 10_000) / 10_000;

const cleanupTintsAfterReplacement = (doc: DocumentData, targetName: string): Set<string> => {
  const colors = doc.colors;
  if (!colors) return new Set<string>();
  const rawTarget = safeHasOwn(colors, targetName)
    ? safeReadProp(colors, targetName)
    : undefined;
  const targetNormalized =
    rawTarget !== undefined ? tryNormalizeSwatchEntry(rawTarget as ColorSwatchEntry) : undefined;
  const normalizedTarget = normalizeReservedLookupName(targetName);
  const targetSystemRole =
    normalizedTarget === SYSTEM_SWATCH_NONE
      ? "none"
      : normalizedTarget === SYSTEM_SWATCH_PAPER
        ? "paper"
        : targetNormalized?.kind === "base"
          ? targetNormalized.systemRole
          : undefined;

  // Fixpoint loop: handles multi-hop Case C chains (e.g. SpotA <- TintA <- TintX
  // when replacing SpotA with [Paper] / [None] / mixed-ink).
  const totalDegenerateTintKeys = new Set<string>();
  let passDegenerateKeys: Set<string>;
  do {
    passDegenerateKeys = new Set<string>();
    for (const [tintKey, rawEntry] of safeObjectEntries(colors)) {
      if (isForbiddenSwatchKey(tintKey) || tintKey === targetName) continue;
      const normalized = tryNormalizeSwatchEntry(rawEntry as ColorSwatchEntry);
      if (normalized === undefined || normalized.kind !== "tint") continue;
      if (normalized.parentName !== targetName) continue;

      // Case A: valid Base parent (excluding [None] / [Paper])
      if (
        targetNormalized?.kind === "base" &&
        targetSystemRole !== "none" &&
        targetSystemRole !== "paper"
      ) {
        continue;
      }
      if (
        targetNormalized === undefined &&
        SYSTEM_SWATCH_NAMES.has(normalizedTarget) &&
        targetSystemRole !== "none" &&
        targetSystemRole !== "paper"
      ) {
        continue;
      }

      // Case B: target is itself a Tint -> flatten to target's Base parent
      if (targetNormalized?.kind === "tint") {
        const grandParentName = targetNormalized.parentName;
        const grandParentRaw = safeHasOwn(colors, grandParentName)
          ? safeReadProp(colors, grandParentName)
          : undefined;
        const grandParentNorm =
          grandParentRaw !== undefined
            ? tryNormalizeSwatchEntry(grandParentRaw as ColorSwatchEntry)
            : undefined;
        const grandParentValid =
          grandParentName !== tintKey &&
          ((grandParentNorm?.kind === "base" &&
            grandParentNorm.systemRole !== "none" &&
            grandParentNorm.systemRole !== "paper") ||
            (grandParentNorm === undefined &&
              SYSTEM_SWATCH_NAMES.has(normalizeReservedLookupName(grandParentName)) &&
              normalizeReservedLookupName(grandParentName) !== SYSTEM_SWATCH_NONE &&
              normalizeReservedLookupName(grandParentName) !== SYSTEM_SWATCH_PAPER));
        if (grandParentValid) {
          const composedTint = roundTintTo4(
            clampTintPercent(
              (clampTintPercent(normalized.tint) * clampTintPercent(targetNormalized.tint)) / 100,
            ),
          );
          const mutableTint = rawEntry as { parentName: string; tint: number };
          mutableTint.parentName = grandParentName;
          mutableTint.tint = composedTint;
          continue;
        }
      }

      // Case C: target is mixed-ink, [None]/[Paper], missing, or creates self-cycle -> remove tint & remap
      passDegenerateKeys.add(tintKey);
      totalDegenerateTintKeys.add(tintKey);
      safeDeleteProp(colors, tintKey);
    }

    if (passDegenerateKeys.size > 0) {
      visitDocumentColorSlots(doc, (name) => (passDegenerateKeys.has(name) ? targetName : name));
    }
  } while (passDegenerateKeys.size > 0);
  return totalDegenerateTintKeys;
};

/**
 * Removes prototype-pollution / forbidden keys from `doc.colors` if present.
 */
const stripForbiddenColorKeys = (doc: DocumentData): void => {
  if (!doc.colors) return;
  const hasForbidden = safeObjectKeys(doc.colors).some((key) => isForbiddenSwatchKey(key));
  if (hasForbidden) {
    doc.colors = removeColorSetKeys(doc.colors, new Set());
  }
};

/**
 * Expands a seed set of swatch names with all Tint keys that transitively
 * depend on any name in the seed set.
 */
const expandTintDependents = (
  colors: CMYKColorSet | undefined,
  seedNames: ReadonlySet<string>,
): Set<string> => {
  const expanded = new Set<string>(seedNames);
  if (!colors) return expanded;
  let changed = true;
  while (changed) {
    changed = false;
    for (const [key, entry] of safeObjectEntries(colors)) {
      if (isForbiddenSwatchKey(key) || expanded.has(key) || entry === undefined) continue;
      const norm = tryNormalizeSwatchEntry(entry as ColorSwatchEntry);
      if (norm?.kind === "tint" && expanded.has(norm.parentName)) {
        expanded.add(key);
        changed = true;
      }
    }
  }
  return expanded;
};

/**
 * Remaps all document color reference slots in place (used by `book-sync` to
 * eliminate dangling references after removing degenerate mixed-ink swatches).
 *
 * @param doc - Target document to mutate in place
 * @param mapper - Name mapping callback
 * @returns Nothing
 * @throws 없음
 */
export const remapDocumentColorNamesInPlace = (
  doc: DocumentData,
  mapper: (name: string) => string,
): boolean => {
  let changed = false;
  visitDocumentColorSlots(doc, (name) => {
    const next = mapper(name);
    if (next !== name) changed = true;
    return next;
  });
  return changed;
};

/**
 * 문서를 변이하지 않고 `mapper`에 의해 변경될 색상 참조 슬롯이 하나 이상 존재하는지 판별한다.
 * `book-sync.ts`의 2-Phase 드리프트 감지와 동기화 실행 간 1:1 대칭 보장에 사용한다.
 *
 * `includeInkManager` 기본값은 `true`로 `remapDocumentColorNamesInPlace`와 대칭이다
 * (`WU-P74-08`). 호출부에서 잉크 관리자 슬롯을 제외하려면 명시적으로 `false`를 전달한다.
 *
 * @param doc - 검사할 문서
 * @param mapper - 이름 변환 함수
 * @param includeInkManager - `inkManager.inks` 슬롯 포함 여부 (기본 `true`)
 * @returns 하나 이상의 슬롯이 변경되면 `true`
 * @throws 없음
 */
export const hasRemappableDocumentColorNames = (
  doc: DocumentData,
  mapper: (name: string) => string,
  includeInkManager = true,
): boolean => {
  let changed = false;
  visitDocumentColorSlots(
    doc,
    (name) => {
      const next = mapper(name);
      if (next !== name) changed = true;
      return name;
    },
    undefined,
    true,
    includeInkManager,
  );
  return changed;
};

const cleanupDependentsFixpoint = (
  doc: DocumentData,
  affectedMixed: ReadonlySet<string>,
  targetName: string,
): void => {
  let currentAffected = new Set<string>(affectedMixed);
  for (;;) {
    const beforeKeys = doc.colors ? new Set(safeObjectKeys(doc.colors)) : new Set<string>();
    cleanupTintsAfterReplacement(doc, targetName);
    cleanupMixedInksAfterReplacement(doc, currentAffected, targetName);
    const afterKeys = doc.colors ? new Set(safeObjectKeys(doc.colors)) : new Set<string>();
    const removed = new Set<string>();
    for (const k of beforeKeys) {
      if (!afterKeys.has(k)) removed.add(k);
    }
    if (removed.size === 0) break;
    currentAffected = collectAffectedMixedInkKeys(doc, removed);
  }
};

const finalizeRemappedInkManagerInPlace = (doc: DocumentData, mapper: NameMapper): void => {
  const inkManager = doc.inkManager;
  if (!isPlainObjectRecord(inkManager) || !isPlainObjectRecord(inkManager.inks)) return;
  const mappedInks = remapInkOverridesMap(
    inkManager.inks,
    mapper,
    {
      isKeyAllowed: (_origKey, nextKey) => isValidInkManagerKey(nextKey),
      isRemappedTargetAllowed: (nextKey) => !isNonSpotInkTarget(doc, nextKey),
      isAliasTargetInvalid: (aliasTo) => isInvalidAliasTarget(doc, aliasTo),
      isEntryValid: (_mappedKey, entry) => Object.keys(entry).length > 0,
      nullPrototype: false,
    },
  );
  breakInkAliasCycles(mappedInks);
  for (const [inkKey, override] of Object.entries(mappedInks)) {
    if (Object.keys(override).length === 0) {
      safeDeleteProp(mappedInks, inkKey);
    }
  }
  if (Object.keys(mappedInks).length === 0) {
    safeDeleteProp(inkManager, "inks");
    if (Object.keys(inkManager).length === 0) {
      safeDeleteProp(doc, "inkManager");
    }
  } else {
    safeWriteProp(inkManager, "inks", mappedInks);
  }
};

const normalizeInkManagerInPlace = (doc: DocumentData): void => {
  finalizeRemappedInkManagerInPlace(doc, (name) => name);
};

const shouldPreserveLinkedExternalSpotName = (
  entry: unknown,
  originalName: string,
): entry is BaseColorSwatch =>
  entry !== null
  && typeof entry === "object"
  && safeReadProp(entry, "kind") === "base"
  && safeReadProp(entry, "colorType") === "spot"
  && safeReadProp(entry, "systemRole") === undefined
  && safeReadProp(entry, "linkedExternal") === true
  && (
    safeReadProp(entry, "spotName") === undefined
    || safeReadProp(entry, "spotName") === ""
  )
  && normalizeSpotColorantName(originalName) !== null;

export const renameColorInDocumentData = (
  doc: DocumentData,
  from: string,
  to: string,
): DocumentData => {
  assertValidMutationSourceName(from, "source");
  assertValidMutationTargetName(to);
  if (isProtectedSwatchName(from) || isProtectedSwatchName(to)) {
    throw new Error(`Cannot rename protected swatch "${isProtectedSwatchName(from) ? from : to}"`);
  }
  if (from !== to && doc.colors && safeHasOwn(doc.colors, to)) {
    throw new Error(`Cannot rename swatch "${from}" to existing swatch "${to}"`);
  }
  if (from !== to) {
    const inks = doc.inkManager?.inks;
    if (isPlainObjectRecord(inks)) {
      const fromPlateKey = normalizeSpotPlateKey(from);
      const toPlateKey = normalizeSpotPlateKey(to);
      if (fromPlateKey !== toPlateKey) {
        const inkKeys = safeObjectKeys(inks);
        const hasFromOverride = inkKeys.some((key) => normalizeSpotPlateKey(key) === fromPlateKey);
        const hasToOverride = inkKeys.some((key) => normalizeSpotPlateKey(key) === toPlateKey);
        if (hasFromOverride && hasToOverride) {
          throw new Error(
            `Cannot rename swatch "${from}" to "${to}": inkManager.inks already has conflicting overrides`,
          );
        }
      }
    }
  }
  if (from !== to && doc.colors && safeHasOwn(doc.colors, from)) {
    const rawFrom = safeReadProp(doc.colors, from);
    const fromNorm = rawFrom !== undefined ? tryNormalizeSwatchEntry(rawFrom as ColorSwatchEntry) : undefined;
    const fromSpotName = fromNorm
      ? (safeReadProp(fromNorm, "spotName") as string | undefined)
      : undefined;
    const isCustomSpot =
      fromNorm?.kind === "base" &&
      fromNorm.colorType === "spot" &&
      fromNorm.systemRole === undefined;
    if (isCustomSpot) {
      const rawLinkedExternal = isPlainObjectRecord(rawFrom)
        ? safeReadProp(rawFrom, "linkedExternal")
        : undefined;
      const rawSpotName = isPlainObjectRecord(rawFrom)
        ? safeReadProp(rawFrom, "spotName")
        : undefined;
      const isLinkedExternalWithoutSpotName =
        rawLinkedExternal === true && (rawSpotName === undefined || rawSpotName === "");
      const canPreserveFromAsSpotName =
        isLinkedExternalWithoutSpotName && normalizeSpotColorantName(from) !== null;
      if (!isValidInkManagerKey(to)) {
        throw new Error(`Invalid spot target swatch name "${to}"`);
      }
      if (!fromSpotName && !canPreserveFromAsSpotName && normalizeSpotColorantName(to) === null) {
        throw new Error(`Invalid spot target swatch name "${to}"`);
      }
      const targetKeyPlate = normalizeSpotPlateKey(to);
      const targetEffectiveSpotName = fromSpotName ?? (canPreserveFromAsSpotName ? from : to);
      const targetPlateKey = normalizeSpotPlateKey(targetEffectiveSpotName);
      for (const [existingKey, existingRaw] of safeObjectEntries(doc.colors)) {
        if (existingKey === from || isForbiddenSwatchKey(existingKey)) continue;
        const existingNorm = tryNormalizeSwatchEntry(existingRaw as ColorSwatchEntry);
        if (
          existingNorm?.kind === "base" &&
          existingNorm.colorType === "spot" &&
          existingNorm.systemRole === undefined
        ) {
          if (normalizeSpotPlateKey(existingKey) === targetKeyPlate) {
            throw new Error(`Cannot rename spot swatch "${from}" to colliding plate key "${to}"`);
          }
          const existingSpotName = safeReadProp(existingNorm, "spotName") as
            | string
            | undefined;
          const existingEffective = resolveEffectiveSpotName(existingSpotName, existingKey);
          if (existingEffective !== undefined) {
            const existingEffectivePlate = normalizeSpotPlateKey(existingEffective);
            if (existingEffectivePlate === targetKeyPlate) {
              throw new Error(`Cannot rename spot swatch "${from}" to colliding spot plate "${to}"`);
            }
            if (!fromSpotName && !canPreserveFromAsSpotName && existingEffectivePlate === targetPlateKey) {
              throw new Error(`Cannot rename spot swatch "${from}" to colliding spot plate "${to}"`);
            }
          }
        }
      }
    } else {
      const targetPlateKey = normalizeSpotPlateKey(to);
      for (const [existingKey, existingRaw] of safeObjectEntries(doc.colors)) {
        if (existingKey === from || isForbiddenSwatchKey(existingKey)) continue;
        const existingNorm = tryNormalizeSwatchEntry(existingRaw as ColorSwatchEntry);
        const isCustomSpotExisting =
          existingNorm?.kind === "base" &&
          existingNorm.colorType === "spot" &&
          existingNorm.systemRole === undefined;
        if (!isCustomSpotExisting) {
          if (normalizeSpotPlateKey(existingKey) === targetPlateKey) {
            throw new Error(`Cannot rename swatch "${from}" to colliding plate key "${to}"`);
          }
          continue;
        }
        if (normalizeSpotPlateKey(existingKey) === targetPlateKey) {
          throw new Error(`Cannot rename swatch "${from}" to colliding spot plate key "${to}"`);
        }
        const existingSpotName = safeReadProp(existingNorm, "spotName") as string | undefined;
        const existingEffective = resolveEffectiveSpotName(existingSpotName, existingKey);
        if (existingEffective !== undefined && normalizeSpotPlateKey(existingEffective) === targetPlateKey) {
          throw new Error(`Cannot rename swatch "${from}" to colliding spot plate "${to}"`);
        }
      }
    }
  }
  if (from === to) {
    const clone = cloneDocumentData(doc);
    stripForbiddenColorKeys(clone);
    return clone;
  }
  const clone = cloneDocumentData(doc);
  if (clone.colors) {
    const renamed = renameColorSetKey(clone.colors, from, to);
    if (renamed) clone.colors = renamed;
    const renamedEntry = safeHasOwn(clone.colors, to)
      ? safeReadProp(clone.colors, to)
      : undefined;
    if (shouldPreserveLinkedExternalSpotName(renamedEntry, from)) {
      renamedEntry.spotName = from;
    }
  }
  const mapper: NameMapper = (name) => (name === from ? to : name);
  visitDocumentColorSlots(clone, mapper, undefined, false, false);
  // P2B-03: inkManager.inks 키/aliasTo는 대소문자·NFD 판 변형(normalizeSpotPlateKey === fromPlateKey)까지 함께 리매핑한다.
  finalizeRemappedInkManagerInPlace(clone, (name) =>
    normalizeSpotPlateKey(name) === normalizeSpotPlateKey(from) ? to : name,
  );
  if (Array.isArray(clone.mixedInkGroups)) {
    for (const group of clone.mixedInkGroups) {
      if (!group || typeof group !== "object" || !Array.isArray(group.inks)) continue;
      group.inks = deduplicateMixedInkGroupInks(group.inks, {
        resolvePlateKey: (ink) => resolveMixedSpotPlateKey(clone.colors, ink.name),
      });
    }
  }
  return clone;
};

/**
 * 스와치를 삭제하고 기존 참조를 `to`로 치환한다.
 *
 * `to`가 Process 스와치인 경우 `from`을 참조하던 Mixed Ink의 중복 채널을 병합하고
 * spot 성분이 없어진 Mixed Ink는 유효성 정리로 제거한다.
 *
 * @param doc - 원본 문서 (불변)
 * @param from - 삭제할 스와치 이름
 * @param to - 치환 대상 스와치 이름
 * @returns 치환된 새 문서
 * @throws {Error} 보호된 스와치를 삭제·치환하려고 할 때
 */
export const replaceColorInDocumentData = (
  doc: DocumentData,
  from: string,
  to: string,
): DocumentData => {
  assertValidMutationSourceName(from, "source");
  assertValidMutationTargetName(to);
  if (isProtectedSwatchName(from)) {
    throw new Error(`Cannot delete or replace protected swatch "${from}"`);
  }
  const targetName = normalizeReservedLookupName(to);
  assertReplacementTargetSafe(doc.colors, new Set([from]), targetName);
  if (from === targetName) {
    const clone = cloneDocumentData(doc);
    stripForbiddenColorKeys(clone);
    return clone;
  }
  const clone = cloneDocumentData(doc);
  const expandedSources = expandTintDependents(clone.colors, new Set([from]));
  const affectedMixed = collectAffectedMixedInkKeys(clone, expandedSources);
  if (clone.colors) {
    clone.colors = removeColorSetKeys(clone.colors, new Set([from]));
  }
  visitDocumentColorSlots(clone, (name) => (name === from ? targetName : name));
  normalizeInkManagerInPlace(clone);
  cleanupDependentsFixpoint(clone, affectedMixed, targetName);
  return clone;
};

/**
 * 여러 스와치를 하나의 대상 스와치로 병합한다 (참조 치환 + 소스 키 제거).
 *
 * @param doc - 원본 문서 (불변)
 * @param sourceNames - 병합할 소스 스와치 이름 목록
 * @param targetName - 병합 대상 스와치 이름
 * @returns 병합된 새 문서
 * @throws {Error} 보호된 스와치를 병합 소스로 지정했을 때
 */
export const mergeColorsInDocumentData = (
  doc: DocumentData,
  sourceNames: string[],
  rawTargetName: string,
): DocumentData => {
  assertValidMutationTargetName(rawTargetName);
  const targetName = normalizeReservedLookupName(rawTargetName);
  if (!Array.isArray(sourceNames)) {
    throw new Error("Invalid merge sourceNames: expected an array of swatch names");
  }
  for (const entry of sourceNames) {
    assertValidMutationSourceName(entry, "source");
  }
  const sourceSet = new Set(
    sourceNames.filter((name) => name !== targetName && !isForbiddenSwatchKey(name)),
  );
  for (const name of sourceSet) {
    if (isProtectedSwatchName(name)) {
      throw new Error(`Cannot merge protected swatch "${name}" as a source`);
    }
  }
  assertReplacementTargetSafe(doc.colors, sourceSet, targetName);
  const clone = cloneDocumentData(doc);
  if (sourceSet.size === 0) {
    stripForbiddenColorKeys(clone);
    return clone;
  }

  // 병합 전에 영향을 받는 Mixed Ink(Tint 경유 포함)를 기록한다.
  const expandedSources = expandTintDependents(clone.colors, sourceSet);
  const affectedMixed = collectAffectedMixedInkKeys(clone, expandedSources);

  if (clone.colors) {
    const original = clone.colors;
    const targetIsProtected = isProtectedSwatchName(targetName);
    let targetEntry: ColorSwatchEntry | undefined = safeHasOwn(original, targetName)
      ? (safeReadProp(original, targetName) as ColorSwatchEntry | undefined)
      : undefined;
    let selectedSourceName: string | undefined;
    let targetInserted = targetEntry !== undefined;
    if (targetEntry === undefined && !targetIsProtected) {
      const sortedSources = Array.from(sourceSet)
        .filter((name) => safeHasOwn(original, name))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const pickPriority = (name: string): number => {
        const raw = safeReadProp(original, name);
        const norm = raw !== undefined ? tryNormalizeSwatchEntry(raw as ColorSwatchEntry) : undefined;
        if (norm === undefined) return 99;
        if (norm.kind === "base") return 1;
        if (dependsTransitivelyOnAny(original, name, sourceSet)) return 99;
        return norm.kind === "mixed-ink" ? 2 : 3;
      };
      const best = sortedSources
        .map((name) => ({ name, priority: pickPriority(name) }))
        .filter((cand) => cand.priority < 99)
        .sort(
          (a, b) =>
            a.priority - b.priority || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
        )[0];
      if (best === undefined) {
        throw new Error(
          `Cannot merge swatches into new target "${targetName}": no non-self-dependent entry found`,
        );
      }
      selectedSourceName = best.name;
      const picked = safeReadProp(original, best.name) as ColorSwatchEntry | undefined;
      if (picked !== undefined && shouldPreserveLinkedExternalSpotName(picked, selectedSourceName)) {
        const clonedPicked = safeShallowClonePlainRecord(picked, "skip");
        targetEntry = clonedPicked !== undefined
          ? ({ ...clonedPicked, spotName: selectedSourceName } as ColorSwatchEntry)
          : undefined;
      } else {
        targetEntry = picked;
      }
    }
    const next: CMYKColorSet = {};
    for (const [key, value] of safeObjectEntries(original)) {
      if (isForbiddenSwatchKey(key)) continue;
      if (key === targetName) {
        next[key] = value as ColorSwatchEntry;
        targetInserted = true;
        continue;
      }
      if (sourceSet.has(key)) {
        if (!targetInserted && targetEntry !== undefined && key === selectedSourceName) {
          next[targetName] = targetEntry;
          targetInserted = true;
        }
        continue;
      }
      next[key] = value as ColorSwatchEntry;
    }
    if (!targetInserted && targetEntry !== undefined) {
      next[targetName] = targetEntry;
    }
    clone.colors = next;
  }

  visitDocumentColorSlots(clone, (name) => (sourceSet.has(name) ? targetName : name));
  normalizeInkManagerInPlace(clone);
  cleanupDependentsFixpoint(clone, affectedMixed, targetName);
  return clone;
};

/**
 * 문서 내 스와치 이름 참조 총 개수를 센다.
 *
 * @param doc - 문서 데이터
 * @param name - 스와치 이름
 * @returns 참조 개수 (스타일 4필드·프레임·표·스와치 DAG·Mixed Ink Group·Ink Manager 포함)
 * @throws 없음
 */
export const countSwatchReferences = (doc: DocumentData, name: string): number => {
  if (name === "" || isForbiddenSwatchKey(name)) {
    return 0;
  }
  if (!doc || typeof doc !== "object") return 0;
  let count = 0;
  const placedSpotNames = new Set<string>();
  visitDocumentColorSlots(
    doc,
    (candidate) => {
      if (candidate === name) count += 1;
      return candidate;
    },
    (image) => {
      collectPlacedSpotPlateKeys(image.placedSpotInks, placedSpotNames);
    },
    true,
    true,
  );
  if (doc.colors && safeHasOwn(doc.colors, name)) {
    const normalized = tryNormalizeSwatchEntry(safeReadProp(doc.colors, name) as ColorSwatchEntry);
    const linkedExternal = normalized ? safeReadProp(normalized, "linkedExternal") : undefined;
    const spotName = normalized ? safeReadProp(normalized, "spotName") : undefined;
    if (
      isCustomSpotBaseSwatch(normalized, name) &&
      linkedExternal === true &&
      (placedSpotNames.has(normalizeSpotPlateKey(name)) ||
        (typeof spotName === "string" && placedSpotNames.has(normalizeSpotPlateKey(spotName))))
    ) {
      count += 1;
    }
  }
  return count;
};

/**
 * 사용되지 않는 스와치 키 목록을 반환한다.
 *
 * 시스템 예약 스와치 4종, `linkedExternal === true`이면서 배치된 이미지의
 * `placedSpotInks`에 존재하는 스와치, Tint/Mixed Ink가 참조하는 부모는 제외한다.
 *
 * @param doc - 문서 데이터
 * @returns 미사용 스와치 키 배열 (문서 `colors` 키 순서)
 * @throws 없음
 */
export const findUnusedSwatches = (doc: DocumentData): string[] => {
  if (!doc || typeof doc !== "object") return [];
  const colors = safeReadProp(doc, "colors");
  if (!isPlainObjectRecord(colors)) return [];
  const used = new Set<string>();
  const placedSpotNames = new Set<string>();
  visitDocumentColorSlots(
    doc,
    (name) => {
      if (name !== "") used.add(name);
      return name;
    },
    (image) => {
      collectPlacedSpotPlateKeys(image.placedSpotInks, placedSpotNames);
    },
    true,
    false,
  );

  return safeObjectKeys(colors).filter((name) => {
    if (isForbiddenSwatchKey(name)) return false;
    if (SYSTEM_SWATCH_NAMES.has(normalizeReservedLookupName(name))) return false;
    if (used.has(name)) return false;
    const raw = safeReadProp(colors, name) as ColorSwatchEntry | undefined;
    if (raw === undefined) return true;
    const normalized = tryNormalizeSwatchEntry(raw);
    if (normalized === undefined) return true;
    const linkedExternal = safeReadProp(normalized, "linkedExternal");
    const spotName = safeReadProp(normalized, "spotName");
    if (
      isCustomSpotBaseSwatch(normalized, name) &&
      linkedExternal === true &&
      (placedSpotNames.has(normalizeSpotPlateKey(name)) ||
        (typeof spotName === "string" && placedSpotNames.has(normalizeSpotPlateKey(spotName))))
    ) {
      return false;
    }
    return true;
  });
};

/**
 * 내부 스와치 참조(부모/성분)를 제외하고 문서가 정의하는 스와치 키를 반환한다.
 *
 * @param doc - 문서 데이터
 * @returns `colors` 키 배열
 * @throws 없음
 */
export const listDocumentSwatchKeys = (doc: DocumentData): string[] =>
  doc && typeof doc === "object" ? safeObjectKeys(safeReadProp(doc, "colors")) : [];

/**
 * 레거시 CMYK 엔트리 여부를 재노출하는 타입 가드 래퍼.
 *
 * @param entry - 스와치 엔트리
 * @returns 레거시 CMYK 엔트리면 true
 * @throws 없음
 */
export const isLegacySwatchEntry = (entry: ColorSwatchEntry): boolean => isLegacyCmykColor(entry);

/**
 * 색상 셋의 Tint/Mixed Ink 부모 키만 반환한다 (디버그/검증용).
 *
 * @param set - 문서 색상 셋
 * @returns 참조된 부모/성분 키 집합
 * @throws 없음
 */
export const collectSwatchInternalReferences = (set: CMYKColorSet | undefined): Set<string> => {
  const refs = new Set<string>();
  if (!set || !isPlainObjectRecord(set)) return refs;
  for (const [key, entry] of safeObjectEntries(set)) {
    if (isForbiddenSwatchKey(key) || entry === undefined) continue;
    const normalized = tryNormalizeSwatchEntry(entry as ColorSwatchEntry);
    if (normalized === undefined) continue;
    if (normalized.kind === "tint") {
      if (normalized.parentName !== "" && !isForbiddenSwatchKey(normalized.parentName)) {
        refs.add(normalized.parentName);
      }
    } else if (normalized.kind === "mixed-ink") {
      for (const comp of normalized.components) {
        if (comp.type === "spot" && comp.name !== "" && !isForbiddenSwatchKey(comp.name)) {
          refs.add(comp.name);
        }
      }
    }
  }
  return refs;
};

/**
 * `colors` 맵을 `BaseColorSwatch`/`Tint`/`MixedInk` 정규화 사본으로 변환한다.
 *
 * @param set - 색상 셋
 * @returns 정규화된 스와치 맵 (원본 불변)
 * @throws 없음
 */
export const normalizeColorSetEntries = (
  set: CMYKColorSet | undefined,
): Record<string, BaseColorSwatch | import("@/types").TintColorSwatch | MixedInkColorSwatch> => {
  const result: Record<string, BaseColorSwatch | import("@/types").TintColorSwatch | MixedInkColorSwatch> = {};
  if (!set || !isPlainObjectRecord(set)) return result;
  for (const [key, entry] of safeObjectEntries(set)) {
    if (isForbiddenSwatchKey(key)) continue;
    if (entry === undefined) continue;
    const normalized = tryNormalizeSwatchEntry(entry as ColorSwatchEntry);
    if (normalized === undefined) continue;
    result[key] = normalized;
  }
  return result;
};
