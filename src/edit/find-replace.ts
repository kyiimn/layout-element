import type { ParagraphBlockStyle, TextHighlightItem, TextInlineData, TextInlineStyle } from "@/types";
import { INLINE_MARKER_SENTINEL, isWordChar } from "@/constants";
import { FrameEngine, StoryEngine, TableCellEngine, TableEngine, TextFrameEngine } from "@/engine";
import type { AbsTransform, DocumentEngine } from "@/engine";
import {
  enumerateFootnoteBlocks,
  enumerateFootnoteGlyphs,
  enumerateTableFootnoteBlocks,
  enumerateTableFootnoteGlyphs,
  footnotePrefixLength,
  groupFootnoteGlyphsIntoLines,
  type FootnoteBlockInfo,
} from "@/engine/footnote-layout";
import {
  deleteTextFromInline,
  inlineToPlain,
  insertAtomicTokenIntoContent,
  insertTextIntoInline,
  normalizeInlineContent,
  runMapFromContent,
  spliceParagraphBlocks,
} from "./run-map";
import { threadtextFrameCoverageFromEngine } from "./thread-coverage";

/**
 * 텍스트 검색 조건.
 *
 * InDesign 찾기/바꾸기의 검색 옵션을 대응하는 순수 조건 타입이다. 문자열
 * 리터럴 검색만 지원하며 정규식(GREP)·서식 검색은 범위 밖이다.
 */
export type FindTextOptions = {
  /**
   * 검색어. 빈 문자열이면 결과 없음.
   */
  query: string;

  /**
   * 대소문자 구분 (기본 `false` — InDesign 기본 동일).
   */
  matchCase?: boolean;

  /**
   * 전체 단어 일치 (기본 `false`). 단어 경계는 `src/constants/line-break.ts`의
   * alnum 분류(`isWordChar`)를 재사용해 판정한다(새 경계 정의 금지). CJK 음절은
   * 단어 경계를 구성하지 않는다 — CJK 인접 매치는 `wholeWord: true`에서 제외된다
   * (InDesign 유사 동작).
   */
  wholeWord?: boolean;
};

/**
 * content plain 공간(변수 해석됨)의 매치. 반개구간 `[start, end)`.
 *
 * @param start - 매치 시작 오프셋 (포함)
 * @param end - 매치 종료 오프셋 (미포함, `end - start === query.length`)
 */
export type ContentTextMatch = {
  start: number;
  end: number;
};

/**
 * 문자가 CJK 음절(한글 음절·자모, 한자, 가나)인지 판정한다.
 *
 * CJK 음절은 알파벳/숫자 워드(단어)를 구성하지 않으면서 동시에 단어 경계도
 * 구성하지 않는다(`isWordChar`가 `false`를 반환하지만 공백·문장부호와 달리
 * 단어를 분리하지 않음). 따라서 `wholeWord` 판정은 알파벳/숫자 판정과 별도로
 * CJK 인접 여부를 배제해야 한다.
 *
 * @param char - 검사할 단일 문자
 * @returns CJK 음절(한글 음절·자모, 한자, 가나)이면 `true`
 * @throws 없음
 */
const isCjkSyllable = (char: string): boolean => {
  const code = char.charCodeAt(0);
  return (
    (code >= 0x1100 && code <= 0x11ff) || // 한글 자모 (Hangul Jamo)
    (code >= 0x3040 && code <= 0x30ff) || // 히라가나·가타카나
    (code >= 0x3130 && code <= 0x318f) || // 한글 호환 자모
    (code >= 0x3400 && code <= 0x4dbf) || // CJK 통합 확장 A
    (code >= 0x4e00 && code <= 0x9fff) || // CJK 통합 한자
    (code >= 0xac00 && code <= 0xd7a3) || // 한글 음절
    (code >= 0xf900 && code <= 0xfaff) // CJK 호환 한자
  );
};

/**
 * plain 텍스트의 특정 오프셋 글자가 워드(영문·숫자) 글자인지 판정한다.
 *
 * `isWordChar(prev, char, next)`의 3-글자 시그니처를 재사용해 해당 글자를
 * 주변 글자와 함께 판정한다(`.`/`,` 조인터 처리 포함). 문자열 양끝은
 * `undefined`로 래핑한다.
 *
 * @param text - plain 텍스트
 * @param offset - 판정할 글자 오프셋 (문자열 범위 내)
 * @returns 워드 구성 글자면 `true`
 * @throws 없음
 */
const isWordCharAt = (text: string, offset: number): boolean => {
  const prev = offset > 0 ? text[offset - 1] : undefined;
  const next = offset + 1 < text.length ? text[offset + 1] : undefined;
  return isWordChar(prev, text[offset], next);
};

/**
 * 매치 `[start, end)`가 `wholeWord`(전체 단어) 조건을 만족하는지 판정한다.
 *
 * 매치 양단 인접 글자가 (a) 워드 글자(영문·숫자·조인터)로 이어지거나
 * (b) CJK 음절이면 단어 경계가 아니므로 전체 단어로 인정하지 않는다.
 * 공백·문장부호·문자열 양끝만이 유효한 단어 경계다.
 *
 * @param text - plain 텍스트 (원본 대소문자)
 * @param start - 매치 시작 오프셋 (포함)
 * @param end - 매치 종료 오프셋 (미포함)
 * @returns 전체 단어 조건을 만족하면 `true`
 * @throws 없음
 * @example
 * ```ts
 * isWholeWordMatch("there", 0, 3);      // false — 뒤 'r'이 워드 글자
 * isWholeWordMatch("the end", 0, 3);    // true  — 뒤 ' '이 단어 경계
 * isWholeWordMatch("한글the한글", 2, 5); // false — 앞 '글'·뒤 '한'이 CJK
 * ```
 */
const isWholeWordMatch = (text: string, start: number, end: number): boolean => {
  if (start > 0) {
    const left = text[start - 1];
    if (isWordCharAt(text, start - 1) || isCjkSyllable(left)) return false;
  }
  if (end < text.length) {
    const right = text[end];
    if (isWordCharAt(text, end) || isCjkSyllable(right)) return false;
  }
  return true;
};

/**
 * 매치 `[start, end)`가 변수(`variable`) 런 범위와 교차하는지 판정한다.
 *
 * 반개구간 교차 판정: `start < entry.end && end > entry.start`. 경계에만
 * 접촉하는 경우(`end === variableStart` 또는 `start === variableEnd`)는
 * 교차가 아니므로 포함된다.
 *
 * @param runMap - `inlineToPlain`이 반환한 런 맵
 * @param start - 매치 시작 오프셋 (포함)
 * @param end - 매치 종료 오프셋 (미포함)
 * @returns 변수 런과 교차하면 `true`
 * @throws 없음
 * @example
 * ```ts
 * // variable 런 [2, 4)와 [1, 3) 매치 — 교차 → true
 * // variable 런 [2, 4)와 [0, 2) 매치 — end === 2, 교차 없음 → false
 * ```
 */
const intersectsVariable = (
  runMap: ReturnType<typeof inlineToPlain>["runMap"],
  start: number,
  end: number,
): boolean => {
  for (const entry of runMap) {
    const isProtectedToken =
      entry.variable !== undefined ||
      entry.footnoteId !== undefined ||
      entry.endnoteId !== undefined ||
      entry.crossReferenceId !== undefined;
    if (isProtectedToken && start < entry.end && end > entry.start) {
      return true;
    }
  }
  return false;
};

/**
 * 검색 실행 — content 1건에 대한 매치 목록 (변수 런 교차 매치 제외).
 *
 * plain 공간(변수 해석됨)에서 대소문자·전체 단어 옵션을 적용해 비중복 전진
 * 스캔으로 매치를 수집한다. 문자열 content는 변수 고려 없이, 배열 content는
 * `inlineToPlain`의 런 맵으로 변수 런 교차 여부를 판정한다.
 *
 * @param content - 검색 대상. `string` 또는 `(string | TextInlineData)[]`
 * @param options - 검색 조건 (`query`·`matchCase`·`wholeWord`)
 * @returns 반개구간 `[start, end)` 매치 배열 (오프셋 오름차순)
 * @throws 없음 — 빈 질의·질의가 content보다 길면 빈 배열을 반환한다
 * @example
 * ```ts
 * findTextMatchesInContent("the end there", { query: "the" });
 * // → [{ start: 0, end: 3 }, { start: 8, end: 11 }]
 * findTextMatchesInContent("the end", { query: "the", wholeWord: true });
 * // → [{ start: 0, end: 3 }]
 * ```
 */
export const findTextMatchesInContent = (
  content: string | (string | TextInlineData)[],
  options: FindTextOptions,
): ContentTextMatch[] => {
  const { text, runMap } = inlineToPlain(content);
  const query = options.query;
  if (query.length === 0) return [];

  let searchText = text;
  let origIndices: number[] | null = null;
  if (text.includes(INLINE_MARKER_SENTINEL)) {
    origIndices = [];
    let stripped = "";
    for (let i = 0; i < text.length; i++) {
      if (text[i] === INLINE_MARKER_SENTINEL) continue;
      stripped += text[i];
      origIndices.push(i);
    }
    searchText = stripped;
  }

  if (query.length > searchText.length) return [];

  const matchCase = options.matchCase === true;
  const wholeWord = options.wholeWord === true;
  const haystack = matchCase ? searchText : searchText.toLowerCase();
  const needle = matchCase ? query : query.toLowerCase();

  const matches: ContentTextMatch[] = [];
  let from = 0;
  for (;;) {
    const s = haystack.indexOf(needle, from);
    if (s < 0) break;
    const e = s + needle.length;
    const origStart = origIndices ? (origIndices[s] ?? s) : s;
    const origEnd = origIndices ? ((origIndices[e - 1] ?? e - 1) + 1) : e;
    if (!intersectsVariable(runMap, origStart, origEnd) && (!wholeWord || isWholeWordMatch(searchText, s, e))) {
      matches.push({ start: origStart, end: origEnd });
    }
    from = e;
  }
  return matches;
};

/**
 * 순수 치환: `[start, end)` 범위를 `replacement`로 교체한 content + paragraphs.
 *
 * 구성 순서는 반드시 `deleteTextFromInline` → `insertTextIntoInline`이다
 * (삭제 선행이 오프셋 안전을 보장). 삽입 스타일은 미지정(경계 런 스타일 상속 —
 * 타이핑과 동일). `paragraphs`는 `spliceParagraphBlocks`로 동기화해 문단
 * 경계를 넘는 치환(매치가 `\n` 포함 → 병합, 치환어가 `\n` 포함 → 분할)을
 * 반영한다.
 *
 * @param content - 원본 인라인 콘텐츠 (변경하지 않음)
 * @param paragraphs - 문단 블록 스타일 배열 (`\n` 블록 인덱스 배열)
 * @param plainBefore - 치환 전 plain 텍스트 (호출자가 `engine.plainText`로 보유)
 * @param start - 치환 시작 오프셋 (포함)
 * @param end - 치환 종료 오프셋 (미포함)
 * @param replacement - 삽입할 텍스트 (`\n` 포함 가능)
 * @returns 교체된 content + 동기화된 paragraphs
 * @throws `start`/`end`가 plain 범위를 벗어나면 `deleteTextFromInline`/`insertTextIntoInline`의 Error
 * @example
 * ```ts
 * replaceTextInRange(["가", { content: "나", textInlineStyle: { fontSize: 8 } }], undefined, "가나", 1, 2, "바꿈");
 * // → { content: ["가", { content: "바꿈", textInlineStyle: { fontSize: 8 } }], paragraphs: undefined }
 * ```
 */
export const replaceTextInRange = (
  content: string | (string | TextInlineData)[],
  paragraphs: readonly ParagraphBlockStyle[] | undefined,
  plainBefore: string,
  start: number,
  end: number,
  replacement: string,
  insertStyle?: TextInlineStyle,
): { content: string | (string | TextInlineData)[]; paragraphs: ParagraphBlockStyle[] | undefined } => {
  const normalized = normalizeInlineContent(content);
  const runs = runMapFromContent(normalized);
  const preservedSentinels = runs.filter(
    (r) =>
      r.start >= start &&
      r.end <= end &&
      (r.textAnchorId !== undefined || (r.indexMarkerIds !== undefined && r.indexMarkerIds.length > 0)),
  );

  const afterDelete = deleteTextFromInline(normalized, start, end - start);
  let nextContent: (string | TextInlineData)[] = insertTextIntoInline(afterDelete, start, replacement, insertStyle);
  let nextParagraphs = spliceParagraphBlocks(paragraphs, plainBefore, start, end - start, replacement);

  if (preservedSentinels.length > 0) {
    let cursor = start;
    for (const s of preservedSentinels) {
      nextContent = insertAtomicTokenIntoContent(nextContent, cursor, 0, INLINE_MARKER_SENTINEL, {
        ...(s.textAnchorId !== undefined && { textAnchorId: s.textAnchorId }),
        ...(s.indexMarkerIds !== undefined && { indexMarkerIds: s.indexMarkerIds }),
        ...(s.characterStyleName !== undefined && { characterStyleName: s.characterStyleName }),
        ...(s.style !== undefined && { style: s.style }),
      });
      cursor += INLINE_MARKER_SENTINEL.length;
    }
    if (nextParagraphs) {
      nextParagraphs = spliceParagraphBlocks(
        nextParagraphs,
        plainBefore.slice(0, start) + replacement + plainBefore.slice(end),
        start,
        0,
        INLINE_MARKER_SENTINEL.repeat(preservedSentinels.length),
      );
    }
  }
  return { content: nextContent, paragraphs: nextParagraphs };
};

/**
 * 문서 단위 매치 — 오프셋은 "소속 프레임의 model plain 공간"
 * (스레드 프레임이면 스토리 절대 == 전 스토리 plain).
 */
export type DocumentTextMatch = {
  /** 귀속 페이지 id (DocumentEngine 페이지 순서 기준 정렬된 리스트의 원소). */
  pageId: string;
  /** 매치를 표시하는 textFrame 엔진 id (커버링 프레임). */
  frameId: string;
  /** 스레드 소속 시 스토리 id, 단일 프레임이면 undefined. */
  storyId?: string;
  /** 각주 본문 소속 시 footnote id, 스토리·프레임 매치면 undefined. */
  noteId?: string;
  /** 프레임 model plain 공간 오프셋 (스레드 = 스토리 절대, 노트 = note 본문 절대). */
  start: number;
  end: number;
  /** 매치 원문 (컨텍스트/표시용). */
  text: string;
};

/**
 * 문단 엔진의 조상 FrameEngine 체인을 `parentFrame`에서부터 위로 순회한다.
 *
 * 순회는 문단을 감싸는 프레임(`TextFrameEngineData.parentFrame`)에서 시작해,
 * `FrameEngine.parent`가 `FrameEngine`이면 계속 올라가고, `TableCellEngine`이면
 * `TableCellEngine.parentFrame`(테이블을 감싸는 외부 프레임)으로 점프해
 * 테이블 셀 내부 문단의 조상까지 끊기지 않게 잇는다. `PageEngine`(최상위)이면
 * 종료한다.
 *
 * @param textFrame - 판정 대상 문단 엔진
 * @param predicate - 각 조상 프레임에 적용할 조건
 * @returns 조건을 만족하는 조상 프레임이 하나라도 있으면 `true`
 * @throws 없음
 */
const anyAncestorFrame = (
  engine: TextFrameEngine | FrameEngine,
  predicate: (frame: FrameEngine) => boolean,
): boolean => {
  let frame: FrameEngine | undefined = engine instanceof FrameEngine ? engine : engine.data.parentFrame;
  while (frame) {
    if (predicate(frame)) return true;
    const parent = frame.parent;
    if (parent instanceof FrameEngine) {
      frame = parent;
    } else if (parent instanceof TableCellEngine) {
      frame = parent.parentFrame;
    } else {
      frame = undefined;
    }
  }
  return false;
};

/** 조상 프레임 체인(자신 포함)에 `visible === false` 프레임이 있는지 판정한다. */
const isFrameOrAncestorHidden = (engine: TextFrameEngine | FrameEngine): boolean =>
  anyAncestorFrame(engine, (frame) => frame.visible === false);

/** 조상 프레임 체인(자신 포함)에 `lock === true` 프레임이 있는지 판정한다. */
const isFrameOrAncestorLocked = (engine: TextFrameEngine | FrameEngine): boolean =>
  anyAncestorFrame(engine, (frame) => frame.data.lock === true);

/** 조상 프레임 체인(자신 포함)에 미오버라이드 투영 마스터 프레임이 있는지 판정한다. */
const isFrameOrAncestorProjected = (engine: TextFrameEngine | FrameEngine): boolean =>
  anyAncestorFrame(engine, (frame) => frame.isMasterProjected);

/**
 * 문서 전체 검색 (§2.3 순회·범위 정책 적용). 결과 순서:
 * `DocumentEngine.pageEngines` 순서 → 페이지 내 `collectVisibleTextFrameEngines` 순서
 * → 오프셋 오름차순. 스레드는 체인당 1회 검색 후 커버리지 귀속(같은 스토리 매치가
 * 여러 페이지에 분산 배치됨).
 *
 * 검색 대상:
 * - 스레드 스토리(`engine.data.stories` 검증): head 프레임의 `textContent`(해석됨)를
 *   1회 읽어 검색하고, 각 매치를 커버리지 교차 프레임에 귀속한다. 커버리지를 모두
 *   벗어난 매치(오버셋)는 마지막 커버 프레임에 귀속한다.
 * - 단일(비스레드) 문단: 페이지 순회 × `collectVisibleTextFrameEngines` 순서로 직접 검색.
 *
 * 제외(귀속 프레임 기준, 스레드·단일 공통):
 * (a) 미오버라이드 투영 마스터 프레임, (b) `visible === false`(단일은 수집 단계에서,
 *     스레드는 귀속 시 제외), (c) 잠김(자신 또는 조상 FrameEngine).
 *
 * @param documentEngine - 문서 엔진 (레이아웃 완료 후 호출)
 * @param options - 검색 조건 (`query`·`matchCase`·`wholeWord`)
 * @returns 결정적 순서의 문서 매치 배열
 * @throws 없음 — 빈 질의·질의 부재는 빈 배열
 */
export const collectDocumentTextMatches = (
  documentEngine: DocumentEngine,
  options: FindTextOptions,
): DocumentTextMatch[] => {
  const matches: DocumentTextMatch[] = [];

  // 페이지 순서 × collectVisibleTextFrameEngines 순서의 결정적 위치를 1회 구축한다.
  // (a)·(b)·(c)를 통과한 귀속 프레임은 반드시 이 맵에 존재한다.
  const frameMeta = new Map<string, { pageId: string; pageIndex: number; frameIndex: number }>();
  for (let pageIndex = 0; pageIndex < documentEngine.pageEngines.length; pageIndex++) {
    const pageEngine = documentEngine.pageEngines[pageIndex];
    const pageId = pageEngine.data.id ?? "";
    const frames = pageEngine.collectVisibleTextFrameEngines();
    for (let frameIndex = 0; frameIndex < frames.length; frameIndex++) {
      const id = frames[frameIndex].id;
      if (id !== undefined) frameMeta.set(id, { pageId, pageIndex, frameIndex });
    }
    let tableIndex = frames.length;
    for (const result of documentEngine.tableStoryResults ?? []) {
      for (const fragment of result.fragments) {
        const hostId = result.frameIds[fragment.frameIndex];
        if (hostId === undefined || pageEngine.findEngineById(hostId) === undefined) continue;
        const fe = documentEngine.findEngineById(hostId);
        if (!(fe instanceof FrameEngine)) continue;
        const tableEngine = fe.childEngines.find((e): e is TableEngine => e instanceof TableEngine);
        const tid = tableEngine?.data.id ?? hostId;
        if (!frameMeta.has(tid)) {
          frameMeta.set(tid, { pageId, pageIndex, frameIndex: tableIndex++ });
        }
      }
    }
  }

  const stories = StoryEngine.validate(documentEngine.data.stories);
  const threadedFrameIds = new Set<string>();
  for (const story of stories) {
    for (const id of story.textFrameIds ?? []) threadedFrameIds.add(id);
  }

  // 1) 스레드 스토리 — 체인당 1회 검색 후 커버리지 귀속.
  for (const story of stories) {
    const chain: TextFrameEngine[] = [];
    for (const id of story.textFrameIds ?? []) {
      const found = documentEngine.findEngineById(id);
      if (found instanceof TextFrameEngine) chain.push(found);
    }
    if (chain.length === 0) continue;

    const content = chain[0].textContent;
    const contentMatches = findTextMatchesInContent(content, options);
    if (contentMatches.length === 0) continue;
    const plain = inlineToPlain(content).text;

    // 귀속 풀: 숨김 프레임은 제외. 오버셋 귀속 싱크는 마지막 커버 프레임.
    const visibleChain = chain.filter((engine) => !isFrameOrAncestorHidden(engine));
    if (visibleChain.length === 0) continue;
    let lastCovered: TextFrameEngine | undefined;
    for (let i = visibleChain.length - 1; i >= 0; i--) {
      if (threadtextFrameCoverageFromEngine(visibleChain[i]) !== null) {
        lastCovered = visibleChain[i];
        break;
      }
    }
    if (lastCovered === undefined) continue;

    for (const m of contentMatches) {
      let attributed: TextFrameEngine | undefined;
      for (const engine of visibleChain) {
        const cov = threadtextFrameCoverageFromEngine(engine);
        if (cov !== null && m.start < cov.end && m.end > cov.start) {
          attributed = engine;
          break;
        }
      }
      if (attributed === undefined) attributed = lastCovered;

      if (isFrameOrAncestorProjected(attributed) || isFrameOrAncestorLocked(attributed)) continue;

      const frameId = attributed.id;
      if (frameId === undefined) continue;
      matches.push({
        pageId: frameMeta.get(frameId)?.pageId ?? "",
        frameId,
        ...(story.id !== undefined && { storyId: story.id }),
        start: m.start,
        end: m.end,
        text: plain.slice(m.start, m.end).split(INLINE_MARKER_SENTINEL).join(""),
      });
    }
  }

  // 2) 단일(비스레드) 문단 — collectVisibleTextFrameEngines 순서로 직접 검색.
  for (let pageIndex = 0; pageIndex < documentEngine.pageEngines.length; pageIndex++) {
    const pageEngine = documentEngine.pageEngines[pageIndex];
    const pageId = pageEngine.data.id ?? "";
    for (const textFrame of pageEngine.collectVisibleTextFrameEngines()) {
      const frameId = textFrame.id;
      if (frameId === undefined || threadedFrameIds.has(frameId)) continue;
      if (isFrameOrAncestorProjected(textFrame) || isFrameOrAncestorLocked(textFrame)) continue;

      const content = textFrame.textContent;
      const contentMatches = findTextMatchesInContent(content, options);
      if (contentMatches.length === 0) continue;
      const plain = inlineToPlain(content).text;
      for (const m of contentMatches) {
        matches.push({
          pageId,
          frameId,
          start: m.start,
          end: m.end,
          text: plain.slice(m.start, m.end).split(INLINE_MARKER_SENTINEL).join(""),
        });
      }
    }
  }

  // 3) 각주 본문 — 문서 레지스트리 순으로 검색 후 커버리지 프레임에 귀속.
  for (const note of documentEngine.data.footnotes ?? []) {
    const contentMatches = findTextMatchesInContent(note.content, options);
    if (contentMatches.length === 0) continue;
    const plain = inlineToPlain(note.content).text;
    const coverages = collectNoteCoverageEntries(documentEngine, note.id, plain.length);
    for (const m of contentMatches) {
      const cov = coverages.find((c) => m.start >= c.noteStart && m.start < c.noteEnd)
        ?? coverages[coverages.length - 1];
      if (cov === undefined) continue;
      const gateEngine = cov.engine instanceof TextFrameEngine
        ? cov.engine
        : (documentEngine.findEngineById(cov.frameId) instanceof FrameEngine
          ? (documentEngine.findEngineById(cov.frameId) as FrameEngine)
          : undefined);
      if (gateEngine !== undefined && (isFrameOrAncestorProjected(gateEngine) || isFrameOrAncestorLocked(gateEngine))) {
        continue;
      }
      matches.push({
        pageId: pageIdOfFrame(documentEngine, cov.frameId),
        frameId: cov.frameId,
        noteId: note.id,
        start: m.start,
        end: m.end,
        text: plain.slice(m.start, m.end).split(INLINE_MARKER_SENTINEL).join(""),
      });
    }
  }

  matches.sort((a, b) => {
    const ma = frameMeta.get(a.frameId);
    const mb = frameMeta.get(b.frameId);
    const pa = ma?.pageIndex ?? Number.MAX_SAFE_INTEGER;
    const pb = mb?.pageIndex ?? Number.MAX_SAFE_INTEGER;
    if (pa !== pb) return pa - pb;
    const fa = ma?.frameIndex ?? Number.MAX_SAFE_INTEGER;
    const fb = mb?.frameIndex ?? Number.MAX_SAFE_INTEGER;
    if (fa !== fb) return fa - fb;
    return a.start - b.start;
  });

  return matches;
};

type NoteCoverageEntry = {
  frameId: string;
  channel: "text" | "stream";
  engine: TextFrameEngine | TableEngine;
  prefix: { noteNumberText: string; separator: string };
  chainBase: number;
  absLeft: number;
  absTop: number;
  absTransform?: AbsTransform;
  noteStart: number;
  noteEnd: number;
};

const collectNoteCoverageEntries = (
  documentEngine: DocumentEngine,
  footnoteId: string,
  bodyLength: number,
): NoteCoverageEntry[] => {
  type RawEntry = {
    frameId: string;
    channel: "text" | "stream";
    engine: TextFrameEngine | TableEngine;
    chainBase: number;
    absLeft: number;
    absTop: number;
    absTransform?: AbsTransform;
    blocks: FootnoteBlockInfo[];
    prefix: { noteNumberText: string; separator: string };
  };

  const entries: RawEntry[] = [];
  let streamChainBase = 0;
  for (const result of documentEngine.tableStoryResults ?? []) {
    for (const fragment of result.fragments) {
      const frameId = result.frameIds[fragment.frameIndex];
      if (frameId === undefined) continue;
      const fe = documentEngine.findEngineById(frameId);
      if (!(fe instanceof FrameEngine)) continue;
      const tableEngine = fe.childEngines.find((e): e is TableEngine => e instanceof TableEngine);
      if (tableEngine === undefined) continue;
      const blocks = enumerateTableFootnoteBlocks(tableEngine, footnoteId);
      if (blocks.length === 0) continue;
      const prefix = tableEngine.tableFootnoteArea?.notePrefixes.get(footnoteId);
      if (prefix === undefined) continue;
      const contentOffset = tableEngine.tableFootnoteArea?.frameContentOffsetMm ?? { left: 0, top: 0 };
      entries.push({
        frameId: tableEngine.data.id ?? frameId,
        channel: "stream",
        engine: tableEngine,
        chainBase: streamChainBase,
        absLeft: fe.absRect.absLeft + contentOffset.left,
        absTop: fe.absRect.absTop + contentOffset.top,
        ...(fe.absTransform !== undefined && { absTransform: fe.absTransform }),
        blocks,
        prefix,
      });
      streamChainBase += blocks.reduce((a, b) => a + b.chars, 0);
    }
  }

  if (entries.length === 0) {
    for (const story of StoryEngine.validate(documentEngine.data.stories)) {
      const ids = (story.textFrameIds ?? []).filter(
        (id) => documentEngine.findEngineById(id) instanceof TextFrameEngine,
      );
      const owns = ids.some((id) => {
        const e = documentEngine.findEngineById(id);
        return e instanceof TextFrameEngine && enumerateFootnoteBlocks(e, footnoteId).length > 0;
      });
      if (!owns) continue;
      let chainBase = 0;
      for (const id of ids) {
        const engine = documentEngine.findEngineById(id);
        if (!(engine instanceof TextFrameEngine)) continue;
        const blocks = enumerateFootnoteBlocks(engine, footnoteId);
        const prefix = engine.getFootnotePrefix(footnoteId);
        if (prefix === undefined) continue;
        entries.push({
          frameId: id,
          channel: "text",
          engine,
          chainBase,
          absLeft: engine.data.parentAbsRect.absLeft,
          absTop: engine.data.parentAbsRect.absTop,
          absTransform: engine.absTransform,
          blocks,
          prefix,
        });
        chainBase += blocks.reduce((a, b) => a + b.chars, 0);
      }
      break;
    }
  }
  // 단일(비스레드) 문단 폴백 — 스토리에 없는 텍스트 프레임의 각주 밴드도 검색한다.
  // 스토리·표 채널이 없으면 각주는 참조를 담은 단일 문단의 밴드에 조판된다
  // (`EditManager._resolveNoteChainEntries`의 마운트 DOM 폴백과 동일 시나리오 —
  // 레거시 단일 페이지 등). 이 폴백이 없으면 단일 문단의 각주가 검색·하이라이트·
  // 치환에서 통째로 누락된다.
  if (entries.length === 0) {
    let chainBase = 0;
    for (const pageEngine of documentEngine.pageEngines) {
      for (const textFrame of pageEngine.collectVisibleTextFrameEngines()) {
        const blocks = enumerateFootnoteBlocks(textFrame, footnoteId);
        const prefix = textFrame.getFootnotePrefix(footnoteId);
        if (prefix === undefined) continue;
        const id = textFrame.id;
        if (id === undefined) continue;
        entries.push({
          frameId: id,
          channel: "text",
          engine: textFrame,
          chainBase,
          absLeft: textFrame.data.parentAbsRect.absLeft,
          absTop: textFrame.data.parentAbsRect.absTop,
          ...(textFrame.absTransform !== undefined && { absTransform: textFrame.absTransform }),
          blocks,
          prefix,
        });
        chainBase += blocks.reduce((a, b) => a + b.chars, 0);
      }
    }
  }
  if (entries.length === 0) return [];

  const first = entries[0];
  if (first === undefined) return [];
  const prefixLen = footnotePrefixLength(first.prefix.noteNumberText, first.prefix.separator);
  const out: NoteCoverageEntry[] = [];
  for (const entry of entries) {
    for (const blk of entry.blocks) {
      if (blk.chars <= 0) continue;
      const noteStart = Math.max(0, entry.chainBase + blk.localDisplayStart - prefixLen);
      const prev = out[out.length - 1];
      if (prev !== undefined) prev.noteEnd = noteStart;
      out.push({
        frameId: entry.frameId,
        channel: entry.channel,
        engine: entry.engine,
        prefix: entry.prefix,
        chainBase: entry.chainBase,
        absLeft: entry.absLeft,
        absTop: entry.absTop,
        ...(entry.absTransform !== undefined && { absTransform: entry.absTransform }),
        noteStart,
        noteEnd: bodyLength,
      });
    }
  }
  return out;
};

const pageIdOfFrame = (documentEngine: DocumentEngine, frameId: string): string => {
  for (const page of documentEngine.pageEngines) {
    if (page.findEngineById(frameId) !== undefined) return page.data.id ?? "";
  }
  return "";
};

/**
 * 매치 → 하이라이트 아이템 (§4.2.4).
 *
 * 각 매치의 `frameId`를 `findEngineById`로 해석해 `TextFrameEngine`이 아니면
 * 건너뛴다. rect는 `engine.getSelectionRects(match.start - engine.contentFrom,
 * match.end - engine.contentFrom)`으로 산출한다 — `contentFrom`은 단일 프레임이면
 * 0이고 스레드 프레임이면 스토리 절대 커서이므로, 두 경우 모두 프레임-로컬 오프셋으로
 * 정규화된다(thread-selection 커버리지 클리핑과 동일 의미). rect가 빈 배열(오버셋
 * 등 미배치 범위)이면 해당 매치의 아이템을 생성하지 않는다.
 *
 * @param documentEngine - 문서 엔진 (레이아웃 완료 후 호출)
 * @param matches - `collectDocumentTextMatches`가 반환한 매치 배열
 * @param options - `activeIndex`의 매치는 `kind: 'find-active'`, 나머지는 `'find'`
 * @returns 하이라이트 아이템 배열 (스킵된 매치는 제외)
 * @throws 없음
 */
export const buildTextHighlightItems = (
  documentEngine: DocumentEngine,
  matches: readonly DocumentTextMatch[],
  options: { activeIndex?: number } = {},
): TextHighlightItem[] => {
  const items: TextHighlightItem[] = [];
  const storyChains = new Map<string, TextFrameEngine[]>();
  for (const story of StoryEngine.validate(documentEngine.data.stories)) {
    if (story.id === undefined) continue;
    const chain: TextFrameEngine[] = [];
    for (const id of story.textFrameIds ?? []) {
      const found = documentEngine.findEngineById(id);
      if (found instanceof TextFrameEngine) chain.push(found);
    }
    if (chain.length > 0) storyChains.set(story.id, chain);
  }

  const pushHighlightForEngine = (
    engine: TextFrameEngine,
    frameId: string,
    match: DocumentTextMatch,
    kind: TextHighlightItem["kind"],
  ): void => {
    const rects = engine.getSelectionRects(
      match.start - engine.contentFrom,
      match.end - engine.contentFrom,
    );
    if (rects.length === 0) return;

    items.push({
      frameId,
      kind,
      rects,
      ...(engine.absTransform !== undefined && { absTransform: engine.absTransform }),
    });
  };

  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    if (match === undefined) continue;
    const kind: TextHighlightItem["kind"] = i === options.activeIndex ? "find-active" : "find";

    if (match.noteId !== undefined) {
      const note = documentEngine.readFootnote(match.noteId);
      if (note === undefined) continue;
      const bodyLength = inlineToPlain(note.content).text.length;
      const coverages = collectNoteCoverageEntries(documentEngine, match.noteId, bodyLength);
      const seenFrameIds = new Set<string>();
      for (const cov of coverages) {
        if (seenFrameIds.has(cov.frameId)) continue;
        seenFrameIds.add(cov.frameId);
        const prefixLen = footnotePrefixLength(cov.prefix.noteNumberText, cov.prefix.separator);
        const fromDisplay = match.start + prefixLen - cov.chainBase;
        const toDisplay = match.end + prefixLen - cov.chainBase;
        const glyphs = cov.channel === "stream"
          ? enumerateTableFootnoteGlyphs(cov.engine as TableEngine, match.noteId)
          : enumerateFootnoteGlyphs(cov.engine as TextFrameEngine, match.noteId);
        const inRange = glyphs.filter((g) => g.sourceOffset >= fromDisplay && g.sourceOffset < toDisplay);
        if (inRange.length === 0) continue;

        const rects: TextHighlightItem["rects"] = groupFootnoteGlyphsIntoLines(inRange).map((line) => {
          const width = line.toMm - line.fromMm;
          return {
            left: line.fromMm + cov.absLeft,
            right: line.fromMm + cov.absLeft + width,
            top: line.topMm + cov.absTop,
            bottom: line.topMm + cov.absTop + line.heightMm,
            width,
            height: line.heightMm,
          };
        });

        items.push({
          frameId: cov.frameId,
          kind,
          rects,
          ...(cov.absTransform !== undefined && { absTransform: cov.absTransform }),
        });
      }
      continue;
    }

    const chain = match.storyId !== undefined ? storyChains.get(match.storyId) : undefined;
    if (chain !== undefined) {
      for (const engine of chain) {
        const frameId = engine.id;
        if (frameId === undefined) continue;
        if (
          isFrameOrAncestorHidden(engine) ||
          isFrameOrAncestorProjected(engine) ||
          isFrameOrAncestorLocked(engine)
        ) {
          continue;
        }
        const cov = threadtextFrameCoverageFromEngine(engine);
        if (cov === null || match.start >= cov.end || match.end <= cov.start) continue;
        pushHighlightForEngine(engine, frameId, match, kind);
      }
      continue;
    }

    const engine = documentEngine.findEngineById(match.frameId);
    if (!(engine instanceof TextFrameEngine)) continue;
    pushHighlightForEngine(engine, match.frameId, match, kind);
  }

  return items;
};
