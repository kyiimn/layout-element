/**
 * 북 스타일 동기화 2-Phase 순수 플래너 (L2 DOM-free).
 *
 * 변경 이벤트 계획(`planDocumentSyncEvents`)과 실제 문서 적용(`synchronizeBookDocument`)이
 * 반드시 동일한 diff/conflict 계산 결과를 소비하도록 단일 파이프라인을 제공한다 (`RF-12`).
 *
 * @file src/engine/book-sync-planner.ts
 */

export type BookSyncPlanEventKind = "added" | "updated" | "unchanged" | "removed" | "conflict";

export type BookSyncPlanEvent = {
  category: string;
  key: string;
  kind: BookSyncPlanEventKind;
};

export type BookSyncPlanOutcome<T> = {
  next: T | undefined;
  events: BookSyncPlanEvent[];
};

export type BookSyncComputedPlan<TSlices extends Record<string, unknown>> = {
  /** 모든 카테고리의 평탄화된 변경 이벤트 목록 (계획·드리프트 보고용). */
  events: BookSyncPlanEvent[];
  /** 카테고리별 계산 결과 (실제 문서 적용용). */
  outcomes: { [K in keyof TSlices]: BookSyncPlanOutcome<TSlices[K]> };
};

/**
 * 카테고리별 플래너 결과를 단일 2-Phase 플랜 객체로 집계한다.
 *
 * `planDocumentSyncEvents`는 `plan.events`를, `synchronizeBookDocument`는
 * `plan.outcomes`와 `plan.events`를 함께 소비하므로 예측 이벤트 집합과
 * 실제 수행된 변경이 구조적으로 1:1 일치한다.
 *
 * @param outcomes - 카테고리별 `{ next, events }` 계산 결과
 * @param categoryOrder - 이벤트 직렬화 순서
 * @returns 집계된 `{ events, outcomes }` 플랜
 * @throws 없음
 */
export const assembleBookSyncPlan = <TSlices extends Record<string, unknown>>(
  outcomes: { [K in keyof TSlices]: BookSyncPlanOutcome<TSlices[K]> },
  categoryOrder: ReadonlyArray<keyof TSlices>,
): BookSyncComputedPlan<TSlices> => {
  const events: BookSyncPlanEvent[] = [];
  for (const category of categoryOrder) {
    const outcome = outcomes[category];
    if (!outcome) continue;
    for (const event of outcome.events) {
      events.push(event);
    }
  }
  return { events, outcomes };
};
