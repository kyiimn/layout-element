import { useEffect, type ForwardedRef, type RefObject } from 'react';

/**
 * `forwardRef` 컴포넌트의 내부 `innerRef`를 호스트가 전달한 `ref`로 위임한다.
 *
 * 9개 React 래퍼 컴포넌트에서 반복되던 `forwardRef` `useEffect`(함수 ref / 객체 ref
 * 모두 지원 + 언마운트 시 `null` 정리)를 단일 훅으로 통합한다. 정리는 `ref`를
 * `null`로 되돌려 StrictMode의 마운트→클린업→재마운트 사이클에서도 외부 ref가
 * 해제된 요소를 가리키지 않게 한다.
 *
 * @param ref - `forwardRef`로 전달된 호스트 ref (함수 또는 `RefObject`)
 * @param innerRef - 내부 Custom Element ref
 * @returns 없음
 * @throws 없음
 * @example
 * ```tsx
 * const LayoutFrame = forwardRef<LayoutFrameElement, LayoutFrameProps>(
 *   function LayoutFrame(props, ref) {
 *     const { ref: innerRef, define } = useLayoutElement<LayoutFrameElement>();
 *     useForwardRef(ref, innerRef);
 *     return <x-layout-frame ref={innerRef} />;
 *   },
 * );
 * ```
 */
export function useForwardRef<T>(
  ref: ForwardedRef<T>,
  innerRef: RefObject<T | null>,
): void {
  useEffect(() => {
    if (typeof ref === 'function') {
      ref(innerRef.current);
    } else if (ref) {
      ref.current = innerRef.current;
    }
    return () => {
      if (typeof ref === 'function') {
        ref(null);
      } else if (ref) {
        ref.current = null;
      }
    };
  }, [ref, innerRef]);
}
