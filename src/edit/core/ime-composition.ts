/** 조합 상태 — 본문·각주가 공유하는 조합 상태 기계의 상태 값(§18.6). */
export type CompositionState = {
  /** 조합 중인가. */
  composing: boolean;
  /** 조합 시작 논리 오프셋. */
  startOffset: number;
  /** 현재 조합 데이터. */
  data: string;
};

/**
 * 조합 시작 상태를 만든다 — `composing`을 켜고 빈 조합 데이터로 시작한다.
 *
 * @param startOffset - 조합 시작 논리 오프셋
 * @returns 조합 시작 상태
 * @throws 없음
 */
export const beginComposition = (startOffset: number): CompositionState => ({
  composing: true,
  startOffset,
  data: "",
});

/**
 * 조합 데이터를 갱신한다 — 시작 오프셋·조합 플래그를 보존한 채 데이터만 바꾼다.
 *
 * @param state - 갱신할 조합 상태
 * @param data - compositionupdate가 전달한 조합 문자열
 * @returns 데이터가 갱신된 상태
 * @throws 없음
 */
export const updateComposition = (state: CompositionState, data: string): CompositionState => ({
  ...state,
  data,
});

/**
 * 조합 확정 상태로 전환한다 — `composing`을 끄고 조합 데이터는 보존한다(확정 후
 * 커서·diff 계산이 조합 데이터를 소비한다).
 *
 * @param state - 종료할 조합 상태
 * @returns 확정 상태
 * @throws 없음
 */
export const endComposition = (state: CompositionState): CompositionState => ({
  ...state,
  composing: false,
});

/**
 * 조합 취소 상태로 전환한다 — `composing`을 끄고 조합 데이터를 비운다(시작
 * 스냅샷 복원 경로가 조합 데이터를 남기지 않도록 한다).
 *
 * @param state - 취소할 조합 상태
 * @returns 취소 상태
 * @throws 없음
 */
export const cancelComposition = (state: CompositionState): CompositionState => ({
  composing: false,
  startOffset: state.startOffset,
  data: "",
});
