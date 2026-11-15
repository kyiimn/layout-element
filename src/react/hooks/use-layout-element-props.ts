import { useEffect, type RefObject } from 'react';

/**
 * layout Custom Element에 `data`와 개별 prop을 동기화한다.
 *
 * `data` 재주입은 엔진 데이터를 전면 교체하므로 그 직후 개별 prop 오버라이드를
 * 다시 적용해야 한다(이전 구현은 prop별 `useEffect`가 의존성 불변이라 재주입 후
 * 오버라이드가 유실됐다). `data`는 자체 effect로 분리해 prop 변경이 데이터
 * 재주입을 유발하지 않게 하고, prop effect가 `data`를 의존성에 포함해 순서를 보장한다.
 *
 * @param ref - Custom Element ref
 * @param data - 주입할 엔진 데이터 (`undefined`면 미변경)
 * @param props - 요소 프로퍼티로 반영할 값 맵 (`undefined` 값은 건너뛴다)
 * @returns 없음
 * @throws 없음
 * @example
 * ```tsx
 * useLayoutElementProps(innerRef, data, { left, top, width, visible });
 * ```
 */
export function useLayoutElementProps<T extends HTMLElement>(
  ref: RefObject<T | null>,
  data: unknown,
  props: Record<string, unknown>,
): void {
  const values = Object.values(props);

  useEffect(() => {
    const element = ref.current;
    if (!element || data === undefined) return;
    (element as unknown as { data: unknown }).data = data;
  }, [ref, data]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const target = element as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(props)) {
      if (value !== undefined) target[key] = value;
    }
  }, [ref, data, ...values]);
}
