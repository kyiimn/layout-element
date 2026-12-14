/**
 * 스레드 편집 연산 — `StoryData[]`의 순수 변환 (DOM-free, Node.js 호환).
 *
 * 사용자가 편집 화면에서 텍스트프레임(단락) 간 스레드를 생성·해제·분할할 때
 * 필요한 **데이터 변환 규칙**을 단일 소스로 소유한다. 이 모듈은 어떤 엔진
 * 상태도 변이하지 않으며(원본 배열·스토리 객체 불변), 반환 배열은 소비자
 * (`LayoutDocumentElement.stories` setter 경유)가 `engine.data.stories`에
 * 커밋한다 — `auto-thread-splitter.ts`와 동일한 순수 함수 계약이다.
 *
 * ## 불변식 (RULES §1.10 대조)
 * - **story 단일 소스**: 모든 연산은 `content`를 수정하지 않는다. 유일한 예외는
 *   `splitStory`의 하류 신규 스토리로, head의 live `textContent` 폴백
 *   (`thread.content ?? head.textContent`)이 분할 전 텍스트를 되살리지 않도록
 *   **명시적 `content: ''`**를 부여한다 (하류 프레임은 빈 채로 체인만 유지 —
 *   InDesign "해제 후 하류 프레임은 비어 있음" 패리티).
 * - **원본 identity 보존**: 변경되지 않은 스토리는 동일 참조로 반환한다.
 *   writeback(`_writebackThreadStory`)이 `engine.data.stories`의 원본 객체에
 *   기록되므로, 무관한 스토리의 객체를 복사하면 story가 소실된다.
 * - **in-place 변이 금지 (R-T1/T3)**: 변경된 스토리만 **새 객체**로 만든다 —
 *   텍스트 파생 캐시가 소스 참조 단위(WeakMap)로 캐시되므로 주입 배열의
 *   in-place 변이는 stale 캐시를 만든다.
 * - **id 규칙**: 연산으로 파생된 스토리는 id가 없거나 `auto-thread-` 접두사면
 *   **새 수동 id(`story-{uuid}`)로 교체**한다. 근거: (a) id 없는 스토리는
 *   재정렬 시 `threadKeyOf`/`originOf` 매칭이 깨져 writeback이 소실되고,
 *   (b) `auto-thread-*` id는 "수정되지 않은 자동 체인" 전용으로 예약되어야
 *   자동 분할(`_ensureAutoThreads`)의 재수집이 사용자 편집을 되돌리지 않는다.
 * - **1-프레임 스토리 유지**: 해제/분할 결과 체인이 1프레임이 되어도 스토리를
 *   삭제하지 않는다(`StoryEngine.validate`는 ≥1 유효). 잔여 프레임이 자동
 *   분할에 재클레임되어 사용자의 해제를 되돌리는 것을 막는 **클레임 보호**이며,
 *   InDesign의 "단일 프레임 스토리"와 동일한 의미론이다. 0프레임이 된 경우에만
 *   스토리를 제거한다.
 * - **텍스트 소실 금지**: link/unlink/split 어느 경로도 텍스트를 삭제하지
 *   않는다. 해제된 프레임은 빈 프레임으로 방출되고(문서 setter가 엔진 PE를
 *   초기화), 상류 스토리는 전체 텍스트를 유지한다(용량 감소 시 tail 오버셋).
 *
 * @file src/engine/thread-edit.ts
 */

import type { StoryData } from "@/types";
import type { ThreadRejectReason } from "@/types";
import type { TextInlineData } from "@/types";
import { genUUID } from "@/utils/gen-uuid";

/** 자동 체인 분할이 생성하는 스토리 id 접두사 — 수동 편집 대상에서 제외·교체된다. */
export const AUTO_THREAD_ID_PREFIX = 'auto-thread-';

/** 수동 스레드 편집이 생성하는 스토리 id 접두사. */
export const MANUAL_THREAD_ID_PREFIX = 'story-';

/** 스레드 삽입 위치 — 소스 프레임 기준. */
export type ThreadEditPosition = 'after' | 'before';

/** 체인 분할 경계 — 대상 프레임 기준. */
export type ThreadSplitAt = 'before' | 'after';

/**
 * 연산 성공 결과.
 *
 * `stories`는 소비자가 그대로 커밋할 새 배열이며, `storyId`/`textFrameIds`는
 * 이벤트 페이로드와 UI 갱신에 사용하는 주(主) 스토리 정보다
 * (link/unlink: 결과 스토리, split: **하류** 신규 스토리).
 */
export type ThreadEditSuccess = {
  ok: true;
  /** 커밋할 새 스토리 배열 (무변경 스토리는 동일 참조). */
  stories: StoryData[];
  /** 주 스토리 id. */
  storyId: string;
  /** 주 스토리의 변경 후 `textFrameIds`. */
  textFrameIds: string[];
};

/** 연산 실패 결과. */
export type ThreadEditFailure = { ok: false; reason: ThreadRejectReason };

/** 스레드 편집 연산 결과. */
export type ThreadEditResult = ThreadEditSuccess | ThreadEditFailure;

/**
 * 스토리 내 프레임 위치.
 */
export type StoryFrameSlot = {
  /** `stories` 배열 인덱스 */
  storyIndex: number;
  /** 해당 스토리 `textFrameIds` 배열 인덱스 */
  frameIndex: number;
};

/**
 * 스토리 id가 자동 체인 접두사인지 판정한다.
 *
 * @param id - 검사할 스토리 id (undefined 허용)
 * @returns 자동 체인 id면 true
 * @throws 없음
 */
export function isAutoThreadId(id: string | undefined): boolean {
  return typeof id === 'string' && id.startsWith(AUTO_THREAD_ID_PREFIX);
}

/**
 * 새 수동 스토리 id를 생성한다.
 *
 * @returns `story-{uuid}` 형식의 고유 id
 * @throws 없음
 */
export function createManualThreadId(): string {
  return `${MANUAL_THREAD_ID_PREFIX}${genUUID()}`;
}

/**
 * 프레임 문단 id가 속한 스토리/프레임 위치를 찾는다 (first occurrence).
 *
 * @param stories - 검색 대상 스토리 배열
 * @param textFrameId - 찾을 프레임 문단 id (`TextFrameData.id`)
 * @returns 위치. 미발견이면 null.
 * @throws 없음
 *
 * @example
 * ```ts
 * const slot = findStoryFrameSlot(stories, 'para-b');
 * // → { storyIndex: 0, frameIndex: 1 } | null
 * ```
 */
export function findStoryFrameSlot(
  stories: readonly StoryData[],
  textFrameId: string,
): StoryFrameSlot | null {
  for (let storyIndex = 0; storyIndex < stories.length; storyIndex++) {
    const ids = stories[storyIndex]!.textFrameIds ?? [];
    const frameIndex = ids.indexOf(textFrameId);
    if (frameIndex >= 0) return { storyIndex, frameIndex };
  }
  return null;
}

/**
 * 모든 스토리의 프레임 id 합집합을 수집한다.
 *
 * @param stories - 수집 대상 스토리 배열
 * @returns 프레임 id 집합
 * @throws 없음
 */
export function collectStoryFrameIds(stories: readonly StoryData[]): Set<string> {
  const out = new Set<string>();
  for (const story of stories) {
    for (const id of story.textFrameIds ?? []) {
      if (id) out.add(id);
    }
  }
  return out;
}

/**
 * 수동 편집이 파생한 스토리에 안정적인 id를 부여한다.
 *
 * id가 없거나 `auto-thread-` 접두사면 새 수동 id로 교체하고, 그 외(호스트
 * 명시 id)는 그대로 유지한다 (id 규칙 — 모듈 계약 참조).
 *
 * @param story - 대상 스토리 (변이하지 않음)
 * @returns id가 보장된 스토리. 교체가 필요 없으면 동일 참조.
 * @throws 없음
 */
const normalizeStoryId = (story: StoryData): StoryData => {
  if (story.id !== undefined && !isAutoThreadId(story.id)) return story;
  return { ...story, id: createManualThreadId() };
};

/**
 * 스토리 `textFrameIds`에서 엔진이 해석할 수 없는 id(삭제된 프레임)를 제거한다.
 *
 * 연산 대상 스토리에 한해서만 호출한다 — 전역 정리는 비범위(엔진이 stale id를
 * 배치에서 조용히 제외하므로 정합성은 이미 보장된다).
 *
 * @param story - 대상 스토리 (변이하지 않음)
 * @param resolvableIds - 현재 엔진 트리에서 해석되는 프레임 문단 id 집합
 * @returns 정리된 스토리. 제거할 stale id가 없으면 동일 참조.
 * @throws 없음
 */
const pruneUnresolvableFrames = (
  story: StoryData,
  resolvableIds: ReadonlySet<string>,
): StoryData => {
  const ids = story.textFrameIds ?? [];
  let changed = false;
  const kept: string[] = [];
  for (const id of ids) {
    if (resolvableIds.has(id)) kept.push(id);
    else changed = true;
  }
  if (!changed) return story;
  return { ...story, textFrameIds: kept };
};

/**
 * 소스 스토리에 대상 프레임을 삽입한다 (link 연산).
 *
 * `position`은 **소스 프레임 기준** 위치다. out-port 드래그는 `'after'`,
 * in-port 드래그(prepend)는 `'before'`를 사용한다. 소스가 어떤 스토리에도
 * 없으면 `[source, target]` 신규 2프레임 스토리를 만든다.
 *
 * @param stories - 현재 유효 스토리 배열 (`engine.data.stories` — 명시 + materialize된 자동)
 * @param sourceFrameId - 삽입 기준 프레임 문단 id
 * @param targetFrameId - 삽입할 대상 프레임 문단 id
 * @param position - 소스 기준 삽입 위치
 * @param resolvableIds - 엔진이 해석 가능한 프레임 id 집합 (stale 정리용)
 * @param options - 부가 판정 입력
 * @param options.targetIsEmpty - 대상 프레임의 자체 콘텐츠가 비어 있는지 여부.
 *   false면 `'target-has-content'`로 거절한다 (텍스트 소실 금지 불변식).
 * @param options.sourceContent - 소스 프레임 엔진의 현재 `textContent`(story 전체
 *   텍스트 — 스레드 프레임은 전부 전체를 소유한다). `content`가 undefined인
 *   스토리(자동 체인)를 승격하거나 무소속 소스로 신규 스토리를 만들 때 이 값으로
 *   `content`를 materialize한다. 없으면(`before` prepend로 헤드가 빈 프레임으로
 *   바뀔 때) `_layoutOneThread`의 `thread.content ?? head.textContent` 폴백이
 *   빈 새 헤드를 읽어 **텍스트가 전량 소실**되므로, 소스가 해석 가능한 모든
 *   호출은 이 값을 반드시 전달해야 한다 (텍스트 소실 금지 불변식).
 * @returns 연산 결과. 성공 시 커밋용 새 배열과 주 스토리 정보를 담는다.
 * @throws 없음
 *
 * @example
 * ```ts
 * const stories = [{ id: 'auto-thread-a1', textFrameIds: ['p1', 'p2'] }];
 * const r = linkStoryFrames(stories, 'p2', 'p3', 'after', resolvable, { targetIsEmpty: true });
 * // r.ok === true, r.stories[0].id === 'story-...' (auto → 수동 id 교체)
 * // r.textFrameIds === ['p1', 'p2', 'p3']
 * ```
 */
export function linkStoryFrames(
  stories: readonly StoryData[],
  sourceFrameId: string,
  targetFrameId: string,
  position: ThreadEditPosition,
  resolvableIds: ReadonlySet<string>,
  options: { targetIsEmpty: boolean; sourceContent?: string | (string | TextInlineData)[] },
): ThreadEditResult {
  if (sourceFrameId === targetFrameId) return { ok: false, reason: 'self' };
  if (!resolvableIds.has(sourceFrameId) || !resolvableIds.has(targetFrameId)) {
    return { ok: false, reason: 'not-found' };
  }
  if (!options.targetIsEmpty) return { ok: false, reason: 'target-has-content' };

  const targetSlot = findStoryFrameSlot(stories, targetFrameId);
  const sourceSlot = findStoryFrameSlot(stories, sourceFrameId);

  if (targetSlot !== null) {
    // 대상이 같은 스토리 소속 — v1은 재정렬 미지원.
    if (sourceSlot !== null && sourceSlot.storyIndex === targetSlot.storyIndex) {
      return { ok: false, reason: 'same-story' };
    }
    // 대상이 2프레임 이상 스토리에 소속 — v1은 병합 미지원(중복 소유 방지).
    if ((stories[targetSlot.storyIndex]!.textFrameIds ?? []).length >= 2) {
      return { ok: false, reason: 'target-threaded' };
    }
    // 데이터 손상 방어: 동일 프레임이 다른 스토리에도 나열된 경우(first-claim-wins
    // 이전 데이터) 병합으로 오인하지 않는다.
    for (let i = 0; i < stories.length; i++) {
      if (i === targetSlot.storyIndex) continue;
      if ((stories[i]!.textFrameIds ?? []).includes(targetFrameId)) {
        return { ok: false, reason: 'target-threaded' };
      }
    }
  }

  const next: StoryData[] = [];
  let resultStory: StoryData | null = null;

  for (let i = 0; i < stories.length; i++) {
    const story = stories[i]!;
    if (targetSlot !== null && i === targetSlot.storyIndex) {
      // 대상의 1프레임 스토리는 용해한다 — 대상 프레임은 아래에서 새/소스
      // 스토리에 편입되고, 남은 프레임이 없으므로 스토리 자체가 사라진다.
      continue;
    }
    if (sourceSlot !== null && i === sourceSlot.storyIndex) {
      const pruned = pruneUnresolvableFrames(story, resolvableIds);
      const ids = (pruned.textFrameIds ?? []).filter(id => id !== targetFrameId);
      const sourceIndex = ids.indexOf(sourceFrameId);
      if (sourceIndex < 0) return { ok: false, reason: 'not-found' };
      const insertAt = position === 'after' ? sourceIndex + 1 : sourceIndex;
      const textFrameIds = [...ids.slice(0, insertAt), targetFrameId, ...ids.slice(insertAt)];
      // content가 undefined인 스토리(자동 체인)를 수동 편집으로 승격할 때
      // materialize한다 — prepend(before)로 헤드가 바뀌면 `head.textContent` 폴백이
      // 빈 새 헤드를 읽어 텍스트가 소실되므로(텍스트 소실 금지 불변식), 소스가
      // 보유한 story 전체 텍스트를 content로 확정한다. 기존 content가 있으면
      // 그대로 유지(무변경 스토리의 원본 identity 보존 계약과 일치).
      const content = pruned.content !== undefined ? pruned.content : options.sourceContent;
      resultStory = normalizeStoryId({ ...pruned, textFrameIds, content });
      next.push(resultStory);
      continue;
    }
    next.push(story);
  }

  if (resultStory === null) {
    // 무소속 소스 + 무소속 대상 → 신규 2프레임 스토리.
    // `position: 'before'`는 소스 앞에 대상을 삽입하므로 `[target, source]` 순서다
    // (기존 하드코딩 `[source, target]`은 before 의미를 무시해 역방향 연결이었다).
    // content는 소스 텍스트로 materialize해 before 연결 시 헤드(빈 대상) 폴백이
    // 텍스트를 소실시키지 않게 한다.
    const textFrameIds = position === 'before'
      ? [targetFrameId, sourceFrameId]
      : [sourceFrameId, targetFrameId];
    resultStory = {
      id: createManualThreadId(),
      content: options.sourceContent,
      textFrameIds,
    };
    next.push(resultStory);
  }

  return {
    ok: true,
    stories: next,
    storyId: resultStory.id!,
    textFrameIds: (resultStory.textFrameIds ?? []).slice(),
  };
}

/**
 * 스토리에서 대상 프레임을 제거한다 (unlink — 단일 프레임 excise).
 *
 * 제거된 프레임은 무소속·빈 상태로 방출된다(엔진 PE 초기화는 커밋 경로의
 * release 처리가 담당). 잔여 체인의 `content`는 불변 — 제거된 프레임이
 * 배치하던 텍스트는 잔여 체인으로 재류하며, 용량 감소로 tail 오버셋이
 * 발생할 수 있다(`isThreadTail` 게이트가 자동 처리).
 *
 * @param stories - 현재 유효 스토리 배열
 * @param targetFrameId - 제거할 프레임 문단 id
 * @param resolvableIds - 엔진이 해석 가능한 프레임 id 집합 (stale 정리용)
 * @returns 연산 결과. 결과 체인이 0프레임이면 스토리를 제거한다.
 * @throws 없음
 *
 * @example
 * ```ts
 * // [p1, p2, p3] 에서 p2 제거 → [p1, p3] 유지, p2는 무소속
 * const r = unlinkStoryFrame(stories, 'p2', resolvable);
 * ```
 */
export function unlinkStoryFrame(
  stories: readonly StoryData[],
  targetFrameId: string,
  resolvableIds: ReadonlySet<string>,
): ThreadEditResult {
  const slot = findStoryFrameSlot(stories, targetFrameId);
  if (slot === null || !resolvableIds.has(targetFrameId)) {
    return { ok: false, reason: 'not-found' };
  }

  const story = stories[slot.storyIndex]!;
  const pruned = pruneUnresolvableFrames(story, resolvableIds);
  const ids = pruned.textFrameIds ?? [];
  const textFrameIds = ids.filter(id => id !== targetFrameId);

  if (textFrameIds.length === 0) {
    // 마지막 프레임 해제 — 스토리는 소멸한다 (validate의 ≥1 규칙과 동일 결과).
    return {
      ok: true,
      stories: stories.filter((_, i) => i !== slot.storyIndex),
      storyId: pruned.id ?? (pruned.textFrameIds ?? []).join('\u0000'),
      textFrameIds: [],
    };
  }

  const nextStory = normalizeStoryId({ ...pruned, textFrameIds });
  const next = stories.slice();
  next[slot.storyIndex] = nextStory;
  return {
    ok: true,
    stories: next,
    storyId: nextStory.id!,
    textFrameIds: textFrameIds.slice(),
  };
}

/**
 * 스토리를 대상 프레임 경계에서 두 스토리로 분할한다 (split — "스레드 해제").
 *
 * - **상류**: `content` 불변(전체 텍스트 유지) — 새 tail에서 오버셋이 발생할 수
 *   있다 (InDesign "하류 텍스트가 상류 오버셋으로 보존" 패리티).
 * - **하류**: 신규 스토리, `content: ''` — 프레임은 빈 채로 체인 관계만 유지한다.
 *   `content: undefined`로 두면 step-1 폴백(`thread.content ?? head.textContent`)이
 *   head의 live 텍스트(분할 전 story 전체)를 되살리므로 **반드시 빈 문자열**이다.
 *
 * @param stories - 현재 유효 스토리 배열
 * @param targetFrameId - 분할 기준 프레임 문단 id
 * @param at - `'after'` = target까지 상류 / `'before'` = target부터 하류
 * @param resolvableIds - 엔진이 해석 가능한 프레임 id 집합 (stale 정리용)
 * @returns 연산 결과. `storyId`/`textFrameIds`는 **하류** 신규 스토리 정보다.
 *   경계가 무효(한쪽이 빈 체인)면 `'invalid'`.
 * @throws 없음
 *
 * @example
 * ```ts
 * // [p1, p2, p3] 에서 p2 'after' 분할 → 상류 [p1, p2](content 유지),
 * // 하류 [p3](content '') 신규 스토리
 * const r = splitStory(stories, 'p2', 'after', resolvable);
 * ```
 */
export function splitStory(
  stories: readonly StoryData[],
  targetFrameId: string,
  at: ThreadSplitAt,
  resolvableIds: ReadonlySet<string>,
): ThreadEditResult {
  const slot = findStoryFrameSlot(stories, targetFrameId);
  if (slot === null || !resolvableIds.has(targetFrameId)) {
    return { ok: false, reason: 'not-found' };
  }

  const story = stories[slot.storyIndex]!;
  const pruned = pruneUnresolvableFrames(story, resolvableIds);
  const ids = pruned.textFrameIds ?? [];
  const index = ids.indexOf(targetFrameId);
  if (index < 0) return { ok: false, reason: 'not-found' };

  const upstreamIds = at === 'after' ? ids.slice(0, index + 1) : ids.slice(0, index);
  const downstreamIds = at === 'after' ? ids.slice(index + 1) : ids.slice(index);
  if (upstreamIds.length === 0 || downstreamIds.length === 0) {
    return { ok: false, reason: 'invalid' };
  }

  const upstream = normalizeStoryId({ ...pruned, textFrameIds: upstreamIds });
  const downstream: StoryData = {
    id: createManualThreadId(),
    // 명시적 빈 콘텐츠 — head textContent 폴백으로 분할 전 텍스트가 되살아나는
    // 것을 차단한다 (모듈 계약: content 유일 예외).
    content: '',
    textFrameIds: downstreamIds,
  };

  const next = stories.slice();
  next[slot.storyIndex] = upstream;
  next.push(downstream);

  return {
    ok: true,
    stories: next,
    storyId: downstream.id!,
    textFrameIds: downstreamIds.slice(),
  };
}
