import { describe, it, expect } from 'vitest';
import type { DocumentData, FrameData, PageData } from '@/types';
import {
  DocumentEngine,
  PageEngine,
  TextFrameEngine,
  FontLoaderEngineImpl,
  ColorRegistryEngineImpl,
} from '@/engine';

const makePage = (id: string, children: FrameData[]): PageData => ({
  id,
  width: 210,
  height: 297,
  paddingTop: 10,
  paddingRight: 10,
  paddingBottom: 10,
  paddingLeft: 10,
  columns: 6,
  gap: 5,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontSize: 4 },
  children,
});

const makeDoc = (pages: PageData[]): DocumentData => ({
  id: 'doc-live-relayout',
  width: 210,
  height: 297,
  paddingTop: 10,
  paddingRight: 10,
  paddingBottom: 10,
  paddingLeft: 10,
  columns: 6,
  gap: 5,
  spreadPages: 2,
  slotMode: 'positional',
  styles: [{ name: '본문', type: 'paragraph', paragraphStyle: { lineGap: 1.25 }, textStyle: { fontSize: 4 } }],
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontSize: 4 },
  pages,
});

describe('DocumentEngine adoptPageEngines / _resolveMasterPages live-frame preservation', () => {
  it('does not revert live frame edits (left/width/position/crossPage) when stylesChanged triggers relayout on drop', () => {
    const initialFrame: FrameData = {
      type: 'frame',
      id: 'f-live',
      position: 'static',
      left: 2,
      top: 10,
      width: 4,
      height: 8,
      zIndex: 1,
      children: {
        type: 'text-frame',
        id: 'tf-live',
        content: '테스트 문단',
        column: 1,
        gap: 0,
        paragraphStyle: {},
        textStyle: {},
      },
    };
    const data = makeDoc([
      makePage('p1', [initialFrame]),
      makePage('p2', []),
    ]);

    const font = FontLoaderEngineImpl.create();
    const color = ColorRegistryEngineImpl.create();
    const pe1 = PageEngine.create(data.pages![0]!, font, color);
    const pe2 = PageEngine.create(data.pages![1]!, font, color);
    // Simulate DOM page initial layout before adoptPageEngines sets docDefaults.styles
    pe1.layout(data.pages![0]!.children ?? []);
    pe2.layout(data.pages![1]!.children ?? []);

    // Simulate live drag-drop edit: frame moved from left=2,w=4 to left=3,w=3 with crossPage
    const fe = pe1.childFrameEngines[0]!;
    fe.data = {
      ...fe.data,
      left: 3,
      width: 3,
      crossPage: { direction: 'next', destCount: 1, destWidth: 1 },
    };

    const docEngine = DocumentEngine.create(data, font, color);
    docEngine.crossPageSpan = true;
    docEngine.adoptPageEngines([pe1, pe2]);
    docEngine.layout();

    const updated = pe1.childFrameEngines.find((f) => f.data.id === 'f-live')!;
    expect(updated.data.left).toBe(3);
    expect(updated.data.width).toBe(3);
    expect(updated.data.crossPage).toEqual({ direction: 'next', destCount: 1, destWidth: 1 });
    expect(updated.crossPageSpan?.totalColumns).toBe(4);
  });

  it('commits dirty non-editing TextFrameEngine before extractData during relayoutWithLiveChildren', () => {
    const initialFrame: FrameData = {
      type: 'frame',
      id: 'f-dirty-tf',
      position: 'static',
      left: 2,
      top: 10,
      width: 4,
      height: 8,
      zIndex: 1,
      children: {
        type: 'text-frame',
        id: 'tf-dirty',
        content: '변경 전',
        column: 1,
        gap: 0,
        paragraphStyle: {},
        textStyle: {},
      },
    };
    const data = makeDoc([makePage('p1', [initialFrame]), makePage('p2', [])]);
    const font = FontLoaderEngineImpl.create();
    const color = ColorRegistryEngineImpl.create();
    const pe1 = PageEngine.create(data.pages![0]!, font, color);
    pe1.layout(data.pages![0]!.children ?? []);

    const fe = pe1.childFrameEngines[0]!;
    const tf = fe.childEngines.find((c): c is TextFrameEngine => c instanceof TextFrameEngine)!;
    // Mark TextFrameEngine dirty via an individual setter without calling layoutText()
    tf.textContent = '변경 후';
    expect(tf.dirty).toBe(true);

    // Update live frame geometry before relayoutWithLiveChildren
    fe.data = { ...fe.data, left: 1, width: 3 };
    expect(() => pe1.relayoutWithLiveChildren()).not.toThrow();

    const updated = pe1.childFrameEngines[0]!;
    expect(updated.data.left).toBe(1);
    expect(updated.data.width).toBe(3);
  });
});
