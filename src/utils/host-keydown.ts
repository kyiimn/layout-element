/**
 * 호스트(`x-layout-document` / `x-layout-page`)의 전역 `keydown` 처리 SSOT.
 *
 * `document.element.ts`에서 누락되었던 테이블 셀 내 `Alt+Arrow*` 기본 동작 차단을
 * 포함하여 `F5`, `Alt+Arrow*`, `Tab` 가드를 단일 함수로 일원화한다.
 *
 * @file src/utils/host-keydown.ts
 */

export interface LayoutWindowKeydownHost {
  readonly layoutEditMode: boolean;
  readonly inTable: boolean;
  readonly hasSelectedFrameInTd: boolean;
  hasFocusedTableSelection(): boolean;
  navigateByTab(shiftKey: boolean): boolean;
}

const ALT_ARROW_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]);

/**
 * 호스트 레벨 전역 keydown 이벤트를 처리한다.
 *
 * @param event - 키보드 이벤트
 * @param host - 현재 호스트 상태 어댑터
 * @returns 이벤트가 소비되어 후속 처리가 중단되어야 하면 `true`
 * @throws 없음
 */
export function handleLayoutWindowKeydown(
  event: KeyboardEvent,
  host: LayoutWindowKeydownHost,
): boolean {
  if (event.key === "F5") {
    if (host.layoutEditMode && (host.inTable || host.hasSelectedFrameInTd)) {
      event.preventDefault();
    }
  }

  if (event.altKey && ALT_ARROW_KEYS.has(event.key)) {
    if (!host.hasSelectedFrameInTd) return false;
    if (host.hasFocusedTableSelection()) {
      event.preventDefault();
      return true;
    }
    return false;
  }

  if (event.key === "Tab") {
    const active = typeof document !== "undefined" ? document.activeElement : null;
    if (
      active &&
      (
        (typeof HTMLInputElement !== "undefined" && active instanceof HTMLInputElement) ||
        (typeof HTMLTextAreaElement !== "undefined" && active instanceof HTMLTextAreaElement) ||
        (typeof HTMLButtonElement !== "undefined" && active instanceof HTMLButtonElement) ||
        (typeof HTMLSelectElement !== "undefined" && active instanceof HTMLSelectElement)
      )
    ) {
      return false;
    }
    // textFrame shadow DOM 내부 편집 textarea는 activeElement가 host로 retarget되므로
    // composedPath()[0]을 직접 확인해 TextEditController의 Tab 처리를 보존한다.
    const target = event.composedPath()[0];
    if (
      target &&
      (
        (typeof HTMLTextAreaElement !== "undefined" && target instanceof HTMLTextAreaElement) ||
        (typeof HTMLInputElement !== "undefined" && target instanceof HTMLInputElement)
      )
    ) {
      return false;
    }
    const handled = host.navigateByTab(event.shiftKey);
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
  }

  return false;
}
