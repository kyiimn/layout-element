import { Z_INDEX_TEXTAREA } from "@/constants";

/**
 * 본문(`TextEditController`)과 각주(`NoteTextController`)가 공유하는 숨은 1px textarea 생성기.
 * 두 표면이 동일한 접근성·레이아웃 무영향·z-index 스타일을 유지한다.
 *
 * @param options - 선택적 `spellcheck`, `rows`, `footnoteId` 속성
 * @returns 생성된 숨은 `<textarea>` 요소
 */
export const createHiddenEditTextarea = (options?: {
  spellcheck?: boolean;
  rows?: number;
  footnoteId?: string;
}): HTMLTextAreaElement => {
  const textarea = document.createElement("textarea");
  if (options?.footnoteId !== undefined) {
    textarea.dataset.footnoteEdit = options.footnoteId;
  }
  if (options?.spellcheck !== undefined) {
    textarea.spellcheck = options.spellcheck;
  }
  if (options?.rows !== undefined) {
    textarea.rows = options.rows;
  }
  const style = textarea.style;
  style.position = "absolute";
  style.opacity = "0";
  style.width = "1px";
  style.height = "1px";
  style.pointerEvents = "none";
  style.border = "none";
  style.padding = "0";
  style.margin = "0";
  style.resize = "none";
  style.overflow = "hidden";
  style.zIndex = String(Z_INDEX_TEXTAREA);
  textarea.setAttribute("tabindex", "-1");
  textarea.setAttribute("role", "textbox");
  textarea.setAttribute("aria-label", "텍스트 편집 영역");
  return textarea;
};

/**
 * `navigator.clipboard.writeText` 실패 시 `document.execCommand("copy")` 폴백.
 * jsdom 등 `execCommand` 미구현 환경에서도 안전하게 가드하고, 본문(윈도우 뷰)과
 * 각주(전체 값)가 동일한 복원 흐름을 사용한다.
 *
 * @param textarea - 임시 선택 영역으로 사용할 숨은 textarea
 * @param text - 복사할 평문 문자열
 * @param hooks - 선택/값 읽기·복원 훅(생략 시 textarea 기본 동작)
 */
export const copyTextWithExecCommandFallback = (
  textarea: HTMLTextAreaElement,
  text: string,
  hooks?: {
    readSelection?: () => { start: number; end: number };
    setValue?: (value: string) => void;
    restoreSelection?: (start: number, end: number) => void;
  },
): void => {
  const saved = textarea.value;
  const savedRange = hooks?.readSelection
    ? hooks.readSelection()
    : { start: textarea.selectionStart, end: textarea.selectionEnd };
  const setValue = hooks?.setValue ?? ((value: string): void => { textarea.value = value; });
  const restoreSelection = hooks?.restoreSelection ?? ((start: number, end: number): void => {
    textarea.setSelectionRange(start, end);
  });

  setValue(text);
  textarea.select();
  if (typeof document.execCommand === "function") {
    document.execCommand("copy");
  }
  setValue(saved);
  restoreSelection(savedRange.start, savedRange.end);
};

/**
 * 브라우저 `navigator.clipboard.writeText`가 지원될 때만 비동기 클립보드 라이터를 반환한다.
 * 본문(`TextEditController`)과 각주(`NoteTextController`)가 동일한 어댑터 계약을 공유한다.
 *
 * @returns `writeText` 래퍼 또는 미지원 시 `undefined`
 */
export const createNavigatorClipboardWriter = (): ((text: string) => Promise<void>) | undefined => (
  navigator.clipboard?.writeText ? (text: string) => navigator.clipboard.writeText(text) : undefined
);

/**
 * 현재 문서가 숨김 상태인지 판정한다 (`document.hidden` + `visibilityState` 이중 가드).
 */
export const isDocumentHiddenNow = (
  doc: Pick<Document, "hidden" | "visibilityState"> = document,
): boolean => doc.hidden || doc.visibilityState === "hidden";

/**
 * 숨김 textarea에 `paste`/`copy`/`cut` 네이티브 클립보드 리스너를 일괄 바인딩하고 해제 함수를 반환한다.
 */
export const bindClipboardDomListeners = (
  textarea: HTMLTextAreaElement,
  handlers: {
    onPaste: (ev: ClipboardEvent) => void;
    onCopy: (ev: ClipboardEvent) => void;
    onCut: (ev: ClipboardEvent) => void;
  },
): (() => void) => {
  const pasteListener = handlers.onPaste as EventListener;
  const copyListener = handlers.onCopy as EventListener;
  const cutListener = handlers.onCut as EventListener;
  textarea.addEventListener("paste", pasteListener);
  textarea.addEventListener("copy", copyListener);
  textarea.addEventListener("cut", cutListener);
  return () => {
    textarea.removeEventListener("paste", pasteListener);
    textarea.removeEventListener("copy", copyListener);
    textarea.removeEventListener("cut", cutListener);
  };
};
