// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LayoutDocumentElement } from '@/components/layout/document.element';
import { LayoutFrameElement } from '@/components/layout/frame.element';
import { LayoutPageElement } from '@/components/layout/page.element';
import { LayoutTextFrameElement } from '@/components/layout/text-frame.element';
import '@/components/layout/canvas.element';
import '@/components/layout/column.element';
import { FontLoader } from '@/resource/font-loader';
import type { DocumentData, PageData } from '@/types';

const makePageData = (id: string, children: PageData['children'] = []): PageData => ({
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
  children,
});

const stubDomEnvironment = (): void => {
  const fl = FontLoader.getInstance();
  vi.spyOn(fl, 'ready', 'get').mockReturnValue(true);
  vi.spyOn(fl, 'getParsedFont').mockReturnValue(null);
  vi.spyOn(fl, 'getFontFamily').mockReturnValue('sans-serif');
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  (document as unknown as { elementsFromPoint: () => Element[] }).elementsFromPoint = () => [];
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

describe('Drag & Resize ESC overlap restoration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('restores overlapped sibling text-frame when non-spanning move is canceled with Escape', async () => {
    stubDomEnvironment();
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
        makePageData('p1', [
          {
            type: 'frame',
            id: 'text-box',
            position: 'absolute',
            left: 100,
            top: 20,
            width: 60,
            height: 60,
            zIndex: 1,
            children: {
              type: 'text-frame',
              id: 'tf1',
              content: '가나다라마바사아자차카타파하 가나다라마바사아자차카타파하',
              zIndex: 1,
            },
          },
          {
            type: 'frame',
            id: 'mover',
            position: 'absolute',
            left: 20,
            top: 20,
            width: 40,
            height: 40,
            zIndex: 10,
            children: [],
          },
        ]),
      ],
    };

    const pageEl = docEl.items[0]!;
    const ppm = 2;
    vi.spyOn(pageEl, 'ppm', 'get').mockReturnValue(ppm);
    vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200 * ppm, 300 * ppm));

    const manager = docEl.editManager;
    manager.layoutEditMode = true;
    const mover = pageEl.querySelector('#mover') as LayoutFrameElement;
    const tf = pageEl.querySelector('#tf1') as LayoutTextFrameElement;
    vi.spyOn(mover, 'getBoundingClientRect').mockReturnValue(new DOMRect(20 * ppm, 20 * ppm, 40 * ppm, 40 * ppm));

    expect(tf.model?.data.overlayEngines).toHaveLength(0);

    // 드래그 시작(left=20) -> text-box(left=100..160) 위로 이동(+90mm -> left=110)
    mover.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 30 * ppm, clientY: 30 * ppm }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: (30 + 90) * ppm, clientY: 30 * ppm }));
    await flushRaf();
    await flushRaf();

    expect(mover.left).toBeCloseTo(110, 3);
    expect(tf.model?.data.overlayEngines).toHaveLength(1);

    // ESC 취소 -> mover 원위치 + text-frame 오버랩 복원
    const rerenderSpy = vi.spyOn(tf, 'markStructureChangedAndFlushRender');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

    expect(mover.left).toBeCloseTo(20, 3);
    expect(rerenderSpy).toHaveBeenCalled();
    expect(tf.model?.data.overlayEngines).toHaveLength(0);
    expect((mover as unknown as { _dragAffectedTextFrames: unknown })._dragAffectedTextFrames).toBeNull();
  });

  it('restores overlapped sibling text-frame when non-spanning resize is canceled with Escape', async () => {
    stubDomEnvironment();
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
        makePageData('p1', [
          {
            type: 'frame',
            id: 'text-box',
            position: 'absolute',
            left: 100,
            top: 20,
            width: 60,
            height: 60,
            zIndex: 1,
            children: {
              type: 'text-frame',
              id: 'tf1',
              content: '가나다라마바사아자차카타파하 가나다라마바사아자차카타파하',
              zIndex: 1,
            },
          },
          {
            type: 'frame',
            id: 'resizer',
            position: 'absolute',
            left: 20,
            top: 20,
            width: 40,
            height: 40,
            zIndex: 10,
            children: [],
          },
        ]),
      ],
    };

    const pageEl = docEl.items[0]!;
    const ppm = 2;
    vi.spyOn(pageEl, 'ppm', 'get').mockReturnValue(ppm);
    vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200 * ppm, 300 * ppm));

    const manager = docEl.editManager;
    manager.layoutEditMode = true;
    const resizer = pageEl.querySelector('#resizer') as LayoutFrameElement;
    const tf = pageEl.querySelector('#tf1') as LayoutTextFrameElement;
    // 선택 상태여야 리사이즈 핸들 mousedown이 동작한다
    resizer.setAttribute('selected', '');
    vi.spyOn(resizer, 'getBoundingClientRect').mockReturnValue(new DOMRect(20 * ppm, 20 * ppm, 40 * ppm, 40 * ppm));

    expect(tf.model?.data.overlayEngines).toHaveLength(0);

    // 우측 핸들(right=60*ppm)에서 +60mm 리사이즈 -> width=100 (left=20..120, text-box와 오버랩)
    const rightHandle = resizer.shadowRoot?.querySelector('.resize-handle[data-handle="right"]');
    expect(rightHandle).not.toBeNull();
    rightHandle!.dispatchEvent(new MouseEvent('mousedown', {
      bubbles: true,
      composed: true,
      cancelable: true,
      button: 0,
      clientX: 60 * ppm,
      clientY: 40 * ppm,
    }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: (60 + 60) * ppm, clientY: 40 * ppm }));
    await flushRaf();
    await flushRaf();

    expect(resizer.width).toBeCloseTo(100, 3);
    expect(tf.model?.data.overlayEngines).toHaveLength(1);

    // ESC 취소 -> resizer 원크기 + text-frame 오버랩 복원
    const rerenderSpy = vi.spyOn(tf, 'markStructureChangedAndFlushRender');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

    expect(resizer.width).toBeCloseTo(40, 3);
    expect(rerenderSpy).toHaveBeenCalled();
    expect(tf.model?.data.overlayEngines).toHaveLength(0);
  });

  it('restores foreign page text-frame overlap when cross-page span move is canceled with Escape', async () => {
    stubDomEnvironment();
    const docEl = new LayoutDocumentElement();
    docEl.crossPageSpan = true;
    document.body.appendChild(docEl);
    const docData: DocumentData = {
      width: 200,
      height: 300,
      spreadPages: 2,
      pageStart: 'left',
      columns: 2,
      gap: 10,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [
        makePageData('sp-1', [
          {
            type: 'frame',
            id: 'span-mover',
            position: 'absolute',
            left: 140,
            top: 20,
            width: 50,
            height: 40,
            zIndex: 10,
            children: [],
          },
        ]),
        makePageData('sp-2', [
          {
            type: 'frame',
            id: 'p2-text-box',
            position: 'absolute',
            left: 10,
            top: 20,
            width: 60,
            height: 60,
            zIndex: 1,
            children: {
              type: 'text-frame',
              id: 'tf2',
              content: '가나다라마바사아자차카타파하 가나다라마바사아자차카타파하',
              zIndex: 1,
            },
          },
        ]),
      ],
    };
    docEl.data = docData;

    const [p1, p2] = docEl.items as [LayoutPageElement, LayoutPageElement];
    const ppm = 2;
    vi.spyOn(p1, 'ppm', 'get').mockReturnValue(ppm);
    vi.spyOn(p2, 'ppm', 'get').mockReturnValue(ppm);
    vi.spyOn(p1, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200 * ppm, 300 * ppm));
    vi.spyOn(p2, 'getBoundingClientRect').mockReturnValue(new DOMRect(200 * ppm, 0, 200 * ppm, 300 * ppm));
    vi.spyOn(docEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400 * ppm, 300 * ppm));

    const manager = docEl.editManager;
    manager.layoutEditMode = true;
    const mover = p1.querySelector('#span-mover') as LayoutFrameElement;
    const tf2 = p2.querySelector('#tf2') as LayoutTextFrameElement;
    vi.spyOn(mover, 'getBoundingClientRect').mockImplementation(() => {
      const l = parseFloat(mover.style.left || '140');
      const w = parseFloat(mover.style.width || '50');
      return new DOMRect(l * ppm, 20 * ppm, w * ppm, 40 * ppm);
    });

    expect(p2.engine?.foreignOverlays).toHaveLength(0);

    // p1(0..200mm)에서 p2(200..400mm) 경계를 넘도록 +50mm 드래그 -> 걸침 프리뷰 + p2 foreign overlay 발생
    mover.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 160 * ppm, clientY: 30 * ppm }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: (160 + 50) * ppm, clientY: 30 * ppm }));
    await flushRaf();

    expect((p2.engine?.foreignOverlays.length ?? 0) + (p2.engine?.transientOverlays.length ?? 0)).toBeGreaterThan(0);

    const tf2DragSpy = vi.spyOn(tf2, 'renderForDrag');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

    expect(p2.engine?.foreignOverlays).toHaveLength(0);
    expect(p2.engine?.transientOverlays).toHaveLength(0);
    expect(tf2.model?.data.overlayEngines).toHaveLength(0);
    expect(tf2DragSpy).toHaveBeenCalled();
  });

  it('updates owner-page and foreign-page text-frame overlap preview during right and left cross-page resize', async () => {
    stubDomEnvironment();
    const docEl = new LayoutDocumentElement();
    docEl.crossPageSpan = true;
    document.body.appendChild(docEl);
    const docData: DocumentData = {
      width: 200,
      height: 300,
      spreadPages: 2,
      pageStart: 'left',
      columns: 2,
      gap: 10,
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [
        makePageData('rp-1', [
          {
            type: 'frame',
            id: 'rp1-text-box',
            position: 'absolute',
            left: 120,
            top: 20,
            width: 70,
            height: 80,
            zIndex: 1,
            children: {
              type: 'text-frame',
              id: 'tf1',
              content: '가나다라마바사아자차카타파하 가나다라마바사아자차카타파하',
              zIndex: 1,
            },
          },
          {
            type: 'frame',
            id: 'p1-resizer',
            position: 'absolute',
            left: 140,
            top: 20,
            width: 30,
            height: 30,
            zIndex: 10,
            children: [],
          },
        ]),
        makePageData('rp-2', [
          {
            type: 'frame',
            id: 'rp2-text-box',
            position: 'absolute',
            left: 10,
            top: 20,
            width: 70,
            height: 80,
            zIndex: 1,
            children: {
              type: 'text-frame',
              id: 'tf2',
              content: '가나다라마바사아자차카타파하 가나다라마바사아자차카타파하',
              zIndex: 1,
            },
          },
          {
            type: 'frame',
            id: 'p2-resizer',
            position: 'absolute',
            left: 30,
            top: 20,
            width: 40,
            height: 30,
            zIndex: 10,
            children: [],
          },
        ]),
      ],
    };
    docEl.data = docData;

    const [p1, p2] = docEl.items as [LayoutPageElement, LayoutPageElement];
    const ppm = 2;
    vi.spyOn(p1, 'ppm', 'get').mockReturnValue(ppm);
    vi.spyOn(p2, 'ppm', 'get').mockReturnValue(ppm);
    vi.spyOn(p1, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200 * ppm, 300 * ppm));
    vi.spyOn(p2, 'getBoundingClientRect').mockReturnValue(new DOMRect(200 * ppm, 0, 200 * ppm, 300 * ppm));
    vi.spyOn(docEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400 * ppm, 300 * ppm));

    const manager = docEl.editManager;
    manager.layoutEditMode = true;
    const p1Resizer = p1.querySelector('#p1-resizer') as LayoutFrameElement;
    const p2Resizer = p2.querySelector('#p2-resizer') as LayoutFrameElement;
    const tf1 = p1.querySelector('#tf1') as LayoutTextFrameElement;
    const tf2 = p2.querySelector('#tf2') as LayoutTextFrameElement;

    // 1) 정방향(p1 -> p2) 우측/하단(se) 걸침 리사이즈: 소유 면(tf1)과 타 면(tf2) 모두 실시간 갱신
    p1Resizer.setAttribute('selected', '');
    vi.spyOn(p1Resizer, 'getBoundingClientRect').mockReturnValue(new DOMRect(140 * ppm, 20 * ppm, 30 * ppm, 30 * ppm));
    const seHandle = p1Resizer.shadowRoot?.querySelector('.resize-handle[data-handle="se"]');
    expect(seHandle).toBeTruthy();

    const tf1DragSpy = vi.spyOn(tf1, 'renderForDrag');
    const tf2DragSpy = vi.spyOn(tf2, 'renderForDrag');

    seHandle!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true, button: 0, clientX: 170 * ppm, clientY: 50 * ppm }));
    // 단일 면 내 리사이즈 선행(절대 모드 연속 mm 변경 -> _scheduleDragRerender 예약) 후 면 경계 진입
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 185 * ppm, clientY: 60 * ppm }));
    await flushRaf();
    expect(p1Resizer.model).toBe(p1Resizer.engine?.gridCalculator);

    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 250 * ppm, clientY: 70 * ppm }));
    await flushRaf();

    expect(p1Resizer.model).toBe(p1Resizer.engine?.gridCalculator);
    expect(p2.engine?.foreignOverlays.length ?? 0).toBeGreaterThan(0);
    expect(tf2.model?.data.overlayEngines.length ?? 0).toBeGreaterThan(0);
    expect(tf1DragSpy).toHaveBeenCalled();
    expect(tf2DragSpy).toHaveBeenCalled();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    p1Resizer.removeAttribute('selected');

    // 2) 역방향(p2 -> p1) 좌측 핸들 걸침 리사이즈(소유 면 전환): 새 논리 소유 면(tf1)과 물리 부모 면(tf2) 모두 실시간 회피
    tf1DragSpy.mockClear();
    tf2DragSpy.mockClear();
    p2Resizer.setAttribute('selected', '');
    vi.spyOn(p2Resizer, 'getBoundingClientRect').mockReturnValue(new DOMRect(230 * ppm, 20 * ppm, 40 * ppm, 30 * ppm));
    const leftHandle = p2Resizer.shadowRoot?.querySelector('.resize-handle[data-handle="left"]');
    expect(leftHandle).toBeTruthy();

    leftHandle!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true, button: 0, clientX: 230 * ppm, clientY: 35 * ppm }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 150 * ppm, clientY: 35 * ppm }));
    await flushRaf();

    expect(p1.engine?.foreignOverlays.length ?? 0).toBeGreaterThan(0);
    expect(p2.engine?.foreignOverlays.length ?? 0).toBeGreaterThan(0);
    expect(tf1.model?.data.overlayEngines.length ?? 0).toBeGreaterThan(0);
    expect(tf2.model?.data.overlayEngines.length ?? 0).toBeGreaterThan(0);
    expect(tf1DragSpy).toHaveBeenCalled();
    expect(tf2DragSpy).toHaveBeenCalled();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(p1.engine?.foreignOverlays).toHaveLength(0);
    expect(p2.engine?.foreignOverlays).toHaveLength(0);
  });
});
