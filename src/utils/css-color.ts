import { ColorRegistry } from "@/resource";
import { SYSTEM_SWATCH_BLACK, SYSTEM_SWATCH_NONE, SYSTEM_SWATCH_PAPER } from "@/types";

/**
 * 색상 이름이 명시적으로 존재하고 `[None]`/`[Paper]`가 아닐 때만 overprint 활성 여부를 반환한다.
 */
export const isVisibleColorOverprint = (
  colorName: string | undefined,
  overprint: boolean | undefined,
  resolvedCssColor?: string,
): boolean => {
  if (overprint !== true || typeof colorName !== "string") return false;
  const trimmed = colorName.trim();
  if (trimmed === "" || trimmed === SYSTEM_SWATCH_NONE || trimmed === SYSTEM_SWATCH_PAPER) return false;
  if (resolvedCssColor === "transparent") return false;
  return true;
};

/**
 * 텍스트 채움(빈 이름 = 기본 `[Black]`)용 overprint 활성 여부를 반환한다.
 */
export const isTextFillOverprintActive = (
  colorName: string | undefined,
  overprint: boolean | undefined,
  resolvedCssColor?: string,
): boolean => {
  if (overprint !== true || resolvedCssColor === "transparent") return false;
  const trimmed = colorName?.trim();
  return trimmed !== SYSTEM_SWATCH_NONE && trimmed !== SYSTEM_SWATCH_PAPER;
};

/**
 * 색상 이름을 CSS hex로 해석한다 — DOM 표면(각주 glyph 렌더·노트 커밋 DOM 커서 등)이
 * 공유하는 단일 해석 경로.
 *
 * ColorRegistry 시맨틱: 빈 문자열은 `[Black]` 기본색으로 `ColorRegistry` + `tint`를
 * 경유해 해석하고, 미초기화/해석 실패 시에는 빈 문자열에 한해 `#000000`, 그 외에는
 * 입력 문자열을 그대로 반환해 표면이 깨지지 않는다.
 *
 * @param name - 색상 이름. 데이터에 색상 지정이 없으면 빈 문자열.
 * @param tint - 로컬 Tint 농도 (0–100, 기본 100)
 * @returns CSS hex 문자열. 빈 입력은 초기화된 환경에서 `[Black]`+`tint`, 미초기화 시 `#000000`.
 */
export const resolveCssColorName = (name: string, tint?: number): string => {
  const trimmed = typeof name === "string" ? name.trim() : "";
  const effectiveName = trimmed === "" ? SYSTEM_SWATCH_BLACK : trimmed;
  try {
    return ColorRegistry.getInstance().getCSSColor(effectiveName, tint);
  } catch {
    return trimmed === "" ? "#000000" : trimmed;
  }
};

/**
 * 비공백 색상 이름이 주어진 경우에만 ColorRegistry에서 CSS 색상을 안전하게 해석한다.
 * 빈/공백 문자열이거나 ColorRegistry가 미초기화 상태이면 `undefined`를 반환한다.
 */
export const resolveOptionalCssColor = (
  name: string | undefined,
  tint?: number,
): string | undefined => {
  if (typeof name !== "string") return undefined;
  const trimmed = name.trim();
  if (trimmed === "") return undefined;
  try {
    return ColorRegistry.getInstance().getCSSColor(trimmed, tint);
  } catch {
    return undefined;
  }
};
