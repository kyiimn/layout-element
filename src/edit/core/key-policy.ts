import { COMPOSITION_CURSOR_KEYS, type TextInputFlushReason, type TextInputSession } from "./text-input-session";

/**
 * 키 입력 판정이 소비하는 이벤트 최소 계약 — `KeyboardEvent`가 구조적으로 만족한다.
 *
 * 코어는 DOM 타입을 import하지 않는다(§3 엔진-DOM 경계) — 어댑터가 실제 이벤트를
 * 넘기고, 코어는 이 구조만 읽는다. 수식어 boolean은 옵션이다(미지정 = false).
 */
export type EditableKeyEvent = {
  /** `KeyboardEvent.key`. */
  readonly key: string;
  /** `KeyboardEvent.code` — 물리 키(서식 단축키 판정). */
  readonly code?: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly repeat?: boolean;
  /** 네이티브 조합 중 이벤트 여부(`InputEvent.isComposing`/`KeyboardEvent.isComposing`). */
  readonly isComposing?: boolean;
  /** 브라우저 기본 동작 차단. */
  preventDefault(): void;
  /** 상위(호스트)로의 전파 차단. */
  stopPropagation(): void;
};

/** 조합 중 keydown 판정 — 어댑터가 실행할 후속 동작을 담는다. */
export type CompositionKeyDecision = {
  /** 조합 판정을 소비했으면 true(라우터는 더 진행하지 않는다). */
  readonly consumed: boolean;
  /** Escape — 어댑터가 조합을 취소한다. */
  readonly cancel: boolean;
  /** 커서 키 — 어댑터가 textarea selection을 이 오프셋에 주차한다. */
  readonly parkOffset: number | null;
};

/** 조합 아님 — 판정 미소비(라우터가 나머지 키 처리를 계속한다). */
const NOT_COMPOSING: CompositionKeyDecision = {
  consumed: false,
  cancel: false,
  parkOffset: null,
};

/**
 * 조합 중 키 정책 — 본문 `_onKeydown` 조합 머리를 단일 소스로 승격한 함수.
 *
 * 판정(본문 소스와 동일 토큰):
 * - 조합 아님(`session.isComposing`·`event.isComposing` 모두 false) → 미소비.
 * - Escape → 소비 + 취소(어댑터가 `preventDefault` 후 조합 취소).
 * - `COMPOSITION_CURSOR_KEYS`(화살표·Home/End·PageUp/Down) → 소비 + 주차
 *   (`parkOffset = compositionStartOffset`).
 * - 그 외 모든 키 → 소비(삼킴) — 클립보드·서식·삭제·내비게이션으로 새어나가
 *   네이티브 조합을 해체하지 않는다(Enter 포함 — 네이티브 조합 확정에 맡긴다).
 *
 * @param session - 조합 상태를 소유한 공유 입력 세션
 * @param event - keydown 이벤트(구조적 최소 계약)
 * @returns 조합 판정 — `consumed`가 false면 라우터가 계속 처리한다
 * @throws 없음
 * @example
 * ```ts
 * const decision = consumeCompositionKey(session, event);
 * if (decision.consumed) {
 *   if (decision.cancel) cancelComposition();
 *   else if (decision.parkOffset !== null) parkSelection(decision.parkOffset);
 *   return;
 * }
 * ```
 */
export const consumeCompositionKey = (
  session: TextInputSession,
  event: EditableKeyEvent,
): CompositionKeyDecision => {
  if (!session.isComposing && event.isComposing !== true) return NOT_COMPOSING;
  if (event.key === "Escape") {
    return { consumed: true, cancel: true, parkOffset: null };
  }
  if (COMPOSITION_CURSOR_KEYS.includes(event.key)) {
    return {
      consumed: true,
      cancel: false,
      parkOffset: session.isComposing ? session.compositionStartOffset : null,
    };
  }
  return { consumed: true, cancel: false, parkOffset: null };
};

/** 조합 입력 판정이 소비하는 최소 이벤트 계약. */
export type CompositionInputEvent = {
  /** `InputEvent.isComposing` — 네이티브 조합 중 입력 여부. */
  readonly isComposing?: boolean;
};

/**
 * input 핸들러의 조합 가드 — 조합 중 입력 이벤트를 무시해야 하면 true.
 *
 * 본문 `_onInput`과 각주 `_handleInputWithEvent`가 같은 계약을 쓴다:
 * 세션 조합 상태 또는 이벤트의 `isComposing`이면 true(어댑터는 즉시 반환).
 * 조합 중 입력은 네이티브 IME와 `compositionupdate` 경로가 소유한다.
 *
 * @param session - 공유 입력 세션
 * @param event - input 이벤트(구조적 최소 계약)
 * @returns 무시해야 하면 true
 * @throws 없음
 * @example
 * ```ts
 * if (guardCompositionInput(this._textInput, event)) return;
 * ```
 */
export const guardCompositionInput = (
  session: TextInputSession,
  event: CompositionInputEvent,
): boolean => session.isComposing || event.isComposing === true;

/**
 * 조합 종료·커밋·통지 순서를 소유하는 수명 훅.
 *
 * 표면 고유 작업(본문 오프셋 보정·각주 `finalize`)은 훅이 수행하고, 코어는
 * **순서**(조합 종료 처리 → 커밋 → 중복 방어 통지 → 보류 flush)만 소유한다.
 */
export type CompositionFinalizeHooks = {
  /** 조합 중이었을 때만 호출 — 어댑터가 조합 종료 처리(본문 오프셋 보정·각주 finalize)를 수행한다. */
  onCompositionPending?: (compositionLength: number) => void;
  /** 보류 입력 확정 — 확정을 수행했으면 true. */
  onCommit?: () => boolean;
  /** 조합이 있었으나 `onCommit`이 확정을 수행하지 않은 경우의 `textChange` 통지(중복 발행 방어). */
  onNotifyTextChange?: () => void;
};

/**
 * 조합 종료 접착 공통 실행 — 조합 길이 캡처 → 조합 종료 처리 → 커밋 →
 * (미확정 조합이면) 통지 → 보류 큐 flush 순서를 고정한다.
 *
 * @param session - 공유 입력 세션
 * @param hooks - 표면 고유 조합 종료·커밋·통지 훅
 * @param reason - flush 사유
 * @returns 조합 중이었는지·조합 길이·커밋 수행 여부
 * @throws 없음 — 훅이 던진 오류는 상위로 전파된다
 */
const finalizeCompositionOnExit = (
  session: TextInputSession,
  hooks: CompositionFinalizeHooks,
  reason: TextInputFlushReason,
): { wasComposing: boolean; compositionLength: number; committed: boolean } => {
  const wasComposing = session.isComposing;
  const compositionLength = wasComposing ? session.compositionData.length : 0;
  if (wasComposing) hooks.onCompositionPending?.(compositionLength);
  const committed = hooks.onCommit?.() === true;
  if (!committed && wasComposing) hooks.onNotifyTextChange?.();
  session.flush(reason);
  return { wasComposing, compositionLength, committed };
};

/**
 * blur 조합 finalize 접착 — 본문 `_onBlur`·각주 `_handleBlur`의 공통 순서.
 *
 * @param session - 공유 입력 세션
 * @param hooks - 표면 고유 훅
 * @returns 조합 중이었는지·조합 길이·커밋 수행 여부
 * @throws 없음 — 훅 오류는 상위로 전파된다
 * @example
 * ```ts
 * finalizeOnBlur(this._textInput, {
 *   onCompositionPending: (len) => this._finalizeComposition(len),
 *   onCommit: () => this._commitScheduler.flush(),
 *   onNotifyTextChange: () => this._notifyTextChange(),
 * });
 * ```
 */
export const finalizeOnBlur = (
  session: TextInputSession,
  hooks: CompositionFinalizeHooks,
): { wasComposing: boolean; compositionLength: number; committed: boolean } =>
  finalizeCompositionOnExit(session, hooks, "blur");

/**
 * visibilitychange(hidden) 조합 finalize 접착 — 숨김 전환에서 조합·보류 입력을 정착한다.
 *
 * 호출 전 `document.hidden`/`visibilityState === "hidden"` 판정은 어댑터(DOM)가 소유한다.
 *
 * @param session - 공유 입력 세션
 * @param hooks - 표면 고유 훅
 * @returns 조합 중이었는지·조합 길이·커밋 수행 여부
 * @throws 없음 — 훅 오류는 상위로 전파된다
 * @example
 * ```ts
 * if (document.visibilityState !== "hidden") return;
 * finalizeOnVisibilityHidden(this._textInput, { onCompositionPending: ..., onCommit: ... });
 * ```
 */
export const finalizeOnVisibilityHidden = (
  session: TextInputSession,
  hooks: CompositionFinalizeHooks,
): { wasComposing: boolean; compositionLength: number; committed: boolean } =>
  finalizeCompositionOnExit(session, hooks, "visibility");
