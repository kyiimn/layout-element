/**
 * 스레드 교차 텍스트 선택 상태 (story 절대 평문 오프셋).
 *
 * 단일 소스는 포커스 컨트롤러의 `SelectionRange`이며, 이 타입은
 * EditManager가 소유하는 파생 뷰(스레드 id + anchor/focus 스냅샷)의
 * 계약이다. `anchor`는 사용자가 처음 누른 위치, `focus`는 드래그를
 * 놓은 위치다 — 방향 선택에서 `anchor > focus`가 될 수 있다
 * (`SelectionRange`와 동일 의미론).
 */
export type ThreadSelectionState = {
  /** 소속 스레드 id */
  threadId: string;
  /** 선택 시작 위치 (story 절대 평문 오프셋, 방향 보존) */
  anchor: number;
  /** 선택 끝 위치 (story 절대 평문 오프셋, 방향 보존) */
  focus: number;
};