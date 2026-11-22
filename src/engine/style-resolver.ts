import type { NamedStyleDefinition } from "../types/style/named-style.type";
import type { ParagraphStyle } from "../types/style/paragraph-style.type";
import type { TextStyle } from "../types/style/text-style.type";
import type { InheritStyle } from "../types/style/inherit-style.type";

/**
 * 명명 스타일 해석 결과 — basedOn 체인까지 펴서 병합한 부분 스타일.
 * 정의된 필드만 포함하며, 프레임의 로컬 오버라이드/상속 체인 위에 덮어쓴다.
 */
export type ResolvedNamedStyle = {
  textStyle: Partial<TextStyle>;
  paragraphStyle: Partial<ParagraphStyle>;
};

/** basedOn 체인 깊이 상한 — 이상이면 잘라낸다 (순환 방어는 `seen`으로 별도 성립). */
const MAX_BASED_ON_DEPTH = 32;

/**
 * `undefined` 값을 가진 필드를 소거한 부분 객체를 반환한다.
 *
 * `exactOptionalPropertyTypes` 하에서 타입 레벨로는 `undefined`가 불가능하지만,
 * 런타임으로 유입되는 비정형 입력을 방어해 상위 체인의 정의된 필드를
 * `undefined`로 덮지 않게 한다.
 *
 * @param source - 소거 대상 객체
 * @returns `undefined` 값이 제거된 얕은 복사본
 */
const definedFields = <T extends object>(source: T | undefined): Partial<T> => {
  if (!source) return {};
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined) result[key] = value;
  }
  return result as Partial<T>;
};

/**
 * 명명 스타일 정의 하나를 basedOn 체인까지 펴서 병합한다.
 *
 * 병합은 **부모 → 자식 순서, 필드 단위, 정의된 필드만** — 자식의 정의된 필드가
 * 부모를 이긴다. 순환·자기참조·부모 없음(dangling basedOn)은 해당 지점에서
 * 체인을 종료하고 경고 후 반환한다. 체인 깊이는 {@link MAX_BASED_ON_DEPTH}로
 * 제한한다.
 *
 * 순수 함수다 — DOM·window 참조 금지 (`verify-engine-node.mjs`가 감지).
 *
 * @param styleName - 프레임이 참조한 스타일 이름
 * @param styles    - 문서 레지스트리 (`DocumentData.styles`)
 * @returns 병합된 부분 스타일. 레지스트리에 이름이 없으면 null (dangling 참조)
 * @throws 없음 — 순환·깊이 초과·dangling basedOn은 잘라서 경고 후 반환
 *
 * @example
 * ```ts
 * const merged = resolveNamedStyle('본문', [
 *   { name: '기본', textStyle: { fontFamily: 'Myoungjo' } },
 *   { name: '본문', basedOn: '기본', textStyle: { fontSize: 4 } },
 * ]);
 * // → { textStyle: { fontFamily: 'Myoungjo', fontSize: 4 }, paragraphStyle: {} }
 * ```
 */
export const resolveNamedStyle = (
  styleName: string,
  styles: readonly NamedStyleDefinition[] | undefined,
): ResolvedNamedStyle | null => {
  if (!styles || styles.length === 0) return null;

  const index = new Map<string, NamedStyleDefinition>();
  for (const def of styles) {
    if (!index.has(def.name)) index.set(def.name, def);
  }

  const root = index.get(styleName);
  if (!root) return null;

  const seen = new Set<string>();
  const chain: NamedStyleDefinition[] = [];
  let cur: NamedStyleDefinition | undefined = root;

  while (cur) {
    if (seen.has(cur.name)) {
      console.warn(`[named-style] basedOn cycle detected at "${cur.name}" — stopping chain`);
      break;
    }
    seen.add(cur.name);
    chain.push(cur);

    if (chain.length >= MAX_BASED_ON_DEPTH) {
      console.warn(`[named-style] basedOn depth exceeded ${MAX_BASED_ON_DEPTH} — truncating chain`);
      break;
    }

    const parentName = cur.basedOn;
    if (parentName === undefined) break;
    const parent = index.get(parentName);
    if (!parent) {
      console.warn(`[named-style] basedOn target "${parentName}" not found — stopping chain`);
      break;
    }
    cur = parent;
  }

  const merged: ResolvedNamedStyle = { textStyle: {}, paragraphStyle: {} };
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const def = chain[i];
    merged.textStyle = { ...merged.textStyle, ...definedFields(def.textStyle) };
    merged.paragraphStyle = { ...merged.paragraphStyle, ...definedFields(def.paragraphStyle) };
  }
  return merged;
};

/**
 * 상속 스타일에 명명 스타일을 fold한 유효 상속 스타일을 산출한다.
 *
 * 명명 스타일 해석은 **이 함수 단일 소스**다 — 엔진의 모든 inheritStyle 생성/갱신
 * 경로(`FrameEngine._buildTextFrameEngine`/`_syncTextFrameForSpan`/
 * `applySpanForeignOverlays`/`clearSpanForeignOverlays`, `PageEngine.refreshTextFrameOverlay`)와
 * DOM의 `LayoutTextFrameElement._layoutStructure`가 동일하게 이 함수를 호출해
 * 화면·PDF 해석이 어긋나지 않게 한다 (DOM-free, §4.5·DO NOT #6).
 *
 * `styleName`이 없거나 dangling(레지스트리 미등록)이면 원본 inheritStyle을 그대로
 * 반환한다 — 정의 레이어를 건너뛰고 상속값 폴백 (§4.4).
 *
 * @param inheritStyle - 문서/페이지 상속 + 부모 기하가 병합된 기저 inheritStyle
 * @param styleName    - 프레임이 참조한 스타일 이름 (미정의/빈 문자열이면 fold 없음)
 * @param styles       - 문서 레지스트리 (`DocumentData.styles`)
 * @returns named 필드가 fold된 새 inheritStyle (원본은 불변)
 * @throws 없음 — dangling은 폴백, 순환은 `resolveNamedStyle`이 잘라 처리
 */
export const foldNamedStyle = (
  inheritStyle: InheritStyle,
  styleName: string | undefined,
  styles: readonly NamedStyleDefinition[] | undefined,
): InheritStyle => {
  if (!styleName) return inheritStyle;
  const named = resolveNamedStyle(styleName, styles);
  return named
    ? { ...inheritStyle, ...named.paragraphStyle, ...named.textStyle }
    : inheritStyle;
};

/**
 * 두 inheritStyle이 필드 단위로 동등한지 판정한다 (얕은 값 비교).
 *
 * `structureUnchanged` 판정의 단일 소스 — parentWidth/parentHeight만 비교하면
 * 명명 스타일 정의의 fontSize/fontFamily/color/textAlign 등이 바뀌어도
 * "구조 무변경"으로 오판해 폴드가 반영되지 않는다 (편집 중 스타일셋 실시간 반영의
 * 핵심 회귀). 기하(padding·parentWidth/Height)도 함께 비교하므로 어떤 필드가
 * 바뀌어도 전체 재주입 경로를 탄다.
 *
 * @param a - 이전 inheritStyle
 * @param b - 새 inheritStyle
 * @returns 모든 필드 값이 동등하면 true
 */
export const inheritStyleFieldsEqual = (a: InheritStyle, b: InheritStyle): boolean => {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => a[key as keyof InheritStyle] === b[key as keyof InheritStyle]);
};
