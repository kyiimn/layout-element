/**
 * 호스트(`x-layout-document` / `x-layout-page`)의 전역 `keydown` 처리 SSOT.
 *
 * `document.element.ts`에서 누락되었던 테이블 셀 내 `Alt+Arrow*` 기본 동작 차단을
 * 포함하여 `F5`, `Alt+Arrow*`, `Tab` 가드를 단일 함수로 일원화한다.
 *
 * @file src/utils/host-keydown.ts
 */

import { closestComposed, getDeepActiveElement } from "./host-context";

export interface LayoutWindowKeydownHost {
  readonly layoutEditMode: boolean;
  readonly inTable: boolean;
  readonly hasSelectedFrameInTd: boolean;
  hasFocusedTableSelection(): boolean;
  navigateByTab(shiftKey: boolean): boolean;
}

export interface LayoutWindowKeydownSource {
  readonly layoutEditMode: boolean;
  readonly selectedLayouts: ReadonlyArray<unknown>;
  readonly focusedTextFrame: Element | null;
  navigateByTab(shiftKey: boolean): boolean;
}

const ALT_ARROW_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]);

/**
 * 키보드 입력을 직접 소비하는 대화형 폼/편집 컨트롤인지 판정한다.
 */
export function isInteractiveControlElement(el: EventTarget | null | undefined): boolean {
  if (!el) return false;
  if (typeof HTMLInputElement !== "undefined" && el instanceof HTMLInputElement) return true;
  if (typeof HTMLTextAreaElement !== "undefined" && el instanceof HTMLTextAreaElement) return true;
  if (typeof HTMLButtonElement !== "undefined" && el instanceof HTMLButtonElement) return true;
  if (typeof HTMLSelectElement !== "undefined" && el instanceof HTMLSelectElement) return true;
  if (typeof HTMLElement !== "undefined" && el instanceof HTMLElement && el.isContentEditable) return true;
  return false;
}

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
    const deepActive = getDeepActiveElement();
    if (isInteractiveControlElement(deepActive)) return false;
    // textFrame shadow DOM 내부 편집 textarea 등은 activeElement가 host로 retarget되므로
    // composedPath()[0]도 동일한 기준으로 검사해 컨트롤 및 TextEditController의 Tab 처리를 보존한다.
    const target = typeof event.composedPath === "function" ? event.composedPath()[0] : event.target;
    if (isInteractiveControlElement(target)) return false;
    const handled = host.navigateByTab(event.shiftKey);
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
  }

  return false;
}

/**
 * `x-layout-document` / `x-layout-page` 공통 전역 keydown 어댑터.
 * Shadow DOM 경계를 넘어 `x-layout-table` / `x-layout-td` 조상을 판정한다.
 */
export function dispatchLayoutWindowKeydown(
  event: KeyboardEvent,
  source: LayoutWindowKeydownSource,
): boolean {
  const path = event.composedPath();
  const inTable = path.some((el) => el instanceof HTMLElement && Boolean(closestComposed(el, "x-layout-table")));
  const hasSelectedFrameInTd = source.selectedLayouts.some(
    (frame) => frame instanceof HTMLElement && Boolean(closestComposed(frame, "x-layout-td")),
  );
  return handleLayoutWindowKeydown(event, {
    layoutEditMode: source.layoutEditMode,
    inTable,
    hasSelectedFrameInTd,
    hasFocusedTableSelection: () => {
      const focused = source.focusedTextFrame;
      if (!focused) return false;
      const td = closestComposed(focused, "x-layout-td");
      if (!td) return false;
      const table = closestComposed(td, "x-layout-table");
      if (!table) return false;
      const kc = (table as unknown as { keyboardController?: { selection: unknown } }).keyboardController;
      return Boolean(kc && kc.selection);
    },
    navigateByTab: (shiftKey) => source.navigateByTab(shiftKey),
  });
}
