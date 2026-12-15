import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DocumentData, PageData, TextFrameData } from '@/types';
import { DocumentEngine } from '@/engine/document-engine';
import { PageEngine } from '@/engine/page-engine';
import { TextFrameEngine } from '@/engine/text-frame-engine';
import { FontLoaderEngineImpl } from '@/engine/font-loader-engine';
import { ColorRegistryEngineImpl } from '@/engine/color-registry-engine';
import { runMapFromContent } from './run-map';

let LayoutDocumentElement: typeof import('@/components/layout/document.element').LayoutDocumentElement;
let EditManager: typeof import('./edit-manager').EditManager;
let TextEditController: typeof import('./text-edit-controller').TextEditController;

beforeAll(async (): Promise<void> => {
  vi.stubGlobal('HTMLElement', class extends EventTarget {});
  vi.stubGlobal('customElements', { define: vi.fn() });
  await import('@/components');
  ({ LayoutDocumentElement } = await import('@/components/layout/document.element'));
  ({ EditManager } = await import('./edit-manager'));
  ({ TextEditController } = await import('./text-edit-controller'));
});

afterAll((): void => { vi.unstubAllGlobals(); });

const pageDefaults = { width: 210, height: 297, columns: 1, gap: 0, paragraphStyle: {}, textStyle: {} };
const field = { content: '«Company»', variable: 'dataField', dataFieldName: 'Company' } as const;

const makeDocument = (content: TextFrameData['content']): DocumentData => ({
  ...pageDefaults,
  pages: [{
    ...pageDefaults,
    id: 'p1',
    children: [{
      id: 'frame', type: 'frame', position: 'absolute',
      left: 10, top: 10, width: 150, height: 30,
      children: { id: 'text', type: 'text-frame', ...(content !== undefined && { content }) },
    }],
  }],
});

const createEngine = (doc: DocumentData): DocumentEngine => {
  const font = FontLoaderEngineImpl.create();
  const color = ColorRegistryEngineImpl.create();
  color.init({});
  const ppm = 96 / 25.4;
  const engine = DocumentEngine.create(doc, font, color, ppm);
  const pages = (doc.pages ?? []).map((data: PageData): PageEngine => {
    const page = PageEngine.create(data, font, color, ppm);
    page.layout(data.children ?? []);
    return page;
  });
  engine.adoptPageEngines(pages);
  engine.layout();
  return engine;
};

const textModel = (engine: DocumentEngine): TextFrameEngine => {
  const model = engine.findEngineById('text');
  if (!(model instanceof TextFrameEngine)) throw new Error('Missing text frame in test document');
  return model;
};

const createPreview = (content: TextFrameData['content']): {
  engine: DocumentEngine; manager: InstanceType<typeof EditManager>;
} => {
  const engine = createEngine(makeDocument(content));
  const host = Object.setPrototypeOf({
    _engine: engine,
    layout: (): void => engine.layout(),
    render: (): Promise<void> => Promise.resolve(),
  }, LayoutDocumentElement.prototype) as InstanceType<typeof LayoutDocumentElement>;
  const manager = Object.setPrototypeOf({ _pageEl: { parentElement: host } }, EditManager.prototype) as InstanceType<typeof EditManager>;
  return { engine, manager };
};

describe('data-field edit bridge', () => {
  it('inserts a single named field run at the cursor', (): void => {
    const { engine } = createPreview('To: !');
    const model = textModel(engine);
    const manager = Object.setPrototypeOf({
      _focusedNote: null,
      _focusedController: Object.setPrototypeOf({
        _textFrame: { model, flushRender: (): void => { model.layoutText(); } },
        _cursorModel: { offset: 4, selection: null, bias: 'start' },
        _runMap: runMapFromContent(model.textContent),
        _taResyncAfterWindowChange: vi.fn(),
        _updateCursorPosition: vi.fn(),
        _updateSelection: vi.fn(),
        _manager: { _notifyTextChange: vi.fn() },
      }, TextEditController.prototype),
    }, EditManager.prototype) as InstanceType<typeof EditManager>;

    expect(manager.insertDataField('Company')).toBe(true);
    expect(model.rawTextContent).toEqual(['To: ', { ...field, content: 'Company' }, '!']);
  });

  it('resolves the field for preview without changing serialized document bytes', (): void => {
    const { engine, manager } = createPreview([field]);
    const before = JSON.stringify(engine.extractData);

    manager.setDataRecordContext({ Company: 'Acme Publishing' });

    expect(textModel(engine).plainText).toBe('Acme Publishing');
    expect(JSON.stringify(engine.extractData)).toBe(before);
  });

  it('restores the placeholder when preview is cleared', (): void => {
    const { engine, manager } = createPreview([field]);
    manager.setDataRecordContext({ Company: 'Acme Publishing' });

    manager.setDataRecordContext(undefined);

    expect(textModel(engine).plainText).toBe('«Company»');
  });

  it('preserves the field name through a document JSON round trip', (): void => {
    const { engine, manager } = createPreview([{ ...field, content: 'Company' }]);
    manager.setDataRecordContext({ Company: 'Acme Publishing' });

    const restored: DocumentData = JSON.parse(JSON.stringify(engine.extractData));

    expect(textModel(createEngine(restored)).rawTextContent).toEqual([field]);
  });
});
