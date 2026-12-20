import { describe, expect, it } from 'vitest';
import type {
  BookData,
  DocumentData,
  FrameData,
  PageData,
  TocStyleDefinition,
} from '@/types';
import { generateOrUpdateBookToc } from './toc-engine';
import { processBookDocuments } from './book-process';

const makePage = (id: string, children: FrameData[] = []): PageData => ({
  id,
  width: 100,
  height: 150,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  children,
});

const headingDoc = (id: string, heading: string): DocumentData => ({
  id,
  width: 100,
  height: 150,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  styles: [{ name: 'H1', type: 'paragraph', textStyle: { fontSize: 6 } }],
  tocStyles: [
    {
      id: 'toc-1',
      name: '목차',
      title: '목차',
      entries: [{ sourceStyleName: 'H1', level: 1 }],
      includeBookDocuments: true,
      createPdfBookmarks: true,
    } satisfies TocStyleDefinition,
  ],
  stories: [
    {
      id: `s-${id}`,
      role: 'body',
      textFrameIds: [`tf-${id}`],
      content: heading,
      paragraphs: [{ styleName: 'H1' }],
    },
  ],
  pages: [
    makePage(`${id}-p0`, [
      {
        id: `f-${id}`,
        type: 'frame',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 80,
        height: 30,
        children: { type: 'text-frame', id: `tf-${id}`, content: '' },
      },
    ]),
  ],
});

const makeBook = (ids: readonly string[]): BookData => ({
  id: 'book-1',
  name: 'Book',
  documents: ids.map((id) => ({ id, title: id, sourceRef: id })),
});

const makeMarkerDoc = (id: string): DocumentData => ({
  id,
  width: 100,
  height: 150,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  indexTopics: [{ id: 'tp1', levels: ['가나다'] }],
  indexMarkers: [{ id: 'm1', topicId: 'tp1', pageRangeType: 'currentPage' }],
  pages: [
    makePage(`${id}-p0`, [
      {
        id: 'f-m1',
        type: 'frame',
        position: 'absolute',
        left: 10,
        top: 10,
        width: 80,
        height: 30,
        children: {
          type: 'text-frame',
          id: 'tf-m1',
          content: ['본문', { content: '\uFFFC', indexMarkerIds: ['m1'] }],
        },
      },
    ]),
  ],
});

const extractStoryText = (content: unknown): string => {
  const items = Array.isArray(content) ? content : typeof content === 'string' ? [content] : [];
  return (items as Array<string | { content: string }>)
    .map((item) => (typeof item === 'string' ? item : item.content))
    .join('');
};

describe('processBookDocuments — 북 전역 처리 단일 소스', () => {
  it('refreshes stale book-scope TOC instances without placing frames, and is idempotent', () => {
    const book = makeBook(['d1', 'd2']);
    const docs = new Map<string, DocumentData>([
      ['d1', headingDoc('d1', '제1장')],
      ['d2', headingDoc('d2', '제2장')],
    ]);
    const generated = generateOrUpdateBookToc(book, docs, 'toc-1', 'd1');
    if (generated === null) throw new Error('TOC generation failed');
    const fresh = generated.documents;
    const d1 = fresh.get('d1');
    if (d1 === undefined) throw new Error('missing target doc');
    const staleD1: DocumentData = {
      ...d1,
      stories: (d1.stories ?? []).map((story) =>
        story.role === 'toc' ? { ...story, content: 'STALE' } : story,
      ),
      tocInstances: (d1.tocInstances ?? []).map((inst) => ({
        ...inst,
        sourceHash: 'stale',
        generatedEntries: (inst.generatedEntries ?? []).map((entry) => ({
          ...entry,
          text: 'STALE',
        })),
      })),
    };
    const stale = new Map(fresh);
    stale.set('d1', staleD1);
    const pageChildCountBefore = staleD1.pages?.[0]?.children?.length ?? 0;

    const result = processBookDocuments({ book, docsById: stale });
    expect(result.changedDocumentIds).toContain('d1');
    const refreshed = result.documents.get('d1');
    const entryTexts = (refreshed?.tocInstances ?? []).flatMap(
      (inst) => inst.generatedEntries?.map((entry) => entry.text) ?? [],
    );
    expect(entryTexts).toEqual(['제1장', '제2장']);
    const tocStory = refreshed?.stories?.find((s) => s.role === 'toc');
    expect(extractStoryText(tocStory?.content)).not.toContain('STALE');
    expect(tocStory?.textFrameIds?.length ?? 0).toBe(0);
    expect(refreshed?.pages?.[0]?.children?.length ?? 0).toBe(pageChildCountBefore);

    const repeat = processBookDocuments({ book, docsById: result.documents });
    expect(repeat.changedDocumentIds).toEqual([]);
  });

  it('refreshes a configured book-scope index story without placing frames, and supports part selection', () => {
    const book = makeBook(['d1', 'd2']);
    const indexDoc: DocumentData = {
      id: 'd2',
      width: 100,
      height: 150,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      indexOptions: {
        title: '색인',
        format: 'nested',
        includeSectionHeadings: false,
        includeBookDocuments: true,
      },
      stories: [
        { id: 'idx-story', role: 'index', textFrameIds: ['tf-idx'], content: 'STALE', paragraphs: [{}] },
      ],
      pages: [makePage('d2-p0')],
    };
    const docsById = new Map<string, DocumentData>([
      ['d1', makeMarkerDoc('d1')],
      ['d2', indexDoc],
    ]);
    const skipped = processBookDocuments({
      book,
      docsById,
      parts: { toc: false, crossReferences: false, indexes: false },
    });
    expect(skipped.changedDocumentIds).toEqual([]);

    const result = processBookDocuments({ book, docsById });
    expect(result.changedDocumentIds).toContain('d2');
    const story = result.documents.get('d2')?.stories?.find((s) => s.role === 'index');
    expect(extractStoryText(story?.content)).toContain('가나다');
    expect(extractStoryText(story?.content)).not.toContain('STALE');
    expect(story?.textFrameIds).toEqual(['tf-idx']);

    const repeat = processBookDocuments({ book, docsById: result.documents });
    expect(repeat.changedDocumentIds).toEqual([]);
  });

  it('does not create or place a missing index story — placement/generation trigger is the editor', () => {
    const book = makeBook(['d1', 'd2']);
    const configuredNoStory: DocumentData = {
      id: 'd2',
      width: 100,
      height: 150,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      indexOptions: {
        title: '색인',
        format: 'nested',
        includeSectionHeadings: false,
        includeBookDocuments: true,
      },
      pages: [makePage('d2-p0')],
    };
    const docsById = new Map<string, DocumentData>([
      ['d1', makeMarkerDoc('d1')],
      ['d2', configuredNoStory],
    ]);

    const result = processBookDocuments({ book, docsById });
    expect(result.changedDocumentIds).toEqual([]);
    expect(result.documents.get('d2')?.stories ?? []).toEqual([]);
    expect(result.documents.get('d2')?.pages?.[0]?.children ?? []).toEqual([]);
  });
});
