import { describe, expect, it } from 'vitest';
import {
  attachTextAnchorsForBookToc,
  buildBookTocScope,
  buildTocStoryPayload,
  collectTocEntries,
  generateOrUpdateBookToc,
  refreshBookTocInstances,
  resolveTocOutlineNodes,
  toTocSourceScope,
} from './toc-engine';
import type {
  BookData,
  DocumentData,
  FrameData,
  PageData,
  StoryData,
  TextInlineData,
  TocStyleDefinition,
} from '../types';

const bookTocStyle = (over: Partial<TocStyleDefinition> = {}): TocStyleDefinition => ({
  id: 'toc-book',
  name: '북 목차',
  title: '목차',
  entries: [{ sourceStyleName: 'H1', level: 1 }],
  includeBookDocuments: true,
  ...over,
});

const makePage = (id: string, children: FrameData[] = []): PageData => ({
  id,
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  children,
});

const makeHeadingDoc = (
  id: string,
  heading: string,
  pageCount: number,
  tocStyles: TocStyleDefinition[],
): DocumentData => {
  const frame: FrameData = {
    id: `f-${id}`,
    type: 'frame',
    position: 'absolute',
    left: 10,
    top: 10,
    width: 150,
    height: 20,
    children: {
      type: 'text-frame',
      id: `tf-${id}`,
      content: '',
    },
  };
  const pages: PageData[] = Array.from({ length: pageCount }, (_, i) =>
    makePage(`${id}-p${i}`, i === 0 ? [frame] : []),
  );
  const story: StoryData = {
    id: `s-${id}`,
    role: 'body',
    content: heading,
    paragraphs: [{ styleName: 'H1' }],
    textFrameIds: [`tf-${id}`],
  };
  return {
    id,
    width: 210,
    height: 297,
    columns: 1,
    gap: 0,
    paragraphStyle: {},
    textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
    styles: [{ name: 'H1', textStyle: { fontSize: 6 } }],
    tocStyles,
    stories: [story],
    pages,
  };
};

const plainContent = (content: StoryData['content'] | undefined): string => {
  if (content === undefined) return '';
  if (typeof content === 'string') return content;
  return content
    .map((c: string | TextInlineData) => (typeof c === 'string' ? c : c.content))
    .join('');
};

const buildBookFixture = (tocStyle: TocStyleDefinition) => {
  const docs = new Map<string, DocumentData>([
    ['preface', makeHeadingDoc('preface', '서문', 2, [tocStyle])],
    ['ch1', makeHeadingDoc('ch1', '제1장', 3, [tocStyle])],
    ['ch2', makeHeadingDoc('ch2', '제2장', 3, [tocStyle])],
  ]);
  const book: BookData = {
    id: 'book-1',
    name: '테스트 북',
    documents: [
      {
        id: 'preface',
        title: '서문',
        sourceRef: 'preface',
        numbering: { pageMode: 'start-at', startPageNumber: 1, pageNumberFormat: 'lower-roman' },
      },
      { id: 'ch1', title: '제1장', sourceRef: 'ch1', numbering: { pageMode: 'start-at', startPageNumber: 1 } },
      { id: 'ch2', title: '제2장', sourceRef: 'ch2' },
    ],
    styleSourceDocumentId: 'ch1',
  };
  return { book, docs };
};

describe('toc-engine — 북 범위 TOC', () => {
  it('3개 문서(서문 i–ii, 1장 1–3, 2장 4–6)에서 includeBookDocuments TOC 생성 시 텍스트·페이지 번호·documentIndex/documentId가 정확하다', () => {
    const style = bookTocStyle();
    const { book, docs } = buildBookFixture(style);
    const scope = buildBookTocScope(book, docs);
    const entries = collectTocEntries(scope, style);
    expect(entries.map((e) => `${e.text}:${e.pageNumber}`)).toEqual(['서문:i', '제1장:1', '제2장:4']);
    expect(entries.map((e) => e.documentIndex)).toEqual([0, 1, 2]);
    expect(entries.map((e) => e.documentId)).toEqual(['preface', 'ch1', 'ch2']);

    const generated = generateOrUpdateBookToc(book, docs, 'toc-book', 'ch2');
    expect(generated).not.toBeNull();
    const targetDoc = generated!.documents.get('ch2')!;
    const instance = targetDoc.tocInstances![0]!;
    expect(instance.generatedEntries?.map((g) => g.text)).toEqual(['서문', '제1장', '제2장']);
    expect(instance.generatedEntries?.map((g) => g.documentIndex)).toEqual([0, 1, 2]);
    expect(instance.generatedEntries?.map((g) => g.documentId)).toEqual(['preface', 'ch1', 'ch2']);

    const story = targetDoc.stories!.find((s) => s.id === instance.storyId)!;
    const text = plainContent(story.content);
    expect(text).toContain('서문');
    expect(text).toContain('제1장');
    expect(text).toContain('제2장');
    expect(story.content).toContain('i');
    expect(story.content).toContain('4');

    const nodes = resolveTocOutlineNodes(targetDoc, instance);
    expect(nodes.map((n) => n.title)).toEqual(['서문', '제1장', '제2장']);
    expect(nodes.map((n) => n.documentId)).toEqual(['preface', 'ch1', 'ch2']);
  });

  it('includeBookDocuments가 false이면 현재 문서(scope[0]) 항목만 수집한다', () => {
    const style = bookTocStyle({ includeBookDocuments: false });
    const { book, docs } = buildBookFixture(style);
    const bookScopeEntries = collectTocEntries(buildBookTocScope(book, docs), style);
    expect(bookScopeEntries.map((e) => e.text)).toEqual(['서문']);
    expect(bookScopeEntries.map((e) => e.documentIndex)).toEqual([0]);

    const ch1Entries = collectTocEntries(toTocSourceScope(docs.get('ch1')!), style);
    expect(ch1Entries.map((e) => e.text)).toEqual(['제1장']);
    expect(ch1Entries[0]?.documentId).toBeUndefined();
    expect(ch1Entries[0]?.documentIndex).toBe(0);
  });

  it('1장에 페이지 2쪽 추가 후 sourceHash가 변경되고 refreshBookTocInstances가 2장 페이지 번호(6)를 자동 갱신한다', () => {
    const style = bookTocStyle();
    const { book, docs } = buildBookFixture(style);
    const generated = generateOrUpdateBookToc(book, docs, 'toc-book', 'ch2')!;
    const initialHash = generated.tocInstance.sourceHash;
    expect(buildTocStoryPayload(buildBookTocScope(book, docs), style).sourceHash).toBe(initialHash);

    const ch1 = docs.get('ch1')!;
    const updatedCh1: DocumentData = {
      ...ch1,
      pages: [...(ch1.pages ?? []), makePage('ch1-p3'), makePage('ch1-p4')],
    };
    const updatedDocs = new Map(generated.documents);
    updatedDocs.set('ch1', updatedCh1);
    const updatedScope = buildBookTocScope(book, updatedDocs);
    const newPayload = buildTocStoryPayload(updatedScope, style);
    expect(newPayload.sourceHash).not.toBe(initialHash);
    expect(newPayload.entries.map((e) => `${e.text}:${e.pageNumber}`)).toEqual([
      '서문:i',
      '제1장:1',
      '제2장:6',
    ]);

    const refreshed = refreshBookTocInstances(book, updatedDocs);
    expect(refreshed.has('ch2')).toBe(true);
    const refreshedCh2 = refreshed.get('ch2')!;
    const instance = refreshedCh2.tocInstances![0]!;
    expect(instance.sourceHash).toBe(newPayload.sourceHash);
    const story = refreshedCh2.stories!.find((s) => s.id === instance.storyId)!;
    expect(story.content).toContain('6');
  });

  it('createTextAnchors: true일 때 각 소스 문서에 해당 documentIndex 앵커만 분산 삽입된다', () => {
    const style = bookTocStyle({ createTextAnchors: true });
    const { book, docs } = buildBookFixture(style);
    const scope = buildBookTocScope(book, docs);
    const entries = collectTocEntries(scope, style);
    const anchored = attachTextAnchorsForBookToc(scope, entries);
    expect(anchored.documents.size).toBe(3);
    expect(anchored.documents.get(0)?.textAnchors?.map((a) => a.name)).toEqual(['서문']);
    expect(anchored.documents.get(1)?.textAnchors?.map((a) => a.name)).toEqual(['제1장']);
    expect(anchored.documents.get(2)?.textAnchors?.map((a) => a.name)).toEqual(['제2장']);
    for (const doc of anchored.documents.values()) {
      const story = doc.stories!.find((s) => s.id !== undefined && s.id.startsWith('s-'))!;
      const runs = Array.isArray(story.content) ? story.content : [];
      expect(runs.some((r) => typeof r !== 'string' && r.textAnchorId !== undefined)).toBe(true);
    }

    const generated = generateOrUpdateBookToc(book, docs, 'toc-book', 'ch2')!;
    expect(generated.documents.get('preface')?.textAnchors?.map((a) => a.name)).toEqual(['서문']);
    expect(generated.documents.get('ch1')?.textAnchors?.map((a) => a.name)).toEqual(['제1장']);
    expect(generated.documents.get('ch2')?.textAnchors?.map((a) => a.name)).toEqual(['제2장']);
  });

  it('한 문서에 createTextAnchors: true TOC 인스턴스가 2개 이상 있어도 모두 보존된다', () => {
    const styleA = bookTocStyle({ id: 'toc-a', name: '목차A', createTextAnchors: true });
    const styleB = bookTocStyle({ id: 'toc-b', name: '목차B', createTextAnchors: true });
    const { book, docs } = buildBookFixture(styleA);
    const ch2 = docs.get('ch2')!;
    const withBothStyles: DocumentData = {
      ...ch2,
      tocStyles: [styleA, styleB],
      tocInstances: [
        { id: 'inst-a', tocStyleId: 'toc-a', storyId: 'story-toc-a', sourceHash: 'old-a' },
        { id: 'inst-b', tocStyleId: 'toc-b', storyId: 'story-toc-b', sourceHash: 'old-b' },
      ],
    };
    const updatedDocs = new Map(docs);
    updatedDocs.set('ch2', withBothStyles);

    const refreshed = refreshBookTocInstances(book, updatedDocs);
    const nextCh2 = refreshed.get('ch2')!;
    const instA = nextCh2.tocInstances?.find((i) => i.id === 'inst-a');
    const instB = nextCh2.tocInstances?.find((i) => i.id === 'inst-b');
    expect(instA?.sourceHash).not.toBe('old-a');
    expect(instB?.sourceHash).not.toBe('old-b');
    expect(nextCh2.stories?.some((s) => s.id === 'story-toc-a')).toBe(true);
    expect(nextCh2.stories?.some((s) => s.id === 'story-toc-b')).toBe(true);
  });
});
