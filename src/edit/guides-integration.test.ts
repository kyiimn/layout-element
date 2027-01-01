// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { LayoutPageElement } from '@/components/layout/page.element';
import { LayoutDocumentElement } from '@/components/layout/document.element';
import { LayoutFrameElement } from '@/components/layout/frame.element';
import '@/components/layout/column.element';
import '@/components/layout/canvas.element';
import { InsertController } from './insert-controller';
import { FontLoader } from '@/resource/font-loader';
import { applyTransform, composeTransform, rotatedAabb, rotationAboutCenterTransform, translationTransform } from '@/engine';
import type { DocumentData, InsertMode, InsertPreviewDetail, PageData } from '@/types';

const makePageData = (id: string, extra: Partial<PageData> = {}): PageData => ({
  id,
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
  children: [],
  ...extra,
});

const stubFontLoaderReady = (): void => {
  const fl = FontLoader.getInstance();
  vi.spyOn(fl, 'ready', 'get').mockReturnValue(true);
  vi.spyOn(fl, 'getParsedFont').mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.style?.width === '100mm') {
      return new DOMRect(0, 0, 200, 10);
    }
    return new DOMRect(0, 0, 400, 600);
  });

  // jsdom은 Shadow DOM 내 <style>.sheet를 초기화하지 않으므로 최소 CSSStyleSheet 심을 제공한다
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
            rules.splice(index, 0, { cssText: rule, style: styleObj as unknown as Record<string, string> & { setProperty: (k: string, v: string) => void } });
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

describe('Guides & Smart Snap DOM/Controller Integration', () => {
  it('renders [data-user-guides], hides immediately when visibleGuide=false, and includes @media print rule', () => {
    stubFontLoaderReady();
    const pageEl = new LayoutPageElement();
    document.body.appendChild(pageEl);
    pageEl.data = makePageData('p-dom-1', {
      guides: [{ id: 'g1', axis: 'x', offsetMm: 50 }],
    });
    pageEl.layout();

    const shadow = pageEl.shadowRoot!;
    const userGuidesSvg = shadow.querySelector('svg[data-user-guides]');
    expect(userGuidesSvg).not.toBeNull();
    expect(userGuidesSvg!.querySelectorAll('line')).toHaveLength(1);

    // @media print 규칙 검증
    const styleEl = shadow.querySelector('style') as HTMLStyleElement | null;
    expect(styleEl).not.toBeNull();
    const cssTexts = Array.from(styleEl!.sheet!.cssRules).map((r) => r.cssText);
    const printRule = cssTexts.find((t) => t.includes('@media print'));
    expect(printRule).toBeDefined();
    expect(printRule).toContain('[data-user-guides]');
    expect(printRule).toContain('[data-smart-guides]');

    // visibleGuide = false 시 즉시 비워짐
    pageEl.visibleGuide = false;
    expect(userGuidesSvg!.querySelectorAll('line')).toHaveLength(0);

    // visibleGuide = true 시 복원
    pageEl.visibleGuide = true;
    expect(userGuidesSvg!.querySelectorAll('line')).toHaveLength(1);

    pageEl.remove();
  });

  it('suppresses [data-user-guides] rendering when smartGuidesEnabled is false (NEWSPAPER_PROFILE)', () => {
    stubFontLoaderReady();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = {
      width: 200,
      height: 300,
      columns: 2,
      gap: 10,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [makePageData('p-supp-1', { guides: [{ id: 'g1', axis: 'x', offsetMm: 40 }] })],
    };
    const pageEl = docEl.items[0]!;
    pageEl.visibleGuide = true;
    const svg = pageEl.shadowRoot!.querySelector('svg[data-user-guides]')!;
    expect(svg.querySelectorAll('line')).toHaveLength(1);

    docEl.editManager.smartGuidesEnabled = false;
    expect(svg.querySelectorAll('line')).toHaveLength(0);

    docEl.editManager.smartGuidesEnabled = true;
    expect(svg.querySelectorAll('line')).toHaveLength(1);

    docEl.remove();
  });

  it('EditManager.updatePageGuides syncs DOM, PageEngine.extractData, and emits pageGuidesChange', () => {
    stubFontLoaderReady();
    const docEl = new LayoutDocumentElement();
    docEl.crossPageSpan = true;
    document.body.appendChild(docEl);
    const docData: DocumentData = {
      width: 200,
      height: 300,
      columns: 2,
      gap: 10,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [makePageData('p-mgr-1')],
    };
    docEl.data = docData;

    const manager = docEl.editManager;
    const events: Array<{ pageId?: string; count: number }> = [];
    manager.addEventListener('pageGuidesChange', (ev) => {
      events.push({ pageId: ev.pageId, count: ev.guides?.length ?? 0 });
    });

    manager.updatePageGuides('p-mgr-1', [
      { id: 'g1', axis: 'x', offsetMm: 42.123 },
      { id: 'g2', axis: 'y', offsetMm: 80, locked: true },
    ]);

    expect(events).toEqual([{ pageId: 'p-mgr-1', count: 2 }]);
    const pageEl = docEl.items[0]!;
    expect(pageEl.guides).toEqual([
      { id: 'g1', axis: 'x', offsetMm: 42.12 },
      { id: 'g2', axis: 'y', offsetMm: 80, locked: true },
    ]);
    expect(pageEl.data.guides).toEqual(pageEl.guides);

    docEl.remove();
  });

  it('InsertController absolute drag preview matches committed FrameData coordinates after snapping', () => {
    stubFontLoaderReady();
    const docEl = new LayoutDocumentElement();
    docEl.crossPageSpan = true;
    document.body.appendChild(docEl);
    docEl.data = {
      width: 200,
      height: 300,
      columns: 2,
      gap: 10,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [
        makePageData('p-ins-1', {
          guides: [
            { id: 'gx1', axis: 'x', offsetMm: 20 },
            { id: 'gy1', axis: 'y', offsetMm: 30 },
            { id: 'gx2', axis: 'x', offsetMm: 80 },
            { id: 'gy2', axis: 'y', offsetMm: 90 },
          ],
        }),
      ],
    };

    const pageEl = docEl.items[0]!;
    const ppm = 2;
    vi.spyOn(pageEl, 'ppm', 'get').mockReturnValue(ppm);
    vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(100, 100, 200 * ppm, 300 * ppm),
    );
    vi.spyOn(docEl, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(100, 100, 200 * ppm, 300 * ppm),
    );

    const manager = docEl.editManager;
    vi.spyOn(manager, 'resolvePageAtPoint').mockReturnValue(pageEl);
    (document as unknown as { elementsFromPoint: () => Element[] }).elementsFromPoint = () => [pageEl];
    const controller = new InsertController(docEl, manager);
    controller.setMode({ type: 'frame', position: 'absolute' });

    const inserted: Array<{ left: number; top: number; width: number; height: number }> = [];
    manager.addEventListener('insert', (ev) => {
      if (!ev.canceled) {
        inserted.push({
          left: ev.left ?? -1,
          top: ev.top ?? -1,
          width: ev.width ?? -1,
          height: ev.height ?? -1,
        });
      }
    });

    // 시작점 (19.5mm, 29.5mm) -> (20mm, 30mm) 스냅
    const startX = 100 + 19.5 * ppm;
    const startY = 100 + 29.5 * ppm;
    controller.startDrag(new MouseEvent('mousedown', { button: 0, clientX: startX, clientY: startY }));

    // 끝점 (79.5mm, 89.5mm) -> (80mm, 90mm) 스냅
    const endX = 100 + 79.5 * ppm;
    const endY = 100 + 89.5 * ppm;
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: endX, clientY: endY }));

    // 프리뷰 px 확인: (100 + 20*2 = 140, 100 + 30*2 = 160, w = 60*2 = 120, h = 60*2 = 120)
    const previewEl = (controller as unknown as { _previewEl: HTMLDivElement | null })._previewEl;
    expect(previewEl).not.toBeNull();
    expect(previewEl!.style.left).toBe('140px');
    expect(previewEl!.style.top).toBe('160px');
    expect(previewEl!.style.width).toBe('120px');
    expect(previewEl!.style.height).toBe('120px');

    document.dispatchEvent(new MouseEvent('mouseup', { clientX: endX, clientY: endY }));

    // 커밋 좌표 === 프리뷰 좌표 (20, 30, 60, 60)
    expect(inserted).toEqual([{ left: 20, top: 30, width: 60, height: 60 }]);

    controller.destroy();
    docEl.remove();
  });

  it('emits dragPageSpanChange on cross-page insert preview and resets to [] on cleanup', () => {
    stubFontLoaderReady();
    const docEl = new LayoutDocumentElement();
    docEl.crossPageSpan = true;
    document.body.appendChild(docEl);
    docEl.data = {
      width: 200,
      height: 300,
      spreadPages: 2,
      slotMode: 'positional',
      columns: 2,
      gap: 10,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [makePageData('p-span-1'), makePageData('p-span-2')],
    };

    const pages = docEl.items;
    expect(pages).toHaveLength(2);
    const [p1, p2] = pages as [LayoutPageElement, LayoutPageElement];
    vi.spyOn(p1, 'ppm', 'get').mockReturnValue(2);
    vi.spyOn(p2, 'ppm', 'get').mockReturnValue(2);
    vi.spyOn(p1, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 400, 600));
    vi.spyOn(p2, 'getBoundingClientRect').mockReturnValue(new DOMRect(500, 100, 400, 600));
    vi.spyOn(docEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 800, 600));

    const manager = docEl.editManager;
    vi.spyOn(manager, 'resolvePageAtPoint').mockReturnValue(p1);
    (document as unknown as { elementsFromPoint: () => Element[] }).elementsFromPoint = () => [p1];
    const spanEvents: string[][] = [];
    manager.addEventListener('dragPageSpanChange', (ev) => {
      spanEvents.push(ev.pageIds ?? []);
    });

    const controller = new InsertController(docEl, manager);
    controller.setMode({ type: 'frame', position: 'absolute' });
    controller.startDrag(new MouseEvent('mousedown', { button: 0, clientX: 450, clientY: 200 }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 550, clientY: 300 }));
    expect(spanEvents).toContainEqual(['p-span-1', 'p-span-2']);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(spanEvents[spanEvents.length - 1]).toEqual([]);

    controller.destroy();
    docEl.remove();
  });

  it('LayoutEditController snaps absolute move, rotated resize, and multi-select union while preserving relative offsets', () => {
    stubFontLoaderReady();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = {
      width: 200,
      height: 300,
      columns: 2,
      gap: 10,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [
        makePageData('p-edit-1', {
          guides: [
            { id: 'gx1', axis: 'x', offsetMm: 50 },
            { id: 'gy1', axis: 'y', offsetMm: 60 },
            { id: 'gx-rot', axis: 'x', offsetMm: 144 },
          ],
          children: [
            { id: 'f1', type: 'frame', position: 'absolute', left: 20, top: 20, width: 20, height: 20, zIndex: 1 },
            { id: 'f2', type: 'frame', position: 'absolute', left: 60, top: 20, width: 20, height: 20, zIndex: 2 },
            { id: 'f-rot', type: 'frame', position: 'absolute', left: 100, top: 100, width: 30, height: 20, rotation: 45, zIndex: 3 },
          ],
        }),
      ],
    };

    const pageEl = docEl.items[0]!;
    const ppm = 2;
    vi.spyOn(pageEl, 'ppm', 'get').mockReturnValue(ppm);
    vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200 * ppm, 300 * ppm));

    const manager = docEl.editManager;
    manager.layoutEditMode = true;

    const f1 = pageEl.querySelector('#f1') as LayoutFrameElement;
    const f2 = pageEl.querySelector('#f2') as LayoutFrameElement;
    const fRot = pageEl.querySelector('#f-rot') as LayoutFrameElement;

    // 1. 다중 선택(f1 + f2) 드래그 이동: union = [20..80] (width=60, center=50)
    //    dx = +29.5mm -> f1=49.5 (left=49.5가 가이드 50에 스냅!)
    //    union delta (+30mm)가 f1·f2 모두에 동일 적용되어 상대 간격(40mm)이 보존되어야 한다
    manager.selectLayout(f1);
    manager._setMultiSelect(true);
    manager.selectLayout(f2);
    manager._setMultiSelect(false);

    const ctrl = (manager as unknown as {
      _layoutEditController: {
        _computeMultiSelectUnionSnapDelta: (
          anchor: LayoutFrameElement,
          targets: LayoutFrameElement[],
          dxPx: number,
          dyPx: number,
          state: { shiftKey: boolean; lockAxis: null },
        ) => { deltaLeft: number; deltaTop: number } | null;
        _computeNewSize: (
          frame: LayoutFrameElement,
          state: {
            handle: 'se';
            startLeft: number;
            startTop: number;
            startWidth: number;
            startHeight: number;
            shiftKey: boolean;
            isResizing: boolean;
          },
          dxPx: number,
          dyPx: number,
        ) => { left: number; top: number; width: number; height: number };
      };
    })._layoutEditController;

    const unionDelta = ctrl._computeMultiSelectUnionSnapDelta(
      f1,
      [f1, f2],
      29.5 * ppm,
      0,
      { shiftKey: false, lockAxis: null },
    );
    expect(unionDelta).not.toBeNull();
    expect(unionDelta!.deltaLeft).toBeCloseTo(30, 3);
    expect(unionDelta!.deltaTop).toBeCloseTo(0, 3);

    // 2. 회전 프레임 리사이즈 스냅 (_computeNewSize):
    //    fRot (rotation=45) se 핸들 + Shift 비례 유지 시 가이드 x=144에 AABB maxX가 정확히 정렬되고,
    //    비율(1.5)과 고정 대각 코너(nw) 및 [data-smart-guides]가 정합해야 한다
    const startSpin = rotationAboutCenterTransform(45, 30 / 2, 20 / 2);
    const startFixedCorner = applyTransform(
      composeTransform(translationTransform(100, 100), startSpin),
      0,
      0,
    );
    const resizedRot = ctrl._computeNewSize(
      fRot,
      {
        handle: 'se',
        startLeft: 100,
        startTop: 100,
        startWidth: 30,
        startHeight: 20,
        shiftKey: true,
        isResizing: true,
      },
      15 * ppm,
      10 * ppm,
    );
    const snappedLocal = composeTransform(
      translationTransform(resizedRot.left, resizedRot.top),
      rotationAboutCenterTransform(45, resizedRot.width / 2, resizedRot.height / 2),
    );
    const snappedAabb = rotatedAabb(snappedLocal, {
      absLeft: 0,
      absTop: 0,
      absWidth: resizedRot.width,
      absHeight: resizedRot.height,
    });
    const fixedAfter = applyTransform(snappedLocal, 0, 0);
    expect(resizedRot.width / resizedRot.height).toBeCloseTo(30 / 20, 4);
    expect(snappedAabb.absLeft + snappedAabb.absWidth).toBeCloseTo(144, 4);
    expect(fixedAfter.x).toBeCloseTo(startFixedCorner.x, 4);
    expect(fixedAfter.y).toBeCloseTo(startFixedCorner.y, 4);
    const smartGuideSvg = pageEl.shadowRoot!.querySelector('svg[data-smart-guides]');
    expect(smartGuideSvg?.querySelectorAll('line').length).toBeGreaterThanOrEqual(1);

    docEl.remove();
  });

  it('LayoutEditController drives real mousedown -> mousemove -> mouseup to snap and emit layoutMove', () => {
    stubFontLoaderReady();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = {
      width: 200,
      height: 300,
      columns: 2,
      gap: 10,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [
        makePageData('p-mouse-1', {
          guides: [{ id: 'gx1', axis: 'x', offsetMm: 60 }],
          children: [
            { id: 'fm1', type: 'frame', position: 'absolute', left: 20, top: 20, width: 20, height: 20, zIndex: 1 },
          ],
        }),
      ],
    };

    const pageEl = docEl.items[0]!;
    const ppm = 2;
    vi.spyOn(pageEl, 'ppm', 'get').mockReturnValue(ppm);
    vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200 * ppm, 300 * ppm));

    const manager = docEl.editManager;
    manager.layoutEditMode = true;
    const fm1 = pageEl.querySelector('#fm1') as LayoutFrameElement;
    vi.spyOn(fm1, 'getBoundingClientRect').mockReturnValue(new DOMRect(20 * ppm, 20 * ppm, 20 * ppm, 20 * ppm));

    const moves: Array<{ left: number; top: number; canceled: boolean }> = [];
    manager.addEventListener('layoutMove', (ev) => {
      moves.push({ left: ev.left ?? -1, top: ev.top ?? -1, canceled: !!ev.canceled });
    });

    // mousedown (start at 25mm, 25mm) -> mousemove (+39.5mm -> left=59.5mm -> 가이드 60mm에 스냅) -> mouseup
    fm1.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 25 * ppm, clientY: 25 * ppm }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: (25 + 39.5) * ppm, clientY: 25 * ppm }));
    document.dispatchEvent(new MouseEvent('mouseup', { clientX: (25 + 39.5) * ppm, clientY: 25 * ppm }));

    expect(moves).toHaveLength(1);
    expect(moves[0]!.canceled).toBe(false);
    expect(moves[0]!.left).toBeCloseTo(60, 3);
    expect(fm1.left).toBeCloseTo(60, 3);

    docEl.remove();
  });

  it('does not create an orphaned page EditManager or marquee rect during insert-mode drag', () => {
    stubFontLoaderReady();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = {
      width: 200,
      height: 300,
      columns: 2,
      gap: 10,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [
        makePageData('p-ins-no-marquee', {
          guides: [{ id: 'gx1', axis: 'x', offsetMm: 50 }],
        }),
      ],
    };

    const pageEl = docEl.items[0]!;
    const appended = docEl.appendChildData(makePageData('p-ins-appended'));
    expect((pageEl as unknown as { _editManager: unknown })._editManager).toBeNull();
    expect((appended as unknown as { _editManager: unknown })._editManager).toBeNull();
    expect(pageEl.editManager).toBe(docEl.editManager);

    const ppm = 2;
    vi.spyOn(pageEl, 'ppm', 'get').mockReturnValue(ppm);
    vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200 * ppm, 300 * ppm));

    const manager = docEl.editManager;
    manager.insertMode = { type: 'frame', position: 'absolute' };

    pageEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 20 * ppm, clientY: 20 * ppm }));
    window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 60 * ppm, clientY: 60 * ppm }));
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 60 * ppm, clientY: 60 * ppm }));

    expect(document.querySelector('.layout-marquee-rect')).toBeNull();

    window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 60 * ppm, clientY: 60 * ppm }));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 60 * ppm, clientY: 60 * ppm }));
    expect(document.querySelector('.layout-marquee-rect')).toBeNull();

    docEl.remove();
  });

  it('toggles dynamic variable visual guides ([data-var-key] in DOM & paint key in Canvas) when visibleGuide changes', () => {
    stubFontLoaderReady();
    vi.spyOn(FontLoader.getInstance(), 'getFontFamily').mockReturnValue('sans-serif');
    const mockCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      fillRect: vi.fn(),
      fillText: vi.fn(),
      strokeText: vi.fn(),
      setLineDash: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      transform: vi.fn(),
      font: '',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      textBaseline: 'alphabetic',
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx as unknown as CanvasRenderingContext2D);
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = {
      width: 200,
      height: 300,
      columns: 2,
      gap: 10,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [
        makePageData('p-var-guide', {
          sectionName: '제1장',
          children: [
            {
              id: 'f-var',
              type: 'frame',
              position: 'absolute',
              left: 10,
              top: 10,
              width: 120,
              height: 20,
              children: {
                type: 'text-frame',
                id: 'tf-var',
                content: [
                  { content: '§', variable: 'sectionName' },
                  ' ',
                  { content: '#', variable: 'pageNumber' },
                ],
                column: [120],
                gap: [],
                paragraphStyle: {},
                textStyle: {},
              },
            },
          ],
        }),
      ],
    };

    const pageEl = docEl.items[0]!;
    const tfEl = pageEl.querySelector('x-layout-text-frame') as (HTMLElement & {
      renderMode: 'dom' | 'canvas';
      render: () => void;
    }) | null;
    expect(tfEl).not.toBeNull();

    // 1. DOM 모드: visibleGuide = true → div[data-var-key] 생성, false → 즉시 제거, true → 복원
    tfEl!.renderMode = 'dom';
    tfEl!.render();
    const colEl = tfEl!.querySelector('x-layout-column');
    expect(colEl).not.toBeNull();
    expect(colEl!.shadowRoot!.querySelectorAll('div[data-var-key]').length).toBeGreaterThanOrEqual(2);

    docEl.visibleGuide = false;
    expect(colEl!.shadowRoot!.querySelectorAll('div[data-var-key]')).toHaveLength(0);

    docEl.visibleGuide = true;
    expect(colEl!.shadowRoot!.querySelectorAll('div[data-var-key]').length).toBeGreaterThanOrEqual(2);

    // 2. Canvas 모드: visibleGuide 토글 시 paint() 스킵 키가 :1 / :0으로 전환되고 가이드 드로잉이 켜고 꺼진다
    mockCtx.fillRect.mockClear();
    mockCtx.stroke.mockClear();
    tfEl!.renderMode = 'canvas';
    tfEl!.render();
    const canvasEl = tfEl!.querySelector('x-layout-canvas') as (HTMLElement & {
      _lastPaintKey?: string;
      paint: () => void;
    }) | null;
    expect(canvasEl).not.toBeNull();
    expect(canvasEl!._lastPaintKey).toMatch(/:1:r\d+$/);
    expect(mockCtx.fillRect).toHaveBeenCalled();
    expect(mockCtx.stroke).toHaveBeenCalled();

    mockCtx.fillRect.mockClear();
    mockCtx.stroke.mockClear();
    docEl.visibleGuide = false;
    expect(canvasEl!._lastPaintKey).toMatch(/:0:r\d+$/);
    expect(mockCtx.fillRect).not.toHaveBeenCalled();
    expect(mockCtx.stroke).not.toHaveBeenCalled();

    docEl.remove();
  });
});

describe('insertPreview — 드래그 중 크기 = 만들어진 크기', () => {
  const PPM = 2;
  const PAGE_ORIGIN_PX = 100;
  const toPx = (mm: number): number => PAGE_ORIGIN_PX + mm * PPM;

  const setup = (mode: InsertMode, pageCount = 1, trackPreview = true) => {
    stubFontLoaderReady();
    const docEl = new LayoutDocumentElement();
    docEl.crossPageSpan = pageCount > 1;
    document.body.appendChild(docEl);
    docEl.data = {
      width: 200,
      height: 300,
      ...(pageCount > 1 && { spreadPages: 2, slotMode: 'positional' as const }),
      columns: 2,
      gap: 10,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: Array.from({ length: pageCount }, (_, i) => makePageData(`p-prev-${i}`)),
    };
    const pages = docEl.items;
    pages.forEach((page, i) => {
      vi.spyOn(page, 'ppm', 'get').mockReturnValue(PPM);
      vi.spyOn(page, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(PAGE_ORIGIN_PX + i * 200 * PPM, PAGE_ORIGIN_PX, 200 * PPM, 300 * PPM),
      );
    });
    vi.spyOn(docEl, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(PAGE_ORIGIN_PX, PAGE_ORIGIN_PX, 200 * PPM * pageCount, 300 * PPM),
    );
    const manager = docEl.editManager;
    vi.spyOn(manager, 'resolvePageAtPoint').mockReturnValue(pages[0]!);
    (document as unknown as { elementsFromPoint: () => Element[] }).elementsFromPoint = () => [pages[0]!];

    const previews: Array<InsertPreviewDetail | null> = [];
    const inserted: LayoutFrameElement[] = [];
    if (trackPreview) manager.addEventListener('insertPreview', (ev) => previews.push(ev.insertPreviewDetail ?? null));
    manager.addEventListener('insert', (ev) => inserted.push(ev.element as LayoutFrameElement));
    const controller = new InsertController(docEl, manager);
    controller.setMode(mode);

    const at = (type: string, x: number, y: number, init: MouseEventInit = {}): MouseEvent =>
      new MouseEvent(type, { button: 0, clientX: toPx(x), clientY: toPx(y), ...init });
    return {
      previews,
      inserted,
      manager,
      controller,
      down: (x: number, y: number) => controller.startDrag(at('mousedown', x, y)),
      move: (x: number, y: number, init?: MouseEventInit) => document.dispatchEvent(at('mousemove', x, y, init)),
      up: (x: number, y: number) => document.dispatchEvent(at('mouseup', x, y)),
      dispose: () => {
        controller.destroy();
        docEl.remove();
      },
    };
  };

  it('absolute: mm 크기를 알리고 놓으면 같은 크기의 프레임과 null 1회로 끝난다', () => {
    const t = setup({ type: 'frame', position: 'absolute' });
    t.down(30, 40);
    t.move(75, 95);
    const last = t.previews.at(-1);
    expect(last).toEqual({ kind: 'rect', type: 'frame', position: 'absolute', widthMm: 45, heightMm: 55 });
    t.up(75, 95);
    expect(t.previews.filter((p) => p === null)).toHaveLength(1);
    expect(t.previews.at(-1)).toBeNull();
    expect(t.inserted[0]).toMatchObject({ absWidth: 45, absHeight: 55 });
    t.dispose();
  });

  it('static: 그리드에 맞춘 크기가 만들어진 프레임의 absWidth/absHeight와 같다', () => {
    const t = setup({ type: 'frame', position: 'static' });
    t.down(12, 12);
    t.move(90, 58);
    const last = t.previews.at(-1);
    t.up(90, 58);
    const frame = t.inserted[0]!;
    if (last?.kind !== 'rect') throw new Error('rect preview expected');
    expect(last.grid).toEqual({ columns: frame.width, lines: frame.height });
    expect(last.widthMm).toBeCloseTo(85, 5);
    expect(last.widthMm).toBeCloseTo(frame.absWidth, 5);
    expect(last.heightMm).toBeCloseTo(frame.absHeight, 5);
    t.dispose();
  });

  it('line: 길이와 각도를 알리고 Shift 제약을 반영한다', () => {
    const t = setup({ type: 'line', position: 'absolute' });
    t.down(40, 40);
    t.move(70, 80);
    expect(t.previews.at(-1)).toMatchObject({ kind: 'line', lengthMm: 50, angleDeg: 53.13 });
    t.move(80, 42, { shiftKey: true });
    expect(t.previews.at(-1)).toMatchObject({ kind: 'line', angleDeg: 0 });
    t.dispose();
  });

  it('임계값 미만이면 알리지 않고, ESC 취소는 null로 끝난다', () => {
    const t = setup({ type: 'frame', position: 'absolute' });
    t.down(30, 40);
    t.move(30.5, 40.5);
    expect(t.previews).toEqual([]);
    t.move(60, 60);
    expect(t.previews.at(-1)).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(t.previews.at(-1)).toBeNull();
    expect(t.inserted).toEqual([]);
    t.dispose();
  });

  it.each(['absolute', 'static'] as const)('면 걸침 %s: 걸친 전체 크기가 만들어진 프레임과 같다', (position) => {
    const t = setup({ type: 'frame', position }, 2);
    t.down(120, 50);
    t.move(285, 100);
    const last = t.previews.at(-1);
    t.up(285, 100);
    const frame = t.inserted[0]!;
    if (last?.kind !== 'rect') throw new Error('rect preview expected');
    expect(frame.engine?.crossPageSpan).not.toBeNull();
    expect(last.widthMm).toBeGreaterThan(80);
    expect(last.widthMm).toBeCloseTo(frame.absWidth, 5);
    expect(last.heightMm).toBeCloseTo(frame.absHeight, 5);
    t.dispose();
  });

  it('면 걸침 드래그 후 1px 이하로 되돌리면 오래된 걸침 프리뷰를 지운다', () => {
    const t = setup({ type: 'frame', position: 'absolute' }, 2);
    t.down(120, 50);
    t.move(285, 100);
    expect(t.previews.at(-1)).not.toBeNull();
    t.move(120.2, 50.2);
    expect(t.previews.at(-1)).toBeNull();
    t.up(120.2, 50.2);
    expect(t.inserted).toEqual([]);
    t.dispose();
  });

  it('static: 컨테이너 하단 근처에서 contentHeight로 클램프된 높이가 결과 absHeight와 같다', () => {
    stubFontLoaderReady();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = {
      width: 200,
      height: 12,
      paddingTop: 4,
      paddingBottom: 4,
      paddingLeft: 0,
      paddingRight: 0,
      columns: 2,
      gap: 10,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [makePageData('p-clamp', { height: 12, paddingTop: 4, paddingBottom: 4 })],
    };
    const page = docEl.items[0]!;
    vi.spyOn(page, 'ppm', 'get').mockReturnValue(PPM);
    vi.spyOn(page, 'getBoundingClientRect').mockReturnValue(new DOMRect(PAGE_ORIGIN_PX, PAGE_ORIGIN_PX, 200 * PPM, 12 * PPM));
    vi.spyOn(docEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(PAGE_ORIGIN_PX, PAGE_ORIGIN_PX, 200 * PPM, 12 * PPM));
    const manager = docEl.editManager;
    vi.spyOn(manager, 'resolvePageAtPoint').mockReturnValue(page);
    (document as unknown as { elementsFromPoint: () => Element[] }).elementsFromPoint = () => [page];

    const previews: Array<InsertPreviewDetail | null> = [];
    const inserted: LayoutFrameElement[] = [];
    manager.addEventListener('insertPreview', (ev) => previews.push(ev.insertPreviewDetail ?? null));
    manager.addEventListener('insert', (ev) => inserted.push(ev.element as LayoutFrameElement));
    const controller = new InsertController(docEl, manager);
    controller.setMode({ type: 'frame', position: 'static' });
    const at = (type: string, x: number, y: number): MouseEvent =>
      new MouseEvent(type, { button: 0, clientX: toPx(x), clientY: toPx(y) });
    controller.startDrag(at('mousedown', 5, 4));
    document.dispatchEvent(at('mousemove', 90, 12));
    const last = previews.at(-1);
    document.dispatchEvent(at('mouseup', 90, 12));
    const frame = inserted[0]!;
    if (last?.kind !== 'rect') throw new Error('rect preview expected');
    expect(last.heightMm).toBeCloseTo(frame.absHeight, 5);
    expect(last.heightMm).toBeLessThanOrEqual(4);
    controller.destroy();
    docEl.remove();
  });

  it('insertPreview 구독자가 없으면 크기 계산을 건너뛰고, 생기면 계산한다', () => {
    const t = setup({ type: 'frame', position: 'absolute' }, 1, false);
    const computeSpy = vi.spyOn(
      t.controller as unknown as { _computeInsertPreview: () => InsertPreviewDetail | null },
      '_computeInsertPreview',
    );
    t.down(30, 40);
    t.move(75, 95);
    expect(computeSpy).not.toHaveBeenCalled();
    // 구독자를 붙이면 다음 이동부터 계산한다.
    t.manager.addEventListener('insertPreview', () => {});
    t.move(80, 100);
    expect(computeSpy).toHaveBeenCalled();
    t.dispose();
    computeSpy.mockRestore();
  });
});
