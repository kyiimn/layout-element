// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import '@/components';
import { LayoutDocumentElement } from '@/components/layout/document.element';
import { LayoutFrameElement } from '@/components/layout/frame.element';
import { EditManager } from './edit-manager';
import { SelectionRange } from '@/types/edit/selection.type';
import { clearInlineStyleOverridesInRange, type RunMap } from './run-map';
import { ColorRegistry } from '@/resource/color-registry';
import { FontLoader } from '@/resource/font-loader';
import { mergeMasterCanvasData, createMasterPage } from '@/engine';
import type { DocumentData } from '@/types';

const ensureJsdomShims = (): void => {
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
              {
                set: (target, prop, value) => {
                  target[String(prop)] = String(value);
                  return true;
                },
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

const makeBaseDoc = (extra: Partial<DocumentData> = {}): DocumentData => ({
  id: 'doc-1',
  width: 210,
  height: 297,
  columns: 2,
  gap: 5,
  paddingTop: 15,
  paddingRight: 15,
  paddingBottom: 15,
  paddingLeft: 15,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
  styles: [
    {
      name: '본문',
      type: 'paragraph',
      textStyle: { fontSize: 4, color: 'K100' },
      paragraphStyle: { textAlign: 'left' },
    },
    {
      name: '강조',
      type: 'character',
      textStyle: { fontWeight: 700, color: 'brand' },
    },
  ],
  colors: {
    K100: { c: 0, m: 0, y: 0, k: 255 },
    brand: { c: 255, m: 0, y: 0, k: 0 },
  },
  pages: [
    {
      id: 'page-1',
      width: 210,
      height: 297,
      columns: 2,
      gap: 5,
      paddingTop: 15,
      paddingRight: 15,
      paddingBottom: 15,
      paddingLeft: 15,
      paragraphStyle: {},
      textStyle: {},
      children: [
        {
          id: 'frame-1',
          type: 'frame',
          position: 'absolute',
          left: 15,
          top: 15,
          width: 100,
          height: 50,
          zIndex: 0,
          children: {
            id: 'tf-1',
            type: 'text-frame',
            styleName: '본문',
            textStyle: { fontSize: 10 },
            paragraphStyle: { textAlign: 'center' },
            content: [
              { content: 'Hello ', textInlineStyle: { color: 'brand' }, characterStyleName: '강조' },
              { content: 'World', textInlineStyle: { fontSize: 12 } },
            ],
          },
        },
      ],
    },
  ],
  ...extra,
});

describe('WU-1: style-override-ops & ColorRegistry sync', () => {
  beforeEach(async () => {
    ensureJsdomShims();
    await ColorRegistry.getInstance().init({
      K100: { c: 0, m: 0, y: 0, k: 255 },
      brand: { c: 255, m: 0, y: 0, k: 0 },
    });
  });

  it('clearInlineStyleOverridesInRange preserves characterStyleName and variable while clearing inline style', () => {
    const runs: RunMap = [
      { start: 0, end: 5, style: { fontSize: 12, color: 'brand' }, characterStyleName: '강조' },
      { start: 5, end: 6, style: { fontWeight: 700 }, variable: 'pageNumber' },
      { start: 6, end: 11, style: { color: 'K100' } },
    ];
    const cleared = clearInlineStyleOverridesInRange(runs, 0, 11);
    expect(cleared).toHaveLength(3);
    expect(cleared[0]).toEqual({ start: 0, end: 5, style: {}, characterStyleName: '강조' });
    expect(cleared[1]).toEqual({ start: 5, end: 6, style: {}, variable: 'pageNumber' });
    expect(cleared[2]).toEqual({ start: 6, end: 11, style: {} });
  });

  it('EditManager.clearParagraphStyleOverrides clears frame & inline overrides in layout mode while preserving styleName and characterStyleName', () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    const frameEl = docEl.querySelector('#frame-1') as LayoutFrameElement;
    manager.selectLayout([frameEl]);

    const payloadBefore = manager.extractStyleOverrideForRedefine('paragraph');
    expect(payloadBefore).not.toBeNull();
    expect(payloadBefore?.styleName).toBe('본문');
    expect(payloadBefore?.textStylePatch).toEqual({ fontSize: 12 });
    expect(payloadBefore?.paragraphStylePatch).toEqual({ textAlign: 'center' });

    const ok = manager.clearParagraphStyleOverrides();
    expect(ok).toBe(true);

    const nextDoc = docEl.data;
    const tf = (nextDoc.pages?.[0]?.children?.[0]?.children) as {
      styleName?: string;
      textStyle?: Record<string, unknown>;
      paragraphStyle?: Record<string, unknown>;
      content?: Array<{ content: string; textInlineStyle?: Record<string, unknown>; characterStyleName?: string }>;
    };
    expect(tf.styleName).toBe('본문');
    expect(tf.textStyle ?? {}).toEqual({});
    expect(tf.paragraphStyle ?? {}).toEqual({});
    expect(Array.isArray(tf.content)).toBe(true);
    expect(tf.content?.[0]?.characterStyleName).toBe('강조');
    expect(tf.content?.[0]?.textInlineStyle ?? {}).toEqual({});
    expect(tf.content?.[1]?.textInlineStyle ?? {}).toEqual({});

    docEl.remove();
  });

  it('TextEditController clears only the focused block in multi-block paragraphs and supports character redefine extraction', () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    const multiBlockDoc = makeBaseDoc();
    multiBlockDoc.pages![0]!.children![0]!.children = {
      id: 'tf-1',
      type: 'text-frame',
      styleName: '본문',
      paragraphs: [
        { styleName: '본문', textStyle: { fontSize: 8 }, paragraphStyle: { textAlign: 'right' } },
        { styleName: '본문', textStyle: { fontSize: 12 }, paragraphStyle: { textAlign: 'center' } },
      ],
      content: [
        { content: 'First\n' },
        { content: 'Second', characterStyleName: '강조', textInlineStyle: { fontSize: 14 } },
      ],
    };
    docEl.data = multiBlockDoc;
    docEl.layout();

    const manager = new EditManager(docEl);
    const tfEl = docEl.querySelector('#tf-1') as unknown as { editController?: unknown };
    const focusedOk = manager.focusTextFrame(tfEl as never, { cursorOffset: 8 });
    expect(focusedOk).toBe(true);
    if (!manager.focusedController && tfEl.editController) {
      (manager as unknown as { _requestFocus: (c: unknown) => void })._requestFocus(tfEl.editController);
    }
    expect(manager.focusedController).not.toBeNull();

    const ok = manager.clearParagraphStyleOverrides();
    expect(ok).toBe(true);

    const tf = docEl.data.pages?.[0]?.children?.[0]?.children as {
      paragraphs?: Array<{ styleName?: string; textStyle?: Record<string, unknown>; paragraphStyle?: Record<string, unknown> }>;
      content?: Array<string | { content: string; characterStyleName?: string; textInlineStyle?: Record<string, unknown> }>;
    };
    // First block preserved, second block cleared
    expect(tf.paragraphs?.[0]?.textStyle).toEqual({ fontSize: 8 });
    expect(tf.paragraphs?.[0]?.paragraphStyle).toEqual({ textAlign: 'right' });
    expect(tf.paragraphs?.[1]?.textStyle).toBeUndefined();
    expect(tf.paragraphs?.[1]?.paragraphStyle).toBeUndefined();
    // characterStyleName on second line preserved, inline fontSize cleared
    const secondRun = tf.content?.find((r) => typeof r !== 'string' && r.content.includes('Second')) as
      | { content: string; characterStyleName?: string; textInlineStyle?: Record<string, unknown> }
      | undefined;
    expect(secondRun?.characterStyleName).toBe('강조');
    expect(secondRun?.textInlineStyle ?? {}).toEqual({});

    docEl.remove();
  });

  it('updateStyleResources updates ColorRegistry immediately and omits empty styles/colors on serialization', () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    docEl.updateStyleResources(undefined, {
      brand: { c: 10, m: 20, y: 30, k: 40 },
    });
    expect(ColorRegistry.getInstance().get('brand')).toEqual({ c: 10, m: 20, y: 30, k: 40 });
    expect(docEl.data.colors).toEqual({ brand: { c: 10, m: 20, y: 30, k: 40 } });

    docEl.updateStyleResources([], {});
    expect('styles' in docEl.data).toBe(false);
    expect('colors' in docEl.data).toBe(false);

    docEl.remove();
  });

  it('mergeMasterCanvasData drops styles/colors when cleared in master editing view', () => {
    const base = makeBaseDoc();
    const created = createMasterPage(base, {
      prefix: 'A',
      name: 'Master',
      pageCount: 1,
      width: 210,
      height: 297,
      columns: 2,
      gap: 5,
    });
    const canvasData: DocumentData = {
      ...created.doc,
      pages: created.doc.masters![0]!.pages,
    };
    delete canvasData.styles;
    delete canvasData.colors;

    const merged = mergeMasterCanvasData(created.doc, created.createdMasterId, canvasData);
    expect('styles' in merged).toBe(false);
    expect('colors' in merged).toBe(false);
  });

  it('clearCharacterStyleOverrides clears contiguous runs of the same characterStyleName and extracts common patch', () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    const charDoc = makeBaseDoc();
    charDoc.pages![0]!.children![0]!.children = {
      id: 'tf-1',
      type: 'text-frame',
      styleName: '본문',
      content: [
        { content: 'AB', characterStyleName: '강조', textInlineStyle: { fontSize: 16, color: 'K100' } },
        { content: 'CD', characterStyleName: '강조', textInlineStyle: { fontSize: 16, letterSpacing: 1 } },
      ],
    };
    docEl.data = charDoc;
    docEl.layout();

    const manager = new EditManager(docEl);
    const tfEl = docEl.querySelector('#tf-1') as unknown as { editController?: unknown };
    manager.focusTextFrame(tfEl as never, { cursorOffset: 1 });
    if (!manager.focusedController && tfEl.editController) {
      (manager as unknown as { _requestFocus: (c: unknown) => void })._requestFocus(tfEl.editController);
    }
    manager.focusedController?.setSelection(SelectionRange.fromOffsets(0, 4));

    const payload = manager.extractStyleOverrideForRedefine('character');
    expect(payload).not.toBeNull();
    expect(payload?.styleName).toBe('강조');
    // 공통 오버라이드(fontSize: 16)만 추출되고 비공통(color, letterSpacing)은 제외됨
    expect(payload?.textStylePatch).toEqual({ fontSize: 16 });

    // 커서만 두고 clearCharacterStyleOverrides 호출 시 동일 characterStyleName 연속 런 전체 소거
    manager.focusedController?.setSelection(SelectionRange.fromOffsets(1, 1));
    const cleared = manager.clearCharacterStyleOverrides();
    expect(cleared).toBe(true);

    const tf = docEl.data.pages?.[0]?.children?.[0]?.children as {
      content?: Array<{ content: string; characterStyleName?: string; textInlineStyle?: Record<string, unknown> }>;
    };
    expect(tf.content?.every((r) => r.characterStyleName === '강조')).toBe(true);
    expect(tf.content?.every((r) => Object.keys(r.textInlineStyle ?? {}).length === 0)).toBe(true);

    docEl.remove();
  });
});
