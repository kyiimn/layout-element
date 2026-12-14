import type { ParagraphBlockStyle, TextInlineData, TextInlineStyle } from "@/types";
import type { RunMap } from "./run-map";
import {
  deleteRangeFromRunMap,
  deleteTextFromInline,
  inlineToPlain,
  insertTextIntoInline,
  spliceParagraphBlocks,
} from "./run-map";

/**
 * 각주/미주 본문을 평문 편집 결과로 스플라이스한다.
 * 변경 범위만 insert/delete하고 나머지 런은 원본 참조를 유지한다 (타이핑 조합 재사용).
 */
export type NoteContentSpliceResult = {
  content: string | (string | TextInlineData)[];
  paragraphs?: ParagraphBlockStyle[];
  deletedRange?: { prevRuns: RunMap; start: number; end: number };
};

export type NoteContentSpliceOptions = {
  /** 삽입 텍스트에 적용할 런 스타일 — 노트 pending style 타이핑 커밋이 전달한다 (생략 시 직전 런 스타일 이어받기) */
  insertStyle?: TextInlineStyle;
  /**
   * Enter 개행으로 새로 만들어지는 **첫** 블록에 적용할 문단 스타일 이름.
   * 본문 `_syncParagraphsOnSplice`의 `options.nextStyleName`과 동일 계약 —
   * `spliceParagraphBlocks`로 전달되어 `nextStyle` 체인 이동을 수행한다.
   */
  nextStyleName?: string;
  /**
   * 삽입 전 커서 오프셋. 동일 문자 연속 구간(예: `"aa"` 앞 `0`에 `"a"` 삽입)에서
   * 탐욕적 접두가 커서 뒤로 넘어가는 것을 막고 커서 위치에서 정확히 분할한다.
   */
  cursorOffset?: number;
  /**
   * 명시적 치환 범위(선택 영역 치환). 지정 시 `prevPlain === nextText`여도
   * 조기 종료하지 않고 해당 범위를 삭제·삽입해 문단 스타일·런 경계를 갱신한다.
   */
  replaceRange?: { start: number; end: number };
};

export const spliceNoteContent = (
  note: { content: string | (string | TextInlineData)[]; paragraphs?: ParagraphBlockStyle[] },
  nextText: string,
  options?: NoteContentSpliceOptions,
): NoteContentSpliceResult | null => {
  const base = Array.isArray(note.content) ? note.content : [note.content];
  const { text: prevPlain, runMap: probeRuns } = inlineToPlain(base);
  const explicitRange = options?.replaceRange;
  if (prevPlain === nextText && explicitRange === undefined) return null;

  let delStart: number;
  let delLen: number;
  let insertText: string;

  if (explicitRange !== undefined) {
    const normStart = Math.max(0, Math.min(explicitRange.start, explicitRange.end, prevPlain.length));
    const normEnd = Math.max(normStart, Math.min(Math.max(explicitRange.start, explicitRange.end), prevPlain.length));
    const suffixLen = prevPlain.length - normEnd;
    delStart = normStart;
    delLen = normEnd - normStart;
    insertText = nextText.slice(normStart, Math.max(normStart, nextText.length - suffixLen));
  } else {
    // 첫/마지막 공통 접두·접미 산출 (로컬 순수 로직 — O(n))
    let prefix = 0;
    const maxPrefix = Math.min(prevPlain.length, nextText.length);
    while (prefix < maxPrefix && prevPlain[prefix] === nextText[prefix]) prefix++;
    let suffix = 0;
    const maxSuffix = Math.min(prevPlain.length - prefix, nextText.length - prefix);
    while (
      suffix < maxSuffix &&
      prevPlain[prevPlain.length - 1 - suffix] === nextText[nextText.length - 1 - suffix]
    ) suffix++;

    if (
      options?.cursorOffset !== undefined
      && prevPlain.length - prefix - suffix === 0
      && prefix > options.cursorOffset
    ) {
      const nextPrefix = Math.max(0, Math.min(options.cursorOffset, maxPrefix));
      let nextSuffix = 0;
      const nextMaxSuffix = Math.min(prevPlain.length - nextPrefix, nextText.length - nextPrefix);
      while (
        nextSuffix < nextMaxSuffix &&
        prevPlain[prevPlain.length - 1 - nextSuffix] === nextText[nextText.length - 1 - nextSuffix]
      ) nextSuffix++;
      // 커서 위치에서 순수 삽입으로 성립할 때만(동일 문자 연속 구간) 재앵커한다.
      if (prevPlain.length - nextPrefix - nextSuffix === 0) {
        prefix = nextPrefix;
        suffix = nextSuffix;
      }
    }

    delStart = prefix;
    delLen = prevPlain.length - prefix - suffix;
    insertText = nextText.slice(prefix, nextText.length - suffix);
  }

  // 원자 토큰 확장 — 봉합 경계가 원자 토큰(변수·참조·앵커)을 관통하면 전체 토큰
  // 범위로 확장한다. 본문 `deleteRangeFromRunMap`(`run-map.ts:1318-1324`)과 동일
  // 계약: 부분 삭제가 토큰을 조각내어 orphan 런을 남기는 것을 금지한다.
  // (deleteRangeFromRunMap은 runMap 기반의 경계 조정을 수행하며, 여기서는
  // 조정된 plain-text 경계만 소비해 content 배열 splice에 적용한다.)
  let adjDelStart = delStart;
  let adjDelLen = delLen;
  if (adjDelLen > 0) {
    const { adjustedDelStart, adjustedDelEnd } = deleteRangeFromRunMap(
      probeRuns,
      adjDelStart,
      adjDelStart + adjDelLen,
    );
    adjDelStart = adjustedDelStart;
    adjDelLen = adjustedDelEnd - adjustedDelStart;
  }

  const afterDelete =
    adjDelLen > 0 ? deleteTextFromInline(base, adjDelStart, adjDelLen) : base;
  const nextContent =
    insertText.length > 0
      ? insertTextIntoInline(afterDelete, adjDelStart, insertText, options?.insertStyle)
      : afterDelete;

  // 문단 정렬 — 본문 `_syncParagraphsOnSplice`(text-edit-controller.ts:3980-3993)과
  // 동일 계약: spliceParagraphBlocks를 개행 수와 무관하게 항상 호출한다.
  // 구 구현은 개행 수 게이트로 병합이 아니라 치환(개행 수 동일) 시 paragraphs
  // 경계가 오프셋과 어긋나는 갭을 만들었다.
  const nextParagraphs =
    note.paragraphs !== undefined || options?.nextStyleName !== undefined
      ? spliceParagraphBlocks(
          note.paragraphs ?? [],
          prevPlain,
          adjDelStart,
          adjDelLen,
          insertText,
          options?.nextStyleName !== undefined ? { nextStyleName: options.nextStyleName } : undefined,
        )
      : note.paragraphs;

  return {
    content: nextContent,
    ...(nextParagraphs !== undefined && { paragraphs: nextParagraphs }),
    ...(adjDelLen > 0 && {
      deletedRange: { prevRuns: probeRuns, start: adjDelStart, end: adjDelStart + adjDelLen },
    }),
  };
};
