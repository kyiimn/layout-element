import { vi } from 'vitest';
import { getDefaultFontLoader } from '@/utils/host-context';

/**
 * jsdom 환경 공용 DOM/Canvas/FontLoader 셔임 (레이아웃 요소 테스트 공용).
 * @param parsedFont - FontLoader.getParsedFont 응답 (기본 null = 폰트 미로드)
 */
export const ensureDomShims = (parsedFont: unknown = null): void => {
  if (!globalThis.CSS) {
    globalThis.CSS = { escape: (s: string) => s } as typeof CSS;
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    fillText: () => {},
    strokeText: () => {},
    measureText: () => ({ width: 10 }),
    save: () => {},
    restore: () => {},
    translate: () => {},
    scale: () => {},
    rotate: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    stroke: () => {},
    fill: () => {},
    clip: () => {},
    rect: () => {},
    setTransform: () => {},
  } as unknown as CanvasRenderingContext2D);
  const fl = getDefaultFontLoader();
  vi.spyOn(fl, 'ready', 'get').mockReturnValue(true);
  vi.spyOn(fl, 'getParsedFont').mockReturnValue(parsedFont as never);
  vi.spyOn(fl, 'getFontFamily').mockReturnValue('sans-serif');
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 0, 400, 600),
  );
  const sheetStore = new WeakMap<HTMLStyleElement, CSSStyleSheet>();
  Object.defineProperty(HTMLStyleElement.prototype, 'sheet', {
    configurable: true,
    get(this: HTMLStyleElement) {
      let s = sheetStore.get(this);
      if (!s) {
        const rules: { cssText: string; style: Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string) => string } }[] = [];
        s = {
          cssRules: rules as unknown as CSSRuleList,
          insertRule: (rule: string, index = rules.length) => {
            const store: Record<string, string> = {};
            const toCamel = (prop: string): string =>
              prop.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
            const styleObj = new Proxy(
              {} as Record<string, string> & {
                setProperty: (k: string, v: string) => void;
                removeProperty: (k: string) => string;
                getPropertyValue: (k: string) => string;
              },
              {
                get: (_target, prop) => {
                  if (prop === "setProperty") {
                    return (k: string, v: string): void => { store[toCamel(k)] = String(v); };
                  }
                  if (prop === "removeProperty") {
                    return (k: string): string => {
                      // CSSOM은 kebab-case CSS 속성명만 인식한다 (camelCase는 no-op).
                      if (!k.includes("-")) return "";
                      const camel = toCamel(k);
                      const previous = store[camel] ?? "";
                      delete store[camel];
                      return previous;
                    };
                  }
                  if (prop === "getPropertyValue") {
                    return (k: string): string => store[toCamel(k)] ?? "";
                  }
                  return typeof prop === "string" ? (store[prop] ?? "") : undefined;
                },
                set: (_target, prop, value) => { store[String(prop)] = String(value); return true; },
              },
            );
            rules.splice(index, 0, { cssText: rule, style: styleObj });
            return index;
          },
          deleteRule: (index: number) => { rules.splice(index, 1); },
        } as unknown as CSSStyleSheet;
        sheetStore.set(this, s);
      }
      return s;
    },
  });
};
