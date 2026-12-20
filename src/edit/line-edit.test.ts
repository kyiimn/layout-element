// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { LayoutDocumentElement } from '@/components/layout/document.element';
import { LayoutPageElement } from '@/components/layout/page.element';
import { LayoutFrameElement } from '@/components/layout/frame.element';
import { lineFrameRectToEndpoints } from '@/engine';
import { EditManager } from './edit-manager';
import { FontLoader } from '@/resource/font-loader';
import { ColorRegistry } from '@/resource/color-registry';
import { computeLineEndpointGeometry } from './frame-geometry-strategy';
import type { PageData, FrameData } from '@/types';

const makePageData = (children: FrameData[] = []): PageData => ({
  id: 'page-1',
  width: 200,
  height: 300,
  paddingLeft: 10,
  paddingRight: 10,
  paddingTop: 10,
  paddingBottom: 10,
  columns: 2,
  gap: 10,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
  children,
});

describe('line-edit & DOM rendering', () => {
  beforeEach(() => {
    if (typeof globalThis.CSS === 'undefined') {
      (globalThis as unknown as { CSS: { escape: (s: string) => string } }).CSS = { escape: (s: string) => s };
    }
    const fl = FontLoader.getInstance();
    vi.spyOn(fl, 'ready', 'get').mockReturnValue(true);
    vi.spyOn(fl, 'getParsedFont').mockReturnValue(null);
    const cr = ColorRegistry.getInstance();
    cr.init({
      black: { c: 0, m: 0, y: 0, k: 255 },
      red: { c: 0, m: 255, y: 255, k: 0 },
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.style?.width === '100mm') return new DOMRect(0, 0, 200, 10);
      return new DOMRect(0, 0, 400, 600);
    });
    const sheetStore = new WeakMap<HTMLStyleElement, CSSStyleSheet>();
    Object.defineProperty(HTMLStyleElement.prototype, 'sheet', {
      configurable: true,
      get(this: HTMLStyleElement): CSSStyleSheet | null {
        if (!this.isConnected && !this.getRootNode()) return null;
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
              rules.splice(index, 0, { cssText: rule, style: styleObj as unknown as Record<string, string> & { setProperty: (k: string, v: string) => void } });
              return index;
            },
          } as unknown as CSSStyleSheet;
          sheetStore.set(this, s);
        }
        return s;
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  describe('computeLineEndpointGeometry', () => {
    it('keeps opposite anchor fixed when dragging start or end handle', () => {
      const resEnd = computeLineEndpointGeometry({
        handle: 'end',
        anchorPoint: { x: 10, y: 20 },
        pointerPoint: { x: 60, y: 20 },
        strokeWidthMm: 0.5,
        shiftKey: false,
        snapEnabled: false,
        thresholdMm: 2,
      });
      expect(resEnd.left).toBe(10);
      expect(resEnd.width).toBe(50);
      expect(resEnd.height).toBe(0.5);
      expect(resEnd.rotation).toBe(0);

      const resStart = computeLineEndpointGeometry({
        handle: 'start',
        anchorPoint: { x: 60, y: 20 },
        pointerPoint: { x: 60, y: 70 },
        strokeWidthMm: 0.5,
        shiftKey: false,
        snapEnabled: false,
        thresholdMm: 2,
      });
      expect(resStart.width).toBe(50);
      expect(resStart.rotation).toBe(-90);
    });

    it('applies Shift 45° constraint and 1D snap on horizontal/vertical lines', () => {
      const res = computeLineEndpointGeometry({
        handle: 'end',
        anchorPoint: { x: 10, y: 20 },
        pointerPoint: { x: 49, y: 23 },
        strokeWidthMm: 0.3,
        shiftKey: true,
        snapEnabled: true,
        thresholdMm: 2,
        snapPoint: (pt) => ({
          x: Math.abs(pt.x - 50) <= 2 ? 50 : pt.x,
          y: Math.abs(pt.y - 25) <= 2 ? 25 : pt.y,
          guides: [
            { axis: 'x', posMm: 50, startMm: 0, endMm: 100, source: 'guide' },
            { axis: 'y', posMm: 25, startMm: 0, endMm: 100, source: 'guide' },
          ],
        }),
      });
      // Horizontal Shift keeps y === anchor.y (20), snaps x to 50, filters horizontal ('y') guide out
      expect(res.width).toBe(40);
      expect(res.rotation).toBe(0);
      expect(res.guides).toHaveLength(1);
      expect(res.guides[0].axis).toBe('x');
    });
  });

  describe('LayoutFrameElement line DOM & 2-endpoint handles', () => {
    it('renders SVG line overlay and only 2 endpoint handles (start/end)', () => {
      const page = new LayoutPageElement();
      document.body.appendChild(page);
      page.data = makePageData([
        {
          id: 'line-1',
          type: 'frame',
          shape: 'line',
          position: 'absolute',
          left: 10,
          top: 20,
          width: 50,
          height: 0.5,
          lineStyle: { strokeWidth: 0.5, strokeColor: 'red', endArrow: 'triangle', strokeStyle: 'dashed' },
        },
        {
          id: 'rect-1',
          type: 'frame',
          position: 'absolute',
          left: 10,
          top: 40,
          width: 30,
          height: 20,
        },
      ]);
      page.layout();

      const lineEl = page.querySelector('#line-1') as LayoutFrameElement;
      const rectEl = page.querySelector('#rect-1') as LayoutFrameElement;
      expect(lineEl).toBeTruthy();
      expect(rectEl).toBeTruthy();

      const lineShadow = lineEl.shadowRoot!;
      const svg = lineShadow.querySelector('svg[data-line-overlay]');
      expect(svg).not.toBeNull();
      expect(svg!.querySelector('polygon')).not.toBeNull();

      const lineHandles = Array.from(lineShadow.querySelectorAll('.resize-handle')).map((h) =>
        h.getAttribute('data-handle'),
      );
      expect(lineHandles).toEqual(['start', 'end']);

      const rectHandles = Array.from(rectEl.shadowRoot!.querySelectorAll('.resize-handle')).map((h) =>
        h.getAttribute('data-handle'),
      );
      expect(rectHandles).toHaveLength(8);
    });

    it('preserves center Y when strokeWidth changes via lineStyle setter', () => {
      const page = new LayoutPageElement();
      document.body.appendChild(page);
      page.data = makePageData([
        {
          id: 'line-center',
          type: 'frame',
          shape: 'line',
          position: 'absolute',
          left: 10,
          top: 20,
          width: 50,
          height: 0.4,
          lineStyle: { strokeWidth: 0.4 },
        },
      ]);
      page.layout();

      const lineEl = page.querySelector('#line-center') as LayoutFrameElement;
      const oldCenterY = lineEl.top + lineEl.height / 2;

      lineEl.lineStyle = { strokeWidth: 2.4 };
      const newCenterY = lineEl.top + lineEl.height / 2;
      expect(lineEl.height).toBe(2.4);
      expect(newCenterY).toBeCloseTo(oldCenterY, 2);
    });

    it('keeps endpoint handle cursor empty (CSS crosshair) even when rotated', () => {
      const page = new LayoutPageElement();
      document.body.appendChild(page);
      page.data = makePageData([
        {
          id: 'line-rot',
          type: 'frame',
          shape: 'line',
          position: 'absolute',
          left: 10,
          top: 20,
          width: 40,
          height: 0.3,
          rotation: 45,
        },
      ]);
      page.layout();

      const lineEl = page.querySelector('#line-rot') as LayoutFrameElement;
      const handles = Array.from(lineEl.shadowRoot!.querySelectorAll<HTMLElement>('.resize-handle'));
      expect(handles).toHaveLength(2);
      expect(handles.every((h) => h.style.cursor === '')).toBe(true);
    });
  });

  describe('InsertController line insert', () => {
    it('creates a horizontal line (0-height drag) and forces position absolute', () => {
      const page = new LayoutPageElement();
      document.body.appendChild(page);
      page.data = makePageData([]);
      page.layout();

      const em = new EditManager(page);
      em.insertMode = { type: 'line', position: 'static' };

      const insertedElements: HTMLElement[] = [];
      em.addEventListener('insert', (e) => {
        const el = (e as unknown as { element?: HTMLElement }).element;
        if (el) insertedElements.push(el);
      });

      // Simulate horizontal drag: (40px, 60px) -> (140px, 62px) with Shift
      page.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 40, clientY: 60, bubbles: true, shiftKey: true }));
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 62, bubbles: true, shiftKey: true }));
      document.dispatchEvent(new MouseEvent('mouseup', { clientX: 140, clientY: 62, bubbles: true, shiftKey: true }));

      expect(insertedElements).toHaveLength(1);
      const created = insertedElements[0] as LayoutFrameElement;
      expect(created.shape).toBe('line');
      expect(created.position).toBe('absolute');
      expect(created.rotation).toBeUndefined();
      expect(created.width).toBeCloseTo(50, 1);
    });
  });

  describe('crossPage span line endpoint resize', () => {
    it('adjusts angle and keeps anchor fixed when dragging end handle up/down on a spanning line', async () => {
      const docEl = new LayoutDocumentElement();
      docEl.crossPageSpan = true;
      document.body.appendChild(docEl);
      docEl.data = {
        width: 200,
        height: 300,
        spreadPages: 2,
        slotMode: 'positional',
        paddingLeft: 10,
        paddingRight: 10,
        paddingTop: 10,
        paddingBottom: 10,
        columns: 2,
        gap: 10,
        paragraphStyle: { lineGap: 1.25 },
        textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
        pages: [
          {
            ...makePageData([
              {
                id: 'span-line',
                type: 'frame',
                shape: 'line',
                position: 'absolute',
                left: 150,
                top: 50,
                width: 100,
                height: 0.4,
                crossPage: { direction: 'next', destCount: 1, destWidthMm: 40 },
                lineStyle: { strokeWidth: 0.4 },
              },
            ]),
            id: 'sp-1',
            paddingLeft: 10,
            paddingRight: 10,
            paddingTop: 10,
            paddingBottom: 10,
          },
          {
            ...makePageData([]),
            id: 'sp-2',
            paddingLeft: 10,
            paddingRight: 10,
            paddingTop: 10,
            paddingBottom: 10,
          },
        ],
      };
      docEl.layout();

      const pages = Array.from(docEl.querySelectorAll('x-layout-page')) as LayoutPageElement[];
      expect(pages).toHaveLength(2);
      vi.spyOn(pages[0], 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 600));
      vi.spyOn(pages[1], 'getBoundingClientRect').mockReturnValue(new DOMRect(400, 0, 400, 600));
      vi.spyOn(docEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600));

      const lineEl = docEl.querySelector('#span-line') as LayoutFrameElement;
      expect(lineEl).toBeTruthy();
      expect(lineEl.absWidth).toBeCloseTo(100, 3);

      const em = new EditManager(docEl);
      em.snapEnabled = false;
      em.layoutEditMode = true;
      em.selectLayout(lineEl);

      const endHandle = lineEl.shadowRoot!.querySelector('.resize-handle[data-handle="end"]') as HTMLElement;
      expect(endHandle).toBeTruthy();

      // ppm = 400px / 200mm = 2 px/mm.
      // Initial endpoints in page-1 local mm: start=(150, 50.2), end=(250, 50.2).
      // Drag end handle vertically down by +50mm -> (250mm, 100.2mm) => (500px, 200.4px).
      endHandle.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 500, clientY: 100.4, bubbles: true, composed: true, cancelable: true }));
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 500, clientY: 200.4, bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));

      // Preview should already reflect rotation and updated span width
      const expectedAngle = (Math.atan2(50, 100) * 180) / Math.PI;
      const expectedLen = Math.hypot(100, 50);
      expect(lineEl.rotation).toBeCloseTo(expectedAngle, 1);
      expect(lineEl.absWidth).toBeCloseTo(expectedLen, 1);

      document.dispatchEvent(new MouseEvent('mouseup', { clientX: 500, clientY: 200.4, bubbles: true }));

      expect(lineEl.crossPage).toBeDefined();
      expect(lineEl.rotation).toBeCloseTo(expectedAngle, 1);
      expect(lineEl.absWidth).toBeCloseTo(expectedLen, 1);

      const { start, end } = lineFrameRectToEndpoints(
        { left: lineEl.absLeft, top: lineEl.absTop, width: lineEl.absWidth, height: lineEl.absHeight },
        lineEl.rotation ?? 0,
      );
      expect(start.x).toBeCloseTo(150, 1);
      expect(start.y).toBeCloseTo(50.2, 1);
      expect(end.x).toBeCloseTo(250, 1);
      expect(end.y).toBeCloseTo(100.2, 1);
    });

    it('collapses crossPage when end handle is dragged back onto the owner page without clamping height to 1mm', async () => {
      const docEl = new LayoutDocumentElement();
      docEl.crossPageSpan = true;
      document.body.appendChild(docEl);
      docEl.data = {
        width: 200,
        height: 300,
        spreadPages: 2,
        slotMode: 'positional',
        paddingLeft: 10,
        paddingRight: 10,
        paddingTop: 10,
        paddingBottom: 10,
        columns: 2,
        gap: 10,
        paragraphStyle: { lineGap: 1.25 },
        textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
        pages: [
          {
            ...makePageData([
              {
                id: 'span-line-collapse',
                type: 'frame',
                shape: 'line',
                position: 'absolute',
                left: 150,
                top: 50,
                width: 100,
                height: 0.4,
                crossPage: { direction: 'next', destCount: 1, destWidthMm: 40 },
                lineStyle: { strokeWidth: 0.4 },
              },
            ]),
            id: 'sp-1',
            paddingLeft: 10,
            paddingRight: 10,
            paddingTop: 10,
            paddingBottom: 10,
          },
          {
            ...makePageData([]),
            id: 'sp-2',
            paddingLeft: 10,
            paddingRight: 10,
            paddingTop: 10,
            paddingBottom: 10,
          },
        ],
      };
      docEl.layout();

      const pages = Array.from(docEl.querySelectorAll('x-layout-page')) as LayoutPageElement[];
      vi.spyOn(pages[0], 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 600));
      vi.spyOn(pages[1], 'getBoundingClientRect').mockReturnValue(new DOMRect(400, 0, 400, 600));
      vi.spyOn(docEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600));

      const lineEl = docEl.querySelector('#span-line-collapse') as LayoutFrameElement;
      const em = new EditManager(docEl);
      em.snapEnabled = false;
      em.layoutEditMode = true;
      em.selectLayout(lineEl);

      const endHandle = lineEl.shadowRoot!.querySelector('.resize-handle[data-handle="end"]') as HTMLElement;
      // Drag end handle back onto page 1: (180mm, 80.2mm) -> (360px, 160.4px)
      endHandle.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 500, clientY: 100.4, bubbles: true, composed: true, cancelable: true }));
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 360, clientY: 160.4, bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
      document.dispatchEvent(new MouseEvent('mouseup', { clientX: 360, clientY: 160.4, bubbles: true }));

      expect(lineEl.crossPage).toBeUndefined();
      expect(lineEl.height).toBeCloseTo(0.4, 3);
      const { start, end } = lineFrameRectToEndpoints(
        { left: lineEl.left, top: lineEl.top, width: lineEl.width, height: lineEl.height },
        lineEl.rotation ?? 0,
      );
      expect(start.x).toBeCloseTo(150, 1);
      expect(start.y).toBeCloseTo(50.2, 1);
      expect(end.x).toBeCloseTo(180, 1);
      expect(end.y).toBeCloseTo(80.2, 1);
    });
  });
});
