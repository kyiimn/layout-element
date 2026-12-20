import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FOOTNOTE_OPTIONS,
  type DocumentData,
  type FrameData,
  type MasterPageData,
  type PageData,
  type ParagraphBlockStyle,
} from '@/types';
import { DocumentEngine } from './document-engine';
import { PageEngine } from './page-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import { TextFrameEngine } from './text-frame-engine';

const createResources = async () => {
  const font = FontLoaderEngineImpl.create();
  await font.init([{ family: 'sans-serif', ttfFilename: '', base64Data: '' }]);
  const color = ColorRegistryEngineImpl.create();
  color.init({});
  return { font, color };
};

const buildDocEngine = async (docData: DocumentData): Promise<DocumentEngine> => {
  const { font, color } = await createResources();
  const engine = DocumentEngine.create(docData, font, color, 96 / 25.4);
  const pageEngines = (docData.pages ?? []).map((p) => {
    const pe = PageEngine.create(p, font, color, 96 / 25.4);
    pe.layout(p.children ?? []);
    return pe;
  });
  engine.adoptPageEngines(pageEngines);
  engine.layout();
  return engine;
};

const makePage = (id: string, children: FrameData[] = [], extra: Partial<PageData> = {}): PageData => ({
  id,
  width: 210,
  height: 297,
  columns: 2,
  gap: 5,
  paragraphStyle: { lineGap: 1.2 },
  textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
  children,
  ...extra,
});

const printText = (pe: PageEngine): string =>
  pe.printPostData
    .filter((d) => d.data.type === 'text-frame' && Array.isArray(d.chars))
    .flatMap((d) => (d.chars ?? []).map((c) => c.char))
    .join('');

const variableContent = [
  { content: '¶', variable: 'chapterNumber' as const },
  ' - ',
  { content: '#', variable: 'pageNumber' as const },
  '/',
  { content: '##', variable: 'pageCount' as const },
];

const masterWithVariables = (): MasterPageData => ({
  id: 'm1',
  prefix: 'A',
  name: '변수 마스터',
  pages: [
    makePage('ms1', [
      {
        id: 'm-folio',
        type: 'frame',
        position: 'absolute',
        left: 10,
        top: 270,
        width: 190,
        height: 15,
        masterLayer: 'overlay',
        children: {
          type: 'text-frame',
          id: 'm-folio-tf',
          content: variableContent,
          column: [190],
          gap: [],
          paragraphStyle: {},
          textStyle: {},
        },
      },
    ]),
  ],
});

const makeVariableDoc = (): DocumentData => ({
  width: 210,
  height: 297,
  columns: 2,
  gap: 5,
  paragraphStyle: { lineGap: 1.2 },
  textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
  masters: [masterWithVariables()],
  pages: [
    makePage(
      'p1',
      [
        {
          id: 'p1-local',
          type: 'frame',
          position: 'absolute',
          left: 10,
          top: 20,
          width: 120,
          height: 15,
          children: {
            type: 'text-frame',
            id: 'p1-tf',
            content: [
              '본문 ',
              { content: '#', variable: 'pageNumber' },
              '/',
              { content: '¶', variable: 'chapterNumber' },
            ],
            column: [120],
            gap: [],
            paragraphStyle: {},
            textStyle: {},
          },
        },
      ],
      { masterId: 'm1' },
    ),
    makePage('p2', [], { masterId: 'm1' }),
  ],
});

describe('DocumentEngine.setBookContext — 화면↔인쇄 공통 변수 치환', () => {
  it('마스터·본문 텍스트 프레임의 조판 결과와 printPostData가 북 번호/챕터로 일치 치환된다', async () => {
    const engine = await buildDocEngine(makeVariableDoc());

    engine.setBookContext({
      documentId: 'doc-b',
      formattedPageNumbers: ['4', '5'],
      effectivePageNumbers: [4, 5],
      pageCountText: '12',
      chapterNumberText: '2',
    });

    const p1Text = printText(engine.pageEngines[0]!);
    const p2Text = printText(engine.pageEngines[1]!);
    expect(p1Text).toContain('2 - 4/12');
    expect(p1Text).toContain('본문 4/2');
    expect(p2Text).toContain('2 - 5/12');

    const tf = engine.findEngineById('p1-tf');
    expect(tf).toBeInstanceOf(TextFrameEngine);
    expect((tf as TextFrameEngine).plainText).toBe('본문 4/2');
    expect(engine.pageEngines[0]!.variableContext?.chapterNumber).toBe('2');
    expect(engine.pageEngines[0]!.variableContext?.pageNumber).toBe('4');
  });

  it('bookContext 해제 시 단일 문서 기본 번호(1..N, chapter 1)로 즉시 복원된다', async () => {
    const engine = await buildDocEngine(makeVariableDoc());
    engine.setBookContext({
      documentId: 'doc-b',
      formattedPageNumbers: ['4', '5'],
      effectivePageNumbers: [4, 5],
      pageCountText: '12',
      chapterNumberText: '2',
    });
    expect(printText(engine.pageEngines[0]!)).toContain('2 - 4/12');

    engine.setBookContext(undefined);

    const p1Text = printText(engine.pageEngines[0]!);
    const p2Text = printText(engine.pageEngines[1]!);
    expect(p1Text).toContain('1 - 1/2');
    expect(p1Text).toContain('본문 1/1');
    expect(p2Text).toContain('1 - 2/2');
    expect(engine.pageEngines[0]!.variableContext?.chapterNumber).toBe('1');
  });
});

const listParagraph = (listName: string, format: string): ParagraphBlockStyle => ({
  paragraphStyle: {
    textAlign: 'left',
    listStyle: { type: 'decimal', listName, format },
  },
});

const makeListDoc = (lists: DocumentData['lists'], lines: { text: string; list: string }[]): DocumentData => ({
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.2 },
  textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
  lists,
  pages: [
    {
      id: 'p1',
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
      children: [
        {
          type: 'frame',
          id: 'f1',
          position: 'absolute',
          left: 10,
          top: 10,
          width: 180,
          height: 200,
          children: {
            type: 'text-frame',
            id: 'tf1',
            content: lines.map((l) => l.text).join('\n'),
            paragraphs: lines.map((l) => listParagraph(l.list, `${l.list} {n}.`)),
          },
        },
      ],
    },
  ],
});

const makeFootnoteDoc = (
  continueAcrossBook: boolean,
  footnoteIds: string[],
): DocumentData => ({
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.2 },
  textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
  footnoteOptions: { ...DEFAULT_FOOTNOTE_OPTIONS, continueAcrossBook },
  footnotes: footnoteIds.map((id) => ({ id, content: `${id} 본문` })),
  pages: [
    makePage('p1', [
      {
        id: 'f-fn',
        type: 'frame',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 180,
        height: 120,
        children: {
          type: 'text-frame',
          id: 'tf-fn',
          content: [
            'A ',
            ...footnoteIds.flatMap((id, index) => [
              { content: 'x', footnoteId: id },
              ...(index < footnoteIds.length - 1 ? [' B '] : []),
            ]),
          ],
          column: [180],
          gap: [],
          paragraphStyle: {},
          textStyle: {},
        },
      },
    ]),
  ],
});

const makeEmptyDoc = (): DocumentData => ({
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.2 },
  textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
  pages: [makePage('p1', [])],
});

describe('DocumentEngine — continueAcrossBook 각주/미주 시드', () => {
  it('continues footnote numbering from initialNoteSeeds when continueAcrossBook is true', async () => {
    const doc = makeFootnoteDoc(true, ['fn-1', 'fn-2']);
    const engine = await buildDocEngine(doc);
    expect(engine.getFinalNoteSeeds().footnote).toBe(3);

    engine.setBookContext({
      documentId: 'doc-b',
      formattedPageNumbers: ['1'],
      effectivePageNumbers: [1],
      pageCountText: '1',
      chapterNumberText: '1',
      initialNoteSeeds: { footnote: 4 },
    });
    expect(engine.getFinalNoteSeeds().footnote).toBe(6);
    expect(printText(engine.pageEngines[0]!)).toContain('A 4 B 5');

    engine.setBookContext({
      documentId: 'doc-b',
      formattedPageNumbers: ['1'],
      effectivePageNumbers: [1],
      pageCountText: '1',
      chapterNumberText: '1',
      initialNoteSeeds: { footnote: 7 },
    });
    expect(engine.getFinalNoteSeeds().footnote).toBe(9);
    expect(printText(engine.pageEngines[0]!)).toContain('A 7 B 8');
  });

  it('passes note seeds through empty and non-continuing documents', async () => {
    const empty = await buildDocEngine(makeEmptyDoc());
    empty.setBookContext({
      documentId: 'doc-mid',
      formattedPageNumbers: ['1'],
      effectivePageNumbers: [1],
      pageCountText: '1',
      chapterNumberText: '1',
      initialNoteSeeds: { footnote: 5, endnote: 2 },
    });
    expect(empty.getFinalNoteSeeds()).toEqual({ footnote: 5, endnote: 2 });

    const nonContinue = await buildDocEngine(makeFootnoteDoc(false, ['fn-1']));
    nonContinue.setBookContext({
      documentId: 'doc-nc',
      formattedPageNumbers: ['1'],
      effectivePageNumbers: [1],
      pageCountText: '1',
      chapterNumberText: '1',
      initialNoteSeeds: { footnote: 5 },
    });
    expect(nonContinue.getFinalNoteSeeds().footnote).toBe(5);
    expect(printText(nonContinue.pageEngines[0]!)).toContain('A 1');

    const continuing = await buildDocEngine(makeFootnoteDoc(true, ['fn-1']));
    continuing.setBookContext({
      documentId: 'doc-c',
      formattedPageNumbers: ['1'],
      effectivePageNumbers: [1],
      pageCountText: '1',
      chapterNumberText: '1',
      initialNoteSeeds: nonContinue.getFinalNoteSeeds(),
    });
    expect(continuing.getFinalNoteSeeds().footnote).toBe(6);
    expect(printText(continuing.pageEngines[0]!)).toContain('A 5');
  });

  it('leaves non-book footnote behavior unchanged without initialNoteSeeds', async () => {
    const engine = await buildDocEngine(makeFootnoteDoc(false, ['fn-1', 'fn-2']));
    expect(engine.getFinalNoteSeeds()).toEqual({ footnote: 3, endnote: 1 });
    expect(printText(engine.pageEngines[0]!)).toContain('A 1 B 2');
  });
});

describe('DocumentEngine — continueAcrossBook 명명 목록 시드', () => {
  it('문서 A의 최종 카운터를 문서 B에 주입하면 continueAcrossBook 목록만 이어지고 나머지는 1로 리셋된다', async () => {
    const docA = makeListDoc(
      [
        { name: 'figure', continueAcrossBook: true },
        { name: 'note', continueAcrossBook: false },
      ],
      [
        { text: '그림1', list: 'figure' },
        { text: '그림2', list: 'figure' },
        { text: '그림3', list: 'figure' },
        { text: '주1', list: 'note' },
        { text: '주2', list: 'note' },
      ],
    );
    const engineA = await buildDocEngine(docA);
    const finalStates = engineA.getFinalNamedListStates();
    expect(finalStates.has('figure')).toBe(true);
    expect(finalStates.has('note')).toBe(false);
    expect(finalStates.get('figure')?.counters).toEqual([3]);

    const docB = makeListDoc(
      [
        { name: 'figure', continueAcrossBook: true },
        { name: 'note', continueAcrossBook: false },
      ],
      [
        { text: '그림4', list: 'figure' },
        { text: '주1', list: 'note' },
      ],
    );
    const engineB = await buildDocEngine(docB);
    engineB.setBookContext({
      documentId: 'doc-b',
      formattedPageNumbers: ['1'],
      effectivePageNumbers: [1],
      pageCountText: '1',
      chapterNumberText: '2',
      initialNamedListSeeds: finalStates,
    });

    const tfB = engineB.findEngineById('tf1') as TextFrameEngine;
    expect(tfB.columnContents[0]![0]!.listMarker?.text).toBe('figure 4.');
    expect(tfB.columnContents[0]![1]!.listMarker?.text).toBe('note 1.');
  });

  it('목록을 사용하지 않는 중간 문서를 지나도 continueAcrossBook 시드가 보존된다', async () => {
    const docA = makeListDoc(
      [{ name: 'figure', continueAcrossBook: true }],
      [
        { text: '그림1', list: 'figure' },
        { text: '그림2', list: 'figure' },
      ],
    );
    const engineA = await buildDocEngine(docA);
    const seedsA = engineA.getFinalNamedListStates();
    expect(seedsA.get('figure')?.counters).toEqual([2]);

    // 중간 간지 문서: 명명 목록 정의/사용 없음
    const dividerDoc: DocumentData = {
      ...makeListDoc([], []),
      pages: [
        {
          id: 'p-div',
          width: 100,
          height: 100,
          columns: 1,
          gap: 0,
          paragraphStyle: {},
          textStyle: {},
          children: [
            {
              id: 'tf-div',
              type: 'frame',
              left: 0,
              top: 0,
              width: 80,
              height: 80,
              children: {
                type: 'text',
                content: '간지 텍스트',
              },
            },
          ],
        },
      ],
    };
    const engineMid = await buildDocEngine(dividerDoc);
    engineMid.setBookContext({
      documentId: 'doc-mid',
      formattedPageNumbers: ['1'],
      effectivePageNumbers: [1],
      pageCountText: '1',
      chapterNumberText: '2',
      initialNamedListSeeds: seedsA,
    });
    const seedsMid = engineMid.getFinalNamedListStates();
    expect(seedsMid.get('figure')?.counters).toEqual([2]);

    const docC = makeListDoc(
      [{ name: 'figure', continueAcrossBook: true }],
      [{ text: '그림3', list: 'figure' }],
    );
    const engineC = await buildDocEngine(docC);
    engineC.setBookContext({
      documentId: 'doc-c',
      formattedPageNumbers: ['1'],
      effectivePageNumbers: [1],
      pageCountText: '1',
      chapterNumberText: '3',
      initialNamedListSeeds: seedsMid,
    });
    const tfC = engineC.findEngineById('tf1') as TextFrameEngine;
    expect(tfC.columnContents[0]![0]!.listMarker?.text).toBe('figure 3.');
  });
});
