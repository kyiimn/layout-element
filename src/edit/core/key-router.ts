import { consumeCompositionKey, type EditableKeyEvent } from "./key-policy";
import type { TextInputSession } from "./text-input-session";

/** 내비게이션 의미 키 — 표면은 이 판정만 받아 기하 이동을 수행한다(키 리터럴은 라우터 소유). */
export type EditableNavigationKey =
  | "left"
  | "right"
  | "up"
  | "down"
  | "home"
  | "end"
  | "pageUp"
  | "pageDown";

/** 클립보드 의미 동작 — 표면은 이 판정만 받아 선택·복사·잘라내기를 수행한다. */
export type EditableClipboardAction = "selectAll" | "copy" | "cut";

/** 삭제 의미 키 — 표면은 이 판정만 받아 방향별 삭제를 수행한다. */
export type EditableDeleteKey = "backspace" | "delete";

/**
 * 편집 표면 keydown 라우팅 계약 — 판정·순서는 라우터가, 실행은 표면 훅이 소유한다.
 *
 * 표면별 keydown 스위치를 두지 않는다(계획 §14 G-K2): 본문·각주가 같은 라우터를
 * 소비하고, 표면 고유 기록(Enter 개행·삭제 엔진 기록·클립보드 폴백·기하 내비게이션)은
 * 훅이 수행한다. 훅은 `preventDefault`/`stopPropagation`을 자기 계약대로 호출한다.
 */
export type KeyRouting = {
  /** 조합 상태·소유권을 소유한 공유 입력 세션. */
  readonly session: TextInputSession;
  /** 조합 아님 Escape(선택 해제·blur 등 표면 처리). */
  onEscape(event: EditableKeyEvent): void;
  /** 조합 중 Escape — 표면 조합 취소 경로. */
  onCompositionCancel(event: EditableKeyEvent): void;
  /** 조합 중 커서 키 — textarea selection을 이 오프셋에 주차한다. */
  parkCompositionSelection(offset: number, event: EditableKeyEvent): void;
  /** Ctrl/Cmd+A/C/X — 표면 선택·복사·잘라내기. */
  clipboard(action: EditableClipboardAction, event: EditableKeyEvent): void;
  /** 서식 단축키 — 소비했으면 true(훅이 preventDefault/stopPropagation 수행). */
  styleShortcut(event: EditableKeyEvent): boolean;
  /** 커서 내비게이션 — 소비했으면 true, 미처리(PageUp/Down 등)면 false. */
  navigate(key: EditableNavigationKey, event: EditableKeyEvent): boolean;
  /** Backspace/Delete — 소비했으면 true. */
  deleteKey(key: EditableDeleteKey, event: EditableKeyEvent): boolean;
  /** Enter — 소비했으면 true(표면이 개행·다음 스타일 기록). */
  enter(event: EditableKeyEvent): boolean;
  /** Tab(선택) — 표면이 처리했으면 true. 미지정이면 네이티브 위임. */
  tab?(event: EditableKeyEvent): boolean;
};

/** keyup cursorMove 발화 대상 — 이동 커서 키(PageUp/Down 제외). */
export const CURSOR_NAVIGATION_KEYS: readonly string[] = [
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
];

/** `event.key` → 내비게이션 의미 키. */
const NAVIGATION_KEYS: Readonly<Record<string, EditableNavigationKey>> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
  Home: "home",
  End: "end",
  PageUp: "pageUp",
  PageDown: "pageDown",
};

/**
 * 클립보드 의미 동작 판정 — Ctrl/Cmd+A/C/X (Shift+X 제외)를 단일 소스로 해석한다.
 *
 * @param event - keydown 이벤트
 * @returns 의미 동작, 해당 없으면 null
 * @throws 없음
 */
const resolveClipboardAction = (event: EditableKeyEvent): EditableClipboardAction | null => {
  if ((event.ctrlKey !== true && event.metaKey !== true) || event.altKey === true) return null;
  const key = event.key.toLowerCase();
  if (key === "a") return "selectAll";
  if (key === "c") return "copy";
  if (key === "x" && event.shiftKey !== true) return "cut";
  return null;
};

/**
 * 삭제 의미 키 판정.
 *
 * @param event - keydown 이벤트
 * @returns 의미 키, 해당 없으면 null
 * @throws 없음
 */
const resolveDeleteKey = (event: EditableKeyEvent): EditableDeleteKey | null => {
  if (event.key === "Backspace") return "backspace";
  if (event.key === "Delete") return "delete";
  return null;
};

/**
 * 편집 표면 keydown 라우터 — 본문 `_onKeydown` 스위치를 승격한 단일 소스(§14 WU-K2).
 *
 * 순서 계약(토큰 보장): 조합 머리(`consumeCompositionKey`) → 클립보드 → 서식
 * 단축키 → Escape → 내비게이션 → 삭제 → Enter → Tab. 각 훅은 자기 표면의
 * `preventDefault`/`stopPropagation` 계약을 유지한다.
 *
 * @param routing - 표면 훅·세션 묶음
 * @param event - keydown 이벤트(구조적 최소 계약)
 * @returns 라우터가 키를 소비했으면 true
 * @throws 없음 — 훅 오류는 상위로 전파된다
 * @example
 * ```ts
 * this._handleKeydown = (event) => routeEditableKeyDown(this._keyRouting, event);
 * ```
 */
export const routeEditableKeyDown = (
  routing: KeyRouting,
  event: EditableKeyEvent,
): boolean => {
  const compositionKey = consumeCompositionKey(routing.session, event);
  if (compositionKey.consumed) {
    if (compositionKey.cancel) routing.onCompositionCancel(event);
    else if (compositionKey.parkOffset !== null) {
      routing.parkCompositionSelection(compositionKey.parkOffset, event);
    }
    return true;
  }

  const clipboard = resolveClipboardAction(event);
  if (clipboard !== null) {
    routing.clipboard(clipboard, event);
    return true;
  }

  if (routing.styleShortcut(event)) return true;

  if (event.key === "Escape") {
    routing.onEscape(event);
    return true;
  }

  const navigation = NAVIGATION_KEYS[event.key];
  if (navigation !== undefined) {
    return routing.navigate(navigation, event);
  }

  const deletion = resolveDeleteKey(event);
  if (deletion !== null) {
    return routing.deleteKey(deletion, event);
  }

  if (event.key === "Enter") return routing.enter(event);

  if (event.key === "Tab") return routing.tab?.(event) === true;

  return false;
};

/**
 * keyup에서 cursorMove를 발화할 커서 키인지 판정한다.
 *
 * @param key - `KeyboardEvent.key`
 * @returns 이동 커서 키면 true
 * @throws 없음
 */
export const isCursorNavigationKey = (key: string): boolean => CURSOR_NAVIGATION_KEYS.includes(key);
