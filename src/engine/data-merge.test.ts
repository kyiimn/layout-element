import { describe, expect, it } from 'vitest';
import type { DocumentData, PageData, TextInlineData } from '@/types';
import { normalizeDocumentData } from '@/engine';
import { DocumentEngine } from '@/engine/document-engine';
import { PageEngine } from '@/engine/page-engine';
import { FontLoaderEngineImpl } from '@/engine/font-loader-engine';
import { ColorRegistryEngineImpl } from '@/engine/color-registry-engine';
import {
  canonicalizeVariablePlaceholder,
  resolveContentVariables,
} from './master-resolver';
import {
  dataRecordsEqual,
  mergeDocumentData,
  resolveRecordContent,
} from './data-merge';

const makeDataFieldRun = (fieldName: string): TextInlineData => ({
  content: `«${fieldName}»`,
  variable: 'dataField',
  dataFieldName: fieldName,
});

const makePage = (id: string, children: PageData['children'] = []): PageData => ({
  id,
  width: 210,
  height: 297,
  columns: 2,
  gap: 5,
  paragraphStyle: { lineGap: 1.2 },
  textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
  children,
});

const makeTextFrameContent = (content: (string | TextInlineData)[]) => ({
  type: 'text-frame' as const,
  id: 'tf-1',
  content,
  column: [150],
  gap: [],
  paragraphStyle: {},
  textStyle: {},
});

const makeDoc = (page: PageData): DocumentData => ({
  width: 210,
  height: 297,
  columns: 2,
  gap: 5,
  paragraphStyle: { lineGap: 1.2 },
  textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
  pages: [page],
});

describe('dataRecordsEqual', () => {
  it('키·값이 같으면 동등, 다르면 비동등', () => {
    expect(dataRecordsEqual({ a: '1', b: '2' }, { b: '2', a: '1' })).toBe(true);
    expect(dataRecordsEqual({ a: '1' }, { a: '2' })).toBe(false);
    expect(dataRecordsEqual({ a: '1' }, { a: '1', b: '2' })).toBe(false);
  });

  it('undefined ↔ undefined는 동등, undefined ↔ 레코드는 비동등', () => {
    expect(dataRecordsEqual(undefined, undefined)).toBe(true);
    expect(dataRecordsEqual(undefined, { a: '1' })).toBe(false);
    expect(dataRecordsEqual({ a: '1' }, undefined)).toBe(false);
  });
});

describe('canonicalizeVariablePlaceholder', () => {
  it('dataField는 «필드명», 기존 변수는 기존 플레이스홀더 유지', () => {
    expect(canonicalizeVariablePlaceholder('pageNumber')).toBe('#');
    expect(canonicalizeVariablePlaceholder('pageCount')).toBe('##');
    expect(canonicalizeVariablePlaceholder('sectionName')).toBe('§');
    expect(canonicalizeVariablePlaceholder('dataField', 'Company')).toBe('«Company»');
    expect(canonicalizeVariablePlaceholder('dataField', undefined)).toBe('');
  });
});

describe('resolveContentVariables — dataField 라이브 해석', () => {
  it('활성 레코드가 있으면 dataField 런을 레코드 값으로 치환한다', () => {
    const content: (string | TextInlineData)[] = [
      '회사: ',
      makeDataFieldRun('Company'),
    ];
    const resolved = resolveContentVariables(content, {
      pageNumber: '1',
      pageCount: '1',
      sectionName: '',
      dataRecord: { Company: 'Adobe' },
    }) as (string | TextInlineData)[];

    expect(resolved[1]).toMatchObject({ content: 'Adobe', variable: 'dataField' });
  });

  it('활성 레코드가 없으면 자리표시자를 유지한다 (미리보기 OFF)', () => {
    const content: (string | TextInlineData)[] = [makeDataFieldRun('Company')];
    const resolved = resolveContentVariables(content, {
      pageNumber: '1',
      pageCount: '1',
      sectionName: '',
    }) as (string | TextInlineData)[];

    expect(resolved[0]).toMatchObject({ content: '«Company»', variable: 'dataField' });
  });

  it('레코드에 필드가 없으면 빈 문자열로 치환한다', () => {
    const content: (string | TextInlineData)[] = [makeDataFieldRun('Missing')];
    const resolved = resolveContentVariables(content, {
      pageNumber: '1',
      pageCount: '1',
      sectionName: '',
      dataRecord: {},
    }) as (string | TextInlineData)[];

    expect(resolved[0]).toMatchObject({ content: '', variable: 'dataField' });
  });

  it('dataField 미사용 콘텐츠는 dataRecord가 있어도 변하지 않는다 (byte-identity)', () => {
    const content: (string | TextInlineData)[] = [
      'plain ',
      { content: '#', variable: 'pageNumber' },
    ];
    const withoutRecord = resolveContentVariables(content, {
      pageNumber: '7',
      pageCount: '10',
      sectionName: '',
    }) as (string | TextInlineData)[];
    const withRecord = resolveContentVariables(content, {
      pageNumber: '7',
      pageCount: '10',
      sectionName: '',
      dataRecord: { Company: 'X' },
    }) as (string | TextInlineData)[];

    expect(withRecord).toEqual(withoutRecord);
  });
});

describe('resolveRecordContent — 병합 구체화', () => {
  it('dataField 런을 평문 런으로 구체화(token 필드 제거)하고 pageNumber는 유지한다', () => {
    const content: (string | TextInlineData)[] = [
      makeDataFieldRun('Company'),
      ' / ',
      { content: '#', variable: 'pageNumber' },
    ];
    const resolved = resolveRecordContent(content, { Company: 'Adobe' }) as (string | TextInlineData)[];

    expect(resolved[0]).toEqual({ content: 'Adobe' });
    expect(resolved[1]).toBe(' / ');
    expect(resolved[2]).toEqual({ content: '#', variable: 'pageNumber' });
  });

  it('문자열 content는 그대로 반환한다', () => {
    expect(resolveRecordContent('plain', {})).toBe('plain');
    expect(resolveRecordContent(undefined, {})).toBeUndefined();
  });
});

describe('removeBlankLines (빈 필드 빈 줄 제거)', () => {
  const record = { Phone: '' };

  it('빈 필드로만 구성된 줄은 제거한다', () => {
    const content: (string | TextInlineData)[] = [
      '이름: 홍길동',
      '\n',
      makeDataFieldRun('Phone'),
    ];
    const resolved = resolveRecordContent(content, record, { removeBlankLines: true }) as (string | TextInlineData)[];

    expect(resolved).toEqual(['이름: 홍길동']);
  });

  it('정적 텍스트가 남아 있으면 빈 필드여도 줄을 유지한다', () => {
    const content: (string | TextInlineData)[] = ['Tel: ', makeDataFieldRun('Phone')];
    const resolved = resolveRecordContent(content, record, { removeBlankLines: true }) as (string | TextInlineData)[];

    expect(resolved).toEqual(['Tel: ']);
  });

  it('원래부터 비어 있던 문단(의도적 \\n\\n 간격)은 제거하지 않는다', () => {
    const content: (string | TextInlineData)[] = ['앞', '\n', '\n', '뒤'];
    const resolved = resolveRecordContent(content, record, { removeBlankLines: true }) as (string | TextInlineData)[];

    expect(resolved).toEqual(['앞', '\n', '\n', '뒤']);
  });

  it('값이 있는 필드는 유지한다', () => {
    const content: (string | TextInlineData)[] = [makeDataFieldRun('Phone')];
    const resolved = resolveRecordContent(content, { Phone: '010-1234' }, { removeBlankLines: true }) as (string | TextInlineData)[];

    expect(resolved).toEqual([{ content: '010-1234' }]);
  });
});

describe('mergeDocumentData — recordsPerPage: single', () => {
  const makeTemplate = (): DocumentData => {
    const page = makePage('tmpl-page', [
      {
        id: 'f-1',
        type: 'frame',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 150,
        height: 20,
        children: makeTextFrameContent(['회사: ', makeDataFieldRun('Company')]),
      },
    ]);
    return makeDoc(page);
  };

  it('레코드 N건 → 페이지 N장, 각 페이지의 dataField가 구체화된다', () => {
    const template = makeTemplate();
    const merged = mergeDocumentData(template, [
      { Company: 'Adobe' },
      { Company: 'Apple' },
      { Company: 'Meta' },
    ]);

    expect(merged.pages).toHaveLength(3);

    const extractText = (page: PageData): string => {
      const frame = page.children![0]!;
      const textFrame = Array.isArray(frame.children) ? null : frame.children;
      if (!textFrame || textFrame.type !== 'text-frame' || !Array.isArray(textFrame.content)) return '';
      return textFrame.content
        .map((item) => (typeof item === 'string' ? item : item.content))
        .join('');
    };

    expect(extractText(merged.pages![0]!)).toBe('회사: Adobe');
    expect(extractText(merged.pages![1]!)).toBe('회사: Apple');
    expect(extractText(merged.pages![2]!)).toBe('회사: Meta');
  });

  it('복제 페이지·프레임 id가 원본과 중복되지 않는다', () => {
    const template = makeTemplate();
    const merged = mergeDocumentData(template, [{ Company: 'A' }, { Company: 'B' }]);

    const originalIds = new Set([template.pages![0]!.id, 'f-1', 'tf-1']);
    const pageIds = new Set<string>();
    const frameIds = new Set<string>();

    for (const page of merged.pages!) {
      expect(originalIds.has(page.id!)).toBe(false);
      expect(pageIds.has(page.id!)).toBe(false);
      pageIds.add(page.id!);

      const frame = page.children![0]!;
      expect(originalIds.has(frame.id!)).toBe(false);
      expect(frameIds.has(frame.id!)).toBe(false);
      frameIds.add(frame.id!);
    }
  });

  it('원본 템플릿은 변이되지 않는다', () => {
    const template = makeTemplate();
    const before = JSON.stringify(normalizeDocumentData(template));
    mergeDocumentData(template, [{ Company: 'A' }]);
    const after = JSON.stringify(normalizeDocumentData(template));
    expect(after).toBe(before);
  });

  it('레코드 0건이면 빈 페이지 배열을 반환한다', () => {
    const template = makeTemplate();
    const merged = mergeDocumentData(template, []);
    expect(merged.pages).toEqual([]);
  });

  it('다중 페이지 템플릿은 명시적 에러를 throw한다', () => {
    const template = makeDoc(makePage('p1'));
    template.pages = [makePage('p1'), makePage('p2')];
    expect(() => mergeDocumentData(template, [{ Company: 'A' }])).toThrow(/single-page/);
  });

  it('recordsPerPage: number는 v1 범위 외 에러를 throw한다', () => {
    const template = makeTemplate();
    expect(() => mergeDocumentData(template, [{ Company: 'A' }], { recordsPerPage: 2 })).toThrow(/not supported/);
  });
});

describe('DocumentEngine.dataRecordContext — 라이브 해석', () => {
  it('활성 레코드를 주입하면 각 페이지의 dataField 런이 치환된다', async () => {
    const font = FontLoaderEngineImpl.create();
    await font.init([{ family: 'sans-serif', ttfFilename: '', base64Data: '' }]);
    const color = ColorRegistryEngineImpl.create();
    color.init({});

    const page = makePage('p1', [
      {
        id: 'f-1',
        type: 'frame',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 150,
        height: 20,
        children: makeTextFrameContent(['회사: ', makeDataFieldRun('Company')]),
      },
    ]);
    const doc = makeDoc(page);

    const engine = DocumentEngine.create(doc, font, color, 96 / 25.4);
    const pe = PageEngine.create(doc.pages![0]!, font, color, 96 / 25.4);
    pe.layout(doc.pages![0]!.children ?? []);
    engine.adoptPageEngines([pe]);
    engine.dataRecordContext = { Company: 'Adobe' };
    engine.layout();

    const text = pe.printPostData
      .filter((d) => d.data.type === 'text-frame' && Array.isArray(d.chars))
      .flatMap((d) => d.chars!.map((c) => c.char))
      .join('');
    expect(text).toContain('회사: Adobe');
  });

  it('extractData는 dataField content를 «필드명»으로 정규화하고 dataFieldName을 보존한다', async () => {
    const font = FontLoaderEngineImpl.create();
    await font.init([{ family: 'sans-serif', ttfFilename: '', base64Data: '' }]);
    const color = ColorRegistryEngineImpl.create();
    color.init({});

    const page = makePage('p1', [
      {
        id: 'f-1',
        type: 'frame',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 150,
        height: 20,
        children: makeTextFrameContent([makeDataFieldRun('Company')]),
      },
    ]);
    const doc = makeDoc(page);

    const engine = DocumentEngine.create(doc, font, color, 96 / 25.4);
    const pe = PageEngine.create(doc.pages![0]!, font, color, 96 / 25.4);
    pe.layout(doc.pages![0]!.children ?? []);
    engine.adoptPageEngines([pe]);
    engine.dataRecordContext = { Company: 'Adobe' };
    engine.layout();

    const pageData = pe.extractData;
    const frame = pageData.children![0]!;
    const textFrame = Array.isArray(frame.children) ? null : frame.children;
    expect(textFrame).not.toBeNull();
    if (!textFrame || textFrame.type !== 'text-frame' || !Array.isArray(textFrame.content)) {
      throw new Error('expected text-frame content');
    }
    const run = textFrame.content.find((item) => typeof item !== 'string') as TextInlineData;
    expect(run.content).toBe('«Company»');
    expect(run.variable).toBe('dataField');
    expect(run.dataFieldName).toBe('Company');
  });

  it('removeBlankLines는 다중 줄 필드 값, 선행 의도적 빈 줄, 선행 빈 필드, 인라인 스타일, 문자열 내 \\n을 정확히 처리한다', () => {
    // 1. 다중 줄 dataField 값 + 후행 빈 필드 제거
    const multiLine = resolveRecordContent(
      ['이름', '\n', makeDataFieldRun('Bio'), '\n', makeDataFieldRun('Phone')],
      { Bio: '첫째 줄\n둘째 줄', Phone: '' },
      { removeBlankLines: true },
    ) as (string | TextInlineData)[];
    expect(multiLine).toEqual(['이름', '\n', { content: '첫째 줄\n둘째 줄' }]);

    // 2. 선행 의도적 빈 줄(['\n', 'Hello'])은 보존한다
    const leadingIntentional = resolveRecordContent(
      ['\n', 'Hello'],
      {},
      { removeBlankLines: true },
    ) as (string | TextInlineData)[];
    expect(leadingIntentional).toEqual(['\n', 'Hello']);

    // 3. 선행 빈 dataField 줄은 제거하고 선행 '\n'을 남기지 않는다
    const leadingEmptyField = resolveRecordContent(
      [makeDataFieldRun('Prefix'), '\n', 'Body'],
      { Prefix: '' },
      { removeBlankLines: true },
    ) as (string | TextInlineData)[];
    expect(leadingEmptyField).toEqual(['Body']);

    // 4. 생존 런의 textInlineStyle / characterStyleName 보존 및 문자열 내 '\n' 분할 처리
    const styled = resolveRecordContent(
      [
        'A\n',
        makeDataFieldRun('Empty'),
        '\n',
        { content: '굵게', characterStyleName: 'Bold', textInlineStyle: { fontWeight: 700 } },
      ],
      { Empty: '' },
      { removeBlankLines: true },
    ) as (string | TextInlineData)[];
    expect(styled).toEqual([
      'A',
      '\n',
      { content: '굵게', characterStyleName: 'Bold', textInlineStyle: { fontWeight: 700 } },
    ]);
  });

  it('mergeDocumentData는 중첩 프레임·테이블 셀을 재귀 치환하고 pageNumber·guides·lockups·stories를 안전하게 처리한다', () => {
    const page: PageData = {
      ...makePage('p1', [
        {
          id: 'group-1',
          type: 'frame',
          position: 'absolute',
          left: 0,
          top: 0,
          width: 100,
          height: 100,
          lockupId: 'lk-1',
          children: [
            {
              id: 'nested-1',
              type: 'frame',
              position: 'absolute',
              left: 5,
              top: 5,
              width: 80,
              height: 20,
              children: makeTextFrameContent([makeDataFieldRun('Title')]),
            },
          ],
        },
        {
          id: 'tbl-frame',
          type: 'frame',
          position: 'absolute',
          left: 0,
          top: 110,
          width: 100,
          height: 50,
          children: {
            id: 'tbl-1',
            type: 'table',
            colWidths: [100],
            children: [
              {
                id: 'tr-1',
                type: 'tr',
                height: 20,
                children: [
                  {
                    id: 'td-1',
                    type: 'td',
                    colspan: 1,
                    rowspan: 1,
                    children: [
                      {
                        id: 'cell-frame',
                        type: 'frame',
                        position: 'static',
                        left: 0,
                        top: 0,
                        width: 100,
                        height: 20,
                        children: makeTextFrameContent([makeDataFieldRun('CellVal')]),
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      ]),
      pageNumber: 5,
      guides: [{ id: 'g-1', axis: 'x', offsetMm: 15 }],
      stories: [{ id: 'st-1', content: ['old'], textFrameIds: ['tf-1'] }],
    };

    const doc: DocumentData = {
      ...makeDoc(page),
      lockups: [{ uid: 'lk-1', parentId: 'p1', memberIds: ['group-1'] }],
      stories: [{ id: 'st-1', content: ['old'], textFrameIds: ['tf-1'] }],
    };

    const merged = mergeDocumentData(doc, [
      { Title: 'T1', CellVal: 'C1' },
      { Title: 'T2', CellVal: 'C2' },
    ]);

    expect(merged.pages).toHaveLength(2);
    expect(merged.lockups).toBeUndefined();
    expect(merged.stories).toBeUndefined();

    const p0 = merged.pages![0]!;
    const p1 = merged.pages![1]!;
    expect(p0.pageNumber).toBeUndefined();
    expect(p1.pageNumber).toBeUndefined();
    expect(p0.stories).toBeUndefined();
    expect(p0.guides?.[0]?.id).not.toBe('g-1');
    expect(p0.guides?.[0]?.id).not.toBe(p1.guides?.[0]?.id);
    expect(p0.children?.[0]?.lockupId).toBeUndefined();

    const nestedText0 = (p0.children![0]!.children as PageData['children'])![0]!.children;
    if (!nestedText0 || Array.isArray(nestedText0) || nestedText0.type !== 'text-frame') {
      throw new Error('expected nested text-frame');
    }
    expect(nestedText0.content).toEqual([{ content: 'T1' }]);

    const tbl1 = p1.children![1]!.children;
    if (!tbl1 || Array.isArray(tbl1) || tbl1.type !== 'table') {
      throw new Error('expected table');
    }
    const cellTf = tbl1.children![0]!.children[0]!.children[0]!.children;
    if (!cellTf || Array.isArray(cellTf) || cellTf.type !== 'text-frame') {
      throw new Error('expected cell text-frame');
    }
    expect(cellTf.content).toEqual([{ content: 'C2' }]);
  });

  it('데이터 병합 미사용 문서의 normalizeDocumentData · extractData · printPostData가 byte-identical하다', async () => {
    const font = FontLoaderEngineImpl.create();
    await font.init([{ family: 'sans-serif', ttfFilename: '', base64Data: '' }]);
    const color = ColorRegistryEngineImpl.create();
    color.init({});

    const doc = makeDoc(
      makePage('p1', [
        {
          id: 'f1',
          type: 'frame',
          position: 'absolute',
          left: 10,
          top: 10,
          width: 150,
          height: 30,
          children: makeTextFrameContent([
            '페이지 ',
            { content: '#', variable: 'pageNumber' },
            ' / 일반 텍스트',
          ]),
        },
      ]),
    );

    const normalizedBefore = JSON.stringify(normalizeDocumentData(doc));
    const engine = DocumentEngine.create(doc, font, color, 96 / 25.4);
    const pe = PageEngine.create(doc.pages![0]!, font, color, 96 / 25.4);
    pe.layout(doc.pages![0]!.children ?? []);
    engine.adoptPageEngines([pe]);
    engine.layout();

    const extracted = pe.extractData;
    const post = pe.printPostData;
    expect(normalizedBefore).toBe(JSON.stringify(normalizeDocumentData(doc)));
    expect(extracted.children?.[0]?.id).toBe('f1');
    expect(post.length).toBeGreaterThan(0);
    const tf = extracted.children?.[0]?.children;
    if (!tf || Array.isArray(tf) || tf.type !== 'text-frame' || !Array.isArray(tf.content)) {
      throw new Error('expected text-frame');
    }
    expect((tf.content[1] as TextInlineData).content).toBe('#');
    expect('dataFieldName' in (tf.content[1] as TextInlineData)).toBe(false);
  });

  it('mergeDocumentData는 빈 줄 제거 및 다중 줄 필드 확장 시 TextFrameData.paragraphs 인덱스를 재정렬한다', () => {
    const page = makePage('p1', [
      {
        id: 'f1',
        type: 'frame',
        position: 'absolute',
        left: 0,
        top: 0,
        width: 150,
        height: 80,
        children: {
          ...makeTextFrameContent([
            makeDataFieldRun('Title'),
            '\n',
            makeDataFieldRun('OptionalLine'),
            '\n',
            makeDataFieldRun('Body'),
          ]),
          paragraphs: [
            { styleName: 'Heading' },
            { styleName: 'OptionalStyle' },
            { styleName: 'BodyStyle' },
          ],
        },
      },
    ]);

    const merged = mergeDocumentData(
      makeDoc(page),
      [{ Title: '제목', OptionalLine: '', Body: '첫째 줄\n둘째 줄' }],
      { removeBlankLines: true },
    );

    const tf = merged.pages![0]!.children![0]!.children;
    if (!tf || Array.isArray(tf) || tf.type !== 'text-frame') {
      throw new Error('expected text-frame');
    }
    expect(tf.content).toEqual([
      { content: '제목' },
      '\n',
      { content: '첫째 줄\n둘째 줄' },
    ]);
    expect(tf.paragraphs).toEqual([
      { styleName: 'Heading' },
      { styleName: 'BodyStyle' },
      { styleName: 'BodyStyle' },
    ]);
  });
});
