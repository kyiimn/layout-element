import {
  beginComposition as beginCompositionState,
  cancelComposition as cancelCompositionState,
  endComposition as endCompositionState,
  updateComposition as updateCompositionState,
  type CompositionState,
} from "./ime-composition";

/** 보류 큐에 담기는 조명 작업을 소유한다 — 어댑터가 DOM 쓰기를 클로저로 감싸 넣는다. */
export type TextInputTask = () => void;

/** 조합 중이면 `"deferred"`, 아니면 즉시 실행 후 `"ran"`. */
export type TextInputRun = "ran" | "deferred";

/** flush 사유 — 어댑터가 보류 큐를 비우는 표면 계약(자동 flush는 없다). */
export type TextInputFlushReason =
  | "composition-end"
  | "composition-cancel"
  | "blur"
  | "visibility"
  | "manual";

/**
 * 조합 중 커서 주차 대상 키 — 본문·각주 공통 정책(본문 `_onKeydown` 조합 분기와
 * 동일 목록). 조합 중 이 키들은 네이티브 조합을 해체하지 않도록 preventDefault로
 * 흡수하고 textarea selection을 조합 시작 오프셋에 주차한다.
 */
export const COMPOSITION_CURSOR_KEYS: readonly string[] = [
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
];

/**
 * 본문·각주 두 표면이 공유하는 입력 세션 — IME 조합 상태 + textarea 소유권/타이밍
 * 정책 + 보류 큐를 단일 소스로 소유한다.
 *
 * 소유권 규칙(§4.3):
 * - 조합 중(`isComposing === true`)에는 네이티브 IME가 textarea의 value/selection을
 *   소유한다 — `syncTextarea`/`moveHost`는 최신 작업으로 교체해 보류한다.
 * - 조합 종료/취소 직후에는 어댑터가 엔진·모델을 확정한 뒤 `flush`로 보류분을
 *   실행한다 — `flush`는 보류 host 작업 → 보류 textarea sync 순서로 1회씩 실행한다.
 * - 외부 사용자 주입(undo·`data` setter)은 `canApplyExternalContent`가 어댑터
 *   계약(조합 중 거부/보류)을 표현한다.
 * 이 세션은 DOM 요소·기하 단위·표면 고유 타입을 모른다 — 콜백만 받는다.
 */
export type TextInputSession = {
  /** 조합 중인가. */
  readonly isComposing: boolean;
  /** 조합 시작 논리 오프셋 — 어댑터가 커서·차분 계산에 소비한다. */
  readonly compositionStartOffset: number;
  /** 현재 조합 데이터. */
  readonly compositionData: string;
  /** 조합 중이 아닐 때만 true — 외부 value/selection 쓰기 허용. */
  readonly canWriteTextarea: boolean;
  /** 조합 중이 아닐 때만 true — 사용자 주입 허용(본문 `applyExternalContent` 계약). */
  readonly canApplyExternalContent: boolean;

  /**
   * 조합을 시작한다. 보류 큐가 남아 있으면(이전 조합의 flush 누락) 먼저 비운다.
   *
   * @param startOffset - 조합이 시작될 논리 오프셋
   * @throws 없음
   */
  beginComposition(startOffset: number): void;

  /**
   * 조합 데이터를 갱신한다.
   *
   * @param data - compositionupdate가 전달한 조합 문자열
   * @throws 없음
   */
  updateComposition(data: string): void;

  /**
   * 조합 확정 상태만 해제한다 — flush는 어댑터가 엔진/모델 확정 후 명시 호출한다.
   * (본문 compositionend는 커밋 diff가 textarea 읽기보다 먼저다 — §18.6.)
   *
   * @throws 없음
   */
  endComposition(): void;

  /**
   * 조합 취소 상태만 해제한다 — flush는 어댑터가 원상 복원 후 명시 호출한다.
   *
   * @throws 없음
   */
  cancelComposition(): void;

  /**
   * textarea 재동기 요청 — 조합 중이면 최신 작업으로 교체해 보류, 아니면 즉시 실행.
   *
   * @param task - textarea value/selection 기록 작업
   * @returns 보류되었는지 여부
   */
  syncTextarea(task: TextInputTask): TextInputRun;

  /**
   * 재호스트(커밋 DOM 이관) 요청 — 조합 중이면 최신 작업으로 교체해 보류, 아니면 즉시 실행.
   *
   * @param task - host 이관 작업
   * @returns 보류되었는지 여부
   */
  moveHost(task: TextInputTask): TextInputRun;

  /**
   * 보류 작업을 실행한다 — host 이동 → textarea sync 순서 고정. 실행 전 큐를
   * 비우므로 재진입 flush는 이중 실행하지 않는다.
   *
   * @param reason - flush 사유(계약 기록용 — 세션 동작은 사유와 무관)
   * @throws 없음 — 보류 작업이 던진 오류는 상위로 전파된다
   */
  flush(reason: TextInputFlushReason): void;
};

/**
 * 공유 입력 세션을 만든다. 컨트롤러당 1개 인스턴스 소유가 계약이다.
 *
 * @returns 새 `TextInputSession`
 * @throws 없음
 */
export const createTextInputSession = (): TextInputSession => {
  let state: CompositionState = { composing: false, startOffset: 0, data: "" };
  let pendingHost: TextInputTask | null = null;
  let pendingSync: TextInputTask | null = null;

  const runLatestTask = (slot: "host" | "sync", task: TextInputTask): TextInputRun => {
    if (state.composing) {
      if (slot === "host") pendingHost = task;
      else pendingSync = task;
      return "deferred";
    }
    task();
    return "ran";
  };

  const session: TextInputSession = {
    get isComposing(): boolean {
      return state.composing;
    },
    get compositionStartOffset(): number {
      return state.startOffset;
    },
    get compositionData(): string {
      return state.data;
    },
    get canWriteTextarea(): boolean {
      return !state.composing;
    },
    get canApplyExternalContent(): boolean {
      return !state.composing;
    },
    beginComposition(startOffset: number): void {
      if (pendingHost !== null || pendingSync !== null) session.flush("manual");
      state = beginCompositionState(startOffset);
    },
    updateComposition(data: string): void {
      state = updateCompositionState(state, data);
    },
    endComposition(): void {
      state = endCompositionState(state);
    },
    cancelComposition(): void {
      state = cancelCompositionState(state);
    },
    syncTextarea: (task: TextInputTask): TextInputRun => runLatestTask("sync", task),
    moveHost: (task: TextInputTask): TextInputRun => runLatestTask("host", task),
    flush(_reason: TextInputFlushReason): void {
      // 실행 전 큐 비우기 — 보류 작업 내 재진입 flush가 남은 작업을 재실행하지 않는다.
      const host = pendingHost;
      const sync = pendingSync;
      pendingHost = null;
      pendingSync = null;
      host?.();
      sync?.();
    },
  };
  return session;
};
