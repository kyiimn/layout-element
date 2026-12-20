import { describe, expect, it } from 'vitest';
import { INLINE_MARKER_SENTINEL } from '@/constants';
import type {
  BookData,
  DocumentData,
  FrameData,
  PageData,
} from '@/types';
import { ColorRegistryEngineImpl } from './color-registry-engine';
import { DocumentEngine } from './document-engine';
import { FontLoaderEngineImpl } from './font-loader-engine';
import { PageEngine } from './page-engine';
import { resolveBookNumbering } from './book-numbering';
import {
  collectCrossReferenceLinkRects,
  evaluateCrossReference,
  refreshBookCrossReferences,
  updateAllCrossReferences,
  type BookCrossRefContext,
  type BookCrossRefDocEntry,
} from './cross-ref-engine';

const makePage = (id: string, children: FrameData[] = []): PageData => ({
  id,
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: { fontFamily: 'sans-serif', fontSize: 5 },
  children,
});

const createAndLayoutEngine = (doc: DocumentData): DocumentEngine => {
  const fl = FontLoaderEngineImpl.create();
  const cr = ColorRegistryEngineImpl.create();
  const engine = DocumentEngine.create(doc, fl, cr);
  const pageEngines = (doc.pages ?? []).map((p) => {
    const pe = PageEngine.create(p, fl, cr);
    pe.layout(p.children ?? []);
    return pe;
  });
  engine.adoptPageEngines(pageEngines);
  engine.layout();
  return engine;
};

const makeTargetDoc = (): DocumentData => ({
  id: 'doc2',
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.2 },
  textStyle: { fontFamily: 'sans-serif', fontSize: 5 },
  pages: [
    makePage('d2-p0', [
      {
        id: 'd2-f0',
        type: 'frame',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 100,
        height: 40,
        children: { type: 'text-frame', id: 'd2-tf0', content: '' },
      },
    ]),
    makePage('d2-p1'),
  ],
  stories: [
    {
      id: 's2',
      role: 'body',
      textFrameIds: ['d2-tf0'],
      content: [
        '타깃 첫 문단\n',
        { content: INLINE_MARKER_SENTINEL, textAnchorId: 'ta-2' },
        '타깃 둘째 문단',
      ],
      paragraphs: [{ styleName: 'H1' }, { styleName: 'H1' }],
    },
  ],
});

const makeSourceDoc = (): DocumentData => ({
  id: 'doc1',
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.2 },
  textStyle: { fontFamily: 'sans-serif', fontSize: 5 },
  pages: [
    makePage('d1-p0', [
      {
        id: 'd1-f-ref',
        type: 'frame',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 160,
        height: 20,
        children: {
          type: 'text-frame',
          id: 'd1-tf-ref',
          content: [
            '참조 ',
            { content: 'OLD', crossReferenceId: 'xr-1' },
            ' / ',
            { content: 'OLD2', crossReferenceId: 'xr-2' },
          ],
        },
      },
    ]),
  ],
  crossReferenceFormats: [
    {
      id: 'fmt-chapter',
      name: '챕터-페이지-문단',
      buildingBlocks: [
        { type: 'chapterNum' },
        { type: 'text', value: '-' },
        { type: 'pageNum' },
        { type: 'text', value: ': ' },
        { type: 'fullPara' },
      ],
    },
    {
      id: 'fmt-page',
      name: '페이지',
      buildingBlocks: [{ type: 'pageNum' }],
    },
  ],
  crossReferences: [
    {
      id: 'xr-1',
      destinationType: 'paragraph',
      targetDocumentId: 'doc2',
      targetStoryId: 's2',
      targetParagraphIndex: 0,
      formatId: 'fmt-chapter',
      lastResolvedText: 'OLD',
    },
    {
      id: 'xr-2',
      destinationType: 'textAnchor',
      targetDocumentId: 'doc2',
      targetAnchorId: 'ta-2',
      formatId: 'fmt-page',
      lastResolvedText: 'OLD2',
    },
  ],
});

const makeBook = (): BookData => ({
  id: 'book-1',
  name: 'Book',
  documents: [
    {
      id: 'doc1',
      title: '1장',
      sourceRef: 'doc1',
      numbering: { chapterMode: 'start-at', startChapterNumber: 1 },
    },
    {
      id: 'doc2',
      title: '3장',
      sourceRef: 'doc2',
      numbering: {
        pageMode: 'start-at',
        startPageNumber: 10,
        chapterMode: 'start-at',
        startChapterNumber: 3,
      },
    },
  ],
  styleSourceDocumentId: 'doc1',
});

const makeContext = (
  book: BookData,
  docs: ReadonlyMap<string, DocumentData>,
  sourceDocumentId: string,
  engines?: ReadonlyMap<string, DocumentEngine>,
): BookCrossRefContext => {
  const numbering = resolveBookNumbering(book, docs);
  const documentsById = new Map<string, BookCrossRefDocEntry>();
  for (let i = 0; i < book.documents.length; i++) {
    const entry = book.documents[i];
    if (entry === undefined) continue;
    const doc = docs.get(entry.id);
    const num = numbering.documents[i];
    if (doc === undefined || num === undefined) continue;
    const engine = engines?.get(entry.id);
    documentsById.set(entry.id, {
      documentId: entry.id,
      documentIndex: i,
      doc,
      ...(engine !== undefined && { engine }),
      formattedPageNumbers: num.formattedPageNumbers,
      effectivePageNumbers: num.effectivePageNumbers,
      effectiveSections: num.effectiveSections,
      formattedChapterNumber: num.formattedChapterNumber,
    });
  }
  return { sourceDocumentId, documentsById };
};

describe('cross-ref-engine — 북 범위 상호 참조', () => {
  it('문서 1에서 문서 2의 문단/텍스트 앵커를 참조하면 북 페이지 번호·챕터 번호·문단 텍스트를 정확 평가한다', () => {
    const book = makeBook();
    const doc1 = makeSourceDoc();
    const doc2 = makeTargetDoc();
    const docs = new Map([
      ['doc1', doc1],
      ['doc2', doc2],
    ]);
    const engines = new Map([
      ['doc1', createAndLayoutEngine(doc1)],
      ['doc2', createAndLayoutEngine(doc2)],
    ]);
    const ctx = makeContext(book, docs, 'doc1', engines);

    const ev = evaluateCrossReference(doc1, doc1.crossReferences![0]!, engines.get('doc1'), ctx);
    expect(ev.text).toBe('3-10: 타깃 첫 문단');
    expect(ev.status).toBe('outOfDate');
    expect(ev.target?.pageIndex).toBe(0);

    const evAnchor = evaluateCrossReference(doc1, doc1.crossReferences![1]!, engines.get('doc1'), ctx);
    expect(evAnchor.text).toBe('10');
    expect(evAnchor.target?.paraText).toBe('타깃 둘째 문단');
  });

  it('문서 2의 시작 페이지가 변경되면 outOfDate → refreshBookCrossReferences로 ok 갱신된다', () => {
    const book = makeBook();
    const doc1 = makeSourceDoc();
    const doc2 = makeTargetDoc();
    const docs = new Map([
      ['doc1', doc1],
      ['doc2', doc2],
    ]);
    const engines = new Map([
      ['doc1', createAndLayoutEngine(doc1)],
      ['doc2', createAndLayoutEngine(doc2)],
    ]);
    const firstCtx = makeContext(book, docs, 'doc1', engines);
    expect(evaluateCrossReference(doc1, doc1.crossReferences![0]!, engines.get('doc1'), firstCtx).status).toBe('outOfDate');

    const refreshed = refreshBookCrossReferences(book, docs, engines);
    expect(refreshed.has('doc1')).toBe(true);
    const refreshedDoc1 = refreshed.get('doc1')!;
    expect(refreshedDoc1.crossReferences?.find((x) => x.id === 'xr-1')?.lastResolvedText).toBe('3-10: 타깃 첫 문단');
    expect(refreshedDoc1.crossReferences?.find((x) => x.id === 'xr-1')?.lastResolvedPage).toBe('10');

    const docsAfter = new Map(docs);
    docsAfter.set('doc1', refreshedDoc1);
    const ctxAfter = makeContext(book, docsAfter, 'doc1', engines);
    expect(evaluateCrossReference(refreshedDoc1, refreshedDoc1.crossReferences![0]!, engines.get('doc1'), ctxAfter).status).toBe('ok');

    const movedBook: BookData = {
      ...book,
      documents: book.documents.map((d) =>
        d.id === 'doc2' && d.numbering !== undefined
          ? { ...d, numbering: { ...d.numbering, startPageNumber: 20 } }
          : d,
      ),
    };
    const movedCtx = makeContext(movedBook, docsAfter, 'doc1', engines);
    const evMoved = evaluateCrossReference(refreshedDoc1, refreshedDoc1.crossReferences![0]!, engines.get('doc1'), movedCtx);
    expect(evMoved.status).toBe('outOfDate');
    expect(evMoved.text).toBe('3-20: 타깃 첫 문단');

    const refreshed2 = refreshBookCrossReferences(movedBook, docsAfter, engines);
    const refreshedDoc1Again = refreshed2.get('doc1')!;
    const ctxFinal = makeContext(movedBook, new Map([...docsAfter, ['doc1', refreshedDoc1Again]]), 'doc1', engines);
    expect(evaluateCrossReference(refreshedDoc1Again, refreshedDoc1Again.crossReferences![0]!, engines.get('doc1'), ctxFinal).status).toBe('ok');
  });

  it('문서 2가 북에서 제거되면 targetDocMissing 상태를 반환하고 lastResolvedText를 보존한다', () => {
    const bookWithoutDoc2: BookData = {
      ...makeBook(),
      documents: makeBook().documents.filter((d) => d.id !== 'doc2'),
    };
    const doc1 = makeSourceDoc();
    const withResolved: DocumentData = {
      ...doc1,
      crossReferences: doc1.crossReferences!.map((x) =>
        x.id === 'xr-1' ? { ...x, lastResolvedText: '이전 텍스트' } : x,
      ),
    };
    const docs = new Map([['doc1', withResolved]]);
    const ctx = makeContext(bookWithoutDoc2, docs, 'doc1');
    const xr = withResolved.crossReferences!.find((x) => x.id === 'xr-1')!;
    const ev = evaluateCrossReference(withResolved, xr, undefined, ctx);
    expect(ev.status).toBe('targetDocMissing');
    expect(ev.text).toBe('이전 텍스트');
    expect(ev.runs).toEqual([]);
  });

  it('collectCrossReferenceLinkRects가 외부 참조에 targetDocumentId를 기록한다', () => {
    const book = makeBook();
    const doc1 = makeSourceDoc();
    const doc2 = makeTargetDoc();
    const docs = new Map([
      ['doc1', doc1],
      ['doc2', doc2],
    ]);
    const engine1 = createAndLayoutEngine(doc1);
    const engines = new Map([
      ['doc1', engine1],
      ['doc2', createAndLayoutEngine(doc2)],
    ]);
    const ctx = makeContext(book, docs, 'doc1', engines);
    const links = collectCrossReferenceLinkRects(doc1, engine1, ctx);
    expect(links.length).toBeGreaterThan(0);
    expect(links.every((l) => l.targetDocumentId === 'doc2')).toBe(true);
    expect(links.every((l) => l.targetPageIndex === 0)).toBe(true);
  });

  it('bookContext 없이 호출하면 기존 단일 문서 경로와 동일하게 동작한다', () => {
    const doc2 = makeTargetDoc();
    const doc1 = makeSourceDoc();
    const engine1 = createAndLayoutEngine(doc1);
    const evNoCtx = evaluateCrossReference(doc1, doc1.crossReferences![0]!, engine1);
    expect(evNoCtx.status).toBe('targetDocMissing');
    const updated = updateAllCrossReferences(doc2, createAndLayoutEngine(doc2));
    expect(updated).toBe(doc2);
    const singleDocXrefs: DocumentData = {
      ...doc1,
      crossReferences: [
        { ...doc1.crossReferences![0]!, targetDocumentId: undefined },
      ],
    };
    const singleEval = evaluateCrossReference(singleDocXrefs, singleDocXrefs.crossReferences![0]!, engine1);
    expect(singleEval.status).toBe('unresolved');
  });
});
