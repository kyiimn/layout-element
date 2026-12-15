import { describe, expect, it } from 'vitest';
import type { DocumentData, PageData, TextInlineData } from '@/types';
import { DocumentEngine } from './document-engine';
import { PageEngine } from './page-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { ColorRegistryEngineImpl } from './color-registry-engine';

const createTestDoc = (content: (string | TextInlineData)[]): DocumentData => {
  const page: PageData = {
    id: 'p1',
    width: 210,
    height: 297,
    columns: 1,
    gap: 0,
    paragraphStyle: { lineGap: 1.2 },
    textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
    children: [
      {
        id: 'f1',
        type: 'frame',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 150,
        height: 30,
        children: {
          type: 'text-frame',
          id: 'tf1',
          content,
          column: [150],
          gap: [],
          paragraphStyle: {},
          textStyle: {},
        },
      },
    ],
  };

  return {
    width: 210,
    height: 297,
    columns: 1,
    gap: 0,
    paragraphStyle: { lineGap: 1.2 },
    textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
    pages: [page],
  };
};

describe('DocumentEngine — dataRecordContext 주입', () => {
  it('활성 레코드 주입 → 해제 시 _textContent가 치환/복원되고 _rawTextContent가 보존된다', async () => {
    const font = FontLoaderEngineImpl.create();
    await font.init([{ family: 'sans-serif', ttfFilename: '', base64Data: '' }]);
    const color = ColorRegistryEngineImpl.create();
    color.init({});

    const doc = createTestDoc([
      '고객: ',
      { content: '«Customer»', variable: 'dataField', dataFieldName: 'Customer' },
    ]);

    const engine = DocumentEngine.create(doc, font, color, 96 / 25.4);
    const pe = PageEngine.create(doc.pages![0]!, font, color, 96 / 25.4);
    pe.layout(doc.pages![0]!.children ?? []);
    engine.adoptPageEngines([pe]);

    engine.dataRecordContext = { Customer: '김철수' };
    engine.layout();
    expect(pe.variableContext?.dataRecord).toEqual({ Customer: '김철수' });
    const textEngine = pe.childFrameEngines[0]!.childEngines[0]!;
    if ('textContent' in textEngine) {
      const items = textEngine.textContent as (string | TextInlineData)[];
      expect((items[1] as TextInlineData).content).toBe('김철수');
    }

    // 미리보기 OFF (해제)
    engine.dataRecordContext = undefined;
    engine.layout();
    expect(pe.variableContext?.dataRecord).toBeUndefined();
    if ('textContent' in textEngine && 'rawTextContent' in textEngine) {
      const items = textEngine.textContent as (string | TextInlineData)[];
      expect((items[1] as TextInlineData).content).toBe('«Customer»');
      const raw = textEngine.rawTextContent as (string | TextInlineData)[];
      expect((raw[1] as TextInlineData).content).toBe('«Customer»');
    }
  });

  it('마스터 편집 뷰(masterVariableContext 설정)에서는 dataRecord를 주입하지 않는다', async () => {
    const font = FontLoaderEngineImpl.create();
    await font.init([{ family: 'sans-serif', ttfFilename: '', base64Data: '' }]);
    const color = ColorRegistryEngineImpl.create();
    color.init({});

    const doc = createTestDoc([
      { content: '«Customer»', variable: 'dataField', dataFieldName: 'Customer' },
    ]);
    const engine = DocumentEngine.create(doc, font, color, 96 / 25.4);
    const pe = PageEngine.create(doc.pages![0]!, font, color, 96 / 25.4);
    pe.layout(doc.pages![0]!.children ?? []);
    engine.adoptPageEngines([pe]);

    engine.dataRecordContext = { Customer: '김철수' };
    engine.masterVariableContext = {
      pageNumber: 'A',
      pageCount: '1',
      sectionName: '',
    };
    engine.layout();

    expect(pe.variableContext?.dataRecord).toBeUndefined();
    const textEngine = pe.childFrameEngines[0]!.childEngines[0]!;
    if ('textContent' in textEngine) {
      const items = textEngine.textContent as (string | TextInlineData)[];
      expect((items[0] as TextInlineData).content).toBe('«Customer»');
    }
  });
});
