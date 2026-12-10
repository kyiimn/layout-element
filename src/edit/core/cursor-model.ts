import type { SelectionRange } from "@/types/edit/selection.type";

/**
 * 커서가 라인 경계 offset 위에 있을 때 어느 쪽 라인 소속인지.
 *
 * 라인 끝과 다음 라인 시작이 같은 source offset을 공유하는 좌표계 함정에서
 * 소속을 결정한다 — `bias: 'end'`는 이전 라인 끝(phantom end placement,
 * atEndOfChar=true)으로 그려지고, `bias: 'start'`는 다음 라인 시작
 * (다음 첫 글자 왼쪽)으로 그려진다. 경계가 아닌 offset에서는 bias가
 * 렌더에 영향을 주지 않는다 (일반 placement가 채움).
 *
 * 기존 cross-state 플래그 머신(e13532a에서 삭제)을 대체한 규칙이며,
 * 현행 단일 소스다:
 * End 주차(라인 끝 소속) → 'end';
 * 라인 시작 주차 / Home 주차 / 타이핑·편집 후 → 'start'.
 */
export type CursorBias = 'start' | 'end';

/**
 * 커서/선택의 내부 상태.
 *
 * `offset`은 story 절대 plain 오프셋 (스레드 프레임 포함 — mapper 통일 계약),
 * `bias`는 offset이 라인 경계에 있을 때 어느 쪽 소속인지를 위치 값 자체에
 * 담는다. 외부 경계(textarea setSelectionRange, SelectionRange/CursorPosition,
 * cursorMove payload, caretHint)에는 bias가 노출되지 않는다 — 이들에 bias를
 * 흘려보내면 React 레이어와 호스트 API가 깨진다.
 */
export interface CursorModel {
  offset: number;
  bias: CursorBias;
  selection: SelectionRange | null;
}
