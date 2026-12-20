import { describe, expect, it } from 'vitest';
import { INLINE_MARKER_SENTINEL } from '@/constants';
import type {
  BookData,
  DocumentData,
  FrameData,
  IndexMarkerData,
  IndexTopicData,
  PageData,
  StoryData,
  TextInlineData,
} from '@/types';
import {
  buildBookIndexScope,
  buildIndexStoryPayload,
  collectBookIndexEntries,
  generateOrUpdateBookIndex,
  mergeBookPageRanges,
} from './index-engine';

const makeFrameWithMarkers = (frameId: string, tfId: string, markerIds: string[]): FrameData => ({
  id: frameId,
  type: 'frame',
  position: 'absolute',
  left: 10,
  top: 10,
  width: 80,
  height: 30,
  children: {
    type: 'text-frame',
    id: tfId,
    content: [
      '본문',
      ...markerIds.map((id) => ({
        content: INLINE_MARKER_SENTINEL,
        indexMarkerIds: [id],
      })),
    ],
  },
});

const makeIndexDoc = (params: {
  id: string;
  topics: IndexTopicData[];
  markers: IndexMarkerData[];
  markerPages: Record<string, number>;
  pageCount: number;
}): DocumentData => {
  const markersByPage = new Map<number, string[]>();
  for (const marker of params.markers) {
    const pageIndex = params.markerPages[marker.id] ?? 0;
    const list = markersByPage.get(pageIndex) ?? [];
    list.push(marker.id);
    markersByPage.set(pageIndex, list);
  }
  const pages: PageData[] = Array.from({ length: params.pageCount }, (_, p) => {
    const ids = markersByPage.get(p) ?? [];
    return {
      id: `${params.id}-p${p}`,
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      children: ids.length > 0 ? [makeFrameWithMarkers(`${params.id}-f${p}`, `${params.id}-tf${p}`, ids)] : [],
    };
  });
  return {
    id: params.id,
    width: 100,
    height: 100,
    columns: 1,
    gap: 0,
    paragraphStyle: { lineGap: 1.2 },
    textStyle: { fontFamily: 'sans-serif', fontSize: 4 },
    indexTopics: params.topics,
    indexMarkers: params.markers,
    pages,
  };
};

const plainStoryText = (content: StoryData['content'] | undefined): string => {
  if (content === undefined) return '';
  if (typeof content === 'string') return content;
  return content
    .map((item: string | TextInlineData) => (typeof item === 'string' ? item : item.content))
    .join('');
};

describe('index-engine — 북 범위 색인', () => {
  it('3개 문서 색인을 통합 수집하고 한글/영문 정렬을 적용한다', () => {
    const koTopic: IndexTopicData = { id: 'tp-ko', levels: ['가나다'] };
    const enTopic: IndexTopicData = { id: 'tp-en', levels: ['Apple'] };
    const doc1 = makeIndexDoc({
      id: 'doc1',
      topics: [koTopic],
      markers: [{ id: 'm1', topicId: 'tp-ko', pageRangeType: 'currentPage' }],
      markerPages: { m1: 0 },
      pageCount: 2,
    });
    const doc2 = makeIndexDoc({
      id: 'doc2',
      topics: [enTopic, { id: 'tp-ko-2', levels: ['가나다'] }],
      markers: [
        { id: 'm2', topicId: 'tp-en', pageRangeType: 'currentPage' },
        { id: 'm3', topicId: 'tp-ko-2', pageRangeType: 'currentPage' },
      ],
      markerPages: { m2: 0, m3: 1 },
      pageCount: 2,
    });
    const doc3 = makeIndexDoc({
      id: 'doc3',
      topics: [{ id: 'tp-z', levels: ['Zebra'] }],
      markers: [{ id: 'm4', topicId: 'tp-z', pageRangeType: 'currentPage' }],
      markerPages: { m4: 0 },
      pageCount: 1,
    });
    const docs = new Map<string, DocumentData>([
      ['doc1', doc1],
      ['doc2', doc2],
      ['doc3', doc3],
    ]);
    const book: BookData = {
      id: 'book-1',
      name: 'Book',
      documents: [
        { id: 'doc1', title: '1', sourceRef: 'doc1' },
        { id: 'doc2', title: '2', sourceRef: 'doc2' },
        { id: 'doc3', title: '3', sourceRef: 'doc3' },
      ],
    };
    const scope = buildBookIndexScope(book, docs);
    const entries = collectBookIndexEntries(scope);

    const mergedKo = entries.find((e) => e.topic.levels[0] === '가나다');
    expect(mergedKo).toBeDefined();
    expect(mergedKo!.markers.map((m) => m.markerId)).toEqual(['m1', 'm3']);
    expect(mergedKo!.pageLabels.map((p) => p.text)).toEqual(['1', '4']);

    const opts = {
      title: '색인',
      format: 'nested' as const,
      includeSectionHeadings: true,
      includeBookDocuments: true,
    };
    const payload = buildIndexStoryPayload(doc3, opts, undefined, scope);
    const text = plainStoryText(payload.content);
    expect(text).toContain('가나다');
    expect(text).toContain('Apple');
    expect(text).toContain('Zebra');
    expect(text.indexOf('가나다')).toBeLessThan(text.indexOf('Apple'));
    expect(text.indexOf('Apple')).toBeLessThan(text.indexOf('Zebra'));

    const generated = generateOrUpdateBookIndex(book, docs, opts, 'doc3');
    expect(generated).not.toBeNull();
    const story = generated!.story;
    expect(story.content).toContain('4');
    expect(plainStoryText(story.content)).toContain('가나다');
  });

  it('문서 경계 연속 페이지(5 + 6 → 5–6)는 병합하고 비연속(5 + 7 → 5, 7)은 분리한다', () => {
    // 5 + 6 연속
    const topicA: IndexTopicData = { id: 'tp-a', levels: ['항목'] };
    const topicB: IndexTopicData = { id: 'tp-b', levels: ['항목'] };
    const docA = makeIndexDoc({
      id: 'docA',
      topics: [topicA],
      markers: [{ id: 'ma', topicId: 'tp-a', pageRangeType: 'currentPage' }],
      markerPages: { ma: 4 },
      pageCount: 5,
    });
    const docBConsecutive = makeIndexDoc({
      id: 'docB',
      topics: [topicB],
      markers: [{ id: 'mb', topicId: 'tp-b', pageRangeType: 'currentPage' }],
      markerPages: { mb: 0 },
      pageCount: 3,
    });
    const book: BookData = {
      id: 'book-1',
      name: 'Book',
      documents: [
        { id: 'docA', title: 'A', sourceRef: 'docA' },
        { id: 'docB', title: 'B', sourceRef: 'docB' },
      ],
    };
    const docsConsecutive = new Map<string, DocumentData>([
      ['docA', docA],
      ['docB', docBConsecutive],
    ]);
    const entriesConsecutive = collectBookIndexEntries(buildBookIndexScope(book, docsConsecutive));
    const topicConsecutive = entriesConsecutive.find((e) => e.topic.levels[0] === '항목');
    expect(topicConsecutive?.pageLabels.map((p) => p.text)).toEqual(['5–6']);

    const docBNonConsecutive = makeIndexDoc({
      id: 'docB',
      topics: [topicB],
      markers: [{ id: 'mb', topicId: 'tp-b', pageRangeType: 'currentPage' }],
      markerPages: { mb: 1 },
      pageCount: 3,
    });
    const docsNonConsecutive = new Map<string, DocumentData>([
      ['docA', docA],
      ['docB', docBNonConsecutive],
    ]);
    const entriesNonConsecutive = collectBookIndexEntries(buildBookIndexScope(book, docsNonConsecutive));
    const topicNonConsecutive = entriesNonConsecutive.find((e) => e.topic.levels[0] === '항목');
    expect(topicNonConsecutive?.pageLabels.map((p) => p.text)).toEqual(['5', '7']);
  });

  it('서식이 다른 경계(iii + 1)는 병합하지 않고 iii, 1로 유지한다', () => {
    const topicA: IndexTopicData = { id: 'tp-a', levels: ['항목'] };
    const topicB: IndexTopicData = { id: 'tp-b', levels: ['항목'] };
    const docA = makeIndexDoc({
      id: 'docA',
      topics: [topicA],
      markers: [{ id: 'ma', topicId: 'tp-a', pageRangeType: 'currentPage' }],
      markerPages: { ma: 2 },
      pageCount: 3,
    });
    const docB = makeIndexDoc({
      id: 'docB',
      topics: [topicB],
      markers: [{ id: 'mb', topicId: 'tp-b', pageRangeType: 'currentPage' }],
      markerPages: { mb: 0 },
      pageCount: 1,
    });
    const book: BookData = {
      id: 'book-1',
      name: 'Book',
      documents: [
        {
          id: 'docA',
          title: '서문',
          sourceRef: 'docA',
          numbering: {
            pageMode: 'start-at',
            startPageNumber: 1,
            pageNumberFormat: 'lower-roman',
          },
        },
        {
          id: 'docB',
          title: '본문',
          sourceRef: 'docB',
          numbering: { pageMode: 'start-at', startPageNumber: 1 },
        },
      ],
    };
    const docs = new Map<string, DocumentData>([
      ['docA', docA],
      ['docB', docB],
    ]);
    const entries = collectBookIndexEntries(buildBookIndexScope(book, docs));
    const merged = entries.find((e) => e.topic.levels[0] === '항목');
    expect(merged?.pageLabels.map((p) => p.text)).toEqual(['iii', '1']);
  });

  it('toEndOfDocument 범위는 소속 문서의 마지막 페이지에서 멈춘다', () => {
    const topicA: IndexTopicData = { id: 'tp-a', levels: ['항목'] };
    const topicB: IndexTopicData = { id: 'tp-b', levels: ['항목'] };
    const docA = makeIndexDoc({
      id: 'docA',
      topics: [topicA],
      markers: [{ id: 'ma', topicId: 'tp-a', pageRangeType: 'toEndOfDocument' }],
      markerPages: { ma: 0 },
      pageCount: 3,
    });
    const docB = makeIndexDoc({
      id: 'docB',
      topics: [topicB],
      markers: [{ id: 'mb', topicId: 'tp-b', pageRangeType: 'currentPage' }],
      markerPages: { mb: 1 },
      pageCount: 2,
    });
    const book: BookData = {
      id: 'book-1',
      name: 'Book',
      documents: [
        { id: 'docA', title: 'A', sourceRef: 'docA' },
        { id: 'docB', title: 'B', sourceRef: 'docB' },
      ],
    };
    const docs = new Map<string, DocumentData>([
      ['docA', docA],
      ['docB', docB],
    ]);
    const entries = collectBookIndexEntries(buildBookIndexScope(book, docs));
    const merged = entries.find((e) => e.topic.levels[0] === '항목');
    expect(merged?.pageLabels.map((p) => p.text)).toEqual(['1–3', '5']);
  });

  it('mergeBookPageRanges는 동일 서식 계열만 병합한다', () => {
    const merged = mergeBookPageRanges([
      { globalOrderIndex: 0, numericPageNum: 1, formattedLabel: '1', formatKey: 'decimal|' },
      { globalOrderIndex: 1, numericPageNum: 2, formattedLabel: '2', formatKey: 'decimal|' },
      { globalOrderIndex: 2, numericPageNum: 3, formattedLabel: '3', formatKey: 'decimal|A-' },
    ]);
    expect(merged.map((m) => m.text)).toEqual(['1–2', '3']);
  });

  it('mergeBookPageRanges는 번호 재시작으로 비인접한 전역 페이지를 오병합하지 않는다', () => {
    const merged = mergeBookPageRanges([
      { globalOrderIndex: 0, numericPageNum: 1, formattedLabel: '1', formatKey: 'decimal|' },
      { globalOrderIndex: 4, numericPageNum: 2, formattedLabel: '2', formatKey: 'decimal|' },
    ]);
    expect(merged.map((m) => m.text)).toEqual(['1', '2']);
  });

  it('서로 다른 문서의 다른 레벨 토픽이 동일 id를 가져도 충돌 없이 모두 보존한다', () => {
    const docA = makeIndexDoc({
      id: 'docA',
      topics: [{ id: 't1', levels: ['사과'] }],
      markers: [{ id: 'ma', topicId: 't1', pageRangeType: 'currentPage' }],
      markerPages: { ma: 0 },
      pageCount: 1,
    });
    const docB = makeIndexDoc({
      id: 'docB',
      topics: [{ id: 't1', levels: ['바나나'] }],
      markers: [{ id: 'mb', topicId: 't1', pageRangeType: 'currentPage' }],
      markerPages: { mb: 0 },
      pageCount: 1,
    });
    const book: BookData = {
      id: 'book-dup-id',
      name: 'Book',
      documents: [
        { id: 'docA', title: 'A', sourceRef: 'docA' },
        { id: 'docB', title: 'B', sourceRef: 'docB' },
      ],
    };
    const docs = new Map<string, DocumentData>([
      ['docA', docA],
      ['docB', docB],
    ]);
    const entries = collectBookIndexEntries(buildBookIndexScope(book, docs));
    expect(entries).toHaveLength(2);
    expect(new Set(entries.map((e) => e.topic.id)).size).toBe(2);
    const apple = entries.find((e) => e.topic.levels[0] === '사과');
    const banana = entries.find((e) => e.topic.levels[0] === '바나나');
    expect(apple?.pageLabels.map((p) => p.text)).toEqual(['1']);
    expect(banana?.pageLabels.map((p) => p.text)).toEqual(['2']);
  });

  it('북 스코프 색인은 커스텀 pageRange 구분자를 적용한다', () => {
    const topic: IndexTopicData = { id: 't1', levels: ['항목'] };
    const docA = makeIndexDoc({
      id: 'docA',
      topics: [topic],
      markers: [{ id: 'ma', topicId: 't1', pageRangeType: 'toEndOfDocument' }],
      markerPages: { ma: 0 },
      pageCount: 2,
    });
    const book: BookData = {
      id: 'book-sep',
      name: 'Book',
      documents: [{ id: 'docA', title: 'A', sourceRef: 'docA' }],
    };
    const docs = new Map<string, DocumentData>([['docA', docA]]);
    const entries = collectBookIndexEntries(buildBookIndexScope(book, docs), {
      pageRangeSep: '~',
    });
    expect(entries[0]?.pageLabels.map((p) => p.text)).toEqual(['1~2']);
  });
});
