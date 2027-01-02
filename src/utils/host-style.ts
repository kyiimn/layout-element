/**
 * 커스텀 요소 Shadow DOM 호스트 `<style>` 초기화·갱신 SSOT.
 *
 * - 그룹 A (document/frame/table/td/text-frame/tr): `ensureHostStyleSheet`
 * - 그룹 B (column/canvas): `ensureReusableHostStyleElement` + `replaceStyleSheetRules`
 *
 * @file src/utils/host-style.ts
 */

export const DEFAULT_HOST_STYLE_ID = "__layout_host_style__";
export const CANVAS_HOST_STYLE_ID = "__layout_canvas_style__";

export interface EnsureHostStyleOptions {
  readonly styleId?: string;
  readonly ensureSlot?: boolean;
}

/**
 * 그룹 A 전용: 기존 `<style>`이 없거나 시트가 비어 있으면 제거 후 재생성하고
 * `initialRules`를 순서대로 `insertRule`한다.
 */
export function ensureHostStyleSheet(
  shadowRoot: ShadowRoot,
  initialRules: readonly string[],
  options: EnsureHostStyleOptions = {},
): CSSStyleSheet {
  const styleId = options.styleId ?? DEFAULT_HOST_STYLE_ID;
  let styleEl = shadowRoot.querySelector<HTMLStyleElement>(`style#${styleId}`);
  const needsInit = !styleEl || !styleEl.sheet || styleEl.sheet.cssRules.length === 0;
  if (needsInit) {
    styleEl?.remove();
    styleEl = document.createElement("style");
    styleEl.id = styleId;
    shadowRoot.appendChild(styleEl);
  }
  const sheet = styleEl!.sheet;
  if (!sheet) {
    throw new Error("stylesheet is not initialized");
  }
  if (needsInit) {
    for (let i = 0; i < initialRules.length; i++) {
      sheet.insertRule(initialRules[i]!, i);
    }
  }
  if (options.ensureSlot && !shadowRoot.querySelector("slot")) {
    shadowRoot.appendChild(document.createElement("slot"));
  }
  return sheet;
}

/**
 * 그룹 B 전용 (column/canvas): 기존 `<style>` 요소를 재사용하거나 없으면 생성해 반환한다.
 */
export function ensureReusableHostStyleElement(
  shadowRoot: ShadowRoot,
  styleId: string = DEFAULT_HOST_STYLE_ID,
): HTMLStyleElement {
  let styleEl = shadowRoot.querySelector<HTMLStyleElement>(`style#${styleId}`);
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = styleId;
    shadowRoot.appendChild(styleEl);
  }
  return styleEl;
}

/**
 * 기존 `CSSStyleSheet`의 규칙을 모두 지우고 `rules`로 교체한다.
 */
export function replaceStyleSheetRules(
  sheet: CSSStyleSheet,
  rules: readonly string[],
): void {
  while (sheet.cssRules.length > 0) {
    sheet.deleteRule(0);
  }
  for (let i = 0; i < rules.length; i++) {
    sheet.insertRule(rules[i]!, i);
  }
}
