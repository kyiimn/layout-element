// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LayoutDocumentElement } from '@/components/layout/document.element';
import { LayoutFrameElement } from '@/components/layout/frame.element';
import { LayoutPageElement } from '@/components/layout/page.element';
import '@/components/layout/canvas.element';
import '@/components/layout/column.element';
import { FontLoader } from '@/resource/font-loader';
import type { FrameData, PageData } from '@/types';

const makePageData = (id: string, children: PageData['children'] = []): PageData => ({
  id,
  width: 200,
  height: 300,
  paddingLeft: 10,
  paddingRight: 10,
  paddingTop: 10,
  paddingBottom: 10,
  columns: 4,
  gap: 10,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
  children,
});

const stubDomEnvironment = (): void => {
  const fl = FontLoader.getInstance();
  vi.spyOn(fl, 'ready', 'get').mockReturnValue(true);
  vi.spyOn(fl, 'getParsedFont').mockReturnValue(null);
  vi.spyOn(fl, 'getFontFamily').mockReturnValue('sans-serif');
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  (document as unknown as { elementsFromPoint: () => Element[] }).elementsFromPoint = () => [];
  if (typeof globalThis.CSS === 'undefined' || typeof globalThis.CSS.escape !== 'function') {
    (globalThis as unknown as { CSS: { escape: (v: string) => string } }).CSS = {
      escape: (v: string) => v,
    };
  }
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.style?.width === '100mm') {
      return new DOMRect(0, 0, 200, 10);
    }
    return new DOMRect(0, 0, 400, 600);
  });

  const sheetStore = new WeakMap<HTMLStyleElement, CSSStyleSheet>();
  Object.defineProperty(HTMLStyleElement.prototype, 'sheet', {
    configurable: true,
    get(this: HTMLStyleElement) {
      let s = sheetStore.get(this);
      if (!s) {
        const rules: { cssText: string; style: Record<string, string> & { setProperty: (k: string, v: string) => void } }[] = [];
        s = {
          cssRules: rules as unknown as CSSRuleList,
          insertRule: (rule: string, index = rules.length) => {
            const styleObj = new Proxy(
              {
                setProperty(k: string, v: string) {
                  (this as Record<string, unknown>)[k] = v;
                },
              } as Record<string, unknown> & { setProperty: (k: string, v: string) => void },
              {
                set(target, prop, value) {
                  target[String(prop)] = value;
                  return true;
                },
              },
            );
            rules.splice(index, 0, {
              cssText: rule,
              style: styleObj as unknown as Record<string, string> & { setProperty: (k: string, v: string) => void },
            });
            return index;
          },
          deleteRule: (index: number) => {
            rules.splice(index, 1);
          },
        } as unknown as CSSStyleSheet;
        sheetStore.set(this, s);
      }
      return s;
    },
  });
};

const flushRaf = async (): Promise<void> => {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
};

const mockSpreadRects = (
  docEl: LayoutDocumentElement,
  page1Left = 0,
  pageWidth = 400,
  gutter = 20,
  pageHeight = 600,
): void => {
  const page2Left = page1Left + pageWidth + gutter;
  const pages = Array.from(docEl.querySelectorAll('x-layout-page')) as LayoutPageElement[];
  const page1 = pages[0]!;
  const page2 = pages[1]!;

  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.style?.width === '100mm') {
      return new DOMRect(0, 0, 200, 10);
    }
    if (this === page1) return new DOMRect(page1Left, 0, pageWidth, pageHeight);
    if (this === page2) return new DOMRect(page2Left, 0, pageWidth, pageHeight);
    if (this instanceof LayoutFrameElement) {
      const owner = this.closest('x-layout-page');
      const baseLeft = owner === page2 ? page2Left : page1Left;
      const ppm = (owner as LayoutPageElement | null)?.ppm ?? 2;
      const engine = this.engine;
      const relLeft = engine?.relLeft ?? 0;
      const relTop = engine?.relTop ?? 0;
      const w = engine?.absWidth ?? 40;
      const h = engine?.absHeight ?? 40;
      let tx = 0;
      let ty = 0;
      const m = /translate\(\s*(-?\d+(?:\.\d+)?)px\s*,\s*(-?\d+(?:\.\d+)?)px\s*\)/.exec(this.style.transform || '');
      if (m) {
        tx = parseFloat(m[1]!);
        ty = parseFloat(m[2]!);
      }
      return new DOMRect(baseLeft + relLeft * ppm + tx, relTop * ppm + ty, w * ppm, h * ppm);
    }
    return new DOMRect(0, 0, pageWidth, pageHeight);
  });
};

const setupTwoPageLockupDoc = (position: 'static' | 'absolute'): {
  docEl: LayoutDocumentElement;
  lockupMembers: [FrameData, FrameData];
} => {
  const docEl = new LayoutDocumentElement();
  document.body.appendChild(docEl);
  const f1: FrameData = {
    type: 'frame',
    id: 'f1',
    lockupId: 'lu-1',
    position,
    left: position === 'static' ? 1 : 60,
    top: position === 'static' ? 2 : 30,
    width: position === 'static' ? 1 : 40,
    height: position === 'static' ? 3 : 40,
    zIndex: 1,
  };
  const f2: FrameData = {
    type: 'frame',
    id: 'f2',
    lockupId: 'lu-1',
    position,
    left: position === 'static' ? 2 : 110,
    top: position === 'static' ? 2 : 30,
    width: position === 'static' ? 1 : 40,
    height: position === 'static' ? 3 : 40,
    zIndex: 1,
  };
  docEl.data = {
    width: 200,
    height: 300,
    columns: 4,
    gap: 10,
    paragraphStyle: { lineGap: 1.25 },
    textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
    pages: [
      makePageData('p1', [f1, f2]),
      makePageData('p2', []),
    ],
    lockups: [
      {
        uid: 'lu-1',
        parentId: 'p1',
        memberIds: ['f1', 'f2'],
      },
    ],
  };
  return { docEl, lockupMembers: [f1, f2] };
};

describe('Lockup cross-page boundary drop', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('clamps static lockup to nearest valid columns on target page when dropped straddling page boundary', async () => {
    stubDomEnvironment();
    const { docEl } = setupTwoPageLockupDoc('static');
    mockSpreadRects(docEl, 0, 400, 20, 600);

    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    manager.showPlaceholderBorders = true;
    manager.selectLockup('lu-1', false);

    const f1El = docEl.querySelector('#f1') as LayoutFrameElement;
    const f1Rect = f1El.getBoundingClientRect();
    const startX = f1Rect.left + f1Rect.width / 2;
    const startY = f1Rect.top + f1Rect.height / 2;

    f1El.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: startX, clientY: startY, button: 0 }));

    // Drag across gutter (400..420) so cursor is just inside Page 2 (x = 425),
    // while left half of the lockup union extends off Page 2's left edge (minColumn < 0).
    const dropX = 425;
    const dropY = startY;
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: dropX, clientY: dropY }));
    await flushRaf();
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: dropX, clientY: dropY }));

    const lockup = manager.getLockup('lu-1');
    expect(lockup?.parentId).toBe('p2');

    const newF1 = docEl.querySelector('#f1') as LayoutFrameElement;
    const newF2 = docEl.querySelector('#f2') as LayoutFrameElement;
    expect(newF1.left).toBe(0);
    expect(newF2.left).toBe(1);
    expect(newF1.top).toBe(newF2.top);
  });

  it('reparents lockup to target page when dropped in gutter with union center on target page', async () => {
    stubDomEnvironment();
    const { docEl } = setupTwoPageLockupDoc('absolute');
    mockSpreadRects(docEl, 0, 400, 20, 600);

    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    manager.showPlaceholderBorders = true;
    manager.selectLockup('lu-1', false);

    const f1El = docEl.querySelector('#f1') as LayoutFrameElement;
    const f1Rect = f1El.getBoundingClientRect();
    // Grab near the left edge of f1 so cursor can be in the gutter (410)
    // while union center is already on Page 2 (> 420).
    const startX = f1Rect.left + 5;
    const startY = f1Rect.top + f1Rect.height / 2;

    f1El.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: startX, clientY: startY, button: 0 }));

    const dropX = 410; // in gutter (400..420)
    const dropY = startY;
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: dropX, clientY: dropY }));
    await flushRaf();
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: dropX, clientY: dropY }));

    const lockup = manager.getLockup('lu-1');
    expect(lockup?.parentId).toBe('p2');

    const newF1 = docEl.querySelector('#f1') as LayoutFrameElement;
    const newF2 = docEl.querySelector('#f2') as LayoutFrameElement;
    expect(newF1.left).toBe(0);
    expect(newF2.left).toBe(50);
  });

  it('syncs lockup box overlay after drop on same page and after Escape cancel (no afterimage)', async () => {
    stubDomEnvironment();
    const { docEl } = setupTwoPageLockupDoc('absolute');
    mockSpreadRects(docEl, 0, 400, 20, 600);

    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    manager.showPlaceholderBorders = true;
    manager.selectLockup('lu-1', false);

    const refreshSpy = vi.spyOn(manager, 'refreshLockupBox');

    const f1El = docEl.querySelector('#f1') as LayoutFrameElement;
    const f1Rect = f1El.getBoundingClientRect();
    const startX = f1Rect.left + f1Rect.width / 2;
    const startY = f1Rect.top + f1Rect.height / 2;

    // 1. Drop in gutter closer to Page 1 -> stays on Page 1, must refreshLockupBox on mouseup
    f1El.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: startX, clientY: startY, button: 0 }));
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: startX + 30, clientY: startY }));
    await flushRaf();
    refreshSpy.mockClear();
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: startX + 30, clientY: startY }));
    expect(refreshSpy).toHaveBeenCalled();

    // 2. Drag and cancel with Escape -> must refreshLockupBox on Escape
    const f1After = docEl.querySelector('#f1') as LayoutFrameElement;
    const afterRect = f1After.getBoundingClientRect();
    const sX = afterRect.left + afterRect.width / 2;
    const sY = afterRect.top + afterRect.height / 2;
    f1After.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: sX, clientY: sY, button: 0 }));
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: sX + 40, clientY: sY }));
    await flushRaf();
    refreshSpy.mockClear();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(refreshSpy).toHaveBeenCalled();
  });
});
