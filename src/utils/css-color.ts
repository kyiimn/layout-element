import { ColorRegistry } from "@/resource";

/**
 * 색상 이름을 CSS hex로 해석한다 — DOM 표면(각주 glyph 렌더·노트 커밋 DOM 커서 등)이
 * 공유하는 단일 해석 경로.
 *
 * ColorRegistry 시맨틱: 등록된 이름은 CMYK→RGB→hex로 반환되고, 미등록 이름은
 * 기본색(K100) hex로 폴백한다. `'default'` 이름은 금지 계약이라 `getCSSColor`가
 * throw하므로, 해석 실패(계약 위반 데이터) 시에는 입력 문자열을 그대로 반환해
 * 표면이 깨지지 않는다.
 *
 * @param name - 색상 이름. 데이터에 색상 지정이 없으면 빈 문자열.
 * @param tint - 로컬 Tint 농도 (0–100, 기본 100)
 * @returns CSS hex 문자열. 빈 입력은 검정(`#000000`) 폴백.
 */
export const resolveCssColorName = (name: string, tint?: number): string => {
  if (name === "") return "#000000";
  try {
    return ColorRegistry.getInstance().getCSSColor(name, tint);
  } catch {
    return name;
  }
};
