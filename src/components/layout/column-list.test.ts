// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import '@/components';
import { LayoutDocumentElement } from '@/components/layout/document.element';
import { FontLoader } from '@/resource/font-loader';

const ensureDomShims = (): void => {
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
  const fl = FontLoader.getInstance();
  vi.spyOn(fl, 'ready', 'get').mockReturnValue(true);
  vi.spyOn(fl, 'getParsedFont').mockReturnValue(null);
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
            const styleObj = new Proxy(
              { setProperty: () => {}, removeProperty: () => '' } as unknown as Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string) => string },
              { set: (target, prop, value) => { target[String(prop)] = String(value); return true; } },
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

describe('Phase 3: DOM listMarker rendering & overflow offset invariance', () => {
  it('renders data-list-marker spans and skips overflow lines without corrupting source offsets', () => {
    ensureDomShims();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = {
      id: 'doc-dom-list',
      width: 120,
      height: 120,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [
        {
          id: 'p1',
          pageNumber: 1,
          width: 120,
          height: 120,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.25 },
          textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
          children: [
            {
              type: 'frame',
              id: 'f1',
              position: 'absolute',
              left: 0,
              top: 0,
              width: 50,
              height: 6, // 1줄만 visible, 2번째 줄은 overflow
              children: {
                type: 'text-frame',
                id: 'tf1',
                content: '가나\n다라',
                paragraphs: [
                  { paragraphStyle: { textAlign: 'left', listStyle: { type: 'decimal', indentMm: 6, gapMm: 2 } } },
                  { paragraphStyle: { textAlign: 'left', listStyle: { type: 'decimal', indentMm: 6, gapMm: 2 } } },
                ],
              },
            },
          ],
        },
      ],
    };
    docEl.layout();

    const tfEl = docEl.querySelector('#tf1') as HTMLElement & { renderMode?: 'dom' | 'canvas'; flushRender?: () => void };
    tfEl.renderMode = 'dom';
    tfEl.flushRender?.();
    const colEl = tfEl.querySelector('x-layout-column') as (HTMLElement & { renderText?: () => void }) | null;
    colEl?.renderText?.();
    const colRoot = colEl?.shadowRoot ?? tfEl.shadowRoot ?? docEl;
    const markers = Array.from(colRoot.querySelectorAll('span[data-list-marker="true"]'));
    expect(markers).toHaveLength(1);
    expect(markers[0]!.textContent).toBe('1.');

    const textSpans = Array.from(colRoot.querySelectorAll('span[data-source-offset]'));
    expect(textSpans.map((s) => s.textContent).join('')).toBe('가나');
    expect(textSpans.map((s) => s.getAttribute('data-source-offset'))).toEqual(['0', '1']);

    docEl.remove();
  });

  it('applies markerStyle widthRatio and letterSpacing to DOM list marker spans via engine style generator', () => {
    ensureDomShims();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = {
      id: 'doc-dom-list-style',
      width: 120,
      height: 120,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [
        {
          id: 'p1',
          pageNumber: 1,
          width: 120,
          height: 120,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.25 },
          textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
          children: [
            {
              type: 'frame',
              id: 'f1',
              position: 'absolute',
              left: 0,
              top: 0,
              width: 60,
              height: 30,
              children: {
                type: 'text-frame',
                id: 'tf1',
                content: '항목',
                paragraphStyle: {
                  textAlign: 'left',
                  listStyle: {
                    type: 'decimal',
                    markerStyle: { widthRatio: 0.8, letterSpacing: 0.1, fontWeight: 700 },
                  },
                },
              },
            },
          ],
        },
      ],
    };
    docEl.layout();

    const tfEl = docEl.querySelector('#tf1') as HTMLElement & { renderMode?: 'dom' | 'canvas'; flushRender?: () => void };
    tfEl.renderMode = 'dom';
    tfEl.flushRender?.();
    const colEl = tfEl.querySelector('x-layout-column') as (HTMLElement & { renderText?: () => void }) | null;
    colEl?.renderText?.();
    const colRoot = colEl?.shadowRoot ?? tfEl.shadowRoot ?? docEl;
    const markerContainer = colRoot.querySelector('span[data-list-marker="true"]') as HTMLSpanElement;
    expect(markerContainer).toBeTruthy();
    const charSpans = Array.from(markerContainer.querySelectorAll('span'));
    expect(charSpans.map((s) => s.textContent).join('')).toBe('1.');
    expect(charSpans[0]!.style.fontWeight).toBe('700');
    expect(charSpans[0]!.style.scale).toBe(`${0.8 * 0.88} 1`);

    docEl.remove();
  });
});
