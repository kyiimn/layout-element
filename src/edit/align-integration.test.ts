// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LayoutDocumentElement } from '@/components/layout/document.element';
import { LayoutFrameElement } from '@/components/layout/frame.element';
import '@/components/layout/canvas.element';
import '@/components/layout/column.element';
import { FontLoader } from '@/resource/font-loader';
import type { DocumentData, FrameData, LockupData } from '@/types';
import type { AlignChangeEventDetail } from '@/types/edit';

/**
 * 절대 배치 프레임 데이터를 만든다.
 *
 * @param id - 프레임 id
 * @param left - 좌상단 X (mm)
 * @param top - 좌상단 Y (mm)
 * @param width - 너비 (mm)
 * @param height - 높이 (mm)
 * @returns FrameData
 * @throws 없음
 */
const absFrame = (id: string, left: number, top: number, width: number, height: number): FrameData => ({
  type: 'frame',
  id,
  left,
  top,
  width,
  height,
  position: 'absolute',
});

/**
 * jsdom 환경을 초기화한다 (CSSStyleSheet 심 포함).
 *
 * @returns 없음
 * @throws 없음
 */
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
    if (this.style?.width === '100mm') return new DOMRect(0, 0, 200, 10);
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

/**
 * 절대 프레임 3개가 있는 단일 페이지 문서를 만든다.
 *
 * @param frames - 페이지 자식
 * @param lockups - lockup 레지스트리 (선택)
 * @returns 문서 요소
 * @throws 없음
 */
const setupDoc = (frames: FrameData[], lockups?: LockupData[]): LayoutDocumentElement => {
  const docEl = new LayoutDocumentElement();
  document.body.appendChild(docEl);
  const data: DocumentData = {
    width: 200,
    height: 300,
    columns: 4,
    gap: 10,
    paragraphStyle: { lineGap: 1.25 },
    textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
    pages: [{
      id: 'p1',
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
      children: frames,
    }],
    ...(lockups === undefined ? {} : { lockups }),
  };
  docEl.data = data;
  return docEl;
};

describe('EditManager align/distribute', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('aligns multiple absolute frames and dispatches alignChange exactly once', () => {
    stubDomEnvironment();
    const docEl = setupDoc([
      absFrame('a', 10, 10, 20, 10),
      absFrame('b', 50, 40, 20, 10),
      absFrame('c', 90, 10, 20, 10),
    ]);
    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    const a = docEl.querySelector('#a') as LayoutFrameElement;
    const b = docEl.querySelector('#b') as LayoutFrameElement;
    const c = docEl.querySelector('#c') as LayoutFrameElement;
    manager.selectLayout([a, b, c]);

    const events: AlignChangeEventDetail[] = [];
    manager.addEventListener('alignChange', e => { if (e.alignDetail) events.push(e.alignDetail); });

    const result = manager.alignSelectedLayouts('left');
    expect(result).toBe(true);
    expect(events).toHaveLength(1);
    expect(a.left).toBeCloseTo(10, 4);
    expect(b.left).toBeCloseTo(10, 4);
    expect(c.left).toBeCloseTo(10, 4);
  });

  it('returns false and dispatches no event on no-op align', () => {
    stubDomEnvironment();
    const docEl = setupDoc([
      absFrame('a', 10, 10, 20, 10),
      absFrame('b', 10, 40, 20, 10),
    ]);
    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    manager.selectLayout([docEl.querySelector('#a') as LayoutFrameElement, docEl.querySelector('#b') as LayoutFrameElement]);

    let count = 0;
    manager.addEventListener('alignChange', () => { count += 1; });

    const result = manager.alignSelectedLayouts('left');
    expect(result).toBe(false);
    expect(count).toBe(0);
  });

  it('single frame with auto reference falls back to margin', () => {
    stubDomEnvironment();
    const docEl = setupDoc([absFrame('a', 50, 20, 20, 10)]);
    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    const a = docEl.querySelector('#a') as LayoutFrameElement;
    manager.selectLayout([a]);

    expect(manager.alignSelectedLayouts('left')).toBe(true);
    // page paddingLeft = 10 → margin box left edge = 10
    expect(a.left).toBeCloseTo(10, 4);
  });

  it('setAlignKeyObject assigns data-align-key-object and auto-clears on selection shrink', () => {
    stubDomEnvironment();
    const docEl = setupDoc([
      absFrame('a', 10, 10, 20, 10),
      absFrame('b', 50, 40, 20, 10),
    ]);
    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    const a = docEl.querySelector('#a') as LayoutFrameElement;
    const b = docEl.querySelector('#b') as LayoutFrameElement;
    manager.selectLayout([a, b]);

    expect(manager.setAlignKeyObject('a')).toBe(true);
    expect(a.hasAttribute('data-align-key-object')).toBe(true);
    expect(b.hasAttribute('data-align-key-object')).toBe(false);
    expect(manager.alignKeyObjectId).toBe('a');

    // shrink selection to one frame → auto clear
    manager.selectLayout([a]);
    expect(manager.alignKeyObjectId).toBeNull();
    expect(a.hasAttribute('data-align-key-object')).toBe(false);
  });

  it('rejects partial lockup selection', () => {
    stubDomEnvironment();
    const lockups: LockupData[] = [{ uid: 'lu-1', parentId: 'p1', memberIds: ['a', 'b'] }];
    const docEl = setupDoc([
      { ...absFrame('a', 10, 10, 20, 10), lockupId: 'lu-1' },
      { ...absFrame('b', 50, 10, 20, 10), lockupId: 'lu-1' },
      absFrame('c', 90, 10, 20, 10),
    ], lockups);
    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    // select only one lockup member + an independent frame → partial lockup
    manager.selectLayout([docEl.querySelector('#a') as LayoutFrameElement, docEl.querySelector('#c') as LayoutFrameElement]);

    expect(manager.alignSelectedLayouts('left')).toBe(false);
  });

  it('moves a full lockup as a single unit (union preserved)', () => {
    stubDomEnvironment();
    const lockups: LockupData[] = [{ uid: 'lu-1', parentId: 'p1', memberIds: ['a', 'b'] }];
    const docEl = setupDoc([
      { ...absFrame('a', 10, 10, 20, 10), lockupId: 'lu-1' },
      { ...absFrame('b', 50, 10, 20, 10), lockupId: 'lu-1' },
      absFrame('c', 100, 10, 20, 10),
    ], lockups);
    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    const a = docEl.querySelector('#a') as LayoutFrameElement;
    const b = docEl.querySelector('#b') as LayoutFrameElement;
    const c = docEl.querySelector('#c') as LayoutFrameElement;
    manager.selectLayout([a, b, c]);

    // lockup (a+b) is 1 unit, c is another → align 'left' to selection (union left = 10)
    expect(manager.alignSelectedLayouts('left')).toBe(true);
    // lockup union left already at 10, so a/b unchanged relative; c moves to 10
    expect(c.left).toBeCloseTo(10, 4);
    // internal relative offset of lockup preserved
    expect(b.left - a.left).toBeCloseTo(40, 4);
  });

  it('distributeSelectedLayouts applies fixed spacing', () => {
    stubDomEnvironment();
    const docEl = setupDoc([
      absFrame('a', 10, 10, 10, 10),
      absFrame('b', 60, 10, 10, 10),
    ]);
    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    const a = docEl.querySelector('#a') as LayoutFrameElement;
    const b = docEl.querySelector('#b') as LayoutFrameElement;
    manager.selectLayout([a, b]);

    expect(manager.distributeSelectedLayouts('space-x', { reference: 'auto', spacingMm: 5 })).toBe(true);
    expect(a.left).toBeCloseTo(10, 4);
    expect(b.left).toBeCloseTo(25, 4);
  });

  it('aligns using the rotated AABB (rotation honored in DOM path)', () => {
    stubDomEnvironment();
    const docEl = setupDoc([
      { ...absFrame('a', 10, 10, 20, 10), rotation: 90 },
      absFrame('b', 50, 40, 20, 10),
    ]);
    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    const a = docEl.querySelector('#a') as LayoutFrameElement;
    const b = docEl.querySelector('#b') as LayoutFrameElement;
    manager.selectLayout([a, b]);

    expect(manager.alignSelectedLayouts('left')).toBe(true);
    // a(90° 회전)의 외접 AABB left = 15 → b가 15로 이동 (회전 무시 시 10으로 오답)
    expect(b.left).toBeCloseTo(15, 3);
    void a;
  });

  it('alignSelectedLayouts with spread reference works (Full Commit Path)', () => {
    stubDomEnvironment();
    const docEl = setupDoc([
      absFrame('a', 30, 10, 20, 10),
      absFrame('b', 60, 40, 20, 10),
    ]);
    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    const a = docEl.querySelector('#a') as LayoutFrameElement;
    const b = docEl.querySelector('#b') as LayoutFrameElement;
    manager.selectLayout([a, b]);

    // spread(단일 페이지) → 페이지 트림 박스(left 0) 기준 → left 0으로 이동
    expect(manager.alignSelectedLayouts('left', { reference: 'spread' })).toBe(true);
    expect(a.left).toBeCloseTo(0, 3);
    expect(b.left).toBeCloseTo(0, 3);
  });

  it('alignSelectedLayouts with convert-absolute converts static to absolute', () => {
    stubDomEnvironment();
    const docEl = setupDoc([
      { type: 'frame', id: 's', left: 1, top: 0, width: 2, height: 2 },
    ]);
    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    const s = docEl.querySelector('#s') as LayoutFrameElement;
    manager.selectLayout([s]);

    expect(manager.alignSelectedLayouts('left', { reference: 'auto', staticPolicy: 'convert-absolute' })).toBe(true);
    // static → absolute 전환 후 left(mm)로 정렬
    expect(s.position).toBe('absolute');
  });

  it('alignFrames expands a partial lockup member id to the full lockup', () => {
    stubDomEnvironment();
    const lockups: LockupData[] = [{ uid: 'lu-1', parentId: 'p1', memberIds: ['a', 'b'] }];
    const docEl = setupDoc([
      { ...absFrame('a', 10, 10, 20, 10), lockupId: 'lu-1' },
      { ...absFrame('b', 50, 10, 20, 10), lockupId: 'lu-1' },
      absFrame('c', 90, 10, 20, 10),
    ], lockups);
    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    const a = docEl.querySelector('#a') as LayoutFrameElement;
    const b = docEl.querySelector('#b') as LayoutFrameElement;
    const c = docEl.querySelector('#c') as LayoutFrameElement;
    manager.selectLayout([a, b, c]);

    // lockup 멤버 하나('a')만 ID로 전달해도 전체 lockup으로 확장되어 정렬된다.
    expect(manager.alignFrames(['a', 'c'], 'left')).toBe(true);
    // c가 lockup 유니온(left 10)으로 정렬, lockup 내부 상대 오프셋 보존
    expect(c.left).toBeCloseTo(10, 3);
    expect(b.left - a.left).toBeCloseTo(40, 3);
  });

  it('nested selection (parent + child) moves only parent via getTopLevelDragTargets', () => {
    stubDomEnvironment();
    const docEl = setupDoc([
      {
        ...absFrame('parent', 50, 20, 80, 60),
        children: [absFrame('child', 10, 10, 20, 10)],
      },
      absFrame('other', 10, 20, 20, 10),
    ]);
    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    const parent = docEl.querySelector('#parent') as LayoutFrameElement;
    const child = docEl.querySelector('#child') as LayoutFrameElement;
    const other = docEl.querySelector('#other') as LayoutFrameElement;
    manager.selectLayout([parent, child, other]);

    expect(manager.alignSelectedLayouts('left')).toBe(true);
    // parent moves to left=10, child stays at local left=10
    expect(parent.left).toBeCloseTo(10, 3);
    expect(child.left).toBeCloseTo(10, 3);
  });

  it('reparents frames across spread pages on DOM Full Commit Path', () => {
    stubDomEnvironment();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = {
      width: 200,
      height: 300,
      columns: 4,
      gap: 10,
      spreadPages: 2,
      slotMode: 'positional',
      paragraphStyle: { lineGap: 1.25 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      pages: [
        { id: 'p1', pageNumber: 1, width: 200, height: 300, columns: 4, gap: 10, paragraphStyle: { lineGap: 1.25 }, textStyle: { fontFamily: 'sans-serif', fontSize: 4 }, children: [absFrame('a', 10, 10, 20, 10)] },
        { id: 'p2', pageNumber: 2, width: 200, height: 300, columns: 4, gap: 10, paragraphStyle: { lineGap: 1.25 }, textStyle: { fontFamily: 'sans-serif', fontSize: 4 }, children: [absFrame('b', 20, 10, 20, 10)] },
      ],
    };
    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    const a = docEl.querySelector('#a') as LayoutFrameElement;
    const b = docEl.querySelector('#b') as LayoutFrameElement;
    manager.selectLayout([a, b]);

    // selection left = p1의 10mm → b가 p2에서 p1로 재부모됨
    expect(manager.alignSelectedLayouts('left', { reference: 'selection' })).toBe(true);
    const p1 = docEl.querySelector('#p1')!;
    const p2 = docEl.querySelector('#p2')!;
    expect(p1.querySelector('#b')).not.toBeNull();
    expect(p2.querySelector('#b')).toBeNull();
  });

  it('rejects non-page-direct frames in different containers (Full Commit guard)', () => {
    stubDomEnvironment();
    const docEl = setupDoc([
      {
        ...absFrame('containerA', 20, 10, 60, 40),
        children: [absFrame('nestedA', 5, 5, 15, 10)],
      },
      {
        ...absFrame('containerB', 20, 70, 60, 40),
        children: [absFrame('nestedB', 5, 5, 15, 10)],
      },
    ]);
    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    const nestedA = docEl.querySelector('#nestedA') as LayoutFrameElement;
    const nestedB = docEl.querySelector('#nestedB') as LayoutFrameElement;

    let count = 0;
    manager.addEventListener('alignChange', () => { count += 1; });

    // 서로 다른 컨테이너의 중첩 프레임은 Full Commit Path(페이지 직계 전용)를
    // 탈 수 없으므로 조기 거부 — 조용한 실패나 잘못된 재부모 없이 false를 반환한다.
    expect(manager.alignFrames(['nestedA', 'nestedB'], 'left')).toBe(false);
    expect(count).toBe(0);
    expect(nestedA.parentElement?.getAttribute('id')).toBe('containerA');
    expect(nestedB.parentElement?.getAttribute('id')).toBe('containerB');
  });

  it('rejects setAlignKeyObject when id is not in current selection', () => {
    stubDomEnvironment();
    const docEl = setupDoc([absFrame('a', 20, 20, 20, 10), absFrame('b', 60, 40, 20, 10), absFrame('c', 90, 40, 20, 10)]);
    const manager = docEl.editManager!;
    manager.layoutEditMode = { type: 'move' };
    const a = docEl.querySelector('#a') as LayoutFrameElement;
    const b = docEl.querySelector('#b') as LayoutFrameElement;
    manager.selectLayout([a, b]);

    expect(manager.setAlignKeyObject('c')).toBe(false);
    expect(manager.alignKeyObjectId).toBeNull();
    expect(manager.setAlignKeyObject('a')).toBe(true);
    expect(manager.alignKeyObjectId).toBe('a');
  });
});
