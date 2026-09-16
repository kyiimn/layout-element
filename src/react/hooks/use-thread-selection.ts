import { useCallback, useEffect, useState } from 'react';
import type { EditManager } from '@/edit/edit-manager';
import type { ThreadSelectionState } from '@/types/edit';

/**
 * `useThreadSelection`의 반환 계약.
 */
export interface UseThreadSelectionReturn {
  /** 스레드 교차 선택 상태 (story 절대 평문 오프셋 파생 뷰). 선택 없음이면 null. */
  threadSelection: ThreadSelectionState | null;
  /**
   * 스레드 교차 선택을 설정한다.
   *
   * @param threadId - 대상 스레드 id
   * @param anchor - 선택 시작 (story 절대 평문 오프셋, 방향 보존)
   * @param focus - 선택 끝 (story 절대 평문 오프셋, 방향 보존)
   * @returns 설정 성공 여부 (스레드 미발견이면 false)
   */
  setThreadSelection: (threadId: string, anchor: number, focus: number) => boolean;
  /** 스레드 교차 선택을 해제한다 (전 프레임 mask 제거 + 컨트롤러 selection 해제). */
  clearThreadSelection: () => void;
}

/**
 * 스레드 교차 텍스트 선택 상태를 구독·제어하는 React 훅.
 *
 * `EditManager.threadSelection` 파생 뷰를 구독한다 — 단일 소스는 포커스
 * 컨트롤러의 `SelectionRange`(story 절대 오프셋)이며, 포커스 교체·편집
 * (체인 재배치)·선택 종료 이벤트에 로컬 상태가 재동기된다. `manager`가
 * null이면 빈 상태를 반환한다 (호스트가 아직 EditManager를 준비하지 않은
 * 마운트 시퀀스 안전).
 *
 * @param manager - 구독할 EditManager. null이면 no-op 상태.
 * @returns `{ threadSelection, setThreadSelection, clearThreadSelection }`
 * @throws 없음
 * @example
 * ```tsx
 * function ThreadSelectionToolbar({ manager }: { manager: EditManager | null }) {
 *   const { threadSelection, clearThreadSelection } = useThreadSelection(manager);
 *   if (!threadSelection) return <span>선택 없음</span>;
 *   return <button onClick={clearThreadSelection}>
 *     {threadSelection.threadId}: {threadSelection.focus - threadSelection.anchor}자 해제
 *   </button>;
 * }
 * ```
 */
export function useThreadSelection(manager: EditManager | null): UseThreadSelectionReturn {
  const [threadSelection, setThreadSelectionState] = useState<ThreadSelectionState | null>(
    manager ? manager.threadSelection : null,
  );

  useEffect(() => {
    if (!manager) {
      setThreadSelectionState(null);
      return;
    }
    setThreadSelectionState(manager.threadSelection);
    // 파생 뷰 갱신 트리거: 포커스 교체(focusChange), 편집 → 체인 재배치 완료
    // (textChange — writeback flush 이후 이벤트), 드래그 시작/종료
    // (selectionStart/End — 드래그 중에는 이벤트를 발생시키지 않는 v1 계약).
    const types: EditManagerEventTypeAlias[] = ['focusChange', 'textChange', 'selectionStart', 'selectionEnd'];
    const listener = (): void => {
      setThreadSelectionState(manager.threadSelection);
    };
    for (const type of types) {
      manager.addEventListener(type, listener);
    }
    return () => {
      for (const type of types) {
        manager.removeEventListener(type, listener);
      }
    };
  }, [manager]);

  const setThreadSelection = useCallback(
    (threadId: string, anchor: number, focus: number): boolean => {
      if (!manager) return false;
      const ok = manager.setThreadSelection(threadId, anchor, focus);
      setThreadSelectionState(manager.threadSelection);
      return ok;
    },
    [manager],
  );

  const clearThreadSelection = useCallback((): void => {
    if (!manager) return;
    manager.clearThreadSelection();
    setThreadSelectionState(manager.threadSelection);
  }, [manager]);

  return { threadSelection, setThreadSelection, clearThreadSelection };
}

type EditManagerEventTypeAlias = Parameters<EditManager['addEventListener']>[0];