// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@/components';
import { LayoutDocumentElement } from '@/components/layout/document.element';
import type { MissingGlyphEventDetail, RenderCompleteEventDetail } from '@/types';
import { ensureDomShims } from './dom-test-shims';

const MAPPED_CHARS = 'abc';

const stubFont = {
  unitsPerEm: 1000,
  ascender: 800,
  descender: -200,
  charToGlyph: (ch: string) => ({ advanceWidth: MAPPED_CHARS.includes(ch) ? 800 : 500 }),
  charToGlyphIndex: (ch: string) => (MAPPED_CHARS.includes(ch) ? 1 : 0),
};

type TextFrameHost = HTMLElement & {
  renderMode?: 'dom' | 'canvas';
  flushRender?: () => void;
  missingGlyphs?: readonly { char: string }[];
};

const mountText = (content: string): { docEl: LayoutDocumentElement; tfEl: TextFrameHost } => {
  ensureDomShims(stubFont);
  const docEl = new LayoutDocumentElement();
  document.body.appendChild(docEl);
  docEl.data = {
    id: 'doc-missing-glyph',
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
            children: { type: 'text-frame', id: 'tf1', content },
          },
        ],
      },
    ],
  };
  docEl.layout();
  const tfEl = docEl.querySelector('#tf1') as TextFrameHost;
  tfEl.renderMode = 'dom';
  return { docEl, tfEl };
};

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('text-frame 미등록 글리프 이벤트/DOM', () => {
  it('missing-glyph 이벤트를 render-complete보다 먼저 bubbles/composed로 발행하고 detail에도 목록을 싣는다', () => {
    const { tfEl, docEl } = mountText('a핳b');
    const order: string[] = [];
    let missingEvent: CustomEvent<MissingGlyphEventDetail> | undefined;
    let completeDetail: RenderCompleteEventDetail | undefined;
    docEl.addEventListener('missing-glyph', (e) => {
      order.push('missing-glyph');
      missingEvent = e as CustomEvent<MissingGlyphEventDetail>;
    });
    docEl.addEventListener('render-complete', (e) => {
      order.push('render-complete');
      completeDetail = (e as CustomEvent<RenderCompleteEventDetail>).detail;
    });

    tfEl.flushRender?.();

    expect(order.indexOf('missing-glyph')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('missing-glyph')).toBeLessThan(order.lastIndexOf('render-complete'));
    expect(missingEvent?.bubbles).toBe(true);
    expect(missingEvent?.composed).toBe(true);
    expect(missingEvent?.detail).toMatchObject({ type: 'missing-glyph', id: 'tf1' });
    expect(missingEvent?.detail.missingGlyphs.map((m) => m.char)).toEqual(['핳']);
    expect(completeDetail?.missingGlyphs.map((m) => m.char)).toEqual(['핳']);
    expect(tfEl.missingGlyphs?.map((m) => m.char)).toEqual(['핳']);
  });

  it('미등록이 없으면 이벤트를 발행하지 않고 render-complete.missingGlyphs는 빈 배열', () => {
    const { tfEl, docEl } = mountText('abc');
    const missingListener = vi.fn();
    let completeDetail: RenderCompleteEventDetail | undefined;
    docEl.addEventListener('missing-glyph', missingListener);
    docEl.addEventListener('render-complete', (e) => {
      completeDetail = (e as CustomEvent<RenderCompleteEventDetail>).detail;
    });

    tfEl.flushRender?.();

    expect(missingListener).not.toHaveBeenCalled();
    expect(completeDetail?.missingGlyphs).toEqual([]);
  });

  it('DOM 글자 span에 data-missing-glyph를 미등록 글자에만 설정한다', () => {
    const { tfEl } = mountText('a핳b');
    tfEl.flushRender?.();
    const colEl = tfEl.querySelector('x-layout-column') as (HTMLElement & { renderText?: () => void }) | null;
    colEl?.renderText?.();
    const root = colEl?.shadowRoot ?? tfEl.shadowRoot ?? tfEl;
    const spans = Array.from(root.querySelectorAll<HTMLElement>('span[data-source-offset]'));
    expect(spans.map((s) => [s.textContent, s.dataset.missingGlyph])).toEqual([
      ['a', undefined],
      ['핳', 'true'],
      ['b', undefined],
    ]);
  });
});
