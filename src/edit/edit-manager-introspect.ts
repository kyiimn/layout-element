/**
 * EditManager 순수 로직 서브모듈 — 스레드 프레임 커버리지·최상위 레이아웃 필터.
 *
 * `edit-manager.ts`의 `_threadtextFrameCoverage`/`_filterTopLevelLayouts` 본문을
 * 이동한 파일이다. 요소 상태는 인자 주입으로 치환되며, first-claim-wins
 * 소속 판정(RULES §1.10)과 이벤트 페이로드 계약(EDITING_EVENTS.md)은
 * 1바이트도 변경하지 않는다.
 *
 * 이동 금지 대상(클래스 유지):
 * - `placeGunActive` getter — 공개 API (계획서 명시)
 * - `_dispatchPlaceGunChange` — 이벤트 디스패치 (계획서 명시)
 * - `placeGunItems`/`placeGunPaused` getter — 공개 API
 *
 * 소비처:
 * - `edit-manager.ts` — private 메서드 위임 (호출부 시그니처 불변)
 *   - `_threadtextFrameCoverage()` → `threadtextFrameCoverage()`
 *   - `_filterTopLevelLayouts()` → `filterTopLevelLayouts()`
 * - `transferCursorToOwningThreadtextFrame` → `_threadtextFrameCoverage` 위임 유지
 *
 * @file src/edit/edit-manager-introspect.ts
 */

import { TextFrameEngine } from "@/engine";
import type { DocumentEngine } from "@/engine";
import type { StoryData } from "@/types";
import { LayoutFrameElement } from "@/components/layout/frame.element";
import type { LayoutTableCellElement } from "@/components/layout/td.element";

/**
 * 레이아웃 선택 대상 요소 공용체 (edit-manager와 동일 정의).
 * frame/td 요소를 수용한다.
 */
export type LayoutElement = LayoutFrameElement | LayoutTableCellElement;

/**
 * 프레임 문단 엔진의 story 절대 오프셋 커버리지를 계산한다 (저수준 단일 소스).
 *
 * 커버리지 공식(contentFrom ~ overflowContentFrom/totalChars)의 단일 소스다 —
 * `threadtextFrameCoverage`(id 기반)와 `thread-selection.ts`의 엔진-보유 경로가
 * 모두 이 함수로 위임한다. 엔진을 이미 손에 든 호출처는 id 역직렬화
 * (querySelector + findEngineById) 없이 이 오버로드를 직접 소비한다.
 *
 * @param pe - 프레임 문단 엔진
 * @returns 커버리지 `{ start, end }`. 비스레드/빈 구간이면 null.
 * @throws 없음
 */
export function threadtextFrameCoverageFromEngine(
  pe: TextFrameEngine,
): { start: number; end: number } | null {
  if (!pe.isThreadtextFrame) return null;
  const start = pe.contentFrom;
  // tail(overflow)가 있으면 tail이 visible 끝이다. 소진(tail -1)이면
  // 남은 story 전체를 배치했으므로 story 끝이 visible 끝이다.
  // (visibleChars는 strip 공백을 제외한 수라 end 산정에 부적합하다)
  const end = pe.overflowContentFrom >= 0 ? pe.overflowContentFrom : pe.totalChars;
  return end > start ? { start, end } : null;
}

/**
 * 스레드 프레임의 story 절대 오프셋 커버리지를 계산한다.
 *
 * `contentFrom`부터 visible 끝까지가 프레임이 표시하는 story 구간이다.
 * tail이 있으면 tail까지, 없으면(소진) story 끝까지가 visible 연속 구간이다.
 * 공식은 `threadtextFrameCoverageFromEngine`의 단일 소스로 위임한다.
 *
 * @param engine - 스레드 엔진 (DocumentEngine — findEngineById 소유)
 * @param textFrameId - 프레임 문단 id
 * @returns 커버리지 `{ start, end }`. 비스레드/미연결/빈 구간이면 null.
 * @throws 없음
 */
export function threadtextFrameCoverage(
  engine: DocumentEngine | undefined,
  textFrameId: string,
): { start: number; end: number } | null {
  if (!engine) return null;
  const pe = engine.findEngineById(textFrameId);
  if (!(pe instanceof TextFrameEngine)) return null;
  return threadtextFrameCoverageFromEngine(pe);
}

/**
 * 스레드 빈 후속 프레임 포커스 리다이렉트 해석 결과.
 */
export type ThreadFocusTarget = {
  targetTextFrameId: string;
  cursorOffset: number;
};

/**
 * 지정한 텍스트 프레임 ID가 소속된 스레드(StoryData)를 조회한다.
 *
 * @param engine - 문서/스토리 엔진
 * @param textFrameId - 조회할 텍스트 프레임 ID
 * @returns 소속 StoryData 또는 null
 */
export const findStoryByTextFrameId = (
  engine: DocumentEngine | undefined,
  textFrameId: string,
): StoryData | null => {
  if (!engine || !textFrameId) return null;
  const stories = engine.data.stories ?? [];
  return stories.find((t) => (t.textFrameIds ?? []).includes(textFrameId)) ?? null;
};

/**
 * 스레드에 속한 빈 후속 프레임으로 포커스가 진입할 때 실제 커서가 놓여야 할
 * 대상 프레임과 story 절대 커서 오프셋을 계산한다.
 *
 * - 비스레드 프레임이거나, 대상 프레임에 표시 중인 텍스트가 있으면(`coverage !== null`)
 *   리다이렉트가 불필요하므로 `null`을 반환한다.
 * - 대상 프레임이 비어 있으면(`coverage === null`) 체인 내 앞선 프레임 중
 *   가장 마지막으로 텍스트를 표시 중인 프레임의 끝(`cov.end`)을 반환한다.
 * - 체인 전체가 비어 있으면 스레드 head(첫 프레임)와 `cursorOffset: 0`을 반환한다.
 *
 * @param engine - 문서/스토리 엔진
 * @param textFrameId - 포커스 진입이 요청된 텍스트 프레임 ID
 * @param isFrameFocusable - 포커스 가능 여부 판별 콜백 (생략 시 모든 프레임 허용)
 * @returns 리다이렉트 대상 정보. 리다이렉트가 불필요하면 `null`.
 * @throws 없음
 */
export const resolveThreadFocusTarget = (
  engine: DocumentEngine | undefined,
  textFrameId: string,
  isFrameFocusable?: (textFrameId: string) => boolean,
): ThreadFocusTarget | null => {
  const owner = findStoryByTextFrameId(engine, textFrameId);
  if (!owner || !engine) return null;

  const textFrameIds = owner.textFrameIds ?? [];
  const targetIdx = textFrameIds.indexOf(textFrameId);
  if (targetIdx < 0) return null;

  // 대상 프레임에 이미 표시 중인 텍스트가 있으면 리다이렉트 불필요
  const ownCov = threadtextFrameCoverage(engine, textFrameId);
  if (ownCov !== null) return null;

  // 앞선 프레임 중 텍스트를 표시 중인 마지막 포커스 가능 프레임의 끝으로 이동
  for (let i = targetIdx - 1; i >= 0; i--) {
    const prevId = textFrameIds[i];
    const prevCov = threadtextFrameCoverage(engine, prevId);
    if (prevCov !== null) {
      if (isFrameFocusable && !isFrameFocusable(prevId)) {
        continue;
      }
      return {
        targetTextFrameId: prevId,
        cursorOffset: prevCov.end,
      };
    }
  }

  // 스레드 전체가 비어 있거나 앞선 비어있지 않은 프레임이 모두 포커스 불가인 경우
  // 체인 앞에서부터 첫 번째 포커스 가능한 프레임(통상 head)의 시작(0)으로 이동
  for (let i = 0; i <= targetIdx; i++) {
    const candidateId = textFrameIds[i];
    if (!candidateId) continue;
    if (!isFrameFocusable || isFrameFocusable(candidateId)) {
      return {
        targetTextFrameId: candidateId,
        cursorOffset: 0,
      };
    }
  }
  return null;
};

/**
 * 주어진 레이아웃 요소 목록에서 중첩 관계의 하위 요소를 제거하고
 * 최상위 요소만 필터링한다.
 *
 * @param elements - 필터링할 레이아웃 요소 목록
 * @returns 중첩 하위 요소가 제거된 LayoutFrameElement 배열.
 * @throws 없음
 */
export function filterTopLevelLayouts(elements: LayoutElement[]): LayoutFrameElement[] {
  const frames = elements.filter(
    (el): el is LayoutFrameElement => el instanceof LayoutFrameElement
  );
  if (frames.length <= 1) return frames;

  const result: LayoutFrameElement[] = [];
  for (const frame of frames) {
    if (result.some(existing => existing.contains(frame))) continue;

    for (let i = result.length - 1; i >= 0; i--) {
      if (frame.contains(result[i])) {
        result.splice(i, 1);
      }
    }

    result.push(frame);
  }
  return result;
}