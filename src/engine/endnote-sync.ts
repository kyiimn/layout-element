/**
 * 순수 미주(Endnotes) 스토리 동기화 엔진.
 *
 * 본문 참조 순서(`orderedEndnoteIds`)에 맞춰 `StoryData` (`role: 'endnote'`)를
 * 생성·갱신·정리한다. 미주 스토리는 사용자가 직접 타이핑하는 편집 표면이므로,
 * 동기화는 기존 스토리 블록을 역매핑해 본문 텍스트를 보존하고 구조(호수 접두·
 * 항목 추가/삭제·옵션 반영)만 재조립한다. 빌드(`buildEndnoteStoryFromMapped`)와
 * 역매핑(`mapEndnoteBlocksFromStory`)이 정확히 역함수 관계다.
 * DOM·window 참조 금지 (`verify-engine-node.mjs` 준수).
 *
 * @file src/engine/endnote-sync.ts
 */

import {
  DEFAULT_ENDNOTE_OPTIONS,
  type DocumentData,
  type EndnoteOptions,
  type NoteItemData,
  type ParagraphBlockStyle,
  type StoryData,
  type TextInlineData,
} from "../types";
import { extractPlainParagraphText, splitInlineContentIntoBlocks } from "./document-walker";
import { computeDocumentNoteNumbers, type DocumentNoteNumbers } from "./note-numbering";
import { areStructuredValuesEqual } from "./style-resolver";
import type { DocumentEngine } from "./document-engine";

/** 미주 스토리 id 접두 — scope 'document': `story-endnotes`, 'story': `story-endnotes-{sId}`. */
export const ENDNOTE_STORY_ID_PREFIX = "story-endnotes";

type NoteNumbers = DocumentNoteNumbers["endnotes"];
type InlineItems = (string | TextInlineData)[];

const areShallowRecordsEqual = (
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
): boolean => {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
  const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (a[key] !== b[key]) return false;
  }
  return true;
};

const areStringArraysEqual = (
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean => {
  if (a === b) return true;
  if (a === undefined || b === undefined) return a === undefined && b === undefined;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const areInlineItemsEqual = (a: InlineItems, b: InlineItems): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const itemA = a[i];
    const itemB = b[i];
    if (typeof itemA === "string" || typeof itemB === "string") {
      if (itemA !== itemB) return false;
      continue;
    }
    if (itemA === undefined || itemB === undefined) return false;
    if (
      itemA.content !== itemB.content ||
      itemA.characterStyleName !== itemB.characterStyleName ||
      itemA.variable !== itemB.variable ||
      itemA.dataFieldName !== itemB.dataFieldName ||
      itemA.textAnchorId !== itemB.textAnchorId ||
      itemA.crossReferenceId !== itemB.crossReferenceId ||
      !areStringArraysEqual(itemA.indexMarkerIds, itemB.indexMarkerIds) ||
      itemA.footnoteId !== itemB.footnoteId ||
      itemA.endnoteId !== itemB.endnoteId ||
      !areShallowRecordsEqual(
        itemA.textInlineStyle as Record<string, unknown> | undefined,
        itemB.textInlineStyle as Record<string, unknown> | undefined,
      )
    ) {
      return false;
    }
  }
  return true;
};

const areStoryContentsEqual = (
  a: string | InlineItems | undefined,
  b: string | InlineItems | undefined,
): boolean => {
  if (a === undefined || b === undefined) return a === b;
  if (typeof a === "string" && typeof b === "string") return a === b;
  const itemsA: InlineItems = typeof a === "string" ? (a.length > 0 ? [a] : []) : a;
  const itemsB: InlineItems = typeof b === "string" ? (b.length > 0 ? [b] : []) : b;
  return areInlineItemsEqual(itemsA, itemsB);
};

const areParagraphBlocksEqual = (
  a: readonly ParagraphBlockStyle[] | undefined,
  b: readonly ParagraphBlockStyle[] | undefined,
): boolean => areStructuredValuesEqual(a, b);

const countNewlinesInPlain = (plain: string): number => {
  let count = 0;
  for (let i = 0; i < plain.length; i++) {
    if (plain[i] === "\n") count++;
  }
  return count;
};

const countNewlinesInItems = (items: InlineItems): number => {
  let count = 0;
  for (const item of items) {
    count += countNewlinesInPlain(typeof item === "string" ? item : item.content);
  }
  return count;
};

/** 블록의 평문을 산출한다 (0폭 센티넬·참조 토큰 등 비본문 마커 제외). */
const plainOfItems = (items: readonly (string | TextInlineData)[]): string =>
  extractPlainParagraphText([...items]);

/**
 * 블록 아이템에서 평문 접두 `len`자를 잘라낸다.
 *
 * 접두부(`noteText + separator`)는 빌드 계약상 항상 스타일 없는 문자열 런이므로
 * 아이템 경계를 보존하는 절단으로 충분하다. 중간 절단되는 아이템은 남은 텍스트를
 * 문자열 런으로 유지하고, 완전 소비되는 아이템은 버린다. 접두부는 원자 토큰일 수
 * 없으므로 중간 절단 아이템에서 원자 토큰 필드를 보존하지 않는다.
 */
const stripPlainPrefix = (items: readonly (string | TextInlineData)[], len: number): InlineItems => {
  if (len <= 0) return [...items];
  const out: InlineItems = [];
  let offset = 0;
  for (const item of items) {
    const text = typeof item === "string" ? item : item.content;
    const itemEnd = offset + text.length;
    if (itemEnd <= len) {
      offset = itemEnd;
      continue;
    }
    const cut = Math.max(0, len - offset);
    offset = itemEnd;
    if (cut === 0) {
      out.push(item);
      continue;
    }
    const rest = text.slice(cut);
    if (rest.length === 0) continue;
    out.push(typeof item === "string" ? rest : { content: rest });
  }
  return out;
};

/** separator가 처음 등장하는 평문 위치와 접두 길이를 반환한다. */
const findSeparatorInBlock = (
  items: readonly (string | TextInlineData)[],
  separator: string,
): { beforeLength: number; prefixLen: number } | null => {
  if (separator.length === 0) return null;
  let offset = 0;
  for (const item of items) {
    const text = typeof item === "string" ? item : item.content;
    const sepIdx = text.indexOf(separator);
    if (sepIdx >= 0) {
      const beforeLength = offset + sepIdx;
      return { beforeLength, prefixLen: beforeLength + separator.length };
    }
    offset += text.length;
  }
  return null;
};

/**
 * 미주 스토리 블록을 레지스트리 순서(`ids`)에 역매핑한다 —
 * `buildEndnoteStoryFromMapped`의 역함수.
 *
 * - 제목 블록: `options.title`이 있고 (평문 일치 또는 `titleStyleName` 일치) 건너뛴다.
 * - 블록 귀속은 **노트 본문(identity) 예약이 우선**이다 — 절단된 헤드 본문이
 *   레지스트리 `NoteItemData.content`와 정확히 일치하면 그 블록은 호수 밀림과
 *   무관하게 그 노트에 귀속된다(좌커 소진 시 `cursor`에 따름). 나머지 헤드는
 *   `ids` 순서의 커서 순 회기로 귀속한다.
 * - 반환값은 이원화된다: `null` = 대응 블록 없음(레지스트리 보존 — 신규 노트의
 *   방금 삽입된 본문을 소각하지 않는다), `InlineItems[]` = 대응 블록의 본문(빈
 *   본문 블록은 `[]` — 사용자의 본문 삭제, 소거 존중).
 * - 연속 블록: 레지스트리 본문의 `\n` 개수는 확정 연속 블록이다. 나머지 블록은
 *   *다음 항목의 접두 형태가 아니고* separator를 포함하지 않으면 추가 연속으로
 *   흡수한다(재매김 사이 타이핑된 새 문단). separator를 포함하는 미형 블록과
 *   **타 노트가 예약한 블록**은 다음 항목으로 넘긴다.
 *
 * 제한: 미주 본문에 separator와 동일한 문자열이 중간에 들어온 블록은 다음 항목의
 * 접두와 구별할 수 없다(평문 평면 모델 한계). InDesign도 본문 텍스트로 항목 경계를
 * 산정한다.
 */
const mapEndnoteBlocksFromStory = (
  story: StoryData,
  ids: readonly string[],
  noteNumbers: NoteNumbers,
  options: EndnoteOptions,
  endnoteById: ReadonlyMap<string, NoteItemData>,
): Map<string, InlineItems | null> => {
  const mapped = new Map<string, InlineItems | null>();
  const blocks = splitInlineContentIntoBlocks(story.content);
  let cursor = 0;

  if (options.title.length > 0 && blocks.length > 0) {
    const titleByStyle =
      options.titleStyleName !== undefined &&
      story.paragraphs?.[0]?.styleName === options.titleStyleName;
    const firstBlock = blocks[0];
    if (titleByStyle || (firstBlock !== undefined && plainOfItems(firstBlock) === options.title)) {
      cursor = 1;
    }
  }

  const headCandidateOf = (block: InlineItems): InlineItems | undefined => {
    const blockPlain = plainOfItems(block);
    for (const id of ids) {
      const freshPrefix = `${noteNumbers.get(id)?.noteText ?? ""}${options.separator}`;
      if (freshPrefix.length > 0 && blockPlain.startsWith(freshPrefix)) {
        return stripPlainPrefix(block, freshPrefix.length);
      }
    }
    const sep = findSeparatorInBlock(block, options.separator);
    if (sep !== null && sep.beforeLength > 0) {
      return stripPlainPrefix(block, sep.prefixLen);
    }
    return undefined;
  };

  // identity 예약 — 절단 본문이 레지스트리 본문과 정확히 일치하는 헤드 블록을
  // 그 노트에 귀속시킨다(호수 밀림에도 본문이 노트를 따라간다).
  const reservedBlockById = new Map<string, { blockIdx: number; body: InlineItems }>();
  const reservedIdByBlock = new Map<number, string>();
  for (let bi = cursor; bi < blocks.length; bi++) {
    const block = blocks[bi];
    if (block === undefined) continue;
    const candidate = headCandidateOf(block);
    if (candidate === undefined) continue;
    if (plainOfItems(candidate).length === 0) continue;
    for (const id of ids) {
      if (reservedBlockById.has(id)) continue;
      const current = endnoteById.get(id)?.content;
      if (current === undefined) continue;
      const normalized: InlineItems = Array.isArray(current)
        ? current
        : current.length > 0
          ? [current]
          : [];
      if (areInlineItemsEqual(normalized, candidate)) {
        reservedBlockById.set(id, { blockIdx: bi, body: candidate });
        reservedIdByBlock.set(bi, id);
        break;
      }
    }
  }

  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    if (id === undefined) continue;
    const freshPrefix = `${noteNumbers.get(id)?.noteText ?? ""}${options.separator}`;
    const reserved = reservedBlockById.get(id);
    let assigned: InlineItems | undefined;

    if (reserved !== undefined) {
      assigned = reserved.body;
      cursor = Math.max(cursor, reserved.blockIdx + 1);
    } else if (cursor >= blocks.length || reservedIdByBlock.get(cursor) !== undefined) {
      assigned = undefined;
    } else {
      const block = blocks[cursor];
      if (block !== undefined) {
        const blockPlain = plainOfItems(block);
        if (freshPrefix.length > 0 && blockPlain.startsWith(freshPrefix)) {
          assigned = stripPlainPrefix(block, freshPrefix.length);
          cursor++;
        } else {
          const sep = findSeparatorInBlock(block, options.separator);
          if (sep !== null && sep.beforeLength > 0) {
            assigned = stripPlainPrefix(block, sep.prefixLen);
            cursor++;
          }
        }
      }
    }

    if (assigned === undefined) {
      mapped.set(id, null);
      continue;
    }

    while (cursor < blocks.length) {
      const cont = blocks[cursor];
      if (cont === undefined || reservedIdByBlock.has(cursor)) break;
      const contPlain = plainOfItems(cont);
      const nextId = i + 1 < ids.length ? ids[i + 1] : undefined;
      const nextFreshPrefix = nextId !== undefined
        ? `${noteNumbers.get(nextId)?.noteText ?? ""}${options.separator}`
        : undefined;
      const isNextNoteStart = nextFreshPrefix !== undefined && nextFreshPrefix.length > 0 && contPlain.startsWith(nextFreshPrefix);
      const looksLikePrefixedBlock = contPlain.length > 0 && findSeparatorInBlock(cont, options.separator) !== null;
      if (isNextNoteStart || looksLikePrefixedBlock) {
        break;
      }
      assigned.push("\n", ...cont);
      cursor++;
    }
    const coalesced: InlineItems = [];
    for (const part of assigned) {
      const prev = coalesced[coalesced.length - 1];
      if (typeof part === "string" && typeof prev === "string") {
        coalesced[coalesced.length - 1] = `${prev}${part}`;
      } else {
        coalesced.push(part);
      }
    }
    mapped.set(id, coalesced);
  }
  return mapped;
};

/**
 * 매핑(레지스트리) 본문으로부터 미주 스토리 `content`/`paragraphs`를 조립한다 —
 * `mapEndnoteBlocksFromStory`의 정방향이다.
 */
const buildEndnoteStoryFromMapped = (
  ids: readonly string[],
  endnoteById: ReadonlyMap<string, NoteItemData>,
  noteNumbers: NoteNumbers,
  options: EndnoteOptions,
): { content: InlineItems; paragraphs: ParagraphBlockStyle[] } => {
  const content: InlineItems = [];
  const paragraphs: ParagraphBlockStyle[] = [];

  if (options.title.length > 0) {
    content.push(options.title);
    paragraphs.push({
      ...(options.titleStyleName !== undefined && { styleName: options.titleStyleName }),
    });
  }

  for (const id of ids) {
    const item = endnoteById.get(id);
    const numInfo = noteNumbers.get(id);
    if (!item || !numInfo) continue;

    const body: InlineItems = Array.isArray(item.content)
      ? item.content
      : item.content.length > 0
        ? [item.content]
        : [];
    if (content.length > 0) content.push("\n");
    content.push(`${numInfo.noteText}${options.separator}`);
    content.push(...body);
    const paraStyle: ParagraphBlockStyle = {
      ...(options.endnoteParagraphStyleName !== undefined && {
        styleName: options.endnoteParagraphStyleName,
      }),
    };
    for (let k = 0; k <= countNewlinesInItems(body); k++) {
      paragraphs.push({ ...paraStyle });
    }
  }

  return { content, paragraphs };
};

/** 스토리 id(scope)에 귀속된 미주 id 목록을 산출한다. */
const orderedIdsForStoryScope = (
  storyId: string | undefined,
  numbers: DocumentNoteNumbers,
): string[] => {
  if (storyId === ENDNOTE_STORY_ID_PREFIX) return [...numbers.orderedEndnoteIds];
  const scopeDash = `${ENDNOTE_STORY_ID_PREFIX}-`;
  const suffix = storyId?.startsWith(scopeDash) ? storyId.slice(scopeDash.length) : undefined;
  if (suffix === undefined || suffix.length === 0) return [];
  return numbers.orderedEndnoteIds.filter(
    (id) => (numbers.endnotes.get(id)?.storyId ?? "document") === suffix,
  );
};

/**
 * 미주 스토리(사용자 타이핑)를 레지스트리 `endnotes[].content`로 **역영속**한다.
 *
 * 스레드 writeback(`_writebackThreadStory`)이 role 'endnote' 스토리의 plain 커밋마다
 * 호출해 레지스트리가 항상 스토리 텍스트를 추적하게 한다 — 이 미러가 없으면
 * `syncEndnoteStories` 재생성 시 타이핑 본문이 소실된다. 대상 `NoteItemData` 객체의
 * `content`를 **제자리 갱신**한다(스레드 writeback과 동일한 identity 계약).
 *
 * @param doc - 대상 문서 (`endnotes` 레지스트리를 소유한 원본 데이터)
 * @param story - 타이핑이 커밋된 `role: 'endnote'` 스토리
 * @returns 변경이 있으면 true (참조 동일성 판정)
 */
export const applyEndnoteStoryTextToRegistry = (
  doc: DocumentData,
  story: StoryData,
  documentEngine?: DocumentEngine,
): boolean => {
  const options: EndnoteOptions = doc.endnoteOptions ?? DEFAULT_ENDNOTE_OPTIONS;
  const endnotes = doc.endnotes;
  if (!endnotes || endnotes.length === 0) return false;
  const numbers = computeDocumentNoteNumbers(doc, documentEngine);
  const ids = orderedIdsForStoryScope(story.id, numbers);
  if (ids.length === 0) return false;

  const endnoteById = new Map<string, NoteItemData>();
  for (const en of endnotes) endnoteById.set(en.id, en);
  const mapped = mapEndnoteBlocksFromStory(story, ids, numbers.endnotes, options, endnoteById);

  let changed = false;
  for (const id of ids) {
    const item = endnoteById.get(id);
    if (!item) continue;
    const mappedValue = mapped.get(id);
    if (mappedValue === undefined || mappedValue === null) continue;
    const next = mappedValue;
    const current: InlineItems = Array.isArray(item.content)
      ? item.content
      : item.content.length > 0
        ? [item.content]
        : [];
    if (next.length === 0) {
      if (item.content !== "") {
        item.content = "";
        changed = true;
      }
      continue;
    }
    if (areInlineItemsEqual(next, current)) continue;
    item.content = next.length === 1 && typeof next[0] === "string" ? next[0] : next;
    changed = true;
  }
  return changed;
};

/**
 * `doc.endnotes`와 본문 `endnoteId` 참조 순서를 기준으로 `role: 'endnote'` 스토리를
 * 동기화한다. 기존 스토리 블록을 역매핑해 **사용자 타이핑 본문을 보존**하며 구조
 * 변경(항목 추가·삭제·호수 변동·옵션 반영)만 재조립한다. 미주가 없으면 기존 미주
 * 스토리를 제거(없으면 입력 그대로 반환 — byte-identical)한다.
 */
export const syncEndnoteStories = (doc: DocumentData, documentEngine?: DocumentEngine): DocumentData => {
  const options: EndnoteOptions = doc.endnoteOptions ?? DEFAULT_ENDNOTE_OPTIONS;
  const endnotes = doc.endnotes ?? [];
  const endnoteById = new Map<string, NoteItemData>();
  for (const en of endnotes) endnoteById.set(en.id, en);

  const nonEndnoteStories = (doc.stories ?? []).filter((s) => s.role !== "endnote");
  const existingEndnoteStories = (doc.stories ?? []).filter((s) => s.role === "endnote");

  const numbers = computeDocumentNoteNumbers(doc, documentEngine);
  if (endnotes.length === 0 || numbers.orderedEndnoteIds.length === 0) {
    if (existingEndnoteStories.length === 0) return doc;
    const { stories: _omitStories, ...restDoc } = doc;
    return nonEndnoteStories.length > 0
      ? { ...restDoc, stories: nonEndnoteStories }
      : restDoc;
  }

  const targets: { storyId: string; ids: string[] }[] = [];
  if (options.scope === "story") {
    const byStory = new Map<string, string[]>();
    for (const id of numbers.orderedEndnoteIds) {
      const sId = numbers.endnotes.get(id)?.storyId ?? "document";
      const list = byStory.get(sId) ?? [];
      list.push(id);
      byStory.set(sId, list);
    }
    for (const [sId, ids] of byStory) {
      targets.push({ storyId: `${ENDNOTE_STORY_ID_PREFIX}-${sId}`, ids });
    }
  } else {
    targets.push({ storyId: ENDNOTE_STORY_ID_PREFIX, ids: [...numbers.orderedEndnoteIds] });
  }

  const targetIds = new Set(targets.map((t) => t.storyId));
  let changed = existingEndnoteStories.some((s) => s.id === undefined || !targetIds.has(s.id));
  const nextEndnoteStories: StoryData[] = targets.map(({ storyId, ids }) => {
    const existing = existingEndnoteStories.find((s) => s.id === storyId);
    let rebuilt = buildEndnoteStoryFromMapped(ids, endnoteById, numbers.endnotes, options);
    if (
      existing !== undefined &&
      (!areStoryContentsEqual(existing.content, rebuilt.content) ||
        !areParagraphBlocksEqual(existing.paragraphs, rebuilt.paragraphs))
    ) {
      applyEndnoteStoryTextToRegistry(doc, existing, documentEngine);
      rebuilt = buildEndnoteStoryFromMapped(ids, endnoteById, numbers.endnotes, options);
    }
    if (
      existing !== undefined &&
      areStoryContentsEqual(existing.content, rebuilt.content) &&
      areParagraphBlocksEqual(existing.paragraphs, rebuilt.paragraphs)
    ) {
      return existing;
    }
    changed = true;
    return {
      id: storyId,
      role: "endnote" as const,
      textFrameIds: existing?.textFrameIds ?? [],
      content: rebuilt.content,
      paragraphs: rebuilt.paragraphs,
    };
  });

  if (!changed) return doc;

  return {
    ...doc,
    stories: [...nonEndnoteStories, ...nextEndnoteStories],
  };
};

/**
 * 미주 스토리 블록에서 한 미주의 본문만 레지스트리 수정본(`nextBody`)으로 치환한다.
 *
 * `syncEndnoteStories`는 기존 스토리를 역매핑해 레지스트리에 재기록하므로(스토리 우선),
 * 레지스트리만 바꾸면 스타 본문 치환이 미러에 의해 되돌려진다. 이 헬퍼는 대상 미주의
 * 본문만 역매핑→치환→재조립(`buildEndnoteStoryFromMapped` 역함수 관계 재사용)하고
 * 다른 미주의 타이핑 본문은 그대로 보존한다. 레지스트리는 수정하지 않는다 —
 * 호스트가 레지스트리를 먼저 갱신한 뒤 호출하면, 이후 `syncEndnoteStories`가
 * 스토리→레지스트리 미러로 치환본을 되가져와 양쪽이 일치한다.
 *
 * @returns 치환이 있으면 새 문서, 없으면 `null`
 */
export const patchEndnoteStoryBody = (
  doc: DocumentData,
  endnoteId: string,
  nextBody: InlineItems,
  documentEngine?: DocumentEngine,
): DocumentData | null => {
  const numbers = computeDocumentNoteNumbers(doc, documentEngine);
  const numInfo = numbers.endnotes.get(endnoteId);
  if (!numInfo) return null;
  const options: EndnoteOptions = doc.endnoteOptions ?? DEFAULT_ENDNOTE_OPTIONS;

  let changed = false;
  const nextStories = (doc.stories ?? []).map((s) => {
    if (s.role !== "endnote") return s;
    const ids = orderedIdsForStoryScope(s.id, numbers);
    if (!ids.includes(endnoteId)) return s;
    const endnoteById = new Map<string, NoteItemData>();
    for (const en of doc.endnotes ?? []) endnoteById.set(en.id, en);
    const mapped = mapEndnoteBlocksFromStory(s, ids, numbers.endnotes, options, endnoteById);
    const bodyById = new Map<string, NoteItemData>();
    for (const id of ids) {
      const mappedValue = mapped.get(id);
      let body: InlineItems;
      if (id === endnoteId) {
        body = nextBody;
      } else if (mappedValue === undefined || mappedValue === null) {
        const current = endnoteById.get(id)?.content;
        body = typeof current === "string" ? (current.length > 0 ? [current] : []) : current ?? [];
      } else {
        body = mappedValue;
      }
      bodyById.set(id, { id, content: body.length === 0 ? "" : body.length === 1 && typeof body[0] === "string" ? body[0] : body });
    }
    const rebuilt = buildEndnoteStoryFromMapped(ids, bodyById, numbers.endnotes, options);
    if (
      areStoryContentsEqual(rebuilt.content, s.content) &&
      areParagraphBlocksEqual(rebuilt.paragraphs, s.paragraphs)
    ) {
      return s;
    }
    changed = true;
    return { ...s, content: rebuilt.content, paragraphs: rebuilt.paragraphs };
  });
  if (!changed) return null;
  return { ...doc, stories: nextStories };
};

/**
 * 미주 스토리에서 특정 평문 오프셋(`storyOffset`)이 속한 미주 id를 해석한다.
 *
 * 미주 스토리 본문은 레지스트리(`endnotes`)와 달리 `endnoteId` 토큰 없이
 * `noteText + separator` 접두로 항목을 구분한다. 블록을 순회하며 다음 항목 접두가
 * 등장하면 커서를 전진시키고, 오프셋이 속한 블록의 id를 반환한다(제목 블록은 스킵).
 * 본문 마커 이동(각주 영역/미주 목록 → 본문)의 우클릭 감지 단일 소스다.
 *
 * @param doc - 대상 문서 (미주 레지스트리·옵션 소유)
 * @param storyId - 미주 스토리 id
 * @param storyOffset - 스토리 절대 평문 오프셋
 * @param documentEngine - 배치 페이지 해석용 엔진 (번호 매김에 사용)
 * @returns 오프셋이 속한 미주 id. 미주 범위 밖·미주 없음이면 `undefined`
 */
export const resolveEndnoteIdAtStoryOffset = (
  doc: DocumentData,
  storyId: string,
  storyOffset: number,
  documentEngine?: DocumentEngine,
): string | undefined => {
  const story = (doc.stories ?? []).find((s) => s.id === storyId);
  if (story === undefined || story.role !== "endnote") return undefined;
  const options: EndnoteOptions = doc.endnoteOptions ?? DEFAULT_ENDNOTE_OPTIONS;
  const numbers = computeDocumentNoteNumbers(doc, documentEngine);
  const ids = orderedIdsForStoryScope(story.id, numbers);
  if (ids.length === 0) return undefined;

  const blocks = splitInlineContentIntoBlocks(story.content);
  let idCursor = 0;
  let blockIdx = 0;
  let offset = 0;

  if (options.title.length > 0 && blocks.length > 0) {
    const titleByStyle =
      options.titleStyleName !== undefined &&
      story.paragraphs?.[0]?.styleName === options.titleStyleName;
    const firstBlock = blocks[0];
    if (titleByStyle || (firstBlock !== undefined && plainOfItems(firstBlock) === options.title)) {
      offset += plainOfItems(firstBlock).length + 1;
      blockIdx = 1;
    }
  }

  while (blockIdx < blocks.length && idCursor < ids.length) {
    const block = blocks[blockIdx];
    if (block === undefined) break;
    const blockPlain = plainOfItems(block);
    const blockStart = offset;
    const blockEnd = offset + blockPlain.length;

    if (idCursor + 1 < ids.length) {
      const nextId = ids[idCursor + 1];
      const nextPrefix = `${numbers.endnotes.get(nextId ?? "")?.noteText ?? ""}${options.separator}`;
      if (nextPrefix.length > 0 && blockPlain.startsWith(nextPrefix)) {
        idCursor++;
      }
    }

    if (storyOffset >= blockStart && storyOffset <= blockEnd) {
      return ids[idCursor];
    }

    offset = blockEnd + 1;
    blockIdx++;
  }

  return undefined;
};
