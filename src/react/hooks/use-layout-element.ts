import {
  useRef,
  useCallback,
  type RefObject,
} from 'react';

type Constructor<T> = abstract new () => T;

export interface UseLayoutElementReturn<T> {
  ref: RefObject<T | null>;
  define: (name: string, constructor: Constructor<T>) => void;
}

export function useLayoutElement<T extends HTMLElement>(): UseLayoutElementReturn<T> {
  const ref = useRef<T | null>(null);

  const define = useCallback((name: string, constructor: Constructor<T>) => {
    if (!customElements.get(name)) {
      customElements.define(name, constructor as unknown as CustomElementConstructor);
    }
  }, []);

  // StrictMode는 마운트→클린업→재마운트를 수행하지만 ref를 다시 부착하지 않는다 —
  // 클린업에서 ref를 비우면 이후 모든 prop effect가 null을 읽어 영구 무동작이 된다.
  return { ref, define };
}
