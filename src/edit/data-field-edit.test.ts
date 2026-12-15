import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DocumentData, PageData, TextFrameData } from '@/types';
import { DocumentEngine } from '@/engine/document-engine';
import { PageEngine } from '@/engine/page-engine';
import { TextFrameEngine } from '@/engine/text-frame-engine';
import { FontLoaderEngineImpl } from '@/engine/font-loader-engine';
import { ColorRegistryEngineImpl } from '@/engine/color-registry-engine';
import { INLINE_MARKER_SENTINEL } from '@/constants';
import { deleteTextFromInline, insertTextIntoInline, runMapFromContent } from './run-map';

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

const makeDocument = (content: TextFrameData['content'], paragraphs?: TextFrameData['paragraphs']): DocumentData => ({
  ...pageDefaults,
  pages: [{
    ...pageDefaults,
    id: 'p1',
    children: [{
      id: 'frame', type: 'frame', position: 'absolute',
      left: 10, top: 10, width: 150, height: 30,
      children: {
        id: 'text',
        type: 'text-frame',
        ...(content !== undefined && { content }),
        ...(paragraphs !== undefined && { paragraphs }),
      },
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

const createPreview = (content: TextFrameData['content'], paragraphs?: TextFrameData['paragraphs']): {
  engine: DocumentEngine;
  manager: InstanceType<typeof EditManager>;
  host: InstanceType<typeof LayoutDocumentElement>;
  layoutSpy: ReturnType<typeof vi.fn>;
  renderSpy: ReturnType<typeof vi.fn>;
} => {
  const engine = createEngine(makeDocument(content, paragraphs));
  const layoutSpy = vi.fn((): void => engine.layout());
  const renderSpy = vi.fn((): Promise<void> => Promise.resolve());
  const host = Object.setPrototypeOf({
    _engine: engine,
    _dataRecordContext: undefined,
    isDocumentHost: (): boolean => true,
    layout: layoutSpy,
    render: renderSpy,
  }, LayoutDocumentElement.prototype) as InstanceType<typeof LayoutDocumentElement>;
  const manager = Object.setPrototypeOf({ _pageEl: { parentElement: host } }, EditManager.prototype) as InstanceType<typeof EditManager>;
  return { engine, manager, host, layoutSpy, renderSpy };
};

const createEditingManager = (
  engine: DocumentEngine,
  offset: number,
  selection: { startOffset: number; endOffset: number } | null = null,
): {
  manager: InstanceType<typeof EditManager>;
  controller: InstanceType<typeof TextEditController>;
} => {
  const model = textModel(engine);
  const pageEngine = engine.pageEngines[0];
  const cursorModel = {
    offset,
    selection: selection === null
      ? null
      : {
          normalized: () => ({
            start: { textOffset: selection.startOffset },
            end: { textOffset: selection.endOffset },
          }),
        },
    bias: 'start' as const,
  };
  const controller = Object.setPrototypeOf({
    _textFrame: {
      model,
      closest: (selector: string) => (selector === 'x-layout-page' ? { engine: pageEngine } : null),
      flushRender: (): void => { model.layoutText(); },
      syncParagraphsFromModel: vi.fn(),
    },
    _cursorModel: cursorModel,
    _runMap: runMapFromContent(model.textContent),
    _taResyncAfterWindowChange: vi.fn(),
    _updateCursorPosition: vi.fn(),
    _updateSelection: vi.fn(),
    _manager: { _notifyTextChange: vi.fn() },
  }, TextEditController.prototype) as InstanceType<typeof TextEditController>;
  const manager = Object.setPrototypeOf({
    _focusedNote: null,
    _focusedController: controller,
  }, EditManager.prototype) as InstanceType<typeof EditManager>;
  return { manager, controller };
};

describe('data-field edit bridge', () => {
  it('inserts canonical placeholder when preview is OFF and positions cursor after placeholder', (): void => {
    const { engine } = createPreview('To: !');
    const { manager, controller } = createEditingManager(engine, 4);

    expect(manager.insertDataField('Company')).toBe(true);
    expect(textModel(engine).rawTextContent).toEqual(['To: ', field, '!']);
    expect((controller as unknown as { _cursorModel: { offset: number } })._cursorModel.offset).toBe(4 + '«Company»'.length);
  });

  it('uses active dataRecord value when preview is ON, keeps the cursor offset accurate and stores the canonical placeholder', (): void => {
    const { engine, manager: hostManager } = createPreview('To: !');
    hostManager.setDataRecordContext({ Company: 'Acme Publishing' });
    const { manager, controller } = createEditingManager(engine, 4);

    expect(manager.insertDataField('Company')).toBe(true);
    expect(textModel(engine).plainText).toBe('To: Acme Publishing!');
    expect(textModel(engine).rawTextContent).toEqual(['To: ', field, '!']);
    expect((controller as unknown as { _cursorModel: { offset: number } })._cursorModel.offset).toBe(4 + 'Acme Publishing'.length);
  });

  it('inserts an empty-valued field as a 0-width sentinel token while previewing', (): void => {
    const { engine, manager: hostManager } = createPreview('To: !');
    hostManager.setDataRecordContext({ Company: '' });
    const { manager, controller } = createEditingManager(engine, 4);

    expect(manager.insertDataField('Company')).toBe(true);
    expect(textModel(engine).plainText).toBe(`To: ${INLINE_MARKER_SENTINEL}!`);
    expect(textModel(engine).rawTextContent).toEqual(['To: ', field, '!']);
    expect((controller as unknown as { _cursorModel: { offset: number } })._cursorModel.offset).toBe(4 + INLINE_MARKER_SENTINEL.length);
  });

  it('syncs paragraphs when preview value contains a newline', (): void => {
    const { engine, manager: hostManager } = createPreview('AB', [{ paragraphStyle: { textAlign: 'center' } }]);
    hostManager.setDataRecordContext({ Address: 'Line1\nLine2' });
    const { manager } = createEditingManager(engine, 1);

    expect(manager.insertDataField('Address')).toBe(true);
    expect(textModel(engine).plainText).toBe('ALine1\nLine2B');
    expect(textModel(engine).paragraphs?.length).toBe(2);
  });

  it('replaces selected text range when inserting a data field', (): void => {
    const { engine } = createPreview('Hello World!');
    const { manager, controller } = createEditingManager(engine, 11, { startOffset: 6, endOffset: 11 });

    expect(manager.insertDataField('Company')).toBe(true);
    expect(textModel(engine).rawTextContent).toEqual(['Hello ', field, '!']);
    expect((controller as unknown as { _cursorModel: { offset: number; selection: unknown } })._cursorModel.selection).toBeNull();
    expect((controller as unknown as { _cursorModel: { offset: number } })._cursorModel.offset).toBe(6 + '«Company»'.length);
  });

  it('returns false for empty fieldName, focused note, or missing controller', (): void => {
    const { engine } = createPreview('Hello');
    const { manager } = createEditingManager(engine, 0);
    expect(manager.insertDataField('')).toBe(false);

    const noteManager = Object.setPrototypeOf({
      _focusedNote: { footnoteId: 'fn-1' },
      _focusedController: null,
    }, EditManager.prototype) as InstanceType<typeof EditManager>;
    expect(noteManager.insertDataField('Company')).toBe(false);

    const idleManager = Object.setPrototypeOf({
      _focusedNote: null,
      _focusedController: null,
    }, EditManager.prototype) as InstanceType<typeof EditManager>;
    expect(idleManager.insertDataField('Company')).toBe(false);
  });

  it('skips redundant layout and render when dataRecordContext is unchanged', (): void => {
    const { manager, layoutSpy, renderSpy } = createPreview([field]);
    layoutSpy.mockClear();
    renderSpy.mockClear();

    manager.setDataRecordContext(undefined);
    expect(layoutSpy).not.toHaveBeenCalled();
    expect(renderSpy).not.toHaveBeenCalled();

    manager.setDataRecordContext({ Company: 'Acme' });
    expect(layoutSpy).toHaveBeenCalledTimes(1);
    expect(renderSpy).toHaveBeenCalledTimes(1);

    manager.setDataRecordContext({ Company: 'Acme' });
    expect(layoutSpy).toHaveBeenCalledTimes(1);
    expect(renderSpy).toHaveBeenCalledTimes(1);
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

  it('keeps an empty-valued data field when the frame is edited while previewing', (): void => {
    const { engine, manager } = createPreview(['To: ', field, '!']);
    manager.setDataRecordContext({ Company: '' });
    const model = textModel(engine);
    expect(model.plainText).toBe(`To: ${INLINE_MARKER_SENTINEL}!`);

    model.textContent = insertTextIntoInline(model.textContent, 0, 'X');
    expect(model.rawTextContent).toEqual(['XTo: ', field, '!']);
    expect(model.plainText).toBe(`XTo: ${INLINE_MARKER_SENTINEL}!`);

    model.textContent = deleteTextFromInline(model.textContent, 0, 1);
    expect(model.rawTextContent).toEqual(['To: ', field, '!']);
    model.layoutText();
    expect(JSON.parse(JSON.stringify(model.extractData.content))).toEqual(['To: ', field, '!']);
  });

  it('restores the placeholder when preview is cleared after editing under preview', (): void => {
    const { engine, manager } = createPreview(['To: ', field, '!']);
    manager.setDataRecordContext({ Company: 'Acme Publishing' });
    const model = textModel(engine);
    model.textContent = insertTextIntoInline(model.textContent, 0, 'X');
    expect(model.plainText).toBe('XTo: Acme Publishing!');

    model.updateVariableContext({ pageNumber: '1', pageCount: '1', sectionName: '' });

    expect(model.plainText).toBe('XTo: «Company»!');
    model.layoutText();
    expect(model.extractData.content).toEqual(['XTo: ', field, '!']);
  });

  it('keeps an empty section variable token when the frame is edited', (): void => {
    const sectionToken = { content: '§', variable: 'sectionName' } as const;
    const { engine } = createPreview([sectionToken, '면']);
    const model = textModel(engine);
    expect(model.plainText).toBe(`${INLINE_MARKER_SENTINEL}면`);

    model.textContent = insertTextIntoInline(model.textContent, 1, 'X');

    expect(model.rawTextContent).toEqual([sectionToken, 'X면']);
    model.layoutText();
    expect(model.extractData.content).toEqual([sectionToken, 'X면']);
  });
});
