/**
 * 스레드 체인 재배치 오케스트레이션 공용 유틸 (C-1 통합).
 *
 * `LayoutDocumentElement`와 `LayoutPageElement`(독립 루트 폴백)가 각각 복사해
 * 유지하던 `_flushThreadRelayout`/`_syncThreadtextFramesToDom`의 본체 로직을
 * 단일 소스로 통합한다. 요소는 엔진 소스와 EditManager만 주입하고,
 * 재진입 차단·microtask 예약·affected 프레임 산출·writeback·DOM 동기화의
 * 의사결정은 이 유틸이 소유한다 (감사 C-1 — 양쪽 사본의 발산 원인 제거).
 *
 * 성능 계약 (감사 B-1):
 * - DOM 문단 조회는 1회 querySelectorAll + Map 구축으로 프레임당 선형 탐색을
 *   제거한다 (구 키 입력당 O(F×P) → O(P + F)).
 * - dirty 소진 assert는 DEV 빌드에서만 트리 순회를 수행한다 — 프로덕션 키
 *   입력 경로에서 전체 엔진 트리 순회를 제거한다.
 *
 * @file src/utils/thread-relayout-coordinator.ts
 */

import type { DocumentEngine } from "@/engine";
import { TextFrameEngine as PEClass } from "@/engine";
import type { LayoutTextFrameElement } from "@/components";
import { createLogger } from "@/utils/logger";

const logger = createLogger("ThreadRelayout");

/** flush 실행 컨텍스트 — 요소별로 달라지는 2개 소스만 주입한다. */
export type StoryRelayoutContext = {
  /** 스레드 소유 엔진 (document 엔진 또는 독립 루트의 위임 엔진) */
  engine: DocumentEngine | undefined;
  /** 포커스 문단 id getter (pinned 전달용). 없으면 undefined */
  focusedTextFrameId: string | undefined;
  /** 문서/페이지 요소 스코프의 전체 문단 순회 */
  queryTextFrames(): Iterable<LayoutTextFrameElement>;
};

/** flush 종료 시 영향 프레임 dirty 소진 검사를 수행할지 (기본 false). */
export const THREAD_RELAYOUT_ASSERT = (() => {
  try {
    const g = globalThis as Record<string, unknown>;
    return g.__LAYOUT_ELEMENT_DEBUG_THREAD_FLUSH__ === true;
  } catch {
    return false;
  }
})();

/**
 * 예약된 스레드 체인 재배치를 실행한다 (document/page 공용 본체).
 *
 * 1. story writeback + 체인 재배치 — `engine.relayoutThreads(sources, pinned)`
 * 2. 스레드 프레임 DOM model 동기화 (Map 조회 — O(P) 1회 구축)
 * 3. 실제 배치된 프레임 중 소스를 제외한 DOM 재렌더 (소스는 편집 파이프라인이
 *    이미 렌더). `laidOuttextFrameIds`가 없는 결과(전체 스킵 등)가 하나라도
 *    있으면 기존 동작(영향 프레임 전체)으로 폴백한다. `renderSources`가 true면
 *    소스도 재렌더한다 — 표시/숨김 토글처럼 호출자가 아직 새 배치로 렌더하지
 *    않은 경로 (docs/TEXT_ENGINE.md §28.7).
 *
 * @param ctx - 엔진·포커스 소스
 * @param sources - 편집이 발생한 프레임 id 집합
 * @param force - 변경 감지 스킵 우회 여부
 * @param renderSources - 소스 프레임도 DOM 재렌더할지 여부 (기본 false)
 */
export function flushThreadRelayout(
  ctx: StoryRelayoutContext,
  sources: Set<string>,
  force: boolean = false,
  renderSources: boolean = false,
): void {
  const engine = ctx.engine;
  const stories = engine?.data.stories;
  if (!engine || !stories || stories.length === 0) return;

  const affectedtextFrames = new Set<string>();
  for (const thread of stories) {
    const textFrameIds = thread.textFrameIds ?? [];
    if (!textFrameIds.some(id => sources.has(id))) continue;
    for (const id of textFrameIds) affectedtextFrames.add(id);
  }
  if (affectedtextFrames.size === 0) return;

  const focusedId = ctx.focusedTextFrameId;
  const pinned = focusedId !== undefined && focusedId !== ''
    ? new Set<string>([focusedId])
    : undefined;
  const results = engine.relayoutThreads(sources, pinned, force);
  syncThreadtextFramesToDom(ctx);

  const correctedtextFrames = new Set<string>();
  const preservedtextFrames = new Set<string>();
  let laidOut: Set<string> | null = new Set<string>();
  for (const result of results) {
    for (const id of result.correctedtextFrames ?? []) correctedtextFrames.add(id);
    for (const id of result.preservedtextFrameIds ?? []) preservedtextFrames.add(id);
    if (result.laidOuttextFrameIds === undefined) {
      laidOut = null;
    } else if (laidOut !== null) {
      for (const id of result.laidOuttextFrameIds) laidOut.add(id);
    }
  }
  // 하류 증분 (§3.4): 시프트 보존 프레임은 배치 출력이 불변이다 — contentFrom
  // bookkeeping만 갱신됐고 columnContents/drawList가 동일하므로 DOM 재렌더
  // (render + canvas repaint, flush 비용의 지배부)를 생략한다. laidOuttextFrameIds
  // 미제공 폴백(전체 재렌더)에서도 보존 증명은 그와 무관하게 유효하므로
  // 동일하게 제외한다. 소스(편집) 프레임은 편집 파이프라인이 이미 렌더했다.
  const renderSet: Iterable<string> = laidOut !== null
    ? [...laidOut].filter(id => !preservedtextFrames.has(id))
    : [...affectedtextFrames].filter(id => !preservedtextFrames.has(id));
  const domById = buildDomTextFrameMap(ctx);
  for (const textFrameId of renderSet) {
    if (!renderSources && sources.has(textFrameId) && !correctedtextFrames.has(textFrameId)) continue;
    const domPe = domById.get(textFrameId);
    if (domPe) {
      domPe.render();
    }
  }

  // 오버셋 상태 변화를 선택 프레임의 포트 아이콘에 반영한다 — 타이핑으로
  // overset 발생/해소 시 재선택 없이 out-port `+`가 즉시 갱신되도록 한다.
  for (const textFrameId of affectedtextFrames) {
    const domPe = domById.get(textFrameId);
    const frame = domPe?.parentElement;
    if (frame && frame.localName === 'x-layout-frame') {
      (frame as unknown as { refreshThreadPorts?: () => void }).refreshThreadPorts?.();
    }
  }

  // dirty 소진 assert — debug 게이트 (B-1b: 프로덕션 키 입력 경로의 트리
  // 순회 제거). 온 상태에서만 findEnginesByIds(전체 트리 순회)를 수행한다.
  if (THREAD_RELAYOUT_ASSERT) {
    const pendingLookup = engine.findEnginesByIds(affectedtextFrames);
    for (const textFrameId of affectedtextFrames) {
      const pe = pendingLookup.get(textFrameId);
      if (pe instanceof PEClass && pe.hasPendingChanges) {
        logger.error(
          `thread relayout incomplete: frame ${textFrameId} still has pending changes after flush`,
        );
      }
    }
  }
}

/**
 * 스레딩 프레임 DOM model을 엔진 트리 PE(스레드 배치 완료 상태)로 동기화한다
 * (document/page 공용 본체).
 *
 * @param ctx - 스레드 소유 엔진이 있는 컨텍스트
 */
export function syncThreadtextFramesToDom(ctx: StoryRelayoutContext): void {
  const engine = ctx.engine;
  const stories = engine?.data.stories;
  if (!engine || !stories || stories.length === 0) return;

  const textFrameIds = new Set<string>();
  for (const thread of stories) {
    for (const textFrameId of thread.textFrameIds ?? []) {
      if (textFrameId) textFrameIds.add(textFrameId);
    }
  }
  const engineLookup = engine.findEnginesByIds(textFrameIds);

  const domById = buildDomTextFrameMap(ctx);
  const synced = new Set<string>();
  for (const thread of stories) {
    for (const textFrameId of thread.textFrameIds ?? []) {
      if (synced.has(textFrameId)) continue;
      synced.add(textFrameId);
      const enginePe = engineLookup.get(textFrameId);
      if (!(enginePe instanceof PEClass) || !enginePe.isThreadtextFrame) continue;
      const domPe = domById.get(textFrameId);
      if (domPe) {
        domPe.syncThreadEngine(enginePe);
      }
    }
  }
}

/**
 * 스레드 프레임 중 엔진 트리 PE가 아직 스레드 배치가 적용되지 않은 것이 있는지
 * (document/page 공용 본체).
 *
 * 프레임 전체를 `findEnginesByIds` 일괄 조회로 검사한다 — 프레임당
 * `findEngineById`(전체 엔진 트리 탐색)를 반복하면 검사 자체가 O(트리×F)가
 * 되므로(감사 결함 1 수정 방향 b), 트리 순회 1회로 줄인다.
 *
 * @param ctx - 스레드 소유 엔진이 있는 컨텍스트
 * @returns 미적용 스레드 프레임이 있으면 true
 */
export function hasUnsyncedThreadtextFrames(ctx: StoryRelayoutContext): boolean {
  const engine = ctx.engine;
  const stories = engine?.data.stories;
  if (!engine || !stories || stories.length === 0) return false;
  const textFrameIds = new Set<string>();
  for (const thread of stories) {
    for (const textFrameId of thread.textFrameIds ?? []) {
      if (textFrameId) textFrameIds.add(textFrameId);
    }
  }
  if (textFrameIds.size === 0) return false;
  const engineLookup = engine.findEnginesByIds(textFrameIds);
  for (const textFrameId of textFrameIds) {
    const enginePe = engineLookup.get(textFrameId);
    if (enginePe instanceof PEClass && !enginePe.isThreadtextFrame) {
      return true;
    }
  }
  return false;
}

/**
 * 컨텍스트 스코프의 문단 요소를 id → 요소 Map으로 구축한다 (B-1a).
 * querySelectorAll 1회 + O(P) 구축 — 프레임당 Array.find O(P)를 O(1) 조회로
 * 교체한다.
 *
 * @param ctx - 문단 스코프 (document 또는 page 요소)
 * @returns id → 문단 요소 맵
 */
const buildDomTextFrameMap = (ctx: StoryRelayoutContext): Map<string, LayoutTextFrameElement> => {
  const map = new Map<string, LayoutTextFrameElement>();
  for (const p of ctx.queryTextFrames()) {
    if (p.id) map.set(p.id, p);
  }
  return map;
};